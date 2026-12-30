import crypto from 'crypto';
import mongoose from 'mongoose';
import { Group } from '../models/Group.js';
import { GroupLeaderCommission, COMMISSION_STATUS } from '../models/GroupLeaderCommission.js';
import { syncAllGroups } from '../services/groupLeaderPayout.js';
import { issueOtp, takeVerified, consumeChallenge } from '../services/otpChallenges.js';
import { parseMonth } from '../services/groupLeaderCommission.js';
import { sendSms, isDevSms } from '../services/sms.js';
import { branchFilter, maskMobile, showMobile } from './groupController.js';
import { asString, createValidator, escapeRegex, HttpError, todayDateString, parseDateOnly } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { toMinor } from '../utils/money.js';
import { CashEntry } from '../models/CashEntry.js';
import { defaultWorkDate, assertDayOpen } from '../services/dayOpen.js';

/**
 * The commission that is paid goes to the Cashbook of the branch of the group: a payment entry "Group leader commission" dated like every other entry
 * made by hand (the admin: today; the others: the working day of their branch).
 */
async function commissionCashEntry(req, branchId, amountPaise, remark, commissionIds = []) {
  const date = await defaultWorkDate(branchId, req.user);
  await assertDayOpen(branchId, date, req.user);
  return CashEntry.create({ branch: branchId, date, side: 'payment', category: 'leader_commission', amountPaise, mode: 'cash', commissionIds, remark: String(remark).slice(0, 200), enteredByCode: req.user.employeeCode || '', createdBy: req.user._id });
}

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 3;
const OTP_RESEND_GAP_MS = 30 * 1000;
const OTP_MAX_SENDS_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

const POPULATE = [{ path: 'group', select: 'code name leaderName leaderMobile isActive' }, { path: 'branch', select: 'code name' }];
const currentMonth = () => todayDateString().slice(0, 7);

const present = (e, user) => ({
  id: e._id,
  month: e.month,
  groupId: String(e.group?._id || e.group),
  groupCode: e.group?.code || '',
  groupName: e.group?.name || '',
  leaderName: e.group?.leaderName || '',
  leaderMobile: showMobile(user, e.group?.leaderMobile),
  branch: e.branch?._id ? { id: e.branch._id, code: e.branch.code, name: e.branch.name } : null,
  loans: e.loans,
  perLoan: e.perLoanPaise === undefined || e.perLoanPaise === null ? null : e.perLoanPaise / 100,
  amount: e.amountPaise / 100,
  status: e.status,
  depositedAt: e.depositedAt || null,
  depositedToMobile: e.depositedToMobile || '',
  autoPaid: Boolean(e.autoPaid),
  legacySummary: Boolean(e.status === 'deposited' && (e.perLoanPaise === undefined || e.perLoanPaise === null) && !e.autoPaid && e.loans <= 2 && e.amountPaise > e.loans * 5000),
});

/** Monthly group-wise report. */
export async function report(req, res) {
  const isPaidQuery = req.query.status === 'deposited' || req.query.paidFrom || req.query.paidTo;
  const month = asString(req.query.month) || currentMonth();
  if (!isPaidQuery && parseMonth(month) === null) throw new HttpError(422, 'Choose a valid month', { month: 'Choose a valid month' });

  const filter = { ...branchFilter(req.user) };
  if (!isPaidQuery || (!req.query.paidFrom && !req.query.paidTo)) filter.month = month;
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  if (COMMISSION_STATUS.includes(req.query.status)) filter.status = req.query.status;

  if (req.query.paidFrom || req.query.paidTo) {
    filter.status = 'deposited';
    filter.depositedAt = {};
    if (req.query.paidFrom) {
      const pFrom = parseDateOnly(asString(req.query.paidFrom));
      if (pFrom) filter.depositedAt.$gte = pFrom;
    }
    if (req.query.paidTo) {
      const pTo = parseDateOnly(asString(req.query.paidTo));
      if (pTo) filter.depositedAt.$lte = new Date(pTo.getTime() + 86400000 - 1);
    }
    if (Object.keys(filter.depositedAt).length === 0) delete filter.depositedAt;
  }

  let entries = await GroupLeaderCommission.find(filter).populate(POPULATE).sort({ depositedAt: -1, createdAt: -1 });
  const q = asString(req.query.q).toLowerCase();
  if (q) {
    entries = entries.filter((e) => [e.group?.code, e.group?.name, e.group?.leaderName].some((x) => String(x || '').toLowerCase().includes(q)));
  }
  if (!isPaidQuery) {
    entries.sort((a, b) => String(a.group?.code).localeCompare(String(b.group?.code)));
  }

  const sum = (list) => list.reduce((s, e) => s + e.amountPaise, 0) / 100;
  const pending = entries.filter((e) => e.status === 'pending');
  const deposited = entries.filter((e) => e.status === 'deposited');
  res.json({
    month: isPaidQuery ? '' : month,
    items: entries.map((e) => present(e, req.user)),
    totals: {
      groups: entries.length,
      loans: entries.reduce((s, e) => s + e.loans, 0),
      pendingAmount: sum(pending),
      pendingCount: pending.length,
      depositedAmount: sum(deposited),
      depositedCount: deposited.length,
      totalAmount: sum(entries),
    },
    smsMode: isDevSms() ? 'dev' : 'live',
  });
}

/** Recomputes commission entries for every group the caller can see. Deposited entries are untouched. */
export async function generate(req, res) {
  const total = await syncAllGroups(branchFilter(req.user));
  await audit(req, { action: 'groupLeaderCommission.generate', entity: 'GroupLeaderCommission', entityId: 'all', after: total });
  res.json(total);
}

// ---- OTP deposit ---------------------------------------------------------------------------

const otpHash = (entryId, otp) =>
  crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${entryId}:${otp}`).digest('hex');

async function loadEntry(req, { withOtp = false } = {}) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Commission entry not found');
  let q = GroupLeaderCommission.findOne({ _id: req.params.id, ...branchFilter(req.user) });
  if (withOtp) q = q.select('+otpHash +otpExpiresAt +otpAttempts +otpSentCount +otpWindowStart +otpLastSentAt +otpMobile');
  const e = await q.populate(POPULATE);
  if (!e) throw new HttpError(404, 'Commission entry not found');
  return e;
}

/** Sends an OTP to the group leader's registered mobile number. */
export async function sendOtp(req, res) {
  const e = await loadEntry(req, { withOtp: true });
  if (e.status === 'deposited') throw new HttpError(409, 'This commission has already been deposited');
  if (!e.group || e.group.isActive === false) throw new HttpError(409, 'The group is inactive');
  const mobile = e.group.leaderMobile;
  if (!mobile) throw new HttpError(409, 'The group leader has no registered mobile number');

  const now = Date.now();
  if (e.otpLastSentAt && now - e.otpLastSentAt.getTime() < OTP_RESEND_GAP_MS) {
    const wait = Math.ceil((OTP_RESEND_GAP_MS - (now - e.otpLastSentAt.getTime())) / 1000);
    throw new HttpError(429, `Please wait ${wait} seconds before requesting another OTP`);
  }
  if (!e.otpWindowStart || now - e.otpWindowStart.getTime() > HOUR_MS) {
    e.otpWindowStart = new Date(now);
    e.otpSentCount = 0;
  }
  if (e.otpSentCount >= OTP_MAX_SENDS_PER_HOUR) {
    throw new HttpError(429, 'Too many OTP requests for this commission. Please try again after some time.');
  }

  const otp = String(crypto.randomInt(100000, 1000000));
  const amount = (e.amountPaise / 100).toFixed(2);
  const text = `Udgam Microfinance: OTP ${otp} to receive your group leader commission of Rs ${amount} for ${e.month}. Valid for 5 minutes. Do not share this OTP.`;

  // Store first, send second: a failed SMS leaves a harmless unused OTP.
  e.otpHash = otpHash(e._id, otp);
  e.otpExpiresAt = new Date(now + OTP_TTL_MS);
  e.otpAttempts = 0;
  e.otpMobile = mobile;
  e.otpLastSentAt = new Date(now);
  e.otpSentCount += 1;
  await e.save();

  let sms = { sent: false };
  try {
    sms = await sendSms({ to: mobile, text });
  } catch (err) {
    console.warn('[sendOtp] SMS dispatch error:', err?.message || err);
  }
  await audit(req, {
    action: 'groupLeaderCommission.otpSent',
    entity: 'GroupLeaderCommission',
    entityId: e._id,
    after: { to: maskMobile(mobile), month: e.month, amount },
  });
  res.json({
    sentTo: maskMobile(mobile),
    expiresAt: e.otpExpiresAt,
    smsSent: Boolean(sms?.sent && !sms?.dev),
  });
}

/** Marks the commission deposited — only reachable with the correct, unexpired OTP. */
export async function verifyOtp(req, res) {
  const e = await loadEntry(req, { withOtp: true });
  const otp = asString(req.body?.otp);
  const v = createValidator();
  if (!/^\d{6}$/.test(otp)) v.add('otp', 'Enter the 6-digit OTP');
  v.throwIfAny();

  if (e.status === 'deposited') throw new HttpError(409, 'This commission has already been deposited');
  if (!e.otpHash || !e.otpExpiresAt) throw new HttpError(409, 'No OTP has been sent. Please send an OTP first.');
  if (e.otpExpiresAt.getTime() < Date.now()) throw new HttpError(410, 'The OTP has expired. Please send a new OTP.');
  if (e.otpAttempts >= OTP_MAX_ATTEMPTS) throw new HttpError(429, 'Too many wrong attempts. Please send a new OTP.');
  // The number must still be the one the OTP went to (it may have been changed by an admin).
  if (e.otpMobile && e.group?.leaderMobile !== e.otpMobile) {
    throw new HttpError(409, 'The leader mobile number has changed. Please send a new OTP.');
  }

  {
    // only the OTP that was sent to the leader's mobile (no test code)
    const given = Buffer.from(otpHash(e._id, otp), 'hex');
    const stored = Buffer.from(e.otpHash, 'hex');
    const match = given.length === stored.length && crypto.timingSafeEqual(given, stored);
    if (!match) {
      e.otpAttempts += 1;
      await e.save();
      const left = OTP_MAX_ATTEMPTS - e.otpAttempts;
      await audit(req, { action: 'groupLeaderCommission.otpFailed', entity: 'GroupLeaderCommission', entityId: e._id, after: { attemptsLeft: left } });
      throw new HttpError(422, left > 0 ? `Incorrect OTP. ${left} attempt${left > 1 ? 's' : ''} left.` : 'Incorrect OTP. Please send a new OTP.', {
        otp: 'Incorrect OTP',
      });
    }
  }

  e.status = 'deposited';
  e.depositedAt = new Date();
  e.depositedBy = req.user._id;
  e.depositedToMobile = maskMobile(e.otpMobile || e.group?.leaderMobile);
  e.otpHash = undefined;
  e.otpExpiresAt = undefined;
  e.otpAttempts = 0;
  e.otpMobile = undefined;
  await commissionCashEntry(req, e.branch?._id || e.branch, e.amountPaise, `Group leader commission ${e.group?.code || ''} ${e.group?.leaderName || ''} (${e.month})`, [e._id]);
  await e.save();
  await audit(req, {
    action: 'groupLeaderCommission.deposited',
    entity: 'GroupLeaderCommission',
    entityId: e._id,
    after: { month: e.month, amount: e.amountPaise / 100, to: e.depositedToMobile },
  });
  res.json({ entry: present(e, req.user) });
}

// ---- due commission of a group, paid with one OTP ----------------------------------------------------------------------------------

/** The commission that is due: pending months up to this month (payout month <= currentMonth, so e.g. Oct's commission due in Nov shows from 1 Nov, Nov's due in Dec shows from 1 Dec, Dec's due in Jan waits for 1 Jan). */
const dueFilter = (user) => ({ status: 'pending', month: { $lte: currentMonth() }, ...branchFilter(user) });

/**
 * Groups with commission due, one row per group with its pending months. `q` finds a group by code, name or leader, so
 * the payment starts from the group code.
 */
export async function dueByGroup(req, res) {
  const filter = dueFilter(req.user);
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  const q = asString(req.query.q);
  let entries = await GroupLeaderCommission.find(filter).populate(POPULATE).sort({ month: 1 });
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    entries = entries.filter((e) => [e.group?.code, e.group?.name, e.group?.leaderName].some((x) => rx.test(String(x || ''))));
  }
  const groups = new Map();
  for (const e of entries) {
    const k = String(e.group?._id || e.group);
    if (!groups.has(k)) {
      groups.set(k, {
        groupId: k, groupCode: e.group?.code || '', groupName: e.group?.name || '', leaderName: e.group?.leaderName || '',
        leaderMobile: showMobile(req.user, e.group?.leaderMobile), hasMobile: Boolean(e.group?.leaderMobile), active: e.group?.isActive !== false,
        branch: e.branch?._id ? { id: e.branch._id, code: e.branch.code, name: e.branch.name } : null, entries: [], loans: 0, loanMonths: 0, totalDue: 0,
      });
    }
    const g = groups.get(k);
    g.entries.push({ id: e._id, month: e.month, loans: e.loans, perLoan: e.perLoanPaise == null ? null : e.perLoanPaise / 100, amount: e.amountPaise / 100 });
    g.loanMonths += e.loans;
    g.loans = Math.max(g.loans, e.loans);
    g.totalDue += e.amountPaise / 100;
  }
  const items = [...groups.values()].sort((a, b) => a.groupCode.localeCompare(b.groupCode));
  res.json({ items: items.slice(0, 2000), total: items.length, totalDue: items.reduce((s, g) => s + g.totalDue, 0), smsMode: isDevSms() ? 'dev' : 'live' });
}

async function loadDueGroup(req) {
  const groupId = req.body?.groupId;
  if (!mongoose.isValidObjectId(groupId)) throw new HttpError(422, 'Choose the group', { groupId: 'Choose the group' });
  const group = await Group.findOne({ _id: groupId, isDeleted: false, ...branchFilter(req.user) });
  if (!group) throw new HttpError(404, 'Group not found');
  let entries = await GroupLeaderCommission.find({ group: group._id, ...dueFilter(req.user) }).sort({ month: 1 });
  if (!entries.length) throw new HttpError(409, 'No commission is due for this group');
  // month wise: only the months that were chosen are paid (none chosen: everything that is due)
  const months = Array.isArray(req.body?.months) ? [...new Set(req.body.months.map((m) => asString(m)).filter(Boolean))].sort() : [];
  if (months.length) {
    entries = entries.filter((e) => months.includes(e.month));
    if (entries.length !== months.length) throw new HttpError(409, 'A chosen month is not due (it may have been paid). Reload and choose again.', { months: 'Reload and choose the months again' });
  }
  // the commission of a month can be paid for less than it is due (never for more)
  const given = req.body?.amounts && typeof req.body.amounts === 'object' ? req.body.amounts : {};
  const pays = entries.map((e) => {
    const v = given[e.month];
    if (v === undefined || v === null || String(v).trim() === '') return { entry: e, payPaise: e.amountPaise };
    const paise = toMinor(typeof v === 'number' ? String(v) : asString(v));
    if (paise === null || paise < 100) throw new HttpError(422, `Enter the commission of ${e.month} (₹1 or more, up to 2 decimals)`, { amounts: `Enter the commission of ${e.month} (₹1 or more)` });
    if (paise > e.amountPaise) throw new HttpError(422, `The commission of ${e.month} cannot be more than ₹${e.amountPaise / 100}`, { amounts: `The commission of ${e.month} cannot be more than ₹${e.amountPaise / 100}` });
    return { entry: e, payPaise: paise };
  });
  const edited = pays.some((p) => p.payPaise !== p.entry.amountPaise);
  // the OTP belongs to this group, to exactly these months and to exactly these amounts
  const subject = months.length || edited ? `${group._id}|${pays.map((p) => `${p.entry.month}:${p.payPaise}`).join(',')}` : String(group._id);
  return { group, entries, pays, total: pays.reduce((s, p) => s + p.payPaise, 0), subject };
}

/** Sends one OTP to the group leader's registered mobile for everything that is due. */
export async function sendDueOtp(req, res) {
  const { group, entries, total, subject } = await loadDueGroup(req);
  if (group.isActive === false) throw new HttpError(409, 'The group is inactive');
  if (!group.leaderMobile) throw new HttpError(409, 'The group leader has no registered mobile number');
  const { challenge, otp } = await issueOtp({ user: req.user, purpose: 'group_commission', subject, sentTo: maskMobile(group.leaderMobile) });
  const text = `Udgam Microfinance: OTP ${otp} to receive your group leader commission of Rs ${(total / 100).toFixed(2)} (${entries.length} month${entries.length === 1 ? '' : 's'}). Valid for 5 minutes. Do not share this OTP.`;
  let sms = { sent: false };
  try {
    sms = await sendSms({ to: group.leaderMobile, text });
  } catch (err) {
    console.warn('[sendDueOtp] SMS dispatch error:', err?.message || err);
  }
  await audit(req, { action: 'groupLeaderCommission.otpSent', entity: 'Group', entityId: group._id, after: { to: maskMobile(group.leaderMobile), months: entries.length, amount: total / 100 } });
  res.json({
    challengeId: challenge._id,
    sentTo: maskMobile(group.leaderMobile),
    expiresAt: challenge.expiresAt,
    smsSent: Boolean(sms?.sent && !sms?.dev),
  });
}

/** Pays everything that is due to the group: needs the OTP that the leader shared (verified first). */
export async function payDue(req, res) {
  const { group, entries, pays, total, subject } = await loadDueGroup(req);
  // A group whose leader has no registered mobile number (many groups brought over from the old system) has no OTP to verify: the admin pays it
  // without the OTP and has to give the reason, which is kept in the audit trail.
  let ch = null;
  // The admin can pay without the OTP of the leader (a group whose leader has no mobile can be paid no other way). Nobody else can.
  const noOtpReason = asString(req.body?.noOtpReason).slice(0, 200) || 'paid by the admin without OTP';
  if (req.body?.withoutOtp === true || req.body?.withoutOtp === 'true') {
    if (!['super_admin', 'admin'].includes(req.user.role)) throw new HttpError(403, 'Only the admin can pay a commission without the leader OTP');
  } else {
    ch = await takeVerified(req.body?.challengeId, req.user, 'group_commission', subject);
    if (!ch) throw new HttpError(422, 'Verify the OTP of the group leader first', { otp: 'Verify the OTP first' });
  }
  // the cashbook entry first (a day that is closed refuses it); it is taken back when the commission was paid by someone else meanwhile
  const cash = await commissionCashEntry(req, group.branch, total, `Group leader commission ${group.code} ${group.leaderName || ''} (${entries.map((e) => e.month).join(', ')})`, entries.map((e) => e._id));
  let claimed = 0;
  for (const { entry, payPaise } of pays) {
    // eslint-disable-next-line no-await-in-loop
    const one = await GroupLeaderCommission.updateOne(
      { _id: entry._id, status: 'pending' },
      { $set: { status: 'deposited', depositedAt: new Date(), depositedBy: req.user._id, depositedToMobile: ch ? maskMobile(group.leaderMobile) : group.leaderMobile ? `${maskMobile(group.leaderMobile)} (paid without OTP)` : 'no mobile — paid without OTP', amountPaise: payPaise, ...(payPaise !== entry.amountPaise ? { originalAmountPaise: entry.amountPaise } : {}) }, $unset: { otpHash: '', otpExpiresAt: '', otpMobile: '' } },
    );
    claimed += one.modifiedCount;
  }
  if (claimed !== pays.length) {
    await CashEntry.deleteOne({ _id: cash._id }).catch(() => {});
    throw new HttpError(409, 'Some of this commission was just paid by someone else. Reload and check.');
  }
  if (ch) await consumeChallenge(ch);
  await audit(req, { action: 'groupLeaderCommission.deposited', entity: 'Group', entityId: group._id, after: { ...(ch ? {} : { withoutOtp: noOtpReason }), months: entries.map((e) => e.month), amount: total / 100, ...(pays.some((p) => p.payPaise !== p.entry.amountPaise) ? { due: entries.reduce((s, e) => s + e.amountPaise, 0) / 100 } : {}), to: maskMobile(group.leaderMobile) } });
  res.json({ paid: entries.length, amount: total / 100, months: entries.map((e) => e.month) });
}
