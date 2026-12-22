/**
 * CGPey Identity & KYC Verification Service (PAN, Aadhaar OKYC, GST, Bank IFSC)
 * Directly imported and adapted from Rojsewa implementation.
 */

const getBaseUrl = () => (process.env.CGPEY_BASE_URL || 'https://verify.cgpey.com').replace(/\/$/, '');
const getMerchantId = () => process.env.CGPEY_MERCHANT_ID || '';
const getApiKey = () => process.env.CGPEY_API_KEY || '';
const getSecretKey = () => process.env.CGPEY_SECRET_KEY || '';

const getHeaders = () => ({
  'Content-Type': 'application/json',
  'x-merchant-id': getMerchantId(),
  'x-api-key': getApiKey(),
  'x-secret-key': getSecretKey(),
});

export const isCgpayEnabled = () => String(process.env.CGPEY_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
export const isCgpayConfigured = () => isCgpayEnabled() && Boolean(getMerchantId() && getApiKey() && getSecretKey());
const isBypassEnabled = () => isCgpayEnabled() && process.env.ALLOW_KYC_VERIFICATION_BYPASS === 'true';

function extractErrorMessage(val, depth = 0) {
  if (val === undefined || val === null || depth > 4) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) {
    return val.map((item) => extractErrorMessage(item, depth + 1)).filter(Boolean).join('; ');
  }
  if (typeof val === 'object') {
    for (const key of ['message', 'error', 'detail', 'msg', 'reason', 'description', 'errors', 'data']) {
      if (val[key] !== undefined && val[key] !== null) {
        const nested = extractErrorMessage(val[key], depth + 1);
        if (nested) return nested;
      }
    }
    try {
      const s = JSON.stringify(val);
      return s === '{}' ? '' : s;
    } catch {
      return '';
    }
  }
  return '';
}

async function postJson(endpoint, payload) {
  if (!isCgpayEnabled()) {
    const err = new Error('Verification APIs are disabled in server configuration (CGPEY_ENABLED=false).');
    err.status = 503;
    err.disabled = true;
    throw err;
  }
  if (!isCgpayConfigured()) {
    const err = new Error('CGPey verification credentials are not configured on the server.');
    err.status = 503;
    err.disabled = true;
    throw err;
  }
  const url = `${getBaseUrl()}${endpoint}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
    const rawText = await res.text().catch(() => '');
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = rawText || null;
    }
    if (!res.ok) {
      const msg = extractErrorMessage(data) || `CGPey verification returned ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verify PAN Number with CGPey
 * @param {string} pan
 */
export async function verifyPanWithCgpay(pan) {
  const cleanPan = String(pan || '').trim().toUpperCase();
  if (!cleanPan) throw new Error('PAN is required');

  try {
    const res = await postJson('/api/v1/verify/pan', { pan: cleanPan });
    const d = res?.data && typeof res.data === 'object' ? res.data : res || {};
    const fullName = d.fullName || d.name || '';
    return {
      success: true,
      status: d.status || res?.status || 'VERIFIED',
      data: { ...d, pan: d.pan || cleanPan, fullName, name: fullName },
      message: res?.message || d.message || 'PAN verified successfully',
    };
  } catch (error) {
    console.error('CGPey PAN Verification Error:', error.message);

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] PAN "${cleanPan}" auto-verified in dev/test mode.`);
      return {
        success: true,
        status: 'VERIFIED',
        data: { pan: cleanPan, name_match: true, fullName: 'VERIFIED HOLDER', name: 'VERIFIED HOLDER', panType: 'Individual', aadhaarLinked: true },
        message: 'PAN verified successfully (dev bypass active)',
      };
    }

    throw error;
  }
}

/**
 * Verify PAN Detailed with CGPey
 * POST /api/v1/verify/pan-detailed
 * @param {string} pan
 */
export async function verifyPanDetailedWithCgpay(pan) {
  const cleanPan = String(pan || '').trim().toUpperCase();
  if (!cleanPan) throw new Error('PAN is required');

  try {
    const res = await postJson('/api/v1/verify/pan-detailed', { pan: cleanPan });
    const d = res?.data && typeof res.data === 'object' ? res.data : res || {};
    const fullName = d.fullName || d.name || [d.firstName, d.middleName, d.lastName].filter(Boolean).join(' ').trim();
    return {
      success: true,
      status: d.status || res?.status || 'VERIFIED',
      data: { ...d, pan: d.pan || cleanPan, fullName, name: fullName },
      message: res?.message || d.message || 'PAN detailed verification successful',
    };
  } catch (error) {
    console.error('CGPey PAN Detailed Error:', error.message);

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] PAN Detailed "${cleanPan}" auto-verified in dev/test mode.`);
      return {
        success: true,
        status: 'VERIFIED',
        data: {
          pan: cleanPan,
          panType: 'Individual',
          fullName: 'VERIFIED HOLDER',
          name: 'VERIFIED HOLDER',
          gender: 'male',
          dob: '1990-01-01',
          aadhaarLinked: true,
          aadhaarNumber: 'XXXXXXXX1234',
          addressDetails: { full: 'INDIA' },
        },
        message: 'PAN detailed verification successful (dev bypass active)',
      };
    }

    throw error;
  }
}

/**
 * Fetch PAN linked to Aadhaar via CGPey
 * POST /api/v1/verify/aadhaar-to-pan
 * @param {string} aadhaarNumber
 */
export async function aadhaarToPanWithCgpay(aadhaarNumber) {
  const cleanAadhaar = String(aadhaarNumber || '').replace(/\D/g, '');
  if (cleanAadhaar.length !== 12) {
    throw new Error('Valid 12-digit Aadhaar number is required');
  }

  try {
    const res = await postJson('/api/v1/verify/aadhaar-to-pan', { aadhaarNumber: cleanAadhaar });
    const d = res?.data && typeof res.data === 'object' ? res.data : res || {};
    const pan = String(d.pan || '').trim().toUpperCase();
    const panFound = Boolean((d.panFound ?? Boolean(pan)) && pan);
    return {
      success: true,
      panFound,
      pan,
      status: panFound ? 'FOUND' : 'NOT_FOUND',
      data: { ...d, aadhaar: d.aadhaar || cleanAadhaar, pan, panFound },
      message: res?.message || d.message || (panFound ? 'PAN fetched from Aadhaar successfully' : 'No PAN linked to this Aadhaar'),
    };
  } catch (error) {
    console.error('CGPey Aadhaar to PAN Error:', error.message);

    if (
      error.status === 400
      && (error.data?.data?.panFound === false
        || /no\s*pan|not\s*linked|pan\s*not\s*found|record\s*not\s*found/i.test(error.message || ''))
    ) {
      return {
        success: true,
        panFound: false,
        pan: '',
        status: 'NOT_FOUND',
        data: { ...(error.data?.data || {}), aadhaar: cleanAadhaar, pan: '', panFound: false },
        message: error.message || 'No PAN linked with this Aadhaar',
      };
    }

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] Aadhaar-to-PAN for "${cleanAadhaar}" using dev bypass.`);
      return {
        success: true,
        panFound: true,
        pan: 'ABCPD1234F',
        status: 'FOUND',
        data: { aadhaar: cleanAadhaar, pan: 'ABCPD1234F', panFound: true },
        message: 'PAN fetched from Aadhaar successfully (dev bypass active)',
      };
    }

    throw error;
  }
}

/**
 * Verify Voter ID via CGPey
 * POST /api/v1/verify/voter-id
 * @param {string} voterId
 */
export async function verifyVoterIdWithCgpay(voterId) {
  const cleanVoterId = String(voterId || '').trim().toUpperCase();
  if (!cleanVoterId) throw new Error('Voter ID is required');

  try {
    const res = await postJson('/api/v1/verify/voter-id', { voterId: cleanVoterId });
    const d = res?.data && typeof res.data === 'object' ? res.data : res || {};
    const name = d.fullName || d.name || [d.firstName, d.lastName].filter(Boolean).join(' ').trim();
    const normalized = {
      ...d,
      voterId: d.voterId || d.epicNumber || cleanVoterId,
      name,
      fullName: name,
      relationName: d.relationName || d.fatherName || '',
      relationType: d.relationType || (d.fatherName ? 'FATHER' : ''),
      gender: d.gender || '',
      age: d.age ?? null,
      dateOfBirth: d.dateOfBirth || d.dob || '',
      district: d.district || '',
      state: d.state || '',
      assemblyConstituency: d.assemblyConstituency || '',
      parliamentaryConstituency: d.parliamentaryConstituency || '',
      pollingStation: d.pollingStation || '',
      partName: d.partName || '',
      address: d.address || [d.partName, d.district, d.state].filter(Boolean).join(', '),
      isActive: d.isActive !== undefined ? Boolean(d.isActive) : true,
    };
    return {
      success: true,
      status: d.status || res?.status || 'VERIFIED',
      data: normalized,
      message: res?.message || d.message || 'Voter ID verified successfully',
    };
  } catch (error) {
    console.error('CGPey Voter ID Error:', error.message);

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] Voter ID "${cleanVoterId}" verified in dev mode.`);
      return {
        success: true,
        status: 'VERIFIED',
        data: {
          voterId: cleanVoterId,
          name: 'VERIFIED VOTER',
          fullName: 'VERIFIED VOTER',
          relationName: 'GUARDIAN NAME',
          relationType: 'FATHER',
          gender: 'Female',
          age: 32,
          district: 'Patna',
          state: 'Bihar',
          assemblyConstituency: 'Sample Assembly',
          parliamentaryConstituency: 'Sample Parliamentary',
          pollingStation: 'Primary School Booth 1',
          partName: 'Main Ward',
          isActive: true,
        },
        message: 'Voter ID verified successfully (dev bypass active)',
      };
    }

    throw error;
  }
}

/**
 * Verify Bank Account via CGPey Pennyless API
 * POST /api/v1/verify/bank-pennyless
 * Note: CGPey returns top-level `result` (not `data`).
 * @param {string} accountNumber
 * @param {string} ifscCode
 */
export async function verifyBankPennylessWithCgpay(accountNumber, ifscCode) {
  const cleanAcc = String(accountNumber || '').replace(/\s/g, '');
  const cleanIfsc = String(ifscCode || '').trim().toUpperCase();
  if (!/^\d{9,18}$/.test(cleanAcc)) throw new Error('Valid 9–18 digit account number is required');
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(cleanIfsc)) throw new Error('Valid 11-character IFSC code is required');

  try {
    const res = await postJson('/api/v1/verify/bank-pennyless', {
      accountNumber: cleanAcc,
      ifscCode: cleanIfsc,
    });
    const r = (res?.result && typeof res.result === 'object' ? res.result : res?.data) || {};
    const isValid = r.is_valid !== undefined ? Boolean(r.is_valid) : Boolean(r.account_holder_name);
    const holderName = r.account_holder_name || r.accountHolderName || '';
    return {
      success: Boolean(isValid),
      isValid,
      status: isValid ? 'VERIFIED' : 'INVALID',
      data: {
        ...r,
        accountNumber: r.account_number || cleanAcc,
        ifscCode: r.account_ifsc || cleanIfsc,
        accountHolderName: holderName,
        account_holder_name: holderName,
        bankName: r.bank_name || '',
        bankBranch: r.bank_branch || '',
        bankAddress: r.bank_address || '',
        rrn: r.rrn || '',
        transactionId: res?.tranx_id || res?.requestId || '',
      },
      message: res?.message || (isValid ? 'Bank account verified successfully' : r.failure_reason || 'Bank account invalid'),
    };
  } catch (error) {
    console.error('CGPey Bank Pennyless Error:', error.message);

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] Bank Pennyless "${cleanAcc}" verified in dev mode.`);
      return {
        success: true,
        isValid: true,
        status: 'VERIFIED',
        data: {
          is_valid: true,
          accountNumber: cleanAcc,
          ifscCode: cleanIfsc,
          accountHolderName: 'VERIFIED ACCOUNT HOLDER',
          account_holder_name: 'VERIFIED ACCOUNT HOLDER',
          bankName: 'STATE BANK OF INDIA',
          bankBranch: 'MAIN BRANCH',
        },
        message: 'Bank account verified successfully (dev bypass active)',
      };
    }

    throw error;
  }
}

/**
 * Verify Driving Licence via CGPey
 * POST /api/v1/verify/driving_licence
 * @param {string} licenceNumber
 * @param {string} dob (YYYY-MM-DD)
 */
export async function verifyDrivingLicenceWithCgpay(licenceNumber, dob) {
  const cleanDl = String(licenceNumber || '').trim().toUpperCase();
  const cleanDob = String(dob || '').trim().slice(0, 10);
  if (!cleanDl) throw new Error('Driving licence number is required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDob)) throw new Error('Date of birth (YYYY-MM-DD) is required for DL verification');

  try {
    const res = await postJson('/api/v1/verify/driving_licence', {
      licence_number: cleanDl,
      dob: cleanDob,
    });
    const d = res?.data && typeof res.data === 'object' ? res.data : res || {};
    return {
      success: true,
      status: d.status || res?.status || 'VERIFIED',
      data: {
        ...d,
        documentId: d.document_id || cleanDl,
        name: d.name || '',
        dateOfBirth: d.date_of_birth || cleanDob,
        dependentName: d.dependent_name || '',
        address: d.address || '',
        pincode: d.pincode || '',
        validity: d.validity || null,
        rtoDetails: d.rto_details || null,
        vehicleClassDetails: d.vehicle_class_details || [],
        bloodGroup: d.blood_group || '',
        photoBase64: d.photo_base64 || '',
      },
      message: res?.message || d.message || 'Driving licence verified successfully',
    };
  } catch (error) {
    console.error('CGPey Driving Licence Error:', error.message);

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] Driving Licence "${cleanDl}" verified in dev mode.`);
      return {
        success: true,
        status: 'VERIFIED',
        data: {
          documentId: cleanDl,
          name: 'VERIFIED DL HOLDER',
          dateOfBirth: cleanDob,
          dependentName: 'FATHER NAME',
          address: 'INDIA',
          validity: { non_transport: { issue_date: '2018-01-01', expiry_date: '2038-01-01' } },
          rtoDetails: { state: 'BR', authority: 'RTO PATNA' },
          vehicleClassDetails: [{ category: 'LMV', authority: 'RTO' }],
          bloodGroup: 'O+',
        },
        message: 'Driving licence verified successfully (dev bypass active)',
      };
    }

    throw error;
  }
}

/**
 * Verify Vehicle RC via CGPey
 * POST /api/v1/verify/vehicle-rc
 * @param {string} vehicleNumber
 */
export async function verifyVehicleRcWithCgpay(vehicleNumber) {
  const cleanVeh = String(vehicleNumber || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleanVeh || cleanVeh.length < 6) throw new Error('Valid vehicle registration number is required');

  try {
    const res = await postJson('/api/v1/verify/vehicle-rc', { vehicleNumber: cleanVeh });
    const d = res?.data && typeof res.data === 'object' ? res.data : res || {};
    return {
      success: true,
      status: d.status || res?.status || 'VERIFIED',
      data: {
        ...d,
        regNo: d.regNo || cleanVeh,
        ownerName: d.ownerName || '',
        vehicleClass: d.vehicleClass || '',
        manufacturerName: d.manufacturerName || '',
        model: d.model || '',
        vehicleColour: d.vehicleColour || '',
        fuelType: d.fuelType || '',
        normsType: d.normsType || '',
        rcStatus: d.rcStatus || '',
        regAuthority: d.regAuthority || '',
        regDate: d.regDate || '',
        rcExpiryDate: d.rcExpiryDate || '',
        insuranceCompanyName: d.insuranceCompanyName || '',
        insuranceUpto: d.insuranceUpto || '',
        puccUpto: d.puccUpto || '',
        financed: Boolean(d.financed),
        rcFinancer: d.rcFinancer || '',
        presentAddress: d.presentAddress || '',
      },
      message: res?.message || d.message || 'Vehicle RC verified successfully',
    };
  } catch (error) {
    console.error('CGPey Vehicle RC Error:', error.message);

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] Vehicle RC "${cleanVeh}" verified in dev mode.`);
      return {
        success: true,
        status: 'VERIFIED',
        data: {
          regNo: cleanVeh,
          ownerName: 'VERIFIED OWNER',
          vehicleClass: 'M-Cycle/Scooter',
          manufacturerName: 'HERO MOTOCORP',
          model: 'SPLENDOR PLUS',
          fuelType: 'PETROL',
          rcStatus: 'ACTIVE',
          regAuthority: 'RTO PATNA',
          regDate: '2022-01-15',
          rcExpiryDate: '2037-01-14',
          insuranceUpto: '2027-01-14',
          puccUpto: '2027-06-30',
        },
        message: 'Vehicle RC verified successfully (dev bypass active)',
      };
    }

    throw error;
  }
}

/**
 * Verify GSTIN Number with CGPey
 * @param {string} gstNumber
 */
export async function verifyGstWithCgpay(gstNumber) {
  const cleanGst = String(gstNumber || '').trim().toUpperCase();
  if (!cleanGst) throw new Error('GST number is required');

  try {
    const res = await postJson('/api/v1/verify/gst', { gstNumber: cleanGst });
    const d = res?.data && typeof res.data === 'object' ? res.data : res || {};
    const legalName = d.legalName || d.businessName || d.tradeName || '';
    const registrationStatus = d.registrationStatus || d.status || 'Active';
    return {
      success: true,
      status: d.status || res?.status || 'VERIFIED',
      data: {
        ...d,
        gstNumber: d.gstNumber || cleanGst,
        legalName,
        businessName: legalName,
        tradeName: d.tradeName || '',
        registrationStatus,
        status: registrationStatus,
        addressText: typeof d.address === 'string' ? d.address : (d.address?.full_address || [d.address?.city, d.address?.state].filter(Boolean).join(', ')),
      },
      message: res?.message || d.message || 'GST verified successfully',
    };
  } catch (error) {
    console.error('CGPey GST Verification Error:', error.message);

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] GST "${cleanGst}" auto-verified in dev/test mode.`);
      return {
        success: true,
        status: 'VERIFIED',
        data: {
          gstNumber: cleanGst,
          legalName: 'VERIFIED BUSINESS ENTERPRISE',
          businessName: 'VERIFIED BUSINESS ENTERPRISE',
          tradeName: 'VERIFIED TRADERS',
          registrationStatus: 'Active',
          status: 'Active',
          constitutionOfBusiness: 'Proprietorship',
          taxpayerType: 'Regular',
          addressText: 'Main Market Road, India',
          stateCode: cleanGst.slice(0, 2),
        },
        message: 'GST verified successfully (dev bypass active)',
      };
    }

    throw error;
  }
}

/**
 * Initiate Aadhaar OKYC OTP with CGPey
 * @param {string} aadhaarNumber (12 digits)
 * @param {string} [mobile] (optional 10 digits)
 */
export async function initiateAadhaarOkyc(aadhaarNumber, mobile = '') {
  const cleanAadhaar = String(aadhaarNumber || '').replace(/\D/g, '');
  const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
  if (cleanAadhaar.length !== 12) {
    throw new Error('Valid 12-digit Aadhaar number is required');
  }

  const payload = { aadhaarNumber: cleanAadhaar };
  if (/^\d{10}$/.test(cleanMobile)) payload.mobile = cleanMobile;

  try {
    const data = await postJson('/api/v1/verify/okyc/initiate', payload);
    return {
      success: true,
      status: data?.status || 'OTP_SENT',
      data: data?.data || { sessionId: data?.sessionId },
      message: data?.message || 'Aadhaar OTP sent successfully',
    };
  } catch (error) {
    console.error('CGPey OKYC Initiate Error:', error.message);

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] Aadhaar "${cleanAadhaar}" OKYC auto-passed. Bypass OTP: 123456.`);
      return {
        success: true,
        status: 'OTP_SENT',
        data: { sessionId: `BYPASS-${Date.now()}` },
        message: 'OTP sent successfully (dev bypass: use 123456)',
      };
    }

    throw error;
  }
}

/**
 * Verify Aadhaar OKYC OTP with CGPey
 * @param {{ sessionId: string, otp: string, aadhaarNumber: string }} params
 */
export async function verifyAadhaarOkyc({ sessionId, otp, aadhaarNumber }) {
  const cleanAadhaar = String(aadhaarNumber || '').replace(/\D/g, '');
  const cleanOtp = String(otp || '').trim();

  if (!sessionId || !cleanOtp || !cleanAadhaar) {
    throw new Error('Session ID, OTP and Aadhaar Number are required');
  }

  if (String(sessionId).startsWith('BYPASS-')) {
    if (!isBypassEnabled()) {
      throw new Error('Invalid or expired session');
    }
    if (cleanOtp !== '123456') {
      throw new Error('Invalid OTP. Use 123456 in dev bypass mode.');
    }
    console.warn(`⚠️ [CGPEY BYPASS] Aadhaar "${cleanAadhaar}" OKYC verified.`);
    return {
      success: true,
      status: 'VERIFIED',
      data: {
        aadhaarNumber: cleanAadhaar,
        name: 'VERIFIED AADHAAR HOLDER',
        address: 'INDIA',
        photo: '',
      },
      message: 'Aadhaar verified successfully (dev bypass)',
    };
  }

  try {
    const data = await postJson('/api/v1/verify/okyc/verify', {
      sessionId,
      otp: cleanOtp,
      aadhaarNumber: cleanAadhaar,
    });
    return {
      success: true,
      status: data?.status || 'VERIFIED',
      data: data?.data || data,
      message: data?.message || 'Aadhaar verified successfully',
    };
  } catch (error) {
    console.error('CGPey OKYC Verify Error:', error.message);
    throw error;
  }
}

/**
 * Verify Bank IFSC code via Razorpay free lookup API
 * @param {string} ifscCode
 */
export async function verifyIfscCode(ifscCode) {
  const cleanIfsc = String(ifscCode || '').trim().toUpperCase();
  if (!cleanIfsc) throw new Error('IFSC code is required');

  const res = await fetch(`https://ifsc.razorpay.com/${cleanIfsc}`);
  if (!res.ok) {
    throw new Error('Invalid IFSC Code or details not found');
  }
  const data = await res.json();
  return {
    success: true,
    status: 'VERIFIED',
    data,
    message: 'IFSC verified successfully',
  };
}

function normalizeBureauName(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('equifax')) return 'Equifax';
  if (s.includes('experian')) return 'Experian';
  if (s.includes('crif')) return 'CRIF High Mark';
  if (s.includes('cibil') || s.includes('transunion')) return 'CIBIL';
  return '';
}

function detectCgpayBureau(d) {
  return (
    normalizeBureauName(d?.bureau) ||
    normalizeBureauName(d?.creditBureauReport?.Score?.[0]?.Type) ||
    normalizeBureauName(d?.reportId) ||
    'Equifax'
  );
}

/**
 * Check Credit Score via CGPey Mobile Profile API (`CHECK_CREDIT_SCORE`)
 * POST /api/v1/verify/check-credit-score
 * @param {string} mobile (10 digits)
 */
export async function checkCreditScoreWithCgpay(mobile) {
  const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
  if (!/^\d{10}$/.test(cleanMobile)) {
    throw new Error('Valid 10-digit mobile number is required for credit score check');
  }

  try {
    const res = await postJson('/api/v1/verify/check-credit-score', { mobile: cleanMobile });
    const d = res?.data && typeof res.data === 'object' ? res.data : res || {};
    const rawScore = d.creditScore ?? d.score ?? null;
    const score = rawScore !== null && rawScore !== undefined && rawScore !== '' ? Number(rawScore) : null;
    const scoreFound = Boolean(d.scoreFound ?? (Number.isFinite(score) && score >= 300 && score <= 900));
    const reportId = String(d.reportId || d.transactionId || res?.requestId || '').slice(0, 40);

    return {
      success: true,
      service: 'CHECK_CREDIT_SCORE',
      status: scoreFound && Number.isInteger(score) ? 'FOUND' : 'NOT_FOUND',
      scoreFound: Boolean(scoreFound && Number.isInteger(score) && score >= 300 && score <= 900),
      creditScore: Number.isInteger(score) && score >= 300 && score <= 900 ? score : null,
      scoreBand: d.scoreBand || '',
      reportId,
      transactionId: d.transactionId || res?.requestId || '',
      bureau: detectCgpayBureau(d),
      name: d.name || '',
      pan: d.pan || '',
      mobile: d.mobile || cleanMobile,
      data: d,
      message: res?.message || d.message || (scoreFound ? 'Credit score fetched successfully' : 'No credit score found'),
    };
  } catch (error) {
    console.error('CGPey Check Credit Score Error:', error.message);

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] Credit score check for "${cleanMobile}" using dev bypass.`);
      return {
        success: true,
        service: 'CHECK_CREDIT_SCORE',
        status: 'FOUND',
        scoreFound: true,
        creditScore: 742,
        scoreBand: 'Good',
        reportId: `CGPEY-DEV-${Date.now().toString().slice(-8)}`,
        transactionId: `DEV-${Date.now()}`,
        bureau: 'Equifax',
        name: '',
        pan: '',
        mobile: cleanMobile,
        data: { creditScore: 742, scoreFound: true, scoreBand: 'Good' },
        message: 'Credit score fetched successfully (dev bypass active)',
      };
    }

    throw error;
  }
}

/**
 * Fetch Full Credit Bureau Report via CGPey (`CREDIT_REPORT_VERIFICATION`)
 * POST /api/v1/verify/credit-score/report
 * @param {{ name: string, mobile: string, pan: string, consent?: string, gender?: string, dob?: string }} params
 */
export async function fetchCreditReportWithCgpay({ name, mobile, pan, consent = 'Y', gender, dob }) {
  const cleanName = String(name || '').trim();
  const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
  const cleanPan = String(pan || '').trim().toUpperCase();

  if (!cleanName) throw new Error('Full name is required for credit report');
  if (!/^\d{10}$/.test(cleanMobile)) throw new Error('Valid 10-digit mobile number is required for credit report');
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(cleanPan)) throw new Error('Valid 10-character PAN is required for credit report');

  const payload = {
    name: cleanName,
    mobile: cleanMobile,
    pan: cleanPan,
    consent: consent || 'Y',
  };
  if (gender) payload.gender = String(gender).toLowerCase();
  if (dob) payload.dob = String(dob).slice(0, 10);

  try {
    const res = await postJson('/api/v1/verify/credit-score/report', payload);
    const d = res?.data && typeof res.data === 'object' ? res.data : res || {};
    const nestedScore = d.creditBureauReport?.SCORE?.BureauScore ?? d.creditBureauReport?.Score?.[0]?.Value;
    const rawScore = d.creditScore ?? nestedScore ?? null;
    const score = rawScore !== null && rawScore !== undefined && rawScore !== '' ? Number(rawScore) : null;
    const validScore = Number.isInteger(score) && score >= 300 && score <= 900 ? score : null;
    const reportFound = Boolean((d.reportFound ?? true) && validScore !== null);
    const reportId = String(d.reportId || d.transactionId || res?.requestId || '').slice(0, 40);

    return {
      success: true,
      service: 'CREDIT_REPORT_VERIFICATION',
      status: reportFound ? 'FOUND' : 'NOT_FOUND',
      reportFound,
      creditScore: validScore,
      scoreBand: d.scoreBand || '',
      reportId,
      transactionId: d.transactionId || res?.requestId || '',
      bureau: detectCgpayBureau(d),
      creditBureauReport: d.creditBureauReport || null,
      name: d.name || cleanName,
      pan: d.pan || cleanPan,
      mobile: d.mobile || cleanMobile,
      data: d,
      message: res?.message || d.message || (reportFound ? 'Credit report fetched successfully' : 'No credit report found'),
    };
  } catch (error) {
    console.error('CGPey Credit Report Error:', error.message);

    if (isBypassEnabled()) {
      console.warn(`⚠️ [CGPEY BYPASS] Credit report for PAN "${cleanPan}" using dev bypass.`);
      return {
        success: true,
        service: 'CREDIT_REPORT_VERIFICATION',
        status: 'FOUND',
        reportFound: true,
        creditScore: 742,
        scoreBand: 'Good',
        reportId: `CGPEY-REP-DEV-${Date.now().toString().slice(-6)}`,
        transactionId: `DEV-${Date.now()}`,
        bureau: 'Equifax',
        creditBureauReport: { SCORE: { BureauScore: 742 } },
        name: cleanName,
        pan: cleanPan,
        mobile: cleanMobile,
        data: { creditScore: 742, reportFound: true, scoreBand: 'Good' },
        message: 'Credit report fetched successfully (dev bypass active)',
      };
    }

    throw error;
  }
}
