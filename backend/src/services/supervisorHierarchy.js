import mongoose from 'mongoose';
import { Employee, Designation } from '../models/Hr.js';
import { Branch } from '../models/Branch.js';
import { LoanPayment } from '../models/LoanPayment.js';
import { EmiPayment } from '../models/EmiPayment.js';
import { LoanSettlement } from '../models/LoanSettlement.js';
import { HierarchyHistory } from '../models/HrExtra.js';
import { startOfToday, todayDateString } from '../utils/http.js';

export const HIERARCHY_DESIGNATIONS = [
  { code: 'ZM', name: 'Zonal Manager (ZM)', level: 1 },
  { code: 'RM', name: 'Regional Manager (RM)', level: 2 },
  { code: 'AM', name: 'Area Manager (AM)', level: 3 },
  { code: 'SBM', name: 'Senior Branch Manager (SBM)', level: 4 },
  { code: 'BM', name: 'Branch Manager (BM)', level: 4 },
  { code: 'ABM', name: 'Assistant Branch Manager (ABM)', level: 4 },
  { code: 'SCM', name: 'Senior Center Manager (SCM)', level: 4 },
  { code: 'CM', name: 'Center Manager (CM)', level: 4 },
];

export function detectHierarchyLevel(desigName = '') {
  const s = String(desigName || '').toLowerCase();
  if (/\bzm\b|zonal\s*manager/i.test(s)) return 1;
  if (/\brm\b|regional\s*manager/i.test(s)) return 2;
  if (/\bam\b|area\s*manager/i.test(s)) return 3;
  if (/\b(sbm|bm|abm|scm|cm)\b|branch\s*manager|center\s*manager/i.test(s)) return 4;
  return 4;
}

export async function ensureHierarchyDesignations() {
  const existing = await Designation.find({ isDeleted: false }).lean();
  const byName = new Set(existing.map((d) => String(d.name || '').toLowerCase().trim()));
  for (const item of HIERARCHY_DESIGNATIONS) {
    if (!byName.has(item.name.toLowerCase())) {
      await Designation.create({ name: item.name, isActive: true }).catch(() => {});
    }
  }
}

export async function recordHierarchyChange(payload) {
  return HierarchyHistory.create(payload);
}

/**
 * Dynamically resolves the full recursive reporting subtree for a supervisor/manager:
 * ZM -> RMs -> AMs -> Assigned Branches -> Branch Employees (CM, SCM, ABM, BM, SBM) + direct reports.
 * Never leaks data outside the manager's assigned hierarchy.
 */
export async function resolveSupervisorHierarchy(empOrId) {
  const rootId = empOrId?._id || empOrId;
  if (!rootId || !mongoose.isValidObjectId(rootId)) {
    return {
      root: null,
      subordinateIds: [],
      subordinateCodes: [],
      subordinateManagers: [],
      branchIds: [],
      staff: [],
    };
  }

  const root = await Employee.findOne({ _id: rootId, isDeleted: false })
    .select('employeeCode name email mobile branch supervisedBranches supervisor designation isBlocked status')
    .populate('branch', 'code name city pincode')
    .populate('supervisedBranches', 'code name city pincode')
    .populate('designation', 'name')
    .lean();

  if (!root) {
    return {
      root: null,
      subordinateIds: [],
      subordinateCodes: [],
      subordinateManagers: [],
      branchIds: [],
      staff: [],
    };
  }

  const visited = new Set([String(root._id)]);
  const subordinateEmployees = [];
  const branchIdSet = new Set();

  // Root's own supervisedBranches (AM / RM / ZM)
  for (const b of (root.supervisedBranches || [])) {
    const id = String(b?._id || b || '');
    if (mongoose.isValidObjectId(id)) branchIdSet.add(id);
  }

  // BFS down supervisor links (up to 6 levels deep, cycle-safe)
  let frontier = [root._id];
  for (let depth = 0; depth < 6 && frontier.length > 0; depth += 1) {
    const children = await Employee.find({
      supervisor: { $in: frontier },
      isDeleted: false,
      status: 'active',
      isBlocked: { $ne: true },
    })
      .select('employeeCode name email mobile branch supervisedBranches supervisor designation averageRating photo joiningDate')
      .populate('branch', 'code name city pincode')
      .populate('supervisedBranches', 'code name city pincode')
      .populate('designation', 'name')
      .lean();

    const nextFrontier = [];
    for (const child of children) {
      const cid = String(child._id);
      if (visited.has(cid)) continue;
      visited.add(cid);
      subordinateEmployees.push(child);
      nextFrontier.push(child._id);

      for (const b of (child.supervisedBranches || [])) {
        const bid = String(b?._id || b || '');
        if (mongoose.isValidObjectId(bid)) branchIdSet.add(bid);
      }
      if (child.branch) {
        const bid = String(child.branch._id || child.branch);
        if (mongoose.isValidObjectId(bid)) branchIdSet.add(bid);
      }
    }
    frontier = nextFrontier;
  }

  // Fallback for branch-level supervisor who only has home branch and no supervisedBranches/subordinates
  if (branchIdSet.size === 0 && root.branch) {
    const homeId = String(root.branch._id || root.branch);
    if (mongoose.isValidObjectId(homeId)) branchIdSet.add(homeId);
  }

  const branchIds = [...branchIdSet].map((id) => new mongoose.Types.ObjectId(id));

  // Fetch all active, unblocked staff in the resolved hierarchy branches OR directly in subordinate tree
  const subIds = subordinateEmployees.map((s) => s._id);
  const staff = (branchIds.length > 0 || subIds.length > 0)
    ? await Employee.find({
        _id: { $ne: root._id },
        isDeleted: false,
        status: 'active',
        isBlocked: { $ne: true },
        $or: [
          ...(branchIds.length ? [{ branch: { $in: branchIds } }] : []),
          ...(subIds.length ? [{ _id: { $in: subIds } }] : []),
        ],
      })
        .select('employeeCode name email mobile branch supervisedBranches supervisor designation averageRating photo joiningDate')
        .populate('branch', 'code name city pincode')
        .populate('supervisedBranches', 'code name')
        .populate('designation', 'name')
        .sort({ name: 1 })
        .lean()
    : [];

  const subordinateManagers = subordinateEmployees.filter(
    (s) => detectHierarchyLevel(s.designation?.name) <= 3 || (s.supervisedBranches?.length || 0) > 0
  );

  const attachedStaff = [...subordinateEmployees].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  return {
    root,
    subordinateIds: staff.map((s) => s._id),
    subordinateCodes: staff.map((s) => s.employeeCode).filter(Boolean),
    subordinateManagers,
    branchIds,
    staff,
    attachedStaff,
  };
}

/**
 * Consolidated Hierarchy & Performance Report covering all 14 metrics:
 * Total Employees, Branches, Loans, Disbursement, Collection, Pending, Overdue,
 * NPA, Recovery, Daily & Monthly Collection, Branch Performance, Employee Performance.
 */
export async function getHierarchyConsolidatedReport({ emp = null, isSuperAdmin = false, from = null, to = null, branchId = null }) {
  let branchIds = [];
  let staffList = [];
  let subordinateManagers = [];

  if (isSuperAdmin && !emp) {
    const [allBranches, allStaff] = await Promise.all([
      Branch.find({ isActive: true }).select('code name city').lean(),
      Employee.find({ isDeleted: false, status: 'active', isBlocked: { $ne: true } })
        .select('employeeCode name branch designation supervisor supervisedBranches')
        .populate('branch', 'code name')
        .populate('designation', 'name')
        .lean(),
    ]);
    branchIds = allBranches.map((b) => b._id);
    staffList = allStaff;
    subordinateManagers = allStaff.filter((s) => detectHierarchyLevel(s.designation?.name) <= 3);
  } else {
    const resolved = await resolveSupervisorHierarchy(emp);
    branchIds = resolved.branchIds;
    staffList = resolved.staff;
    subordinateManagers = resolved.subordinateManagers;
  }

  if (branchId && mongoose.isValidObjectId(branchId)) {
    const targetStr = String(branchId);
    branchIds = branchIds.filter((id) => String(id) === targetStr);
  }

  const today = startOfToday();
  const todayEnd = new Date(today.getTime() + 24 * 3600 * 1000 - 1);
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const fromDate = from ? new Date(`${from}T00:00:00.000Z`) : monthStart;
  const toDate = to ? new Date(`${to}T23:59:59.999Z`) : todayEnd;

  const branches = branchIds.length
    ? await Branch.find({ _id: { $in: branchIds } }).select('code name city').lean()
    : [];

  const staffCodes = staffList.map((s) => s.employeeCode).filter(Boolean);
  const branchMatch = branchIds.length ? { branch: { $in: branchIds } } : { _id: null };

  const [loans, rangeCollections, dailyCollections, monthlyCollections, settlements] = await Promise.all([
    LoanPayment.find({ ...branchMatch, status: 'paid' })
      .select('loanId branch employeeCode totalAmountPaise amountPaise schedule emiEndDate isNpa isSettled lines paidOn')
      .lean(),
    EmiPayment.find({ ...branchMatch, status: 'paid', legacy: { $ne: true }, paidOn: { $gte: fromDate, $lte: toDate } })
      .select('branch employeeCode collectedByCode amountPaise npa paidOn loanPayment memberCode')
      .lean(),
    EmiPayment.find({ ...branchMatch, status: 'paid', legacy: { $ne: true }, paidOn: { $gte: today, $lte: todayEnd } })
      .select('branch employeeCode collectedByCode amountPaise npa')
      .lean(),
    EmiPayment.find({ ...branchMatch, status: 'paid', legacy: { $ne: true }, paidOn: { $gte: monthStart, $lte: todayEnd } })
      .select('branch employeeCode collectedByCode amountPaise npa')
      .lean(),
    LoanSettlement.find({ ...branchMatch, status: { $in: ['active', 'pending'] } })
      .select('branch loanPayment memberCode amountPaise waiverPaise outstandingPaise')
      .lean(),
  ]);

  const branchPerfMap = new Map();
  for (const b of branches) {
    branchPerfMap.set(String(b._id), {
      branchId: b._id,
      branchCode: b.code,
      branchName: b.name,
      employeesCount: 0,
      totalLoans: 0,
      totalDisbursement: 0,
      totalCollection: 0,
      dailyCollection: 0,
      monthlyCollection: 0,
      pendingCollection: 0,
      overdueCollection: 0,
      npaCount: 0,
      npaAmount: 0,
      recoveryAmount: 0,
    });
  }

  const empPerfMap = new Map();
  for (const s of staffList) {
    const bId = String(s.branch?._id || s.branch || '');
    if (branchPerfMap.has(bId)) branchPerfMap.get(bId).employeesCount += 1;
    empPerfMap.set(String(s.employeeCode || '').toUpperCase(), {
      employeeId: s._id,
      employeeCode: s.employeeCode,
      name: s.name,
      designation: s.designation?.name || 'Staff',
      level: detectHierarchyLevel(s.designation?.name),
      branchId: bId,
      branchName: s.branch?.name || '',
      branchCode: s.branch?.code || '',
      totalLoans: 0,
      totalDisbursement: 0,
      totalCollection: 0,
      dailyCollection: 0,
      monthlyCollection: 0,
      pendingCollection: 0,
      overdueCollection: 0,
      npaCount: 0,
      npaAmount: 0,
      recoveryAmount: 0,
    });
  }

  // Index all paid EMIs by loanPayment for outstanding/overdue math
  const allPaidByLoan = new Map();
  const allEmis = await EmiPayment.find({ ...branchMatch, status: 'paid' })
    .select('loanPayment amountPaise')
    .lean();
  for (const e of allEmis) {
    const k = String(e.loanPayment || '');
    allPaidByLoan.set(k, (allPaidByLoan.get(k) || 0) + (e.amountPaise || 0));
  }
  const settledLoanIds = new Set(settlements.map((s) => String(s.loanPayment || '')));

  let totalLoans = 0;
  let totalDisbursement = 0;
  let pendingCollection = 0;
  let overdueCollection = 0;
  let npaCount = 0;
  let npaAmount = 0;

  for (const l of loans) {
    const bId = String(l.branch || '');
    const sCode = String(l.employeeCode || '').toUpperCase();
    const disbAmt = Math.round((l.totalAmountPaise || l.amountPaise || 0) / 100);
    const lineCount = (l.lines?.length || 0) || 1;
    totalLoans += lineCount;
    totalDisbursement += disbAmt;

    const totalScheduledPaise = (l.schedule || []).reduce((acc, s) => acc + (s.installmentPaise || 0), 0) || (l.totalAmountPaise || l.amountPaise || 0);
    const dueTillTodayPaise = (l.schedule || [])
      .filter((s) => s.dueDate && new Date(s.dueDate) <= todayEnd)
      .reduce((acc, s) => acc + (s.installmentPaise || 0), 0);
    const paidPaise = allPaidByLoan.get(String(l._id)) || 0;
    const isSettled = l.isSettled || settledLoanIds.has(String(l._id));

    const outstanding = isSettled ? 0 : Math.max(0, Math.round((totalScheduledPaise - paidPaise) / 100));
    const overdue = isSettled ? 0 : Math.max(0, Math.round((dueTillTodayPaise - paidPaise) / 100));
    const daysPastEnd = l.emiEndDate ? Math.floor((today.getTime() - new Date(l.emiEndDate).getTime()) / (24 * 3600 * 1000)) : 0;
    const isNpa = !isSettled && outstanding > 0 && (l.isNpa || daysPastEnd >= 1);

    pendingCollection += outstanding;
    overdueCollection += overdue;
    if (isNpa) {
      npaCount += lineCount;
      npaAmount += outstanding;
    }

    const bp = branchPerfMap.get(bId);
    if (bp) {
      bp.totalLoans += lineCount;
      bp.totalDisbursement += disbAmt;
      bp.pendingCollection += outstanding;
      bp.overdueCollection += overdue;
      if (isNpa) {
        bp.npaCount += lineCount;
        bp.npaAmount += outstanding;
      }
    }

    const ep = empPerfMap.get(sCode);
    if (ep) {
      ep.totalLoans += lineCount;
      ep.totalDisbursement += disbAmt;
      ep.pendingCollection += outstanding;
      ep.overdueCollection += overdue;
      if (isNpa) {
        ep.npaCount += lineCount;
        ep.npaAmount += outstanding;
      }
    }
  }

  let totalCollection = 0;
  let recoveryAmount = 0;
  for (const c of rangeCollections) {
    const amt = Math.round((c.amountPaise || 0) / 100);
    const bId = String(c.branch || '');
    const sCode = String(c.employeeCode || c.collectedByCode || '').toUpperCase();
    totalCollection += amt;
    if (c.npa) recoveryAmount += amt;
    if (branchPerfMap.has(bId)) {
      branchPerfMap.get(bId).totalCollection += amt;
      if (c.npa) branchPerfMap.get(bId).recoveryAmount += amt;
    }
    if (empPerfMap.has(sCode)) {
      empPerfMap.get(sCode).totalCollection += amt;
      if (c.npa) empPerfMap.get(sCode).recoveryAmount += amt;
    }
  }

  let dailyCollection = 0;
  for (const c of dailyCollections) {
    const amt = Math.round((c.amountPaise || 0) / 100);
    dailyCollection += amt;
    const bId = String(c.branch || '');
    const sCode = String(c.employeeCode || c.collectedByCode || '').toUpperCase();
    if (branchPerfMap.has(bId)) branchPerfMap.get(bId).dailyCollection += amt;
    if (empPerfMap.has(sCode)) empPerfMap.get(sCode).dailyCollection += amt;
  }

  let monthlyCollection = 0;
  for (const c of monthlyCollections) {
    const amt = Math.round((c.amountPaise || 0) / 100);
    monthlyCollection += amt;
    const bId = String(c.branch || '');
    const sCode = String(c.employeeCode || c.collectedByCode || '').toUpperCase();
    if (branchPerfMap.has(bId)) branchPerfMap.get(bId).monthlyCollection += amt;
    if (empPerfMap.has(sCode)) empPerfMap.get(sCode).monthlyCollection += amt;
  }

  return {
    range: { from: fromDate.toISOString().slice(0, 10), to: toDate.toISOString().slice(0, 10) },
    summary: {
      totalEmployees: staffList.length,
      totalBranches: branches.length,
      totalSubordinateManagers: subordinateManagers.length,
      totalLoans,
      totalDisbursement,
      totalCollection,
      dailyCollection,
      monthlyCollection,
      pendingCollection,
      overdueCollection,
      npaCount,
      npaAmount,
      recoveryAmount,
    },
    branchPerformance: [...branchPerfMap.values()],
    employeePerformance: [...empPerfMap.values()],
    subordinateManagers: subordinateManagers.map((m) => ({
      id: m._id,
      code: m.employeeCode,
      name: m.name,
      designation: m.designation?.name || 'Manager',
      level: detectHierarchyLevel(m.designation?.name),
      branchesCount: m.supervisedBranches?.length || 0,
    })),
    staffCodesCount: staffCodes.length,
  };
}
