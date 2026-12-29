import { Commission } from '../models/Commission.js';
import { FinancialYear } from '../models/FinancialYear.js';
import { GroupDisbursement } from '../models/GroupDisbursement.js';
import { GroupLeaderCommission } from '../models/GroupLeaderCommission.js';
import { LoanPayment } from '../models/LoanPayment.js';
import { LoanSettlement } from '../models/LoanSettlement.js';
import { Group } from '../models/Group.js';
import { generateGroupLeaderCommission, parseMonth, monthKey } from './groupLeaderCommission.js';

const monthStart = (m) => new Date(`${m}-01T00:00:00.000Z`);
const monthEnd = (m) => new Date(monthStart(monthKey(parseMonth(m) + 1)).getTime() - 1);

/**
 * The commission of the loans disbursed BEFORE this month (the loans of the old system) is taken as already paid: it is marked deposited
 * by itself ("auto paid", no OTP, no cash entry) and never waits in the pending list. Set GROUP_LEADER_PAID_BEFORE_MONTH ('YYYY-MM') to change
 * the month; the default is 2026-07, i.e. every loan disbursed before 1 July 2026.
 */
export const PAID_BEFORE_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/.test(process.env.GROUP_LEADER_PAID_BEFORE_MONTH || '') ? process.env.GROUP_LEADER_PAID_BEFORE_MONTH : '2026-07';
const isOldLoanMonth = (month) => parseMonth(month) < parseMonth(PAID_BEFORE_MONTH);

/** Loads the financial years and the active group leader rules (the "All ranks" rule per year). */
export async function loadRuleContext() {
  const [fys, rules] = await Promise.all([
    FinancialYear.find().sort({ startDate: 1 }),
    Commission.find({
      commissionFor: 'group_leader',
      isDeleted: false,
      isActive: true,
      $or: [{ rank: { $exists: false } }, { rank: null }],
    }),
  ]);
  const byFy = new Map();
  for (const r of rules) {
    byFy.set(String(r.financialYear), {
      amountPaise: r.commissionValue,
      durationMonths: r.durationMonths || 4,
      startDelayMonths: r.startDelayMonths ?? 1,
    });
  }
  return { fys, byFy };
}

// The rule in force for loans disbursed in `month` is the one of that month's financial year.
export function ruleForMonth(ctx, month) {
  const d = monthStart(month);
  const fy = ctx.fys.find((f) => f.startDate <= d && d <= f.endDate);
  const rule = fy ? ctx.byFy.get(String(fy._id)) || null : null;
  if (rule) return rule;
  if (ctx.byFy.size > 0) {
    return ctx.byFy.values().next().value;
  }
  return null;
}

/** Months in which a disbursement of `month` earns commission under `rule`. */
export function payoutMonths(month, rule) {
  const start = parseMonth(month);
  const out = [];
  for (let k = 0; k < rule.durationMonths; k += 1) out.push(monthKey(start + rule.startDelayMonths + k));
  return out;
}

const istMonth = (d) => {
  if (!d) return null;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).formatToParts(new Date(d));
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  return y && m ? `${y}-${m}` : null;
};

/**
 * Loans disbursed to each group in each month, from the group loans that were really paid out in the app (one loan per member of the group).
 * Active settlements are also loaded so a settled loan stops earning commission in months after its settlement month.
 * Map: group code -> Map(month -> { loans: number, settledMonths: string[] }).
 */
export async function loadRealDisbursements(codes) {
  const normCodes = [...new Set((codes || []).map((c) => String(c || '').trim().toUpperCase()).filter(Boolean))];
  if (!normCodes.length) return new Map();
  const rows = await LoanPayment.aggregate([
    { $match: { status: 'paid', $or: [{ loanType: 'group' }, { kind: 'group' }] } },
    {
      $project: {
        code: { $toUpper: { $trim: { input: { $ifNull: ['$group.code', ''] } } } },
        month: { $dateToString: { format: '%Y-%m', date: '$paidOn', timezone: 'Asia/Kolkata' } },
        memberCodes: { $map: { input: { $ifNull: ['$lines', []] }, as: 'l', in: { $toUpper: { $trim: { input: { $ifNull: ['$$l.code', ''] } } } } } },
      },
    },
    { $match: { code: { $in: normCodes } } },
  ]);

  const paymentIds = rows.map((r) => r._id);
  const settledByLoan = new Map();
  if (paymentIds.length) {
    const settlements = await LoanSettlement.find({ loanPayment: { $in: paymentIds }, status: 'active' })
      .select('loanPayment memberCode settledOn')
      .lean();
    for (const s of settlements) {
      const sm = istMonth(s.settledOn);
      if (!sm) continue;
      const mc = String(s.memberCode || '').trim().toUpperCase();
      settledByLoan.set(`${s.loanPayment}|${mc}`, sm);
    }
  }

  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.code)) map.set(r.code, new Map());
    const byMonth = map.get(r.code);
    if (!byMonth.has(r.month)) byMonth.set(r.month, { loans: 0, settledMonths: [] });
    const entry = byMonth.get(r.month);
    for (const mc of r.memberCodes || []) {
      entry.loans += 1;
      const sm = settledByLoan.get(`${r._id}|${mc}`);
      if (sm) entry.settledMonths.push(sm);
    }
  }
  return map;
}

let monthIndexSynced = false;

/**
 * Ensures the legacy unique index on `(group, month)` is replaced with a non-unique index
 * so incremental loans disbursed after a month was already deposited can create a pending top-up entry.
 */
async function ensureNonUniqueMonthIndex() {
  if (monthIndexSynced || GroupLeaderCommission.db?.readyState !== 1) return;
  monthIndexSynced = true;
  try {
    const col = GroupLeaderCommission.collection;
    if (!col?.indexes) return;
    const idxs = await col.indexes();
    const legacy = idxs.find((i) => i.unique && i.key?.group === 1 && i.key?.month === 1 && Object.keys(i.key).length === 2);
    if (legacy) {
      await col.dropIndex(legacy.name);
      await col.createIndex({ group: 1, month: 1 });
    }
  } catch (err) {
    console.warn('[GroupLeaderCommission] index migration skipped:', err.message);
  }
}

/**
 * Brings one group's commission entries in line with its disbursements and the rules.
 * - new payout months (or newly added loans for an already-deposited month) get a pending entry for the remaining balance
 * - pending entries are updated (an outstanding OTP is cancelled if the amount changed)
 * - pending entries (and obsolete autoPaid cutoff rows) that no longer earn anything are removed
 * - genuine deposited (OTP/Admin paid) entries are never altered or deleted
 */
export async function syncGroupEntries(group, ctx, realByGroup) {
  await ensureNonUniqueMonthIndex();
  // the loans really paid out; the counts entered by hand (the first version) count for the months that have no real loan
  const manual = await GroupDisbursement.find({ group: group._id });
  const codeKey = String(group.code || '').trim().toUpperCase();
  const real = (realByGroup || (await loadRealDisbursements([codeKey]))).get(codeKey);
  const merged = new Map(manual.map((d) => [d.month, { loans: d.loans, settledMonths: [] }]));
  for (const [month, info] of real || []) merged.set(month, info);
  const disbursements = [...merged].map(([month, info]) => ({ month, loans: info.loans, settledMonths: info.settledMonths || [] }));
  const payouts = new Map(); // payout month -> what the loans disbursed from PAID_BEFORE_MONTH on earn (still to be paid)
  const autoPaid = new Map(); // payout month -> what the older loans earn (taken as paid)
  let skippedNoRule = 0;

  for (const d of disbursements) {
    const rule = ruleForMonth(ctx, d.month);
    if (!rule) {
      skippedNoRule += 1;
      continue;
    }
    const r = generateGroupLeaderCommission({
      disbursements: [{ month: d.month, loans: d.loans }],
      amountPaise: rule.amountPaise,
      durationMonths: rule.durationMonths,
      startDelayMonths: rule.startDelayMonths,
    });
    const target = isOldLoanMonth(d.month) ? autoPaid : payouts;
    for (const m of r.months) {
      const settledCount = d.settledMonths.filter((sm) => m.month > sm).length;
      const eligibleLoans = Math.max(0, m.eligibleLoans - settledCount);
      if (eligibleLoans === 0) continue;
      const cur = target.get(m.month) || { loans: 0, amountPaise: 0, rates: new Set() };
      cur.loans += eligibleLoans;
      cur.amountPaise += eligibleLoans * m.perLoanPaise;
      cur.rates.add(m.perLoanPaise);
      target.set(m.month, cur);
    }
  }

  const existing = await GroupLeaderCommission.find({ group: group._id }).select('+otpHash').sort({ createdAt: 1 });
  const byMonth = new Map();
  for (const e of existing) {
    if (!byMonth.has(e.month)) byMonth.set(e.month, []);
    byMonth.get(e.month).push(e);
  }
  const stats = { created: 0, updated: 0, removed: 0, unchanged: 0, skippedNoRule };

  for (const [month, p] of payouts) {
    const perLoanPaise = p.rates.size === 1 ? [...p.rates][0] : undefined;
    const list = byMonth.get(month) || [];
    const paidManual = list.filter((x) => x.status === 'deposited' && !x.autoPaid);
    const staleAuto = list.filter((x) => x.status === 'deposited' && x.autoPaid);
    const pendings = list.filter((x) => x.status === 'pending');

    for (const a of staleAuto) {
      // eslint-disable-next-line no-await-in-loop
      await a.deleteOne();
      stats.removed += 1;
    }

    const paidPaise = paidManual.reduce((s, x) => s + Math.max(x.amountPaise || 0, x.originalAmountPaise || 0), 0);
    const paidLoans = paidManual.reduce((s, x) => s + (x.loans || 0), 0);
    const remPaise = Math.max(0, p.amountPaise - paidPaise);
    const remLoans = remPaise > 0 ? Math.max(1, p.loans - paidLoans) : 0;

    if (remPaise === 0) {
      for (const pe of pendings) {
        // eslint-disable-next-line no-await-in-loop
        await pe.deleteOne();
        stats.removed += 1;
      }
      if (paidManual.length) stats.unchanged += paidManual.length;
      continue;
    }

    const primaryPending = pendings[0];
    for (const dup of pendings.slice(1)) {
      // eslint-disable-next-line no-await-in-loop
      await dup.deleteOne();
      stats.removed += 1;
    }

    if (!primaryPending) {
      // eslint-disable-next-line no-await-in-loop
      await GroupLeaderCommission.create({
        group: group._id,
        branch: group.branch,
        month,
        loans: remLoans,
        perLoanPaise,
        amountPaise: remPaise,
        status: 'pending',
      });
      stats.created += 1;
    } else if (primaryPending.loans === remLoans && primaryPending.amountPaise === remPaise) {
      stats.unchanged += 1;
    } else {
      primaryPending.loans = remLoans;
      primaryPending.amountPaise = remPaise;
      primaryPending.perLoanPaise = perLoanPaise;
      primaryPending.otpHash = undefined; // the OTP message quoted the old amount
      primaryPending.otpExpiresAt = undefined;
      primaryPending.otpAttempts = 0;
      // eslint-disable-next-line no-await-in-loop
      await primaryPending.save();
      stats.updated += 1;
    }
  }

  // Older pre-cutoff loans: months without post-cutoff payouts are recorded as autoPaid (deposited) unless already manually paid
  for (const [month, p] of autoPaid) {
    if (payouts.has(month)) continue;
    const perLoanPaise = p.rates.size === 1 ? [...p.rates][0] : undefined;
    const list = byMonth.get(month) || [];
    if (list.some((x) => x.status === 'deposited' && !x.autoPaid)) {
      stats.unchanged += 1;
      continue;
    }
    const existingAuto = list.find((x) => x.status === 'deposited' && x.autoPaid);
    const firstPending = list.find((x) => x.status === 'pending');
    const targetDoc = existingAuto || firstPending;
    if (!targetDoc) {
      // eslint-disable-next-line no-await-in-loop
      await GroupLeaderCommission.create({ group: group._id, branch: group.branch, month, loans: p.loans, perLoanPaise, amountPaise: p.amountPaise, status: 'deposited', depositedAt: monthEnd(month), autoPaid: true });
      stats.created += 1;
    } else if (!existingAuto && firstPending) {
      firstPending.loans = p.loans;
      firstPending.perLoanPaise = perLoanPaise;
      firstPending.amountPaise = p.amountPaise;
      firstPending.status = 'deposited';
      firstPending.depositedAt = monthEnd(month);
      firstPending.autoPaid = true;
      firstPending.otpHash = undefined;
      firstPending.otpExpiresAt = undefined;
      firstPending.otpAttempts = 0;
      // eslint-disable-next-line no-await-in-loop
      await firstPending.save();
      stats.updated += 1;
    } else {
      stats.unchanged += 1;
    }
  }

  for (const e of existing) {
    if (!payouts.has(e.month) && !autoPaid.has(e.month) && (e.status === 'pending' || e.autoPaid)) {
      // eslint-disable-next-line no-await-in-loop
      await e.deleteOne();
      stats.removed += 1;
    }
  }
  return stats;
}

/** Brings the commission entries of every group in `filter` (a branch filter) in line with the loans and the rules. Returns the totals. */
export async function syncAllGroups(filter = {}) {
  const ctx = await loadRuleContext();
  const groups = await Group.find({ isDeleted: false, ...filter });
  const real = await loadRealDisbursements(groups.map((g) => g.code));
  const total = { groups: groups.length, created: 0, updated: 0, removed: 0, unchanged: 0, skippedNoRule: 0 };
  for (const g of groups) {
    // eslint-disable-next-line no-await-in-loop
    const s = await syncGroupEntries(g, ctx, real);
    for (const k of ['created', 'updated', 'removed', 'unchanged', 'skippedNoRule']) total[k] += s[k];
  }
  total.hasRule = ctx.byFy.size > 0;
  return total;
}

/** Syncs GroupLeaderCommission entries for a single group (used automatically when group loans are paid out or cancelled). */
export async function syncGroupByCode(code) {
  const clean = String(code || '').trim();
  if (!clean) return null;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const group = await Group.findOne({ isDeleted: false, code: new RegExp(`^${escaped}$`, 'i') });
  if (!group) return null;
  const ctx = await loadRuleContext();
  return syncGroupEntries(group, ctx);
}
