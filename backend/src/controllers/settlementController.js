import { assertDayOpen, defaultWorkDate } from '../services/dayOpen.js';
import { offDaysFor, isOff, nextWorking } from '../services/holidays.js';
import { readBankAccount } from '../services/bankAccountPick.js';
import mongoose from 'mongoose';
import { LoanSettlement } from '../models/LoanSettlement.js';
import { LoanPayment } from '../models/LoanPayment.js';
import { AppEmiCollection } from '../models/AppEmiCollection.js';
import { Member } from '../models/Member.js';
import { DeathRequest } from '../modules/employee/employeeAppModel.js';
import { generateCode } from '../services/codeSequence.js';
import { asString, escapeRegex, parseDateOnly, parsePaging, HttpError } from '../utils/http.js';
import { toMinor } from '../utils/money.js';
import { audit } from '../utils/audit.js';
import { notifyApprovers } from '../services/notify.js';
import { branchFilter } from './groupController.js';
import { borrowerState, loadLoan, startOfToday } from './emiController.js';
import { syncGroupByCode } from '../services/groupLeaderPayout.js';

const syncSettlementGroup = (groupText) => {
  const code = String(groupText || '').split(/\s+—\s+/)[0].trim();
  if (code) syncGroupByCode(code).catch(() => {});
};

const invalid = (errors) => new HttpError(422, 'Please correct the highlighted fields', errors);
const POPULATE = [{ path: 'branch', select: 'code name' }];
const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const money = (p) => (p === undefined || p === null ? null : p / 100);
const DOC_RE = /^data:(application\/pdf|image\/png|image\/jpeg);base64,[A-Za-z0-9+/=]+$/;
const MAX_DOC_CHARS = 1_100_000; // ~800 KB file

/** The borrower of a loan (a group loan has one line per member). */
function findLine(p, memberId) {
  const line = p.lines.find((l) => String(l.member) === String(memberId)) || (p.lines.length === 1 && !memberId ? p.lines[0] : null);
  if (!line) throw invalid({ member: 'Select the borrower' });
  return line;
}

const present = (s, { full = false } = {}) => ({
  id: s._id, kind: s.kind, receiptNo: s.receiptNo, loanPaymentId: s.loanPayment, loanId: s.loanId || '', formId: s.formId,
  branch: s.branch?._id ? { id: s.branch._id, code: s.branch.code, name: s.branch.name } : null,
  auto: s.kind === 'auto', memberCode: s.memberCode, memberName: s.memberName, group: s.group || '', outstanding: money(s.outstandingPaise), amount: money(s.amountPaise), waiver: money(s.waiverPaise),
  payMode: s.payMode || '', reference: s.reference || '', settledOn: iso(s.settledOn), remark: s.remark || '', deathDate: iso(s.deathDate), claimRef: s.claimRef || '',
  verifier: s.verifier?.code ? { code: s.verifier.code, name: s.verifier.name } : null, status: s.status, cancelReason: s.cancelReason || '', createdAt: s.createdAt,
  deathPhotos: Array.isArray(s.deathPhotos) ? s.deathPhotos : [],
  houseVisitPhoto: s.houseVisitPhoto || null,
  ...(full ? { certificate: s.certificate || null } : { hasCertificate: s.kind === 'death' }),
});

/** Closes all other active running loans for a deceased member so no loan remains active. */
export async function closeAllLoansForDeceasedMember({
  memberId,
  memberCode,
  settledOn,
  deathDate,
  certificate,
  deathPhotos,
  houseVisitPhoto,
  sourceReceiptNo,
  verifier,
  user,
  primaryLoanPaymentId,
}) {
  if (!memberId && !memberCode) return [];
  const orConds = [];
  if (memberId && mongoose.isValidObjectId(memberId)) orConds.push({ 'lines.member': memberId });
  if (memberCode) orConds.push({ 'lines.code': new RegExp(`^${memberCode}$`, 'i') });
  if (!orConds.length) return [];

  const filter = {
    status: 'paid',
    $or: orConds,
  };
  if (primaryLoanPaymentId) filter._id = { $ne: primaryLoanPaymentId };

  const activeLoans = await LoanPayment.find(filter).populate('group branch');
  const closedSettlements = [];

  for (const p of activeLoans) {
    const line = (p.lines || []).find((l) =>
      (memberId && String(l.member) === String(memberId)) ||
      (memberCode && String(l.code).toUpperCase() === String(memberCode).toUpperCase())
    );
    if (!line) continue;

    // Check if an active settlement already exists for this member on this loan
    const existing = await LoanSettlement.findOne({
      $or: [
        { loanPayment: p._id, memberCode: line.code },
        ...(p.loanId ? [{ loanId: p.loanId, memberCode: line.code }] : []),
      ],
      status: { $in: ['active', 'pending'] },
    });
    if (existing) {
      if (existing.status === 'pending') {
        existing.status = 'active';
        existing.settledOn = settledOn || new Date();
        await existing.save();
        closedSettlements.push(existing);
      }
      continue;
    }

    let outstandingPaise = 0;
    let alreadySettled = false;
    try {
      const st = await borrowerState(p, line, settledOn || startOfToday());
      outstandingPaise = st.totals?.outstanding || 0;
      alreadySettled = Boolean(st.settled) || !st.left?.length;
    } catch {
      outstandingPaise = line.amountPaise || 0;
    }
    if (alreadySettled || outstandingPaise <= 0) continue;

    const receiptNo = await generateCode('settlementReceipt').catch(() => `DTH-${Date.now().toString().slice(-8)}`);
    const autoSettlement = await LoanSettlement.create({
      kind: 'death',
      receiptNo,
      loanPayment: p._id,
      loanId: p.loanId || p.formId,
      formId: p.formId || p.loanId,
      branch: p.branch?._id || p.branch,
      member: line.member,
      memberCode: line.code,
      memberName: line.name,
      group: p.group?.code ? `${p.group.code} — ${p.group.name}` : '',
      outstandingPaise,
      amountPaise: 0,
      waiverPaise: outstandingPaise,
      settledOn: settledOn || startOfToday(),
      deathDate: deathDate || new Date(),
      certificate: certificate || '',
      deathPhotos: Array.isArray(deathPhotos) ? deathPhotos : [],
      houseVisitPhoto: houseVisitPhoto || '',
      remark: `[Auto-closed: Member Demise] All loans settled under Death Settlement (${sourceReceiptNo || 'Member Demised'})`,
      verifier: verifier || { code: user?.employeeCode || '', name: user?.name || '' },
      status: 'active',
      createdBy: user?._id,
    }).catch((err) => {
      console.error('Error auto-settling sibling loan on member death:', err);
      return null;
    });

    if (autoSettlement) {
      closedSettlements.push(autoSettlement);
    }
  }
  return closedSettlements;
}

/** What the settlement screens show for one borrower of a loan: the outstanding and who verifies. */
export async function preview(req, res) {
  const p = await loadLoan(req, req.query.loan);
  const line = findLine(p, req.query.member);
  let asOf = await defaultWorkDate(p.branch?._id || p.branch, req.user);
  const off = await offDaysFor(p.branch?._id || p.branch);
  if (isOff(asOf, off)) asOf = nextWorking(asOf, off);
  const [st, pendingApps] = await Promise.all([
    borrowerState(p, line, asOf),
    AppEmiCollection.find({ loanPayment: p._id, memberCode: line.code, status: 'pending' }).select('receiptNo amountPaise collectedOn payMode').lean(),
  ]);
  const pendingPaise = pendingApps.reduce((s, a) => s + (a.amountPaise || 0), 0);
  const nextDue = st.left[0];
  const guarantor = line.member ? (await Member.findById(line.member).select('guarantor.name guarantor.mobile guarantor.deceasedOn guarantor.deathRecordedByCode'))?.guarantor : null;
  res.json({
    loan: { id: p._id, loanId: p.loanId || '', formId: p.formId, kind: p.kind, branch: p.branch ? `${p.branch.code} — ${p.branch.name}` : '', group: p.group?.code ? `${p.group.code} — ${p.group.name}` : '', schemeName: p.schemeName, modeLabel: p.modeLabel, installments: p.installments, paidOn: iso(p.paidOn), amount: money(line.amountPaise) },
    borrower: { member: line.member, code: line.code, name: line.name },
    state: {
      settled: st.settled || null,
      paid: money(st.totals.paid), outstanding: money(st.totals.outstanding), due: money(st.totals.due), remainingInstallments: st.left.length, paidInstallments: st.schedule.filter((s) => s.status === 'paid').length,
      nextDue: nextDue ? { no: nextDue.no, dueDate: nextDue.dueDate, amount: money(nextDue.remainingPaise) } : null,
      pendingAmount: money(pendingPaise),
      pendingCollections: pendingApps.map((a) => ({ receiptNo: a.receiptNo || '', amount: money(a.amountPaise), collectedOn: iso(a.collectedOn), payMode: a.payMode })),
    },
    guarantor: guarantor?.name ? { name: guarantor.name, mobile: guarantor.mobile || '', deceasedOn: iso(guarantor.deceasedOn), recordedBy: guarantor.deathRecordedByCode || '' } : null,
    verifier: { code: req.user.employeeCode || '', name: req.user.name || '' },
    today: iso(asOf),
    canWaive: false,
  });
}

async function prepare(req, b) {
  const p = await loadLoan(req, b.loan);
  const line = findLine(p, b.member);
  const adminUser = ['super_admin', 'admin'].includes(req.user?.role);
  // a settlement is made on the working date of the branch: Sundays & holidays skipped; admin may choose a back date
  let workDate = await defaultWorkDate(p.branch?._id || p.branch, req.user);
  const off = await offDaysFor(p.branch?._id || p.branch);
  if (isOff(workDate, off)) workDate = nextWorking(workDate, off);

  let settledOn = workDate;
  if (b.settledOn) {
    const picked = parseDateOnly(asString(b.settledOn));
    if (!picked) throw invalid({ settledOn: 'Enter a valid settlement date' });
    if (iso(picked) !== iso(workDate)) {
      if (!adminUser) throw invalid({ settledOn: 'The settlement date is the working date of the branch and cannot be changed' });
      if (picked > workDate) throw invalid({ settledOn: 'The settlement date cannot be in the future' });
      settledOn = picked;
    }
  }
  if (settledOn < p.paidOn) throw invalid({ settledOn: 'The settlement cannot be before the loan was paid out' });
  const st = await borrowerState(p, line, settledOn);
  if (st.settled) throw new HttpError(409, `This loan is already settled (${st.settled.receiptNo})`);
  if (!st.left.length) throw new HttpError(409, 'All installments of this loan are already paid, so there is nothing to settle');
  return { p, line, settledOn, outstandingPaise: st.totals.outstanding };
}

async function save(req, p, line, data) {
  if (data.status !== 'pending') {
    await assertDayOpen(p.branch._id, data.settledOn, req.user);
  }
  try {
    const created = await LoanSettlement.create({
      ...data, receiptNo: await generateCode('settlementReceipt'), loanPayment: p._id, loanId: p.loanId, formId: p.formId, branch: p.branch._id, member: line.member, memberCode: line.code,
      memberName: line.name, group: p.group?.code ? `${p.group.code} — ${p.group.name}` : '', createdBy: req.user._id,
    });
    if (created.status === 'active' && p.group?.code) syncGroupByCode(p.group.code).catch(() => {});
    return created;
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, 'This loan has just been settled. Reload and check.');
    throw err;
  }
}

/** Loan settlement: the borrower closes the loan by paying what is left (a lower amount needs a waiver, by a manager). */
export async function settleLoan(req, res) {
  const b = req.body || {};
  const { p, line, settledOn, outstandingPaise } = await prepare(req, b);
  const amountPaise = toMinor(typeof b.amount === 'number' ? String(b.amount) : asString(b.amount));
  if (amountPaise === null || amountPaise < 0) throw invalid({ amount: 'Enter the settlement amount received (0 or more, up to 2 decimals)' });
  // A loan is closed only by paying everything that is outstanding: ₹9,999 does not settle a loan of ₹10,000.
  if (amountPaise !== outstandingPaise) throw invalid({ amount: `The settlement amount must be exactly the outstanding ₹${outstandingPaise / 100}. ${amountPaise < outstandingPaise ? `₹${amountPaise / 100} is not enough to settle the loan.` : 'It cannot be more than that.'}` });
  const waiverPaise = 0;
  const remark = asString(b.remark).slice(0, 300);
  let payMode;
  let bankAccount;
  if (amountPaise > 0) {
    payMode = asString(b.payMode);
    if (!['cash', 'bank', 'upi', 'cheque'].includes(payMode)) throw invalid({ payMode: 'Select how the amount is paid' });
    bankAccount = await readBankAccount(b, payMode);
  }
  const s = await save(req, p, line, { kind: 'loan', outstandingPaise, amountPaise, waiverPaise, payMode, bankAccount, reference: asString(b.reference).slice(0, 60), settledOn, remark });
  await s.populate(POPULATE);
  await audit(req, { action: 'settlement.loan', entity: 'LoanSettlement', entityId: s._id, after: { receiptNo: s.receiptNo, loanId: p.loanId, member: line.code, outstanding: outstandingPaise / 100, received: amountPaise / 100, waiver: waiverPaise / 100 } });
  notifyApprovers({
    branch: s.branch?._id || s.branch,
    title: 'Loan settled',
    message: `Loan ${p.loanId} for ${line.name || line.code} settled (Receipt ${s.receiptNo}). Received: ₹${amountPaise / 100}, Waived: ₹${waiverPaise / 100}.`,
    extraUsers: [req.user._id],
  });
  res.status(201).json({ settlement: present(s) });
}

/**
 * Death settlement: the borrower died. The outstanding is settled (written off against the insurance), the verifying
 * employee and the death certificate are kept, and the member is blocked automatically.
 */
export async function settleDeath(req, res) {
  const b = { ...(req.body || {}) };
  const isAdminUser = ['super_admin', 'admin'].includes(req.user.role);
  const today = startOfToday();
  if (b.settledOn && !isAdminUser && iso(parseDateOnly(asString(b.settledOn))) !== iso(today)) {
    throw invalid({ settledOn: 'The settlement date is today and cannot be changed' });
  }
  if (!isAdminUser) delete b.settledOn;
  const { p, line, settledOn, outstandingPaise } = await prepare(req, b);
  if (!isAdminUser && settledOn.getTime() !== today.getTime()) throw invalid({ settledOn: 'The settlement date is today and cannot be changed' });
  const deathDate = parseDateOnly(asString(b.deathDate));
  if (!deathDate) throw invalid({ deathDate: 'Enter the date of death' });
  if (deathDate > today) throw invalid({ deathDate: 'The date of death cannot be in the future' });
  if (deathDate < p.paidOn) throw invalid({ deathDate: 'The date of death is before the loan was paid out' });
  if (settledOn < deathDate) throw invalid({ settledOn: 'The settlement cannot be before the date of death' });
  const remark = asString(b.remark).slice(0, 300);
  const certificate = typeof b.certificate === 'string' ? b.certificate : '';
  if (!certificate) throw invalid({ certificate: 'Upload the death certificate' });
  if (!DOC_RE.test(certificate)) throw invalid({ certificate: 'The death certificate must be a PDF or an image' });
  if (certificate.length > MAX_DOC_CHARS) throw invalid({ certificate: 'The death certificate must be 800 KB or smaller' });

  // Check if there is already an active or pending settlement for this member on this loan
  const existing = await LoanSettlement.findOne({
    loanPayment: p._id,
    memberCode: line.code,
    status: { $in: ['active', 'pending'] },
  });
  if (existing) {
    if (existing.status === 'pending') {
      throw new HttpError(409, `A death settlement request is already pending approval (${existing.receiptNo})`);
    }
    throw new HttpError(409, `This loan is already settled (${existing.receiptNo})`);
  }

  const verifier = { code: req.user.employeeCode || '', name: req.user.name || '' };
  const status = isAdminUser ? 'active' : 'pending';

  const s = await save(req, p, line, {
    kind: 'death', outstandingPaise, amountPaise: 0, waiverPaise: outstandingPaise, settledOn, remark, deathDate, certificate,
    deathPhotos: Array.isArray(b.deathPhotos) ? b.deathPhotos.filter(Boolean).slice(0, 3) : [],
    houseVisitPhoto: b.houseVisitPhoto || '',
    claimRef: asString(b.claimRef).slice(0, 60), verifier, status,
  });
  // After an approved death settlement the member is blocked (the same record the Block / Unblock screen keeps).
  let blocked = false;
  if (status === 'active' && line.member) {
    // Close ALL active loans of this member across the software
    await closeAllLoansForDeceasedMember({
      memberId: line.member,
      memberCode: line.code,
      settledOn,
      deathDate,
      certificate,
      deathPhotos: Array.isArray(b.deathPhotos) ? b.deathPhotos.filter(Boolean).slice(0, 3) : [],
      houseVisitPhoto: b.houseVisitPhoto || '',
      sourceReceiptNo: s.receiptNo,
      verifier,
      user: req.user,
      primaryLoanPaymentId: p._id,
    });

    const m = await Member.findById(line.member).select('isBlocked');
    if (m && !m.isBlocked) {
      await Member.updateOne({ _id: m._id }, { $set: { isBlocked: true }, $push: { blockHistory: { action: 'block', reason: `Death settlement ${s.receiptNo} (died on ${iso(deathDate)})`, at: new Date(), by: req.user._id, byCode: verifier.code } } });
      blocked = true;
    }
  }
  await s.populate(POPULATE);
  await audit(req, {
    action: isAdminUser ? 'settlement.death' : 'settlement.deathRequest',
    entity: 'LoanSettlement',
    entityId: s._id,
    after: { receiptNo: s.receiptNo, loanId: p.loanId, member: line.code, deathDate: iso(deathDate), outstanding: outstandingPaise / 100, status, blocked },
  });
  notifyApprovers({
    branch: s.branch?._id || s.branch,
    title: isAdminUser ? 'Death settlement' : 'Death settlement request',
    message: isAdminUser
      ? `Loan ${p.loanId} for ${line.name || line.code} closed under death settlement (Receipt ${s.receiptNo}). All active loans closed.`
      : `Death settlement request submitted for Loan ${p.loanId} (${line.name || line.code}) awaiting Admin approval.`,
    extraUsers: [req.user._id],
  });
  res.status(201).json({ settlement: present(s), pending: status === 'pending', memberBlocked: blocked });
}

/**
 * Guarantor death: the guarantor of a member has died.
 * If closeLoan is selected, closes the loan under guarantor demise settlement;
 * otherwise records the guarantor demise so guarantor can be changed before future loans.
 */
export async function recordGuarantorDeath(req, res) {
  const b = req.body || {};
  const p = await loadLoan(req, b.loan);
  const line = findLine(p, b.member);
  const m = await Member.findOne({ _id: line.member, isDeleted: false }).select('code name guarantor.name guarantor.deceasedOn');
  if (!m || !m.guarantor?.name) throw new HttpError(409, 'This member has no guarantor');
  if (m.guarantor.deceasedOn && !b.closeLoan) throw new HttpError(409, `The death of the guarantor ${m.guarantor.name} is already recorded (${iso(m.guarantor.deceasedOn)})`);
  const today = startOfToday();
  const deathDate = parseDateOnly(asString(b.deathDate));
  if (!deathDate) throw invalid({ deathDate: 'Enter the date of death' });
  if (deathDate > today) throw invalid({ deathDate: 'The date of death cannot be in the future' });
  const certificate = typeof b.certificate === 'string' ? b.certificate : '';
  if (!certificate) throw invalid({ certificate: 'Upload the death certificate' });
  if (!DOC_RE.test(certificate)) throw invalid({ certificate: 'The death certificate must be a PDF or an image' });
  if (certificate.length > MAX_DOC_CHARS) throw invalid({ certificate: 'The death certificate must be 800 KB or smaller' });

  const cleanDeathPhotos = Array.isArray(b.deathPhotos) ? b.deathPhotos.filter(Boolean).slice(0, 3) : [];
  const houseVisitPhoto = b.houseVisitPhoto || '';

  await Member.updateOne({ _id: m._id }, { $set: {
    'guarantor.deceasedOn': deathDate,
    'guarantor.deathCertificate': certificate,
    'guarantor.deathPhotos': cleanDeathPhotos,
    'guarantor.houseVisitPhoto': houseVisitPhoto,
    'guarantor.deathRemark': asString(b.remark).slice(0, 300),
    'guarantor.deathRecordedAt': new Date(),
    'guarantor.deathRecordedByCode': req.user.employeeCode || '',
  } });

  let loanSettled = null;
  // If closeLoan option selected, close this loan under death settlement
  if (b.closeLoan) {
    let settledOn = await defaultWorkDate(p.branch?._id || p.branch, req.user);
    const off = await offDaysFor(p.branch?._id || p.branch);
    if (isOff(settledOn, off)) settledOn = nextWorking(settledOn, off);
    const st = await borrowerState(p, line, settledOn);
    const outstandingPaise = st.totals.outstanding || line.amountPaise || 0;
    const receiptNo = await generateCode('settlementReceipt');
    loanSettled = await LoanSettlement.create({
      kind: 'death',
      receiptNo,
      loanPayment: p._id,
      loanId: p.loanId,
      formId: p.formId,
      branch: p.branch._id,
      member: line.member,
      memberCode: line.code,
      memberName: `${line.name} (Guarantor: ${m.guarantor.name})`,
      group: p.group?.code ? `${p.group.code} — ${p.group.name}` : '',
      outstandingPaise,
      amountPaise: 0,
      waiverPaise: outstandingPaise,
      settledOn,
      deathDate,
      certificate,
      deathPhotos: cleanDeathPhotos,
      houseVisitPhoto,
      remark: `[Guarantor Demise Settlement] Guarantor: ${m.guarantor.name}. Remark: ${asString(b.remark).slice(0, 200)}`,
      verifier: { code: req.user.employeeCode || '', name: req.user.name || '' },
      status: 'active',
      createdBy: req.user._id,
    });
  }

  await audit(req, {
    action: 'settlement.guarantorDeath',
    entity: 'Member',
    entityId: m._id,
    after: { member: m.code, guarantor: m.guarantor.name, deathDate: iso(deathDate), loanId: p.loanId, loanClosed: Boolean(loanSettled) }
  });

  res.status(201).json({
    message: loanSettled
      ? `Guarantor death recorded and loan ${p.loanId} closed under settlement (${loanSettled.receiptNo})`
      : 'The death of the guarantor is recorded',
    member: { code: m.code, name: m.name },
    guarantor: m.guarantor.name,
    deathDate: iso(deathDate),
    loanClosed: Boolean(loanSettled),
    settlement: loanSettled ? present(loanSettled) : null,
  });
}

/** Members whose guarantor has died and who still have to change the guarantor. */
export async function guarantorDeathList(req, res) {
  const filter = { isDeleted: false, 'guarantor.deceasedOn': { $exists: true }, ...branchFilter(req.user) };
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  const q = asString(req.query.q);
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ code: rx }, { name: rx }, { 'guarantor.name': rx }];
  }
  const items = await Member.find(filter).select('code name branch guarantor.name guarantor.mobile guarantor.deceasedOn guarantor.deathRemark guarantor.deathRecordedAt guarantor.deathRecordedByCode').populate('branch', 'code name').sort({ 'guarantor.deceasedOn': -1 }).limit(200);
  res.json({
    items: items.map((m) => ({
      memberId: m._id, code: m.code, name: m.name, branch: m.branch ? { code: m.branch.code, name: m.branch.name } : null, guarantor: m.guarantor.name, guarantorMobile: m.guarantor.mobile || '',
      diedOn: iso(m.guarantor.deceasedOn), recordedOn: iso(m.guarantor.deathRecordedAt), recordedBy: m.guarantor.deathRecordedByCode || '', remark: m.guarantor.deathRemark || '',
    })),
  });
}

export async function listSettlements(req, res) {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 25 });
  const statusParam = asString(req.query.status);
  const status = ['active', 'cancelled', 'pending', 'rejected'].includes(statusParam)
    ? statusParam
    : (statusParam === 'all' ? { $in: ['active', 'cancelled', 'pending', 'rejected'] } : 'active');

  // Auto-sync any pending DeathRequests that haven't been mirrored into LoanSettlement
  if (req.query.kind === 'death') {
    try {
      const pendingReqs = await DeathRequest.find({ status: 'pending' }).lean();
      for (const dReq of pendingReqs) {
        if (dReq.deathType === 'guarantor' && !dReq.closeLoan) continue;
        const exists = await LoanSettlement.exists({
          $or: [
            ...(dReq.receiptNo ? [{ receiptNo: dReq.receiptNo }] : []),
            { memberCode: dReq.memberCode, kind: 'death', status: { $in: ['active', 'pending'] } },
          ],
        });
        if (!exists) {
          const loan = await LoanPayment.findOne({
            $or: [{ 'lines.member': dReq.member }, { 'lines.code': dReq.memberCode }],
            status: 'paid',
          }).populate('group branch').sort({ createdAt: -1 });

          let outstandingPaise = 0;
          if (loan) {
            const line = (loan.lines || []).find((l) => String(l.member) === String(dReq.member) || l.code === dReq.memberCode);
            if (line) {
              try {
                const state = await borrowerState(loan, line, new Date());
                outstandingPaise = Number(state?.totals?.outstanding ?? line.amountPaise ?? 0);
              } catch {
                outstandingPaise = line.amountPaise || 0;
              }
            }
          }
          await LoanSettlement.create({
            kind: 'death',
            receiptNo: dReq.receiptNo || (await generateCode('settlementReceipt').catch(() => `DTH-${Date.now().toString().slice(-8)}`)),
            loanPayment: loan?._id,
            loanId: loan?.loanId || loan?.formId || dReq.memberCode,
            formId: loan?.formId || loan?.loanId || dReq.memberCode,
            branch: dReq.branch || loan?.branch?._id || loan?.branch,
            member: dReq.member,
            memberCode: dReq.memberCode,
            memberName: dReq.memberName,
            group: loan?.group?.code ? `${loan.group.code} — ${loan.group.name}` : '',
            outstandingPaise,
            amountPaise: 0,
            waiverPaise: outstandingPaise,
            settledOn: dReq.requestDate || new Date(),
            deathDate: dReq.deathDate,
            certificate: dReq.deathCertificate,
            deathPhotos: dReq.deathPhotos || [],
            houseVisitPhoto: dReq.houseVisitPhoto || '',
            remark: `[Staff App Death Request] ${dReq.deathReason || ''}`,
            verifier: { code: dReq.employeeCode || 'APP', name: 'Staff' },
            status: 'pending',
          }).catch((err) => console.error('Auto-sync LoanSettlement failed:', err.message));
        }
      }
    } catch (e) {
      console.error('Error checking pending DeathRequests:', e.message);
    }
  }

  const filter = { ...branchFilter(req.user), kind: req.query.kind === 'death' ? 'death' : req.query.kind === 'auto' ? 'auto' : req.query.kind === 'manual' ? 'loan' : { $in: ['loan', 'auto'] }, status };
  if (req.query.kind === 'death') {
    filter.$and = [...(filter.$and || []), { $nor: [{ outstandingPaise: { $lte: 0 }, waiverPaise: { $lte: 0 }, amountPaise: { $lte: 0 } }] }];
  }
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  const from = parseDateOnly(asString(req.query.from));
  const to = parseDateOnly(asString(req.query.to));
  if (from || to) {
    filter.settledOn = {};
    if (from) filter.settledOn.$gte = from;
    if (to) filter.settledOn.$lte = to;
  }
  const q = asString(req.query.q);
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ receiptNo: rx }, { loanId: rx }, { formId: rx }, { memberCode: rx }, { memberName: rx }, { group: rx }];
  }
  const [items, total] = await Promise.all([
    LoanSettlement.find(filter).populate(POPULATE).sort({ createdAt: -1 }).skip(skip).limit(limit),
    LoanSettlement.countDocuments(filter),
  ]);
  res.json({ items: items.map((s) => present(s)), page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) });
}

export async function approveDeathSettlement(req, res) {
  if (!['super_admin', 'admin', 'branch_manager'].includes(req.user.role)) {
    throw new HttpError(403, 'Only admin or branch manager can approve death settlement');
  }
  const s = await LoanSettlement.findOne({ _id: req.params.id, status: 'pending', kind: 'death' }).select('+certificate +deathPhotos +houseVisitPhoto');
  if (!s) throw new HttpError(404, 'Pending death settlement request not found');

  const settledOn = await defaultWorkDate(s.branch, req.user);
  try {
    if (s.branch) await assertDayOpen(s.branch, settledOn, req.user);
  } catch (dayErr) {
    if (!['super_admin', 'admin'].includes(req.user.role)) throw dayErr;
  }

  // Item 23: Auto-link loanPayment if unlinked during app request sync
  if (!s.loanPayment) {
    const loan = await LoanPayment.findOne({
      $or: [
        ...(s.member ? [{ 'lines.member': s.member }] : []),
        ...(s.memberCode ? [{ 'lines.code': new RegExp(`^${s.memberCode}$`, 'i') }] : []),
      ],
      status: 'paid',
    }).sort({ createdAt: -1 });
    if (loan) {
      s.loanPayment = loan._id;
      s.loanId = loan.loanId || loan.formId || s.loanId;
      s.formId = loan.formId || loan.loanId || s.formId;
      s.branch = s.branch || loan.branch?._id || loan.branch;
      const line = (loan.lines || []).find(
        (l) => (s.member && String(l.member) === String(s.member)) || (s.memberCode && String(l.code).toUpperCase() === String(s.memberCode).toUpperCase())
      );
      if (line) {
        try {
          const state = await borrowerState(loan, line, settledOn || new Date());
          s.outstandingPaise = Number(state?.totals?.outstanding ?? line.amountPaise ?? s.outstandingPaise ?? 0);
          s.waiverPaise = s.outstandingPaise;
        } catch {
          // ignore borrowerState error
        }
      }
    }
  }

  s.status = 'active';
  s.settledOn = settledOn;

  try {
    await s.save();
  } catch (err) {
    if (err.code === 11000) {
      await LoanSettlement.updateOne({ _id: s._id }, { $set: { status: 'active', settledOn } });
    } else {
      throw err;
    }
  }

  // Also sync DeathRequest status to approved
  await DeathRequest.updateMany(
    { $or: [{ receiptNo: s.receiptNo }, { memberCode: s.memberCode, status: 'pending' }] },
    { $set: { status: 'approved' } }
  ).catch(() => {});

  syncSettlementGroup(s.group);

  const isGuarantorDemise =
    String(s.remark || '').includes('[Guarantor Demise') ||
    String(s.memberName || '').includes('(Guarantor:');

  // Close ALL other active loans of this member across the software (only for member death, not guarantor death)
  let siblingLoansClosed = [];
  if (!isGuarantorDemise) {
    try {
      siblingLoansClosed = await closeAllLoansForDeceasedMember({
        memberId: s.member,
        memberCode: s.memberCode,
        settledOn,
        deathDate: s.deathDate,
        certificate: s.certificate,
        deathPhotos: s.deathPhotos,
        houseVisitPhoto: s.houseVisitPhoto,
        sourceReceiptNo: s.receiptNo,
        verifier: s.verifier,
        user: req.user,
        primaryLoanPaymentId: s.loanPayment,
      });
    } catch (siblingErr) {
      console.error('Error closing sibling loans on death approval:', siblingErr);
    }
  }

  let blocked = false;
  if (s.member && !isGuarantorDemise) {
    try {
      const m = await Member.findById(s.member).select('isBlocked');
      if (m && !m.isBlocked) {
        await Member.updateOne(
          { _id: m._id },
          {
            $set: { isBlocked: true },
            $push: {
              blockHistory: {
                action: 'block',
                reason: `Death settlement approved ${s.receiptNo} (died on ${iso(s.deathDate)})`,
                at: new Date(),
                by: req.user._id,
                byCode: req.user.employeeCode || '',
              },
            },
          }
        );
        blocked = true;
      }
    } catch (blockErr) {
      console.error('Error blocking member on death approval:', blockErr);
    }
  }

  await audit(req, {
    action: 'settlement.deathApprove',
    entity: 'LoanSettlement',
    entityId: s._id,
    after: { receiptNo: s.receiptNo, loanId: s.loanId, member: s.memberCode, deathDate: iso(s.deathDate), blocked, otherLoansClosed: siblingLoansClosed.length },
  }).catch(() => {});

  try {
    notifyApprovers({
      branch: s.branch,
      title: 'Death settlement approved',
      message: `Death settlement for Loan ${s.loanId} (${s.memberName || s.memberCode}) has been approved by Admin. ${siblingLoansClosed.length > 0 ? `All ${siblingLoansClosed.length + 1} active loans closed.` : 'Loan closed.'}`,
      extraUsers: [s.createdBy].filter(Boolean),
    });
  } catch {}

  res.json({
    message: `Death settlement approved — loan ${s.loanId} closed${siblingLoansClosed.length > 0 ? ` and ${siblingLoansClosed.length} other active loan(s) closed` : ''}`,
    settlement: present(s),
    memberBlocked: blocked,
    closedSiblingLoansCount: siblingLoansClosed.length,
  });
}

export async function rejectDeathSettlement(req, res) {
  if (!['super_admin', 'admin'].includes(req.user.role)) throw new HttpError(403, 'Only admin can reject death settlement');
  const reason = asString(req.body?.reason).trim();
  if (reason.length < 3) throw invalid({ reason: 'Enter reason for rejection (at least 3 characters)' });
  const s = await LoanSettlement.findOne({ _id: req.params.id, status: 'pending', kind: 'death' });
  if (!s) throw new HttpError(404, 'Pending death settlement request not found');

  s.status = 'rejected';
  s.cancelReason = reason;
  s.cancelledAt = new Date();
  await s.save();

  // Also sync DeathRequest status to rejected
  await DeathRequest.updateMany(
    { $or: [{ receiptNo: s.receiptNo }, { memberCode: s.memberCode, status: 'pending' }] },
    { $set: { status: 'rejected' } }
  ).catch(() => {});

  await audit(req, {
    action: 'settlement.deathReject',
    entity: 'LoanSettlement',
    entityId: s._id,
    after: { receiptNo: s.receiptNo, loanId: s.loanId, member: s.memberCode, reason },
  });

  notifyApprovers({
    branch: s.branch,
    title: 'Death settlement rejected',
    message: `Death settlement request for Loan ${s.loanId} (${s.memberName || s.memberCode}) was rejected by Admin. Reason: ${reason}`,
    extraUsers: [s.createdBy],
  });

  res.json({ message: 'Death settlement request rejected', settlement: present(s) });
}

export async function getSettlement(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Settlement not found');
  const s = await LoanSettlement.findOne({ _id: req.params.id, ...branchFilter(req.user) }).select('+certificate +deathPhotos +houseVisitPhoto').populate(POPULATE);
  if (!s) throw new HttpError(404, 'Settlement not found');

  // If photos or certificate missing from LoanSettlement, check corresponding DeathRequest
  if (s.kind === 'death' && (!s.certificate || !s.houseVisitPhoto || !s.deathPhotos?.length)) {
    const dReq = await DeathRequest.findOne({
      $or: [
        ...(s.member ? [{ member: s.member }] : []),
        ...(s.memberCode ? [{ memberCode: s.memberCode }] : []),
      ],
    }).sort({ createdAt: -1 }).lean();
    if (dReq) {
      if (!s.certificate && dReq.deathCertificate) s.certificate = dReq.deathCertificate;
      if (!s.houseVisitPhoto && dReq.houseVisitPhoto) s.houseVisitPhoto = dReq.houseVisitPhoto;
      if ((!s.deathPhotos || !s.deathPhotos.length) && dReq.deathPhotos?.length) s.deathPhotos = dReq.deathPhotos;
    }
  }

  res.json({ settlement: present(s, { full: true }) });
}

/** Admin undoes a settlement made by mistake: the loan is open again. (A blocked member stays blocked: unblock under Block / Unblock.) */
export async function cancelSettlement(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Settlement not found');
  const s = await LoanSettlement.findOne({ _id: req.params.id, status: 'active' });
  if (!s) throw new HttpError(404, 'Settlement not found');
  if (s.kind === 'auto' && !['super_admin', 'admin'].includes(req.user?.role)) {
    throw new HttpError(403, 'Only Admin can cancel an automatic settlement');
  }
  const reason = asString(req.body?.reason);
  if (reason.length < 3 || reason.length > 200) throw invalid({ reason: 'Enter the reason (3–200 characters)' });
  s.status = 'cancelled';
  s.cancelReason = reason;
  s.cancelledAt = new Date();
  await s.save();
  syncSettlementGroup(s.group);
  await audit(req, { action: 'settlement.cancel', entity: 'LoanSettlement', entityId: s._id, after: { receiptNo: s.receiptNo, kind: s.kind, reason } });
  res.json({ message: 'Settlement cancelled', memberStaysBlocked: s.kind === 'death' });
}
