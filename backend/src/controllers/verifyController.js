import mongoose from 'mongoose';
import {
  isCgpayEnabled,
  isCgpayConfigured,
  verifyPanWithCgpay,
  verifyPanDetailedWithCgpay,
  aadhaarToPanWithCgpay,
  verifyVoterIdWithCgpay,
  verifyBankPennylessWithCgpay,
  verifyDrivingLicenceWithCgpay,
  verifyVehicleRcWithCgpay,
  verifyGstWithCgpay,
  initiateAadhaarOkyc,
  verifyAadhaarOkyc,
  verifyIfscCode,
  checkCreditScoreWithCgpay,
  fetchCreditReportWithCgpay,
} from '../services/cgpayService.js';
import { Member } from '../models/Member.js';

/**
 * Check whether CGPey Verification / CIBIL APIs are enabled via .env
 * GET /api/verify/status
 */
export async function verifyStatusController(_req, res) {
  res.json({
    success: true,
    enabled: isCgpayConfigured(),
    cgpeyEnabled: isCgpayEnabled(),
  });
}

/**
 * Verify PAN via CGPey
 * POST /api/verify/pan
 */
export async function verifyPanController(req, res) {
  const { pan, checkDuplicate, detailed } = req.body || {};
  if (!pan) {
    return res.status(400).json({ success: false, message: 'PAN number is required' });
  }

  const cleanPan = String(pan).trim().toUpperCase();
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(cleanPan)) {
    return res.status(400).json({ success: false, message: 'Invalid PAN format. Must be 10 characters (e.g. ABCDE1234F)' });
  }

  if (checkDuplicate) {
    const existing = await Member.findOne({ pan: cleanPan, isDeleted: false }).select('code name');
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `This PAN is already registered with member ${existing.name} (${existing.code})`,
      });
    }
  }

  try {
    const result = detailed ? await verifyPanDetailedWithCgpay(cleanPan) : await verifyPanWithCgpay(cleanPan);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'PAN verification failed',
    });
  }
}

/**
 * Verify PAN Detailed via CGPey
 * POST /api/verify/pan-detailed
 */
export async function verifyPanDetailedController(req, res) {
  const cleanPan = String(req.body?.pan || '').trim().toUpperCase();
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(cleanPan)) {
    return res.status(400).json({ success: false, message: 'Invalid PAN format. Must be 10 characters (e.g. ABCDE1234F)' });
  }
  try {
    const result = await verifyPanDetailedWithCgpay(cleanPan);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'PAN detailed verification failed',
    });
  }
}

/**
 * Fetch PAN from Aadhaar via CGPey
 * POST /api/verify/aadhaar-to-pan
 */
export async function aadhaarToPanController(req, res) {
  const cleanAadhaar = String(req.body?.aadhaarNumber || '').replace(/\D/g, '');
  if (cleanAadhaar.length !== 12) {
    return res.status(400).json({ success: false, message: 'Valid 12-digit Aadhaar number is required' });
  }
  if (req.body?.checkDuplicate) {
    const existing = await Member.findOne({ aadhaar: cleanAadhaar, isDeleted: false }).select('code name');
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `This Aadhaar is already registered with member ${existing.name} (${existing.code})`,
      });
    }
  }

  try {
    const result = await aadhaarToPanWithCgpay(cleanAadhaar);
    if (result.panFound && result.pan && req.body?.fetchPanDetails !== false) {
      try {
        const panRes = await verifyPanWithCgpay(result.pan);
        result.panDetails = panRes?.data || null;
      } catch {
        result.panDetails = null;
      }
    }
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Aadhaar to PAN lookup failed',
    });
  }
}

/**
 * Verify Voter ID via CGPey
 * POST /api/verify/voter-id
 */
export async function verifyVoterIdController(req, res) {
  const cleanVoterId = String(req.body?.voterId || '').trim().toUpperCase();
  if (!cleanVoterId || cleanVoterId.length < 6) {
    return res.status(400).json({ success: false, message: 'Valid Voter ID (EPIC number) is required' });
  }
  try {
    const result = await verifyVoterIdWithCgpay(cleanVoterId);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Voter ID verification failed',
    });
  }
}

/**
 * Verify Bank Account Pennyless via CGPey
 * POST /api/verify/bank-pennyless
 */
export async function verifyBankPennylessController(req, res) {
  const cleanAcc = String(req.body?.accountNumber || '').replace(/\s/g, '');
  const cleanIfsc = String(req.body?.ifscCode || req.body?.ifsc || '').trim().toUpperCase();
  if (!/^\d{9,18}$/.test(cleanAcc)) {
    return res.status(400).json({ success: false, message: 'Valid 9–18 digit account number is required' });
  }
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(cleanIfsc)) {
    return res.status(400).json({ success: false, message: 'Valid 11-character IFSC code is required' });
  }
  try {
    const result = await verifyBankPennylessWithCgpay(cleanAcc, cleanIfsc);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Bank account verification failed',
    });
  }
}

/**
 * Verify Driving Licence via CGPey
 * POST /api/verify/driving-licence
 */
export async function verifyDrivingLicenceController(req, res) {
  const cleanDl = String(req.body?.licenceNumber || req.body?.licence_number || '').trim().toUpperCase();
  const cleanDob = String(req.body?.dob || '').trim().slice(0, 10);
  if (!cleanDl) {
    return res.status(400).json({ success: false, message: 'Driving licence number is required' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDob)) {
    return res.status(400).json({ success: false, message: 'Date of birth (YYYY-MM-DD) is required for DL verification' });
  }
  try {
    const result = await verifyDrivingLicenceWithCgpay(cleanDl, cleanDob);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Driving licence verification failed',
    });
  }
}

/**
 * Verify Vehicle RC via CGPey
 * POST /api/verify/vehicle-rc
 */
export async function verifyVehicleRcController(req, res) {
  const cleanVeh = String(req.body?.vehicleNumber || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleanVeh || cleanVeh.length < 6) {
    return res.status(400).json({ success: false, message: 'Valid vehicle registration number is required' });
  }
  try {
    const result = await verifyVehicleRcWithCgpay(cleanVeh);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Vehicle RC verification failed',
    });
  }
}

/**
 * Verify GST via CGPey
 * POST /api/verify/gst
 */
export async function verifyGstController(req, res) {
  const { gstNumber } = req.body || {};
  if (!gstNumber) {
    return res.status(400).json({ success: false, message: 'GST number is required' });
  }

  const cleanGst = String(gstNumber).trim().toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(cleanGst)) {
    return res.status(400).json({ success: false, message: 'Invalid 15-character GST number format' });
  }

  try {
    const result = await verifyGstWithCgpay(cleanGst);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'GST verification failed',
    });
  }
}

async function resolveAadhaarInput({ aadhaarNumber, memberId }) {
  let cleanAadhaar = String(aadhaarNumber || '').replace(/\D/g, '');
  let mobile = '';
  if (cleanAadhaar.length !== 12 && memberId && mongoose.isValidObjectId(String(memberId))) {
    const m = await Member.findOne({ _id: memberId, isDeleted: false }).select('aadhaar mobile').lean();
    if (m?.aadhaar) cleanAadhaar = String(m.aadhaar).replace(/\D/g, '');
    if (m?.mobile) mobile = String(m.mobile).replace(/\D/g, '').slice(-10);
  }
  return { cleanAadhaar, mobile };
}

/**
 * Initiate Aadhaar OKYC OTP via CGPey
 * POST /api/verify/okyc/initiate
 */
export async function initiateOkycController(req, res) {
  const { aadhaarNumber, checkDuplicate, memberId, mobile: reqMobile } = req.body || {};
  const { cleanAadhaar, mobile: memberMobile } = await resolveAadhaarInput({ aadhaarNumber, memberId });
  const mobile = String(reqMobile || memberMobile || '').replace(/\D/g, '').slice(-10);

  if (cleanAadhaar.length !== 12) {
    return res.status(400).json({ success: false, message: 'Valid 12-digit Aadhaar number is required' });
  }

  if (checkDuplicate) {
    const existing = await Member.findOne({ aadhaar: cleanAadhaar, isDeleted: false }).select('code name');
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `This Aadhaar is already registered with member ${existing.name} (${existing.code})`,
      });
    }
  }

  try {
    const result = await initiateAadhaarOkyc(cleanAadhaar, mobile);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Failed to initiate Aadhaar verification',
    });
  }
}

/**
 * Verify Aadhaar OKYC OTP via CGPey
 * POST /api/verify/okyc/verify
 */
export async function verifyOkycController(req, res) {
  const { sessionId, otp, aadhaarNumber, memberId } = req.body || {};
  const { cleanAadhaar } = await resolveAadhaarInput({ aadhaarNumber, memberId });

  if (!sessionId || !otp || cleanAadhaar.length !== 12) {
    return res.status(400).json({ success: false, message: 'Session ID, OTP, and Aadhaar number are required' });
  }

  try {
    const result = await verifyAadhaarOkyc({ sessionId, otp, aadhaarNumber: cleanAadhaar });
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Aadhaar OTP verification failed',
    });
  }
}

/**
 * Verify Bank Account & IFSC
 * POST /api/verify/bank
 */
export async function verifyBankController(req, res) {
  const { ifscCode } = req.body || {};

  if (!ifscCode) {
    return res.status(400).json({ success: false, message: 'IFSC code is required' });
  }

  try {
    const result = await verifyIfscCode(ifscCode);
    res.json(result);
  } catch (err) {
    res.status(err.status || 400).json({
      success: false,
      message: err.message || 'Invalid IFSC code',
    });
  }
}

/**
 * Check Credit Score via CGPey Mobile Profile API
 * POST /api/verify/credit-score
 */
export async function checkCreditScoreController(req, res) {
  const cleanMobile = String(req.body?.mobile || '').replace(/\D/g, '').slice(-10);
  if (!/^\d{10}$/.test(cleanMobile)) {
    return res.status(400).json({ success: false, message: 'Valid 10-digit mobile number is required' });
  }

  try {
    const result = await checkCreditScoreWithCgpay(cleanMobile);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Credit score verification failed',
    });
  }
}

/**
 * Fetch Full Credit Bureau Report via CGPey
 * POST /api/verify/credit-report
 */
export async function fetchCreditReportController(req, res) {
  const { name, mobile, pan, consent, gender, dob } = req.body || {};
  const cleanName = String(name || '').trim();
  const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
  const cleanPan = String(pan || '').trim().toUpperCase();

  if (!cleanName || !/^\d{10}$/.test(cleanMobile) || !/^[A-Z]{5}\d{4}[A-Z]$/.test(cleanPan)) {
    return res.status(400).json({ success: false, message: 'Full name, 10-digit mobile number, and valid PAN are required' });
  }

  try {
    const result = await fetchCreditReportWithCgpay({ name: cleanName, mobile: cleanMobile, pan: cleanPan, consent, gender, dob });
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Credit report verification failed',
    });
  }
}
