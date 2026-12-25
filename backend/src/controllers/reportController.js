import mongoose from 'mongoose';
import { LoanPayment } from '../models/LoanPayment.js';
import { LoanRequisition } from '../models/LoanRequisition.js';
import { LoanSettlement } from '../models/LoanSettlement.js';
import { EmiPayment } from '../models/EmiPayment.js';
import { Member } from '../models/Member.js';
import { Branch } from '../models/Branch.js';
import { User } from '../models/User.js';
import { ReportCall } from '../models/ReportCall.js';
import { asString, parseDateOnly, HttpError, startOfToday } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { branchFilter, showMobile, isAdmin } from './groupController.js';
import { dueSummary, loanDetail, loadLoan, receive, borrowerState } from './emiController.js';
import { slowRun } from '../services/slowRun.js';
import { Employee } from '../models/Hr.js';
import { blockedCodes } from '../services/blockedStaff.js';
import { Group } from '../models/Group.js';
import { ProductSaleOrder } from '../modules/employee/employeeAppModel.js';
import { readBankAccount } from '../services/bankAccountPick.js';
import { toMinor } from '../utils/money.js';
import { generateCode } from '../services/codeSequence.js';
import { CashEntry } from '../models/CashEntry.js';
import { defaultWorkDate } from '../services/dayOpen.js';

/**
 * The Report section: loan account ledger, requisition, approval, disbursement, due, over due, outstanding, EMI collection, member joining and NPA.
 * Every row has a "Call done" button (ReportCall): who called the borrower and when.
 */
const DAY = 24 * 3600 * 1000;
const MAX_ROWS = 5000;
const NPA_TERM = 120; // a loan of 120 days: once the 121st day has come and it is still due, it is NPA
const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const rupees = (p) => (p || 0) / 100;

/** The branches of a request: the user's own, narrowed to the chosen one (never widened). */
function branchScope(req) {
  const filter = branchFilter(req.user);
  const wanted = asString(req.query.branch);
  if (mongoose.isValidObjectId(wanted)) {
    const own = filter.branch?.$in?.map(String);
    return own && !own.includes(wanted) ? { branch: { $in: [] } } : { branch: new mongoose.Types.ObjectId(wanted) };
  }
  return filter.branch ? { branch: { $in: filter.branch.$in.map((b) => new mongoose.Types.ObjectId(String(b))) } } : {};
}
const dateRange = (req, field) => {
  const from = parseDateOnly(asString(req.query.from));
  const to = parseDateOnly(asString(req.query.to));
  const toEnd = to ? new Date(to.getTime() + 86400000 - 1) : null;
  return from || toEnd ? { [field]: { ...(from ? { $gte: from } : {}), ...(toEnd ? { $lte: toEnd } : {}) } } : {};
};
/** 1,2,3,4,5,8 as "1–5, 8 (6)": the installments of a receipt in short. */
function compactNumbers(list) {
  const nums = [...new Set(list.map(Number).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
  if (!nums.length) return '';
  const parts = [];
  let start = nums[0];
  let prev = nums[0];
  for (const n of [...nums.slice(1), null]) {
    if (n !== null && n === prev + 1) { prev = n; continue; }
    parts.push(start === prev ? String(start) : prev === start + 1 ? `${start}, ${prev}` : `${start}–${prev}`);
    start = n; prev = n;
  }
  return nums.length > 2 ? `${parts.join(', ')} (${nums.length})` : parts.join(', ');
}

/** The mobile numbers of members by code (shown to the user the way the Member pages show them). */
async function mobileMap(req, codes) {
  const list = [...new Set(codes.filter(Boolean))];
  if (!list.length) return new Map();
  return new Map((await Member.find({ code: { $in: list } }).select('code mobile').lean()).map((m) => [m.code, showMobile(req.user, m.mobile)]));
}
const matches = (q, ...vals) => !q || vals.some((v) => String(v || '').toLowerCase().includes(q));

/** Works through every running borrower (loans in batches of 250) and hands each one's figures to `pick`. */
/**
 * Works through every running borrower (loans in batches of 250, three batches at a time) and hands each one's figures to `pick`.
 * opts.light: no mobile numbers (a summary does not need them). opts.split: also the outstanding principal and interest of every borrower.
 */
export async function scanBorrowers(req, asOf, pick, opts = {}) {
  let dueRange = {};
  if (opts.dueOn) {
    const dEnd = new Date(opts.dueOn);
    dEnd.setHours(23, 59, 59, 999);
    dueRange = { 'schedule.dueDate': { $lte: dEnd } };
  }
  const loanTypeFilter = opts.loanFilter || {};
  const ids = (await LoanPayment.find({ status: 'paid', ...branchScope(req), ...dueRange, ...loanTypeFilter, ...(opts.ended ? { emiEndDate: opts.ended } : {}) }).sort({ createdAt: -1 }).select('_id').limit(20000).lean()).map((x) => x._id);
  const branches = new Map((await Branch.find({}).select('code name').lean()).map((b) => [String(b._id), b]));
  const asOfStr = iso(asOf);
  const asOfStart = new Date(`${asOfStr}T00:00:00.000Z`);
  const asOfEnd = new Date(`${asOfStr}T23:59:59.999Z`);
  const rows = [];
  const doBatch = async (part) => {
    const [loans, recv, settled, todayRecv] = await Promise.all([
      LoanPayment.find({ _id: { $in: part } }).select('loanId formId kind loanType mode modeLabel collectionDay installments emiStartDate emiEndDate paidOn branch group schemeName employeeCode createdByCode lines schedule requisition').lean(),
      EmiPayment.aggregate([
        { $match: { loanPayment: { $in: part }, status: 'paid' } },
        { $unwind: '$items' },
        { $group: { _id: { lp: '$loanPayment', code: { $toUpper: { $trim: { input: { $ifNull: ['$memberCode', ''] } } } }, no: '$items.no' }, paid: { $sum: '$items.amountPaise' } } },
      ]),
      LoanSettlement.find({ loanPayment: { $in: part }, status: 'active' }).select('loanPayment memberCode').lean(),
      opts.sheet ? EmiPayment.aggregate([{ $match: { loanPayment: { $in: part }, status: 'paid', paidOn: { $gte: asOfStart, $lte: asOfEnd } } }, { $group: { _id: { lp: '$loanPayment', code: { $toUpper: { $trim: { input: { $ifNull: ['$memberCode', ''] } } } } }, t: { $sum: '$amountPaise' } } }]) : [],
    ]);
    const byKey = new Map();
    recv.forEach((x) => {
      const k = `${x._id.lp}|${x._id.code}`;
      if (!byKey.has(k)) byKey.set(k, new Map());
      byKey.get(k).set(x._id.no, { paid: x.paid });
    });
    const closed = new Set(settled.map((x) => `${x.loanPayment}|${String(x.memberCode || '').trim().toUpperCase()}`));
    const staffCodes = [...new Set(loans.map((l) => l.employeeCode || l.createdByCode).filter(Boolean))];
    const sNames = await staffNames(staffCodes);
    let mobiles = new Map();
    const husbands = new Map();
    if (!opts.light) {
      const codes = [...new Set(loans.flatMap((l) => l.lines.map((x) => x.code)))];
      (await Member.find({ code: { $in: codes } }).select('code mobile husbandName').lean()).forEach((m) => {
        const mc = String(m.code || '').trim().toUpperCase();
        mobiles.set(mc, m.mobile);
        husbands.set(mc, m.husbandName || '');
      });
    }
    const todayBy = new Map(todayRecv.map((x) => [`${x._id.lp}|${x._id.code}`, x.t]));
    // the group of a group loan: its leader
    const groupInfo = new Map();
    if (opts.sheet) {
      const gcodes = [...new Set(loans.map((l) => l.group?.code).filter(Boolean))];
      if (gcodes.length) (await Group.find({ code: { $in: gcodes } }).select('code leaderName leaderMobile').lean()).forEach((g) => groupInfo.set(g.code, g));
    }
    // the shop (business name) of a business / MSME loan
    const shopOf = new Map();
    if (opts.sheet) {
      const biz = loans.filter((l) => ['business', 'msme'].includes(String(l.loanType || '').toLowerCase()) && l.requisition);
      if (biz.length) (await LoanRequisition.find({ _id: { $in: biz.map((l) => l.requisition) } }).select('business.businessName').lean()).forEach((x) => shopOf.set(String(x._id), x.business?.businessName || ''));
    }
    const out = [];
    for (const l of loans) {
      const normType = String((String(l.kind || '').toLowerCase() === 'group' ? 'group' : (l.loanType || l.kind || 'personal'))).trim().toLowerCase();
      const normMode = String(l.mode || l.modeLabel || 'daily').trim().toLowerCase();
      const lastDueDate = l.schedule?.[l.schedule.length - 1]?.dueDate || l.schedule?.[0]?.dueDate;
      const wday = normMode === 'weekly'
        ? (l.collectionDay >= 1 && l.collectionDay <= 7 ? (l.collectionDay % 7) : (lastDueDate ? new Date(lastDueDate).getUTCDay() : null))
        : null;
      for (const line of l.lines) {
        const lineCode = String(line.code || '').trim().toUpperCase();
        const key = `${l._id}|${lineCode}`;
        if (closed.has(key)) continue;
        const sum = dueSummary(l, line, byKey.get(key) || new Map(), asOf);
        const extra = line.extraEmiPaise || 0;
        const scheduled = l.schedule.reduce((s, x) => s + x.installmentPaise + extra, 0);
        const end = l.emiEndDate ? new Date(l.emiEndDate).getTime() : 0;
        let outPrincipal = 0;
        let outInterest = 0;
        if (opts.split) {
          const got = byKey.get(key);
          for (const s of l.schedule) {
            const amt = s.installmentPaise + extra;
            const rem = amt - Math.min(got?.get(s.no)?.paid || 0, amt);
            if (rem > 0 && s.installmentPaise > 0) {
              const ratio = Math.min((s.principalPaise || 0) / s.installmentPaise, 1);
              outPrincipal += rem * ratio;
              outInterest += rem * (1 - ratio);
            }
          }
        }
        // the collection sheet: installments paid and left, what is due before today and today, what was received today, the advance and the dates still to pay
        let sheet = {};
        if (opts.sheet) {
          const got = byKey.get(key);
          let paidInst = 0; let paidTotal = 0; let prev = 0; let todayDue = 0; let upTo = 0; let next = '';
          const pending = [];
          for (const s of l.schedule) {
            const amt = s.installmentPaise + extra;
            const p = Math.min(got?.get(s.no)?.paid || 0, amt);
            paidTotal += p;
            const full = p >= amt;
            if (full) paidInst += 1; else pending.push(iso(s.dueDate));
            const sDay = iso(s.dueDate);
            if (sDay && sDay <= asOfStr) upTo += amt;
            if (!full && sDay) {
              if (sDay < asOfStr) prev += amt - p;
              else if (sDay === asOfStr) todayDue += amt - p;
              else if (!next) next = sDay;
            }
          }
          sheet = {
            groupCode: l.group?.code || '', groupName: l.group?.name || '', leader: groupInfo.get(l.group?.code)?.leaderName || '', leaderMobile: showMobile(req.user, groupInfo.get(l.group?.code)?.leaderMobile) || '',
            shop: shopOf.get(String(l.requisition)) || '', fatherHusband: husbands.get(lineCode) || '', disbursed: iso(l.paidOn), branchId: String(l.branch), weekday: wday,
            paidInstallments: paidInst, remainingInstallments: l.schedule.length - paidInst, previousDue: rupees(prev), todayDue: rupees(todayDue), todayReceive: rupees(todayBy.get(key) || 0), totalPaid: rupees(paidTotal),
            advance: rupees(Math.max(paidTotal - upTo, 0)), nextDue: next, dueDates: pending,
          };
        }
        const sCode = String(l.employeeCode || l.createdByCode || '').trim();
        const sName = sNames.get(sCode.toUpperCase()) || '';
        const staffDisplay = sName ? `${sCode} — ${sName}` : sCode || '—';
        const row = {
          ...sheet, branchId: String(l.branch), branchName: branches.get(String(l.branch))?.name || '', key, loanPaymentId: l._id, loanId: l.loanId || l.formId, branch: branches.get(String(l.branch))?.code || '', group: l.group?.code ? `${l.group.code} — ${l.group.name}` : '',
          memberCode: line.code, memberName: line.name, mobile: opts.light ? '' : showMobile(req.user, mobiles.get(lineCode)), loanType: normType, scheme: l.schemeName || '',
          mode: normMode, term: l.installments, loanAmount: rupees(line.amountPaise), emi: rupees((l.schedule[0]?.installmentPaise || 0) + extra), scheduled: rupees(scheduled),
          paid: rupees(scheduled - sum.outstandingPaise), outstanding: rupees(sum.outstandingPaise), due: rupees(sum.duePaise), dueCount: sum.dueCount, overdueDays: sum.overdueDays,
          firstDue: sum.firstDue || '', lastInstallment: iso(l.emiEndDate), daysPastEnd: end && end < asOf.getTime() ? Math.floor((asOf.getTime() - end) / DAY) : 0,
          npaTerm: Boolean(end && end < asOf.getTime()), staff: staffDisplay, staffCode: sCode, staffName: sName, paidBy: sCode,
          ...(opts.split ? { duePrincipal: Math.round(outPrincipal) / 100, dueInterest: Math.round(outInterest) / 100 } : {}),
        };
        const keep = pick(row);
        if (keep) out.push(keep);
      }
    }
    return out;
  };
  const parts = [];
  for (let at = 0; at < ids.length; at += 250) parts.push(ids.slice(at, at + 250));
  for (let i = 0; i < parts.length; i += 3) {
    // eslint-disable-next-line no-await-in-loop
    (await Promise.all(parts.slice(i, i + 3).map(doBatch))).forEach((r) => rows.push(...r));
  }
  return rows;
}

const sumOf = (rows, f) => Math.round(rows.reduce((s, r) => s + (r[f] || 0), 0) * 100) / 100;
const borrowerMatch = (q) => (r) => matches(q, r.loanId, r.memberCode, r.memberName, r.group, r.mobile, r.staff, r.branch, r.scheme);
// the kind of loan chosen on the report (group, personal, business, msme, product); empty = all
const kindMatch = (req) => { const t = asString(req.query.type).toLowerCase(); return (r) => !t || r.loanType === t; };

const REPORTS = {
  // borrowers whose installment falls due on the date and is not paid yet
  async due(req) {
    const asOf = parseDateOnly(asString(req.query.date)) || startOfToday();
    const q = asString(req.query.q).toLowerCase();
    const staff = asString(req.query.staff).trim().toUpperCase();
    const rows = (await scanBorrowers(req, asOf, (r) => (r.due > 0 && kindMatch(req)(r) && borrowerMatch(q)(r) && (!staff || String(r.staff || '').toUpperCase().includes(staff) || String(r.staffName || '').toUpperCase().includes(staff)) ? r : null), { dueOn: asOf })).sort((a, b) => b.due - a.due);
    return { asOf: iso(asOf), rows, summary: { borrowers: rows.length, emi: sumOf(rows, 'emi'), due: sumOf(rows, 'due'), outstanding: sumOf(rows, 'outstanding') } };
  },
  // borrowers with an installment that is older than the date and still not paid
  async overdue(req) {
    const asOf = parseDateOnly(asString(req.query.date)) || startOfToday();
    const q = asString(req.query.q).toLowerCase();
    const rows = (await scanBorrowers(req, asOf, (r) => (r.overdueDays > 0 && kindMatch(req)(r) && borrowerMatch(q)(r) ? r : null))).sort((a, b) => b.overdueDays - a.overdueDays);
    return { asOf: iso(asOf), rows, summary: { borrowers: rows.length, emi: sumOf(rows, 'emi'), due: sumOf(rows, 'due'), outstanding: sumOf(rows, 'outstanding') } };
  },
  // what every running borrower still has to pay
  async outstanding(req) {
    const asOf = parseDateOnly(asString(req.query.date)) || startOfToday();
    const q = asString(req.query.q).toLowerCase();
    const rows = (await scanBorrowers(req, asOf, (r) => (r.outstanding > 0 && kindMatch(req)(r) && borrowerMatch(q)(r) ? r : null))).sort((a, b) => b.outstanding - a.outstanding);
    return { asOf: iso(asOf), rows, summary: { borrowers: rows.length, loanAmount: sumOf(rows, 'loanAmount'), paid: sumOf(rows, 'paid'), outstanding: sumOf(rows, 'outstanding') } };
  },
  // any loan whose repayment term has ended and is still due
  async npa(req) {
    const asOf = parseDateOnly(asString(req.query.date)) || startOfToday();
    const q = asString(req.query.q).toLowerCase();
    const staff = asString(req.query.staff).trim().toUpperCase();
    const rows = (await scanBorrowers(req, asOf, (r) => (r.outstanding > 0 && (r.daysPastEnd >= 1 || r.overdueDays >= 90) && kindMatch(req)(r) && borrowerMatch(q)(r) && (!staff || String(r.staff || '').toUpperCase().includes(staff)) ? r : null))).sort((a, b) => a.branch.localeCompare(b.branch) || b.daysPastEnd - a.daysPastEnd || b.overdueDays - a.overdueDays);
    // the last NPA payment of each borrower, so that the admin can revert it
    const last = await EmiPayment.find({ npa: true, status: 'paid', loanPayment: { $in: rows.map((r) => r.loanPaymentId) } }).sort({ createdAt: -1 }).select('loanPayment memberCode receiptNo amountPaise paidOn employeeCode').lean();
    const lastBy = new Map();
    last.forEach((x) => { const k = `${x.loanPayment}|${x.memberCode}`; if (!lastBy.has(k)) lastBy.set(k, x); });
    rows.forEach((r) => {
      const x = lastBy.get(`${r.loanPaymentId}|${r.memberCode}`);
      r.lastNpa = x ? { id: String(x._id), receiptNo: x.receiptNo, amount: rupees(x.amountPaise), date: iso(x.paidOn), staff: x.employeeCode || '' } : null;
    });
    return { asOf: iso(asOf), rows, summary: { borrowers: rows.length, emi: sumOf(rows, 'emi'), outstanding: sumOf(rows, 'outstanding'), loanAmount: sumOf(rows, 'loanAmount') } };
  },
  async emiCollection(req) {
    const q = asString(req.query.q).toLowerCase();
    const staffFilter = asString(req.query.staff).trim().toUpperCase();
    const filter = { status: 'paid', legacy: { $ne: true }, ...branchScope(req), ...dateRange(req, 'paidOn') };
    if (staffFilter) {
      filter.$or = [
        { employeeCode: new RegExp(`^${staffFilter}$`, 'i') },
        { createdByCode: new RegExp(`^${staffFilter}$`, 'i') },
      ];
    }
    const pays = await EmiPayment.find(filter).sort({ paidOn: -1, createdAt: -1 }).limit(20000).populate('branch', 'code').lean();
    const staffCodes = [...new Set(pays.map((e) => e.employeeCode || e.createdByCode).filter(Boolean))];
    const sNames = await staffNames(staffCodes);
    const mobiles = await mobileMap(req, pays.map((e) => e.memberCode));
    const rows = pays.filter((e) => {
      const code = e.employeeCode || e.createdByCode || '';
      const sName = sNames.get(code.toUpperCase()) || '';
      return matches(q, e.receiptNo, e.loanId, e.formId, e.memberCode, e.memberName, code, sName);
    }).map((e) => {
      const code = e.employeeCode || e.createdByCode || '';
      const sName = sNames.get(code.toUpperCase()) || '';
      return {
        mobile: mobiles.get(e.memberCode) || '', key: String(e._id), receiptNo: e.receiptNo, date: iso(e.paidOn), loanId: e.loanId || e.formId, memberCode: e.memberCode, memberName: e.memberName, group: e.group || '', branch: e.branch?.code || '',
        type: e.type, npa: Boolean(e.npa), installments: compactNumbers(e.installments || []), amount: rupees(e.amountPaise), payMode: e.payMode, collectedBy: code || '—', staffName: sName, staff: sName || code || '—',
      };
    });
    const onlineReceive = rows.filter((r) => ['bank', 'upi', 'cheque'].includes(r.payMode)).reduce((s, r) => s + r.amount, 0);
    const offlineReceive = rows.filter((r) => r.payMode === 'cash').reduce((s, r) => s + r.amount, 0);
    const npaReceive = rows.filter((r) => r.npa || r.type === 'npa').reduce((s, r) => s + r.amount, 0);
    const totalAmount = sumOf(rows, 'amount');
    return {
      rows,
      summary: {
        receipts: rows.length,
        amount: totalAmount,
        online: Math.round(onlineReceive * 100) / 100,
        offline: Math.round(offlineReceive * 100) / 100,
        npa: Math.round(npaReceive * 100) / 100,
      },
    };
  },
  async disbursement(req) {
    const q = asString(req.query.q).toLowerCase();
    const staffFilter = asString(req.query.staff).trim().toUpperCase();
    let loans = [];
    // The database sorts and cuts the loans without their schedules (a sort of whole loans with all their installments runs out of memory on a big
    // book), the sort may use the disk, and the staff / branch are filled in afterwards.
    loans = await LoanPayment.aggregate([
      { $match: { status: 'paid', ...branchScope(req), ...dateRange(req, 'paidOn') } },
      { $project: { schedule: 0 } },
      { $sort: { paidOn: -1, createdAt: -1 } },
      { $limit: 20000 },
    ]).allowDiskUse(true);
    await LoanPayment.populate(loans, [
      { path: 'branch', select: 'code' },
      { path: 'requisition', select: 'employeeCode createdBy groupInfo' },
      { path: 'createdBy', select: 'employeeCode name username', model: 'User' },
    ]).catch(() => null);
    const mobiles = await mobileMap(req, loans.map((l) => (l.lines && l.lines[0]?.code) || ''));
    const groupCodes = [...new Set(loans.map((l) => l.group?.code).filter(Boolean))];
    const groupDocs = groupCodes.length ? await Group.find({ code: { $in: groupCodes } }).select('code employeeCode').lean() : [];
    const groupStaffMap = new Map(groupDocs.map((g) => [g.code, g.employeeCode]));

    const staffCodes = [...new Set(loans.map((l) => l.employeeCode || l.requisition?.employeeCode || l.requisition?.groupInfo?.employeeCode || groupStaffMap.get(l.group?.code) || l.createdByCode || l.createdBy?.employeeCode).filter(Boolean))];
    const names = await staffNames(staffCodes);
    const rows = loans.filter((l) => {
      const code = String(l.employeeCode || l.requisition?.employeeCode || l.requisition?.groupInfo?.employeeCode || groupStaffMap.get(l.group?.code) || l.createdByCode || l.createdBy?.employeeCode || '').trim();
      const sName = names.get(code.toUpperCase()) || names.get(String(l.createdBy?._id || '')) || l.createdBy?.name || l.createdBy?.username || '';
      if (staffFilter) {
        const matchCode = code.toUpperCase().includes(staffFilter);
        const matchName = sName.toUpperCase().includes(staffFilter);
        if (!matchCode && !matchName) return false;
      }
      const memberNames = (l.lines || []).map((x) => `${x.code || ''} ${x.name || ''}`);
      return matches(q, l.loanId, l.formId, l.receiptNo, l.group?.name, code, sName, ...memberNames);
    }).map((l) => {
      const code = String(l.employeeCode || l.requisition?.employeeCode || l.requisition?.groupInfo?.employeeCode || groupStaffMap.get(l.group?.code) || l.createdByCode || l.createdBy?.employeeCode || '').trim();
      const sName = names.get(code.toUpperCase()) || names.get(String(l.createdBy?._id || '')) || l.createdBy?.name || l.createdBy?.username || (code && isNaN(code) && code.length > 3 ? code : '');
      const lines = l.lines || [];
      const cashAmt = l.totalCashPaise || l.amountPaise || l.totalAmountPaise || lines.reduce((s, x) => s + (x.amountPaise || 0), 0);
      return {
        mobile: (lines[0]?.code ? mobiles.get(lines[0].code) : '') || '', key: String(l._id), loanId: l.loanId || l.formId, receiptNo: l.receiptNo, date: iso(l.paidOn), branch: l.branch?.code || '', loanType: l.kind === 'group' ? 'group' : l.loanType || l.kind,
        groupName: l.group?.code ? `${l.group.code} — ${l.group.name}` : '', members: lines.map((x) => ({ code: x.code, name: x.name })),
        borrowers: l.group?.code ? `${l.group.code} — ${l.group.name} (${lines.length} members)` : lines.length ? lines.map((x) => `${x.code} ${x.name}`).join(', ') : (l.memberName || l.memberCode || '—'), scheme: l.schemeName || '', mode: l.modeLabel || l.mode,
        installments: l.installments, amount: rupees(l.totalAmountPaise ?? lines.reduce((s, x) => s + (x.amountPaise || 0), 0)), cash: rupees(cashAmt), payMode: l.payMode,
        staff: sName || code || '—', staffName: sName || '', paidBy: code,
      };
    });
    return { rows, summary: { loans: rows.length, amount: sumOf(rows, 'amount'), cash: sumOf(rows, 'cash') } };
  },
  async requisition(req) {
    const q = asString(req.query.q).toLowerCase();
    const status = ['pending', 'approved', 'rejected', 'cancelled'].includes(asString(req.query.status)) ? asString(req.query.status) : 'pending';
    const reqs = await LoanRequisition.find({ isDeleted: false, ...branchScope(req), ...dateRange(req, 'loanDate'), status }).sort({ loanDate: -1, createdAt: -1 }).limit(20000)
      .select('kind formId batchFormId branch loanDate borrower groupInfo memberCount amountPaise totalAmountPaise schemeName mode term status employeeCode requestedAmountPaise createdBy')
      .populate('branch', 'code')
      .populate('createdBy', 'employeeCode name username')
      .lean();
    const codes = [...new Set(reqs.map((r) => r.employeeCode || r.createdBy?.employeeCode || r.createdByCode).filter(Boolean))];
    const names = await staffNames(codes);
    const rows = reqs.filter((r) => {
      const code = String(r.employeeCode || r.createdBy?.employeeCode || '').trim();
      const sName = names.get(code.toUpperCase()) || names.get(String(r.createdBy?._id || '')) || r.createdBy?.name || r.createdBy?.username || '';
      return matches(q, r.formId, r.batchFormId, r.borrower?.code, r.borrower?.name, r.groupInfo?.name, r.groupInfo?.code, r.employeeCode, code, sName, ...(r.groupInfo?.members || []).flatMap((x) => [x.code, x.name]));
    }).map((r) => {
      const code = String(r.employeeCode || r.createdBy?.employeeCode || '').trim();
      const sName = names.get(code.toUpperCase()) || names.get(String(r.createdBy?._id || '')) || r.createdBy?.name || r.createdBy?.username || '';
      return {
        key: String(r._id), formId: r.formId, date: iso(r.loanDate), branch: r.branch?.code || '', loanType: r.kind, groupName: r.kind === 'group' ? `${r.groupInfo?.code || ''} — ${r.groupInfo?.name || ''}` : '', members: r.kind === 'group' ? (r.groupInfo?.members || []).map((x) => ({ code: x.code, name: x.name })) : r.borrower?.code ? [{ code: r.borrower.code, name: r.borrower.name }] : [], applicant: r.kind === 'group' ? `${r.groupInfo?.code || ''} — ${r.groupInfo?.name || ''} (${r.memberCount || 0} members)` : `${r.borrower?.code || ''} ${r.borrower?.name || ''}`,
        mobile: showMobile(req.user, r.borrower?.mobile), scheme: r.schemeName || '', mode: r.mode, term: r.term, amount: rupees(r.totalAmountPaise ?? r.amountPaise), status: r.status, requestedBy: code || r.employeeCode || '', requestedByName: sName || code || r.employeeCode || '',
      };
    });
    return { rows, summary: { requisitions: rows.length, amount: sumOf(rows, 'amount') } };
  },
  async approval(req) {
    const q = asString(req.query.q).toLowerCase();
    const status = ['approved', 'rejected'].includes(asString(req.query.status)) ? asString(req.query.status) : '';

    // Point 39: Exclude loans that are already disbursed from Loan Approval Report
    const paidDisbursements = await LoanPayment.find({ status: 'paid' }).select('requisition formId loanId').lean();
    const disbursedReqIds = new Set(paidDisbursements.map((p) => String(p.requisition)).filter(Boolean));
    const disbursedFormIds = new Set(paidDisbursements.map((p) => String(p.formId)).filter(Boolean));

    const reqs = await LoanRequisition.find({
      isDeleted: false,
      status: status || { $in: ['approved', 'rejected'] },
      disbursedAt: { $in: [null, undefined] },
      ...branchScope(req),
      ...dateRange(req, 'decidedAt'),
    }).sort({ decidedAt: -1 }).limit(20000)
      .select('kind formId branch borrower groupInfo memberCount amountPaise totalAmountPaise requestedAmountPaise schemeName requestedSchemeName status decidedAt decidedByCode decidedBy rejectReason disbursedAt')
      .populate('branch', 'code')
      .populate('decidedBy', 'employeeCode name username')
      .lean();

    // Filter out any that were already disbursed in LoanPayment
    const undisbursedReqs = reqs.filter((r) => !disbursedReqIds.has(String(r._id)) && !disbursedFormIds.has(String(r.formId)));

    const codes = [...new Set(undisbursedReqs.map((r) => r.decidedByCode || r.decidedBy?.employeeCode).filter(Boolean))];
    const names = await staffNames(codes);
    const rows = undisbursedReqs.filter((r) => {
      const code = String(r.decidedByCode || r.decidedBy?.employeeCode || '').trim();
      const sName = names.get(code.toUpperCase()) || names.get(String(r.decidedBy?._id || '')) || r.decidedBy?.name || r.decidedBy?.username || '';
      return matches(q, r.formId, r.borrower?.code, r.borrower?.name, r.groupInfo?.name, r.groupInfo?.code, r.decidedByCode, code, sName);
    }).map((r) => {
      const code = String(r.decidedByCode || r.decidedBy?.employeeCode || '').trim();
      const sName = names.get(code.toUpperCase()) || names.get(String(r.decidedBy?._id || '')) || r.decidedBy?.name || r.decidedBy?.username || '';
      return {
        key: String(r._id), formId: r.formId, date: iso(r.approvalDate || r.decidedAt), branch: r.branch?.code || '', loanType: r.kind, groupName: r.kind === 'group' ? `${r.groupInfo?.code || ''} — ${r.groupInfo?.name || ''}` : '', members: r.kind === 'group' ? (r.groupInfo?.members || []).map((x) => ({ code: x.code, name: x.name })) : r.borrower?.code ? [{ code: r.borrower.code, name: r.borrower.name }] : [], applicant: r.kind === 'group' ? `${r.groupInfo?.code || ''} — ${r.groupInfo?.name || ''} (${r.memberCount || 0} members)` : `${r.borrower?.code || ''} ${r.borrower?.name || ''}`,
        mobile: showMobile(req.user, r.borrower?.mobile), scheme: r.schemeName || '', requested: rupees(r.requestedAmountPaise ?? r.amountPaise), amount: rupees(r.totalAmountPaise ?? r.amountPaise), status: r.status, decidedBy: code || r.decidedByCode || '', decidedByName: sName || code || r.decidedByCode || '',
        reason: r.rejectReason || '', paidOut: r.disbursedAt ? iso(r.disbursedAt) : '',
      };
    });
    return { rows, summary: { decided: rows.length, approved: rows.filter((r) => r.status === 'approved').length, rejected: rows.filter((r) => r.status === 'rejected').length, amount: sumOf(rows.filter((r) => r.status === 'approved'), 'amount') } };
  },
  async memberJoining(req) {
    const q = asString(req.query.q).toLowerCase();
    const members = await Member.find({ ...branchScope(req), ...dateRange(req, 'joiningDate') }).sort({ joiningDate: -1, createdAt: -1 }).limit(20000).select('code name mobile branch joiningDate employeeCode gender district legacyImport').populate('branch', 'code').lean();
    const names = await staffNames(members.map((m) => m.employeeCode).filter(Boolean));
    const rows = members.map((m) => {
      const code = String(m.employeeCode || '').trim();
      const staffName = code ? (names.get(code.toUpperCase()) || '') : '';
      const registeredBy = code ? (staffName ? `${code} — ${staffName}` : code) : '';
      return {
        key: String(m._id), memberCode: m.code, memberName: m.name, mobile: showMobile(req.user, m.mobile), branch: m.branch?.code || '', date: iso(m.joiningDate), gender: m.gender || '', district: m.district || '', employeeCode: code, staffName, registeredBy, fromOldSystem: Boolean(m.legacyImport),
      };
    }).filter((r) => matches(q, r.memberCode, r.memberName, r.mobile, r.employeeCode, r.staffName));
    return { rows, summary: { members: rows.length } };
  },
};
const isNpa = (r) => r.outstanding > 0 && (r.daysPastEnd >= 1 || r.overdueDays >= 90);
const staffNames = async (codes) => {
  const [users, emps] = await Promise.all([
    User.find({}).select('employeeCode name username email').lean(),
    Employee.find({}).select('employeeCode name email').lean(),
  ]);
  const map = new Map();
  users.forEach((u) => {
    const disp = u.name || u.username || '';
    if (u.employeeCode && disp) map.set(String(u.employeeCode).trim().toUpperCase(), disp);
    if (u._id && disp) map.set(String(u._id), disp);
    if (u.username && disp) map.set(String(u.username).trim().toUpperCase(), disp);
    if (u.email && disp) map.set(String(u.email).trim().toUpperCase(), disp);
  });
  emps.forEach((e) => {
    if (e.employeeCode && e.name) map.set(String(e.employeeCode).trim().toUpperCase(), e.name);
    if (e._id && e.name) map.set(String(e._id), e.name);
    if (e.email && e.name) map.set(String(e.email).trim().toUpperCase(), e.name);
  });
  return map;
};
/** The staff wise reports narrowed to the staff searched (code or name). */
const staffFilter = (req, rows) => {
  const t = asString(req.query.staff).trim().toLowerCase();
  return t ? rows.filter((r) => `${r.staff} ${r.staffName}`.toLowerCase().includes(t)) : rows;
};
const rowsByStaff = async (map) => {
  const names = await staffNames([...map.keys()].filter(Boolean));
  return [...map.entries()].map(([code, v]) => ({ key: code || 'none', staff: code || 'Not recorded', staffName: names.get(code) || '', ...v })).sort((a, b) => (b.amount ?? b.outstanding ?? 0) - (a.amount ?? a.outstanding ?? 0));
};
const loanFilterFor = (types) => ({
  $or: types.flatMap((t) => {
    const rx = new RegExp(`^${t}$`, 'i');
    return [{ loanType: rx }, { kind: rx }];
  }),
});

const collectionSheet = (match, byGroup = false, fixedLoanFilter = null) => async (req) => {
  const asOf = parseDateOnly(asString(req.query.date)) || startOfToday();
  const q = asString(req.query.q).toLowerCase();
  // daily or weekly loans; for weekly loans the day of the week they fall due on; and one employee (staff of the loan)
  const mode = ['daily', 'weekly', 'monthly'].includes(asString(req.query.mode).toLowerCase()) ? asString(req.query.mode).toLowerCase() : '';
  const wd = /^[0-6]$/.test(asString(req.query.weekday)) ? Number(asString(req.query.weekday)) : null;
  const staff = asString(req.query.staff).trim().toUpperCase();
  const reqType = asString(req.query.type).trim().toLowerCase();
  const loanFilter = fixedLoanFilter || (reqType ? loanFilterFor([reqType]) : undefined);
  const keep = (r) => match(r, req)
    && (r.due > 0 || r.todayReceive > 0 || (wd !== null && r.mode === 'weekly' && r.weekday === wd && r.outstanding > 0))
    && borrowerMatch(q)(r)
    && (!mode || r.mode === mode)
    && (wd === null || r.mode !== 'weekly' || r.weekday === wd)
    && (!staff || String(r.staff || '').toUpperCase().includes(staff) || String(r.staffCode || '').toUpperCase().includes(staff) || String(r.staffName || '').toUpperCase().includes(staff));
  const rows = (await scanBorrowers(req, asOf, (r) => (keep(r) ? r : null), { sheet: true, loanFilter })).sort((a, b) => a.branch.localeCompare(b.branch) || (byGroup ? String(a.groupCode).localeCompare(String(b.groupCode)) || a.memberCode.localeCompare(b.memberCode) : b.overdueDays - a.overdueDays || a.loanId.localeCompare(b.loanId)));
  return { asOf: iso(asOf), rows, summary: { borrowers: rows.length, due: sumOf(rows, 'due'), todayReceive: sumOf(rows, 'todayReceive'), outstanding: sumOf(rows, 'outstanding') } };
};

Object.assign(REPORTS, {
  personalCollectionSheet: collectionSheet((r) => r.loanType === 'personal', false, loanFilterFor(['personal'])),
  msmeCollectionSheet: collectionSheet((r) => ['business', 'msme'].includes(r.loanType), false, loanFilterFor(['business', 'msme'])),
  // group loans, group by group with the leader
  groupCollectionSheet: collectionSheet((r) => r.loanType === 'group', true, loanFilterFor(['group'])),
  // any kind of loan: all, or one kind (group, personal, business, msme, product)
  allCollectionSheet: collectionSheet((r, req) => { const t = asString(req.query.type).trim().toLowerCase(); return !t || r.loanType === t; }),
  // balance given up: loan settlements with a waiver, and the loans written off by themselves 3 years after the last installment; an auto settle and a death settlement are not written off
  async writeOff(req) {
    const q = asString(req.query.q).toLowerCase();
    const kind = ['loan', 'auto_npa'].includes(asString(req.query.status)) ? asString(req.query.status) : '';
    const sets = kind === 'auto_npa' ? [] : await LoanSettlement.find({ status: 'active', waiverPaise: { $gt: 0 }, kind: { $in: ['loan', 'writeoff'] }, ...branchScope(req), ...dateRange(req, 'settledOn') }).sort({ settledOn: -1 }).limit(20000).populate('branch', 'code').lean();
    const mobiles = await mobileMap(req, sets.map((x) => x.memberCode));
    const rows = sets.filter((x) => matches(q, x.receiptNo, x.loanId, x.formId, x.memberCode, x.memberName, x.group)).map((x) => ({
      mobile: mobiles.get(x.memberCode) || '', key: String(x._id), receiptNo: x.receiptNo, date: iso(x.settledOn), kind: x.kind, loanId: x.loanId || x.formId, memberCode: x.memberCode, memberName: x.memberName, group: x.group || '', branch: x.branch?.code || '',
      outstanding: rupees(x.outstandingPaise), received: rupees(x.amountPaise), writtenOff: rupees(x.waiverPaise), remark: x.remark || x.claimRef || '',
    }));
    // A loan that is 3 years past its last installment and still owes money is written off by itself (NPA, auto): it shows here on that date with what was still due.
    if (!kind || kind === 'auto_npa') {
      const from = parseDateOnly(asString(req.query.from));
      const to = parseDateOnly(asString(req.query.to)) || startOfToday();
      const back = (d) => new Date(Date.UTC(d.getUTCFullYear() - 3, d.getUTCMonth(), d.getUTCDate()));
      const ended = { $lte: back(to), ...(from ? { $gte: back(from) } : {}) };
      const auto = await scanBorrowers(req, to, (r) => (r.outstanding > 0 && r.lastInstallment && matches(q, r.loanId, r.memberCode, r.memberName, r.group) ? r : null), { ended });
      auto.forEach((r) => {
        const end = new Date(`${r.lastInstallment}T00:00:00.000Z`);
        const on = new Date(Date.UTC(end.getUTCFullYear() + 3, end.getUTCMonth(), end.getUTCDate()));
        rows.push({
          mobile: r.mobile, key: `auto3|${r.key}`, receiptNo: '—', date: iso(on), kind: 'auto_npa', loanId: r.loanId, memberCode: r.memberCode, memberName: r.memberName, group: r.group || '', branch: r.branch,
          outstanding: r.outstanding, received: 0, writtenOff: r.outstanding, remark: 'Written off by itself: 3 years after the last installment (still due)',
        });
      });
      rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    }
    return { rows, summary: { loans: rows.length, outstanding: sumOf(rows, 'outstanding'), received: sumOf(rows, 'received'), writtenOff: sumOf(rows, 'writtenOff') } };
  },
  async staffNpa(req) {
    const asOf = parseDateOnly(asString(req.query.date)) || startOfToday();
    const list = await scanBorrowers(req, asOf, (r) => (isNpa(r) ? r : null));
    const by = new Map();
    list.forEach((r) => {
      const v = by.get(r.staff) || { borrowers: 0, loanAmount: 0, outstanding: 0, oldest: 0 };
      v.borrowers += 1; v.loanAmount += r.loanAmount; v.outstanding += r.outstanding; v.oldest = Math.max(v.oldest, r.daysPastEnd);
      by.set(r.staff, v);
    });
    const qs = asString(req.query.q).toLowerCase();
    const rows = staffFilter(req, await rowsByStaff(by)).filter((r) => matches(qs, r.staff, r.staffName));
    rows.forEach((r) => { r.loanAmount = Math.round(r.loanAmount * 100) / 100; r.outstanding = Math.round(r.outstanding * 100) / 100; });
    return { asOf: iso(asOf), rows, noCall: true, summary: { staff: rows.length, borrowers: sumOf(rows, 'borrowers'), outstanding: sumOf(rows, 'outstanding') } };
  },
  // what each staff member collected on NPA loans
  async staffNpaPayment(req) {
    const agg = await EmiPayment.aggregate([
      { $match: { status: 'paid', npa: true, ...branchScope(req), ...dateRange(req, 'paidOn') } },
      // one line per staff member and borrower first, so that the report can name the borrowers who paid
      { $group: { _id: { e: '$employeeCode', m: '$memberCode' }, name: { $first: '$memberName' }, receipts: { $sum: 1 }, amount: { $sum: '$amountPaise' } } },
      { $group: { _id: '$_id.e', receipts: { $sum: '$receipts' }, amount: { $sum: '$amount' }, members: { $push: { code: '$_id.m', name: '$name', receipts: '$receipts', amount: '$amount' } } } },
    ]);
    const by = new Map(agg.map((a) => [a._id || '', {
      receipts: a.receipts,
      amount: rupees(a.amount),
      members: a.members.map((m) => ({ code: m.code, name: m.name || '', receipts: m.receipts, amount: rupees(m.amount) })).sort((x, y) => y.amount - x.amount),
    }]));
    const qs = asString(req.query.q).toLowerCase();
    const rows = staffFilter(req, await rowsByStaff(by)).filter((r) => matches(qs, r.staff, r.staffName, ...(r.members || []).flatMap((m) => [m.code, m.name])));
    return { rows, noCall: true, summary: { staff: rows.length, receipts: sumOf(rows, 'receipts'), amount: sumOf(rows, 'amount') } };
  },
  async staffDisbursement(req) {
    const agg = await LoanPayment.aggregate([
      { $match: { status: 'paid', ...branchScope(req), ...dateRange(req, 'paidOn') } },
      { $group: { _id: '$employeeCode', loans: { $sum: 1 }, borrowers: { $sum: { $size: '$lines' } }, amount: { $sum: { $ifNull: ['$totalAmountPaise', 0] } }, cash: { $sum: { $ifNull: ['$totalCashPaise', 0] } } } },
    ]);
    const by = new Map(agg.map((a) => [a._id || '', { loans: a.loans, borrowers: a.borrowers, amount: rupees(a.amount), cash: rupees(a.cash) }]));
    const qs = asString(req.query.q).toLowerCase();
    const rows = (await rowsByStaff(by)).filter((r) => matches(qs, r.staff, r.staffName));
    return { rows, noCall: true, summary: { staff: rows.length, loans: sumOf(rows, 'loans'), borrowers: sumOf(rows, 'borrowers'), amount: sumOf(rows, 'amount'), cash: sumOf(rows, 'cash') } };
  },
  // Group wise Collection: for every group the EMI received in the dates: how many receipts, from how many members, how much, by whom and when last
  async groupWiseCollection(req) {
    const q = asString(req.query.q).toLowerCase();
    const from = parseDateOnly(asString(req.query.from)) || startOfToday();
    const to = parseDateOnly(asString(req.query.to)) || startOfToday();
    const toEnd = new Date(to.getTime() + 86400000 - 1);
    const agg = await EmiPayment.aggregate([
      { $match: { status: 'paid', legacy: { $ne: true }, group: { $nin: ['', null] }, ...branchScope(req), paidOn: { $gte: from, $lte: toEnd } } },
      // one line per group and member first (the report names every member with what he paid and what he still owes)
      { $group: { _id: { g: '$group', m: '$memberCode' }, name: { $first: '$memberName' }, branch: { $first: '$branch' }, receipts: { $sum: 1 }, amount: { $sum: '$amountPaise' }, staff: { $addToSet: '$employeeCode' }, last: { $max: '$paidOn' } } },
      { $group: { _id: '$_id.g', branch: { $first: '$branch' }, receipts: { $sum: '$receipts' }, amount: { $sum: '$amount' }, members: { $push: { code: '$_id.m', name: '$name', receipts: '$receipts', amount: '$amount' } }, staff: { $push: '$staff' }, last: { $max: '$last' } } },
    ]);
    agg.forEach((g) => { g.staff = [...new Set(g.staff.flat())]; });
    // what each member of those groups still owes as on the last date of the report (the installments that fell due and are not paid)
    const dueBy = new Map(); // group code -> Map(member code -> { name, due, dueCount })
    const wanted = [...new Set(agg.map((g) => String(g._id).split(' — ')[0].toUpperCase()))];
    {
      // the loans of those groups only (a full scan of every loan is slow): the installments that fell due up to the last date, less what was paid
      const dEnd = new Date(to.getTime() + 86400000 - 1);
      // the database adds up the installments that fell due, so that the schedules themselves are not sent over
      const loans = await LoanPayment.aggregate([
        { $match: { status: 'paid', 'group.code': { $in: wanted }, ...branchScope(req), 'schedule.dueDate': { $lte: dEnd } } },
        { $project: {
          group: { code: '$group.code' },
          lines: { code: 1, name: 1, extraEmiPaise: 1 },
          dueCount: { $size: { $filter: { input: '$schedule', as: 's', cond: { $lte: ['$$s.dueDate', dEnd] } } } },
          firstInstallment: { $ifNull: [{ $arrayElemAt: ['$schedule.installmentPaise', 0] }, 0] },
          dueInstallments: { $sum: { $map: { input: { $filter: { input: '$schedule', as: 's', cond: { $lte: ['$$s.dueDate', dEnd] } } }, as: 'd', in: '$$d.installmentPaise' } } },
        } },
      ]);
      const ids = loans.map((l) => l._id);
      const closed = new Set((await LoanSettlement.find({ loanPayment: { $in: ids }, status: 'active' }).select('loanPayment memberCode').lean()).map((x) => `${x.loanPayment}|${x.memberCode}`));
      const paid = new Map((await EmiPayment.aggregate([
        { $match: { loanPayment: { $in: ids }, status: 'paid' } },
        { $group: { _id: { l: '$loanPayment', m: '$memberCode' }, t: { $sum: '$amountPaise' } } },
      ])).map((x) => [`${x._id.l}|${x._id.m}`, x.t]));
      for (const l of loans) {
        for (const line of l.lines || []) {
          const key = `${l._id}|${line.code}`;
          if (closed.has(key)) continue;
          const emi = (l.firstInstallment || 0) + (line.extraEmiPaise || 0);
          const owed = (l.dueInstallments || 0) + (line.extraEmiPaise || 0) * (l.dueCount || 0) - (paid.get(key) || 0);
          if (owed <= 0) continue;
          const gk = String(l.group?.code || '').toUpperCase();
          if (!dueBy.has(gk)) dueBy.set(gk, new Map());
          const m = dueBy.get(gk);
          const cur = m.get(line.code) || { name: line.name, due: 0, dueCount: 0 };
          cur.due += owed / 100; cur.dueCount += emi > 0 ? Math.ceil(owed / emi) : 0;
          m.set(line.code, cur);
        }
      }
    }
    const branches = new Map((await Branch.find({}).select('code').lean()).map((b) => [String(b._id), b.code]));
    const staffCodes = [...new Set(agg.flatMap((g) => g.staff).filter(Boolean))];
    const sNames = await staffNames(staffCodes);
    // every member of the group who paid or who owes, with what he paid (in the dates) and what he owes
    const memberRows = (g) => {
      const owes = dueBy.get(String(g._id).split(' — ')[0].toUpperCase()) || new Map();
      const out = new Map(g.members.map((m) => [m.code, { code: m.code, name: m.name || '', receipts: m.receipts, collected: rupees(m.amount), due: 0, dueCount: 0 }]));
      owes.forEach((v, code) => {
        const cur = out.get(code) || { code, name: v.name || '', receipts: 0, collected: 0, due: 0, dueCount: 0 };
        cur.due = Math.round(v.due * 100) / 100; cur.dueCount = v.dueCount;
        out.set(code, cur);
      });
      return [...out.values()].sort((a, b) => b.due - a.due || a.name.localeCompare(b.name));
    };
    const rows = agg.map((g) => {
      const staffList = g.staff.filter(Boolean).sort().map((code) => {
        const name = sNames.get(String(code).toUpperCase());
        return name ? `${code} — ${name}` : code;
      }).join(', ');
      return {
        key: g._id,
        group: g._id,
        branch: branches.get(String(g.branch)) || '',
        receipts: g.receipts,
        members: g.members.length,
        collected: rupees(g.amount),
        due: Math.round(((memberRows(g).reduce((t, m) => t + m.due, 0)) * 100)) / 100,
        memberRows: memberRows(g),
        collectedBy: staffList || '—',
        lastDate: iso(g.last),
      };
    }).filter((g) => matches(q, g.group, g.branch, g.collectedBy)).sort((a, b) => a.group.localeCompare(b.group));
    return { rows, noCall: true, summary: { groups: rows.length, receipts: sumOf(rows, 'receipts'), collected: sumOf(rows, 'collected'), due: sumOf(rows, 'due') } };
  },
  // per group: the EMI that fell due in the period (demand), what was collected, and the share collected (CDS: collection and demand statement)
  async groupCollection(req) {
    const from = parseDateOnly(asString(req.query.from)) || startOfToday();
    const to = parseDateOnly(asString(req.query.to)) || startOfToday();
    const toEnd = new Date(to.getTime() + 86400000 - 1);
    const q = asString(req.query.q).toLowerCase();
    const type = asString(req.query.type).toLowerCase();
    const staffFilterVal = asString(req.query.staff).trim().toUpperCase();

    const loanFilter = { status: 'paid', ...branchScope(req) };
    if (type) {
      loanFilter.$or = [{ loanType: type }, { kind: type }];
    }
    const ids = (await LoanPayment.find(loanFilter).select('_id').limit(20000).lean()).map((x) => x._id);
    const branches = new Map((await Branch.find({}).select('code').lean()).map((b) => [String(b._id), b.code]));

    // Pre-fetch all groups to resolve center leader, meeting day and assigned staff for old software CDS format
    const allGroups = await Group.find({ isDeleted: { $ne: true } }).select('code name leaderName leaderMobile employeeCode center meetingType').lean();
    const groupMeta = new Map();
    allGroups.forEach((g) => {
      if (g.code) groupMeta.set(g.code.toUpperCase(), g);
    });

    const staffCodes = [...new Set(allGroups.map((g) => g.employeeCode).filter(Boolean))];
    const staffMap = await staffNames(staffCodes);

    const groups = new Map();
    const at = (l) => {
      const gCode = (l.group?.code || '').toUpperCase();
      const gName = l.group?.name || gCode;
      const k = gCode ? `${gCode} — ${gName}` : (l.loanType ? `${l.loanType.toUpperCase()} Loans` : 'Other Loans');
      if (!groups.has(k)) {
        const gm = groupMeta.get(gCode);
        const code = gm?.employeeCode || l.employeeCode || '';
        const name = code ? staffMap.get(code.toUpperCase()) : '';
        const staffDisplay = name ? `${code} — ${name}` : code || '—';
        groups.set(k, {
          key: k,
          group: k,
          groupCode: gCode || '—',
          groupName: gName,
          centerLeader: [gm?.leaderName, gm?.center].filter(Boolean).join(' • ') || '—',
          staff: staffDisplay,
          staffCode: code,
          staffName: name || '',
          branch: branches.get(String(l.branch)) || '',
          members: new Set(),
          demand: 0,
          collected: 0,
        });
      }
      return groups.get(k);
    };

    for (let i = 0; i < ids.length; i += 250) {
      // eslint-disable-next-line no-await-in-loop
      const loans = await LoanPayment.find({ _id: { $in: ids.slice(i, i + 250) } }).select('branch group employeeCode lines schedule.dueDate schedule.installmentPaise').lean();
      loans.forEach((l) => {
        const g = at(l);
        const inRange = l.schedule.filter((x) => new Date(x.dueDate) >= from && new Date(x.dueDate) <= toEnd);
        if (!inRange.length) return;
        l.lines.forEach((line) => {
          g.members.add(line.code);
          g.demand += inRange.reduce((sum, x) => sum + x.installmentPaise + (line.extraEmiPaise || 0), 0);
        });
      });
    }

    const coll = await EmiPayment.aggregate([
      { $match: { status: 'paid', group: { $ne: '' }, ...branchScope(req), paidOn: { $gte: from, $lte: toEnd } } },
      { $group: { _id: '$group', amount: { $sum: '$amountPaise' } } },
    ]);

    coll.forEach((c) => {
      if (groups.has(c._id)) {
        groups.get(c._id).collected = c.amount;
      } else {
        const rawCode = String(c._id).split('—')[0].trim().toUpperCase();
        const gm = groupMeta.get(rawCode);
        const code = gm?.employeeCode || '';
        const name = code ? staffMap.get(code.toUpperCase()) : '';
        const staffDisplay = name ? `${code} — ${name}` : code || '—';
        groups.set(c._id, {
          key: c._id,
          group: c._id,
          groupCode: rawCode || '—',
          groupName: c._id,
          centerLeader: [gm?.leaderName, gm?.center].filter(Boolean).join(' • ') || '—',
          staff: staffDisplay,
          staffCode: code,
          staffName: name || '',
          branch: '',
          members: new Set(),
          demand: 0,
          collected: c.amount,
        });
      }
    });

    const rows = [...groups.values()]
      .filter((g) => (g.demand || g.collected) && (!staffFilterVal || String(g.staff || '').toUpperCase().includes(staffFilterVal) || String(g.staffName || '').toUpperCase().includes(staffFilterVal)) && matches(q, g.group, g.groupCode, g.groupName, g.branch, g.centerLeader, g.staff))
      .map((g) => {
        const dem = rupees(g.demand);
        const col = rupees(g.collected);
        const shortage = dem > col ? Math.round((dem - col) * 100) / 100 : 0;
        const advance = col > dem ? Math.round((col - dem) * 100) / 100 : 0;
        const balance = Math.round((dem - col) * 100) / 100;
        const efficiency = dem ? Math.round((col / dem) * 1000) / 10 : null;
        return {
          key: g.key,
          group: g.group,
          groupCode: g.groupCode,
          groupName: g.groupName,
          centerLeader: g.centerLeader,
          staff: g.staff,
          branch: g.branch,
          members: g.members.size,
          demand: dem,
          collected: col,
          shortage,
          advance,
          balance,
          efficiency,
        };
      })
      .sort((a, b) => a.group.localeCompare(b.group));

    const totalDemand = sumOf(rows, 'demand');
    const totalCollected = sumOf(rows, 'collected');
    const totalShortage = sumOf(rows, 'shortage');
    const totalAdvance = sumOf(rows, 'advance');

    return {
      rows,
      summary: {
        groups: rows.length,
        demand: totalDemand,
        collected: totalCollected,
        shortage: totalShortage,
        advance: totalAdvance,
        balance: Math.round((totalDemand - totalCollected) * 100) / 100,
        overallEfficiency: totalDemand > 0 ? Math.round((totalCollected / totalDemand) * 1000) / 10 : 0,
      },
    };
  },
  // Employee Performance Report (matching Employee App Personal Report)
  async employeePerformance(req) {
    const q = asString(req.query.q).toLowerCase();
    const bScope = branchScope(req);
    const from = parseDateOnly(asString(req.query.from)) || startOfToday();
    const to = parseDateOnly(asString(req.query.to)) || startOfToday();
    const toEnd = new Date(to.getTime() + DAY - 1);
    const range = { $gte: from, $lte: toEnd };

    const [emps, blockedList, branches, disbAgg, memAgg, grpAgg, emiAgg, prodAgg, settlements] = await Promise.all([
      Employee.find({ isDeleted: false, status: 'active', isBlocked: { $ne: true }, ...bScope }).select('employeeCode name branch').populate('branch', 'code name').lean(),
      blockedCodes(),
      Branch.find({}).select('code name').lean(),
      LoanPayment.aggregate([
        { $match: { status: 'paid', ...bScope, paidOn: range } },
        {
          $group: {
            _id: { $toUpper: { $ifNull: ['$employeeCode', ''] } },
            amt: { $sum: { $ifNull: ['$totalAmountPaise', '$amountPaise'] } },
            count: { $sum: { $cond: [{ $gt: [{ $size: { $ifNull: ['$lines', []] } }, 0] }, { $size: { $ifNull: ['$lines', []] } }, 1] } },
          },
        },
      ]),
      Member.aggregate([
        { $match: { isDeleted: false, ...bScope, joiningDate: range } },
        { $group: { _id: { $toUpper: { $ifNull: ['$employeeCode', ''] } }, n: { $sum: 1 } } },
      ]),
      Group.aggregate([
        { $match: { isDeleted: false, ...bScope, openingDate: range } },
        { $group: { _id: { $toUpper: { $ifNull: ['$employeeCode', ''] } }, n: { $sum: 1 } } },
      ]),
      EmiPayment.aggregate([
        { $match: { status: 'paid', legacy: { $ne: true }, ...bScope, paidOn: range } },
        {
          $group: {
            _id: { $toUpper: { $ifNull: ['$employeeCode', ''] } },
            col: { $sum: { $cond: [{ $eq: ['$npa', true] }, 0, '$amountPaise'] } },
            npa: { $sum: { $cond: [{ $eq: ['$npa', true] }, '$amountPaise', 0] } },
          },
        },
      ]),
      ProductSaleOrder.aggregate([
        { $match: { isDeleted: { $ne: true }, status: { $in: ['approved', 'completed'] }, ...bScope, createdAt: range } },
        {
          $group: {
            _id: { $toUpper: { $ifNull: ['$employeeCode', ''] } },
            qty: { $sum: { $ifNull: ['$quantity', 1] } },
            amt: { $sum: { $ifNull: ['$totalAmountPaise', { $multiply: [{ $ifNull: ['$totalAmount', 0] }, 100] }] } },
          },
        },
      ]),
      LoanSettlement.find({ status: 'active', ...bScope, settledOn: range })
        .select('kind loanPayment verifier createdBy')
        .populate('loanPayment', 'employeeCode isNpa')
        .populate('createdBy', 'employeeCode')
        .lean(),
    ]);

    const blockedSet = new Set((blockedList || []).map((c) => String(c || '').trim().toUpperCase()).filter(Boolean));
    const branchMap = new Map(branches.map((b) => [String(b._id), b.code || '']));
    const map = new Map();
    const ensure = (code, name = '', branch = '') => {
      const k = String(code || '').trim().toUpperCase();
      if (!k || blockedSet.has(k)) return null;
      if (!map.has(k)) {
        map.set(k, {
          key: k,
          branch,
          staffName: name,
          staff: k,
          disburseCount: 0,
          disburse: 0,
          newMembers: 0,
          newGroups: 0,
          collection: 0,
          npaReceive: 0,
          npaLoanClose: 0,
          loanSettlement: 0,
          productSell: 0,
          productSellAmount: 0,
        });
      }
      const r = map.get(k);
      if (name && !r.staffName) r.staffName = name;
      if (branch && !r.branch) r.branch = branch;
      return r;
    };

    emps.forEach((e) => ensure(e.employeeCode, e.name, e.branch?.code || branchMap.get(String(e.branch)) || ''));
    disbAgg.forEach((x) => { const r = ensure(x._id); if (r) { r.disburse = rupees(x.amt); r.disburseCount = x.count || 0; } });
    memAgg.forEach((x) => { const r = ensure(x._id); if (r) r.newMembers = x.n || 0; });
    grpAgg.forEach((x) => { const r = ensure(x._id); if (r) r.newGroups = x.n || 0; });
    emiAgg.forEach((x) => { const r = ensure(x._id); if (r) { r.collection = rupees(x.col); r.npaReceive = rupees(x.npa); } });
    prodAgg.forEach((x) => { const r = ensure(x._id); if (r) { r.productSell = x.qty || 0; r.productSellAmount = rupees(x.amt); } });
    settlements.forEach((s) => {
      const staffCode = s.loanPayment?.employeeCode || s.verifier?.code || s.createdBy?.employeeCode;
      const r = ensure(staffCode);
      if (!r) return;
      if (s.kind === 'loan') r.loanSettlement += 1;
      if (s.loanPayment?.isNpa || s.kind === 'writeoff' || s.kind === 'auto') r.npaLoanClose += 1;
    });

    const names = await staffNames([...map.keys()]);
    const rows = [...map.values()]
      .map((r) => ({ ...r, staffName: r.staffName || names.get(r.staff) || '' }))
      .filter((r) => matches(q, r.branch, r.staff, r.staffName))
      .sort((a, b) => a.branch.localeCompare(b.branch) || a.staff.localeCompare(b.staff));

    return {
      rows,
      noCall: true,
      summary: {
        staff: rows.length,
        disburseCount: sumOf(rows, 'disburseCount'),
        disburse: sumOf(rows, 'disburse'),
        newMembers: sumOf(rows, 'newMembers'),
        newGroups: sumOf(rows, 'newGroups'),
        collection: sumOf(rows, 'collection'),
        npaReceive: sumOf(rows, 'npaReceive'),
        npaLoanClose: sumOf(rows, 'npaLoanClose'),
        loanSettlement: sumOf(rows, 'loanSettlement'),
        productSell: sumOf(rows, 'productSell'),
        productSellAmount: sumOf(rows, 'productSellAmount'),
      },
    };
  },
});
const NAMES = { due: 'due', overdue: 'overdue', outstanding: 'outstanding', npa: 'npa', 'personal-collection-sheet': 'personalCollectionSheet', 'msme-collection-sheet': 'msmeCollectionSheet', 'group-collection-sheet': 'groupCollectionSheet', 'collection-sheet': 'allCollectionSheet', 'write-off': 'writeOff', 'staff-npa': 'staffNpa', 'staff-npa-payment': 'staffNpaPayment', 'staff-disbursement': 'staffDisbursement', 'employee-performance': 'employeePerformance', 'group-collection': 'groupCollection', 'group-wise-collection': 'groupWiseCollection', 'emi-collection': 'emiCollection', disbursement: 'disbursement', requisition: 'requisition', approval: 'approval', 'member-joining': 'memberJoining' };

/** Loan account ledger: a loan ID gives the loan, every borrower's installments and every receipt. */
async function loanLedger(req) {
  const id = asString(req.query.loanId).toUpperCase();
  if (id.length < 3) throw new HttpError(422, 'Enter the Loan ID', { loanId: 'Enter the Loan ID' });
  const p = await LoanPayment.findOne({ status: 'paid', $or: [{ loanId: id }, { formId: id }, { receiptNo: id }], ...branchFilter(req.user) }).select('_id').lean();
  if (!p) throw new HttpError(404, 'No loan with this ID (or it is not in your branches)', { loanId: 'Loan not found' });
  const detail = await new Promise((resolve, reject) => {
    loanDetail({ user: req.user, params: { id: String(p._id) } }, { json: resolve }).catch(reject);
  });
  const receipts = await EmiPayment.find({ loanPayment: p._id, status: 'paid' }).sort({ paidOn: 1, createdAt: 1 }).select('receiptNo paidOn memberCode memberName amountPaise payMode type installments employeeCode createdBy').populate('createdBy', 'employeeCode name username').lean();
  const names = await staffNames(receipts.map((e) => e.employeeCode || e.createdBy?.employeeCode).filter(Boolean));
  const settled = await LoanSettlement.find({ loanPayment: p._id, status: 'active' }).select('kind receiptNo memberCode settledOn amountPaise waiverPaise').lean();
  return {
    ...detail,
    receipts: receipts.map((e) => {
      const code = String(e.employeeCode || e.createdBy?.employeeCode || '').trim();
      const byName = (code ? names.get(code.toUpperCase()) : '') || e.createdBy?.name || e.createdBy?.username || '';
      return {
        receiptNo: e.receiptNo,
        date: iso(e.paidOn),
        memberCode: e.memberCode,
        memberName: e.memberName,
        installments: (e.installments || []).join(', '),
        amount: rupees(e.amountPaise),
        payMode: e.payMode,
        type: e.type,
        by: code,
        byName,
      };
    }),
    settlements: settled.map((s) => ({ kind: s.kind, receiptNo: s.receiptNo, memberCode: s.memberCode, date: iso(s.settledOn), amount: rupees(s.amountPaise), waiver: rupees(s.waiverPaise) })),
  };
}

export async function report(req, res) {
  const name = asString(req.params.name);
  if (name === 'loan-ledger') return res.json(await loanLedger(req));
  const fn = REPORTS[NAMES[name]];
  if (!fn) throw new HttpError(404, 'Unknown report');
  const q = { ...req.query };
  delete q.poll;
  const heavy = ['due', 'overdue', 'outstanding', 'npa', 'staff-npa', 'personal-collection-sheet', 'msme-collection-sheet', 'group-collection-sheet', 'collection-sheet', 'group-collection', 'group-wise-collection'].includes(name);
  let out;
  if (heavy) {
    const r = await slowRun(`report|${name}|${req.user._id}|${JSON.stringify(q)}`, () => fn(req), { poll: req.query.poll === '1' });
    if (!r.done) return res.status(202).json({ pending: true });
    out = r.data;
  } else out = await fn(req);
  out = { ...out, rows: out.rows.map((r) => ({ ...r })) }; // a report kept for a poll is not changed by the call marks below
  const total = out.rows.length;
  const rows = out.rows.slice(0, MAX_ROWS);
  // a call is marked for the date of the report: a call on one date does not show on another (calls from before this was kept count for the day they were made)
  const callDate = reportDate(req.query.date || req.query.to);
  const calls = out.noCall ? [] : await ReportCall.find({ report: name, key: { $in: rows.map((r) => r.key) }, $or: [{ date: callDate }, { date: { $in: ['', null] } }, { date: { $exists: false } }] }).lean();
  const byKey = new Map();
  calls.filter((c) => c.date === callDate || (!c.date && iso(c.lastCalledAt) === callDate)).forEach((c) => { if (!byKey.has(c.key) || c.date === callDate) byKey.set(c.key, c); });
  rows.forEach((r) => {
    const c = byKey.get(r.key);
    r.call = c ? { at: c.lastCalledAt, by: c.lastCalledByCode || '', count: c.count || 1, note: c.note || '' } : null;
  });
  res.json({ report: name, ...out, rows, total, truncated: total > rows.length });
}

/** "Call done": the borrower of a row was called. */
const reportDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(asString(v)) ? asString(v) : iso(startOfToday()));

export async function callDone(req, res) {
  const b = req.body || {};
  const name = asString(b.report);
  const key = asString(b.key);
  if (!Object.keys(NAMES).includes(name) || !key) throw new HttpError(422, 'Unknown report row');
  const date = reportDate(b.date);
  const c = await ReportCall.findOneAndUpdate(
    { report: name, key, date },
    { $set: { lastCalledAt: new Date(), lastCalledByCode: req.user.employeeCode || '', lastCalledBy: req.user._id, note: asString(b.note).slice(0, 200) }, $inc: { count: 1 } },
    { upsert: true, new: true }
  );
  await audit(req, { action: 'report.callDone', entity: 'ReportCall', entityId: c._id, after: { report: name, key, date, count: c.count } });
  res.json({ call: { at: c.lastCalledAt, by: c.lastCalledByCode, count: c.count, note: c.note || '' } });
}

/**
 * NPA payment: money received on a loan that is NPA (a 120-day loan still due after its last installment). It goes to the earliest unpaid installments like any EMI,
 * and shows as "NPA receive" in the Cashbook.
 */
export async function npaPayment(req, res) {
  const b = req.body || {};
  const p = await loadLoan(req, asString(b.loan));
  const line = p.lines.find((l) => l.code === asString(b.member));
  if (!line) throw new HttpError(422, 'Select the borrower', { member: 'Select the borrower' });
  const today = startOfToday();
  const st = await borrowerState(p, line, today);
  const npa = p.emiEndDate < today && st.totals.outstanding > 0 && !st.settled;
  if (!npa) throw new HttpError(409, 'This loan is not NPA (the loan repayment period has not ended or it is already settled)');
  const amountPaise = toMinor(typeof b.amount === 'number' ? String(b.amount) : asString(b.amount));
  if (amountPaise === null || amountPaise < 100) throw new HttpError(422, 'Enter the amount (₹1 or more, up to 2 decimals)', { amount: 'Enter the amount (₹1 or more, up to 2 decimals)' });
  if (amountPaise > st.totals.outstanding) throw new HttpError(422, 'The amount is more than what is outstanding', { amount: `The borrower owes only ₹${st.totals.outstanding / 100}` });
  const payMode = asString(b.payMode) || 'cash';
  if (!['cash', 'bank', 'upi', 'cheque'].includes(payMode)) throw new HttpError(422, 'Select how the payment is made', { payMode: 'Select how the payment is made' });
  const bankAccount = await readBankAccount(b, payMode);
  // the staff member who gets the credit of the recovery: it counts in their NPA recovery target and 10% of it goes to their salary slip
  let staffCode = '';
  if (asString(b.employee)) {
    // the staff the dialog offers: the working employees, and the staff brought over from the old system (their HR record may say left, or they have none)
    const code = asString(b.employee).toUpperCase();
    const emp = await Employee.findOne({ employeeCode: code, isDeleted: false }).select('employeeCode status').lean();
    const oldStaff = await User.exists({ employeeCode: code, legacyImport: true });
    const blocked = (await blockedCodes()).includes(code);
    if (blocked || (!oldStaff && !(emp && emp.status === 'active'))) throw new HttpError(422, 'Select the staff member from the list', { employee: 'Select the staff member from the list' });
    staffCode = code;
  }
  const doc = await receive(req, p, line, { amountPaise, paidOn: today, payMode, reference: asString(b.reference), bankAccount, npa: true, employeeCode: staffCode });
  await audit(req, { action: 'report.npaPayment', entity: 'EmiPayment', entityId: doc._id, after: { loan: p.loanId, member: line.code, amount: amountPaise / 100, staff: staffCode || req.user.employeeCode } });
  res.status(201).json({ receiptNo: doc.receiptNo, outstanding: Math.max(st.totals.outstanding - amountPaise, 0) / 100 });
}

/**
 * Write off an NPA loan (admin only): the company gives up the balance. The borrower's loan is closed (no EMI, no due, not in the NPA list or the
 * collection any more), the member is blocked, and the balance stays on his record: shown in the requisition and in the Borrower Synopsis, where it can
 * still be paid. After the admin unblocks him he can ask for a new loan.
 */
export async function npaWriteOff(req, res) {
  const b = req.body || {};
  if (!isAdmin(req.user)) throw new HttpError(403, 'Only the admin can write off a loan');
  const p = await loadLoan(req, asString(b.loan));
  const line = p.lines.find((l) => l.code === asString(b.member));
  if (!line) throw new HttpError(422, 'Select the borrower', { member: 'Select the borrower' });
  const today = startOfToday();
  const st = await borrowerState(p, line, today);
  if (st.settled) throw new HttpError(409, 'This loan is already settled or written off');
  if (!(p.emiEndDate < today && st.totals.outstanding > 0)) throw new HttpError(409, 'Only an NPA loan (repayment period over, balance still due) can be written off');
  const remark = asString(b.remark).slice(0, 200);
  if (remark.length < 3) throw new HttpError(422, 'Enter the reason for the write-off', { remark: 'Enter the reason (3–200 characters)' });
  const outstanding = st.totals.outstanding;
  const set = await LoanSettlement.create({
    kind: 'writeoff', receiptNo: await generateCode('settlementReceipt'), loanPayment: p._id, loanId: p.loanId, formId: p.formId, branch: p.branch._id || p.branch,
    member: line.member, memberCode: line.code, memberName: line.name, group: p.group?.code ? `${p.group.code} — ${p.group.name}` : '',
    outstandingPaise: outstanding, amountPaise: 0, waiverPaise: outstanding, settledOn: today, remark, createdBy: req.user._id,
  });
  // (updated in place, not saved as a whole: a member brought over from the old system may lack details a save would check)
  const memberId = line.member?._id || line.member;
  const m = await Member.findById(memberId).select('isBlocked').lean();
  if (m) {
    await Member.updateOne({ _id: memberId }, {
      $inc: { 'writeOff.totalPaise': outstanding },
      $set: { 'writeOff.at': today, 'writeOff.byCode': req.user.employeeCode || '', isBlocked: true },
      $push: {
        'writeOff.loans': { loanPayment: p._id, loanId: p.loanId, paise: outstanding, at: today, remark },
        ...(m.isBlocked ? {} : { blockHistory: { action: 'block', reason: `Loan ${p.loanId} written off by the company: ${remark}`.slice(0, 200), at: new Date(), by: req.user._id, byCode: req.user.employeeCode || '' } }),
      },
    });
  }
  await audit(req, { action: 'report.npaWriteOff', entity: 'LoanSettlement', entityId: set._id, after: { loan: p.loanId, member: line.code, amount: outstanding / 100, remark } });
  res.status(201).json({ receiptNo: set.receiptNo, writtenOff: outstanding / 100 });
}

/**
 * Takes a write-off back (admin only): the loan is open again with the balance it had, the written-off balance leaves the member's record and, when
 * nothing else is written off, the member is unblocked (the write-off blocked him). Not possible once part of the written-off balance was paid.
 */
export async function npaWriteOffRevert(req, res) {
  if (!isAdmin(req.user)) throw new HttpError(403, 'Only the admin can take back a write-off');
  const b = req.body || {};
  if (!mongoose.isValidObjectId(asString(b.settlement))) throw new HttpError(404, 'Write-off not found');
  const reason = asString(b.reason);
  if (reason.length < 3 || reason.length > 200) throw new HttpError(422, 'Enter the reason', { reason: 'Enter the reason (3–200 characters)' });
  const set = await LoanSettlement.findOne({ _id: b.settlement, kind: 'writeoff', status: 'active' });
  if (!set) throw new HttpError(404, 'Write-off not found (or it is already taken back)');
  const m = set.member ? await Member.findById(set.member).select('writeOff isBlocked blockHistory').lean() : null;
  const left = (m?.writeOff?.totalPaise || 0) - set.outstandingPaise;
  if (m && (m.writeOff?.paidPaise || 0) > Math.max(left, 0)) throw new HttpError(409, 'Part of the written-off balance has been paid. It cannot be taken back.');
  set.status = 'cancelled';
  set.cancelReason = reason;
  set.cancelledAt = new Date();
  await set.save();
  if (m) {
    const clear = left <= 0;
    const lastBlock = (m.blockHistory || []).filter((x) => x.action === 'block').slice(-1)[0];
    const unblock = clear && m.isBlocked && /written off/i.test(lastBlock?.reason || '');
    await Member.updateOne({ _id: set.member }, {
      $inc: { 'writeOff.totalPaise': -set.outstandingPaise },
      $pull: { 'writeOff.loans': { loanPayment: set.loanPayment } },
      ...(unblock ? { $set: { isBlocked: false }, $push: { blockHistory: { action: 'unblock', reason: `Write-off of loan ${set.loanId} taken back: ${reason}`.slice(0, 200), at: new Date(), by: req.user._id, byCode: req.user.employeeCode || '' } } } : {}),
    });
  }
  await audit(req, { action: 'report.npaWriteOffRevert', entity: 'LoanSettlement', entityId: set._id, after: { loan: set.loanId, member: set.memberCode, amount: set.outstandingPaise / 100, reason } });
  res.json({ reverted: set.outstandingPaise / 100 });
}

/** A payment of the written-off balance of a member (Borrower Synopsis → Pay due): it goes to the cashbook as an NPA receipt. */
export async function writeOffPayment(req, res) {
  const b = req.body || {};
  if (!mongoose.isValidObjectId(asString(b.member))) throw new HttpError(404, 'Member not found');
  const m = await Member.findOne({ _id: b.member, isDeleted: false, ...branchFilter(req.user) });
  if (!m) throw new HttpError(404, 'Member not found');
  const left = (m.writeOff?.totalPaise || 0) - (m.writeOff?.paidPaise || 0);
  if (left <= 0) throw new HttpError(409, 'This member has no written-off balance to pay');
  const amountPaise = toMinor(typeof b.amount === 'number' ? String(b.amount) : asString(b.amount));
  if (amountPaise === null || amountPaise < 100) throw new HttpError(422, 'Enter the amount (₹1 or more, up to 2 decimals)', { amount: 'Enter the amount (₹1 or more, up to 2 decimals)' });
  if (amountPaise > left) throw new HttpError(422, 'The amount is more than the written-off balance', { amount: `The balance is only ₹${left / 100}` });
  const payMode = asString(b.payMode) || 'cash';
  if (!['cash', 'bank', 'upi', 'cheque'].includes(payMode)) throw new HttpError(422, 'Select how the payment is made', { payMode: 'Select how the payment is made' });
  const bankAccount = await readBankAccount(b, payMode);
  const receiptNo = await generateCode('settlementReceipt');
  const date = await defaultWorkDate(m.branch, req.user);
  await CashEntry.create({ branch: m.branch, date, side: 'receive', category: 'npa_receive', amountPaise, mode: payMode, bankAccount, remark: `Written-off balance of ${m.code} ${m.name} (${receiptNo})`.slice(0, 200), enteredByCode: req.user.employeeCode || '', createdBy: req.user._id });
  await Member.updateOne({ _id: m._id }, { $inc: { 'writeOff.paidPaise': amountPaise }, $push: { 'writeOff.payments': { receiptNo, amountPaise, paidOn: date, payMode, byCode: req.user.employeeCode || '' } } });
  await audit(req, { action: 'member.writeOffPayment', entity: 'Member', entityId: m._id, after: { code: m.code, amount: amountPaise / 100, receiptNo } });
  res.status(201).json({ receiptNo, due: (left - amountPaise) / 100 });
}

/** Staff options for report filters: all active employees and users with staff code. */
export async function reportStaffOptions(req, res) {
  const branch = mongoose.isValidObjectId(req.query.branch) ? req.query.branch : null;
  const filter = { isDeleted: false, status: 'active', isBlocked: { $ne: true } };
  if (branch) {
    filter.$or = [{ branch }, { supervisedBranches: branch }];
  } else if (!isAdmin(req.user) && req.user.branches?.length) {
    filter.$or = [{ branch: { $in: req.user.branches } }, { supervisedBranches: { $in: req.user.branches } }];
  }
  const emps = await Employee.find(filter).populate('branch', 'code name').select('employeeCode name branch').sort({ employeeCode: 1 }).lean();
  const uFilter = { employeeCode: { $exists: true, $ne: '' }, isActive: true };
  if (branch) {
    uFilter.branches = branch;
  } else if (!isAdmin(req.user) && req.user.branches?.length) {
    uFilter.branches = { $in: req.user.branches };
  }
  const users = await User.find(uFilter).select('employeeCode name').sort({ employeeCode: 1 }).lean();

  const map = new Map();
  emps.forEach((e) => {
    if (e.employeeCode) {
      map.set(String(e.employeeCode).trim().toUpperCase(), {
        code: e.employeeCode,
        name: e.name || e.employeeCode,
        branchCode: e.branch?.code || '',
        branchName: e.branch?.name || '',
      });
    }
  });
  users.forEach((u) => {
    const k = String(u.employeeCode).trim().toUpperCase();
    if (u.employeeCode && !map.has(k)) {
      map.set(k, {
        code: u.employeeCode,
        name: u.name || u.employeeCode,
        branchCode: '',
        branchName: '',
      });
    }
  });
  const items = [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
  res.json({ items });
}
