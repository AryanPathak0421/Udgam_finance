import { Router } from 'express';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { Member } from '../../models/Member.js';
import { asyncHandler as h } from '../../utils/http.js';
import {
  lookupMember,
  registerMemberMpin,
  loginWithMpin,
  sendLoginOtp,
  verifyLoginOtp,
  forgotMemberMpinSendOtp,
  forgotMemberMpinVerify,
  getMemberProfile,
  getMemberDashboard,
  getMemberSynopsis,
  getMemberLoans,
  getMemberLoanDetail,
  getMemberLoanNoc,
  getEmiPayDetails,
  submitEmiPaymentProof,
  createOnlineEmiOrder,
  verifyOnlineEmiPayment,
  createOnlineEmiLink,
  onlineEmiLinkStatus,
  listMemberRequisitions,
  applyMemberLoan,
  listMemberComplaints,
  createMemberComplaint,
  getMemberSecuritySummary,
  getMemberPassbook,
  createMemberSecurityWithdrawal,
  getMemberHolidays,
  getMemberKycReport,
  reuploadMemberKycDoc,
  markMemberKycVerified,
  getMemberLoanSchemes,
  getMemberProducts,
  bookMemberProduct,
  listMemberProductBookings,
  getMemberNotifications,
  getMemberCivilCheck,
  runMemberCivilCheck,
} from './memberAppController.js';
import { readAuthToken, clearAuthCookie } from '../../utils/authCookies.js';

const JWT_SECRET = process.env.JWT_SECRET;

// Member authentication middleware
export async function requireMemberAuth(req, res, next) {
  try {
    const token = readAuthToken(req, ['member']);

    if (!token) return res.status(401).json({ message: 'Member not signed in' });

    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch (e) {
      return res.status(401).json({ message: 'Session expired or invalid. Please sign in again.' });
    }

    const memberId = decoded.memberId || (decoded.role === 'member' ? decoded.id : null);
    if (!memberId && !decoded.memberCode) {
      return res.status(401).json({ message: 'Session expired. Please sign in again.' });
    }

    let member = null;
    if (memberId) {
      member = await Member.findOne({ _id: memberId, isDeleted: false })
        .populate('branch', 'code name city pincode state address phone');
    } else if (decoded.memberCode) {
      member = await Member.findOne({ code: decoded.memberCode, isDeleted: false })
        .populate('branch', 'code name city pincode state address phone');
    }

    if (!member || !member.isActive) {
      return res.status(403).json({ message: 'Member account is inactive or not found' });
    }
    if (member.isBlocked) {
      return res.status(403).json({ message: 'Member account is blocked. Please visit your branch.' });
    }

    req.member = member;
    next();
  } catch (err) {
    return res.status(401).json({ message: 'Session expired or invalid. Please sign in again.' });
  }
}

const router = Router();

// 1. Public Auth Routes
router.post('/auth/lookup', h(lookupMember));
router.post('/auth/register', h(registerMemberMpin));
router.post('/auth/login', h(loginWithMpin));
router.post('/auth/logout', (req, res) => {
  clearAuthCookie(res, 'member');
  res.json({ status: 'ok', message: 'Signed out successfully' });
});
const otpLimit = (limit) => rateLimit({ windowMs: 15 * 60 * 1000, limit, standardHeaders: true, legacyHeaders: false });
router.post('/auth/login-otp/send', otpLimit(8), h(sendLoginOtp));
router.post('/auth/login-otp/verify', otpLimit(20), h(verifyLoginOtp));
router.post('/auth/forgot-mpin/send-otp', otpLimit(8), h(forgotMemberMpinSendOtp));
router.post('/auth/forgot-mpin/reset', otpLimit(20), h(forgotMemberMpinVerify));

// 2. Protected Member Core Routes
router.get('/profile', requireMemberAuth, h(getMemberProfile));
router.get('/dashboard', requireMemberAuth, h(getMemberDashboard));
router.get('/synopsis', requireMemberAuth, h(getMemberSynopsis));
router.get('/civil-check', requireMemberAuth, h(getMemberCivilCheck));
router.post('/civil-check', requireMemberAuth, h(runMemberCivilCheck));

// 3. Loans & Deep Tracking & NOC
router.get('/loans', requireMemberAuth, h(getMemberLoans));
router.get('/loans/:id', requireMemberAuth, h(getMemberLoanDetail));
router.get('/loans/:id/noc', requireMemberAuth, h(getMemberLoanNoc));

// 4. EMI Pay
router.get('/emi-pay/details', requireMemberAuth, h(getEmiPayDetails));
router.post('/emi-pay/submit-proof', requireMemberAuth, h(submitEmiPaymentProof));
router.post('/emi-pay/online/order', requireMemberAuth, h(createOnlineEmiOrder));
router.post('/emi-pay/online/verify', requireMemberAuth, h(verifyOnlineEmiPayment));
router.post('/emi-pay/online/link', requireMemberAuth, h(createOnlineEmiLink));
router.get('/emi-pay/online/link/:linkId', requireMemberAuth, h(onlineEmiLinkStatus));

// 5. Loan Requisitions & Approval Notifications
router.get('/requisitions', requireMemberAuth, h(listMemberRequisitions));
router.post('/requisitions', requireMemberAuth, h(applyMemberLoan));
router.post('/apply-loan', requireMemberAuth, h(applyMemberLoan));

// 6. Complaints & Grievance
router.get('/complaints', requireMemberAuth, h(listMemberComplaints));
router.post('/complaints', requireMemberAuth, h(createMemberComplaint));

// 7. Security Deposit & Passbook & Withdrawal
router.get('/security/summary', requireMemberAuth, h(getMemberSecuritySummary));
router.get('/passbook', requireMemberAuth, h(getMemberPassbook));
router.get('/loan-schemes', requireMemberAuth, h(getMemberLoanSchemes));
router.post('/kyc/mark-verified', requireMemberAuth, h(markMemberKycVerified));
router.get('/products', requireMemberAuth, h(getMemberProducts));
router.post('/products/book', requireMemberAuth, h(bookMemberProduct));
router.get('/products/bookings', requireMemberAuth, h(listMemberProductBookings));
router.get('/notifications', requireMemberAuth, h(getMemberNotifications));
router.post('/security/withdraw', requireMemberAuth, h(createMemberSecurityWithdrawal));

// 8. Holidays & KYC
router.get('/holidays', requireMemberAuth, h(getMemberHolidays));
router.get('/kyc', requireMemberAuth, h(getMemberKycReport));
router.post('/kyc/reupload', requireMemberAuth, h(reuploadMemberKycDoc));

export default router;
