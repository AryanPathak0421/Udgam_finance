import { DayClose } from '../models/DayClose.js';
import { assertDayOpen, assertDayCloseUnlocked, defaultWorkDate, branchWorkingDate } from '../services/dayOpen.js';
import { offDaysFor, dailyNext } from '../services/holidays.js';
import { readBankAccount } from '../services/bankAccountPick.js';
import mongoose from 'mongoose';
import { LoanPayment, PAYMENT_MODES } from '../models/LoanPayment.js';
import { PinnedLoan, DayChangeRequest } from '../models/WeeklyDayChange.js';
import { LoanRequisition } from '../models/LoanRequisition.js';
import { LoanSettlement } from '../models/LoanSettlement.js';
import { StockProduct } from '../models/StockProduct.js';
import { Branch } from '../models/Branch.js';
import { generateCode } from '../services/codeSequence.js';
import { MODES, calculateLoan } from '../services/loanCalculator.js';
import { LoanScheme } from '../models/LoanScheme.js';
import { Group } from '../models/Group.js';
import { EmiPayment } from '../models/EmiPayment.js';
import { receivedMap } from './emiController.js';
import { User } from '../models/User.js';
import { Employee } from '../models/Hr.js';
import { asString, escapeRegex, parseDateOnly, parsePaging, HttpError, startOfToday } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { notifyApprovers } from '../services/notify.js';
import { branchFilter, isAdmin } from './groupController.js';
import { reserveStock, releaseStock } from './loanRequisitionController.js';
import { sendSms, isDevSms } from '../services/sms.js';
import { issueOtp, takeVerified, consumeChallenge } from '../services/otpChallenges.js';
import { Member } from '../models/Member.js';
import { Company } from '../models/Company.js';
import { CivilCheck } from '../models/CivilCheck.js';
import { syncGroupByCode } from '../services/groupLeaderPayout.js';

const invalid = (errors) => new HttpError(422, 'Please correct the highlighted fields', errors);
const POPULATE = [{ path: 'branch', select: 'code name' }, { path: 'requisition', select: 'employeeCode' }, { path: 'createdBy', select: 'employeeCode name username' }];
const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const money = (p) => (p === undefined || p === null ? null : p / 100);
const DAY = 24 * 3600 * 1000;

async function loadApproved(req, id) {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Loan not found');
  const r = await LoanRequisition.findOne({ _id: id, isDeleted: false, ...branchFilter(req.user) });
  if (!r) throw new HttpError(404, 'Loan not found');
  if (r.status !== 'approved') throw new HttpError(409, 'Only an approved loan can be paid');
  if (r.disbursedAt) throw new HttpError(409, 'This loan has already been paid');
  return r;
}

/** Borrowers of the loan with their id, code and name (a group loan has one per member). */
function borrowersOf(r) {
  if ((r.kind || 'personal') === 'group') {
    return (r.members || []).map((id, i) => ({ id, code: r.groupInfo?.members?.[i]?.code || '', name: r.groupInfo?.members?.[i]?.name || '' }));
  }
  return [{ id: r.member, code: r.borrower?.code, name: r.borrower?.name }];
}

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const isoWeekday = (d) => ((d.getUTCDay() + 6) % 7) + 1; // Monday 1 … Sunday 7, the way a group stores its collection day
const addDaysTo = (d, n) => new Date(d.getTime() + n * DAY);

/**
 * A weekly group collects on one weekday and a monthly group on one day of the month: the installments of a loan in that mode
 * fall on that day. Daily groups, and every loan that is not a group loan, have no such day.
 */
async function collectionRule(r) {
  if ((r.kind || 'personal') !== 'group' || !r.group) return null;
  const g = await Group.findById(r.group).select('meetingType collectionDay');
  if (!g || !g.collectionDay) return null;
  if (g.meetingType === 'weekly' && r.mode === 'weekly') return { type: 'weekday', day: g.collectionDay, label: WEEKDAY[g.collectionDay % 7] };
  if (g.meetingType === 'monthly' && r.mode === 'monthly') return { type: 'monthday', day: g.collectionDay, label: `day ${g.collectionDay} of the month` };
  return null;
}

/** The first date on or after `date` that falls on the group's collection day. */
function snapToRule(date, rule) {
  if (!rule) return date;
  if (rule.type === 'weekday') return addDaysTo(date, (rule.day - isoWeekday(date) + 7) % 7);
  const same = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), rule.day));
  return same >= date ? same : new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, rule.day));
}

// Sunday is a holiday: no installment starts on a Sunday, unless the group itself meets on Sundays.
const sundayOk = (rule) => rule?.type === 'weekday' && rule.day === 7;
const isSunday = (d) => d.getUTCDay() === 0;

/** The first date on or after `date` that a first installment may fall on. */
function firstValid(date, rule) {
  let d = snapToRule(date, rule);
  if (isSunday(d) && !sundayOk(rule)) d = addDaysTo(d, 1); // a monthly collection day on a Sunday moves to the Monday
  return d;
}

/** Is this date one the first installment may fall on? */
function isValidStart(d, rule) {
  if (!rule) return !isSunday(d);
  if (rule.type === 'weekday') return isoWeekday(d) === rule.day;
  if (isSunday(d)) return false;
  if (d.getUTCDate() === rule.day) return true;
  const before = addDaysTo(d, -1);
  return d.getUTCDay() === 1 && isSunday(before) && before.getUTCDate() === rule.day;
}

/**
 * The first installment is one repayment period after the payment (moved on to the group's collection day when it has one, and
 * off a Sunday) and never earlier than that; the last follows from it.
 */
// a daily loan skips Sundays and the holidays of the Holiday Master; the other modes only the Sunday
const modeOf = (r, off) => (r.mode === 'daily' && off ? { ...MODES.daily, next: dailyNext(off) } : MODES[r.mode]);

function emiDates(r, paidOn, startInput, rule, off) {
  const mode = modeOf(r, off);
  // A weekly group's first installment is the next collection day after the payment (a loan paid on a Friday for a Thursday group starts on the coming
  // Thursday, not on the one after it); the other modes start one repayment period after the payment.
  const defaultStart = rule?.type === 'weekday' ? firstValid(addDaysTo(paidOn, 1), rule) : firstValid(mode.next(paidOn, 1), rule);
  let start = defaultStart;
  if (startInput) {
    start = parseDateOnly(asString(startInput));
    if (!start) throw invalid({ emiStartDate: 'Enter a valid date' });
    if (start < defaultStart) throw invalid({ emiStartDate: `The first installment cannot be before ${iso(defaultStart)}` });
    if (!isValidStart(start, rule)) throw invalid({ emiStartDate: rule ? `The first installment must fall on the group's collection day (${rule.label}, not a Sunday)` : 'The first installment cannot fall on a Sunday' });
    if (start.getTime() > defaultStart.getTime() + 31 * DAY) throw invalid({ emiStartDate: 'The first installment cannot be more than a month after the usual date' });
  }
  // the dates the first installment can be chosen from
  const allowed = [];
  for (let d = defaultStart; d.getTime() <= defaultStart.getTime() + 31 * DAY && allowed.length < (rule ? 8 : 32); d = addDaysTo(d, 1)) {
    if (isValidStart(d, rule) && !isSunday(d) && !(off && r.mode === 'daily' && off.has(iso(d)))) allowed.push(iso(d));
  }
  let end = mode.next(start, Math.max(r.term - 1, 0));
  if (isSunday(end)) end = addDaysTo(end, 1);
  return { start, end, defaultStart, allowed, rule, mode };
}

/** The payment can be made on or after the loan date and the day the loan was approved, never in the future. */
const earliestPayment = (r) => {
  const dated = r.approvalDate || r.decidedAt; // the approval date as it was dated (an admin may date it back)
  const approved = dated ? parseDateOnly(iso(dated)) : null;
  const loanDate = new Date(r.loanDate);
  return approved && approved > loanDate ? approved : loanDate;
};

async function readPaidOn(req, r, input) {
  const today = startOfToday();
  let paidOn = await defaultWorkDate(r.branch?._id || r.branch, req.user);
  // the admin is offered the working day of the branch as well (a branch on the 18th is paid on the 18th, not on today's 19th); he may pick another date
  if (isAdmin(req.user)) {
    const work = await branchWorkingDate(r.branch?._id || r.branch).catch(() => null);
    if (work && work <= today) paidOn = work;
  }
  if (input) {
    paidOn = parseDateOnly(asString(input));
    if (!paidOn) throw invalid({ paidOn: 'Enter a valid date' });
    if (paidOn > today) throw invalid({ paidOn: 'The payment date cannot be in the future' });
    const reqLoanDate = parseDateOnly(iso(r.loanDate));
    if (reqLoanDate && paidOn < reqLoanDate) throw invalid({ paidOn: 'The payment cannot be before the requisition (loan) date' });
    const isRevoked = await DayClose.exists({ branch: r.branch?._id || r.branch, date: paidOn, status: 'revoked' });
    if (!isRevoked && paidOn < earliestPayment(r)) throw invalid({ paidOn: 'The payment cannot be before the approval date' });
    if (!isAdmin(req.user) && !isRevoked && today.getTime() - paidOn.getTime() > 30 * DAY) throw invalid({ paidOn: 'The payment date cannot be older than 30 days' });
  }
  return paidOn;
}

/** Everything the payment screen shows: the deductions, the dates and the products (stock) that can be added. */
export async function preparePayment(req, res) {
  const r = await loadApproved(req, req.params.id);
  const paidOn = await readPaidOn(req, r, req.query.paidOn);
  const { start, end, defaultStart, allowed, rule } = emiDates(r, paidOn, req.query.emiStartDate, await collectionRule(r), r.mode === 'daily' ? await offDaysFor(r.branch) : null);
  const kind = r.kind || 'personal';
  const stock = kind === 'product' ? [] : await StockProduct.find({ isDeleted: false, isActive: true, stockQty: { $gt: 0 }, branch: r.branch }).sort({ name: 1 });
  const charges = (r.processingFeePaise || 0) + (r.fileChargePaise || 0) + (r.insuranceFeePaise || 0) + (r.securityAmountPaise || 0);
  const goods = kind === 'product' ? (r.product?.unitPricePaise || 0) * (r.product?.quantity || 0) : 0;
  res.json({
    requisition: {
      id: r._id, formId: r.formId, kind, loanDate: iso(r.loanDate), schemeName: r.schemeName, mode: r.mode, modeLabel: MODES[r.mode]?.label || r.mode,
      term: r.term, rate: r.annualRateBp / 100, emi: money(r.installmentPaise), group: r.groupInfo?.code ? `${r.groupInfo.code} — ${r.groupInfo.name}` : '',
      subject: kind === 'group' ? `${r.groupInfo?.code} — ${r.groupInfo?.name}` : `${r.borrower?.code} — ${r.borrower?.name}`,
      civilCheck: r.civilCheck?.score ? { score: r.civilCheck.score, bureau: r.civilCheck.bureau || '', reportDate: r.civilCheck.reportDate ? iso(r.civilCheck.reportDate) : '' } : null,
      supervisorVerification: r.supervisorVerification?.status === 'verified' ? {
        valueAmount: r.supervisorVerification.valueAmountPaise != null ? money(r.supervisorVerification.valueAmountPaise) : null,
        verifiedByCode: r.supervisorVerification.verifiedByCode || '',
        verifiedByName: r.supervisorVerification.verifiedByName || '',
        remarks: r.supervisorVerification.remarks || '',
      } : null,
    },
    dates: {
      paidOn: iso(paidOn), emiStartDate: iso(start), emiEndDate: iso(end), defaultEmiStartDate: iso(defaultStart), minPaidOn: iso(r.loanDate),
      // the first installment is chosen from these dates when the group collects on a fixed day, otherwise from the usual date onwards
      allowedEmiStartDates: allowed, collectionDay: rule ? rule.label : '',
    },
    lines: borrowersOf(r).map((b) => ({
      member: b.id, code: b.code, name: b.name, amount: money(r.amountPaise), processingFee: money(r.processingFeePaise || 0), fileCharge: money(r.fileChargePaise || 0), insuranceFee: money(r.insuranceFeePaise || 0),
      security: money(r.securityAmountPaise || 0), product: money(goods), cash: money(r.amountPaise - charges - goods),
    })),
    productLoan: kind === 'product' ? { name: r.product?.name, quantity: r.product?.quantity, value: money(goods) } : null,
    stock: stock.map((p) => ({ id: p._id, code: p.code, name: p.name, category: p.category, unitPrice: p.unitPricePaise / 100, stockQty: p.stockQty })),
  });
}

const WEEKDAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const BRANCH_DAY_CHANGE_LIMIT = 3;
const isWeeklyLoanDoc = (p) => String(p?.mode || p?.modeLabel || '').toLowerCase() === 'weekly';
const loanIsoWeekday = (p) => {
  if (p?.collectionDay >= 1 && p?.collectionDay <= 7) return p.collectionDay;
  const d = p?.schedule?.[0]?.dueDate || p?.emiStartDate;
  return d ? isoWeekday(new Date(d)) : 1;
};

const present = (p) => {
  const wDay = isWeeklyLoanDoc(p) ? loanIsoWeekday(p) : null;
  const nonAdminHistoryCount = (p.dayChangeHistory || []).filter((h) => !h.viaAdminApproval && !h.isAdminAction).length;
  const usedCount = Math.max(p.otherBranchDayChangeCount || 0, nonAdminHistoryCount);
  return {
    id: p._id,
    receiptNo: p.receiptNo,
    loanId: p.loanId || '',
    requisitionId: p.requisition?._id || p.requisition,
    formId: p.formId,
    kind: p.kind,
    loanType: p.loanType || p.kind || '',
    mode: p.mode || '',
    branch: p.branch?._id ? { id: p.branch._id, code: p.branch.code, name: p.branch.name } : null,
    group: p.group?.code ? `${p.group.code} — ${p.group.name}` : '',
    paidOn: iso(p.paidOn),
    emiStartDate: iso(p.emiStartDate),
    emiEndDate: iso(p.emiEndDate),
    installments: p.installments,
    modeLabel: p.modeLabel,
    collectionDay: wDay,
    collectionDayName: wDay ? WEEKDAY_NAMES[wDay] : '',
    otherBranchDayChangeCount: usedCount,
    otherBranchLimit: BRANCH_DAY_CHANGE_LIMIT,
    limitReached: usedCount >= BRANCH_DAY_CHANGE_LIMIT,
    dayChangeHistory: (p.dayChangeHistory || []).slice().reverse().map((h) => ({
      oldDay: h.oldDay,
      newDay: h.newDay,
      oldDayName: h.oldDayName || WEEKDAY_NAMES[h.oldDay] || '',
      newDayName: h.newDayName || WEEKDAY_NAMES[h.newDay] || '',
      effectiveFromInstallment: h.effectiveFromInstallment,
      oldEmiStartDate: iso(h.oldEmiStartDate),
      oldEmiEndDate: iso(h.oldEmiEndDate),
      newEmiEndDate: iso(h.newEmiEndDate),
      oldSchedule: (h.oldSchedule || []).map((s) => ({ no: s.no, dueDate: iso(s.dueDate) })),
      changedByName: h.changedByName || '',
      changedByCode: h.changedByCode || '',
      actorBranchName: h.actorBranchName || '',
      isOtherBranch: Boolean(h.isOtherBranch),
      viaAdminApproval: Boolean(h.viaAdminApproval),
      approvedByName: h.approvedByName || '',
      reason: h.reason || '',
      changedAt: h.changedAt,
    })),
    schemeName: p.schemeName,
    rate: (p.annualRateBp || 0) / 100,
    emi: money(p.installmentPaise),
    payMode: p.payMode,
    reference: p.reference || '',
    status: p.status,
    cancelReason: p.cancelReason || '',
    totalAmount: money(p.totalAmountPaise),
    totalCash: money(p.totalCashPaise),
    employeeCode: p.employeeCode || '',
    employeeName: p.employeeName || '',
    createdByCode: p.createdByCode || '',
    createdAt: p.createdAt,
    lines: p.lines.map((l) => ({
      loanId: p.loanId || '', formId: p.formId, rate: (p.annualRateBp || 0) / 100, schemeName: p.schemeName, installments: p.installments, modeLabel: p.modeLabel, emi: money(p.installmentPaise + (l.extraEmiPaise || 0)), emiStartDate: iso(p.emiStartDate), emiEndDate: iso(p.emiEndDate), receiptNo: p.receiptNo,
      code: l.code, name: l.name, amount: money(l.amountPaise), processingFee: money(l.processingFeePaise), fileCharge: money(l.fileChargePaise || 0), insuranceFee: money(l.insuranceFeePaise), security: money(l.securityPaise),
      product: money(l.productPaise), products: (l.products || []).map((x) => ({ name: x.name, quantity: x.quantity, unitPrice: money(x.unitPricePaise) })), cash: money(l.cashPaise),
    })),
  };
};

/** Pays an approved loan: the deductions are taken off, products added at payment time come out of the branch stock. */
async function pay(req, r, b) {
  const kind = r.kind || 'personal';
  const paidOn = await readPaidOn(req, r, b.paidOn);
  await assertDayOpen(r.branch?._id || r.branch, paidOn, req.user);
  const { start, end, mode: dueMode } = emiDates(r, paidOn, b.emiStartDate, await collectionRule(r), r.mode === 'daily' ? await offDaysFor(r.branch) : null);
  const payMode = asString(b.payMode);
  if (!PAYMENT_MODES.includes(payMode)) throw invalid({ payMode: 'Select how the loan is paid' });
  const bankAccount = await readBankAccount(b, payMode);

  const borrowers = borrowersOf(r);
  const items = Array.isArray(b.items) ? b.items : [];
  if (kind === 'product' && items.length) throw invalid({ items: 'The goods of a product loan are already part of the loan' });
  const charges = (r.processingFeePaise || 0) + (r.fileChargePaise || 0) + (r.insuranceFeePaise || 0) + (r.securityAmountPaise || 0);
  const goods = kind === 'product' ? (r.product?.unitPricePaise || 0) * (r.product?.quantity || 0) : 0;

  const lines = borrowers.map((x) => ({
    member: x.id, code: x.code, name: x.name, amountPaise: r.amountPaise, processingFeePaise: r.processingFeePaise || 0, fileChargePaise: r.fileChargePaise || 0, insuranceFeePaise: r.insuranceFeePaise || 0,
    securityPaise: r.securityAmountPaise || 0, productPaise: goods, products: kind === 'product' && r.product?.code ? [{ code: r.product.code, name: r.product.name, unitPricePaise: r.product.unitPricePaise, quantity: r.product.quantity }] : [],
    cashPaise: r.amountPaise - charges - goods,
    // a product taken on top of a group loan is repaid with the installments of that member
    extraEmiPaise: (r.additionalProducts || []).filter((a) => String(a.member) === String(x.id)).reduce((s, a) => s + (a.installmentPaise || 0), 0),
  }));
  const reserve = [];
  for (const it of items) {
    const line = lines.find((l) => String(l.member) === String(it?.member || (kind === 'group' && borrowers.length > 1 ? '' : borrowers[0].id)));
    if (!line) throw invalid({ items: kind === 'group' ? 'Choose the member for every product' : 'Product is not valid' });
    if (!mongoose.isValidObjectId(String(it.stockProduct || ''))) throw invalid({ items: 'Select the product' });
    const p = await StockProduct.findOne({ _id: it.stockProduct, isDeleted: false, isActive: true, branch: r.branch });
    if (!p) throw invalid({ items: 'A chosen product is not available in this branch' });
    const qty = Number(it.quantity);
    if (!Number.isInteger(qty) || qty < 1) throw invalid({ items: `Enter the number of units of ${p.name}` });
    const value = p.unitPricePaise * qty;
    if (value > line.cashPaise) throw invalid({ items: `${line.code}: ${p.name} (₹${value / 100}) is more than the balance cash ₹${line.cashPaise / 100}` });
    line.productPaise += value;
    line.cashPaise -= value;
    line.products.push({ code: p.code, name: p.name, unitPricePaise: p.unitPricePaise, quantity: qty });
    reserve.push({ id: p._id, qty, name: p.name });
  }
  if (kind !== 'product' && lines.some((l) => l.cashPaise < 0)) throw invalid({ amount: 'The charges are more than the loan amount' });

  // Take the loan out of the pending list first (so it cannot be paid twice), then the goods out of stock.
  const claimed = await LoanRequisition.updateOne({ _id: r._id, disbursedAt: { $exists: false }, status: 'approved' }, { $set: { disbursedAt: new Date() } });
  if (!claimed.modifiedCount) throw new HttpError(409, 'This loan has already been paid');
  // The installment schedule (amounts from the loan engine, due dates from the first installment date).
  const scheme = await LoanScheme.findById(r.scheme).select('installmentRounding');
  const sched = calculateLoan({
    principalPaise: r.amountPaise, annualRateBp: r.annualRateBp, calculationType: r.calculationType, emiType: r.emiType || 'equal', mode: r.mode, term: r.term, startDate: paidOn,
    roundingPaise: (scheme?.installmentRounding ?? 1) * 100,
  }).schedule.map((s) => {
    let due = dueMode.next(start, s.no - 1);
    if (isSunday(due)) due = addDaysTo(due, 1);
    return { no: s.no, dueDate: due, installmentPaise: s.installment, principalPaise: s.principal, interestPaise: s.interest };
  });
  let reserved = [];
  let doc;
  try {
    reserved = await reserveStock(reserve);
    doc = await LoanPayment.create({
      receiptNo: await generateCode('loanReceipt'),
      loanId: await generateCode('loan'),
      schedule: sched,
      requisition: r._id, formId: r.formId, kind, branch: r.branch,
      group: r.groupInfo?.code ? { code: r.groupInfo.code, name: r.groupInfo.name } : undefined,
      paidOn, emiStartDate: start, emiEndDate: end, installments: r.term, modeLabel: MODES[r.mode]?.label || r.mode, mode: r.mode, loanType: kind === 'business' ? r.business?.loanType || 'business' : kind, schemeName: r.schemeName,
      annualRateBp: r.annualRateBp, installmentPaise: r.installmentPaise, payMode, reference: asString(b.reference).slice(0, 60), bankAccount, lines,
      totalAmountPaise: lines.reduce((s, l) => s + l.amountPaise, 0), totalCashPaise: lines.reduce((s, l) => s + l.cashPaise, 0),
      employeeCode: r.employeeCode, createdBy: req.user._id, createdByCode: req.user.employeeCode || '',
    });
  } catch (err) {
    await releaseStock(reserved);
    await LoanRequisition.updateOne({ _id: r._id }, { $unset: { disbursedAt: 1 } });
    throw err;
  }
  await doc.populate(POPULATE);
  if (doc.group?.code && (doc.kind === 'group' || doc.loanType === 'group')) {
    syncGroupByCode(doc.group.code).catch((err) => console.warn('[GL Commission sync] error:', err.message));
  }
  await audit(req, { action: 'loanPayment.create', entity: 'LoanPayment', entityId: doc._id, after: { receiptNo: doc.receiptNo, formId: r.formId, totalCash: doc.totalCashPaise / 100 } });
  notifyApprovers({
    branch: doc.branch?._id || doc.branch,
    title: 'Loan disbursed',
    message: `Loan payment ${doc.receiptNo} (₹${doc.totalCashPaise / 100}) disbursed to ${doc.borrower?.name || 'Borrower'} (${doc.borrower?.code || ''}). Form ${r.formId}.`,
    extraUsers: [r.createdBy, req.user._id].filter(Boolean),
  });
  // Send DLT Loan Disburse SMS to borrower(s)
  try {
    for (const line of (doc.lines || [])) {
      const mobile = line.member?.mobile || line.mobile || doc.borrower?.mobile || r.borrower?.mobile;
      if (mobile) {
        sendSms({
          to: mobile,
          type: 'loan_disburse',
          amount: Math.round((line.amountPaise || doc.totalAmountPaise || r.amountPaise || 0) / 100),
          loanId: doc.loanId || doc.receiptNo || r.formId,
        }).catch((err) => console.warn('[LoanDisburse SMS] error:', err.message));
      }
    }
  } catch (err) {
    console.warn('[LoanDisburse SMS] error:', err.message);
  }
  return doc;
}

/** An OTP to the registered mobile of the member for the payment of a personal, business / MSME or product loan (a group loan has none). */
export async function sendPaymentOtp(req, res) {
  const r = await loadApproved(req, req.body?.requisition);
  if (r.kind === 'group') throw new HttpError(409, 'A group loan is paid without the OTP of a member');
  const m = r.member ? await Member.findById(r.member).select('name mobile').lean() : null;
  const mobile = m?.mobile || r.borrower?.mobile;
  if (!mobile) throw new HttpError(409, 'The member has no registered mobile number');
  const { challenge, otp } = await issueOtp({ user: req.user, purpose: 'loan_payment', subject: String(r._id), sentTo: `${String(mobile).slice(0, 2)}XXXXXX${String(mobile).slice(-2)}` });
  const sms = await sendSms({ to: mobile, text: `Udgam Microfinance: OTP ${otp} to receive your loan of Rs ${Math.round((r.amountPaise || 0) / 100)}. Valid for 5 minutes. Do not share this OTP.` }).catch(() => ({ sent: false }));
  res.json({ challengeId: challenge._id, sentTo: `${String(mobile).slice(0, 2)}XXXXXX${String(mobile).slice(-2)}`, expiresAt: challenge.expiresAt, smsSent: Boolean(sms?.sent && !sms?.dev) });
}

export async function payLoan(req, res) {
  const b = req.body || {};
  const r = await loadApproved(req, b.requisition);
  // personal, business / MSME and product loans are paid only after the member's OTP (sent to his registered mobile) is verified
  let ch = null;
  if (r.kind !== 'group') {
    ch = await takeVerified(b.otpChallengeId, req.user, 'loan_payment', String(r._id));
    if (!ch) throw new HttpError(422, "Verify the OTP sent to the member's mobile first", { otp: "Verify the member's OTP first" });
  }
  const doc = await pay(req, r, b);
  if (ch) await consumeChallenge(ch).catch(() => {});
  res.status(201).json({ payment: present(doc) });
}

/**
 * Pays every approved, unpaid member loan of one group requisition (a batch) in one go: the same payment date, the way it is paid,
 * and (when given) the first installment date; each member's loan keeps her own scheme, installments and deductions, and
 * products can be added per member loan (items carry the member loan's requisition id). Each loan gets its own receipt.
 */
export async function payBatch(req, res) {
  const b = req.body || {};
  if (!mongoose.isValidObjectId(String(b.batchId || ''))) throw new HttpError(404, 'Batch not found');
  const docs = await LoanRequisition.find({ batchId: b.batchId, isDeleted: false, status: 'approved', disbursedAt: { $exists: false }, ...branchFilter(req.user) }).sort({ formId: 1 });
  if (!docs.length) throw new HttpError(404, 'No approved loan of this requisition is waiting for payment');
  const items = Array.isArray(b.items) ? b.items : [];
  const results = [];
  for (const r of docs) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const doc = await pay(req, r, { ...b, requisition: r._id, items: items.filter((it) => String(it?.requisition) === String(r._id)) });
      results.push({ formId: r.formId, ok: true, payment: present(doc) });
    } catch (err) {
      results.push({ formId: r.formId, ok: false, message: err.errors ? Object.values(err.errors)[0] : err.message });
    }
  }
  const paid = results.filter((x) => x.ok);
  res.status(paid.length ? 201 : 200).json({ results, paidCount: paid.length, failedCount: results.length - paid.length, totalCash: paid.reduce((t, x) => t + x.payment.totalCash, 0) });
}

export async function listPayments(req, res) {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 25 });
  const filter = { ...branchFilter(req.user) };
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  const status = asString(req.query.status);
  filter.status = status === 'cancelled' ? 'cancelled' : 'paid';
  if (['personal', 'group', 'business', 'product'].includes(asString(req.query.kind))) filter.kind = req.query.kind;
  const from = parseDateOnly(asString(req.query.from));
  const to = parseDateOnly(asString(req.query.to));
  if (from || to) {
    filter.paidOn = {};
    if (from) filter.paidOn.$gte = from;
    if (to) filter.paidOn.$lte = to;
  }
  const q = asString(req.query.q);
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ receiptNo: rx }, { loanId: rx }, { formId: rx }, { 'lines.code': rx }, { 'lines.name': rx }, { 'group.code': rx }, { 'group.name': rx }];
  }
  const [items, total] = await Promise.all([
    LoanPayment.find(filter).populate(POPULATE).sort({ createdAt: -1 }).skip(skip).limit(limit),
    LoanPayment.countDocuments(filter),
  ]);
  const codes = [...new Set(items.map((p) => p.employeeCode || p.requisition?.employeeCode || p.createdByCode || p.createdBy?.employeeCode).filter(Boolean))];
  const [users, emps] = await Promise.all([
    User.find({}).select('employeeCode name username').lean(),
    Employee.find({}).select('employeeCode name').lean(),
  ]);
  const nameMap = new Map();
  users.forEach((u) => {
    if (u.employeeCode && (u.name || u.username)) nameMap.set(String(u.employeeCode).trim().toUpperCase(), u.name || u.username);
    if (u._id && (u.name || u.username)) nameMap.set(String(u._id), u.name || u.username);
  });
  emps.forEach((e) => {
    if (e.employeeCode && e.name) nameMap.set(String(e.employeeCode).trim().toUpperCase(), e.name);
    if (e._id && e.name) nameMap.set(String(e._id), e.name);
  });

  res.json({
    items: items.map((p) => {
      const row = present(p);
      const code = String(p.employeeCode || p.requisition?.employeeCode || p.createdByCode || p.createdBy?.employeeCode || '').trim();
      row.employeeCode = code;
      row.employeeName = nameMap.get(code.toUpperCase()) || nameMap.get(String(p.createdBy?._id || p.createdBy || '')) || p.createdBy?.name || '';
      return row;
    }),
    page,
    limit,
    total,
    totalPages: Math.max(Math.ceil(total / limit), 1),
  });
}

export async function getPayment(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Payment not found');
  const p = await LoanPayment.findOne({ _id: req.params.id, ...branchFilter(req.user) }).populate(POPULATE);
  if (!p) throw new HttpError(404, 'Payment not found');
  const row = present(p);
  const code = String(p.employeeCode || p.requisition?.employeeCode || p.createdByCode || p.createdBy?.employeeCode || '').trim();
  const [u, e] = await Promise.all([
    User.findOne({ $or: [{ employeeCode: code ? code.toUpperCase() : '__' }, { _id: p.createdBy?._id || p.createdBy }] }).select('name username employeeCode').lean(),
    Employee.findOne({ employeeCode: code ? code.toUpperCase() : '__' }).select('name employeeCode').lean(),
  ]);
  row.employeeCode = code || e?.employeeCode || u?.employeeCode || '';
  row.employeeName = e?.name || u?.name || u?.username || '';
  res.json({ payment: row });
}

export async function getPaymentReceiptData(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Payment not found');
  const p = await LoanPayment.findOne({ _id: req.params.id, ...branchFilter(req.user) })
    .populate('branch', 'code name')
    .populate('createdBy', 'employeeCode name username')
    .lean();
  if (!p) throw new HttpError(404, 'Payment not found');

  const groupCode = String(p.group?.code || '').trim().toUpperCase();
  const [company, reqDoc, branchStaff, bmUser, directGroupDoc] = await Promise.all([
    Company.findOne().select('name cin').lean(),
    p.requisition
      ? LoanRequisition.findById(p.requisition)
          .populate('decidedBy', 'name employeeCode')
          .populate('group', 'code name leaderName leaderMobile')
          .lean()
      : null,
    p.branch?._id
      ? Employee.find({
          isDeleted: false,
          status: 'active',
          $or: [{ branch: p.branch._id }, { supervisedBranches: p.branch._id }],
        })
          .populate('designation', 'name')
          .select('name employeeCode branch supervisedBranches isSupervisor')
          .lean()
      : [],
    p.branch?._id
      ? User.findOne({
          role: 'branch_manager',
          isActive: true,
          $or: [{ branch: p.branch._id }, { branches: p.branch._id }],
        })
          .select('name employeeCode username')
          .lean()
      : null,
    groupCode
      ? Group.findOne({ code: groupCode, isDeleted: false }).select('leaderName leaderMobile').lean()
      : null,
  ]);

  const memberIds = [...new Set((p.lines || []).map((l) => l.member).filter(Boolean).map(String))];
  let groupDoc = directGroupDoc || (reqDoc?.group && typeof reqDoc.group === 'object' ? reqDoc.group : null);
  if (!groupDoc && reqDoc?.groupInfo?.code) {
    groupDoc = await Group.findOne({ code: String(reqDoc.groupInfo.code).trim().toUpperCase(), isDeleted: false }).select('leaderName leaderMobile').lean();
  }
  if (!groupDoc && memberIds.length && (p.kind === 'group' || p.loanType === 'group' || reqDoc?.kind === 'group')) {
    groupDoc = await Group.findOne({ 'members.member': { $in: memberIds }, isDeleted: false }).select('leaderName leaderMobile').lean();
  }
  const [members, civilRows, prevPayments] = await Promise.all([
    memberIds.length
      ? Member.find({ _id: { $in: memberIds } })
          .select('joiningDate code name dob husbandName gender occupation education mobile email maritalStatus monthlyIncome previousLoanAmount address area district state pincode aadhaar pan voterId voterDetails bankName accountHolderName ifsc accountNumber kycDocs +memberPhoto +passbookPhoto guarantor.name guarantor.mobile guarantor.relation guarantor.occupation guarantor.address guarantor.aadhaar guarantor.aadhaarDetails guarantor.pan guarantor.voterId guarantor.voterDetails +guarantor.jointPhoto +guarantor.photo nominee')
          .lean()
      : [],
    memberIds.length
      ? CivilCheck.find({ member: { $in: memberIds }, isDeleted: false }).sort({ reportDate: -1, createdAt: -1 }).lean()
      : [],
    memberIds.length
      ? LoanPayment.find({
          'lines.member': { $in: memberIds },
          _id: { $ne: p._id },
          status: 'paid',
          ...(p.paidOn ? { $or: [{ paidOn: { $lte: p.paidOn } }, { createdAt: { $lte: p.createdAt } }] } : {}),
        })
          .sort({ paidOn: -1, createdAt: -1 })
          .select('lines paidOn createdAt')
          .lean()
      : [],
  ]);

  const memberMap = new Map(members.map((m) => [String(m._id), m]));
  const prevLoanByMember = new Map();
  const prevSecByMember = new Map();
  const memberIdSet = new Set(memberIds);
  for (const pp of prevPayments) {
    for (const pl of pp.lines || []) {
      const mid = pl.member ? String(pl.member) : '';
      if (!mid || !memberIdSet.has(mid)) continue;
      if (!prevLoanByMember.has(mid) && Number(pl.amountPaise || 0) > 0) {
        prevLoanByMember.set(mid, Number(pl.amountPaise || 0));
      }
      prevSecByMember.set(mid, (prevSecByMember.get(mid) || 0) + Number(pl.securityPaise || pl.originalSecurityPaise || 0));
    }
  }
  const civilMap = new Map();
  for (const c of civilRows) {
    if (!civilMap.has(String(c.member))) civilMap.set(String(c.member), c);
  }

  const empCode = String(p.employeeCode || reqDoc?.employeeCode || p.createdByCode || p.createdBy?.employeeCode || '').trim();
  const [empUser, empRec, deciderEmp] = await Promise.all([
    empCode ? User.findOne({ employeeCode: empCode.toUpperCase() }).select('name username').lean() : null,
    empCode ? Employee.findOne({ employeeCode: empCode.toUpperCase() }).select('name').lean() : null,
    reqDoc?.decidedByCode ? Employee.findOne({ employeeCode: reqDoc.decidedByCode.toUpperCase() }).select('name').lean() : null,
  ]);

  const isBmDesig = (d) => /\b(branch manager|bm|sbm|b\.m\.)\b/i.test(d) && !/assistant|\babm\b/i.test(d);
  const bmEmp =
    (branchStaff || []).find((e) => String(e.branch) === String(p.branch?._id) && isBmDesig(String(e.designation?.name || ''))) ||
    (branchStaff || []).find((e) => isBmDesig(String(e.designation?.name || ''))) ||
    (branchStaff || []).find((e) => String(e.branch) === String(p.branch?._id) && /\b(abm|assistant branch manager)\b/i.test(String(e.designation?.name || '')));
  const supEmp = (branchStaff || []).find((e) => {
    const d = String(e.designation?.name || '').toLowerCase();
    return e.isSupervisor || (Array.isArray(e.supervisedBranches) && e.supervisedBranches.some((b) => String(b) === String(p.branch?._id))) || /supervisor|area manager|zonal/i.test(d);
  });

  const cleanLeader = (s) => {
    const t = String(s || '').trim();
    return t && t.toLowerCase() !== 'not recorded' ? t : '';
  };
  const resolvedLeaderName = cleanLeader(reqDoc?.groupInfo?.leaderName) || cleanLeader(groupDoc?.leaderName) || '';
  const base = present(p);
  base.groupLeaderName = resolvedLeaderName;
  base.requisitionDate = iso(reqDoc?.loanDate || reqDoc?.createdAt || p.paidOn);
  base.employeeCode = empCode;
  base.employeeName = empRec?.name || empUser?.name || empUser?.username || '';
  base.bmName = bmEmp
    ? `${bmEmp.name} (${bmEmp.employeeCode})`
    : (bmUser ? `${bmUser.name || bmUser.username}${bmUser.employeeCode ? ` (${bmUser.employeeCode})` : ''}` : '');
  base.supervisorName = reqDoc?.supervisorVerification?.verifiedByName
    ? `${reqDoc.supervisorVerification.verifiedByName}${reqDoc.supervisorVerification.verifiedByCode ? ` (${reqDoc.supervisorVerification.verifiedByCode})` : ''}`
    : (supEmp ? `${supEmp.name} (${supEmp.employeeCode})` : '');
  base.company = {
    name: company?.name || 'UDGAM URBAN AND GRAMIN MICROFINANCE',
    cin: company?.cin || '',
  };
  base.requisitionMeta = reqDoc ? {
    formId: reqDoc.formId,
    kind: reqDoc.kind,
    loanDate: iso(reqDoc.loanDate || reqDoc.createdAt),
    approvedAmount: money(reqDoc.amountPaise),
    requestedAmount: money(reqDoc.requestedAmountPaise ?? reqDoc.amountPaise),
    approvalDate: iso(reqDoc.approvalDate || reqDoc.decidedAt),
    decidedByCode: reqDoc.decidedByCode || reqDoc.decidedBy?.employeeCode || '',
    decidedByName: deciderEmp?.name || reqDoc.decidedBy?.name || '',
    previousLoanAmount: money(reqDoc.previousLoanPaise || 0),
    groupLeaderName: resolvedLeaderName,
    visitVerification: reqDoc.visitVerification ? {
      visitType: reqDoc.visitVerification.visitType || '',
      otpVerifiedAt: reqDoc.visitVerification.otpVerifiedAt || null,
    } : null,
    supervisorVerification: reqDoc.supervisorVerification ? {
      status: reqDoc.supervisorVerification.status || 'pending',
      visitType: reqDoc.supervisorVerification.visitType || '',
      valueAmount: reqDoc.supervisorVerification.valueAmountPaise != null ? money(reqDoc.supervisorVerification.valueAmountPaise) : null,
      verifiedAt: reqDoc.supervisorVerification.verifiedAt || null,
      verifiedByCode: reqDoc.supervisorVerification.verifiedByCode || '',
      verifiedByName: reqDoc.supervisorVerification.verifiedByName || '',
      remarks: reqDoc.supervisorVerification.remarks || '',
    } : null,
    business: reqDoc.business ? {
      loanType: reqDoc.business.loanType,
      businessName: reqDoc.business.businessName || '',
      gstNumber: reqDoc.business.gstNumber || '',
      gstVerified: Boolean(reqDoc.business.gstVerifiedAt),
      udgamNumber: reqDoc.business.udgamNumber || '',
      voterCardNumber: reqDoc.business.voterCardNumber || '',
    } : null,
    verification: reqDoc.verification ? {
      panVerified: Boolean(reqDoc.verification.panVerified),
      aadhaarOtp: reqDoc.verification.aadhaarOtp || '',
      otpVerifiedAt: reqDoc.verification.otpVerifiedAt || null,
    } : null,
  } : null;

  base.lines = (base.lines || []).map((l, idx) => {
    const rawLine = p.lines[idx];
    const mid = rawLine?.member ? String(rawLine.member) : '';
    const m = mid ? memberMap.get(mid) : null;
    const cv = mid ? civilMap.get(mid) : null;
    const prevPaise = mid ? (prevLoanByMember.get(mid) || 0) : 0;
    const prevSecPaise = mid ? (prevSecByMember.get(mid) || 0) : 0;
    const linePrevLoanAmt = prevPaise > 0
      ? money(prevPaise)
      : (Number(m?.previousLoanAmount || 0) > 0 ? Number(m.previousLoanAmount) : money(reqDoc?.previousLoanPaise || 0));
    return {
      ...l,
      previousLoanAmount: linePrevLoanAmt,
      previousSecurityAmount: money(prevSecPaise),
      memberInfo: m ? {
        joiningDate: iso(m.joiningDate),
        code: m.code || '',
        name: m.name || '',
        dob: iso(m.dob),
        husbandName: m.husbandName || '',
        gender: m.gender || '',
        occupation: m.occupation || '',
        education: m.education || '',
        mobile: m.mobile || '',
        email: m.email || '',
        maritalStatus: m.maritalStatus || '',
        monthlyIncome: m.monthlyIncome ?? null,
        address: m.address || '',
        area: m.area || '',
        district: m.district || '',
        state: m.state || '',
        pincode: m.pincode || '',
        aadhaar: m.aadhaar ? `XXXX-XXXX-${String(m.aadhaar).slice(-4)}` : '',
        pan: m.pan || '',
        voterId: (() => {
          const vd = m.voterDetails || {};
          return m.voterId || vd.epic_no || vd.epicNo || vd.epic_number || vd.epicNumber || vd.voterId || vd.voter_id || vd.id_number || vd.voterNumber || vd.data?.epic_no || vd.data?.epicNo || vd.data?.voterId || reqDoc?.business?.voterCardNumber || '';
        })(),
        bankName: m.bankName || '',
        accountHolderName: m.accountHolderName || m.name || '',
        ifsc: m.ifsc || '',
        accountNumber: m.accountNumber || '',
        passbookVerified: Boolean(m.passbookPhoto || m.kycDocs?.passbookPhoto?.status === 'approved'),
        civilScore: cv?.score ?? reqDoc?.civilCheck?.score ?? null,
        civilStatus: cv ? (cv.score >= 700 ? 'Good' : cv.score >= 650 ? 'Fair' : 'Low') : (reqDoc?.civilCheck?.score ? 'Checked' : 'N/A'),
        jointPhoto: m.guarantor?.jointPhoto || m.memberPhoto || m.guarantor?.photo || null,
        guarantor: (() => {
          const ad = m.guarantor?.aadhaarDetails || {};
          const splitAd = ad.address && typeof ad.address === 'object'
            ? [ad.address.house, ad.address.street, ad.address.loc, ad.address.vtc, ad.address.po, ad.address.dist, ad.address.state, ad.address.pc].filter(Boolean).join(', ')
            : (typeof ad.address === 'string' ? ad.address : '');
          const aadhaarAddr = ad.full_address || splitAd || [ad.house, ad.street, ad.loc, ad.vtc, ad.po, ad.dist, ad.state, ad.pc].filter(Boolean).join(', ');
          const memberAddr = [m.address, m.area, m.district, m.state, m.pincode].filter(Boolean).join(', ');
          const gRelation = m.guarantor?.relation || reqDoc?.guarantor?.relation || (m.nominee?.sameAsGuarantor ? m.nominee?.relation : '') || '';
          return {
            name: m.guarantor?.name || reqDoc?.guarantor?.name || '',
            mobile: m.guarantor?.mobile || reqDoc?.guarantor?.mobile || '',
            relation: gRelation,
            occupation: m.guarantor?.occupation || '',
            address: m.guarantor?.address || aadhaarAddr || (m.nominee?.sameAsGuarantor ? memberAddr : ''),
            idText: [
              m.guarantor?.aadhaar ? `Aadhaar: XXXX-${String(m.guarantor.aadhaar).slice(-4)}` : '',
              m.guarantor?.pan ? `PAN: ${m.guarantor.pan}` : '',
              (m.guarantor?.voterId || m.guarantor?.voterDetails?.epic_no || m.guarantor?.voterDetails?.epicNo || m.guarantor?.voterDetails?.voterId || reqDoc?.guarantor?.voterId)
                ? `Voter: ${m.guarantor?.voterId || m.guarantor?.voterDetails?.epic_no || m.guarantor?.voterDetails?.epicNo || m.guarantor?.voterDetails?.voterId || reqDoc?.guarantor?.voterId}`
                : '',
            ].filter(Boolean).join(' | '),
          };
        })(),
        nominee: {
          name: m.nominee?.sameAsGuarantor ? (m.guarantor?.name || '') : (m.nominee?.name || ''),
          mobile: m.nominee?.sameAsGuarantor ? (m.guarantor?.mobile || '') : (m.nominee?.mobile || ''),
          age: m.nominee?.sameAsGuarantor ? (m.guarantor?.age || '') : (m.nominee?.age || ''),
          relation: m.nominee?.sameAsGuarantor ? (m.guarantor?.relation || m.nominee?.relation || reqDoc?.guarantor?.relation || '') : (m.nominee?.relation || ''),
          idText: m.nominee?.sameAsGuarantor ? 'Same as Guarantor' : [m.nominee?.aadhaar ? `Aadhaar: XXXX-${String(m.nominee.aadhaar).slice(-4)}` : '', m.nominee?.pan ? `PAN: ${m.nominee.pan}` : ''].filter(Boolean).join(' | '),
          sameAsGuarantor: Boolean(m.nominee?.sameAsGuarantor),
        },
      } : null,
    };
  });

  res.json({ payment: base });
}

/** Admin cancels a payment made by mistake: the loan goes back to Pending Payment and the products return to stock. */
export async function cancelPayment(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Payment not found');
  const p = await LoanPayment.findOne({ _id: req.params.id, status: 'paid' });
  if (!p) throw new HttpError(404, 'Payment not found');
  const reason = asString(req.body?.reason);
  if (reason.length < 3 || reason.length > 200) throw invalid({ reason: 'Enter the reason (3–200 characters)' });
  if (await EmiPayment.exists({ loanPayment: p._id, status: 'paid' })) throw new HttpError(409, 'EMI has already been collected on this loan, so the payment cannot be cancelled.');
  p.status = 'cancelled';
  p.cancelReason = reason;
  p.cancelledAt = new Date();
  await p.save();
  if (p.group?.code && (p.kind === 'group' || p.loanType === 'group')) {
    syncGroupByCode(p.group.code).catch((err) => console.warn('[GL Commission sync] error:', err.message));
  }
  await LoanRequisition.updateOne({ _id: p.requisition }, { $unset: { disbursedAt: 1 } });
  // Only goods added at payment time go back; the goods of a product loan belong to the requisition itself.
  if (p.kind !== 'product') {
    const back = p.lines.flatMap((l) => l.products || []);
    await Promise.all(back.map((x) => StockProduct.updateOne({ code: x.code }, { $inc: { stockQty: x.quantity } })));
  }
  await audit(req, { action: 'loanPayment.cancel', entity: 'LoanPayment', entityId: p._id, after: { receiptNo: p.receiptNo, reason } });
  res.json({ message: 'Payment cancelled' });
}

/**
 * Resolves the active actor context (Admin, Same Branch, or Other Branch) and branch metadata
 * for audit trails and the 3-change Other Branch cap.
 */
async function resolveWeeklyActor(req, loan, requestedBranchId) {
  const isAdminUser = isAdmin(req.user);
  const loanBranchId = String(loan.branch?._id || loan.branch);
  const userBranches = (req.user.branches || []).map(String);
  const isSameBranch = !isAdminUser && userBranches.includes(loanBranchId);
  const isOtherBranch = !isAdminUser && !isSameBranch;

  let actorBranchId = null;
  if (mongoose.isValidObjectId(String(requestedBranchId || '')) && (isAdminUser || userBranches.includes(String(requestedBranchId)))) {
    actorBranchId = new mongoose.Types.ObjectId(String(requestedBranchId));
  } else if (userBranches.length) {
    actorBranchId = new mongoose.Types.ObjectId(userBranches[0]);
  } else {
    actorBranchId = loan.branch?._id || loan.branch;
  }

  const branchDoc = actorBranchId ? await Branch.findById(actorBranchId).select('code name').lean() : null;
  return {
    isAdminUser,
    isSameBranch,
    isOtherBranch,
    userId: req.user._id,
    actorName: req.user.name || req.user.username || req.user.employeeCode || 'Staff',
    actorCode: req.user.employeeCode || '',
    actorBranchId,
    actorBranchName: branchDoc ? `${branchDoc.code} — ${branchDoc.name}` : '',
  };
}

/** Finds the first schedule index that is not yet fully paid across all borrower lines of `loan`. */
async function firstUnpaidScheduleIndex(loan) {
  const pays = await EmiPayment.find({ loanPayment: loan._id, status: 'paid' }).select('memberCode items amountPaise paidOn receiptNo type').lean();
  const paidByMember = new Map();
  for (const line of loan.lines || []) {
    const lineCode = String(line.code || '').trim().toUpperCase();
    const mine = pays.filter((e) => String(e.memberCode || '').trim().toUpperCase() === lineCode);
    paidByMember.set(lineCode, receivedMap(mine, loan, line));
  }
  const sched = loan.schedule || [];
  for (let i = 0; i < sched.length; i += 1) {
    const s = sched[i];
    const allPaid = (loan.lines || []).length > 0 && (loan.lines || []).every((line) => {
      const cap = (s.installmentPaise || 0) + (line.extraEmiPaise || 0);
      const got = paidByMember.get(String(line.code || '').trim().toUpperCase())?.get(s.no)?.paid || 0;
      return got >= cap;
    });
    if (!allPaid) return i;
  }
  return -1;
}

/**
 * Shared Weekly Collection Day shifter: preserves historical schedules & paid installments,
 * moves remaining unpaid installments from old weekday to `newDay` without altering EMI/interest/total,
 * and records complete change history.
 */
async function applyWeeklyDayShift(req, loan, newDayNum, actor, { reason = '', viaAdminApproval = false, approvedBy = null } = {}) {
  if (!isWeeklyLoanDoc(loan)) {
    throw new HttpError(422, 'Weekly collection day change is only available for Weekly collection loans');
  }
  if (loan.status !== 'paid') throw new HttpError(409, 'Only active paid loans can change collection day');
  if (await LoanSettlement.exists({ loanPayment: loan._id, status: 'active' })) {
    throw new HttpError(409, 'This loan is already settled/closed');
  }
  if (!Number.isInteger(newDayNum) || newDayNum < 1 || newDayNum > 6) {
    throw invalid({ newDay: 'Choose a valid collection day (Monday to Saturday)' });
  }

  const oldDayNum = loanIsoWeekday(loan);
  if (newDayNum === oldDayNum) {
    throw invalid({ newDay: 'Select a collection day different from the current day' });
  }

  const firstUnpaidIdx = await firstUnpaidScheduleIndex(loan);
  if (firstUnpaidIdx < 0 || !loan.schedule?.length) {
    throw new HttpError(409, 'All installments of this loan are already paid');
  }

  const oldSchedule = loan.schedule.map((s) => ({ no: s.no, dueDate: s.dueDate }));
  const oldEmiStartDate = loan.emiStartDate;
  const oldEmiEndDate = loan.emiEndDate;

  const baseDate = new Date(loan.schedule[firstUnpaidIdx].dueDate);
  const forwardDays = (newDayNum - isoWeekday(baseDate) + 7) % 7;
  // Prefer shifting within the same calendar week (-3..+3 days) when moving backward (e.g. Thu -> Wed = -1 instead of +6),
  // as long as the shifted first unpaid installment stays strictly after any prior paid installment and on/after paidOn.
  let offsetDays = forwardDays === 0 ? 7 : forwardDays;
  if (forwardDays > 3) {
    const backDays = forwardDays - 7; // -3 .. -1
    const candidate = addDaysTo(baseDate, backDays);
    const prevDue = firstUnpaidIdx > 0 ? new Date(loan.schedule[firstUnpaidIdx - 1].dueDate) : null;
    const disbDate = loan.paidOn ? new Date(loan.paidOn) : null;
    const afterPrev = !prevDue || candidate > prevDue;
    const onOrAfterDisb = !disbDate || candidate >= disbDate;
    if (afterPrev && onOrAfterDisb && !isSunday(candidate)) {
      offsetDays = backDays;
    }
  }

  const updatedInstallmentDates = new Map();
  for (let i = firstUnpaidIdx; i < loan.schedule.length; i += 1) {
    let shifted = addDaysTo(new Date(loan.schedule[i].dueDate), offsetDays);
    if (isSunday(shifted)) shifted = addDaysTo(shifted, 1);
    loan.schedule[i].dueDate = shifted;
    updatedInstallmentDates.set(loan.schedule[i].no, shifted);
  }

  loan.collectionDay = newDayNum;
  loan.emiStartDate = loan.schedule[0]?.dueDate || loan.emiStartDate;
  loan.emiEndDate = loan.schedule[loan.schedule.length - 1]?.dueDate || loan.emiEndDate;
  if (!actor.isAdminUser && !viaAdminApproval) {
    loan.otherBranchDayChangeCount = (loan.otherBranchDayChangeCount || 0) + 1;
  }

  loan.dayChangeHistory = loan.dayChangeHistory || [];
  loan.dayChangeHistory.push({
    oldDay: oldDayNum,
    newDay: newDayNum,
    oldDayName: WEEKDAY_NAMES[oldDayNum],
    newDayName: WEEKDAY_NAMES[newDayNum],
    effectiveFromInstallment: loan.schedule[firstUnpaidIdx].no,
    oldSchedule,
    oldEmiStartDate,
    oldEmiEndDate,
    newEmiEndDate: loan.emiEndDate,
    changedBy: actor.userId,
    changedByName: actor.actorName,
    changedByCode: actor.actorCode,
    actorBranch: actor.actorBranchId,
    actorBranchName: actor.actorBranchName,
    isOtherBranch: actor.isOtherBranch,
    isAdminAction: actor.isAdminUser,
    viaAdminApproval,
    approvedBy: approvedBy?._id || undefined,
    approvedByName: approvedBy ? (approvedBy.name || approvedBy.username || approvedBy.employeeCode || 'Admin') : '',
    reason: asString(reason).slice(0, 200),
    changedAt: new Date(),
  });

  loan.markModified('schedule');
  loan.markModified('dayChangeHistory');
  await loan.save();

  // Keep partially paid items on the shifted installments in sync with the new dueDate
  if (updatedInstallmentDates.size) {
    const partialPays = await EmiPayment.find({ loanPayment: loan._id, status: 'paid', installments: { $in: [...updatedInstallmentDates.keys()] } });
    for (const ep of partialPays) {
      let dirty = false;
      for (const it of ep.items || []) {
        const nd = updatedInstallmentDates.get(it.no);
        if (nd) { it.dueDate = nd; dirty = true; }
      }
      if (dirty) await ep.save();
    }
  }

  await audit(req, {
    action: 'loanPayment.weeklyDayChange',
    entity: 'LoanPayment',
    entityId: loan._id,
    before: { loanId: loan.loanId, collectionDay: WEEKDAY_NAMES[oldDayNum], emiEndDate: iso(oldEmiEndDate) },
    after: { loanId: loan.loanId, collectionDay: WEEKDAY_NAMES[newDayNum], emiEndDate: iso(loan.emiEndDate), isOtherBranch: actor.isOtherBranch, viaAdminApproval, reason },
  });
  return loan;
}

/** Admin edits disbursement date (`paidOn`) and/or first installment date (`emiStartDate`) of a Paid Loan. */
export async function changeLoanPaymentDate(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Payment not found');
  const p = await LoanPayment.findOne({ _id: req.params.id, status: 'paid' }).populate('requisition', 'loanDate mode term scheme annualRateBp calculationType emiType amountPaise employeeCode');
  if (!p) throw new HttpError(404, 'Payment not found');

  const today = startOfToday();
  const reason = asString(req.body?.reason).slice(0, 200);
  const wantPaidOn = asString(req.body?.paidOn);
  const wantStart = asString(req.body?.emiStartDate);
  if (!wantPaidOn && !wantStart) throw invalid({ paidOn: 'Provide a new payment date or first installment date' });

  const oldPaidOn = p.paidOn;
  let newPaidOn = oldPaidOn;
  let paidOnChanged = false;
  if (wantPaidOn) {
    const parsed = parseDateOnly(wantPaidOn);
    if (!parsed) throw invalid({ paidOn: 'Enter a valid payment date' });
    if (parsed > today) throw invalid({ paidOn: 'Payment date cannot be in the future' });
    if (p.requisition?.loanDate) {
      const loanDay = parseDateOnly(iso(p.requisition.loanDate));
      if (loanDay && parsed < loanDay) throw invalid({ paidOn: `Payment date cannot be before requisition date (${iso(loanDay)})` });
    }
    if (iso(parsed) !== iso(oldPaidOn)) {
      const earliestEmi = await EmiPayment.findOne({ loanPayment: p._id, status: 'paid' }).sort({ paidOn: 1 }).select('paidOn').lean();
      if (earliestEmi?.paidOn) {
        const firstPayDay = parseDateOnly(iso(earliestEmi.paidOn));
        if (firstPayDay && parsed > firstPayDay) {
          throw invalid({ paidOn: `Disbursement date cannot be after existing EMI payment (${iso(firstPayDay)})` });
        }
      }
      await assertDayCloseUnlocked(p.branch, oldPaidOn);
      await assertDayCloseUnlocked(p.branch, parsed);
      newPaidOn = parsed;
      paidOnChanged = true;
    }
  }

  let scheduleChanged = false;
  if (wantStart && iso(parseDateOnly(wantStart)) !== iso(p.emiStartDate)) {
    const newStart = parseDateOnly(wantStart);
    if (!newStart) throw invalid({ emiStartDate: 'Enter a valid first installment date' });
    if (isSunday(newStart)) throw invalid({ emiStartDate: 'First installment cannot fall on a Sunday' });
    if (newStart < parseDateOnly(iso(newPaidOn))) {
      throw invalid({ emiStartDate: 'First installment date cannot be before loan payment date' });
    }
    if (await LoanSettlement.exists({ loanPayment: p._id, status: 'active' })) {
      throw new HttpError(409, 'Settled loans cannot change installment schedule');
    }
    if (await EmiPayment.exists({ loanPayment: p._id, status: 'paid' })) {
      throw new HttpError(409, 'EMIs have already been collected on this loan. Use Weekly Day Change to shift remaining unpaid installments.');
    }

    const oldSchedule = (p.schedule || []).map((s) => ({ no: s.no, dueDate: s.dueDate }));
    const oldStart = p.emiStartDate;
    const oldEnd = p.emiEndDate;
    const oldDayNum = loanIsoWeekday(p);
    const modeKey = String(p.mode || 'daily').toLowerCase();
    const off = modeKey === 'daily' ? await offDaysFor(p.branch) : null;
    const dueMode = modeKey === 'daily' && off ? { ...MODES.daily, next: dailyNext(off) } : (MODES[modeKey] || MODES.daily);

    for (let i = 0; i < (p.schedule || []).length; i += 1) {
      let due = dueMode.next(newStart, p.schedule[i].no - 1);
      if (isSunday(due)) due = addDaysTo(due, 1);
      p.schedule[i].dueDate = due;
    }
    p.emiStartDate = p.schedule[0]?.dueDate || newStart;
    p.emiEndDate = p.schedule[p.schedule.length - 1]?.dueDate || newStart;
    const newDayNum = isoWeekday(p.emiStartDate);
    if (isWeeklyLoanDoc(p)) p.collectionDay = newDayNum;

    p.dayChangeHistory = p.dayChangeHistory || [];
    p.dayChangeHistory.push({
      oldDay: oldDayNum,
      newDay: newDayNum,
      oldDayName: WEEKDAY_NAMES[oldDayNum],
      newDayName: WEEKDAY_NAMES[newDayNum],
      effectiveFromInstallment: 1,
      oldSchedule,
      oldEmiStartDate: oldStart,
      oldEmiEndDate: oldEnd,
      newEmiEndDate: p.emiEndDate,
      changedBy: req.user._id,
      changedByName: req.user.name || req.user.username || 'Admin',
      changedByCode: req.user.employeeCode || '',
      actorBranch: p.branch,
      actorBranchName: '',
      isOtherBranch: false,
      viaAdminApproval: false,
      reason: reason || 'Payment/schedule date updated by Admin',
      changedAt: new Date(),
    });
    p.markModified('schedule');
    p.markModified('dayChangeHistory');
    scheduleChanged = true;
  }

  if (paidOnChanged) p.paidOn = newPaidOn;
  if (paidOnChanged || scheduleChanged) {
    await p.save();
    if (paidOnChanged && p.group?.code && (p.kind === 'group' || p.loanType === 'group')) {
      syncGroupByCode(p.group.code).catch((err) => console.warn('[GL Commission sync] error:', err.message));
    }
    await audit(req, {
      action: 'loanPayment.changeDate',
      entity: 'LoanPayment',
      entityId: p._id,
      before: { loanId: p.loanId, paidOn: iso(oldPaidOn) },
      after: { loanId: p.loanId, paidOn: iso(p.paidOn), emiStartDate: iso(p.emiStartDate), reason },
    });
  }

  await p.populate(POPULATE);
  res.json({ payment: present(p), message: 'Loan dates updated' });
}

function presentWeeklyRow(p, actor, pendingReq = null, pinDoc = null) {
  const base = present(p);
  const nonAdminHistoryCount = (p.dayChangeHistory || []).filter((h) => !h.viaAdminApproval && !h.isAdminAction).length;
  const used = Math.max(p.otherBranchDayChangeCount || 0, nonAdminHistoryCount);
  const remaining = Math.max(0, BRANCH_DAY_CHANGE_LIMIT - used);
  const canDirect = actor.isAdminUser || remaining > 0;
  return {
    ...base,
    otherBranchDayChangeCount: used,
    borrowerCode: p.group?.code ? p.group.code : (p.lines?.[0]?.code || ''),
    borrowerName: p.group?.code ? p.group.name : (p.lines?.[0]?.name || ''),
    remainingOtherBranchChanges: remaining,
    otherBranchLimit: BRANCH_DAY_CHANGE_LIMIT,
    isOtherBranch: actor.isOtherBranch,
    isSameBranch: actor.isSameBranch,
    isAdminUser: actor.isAdminUser,
    canDirectChange: canDirect,
    limitReached: !actor.isAdminUser && remaining <= 0,
    pinned: Boolean(pinDoc),
    pinnedAt: pinDoc?.updatedAt || pinDoc?.createdAt || null,
    pinnedByName: pinDoc?.pinnedByName || '',
    pendingRequest: pendingReq ? {
      id: pendingReq._id,
      oldDay: pendingReq.oldDay,
      newDay: pendingReq.newDay,
      oldDayName: pendingReq.oldDayName,
      newDayName: pendingReq.newDayName,
      reason: pendingReq.reason || '',
      requestedByName: pendingReq.requestedByName || '',
      requestedByBranchName: pendingReq.requestedByBranchName || '',
      createdAt: pendingReq.createdAt,
    } : null,
    schedule: (p.schedule || []).map((s) => ({ no: s.no, dueDate: iso(s.dueDate), emi: money((s.installmentPaise || 0) + (p.lines?.[0]?.extraEmiPaise || 0)) })),
  };
}

/** Searches Weekly Loans in the caller's allowed branches so staff can change day or request Admin approval. */
export async function searchWeeklyLoanForPin(req, res) {
  const q = asString(req.query.q);
  if (q.length < 2) return res.json({ items: [] });
  const rx = new RegExp(escapeRegex(q), 'i');
  const userBranches = (req.user.branches || []).map(String);
  const reqBranch = String(req.query.branch || '');
  const branchId = (mongoose.isValidObjectId(reqBranch) && (isAdmin(req.user) || userBranches.includes(reqBranch)))
    ? reqBranch
    : (req.user.branches?.[0] || null);

  const loans = await LoanPayment.find({
    status: 'paid',
    ...branchFilter(req.user),
    ...(mongoose.isValidObjectId(reqBranch) && (isAdmin(req.user) || userBranches.includes(reqBranch)) ? { branch: reqBranch } : {}),
    $and: [
      { $or: [{ mode: /^weekly$/i }, { modeLabel: /^weekly$/i }] },
      { $or: [{ loanId: rx }, { formId: rx }, { receiptNo: rx }] },
    ],
  }).populate(POPULATE).sort({ _id: -1 }).limit(20);
  const loanIds = loans.map((l) => l._id);
  const [pins, pendingReqs] = await Promise.all([
    branchId && loanIds.length ? PinnedLoan.find({ branch: branchId, loanPayment: { $in: loanIds }, isActive: true }).lean() : [],
    loanIds.length ? DayChangeRequest.find({ loanPayment: { $in: loanIds }, status: 'pending' }).lean() : [],
  ]);
  const pinMap = new Map(pins.map((x) => [String(x.loanPayment), x]));
  const reqMap = new Map(pendingReqs.map((x) => [String(x.loanPayment), x]));

  const items = [];
  for (const p of loans) {
    // eslint-disable-next-line no-await-in-loop
    const actor = await resolveWeeklyActor(req, p, branchId);
    items.push(presentWeeklyRow(p, actor, reqMap.get(String(p._id)), pinMap.get(String(p._id))));
  }
  res.json({ items });
}

/** Lists weekly loans pinned to the branch panel (admins see their selected branch or all pins). */
export async function listPinnedLoans(req, res) {
  const filter = { isActive: true };
  if (isAdmin(req.user)) {
    if (mongoose.isValidObjectId(String(req.query.branch || ''))) filter.branch = req.query.branch;
  } else {
    filter.branch = { $in: req.user.branches || [] };
  }
  const pins = await PinnedLoan.find(filter).sort({ updatedAt: -1 }).limit(100).lean();
  if (!pins.length) return res.json({ items: [] });

  const loanIds = pins.map((x) => x.loanPayment);
  const [loans, pendingReqs] = await Promise.all([
    LoanPayment.find({ _id: { $in: loanIds }, status: 'paid', ...branchFilter(req.user) }).populate(POPULATE),
    DayChangeRequest.find({ loanPayment: { $in: loanIds }, status: 'pending' }).lean(),
  ]);
  const loanMap = new Map(loans.map((l) => [String(l._id), l]));
  const reqMap = new Map(pendingReqs.map((r) => [String(r.loanPayment), r]));

  const items = [];
  for (const pin of pins) {
    const p = loanMap.get(String(pin.loanPayment));
    if (!p) continue;
    // eslint-disable-next-line no-await-in-loop
    const actor = await resolveWeeklyActor(req, p, pin.branch);
    items.push(presentWeeklyRow(p, actor, reqMap.get(String(p._id)), pin));
  }
  res.json({ items });
}

export async function pinLoan(req, res) {
  const loanPaymentId = req.body?.loanPaymentId;
  if (!mongoose.isValidObjectId(String(loanPaymentId || ''))) throw new HttpError(404, 'Loan not found');
  const p = await LoanPayment.findOne({ _id: loanPaymentId, status: 'paid', ...branchFilter(req.user) });
  if (!p) throw new HttpError(404, 'Loan not found');
  if (!isWeeklyLoanDoc(p)) throw new HttpError(422, 'Only Weekly collection loans can be pinned here');

  const userBranches = (req.user.branches || []).map(String);
  const reqBranch = String(req.body?.branch || '');
  const branchId = (mongoose.isValidObjectId(reqBranch) && (isAdmin(req.user) || userBranches.includes(reqBranch)))
    ? reqBranch
    : (req.user.branches?.[0] || p.branch);
  const pin = await PinnedLoan.findOneAndUpdate(
    { branch: branchId, loanPayment: p._id },
    {
      $set: {
        loanId: p.loanId || p.formId,
        pinnedBy: req.user._id,
        pinnedByName: req.user.name || req.user.username || req.user.employeeCode || 'Staff',
        pinnedByCode: req.user.employeeCode || '',
        note: asString(req.body?.note).slice(0, 200),
        isActive: true,
      },
    },
    { upsert: true, new: true },
  );
  await audit(req, { action: 'loanPayment.pin', entity: 'PinnedLoan', entityId: pin._id, after: { loanId: pin.loanId, branch: String(branchId) } });
  res.status(201).json({ pin });
}

export async function unpinLoan(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Loan not found');
  const filter = { loanPayment: req.params.id, isActive: true };
  if (!isAdmin(req.user)) filter.branch = { $in: req.user.branches || [] };
  else if (mongoose.isValidObjectId(String(req.query.branch || ''))) filter.branch = req.query.branch;
  await PinnedLoan.updateMany(filter, { $set: { isActive: false } });
  res.json({ message: 'Loan unpinned' });
}

/** Direct Weekly Collection Day Change (Admin: unlimited, Branch Staff: max 3 times before Admin approval). */
export async function changeWeeklyCollectionDay(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Loan not found');
  const p = await LoanPayment.findOne({ _id: req.params.id, status: 'paid', ...branchFilter(req.user) }).populate(POPULATE);
  if (!p) throw new HttpError(404, 'Loan not found');

  const actor = await resolveWeeklyActor(req, p, req.body?.branch);
  const nonAdminHistoryCount = (p.dayChangeHistory || []).filter((h) => !h.viaAdminApproval && !h.isAdminAction).length;
  const usedCount = Math.max(p.otherBranchDayChangeCount || 0, nonAdminHistoryCount);
  if (!actor.isAdminUser && usedCount >= BRANCH_DAY_CHANGE_LIMIT) {
    throw new HttpError(403, 'Maximum 3 Day Change Limit Reached. Please Contact Admin.', {
      limit: 'Maximum 3 Day Change Limit Reached. Please Contact Admin.',
    });
  }

  const newDay = Number(req.body?.newDay);
  await applyWeeklyDayShift(req, p, newDay, actor, { reason: req.body?.reason });
  const refreshed = await LoanPayment.findById(p._id).populate(POPULATE);
  res.json({
    loan: presentWeeklyRow(refreshed, actor),
    message: `Collection day updated to ${WEEKDAY_NAMES[newDay]}`,
  });
}

/** Submits a Weekly Day Change Request to Admin (selecting the new day) and pins the loan to the Branch Panel. */
export async function requestWeeklyDayChange(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Loan not found');
  const p = await LoanPayment.findOne({ _id: req.params.id, status: 'paid', ...branchFilter(req.user) });
  if (!p) throw new HttpError(404, 'Loan not found');
  if (!isWeeklyLoanDoc(p)) throw new HttpError(422, 'Only Weekly collection loans support collection day change');
  if (await LoanSettlement.exists({ loanPayment: p._id, status: 'active' })) {
    throw new HttpError(409, 'This loan is already settled/closed');
  }

  const newDay = Number(req.body?.newDay);
  if (!Number.isInteger(newDay) || newDay < 1 || newDay > 6) {
    throw invalid({ newDay: 'Choose a valid collection day (Monday to Saturday)' });
  }
  const oldDay = loanIsoWeekday(p);
  if (newDay === oldDay) throw invalid({ newDay: 'Select a day different from current collection day' });

  const existing = await DayChangeRequest.findOne({ loanPayment: p._id, status: 'pending' });
  if (existing) throw new HttpError(409, 'A day change approval request is already pending for this loan');

  const actor = await resolveWeeklyActor(req, p, req.body?.branch);
  const reqDoc = await DayChangeRequest.create({
    loanPayment: p._id,
    loanId: p.loanId || p.formId,
    loanBranch: p.branch,
    requestedByBranch: actor.actorBranchId,
    requestedByBranchName: actor.actorBranchName,
    requestedBy: req.user._id,
    requestedByName: actor.actorName,
    requestedByCode: actor.actorCode,
    oldDay,
    newDay,
    oldDayName: WEEKDAY_NAMES[oldDay],
    newDayName: WEEKDAY_NAMES[newDay],
    reason: asString(req.body?.reason).slice(0, 200),
  });

  // Ensure the loan stays pinned on the branch panel while Admin reviews the request
  if (actor.actorBranchId) {
    await PinnedLoan.findOneAndUpdate(
      { branch: actor.actorBranchId, loanPayment: p._id },
      {
        $set: {
          loanId: p.loanId || p.formId,
          pinnedBy: req.user._id,
          pinnedByName: actor.actorName,
          pinnedByCode: actor.actorCode,
          isActive: true,
        },
      },
      { upsert: true, new: true },
    ).catch(() => {});
  }

  notifyApprovers({
    branch: p.branch,
    title: 'Weekly Day Change approval needed',
    message: `${actor.actorName} (${actor.actorBranchName || 'Other branch'}) requested changing Loan ${reqDoc.loanId} from ${reqDoc.oldDayName} to ${reqDoc.newDayName} after reaching the 3-change limit.`,
    extraUsers: [req.user._id],
  });
  await audit(req, { action: 'loanPayment.dayChangeRequest', entity: 'DayChangeRequest', entityId: reqDoc._id, after: { loanId: reqDoc.loanId, oldDay: reqDoc.oldDayName, newDay: reqDoc.newDayName } });
  res.status(201).json({ request: reqDoc, message: 'Day change request sent to Admin for approval' });
}

export async function listDayChangeRequests(req, res) {
  const filter = {};
  if (['pending', 'approved', 'rejected'].includes(asString(req.query.status))) {
    filter.status = asString(req.query.status);
  }
  if (!isAdmin(req.user)) {
    const own = req.user.branches || [];
    filter.$or = [{ requestedByBranch: { $in: own } }, { loanBranch: { $in: own } }, { requestedBy: req.user._id }];
  }
  const items = await DayChangeRequest.find(filter)
    .populate('loanBranch', 'code name')
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  res.json({
    items: items.map((x) => ({
      id: x._id,
      loanPaymentId: x.loanPayment,
      loanId: x.loanId,
      loanBranch: x.loanBranch ? `${x.loanBranch.code} — ${x.loanBranch.name}` : '',
      requestedByBranchName: x.requestedByBranchName || '',
      requestedByName: x.requestedByName || '',
      requestedByCode: x.requestedByCode || '',
      oldDay: x.oldDay,
      newDay: x.newDay,
      oldDayName: x.oldDayName,
      newDayName: x.newDayName,
      reason: x.reason || '',
      status: x.status,
      decidedByName: x.decidedByName || '',
      decidedAt: x.decidedAt,
      rejectReason: x.rejectReason || '',
      createdAt: x.createdAt,
    })),
  });
}

export async function decideDayChangeRequest(req, res) {
  if (!mongoose.isValidObjectId(req.params.requestId)) throw new HttpError(404, 'Request not found');
  const reqDoc = await DayChangeRequest.findById(req.params.requestId);
  if (!reqDoc) throw new HttpError(404, 'Request not found');
  if (reqDoc.status !== 'pending') throw new HttpError(409, `This request is already ${reqDoc.status}`);

  const decision = asString(req.body?.decision).toLowerCase();
  if (!['approve', 'reject'].includes(decision)) throw invalid({ decision: 'Choose approve or reject' });

  if (decision === 'reject') {
    const reason = asString(req.body?.reason).slice(0, 200);
    if (reason.length < 2) throw invalid({ reason: 'Enter a reason for rejection' });
    reqDoc.status = 'rejected';
    reqDoc.rejectReason = reason;
    reqDoc.decidedBy = req.user._id;
    reqDoc.decidedByName = req.user.name || req.user.username || 'Admin';
    reqDoc.decidedAt = new Date();
    await reqDoc.save();
    await audit(req, { action: 'loanPayment.dayChangeReject', entity: 'DayChangeRequest', entityId: reqDoc._id, after: { loanId: reqDoc.loanId, reason } });
    return res.json({ message: 'Day change request rejected' });
  }

  const p = await LoanPayment.findOne({ _id: reqDoc.loanPayment, status: 'paid' });
  if (!p) throw new HttpError(404, 'Loan not found');
  const origActor = {
    isAdminUser: false,
    isSameBranch: false,
    isOtherBranch: true,
    userId: reqDoc.requestedBy,
    actorName: reqDoc.requestedByName || 'Staff',
    actorCode: reqDoc.requestedByCode || '',
    actorBranchId: reqDoc.requestedByBranch,
    actorBranchName: reqDoc.requestedByBranchName || '',
  };
  await applyWeeklyDayShift(req, p, reqDoc.newDay, origActor, {
    reason: reqDoc.reason || 'Approved by Admin after 3-change limit',
    viaAdminApproval: true,
    approvedBy: req.user,
  });

  reqDoc.status = 'approved';
  reqDoc.decidedBy = req.user._id;
  reqDoc.decidedByName = req.user.name || req.user.username || 'Admin';
  reqDoc.decidedAt = new Date();
  await reqDoc.save();
  res.json({ message: `Approved: ${reqDoc.loanId} collection day changed from ${reqDoc.oldDayName} to ${reqDoc.newDayName}` });
}
