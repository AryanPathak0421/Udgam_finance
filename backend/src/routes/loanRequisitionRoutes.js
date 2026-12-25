import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { asyncHandler as h } from '../utils/http.js';
import {
  schemes, borrowers, borrowerDetail, groups, groupDetail, preview, productLoanPreview, createRequisition, listRequisitions, getRequisition, deleteRequisition, gstCheck, stockProducts, verificationStatus, borrowerOtp, addGroupTopUp, approveRequisition, rejectRequisition, unapproveRequisition, createGroupRequisition, approveBatch, rejectBatch,
  listDirectProductSales, createDirectProductSell, cancelDirectProductSell, reviewFormPhotos, reuploadFormPhotos,
} from '../controllers/loanRequisitionController.js';

const router = Router();

const READ = ['super_admin', 'admin', 'branch_manager', 'loan_officer', 'field_officer', 'collection_officer', 'accountant', 'viewer'];
const APPROVE = ['super_admin', 'admin', 'branch_manager']; // loan approval
const CREATE = ['super_admin', 'admin', 'branch_manager', 'loan_officer', 'field_officer', 'collection_officer'];

router.get('/loan-requisitions/schemes', requireAuth, requireRole(...CREATE), h(schemes));
router.get('/loan-requisitions/borrowers', requireAuth, requireRole(...CREATE), h(borrowers));
router.get('/loan-requisitions/borrowers/:id', requireAuth, requireRole(...CREATE), h(borrowerDetail));
router.get('/loan-requisitions/groups', requireAuth, requireRole(...CREATE), h(groups));
router.get('/loan-requisitions/groups/:id', requireAuth, requireRole(...CREATE), h(groupDetail));
router.get('/loan-requisitions/stock-products', requireAuth, requireRole(...CREATE), h(stockProducts));
router.get('/loan-requisitions/product-direct-sell', requireAuth, requireRole(...READ), h(listDirectProductSales));
router.post('/loan-requisitions/product-direct-sell', requireAuth, requireRole(...CREATE), h(createDirectProductSell));
router.delete('/loan-requisitions/product-direct-sell/:id', requireAuth, requireRole('super_admin', 'admin'), h(cancelDirectProductSell));
router.get('/loan-requisitions/verification/:memberId', requireAuth, requireRole(...CREATE), h(verificationStatus));
router.get('/loan-requisitions/gst/:gstin', requireAuth, requireRole(...CREATE), h(gstCheck));
router.post('/loan-requisitions/borrower-otp', requireAuth, requireRole(...CREATE), h(borrowerOtp));
router.post('/loan-requisitions/preview', requireAuth, requireRole(...CREATE), h(preview));
router.post('/loan-requisitions/product-preview', requireAuth, requireRole(...CREATE), h(productLoanPreview));
router.get('/loan-requisitions', requireAuth, requireRole(...READ), h(listRequisitions));

// One endpoint per kind of requisition.
router.post('/loan-requisitions', requireAuth, requireRole(...CREATE), h(createRequisition('personal')));
router.post('/loan-requisitions/group', requireAuth, requireRole(...CREATE), h(createGroupRequisition));
router.post('/loan-requisitions/business', requireAuth, requireRole(...CREATE), h(createRequisition('business')));
router.post('/loan-requisitions/product', requireAuth, requireRole(...CREATE), h(createRequisition('product')));

router.post('/loan-requisitions/:id/top-up', requireAuth, requireRole(...CREATE), h(addGroupTopUp));
router.post('/loan-requisitions/batch/:batchId/approve', requireAuth, requireRole(...APPROVE), h(approveBatch));
router.post('/loan-requisitions/batch/:batchId/reject', requireAuth, requireRole(...APPROVE), h(rejectBatch));
router.post('/loan-requisitions/:id/approve', requireAuth, requireRole(...APPROVE), h(approveRequisition));
router.post('/loan-requisitions/:id/unapprove', requireAuth, requireRole(...APPROVE), h(unapproveRequisition));
router.post('/loan-requisitions/:id/reject', requireAuth, requireRole(...APPROVE), h(rejectRequisition));
router.post('/loan-requisitions/:id/form-photos/review', requireAuth, requireRole(...APPROVE), h(reviewFormPhotos));
router.post('/loan-requisitions/:id/form-photos/reupload', requireAuth, requireRole(...CREATE), h(reuploadFormPhotos));
router.get('/loan-requisitions/:id', requireAuth, requireRole(...READ), h(getRequisition));
router.delete('/loan-requisitions/:id', requireAuth, requireRole('super_admin', 'admin', 'branch_manager'), h(deleteRequisition));

export default router;
