import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import {
  EmployeeMpin,
  CenterVisit,
  CgtVisit,
  FirstMeetingAttendance,
  ProductSaleOrder,
  DeathRequest,
} from '../employee/employeeAppModel.js';
import { Employee, Department, Designation, Attendance, Salary } from '../../models/Hr.js';
import { User } from '../../models/User.js';
import { Branch } from '../../models/Branch.js';
import { Member } from '../../models/Member.js';
import { LoanPayment } from '../../models/LoanPayment.js';
import { LoanRequisition } from '../../models/LoanRequisition.js';
import { CivilCheck } from '../../models/CivilCheck.js';
import { EmiPayment } from '../../models/EmiPayment.js';
import { AppEmiCollection } from '../../models/AppEmiCollection.js';
import { LoanSettlement } from '../../models/LoanSettlement.js';
import { Group } from '../../models/Group.js';
import { Task, Complaint, Leave, Resignation, Requirement, EmployeeChange, SupervisorVisit, TASK_CATEGORIES } from '../../models/HrExtra.js';
import { Holiday, UserNotification } from '../../models/SuperAdmin.js';
import { Company } from '../../models/Company.js';
import { BankAccount } from '../../models/BankAccount.js';
import { generateCode } from '../../services/codeSequence.js';
import { issueOtp, takeVerified, consumeChallenge } from '../../services/otpChallenges.js';
import { sendSms } from '../../services/sms.js';
import { notifyEmployee } from '../../services/hrNotify.js';
import { elBalance, elBalances } from '../../services/earnedLeave.js';
import { resolveSupervisorHierarchy, getHierarchyConsolidatedReport } from '../../services/supervisorHierarchy.js';
import { reverseGeocodeDetails, mapsConfigured } from '../../services/geocode.js';
import { borrowerState, dueSummary, receivedMap } from '../../controllers/emiController.js';
import { toMinor } from '../../utils/money.js';
import { asString, parseDateOnly, HttpError, startOfToday, todayDateString } from '../../utils/http.js';
import { audit } from '../../utils/audit.js';
import { setAuthCookie } from '../../utils/authCookies.js';

const jwtSecret = () => process.env.JWT_SECRET;

const cleanStr = (s) => String(s || '').trim();

// Strictly checks if employee / user is authorized as a Supervisor or Manager (AM under RM / RM under ZM remains a Supervisor)
export function isEmployeeSupervisor(emp, user = null) {
  if (!emp) return false;
  if (emp.isSupervisor === true) return true;
  if (Array.isArray(emp.supervisedBranches) && emp.supervisedBranches.length > 0) return true;
  const desigName = (emp.designation?.name || '').toLowerCase();
  if (/supervisor|manager|branch manager|area manager|coordinator|regional|director|admin|head|\b(bm|sbm)\b/i.test(desigName)) {
    return true;
  }
  const rankLevel = user?.rank?.level;
  if (rankLevel === 4 || rankLevel === 5) {
    return true;
  }
  const role = (user?.role || '').toLowerCase();
  if (['supervisor', 'branch_manager', 'area_manager', 'admin', 'super_admin', 'manager'].includes(role)) {
    return true;
  }
  return false;
}

// Finds matching Employee record for Supervisor by code, mobile or email
async function findSupervisor(identifier) {
  const id = cleanStr(identifier);
  if (!id) return null;
  const digits = id.replace(/\D/g, '');
  const last10 = digits.length >= 10 ? digits.slice(-10) : '';
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id);

  const query = { isDeleted: false };
  if (isEmail) {
    query.email = id.toLowerCase();
  } else if (last10) {
    query.$or = [
      { mobile: last10 },
      { mobile: `+91${last10}` },
      { mobile: `91${last10}` },
      { mobile: new RegExp(`${last10}$`) },
      { employeeCode: id.toUpperCase() },
    ];
  } else {
    query.employeeCode = id.toUpperCase();
  }

  let emp = await Employee.findOne(query)
    .populate('branch', 'code name city pincode')
    .populate('supervisedBranches', 'code name city pincode')
    .populate('department', 'name')
    .populate('designation', 'name');

  if (!emp) {
    const userQuery = {};
    if (isEmail) {
      userQuery.email = id.toLowerCase();
    } else if (last10) {
      userQuery.$or = [
        { mobile: last10 },
        { mobile: `+91${last10}` },
        { mobile: `91${last10}` },
        { employeeCode: id.toUpperCase() },
      ];
    } else {
      userQuery.employeeCode = id.toUpperCase();
    }
    const user = await User.findOne(userQuery);
    if (user) {
      emp = await Employee.findOne({ user: user._id, isDeleted: false })
        .populate('branch', 'code name city pincode')
        .populate('supervisedBranches', 'code name city pincode')
        .populate('department', 'name')
        .populate('designation', 'name');
    }
  }
  return emp;
}

// Ensure supervisor has a linked User account
async function ensureUserForSupervisor(emp) {
  let user = emp.user ? await User.findById(emp.user) : null;
  if (!user && emp.employeeCode) user = await User.findOne({ employeeCode: emp.employeeCode });
  if (!user && emp.email) user = await User.findOne({ email: emp.email.toLowerCase() });
  if (!user) {
    user = await User.create({
      name: emp.name,
      email: emp.email || `${emp.employeeCode.toLowerCase()}@udgam.local`,
      mobile: emp.mobile,
      employeeCode: emp.employeeCode,
      password: await EmployeeMpin.hashMpin('123456'),
      role: 'branch_manager',
      branches: emp.branch?._id ? [emp.branch._id] : [],
      isActive: emp.status === 'active',
    });
  }
  if (!emp.user) {
    emp.user = user._id;
    await emp.save();
  }
  return user;
}

// Get all branch IDs under this supervisor's recursive hierarchy (ZM -> RM -> AM -> Branches)
async function getSupervisorBranchIds(emp, user) {
  if (user?.role === 'super_admin' && !emp) {
    const all = await Branch.find({ isActive: true }).select('_id');
    return all.map((b) => b._id);
  }
  const h = await resolveSupervisorHierarchy(emp);
  return h.branchIds;
}

// Get only employees actually attached to this supervisor across their supervisor hierarchy subtree
async function getSupervisedEmployees(emp) {
  const h = await resolveSupervisorHierarchy(emp);
  return h.attachedStaff || [];
}

export async function getSupervisorHierarchyReport(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');
  const report = await getHierarchyConsolidatedReport({
    emp,
    isSuperAdmin: req.user?.role === 'super_admin',
    from: req.query.from,
    to: req.query.to,
    branchId: req.query.branchId,
  });
  res.json(report);
}
// -----------------------------------------------------------------------------

export async function lookupSupervisor(req, res) {
  const identifier = req.body?.identifier || req.query?.identifier;
  const emp = await findSupervisor(identifier);
  if (!emp) throw new HttpError(404, 'Supervisor record not found in system. Please contact Admin/HR to register you first.');

  const user = await User.findOne({
    $or: [
      { employeeCode: emp.employeeCode },
      ...(emp.user ? [{ _id: emp.user }] : []),
      ...(emp.email ? [{ email: emp.email.toLowerCase() }] : []),
    ],
  }).populate('rank', 'name level').lean();

  if (!isEmployeeSupervisor(emp, user)) {
    throw new HttpError(403, 'Access denied: You are registered as field staff, not a Supervisor. Please use the Employee App.');
  }

  const mpinRecord = await EmployeeMpin.findOne({ employeeCode: emp.employeeCode }).select('+mpinHash');
  res.json({
    found: true,
    employeeCode: emp.employeeCode,
    name: emp.name,
    photo: emp.photo || '',
    branch: emp.branch ? { id: emp.branch._id, code: emp.branch.code, name: emp.branch.name } : null,
    supervisedBranches: (emp.supervisedBranches || []).map((b) => ({ id: b._id, code: b.code, name: b.name })),
    department: emp.department?.name || 'Operations',
    designation: emp.designation?.name || 'Supervisor',
    mobile: emp.mobile || '',
    email: emp.email || '',
    hasMpin: Boolean(mpinRecord?.mpinHash),
  });
}

export async function createMpin(req, res) {
  const code = cleanStr(req.body?.employeeCode).toUpperCase();
  const mpin = cleanStr(req.body?.mpin);
  if (!code) throw new HttpError(400, 'Supervisor code is required');
  if (!/^\d{4,6}$/.test(mpin)) throw new HttpError(400, 'mPIN must be 4 to 6 digits');

  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false })
    .populate('designation')
    .populate('supervisedBranches')
    .populate('branch');
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const user = await User.findOne({
    $or: [
      { employeeCode: emp.employeeCode },
      ...(emp.user ? [{ _id: emp.user }] : []),
      ...(emp.email ? [{ email: emp.email.toLowerCase() }] : []),
    ],
  }).populate('rank', 'name level');

  if (!isEmployeeSupervisor(emp, user)) {
    throw new HttpError(403, 'Access denied: Only designated Supervisors and Branch Managers can create an mPIN for the Supervisor App.');
  }

  const ensuredUser = await ensureUserForSupervisor(emp);
  const mpinHash = await EmployeeMpin.hashMpin(mpin);

  let record = await EmployeeMpin.findOne({ employeeCode: code });
  if (record) {
    record.mpinHash = mpinHash;
    record.mobile = emp.mobile;
    record.email = emp.email;
    record.isSupervisor = true;
    record.user = ensuredUser._id;
    record.employee = emp._id;
    await record.save();
  } else {
    record = await EmployeeMpin.create({
      employee: emp._id,
      user: ensuredUser._id,
      employeeCode: code,
      mobile: emp.mobile,
      email: emp.email,
      mpinHash,
      isSupervisor: true,
    });
  }

  await audit(req, { action: 'supervisorApp.createMpin', entity: 'EmployeeMpin', entityId: record._id, after: { code } });
  res.json({ status: 'ok', message: 'mPIN created successfully! You can now login.' });
}

export async function loginWithMpin(req, res) {
  const id = cleanStr(req.body?.identifier);
  const mpin = cleanStr(req.body?.mpin);
  if (!id || !mpin) throw new HttpError(400, 'Identifier and mPIN are required');

  const emp = await findSupervisor(id);
  if (!emp) throw new HttpError(401, 'Invalid credentials');
  if (emp.status !== 'active' || emp.isBlocked) throw new HttpError(403, 'Your account is inactive or blocked');

  const user = await User.findOne({
    $or: [
      { employeeCode: emp.employeeCode },
      ...(emp.user ? [{ _id: emp.user }] : []),
      ...(emp.email ? [{ email: emp.email.toLowerCase() }] : []),
    ],
  }).populate('rank', 'name level');

  if (!isEmployeeSupervisor(emp, user)) {
    throw new HttpError(403, 'Access denied: This portal is strictly for Supervisors. Please use the Employee App.');
  }

  const mpinDoc = await EmployeeMpin.findOne({ employeeCode: emp.employeeCode }).select('+mpinHash');
  if (!mpinDoc) throw new HttpError(401, 'mPIN not set. Please create your mPIN first.');

  const ok = await mpinDoc.compareMpin(mpin);
  if (!ok) throw new HttpError(401, 'Incorrect mPIN');

  const ensuredUser = await ensureUserForSupervisor(emp);
  const activeUser = ensuredUser || user;
  const userWithRank = await User.findById(activeUser._id).populate('rank', 'name level').lean();
  mpinDoc.lastLoginAt = new Date();
  mpinDoc.isSupervisor = true;
  await mpinDoc.save();

  const token = jwt.sign(
    {
      id: activeUser._id,
      userId: activeUser._id,
      role: activeUser.role,
      employeeCode: emp.employeeCode,
      branchId: emp.branch?._id || activeUser.branches?.[0] || null,
      isSupervisor: true,
    },
    jwtSecret(),
    { expiresIn: '30d' }
  );

  setAuthCookie(res, 'supervisor', token, { app: true });

  res.json({
    user: {
      id: activeUser._id,
      employeeId: emp._id,
      employeeCode: emp.employeeCode,
      name: emp.name,
      role: 'supervisor',
      rankLevel: userWithRank?.rank?.level ?? null,
      rankName: userWithRank?.rank?.name || '',
      branch: emp.branch ? { id: emp.branch._id, code: emp.branch.code, name: emp.branch.name } : null,
      supervisedBranches: (emp.supervisedBranches || []).map((b) => ({ id: b._id, code: b.code, name: b.name })),
      designation: emp.designation?.name || 'Supervisor',
      department: emp.department?.name || 'Operations',
      photo: emp.photo || '',
      mobile: emp.mobile,
    },
  });
}

export async function forgotMpinSendOtp(req, res) {
  const id = cleanStr(req.body?.identifier);
  const emp = await findSupervisor(id);
  if (!emp || !emp.mobile) throw new HttpError(404, 'Supervisor not found or mobile not registered');

  const user = await User.findOne({
    $or: [
      { employeeCode: emp.employeeCode },
      ...(emp.user ? [{ _id: emp.user }] : []),
      ...(emp.email ? [{ email: emp.email.toLowerCase() }] : []),
    ],
  }).populate('rank', 'name level').lean();

  if (!isEmployeeSupervisor(emp, user)) {
    throw new HttpError(403, 'Access denied: You are registered as field staff, not a Supervisor.');
  }

  const challenge = await issueOtp(`supervisor_mpin_reset_${emp.mobile}`, { ttlSec: 300 });
  let smsSent = false;
  try {
    await sendSms({ to: emp.mobile, type: 'password', name: emp.name, otp: challenge.otp, text: `Your Udgam Supervisor mPIN reset OTP is ${challenge.otp}. Valid for 5 minutes.` });
    smsSent = true;
  } catch (err) {
    console.warn('SMS send failed:', err.message);
  }

  res.json({
    status: 'ok',
    challengeId: challenge.challengeId,
    message: smsSent ? 'OTP sent to your registered mobile number' : `OTP generated (Dev: ${challenge.otp})`,
    mobileMasked: emp.mobile.replace(/(\d{2})\d{6}(\d{2})/, '$1******$2'),
  });
}

export async function forgotMpinVerifyAndReset(req, res) {
  const id = cleanStr(req.body?.identifier);
  const otp = cleanStr(req.body?.otp);
  const newMpin = cleanStr(req.body?.newMpin);

  if (!/^\d{4,6}$/.test(newMpin)) throw new HttpError(400, 'New mPIN must be 4 to 6 digits');

  const emp = await findSupervisor(id);
  if (!emp || !emp.mobile) throw new HttpError(404, 'Supervisor not found');

  const key = `supervisor_mpin_reset_${emp.mobile}`;
  const valid = await consumeChallenge(cleanStr(req.body?.challengeId) || key, otp);
  if (!valid || valid.key !== key) throw new HttpError(400, 'Invalid or expired OTP');

  const mpinHash = await EmployeeMpin.hashMpin(newMpin);
  await EmployeeMpin.findOneAndUpdate(
    { employeeCode: emp.employeeCode },
    { $set: { mpinHash, isSupervisor: true, updatedAt: new Date() } },
    { upsert: true }
  );

  res.json({ status: 'ok', message: 'mPIN reset successfully. Please login with your new mPIN.' });
}

// -----------------------------------------------------------------------------
// 2. SUPERVISOR PROFILE
// -----------------------------------------------------------------------------

export async function getSupervisorProfile(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false })
    .populate('branch', 'code name city pincode state address')
    .populate('supervisedBranches', 'code name city pincode state address')
    .populate('department', 'name')
    .populate('designation', 'name');
  if (!emp) throw new HttpError(404, 'Supervisor record not found');

  // Count managed staff under supervised branches
  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const teamStaff = await Employee.find({ branch: { $in: branchIds }, isDeleted: false, status: 'active' })
    .select('employeeCode name designation mobile photo branch')
    .populate('branch', 'code name')
    .populate('designation', 'name');

  // Point 17: Supervisor own security deposit money and salary deduction aggregation
  const cutRow = (await Salary.aggregate([
    { $match: { employee: emp._id } },
    { $group: { _id: null, cut: { $sum: { $ifNull: ['$securityCutPaise', 0] } }, slips: { $sum: { $cond: [{ $gt: [{ $ifNull: ['$securityCutPaise', 0] }, 0] }, 1, 0] } } } }
  ]))[0] || { cut: 0, slips: 0 };

  const securityTotal = (emp.security?.collectedPaise ? emp.security.collectedPaise / 100 : (emp.securityAmountPaise || 0) / 100);
  const securityCut = (cutRow.cut || 0) / 100;
  const securityRemaining = emp.securityNeverEnds ? null : Math.max(0, securityTotal - securityCut);
  const passbook = emp.security?.passbook || [];

  res.json({
    profile: {
      photo: emp.photo || '',
      name: emp.name,
      employeeCode: emp.employeeCode,
      mobile: emp.mobile || '',
      email: emp.email || '',
      address: [emp.address, emp.area, emp.district, emp.state, emp.pincode].filter(Boolean).join(', '),
      joiningDate: emp.joiningDate ? emp.joiningDate.toISOString().slice(0, 10) : '',
      branch: emp.branch ? `${emp.branch.code} — ${emp.branch.name}` : '',
      supervisedBranches: (emp.supervisedBranches || []).map((b) => ({ id: b._id, code: b.code, name: b.name })),
      designation: emp.designation?.name || 'Supervisor',
      department: emp.department?.name || 'Operations',
      status: emp.status === 'active' ? 'Active' : 'Inactive',
      monthlySalary: (emp.monthlySalaryPaise ? emp.monthlySalaryPaise / 100 : emp.monthlySalary || 0),
      securityAmount: securityTotal,
      securityCut,
      securityRemaining,
      securityMonths: emp.securityMonths || 1,
      securityNeverEnds: Boolean(emp.securityNeverEnds),
      passbook,
      teamCount: teamStaff.length,
      teamStaff,
    },
  });
}

// -----------------------------------------------------------------------------
// 3. SUPERVISOR DASHBOARD (Staff-wise & Branch-wise overview)
// -----------------------------------------------------------------------------

/**
 * Loads active settlements and paid EMI receipts for a list of loans in two batch queries so
 * Supervisor Dashboard, Today Due, and NPA views exclude settled and already-paid installments.
 */
async function loadSupervisorLoanLedgerMaps(loans) {
  const loanIds = loans.map((l) => l._id);
  const loanCodes = loans.map((l) => l.loanId).filter(Boolean);
  if (!loanIds.length) {
    return { settledSet: new Set(), paysByLine: new Map() };
  }
  const [settlements, emis] = await Promise.all([
    LoanSettlement.find({
      status: 'active',
      $or: [
        { loanPayment: { $in: loanIds } },
        ...(loanCodes.length ? [{ loanId: { $in: loanCodes } }] : []),
      ],
    }).select('loanPayment loanId memberCode').lean(),
    EmiPayment.find({ loanPayment: { $in: loanIds }, status: 'paid' })
      .select('loanPayment memberCode items amountPaise receiptNo paidOn type')
      .lean(),
  ]);

  const settledSet = new Set();
  for (const s of settlements) {
    const mc = String(s.memberCode || '').trim().toUpperCase();
    if (s.loanPayment && mc) settledSet.add(`${String(s.loanPayment)}|${mc}`);
    if (s.loanId && mc) settledSet.add(`${s.loanId}|${mc}`);
    if (s.loanPayment && !mc) settledSet.add(String(s.loanPayment));
  }

  const paysByLine = new Map();
  for (const e of emis) {
    const mc = String(e.memberCode || '').trim().toUpperCase();
    const k = `${String(e.loanPayment)}|${mc}`;
    if (!paysByLine.has(k)) paysByLine.set(k, []);
    paysByLine.get(k).push(e);
  }

  return { settledSet, paysByLine };
}

function isSupervisorLineSettled(loan, line, settledSet) {
  if (!loan || loan.isSettled || loan.status === 'settled' || line?.isSettled) return true;
  if (settledSet.has(String(loan._id))) return true;
  const mc = String(line?.code || '').trim().toUpperCase();
  if (!mc) return false;
  return settledSet.has(`${String(loan._id)}|${mc}`) || (loan.loanId ? settledSet.has(`${loan.loanId}|${mc}`) : false);
}

function supervisorLineSnapshot(loan, line, { settledSet, paysByLine }, asOf) {
  if (isSupervisorLineSettled(loan, line, settledSet)) {
    return { settled: true, dueCount: 0, duePaise: 0, outstandingPaise: 0, leftCount: 0, overdueDays: 0, nextDue: '' };
  }
  const mc = String(line?.code || '').trim().toUpperCase();
  const pays = paysByLine.get(`${String(loan._id)}|${mc}`) || [];
  const recv = receivedMap(pays, loan, line);
  const sum = dueSummary(loan, line, recv, asOf);
  return { settled: false, ...sum };
}

export async function getSupervisorDashboard(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false })
    .populate('branch', 'code name city')
    .populate('supervisedBranches', 'code name city');
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const hierarchy = await resolveSupervisorHierarchy(emp);
  const branchIds = hierarchy.branchIds;

  // Managed branches & strictly active, unblocked staff across the full hierarchy
  const branches = branchIds.length
    ? await Branch.find({ _id: { $in: branchIds } }).select('code name city')
    : [];
  const staffMembers = hierarchy.staff;
  const allowedStaffCodes = new Set(staffMembers.map((s) => s.employeeCode).filter(Boolean));

  // Today / selected date Dues from LoanPayment (status: 'paid'), excluding settled & already-paid installments
  const reqDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : todayDateString();
  const todayEnd = new Date(`${reqDate}T23:59:59.999Z`);
  const todayStart = new Date(`${reqDate}T00:00:00.000Z`);

  const loans = await LoanPayment.find({
    branch: { $in: branchIds },
    status: 'paid',
    isSettled: { $ne: true },
  })
    .select('loanId formId mode modeLabel collectionDay group lines schedule branch employeeCode totalAmountPaise emiEndDate isNpa isSettled status')
    .populate('branch', 'code name')
    .lean();

  const ledgerMaps = await loadSupervisorLoanLedgerMaps(loans);

  let totalDueToday = 0;
  let totalDueCount = 0;
  let totalCollectedToday = 0;
  let totalCollectedCount = 0;

  const staffDueMap = {};
  const branchDueMap = {};

  for (const b of branches) {
    branchDueMap[String(b._id)] = {
      branchId: b._id,
      branchCode: b.code,
      branchName: b.name,
      dueAmount: 0,
      collectedAmount: 0,
      dueMembers: 0,
      paidMembers: 0,
    };
  }

  for (const s of staffMembers) {
    staffDueMap[s.employeeCode] = {
      staffCode: s.employeeCode,
      staffName: s.name,
      designation: s.designation?.name || 'Field Officer',
      branchName: s.branch?.name || '',
      dueAmount: 0,
      collectedAmount: 0,
      dueMembers: 0,
      paidMembers: 0,
    };
  }

  const groupCodes = [...new Set(loans.map((l) => l.group?.code).filter(Boolean))];
  const groupDocs = groupCodes.length
    ? await Group.find({ code: { $in: groupCodes } }).select('code meetingType collectionDay dayOfWeek').lean()
    : [];
  const groupMap = new Map(groupDocs.map((g) => [g.code, g]));

  const jsDay = todayStart.getUTCDay();
  const isoDay = jsDay === 0 ? 7 : jsDay;
  const dayOfMonth = todayStart.getUTCDate();
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const todayDateStr = todayDateString();

  loans.forEach((l) => {
    // Point 2: Filter strictly to loans scheduled for today's meeting day / due date
    let meetsToday = false;
    const mode = (l.mode || l.modeLabel || 'weekly').toLowerCase();
    const g = l.group?.code ? groupMap.get(l.group.code) : null;
    const meetingType = (g?.meetingType || mode).toLowerCase();

    if (meetingType === 'daily') {
      meetsToday = jsDay !== 0; // Daily: Mon-Sat
    } else if (meetingType === 'weekly') {
      let gDayNum = null;
      if (l.collectionDay !== undefined && l.collectionDay !== null && Number(l.collectionDay) >= 1 && Number(l.collectionDay) <= 7) {
        gDayNum = Number(l.collectionDay);
      } else if (g?.collectionDay !== undefined && g?.collectionDay !== null) {
        gDayNum = Number(g.collectionDay);
      } else if (g?.dayOfWeek) {
        const idx = dayNames.indexOf(String(g.dayOfWeek).toLowerCase().trim());
        if (idx >= 0) gDayNum = idx === 0 ? 7 : idx;
      }
      if (gDayNum !== null) {
        meetsToday = gDayNum === isoDay;
      } else {
        meetsToday = (l.schedule || []).some((s) => s.dueDate && new Date(s.dueDate).toISOString().slice(0, 10) === todayDateStr);
      }
    } else if (meetingType === 'monthly') {
      const gMonthDay = g?.collectionDay ? Number(g.collectionDay) : null;
      if (gMonthDay !== null) {
        meetsToday = gMonthDay === dayOfMonth;
      } else {
        meetsToday = (l.schedule || []).some((s) => s.dueDate && new Date(s.dueDate).toISOString().slice(0, 10) === todayDateStr);
      }
    } else {
      meetsToday = (l.schedule || []).some((s) => s.dueDate && new Date(s.dueDate).toISOString().slice(0, 10) === todayDateStr);
    }

    if (!meetsToday) return;

    const exactInst = (l.schedule || []).find((s) => s.dueDate && new Date(s.dueDate).toISOString().slice(0, 10) === todayDateStr);
    const dueInst = (l.schedule || []).filter((s) => s.dueDate && new Date(s.dueDate) <= todayEnd);
    if (!exactInst && !dueInst.length) return;
    const latest = exactInst || dueInst[dueInst.length - 1];
    const bId = String(l.branch?._id || l.branch);
    const sCode = l.employeeCode || 'OFFICER';
    if (!allowedStaffCodes.has(sCode)) return;

    (l.lines || []).forEach((line) => {
      const snap = supervisorLineSnapshot(l, line, ledgerMaps, todayStart);
      if (snap.settled || snap.leftCount <= 0 || snap.dueCount <= 0 || snap.duePaise <= 0) return;
      const regularPaise = latest.installmentPaise + (line.extraEmiPaise || 0);
      const emi = Math.min(regularPaise, snap.duePaise) / 100;
      totalDueToday += emi;
      totalDueCount += 1;

      if (branchDueMap[bId]) {
        branchDueMap[bId].dueAmount += emi;
        branchDueMap[bId].dueMembers += 1;
      }
      if (staffDueMap[sCode]) {
        staffDueMap[sCode].dueAmount += emi;
        staffDueMap[sCode].dueMembers += 1;
      }
    });
  });

  // Today collected EMIs from EmiPayment (strictly for this supervisor's active unblocked staff)
  const allowedStaffArr = [...allowedStaffCodes];
  const collectionsToday = allowedStaffArr.length
    ? await EmiPayment.find({
        branch: { $in: branchIds },
        status: 'paid',
        paidOn: { $gte: todayStart, $lte: todayEnd },
        $or: [
          { employeeCode: { $in: allowedStaffArr } },
          { collectedByCode: { $in: allowedStaffArr } },
        ],
      }).lean()
    : [];

  for (const col of collectionsToday) {
    const amt = (col.amountPaise || 0) / 100;
    totalCollectedToday += amt;
    totalCollectedCount += 1;
    const bId = String(col.branch?._id || col.branch);
    const sCode = col.employeeCode || col.collectedByCode;

    if (branchDueMap[bId]) {
      branchDueMap[bId].collectedAmount += amt;
      branchDueMap[bId].paidMembers += 1;
    }
    if (staffDueMap[sCode]) {
      staffDueMap[sCode].collectedAmount += amt;
      staffDueMap[sCode].paidMembers += 1;
    }
  }

  // NPA loans overview across supervised branches (only unsettled borrowers with actual unpaid balance)
  const npaLoans = [];
  let npaTotalAmount = 0;
  for (const l of loans) {
    const daysPastEnd = l.emiEndDate ? Math.floor((todayStart.getTime() - new Date(l.emiEndDate).getTime()) / (24 * 3600 * 1000)) : 0;
    for (const line of (l.lines || [])) {
      const snap = supervisorLineSnapshot(l, line, ledgerMaps, todayStart);
      if (snap.settled || snap.outstandingPaise <= 0 || snap.leftCount <= 0) continue;
      if (l.isNpa || daysPastEnd >= 1 || snap.overdueDays >= 90) {
        npaLoans.push(l);
        npaTotalAmount += Math.round(snap.outstandingPaise / 100);
      }
    }
  }
  const activeSettlements = await LoanSettlement.find({
    branch: { $in: branchIds },
    status: { $in: ['active', 'pending'] },
  }).select('amountPaise waiverPaise outstandingPaise').lean();
  for (const s of activeSettlements) {
    const settledTotal = (s.amountPaise || 0) + (s.waiverPaise || 0);
    const balAmt = Math.max(0, Math.round((s.outstandingPaise - settledTotal) / 100));
    if (balAmt > 0) {
      npaLoans.push(s);
      npaTotalAmount += balAmt;
    }
  }

  // New members registered this month
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const newMembersCount = await Member.countDocuments({
    branch: { $in: branchIds },
    createdAt: { $gte: monthStart },
  });

  // Scheduled / upcoming branch visits from system software (SupervisorVisit)
  const branchVisits = await SupervisorVisit.find({
    $or: [{ supervisor: emp._id }, { supervisorCode: code }, { branch: { $in: branchIds } }],
    visitDate: { $gte: startOfToday() },
    status: { $ne: 'cancelled' },
  })
    .populate('branch', 'code name city pincode')
    .sort({ visitDate: 1 })
    .limit(10)
    .lean();

  // Pending tasks for supervisor and supervised staff
  const staffCodes = staffMembers.map((s) => s.employeeCode);
  const staffIds = staffMembers.map((s) => s._id);
  const pendingTasks = await Task.find({
    $or: [
      { assignedTo: { $in: staffIds } },
      { assignedToCode: { $in: staffCodes } },
      { branch: { $in: branchIds } },
      { createdByCode: code },
      { assignedTo: emp._id },
      { assignedToCode: code },
    ],
    status: { $in: ['open', 'in_progress'] },
  })
    .sort({ dueDate: 1 })
    .limit(10)
    .lean();

  const dashRankLevel = req.user?.rank?.level ?? null;
  const dashDesig = (emp?.designation?.name || '').trim();
  const dashRankName = (req.user?.rank?.name || '').trim();
  const isBmText = (s) => Boolean(s) && !/assistant|\babm\b/i.test(s) && /(branch\s*manager|\bbm\b|\bsbm\b)/i.test(s);
  const dashIsBmOrSbm = isBmText(dashDesig) || isBmText(dashRankName);
  res.json({
    rankLevel: dashRankLevel,
    rankName: req.user?.rank?.name || '',
    isBmOrSbm: dashIsBmOrSbm,
    metrics: {
      totalDueToday: Math.round(totalDueToday),
      totalDueCount,
      totalCollectedToday: Math.round(totalCollectedToday),
      totalCollectedCount,
      totalStaffCount: staffMembers.length,
      totalBranchCount: branches.length,
      npaCount: npaLoans.length,
      npaTotalAmount: Math.round(npaTotalAmount),
      newMembersCount,
      pendingTasksCount: pendingTasks.length,
      branchVisitsCount: branchVisits.length,
    },
    staffWiseDues: Object.values(staffDueMap),
    branchWiseDues: Object.values(branchDueMap),
    branches,
    staffMembers,
    branchVisits,
    pendingTasks,
  });
}

// -----------------------------------------------------------------------------
// 4. TODAY DUE - STAFF-WISE & BRANCH-WISE
// -----------------------------------------------------------------------------

export async function getSupervisorTodayDue(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false })
    .populate('branch', 'code name')
    .populate('supervisedBranches', 'code name');
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const { branchId } = req.query;

  let filterBranchIds = branchIds;
  if (branchId && mongoose.isValidObjectId(branchId)) {
    filterBranchIds = [new mongoose.Types.ObjectId(branchId)];
  }

  const dateStr = asString(req.query.date) || todayDateString();
  const targetDate = new Date(`${dateStr}T12:00:00.000Z`);
  const jsDay = targetDate.getUTCDay();
  const isoDay = jsDay === 0 ? 7 : jsDay;
  const dayOfMonth = targetDate.getUTCDate();
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const todayEnd = new Date(`${dateStr}T23:59:59.999Z`);

  const loans = await LoanPayment.find({
    branch: { $in: filterBranchIds },
    status: 'paid',
    isSettled: { $ne: true },
  })
    .select('loanId formId mode modeLabel collectionDay group lines schedule branch employeeCode emiEndDate isNpa isSettled status')
    .populate('branch', 'code name')
    .lean();

  const ledgerMaps = await loadSupervisorLoanLedgerMaps(loans);

  const groupCodes = [...new Set(loans.map((l) => l.group?.code).filter(Boolean))];
  const [groupDocs, branches, hierarchy] = await Promise.all([
    groupCodes.length
      ? Group.find({ code: { $in: groupCodes } }).select('code meetingType collectionDay dayOfWeek').lean()
      : Promise.resolve([]),
    Branch.find({ _id: { $in: branchIds } }).select('code name').lean(),
    resolveSupervisorHierarchy(emp),
  ]);
  const staffList = hierarchy.staff;
  const groupMap = new Map(groupDocs.map((g) => [g.code, g]));
  const allowedStaffCodes = new Set(staffList.map((s) => s.employeeCode).filter(Boolean));

  const staffMap = {};
  const branchMap = {};

  for (const b of branches) {
    branchMap[String(b._id)] = { branchId: b._id, branchCode: b.code, branchName: b.name, totalDue: 0, count: 0, items: [] };
  }
  for (const s of staffList) {
    staffMap[s.employeeCode] = { staffCode: s.employeeCode, staffName: s.name, totalDue: 0, count: 0, items: [] };
  }

  loans.forEach((l) => {
    // Point 2: Filter strictly to loans scheduled for today's meeting day / due date
    let meetsToday = false;
    const mode = (l.mode || l.modeLabel || 'weekly').toLowerCase();
    const g = l.group?.code ? groupMap.get(l.group.code) : null;
    const meetingType = (g?.meetingType || mode).toLowerCase();

    if (meetingType === 'daily') {
      meetsToday = jsDay !== 0; // Daily: Mon-Sat
    } else if (meetingType === 'weekly') {
      let gDayNum = null;
      if (l.collectionDay !== undefined && l.collectionDay !== null && Number(l.collectionDay) >= 1 && Number(l.collectionDay) <= 7) {
        gDayNum = Number(l.collectionDay);
      } else if (g?.collectionDay !== undefined && g?.collectionDay !== null) {
        gDayNum = Number(g.collectionDay);
      } else if (g?.dayOfWeek) {
        const idx = dayNames.indexOf(String(g.dayOfWeek).toLowerCase().trim());
        if (idx >= 0) gDayNum = idx === 0 ? 7 : idx;
      }
      if (gDayNum !== null) {
        meetsToday = gDayNum === isoDay;
      } else {
        meetsToday = (l.schedule || []).some((s) => s.dueDate && new Date(s.dueDate).toISOString().slice(0, 10) === dateStr);
      }
    } else if (meetingType === 'monthly') {
      const gMonthDay = g?.collectionDay ? Number(g.collectionDay) : null;
      if (gMonthDay !== null) {
        meetsToday = gMonthDay === dayOfMonth;
      } else {
        meetsToday = (l.schedule || []).some((s) => s.dueDate && new Date(s.dueDate).toISOString().slice(0, 10) === dateStr);
      }
    } else {
      meetsToday = (l.schedule || []).some((s) => s.dueDate && new Date(s.dueDate).toISOString().slice(0, 10) === dateStr);
    }

    if (!meetsToday) return;

    const exactInst = (l.schedule || []).find((s) => s.dueDate && new Date(s.dueDate).toISOString().slice(0, 10) === dateStr);
    const dueInst = (l.schedule || []).filter((s) => s.dueDate && new Date(s.dueDate) <= todayEnd);
    if (!exactInst && !dueInst.length) return;
    const latest = exactInst || dueInst[dueInst.length - 1];
    const bId = String(l.branch?._id || l.branch);
    const sCode = l.employeeCode || 'OFFICER';
    if (!allowedStaffCodes.has(sCode)) return;

    (l.lines || []).forEach((line) => {
      const snap = supervisorLineSnapshot(l, line, ledgerMaps, targetDate);
      if (snap.settled || snap.leftCount <= 0 || snap.dueCount <= 0 || snap.duePaise <= 0) return;
      const regularPaise = latest.installmentPaise + (line.extraEmiPaise || 0);
      const emi = Math.min(regularPaise, snap.duePaise) / 100;
      const item = {
        loanId: l._id,
        loanNumber: l.loanId || l.formId,
        memberName: line.name || 'Borrower',
        memberCode: line.code || '',
        groupName: l.group?.name || l.group?.code || 'Group Loan',
        centerName: l.group?.code ? `Center ${l.group.code}` : 'Branch Center',
        emiAmount: emi,
        branchName: branchMap[bId]?.branchName || l.branch?.name || '',
        staffCode: sCode,
        dueDate: snap.nextDue || (latest.dueDate ? new Date(latest.dueDate).toISOString().slice(0, 10) : dateStr),
      };

      if (branchMap[bId]) {
        branchMap[bId].totalDue += emi;
        branchMap[bId].count += 1;
        branchMap[bId].items.push(item);
      }
      if (staffMap[sCode]) {
        staffMap[sCode].totalDue += emi;
        staffMap[sCode].count += 1;
        staffMap[sCode].items.push(item);
      }
    });
  });

  res.json({
    branchWise: Object.values(branchMap),
    staffWise: Object.values(staffMap),
    branches,
    staffList,
  });
}

// -----------------------------------------------------------------------------
// 5. TODAY COLLECTION PAID - STAFF-WISE & BRANCH-WISE
// -----------------------------------------------------------------------------

export async function getSupervisorCollectionPaid(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false })
    .populate('branch', 'code name')
    .populate('supervisedBranches', 'code name');
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const todayStart = new Date(new Date().setHours(0, 0, 0, 0));
  const todayEnd = new Date(new Date().setHours(23, 59, 59, 999));

  const [branches, hierarchy] = await Promise.all([
    Branch.find({ _id: { $in: branchIds } }).select('code name').lean(),
    resolveSupervisorHierarchy(emp),
  ]);
  const staffList = hierarchy.staff;
  const staffCodes = staffList.map((s) => s.employeeCode).filter(Boolean);

  const collections = staffCodes.length
    ? await EmiPayment.find({
        branch: { $in: branchIds },
        status: 'paid',
        paidOn: { $gte: todayStart, $lte: todayEnd },
        $or: [
          { employeeCode: { $in: staffCodes } },
          { collectedByCode: { $in: staffCodes } },
        ],
      })
        .populate('branch', 'code name')
        .sort({ paidOn: -1 })
        .lean()
    : [];

  const branchMap = {};
  const staffMap = {};

  for (const b of branches) {
    branchMap[String(b._id)] = { branchId: b._id, branchCode: b.code, branchName: b.name, totalCollected: 0, count: 0, receipts: [] };
  }
  for (const s of staffList) {
    staffMap[s.employeeCode] = { staffCode: s.employeeCode, staffName: s.name, totalCollected: 0, count: 0, receipts: [] };
  }

  for (const c of collections) {
    const bId = String(c.branch?._id || c.branch);
    const sCode = c.employeeCode || c.collectedByCode || 'OFFICER';
    const amt = (c.amountPaise || 0) / 100;

    const receipt = {
      id: c._id,
      receiptNo: c.receiptNo || String(c._id).slice(-6).toUpperCase(),
      memberName: c.memberName || 'Member',
      amount: amt,
      paymentMode: c.payMode || 'Cash',
      time: c.paidOn ? new Date(c.paidOn).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '',
      branchName: c.branch?.name || '',
      staffCode: sCode,
    };

    if (branchMap[bId]) {
      branchMap[bId].totalCollected += amt;
      branchMap[bId].count += 1;
      branchMap[bId].receipts.push(receipt);
    }
    if (staffMap[sCode]) {
      staffMap[sCode].totalCollected += amt;
      staffMap[sCode].count += 1;
      staffMap[sCode].receipts.push(receipt);
    }
  }

  res.json({
    branchWise: Object.values(branchMap),
    staffWise: Object.values(staffMap),
    totalAmount: collections.reduce((acc, c) => acc + (c.amountPaise || 0) / 100, 0),
    totalReceipts: collections.length,
    recentReceipts: collections.slice(0, 50),
  });
}

// -----------------------------------------------------------------------------
// 6. NEW MEMBER REPORT (Staff-wise & Branch-wise)
// -----------------------------------------------------------------------------

export async function getSupervisorNewMemberReport(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const { period = 'month' } = req.query;

  const startDate = period === 'week'
    ? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    : new Date(new Date().getFullYear(), new Date().getMonth(), 1);

  const members = await Member.find({
    branch: { $in: branchIds },
    createdAt: { $gte: startDate },
  })
    .populate('branch', 'code name')
    .sort({ createdAt: -1 });

  const branchWise = {};
  const staffWise = {};

  for (const m of members) {
    const bId = String(m.branch?._id || m.branch);
    const sCode = m.createdByCode || 'OFFICER';

    if (!branchWise[bId]) {
      branchWise[bId] = { branchName: m.branch?.name || 'Branch', count: 0, members: [] };
    }
    branchWise[bId].count += 1;
    branchWise[bId].members.push({ id: m._id, name: m.name, mobile: m.mobile, date: m.createdAt });

    if (!staffWise[sCode]) {
      staffWise[sCode] = { staffCode: sCode, count: 0, members: [] };
    }
    staffWise[sCode].count += 1;
    staffWise[sCode].members.push({ id: m._id, name: m.name, mobile: m.mobile, date: m.createdAt });
  }

  res.json({
    totalCount: members.length,
    branchWise: Object.values(branchWise),
    staffWise: Object.values(staffWise),
    members,
  });
}

// -----------------------------------------------------------------------------
// 7. NPA RECOVERY (Branch-wise & Center-wise)
// -----------------------------------------------------------------------------

export async function getSupervisorNpaOverview(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const branches = await Branch.find({ _id: { $in: branchIds } }).select('code name');

  const loans = await LoanPayment.find({
    branch: { $in: branchIds },
    status: 'paid',
    isSettled: { $ne: true },
  })
    .select('loanId formId mode modeLabel collectionDay group lines schedule branch employeeCode totalAmountPaise emiEndDate isNpa isSettled status')
    .populate('branch', 'code name')
    .lean();

  const ledgerMaps = await loadSupervisorLoanLedgerMaps(loans);
  const branchMap = {};
  const centerMap = {};
  const staffMap = {};
  const today = new Date(`${todayDateString()}T00:00:00.000Z`);
  const DAY_MS = 24 * 3600 * 1000;
  const npaList = [];

  for (const b of branches) {
    branchMap[String(b._id)] = { branchId: b._id, branchName: b.name, totalNpaAmount: 0, loanCount: 0, loans: [] };
  }

  for (const l of loans) {
    const daysPastEnd = l.emiEndDate ? Math.floor((today.getTime() - new Date(l.emiEndDate).getTime()) / DAY_MS) : 0;
    for (const line of (l.lines || [])) {
      const snap = supervisorLineSnapshot(l, line, ledgerMaps, today);
      if (snap.settled || snap.outstandingPaise <= 0 || snap.leftCount <= 0) continue;
      if (!l.isNpa && daysPastEnd < 1 && snap.overdueDays < 90) continue;

      const bId = String(l.branch?._id || l.branch);
      const center = l.group?.code ? `Center ${l.group.code}` : (l.branch?.name ? `${l.branch.name} Center` : 'Main Center');
      const amount = Math.round(snap.outstandingPaise / 100);
      const staffCode = l.employeeCode || 'OFFICER';

      const item = {
        loanPaymentId: l._id,
        loanId: l.loanId || l.formId || String(l._id),
        loanNo: l.loanId || l.formId || String(l._id).slice(-6).toUpperCase(),
        memberCode: line.code || '',
        memberName: line.name || 'Borrower',
        memberMobile: line.mobile || '',
        centerName: center,
        branchId: bId,
        branchName: branchMap[bId]?.branchName || l.branch?.name || '',
        staffCode,
        overdueDays: snap.overdueDays || Math.max(daysPastEnd, 0),
        balanceAmount: amount,
        isSettlement: false,
      };

      npaList.push(item);

      if (branchMap[bId]) {
        branchMap[bId].totalNpaAmount += amount;
        branchMap[bId].loanCount += 1;
        branchMap[bId].loans.push(item);
      }

      if (!centerMap[center]) {
        centerMap[center] = { centerName: center, branchName: branchMap[bId]?.branchName || '', totalNpaAmount: 0, loanCount: 0, loans: [] };
      }
      centerMap[center].totalNpaAmount += amount;
      centerMap[center].loanCount += 1;
      centerMap[center].loans.push(item);

      if (!staffMap[staffCode]) {
        staffMap[staffCode] = { staffCode, totalNpaAmount: 0, loanCount: 0, loans: [] };
      }
      staffMap[staffCode].totalNpaAmount += amount;
      staffMap[staffCode].loanCount += 1;
      staffMap[staffCode].loans.push(item);
    }
  }

  // Only include settlement records that still carry an actual unpaid recovery balance (> 0);
  // fully settled / waived loans (`STL000281`, auto, death, writeoff) have 0 remaining and must not show as NPA.
  const settlements = await LoanSettlement.find({
    branch: { $in: branchIds },
    status: { $in: ['active', 'pending'] },
  }).populate('branch', 'code name').lean();

  for (const s of settlements) {
    const settledTotal = (s.amountPaise || 0) + (s.waiverPaise || 0);
    const balAmt = Math.max(0, (s.outstandingPaise - settledTotal) / 100);
    if (balAmt <= 0) continue;
    const bId = String(s.branch?._id || s.branch);
    const center = s.group ? `Center ${s.group}` : (s.branch?.name ? `${s.branch.name} Center` : 'Main Center');
    const staffCode = s.createdByCode || 'OFFICER';

    const item = {
      loanPaymentId: s.loanPayment || s._id,
      loanId: s.loanId || String(s._id),
      loanNo: s.loanId || s.receiptNo || 'SETTLED',
      memberCode: s.memberCode || '',
      memberName: s.memberName || 'Borrower',
      memberMobile: '',
      centerName: center,
      branchId: bId,
      branchName: branchMap[bId]?.branchName || s.branch?.name || '',
      staffCode,
      overdueDays: 90,
      balanceAmount: balAmt,
      isSettlement: true,
      settlementKind: s.kind,
      settlementReceiptNo: s.receiptNo,
    };

    npaList.push(item);

    if (branchMap[bId]) {
      branchMap[bId].totalNpaAmount += balAmt;
      branchMap[bId].loanCount += 1;
      branchMap[bId].loans.push(item);
    }

    if (!centerMap[center]) {
      centerMap[center] = { centerName: center, branchName: branchMap[bId]?.branchName || '', totalNpaAmount: 0, loanCount: 0, loans: [] };
    }
    centerMap[center].totalNpaAmount += balAmt;
    centerMap[center].loanCount += 1;
    centerMap[center].loans.push(item);

    if (!staffMap[staffCode]) {
      staffMap[staffCode] = { staffCode, totalNpaAmount: 0, loanCount: 0, loans: [] };
    }
    staffMap[staffCode].totalNpaAmount += balAmt;
    staffMap[staffCode].loanCount += 1;
    staffMap[staffCode].loans.push(item);
  }

  res.json({
    totalNpaLoans: npaList.length,
    totalNpaAmount: npaList.reduce((sum, l) => sum + l.balanceAmount, 0),
    items: npaList,
    branchWise: Object.values(branchMap),
    centerWise: Object.values(centerMap),
    staffWise: Object.values(staffMap),
    branches,
  });
}

export async function recoverNpaLoan(req, res) {
  const { loanPaymentId, loanId: bodyLoanId, memberCode, amount, payMode = 'cash', paymentMode, reference = '' } = req.body || {};
  const payAmount = Number(amount);
  if (!payAmount || payAmount < 1) throw new HttpError(400, 'Enter recovery amount of ₹1 or more');

  const searchId = loanPaymentId || bodyLoanId;
  if (!searchId) throw new HttpError(400, 'Loan ID or Payment ID is required');

  let loan = null;
  if (mongoose.isValidObjectId(searchId)) {
    loan = await LoanPayment.findById(searchId);
  }
  if (!loan) {
    loan = await LoanPayment.findOne({
      $or: [
        { loanId: searchId },
        { formId: searchId },
        { receiptNo: searchId },
      ],
    });
  }

  let settlementDoc = null;
  if (!loan) {
    if (mongoose.isValidObjectId(searchId)) {
      settlementDoc = await LoanSettlement.findById(searchId);
    }
    if (!settlementDoc) {
      settlementDoc = await LoanSettlement.findOne({
        $or: [{ loanId: searchId }, { receiptNo: searchId }],
      });
    }
    if (settlementDoc?.loanPayment) {
      loan = await LoanPayment.findById(settlementDoc.loanPayment);
    }
  }

  if (!loan && !settlementDoc) {
    throw new HttpError(404, 'Loan record not found in system');
  }

  const line = (loan?.lines || []).find((l) => l.code === memberCode)
    || loan?.lines?.[0]
    || { code: memberCode || settlementDoc?.memberCode || 'N/A', name: settlementDoc?.memberName || 'Borrower' };

  const resolvedBranch = loan?.branch?._id || loan?.branch || settlementDoc?.branch || (req.user?.branches || [])[0];
  const receiptNo = await generateCode('emiReceipt').catch(() => `NPA${Date.now().toString().slice(-8)}`);

  const rawMode = String(payMode || paymentMode || '').toLowerCase().trim();
  const modeClean = rawMode.includes('bank')
    ? 'bank'
    : ['cash', 'bank', 'upi', 'cheque'].includes(rawMode)
      ? rawMode
      : 'cash';

  // Point 4: Record in AppEmiCollection with status: 'pending' so it strictly appears in System EMI Approval (/app/emi-approval)
  await AppEmiCollection.create({
    loanPayment: loan?._id || undefined,
    loanId: loan?.loanId || loan?.formId || settlementDoc?.loanId || searchId,
    branch: resolvedBranch || (req.user?.branches || [])[0] || null,
    memberCode: line.code || memberCode || 'MEMBER',
    memberName: line.name || 'Borrower',
    group: loan?.group?.code ? `${loan.group.code} — ${loan.group.name}` : (settlementDoc?.group || ''),
    amountPaise: Math.round(payAmount * 100),
    collectedOn: new Date(),
    type: 'npa',
    npa: true,
    payMode: modeClean,
    reference: reference || '',
    collectedBy: req.user?._id,
    collectedByCode: req.user?.employeeCode || '',
    status: 'pending',
    receiptNo,
  });

  res.status(201).json({
    success: true,
    receiptNo,
    amount: payAmount,
    loanId: loan?.loanId || searchId,
    memberCode: line.code,
    memberName: line.name,
    pendingApproval: true,
    message: `NPA recovery payment of ₹${payAmount} collected and submitted for System EMI Approval (Receipt ${receiptNo})`,
  });
}

// -----------------------------------------------------------------------------
// 8. STAFF ATTENDANCE / BRANCH PRESENT
// -----------------------------------------------------------------------------

export async function getSupervisorStaffAttendance(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const branches = await Branch.find({ _id: { $in: branchIds } }).select('code name city');

  const today = todayDateString();
  const todayStart = new Date(new Date().setHours(0, 0, 0, 0));

  const staffMembers = await Employee.find({
    branch: { $in: branchIds },
    isDeleted: false,
    status: 'active',
    isBlocked: { $ne: true },
  })
    .populate('branch', 'code name')
    .populate('designation', 'name');

  const attendances = await Attendance.find({
    employee: { $in: staffMembers.map((s) => s._id) },
    date: { $gte: todayStart },
  });

  const attendanceMap = new Map();
  attendances.forEach((a) => attendanceMap.set(String(a.employee), a));

  const branchAttendance = {};
  for (const b of branches) {
    branchAttendance[String(b._id)] = {
      branchId: b._id,
      branchName: b.name,
      branchCode: b.code,
      totalStaff: 0,
      presentStaff: 0,
      staffList: [],
    };
  }

  for (const s of staffMembers) {
    const bId = String(s.branch?._id || s.branch);
    const att = attendanceMap.get(String(s._id));
    const isPresent = Boolean(att && att.status === 'present');

    const staffRow = {
      id: s._id,
      code: s.employeeCode,
      name: s.name,
      designation: s.designation?.name || 'Staff',
      photo: s.photo || '',
      status: isPresent ? 'Present' : (att?.status || 'Not Marked'),
      checkIn: att?.checkInTime || '',
    };

    if (branchAttendance[bId]) {
      branchAttendance[bId].totalStaff += 1;
      if (isPresent) branchAttendance[bId].presentStaff += 1;
      branchAttendance[bId].staffList.push(staffRow);
    }
  }

  res.json({
    summary: {
      totalStaff: staffMembers.length,
      totalPresent: attendances.filter((a) => a.status === 'present').length,
    },
    branchWiseAttendance: Object.values(branchAttendance),
  });
}

// -----------------------------------------------------------------------------
// 9. SUPERVISOR SALARY SLIPS
// -----------------------------------------------------------------------------

export async function getSupervisorSalarySlips(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const query = { $or: [{ employee: emp._id }, { employeeCode: code }] };
  const slips = await Salary.find(query).sort({ month: -1 }).lean();

  const formatted = slips.map((s) => {
    const basicLine = (s.lines || []).find((l) => l.key === 'basic');
    const fuelLine = (s.lines || []).find((l) => l.key === 'fuel');
    const leaveLine = (s.lines || []).find((l) => l.key === 'leave');
    const pfLine = (s.lines || []).find((l) => l.key === 'pf');
    const esiLine = (s.lines || []).find((l) => l.key === 'esi');
    const advanceLine = (s.lines || []).find((l) => l.key === 'advance');
    const secLine = (s.lines || []).find((l) => l.key === 'security');

    const basic = (basicLine?.amountPaise || 0) / 100;
    const fuel = (fuelLine?.amountPaise || 0) / 100;
    const leaveDeduction = (leaveLine?.amountPaise || 0) / 100;
    const grossSalary = (s.grossPaise || s.earnedPaise || (basic + fuel) * 100) / 100;
    const totalEarnings = (s.totalEarningPaise || s.grossPaise || 0) / 100;
    const totalDeductions = (s.totalDeductionPaise || 0) / 100;
    const netSalary = (s.netPaise || (totalEarnings - totalDeductions)) / 100;

    return {
      id: s._id,
      month: s.month,
      year: s.month ? s.month.slice(0, 4) : new Date().getFullYear(),
      name: s.name || emp.name,
      designation: s.designation || 'Supervisor',
      branch: s.branchName || 'Area Office',
      basicSalary: basic || grossSalary,
      fuelAllowance: fuel,
      absentDeduction: leaveDeduction,
      pfDeduction: (pfLine?.amountPaise || 0) / 100,
      esiDeduction: (esiLine?.amountPaise || 0) / 100,
      advanceDeduction: (advanceLine?.amountPaise || 0) / 100,
      securityDeduction: (secLine?.amountPaise || s.securityCutPaise || 0) / 100,
      allowances: Math.max(0, totalEarnings - basic),
      deductions: totalDeductions,
      netSalary,
      daysInMonth: s.daysInMonth || 30,
      presentDays: s.presentDays || 0,
      absentDays: s.absentDays || 0,
      payableDays: s.payableDays ?? (s.presentDays || 30),
      status: s.status || 'Paid',
      paymentDate: s.paidOn || s.createdAt,
      lines: (s.lines || []).map((l) => ({
        key: l.key,
        label: l.label,
        side: l.side,
        amount: (l.amountPaise || 0) / 100,
      })),
    };
  });

  res.json({
    slips: formatted,
    items: formatted,
  });
}

// -----------------------------------------------------------------------------
// 10. ATTENDANCE: PERSONAL & TEAM-WISE (Items 18, 20, 21)
// -----------------------------------------------------------------------------

const nowIst = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).replace(/^24:/, '00:');
const fmt12h = (hhmm) => {
  const [hStr, mStr = '00'] = String(hhmm || '').split(':');
  const h = Number(hStr);
  if (!Number.isFinite(h)) return String(hhmm || '');
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${mStr} ${suffix}`;
};
const DAY_NAMES_IST = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const metresBetween = (a, b, c, d) => {
  const R = 6371000;
  const rad = (x) => (x * Math.PI) / 180;
  const h = Math.sin(rad(c - a) / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const locationsOf = (e) => {
  const list = (e.attendanceLocations || []).filter((l) => l && Number.isFinite(l.lat) && Number.isFinite(l.lng));
  if (list.length) return list.map((l) => ({ name: l.name || '', lat: l.lat, lng: l.lng, radius: l.radius || 500 }));
  const one = e.attendanceLocation;
  return one?.lat !== undefined && one?.lat !== null ? [{ name: '', lat: one.lat, lng: one.lng, radius: one.radius || 500 }] : [];
};

export async function markSupervisorFirstMeetingAttendance(req, res) {
  const code = req.user?.employeeCode;
  const { photo, location, pincode } = req.body || {};
  if (!photo) throw new HttpError(400, 'First meeting live photo upload is required');

  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false })
    .populate('branch')
    .populate('supervisedBranches');
  if (!emp) throw new HttpError(404, 'Supervisor record not found');

  const today = startOfToday();

  // 1. Prevent duplicate attendance punch in 1 day
  const existingMeeting = await FirstMeetingAttendance.findOne({ employeeCode: code, date: today });
  const existingAtt = await Attendance.findOne({ employee: emp._id, date: today });
  if (existingMeeting || (existingAtt && existingAtt.firstActivity)) {
    throw new HttpError(400, 'Attendance for today is already marked. Only 1 punch per day is permitted.');
  }

  // 2. Validate time window (including dayWise schedule) if set for this supervisor
  if (emp.attendanceTime) {
    const now = nowIst();
    const todayIndex = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })).getDay();
    const todayKey = DAY_NAMES_IST[todayIndex];
    if (emp.attendanceTime.dayWiseEnabled && emp.attendanceTime.dayWise?.[todayKey]) {
      const sched = emp.attendanceTime.dayWise[todayKey];
      if (sched.enabled === false) {
        throw new HttpError(422, `Attendance is disabled for ${todayKey.toUpperCase()} under your shift schedule.`);
      }
      if (sched.from && sched.to && (now < sched.from || now > sched.to)) {
        throw new HttpError(422, `Attendance can only be marked between ${fmt12h(sched.from)} and ${fmt12h(sched.to)} (current time is ${fmt12h(now)}).`);
      }
    } else if (emp.attendanceTime.from && emp.attendanceTime.to) {
      if (now < emp.attendanceTime.from || now > emp.attendanceTime.to) {
        throw new HttpError(422, `Attendance can only be marked between ${fmt12h(emp.attendanceTime.from)} and ${fmt12h(emp.attendanceTime.to)} (current time is ${fmt12h(now)}).`);
      }
    }
  }

  // Point 8 & 17: Pincode-wise attendance verification via Google Maps Location API + Branch Master / SupervisorVisit
  const cleanPin = String(pincode || location?.pincode || '').replace(/\D/g, '').slice(0, 6);
  const lat = Number(location?.lat);
  const lng = Number(location?.lng);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

  let livePincode = '';
  let liveAddress = '';
  if (mapsConfigured()) {
    if (!hasCoords) {
      throw new HttpError(422, 'Live GPS location is required for attendance verification. Please enable location permission and try again.');
    }
    const geo = await reverseGeocodeDetails(lat, lng);
    livePincode = geo.pincode || '';
    liveAddress = geo.address || '';
  } else if (hasCoords) {
    const geo = await reverseGeocodeDetails(lat, lng);
    livePincode = geo.pincode || '';
    liveAddress = geo.address || '';
  }

  const verifiedPin = livePincode || cleanPin;
  const nextDay = new Date(today.getTime() + 24 * 3600 * 1000);
  const todayVisit = await SupervisorVisit.findOne({
    supervisor: emp._id,
    visitDate: { $gte: today, $lt: nextDay },
    status: { $ne: 'cancelled' },
  }).populate('branch', 'code name city pincode').sort({ createdAt: -1 }).lean();

  let matchedBranch = todayVisit?.branch || emp.branch || null;
  let pincodeVerified = false;

  if (todayVisit) {
    const expectedPin = String(todayVisit.branch?.pincode || todayVisit.branchPincode || '').replace(/\D/g, '').slice(0, 6);
    if (expectedPin) {
      if (livePincode && livePincode !== expectedPin) {
        throw new HttpError(
          422,
          `Today you are scheduled at ${todayVisit.branchName || todayVisit.branchCode} (Pincode ${expectedPin}), but your live GPS location is at Pincode ${livePincode}${liveAddress ? ` (${liveAddress})` : ''}. Attendance can only be marked from the scheduled visit branch.`
        );
      }
      if (!livePincode && cleanPin !== expectedPin) {
        throw new HttpError(422, `Today you are scheduled at ${todayVisit.branchName || todayVisit.branchCode}. Attendance can only be marked with branch pincode ${expectedPin}.`);
      }
      pincodeVerified = true;
    } else if (verifiedPin.length === 6) {
      pincodeVerified = true;
    }
  } else {
    const candidateBranches = [emp.branch, ...(emp.supervisedBranches || [])].filter(Boolean);
    const allowedMap = new Map();
    for (const br of candidateBranches) {
      const bp = String(br.pincode || '').replace(/\D/g, '').slice(0, 6);
      if (bp) allowedMap.set(bp, br);
    }
    if (allowedMap.size > 0) {
      if (verifiedPin.length === 6 && allowedMap.has(verifiedPin)) {
        matchedBranch = allowedMap.get(verifiedPin);
        pincodeVerified = true;
      } else if (livePincode) {
        throw new HttpError(
          422,
          `Your live GPS location (Pincode ${livePincode}${liveAddress ? `, ${liveAddress}` : ''}) does not match your assigned branch pincode (${[...allowedMap.keys()].join(', ')}).`
        );
      } else if (cleanPin.length === 6) {
        throw new HttpError(422, `Pincode ${cleanPin} does not match your assigned branch pincode (${[...allowedMap.keys()].join(', ')}).`);
      }
    } else if (verifiedPin.length === 6) {
      const branchMatch = await Branch.findOne({ pincode: verifiedPin, isActive: true }).lean();
      if (branchMatch) {
        matchedBranch = branchMatch;
        pincodeVerified = true;
      }
    }
  }

  // 3. Validate geofence location radius if places are configured and pincode is not already verified
  const places = locationsOf(emp);
  if (places.length && !pincodeVerified) {
    if (!hasCoords) {
      throw new HttpError(422, 'GPS location coordinates or valid 6-digit branch Pincode is required for attendance verification.');
    }
    const measured = places.map((p) => ({ ...p, distance: Math.round(metresBetween(p.lat, p.lng, lat, lng)) })).sort((a, b) => a.distance - b.distance);
    const nearest = measured[0];
    if (measured.every((p) => p.distance > (p.radius || 500))) {
      throw new HttpError(422, `You are ${nearest.distance}m away from ${nearest.name || 'attendance location'}. Please mark attendance from your assigned branch or enter branch pincode.`);
    }
  }

  const resolvedLocation = {
    ...(location || {}),
    ...(hasCoords ? { lat, lng } : {}),
    pincode: verifiedPin || matchedBranch?.pincode || emp.branch?.pincode || '',
    address: liveAddress || location?.address || (verifiedPin ? `Pincode: ${verifiedPin}` : ''),
  };

  const meetingRecord = await FirstMeetingAttendance.create({
    employeeCode: code,
    employeeName: emp.name,
    branch: matchedBranch?._id || matchedBranch || emp.branch?._id || emp.branch,
    date: today,
    photo,
    location: resolvedLocation,
    status: 'present',
  });

  await Attendance.findOneAndUpdate(
    { employee: emp._id, date: today },
    {
      employee: emp._id,
      date: today,
      status: 'present',
      source: 'app',
      presentBranch: matchedBranch?._id || matchedBranch || emp.branch?._id || emp.branch,
      lat: hasCoords ? lat : location?.lat,
      lng: hasCoords ? lng : location?.lng,
      firstActivity: new Date(),
      lastActivity: new Date(),
      remark: verifiedPin
        ? `Supervisor attendance marked with Pincode ${verifiedPin}${matchedBranch?.code ? ` (${matchedBranch.code})` : ''}${liveAddress ? ` — ${liveAddress}` : ''}`
        : 'Supervisor first meeting marked with photo in app',
    },
    { upsert: true }
  );

  res.status(201).json({
    success: true,
    message: verifiedPin ? `Attendance marked successfully for Pincode ${verifiedPin}!` : 'First meeting attendance marked successfully with live photo!',
    item: meetingRecord,
  });
}

export async function getPersonalAttendance(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false }).populate('branch', 'code name pincode');
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const today = startOfToday();
  const nextDay = new Date(today.getTime() + 24 * 3600 * 1000);
  const [history, todayVisit] = await Promise.all([
    Attendance.find({ employee: emp._id }).sort({ date: -1 }).limit(90),
    SupervisorVisit.findOne({
      supervisor: emp._id,
      visitDate: { $gte: today, $lt: nextDay },
      status: { $ne: 'cancelled' },
    }).populate('branch', 'code name pincode').sort({ createdAt: -1 }).lean(),
  ]);

  res.json({
    mapsConfigured: mapsConfigured(),
    todayVisit: todayVisit ? {
      branchCode: todayVisit.branch?.code || todayVisit.branchCode || '',
      branchName: todayVisit.branch?.name || todayVisit.branchName || '',
      branchPincode: String(todayVisit.branch?.pincode || todayVisit.branchPincode || '').replace(/\D/g, '').slice(0, 6),
    } : null,
    homeBranch: emp.branch ? {
      code: emp.branch.code || '',
      name: emp.branch.name || '',
      pincode: String(emp.branch.pincode || '').replace(/\D/g, '').slice(0, 6),
    } : null,
    attendance: history.map((a) => ({
      id: a._id,
      date: a.date ? a.date.toISOString().slice(0, 10) : '',
      status: a.status || 'present',
      checkInTime: a.checkInTime || '',
      checkOutTime: a.checkOutTime || '',
    })),
  });
}

export async function getTeamAttendance(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const { date } = req.query;
  const parsedTarget = date ? new Date(date) : new Date();
  const targetDate = Number.isNaN(parsedTarget.getTime()) ? new Date() : parsedTarget;
  const startOfDay = new Date(new Date(targetDate).setHours(0, 0, 0, 0));
  const endOfDay = new Date(new Date(targetDate).setHours(23, 59, 59, 999));

  const staffList = await Employee.find({
    branch: { $in: branchIds },
    isDeleted: false,
    status: 'active',
    isBlocked: { $ne: true },
  })
    .populate('branch', 'code name')
    .populate('designation', 'name');

  const attendances = await Attendance.find({
    employee: { $in: staffList.map((s) => s._id) },
    date: { $gte: startOfDay, $lte: endOfDay },
  });

  const attMap = new Map();
  attendances.forEach((a) => attMap.set(String(a.employee), a));

  res.json({
    date: startOfDay.toISOString().slice(0, 10),
    records: staffList.map((s) => {
      const att = attMap.get(String(s._id));
      return {
        id: s._id,
        code: s.employeeCode,
        name: s.name,
        designation: s.designation?.name || 'Staff',
        branchName: s.branch?.name || '',
        status: att?.status || 'Not Marked',
        checkIn: att?.checkInTime || '—',
      };
    }),
  });
}

// -----------------------------------------------------------------------------
// 11. TEAM-WISE CENTER VISIT REQUESTS / LOGS (Item 22)
// -----------------------------------------------------------------------------

export async function getTeamCenterVisits(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const hierarchy = await resolveSupervisorHierarchy(emp);
  const branchIds = hierarchy.branchIds;
  const staffCodes = hierarchy.subordinateCodes;
  const visits = (branchIds.length || staffCodes.length)
    ? await CenterVisit.find({
        $or: [
          ...(branchIds.length ? [{ branch: { $in: branchIds } }] : []),
          ...(staffCodes.length ? [{ employeeCode: { $in: staffCodes } }] : []),
        ],
      })
        .populate('branch', 'code name')
        .sort({ createdAt: -1 })
        .limit(100)
    : [];

  res.json({ visits });
}

export async function updateCenterVisitStatus(req, res) {
  const { id } = req.params;
  const { status, remark = '' } = req.body || {};
  if (!['done', 'not_done', 'cancelled'].includes(status)) {
    throw new HttpError(400, 'Status must be done, not_done, or cancelled');
  }

  if (!mongoose.isValidObjectId(id)) throw new HttpError(400, 'Invalid visit ID');
  const visit = await CenterVisit.findById(id);
  if (!visit) throw new HttpError(404, 'Center visit record not found');

  visit.status = status;
  if (remark) {
    visit.notes = (visit.notes ? `${visit.notes} | ` : '') + `[Status Update: ${status.toUpperCase()}] ${remark}`;
  }
  await visit.save();

  // Sync status to Admin's CenterSurvey so Admin New Center Survey Report updates immediately
  try {
    const surveyStatus = status === 'done' ? 'approved' : status === 'cancelled' ? 'rejected' : 'under_review';
    const byCode = req.user?.employeeCode || 'SUP';
    const statusLabel = status === 'not_done' ? 'NOT Done' : status === 'cancelled' ? 'Cancelled' : 'Done';
    const noteText = `[Supervisor ${statusLabel}]${remark ? ` ${remark}` : ''}`;
    const survey = await CenterSurvey.findOne({
      isDeleted: false,
      centerName: new RegExp(`^${String(visit.centerName || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      ...(visit.employeeCode ? { surveyedByCode: new RegExp(`^${String(visit.employeeCode).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') } : {}),
    });
    if (survey) {
      survey.status = surveyStatus;
      survey.remark = visit.notes || noteText;
      survey.statusHistory.push({ status: surveyStatus, remark: noteText, byCode, at: new Date() });
      await survey.save();
    }
  } catch (syncErr) {
    console.warn('Failed to sync CenterVisit status to CenterSurvey:', syncErr.message);
  }

  res.json({
    status: 'ok',
    visitId: visit._id,
    newStatus: status,
    message: `Center visit marked as ${status === 'not_done' ? 'NOT Done' : status === 'cancelled' ? 'Cancelled' : 'Done'}`,
  });
}

// -----------------------------------------------------------------------------
// 12. LEAVE APPROVAL WITH REJECT DATE & PERMISSION (Item 23)
// -----------------------------------------------------------------------------

export async function getStaffLeaves(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const leaves = await Leave.find({ branch: { $in: branchIds } })
    .populate('employee', 'name employeeCode mobile designation photo joiningDate')
    .populate('branch', 'code name')
    .sort({ createdAt: -1 })
    .lean();

  const empDocs = [];
  const seenEmp = new Set();
  for (const l of leaves) {
    if (l.employee?._id && !seenEmp.has(String(l.employee._id))) {
      seenEmp.add(String(l.employee._id));
      empDocs.push(l.employee);
    }
  }
  const balMap = empDocs.length ? await elBalances(empDocs) : new Map();

  const enriched = leaves.map((l) => {
    const rawBal = l.employee?._id ? balMap.get(String(l.employee._id)) : null;
    if (!rawBal) return l;
    const isThisPendingEl = l.status === 'pending' && ['earned', 'el'].includes(String(l.type || '').toLowerCase());
    const alreadyCounted = isThisPendingEl ? Number(l.days || 0) : 0;
    const usedWithoutThis = Math.max(0, (rawBal.used || 0) - alreadyCounted);
    const effectiveAvailable = Math.max(0, (rawBal.opening || 0) + (rawBal.earned || 0) - usedWithoutThis);
    return {
      ...l,
      elBalance: {
        financialYear: rawBal.financialYear,
        opening: rawBal.opening || 0,
        earned: rawBal.earned || 0,
        used: usedWithoutThis,
        available: effectiveAvailable,
      },
    };
  });

  res.json({ leaves: enriched });
}

export async function decideStaffLeave(req, res) {
  const code = req.user?.employeeCode;
  const { id } = req.params;
  const { action, rejectReason, remark, fromDate, toDate, from, to, days, decisionDate, rejectDate, leaveType, type } = req.body || {};

  if (!['approved', 'rejected'].includes(action)) {
    throw new HttpError(400, "Action must be 'approved' or 'rejected'");
  }

  if (!mongoose.isValidObjectId(id)) throw new HttpError(400, 'Invalid leave ID');
  const leave = await Leave.findById(id);
  if (!leave) throw new HttpError(404, 'Leave request not found');

  const originalStatus = leave.status;
  const originalType = String(leave.type || '').toLowerCase();
  const originalDays = Number(leave.days || 0);

  const resolvedType = String(leaveType || type || '').toLowerCase().trim();
  if (['casual', 'sick', 'earned', 'other'].includes(resolvedType)) {
    leave.type = resolvedType;
  }

  // Point 10: Allow supervisor to edit leave dates upon decision
  const resolvedFrom = fromDate || from;
  const resolvedTo = toDate || to;
  if (resolvedFrom) leave.from = new Date(resolvedFrom);
  if (resolvedTo) leave.to = new Date(resolvedTo);
  if (days && Number(days) > 0) {
    leave.days = Number(days);
  } else if (leave.from && leave.to) {
    const diffDays = Math.max(1, Math.round((new Date(leave.to) - new Date(leave.from)) / (24 * 60 * 60 * 1000)) + 1);
    leave.days = diffDays;
  }

  // Enforce EL balance check when approving Earned Leave (EL)
  if (action === 'approved' && ['earned', 'el'].includes(String(leave.type || '').toLowerCase())) {
    const targetEmp = (leave.employee ? await Employee.findById(leave.employee).select('joiningDate').lean() : null)
      || (leave.employeeCode ? await Employee.findOne({ employeeCode: leave.employeeCode, isDeleted: false }).select('joiningDate').lean() : null);
    if (!targetEmp) {
      throw new HttpError(400, 'Employee record not found to verify Earned Leave balance.');
    }
    const bal = await elBalance(targetEmp);
    const alreadyCounted = originalStatus === 'pending' && ['earned', 'el'].includes(originalType) ? originalDays : 0;
    const usedWithoutThisLeave = Math.max(0, (bal.used || 0) - alreadyCounted);
    const effectiveAvailable = Math.max(0, (bal.opening || 0) + (bal.earned || 0) - usedWithoutThisLeave);
    if (Number(leave.days || 0) > effectiveAvailable) {
      throw new HttpError(
        422,
        `Cannot approve ${leave.days} day(s) of Earned Leave. Available EL balance is only ${effectiveAvailable} day(s) (Carried: ${bal.opening}, Earned: ${bal.earned}, Used: ${usedWithoutThisLeave}).`
      );
    }
  }

  leave.status = action;
  leave.decidedByCode = code;
  leave.decidedAt = decisionDate ? new Date(decisionDate) : rejectDate ? new Date(rejectDate) : new Date();

  if (action === 'rejected') {
    leave.rejectReason = rejectReason || remark || 'Rejected by Supervisor';
  } else {
    leave.decisionRemark = remark || 'Approved by Supervisor';
  }

  await leave.save();

  // Notify employee of leave decision and updated dates
  notifyEmployee(
    leave.employee,
    `Leave Application ${action.toUpperCase()}`,
    `Your leave application from ${leave.from ? new Date(leave.from).toISOString().slice(0, 10) : ''} to ${leave.to ? new Date(leave.to).toISOString().slice(0, 10) : ''} (${leave.days} day${leave.days === 1 ? '' : 's'}) has been ${action} by Supervisor ${code}.`
  ).catch(() => {});

  res.json({
    status: 'ok',
    message: `Leave request has been ${action} successfully.`,
    leave,
  });
}

// -----------------------------------------------------------------------------
// 13. COMPLAINTS: SUBMIT & BRANCH/EMPLOYEE REPORT (Item 24)
// -----------------------------------------------------------------------------

export async function submitSupervisorComplaint(req, res) {
  const code = req.user?.employeeCode;
  const { branchId, category = 'other', description, callerName, callerMobile, photo } = req.body || {};

  if (!description) throw new HttpError(400, 'Complaint description is required');

  const complaintNo = await generateCode('complaint').catch(() => `CMP${Date.now().toString().slice(-6)}`);
  const doc = await Complaint.create({
    complaintNo,
    date: new Date(),
    branch: branchId || req.user?.branchId,
    callerName: callerName || req.user?.name || 'Supervisor',
    callerMobile: callerMobile || req.user?.mobile || '',
    category,
    description,
    photo: photo || '',
    enteredByCode: code,
    status: 'open',
  });

  res.status(201).json({ status: 'ok', message: 'Complaint submitted successfully', complaint: doc });
}

export async function getComplaintsReport(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const complaints = await Complaint.find({ branch: { $in: branchIds } })
    .populate('branch', 'code name')
    .sort({ createdAt: -1 });

  res.json({ complaints });
}

// -----------------------------------------------------------------------------
// 14. RESIGNATION: SUBMIT & STAFF REPORT (Item 25)
// -----------------------------------------------------------------------------

export async function submitSupervisorResignation(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const { lastWorkingDate, reason } = req.body || {};
  if (!lastWorkingDate || !reason) throw new HttpError(400, 'Last working date and reason are required');

  const doc = await Resignation.create({
    employee: emp._id,
    employeeCode: emp.employeeCode,
    employeeName: emp.name,
    branch: emp.branch,
    appliedOn: new Date(),
    lastWorkingDate: new Date(lastWorkingDate),
    reason,
    appliedByCode: code,
    status: 'pending',
  });

  res.status(201).json({ status: 'ok', message: 'Resignation submitted successfully', resignation: doc });
}

export async function getResignationsReport(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const resignations = await Resignation.find({ branch: { $in: branchIds } })
    .populate('employee', 'name employeeCode designation mobile photo')
    .populate('branch', 'code name')
    .sort({ createdAt: -1 });

  res.json({ resignations });
}

// -----------------------------------------------------------------------------
// 15. REPORT BRANCH TRANSFER REQUEST (Item 26)
// -----------------------------------------------------------------------------

export async function getBranchTransferReport(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const [transfers, allBranches, staff] = await Promise.all([
    EmployeeChange.find({
      kind: 'transfer',
      $or: [{ fromBranch: { $in: branchIds } }, { toBranch: { $in: branchIds } }],
    })
      .populate('employee', 'name employeeCode designation mobile')
      .populate('fromBranch', 'code name')
      .populate('toBranch', 'code name')
      .sort({ createdAt: -1 }),
    Branch.find({ isActive: true }).select('code name city').sort({ name: 1 }).lean(),
    getSupervisedEmployees(emp, req.user),
  ]);

  res.json({
    transfers,
    branches: allBranches,
    staff: staff.map((s) => ({
      id: s._id,
      code: s.employeeCode,
      name: s.name,
      branchId: s.branch?._id || s.branch,
      branchName: s.branch?.name || '',
    })),
  });
}

export async function decideBranchTransfer(req, res) {
  const code = req.user?.employeeCode;
  const { id } = req.params;
  const { action, remark, rejectReason } = req.body || {};
  if (!['approved', 'rejected'].includes(action)) {
    throw new HttpError(400, "Action must be 'approved' or 'rejected'");
  }
  const transfer = await EmployeeChange.findOne({ _id: id, kind: 'transfer' });
  if (!transfer) throw new HttpError(404, 'Branch transfer request not found');

  transfer.status = action;
  transfer.decidedByCode = code;
  transfer.decidedAt = new Date();
  if (action === 'rejected') {
    transfer.rejectReason = rejectReason || remark || 'Rejected by Supervisor';
  } else {
    transfer.remark = remark || transfer.remark || 'Approved by Supervisor';
    if (transfer.toBranch && transfer.employee) {
      await Employee.findByIdAndUpdate(transfer.employee, { branch: transfer.toBranch });
    }
  }
  await transfer.save();
  res.json({ status: 'ok', message: `Branch transfer ${action} successfully`, transfer });
}

export async function requestStaffBranchTransfer(req, res) {
  const code = req.user?.employeeCode;
  const { employeeId, toBranchId, effectiveDate, reason } = req.body || {};
  if (!employeeId || !toBranchId) {
    throw new HttpError(400, 'Staff member and Target Branch are required');
  }
  if (!mongoose.isValidObjectId(employeeId) || !mongoose.isValidObjectId(toBranchId)) {
    throw new HttpError(400, 'Invalid staff or branch ID');
  }
  const [targetEmp, toBranch] = await Promise.all([
    Employee.findById(employeeId).populate('branch', 'code name').populate('designation', 'name'),
    Branch.findById(toBranchId).select('code name'),
  ]);
  if (!targetEmp) throw new HttpError(404, 'Staff member not found');
  if (!toBranch) throw new HttpError(404, 'Target branch not found');

  const letterNo = await generateCode('transferLetter').catch(() => `TRF${Date.now().toString().slice(-6)}`);
  const doc = await EmployeeChange.create({
    letterNo,
    kind: 'transfer',
    employee: targetEmp._id,
    employeeCode: targetEmp.employeeCode,
    employeeName: targetEmp.name,
    effectiveDate: effectiveDate ? new Date(effectiveDate) : new Date(),
    fromBranch: targetEmp.branch?._id || targetEmp.branch || null,
    toBranch: toBranch._id,
    fromBranchName: targetEmp.branch?.name || '',
    toBranchName: toBranch.name,
    fromDesignation: targetEmp.designation?.name || '',
    toDesignation: targetEmp.designation?.name || '',
    remark: reason || `Transfer requested by Supervisor ${code}`,
    status: 'pending',
    byCode: code,
  });

  res.status(201).json({ status: 'ok', message: `Transfer request to ${toBranch.name} submitted`, transfer: doc });
}

// -----------------------------------------------------------------------------
// 16. REPORT PRODUCT SELL (Item 27)
// -----------------------------------------------------------------------------

export async function getProductSalesReport(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const [branches, sales] = await Promise.all([
    Branch.find({ _id: { $in: branchIds } }).select('code name').lean(),
    ProductSaleOrder.find({ branch: { $in: branchIds } })
      .populate('branch', 'code name')
      .sort({ createdAt: -1 }),
  ]);

  const isActualSold = (s) => s.status === 'completed' || s.status === 'approved';
  const isBooking = (s) => !['completed', 'approved', 'cancelled', 'rejected'].includes(s.status);

  const actualSales = sales.filter(isActualSold);
  const bookings = sales.filter(isBooking);
  const actualSoldAmount = actualSales.reduce((acc, s) => acc + (s.totalAmount || 0), 0);
  const actualSoldUnits = actualSales.reduce((acc, s) => acc + (s.quantity || 0), 0);
  const bookingAmount = bookings.reduce((acc, s) => acc + (s.totalAmount || 0), 0);
  const bookingUnits = bookings.reduce((acc, s) => acc + (s.quantity || 0), 0);
  const totalAmount = sales.reduce((acc, s) => acc + (s.totalAmount || 0), 0);
  const totalUnits = sales.reduce((acc, s) => acc + (s.quantity || 0), 0);

  const branchMap = {};
  for (const b of branches) {
    branchMap[String(b._id)] = {
      branchId: b._id,
      branchCode: b.code,
      branchName: b.name,
      actualSoldOrders: 0,
      actualSoldUnits: 0,
      actualSoldAmount: 0,
      bookingOrders: 0,
      bookingUnits: 0,
      bookingAmount: 0,
      totalOrders: 0,
      totalUnits: 0,
      totalAmount: 0,
    };
  }
  for (const s of sales) {
    const bId = String(s.branch?._id || s.branch || '');
    if (!branchMap[bId]) {
      branchMap[bId] = {
        branchId: bId,
        branchCode: s.branch?.code || '',
        branchName: s.branch?.name || 'Branch',
        actualSoldOrders: 0,
        actualSoldUnits: 0,
        actualSoldAmount: 0,
        bookingOrders: 0,
        bookingUnits: 0,
        bookingAmount: 0,
        totalOrders: 0,
        totalUnits: 0,
        totalAmount: 0,
      };
    }
    const row = branchMap[bId];
    const qty = Number(s.quantity || 1);
    const amt = Number(s.totalAmount || 0);
    row.totalOrders += 1;
    row.totalUnits += qty;
    row.totalAmount += amt;
    if (isActualSold(s)) {
      row.actualSoldOrders += 1;
      row.actualSoldUnits += qty;
      row.actualSoldAmount += amt;
    } else if (isBooking(s)) {
      row.bookingOrders += 1;
      row.bookingUnits += qty;
      row.bookingAmount += amt;
    }
  }

  res.json({
    summary: {
      actualSoldAmount,
      actualSoldUnits,
      actualSoldOrders: actualSales.length,
      bookingAmount,
      bookingUnits,
      totalAmount,
      totalUnits,
      totalOrders: sales.length,
      pendingOrders: bookings.length,
    },
    branchWise: Object.values(branchMap),
    sales,
  });
}

// -----------------------------------------------------------------------------
// 17. STAFF RATING (Item 28 - Admin and Staff ko show hoga)
// -----------------------------------------------------------------------------

export async function rateStaffMember(req, res) {
  const supervisorCode = req.user?.employeeCode;
  const targetCode = cleanStr(req.body?.targetEmployeeCode).toUpperCase();
  const stars = Number(req.body?.stars);
  const review = cleanStr(req.body?.review);

  if (!stars || stars < 1 || stars > 5) throw new HttpError(400, 'Rating must be between 1 and 5 stars');
  const targetEmp = await Employee.findOne({ employeeCode: targetCode, isDeleted: false });
  if (!targetEmp) throw new HttpError(404, 'Employee not found');

  let mpinDoc = await EmployeeMpin.findOne({ employeeCode: targetCode });
  if (!mpinDoc) {
    mpinDoc = await EmployeeMpin.create({
      employeeCode: targetCode,
      mpinHash: await EmployeeMpin.hashMpin('1234'),
    });
  }

  const supervisor = await Employee.findOne({ employeeCode: supervisorCode });
  mpinDoc.ratings.unshift({
    stars,
    review,
    supervisorCode,
    supervisorName: supervisor?.name || supervisorCode,
    date: new Date(),
  });

  const total = mpinDoc.ratings.reduce((sum, r) => sum + r.stars, 0);
  mpinDoc.averageRating = Math.round((total / mpinDoc.ratings.length) * 10) / 10;
  await mpinDoc.save();

  // Also save averageRating and rating entry on targetEmp model for Admin HR & Staff App visibility
  targetEmp.averageRating = mpinDoc.averageRating;
  if (!Array.isArray(targetEmp.ratings)) targetEmp.ratings = [];
  targetEmp.ratings.unshift({
    stars,
    review,
    supervisorCode,
    supervisorName: supervisor?.name || supervisorCode,
    date: new Date(),
  });
  await targetEmp.save();

  res.json({
    status: 'ok',
    message: `Rating of ${stars} stars submitted for ${targetEmp.name}!`,
    averageRating: mpinDoc.averageRating,
  });
}

export async function getStaffRatingsList(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  // Point 11: Strictly exclude the supervisor themselves so their own name doesn't appear
  const staff = await Employee.find({
    branch: { $in: branchIds },
    employeeCode: { $ne: code },
    _id: { $ne: emp._id },
    isDeleted: false,
    status: 'active',
  })
    .populate('branch', 'code name')
    .populate('designation', 'name');

  const mpins = await EmployeeMpin.find({ employeeCode: { $in: staff.map((s) => s.employeeCode) } });
  const mpinMap = new Map();
  mpins.forEach((m) => mpinMap.set(m.employeeCode, m));

  res.json({
    staff: staff.map((s) => {
      const doc = mpinMap.get(s.employeeCode);
      const avg = s.averageRating || doc?.averageRating || 5;
      const allRatings = (s.ratings?.length ? s.ratings : doc?.ratings) || [];
      return {
        id: s._id,
        code: s.employeeCode,
        name: s.name,
        designation: s.designation?.name || 'Field Officer',
        branchName: s.branch?.name || '',
        photo: s.photo || '',
        averageRating: avg,
        ratings: allRatings,
      };
    }),
  });
}

// -----------------------------------------------------------------------------
// 18. CENTER VISIT REPORT WITH AUTO LOCATION & PHOTO (Item 29)
// -----------------------------------------------------------------------------

export async function recordSupervisorCenterVisit(req, res) {
  const code = req.user?.employeeCode;
  const { centerName, groupName, contactName, contactNumber, image, location, notes } = req.body || {};

  if (!centerName) throw new HttpError(400, 'Center name is required');

  const emp = await Employee.findOne({
    $or: [
      ...(code ? [{ employeeCode: new RegExp(`^${code}$`, 'i') }] : []),
      ...(req.user?._id ? [{ user: req.user._id }] : []),
    ],
  });
  let targetBranch = emp?.branch || req.user?.branch || req.user?.branchId || (req.user?.branches && req.user.branches[0]);
  if (!targetBranch) {
    const firstBranch = await Branch.findOne({ isDeleted: false }).select('_id').lean();
    targetBranch = firstBranch?._id;
  }
  const visit = await CenterVisit.create({
    employeeCode: code || emp?.employeeCode || 'SUP',
    employeeName: emp?.name || req.user?.name || 'Supervisor',
    branch: targetBranch,
    centerName,
    contactName: contactName || groupName || 'Center Group',
    contactNumber: contactNumber || '—',
    image: image || '',
    location: location || { lat: 0, lng: 0, address: 'Captured via App GPS' },
    visitDate: new Date(),
    notes: notes || '',
  });

  if (targetBranch) {
    try {
      const surveyNo = await generateCode('centerSurvey').catch(() => `SRV${Date.now().toString().slice(-8)}`);
      await CenterSurvey.create({
        surveyNo,
        branch: targetBranch,
        centerName: centerName.trim(),
        leaderName: contactName || groupName || 'Center Group',
        leaderMobile: contactNumber || '9876543210',
        area: location?.address || '',
        surveyDate: new Date(),
        remark: notes || 'Supervisor Center Visit Report',
        status: 'surveyed',
        surveyedByCode: code || emp?.employeeCode || '',
        statusHistory: [{ status: 'surveyed', remark: 'Supervisor Center Visit via App', byCode: code || emp?.employeeCode || '', at: new Date() }],
      });
    } catch (err) {
      console.warn('Failed to sync to CenterSurvey:', err.message);
    }
  }

  res.status(201).json({ status: 'ok', message: 'Center visit report submitted successfully!', visit });
}

// -----------------------------------------------------------------------------
// 19. EMPLOYEE REQUISITION (Item 30 - Branch name, designation, count, reason, experience)
// -----------------------------------------------------------------------------

export async function submitStaffRequisition(req, res) {
  const code = req.user?.employeeCode;
  const { branchId, designation, count, reason, experience } = req.body || {};

  if (!branchId) throw new HttpError(400, 'Branch is required');
  if (!count || Number(count) < 1) throw new HttpError(400, 'Please enter number of employees needed');
  if (!reason) throw new HttpError(400, 'Reason for hiring is required');

  const reqNo = await generateCode('requirement').catch(() => `REQ${Date.now().toString().slice(-6)}`);
  const doc = await Requirement.create({
    reqNo,
    branch: branchId,
    count: Number(count),
    reason: `${reason}${experience ? ` (Experience Required: ${experience})` : ''}`,
    expectedTime: experience || 'Immediate',
    requestedByCode: code,
    status: 'pending',
  });

  res.status(201).json({
    status: 'ok',
    message: 'Employee requisition submitted to Admin/HR successfully!',
    requisition: doc,
  });
}

export async function listStaffRequisitions(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const requisitions = await Requirement.find({ branch: { $in: branchIds } })
    .populate('branch', 'code name city')
    .sort({ createdAt: -1 });

  res.json({ requisitions });
}

// -----------------------------------------------------------------------------
// 20. SUPERVISED STAFF LIST & FULL DOSSIER (Handwritten Sheet: Point 1)
// "Employee ka All data supervisor pe show ho. Jiss Supervisor ka mail id ya
// employee code jis jis employee k sath attached hoga wahi wahi employee ka All data"
// -----------------------------------------------------------------------------

export async function getSupervisedEmployeesList(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const staff = await getSupervisedEmployees(emp, req.user);
  res.json({
    total: staff.length,
    staff: staff.map((s) => ({
      id: s._id,
      code: s.employeeCode,
      name: s.name,
      designation: s.designation?.name || 'Field Officer',
      branch: s.branch ? { id: s.branch._id, code: s.branch.code, name: s.branch.name } : null,
      mobile: s.mobile || '',
      email: s.email || '',
      photo: s.photo || '',
      averageRating: s.averageRating || 5,
      status: s.status,
    })),
  });
}

export async function getEmployeeFullDossier(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) throw new HttpError(400, 'Invalid employee ID');
  const emp = await Employee.findById(id)
    .populate('branch', 'code name city pincode')
    .populate('department', 'name')
    .populate('designation', 'name');
  if (!emp) throw new HttpError(404, 'Employee record not found');

  // 1. Recent Attendance (Last 30 records)
  const attendance = await Attendance.find({ employee: emp._id })
    .sort({ date: -1 })
    .limit(30)
    .lean();

  // 2. Assigned Tasks (Pending and Completed)
  const tasks = await Task.find({
    $or: [{ assignedTo: emp._id }, { assignedToCode: emp.employeeCode }],
  })
    .sort({ dueDate: 1 })
    .lean();

  // 3. Center Visits
  const visits = await CenterVisit.find({ employeeCode: emp.employeeCode })
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();

  // 4. Leaves
  const leaves = await Leave.find({
    $or: [{ employee: emp._id }, { employeeCode: emp.employeeCode }],
  })
    .sort({ createdAt: -1 })
    .limit(10)
    .lean();

  // 5. Ratings
  const mpinDoc = await EmployeeMpin.findOne({ employeeCode: emp.employeeCode });

  // 6. Today's collections
  const todayStart = new Date(new Date().setHours(0, 0, 0, 0));
  const todayEnd = new Date(new Date().setHours(23, 59, 59, 999));
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const [todayCollections, monthCollections, newMembersCount, salarySlips] = await Promise.all([
    EmiPayment.find({
      $or: [{ employeeCode: emp.employeeCode }, { collectedByCode: emp.employeeCode }],
      status: 'paid',
      paidOn: { $gte: todayStart, $lte: todayEnd },
    }).lean(),
    EmiPayment.find({
      $or: [{ employeeCode: emp.employeeCode }, { collectedByCode: emp.employeeCode }],
      status: 'paid',
      paidOn: { $gte: monthStart },
    }).select('amountPaise').lean(),
    Member.countDocuments({
      $or: [{ employeeCode: emp.employeeCode }, { createdByCode: emp.employeeCode }],
      createdAt: { $gte: monthStart },
    }),
    Salary.find({ employee: emp._id }).sort({ month: -1 }).limit(3).lean(),
  ]);

  const totalCollectedToday = todayCollections.reduce((acc, c) => acc + (c.amountPaise || 0) / 100, 0);
  const monthCollectedAmount = monthCollections.reduce((acc, c) => acc + (c.amountPaise || 0) / 100, 0);

  res.json({
    employee: {
      id: emp._id,
      code: emp.employeeCode,
      name: emp.name,
      designation: emp.designation?.name || 'Field Officer',
      department: emp.department?.name || 'Operations',
      branch: emp.branch ? `${emp.branch.code} — ${emp.branch.name}` : '',
      mobile: emp.mobile || '',
      email: emp.email || '',
      joiningDate: emp.joiningDate ? emp.joiningDate.toISOString().slice(0, 10) : '',
      photo: emp.photo || '',
      averageRating: mpinDoc?.averageRating || emp.averageRating || 5,
      ratings: mpinDoc?.ratings || [],
    },
    performance: {
      todayCollectedAmount: Math.round(totalCollectedToday),
      todayReceiptsCount: todayCollections.length,
      monthCollectedAmount: Math.round(monthCollectedAmount),
      monthNewMembersCount: newMembersCount,
      pendingTasksCount: tasks.filter((t) => t.status === 'open' || t.status === 'in_progress').length,
    },
    attendance: attendance.map((a) => ({
      id: a._id,
      date: a.date ? a.date.toISOString().slice(0, 10) : '',
      status: a.status || 'present',
      checkInTime: a.checkInTime || '—',
    })),
    tasks,
    visits,
    leaves,
    salarySlips: salarySlips.map((s) => ({
      id: s._id,
      month: s.month,
      netPay: Math.round((s.netPayPaise || 0) / 100),
      status: s.status || 'generated',
    })),
  });
}

// -----------------------------------------------------------------------------
// 21. SUPERVISOR LIVE NOTIFICATIONS (Handwritten Sheet: Point 2)
// "Notification aayega dekhne ke baad jayega"
// -----------------------------------------------------------------------------

export async function getSupervisorNotifications(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const staff = await getSupervisedEmployees(emp, req.user);
  const staffIds = staff.map((s) => s._id);
  const staffCodes = staff.map((s) => s.employeeCode);

  const notifications = [];

  // 0. Broadcast / Admin Bulk Notifications for this Supervisor
  const userIds = [req.user?._id, emp.user].filter(Boolean);
  if (userIds.length) {
    const broadcasts = await UserNotification.find({ user: { $in: userIds } }).sort({ createdAt: -1 }).limit(10).lean();
    broadcasts.forEach((b) => {
      notifications.push({
        id: `broadcast_${b._id}`,
        type: 'broadcast',
        title: b.title || 'Announcement',
        message: b.message || '',
        link: '/supervisor',
        priority: b.readAt ? 'low' : 'high',
        createdAt: b.createdAt,
      });
    });
  }

  // 1. Pending Leaves from supervised staff
  const pendingLeaves = await Leave.find({
    $or: [{ branch: { $in: branchIds } }, { employee: { $in: staffIds } }],
    status: 'pending',
  })
    .populate('employee', 'name employeeCode')
    .sort({ createdAt: -1 })
    .limit(5);

  pendingLeaves.forEach((l) => {
    notifications.push({
      id: `leave_${l._id}`,
      type: 'leave',
      title: 'Pending Leave Request',
      message: `${l.employee?.name || l.employeeName || 'Staff'} has applied for ${l.type} leave (${l.days || 1} days)`,
      link: '/supervisor/leaves',
      time: l.createdAt ? new Date(l.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Today',
      read: false,
    });
  });

  // 2. Open Complaints
  const openComplaints = await Complaint.find({
    branch: { $in: branchIds },
    status: 'open',
  })
    .sort({ createdAt: -1 })
    .limit(5);

  openComplaints.forEach((c) => {
    notifications.push({
      id: `complaint_${c._id}`,
      type: 'complaint',
      title: 'Branch Complaint Filed',
      message: `${c.complaintNo}: ${c.category} - ${c.description?.slice(0, 45)}…`,
      link: '/supervisor/complaints',
      time: c.createdAt ? new Date(c.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Today',
      read: false,
    });
  });

  // 3. Pending Resignations
  const pendingResignations = await Resignation.find({
    $or: [{ branch: { $in: branchIds } }, { employee: { $in: staffIds } }],
    status: 'pending',
  })
    .populate('employee', 'name')
    .limit(3);

  pendingResignations.forEach((r) => {
    notifications.push({
      id: `resign_${r._id}`,
      type: 'resignation',
      title: 'Resignation Application',
      message: `${r.employee?.name || r.employeeName || 'Staff'} applied for resignation`,
      link: '/supervisor/resignation',
      time: r.appliedOn ? new Date(r.appliedOn).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Recent',
      read: false,
    });
  });

  // 4. Pending Tasks due
  const pendingTasks = await Task.find({
    $or: [{ assignedTo: { $in: staffIds } }, { assignedToCode: { $in: staffCodes } }],
    status: { $in: ['open', 'in_progress'] },
  })
    .limit(5);

  pendingTasks.forEach((t) => {
    notifications.push({
      id: `task_${t._id}`,
      type: 'task',
      title: 'Pending Staff Task',
      message: `${t.assignedToName || t.assignedToCode}: ${t.title}`,
      link: '/supervisor/tasks',
      time: t.dueDate ? new Date(t.dueDate).toLocaleDateString() : 'Due Soon',
      read: false,
    });
  });

  // 5. Scheduled Branch Visits (Point 9: SupervisorVisit)
  const branchVisits = await SupervisorVisit.find({
    $or: [{ supervisor: emp._id }, { supervisorCode: code }, { branch: { $in: branchIds } }],
    visitDate: { $gte: startOfToday() },
    status: { $ne: 'cancelled' },
  })
    .populate('branch', 'code name city pincode')
    .sort({ visitDate: 1 })
    .limit(5);

  branchVisits.forEach((v) => {
    notifications.push({
      id: `visit_${v._id}`,
      type: 'branch_visit',
      title: 'Scheduled Branch Visit',
      message: `Branch visit scheduled at ${v.branchCode} - ${v.branchName} (${v.branchCity || ''}) on ${v.visitDate ? new Date(v.visitDate).toISOString().slice(0, 10) : 'Today'}`,
      link: '/supervisor/center-visits',
      time: v.visitDate ? new Date(v.visitDate).toLocaleDateString() : 'Today',
      read: false,
    });
  });

  res.json({
    total: notifications.length,
    notifications,
  });
}

export async function dismissSupervisorNotification(req, res) {
  // Returns success so client marks as read/dismissed in local cache and UI
  res.json({ status: 'ok', message: 'Notification dismissed' });
}

// -----------------------------------------------------------------------------
// 22. SUPERVISOR TASKS: PENDING & ASSIGNED (Points 7 & 12)
// "Task show and Pending" + Module Categories Dropdown
// -----------------------------------------------------------------------------

export async function getSupervisorTasks(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const staff = await getSupervisedEmployees(emp, req.user);
  const staffIds = staff.map((s) => s._id);
  const staffCodes = staff.map((s) => s.employeeCode);

  const { category } = req.query;
  const query = {
    $or: [
      { assignedTo: { $in: staffIds } },
      { assignedToCode: { $in: staffCodes } },
      { branch: { $in: branchIds } },
      { createdByCode: code },
      { assignedTo: emp._id },
      { assignedToCode: code },
    ],
  };

  if (category && category !== 'all') {
    query.category = category;
  }

  const tasks = await Task.find(query)
    .sort({ dueDate: 1, createdAt: -1 })
    .lean();

  const myTasks = tasks.filter(
    (t) => String(t.assignedTo) === String(emp._id) || (t.assignedToCode && t.assignedToCode.toUpperCase() === code.toUpperCase())
  );
  const teamTasks = tasks.filter(
    (t) => String(t.assignedTo) !== String(emp._id) && (!t.assignedToCode || t.assignedToCode.toUpperCase() !== code.toUpperCase())
  );
  const myPendingTasks = myTasks.filter((t) => t.status === 'open' || t.status === 'in_progress');
  const pendingTasks = tasks.filter((t) => t.status === 'open' || t.status === 'in_progress');
  const completedTasks = tasks.filter((t) => t.status === 'completed' || t.status === 'done');

  res.json({
    summary: {
      totalTasks: tasks.length,
      pendingCount: pendingTasks.length,
      completedCount: completedTasks.length,
      myTasksCount: myTasks.length,
      myPendingCount: myPendingTasks.length,
      teamTasksCount: teamTasks.length,
    },
    tasks,
    myTasks,
    myPendingTasks,
    teamTasks,
    pendingTasks,
    completedTasks,
    categories: ['Disbursement', 'Collections', 'New Member', 'Product', 'NPA Report', 'General'],
    staff: staff.map((s) => ({ id: s._id, code: s.employeeCode, name: s.name, designation: s.designation?.name })),
  });
}

export async function createSupervisorTask(req, res) {
  const code = req.user?.employeeCode;
  const { title, description, assignedToId, dueDate, priority = 'medium', category = 'General' } = req.body || {};

  if (!title) throw new HttpError(400, 'Task title is required');
  if (!assignedToId) throw new HttpError(400, 'Please select employee to assign task');

  const assignedEmp = await Employee.findById(assignedToId).populate('branch');
  if (!assignedEmp) throw new HttpError(404, 'Assigned staff member not found');

  const task = await Task.create({
    title: cleanStr(title),
    description: cleanStr(description),
    category: cleanStr(category) || 'General',
    branch: assignedEmp.branch?._id || assignedEmp.branch,
    assignedTo: assignedEmp._id,
    assignedToCode: assignedEmp.employeeCode,
    assignedToName: assignedEmp.name,
    dueDate: dueDate ? new Date(dueDate) : new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
    priority,
    status: 'open',
    createdByCode: code,
  });

  // Notify staff member in Employee App
  notifyEmployee(
    assignedEmp._id,
    `New Task Assigned: ${task.title}`,
    `Supervisor ${code} has assigned you a task (${task.category}): ${task.title}. Due date: ${task.dueDate ? task.dueDate.toISOString().slice(0, 10) : 'Immediate'}.`
  ).catch(() => {});

  res.status(201).json({
    status: 'ok',
    message: `Task assigned to ${assignedEmp.name} successfully!`,
    task,
  });
}

export async function updateSupervisorTaskStatus(req, res) {
  const code = req.user?.employeeCode;
  const { id } = req.params;
  const { status, remark } = req.body || {};

  if (!mongoose.isValidObjectId(id)) throw new HttpError(400, 'Invalid task ID');
  const task = await Task.findById(id);
  if (!task) throw new HttpError(404, 'Task not found');

  // Accept both 'completed' and 'done' without schema validation failures
  const cleanStatus = status === 'completed' ? 'done' : status;
  task.status = cleanStatus;

  if (!task.history) task.history = [];
  task.history.push({
    status: cleanStatus,
    remark: remark || `Updated by Supervisor ${code}`,
    byCode: code,
    at: new Date(),
  });
  await task.save();

  res.json({ status: 'ok', message: `Task status updated to ${status}!`, task });
}

// -----------------------------------------------------------------------------
// 23. BRANCH VISITS (SUPERVISOR VISIT SYSTEM LINKAGE - Point 9)
// "New Branch Visit system se update ke baad Home Page se show nahi ho raha hai"
// -----------------------------------------------------------------------------

export async function getSupervisorBranchVisits(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const visits = await SupervisorVisit.find({
    $or: [{ supervisor: emp._id }, { supervisorCode: code }, { branch: { $in: branchIds } }],
  })
    .populate('branch', 'code name city pincode state address')
    .sort({ visitDate: -1, createdAt: -1 })
    .limit(100)
    .lean();

  res.json({
    total: visits.length,
    visits,
  });
}

export async function recordSupervisorBranchVisit(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({ employeeCode: code, isDeleted: false }).populate('branch');
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const { branchId, visitDate, roomRentCharged = true, notes = '' } = req.body || {};
  if (!branchId) throw new HttpError(400, 'Branch selection is required for Branch Visit');

  const targetBranch = await Branch.findById(branchId);
  if (!targetBranch) throw new HttpError(404, 'Target branch not found');

  const parsedDate = visitDate ? new Date(visitDate) : new Date();

  // Point 9: Persist directly into the system's SupervisorVisit collection
  const visit = await SupervisorVisit.create({
    supervisor: emp._id,
    supervisorCode: emp.employeeCode,
    supervisorName: emp.name,
    supervisorMobile: emp.mobile || '',
    branch: targetBranch._id,
    branchCode: targetBranch.code,
    branchName: targetBranch.name,
    branchCity: targetBranch.city || '',
    branchPincode: targetBranch.pincode || '',
    visitDate: parsedDate,
    roomRentCharged: Boolean(roomRentCharged),
    notes: cleanStr(notes),
    status: 'scheduled',
    createdByCode: code,
  });

  const msg = `Branch visit scheduled on ${parsedDate.toISOString().slice(0, 10)} for branch ${targetBranch.code} - ${targetBranch.name} (${targetBranch.city || ''}, Pincode: ${targetBranch.pincode || ''}).`;
  notifyEmployee(emp._id, 'Branch Visit Scheduled', msg).catch(() => {});

  await audit(req, {
    action: 'supervisorApp.branchVisit',
    entity: 'SupervisorVisit',
    entityId: visit._id,
    after: { supervisor: emp.employeeCode, branch: targetBranch.code, date: parsedDate.toISOString().slice(0, 10) },
  });

  res.status(201).json({
    status: 'ok',
    message: `Branch visit for ${targetBranch.name} recorded into system successfully!`,
    visit,
  });
}

export async function updateSupervisorBranchVisitStatus(req, res) {
  const code = req.user?.employeeCode;
  const { id } = req.params;
  const { status, notes, reason, presentBranchId } = req.body || {};

  if (!mongoose.isValidObjectId(id)) throw new HttpError(400, 'Invalid branch visit ID');
  const visit = await SupervisorVisit.findById(id);
  if (!visit) throw new HttpError(404, 'Branch visit record not found');

  if (status === 'cancelled') {
    const cleanReason = cleanStr(reason || notes);
    if (!cleanReason) throw new HttpError(400, 'Cancel reason is required when cancelling a branch visit');
    let presentBranchLabel = '';
    if (presentBranchId && mongoose.isValidObjectId(presentBranchId)) {
      const pb = await Branch.findById(presentBranchId).select('code name').lean();
      if (pb) presentBranchLabel = `${pb.code} — ${pb.name}`;
    }
    const parts = [`Cancelled: ${cleanReason}`];
    if (presentBranchLabel) parts.push(`Present Branch: ${presentBranchLabel}`);
    visit.notes = (visit.notes ? `${visit.notes} | ` : '') + parts.join(' · ');
  } else if (notes) {
    visit.notes = (visit.notes ? `${visit.notes} | ` : '') + cleanStr(notes);
  }

  if (status) visit.status = status;
  await visit.save();

  res.json({
    status: 'ok',
    message: `Branch visit status updated to ${visit.status}!`,
    visit,
  });
}

// -----------------------------------------------------------------------------
// 24. SUPERVISOR DEATH SETTLEMENT REQUEST (Point 16 Item 3)
// "employee app jaisa death settalment Request option dalna hai same"
// -----------------------------------------------------------------------------

export async function getSupervisorMemberSynopsis(req, res) {
  const q = cleanStr(req.params.query);
  const m = await Member.findOne({
    $or: [
      { _id: mongoose.isValidObjectId(q) ? q : null },
      { code: q.toUpperCase() },
      { mobile: q },
      { aadhaar: q },
    ],
  })
    .select('+photo +memberPhoto +guarantor.photo +guarantor.signature +guarantor.aadhaarPhoto +guarantor.aadhaarBackPhoto +guarantor.panPhoto +guarantor.jointPhoto +nominee.photo +nominee.signature +nominee.aadhaarPhoto +nominee.aadhaarBackPhoto +nominee.panPhoto')
    .populate('branch', 'code name city pincode');
  if (!m) throw new HttpError(404, 'Member not found');

  res.json({ member: m });
}

export async function submitSupervisorDeathRequest(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({
    $or: [{ employeeCode: new RegExp(`^${code}$`, 'i') }, { user: req.user?._id }],
    isDeleted: false,
  });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const {
    memberId,
    targetType, // 'member' | 'guarantor'
    deathDate,
    deathReason,
    deathPhotos, // array of strings
    houseVisitPhoto,
    deathCertificate,
    guarantorName,
    claimantName,
    claimantRelation,
    claimantAadhaar,
    claimantPan,
    claimantAadhaarVerified,
    claimantPanVerified,
  } = req.body || {};

  if (!memberId) throw new HttpError(400, 'Member is required');
  if (!deathDate) throw new HttpError(400, 'Death date is required');
  if (!deathReason) throw new HttpError(400, 'Death reason is required');
  if (!houseVisitPhoto) throw new HttpError(400, 'House visit photo is required');
  if (!deathCertificate) throw new HttpError(400, 'Death certificate photo is required');

  const member = await Member.findById(memberId);
  if (!member) throw new HttpError(404, 'Member record not found');

  const target = targetType === 'guarantor' ? 'guarantor' : 'member';
  const cleanDeathDate = parseDateOnly(deathDate) || new Date(deathDate);
  const receiptNo = `DRQ-${Date.now().toString().slice(-8)}`;

  const cleanDeathPhotos = Array.isArray(deathPhotos) ? deathPhotos.filter(Boolean).slice(0, 3) : (deathPhotos ? [deathPhotos] : []);

  const deathReq = await DeathRequest.create({
    receiptNo,
    member: member._id,
    memberCode: member.code,
    memberName: member.name,
    targetType: target,
    guarantorName: guarantorName || member.guarantor?.name || '',
    requestDate: new Date(),
    deathDate: cleanDeathDate,
    deathReason: cleanStr(deathReason),
    deathPhotos: cleanDeathPhotos,
    houseVisitPhoto,
    deathCertificate,
    claimantName: cleanStr(claimantName),
    claimantRelation: cleanStr(claimantRelation),
    claimantAadhaar: cleanStr(claimantAadhaar),
    claimantPan: cleanStr(claimantPan)?.toUpperCase(),
    claimantAadhaarVerified: Boolean(claimantAadhaarVerified),
    claimantPanVerified: Boolean(claimantPanVerified),
    branch: member.branch || emp.branch,
    employeeCode: emp.employeeCode || code || 'SUP',
    employeeName: emp.name || 'Supervisor',
    status: 'pending',
  });

  // Linkage to LoanSettlement
  let loanSettlementDoc = null;
  if (target === 'member') {
    const loan = await LoanPayment.findOne({
      $or: [{ 'lines.member': member._id }, { 'lines.code': member.code }],
      status: 'paid',
    }).populate('group branch').sort({ createdAt: -1 });

    let outstandingPaise = 0;
    let loanPaymentId = null;
    let loanId = member.code;
    let formId = member.code;
    let groupStr = '';

    if (loan) {
      loanPaymentId = loan._id;
      loanId = loan.loanId || loan.formId;
      formId = loan.formId || loan.loanId;
      groupStr = loan.group?.code ? `${loan.group.code} — ${loan.group.name}` : '';
      const line = (loan.lines || []).find((l) => String(l.member) === String(member._id) || l.code === member.code);
      if (line) {
        try {
          const state = await borrowerState(loan, line, new Date());
          outstandingPaise = toMinor(state.outstanding || 0);
        } catch {
          outstandingPaise = line.amountPaise || 0;
        }
      }
    }

    const dthReceiptNo = `DTH-${Date.now().toString().slice(-8)}`;
    loanSettlementDoc = await LoanSettlement.create({
      kind: 'death',
      receiptNo: dthReceiptNo,
      loanPayment: loanPaymentId,
      loanId,
      formId,
      branch: loan?.branch?._id || loan?.branch || member.branch || emp.branch,
      member: member._id,
      memberCode: member.code,
      memberName: member.name,
      group: groupStr,
      outstandingPaise,
      amountPaise: 0,
      waiverPaise: outstandingPaise,
      settledOn: new Date(),
      deathDate: cleanDeathDate,
      certificate: deathCertificate,
      remark: `[Submitted via Supervisor App: ${emp.name} (${code})] Cause: ${deathReason}`,
      verifier: { code: emp.employeeCode || code, name: emp.name || 'Supervisor' },
      status: 'pending',
      createdBy: req.user?._id,
    }).catch((e) => {
      console.error('Failed to auto-create LoanSettlement from DeathRequest:', e.message);
      return null;
    });
  } else if (target === 'guarantor') {
    member.guarantor = member.guarantor || {};
    member.guarantor.deceasedOn = cleanDeathDate;
    member.guarantor.deathCertificate = deathCertificate;
    member.guarantor.deathReason = cleanStr(deathReason);
    member.guarantor.deathRemark = cleanStr(deathReason);
    member.guarantor.deathRecordedAt = new Date();
    member.guarantor.deathRecordedByCode = emp.employeeCode || code;
    member.guarantor.verifiedBy = { code: emp.employeeCode || code, name: emp.name || 'Supervisor' };
    await member.save().catch(() => {});
  }

  res.status(201).json({
    success: true,
    message: `Death request ${receiptNo} submitted successfully. It is now listed in Software Dead Settlement for approval.`,
    receiptNo,
    settlementReceiptNo: loanSettlementDoc?.receiptNo,
    request: deathReq,
  });
}

export async function listSupervisorDeathRequests(req, res) {
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({
    $or: [{ employeeCode: new RegExp(`^${code}$`, 'i') }, { user: req.user?._id }],
    isDeleted: false,
  });
  if (!emp) throw new HttpError(404, 'Supervisor not found');

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const items = await DeathRequest.find({
    $or: [
      { branch: { $in: branchIds } },
      { employeeCode: new RegExp(`^${emp.employeeCode || code}$`, 'i') },
    ],
  })
    .populate('member', 'code name mobile')
    .populate('branch', 'code name')
    .sort({ createdAt: -1 })
    .lean();

  res.json({
    items: items.map((d) => ({
      ...d,
      id: d._id,
      requestDateStr: d.requestDate ? new Date(d.requestDate).toISOString().slice(0, 10) : '',
      deathDateStr: d.deathDate ? new Date(d.deathDate).toISOString().slice(0, 10) : '',
    })),
  });
}

// =============================================================================
// SUPERVISOR LOAN VERIFICATION MODULES (Personal Loan & Business / MSME Loan)
// =============================================================================
export async function listSupervisorLoanVerifications(req, res) {
  const isAdmin = ['super_admin', 'admin'].includes(req.user?.role);
  const rawKind = String(req.query.kind || 'personal').toLowerCase();
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({
    $or: [{ employeeCode: new RegExp(`^${code}$`, 'i') }, { user: req.user?._id }],
    isDeleted: false,
  }).populate('designation', 'name');
  if (!emp) throw new HttpError(404, 'Supervisor not found');
  const isBmText = (s) => Boolean(s) && !/assistant|\babm\b/i.test(s) && /(branch\s*manager|\bbm\b|\bsbm\b)/i.test(s);
  const isBmOrSbm = isBmText(emp.designation?.name || '') || isBmText(req.user?.rank?.name || '');
  if (!isAdmin && isBmOrSbm && rawKind === 'business') {
    throw new HttpError(403, 'Business / MSME Loan is hidden for Branch Manager / Senior Branch Manager.');
  }

  const branchIds = await getSupervisorBranchIds(emp, req.user);
  const kindFilter = rawKind === 'business' ? { kind: 'business' } : { kind: 'personal' };
  const statusFilter = req.query.status && ['pending', 'approved', 'rejected'].includes(String(req.query.status))
    ? { status: String(req.query.status) }
    : {};

  const query = {
    isDeleted: false,
    ...kindFilter,
    ...statusFilter,
    ...(branchIds.length ? { branch: { $in: branchIds } } : {}),
  };

  if (req.query.search) {
    const q = new RegExp(String(req.query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    query.$or = [
      { formId: q },
      { 'borrower.name': q },
      { 'borrower.code': q },
      { 'borrower.mobile': q },
      { employeeCode: q },
    ];
  }

  const rows = await LoanRequisition.find(query)
    .populate('branch', 'code name')
    .populate('scheme', 'name code loanType')
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();

  res.json({
    items: rows.map((r) => ({
      id: r._id,
      formId: r.formId,
      kind: r.kind,
      loanType: r.business?.loanType || r.kind,
      branchName: r.branch?.name || '',
      branchCode: r.branch?.code || '',
      borrowerName: r.borrower?.name || '',
      borrowerCode: r.borrower?.code || '',
      borrowerMobile: r.borrower?.mobile || '',
      businessName: r.business?.businessName || '',
      schemeName: r.schemeName || r.scheme?.name || '',
      requisitionAmount: (r.requestedAmountPaise || r.amountPaise || 0) / 100,
      approvedAmount: (r.amountPaise || 0) / 100,
      mode: r.mode,
      term: r.term,
      employeeCode: r.employeeCode || '',
      status: r.status,
      loanDate: r.loanDate ? new Date(r.loanDate).toISOString().slice(0, 10) : '',
      civilScore: r.civilCheck?.score ?? r.business?.civilScore ?? null,
      supervisorVerification: {
        status: r.supervisorVerification?.status || 'pending',
        valueAmount: r.supervisorVerification?.valueAmountPaise != null ? r.supervisorVerification.valueAmountPaise / 100 : null,
        verifiedAt: r.supervisorVerification?.verifiedAt || null,
        verifiedByCode: r.supervisorVerification?.verifiedByCode || '',
        verifiedByName: r.supervisorVerification?.verifiedByName || '',
      },
    })),
  });
}

export async function getSupervisorLoanVerificationDetail(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found');
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({
    $or: [{ employeeCode: new RegExp(`^${code}$`, 'i') }, { user: req.user?._id }],
    isDeleted: false,
  }).populate('designation', 'name');
  if (!emp) throw new HttpError(404, 'Supervisor not found');
  const branchIds = await getSupervisorBranchIds(emp, req.user);

  const r = await LoanRequisition.findOne({
    _id: req.params.id,
    isDeleted: false,
    ...(branchIds.length ? { branch: { $in: branchIds } } : {}),
  })
    .select('+cancelPhoto +business.shopPhoto +business.shopPhotos +business.shopOwnerPhoto +business.voterCardPhoto +business.guarantorBusinessHomePhotos +business.guarantorStandingPhoto +business.guarantorStaffSelfie +business.bankStatement +business.itr +business.agreement +business.udyamCertificate +visitVerification.photos +supervisorVerification.businessHomePhotos +supervisorVerification.customerPhoto +supervisorVerification.selfiePhoto +supervisorVerification.guarantorBusinessHomePhotos +supervisorVerification.guarantorPhoto +supervisorVerification.guarantorSelfiePhoto')
    .populate('branch', 'code name')
    .populate('scheme', 'name code loanType')
    .lean();
  if (!r) throw new HttpError(404, 'Requisition not found');
  const isAdmin = ['super_admin', 'admin'].includes(req.user?.role);
  const isBmText = (s) => Boolean(s) && !/assistant|\babm\b/i.test(s) && /(branch\s*manager|\bbm\b|\bsbm\b)/i.test(s);
  const isBmOrSbm = isBmText(emp.designation?.name || '') || isBmText(req.user?.rank?.name || '');
  if (!isAdmin && isBmOrSbm && r.kind === 'business') {
    throw new HttpError(403, 'Business / MSME Loan is hidden for Branch Manager / Senior Branch Manager.');
  }

  const [civilHistory, memberDoc] = await Promise.all([
    r.member
      ? CivilCheck.find({ member: r.member, isDeleted: false }).sort({ reportDate: -1, createdAt: -1 }).limit(10).lean()
      : [],
    r.member
      ? Member.findById(r.member)
          .select('code name husbandName dob age gender mobile aadhaar pan voterId address pincode district state +memberPhoto +signaturePhoto +aadhaarPhoto +aadhaarBackPhoto +panPhoto +voterPhoto +passbookPhoto guarantor.name guarantor.relation guarantor.mobile guarantor.aadhaar guarantor.pan guarantor.voterId +guarantor.photo +guarantor.signature +guarantor.aadhaarPhoto +guarantor.aadhaarBackPhoto +guarantor.panPhoto +guarantor.voterPhoto +guarantor.jointPhoto')
          .lean()
      : null,
  ]);

  res.json({
    requisition: {
      id: r._id,
      formId: r.formId,
      kind: r.kind,
      status: r.status,
      rejectReason: r.rejectReason || '',
      cancelPhoto: r.cancelPhoto || null,
      loanDate: r.loanDate ? new Date(r.loanDate).toISOString().slice(0, 10) : '',
      branch: r.branch ? { code: r.branch.code, name: r.branch.name } : null,
      borrower: r.borrower || {},
      memberDetail: memberDoc ? {
        code: memberDoc.code || '',
        name: memberDoc.name || '',
        husbandName: memberDoc.husbandName || '',
        dob: memberDoc.dob ? new Date(memberDoc.dob).toISOString().slice(0, 10) : '',
        age: memberDoc.age || null,
        gender: memberDoc.gender || '',
        mobile: memberDoc.mobile || '',
        aadhaar: memberDoc.aadhaar ? `XXXX-XXXX-${String(memberDoc.aadhaar).slice(-4)}` : '',
        pan: memberDoc.pan || '',
        voterId: memberDoc.voterId || '',
        address: memberDoc.address || '',
        pincode: memberDoc.pincode || '',
        district: memberDoc.district || '',
        state: memberDoc.state || '',
        memberPhoto: memberDoc.memberPhoto || null,
        signaturePhoto: memberDoc.signaturePhoto || null,
        aadhaarPhoto: memberDoc.aadhaarPhoto || null,
        aadhaarBackPhoto: memberDoc.aadhaarBackPhoto || null,
        panPhoto: memberDoc.panPhoto || null,
        voterPhoto: memberDoc.voterPhoto || null,
        passbookPhoto: memberDoc.passbookPhoto || null,
      } : null,
      guarantor: r.guarantor || {},
      guarantorDetail: {
        name: r.guarantor?.name || memberDoc?.guarantor?.name || '',
        relation: r.guarantor?.relation || memberDoc?.guarantor?.relation || '',
        mobile: r.guarantor?.mobile || memberDoc?.guarantor?.mobile || '',
        aadhaar: r.guarantor?.aadhaar || memberDoc?.guarantor?.aadhaar || '',
        pan: memberDoc?.guarantor?.pan || '',
        voterId: memberDoc?.guarantor?.voterId || '',
        photo: r.guarantor?.photo || memberDoc?.guarantor?.photo || null,
        signature: memberDoc?.guarantor?.signature || null,
        aadhaarPhoto: memberDoc?.guarantor?.aadhaarPhoto || null,
        aadhaarBackPhoto: memberDoc?.guarantor?.aadhaarBackPhoto || null,
        panPhoto: memberDoc?.guarantor?.panPhoto || null,
        voterPhoto: memberDoc?.guarantor?.voterPhoto || null,
        jointPhoto: r.guarantor?.jointPhoto || memberDoc?.guarantor?.jointPhoto || null,
      },
      schemeName: r.schemeName || r.scheme?.name || '',
      requisitionAmount: (r.requestedAmountPaise || r.amountPaise || 0) / 100,
      amount: (r.amountPaise || 0) / 100,
      emi: (r.installmentPaise || 0) / 100,
      mode: r.mode,
      term: r.term,
      rate: (r.annualRateBp || 0) / 100,
      employeeCode: r.employeeCode || '',
      civilCheck: r.civilCheck || null,
      civilHistory: civilHistory.map((c) => ({
        id: c._id,
        score: c.score,
        bureau: c.bureau || '',
        reportNumber: c.reportNumber || '',
        remark: c.remark || '',
        reportDate: c.reportDate ? new Date(c.reportDate).toISOString().slice(0, 10) : '',
      })),
      verification: r.verification || null,
      visitVerification: r.visitVerification?.visitType ? {
        visitType: r.visitVerification.visitType,
        photos: r.visitVerification.photos || [],
        otpVerifiedAt: r.visitVerification.otpVerifiedAt || null,
      } : null,
      business: r.business ? {
        loanType: r.business.loanType,
        businessName: r.business.businessName || '',
        gstNumber: r.business.gstNumber || '',
        gstVerified: Boolean(r.business.gstVerifiedAt),
        udgamNumber: r.business.udgamNumber || '',
        civilScore: r.business.civilScore ?? null,
        voterCardNumber: r.business.voterCardNumber || '',
        voterCardPhoto: r.business.voterCardPhoto || null,
        shopPhotos: (r.business.shopPhotos && r.business.shopPhotos.length ? r.business.shopPhotos : r.business.shopPhoto ? [r.business.shopPhoto] : []),
        shopOwnerPhoto: r.business.shopOwnerPhoto || null,
        guarantorBusinessHomePhotos: r.business.guarantorBusinessHomePhotos || [],
        guarantorStandingPhoto: r.business.guarantorStandingPhoto || null,
        guarantorStaffSelfie: r.business.guarantorStaffSelfie || null,
        agreement: r.business.agreement || null,
        bankStatement: r.business.bankStatement || null,
        itr: r.business.itr || null,
        udyamCertificate: r.business.udyamCertificate || null,
      } : null,
      supervisorVerification: r.supervisorVerification ? {
        status: r.supervisorVerification.status || 'pending',
        visitType: r.supervisorVerification.visitType || '',
        businessHomePhotos: r.supervisorVerification.businessHomePhotos || [],
        customerPhoto: r.supervisorVerification.customerPhoto || null,
        selfiePhoto: r.supervisorVerification.selfiePhoto || null,
        guarantorVisitType: r.supervisorVerification.guarantorVisitType || '',
        guarantorBusinessHomePhotos: r.supervisorVerification.guarantorBusinessHomePhotos || [],
        guarantorPhoto: r.supervisorVerification.guarantorPhoto || null,
        guarantorSelfiePhoto: r.supervisorVerification.guarantorSelfiePhoto || null,
        valueAmount: r.supervisorVerification.valueAmountPaise != null ? r.supervisorVerification.valueAmountPaise / 100 : null,
        remarks: r.supervisorVerification.remarks || '',
        verifiedAt: r.supervisorVerification.verifiedAt || null,
        verifiedByCode: r.supervisorVerification.verifiedByCode || '',
        verifiedByName: r.supervisorVerification.verifiedByName || '',
      } : null,
    },
  });
}

export async function submitSupervisorLoanVerification(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found');
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({
    $or: [{ employeeCode: new RegExp(`^${code}$`, 'i') }, { user: req.user?._id }],
    isDeleted: false,
  }).populate('designation', 'name');
  if (!emp) throw new HttpError(404, 'Supervisor not found');
  const branchIds = await getSupervisorBranchIds(emp, req.user);

  const r = await LoanRequisition.findOne({
    _id: req.params.id,
    isDeleted: false,
    ...(branchIds.length ? { branch: { $in: branchIds } } : {}),
  });
  if (!r) throw new HttpError(404, 'Requisition not found');
  const isAdmin = ['super_admin', 'admin'].includes(req.user?.role);
  const isBmText = (s) => Boolean(s) && !/assistant|\babm\b/i.test(s) && /(branch\s*manager|\bbm\b|\bsbm\b)/i.test(s);
  const isBmOrSbm = isBmText(emp.designation?.name || '') || isBmText(req.user?.rank?.name || '');
  if (!isAdmin && isBmOrSbm && r.kind === 'business') {
    throw new HttpError(403, 'Business / MSME Loan is hidden for Branch Manager / Senior Branch Manager.');
  }

  const b = req.body || {};
  const businessHomePhotos = Array.isArray(b.businessHomePhotos) ? b.businessHomePhotos.filter((p) => typeof p === 'string' && p) : [];
  if (businessHomePhotos.length < 2) throw new HttpError(400, 'Upload 2 Shop / Home photos.');
  const customerPhoto = typeof b.customerPhoto === 'string' ? b.customerPhoto : '';
  if (!customerPhoto) throw new HttpError(400, 'Upload Customer + Business / Home photo.');
  const selfiePhoto = typeof b.selfiePhoto === 'string' ? b.selfiePhoto : '';
  if (!selfiePhoto) throw new HttpError(400, 'Upload verifier selfie photo.');

  const guarantorBusinessHomePhotos = Array.isArray(b.guarantorBusinessHomePhotos) ? b.guarantorBusinessHomePhotos.filter((p) => typeof p === 'string' && p) : [];
  if (guarantorBusinessHomePhotos.length < 2) throw new HttpError(400, 'Upload 2 Guarantor Shop / Home photos.');
  const guarantorPhoto = typeof b.guarantorPhoto === 'string' ? b.guarantorPhoto : '';
  if (!guarantorPhoto) throw new HttpError(400, 'Upload Guarantor + Shop / Home photo.');
  const guarantorSelfiePhoto = typeof b.guarantorSelfiePhoto === 'string' ? b.guarantorSelfiePhoto : '';
  if (!guarantorSelfiePhoto) throw new HttpError(400, 'Upload verifier selfie with Guarantor.');

  const valueAmount = Number(b.valueAmount);
  if (!Number.isFinite(valueAmount) || valueAmount <= 0) {
    throw new HttpError(400, 'Enter a valid Value Amount (₹).');
  }

  r.supervisorVerification = {
    status: 'verified',
    visitType: ['customer_business', 'customer_home'].includes(b.visitType) ? b.visitType : (r.kind === 'business' ? 'customer_business' : 'customer_home'),
    businessHomePhotos: businessHomePhotos.slice(0, 2),
    customerPhoto,
    selfiePhoto,
    guarantorVisitType: ['guarantor_business', 'guarantor_home'].includes(b.guarantorVisitType) ? b.guarantorVisitType : (r.kind === 'business' ? 'guarantor_business' : 'guarantor_home'),
    guarantorBusinessHomePhotos: guarantorBusinessHomePhotos.slice(0, 2),
    guarantorPhoto,
    guarantorSelfiePhoto,
    valueAmountPaise: Math.round(valueAmount * 100),
    remarks: cleanStr(b.remarks).slice(0, 500),
    verifiedAt: new Date(),
    verifiedBy: req.user._id,
    verifiedByCode: emp.employeeCode || code || '',
    verifiedByName: emp.name || req.user.name || 'Supervisor',
  };
  r.updatedBy = req.user._id;
  await r.save();

  await audit(req, {
    action: 'loanRequisition.supervisorVerify',
    entity: 'LoanRequisition',
    entityId: r._id,
    after: { formId: r.formId, valueAmount, verifiedByCode: emp.employeeCode || code },
  }).catch(() => {});

  res.json({
    success: true,
    message: `Verification & Value Amount ₹${valueAmount.toLocaleString('en-IN')} saved for ${r.formId}.`,
    supervisorVerification: {
      status: 'verified',
      valueAmount,
      verifiedAt: r.supervisorVerification.verifiedAt,
      verifiedByCode: r.supervisorVerification.verifiedByCode,
      verifiedByName: r.supervisorVerification.verifiedByName,
    },
  });
}

export async function cancelSupervisorLoanVerification(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found');
  const code = req.user?.employeeCode;
  const emp = await Employee.findOne({
    $or: [{ employeeCode: new RegExp(`^${code}$`, 'i') }, { user: req.user?._id }],
    isDeleted: false,
  }).populate('designation', 'name');
  if (!emp) throw new HttpError(404, 'Supervisor not found');
  const branchIds = await getSupervisorBranchIds(emp, req.user);

  const r = await LoanRequisition.findOne({
    _id: req.params.id,
    isDeleted: false,
    ...(branchIds.length ? { branch: { $in: branchIds } } : {}),
  });
  if (!r) throw new HttpError(404, 'Requisition not found');
  const isAdmin = ['super_admin', 'admin'].includes(req.user?.role);
  const isBmText = (s) => Boolean(s) && !/assistant|\babm\b/i.test(s) && /(branch\s*manager|\bbm\b|\bsbm\b)/i.test(s);
  const isBmOrSbm = isBmText(emp.designation?.name || '') || isBmText(req.user?.rank?.name || '');
  if (!isAdmin && isBmOrSbm && r.kind === 'business') {
    throw new HttpError(403, 'Business / MSME Loan is hidden for Branch Manager / Senior Branch Manager.');
  }
  if (r.status === 'cancelled' || r.disbursedAt) {
    throw new HttpError(409, r.disbursedAt ? 'Disbursed loan cannot be cancelled.' : 'Requisition is already cancelled.');
  }

  const reason = cleanStr(req.body?.reason).slice(0, 300);
  if (!reason) throw new HttpError(400, 'Enter a cancellation reason.');
  const cancelPhoto = typeof req.body?.cancelPhoto === 'string' ? req.body.cancelPhoto : '';
  if (!cancelPhoto) throw new HttpError(400, 'Upload 1 proof photo for cancellation.');

  r.status = 'cancelled';
  r.rejectReason = reason;
  r.cancelPhoto = cancelPhoto;
  r.decidedAt = new Date();
  r.decidedBy = req.user._id;
  r.decidedByCode = emp.employeeCode || code || '';
  r.updatedBy = req.user._id;
  await r.save();

  await audit(req, {
    action: 'loanRequisition.supervisorCancel',
    entity: 'LoanRequisition',
    entityId: r._id,
    after: { formId: r.formId, reason, cancelledByCode: emp.employeeCode || code },
  }).catch(() => {});

  res.json({
    success: true,
    message: `Requisition ${r.formId} cancelled.`,
  });
}

