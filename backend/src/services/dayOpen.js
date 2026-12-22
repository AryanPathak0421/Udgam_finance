import mongoose from 'mongoose';
import { DayClose } from '../models/DayClose.js';
import { HttpError, parseDateOnly, startOfToday } from '../utils/http.js';
import { offDaysFor, nextWorking, addDay } from './holidays.js';

const DAY = 24 * 3600 * 1000;
const ADMIN = ['super_admin', 'admin'];
const iso = (d) => new Date(d).toISOString().slice(0, 10);
const isAdminUser = (user) => Boolean(user && ADMIN.includes(user.role));

/**
 * The date a branch works on: the next working day after its last approved day close (denomination),
 * skipping Sundays and holidays. A branch with no approved close has no such date.
 * Only the other users are held to it; the admin works on any date.
 */
export async function branchWorkingDate(branchId) {
  if (!branchId) return null;
  const [revoked, last] = await Promise.all([
    DayClose.findOne({ branch: branchId, status: 'revoked' }).sort({ date: 1 }).select('date').lean(),
    DayClose.findOne({ branch: branchId, status: 'approved' }).sort({ date: -1 }).select('date').lean(),
  ]);
  const off = await offDaysFor(branchId);
  // a day the admin has revoked (a back date) is worked on first; once its denomination is approved the branch is back on the day after its last approved close
  if (revoked) return nextWorking(revoked.date, off);
  if (!last) return null;
  return nextWorking(addDay(last.date), off);
}

/** What a branch may still do while the admin has REJECTED its denomination: collect EMIs (and make the denomination again). */
const ALLOWED_WHEN_REJECTED = [/^\/emi\/(collect|pay)\b/, /^\/app\/emi-(collections|payments)\b/, /^\/day-close\b/];
/** What is blocked then: requisition, approval, loan payment, product entry, settlement, new member, group and security (savings) work, commission payment, vouchers, bank deposit / withdrawal. */
const BLOCKED_WHEN_REJECTED = [
  /^\/loan-requisitions\b/, /^\/loan-payments\b/, /^\/stock-(entries|orders|payments|products|transfers)\b/, /^\/settlements\b/, /^\/members\b/, /^\/app\/members\b/,
  /^\/groups\b/, /^\/group-transfer\b/, /^\/savings\b/, /^\/group-leader-commission\/pay\b/, /^\/accounts\/(payment-vouchers|receive-vouchers|bank-deposits|bank-withdrawals|branch-transfers)\b/,
  /^\/cashbook\/entries\b/, /^\/hr\/(room-rents|salary\/pay)\b/,
];

/**
 * While the admin has rejected the denomination of a branch, its users can only collect EMIs (the admin is not held to this; the day is made again
 * on the Denomination screen). Called for every request that writes, once the user is known.
 */
export async function assertNotRejected(req) {
  const user = req.user;
  if (!user || isAdminUser(user) || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return;
  const path = String(req.originalUrl || '').split('?')[0].replace(/^\/api/, '');
  if (ALLOWED_WHEN_REJECTED.some((rx) => rx.test(path)) || !BLOCKED_WHEN_REJECTED.some((rx) => rx.test(path))) return;
  const wanted = req.body?.branch && mongoose.isValidObjectId(String(req.body.branch)) ? [String(req.body.branch)] : (user.branches || []).map(String);
  if (!wanted.length) return;
  const rejected = await DayClose.find({ branch: { $in: wanted }, status: 'rejected' }).select('branch date').lean();
  // a user of several branches is held only when every branch in question is rejected
  if (rejected.length && new Set(rejected.map((r) => String(r.branch))).size === wanted.length) {
    const d = iso(rejected.sort((a, b) => b.date - a.date)[0].date);
    throw new HttpError(409, `The denomination of ${d} was rejected by the admin. Only EMI collection is allowed until the denomination is made again and approved.`, { date: 'Denomination rejected: only EMI collection is allowed' });
  }
}

/**
 * Work (EMI, payments, entries ...) of a branch is made on its working date only: not on a day that is closed (made its denomination for, even if the
 * admin has not approved it yet) and not on a later day. The admin is not held to this. Head office has no day close.
 */
export async function assertDayOpen(branchId, date, user) {
  if (!branchId || isAdminUser(user)) return;
  const dIso = iso(date);
  const dStart = new Date(`${dIso}T00:00:00.000Z`);
  const dEnd = new Date(dStart.getTime() + DAY);
  const isRevoked = await DayClose.exists({ branch: branchId, date: { $gte: dStart, $lt: dEnd }, status: 'revoked' });
  const working = await branchWorkingDate(branchId);
  if (!isRevoked && working && dIso !== iso(working)) {
    throw new HttpError(409, `This branch works on ${iso(working)} (its next open day). Work cannot be made for ${dIso}.`, { date: `The branch works on ${iso(working)}` });
  }
  const waiting = await DayClose.findOne({ branch: branchId, status: 'submitted' }).select('date').lean();
  if (waiting && !isRevoked) throw new HttpError(409, `The denomination of ${iso(waiting.date)} is waiting for the admin. Work continues after it is approved.`, { date: 'Waiting for the admin' });
  if (!isRevoked) {
    const closed = await DayClose.findOne({ branch: branchId, date: { $gte: dStart, $lt: dEnd }, status: { $in: ['submitted', 'approved'] } }).select('date status').lean();
    if (closed) {
      throw new HttpError(409, `The day ${iso(closed.date)} of this branch is closed${closed.status === 'submitted' ? ' (waiting for the admin)' : ''}. Work is made on ${iso(new Date(closed.date.getTime() + DAY))} only.`, { date: 'This day is closed' });
    }
  }
}

/**
 * Ensures neither the given date nor a later date is locked by a submitted/approved DayClose
 * (unless the given date itself has been explicitly revoked by an admin for back-date editing).
 * Applies to all users including admins so Cashbook entries cannot silently diverge from approved Denomination balances.
 */
export async function assertDayCloseUnlocked(branchId, date) {
  if (!branchId || !date) return;
  const dIso = iso(date);
  const dStart = parseDateOnly(dIso);
  if (!dStart) return;
  const dEnd = new Date(dStart.getTime() + DAY);

  const onDate = await DayClose.findOne({
    branch: branchId,
    date: { $gte: dStart, $lt: dEnd },
  }).select('date status').lean();

  if (onDate?.status === 'revoked') return;
  if (onDate && ['submitted', 'approved'].includes(onDate.status)) {
    throw new HttpError(
      409,
      `Day ${dIso} is already ${onDate.status} in Denomination & Cashbook Approval. Cancel or Revoke that Day Close first before modifying entries.`,
      { date: `Day ${dIso} is ${onDate.status}` },
    );
  }

  const laterClosed = await DayClose.findOne({
    branch: branchId,
    date: { $gte: dEnd },
    status: { $in: ['submitted', 'approved'] },
  }).sort({ date: 1 }).select('date status').lean();

  if (laterClosed) {
    throw new HttpError(
      409,
      `A later day (${iso(laterClosed.date)}) already has a ${laterClosed.status} Day Close. Revoke ${iso(laterClosed.date)} first before modifying ${dIso}.`,
      { date: `Later day ${iso(laterClosed.date)} is ${laterClosed.status}` },
    );
  }
}

/** The date work is made on when none is given: the working date of the branch for the other users (the admin and branches with no day close: today). */
export async function defaultWorkDate(branchId, user) {
  const today = startOfToday();
  const off = await offDaysFor(branchId);
  if (!branchId || !user || isAdminUser(user)) return nextWorking(today, off);
  const working = await branchWorkingDate(branchId);
  if (!working) return nextWorking(today, off);
  if (working > today) throw new HttpError(409, `The day of this branch is closed. Work opens on ${iso(working)}.`, { date: `Work opens on ${iso(working)}` });
  return nextWorking(working, off);
}
