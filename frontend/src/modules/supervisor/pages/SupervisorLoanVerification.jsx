import { useEffect, useState } from 'react';
import { api } from '../../../api/client.js';
import Icon from '../../../components/Icon.jsx';

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

function compressImageFile(file, maxW = 900, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const scale = Math.min(1, maxW / Math.max(img.width, img.height, 1));
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function SupPhotoCapture({ id, label, value, onChange, frontCamera = false }) {
  const [busy, setBusy] = useState(false);

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const dataUrl = await compressImageFile(file);
      onChange(dataUrl);
    } catch (err) {
      alert(err.message || 'Could not process photo');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 10, background: '#f8fafc' }}>
      <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#0f172a', marginBottom: 6 }}>
        {label} <span style={{ color: '#dc2626' }}>*</span>
      </div>
      {value ? (
        <div>
          <img
            src={value}
            alt={label}
            style={{ width: '100%', maxHeight: 130, objectFit: 'cover', borderRadius: 8, marginBottom: 6 }}
          />
          <label
            htmlFor={id}
            style={{
              display: 'inline-block',
              padding: '4px 10px',
              borderRadius: 6,
              background: '#e2e8f0',
              fontSize: '0.72rem',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {busy ? 'Processing…' : 'Retake Photo'}
          </label>
        </div>
      ) : (
        <label
          htmlFor={id}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '14px 10px',
            borderRadius: 8,
            border: '1px dashed #94a3b8',
            background: '#fff',
            color: '#0f766e',
            fontSize: '0.78rem',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          <Icon name="camera" size={16} />
          <span>{busy ? 'Processing…' : 'Capture Photo'}</span>
        </label>
      )}
      <input
        id={id}
        type="file"
        accept="image/*"
        capture={frontCamera ? 'user' : 'environment'}
        onChange={handleFile}
        style={{ display: 'none' }}
      />
    </div>
  );
}

export default function SupervisorLoanVerification({ kind = 'personal' }) {
  const isBusiness = kind === 'business';
  const roleLabel = isBusiness ? 'Supervisor' : 'BM';
  const title = isBusiness ? 'Business / MSME Loan Verification (Supervisor)' : 'Personal Loan Verification (BM)';

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [viewId, setViewId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [visitType, setVisitType] = useState(isBusiness ? 'customer_business' : 'customer_home');
  const [businessHomePhotos, setBusinessHomePhotos] = useState(['', '']);
  const [customerPhoto, setCustomerPhoto] = useState('');
  const [selfiePhoto, setSelfiePhoto] = useState('');
  const [guarantorVisitType, setGuarantorVisitType] = useState(isBusiness ? 'guarantor_business' : 'guarantor_home');
  const [guarantorBusinessHomePhotos, setGuarantorBusinessHomePhotos] = useState(['', '']);
  const [guarantorPhoto, setGuarantorPhoto] = useState('');
  const [guarantorSelfiePhoto, setGuarantorSelfiePhoto] = useState('');
  const [valueAmount, setValueAmount] = useState('');
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelPhoto, setCancelPhoto] = useState('');
  const [cancelling, setCancelling] = useState(false);

  const loadList = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.supervisorApp.loanVerifications({
        kind: isBusiness ? 'business' : 'personal',
        status: statusFilter || undefined,
        search: search.trim() || undefined,
      });
      setItems(res?.items || []);
    } catch (err) {
      setError(err.message || 'Failed to load loan requisitions');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadList();
  }, [kind, statusFilter]);

  const openView = async (id) => {
    setViewId(id);
    setDetail(null);
    setDetailLoading(true);
    setMsg('');
    setCancelOpen(false);
    setCancelReason('');
    setCancelPhoto('');
    try {
      const res = await api.supervisorApp.loanVerificationDetail(id);
      const r = res?.requisition;
      setDetail(r);
      const sv = r?.supervisorVerification;
      setVisitType(sv?.visitType || (isBusiness ? 'customer_business' : 'customer_home'));
      setBusinessHomePhotos([sv?.businessHomePhotos?.[0] || '', sv?.businessHomePhotos?.[1] || '']);
      setCustomerPhoto(sv?.customerPhoto || '');
      setSelfiePhoto(sv?.selfiePhoto || '');
      setGuarantorVisitType(sv?.guarantorVisitType || (isBusiness ? 'guarantor_business' : 'guarantor_home'));
      setGuarantorBusinessHomePhotos([sv?.guarantorBusinessHomePhotos?.[0] || '', sv?.guarantorBusinessHomePhotos?.[1] || '']);
      setGuarantorPhoto(sv?.guarantorPhoto || '');
      setGuarantorSelfiePhoto(sv?.guarantorSelfiePhoto || '');
      setValueAmount(sv?.valueAmount != null ? String(sv.valueAmount) : String(r?.requisitionAmount || ''));
      setRemarks(sv?.remarks || '');
    } catch (err) {
      setMsg(err.message || 'Failed to load details');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setMsg('');
    if (!businessHomePhotos[0] || !businessHomePhotos[1]) {
      setMsg('Please upload 2 Shop / Home photos.');
      return;
    }
    if (!customerPhoto) {
      setMsg('Please upload Customer + Business / Home photo.');
      return;
    }
    if (!selfiePhoto) {
      setMsg(`Please upload ${roleLabel} selfie photo.`);
      return;
    }
    if (!guarantorBusinessHomePhotos[0] || !guarantorBusinessHomePhotos[1]) {
      setMsg('Please upload 2 Guarantor Shop / Home photos.');
      return;
    }
    if (!guarantorPhoto) {
      setMsg('Please upload Guarantor + Shop / Home photo.');
      return;
    }
    if (!guarantorSelfiePhoto) {
      setMsg(`Please upload ${roleLabel} selfie with Guarantor.`);
      return;
    }
    const val = Number(valueAmount);
    if (!Number.isFinite(val) || val <= 0) {
      setMsg('Please enter a valid Value Amount (₹).');
      return;
    }

    setSaving(true);
    try {
      const res = await api.supervisorApp.submitLoanVerification(viewId, {
        visitType,
        businessHomePhotos,
        customerPhoto,
        selfiePhoto,
        guarantorVisitType,
        guarantorBusinessHomePhotos,
        guarantorPhoto,
        guarantorSelfiePhoto,
        valueAmount: val,
        remarks,
      });
      setMsg(res?.message || 'Verification saved!');
      await loadList();
      await openView(viewId);
    } catch (err) {
      setMsg(err.message || 'Failed to submit verification');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="sup-page-container">
      <div className="sup-card" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <h2 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 800, color: 'var(--sup-text)' }}>
            {title}
          </h2>
          <button
            type="button"
            onClick={loadList}
            style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer' }}
          >
            Refresh
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            type="search"
            placeholder="Search Form ID, borrower, mobile..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && loadList()}
            style={{ flex: '1 1 180px', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.82rem' }}
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.82rem' }}
          >
            <option value="">All Status</option>
            <option value="pending">Pending Approval</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </select>
          <button
            type="button"
            onClick={loadList}
            style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: '#0f766e', color: '#fff', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer' }}
          >
            Search
          </button>
        </div>
      </div>

      {error && (
        <div className="sup-card" style={{ color: '#dc2626', fontWeight: 700, marginBottom: 12 }}>
          {error}
        </div>
      )}

      {loading ? (
        <div className="sup-card" style={{ textAlign: 'center', padding: 24, color: '#64748b' }}>
          Loading requisitions...
        </div>
      ) : items.length === 0 ? (
        <div className="sup-card" style={{ textAlign: 'center', padding: 24, color: '#64748b' }}>
          No {isBusiness ? 'Business / MSME' : 'Personal'} loan requisitions found.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {items.map((item) => {
            const isVerified = item.supervisorVerification?.status === 'verified';
            return (
              <div key={item.id} className="sup-card" style={{ padding: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '0.94rem', color: '#0f172a' }}>
                      {item.borrowerName || 'Member'} <span style={{ fontSize: '0.75rem', color: '#64748b' }}>({item.borrowerCode})</span>
                    </div>
                    <div style={{ fontSize: '0.76rem', color: '#475569', marginTop: 2 }}>
                      Form: <strong>{item.formId}</strong> • {item.branchName || item.branchCode} • Date: {item.loanDate}
                    </div>
                    {isBusiness && item.businessName && (
                      <div style={{ fontSize: '0.75rem', color: '#0f766e', fontWeight: 700, marginTop: 2 }}>
                        {item.businessName} ({String(item.loanType || '').toUpperCase()})
                      </div>
                    )}
                    <div style={{ fontSize: '0.76rem', color: '#334155', marginTop: 4 }}>
                      Req Amount: <strong>{inr(item.requisitionAmount)}</strong>
                      {isVerified && (
                        <> • Value Amount: <strong style={{ color: '#059669' }}>{inr(item.supervisorVerification.valueAmount)}</strong></>
                      )}
                      {item.civilScore != null && (
                        <> • CIBIL: <strong>{item.civilScore}</strong></>
                      )}
                    </div>
                  </div>

                  <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                    <span
                      style={{
                        padding: '3px 8px',
                        borderRadius: 12,
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        background: isVerified ? '#dcfce7' : '#fef3c7',
                        color: isVerified ? '#166534' : '#92400e',
                      }}
                    >
                      {isVerified ? '✓ Verified' : 'Pending Verify'}
                    </span>
                    <button
                      type="button"
                      onClick={() => openView(item.id)}
                      style={{
                        padding: '6px 14px',
                        borderRadius: 8,
                        border: 'none',
                        background: '#0f766e',
                        color: '#fff',
                        fontWeight: 700,
                        fontSize: '0.78rem',
                        cursor: 'pointer',
                      }}
                    >
                      View
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* VIEW & VERIFICATION MODAL */}
      {viewId && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            zIndex: 200,
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
          }}
          onClick={() => setViewId(null)}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 540,
              maxHeight: '92vh',
              overflowY: 'auto',
              background: '#fff',
              borderTopLeftRadius: 18,
              borderTopRightRadius: 18,
              padding: 16,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>
                {detail ? `Review ${detail.formId}` : 'Loading Requisition...'}
              </h3>
              <button
                type="button"
                onClick={() => setViewId(null)}
                style={{ border: 'none', background: '#f1f5f9', borderRadius: 8, padding: '6px 10px', fontWeight: 700, cursor: 'pointer' }}
              >
                Close
              </button>
            </div>

            {detailLoading ? (
              <div style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>Loading details...</div>
            ) : !detail ? (
              <div style={{ padding: 24, textAlign: 'center' }}>
                <div style={{ color: '#dc2626', fontWeight: 700, marginBottom: 10 }}>{msg || 'Unable to load requisition details.'}</div>
                <button
                  type="button"
                  onClick={() => openView(viewId)}
                  style={{ padding: '7px 14px', borderRadius: 8, border: 'none', background: '#0f766e', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
                >
                  Retry
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {/* Borrower & Requisition Summary */}
                <div style={{ background: '#f8fafc', borderRadius: 10, padding: 12, fontSize: '0.82rem' }}>
                  <div><strong>Borrower:</strong> {detail.borrower?.name} ({detail.borrower?.code})</div>
                  <div><strong>Mobile:</strong> {detail.borrower?.mobile || '—'} • <strong>Staff:</strong> {detail.employeeCode || '—'}</div>
                  <div><strong>Scheme:</strong> {detail.schemeName} ({detail.mode}, {detail.term} inst.)</div>
                  <div style={{ marginTop: 4, fontSize: '0.9rem', color: '#0f766e' }}>
                    <strong>Requisition Amount: {inr(detail.requisitionAmount)}</strong>
                  </div>
                </div>

                {/* Full Member Details & KYC Photos (Point 6) */}
                {detail.memberDetail && (
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, fontSize: '0.78rem' }}>
                    <div style={{ fontWeight: 800, color: '#0f172a', marginBottom: 6 }}>Member Details &amp; KYC</div>
                    <div><strong>Husband/Father:</strong> {detail.memberDetail.husbandName || '—'} • <strong>DOB / Age:</strong> {detail.memberDetail.dob || '—'} ({detail.memberDetail.age || '—'} yrs) • <strong>Gender:</strong> {detail.memberDetail.gender || '—'}</div>
                    <div><strong>PAN:</strong> {detail.memberDetail.pan || '—'} • <strong>Aadhaar:</strong> {detail.memberDetail.aadhaar || '—'} • <strong>Voter ID:</strong> {detail.memberDetail.voterId || '—'}</div>
                    <div><strong>Address:</strong> {[detail.memberDetail.address, detail.memberDetail.district, detail.memberDetail.state, detail.memberDetail.pincode].filter(Boolean).join(', ') || '—'}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginTop: 8 }}>
                      {[
                        ['Member Photo', detail.memberDetail.memberPhoto],
                        ['Signature', detail.memberDetail.signaturePhoto],
                        ['Aadhaar Front', detail.memberDetail.aadhaarPhoto],
                        ['Aadhaar Back', detail.memberDetail.aadhaarBackPhoto],
                        ['PAN Photo', detail.memberDetail.panPhoto],
                        ['Voter Photo', detail.memberDetail.voterPhoto],
                        ['Passbook Photo', detail.memberDetail.passbookPhoto],
                      ].filter(([, src]) => src).map(([lbl, src]) => (
                        <div key={lbl}>
                          <div style={{ fontSize: '0.68rem', fontWeight: 700, color: '#475569' }}>{lbl}</div>
                          <img src={src} alt={lbl} style={{ width: '100%', height: 68, objectFit: 'cover', borderRadius: 6 }} />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Full Guarantor Details & Photos (Point 6) */}
                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, fontSize: '0.78rem' }}>
                  <div style={{ fontWeight: 800, color: '#0f172a', marginBottom: 6 }}>Guarantor Details &amp; Photos</div>
                  {(detail.guarantorDetail?.name || detail.guarantor?.name || detail.guarantorDetail?.mobile || detail.guarantor?.mobile) ? (
                    <>
                      <div><strong>Name:</strong> {detail.guarantorDetail?.name || detail.guarantor?.name || '—'} • <strong>Relation:</strong> {detail.guarantorDetail?.relation || detail.guarantor?.relation || '—'}</div>
                      <div><strong>Mobile:</strong> {detail.guarantorDetail?.mobile || detail.guarantor?.mobile || '—'} • <strong>Aadhaar:</strong> {detail.guarantorDetail?.aadhaar || detail.guarantor?.aadhaar || '—'}</div>
                      {(detail.guarantorDetail?.pan || detail.guarantorDetail?.voterId) && (
                        <div><strong>PAN:</strong> {detail.guarantorDetail.pan || '—'} • <strong>Voter ID:</strong> {detail.guarantorDetail.voterId || '—'}</div>
                      )}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginTop: 8 }}>
                        {[
                          ['Guarantor Photo', detail.guarantorDetail?.photo],
                          ['Joint Photo', detail.guarantorDetail?.jointPhoto],
                          ['Signature', detail.guarantorDetail?.signature],
                          ['Aadhaar Front', detail.guarantorDetail?.aadhaarPhoto],
                          ['Aadhaar Back', detail.guarantorDetail?.aadhaarBackPhoto],
                          ['PAN Photo', detail.guarantorDetail?.panPhoto],
                          ['Voter Photo', detail.guarantorDetail?.voterPhoto],
                        ].filter(([, src]) => src).map(([lbl, src]) => (
                          <div key={lbl}>
                            <div style={{ fontSize: '0.68rem', fontWeight: 700, color: '#475569' }}>{lbl}</div>
                            <img src={src} alt={lbl} style={{ width: '100%', height: 68, objectFit: 'cover', borderRadius: 6 }} />
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div style={{ color: '#64748b' }}>No guarantor details recorded on this member/requisition.</div>
                  )}
                </div>

                {/* Civil Score & Report */}
                <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 10, padding: 12, fontSize: '0.8rem' }}>
                  <div style={{ fontWeight: 800, color: '#1e40af', marginBottom: 4 }}>Civil Score &amp; Report</div>
                  {detail.civilCheck?.score ? (
                    <div>
                      <strong>Latest Score:</strong> {detail.civilCheck.score} ({detail.civilCheck.bureau || 'Bureau'})
                    </div>
                  ) : (
                    <div style={{ color: '#64748b' }}>No civil score snapshot on requisition.</div>
                  )}
                  {(detail.civilHistory || []).length > 0 && (
                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {detail.civilHistory.map((c) => (
                        <div key={c.id} style={{ background: '#fff', padding: '6px 8px', borderRadius: 6, border: '1px solid #dbeafe' }}>
                          <strong>Score: {c.score}</strong> • {c.bureau} • Date: {c.reportDate || '—'}
                          {c.reportNumber && <span> • Ref: {c.reportNumber}</span>}
                          {c.remark && <div style={{ color: '#475569', fontSize: '0.74rem' }}>{c.remark}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Existing Uploaded Photos / Docs */}
                {detail.visitVerification?.photos?.length > 0 && (
                  <div>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 4 }}>Staff Visit Photos</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                      {detail.visitVerification.photos.map((p, idx) => (
                        <img key={idx} src={p} alt={`Visit ${idx + 1}`} style={{ width: '100%', height: 76, objectFit: 'cover', borderRadius: 6 }} />
                      ))}
                    </div>
                  </div>
                )}

                {detail.business && (
                  <div>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 4 }}>Business / MSME Photos &amp; Docs</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                      {(detail.business.shopPhotos || []).map((p, idx) => (
                        <img key={`sp-${idx}`} src={p} alt={`Shop ${idx + 1}`} style={{ width: '100%', height: 76, objectFit: 'cover', borderRadius: 6 }} />
                      ))}
                      {detail.business.shopOwnerPhoto && (
                        <img src={detail.business.shopOwnerPhoto} alt="Shop + Owner" style={{ width: '100%', height: 76, objectFit: 'cover', borderRadius: 6 }} />
                      )}
                      {detail.business.voterCardPhoto && (
                        <img src={detail.business.voterCardPhoto} alt="Voter Card" style={{ width: '100%', height: 76, objectFit: 'cover', borderRadius: 6 }} />
                      )}
                      {(detail.business.guarantorBusinessHomePhotos || []).map((p, idx) => (
                        <img key={`gb-${idx}`} src={p} alt={`Guarantor Biz ${idx + 1}`} style={{ width: '100%', height: 76, objectFit: 'cover', borderRadius: 6 }} />
                      ))}
                      {detail.business.guarantorStandingPhoto && (
                        <img src={detail.business.guarantorStandingPhoto} alt="Guarantor Standing" style={{ width: '100%', height: 76, objectFit: 'cover', borderRadius: 6 }} />
                      )}
                      {detail.business.guarantorStaffSelfie && (
                        <img src={detail.business.guarantorStaffSelfie} alt="Staff Selfie" style={{ width: '100%', height: 76, objectFit: 'cover', borderRadius: 6 }} />
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                      {[
                        ['Bank Statement', 'bankStatement'],
                        ['ITR', 'itr'],
                        ['3-Year Agreement', 'agreement'],
                        ['Udyam Cert', 'udyamCertificate'],
                      ].filter(([, k]) => detail.business[k]).map(([lbl, k]) => (
                        <a
                          key={k}
                          href={detail.business[k]}
                          download={`${detail.formId}-${k}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ padding: '4px 10px', borderRadius: 6, background: '#e2e8f0', color: '#0f172a', fontSize: '0.72rem', fontWeight: 700, textDecoration: 'none' }}
                        >
                          Open {lbl}
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {/* Supervisor Verification & Value Amount Form */}
                <form onSubmit={handleSubmit} style={{ borderTop: '2px solid #e2e8f0', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: '0.9rem', fontWeight: 800, color: '#0f766e' }}>
                    {roleLabel} Verification &amp; Value Amount
                  </div>

                  <div>
                    <label style={{ fontSize: '0.76rem', fontWeight: 700, display: 'block', marginBottom: 4 }}>
                      Visit Type
                    </label>
                    <select
                      value={visitType}
                      onChange={(e) => setVisitType(e.target.value)}
                      style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.84rem' }}
                    >
                      <option value="customer_business">Shop / Business Visit</option>
                      <option value="customer_home">Customer Home Visit</option>
                    </select>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <SupPhotoCapture
                      id="supPhoto1"
                      label="Shop / Home Photo 1"
                      value={businessHomePhotos[0]}
                      onChange={(v) => setBusinessHomePhotos((prev) => [v, prev[1]])}
                    />
                    <SupPhotoCapture
                      id="supPhoto2"
                      label="Shop / Home Photo 2"
                      value={businessHomePhotos[1]}
                      onChange={(v) => setBusinessHomePhotos((prev) => [prev[0], v])}
                    />
                    <SupPhotoCapture
                      id="supCustomerPhoto"
                      label="Customer + Shop / Home Photo"
                      value={customerPhoto}
                      onChange={setCustomerPhoto}
                    />
                    <SupPhotoCapture
                      id="supSelfiePhoto"
                      label={`${roleLabel} Selfie`}
                      frontCamera
                      value={selfiePhoto}
                      onChange={setSelfiePhoto}
                    />
                  </div>

                  <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 10, marginTop: 4 }}>
                    <label style={{ fontSize: '0.76rem', fontWeight: 700, display: 'block', marginBottom: 4 }}>
                      Guarantor Visit Type
                    </label>
                    <select
                      value={guarantorVisitType}
                      onChange={(e) => setGuarantorVisitType(e.target.value)}
                      style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.84rem', marginBottom: 8 }}
                    >
                      <option value="guarantor_business">Guarantor Business / Shop Visit</option>
                      <option value="guarantor_home">Guarantor Home Visit</option>
                    </select>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <SupPhotoCapture
                        id="gSupPhoto1"
                        label="Guarantor Shop / Home 1"
                        value={guarantorBusinessHomePhotos[0]}
                        onChange={(v) => setGuarantorBusinessHomePhotos((prev) => [v, prev[1]])}
                      />
                      <SupPhotoCapture
                        id="gSupPhoto2"
                        label="Guarantor Shop / Home 2"
                        value={guarantorBusinessHomePhotos[1]}
                        onChange={(v) => setGuarantorBusinessHomePhotos((prev) => [prev[0], v])}
                      />
                      <SupPhotoCapture
                        id="gSupPhoto"
                        label="Guarantor + Shop / Home"
                        value={guarantorPhoto}
                        onChange={setGuarantorPhoto}
                      />
                      <SupPhotoCapture
                        id="gSupSelfie"
                        label={`${roleLabel} Selfie (Guarantor)`}
                        frontCamera
                        value={guarantorSelfiePhoto}
                        onChange={setGuarantorSelfiePhoto}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: 700, display: 'block', marginBottom: 4 }}>
                      Decided Value Amount (₹) <span style={{ color: '#dc2626' }}>*</span>
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={valueAmount}
                      onChange={(e) => setValueAmount(e.target.value)}
                      placeholder={`Requisition: ${detail.requisitionAmount}`}
                      style={{ width: '100%', padding: '9px 10px', borderRadius: 8, border: '1px solid #0f766e', fontSize: '0.95rem', fontWeight: 700 }}
                    />
                  </div>

                  <div>
                    <label style={{ fontSize: '0.76rem', fontWeight: 700, display: 'block', marginBottom: 4 }}>
                      {roleLabel} Remarks
                    </label>
                    <textarea
                      rows={2}
                      value={remarks}
                      onChange={(e) => setRemarks(e.target.value)}
                      placeholder="Verification notes..."
                      style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.82rem' }}
                    />
                  </div>

                  {msg && (
                    <div style={{ padding: 8, borderRadius: 8, fontSize: '0.8rem', fontWeight: 700, background: msg.includes('saved') || msg.includes('Verification') ? '#dcfce7' : '#fee2e2', color: msg.includes('saved') || msg.includes('Verification') ? '#166534' : '#b91c1c' }}>
                      {msg}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={saving || cancelling}
                    style={{
                      width: '100%',
                      padding: '11px',
                      borderRadius: 10,
                      border: 'none',
                      background: '#0f766e',
                      color: '#fff',
                      fontWeight: 800,
                      fontSize: '0.92rem',
                      cursor: 'pointer',
                    }}
                  >
                    {saving ? 'Saving Verification...' : 'Submit Verification & Value Amount'}
                  </button>

                  {detail.status === 'cancelled' && (
                    <div style={{ border: '1px solid #fecaca', background: '#fef2f2', borderRadius: 10, padding: 10, fontSize: '0.8rem' }}>
                      <div style={{ fontWeight: 800, color: '#991b1b' }}>Cancelled</div>
                      <div style={{ color: '#7f1d1d', marginTop: 2 }}>Reason: {detail.rejectReason || '—'}</div>
                      {detail.cancelPhoto && (
                        <img src={detail.cancelPhoto} alt="Cancellation proof" style={{ width: '100%', maxHeight: 160, objectFit: 'cover', borderRadius: 8, marginTop: 6 }} />
                      )}
                    </div>
                  )}

                  {detail.status !== 'cancelled' && (
                    <div style={{ marginTop: 4 }}>
                      {!cancelOpen ? (
                        <button
                          type="button"
                          onClick={() => setCancelOpen(true)}
                          style={{
                            width: '100%',
                            padding: '10px',
                            borderRadius: 10,
                            border: '1px solid #dc2626',
                            background: '#fff',
                            color: '#dc2626',
                            fontWeight: 800,
                            fontSize: '0.88rem',
                            cursor: 'pointer',
                          }}
                        >
                          Cancel Requisition
                        </button>
                      ) : (
                        <div style={{ border: '1px solid #fecaca', background: '#fef2f2', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#991b1b' }}>Cancel Reason *</div>
                          <input
                            type="text"
                            value={cancelReason}
                            onChange={(e) => setCancelReason(e.target.value)}
                            placeholder="Enter reason to cancel requisition..."
                            style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #fca5a5', fontSize: '0.82rem' }}
                          />
                          <SupPhotoCapture
                            id="cancelPhoto"
                            label="Cancellation Proof Photo"
                            value={cancelPhoto}
                            onChange={setCancelPhoto}
                          />
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button
                              type="button"
                              disabled={cancelling || !cancelReason.trim() || !cancelPhoto}
                              onClick={async () => {
                                setCancelling(true);
                                setMsg('');
                                try {
                                  const res = await api.supervisorApp.cancelLoanVerification(viewId, { reason: cancelReason.trim(), cancelPhoto });
                                  setMsg(res?.message || 'Requisition cancelled.');
                                  setCancelOpen(false);
                                  await loadList();
                                  await openView(viewId);
                                } catch (err) {
                                  setMsg(err.message || 'Failed to cancel requisition');
                                } finally {
                                  setCancelling(false);
                                }
                              }}
                              style={{ flex: 1, padding: '9px', borderRadius: 8, border: 'none', background: '#dc2626', color: '#fff', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer', opacity: (!cancelReason.trim() || !cancelPhoto) ? 0.6 : 1 }}
                            >
                              {cancelling ? 'Cancelling...' : 'Confirm Cancel'}
                            </button>
                            <button
                              type="button"
                              onClick={() => { setCancelOpen(false); setCancelReason(''); setCancelPhoto(''); }}
                              style={{ padding: '9px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer' }}
                            >
                              Back
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </form>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
