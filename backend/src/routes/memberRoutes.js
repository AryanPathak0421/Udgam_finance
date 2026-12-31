import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth, requireMenu, requireRole } from '../middleware/auth.js';
import { asyncHandler as h } from '../utils/http.js';
import { checkAccount, checkMemberDuplicate, memberOptions, districts, sendOtp, verifyOtp, createMember, listMembers, getMember, savePerson, employeeOptions, changeGuarantor, decideGuarantorChange, listPendingGuarantorChanges, setBlocked, revertUnblockCredit, synopsis, updateMember, completeMember, pincodeInfo, ifscInfo, listKyc, getKyc, reviewKyc, reuploadKyc, sendPhoneUpdateOtp, requestPhoneUpdate, getJoiningFeeSettings, saveJoiningFeeSettings, deleteMember } from '../controllers/memberController.js';

const router = Router();

const READ = ['super_admin', 'admin', 'branch_manager', 'loan_officer', 'field_officer', 'collection_officer', 'accountant', 'viewer'];
const CREATE = ['super_admin', 'admin', 'branch_manager', 'loan_officer', 'field_officer', 'collection_officer'];

const otpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });

router.get('/members/options', requireAuth, requireRole(...READ), memberOptions);
router.get('/members/joining-fee', requireAuth, requireRole(...READ), h(getJoiningFeeSettings));
router.put('/members/joining-fee', requireAuth, requireRole('super_admin', 'admin'), h(saveJoiningFeeSettings));
router.get('/members/employees', requireAuth, requireRole(...READ), h(employeeOptions));
router.get('/members/check-account', requireAuth, requireRole(...READ), h(checkAccount));
router.get('/members/check-duplicate', requireAuth, requireRole(...READ), h(checkMemberDuplicate));
router.get('/members/lookup/pincode/:pin', requireAuth, requireRole(...READ), h(pincodeInfo));
router.get('/members/lookup/ifsc/:code', requireAuth, requireRole(...READ), h(ifscInfo));
router.get('/members/districts', requireAuth, requireRole(...READ), districts);
router.post('/members/otp/send', requireAuth, requireRole(...CREATE), otpLimiter, h(sendOtp));
router.post('/members/otp/verify', requireAuth, requireRole(...CREATE), otpLimiter, h(verifyOtp));
router.get('/members', requireAuth, requireRole(...READ), h(listMembers));
router.post('/members', requireAuth, requireRole(...CREATE), h(createMember));
router.put('/members/:id/guarantor', requireAuth, requireRole(...CREATE), h(savePerson('guarantor')));
router.put('/members/:id/nominee', requireAuth, requireRole(...CREATE), h(savePerson('nominee')));
const APPROVERS = ['super_admin', 'admin', 'branch_manager'];
const REVIEWERS = ['super_admin', 'admin']; // KYC approve / reject: admin only
router.get('/members/kyc', requireAuth, requireRole(...READ), h(listKyc));
router.get('/members/:id/kyc', requireAuth, requireRole(...READ), h(getKyc));
router.post('/members/:id/kyc/review', requireAuth, requireRole(...REVIEWERS), h(reviewKyc));
router.post('/members/:id/kyc/reupload', requireAuth, requireRole(...CREATE), h(reuploadKyc));
// guarantor change: admins, and the ranks that have the Guarantor Change menu ticked in Menu Permission
router.get('/members/guarantor-changes/pending', requireAuth, requireRole(...READ), h(listPendingGuarantorChanges));
router.put('/members/:id/guarantor/change', requireAuth, requireMenu('/members/guarantor-change', 'view'), h(changeGuarantor));
router.post('/members/:id/guarantor/change/decide', requireAuth, requireRole('super_admin', 'admin', 'branch_manager'), h(decideGuarantorChange));
router.get('/members/:id/synopsis', requireAuth, requireRole(...READ), h(synopsis));
router.post('/members/:id/block', requireAuth, requireRole(...READ), h(setBlocked));
router.delete('/members/:id/unblock-credit/:creditId', requireAuth, requireRole(...REVIEWERS), h(revertUnblockCredit));
router.post('/members/:id/phone-update/send-otp', requireAuth, requireRole(...CREATE), otpLimiter, h(sendPhoneUpdateOtp));
router.post('/members/:id/phone-update/request', requireAuth, requireRole(...CREATE), h(requestPhoneUpdate));
router.put('/members/:id/complete', requireAuth, requireRole(...CREATE), h(completeMember));
router.put('/members/:id', requireAuth, requireRole('super_admin', 'admin'), h(updateMember));
router.delete('/members/:id', requireAuth, requireRole('super_admin', 'admin'), h(deleteMember));
router.get('/members/:id', requireAuth, requireRole(...READ), h(getMember));

export default router;
