import { Employee } from '../models/Hr.js';
import { isAppRequest } from '../services/appRequest.js';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { Member, isRealUploadedDoc } from '../models/Member.js';
import { Branch } from '../models/Branch.js';
import { OtpChallenge } from '../models/OtpChallenge.js';
import { generateCode } from '../services/codeSequence.js';
import { sendSms } from '../services/sms.js';
import { INDIA_LOCATIONS } from '../data/indiaLocations.js';
import { branchFilter, isAdmin, maskMobile } from './groupController.js';
import { asString, createValidator, escapeRegex, parseDateOnly, parsePaging, HttpError, startOfToday } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { User } from '../models/User.js';
import { lookupPincode, lookupIfsc } from '../services/lookup.js';
import { takeVerified, demoOtpAllowed } from '../services/otpChallenges.js';
import { checkPanFormat, verifyPan, verifyBankAccount } from '../services/kycVerify.js';
import { AuditLog } from '../models/AuditLog.js';
import { Group } from '../models/Group.js';
import { LoanRequisition } from '../models/LoanRequisition.js';
import { LoanPayment } from '../models/LoanPayment.js';
import { SecurityWithdrawal } from '../models/SecurityWithdrawal.js';
import { CashEntry } from '../models/CashEntry.js';
import { NpaVisitPhoto } from '../modules/employee/employeeAppModel.js';
import { EmployeeTransfer } from '../models/EmployeeTransfer.js';
import { CivilCheck } from '../models/CivilCheck.js';
import { missingDetails, guarantorGaps } from '../utils/memberDetails.js';
import { notifyApprovers } from '../services/notify.js';
import { blockedCodes } from '../services/blockedStaff.js';
import { Notification, UserNotification } from '../models/SuperAdmin.js';
import { PhoneUpdateRequest } from '../models/PhoneUpdateRequest.js';
import { AppSetting, MEMBER_JOINING_FEE_KEY, memberJoiningFeePaise } from '../models/AppSetting.js';
import { toMinor } from '../utils/money.js';

export const GENDERS = ['male', 'female', 'other'];
export const OCCUPATIONS = ['Farmer', 'Agricultural labour', 'Dairy / animal husbandry', 'Small shop / trader', 'Tailoring / handicraft', 'Daily wage labour', 'Salaried', 'Self employed', 'Homemaker', 'Other'];
export const EDUCATIONS = ['Illiterate', 'Primary', 'Middle school', 'Secondary (10th)', 'Higher secondary (12th)', 'Graduate', 'Post graduate', 'Other'];

const MOBILE_RE = /^[6-9]\d{9}$/;
const AADHAAR_RE = /^[2-9]\d{11}$/;
const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const PINCODE_RE = /^[1-9]\d{5}$/;
const ACCOUNT_RE = /^\d{9,18}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NAME_RE = /^[A-Za-z][A-Za-z .'-]{1,79}$/;
const IMAGE_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;
const MAX_IMAGE_CHARS = 300_000; // ~220 KB image

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 3;
const OTP_RESEND_GAP_MS = 30 * 1000;

// ---- Aadhaar checksum (Verhoeff) -------------------------------------------------------------
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
export function verhoeff(num) {
  let c = 0;
  [...num].reverse().forEach((ch, i) => {
    c = D[c][P[i % 8][Number(ch)]];
  });
  return c === 0;
}

// ---- helpers ---------------------------------------------------------------------------------
const MANAGERS = ['super_admin', 'admin', 'branch_manager'];
const HISTORY_PHOTOS = ['photo', 'signature', 'aadhaarPhoto', 'aadhaarBackPhoto', 'panPhoto', 'voterPhoto', 'jointPhoto', 'deathCertificate'].map((f) => `+guarantorHistory.${f}`).join(' ');
const PARTY_PHOTOS = [
  ...['guarantor', 'nominee'].flatMap((k) => ['photo', 'signature', 'aadhaarPhoto', 'aadhaarBackPhoto', 'panPhoto', 'voterPhoto', 'jointPhoto'].map((f) => `+${k}.${f}`)),
  '+guarantor.deathCertificate',
  ...['photo', 'signature', 'aadhaarPhoto', 'aadhaarBackPhoto', 'panPhoto', 'voterPhoto', 'jointPhoto'].map((f) => `+guarantorChangeRequest.newGuarantor.${f}`),
].join(' ');
const maskAadhaar = (a) => (a ? `XXXXXXXX${a.slice(-4)}` : '');
const maskPan = (p) => (p ? `${p.slice(0, 2)}XXXXX${p.slice(-3)}` : '');
const dateOnly = (d) => (d ? d.toISOString().slice(0, 10) : null);

const branchIdOf = (b) => String(b?._id || b?.id || b || '');
const userBranchObjectIds = (user) =>
  (user?.branches || [])
    .map(branchIdOf)
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

const present = (m, user, { detail = false } = {}) => {
  const full = MANAGERS.includes(user.role);
  const out = {
    id: m._id,
    code: m.code,
    formId: m.formId,
    branch: m.branch?._id ? { id: m.branch._id, code: m.branch.code, name: m.branch.name } : null,
    branchId: String(m.branch?._id || m.branch),
    joiningDate: dateOnly(m.joiningDate),
    name: m.name,
    mobile: m.mobile,
    mobileVerified: Boolean(m.mobileVerifiedAt),
    gender: m.gender,
    occupation: m.occupation,
    state: m.state,
    district: m.district,
    area: m.area || '',
    aadhaar: full && detail ? m.aadhaar : maskAadhaar(m.aadhaar),
    pan: m.pan ? (full && detail ? m.pan : maskPan(m.pan)) : '',
    employeeCode: m.employeeCode || '',
    hasGuarantor: Boolean(m.guarantor?.name),
    hasNominee: Boolean(m.nominee?.name),
    legacyImport: Boolean(m.legacyImport),
    isActive: m.isActive,
    isBlocked: Boolean(m.isBlocked),
    writeOff: m.writeOff?.totalPaise > 0 ? { total: m.writeOff.totalPaise / 100, paid: (m.writeOff.paidPaise || 0) / 100, due: (m.writeOff.totalPaise - (m.writeOff.paidPaise || 0)) / 100, at: m.writeOff.at, loans: (m.writeOff.loans || []).map((l) => ({ loanId: l.loanId, amount: (l.paise || 0) / 100, date: l.at, remark: l.remark || '' })), payments: (m.writeOff.payments || []).map((x) => ({ receiptNo: x.receiptNo, amount: (x.amountPaise || 0) / 100, date: x.paidOn, byCode: x.byCode || '' })) } : null,
    blockReason: m.isBlocked ? (m.blockHistory || []).filter((b) => b.action === 'block').slice(-1)[0]?.reason || '' : '',
    blockRequest: ['pending', 'awaiting_branch'].includes(m.blockRequest?.status)
      ? {
          action: m.blockRequest.action,
          reason: m.blockRequest.reason || '',
          status: m.blockRequest.status,
          requestedAt: m.blockRequest.requestedAt,
          requestedByCode: m.blockRequest.requestedByCode || '',
          requestedBranch: m.blockRequest.requestedBranch ? String(m.blockRequest.requestedBranch) : '',
          requestedBranchName: m.blockRequest.requestedBranchName || '',
          securityAmount: (m.blockRequest.securityAmountPaise || 0) / 100,
          adminDecidedByCode: m.blockRequest.adminDecidedByCode || '',
          adminDecidedAt: m.blockRequest.adminDecidedAt || null,
          canAct:
            isAdmin(user) ||
            !m.blockRequest.requestedBranch ||
            (user?.branches || []).map(branchIdOf).includes(String(m.blockRequest.requestedBranch)),
        }
      : m.blockRequest?.status === 'rejected' && m.blockRequest?.rejectReason
        ? {
            action: m.blockRequest.action,
            status: 'rejected',
            rejectReason: m.blockRequest.rejectReason,
          }
        : null,
    activeUnblockCredit: (() => {
      const c = (m.unblockSecurityCredits || []).filter((x) => !x.isDeleted).slice(-1)[0];
      return c
        ? {
            id: String(c._id),
            amount: (c.amountPaise || 0) / 100,
            branchName: c.branchName || '',
            creditedAt: c.creditedAt,
            creditedByCode: c.creditedByCode || '',
          }
        : null;
    })(),
    createdAt: m.createdAt,
  };
  if (detail) {
    Object.assign(out, {
      // details a member imported from the old system still has to complete (they stay required)
      missingDetails: missingDetails(m).map(({ key, label }) => ({ key, label })),
      dob: dateOnly(m.dob),
      email: m.email || '',
      husbandName: m.husbandName || '',
      education: m.education,
      address: m.address,
      pincode: m.pincode,
      aadhaarVerified: Boolean(m.aadhaarVerifiedAt),
      aadhaarDetails: m.aadhaarDetails || null,
      panVerified: Boolean(m.panVerifiedAt),
      panHolderName: m.panHolderName || '',
      panFromAadhaar: Boolean(m.panFromAadhaar),
      voterVerified: Boolean(m.voterVerifiedAt),
      voterDetails: m.voterDetails || null,
      pincodeVerified: Boolean(m.pincodeVerified),
      ifscVerified: Boolean(m.ifscVerified),
      accountVerified: Boolean(m.accountVerifiedAt),
      accountHolderName: m.accountHolderName || '',
      bankVerifiedDetails: m.bankVerifiedDetails || null,
      bankName: m.bankName,
      ifsc: m.ifsc,
      accountNumber: full ? m.accountNumber : m.accountNumber ? `XXXXX${m.accountNumber.slice(-4)}` : '',
      aadhaarPhoto: m.aadhaarPhoto || null,
      aadhaarBackPhoto: m.aadhaarBackPhoto || null,
      panPhoto: m.panPhoto || null,
      voterId: m.voterId || '',
      voterPhoto: m.voterPhoto || null,
      passbookPhoto: m.passbookPhoto || null,
      memberPhoto: m.memberPhoto || null,
      signaturePhoto: m.signaturePhoto || null,
      guarantor: presentPerson(m.guarantor, full),
      nominee: presentPerson(m.nominee, full),
      guarantorChangeRequest: m.guarantorChangeRequest?.status
        ? {
            status: m.guarantorChangeRequest.status,
            reason: m.guarantorChangeRequest.reason || '',
            requestedAt: m.guarantorChangeRequest.requestedAt || null,
            requestedByCode: m.guarantorChangeRequest.requestedByCode || '',
            rejectReason: m.guarantorChangeRequest.rejectReason || '',
            decidedAt: m.guarantorChangeRequest.decidedAt || null,
            decidedByCode: m.guarantorChangeRequest.decidedByCode || '',
            newGuarantor: presentPerson(m.guarantorChangeRequest.newGuarantor, full),
          }
        : null,
      guarantorHistory: (m.guarantorHistory || [])
        .map((h) => ({
          ...presentPerson(h, full),
          replacedAt: h.replacedAt,
          replacedByCode: h.replacedByCode || '',
          reason: h.reason || '',
        }))
        .reverse(),
      phoneHistory: (m.phoneHistory || [])
        .map((h) => ({
          targetType: h.targetType,
          oldNumber: h.oldNumber,
          newNumber: h.newNumber,
          reason: h.reason || '',
          requestedByCode: h.requestedByCode || '',
          requestedAt: h.requestedAt,
          approvedByCode: h.approvedByCode || '',
          approvedAt: h.approvedAt,
        }))
        .reverse(),
    });
  }
  return out;
};

const presentPerson = (p, full) =>
  p?.name
    ? {
        name: p.name,
        mobile: p.mobile || '',
        mobileVerified: Boolean(p.mobileVerifiedAt),
        aadhaar: full ? p.aadhaar : maskAadhaar(p.aadhaar),
        pan: p.pan ? (full ? p.pan : maskPan(p.pan)) : '',
        panVerified: Boolean(p.panVerifiedAt),
        panHolderName: p.panHolderName || '',
        panFromAadhaar: Boolean(p.panFromAadhaar),
        aadhaarVerified: Boolean(p.aadhaarVerifiedAt),
        aadhaarDetails: p.aadhaarDetails || null,
        voterVerified: Boolean(p.voterVerifiedAt),
        voterDetails: p.voterDetails || null,
        photo: p.photo || null,
        signature: p.signature || null,
        aadhaarPhoto: p.aadhaarPhoto || null,
        aadhaarBackPhoto: p.aadhaarBackPhoto || null,
        panPhoto: p.panPhoto || null,
        voterId: p.voterId || '',
        voterPhoto: p.voterPhoto || null,
        jointPhoto: p.jointPhoto || null,
        sameAsGuarantor: Boolean(p.sameAsGuarantor),
        employeeCode: p.employeeCode || '',
        savedAt: p.savedAt,
        deceasedOn: p.deceasedOn || null,
        deathRemark: p.deathRemark || '',
        deathRecordedAt: p.deathRecordedAt || null,
        deathRecordedByCode: p.deathRecordedByCode || '',
        deathCertificate: p.deathCertificate || null,
      }
    : null;

const POPULATE = { path: 'branch', select: 'code name' };

// Which staff ID goes on a record.
// - Web software: the employee is chosen on the form and sent as `employeeCode`.
// - Mobile app / API without a code: the signed-in employee's own ID is fetched automatically.
async function resolveEmployee(req, v, branchId) {
  const given = asString(req.body?.employeeCode).toUpperCase();
  if (!given) return staffId(req.user);
  const emp = await User.findOne({ employeeCode: { $eq: given, $nin: await blockedCodes() }, $or: [{ isActive: true }, { legacyImport: true }] }).select('employeeCode role branches');
  const inBranch = emp && (['super_admin', 'admin'].includes(emp.role) || (emp.branches || []).some((x) => String(x) === String(branchId)));
  if (!emp) v.add('employeeCode', 'Select a valid employee');
  else if (!inBranch) v.add('employeeCode', 'This employee does not belong to the selected branch');
  v.throwIfAny();
  return emp.employeeCode;
}

// The signed-in user's staff ID (assigned on first use for accounts created before staff IDs existed).
async function staffId(user) {
  if (user.employeeCode) return user.employeeCode;
  const code = await generateCode('employee');
  await User.updateOne({ _id: user._id, employeeCode: { $exists: false } }, { $set: { employeeCode: code } });
  const fresh = await User.findById(user._id).select('employeeCode');
  user.employeeCode = fresh.employeeCode;
  return user.employeeCode;
}

// ---- form options ------------------------------------------------------------------------------
export function memberOptions(_req, res) {
  res.json({
    genders: GENDERS,
    occupations: OCCUPATIONS,
    educations: EDUCATIONS,
    states: Object.keys(INDIA_LOCATIONS).sort(),
  });
}

export function districts(req, res) {
  res.json({ cities: [...(INDIA_LOCATIONS[req.query.state] || [])].sort() });
}

// ---- OTP ----------------------------------------------------------------------------------------
const hashOtp = (id, otp) => crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${id}:${otp}`).digest('hex');

/** Sends an OTP to verify a mobile number (to itself) or a PAN (to the member's mobile). */
/** A mobile number can be registered to one member only. */
async function assertMobileFree(mobile, exceptId, v) {
  if (!MOBILE_RE.test(mobile || '')) return;
  const taken = await Member.findOne({ mobile, isDeleted: false, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select('code name');
  if (taken) v.add('mobile', `This mobile number is already registered to member ${taken.code}. Use a different number.`);
}

/** The message to show when a bank account number is already used by another member ('' when it is free). One account number belongs to one member only. */
async function accountTakenMessage(accountNumber, exceptId) {
  if (!ACCOUNT_RE.test(accountNumber || '')) return '';
  const taken = await Member.findOne({ accountNumber, isDeleted: false, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select('code name');
  return taken ? `This account number is already registered to member ${taken.code} (${taken.name}). One account number can be used for one member only.` : '';
}

async function assertAccountFree(accountNumber, exceptId, v) {
  const message = await accountTakenMessage(accountNumber, exceptId);
  if (message) v.add('accountNumber', message);
}

/** Tells (before the form is saved) whether an account number is already used by another member. */
export async function checkAccount(req, res) {
  const except = mongoose.isValidObjectId(req.query.except) ? req.query.except : null;
  const message = await accountTakenMessage(asString(req.query.accountNumber), except);
  res.json({ free: !message, message });
}

/** Universal duplicate checker for mobile, aadhaar, pan, and accountNumber */
export async function checkMemberDuplicate(req, res) {
  const { field, value, except } = req.query;
  const exceptId = mongoose.isValidObjectId(except) ? except : null;
  const val = String(value || '').trim();
  if (!field || !val) return res.json({ available: true });

  const query = { isDeleted: { $ne: true } };
  if (exceptId) query._id = { $ne: exceptId };

  if (field === 'accountNumber') {
    query.accountNumber = val;
  } else if (field === 'aadhaar') {
    const clean = val.replace(/\D/g, '');
    query.$or = [{ aadhaar: clean }, { aadhaar: val }];
  } else if (field === 'pan') {
    query.pan = new RegExp(`^${val}$`, 'i');
  } else if (field === 'mobile') {
    const cleanMobile = val.replace(/\D/g, '').slice(-10);
    query.mobile = cleanMobile;
  } else {
    return res.json({ available: true });
  }

  const existing = await Member.findOne(query).select('code name');
  if (existing) {
    const fieldLabel = {
      accountNumber: 'Bank Account number',
      aadhaar: 'Aadhaar number',
      pan: 'PAN number',
      mobile: 'Mobile number',
    }[field] || field;

    return res.json({
      available: false,
      message: `This ${fieldLabel} is already registered to member ${existing.name} (${existing.code}). Duplicate not allowed.`,
    });
  }

  res.json({ available: true });
}

export async function sendOtp(req, res) {
  const b = req.body || {};
  const purpose = b.purpose === 'mobile' ? 'member_mobile' : (b.purpose === 'guarantor_mobile' ? 'guarantor_mobile' : null);
  const v = createValidator();
  if (!purpose) throw new HttpError(422, 'Invalid request');
  const mobile = asString(b.mobile);
  if (!MOBILE_RE.test(mobile)) v.add('mobile', 'Enter a valid 10-digit mobile number');
  const subject = mobile;
  // The mobile number of a member (registration / edit) must not be in use by another member.
  if (b.forMember === true && MOBILE_RE.test(mobile)) {
    const taken = await Member.findOne({ mobile, isDeleted: false, ...(mongoose.isValidObjectId(b.exceptMember) ? { _id: { $ne: b.exceptMember } } : {}) }).select('code name');
    if (taken) v.add('mobile', `This mobile number is already registered to member ${taken.code}. Use a different number.`);
  }
  v.throwIfAny();

  const last = await OtpChallenge.findOne({ createdBy: req.user._id, purpose, subject, consumedAt: { $exists: false } }).sort({ createdAt: -1 });
  if (last && Date.now() - last.createdAt.getTime() < OTP_RESEND_GAP_MS) {
    const wait = Math.ceil((OTP_RESEND_GAP_MS - (Date.now() - last.createdAt.getTime())) / 1000);
    throw new HttpError(429, `Please wait ${wait} seconds before requesting another OTP`);
  }
  const recent = await OtpChallenge.countDocuments({ createdBy: req.user._id, createdAt: { $gt: new Date(Date.now() - 3600_000) } });
  if (recent >= 20) throw new HttpError(429, 'Too many OTP requests. Please try again after some time.');

  const otp = String(crypto.randomInt(100000, 1000000));
  const ch = new OtpChallenge({
    purpose,
    subject,
    sentTo: mobile,
    expiresAt: new Date(Date.now() + OTP_TTL_MS),
    createdBy: req.user._id,
  });
  ch.hash = hashOtp(ch._id, otp);
  await ch.save();

  const what = 'mobile verification';
  const sms = await sendSms({ to: mobile, text: `Udgam Microfinance: OTP ${otp} for ${what}. Valid for 5 minutes. Do not share this OTP.` });
  res.json({
    challengeId: ch._id,
    sentTo: maskMobile(mobile),
    expiresAt: ch.expiresAt,
    ...(sms.dev && process.env.NODE_ENV !== 'production' ? { devOtp: otp } : {}),
  });
}

/** The OTP of a member / borrower flow (the test codes 123456 and 000000 are accepted here, as before). */
export async function verifyOtp(req, res) {
  return verifyOtpWith(req, res, true);
}

/** The OTP of a payment: only the OTP that was sent to the mobile is accepted (no test code). */
export async function verifyOtpStrict(req, res) {
  return verifyOtpWith(req, res, false);
}

async function verifyOtpWith(req, res, allowTestCodes) {
  const { challengeId } = req.body || {};
  const otp = asString(req.body?.otp);
  if (!mongoose.isValidObjectId(challengeId)) throw new HttpError(422, 'Send an OTP first');
  if (!/^\d{6}$/.test(otp)) throw new HttpError(422, 'Enter the 6-digit OTP', { otp: 'Enter the 6-digit OTP' });

  const ch = await OtpChallenge.findOne({ _id: challengeId, createdBy: req.user._id }).select('+hash');
  if (!ch) throw new HttpError(404, 'OTP request not found. Please send a new OTP.');
  if (ch.consumedAt) throw new HttpError(409, 'This OTP has already been used. Please send a new OTP.');
  if (ch.verifiedAt) return res.json({ verified: true });
  if (ch.expiresAt.getTime() < Date.now()) throw new HttpError(410, 'The OTP has expired. Please send a new OTP.');
  if (ch.attempts >= OTP_MAX_ATTEMPTS) throw new HttpError(429, 'Too many wrong attempts. Please send a new OTP.');

  const isDemo = demoOtpAllowed() && allowTestCodes && (otp === '123456' || otp === '000000');
  if (!isDemo) {
    const given = Buffer.from(hashOtp(ch._id, otp), 'hex');
    const stored = Buffer.from(ch.hash, 'hex');
    if (!(given.length === stored.length && crypto.timingSafeEqual(given, stored))) {
      ch.attempts += 1;
      await ch.save();
      const left = OTP_MAX_ATTEMPTS - ch.attempts;
      throw new HttpError(422, left > 0 ? `Incorrect OTP. ${left} attempt${left > 1 ? 's' : ''} left.` : 'Incorrect OTP. Please send a new OTP.', {
        otp: 'Incorrect OTP',
      });
    }
  }
  ch.verifiedAt = new Date();
  await ch.save();
  res.json({ verified: true });
}

export async function sendPhoneUpdateOtp(req, res) {
  const memberId = req.params.id;
  const { targetType, newNumber } = req.body || {};
  if (!['member', 'guarantor'].includes(targetType)) {
    throw new HttpError(422, 'Select either member number or guarantor number');
  }
  const mobile = asString(newNumber).trim();
  if (!MOBILE_RE.test(mobile)) {
    throw new HttpError(422, 'Enter a valid 10-digit mobile number');
  }
  const member = await Member.findById(memberId);
  if (!member || member.isDeleted) throw new HttpError(404, 'Member not found');

  const currentNumber = targetType === 'member' ? member.mobile : member.guarantor?.mobile;
  if (currentNumber && currentNumber === mobile) {
    throw new HttpError(422, 'New mobile number cannot be the same as the current number');
  }

  if (targetType === 'member') {
    const taken = await Member.findOne({ mobile, isDeleted: false, _id: { $ne: member._id } }).select('code name');
    if (taken) {
      throw new HttpError(422, `This mobile number is already registered to member ${taken.code}. Use a different number.`);
    }
  }

  const purpose = 'phone_update';
  const subject = `${member._id}:${targetType}:${mobile}`;
  const otp = String(crypto.randomInt(100000, 1000000));
  const ch = new OtpChallenge({
    purpose,
    subject,
    sentTo: mobile,
    expiresAt: new Date(Date.now() + OTP_TTL_MS),
    createdBy: req.user._id,
  });
  ch.hash = hashOtp(ch._id, otp);
  await ch.save();

  const sms = await sendSms({
    to: mobile,
    text: `Udgam Microfinance: OTP ${otp} for phone number update verification. Valid for 5 minutes. Do not share this OTP.`,
  });

  res.json({
    challengeId: ch._id,
    sentTo: maskMobile(mobile),
    expiresAt: ch.expiresAt,
    ...(sms.dev && process.env.NODE_ENV !== 'production' ? { devOtp: otp } : {}),
  });
}

export async function requestPhoneUpdate(req, res) {
  const memberId = req.params.id;
  const { targetType, newNumber, reason, challengeId, otp } = req.body || {};
  if (!['member', 'guarantor'].includes(targetType)) {
    throw new HttpError(422, 'Select either member number or guarantor number');
  }
  const mobile = asString(newNumber).trim();
  if (!MOBILE_RE.test(mobile)) {
    throw new HttpError(422, 'Enter a valid 10-digit mobile number');
  }
  const cleanOtp = asString(otp).trim();
  const isDemo = demoOtpAllowed() && (cleanOtp === '123456' || cleanOtp === '000000');

  const member = await Member.findById(memberId);
  if (!member || member.isDeleted) throw new HttpError(404, 'Member not found');

  if (!isDemo) {
    if (!mongoose.isValidObjectId(challengeId)) throw new HttpError(422, 'Invalid OTP challenge. Please send OTP first.');
    const ch = await OtpChallenge.findOne({ _id: challengeId, createdBy: req.user._id }).select('+hash');
    if (!ch) throw new HttpError(404, 'OTP challenge not found. Please send a new OTP.');
    if (ch.consumedAt) throw new HttpError(409, 'This OTP has already been used. Please send a new OTP.');
    if (ch.expiresAt.getTime() < Date.now()) throw new HttpError(410, 'The OTP has expired. Please send a new OTP.');

    const given = Buffer.from(hashOtp(ch._id, cleanOtp), 'hex');
    const stored = Buffer.from(ch.hash, 'hex');
    if (!(given.length === stored.length && crypto.timingSafeEqual(given, stored))) {
      ch.attempts += 1;
      await ch.save();
      throw new HttpError(422, 'Incorrect OTP. Please enter the correct code sent to the new mobile number.');
    }
    ch.consumedAt = new Date();
    await ch.save();
  }

  const oldNumber = targetType === 'member' ? (member.mobile || '') : (member.guarantor?.mobile || '');

  let reqDoc = await PhoneUpdateRequest.findOne({ member: member._id, status: 'pending' });
  if (reqDoc) {
    reqDoc.targetType = targetType;
    reqDoc.oldNumber = oldNumber;
    reqDoc.newNumber = mobile;
    reqDoc.reason = asString(reason);
    reqDoc.otpVerified = true;
    reqDoc.requestedBy = req.user._id;
    reqDoc.requestedByCode = req.user.employeeCode || req.user.name || '';
    await reqDoc.save();
  } else {
    reqDoc = await PhoneUpdateRequest.create({
      member: member._id,
      memberCode: member.code,
      memberName: member.name,
      branch: member.branch,
      targetType,
      oldNumber,
      newNumber: mobile,
      reason: asString(reason),
      otpVerified: true,
      status: 'pending',
      requestedBy: req.user._id,
      requestedByCode: req.user.employeeCode || req.user.name || '',
    });
  }

  await audit(req, {
    action: 'member.phoneUpdateRequest',
    entity: 'Member',
    entityId: member._id,
    after: { memberCode: member.code, targetType, oldNumber, newNumber: mobile, reason },
  });

  res.json({
    message: 'Phone update request submitted to Admin KYC section for approval',
    request: reqDoc,
  });
}


// ---- create / list / view -----------------------------------------------------------------------
const age = (dob, on = new Date()) => {
  let a = on.getUTCFullYear() - dob.getUTCFullYear();
  const m = on.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && on.getUTCDate() < dob.getUTCDate())) a -= 1;
  return a;
};

function readImage(value, field, label, v, { required }) {
  if (value === undefined || value === null || value === '') {
    if (required) v.add(field, `${label} is required`);
    return undefined;
  }
  if (typeof value !== 'string' || !IMAGE_RE.test(value)) {
    v.add(field, `${label} must be a PNG or JPEG image`);
    return undefined;
  }
  if (value.length > MAX_IMAGE_CHARS) {
    v.add(field, `${label} image is too large`);
    return undefined;
  }
  return value;
}

const normName = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

// A district is fine when it is in our list for the state, or when it is the district the pincode itself belongs to.
function checkDistrict(d, pin, v) {
  const inList = (INDIA_LOCATIONS[d.state] || []).includes(d.district);
  if (inList) return;
  const fromPin = pin.status === 'ok' && normName(pin.postalDistrict) === normName(d.district);
  if (!fromPin) v.add('district', 'Select a district from the list for this state');
}

/** Validates the personal / contact / address / KYC / bank fields of a member (shared by create and update). */
function readMemberFields(b, v) {
  const d = {};
  d.name = asString(b.name).replace(/\s+/g, ' ');
  if (!NAME_RE.test(d.name)) v.add('name', 'Enter the full name (letters only, 2–80 characters)');
  d.husbandName = asString(b.husbandName).replace(/\s+/g, ' ');
  if (d.husbandName && !NAME_RE.test(d.husbandName)) v.add('husbandName', 'Enter a valid name (letters only)');

  const dob = parseDateOnly(asString(b.dob));
  if (!dob) v.add('dob', 'Enter a valid date of birth');
  else if (age(dob) < 18) v.add('dob', 'Borrower must be at least 18 years old');
  else if (age(dob) > 80) v.add('dob', 'Please check the date of birth');
  d.dob = dob;

  d.gender = asString(b.gender);
  if (!GENDERS.includes(d.gender)) v.add('gender', 'Select gender');
  d.occupation = asString(b.occupation);
  if (!OCCUPATIONS.includes(d.occupation)) v.add('occupation', 'Select occupation');
  d.education = asString(b.education);
  if (!EDUCATIONS.includes(d.education)) v.add('education', 'Select education');

  d.mobile = asString(b.mobile);
  if (!MOBILE_RE.test(d.mobile)) v.add('mobile', 'Enter a valid 10-digit mobile number');
  d.email = asString(b.email).toLowerCase();
  if (d.email && !EMAIL_RE.test(d.email)) v.add('email', 'Enter a valid email address');

  d.address = asString(b.address);
  if (d.address.length < 5 || d.address.length > 300) v.add('address', 'Address must be 5–300 characters');
  d.pincode = asString(b.pincode);
  if (!PINCODE_RE.test(d.pincode)) v.add('pincode', 'Enter a valid 6-digit pincode');
  d.state = asString(b.state);
  d.district = asString(b.district);
  d.area = asString(b.area).slice(0, 80);
  // The district must be in our list for the state, or (checked after the pincode lookup) the one the pincode belongs to.
  if (!INDIA_LOCATIONS[d.state]) v.add('state', 'Select a valid state');
  else if (!d.district || d.district.length > 60) v.add('district', 'Select the district');

  d.aadhaar = asString(b.aadhaar).replace(/\s/g, '');
  if (!AADHAAR_RE.test(d.aadhaar) || !verhoeff(d.aadhaar)) v.add('aadhaar', 'Enter a valid 12-digit Aadhaar number');
  d.pan = asString(b.pan).toUpperCase();
  if (d.pan) {
    const pc = checkPanFormat(d.pan, d.name);
    if (!pc.ok) v.add('pan', pc.message);
  }
  d.voterId = asString(b.voterId).toUpperCase().slice(0, 20);

  d.bankName = asString(b.bankName);
  if (d.bankName.length < 2 || d.bankName.length > 80) v.add('bankName', 'Enter the bank name');
  d.ifsc = asString(b.ifsc).toUpperCase();
  if (!IFSC_RE.test(d.ifsc)) v.add('ifsc', 'Enter a valid IFSC code (e.g. SBIN0001234)');
  d.accountNumber = asString(b.accountNumber);
  if (!ACCOUNT_RE.test(d.accountNumber)) v.add('accountNumber', 'Account number must be 9–18 digits');

  return d;
}

export async function createMember(req, res) {
  const b = req.body || {};
  const fromApp = await isAppRequest(req);
  const v = createValidator();
  const d = {};

  // Branch
  const branchId = String(b.branch || '');
  let branch = null;
  if (!mongoose.isValidObjectId(branchId)) v.add('branch', 'Select a branch');
  else {
    branch = await Branch.findOne({ _id: branchId, isDeleted: false, isActive: true });
    if (!branch) v.add('branch', 'Selected branch is not available');
    else if (!isAdmin(req.user) && !(req.user.branches || []).some((x) => String(x) === String(branch._id))) {
      v.add('branch', 'You can only use branches assigned to you');
    }
  }
  d.branch = branch?._id;

  Object.assign(d, readMemberFields(b, v));

  d.memberPhoto = readImage(b.memberPhoto, 'memberPhoto', 'Member photo', v, { required: true });
  d.aadhaarPhoto = readImage(b.aadhaarPhoto, 'aadhaarPhoto', 'Aadhaar front photo', v, { required: true });
  d.aadhaarBackPhoto = readImage(b.aadhaarBackPhoto, 'aadhaarBackPhoto', 'Aadhaar back photo', v, { required: true });
  d.signaturePhoto = readImage(b.signaturePhoto, 'signaturePhoto', 'Signature photo', v, { required: true });
  // PAN and Voter ID are both mandatory for a new borrower, and so are their photos.
  if (!d.pan) v.add('pan', 'PAN number is required');
  if (!d.voterId) v.add('voterId', 'Voter ID number is required');
  d.panPhoto = readImage(b.panPhoto, 'panPhoto', 'PAN photo', v, { required: true });
  d.voterPhoto = readImage(b.voterPhoto, 'voterPhoto', 'Voter photo', v, { required: true });
  d.passbookPhoto = readImage(b.passbookPhoto || b.bankPassbookPhoto, 'passbookPhoto', 'Bank passbook photo', v, { required: false });
  v.throwIfAny();

  // A mobile number belongs to one member only.
  await assertMobileFree(d.mobile, null, v);
  // ... and so does a bank account number
  await assertAccountFree(d.accountNumber, null, v);
  // ... and Aadhaar number
  if (d.aadhaar) {
    const cleanAadhaar = d.aadhaar.replace(/\D/g, '');
    const takenAadhaar = await Member.findOne({
      $or: [{ aadhaar: cleanAadhaar }, { aadhaar: d.aadhaar }],
      isDeleted: { $ne: true },
    }).select('code name');
    if (takenAadhaar) v.add('aadhaar', `This Aadhaar number is already registered to member ${takenAadhaar.name} (${takenAadhaar.code}). Duplicate not allowed.`);
  }
  // ... and PAN number
  if (d.pan) {
    const takenPan = await Member.findOne({
      pan: new RegExp(`^${d.pan}$`, 'i'),
      isDeleted: { $ne: true },
    }).select('code name');
    if (takenPan) v.add('pan', `This PAN card number is already registered to member ${takenPan.name} (${takenPan.code}). Duplicate not allowed.`);
  }
  v.throwIfAny();

  // The mobile number must be verified with an OTP.
  const mobileCh = await takeVerified(b.mobileChallengeId, req.user, 'member_mobile', d.mobile);
  if (!mobileCh) v.add('mobile', 'Verify the mobile number with an OTP');
  v.throwIfAny();

  // Pincode and IFSC are checked against public data when it can be reached (never blocks on an outage).
  const pin = await lookupPincode(d.pincode);
  if (pin.status === 'invalid') v.add('pincode', 'This pincode does not exist');
  else if (pin.status === 'ok' && pin.stateKnown && pin.state !== d.state) v.add('state', `Pincode ${d.pincode} belongs to ${pin.state}`);
  checkDistrict(d, pin, v);
  const bank = await lookupIfsc(d.ifsc);
  if (bank.status === 'invalid') v.add('ifsc', 'This IFSC code does not exist');
  v.throwIfAny();

  // PAN holder and bank account verification need a KYC provider; recorded only when really verified.
  const panCheck = d.pan ? await verifyPan(d.pan, d.name) : { status: 'unavailable' };
  if (panCheck.status === 'mismatch') throw new HttpError(422, 'Please correct the highlighted fields', { pan: 'The PAN does not belong to this person' });
  const acctCheck = await verifyBankAccount(d.accountNumber, d.ifsc, d.name);
  if (acctCheck.status === 'mismatch') throw new HttpError(422, 'Please correct the highlighted fields', { accountNumber: 'The account does not match this person' });
  const employeeCode = await resolveEmployee(req, v, d.branch);

  if (await Member.exists({ aadhaar: d.aadhaar, isDeleted: false })) {
    throw new HttpError(409, 'A member with this Aadhaar number already exists', { aadhaar: 'This Aadhaar number is already registered' });
  }
  if (d.pan && (await Member.exists({ pan: d.pan, isDeleted: false }))) {
    throw new HttpError(409, 'A member with this PAN already exists', { pan: 'This PAN is already registered' });
  }

  let doc;
  try {
    const [code, formId] = [await generateCode('member'), await generateCode('form')];
    doc = await Member.create({
      ...d,
      pan: d.pan || undefined,
      email: d.email || undefined,
      husbandName: d.husbandName || undefined,
      code,
      formId,
      joiningDate: startOfToday(),
      mobileVerifiedAt: mobileCh.verifiedAt,
      aadhaarVerifiedAt: b.aadhaarVerifiedAt ? new Date(b.aadhaarVerifiedAt) : undefined,
      aadhaarDetails: b.aadhaarDetails && typeof b.aadhaarDetails === 'object' ? b.aadhaarDetails : undefined,
      panVerifiedAt: panCheck.status === 'verified' ? new Date() : undefined,
      panHolderName: panCheck.fullName || panCheck.name || asString(b.panHolderName) || undefined,
      panFromAadhaar: Boolean(b.panFromAadhaar),
      voterVerifiedAt: b.voterVerifiedAt ? new Date(b.voterVerifiedAt) : undefined,
      voterDetails: b.voterDetails && typeof b.voterDetails === 'object' ? b.voterDetails : undefined,
      pincodeVerified: pin.status === 'ok',
      ifscVerified: bank.status === 'ok',
      accountVerifiedAt: acctCheck.status === 'verified' ? new Date() : undefined,
      accountHolderName: acctCheck.accountHolderName || asString(b.accountHolderName) || undefined,
      bankVerifiedDetails: acctCheck.data || (b.bankVerifiedDetails && typeof b.bankVerifiedDetails === 'object' ? b.bankVerifiedDetails : undefined),
      employeeCode,
      joiningFeePaise: await memberJoiningFeePaise(),
      ...(fromApp ? { joiningApproval: { source: 'app', status: 'pending' } } : {}),
      kycKeys: ['memberPhoto', 'signaturePhoto', 'aadhaarPhoto', 'aadhaarBackPhoto', ...(d.panPhoto ? ['panPhoto'] : []), ...(d.voterPhoto ? ['voterPhoto'] : []), ...(d.passbookPhoto ? ['passbookPhoto'] : [])],
      createdBy: req.user._id,
      updatedBy: req.user._id,
    });
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, 'This Aadhaar number or PAN is already registered');
    throw err;
  }
  const consumed = new Date();
  await OtpChallenge.updateMany({ _id: { $in: [mobileCh._id] } }, { $set: { consumedAt: consumed } });

  await doc.populate(POPULATE);
  await audit(req, {
    action: 'member.create',
    entity: 'Member',
    entityId: doc._id,
    after: { code: doc.code, formId: doc.formId, name: doc.name, branch: String(doc.branch._id), aadhaar: maskAadhaar(doc.aadhaar), pan: maskPan(doc.pan) },
  });
  notifyApprovers({ branch: doc.branch._id, exceptUser: req.user._id, title: 'New member registered', message: `${doc.name} (${doc.code}) was registered at ${doc.branch.code} — ${doc.branch.name}. The documents are waiting for KYC approval.` });
  if (doc.mobile) {
    sendSms({
      to: doc.mobile,
      type: 'new_member',
      name: doc.name,
      memberId: doc.code,
    }).catch((err) => console.warn('[NewMember SMS] failed:', err.message));
  }
  res.status(201).json({ member: present(doc, req.user) });
}

/**
 * Search box used everywhere a member is looked up. Matches on the member's name, member code,
 * form ID, mobile number, last 4 digits of Aadhaar and PAN number — and on the same details of
 * the guarantor, so a member can be found from a guarantor too.
 */
export function memberSearchFilter(q) {
  const text = asString(q);
  if (!text) return null;
  const rx = new RegExp(escapeRegex(text), 'i');
  const or = [{ code: rx }, { formId: rx }, { name: rx }, { mobile: rx }, { 'guarantor.name': rx }, { 'guarantor.mobile': rx }];
  if (/^\d{4}$/.test(text)) {
    const tail = new RegExp(`${text}$`);
    or.push({ aadhaar: tail }, { 'guarantor.aadhaar': tail });
  } else if (/^\d{12}$/.test(text)) {
    // a complete Aadhaar number
    or.push({ aadhaar: text }, { 'guarantor.aadhaar': text });
  }
  if (/^[A-Za-z0-9]{4,10}$/.test(text) && /[A-Za-z]/.test(text)) {
    const pan = new RegExp(`^${escapeRegex(text.toUpperCase())}`);
    or.push({ pan }, { 'guarantor.pan': pan });
  }
  return { $or: or };
}

// How a listed member matched (own details, or via the guarantor).
function matchedVia(m, q) {
  const text = asString(q).toLowerCase();
  if (!text) return '';
  const has = (v) => String(v || '').toLowerCase().includes(text);
  const own = [m.code, m.formId, m.name, m.mobile].some(has) || (/^\d{4}$/.test(text) && String(m.aadhaar || '').endsWith(text)) || (/^\d{12}$/.test(text) && m.aadhaar === text) || String(m.pan || '').toLowerCase().startsWith(text);
  if (own) return '';
  const g = m.guarantor;
  if (g?.name && (has(g.name) || has(g.mobile) || (/^\d{4}$/.test(text) && String(g.aadhaar || '').endsWith(text)) || (/^\d{12}$/.test(text) && g.aadhaar === text) || String(g.pan || '').toLowerCase().startsWith(text))) return 'guarantor';
  return '';
}

async function syncFullSecurityReturnBlocks(branchScope) {
  const withdrawnMemberIds = await SecurityWithdrawal.distinct('member', {
    status: 'approved',
    $or: [{ otpRequired: { $ne: true } }, { otpVerifiedAt: { $exists: true } }],
  });
  if (!withdrawnMemberIds.length) return;
  const candidates = await Member.find({
    _id: { $in: withdrawnMemberIds },
    isDeleted: false,
    isBlocked: { $ne: true },
    'blockHistory.action': { $ne: 'unblock' },
    ...branchScope,
  })
    .select('_id')
    .lean();
  if (!candidates.length) return;
  const cIds = candidates.map((c) => c._id);
  const [deposits, withdrawals] = await Promise.all([
    LoanPayment.aggregate([
      { $match: { status: 'paid', 'lines.member': { $in: cIds } } },
      { $unwind: '$lines' },
      { $match: { 'lines.member': { $in: cIds } } },
      { $group: { _id: '$lines.member', total: { $sum: { $ifNull: ['$lines.securityPaise', 0] } } } },
    ]),
    SecurityWithdrawal.aggregate([
      { $match: { member: { $in: cIds }, status: 'approved', $or: [{ otpRequired: { $ne: true } }, { otpVerifiedAt: { $exists: true } }] } },
      { $group: { _id: '$member', total: { $sum: { $ifNull: ['$amountPaise', 0] } } } },
    ]),
  ]);
  const depMap = new Map(deposits.map((d) => [String(d._id), d.total]));
  const wdMap = new Map(withdrawals.map((w) => [String(w._id), w.total]));
  const toBlockIds = cIds.filter((id) => {
    const dep = depMap.get(String(id)) || 0;
    const wd = wdMap.get(String(id)) || 0;
    return dep > 0 && wd >= dep;
  });
  if (!toBlockIds.length) return;
  await Member.updateMany(
    { _id: { $in: toBlockIds }, isBlocked: { $ne: true } },
    {
      $set: { isBlocked: true },
      $push: {
        blockHistory: {
          action: 'block',
          reason: 'Full security return completed',
          at: new Date(),
          byCode: 'SYSTEM',
        },
      },
    }
  );
}

export async function listMembers(req, res) {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 25 });
  const branchScope = branchFilter(req.user);
  const adminUser = isAdmin(req.user);
  const crossBranch = req.query.crossBranchBlocked === 'true' && !adminUser;
  if (req.query.blocked === 'true') {
    await syncFullSecurityReturnBlocks(crossBranch ? {} : branchScope);
  }
  const userBranchIds = userBranchObjectIds(req.user);
  const filter = { isDeleted: false };
  if (crossBranch) {
    filter.$or = [
      branchScope,
      { isBlocked: true },
      ...(userBranchIds.length ? [{ 'blockRequest.status': 'awaiting_branch', 'blockRequest.requestedBranch': { $in: userBranchIds } }] : []),
    ];
  } else {
    Object.assign(filter, branchScope);
  }
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  if (req.query.blocked === 'true') filter.isBlocked = true;
  if (req.query.blocked === 'false') filter.isBlocked = { $ne: true };
  if (req.query.blocked === 'pending_request') filter['blockRequest.status'] = 'pending';
  if (req.query.blocked === 'awaiting_branch') {
    filter['blockRequest.status'] = 'awaiting_branch';
    if (!adminUser && userBranchIds.length) filter['blockRequest.requestedBranch'] = { $in: userBranchIds };
  }
  if (req.query.blocked === 'unblock_credited') {
    filter.unblockSecurityCredits = { $elemMatch: { isDeleted: { $ne: true } } };
    if (!adminUser && userBranchIds.length) filter['unblockSecurityCredits.branch'] = { $in: userBranchIds };
  }
  const q = asString(req.query.q);
  const search = memberSearchFilter(q);
  if (search) {
    if (filter.$or) {
      filter.$and = [{ $or: filter.$or }, search];
      delete filter.$or;
    } else {
      Object.assign(filter, search);
    }
  }
  const awaitingBranchScope = adminUser
    ? { isDeleted: false, 'blockRequest.status': 'awaiting_branch' }
    : { isDeleted: false, 'blockRequest.status': 'awaiting_branch', ...(userBranchIds.length ? { 'blockRequest.requestedBranch': { $in: userBranchIds } } : branchScope) };
  const creditedScope = adminUser
    ? { isDeleted: false, unblockSecurityCredits: { $elemMatch: { isDeleted: { $ne: true } } } }
    : { isDeleted: false, unblockSecurityCredits: { $elemMatch: { isDeleted: { $ne: true } } }, ...(userBranchIds.length ? { 'unblockSecurityCredits.branch': { $in: userBranchIds } } : branchScope) };
  const [items, total, pendingRequests, awaitingBranchRequests, unblockCreditedCount] = await Promise.all([
    Member.find(filter).populate(POPULATE).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Member.countDocuments(filter),
    Member.countDocuments({ isDeleted: false, ...branchScope, 'blockRequest.status': 'pending' }),
    Member.countDocuments(awaitingBranchScope),
    Member.countDocuments(creditedScope),
  ]);
  const ids = items.map((m) => m._id);
  const [depAgg, wdAgg] = ids.length
    ? await Promise.all([
        LoanPayment.aggregate([
          { $match: { status: 'paid', 'lines.member': { $in: ids } } },
          { $unwind: '$lines' },
          { $match: { 'lines.member': { $in: ids } } },
          { $group: { _id: '$lines.member', total: { $sum: { $ifNull: ['$lines.securityPaise', 0] } } } },
        ]),
        SecurityWithdrawal.aggregate([
          { $match: { member: { $in: ids }, status: 'approved', $or: [{ otpRequired: { $ne: true } }, { otpVerifiedAt: { $exists: true } }] } },
          { $group: { _id: '$member', total: { $sum: { $ifNull: ['$amountPaise', 0] } } } },
        ]),
      ])
    : [[], []];
  const depMap = new Map(depAgg.map((d) => [String(d._id), d.total]));
  const wdMap = new Map(wdAgg.map((w) => [String(w._id), w.total]));
  res.json({
    items: items.map((m) => {
      const creditDep = (m.unblockSecurityCredits || []).filter((c) => !c.isDeleted).reduce((t, c) => t + (c.amountPaise || 0), 0);
      const dep = (depMap.get(String(m._id)) || 0) + creditDep;
      const wd = wdMap.get(String(m._id)) || 0;
      return {
        ...present(m, req.user),
        matchedVia: matchedVia(m, q),
        securitySummary: {
          deposited: dep / 100,
          withdrawn: wd / 100,
          balance: Math.max(dep - wd, 0) / 100,
        },
      };
    }),
    page,
    limit,
    total,
    totalPages: Math.max(Math.ceil(total / limit), 1),
    pendingRequests,
    awaitingBranchRequests,
    unblockCreditedCount,
  });
}

export async function getMember(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Member not found');
  const m = await Member.findOne({ _id: req.params.id, isDeleted: false, ...branchFilter(req.user) })
    .select('+aadhaarPhoto +aadhaarBackPhoto +panPhoto +voterPhoto +passbookPhoto +memberPhoto +signaturePhoto')
    .select(PARTY_PHOTOS)
    .select(HISTORY_PHOTOS)
    .populate(POPULATE);
  if (!m) throw new HttpError(404, 'Member not found');
  res.json({ member: present(m, req.user, { detail: true }) });
}

// ---- guarantor / nominee -----------------------------------------------------------------------
// Both use the same fields. The phone number's OTP verification is optional.
const PARTY_FIELDS = ['photo', 'signature', 'aadhaarPhoto', 'aadhaarBackPhoto', 'panPhoto', 'voterPhoto', 'jointPhoto'];

async function loadMemberFor(req, { photos = false } = {}) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Member not found');
  let q = Member.findOne({ _id: req.params.id, isDeleted: false, ...branchFilter(req.user) });
  if (photos) q = q.select(PARTY_PHOTOS).select(HISTORY_PHOTOS);
  const m = await q;
  if (!m) throw new HttpError(404, 'Member not found');
  return m;
}

/** Validates the guarantor / nominee form of the request and returns the person to store. */
async function readPerson(req, kind, m, existing) {
  const label = kind === 'guarantor' ? 'Guarantor' : 'Nominee';
  const b = req.body || {};
  const v = createValidator();
  const d = {};
  d.name = asString(b.name).replace(/\s+/g, ' ');
  if (!NAME_RE.test(d.name)) v.add('name', `Enter the ${label.toLowerCase()}'s full name (letters only)`);
  // Optional phone number; when given it must be OTP-verified (checked below).
  d.mobile = asString(b.mobile);
  if (d.mobile && !MOBILE_RE.test(d.mobile)) v.add('mobile', 'Enter a valid 10-digit mobile number');
  d.aadhaar = asString(b.aadhaar).replace(/\s/g, '');
  if (!AADHAAR_RE.test(d.aadhaar) || !verhoeff(d.aadhaar)) v.add('aadhaar', 'Enter a valid 12-digit Aadhaar number');
  else if (kind === 'guarantor' && d.aadhaar === m.aadhaar) v.add('aadhaar', 'The guarantor cannot be the borrower');
  d.pan = asString(b.pan).toUpperCase();
  if (d.pan) {
    const pc = checkPanFormat(d.pan, d.name);
    if (!pc.ok) v.add('pan', pc.message);
    else if (kind === 'guarantor' && d.pan === m.pan) v.add('pan', 'The guarantor cannot be the borrower');
  }
  d.voterId = asString(b.voterId).toUpperCase().replace(/\s/g, '').slice(0, 20);

  d.photo = readImage(b.photo, 'photo', `${label} photo`, v, { required: true });
  d.signature = readImage(b.signature, 'signature', 'Signature', v, { required: true });
  d.aadhaarPhoto = readImage(b.aadhaarPhoto, 'aadhaarPhoto', 'Aadhaar front photo', v, { required: true });
  d.aadhaarBackPhoto = readImage(b.aadhaarBackPhoto, 'aadhaarBackPhoto', 'Aadhaar back photo', v, { required: true });
  d.panPhoto = readImage(b.panPhoto, 'panPhoto', 'PAN photo', v, { required: Boolean(d.pan) });
  d.voterPhoto = readImage(b.voterPhoto, 'voterPhoto', 'Voter photo', v, { required: false });
  d.passbookPhoto = readImage(b.passbookPhoto || b.bankPassbookPhoto, 'passbookPhoto', 'Bank passbook photo', v, { required: false });
  // the photo of the member together with the guarantor is mandatory (KYC checklist); the nominee has none
  d.jointPhoto = readImage(b.jointPhoto, 'jointPhoto', 'Member and guarantor joint photo', v, { required: kind === 'guarantor' });
  v.throwIfAny();

  // A phone number that is given has to be verified with an OTP. The same number that was already
  // verified when it was saved earlier does not need to be verified again.
  let verifiedAt;
  // Once a number has been verified with an OTP, only an admin may change or remove it.
  // (A different person replacing the old one — e.g. a new nominee — starts fresh.)
  if (existing?.mobile && existing.mobileVerifiedAt && existing.aadhaar === d.aadhaar && existing.mobile !== d.mobile && !isAdmin(req.user)) {
    throw new HttpError(403, 'The verified phone number can only be changed by an admin.', { mobile: 'Only an admin can change a verified phone number' });
  }
  if (d.mobile) {
    if (existing?.mobile === d.mobile && existing.mobileVerifiedAt) {
      verifiedAt = existing.mobileVerifiedAt;
    } else {
      const ch = await takeVerified(b.mobileChallengeId, req.user, 'member_mobile', d.mobile);
      if (!ch) throw new HttpError(422, 'Please correct the highlighted fields', { mobile: 'Verify the phone number with an OTP' });
      verifiedAt = ch.verifiedAt;
      await OtpChallenge.updateOne({ _id: ch._id }, { $set: { consumedAt: new Date() } });
    }
  }

  // PAN holder verification (needs a KYC provider; recorded only when really verified).
  const panCheck = d.pan ? await verifyPan(d.pan, d.name) : { status: 'unavailable' };
  if (panCheck.status === 'mismatch') throw new HttpError(422, 'Please correct the highlighted fields', { pan: 'The PAN does not belong to this person' });

  const employeeCode = await resolveEmployee(req, v, m.branch);
  return {
    ...d,
    mobile: d.mobile || undefined,
    pan: d.pan || undefined,
    voterId: d.voterId || undefined,
    aadhaarVerifiedAt: b.aadhaarVerifiedAt ? new Date(b.aadhaarVerifiedAt) : undefined,
    aadhaarDetails: b.aadhaarDetails && typeof b.aadhaarDetails === 'object' ? b.aadhaarDetails : undefined,
    panVerifiedAt: panCheck.status === 'verified' ? new Date() : undefined,
    panHolderName: panCheck.fullName || panCheck.name || asString(b.panHolderName) || undefined,
    panFromAadhaar: Boolean(b.panFromAadhaar),
    voterVerifiedAt: b.voterVerifiedAt ? new Date(b.voterVerifiedAt) : undefined,
    voterDetails: b.voterDetails && typeof b.voterDetails === 'object' ? b.voterDetails : undefined,
    mobileVerifiedAt: verifiedAt,
    sameAsGuarantor: false,
    employeeCode,
    savedAt: new Date(),
    savedBy: req.user._id,
  };
}

// A blocked member takes no part in any activity until unblocked.
function assertNotBlocked(m) {
  if (m.isBlocked) throw new HttpError(409, 'This member is blocked. Unblock the member before making any change.');
}

// An approved document is final: only an admin may replace it (or change the identity it belongs to).
function guardApproved(m, kind, old, incoming, user) {
  if (isAdmin(user)) return;
  const prefix = `${kind}.`;
  const approved = (m.kycDocs || []).filter((x) => x.key.startsWith(prefix) && x.status === 'approved').map((x) => x.key);
  if (!old) return;
  if (!approved.length && !(old.panVerifiedAt && (old.pan || '') !== (incoming.pan || ''))) return;
  const photoChanged = PARTY_FIELDS.some((f) => approved.includes(prefix + f) && (old[f] || '') !== (incoming[f] || ''));
  const identityChanged = old.name !== incoming.name || old.aadhaar !== incoming.aadhaar;
  // A PAN whose document is approved (or that was verified) is final too.
  const panLocked = (approved.includes(`${prefix}panPhoto`) || old.panVerifiedAt) && (old.pan || '') !== (incoming.pan || '');
  if (photoChanged || identityChanged || panLocked) {
    throw new HttpError(403, 'These documents are already approved. Only an admin can replace them.', {
      photo: 'Approved documents can only be changed by an admin',
    });
  }
}

// When one person is edited: unchanged, already-reviewed photos keep their review; new or replaced
// photos go back to the approval queue. A change of name / Aadhaar sends everything back.
function syncPartyKyc(m, prefix, old, person) {
  const identityChanged = !old || old.name !== person.name || old.aadhaar !== person.aadhaar;
  if (identityChanged) return resetKyc(m, prefix, person);
  const changed = new Set(PARTY_FIELDS.filter((f) => (old[f] || '') !== (person[f] || '')).map((f) => prefix + f));
  m.kycDocs = (m.kycDocs || []).filter((x) => !(x.key.startsWith(prefix) && changed.has(x.key)));
  const kept = (m.kycKeys || []).filter((k) => !k.startsWith(prefix));
  const nextKeys = [...kept, ...PARTY_FIELDS.filter((f) => person[f]).map((f) => prefix + f)];
  if (changed.size > 0 || nextKeys.some((k) => k.startsWith(prefix) && !(m.kycDocs || []).some((d) => d.key === k && d.status === 'approved'))) {
    m.isKycApproved = false;
  }
  m.kycKeys = nextKeys;
  return undefined;
}

// A new or replaced document goes back to the approval queue.
function resetKyc(m, prefix, person) {
  m.kycDocs = (m.kycDocs || []).filter((x) => !x.key.startsWith(prefix));
  const kept = (m.kycKeys || []).filter((k) => !k.startsWith(prefix));
  const added = person ? PARTY_FIELDS.filter((f) => person[f]).map((f) => prefix + f) : [];
  m.kycKeys = [...kept, ...added];
  if (added.length > 0) m.isKycApproved = false;
}

export function savePerson(kind) {
  const label = kind === 'guarantor' ? 'Guarantor' : 'Nominee';
  return async (req, res) => {
    // "Nominee is the guarantor": the nominee details are copied from the guarantor.
    const same = kind === 'nominee' && req.body?.sameAsGuarantor === true;
    // Photos are loaded so approved documents can be told apart from changed ones.
    const m = await loadMemberFor(req, { photos: true });
    assertNotBlocked(m);
    // The guarantor can be added by the branch, but once saved only an admin may edit it. The exception: a guarantor that came over
    // from the old system has only a name, and the branch fills in what is missing (nothing that is already there can be changed).
    const fillOnly = kind === 'guarantor' && Boolean(m.guarantor?.name) && !isAdmin(req.user);
    if (fillOnly && !guarantorGaps(m).length) {
      throw new HttpError(403, 'Only an admin can edit the guarantor.');
    }
    const old = m[kind]?.name ? m[kind].toObject() : null;
    let person;
    if (same) {
      const g = m.guarantor;
      if (!g?.name) throw new HttpError(409, 'Add the guarantor first, then the nominee can be marked as the same person');
      person = {
        name: g.name,
        mobile: g.mobile,
        mobileVerifiedAt: g.mobileVerifiedAt,
        aadhaar: g.aadhaar,
        pan: g.pan,
        panVerifiedAt: g.panVerifiedAt,
        photo: g.photo,
        signature: g.signature,
        aadhaarPhoto: g.aadhaarPhoto,
        aadhaarBackPhoto: g.aadhaarBackPhoto,
        panPhoto: g.panPhoto,
        jointPhoto: g.jointPhoto,
        sameAsGuarantor: true,
        employeeCode: await resolveEmployee(req, createValidator(), m.branch),
        savedAt: new Date(),
        savedBy: req.user._id,
      };
    } else {
      person = await readPerson(req, kind, m, m[kind]);
      guardApproved(m, kind, old, person, req.user);
      if (fillOnly) {
        const label = { name: 'Name', mobile: 'Phone number', aadhaar: 'Aadhaar number', pan: 'PAN', photo: 'Photo', signature: 'Signature', aadhaarPhoto: 'Aadhaar front photo', aadhaarBackPhoto: 'Aadhaar back photo', panPhoto: 'PAN photo', jointPhoto: 'Joint photo' };
        for (const f of Object.keys(label)) {
          if (old?.[f] && String(person[f] || '') !== String(old[f])) throw new HttpError(403, `${label[f]} is already filled in. Only an admin can change it.`, { [f]: 'Only an admin can change it' });
        }
      }
    }
    const before = Boolean(m[kind]?.name);
    m[kind] = person;
    // The guarantor's documents are reviewed once; a copied nominee needs no second review.
    if (same) resetKyc(m, `${kind}.`, null);
    else syncPartyKyc(m, `${kind}.`, old, person);
    m.updatedBy = req.user._id;
    await m.save();
    await audit(req, {
      action: `member.${kind}${before ? 'Updated' : 'Added'}`,
      entity: 'Member',
      entityId: m._id,
      after: { code: m.code, [kind]: { name: person.name, aadhaar: maskAadhaar(person.aadhaar), pan: maskPan(person.pan), sameAsGuarantor: Boolean(same) } },
    });
    res.json({ message: same ? 'Nominee set as the guarantor' : `${label} saved`, employeeCode: m[kind].employeeCode });
  };
}

/**
 * Replaces the guarantor. The previous guarantor is kept (with when/who/why it was replaced)
 * so the change history can always be shown.
 */
export async function changeGuarantor(req, res) {
  const m = await loadMemberFor(req, { photos: true });
  assertNotBlocked(m);
  if (!m.guarantor?.name) {
    throw new HttpError(409, 'This member has no guarantor yet. Add one under Guarantor Detail first.');
  }
  const reason = asString(req.body?.reason);
  if (reason.length < 3 || reason.length > 200) {
    throw new HttpError(422, 'Please correct the highlighted fields', { reason: 'Enter the reason for the change (3–200 characters)' });
  }
  const person = await readPerson(req, 'guarantor', m);
  if (person.aadhaar === m.guarantor.aadhaar) {
    throw new HttpError(422, 'Please correct the highlighted fields', { aadhaar: 'This is the current guarantor. Enter a different person.' });
  }
  if (m.guarantor.deceasedOn && person.pan && m.guarantor.pan && person.pan === m.guarantor.pan) {
    throw new HttpError(422, 'Please correct the highlighted fields', { pan: 'This PAN belongs to the deceased guarantor. Enter a different living guarantor.' });
  }
  const deadHistory = (m.guarantorHistory || []).filter((h) => h.deceasedOn);
  if (deadHistory.some((h) => h.aadhaar && h.aadhaar === person.aadhaar)) {
    throw new HttpError(422, 'Please correct the highlighted fields', { aadhaar: 'This Aadhaar belongs to a deceased guarantor and cannot be used again.' });
  }
  if (person.pan && deadHistory.some((h) => h.pan && h.pan === person.pan)) {
    throw new HttpError(422, 'Please correct the highlighted fields', { pan: 'This PAN belongs to a deceased guarantor and cannot be used again.' });
  }
  const deceasedElsewhere = await Member.exists({
    isDeleted: false,
    'guarantor.deceasedOn': { $exists: true, $ne: null },
    $or: [
      { 'guarantor.aadhaar': person.aadhaar },
      ...(person.pan ? [{ 'guarantor.pan': person.pan }] : []),
    ],
  });
  if (deceasedElsewhere) {
    throw new HttpError(422, 'Please correct the highlighted fields', {
      aadhaar: 'This Aadhaar/PAN belongs to a deceased guarantor and cannot be used for a new guarantor.',
    });
  }

  const requestedByCode = await staffId(req.user);
  m.guarantorChangeRequest = {
    status: 'pending',
    reason,
    newGuarantor: person,
    requestedAt: new Date(),
    requestedBy: req.user._id,
    requestedByCode,
  };
  m.updatedBy = req.user._id;
  await m.save();
  await audit(req, {
    action: 'member.guarantorChangeRequested',
    entity: 'Member',
    entityId: m._id,
    after: { code: m.code, reason, requestedByCode, newGuarantor: { name: person.name, aadhaar: maskAadhaar(person.aadhaar) } },
  });
  res.json({
    pendingApproval: true,
    message: 'New guarantor saved and sent for BM/Admin approval.',
    employeeCode: person.employeeCode,
  });
}

export async function listPendingGuarantorChanges(req, res) {
  const filter = {
    isDeleted: false,
    'guarantorChangeRequest.status': 'pending',
    ...branchFilter(req.user),
  };
  const items = await Member.find(filter)
    .select('code name branch mobile guarantor guarantorChangeRequest')
    .populate(POPULATE)
    .sort({ 'guarantorChangeRequest.requestedAt': -1 })
    .lean();
  res.json({
    items: items.map((m) => ({
      id: m._id,
      code: m.code,
      name: m.name,
      mobile: m.mobile,
      branch: m.branch ? { id: m.branch._id, code: m.branch.code, name: m.branch.name } : null,
      oldGuarantor: m.guarantor ? { name: m.guarantor.name, mobile: m.guarantor.mobile || '', deceasedOn: m.guarantor.deceasedOn || null } : null,
      guarantorChangeRequest: {
        status: m.guarantorChangeRequest.status,
        reason: m.guarantorChangeRequest.reason || '',
        requestedAt: m.guarantorChangeRequest.requestedAt,
        requestedByCode: m.guarantorChangeRequest.requestedByCode || '',
        newGuarantor: m.guarantorChangeRequest.newGuarantor
          ? {
              name: m.guarantorChangeRequest.newGuarantor.name,
              mobile: m.guarantorChangeRequest.newGuarantor.mobile || '',
              aadhaar: maskAadhaar(m.guarantorChangeRequest.newGuarantor.aadhaar),
              pan: m.guarantorChangeRequest.newGuarantor.pan ? maskPan(m.guarantorChangeRequest.newGuarantor.pan) : '',
              voterId: m.guarantorChangeRequest.newGuarantor.voterId || '',
            }
          : null,
      },
    })),
  });
}

export async function decideGuarantorChange(req, res) {
  if (!MANAGERS.includes(req.user.role)) {
    throw new HttpError(403, 'Only BM or Admin can approve or reject guarantor changes');
  }
  const m = await loadMemberFor(req, { photos: true });
  if (m.guarantorChangeRequest?.status !== 'pending' || !m.guarantorChangeRequest?.newGuarantor?.name) {
    throw new HttpError(409, 'No pending guarantor change request for this member');
  }
  const decision = asString(req.body?.decision);
  if (!['approve', 'reject'].includes(decision)) {
    throw new HttpError(422, 'Choose approve or reject');
  }
  const decidedByCode = await staffId(req.user);

  if (decision === 'reject') {
    const reason = asString(req.body?.reason);
    if (reason.length < 3 || reason.length > 200) {
      throw new HttpError(422, 'Please correct the highlighted fields', { reason: 'Enter the reason for rejection (3–200 characters)' });
    }
    m.guarantorChangeRequest.status = 'rejected';
    m.guarantorChangeRequest.rejectReason = reason;
    m.guarantorChangeRequest.decidedAt = new Date();
    m.guarantorChangeRequest.decidedBy = req.user._id;
    m.guarantorChangeRequest.decidedByCode = decidedByCode;
    m.updatedBy = req.user._id;
    await m.save();
    await audit(req, {
      action: 'member.guarantorChangeRejected',
      entity: 'Member',
      entityId: m._id,
      after: { code: m.code, reason, decidedByCode },
    });
    return res.json({ message: 'Guarantor change request rejected' });
  }

  const old = m.guarantor.toObject();
  const newG = m.guarantorChangeRequest.newGuarantor.toObject();
  const reason = m.guarantorChangeRequest.reason || 'Guarantor change approved';
  m.guarantorHistory.push({
    ...old,
    replacedAt: new Date(),
    replacedBy: req.user._id,
    replacedByCode: decidedByCode,
    reason,
  });
  m.guarantor = newG;
  if (m.nominee?.sameAsGuarantor) m.nominee.sameAsGuarantor = false;
  resetKyc(m, 'guarantor.', newG);
  m.guarantorChangeRequest = undefined;
  m.updatedBy = req.user._id;
  await m.save();
  await audit(req, {
    action: 'member.guarantorChanged',
    entity: 'Member',
    entityId: m._id,
    before: { guarantor: { name: old.name, aadhaar: maskAadhaar(old.aadhaar) } },
    after: { code: m.code, reason, approvedBy: decidedByCode, guarantor: { name: newG.name, aadhaar: maskAadhaar(newG.aadhaar) } },
  });
  res.json({ message: 'Guarantor change approved. Member can now apply for a new loan requisition.' });
}

// ---- KYC approval ---------------------------------------------------------------------------------
// Every uploaded document is reviewed on its own. A document without a review record is pending.
const cap = (s) => s[0].toUpperCase() + s.slice(1);
export const KYC_DOCS = [
  { key: 'memberPhoto', who: 'Member', label: 'Member photo' },
  { key: 'signaturePhoto', who: 'Member', label: 'Signature' },
  { key: 'aadhaarPhoto', who: 'Member', label: 'Aadhaar front' },
  { key: 'aadhaarBackPhoto', who: 'Member', label: 'Aadhaar back' },
  { key: 'panPhoto', who: 'Member', label: 'PAN' },
  { key: 'voterPhoto', who: 'Member', label: 'Voter ID' },
  { key: 'passbookPhoto', who: 'Member', label: 'Bank passbook photo' },
  ...['guarantor', 'nominee'].flatMap((k) => [
    { key: `${k}.photo`, who: cap(k), label: 'Photo' },
    { key: `${k}.signature`, who: cap(k), label: 'Signature' },
    { key: `${k}.aadhaarPhoto`, who: cap(k), label: 'Aadhaar front' },
    { key: `${k}.aadhaarBackPhoto`, who: cap(k), label: 'Aadhaar back' },
    { key: `${k}.panPhoto`, who: cap(k), label: 'PAN' },
    { key: `${k}.voterPhoto`, who: cap(k), label: 'Voter ID' },
    { key: `${k}.jointPhoto`, who: cap(k), label: 'Joint photo with member' },
  ]),
];
const KYC_KEYS = new Set(KYC_DOCS.map((d) => d.key));
const pathOf = (m, key) => key.split('.').reduce((o, p) => (o ? o[p] : undefined), m);

// Review state of the given documents (keys); a document with no review record is pending
// (or approved only for legacy pre-kycDocs members already marked KYC approved with no pending/rejected flags).
function docStates(m, keys, legacyAlreadyApproved = false) {
  const hasDocRecords = Array.isArray(m.kycDocs) && m.kycDocs.length > 0;
  return KYC_DOCS.filter((def) => keys.includes(def.key)).map((def) => {
    const rec = (m.kycDocs || []).find((x) => x.key === def.key || x.field === def.key);
    const defaultStatus = !hasDocRecords && legacyAlreadyApproved ? 'approved' : 'pending';
    return {
      key: def.key,
      who: def.who,
      label: def.label,
      status: rec?.status || defaultStatus,
      reason: rec?.reason || '',
      reviewedAt: rec?.reviewedAt || null,
      reviewedByCode: rec?.reviewedByCode || '',
      resubmitted: Boolean(rec?.resubmittedAt),
    };
  });
}

// Pending as long as anything is still waiting for a decision (e.g. 8 approved, 2 re-uploaded pending).
// Only when nothing is pending: rejected if any document was rejected, otherwise approved.
function kycStatusOf(docs, legacyAlreadyApproved = false) {
  if (!docs.length) return legacyAlreadyApproved ? 'approved' : 'none';
  if (docs.some((d) => d.status === 'pending')) return 'pending';
  if (docs.some((d) => d.status === 'rejected')) return 'rejected';
  return 'approved';
}

// KYC state of one person's documents: 'none' when nothing was uploaded for them.
const partyState = (docs, who) => {
  const list = docs.filter((d) => d.who === who);
  if (!list.length) return { status: 'none', total: 0, approved: 0, rejected: 0, pending: 0, hasPending: false, hasRejected: false };
  const n = (st) => list.filter((d) => d.status === st).length;
  return {
    status: kycStatusOf(list),
    total: list.length,
    approved: n('approved'),
    rejected: n('rejected'),
    pending: n('pending'),
    hasPending: n('pending') > 0,
    hasRejected: n('rejected') > 0,
  };
};

const isLegacyKycApproved = (m) => Boolean(
  (m.isKycApproved || m.kycVerified) &&
  !m.kycPending &&
  !m.kycRejected &&
  (!Array.isArray(m.kycDocs) || m.kycDocs.length === 0)
);

const kycSummary = (m, keys, realSet = null) => {
  const legacyAlreadyApproved = isLegacyKycApproved(m);
  const sameNom = Boolean(m.nominee?.sameAsGuarantor);
  // Only include documents that were actually uploaded (non-empty, non-placeholder, and not redundant nominee when sameAsGuarantor).
  const isAllowedKey = (k) => {
    if (sameNom && String(k).startsWith('nominee.')) return false;
    if (realSet instanceof Set) return realSet.has(k);
    return true;
  };
  let effectiveKeys = (Array.isArray(keys) && keys.length)
    ? keys.filter(isAllowedKey)
    : (Array.isArray(m.kycKeys) && m.kycKeys.length)
      ? m.kycKeys.filter(isAllowedKey)
      : (Array.isArray(m.kycDocs) && m.kycDocs.length)
        ? m.kycDocs.map((d) => d.key).filter(isAllowedKey)
        : [];
  if (realSet instanceof Set && realSet.size > 0 && effectiveKeys.length === 0) {
    effectiveKeys = KYC_DOCS.map((d) => d.key).filter((k) => realSet.has(k) && !(sameNom && k.startsWith('nominee.')));
  }

  const docs = docStates(m, effectiveKeys, legacyAlreadyApproved);
  const count = (st) => docs.filter((d) => d.status === st).length;
  const parties = {
    member: partyState(docs, 'Member'),
    guarantor: partyState(docs, 'Guarantor'),
    nominee: partyState(docs, 'Nominee'),
  };
  // A nominee copied from the guarantor is covered by the guarantor's review.
  if (sameNom) parties.nominee = { status: 'same', total: 0, approved: 0, rejected: 0, pending: 0, hasPending: false, hasRejected: false };
  const changes = (m.guarantorHistory || []).map((h) => h.replacedAt).filter(Boolean);

  const hasPendingDocs = count('pending') > 0;
  const hasRejectedDocs = count('rejected') > 0 || (docs.length > 0 && Boolean(m.kycRejected));
  const overallStatus = kycStatusOf(docs, legacyAlreadyApproved);

  return {
    isBlocked: Boolean(m.isBlocked),
    guarantorChangedAt: changes.length ? new Date(Math.max(...changes.map((d) => new Date(d).getTime()))) : null,
    parties,
    id: m._id,
    code: m.code,
    formId: m.formId,
    name: m.name,
    mobile: m.mobile,
    branch: m.branch?._id ? { id: m.branch._id, code: m.branch.code, name: m.branch.name } : null,
    submittedAt: m.createdAt,
    status: overallStatus,
    hasPending: hasPendingDocs,
    hasRejected: hasRejectedDocs,
    total: docs.length,
    approved: legacyAlreadyApproved && count('approved') === 0 && docs.length > 0 ? docs.length : count('approved'),
    rejected: count('rejected'),
    pending: count('pending'),
  };
};

const KYC_PROJECTION = '+aadhaarPhoto +aadhaarBackPhoto +panPhoto +voterPhoto +passbookPhoto +memberPhoto +signaturePhoto';

/** Checks in MongoDB which KYC photo fields hold real non-placeholder images without transferring base64 strings. */
async function realUploadedKeyMap(memberIds) {
  if (!memberIds.length || typeof Member.aggregate !== 'function') return null;
  const project = { _id: 1 };
  for (const d of KYC_DOCS) {
    const fieldRef = `$${d.key}`;
    project[d.key.replace(/\./g, '__')] = {
      $gt: [{ $strLenCP: { $ifNull: [fieldRef, ''] } }, 180],
    };
  }
  const rows = await Member.aggregate([
    { $match: { _id: { $in: memberIds } } },
    { $project: project },
  ]).catch(() => null);
  if (!Array.isArray(rows)) return null;
  const map = new Map();
  for (const r of rows) {
    const set = new Set();
    for (const d of KYC_DOCS) {
      if (r[d.key.replace(/\./g, '__')]) set.add(d.key);
    }
    map.set(String(r._id), set);
  }
  return map;
}

/** Date-wise queue of members whose documents need approval. */
export async function listKyc(req, res) {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 25 });
  const filter = { isDeleted: false, ...branchFilter(req.user) };
  if (mongoose.isValidObjectId(req.query.branch)) filter.branch = req.query.branch;
  const from = parseDateOnly(asString(req.query.from));
  const to = parseDateOnly(asString(req.query.to));
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = from;
    if (to) filter.createdAt.$lt = new Date(to.getTime() + 24 * 3600 * 1000);
  }
  const search = memberSearchFilter(req.query.q);
  if (search) Object.assign(filter, search);
  const status = asString(req.query.status);

  // Status is derived from the documents, so it is applied after loading (member sets are branch-sized).
  const all = await Member.find(filter)
    .select('name code formId mobile branch createdAt kycKeys kycDocs nominee.sameAsGuarantor guarantorHistory.replacedAt isBlocked isKycApproved kycPending kycRejected legacyImport joiningApproval kycVerified')
    .populate(POPULATE)
    .sort({ createdAt: -1 });

  const candidateIds = all
    .filter((m) => (m.kycKeys?.length || m.kycDocs?.length || m.kycPending || m.kycRejected || m.isKycApproved))
    .map((m) => m._id);
  const realMap = await realUploadedKeyMap(candidateIds);

  let rows = all.map((m) => {
    const rSet = realMap ? (realMap.get(String(m._id)) || new Set()) : null;
    return kycSummary(m, null, rSet);
  });
  if (!req.query.q) {
    rows = rows.filter((r) => r.total > 0);
  }
  const counts = {
    pending: rows.filter((r) => r.total > 0 && r.hasPending).length,
    rejected: rows.filter((r) => r.total > 0 && r.hasRejected).length,
    approved: rows.filter((r) => r.status === 'approved' && r.total > 0).length,
  };
  const matches = (r, st) => (st === 'pending' ? (r.total > 0 && r.hasPending) : st === 'rejected' ? (r.total > 0 && r.hasRejected) : (r.total > 0 && r.status === 'approved'));
  // Optionally look at one person only: borrower (member), guarantor or nominee.
  const party = asString(req.query.party);
  if (['member', 'guarantor', 'nominee'].includes(party)) {
    rows = rows.filter((r) => ['pending', 'rejected', 'approved'].includes(r.parties[party].status));
    if (['pending', 'rejected', 'approved'].includes(status)) {
      rows = rows.filter((r) => {
        const p = r.parties[party];
        return status === 'pending' ? p.hasPending : status === 'rejected' ? p.hasRejected : p.status === 'approved';
      });
    }
  } else if (['pending', 'rejected', 'approved'].includes(status)) rows = rows.filter((r) => matches(r, status));
  const total = rows.length;
  res.json({
    items: rows.slice(skip, skip + limit),
    counts,
    page,
    limit,
    total,
    totalPages: Math.max(Math.ceil(total / limit), 1),
  });
}

/** All documents of one member (with images) and their review state. */
export async function getKyc(req, res) {
  const m = await loadMemberFor(req);
  const full = await Member.findById(m._id).select(`${KYC_PROJECTION} ${PARTY_PHOTOS}`).populate(POPULATE);
  const keys = KYC_DOCS.filter((d) => isRealUploadedDoc(pathOf(full, d.key)) && !(d.key.startsWith('nominee.') && full.nominee?.sameAsGuarantor)).map((d) => d.key);
  const docs = docStates(full, keys, isLegacyKycApproved(full)).map((d) => ({ ...d, image: pathOf(full, d.key) }));
  const fullView = MANAGERS.includes(req.user.role);
  res.json({
    member: {
      ...kycSummary(full, keys),
      guarantor: full.guarantor?.name || '',
      nominee: full.nominee?.name || '',
      aadhaar: fullView ? full.aadhaar : maskAadhaar(full.aadhaar),
      pan: full.pan ? (fullView ? full.pan : maskPan(full.pan)) : '',
      panVerified: Boolean(full.panVerifiedAt),
      panHolderName: full.panHolderName || '',
      panFromAadhaar: Boolean(full.panFromAadhaar),
      voterId: full.voterId || '',
      voterVerified: Boolean(full.voterVerifiedAt),
      voterDetails: full.voterDetails || null,
      bankName: full.bankName || '',
      ifsc: full.ifsc || '',
      accountNumber: fullView ? full.accountNumber : (full.accountNumber ? `XXXXX${full.accountNumber.slice(-4)}` : ''),
      accountVerified: Boolean(full.accountVerifiedAt),
      accountHolderName: full.accountHolderName || '',
      bankVerifiedDetails: full.bankVerifiedDetails || null,
      aadhaarVerified: Boolean(full.aadhaarVerifiedAt),
      aadhaarDetails: full.aadhaarDetails || null,
      guarantorDetails: presentPerson(full.guarantor, fullView),
      nomineeDetails: presentPerson(full.nominee, fullView),
    },
    documents: docs,
  });
}

/** Approve or reject one document (rejection needs a reason). */
export async function reviewKyc(req, res) {
  const m = await loadMemberFor(req);
  assertNotBlocked(m);
  const action = asString(req.body?.action);
  if (action === 'approve_all') {
    const full = await Member.findById(m._id).select(`${KYC_PROJECTION} ${PARTY_PHOTOS}`);
    const keys = KYC_DOCS.filter((d) => isRealUploadedDoc(pathOf(full, d.key)) && !(d.key.startsWith('nominee.') && full.nominee?.sameAsGuarantor)).map((d) => d.key);
    const code = await staffId(req.user);
    const now = new Date();
    const existing = new Map((m.kycDocs || []).map((d) => [d.key, d]));
    for (const k of keys) {
      const cur = existing.get(k);
      if (cur?.status !== 'approved' && cur?.status !== 'rejected') {
        existing.set(k, { key: k, status: 'approved', reason: '', reviewedAt: now, reviewedBy: req.user._id, reviewedByCode: code });
      }
    }
    m.kycDocs = Array.from(existing.values());
    m.kycKeys = keys;
    const allApproved = keys.length > 0 && keys.every((k) => existing.get(k)?.status === 'approved');
    m.isKycApproved = allApproved;
    await m.save();
    await audit(req, { action: 'kyc.approve_all', entity: 'Member', entityId: m._id, after: { code: m.code } });
    return res.json({ message: 'All pending documents approved' });
  }

  const key = asString(req.body?.key);
  const reason = asString(req.body?.reason);
  if (!KYC_KEYS.has(key)) throw new HttpError(422, 'Unknown document');
  if (!['approve', 'reject'].includes(action)) throw new HttpError(422, 'Choose approve or reject');
  if (action === 'reject' && (reason.length < 3 || reason.length > 200)) {
    throw new HttpError(422, 'Enter the reason for rejection (3–200 characters)', { reason: 'Enter the reason for rejection' });
  }
  const full = await Member.findById(m._id).select(`${KYC_PROJECTION} ${PARTY_PHOTOS}`);
  if (!isRealUploadedDoc(pathOf(full, key))) throw new HttpError(409, 'This document has not been uploaded');

  const rec = { key, status: action === 'approve' ? 'approved' : 'rejected', reason: action === 'reject' ? reason : '', reviewedAt: new Date(), reviewedBy: req.user._id, reviewedByCode: await staffId(req.user) };
  const list = (m.kycDocs || []).filter((x) => x.key !== key);
  m.kycDocs = [...list, rec];
  const reviewKeys = KYC_DOCS.filter((d) => isRealUploadedDoc(pathOf(full, d.key)) && !(d.key.startsWith('nominee.') && full.nominee?.sameAsGuarantor)).map((d) => d.key);
  m.kycKeys = reviewKeys;
  if (action === 'reject') {
    m.kycRejected = true;
    m.isKycApproved = false;
  } else {
    m.isKycApproved = reviewKeys.length > 0 && reviewKeys.every((k) => m.kycDocs.some((d) => d.key === k && d.status === 'approved'));
  }
  await m.save();
  await audit(req, { action: `kyc.${action}`, entity: 'Member', entityId: m._id, after: { code: m.code, document: key, reason: rec.reason } });

  // Point 22 & 23: Dispatch Push/In-App Notification to staff who registered the member and branch staff
  if (action === 'reject') {
    (async () => {
      try {
        const recipients = new Set();
        if (m.createdBy) recipients.add(String(m.createdBy));
        if (m.joiningApproval?.submittedBy) recipients.add(String(m.joiningApproval.submittedBy));
        if (m.employeeCode) {
          const emp = await Employee.findOne({ employeeCode: new RegExp(`^${m.employeeCode}$`, 'i'), isDeleted: false });
          if (emp?.user) {
            recipients.add(String(emp.user));
          } else if (emp) {
            const u = await User.findOne({ employeeCode: new RegExp(`^${emp.employeeCode}$`, 'i') });
            if (u?._id) recipients.add(String(u._id));
          }
        }
        if (m.branch) {
          const bStaff = await Employee.find({ branch: m.branch, isDeleted: false }).select('user');
          for (const s of bStaff) {
            if (s.user) recipients.add(String(s.user));
          }
        }
        for (const uid of recipients) {
          await UserNotification.create({
            user: uid,
            title: `⚠️ KYC Document Rejected: ${m.name} (${m.code})`,
            message: `KYC document (${key}) for member ${m.code} (${m.name}) was rejected: "${reason}". Please re-upload from Employee KYC section.`,
            data: { memberId: m._id, memberCode: m.code, key, type: 'kyc_rejected' },
          }).catch(() => {});
        }
        if (m.branch) {
          await Notification.create({
            title: `⚠️ KYC Rejected: ${m.name} (${m.code})`,
            message: `KYC document (${key}) for member ${m.name} (${m.code}) was rejected: "${reason}". Please review and re-upload.`,
            audience: 'branch_staff',
            branch: m.branch,
            inApp: true,
            createdByCode: req.user?.employeeCode || 'ADMIN',
          }).catch(() => {});
        }
      } catch (err) {
        console.error('[reviewKyc] Notification dispatch error:', err.message);
      }
    })();
  }

  res.json({ message: action === 'approve' ? 'Document approved' : 'Document rejected' });
}

/** Replaces a rejected document; it goes back to pending. */
export async function reuploadKyc(req, res) {
  const m = await loadMemberFor(req);
  assertNotBlocked(m);
  const key = asString(req.body?.key);
  if (!KYC_KEYS.has(key)) throw new HttpError(422, 'Unknown document');
  if (!(m.kycKeys || []).includes(key)) throw new HttpError(409, 'This document has not been uploaded');
  const rec = (m.kycDocs || []).find((x) => x.key === key);
  // An approved document is final: it is never uploaded again. Only rejected documents are re-uploaded.
  if (rec?.status === 'approved') throw new HttpError(409, 'This document is already approved and cannot be uploaded again.');
  // The branch can only upload a document again after it was rejected. Replacing a document that is
  // pending or approved is for an admin only.
  if (rec?.status !== 'rejected' && !isAdmin(req.user)) {
    throw new HttpError(403, rec?.status === 'approved'
      ? 'This document is already approved. Only an admin can replace it.'
      : 'Only a rejected document can be uploaded again. Replacing a photo is for an admin only.');
  }
  const v = createValidator();
  const image = readImage(req.body?.image, 'image', 'Document', v, { required: true });
  v.throwIfAny();

  m.set(key, image);
  const resubmitted = new Date();
  m.kycDocs = (m.kycDocs || []).filter((x) => x.key !== key);
  m.kycDocs.push({ key, status: 'pending', resubmittedAt: resubmitted });
  m.isKycApproved = false;
  m.updatedBy = req.user._id;
  await m.save();
  await audit(req, { action: 'kyc.reupload', entity: 'Member', entityId: m._id, after: { code: m.code, document: key, previous: rec?.status || 'pending' } });
  res.json({ message: 'Document uploaded again and sent for approval' });
}

// ---- block / unblock ---------------------------------------------------------------------------------
/** Blocks or unblocks a borrower. A reason is required and every change is kept in the member's history. */
export async function setBlocked(req, res) {
  const adminUser = isAdmin(req.user);
  const decision = asString(req.body?.decision);
  const actionInput = asString(req.body?.action);
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Member not found');
  const allowCrossBranch =
    adminUser ||
    actionInput === 'unblock' ||
    ['branch_approve', 'branch_reject'].includes(decision);
  const m = await Member.findOne({
    _id: req.params.id,
    isDeleted: false,
    ...(allowCrossBranch ? {} : branchFilter(req.user)),
  });
  if (!m) throw new HttpError(404, 'Member not found');

  if (decision === 'branch_approve' || decision === 'branch_reject') {
    if (m.blockRequest?.status !== 'awaiting_branch') {
      throw new HttpError(409, 'No request awaiting branch approval for this member');
    }
    const targetBranchId = m.blockRequest.requestedBranch || m.branch;
    if (!adminUser) {
      const allowedBranches = (req.user.branches || []).map(branchIdOf);
      if (!allowedBranches.includes(String(targetBranchId))) {
        throw new HttpError(403, 'Only the concerned branch or Admin can approve/reject this request');
      }
    }
    const reqReason = m.blockRequest.reason || 'Approved unblock request';
    if (decision === 'branch_reject') {
      const reason = asString(req.body?.reason);
      if (reason.length < 3 || reason.length > 200) {
        throw new HttpError(422, 'Please correct the highlighted fields', { reason: 'Enter the reason (3–200 characters)' });
      }
      m.blockRequest.status = 'rejected';
      m.blockRequest.rejectReason = reason;
      m.blockRequest.decidedAt = new Date();
      m.blockRequest.decidedBy = req.user._id;
      m.blockRequest.decidedByCode = await staffId(req.user);
      m.updatedBy = req.user._id;
      await m.save();
      await audit(req, { action: 'member.unblockBranchReject', entity: 'Member', entityId: m._id, after: { code: m.code, reason } });
      return res.json({ message: 'Branch rejected the unblock request', isBlocked: m.isBlocked });
    }

    const amountPaise = m.blockRequest.securityAmountPaise || 0;
    const byCode = await staffId(req.user);
    if (amountPaise > 0) {
      const cashEntry = await CashEntry.create({
        branch: targetBranchId,
        date: startOfToday(),
        side: 'receive',
        category: 'security_amount',
        amountPaise,
        mode: 'cash',
        remark: `Security deposit on unblock — ${m.code} (${m.name})`,
        enteredByCode: byCode,
        createdBy: req.user._id,
      });
      m.unblockSecurityCredits.push({
        amountPaise,
        branch: targetBranchId,
        branchName: m.blockRequest.requestedBranchName || '',
        cashEntry: cashEntry._id,
        creditedAt: new Date(),
        creditedBy: req.user._id,
        creditedByCode: byCode,
        requestedByCode: m.blockRequest.requestedByCode || '',
        approvedByAdminCode: m.blockRequest.adminDecidedByCode || '',
      });
    }
    m.isBlocked = false;
    m.blockHistory.push({
      action: 'unblock',
      reason: `${reqReason}${m.blockRequest.requestedByCode ? ` (Requested by ${m.blockRequest.requestedByCode})` : ''}${amountPaise > 0 ? ` | Security ₹${(amountPaise / 100).toLocaleString('en-IN')} credited & Cashbook updated` : ''}`,
      at: new Date(),
      by: req.user._id,
      byCode,
    });
    m.blockRequest = undefined;
    m.updatedBy = req.user._id;
    await m.save();
    await audit(req, {
      action: 'member.unblock',
      entity: 'Member',
      entityId: m._id,
      after: { code: m.code, securityAmount: amountPaise / 100, branch: String(targetBranchId), byCode },
    });
    return res.json({
      message: amountPaise > 0
        ? `Member unblocked, ₹${(amountPaise / 100).toLocaleString('en-IN')} security credited & Cashbook updated`
        : 'Member unblocked',
      isBlocked: m.isBlocked,
    });
  }

  if (decision === 'approve' || decision === 'reject') {
    if (!adminUser) throw new HttpError(403, 'Only Admin can approve or reject block/unblock requests');
    if (m.blockRequest?.status !== 'pending') throw new HttpError(409, 'No pending block/unblock request for this member');
    const reqAction = m.blockRequest.action;
    const reqReason = m.blockRequest.reason || 'Approved request';
    if (decision === 'reject') {
      const reason = asString(req.body?.reason);
      if (reason.length < 3 || reason.length > 200) {
        throw new HttpError(422, 'Please correct the highlighted fields', { reason: 'Enter the reason (3–200 characters)' });
      }
      m.blockRequest.status = 'rejected';
      m.blockRequest.rejectReason = reason;
      m.blockRequest.decidedAt = new Date();
      m.blockRequest.decidedBy = req.user._id;
      m.blockRequest.decidedByCode = await staffId(req.user);
      m.updatedBy = req.user._id;
      await m.save();
      await audit(req, { action: 'member.blockRequestReject', entity: 'Member', entityId: m._id, after: { code: m.code, action: reqAction, reason } });
      return res.json({ message: 'Request rejected', isBlocked: m.isBlocked });
    }
    if (reqAction === 'block' && m.isBlocked) throw new HttpError(409, 'This member is already blocked');
    if (reqAction === 'unblock' && !m.isBlocked) throw new HttpError(409, 'This member is not blocked');

    if (reqAction === 'unblock') {
      const rawSec = req.body?.securityAmount;
      const securityPaise = rawSec !== undefined && rawSec !== '' && rawSec !== null
        ? toMinor(typeof rawSec === 'number' ? String(rawSec) : asString(rawSec))
        : 0;
      if (securityPaise === null || securityPaise < 0) {
        throw new HttpError(422, 'Please correct the highlighted fields', { securityAmount: 'Enter a valid security amount (0 or more)' });
      }
      if (securityPaise > 0) {
        m.blockRequest.status = 'awaiting_branch';
        m.blockRequest.securityAmountPaise = securityPaise;
        m.blockRequest.adminDecidedAt = new Date();
        m.blockRequest.adminDecidedBy = req.user._id;
        m.blockRequest.adminDecidedByCode = await staffId(req.user);
        m.updatedBy = req.user._id;
        await m.save();
        await audit(req, {
          action: 'member.unblockSentToBranch',
          entity: 'Member',
          entityId: m._id,
          after: { code: m.code, securityAmount: securityPaise / 100, branch: m.blockRequest.requestedBranchName || String(m.blockRequest.requestedBranch || m.branch) },
        });
        return res.json({
          message: `Security ₹${(securityPaise / 100).toLocaleString('en-IN')} saved and sent to branch for approval`,
          isBlocked: m.isBlocked,
        });
      }
    }

    m.isBlocked = reqAction === 'block';
    m.blockHistory.push({
      action: reqAction,
      reason: `${reqReason}${m.blockRequest.requestedByCode ? ` (Requested by ${m.blockRequest.requestedByCode})` : ''}`,
      at: new Date(),
      by: req.user._id,
      byCode: await staffId(req.user),
    });
    m.blockRequest = undefined;
    m.updatedBy = req.user._id;
    await m.save();
    await audit(req, { action: `member.${reqAction}`, entity: 'Member', entityId: m._id, after: { code: m.code, reason: reqReason } });
    return res.json({ message: reqAction === 'block' ? 'Member blocked' : 'Member unblocked', isBlocked: m.isBlocked });
  }

  const action = actionInput;
  const reason = asString(req.body?.reason);
  if (!['block', 'unblock'].includes(action)) throw new HttpError(422, 'Choose block or unblock');
  if (reason.length < 3 || reason.length > 200) {
    throw new HttpError(422, 'Please correct the highlighted fields', { reason: 'Enter the reason (3–200 characters)' });
  }
  if (action === 'block' && m.isBlocked) throw new HttpError(409, 'This member is already blocked');
  if (action === 'unblock' && !m.isBlocked) throw new HttpError(409, 'This member is not blocked');

  // Non-admin branch users raise a request for Admin approval
  if (!adminUser || req.body?.request === true) {
    const byCode = await staffId(req.user);
    const reqBranchId = branchIdOf(req.user.branches?.[0]) || m.branch;
    const reqBranchDoc = reqBranchId ? await Branch.findById(reqBranchId).select('name code').lean() : null;
    m.blockRequest = {
      action,
      reason,
      status: 'pending',
      requestedAt: new Date(),
      requestedBy: req.user._id,
      requestedByCode: byCode,
      requestedBranch: reqBranchId,
      requestedBranchName: reqBranchDoc?.name || '',
    };
    m.updatedBy = req.user._id;
    await m.save();
    await audit(req, { action: `member.${action}Request`, entity: 'Member', entityId: m._id, after: { code: m.code, reason, byCode, branch: reqBranchDoc?.name || '' } });
    return res.json({
      requested: true,
      message: `${action === 'block' ? 'Block' : 'Unblock'} request sent to Head Office Admin for approval`,
      blockRequest: m.blockRequest,
      isBlocked: m.isBlocked,
    });
  }

  m.isBlocked = action === 'block';
  m.blockHistory.push({ action, reason, at: new Date(), by: req.user._id, byCode: await staffId(req.user) });
  m.blockRequest = undefined;
  m.updatedBy = req.user._id;
  await m.save();
  await audit(req, { action: `member.${action}`, entity: 'Member', entityId: m._id, after: { code: m.code, reason } });
  res.json({ message: action === 'block' ? 'Member blocked' : 'Member unblocked', isBlocked: m.isBlocked });
}

export async function revertUnblockCredit(req, res) {
  if (!isAdmin(req.user)) throw new HttpError(403, 'Only Admin can delete/revert an unblock security credit');
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Member not found');
  const m = await Member.findOne({ _id: req.params.id, isDeleted: false });
  if (!m) throw new HttpError(404, 'Member not found');
  const credit = (m.unblockSecurityCredits || []).id(req.params.creditId);
  if (!credit || credit.isDeleted) throw new HttpError(404, 'Unblock security credit not found or already reverted');

  const byCode = await staffId(req.user);
  credit.isDeleted = true;
  credit.deletedAt = new Date();
  credit.deletedBy = req.user._id;
  credit.deletedByCode = byCode;
  if (credit.cashEntry) {
    await CashEntry.updateOne({ _id: credit.cashEntry }, { $set: { isDeleted: true } });
  }
  m.isBlocked = true;
  m.blockHistory.push({
    action: 'block',
    reason: `Unblock & security deposit ₹${((credit.amountPaise || 0) / 100).toLocaleString('en-IN')} deleted/reverted by Admin (member declined loan)`,
    at: new Date(),
    by: req.user._id,
    byCode,
  });
  m.updatedBy = req.user._id;
  await m.save();
  await audit(req, {
    action: 'member.unblockReverted',
    entity: 'Member',
    entityId: m._id,
    after: { code: m.code, amount: (credit.amountPaise || 0) / 100, byCode },
  });
  res.json({ message: 'Unblock & security credit deleted. Member is blocked again and Cashbook entry removed.', isBlocked: m.isBlocked });
}

// ---- borrower synopsis (A to Z) --------------------------------------------------------------------------
const TIMELINE_LABELS = {
  'member.create': 'Borrower registered',
  'member.guarantorAdded': 'Guarantor added',
  'member.guarantorUpdated': 'Guarantor updated',
  'member.guarantorChanged': 'Guarantor changed',
  'member.nomineeAdded': 'Nominee added',
  'member.nomineeUpdated': 'Nominee updated',
  'member.update': 'Details edited by admin',
  'member.block': 'Member blocked',
  'member.unblock': 'Member unblocked',
  'kyc.approve': 'Document approved',
  'kyc.reject': 'Document rejected',
  'kyc.reupload': 'Document uploaded again',
  'loanRequisition.create': 'Loan requisition made',
  'loanRequisition.topUp': 'Product loan added to a group loan',
};

async function memberGroups(memberId) {
  const groups = await Group.find({ 'members.member': memberId, isDeleted: false })
    .populate('members.addedBy', 'name employeeCode')
    .sort({ createdAt: -1 });
  return groups.map((g, idx) => {
    const row = g.members.find((x) => String(x.member) === String(memberId));
    const isCurrent = idx === 0 && g.isActive;
    return {
      id: g._id,
      code: g.code,
      name: g.name,
      leaderName: g.leaderName,
      isActive: isCurrent,
      isCurrent,
      statusLabel: isCurrent ? 'Active (Current)' : 'Previous / Transferred',
      memberCount: g.members.length,
      addedAt: row?.addedAt || null,
      addedBy: row?.addedBy ? { name: row.addedBy.name, employeeCode: row.addedBy.employeeCode || '' } : null,
    };
  });
}

/** Everything about one member in one response: profile, documents, KYC, guarantor, nominee, history, activity. */
export async function synopsis(req, res) {
  const id = mongoose.isValidObjectId(req.params.id) ? req.params.id : null;
  const userBranchIds = userBranchObjectIds(req.user);
  const scope = isAdmin(req.user)
    ? {}
    : {
        $or: [
          branchFilter(req.user),
          { isBlocked: true },
          ...(userBranchIds.length ? [{ 'blockRequest.requestedBranch': { $in: userBranchIds } }] : []),
        ],
      };
  const m = await Member.findOne({ _id: id, isDeleted: false, ...scope })
    .select(`${KYC_PROJECTION} ${PARTY_PHOTOS} ${HISTORY_PHOTOS}`)
    .populate(POPULATE);
  if (!m) throw new HttpError(404, 'Member not found');

  const keys = KYC_DOCS.filter((d) => pathOf(m, d.key) && !(d.key.startsWith('nominee.') && m.nominee?.sameAsGuarantor)).map((d) => d.key);
  const docs = docStates(m, keys);
  const kyc = kycSummary(m, keys);

  const logs = await AuditLog.find({ entity: 'Member', entityId: String(m._id) }).sort({ createdAt: -1 }).limit(100);
  // Loan requisitions of the member are part of the activity too.
  const loanIds = (await LoanRequisition.find({ isDeleted: false, $or: [{ member: m._id }, { members: m._id }] }).select('_id')).map((x) => String(x._id));
  const loanLogs = loanIds.length ? await AuditLog.find({ entity: 'LoanRequisition', entityId: { $in: loanIds } }).sort({ createdAt: -1 }).limit(100) : [];
  const timeline = [...logs, ...loanLogs]
    .sort((x, y) => y.createdAt - x.createdAt)
    .filter((l) => TIMELINE_LABELS[l.action])
    .map((l) => {
      const a = l.after || {};
      const detail = [
        a.document ? `Document: ${a.document}` : '',
        a.formId ? `Form ${a.formId}${a.scheme ? ` · ${a.scheme}` : ''}${a.amount ? ` · ₹${a.amount}` : ''}` : '',
        a.reason ? `Reason: ${a.reason}` : '',
        Array.isArray(a.changed) && a.changed.length ? `Changed: ${a.changed.join(', ')}` : '',
      ].filter(Boolean).join(' · ');
      return { at: l.createdAt, label: TIMELINE_LABELS[l.action], by: l.actorEmail || '', detail };
    });

  const base = present(m, req.user, { detail: true });
  // Every loan requisition of the member (own loans, product loans, and the group loans the member is part of).
  const reqs = await LoanRequisition.find({ isDeleted: false, $or: [{ member: m._id }, { members: m._id }] })
    .select('+business.shopPhoto +business.shopPhotos +business.shopOwnerPhoto +business.voterCardPhoto +business.guarantorBusinessHomePhotos +business.guarantorStandingPhoto +business.guarantorStaffSelfie +business.agreement +business.bankStatement +business.itr +business.udyamCertificate +formFrontPhoto +formBackPhoto +memberForms.front +memberForms.back +visitVerification.photos +supervisorVerification.businessHomePhotos +supervisorVerification.customerPhoto +supervisorVerification.selfiePhoto +supervisorVerification.guarantorBusinessHomePhotos +supervisorVerification.guarantorPhoto +supervisorVerification.guarantorSelfiePhoto')
    .sort({ createdAt: -1 });
  // the Loan ID is given when the loan is paid out; until then the loan has only its form ID
  const paidRows = await LoanPayment.find({
    $or: [
      ...(reqs.length ? [{ requisition: { $in: reqs.map((r) => r._id) } }] : []),
      { 'lines.member': m._id },
    ],
    status: 'paid',
  }).select('_id requisition loanId receiptNo').lean();
  const paidByReq = new Map(paidRows.filter((p) => p.requisition).map((p) => [String(p.requisition), p]));
  const loans = reqs.map((r) => {
    const mine = (r.additionalProducts || []).filter((a) => String(a.member) === String(m._id));
    const mineForms = (r.memberForms || []).filter((f) => String(f.member) === String(m._id));
    const payRow = paidByReq.get(String(r._id));
    return {
      id: r._id,
      paymentId: payRow?._id || '',
      receiptNo: payRow?.receiptNo || '',
      loanId: payRow?.loanId || '',
      formId: r.formId,
      kind: r.kind || 'personal',
      loanDate: r.loanDate,
      group: r.groupInfo?.code ? `${r.groupInfo.code} — ${r.groupInfo.name}` : '',
      scheme: `${r.schemeCode || ''} ${r.schemeName || ''}`.trim(),
      amount: r.amountPaise / 100,
      cash: r.cashPaise === undefined || r.cashPaise === null ? null : r.cashPaise / 100,
      mode: r.mode,
      term: r.term,
      emi: r.installmentPaise / 100,
      totalPayable: r.totalPayablePaise === undefined ? null : r.totalPayablePaise / 100,
      product: r.product?.name ? `${r.product.name} × ${r.product.quantity}` : '',
      productLoans: mine.map((a) => ({ product: `${a.product?.name} × ${a.product?.quantity}`, value: a.valuePaise / 100, emi: a.installmentPaise / 100 })),
      status: r.status,
      employeeCode: r.employeeCode,
      formFrontPhoto: r.formFrontPhoto || null,
      formBackPhoto: r.formBackPhoto || null,
      memberForms: mineForms.map((f) => ({ memberCode: f.memberCode, front: f.front || null, back: f.back || null, topUp: Boolean(f.topUp) })),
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
      civilCheck: r.civilCheck?.score ? r.civilCheck : null,
      verification: r.verification || null,
      business: r.business ? {
        loanType: r.business.loanType,
        businessName: r.business.businessName || '',
        gstNumber: r.business.gstNumber || '',
        voterCardNumber: r.business.voterCardNumber || '',
        voterCardPhoto: r.business.voterCardPhoto || null,
        shopOwnerPhoto: r.business.shopOwnerPhoto || null,
        shopPhotos: (r.business.shopPhotos && r.business.shopPhotos.length ? r.business.shopPhotos : r.business.shopPhoto ? [r.business.shopPhoto] : []),
        guarantorBusinessHomePhotos: r.business.guarantorBusinessHomePhotos || [],
        guarantorStandingPhoto: r.business.guarantorStandingPhoto || null,
        guarantorStaffSelfie: r.business.guarantorStaffSelfie || null,
        agreement: r.business.agreement || null,
        bankStatement: r.business.bankStatement || null,
        itr: r.business.itr || null,
        udyamCertificate: r.business.udyamCertificate || null,
      } : null,
      supervisorVerification: r.supervisorVerification && (r.supervisorVerification.status === 'verified' || r.supervisorVerification.valueAmountPaise) ? {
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
    };
  });
  // the groups the member was moved between (Group Master → Member Group Transfer)
  const groupTransfers = (await EmployeeTransfer.find({ type: 'member', 'items.id': String(m._id) }).sort({ createdAt: -1 }).limit(50)).map((t) => ({
    id: t._id, at: t.createdAt, from: t.fromGroup, to: t.toGroup, by: t.byName || '', loans: t.items.find((i) => i.id === String(m._id))?.loans || [],
  }));
  const civilRows = await CivilCheck.find({ member: m._id, isDeleted: false }).sort({ reportDate: -1, createdAt: -1 });
  const civilNames = new Map((await User.find({ employeeCode: { $in: [...new Set(civilRows.map((c) => c.employeeCode).filter(Boolean))] } }).select('name employeeCode')).map((u) => [u.employeeCode, u.name]));
  const civilChecks = civilRows.map((c) => ({
    id: c._id,
    band: c.score >= 750 ? 'Excellent' : c.score >= 700 ? 'Good' : c.score >= 650 ? 'Fair' : 'Poor',
    reportNumber: c.reportNumber || '',
    remark: c.remark || '',
    employeeCode: c.employeeCode || '',
    employeeName: civilNames.get(c.employeeCode) || '',
    recordedAt: c.createdAt,
    score: c.score,
    bureau: c.bureau,
    reportDate: c.reportDate,
  }));
  const pendingPhoneRequest = await PhoneUpdateRequest.findOne({ member: m._id, status: 'pending' }).lean();
  res.json({
    member: base,
    loans,
    groupTransfers,
    civilChecks,
    kyc: { status: kyc.status, total: kyc.total, approved: kyc.approved, rejected: kyc.rejected, pending: kyc.pending, documents: docs },
    blockHistory: (m.blockHistory || [])
      .map((b) => ({ action: b.action, reason: b.reason, at: b.at, byCode: b.byCode || '' }))
      .reverse(),
    phoneHistory: (m.phoneHistory || [])
      .map((h) => ({
        targetType: h.targetType,
        oldNumber: h.oldNumber,
        newNumber: h.newNumber,
        reason: h.reason || '',
        requestedByCode: h.requestedByCode || '',
        requestedAt: h.requestedAt,
        approvedByCode: h.approvedByCode || '',
        approvedAt: h.approvedAt,
      }))
      .reverse(),
    pendingPhoneRequest: pendingPhoneRequest ? {
      id: pendingPhoneRequest._id,
      targetType: pendingPhoneRequest.targetType,
      oldNumber: pendingPhoneRequest.oldNumber,
      newNumber: pendingPhoneRequest.newNumber,
      reason: pendingPhoneRequest.reason,
      requestedByCode: pendingPhoneRequest.requestedByCode,
      createdAt: pendingPhoneRequest.createdAt,
    } : null,
    timeline,
    // Every group the member belongs to, and when (and by whom) the member was added to it.
    groups: await memberGroups(m._id),
    // Every edit an admin made to the member's details, with what changed.
    editHistory: logs
      .filter((l) => l.action === 'member.update')
      .map((l) => ({
        at: l.createdAt,
        by: l.actorEmail || '',
        changes: Array.isArray(l.after?.changes) ? l.after.changes : (l.after?.changed || []).map((f) => ({ field: f, from: '', to: '' })),
      })),
    npaVisitPhotos: await (async () => {
      const npaRows = await NpaVisitPhoto.find({
        $or: [
          { memberCode: new RegExp(`^${String(m.code || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
          { member: m._id },
        ],
      })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();
      const missingNameCodes = [
        ...new Set(
          npaRows
            .filter((p) => !(p.capturedByName || p.employeeName) && (p.capturedByCode || p.employeeCode))
            .map((p) => String(p.capturedByCode || p.employeeCode).trim().toUpperCase())
        ),
      ];
      const staffNameMap = new Map();
      if (missingNameCodes.length) {
        const codeRx = missingNameCodes.map((c) => new RegExp(`^${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'));
        const [emps, users] = await Promise.all([
          Employee.find({ employeeCode: { $in: codeRx }, isDeleted: false }).select('employeeCode name').lean(),
          User.find({ employeeCode: { $in: codeRx } }).select('employeeCode name').lean(),
        ]);
        users.forEach((u) => u.employeeCode && u.name && staffNameMap.set(String(u.employeeCode).toUpperCase(), u.name));
        emps.forEach((e) => e.employeeCode && e.name && staffNameMap.set(String(e.employeeCode).toUpperCase(), e.name));
      }
      return npaRows.map((p) => {
        const code = p.capturedByCode || p.employeeCode || '';
        const name = p.capturedByName || p.employeeName || staffNameMap.get(String(code).trim().toUpperCase()) || '';
        return {
          id: p._id,
          loanId: p.loanId || '',
          photo: p.photo || '',
          visitDate: p.visitDate || '',
          visitTime: p.visitTime || (p.createdAt ? new Date(p.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false }) : ''),
          employeeCode: code,
          employeeName: name,
          remark: p.notes || p.remark || '',
          createdAt: p.createdAt,
        };
      });
    })(),
  });
}

// Employees (with staff IDs) that can be chosen on the forms for a branch.
export async function employeeOptions(req, res) {
  const branch = mongoose.isValidObjectId(req.query.branch) ? req.query.branch : null;
  if (!branch) {
    const branchFilter = isAdmin(req.user) ? {} : { branches: { $in: req.user.branches || [] } };
    const empBranchFilter = isAdmin(req.user) ? {} : { $or: [{ branch: { $in: req.user.branches || [] } }, { supervisedBranches: { $in: req.user.branches || [] } }] };
    const [users, emps] = await Promise.all([
      User.find({
        employeeCode: { $exists: true, $nin: await blockedCodes() },
        ...branchFilter,
        role: { $nin: ['supervisor', 'admin', 'super_admin'] },
        $or: [{ isActive: true }, { legacyImport: true }],
      }).select('name employeeCode role isActive branches').sort({ employeeCode: 1 }).lean(),
      Employee.find({
        isDeleted: false,
        isBlocked: { $ne: true },
        status: { $ne: 'left' },
        isSupervisor: { $ne: true },
        ...empBranchFilter,
      }).populate('designation', 'name').select('name employeeCode designation status isSupervisor branch').sort({ employeeCode: 1 }).lean(),
    ]);

    const isSupervisorDesig = (e) => {
      const dName = e.designation?.name || (typeof e.designation === 'string' ? e.designation : '');
      return Boolean(e.isSupervisor || /supervisor/i.test(dName) || /supervisor/i.test(e.name || ''));
    };

    const map = new Map();
    users.forEach((u) => {
      map.set(String(u.employeeCode).toUpperCase(), {
        code: u.employeeCode,
        name: u.name,
        role: u.role,
        migrated: !u.isActive,
      });
    });
    emps.forEach((e) => {
      if (isSupervisorDesig(e)) return;
      const k = String(e.employeeCode).toUpperCase();
      if (!map.has(k)) {
        map.set(k, {
          code: e.employeeCode,
          name: e.name,
          role: 'field_officer',
          migrated: false,
        });
      }
    });
    const items = [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
    return res.json({ items, me: await staffId(req.user) });
  }
  if (!isAdmin(req.user) && !(req.user.branches || []).some((x) => String(x) === String(branch))) {
    throw new HttpError(403, 'You can only use branches assigned to you');
  }
  // the employees of the branch: User records and Employee (HR) records, plus legacy staff.
  // Supervisors and blocked staff are excluded from loan requisition, approval and payment staff selection.
  const branchDoc = await Branch.findById(branch).select('code name').lean();
  const [users, emps] = await Promise.all([
    User.find({
      employeeCode: { $exists: true, $nin: await blockedCodes() },
      branches: branch,
      role: { $nin: ['supervisor', 'admin', 'super_admin'] },
      $or: [{ isActive: true }, { legacyImport: true }],
    }).select('name employeeCode role isActive').sort({ employeeCode: 1 }).lean(),
    Employee.find({
      isDeleted: false,
      isBlocked: { $ne: true },
      status: { $ne: 'left' },
      isSupervisor: { $ne: true },
      $or: [
        { branch },
        { supervisedBranches: branch },
      ],
    }).populate('designation', 'name').select('name employeeCode designation status isSupervisor branch').sort({ employeeCode: 1 }).lean(),
  ]);

  const isSupervisorDesig = (e) => {
    const dName = e.designation?.name || (typeof e.designation === 'string' ? e.designation : '');
    return Boolean(e.isSupervisor || /supervisor/i.test(dName) || /supervisor/i.test(e.name || ''));
  };

  const map = new Map();
  users.forEach((u) => {
    map.set(String(u.employeeCode).toUpperCase(), {
      code: u.employeeCode,
      name: u.name,
      role: u.role,
      migrated: !u.isActive,
      branchCode: branchDoc?.code || '',
      branchName: branchDoc?.name || '',
    });
  });
  emps.forEach((e) => {
    if (isSupervisorDesig(e)) return;
    const k = String(e.employeeCode).toUpperCase();
    if (!map.has(k)) {
      map.set(k, {
        code: e.employeeCode,
        name: e.name,
        role: 'field_officer',
        migrated: false,
        branchCode: branchDoc?.code || '',
        branchName: branchDoc?.name || '',
      });
    }
  });

  const items = [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
  res.json({
    items,
    me: await staffId(req.user),
  });
}

// ---- lookups used by the registration form ------------------------------------------------------------------
export async function pincodeInfo(req, res) {
  const pin = String(req.params.pin || '');
  if (!PINCODE_RE.test(pin)) throw new HttpError(422, 'Enter a valid 6-digit pincode');
  res.json(await lookupPincode(pin));
}

export async function ifscInfo(req, res) {
  const code = String(req.params.code || '').toUpperCase();
  if (!IFSC_RE.test(code)) throw new HttpError(422, 'Enter a valid IFSC code (e.g. SBIN0001234)');
  res.json(await lookupIfsc(code));
}

// ---- edit all details (admin only) ---------------------------------------------------------------------------
const MEMBER_PHOTOS = [
  ['memberPhoto', 'Member photo', 'memberPhoto'],
  ['signaturePhoto', 'Signature photo', 'signaturePhoto'],
  ['aadhaarPhoto', 'Aadhaar front photo', 'aadhaarPhoto'],
  ['aadhaarBackPhoto', 'Aadhaar back photo', 'aadhaarBackPhoto'],
  ['panPhoto', 'PAN photo', 'panPhoto'],
  ['voterPhoto', 'Voter photo', 'voterPhoto'],
  ['passbookPhoto', 'Bank passbook photo', 'passbookPhoto'],
];

/**
 * Changes any detail of a member. Only an admin may do this (enforced by the route).
 * The code, form ID, branch and joining date never change. A changed mobile number needs a new OTP;
 * replaced photos (or a change of name / Aadhaar) go back to KYC approval.
 */
export async function updateMember(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Member not found');
  const m = await Member.findOne({ _id: req.params.id, isDeleted: false }).select(KYC_PROJECTION);
  if (!m) throw new HttpError(404, 'Member not found');

  const b = req.body || {};
  const v = createValidator();
  const d = readMemberFields(b, v);

  // Photos: whatever is not sent stays as it is.
  const photos = {};
  for (const [key, label] of MEMBER_PHOTOS) {
    const sent = b[key];
    photos[key] = sent === undefined || sent === null || sent === ''
      ? m[key]
      : readImage(sent, key, label, v, { required: false });
  }
  if (d.pan && !photos.panPhoto) v.add('panPhoto', 'PAN photo is required when a PAN is given');
  if (d.aadhaar && m.guarantor?.aadhaar === d.aadhaar) v.add('aadhaar', 'This Aadhaar number belongs to the guarantor');
  v.throwIfAny();

  // A changed mobile number must be verified again.
  let mobileVerifiedAt = m.mobileVerifiedAt;
  let mobileCh = null;
  if (d.mobile !== m.mobile) {
    if (m.mobile && m.mobileVerifiedAt && !isAdmin(req.user)) {
      throw new HttpError(403, 'A verified member mobile number cannot be edited by staff. Once verified, mobile numbers are permanently locked.');
    }
    await assertMobileFree(d.mobile, m._id, v);
    v.throwIfAny();
    mobileCh = await takeVerified(b.mobileChallengeId, req.user, 'member_mobile', d.mobile);
    if (!mobileCh) throw new HttpError(422, 'Please correct the highlighted fields', { mobile: 'Verify the new mobile number with an OTP' });
    mobileVerifiedAt = mobileCh.verifiedAt;
  }

  // Pincode / IFSC / PAN are checked again only when they were changed.
  let pincodeVerified = m.pincodeVerified;
  if (d.pincode !== m.pincode || d.state !== m.state || d.district !== m.district) {
    const pin = await lookupPincode(d.pincode);
    if (pin.status === 'invalid') v.add('pincode', 'This pincode does not exist');
    else if (pin.status === 'ok' && pin.stateKnown && pin.state !== d.state) v.add('state', `Pincode ${d.pincode} belongs to ${pin.state}`);
    checkDistrict(d, pin, v);
    pincodeVerified = pin.status === 'ok';
  }
  let ifscVerified = m.ifscVerified;
  if (d.ifsc !== m.ifsc) {
    const bank = await lookupIfsc(d.ifsc);
    if (bank.status === 'invalid') v.add('ifsc', 'This IFSC code does not exist');
    ifscVerified = bank.status === 'ok';
  }
  v.throwIfAny();

  let panVerifiedAt = m.panVerifiedAt;
  let panHolderName = m.panHolderName;
  if ((d.pan || '') !== (m.pan || '')) {
    const pc = d.pan ? await verifyPan(d.pan, d.name) : { status: 'unavailable' };
    if (pc.status === 'mismatch') throw new HttpError(422, 'Please correct the highlighted fields', { pan: 'The PAN does not belong to this person' });
    panVerifiedAt = pc.status === 'verified' ? new Date() : undefined;
    panHolderName = pc.fullName || pc.name || asString(b.panHolderName) || undefined;
  } else if (asString(b.panHolderName)) {
    panHolderName = asString(b.panHolderName);
  }
  let accountVerifiedAt = m.accountVerifiedAt;
  let accountHolderName = m.accountHolderName;
  let bankVerifiedDetails = m.bankVerifiedDetails;
  if (d.accountNumber !== m.accountNumber || d.ifsc !== m.ifsc) {
    const ac = await verifyBankAccount(d.accountNumber, d.ifsc, d.name);
    if (ac.status === 'mismatch') throw new HttpError(422, 'Please correct the highlighted fields', { accountNumber: 'The account does not match this person' });
    accountVerifiedAt = ac.status === 'verified' ? new Date() : undefined;
    accountHolderName = ac.accountHolderName || asString(b.accountHolderName) || undefined;
    bankVerifiedDetails = ac.data || (b.bankVerifiedDetails && typeof b.bankVerifiedDetails === 'object' ? b.bankVerifiedDetails : undefined);
  } else if (asString(b.accountHolderName)) {
    accountHolderName = asString(b.accountHolderName);
    if (b.bankVerifiedDetails && typeof b.bankVerifiedDetails === 'object') bankVerifiedDetails = b.bankVerifiedDetails;
  }

  // Aadhaar / PAN / the account number stay unique.
  if (d.accountNumber !== m.accountNumber) {
    await assertAccountFree(d.accountNumber, m._id, v);
    v.throwIfAny();
  }
  if (d.aadhaar !== m.aadhaar && (await Member.exists({ aadhaar: d.aadhaar, isDeleted: false, _id: { $ne: m._id } }))) {
    throw new HttpError(409, 'A member with this Aadhaar number already exists', { aadhaar: 'This Aadhaar number is already registered' });
  }
  if (d.pan && d.pan !== m.pan && (await Member.exists({ pan: d.pan, isDeleted: false, _id: { $ne: m._id } }))) {
    throw new HttpError(409, 'A member with this PAN already exists', { pan: 'This PAN is already registered' });
  }

  // What is changing (for the history and for KYC).
  const fields = ['name', 'husbandName', 'dob', 'gender', 'occupation', 'education', 'mobile', 'email', 'address', 'pincode', 'state', 'district', 'area', 'aadhaar', 'pan', 'voterId', 'bankName', 'ifsc', 'accountNumber'];
  const same = (a, c) => String(a instanceof Date ? a.toISOString().slice(0, 10) : a || '') === String(c instanceof Date ? c.toISOString().slice(0, 10) : c || '');
  const changedFields = fields.filter((f) => !same(m[f], d[f]));
  const changedPhotos = MEMBER_PHOTOS.map(([k]) => k).filter((k) => (m[k] || '') !== (photos[k] || ''));
  const identityChanged = changedFields.includes('name') || changedFields.includes('aadhaar');

  // A readable record of what was changed (identity numbers are masked, photos only say "replaced").
  const LABEL = { name: 'Name', husbandName: 'Husband name', dob: 'Date of birth', gender: 'Gender', occupation: 'Occupation', education: 'Education', mobile: 'Mobile', email: 'Email', address: 'Address', pincode: 'Pincode', state: 'State', district: 'District', area: 'Area', aadhaar: 'Aadhaar', pan: 'PAN', bankName: 'Bank name', ifsc: 'IFSC', accountNumber: 'Account number' };
  const show = (f, x) => {
    const val = x instanceof Date ? x.toISOString().slice(0, 10) : String(x ?? '');
    if (f === 'aadhaar') return val ? maskAadhaar(val) : '';
    if (f === 'pan') return val ? maskPan(val) : '';
    if (f === 'mobile') return val ? maskMobile(val) : '';
    if (f === 'accountNumber') return val ? `XXXXX${val.slice(-4)}` : '';
    return val;
  };
  const changes = [
    ...changedFields.map((f) => ({ field: LABEL[f] || f, from: show(f, m[f]), to: show(f, d[f]) })),
    ...changedPhotos.map((k) => ({ field: MEMBER_PHOTOS.find((p) => p[0] === k)[1], from: '', to: 'replaced' })),
  ];

  const before = { name: m.name, mobile: maskMobile(m.mobile), aadhaar: maskAadhaar(m.aadhaar), pan: maskPan(m.pan) };
  for (const f of fields) m[f] = d[f] === '' ? undefined : d[f];
  Object.assign(m, photos);
  m.mobileVerifiedAt = mobileVerifiedAt;
  m.pincodeVerified = pincodeVerified;
  m.ifscVerified = ifscVerified;
  m.panVerifiedAt = panVerifiedAt;
  m.panHolderName = panHolderName;
  if (b.panFromAadhaar !== undefined) m.panFromAadhaar = Boolean(b.panFromAadhaar);
  if (b.voterVerifiedAt) m.voterVerifiedAt = new Date(b.voterVerifiedAt);
  if (b.voterDetails && typeof b.voterDetails === 'object') m.voterDetails = b.voterDetails;
  if (b.aadhaarVerifiedAt) m.aadhaarVerifiedAt = new Date(b.aadhaarVerifiedAt);
  if (b.aadhaarDetails && typeof b.aadhaarDetails === 'object') m.aadhaarDetails = b.aadhaarDetails;
  m.accountVerifiedAt = accountVerifiedAt;
  m.accountHolderName = accountHolderName;
  m.bankVerifiedDetails = bankVerifiedDetails;
  m.updatedBy = req.user._id;

  // KYC: replaced photos (or a new identity) are reviewed again.
  const memberKeys = MEMBER_PHOTOS.map(([k]) => k);
  const reset = identityChanged ? memberKeys : changedPhotos;
  m.kycDocs = (m.kycDocs || []).filter((x) => !reset.includes(x.key));
  m.kycKeys = [...(m.kycKeys || []).filter((k) => !memberKeys.includes(k)), ...memberKeys.filter((k) => photos[k])];

  await m.save();
  if (mobileCh) await OtpChallenge.updateOne({ _id: mobileCh._id }, { $set: { consumedAt: new Date() } });
  await audit(req, {
    action: 'member.update',
    entity: 'Member',
    entityId: m._id,
    before,
    after: {
      code: m.code,
      changed: [...changedFields, ...changedPhotos],
      changes,
      name: m.name,
      mobile: maskMobile(m.mobile),
      aadhaar: maskAadhaar(m.aadhaar),
      pan: maskPan(m.pan),
    },
  });
  await m.populate(POPULATE);
  res.json({ member: present(m, req.user), changed: [...changedFields, ...changedPhotos] });
}

/**
 * A member imported from the old system comes without some details. The branch (staff) can fill in the ones that are missing; once a detail
 * is filled in only an admin can change it, and the rest can still be added later. The mobile number must be verified with an OTP, and after
 * that only an admin can change it. Until every required detail is there the member cannot be given a new loan.
 */
export async function completeMember(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Member not found');
  const m = await Member.findOne({ _id: req.params.id, isDeleted: false, ...branchFilter(req.user) }).select(KYC_PROJECTION);
  if (!m) throw new HttpError(404, 'Member not found');
  if (!m.legacyImport) throw new HttpError(409, 'Only a member imported from the old system is completed here. Other details are edited by an admin under Edit details.');
  assertNotBlocked(m);
  const b = req.body || {};
  const admin = isAdmin(req.user);
  const v = createValidator();
  const set = {};
  const given = (f) => asString(b[f]) !== '';
  const lockedErr = (label) => new HttpError(403, `${label} is already filled in. Only an admin can change it.`, { [label]: 'Only an admin can change it' });
  // a filled detail is changed only by an admin; the same value is just left as it is
  const take = (field, label, value) => {
    const had = String(m[field] ?? '').trim();
    if (had && had === String(value)) return;
    if (had && !admin) throw lockedErr(label);
    set[field] = value;
  };

  if (given('husbandName')) { const x = asString(b.husbandName).replace(/\s+/g, ' '); if (!NAME_RE.test(x)) v.add('husbandName', 'Enter a valid name (letters only)'); else take('husbandName', 'Husband name', x); }
  if (given('occupation')) { const x = asString(b.occupation); if (!OCCUPATIONS.includes(x)) v.add('occupation', 'Select occupation'); else take('occupation', 'Occupation', x); }
  if (given('education')) { const x = asString(b.education); if (!EDUCATIONS.includes(x)) v.add('education', 'Select education'); else take('education', 'Education', x); }
  if (given('address')) { const x = asString(b.address); if (x.length < 5 || x.length > 300) v.add('address', 'Address must be 5–300 characters'); else take('address', 'Address', x); }
  if (given('pincode')) { const x = asString(b.pincode); if (!PINCODE_RE.test(x)) v.add('pincode', 'Enter a valid 6-digit pincode'); else take('pincode', 'Pincode', x); }
  if (given('state')) { const x = asString(b.state); if (!INDIA_LOCATIONS[x]) v.add('state', 'Select a valid state'); else take('state', 'State', x); }
  if (given('district')) { const x = asString(b.district); if (!x || x.length > 60) v.add('district', 'Select the district'); else take('district', 'District', x); }
  if (given('area')) set.area = asString(b.area).slice(0, 80);
  // optional: the voter ID number (its photo is taken with the other photos)
  if (given('voterId')) { const x = asString(b.voterId).toUpperCase().replace(/\s/g, ''); if (!/^[A-Z0-9/-]{6,20}$/.test(x)) v.add('voterId', 'Enter a valid voter ID number'); else if (!m.voterId || admin) set.voterId = x; }
  if (given('pan')) { const x = asString(b.pan).toUpperCase().replace(/[^A-Z0-9]/g, ''); if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(x)) v.add('pan', 'Enter a valid 10-character PAN'); else if (!m.pan || admin) set.pan = x; }
  if (given('aadhaar')) {
    const x = asString(b.aadhaar).replace(/\s/g, '');
    if (!AADHAAR_RE.test(x) || !verhoeff(x)) v.add('aadhaar', 'Enter a valid 12-digit Aadhaar number');
    else if (m.guarantor?.aadhaar === x) v.add('aadhaar', 'This Aadhaar number belongs to the guarantor');
    else {
      if (x !== m.aadhaar && (await Member.exists({ aadhaar: x, isDeleted: false, _id: { $ne: m._id } }))) throw new HttpError(409, 'A member with this Aadhaar number already exists', { aadhaar: 'This Aadhaar number is already registered' });
      take('aadhaar', 'Aadhaar number', x);
    }
  }
  if (given('bankName')) { const x = asString(b.bankName); if (x.length < 2 || x.length > 80) v.add('bankName', 'Enter the bank name'); else take('bankName', 'Bank name', x); }
  if (given('ifsc')) { const x = asString(b.ifsc).toUpperCase(); if (!IFSC_RE.test(x)) v.add('ifsc', 'Enter a valid IFSC code (e.g. SBIN0001234)'); else take('ifsc', 'IFSC code', x); }
  if (given('accountNumber')) { const x = asString(b.accountNumber); if (!ACCOUNT_RE.test(x)) v.add('accountNumber', 'Account number must be 9–18 digits'); else { const taken = x !== m.accountNumber ? await accountTakenMessage(x, m._id) : ''; if (taken) v.add('accountNumber', taken); else take('accountNumber', 'Account number', x); } }

  // photos
  const photoSet = {};
  for (const [key, label] of MEMBER_PHOTOS) {
    if (!given(key)) continue;
    const img = readImage(b[key], key, label, v, { required: false });
    if (!img) continue;
    if (m[key] && m[key] !== img && !admin) throw lockedErr(label);
    photoSet[key] = img;
  }

  // the mobile number: verified with an OTP; once verified only an admin changes it
  let mobileCh = null;
  if (given('mobile')) {
    const x = asString(b.mobile);
    if (!MOBILE_RE.test(x)) v.add('mobile', 'Enter a valid 10-digit mobile number');
    else {
      const verified = Boolean(m.mobile && m.mobileVerifiedAt);
      if (verified && x !== m.mobile && !admin) throw lockedErr('Mobile number');
      if (!(verified && x === m.mobile)) {
        await assertMobileFree(x, m._id, v);
        if (!v.has()) {
          mobileCh = await takeVerified(b.mobileChallengeId, req.user, 'member_mobile', x);
          if (!mobileCh) v.add('mobile', 'Verify the mobile number with an OTP');
        }
        if (mobileCh) set.mobile = x;
      }
    }
  }
  const hasVerifyMeta = Boolean(b.aadhaarOkycVerified || b.panVerified || b.voterVerified || b.accountVerified);
  v.throwIfAny();
  if (!Object.keys(set).length && !Object.keys(photoSet).length && !hasVerifyMeta) throw new HttpError(422, 'Nothing to save: fill in at least one of the missing details', { form: 'Nothing to save' });

  // the pincode, state and district have to agree
  if (set.pincode || set.state || set.district) {
    const d = { pincode: set.pincode || m.pincode, state: set.state || m.state, district: set.district || m.district };
    if (d.pincode && d.district) {
      const pin = await lookupPincode(d.pincode);
      if (pin.status === 'invalid') v.add('pincode', 'This pincode does not exist');
      else if (pin.status === 'ok' && pin.stateKnown && pin.state !== d.state) v.add('state', `Pincode ${d.pincode} belongs to ${pin.state}`);
      checkDistrict(d, pin, v);
      v.throwIfAny();
      m.pincodeVerified = pin.status === 'ok';
    }
  }
  if (set.ifsc || set.accountNumber) {
    const ifsc = set.ifsc || m.ifsc; const acc = set.accountNumber || m.accountNumber;
    if (set.ifsc) {
      const bank = await lookupIfsc(ifsc);
      if (bank.status === 'invalid') throw new HttpError(422, 'Please correct the highlighted fields', { ifsc: 'This IFSC code does not exist' });
      m.ifscVerified = bank.status === 'ok';
    }
    if (ifsc && acc) {
      const ac = await verifyBankAccount(acc, ifsc, m.name);
      if (ac.status === 'mismatch') throw new HttpError(422, 'Please correct the highlighted fields', { accountNumber: 'The account does not match this person' });
      m.accountVerifiedAt = ac.status === 'verified' ? new Date() : undefined;
    }
  }

  const changed = [...Object.keys(set), ...Object.keys(photoSet)];
  Object.assign(m, set, photoSet);
  if (b.aadhaarOkycVerified) {
    m.aadhaarVerifiedAt = new Date();
    if (b.aadhaarOkycData && typeof b.aadhaarOkycData === 'object') m.aadhaarDetails = b.aadhaarOkycData;
  }
  if (b.panVerified) {
    m.panVerifiedAt = new Date();
    if (b.panHolderName) m.panHolderName = asString(b.panHolderName);
  }
  if (b.voterVerified) {
    m.voterVerifiedAt = new Date();
    if (b.voterDetails && typeof b.voterDetails === 'object') m.voterDetails = b.voterDetails;
  }
  if (b.accountVerified) {
    m.accountVerifiedAt = m.accountVerifiedAt || new Date();
    if (b.accountHolderName) m.accountHolderName = asString(b.accountHolderName);
    if (b.bankVerifiedDetails && typeof b.bankVerifiedDetails === 'object') m.bankVerifiedDetails = b.bankVerifiedDetails;
  }
  if (mobileCh) m.mobileVerifiedAt = mobileCh.verifiedAt;
  // new or replaced photos go to KYC approval
  const photoKeys = Object.keys(photoSet);
  if (photoKeys.length) {
    const memberKeys = MEMBER_PHOTOS.map(([k]) => k);
    m.kycDocs = (m.kycDocs || []).filter((x) => !photoKeys.includes(x.key));
    m.kycKeys = [...new Set([...(m.kycKeys || []).filter((k) => !memberKeys.includes(k) || photoKeys.includes(k) || m[k]), ...photoKeys])];
  }
  m.updatedBy = req.user._id;
  await m.save();
  if (mobileCh) await OtpChallenge.updateOne({ _id: mobileCh._id }, { $set: { consumedAt: new Date() } });
  await audit(req, { action: 'member.complete', entity: 'Member', entityId: m._id, after: { code: m.code, filled: changed, by: admin ? 'admin' : 'branch' } });
  const full = await Member.findById(m._id).select(KYC_PROJECTION).populate(POPULATE);
  res.json({ member: present(full, req.user, { detail: true }), filled: changed });
}

/** Configured fee charged on new member registration (0 = no fee). */
export async function getJoiningFeeSettings(_req, res) {
  res.json({ fee: (await memberJoiningFeePaise()) / 100 });
}

/** Admin: set the fee charged on every new member registration (0 = no fee). */
export async function saveJoiningFeeSettings(req, res) {
  if (!isAdmin(req.user)) throw new HttpError(403, 'Only an admin can set the member joining fee');
  const raw = req.body?.fee;
  const paise = raw === '' || raw === undefined || raw === null ? 0 : toMinor(String(raw));
  if (paise === null || paise < 0 || paise > 10_000_00) {
    throw new HttpError(422, 'Please correct the highlighted fields', { fee: 'Enter an amount from 0 to ₹10,000 (up to 2 decimals)' });
  }
  await AppSetting.findOneAndUpdate(
    { key: MEMBER_JOINING_FEE_KEY },
    { $set: { value: paise, updatedBy: req.user._id } },
    { upsert: true, new: true }
  );
  await audit(req, { action: 'member.joiningFee', entity: 'AppSetting', entityId: MEMBER_JOINING_FEE_KEY, after: { fee: paise / 100 } });
  res.json({ fee: paise / 100 });
}

/** Admin: soft-delete a member registered by mistake. */
export async function deleteMember(req, res) {
  if (!isAdmin(req.user)) throw new HttpError(403, 'Only an admin can delete a member');
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Member not found');
  const m = await Member.findOne({ _id: req.params.id, isDeleted: false });
  if (!m) throw new HttpError(404, 'Member not found');
  m.isDeleted = true;
  m.isActive = false;
  m.updatedBy = req.user._id;
  await m.save();
  await audit(req, { action: 'member.delete', entity: 'Member', entityId: m._id, after: { code: m.code, name: m.name } });
  res.json({ ok: true, id: String(m._id), code: m.code });
}
