import mongoose from 'mongoose';
import { LoanRequisition, REQUISITION_KINDS } from '../models/LoanRequisition.js';
import { LoanPayment } from '../models/LoanPayment.js';
import { LoanScheme } from '../models/LoanScheme.js';
import { Member } from '../models/Member.js';
import { Group } from '../models/Group.js';
import { User } from '../models/User.js';
import { Employee } from '../models/Hr.js';
import { generateCode } from '../services/codeSequence.js';
import { MODES, calculateLoan } from '../services/loanCalculator.js';
import { evaluateLoan } from './loanCalculatorController.js';
import { borrowerState } from './emiController.js';
import { missingDetails, requisitionGaps, partyGaps } from '../utils/memberDetails.js';
import { branchFilter, isAdmin, maskMobile } from './groupController.js';
import { asString, escapeRegex, parseDateOnly, parsePaging, HttpError, startOfToday } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { checkGstin, verifyGstin } from '../services/gstVerify.js';
import { StockProduct } from '../models/StockProduct.js';
import { CivilCheck } from '../models/CivilCheck.js';
import { civilFeePaise } from '../models/AppSetting.js';
import { checkPanFormat, kycProviderConfigured, verifyPan } from '../services/kycVerify.js';
import { verifyPanDetailedWithCgpay } from '../services/cgpayService.js';
import { takeVerified, consumeChallenge, issueOtp } from '../services/otpChallenges.js';
import { sendSms } from '../services/sms.js';
import { verhoeff } from './memberController.js';
import { notifyApprovers } from '../services/notify.js';
import { blockedCodes } from '../services/blockedStaff.js';
import { defaultWorkDate, assertDayOpen, assertDayCloseUnlocked, branchWorkingDate } from '../services/dayOpen.js';
import { assertNotSundayOrHoliday } from '../services/holidays.js';
import { ProductSaleOrder } from '../modules/employee/employeeAppModel.js';
import { accountLabel, readBankAccount } from '../services/bankAccountPick.js';

const FULL_MOBILE_ROLES = ['super_admin', 'admin', 'accountant'];
const POPULATE = [{ path: 'branch', select: 'code name' }];
const dateOnly = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const rupees = (p) => (p === undefined || p === null ? null : p / 100);
const invalid = (errors) => new HttpError(422, 'Please correct the highlighted fields', errors);

const KIND_LABEL = { personal: 'Personal loan', group: 'Group loan', business: 'Business / MSME loan', product: 'Product loan' };
// The scheme type each kind of requisition is made under.
const SCHEME_TYPES = { personal: ['personal'], group: ['group'], business: ['business', 'msme'], product: ['product'] };

const ageOn = (dob, on) => {
  let a = on.getUTCFullYear() - dob.getUTCFullYear();
  const m = on.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && on.getUTCDate() < dob.getUTCDate())) a -= 1;
  return a;
};

const presentScheme = (s) => ({
  id: s._id,
  code: s.code,
  name: s.name,
  loanType: s.loanType,
  amountMin: s.amountMinPaise / 100,
  amountMax: s.amountMaxPaise / 100,
  termUnit: s.termUnit,
  termMin: s.termMin,
  termMax: s.termMax,
  ageMin: s.ageMin,
  ageMax: s.ageMax,
  roiMin: s.roiMinBp / 100,
  roiMax: s.roiMaxBp / 100,
  modes: (Array.isArray(s.modes) ? s.modes : ['weekly', 'monthly']).map((m) =>
    typeof m === 'object' && m !== null
      ? m
      : { value: String(m), label: MODES[m]?.label || String(m).charAt(0).toUpperCase() + String(m).slice(1), unit: MODES[m]?.unit || '' }
  ),
  calculationType: s.calculationType,
  emiType: s.emiType,
  securityType: s.securityType,
  securityPercent: s.securityBp / 100,
  securityDeposit: s.securityDeposit?.type === 'fixed'
    ? { type: 'fixed', value: s.securityDeposit.value / 100 }
    : { type: 'percentage', value: (s.securityDeposit?.value ?? s.securityBp ?? 0) / 100 },
  processingFee: { type: s.processingFee.type, value: s.processingFee.value / 100 },
  fileCharge: s.fileCharge ? { type: s.fileCharge.type, value: s.fileCharge.value / 100 } : { type: 'fixed', value: 0 },
  gracePeriodDays: s.gracePeriodDays || 0,
  civilRequired: Boolean(s.civilRequired),
  minCivilScore: s.minCivilScore ?? null,
});

/** Active schemes the requisition form of a kind can choose from. */
export async function schemes(req, res) {
  const kind = REQUISITION_KINDS.includes(req.query.kind) ? req.query.kind : 'personal';
  let types = SCHEME_TYPES[kind];
  // Business / MSME: the user first chooses which of the two.
  if (kind === 'business' && ['business', 'msme'].includes(req.query.type)) types = [req.query.type];
  const items = await LoanScheme.find({ isDeleted: false, isActive: true, loanType: { $in: types } }).sort({ name: 1 });
  res.json({ items: items.map(presentScheme) });
}

/** Products in stock that a product loan can be taken for. */
export async function stockProducts(req, res) {
  // Loans are given from the stock of the branch of the requisition.
  if (!mongoose.isValidObjectId(String(req.query.branch || ''))) return res.json({ items: [] });
  await assertBranchAccess(req.user, req.query.branch);
  const branchObjId = new mongoose.Types.ObjectId(req.query.branch);
  const items = await StockProduct.find({
    isDeleted: false,
    isActive: true,
    stockQty: { $gt: 0 },
    $or: [{ branch: branchObjId }, { branch: String(req.query.branch) }],
  }).sort({ name: 1 });
  res.json({ items: items.map((p) => ({ id: p._id, code: p.code, name: p.name, category: p.category || '', unitPrice: p.unitPricePaise / 100, stockQty: p.stockQty })) });
}

/** What can be verified for a business / MSME requisition: the borrower's PAN and the Aadhaar OTP service. */
export async function verificationStatus(req, res) {
  if (!mongoose.isValidObjectId(req.params.memberId)) throw new HttpError(404, 'Borrower not found');
  const m = await Member.findOne({ _id: req.params.memberId, isDeleted: false, ...branchFilter(req.user) }).select('pan panVerifiedAt panHolderName panDetails name aadhaar aadhaarVerifiedAt aadhaarDetails voterId voterVerifiedAt voterDetails guarantor.name guarantor.mobile guarantor.aadhaar guarantor.aadhaarVerifiedAt guarantor.aadhaarDetails guarantor.pan guarantor.panVerifiedAt guarantor.panHolderName guarantor.panDetails');
  if (!m) throw new HttpError(404, 'Borrower not found');
  const fmt = m.pan ? checkPanFormat(m.pan) : { ok: false };
  let panDetails = m.panDetails || null;
  const shouldFetchLivePan = req.query.verifyPan === '1' && m.pan && fmt.ok && (req.query.force === '1' || !m.panVerifiedAt || !m.panDetails);
  if (shouldFetchLivePan) {
    try {
      const detailed = await verifyPanDetailedWithCgpay(m.pan);
      if (detailed?.success || String(detailed?.status).toLowerCase() === 'verified') {
        panDetails = detailed.data;
        const panHolder = detailed.data?.fullName || detailed.data?.name || detailed.fullName || '';
        m.panVerifiedAt = m.panVerifiedAt || new Date();
        if (panHolder && !m.panHolderName) m.panHolderName = panHolder;
        m.panDetails = panDetails;
        await m.save();
      } else {
        const basic = await verifyPan(m.pan);
        if (basic?.status === 'verified') {
          panDetails = basic.data || { pan: m.pan, fullName: basic.fullName || basic.holderName || basic.name };
          const panHolder = basic.fullName || basic.holderName || basic.name || '';
          m.panVerifiedAt = m.panVerifiedAt || new Date();
          if (panHolder && !m.panHolderName) m.panHolderName = panHolder;
          m.panDetails = panDetails;
          await m.save();
        }
      }
    } catch (e) {
      if (!panDetails) panDetails = { error: e.message };
    }
  }
  res.json({
    pan: {
      present: Boolean(m.pan),
      panNumber: m.pan || '',
      formatOk: Boolean(fmt.ok),
      verified: Boolean(m.panVerifiedAt || (panDetails && !panDetails.error)),
      holderName: panDetails?.fullName || m.panHolderName || '',
      details: panDetails,
    },
    aadhaar: {
      present: Boolean(m.aadhaar),
      masked: m.aadhaar ? `XXXX XXXX ${String(m.aadhaar).slice(-4)}` : '',
      verified: Boolean(m.aadhaarVerifiedAt),
      details: m.aadhaarDetails || null,
      otpServiceConnected: kycProviderConfigured(),
    },
    voter: {
      present: Boolean(m.voterId),
      voterId: m.voterId || '',
      verified: Boolean(m.voterVerifiedAt),
      details: m.voterDetails || null,
    },
    guarantor: {
      name: m.guarantor?.name || '',
      mobile: m.guarantor?.mobile || '',
      aadhaarPresent: Boolean(m.guarantor?.aadhaar),
      aadhaarNumber: m.guarantor?.aadhaar || '',
      aadhaarMasked: m.guarantor?.aadhaar ? `XXXX XXXX ${String(m.guarantor.aadhaar).slice(-4)}` : '',
      aadhaarVerified: Boolean(m.guarantor?.aadhaarVerifiedAt),
      aadhaarDetails: m.guarantor?.aadhaarDetails || null,
      panPresent: Boolean(m.guarantor?.pan),
      panNumber: m.guarantor?.pan || '',
      panVerified: Boolean(m.guarantor?.panVerifiedAt),
      panHolderName: m.guarantor?.panHolderName || '',
      panDetails: m.guarantor?.panDetails || null,
    },
  });
}

// ---- borrower (personal / business / product) ----------------------------------------------------------------
async function assertBranchAccess(user, branch) {
  if (!mongoose.isValidObjectId(branch)) throw new HttpError(422, 'Select the branch first');
  if (isAdmin(user)) return;
  let userBranches = [
    ...(user.branches || []).map((x) => String(x?._id || x)),
    ...(user.branch ? [String(user.branch?._id || user.branch)] : []),
  ];
  if (userBranches.length === 0 && user.employeeCode) {
    const emp = await Employee.findOne({ employeeCode: user.employeeCode }).select('branch').lean();
    if (emp?.branch) userBranches.push(String(emp.branch._id || emp.branch));
  }
  if (userBranches.length > 0 && !userBranches.includes(String(branch))) {
    throw new HttpError(403, 'You can only use branches assigned to you');
  }
}

/** Members of a branch that can be picked on the form. */
export async function borrowers(req, res) {
  let targetBranch = req.query.branch;
  if (!targetBranch || !mongoose.isValidObjectId(targetBranch)) {
    let userBranches = [
      ...(req.user.branches || []).map((x) => String(x?._id || x)),
      ...(req.user.branch ? [String(req.user.branch?._id || req.user.branch)] : []),
    ];
    if (userBranches.length === 0 && req.user.employeeCode) {
      const emp = await Employee.findOne({ employeeCode: req.user.employeeCode }).select('branch').lean();
      if (emp?.branch) userBranches.push(String(emp.branch._id || emp.branch));
    }
    targetBranch = userBranches[0];
  }
  await assertBranchAccess(req.user, targetBranch);
  const filter = { isDeleted: false, branch: targetBranch, isBlocked: { $ne: true } };
  const q = asString(req.query.q).trim();
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ code: rx }, { name: rx }, { mobile: rx }, { aadhar: rx }, { aadhaar: rx }];
  }
  const items = await Member.find(filter).select('code name mobile husbandName').sort({ code: 1 }).limit(30).lean();
  res.json({ items: items.map((m) => ({ id: m._id, code: m.code, name: m.name, mobile: m.mobile, husbandName: m.husbandName || '' })) });
}

// A loan is still running while its requisition is pending or approved (there is no loan closing yet).
const RUNNING = ['pending', 'approved'];

/** member id -> ids of the schemes the member has a loan in that is not finished. */
/**
 * Of these requisitions, the loans that are still unfinished. An approved loan that was paid out is finished for a member once it is
 * settled (loan or death settlement) or all its installments are paid; that member then no longer counts as having a running loan.
 * Returns plain copies whose member list holds only the members whose loan is still open.
 */
async function unfinishedRows(rows) {
  const paid = rows.filter((r) => r.status === 'approved' && r.disbursedAt);
  const closed = new Map();
  if (paid.length) {
    const pays = await LoanPayment.find({ requisition: { $in: paid.map((r) => r._id) }, status: 'paid' });
    const asOf = startOfToday();
    for (const p of pays) {
      const done = new Set();
      for (const line of p.lines) {
        // eslint-disable-next-line no-await-in-loop
        const st = await borrowerState(p, line, asOf);
        if (st.settled || !st.left.length) done.add(String(line.member));
      }
      closed.set(String(p.requisition), done);
    }
  }
  const out = [];
  for (const r of rows) {
    const done = closed.get(String(r._id));
    const o = typeof r.toObject === 'function' ? r.toObject() : { ...r };
    if (done) {
      if (o.member && done.has(String(o.member))) o.member = undefined;
      o.members = (o.members || []).filter((id) => !done.has(String(id)));
      if (!o.member && !(o.members || []).length) continue; // every borrower of this loan is done
    }
    out.push(o);
  }
  return out;
}

async function runningSchemes(memberIds) {
  const rows = await unfinishedRows(await LoanRequisition.find({
    isDeleted: false,
    status: { $in: RUNNING },
    $or: [{ member: { $in: memberIds } }, { members: { $in: memberIds } }],
  }).select('member members scheme status disbursedAt'));
  const map = new Map(memberIds.map((id) => [String(id), new Set()]));
  rows.forEach((r) => {
    const ids = [r.member, ...(r.members || [])].filter(Boolean).map(String);
    ids.forEach((id) => map.get(id)?.add(String(r.scheme)));
  });
  return map;
}

// The newest civil check of a member, for the forms and as a snapshot on a requisition.
async function civilSnapshot(memberId) {
  const c = await CivilCheck.findOne({ member: memberId, isDeleted: false }).sort({ reportDate: -1, createdAt: -1 });
  if (!c) return null;
  const configuredFee = await civilFeePaise();
  const feePaise = (c.feePaise && c.feePaise > 0) ? c.feePaise : configuredFee;
  return {
    score: c.score,
    reportDate: dateOnly(c.reportDate),
    bureau: c.bureau,
    daysOld: Math.floor((Date.now() - c.reportDate.getTime()) / 86_400_000),
    fee: feePaise / 100,
    feePaise,
  };
}

async function civilFor(memberId) {
  const c = await civilSnapshot(memberId);
  return c ? { civilCheck: { score: c.score, reportDate: new Date(c.reportDate), bureau: c.bureau, fee: c.fee } } : {};
}

/**
 * A scheme with "Civil required" needs the civil score of the borrower, at least the minimum of the scheme.
 * The score comes strictly from the actual CivilCheck on record or verified input for the member.
 */
async function civilGate({ scheme, member, enteredScore }) {
  const latest = member?._id ? await civilSnapshot(member._id) : null;
  const minRequired = scheme.minCivilScore || scheme.cibilMin || (scheme.civilRequired ? 300 : null);
  if (!scheme.civilRequired && !minRequired) return { skip: true, score: latest?.score ?? enteredScore ?? null };
  const score = latest?.score ?? (enteredScore ? Number(enteredScore) : null);
  if (score === null || score === undefined || isNaN(score)) {
    return { error: `${scheme.name} needs the CIBIL score of ${member?.code || 'borrower'}. Please enter or record a valid CIBIL score.` };
  }
  if (!Number.isInteger(score) || score < 300 || score > 900) {
    return { error: `The CIBIL score (${score}) of ${member?.code || 'borrower'} is invalid (300 to 900).` };
  }
  if (minRequired && score < minRequired) {
    return { error: `The CIBIL score ${score} of ${member?.code || 'borrower'} is below the minimum required (${minRequired}) for ${scheme.name}` };
  }
  return { score, record: false };
}

/** No civil score entered on a loan requisition is recorded as a fake bureau report. Scores must come from Civil Check. */
async function recordCivil() {
  // Scores come strictly from actual CivilCheck records; no-op.
}

async function previousLoanPaise(memberId) {
  const last = await LoanRequisition.findOne({ member: memberId, isDeleted: false, status: { $ne: 'cancelled' } })
    .sort({ createdAt: -1 })
    .select('amountPaise');
  return last ? last.amountPaise : 0;
}

export const KYC_DOC_LABELS = {
  memberPhoto: 'Member Live Photo',
  signaturePhoto: 'Member Signature',
  aadhaarPhoto: 'Aadhaar Card Front',
  aadhaarBackPhoto: 'Aadhaar Card Back',
  panPhoto: 'PAN Card',
  'guarantor.photo': 'Guarantor Photo',
  'guarantor.signature': 'Guarantor Signature',
  'guarantor.aadhaarPhoto': 'Guarantor Aadhaar Front',
  'guarantor.aadhaarBackPhoto': 'Guarantor Aadhaar Back',
  'guarantor.jointPhoto': 'Member + Guarantor Joint Photo',
  'nominee.photo': 'Nominee Photo',
  'nominee.signature': 'Nominee Signature',
  'nominee.aadhaarPhoto': 'Nominee Aadhaar Front',
  'nominee.aadhaarBackPhoto': 'Nominee Aadhaar Back',
};

export function getUnverifiedKycDocs(m, kind = '') {
  if (!m) return [];
  const baseKeys = ['memberPhoto', 'signaturePhoto', 'aadhaarPhoto', 'aadhaarBackPhoto'];

  const hasMemberPan = Boolean(m.pan || (m.kycKeys || []).includes('panPhoto') || m.panPhoto);
  const hasGuarantorPan = Boolean(m.guarantor?.pan || (m.kycKeys || []).includes('guarantor.panPhoto') || m.guarantor?.panPhoto);

  if (kind === 'group') {
    // Note 7 Item 12: In group loan, if either member OR guarantor has uploaded PAN, PAN requirement is satisfied!
    const docState = new Map((m.kycDocs || []).map((d) => [d.key, d.status]));
    const memberPanApproved = docState.get('panPhoto') === 'approved';
    const guarantorPanApproved = docState.get('guarantor.panPhoto') === 'approved';

    if (!memberPanApproved && !guarantorPanApproved) {
      if (hasMemberPan) baseKeys.push('panPhoto');
      else if (hasGuarantorPan) baseKeys.push('guarantor.panPhoto');
    }
  } else {
    if (hasMemberPan) {
      baseKeys.push('panPhoto');
    }
    if ((m.kycKeys || []).includes('guarantor.panPhoto')) {
      baseKeys.push('guarantor.panPhoto');
    }
  }

  // Point 14: Mandatory Guarantor KYC documents for Requisition
  if (m.guarantor?.name || (m.kycKeys || []).some((k) => k.startsWith('guarantor.'))) {
    baseKeys.push('guarantor.photo', 'guarantor.signature', 'guarantor.aadhaarPhoto', 'guarantor.aadhaarBackPhoto', 'guarantor.jointPhoto');
  }

  const allKeys = [...new Set([...baseKeys, ...(m.kycKeys || [])])].filter(
    (k) => !(k.startsWith('nominee.') && m.nominee?.sameAsGuarantor)
  );

  const docState = new Map((m.kycDocs || []).map((d) => [d.key, d.status]));
  const missingOrUnverified = [];

  for (const k of allKeys) {
    const status = docState.get(k);
    const label = KYC_DOC_LABELS[k] || k;
    if (status === 'rejected') {
      missingOrUnverified.push({ key: k, label, status: 'rejected' });
    } else if (status !== 'approved') {
      // 'missing' = not uploaded yet (Documents Pending); 'pending' = uploaded, waiting for the KYC review (KYC Under Review)
      const uploaded = (m.kycKeys || []).includes(k) || Boolean(status);
      missingOrUnverified.push({ key: k, label, status: uploaded ? 'pending' : 'missing' });
    }
  }
  return missingOrUnverified;
}

export async function runningLoansForMember(memberId) {
  const mId = String(memberId);
  const rows = await unfinishedRows(
    await LoanRequisition.find({
      isDeleted: false,
      status: { $in: RUNNING },
      $or: [{ member: memberId }, { members: memberId }],
    }).select('formId kind mode scheme schemeName amountPaise status disbursedAt business')
  );

  const reqLoans = rows.map((r) => ({
    id: r._id,
    formId: r.formId,
    kind: r.kind,
    loanType: r.business?.loanType || r.kind,
    schemeId: String(r.scheme),
    schemeName: r.schemeName,
    mode: r.mode,
    amount: r.amountPaise ? r.amountPaise / 100 : 0,
    status: r.status,
  }));

  // Also check paid loans in LoanPayment that are not finished or settled yet
  const payments = await LoanPayment.find({
    status: 'paid',
    $or: [{ 'lines.member': memberId }, { 'lines.code': memberId }],
  }).select('receiptNo loanId schemeName mode totalAmountPaise lines requisition schedule installmentPaise paidOn emiStartDate emiEndDate installments').lean();

  const asOf = startOfToday();
  const paymentLoans = [];
  for (const p of payments) {
    const line = (p.lines || []).find((l) => String(l.member) === mId || l.code === mId);
    if (!line) continue;
    // eslint-disable-next-line no-await-in-loop
    const st = await borrowerState(p, line, asOf);
    if (!st.settled && st.left.length > 0) {
      if (!p.requisition || !reqLoans.some((r) => String(r.id) === String(p.requisition))) {
        paymentLoans.push({
          id: p._id,
          formId: p.loanId || p.receiptNo,
          kind: line.kind || 'loan',
          loanType: line.loanType || 'loan',
          schemeId: String(line.scheme || ''),
          schemeName: p.schemeName || line.schemeName || 'Active Loan',
          mode: p.mode || line.mode || '',
          amount: line.amountPaise ? line.amountPaise / 100 : (p.totalAmountPaise || 0) / 100,
          status: 'paid_active',
        });
      }
    }
  }

  return [...reqLoans, ...paymentLoans];
}

/** Everything the form fills in by itself once a borrower is chosen. */
export async function borrowerDetail(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Borrower not found');
  const m = await Member.findOne({ _id: req.params.id, isDeleted: false, ...branchFilter(req.user) });
  if (!m) throw new HttpError(404, 'Borrower not found');

  const issues = [];
  if (m.isBlocked) issues.push('This borrower is blocked');
  if (m.writeOff?.totalPaise > 0) issues.push(`Written-off member: ₹${(m.writeOff.totalPaise - (m.writeOff.paidPaise || 0)) / 100} of a loan the company wrote off is still due (Borrower Synopsis → Pay due). The admin has to unblock the member before a new loan.`);
  issues.push(...notReady(m));

  // Active loans for this borrower (enforcing Point 10, 11, 13.5 single loan limits)
  const activeLoans = await runningLoansForMember(m._id);
  const running = (await runningSchemes([m._id])).get(String(m._id));
  const unverifiedDocs = getUnverifiedKycDocs(m);

  res.json({
    borrower: {
      id: m._id,
      code: m.code,
      name: m.name,
      husbandName: m.husbandName || '',
      dob: dateOnly(m.dob),
      age: ageOn(m.dob, new Date()),
      gender: m.gender,
      address: m.address,
      pincode: m.pincode,
      district: m.district,
      state: m.state,
      mobile: FULL_MOBILE_ROLES.includes(req.user.role) ? m.mobile : maskMobile(m.mobile),
      legacyImport: Boolean(m.legacyImport),
      preRequisitionStatus: preRequisitionStatus(m),
      writtenOff: m.writeOff?.totalPaise > 0 ? { due: (m.writeOff.totalPaise - (m.writeOff.paidPaise || 0)) / 100 } : null,
      pan: m.pan || '',
      voterId: m.voterId || '',
      guarantorName: m.guarantor?.name || '',
      guarantor: m.guarantor ? {
        name: m.guarantor.name || '',
        relation: m.guarantor.relation || '',
        mobile: m.guarantor.mobile || '',
        aadhaar: m.guarantor.aadhaar || '',
        pan: m.guarantor.pan || '',
        voterId: m.guarantor.voterId || '',
        photo: m.guarantor.photo || '',
        signature: m.guarantor.signature || '',
        aadhaarPhoto: m.guarantor.aadhaarPhoto || '',
        aadhaarBackPhoto: m.guarantor.aadhaarBackPhoto || '',
        jointPhoto: m.guarantor.jointPhoto || '',
      } : null,
      previousLoanAmount: rupees(await previousLoanPaise(m._id)),
      runningSchemeIds: [...new Set([...(running || []), ...activeLoans.map((l) => l.schemeId)])],
      loans: activeLoans,
      activeLoans,
      civilCheck: await civilSnapshot(m._id),
    },
    unverifiedDocs,
    issues,
  });
}

// ---- group ----------------------------------------------------------------------------------------------------
/** Groups of a branch, optionally narrowed to one employee. */
export async function groups(req, res) {
  await assertBranchAccess(req.user, req.query.branch);
  const filter = { isDeleted: false, isActive: true, branch: req.query.branch };
  const emp = asString(req.query.employeeCode).toUpperCase();
  if (emp) filter.employeeCode = emp;
  const q = asString(req.query.q);
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ code: rx }, { name: rx }, { leaderName: rx }];
  }
  const items = await Group.find(filter).sort({ code: 1 }).limit(50);
  res.json({
    items: items.map((g) => ({
      id: g._id,
      code: g.code,
      name: g.name,
      leaderName: g.leaderName,
      employeeCode: g.employeeCode || '',
      memberCount: (g.members || []).length,
    })),
  });
}

// What a member needs before a loan can be asked for.
const MEMBER_PICK = 'code name isBlocked joiningApproval kycKeys kycDocs nominee.name nominee.sameAsGuarantor guarantor.name guarantor.relation guarantor.mobile guarantor.aadhaar guarantor.photo guarantor.signature guarantor.aadhaarPhoto guarantor.aadhaarBackPhoto guarantor.jointPhoto guarantor.deceasedOn guarantor.pan guarantor.voterId guarantorHistory.aadhaar guarantorHistory.pan guarantorHistory.deceasedOn guarantorChangeRequest.status voterId writeOff legacyImport pan mobile mobileVerifiedAt husbandName occupation education address pincode district state area dob gender aadhaar bankName ifsc accountNumber';

function guarantorDeathBlockMessage(m) {
  if (m.guarantorChangeRequest?.status === 'pending') {
    return 'Guarantor Change Required: इस सदस्य का नया गारंटर BM Approval के लिए लंबित है। BM Approval के बाद ही नया Loan Requisition बनाने की अनुमति मिलेगी।';
  }
  if (m.guarantor?.deceasedOn) {
    return 'Guarantor Change Required: इस सदस्य के पुराने लोन में दर्ज पति/गारंटर की मृत्यु हो चुकी है। नया लोन रिक्विजिशन बनाने से पहले नया गारंटर जोड़ना अनिवार्य है।';
  }
  if ((m.guarantorHistory || []).some((h) => h.deceasedOn && ((h.aadhaar && m.guarantor?.aadhaar && h.aadhaar === m.guarantor.aadhaar) || (h.pan && m.guarantor?.pan && h.pan === m.guarantor.pan)))) {
    return 'Guarantor Change Required: वर्तमान गारंटर का Aadhaar/PAN मृत गारंटर से मेल खाता है। नया जीवित गारंटर जोड़ना अनिवार्य है।';
  }
  return '';
}

export function notReady(m) {
  const out = [];
  // a member registered in the app is not a member until the admin approves the joining
  if (m.joiningApproval?.status === 'pending') out.push('The joining of this member (registered in the app) is waiting for approval (App Section → Member Joining Approval)');
  if (m.joiningApproval?.status === 'rejected') out.push('The joining of this member was rejected');
  // Every member needs the details, a guarantor and a nominee before a loan, old-system (legacy) members too.
  // missingDetails() lists what an imported member still lacks (it is empty for every other member). The nominee is checked below.
  // Every member needs the details, bank, photos and PAN / Voter ID before a loan (see requisitionGaps()).
  const gaps = requisitionGaps(m);
  if (gaps.length) out.push(`Complete the member's details first (Member Details → Borrower Synopsis → Complete details): ${gaps.join(', ')}`);
  const partyTodo = partyGaps(m);
  if (partyTodo.length) out.push(`Complete the guarantor and nominee details (Member Details → Guarantor & Nominee): ${partyTodo.join('; ')}`);
  if (!m.guarantor?.name) out.push('Add the guarantor first (Member Details → Guarantor & Nominee)');
  else {
    const gErr = guarantorDeathBlockMessage(m);
    if (gErr) out.push(gErr);
  }
  if (!m.nominee?.name) out.push('Add the nominee first (Member Details → Guarantor & Nominee)');

  // Point 13.1: Explicit names of missing or unverified KYC documents
  // (the documents of a legacyImport member are still listed on the forms, but they do not hold back a loan)
  const unverified = getUnverifiedKycDocs(m);
  if (unverified.length > 0) {
    const names = unverified.map((u) => `${u.label} (${u.status === 'rejected' ? 'Rejected, upload again' : u.status === 'missing' ? 'Not uploaded' : 'Under review'})`);
    out.push(`KYC Documents Unverified: ${names.join(', ')}. Must be approved under KYC Review.`);
  }

  return out;
}

/** The pre-requisition verification status of a member: all six checks (details, contact, KYC and bank, guarantor, nominee, documents). */
export function preRequisitionStatus(m) {
  // the same rule as notReady(): every member needs the details, a guarantor and a nominee (old-system members too)
  const todo = [...requisitionGaps(m), ...partyGaps(m)];
  const noGuarantor = !m.guarantor?.name;
  const noNominee = !m.nominee?.name;
  if (todo.length || noGuarantor || noNominee) return 'Details Incomplete';
  const docs = getUnverifiedKycDocs(m); // (an old-system member is not held back by them, but the status tells it)
  if (docs.some((d) => d.status === 'rejected')) return 'KYC Rejected / Re-upload Required';
  if (docs.some((d) => d.status === 'missing')) return 'Documents Pending';
  if (docs.length) return 'KYC Under Review';
  return 'Pre-Requisition Verified';
}

async function loadGroup(req, id) {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Group not found');
  const g = await Group.findOne({ _id: id, isDeleted: false, ...branchFilter(req.user) }).populate('members.member', MEMBER_PICK);
  if (!g) throw new HttpError(404, 'Group not found');
  return g;
}

export async function groupDetail(req, res) {
  const g = await loadGroup(req, req.params.id);
  const members = g.members.filter((x) => x.member).map((x) => x.member);
  const issues = [];
  if (!g.isActive) issues.push('This group is inactive');
  if (members.length === 0) issues.push('The group has no members. Add members under Group Master → Group Members');
  const running = await runningSchemes(members.map((m) => m._id));
  const ids = members.map((m) => m._id);
  // the last loan amount and the newest civil score of each member
  const prevLoans = new Map();
  const civil = new Map();
  const civilFee = new Map();
  await Promise.all(members.map(async (m) => {
    prevLoans.set(String(m._id), await previousLoanPaise(m._id));
    const cs = await civilSnapshot(m._id);
    if (cs) {
      civil.set(String(m._id), cs.score);
      civilFee.set(String(m._id), cs.fee);
    }
  }));
  const groupLoans = await unfinishedRows(await LoanRequisition.find({ isDeleted: false, kind: 'group', group: g._id, status: { $in: RUNNING }, members: { $in: ids } })
    .select('formId members amountPaise additionalProducts schemeName mode term annualRateBp status disbursedAt'));
  const loanOf = (mid) => {
    const l = groupLoans.find((x) => x.members.some((id) => String(id) === String(mid)));
    if (!l) return null;
    const used = (l.additionalProducts || []).filter((a) => String(a.member) === String(mid)).reduce((s, a) => s + a.valuePaise, 0);
    const max = Math.floor((l.amountPaise * ADDITIONAL_PRODUCT_PERCENT) / 100);
    return { requisitionId: l._id, formId: l.formId, schemeName: l.schemeName, mode: l.mode, term: l.term, rate: l.annualRateBp / 100, amount: l.amountPaise / 100, topUpUsed: used / 100, topUpMax: max / 100, topUpLeft: Math.max(max - used, 0) / 100 };
  };

  const emp = g.employeeCode ? await User.findOne({ employeeCode: g.employeeCode }).select('name') : null;
  res.json({
    group: {
      id: g._id,
      code: g.code,
      name: g.name,
      leaderName: g.leaderName,
      employeeCode: g.employeeCode || '',
      employeeName: emp?.name || '',
      meetingType: resolveMeetingType(g),
      memberCount: members.length,
      members: members.map((m) => ({
        id: m._id,
        code: m.code,
        name: m.name,
        isBlocked: Boolean(m.isBlocked),
        legacyImport: Boolean(m.legacyImport),
        preRequisitionStatus: preRequisitionStatus(m),
        writtenOff: m.writeOff?.totalPaise > 0 ? { due: (m.writeOff.totalPaise - (m.writeOff.paidPaise || 0)) / 100 } : null,
        pan: m.pan || '',
        voterId: m.voterId || '',
        // why this member cannot be given a loan yet (documents, guarantor, nominee)
        issues: notReady(m),
        unverifiedDocs: getUnverifiedKycDocs(m, 'group'),
        // shown with the member's loan on the group form
        guarantorName: m.guarantor?.name || '',
        guarantor: m.guarantor ? {
          name: m.guarantor.name || '',
          relation: m.guarantor.relation || '',
          mobile: m.guarantor.mobile || '',
          aadhaar: m.guarantor.aadhaar || '',
          pan: m.guarantor.pan || '',
          voterId: m.guarantor.voterId || '',
          photo: m.guarantor.photo || '',
          signature: m.guarantor.signature || '',
          aadhaarPhoto: m.guarantor.aadhaarPhoto || '',
          aadhaarBackPhoto: m.guarantor.aadhaarBackPhoto || '',
          jointPhoto: m.guarantor.jointPhoto || '',
        } : null,
        previousLoan: rupees(prevLoans.get(String(m._id)) || 0),
        civilScore: civil.get(String(m._id)) ?? null,
        civilFee: civilFee.get(String(m._id)) ?? 0,
        // schemes in which this member still has an unfinished loan
        runningSchemeIds: [...(running.get(String(m._id)) || [])],
        // the loan this member has running in this group (one per member); more is only a product top-up
        runningInGroup: loanOf(m._id),
      })),
    },
    issues,
  });
}

// ---- EMI preview ----------------------------------------------------------------------------------------------
const calcInput = (b, loanDate) => ({
  schemeId: b.schemeId,
  amount: b.amount,
  rate: b.rate,
  mode: b.mode,
  term: b.term,
  startDate: loanDate ? dateOnly(loanDate) : undefined,
});

// A member of a group loan may take a product (goods) on top of the loan, up to this share of the loan.
export const ADDITIONAL_PRODUCT_PERCENT = 25;

export const resolveMeetingType = (g) => {
  if (!g) return 'weekly';
  const name = String(g.name || '').toLowerCase();
  if (/\b(daily|dly)\b|\[daily\]|\(daily\)|\(dly\)|\[dly\]/.test(name)) return 'daily';
  if (/\b(weekly|wly|wky)\b|\[weekly\]|\(weekly\)|\(wly\)|\[wly\]/.test(name)) return 'weekly';
  if (/\b(monthly|mly)\b|\[monthly\]|\(monthly\)|\(mly\)|\[mly\]/.test(name)) return 'monthly';
  const mt = String(g.meetingType || g.mode || '').toLowerCase();
  if (['daily', 'weekly', 'monthly'].includes(mt)) return mt;
  if (g.collectionDay !== undefined && g.collectionDay !== null && Number(g.collectionDay) > 0) return 'weekly';
  return 'weekly';
};

// A daily group has daily loans, a weekly group weekly loans and a monthly group monthly loans.
const MODE_NAME = { daily: 'daily', weekly: 'weekly', monthly: 'monthly' };
const groupModeError = (meetingType, mode) => (MODE_NAME[meetingType] && mode !== meetingType ? `This is a ${meetingType} group: its loans are ${meetingType} only` : '');

// EMI of the additional product: the same scheme rules, mode, term and rate, on the value of the goods only.
function additionalEmi(scheme, input, valuePaise, startDate) {
  return calculateLoan({
    principalPaise: valuePaise,
    annualRateBp: Math.round(input.rate * 100),
    calculationType: scheme.calculationType,
    emiType: scheme.calculationType === 'flat' ? 'equal' : scheme.emiType,
    mode: input.mode,
    term: input.term,
    startDate,
    roundingPaise: (scheme.installmentRounding ?? 1) * 100,
  });
}

/**
 * The product a member takes on top of a group loan is financed under a product loan scheme the user chooses. It is repaid with the
 * installments of the loan, so it uses the loan's mode and number of installments; the rate is the loan's, kept within the scheme's range.
 */
async function productLoanEmi({ schemeId, valuePaise, mode, term, rate, loanDate, code }) {
  const who = code ? `${code}: ` : '';
  if (!mongoose.isValidObjectId(String(schemeId || ''))) throw invalid({ additional: `Select the product loan scheme${code ? ` for ${code}` : ''}` });
  const scheme = await LoanScheme.findOne({ _id: schemeId, isDeleted: false });
  if (!scheme || !scheme.isActive || !SCHEME_TYPES.product.includes(scheme.loanType)) throw invalid({ additional: `${who}select an active product loan scheme` });
  // The scheme decides the amount range and the rate range. The product is repaid with the installments of the loan, so its mode and
  // number of installments are the loan's (a product scheme made for other modes can still be used for it).
  // A product on top of a loan is limited by the 25% of the loan (checked by the caller), so the scheme's minimum amount does not apply: a ₹200 product
  // is fine when 25% of the loan is ₹250. The scheme's top limit still does.
  if (valuePaise > scheme.amountMaxPaise) {
    throw invalid({ additional: `${who}${scheme.name} allows a product value up to ₹${scheme.amountMaxPaise / 100}; this one is ₹${valuePaise / 100}` });
  }
  const rateBp = Math.min(Math.max(Math.round(Number(rate) * 100), scheme.roiMinBp), scheme.roiMaxBp);
  let c;
  try {
    c = calculateLoan({
      principalPaise: valuePaise, annualRateBp: rateBp, calculationType: scheme.calculationType, emiType: scheme.calculationType === 'flat' ? 'equal' : scheme.emiType,
      mode, term: Number(term), startDate: loanDate ? new Date(loanDate) : new Date(), roundingPaise: (scheme.installmentRounding ?? 1) * 100,
    });
  } catch (err) {
    if (err instanceof RangeError) throw invalid({ additional: `${who}${err.message}` });
    throw err;
  }
  return { scheme, rateBp, installmentPaise: c.installmentAmount, totalInterestPaise: c.totalInterest, totalPayablePaise: c.totalPayable, installments: c.installments };
}

/** The EMI of a product taken on top of a loan under a product loan scheme (for the screens, before anything is saved). */
export async function productLoanPreview(req, res) {
  const b = req.body || {};
  const valuePaise = Math.round(Number(b.value) * 100);
  if (!Number.isFinite(valuePaise) || valuePaise < 100) throw invalid({ additional: 'Choose the product first' });
  const e = await productLoanEmi({ schemeId: b.schemeId, valuePaise, mode: String(b.mode || ''), term: b.term, rate: b.rate, loanDate: null, code: '' });
  res.json({ schemeName: e.scheme.name, rate: e.rateBp / 100, installments: e.installments, installmentAmount: e.installmentPaise / 100, totalInterest: e.totalInterestPaise / 100, totalPayable: e.totalPayablePaise / 100 });
}

// Cash in hand = loan amount - security - processing fee - file charge - insurance fee.
const cashAfterCharges = (amountPaise, charges) =>
  amountPaise
  - (charges ? Math.round(charges.processingFee * 100) + Math.round((charges.fileCharge || 0) * 100) + Math.round(charges.cost * 100) + Math.round(charges.securityAmount * 100) : 0);

/**
 * Validates product(s) a member of a group loan takes on top of the loan. `capFor(memberId)` is how much (paise)
 * that member may still take; each member gets one product here.
 */
async function buildAdditional({ items, members, capFor, scheme, input, loanDate, branchId }) {
  const out = [];
  const used = new Map();
  const seen = new Set();
  for (const a of items) {
    const mid = String(a?.member || '');
    const gm = members.find((x) => String(x._id) === mid);
    if (!gm) throw invalid({ additional: 'An additional product is for a member who is not getting the loan' });
    if (seen.has(mid)) throw invalid({ additional: `${gm.code} has more than one additional product` });
    seen.add(mid);
    if (!mongoose.isValidObjectId(String(a.stockProduct || ''))) throw invalid({ additional: `Select the product for ${gm.code}` });
    const p = await StockProduct.findOne({ _id: a.stockProduct, isDeleted: false, isActive: true, branch: branchId });
    if (!p) throw invalid({ additional: `The product chosen for ${gm.code} is not available in this branch` });
    const qty = Number(a.quantity);
    if (!Number.isInteger(qty) || qty < 1) throw invalid({ additional: `Enter the number of units for ${gm.code}` });
    used.set(String(p._id), (used.get(String(p._id)) || 0) + qty);
    if (used.get(String(p._id)) > p.stockQty) throw invalid({ additional: `Only ${p.stockQty} unit${p.stockQty === 1 ? '' : 's'} of ${p.name} in stock` });
    const valuePaise = p.unitPricePaise * qty;
    const maxPaise = capFor(mid);
    if (valuePaise > maxPaise) {
      throw invalid({ additional: `${gm.code}: product value (₹${valuePaise / 100}) exceeds the ${ADDITIONAL_PRODUCT_PERCENT}% limit of ₹${maxPaise / 100}. Requisition cannot be created.` });
    }
    const e = await productLoanEmi({ schemeId: a.schemeId, valuePaise, mode: input.mode, term: input.term, rate: input.rate, loanDate, code: gm.code });
    out.push({
      productId: p._id,
      member: gm._id,
      memberCode: gm.code,
      memberName: gm.name,
      product: { code: p.code, name: p.name, unitPricePaise: p.unitPricePaise, quantity: qty },
      valuePaise,
      scheme: e.scheme._id,
      schemeName: e.scheme.name,
      annualRateBp: e.rateBp,
      installmentPaise: e.installmentPaise,
      totalInterestPaise: e.totalInterestPaise,
      totalPayablePaise: e.totalPayablePaise,
    });
  }
  return out;
}

/** Takes units out of stock (a product was sold). All or nothing: when one line is short, what was taken is put back. */
export async function reserveStock(lines) {
  const done = [];
  try {
    for (const l of lines) {
      // eslint-disable-next-line no-await-in-loop
      const res = await StockProduct.updateOne({ _id: l.id, isDeleted: false, stockQty: { $gte: l.qty } }, { $inc: { stockQty: -l.qty } });
      if (!res.modifiedCount) throw new HttpError(409, `Not enough stock of ${l.name}`, { stockProduct: `Not enough stock of ${l.name}` });
      done.push(l);
    }
  } catch (err) {
    await releaseStock(done);
    throw err;
  }
  return done;
}
export const releaseStock = (lines) => Promise.all(lines.map((l) => StockProduct.updateOne({ _id: l.id }, { $inc: { stockQty: l.qty } })));

export async function preview(req, res) {
  const r = await evaluateLoan(calcInput(req.body || {}, null));
  const amountPaise = Math.round(r.input.amount * 100);
  // EMI of additional products (values in rupees) under the same scheme, mode, term and rate.
  let extras;
  if (Array.isArray(req.body?.extras) && req.body.extras.length) {
    const scheme = await LoanScheme.findById(r.input.scheme.id);
    const today = startOfToday();
    extras = req.body.extras.slice(0, 100).map((v) => {
      const paise = Math.round(Number(v) * 100);
      if (!Number.isFinite(paise) || paise < 100) return { value: Number(v) || 0, error: 'Too small' };
      try {
        const e = additionalEmi(scheme, r.input, paise, today);
        return { value: paise / 100, installmentAmount: rupees(e.installmentAmount), totalInterest: rupees(e.totalInterest), totalPayable: rupees(e.totalPayable) };
      } catch (err) {
        return { value: paise / 100, error: err.message };
      }
    });
  }
  res.json({
    summary: r.summary,
    charges: r.charges,
    input: r.input,
    cash: cashAfterCharges(amountPaise, r.charges) / 100,
    additionalMaxPercent: ADDITIONAL_PRODUCT_PERCENT,
    additionalMax: Math.floor((amountPaise * ADDITIONAL_PRODUCT_PERCENT) / 100) / 100,
    ...(extras ? { extras } : {}),
  });
}

// ---- create / list / view ---------------------------------------------------------------------------------------
const present = (r, user, { detail = false } = {}) => {
  const kind = r.kind || 'personal';
  const isGroup = kind === 'group';
  const out = {
    id: r._id,
    kind,
    kindLabel: KIND_LABEL[kind],
    batchId: r.batchId || null,
    batchFormId: r.batchFormId || '',
    batchCount: r.batchCount || 0,
    formId: r.formId,
    branch: r.branch?._id ? { id: r.branch._id, code: r.branch.code, name: r.branch.name } : null,
    loanDate: dateOnly(r.loanDate),
    // The "who": the borrower, or the group for a group loan.
    subjectCode: isGroup ? r.groupInfo?.code : r.borrower?.code,
    subjectName: isGroup ? r.groupInfo?.name : r.borrower?.name,
    // the member(s) of the loan: the borrower, or every member of the group (code and name)
    members: isGroup ? (r.groupInfo?.members || []).map((x) => ({ code: x.code, name: x.name })) : r.borrower?.code ? [{ code: r.borrower.code, name: r.borrower.name }] : [],
    schemeName: r.schemeName,
    amount: rupees(r.amountPaise),
    memberCount: isGroup ? r.memberCount : null,
    totalAmount: isGroup ? rupees(r.totalAmountPaise) : rupees(r.amountPaise),
    cash: rupees(r.cashPaise),
    totalCash: r.cashPaise === undefined || r.cashPaise === null ? null : isGroup ? (r.cashPaise * (r.memberCount || 1)) / 100 : r.cashPaise / 100,
    mode: r.mode,
    modeLabel: MODES[r.mode]?.label || r.mode,
    term: r.term,
    emi: rupees(r.installmentPaise),
    status: r.status,
    employeeCode: r.employeeCode,
    employeeName: r.employeeName || '',
    createdAt: r.createdAt,
    schemeId: r.scheme?._id || r.scheme,
    rate: r.annualRateBp / 100,
    requestedAmount: r.requestedAmountPaise ? rupees(r.requestedAmountPaise) : null,
    requestedSchemeName: r.requestedSchemeName || '',
    decidedAt: r.decidedAt || null,
    approvalDate: r.approvalDate || r.decidedAt || null,
    decidedByCode: r.decidedByCode || '',
    rejectReason: r.rejectReason || '',
    disbursedAt: r.disbursedAt || null,
  };
  if (detail) {
    Object.assign(out, {
      borrower: isGroup
        ? null
        : { ...r.borrower, dob: dateOnly(r.borrower?.dob), mobile: FULL_MOBILE_ROLES.includes(user.role) ? r.borrower?.mobile : maskMobile(r.borrower?.mobile) },
      group: isGroup ? r.groupInfo : null,
      business: r.business
        ? {
            loanType: r.business.loanType,
            businessName: r.business.businessName || '',
            gstNumber: r.business.gstNumber || '',
            gstVerified: Boolean(r.business.gstVerifiedAt),
            gstDetails: r.business.gstDetails || null,
            udgamNumber: r.business.udgamNumber || '',
            civilScore: r.business.civilScore ?? null,
            shopPhoto: r.business.shopPhoto || null,
            shopPhotos: (r.business.shopPhotos && r.business.shopPhotos.length ? r.business.shopPhotos : r.business.shopPhoto ? [r.business.shopPhoto] : []),
            shopOwnerPhoto: r.business.shopOwnerPhoto || null,
            voterCardNumber: r.business.voterCardNumber || '',
            voterCardPhoto: r.business.voterCardPhoto || null,
            guarantorBusinessHomePhotos: r.business.guarantorBusinessHomePhotos || [],
            guarantorStandingPhoto: r.business.guarantorStandingPhoto || null,
            guarantorStaffSelfie: r.business.guarantorStaffSelfie || null,
            bankStatement: r.business.bankStatement || null,
            itr: r.business.itr || null,
            agreement: r.business.agreement || null,
            udyamCertificate: r.business.udyamCertificate || null,
          }
        : null,
      product: r.product?.name
        ? { code: r.product.code, name: r.product.name, unitPrice: rupees(r.product.unitPricePaise), quantity: r.product.quantity }
        : null,
      civilCheck: r.civilCheck?.score ? { score: r.civilCheck.score, reportDate: dateOnly(r.civilCheck.reportDate), bureau: r.civilCheck.bureau } : null,
      verification: r.verification && (r.verification.panPresent !== undefined && r.verification.panPresent !== null || r.verification.aadhaarOtp) ? r.verification : null,
      supervisorVerification: r.supervisorVerification && (r.supervisorVerification.status === 'verified' || r.supervisorVerification.valueAmountPaise)
        ? {
            status: r.supervisorVerification.status || 'pending',
            visitType: r.supervisorVerification.visitType || '',
            businessHomePhotos: r.supervisorVerification.businessHomePhotos || [],
            customerPhoto: r.supervisorVerification.customerPhoto || null,
            selfiePhoto: r.supervisorVerification.selfiePhoto || null,
            guarantorVisitType: r.supervisorVerification.guarantorVisitType || '',
            guarantorBusinessHomePhotos: r.supervisorVerification.guarantorBusinessHomePhotos || [],
            guarantorPhoto: r.supervisorVerification.guarantorPhoto || null,
            guarantorSelfiePhoto: r.supervisorVerification.guarantorSelfiePhoto || null,
            valueAmount: r.supervisorVerification.valueAmountPaise != null ? rupees(r.supervisorVerification.valueAmountPaise) : null,
            remarks: r.supervisorVerification.remarks || '',
            verifiedAt: r.supervisorVerification.verifiedAt || null,
            verifiedByCode: r.supervisorVerification.verifiedByCode || '',
            verifiedByName: r.supervisorVerification.verifiedByName || '',
          }
        : null,
      additionalProducts: (r.additionalProducts || []).map((a) => ({
        memberCode: a.memberCode,
        memberName: a.memberName,
        product: { code: a.product?.code, name: a.product?.name, unitPrice: rupees(a.product?.unitPricePaise), quantity: a.product?.quantity },
        value: rupees(a.valuePaise),
        schemeName: a.schemeName || '',
        rate: a.annualRateBp ? a.annualRateBp / 100 : null,
        emi: rupees(a.installmentPaise),
        totalPayable: rupees(a.totalPayablePaise),
      })),
      formFrontPhoto: r.formFrontPhoto || null,
      formBackPhoto: r.formBackPhoto || null,
      cancelPhoto: r.cancelPhoto || null,
      formPhotoReview: r.formPhotoReview?.status ? {
        status: r.formPhotoReview.status,
        reason: r.formPhotoReview.reason || '',
        reviewedAt: r.formPhotoReview.reviewedAt || null,
        reviewedByCode: r.formPhotoReview.reviewedByCode || '',
      } : { status: 'pending', reason: '', reviewedAt: null, reviewedByCode: '' },
      visitVerification: r.visitVerification?.visitType ? {
        visitType: r.visitVerification.visitType,
        photos: r.visitVerification.photos || [],
        otpVerifiedAt: r.visitVerification.otpVerifiedAt || null,
      } : null,
      memberForms: (r.memberForms || []).map((f) => ({
        memberCode: f.memberCode,
        member: f.member,
        front: f.front || null,
        back: f.back || null,
        topUp: Boolean(f.topUp),
      })),
      previousLoanAmount: rupees(r.previousLoanPaise),
      schemeCode: r.schemeCode,
      rate: r.annualRateBp / 100,
      calculationType: r.calculationType,
      emiType: r.emiType,
      totalInterest: rupees(r.totalInterestPaise),
      totalPayable: rupees(r.totalPayablePaise),
      processingFee: rupees(r.processingFeePaise),
      fileCharge: rupees(r.fileChargePaise ?? 0),
      insuranceFee: rupees(r.insuranceFeePaise ?? 0),
      securityAmount: rupees(r.securityAmountPaise ?? 0),
      securityType: r.securityType || 'none',
    });
  }
  return out;
};

const IMAGE_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;
const DOC_RE = /^data:(application\/pdf|image\/png|image\/jpeg);base64,[A-Za-z0-9+/=]+$/;
const GST_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
// Udyam number: letters, digits, hyphen or slash (no fixed format is assumed).
const UDGAM_RE = /^[A-Z0-9][A-Z0-9/-]{4,29}$/;
const MAX_PHOTO_CHARS = 300_000;
const MAX_DOC_CHARS = 1_100_000; // ~800 KB file

async function readBusiness(b, errors, member, req) {
  const x = b.business || {};
  const out = {};
  const borrowerPanInput = asString(x.borrowerPan).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (member && !member.pan && borrowerPanInput) {
    const fmt = checkPanFormat(borrowerPanInput);
    if (!fmt.ok) {
      errors.borrowerPan = 'Enter a valid 10-character Borrower PAN (e.g. ABCDE1234F)';
    } else {
      member.pan = borrowerPanInput;
      if (x.borrowerPanDetails && typeof x.borrowerPanDetails === 'object') {
        member.panVerifiedAt = new Date();
        member.panDetails = x.borrowerPanDetails;
        member.panHolderName = x.borrowerPanDetails.fullName || x.borrowerPanDetails.name || member.panHolderName || '';
      } else {
        try {
          const detailed = await verifyPanDetailedWithCgpay(borrowerPanInput);
          if (detailed?.success || String(detailed?.status).toLowerCase() === 'verified') {
            member.panVerifiedAt = new Date();
            member.panDetails = detailed.data;
            member.panHolderName = detailed.data?.fullName || detailed.data?.name || '';
          }
        } catch {
          // Format is valid; leave unverified if provider unavailable
        }
      }
      await member.save();
    }
  }
  if (member?.guarantor && x.guarantorOkycVerified && x.guarantorOkycData && !member.guarantor.aadhaarVerifiedAt) {
    member.guarantor.aadhaarVerifiedAt = new Date();
    member.guarantor.aadhaarDetails = x.guarantorOkycData;
    await member.save();
  }
  out.loanType = asString(x.loanType);
  if (!['business', 'msme'].includes(out.loanType)) errors.loanType = 'Select Business or MSME';
  out.businessName = asString(x.businessName);
  if (out.businessName.length < 2 || out.businessName.length > 100) errors.businessName = 'Enter the business name';
  // GST number: required for a business loan and for an MSME loan. It is checked as a GSTIN (state, check
  // character) and against the borrower's PAN; the GST network confirms the registration when connected.
  out.gstNumber = asString(x.gstNumber).toUpperCase();
  if (!out.gstNumber) errors.gstNumber = 'GST number is required for a business / MSME loan';
  if (out.gstNumber) {
    const c = checkGstin(out.gstNumber, { pan: member?.pan });
    if (!c.ok) errors.gstNumber = c.message;
    else {
      out.gstStateCode = c.stateCode;
      const v = await verifyGstin(out.gstNumber);
      if (v.status === 'verified') {
        out.gstVerifiedAt = new Date();
        out.gstDetails = v.data || {
          legalName: v.legalName || v.businessName || '',
          tradeName: v.tradeName || '',
          registrationStatus: v.gstStatus || '',
          registrationDate: v.registrationDate || '',
          constitutionOfBusiness: v.constitutionOfBusiness || '',
          taxpayerType: v.taxpayerType || '',
          natureOfBusiness: v.natureOfBusiness || [],
          addressText: v.address || '',
        };
      }
      else if (v.status === 'not_found') errors.gstNumber = 'This GST number was not found';
    }
  }
  // The Udyam number belongs to an MSME loan only; a business loan has none.
  out.udgamNumber = out.loanType === 'msme' ? asString(x.udgamNumber).toUpperCase() : '';
  if (out.loanType === 'msme') {
    if (!out.udgamNumber) errors.udgamNumber = 'Udyam number is required for an MSME loan';
    else if (!UDGAM_RE.test(out.udgamNumber)) errors.udgamNumber = 'Enter a valid Udyam number (5 to 30 letters or digits)';
  }
  const latest = member?._id ? await civilSnapshot(member._id) : null;
  const score = latest?.score ?? null;
  if (score === null || score === undefined) {
    errors.civilScore = 'No civil check on record for this borrower. Please complete the Civil Check first.';
  } else if (!Number.isInteger(score) || score < 300 || score > 900) {
    errors.civilScore = `The civil score (${score}) is invalid (300 to 900)`;
  } else {
    out.civilScore = score;
  }

  // three photos of the shop are needed (the first one is also kept as the shop photo of the older screens)
  const shots = Array.isArray(x.shopPhotos) ? x.shopPhotos.map((p) => (typeof p === 'string' ? p : '')) : [typeof x.shopPhoto === 'string' ? x.shopPhoto : ''];
  out.shopPhotos = shots.slice(0, 3);
  if (shots.filter(Boolean).length < 3) errors.shopPhoto = 'Upload 3 photos of the shop';
  else if (out.shopPhotos.some((p) => !IMAGE_RE.test(p))) errors.shopPhoto = 'The shop photos must be PNG or JPEG images';
  else if (out.shopPhotos.some((p) => p.length > MAX_PHOTO_CHARS)) errors.shopPhoto = 'A shop photo is too large';
  out.shopPhoto = out.shopPhotos[0] || '';

  const doc = (field, label, required) => {
    const v = typeof x[field] === 'string' ? x[field] : '';
    if (!v) {
      if (required) errors[field] = `Upload the ${label}`;
    } else if (!DOC_RE.test(v)) errors[field] = `${label[0].toUpperCase()}${label.slice(1)} must be a PDF or image`;
    else if (v.length > MAX_DOC_CHARS) errors[field] = `${label[0].toUpperCase()}${label.slice(1)} must be 800 KB or smaller`;
    out[field] = v;
  };
  const reqImg = (val, field, label) => {
    const v = typeof val === 'string' ? val : '';
    if (!v) errors[field] = `Upload ${label}`;
    else if (!IMAGE_RE.test(v)) errors[field] = `${label} must be a PNG or JPEG image`;
    else if (v.length > MAX_PHOTO_CHARS) errors[field] = `${label} is too large`;
    return v;
  };
  out.shopOwnerPhoto = reqImg(x.shopOwnerPhoto, 'shopOwnerPhoto', 'Shop + Owner photo');
  doc('bankStatement', 'bank statement', true);
  // Documents of the business: income tax return, 3-year shop / business agreement, Udyam certificate (needed for MSME).
  doc('itr', 'income tax return (ITR)', false);
  doc('agreement', '3-year shop / business agreement', true);
  doc('udyamCertificate', 'Udyam certificate', out.loanType === 'msme');

  // Voter Card number is optional for Business / MSME (API verification remains active when entered)
  const voterNum = asString(x.voterCardNumber || member?.voterId || '').toUpperCase();
  out.voterCardNumber = voterNum;
  out.voterCardPhoto = x.voterCardPhoto ? reqImg(x.voterCardPhoto, 'voterCardPhoto', 'Voter Card photo') : '';

  // Guarantor verification photos: 2 Guarantor Business/Home photos + 1 Guarantor standing photo + 1 Staff selfie
  const gPhotos = Array.isArray(x.guarantorBusinessHomePhotos) ? x.guarantorBusinessHomePhotos.map((p) => (typeof p === 'string' ? p : '')) : [];
  out.guarantorBusinessHomePhotos = gPhotos.slice(0, 2);
  if (out.guarantorBusinessHomePhotos.filter(Boolean).length < 2) errors.guarantorBusinessHomePhotos = 'Upload 2 Guarantor Business / Home photos';
  else if (out.guarantorBusinessHomePhotos.some((p) => !IMAGE_RE.test(p))) errors.guarantorBusinessHomePhotos = 'Guarantor Business / Home photos must be PNG or JPEG images';
  else if (out.guarantorBusinessHomePhotos.some((p) => p.length > MAX_PHOTO_CHARS)) errors.guarantorBusinessHomePhotos = 'A Guarantor Business / Home photo is too large';
  out.guarantorStandingPhoto = reqImg(x.guarantorStandingPhoto, 'guarantorStandingPhoto', 'Guarantor standing photo');
  out.guarantorStaffSelfie = reqImg(x.guarantorStaffSelfie, 'guarantorStaffSelfie', 'Staff selfie with guarantor');

  // Guarantor Aadhaar, PAN and mandatory Guarantor Phone OTP for Business / MSME
  const gAadhaar = asString(x.guarantorAadhaar || member?.guarantor?.aadhaar || '').replace(/\D/g, '');
  if (!/^\d{12}$/.test(gAadhaar)) errors.guarantorAadhaar = 'Enter a valid 12-digit Guarantor Aadhaar number';
  out.guarantorAadhaar = gAadhaar;

  const gPan = asString(x.guarantorPan || member?.guarantor?.pan || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(gPan)) errors.guarantorPan = 'Enter a valid 10-character Guarantor PAN number';
  out.guarantorPan = gPan;

  const gMobile = asString(x.guarantorMobile || member?.guarantor?.mobile || '').replace(/\D/g, '').slice(-10);
  if (!/^[6-9]\d{9}$/.test(gMobile)) errors.guarantorMobile = 'Enter a valid 10-digit Guarantor mobile number';
  out.guarantorMobile = gMobile;

  const gOtpCh = gMobile && x.guarantorOtpChallengeId
    ? await takeVerified(x.guarantorOtpChallengeId, req.user, 'guarantor_mobile', gMobile)
    : null;
  if (!gOtpCh) errors.guarantorOtp = 'Guarantor phone OTP verification is mandatory for Business / MSME loan';
  out.guarantorOtpVerifiedAt = gOtpCh?.verifiedAt || null;

  // The borrower's Aadhaar number is filled in and the borrower confirms with an OTP sent to the mobile registered on the member.
  // The Aadhaar number is the one filled in at registration (fetched from the member record, never typed here).
  out.aadhaarMatched = Boolean(member?.aadhaar);
  if (!member?.aadhaar) errors.aadhaarNumber = 'The borrower has no Aadhaar number on record';
  out.aadhaarOkycVerified = Boolean(x.aadhaarOkycVerified || member?.aadhaarVerifiedAt);
  out.aadhaarOkycData = (x.aadhaarOkycData && typeof x.aadhaarOkycData === 'object') ? x.aadhaarOkycData : (member?.aadhaarDetails || null);
  out.panDetails = (x.panDetails && typeof x.panDetails === 'object') ? x.panDetails : null;
  out.otpChallenge = member && x.otpChallengeId ? await takeVerified(x.otpChallengeId, req.user, 'member_mobile', member.mobile) : null;
  if (!out.otpChallenge && !x.aadhaarOkycVerified) errors.otp = "Verify the Aadhaar OTP or borrower's registered mobile OTP";
  return out;
}

function checkFormPhoto(value, field, label, errors) {
  if (typeof value !== 'string' || !value) errors[field] = `${label} is required`;
  else if (!IMAGE_RE.test(value)) errors[field] = `${label} must be a PNG or JPEG image`;
  else if (value.length > MAX_PHOTO_CHARS) errors[field] = `${label} is too large`;
  return value;
}

/** Front and back form photo of every member getting a loan. */
function readMemberForms(items, members, errors) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  for (const m of members) {
    const f = list.find((x) => String(x?.member) === String(m._id)) || {};
    const front = checkFormPhoto(f.front, `memberForms.${m._id}.front`, `Form front photo of ${m.code}`, errors);
    const back = checkFormPhoto(f.back, `memberForms.${m._id}.back`, `Form back photo of ${m.code}`, errors);
    out.push({ member: m._id, memberCode: m.code, front, back });
  }
  return out;
}

/** Shared by all four forms. `kind` decides who the loan is for and which scheme types apply. */
export function createRequisition(kind) {
  return async (req, res) => {
    const b = req.body || {};

    // Branch
    const branchId = String(b.branch || '');
    if (!mongoose.isValidObjectId(branchId)) throw invalid({ branch: 'Select a branch' });
    if (!isAdmin(req.user) && !(req.user.branches || []).some((x) => String(x) === branchId)) {
      throw new HttpError(403, 'You can only use branches assigned to you');
    }

    // Loan date: the working day of the branch (the admin may choose a back date); Sundays and holidays are blocked
    const today = startOfToday();
    const loanDate = await requisitionDateOf(req, branchId, b.loanDate);
    await assertNotSundayOrHoliday(loanDate, branchId);
    await assertDayOpen(branchId, loanDate, req.user);

    // Who the loan is for
    let m = null;
    let g = null;
    let groupMembers = [];
    if (kind === 'group') {
      if (!mongoose.isValidObjectId(String(b.group || ''))) throw invalid({ group: 'Select the group' });
      g = await Group.findOne({ _id: b.group, isDeleted: false, branch: branchId }).populate('members.member', MEMBER_PICK);
      if (!g) throw invalid({ group: 'Group not found in this branch' });
      if (!g.isActive) throw new HttpError(409, 'This group is inactive', { group: 'This group is inactive' });
      groupMembers = g.members.filter((x) => x.member).map((x) => x.member);
      if (!groupMembers.length) throw new HttpError(409, 'The group has no members', { group: 'The group has no members' });
      // The loan goes to the members that were ticked.
      const ids = [...new Set((Array.isArray(b.memberIds) ? b.memberIds : []).map(String))];
      if (!ids.length) throw invalid({ memberIds: 'Select the members who get the loan' });
      const chosen = groupMembers.filter((x) => ids.includes(String(x._id)));
      if (chosen.length !== ids.length) throw invalid({ memberIds: 'A selected member is not in this group' });
      const blocked = chosen.filter((x) => x.isBlocked);
      if (blocked.length) throw new HttpError(409, `Blocked members cannot get a loan: ${blocked.map((x) => x.code).join(', ')}`, { memberIds: 'A selected member is blocked' });
      const deceased = chosen.find((x) => guarantorDeathBlockMessage(x));
      if (deceased) {
        const msg = guarantorDeathBlockMessage(deceased);
        throw new HttpError(409, `${deceased.code}: ${msg}`, {
          memberIds: msg,
          guarantorChangeRequired: 'true',
          memberId: String(deceased._id),
          memberCode: deceased.code,
        });
      }
      groupMembers = chosen;
    } else {
      if (!mongoose.isValidObjectId(String(b.member || ''))) throw invalid({ member: 'Select the borrower' });
      m = await Member.findOne({ _id: b.member, isDeleted: false, branch: branchId });
      if (!m) throw invalid({ member: 'Borrower not found in this branch' });
      if (m.isBlocked) throw new HttpError(409, 'This borrower is blocked', { member: 'This borrower is blocked' });
      const gErr = guarantorDeathBlockMessage(m);
      if (gErr) {
        throw new HttpError(409, gErr, {
          member: gErr,
          guarantorChangeRequired: 'true',
          memberId: String(m._id),
          memberCode: m.code,
        });
      }
      const reasons = notReady(m);
      if (reasons.length) throw new HttpError(409, `${m.code} is not ready for a loan: ${reasons.join('; ')}`, { member: reasons[0] });
    }

    // Application form photos are optional (removed from mandatory requisition flow).
    let formFrontPhoto;
    let formBackPhoto;
    let memberForms;
    if (kind === 'group') {
      memberForms = Array.isArray(b.memberForms)
        ? b.memberForms.filter((f) => f && f.member && (f.front || f.back)).map((f) => ({ member: f.member, memberCode: f.memberCode || '', front: f.front || '', back: f.back || '' }))
        : [];
    } else {
      formFrontPhoto = typeof b.formFrontPhoto === 'string' && b.formFrontPhoto ? b.formFrontPhoto : undefined;
      formBackPhoto = typeof b.formBackPhoto === 'string' && b.formBackPhoto ? b.formBackPhoto : undefined;
    }

    // Business / MSME extras
    let business = null;
    let otpCh = null;
    if (kind === 'business') {
      const errors = {};
      business = await readBusiness(b, errors, m, req);
      otpCh = business.otpChallenge;
      const panDetails = business.panDetails;
      const aadhaarOkycVerified = business.aadhaarOkycVerified;
      const aadhaarOkycData = business.aadhaarOkycData;
      delete business.otpChallenge;
      delete business.panDetails;
      delete business.aadhaarOkycVerified;
      delete business.aadhaarOkycData;
      req._bizVerification = { panDetails, aadhaarOkycVerified, aadhaarOkycData };
      if (!m.pan) {
        throw new HttpError(409, 'The borrower has no PAN. Add the PAN (Borrower Synopsis → Edit details) before a business or MSME loan.', { member: 'The borrower has no PAN' });
      }
      if (Object.keys(errors).length) throw invalid(Object.fromEntries(Object.entries(errors).map(([k, v]) => [`business.${k}`, v])));
    }

    // Personal / Product loan: Mobile OTP + visit type (Customer Business / Customer Home) + 2 home/business photos + 1 staff selfie
    let visitVerification = null;
    if (kind === 'personal' || kind === 'product') {
      const visitErrors = {};
      const visitType = asString(b.visitType);
      if (!['customer_business', 'customer_home'].includes(visitType)) {
        visitErrors.visitType = 'Select Customer Business or Customer Home Visit';
      }
      const rawShots = Array.isArray(b.visitPhotos) ? b.visitPhotos.map((p) => (typeof p === 'string' ? p : '')) : [];
      const visitPhotos = rawShots.slice(0, 3);
      if (visitPhotos.filter(Boolean).length < 3) {
        visitErrors.visitPhotos = 'Upload 2 Home/Business photos and 1 Staff selfie photo';
      } else if (visitPhotos.some((p) => !IMAGE_RE.test(p))) {
        visitErrors.visitPhotos = 'Visit photos must be PNG or JPEG images';
      } else if (visitPhotos.some((p) => p.length > MAX_PHOTO_CHARS)) {
        visitErrors.visitPhotos = 'A visit photo is too large';
      }
      otpCh = m && b.otpChallengeId ? await takeVerified(b.otpChallengeId, req.user, 'member_mobile', m.mobile) : null;
      if (!otpCh) visitErrors.otp = "Verify the borrower's registered mobile OTP";
      if (kind === 'personal') {
        const personalAadhaarVerified = Boolean(b.aadhaarOkycVerified || m?.aadhaarVerifiedAt);
        if (!personalAadhaarVerified) {
          visitErrors.aadhaarOtp = 'Verify Aadhaar-linked mobile OTP (OKYC) before submitting Personal Loan';
        }
        req._personalAadhaar = {
          aadhaarOkycVerified: personalAadhaarVerified,
          aadhaarOkycData: (b.aadhaarOkycData && typeof b.aadhaarOkycData === 'object') ? b.aadhaarOkycData : (m?.aadhaarDetails || undefined),
        };
      }
      if (Object.keys(visitErrors).length) throw invalid(visitErrors);
      visitVerification = {
        visitType,
        photos: visitPhotos,
        otpVerifiedAt: otpCh.verifiedAt,
      };
    }

    // Product loan: the stock product and the number of units decide the loan amount.
    let product = null;
    let productId = null;
    if (kind === 'product') {
      if (!mongoose.isValidObjectId(String(b.stockProduct || ''))) throw invalid({ stockProduct: 'Select the product' });
      const p = await StockProduct.findOne({ _id: b.stockProduct, isDeleted: false, isActive: true, branch: branchId });
      if (!p) throw invalid({ stockProduct: 'This product is not available in this branch' });
      const qty = Number(b.quantity);
      if (!Number.isInteger(qty) || qty < 1) throw invalid({ quantity: 'Enter the number of units (1 or more)' });
      if (qty > p.stockQty) throw invalid({ quantity: `Only ${p.stockQty} unit${p.stockQty === 1 ? '' : 's'} in stock` });
      product = { code: p.code, name: p.name, unitPricePaise: p.unitPricePaise, quantity: qty };
      productId = p._id;
      // The amount of the loan is the value of the goods.
      b.amount = String((p.unitPricePaise * qty) / 100);
    }

    // Scheme limits and the EMI come from the shared loan engine.
    if (!mongoose.isValidObjectId(String(b.schemeId || ''))) throw invalid({ schemeId: 'Select a loan scheme' });
    const r = await evaluateLoan(calcInput(b, loanDate));
    const scheme = await LoanScheme.findById(r.input.scheme.id);
    if (!SCHEME_TYPES[kind].includes(scheme.loanType)) throw invalid({ schemeId: `Select a ${KIND_LABEL[kind].toLowerCase()} scheme` });
    if (business && scheme.loanType !== business.loanType) {
      throw invalid({ schemeId: `This scheme is a ${scheme.loanType.toUpperCase()} scheme; choose a ${business.loanType.toUpperCase()} scheme` });
    }
    // the scheme may ask for a civil score
    const civilGateResult = await civilGate({ scheme, member: m, enteredScore: b.civilScore || (business && business.civilScore) });
    if (civilGateResult.error) throw invalid(business ? { 'business.civilScore': civilGateResult.error } : { civilScore: civilGateResult.error });

    // Enforce single active loan rules & prevent duplicate loans in the same scheme (Point 10, 11 & 13.5)
    if (m) {
      const activeLoans = await runningLoansForMember(m._id);
      if (kind === 'personal') {
        const runningPersonal = activeLoans.find((l) => (l.kind || '').toLowerCase().includes('personal') || l.loanType === 'personal');
        if (runningPersonal) {
          throw new HttpError(409, `This borrower already has an active personal loan (${runningPersonal.formId}). A member cannot have multiple personal loans simultaneously.`, {
            member: `Active personal loan (${runningPersonal.formId}) already running for this member`,
          });
        }
      }
      if (kind === 'business') {
        const runningBiz = activeLoans.find((l) => (l.kind || '').toLowerCase().includes('business') || l.loanType === 'business' || (l.kind || '').toLowerCase().includes('msme') || l.loanType === 'msme');
        if (runningBiz) {
          throw new HttpError(409, `This borrower already has an active business/MSME loan (${runningBiz.formId}). A member cannot have multiple business loans simultaneously.`, {
            member: `Active business loan (${runningBiz.formId}) already running for this member`,
          });
        }
      }
      if (kind === 'product') {
        const runningProduct = activeLoans.find((l) => (l.kind || '').toLowerCase().includes('product') || l.loanType === 'product');
        if (runningProduct) {
          throw new HttpError(409, `This borrower already has an active product loan (${runningProduct.formId}). A member cannot have multiple product loans simultaneously.`, {
            member: `Active product loan (${runningProduct.formId}) already running for this member`,
          });
        }
      }
      const sameScheme = activeLoans.find((l) => String(l.schemeId) === String(scheme._id));
      if (sameScheme) {
        throw new HttpError(409, `This borrower already has an active loan under ${scheme.name} (${sameScheme.formId}) which is not finished yet. Duplicate loans in the same scheme are strictly not permitted.`, {
          schemeId: `An active loan under "${scheme.name}" (${sameScheme.formId}) is not finished yet`,
        });
      }
    }
    if (g) {
      const ids = groupMembers.map((x) => x._id);
      // Within one group a member can have only one loan at a time; a further loan is a product top-up (up to 25%).
      const inGroup = await unfinishedRows(await LoanRequisition.find({ isDeleted: false, kind: 'group', group: g._id, status: { $in: RUNNING }, members: { $in: ids } }).select('formId members status disbursedAt'));
      const taken = groupMembers.filter((x) => inGroup.some((l) => l.members.some((id) => String(id) === String(x._id))));
      if (taken.length) {
        throw new HttpError(409, `${taken.map((x) => x.code).join(', ')} already ha${taken.length > 1 ? 've' : 's'} a running loan in this group. A member can take only one loan in a group; use "Add product loan" for up to ${ADDITIONAL_PRODUCT_PERCENT}% of that loan.`, {
          memberIds: 'Some selected members already have a loan in this group',
        });
      }
      const busy = await runningSchemes(ids);
      const clash = groupMembers.filter((x) => busy.get(String(x._id))?.has(String(scheme._id)));
      if (clash.length) {
        throw new HttpError(409, `These members already have an unfinished loan under ${scheme.name}: ${clash.map((x) => x.code).join(', ')}`, {
          memberIds: 'Some selected members already have a loan under this scheme',
        });
      }
    }
    let age = null;
    if (m) {
      age = ageOn(m.dob, loanDate);
      if (age < scheme.ageMin || age > scheme.ageMax) {
        throw invalid({ schemeId: `${scheme.name} is for ages ${scheme.ageMin} to ${scheme.ageMax}; the borrower is ${age}` });
      }
    }

    // Employee: chosen on the web form, otherwise the signed-in employee (supervisors cannot be field officer).
    let employeeCode = asString(b.employeeCode).toUpperCase();
    if (employeeCode) {
      const isSup = await isSupervisorStaff(employeeCode);
      const u = await User.findOne({ employeeCode: { $eq: employeeCode, $nin: await blockedCodes() }, $or: [{ isActive: true }, { legacyImport: true }] }).select('role branches');
      if (isSup || u?.role === 'supervisor') throw invalid({ employeeCode: 'Supervisor cannot be assigned as field officer for loan' });
      const emp = u || (await Employee.findOne({ employeeCode, isDeleted: false, isBlocked: { $ne: true }, status: 'active', branch: branchId }));
      const ok = emp && (['super_admin', 'admin'].includes(emp.role) || (emp.branches || [emp.branch]).some((x) => String(x?._id || x) === branchId));
      if (!ok) throw invalid({ employeeCode: 'Select a valid employee of this branch' });
    } else if (req.user.role !== 'supervisor') {
      employeeCode = req.user.employeeCode;
      if (!employeeCode) {
        employeeCode = await generateCode('employee');
        await User.updateOne({ _id: req.user._id, employeeCode: { $exists: false } }, { $set: { employeeCode } });
      }
    } else {
      throw invalid({ employeeCode: 'Select the field employee for this requisition' });
    }

    const amountPaise = Math.round(r.input.amount * 100);
    const cashPaise = cashAfterCharges(amountPaise, r.charges);
    if (cashPaise <= 0) {
      throw invalid({ amount: 'The security, processing fee and insurance fee are more than the loan amount' });
    }
    // Group loan: optional product(s) on top of the loan, each up to 25% of the loan amount.
    let additionalProducts = [];
    if (kind === 'group' && Array.isArray(b.additional) && b.additional.length) {
      const maxPaise = Math.floor((amountPaise * ADDITIONAL_PRODUCT_PERCENT) / 100);
      additionalProducts = await buildAdditional({ items: b.additional, members: groupMembers, capFor: () => maxPaise, scheme, input: r.input, loanDate, branchId });
    }

    const memberCount = g ? groupMembers.length : undefined;
    // The product is sold with the requisition, so its units leave the branch stock now.
    const reserved = await reserveStock([
      ...(product ? [{ id: productId, qty: product.quantity, name: product.name }] : []),
      ...additionalProducts.map((a) => ({ id: a.productId, qty: a.product.quantity, name: a.product.name })),
    ]);
    let doc;
    try {
    doc = await LoanRequisition.create({
      kind,
      formId: await generateCode('loanRequisition'),
      branch: branchId,
      loanDate,
      ...(m
        ? {
            member: m._id,
            borrower: {
              code: m.code, name: m.name, dob: m.dob, age, gender: m.gender, address: m.address, pincode: m.pincode,
              district: m.district, state: m.state, mobile: m.mobile, guarantorName: m.guarantor.name,
            },
            previousLoanPaise: await previousLoanPaise(m._id),
          }
        : {}),
      ...(g
        ? {
            group: g._id,
            groupInfo: {
              code: g.code, name: g.name, leaderName: g.leaderName, employeeCode: g.employeeCode,
              members: groupMembers.map((x) => ({ code: x.code, name: x.name })),
            },
            members: groupMembers.map((x) => x._id),
            memberCount,
            totalAmountPaise: amountPaise * memberCount,
          }
        : {}),
      ...(business ? { business } : {}),
      ...(additionalProducts.length ? { additionalProducts } : {}),
      ...(product ? { product } : {}),
      ...(m ? await civilFor(m._id) : {}),
      ...(business
        ? {
            verification: {
              panPresent: true,
              panFormatOk: checkPanFormat(m.pan).ok,
              panVerified: Boolean(m.panVerifiedAt || req._bizVerification?.panDetails),
              panDetails: req._bizVerification?.panDetails || undefined,
              aadhaarOtp: req._bizVerification?.aadhaarOkycVerified ? 'verified' : (otpCh ? 'verified' : 'not_available'),
              aadhaarMatched: Boolean(business.aadhaarMatched),
              aadhaarOkycData: req._bizVerification?.aadhaarOkycData || undefined,
              otpVerifiedAt: otpCh?.verifiedAt || (req._bizVerification?.aadhaarOkycVerified ? new Date() : undefined),
            },
          }
        : req._personalAadhaar
          ? {
              verification: {
                aadhaarOtp: req._personalAadhaar.aadhaarOkycVerified ? 'verified' : 'not_available',
                aadhaarMatched: Boolean(m?.aadhaar),
                aadhaarOkycData: req._personalAadhaar.aadhaarOkycData,
                otpVerifiedAt: otpCh?.verifiedAt || new Date(),
              },
            }
          : {}),
      ...(visitVerification ? { visitVerification } : {}),
      ...(kind === 'group' ? { memberForms } : { formFrontPhoto, formBackPhoto }),
      scheme: scheme._id,
      schemeCode: scheme.code,
      schemeName: scheme.name,
      amountPaise,
      mode: r.input.mode,
      term: r.input.term,
      annualRateBp: Math.round(r.input.rate * 100),
      calculationType: r.input.calculationType,
      emiType: r.input.emiType,
      installmentPaise: Math.round(r.summary.installmentAmount * 100),
      totalInterestPaise: Math.round(r.summary.totalInterest * 100),
      totalPayablePaise: Math.round(r.summary.totalPayable * 100),
      processingFeePaise: r.charges ? Math.round(r.charges.processingFee * 100) : 0,
      fileChargePaise: r.charges ? Math.round((r.charges.fileCharge || 0) * 100) : 0,
      insuranceFeePaise: r.charges ? Math.round(r.charges.cost * 100) : 0,
      securityAmountPaise: r.charges ? Math.round(r.charges.securityAmount * 100) : 0,
      cashPaise,
      securityType: r.charges?.securityType || 'none',
      employeeCode,
      createdBy: req.user._id,
      updatedBy: req.user._id,
    });
    } catch (err) {
      await releaseStock(reserved);
      throw err;
    }
    if (otpCh) await consumeChallenge(otpCh);
    await doc.populate(POPULATE);
    await audit(req, {
      action: 'loanRequisition.create',
      entity: 'LoanRequisition',
      entityId: doc._id,
      after: {
        formId: doc.formId,
        kind,
        for: m ? m.code : g.code,
        scheme: scheme.code,
        amount: r.input.amount,
        term: r.input.term,
        ...(business ? { business: { loanType: business.loanType, civilScore: business.civilScore } } : {}),
      },
    });
    notifyApprovers({ branch: doc.branch._id || doc.branch, exceptUser: req.user._id, includeManagers: kind !== 'business', title: 'New loan requisition', message: `${KIND_LABEL[kind] || 'Loan'} requisition ${doc.formId} for ${m ? `${m.code} ${m.name}` : `${g.code} ${g.name}`}: ₹${r.input.amount}. It waits for approval.` });
    const borrowerMobile = m?.mobile || doc.borrower?.mobile;
    if (borrowerMobile) {
      sendSms({
        to: borrowerMobile,
        type: 'loan_requisition',
        amount: Math.round(r.input.amount),
        loanId: doc.formId,
      }).catch((err) => console.warn('[LoanRequisition SMS] failed:', err.message));
    }
    res.status(201).json({ requisition: present(doc, req.user, { detail: true }) });
  };
}

export async function listRequisitions(req, res) {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 25 });
  const filter = { isDeleted: false, ...branchFilter(req.user) };
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  const status = asString(req.query.status);
  if (['pending', 'approved', 'rejected', 'cancelled'].includes(status)) filter.status = status;
  if (mongoose.isValidObjectId(req.query.group)) filter.group = req.query.group;
  if (mongoose.isValidObjectId(req.query.batchId)) filter.batchId = req.query.batchId;
  // Loans waiting for their payment (approved, not yet paid) or already paid.
  if (req.query.disbursed === 'no') filter.disbursedAt = { $exists: false };
  else if (req.query.disbursed === 'yes') filter.disbursedAt = { $exists: true };
  const kind = asString(req.query.kind);
  if (kind === 'personal') filter.kind = { $in: ['personal', null] };
  else if (REQUISITION_KINDS.includes(kind)) filter.kind = kind;
  // Pending Loans: the business / MSME loans have their own approval page (the admin decides them with all their documents)
  else if (asString(req.query.exclude) === 'business') filter.kind = { $ne: 'business' };
  const from = parseDateOnly(asString(req.query.from));
  const to = parseDateOnly(asString(req.query.to));
  if (from || to) {
    filter.loanDate = {};
    if (from) filter.loanDate.$gte = from;
    if (to) filter.loanDate.$lte = to;
  }
  const q = asString(req.query.q);
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ formId: rx }, { 'borrower.code': rx }, { 'borrower.name': rx }, { 'groupInfo.code': rx }, { 'groupInfo.name': rx }, { 'groupInfo.members.name': rx }, { 'groupInfo.members.code': rx }];
  }
  const [items, total] = await Promise.all([
    LoanRequisition.find(filter).populate(POPULATE).sort({ createdAt: -1 }).skip(skip).limit(limit),
    LoanRequisition.countDocuments(filter),
  ]);
  const codes = [...new Set(items.map((r) => r.employeeCode || r.groupInfo?.employeeCode).filter(Boolean))];
  const [users, emps] = await Promise.all([
    User.find({}).select('employeeCode name username').lean(),
    Employee.find({}).select('employeeCode name').lean(),
  ]);
  const nameMap = new Map();
  users.forEach((u) => {
    if (u.employeeCode && (u.name || u.username)) nameMap.set(String(u.employeeCode).trim().toUpperCase(), u.name || u.username);
    if (u._id && (u.name || u.username)) nameMap.set(String(u._id), u.name || u.username);
  });
  emps.forEach((e) => {
    if (e.employeeCode && e.name) nameMap.set(String(e.employeeCode).trim().toUpperCase(), e.name);
    if (e._id && e.name) nameMap.set(String(e._id), e.name);
  });

  res.json({
    items: items.map((r) => {
      const p = present(r, req.user);
      const code = String(r.employeeCode || r.groupInfo?.employeeCode || '').trim();
      p.employeeCode = code;
      p.employeeName = nameMap.get(code.toUpperCase()) || nameMap.get(String(r.createdBy?._id || r.createdBy || '')) || r.createdBy?.name || '';
      return p;
    }),
    page,
    limit,
    total,
    totalPages: Math.max(Math.ceil(total / limit), 1),
  });
}

/** Removes a requisition that has not been approved. */
export async function deleteRequisition(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found');
  const r = await LoanRequisition.findOne({ _id: req.params.id, isDeleted: false, ...branchFilter(req.user) });
  if (!r) throw new HttpError(404, 'Requisition not found');
  if (r.status === 'approved') {
    throw new HttpError(409, 'An approved requisition cannot be deleted.');
  }
  r.isDeleted = true;
  r.updatedBy = req.user._id;
  await r.save();
  // The sale is undone, so the units go back into stock (a rejected requisition has already returned them).
  const back = r.status !== 'pending' ? [] : [
    ...(r.product?.code ? [{ code: r.product.code, qty: r.product.quantity }] : []),
    ...(r.additionalProducts || []).map((a) => ({ code: a.product?.code, qty: a.product?.quantity })),
  ].filter((x) => x.code && x.qty > 0);
  await Promise.all(back.map((x) => StockProduct.updateOne({ code: x.code }, { $inc: { stockQty: x.qty } })));
  await audit(req, {
    action: 'loanRequisition.delete',
    entity: 'LoanRequisition',
    entityId: r._id,
    after: { formId: r.formId, status: r.status, for: r.borrower?.code || r.groupInfo?.code },
  });
  res.json({ message: 'Requisition deleted' });
}

/** Live check of a GST number while the form is filled in (optionally against the borrower's PAN). */
export async function gstCheck(req, res) {
  const gstin = asString(req.params.gstin).toUpperCase();
  let pan;
  if (mongoose.isValidObjectId(req.query.member)) {
    const m = await Member.findOne({ _id: req.query.member, isDeleted: false, ...branchFilter(req.user) }).select('pan');
    pan = m?.pan;
  }
  const c = checkGstin(gstin, { pan });
  if (!c.ok) return res.json({ ok: false, message: c.message });
  const v = await verifyGstin(gstin);
  res.json({
    ok: true,
    stateCode: c.stateCode,
    pan: c.pan,
    panMatched: Boolean(pan),
    registryChecked: v.status === 'verified',
    businessName: v.businessName || '',
    legalName: v.legalName || v.businessName || '',
    tradeName: v.tradeName || '',
    gstStatus: v.gstStatus || 'Active',
    registrationDate: v.registrationDate || '',
    constitutionOfBusiness: v.constitutionOfBusiness || '',
    taxpayerType: v.taxpayerType || '',
    natureOfBusiness: v.natureOfBusiness || [],
    address: v.address || '',
    details: v.data || null,
  });
}

export async function getRequisition(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found');
  const r = await LoanRequisition.findOne({ _id: req.params.id, isDeleted: false, ...branchFilter(req.user) })
    .select('+cancelPhoto +business.shopPhoto +business.shopPhotos +business.shopOwnerPhoto +business.voterCardPhoto +business.guarantorBusinessHomePhotos +business.guarantorStandingPhoto +business.guarantorStaffSelfie +business.bankStatement +business.itr +business.agreement +business.udyamCertificate +formFrontPhoto +formBackPhoto +memberForms.front +memberForms.back +visitVerification.photos +supervisorVerification.businessHomePhotos +supervisorVerification.customerPhoto +supervisorVerification.selfiePhoto +supervisorVerification.guarantorBusinessHomePhotos +supervisorVerification.guarantorPhoto +supervisorVerification.guarantorSelfiePhoto')
    .populate(POPULATE)
    .populate('createdBy', 'employeeCode name username');
  if (!r) throw new HttpError(404, 'Requisition not found');
  const out = present(r, req.user, { detail: true });
  if (r.member?._id || r.member) {
    const [civilRows, memberDoc] = await Promise.all([
      CivilCheck.find({ member: r.member?._id || r.member, isDeleted: false }).sort({ reportDate: -1, createdAt: -1 }).limit(10).lean(),
      Member.findById(r.member?._id || r.member)
        .select('code name husbandName dob age gender mobile aadhaar pan voterId address pincode district state +memberPhoto +signaturePhoto +aadhaarPhoto +aadhaarBackPhoto +panPhoto +voterPhoto +passbookPhoto guarantor.name guarantor.relation guarantor.mobile guarantor.aadhaar guarantor.pan guarantor.voterId +guarantor.photo +guarantor.signature +guarantor.aadhaarPhoto +guarantor.aadhaarBackPhoto +guarantor.panPhoto +guarantor.voterPhoto +guarantor.jointPhoto')
        .lean(),
    ]);
    out.civilHistory = civilRows.map((c) => ({
      id: c._id,
      score: c.score,
      bureau: c.bureau || '',
      reportNumber: c.reportNumber || '',
      remark: c.remark || '',
      reportDate: dateOnly(c.reportDate || c.createdAt),
    }));
    if (memberDoc) {
      out.memberDetail = {
        code: memberDoc.code || '',
        name: memberDoc.name || '',
        husbandName: memberDoc.husbandName || '',
        dob: dateOnly(memberDoc.dob),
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
      };
      out.guarantorDetail = {
        name: r.guarantor?.name || memberDoc.guarantor?.name || '',
        relation: r.guarantor?.relation || memberDoc.guarantor?.relation || '',
        mobile: r.guarantor?.mobile || memberDoc.guarantor?.mobile || '',
        aadhaar: r.guarantor?.aadhaar || memberDoc.guarantor?.aadhaar || '',
        pan: memberDoc.guarantor?.pan || '',
        voterId: memberDoc.guarantor?.voterId || '',
        photo: r.guarantor?.photo || memberDoc.guarantor?.photo || null,
        signature: memberDoc.guarantor?.signature || null,
        aadhaarPhoto: memberDoc.guarantor?.aadhaarPhoto || null,
        aadhaarBackPhoto: memberDoc.guarantor?.aadhaarBackPhoto || null,
        panPhoto: memberDoc.guarantor?.panPhoto || null,
        voterPhoto: memberDoc.guarantor?.voterPhoto || null,
        jointPhoto: r.guarantor?.jointPhoto || memberDoc.guarantor?.jointPhoto || null,
      };
    }
  }
  const code = String(r.employeeCode || r.groupInfo?.employeeCode || r.createdBy?.employeeCode || '').trim();
  const [u, emp] = await Promise.all([
    User.findOne({ $or: [{ employeeCode: code ? code.toUpperCase() : '__' }, { _id: r.createdBy?._id || r.createdBy }] }).select('name username').lean(),
    Employee.findOne({ employeeCode: code ? code.toUpperCase() : '__' }).select('name').lean(),
  ]);
  out.employeeCode = code;
  out.employeeName = emp?.name || u?.name || u?.username || '';
  // the date an approval is given now (the working day of the branch): shown in the approval dialog
  const working = await branchWorkingDate(r.branch?._id || r.branch).catch(() => null);
  const today0 = startOfToday();
  out.approvalWorkDate = (working && working <= today0 ? working : today0).toISOString().slice(0, 10);
  res.json({ requisition: out });
}

/** Approver: approve or request reupload for the application form photos on a loan requisition. */
export async function reviewFormPhotos(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found');
  const action = asString(req.body?.action);
  const reason = asString(req.body?.reason).slice(0, 300);
  if (!['approve', 'reupload'].includes(action)) throw invalid({ action: 'Select approve or reupload' });
  if (action === 'reupload' && !reason) throw invalid({ reason: 'Enter a reason for requesting form reupload' });

  const r = await LoanRequisition.findOne({ _id: req.params.id, isDeleted: false, ...branchFilter(req.user) });
  if (!r) throw new HttpError(404, 'Requisition not found');

  r.formPhotoReview = {
    status: action === 'approve' ? 'approved' : 'reupload_requested',
    reason: action === 'reupload' ? reason : '',
    reviewedAt: new Date(),
    reviewedBy: req.user._id,
    reviewedByCode: req.user.employeeCode || '',
  };
  r.updatedBy = req.user._id;
  await r.save();
  await audit(req, { action: 'loanRequisition.formPhotoReview', entity: 'LoanRequisition', entityId: r._id, after: { formId: r.formId, status: r.formPhotoReview.status, reason } });
  res.json({ formPhotoReview: r.formPhotoReview });
}

/** Reupload front/back application form photos when requested or before approval. */
export async function reuploadFormPhotos(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found');
  const r = await LoanRequisition.findOne({ _id: req.params.id, isDeleted: false, ...branchFilter(req.user) })
    .select('+formFrontPhoto +formBackPhoto +memberForms.front +memberForms.back');
  if (!r) throw new HttpError(404, 'Requisition not found');

  const b = req.body || {};
  const formErrors = {};
  if (r.kind === 'group') {
    const incoming = Array.isArray(b.memberForms) ? b.memberForms : [];
    if (!incoming.length) throw invalid({ memberForms: 'Upload at least one member form photo' });
    for (const item of incoming) {
      const target = (r.memberForms || []).find((mf) => String(mf.member) === String(item.member) || mf.memberCode === item.memberCode);
      if (!target) continue;
      if (item.front) target.front = checkFormPhoto(item.front, `memberForms.${target.member}.front`, `Form front photo of ${target.memberCode}`, formErrors);
      if (item.back) target.back = checkFormPhoto(item.back, `memberForms.${target.member}.back`, `Form back photo of ${target.memberCode}`, formErrors);
    }
  } else {
    if (!b.formFrontPhoto && !b.formBackPhoto) throw invalid({ formFrontPhoto: 'Upload form front or back photo' });
    if (b.formFrontPhoto) r.formFrontPhoto = checkFormPhoto(b.formFrontPhoto, 'formFrontPhoto', 'Form front photo', formErrors);
    if (b.formBackPhoto) r.formBackPhoto = checkFormPhoto(b.formBackPhoto, 'formBackPhoto', 'Form back photo', formErrors);
  }
  if (Object.keys(formErrors).length) throw invalid(formErrors);

  r.formPhotoReview = { status: 'pending', reason: '', reviewedAt: null, reviewedBy: null, reviewedByCode: '' };
  r.updatedBy = req.user._id;
  await r.save();
  await audit(req, { action: 'loanRequisition.formPhotoReupload', entity: 'LoanRequisition', entityId: r._id, after: { formId: r.formId } });
  res.json({ ok: true, formPhotoReview: r.formPhotoReview });
}

/** OTP to the mobile registered on the borrower (the Aadhaar / consent check of a business loan). */
export async function borrowerOtp(req, res) {
  if (!mongoose.isValidObjectId(String(req.body?.member || ''))) throw invalid({ member: 'Select the borrower' });
  const m = await Member.findOne({ _id: req.body.member, isDeleted: false, ...branchFilter(req.user) }).select('mobile name');
  if (!m) throw new HttpError(404, 'Borrower not found');
  const { challenge, otp } = await issueOtp({ user: req.user, purpose: 'member_mobile', subject: m.mobile, sentTo: m.mobile });
  const sms = await sendSms({ to: m.mobile, text: `Udgam Microfinance: OTP ${otp} to confirm your Aadhaar for a loan. Valid for 5 minutes. Do not share this OTP.` });
  res.json({
    challengeId: challenge._id,
    sentTo: maskMobile(m.mobile),
    expiresAt: challenge.expiresAt,
    ...(sms.dev && process.env.NODE_ENV !== 'production' ? { devOtp: otp } : {}),
  });
}

/**
 * Product top-up on a running group loan: a member who already has a loan in the group may take goods worth up to
 * 25% of that loan (in all). Each member's form (front and back) is uploaded with it.
 */
export async function addGroupTopUp(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found');
  const r = await LoanRequisition.findOne({ _id: req.params.id, isDeleted: false, kind: 'group', ...branchFilter(req.user) });
  if (!r) throw new HttpError(404, 'Group loan not found');
  if (!RUNNING.includes(r.status) || !(await unfinishedRows([r])).length) throw new HttpError(409, 'This loan is not running');
  const b = req.body || {};
  const items = Array.isArray(b.additional) ? b.additional : [];
  if (!items.length) throw invalid({ additional: 'Choose a product for at least one member' });

  const g = await Group.findOne({ _id: r.group, isDeleted: false }).populate('members.member', 'code name isBlocked');
  const loanMembers = (g?.members || []).filter((x) => x.member && r.members.some((id) => String(id) === String(x.member._id))).map((x) => x.member);
  const blocked = loanMembers.filter((x) => items.some((a) => String(a?.member) === String(x._id)) && x.isBlocked);
  if (blocked.length) throw new HttpError(409, `Blocked members cannot get a product: ${blocked.map((x) => x.code).join(', ')}`);

  const maxPaise = Math.floor((r.amountPaise * ADDITIONAL_PRODUCT_PERCENT) / 100);
  const usedBy = (mid) => (r.additionalProducts || []).filter((a) => String(a.member) === String(mid)).reduce((s, a) => s + a.valuePaise, 0);
  const scheme = await LoanScheme.findById(r.scheme);
  const today = startOfToday();
  const added = await buildAdditional({
    items,
    members: loanMembers,
    capFor: (mid) => Math.max(maxPaise - usedBy(mid), 0),
    scheme,
    input: { rate: r.annualRateBp / 100, mode: r.mode, term: r.term },
    loanDate: today,
    branchId: r.branch,
  });

  const formErrors = {};
  const forms = readMemberForms(b.memberForms, added.map((a) => ({ _id: a.member, code: a.memberCode })), formErrors);
  if (Object.keys(formErrors).length) throw invalid(formErrors);

  const reserved = await reserveStock(added.map((a) => ({ id: a.productId, qty: a.product.quantity, name: a.product.name })));
  r.additionalProducts.push(...added);
  r.memberForms.push(...forms.map((f) => ({ ...f, topUp: true, addedAt: new Date() })));
  r.updatedBy = req.user._id;
  try {
    await r.save();
  } catch (err) {
    await releaseStock(reserved);
    throw err;
  }
  await audit(req, {
    action: 'loanRequisition.topUp',
    entity: 'LoanRequisition',
    entityId: r._id,
    after: { formId: r.formId, members: added.map((a) => a.memberCode), value: added.reduce((s, a) => s + a.valuePaise, 0) / 100 },
  });
  await r.populate(POPULATE);
  res.status(201).json({ requisition: present(r, req.user, { detail: true }) });
}

// ---- loan approval (branch manager / admin) --------------------------------------------------------------------
async function loadForDecision(req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found');
  const r = await LoanRequisition.findOne({ _id: req.params.id, isDeleted: false, ...branchFilter(req.user) });
  if (!r) throw new HttpError(404, 'Requisition not found');
  if (r.status !== 'pending') throw new HttpError(409, `This requisition is already ${r.status}`);
  // a business / MSME loan is a bigger loan: only the admin approves or rejects it
  if (r.kind === 'business' && !isAdmin(req.user)) throw new HttpError(403, 'A business / MSME loan is approved or rejected by the admin only.');
  return r;
}

/**
 * Approves a pending requisition. The loan amount can be edited first (not for a product loan, whose amount is the
 * value of the goods): the EMI, charges and cash are worked out again with the scheme's rules.
 */
/**
 * The date an approval is dated. It follows the day the branch is working on (a branch whose day is the 18th approves on the 18th, even
 * if the admin does it on the 19th); the admin may choose another date (a back date, never a future one, never before the loan date).
 */
/**
 * The date of a requisition (the loan date): the day the branch is working on (it was always today's date, so a branch on the 18th got the 19th and was
 * refused, and a back date was never kept). The admin may choose a back date (never a future one).
 */
async function requisitionDateOf(req, branchId, input) {
  const today = startOfToday();
  const asked = asString(input);
  if (asked && isAdmin(req.user)) {
    const d = parseDateOnly(asked);
    if (!d) throw invalid({ loanDate: 'Enter a valid date' });
    if (d > today) throw invalid({ loanDate: 'The loan date cannot be in the future' });
    return d;
  }
  const working = await branchWorkingDate(branchId).catch(() => null);
  return working && working <= today ? working : today;
}

/**
 * Whether a staff member is a supervisor (a supervisor cannot be the field officer of a loan): the designation says so. (This was asked of the HR record with
 * a field that the record does not have; the database treats such a filter as "any record", so every employee was refused as a supervisor.)
 */
async function isSupervisorStaff(employeeCode) {
  const e = await Employee.findOne({ employeeCode, isDeleted: false }).populate('designation', 'name').select('designation').lean();
  const name = e?.designation?.name || (typeof e?.designation === 'string' ? e.designation : '');
  return /supervisor/i.test(name || '');
}

async function approvalDateOf(req, r, b) {
  const today = startOfToday();
  // only the admin chooses the date; for the others it is the working day of the branch (a date they send is not used)
  const asked = isAdmin(req.user) ? asString(b.approvalDate) : '';
  if (asked) {
    const d = parseDateOnly(asked);
    if (!d) throw invalid({ approvalDate: 'Enter a valid date' });
    if (d > today) throw invalid({ approvalDate: 'The approval date cannot be in the future' });
    return d;
  }
  const working = await branchWorkingDate(r.branch?._id || r.branch).catch(() => null);
  return working && working <= today ? working : today;
}

async function applyApproval(req, r, b) {
  const kind = r.kind || 'personal';
  const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
  // What the branch manager may change before approving: the scheme and, with it, amount, mode, installments and rate.
  const schemeId = has(b.schemeId) ? String(b.schemeId) : String(r.scheme);
  const mode = has(b.mode) ? String(b.mode) : r.mode;
  if (kind === 'group') {
    const modeError = groupModeError(r.groupInfo?.meetingType, mode);
    if (modeError) throw invalid({ mode: modeError });
  }
  const term = has(b.term) ? Number(b.term) : r.term;
  const rateStr = has(b.rate) ? String(b.rate) : String(r.annualRateBp / 100);
  const target = has(b.amount) ? Math.round(Number(b.amount) * 100) : r.amountPaise;
  if (!Number.isFinite(target) || target < 100) throw invalid({ amount: 'Enter a valid loan amount' });
  if (!Number.isInteger(term) || term < 1) throw invalid({ term: 'Enter the number of installments' });
  const schemeChanged = schemeId !== String(r.scheme);
  // (a requisition that came without its charges, the staff app made them so, is worked out as well: otherwise the loan is paid with no processing fee, insurance or security)
  const noCharges = r.cashPaise === undefined || r.cashPaise === null;
  const changed = noCharges || target !== r.amountPaise || schemeChanged || mode !== r.mode || term !== r.term || Math.round(Number(rateStr) * 100) !== r.annualRateBp;

  if (changed) {
    if (kind === 'product' && target !== r.amountPaise) throw invalid({ amount: 'The amount of a product loan is the value of the goods and cannot be edited' });
    const ev = await evaluateLoan({ schemeId, amount: String(target / 100), rate: rateStr, mode, term, startDate: dateOnly(r.loanDate) });
    const scheme = await LoanScheme.findById(ev.input.scheme.id);
    if (!SCHEME_TYPES[kind].includes(scheme.loanType)) throw invalid({ schemeId: `Select a ${KIND_LABEL[kind].toLowerCase()} scheme` });
    if (kind === 'business' && r.business?.loanType && scheme.loanType !== r.business.loanType) {
      throw invalid({ schemeId: `This is a ${r.business.loanType.toUpperCase()} loan; choose a ${r.business.loanType.toUpperCase()} scheme` });
    }
    if (schemeChanged) {
      // The borrower(s) must not already have an unfinished loan in the new scheme.
      const clash = (await unfinishedRows(await LoanRequisition.find({
        isDeleted: false, scheme: scheme._id, status: { $in: RUNNING }, _id: { $ne: r._id }, $or: [{ member: { $in: [r.member, ...(r.members || [])].filter(Boolean) } }, { members: { $in: [r.member, ...(r.members || [])].filter(Boolean) } }],
      }).select('formId member members status disbursedAt')))[0];
      if (clash) throw new HttpError(409, `The borrower already has a loan under ${scheme.name} (requisition ${clash.formId}) which is not finished yet`, { schemeId: 'A loan under this scheme is not finished yet' });
      if (r.member && r.borrower?.dob) {
        const age = ageOn(new Date(r.borrower.dob), new Date(r.loanDate));
        if (age < scheme.ageMin || age > scheme.ageMax) throw invalid({ schemeId: `${scheme.name} is for ages ${scheme.ageMin} to ${scheme.ageMax}; the borrower is ${age}` });
      }
    }
    const cash = cashAfterCharges(target, ev.charges);
    if (cash <= 0) throw invalid({ amount: 'The security, processing fee and insurance fee are more than the loan amount' });
    // A product taken on top of a group loan stays within 25% of the (new) loan.
    if (kind === 'group') {
      const cap = Math.floor((target * ADDITIONAL_PRODUCT_PERCENT) / 100);
      const over = (r.additionalProducts || []).filter((x) => (r.additionalProducts || []).filter((y) => String(y.member) === String(x.member)).reduce((sum, y) => sum + y.valuePaise, 0) > cap);
      if (over.length) throw invalid({ amount: `With this amount a member's product (${over[0].memberCode}) is more than ${ADDITIONAL_PRODUCT_PERCENT}% of the loan (₹${cap / 100}). Use a higher amount.` });
    }
    if (target !== r.amountPaise && !r.requestedAmountPaise) r.requestedAmountPaise = r.amountPaise;
    if (schemeChanged && !r.requestedSchemeName) r.requestedSchemeName = r.schemeName;
    r.scheme = scheme._id;
    r.schemeCode = scheme.code;
    r.schemeName = scheme.name;
    r.amountPaise = target;
    r.mode = ev.input.mode;
    r.term = ev.input.term;
    r.annualRateBp = Math.round(ev.input.rate * 100);
    r.calculationType = ev.input.calculationType;
    r.emiType = ev.input.emiType;
    r.installmentPaise = Math.round(ev.summary.installmentAmount * 100);
    r.totalInterestPaise = Math.round(ev.summary.totalInterest * 100);
    r.totalPayablePaise = Math.round(ev.summary.totalPayable * 100);
    r.processingFeePaise = ev.charges ? Math.round(ev.charges.processingFee * 100) : 0;
    r.fileChargePaise = ev.charges ? Math.round((ev.charges.fileCharge || 0) * 100) : 0;
    r.insuranceFeePaise = ev.charges ? Math.round(ev.charges.cost * 100) : 0;
    r.securityAmountPaise = ev.charges ? Math.round(ev.charges.securityAmount * 100) : 0;
    r.securityType = ev.charges?.securityType || 'none';
    r.cashPaise = cash;
    if (kind === 'group') r.totalAmountPaise = target * (r.memberCount || r.members.length);
    // The EMI of a product on top of a group loan follows the scheme, mode, installments and rate of the loan.
    for (const x of r.additionalProducts || []) {
      if (x.scheme) {
        // eslint-disable-next-line no-await-in-loop
        const e = await productLoanEmi({ schemeId: x.scheme, valuePaise: x.valuePaise, mode: ev.input.mode, term: ev.input.term, rate: (x.annualRateBp || 0) / 100, loanDate: r.loanDate, code: x.memberCode });
        x.annualRateBp = e.rateBp;
        x.installmentPaise = e.installmentPaise;
        x.totalInterestPaise = e.totalInterestPaise;
        x.totalPayablePaise = e.totalPayablePaise;
      } else {
        const e = additionalEmi(scheme, ev.input, x.valuePaise, new Date(r.loanDate));
        x.installmentPaise = e.installmentAmount;
        x.totalInterestPaise = e.totalInterest;
        x.totalPayablePaise = e.totalPayable;
      }
    }
  }
  r.status = 'approved';
  r.decidedAt = new Date();
  r.approvalDate = await approvalDateOf(req, r, b);
  r.decidedBy = req.user._id;
  r.decidedByCode = req.user.employeeCode || '';
  r.updatedBy = req.user._id;
  await r.save();
  await r.populate(POPULATE);
  await audit(req, {
    action: 'loanRequisition.approve',
    entity: 'LoanRequisition',
    entityId: r._id,
    after: { formId: r.formId, amount: r.amountPaise / 100, scheme: r.schemeCode, ...(r.requestedAmountPaise ? { requestedAmount: r.requestedAmountPaise / 100 } : {}), ...(r.requestedSchemeName ? { requestedScheme: r.requestedSchemeName } : {}) },
  });
  notifyApprovers({
    branch: r.branch?._id || r.branch,
    title: 'Loan approved',
    message: `Loan requisition ${r.formId} for ${r.member?.name || r.group?.name || 'Borrower'} (₹${r.amountPaise / 100}) has been approved. Waiting for disbursement.`,
    extraUsers: [r.createdBy].filter(Boolean),
  });
  const borrowerMobile = r.member?.mobile || r.borrower?.mobile;
  if (borrowerMobile) {
    sendSms({
      to: borrowerMobile,
      type: 'loan_approval',
      amount: Math.round(r.amountPaise / 100),
      loanId: r.formId,
    }).catch((err) => console.warn('[LoanApproval SMS] failed:', err.message));
  }
  return r;
}

export async function approveRequisition(req, res) {
  const r = await loadForDecision(req);
  await applyApproval(req, r, req.body || {});
  res.json({ requisition: present(r, req.user, { detail: true }) });
}

async function applyRejection(req, r, reason) {
  r.status = 'rejected';
  r.rejectReason = reason;
  r.decidedAt = new Date();
  r.decidedBy = req.user._id;
  r.decidedByCode = req.user.employeeCode || '';
  r.updatedBy = req.user._id;
  await r.save();
  const back = [
    ...(r.product?.code ? [{ code: r.product.code, qty: r.product.quantity }] : []),
    ...(r.additionalProducts || []).map((a) => ({ code: a.product?.code, qty: a.product?.quantity })),
  ].filter((x) => x.code && x.qty > 0);
  await Promise.all(back.map((x) => StockProduct.updateOne({ code: x.code }, { $inc: { stockQty: x.qty } })));
  await r.populate(POPULATE);
  await audit(req, { action: 'loanRequisition.reject', entity: 'LoanRequisition', entityId: r._id, after: { formId: r.formId, reason } });
  notifyApprovers({
    branch: r.branch?._id || r.branch,
    title: 'Loan rejected',
    message: `Loan requisition ${r.formId} for ${r.member?.name || r.group?.name || 'Borrower'} was rejected: ${reason}`,
    extraUsers: [r.createdBy].filter(Boolean),
  });
  return r;
}
const readReason = (req) => {
  const reason = asString(req.body?.reason);
  if (reason.length < 3 || reason.length > 200) throw invalid({ reason: 'Enter the reason for rejection (3–200 characters)' });
  return reason;
};

/** Rejects a pending requisition (a reason is required). Goods of a product loan go back into stock. */
export async function rejectRequisition(req, res) {
  const r = await loadForDecision(req);
  await applyRejection(req, r, readReason(req));
  res.json({ requisition: present(r, req.user, { detail: true }) });
}

/**
 * Takes back an approval made by mistake ("Don't approve"): the loan goes back to pending so it can be reviewed again, changed,
 * approved or rejected. Only while the loan is not paid yet; a paid loan can no longer be taken back. Each member loan of a
 * group requisition is handled on its own.
 */
export async function unapproveRequisition(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found');
  const r = await LoanRequisition.findOne({ _id: req.params.id, isDeleted: false, ...branchFilter(req.user) });
  if (!r) throw new HttpError(404, 'Requisition not found');
  if (r.kind === 'business' && !isAdmin(req.user)) throw new HttpError(403, 'A business / MSME loan is decided by the admin only.');
  if (r.status !== 'approved') throw new HttpError(409, `Only an approved loan can be taken back (this one is ${r.status})`);
  if (r.disbursedAt || (await LoanPayment.exists({ requisition: r._id, status: 'paid' }))) throw new HttpError(409, 'This loan is already paid and its approval cannot be taken back');
  const reason = asString(req.body?.reason);
  if (reason.length < 3 || reason.length > 200) throw invalid({ reason: 'Enter why the approval is taken back (3–200 characters)' });
  r.status = 'pending';
  r.decidedAt = undefined;
  r.approvalDate = undefined;
  r.decidedBy = undefined;
  r.decidedByCode = '';
  r.updatedBy = req.user._id;
  await r.save();
  await r.populate(POPULATE);
  await audit(req, { action: 'loanRequisition.unapprove', entity: 'LoanRequisition', entityId: r._id, after: { formId: r.formId, reason } });
  res.json({ requisition: present(r, req.user, { detail: true }) });
}

// A group requisition is one submission with a loan for each member (a batch). The approver can decide the whole batch at once.
async function pendingOfBatch(req) {
  if (!mongoose.isValidObjectId(req.params.batchId)) throw new HttpError(404, 'Batch not found');
  const docs = await LoanRequisition.find({ batchId: req.params.batchId, isDeleted: false, status: 'pending', ...branchFilter(req.user) }).sort({ formId: 1 });
  if (!docs.length) throw new HttpError(404, 'No pending loan in this batch');
  return docs;
}
export async function approveBatch(req, res) {
  const docs = await pendingOfBatch(req);
  const results = [];
  for (const d of docs) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await applyApproval(req, d, { approvalDate: req.body?.approvalDate });
      results.push({ formId: d.formId, ok: true });
    } catch (err) {
      results.push({ formId: d.formId, ok: false, message: err.message });
    }
  }
  res.json({ results, approved: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length });
}
export async function rejectBatch(req, res) {
  const reason = readReason(req);
  const docs = await pendingOfBatch(req);
  for (const d of docs) {
    // eslint-disable-next-line no-await-in-loop
    await applyRejection(req, d, reason);
  }
  res.json({ rejected: docs.length });
}

/**
 * Group loan requisition: one submission, but every member has her own loan: scheme, amount (mode, installments, rate)
 * and application form photos. Each member's loan is its own requisition record (form ID LRQ000123-1, -2 ...) in one batch.
 * Made for today only (no back date).
 */
export async function createGroupRequisition(req, res) {
  const b = req.body || {};
  const branchId = String(b.branch || '');
  if (!mongoose.isValidObjectId(branchId)) throw invalid({ branch: 'Select a branch' });
  if (!isAdmin(req.user) && !(req.user.branches || []).some((x) => String(x) === branchId)) throw new HttpError(403, 'You can only use branches assigned to you');

  // Loan date: the working day of the branch (the admin may choose a back date); Sundays and holidays are blocked
  const today = startOfToday();
  const loanDate = await requisitionDateOf(req, branchId, b.loanDate);
  await assertNotSundayOrHoliday(loanDate, branchId);
  await assertDayOpen(branchId, loanDate, req.user);

  if (!mongoose.isValidObjectId(String(b.group || ''))) throw invalid({ group: 'Select the group' });
  const g = await Group.findOne({ _id: b.group, isDeleted: false, branch: branchId }).populate('members.member', MEMBER_PICK);
  if (!g) throw invalid({ group: 'Group not found in this branch' });
  if (!g.isActive) throw new HttpError(409, 'This group is inactive', { group: 'This group is inactive' });
  const groupMembers = g.members.filter((x) => x.member).map((x) => x.member);
  if (!groupMembers.length) throw new HttpError(409, 'The group has no members', { group: 'The group has no members' });

  // One entry per member. (Older clients send ticked members with one scheme and amount for all; that is turned into entries.)
  let entries = Array.isArray(b.entries) ? b.entries : null;
  if (!entries) {
    const ids = [...new Set((Array.isArray(b.memberIds) ? b.memberIds : []).map(String))];
    entries = ids.map((id) => {
      const f = (Array.isArray(b.memberForms) ? b.memberForms : []).find((x) => String(x?.member) === id) || {};
      const a = (Array.isArray(b.additional) ? b.additional : []).find((x) => String(x?.member) === id);
      return { member: id, schemeId: b.schemeId, amount: b.amount, mode: b.mode, term: b.term, rate: b.rate, front: f.front, back: f.back, additional: a ? { stockProduct: a.stockProduct, quantity: a.quantity, schemeId: a.schemeId } : undefined };
    });
  }
  if (!entries.length) throw invalid({ entries: 'Select the members who get a loan' });
  if (entries.length > 100) throw invalid({ entries: 'A requisition can have up to 100 members' });

  const memberIds = entries.map((e) => String(e?.member || ''));
  const busy = await runningSchemes(memberIds.filter((id) => mongoose.isValidObjectId(id)));
  const inGroup = await unfinishedRows(await LoanRequisition.find({ isDeleted: false, kind: 'group', group: g._id, status: { $in: RUNNING }, members: { $in: memberIds.filter((id) => mongoose.isValidObjectId(id)) } }).select('formId members status disbursedAt'));
  const errors = {};
  const prepared = [];
  const seen = new Set();
  for (const e of entries) {
    const mid = String(e?.member || '');
    const key = (f) => `entries.${mid}.${f}`;
    const m = groupMembers.find((x) => String(x._id) === mid);
    if (!m) throw invalid({ entries: 'A selected member is not in this group' });
    if (seen.has(mid)) throw invalid({ entries: `${m.code} is selected twice` });
    seen.add(mid);
    if (m.isBlocked) { errors[key('member')] = `${m.code} is blocked`; continue; }
    const reasons = notReady(m);
    if (reasons.length) { errors[key('member')] = `${m.code} is not ready for a loan: ${reasons.join('; ')}`; continue; }
    if (inGroup.some((l) => l.members.some((id) => String(id) === mid))) { errors[key('member')] = `${m.code} already has a running loan in this group. A member can take only one loan in a group; use the product loan (up to ${ADDITIONAL_PRODUCT_PERCENT}%) for more.`; continue; }

    // Application form photos are optional
    const front = typeof e.front === 'string' ? e.front : '';
    const back = typeof e.back === 'string' ? e.back : '';

    // the loan: scheme, amount, mode, installments, rate
    if (!mongoose.isValidObjectId(String(e.schemeId || ''))) { errors[key('schemeId')] = `Select the loan scheme of ${m.code}`; continue; }
    let ev;
    try {
      // eslint-disable-next-line no-await-in-loop
      ev = await evaluateLoan(calcInput({ schemeId: e.schemeId, amount: e.amount, rate: e.rate, mode: e.mode, term: e.term }, loanDate));
    } catch (err) {
      if (err.errors) { Object.entries(err.errors).forEach(([k, v]) => { errors[key(k)] = v; }); continue; }
      throw err;
    }
    // eslint-disable-next-line no-await-in-loop
    const scheme = await LoanScheme.findById(ev.input.scheme.id);
    if (!SCHEME_TYPES.group.includes(scheme.loanType)) { errors[key('schemeId')] = 'Select a group loan scheme'; continue; }
    if (busy.get(mid)?.has(String(scheme._id))) { errors[key('schemeId')] = `${m.code} already has an unfinished loan under ${scheme.name}`; continue; }
    const effectiveMeetingType = resolveMeetingType(g);
    const modeError = groupModeError(effectiveMeetingType, ev.input.mode);
    if (modeError) { errors[key('mode')] = modeError; continue; }
    // eslint-disable-next-line no-await-in-loop
    const gate = await civilGate({ scheme, member: m, enteredScore: e.civilScore });
    if (gate.error) { errors[key('civilScore')] = gate.error; continue; }
    const amountPaise = Math.round(ev.input.amount * 100);
    const cashPaise = cashAfterCharges(amountPaise, ev.charges);
    if (cashPaise <= 0) { errors[key('amount')] = 'The security, processing fee and insurance fee are more than the loan amount'; continue; }
    // an optional product on top of the loan, up to 25% of this member's loan
    let additional = [];
    if (e.additional?.stockProduct) {
      try {
        // eslint-disable-next-line no-await-in-loop
        additional = await buildAdditional({ items: [{ member: mid, stockProduct: e.additional.stockProduct, quantity: e.additional.quantity, schemeId: e.additional.schemeId }], members: [m], capFor: () => Math.floor((amountPaise * ADDITIONAL_PRODUCT_PERCENT) / 100), scheme, input: ev.input, loanDate, branchId });
      } catch (err) {
        if (err.errors) { errors[key('additional')] = Object.values(err.errors)[0]; continue; }
        throw err;
      }
    }
    prepared.push({ m, ev, scheme, amountPaise, cashPaise, additional, front, back, gate });
  }
  if (Object.keys(errors).length) throw new HttpError(422, 'Please correct the highlighted fields', errors);

  // Employee: chosen on the form, otherwise the signed-in employee (supervisors cannot be field officer).
  let employeeCode = asString(b.employeeCode).toUpperCase();
  if (employeeCode) {
    const isSup = await isSupervisorStaff(employeeCode);
    const u = await User.findOne({ employeeCode: { $eq: employeeCode, $nin: await blockedCodes() }, $or: [{ isActive: true }, { legacyImport: true }] }).select('role branches');
    if (isSup || u?.role === 'supervisor') throw invalid({ employeeCode: 'Supervisor cannot be assigned as field officer for loan' });
    const emp = u || (await Employee.findOne({ employeeCode, isDeleted: false, isBlocked: { $ne: true }, status: 'active', branch: branchId }));
    const ok = emp && (['super_admin', 'admin'].includes(emp.role) || (emp.branches || [emp.branch]).some((x) => String(x?._id || x) === branchId));
    if (!ok) throw invalid({ employeeCode: 'Select a valid employee of this branch' });
  } else if (req.user.role !== 'supervisor') {
    employeeCode = req.user.employeeCode;
    if (!employeeCode) {
      employeeCode = await generateCode('employee');
      await User.updateOne({ _id: req.user._id, employeeCode: { $exists: false } }, { $set: { employeeCode } });
    }
  } else {
    throw invalid({ employeeCode: 'Select the field employee for this requisition' });
  }
  // the civil scores typed on the form go into the members' civil checks
  for (const p of prepared) await recordCivil({ gate: p.gate, member: p.m, branchId, req }); // eslint-disable-line no-await-in-loop

  // The products sold with the loans leave the stock now; if anything fails nothing is kept.
  const reserved = await reserveStock(prepared.flatMap((p) => p.additional.map((a) => ({ id: a.productId, qty: a.product.quantity, name: a.product.name }))));
  const base = await generateCode('loanRequisition');
  const batchId = new mongoose.Types.ObjectId();
  const created = [];
  try {
    for (let i = 0; i < prepared.length; i += 1) {
      const p = prepared[i];
      const { ev } = p;
      // eslint-disable-next-line no-await-in-loop
      const doc = await LoanRequisition.create({
        kind: 'group', formId: `${base}-${i + 1}`, batchId, batchFormId: base, batchCount: prepared.length, branch: branchId, loanDate,
        group: g._id,
        groupInfo: { code: g.code, name: g.name, leaderName: g.leaderName, employeeCode: g.employeeCode, meetingType: resolveMeetingType(g), members: [{ code: p.m.code, name: p.m.name }] },
        members: [p.m._id], memberCount: 1, totalAmountPaise: p.amountPaise,
        ...(p.additional.length ? { additionalProducts: p.additional } : {}),
        memberForms: [{ member: p.m._id, memberCode: p.m.code, front: p.front, back: p.back }],
        scheme: p.scheme._id, schemeCode: p.scheme.code, schemeName: p.scheme.name, amountPaise: p.amountPaise, mode: ev.input.mode, term: ev.input.term,
        annualRateBp: Math.round(ev.input.rate * 100), calculationType: ev.input.calculationType, emiType: ev.input.emiType,
        installmentPaise: Math.round(ev.summary.installmentAmount * 100), totalInterestPaise: Math.round(ev.summary.totalInterest * 100), totalPayablePaise: Math.round(ev.summary.totalPayable * 100),
        processingFeePaise: ev.charges ? Math.round(ev.charges.processingFee * 100) : 0, fileChargePaise: ev.charges ? Math.round((ev.charges.fileCharge || 0) * 100) : 0, insuranceFeePaise: ev.charges ? Math.round(ev.charges.cost * 100) : 0,
        securityAmountPaise: ev.charges ? Math.round(ev.charges.securityAmount * 100) : 0, cashPaise: p.cashPaise, securityType: ev.charges?.securityType || 'none',
        employeeCode, createdBy: req.user._id, updatedBy: req.user._id,
      });
      created.push(doc);
    }
  } catch (err) {
    await LoanRequisition.deleteMany({ _id: { $in: created.map((d) => d._id) } });
    await releaseStock(reserved);
    throw err;
  }
  for (const d of created) {
    // eslint-disable-next-line no-await-in-loop
    await d.populate(POPULATE);
  }
  await audit(req, {
    action: 'loanRequisition.create', entity: 'LoanRequisition', entityId: created[0]._id,
    after: { formId: base, kind: 'group', for: g.code, members: created.length, total: created.reduce((t, d) => t + d.amountPaise, 0) / 100 },
  });
  notifyApprovers({ branch: branchId, exceptUser: req.user._id, title: 'New group loan requisition', message: `Group loan requisition ${base} for ${g.code} ${g.name}: ${created.length} member${created.length === 1 ? '' : 's'}, ₹${created.reduce((t, d) => t + d.amountPaise, 0) / 100}. It waits for approval.` });
  res.status(201).json({ requisitions: created.map((d) => present(d, req.user, { detail: true })), requisition: present(created[0], req.user, { detail: true }), batch: { formId: base, count: created.length } });
}

// ---- Product Direct Sell (Web Portal — immediate sell & Cashbook Receive entry) --------------------------------

const presentDirectSale = (o, user) => {
  const fullMob = FULL_MOBILE_ROLES.includes(user?.role);
  const rawMob = String(o.customerMobile || '');
  const mobile = fullMob || !rawMob ? rawMob : maskMobile(rawMob);
  const amtPaise = o.totalAmountPaise ?? Math.round((o.totalAmount || 0) * 100);
  return {
    id: o._id,
    receiptNo: o.receiptNo,
    saleDate: dateOnly(o.approvedAt || o.createdAt),
    sellType: o.sellType || 'company_member',
    branch: o.branch?._id ? { id: o.branch._id, code: o.branch.code, name: o.branch.name } : null,
    memberId: o.member || null,
    memberCode: o.memberCode || 'DIRECT',
    memberName: o.memberName || '',
    husbandName: o.husbandName || '',
    customerMobile: mobile,
    customerAddress: o.customerAddress || '',
    productId: o.productId || null,
    productCode: o.productCode,
    productName: o.productName || o.productCode,
    quantity: o.quantity || 1,
    unitPrice: o.unitPrice || 0,
    totalAmount: amtPaise / 100,
    payMode: o.payMode || 'cash',
    bankAccount: o.bankAccount?._id ? { id: o.bankAccount._id, label: accountLabel(o.bankAccount) } : null,
    utrNumber: o.utrNumber || '',
    employeeCode: o.employeeCode || '',
    employeeName: o.employeeName || '',
    status: o.status || 'approved',
    createdAt: o.createdAt,
  };
};

export async function listDirectProductSales(req, res) {
  const filter = {
    isDeleted: { $ne: true },
    status: 'approved',
    $or: [{ source: 'web' }, { receiptNo: /^PDS/ }],
    ...branchFilter(req.user),
  };
  if (mongoose.isValidObjectId(asString(req.query.branch))) {
    await assertBranchAccess(req.user, req.query.branch);
    filter.branch = new mongoose.Types.ObjectId(asString(req.query.branch));
  }
  if (['company_member', 'direct_customer'].includes(asString(req.query.sellType))) {
    filter.sellType = asString(req.query.sellType);
  }
  const from = parseDateOnly(asString(req.query.from));
  const to = parseDateOnly(asString(req.query.to));
  if (from || to) {
    filter.approvedAt = {};
    if (from) filter.approvedAt.$gte = from;
    if (to) filter.approvedAt.$lt = new Date(to.getTime() + 24 * 3600 * 1000);
  }
  const q = asString(req.query.q).trim().toLowerCase();
  const rows = await ProductSaleOrder.find(filter)
    .populate('branch', 'code name')
    .populate('bankAccount', 'bankName accountHolderName accountNumber')
    .sort({ approvedAt: -1, createdAt: -1 })
    .limit(500)
    .lean();

  const items = rows
    .map((r) => presentDirectSale(r, req.user))
    .filter((r) => !q || [r.receiptNo, r.memberCode, r.memberName, r.husbandName, r.customerMobile, r.productName, r.productCode, r.employeeCode, r.employeeName].some((v) => String(v || '').toLowerCase().includes(q)));

  res.json({
    items,
    summary: {
      count: items.length,
      totalQuantity: items.reduce((s, x) => s + x.quantity, 0),
      totalAmount: items.reduce((s, x) => s + x.totalAmount, 0),
      cashAmount: items.filter((x) => x.payMode === 'cash').reduce((s, x) => s + x.totalAmount, 0),
      onlineAmount: items.filter((x) => ['upi', 'bank'].includes(x.payMode)).reduce((s, x) => s + x.totalAmount, 0),
    },
  });
}

export async function createDirectProductSell(req, res) {
  const b = req.body || {};
  const branchId = asString(b.branch);
  await assertBranchAccess(req.user, branchId);
  const branchObjId = new mongoose.Types.ObjectId(branchId);

  const today = startOfToday();
  let saleDate = b.saleDate ? parseDateOnly(asString(b.saleDate)) : null;
  if (b.saleDate && !saleDate) throw invalid({ saleDate: 'Enter a valid sale date' });
  if (!saleDate) saleDate = await defaultWorkDate(branchId, req.user);
  if (saleDate > today) throw invalid({ saleDate: 'Sale date cannot be in the future' });
  await assertNotSundayOrHoliday(saleDate, branchObjId);
  await assertDayOpen(branchId, saleDate, req.user);
  await assertDayCloseUnlocked(branchId, saleDate);

  const sellType = asString(b.sellType);
  if (!['company_member', 'direct_customer'].includes(sellType)) {
    throw invalid({ sellType: 'Choose Company Member Sell or Direct Unknown Customer' });
  }

  let memberDoc = null;
  let memberCode = 'DIRECT';
  let memberName = '';
  let husbandName = '';
  let customerMobile = '';
  let customerAddress = '';

  if (sellType === 'company_member') {
    const memberId = asString(b.memberId);
    const codeInput = asString(b.memberCode).toUpperCase();
    if (memberId && mongoose.isValidObjectId(memberId)) {
      memberDoc = await Member.findOne({ _id: memberId, branch: branchObjId, isDeleted: false }).select('code name mobile husbandName address isBlocked guarantor.deceasedOn guarantor.aadhaar guarantor.pan guarantorHistory.aadhaar guarantorHistory.pan guarantorHistory.deceasedOn guarantorChangeRequest.status');
    } else if (codeInput) {
      memberDoc = await Member.findOne({ code: codeInput, branch: branchObjId, isDeleted: false }).select('code name mobile husbandName address isBlocked guarantor.deceasedOn guarantor.aadhaar guarantor.pan guarantorHistory.aadhaar guarantorHistory.pan guarantorHistory.deceasedOn guarantorChangeRequest.status');
    }
    if (!memberDoc) throw invalid({ memberId: 'Select a valid member from this branch' });
    if (memberDoc.isBlocked) throw invalid({ memberId: 'This member is blocked' });
    const gErr = guarantorDeathBlockMessage(memberDoc);
    if (gErr) {
      throw new HttpError(409, gErr, {
        memberId: gErr,
        guarantorChangeRequired: 'true',
        memberIdValue: String(memberDoc._id),
        memberCode: memberDoc.code,
      });
    }
    memberCode = memberDoc.code;
    memberName = memberDoc.name;
    husbandName = memberDoc.husbandName || '';
    customerMobile = memberDoc.mobile || '';
    customerAddress = memberDoc.address || '';
  } else {
    customerNameCheck: {
      memberName = asString(b.customerName);
      customerMobile = asString(b.customerMobile).replace(/\D/g, '');
      customerAddress = asString(b.customerAddress).slice(0, 200);
      const errs = {};
      if (memberName.length < 2) errs.customerName = 'Enter the customer name';
      if (!/^\d{10}$/.test(customerMobile)) errs.customerMobile = 'Enter a valid 10-digit mobile number';
      if (customerAddress.length < 3) errs.customerAddress = 'Enter the customer address';
      if (Object.keys(errs).length) throw invalid(errs);
      break customerNameCheck;
    }
  }

  const productId = asString(b.productId);
  if (!mongoose.isValidObjectId(productId)) throw invalid({ productId: 'Select a product' });
  const qty = Number(b.quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > 10000) throw invalid({ quantity: 'Enter a valid whole number quantity (1 or more)' });

  let payMode = asString(b.payMode).toLowerCase();
  if (payMode === 'online') payMode = 'upi';
  if (!['cash', 'upi', 'bank'].includes(payMode)) {
    throw invalid({ payMode: 'Select Cash or Online payment mode' });
  }
  const bankAccount = await readBankAccount(b, payMode);
  const utrNumber = payMode === 'cash' ? '' : asString(b.utrNumber).slice(0, 60);

  const empCode = asString(b.employeeCode).toUpperCase();
  if (!empCode) throw invalid({ employeeCode: 'Select the staff member' });
  const [empDoc, userDoc, blocked] = await Promise.all([
    Employee.findOne({ employeeCode: empCode, isDeleted: false, isBlocked: { $ne: true }, status: 'active' }).select('name employeeCode').lean(),
    User.findOne({ employeeCode: empCode, $or: [{ isActive: true }, { legacyImport: true }] }).select('name employeeCode').lean(),
    blockedCodes(),
  ]);
  const staff = empDoc || userDoc;
  if (!staff || blocked.includes(empCode)) {
    throw invalid({ employeeCode: 'Select an active, non-blocked staff member' });
  }

  const prod = await StockProduct.findOne({ _id: productId, branch: branchObjId, isDeleted: false, isActive: true }).lean();
  if (!prod) throw invalid({ productId: 'This product is not available in this branch' });
  if (!prod.unitPricePaise || prod.unitPricePaise <= 0) throw invalid({ productId: 'This product has no sale price set' });
  if (prod.stockQty < qty) throw invalid({ quantity: `Only ${prod.stockQty} pcs available in stock` });

  const updatedProd = await StockProduct.findOneAndUpdate(
    { _id: prod._id, branch: branchObjId, isDeleted: false, isActive: true, stockQty: { $gte: qty } },
    { $inc: { stockQty: -qty }, $set: { updatedBy: req.user._id } },
    { new: true },
  );
  if (!updatedProd) throw new HttpError(409, `Insufficient stock for ${prod.name}`, { quantity: 'Not enough stock available' });

  const totalAmountPaise = prod.unitPricePaise * qty;
  let saleDoc;
  try {
    const receiptNo = await generateCode('productDirectSell');
    saleDoc = await ProductSaleOrder.create({
      receiptNo,
      employeeCode: empCode,
      employeeName: staff.name || empCode,
      branch: branchObjId,
      sellType,
      source: 'web',
      member: memberDoc?._id,
      memberCode,
      memberName,
      husbandName,
      customerMobile,
      customerAddress,
      productId: prod._id,
      productCode: prod.code,
      productName: prod.name,
      quantity: qty,
      unitPrice: prod.unitPricePaise / 100,
      totalAmount: totalAmountPaise / 100,
      totalAmountPaise,
      payMode,
      bankAccount,
      utrNumber,
      status: 'approved',
      approvedByCode: req.user.employeeCode || '',
      approvedAt: saleDate,
      isDeleted: false,
      createdBy: req.user._id,
    });
  } catch (err) {
    await StockProduct.updateOne({ _id: prod._id }, { $inc: { stockQty: qty } });
    throw err;
  }

  await saleDoc.populate([
    { path: 'branch', select: 'code name' },
    { path: 'bankAccount', select: 'bankName accountHolderName accountNumber' },
  ]);
  await audit(req, {
    action: 'productDirectSell.create',
    entity: 'ProductSaleOrder',
    entityId: saleDoc._id,
    after: {
      receiptNo: saleDoc.receiptNo,
      sellType,
      buyer: memberCode !== 'DIRECT' ? `${memberCode} ${memberName}` : memberName,
      product: `${prod.code} x${qty}`,
      amount: totalAmountPaise / 100,
      payMode,
      staff: empCode,
    },
  });

  res.status(201).json({
    sale: presentDirectSale(saleDoc.toObject(), req.user),
    remainingStock: updatedProd.stockQty,
    message: `Product sold (${saleDoc.receiptNo}) — ₹${totalAmountPaise / 100} recorded in Cashbook`,
  });
}

export async function cancelDirectProductSell(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Sale record not found');
  const order = await ProductSaleOrder.findOne({
    _id: req.params.id,
    isDeleted: { $ne: true },
    $or: [{ source: 'web' }, { receiptNo: /^PDS/ }],
    ...branchFilter(req.user),
  });
  if (!order) throw new HttpError(404, 'Sale record not found');

  await assertDayCloseUnlocked(order.branch, order.approvedAt || order.createdAt);

  order.isDeleted = true;
  order.status = 'rejected';
  order.rejectReason = asString(req.body?.reason).slice(0, 200) || 'Removed by admin';
  await order.save();

  const stockFilter = order.productId
    ? { _id: order.productId, isDeleted: false }
    : { code: order.productCode, branch: order.branch, isDeleted: false };
  await StockProduct.updateOne(stockFilter, { $inc: { stockQty: order.quantity || 1 } });

  await audit(req, {
    action: 'productDirectSell.delete',
    entity: 'ProductSaleOrder',
    entityId: order._id,
    after: { receiptNo: order.receiptNo, productCode: order.productCode, quantity: order.quantity, amount: order.totalAmount },
  });
  res.json({ message: 'Direct sell removed and stock restored' });
}
