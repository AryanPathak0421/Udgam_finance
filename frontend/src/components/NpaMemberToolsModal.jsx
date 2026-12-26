import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import Icon from './Icon.jsx';

export default function NpaMemberToolsModal({ loan, appMode = 'employee', onClose }) {
  const [tab, setTab] = useState('photos'); // 'photos' | 'synopsis'
  const [photos, setPhotos] = useState([]);
  const [loadingPhotos, setLoadingPhotos] = useState(true);
  const [synopsis, setSynopsis] = useState(null);
  const [loadingSynopsis, setLoadingSynopsis] = useState(false);

  // Live Camera ONLY (Selfie mode) — no gallery upload
  const [cameraOpen, setCameraOpen] = useState(false);
  const [capturedPhoto, setCapturedPhoto] = useState('');
  const [notes, setNotes] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  const clientApi = appMode === 'supervisor' ? api.supervisorApp : api.employeeApp;

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
  };

  useEffect(() => {
    loadPhotos();
    return () => stopCamera();
  }, [loan?.loanId, loan?.memberCode]);

  useEffect(() => {
    if (tab === 'synopsis' && !synopsis && loan?.memberCode) {
      loadSynopsis();
    }
  }, [tab]);

  async function loadPhotos() {
    if (!loan?.loanId && !loan?.loanPaymentId) return;
    setLoadingPhotos(true);
    setError('');
    try {
      const res = await clientApi.npaPhotos(loan.loanId || loan.loanPaymentId, {
        memberCode: loan.memberCode || '',
      });
      setPhotos(res.items || []);
    } catch (err) {
      setError(err.message || 'Failed to load NPA photos');
    } finally {
      setLoadingPhotos(false);
    }
  }

  async function loadSynopsis() {
    if (!loan?.memberCode) return;
    setLoadingSynopsis(true);
    setError('');
    try {
      const res = await clientApi.memberSynopsis(loan.memberCode);
      setSynopsis(res);
    } catch (err) {
      setError(err.message || 'Failed to load member synopsis');
    } finally {
      setLoadingSynopsis(false);
    }
  }

  async function startLiveSelfieCamera() {
    setError('');
    setSuccess('');
    try {
      if (streamRef.current) streamRef.current.getTracks().forEach((tr) => tr.stop());
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
      });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      }, 60);
    } catch {
      setError('Live camera permission denied or unavailable. Only live camera selfie is allowed.');
    }
  }

  function captureSelfie() {
    if (!videoRef.current) return;
    const canvas = document.createElement('canvas');
    canvas.width = videoRef.current.videoWidth || 640;
    canvas.height = videoRef.current.videoHeight || 480;
    canvas.getContext('2d').drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
    setCapturedPhoto(dataUrl);
    stopCamera();
  }

  async function handleUploadSelfie() {
    if (!capturedPhoto) return;
    setUploading(true);
    setError('');
    setSuccess('');
    try {
      await clientApi.uploadNpaPhoto({
        loanPaymentId: loan.loanPaymentId,
        loanId: loan.loanId || loan.loanNo || String(loan.loanPaymentId || ''),
        memberCode: loan.memberCode,
        memberName: loan.memberName,
        photo: capturedPhoto,
        notes: notes.trim(),
      });
      setSuccess('✓ Live selfie uploaded & saved date-wise!');
      setCapturedPhoto('');
      setNotes('');
      loadPhotos();
    } catch (err) {
      setError(err.message || 'Failed to upload selfie');
    } finally {
      setUploading(false);
    }
  }

  const member = synopsis?.member || {};
  const loans = synopsis?.loans || synopsis?.activeLoans || [];

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 120, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div style={{ background: '#fff', width: '100%', maxWidth: 460, maxHeight: '90vh', overflowY: 'auto', borderRadius: 16, padding: 16, boxShadow: '0 20px 40px rgba(0,0,0,0.25)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
          <div>
            <strong style={{ fontSize: '1.05rem', color: '#0f172a' }}>{loan.memberName}</strong>
            <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
              {loan.memberCode} • Loan #{loan.loanNo || loan.loanId}
            </div>
          </div>
          <button
            type="button"
            onClick={() => { stopCamera(); onClose(); }}
            style={{ background: '#f1f5f9', border: 'none', borderRadius: 8, padding: '6px 10px', cursor: 'pointer', fontWeight: 700 }}
          >
            ✕
          </button>
        </div>

        {/* Tabs */}
        <div style={{ display: 'flex', gap: 6, background: '#f1f5f9', padding: 4, borderRadius: 10, marginBottom: 12 }}>
          <button
            type="button"
            onClick={() => setTab('photos')}
            style={{
              flex: 1, padding: '8px 0', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer',
              background: tab === 'photos' ? '#fff' : 'transparent', color: tab === 'photos' ? '#0f172a' : '#64748b',
            }}
          >
            📷 Live Selfie ({photos.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('synopsis')}
            style={{
              flex: 1, padding: '8px 0', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer',
              background: tab === 'synopsis' ? '#fff' : 'transparent', color: tab === 'synopsis' ? '#0f172a' : '#64748b',
            }}
          >
            📋 Member Synopsis
          </button>
        </div>

        {error && (
          <div style={{ padding: '8px 10px', background: '#fee2e2', color: '#991b1b', borderRadius: 8, fontSize: '0.8rem', marginBottom: 10 }}>
            {error}
          </div>
        )}
        {success && (
          <div style={{ padding: '8px 10px', background: '#dcfce7', color: '#166534', borderRadius: 8, fontSize: '0.8rem', marginBottom: 10 }}>
            {success}
          </div>
        )}

        {tab === 'photos' ? (
          <div>
            <div style={{ padding: 10, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, marginBottom: 12 }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#334155', marginBottom: 6 }}>
                NPA Visit Selfie (Only Live Camera Allowed)
              </div>

              {cameraOpen ? (
                <div>
                  <video ref={videoRef} autoPlay playsInline style={{ width: '100%', borderRadius: 10, background: '#000' }} />
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button type="button" onClick={captureSelfie} style={{ flex: 1, padding: '8px', borderRadius: 8, border: 'none', background: '#059669', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                      📸 Capture Selfie
                    </button>
                    <button type="button" onClick={stopCamera} style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : capturedPhoto ? (
                <div>
                  <img src={capturedPhoto} alt="Captured Selfie" style={{ width: '100%', maxHeight: 220, objectFit: 'cover', borderRadius: 10 }} />
                  <input
                    type="text"
                    placeholder="Visit remark / borrower status…"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    style={{ width: '100%', marginTop: 8, padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.82rem', boxSizing: 'border-box' }}
                  />
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button type="button" disabled={uploading} onClick={handleUploadSelfie} style={{ flex: 1, padding: '9px', borderRadius: 8, border: 'none', background: '#2563eb', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                      {uploading ? 'Uploading…' : '✓ Save Selfie Photo'}
                    </button>
                    <button type="button" onClick={() => setCapturedPhoto('')} style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                      Retake
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={startLiveSelfieCamera}
                  style={{ width: '100%', padding: '10px', borderRadius: 8, border: 'none', background: '#0f766e', color: '#fff', fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                >
                  <Icon name="camera" size={16} />
                  <span>Open Live Camera (Selfie Only)</span>
                </button>
              )}
            </div>

            <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#475569', marginBottom: 8 }}>
              Date-Wise Visit Photos ({photos.length})
            </div>
            {loadingPhotos ? (
              <div style={{ textAlign: 'center', padding: 16, fontSize: '0.82rem', color: '#64748b' }}>Loading photos…</div>
            ) : photos.length === 0 ? (
              <div style={{ textAlign: 'center', padding: 16, fontSize: '0.82rem', color: '#64748b', background: '#f8fafc', borderRadius: 8 }}>
                No NPA selfie photos uploaded yet.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {photos.map((p) => (
                  <div key={p._id || p.id} style={{ display: 'flex', gap: 10, padding: 8, border: '1px solid #e2e8f0', borderRadius: 10, alignItems: 'center' }}>
                    <a href={p.photo} target="_blank" rel="noreferrer">
                      <img src={p.photo} alt="NPA Selfie" style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8 }} />
                    </a>
                    <div style={{ flex: 1, fontSize: '0.76rem' }}>
                      <div style={{ fontWeight: 800, color: '#0f172a' }}>
                        📅 {p.visitDate} {p.createdAt ? `• ${new Date(p.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                      </div>
                      <div style={{ color: '#475569', marginTop: 2 }}>
                        By: <strong>{p.capturedByCode || 'Staff'}</strong> {p.capturedByName ? `(${p.capturedByName})` : ''}
                      </div>
                      {p.notes && <div style={{ color: '#64748b', marginTop: 2 }}>{p.notes}</div>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div>
            {loadingSynopsis ? (
              <div style={{ textAlign: 'center', padding: 20, fontSize: '0.84rem', color: '#64748b' }}>Loading member synopsis…</div>
            ) : !synopsis || !member.code ? (
              <div style={{ textAlign: 'center', padding: 20, fontSize: '0.84rem', color: '#64748b' }}>Synopsis not available for this member.</div>
            ) : (
              <div style={{ fontSize: '0.82rem', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ padding: 10, background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                  <div style={{ fontWeight: 800, marginBottom: 4 }}>Borrower Details</div>
                  <div>Name: <strong>{member.name}</strong> ({member.code})</div>
                  <div>Mobile: <strong>{member.mobile || '—'}</strong> • Branch: <strong>{member.branchName || member.branch || '—'}</strong></div>
                  <div>Address: {member.address || '—'}</div>
                </div>
                {member.guarantor?.name && (
                  <div style={{ padding: 10, background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                    <div style={{ fontWeight: 800, marginBottom: 4 }}>Guarantor</div>
                    <div>{member.guarantor.name} ({member.guarantor.relation || '—'}) • {member.guarantor.mobile || '—'}</div>
                  </div>
                )}
                {member.nominee?.name && (
                  <div style={{ padding: 10, background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                    <div style={{ fontWeight: 800, marginBottom: 4 }}>Nominee</div>
                    <div>{member.nominee.name} ({member.nominee.relation || '—'})</div>
                  </div>
                )}
                {loans.length > 0 && (
                  <div style={{ padding: 10, background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                    <div style={{ fontWeight: 800, marginBottom: 4 }}>Loans ({loans.length})</div>
                    {loans.map((ln, idx) => (
                      <div key={ln.loanId || idx} style={{ padding: '4px 0', borderBottom: idx < loans.length - 1 ? '1px dashed #cbd5e1' : 'none' }}>
                        <strong>#{ln.loanId || ln.formId}</strong> • Amount: ₹{Number(ln.amount || ln.loanAmount || 0).toLocaleString('en-IN')} • Status: {ln.status || 'active'}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
