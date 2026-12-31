import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth, requireRole, requireStaffOrMemberAuth } from '../middleware/auth.js';
import { asyncHandler as h } from '../utils/http.js';
import {
  verifyStatusController,
  toggleVerifyApisController,
  verifyPanController,
  verifyPanDetailedController,
  verifyVoterIdController,
  verifyBankPennylessController,
  verifyDrivingLicenceController,
  verifyVehicleRcController,
  verifyGstController,
  initiateOkycController,
  verifyOkycController,
  verifyBankController,
  checkCreditScoreController,
  fetchCreditReportController,
} from '../controllers/verifyController.js';

const router = Router();

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
});

// Require authenticated staff or member session with rate limiting
router.get('/verify/status', requireStaffOrMemberAuth, limiter, h(verifyStatusController));
router.patch('/verify/toggle', requireAuth, requireRole('super_admin', 'admin'), limiter, h(toggleVerifyApisController));
router.post('/verify/pan', requireStaffOrMemberAuth, limiter, h(verifyPanController));
router.post('/verify/pan-detailed', requireStaffOrMemberAuth, limiter, h(verifyPanDetailedController));
router.post('/verify/voter-id', requireStaffOrMemberAuth, limiter, h(verifyVoterIdController));
router.post('/verify/bank-pennyless', requireStaffOrMemberAuth, limiter, h(verifyBankPennylessController));
router.post('/verify/driving-licence', requireStaffOrMemberAuth, limiter, h(verifyDrivingLicenceController));
router.post('/verify/vehicle-rc', requireStaffOrMemberAuth, limiter, h(verifyVehicleRcController));
router.post('/verify/gst', requireStaffOrMemberAuth, limiter, h(verifyGstController));
router.post('/verify/okyc/initiate', requireStaffOrMemberAuth, limiter, h(initiateOkycController));
router.post('/verify/okyc/verify', requireStaffOrMemberAuth, limiter, h(verifyOkycController));
router.post('/verify/bank', requireStaffOrMemberAuth, limiter, h(verifyBankController));
router.post('/verify/credit-score', requireStaffOrMemberAuth, limiter, h(checkCreditScoreController));
router.post('/verify/credit-report', requireStaffOrMemberAuth, limiter, h(fetchCreditReportController));

export default router;
