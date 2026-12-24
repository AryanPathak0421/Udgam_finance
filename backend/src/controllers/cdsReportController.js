import mongoose from 'mongoose';
import { LoanPayment } from '../models/LoanPayment.js';
import { LoanSettlement } from '../models/LoanSettlement.js';
import { EmiPayment } from '../models/EmiPayment.js';
import { AppEmiCollection } from '../models/AppEmiCollection.js';
import { Member } from '../models/Member.js';
import { Branch } from '../models/Branch.js';
import { User } from '../models/User.js';
import { Employee } from '../models/Hr.js';
import { Group } from '../models/Group.js';
import { asString, parseDateOnly, HttpError, startOfToday } from '../utils/http.js';
import { branchFilter, showMobile } from './groupController.js';
import { slowRun } from '../services/slowRun.js';

const DAY_NAMES = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const DAY_MS = 86400000;
const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const rupees = (p) => Math.round((p || 0)) / 100;
const round2 = (n) => Math.round((n || 0) * 100) / 100;
const escapeRegex = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function branchScope(req) {
  const filter = branchFilter(req.user);
  const wanted = asString(req.query.branch);
  if (mongoose.isValidObjectId(wanted)) {
    const own = filter.branch?.$in?.map(String);
    return own && !own.includes(wanted) ? { branch: { $in: [] } } : { branch: new mongoose.Types.ObjectId(wanted) };
  }
  return filter.branch ? { branch: { $in: filter.branch.$in.map((b) => new mongoose.Types.ObjectId(String(b))) } } : {};
}

async function resolveStaffNames() {
  const [users, emps] = await Promise.all([
    User.find({}).select('employeeCode name username').lean(),
    Employee.find({}).select('employeeCode name').lean(),
  ]);
  const map = new Map();
  users.forEach((u) => {
    const disp = (u.name || u.username || '').trim();
    if (u.employeeCode && disp) map.set(String(u.employeeCode).trim().toUpperCase(), disp);
  });
  emps.forEach((e) => {
    const disp = (e.name || '').trim();
    if (e.employeeCode && disp) map.set(String(e.employeeCode).trim().toUpperCase(), disp);
  });
  return map;
}

function parsePeriod(req) {
  const from = parseDateOnly(asString(req.query.from)) || startOfToday();
  const to = parseDateOnly(asString(req.query.to)) || from;
  if (to.getTime() < from.getTime()) {
    throw new HttpError(422, 'To Date cannot be earlier than From Date');
  }
  const toEnd = new Date(to.getTime() + 86400000 - 1);
  return { from, to, toEnd };
}

/**
 * Loads paid installment items & period receipts up to `toEnd` (and before `from`) for a batch of loanPayment IDs.
 * - `beforeItemAgg`/`beforeTotalAgg` include `legacy: true` so pre-cutover credits reduce remaining demand before `from`.
 * - `periodAgg` excludes `legacy: true` so old-system imports never inflate `Today Receive Amt`.
 * - `settlements` records `settledOn` so loans settled within `[from, toEnd]` (including same-day auto-settles) keep
 *   their period demand/receipts while loans settled after `toEnd` remain open as of `toEnd`.
 */
async function loadPaymentsForBatch(part, from, toEnd) {
  const [itemAgg, totalAgg, beforeItemAgg, beforeTotalAgg, periodAgg, settlements] = await Promise.all([
    EmiPayment.aggregate([
      { $match: { loanPayment: { $in: part }, status: 'paid', paidOn: { $lte: toEnd } } },
      { $unwind: '$items' },
      { $group: { _id: { lp: '$loanPayment', code: '$memberCode', no: '$items.no' }, paid: { $sum: '$items.amountPaise' } } },
    ]),
    EmiPayment.aggregate([
      { $match: { loanPayment: { $in: part }, status: 'paid', paidOn: { $lte: toEnd } } },
      { $group: { _id: { lp: '$loanPayment', code: '$memberCode' }, totalPaid: { $sum: '$amountPaise' } } },
    ]),
    EmiPayment.aggregate([
      { $match: { loanPayment: { $in: part }, status: 'paid', paidOn: { $lt: from } } },
      { $unwind: '$items' },
      { $group: { _id: { lp: '$loanPayment', code: '$memberCode', no: '$items.no' }, paid: { $sum: '$items.amountPaise' } } },
    ]),
    EmiPayment.aggregate([
      { $match: { loanPayment: { $in: part }, status: 'paid', paidOn: { $lt: from } } },
      { $group: { _id: { lp: '$loanPayment', code: '$memberCode' }, totalPaid: { $sum: '$amountPaise' } } },
    ]),
    EmiPayment.aggregate([
      { $match: { loanPayment: { $in: part }, status: 'paid', legacy: { $ne: true }, paidOn: { $gte: from, $lte: toEnd } } },
      {
        $group: {
          _id: { lp: '$loanPayment', code: '$memberCode' },
          periodPaid: { $sum: '$amountPaise' },
          periodNpaPaid: { $sum: { $cond: [{ $eq: ['$npa', true] }, '$amountPaise', 0] } },
        },
      },
    ]),
    LoanSettlement.find({ loanPayment: { $in: part }, status: 'active' }).select('loanPayment memberCode settledOn kind').lean(),
  ]);

  const toItemMap = (rows) => {
    const out = new Map();
    rows.forEach((x) => {
      const k = `${x._id.lp}|${String(x._id.code || '').trim().toUpperCase()}`;
      if (!out.has(k)) out.set(k, new Map());
      out.get(k).set(x._id.no, x.paid);
    });
    return out;
  };

  const byItem = toItemMap(itemAgg);
  const beforeByItem = toItemMap(beforeItemAgg);
  const totalBy = new Map(totalAgg.map((x) => [`${x._id.lp}|${String(x._id.code || '').trim().toUpperCase()}`, x.totalPaid]));
  const beforeTotalBy = new Map(beforeTotalAgg.map((x) => [`${x._id.lp}|${String(x._id.code || '').trim().toUpperCase()}`, x.totalPaid]));
  const periodBy = new Map(periodAgg.map((x) => [`${x._id.lp}|${String(x._id.code || '').trim().toUpperCase()}`, x.periodPaid]));
  const periodNpaBy = new Map(periodAgg.map((x) => [`${x._id.lp}|${String(x._id.code || '').trim().toUpperCase()}`, x.periodNpaPaid || 0]));
  const closedLoans = new Map();
  const closed = new Map();
  settlements.forEach((s) => {
    const mc = String(s.memberCode || '').trim().toUpperCase();
    const info = { settledOn: s.settledOn ? new Date(s.settledOn) : null, kind: s.kind || 'loan' };
    if (mc) closed.set(`${s.loanPayment}|${mc}`, info);
    else closedLoans.set(String(s.loanPayment), info);
  });

  return { byItem, beforeByItem, totalBy, beforeTotalBy, periodBy, periodNpaBy, closed, closedLoans };
}

/** Allocates raw receipts across schedule installments (itemized first, unallocated FIFO). */
function allocatePerInstallment(schedule, extra, itemMap, rawTotalPaid) {
  let itemizedTotal = 0;
  const perInst = schedule.map((s) => {
    const instPaise = (s.installmentPaise || 0) + extra;
    const paid = Math.min(itemMap.get(s.no) || 0, instPaise);
    itemizedTotal += paid;
    return paid;
  });
  let extraPool = Math.max(0, rawTotalPaid - itemizedTotal);
  let totalAllocated = 0;
  for (let idx = 0; idx < schedule.length; idx += 1) {
    const instPaise = (schedule[idx].installmentPaise || 0) + extra;
    if (extraPool > 0 && perInst[idx] < instPaise) {
      const add = Math.min(extraPool, instPaise - perInst[idx]);
      perInst[idx] += add;
      extraPool -= add;
    }
    totalAllocated += perInst[idx];
  }
  return { perInst, totalAllocated };
}

function countExpectedPeriods(loan, from, to) {
  const mode = String(loan.mode || 'daily').toLowerCase();
  const startT = from.getTime();
  const endT = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  if (endT < startT) return 0;

  if (mode === 'daily') {
    let days = 0;
    for (let t = startT; t <= endT; t += 86400000) {
      if (new Date(t).getUTCDay() !== 0) days += 1;
    }
    return days;
  }

  const firstDue = loan.schedule?.[0]?.dueDate ? new Date(loan.schedule[0].dueDate) : null;
  if (!firstDue) return startT === endT && new Date(startT).getUTCDay() !== 0 ? 1 : 0;

  if (mode === 'weekly' || mode === 'biweekly') {
    const targetDow = (loan.collectionDay >= 1 && loan.collectionDay <= 7)
      ? (Number(loan.collectionDay) % 7)
      : firstDue.getUTCDay();
    let hits = 0;
    for (let t = startT; t <= endT; t += 86400000) {
      if (new Date(t).getUTCDay() === targetDow) hits += 1;
    }
    return mode === 'biweekly' ? Math.ceil(hits / 2) : hits;
  }

  if (mode === 'monthly') {
    const dom = firstDue.getUTCDate();
    let hits = 0;
    for (let t = startT; t <= endT; t += 86400000) {
      if (new Date(t).getUTCDate() === dom) hits += 1;
    }
    return hits;
  }

  return startT === endT && new Date(startT).getUTCDay() !== 0 ? 1 : 0;
}

/**
 * Computes schedule & payment metrics for one borrower line up to `toEnd` and within `[from, toEnd]`.
 */
function computeLineMetrics(loan, line, { byItem, beforeByItem, totalBy, beforeTotalBy, periodBy, periodNpaBy, closed, closedLoans }, from, toEnd) {
  const codeKey = String(line.code || '').trim().toUpperCase();
  const key = `${loan._id}|${codeKey}`;
  const itemPaidMap = byItem.get(key) || new Map();
  const beforeItemMap = beforeByItem.get(key) || new Map();
  const extra = line.extraEmiPaise || 0;
  const fromT = from.getTime();
  const toEndT = toEnd.getTime();
  const toStartT = toEndT + 1 - DAY_MS;
  const schedule = Array.isArray(loan.schedule) ? loan.schedule : [];

  const settlement = closed.get(key) || closedLoans.get(String(loan._id)) || null;
  const settledAtEnd = Boolean(settlement && (!settlement.settledOn || settlement.settledOn.getTime() <= toEndT));
  const settledBeforeFrom = Boolean(settlement && (!settlement.settledOn || settlement.settledOn.getTime() < fromT));

  const rawTotalPaid = totalBy.get(key) || 0;
  const rawBeforePaid = beforeTotalBy.get(key) || 0;
  const periodPaidPaise = periodBy.get(key) || 0;
  const periodNpaPaidPaise = periodNpaBy?.get(key) || 0;

  if (settledBeforeFrom && periodPaidPaise <= 0) {
    return {
      skip: true,
      isNpa: false,
      settledAtEnd: true,
      scheduledTotalPaise: 0,
      scheduledUpToEndPaise: 0,
      paidTotalPaise: 0,
      outstandingPaise: 0,
      dueUpToEndPaise: 0,
      collectiblePaise: 0,
      todayDuePaise: 0,
      advancePaise: 0,
      paidInstCount: 0,
      dueInstCount: 0,
      payNo: loan.installments || schedule.length,
      emiPaise: (schedule[0]?.installmentPaise || 0) + extra,
      periodDemandPaise: 0,
      periodPaidPaise: 0,
      periodNpaPaidPaise: 0,
      periodDueLeftPaise: 0,
    };
  }

  const endAlloc = allocatePerInstallment(schedule, extra, itemPaidMap, rawTotalPaid);
  const beforeAlloc = allocatePerInstallment(schedule, extra, beforeItemMap, rawBeforePaid);

  let scheduledTotalPaise = 0;
  let scheduledUpToEndPaise = 0;
  let dueUpToEndPaise = 0;
  let paidInstCount = 0;
  let dueInstCount = 0;
  let overdueDays = 0;
  let periodDemandPaise = 0;
  let periodDueLeftPaise = 0;

  for (let idx = 0; idx < schedule.length; idx += 1) {
    const s = schedule[idx];
    const instPaise = (s.installmentPaise || 0) + extra;
    scheduledTotalPaise += instPaise;
    const paidOnInst = endAlloc.perInst[idx];
    const paidBeforeInst = beforeAlloc.perInst[idx];

    if (instPaise > 0 && paidOnInst >= instPaise) paidInstCount += 1;

    const dueT = new Date(s.dueDate).getTime();
    if (dueT <= toEndT) {
      scheduledUpToEndPaise += instPaise;
      const rem = Math.max(0, instPaise - paidOnInst);
      if (rem > 0) {
        dueUpToEndPaise += rem;
        dueInstCount += 1;
        if (dueT < toStartT) {
          const diff = Math.floor((toStartT - dueT) / DAY_MS);
          if (diff > overdueDays) overdueDays = diff;
        }
      }
    }
    if (dueT >= fromT && dueT <= toEndT) {
      periodDemandPaise += Math.max(0, instPaise - paidBeforeInst);
      periodDueLeftPaise += Math.max(0, instPaise - paidOnInst);
    }
  }

  const paidTotalPaise = Math.max(endAlloc.totalAllocated, Math.min(rawTotalPaid, scheduledTotalPaise));
  let outstandingPaise = Math.max(0, scheduledTotalPaise - paidTotalPaise);
  let advancePaise = Math.max(0, paidTotalPaise - scheduledUpToEndPaise);
  const emiPaise = (schedule[0]?.installmentPaise || 0) + extra;

  const endDayStr = iso(loan.emiEndDate);
  const pastTermBeforePeriod = Boolean(endDayStr && new Date(`${endDayStr}T00:00:00.000Z`).getTime() < fromT);

  // Period target (`Total Collection`): scheduled installments in `[from, toEnd]` (excluding already advance-paid before `from`),
  // or for past-term NPA loans with remaining balance, the periodic EMI for working days/meetings in `[from, toEnd]` (never total outstanding).
  let collectiblePaise = periodDemandPaise;
  if (collectiblePaise <= 0 && pastTermBeforePeriod && (outstandingPaise > 0 || periodPaidPaise > 0)) {
    const periods = countExpectedPeriods(loan, from, toEnd);
    const outstandingBeforePeriod = settledAtEnd ? periodPaidPaise : outstandingPaise + periodPaidPaise;
    collectiblePaise = Math.min(emiPaise * periods, outstandingBeforePeriod);
  }

  if (settledAtEnd) {
    dueUpToEndPaise = 0;
    dueInstCount = 0;
    outstandingPaise = 0;
    advancePaise = 0;
    periodDueLeftPaise = 0;
    if (settlement?.kind !== 'auto' && periodPaidPaise > collectiblePaise) {
      collectiblePaise = periodPaidPaise;
    }
  }

  const todayDuePaise = settledAtEnd ? 0 : Math.max(0, collectiblePaise - periodPaidPaise);

  // Match Web NPA Report definition (`reportController.js`): tagged NPA, term ended before period with unpaid balance (or NPA payment), or 90+ days overdue
  const isNpa = Boolean(
    loan.npa ||
    loan.isNpa ||
    loan.status === 'npa' ||
    line?.isNpa ||
    (pastTermBeforePeriod && (outstandingPaise > 0 || (periodPaidPaise > 0 && periodNpaPaidPaise >= periodPaidPaise))) ||
    (outstandingPaise > 0 && overdueDays >= 90)
  );

  return {
    skip: false,
    isNpa,
    settledAtEnd,
    scheduledTotalPaise,
    scheduledUpToEndPaise,
    paidTotalPaise,
    outstandingPaise,
    dueUpToEndPaise,
    collectiblePaise,
    todayDuePaise,
    advancePaise,
    paidInstCount,
    dueInstCount,
    payNo: loan.installments || schedule.length,
    emiPaise,
    periodDemandPaise,
    periodPaidPaise,
    periodNpaPaidPaise,
    periodDueLeftPaise,
  };
}

function shouldIncludeBorrower(m, includeNpa = false) {
  if (!m || m.skip) return false;
  if (!includeNpa && m.isNpa) return false;
  if (m.scheduledUpToEndPaise <= 0 && m.periodPaidPaise <= 0) return false;
  if (m.outstandingPaise <= 0 && m.periodPaidPaise <= 0 && m.collectiblePaise <= 0) return false;
  return true;
}

/**
 * Center Wise Branch Collection & CDS Report (Summary view).
 */
async function buildCdsSummary(req) {
  const { from, to, toEnd } = parsePeriod(req);
  const scope = branchScope(req);
  const includeNpa = req.query.includeNpa === '1' || req.query.includeNpa === 'true';
  let excludedNpaCount = 0;
  let excludedNpaDuePaise = 0;
  let excludedNpaReceivePaise = 0;

  const [branches, groupDocs, staffMap, loanIds, pendingAppStats] = await Promise.all([
    Branch.find({}).select('code name').lean(),
    Group.find({ isDeleted: { $ne: true }, isActive: { $ne: false }, ...scope })
      .select('code name branch employeeCode members')
      .lean(),
    resolveStaffNames(),
    LoanPayment.find({ status: 'paid', 'group.code': { $nin: ['', null] }, ...scope })
      .select('_id')
      .limit(50000)
      .lean()
      .then((rows) => rows.map((x) => x._id)),
    AppEmiCollection.aggregate([
      { $match: { status: 'pending', group: { $nin: ['', null] }, ...scope, collectedOn: { $gte: from, $lte: toEnd } } },
      { $group: { _id: null, count: { $sum: 1 }, amountPaise: { $sum: '$amountPaise' } } },
    ]).catch(() => []),
  ]);

  const branchMap = new Map(branches.map((b) => [String(b._id), b]));
  const groupsMap = new Map();

  const ensureGroup = (gCodeRaw, gNameRaw, branchId, fallbackEmpCode = '') => {
    const gCode = String(gCodeRaw || '').trim().toUpperCase();
    if (!gCode) return null;
    const gKey = branchId ? `${String(branchId)}|${gCode}` : gCode;
    if (!groupsMap.has(gKey)) {
      const b = branchMap.get(String(branchId || ''));
      const empCode = String(fallbackEmpCode || '').trim().toUpperCase();
      const staffName = (empCode && staffMap.get(empCode)) || empCode || '—';
      groupsMap.set(gKey, {
        groupCode: gCode,
        centerName: gNameRaw || gCode,
        branchId: String(branchId || ''),
        branchCode: b?.code || '',
        branchName: b?.name || '',
        staffCode: empCode,
        staffName,
        registeredMembers: 0,
        activeMemberCodes: new Set(),
        dueMemberCodes: new Set(),
        totalCollectionPaise: 0,
        todayReceivePaise: 0,
        todayDuePaise: 0,
      });
    }
    return groupsMap.get(gKey);
  };

  groupDocs.forEach((g) => {
    const entry = ensureGroup(g.code, g.name, g.branch, g.employeeCode);
    if (entry) {
      entry.registeredMembers = Array.isArray(g.members) ? g.members.length : 0;
    }
  });

  const parts = [];
  for (let i = 0; i < loanIds.length; i += 250) {
    parts.push(loanIds.slice(i, i + 250));
  }

  for (let i = 0; i < parts.length; i += 3) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.all(
      parts.slice(i, i + 3).map(async (part) => {
        const [loans, payInfo] = await Promise.all([
          LoanPayment.find({ _id: { $in: part } })
            .select('branch group employeeCode createdByCode installments mode emiEndDate npa lines schedule')
            .lean(),
          loadPaymentsForBatch(part, from, toEnd),
        ]);

        for (const loan of loans) {
          const gCode = String(loan.group?.code || '').trim().toUpperCase();
          if (!gCode) continue;
          const entry = ensureGroup(gCode, loan.group?.name, loan.branch, loan.employeeCode || loan.createdByCode);
          if (!entry) continue;

          if ((!entry.staffName || entry.staffName === '—') && (loan.employeeCode || loan.createdByCode)) {
            const c = String(loan.employeeCode || loan.createdByCode).trim().toUpperCase();
            entry.staffCode = c;
            entry.staffName = staffMap.get(c) || c || '—';
          }

          for (const line of loan.lines || []) {
            const codeKey = String(line.code || '').trim().toUpperCase() || String(line.member || '');
            const m = computeLineMetrics(loan, line, payInfo, from, toEnd);
            if (!includeNpa && m.isNpa && shouldIncludeBorrower(m, true)) {
              excludedNpaCount += 1;
              excludedNpaDuePaise += m.dueUpToEndPaise;
              excludedNpaReceivePaise += m.periodPaidPaise;
            }
            if (!shouldIncludeBorrower(m, includeNpa)) continue;

            if (codeKey) entry.activeMemberCodes.add(codeKey);
            entry.totalCollectionPaise += m.collectiblePaise;
            entry.todayReceivePaise += m.periodPaidPaise;
            entry.todayDuePaise += m.todayDuePaise;

            if (m.todayDuePaise > 0 && codeKey) {
              entry.dueMemberCodes.add(codeKey);
            }
          }
        }
      })
    );
  }

  const rows = [...groupsMap.values()]
    .filter((g) => g.activeMemberCodes.size > 0 || g.todayReceivePaise > 0 || g.totalCollectionPaise > 0 || g.todayDuePaise > 0)
    .sort((a, b) => a.groupCode.localeCompare(b.groupCode) || a.branchCode.localeCompare(b.branchCode))
    .map((g, idx) => {
      const totalCollection = rupees(g.totalCollectionPaise);
      const todayReceive = rupees(g.todayReceivePaise);
      const todayDue = rupees(g.todayDuePaise);
      return {
        srNo: idx + 1,
        groupCode: g.groupCode,
        centerName: g.centerName,
        branchId: g.branchId,
        branchCode: g.branchCode,
        branchName: g.branchName,
        staffCode: g.staffCode,
        staffName: g.staffName,
        totalMember: g.activeMemberCodes.size,
        registeredMembers: g.registeredMembers,
        totalCollection,
        todayReceiveAmt: todayReceive,
        todayDue,
        dueMember: g.dueMemberCodes.size,
      };
    });

  const totalCollectionSum = round2(rows.reduce((s, r) => s + r.totalCollection, 0));
  const todayReceiveSum = round2(rows.reduce((s, r) => s + r.todayReceiveAmt, 0));
  const todayDueSum = round2(rows.reduce((s, r) => s + r.todayDue, 0));
  const pendingStat = pendingAppStats[0] || { count: 0, amountPaise: 0 };

  return {
    from: iso(from),
    to: iso(to),
    includeNpa,
    excludedNpaCount,
    excludedNpaDue: rupees(excludedNpaDuePaise),
    excludedNpaReceive: rupees(excludedNpaReceivePaise),
    pendingAppCount: pendingStat.count || 0,
    pendingAppAmount: rupees(pendingStat.amountPaise || 0),
    rows,
    summary: {
      groups: rows.length,
      totalMember: rows.reduce((s, r) => s + r.totalMember, 0),
      totalCollection: totalCollectionSum,
      todayReceiveAmt: todayReceiveSum,
      todayDue: todayDueSum,
      dueMember: rows.reduce((s, r) => s + r.dueMember, 0),
    },
  };
}

/**
 * Member Collection Detail for a single group/center (`VIEW` button in Summary).
 */
async function buildCdsGroupDetail(req) {
  const groupCode = asString(req.query.groupCode).trim().toUpperCase();
  if (!groupCode) throw new HttpError(422, 'Group code is required');

  const { from, to, toEnd } = parsePeriod(req);
  const scope = branchScope(req);
  const includeNpa = req.query.includeNpa === '1' || req.query.includeNpa === 'true';

  const groupRx = new RegExp(`^\\s*${escapeRegex(groupCode)}\\s*$`, 'i');
  const [groupDoc, staffMap, loans] = await Promise.all([
    Group.findOne({ code: groupCode, isDeleted: { $ne: true }, ...scope })
      .select('code name branch employeeCode members')
      .populate('branch', 'code name')
      .lean(),
    resolveStaffNames(),
    LoanPayment.find({ status: 'paid', 'group.code': groupRx, ...scope })
      .select('loanId formId branch group paidOn installments mode emiEndDate npa schemeName employeeCode createdByCode lines schedule')
      .sort({ paidOn: 1, _id: 1 })
      .lean(),
  ]);

  if (!groupDoc && !loans.length) {
    throw new HttpError(404, `Group ${groupCode} not found`);
  }

  const part = loans.map((l) => l._id);
  const memberCodes = [...new Set(loans.flatMap((l) => (l.lines || []).map((ln) => String(ln.code || '').trim().toUpperCase())).filter(Boolean))];

  const [payInfo, membersList] = await Promise.all([
    part.length
      ? loadPaymentsForBatch(part, from, toEnd)
      : Promise.resolve({
        byItem: new Map(),
        beforeByItem: new Map(),
        totalBy: new Map(),
        beforeTotalBy: new Map(),
        periodBy: new Map(),
        periodNpaBy: new Map(),
        closed: new Map(),
        closedLoans: new Map(),
      }),
    memberCodes.length ? Member.find({ code: { $in: memberCodes } }).select('code mobile husbandName guarantor.name').lean() : Promise.resolve([]),
  ]);

  const memberMeta = new Map(
    membersList.map((m) => [
      String(m.code || '').trim().toUpperCase(),
      {
        mobile: showMobile(req.user, m.mobile) || '',
        husbandName: m.husbandName || m.guarantor?.name || '',
      },
    ])
  );

  const rows = [];
  let excludedNpaCount = 0;
  let excludedNpaDuePaise = 0;
  for (const loan of loans) {
    for (const line of loan.lines || []) {
      const codeKey = String(line.code || '').trim().toUpperCase();
      const m = computeLineMetrics(loan, line, payInfo, from, toEnd);
      if (!includeNpa && m.isNpa && shouldIncludeBorrower(m, true)) {
        excludedNpaCount += 1;
        excludedNpaDuePaise += m.dueUpToEndPaise;
      }
      if (!shouldIncludeBorrower(m, includeNpa)) continue;

      const info = memberMeta.get(codeKey) || {};
      rows.push({
        srNo: rows.length + 1,
        memberCode: line.code || codeKey,
        memberName: line.name || '—',
        husbandName: info.husbandName || '—',
        mobileNumber: info.mobile || '—',
        loanScheme: loan.schemeName || '—',
        loanAmount: rupees(line.amountPaise),
        disbursementDate: iso(loan.paidOn),
        loanId: loan.loanId || loan.formId || '—',
        dueAmount: rupees(m.dueUpToEndPaise),
        emiPaid: rupees(m.paidTotalPaise),
        emiDue: rupees(m.dueUpToEndPaise),
        advance: rupees(m.advancePaise),
        payNo: m.payNo,
        paidPayNo: m.paidInstCount,
        dueNo: m.dueInstCount,
        emi: rupees(m.emiPaise),
        outstanding: rupees(m.outstandingPaise),
        collectible: rupees(m.collectiblePaise),
        todayDue: rupees(m.todayDuePaise),
        periodDemand: rupees(m.periodDemandPaise),
        periodPaid: rupees(m.periodPaidPaise),
        settledInPeriod: m.settledAtEnd,
      });
    }
  }

  // Sort by memberCode then loanId for clean predictable order
  rows.sort((a, b) => String(a.memberCode).localeCompare(String(b.memberCode)) || String(a.loanId).localeCompare(String(b.loanId)));
  rows.forEach((r, idx) => { r.srNo = idx + 1; });

  const empCode = String(groupDoc?.employeeCode || loans[0]?.employeeCode || loans[0]?.createdByCode || '').trim().toUpperCase();
  const collectorName = (empCode && staffMap.get(empCode)) || empCode || '—';
  const groupName = groupDoc?.name || loans[0]?.group?.name || groupCode;
  const npaAmountMember = round2(rows.reduce((s, r) => s + r.dueAmount, 0));
  const totalOutstanding = round2(rows.reduce((s, r) => s + r.outstanding, 0));
  const uniqueMembers = new Set(rows.map((r) => String(r.memberCode || '').trim().toUpperCase()).filter(Boolean));
  const dueMemberCodes = new Set(rows.filter((r) => r.todayDue > 0).map((r) => String(r.memberCode || '').trim().toUpperCase()).filter(Boolean));

  return {
    from: iso(from),
    to: iso(to),
    includeNpa,
    excludedNpaCount,
    excludedNpaDue: rupees(excludedNpaDuePaise),
    group: {
      groupCode,
      groupName,
      branchCode: groupDoc?.branch?.code || '',
      branchName: groupDoc?.branch?.name || '',
      collectorName,
      collectorCode: empCode,
      npaAmountMember,
      cdsDate: iso(to),
      fromDate: iso(from),
      toDate: iso(to),
      day: DAY_NAMES[to.getUTCDay()] || '',
      loanClaim: rows.length,
      totalMember: uniqueMembers.size,
      registeredMembers: groupDoc?.members?.length || 0,
      dueMember: dueMemberCodes.size,
      totalOutstanding,
    },
    rows,
    totals: {
      loanAmount: round2(rows.reduce((s, r) => s + r.loanAmount, 0)),
      dueAmount: round2(rows.reduce((s, r) => s + r.dueAmount, 0)),
      emiPaid: round2(rows.reduce((s, r) => s + r.emiPaid, 0)),
      emiDue: round2(rows.reduce((s, r) => s + r.emiDue, 0)),
      advance: round2(rows.reduce((s, r) => s + r.advance, 0)),
      emi: round2(rows.reduce((s, r) => s + r.emi, 0)),
      outstanding: totalOutstanding,
      totalCollection: round2(rows.reduce((s, r) => s + (r.collectible || 0), 0)),
      todayReceiveAmt: round2(rows.reduce((s, r) => s + (r.periodPaid || 0), 0)),
      todayDue: round2(rows.reduce((s, r) => s + (r.todayDue || 0), 0)),
      dueMember: dueMemberCodes.size,
    },
  };
}

export async function cdsSummaryReport(req, res) {
  const q = { ...req.query };
  delete q.poll;
  const r = await slowRun(`cds-summary|${req.user._id}|${JSON.stringify(q)}`, () => buildCdsSummary(req), { poll: req.query.poll === '1' });
  if (!r.done) return res.status(202).json({ pending: true });
  res.json(r.data);
}

export async function cdsGroupDetailReport(req, res) {
  const q = { ...req.query };
  delete q.poll;
  const r = await slowRun(`cds-group|${req.user._id}|${JSON.stringify(q)}`, () => buildCdsGroupDetail(req), { poll: req.query.poll === '1' });
  if (!r.done) return res.status(202).json({ pending: true });
  res.json(r.data);
}
