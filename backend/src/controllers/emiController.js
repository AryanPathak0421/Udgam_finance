import mongoose from 'mongoose';
import { LoanPayment } from '../models/LoanPayment.js';
import { EmiPayment } from '../models/EmiPayment.js';
import { AppEmiCollection } from '../models/AppEmiCollection.js';
import { User } from '../models/User.js';
import { Member } from '../models/Member.js';
import { Company } from '../models/Company.js';
import { BankAccount } from '../models/BankAccount.js';
import { LoanSettlement } from '../models/LoanSettlement.js';
import { DayClose } from '../models/DayClose.js';
import { readBankAccount } from '../services/bankAccountPick.js';
import { assertDayOpen, assertDayCloseUnlocked, defaultWorkDate } from '../services/dayOpen.js';
import { isAppRequest } from '../services/appRequest.js';
import { queueAppEmi } from './appController.js';
import { autoSettleLine } from '../services/autoSettle.js';
import { generateCode } from '../services/codeSequence.js';
import { asString, escapeRegex, parseDateOnly, parsePaging, HttpError, startOfToday } from '../utils/http.js';
import { toMinor } from '../utils/money.js';
import { audit } from '../utils/audit.js';
import { notifyApprovers } from '../services/notify.js';
import { branchFilter, isAdmin, showMobile } from './groupController.js';
import { loadHolidays, offDaysOf, nextWorking, assertNotSundayOrHoliday } from '../services/holidays.js';
import { sendSms } from '../services/sms.js';

const invalid = (errors) => new HttpError(422, 'Please correct the highlighted fields', errors);
const POPULATE = [{ path: 'branch', select: 'code name' }];
const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const money = (p) => (p === undefined || p === null ? null : p / 100);
const DAY = 24 * 3600 * 1000;
const PAY_MODES = ['cash', 'bank', 'upi', 'cheque'];
const KIND_LABEL = { personal: 'Personal', group: 'Group', business: 'Business', msme: 'MSME', product: 'Product' };
// business and MSME loans share a kind; the loan type tells them apart (older records fall back to the kind)
const loanTypeOf = (p) => p.loanType || p.kind || 'personal';
const modeOf = (p) => p.mode || String(p.modeLabel || '').toLowerCase().replace(/[^a-z]/g, '');

/** Loans that were paid out (and not cancelled) matching a Loan ID, form ID, receipt, borrower or group. */
export async function searchLoans(req, res) {
  const q = asString(req.query.q);
  const onlyOpen = req.query.open === '1' || req.query.open === 'true';
  if (q.length < 2) return res.json({ items: [] });
  const rx = new RegExp(escapeRegex(q), 'i');
  const filter = { status: 'paid', ...branchFilter(req.user), $or: [{ loanId: rx }, { formId: rx }, { receiptNo: rx }, { 'lines.code': rx }, { 'lines.name': rx }, { 'group.code': rx }, { 'group.name': rx }] };
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  let items = await LoanPayment.find(filter).populate(POPULATE).sort({ _id: -1 }).limit(onlyOpen ? 60 : 20);
  // a loan is open while some borrower of it still owes EMI (not settled, not fully paid)
  const asOf = startOfToday();
  const openOf = new Map();
  for (const p of items) {
    let open = false;
    for (const line of p.lines) {
      // eslint-disable-next-line no-await-in-loop
      const st = await borrowerState(p, line, asOf);
      if (!st.settled && st.left.length) { open = true; break; }
    }
    openOf.set(String(p._id), open);
  }
  if (onlyOpen) items = items.filter((p) => openOf.get(String(p._id))).slice(0, 20);
  res.json({
    items: items.map((p) => ({
      open: openOf.get(String(p._id)),
      id: p._id, loanId: p.loanId || '', formId: p.formId, kind: p.kind, branch: p.branch ? `${p.branch.code} — ${p.branch.name}` : '',
      who: p.group?.code
        ? (p.lines.length === 1 ? `${p.lines[0].code} — ${p.lines[0].name} (group ${p.group.code} — ${p.group.name})` : `${p.group.code} — ${p.group.name} (${p.lines.length} members)`)
        : `${p.lines[0]?.code} — ${p.lines[0]?.name}`,
      schemeName: p.schemeName, paidOn: iso(p.paidOn), installments: p.installments, amount: money(p.totalAmountPaise),
    })),
  });
}

async function loadLoan(req, id) {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Loan not found');
  const p = await LoanPayment.findOne({ _id: id, status: 'paid', ...branchFilter(req.user) }).populate(POPULATE);
  if (!p) throw new HttpError(404, 'Loan not found');
  return p;
}

/**
 * Installments of one borrower with what was received on each (an EMI can be part paid) and what is due.
 * `received` is the sum received per installment number.
 */
function stateFrom(p, line, received, asOf) {
  const extra = line.extraEmiPaise || 0;
  const day = iso(asOf);
  const sched = Array.isArray(p.schedule) ? p.schedule : [];
  const schedule = sched.map((s) => {
    const amountPaise = s.installmentPaise + extra;
    const paidPaise = Math.min(received.get(s.no)?.paid || 0, amountPaise);
    const remainingPaise = amountPaise - paidPaise;
    const sDay = iso(s.dueDate);
    const isDue = sDay <= day;
    const overdueDays = remainingPaise > 0 && sDay < day
      ? Math.max(0, Math.floor((new Date(`${day}T00:00:00.000Z`).getTime() - new Date(`${sDay}T00:00:00.000Z`).getTime()) / DAY))
      : 0;
    return {
      no: s.no, dueDate: sDay, amountPaise, paidPaise, remainingPaise,
      status: remainingPaise === 0 ? 'paid' : isDue ? 'due' : 'upcoming',
      overdueDays,
      receiptNo: received.get(s.no)?.receipts.join(', ') || '', paidOn: received.get(s.no)?.lastPaidOn || null, paidType: received.get(s.no)?.type || '',
    };
  });
  const sum = (arr, k) => arr.reduce((t, s) => t + s[k], 0);
  const left = schedule.filter((s) => s.remainingPaise > 0);
  const due = left.filter((s) => s.status === 'due');
  return { schedule, left, due, totals: { paid: sum(schedule, 'paidPaise'), due: sum(due, 'remainingPaise'), outstanding: sum(left, 'remainingPaise') } };
}

// The same numbers as stateFrom, without building an object per installment (the collection lists go through thousands of borrowers).
function dueSummary(p, line, received, asOf) {
  const extra = line.extraEmiPaise || 0;
  const isAllDates = !asOf;
  const day = asOf ? iso(asOf) : '9999-12-31';
  const todayStr = iso(startOfToday());
  const sched = Array.isArray(p.schedule) ? p.schedule : [];
  const out = {
    dueCount: 0,
    duePaise: 0,
    outstandingPaise: 0,
    leftCount: 0,
    overdueDays: 0,
    nextDue: '',
    onDatePaise: (sched[0]?.installmentPaise || 0) + extra,
    onDate: isAllDates,
  };
  for (const s of sched) {
    const amountPaise = s.installmentPaise + extra;
    const sDay = iso(s.dueDate);
    if (asOf && sDay === day) {
      out.onDate = true;
      out.onDatePaise += amountPaise;
    }
    const remaining = amountPaise - Math.min(received.get(s.no)?.paid || 0, amountPaise);
    if (remaining <= 0) continue;
    if (!out.leftCount) out.nextDue = sDay;
    out.leftCount += 1;
    out.outstandingPaise += remaining;
    if (isAllDates || sDay <= day) {
      if (!out.dueCount) out.firstDue = sDay;
      out.dueCount += 1;
      out.duePaise += remaining;
      const compareDay = asOf ? day : todayStr;
      if (sDay < compareDay) {
        const diff = Math.floor((new Date(`${compareDay}T00:00:00.000Z`).getTime() - new Date(`${sDay}T00:00:00.000Z`).getTime()) / DAY);
        out.overdueDays = Math.max(out.overdueDays, diff);
      }
    }
  }
  if (out.firstDue) out.nextDue = out.firstDue;
  return out;
}

// What each installment of a borrower has received so far (cancelled receipts do not count).
// If a paid receipt has no per-installment `items` (legacy/fallback record), allocate its `amountPaise` FIFO across unpaid installments.
function receivedMap(pays, p = null, line = null) {
  const map = new Map();
  const unallocated = [];
  pays.forEach((x) => {
    const items = x.items || [];
    if (!items.length && (x.amountPaise || 0) > 0) {
      unallocated.push(x);
      return;
    }
    items.forEach((i) => {
      const cur = map.get(i.no) || { paid: 0, receipts: [], lastPaidOn: null, type: '' };
      cur.paid += i.amountPaise;
      if (!cur.receipts.includes(x.receiptNo)) cur.receipts.push(x.receiptNo);
      const when = iso(x.paidOn);
      if (!cur.lastPaidOn || when > cur.lastPaidOn) cur.lastPaidOn = when;
      cur.type = x.type;
      map.set(i.no, cur);
    });
  });
  if (unallocated.length && p?.schedule?.length) {
    const extra = line?.extraEmiPaise || 0;
    const sorted = [...unallocated].sort((a, b) => new Date(a.paidOn || 0) - new Date(b.paidOn || 0));
    for (const x of sorted) {
      let rest = x.amountPaise || 0;
      const when = iso(x.paidOn);
      for (const s of p.schedule) {
        if (rest <= 0) break;
        const cap = s.installmentPaise + extra;
        const cur = map.get(s.no) || { paid: 0, receipts: [], lastPaidOn: null, type: '' };
        const room = Math.max(0, cap - cur.paid);
        if (!room) continue;
        const take = Math.min(room, rest);
        cur.paid += take;
        if (x.receiptNo && !cur.receipts.includes(x.receiptNo)) cur.receipts.push(x.receiptNo);
        if (!cur.lastPaidOn || when > cur.lastPaidOn) cur.lastPaidOn = when;
        cur.type = x.type || cur.type;
        map.set(s.no, cur);
        rest -= take;
      }
    }
  }
  return map;
}

// A settled borrower (loan or death settlement) has nothing more to pay: the unpaid installments are closed.
function applySettled(st, settled) {
  if (!settled) return st;
  const schedule = st.schedule.map((s) => (s.remainingPaise > 0 ? { ...s, status: 'settled', overdueDays: 0 } : s));
  return { schedule, left: [], due: [], totals: { ...st.totals, due: 0, outstanding: 0 }, settled };
}

export async function borrowerState(p, line, asOf) {
  const [pays, settled] = await Promise.all([
    EmiPayment.find({ loanPayment: p._id, memberCode: line.code, status: 'paid' }).select('items amountPaise receiptNo paidOn type'),
    LoanSettlement.findOne({ loanPayment: p._id, memberCode: line.code, status: 'active' }).select('kind receiptNo settledOn'),
  ]);
  return applySettled(stateFrom(p, line, receivedMap(pays, p, line), asOf), settled ? { kind: settled.kind, receiptNo: settled.receiptNo, on: iso(settled.settledOn) } : null);
}

export { stateFrom, dueSummary, receivedMap, loadLoan, startOfToday };

const scheduleOut = (s) => ({
  no: s.no, dueDate: s.dueDate, amount: money(s.amountPaise), paid: money(s.paidPaise), remaining: money(s.remainingPaise), status: s.status, partial: s.paidPaise > 0 && s.remainingPaise > 0,
  overdueDays: s.overdueDays, receiptNo: s.receiptNo, paidOn: s.paidOn, paidType: s.paidType,
});

/** A loan with every borrower's installments: what was paid, what is due now and what is still to come. */
export async function loanDetail(req, res) {
  const p = await loadLoan(req, req.params.id);
  const asOf = startOfToday();
  const borrowers = [];
  for (const line of p.lines) {
    // eslint-disable-next-line no-await-in-loop
    const st = await borrowerState(p, line, asOf);
    const next = st.left[0];
    borrowers.push({
      member: line.member, code: line.code, name: line.name, emi: money((p.schedule[0]?.installmentPaise || 0) + (line.extraEmiPaise || 0)),
      paidCount: st.schedule.filter((s) => s.status === 'paid').length, paidAmount: money(st.totals.paid), dueCount: st.due.length, dueAmount: money(st.totals.due),
      overdueCount: st.schedule.filter((s) => s.overdueDays > 0).length, outstanding: money(st.totals.outstanding), remaining: st.left.length,
      next: next ? { no: next.no, dueDate: next.dueDate, amount: money(next.remainingPaise) } : null, closed: st.left.length === 0, settled: st.settled || null, schedule: st.schedule.map(scheduleOut),
    });
  }
  res.json({
    loan: {
      id: p._id, loanId: p.loanId || '', formId: p.formId, kind: p.kind, branch: p.branch ? `${p.branch.code} — ${p.branch.name}` : '', group: p.group?.code ? `${p.group.code} — ${p.group.name}` : '',
      schemeName: p.schemeName, modeLabel: p.modeLabel, installments: p.installments, rate: (p.annualRateBp || 0) / 100, paidOn: iso(p.paidOn), emiStartDate: iso(p.emiStartDate), emiEndDate: iso(p.emiEndDate),
      amount: money(p.lines[0]?.amountPaise), receiptNo: p.receiptNo,
    },
    borrowers,
    today: iso(asOf),
  });
}

const present = (e) => ({
  id: e._id, receiptNo: e.receiptNo, loanPaymentId: e.loanPayment, loanId: e.loanId || '', formId: e.formId, type: e.type, memberCode: e.memberCode, memberName: e.memberName, group: e.group || '',
  branch: e.branch?._id ? { id: e.branch._id, code: e.branch.code, name: e.branch.name } : null, installments: e.installments, amount: money(e.amountPaise), paidOn: iso(e.paidOn), payMode: e.payMode,
  reference: e.reference || '', status: e.status, cancelReason: e.cancelReason || '', createdByCode: e.createdByCode || '', createdAt: e.createdAt,
  items: (e.items || []).map((i) => ({ no: i.no, dueDate: iso(i.dueDate), amount: money(i.amountPaise) })),
});

async function readPaidOn(req, p, input) {
  const today = startOfToday();
  if (!input) return defaultWorkDate(p.branch?._id || p.branch, req.user); // the working date of the branch (today when it has no day close)
  const paidOn = parseDateOnly(asString(input));
  if (!paidOn) throw invalid({ paidOn: 'Enter a valid date' });
  if (paidOn > today) throw invalid({ paidOn: 'The payment date cannot be in the future' });
  if (paidOn < p.paidOn) throw invalid({ paidOn: 'The EMI cannot be paid before the loan was paid out' });
  if (!isAdmin(req.user) && today.getTime() - paidOn.getTime() > 30 * DAY) {
    const isRevoked = await DayClose.exists({ branch: p.branch?._id || p.branch, date: paidOn, status: 'revoked' });
    if (!isRevoked) throw invalid({ paidOn: 'The payment date cannot be older than 30 days' });
  }
  return paidOn;
}

/**
 * Receives `amountPaise` from one borrower: it goes to the earliest unpaid installments in order (an installment can be
 * part paid). The receipt is "regular" when only installments that are due were paid, "advance" when it reached
 * installments that are not due yet.
 */
export async function receive(req, p, line, { amountPaise, count, type, paidOn, payMode, reference, bankAccount, npa = false, dueOnly = false, employeeCode = '' }) {
  // Point 23: Block EMI payment posting on Sundays and Holidays
  await assertNotSundayOrHoliday(paidOn || new Date(), p.branch?._id || p.branch);
  // a branch whose day is closed (denomination made) takes no EMI for that day
  await assertDayOpen(p.branch?._id || p.branch, paidOn, req.user);

  // Point 37: Block posting new EMI payment if earlier date's collection is pending approval for this branch
  const branchId = p.branch?._id || p.branch;
  const payDate = paidOn || new Date();
  const payDayStart = new Date(payDate);
  payDayStart.setHours(0, 0, 0, 0);

  if (branchId) {
    const pendingEarlier = await AppEmiCollection.findOne({
      branch: branchId,
      status: 'pending',
      collectedOn: { $lt: payDayStart },
    }).sort({ collectedOn: 1 }).lean();

    if (pendingEarlier) {
      const dStr = new Date(pendingEarlier.collectedOn).toLocaleDateString('en-IN');
      throw new HttpError(400, `Cannot post EMI payment for today. Earlier collection from ${dStr} is still pending approval for this branch. Please approve previous day's collection first.`);
    }
  }

  const st = await borrowerState(p, line, paidOn);
  if (st.settled) throw new HttpError(409, `This loan has been settled (${st.settled.kind === 'writeoff' ? 'written off by the company' : st.settled.kind === 'death' ? 'death settlement' : st.settled.kind === 'auto' ? 'automatic settlement, all installments paid' : 'loan settlement'} ${st.settled.receiptNo}). No EMI is due.`);
  if (!st.left.length) throw new HttpError(409, 'All installments of this loan are already paid');
  let pay = amountPaise;
  let kind = type;
  if (pay === undefined) {
    // by number of installments (the Loan ID screens)
    if (kind === 'regular') {
      if (!st.due.length) throw new HttpError(409, 'No installment is due now. Use Advance EMI Payment to pay ahead.');
      const c = count === undefined ? st.due.length : count;
      if (!Number.isInteger(c) || c < 1 || c > st.due.length) throw invalid({ count: `Choose 1 to ${st.due.length} due installment${st.due.length === 1 ? '' : 's'}` });
      pay = st.due.slice(0, c).reduce((s, x) => s + x.remainingPaise, 0);
    } else {
      if (st.due.length) throw new HttpError(409, `${st.due.length} installment${st.due.length === 1 ? ' is' : 's are'} due. Collect the due EMI first, then pay in advance.`);
      if (!Number.isInteger(count) || count < 1 || count > st.left.length) throw invalid({ count: `Choose 1 to ${st.left.length} installment${st.left.length === 1 ? '' : 's'} to pay in advance` });
      pay = st.left.slice(0, count).reduce((s, x) => s + x.remainingPaise, 0);
    }
  }
  if (!Number.isInteger(pay) || pay < 100) throw invalid({ amount: 'Enter the amount received (₹1 or more, up to 2 decimals)' });
  if (dueOnly && pay > st.totals.due) {
    throw invalid({ amount: st.totals.due > 0 ? `Only the EMI that is due (${money(st.totals.due)}) can be collected here. The next installments are paid under Advance EMI Payment.` : 'No EMI is due on this date. The next installments are paid under Advance EMI Payment.' });
  }
  if (pay > st.totals.outstanding) throw invalid({ amount: `The borrower owes only ${money(st.totals.outstanding)}. The amount cannot be more than that.` });

  // allocate to the earliest unpaid installments
  let rest = pay;
  const items = [];
  for (const row of st.left) {
    if (rest <= 0) break;
    const take = Math.min(row.remainingPaise, rest);
    items.push({ no: row.no, dueDate: new Date(row.dueDate), amountPaise: take, notDue: row.status === 'upcoming' });
    rest -= take;
  }
  if (!kind) kind = items.some((i) => i.notDue) ? 'advance' : 'regular';
  const isNpa = Boolean(npa || (p.emiEndDate && new Date(p.emiEndDate) < paidOn));
  const doc = await EmiPayment.create({
    receiptNo: await generateCode('emiReceipt'), loanPayment: p._id, loanId: p.loanId, formId: p.formId, branch: p.branch._id, type: kind, member: line.member, memberCode: line.code, memberName: line.name,
    group: p.group?.code ? `${p.group.code} — ${p.group.name}` : '', installments: items.map((i) => i.no), items: items.map(({ no, dueDate, amountPaise: a }) => ({ no, dueDate, amountPaise: a })), amountPaise: pay,
    paidOn, payMode, reference: asString(reference).slice(0, 60), bankAccount, npa: isNpa, employeeCode: employeeCode || req.user.employeeCode || '', createdBy: req.user._id, createdByCode: req.user.employeeCode || '',
  });
  // Two collectors paying the same borrower at the same moment: the later one is undone, never over-collected.
  const total = (await EmiPayment.aggregate([{ $match: { loanPayment: p._id, memberCode: line.code, status: 'paid' } }, { $group: { _id: null, t: { $sum: '$amountPaise' } } }]))[0]?.t || 0;
  const scheduled = p.schedule.reduce((s, x) => s + x.installmentPaise + (line.extraEmiPaise || 0), 0);
  if (total > scheduled) {
    await EmiPayment.deleteOne({ _id: doc._id });
    throw new HttpError(409, 'This EMI has just been received by someone else. Reload and try again.');
  }
  await doc.populate(POPULATE);
  // the last installment is paid: the loan closes by itself (auto settle)
  const isSettled = st.totals.outstanding === pay;
  if (isSettled) {
    await autoSettleLine(p, line, paidOn).catch((err) => console.error('auto settle failed', err.message));
  }
  await audit(req, { action: 'emi.pay', entity: 'EmiPayment', entityId: doc._id, after: { receiptNo: doc.receiptNo, loanId: p.loanId, member: line.code, type: kind, installments: doc.installments, amount: pay / 100 } });
  notifyApprovers({
    branch: doc.branch?._id || doc.branch,
    title: 'EMI received',
    message: `EMI payment of ₹${doc.amountPaise / 100} received (Receipt ${doc.receiptNo}) for ${line.name || line.code} (Loan ${p.loanId}).`,
    extraUsers: [req.user._id],
  });

  // Send DLT EMI Collect or Loan Settle SMS
  try {
    const memberMobile = line.mobile || doc.member?.mobile;
    if (memberMobile) {
      if (isSettled) {
        sendSms({
          to: memberMobile,
          type: 'loan_settle',
          amount: Math.round(pay / 100),
          loanId: p.loanId,
        }).catch((err) => console.warn('[LoanSettle SMS] failed:', err.message));
      } else {
        sendSms({
          to: memberMobile,
          type: 'emi_collect',
          amount: Math.round(doc.amountPaise / 100),
          loanId: p.loanId,
        }).catch((err) => console.warn('[EmiCollect SMS] failed:', err.message));
      }
    }
  } catch (err) {
    console.warn('[EmiCollect/Settle SMS] failed:', err.message);
  }

  return doc;
}

const readPayMode = (v) => {
  const payMode = asString(v);
  if (!PAY_MODES.includes(payMode)) throw invalid({ payMode: 'Select how the EMI is paid' });
  return payMode;
};
const readAmount = (v) => {
  if (v === undefined || v === null || String(v).trim() === '') return undefined;
  const a = toMinor(typeof v === 'number' ? String(v) : String(v).trim());
  if (a === null || a < 100) throw invalid({ amount: 'Enter the amount received (₹1 or more, up to 2 decimals)' });
  return a;
};

/** Collects EMI from one borrower of a loan (by amount, or by number of installments). */
export async function payEmi(req, res) {
  const b = req.body || {};
  const p = await loadLoan(req, b.loan);
  const line = p.lines.find((l) => String(l.member) === String(b.member)) || (p.lines.length === 1 && !b.member ? p.lines[0] : null);
  if (!line) throw invalid({ member: 'Select the borrower' });
  const type = asString(b.type);
  if (type && !['regular', 'advance'].includes(type)) throw invalid({ type: 'Choose regular or advance EMI' });
  const amountPaise = readAmount(b.amount);
  if (amountPaise === undefined && !type) throw invalid({ type: 'Choose regular or advance EMI' });
  const payMode = readPayMode(b.payMode);
  const bankAccount = await readBankAccount(b, payMode);
  if (await isAppRequest(req)) {
    const q = await queueAppEmi(req, p, line, { amountPaise, count: b.count === undefined || b.count === '' ? undefined : Number(b.count), type: amountPaise === undefined ? type : undefined, paidOn: await readPaidOn(req, p, b.paidOn), payMode, reference: b.reference, bankAccount });
    return res.status(202).json({ queued: true, requestId: q._id, message: 'Received for approval: it counts once the admin approves it' });
  }
  const doc = await receive(req, p, line, {
    amountPaise, count: b.count === undefined || b.count === '' ? undefined : Number(b.count), type: amountPaise === undefined ? type : undefined,
    paidOn: await readPaidOn(req, p, b.paidOn), payMode, reference: b.reference, bankAccount,
  });
  res.status(201).json({ payment: present(doc) });
}

/** Collects EMI from several borrowers at once (the collection screens); each one is its own receipt. */
export async function collectEmi(req, res) {
  const b = req.body || {};
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) throw invalid({ items: 'Select at least one borrower' });
  if (items.length > 100) throw invalid({ items: 'Collect up to 100 at a time' });
  const payMode = readPayMode(b.payMode);
  const bankAccount = await readBankAccount(b, payMode);
  const fromApp = await isAppRequest(req);
  const results = [];
  for (const it of items) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const p = await loadLoan(req, it.loan);
      const line = p.lines.find((l) => String(l.member) === String(it.member)) || (p.lines.length === 1 && !it.member ? p.lines[0] : null);
      if (!line) throw invalid({ member: 'Select the borrower' });
      const amountPaise = readAmount(it.amount);
      if (amountPaise === undefined) throw invalid({ amount: 'Enter the amount' });
      if (fromApp) {
        // eslint-disable-next-line no-await-in-loop
        const q = await queueAppEmi(req, p, line, { amountPaise, paidOn: await readPaidOn(req, p, b.paidOn), payMode, reference: b.reference, bankAccount });
        results.push({ loan: it.loan, member: it.member, ok: true, queued: true, requestId: q._id, payment: { amount: amountPaise / 100, receiptNo: '' } });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const doc = await receive(req, p, line, { amountPaise, paidOn: await readPaidOn(req, p, b.paidOn), payMode, reference: b.reference, bankAccount, dueOnly: true });
      results.push({ loan: it.loan, member: it.member, ok: true, payment: present(doc) });
    } catch (err) {
      results.push({ loan: it.loan, member: it.member, ok: false, message: err.errors?.amount || err.errors?.paidOn || err.message });
    }
  }
  const paid = results.filter((r) => r.ok);
  res.status(paid.length ? 201 : 200).json({ results, paidCount: paid.length, failedCount: results.length - paid.length, totalAmount: paid.reduce((s, r) => s + r.payment.amount, 0) });
}

/**
 * The collection lists. kind=single: one row per borrower of personal / business / MSME / product loans.
 * kind=group: group loans, grouped by group with every member. Only borrowers with an EMI due on / before the date.
 */
export async function collectionList(req, res) {
  const kindScope = req.query.kind === 'group' ? 'group' : 'single';
  const rawDate = asString(req.query.date).trim();
  const isAllDates = !rawDate || rawDate.toLowerCase() === 'all' || rawDate === 'null' || rawDate === 'undefined';
  let asOf = null;
  let dayStr = 'all';
  let dayStart, dayEnd;

  if (!isAllDates) {
    const dateStr = rawDate.slice(0, 10);
    asOf = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? new Date(`${dateStr}T00:00:00.000Z`) : startOfToday();
    if (!asOf || Number.isNaN(asOf.getTime())) throw invalid({ date: 'Enter a valid date' });
    // Sunday is the weekly off and a holiday of the Holiday Master is a day off: a date that falls on one moves to the next working day
    {
      const holidays = await loadHolidays();
      const own = isAdmin(req.user) ? [] : (req.user.branches || []);
      const asked = mongoose.isValidObjectId(req.query.branch) ? [req.query.branch] : own;
      const off = asked.length === 1 ? offDaysOf(holidays, asked[0]) : new Set(holidays.company); // one branch: its own holidays too; several: only those of every branch
      asOf = nextWorking(asOf, off);
    }
    dayStr = iso(asOf);
    dayStart = new Date(`${dayStr}T00:00:00.000Z`);
    dayEnd = new Date(`${dayStr}T23:59:59.999Z`);
  }
  const filter = { status: 'paid', ...branchFilter(req.user), kind: kindScope === 'group' ? 'group' : { $in: ['personal', 'business', 'product'] } };
  // a chosen branch narrows the user's own branches, it never widens them
  if (mongoose.isValidObjectId(req.query.branch)) {
    const own = filter.branch?.$in?.map(String) ?? (filter.branch ? [String(filter.branch)] : null);
    filter.branch = own && !own.includes(String(req.query.branch)) ? { $in: [] } : req.query.branch;
  }
  // The loans are worked through in batches of 250, so thousands of loans (each with its whole schedule) are never in memory together.
  const loanIds = (await LoanPayment.find(filter).sort({ _id: -1 }).select('_id').limit(20000).lean()).map((x) => x._id);
  const staffSet = new Set();
  const modeSet = new Set();
  const wantStaff = asString(req.query.staff).toUpperCase();
  const wantMode = asString(req.query.mode);
  const wantType = asString(req.query.loanType);
  const wantWeekday = req.query.weekday !== undefined && req.query.weekday !== '' && !isNaN(Number(req.query.weekday)) ? Number(req.query.weekday) : null;
  const q = asString(req.query.q).toLowerCase();
  const rows = [];
  for (let at = 0; at < loanIds.length; at += 250) {
    // eslint-disable-next-line no-await-in-loop
    const batch = await LoanPayment.find({ _id: { $in: loanIds.slice(at, at + 250) } }).select('loanId formId kind loanType mode modeLabel collectionDay employeeCode group branch lines schedule.no schedule.dueDate schedule.installmentPaise').populate(POPULATE).lean(); // only what the list needs: the rest of the schedule is most of a loan's size
    batch.forEach((l) => { if (l.employeeCode) staffSet.add(l.employeeCode); if (modeOf(l)) modeSet.add(modeOf(l)); });
    const pick = batch.filter((l) => {
      if (wantStaff && l.employeeCode !== wantStaff) return false;
      const mode = modeOf(l);
      if (wantMode && mode !== wantMode && (!l.modeLabel || !l.modeLabel.toLowerCase().includes(wantMode.toLowerCase()))) return false;
      if (kindScope !== 'group' && wantType && loanTypeOf(l) !== wantType) return false;
      if (wantWeekday !== null) {
        if (mode === 'daily') return true;
        if (mode === 'weekly' && l.collectionDay >= 1 && l.collectionDay <= 7) {
          if ((l.collectionDay % 7) !== wantWeekday) return false;
        } else {
          const lastDue = l.schedule?.[l.schedule.length - 1]?.dueDate || l.schedule?.[0]?.dueDate;
          if (!lastDue || new Date(lastDue).getDay() !== wantWeekday) return false;
        }
      }
      return true;
    });
    if (!pick.length) continue;

    // what has been received on each installment, for the loans of this batch
    // eslint-disable-next-line no-await-in-loop
    const settledSet = new Set((await LoanSettlement.find({ loanPayment: { $in: pick.map((l) => l._id) }, status: 'active' }).select('loanPayment memberCode').lean()).map((x) => `${x.loanPayment}|${x.memberCode}`));
    // eslint-disable-next-line no-await-in-loop
    const recv = await EmiPayment.aggregate([
      { $match: { loanPayment: { $in: pick.map((l) => l._id) }, status: 'paid' } },
      { $unwind: '$items' },
      { $group: { _id: { lp: '$loanPayment', code: '$memberCode', no: '$items.no' }, paid: { $sum: '$items.amountPaise' } } },
    ]);
    const byKey = new Map();
    recv.forEach((r) => {
      const k = `${r._id.lp}|${r._id.code}`;
      if (!byKey.has(k)) byKey.set(k, new Map());
      byKey.get(k).set(r._id.no, { paid: r.paid, receipts: [] });
    });
    // what was actually received on the chosen date (the receipts dated that day; the old system's records stay out)
    const todayStart = startOfToday();
    const todayEnd = new Date(`${iso(todayStart)}T23:59:59.999Z`);
    const matchPaid = {
      loanPayment: { $in: pick.map((l) => l._id) },
      status: 'paid',
      legacy: { $ne: true },
      paidOn: isAllDates ? { $gte: todayStart, $lte: todayEnd } : { $gte: dayStart, $lte: dayEnd },
    };
    // eslint-disable-next-line no-await-in-loop
    const gotToday = new Map((await EmiPayment.aggregate([
      { $match: matchPaid },
      { $group: { _id: { lp: '$loanPayment', code: '$memberCode' }, paid: { $sum: '$amountPaise' } } },
    ])).map((r) => [`${r._id.lp}|${r._id.code}`, r.paid]));

    for (const l of pick) {
      for (const line of l.lines) {
        if (settledSet.has(`${l._id}|${line.code}`)) continue;
        const st = dueSummary(l, line, byKey.get(`${l._id}|${line.code}`) || new Map(), asOf);
        // group screen: every member of the group is listed, one who owes nothing is shown as paid
        if (!st.dueCount && kindScope !== 'group') continue;
        if (!st.leftCount && kindScope === 'group') continue; // the loan is fully repaid
        const text = `${l.loanId} ${l.formId} ${line.code} ${line.name} ${l.group?.code || ''} ${l.group?.name || ''}`.toLowerCase();
        if (q && !text.includes(q)) continue;
        rows.push({
          loan: l._id, loanId: l.loanId || '', formId: l.formId, kind: l.kind, loanType: loanTypeOf(l), loanTypeLabel: KIND_LABEL[loanTypeOf(l)] || loanTypeOf(l), member: line.member, code: line.code, name: line.name,
          group: l.group?.code ? { code: l.group.code, name: l.group.name } : null, branch: l.branch ? { id: l.branch._id, code: l.branch.code, name: l.branch.name } : null, employeeCode: l.employeeCode || '',
          mode: modeOf(l), modeLabel: l.modeLabel, emi: money((l.schedule[0]?.installmentPaise || 0) + (line.extraEmiPaise || 0)), dueCount: st.dueCount, dueAmount: money(st.duePaise),
          overdueDays: st.overdueDays, nextDueDate: st.nextDue, outstanding: money(st.outstandingPaise),
          status: st.dueCount ? 'due' : 'paid', dueOnDate: st.onDate, emiOnDate: money(st.onDatePaise), collected: money(gotToday.get(`${l._id}|${line.code}`) || 0),
        });
      }
    }
  }
  // the mobile number of every borrower on the list (the collection staff call them); the roles that may not see a full number get it masked
  const mobiles = new Map();
  const codes = [...new Set(rows.map((r) => r.code))];
  for (let at = 0; at < codes.length; at += 1000) {
    // eslint-disable-next-line no-await-in-loop
    (await Member.find({ code: { $in: codes.slice(at, at + 1000) } }).select('code mobile').lean()).forEach((m) => mobiles.set(m.code, m.mobile));
  }
  rows.forEach((r) => { r.mobile = showMobile(req.user, mobiles.get(r.code)) || ''; });
  const staffAll = [...staffSet].sort();
  const staffNames = await User.find({ employeeCode: { $in: staffAll } }).select('name employeeCode branches').populate('branches', 'code name');
  const staff = staffAll.map((c) => {
    const u = staffNames.find((x) => x.employeeCode === c);
    return { code: c, name: u?.name || '', branchCode: (u?.branches || []).map((b) => b.code).join(', '), branchName: (u?.branches || []).map((b) => b.name).join(', ') };
  });
  const modes = [...modeSet];

  if (kindScope === 'group') {
    const groups = new Map();
    rows.forEach((r) => {
      const k = `${r.branch?.id || r.branch?.code || ''}|${r.group?.code || '—'}`;
      if (!groups.has(k)) groups.set(k, { code: r.group?.code || '—', name: r.group?.name || '',  branch: r.branch, employeeCode: r.employeeCode, modeLabel: r.modeLabel, members: [], dueAmount: 0, collected: 0 });
      const g = groups.get(k);
      g.members.push(r);
      g.dueAmount += r.dueAmount;
      g.collected += r.collected;
    });
    // Unpaid: at least one member still owes EMI (the whole group stays here, with its members and the total due).
    // Paid: nobody owes anything and the group had an installment on the date, or was paid today.
    const all = [...groups.values()].sort((a, b) => a.code.localeCompare(b.code)).map((g) => {
      const unpaid = g.members.some((m) => m.status === 'due');
      // the group's total EMI (what all its members pay for one installment: Actual collection)
      const totalEmi = g.members.reduce((t, m) => t + (m.emi || 0), 0);
      // today due is actual collection minus today received (e.g. 1000 actual - 800 received = 200 today due)
      const todayDue = Math.max(0, totalEmi - g.collected);
      return {
        ...g,
        totalEmi,
        todayDue,
        status: unpaid ? 'unpaid' : 'paid',
        paidAmount: g.collected > 0 ? g.collected : totalEmi,
        dueMembers: g.members.filter((m) => m.status === 'due').length,
      };
    }).filter((g) => g.status === 'unpaid' || g.members.some((m) => m.dueOnDate) || g.collected > 0);
    const counts = { unpaid: all.filter((g) => g.status === 'unpaid').length, paid: all.filter((g) => g.status === 'paid').length };
    const want = asString(req.query.status) === 'paid' ? 'paid' : 'unpaid';
    const list = all.filter((g) => g.status === want);
    return res.json({
      groups: list,
      counts,
      status: want,
      staff,
      modes,
      date: dayStr,
      totalDue: list.reduce((s, g) => s + g.dueAmount, 0),
      totalCollected: list.reduce((s, g) => s + g.collected, 0),
      totalEmi: list.reduce((s, g) => s + g.totalEmi, 0),
      totalTodayDue: list.reduce((s, g) => s + g.todayDue, 0),
    });
  }
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 25 });
  rows.sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate) || a.code.localeCompare(b.code));
  res.json({ items: rows.slice(skip, skip + limit), total: rows.length, page, limit, totalPages: Math.max(Math.ceil(rows.length / limit), 1), staff, modes, date: dayStr, totalDue: rows.reduce((s, r) => s + r.dueAmount, 0), totalCollected: rows.reduce((s, r) => s + r.collected, 0) });
}

// aggregate() does not cast strings to ids like find() does
function castBranch(f) {
  const out = { ...f };
  const oid = (x) => new mongoose.Types.ObjectId(String(x));
  if (out.branch && out.branch.$in) out.branch = { $in: out.branch.$in.map(oid) };
  else if (out.branch) out.branch = oid(out.branch);
  return out;
}

export async function listEmiPayments(req, res) {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 25 });
  const filter = { ...branchFilter(req.user), status: req.query.status === 'cancelled' ? 'cancelled' : 'paid' };
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  if (['regular', 'advance'].includes(asString(req.query.type))) filter.type = req.query.type;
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
    filter.$or = [{ receiptNo: rx }, { loanId: rx }, { formId: rx }, { memberCode: rx }, { memberName: rx }, { group: rx }, { reference: rx }];
  }
  const [items, total, sum] = await Promise.all([
    EmiPayment.find(filter).populate(POPULATE).sort({ createdAt: -1 }).skip(skip).limit(limit),
    EmiPayment.countDocuments(filter),
    EmiPayment.aggregate([{ $match: castBranch(filter) }, { $group: { _id: null, amountPaise: { $sum: '$amountPaise' } } }]),
  ]);
  res.json({ items: items.map(present), page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1), totalAmount: money(sum[0]?.amountPaise || 0) });
}

export async function getEmiPayment(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Payment not found');
  const e = await EmiPayment.findOne({ _id: req.params.id, ...branchFilter(req.user) }).populate(POPULATE);
  if (!e) throw new HttpError(404, 'Payment not found');
  res.json({ payment: present(e) });
}

/** Admin cancels an EMI collection made by mistake - only the latest one of that borrower, so the order of installments holds. */
export async function cancelEmiPayment(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Payment not found');
  const e = await EmiPayment.findOne({ _id: req.params.id, status: 'paid' });
  if (!e) throw new HttpError(404, 'Payment not found');
  const reason = asString(req.body?.reason);
  if (reason.length < 3 || reason.length > 200) throw invalid({ reason: 'Enter the reason (3–200 characters)' });
  const later = await EmiPayment.exists({ loanPayment: e.loanPayment, memberCode: e.memberCode, status: 'paid', createdAt: { $gt: e.createdAt } });
  if (later) throw new HttpError(409, 'A later EMI of this borrower exists. Cancel the latest one first.');
  e.status = 'cancelled';
  e.cancelReason = reason;
  e.cancelledAt = new Date();
  await e.save();
  await audit(req, { action: 'emi.cancel', entity: 'EmiPayment', entityId: e._id, after: { receiptNo: e.receiptNo, reason } });
  res.json({ message: 'EMI payment cancelled' });
}

/** Admin changes the received date (`paidOn`) of an EMI receipt, verifying Day Close locks and recalculating regular/advance type. */
export async function changeEmiPaymentDate(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Payment not found');
  const e = await EmiPayment.findOne({ _id: req.params.id, status: 'paid' });
  if (!e) throw new HttpError(404, 'Payment not found');

  const newPaidOn = parseDateOnly(asString(req.body?.paidOn));
  if (!newPaidOn) throw invalid({ paidOn: 'Enter a valid payment date' });
  const today = startOfToday();
  if (newPaidOn > today) throw invalid({ paidOn: 'Payment date cannot be in the future' });

  const oldIso = iso(e.paidOn);
  const newIso = iso(newPaidOn);
  const reason = asString(req.body?.reason).slice(0, 200);
  if (oldIso === newIso) {
    await e.populate(POPULATE);
    return res.json({ payment: present(e), message: 'Date is already set to this date' });
  }

  await assertNotSundayOrHoliday(newPaidOn, e.branch);
  const lp = e.loanPayment ? await LoanPayment.findById(e.loanPayment).select('paidOn emiEndDate').lean() : null;
  if (lp?.paidOn) {
    const disbDay = parseDateOnly(iso(lp.paidOn));
    if (disbDay && newPaidOn < disbDay) {
      throw invalid({ paidOn: `EMI payment date cannot be before loan disbursement (${iso(lp.paidOn)})` });
    }
  }

  await assertDayCloseUnlocked(e.branch, e.paidOn);
  await assertDayCloseUnlocked(e.branch, newPaidOn);

  const oldPaidOn = e.paidOn;
  const oldType = e.type;
  e.paidOn = newPaidOn;
  if (Array.isArray(e.items) && e.items.length) {
    const isAdvance = e.items.some((i) => i.dueDate && parseDateOnly(iso(i.dueDate)) > newPaidOn);
    e.type = isAdvance ? 'advance' : 'regular';
  }
  if (lp?.emiEndDate) {
    const endDay = parseDateOnly(iso(lp.emiEndDate));
    if (endDay) e.npa = newPaidOn > endDay;
  }
  await e.save();

  // Keep auto-settlement date in sync when this receipt closed the final installment
  await LoanSettlement.updateOne(
    { loanPayment: e.loanPayment, memberCode: e.memberCode, kind: 'auto', status: 'active', settledOn: oldPaidOn },
    { $set: { settledOn: newPaidOn } },
  ).catch(() => {});

  await e.populate(POPULATE);
  await audit(req, {
    action: 'emi.changeDate',
    entity: 'EmiPayment',
    entityId: e._id,
    before: { receiptNo: e.receiptNo, paidOn: oldIso, type: oldType },
    after: { receiptNo: e.receiptNo, paidOn: newIso, type: e.type, reason },
  });
  res.json({ payment: present(e), message: `Receipt ${e.receiptNo} date changed from ${oldIso} to ${newIso}` });
}

import { createPaymentLink, fetchPaymentLink, razorpayConfigured, razorpayTestMode } from '../services/razorpay.js';

export async function getCompanyQr(req, res) {
  const { amount = 0, loanId = '', memberName = '', branch = '' } = req.query;
  const company = await Company.findOne().lean();
  let bankFilter = { isActive: true, isDeleted: false };
  if (mongoose.isValidObjectId(branch)) {
    bankFilter.$or = [{ branches: branch }, { branches: { $size: 0 } }, { branches: { $exists: false } }];
  }
  const bank = (await BankAccount.findOne(bankFilter).lean()) || (await BankAccount.findOne({ isActive: true, isDeleted: false }).lean());

  const companyName = company?.name || 'Udgam Microfinance';
  const upiId = bank?.accountNumber ? `${bank.accountNumber}@bank` : 'udgamfinance@upi';

  const upiString = `upi://pay?pa=${upiId}&pn=${encodeURIComponent(companyName)}&am=${amount}&cu=INR&tn=${encodeURIComponent(`Loan ${loanId} EMI - ${memberName}`.trim())}`;
  const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=260x260&data=${encodeURIComponent(upiString)}`;

  // Razorpay: the QR is a payment link of exactly this amount (it works with any UPI app); the status is asked back with /company-qr/status/:linkId
  let razorpay = null;
  let qrImage = qrImageUrl;
  if (razorpayConfigured() && Number(amount) >= 1) {
    try {
      const link = await createPaymentLink({
        amountPaise: Math.round(Number(amount) * 100),
        description: `EMI ${loanId || ''} ${memberName || ''}`.trim(),
        referenceId: `QR${Date.now()}`,
        notes: { loanId: String(loanId || ''), member: String(memberName || ''), by: req.user?.employeeCode || '' },
      });
      razorpay = { linkId: link.id, shortUrl: link.short_url, testMode: razorpayTestMode() };
      qrImage = `https://api.qrserver.com/v1/create-qr-code/?size=260x260&data=${encodeURIComponent(link.short_url)}`;
    } catch (err) {
      console.warn('[company-qr] Razorpay link failed, the plain UPI QR is shown:', err.message);
    }
  }

  res.json({
    companyName,
    upiId,
    amount: Number(amount),
    loanId,
    memberName,
    bankName: bank?.bankName || '',
    accountNumber: bank?.accountNumber || '',
    upiString,
    qrImageUrl: qrImage,
    razorpay,
  });
}

/** Has the Razorpay payment of a QR been made? (asked again and again by the screen that shows the QR) */
export async function getCompanyQrStatus(req, res) {
  const link = await fetchPaymentLink(String(req.params.linkId || ''));
  const paid = link.status === 'paid';
  const pay = (link.payments || []).find((x) => x.status === 'captured') || (link.payments || [])[0];
  res.json({ status: link.status, paid, amount: (link.amount_paid || link.amount || 0) / 100, paymentId: paid ? pay?.payment_id || '' : '' });
}

