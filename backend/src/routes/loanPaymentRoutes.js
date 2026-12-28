import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { asyncHandler as h } from '../utils/http.js';
import { verifyOtpStrict } from '../controllers/memberController.js';
import {
  preparePayment,
  sendPaymentOtp,
  payLoan,
  payBatch,
  listPayments,
  getPayment,
  getPaymentReceiptData,
  cancelPayment,
  changeLoanPaymentDate,
  searchWeeklyLoanForPin,
  listPinnedLoans,
  pinLoan,
  unpinLoan,
  changeWeeklyCollectionDay,
  requestWeeklyDayChange,
  listDayChangeRequests,
  decideDayChangeRequest,
} from '../controllers/loanPaymentController.js';

const router = Router();
const PAY = ['super_admin', 'admin', 'branch_manager', 'accountant']; // who pays the loans out
const READ = [...PAY, 'loan_officer', 'field_officer', 'collection_officer', 'viewer'];
const DAY_CHANGE_STAFF = ['super_admin', 'admin', 'branch_manager', 'accountant', 'loan_officer', 'field_officer', 'collection_officer'];

router.get('/loan-payments/prepare/:id', requireAuth, requireRole(...PAY), h(preparePayment));
router.post('/loan-payments/otp/verify', requireAuth, requireRole(...PAY), h(verifyOtpStrict));
router.post('/loan-payments/otp/send', requireAuth, requireRole(...PAY), h(sendPaymentOtp));
router.post('/loan-payments', requireAuth, requireRole(...PAY), h(payLoan));
router.post('/loan-payments/batch', requireAuth, requireRole(...PAY), h(payBatch));
router.get('/loan-payments/weekly-search', requireAuth, requireRole(...DAY_CHANGE_STAFF), h(searchWeeklyLoanForPin));
router.get('/loan-payments/pinned', requireAuth, requireRole(...READ), h(listPinnedLoans));
router.post('/loan-payments/pin', requireAuth, requireRole(...DAY_CHANGE_STAFF), h(pinLoan));
router.delete('/loan-payments/pin/:id', requireAuth, requireRole(...DAY_CHANGE_STAFF), h(unpinLoan));
router.get('/loan-payments/day-change-requests', requireAuth, requireRole(...DAY_CHANGE_STAFF), h(listDayChangeRequests));
router.post('/loan-payments/day-change-requests/:requestId/decide', requireAuth, requireRole('super_admin', 'admin'), h(decideDayChangeRequest));
router.get('/loan-payments', requireAuth, requireRole(...READ), h(listPayments));
router.get('/loan-payments/:id', requireAuth, requireRole(...READ), h(getPayment));
router.get('/loan-payments/:id/receipt-data', requireAuth, requireRole(...READ), h(getPaymentReceiptData));
router.post('/loan-payments/:id/cancel', requireAuth, requireRole('super_admin', 'admin'), h(cancelPayment));
router.post('/loan-payments/:id/change-date', requireAuth, requireRole('super_admin', 'admin'), h(changeLoanPaymentDate));
router.post('/loan-payments/:id/collection-day', requireAuth, requireRole(...DAY_CHANGE_STAFF), h(changeWeeklyCollectionDay));
router.post('/loan-payments/:id/day-change-request', requireAuth, requireRole(...DAY_CHANGE_STAFF), h(requestWeeklyDayChange));

export default router;
