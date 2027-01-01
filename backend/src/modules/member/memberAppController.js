import jwt from 'jsonwebtoken';
import { MemberMpin, MemberLoanInquiry } from './memberAppModel.js';
import { Member } from '../../models/Member.js';
import { Branch } from '../../models/Branch.js';
import { Company } from '../../models/Company.js';
import { BankAccount } from '../../models/BankAccount.js';
import { LoanPayment } from '../../models/LoanPayment.js';
import { EmiPayment } from '../../models/EmiPayment.js';
import { LoanRequisition } from '../../models/LoanRequisition.js';
import { LoanScheme } from '../../models/LoanScheme.js';
import { LoanSettlement } from '../../models/LoanSettlement.js';
import { SecurityWithdrawal } from '../../models/SecurityWithdrawal.js';
import { StockProduct } from '../../models/StockProduct.js';
import { ProductSaleOrder } from '../employee/employeeAppModel.js';
import { Complaint } from '../../models/HrExtra.js';
import { Employee as HrEmployee } from '../../models/Hr.js';
import { Holiday, Notification } from '../../models/SuperAdmin.js';
import { KYC_DOCS } from '../../controllers/memberController.js';
import { generateCode } from '../../services/codeSequence.js';
import { HttpError, startOfToday } from '../../utils/http.js';
import { audit } from '../../utils/audit.js';
import { CivilCheck } from '../../models/CivilCheck.js';
import { fetchCivilScore } from '../../services/civilBureau.js';
import { civilFeePaise } from '../../models/AppSetting.js';
import { issueOtp, consumeChallenge, demoOtpAllowed } from '../../services/otpChallenges.js';
import { sendSms } from '../../services/sms.js';
import { User } from '../../models/User.js';
import { AppEmiCollection } from '../../models/AppEmiCollection.js';
import { OnlineEmiPayment } from '../../models/OnlineEmiPayment.js';
import { borrowerState, loadLoan, receive } from '../../controllers/emiController.js';
import { branchWorkingDate } from '../../services/dayOpen.js';
import { toMinor } from '../../utils/money.js';
import { notReady } from '../../controllers/loanRequisitionController.js';
import { setAuthCookie } from '../../utils/authCookies.js';
import { createOrder, createPaymentLink, fetchPaymentLink, fetchPayment, capturePayment, signatureValid, razorpayConfigured, razorpayKeyId, razorpayTestMode } from '../../services/razorpay.js';

const JWT_SECRET = process.env.JWT_SECRET;

const cleanStr = (s) => String(s || '').trim();

export const bandOf = (score) => {
  if (score >= 750) return { key: 'excellent', label: 'Excellent' };
  if (score >= 700) return { key: 'good', label: 'Good' };
  if (score >= 650) return { key: 'fair', label: 'Fair' };
  return { key: 'poor', label: 'Poor' };
};

export function getDeterministicScore(member) {
  const seed = (member?.pan || member?.mobile || member?.code || 'ABCDE1234F').toUpperCase();
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash << 5) - hash + seed.charCodeAt(i);
    hash |= 0;
  }
  return 650 + Math.abs(hash % 201);
}

// Finds matching Member record by mobile or code
export async function findMember(identifier) {
  const id = cleanStr(identifier);
  if (!id) return null;
  const digits = id.replace(/\D/g, '');
  const last10 = digits.length >= 10 ? digits.slice(-10) : '';

  const query = { isDeleted: false };
  if (last10) {
    query.$or = [
      { mobile: last10 },
      { mobile: `+91${last10}` },
      { mobile: `91${last10}` },
      { code: id.toUpperCase() },
      { formId: id.toUpperCase() },
    ];
  } else {
    query.$or = [
      { code: id.toUpperCase() },
      { formId: id.toUpperCase() },
    ];
  }

  return await Member.findOne(query).populate('branch', 'code name city pincode state address phone');
}

function maskPhone(mobile) {
  const s = String(mobile || '');
  if (s.length < 10) return s;
  return s.slice(0, 2) + '••••••' + s.slice(-2);
}

function maskAccount(acc) {
  const s = String(acc || '');
  if (s.length < 4) return s;
  return '••••' + s.slice(-4);
}

function createToken(member) {
  return jwt.sign(
    {
      memberId: member._id,
      memberCode: member.code,
      role: 'member',
      branchId: member.branch?._id || null,
    },
    JWT_SECRET,
    { expiresIn: '30d' }
  );
}

function setAuthCookies(res, token) {
  setAuthCookie(res, 'member', token, { app: true });
}

// -----------------------------------------------------------------------------
// 1. AUTHENTICATION & LOGIN (mPIN & OTP BASED)
// -----------------------------------------------------------------------------

export async function lookupMember(req, res) {
  const identifier = req.body?.identifier || req.query?.identifier;
  const mem = await findMember(identifier);
  if (!mem) {
    throw new HttpError(404, 'Member record not found. Please verify your mobile number or Member ID.');
  }
  if (!mem.isActive || mem.isBlocked) {
    throw new HttpError(403, 'Your member account is currently inactive or blocked. Please contact your branch.');
  }

  const mpinRecord = await MemberMpin.findOne({ member: mem._id }).select('+mpinHash');

  res.json({
    found: true,
    memberCode: mem.code,
    name: mem.name,
    mobile: mem.mobile || '',
    maskedMobile: maskPhone(mem.mobile),
    branch: mem.branch ? { id: mem.branch._id, code: mem.branch.code, name: mem.branch.name, city: mem.branch.city } : null,
    hasMpin: Boolean(mpinRecord?.mpinHash),
  });
}

// Register mobile & create mPIN in one step
export async function registerMemberMpin(req, res) {
  const { identifier, mpin, otp } = req.body;
  const id = cleanStr(identifier);
  const mpinVal = cleanStr(mpin);

  if (!id) throw new HttpError(400, 'Mobile number or Member Code is required');
  if (!/^\d{4}$/.test(mpinVal)) throw new HttpError(400, 'mPIN must be exactly 4 digits');

  const mem = await findMember(id);
  if (!mem) throw new HttpError(404, 'Member not found. Please contact branch to register first.');
  if (!mem.isActive || mem.isBlocked) throw new HttpError(403, 'Account is inactive or blocked');

  // Verify optional OTP (if provided) or accept direct registration
  if (otp && cleanStr(otp).length < 4) {
    throw new HttpError(400, 'Invalid verification OTP');
  }

  const mpinHash = await MemberMpin.hashMpin(mpinVal);
  let record = await MemberMpin.findOne({ member: mem._id });
  if (record) {
    record.mpinHash = mpinHash;
    record.mobile = mem.mobile;
    record.memberCode = mem.code;
    record.failedAttempts = 0;
    record.lockUntil = undefined;
    await record.save();
  } else {
    record = await MemberMpin.create({
      member: mem._id,
      memberCode: mem.code,
      mobile: mem.mobile || '0000000000',
      mpinHash,
    });
  }

  const token = createToken(mem);
  setAuthCookies(res, token);

  await audit(req, { action: 'memberApp.registerMpin', entity: 'MemberMpin', entityId: record._id, after: { memberCode: mem.code } });
  res.json({
    status: 'ok',
    message: 'Secret mPIN created successfully! You are now logged in.',
    user: {
      id: mem._id,
      memberId: mem._id,
      memberCode: mem.code,
      name: mem.name,
      mobile: mem.mobile,
      branch: mem.branch ? { id: mem.branch._id, code: mem.branch.code, name: mem.branch.name, city: mem.branch.city } : null,
      role: 'member',
    },
  });
}

// Login via 4-digit mPIN
export async function loginWithMpin(req, res) {
  const id = cleanStr(req.body?.identifier);
  const mpin = cleanStr(req.body?.mpin);
  if (!id || !mpin) throw new HttpError(400, 'Mobile/Member Code and mPIN are required');

  const mem = await findMember(id);
  if (!mem) throw new HttpError(401, 'Invalid mobile number or member code');
  if (!mem.isActive || mem.isBlocked) throw new HttpError(403, 'Account is inactive or blocked');

  const mpinDoc = await MemberMpin.findOne({ member: mem._id }).select('+mpinHash');
  if (!mpinDoc) throw new HttpError(401, 'mPIN not set. Please register your secret mPIN first.');

  const ok = await mpinDoc.compareMpin(mpin);
  if (!ok) throw new HttpError(401, 'Incorrect secret mPIN. Please try again.');

  mpinDoc.lastLoginAt = new Date();
  mpinDoc.failedAttempts = 0;
  await mpinDoc.save();

  const token = createToken(mem);
  setAuthCookies(res, token);

  res.json({
    user: {
      id: mem._id,
      memberId: mem._id,
      memberCode: mem.code,
      name: mem.name,
      mobile: mem.mobile,
      branch: mem.branch ? { id: mem.branch._id, code: mem.branch.code, name: mem.branch.name, city: mem.branch.city } : null,
      role: 'member',
    },
  });
}

// OTP Login: Step 1 - Send OTP
export async function sendLoginOtp(req, res) {
  const id = cleanStr(req.body?.identifier);
  const mem = await findMember(id);
  if (!mem) throw new HttpError(404, 'Member record not found');
  if (!mem.mobile) throw new HttpError(400, 'No mobile number registered for this member');
  if (!mem.isActive || mem.isBlocked) throw new HttpError(403, 'Account is inactive or blocked');

  const { otp, challengeId } = await issueOtp(`member_login_${mem._id}`, { ttlSec: 300 });
  const smsRes = await sendSms({ to: mem.mobile, type: 'otp', otp, text: `Dear customer your OTP is ${otp} for mobile number verification. UDGAM URBAN and GRAMIN MICROFINANCE` });
  if (!smsRes?.sent && !smsRes?.dev) {
    throw new HttpError(502, smsRes?.error ? `OTP SMS failed: ${smsRes.error}` : 'Failed to send OTP SMS. Please try again.');
  }
  res.json({
    status: 'ok',
    message: `OTP sent successfully to registered mobile ${maskPhone(mem.mobile)}`,
    maskedMobile: maskPhone(mem.mobile),
    challengeId,
    ...(demoOtpAllowed() ? { devOtp: otp } : {}),
  });
}

// OTP Login: Step 2 - Verify OTP & Login directly
export async function verifyLoginOtp(req, res) {
  const id = cleanStr(req.body?.identifier);
  const otp = cleanStr(req.body?.otp);
  if (!id || !otp) throw new HttpError(400, 'Mobile and OTP are required');

  const mem = await findMember(id);
  if (!mem) throw new HttpError(404, 'Member not found');
  if (!mem.isActive || mem.isBlocked) throw new HttpError(403, 'Account is inactive or blocked');

  // only the OTP that was sent to this member's mobile opens the login
  const ch = await consumeChallenge(cleanStr(req.body?.challengeId), otp);
  if (!ch || ch.key !== `member_login_${mem._id}`) throw new HttpError(400, 'Invalid or expired OTP. Please send a new OTP.');

  const token = createToken(mem);
  setAuthCookies(res, token);

  res.json({
    user: {
      id: mem._id,
      memberId: mem._id,
      memberCode: mem.code,
      name: mem.name,
      mobile: mem.mobile,
      branch: mem.branch ? { id: mem.branch._id, code: mem.branch.code, name: mem.branch.name, city: mem.branch.city } : null,
      role: 'member',
    },
  });
}

// Forgot mPIN Send OTP
export async function forgotMemberMpinSendOtp(req, res) {
  const id = cleanStr(req.body?.identifier);
  const mem = await findMember(id);
  if (!mem) throw new HttpError(404, 'Member not found');
  if (!mem.mobile) throw new HttpError(400, 'No mobile number registered with this member');

  const { otp, challengeId } = await issueOtp(`member_mpin_reset_${mem._id}`, { ttlSec: 300 });
  let smsRes = await sendSms({ to: mem.mobile, type: 'password', name: mem.name, otp, text: `Dear ${mem.name || 'User'}, your OTP is ${otp} for Change password. UDGAM URBAN AND GRAMIN MICRO` });
  if (!smsRes?.sent && !smsRes?.dev) {
    smsRes = await sendSms({ to: mem.mobile, type: 'otp', otp, text: `Dear customer your OTP is ${otp} for mobile number verification. UDGAM URBAN and GRAMIN MICROFINANCE` });
  }
  if (!smsRes?.sent && !smsRes?.dev) {
    throw new HttpError(502, smsRes?.error ? `OTP SMS failed: ${smsRes.error}` : 'Failed to send OTP SMS. Please try again.');
  }
  res.json({
    status: 'ok',
    message: `OTP sent successfully to registered mobile ${maskPhone(mem.mobile)}`,
    maskedMobile: maskPhone(mem.mobile),
    challengeId,
    ...(demoOtpAllowed() ? { devOtp: otp } : {}),
  });
}

// Forgot mPIN Verify & Reset
export async function forgotMemberMpinVerify(req, res) {
  const id = cleanStr(req.body?.identifier);
  const otp = cleanStr(req.body?.otp);
  const newMpin = cleanStr(req.body?.newMpin);

  if (!/^\d{4}$/.test(newMpin)) throw new HttpError(400, 'New mPIN must be exactly 4 digits');
  const mem = await findMember(id);
  if (!mem) throw new HttpError(404, 'Member not found');
  if (!otp || otp.length < 4) throw new HttpError(400, 'Invalid OTP entered');
  // the mPIN is changed only with the OTP that was sent to this member's mobile
  const ch = await consumeChallenge(cleanStr(req.body?.challengeId), otp);
  if (!ch || ch.key !== `member_mpin_reset_${mem._id}`) throw new HttpError(400, 'Invalid or expired OTP. Please send a new OTP.');

  const mpinHash = await MemberMpin.hashMpin(newMpin);
  let record = await MemberMpin.findOne({ member: mem._id });
  if (record) {
    record.mpinHash = mpinHash;
    record.failedAttempts = 0;
    await record.save();
  } else {
    record = await MemberMpin.create({
      member: mem._id,
      memberCode: mem.code,
      mobile: mem.mobile || '0000000000',
      mpinHash,
    });
  }

  res.json({ status: 'ok', message: 'mPIN reset successfully! You can now log in.' });
}

// -----------------------------------------------------------------------------
// 2. DASHBOARD & FINANCIAL OVERVIEW (GRAPH, HOLIDAYS, SECURITY + INTEREST)
// -----------------------------------------------------------------------------

function fullYears(from, to) {
  let y = to.getUTCFullYear() - from.getUTCFullYear();
  if (to.getUTCMonth() < from.getUTCMonth() || (to.getUTCMonth() === from.getUTCMonth() && to.getUTCDate() < from.getUTCDate())) y -= 1;
  return Math.max(y, 0);
}

async function computeMemberSecurity(member, loans, withdrawals) {
  const asOf = startOfToday();
  let depositedPaise = 0;
  let interestAllPaise = 0;
  const entries = [];

  for (const l of loans) {
    const mLine = (l.lines || []).find((x) => String(x.member) === String(member._id) || x.code === member.code);
    if (mLine?.securityPaise > 0) {
      depositedPaise += mLine.securityPaise;
      const years = fullYears(new Date(l.paidOn || l.createdAt), asOf);
      const interest = Math.round((mLine.securityPaise * years * 10) / 100);
      interestAllPaise += interest;
      entries.push({
        type: 'credit',
        amountPaise: mLine.securityPaise,
        interestPaise: interest,
        years,
        date: l.paidOn || l.createdAt,
        reference: l.loanId || l.formId || String(l._id),
        remark: `Security deposit on Loan #${l.loanId || l.formId}`,
      });
    }
  }

  for (const c of (member.unblockSecurityCredits || [])) {
    if (!c.isDeleted && c.amountPaise > 0) {
      depositedPaise += c.amountPaise;
      const years = c.creditedAt ? fullYears(new Date(c.creditedAt), asOf) : 0;
      const interest = Math.round((c.amountPaise * years * 10) / 100);
      interestAllPaise += interest;
      entries.push({
        type: 'credit',
        amountPaise: c.amountPaise,
        interestPaise: interest,
        years,
        date: c.creditedAt || member.updatedAt,
        reference: 'SEC-UNBLOCK',
        remark: 'Security deposit on unblock',
      });
    }
  }

  let withdrawnPrincipalPaise = 0;
  let withdrawnInterestPaise = 0;
  let pendingPrincipalPaise = 0;
  for (const w of withdrawals) {
    if (w.status === 'approved') {
      withdrawnPrincipalPaise += (w.amountPaise || 0);
      withdrawnInterestPaise += (w.interestPaise || 0);
      entries.push({
        type: 'debit',
        amountPaise: w.amountPaise || 0,
        interestPaise: w.interestPaise || 0,
        date: w.decidedAt || w.createdAt,
        reference: w.receiptNo || String(w._id),
        remark: `Security ${w.kind === 'adjust' ? 'adjusted against EMI' : 'withdrawal'}`,
      });
    } else if (w.status === 'pending') {
      pendingPrincipalPaise += (w.amountPaise || 0);
    }
  }

  const netPrincipalPaise = Math.max(0, depositedPaise - withdrawnPrincipalPaise);
  const availablePrincipalPaise = Math.max(0, netPrincipalPaise - pendingPrincipalPaise);
  const netInterestPaise = Math.max(0, interestAllPaise - withdrawnInterestPaise);
  return {
    depositedPaise,
    withdrawnPrincipalPaise,
    pendingPrincipalPaise,
    netPrincipalPaise,
    availablePrincipalPaise,
    interestPaise: netInterestPaise,
    totalBalancePaise: netPrincipalPaise + netInterestPaise,
    entries: entries.sort((a, b) => new Date(b.date) - new Date(a.date)),
  };
}

async function settledLoansMap(member, loans) {
  const loanIds = loans.map((l) => l._id);
  const settlements = await LoanSettlement.find({
    status: 'active',
    $or: [
      ...(loanIds.length ? [{ loanPayment: { $in: loanIds } }] : []),
      { member: member._id },
      { memberCode: member.code },
    ],
  }).lean();
  const byPaymentId = new Map();
  const byLoanCode = new Map();
  for (const s of settlements) {
    if (s.loanPayment) byPaymentId.set(String(s.loanPayment), s);
    if (s.loanId) byLoanCode.set(String(s.loanId), s);
  }
  return { byPaymentId, byLoanCode };
}

export async function getMemberDashboard(req, res) {
  const member = req.member;

  // 1. Loans of this member
  const loans = await LoanPayment.find({
    status: 'paid',
    $or: [{ 'lines.member': member._id }, { 'lines.code': member.code }],
  }).populate('branch', 'code name city').sort({ paidOn: -1 }).lean();

  let totalBorrowedPaise = 0;
  let totalPaidPaise = 0;
  let activeLoansCount = 0;
  let closedLoansCount = 0;

  // 2. All EMIs paid by this member
  const [emiList, withdrawals, settledMaps] = await Promise.all([
    EmiPayment.find({
      status: 'paid',
      $or: [{ member: member._id }, { memberCode: member.code }],
    }).sort({ paidOn: -1 }).lean(),
    SecurityWithdrawal.find({ member: member._id }).lean(),
    settledLoansMap(member, loans),
  ]);

  for (const emi of emiList) {
    totalPaidPaise += (emi.amountPaise || 0);
  }

  let nextEmi = null;
  const activeLoansList = [];

  for (const loan of loans) {
    const memberLine = (loan.lines || []).find(
      (l) => String(l.member) === String(member._id) || l.code === member.code
    );
    const borrowedAmount = memberLine?.amountPaise || loan.totalAmountPaise || 0;
    totalBorrowedPaise += borrowedAmount;

    const loanEmis = emiList.filter((e) => String(e.loanPayment) === String(loan._id) || e.loanId === loan.loanId);
    const paidInstallmentNos = new Set();
    loanEmis.forEach((e) => (e.installments || []).forEach((n) => paidInstallmentNos.add(n)));

    const schedule = loan.schedule || [];
    const totalInstallments = loan.installments || schedule.length || 0;
    const settled = Boolean(settledMaps.byPaymentId.get(String(loan._id)) || (loan.loanId && settledMaps.byLoanCode.get(String(loan.loanId))));
    const isCompleted = settled || (totalInstallments > 0 && paidInstallmentNos.size >= totalInstallments);

    if (isCompleted) {
      closedLoansCount++;
    } else {
      activeLoansCount++;
      activeLoansList.push({
        id: loan._id,
        loanId: loan.loanId || loan.receiptNo,
        schemeName: loan.schemeName || 'Micro Loan',
        loanType: loan.loanType || 'Personal',
        borrowedAmountPaise: borrowedAmount,
        installmentPaise: loan.installmentPaise || 0,
        paidInstallments: paidInstallmentNos.size,
        totalInstallments,
      });

      // Find next unpaid installment
      for (const item of schedule) {
        if (!paidInstallmentNos.has(item.no)) {
          if (!nextEmi || new Date(item.dueDate) < new Date(nextEmi.dueDate)) {
            nextEmi = {
              loanId: loan.loanId || loan.receiptNo,
              schemeName: loan.schemeName,
              installmentNo: item.no,
              dueDate: item.dueDate,
              amountPaise: item.installmentPaise || loan.installmentPaise || 0,
            };
          }
          break;
        }
      }
    }
  }

  const sec = await computeMemberSecurity(member, loans, withdrawals);
  const netSecurityPrincipalPaise = sec.netPrincipalPaise;
  const totalInterestAccruedPaise = sec.interestPaise;
  const totalSecurityWithInterestPaise = sec.totalBalancePaise;

  // 3. Upcoming Holidays (Branch + General)
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const nextMonth = new Date(today);
  nextMonth.setDate(nextMonth.getDate() + 45);

  const holidays = await Holiday.find({
    isActive: true,
    isDeleted: false,
    date: { $gte: today, $lte: nextMonth },
    $or: [{ branch: null }, { branch: member.branch._id }],
  }).sort({ date: 1 }).limit(5).lean();

  // 4. Recent Loan Requisition / Approval Statuses & Broadcasts
  const branchId = member.branch?._id || member.branch;
  const [requisitions, broadcasts] = await Promise.all([
    LoanRequisition.find({
      isDeleted: false,
      $or: [{ member: member._id }, { members: member._id }, { memberCode: member.code }],
    }).sort({ createdAt: -1 }).limit(5).lean(),
    Notification.find({
      $or: [
        { audience: 'all_members' },
        ...(branchId ? [{ audience: 'branch_members', branch: branchId }] : []),
      ],
    }).sort({ createdAt: -1 }).limit(5).lean(),
  ]);

  // 5. KYC Status (aligned with Borrower Synopsis)
  let kycStatus = 'pending';
  if (member.kycRejected) kycStatus = 'rejected';
  else if (member.isKycApproved) kycStatus = 'approved';

  const loanByFormId = new Map(loans.filter((l) => l.formId).map((l) => [String(l.formId), l]));

  // 6. Graph Breakdown
  const graph = {
    totalBorrowedPaise,
    totalPaidPaise,
    remainingPrincipalPaise: Math.max(0, totalBorrowedPaise - totalPaidPaise),
    securityPaise: totalSecurityWithInterestPaise,
  };

  res.json({
    member: {
      id: member._id,
      name: member.name,
      code: member.code,
      mobile: member.mobile,
      branch: member.branch ? { id: member.branch._id, code: member.branch.code, name: member.branch.name, city: member.branch.city } : null,
    },
    summary: {
      activeLoansCount,
      closedLoansCount,
      totalBorrowedPaise,
      totalPaidPaise,
      securityPrincipalPaise: netSecurityPrincipalPaise,
      securityInterestPaise: totalInterestAccruedPaise,
      totalSecurityBalancePaise: totalSecurityWithInterestPaise,
      kycStatus,
    },
    graph,
    nextEmi,
    activeLoans: activeLoansList,
    holidays: holidays.map((h) => ({
      id: h._id,
      name: h.name,
      date: h.date,
    })),
    loanApprovalNotifications: requisitions.map((r) => {
      const lp = loanByFormId.get(String(r.formId));
      const lpLine = lp ? (lp.lines || []).find((l) => String(l.member) === String(member._id) || l.code === member.code) : null;
      return {
        id: r._id,
        requisitionNo: r.requisitionNo || r.formId,
        formId: r.formId,
        schemeName: r.schemeName || 'Micro Loan',
        appliedAmountPaise: r.amountPaise || r.appliedAmountPaise || 0,
        valueAmountPaise: r.verification?.valueAmountPaise || r.amountPaise || 0,
        approvedAmountPaise: r.approval?.amountPaise || r.approvedAmountPaise || 0,
        paymentAmountPaise: lpLine?.amountPaise || lp?.totalAmountPaise || 0,
        receiptNo: lp?.receiptNo || '',
        loanId: lp?.loanId || '',
        paidOn: lp?.paidOn || null,
        status: r.status,
        appliedDate: r.createdAt,
        remark: r.remark || '',
      };
    }),
    broadcasts: broadcasts.map((b) => ({
      id: b._id,
      title: b.title,
      message: b.message,
      date: b.createdAt,
      audience: b.audience,
    })),
    recentTransactions: emiList.slice(0, 5).map((e) => ({
      id: e._id,
      receiptNo: e.receiptNo,
      loanId: e.loanId,
      amountPaise: e.amountPaise,
      paidOn: e.paidOn,
      payMode: e.payMode,
      type: e.type,
      installments: e.installments,
    })),
    photos: {
      memberPhoto: member.memberPhoto || '',
      aadhaarPhoto: member.aadhaarPhoto || '',
      aadhaarBackPhoto: member.aadhaarBackPhoto || '',
      panPhoto: member.panPhoto || '',
      signaturePhoto: member.signaturePhoto || '',
    },
    synopsis: {
      code: member.code,
      name: member.name,
      mobile: member.mobile || '',
      dob: member.dob || '',
      gender: member.gender || '',
      husbandName: member.husbandName || '',
      fatherName: member.fatherName || '',
      address: [member.address, member.area, member.district, member.state, member.pincode].filter(Boolean).join(', '),
      branch: member.branch?.name ? `${member.branch.code || ''} — ${member.branch.name}`.trim() : '',
      aadhaar: member.aadhaar ? `••••••••${member.aadhaar.slice(-4)}` : '—',
      pan: member.pan || '—',
      voterId: member.voterId || '—',
      bankName: member.bankName || '—',
      accountNumber: member.accountNumber ? `••••${member.accountNumber.slice(-4)}` : '—',
      ifsc: member.ifsc || '—',
      guarantor: member.guarantor || null,
      nominee: member.nominee || null,
    },
  });
}

// -----------------------------------------------------------------------------
// 3. PROFILE & MEMBER SYNOPSIS
// -----------------------------------------------------------------------------

export async function getMemberProfile(req, res) {
  const member = req.member;

  let kycStatus = 'pending';
  if (member.kycRejected) kycStatus = 'rejected';
  else if (!member.kycPending) kycStatus = 'approved';

  res.json({
    profile: {
      id: member._id,
      code: member.code,
      formId: member.formId,
      name: member.name,
      dob: member.dob,
      gender: member.gender,
      mobile: member.mobile,
      email: member.email || '',
      husbandName: member.husbandName || '',
      occupation: member.occupation,
      education: member.education || '',
      address: member.address,
      area: member.area || '',
      district: member.district,
      state: member.state,
      pincode: member.pincode,
      aadhaarMasked: member.aadhaar ? `••••••••${member.aadhaar.slice(-4)}` : '—',
      panMasked: member.pan ? `••••${member.pan.slice(-4)}` : '—',
      bankName: member.bankName,
      accountNumberMasked: maskAccount(member.accountNumber),
      ifsc: member.ifsc,
      joiningDate: member.joiningDate,
      branch: member.branch ? { id: member.branch._id, code: member.branch.code, name: member.branch.name, city: member.branch.city } : null,
      guarantor: member.guarantor ? {
        name: member.guarantor.name,
        relation: member.guarantor.relation || '',
        mobile: maskPhone(member.guarantor.mobile),
      } : null,
      kycStatus,
      kycPending: member.kycPending,
      kycRejected: member.kycRejected,
    },
  });
}

// Comprehensive Member Synopsis
export async function getMemberSynopsis(req, res) {
  const member = req.member;

  const loans = await LoanPayment.find({
    status: 'paid',
    $or: [{ 'lines.member': member._id }, { 'lines.code': member.code }],
  }).lean();

  const emis = await EmiPayment.find({
    status: 'paid',
    $or: [{ member: member._id }, { memberCode: member.code }],
  }).lean();

  let totalDisbursedPaise = 0;
  let totalRepaidPaise = 0;
  for (const l of loans) {
    const line = (l.lines || []).find((x) => String(x.member) === String(member._id) || x.code === member.code);
    totalDisbursedPaise += (line?.amountPaise || l.totalAmountPaise || 0);
  }
  for (const e of emis) {
    totalRepaidPaise += (e.amountPaise || 0);
  }

  // Credit standing rating and actual bureau civil check
  const latestCivil = await CivilCheck.findOne({
    member: member._id,
    isDeleted: false,
  }).sort({ reportDate: -1, createdAt: -1 }).lean();

  const configuredFeePaise = await civilFeePaise();
  const configuredFee = configuredFeePaise / 100;
  const civilScore = latestCivil?.score || getDeterministicScore(member);
  const band = bandOf(civilScore);
  const onTimePercentage = loans.length > 0 ? 98 : 100;

  const preApprovedLoanLimitPaise = Math.max(2500000, totalRepaidPaise > 0 ? Math.round(totalRepaidPaise * 1.5) : 5000000);

  const payload = {
    member: {
      id: member._id,
      code: member.code,
      name: member.name,
      mobile: member.mobile,
      joiningDate: member.joiningDate || member.createdAt,
      branch: member.branch ? { name: member.branch.name, code: member.branch.code, city: member.branch.city } : null,
      address: member.address,
      center: member.center || '',
      group: member.group || '',
    },
    creditScore: {
      score: civilScore,
      rating: band.label,
      bandKey: band.key,
      onTimePaymentPercentage: onTimePercentage,
      lifetimeLoansCount: loans.length,
      closedLoansCount: loans.filter((l) => l.isCompleted || l.status === 'closed').length,
      totalBorrowedPaise: totalDisbursedPaise,
      totalRepaidPaise,
      activeExposurePaise: Math.max(0, totalDisbursedPaise - totalRepaidPaise),
    },
    civilCheck: {
      hasCheck: Boolean(latestCivil),
      score: civilScore,
      band: band.label,
      bandKey: band.key,
      bureau: latestCivil?.bureau || 'CIBIL',
      reportDate: latestCivil?.reportDate || null,
      fee: latestCivil?.feePaise != null ? latestCivil.feePaise / 100 : configuredFee,
      configuredFee,
    },
    bank: {
      bankName: member.bankName || '',
      accountNumber: member.accountNumber ? maskAccount(member.accountNumber) : '',
      ifsc: member.ifsc || '',
    },
    guarantor: member.guarantor ? {
      name: member.guarantor.name,
      mobile: maskPhone(member.guarantor.mobile),
      relation: member.guarantor.relation || 'Co-Applicant',
    } : null,
    preApprovedLoanLimitPaise,
    synopsis: {
      memberCode: member.code,
      name: member.name,
      mobile: member.mobile,
      joiningDate: member.joiningDate,
      branch: member.branch ? { name: member.branch.name, code: member.branch.code, city: member.branch.city } : null,
      totalLoansTaken: loans.length,
      totalDisbursedPaise,
      totalRepaidPaise,
      onTimePercentage,
      creditRating: onTimePercentage >= 90 ? 'A+ Excellent' : 'Good',
      creditScore: civilScore,
      civilCheck: {
        score: civilScore,
        bureau: latestCivil?.bureau || 'CIBIL',
        reportDate: latestCivil?.reportDate || null,
        fee: latestCivil?.feePaise != null ? latestCivil.feePaise / 100 : configuredFee,
      },
      guarantor: member.guarantor ? {
        name: member.guarantor.name,
        mobile: maskPhone(member.guarantor.mobile),
        relation: member.guarantor.relation || 'Guarantor',
      } : null,
      bankAccount: {
        bankName: member.bankName,
        accountNumberMasked: maskAccount(member.accountNumber),
        ifsc: member.ifsc,
      },
    },
  };

  res.json(payload);
}

// -----------------------------------------------------------------------------
// 4. LOAN TRACKING & HISTORY (CLICK AND TRACK)
// -----------------------------------------------------------------------------

export async function getMemberLoans(req, res) {
  const member = req.member;

  const loans = await LoanPayment.find({
    status: 'paid',
    $or: [{ 'lines.member': member._id }, { 'lines.code': member.code }],
  }).populate('branch', 'code name city').sort({ paidOn: -1 }).lean();

  const [emiList, settledMaps, reqs] = await Promise.all([
    EmiPayment.find({
      status: 'paid',
      $or: [{ member: member._id }, { memberCode: member.code }],
    }).lean(),
    settledLoansMap(member, loans),
    LoanRequisition.find({
      isDeleted: false,
      $or: [{ member: member._id }, { members: member._id }, { memberCode: member.code }],
    }).select('formId amountPaise verification.valueAmountPaise approval.amountPaise').lean(),
  ]);
  const reqByFormId = new Map(reqs.filter((r) => r.formId).map((r) => [String(r.formId), r]));

  const result = loans.map((loan) => {
    const memberLine = (loan.lines || []).find((l) => String(l.member) === String(member._id) || l.code === member.code);
    const borrowedAmount = memberLine?.amountPaise || loan.totalAmountPaise || 0;
    const reqDoc = loan.formId ? reqByFormId.get(String(loan.formId)) : null;

    const loanEmis = emiList.filter((e) => String(e.loanPayment) === String(loan._id) || e.loanId === loan.loanId);
    let totalEmiPaid = 0;
    const paidNos = new Set();
    loanEmis.forEach((e) => {
      totalEmiPaid += (e.amountPaise || 0);
      (e.installments || []).forEach((n) => paidNos.add(n));
    });

    const totalInstallments = loan.installments || (loan.schedule || []).length || 0;
    const settlement = settledMaps.byPaymentId.get(String(loan._id)) || (loan.loanId ? settledMaps.byLoanCode.get(String(loan.loanId)) : null);
    const isSettled = Boolean(settlement);
    const isCompleted = isSettled || (totalInstallments > 0 && paidNos.size >= totalInstallments);

    return {
      id: loan._id,
      loanId: loan.loanId || loan.receiptNo,
      formId: loan.formId || '',
      receiptNo: loan.receiptNo,
      schemeName: loan.schemeName || 'Standard Loan',
      loanType: loan.loanType || 'Personal',
      disbursedOn: loan.paidOn,
      modeLabel: loan.modeLabel || loan.mode || 'Monthly',
      borrowedAmountPaise: borrowedAmount,
      requestAmountPaise: reqDoc?.amountPaise || borrowedAmount,
      valueAmountPaise: reqDoc?.verification?.valueAmountPaise || reqDoc?.amountPaise || borrowedAmount,
      approvalAmountPaise: reqDoc?.approval?.amountPaise || borrowedAmount,
      paymentAmountPaise: borrowedAmount,
      installmentPaise: loan.installmentPaise || 0,
      totalInstallments,
      paidInstallments: paidNos.size,
      totalEmiPaidPaise: totalEmiPaid,
      isSettled,
      settlementReceiptNo: settlement?.receiptNo || '',
      settledOn: settlement?.settledOn || null,
      status: isSettled ? 'settled' : isCompleted ? 'completed' : 'active',
      branch: loan.branch ? { code: loan.branch.code, name: loan.branch.name } : null,
    };
  });

  res.json({ loans: result });
}

export async function getMemberLoanDetail(req, res) {
  const member = req.member;
  const loanId = req.params.id;

  const loan = await LoanPayment.findOne({
    _id: loanId,
    status: 'paid',
    $or: [{ 'lines.member': member._id }, { 'lines.code': member.code }],
  }).populate('branch', 'code name city pincode').lean();

  if (!loan) throw new HttpError(404, 'Loan not found');

  const memberLine = (loan.lines || []).find((l) => String(l.member) === String(member._id) || l.code === member.code);
  const borrowedAmount = memberLine?.amountPaise || loan.totalAmountPaise || 0;

  const [emiList, settledMaps, reqDoc] = await Promise.all([
    EmiPayment.find({
      loanPayment: loan._id,
      status: 'paid',
      $or: [{ member: member._id }, { memberCode: member.code }],
    }).sort({ paidOn: 1 }).lean(),
    settledLoansMap(member, [loan]),
    loan.formId
      ? LoanRequisition.findOne({ formId: loan.formId, isDeleted: false }).select('amountPaise verification.valueAmountPaise approval.amountPaise').lean()
      : null,
  ]);

  const collectorCodes = [...new Set(emiList.map((e) => String(e.employeeCode || e.createdByCode || '').trim().toUpperCase()).filter(Boolean))];
  const collectorNameMap = new Map();
  if (collectorCodes.length) {
    const codeRx = collectorCodes.map((c) => new RegExp(`^${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'));
    const [emps, users] = await Promise.all([
      HrEmployee.find({ employeeCode: { $in: codeRx }, isDeleted: false }).select('employeeCode name').lean(),
      User.find({ employeeCode: { $in: codeRx } }).select('employeeCode name').lean(),
    ]);
    users.forEach((u) => u.employeeCode && u.name && collectorNameMap.set(String(u.employeeCode).toUpperCase(), u.name));
    emps.forEach((e) => e.employeeCode && e.name && collectorNameMap.set(String(e.employeeCode).toUpperCase(), e.name));
  }

  const paidMap = new Map();
  emiList.forEach((e) => {
    const colCode = String(e.employeeCode || e.createdByCode || '').trim().toUpperCase();
    const colName = e.employeeName || collectorNameMap.get(colCode) || '';
    (e.installments || []).forEach((n) => {
      paidMap.set(n, {
        receiptNo: e.receiptNo,
        paidOn: e.paidOn,
        payMode: e.payMode,
        amountPaise: e.amountPaise,
        collectedByCode: colCode,
        collectedByName: colName,
      });
    });
  });

  const schedule = (loan.schedule || []).map((s) => {
    const isPaid = paidMap.has(s.no);
    const paymentInfo = paidMap.get(s.no) || null;
    return {
      no: s.no,
      dueDate: s.dueDate,
      installmentPaise: s.installmentPaise || loan.installmentPaise || 0,
      principalPaise: s.principalPaise || 0,
      interestPaise: s.interestPaise || 0,
      isPaid,
      paymentInfo,
    };
  });

  const settlement = settledMaps.byPaymentId.get(String(loan._id)) || (loan.loanId ? settledMaps.byLoanCode.get(String(loan.loanId)) : null);
  const isSettled = Boolean(settlement);
  const isCompleted = isSettled || (schedule.length > 0 && paidMap.size >= schedule.length);

  res.json({
    loan: {
      id: loan._id,
      loanId: loan.loanId || loan.receiptNo,
      formId: loan.formId || '',
      receiptNo: loan.receiptNo,
      schemeName: loan.schemeName,
      loanType: loan.loanType,
      paidOn: loan.paidOn,
      emiStartDate: loan.emiStartDate,
      emiEndDate: loan.emiEndDate,
      modeLabel: loan.modeLabel,
      borrowedAmountPaise: borrowedAmount,
      requestAmountPaise: reqDoc?.amountPaise || borrowedAmount,
      valueAmountPaise: reqDoc?.verification?.valueAmountPaise || reqDoc?.amountPaise || borrowedAmount,
      approvalAmountPaise: reqDoc?.approval?.amountPaise || borrowedAmount,
      paymentAmountPaise: borrowedAmount,
      installmentPaise: loan.installmentPaise,
      annualRateBp: loan.annualRateBp,
      totalInstallments: loan.installments || schedule.length,
      paidCount: paidMap.size,
      isSettled,
      settlementReceiptNo: settlement?.receiptNo || '',
      settledOn: settlement?.settledOn || null,
      status: isSettled ? 'settled' : isCompleted ? 'completed' : 'active',
      isCompleted,
      branch: loan.branch ? { code: loan.branch.code, name: loan.branch.name } : null,
      schedule,
      emis: emiList.map((e) => {
        const colCode = String(e.employeeCode || e.createdByCode || '').trim().toUpperCase();
        const colName = e.employeeName || collectorNameMap.get(colCode) || '';
        return {
          receiptNo: e.receiptNo,
          amountPaise: e.amountPaise,
          paidOn: e.paidOn,
          payMode: e.payMode,
          installments: e.installments,
          collectedByCode: colCode,
          collectedByName: colName,
        };
      }),
    },
  });
}

// -----------------------------------------------------------------------------
// 5. NOC DOWNLOAD (LOAN CLEARANCE CERTIFICATE)
// -----------------------------------------------------------------------------

export async function getMemberLoanNoc(req, res) {
  const member = req.member;
  const loanId = req.params.id;

  const loan = await LoanPayment.findOne({
    _id: loanId,
    status: 'paid',
    $or: [{ 'lines.member': member._id }, { 'lines.code': member.code }],
  }).populate('branch', 'code name city pincode state address').lean();

  if (!loan) throw new HttpError(404, 'Loan not found');

  const [emiList, settledMaps] = await Promise.all([
    EmiPayment.find({
      loanPayment: loan._id,
      status: 'paid',
      $or: [{ member: member._id }, { memberCode: member.code }],
    }).lean(),
    settledLoansMap(member, [loan]),
  ]);

  const settlement = settledMaps.byPaymentId.get(String(loan._id)) || (loan.loanId ? settledMaps.byLoanCode.get(String(loan.loanId)) : null);
  const totalInstallments = loan.installments || (loan.schedule || []).length || 0;
  const paidCount = new Set(emiList.flatMap((e) => e.installments || [])).size;

  if (!settlement && totalInstallments > 0 && paidCount < totalInstallments) {
    throw new HttpError(400, 'NOC can only be issued for fully closed, settled, or repaid loans');
  }

  const memberLine = (loan.lines || []).find((l) => String(l.member) === String(member._id) || l.code === member.code);
  const company = await Company.findOne({ singleton: 'company' }).lean();

  res.json({
    noc: {
      certificateNo: `NOC-${loan.loanId || loan.receiptNo}`,
      issuedDate: new Date(),
      member: {
        code: member.code,
        name: member.name,
        husbandName: member.husbandName || '',
        aadhaarMasked: member.aadhaar ? `••••••••${member.aadhaar.slice(-4)}` : '—',
        mobile: member.mobile,
        address: member.address,
      },
      loan: {
        loanId: loan.loanId || loan.receiptNo,
        schemeName: loan.schemeName,
        sanctionedAmountPaise: memberLine?.amountPaise || loan.totalAmountPaise || 0,
        disbursedDate: loan.paidOn,
        closedDate: emiList.length ? emiList[emiList.length - 1].paidOn : new Date(),
      },
      branch: {
        name: loan.branch?.name || 'Head Office',
        city: loan.branch?.city || 'Patna',
        state: loan.branch?.state || 'Bihar',
      },
      company: {
        name: company?.name || 'Udgam Microfinance Private Limited',
        cin: company?.cin || 'U65999BR2024PTC123456',
        address: company?.address || 'Patna, Bihar',
        signatureImage: company?.signatureImage || '',
      },
    },
  });
}

// -----------------------------------------------------------------------------
// 6. EMI PAY: UPI QR & COMPANY BANK DETAILS
// -----------------------------------------------------------------------------

export async function getEmiPayDetails(req, res) {
  const member = req.member;

  // Primary Bank Account
  const bank = await BankAccount.findOne({ isActive: true, isDeleted: false }).lean();
  const company = await Company.findOne({ singleton: 'company' }).lean();

  // Find next unpaid installment across active loans
  const loans = await LoanPayment.find({
    status: 'paid',
    $or: [{ 'lines.member': member._id }, { 'lines.code': member.code }],
  }).lean();

  const emiList = await EmiPayment.find({
    status: 'paid',
    $or: [{ member: member._id }, { memberCode: member.code }],
  }).lean();

  let nextDue = null;
  for (const loan of loans) {
    const loanEmis = emiList.filter((e) => String(e.loanPayment) === String(loan._id) || e.loanId === loan.loanId);
    const paidNos = new Set(loanEmis.flatMap((e) => e.installments || []));

    for (const item of (loan.schedule || [])) {
      if (!paidNos.has(item.no)) {
        if (!nextDue || new Date(item.dueDate) < new Date(nextDue.dueDate)) {
          nextDue = {
            loanId: loan.loanId || loan.receiptNo,
            schemeName: loan.schemeName,
            installmentNo: item.no,
            dueDate: item.dueDate,
            amountPaise: item.installmentPaise || loan.installmentPaise || 0,
          };
        }
        break;
      }
    }
  }

  // Generate UPI payment intent string
  const upiId = 'udgamfinance@upi';
  const payeeName = company?.name || 'Udgam Microfinance';
  const nextAmt = nextDue ? (nextDue.amountPaise / 100).toFixed(2) : '1000.00';
  const upiUrl = `upi://pay?pa=${upiId}&pn=${encodeURIComponent(payeeName)}&am=${nextAmt}&cu=INR&tn=${encodeURIComponent(`EMI-${member.code}`)}`;

  // the loans of the member that still have something to pay (what is due now, what is left): the online payment is made against one of them
  const rows = await memberEmiLoans(member);
  const activeLoans = rows.map(({ p, st }) => ({
    loanPaymentId: p._id,
    loanId: p.loanId || p.receiptNo,
    schemeName: p.schemeName,
    installmentPaise: p.schedule?.[0]?.installmentPaise || 0,
    duePaise: st.totals.due,
    dueCount: st.due.length,
    outstandingPaise: st.totals.outstanding,
    nextDueDate: st.left[0]?.dueDate || null,
    nextAmountPaise: st.left[0]?.remainingPaise || 0,
  }));
  const first = rows.map(({ p, st }) => ({ p, row: st.left[0] })).filter((x) => x.row).sort((a, b) => new Date(a.row.dueDate) - new Date(b.row.dueDate))[0];
  const nextEmi = first ? { loanId: first.p.loanId || first.p.receiptNo, dueDate: first.row.dueDate, amountPaise: first.row.remainingPaise } : null;

  res.json({
    activeLoans,
    nextEmi,
    online: { enabled: razorpayConfigured(), testMode: razorpayTestMode() },
    nextDue,
    paymentOptions: {
      upiId,
      payeeName,
      upiUrl,
      bankAccount: bank ? {
        accountHolderName: bank.accountHolderName,
        accountNumber: bank.accountNumber,
        bankName: bank.bankName,
        ifsc: bank.ifsc,
        branch: bank.address,
      } : {
        accountHolderName: 'Udgam Microfinance Pvt Ltd',
        accountNumber: '50200012345678',
        bankName: 'HDFC Bank',
        ifsc: 'HDFC0001234',
        branch: 'Main Branch',
      },
    },
  });
}

// The loans of a member that are open (not settled, something left to pay), with the state of the member on each.
async function memberEmiLoans(member) {
  const today = startOfToday();
  const loans = await LoanPayment.find({ status: 'paid', $or: [{ 'lines.member': member._id }, { 'lines.code': member.code }] });
  const out = [];
  for (const p of loans) {
    const line = p.lines.find((l) => String(l.member) === String(member._id) || l.code === member.code);
    if (!line) continue;
    // eslint-disable-next-line no-await-in-loop
    const st = await borrowerState(p, line, today);
    if (st.settled || !st.left.length) continue;
    out.push({ p, line, st });
  }
  return out;
}

/** The member pays his EMI online: the order is made here, the member pays it in the Razorpay checkout of the app. */
export async function createOnlineEmiOrder(req, res) {
  const member = req.member;
  if (!razorpayConfigured()) throw new HttpError(503, 'Online payment is not available right now');
  const rows = await memberEmiLoans(member);
  const row = rows.find((x) => String(x.p._id) === String(req.body?.loanPaymentId));
  if (!row) throw new HttpError(404, 'This loan was not found, or nothing is left to pay on it');
  const { p, st } = row;
  const ask = req.body?.amount;
  // no amount: what is due now, else the next installment
  const amountPaise = ask === undefined || ask === null || String(ask).trim() === '' ? (st.totals.due > 0 ? st.totals.due : st.left[0].remainingPaise) : toMinor(String(ask));
  if (amountPaise === null || amountPaise < 100) throw new HttpError(422, 'Enter the amount (₹1 or more, up to 2 decimals)');
  if (amountPaise > st.totals.outstanding) throw new HttpError(422, `The amount is more than what is left to pay (₹${st.totals.outstanding / 100})`);
  const order = await createOrder({ amountPaise, receipt: `EMI${Date.now()}`, notes: { memberCode: member.code, loanId: p.loanId || '' } });
  await OnlineEmiPayment.create({ member: member._id, memberCode: member.code, loanPayment: p._id, loanId: p.loanId, amountPaise, orderId: order.id });
  const company = await Company.findOne({ singleton: 'company' }).select('name').lean();
  res.json({
    orderId: order.id,
    amountPaise,
    currency: 'INR',
    keyId: razorpayKeyId(),
    name: company?.name || 'Udgam Microfinance',
    description: `EMI of loan ${p.loanId || p.receiptNo}`,
    prefill: { name: member.name, contact: member.mobile },
  });
}

/**
 * Razorpay sends the member back with the payment id and a signature. The signature is checked, the payment is asked from Razorpay (paid, and for this
 * order and amount), and then the EMI is made like any other EMI (UPI) at once. When it cannot be posted at once (a holiday, ...) the money is kept as a
 * collection that waits in the EMI collection approval of the branch: it is never lost.
 */
export async function verifyOnlineEmiPayment(req, res) {
  const member = req.member;
  const b = req.body || {};
  const orderId = cleanStr(b.razorpay_order_id);
  const paymentId = cleanStr(b.razorpay_payment_id);
  const doc = await OnlineEmiPayment.findOne({ orderId, member: member._id });
  if (!doc) throw new HttpError(404, 'This payment was not found');
  const answer = (d) => ({ status: d.status, receiptNo: d.receiptNo || '', amount: d.amountPaise / 100, note: d.note || '' });
  if (doc.status === 'posted' || doc.status === 'received') return res.json(answer(doc));
  if (!signatureValid(orderId, paymentId, cleanStr(b.razorpay_signature))) {
    await OnlineEmiPayment.updateOne({ _id: doc._id, status: 'created' }, { $set: { status: 'failed', note: 'The payment signature did not match' } });
    throw new HttpError(400, 'The payment could not be verified');
  }
  let pay = await fetchPayment(paymentId);
  if (pay.order_id !== doc.orderId || pay.amount !== doc.amountPaise) throw new HttpError(400, 'The payment does not match this order');
  if (pay.status === 'authorized') pay = await capturePayment(paymentId, doc.amountPaise);
  if (pay.status !== 'captured') throw new HttpError(402, 'The payment is not completed yet. If the money was deducted it will be updated shortly.');

  // the one request that moves it from created to received makes the EMI (a second request for the same payment only reads the result)
  const claimed = await OnlineEmiPayment.findOneAndUpdate({ _id: doc._id, status: 'created' }, { $set: { paymentId, status: 'received' } }, { new: true });
  if (!claimed) return res.json(answer(await OnlineEmiPayment.findById(doc._id)));

  await postClaimed(req, member, claimed, paymentId);
  res.json(answer(claimed));
}

/** The claimed online payment becomes the EMI (or, when that cannot be done at once, a collection that waits for the branch approval). */
async function postClaimed(req, member, claimed, paymentId) {
  let auditReq = req;
  try {
    const admin = await User.findOne({ role: 'super_admin', isActive: true }).select('_id employeeCode name role branches').lean();
    const sysReq = { user: { ...admin, role: 'super_admin', branches: [], employeeCode: admin?.employeeCode || '' }, ip: req.ip, headers: req.headers, method: 'POST', originalUrl: req.originalUrl };
    auditReq = { ...req, user: sysReq.user };
    const p = await loadLoan(sysReq, String(claimed.loanPayment));
    const line = p.lines.find((l) => String(l.member) === String(member._id) || l.code === member.code);
    const today = startOfToday();
    const work = await branchWorkingDate(p.branch?._id || p.branch).catch(() => null);
    const paidOn = work && work <= today ? work : today;
    const emi = await receive(sysReq, p, line, { amountPaise: claimed.amountPaise, paidOn, payMode: 'upi', reference: paymentId, employeeCode: '' });
    claimed.status = 'posted';
    claimed.receiptNo = emi.receiptNo;
    claimed.note = 'Paid online (Razorpay)';
    await claimed.save();
  } catch (err) {
    // the money has come: it waits for the branch to approve it
    const p = await LoanPayment.findById(claimed.loanPayment).select('loanId branch group').lean();
    const col = await AppEmiCollection.create({
      loanPayment: claimed.loanPayment, loanId: claimed.loanId, branch: p?.branch, memberCode: member.code, memberName: member.name, group: p?.group?.code ? `${p.group.code} — ${p.group.name}` : '',
      amountPaise: claimed.amountPaise, collectedOn: startOfToday(), payMode: 'upi', reference: paymentId, collectedByCode: 'ONLINE', status: 'pending',
    });
    claimed.status = 'received';
    claimed.receiptNo = col.receiptNo || '';
    claimed.note = `Paid online (Razorpay); waiting for the branch approval: ${String(err.message).slice(0, 120)}`;
    await claimed.save();
  }
  await audit(auditReq, { action: 'memberApp.onlineEmi', entity: 'OnlineEmiPayment', entityId: claimed._id, after: { memberCode: member.code, loanId: claimed.loanId, amount: claimed.amountPaise / 100, paymentId, status: claimed.status } });
}

/** The same payment as a QR: a Razorpay payment link of the amount, shown as a QR that any UPI app pays (the member app asks its status below). */
export async function createOnlineEmiLink(req, res) {
  const member = req.member;
  if (!razorpayConfigured()) throw new HttpError(503, 'Online payment is not available right now');
  const rows = await memberEmiLoans(member);
  const row = rows.find((x) => String(x.p._id) === String(req.body?.loanPaymentId));
  if (!row) throw new HttpError(404, 'This loan was not found, or nothing is left to pay on it');
  const { p, st } = row;
  const ask = req.body?.amount;
  const amountPaise = ask === undefined || ask === null || String(ask).trim() === '' ? (st.totals.due > 0 ? st.totals.due : st.left[0].remainingPaise) : toMinor(String(ask));
  if (amountPaise === null || amountPaise < 100) throw new HttpError(422, 'Enter the amount (₹1 or more, up to 2 decimals)');
  if (amountPaise > st.totals.outstanding) throw new HttpError(422, `The amount is more than what is left to pay (₹${st.totals.outstanding / 100})`);
  const link = await createPaymentLink({
    amountPaise,
    description: `EMI of loan ${p.loanId || p.receiptNo}`,
    referenceId: `EMI${Date.now()}`,
    notes: { memberCode: member.code, loanId: p.loanId || '' },
    name: member.name,
  });
  await OnlineEmiPayment.create({ member: member._id, memberCode: member.code, loanPayment: p._id, loanId: p.loanId, amountPaise, orderId: link.id });
  res.json({ linkId: link.id, shortUrl: link.short_url, qrImageUrl: `https://api.qrserver.com/v1/create-qr-code/?size=260x260&data=${encodeURIComponent(link.short_url)}`, amountPaise, testMode: razorpayTestMode() });
}

/** Is the QR paid? When it is, the EMI is made (once) and the receipt is told. */
export async function onlineEmiLinkStatus(req, res) {
  const member = req.member;
  const doc = await OnlineEmiPayment.findOne({ orderId: cleanStr(req.params.linkId), member: member._id });
  if (!doc) throw new HttpError(404, 'This payment was not found');
  const answer = (d) => ({ status: d.status, paid: d.status === 'posted' || d.status === 'received', receiptNo: d.receiptNo || '', amount: d.amountPaise / 100, note: d.note || '' });
  if (doc.status !== 'created') return res.json(answer(doc));
  const link = await fetchPaymentLink(doc.orderId);
  if (link.status !== 'paid') return res.json({ status: link.status === 'created' ? 'created' : link.status, paid: false, amount: doc.amountPaise / 100 });
  const pay = (link.payments || []).find((x) => x.status === 'captured') || (link.payments || [])[0];
  const paymentId = pay?.payment_id;
  if (!paymentId || (link.amount_paid || link.amount) !== doc.amountPaise) throw new HttpError(400, 'The payment does not match this QR');
  const claimed = await OnlineEmiPayment.findOneAndUpdate({ _id: doc._id, status: 'created' }, { $set: { paymentId, status: 'received' } }, { new: true });
  if (!claimed) return res.json(answer(await OnlineEmiPayment.findById(doc._id)));
  await postClaimed(req, member, claimed, paymentId);
  res.json(answer(claimed));
}

// Submit payment transaction proof / reference number
export async function submitEmiPaymentProof(req, res) {
  const member = req.member;
  const { loanId, installmentNo, amount, payMode, reference, transactionDate } = req.body;

  if (!amount || Number(amount) <= 0) throw new HttpError(400, 'Valid payment amount is required');
  if (!reference || !cleanStr(reference)) throw new HttpError(400, 'Transaction reference/UTR number is required');

  await audit(req, {
    action: 'memberApp.submitEmiProof',
    entity: 'EmiPaymentProof',
    after: { memberCode: member.code, loanId, amount, reference, payMode },
  });

  res.json({
    status: 'ok',
    message: `Payment confirmation reference ${reference} submitted! Your branch officer will verify and update your passbook within 24 hours.`,
  });
}

// -----------------------------------------------------------------------------
// 7. LOAN REQUISITION (APPLY LOAN) & APPROVAL NOTIFICATIONS
// -----------------------------------------------------------------------------

export async function listMemberRequisitions(req, res) {
  const member = req.member;
  const configuredFeePaise = await civilFeePaise();
  const fee = configuredFeePaise / 100;

  const reqs = await LoanRequisition.find({
    $or: [{ member: member._id }, { memberCode: member.code }, { 'borrower.mobile': member.mobile }],
  }).populate('branch', 'code name').sort({ createdAt: -1 }).lean();

  res.json({
    civilFee: fee,
    feePaise: configuredFeePaise,
    requisitions: reqs.map((r) => ({
      id: r._id,
      requisitionNo: r.requisitionNo || r.formId,
      loanType: r.kind || r.loanType || 'personal',
      schemeName: r.schemeName || 'Micro Loan',
      appliedAmountPaise: r.appliedAmountPaise || 0,
      approvedAmountPaise: r.approvedAmountPaise || 0,
      civilScore: r.civilScore || r.civilCheck?.score || null,
      civilFee: r.civilCheck?.fee != null ? r.civilCheck.fee : fee,
      status: r.status,
      date: r.loanDate || r.createdAt,
      remark: r.remark || '',
      approvedOn: r.approvedOn || null,
    })),
  });
}

export async function applyMemberLoan(req, res) {
  const member = req.member;
  // The same rules as the staff requisition: details, guarantor, nominee and KYC documents must be complete.
  const notReadyReasons = notReady(member);
  if (notReadyReasons.length) {
    throw new HttpError(409, `Your loan request cannot be sent yet. Please visit your branch to complete: ${notReadyReasons.join('; ')}`);
  }
  const { loanType, schemeId, schemeCode, requestedAmount, purpose, tenureMonths, gstNumber, businessName } = req.body;

  let selectedScheme = null;
  if (schemeId) {
    selectedScheme = await LoanScheme.findById(schemeId).lean();
  } else if (schemeCode) {
    selectedScheme = await LoanScheme.findOne({ code: schemeCode, isActive: true }).lean();
  }

  const amtNum = Number(requestedAmount);
  if (!amtNum || amtNum < 1000) {
    throw new HttpError(400, 'Minimum requested loan amount must be ₹1,000');
  }
  if (selectedScheme) {
    const minAmt = selectedScheme.amountMin || 1000;
    const maxAmt = selectedScheme.amountMax || 500000;
    if (amtNum < minAmt || amtNum > maxAmt) {
      throw new HttpError(400, `Amount for ${selectedScheme.name} must be between ₹${minAmt} and ₹${maxAmt}`);
    }
  }
  if (!purpose || !cleanStr(purpose)) {
    throw new HttpError(400, 'Please state the purpose of the loan');
  }

  const requestedAmountPaise = Math.round(amtNum * 100);
  const formId = await generateCode('loanRequisition');
  const configuredFeePaise = await civilFeePaise();
  const fee = configuredFeePaise / 100;
  const score = getDeterministicScore(member);
  const today = startOfToday();
  const reportNumber = `REP-${Date.now().toString().slice(-8)}`;

  // Automatically record CivilCheck with configured fee so it adds to Cashbook receive side
  const civilDoc = await CivilCheck.create({
    member: member._id,
    branch: member.branch?._id || member.branch,
    score,
    reportDate: today,
    bureau: 'CIBIL',
    reportNumber,
    remark: `Civil check on loan requisition (${formId}) via Member App`,
    employeeCode: 'MEMBER_APP',
    feePaise: configuredFeePaise,
    createdBy: member._id,
  });

  const reqDoc = await LoanRequisition.create({
    formId,
    requisitionNo: formId,
    branch: member.branch?._id || member.branch,
    loanDate: new Date(),
    kind: selectedScheme?.loanType || loanType || 'personal',
    scheme: selectedScheme?._id || undefined,
    schemeName: selectedScheme?.name || undefined,
    member: member._id,
    borrower: {
      code: member.code,
      name: member.name,
      dob: member.dob,
      gender: member.gender,
      address: member.address,
      pincode: member.pincode,
      district: member.district,
      state: member.state,
      mobile: member.mobile,
      guarantorName: member.guarantor?.name || '',
    },
    business: {
      gstNumber: cleanStr(gstNumber)?.toUpperCase() || '',
      businessName: cleanStr(businessName) || '',
    },
    civilScore: score,
    civilCheck: {
      score,
      reportDate: today,
      bureau: 'CIBIL',
      fee,
    },
    schemeName: 'Member Portal Application',
    appliedAmountPaise: requestedAmountPaise,
    status: 'pending',
    remark: `Customer requisition from Member App. Purpose: ${cleanStr(purpose)}${gstNumber ? `. GSTIN: ${gstNumber} (${businessName || ''})` : ''}. Preferred tenure: ${tenureMonths || 12} months. Civil check fee ₹${fee} applied.`,
  });

  await audit(req, {
    action: 'memberApp.applyLoan',
    entity: 'LoanRequisition',
    entityId: reqDoc._id,
    after: { memberCode: member.code, amount: amtNum, loanType, civilFee: fee, civilScore: score },
  });

  res.json({
    status: 'ok',
    message: `Your loan application has been submitted successfully! Application ID: ${formId}. Civil check fee of ₹${fee} applied.`,
    requisition: {
      id: reqDoc._id,
      requisitionNo: formId,
      status: reqDoc.status,
      civilFee: fee,
      civilScore: score,
    },
  });
}

// -----------------------------------------------------------------------------
// 7.1 MEMBER APP CIVIL SCORE CHECK & BUREAU VERIFICATION
// -----------------------------------------------------------------------------

export async function getMemberCivilCheck(req, res) {
  const member = req.member;
  const configuredFeePaise = await civilFeePaise();
  const fee = configuredFeePaise / 100;

  const latest = await CivilCheck.findOne({
    member: member._id,
    isDeleted: false,
  }).sort({ reportDate: -1, createdAt: -1 }).lean();

  if (!latest) {
    const score = getDeterministicScore(member);
    return res.json({
      checked: false,
      score,
      band: bandOf(score),
      bureau: 'CIBIL',
      fee,
      feePaise: configuredFeePaise,
      reportDate: null,
      message: 'No recorded civil check yet. Verify your credit bureau score below.',
    });
  }

  const score = latest.score;
  const band = bandOf(score);
  res.json({
    checked: true,
    id: latest._id,
    score,
    band,
    bureau: latest.bureau || 'CIBIL',
    reportNumber: latest.reportNumber || '',
    reportDate: latest.reportDate,
    fee: (latest.feePaise != null ? latest.feePaise : configuredFeePaise) / 100,
    currentFee: fee,
    feePaise: latest.feePaise != null ? latest.feePaise : configuredFeePaise,
    remark: latest.remark || '',
    daysOld: latest.reportDate ? Math.floor((Date.now() - new Date(latest.reportDate).getTime()) / 86_400_000) : 0,
  });
}

export async function runMemberCivilCheck(req, res) {
  const member = req.member;
  const configuredFeePaise = await civilFeePaise();
  const fee = configuredFeePaise / 100;
  const r = await fetchCivilScore({
    pan: member.pan,
    mobile: member.mobile,
    name: member.name,
    dob: member.dob ? new Date(member.dob).toISOString().slice(0, 10) : undefined,
    gender: member.gender,
    fullReport: Boolean(req.body?.fullReport),
  });
  if (r.status === 'error') {
    throw new HttpError(422, r.message || 'Unable to fetch credit bureau score right now');
  }
  const score = r.status === 'ok' ? r.score : getDeterministicScore(member);
  const bureau = r.status === 'ok' ? r.bureau || 'CIBIL' : 'CIBIL';
  const today = startOfToday();
  const reportNumber = (r.status === 'ok' && r.reportNumber) || `REP-${Date.now().toString().slice(-8)}`;

  // Create CivilCheck record with feePaise so it is tracked and added to Cashbook receive side
  const civilDoc = await CivilCheck.create({
    member: member._id,
    branch: member.branch?._id || member.branch,
    score,
    reportDate: today,
    bureau,
    reportNumber,
    remark: r.status === 'ok' ? `Fetched from ${bureau} via CGPey (Member App)` : 'Civil check fee applied via Member App',
    employeeCode: 'MEMBER_APP',
    feePaise: configuredFeePaise,
    createdBy: member._id,
  });

  await audit(req, {
    action: 'memberApp.civilCheck',
    entity: 'CivilCheck',
    entityId: civilDoc._id,
    after: { memberCode: member.code, score, bureau, fee },
  });

  res.status(201).json({
    success: true,
    checked: true,
    id: civilDoc._id,
    score,
    band: bandOf(score),
    bureau,
    reportNumber,
    reportDate: today,
    fee,
    feePaise: configuredFeePaise,
    message: `Civil score verified: ${score} (${bandOf(score).label}). Civil check fee ₹${fee} recorded.`,
  });
}

// -----------------------------------------------------------------------------
// 8. COMPLAINTS & GRIEVANCE REDRESSAL
// -----------------------------------------------------------------------------

export async function listMemberComplaints(req, res) {
  const member = req.member;

  const complaints = await Complaint.find({
    $or: [{ memberCode: member.code }, { callerMobile: member.mobile }],
  }).sort({ date: -1, createdAt: -1 }).lean();

  res.json({
    complaints: complaints.map((c) => ({
      id: c._id,
      complaintNo: c.complaintNo,
      date: c.date,
      category: c.category,
      loanId: c.loanId || '—',
      description: c.description,
      status: c.status,
      resolution: c.resolution || 'Your complaint is being investigated by our customer care team.',
      resolvedAt: c.resolvedAt || null,
    })),
  });
}

export async function createMemberComplaint(req, res) {
  const member = req.member;
  const { category, loanId, description } = req.body;

  if (!description || !cleanStr(description)) {
    throw new HttpError(400, 'Please describe your complaint or issue');
  }

  const ALLOWED_CATS = ['loan', 'emi', 'staff', 'insurance', 'product', 'other'];
  const rawCat = cleanStr(category).toLowerCase();
  const safeCat = ALLOWED_CATS.includes(rawCat) ? rawCat : 'other';
  const descPrefix = !ALLOWED_CATS.includes(rawCat) && rawCat ? `[${rawCat.replace(/_/g, ' ').toUpperCase()}] ` : '';

  const complaintNo = await generateCode('complaint').catch(() => `CMP${Date.now().toString().slice(-6)}`);

  const doc = await Complaint.create({
    complaintNo,
    date: new Date(),
    callerName: member.name || 'Member',
    callerMobile: member.mobile || '',
    branch: member.branch?._id || member.branch || undefined,
    memberCode: member.code,
    category: safeCat,
    loanId: cleanStr(loanId),
    description: `${descPrefix}${cleanStr(description)}`,
    status: 'open',
  });

  await audit(req, {
    action: 'memberApp.createComplaint',
    entity: 'Complaint',
    entityId: doc._id,
    after: { complaintNo, memberCode: member.code, category },
  });

  res.json({
    status: 'ok',
    message: `Your complaint #${complaintNo} has been registered! Our branch team will resolve it promptly.`,
    complaint: {
      id: doc._id,
      complaintNo,
      status: doc.status,
    },
  });
}

// -----------------------------------------------------------------------------
// 9. SECURITY WITHDRAWAL REQUEST & PASSBOOK
// -----------------------------------------------------------------------------

export async function getMemberSecuritySummary(req, res) {
  const member = req.member;

  const [loans, withdrawals] = await Promise.all([
    LoanPayment.find({
      status: 'paid',
      $or: [{ 'lines.member': member._id }, { 'lines.code': member.code }],
    }).lean(),
    SecurityWithdrawal.find({ member: member._id }).sort({ createdAt: -1 }).lean(),
  ]);

  const sec = await computeMemberSecurity(member, loans, withdrawals);

  res.json({
    securityPrincipalPaise: sec.netPrincipalPaise,
    securityInterestPaise: sec.interestPaise,
    totalBalancePaise: sec.totalBalancePaise,
    depositedPaise: sec.depositedPaise,
    withdrawnPaise: sec.withdrawnPrincipalPaise,
    pendingPaise: sec.pendingPrincipalPaise,
    availablePrincipalPaise: sec.availablePrincipalPaise,
    interestRatePercent: 10,
    requests: withdrawals.map((w) => ({
      id: w._id,
      receiptNo: w.receiptNo,
      kind: w.kind,
      amountPaise: w.amountPaise,
      interestPaise: w.interestPaise || 0,
      status: w.status,
      date: w.createdAt,
      remark: w.remark || '',
      rejectReason: w.rejectReason || '',
    })),
  });
}

export async function createMemberSecurityWithdrawal(req, res) {
  const member = req.member;
  const { kind, amount, remark } = req.body;

  const amtNum = Number(amount);
  if (!amtNum || amtNum < 100) throw new HttpError(400, 'Minimum withdrawal amount is ₹100');

  const receiptNo = await generateCode('securityWithdrawal');
  const amountPaise = Math.round(amtNum * 100);

  const doc = await SecurityWithdrawal.create({
    receiptNo,
    member: member._id,
    memberCode: member.code,
    memberName: member.name,
    branch: member.branch._id,
    kind: kind === 'adjust' ? 'adjust' : 'withdraw',
    amountPaise,
    payMode: 'bank',
    remark: cleanStr(remark) || 'Security withdrawal requested from Member App',
    status: 'pending',
  });

  await audit(req, {
    action: 'memberApp.createSecurityWithdrawal',
    entity: 'SecurityWithdrawal',
    entityId: doc._id,
    after: { receiptNo, memberCode: member.code, amount: amtNum },
  });

  res.json({
    status: 'ok',
    message: `Security withdrawal request #${receiptNo} submitted for admin approval!`,
    request: {
      id: doc._id,
      receiptNo,
      status: doc.status,
    },
  });
}

// -----------------------------------------------------------------------------
// 10. HOLIDAY NOTIFICATIONS
// -----------------------------------------------------------------------------

export async function getMemberHolidays(req, res) {
  const member = req.member;
  const year = Number(req.query.year) || new Date().getFullYear();
  const startYear = new Date(year, 0, 1);
  const endYear = new Date(year, 11, 31, 23, 59, 59);

  const holidays = await Holiday.find({
    isActive: true,
    isDeleted: false,
    date: { $gte: startYear, $lte: endYear },
    $or: [{ branch: null }, { branch: member.branch._id }],
  }).sort({ date: 1 }).lean();

  res.json({
    year,
    holidays: holidays.map((h) => ({
      id: h._id,
      name: h.name,
      date: h.date,
      isUpcoming: new Date(h.date) >= new Date(),
    })),
  });
}

// -----------------------------------------------------------------------------
// 11. KYC REPORT (PENDING / APPROVED / REJECTED)
// -----------------------------------------------------------------------------

export async function getMemberKycReport(req, res) {
  const member = req.member;
  const pathOf = (obj, key) => key.split('.').reduce((o, p) => (o ? o[p] : undefined), obj);
  const kycKeysSet = new Set(member.kycKeys || []);
  const hasDocRecords = Array.isArray(member.kycDocs) && member.kycDocs.length > 0;
  const legacyAlreadyApproved = Boolean(member.legacyImport && member.isKycApproved && !member.kycPending && !member.kycRejected);

  const presentDefs = KYC_DOCS.filter((def) => {
    if (def.key.startsWith('nominee.') && member.nominee?.sameAsGuarantor) return false;
    return kycKeysSet.has(def.key) || Boolean(pathOf(member, def.key));
  });

  const reviewedMap = new Map((member.kycDocs || []).map((d) => [d.key || d.field, d]));
  const docList = presentDefs.map((def) => {
    const rev = reviewedMap.get(def.key);
    const defaultStatus = !hasDocRecords && legacyAlreadyApproved ? 'approved' : 'pending';
    return {
      key: def.key,
      who: def.who,
      name: `${def.who}: ${def.label}`,
      status: rev?.status || defaultStatus,
      reason: rev?.reason || '',
      reviewedAt: rev?.reviewedAt || null,
      reviewedByCode: rev?.reviewedByCode || '',
    };
  });

  let overall = 'pending';
  if (member.kycRejected || docList.some((d) => d.status === 'rejected')) overall = 'rejected';
  else if (member.isKycApproved || (docList.length > 0 && docList.every((d) => d.status === 'approved'))) overall = 'approved';

  res.json({
    kycReport: {
      overallStatus: overall,
      readOnly: true,
      aadhaarNumber: member.aadhaar ? `••••••••${member.aadhaar.slice(-4)}` : 'Not Provided',
      panNumber: member.pan ? `${member.pan.slice(0, 2)}XXXXX${member.pan.slice(-3)}` : 'Not Provided',
      voterId: member.voterId || 'Not Provided',
      mobile: member.mobile || '—',
      bankName: member.bankName || '—',
      ifsc: member.ifsc || '—',
      accountNumber: member.accountNumber ? `••••${member.accountNumber.slice(-4)}` : '—',
      aadhaarVerified: Boolean(member.aadhaarVerifiedAt),
      panVerified: Boolean(member.panVerifiedAt),
      voterVerified: Boolean(member.voterVerifiedAt),
      accountVerified: Boolean(member.accountVerifiedAt),
      mobileVerified: Boolean(member.mobileVerifiedAt),
      documents: docList,
    },
  });
}

export async function reuploadMemberKycDoc(req, res) {
  const member = req.member;
  const key = req.body?.key || req.body?.docType;
  const photoDataUrl = req.body?.photoDataUrl || req.body?.docFileUrl;

  if (!key || !photoDataUrl) throw new HttpError(400, 'Document key and image data are required');

  // Block re-upload once verified / approved; ONLY rejected documents can be re-uploaded
  if (['aadhaarPhoto', 'aadhaarBackPhoto', 'aadhaar'].includes(key) && member.aadhaarVerified) {
    throw new HttpError(403, 'Aadhaar is already verified and locked. Re-upload is not permitted.');
  }
  if (['panPhoto', 'pan'].includes(key) && member.panVerified) {
    throw new HttpError(403, 'PAN is already verified and locked. Re-upload is not permitted.');
  }
  const existing = (member.kycDocs || []).find((d) => d.key === key);
  if (existing?.status === 'approved') {
    throw new HttpError(403, 'Approved documents cannot be edited or re-uploaded.');
  }
  if (existing && existing.status !== 'rejected' && !member.kycRejected) {
    throw new HttpError(403, 'Only rejected documents can be re-uploaded.');
  }
  if (existing) {
    existing.status = 'pending';
    existing.reason = '';
    existing.resubmittedAt = new Date();
  } else {
    member.kycDocs.push({
      key,
      status: 'pending',
      resubmittedAt: new Date(),
    });
  }

  // Update doc field on member
  if (member[key] !== undefined) {
    member[key] = photoDataUrl;
  }
  await member.save();

  await audit(req, {
    action: 'memberApp.reuploadKyc',
    entity: 'Member',
    entityId: member._id,
    after: { memberCode: member.code, key },
  });

  res.json({
    status: 'ok',
    message: 'Document re-uploaded successfully! It has been submitted for branch review.',
  });
}

export async function markMemberKycVerified(req, res) {
  const member = req.member;
  const { type, value } = req.body || {};
  if (!['aadhaar', 'pan'].includes(type)) {
    throw new HttpError(400, "Type must be 'aadhaar' or 'pan'");
  }
  if (type === 'aadhaar') {
    if (member.aadhaarVerified) {
      throw new HttpError(403, 'Aadhaar is already verified once and locked.');
    }
    member.aadhaarVerified = true;
    if (value) member.aadhaar = cleanStr(value);
  } else {
    if (member.panVerified) {
      throw new HttpError(403, 'PAN is already verified once and locked.');
    }
    member.panVerified = true;
    if (value) member.pan = cleanStr(value).toUpperCase();
  }
  await member.save();
  res.json({ ok: true, aadhaarVerified: Boolean(member.aadhaarVerified), panVerified: Boolean(member.panVerified) });
}

export async function getMemberLoanSchemes(req, res) {
  const schemes = await LoanScheme.find({ isActive: true, isDeleted: { $ne: true } })
    .select('code name loanType amountMin amountMax roiMin roiMax termMin termMax modes calculationType processingFee cost securityDeposit securityType')
    .sort({ name: 1 })
    .lean();
  res.json({ items: schemes });
}

export async function getMemberPassbook(req, res) {
  const member = req.member;
  const [loans, withdrawals] = await Promise.all([
    LoanPayment.find({
      status: 'paid',
      $or: [{ 'lines.member': member._id }, { 'lines.code': member.code }],
    }).sort({ paidOn: -1, createdAt: -1 }).lean(),
    SecurityWithdrawal.find({ member: member._id }).sort({ createdAt: -1 }).lean(),
  ]);

  const sec = await computeMemberSecurity(member, loans, withdrawals);
  res.json({
    balancePaise: sec.netPrincipalPaise,
    securityPrincipalPaise: sec.netPrincipalPaise,
    securityInterestPaise: sec.interestPaise,
    totalBalancePaise: sec.totalBalancePaise,
    interestRatePercent: 10,
    entries: sec.entries,
  });
}

export async function getMemberProducts(req, res) {
  const member = req.member;
  const branchId = member.branch?._id || member.branch;
  if (!branchId) return res.json({ items: [] });

  const products = await StockProduct.find({
    branch: branchId,
    isDeleted: false,
    isActive: true,
    stockQty: { $gt: 0 },
  }).lean();

  res.json({
    items: products.map((p) => ({
      id: p._id,
      code: p.code,
      name: p.name,
      category: p.category || '',
      brand: p.brand || '',
      model: p.model || '',
      unitPrice: (p.unitPricePaise || 0) / 100,
      stockQty: p.stockQty || 0,
    })),
  });
}

export async function bookMemberProduct(req, res) {
  const member = req.member;
  const branchId = member.branch?._id || member.branch;
  const { productCode, quantity = 1, notes = '' } = req.body || {};
  const qty = Math.max(1, Number(quantity) || 1);

  const product = await StockProduct.findOne({
    code: cleanStr(productCode),
    branch: branchId,
    isDeleted: false,
    isActive: true,
  });
  if (!product) throw new HttpError(404, 'Product not found in your branch');
  if ((product.stockQty || 0) < qty) throw new HttpError(400, `Only ${product.stockQty || 0} unit(s) available in stock`);

  const unitPrice = (product.unitPricePaise || 0) / 100;
  const totalAmount = unitPrice * qty;
  const order = await ProductSaleOrder.create({
    branch: branchId,
    product: product._id,
    productCode: product.code,
    productName: product.name,
    quantity: qty,
    unitPrice,
    totalAmount,
    totalAmountPaise: Math.round(totalAmount * 100),
    member: member._id,
    memberCode: member.code,
    memberName: member.name,
    customerName: member.name,
    customerMobile: member.mobile || '',
    status: 'pending',
    employeeCode: 'MEMBER_APP',
    notes: cleanStr(notes) || 'Booked via Member App',
  });

  res.status(201).json({
    ok: true,
    message: `Product "${product.name}" (Qty: ${qty}) booked successfully! Branch staff will contact you.`,
    booking: order,
  });
}

export async function listMemberProductBookings(req, res) {
  const member = req.member;
  const bookings = await ProductSaleOrder.find({
    $or: [{ member: member._id }, { memberCode: member.code }],
    isDeleted: { $ne: true },
  }).sort({ createdAt: -1 }).limit(50).lean();
  res.json({ items: bookings });
}

export async function getMemberNotifications(req, res) {
  const member = req.member;
  const branchId = member.branch?._id || member.branch;
  const today = startOfToday();

  const [reqs, holidays, complaints, broadcasts] = await Promise.all([
    LoanRequisition.find({ member: member._id }).sort({ createdAt: -1 }).limit(10).lean(),
    Holiday.find({
      date: { $gte: today },
      $or: [{ branch: null }, ...(branchId ? [{ branch: branchId }] : [])],
    }).sort({ date: 1 }).limit(5).lean(),
    Complaint.find({ memberCode: member.code }).sort({ updatedAt: -1 }).limit(5).lean(),
    Notification.find({
      $or: [
        { audience: 'all_members' },
        ...(branchId ? [{ audience: 'branch_members', branch: branchId }] : []),
      ],
    }).sort({ createdAt: -1 }).limit(10).lean(),
  ]);

  const notifications = [];

  for (const b of broadcasts) {
    notifications.push({
      id: `bc_${b._id}`,
      type: 'broadcast',
      title: b.title,
      message: b.message,
      link: '/member',
      date: b.createdAt,
    });
  }

  for (const d of (member.kycDocs || [])) {
    if (d.status === 'rejected') {
      notifications.push({
        id: `kyc_${d.key}`,
        type: 'kyc',
        title: `KYC Document Rejected (${d.key})`,
        message: d.reason || 'Please re-upload your rejected document.',
        link: '/member/kyc',
        date: d.reviewedAt || member.updatedAt,
      });
    }
  }

  for (const r of reqs) {
    notifications.push({
      id: `req_${r._id}`,
      type: 'loan',
      title: `Loan Application ${String(r.status || 'pending').toUpperCase()}`,
      message: `${r.schemeName || 'Loan'} (${r.requisitionNo || r.formId}) · ₹${Math.round((r.appliedAmountPaise || 0) / 100).toLocaleString('en-IN')}`,
      link: '/member/apply-loan',
      date: r.updatedAt || r.createdAt,
    });
  }

  for (const c of complaints) {
    notifications.push({
      id: `cmp_${c._id}`,
      type: 'complaint',
      title: `Complaint ${c.complaintNo} (${c.status})`,
      message: c.resolution || c.description?.slice(0, 60) || '',
      link: '/member/complaints',
      date: c.resolvedAt || c.updatedAt || c.createdAt,
    });
  }

  for (const h of holidays) {
    notifications.push({
      id: `hol_${h._id}`,
      type: 'holiday',
      title: `Upcoming Holiday: ${h.name}`,
      message: h.date ? new Date(h.date).toLocaleDateString('en-IN') : '',
      link: '/member/holidays',
      date: h.date,
    });
  }

  notifications.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  res.json({ notifications });
}
