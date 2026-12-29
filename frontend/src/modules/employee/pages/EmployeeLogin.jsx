import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { api } from '../../../api/client.js';
import { useEmpApp } from '../EmployeeAppContext.jsx';
import Icon from '../../../components/Icon.jsx';

export default function EmployeeLogin() {
  const { login, t } = useEmpApp();
  const navigate = useNavigate();
  const [tab, setTab] = useState('phone'); // 'phone', 'email', 'code'
  const [identifier, setIdentifier] = useState('');
  const [mpin, setMpin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Forgot MPIN states
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotId, setForgotId] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [otp, setOtp] = useState('');
  const [newMpin, setNewMpin] = useState('');
  const [step, setStep] = useState(1);
  const [forgotBusy, setForgotBusy] = useState(false);
  const [forgotMsg, setForgotMsg] = useState('');

  async function handleLogin(e) {
    e.preventDefault();
    if (!identifier.trim() || !mpin.trim()) {
      setError('Please fill in both fields');
      return;
    }
    if (tab === 'phone' && identifier.trim().length !== 10) {
      setError('Mobile number must be exactly 10 digits');
      return;
    }
    if (mpin.trim().length !== 4) {
      setError('Secret mPIN must be exactly 4 digits');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await api.employeeApp.login({ identifier: identifier.trim(), mpin: mpin.trim() });
      login(r.user);
      navigate('/employee');
    } catch (err) {
      setError(err.message || 'Login failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleSendForgotOtp(e) {
    e.preventDefault();
    if (!forgotId.trim()) return;
    setForgotBusy(true);
    setForgotMsg('');
    try {
      const r = await api.employeeApp.forgotMpinSendOtp(forgotId.trim());
      setChallengeId(r.challengeId);
      setStep(2);
      setForgotMsg(`OTP sent to ${r.maskedMobile}`);
    } catch (err) {
      setForgotMsg(err.message);
    } finally {
      setForgotBusy(false);
    }
  }

  async function handleResetMpin(e) {
    e.preventDefault();
    setForgotBusy(true);
    try {
      await api.employeeApp.forgotMpinVerify({ challengeId, otp, newMpin });
      alert('mPIN reset successfully! Please login with your new mPIN.');
      setForgotOpen(false);
      setStep(1);
    } catch (err) {
      setForgotMsg(err.message);
    } finally {
      setForgotBusy(false);
    }
  }

  return (
    <div style={{ minHeight: '100vh', paddingBottom: 32 }}>
      {/* Hero Banner */}
      <div
        style={{
          background: 'linear-gradient(145deg, #073b37 0%, #107870 62%, #0c5e57 100%)',
          color: '#ffffff',
          padding: '28px 20px 64px',
          borderBottomLeftRadius: 28,
          borderBottomRightRadius: 28,
          textAlign: 'center',
          position: 'relative',
          overflow: 'hidden',
          boxShadow: '0 10px 28px -8px rgba(7, 59, 55, 0.45)',
        }}
      >
        <div style={{ position: 'absolute', right: -28, top: -28, width: 120, height: 120, borderRadius: '50%', background: 'rgba(254, 186, 16, 0.12)', pointerEvents: 'none' }} />
        <div style={{ position: 'absolute', left: -34, bottom: -18, width: 110, height: 110, borderRadius: '50%', background: 'rgba(255, 255, 255, 0.06)', pointerEvents: 'none' }} />

        <div style={{ position: 'relative', zIndex: 1 }}>
          <div style={{ width: 66, height: 66, margin: '0 auto 12px', borderRadius: 18, background: '#ffffff', boxShadow: '0 8px 20px rgba(0,0,0,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '2px solid rgba(254, 186, 16, 0.55)' }}>
            <img
              src="/logo.png"
              alt="Udgam Microfinance"
              style={{ height: 44, borderRadius: 8 }}
            />
          </div>
          <h2 style={{ margin: 0, fontSize: '1.45rem', color: '#ffffff', fontWeight: 800, letterSpacing: '-0.01em' }}>Udgam Finance</h2>
          <p style={{ margin: '4px 0 10px', color: 'rgba(255,255,255,0.82)', fontSize: '0.86rem', fontWeight: 500 }}>Field Officer &amp; Employee App</p>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 12px',
              borderRadius: 999,
              background: 'rgba(255, 255, 255, 0.12)',
              border: '1px solid rgba(255, 255, 255, 0.2)',
              fontSize: '0.72rem',
              fontWeight: 700,
              letterSpacing: '0.03em',
              color: '#fef08a',
            }}
          >
            <Icon name="shield" size={12} />
            <span>SECURE STAFF PORTAL</span>
          </span>
        </div>
      </div>

      <div style={{ padding: '0 16px', maxWidth: 420, margin: '-38px auto 0', position: 'relative', zIndex: 2 }}>
        <div className="emp-card" style={{ borderTop: '4px solid var(--emp-accent, #feba10)', borderRadius: 22, padding: '20px 18px', boxShadow: 'var(--emp-shadow-lg)' }}>
        {/* Tab selection */}
        <div className="emp-pill-tabs">
          <button
            type="button"
            className={`emp-pill-tab${tab === 'phone' ? ' active' : ''}`}
            onClick={() => { setTab('phone'); setIdentifier(''); setError(''); }}
          >
            <Icon name="phone" size={14} />
            <span>Mobile</span>
          </button>
          <button
            type="button"
            className={`emp-pill-tab${tab === 'code' ? ' active' : ''}`}
            onClick={() => { setTab('code'); setIdentifier(''); setError(''); }}
          >
            <Icon name="hash" size={14} />
            <span>Staff ID</span>
          </button>
          <button
            type="button"
            className={`emp-pill-tab${tab === 'email' ? ' active' : ''}`}
            onClick={() => { setTab('email'); setIdentifier(''); setError(''); }}
          >
            <Icon name="mail" size={14} />
            <span>Email</span>
          </button>
        </div>

        {error && (
          <div style={{
            padding: '12px 14px',
            background: 'var(--emp-danger-light)',
            color: 'var(--emp-danger)',
            borderRadius: 8,
            fontSize: '0.85rem',
            marginBottom: 12
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
              <Icon name="alertcircle" size={16} />
              <span>{error}</span>
            </div>
            {error.toLowerCase().includes('supervisor') && (
              <div style={{ marginTop: 10 }}>
                <Link
                  to="/supervisor/login"
                  style={{
                    display: 'inline-block',
                    padding: '8px 14px',
                    background: '#059669',
                    color: '#fff',
                    borderRadius: 6,
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    textDecoration: 'none'
                  }}
                >
                  Go to Supervisor App ➔
                </Link>
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleLogin}>
          <div className="emp-input-group">
            <label className="emp-label" htmlFor="emp-login-id">
              {tab === 'phone' ? '10-digit Mobile Number' : tab === 'code' ? 'Employee Code (e.g. EMP001)' : 'Registered Email Address'}
            </label>
            <div style={{ position: 'relative' }}>
              <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--emp-text-muted)', display: 'inline-flex', pointerEvents: 'none' }}>
                <Icon name={tab === 'phone' ? 'phone' : tab === 'code' ? 'hash' : 'mail'} size={16} />
              </span>
              <input
                id="emp-login-id"
                name="identifier"
                autoComplete={tab === 'phone' ? 'tel' : tab === 'email' ? 'email' : 'username'}
                type={tab === 'phone' ? 'tel' : tab === 'email' ? 'email' : 'text'}
                inputMode={tab === 'phone' ? 'numeric' : undefined}
                maxLength={tab === 'phone' ? 10 : undefined}
                className="emp-input"
                style={{ paddingLeft: 38, borderRadius: 12 }}
                required
                autoFocus
                placeholder={tab === 'phone' ? '9876543210' : tab === 'code' ? 'EMP001' : 'staff@udgam.com'}
                value={identifier}
                onChange={(e) => {
                  if (tab === 'phone') {
                    setIdentifier(e.target.value.replace(/\D/g, '').slice(0, 10));
                  } else {
                    setIdentifier(e.target.value);
                  }
                }}
              />
            </div>
          </div>

          <div className="emp-input-group">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <label className="emp-label" htmlFor="emp-login-mpin" style={{ marginBottom: 0 }}>Secret mPIN (4 Digits)</label>
              <button
                type="button"
                onClick={() => { setForgotOpen(true); setForgotId(identifier); }}
                style={{ background: 'none', border: 'none', color: 'var(--emp-primary)', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', padding: 0 }}
              >
                Forgot mPIN?
              </button>
            </div>
            <div style={{ position: 'relative' }}>
              <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--emp-text-muted)', display: 'inline-flex', pointerEvents: 'none' }}>
                <Icon name="lock" size={16} />
              </span>
              <input
                id="emp-login-mpin"
                name="mpin"
                autoComplete="current-password"
                type="password"
                inputMode="numeric"
                maxLength={4}
                pattern="[0-9]{4}"
                className="emp-input"
                style={{ paddingLeft: 38, borderRadius: 12, letterSpacing: '0.35em', fontWeight: 700 }}
                required
                placeholder="••••"
                value={mpin}
                onChange={(e) => setMpin(e.target.value.replace(/\D/g, '').slice(0, 4))}
              />
            </div>
          </div>

          <button type="submit" className="emp-btn" disabled={busy} style={{ marginTop: 10, padding: '12px 16px', borderRadius: 12, fontSize: '0.96rem' }}>
            <Icon name="shield" size={17} />
            <span>{busy ? 'Logging in…' : 'Secure Login'}</span>
          </button>
        </form>

        <div style={{ marginTop: 18, textAlign: 'center', borderTop: '1px solid var(--emp-border)', paddingTop: 14 }}>
          <span style={{ fontSize: '0.84rem', color: 'var(--emp-text-muted)' }}>First time using the app? </span>
          <Link to="/employee/register-mpin" style={{ fontSize: '0.84rem', color: 'var(--emp-primary)', fontWeight: 700, textDecoration: 'none' }}>
            Create mPIN
          </Link>
        </div>

        <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <Link
            to="/supervisor/login"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              fontSize: '0.76rem',
              color: 'var(--emp-primary)',
              fontWeight: 700,
              textDecoration: 'none',
              padding: '8px 10px',
              borderRadius: 10,
              background: 'var(--emp-primary-light)',
              border: '1px solid var(--emp-border)',
            }}
          >
            <Icon name="shield" size={13} />
            <span>Supervisor App</span>
          </Link>
          <Link
            to="/login"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              fontSize: '0.76rem',
              color: 'var(--emp-text-muted)',
              fontWeight: 600,
              textDecoration: 'none',
              padding: '8px 10px',
              borderRadius: 10,
              background: 'var(--emp-surface-subtle)',
              border: '1px solid var(--emp-border)',
            }}
          >
            <Icon name="desktop" size={13} />
            <span>Admin Portal</span>
          </Link>
        </div>
        </div>
      </div>

      {/* Forgot mPIN Modal */}
      {forgotOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(8, 18, 18, 0.56)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'var(--emp-card-bg)', width: '100%', maxWidth: 380, borderRadius: 20, padding: 20, boxShadow: 'var(--emp-shadow-lg)', border: '1px solid var(--emp-border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <strong style={{ fontSize: '1.1rem' }}>Reset mPIN</strong>
              <button className="emp-icon-btn" onClick={() => setForgotOpen(false)} aria-label="Close">
                <Icon name="cross" size={16} />
              </button>
            </div>
            {forgotMsg && (
              <div style={{ padding: '8px 12px', background: 'var(--emp-primary-light)', color: 'var(--emp-primary)', borderRadius: 8, fontSize: '0.85rem', marginBottom: 12 }}>
                {forgotMsg}
              </div>
            )}
            {step === 1 ? (
              <form onSubmit={handleSendForgotOtp}>
                <div className="emp-input-group">
                  <label className="emp-label">Enter Employee Code or 10-digit Mobile</label>
                  <input
                    className="emp-input"
                    required
                    value={forgotId}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (/^\d+$/.test(val)) {
                        setForgotId(val.replace(/\D/g, '').slice(0, 10));
                      } else {
                        setForgotId(val);
                      }
                    }}
                    placeholder="e.g. 9876543210 or EMP001"
                  />
                </div>
                <button type="submit" className="emp-btn" disabled={forgotBusy}>
                  {forgotBusy ? 'Sending OTP…' : 'Send OTP to Registered Phone'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleResetMpin}>
                <div className="emp-input-group">
                  <label className="emp-label">6-digit OTP</label>
                  <input
                    type="tel"
                    maxLength={6}
                    className="emp-input"
                    required
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  />
                </div>
                <div className="emp-input-group">
                  <label className="emp-label">Set New 4-digit mPIN</label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    className="emp-input"
                    required
                    placeholder="••••"
                    value={newMpin}
                    onChange={(e) => setNewMpin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  />
                </div>
                <button type="submit" className="emp-btn" disabled={forgotBusy}>
                  {forgotBusy ? 'Updating…' : 'Verify & Set New mPIN'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

