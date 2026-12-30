import mongoose from 'mongoose';
import { Commission } from '../models/Commission.js';
import { EmployeeCommission } from '../models/EmployeeCommission.js';
import { GroupLeaderCommission } from '../models/GroupLeaderCommission.js';
import { Employee } from '../models/Hr.js';
import { User } from '../models/User.js';
import { generateEmployeeCommission, financialYearOf, getDistinctActivityMonths } from '../services/employeeCommission.js';
import { syncAllGroups } from '../services/groupLeaderPayout.js';
import { parseMonth } from '../services/groupLeaderCommission.js';
import { typeMeta } from '../config/commissionTypes.js';
import { branchFilter } from './groupController.js';
import { asString, escapeRegex, HttpError, todayDateString } from '../utils/http.js';
import { audit } from '../utils/audit.js';

const currentMonth = () => todayDateString().slice(0, 7);

function readMonth(raw) {
  const month = asString(raw) || currentMonth();
  if (month === 'all') return 'all';
  if (parseMonth(month) === null) throw new HttpError(422, 'Choose a valid month', { month: 'Choose a valid month' });
  return month;
}

const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);

/** Returns all distinct months that have loans, collections, groups, members, or commissions. */
export async function availableMonths(req, res) {
  const months = await getDistinctActivityMonths();
  res.json({ months });
}

/** What has been generated for a month (or all months), for the Commission Generate screen. */
export async function overview(req, res) {
  const month = readMonth(req.query.month);
  const branch = mongoose.isValidObjectId(req.query.branch) ? req.query.branch : null;
  const glScope = { ...branchFilter(req.user), ...(branch ? { branch } : {}) };
  const empScope = branch ? { branches: branch } : {};
  if (month === 'all') {
    const fy = await financialYearOf(currentMonth());
    const [leaderRule, employeeRules, leader, employee] = await Promise.all([
      Commission.countDocuments({ commissionFor: 'group_leader', isDeleted: false, isActive: true }),
      Commission.countDocuments({ commissionFor: { $ne: 'group_leader' }, isDeleted: false, isActive: true }),
      GroupLeaderCommission.find(glScope).select('amountPaise status loans'),
      EmployeeCommission.find(empScope).select('amountPaise employeeCode'),
    ]);
    return res.json({
      month: 'all',
      financialYear: fy ? { id: fy._id, name: 'All Financial Years / Complete History' } : null,
      groupLeader: {
        hasRule: leaderRule > 0,
        groups: leader.length,
        loans: sum(leader, (e) => e.loans),
        amount: sum(leader, (e) => e.amountPaise) / 100,
        pendingAmount: sum(leader.filter((e) => e.status === 'pending'), (e) => e.amountPaise) / 100,
        depositedAmount: sum(leader.filter((e) => e.status === 'deposited'), (e) => e.amountPaise) / 100,
      },
      employee: {
        hasRule: employeeRules > 0,
        employees: new Set(employee.map((e) => e.employeeCode)).size,
        entries: employee.length,
        amount: sum(employee, (e) => e.amountPaise) / 100,
      },
    });
  }

  const fy = await financialYearOf(month);
  const [leaderRule, employeeRules, leader, employee] = await Promise.all([
    Commission.countDocuments({ commissionFor: 'group_leader', isDeleted: false, isActive: true }),
    Commission.countDocuments({ commissionFor: { $ne: 'group_leader' }, isDeleted: false, isActive: true }),
    GroupLeaderCommission.find({ month, ...glScope }).select('amountPaise status loans'),
    EmployeeCommission.find({ month, ...empScope }).select('amountPaise employeeCode'),
  ]);
  res.json({
    month,
    financialYear: fy ? { id: fy._id, name: fy.name } : null,
    groupLeader: {
      hasRule: leaderRule > 0,
      groups: leader.length,
      loans: sum(leader, (e) => e.loans),
      amount: sum(leader, (e) => e.amountPaise) / 100,
      pendingAmount: sum(leader.filter((e) => e.status === 'pending'), (e) => e.amountPaise) / 100,
      depositedAmount: sum(leader.filter((e) => e.status === 'deposited'), (e) => e.amountPaise) / 100,
    },
    employee: {
      hasRule: employeeRules > 0,
      employees: new Set(employee.map((e) => e.employeeCode)).size,
      entries: employee.length,
      amount: sum(employee, (e) => e.amountPaise) / 100,
    },
  });
}

/** Generates the group leader and/or the employee commission. `kind`: group_leader, employee or both. */
export async function run(req, res) {
  const month = readMonth(req.body?.month);
  const branch = mongoose.isValidObjectId(req.body?.branch) ? req.body.branch : null;
  const glScope = { ...branchFilter(req.user), ...(branch ? { branch } : {}) };
  const kind = asString(req.body?.kind) || 'both';
  if (!['group_leader', 'employee', 'both'].includes(kind)) throw new HttpError(422, 'Choose what to generate', { kind: 'Choose what to generate' });

  if (month === 'all' || req.body?.allMonths) {
    const months = await getDistinctActivityMonths();
    const out = { month: 'all', kind, monthsProcessed: months.length };
    if (kind !== 'employee') {
      out.groupLeader = await syncAllGroups(glScope);
    }
    if (kind !== 'group_leader') {
      let totalEntries = 0;
      let totalPaise = 0;
      const allNotes = [];
      for (const m of months) {
        // eslint-disable-next-line no-await-in-loop
        const e = await generateEmployeeCommission(m, req.user._id);
        totalEntries += e.entries || 0;
        totalPaise += e.totalPaise || 0;
        if (e.notes && e.notes.length) allNotes.push(...e.notes.map((n) => `[${m}] ${n}`));
      }
      out.employee = { entries: totalEntries, totalPaise, total: totalPaise / 100, notes: allNotes.slice(0, 10) };
    }
    await audit(req, { action: 'commission.generate.all', entity: 'Commission', entityId: 'all', after: out });
    return res.json(out);
  }

  const out = { month, kind };
  if (kind !== 'employee') {
    out.groupLeader = await syncAllGroups(glScope);
    await audit(req, { action: 'commission.generate.groupLeader', entity: 'GroupLeaderCommission', entityId: month, after: out.groupLeader });
  }
  if (kind !== 'group_leader') {
    const e = await generateEmployeeCommission(month, req.user._id);
    out.employee = { ...e, total: e.totalPaise / 100 };
    await audit(req, { action: 'commission.generate.employee', entity: 'EmployeeCommission', entityId: month, after: { entries: e.entries, total: e.totalPaise / 100, rules: e.rules } });
  }
  res.json(out);
}

const present = (e) => {
  const unit = e.unit === 'amount' ? 'amount' : e.unit;
  return {
    id: e._id,
    month: e.month,
    employeeCode: e.employeeCode,
    employeeName: e.employeeName,
    commissionFor: e.commissionFor,
    commissionLabel: typeMeta(e.commissionFor)?.label || e.commissionFor,
    scope: e.scope,
    frequency: e.frequency,
    periodLabel: e.periodLabel,
    unit,
    measure: unit === 'amount' ? e.measure / 100 : e.measure,
    count: e.count,
    amount: e.amountPaise / 100,
    capped: e.capped,
  };
};

/** The employee commission generated for a month, with the total of each employee. */
export async function employeeList(req, res) {
  const month = readMonth(req.query.month);
  const filter = {};
  if (month !== 'all') {
    filter.month = month;
  }
  if (mongoose.isValidObjectId(req.query.branch)) filter.branches = req.query.branch;
  const q = asString(req.query.q);
  if (q) filter.$or = [{ employeeCode: new RegExp(escapeRegex(q), 'i') }, { employeeName: new RegExp(escapeRegex(q), 'i') }];
  const entries = await EmployeeCommission.find(filter).sort({ month: -1, employeeCode: 1, commissionFor: 1, periodFrom: 1 });
  const [emps, users] = await Promise.all([
    Employee.find({}).select('employeeCode name').lean(),
    User.find({}).select('employeeCode name username').lean(),
  ]);
  const nameMap = new Map();
  users.forEach((u) => { if (u.employeeCode && (u.name || u.username)) nameMap.set(String(u.employeeCode).trim().toUpperCase(), u.name || u.username); });
  emps.forEach((e) => { if (e.employeeCode && e.name) nameMap.set(String(e.employeeCode).trim().toUpperCase(), e.name); });

  const byEmployee = new Map();
  for (const e of entries) {
    const codeUpper = String(e.employeeCode || '').toUpperCase();
    const resolvedName = nameMap.get(codeUpper) || e.employeeName || codeUpper;
    if (!byEmployee.has(e.employeeCode)) byEmployee.set(e.employeeCode, { employeeCode: e.employeeCode, employeeName: resolvedName, total: 0, items: [] });
    const g = byEmployee.get(e.employeeCode);
    const p = present(e);
    p.month = e.month;
    p.employeeName = resolvedName;
    g.items.push(p);
    g.total += e.amountPaise / 100;
  }
  res.json({ month, employees: [...byEmployee.values()], total: sum(entries, (e) => e.amountPaise) / 100 });
}
