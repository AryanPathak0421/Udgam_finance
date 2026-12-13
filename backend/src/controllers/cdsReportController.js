import mongoose from 'mongoose';
import { LoanPayment } from '../models/LoanPayment.js';
import { LoanSettlement } from '../models/LoanSettlement.js';
import { EmiPayment } from '../models/EmiPayment.js';
import { Member } from '../models/Member.js';
import { Branch } from '../models/Branch.js';
import { User } from '../models/User.js';
import { Employee } from '../models/Hr.js';
import { Group } from '../models/Group.js';
import { asString, parseDateOnly, HttpError, startOfToday } from '../utils/http.js';
import { branchFilter, showMobile } from './groupController.js';
import { slowRun } from '../services/slowRun.js';

const DAY_NAMES = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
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
 * Loads paid installment items & period receipts up to `toEnd` for a batch of loanPayment IDs.
 */
async function loadPaymentsForBatch(part, from, toEnd) {
  const [itemAgg, totalAgg, periodAgg, settlements] = await Promise.all([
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
      { $match: { loanPayment: { $in: part }, status: 'paid', paidOn: { $gte: from, $lte: toEnd } } },
      { $group: { _id: { lp: '$loanPayment', code: '$memberCode' }, periodPaid: { $sum: '$amountPaise' } } },
    ]),
    LoanSettlement.find({ loanPayment: { $in: part }, status: 'active' }).select('loanPayment memberCode').lean(),
  ]);

  const byItem = new Map();
  itemAgg.forEach((x) => {
    const k = `${x._id.lp}|${String(x._id.code || '').trim().toUpperCase()}`;
    if (!byItem.has(k)) byItem.set(k, new Map());
    byItem.get(k).set(x._id.no, x.paid);
  });

  const totalBy = new Map(totalAgg.map((x) => [`${x._id.lp}|${String(x._id.code || '').trim().toUpperCase()}`, x.totalPaid]));
  const periodBy = new Map(periodAgg.map((x) => [`${x._id.lp}|${String(x._id.code || '').trim().toUpperCase()}`, x.periodPaid]));
  const closedLoans = new Set();
  const closed = new Set();
  settlements.forEach((s) => {
    const mc = String(s.memberCode || '').trim().toUpperCase();
    if (mc) closed.add(`${s.loanPayment}|${mc}`);
    else closedLoans.add(String(s.loanPayment));
  });

  return { byItem, totalBy, periodBy, closed, closedLoans };
}

/**
 * Computes schedule & payment metrics for one borrower line up to `toEnd` and within `[from, toEnd]`.
 */
function computeLineMetrics(loan, line, { byItem, totalBy, periodBy }, from, toEnd) {
  const codeKey = String(line.code || '').trim().toUpperCase();
  const key = `${loan._id}|${codeKey}`;
  const itemPaidMap = byItem.get(key) || new Map();
  const extra = line.extraEmiPaise || 0;
  const fromT = from.getTime();
  const toEndT = toEnd.getTime();
  const schedule = Array.isArray(loan.schedule) ? loan.schedule : [];

  let scheduledTotalPaise = 0;
  let scheduledUpToEndPaise = 0;
  let dueUpToEndPaise = 0;
  let paidInstCount = 0;
  let dueInstCount = 0;
  let periodDemandPaise = 0;
  let periodDueLeftPaise = 0;

  // First pass: map itemized payments; if totalPaid exceeds itemized sum (legacy/unallocated receipts), allocate sequentially
  const rawTotalPaid = totalBy.get(key) || 0;
  let itemizedTotal = 0;
  const paidPerInst = schedule.map((s) => {
    const instPaise = (s.installmentPaise || 0) + extra;
    scheduledTotalPaise += instPaise;
    const paid = Math.min(itemPaidMap.get(s.no) || 0, instPaise);
    itemizedTotal += paid;
    return paid;
  });

  let extraPool = Math.max(0, rawTotalPaid - itemizedTotal);
  let paidTotalPaise = 0;

  for (let idx = 0; idx < schedule.length; idx += 1) {
    const s = schedule[idx];
    const instPaise = (s.installmentPaise || 0) + extra;
    let paidOnInst = paidPerInst[idx];
    if (extraPool > 0 && paidOnInst < instPaise) {
      const add = Math.min(extraPool, instPaise - paidOnInst);
      paidOnInst += add;
      extraPool -= add;
    }

    paidTotalPaise += paidOnInst;
    const full = instPaise > 0 && paidOnInst >= instPaise;
    if (full) paidInstCount += 1;

    const dueT = new Date(s.dueDate).getTime();
    if (dueT <= toEndT) {
      scheduledUpToEndPaise += instPaise;
      const rem = Math.max(0, instPaise - paidOnInst);
      if (rem > 0) {
        dueUpToEndPaise += rem;
        dueInstCount += 1;
      }
    }
    if (dueT >= fromT && dueT <= toEndT) {
      periodDemandPaise += instPaise;
      periodDueLeftPaise += Math.max(0, instPaise - paidOnInst);
    }
  }

  paidTotalPaise = Math.max(paidTotalPaise, Math.min(rawTotalPaid, scheduledTotalPaise));
  const outstandingPaise = Math.max(0, scheduledTotalPaise - paidTotalPaise);
  const advancePaise = Math.max(0, paidTotalPaise - scheduledUpToEndPaise);
  const periodPaidPaise = periodBy.get(key) || 0;
  const emiPaise = (schedule[0]?.installmentPaise || 0) + extra;

  return {
    scheduledTotalPaise,
    paidTotalPaise,
    outstandingPaise,
    dueUpToEndPaise,
    advancePaise,
    paidInstCount,
    dueInstCount,
    payNo: loan.installments || schedule.length,
    emiPaise,
    periodDemandPaise,
    periodPaidPaise,
    periodDueLeftPaise,
  };
}

/**
 * Center Wise Branch Collection & CDS Report (Summary view).
 */
async function buildCdsSummary(req) {
  const { from, to, toEnd } = parsePeriod(req);
  const scope = branchScope(req);

  const [branches, groupDocs, staffMap, loanIds] = await Promise.all([
    Branch.find({}).select('code name').lean(),
    Group.find({ isDeleted: { $ne: true }, isActive: { $ne: false }, ...scope })
      .select('code name branch employeeCode members')
      .lean(),
    resolveStaffNames(),
    LoanPayment.find({ status: 'paid', 'group.code': { $nin: ['', null] }, ...scope })
      .select('_id')
      .limit(20000)
      .lean()
      .then((rows) => rows.map((x) => x._id)),
  ]);

  const branchMap = new Map(branches.map((b) => [String(b._id), b]));
  const groupsMap = new Map();

  const ensureGroup = (gCodeRaw, gNameRaw, branchId, fallbackEmpCode = '') => {
    const gCode = String(gCodeRaw || '').trim().toUpperCase();
    if (!gCode) return null;
    if (!groupsMap.has(gCode)) {
      const b = branchMap.get(String(branchId || ''));
      const empCode = String(fallbackEmpCode || '').trim().toUpperCase();
      const staffName = (empCode && staffMap.get(empCode)) || empCode || '—';
      groupsMap.set(gCode, {
        groupCode: gCode,
        centerName: gNameRaw || gCode,
        branchId: String(branchId || ''),
        branchCode: b?.code || '',
        branchName: b?.name || '',
        staffCode: empCode,
        staffName,
        registeredMembers: 0,
        activeLoans: 0,
        totalCollectionPaise: 0,
        todayReceivePaise: 0,
        dueMembers: 0,
      });
    }
    return groupsMap.get(gCode);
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
            .select('branch group employeeCode createdByCode installments lines schedule')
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
            const codeKey = String(line.code || '').trim().toUpperCase();
            if (payInfo.closedLoans.has(String(loan._id)) || payInfo.closed.has(`${loan._id}|${codeKey}`)) continue;

            const m = computeLineMetrics(loan, line, payInfo, from, toEnd);
            if (m.outstandingPaise <= 0 && m.periodPaidPaise <= 0 && m.periodDemandPaise <= 0) continue;

            entry.activeLoans += 1;
            entry.totalCollectionPaise += m.periodDemandPaise;
            entry.todayReceivePaise += m.periodPaidPaise;

            if (m.periodDemandPaise > 0 && m.periodDueLeftPaise > 0 && m.periodPaidPaise < m.periodDemandPaise) {
              entry.dueMembers += 1;
            }
          }
        }
      })
    );
  }

  const rows = [...groupsMap.values()]
    .filter((g) => g.activeLoans > 0 || g.todayReceivePaise > 0)
    .sort((a, b) => a.groupCode.localeCompare(b.groupCode))
    .map((g, idx) => {
      const totalCollection = rupees(g.totalCollectionPaise);
      const todayReceive = rupees(g.todayReceivePaise);
      const todayDue = round2(Math.max(0, totalCollection - todayReceive));
      return {
        srNo: idx + 1,
        groupCode: g.groupCode,
        centerName: g.centerName,
        branchId: g.branchId,
        branchCode: g.branchCode,
        branchName: g.branchName,
        staffCode: g.staffCode,
        staffName: g.staffName,
        totalMember: g.activeLoans,
        registeredMembers: g.registeredMembers,
        totalCollection,
        todayReceiveAmt: todayReceive,
        todayDue,
        dueMember: g.dueMembers,
      };
    });

  const totalCollectionSum = round2(rows.reduce((s, r) => s + r.totalCollection, 0));
  const todayReceiveSum = round2(rows.reduce((s, r) => s + r.todayReceiveAmt, 0));
  const todayDueSum = round2(rows.reduce((s, r) => s + r.todayDue, 0));

  return {
    from: iso(from),
    to: iso(to),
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

  const groupRx = new RegExp(`^\\s*${escapeRegex(groupCode)}\\s*$`, 'i');
  const [groupDoc, staffMap, loans] = await Promise.all([
    Group.findOne({ code: groupCode, isDeleted: { $ne: true }, ...scope })
      .select('code name branch employeeCode members')
      .populate('branch', 'code name')
      .lean(),
    resolveStaffNames(),
    LoanPayment.find({ status: 'paid', 'group.code': groupRx, ...scope })
      .select('loanId formId branch group paidOn installments schemeName employeeCode createdByCode lines schedule')
      .sort({ paidOn: 1, _id: 1 })
      .lean(),
  ]);

  if (!groupDoc && !loans.length) {
    throw new HttpError(404, `Group ${groupCode} not found`);
  }

  const part = loans.map((l) => l._id);
  const memberCodes = [...new Set(loans.flatMap((l) => (l.lines || []).map((ln) => String(ln.code || '').trim().toUpperCase())).filter(Boolean))];

  const [payInfo, membersList] = await Promise.all([
    part.length ? loadPaymentsForBatch(part, from, toEnd) : Promise.resolve({ byItem: new Map(), totalBy: new Map(), periodBy: new Map(), closed: new Set(), closedLoans: new Set() }),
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
  for (const loan of loans) {
    for (const line of loan.lines || []) {
      const codeKey = String(line.code || '').trim().toUpperCase();
      if (payInfo.closedLoans.has(String(loan._id)) || payInfo.closed.has(`${loan._id}|${codeKey}`)) continue;

      const m = computeLineMetrics(loan, line, payInfo, from, toEnd);
      if (m.outstandingPaise <= 0 && m.periodPaidPaise <= 0 && m.periodDemandPaise <= 0) continue;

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
        periodDemand: rupees(m.periodDemandPaise),
        periodPaid: rupees(m.periodPaidPaise),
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

  return {
    from: iso(from),
    to: iso(to),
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
      totalMember: Math.max(groupDoc?.members?.length || 0, rows.length),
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
