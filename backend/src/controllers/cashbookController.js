import { generateCode } from '../services/codeSequence.js';
import { Voucher } from '../models/Voucher.js';
import { readBankAccount } from '../services/bankAccountPick.js';
import mongoose from 'mongoose';
import { EmiPayment } from '../models/EmiPayment.js';
import { LoanSettlement } from '../models/LoanSettlement.js';
import { LoanPayment } from '../models/LoanPayment.js';
import { SecurityWithdrawal } from '../models/SecurityWithdrawal.js';
import { ProductPayment } from '../models/ProductPayment.js';
import { ProductSaleOrder } from '../modules/employee/employeeAppModel.js';
import { CashEntry, ENTRY_CATEGORIES, ENTRY_MODES } from '../models/CashEntry.js';
import { GroupLeaderCommission } from '../models/GroupLeaderCommission.js';
import { CashbookPhoto } from '../models/CashbookPhoto.js';
import { Branch } from '../models/Branch.js';
import { Ledger } from '../models/Ledger.js';
import { CivilCheck } from '../models/CivilCheck.js';
import { civilFeePaise } from '../models/AppSetting.js';
import { Member } from '../models/Member.js';
import { DayClose } from '../models/DayClose.js';
import { assertDayOpen, assertDayCloseUnlocked, defaultWorkDate } from '../services/dayOpen.js';
import { asString, parseDateOnly, startOfToday, HttpError } from '../utils/http.js';
import { toMinor } from '../utils/money.js';
import { audit } from '../utils/audit.js';
import { isAdmin } from './groupController.js';
import { stateFrom, dueSummary } from './emiController.js';

const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const MODES = ['cash', 'bank', 'upi', 'cheque'];
const invalid = (errors) => new HttpError(422, 'Please correct the highlighted fields', errors);
const DAY = 24 * 3600 * 1000;

// The lines of the cashbook, in the order of the paper cashbook. `optional` lines are shown only when they have an amount;
// `memo` lines are figures for information and are not part of the totals.
const RECEIVE = [
  { key: 'daily_collection', label: 'Group loan daily collection' },
  { key: 'weekly_collection', label: 'Group loan weekly collection' },
  { key: 'group_other_collection', label: 'Monthly / other group collection', optional: true },
  { key: 'product_daily_collection', label: 'Product loan daily collection' },
  { key: 'product_weekly_collection', label: 'Product loan weekly collection' },
  { key: 'product_collection', label: 'Product loan collection', optional: true },
  { key: 'personal_daily_collection', label: 'Personal loan daily collection' },
  { key: 'personal_weekly_collection', label: 'Personal loan weekly collection' },
  { key: 'personal_collection', label: 'Personal loan collection', optional: true },
  { key: 'business_daily_collection', label: 'Business loan daily collection' },
  { key: 'business_weekly_collection', label: 'Business loan weekly collection' },
  { key: 'business_collection', label: 'Business loan collection', optional: true },
  { key: 'msme_daily_collection', label: 'MSME loan daily collection' },
  { key: 'msme_weekly_collection', label: 'MSME loan weekly collection' },
  { key: 'msme_collection', label: 'MSME loan collection', optional: true },
  { key: 'processing_fee', label: 'Processing fee' },
  { key: 'file_charge', label: 'File charge' },
  { key: 'legal_fee', label: 'Legal charges', optional: true },
  { key: 'insurance_fee', label: 'Insurance fee' },
  { key: 'security_amount', label: 'Security amount' },
  { key: 'goods_in_kind', label: 'Goods given with loans (in kind, not cash)', optional: true },
  { key: 'daily_settlement', label: 'Daily settlement amount (Group)' },
  { key: 'weekly_settlement', label: 'Weekly settlement amount (Group)' },
  { key: 'group_other_settlement', label: 'Monthly / other group settlement', optional: true },
  { key: 'personal_settlement', label: 'Personal loan settlement' },
  { key: 'product_settlement', label: 'Product loan settlement' },
  { key: 'business_settlement', label: 'Business loan settlement' },
  { key: 'msme_settlement', label: 'MSME loan settlement' },
  { key: 'cash_fund', label: 'Cash fund receive' },
  { key: 'bank_withdrawal', label: 'Bank withdrawal fund' },
  { key: 'npa_receive', label: 'NPA receive' },
  { key: 'fund_transfer_in', label: 'Fund transfer from branch' },
  { key: 'security_adjust', label: 'Security adjust (against EMI, not cash)', memo: true },
  { key: 'voucher_receive', label: 'Voucher entry' },
  { key: 'civil_fee', label: 'Civil check fee' },
  { key: 'member_joining_fee', label: 'Member joining fee' },
  { key: 'product_received', label: 'Product payment received from branches (head office)', optional: true },
  { key: 'product_booking', label: 'Product booking receive' },
  { key: 'product_direct_sell', label: 'Receive product amount', optional: true },
];
const PAYMENT = [
  { key: 'daily_disbursement', label: 'Group daily disbursement' },
  { key: 'weekly_disbursement', label: 'Group weekly disbursement' },
  { key: 'group_other_disbursement', label: 'Monthly / other group disbursement', optional: true },
  { key: 'product_disbursement', label: 'Product loan disbursement' },
  { key: 'personal_disbursement', label: 'Personal loan disbursement' },
  { key: 'msme_disbursement', label: 'MSME loan disbursement' },
  { key: 'business_disbursement', label: 'Business loan disbursement' },
  { key: 'daily_due', label: 'Daily today due (Group)', memo: true, optional: true },
  { key: 'weekly_due', label: 'Weekly today due (Group)', memo: true, optional: true },
  { key: 'product_daily_due', label: 'Product daily today due', memo: true, optional: true },
  { key: 'product_weekly_due', label: 'Product weekly today due', memo: true, optional: true },
  { key: 'product_due', label: 'Product today due', memo: true, optional: true },
  { key: 'personal_daily_due', label: 'Personal daily today due', memo: true, optional: true },
  { key: 'personal_weekly_due', label: 'Personal weekly today due', memo: true, optional: true },
  { key: 'personal_due', label: 'Personal today due', memo: true, optional: true },
  { key: 'business_daily_due', label: 'Business daily today due', memo: true, optional: true },
  { key: 'business_weekly_due', label: 'Business weekly today due', memo: true, optional: true },
  { key: 'business_due', label: 'Business today due', memo: true, optional: true },
  { key: 'msme_daily_due', label: 'MSME daily today due', memo: true, optional: true },
  { key: 'msme_weekly_due', label: 'MSME weekly today due', memo: true, optional: true },
  { key: 'msme_due', label: 'MSME today due', memo: true, optional: true },
  { key: 'total_due', label: 'Total today due (Balance due)', memo: true },
  { key: 'leader_commission', label: 'Group leader commission' },
  { key: 'security_return', label: 'Security return' },
  { key: 'bank_deposit', label: 'Bank deposit' },
  { key: 'cash_deposit', label: 'Cash deposit' },
  { key: 'product_balance_deposit', label: 'Product balance deposit' },
  { key: 'fund_transfer', label: 'Fund transfer to' },
  { key: 'staff_salary', label: 'Staff salary paid' },
  { key: 'room_rent', label: 'Room rent' },
  { key: 'messenger_payment', label: 'Messenger payment' },
  { key: 'other_payment', label: 'Other' },
];
export const CATEGORY_LABEL = new Map([...RECEIVE, ...PAYMENT].map((x) => [x.key, x.label]));
const KNOWN = new Set([...RECEIVE, ...PAYMENT].map((x) => x.key));

// Which cashbook line a loan belongs to: group loans by how they are collected (daily / weekly), the others by their type and mode.
const groupMode = (l) => (l.mode === 'daily' ? 'daily' : l.mode === 'weekly' ? 'weekly' : 'group_other');
const typeOf = (l) => l.loanType || l.kind || 'personal';
const collectionKey = (l) => {
  const m = l.mode === 'daily' ? 'daily' : l.mode === 'weekly' ? 'weekly' : '';
  if (l.kind === 'group') return `${groupMode(l)}_collection`;
  const t = typeOf(l);
  return m ? `${t}_${m}_collection` : `${t}_collection`;
};
const settlementKey = (l) => {
  if (l.kind === 'group') return `${groupMode(l)}_settlement`;
  const t = typeOf(l);
  if (t === 'business') return 'business_settlement';
  if (t === 'msme') return 'msme_settlement';
  if (t === 'product') return 'product_settlement';
  return 'personal_settlement';
};
const disbursementKey = (l) => (l.kind === 'group' ? `${groupMode(l)}_disbursement` : `${typeOf(l)}_disbursement`);
const dueKey = (l) => (l.kind === 'group' ? (l.mode === 'weekly' ? 'weekly_due' : 'daily_due') : typeOf(l) === 'business' ? 'business_due' : typeOf(l) === 'msme' ? 'msme_due' : `${typeOf(l)}_due`);

async function aggregateOpeningDelta(scope, head, dateMatch, mode = '') {
  const modeFilter = (field) => (mode ? { [field]: mode } : {});
  const entryScope = head ? { $or: [scope, { branch: null }] } : scope;

  const [
    [emiSum],
    [settleSum],
    [loanSum],
    [oldSecSum],
    [newSecSum],
    [paySum],
    [gotSum],
    [civilSum],
    [productBookingSum],
    entrySums,
  ] = await Promise.all([
    EmiPayment.aggregate([
      { $match: { ...scope, status: 'paid', legacy: { $ne: true }, ...(mode ? { payMode: mode } : { payMode: { $ne: 'security' } }), paidOn: dateMatch } },
      { $group: { _id: null, total: { $sum: '$amountPaise' } } },
    ]),
    LoanSettlement.aggregate([
      { $match: { ...scope, kind: 'loan', status: 'active', amountPaise: { $gt: 0 }, ...modeFilter('payMode'), settledOn: dateMatch } },
      { $group: { _id: null, total: { $sum: '$amountPaise' } } },
    ]),
    LoanPayment.aggregate([
      { $match: { ...scope, status: 'paid', ...modeFilter('payMode'), paidOn: dateMatch } },
      {
        $project: {
          paidAmount: { $ifNull: ['$totalAmountPaise', { $sum: '$lines.amountPaise' }] },
          processing: { $sum: '$lines.processingFeePaise' },
          legal: { $sum: '$lines.legalFeePaise' },
          insurance: { $sum: '$lines.insuranceFeePaise' },
          security: { $sum: { $map: { input: '$lines', as: 'l', in: { $ifNull: ['$$l.originalSecurityPaise', { $ifNull: ['$$l.securityPaise', 0] }] } } } },
          goods: {
            $cond: [
              { $eq: ['$kind', 'product'] },
              { $ifNull: ['$totalAmountPaise', { $sum: '$lines.amountPaise' }] },
              { $sum: '$lines.productPaise' },
            ],
          },
        },
      },
      {
        $group: {
          _id: null,
          totalPaid: { $sum: '$paidAmount' },
          totalProcessing: { $sum: '$processing' },
          totalLegal: { $sum: '$legal' },
          totalInsurance: { $sum: '$insurance' },
          totalSecurity: { $sum: '$security' },
          totalGoods: { $sum: '$goods' },
        },
      },
    ]),
    SecurityWithdrawal.aggregate([
      { $match: { ...scope, kind: 'withdraw', status: 'approved', otpRequired: { $ne: true }, ...modeFilter('payMode'), decidedAt: dateMatch } },
      { $group: { _id: null, total: { $sum: { $add: ['$amountPaise', { $ifNull: ['$interestPaise', 0] }] } } } },
    ]),
    SecurityWithdrawal.aggregate([
      { $match: { ...scope, kind: 'withdraw', status: 'approved', otpRequired: true, ...modeFilter('payMode'), otpVerifiedAt: dateMatch } },
      { $group: { _id: null, total: { $sum: { $add: ['$amountPaise', { $ifNull: ['$interestPaise', 0] }] } } } },
    ]),
    ProductPayment.aggregate([
      { $match: { ...scope, isDeleted: false, status: { $ne: 'rejected' }, ...modeFilter('mode'), paidOn: dateMatch } },
      { $group: { _id: null, total: { $sum: '$amountPaise' } } },
    ]),
    head
      ? ProductPayment.aggregate([
          { $match: { isDeleted: false, status: { $nin: ['paid', 'rejected'] }, ...modeFilter('mode'), receivedOn: dateMatch } },
          { $group: { _id: null, total: { $sum: '$amountPaise' } } },
        ])
      : Promise.resolve([]),
    (!mode || mode === 'cash')
      ? CivilCheck.aggregate([
          { $match: { ...scope, isDeleted: false, feePaise: { $gt: 0 }, createdAt: dateMatch } },
          { $group: { _id: null, total: { $sum: '$feePaise' } } },
        ])
      : Promise.resolve([]),
    // Point 38 & Direct Product Sell: Approved product sales/bookings receive in opening balance
    ProductSaleOrder.aggregate([
      { $match: { ...scope, status: 'approved', isDeleted: { $ne: true }, ...modeFilter('payMode'), approvedAt: dateMatch } },
      { $group: { _id: null, total: { $sum: { $ifNull: ['$totalAmountPaise', { $multiply: ['$totalAmount', 100] }] } } } },
    ]),
    CashEntry.aggregate([
      { $match: { isDeleted: false, ...entryScope, ...modeFilter('mode'), date: dateMatch } },
      { $group: { _id: '$side', total: { $sum: '$amountPaise' } } },
    ]),
  ]);

  const entryRec = entrySums?.find((x) => x._id === 'receive')?.total || 0;
  const entryPay = entrySums?.find((x) => x._id === 'payment')?.total || 0;

  const totalReceive = (emiSum?.total || 0) + (settleSum?.total || 0)
    + (loanSum?.totalProcessing || 0) + (loanSum?.totalLegal || 0) + (loanSum?.totalInsurance || 0) + (loanSum?.totalSecurity || 0) + (loanSum?.totalGoods || 0)
    + (gotSum?.total || 0) + (civilSum?.total || 0) + (productBookingSum?.total || 0) + entryRec;

  const totalPayment = (loanSum?.totalPaid || 0)
    + (oldSecSum?.total || 0) + (newSecSum?.total || 0)
    + (paySum?.total || 0) + entryPay;

  return totalReceive - totalPayment;
}

async function fastOpening(scope, head, from, mode = '') {
  // Single branch with valid DayClose records: anchor on the latest approved/submitted DayClose before `from`
  // (ignoring revoked closes whose balances are under revision) and bridge any gap days (Sundays, holidays, revoked days).
  if (scope.branch && mongoose.isValidObjectId(String(scope.branch)) && (!mode || mode === 'cash')) {
    const prevClose = await DayClose.findOne({
      branch: scope.branch,
      date: { $lt: from },
      status: { $in: ['approved', 'submitted'] },
    }).sort({ date: -1 }).lean();

    if (prevClose) {
      const afterPrevClose = new Date(prevClose.date.getTime() + DAY);
      if (afterPrevClose >= from) {
        return prevClose.closingPaise;
      }
      const gapDelta = await aggregateOpeningDelta(scope, head, { $gte: afterPrevClose, $lt: from }, mode);
      return prevClose.closingPaise + gapDelta;
    }
  }

  return aggregateOpeningDelta(scope, head, { $lt: from }, mode);
}

/**
 * Today due: for every loan (every borrower of it) the EMI that falls due on the date (the actual collection) less what was received from that borrower on the
 * date. An EMI of 10000 of which 5000 was received today leaves 5000 due; a borrower who paid more than the EMI leaves nothing (never less than 0).
 * Added up per kind of loan (daily, weekly, product, personal, MSME / business).
 */
async function fastDue(scope, asOf, receivedByCat = new Map()) {
  const asOfStart = new Date(asOf);
  asOfStart.setUTCHours(0, 0, 0, 0);
  const asOfEnd = new Date(asOfStart.getTime() + DAY);

  const keyOf = {
    $cond: [
      { $eq: ['$kind', 'group'] },
      { $cond: [{ $eq: ['$mode', 'weekly'] }, 'weekly_due', 'daily_due'] },
      {
        $cond: [
          { $eq: ['$loanType', 'business'] },
          { $cond: [{ $eq: ['$mode', 'daily'] }, 'business_daily_due', { $cond: [{ $eq: ['$mode', 'weekly'] }, 'business_weekly_due', 'business_due'] }] },
          {
            $cond: [
              { $eq: ['$loanType', 'msme'] },
              { $cond: [{ $eq: ['$mode', 'daily'] }, 'msme_daily_due', { $cond: [{ $eq: ['$mode', 'weekly'] }, 'msme_weekly_due', 'msme_due'] }] },
              {
                $cond: [
                  { $eq: ['$loanType', 'product'] },
                  { $cond: [{ $eq: ['$mode', 'daily'] }, 'product_daily_due', { $cond: [{ $eq: ['$mode', 'weekly'] }, 'product_weekly_due', 'product_due'] }] },
                  { $cond: [{ $eq: ['$mode', 'daily'] }, 'personal_daily_due', { $cond: [{ $eq: ['$mode', 'weekly'] }, 'personal_weekly_due', 'personal_due'] }] },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  const scheduled = await LoanPayment.aggregate([
    { $match: { ...scope, status: 'paid', 'schedule.dueDate': { $gte: asOfStart, $lt: asOfEnd } } },
    { $unwind: '$schedule' },
    { $match: { 'schedule.dueDate': { $gte: asOfStart, $lt: asOfEnd } } },
    { $unwind: '$lines' },
    { $group: { _id: keyOf, totalScheduled: { $sum: { $add: ['$schedule.installmentPaise', { $ifNull: ['$lines.extraEmiPaise', 0] }] } } } },
  ]);

  const catMap = {
    daily_due: ['daily_collection'],
    weekly_due: ['weekly_collection'],
    product_daily_due: ['product_daily_collection'],
    product_weekly_due: ['product_weekly_collection'],
    product_due: ['product_collection', 'product_daily_collection', 'product_weekly_collection'],
    personal_daily_due: ['personal_daily_collection'],
    personal_weekly_due: ['personal_weekly_collection'],
    personal_due: ['personal_collection', 'personal_daily_collection', 'personal_weekly_collection'],
    business_daily_due: ['business_daily_collection'],
    business_weekly_due: ['business_weekly_collection'],
    business_due: ['business_collection', 'business_daily_collection', 'business_weekly_collection'],
    msme_daily_due: ['msme_daily_collection'],
    msme_weekly_due: ['msme_weekly_collection'],
    msme_due: ['msme_collection', 'msme_daily_collection', 'msme_weekly_collection'],
  };

  const dueBy = new Map();
  let totalBalanceDue = 0;
  scheduled.forEach((s) => {
    const key = s._id;
    if (!key) return;
    const totalScheduled = s.totalScheduled || 0;
    const recKeys = catMap[key] || [key];
    const recAmount = recKeys.reduce((sum, k) => sum + (receivedByCat.get(k) || 0), 0);
    const balanceDue = Math.max(0, totalScheduled - recAmount);
    if (balanceDue > 0) {
      dueBy.set(key, balanceDue);
      totalBalanceDue += balanceDue;
    }
  });
  if (totalBalanceDue > 0) {
    dueBy.set('total_due', totalBalanceDue);
  }
  return dueBy;
}

/**
 * Cashbook of one branch, of head office, or of everything (admin): the receive side and the payment side, line by line, with the
 * opening balance, the totals and the closing balance. Product payments a branch makes show on its payment side; once the admin
 * receives them they show on the head-office receive side. Entries typed in by hand (cash fund, NPA, voucher, deposits, salary ...) are included.
 */
export async function cashbook(req, res) {
  const { _rows, ...data } = await cashbookData(req, req.query);
  res.json(data);
}

/** The cashbook figures; _rows are the raw lines (paise) of the period and of everything before it, for the books built on top of it. */
export async function cashbookData(req, query) {
  const admin = isAdmin(req.user);
  const wanted = asString(query.branch);
  let scope; // { branch } filter for branch entries; head: whether head-office entries are included
  let head;
  if (wanted === 'ho') {
    if (!admin) throw new HttpError(403, 'Only the admin can see the head-office cashbook');
    scope = { branch: { $in: [] } };
    head = true;
  } else if (mongoose.isValidObjectId(wanted)) {
    if (!admin && !(req.user.branches || []).some((b) => String(b) === wanted)) throw new HttpError(403, 'You can only see the cashbook of your own branches');
    scope = { branch: new mongoose.Types.ObjectId(wanted) };
    head = false;
  } else {
    scope = admin ? {} : { branch: { $in: (req.user.branches || []).map((b) => new mongoose.Types.ObjectId(String(b))) } };
    head = admin;
  }
  const from = parseDateOnly(asString(query.from));
  const to = parseDateOnly(asString(query.to));
  const mode = MODES.includes(asString(query.mode)) ? asString(query.mode) : '';
  const range = (field, before) => {
    if (before) return from ? { [field]: { $lt: from } } : null; // opening balance: everything before the from date
    const r = {};
    if (from) r.$gte = from;
    if (to) r.$lte = to;
    return Object.keys(r).length ? { [field]: r } : {};
  };
  // for a field that holds a time of day (not just a date): the to date is included until the end of that day
  const stampRange = (field, before) => {
    if (before) return from ? { [field]: { $lt: from } } : null;
    const r = {};
    if (from) r.$gte = from;
    if (to) r.$lt = new Date(to.getTime() + DAY);
    return Object.keys(r).length ? { [field]: r } : {};
  };
  const modeFilter = (field) => (mode ? { [field]: mode } : {});
  const ids = {}; // branch names for the particulars
  const nameOf = async (id) => {
    if (!id) return 'Head office';
    const k = String(id);
    if (!ids[k]) {
      const b = await Branch.findById(id).select('code');
      ids[k] = b?.code || 'Branch';
    }
    return ids[k];
  };
  // hand-made entries of head office are included whenever head-office entries are
  const entryScope = head ? { $or: [scope, { branch: null }] } : scope;

  async function collect(before) {
    const r = range('paidOn', before);
    const s = range('settledOn', before);
    const rv = range('receivedOn', before);
    if (before && !r) return [];
    const rows = []; // { side, cat, date, particulars, ref, mode, amount (paise), branchId, memo? }
    const add = (side, cat, row) => rows.push({ side, cat, ...row });
    const nameOfMember = (x) => `${x.memberCode} ${x.memberName || ''}`.trim();

    // what kind of loan each EMI / settlement belongs to
    // (the whole last day: an EMI dated with a time of the day, like an advance EMI of the app, belongs to its day as well)
    const emis = await EmiPayment.find({ ...scope, status: 'paid', legacy: { $ne: true }, ...(mode ? { payMode: mode } : {}), ...stampRange('paidOn', before) }).limit(20000).lean();
    const sets = await LoanSettlement.find({ ...scope, kind: 'loan', status: 'active', amountPaise: { $gt: 0 }, ...modeFilter('payMode'), ...s }).limit(20000).lean();
    const loanIds = [...new Set([...emis.map((e) => String(e.loanPayment)), ...sets.map((x) => String(x.loanPayment))])];
    const loanInfo = new Map((await LoanPayment.find({ _id: { $in: loanIds } }).select('kind loanType mode')).map((l) => [String(l._id), l]));
    // EMI collected; the security amount put against an EMI is not cash (shown for information)
    emis.forEach((e) => {
      const l = loanInfo.get(String(e.loanPayment));
      if (!l) return;
      const memo = e.payMode === 'security';
      add('receive', memo ? 'security_adjust' : e.npa ? 'npa_receive' : collectionKey(l), { date: iso(e.paidOn), particulars: `${e.type === 'advance' ? 'Advance EMI' : 'EMI'} — ${nameOfMember(e)}`, ref: `${e.receiptNo} · ${e.loanId || e.formId}`, mode: e.payMode, bank: e.bankAccount, amount: e.amountPaise, branchId: e.branch, memo });
      if (memo) {
        add('payment', 'security_return', { date: iso(e.paidOn), particulars: `Security adjust (against EMI) — ${nameOfMember(e)}`, ref: `${e.receiptNo} · ${e.loanId || e.formId}`, mode: 'security', bank: e.bankAccount, amount: e.amountPaise, branchId: e.branch, memo: true });
      }
    });
    sets.forEach((x) => {
      const l = loanInfo.get(String(x.loanPayment));
      if (!l) return;
      const kindLabel = l.kind === 'group' ? 'Group' : (typeOf(l) === 'msme' ? 'MSME' : typeOf(l) === 'business' ? 'Business' : typeOf(l) === 'product' ? 'Product' : 'Personal');
      add('receive', settlementKey(l), { date: iso(x.settledOn), particulars: `Loan settlement (${kindLabel}) — ${nameOfMember(x)}`, ref: `${x.receiptNo} · ${x.loanId || x.formId}`, mode: x.payMode, bank: x.bankAccount, amount: x.amountPaise, branchId: x.branch });
    });

    // loans paid out: the loan amount is paid; the fees and the security kept from it come back on the receive side, goods are given in kind
    const loans = LoanPayment.find({ ...scope, status: 'paid', ...modeFilter('payMode'), ...r }).select('-schedule').limit(20000).lean().cursor({ batchSize: 200 });
    for await (const l of loans) {
      const who = l.group?.code ? `${l.group.code} ${l.group.name}` : `${l.lines[0]?.code} ${l.lines[0]?.name || ''}`.trim();
      const base = { date: iso(l.paidOn), ref: `${l.receiptNo} · ${l.loanId || l.formId}`, mode: l.payMode, bank: l.bankAccount, branchId: l.branch };
      const sum = (f) => l.lines.reduce((t, x) => t + (x[f] || 0), 0);
      const secSum = l.lines.reduce((t, x) => t + (x.originalSecurityPaise ?? x.securityPaise ?? 0), 0);
      const amount = l.totalAmountPaise || sum('amountPaise');
      add('payment', disbursementKey(l), { ...base, particulars: `Loan paid — ${who}`, amount });
      if (sum('processingFeePaise') > 0) add('receive', 'processing_fee', { ...base, particulars: `Processing fee — ${who}`, amount: sum('processingFeePaise') });
      if (sum('fileChargePaise') > 0) add('receive', 'file_charge', { ...base, particulars: `File charge — ${who}`, amount: sum('fileChargePaise') });
      if (sum('legalFeePaise') > 0) add('receive', 'legal_fee', { ...base, particulars: `Legal charges — ${who}`, amount: sum('legalFeePaise') });
      if (sum('insuranceFeePaise') > 0) add('receive', 'insurance_fee', { ...base, particulars: `Insurance fee — ${who}`, amount: sum('insuranceFeePaise') });
      if (secSum > 0) add('receive', 'security_amount', { ...base, particulars: `Security amount — ${who}`, amount: secSum });
      // a product loan is all goods; for other loans it is the goods taken at payment time
      const goods = l.kind === 'product' ? amount : sum('productPaise');
      if (goods > 0) add('receive', 'goods_in_kind', { ...base, particulars: `Goods given — ${who}`, amount: goods });
    }

    // security paid back once the member's OTP is verified (requests made before that step were paid on approval)
    const oldSec = await SecurityWithdrawal.find({ ...scope, kind: 'withdraw', status: 'approved', otpRequired: { $ne: true }, ...modeFilter('payMode'), ...stampRange('decidedAt', before) }).limit(20000);
    const newSec = await SecurityWithdrawal.find({ ...scope, kind: 'withdraw', status: 'approved', otpRequired: true, ...modeFilter('payMode'), ...stampRange('otpVerifiedAt', before) }).limit(20000);
    oldSec.forEach((w) => add('payment', 'security_return', { date: iso(w.decidedAt), particulars: `Security paid back — ${w.memberCode} ${w.memberName || ''}`.trim(), ref: w.receiptNo, mode: w.payMode, bank: w.bankAccount, amount: w.amountPaise + (w.interestPaise || 0), branchId: w.branch }));
    newSec.filter((w) => w.otpVerifiedAt).forEach((w) => add('payment', 'security_return', { date: iso(w.otpVerifiedAt), particulars: `Security paid back${w.interestPaise ? ' with interest' : ''} — ${w.memberCode} ${w.memberName || ''}`.trim(), ref: w.receiptNo, mode: w.payMode, bank: w.bankAccount, amount: w.amountPaise + (w.interestPaise || 0), branchId: w.branch }));

    // product payments: a branch pays head office (payment side); the admin receiving it is a head-office receipt
    const pays = await ProductPayment.find({ ...scope, isDeleted: false, status: { $ne: 'rejected' }, ...modeFilter('mode'), ...r }).limit(20000);
    pays.forEach((p) => add('payment', 'product_balance_deposit', { date: iso(p.paidOn), particulars: 'Product balance deposit to head office', ref: p.reference || '', mode: p.mode, bank: p.bankAccount, amount: p.amountPaise, branchId: p.branch }));
    if (head) {
      const got = await ProductPayment.find({ isDeleted: false, status: { $nin: ['paid', 'rejected'] }, ...modeFilter('mode'), ...rv }).limit(20000);
      got.forEach((p) => add('receive', 'product_received', { date: iso(p.receivedOn || p.paidOn), particulars: 'Product payment received from branch', ref: p.reference || '', mode: p.mode, bank: p.bankAccount, amount: p.amountPaise, branchId: p.branch, head: true }));
    }

    // the fee of every civil check (the amount the admin set on the Civil Check page), received in cash
    if (!mode || mode === 'cash') {
      const civil = await CivilCheck.find({ ...scope, isDeleted: false, ...stampRange('createdAt', before) }).populate('member', 'code name').limit(20000);
      const configuredFee = await civilFeePaise();
      civil.forEach((c) => {
        const fee = (c.feePaise && c.feePaise > 0) ? c.feePaise : configuredFee;
        if (fee > 0) {
          add('receive', 'civil_fee', { date: iso(c.createdAt), particulars: `Civil check fee — ${c.member?.code || ''} ${c.member?.name || ''}`.trim(), ref: c.employeeCode ? `by ${c.employeeCode}` : '', mode: 'cash', amount: fee, branchId: c.branch });
        }
      });

      // Member joining fee (configured by Admin), received in cash on new member registration
      const joinedWithFee = await Member.find({
        ...scope,
        isDeleted: false,
        joiningFeePaise: { $gt: 0 },
        ...stampRange('createdAt', before),
      }).select('code name employeeCode branch joiningFeePaise createdAt').limit(20000).lean();
      joinedWithFee.forEach((m) => {
        add('receive', 'member_joining_fee', {
          date: iso(m.createdAt),
          particulars: `Member joining fee — ${m.code || ''} ${m.name || ''}`.trim(),
          ref: m.employeeCode ? `by ${m.employeeCode}` : '',
          mode: 'cash',
          amount: m.joiningFeePaise,
          branchId: m.branch,
        });
      });
    }

    // Point 38 & Direct Product Sell: Approved product sales/bookings appear on Cashbook Receive side
    const pbRange = stampRange('approvedAt', before);
    const productBookings = await ProductSaleOrder.find({
      ...scope,
      status: 'approved',
      isDeleted: { $ne: true },
      ...modeFilter('payMode'),
      ...pbRange,
    }).limit(20000).lean();

    productBookings.forEach((pb) => {
      const amtPaise = pb.totalAmountPaise || Math.round((pb.totalAmount || 0) * 100);
      if (amtPaise > 0) {
        const isWebDirect = pb.source === 'web' || String(pb.receiptNo || '').startsWith('PDS');
        const buyerLabel = pb.sellType === 'direct_customer'
          ? `${pb.memberName || 'Customer'}${pb.customerMobile ? ` · ${pb.customerMobile}` : ''}`
          : `${pb.memberCode || ''} ${pb.memberName || ''}${pb.husbandName ? ` (H/o ${pb.husbandName})` : ''}`.trim();
        add('receive', isWebDirect ? 'product_direct_sell' : 'product_booking', {
          date: iso(pb.approvedAt || pb.createdAt),
          particulars: `${isWebDirect ? 'Product direct sell' : 'Product booking'} — ${pb.productName || pb.productCode || 'Product'}${pb.quantity > 1 ? ` × ${pb.quantity}` : ''} (${buyerLabel})`.trim(),
          ref: `${pb.receiptNo || ''}${pb.employeeCode ? ` · by ${pb.employeeCode}` : ''}`.replace(/^ · /, ''),
          mode: pb.payMode || 'cash',
          bank: pb.bankAccount,
          amount: amtPaise,
          branchId: pb.branch,
          ...(isWebDirect ? { directSaleId: pb._id } : {}),
        });
      }
    });

    // entries typed in by hand
    const entries = await CashEntry.find({ isDeleted: false, ...entryScope, ...modeFilter('mode'), ...range('date', before) }).limit(20000);
    entries.forEach((e) => {
      let catKey = e.ledger ? `ledger:${e.ledger}` : (e.kind === 'bank_withdraw' || e.category === 'bank_withdrawal') ? 'bank_withdrawal' : e.category;
      if (catKey === 'room_rent' && (e.remark || '').toLowerCase().includes('messenger')) {
        catKey = 'messenger_payment';
      }
      add(e.side, catKey, { date: iso(e.date), particulars: e.remark || (catKey === 'bank_withdrawal' ? 'Bank withdrawal fund' : catKey === 'cash_fund' ? 'Cash fund receive' : ''), ref: `${e.voucherNo ? `${e.voucherNo} · ` : ''}${e.enteredByCode ? `by ${e.enteredByCode}` : ''}`, mode: e.mode, bank: e.bankAccount, kind: e.kind, voucherNo: e.voucherNo, amount: e.amountPaise, branchId: e.branch, entryId: e._id, manual: true });
    });
    return rows;
  }

  const counted = (rows, side) => rows.filter((r) => r.side === side && !r.memo);
  const sum = (rows) => rows.reduce((t, r) => t + r.amount, 0);

  const cur = await collect(false);
  const needOpenRows = Boolean(query.needOpenRows);
  const open = from && needOpenRows ? await collect(true) : [];
  const openingPaise = from
    ? (needOpenRows
        ? sum(counted(open, 'receive')) - sum(counted(open, 'payment'))
        : await fastOpening(scope, head, from, mode))
    : 0;

  // today due: the EMI scheduled on the end date (information, not cash)
  const asOf = to || startOfToday();
  const recByCat = new Map();
  cur.filter((r) => r.side === 'receive').forEach((r) => {
    recByCat.set(r.cat, (recByCat.get(r.cat) || 0) + r.amount);
  });
  const dueBy = query.skipDue ? new Map() : await fastDue(scope, asOf, recByCat);
  dueBy.forEach((amount, cat) => cur.push({ side: 'payment', cat, date: iso(asOf), particulars: 'Today due (Scheduled collection less received today)', ref: '', mode: '', amount, branchId: null, memo: true }));

  // one line for every ledger of the Ledger master that has an entry in the period
  const ledgerIds = [...new Set(cur.filter((x) => x.cat.startsWith('ledger:')).map((x) => x.cat.slice(7)))];
  const ledgerNames = new Map((await Ledger.find({ _id: { $in: ledgerIds } }).select('name').lean()).map((x) => [String(x._id), x.name]));
  const ledgerDefs = (side) => ledgerIds.filter((id) => cur.some((x) => x.side === side && x.cat === `ledger:${id}`)).map((id) => ({ key: `ledger:${id}`, label: `${ledgerNames.get(id) || 'Ledger'} (ledger)` }));
  const lineOf = (def, rows) => {
    const mine = rows.filter((r) => r.cat === def.key);
    return { key: def.key, label: def.label, amount: sum(mine) / 100, count: mine.length, memo: Boolean(def.memo), optional: Boolean(def.optional) };
  };
  const recRows = cur.filter((r) => r.side === 'receive');
  const payRows = cur.filter((r) => r.side === 'payment');
  const receiveLines = [...RECEIVE, ...ledgerDefs('receive')].map((d) => lineOf(d, recRows)).filter((l) => l.amount > 0 || l.count > 0);
  const paymentLines = [...PAYMENT, ...ledgerDefs('payment')].map((d) => lineOf(d, payRows)).filter((l) => l.amount > 0 || l.count > 0);
  const recP = sum(counted(cur, 'receive'));
  const payP = sum(counted(cur, 'payment'));
  const totals = { receipts: recP / 100, payments: payP / 100, grand: (openingPaise + recP) / 100 };

  const rawRows = { cur: cur.map((x) => ({ ...x })), open };
  const detail = async (rows) => {
    for (const r of rows) {
      // eslint-disable-next-line no-await-in-loop
      r.branch = await nameOf(r.branchId);
      if (r.head) r.particulars = `Product payment received from ${r.branch}`;
      r.amount /= 100;
      delete r.branchId;
      delete r.head;
    }
    return rows.sort((a, b) => a.date.localeCompare(b.date));
  };
  return {
    _rows: rawRows,
    from: iso(from), to: iso(to), asOf: iso(asOf), opening: openingPaise / 100, receiveLines, paymentLines, totals, closing: (openingPaise + recP - payP) / 100,
    receipts: await detail(recRows), payments: await detail(payRows),
    ledgers: { receive: await ledgerOptions('credit'), payment: await ledgerOptions('debit') },
    entryCategories: { receive: RECEIVE.filter((d) => ENTRY_CATEGORIES.receive.includes(d.key)).map(({ key, label }) => ({ key, label })), payment: PAYMENT.filter((d) => ENTRY_CATEGORIES.payment.includes(d.key)).map(({ key, label }) => ({ key, label })) },
  };
}

/** A cashbook line typed in by hand (cash fund, NPA, voucher, bank / cash deposit, fund transfer, staff salary, other ...). */
// the ledgers of the Ledger master an entry can be made for: a receive entry is a credit, a payment entry a debit
export const ledgerOptions = async (type) => (await Ledger.find({ isDeleted: false, isActive: true, type }).select('name').sort({ name: 1 }).lean()).map((x) => ({ id: x._id, name: x.name }));
export async function addEntry(req, res) {
  const b = req.body || {};
  const side = asString(b.side);
  if (!['receive', 'payment'].includes(side)) throw invalid({ side: 'Choose receive or payment' });
  let category = asString(b.category);
  let ledger;
  if (asString(b.ledger)) {
    const l = mongoose.isValidObjectId(asString(b.ledger)) ? await Ledger.findOne({ _id: b.ledger, isDeleted: false, isActive: true }) : null;
    if (!l) throw invalid({ category: 'Ledger not found' });
    if (l.type !== (side === 'receive' ? 'credit' : 'debit')) throw invalid({ category: side === 'receive' ? 'A receive entry takes a credit ledger' : 'A payment entry takes a debit ledger' });
    ledger = l._id;
    category = 'ledger';
  } else if (!ENTRY_CATEGORIES[side].includes(category) || !KNOWN.has(category)) throw invalid({ category: 'Choose what this entry is for' });
  const amountPaise = toMinor(typeof b.amount === 'number' ? String(b.amount) : asString(b.amount));
  if (amountPaise === null || amountPaise < 100) throw invalid({ amount: 'Enter the amount (₹1 or more, up to 2 decimals)' });
  const mode = asString(b.mode) || 'cash';
  if (!ENTRY_MODES.includes(mode)) throw invalid({ mode: 'Select cash, bank, UPI or cheque' });
  const bankAccount = await readBankAccount(b, mode);
  // which cashbook: a branch, or head office (admin only)
  let branch = null;
  const wanted = asString(b.branch);
  if (wanted === 'ho') {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Only the admin can make an entry in the head-office cashbook');
  } else {
    const id = mongoose.isValidObjectId(wanted) ? wanted : (req.user.branches || []).length === 1 ? String((req.user.branches || [])[0]) : '';
    if (!id) throw invalid({ branch: 'Select the branch' });
    if (!isAdmin(req.user) && !(req.user.branches || []).some((x) => String(x) === id)) throw new HttpError(403, 'You can only use your own branches');
    if (!(await Branch.exists({ _id: id }))) throw invalid({ branch: 'Branch not found' });
    branch = id;
  }
  const today = startOfToday();
  let date = today;
  if (b.date) {
    date = parseDateOnly(asString(b.date));
    if (!date) throw invalid({ date: 'Enter a valid date' });
    if (date > today) throw invalid({ date: 'The date cannot be in the future' });
    if (!isAdmin(req.user) && today.getTime() - date.getTime() > 30 * DAY) {
      const isRevoked = branch ? await DayClose.exists({ branch, date, status: 'revoked' }) : false;
      if (!isRevoked) throw invalid({ date: 'The date cannot be older than 30 days' });
    }
  }
  // no date given: the working date of the branch (the day it is on after its last approved day close)
  if (!b.date) date = await defaultWorkDate(branch, req.user);
  await assertDayOpen(branch, date, req.user);
  await assertDayCloseUnlocked(branch, date);
  let kind = undefined;
  let voucherNo = undefined;
  let voucherPeriod = undefined;
  if (category === 'ledger' || category === 'voucher_receive' || category === 'other_payment') {
    kind = side === 'payment' ? 'payment_voucher' : 'receive_voucher';
    voucherNo = await generateCode(kind === 'payment_voucher' ? 'paymentVoucher' : 'receiveVoucher');
    const period = await Voucher.findOne({ isDeleted: false, isActive: true, fromDate: { $lte: date }, toDate: { $gte: date } }).select('_id').lean();
    voucherPeriod = period?._id;
  }
  const e = await CashEntry.create({ branch, date, side, category, kind, voucherNo, voucherPeriod, amountPaise, mode, bankAccount, ledger, remark: asString(b.remark).slice(0, 200), enteredByCode: req.user.employeeCode || '', createdBy: req.user._id });
  await audit(req, { action: 'cashbook.entry', entity: 'CashEntry', entityId: e._id, after: { side, category, amount: amountPaise / 100, date: iso(date), branch: branch ? String(branch) : 'head office' } });
  res.status(201).json({ entry: { id: e._id, side, category, amount: amountPaise / 100, date: iso(date), mode, remark: e.remark || '' } });
}

/** Removes a hand-made entry (admin). */
export async function deleteEntry(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Entry not found');
  const e = await CashEntry.findOne({ _id: req.params.id, isDeleted: false });
  if (!e) throw new HttpError(404, 'Entry not found');
  const targets = e.transferId
    ? await CashEntry.find({ transferId: e.transferId, isDeleted: false }).select('branch date').lean()
    : [e];
  for (const t of targets) {
    // eslint-disable-next-line no-await-in-loop
    await assertDayCloseUnlocked(t.branch, t.date);
  }
  e.isDeleted = true;
  await e.save();
  // a branch to branch transfer is two entries: both go
  if (e.transferId) await CashEntry.updateMany({ transferId: e.transferId, isDeleted: false }, { $set: { isDeleted: true } });
  // a group leader commission that was paid goes back to "due" when its cashbook entry is removed (what was paid is not paid any more)
  if (e.category === 'leader_commission' && (e.commissionIds || []).length) {
    const back = await GroupLeaderCommission.updateMany(
      { _id: { $in: e.commissionIds }, status: 'deposited' },
      [{ $set: { status: 'pending', amountPaise: { $ifNull: ['$originalAmountPaise', '$amountPaise'] } } }, { $unset: ['depositedAt', 'depositedBy', 'depositedToMobile', 'originalAmountPaise'] }],
    );
    if (back.modifiedCount) await audit(req, { action: 'groupLeaderCommission.reopened', entity: 'GroupLeaderCommission', entityId: e.commissionIds[0], after: { entries: back.modifiedCount, reason: 'cashbook entry removed' } });
  }
  await audit(req, { action: 'cashbook.entryDeleted', entity: 'CashEntry', entityId: e._id, after: { side: e.side, category: e.category, amount: e.amountPaise / 100 } });
  res.json({ message: 'Entry removed' });
}

export async function getPhotos(req, res) {
  const branch = asString(req.query.branch);
  const date = asString(req.query.date) || todayDateString();
  const query = { date };
  if (branch === 'ho') {
    query.branch = null;
  } else if (mongoose.isValidObjectId(branch)) {
    query.branch = branch;
  } else if (!isAdmin(req.user) && (req.user.branches || []).length) {
    query.branch = req.user.branches[0];
  }

  let photo = null;
  let allPhotos = [];
  if (isAdmin(req.user) && !branch) {
    // When Admin has not filtered by a single branch, load all uploaded branch photos for this date
    allPhotos = await CashbookPhoto.find({ date }).populate('branch', 'code name').sort({ updatedAt: -1 }).lean();
    photo = allPhotos[0] || null;
  } else {
    photo = await CashbookPhoto.findOne(query).populate('branch', 'code name').lean();
  }

  const isLocked = !isAdmin(req.user) && Boolean(photo?.receivePhoto || photo?.paymentPhoto);

  res.json({
    receivePhoto: photo?.receivePhoto || '',
    paymentPhoto: photo?.paymentPhoto || '',
    uploadedBy: photo?.uploadedByCode || '',
    branch: photo?.branch ? { id: photo.branch._id, code: photo.branch.code, name: photo.branch.name } : null,
    updatedAt: photo?.updatedAt || null,
    locked: isLocked,
    allPhotos: allPhotos.map((p) => ({
      branch: p.branch ? { id: p.branch._id, code: p.branch.code, name: p.branch.name } : { code: 'HO', name: 'Head office' },
      receivePhoto: p.receivePhoto,
      paymentPhoto: p.paymentPhoto,
      uploadedBy: p.uploadedByCode || '',
      updatedAt: p.updatedAt,
    })),
  });
}

export async function savePhotos(req, res) {
  const b = req.body || {};
  const branch = asString(b.branch);
  const date = asString(b.date);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw invalid({ date: 'Valid date is required' });

  let branchId = null;
  if (branch === 'ho') {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Admin only');
    branchId = null;
  } else if (mongoose.isValidObjectId(branch)) {
    branchId = branch;
  } else if (!isAdmin(req.user) && (req.user.branches || []).length) {
    branchId = req.user.branches[0];
  } else if (isAdmin(req.user)) {
    branchId = null;
  }

  const filter = { date, branch: branchId };

  // Point 24: Non-admin branches cannot edit photos after uploading once
  const existing = await CashbookPhoto.findOne(filter);
  if (!isAdmin(req.user) && existing && (existing.receivePhoto || existing.paymentPhoto)) {
    throw new HttpError(403, 'Cashbook photos for this date have already been submitted. Branches cannot edit photos once uploaded; please contact Admin for any changes.');
  }

  const photo = await CashbookPhoto.findOneAndUpdate(
    filter,
    {
      $set: {
        branch: branchId,
        date,
        receivePhoto: asString(b.receivePhoto),
        paymentPhoto: asString(b.paymentPhoto),
        uploadedBy: req.user._id,
        uploadedByCode: req.user.employeeCode || '',
      },
    },
    { upsert: true, new: true }
  );
  res.json({
    message: 'Cashbook photos saved successfully',
    receivePhoto: photo.receivePhoto,
    paymentPhoto: photo.paymentPhoto,
    locked: !isAdmin(req.user) && Boolean(photo.receivePhoto || photo.paymentPhoto),
  });
}

