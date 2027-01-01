import React, { useEffect, useState } from 'react';
import { api } from '../../../api/client.js';
import Icon from '../../../components/Icon.jsx';

export default function MemberKyc() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    loadKyc();
  }, []);

  async function loadKyc() {
    setLoading(true);
    setError('');
    try {
      const res = await api.memberApp.kycReport();
      setData(res);
    } catch (err) {
      setError(err.message || 'Failed to load KYC verification report');
    } finally {
      setLoading(false);
    }
  }

  if (loading) {
    return (
      <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--mem-text-muted)' }}>
        <Icon name="loader" size={26} className="spin" />
        <p style={{ marginTop: 8, fontSize: '0.85rem' }}>Loading KYC verification report…</p>
      </div>
    );
  }

  const rep = data?.kycReport || data || {};
  const overall = rep.overallStatus || 'pending';
  const docs = rep.documents || [];

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <h2 style={{ fontSize: '1.15rem', fontWeight: 800, margin: 0 }}>KYC Status & Report</h2>
        <span
          className={`mem-badge ${overall === 'approved' ? 'completed' : overall === 'rejected' ? 'rejected' : 'pending'}`}
        >
          {overall.toUpperCase()}
        </span>
      </div>

      {error && (
        <div className="mem-alert danger">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}

      {/* Overall KYC Banner */}
      <div
        className="mem-card"
        style={{
          background:
            overall === 'approved'
              ? 'linear-gradient(135deg, #ecfdf5, #d1fae5)'
              : overall === 'rejected'
              ? 'linear-gradient(135deg, #fee2e2, #fecaca)'
              : 'linear-gradient(135deg, #fffbeb, #fef3c7)',
          borderLeft: `5px solid ${overall === 'approved' ? '#10b981' : overall === 'rejected' ? '#ef4444' : '#f59e0b'}`,
          borderColor: overall === 'approved' ? '#a7f3d0' : overall === 'rejected' ? '#fca5a5' : '#fde68a',
          padding: 16,
          marginBottom: 16,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Icon
            name={overall === 'approved' ? 'checkcircle' : 'alert'}
            size={24}
            style={{ color: overall === 'approved' ? '#059669' : overall === 'rejected' ? '#dc2626' : '#d97706' }}
          />
          <div>
            <div style={{ fontWeight: 800, fontSize: '0.96rem', color: overall === 'approved' ? '#065f46' : overall === 'rejected' ? '#991b1b' : '#92400e' }}>
              {overall === 'approved'
                ? 'KYC Fully Verified & Active'
                : overall === 'rejected'
                ? 'KYC Rejected - Action Required'
                : 'KYC Verification Pending'}
            </div>
            <div style={{ fontSize: '0.76rem', color: overall === 'approved' ? '#047857' : overall === 'rejected' ? '#b91c1c' : '#b45309', marginTop: 2 }}>
              {overall === 'approved'
                ? 'All mandatory identity and address documents have been approved by branch.'
                : overall === 'rejected'
                ? 'One or more documents require re-upload due to verification issues.'
                : 'Your documents are currently being verified by the operations team.'}
            </div>
          </div>
        </div>
      </div>

      {/* Read-Only Borrower Synopsis Notice */}
      <div style={{ padding: '10px 12px', background: '#f8fafc', border: '1px solid var(--mem-border)', borderRadius: 10, fontSize: '0.78rem', color: 'var(--mem-text-muted)', marginBottom: 14, fontWeight: 600 }}>
        🔒 This KYC Status &amp; Report is synced directly from your <strong>Borrower Synopsis</strong> and is read-only. Members cannot edit or modify verified KYC records.
      </div>

      {/* Document verification status list */}
      <div className="mem-card">
        <div className="mem-card-title">
          <span>Borrower Synopsis KYC Checklist ({docs.length})</span>
        </div>

        <div>
          {docs.map((d, idx) => {
            const st = d.status?.toLowerCase() || 'pending';
            const badgeClass = st === 'approved' ? 'completed' : st === 'rejected' ? 'rejected' : 'pending';
            return (
              <div
                key={idx}
                style={{
                  padding: '12px 0',
                  borderBottom: idx !== docs.length - 1 ? '1px solid var(--mem-border)' : 'none',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '0.9rem' }}>{d.title || d.name}</div>
                    {d.docNumber && (
                      <div style={{ fontSize: '0.74rem', color: 'var(--mem-text-muted)', fontFamily: 'monospace' }}>
                        ID: {d.docNumber}
                      </div>
                    )}
                    {(d.fileUrl || d.url) && (
                      <a
                        href={d.fileUrl || d.url}
                        target="_blank"
                        rel="noreferrer"
                        style={{ display: 'inline-block', marginTop: 4, fontSize: '0.72rem', color: 'var(--mem-primary)', fontWeight: 700, textDecoration: 'none' }}
                      >
                        View Document &rarr;
                      </a>
                    )}
                  </div>
                  <span className={`mem-badge ${badgeClass}`} style={{ textTransform: 'capitalize' }}>
                    {d.status || 'Pending'}
                  </span>
                </div>

                {d.reason && (
                  <div
                    style={{
                      background: '#fee2e2',
                      borderLeft: '3px solid #ef4444',
                      padding: '6px 10px',
                      borderRadius: 6,
                      fontSize: '0.74rem',
                      color: '#991b1b',
                      marginTop: 6,
                    }}
                  >
                    <strong>Reason for Rejection:</strong> {d.reason}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Aadhaar OKYC OTP Modal */}
      {okycSession.open && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 16,
          }}
        >
          <div
            style={{
              background: '#fff',
              borderRadius: 14,
              padding: '20px 18px',
              maxWidth: 380,
              width: '100%',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)',
            }}
          >
            <h4 style={{ margin: '0 0 6px 0', fontSize: '1rem', fontWeight: 800, color: 'var(--mem-text)' }}>
              Verify Aadhaar OTP (CGPey OKYC)
            </h4>
            <p style={{ fontSize: '0.82rem', color: '#64748b', margin: '0 0 14px 0' }}>
              Enter the 6-digit OTP sent to your Aadhaar-linked mobile <strong>XXXX XXXX {aadhaarInput.slice(-4)}</strong>.
            </p>
            <input
              type="text"
              placeholder="Enter 6-digit OTP"
              value={okycSession.otp}
              onChange={(e) => setOkycSession((prev) => ({ ...prev, otp: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
              maxLength={6}
              style={{
                width: '100%',
                fontSize: '1.25rem',
                textAlign: 'center',
                letterSpacing: '4px',
                padding: '10px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                boxSizing: 'border-box',
                outline: 'none',
              }}
              autoFocus
            />
            <span style={{ display: 'block', fontSize: '0.72rem', color: '#94a3b8', textAlign: 'center', marginTop: 4 }}>
              (Dev bypass OTP: 123456)
            </span>
            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
              <button
                type="button"
                className="mem-btn sm secondary"
                style={{ flex: 1, padding: 10, fontSize: '0.84rem' }}
                onClick={() => setOkycSession({ open: false, sessionId: '', otp: '' })}
                disabled={verifying.okycOtp}
              >
                Cancel
              </button>
              <button
                type="button"
                className="mem-btn sm"
                style={{ flex: 1, padding: 10, fontSize: '0.84rem' }}
                onClick={handleVerifyAadhaarOtp}
                disabled={verifying.okycOtp || okycSession.otp.length < 6}
              >
                {verifying.okycOtp ? 'Verifying…' : 'Submit OTP'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

