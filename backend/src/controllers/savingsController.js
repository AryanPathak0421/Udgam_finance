import { readBankAccount } from '../services/bankAccountPick.js';
import mongoose from 'mongoose';
import { LoanPayment } from '../models/LoanPayment.js';
import { SecurityWithdrawal } from '../models/SecurityWithdrawal.js';
import { Member } from '../models/Member.js';
import { Branch } from '../models/Branch.js';
import { generateCode } from '../services/codeSequence.js';
import { asString, escapeRegex, parseDateOnly, parsePaging, HttpError } from '../utils/http.js';
import { toMinor } from '../utils/money.js';
import { audit } from '../utils/audit.js';
import { branchFilter } from './groupController.js';
import { borrowerState, receive, startOfToday } from './emiController.js';
import { OtpChallenge } from '../models/OtpChallenge.js';
import { issueOtp, hashOtp } from '../services/otpChallenges.js';
import { sendSms } from '../services/sms.js';
import { isAdmin, maskMobile, showMobile } from './groupController.js';
import crypto from 'crypto';

const invalid = (errors) => new HttpError(422, 'Please correct the highlighted fields', errors);
const POPULATE = [{ path: 'branch', select: 'code name' }];
const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const money = (p) => (p === undefined || p === null ? null : p / 100);

// ---- security deposits: the security amount kept from each loan when it was paid out -----------------------------------
const oid = (v) => new mongoose.Types.ObjectId(String(v));

/**
 * The stages that give one row per borrower per loan with a security amount. The database does the work (only the
 * fields shown are read, never the schedule of a loan), so "All branches" stays quick however many loans there are.
 */
function depositStages(req, { memberId } = {}) {
  const match = { status: 'paid', ...branchFilter(req.user) };
  if (mongoose.isValidObjectId(req.query.branch)) match.branch = oid(req.query.branch);
  if (memberId) match['lines.member'] = oid(memberId);
  const from = parseDateOnly(asString(req.query.from));
  const to = parseDateOnly(asString(req.query.to));
  if (from || to) {
    match.paidOn = {};
    if (from) match.paidOn.$gte = from;
    if (to) match.paidOn.$lte = to;
  }
  const stages = [
    { $match: match },
    { $project: { loanId: 1, formId: 1, receiptNo: 1, paidOn: 1, createdAt: 1, group: 1, branch: 1, schemeName: 1, lines: { $filter: { input: '$lines', as: 'l', cond: { $gt: ['$$l.securityPaise', 0] } } } } },
    { $unwind: '$lines' },
  ];
  if (memberId) stages.push({ $match: { 'lines.member': oid(memberId) } });
  const q = asString(req.query.q).trim();
  if (q) {
    const re = new RegExp(escapeRegex(q), 'i');
    stages.push({ $match: { $or: [{ 'lines.code': re }, { 'lines.name': re }, { loanId: re }, { formId: re }, { receiptNo: re }] } });
  }
  return stages;
}

const branchesOf = async (loans) => new Map((await Branch.find({ _id: { $in: [...new Set(loans.map((l) => String(l.branch)))] } }).select('code name').lean()).map((b) => [String(b._id), b]));

const depositRow = (l, branch) => ({
  loanPaymentId: l._id, loanId: l.loanId || '', formId: l.formId, receiptNo: l.receiptNo, date: iso(l.paidOn), member: l.lines.member, code: l.lines.code, name: l.lines.name,
  group: l.group?.code ? `${l.group.code} — ${l.group.name}` : '', branch: branch ? { id: branch._id, code: branch.code, name: branch.name } : null, schemeName: l.schemeName,
  loanAmount: money(l.lines.amountPaise), amountPaise: l.lines.securityPaise, amount: money(l.lines.securityPaise),
});

/** Every row (one member's, for the balance). */
async function depositRows(req, { memberId } = {}) {
  const loans = await LoanPayment.aggregate([...depositStages(req, { memberId }), { $sort: { paidOn: -1, createdAt: -1, _id: -1 } }]);
  const branches = await branchesOf(loans);
  const rows = loans.map((l) => depositRow(l, branches.get(String(l.branch))));
  if (memberId) {
    const m = await Member.findById(memberId).select('code name branch unblockSecurityCredits').lean();
    const activeCredits = (m?.unblockSecurityCredits || []).filter((c) => !c.isDeleted && c.amountPaise > 0);
    if (activeCredits.length) {
      const creditBranches = await branchesOf(activeCredits.map((c) => ({ branch: c.branch || m.branch })));
      for (const c of activeCredits) {
        const b = creditBranches.get(String(c.branch || m.branch));
        rows.unshift({
          loanPaymentId: null,
          loanId: 'UNBLOCK-CREDIT',
          formId: '',
          receiptNo: 'SEC-UNBLOCK',
          date: iso(c.creditedAt),
          member: m._id,
          code: m.code,
          name: m.name,
          group: '',
          branch: b ? { id: b._id, code: b.code, name: b.name } : null,
          schemeName: 'Security Deposit on Unblock',
          loanAmount: 0,
          amountPaise: c.amountPaise,
          amount: money(c.amountPaise),
        });
      }
    }
  }
  return rows;
}

/** The members that have a security amount (the Security Withdrawal screen lists them, the search narrows the list): what they deposited and what is left. */
export async function securityMembers(req, res) {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 25 });
  const [r] = await LoanPayment.aggregate([
    ...depositStages(req),
    { $group: { _id: '$lines.member', code: { $first: '$lines.code' }, name: { $first: '$lines.name' }, branch: { $first: '$branch' }, deposited: { $sum: '$lines.securityPaise' }, loans: { $sum: 1 } } },
    { $sort: { code: 1 } },
    { $facet: { items: [{ $skip: skip }, { $limit: limit }], total: [{ $count: 'n' }] } },
  ]);
  const rows = r?.items || [];
  const total = r?.total?.[0]?.n || 0;
  const ids = rows.map((x) => x._id).filter(Boolean);
  const [wd, creditDocs] = await Promise.all([
    ids.length
      ? SecurityWithdrawal.aggregate([{ $match: { member: { $in: ids }, status: { $in: ['pending', 'approved'] } } }, { $group: { _id: { m: '$member', s: '$status' }, t: { $sum: '$amountPaise' } } }])
      : [],
    ids.length
      ? Member.find({ _id: { $in: ids }, 'unblockSecurityCredits.0': { $exists: true } }).select('unblockSecurityCredits').lean()
      : [],
  ]);
  const creditSum = new Map(
    creditDocs.map((d) => [
      String(d._id),
      (d.unblockSecurityCredits || []).filter((c) => !c.isDeleted).reduce((t, c) => t + (c.amountPaise || 0), 0),
    ])
  );
  const sum = (m, s) => wd.find((x) => String(x._id.m) === String(m) && x._id.s === s)?.t || 0;
  const branches = await branchesOf(rows.map((x) => ({ branch: x.branch })));
  res.json({
    items: rows.map((x) => {
      const approved = sum(x._id, 'approved');
      const pending = sum(x._id, 'pending');
      const totalDep = x.deposited + (creditSum.get(String(x._id)) || 0);
      const b = branches.get(String(x.branch));
      return { id: x._id, code: x.code, name: x.name, branch: b ? { id: b._id, code: b.code, name: b.name } : null, loans: x.loans, deposited: money(totalDep), withdrawn: money(approved), pending: money(pending), balance: money(Math.max(totalDep - approved - pending, 0)) };
    }),
    total, page, limit, totalPages: Math.max(Math.ceil(total / limit), 1),
  });
}

/** Security Deposit List: branch wise, from - to date. */
export async function depositList(req, res) {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 25 });
  const [r] = await LoanPayment.aggregate([
    ...depositStages(req),
    { $facet: {
      items: [{ $sort: { paidOn: -1, createdAt: -1, _id: -1 } }, { $skip: skip }, { $limit: limit }],
      totals: [{ $group: { _id: null, n: { $sum: 1 }, t: { $sum: '$lines.securityPaise' }, codes: { $addToSet: '$lines.code' } } }],
    } },
  ]);
  const t = r?.totals?.[0] || { n: 0, t: 0, codes: [] };
  const branches = await branchesOf(r?.items || []);
  res.json({
    items: (r?.items || []).map((l) => { const { amountPaise, ...row } = depositRow(l, branches.get(String(l.branch))); return row; }),
    total: t.n, page, limit, totalPages: Math.max(Math.ceil(t.n / limit), 1), totalAmount: money(t.t), members: t.codes.length,
  });
}

// The security a member has deposited, withdrawn (or has waiting for approval) and what is left.
async function balanceOf(req, memberId) {
  const deposits = await depositRows({ ...req, query: {} }, { memberId });
  const dep = deposits.reduce((s, r) => s + r.amountPaise, 0);
  const rows = await SecurityWithdrawal.find({ member: memberId, status: { $in: ['pending', 'approved'] } }).select('amountPaise status');
  const approved = rows.filter((x) => x.status === 'approved').reduce((s, x) => s + x.amountPaise, 0);
  const pending = rows.filter((x) => x.status === 'pending').reduce((s, x) => s + x.amountPaise, 0);
  return { deposits, depositedPaise: dep, withdrawnPaise: approved, pendingPaise: pending, availablePaise: dep - approved - pending };
}

// The security amount earns 10% a year, given after each full year from the day the loan was paid out
// (loan paid on 1 Jan 2026: on 1 Jan 2027 the interest is 10% of that security amount, a year later 20%).
export const SECURITY_INTEREST_PERCENT = 10;
function fullYears(from, to) {
  let y = to.getUTCFullYear() - from.getUTCFullYear();
  if (to.getUTCMonth() < from.getUTCMonth() || (to.getUTCMonth() === from.getUTCMonth() && to.getUTCDate() < from.getUTCDate())) y -= 1;
  return Math.max(y, 0);
}

/**
 * Where the security of a member stands. Security of a loan that is closed (fully repaid or settled) can be withdrawn; the security
 * of a running loan can only be adjusted against an EMI. Each loan's security earns interest (see above).
 */
async function securityPosition(req, memberId) {
  const loans = await LoanPayment.find({ status: 'paid', 'lines.member': memberId, ...branchFilter(req.user) });
  const asOf = startOfToday();
  const pos = { closed: 0, running: 0, interestClosed: 0, interestAll: 0, byLoan: new Map() };
  for (const l of loans) {
    const line = l.lines.find((x) => String(x.member) === String(memberId));
    if (!(line?.securityPaise > 0)) continue;
    // eslint-disable-next-line no-await-in-loop
    const st = await borrowerState(l, line, asOf);
    const closed = Boolean(st.settled) || !st.left.length;
    const years = fullYears(new Date(l.paidOn), asOf);
    const interest = Math.round((line.securityPaise * years * SECURITY_INTEREST_PERCENT) / 100);
    if (closed) { pos.closed += line.securityPaise; pos.interestClosed += interest; } else pos.running += line.securityPaise;
    pos.interestAll += interest;
    pos.byLoan.set(String(l._id), { closed, years, interestPaise: interest });
  }
  const mDoc = await Member.findById(memberId).select('unblockSecurityCredits').lean();
  const extraClosed = (mDoc?.unblockSecurityCredits || []).filter((c) => !c.isDeleted).reduce((t, c) => t + (c.amountPaise || 0), 0);
  pos.closed += extraClosed;
  return pos;
}

/**
 * What can be withdrawn now: the security of closed loans that is not already withdrawn or waiting (never more than what is
 * available), and the interest that goes with it. Interest is paid in proportion to the security withdrawn.
 */
async function withdrawInfo(req, memberId, bal) {
  const pos = await securityPosition(req, memberId);
  const rows = await SecurityWithdrawal.find({ member: memberId, kind: 'withdraw', status: { $in: ['pending', 'approved'] } }).select('amountPaise interestPaise');
  const used = rows.reduce((s, x) => s + x.amountPaise, 0);
  const usedInterest = rows.reduce((s, x) => s + (x.interestPaise || 0), 0);
  const closedRemaining = Math.max(pos.closed - used, 0);
  const interestRemaining = Math.max(pos.interestClosed - usedInterest, 0);
  const withdrawable = Math.max(Math.min(bal.availablePaise, closedRemaining), 0);
  const interestFor = (amountPaise) => (closedRemaining <= 0 ? 0 : amountPaise >= closedRemaining ? interestRemaining : Math.round((interestRemaining * amountPaise) / closedRemaining));
  return { pos, withdrawable, closedRemaining, interestRemaining, interestFor };
}

// where a request stands: waiting for the admin, approved and waiting for the member's OTP, done, or rejected
const stageOf = (w) => {
  if (w.status === 'pending') return 'pending';
  if (w.status === 'rejected') return 'rejected';
  return w.otpRequired && !w.otpVerifiedAt ? 'awaiting_otp' : 'completed';
};

const presentWithdrawal = (w, info) => ({
  ...(info ? { info } : {}),
  id: w._id, receiptNo: w.receiptNo, memberCode: w.memberCode, memberName: w.memberName, branch: w.branch?._id ? { id: w.branch._id, code: w.branch.code, name: w.branch.name } : null,
  stage: stageOf(w), otpVerifiedAt: w.otpVerifiedAt || null, completedByCode: w.completedByCode || '', withoutOtp: Boolean(w.withoutOtp),
  kind: w.kind, amount: money(w.amountPaise), interest: money(w.interestPaise || 0), total: money(w.amountPaise + (w.interestPaise || 0)), loanId: w.loanId || '', payMode: w.payMode || '', reference: w.reference || '', remark: w.remark || '', status: w.status, rejectReason: w.rejectReason || '',
  requestedOn: iso(w.createdAt), requestedByCode: w.requestedByCode || '', decidedAt: w.decidedAt || null, decidedByCode: w.decidedByCode || '', emiReceiptNo: w.emiReceiptNo || '',
});

async function findMember(req, id) {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Member not found');
  const m = await Member.findOne({ _id: id, isDeleted: false, ...branchFilter(req.user) }).select('code name branch mobile isBlocked').populate(POPULATE);
  if (!m) throw new HttpError(404, 'Member not found');
  return m;
}

/** A member's savings: deposits per loan, withdrawals, the balance and the loans an EMI can be adjusted against. */
export async function memberSavings(req, res) {
  const m = await findMember(req, req.params.id);
  const b = await balanceOf(req, m._id);
  const depositInfo = (await securityPosition(req, m._id)).byLoan;
  const withdrawals = await SecurityWithdrawal.find({ member: m._id }).populate(POPULATE).sort({ createdAt: -1 }).limit(50);
  // loans of this member with EMI still to pay (an EMI can be adjusted against them)
  const asOf = startOfToday();
  const loans = [];
  const seen = new Set();
  for (const d of b.deposits) {
    if (seen.has(String(d.loanPaymentId))) continue;
    seen.add(String(d.loanPaymentId));
  }
  const all = await LoanPayment.find({ status: 'paid', 'lines.member': m._id, ...branchFilter(req.user) }).populate(POPULATE).sort({ createdAt: -1 }).limit(50);
  for (const l of all) {
    const line = l.lines.find((x) => String(x.member) === String(m._id));
    // eslint-disable-next-line no-await-in-loop
    const st = await borrowerState(l, line, asOf);
    loans.push({ id: l._id, loanId: l.loanId || '', formId: l.formId, schemeName: l.schemeName, outstanding: money(st.totals.outstanding), due: money(st.totals.due), open: st.left.length > 0, settled: Boolean(st.settled) });
  }
  res.json({
    member: { id: m._id, code: m.code, name: m.name, mobile: m.mobile ? showMobile(req.user, m.mobile) : '', hasMobile: Boolean(m.mobile), isBlocked: Boolean(m.isBlocked), branch: m.branch ? { id: m.branch._id, code: m.branch.code, name: m.branch.name } : null },
    deposited: money(b.depositedPaise), withdrawn: money(b.withdrawnPaise), pending: money(b.pendingPaise), available: money(b.availablePaise), ...(await (async () => {
      const wi = await withdrawInfo(req, m._id, b);
      return { withdrawable: money(wi.withdrawable), runningSecurity: money(wi.pos.running), closedSecurity: money(wi.closedRemaining), interestRate: SECURITY_INTEREST_PERCENT, interestEarned: money(wi.pos.interestAll), interestWithdrawable: money(wi.interestRemaining) };
    })()),
    deposits: b.deposits.map(({ amountPaise, ...r }) => ({ ...r, closed: Boolean(depositInfo.get(String(r.loanPaymentId))?.closed), years: depositInfo.get(String(r.loanPaymentId))?.years || 0, interest: money(depositInfo.get(String(r.loanPaymentId))?.interestPaise || 0) })), withdrawals: withdrawals.map(presentWithdrawal), loans,
  });
}

/**
 * Admin-only: edits a member's deposited security amount (either member-wise total e.g. ₹1000 -> ₹500 / ₹1500,
 * or for a specific LoanPayment). Cannot reduce total below what is already withdrawn/adjusted/pending, and preserves
 * originalSecurityPaise for historical Cashbook reconciliation.
 */
export async function updateMemberSecurity(req, res) {
  if (!['super_admin', 'admin'].includes(req.user?.role)) {
    throw new HttpError(403, 'Only Admin / Super Admin can edit member security amounts');
  }
  const m = await findMember(req, req.params.id);
  const b = req.body || {};
  const rawAmt = typeof b.amount === 'number' ? String(b.amount) : asString(b.amount);
  const amountPaise = toMinor(rawAmt);
  if (amountPaise === null || amountPaise < 0 || amountPaise > 100_000_000) {
    throw invalid({ amount: 'Enter a valid security amount (₹0 or more, up to 2 decimals)' });
  }
  const remark = asString(b.remark).slice(0, 200);

  const loans = await LoanPayment.find({ status: 'paid', 'lines.member': m._id }).sort({ paidOn: -1, createdAt: -1 });
  if (!loans.length) {
    throw new HttpError(409, 'This member has no paid loan record to attach the security amount to.');
  }

  const wdRows = await SecurityWithdrawal.find({ member: m._id, status: { $in: ['pending', 'approved'] } }).select('amountPaise').lean();
  const minRequiredPaise = wdRows.reduce((s, r) => s + (r.amountPaise || 0), 0);

  const lineOf = (lp) => lp.lines.find((x) => String(x.member) === String(m._id));
  const currentTotalPaise = loans.reduce((s, lp) => s + (lineOf(lp)?.securityPaise || 0), 0);
  const loanPaymentId = asString(b.loanPaymentId);
  let newTotalPaise = amountPaise;

  if (loanPaymentId) {
    if (!mongoose.isValidObjectId(loanPaymentId)) throw invalid({ loanPaymentId: 'Invalid loan record' });
    const target = loans.find((lp) => String(lp._id) === loanPaymentId);
    if (!target) throw new HttpError(404, 'Loan deposit record not found for this member');
    const line = lineOf(target);
    const prevLinePaise = line.securityPaise || 0;
    newTotalPaise = currentTotalPaise - prevLinePaise + amountPaise;
    if (newTotalPaise < minRequiredPaise) {
      throw invalid({ amount: `Member has already withdrawn or requested ${money(minRequiredPaise)}. Total security cannot be less than that.` });
    }
    if (line.originalSecurityPaise === undefined || line.originalSecurityPaise === null) {
      line.originalSecurityPaise = prevLinePaise;
    }
    line.securityPaise = amountPaise;
    await target.save();
  } else {
    if (amountPaise < minRequiredPaise) {
      throw invalid({ amount: `Member has already withdrawn or requested ${money(minRequiredPaise)}. Total security cannot be less than ${money(minRequiredPaise)}.` });
    }
    let delta = amountPaise - currentTotalPaise;
    if (delta > 0) {
      // Add increase to the latest loan with security, or latest loan overall
      const target = loans.find((lp) => (lineOf(lp)?.securityPaise || 0) > 0) || loans[0];
      const line = lineOf(target);
      const prev = line.securityPaise || 0;
      if (line.originalSecurityPaise === undefined || line.originalSecurityPaise === null) {
        line.originalSecurityPaise = prev;
      }
      line.securityPaise = prev + delta;
      await target.save();
    } else if (delta < 0) {
      let toDeduct = -delta;
      for (const lp of loans) {
        if (toDeduct <= 0) break;
        const line = lineOf(lp);
        const cur = line?.securityPaise || 0;
        if (cur <= 0) continue;
        const cut = Math.min(cur, toDeduct);
        if (line.originalSecurityPaise === undefined || line.originalSecurityPaise === null) {
          line.originalSecurityPaise = cur;
        }
        line.securityPaise = cur - cut;
        toDeduct -= cut;
        // eslint-disable-next-line no-await-in-loop
        await lp.save();
      }
    }
  }

  await audit(req, {
    action: 'security.edit',
    entity: 'Member',
    entityId: m._id,
    after: {
      memberCode: m.code,
      memberName: m.name,
      previousTotal: money(currentTotalPaise),
      newTotal: money(newTotalPaise),
      delta: money(newTotalPaise - currentTotalPaise),
      loanPaymentId: loanPaymentId || null,
      remark: remark || 'Admin security adjustment',
    },
  });

  res.json({
    memberId: m._id,
    memberCode: m.code,
    previousTotal: money(currentTotalPaise),
    newTotal: money(newTotalPaise),
    available: money(Math.max(0, newTotalPaise - minRequiredPaise)),
  });
}

/** Asks to withdraw the security (or put it against an EMI). Waits for the admin. */
export async function requestWithdrawal(req, res) {
  const b = req.body || {};
  const m = await findMember(req, b.member);
  if (m.isBlocked) throw new HttpError(409, 'This member is blocked. Unblock the member before any withdrawal.');
  const kind = asString(b.kind);
  if (!['withdraw', 'adjust'].includes(kind)) throw invalid({ kind: 'Choose Adjust EMI or Withdraw' });
  let amountPaise = toMinor(typeof b.amount === 'number' ? String(b.amount) : asString(b.amount));
  if (amountPaise === null || amountPaise < 100) throw invalid({ amount: 'Enter the amount (₹1 or more, up to 2 decimals)' });
  // The amount can be asked for as the total: security + interest (security 500 and interest 50: ₹550 can be requested).
  const asTotal = kind === 'withdraw' && (b.includesInterest === true || b.includesInterest === 'true');
  let interestOverride;
  if (kind === 'withdraw' && !m.mobile) throw new HttpError(409, "This member has no mobile number, so the OTP of a withdrawal cannot be sent. Add the mobile number under Member Details first (an adjustment against an EMI needs no OTP).", { amount: 'The member has no mobile number' });
  const bal = await balanceOf(req, m._id);
  if (asTotal) {
    const wi0 = await withdrawInfo(req, m._id, bal);
    const all = wi0.withdrawable + wi0.interestFor(wi0.withdrawable);
    if (wi0.withdrawable <= 0) throw invalid({ amount: 'The security of a running loan cannot be withdrawn. It can only be adjusted against its EMI' });
    if (amountPaise > all) throw invalid({ amount: `Only ${money(all)} can be withdrawn: security ${money(wi0.withdrawable)} + interest ${money(wi0.interestFor(wi0.withdrawable))}` });
    if (amountPaise === all) { interestOverride = wi0.interestFor(wi0.withdrawable); amountPaise = wi0.withdrawable; } else {
      // the part of the total that is security: security + its interest (in proportion) = the total asked for
      const cr = wi0.closedRemaining;
      const s0 = Math.round((amountPaise * cr) / (cr + wi0.interestRemaining));
      interestOverride = wi0.interestFor(s0);
      amountPaise -= interestOverride;
    }
    if (amountPaise < 100) throw invalid({ amount: 'The security part of this amount is less than ₹1' });
  }
  if (amountPaise > bal.availablePaise) throw invalid({ amount: `Only ${money(bal.availablePaise)} of the security is available${bal.pendingPaise ? ` (${money(bal.pendingPaise)} is waiting for approval)` : ''}` });
  const data = {};
  if (kind === 'withdraw') {
    const wi = await withdrawInfo(req, m._id, bal);
    const can = wi.withdrawable;
    if (amountPaise > can) throw invalid({ amount: can > 0 ? `Only ${money(can)} can be withdrawn: the security of a running loan can only be adjusted against its EMI` : 'The security of a running loan cannot be withdrawn. It can only be adjusted against an EMI.' });
    // the interest goes into the request only when it was asked for (the total with interest was ticked); otherwise only the security is withdrawn
    data.interestPaise = interestOverride !== undefined ? interestOverride : 0;
  }

  if (kind === 'adjust') {
    if (!mongoose.isValidObjectId(String(b.loan || ''))) throw invalid({ loan: 'Select the loan whose EMI is adjusted' });
    const l = await LoanPayment.findOne({ _id: b.loan, status: 'paid', 'lines.member': m._id, ...branchFilter(req.user) });
    if (!l) throw invalid({ loan: 'Loan not found for this member' });
    const line = l.lines.find((x) => String(x.member) === String(m._id));
    const st = await borrowerState(l, line, startOfToday());
    if (st.settled || !st.left.length) throw invalid({ loan: 'No EMI is left to pay on this loan' });
    if (amountPaise > st.totals.outstanding) throw invalid({ amount: `The EMI left on this loan is only ${money(st.totals.outstanding)}` });
    data.loanPayment = l._id;
    data.loanId = l.loanId;
  } else {
    data.payMode = asString(b.payMode);
    if (!['cash', 'bank', 'upi', 'cheque'].includes(data.payMode)) throw invalid({ payMode: 'Select how the amount is paid back' });
    data.reference = asString(b.reference).slice(0, 60);
    data.bankAccount = await readBankAccount(b, data.payMode);
  }
  const w = await SecurityWithdrawal.create({
    ...data, receiptNo: await generateCode('securityWithdrawal'), member: m._id, memberCode: m.code, memberName: m.name, branch: m.branch._id, kind, amountPaise,
    remark: asString(b.remark).slice(0, 300), requestedByCode: req.user.employeeCode || '', createdBy: req.user._id,
  });
  await w.populate(POPULATE);
  await audit(req, { action: 'securityWithdrawal.request', entity: 'SecurityWithdrawal', entityId: w._id, after: { receiptNo: w.receiptNo, member: m.code, kind, amount: amountPaise / 100 } });
  res.status(201).json({ withdrawal: presentWithdrawal(w) });
}

/** Security Withdrawal List: branch wise, from - to date; pending ones wait for the admin. */
export async function withdrawalList(req, res) {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 25 });
  const filter = { ...branchFilter(req.user) };
  if (['pending', 'approved', 'rejected'].includes(asString(req.query.status))) filter.status = req.query.status;
  // stage: approved and waiting for the member's OTP, or completed (OTP verified, or done before the OTP step existed)
  if (asString(req.query.stage) === 'awaiting_otp') Object.assign(filter, { status: 'approved', otpRequired: true, otpVerifiedAt: { $exists: false } });
  if (asString(req.query.stage) === 'completed') Object.assign(filter, { status: 'approved', $and: [{ $or: [{ otpRequired: { $ne: true } }, { otpVerifiedAt: { $exists: true } }] }] });
  if (['withdraw', 'adjust'].includes(asString(req.query.kind))) filter.kind = req.query.kind;
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  const from = parseDateOnly(asString(req.query.from));
  const to = parseDateOnly(asString(req.query.to));
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = from;
    if (to) filter.createdAt.$lt = new Date(to.getTime() + 24 * 3600 * 1000);
  }
  const q = asString(req.query.q);
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    const search = [{ receiptNo: rx }, { memberCode: rx }, { memberName: rx }, { loanId: rx }];
    filter.$and = [...(filter.$and || []), { $or: search }];
  }
  const awaitingOtp = await SecurityWithdrawal.countDocuments({ ...branchFilter(req.user), status: 'approved', otpRequired: true, otpVerifiedAt: { $exists: false } });
  const [items, total, pending, sum] = await Promise.all([
    SecurityWithdrawal.find(filter).populate(POPULATE).sort({ createdAt: -1 }).skip(skip).limit(limit),
    SecurityWithdrawal.countDocuments(filter),
    SecurityWithdrawal.countDocuments({ ...branchFilter(req.user), status: 'pending' }),
    SecurityWithdrawal.find(filter).select('amountPaise'),
  ]);
  // For requests waiting for a decision: the member's security and, for an adjustment, the EMI due on the loan.
  const infoOf = new Map();
  const waiting = items.filter((w) => w.status === 'pending');
  if (waiting.length) {
    const asOf = startOfToday();
    const loans = await LoanPayment.find({ _id: { $in: waiting.filter((w) => w.kind === 'adjust').map((w) => w.loanPayment) } });
    const balances = new Map();
    for (const w of waiting) {
      const key = String(w.member);
      // eslint-disable-next-line no-await-in-loop
      if (!balances.has(key)) balances.set(key, await balanceOf(req, w.member));
      const b = balances.get(key);
      const info = { deposited: money(b.depositedPaise), withdrawn: money(b.withdrawnPaise), securityLeft: money(b.depositedPaise - b.withdrawnPaise), requested: money(w.amountPaise), staysAfter: money(b.depositedPaise - b.withdrawnPaise - w.amountPaise) };
      if (w.kind === 'adjust') {
        const l = loans.find((x) => String(x._id) === String(w.loanPayment));
        const line = l?.lines.find((x) => String(x.member) === String(w.member));
        if (l && line) {
          // eslint-disable-next-line no-await-in-loop
          const st = await borrowerState(l, line, asOf);
          info.emiDue = money(st.totals.due);
          info.emiLeft = money(st.totals.outstanding);
        }
      }
      infoOf.set(String(w._id), info);
    }
  }
  const mobiles = new Map((await Member.find({ _id: { $in: items.map((w) => w.member) } }).select('mobile').lean()).map((x) => [String(x._id), x.mobile || '']));
  res.json({ items: items.map((w) => ({ ...presentWithdrawal(w, infoOf.get(String(w._id))), memberMobile: mobiles.get(String(w.member)) ? showMobile(req.user, mobiles.get(String(w.member))) : '' })), page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1), pending, awaitingOtp, totalAmount: money(sum.reduce((s, x) => s + x.amountPaise, 0)) });
}

async function loadPending(req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Request not found');
  const w = await SecurityWithdrawal.findOne({ _id: req.params.id, ...branchFilter(req.user) });
  if (!w) throw new HttpError(404, 'Request not found');
  if (w.status !== 'pending') throw new HttpError(409, `This request is already ${w.status}`);
  return w;
}

// Sends the OTP of a request to the phone of the member.
async function sendOtpFor(req, w) {
  const m = await Member.findById(w.member).select('mobile');
  if (!m?.mobile) throw new HttpError(409, 'This member has no mobile number to send the OTP to');
  const { challenge, otp } = await issueOtp({ user: req.user, purpose: 'security_withdrawal', subject: w.receiptNo, sentTo: m.mobile });
  const what = w.kind === 'adjust' ? 'adjust your security against your EMI' : 'withdraw your security';
  const total = (w.amountPaise + (w.interestPaise || 0)) / 100;
  const sms = await sendSms({ to: m.mobile, text: `Udgam Microfinance: OTP ${otp} to ${what} (${total} Rs${w.interestPaise ? ', security + interest' : ''}). Valid for 5 minutes. Do not share this OTP.` });
  w.otpChallenge = challenge._id;
  w.otpSentAt = new Date();
  await w.save();
  return { sentTo: maskMobile(m.mobile), expiresAt: challenge.expiresAt, ...(sms.dev && process.env.NODE_ENV !== 'production' ? { devOtp: otp } : {}) };
}

/**
 * Admin approves. An adjustment against an EMI is done at once (no OTP). A withdrawal is not paid yet: an OTP goes to the member's
 * phone and the security is paid back once that OTP is verified.
 */
export async function approveWithdrawal(req, res) {
  const w = await loadPending(req);
  // someone who is not an admin (a supervisor with the Security Approval menu) cannot approve a request he made himself
  if (!isAdmin(req.user) && String(w.createdBy) === String(req.user._id)) throw new HttpError(403, 'You cannot approve a request that you made yourself. Another approver has to do it.');
  const m = await Member.findById(w.member).select('isBlocked mobile');
  if (m?.isBlocked) throw new HttpError(409, 'This member is blocked. Unblock the member first.');
  if (w.kind === 'withdraw' && !m?.mobile) throw new HttpError(409, 'This member has no mobile number to send the OTP to');
  // the balance still has to cover it (this request is counted in "pending")
  const bal = await balanceOf(req, w.member);
  if (bal.availablePaise + w.amountPaise < w.amountPaise) throw new HttpError(409, 'The security left is less than this request');
  if (w.kind === 'adjust') {
    // the security is put against the EMI now: no OTP for an adjustment
    const l = await LoanPayment.findOne({ _id: w.loanPayment, status: 'paid' }).populate(POPULATE);
    if (!l) throw new HttpError(409, 'The loan is no longer open');
    const line = l.lines.find((x) => String(x.member) === String(w.member));
    const doc = await receive(req, l, line, { amountPaise: w.amountPaise, paidOn: startOfToday(), payMode: 'security', reference: `Security ${w.receiptNo}` });
    w.emiReceiptNo = doc.receiptNo;
    w.status = 'approved';
    w.otpRequired = false;
    w.decidedAt = new Date();
    w.decidedBy = req.user._id;
    w.decidedByCode = req.user.employeeCode || '';
    w.completedByCode = req.user.employeeCode || '';
    await w.save();
    await w.populate(POPULATE);
    await audit(req, { action: 'securityWithdrawal.approve', entity: 'SecurityWithdrawal', entityId: w._id, after: { receiptNo: w.receiptNo, member: w.memberCode, kind: w.kind, amount: w.amountPaise / 100, emiReceipt: w.emiReceiptNo } });
    return res.json({ withdrawal: presentWithdrawal(w), otp: null });
  }
  w.status = 'approved';
  w.otpRequired = true;
  w.decidedAt = new Date();
  w.decidedBy = req.user._id;
  w.decidedByCode = req.user.employeeCode || '';
  await w.save();
  let otp = null;
  try {
    otp = await sendOtpFor(req, w);
  } catch (err) {
    // the approval stands; the OTP can be sent again from the Security Withdrawal List
    otp = { error: err.message };
  }
  await w.populate(POPULATE);
  await audit(req, { action: 'securityWithdrawal.approve', entity: 'SecurityWithdrawal', entityId: w._id, after: { receiptNo: w.receiptNo, member: w.memberCode, kind: w.kind, amount: w.amountPaise / 100 } });
  res.json({ withdrawal: presentWithdrawal(w), otp });
}

function openForOtp(w) {
  if (w.status !== 'approved' || !w.otpRequired) throw new HttpError(409, w.status === 'approved' ? 'This request needs no OTP' : `This request is ${w.status}`);
  if (w.otpVerifiedAt) throw new HttpError(409, 'This request is already completed');
}

async function loadRequest(req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Request not found');
  const w = await SecurityWithdrawal.findOne({ _id: req.params.id, ...branchFilter(req.user) });
  if (!w) throw new HttpError(404, 'Request not found');
  return w;
}

/** Sends the OTP of an approved request to the member again. */
export async function sendWithdrawalOtp(req, res) {
  const w = await loadRequest(req);
  openForOtp(w);
  const otp = await sendOtpFor(req, w);
  res.json({ otp });
}

async function blockMemberOnSecurityReturn(memberId, receiptNo, user) {
  await Member.updateOne(
    { _id: memberId, isBlocked: { $ne: true } },
    {
      $set: { isBlocked: true, updatedBy: user._id },
      $push: {
        blockHistory: {
          action: 'block',
          reason: `Security Return completed (${receiptNo})`,
          at: new Date(),
          by: user._id,
          byCode: user.employeeCode || '',
        },
      },
    }
  );
}

/** The member tells the OTP: the security is paid back / put against the EMI now. */
export async function verifyWithdrawalOtp(req, res) {
  const w = await loadRequest(req);
  openForOtp(w);
  const otp = asString(req.body?.otp);
  if (!/^\d{6}$/.test(otp)) throw invalid({ otp: 'Enter the 6-digit OTP' });
  if (!w.otpChallenge) throw new HttpError(409, 'No OTP has been sent yet. Send the OTP first.');
  const ch = await OtpChallenge.findById(w.otpChallenge).select('+hash');
  if (!ch) throw new HttpError(409, 'No OTP has been sent yet. Send the OTP first.');
  if (ch.consumedAt) throw new HttpError(409, 'This OTP has already been used. Send a new OTP.');
  if (ch.expiresAt.getTime() < Date.now()) throw new HttpError(410, 'The OTP has expired. Send a new OTP.');
  if (ch.attempts >= 3) throw new HttpError(429, 'Too many wrong attempts. Send a new OTP.');
  const given = Buffer.from(hashOtp(ch._id, otp), 'hex');
  const stored = Buffer.from(ch.hash, 'hex');
  if (!(given.length === stored.length && crypto.timingSafeEqual(given, stored))) {
    ch.attempts += 1;
    await ch.save();
    const left = 3 - ch.attempts;
    throw invalid({ otp: left > 0 ? `Incorrect OTP. ${left} attempt${left > 1 ? 's' : ''} left.` : 'Incorrect OTP. Send a new OTP.' });
  }
  const m = await Member.findById(w.member).select('isBlocked');
  if (m?.isBlocked) throw new HttpError(409, 'This member is blocked. Unblock the member first.');
  // the OTP is right: do what was approved. An adjustment is received as an EMI (paid by "security").
  if (w.kind === 'adjust') {
    const l = await LoanPayment.findOne({ _id: w.loanPayment, status: 'paid' }).populate(POPULATE);
    if (!l) throw new HttpError(409, 'The loan is no longer open');
    const line = l.lines.find((x) => String(x.member) === String(w.member));
    const doc = await receive(req, l, line, { amountPaise: w.amountPaise, paidOn: startOfToday(), payMode: 'security', reference: `Security ${w.receiptNo}` });
    w.emiReceiptNo = doc.receiptNo;
  }
  ch.verifiedAt = new Date();
  ch.consumedAt = new Date();
  await ch.save();
  w.otpVerifiedAt = new Date();
  w.completedByCode = req.user.employeeCode || '';
  await w.save();
  if (w.kind === 'withdraw') {
    const bal = await balanceOf(req, w.member);
    if (bal.depositedPaise > 0 && bal.availablePaise <= 0) {
      await blockMemberOnSecurityReturn(w.member, w.receiptNo, req.user);
    }
  }
  await w.populate(POPULATE);
  await audit(req, { action: 'securityWithdrawal.complete', entity: 'SecurityWithdrawal', entityId: w._id, after: { receiptNo: w.receiptNo, member: w.memberCode, kind: w.kind, amount: w.amountPaise / 100, emiReceipt: w.emiReceiptNo } });
  res.json({ withdrawal: presentWithdrawal(w) });
}

/**
 * Completes an approved withdrawal without the member's OTP. Admins only (the same rule as the commission paid without OTP): the
 * request is done at once, and the remark is kept in the audit trail. Nothing is done twice: the update applies only while the
 * request still waits for its OTP.
 */
export async function completeWithoutOtp(req, res) {
  if (!['super_admin', 'admin'].includes(req.user.role)) throw new HttpError(403, 'Only the admin can complete a withdrawal without the OTP');
  const w = await loadRequest(req);
  openForOtp(w);
  const m = await Member.findById(w.member).select('isBlocked');
  if (m?.isBlocked) throw new HttpError(409, 'This member is blocked. Unblock the member first.');
  const reason = asString(req.body?.reason).slice(0, 200) || 'completed by the admin without OTP';
  const done = await SecurityWithdrawal.updateOne(
    { _id: w._id, status: 'approved', otpRequired: true, otpVerifiedAt: { $exists: false } },
    { $set: { otpVerifiedAt: new Date(), completedByCode: req.user.employeeCode || '', withoutOtp: true, withoutOtpReason: reason } },
  );
  if (!done.modifiedCount) throw new HttpError(409, 'This request was just completed by someone else. Reload and check.');
  // an OTP that was sent earlier can no longer be used
  if (w.otpChallenge) await OtpChallenge.updateOne({ _id: w.otpChallenge, consumedAt: { $exists: false } }, { $set: { consumedAt: new Date() } });
  if (w.kind === 'withdraw') {
    const bal = await balanceOf(req, w.member);
    if (bal.depositedPaise > 0 && bal.availablePaise <= 0) {
      await blockMemberOnSecurityReturn(w.member, w.receiptNo, req.user);
    }
  }
  const fresh = await SecurityWithdrawal.findById(w._id).populate(POPULATE);
  await audit(req, { action: 'securityWithdrawal.completeWithoutOtp', entity: 'SecurityWithdrawal', entityId: w._id, after: { receiptNo: w.receiptNo, member: w.memberCode, kind: w.kind, amount: w.amountPaise / 100, remark: reason } });
  res.json({ withdrawal: presentWithdrawal(fresh) });
}

export async function rejectWithdrawal(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Request not found');
  const w = await SecurityWithdrawal.findOne({ _id: req.params.id, ...branchFilter(req.user) });
  if (!w) throw new HttpError(404, 'Request not found');
  if (!(w.status === 'pending' || (w.status === 'approved' && w.otpRequired && !w.otpVerifiedAt))) throw new HttpError(409, `This request is already ${w.status === 'approved' ? 'completed' : w.status}`);
  const reason = asString(req.body?.reason);
  if (reason.length < 3 || reason.length > 200) throw invalid({ reason: 'Enter the reason (3–200 characters)' });
  w.status = 'rejected';
  w.rejectReason = reason;
  w.decidedAt = new Date();
  w.decidedBy = req.user._id;
  w.decidedByCode = req.user.employeeCode || '';
  await w.save();
  await w.populate(POPULATE);
  await audit(req, { action: 'securityWithdrawal.reject', entity: 'SecurityWithdrawal', entityId: w._id, after: { receiptNo: w.receiptNo, reason } });
  res.json({ withdrawal: presentWithdrawal(w) });
}
