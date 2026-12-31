import { useEffect, useState, useRef } from 'react';
import { api } from '../../../api/client.js';
import { useEmployeeApp } from '../EmployeeAppContext.jsx';
import Icon from '../../../components/Icon.jsx';
import { PanHolderBadge, VoterDetailsCard, useCgpayKyc } from '../../../components/CgpayVerifyWidgets.jsx';

const RELATIONS = ['Husband', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Uncle', 'Other'];

// Compress image helper
async function compressImageFile(file, maxWidth = 800, quality = 0.7) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target.result;
      img.onload = () => {
        const elem = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }
        elem.width = width;
        elem.height = height;
        const ctx = elem.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(elem.toDataURL('image/jpeg', quality));
      };
      img.onerror = (e) => reject(e);
    };
    reader.onerror = (e) => reject(e);
  });
}

export default function EmployeeGuarantorChange() {
  const { empUser, t } = useEmployeeApp();
  const [tab, setTab] = useState('new'); // 'new' | 'list'
  const [query, setQuery] = useState('');
  const [member, setMember] = useState(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Form Fields
  const [name, setName] = useState('');
  const [relation, setRelation] = useState('Husband');
  const [mobile, setMobile] = useState('');
  const [aadhaar, setAadhaar] = useState('');
  const [pan, setPan] = useState('');
  const [voterId, setVoterId] = useState('');
  const [panVerified, setPanVerified] = useState(false);
  const [verifyingPan, setVerifyingPan] = useState(false);
  const [address, setAddress] = useState('');
  const [reason, setReason] = useState('');
  const [sameAsGuarantor, setSameAsGuarantor] = useState(false);

  // OTP Verification for new guarantor
  const [guarantorOtpVerified, setGuarantorOtpVerified] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [showOtpField, setShowOtpField] = useState(false);
  const [guarantorOtp, setGuarantorOtp] = useState('');
  const [guarantorChallengeId, setGuarantorChallengeId] = useState('');
  const [guarantorDevOtp, setGuarantorDevOtp] = useState('');
  const [otpError, setOtpError] = useState('');

  // Photos
  const [photo, setPhoto] = useState('');
  const [signature, setSignature] = useState('');
  const [aadhaarPhoto, setAadhaarPhoto] = useState('');
  const [aadhaarBackPhoto, setAadhaarBackPhoto] = useState('');
  const [panPhoto, setPanPhoto] = useState('');
  const [jointPhoto, setJointPhoto] = useState('');
  const [uploadingDoc, setUploadingDoc] = useState('');

  const [submitting, setSubmitting] = useState(false);

  // List of requests
  const [requests, setRequests] = useState([]);
  const [listLoading, setListLoading] = useState(false);

  const photoInputRef = useRef(null);
  const sigInputRef = useRef(null);
  const aadhaarFrontRef = useRef(null);
  const aadhaarBackRef = useRef(null);
  const panInputRef = useRef(null);
  const jointPhotoRef = useRef(null);

  const cgpay = useCgpayKyc({
    aadhaar,
    pan,
    voterId,
    onPanFromAadhaar: (panVal, holder) => {
      setPan(panVal);
      setPanVerified(true);
      if (holder && !name) setName(holder);
    },
  });

  const handleSendGuarantorOtp = async () => {
    if (!/^\d{10}$/.test(mobile.replace(/\D/g, ''))) {
      setOtpError('Please enter a valid 10-digit mobile number first');
      return;
    }
    setSendingOtp(true);
    setOtpError('');
    try {
      const res = await api.employeeApp.sendGuarantorOtp({ mobile: mobile.replace(/\D/g, '').slice(-10) });
      setGuarantorChallengeId(res.challengeId);
      if (res.devOtp) setGuarantorDevOtp(res.devOtp);
      setShowOtpField(true);
    } catch (err) {
      setOtpError(err.message || 'Failed to send OTP');
    } finally {
      setSendingOtp(false);
    }
  };

  const handleVerifyGuarantorOtp = async () => {
    if (!/^\d{6}$/.test(guarantorOtp.trim())) {
      setOtpError('Enter 6-digit OTP');
      return;
    }
    setVerifyingOtp(true);
    setOtpError('');
    try {
      await api.employeeApp.verifyGuarantorOtp({
        mobile: mobile.replace(/\D/g, '').slice(-10),
        otp: guarantorOtp.trim(),
        challengeId: guarantorChallengeId,
      });
      setGuarantorOtpVerified(true);
      setShowOtpField(false);
    } catch (err) {
      setOtpError(err.message || 'Invalid OTP');
    } finally {
      setVerifyingOtp(false);
    }
  };

  const handleVerifyPan = async () => {
    const cleanPan = (pan || '').trim().toUpperCase();
    if (!cleanPan || !/^[A-Z]{5}\d{4}[A-Z]$/.test(cleanPan)) {
      setError('Enter a valid 10-character PAN');
      return;
    }
    setVerifyingPan(true);
    setError('');
    try {
      const res = await api.verify.pan(cleanPan);
      if (res.success || res.status === 'VERIFIED') {
        setPanVerified(true);
        if (res.data?.name && !name) {
          setName(res.data.name);
        }
        setSuccess(`✓ Guarantor PAN verified: ${res.data?.name || cleanPan}`);
      } else {
        setError(res.message || 'PAN verification failed');
      }
    } catch (err) {
      setError(err.message || 'PAN verification error');
    } finally {
      setVerifyingPan(false);
    }
  };

  const fetchRequests = async () => {
    setListLoading(true);
    try {
      const data = await api.employeeApp.guarantorRequests();
      setRequests(data.items || []);
    } catch (err) {
      console.error(err);
    } finally {
      setListLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'list') {
      fetchRequests();
    }
  }, [tab]);

  const handleSearch = async (e) => {
    e?.preventDefault();
    if (!query.trim()) return;
    setSearchLoading(true);
    setError('');
    setMember(null);
    try {
      const data = await api.employeeApp.memberSynopsis(query.trim());
      const mem = data.member || data;
      setMember(mem);
    } catch (err) {
      setError(err.message || 'Member not found');
    } finally {
      setSearchLoading(false);
    }
  };

  const handleFileUpload = async (e, setter, key) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingDoc(key);
    try {
      const compressed = await compressImageFile(file, 800, 0.75);
      setter(compressed);
    } catch (err) {
      setError(`Failed to read ${key} image: ${err.message}`);
    } finally {
      setUploadingDoc('');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!member) return;
    if (!name.trim()) return setError('Please enter new guarantor full name');
    const cleanGAadhaar = aadhaar.replace(/\D/g, '');
    const cleanGPan = pan.trim().toUpperCase();
    const cleanGVoter = voterId.trim().toUpperCase();
    const cleanGMob = mobile.replace(/\D/g, '').slice(-10);
    if (!/^\d{10}$/.test(cleanGMob)) return setError('Enter valid 10-digit mobile number for new guarantor');
    if (!/^\d{12}$/.test(cleanGAadhaar)) return setError('Valid 12-digit Guarantor Aadhaar number is mandatory');
    const mAadhaar = String(member.aadhaar || '').replace(/\D/g, '');
    const mPan = String(member.pan || '').trim().toUpperCase();
    const mVoter = String(member.voterId || '').trim().toUpperCase();
    const mMob = String(member.mobile || '').replace(/\D/g, '').slice(-10);
    if (mAadhaar.length === 12 && cleanGAadhaar === mAadhaar) return setError('Duplicate: Guarantor Aadhaar cannot be the same as Member Aadhaar');
    if (cleanGPan && mPan && cleanGPan === mPan) return setError('Duplicate: Guarantor PAN cannot be the same as Member PAN');
    if (cleanGVoter && mVoter && cleanGVoter === mVoter) return setError('Duplicate: Guarantor Voter Card cannot be the same as Member Voter Card');
    if (cleanGMob && mMob && cleanGMob === mMob) return setError('Duplicate: Guarantor Mobile number cannot be the same as Member Mobile number');
    if (!photo) return setError('Guarantor Photo (M) is mandatory');
    if (!signature) return setError('Guarantor Signature (M) is mandatory');
    if (!aadhaarPhoto || !aadhaarBackPhoto) return setError('Guarantor Aadhaar / PAN Front and Back photos (M) are mandatory');
    if (!jointPhoto) return setError('Member + Guarantor Joint Photo (M) is mandatory');

    setSubmitting(true);
    setError('');
    setSuccess('');
    try {
      await api.employeeApp.requestGuarantorChange({
        memberId: member.id || member._id,
        memberCode: member.code,
        name: name.trim(),
        relation,
        mobile: mobile.replace(/\D/g, '').slice(-10),
        aadhaar: aadhaar.replace(/\D/g, ''),
        pan: pan.trim().toUpperCase(),
        voterId: voterId.trim().toUpperCase(),
        ...cgpay.submissionMeta,
        panVerifiedAt: cgpay.panVerified || panVerified ? new Date().toISOString() : undefined,
        address: address.trim(),
        reason: reason.trim(),
        photo,
        signature,
        aadhaarPhoto,
        aadhaarBackPhoto,
        panPhoto,
        jointPhoto,
        sameAsGuarantor,
      });
      setSuccess('Guarantor change request submitted and sent to KYC Approval section!');
      setName('');
      setMobile('');
      setAadhaar('');
      setPan('');
      setAddress('');
      setReason('');
      setPhoto('');
      setSignature('');
      setAadhaarPhoto('');
      setAadhaarBackPhoto('');
      setPanPhoto('');
      setJointPhoto('');
      setGuarantorOtpVerified(false);
      setMember(null);
      setQuery('');
      setTimeout(() => setTab('list'), 1500);
    } catch (err) {
      setError(err.message || 'Failed to submit request');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="emp-page-container">
      {/* Tab bar */}
      <div style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
        <button
          className={tab === 'new' ? 'emp-btn-primary' : 'emp-btn-secondary'}
          style={{ flex: 1, padding: '10px 0', fontSize: '0.9rem' }}
          onClick={() => setTab('new')}
        >
          + Request Change
        </button>
        <button
          className={tab === 'list' ? 'emp-btn-primary' : 'emp-btn-secondary'}
          style={{ flex: 1, padding: '10px 0', fontSize: '0.9rem' }}
          onClick={() => setTab('list')}
        >
          View Requests {requests.length > 0 && `(${requests.length})`}
        </button>
      </div>

      {tab === 'new' ? (
        <>
          {/* Member Search */}
          <div className="emp-card">
            <h3 style={{ fontSize: '1rem', fontWeight: 700, margin: '0 0 10px 0', color: 'var(--emp-text)' }}>
              1. Select Borrower
            </h3>
            <form onSubmit={handleSearch} style={{ display: 'flex', gap: 10 }}>
              <input
                type="text"
                className="emp-input"
                placeholder="Borrower Code, Phone, or Aadhaar..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{ flex: 1 }}
              />
              <button type="submit" className="emp-btn-primary" style={{ padding: '0 16px' }} disabled={searchLoading}>
                {searchLoading ? 'Finding...' : 'Find'}
              </button>
            </form>
          </div>

          {error && (
            <div style={{ background: '#fee2e2', color: '#991b1b', padding: '10px 14px', borderRadius: 8, fontSize: '0.85rem', marginBottom: 12 }}>
              {error}
            </div>
          )}

          {success && (
            <div style={{ background: '#dcfce7', color: '#15803d', padding: '10px 14px', borderRadius: 8, fontSize: '0.85rem', marginBottom: 12 }}>
              {success}
            </div>
          )}

          {member && (
            <form onSubmit={handleSubmit}>
              {/* Existing Guarantor Information */}
              <div className="emp-card">
                <h3 style={{ fontSize: '1rem', fontWeight: 700, margin: '0 0 10px 0', color: 'var(--emp-text)' }}>
                  Current Borrower & Guarantor Details
                </h3>
                <div style={{ background: '#f8fafc', padding: 12, borderRadius: 8, fontSize: '0.82rem', lineHeight: 1.6 }}>
                  <div><strong>Borrower:</strong> {member.name} ({member.code})</div>
                  <div><strong>Mobile:</strong> {member.mobile || 'N/A'} • Branch: {member.branchName || member.branch || 'N/A'}</div>
                  <div style={{ borderTop: '1px solid #e2e8f0', marginTop: 8, paddingTop: 8 }}>
                    <div style={{ color: '#b45309', fontWeight: 700 }}>Existing Guarantor on Record:</div>
                    <div>Name: <strong>{member.guarantor?.name || 'Not Available'}</strong></div>
                    <div>Relation: {member.guarantor?.relation || 'N/A'} • Phone: {member.guarantor?.mobile || 'N/A'}</div>
                    <div>Aadhaar: {member.guarantor?.aadhaar || 'N/A'}</div>
                  </div>
                </div>
              </div>

              {/* New Guarantor Information Card */}
              <div className="emp-card">
                <h3 style={{ fontSize: '1rem', fontWeight: 700, margin: '0 0 14px 0', color: 'var(--emp-text)' }}>
                  2. New Guarantor Information (Software Matching)
                </h3>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                      Full Name *
                    </label>
                    <input
                      type="text"
                      className="emp-input"
                      placeholder="As per Aadhaar"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                      Relation *
                    </label>
                    <select
                      className="emp-input"
                      value={relation}
                      onChange={(e) => setRelation(e.target.value)}
                    >
                      {RELATIONS.map((r) => (
                        <option key={r} value={r}>{r}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                      Mobile Number * {guarantorOtpVerified && <span className="emp-verified-badge" style={{ fontSize: '0.65rem', marginLeft: 4 }}>✓ OTP Verified</span>}
                    </label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        type="tel"
                        className="emp-input"
                        placeholder="10-digit phone"
                        maxLength={10}
                        value={mobile}
                        onChange={(e) => {
                          setMobile(e.target.value.replace(/\D/g, ''));
                          setGuarantorOtpVerified(false);
                        }}
                        required
                        style={{ flex: 1 }}
                      />
                      {!guarantorOtpVerified && (
                        <button
                          type="button"
                          className="emp-btn-secondary"
                          style={{ padding: '4px 10px', fontSize: '0.72rem', whiteSpace: 'nowrap' }}
                          onClick={handleSendGuarantorOtp}
                          disabled={sendingOtp || mobile.length !== 10}
                        >
                          {sendingOtp ? 'Sending...' : 'Send OTP'}
                        </button>
                      )}
                    </div>

                    {showOtpField && !guarantorOtpVerified && (
                      <div style={{ marginTop: 6, background: '#f8fafc', padding: 8, borderRadius: 6, border: '1px solid var(--emp-border)' }}>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            type="text"
                            className="emp-input"
                            placeholder="6-digit OTP"
                            maxLength={6}
                            value={guarantorOtp}
                            onChange={(e) => setGuarantorOtp(e.target.value.replace(/\D/g, ''))}
                            style={{ flex: 1, textAlign: 'center', fontSize: '0.85rem', fontWeight: 700 }}
                          />
                          <button
                            type="button"
                            className="emp-btn-primary"
                            style={{ padding: '4px 10px', fontSize: '0.72rem' }}
                            onClick={handleVerifyGuarantorOtp}
                            disabled={verifyingOtp || guarantorOtp.length !== 6}
                          >
                            {verifyingOtp ? 'Verifying...' : 'Verify'}
                          </button>
                        </div>
                      </div>
                    )}
                    {otpError && <div style={{ fontSize: '0.72rem', color: '#dc2626', marginTop: 4 }}>{otpError}</div>}
                  </div>
                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                      Aadhaar Number
                    </label>
                    <input
                      type="text"
                      className="emp-input"
                      placeholder="12-digit UIDAI"
                      maxLength={12}
                      value={aadhaar}
                      onChange={(e) => setAadhaar(e.target.value.replace(/\D/g, '').slice(0, 12))}
                    />
                    {cgpay.aadhaarBusy && <div style={{ fontSize: '0.7rem', color: '#2563eb' }}>Checking Aadhaar-linked PAN…</div>}
                    {cgpay.aadhaarPanMsg && <div style={{ fontSize: '0.7rem', color: '#0369a1' }}>{cgpay.aadhaarPanMsg}</div>}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', margin: 0 }}>
                        PAN Card {cgpay.panFromAadhaar ? '(Locked)' : '(Optional)'}
                      </label>
                      {(panVerified || cgpay.panVerified) && (
                        <span style={{ fontSize: '0.7rem', color: '#10b981', fontWeight: 700 }}>
                          ✓ Verified
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        type="text"
                        className="emp-input"
                        placeholder="e.g. ABCDE1234F"
                        maxLength={10}
                        readOnly={cgpay.panFromAadhaar}
                        value={pan}
                        onChange={(e) => {
                          if (cgpay.panFromAadhaar) return;
                          setPan(e.target.value.toUpperCase());
                          setPanVerified(false);
                        }}
                        style={{ flex: 1, borderColor: panVerified || cgpay.panVerified ? '#10b981' : undefined, background: cgpay.panFromAadhaar ? '#eff6ff' : undefined }}
                      />
                      {!cgpay.panFromAadhaar && (
                      <button
                        type="button"
                        onClick={() => cgpay.verifyPanNumber(pan, true)}
                        disabled={cgpay.panBusy || verifyingPan || !pan || pan.length !== 10}
                        className="emp-btn-secondary"
                        style={{
                          padding: '0 10px',
                          fontSize: '0.75rem',
                          whiteSpace: 'nowrap',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                          background: panVerified || cgpay.panVerified ? '#dcfce7' : undefined,
                          color: panVerified || cgpay.panVerified ? '#166534' : undefined,
                          borderColor: panVerified || cgpay.panVerified ? '#86efac' : undefined
                        }}
                      >
                        {cgpay.panBusy ? '...' : panVerified || cgpay.panVerified ? '✓ Verified' : 'Verify'}
                      </button>
                      )}
                    </div>
                    <PanHolderBadge busy={cgpay.panBusy} holderName={cgpay.panHolderName} lockedFromAadhaar={cgpay.panFromAadhaar} error={cgpay.panError} />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', margin: 0 }}>Voter ID (Optional)</label>
                      {voterId.length >= 6 && (
                        <button type="button" onClick={() => cgpay.verifyVoter(voterId, true)} disabled={cgpay.voterBusy} className="emp-btn-secondary" style={{ padding: '0 8px', fontSize: '0.72rem' }}>
                          {cgpay.voterBusy ? '...' : cgpay.voterVerified ? '✓ Verified' : 'Verify'}
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      className="emp-input"
                      placeholder="ABC1234567"
                      value={voterId}
                      onChange={(e) => setVoterId(e.target.value.toUpperCase().replace(/[^A-Z0-9/-]/g, '').slice(0, 20))}
                    />
                  </div>
                </div>
                <VoterDetailsCard details={cgpay.voterDetails} busy={cgpay.voterBusy} error={cgpay.voterError} />
                <div style={{ marginBottom: 12 }}>
                  <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                    Full Address
                  </label>
                  <input
                    type="text"
                    className="emp-input"
                    placeholder="Village, Post, Dist"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                  />
                </div>

                <div style={{ marginBottom: 14 }}>
                  <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                    Reason for Guarantor Replacement *
                  </label>
                  <textarea
                    className="emp-input"
                    rows={2}
                    placeholder="Explain why the guarantor is being changed (e.g., deceased, relocated, sickness, borrower family request)..."
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    required
                  />
                </div>
              </div>

              {/* Document and Photo Uploads Card */}
              <div className="emp-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <h3 style={{ fontSize: '1rem', fontWeight: 700, margin: 0, color: 'var(--emp-text)' }}>
                    3. Guarantor KYC Documents &amp; Photos
                  </h3>
                  <span style={{ fontSize: '0.72rem', color: '#b91c1c', fontWeight: 700 }}>(M) = Mandatory for Requisition</span>
                </div>

                {/* Point 14 & 17: Nominee Copy Tick Option */}
                <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: 8, marginBottom: 14, border: '1px solid var(--emp-border)' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: '0.85rem', fontWeight: 700 }}>
                    <input
                      type="checkbox"
                      checked={sameAsGuarantor}
                      onChange={(e) => setSameAsGuarantor(e.target.checked)}
                    />
                    <span>[✓] अगर Guarantor और Nominee Same है तो Same Photo Nominee में भी Show और Sync होगा (Point 14 &amp; 17)</span>
                  </label>
                  <div style={{ fontSize: '0.72rem', color: 'var(--emp-text-muted)', marginLeft: 24, marginTop: 2 }}>
                    Nominee record will automatically sync with this guarantor name, mobile, Aadhaar and photos.
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  {/* Guarantor Photo (M) */}
                  <div style={{ border: `1px ${photo ? 'solid #10b981' : 'dashed #ef4444'}`, padding: 10, borderRadius: 8, textAlign: 'center' }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 6, color: photo ? '#15803d' : '#b91c1c' }}>
                      Photo (M) *
                    </div>
                    {photo ? (
                      <div>
                        <img src={photo} alt="Guarantor" style={{ width: 70, height: 70, objectFit: 'cover', borderRadius: 6, marginBottom: 6 }} />
                        <button type="button" className="emp-btn-secondary" style={{ padding: '2px 8px', fontSize: '0.7rem' }} onClick={() => photoInputRef.current?.click()}>
                          Retake
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="emp-btn-primary" style={{ fontSize: '0.75rem', padding: '6px 12px' }} onClick={() => photoInputRef.current?.click()}>
                        📷 Upload Photo (M)
                      </button>
                    )}
                    <input ref={photoInputRef} type="file" accept="image/*" capture="user" style={{ display: 'none' }} onChange={(e) => handleFileUpload(e, setPhoto, 'Photo')} />
                  </div>

                  {/* Member & Guarantor Joint Photo (M) */}
                  <div style={{ border: `1px ${jointPhoto ? 'solid #10b981' : 'dashed #ef4444'}`, padding: 10, borderRadius: 8, textAlign: 'center' }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 6, color: jointPhoto ? '#15803d' : '#b91c1c' }}>
                      Joint Photo (Member + Guarantor) (M) *
                    </div>
                    {jointPhoto ? (
                      <div>
                        <img src={jointPhoto} alt="Joint Photo" style={{ width: 70, height: 70, objectFit: 'cover', borderRadius: 6, marginBottom: 6 }} />
                        <button type="button" className="emp-btn-secondary" style={{ padding: '2px 8px', fontSize: '0.7rem' }} onClick={() => jointPhotoRef.current?.click()}>
                          Retake
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="emp-btn-primary" style={{ fontSize: '0.75rem', padding: '6px 12px' }} onClick={() => jointPhotoRef.current?.click()}>
                        👥 Upload Joint Photo (M)
                      </button>
                    )}
                    <input ref={jointPhotoRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleFileUpload(e, setJointPhoto, 'Joint Photo')} />
                  </div>

                  {/* Guarantor Signature (M) */}
                  <div style={{ border: `1px ${signature ? 'solid #10b981' : 'dashed #ef4444'}`, padding: 10, borderRadius: 8, textAlign: 'center' }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 6, color: signature ? '#15803d' : '#b91c1c' }}>
                      Sign (M) *
                    </div>
                    {signature ? (
                      <div>
                        <img src={signature} alt="Signature" style={{ width: 70, height: 70, objectFit: 'contain', borderRadius: 6, marginBottom: 6 }} />
                        <button type="button" className="emp-btn-secondary" style={{ padding: '2px 8px', fontSize: '0.7rem' }} onClick={() => sigInputRef.current?.click()}>
                          Retake
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="emp-btn-primary" style={{ fontSize: '0.75rem', padding: '6px 12px' }} onClick={() => sigInputRef.current?.click()}>
                        ✍️ Upload Sign (M)
                      </button>
                    )}
                    <input ref={sigInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleFileUpload(e, setSignature, 'Signature')} />
                  </div>

                  {/* Aadhaar Front (M) */}
                  <div style={{ border: `1px ${aadhaarPhoto ? 'solid #10b981' : 'dashed #ef4444'}`, padding: 10, borderRadius: 8, textAlign: 'center' }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 6, color: aadhaarPhoto ? '#15803d' : '#b91c1c' }}>
                      Aadhaar Front (M) *
                    </div>
                    {aadhaarPhoto ? (
                      <div>
                        <img src={aadhaarPhoto} alt="Aadhaar Front" style={{ width: 70, height: 70, objectFit: 'cover', borderRadius: 6, marginBottom: 6 }} />
                        <button type="button" className="emp-btn-secondary" style={{ padding: '2px 8px', fontSize: '0.7rem' }} onClick={() => aadhaarFrontRef.current?.click()}>
                          Retake
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="emp-btn-primary" style={{ fontSize: '0.75rem', padding: '6px 12px' }} onClick={() => aadhaarFrontRef.current?.click()}>
                        📄 Aadhaar Front (M)
                      </button>
                    )}
                    <input ref={aadhaarFrontRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleFileUpload(e, setAadhaarPhoto, 'Aadhaar Front')} />
                  </div>

                  {/* Aadhaar Back (M) */}
                  <div style={{ border: `1px ${aadhaarBackPhoto ? 'solid #10b981' : 'dashed #ef4444'}`, padding: 10, borderRadius: 8, textAlign: 'center' }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 6, color: aadhaarBackPhoto ? '#15803d' : '#b91c1c' }}>
                      Aadhaar Back (M) *
                    </div>
                    {aadhaarBackPhoto ? (
                      <div>
                        <img src={aadhaarBackPhoto} alt="Aadhaar Back" style={{ width: 70, height: 70, objectFit: 'cover', borderRadius: 6, marginBottom: 6 }} />
                        <button type="button" className="emp-btn-secondary" style={{ padding: '2px 8px', fontSize: '0.7rem' }} onClick={() => aadhaarBackRef.current?.click()}>
                          Retake
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="emp-btn-primary" style={{ fontSize: '0.75rem', padding: '6px 12px' }} onClick={() => aadhaarBackRef.current?.click()}>
                        📄 Aadhaar Back (M)
                      </button>
                    )}
                    <input ref={aadhaarBackRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleFileUpload(e, setAadhaarBackPhoto, 'Aadhaar Back')} />
                  </div>

                  {/* PAN Card Photo (O) */}
                  <div style={{ border: '1px dashed var(--emp-border)', padding: 10, borderRadius: 8, textAlign: 'center' }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 6, color: '#64748b' }}>PAN (O)</div>
                    {panPhoto ? (
                      <div>
                        <img src={panPhoto} alt="PAN Photo" style={{ width: 70, height: 70, objectFit: 'cover', borderRadius: 6, marginBottom: 6 }} />
                        <button type="button" className="emp-btn-secondary" style={{ padding: '2px 8px', fontSize: '0.7rem' }} onClick={() => panInputRef.current?.click()}>
                          Retake
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="emp-btn-secondary" style={{ fontSize: '0.75rem', padding: '6px 12px' }} onClick={() => panInputRef.current?.click()}>
                        💳 PAN (O)
                      </button>
                    )}
                    <input ref={panInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleFileUpload(e, setPanPhoto, 'PAN Photo')} />
                  </div>
                </div>

                {uploadingDoc && (
                  <div style={{ fontSize: '0.78rem', color: 'var(--emp-primary)', marginTop: 10, textAlign: 'center' }}>
                    Compressing & preparing {uploadingDoc}...
                  </div>
                )}
              </div>

              <button
                type="submit"
                className="emp-btn-primary"
                style={{ width: '100%', padding: '12px 0', fontSize: '1rem', fontWeight: 700 }}
                disabled={submitting}
              >
                {submitting ? 'Submitting Request...' : 'Submit Guarantor Change for Approval'}
              </button>
            </form>
          )}
        </>
      ) : (
        /* List of submitted requests */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {listLoading ? (
            <div style={{ textAlign: 'center', padding: '30px 0', color: 'var(--emp-text-muted)' }}>
              Loading requests...
            </div>
          ) : requests.length === 0 ? (
            <div className="emp-card" style={{ textAlign: 'center', padding: '30px 16px', color: 'var(--emp-text-muted)' }}>
              No guarantor change requests found.
            </div>
          ) : (
            requests.map((r) => (
              <div key={r._id || r.id} className="emp-card" style={{ margin: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--emp-text)' }}>
                      {r.memberName} ({r.memberCode})
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                      Submitted: {new Date(r.createdAt).toLocaleDateString()}
                    </div>
                  </div>
                  <span
                    className={`emp-badge emp-badge-${
                      r.status === 'approved' ? 'success' : r.status === 'rejected' ? 'danger' : 'warning'
                    }`}
                  >
                    {r.status?.toUpperCase()}
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: '0.8rem', background: '#f8fafc', padding: 8, borderRadius: 6 }}>
                  <div>
                    <div style={{ color: 'var(--emp-text-muted)', fontSize: '0.7rem' }}>Old Guarantor</div>
                    <div style={{ fontWeight: 600 }}>{r.oldGuarantor?.name || 'N/A'}</div>
                    <div style={{ fontSize: '0.72rem' }}>{r.oldGuarantor?.relation}</div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--emp-text-muted)', fontSize: '0.7rem' }}>New Guarantor</div>
                    <div style={{ fontWeight: 600, color: 'var(--emp-primary)' }}>{r.newGuarantor?.name}</div>
                    <div style={{ fontSize: '0.72rem' }}>{r.newGuarantor?.relation} • {r.newGuarantor?.mobile}</div>
                  </div>
                </div>

                {r.reason && (
                  <div style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)', marginTop: 8 }}>
                    <strong>Reason:</strong> {r.reason}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
