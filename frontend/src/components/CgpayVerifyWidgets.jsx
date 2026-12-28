import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';

let cachedVerifyEnabled = null;
let inFlightVerifyStatus = null;

/**
 * Checks whether CGPey Verification / CIBIL APIs are enabled on the server (`CGPEY_ENABLED` in backend `.env`).
 * Returns `null` while loading, `true` when active, or `false` when disabled in `.env`.
 */
export function useCgpayStatus() {
  const [enabled, setEnabled] = useState(cachedVerifyEnabled);

  useEffect(() => {
    if (cachedVerifyEnabled !== null) {
      setEnabled(cachedVerifyEnabled);
      return undefined;
    }
    let active = true;
    if (!inFlightVerifyStatus) {
      inFlightVerifyStatus = api.verify.status()
        .then((res) => {
          const isOn = Boolean(res?.enabled);
          cachedVerifyEnabled = isOn;
          return isOn;
        })
        .catch(() => false)
        .finally(() => {
          inFlightVerifyStatus = null;
        });
    }
    inFlightVerifyStatus.then((isOn) => {
      if (active) setEnabled(isOn);
    });
    return () => {
      active = false;
    };
  }, []);

  return enabled;
}

// Verhoeff Aadhaar checksum (matches backend validation)
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

export function isValidAadhaar(raw) {
  const s = String(raw || '').replace(/\D/g, '');
  if (!/^[2-9]\d{11}$/.test(s)) return false;
  let c = 0;
  [...s].reverse().forEach((ch, i) => {
    c = VERHOEFF_D[c][VERHOEFF_P[i % 8][Number(ch)]];
  });
  return c === 0;
}

export const PAN_REGEX = /^[A-Z]{5}\d{4}[A-Z]$/;
export const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const VOTER_REGEX = /^[A-Z0-9/-]{6,20}$/;

const cardStyle = {
  background: '#f8fafc',
  border: '1px solid #cbd5e1',
  borderRadius: 8,
  padding: '10px 12px',
  marginTop: 6,
  fontSize: 12,
  lineHeight: 1.5,
  color: '#1e293b',
};

const successCardStyle = {
  ...cardStyle,
  background: '#f0fdf4',
  borderColor: '#86efac',
};

const gridStyle = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
  gap: '6px 12px',
  marginTop: 6,
};

function KV({ label, value }) {
  if (value === undefined || value === null || value === '') return null;
  const text = Array.isArray(value)
    ? value.map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))).filter(Boolean).join(', ')
    : typeof value === 'object'
      ? Object.values(value).filter(Boolean).join(', ')
      : String(value);
  if (!text) return null;
  return (
    <div>
      <div style={{ fontSize: 10, color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.3 }}>{label}</div>
      <div style={{ fontWeight: 600, color: '#0f172a', wordBreak: 'break-word' }}>{text}</div>
    </div>
  );
}

/**
 * Shared reusable hook managing deduplicated CGPey lookups for:
 * - Aadhaar -> PAN (auto-populates PAN & locks it + shows PAN holder name)
 * - PAN verification (auto-shows PAN holder name beside PAN)
 * - Voter ID verification (returns & shows all backend Voter details)
 * - Bank Pennyless verification (returns account_holder_name + bank/branch)
 * - Optional Aadhaar OKYC OTP flow
 */
export function useCgpayKyc({
  aadhaar = '',
  pan = '',
  voterId = '',
  accountNumber = '',
  ifsc = '',
  checkDuplicate = false,
  autoLookup = true,
  skipInitialAutoLookup = false,
  initialPanHolderName = '',
  initialPanFromAadhaar = false,
  initialVoterDetails = null,
  initialAccountHolderName = '',
  initialBankDetails = null,
  initialAadhaarDetails = null,
  onPanFromAadhaar,
  onBankHolderFound,
} = {}) {
  const [aadhaarBusy, setAadhaarBusy] = useState(false);
  const [aadhaarPanMsg, setAadhaarPanMsg] = useState('');
  const [panFromAadhaar, setPanFromAadhaar] = useState(Boolean(initialPanFromAadhaar));

  const [panBusy, setPanBusy] = useState(false);
  const [panHolderName, setPanHolderName] = useState(initialPanHolderName || '');
  const [panDetails, setPanDetails] = useState(null);
  const [panVerified, setPanVerified] = useState(Boolean(initialPanHolderName));
  const [panError, setPanError] = useState('');

  const [voterBusy, setVoterBusy] = useState(false);
  const [voterDetails, setVoterDetails] = useState(initialVoterDetails || null);
  const [voterVerified, setVoterVerified] = useState(Boolean(initialVoterDetails));
  const [voterError, setVoterError] = useState('');

  const [bankBusy, setBankBusy] = useState(false);
  const [accountHolderName, setAccountHolderName] = useState(initialAccountHolderName || '');
  const [bankDetails, setBankDetails] = useState(initialBankDetails || null);
  const [bankVerified, setBankVerified] = useState(Boolean(initialAccountHolderName || initialBankDetails));
  const [bankError, setBankError] = useState('');

  const [okycData, setOkycData] = useState(initialAadhaarDetails || null);
  const cgpayEnabled = useCgpayStatus();

  const cleanAadhaar = String(aadhaar || '').replace(/\D/g, '');
  const cleanPan = String(pan || '').trim().toUpperCase();
  const cleanVoter = String(voterId || '').trim().toUpperCase();
  const cleanAccount = String(accountNumber || '').replace(/\D/g, '');
  const cleanIfsc = String(ifsc || '').trim().toUpperCase();

  const lastAadhaarRef = useRef(skipInitialAutoLookup ? cleanAadhaar : '');
  const lastPanRef = useRef(skipInitialAutoLookup || initialPanHolderName ? cleanPan : '');
  const lastVoterRef = useRef(skipInitialAutoLookup || initialVoterDetails ? cleanVoter : '');
  const lastBankRef = useRef(skipInitialAutoLookup || initialAccountHolderName || initialBankDetails ? `${cleanAccount}:${cleanIfsc}` : '');

  // Keep refs to callbacks so effect deps stay stable
  const onPanFromAadhaarRef = useRef(onPanFromAadhaar);
  onPanFromAadhaarRef.current = onPanFromAadhaar;
  const onBankHolderFoundRef = useRef(onBankHolderFound);
  onBankHolderFoundRef.current = onBankHolderFound;

  const verifyAadhaarPan = useCallback(async (numOverride) => {
    if (cgpayEnabled === false) return null;
    const num = String(numOverride ?? cleanAadhaar).replace(/\D/g, '');
    if (!isValidAadhaar(num)) {
      if (numOverride !== undefined) {
        setAadhaarPanMsg('Enter a valid 12-digit Aadhaar number (Verhoeff check).');
      }
      return null;
    }
    if (numOverride === undefined && lastAadhaarRef.current === num) return null;
    lastAadhaarRef.current = num;
    setAadhaarBusy(true);
    setAadhaarPanMsg('');
    try {
      const res = await api.verify.aadhaarToPan(num, { checkDuplicate, fetchPanDetails: true });
      if (res?.panFound && res?.pan) {
        setPanFromAadhaar(true);
        const holder = res.panDetails?.fullName || res.panDetails?.name || '';
        if (holder) {
          setPanHolderName(holder);
          setPanVerified(true);
        }
        if (res.panDetails) setPanDetails(res.panDetails);
        lastPanRef.current = res.pan;
        setPanError('');
        setAadhaarPanMsg(`PAN fetched & locked from Aadhaar: ${res.pan}`);
        onPanFromAadhaarRef.current?.(res.pan, holder, res.panDetails);
      } else {
        setPanFromAadhaar(false);
        setAadhaarPanMsg('No PAN linked with this Aadhaar — enter PAN manually.');
      }
      return res;
    } catch (err) {
      setAadhaarPanMsg(err.message || 'Aadhaar-to-PAN lookup unavailable; enter PAN manually.');
      return null;
    } finally {
      setAadhaarBusy(false);
    }
  }, [cleanAadhaar, checkDuplicate, cgpayEnabled]);

  const verifyPanNumber = useCallback(async (panOverride, force = false) => {
    if (cgpayEnabled === false) return null;
    const p = String(panOverride ?? cleanPan).trim().toUpperCase();
    if (!PAN_REGEX.test(p)) return null;
    if (!force && lastPanRef.current === p) return null;
    lastPanRef.current = p;
    setPanBusy(true);
    setPanError('');
    try {
      const res = await api.verify.pan(p, checkDuplicate, false);
      const d = res?.data || res;
      const holder = d?.fullName || d?.name || '';
      setPanHolderName(holder);
      setPanDetails(d || null);
      setPanVerified(res?.status === 'verified' || Boolean(holder));
      return d;
    } catch (err) {
      setPanHolderName('');
      setPanDetails(null);
      setPanVerified(false);
      setPanError(err.message || 'PAN verification failed');
      return null;
    } finally {
      setPanBusy(false);
    }
  }, [cleanPan, checkDuplicate, cgpayEnabled]);

  const verifyVoter = useCallback(async (voterOverride, force = false) => {
    if (cgpayEnabled === false) return null;
    const v = String(voterOverride ?? cleanVoter).trim().toUpperCase();
    if (!VOTER_REGEX.test(v)) return null;
    if (!force && lastVoterRef.current === v) return null;
    lastVoterRef.current = v;
    setVoterBusy(true);
    setVoterError('');
    try {
      const res = await api.verify.voterId(v);
      const d = res?.data || res;
      setVoterDetails(d || null);
      setVoterVerified(true);
      return d;
    } catch (err) {
      setVoterDetails(null);
      setVoterVerified(false);
      setVoterError(err.message || 'Voter ID verification failed');
      return null;
    } finally {
      setVoterBusy(false);
    }
  }, [cleanVoter, cgpayEnabled]);

  const verifyBank = useCallback(async (acctOverride, ifscOverride, force = false) => {
    if (cgpayEnabled === false) return null;
    const a = String(acctOverride ?? cleanAccount).replace(/\D/g, '');
    const i = String(ifscOverride ?? cleanIfsc).trim().toUpperCase();
    if (!/^\d{9,18}$/.test(a) || !IFSC_REGEX.test(i)) return null;
    const key = `${a}:${i}`;
    if (!force && lastBankRef.current === key) return null;
    lastBankRef.current = key;
    setBankBusy(true);
    setBankError('');
    try {
      const res = await api.verify.bankPennyless(a, i);
      const d = res?.data || res;
      const isOk = Boolean(res?.isValid ?? d?.is_valid ?? (res?.success && (d?.accountHolderName || d?.account_holder_name)));
      if (!isOk) {
        setAccountHolderName('');
        setBankDetails(null);
        setBankVerified(false);
        setBankError(res?.message || d?.failure_reason || 'Bank account is invalid');
        return null;
      }
      const holder = d?.accountHolderName || d?.account_holder_name || '';
      setAccountHolderName(holder);
      setBankDetails(d || null);
      setBankVerified(true);
      if (holder || d?.bankName) {
        onBankHolderFoundRef.current?.(holder, d?.bankName || '', d);
      }
      return d;
    } catch (err) {
      setAccountHolderName('');
      setBankDetails(null);
      setBankVerified(false);
      setBankError(err.message || 'Bank account verification failed');
      return null;
    } finally {
      setBankBusy(false);
    }
  }, [cleanAccount, cleanIfsc, cgpayEnabled]);

  // Reset locked PAN if user edits Aadhaar away from matched number
  useEffect(() => {
    if (!autoLookup || cgpayEnabled !== true) return;
    if (cleanAadhaar.length === 12 && isValidAadhaar(cleanAadhaar)) {
      if (lastAadhaarRef.current !== cleanAadhaar) {
        verifyAadhaarPan(cleanAadhaar);
      }
    } else if (lastAadhaarRef.current && cleanAadhaar !== lastAadhaarRef.current) {
      lastAadhaarRef.current = '';
      if (panFromAadhaar) {
        setPanFromAadhaar(false);
        setAadhaarPanMsg('');
      }
    }
  }, [cleanAadhaar, autoLookup, cgpayEnabled, panFromAadhaar, verifyAadhaarPan]);

  // Auto-verify manual PAN when valid 10-char PAN entered
  useEffect(() => {
    if (!autoLookup || cgpayEnabled !== true) return;
    if (PAN_REGEX.test(cleanPan) && lastPanRef.current !== cleanPan) {
      verifyPanNumber(cleanPan);
    } else if (!PAN_REGEX.test(cleanPan)) {
      if (lastPanRef.current) {
        lastPanRef.current = '';
        setPanHolderName('');
        setPanVerified(false);
        setPanDetails(null);
      }
      setPanError('');
    }
  }, [cleanPan, autoLookup, cgpayEnabled, verifyPanNumber]);

  // Auto-verify Voter ID once standard 10-char EPIC is typed (short 6-9 char IDs use Verify button to avoid partial calls)
  useEffect(() => {
    if (!autoLookup || cgpayEnabled !== true) return;
    if (/^[A-Z]{2,3}\d{7}$/.test(cleanVoter) && lastVoterRef.current !== cleanVoter) {
      verifyVoter(cleanVoter);
    } else if (!cleanVoter) {
      lastVoterRef.current = '';
      setVoterDetails(null);
      setVoterVerified(false);
      setVoterError('');
    }
  }, [cleanVoter, autoLookup, cgpayEnabled, verifyVoter]);

  // Auto-verify Bank Pennyless when both 9-18 digit Account & valid IFSC are present (debounced slightly for typing)
  useEffect(() => {
    if (!autoLookup || cgpayEnabled !== true) return;
    if (/^\d{9,18}$/.test(cleanAccount) && IFSC_REGEX.test(cleanIfsc)) {
      const key = `${cleanAccount}:${cleanIfsc}`;
      if (lastBankRef.current !== key) {
        const timer = setTimeout(() => verifyBank(cleanAccount, cleanIfsc), 550);
        return () => clearTimeout(timer);
      }
    } else {
      setAccountHolderName('');
      setBankVerified(false);
    }
    return undefined;
  }, [cleanAccount, cleanIfsc, autoLookup, cgpayEnabled, verifyBank]);

  return {
    enabled: cgpayEnabled === true,
    aadhaarBusy,
    aadhaarPanMsg,
    panFromAadhaar,
    verifyAadhaarPan,
    panBusy,
    panHolderName,
    panDetails,
    panVerified,
    panError,
    verifyPanNumber,
    voterBusy,
    voterDetails,
    voterVerified,
    voterError,
    verifyVoter,
    bankBusy,
    accountHolderName,
    bankDetails,
    bankVerified,
    bankError,
    verifyBank,
    okycData,
    setOkycData,
    unlockPanFromAadhaar: () => setPanFromAadhaar(false),
    submissionMeta: {
      panFromAadhaar,
      panHolderName,
      voterVerifiedAt: voterVerified ? new Date().toISOString() : undefined,
      voterDetails: voterDetails || undefined,
      accountHolderName,
      bankVerifiedDetails: bankDetails || undefined,
      aadhaarVerifiedAt: okycData ? new Date().toISOString() : undefined,
      aadhaarDetails: okycData || undefined,
    },
  };
}

/** Inline PAN holder badge displayed right next to/under PAN input */
export function PanHolderBadge({ busy, holderName, lockedFromAadhaar, error, onVerify }) {
  const cgpayEnabled = useCgpayStatus();
  if (busy) return <div style={{ fontSize: 11, color: '#2563eb', marginTop: 4 }}>Verifying PAN & fetching name...</div>;
  if (error) return <div style={{ fontSize: 11, color: '#dc2626', marginTop: 4 }}>{error}</div>;
  if (!holderName && !lockedFromAadhaar) {
    return cgpayEnabled === true && onVerify ? (
      <button type="button" onClick={onVerify} style={{ marginTop: 4, fontSize: 11, padding: '2px 8px', borderRadius: 4, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}>
        Verify PAN Name
      </button>
    ) : null;
  }
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 4, fontSize: 12 }}>
      {holderName && (
        <span style={{ background: '#dcfce7', color: '#166534', border: '1px solid #86efac', borderRadius: 5, padding: '2px 8px', fontWeight: 600 }}>
          ✓ Name: {holderName}
        </span>
      )}
      {lockedFromAadhaar && (
        <span style={{ background: '#dbeafe', color: '#1e40af', border: '1px solid #93c5fd', borderRadius: 5, padding: '2px 8px', fontWeight: 600, fontSize: 11 }}>
          🔒 Fetched from Aadhaar (Read-only)
        </span>
      )}
    </div>
  );
}

/** Structured card displaying ALL Voter ID backend fields returned by CGPey */
export function VoterDetailsCard({ details, busy, error, title = 'Voter ID Backend Details' }) {
  if (busy) return <div style={cardStyle}>Fetching Voter ID details from election registry...</div>;
  if (error) return <div style={{ ...cardStyle, background: '#fef2f2', borderColor: '#fca5a5', color: '#b91c1c' }}>{error}</div>;
  if (!details) return null;
  return (
    <div style={successCardStyle}>
      <div style={{ fontWeight: 700, color: '#166534', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>✓ {title} {details.voterId ? `(${details.voterId})` : ''}</span>
        {details.isActive !== undefined && (
          <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 10, background: details.isActive ? '#16a34a' : '#dc2626', color: '#fff' }}>
            {details.isActive ? 'ACTIVE' : 'INACTIVE'}
          </span>
        )}
      </div>
      <div style={gridStyle}>
        <KV label="Full Name" value={details.fullName || details.name} />
        <KV label={details.relationType ? `${details.relationType} Name` : 'Relative Name'} value={details.relationName} />
        <KV label="Gender" value={details.gender} />
        <KV label="Age / DOB" value={[details.age ? `${details.age} yrs` : '', details.dateOfBirth || details.dob].filter(Boolean).join(' · ')} />
        <KV label="Assembly Constituency" value={details.assemblyConstituency} />
        <KV label="Parliamentary Constituency" value={details.parliamentaryConstituency} />
        <KV label="Polling Station" value={details.pollingStation} />
        <KV label="Part Name / No" value={details.partName || details.partNumber} />
        <KV label="District" value={details.district} />
        <KV label="State" value={details.state} />
        <KV label="Address" value={details.address} />
      </div>
    </div>
  );
}

/** Inline Bank Pennyless card displayed beside/under Account Number */
export function BankHolderCard({ busy, holderName, details, error, onVerify, canVerify }) {
  const cgpayEnabled = useCgpayStatus();
  if (busy) return <div style={cardStyle}>Verifying bank account (Pennyless)...</div>;
  if (error) return <div style={{ ...cardStyle, background: '#fef2f2', borderColor: '#fca5a5', color: '#b91c1c' }}>{error}</div>;
  if (!holderName && !details) {
    return cgpayEnabled === true && canVerify && onVerify ? (
      <button type="button" onClick={onVerify} style={{ marginTop: 4, fontSize: 11, padding: '3px 10px', borderRadius: 4, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}>
        Verify Bank Account
      </button>
    ) : null;
  }
  const displayHolder = holderName || details?.accountHolderName || details?.account_holder_name || '';
  return (
    <div style={successCardStyle}>
      <div style={{ fontWeight: 700, color: '#166534' }}>
        ✓ Account Holder: {displayHolder || 'Verified'}
      </div>
      <div style={gridStyle}>
        <KV label="Bank Name" value={details?.bankName || details?.bank_name} />
        <KV label="Branch" value={details?.bankBranch || details?.bank_branch} />
        <KV label="IFSC" value={details?.ifscCode || details?.ifsc} />
        <KV label="RRN" value={details?.rrn} />
        <KV label="Bank Address" value={details?.bankAddress} />
      </div>
    </div>
  );
}

/** Detailed PAN backend response card (for Business Loan, KYC, HR Employee) */
export function PanDetailsCard({ details, title = 'PAN Backend Verification Details' }) {
  if (!details) return null;
  return (
    <div style={successCardStyle}>
      <div style={{ fontWeight: 700, color: '#166534' }}>
        ✓ {title} {details.pan ? `(${details.pan})` : ''}
      </div>
      <div style={gridStyle}>
        <KV label="Full Name" value={details.fullName || details.name} />
        <KV label="PAN Number" value={details.pan || details.panNumber} />
        <KV label="PAN Type" value={details.panType} />
        <KV label="DOB" value={details.dob} />
        <KV label="Gender" value={details.gender} />
        <KV label="Aadhaar Linked" value={details.aadhaarLinked === undefined ? '' : (details.aadhaarLinked ? 'Yes' : 'No')} />
        <KV label="Masked Aadhaar" value={details.aadhaarNumber} />
        <KV label="Mobile / Email" value={[details.mobile, details.email].filter(Boolean).join(' · ')} />
        <KV label="Address" value={details.addressDetails} />
      </div>
    </div>
  );
}

/** Detailed GST backend response card */
export function GstDetailsCard({ details, title = 'GST Verification Details' }) {
  if (!details) return null;
  return (
    <div style={successCardStyle}>
      <div style={{ fontWeight: 700, color: '#166534', display: 'flex', justifyContent: 'space-between' }}>
        <span>✓ {title}</span>
        {(details.registrationStatus || details.gstStatus || details.status) && (
          <span style={{ fontSize: 11, padding: '1px 8px', borderRadius: 10, background: '#16a34a', color: '#fff' }}>
            {details.registrationStatus || details.gstStatus || details.status}
          </span>
        )}
      </div>
      <div style={gridStyle}>
        <KV label="Legal Name" value={details.legalName || details.businessName} />
        <KV label="Trade Name" value={details.tradeName} />
        <KV label="GSTIN" value={details.gstNumber} />
        <KV label="Registration Date" value={details.registrationDate} />
        <KV label="Constitution" value={details.constitutionOfBusiness} />
        <KV label="Taxpayer Type" value={details.taxpayerType} />
        <KV label="Nature of Business" value={details.natureOfBusiness} />
        <KV label="Registered Address" value={details.addressText || details.address} />
      </div>
    </div>
  );
}

/** Detailed Aadhaar OKYC response card */
export function AadhaarOkycCard({ data, title = 'Aadhaar OKYC Verified Details' }) {
  if (!data) return null;
  return (
    <div style={successCardStyle}>
      <div style={{ fontWeight: 700, color: '#166534' }}>✓ {title}</div>
      <div style={{ display: 'flex', gap: 12, marginTop: 6, alignItems: 'flex-start' }}>
        {data.photo && (
          <img
            src={data.photo.startsWith('data:') ? data.photo : `data:image/jpeg;base64,${data.photo}`}
            alt="Aadhaar eKYC"
            style={{ width: 56, height: 68, objectFit: 'cover', borderRadius: 6, border: '1px solid #86efac' }}
          />
        )}
        <div style={{ ...gridStyle, flex: 1, marginTop: 0 }}>
          <KV label="Name" value={data.name} />
          <KV label="DOB" value={data.dob} />
          <KV label="Gender" value={data.gender} />
          <KV label="Care Of" value={data.careof || data.careOf} />
          <KV label="District / State" value={[data.district, data.state, data.pincode].filter(Boolean).join(', ')} />
          <KV label="Address" value={data.address} />
        </div>
      </div>
    </div>
  );
}

/** Detailed Driving Licence backend card */
export function DrivingLicenceCard({ data, title = 'Driving Licence Verified Details' }) {
  if (!data) return null;
  return (
    <div style={successCardStyle}>
      <div style={{ fontWeight: 700, color: '#166534' }}>✓ {title} {data.documentId ? `(${data.documentId})` : ''}</div>
      <div style={gridStyle}>
        <KV label="Holder Name" value={data.name} />
        <KV label="DOB" value={data.dateOfBirth} />
        <KV label="S/D/W Of" value={data.dependentName} />
        <KV label="Blood Group" value={data.bloodGroup} />
        <KV label="RTO" value={data.rtoDetails} />
        <KV label="Validity" value={data.validity} />
        <KV label="Vehicle Classes" value={Array.isArray(data.vehicleClassDetails) ? data.vehicleClassDetails.map((c) => c.cov || c.class || JSON.stringify(c)).join(', ') : data.vehicleClassDetails} />
        <KV label="Address" value={data.address} />
      </div>
    </div>
  );
}

/** Detailed Vehicle RC backend card */
export function VehicleRcCard({ data, title = 'Vehicle RC Verified Details' }) {
  if (!data) return null;
  return (
    <div style={successCardStyle}>
      <div style={{ fontWeight: 700, color: '#166534', display: 'flex', justifyContent: 'space-between' }}>
        <span>✓ {title} {data.regNo ? `(${data.regNo})` : ''}</span>
        {data.rcStatus && <span style={{ fontSize: 11, padding: '1px 8px', borderRadius: 10, background: '#16a34a', color: '#fff' }}>{data.rcStatus}</span>}
      </div>
      <div style={gridStyle}>
        <KV label="Owner Name" value={data.ownerName} />
        <KV label="Make & Model" value={[data.manufacturerName, data.model].filter(Boolean).join(' · ')} />
        <KV label="Class / Fuel / Colour" value={[data.vehicleClass, data.fuelType, data.vehicleColour].filter(Boolean).join(' · ')} />
        <KV label="Emission Norms" value={data.normsType} />
        <KV label="RTO Authority" value={data.regAuthority} />
        <KV label="Reg / Expiry" value={[data.regDate, data.rcExpiryDate].filter(Boolean).join(' → ')} />
        <KV label="Insurance" value={[data.insuranceCompanyName, data.insuranceUpto ? `upto ${data.insuranceUpto}` : ''].filter(Boolean).join(' · ')} />
        <KV label="PUCC Upto" value={data.puccUpto} />
        <KV label="Financer" value={data.financed ? (data.rcFinancer || 'Financed') : 'Not Financed'} />
        <KV label="Address" value={data.presentAddress} />
      </div>
    </div>
  );
}

/** Reusable Aadhaar OKYC inline OTP modal/widget for Aadhaar verification (used by Business Loan, HR, Forms) */
export function InlineAadhaarOkyc({ aadhaarNumber = '', memberId = '', mobile = '', checkDuplicate = false, onVerified, buttonLabel = 'Verify Aadhaar OTP', alwaysShow = false }) {
  const cgpayEnabled = useCgpayStatus();
  const [sessionId, setSessionId] = useState('');
  const [mobileMasked, setMobileMasked] = useState('');
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [verifiedData, setVerifiedData] = useState(null);

  const sendOtp = async () => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const payload = memberId ? { memberId, checkDuplicate, mobile } : { aadhaarNumber: String(aadhaarNumber).replace(/\D/g, ''), checkDuplicate, mobile };
      const res = await api.verify.initiateOkyc(payload);
      const d = res?.data || res;
      if (d?.sessionId) {
        setSessionId(d.sessionId);
        setMobileMasked(d.mobileMasked || '');
        setMsg(res?.message || `Aadhaar OTP sent${d.mobileMasked ? ` to ${d.mobileMasked}` : ''}`);
      } else {
        setErr(res?.message || 'Could not initiate Aadhaar OTP');
      }
    } catch (e) {
      setErr(e.message || 'Failed to initiate Aadhaar OTP');
    } finally {
      setBusy(false);
    }
  };

  const confirmOtp = async () => {
    if (!otp || otp.trim().length < 4) {
      setErr('Enter the OTP received on Aadhaar-linked mobile');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const payload = memberId
        ? { sessionId, otp: otp.trim(), memberId }
        : { sessionId, otp: otp.trim(), aadhaarNumber: String(aadhaarNumber).replace(/\D/g, '') };
      const res = await api.verify.verifyOkyc(payload);
      const aData = res?.data?.aadhaarData || res?.aadhaarData || res?.data || {};
      setVerifiedData(aData);
      setSessionId('');
      setOtp('');
      setMsg('Aadhaar OKYC verified successfully');
      onVerified?.(aData, res);
    } catch (e) {
      setErr(e.message || 'Invalid OTP');
    } finally {
      setBusy(false);
    }
  };

  if (!alwaysShow && cgpayEnabled !== true) return null;

  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <button
          type="button"
          onClick={sendOtp}
          disabled={busy || (!memberId && !isValidAadhaar(aadhaarNumber))}
          style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #2563eb', background: verifiedData ? '#16a34a' : '#2563eb', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}
        >
          {busy ? 'Sending...' : verifiedData ? '✓ Aadhaar OTP Verified (Re-verify)' : buttonLabel}
        </button>
        {sessionId && (
          <>
            <input
              type="text"
              inputMode="numeric"
              maxLength={8}
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
              placeholder={mobileMasked ? `OTP (${mobileMasked})` : 'Enter Aadhaar OTP'}
              style={{ width: 150, padding: '5px 8px', borderRadius: 6, border: '1px solid #94a3b8', fontSize: 12 }}
            />
            <button
              type="button"
              onClick={confirmOtp}
              disabled={busy}
              style={{ padding: '6px 12px', borderRadius: 6, border: 'none', background: '#059669', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
            >
              Confirm OTP
            </button>
          </>
        )}
      </div>
      {msg && <div style={{ fontSize: 11, color: '#15803d', marginTop: 4 }}>{msg}</div>}
      {err && <div style={{ fontSize: 11, color: '#dc2626', marginTop: 4 }}>{err}</div>}
      {verifiedData && <AadhaarOkycCard data={verifiedData} />}
    </div>
  );
}

/** Combined read-only verification snapshot renderer for KYC Approval, Synopsis, Complete Details */
export function MemberVerificationSummary({ member, title = 'CGPey Backend Verification Details' }) {
  if (!member) return null;
  const hasAny = member.panHolderName || member.voterDetails || member.accountHolderName || member.bankVerifiedDetails || member.aadhaarDetails;
  if (!hasAny) return null;
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a', marginBottom: 4 }}>{title}</div>
      {(member.panHolderName || member.panFromAadhaar) && (
        <div style={successCardStyle}>
          <strong>PAN Verification:</strong> Holder Name: <strong>{member.panHolderName || '—'}</strong>
          {member.panFromAadhaar && <span style={{ marginLeft: 8, color: '#1d4ed8' }}>(Fetched &amp; locked via Aadhaar)</span>}
        </div>
      )}
      {member.voterDetails && <VoterDetailsCard details={member.voterDetails} />}
      {(member.accountHolderName || member.bankVerifiedDetails) && (
        <BankHolderCard holderName={member.accountHolderName} details={member.bankVerifiedDetails} />
      )}
      {member.aadhaarDetails && <AadhaarOkycCard data={member.aadhaarDetails} />}
    </div>
  );
}
