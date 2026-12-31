import { useEffect, useState, useRef, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../../api/client.js';
import { useEmployeeApp } from '../EmployeeAppContext.jsx';
import { compressImage } from '../../../utils/image.js';
import useDebounce from '../../../hooks/useDebounce.js';
import Icon from '../../../components/Icon.jsx';
import EmpLiveCameraModal from '../components/EmpLiveCameraModal.jsx';
import { AadhaarOkycCard, GstDetailsCard, InlineAadhaarOkyc, PanDetailsCard, VoterDetailsCard } from '../../../components/CgpayVerifyWidgets.jsx';

const inr = (n) => (n === null || n === undefined || Number.isNaN(Number(n)) ? '—' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const MAX_DOC_BYTES = 800 * 1024;
const EXTRA_PERCENT = 25;

const UNIT_DAYS = { days: 1, weeks: 7, months: 30 };
const MODE_DAYS = { daily: 1, weekly: 7, biweekly: 14, monthly: 30, quarterly: 90, halfyearly: 180, yearly: 360 };

const normalizeModes = (modes) => {
  if (!modes) return [];
  if (Array.isArray(modes)) {
    return modes.map((m) => {
      if (typeof m === 'object' && m !== null) {
        const val = String(m.value || m.id || m.mode || 'weekly');
        return {
          value: val,
          label: String(m.label || m.name || val.charAt(0).toUpperCase() + val.slice(1)),
          unit: m.unit || '',
        };
      }
      const s = String(m || 'weekly');
      return {
        value: s,
        label: s.charAt(0).toUpperCase() + s.slice(1),
        unit: s === 'daily' ? 'days' : s === 'weekly' ? 'weeks' : s === 'monthly' ? 'months' : '',
      };
    });
  }
  if (typeof modes === 'string') {
    return modes.split(',').map((x) => x.trim()).filter(Boolean).map((s) => ({
      value: s,
      label: s.charAt(0).toUpperCase() + s.slice(1),
      unit: s === 'daily' ? 'days' : s === 'weekly' ? 'weeks' : s === 'monthly' ? 'months' : '',
    }));
  }
  return [];
};

const getGroupMeetingType = (g) => {
  if (!g) return 'weekly';
  const name = String(g.name || '').toLowerCase();
  if (/\b(daily|dly)\b|\[daily\]|\(daily\)|\(dly\)|\[dly\]/.test(name)) return 'daily';
  if (/\b(weekly|wly|wky)\b|\[weekly\]|\(weekly\)|\(wly\)|\[wly\]/.test(name)) return 'weekly';
  if (/\b(monthly|mly)\b|\[monthly\]|\(monthly\)|\(mly\)|\[mly\]/.test(name)) return 'monthly';
  const mt = String(g.meetingType || g.mode || g.repaymentFrequency || '').toLowerCase();
  if (['daily', 'weekly', 'monthly'].includes(mt)) return mt;
  if (g.collectionDay !== undefined && g.collectionDay !== null && Number(g.collectionDay) > 0) return 'weekly';
  return 'weekly';
};

const schemeModeLabel = (s) => {
  if (!s) return 'Weekly';
  const safeModes = normalizeModes(s.modes);
  if (safeModes.length > 0) {
    return safeModes.map((m) => m.label).join(', ');
  }
  const nm = (s.name || '').toLowerCase();
  if (nm.includes('daily') || nm.includes('dly')) return 'Daily';
  if (nm.includes('weekly') || nm.includes('wly') || nm.includes('wky')) return 'Weekly';
  if (nm.includes('monthly') || nm.includes('mly')) return 'Monthly';
  return 'Weekly';
};

const LOAN_TYPES = [
  { id: 'group', label: 'Group Loan Requisition', desc: 'Joint liability microfinance loan for SHG members', icon: 'group' },
  { id: 'personal', label: 'Personal Loan Requisition', desc: 'Individual borrower loan with scheme selection & EMI preview', icon: 'user' },
  { id: 'business', label: 'Business / MSME Loan', desc: 'Micro & small enterprise financing with shop verification', icon: 'bank' },
  { id: 'product', label: 'Product Loan Requisition', desc: 'Consumer durables, solar, or equipment financing', icon: 'product' },
];

// Helper: Photo upload field with direct In-App Live Camera capture, compression, thumbnail, and remove
function EmpPhotoField({ id, label, required, value, error, onChange, cameraOnly }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const [localErr, setLocalErr] = useState('');
  const [showCamera, setShowCamera] = useState(false);

  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLocalErr('');
    setBusy(true);
    try {
      const b64 = await compressImage(file, { maxSide: 1200, quality: 0.8 });
      onChange(b64);
    } catch (err) {
      setLocalErr(err.message || 'Failed to process image');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginBottom: 10 }}>
      <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
        {label} {required && <span style={{ color: '#dc2626' }}>*</span>}
      </label>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        {value ? (
          <div
            onClick={() => setShowCamera(true)}
            style={{ position: 'relative', width: 68, height: 68, borderRadius: 8, overflow: 'hidden', border: '1.5px solid var(--emp-border)', flexShrink: 0, cursor: 'pointer' }}
          >
            <img src={value} alt="Preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          </div>
        ) : (
          <div
            onClick={() => setShowCamera(true)}
            style={{ width: 68, height: 68, borderRadius: 8, border: '1.5px dashed var(--emp-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f8fafc', color: '#94a3b8', fontSize: '0.72rem', flexShrink: 0, textAlign: 'center', padding: 4, cursor: 'pointer' }}
          >
            📷 Tap Camera
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
          <input
            id={id}
            ref={ref}
            type="file"
            accept="image/*"
            onChange={pick}
            style={{ display: 'none' }}
          />
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="emp-btn-primary"
              style={{ padding: '6px 12px', fontSize: '0.78rem' }}
              disabled={busy}
              onClick={() => setShowCamera(true)}
            >
              {busy ? 'Processing…' : value ? '📸 Retake Live' : '📸 Take Photo'}
            </button>
            {!cameraOnly && (
              <button
                type="button"
                className="emp-btn-secondary"
                style={{ padding: '6px 10px', fontSize: '0.75rem' }}
                disabled={busy}
                onClick={() => ref.current?.click()}
              >
                📁 File
              </button>
            )}
            {value && (
              <button
                type="button"
                className="emp-btn-secondary"
                style={{ padding: '6px 10px', fontSize: '0.78rem', color: '#dc2626' }}
                onClick={() => onChange('')}
              >
                Remove
              </button>
            )}
          </div>
          {(localErr || error) && (
            <span style={{ fontSize: '0.72rem', color: '#dc2626', fontWeight: 600 }}>{localErr || error}</span>
          )}
        </div>
      </div>
      <EmpLiveCameraModal
        open={showCamera}
        title={label}
        defaultFacing="environment"
        allowFileFallback={!cameraOnly}
        onCapture={onChange}
        onClose={() => setShowCamera(false)}
      />
    </div>
  );
}

// Helper: Document upload field (PDF or Image + Direct Camera)
function EmpDocumentField({ id, label, required, value, name, error, onChange }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const [localErr, setLocalErr] = useState('');
  const [showCamera, setShowCamera] = useState(false);

  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLocalErr('');
    setBusy(true);
    try {
      let data;
      if (file.type === 'application/pdf') {
        if (file.size > MAX_DOC_BYTES) throw new Error('PDF must be 800 KB or smaller');
        data = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = () => reject(new Error('Could not read the file'));
          fr.readAsDataURL(file);
        });
      } else {
        data = await compressImage(file, { maxSide: 1200, quality: 0.8 });
      }
      onChange(data, file.name);
    } catch (err) {
      setLocalErr(err.message || 'Failed to process document');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginBottom: 10 }}>
      <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
        {label} {required && <span style={{ color: '#dc2626' }}>*</span>}
      </label>
      <input id={id} ref={ref} type="file" accept="application/pdf,image/png,image/jpeg" onChange={pick} style={{ display: 'none' }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="emp-btn-primary"
          style={{ padding: '6px 12px', fontSize: '0.78rem' }}
          disabled={busy}
          onClick={() => setShowCamera(true)}
        >
          {busy ? 'Processing…' : '📸 Camera'}
        </button>
        <button
          type="button"
          className="emp-btn-secondary"
          style={{ padding: '6px 12px', fontSize: '0.78rem' }}
          disabled={busy}
          onClick={() => ref.current?.click()}
        >
          {busy ? 'Processing…' : value ? 'Change Doc' : 'Upload File'}
        </button>
        {value ? (
          <span style={{ fontSize: '0.78rem', color: '#16a34a', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 160 }}>
            ✓ {name || 'Document attached'}
          </span>
        ) : (
          <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>No file chosen</span>
        )}
        {value && (
          <button
            type="button"
            className="emp-btn-secondary"
            style={{ padding: '4px 8px', fontSize: '0.72rem', color: '#dc2626' }}
            onClick={() => onChange('', '')}
          >
            Remove
          </button>
        )}
      </div>
      {(localErr || error) && (
        <span style={{ fontSize: '0.72rem', color: '#dc2626', fontWeight: 600, display: 'block', marginTop: 2 }}>{localErr || error}</span>
      )}
      <EmpLiveCameraModal
        open={showCamera}
        title={label}
        defaultFacing="environment"
        onCapture={(b64) => onChange(b64, `${id}-camera.jpg`)}
        onClose={() => setShowCamera(false)}
      />
    </div>
  );
}

// Borrower OTP for Business / MSME Loan verification
function BorrowerOtpBox({ memberId, verified, onVerified, onReset }) {
  const [challenge, setChallenge] = useState(null);
  const [otp, setOtp] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setChallenge(null);
    setOtp('');
    setErr('');
    onReset();
  }, [memberId]);

  const sendOtp = async () => {
    setBusy(true);
    setErr('');
    try {
      const res = await api.loanRequisitions.borrowerOtp(memberId);
      setChallenge(res);
      setOtp('');
    } catch (e) {
      setErr(e.message || 'Failed to send OTP');
    } finally {
      setBusy(false);
    }
  };

  const verifyOtp = async () => {
    if (!/^\d{6}$/.test(otp)) {
      setErr('Enter the 6-digit OTP');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      if (!challenge?.challengeId) throw new Error('Send the OTP first');
      await api.members.verifyOtp(challenge.challengeId, otp);
      onVerified(challenge.challengeId);
    } catch (e) {
      setErr(e.message || 'OTP verification failed');
    } finally {
      setBusy(false);
    }
  };

  if (verified) return <span style={{ color: '#16a34a', fontWeight: 700, fontSize: '0.8rem' }}>✓ OTP Verified</span>;

  return (
    <div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          type="button"
          className="emp-btn-secondary"
          style={{ padding: '6px 10px', fontSize: '0.75rem' }}
          disabled={busy || !memberId}
          onClick={sendOtp}
        >
          {challenge ? 'Resend OTP' : 'Send OTP'}
        </button>
        {challenge && (
          <>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              className="emp-input"
              style={{ width: 90, padding: '4px 8px', fontSize: '0.8rem' }}
              placeholder="6-digit OTP"
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            <button
              type="button"
              className="emp-btn-primary"
              style={{ padding: '6px 12px', fontSize: '0.75rem' }}
              disabled={busy}
              onClick={verifyOtp}
            >
              Verify
            </button>
          </>
        )}
      </div>
      {challenge && (
        <div style={{ fontSize: '0.72rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
          OTP sent to {challenge.sentTo}
        </div>
      )}
      {err && <div style={{ fontSize: '0.72rem', color: '#dc2626', marginTop: 2, fontWeight: 600 }}>{err}</div>}
    </div>
  );
}

// Group TopUp Component for members who have a running loan in the group
// The EMI calculation and the net cash in hand of ONE member of a group loan, shown under his card.
function MemberCalc({ state }) {
  if (!state) return null;
  if (state.error) {
    return <div style={{ marginTop: 6, background: '#fee2e2', border: '1px solid #fca5a5', color: '#991b1b', padding: '6px 10px', borderRadius: 6, fontSize: '0.72rem', fontWeight: 600 }}>⚠️ Could not calculate: {state.error}</div>;
  }
  const p = state.data;
  if (!p?.summary) return state.loading ? <div style={{ marginTop: 6, fontSize: '0.72rem', color: '#64748b' }}>Calculating…</div> : null;
  const c = p.charges || {};
  const deductions = (c.processingFee || 0) + (c.fileCharge || 0) + (c.cost || 0) + (c.securityAmount || 0);
  const row = (label, value, style) => (
    <tr style={{ borderBottom: '1px solid var(--emp-border)', ...style }}>
      <td style={{ padding: '4px 8px', color: style?.color || '#64748b' }}>{label}</td>
      <td style={{ padding: '4px 8px', textAlign: 'right', fontWeight: 600 }}>{value}</td>
    </tr>
  );
  const x = p.extras?.[0];
  return (
    <div style={{ marginTop: 8, border: '1px solid var(--emp-border)', borderRadius: 8, overflow: 'hidden', opacity: state.loading ? 0.6 : 1 }}>
      <div style={{ background: 'linear-gradient(135deg, #1e3a8a, #2563eb)', color: '#fff', padding: '8px 10px' }}>
        <div style={{ fontSize: '0.68rem', opacity: 0.9 }}>EMI Calculation</div>
        <div style={{ fontSize: '1rem', fontWeight: 800 }}>{inr(p.summary.installmentAmount)} × {p.summary.installments} installments</div>
        <div style={{ fontSize: '0.72rem', opacity: 0.95 }}>Total Payable: <strong>{inr(p.summary.totalPayable)}</strong></div>
      </div>
      <table style={{ width: '100%', fontSize: '0.72rem', borderCollapse: 'collapse' }}>
        <tbody>
          {row('Total Principal', inr(p.summary.totalPayable - p.summary.totalInterest))}
          {row('Total Interest', inr(p.summary.totalInterest))}
          {row('Processing Fee', inr(c.processingFee))}
          {row('File Charge', inr(c.fileCharge || 0))}
          {row('Insurance Fee', inr(c.cost))}
          {row('Security Deposit', inr(c.securityAmount))}
          {row('Total Deductions', `−${inr(deductions)}`, { color: '#dc2626' })}
          {x && !x.error && row('25% Product EMI', `${inr(x.installmentAmount)} (value ${inr(x.value)})`)}
          <tr style={{ background: '#ecfdf5', color: '#065f46' }}>
            <td style={{ padding: '6px 8px', fontWeight: 800 }}>Net Cash in Hand</td>
            <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 800 }}>{inr(p.cash)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function GroupTopUpSection({ members, stock, onDone }) {
  const [row, setRow] = useState({});
  const [productSchemes, setProductSchemes] = useState([]);
  const [busy, setBusy] = useState('');
  const [errs, setErrs] = useState({});

  useEffect(() => {
    api.loanRequisitions.schemes({ kind: 'product' }).then((r) => setProductSchemes(r.items || [])).catch(() => setProductSchemes([]));
  }, []);

  const eligibleTopUp = (members || []).filter((m) => m.runningInGroup && !m.isBlocked);
  if (!eligibleTopUp.length) return null;

  const setR = (mid, patch) => setRow((r) => ({ ...r, [mid]: { id: '', qty: '1', scheme: '', front: '', back: '', ...r[mid], ...patch } }));

  const add = async (m) => {
    const e = row[m.id || m._id] || {};
    const found = {};
    if (!e.id) found.additional = 'Select product';
    if (e.id && !e.scheme) found.scheme = 'Select product loan scheme';
    const p = stock.find((x) => x.id === e.id);
    const val = p ? p.unitPrice * (Number(e.qty) || 0) : 0;
    if (p && val > m.runningInGroup.topUpLeft) {
      found.additional = `Product value (${inr(val)}) exceeds 25% limit (${inr(m.runningInGroup.topUpLeft)})`;
    }
    setErrs((x) => ({ ...x, [m.id || m._id]: found }));
    if (Object.keys(found).length) return;

    const mid = m.id || m._id;
    setBusy(mid);
    try {
      await api.loanRequisitions.topUp(m.runningInGroup.requisitionId, {
        additional: [{ member: mid, stockProduct: e.id, quantity: Number(e.qty) || 1, schemeId: e.scheme }],
      });
      alert(`Product loan added for ${m.code}`);
      setRow((r) => ({ ...r, [mid]: undefined }));
      onDone();
    } catch (err) {
      setErrs((x) => ({ ...x, [mid]: { additional: err.message } }));
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="emp-card" style={{ border: '1.5px solid #3b82f6', background: '#eff6ff', marginBottom: 12 }}>
      <h4 style={{ fontSize: '0.9rem', fontWeight: 700, margin: '0 0 6px 0', color: '#1e40af' }}>
        Product loan on running group loan (25% Top-Up)
      </h4>
      <div style={{ fontSize: '0.74rem', color: '#1e3a8a', marginBottom: 10, lineHeight: 1.3 }}>
        A member can have only 1 running loan in a group. If more is needed, only an additional product loan up to {EXTRA_PERCENT}% of the running loan is permitted.
      </div>
      {eligibleTopUp.map((m) => {
        const mid = m.id || m._id;
        const l = m.runningInGroup;
        const e = row[mid] || { id: '', qty: '1', scheme: '', front: '', back: '' };
        const er = errs[mid] || {};
        const p = stock.find((x) => x.id === e.id);
        const val = p ? p.unitPrice * (Number(e.qty) || 0) : 0;
        return (
          <div key={mid} style={{ background: '#fff', border: '1px solid #bfdbfe', borderRadius: 8, padding: 10, marginBottom: 8 }}>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1e3a8a' }}>
              {m.code} — {m.name}
            </div>
            <div style={{ fontSize: '0.74rem', color: '#64748b', marginBottom: 6 }}>
              Running Loan: {l.formId} ({inr(l.amount)}) • 25% Limit: {inr(l.topUpMax)} • Available: <strong>{inr(l.topUpLeft)}</strong>
            </div>
            {l.topUpLeft <= 0 ? (
              <div style={{ fontSize: '0.74rem', color: '#b45309' }}>Product loan limit has been fully utilized.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <select
                    className="emp-input"
                    style={{ flex: 1, fontSize: '0.78rem', padding: '6px 8px' }}
                    value={e.id}
                    onChange={(ev) => setR(mid, { id: ev.target.value })}
                  >
                    <option value="">Select product within limit</option>
                    {stock.filter((s) => s.unitPrice <= l.topUpLeft).map((s) => (
                      <option key={s.id} value={s.id}>{s.name} · {inr(s.unitPrice)}</option>
                    ))}
                  </select>
                  {e.id && (
                    <input
                      type="number"
                      min="1"
                      className="emp-input"
                      style={{ width: 60, fontSize: '0.78rem', padding: '6px 8px' }}
                      value={e.qty}
                      onChange={(ev) => setR(mid, { qty: ev.target.value })}
                    />
                  )}
                </div>
                {p && <div style={{ fontSize: '0.75rem', fontWeight: 600, color: val > l.topUpLeft ? '#dc2626' : '#16a34a' }}>Value: {inr(val)}</div>}
                {(
                  <select
                    className="emp-input"
                    style={{ fontSize: '0.78rem', padding: '6px 8px' }}
                    value={e.scheme}
                    onChange={(ev) => setR(mid, { scheme: ev.target.value })}
                  >
                    <option value="">Select product scheme</option>
                    {productSchemes.map((s) => (
                      <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className="emp-btn-primary"
                  style={{ padding: '8px', fontSize: '0.78rem' }}
                  disabled={busy === mid}
                  onClick={() => add(m)}
                >
                  {busy === mid ? 'Adding…' : 'Add 25% Product Loan'}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function EmployeeLoanRequisition({ initialKind }) {
  const { empUser, t } = useEmployeeApp();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const queryKind = searchParams.get('kind');
  const validKinds = ['group', 'business', 'product'];
  const startKind = (initialKind && validKinds.includes(initialKind))
    ? initialKind
    : (queryKind && validKinds.includes(queryKind))
      ? queryKind
      : 'group';

  const [activeTab, setActiveTab] = useState('new'); // 'new' | 'list'
  const [loanKind, setLoanKind] = useState(startKind); // 'group' | 'business' | 'product'

  useEffect(() => {
    const k = initialKind || searchParams.get('kind');
    if (k && validKinds.includes(k) && k !== loanKind) {
      setLoanKind(k);
    }
  }, [initialKind, searchParams]);

  const handleSelectLoanKind = (kindId) => {
    setLoanKind(kindId);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('kind', kindId);
      return next;
    }, { replace: true });
    setErrors({});
  };

  const isGroup = loanKind === 'group';
  const isPersonal = loanKind === 'personal';
  const isBusiness = loanKind === 'business';
  const isProduct = loanKind === 'product';

  // Master Details
  const initialBranch = empUser?.branch?.id || empUser?.branch?._id || empUser?.branchId || (typeof empUser?.branch === 'string' ? empUser?.branch : '');
  const [branches, setBranches] = useState([]);
  const [selectedBranch, setSelectedBranch] = useState(initialBranch);
  const [formFrontPhoto, setFormFrontPhoto] = useState('');
  const [formBackPhoto, setFormBackPhoto] = useState('');
  const [visitType, setVisitType] = useState('');
  const [visitPhotos, setVisitPhotos] = useState(['', '', '']);

  // Schemes & Stock
  const [schemes, setSchemes] = useState([]);
  const [stock, setStock] = useState([]);
  const [prod, setProd] = useState({ id: '', qty: '1' });
  const product = useMemo(() => stock.find((x) => x.id === prod.id) || null, [stock, prod.id]);
  const productQtyNum = Number(prod.qty) || 1;

  // Group Mode States
  const [groups, setGroups] = useState([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [pickedGroup, setPickedGroup] = useState(null);
  const [groupSearch, setGroupSearch] = useState('');
  const [memberSearch, setMemberSearch] = useState('');
  const [groupDetail, setGroupDetail] = useState(null);
  const [chosenMemberIds, setChosenMemberIds] = useState([]);
  const [extras, setExtras] = useState({}); // { memberId: { id, qty } }
  const [memberForms, setMemberForms] = useState({}); // { memberId: { front, back } }
  const [memberSchemes, setMemberSchemes] = useState({}); // { memberId: schemeId } (Point 9.2)
  const [memberPreviews, setMemberPreviews] = useState({}); // { memberId: { key, data, error, loading } }: the calculation of every ticked member of a group
  const memberCalcRef = useRef({}); // the request each member's calculation was last asked for
  const [memberAmounts, setMemberAmounts] = useState({}); // { memberId: loan amount } (a group loan has its own amount per member)
  const [memberProductSchemes, setMemberProductSchemes] = useState({}); // { memberId: productSchemeId } (Point 9.7)

  // Individual Mode States (Personal / Business / Product)
  const [borrowerSearch, setBorrowerSearch] = useState('');
  const [searchingBorrower, setSearchingBorrower] = useState(false);
  const [borrowerCandidates, setBorrowerCandidates] = useState([]);
  const [pickedBorrower, setPickedBorrower] = useState(null);
  const [borrowerDetail, setBorrowerDetail] = useState(null);

  // Mandatory Guarantor Details (Point 6 & 10)
  const [guarantor, setGuarantor] = useState({
    name: '',
    relation: 'Spouse',
    mobile: '',
    aadhaar: '',
    photo: '',
  });

  // Business / MSME Specific Details (Point 8)
  const [biz, setBiz] = useState({
    loanType: 'business',
    businessName: '',
    gstNumber: '',
    udgamNumber: '',
    civilScore: '',
    shopPhotos: ['', '', ''],
    shopOwnerPhoto: '',
    voterCardNumber: '',
    voterCardPhoto: '',
    guarantorBusinessHomePhotos: ['', ''],
    guarantorStandingPhoto: '',
    guarantorStaffSelfie: '',
    bankStatement: '',
    bankStatementName: '',
    itr: '',
    itrName: '',
    agreement: '',
    agreementName: '',
    udyamCertificate: '',
    udyamCertificateName: '',
  });
  const [otpChallengeId, setOtpChallengeId] = useState('');
  const [okycVerified, setOkycVerified] = useState(false);
  const [okycData, setOkycData] = useState(null);
  const [verifStatus, setVerifStatus] = useState(null);
  const [gstInfo, setGstInfo] = useState(null);
  const [gstBusy, setGstBusy] = useState(false);
  const [voterCheck, setVoterCheck] = useState({ busy: false, details: null, error: '' });
  const [bPanInput, setBPanInput] = useState('');
  const [bPanCheck, setBPanCheck] = useState({ busy: false, details: null, error: '' });
  const [gAadhaarInput, setGAadhaarInput] = useState('');
  const [gPanInput, setGPanInput] = useState('');
  const [gPanCheck, setGPanCheck] = useState({ busy: false, details: null, error: '' });
  const [gOkycVerified, setGOkycVerified] = useState(false);
  const [gOkycData, setGOkycData] = useState(null);

  // Scheme and Loan Calculation Inputs
  const [form, setForm] = useState({
    schemeId: '',
    amount: '30000',
    mode: 'weekly',
    term: '52',
    rate: '24',
    civilScore: '', // comes from the borrower's Civil Check record, never typed
    purpose: 'Income Generation / Business Expansion',
  });

  // Live EMI & Breakdown Preview
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState({});
  const [confirmModal, setConfirmModal] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');

  // Requisitions List Tab
  const [requisitions, setRequisitions] = useState([]);
  const [listLoading, setListLoading] = useState(false);

  // Sunday and Holiday checks
  const isSunday = new Date().getDay() === 0;
  const todayStr = new Date().toISOString().slice(0, 10);

  // Load branches with reliable staff auto-selection (Point 9.1)
  useEffect(() => {
    const staffBranchId =
      empUser?.branch?.id ||
      empUser?.branch?._id ||
      empUser?.branchId ||
      (typeof empUser?.branch === 'string' ? empUser?.branch : null);

    api.branches.options()
      .then((res) => {
        const bList = res.branches || res.items || [];
        const matched = bList.find(
          (b) =>
            (b.id && (b.id === staffBranchId || String(b.id) === String(staffBranchId))) ||
            (b._id && (b._id === staffBranchId || String(b._id) === String(staffBranchId))) ||
            (empUser?.branch?.code && b.code === empUser?.branch?.code)
        );
        if (matched) {
          // Strictly lock to employee's assigned branch only
          setBranches([matched]);
          setSelectedBranch(matched.id || matched._id);
        } else if (staffBranchId) {
          const fallback = { id: staffBranchId, code: empUser?.branch?.code || 'MY-BRANCH', name: empUser?.branch?.name || 'Assigned Branch' };
          setBranches([fallback]);
          setSelectedBranch(staffBranchId);
        } else {
          setBranches(bList);
          if (bList.length > 0) setSelectedBranch(bList[0].id || bList[0]._id);
        }
      })
      .catch(() => {
        if (staffBranchId) {
          const fallback = { id: staffBranchId, code: empUser?.branch?.code || 'MY-BRANCH', name: empUser?.branch?.name || 'Assigned Branch' };
          setBranches([fallback]);
          setSelectedBranch(staffBranchId);
        }
      });
  }, [empUser]);

  // Load stock products whenever branch or loanKind changes
  useEffect(() => {
    if ((isProduct || isGroup) && selectedBranch) {
      api.loanRequisitions.stockProducts(selectedBranch)
        .then((r) => setStock(r.items || []))
        .catch(async () => {
          const res = await api.employeeApp.stockProducts().catch(() => null);
          setStock(res?.items || []);
        });
    } else {
      setStock([]);
    }
  }, [isProduct, isGroup, selectedBranch]);

  // Load schemes filtered by category
  useEffect(() => {
    const k = loanKind === 'business' ? (biz.loanType || 'business') : loanKind;
    api.loanRequisitions.schemes({ kind: loanKind, type: isBusiness ? biz.loanType : undefined })
      .then((r) => {
        setSchemes(r.items || []);
      })
      .catch(async () => {
        const res = await api.employeeApp.loanSchemes().catch(() => null);
        const all = res?.items || [];
        setSchemes(all.filter((s) => (s.loanType || s.kind) === k));
      });
  }, [loanKind, isBusiness, biz.loanType]);

  // Filter groups by search query
  const filteredGroups = useMemo(() => {
    if (!groupSearch.trim()) return groups;
    const q = groupSearch.toLowerCase().trim();
    return groups.filter((g) => (g.code || '').toLowerCase().includes(q) || (g.name || '').toLowerCase().includes(q) || (g.center || '').toLowerCase().includes(q));
  }, [groups, groupSearch]);

  // Filter group members by search query (name, code, mobile, aadhaar)
  const filteredMembers = useMemo(() => {
    const list = groupDetail?.group?.members || [];
    if (!memberSearch.trim()) return list;
    const q = memberSearch.toLowerCase().trim();
    return list.filter((m) =>
      (m.code || '').toLowerCase().includes(q) ||
      (m.name || '').toLowerCase().includes(q) ||
      (m.mobile || '').toLowerCase().includes(q) ||
      (m.aadhar || m.aadhaar || '').toLowerCase().includes(q)
    );
  }, [groupDetail?.group?.members, memberSearch]);

  // Load staff's assigned groups (do NOT auto-pick; allow employee to choose)
  useEffect(() => {
    setLoadingGroups(true);
    api.employeeApp.groups()
      .then((res) => {
        const grps = res.groups || [];
        setGroups(grps);
      })
      .catch(() => {})
      .finally(() => setLoadingGroups(false));
  }, []);

  // Determine effective group meeting frequency ('daily', 'weekly', 'monthly')
  const groupMeetingType = useMemo(() => {
    if (!isGroup) return '';
    return getGroupMeetingType(groupDetail?.group || pickedGroup);
  }, [isGroup, groupDetail?.group, pickedGroup]);

  // Group Scheme Filtering: Daily group gets Daily schemes only; Weekly group gets Weekly schemes only; Monthly gets Monthly
  const availableSchemes = useMemo(() => {
    if (!isGroup) return schemes;
    const mt = groupMeetingType || 'weekly';
    return schemes.filter((s) => {
      const safeModes = normalizeModes(s.modes);
      if (safeModes.some((m) => m.value.toLowerCase() === mt)) return true;
      const nm = (s.name || '').toLowerCase();
      if (mt === 'daily' && (nm.includes('daily') || nm.includes('dly'))) return true;
      if (mt === 'weekly' && (nm.includes('weekly') || nm.includes('wly') || nm.includes('wky'))) return true;
      if (mt === 'monthly' && (nm.includes('monthly') || nm.includes('mly'))) return true;
      return false;
    });
  }, [schemes, isGroup, groupMeetingType]);

  const productSchemes = useMemo(() => {
    return schemes.filter(
      (s) => (s.loanType || s.kind) === 'product' || (s.name || '').toLowerCase().includes('product')
    );
  }, [schemes]);

  // When selected scheme changes, auto-fill standard limits
  const scheme = useMemo(() => schemes.find((s) => s.id === form.schemeId) || null, [schemes, form.schemeId]);

  const handleSchemeChange = (schemeId) => {
    const s = schemes.find((x) => x.id === schemeId);
    if (!s) {
      setForm((f) => ({ ...f, schemeId: '' }));
      return;
    }
    const safeModes = normalizeModes(s.modes);
    const mt = isGroup ? (groupMeetingType || 'weekly') : (safeModes[0]?.value || 'weekly');
    const sMode = safeModes.some((m) => m.value === mt) ? mt : (safeModes[0]?.value || mt);
    const sTerm = String(s.termMin || s.termMax || (sMode === 'daily' ? 120 : sMode === 'weekly' ? 52 : 12));
    const sRate = String(s.roiMin ?? s.roiMax ?? 24);
    const sAmount = isProduct ? form.amount : String(s.amountMin || 30000);

    setForm((f) => ({
      ...f,
      schemeId,
      amount: sAmount,
      mode: sMode,
      term: sTerm,
      rate: sRate,
    }));
    setErrors((er) => ({ ...er, schemeId: undefined, amount: undefined }));
  };

  // Auto-select first available scheme if not yet set or no longer valid
  useEffect(() => {
    if (availableSchemes.length > 0) {
      const exists = availableSchemes.some((s) => s.id === form.schemeId);
      if (!form.schemeId || !exists) {
        handleSchemeChange(availableSchemes[0].id);
      }
    }
  }, [availableSchemes, form.schemeId]);

  // Group pick handler
  const handlePickGroup = async (g) => {
    setPickedGroup(g);
    setGroupDetail(null);
    setChosenMemberIds([]);
    setExtras({});
    setMemberForms({});
    setMemberSearch('');
    if (!g) return;
    const mt = getGroupMeetingType(g);
    // (the term is not set here: it comes from the scheme. It used to be set to 52 weeks for a weekly group, whatever the scheme allows: a 30-week scheme then failed)
    setForm((f) => ({
      ...f,
      mode: mt,
    }));
    try {
      const d = await api.loanRequisitions.group(g.id || g._id).catch(() => null);
      if (d) {
        setGroupDetail(d);
        // Do NOT automatically tick all members! Employee must select members who need the loan.
        setChosenMemberIds([]);
      } else {
        // Fallback to group object
        const mList = g.members || [];
        setGroupDetail({
          group: {
            code: g.code,
            name: g.name,
            leaderName: g.leaderName || mList[0]?.name || 'Leader',
            employeeCode: empUser?.code || '',
            employeeName: empUser?.name || '',
            meetingType: mt,
            memberCount: mList.length,
            members: mList.map((m) => ({
              id: m.id || m._id || m.code,
              code: m.code,
              name: m.name,
              mobile: m.mobile,
              isBlocked: false,
              isKycOk: !m.kycRejected && (m.isKycApproved || m.mobileVerifiedAt || m.isMobileVerified),
            })),
          },
          issues: [],
        });
        setChosenMemberIds([]);
      }
    } catch {
      // ignore
    }
  };

  // Debounced live borrower search
  const debouncedSearch = useDebounce(borrowerSearch, 300);
  useEffect(() => {
    if (!debouncedSearch || debouncedSearch.trim().length < 2 || isGroup) {
      setBorrowerCandidates([]);
      return;
    }
    let live = true;
    setSearchingBorrower(true);
    const effBranch = selectedBranch || empUser?.branch?.id || empUser?.branch?._id || empUser?.branchId || (typeof empUser?.branch === 'string' ? empUser?.branch : '');
    api.loanRequisitions.borrowers({ branch: effBranch, q: debouncedSearch.trim() })
      .then((res) => {
        if (live) {
          const okItems = (res.items || []).filter((x) => !x.isBlocked);
          setBorrowerCandidates(okItems);
        }
      })
      .catch(async () => {
        const m = await api.employeeApp.memberSynopsis(debouncedSearch.trim()).catch(() => null);
        if (live && m?.member && !m.member.isBlocked) {
          const mBranch = String(m.member.branch?._id || m.member.branch?.id || m.member.branch || '');
          const myBranch = String(effBranch);
          if (!myBranch || mBranch === myBranch) {
            setBorrowerCandidates([{ id: m.member._id || m.member.id, code: m.member.code, name: m.member.name, mobile: m.member.mobile, isBlocked: m.member.isBlocked }]);
          }
        }
      })
      .finally(() => {
        if (live) setSearchingBorrower(false);
      });
    return () => { live = false; };
  }, [debouncedSearch, selectedBranch, empUser, isGroup]);

  // Pick borrower handler
  const handlePickBorrower = async (b) => {
    if (b.isBlocked) {
      alert(`⛔ Member ${b.code} is blocked. Blocked members cannot apply for loans.`);
      return;
    }
    setPickedBorrower(b);
    setBorrowerDetail(null);
    setBorrowerSearch('');
    setBorrowerCandidates([]);
    if (!b) return;
    try {
      const d = await api.loanRequisitions.borrower(b.id || b._id).catch(() => null);
      if (d) {
        setBorrowerDetail(d);
        if (d.borrower?.guarantor) {
          setGuarantor({
            name: d.borrower.guarantor.name || '',
            relation: d.borrower.guarantor.relation || 'Spouse',
            mobile: d.borrower.guarantor.mobile || '',
            aadhaar: d.borrower.guarantor.aadhaar || '',
            photo: d.borrower.guarantor.photo || '',
            signature: d.borrower.guarantor.signature || '',
            aadhaarPhoto: d.borrower.guarantor.aadhaarPhoto || '',
            aadhaarBackPhoto: d.borrower.guarantor.aadhaarBackPhoto || '',
            jointPhoto: d.borrower.guarantor.jointPhoto || '',
          });
        }
        // the score is the one of this borrower's Civil Check; a borrower without one has none (the score of the borrower before is not kept)
        const recorded = d.borrower?.civilCheck?.score ? String(d.borrower.civilCheck.score) : '';
        setForm((f) => ({ ...f, civilScore: recorded }));
        setBiz((z) => ({ ...z, civilScore: recorded, voterCardNumber: z.voterCardNumber || d.borrower?.voterId || '' }));
      } else {
        const res = await api.employeeApp.memberSynopsis(b.code || b.id).catch(() => null);
        const m = res?.member || b;
        const issues = [];
        if (m.isBlocked) issues.push('⛔ Member is BLOCKED. Cannot apply for loans.');
        if (!m.legacyImport && !m.isKycApproved && m.kycStatus !== 'approved' && !m.mobileVerifiedAt) {
          issues.push('Member KYC is pending verification');
        }
        const mLoans = m.loans || [];
        if (loanKind === 'personal' && mLoans.some((l) => (l.kind || '').toLowerCase().includes('personal') || l.loanType === 'personal')) {
          issues.push('Member already has an active personal loan on record.');
        }
        if (loanKind === 'business' && mLoans.some((l) => (l.kind || '').toLowerCase().includes('business') || l.loanType === 'business')) {
          issues.push('Member already has an active business loan on record.');
        }

        setBorrowerDetail({
          borrower: {
            id: m._id || m.id,
            code: m.code,
            name: m.name,
            dob: m.dob,
            age: m.age || 30,
            gender: m.gender || 'Female',
            mobile: m.mobile,
            guarantorName: m.guarantor?.name || '',
            previousLoanAmount: m.previousLoanAmount || 0,
            civilCheck: m.civilCheck || (m.civilScore ? { score: m.civilScore, bureau: 'CIBIL', reportDate: todayStr } : null),
            address: m.address || [m.homeTown, m.area, m.district, m.state].filter(Boolean).join(', ') || 'Branch Area',
            pincode: m.pincode || '',
            district: m.district || '',
            state: m.state || '',
            isBlocked: Boolean(m.isBlocked),
            loans: mLoans,
          },
          issues,
        });
        if (m.guarantor) {
          setGuarantor({
            name: m.guarantor.name || '',
            relation: m.guarantor.relation || 'Spouse',
            mobile: m.guarantor.mobile || '',
            aadhaar: m.guarantor.aadhaar || '',
            photo: m.guarantor.photo || '',
            signature: m.guarantor.signature || '',
            aadhaarPhoto: m.guarantor.aadhaarPhoto || '',
            aadhaarBackPhoto: m.guarantor.aadhaarBackPhoto || '',
            jointPhoto: m.guarantor.jointPhoto || '',
          });
        }
      }
    } catch {
      // ignore
    }
  };

  // Product Selection handler
  useEffect(() => {
    if (isProduct && product) {
      const val = Math.round(product.unitPrice * productQtyNum * 100) / 100;
      setForm((f) => ({ ...f, amount: String(val) }));
    }
  }, [isProduct, product, productQtyNum]);

  // Business & Personal Aadhaar OKYC verification check
  useEffect(() => {
    if ((!isBusiness && !isPersonal) || !pickedBorrower) {
      setVerifStatus(null);
      setOkycVerified(false);
      setOkycData(null);
      setVoterCheck({ busy: false, details: null, error: '' });
      setBPanInput('');
      setBPanCheck({ busy: false, details: null, error: '' });
      setGAadhaarInput('');
      setGPanInput('');
      setGPanCheck({ busy: false, details: null, error: '' });
      setGOkycVerified(false);
      setGOkycData(null);
      return;
    }
    api.loanRequisitions.verification(pickedBorrower.id || pickedBorrower._id, isBusiness ? { verifyPan: 1 } : {})
      .then((res) => {
        setVerifStatus(res);
        if (res?.aadhaar?.verified && res?.aadhaar?.details) {
          setOkycVerified(true);
          setOkycData(res.aadhaar.details);
        }
        if (res?.voter?.details) {
          setVoterCheck({ busy: false, details: res.voter.details, error: '' });
        }
        if (res?.guarantor) {
          if (res.guarantor.aadhaarNumber && /^\d{12}$/.test(res.guarantor.aadhaarNumber)) {
            setGAadhaarInput((prev) => prev || res.guarantor.aadhaarNumber);
          }
          if (res.guarantor.panNumber) {
            setGPanInput((prev) => prev || res.guarantor.panNumber);
          }
          if (res.guarantor.aadhaarVerified) {
            setGOkycVerified(true);
            setGOkycData(res.guarantor.aadhaarDetails || null);
          }
          if (res.guarantor.panDetails) {
            setGPanCheck({ busy: false, details: res.guarantor.panDetails, error: '' });
          }
        }
      })
      .catch(() => {
        setVerifStatus({
          pan: { present: true, formatOk: true, verified: true },
          aadhaar: { present: true, masked: 'XXXX XXXX 1234', otpServiceConnected: false },
        });
      });
  }, [isBusiness, isPersonal, pickedBorrower]);

  // Auto-verify Voter ID in Business / MSME
  useEffect(() => {
    if (!isBusiness) return undefined;
    const v = biz.voterCardNumber.trim().toUpperCase();
    if (v.length < 10 || voterCheck.details || voterCheck.busy) return undefined;
    const t = setTimeout(() => {
      setVoterCheck({ busy: true, details: null, error: '' });
      api.verify.voterId(v)
        .then((res) => setVoterCheck({ busy: false, details: res?.data || res, error: '' }))
        .catch((err) => setVoterCheck({ busy: false, details: null, error: err.message || 'Voter ID verification failed' }));
    }, 500);
    return () => clearTimeout(t);
  }, [isBusiness, biz.voterCardNumber]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-verify Guarantor PAN in Business / MSME
  useEffect(() => {
    if (!isBusiness) return undefined;
    const p = (gPanInput || guarantor.pan || '').trim().toUpperCase();
    if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(p) || gPanCheck.details || gPanCheck.busy) return undefined;
    const t = setTimeout(() => {
      setGPanCheck({ busy: true, details: null, error: '' });
      api.verify.panDetailed(p)
        .then((res) => setGPanCheck({ busy: false, details: res?.data || res, error: '' }))
        .catch((err) => setGPanCheck({ busy: false, details: null, error: err.message || 'PAN verification failed' }));
    }, 500);
    return () => clearTimeout(t);
  }, [isBusiness, gPanInput, guarantor.pan]); // eslint-disable-line react-hooks/exhaustive-deps

  // GST live verification
  const verifyGstNumber = async (gstStr) => {
    const g = String(gstStr || '').trim().toUpperCase();
    if (g.length !== 15) return;
    setGstBusy(true);
    try {
      const res = await api.loanRequisitions.gst(g, pickedBorrower?.id);
      setGstInfo(res);
      if (res?.ok && res?.businessName && !biz.businessName) {
        setBiz((prev) => ({ ...prev, businessName: res.businessName }));
      }
    } catch (err) {
      setGstInfo({ ok: false, message: err.message || 'GST verification failed' });
    } finally {
      setGstBusy(false);
    }
  };

  useEffect(() => {
    if (!isBusiness || biz.gstNumber.length !== 15) {
      setGstInfo(null);
      return;
    }
    let live = true;
    setGstBusy(true);
    api.loanRequisitions.gst(biz.gstNumber, pickedBorrower?.id)
      .then((res) => {
        if (live && res) {
          setGstInfo(res);
          if (res.ok && res.businessName && !biz.businessName) {
            setBiz((prev) => ({ ...prev, businessName: res.businessName }));
          }
        }
      })
      .catch((err) => {
        if (live) setGstInfo({ ok: false, message: err.message || 'GST verification failed' });
      })
      .finally(() => {
        if (live) setGstBusy(false);
      });
    return () => {
      live = false;
    };
  }, [isBusiness, biz.gstNumber, pickedBorrower]);

  // Calculate installments from term and mode
  // (when the form has no term or mode of its own yet, the scheme's own are used: 52 weeks was sent for a 30-week scheme)
  const termForCalc = Number(form.term) || Number(scheme?.termMin || scheme?.termMax) || 0;
  const modeForCalc = form.mode || (scheme ? normalizeModes(scheme.modes)[0]?.value : '') || '';
  const termDays = scheme && termForCalc ? termForCalc * (UNIT_DAYS[scheme.termUnit] || 7) : 0;
  const installments = scheme && modeForCalc && termDays ? Math.max(1, Math.round(termDays / (MODE_DAYS[modeForCalc] || 7))) : (Number(form.term) || 52);

  // Mode, number of installments and rate of a scheme: the form's own values for the scheme chosen on the form, the scheme's defaults for another one
  const paramsFor = (sid) => {
    const sc = schemes.find((x) => x.id === sid);
    if (!sc || (!isGroup && sid === form.schemeId && form.term && form.mode && form.rate !== '')) return { mode: form.mode || modeForCalc, term: Number(installments), rate: form.rate };
    const safeModes = normalizeModes(sc.modes);
    const mt = isGroup ? (groupMeetingType || 'weekly') : (safeModes[0]?.value || 'weekly');
    const mode = safeModes.some((m) => m.value === mt) ? mt : (safeModes[0]?.value || mt);
    const termValue = Number(sc.termMin || sc.termMax || 12);
    const inst = Math.max(1, Math.round((termValue * (UNIT_DAYS[sc.termUnit] || 7)) / (MODE_DAYS[mode] || 7)));
    return { mode, term: inst, rate: String(sc.roiMin ?? sc.roiMax ?? 24) };
  };

  // Group extra product calculations
  const extraRows = useMemo(() => {
    if (!isGroup || !groupDetail?.group?.members) return [];
    return groupDetail.group.members
      .filter((m) => chosenMemberIds.includes(m.id || m._id))
      .map((m) => {
        const mid = m.id || m._id;
        const e = extras[mid];
        const p = e ? stock.find((x) => x.id === e.id) : null;
        const q = Number(e?.qty) || 0;
        return { m, p, qty: q, value: p && q > 0 ? Math.round(p.unitPrice * q * 100) / 100 : 0 };
      })
      .filter((r) => r.p && r.qty > 0);
  }, [isGroup, groupDetail, chosenMemberIds, extras, stock]);

  // group loan: every member has an amount of his own (the shared amount is only the starting value)
  const amountOf = (mid) => (memberAmounts[mid] !== undefined ? memberAmounts[mid] : form.amount);
  const refAmount = isGroup && chosenMemberIds.length ? amountOf(chosenMemberIds[0]) : form.amount; // the calculation below is shown for this amount
  const amountsDiffer = isGroup && chosenMemberIds.some((id) => String(amountOf(id)) !== String(refAmount));
  const groupTotal = isGroup ? chosenMemberIds.reduce((t, id) => t + (Number(amountOf(id)) || 0), 0) : 0;
  const extraMaxOf = (mid) => Math.floor((Number(amountOf(mid)) || 0) * (EXTRA_PERCENT / 100));
  const extraMax = Math.floor((Number(form.amount) || 0) * (EXTRA_PERCENT / 100));
  const extraKey = extraRows.map((r) => r.value).join(',');

  // Debounced live calculation
  const refSchemeId = isGroup && chosenMemberIds.length ? (memberSchemes[chosenMemberIds[0]] || form.schemeId) : form.schemeId;
  const refParams = paramsFor(refSchemeId);
  const calcDebounce = useDebounce(
    JSON.stringify({ s: refSchemeId, a: isGroup ? refAmount : form.amount, m: refParams.mode, t: refParams.term, r: refParams.rate, x: extraKey }),
    350
  );

  useEffect(() => {
    const { s, a, m, t, r, x } = JSON.parse(calcDebounce);
    if (!s || !a || !m || !t || r === '') {
      setPreview(null);
      setPreviewError('');
      return;
    }
    api.loanRequisitions.preview({
      schemeId: s,
      amount: a,
      mode: m,
      term: Number(t),
      rate: r,
      extras: x ? x.split(',').map(Number) : undefined,
    })
      .then((res) => {
        setPreview(res);
        setPreviewError('');
      })
      .catch((err) => {
        // The charges (processing fee, insurance, security) are the scheme's own, so there is no local guess: show why it could not be calculated
        setPreview(null);
        setPreviewError(err?.errors ? Object.values(err.errors).filter(Boolean).join(' · ') || err.message : (err?.message || 'Could not calculate the loan'));
      });
  }, [calcDebounce]);

  // Group loan: the calculation of every ticked member (his own scheme and amount), shown under his card
  const memberCalcKey = JSON.stringify(isGroup ? chosenMemberIds.map((mid) => {
    const sid = memberSchemes[mid] || form.schemeId;
    const pp = paramsFor(sid);
    const ex = extras[mid];
    const exProduct = ex ? stock.find((x) => x.id === ex.id) : null;
    const exValue = exProduct ? Math.round(exProduct.unitPrice * (Number(ex.qty) || 1) * 100) / 100 : 0;
    return [mid, sid, String(amountOf(mid)), pp.mode, pp.term, pp.rate, exValue];
  }) : []);
  const memberCalcDebounced = useDebounce(memberCalcKey, 400);
  useEffect(() => {
    const list = JSON.parse(memberCalcDebounced);
    const alive = new Set(list.map((x) => x[0]));
    setMemberPreviews((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => alive.has(k))));
    Object.keys(memberCalcRef.current).forEach((k) => { if (!alive.has(k)) delete memberCalcRef.current[k]; });
    list.forEach(([mid, sid, amt, mode, term, rate, exValue]) => {
      if (!sid || !amt || !mode || !term || rate === '') {
        memberCalcRef.current[mid] = '';
        setMemberPreviews((prev) => ({ ...prev, [mid]: { key: '', data: null, error: '', loading: false } }));
        return;
      }
      const key = [sid, amt, mode, term, rate, exValue].join('|');
      if (memberCalcRef.current[mid] === key) return;
      memberCalcRef.current[mid] = key;
      setMemberPreviews((prev) => ({ ...prev, [mid]: { key, data: prev[mid]?.data || null, error: '', loading: true } }));
      api.loanRequisitions.preview({ schemeId: sid, amount: amt, mode, term: Number(term), rate, extras: exValue > 0 ? [exValue] : undefined })
        .then((res) => setMemberPreviews((prev) => (memberCalcRef.current[mid] === key ? { ...prev, [mid]: { key, data: res, error: '', loading: false } } : prev)))
        .catch((err) => setMemberPreviews((prev) => (memberCalcRef.current[mid] === key
          ? { ...prev, [mid]: { key, data: null, error: err?.errors ? Object.values(err.errors).filter(Boolean).join(' · ') || err.message : (err?.message || 'Could not calculate the loan'), loading: false } }
          : prev)));
    });
  }, [memberCalcDebounced]);
  // what all ticked members get together (for the review window)
  const groupCalc = chosenMemberIds.reduce((t, mid) => {
    const d = memberPreviews[mid]?.data;
    if (!d?.charges) return t;
    t.members += 1;
    t.deductions += (d.charges.processingFee || 0) + (d.charges.fileCharge || 0) + (d.charges.cost || 0) + (d.charges.securityAmount || 0);
    t.cash += d.cash || 0;
    return t;
  }, { members: 0, deductions: 0, cash: 0 });

  // Validation before opening Review Modal
  const handleReview = (e) => {
    e.preventDefault();
    const found = {};

    if (isSunday) {
      alert('Loan requisitions and EMI transactions are blocked on Sundays (Weekly Off).');
      return;
    }

    if (!selectedBranch) found.branch = 'Select branch';
    if (!isGroup && !form.schemeId) found.schemeId = 'Select loan scheme';
    if (!isGroup && (!form.amount || Number(form.amount) <= 0)) found.amount = 'Enter valid amount';
    if (!form.mode) found.mode = 'Select repayment mode';
    if (!form.term) found.term = 'Enter term';
    if (form.rate === '') found.rate = 'Enter interest rate';

    if (isGroup) {
      if (!pickedGroup) found.group = 'Select a group';
      else if (!chosenMemberIds.length) found.members = 'Tick at least one member who gets the loan';
      else {
        chosenMemberIds.forEach((mid) => {
          const mObj = groupDetail?.group?.members?.find((x) => (x.id || x._id) === mid);
          const chosenScheme = memberSchemes[mid] || form.schemeId;
          if (!chosenScheme) found[`ms_${mid}`] = `Select loan scheme for ${mObj?.name || 'member'}`;
          const memAmt = Number(amountOf(mid));
          const memScheme = schemes.find((x) => x.id === chosenScheme);
          if (!(memAmt > 0)) found[`ma_${mid}`] = `Enter the loan amount for ${mObj?.name || 'member'}`;
          else if (memScheme && (memAmt < memScheme.amountMin || memAmt > memScheme.amountMax)) found[`ma_${mid}`] = `Amount must be between ${inr(memScheme.amountMin)} and ${inr(memScheme.amountMax)} for ${memScheme.name}`;

          // Mobile OTP verification check (Point 9.6)
          if (mObj && mObj.mobileVerified === false) {
            found[`mv_${mid}`] = `Member ${mObj.name} phone number OTP must be verified before requisition!`;
          }

          // 25% Product Loan Scheme check (Point 9.7)
          if (extras[mid]?.id && !memberProductSchemes[mid]) {
            found[`mps_${mid}`] = `Select Product Loan Scheme for ${mObj?.name || 'member'}`;
          }
        });
      }
    } else {
      if (!pickedBorrower) {
        found.borrower = 'Select or search a borrower';
      } else if (pickedBorrower.isBlocked || borrowerDetail?.borrower?.isBlocked) {
        found.borrower = 'This borrower is blocked. Blocked members cannot apply for loans.';
      }

      // Mobile OTP check for individual borrower (Point 9.6 & 11)
      if ((isPersonal || isProduct) && !otpChallengeId) {
        found.borrowerMobile = 'Verify borrower registered mobile OTP before submitting!';
      } else if (borrowerDetail?.member && borrowerDetail.member.mobileVerified === false && !borrowerOtpVerified) {
        found.borrowerMobile = 'Borrower phone number OTP verification is mandatory before loan requisition!';
      }
      if (isPersonal && !okycVerified) {
        found.aadhaarOtp = 'Verify Aadhaar-linked mobile OTP (CGPey OKYC) before submitting Personal Loan!';
      }
      if (isPersonal || isProduct) {
        if (!visitType) found.visitType = 'Select Customer Business or Customer Home Visit';
        if (visitPhotos.filter(Boolean).length < 3) found.visitPhotos = 'Upload 2 Home/Business photos and 1 Staff selfie photo';
      }

      // Point 13.1: Document Verification List check
      if (borrowerDetail?.unverifiedDocs?.length > 0 && !borrowerDetail?.borrower?.legacyImport) {
        const unverifiedNames = borrowerDetail.unverifiedDocs.map((u) => u.label).join(', ');
        found.borrowerDocs = `Cannot create requisition. Unverified/Missing KYC documents: ${unverifiedNames}. Please approve under KYC Review first.`;
      }

      // Point 10, 11 & 13.5: Single active loan checks
      const activeLoans = borrowerDetail?.borrower?.loans || borrowerDetail?.borrower?.activeLoans || [];
      if (loanKind === 'personal') {
        const runningPersonal = activeLoans.find(
          (l) => (l.kind || '').toLowerCase().includes('personal') || l.loanType === 'personal'
        );
        if (runningPersonal) {
          found.borrower = `Member already has an active personal loan (${runningPersonal.formId}). A member cannot have multiple personal loans simultaneously.`;
        }
      }
      if (loanKind === 'business') {
        const runningBiz = activeLoans.find(
          (l) => (l.kind || '').toLowerCase().includes('business') || l.loanType === 'business' || (l.kind || '').toLowerCase().includes('msme') || l.loanType === 'msme'
        );
        if (runningBiz) {
          found.borrower = `Member already has an active business/MSME loan (${runningBiz.formId}). A member cannot have multiple business loans simultaneously.`;
        }
      }
      if (loanKind === 'product') {
        const runningProduct = activeLoans.find(
          (l) => (l.kind || '').toLowerCase().includes('product') || l.loanType === 'product'
        );
        if (runningProduct) {
          found.borrower = `Member already has an active product loan (${runningProduct.formId}). A member cannot have multiple product loans simultaneously.`;
        }
      }

      // Point 13.5: Block duplicate loan under same scheme
      if (form.schemeId) {
        const sameScheme = activeLoans.find((l) => String(l.schemeId) === String(form.schemeId));
        if (sameScheme) {
          found.schemeId = `Member already has an active loan under scheme "${sameScheme.schemeName}" (${sameScheme.formId}). Duplicate loans in the same scheme are strictly not permitted.`;
        }
      }

      // Mandatory Guarantor (Point 6 & 10 & Point 14 header: (M) mandatory for requisition)
      if (!guarantor.name.trim()) {
        found['guarantor.name'] = 'Guarantor is mandatory. Please add a guarantor using the button.';
      } else if (!guarantor.photo) {
        found['guarantor.name'] = 'Guarantor Photo (M) is mandatory for requisition. Please upload in Guarantor details.';
      } else if (!guarantor.jointPhoto) {
        found['guarantor.name'] = 'Member + Guarantor Joint Photo (M) is mandatory for requisition. Please upload in Guarantor details.';
      }
    }

    // Point 11 & 13.2: CIBIL Score Requirement & Gating
    const minCivil = scheme?.minCivilScore || scheme?.cibilMin || (scheme?.civilRequired ? 300 : 0);
    if (minCivil > 0 || isBusiness) {
      const score = Number(form.civilScore || biz.civilScore || borrowerDetail?.borrower?.civilCheck?.score || 0);
      if (!score) {
        found.civilScore = 'No CIBIL score on record for this borrower. Complete the Civil Check first.';
      } else if (minCivil > 0 && score < minCivil) {
        found.civilScore = `Member CIBIL score (${score}) is below the required minimum (${minCivil}) for ${scheme.name}. Requisition cannot be created.`;
      }
    }

    if (isProduct) {
      if (!form.schemeId) found.schemeId = 'Select product loan scheme first';
      if (!prod.id) found.stockProduct = 'Select stock product';
      const q = Number(prod.qty) || 0;
      if (q < 1) found.stockProduct = 'Quantity must be 1 or more';
      if (product && q > product.stockQty) found.stockProduct = `Only ${product.stockQty} unit(s) available in branch stock`;
    }

    if (isBusiness) {
      if (verifStatus && !verifStatus.pan?.present) found['business.pan'] = 'Member PAN number is mandatory for Business / MSME loan. Add PAN in Member KYC first.';
      if (!otpChallengeId && !okycVerified) found['business.otp'] = 'Aadhaar Link OTP or Registered Mobile OTP verification is mandatory for Business / MSME loan';
      if (!biz.businessName.trim()) found['business.name'] = 'Enter business name';
      if (!biz.gstNumber.trim() || biz.gstNumber.trim().length !== 15) found['business.gst'] = 'Enter valid 15-character GST number';
      else if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(biz.gstNumber.trim().toUpperCase())) found['business.gst'] = 'Enter a valid 15-character GST number (e.g. 27ABCPD1234F1ZC)';
      else if (!gstInfo?.ok) found['business.gst'] = gstInfo?.message || 'Verify GST number first (GST verification is mandatory)';
      if (['msme', 'business'].includes(biz.loanType) && !biz.udgamNumber.trim()) found['business.udgam'] = 'Udyam Registration Number is required';
      if (!biz.shopPhotos[0] || !biz.shopPhotos[1] || !biz.shopPhotos[2]) found['business.photos'] = 'All 3 shop photos (including Staff+Shop) are required';
      if (!biz.shopOwnerPhoto) found['business.shopOwnerPhoto'] = 'Upload Shop + Owner photo';
      if (!biz.bankStatement) found['business.bank'] = 'Upload bank statement';
      if (!biz.agreement) found['business.agreement'] = 'Upload 3-year Shop / Business Agreement';
      if (!biz.guarantorBusinessHomePhotos[0] || !biz.guarantorBusinessHomePhotos[1]) found['business.guarantorBusinessHomePhotos'] = 'Upload 2 Guarantor Business / Home photos';
      if (!biz.guarantorStandingPhoto) found['business.guarantorStandingPhoto'] = 'Upload Guarantor standing photo';
      if (!biz.guarantorStaffSelfie) found['business.guarantorStaffSelfie'] = 'Upload Staff selfie with guarantor';
      if (['msme', 'business'].includes(biz.loanType) && !biz.udyamCertificate) found['business.udyamCert'] = 'Upload Udyam Certificate';
    }

    setErrors(found);
    if (Object.keys(found).length > 0) {
      const firstErr = Object.values(found)[0];
      alert(`Please complete all required fields:\n• ${firstErr}`);
      return;
    }

    setConfirmModal(true);
  };

  // Submit Final Requisition
  const handleSubmitFinal = async () => {
    setSubmitting(true);
    setErrors({});
    try {
      const effMembers = isGroup && groupDetail?.group?.members
        ? groupDetail.group.members.filter((m) => chosenMemberIds.includes(m.id || m._id))
        : [];

      const payload = {
        branch: selectedBranch,
        loanDate: todayStr,
        employeeCode: empUser?.code || '',
        employeeName: empUser?.name || '',
        schemeId: form.schemeId,
        schemeName: scheme?.name || 'Loan Scheme',
        amount: Number(isGroup ? refAmount : form.amount),
        mode: form.mode,
        term: Number(installments),
        rate: Number(form.rate),
        purpose: form.purpose,
        kind: loanKind === 'business' ? (biz.loanType || 'business') : loanKind,
        loanType: loanKind,
        charges: preview?.charges,
        guarantor: {
          name: guarantor.name.trim(),
          relation: guarantor.relation.trim(),
          mobile: guarantor.mobile.trim(),
          aadhaar: guarantor.aadhaar.trim(),
          photo: guarantor.photo || '',
          jointPhoto: guarantor.jointPhoto || '',
        },
        guarantorName: guarantor.name.trim(),
        guarantorRelation: guarantor.relation.trim(),
        guarantorMobile: guarantor.mobile.trim(),
        guarantorAadhaar: guarantor.aadhaar.trim(),
        guarantorPhoto: guarantor.photo || '',
        guarantorJointPhoto: guarantor.jointPhoto || '',
        ...(isGroup ? {
          group: pickedGroup?.id || pickedGroup?._id,
          groupCode: pickedGroup?.code,
          groupName: pickedGroup?.name,
          memberIds: effMembers.map((m) => m.id || m._id),
          entries: effMembers.map((m) => {
            const mid = m.id || m._id;
            const f = memberForms[mid] || {};
            const ext = extras[mid];
            return {
              member: mid,
              civilScore: m.civilScore != null ? String(m.civilScore) : '',
              schemeId: memberSchemes[mid] || form.schemeId,
              amount: String(amountOf(mid)),
              mode: paramsFor(memberSchemes[mid] || form.schemeId).mode,
              term: paramsFor(memberSchemes[mid] || form.schemeId).term,
              rate: paramsFor(memberSchemes[mid] || form.schemeId).rate,
              front: f.front || formFrontPhoto || '',
              back: f.back || formBackPhoto || '',
              ...(ext?.id ? { additional: { stockProduct: ext.id, quantity: Number(ext.qty) || 1, productSchemeId: memberProductSchemes[mid] } } : {}),
            };
          }),
          memberForms: effMembers.map((m) => ({
            member: m.id || m._id,
            memberCode: m.code,
            front: memberForms[m.id || m._id]?.front || '',
            back: memberForms[m.id || m._id]?.back || '',
          })),
          additional: extraRows.map((r) => ({
            member: r.m.id || r.m._id,
            stockProduct: r.p.id,
            quantity: r.qty,
          })),
        } : {
          member: pickedBorrower?.id || pickedBorrower?._id,
          borrowerCode: pickedBorrower?.code,
          borrowerName: pickedBorrower?.name,
          borrowerMobile: pickedBorrower?.mobile,
          ...((isPersonal || isProduct) ? { otpChallengeId, visitType, visitPhotos, ...(isPersonal ? { aadhaarOkycVerified: okycVerified, aadhaarOkycData: okycData || undefined } : {}) } : {}),
        }),
        ...(isProduct ? {
          productId: prod.id,
          productName: product?.name,
          productPrice: product?.unitPrice,
          productQty: productQtyNum,
          stockProduct: prod.id,
          quantity: productQtyNum,
        } : {}),
        ...(isBusiness ? {
          business: {
            loanType: biz.loanType,
            businessName: biz.businessName.trim(),
            gstNumber: biz.gstNumber.trim(),
            gstDetails: gstInfo?.details || gstInfo || undefined,
            udgamNumber: biz.udgamNumber.trim(),
            civilScore: Number(biz.civilScore) || undefined,
            shopPhotos: biz.shopPhotos,
            shopOwnerPhoto: biz.shopOwnerPhoto,
            voterCardNumber: biz.voterCardNumber.trim().toUpperCase(),
            voterCardPhoto: biz.voterCardPhoto,
            guarantorBusinessHomePhotos: biz.guarantorBusinessHomePhotos,
            guarantorStandingPhoto: biz.guarantorStandingPhoto,
            guarantorStaffSelfie: biz.guarantorStaffSelfie,
            bankStatement: biz.bankStatement,
            itr: biz.itr,
            agreement: biz.agreement,
            udyamCertificate: biz.udyamCertificate,
            otpChallengeId: otpChallengeId || undefined,
            aadhaarOkycVerified: okycVerified,
            aadhaarOkycData: okycData || undefined,
            panDetails: verifStatus?.pan?.details || bPanCheck.details || undefined,
            borrowerPan: bPanInput.trim().toUpperCase() || undefined,
            borrowerPanDetails: bPanCheck.details || undefined,
            guarantorAadhaar: (gAadhaarInput || guarantor.aadhaar || '').replace(/\D/g, '') || undefined,
            guarantorPan: (gPanInput || guarantor.pan || '').trim().toUpperCase() || undefined,
            guarantorOkycVerified: gOkycVerified,
            guarantorOkycData: gOkycData || undefined,
          },
          businessName: biz.businessName.trim(),
          businessType: biz.loanType,
          gstNumber: biz.gstNumber.trim(),
          gstDetails: gstInfo?.details || gstInfo || undefined,
          aadhaarOkycVerified: okycVerified,
          aadhaarOkycData: okycData || undefined,
          panDetails: verifStatus?.pan?.details || undefined,
          udgamNumber: biz.udgamNumber.trim(),
          shopPhoto1: biz.shopPhotos[0],
          shopPhoto2: biz.shopPhotos[1],
          staffWithShopPhoto: biz.shopPhotos[2],
          shopOwnerPhoto: biz.shopOwnerPhoto,
          voterCardNumber: biz.voterCardNumber.trim().toUpperCase(),
          voterCardPhoto: biz.voterCardPhoto,
          guarantorBusinessHomePhotos: biz.guarantorBusinessHomePhotos,
          guarantorStandingPhoto: biz.guarantorStandingPhoto,
          guarantorStaffSelfie: biz.guarantorStaffSelfie,
          bankStatement: biz.bankStatement,
          itr: biz.itr,
          agreement: biz.agreement,
          udyamCertificate: biz.udyamCertificate,
        } : {}),
      };

      // Try software creation endpoint first, fallback to employeeApp endpoint
      let res;
      try {
        res = await api.loanRequisitions.create(isGroup ? 'group' : loanKind === 'business' ? 'business' : loanKind, payload);
      } catch {
        res = await api.employeeApp.createRequisition(payload);
      }

      setConfirmModal(false);
      const formNo = res?.requisition?.formId || res?.formId || 'Success';
      setSuccessMsg(`Loan Requisition submitted successfully! Form ID: ${formNo}`);
      // Reset form
      setPickedBorrower(null);
      setBorrowerDetail(null);
      setFormFrontPhoto('');
      setFormBackPhoto('');
      setVisitType('');
      setVisitPhotos(['', '', '']);
      setOtpChallengeId('');
      setExtras({});
      setMemberForms({});
    } catch (err) {
      alert(`Submission failed: ${err.message || 'Unknown error'}`);
    } finally {
      setSubmitting(false);
    }
  };

  // Fetch recent requisitions for the List tab
  const fetchRequisitions = async () => {
    setListLoading(true);
    try {
      const res = await api.employeeApp.requisitions();
      setRequisitions(res.items || []);
    } catch {
      setRequisitions([]);
    } finally {
      setListLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'list') fetchRequisitions();
  }, [activeTab]);

  const effCount = isGroup && groupDetail?.group?.members
    ? groupDetail.group.members.filter((m) => chosenMemberIds.includes(m.id || m._id)).length
    : 1;

  return (
    <div className="emp-page-container">
      {/* Top Tab Switcher */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <button
          type="button"
          className={activeTab === 'new' ? 'emp-btn-primary' : 'emp-btn-secondary'}
          style={{ flex: 1, padding: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontWeight: 700 }}
          onClick={() => setActiveTab('new')}
        >
          <Icon name="userplus" size={16} />
          <span>New Requisition</span>
        </button>
        <button
          type="button"
          className={activeTab === 'list' ? 'emp-btn-primary' : 'emp-btn-secondary'}
          style={{ flex: 1, padding: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontWeight: 700 }}
          onClick={() => setActiveTab('list')}
        >
          <Icon name="file" size={16} />
          <span>Recent Requisitions</span>
        </button>
      </div>

      {successMsg && (
        <div style={{ background: '#dcfce7', border: '1.5px solid #22c55e', color: '#166534', padding: '12px 14px', borderRadius: 8, fontSize: '0.85rem', marginBottom: 14, fontWeight: 700, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>✓ {successMsg}</span>
          <button type="button" onClick={() => setSuccessMsg('')} style={{ background: 'none', border: 'none', color: '#166534', cursor: 'pointer', fontWeight: 800 }}>✕</button>
        </div>
      )}

      {activeTab === 'new' && (
        <form onSubmit={handleReview} noValidate>
          {/* Sunday Weekly Off Notice */}
          {isSunday && (
            <div style={{ background: '#fee2e2', border: '1.5px solid #ef4444', color: '#991b1b', padding: '12px 14px', borderRadius: 8, fontSize: '0.82rem', marginBottom: 12, fontWeight: 700 }}>
              ⚠️ Sunday Weekly Off: Submitting loan requisitions and EMI collections is locked today.
            </div>
          )}

          {/* SECTION 1: MASTER CARD */}
          <div className="emp-card" style={{ marginBottom: 12 }}>
            <h3 style={{ fontSize: '0.95rem', fontWeight: 800, margin: '0 0 12px 0', color: 'var(--emp-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Icon name="file" size={16} />
              <span>1. Requisition Master Info</span>
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                  Form ID
                </label>
                <input className="emp-input" value="Auto" disabled style={{ background: '#f8fafc', color: '#64748b' }} />
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                  Loan Date (Same Day Locked)
                </label>
                <input className="emp-input" value={todayStr} disabled style={{ background: '#f8fafc', color: '#64748b' }} />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                  Branch *
                </label>
                <select
                  className="emp-input"
                  value={selectedBranch}
                  onChange={(e) => setSelectedBranch(e.target.value)}
                  disabled={Boolean(empUser?.branch)}
                  required
                >
                  <option value="">Select Branch</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.code} — {b.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                  Staff Name &amp; Code
                </label>
                <input
                  className="emp-input"
                  value={empUser ? `${empUser.name} (${empUser.code})` : 'Logged Staff'}
                  disabled
                  style={{ background: '#f8fafc', color: '#475569' }}
                />
              </div>
            </div>
          </div>

          {/* SECTION 2: LOAN CATEGORY SELECTOR (Admin-Styled 3 Categories) */}
          <div
            className="emp-card"
            style={{
              marginBottom: 14,
              padding: '14px 16px',
              background: 'linear-gradient(145deg, #072e2b 0%, #0c3e39 60%, #0a332f 100%)',
              border: '1px solid rgba(16, 120, 112, 0.4)',
              borderRadius: 12,
              color: '#ffffff',
              boxShadow: '0 4px 14px rgba(7, 46, 43, 0.3)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <label style={{ fontSize: '0.88rem', fontWeight: 800, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 6, margin: 0 }}>
                <span style={{ background: '#5eead4', color: '#042f2e', borderRadius: '50%', width: 20, height: 20, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.75rem', fontWeight: 900 }}>2</span>
                <span>Select Loan Requisition Type:</span>
              </label>
              <span style={{ fontSize: '0.72rem', color: '#5eead4', fontWeight: 700, background: 'rgba(94, 234, 212, 0.15)', padding: '2px 8px', borderRadius: 10, border: '1px solid rgba(94, 234, 212, 0.3)' }}>
                {isGroup ? 'Group SHG' : isPersonal ? 'Personal Loan' : isBusiness ? 'Enterprise / MSME' : 'Product / Durable'}
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {LOAN_TYPES.map((t) => {
                const isSelected = loanKind === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => handleSelectLoanKind(t.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                      padding: '12px 14px',
                      borderRadius: 10,
                      textAlign: 'left',
                      cursor: 'pointer',
                      border: isSelected ? '1.5px solid rgba(94, 234, 212, 0.6)' : '1px solid rgba(255, 255, 255, 0.08)',
                      background: isSelected
                        ? 'linear-gradient(135deg, #107870 0%, #0d615a 100%)'
                        : 'rgba(255, 255, 255, 0.05)',
                      color: '#ffffff',
                      boxShadow: isSelected ? '0 3px 10px rgba(0, 0, 0, 0.3)' : 'none',
                      transition: 'all 0.2s ease',
                    }}
                  >
                    <div
                      style={{
                        color: isSelected ? '#ffffff' : '#5eead4',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 26,
                        height: 26,
                        flexShrink: 0,
                      }}
                    >
                      <Icon name={t.icon} size={22} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: isSelected ? 800 : 600, fontSize: '0.92rem', color: '#ffffff', letterSpacing: 0.2 }}>
                        {t.label}
                      </div>
                      <div style={{ fontSize: '0.7rem', color: isSelected ? 'rgba(255, 255, 255, 0.85)' : 'rgba(255, 255, 255, 0.6)', marginTop: 2, lineHeight: 1.25 }}>
                        {t.desc}
                      </div>
                    </div>
                    <div
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        border: isSelected ? '5px solid #5eead4' : '2px solid rgba(255,255,255,0.3)',
                        background: isSelected ? '#ffffff' : 'transparent',
                        flexShrink: 0,
                      }}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          {/* SECTION 3: BORROWER / GROUP AUTO-FILLED DETAILS */}
          {isGroup ? (
            /* GROUP LOAN SELECTION & MEMBERS CHECKLIST */
            <div className="emp-card" style={{ marginBottom: 12 }}>
              <h3 style={{ fontSize: '0.95rem', fontWeight: 800, margin: '0 0 10px 0', color: 'var(--emp-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon name="group" size={16} />
                <span>3. Group Selection &amp; Member Checklist</span>
              </h3>

              <div style={{ marginBottom: 10 }}>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                  Assigned Group *
                </label>
                {loadingGroups ? (
                  <div style={{ fontSize: '0.78rem', color: '#64748b' }}>Loading staff groups...</div>
                ) : (
                  <>
                    <div style={{ marginBottom: 6, position: 'relative' }}>
                      <input
                        type="text"
                        className="emp-input"
                        style={{ fontSize: '0.78rem', padding: '7px 30px 7px 10px', width: '100%', boxSizing: 'border-box' }}
                        placeholder="🔍 Search group by code, name or center..."
                        value={groupSearch}
                        onChange={(e) => setGroupSearch(e.target.value)}
                      />
                      {groupSearch && (
                        <button
                          type="button"
                          onClick={() => setGroupSearch('')}
                          title="Clear search"
                          style={{
                            position: 'absolute',
                            right: 8,
                            top: '50%',
                            transform: 'translateY(-50%)',
                            background: 'transparent',
                            border: 'none',
                            fontSize: '0.85rem',
                            color: '#94a3b8',
                            cursor: 'pointer',
                            padding: '2px 6px',
                          }}
                        >
                          ✕
                        </button>
                      )}
                    </div>
                    <select
                      className="emp-input"
                      value={pickedGroup?.code || ''}
                      onChange={(e) => {
                        const g = groups.find((x) => x.code === e.target.value);
                        handlePickGroup(g);
                      }}
                    >
                      <option value="">
                        {groupSearch.trim() && filteredGroups.length === 0
                          ? `-- No group matches "${groupSearch}" --`
                          : '-- कृपया ग्रुप चुनें (Select Group) --'}
                      </option>
                      {filteredGroups.map((g) => {
                        const mt = getGroupMeetingType(g);
                        return (
                          <option key={g.code} value={g.code}>
                            {g.code} — {g.name} ({cap(mt)}, {g.members?.length || 0} members)
                          </option>
                        );
                      })}
                    </select>
                  </>
                )}
                {errors.group && <div style={{ fontSize: '0.72rem', color: '#dc2626', fontWeight: 700, marginTop: 4 }}>{errors.group}</div>}
              </div>

              {!pickedGroup && (
                <div style={{ padding: '18px 14px', background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: 8, textAlign: 'center', color: '#64748b', fontSize: '0.8rem', marginTop: 8 }}>
                  <div style={{ fontSize: '1.4rem', marginBottom: 4 }}>👥</div>
                  <div style={{ fontWeight: 700, color: '#334155' }}>कृपया ऊपर से ग्रुप चुनें (Select a Group)</div>
                  <div style={{ fontSize: '0.74rem', marginTop: 2 }}>
                    ग्रुप चुनने के बाद सदस्यों की लिस्ट दिखाई देगी। आप जिन सदस्यों को लोन देना चाहते हैं, उन्हें चुन सकेंगे।
                  </div>
                </div>
              )}

              {groupDetail?.group && (
                <div style={{ background: '#f8fafc', border: '1px solid var(--emp-border)', borderRadius: 8, padding: 10, marginBottom: 12 }}>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#0f172a', marginBottom: 4 }}>
                    Group Details (Filled Automatically):
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 12px', fontSize: '0.74rem' }}>
                    <div><span style={{ color: '#64748b' }}>Code:</span> <strong>{groupDetail.group.code}</strong></div>
                    <div><span style={{ color: '#64748b' }}>Name:</span> <strong>{groupDetail.group.name}</strong></div>
                    <div><span style={{ color: '#64748b' }}>Leader:</span> {groupDetail.group.leaderName || '—'}</div>
                    <div><span style={{ color: '#64748b' }}>Meeting:</span> <strong style={{ color: groupMeetingType === 'daily' ? '#2563eb' : '#059669' }}>{cap(groupMeetingType || 'weekly')}</strong></div>
                    <div><span style={{ color: '#64748b' }}>Total Members:</span> {groupDetail.group.memberCount}</div>
                    <div><span style={{ color: '#64748b' }}>Staff:</span> {empUser?.name || 'Assigned Staff'}</div>
                  </div>
                </div>
              )}

              {/* Group Members Checklist Table */}
              {groupDetail?.group?.members && groupDetail.group.members.length > 0 && (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
                    <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--emp-text)' }}>
                      Members getting this loan: <strong style={{ color: effCount > 0 ? '#16a34a' : '#dc2626' }}>{effCount}</strong> of {groupDetail.group.members.length} selected
                      {memberSearch.trim() && (
                        <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 500, marginLeft: 4 }}>
                          ({filteredMembers.length} matching)
                        </span>
                      )}
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="emp-btn-secondary"
                        style={{ padding: '3px 8px', fontSize: '0.72rem', fontWeight: 600 }}
                        onClick={() => {
                          const targetList = memberSearch.trim() ? filteredMembers : groupDetail.group.members;
                          const okIds = targetList.filter((m) => !m.isBlocked && !m.runningInGroup).map((m) => m.id || m._id);
                          setChosenMemberIds((prev) => Array.from(new Set([...prev, ...okIds])));
                        }}
                      >
                        {memberSearch.trim() ? `Select Matching (${filteredMembers.filter((m) => !m.isBlocked && !m.runningInGroup).length})` : 'Select All Eligible'}
                      </button>
                      {chosenMemberIds.length > 0 && (
                        <button
                          type="button"
                          className="emp-btn-secondary"
                          style={{ padding: '3px 8px', fontSize: '0.72rem', color: '#dc2626' }}
                          onClick={() => setChosenMemberIds([])}
                        >
                          Clear All ({chosenMemberIds.length})
                        </button>
                      )}
                    </div>
                  </div>

                  <div style={{ fontSize: '0.72rem', color: '#475569', marginBottom: 8, background: '#f1f5f9', padding: '6px 10px', borderRadius: 6, border: '1px solid #e2e8f0' }}>
                    ℹ️ जिन सदस्यों को लोन देना है, उनके नाम के आगे चेकबॉक्स टिक करें। (कोई भी सदस्य ऑटो-टिक नहीं है)
                  </div>

                  {/* Member Search Input */}
                  <div style={{ marginBottom: 10, position: 'relative' }}>
                    <input
                      type="text"
                      className="emp-input"
                      style={{ fontSize: '0.78rem', padding: '7px 30px 7px 10px', width: '100%', boxSizing: 'border-box' }}
                      placeholder="🔍 Search member by name, code, mobile or Aadhaar..."
                      value={memberSearch}
                      onChange={(e) => setMemberSearch(e.target.value)}
                    />
                    {memberSearch && (
                      <button
                        type="button"
                        onClick={() => setMemberSearch('')}
                        title="Clear search"
                        style={{
                          position: 'absolute',
                          right: 8,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          background: 'transparent',
                          border: 'none',
                          fontSize: '0.85rem',
                          color: '#94a3b8',
                          cursor: 'pointer',
                          padding: '2px 6px',
                        }}
                      >
                        ✕
                      </button>
                    )}
                  </div>

                  {errors.members && <div style={{ fontSize: '0.72rem', color: '#dc2626', fontWeight: 700, marginBottom: 6 }}>{errors.members}</div>}

                  {filteredMembers.length === 0 ? (
                    <div style={{ padding: '16px 12px', background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: 8, textAlign: 'center', color: '#64748b', fontSize: '0.78rem', margin: '8px 0' }}>
                      🔍 No members found matching "<strong>{memberSearch}</strong>"{' '}
                      <button
                        type="button"
                        onClick={() => setMemberSearch('')}
                        style={{ background: 'transparent', border: 'none', color: 'var(--emp-primary)', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline', marginLeft: 6 }}
                      >
                        Clear Search
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {filteredMembers.map((m) => {
                      const mid = m.id || m._id;
                      const isBlocked = Boolean(m.isBlocked);
                      const isRunning = Boolean(m.runningInGroup);
                      const isChosen = chosenMemberIds.includes(mid);
                      const issueList = Array.isArray(m.issues) ? m.issues : [];
                      // (a member with something pending is only marked; the loan is checked when it is submitted, so the amount box stays available)
                      const disabled = isBlocked || isRunning;
                      const e = extras[mid] || { id: '', qty: '1' };
                      const p = stock.find((x) => x.id === e.id);
                      const extraVal = p ? Math.round(p.unitPrice * (Number(e.qty) || 1) * 100) / 100 : 0;
                      const extraMax = extraMaxOf(mid); // 25% of this member's own loan amount
                      const isOver = extraMax > 0 && extraVal > extraMax;

                      return (
                        <div
                          key={mid}
                          style={{
                            border: isChosen ? '1.5px solid var(--emp-primary)' : '1px solid var(--emp-border)',
                            borderRadius: 8,
                            padding: 10,
                            background: disabled ? '#f1f5f9' : isChosen ? 'rgba(37, 99, 235, 0.04)' : 'var(--emp-card-bg)',
                            opacity: disabled ? 0.7 : 1,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: disabled ? 'not-allowed' : 'pointer', flex: 1 }}>
                              <input
                                type="checkbox"
                                disabled={disabled}
                                checked={isChosen}
                                onChange={(ev) => {
                                  if (ev.target.checked) setChosenMemberIds((c) => [...c, mid]);
                                  else setChosenMemberIds((c) => c.filter((x) => x !== mid));
                                }}
                              />
                              <div>
                                <span style={{ fontWeight: 700, fontSize: '0.82rem', color: 'var(--emp-text)' }}>{m.code} — {m.name}</span>
                                {m.writtenOff && <span style={{ fontSize: '0.68rem', padding: '1px 6px', background: '#fee2e2', color: '#991b1b', borderRadius: 4, fontWeight: 700, marginLeft: 6 }}>Written off · due ₹{m.writtenOff.due}</span>}
                                {m.mobile && <span style={{ fontSize: '0.72rem', color: 'var(--emp-text-muted)', marginLeft: 6 }}>({m.mobile})</span>}
                              </div>
                            </label>
                            <div>
                              {isBlocked ? (
                                <span style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#fee2e2', color: '#991b1b', borderRadius: 4, fontWeight: 700 }}>Blocked</span>
                              ) : isRunning ? (
                                <span style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#fef3c7', color: '#b45309', borderRadius: 4, fontWeight: 700 }}>Running Loan (25% Top-up Only)</span>
                              ) : issueList.length > 0 ? (
                                <span style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#fee2e2', color: '#991b1b', borderRadius: 4, fontWeight: 700 }}>Not ready</span>
                              ) : (
                                <span style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#dcfce7', color: '#166534', borderRadius: 4, fontWeight: 700 }}>Eligible</span>
                              )}
                            </div>
                          </div>

                          {/* Point 13.1 & Item 12: Explicit Unverified KYC docs per member in group */}
                          {(() => {
                            let displayedUnverified = m.unverifiedDocs || [];
                            // Item 12: In Group Loan, if either member OR guarantor has uploaded PAN, PAN condition is satisfied
                            const hasMemberPan = Boolean(m.pan || m.panPhoto);
                            const hasGuarantorPan = Boolean(m.guarantor?.pan || m.guarantor?.panPhoto);
                            if (hasMemberPan || hasGuarantorPan) {
                              displayedUnverified = displayedUnverified.filter((u) => u.key !== 'panPhoto' && u.key !== 'guarantor.panPhoto');
                            }
                            if (!displayedUnverified.length) return null;
                            return (
                              <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                {displayedUnverified.map((u) => (
                                  <span
                                    key={u.key}
                                    style={{
                                      fontSize: '0.68rem',
                                      padding: '1px 6px',
                                      background: u.status === 'rejected' ? '#fee2e2' : '#fef3c7',
                                      color: u.status === 'rejected' ? '#991b1b' : '#92400e',
                                      borderRadius: 4,
                                      fontWeight: 700,
                                    }}
                                  >
                                    {u.status === 'rejected' ? '❌' : '⏳'} {u.label} ({u.status === 'rejected' ? 'Rejected' : 'KYC Pending'})
                                  </span>
                                ))}
                              </div>
                            );
                          })()}

                          {/* Why the member cannot get a loan yet: the same lines as the software (details, guarantor, nominee, KYC) */}
                          {!isBlocked && issueList.some((line) => !line.startsWith('KYC Documents Unverified')) && (
                            <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
                              {issueList.filter((line) => !line.startsWith('KYC Documents Unverified')).map((line) => (
                                <div key={line} style={{ fontSize: '0.68rem', color: '#b91c1c', fontWeight: 600, lineHeight: 1.35 }}>{line}</div>
                              ))}
                            </div>
                          )}

                          {isChosen && !disabled && (
                            <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed var(--emp-border)' }}>
                              {/* Loan Scheme per Eligible Member (Point 9.2) */}
                              <div style={{ marginBottom: 8 }}>
                                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--emp-text)', display: 'block', marginBottom: 3 }}>
                                  Loan Scheme for {m.name} *
                                </label>
                                <select
                                  className="emp-input"
                                  style={{ width: '100%', fontSize: '0.76rem', padding: '5px 8px' }}
                                  value={memberSchemes[mid] || form.schemeId || ''}
                                  onChange={(ev) => setMemberSchemes((ms) => ({ ...ms, [mid]: ev.target.value }))}
                                >
                                  <option value="">Select Member Scheme</option>
                                  {availableSchemes.map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {s.name} ({schemeModeLabel(s)}) — {s.roiMin ?? s.roiMax ?? 24}% p.a.
                                    </option>
                                  ))}
                                </select>
                                {errors[`ms_${mid}`] && (
                                  <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600, marginTop: 2 }}>{errors[`ms_${mid}`]}</div>
                                )}
                              </div>

                              {/* Loan amount of this member */}
                              <div style={{ marginBottom: 8 }}>
                                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--emp-text)', display: 'block', marginBottom: 3 }}>
                                  Loan Amount for {m.name} (₹) *
                                </label>
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  className="emp-input"
                                  style={{ width: '100%', fontSize: '0.8rem', padding: '6px 8px', fontWeight: 700 }}
                                  value={amountOf(mid)}
                                  onChange={(ev) => setMemberAmounts((ma) => ({ ...ma, [mid]: ev.target.value.replace(/[^\d.]/g, '') }))}
                                />
                                {errors[`ma_${mid}`] && (
                                  <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600, marginTop: 2 }}>{errors[`ma_${mid}`]}</div>
                                )}
                              </div>

                              {/* EMI calculation and net cash in hand of this member */}
                              <MemberCalc state={memberPreviews[mid]} />

                              {/* Mobile OTP Verification Warning (Point 9.6) */}
                              {m.mobileVerified === false && (
                                <div style={{ background: '#fee2e2', color: '#991b1b', padding: '4px 8px', borderRadius: 6, fontSize: '0.72rem', fontWeight: 600, marginBottom: 8 }}>
                                  ⚠️ Member mobile is not verified via OTP. Phone OTP must be verified before requisition!
                                </div>
                              )}
                              {errors[`mv_${mid}`] && (
                                <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600, marginBottom: 6 }}>{errors[`mv_${mid}`]}</div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  )}
                </div>
              )}

              {/* Group TopUp Section */}
              {groupDetail?.group?.members && (
                <div style={{ marginTop: 12 }}>
                  <GroupTopUpSection
                    members={groupDetail.group.members}
                    stock={stock}
                    onDone={() => handlePickGroup(pickedGroup)}
                  />
                </div>
              )}
            </div>
          ) : (
            /* NON-GROUP (PERSONAL / BUSINESS / PRODUCT) BORROWER SEARCH & AUTO-FILLED CARD */
            <div className="emp-card" style={{ marginBottom: 12 }}>
              <h3 style={{ fontSize: '0.95rem', fontWeight: 800, margin: '0 0 10px 0', color: 'var(--emp-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon name="customer" size={16} />
                <span>3. Select Borrower Member</span>
              </h3>

              {!pickedBorrower ? (
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                    Search Member by Code, Name, or Mobile *
                  </label>
                  <div style={{ position: 'relative' }}>
                    <input
                      type="text"
                      className="emp-input"
                      placeholder="Type e.g. M001001 or 9876543210..."
                      value={borrowerSearch}
                      onChange={(e) => setBorrowerSearch(e.target.value)}
                    />
                    {searchingBorrower && (
                      <div style={{ position: 'absolute', right: 10, top: 10, fontSize: '0.75rem', color: '#64748b' }}>Searching…</div>
                    )}
                  </div>

                  {borrowerCandidates.length > 0 && (
                    <div style={{ background: '#fff', border: '1px solid var(--emp-border)', borderRadius: 8, marginTop: 4, maxHeight: 180, overflowY: 'auto', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.1)' }}>
                      {borrowerCandidates.map((c) => (
                        <button
                          key={c.id || c.code}
                          type="button"
                          onClick={() => handlePickBorrower(c)}
                          style={{
                            width: '100%',
                            textAlign: 'left',
                            padding: '8px 12px',
                            borderBottom: '1px solid #f1f5f9',
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer',
                            display: 'flex',
                            justifyContent: 'space-between',
                          }}
                        >
                          <div><strong>{c.code}</strong> — {c.name}</div>
                          <div style={{ color: '#64748b', fontSize: '0.75rem' }}>{c.mobile}</div>
                        </button>
                      ))}
                    </div>
                  )}
                  {errors.borrower && <div style={{ fontSize: '0.72rem', color: '#dc2626', marginTop: 4, fontWeight: 700 }}>{errors.borrower}</div>}
                </div>
              ) : (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <span style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--emp-text)' }}>
                      Selected Borrower: <strong>{pickedBorrower.code} — {pickedBorrower.name}</strong>
                    </span>
                    <button
                      type="button"
                      className="emp-btn-secondary"
                      style={{ padding: '2px 8px', fontSize: '0.72rem' }}
                      onClick={() => {
                        setPickedBorrower(null);
                        setBorrowerDetail(null);
                      }}
                    >
                      Change
                    </button>
                  </div>

                  {/* Point 13.1: Explicit Unverified / Missing KYC Document List */}
                  {borrowerDetail?.unverifiedDocs?.length > 0 && (
                    <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '10px 12px', marginBottom: 10 }}>
                      <div style={{ fontSize: '0.8rem', fontWeight: 800, color: '#991b1b', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                        <Icon name="alert" size={15} />
                        <span>Unverified / Missing KYC Documents:</span>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {borrowerDetail.unverifiedDocs.map((doc) => (
                          <span
                            key={doc.key}
                            style={{
                              background: doc.status === 'rejected' ? '#fee2e2' : '#fef3c7',
                              color: doc.status === 'rejected' ? '#991b1b' : '#92400e',
                              border: `1px solid ${doc.status === 'rejected' ? '#f87171' : '#fcd34d'}`,
                              borderRadius: 4,
                              padding: '3px 8px',
                              fontSize: '0.74rem',
                              fontWeight: 700,
                            }}
                          >
                            {doc.status === 'rejected' ? '❌ ' : '⏳ '}{doc.label} ({doc.status === 'rejected' ? 'Rejected' : 'Pending KYC Review'})
                          </span>
                        ))}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#b91c1c', marginTop: 6, fontWeight: 600 }}>
                        All documents must be approved under KYC Review before loan requisition can be submitted.
                      </div>
                    </div>
                  )}

                  {/* Point 13.5: Active Running Loans Display */}
                  {borrowerDetail?.borrower?.activeLoans?.length > 0 && (
                    <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '10px 12px', marginBottom: 10 }}>
                      <div style={{ fontSize: '0.8rem', fontWeight: 800, color: '#92400e', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                        <Icon name="alert" size={15} />
                        <span>Currently Active Running Loans for {borrowerDetail.borrower.name}:</span>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {borrowerDetail.borrower.activeLoans.map((l) => (
                          <span
                            key={l.id || l.formId}
                            style={{
                              background: '#fef3c7',
                              color: '#78350f',
                              border: '1px solid #fbbf24',
                              borderRadius: 4,
                              padding: '3px 8px',
                              fontSize: '0.74rem',
                              fontWeight: 700,
                            }}
                          >
                            {cap(l.kind || l.loanType)}: {l.schemeName || 'Loan'} ({l.formId}) — {inr(l.amount)}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {borrowerDetail?.issues?.length > 0 && (
                    <div style={{ background: '#fef3c7', border: '1px solid #f59e0b', color: '#92400e', padding: '8px 10px', borderRadius: 6, fontSize: '0.75rem', marginBottom: 8, fontWeight: 600 }}>
                      ⚠️ {borrowerDetail.issues.join(' • ')}
                    </div>
                  )}

                  {errors.borrowerDocs && (
                    <div style={{ background: '#fef2f2', border: '1px solid #ef4444', color: '#b91c1c', padding: '8px 10px', borderRadius: 6, fontSize: '0.75rem', marginBottom: 8, fontWeight: 700 }}>
                      ❌ {errors.borrowerDocs}
                    </div>
                  )}

                  {borrowerDetail?.borrower && (
                    <div style={{ background: '#f8fafc', border: '1px solid var(--emp-border)', borderRadius: 8, padding: 10 }}>
                      <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#0f172a', marginBottom: 6 }}>
                        Borrower Details (Filled Automatically):
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 12px', fontSize: '0.74rem' }}>
                        <div><span style={{ color: '#64748b' }}>Code:</span> <strong>{borrowerDetail.borrower.code}</strong></div>
                        <div><span style={{ color: '#64748b' }}>Name:</span> <strong>{borrowerDetail.borrower.name}</strong></div>
                        <div><span style={{ color: '#64748b' }}>DOB:</span> {borrowerDetail.borrower.dob || '—'}</div>
                        <div><span style={{ color: '#64748b' }}>Age:</span> {borrowerDetail.borrower.age ? `${borrowerDetail.borrower.age} yrs` : '—'}</div>
                        <div><span style={{ color: '#64748b' }}>Gender:</span> {cap(borrowerDetail.borrower.gender || 'Female')}</div>
                        <div><span style={{ color: '#64748b' }}>Mobile:</span> {borrowerDetail.borrower.mobile || '—'}</div>
                        <div><span style={{ color: '#64748b' }}>Guarantor:</span> {borrowerDetail.borrower.guarantorName || '—'}</div>
                        <div><span style={{ color: '#64748b' }}>Prev Loan:</span> {inr(borrowerDetail.borrower.previousLoanAmount)}</div>
                        <div style={{ gridColumn: 'span 2' }}>
                          <span style={{ color: '#64748b' }}>Civil Score:</span> <strong>{borrowerDetail.borrower.civilCheck ? `${borrowerDetail.borrower.civilCheck.score} (${borrowerDetail.borrower.civilCheck.bureau}, ${borrowerDetail.borrower.civilCheck.reportDate})` : 'No civil check on record'}</strong>
                        </div>
                        <div style={{ gridColumn: 'span 2' }}>
                          <span style={{ color: '#64748b' }}>Address:</span> {borrowerDetail.borrower.address || '—'} ({borrowerDetail.borrower.district || ''}, {borrowerDetail.borrower.state || ''} - {borrowerDetail.borrower.pincode || ''})
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Personal & Product Loan: Mobile OTP + Aadhaar Link OTP + Visit Type + 2 Home/Business Photos + 1 Staff Selfie (Point 10) */}
                  {(isPersonal || isProduct) && (
                    <div style={{ borderTop: '1px solid var(--emp-border)', paddingTop: 10, marginTop: 12 }}>
                      <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--emp-text)', marginBottom: 8 }}>
                        Mobile OTP &amp; Visit Verification *
                      </div>
                      <div style={{ marginBottom: 10 }}>
                        <BorrowerOtpBox
                          memberId={pickedBorrower.id || pickedBorrower._id}
                          verified={Boolean(otpChallengeId)}
                          onVerified={(id) => {
                            setOtpChallengeId(id);
                            setErrors((er) => ({ ...er, borrowerMobile: undefined }));
                          }}
                          onReset={() => setOtpChallengeId('')}
                        />
                        {errors.borrowerMobile && (
                          <div style={{ fontSize: '0.72rem', color: '#dc2626', fontWeight: 600, marginTop: 4 }}>{errors.borrowerMobile}</div>
                        )}
                      </div>
                      {isPersonal && (
                        <div style={{ marginBottom: 10, padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid var(--emp-border)' }}>
                          <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 4 }}>
                            Aadhaar Link Mobile OTP (CGPey OKYC) <span style={{ color: '#dc2626' }}>*</span>
                          </div>
                          <InlineAadhaarOkyc
                            memberId={pickedBorrower.id || pickedBorrower._id}
                            alwaysShow
                            buttonLabel="Send Aadhaar OTP"
                            onVerified={(aData) => {
                              setOkycVerified(true);
                              setOkycData(aData);
                              setErrors((er) => ({ ...er, aadhaarOtp: undefined }));
                            }}
                          />
                          {errors.aadhaarOtp && (
                            <div style={{ fontSize: '0.72rem', color: '#dc2626', fontWeight: 600, marginTop: 4 }}>{errors.aadhaarOtp}</div>
                          )}
                        </div>
                      )}
                      <div style={{ marginBottom: 10 }}>
                        <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                          Visit Type <span style={{ color: '#dc2626' }}>*</span>
                        </label>
                        <select
                          className="emp-input"
                          value={visitType}
                          onChange={(e) => {
                            setVisitType(e.target.value);
                            setErrors((er) => ({ ...er, visitType: undefined }));
                          }}
                        >
                          <option value="">Select visit type</option>
                          <option value="customer_business">Customer Business</option>
                          <option value="customer_home">Customer Home Visit</option>
                        </select>
                        {errors.visitType && (
                          <div style={{ fontSize: '0.72rem', color: '#dc2626', fontWeight: 600, marginTop: 4 }}>{errors.visitType}</div>
                        )}
                      </div>
                      {[0, 1, 2].map((idx) => (
                        <EmpPhotoField
                          key={idx}
                          id={`visitPhoto_${idx + 1}`}
                          label={idx === 2 ? 'Staff Selfie Photo (with Home / Business)' : `Home / Business Photo ${idx + 1}`}
                          required
                          cameraOnly
                          value={visitPhotos[idx]}
                          error={idx === 0 ? errors.visitPhotos : undefined}
                          onChange={(v) => {
                            setVisitPhotos((prev) => prev.map((p, j) => (j === idx ? v : p)));
                            setErrors((er) => ({ ...er, visitPhotos: undefined }));
                          }}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Prompt when borrower is not selected yet */}
          {!isGroup && !pickedBorrower && (
            <div className="emp-card" style={{ textAlign: 'center', padding: '24px 16px', background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: 8, color: '#64748b', marginBottom: 12 }}>
              <div style={{ fontSize: '1.5rem', marginBottom: 6 }}>👆</div>
              <div style={{ fontSize: '0.85rem', fontWeight: 700, color: '#334155' }}>
                Please search and select a borrower member in Section 3 above
              </div>
              <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: 3 }}>
                Physical Application Form photos, guarantor details, active loans review, loan scheme and product options will appear here once a member is chosen.
              </div>
            </div>
          )}

          {/* SECTION 4: GUARANTOR INFORMATION (READ-ONLY DISPLAY WITH CHANGE BUTTON - Point 10 & 11) */}
          {!isGroup && pickedBorrower && (
            <div className="emp-card" style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <h3 style={{ fontSize: '0.95rem', fontWeight: 800, margin: 0, color: 'var(--emp-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Icon name="user" size={16} />
                  <span>4. Guarantor Information</span>
                </h3>
                <button
                  type="button"
                  className="emp-btn-primary"
                  style={{ padding: '5px 12px', fontSize: '0.75rem', fontWeight: 700 }}
                  onClick={() => {
                    const mCode = pickedBorrower?.code || borrowerDetail?.borrower?.code || '';
                    navigate(mCode ? `/employee/guarantor-nominee?member=${encodeURIComponent(mCode)}` : '/employee/guarantor-nominee');
                  }}
                >
                  🔄 Change / Manage Guarantor →
                </button>
              </div>

              {guarantor.name ? (
                <div style={{ background: '#f8fafc', border: '1px solid var(--emp-border)', borderRadius: 8, padding: 12 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 14px', fontSize: '0.78rem' }}>
                    <div><span style={{ color: '#64748b' }}>Guarantor Name:</span> <strong>{guarantor.name}</strong></div>
                    <div><span style={{ color: '#64748b' }}>Relation:</span> <strong>{guarantor.relation || '—'}</strong></div>
                    <div><span style={{ color: '#64748b' }}>Mobile:</span> <strong>{guarantor.mobile || '—'}</strong></div>
                    <div><span style={{ color: '#64748b' }}>Aadhaar:</span> <strong>{guarantor.aadhaar || verifStatus?.guarantor?.aadhaarMasked || '—'}</strong></div>
                    <div><span style={{ color: '#64748b' }}>PAN:</span> <strong>{guarantor.pan || verifStatus?.guarantor?.panNumber || gPanInput || 'Not on record'}</strong></div>
                  </div>
                  <div style={{ display: 'flex', gap: 12, marginTop: 10, alignItems: 'center' }}>
                    {guarantor.photo && (
                      <div style={{ textAlign: 'center' }}>
                        <img src={guarantor.photo} alt="Guarantor Photo (M)" style={{ width: 50, height: 50, objectFit: 'cover', borderRadius: 6, border: '1px solid #10b981' }} />
                        <div style={{ fontSize: '0.65rem', color: '#15803d', fontWeight: 700, marginTop: 2 }}>Photo (M) ✓</div>
                      </div>
                    )}
                    {guarantor.jointPhoto && (
                      <div style={{ textAlign: 'center' }}>
                        <img src={guarantor.jointPhoto} alt="Joint Photo (M)" style={{ width: 50, height: 50, objectFit: 'cover', borderRadius: 6, border: '1px solid #10b981' }} />
                        <div style={{ fontSize: '0.65rem', color: '#15803d', fontWeight: 700, marginTop: 2 }}>Joint Photo (M) ✓</div>
                      </div>
                    )}
                  </div>
                  <div style={{ marginTop: 8, fontSize: '0.72rem', color: '#16a34a', fontWeight: 600 }}>
                    ✓ Guarantor details are locked on this form. Use the change button above to update.
                  </div>
                </div>
              ) : (
                <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', padding: 12, borderRadius: 8, fontSize: '0.8rem' }}>
                  ⚠️ <strong>No Guarantor on record for this member.</strong> A guarantor is mandatory for loan approval. Please add a guarantor using the button above.
                </div>
              )}
              {errors['guarantor.name'] && <div style={{ fontSize: '0.72rem', color: '#dc2626', marginTop: 6, fontWeight: 700 }}>{errors['guarantor.name']}</div>}
            </div>
          )}

          {/* SECTION 5: BUSINESS / MSME SPECIFIC DETAILS */}
          {isBusiness && pickedBorrower && (
            <div className="emp-card" style={{ marginBottom: 12 }}>
              <h3 style={{ fontSize: '0.95rem', fontWeight: 800, margin: '0 0 10px 0', color: 'var(--emp-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon name="building" size={16} />
                <span>5. Business / MSME Details &amp; Verifications</span>
              </h3>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 10 }}>
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                    Loan Sub-Type *
                  </label>
                  <select
                    className="emp-input"
                    value={biz.loanType}
                    onChange={(e) => setBiz((z) => ({ ...z, loanType: e.target.value }))}
                  >
                    <option value="business">Business Loan</option>
                    <option value="msme">MSME Loan</option>
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                    Business Name *
                  </label>
                  <input
                    type="text"
                    className="emp-input"
                    value={biz.businessName}
                    onChange={(e) => setBiz((z) => ({ ...z, businessName: e.target.value }))}
                    placeholder="e.g. Ramesh Kirana Store"
                    required
                  />
                  {errors['business.name'] && <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600 }}>{errors['business.name']}</div>}
                </div>
              </div>

              {/* Live Verifications Table */}
              <div style={{ background: '#f8fafc', border: '1px solid var(--emp-border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0f172a', marginBottom: 6 }}>
                  Live KYC &amp; Verification Checks:
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: '0.75rem' }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>PAN Card Status:</span>
                      <span style={{ fontWeight: 700, color: verifStatus?.pan?.verified || bPanCheck.details ? '#16a34a' : '#b45309' }}>
                        {verifStatus?.pan?.verified ? `✓ Verified${verifStatus?.pan?.holderName ? ` — ${verifStatus.pan.holderName}` : ''}` : bPanCheck.details ? `✓ Verified${bPanCheck.details.fullName ? ` — ${bPanCheck.details.fullName}` : ''}` : verifStatus?.pan?.present ? '✓ Format Valid' : '⚠️ Missing'}
                      </span>
                    </div>
                    {!verifStatus?.pan?.present && (
                      <div style={{ marginTop: 6 }}>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input
                            className="emp-input"
                            maxLength={10}
                            placeholder="Enter Borrower 10-digit PAN"
                            value={bPanInput}
                            style={{ flex: 1 }}
                            onChange={(e) => {
                              setBPanInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10));
                              setBPanCheck({ busy: false, details: null, error: '' });
                            }}
                          />
                          {/^[A-Z]{5}\d{4}[A-Z]$/.test(bPanInput) && (
                            <button
                              type="button"
                              className="emp-btn-primary"
                              style={{ padding: '6px 10px', fontSize: '0.72rem', whiteSpace: 'nowrap' }}
                              disabled={bPanCheck.busy}
                              onClick={async () => {
                                setBPanCheck({ busy: true, details: null, error: '' });
                                try {
                                  const res = await api.verify.panDetailed(bPanInput);
                                  setBPanCheck({ busy: false, details: res?.data || res, error: '' });
                                } catch (err) {
                                  setBPanCheck({ busy: false, details: null, error: err.message || 'PAN verification failed' });
                                }
                              }}
                            >
                              {bPanCheck.busy ? 'Checking…' : bPanCheck.details ? '✓ Verified' : 'Verify PAN'}
                            </button>
                          )}
                        </div>
                        {bPanCheck.error && <div style={{ color: '#dc2626', marginTop: 4 }}>{bPanCheck.error}</div>}
                        {bPanCheck.details && <PanDetailsCard details={bPanCheck.details} />}
                      </div>
                    )}
                    {verifStatus?.pan?.details && !verifStatus.pan.details.error && <PanDetailsCard details={verifStatus.pan.details} />}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>Aadhaar Number:</span>
                    <span style={{ fontWeight: 700 }}>{verifStatus?.aadhaar?.masked || 'XXXX XXXX 1234'}</span>
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>Aadhaar Link OTP (CGPey OKYC):</div>
                    <InlineAadhaarOkyc
                      memberId={pickedBorrower?.id || pickedBorrower?._id}
                      alwaysShow
                      buttonLabel="Verify Aadhaar OTP"
                      onVerified={(aData) => {
                        setOkycVerified(true);
                        setOkycData(aData);
                        setErrors((er) => ({ ...er, 'business.otp': undefined }));
                      }}
                    />
                  </div>
                  <div style={{ borderTop: '1px dashed #cbd5e1', paddingTop: 8 }}>
                    <div style={{ fontWeight: 700, marginBottom: 6, color: '#0f172a' }}>Guarantor Aadhaar &amp; PAN Verification:</div>
                    <div style={{ marginBottom: 8 }}>
                      <label style={{ fontSize: '0.72rem', fontWeight: 600, display: 'block', marginBottom: 4 }}>Guarantor Aadhaar Number &amp; OTP</label>
                      <input
                        className="emp-input"
                        inputMode="numeric"
                        maxLength={12}
                        placeholder="12-digit Guarantor Aadhaar"
                        value={gAadhaarInput || (/^\d{12}$/.test(guarantor.aadhaar || '') ? guarantor.aadhaar : '')}
                        onChange={(e) => setGAadhaarInput(e.target.value.replace(/\D/g, '').slice(0, 12))}
                      />
                      {verifStatus?.guarantor?.aadhaarVerified ? (
                        <div style={{ marginTop: 6 }}>
                          <span style={{ color: '#16a34a', fontWeight: 700 }}>✓ Guarantor Aadhaar Verified ({verifStatus.guarantor.aadhaarMasked})</span>
                          {verifStatus.guarantor.aadhaarDetails && <AadhaarOkycCard data={verifStatus.guarantor.aadhaarDetails} title="Guarantor Aadhaar OKYC" />}
                        </div>
                      ) : (
                        <div style={{ marginTop: 6 }}>
                          <InlineAadhaarOkyc
                            aadhaarNumber={gAadhaarInput || (/^\d{12}$/.test(guarantor.aadhaar || '') ? guarantor.aadhaar : '')}
                            alwaysShow
                            buttonLabel="Send Guarantor Aadhaar OTP"
                            onVerified={(aData) => {
                              setGOkycVerified(true);
                              setGOkycData(aData);
                            }}
                          />
                        </div>
                      )}
                    </div>
                    <div>
                      <label style={{ fontSize: '0.72rem', fontWeight: 600, display: 'block', marginBottom: 4 }}>Guarantor PAN Number</label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          className="emp-input"
                          maxLength={10}
                          placeholder="10-digit Guarantor PAN"
                          value={gPanInput}
                          style={{ flex: 1 }}
                          onChange={(e) => {
                            setGPanInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10));
                            setGPanCheck({ busy: false, details: null, error: '' });
                          }}
                        />
                        {/^[A-Z]{5}\d{4}[A-Z]$/.test(gPanInput) && (
                          <button
                            type="button"
                            className="emp-btn-primary"
                            style={{ padding: '6px 10px', fontSize: '0.72rem', whiteSpace: 'nowrap' }}
                            disabled={gPanCheck.busy}
                            onClick={async () => {
                              setGPanCheck({ busy: true, details: null, error: '' });
                              try {
                                const res = await api.verify.panDetailed(gPanInput);
                                setGPanCheck({ busy: false, details: res?.data || res, error: '' });
                              } catch (err) {
                                setGPanCheck({ busy: false, details: null, error: err.message || 'PAN verification failed' });
                              }
                            }}
                          >
                            {gPanCheck.busy ? 'Checking…' : gPanCheck.details ? '✓ Verified' : 'Verify PAN'}
                          </button>
                        )}
                      </div>
                      {gPanCheck.error && <div style={{ color: '#dc2626', marginTop: 4 }}>{gPanCheck.error}</div>}
                      {gPanCheck.details && <PanDetailsCard details={gPanCheck.details} title="Guarantor PAN Detailed" />}
                    </div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    <span>Registered Mobile OTP (Fallback):</span>
                    <BorrowerOtpBox
                      memberId={pickedBorrower?.id || pickedBorrower?._id}
                      verified={Boolean(otpChallengeId)}
                      onVerified={setOtpChallengeId}
                      onReset={() => setOtpChallengeId('')}
                    />
                  </div>
                </div>
              </div>

              {/* GST and Udyam Numbers */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 10 }}>
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                    15-Digit GST Number *
                  </label>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      type="text"
                      maxLength={15}
                      className="emp-input"
                      value={biz.gstNumber}
                      onChange={(e) => { setBiz((z) => ({ ...z, gstNumber: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15) })); setGstInfo(null); }}
                      placeholder="27ABCDE1234F1Z5"
                      style={{ flex: 1, textTransform: 'uppercase' }}
                    />
                    {biz.gstNumber.length === 15 && (
                      <button
                        type="button"
                        className="emp-btn-primary"
                        style={{ padding: '6px 10px', fontSize: '0.72rem', whiteSpace: 'nowrap' }}
                        disabled={gstBusy}
                        onClick={() => verifyGstNumber(biz.gstNumber)}
                      >
                        {gstBusy ? 'Checking…' : gstInfo?.ok ? '✓ Verified' : 'Verify GST'}
                      </button>
                    )}
                  </div>
                  {gstInfo?.ok && <div style={{ fontSize: '0.7rem', color: '#16a34a', fontWeight: 600, marginTop: 4 }}>✓ Valid GST ({gstInfo.gstStatus || 'Active'}, State {gstInfo.stateCode}){gstInfo.businessName ? ` — ${gstInfo.businessName}` : ''}</div>}
                  {gstInfo?.ok === false && <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600, marginTop: 4 }}>{gstInfo.message || 'Invalid GST number'}</div>}
                  {gstInfo?.ok && <GstDetailsCard details={gstInfo.details || gstInfo} />}
                  {errors['business.gst'] && <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600 }}>{errors['business.gst']}</div>}
                </div>
                {['msme', 'business'].includes(biz.loanType) && (
                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                      Udyam Registration Number *
                    </label>
                    <input
                      type="text"
                      className="emp-input"
                      value={biz.udgamNumber}
                      onChange={(e) => setBiz((z) => ({ ...z, udgamNumber: e.target.value.toUpperCase() }))}
                      placeholder="UDYAM-XX-00-0000000"
                      style={{ textTransform: 'uppercase' }}
                    />
                    {errors['business.udgam'] && <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600 }}>{errors['business.udgam']}</div>}
                  </div>
                )}
              </div>

              {/* 3 Shop Photos */}
              <div style={{ marginBottom: 10 }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--emp-text)', display: 'block', marginBottom: 6 }}>
                  Shop / Work Photos (3 Required: Shop 1, Shop 2, Staff + Shop) *
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8 }}>
                  <EmpPhotoField
                    id="shopPhoto1"
                    label="Shop Photo 1"
                    required
                    cameraOnly
                    value={biz.shopPhotos[0]}
                    onChange={(v) => setBiz((z) => ({ ...z, shopPhotos: [v, z.shopPhotos[1], z.shopPhotos[2]] }))}
                  />
                  <EmpPhotoField
                    id="shopPhoto2"
                    label="Shop Photo 2"
                    required
                    cameraOnly
                    value={biz.shopPhotos[1]}
                    onChange={(v) => setBiz((z) => ({ ...z, shopPhotos: [z.shopPhotos[0], v, z.shopPhotos[2]] }))}
                  />
                  <EmpPhotoField
                    id="staffShopPhoto"
                    label="Staff + Shop"
                    required
                    cameraOnly
                    value={biz.shopPhotos[2]}
                    onChange={(v) => setBiz((z) => ({ ...z, shopPhotos: [z.shopPhotos[0], z.shopPhotos[1], v] }))}
                  />
                  <EmpPhotoField
                    id="shopOwnerPhoto"
                    label="Shop + Owner Photo"
                    required
                    cameraOnly
                    value={biz.shopOwnerPhoto}
                    error={errors['business.shopOwnerPhoto']}
                    onChange={(v) => setBiz((z) => ({ ...z, shopOwnerPhoto: v }))}
                  />
                </div>
                {errors['business.photos'] && <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600 }}>{errors['business.photos']}</div>}
              </div>

              {/* Uploads: Bank Statement, ITR, Agreement (3-year old), Udyam */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                <EmpDocumentField
                  id="bankStatement"
                  label="Bank Statement"
                  required
                  value={biz.bankStatement}
                  name={biz.bankStatementName}
                  error={errors['business.bank']}
                  onChange={(v, n) => setBiz((z) => ({ ...z, bankStatement: v, bankStatementName: n }))}
                />
                <EmpDocumentField
                  id="itr"
                  label="ITR (Income Tax Return)"
                  value={biz.itr}
                  name={biz.itrName}
                  onChange={(v, n) => setBiz((z) => ({ ...z, itr: v, itrName: n }))}
                />
                <EmpDocumentField
                  id="agreement"
                  label="3-Year Business Agreement"
                  required
                  value={biz.agreement}
                  name={biz.agreementName}
                  error={errors['business.agreement']}
                  onChange={(v, n) => setBiz((z) => ({ ...z, agreement: v, agreementName: n }))}
                />
                <EmpDocumentField
                  id="udyamCert"
                  label="Udyam Certificate"
                  required={biz.loanType === 'msme'}
                  value={biz.udyamCertificate}
                  name={biz.udyamCertificateName}
                  error={errors['business.udyamCert']}
                  onChange={(v, n) => setBiz((z) => ({ ...z, udyamCertificate: v, udyamCertificateName: n }))}
                />
              </div>

              {/* Voter Card & Guarantor Verification Photos (Mandatory for Business / MSME) */}
              <div style={{ borderTop: '1px solid var(--emp-border)', paddingTop: 10, marginTop: 12 }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--emp-text)', marginBottom: 8 }}>
                  Voter Card &amp; Guarantor Verification Photos *
                </div>
                <div style={{ marginBottom: 10 }}>
                  <label style={{ fontSize: '0.78rem', fontWeight: 600, display: 'block', marginBottom: 4 }}>
                    Voter Card Number (Optional)
                  </label>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      className="emp-input"
                      style={{ flex: 1 }}
                      value={biz.voterCardNumber}
                      placeholder="Enter Voter Card number"
                      onChange={(e) => {
                        setBiz((z) => ({ ...z, voterCardNumber: e.target.value.toUpperCase() }));
                        setVoterCheck({ busy: false, details: null, error: '' });
                      }}
                    />
                    {biz.voterCardNumber.trim().length >= 6 && (
                      <button
                        type="button"
                        className="emp-btn-primary"
                        style={{ padding: '6px 10px', fontSize: '0.72rem', whiteSpace: 'nowrap' }}
                        disabled={voterCheck.busy}
                        onClick={async () => {
                          setVoterCheck({ busy: true, details: null, error: '' });
                          try {
                            const res = await api.verify.voterId(biz.voterCardNumber.trim().toUpperCase());
                            setVoterCheck({ busy: false, details: res?.data || res, error: '' });
                          } catch (err) {
                            setVoterCheck({ busy: false, details: null, error: err.message || 'Voter ID verification failed' });
                          }
                        }}
                      >
                        {voterCheck.busy ? 'Checking…' : voterCheck.details ? '✓ Verified' : 'Verify Voter'}
                      </button>
                    )}
                  </div>
                  <VoterDetailsCard details={voterCheck.details} busy={voterCheck.busy} error={voterCheck.error} />
                  {errors['business.voterCardNumber'] && <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600 }}>{errors['business.voterCardNumber']}</div>}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
                  <EmpPhotoField
                    id="voterCardPhoto"
                    label="Voter Card Photo (Optional)"
                    cameraOnly
                    value={biz.voterCardPhoto}
                    error={errors['business.voterCardPhoto']}
                    onChange={(v) => setBiz((z) => ({ ...z, voterCardPhoto: v }))}
                  />
                  <EmpPhotoField
                    id="guarantorBizHome1"
                    label="Guarantor Shop / Home 1"
                    required
                    cameraOnly
                    value={biz.guarantorBusinessHomePhotos[0]}
                    error={errors['business.guarantorBusinessHomePhotos']}
                    onChange={(v) => setBiz((z) => ({ ...z, guarantorBusinessHomePhotos: [v, z.guarantorBusinessHomePhotos[1]] }))}
                  />
                  <EmpPhotoField
                    id="guarantorBizHome2"
                    label="Guarantor Shop / Home 2"
                    required
                    cameraOnly
                    value={biz.guarantorBusinessHomePhotos[1]}
                    onChange={(v) => setBiz((z) => ({ ...z, guarantorBusinessHomePhotos: [z.guarantorBusinessHomePhotos[0], v] }))}
                  />
                  <EmpPhotoField
                    id="guarantorStandingPhoto"
                    label="Guarantor Standing Photo"
                    required
                    cameraOnly
                    value={biz.guarantorStandingPhoto}
                    error={errors['business.guarantorStandingPhoto']}
                    onChange={(v) => setBiz((z) => ({ ...z, guarantorStandingPhoto: v }))}
                  />
                  <EmpPhotoField
                    id="guarantorStaffSelfie"
                    label="Staff Selfie (Guarantor)"
                    required
                    cameraOnly
                    value={biz.guarantorStaffSelfie}
                    error={errors['business.guarantorStaffSelfie']}
                    onChange={(v) => setBiz((z) => ({ ...z, guarantorStaffSelfie: v }))}
                  />
                </div>
              </div>
            </div>
          )}

          {/* SECTIONS 6, 7 & 8: SCHEME, PRODUCT, PREVIEW & SUBMIT (Enabled only after Group / Borrower selection - Point 12 & 13) */}
          {((isGroup ? pickedGroup : pickedBorrower)) && (
            <>
              {/* SECTION 6: LOAN AMOUNT & SCHEME (the scheme details and the term / installments / rate fields stay hidden, per the earlier request) */}
          <div className="emp-card" style={{ marginBottom: 12 }}>
            <h3 style={{ fontSize: '0.95rem', fontWeight: 800, margin: '0 0 10px 0', color: 'var(--emp-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Icon name="check" size={16} />
              <span>{isProduct ? '6. Product Loan Scheme' : '6. Loan Amount'}</span>
            </h3>

            {!isGroup ? (
              <div style={{ marginBottom: 10 }}>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                  Select Loan Scheme *
                </label>
                <select
                  className="emp-input"
                  value={form.schemeId}
                  onChange={(e) => handleSchemeChange(e.target.value)}
                  required
                >
                  <option value="">Select Scheme</option>
                  {availableSchemes.map((s) => (
                    <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                  ))}
                </select>
                {errors.schemeId && <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600 }}>{errors.schemeId}</div>}
              </div>
            ) : chosenMemberIds.length === 0 ? (
              <div style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', padding: '10px 14px', borderRadius: 6, fontSize: '0.78rem', marginBottom: 12 }}>
                ⚠️ कृपया ऊपर दिए गए ग्रुप सदस्यों में से कम से कम 1 सदस्य को टिक करें ताकि उनकी स्कीम और लोन राशि सेट की जा सके।
              </div>
            ) : (
              <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#166534', padding: '8px 12px', borderRadius: 6, fontSize: '0.78rem', marginBottom: 12 }}>
                ✓ Loan schemes are selected individually per member in their cards above (Point 9.4).
              </div>
            )}

            {/* Scheme Specs Badge Card */}
            {scheme && (
              <div style={{ background: '#f8fafc', border: '1px solid var(--emp-border)', borderRadius: 8, padding: 10, marginBottom: 12, display: 'none' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 12px', fontSize: '0.74rem' }}>
                  <div><span style={{ color: '#64748b' }}>Amount:</span> <strong>{inr(scheme.amountMin)} – {inr(scheme.amountMax)}</strong></div>
                  <div><span style={{ color: '#64748b' }}>Term:</span> <strong>{scheme.termMin} – {scheme.termMax} {scheme.termUnit}</strong></div>
                  <div><span style={{ color: '#64748b' }}>Interest ROI:</span> <strong>{scheme.roiMin}% – {scheme.roiMax}% p.a.</strong></div>
                  <div><span style={{ color: '#64748b' }}>Age Range:</span> {scheme.ageMin} – {scheme.ageMax} yrs</div>
                  <div><span style={{ color: '#64748b' }}>Modes:</span> {normalizeModes(scheme.modes).map((m) => m.label).join(', ') || 'Weekly'}</div>
                  <div><span style={{ color: '#64748b' }}>Security Deposit:</span> {scheme.securityType === 'none' ? 'None' : `${scheme.securityPercent || 5}%`}</div>
                  {(scheme.minCivilScore || scheme.cibilMin) && (
                    <div><span style={{ color: '#64748b' }}>Min CIBIL:</span> <strong style={{ color: '#dc2626' }}>{scheme.minCivilScore || scheme.cibilMin}</strong></div>
                  )}
                </div>
              </div>
            )}

            {/* SECTION 7 FOR PRODUCT LOAN: STOCK PRODUCT SELECTION (After Scheme is Selected - Point 12) */}
            {isProduct && (
              <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: 12, marginBottom: 12 }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#166534', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                  <Icon name="product" size={16} />
                  <span>Stock Product Selection (Pull-up Loan Amount) *</span>
                </div>

                {!form.schemeId ? (
                  <div style={{ fontSize: '0.76rem', color: '#b45309', background: '#fef3c7', padding: '8px 10px', borderRadius: 6, fontWeight: 600 }}>
                    ⚠️ Please select a Product Loan Scheme above first before choosing a stock product.
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10, marginBottom: 8 }}>
                      <div>
                        <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                          Select Stock Product from Branch Stock *
                        </label>
                        <select
                          className="emp-input"
                          value={prod.id}
                          onChange={(e) => {
                            const pid = e.target.value;
                            setProd((p) => ({ ...p, id: pid }));
                            const chosen = stock.find((x) => x.id === pid);
                            if (chosen) {
                              const q = Math.max(1, Number(prod.qty) || 1);
                              setForm((f) => ({ ...f, amount: String(Math.round(chosen.unitPrice * q)) }));
                            }
                          }}
                          required
                        >
                          <option value="">Select Product ({stock.length} available)</option>
                          {stock.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.code} — {p.name} ({inr(p.unitPrice)}) · {p.stockQty} in stock
                            </option>
                          ))}
                        </select>
                        {errors.stockProduct && <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600, marginTop: 2 }}>{errors.stockProduct}</div>}
                      </div>
                      <div>
                        <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                          Units / Qty *
                        </label>
                        <input
                          type="number"
                          min="1"
                          className="emp-input"
                          value={prod.qty}
                          onChange={(e) => {
                            const q = Math.max(1, Number(e.target.value) || 1);
                            setProd((p) => ({ ...p, qty: e.target.value }));
                            if (product) {
                              setForm((f) => ({ ...f, amount: String(Math.round(product.unitPrice * q)) }));
                            }
                          }}
                        />
                      </div>
                    </div>

                    {product && (
                      <div style={{ background: '#fff', border: '1px solid #86efac', padding: 8, borderRadius: 6, fontSize: '0.78rem', fontWeight: 700, color: '#166534', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span>✓ Value of Goods: {inr(product.unitPrice)} × {productQtyNum} unit(s)</span>
                        <span style={{ fontSize: '0.85rem', color: 'var(--emp-primary)', fontWeight: 800 }}>Auto Loan Amount: {inr(product.unitPrice * productQtyNum)}</span>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Form Inputs: Amount, Repayment Mode, Term, Installments, Interest Rate */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
              <div style={isGroup ? { display: 'none' } : undefined}>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                  {isGroup ? 'Amount per Member (₹) *' : 'Request Amount (₹) *'}
                </label>
                <input
                  type="text"
                  className="emp-input"
                  value={form.amount}
                  disabled={isProduct}
                  onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') }))}
                  required={!isGroup}
                  style={isProduct ? { background: '#f8fafc', fontWeight: 800, color: 'var(--emp-primary)' } : undefined}
                />
                {isProduct && product && (
                  <div style={{ fontSize: '0.72rem', color: '#16a34a', fontWeight: 600, marginTop: 2 }}>
                    ✓ Auto-calculated from selected product: {inr(form.amount)}
                  </div>
                )}
                {errors.amount && <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600 }}>{errors.amount}</div>}
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                  Repayment Mode * {isGroup && <span style={{ color: '#64748b', fontSize: '0.72rem', fontWeight: 500 }}>({cap(groupMeetingType || 'Weekly')} Group)</span>}
                </label>
                {isGroup ? (
                  <input
                    type="text"
                    className="emp-input"
                    readOnly
                    value={cap(groupMeetingType || form.mode || 'weekly')}
                    style={{ background: '#f1f5f9', cursor: 'not-allowed', fontWeight: 700, color: 'var(--emp-text)' }}
                  />
                ) : (
                  <select
                    className="emp-input"
                    value={form.mode}
                    onChange={(e) => setForm((f) => ({ ...f, mode: e.target.value }))}
                  >
                    {normalizeModes(scheme?.modes).length > 0 ? (
                      normalizeModes(scheme.modes).map((m) => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))
                    ) : (
                      <>
                        <option value="weekly">Weekly</option>
                        <option value="daily">Daily</option>
                        <option value="monthly">Monthly</option>
                      </>
                    )}
                  </select>
                )}
              </div>
            </div>

            <div style={{ display: 'none', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                  Term ({scheme?.termUnit || 'weeks'}) *
                </label>
                <input
                  type="number"
                  className="emp-input"
                  value={form.term}
                  onChange={(e) => setForm((f) => ({ ...f, term: e.target.value }))}
                />
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                  Installments
                </label>
                <input
                  className="emp-input"
                  value={`${installments} inst.`}
                  disabled
                  style={{ background: '#f8fafc', color: '#64748b' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                  Rate (% p.a.) *
                </label>
                <input
                  type="text"
                  className="emp-input"
                  value={form.rate}
                  onChange={(e) => setForm((f) => ({ ...f, rate: e.target.value.replace(/[^\d.]/g, '') }))}
                />
              </div>
            </div>

            {/* CIBIL Score Requirement Box (Point 11 & 13.2) */}
            {(scheme?.minCivilScore > 0 || scheme?.cibilMin > 0 || scheme?.civilRequired || scheme?.checkCibil || isBusiness) && (
              <div style={{ marginTop: 10, background: '#f8fafc', padding: 12, borderRadius: 8, border: '1px solid var(--emp-border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <label style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--emp-text)' }}>
                    CIBIL Score * {(scheme?.minCivilScore || scheme?.cibilMin) ? `(Minimum Required: ${scheme.minCivilScore || scheme.cibilMin})` : '(Required)'}
                  </label>
                  {borrowerDetail?.borrower?.civilCheck?.score && (
                    <span style={{ fontSize: '0.72rem', color: '#16a34a', fontWeight: 600 }}>
                      Record Score: {borrowerDetail.borrower.civilCheck.score}
                    </span>
                  )}
                </div>
                {/* The score is read from the borrower's Civil Check record: it cannot be typed here */}
                <input
                  type="text"
                  className="emp-input"
                  placeholder="No CIBIL check on record"
                  value={form.civilScore || ''}
                  readOnly
                  aria-readonly="true"
                  tabIndex={-1}
                  style={{ background: '#f1f5f9', color: '#334155', fontWeight: 800, cursor: 'not-allowed' }}
                />
                {!form.civilScore && <div style={{ fontSize: '0.7rem', color: '#b45309', fontWeight: 600, marginTop: 4 }}>The CIBIL score comes from the borrower's Civil Check. No check is on record yet: complete the Civil Check first.</div>}
                {errors.civilScore && <div style={{ fontSize: '0.7rem', color: '#dc2626', fontWeight: 600, marginTop: 4 }}>{errors.civilScore}</div>}
              </div>
            )}
          </div>

          {!isGroup && previewError && !preview?.summary && (
            <div style={{ background: '#fee2e2', border: '1px solid #fca5a5', color: '#991b1b', padding: '10px 14px', borderRadius: 8, fontSize: '0.8rem', fontWeight: 600, marginBottom: 12 }}>
              ⚠️ Could not calculate the loan: {previewError}
            </div>
          )}

          {/* SECTION 8: REAL-TIME CALCULATIONS & BREAKDOWN TABLES */}
          {!isGroup && preview?.summary && (
            <div className="emp-card" style={{ marginBottom: 14 }}>
              <h3 style={{ fontSize: '0.95rem', fontWeight: 800, margin: '0 0 10px 0', color: 'var(--emp-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon name="calculator" size={16} />
                <span>EMI Calculation &amp; Net Disbursal in Hand</span>
              </h3>

              {/* EMI Banner */}
              <div style={{ background: 'linear-gradient(135deg, #1e3a8a, #2563eb)', color: '#fff', padding: '12px 14px', borderRadius: 8, marginBottom: 12 }}>
                <div style={{ fontSize: '0.78rem', opacity: 0.9 }}>Calculated Installment (EMI):</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, marginTop: 2 }}>
                  {inr(preview.summary.installmentAmount)}{isGroup ? ' / member' : ''} × {preview.summary.installments} installments
                  {amountsDiffer && <div style={{ fontSize: '0.7rem', fontWeight: 500, opacity: 0.9 }}>for the first selected member ({inr(refAmount)}); each member's EMI follows his own amount</div>}
                </div>
                <div style={{ fontSize: '0.8rem', opacity: 0.95, marginTop: 4 }}>
                  Total Payable: <strong>{inr(preview.summary.totalPayable)}</strong>
                  {isGroup && effCount > 1 && (
                    <span> · Group Total: <strong>{inr(groupTotal)}</strong> ({effCount} members)</span>
                  )}
                </div>
              </div>

              {/* Repayment Table */}
              <div style={{ marginBottom: 10 }}>
                <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--emp-text)', marginBottom: 4 }}>
                  Repayment Breakdown {isGroup ? '(per member)' : ''}:
                </div>
                <table style={{ width: '100%', fontSize: '0.76rem', borderCollapse: 'collapse', border: '1px solid var(--emp-border)' }}>
                  <tbody>
                    <tr style={{ borderBottom: '1px solid var(--emp-border)' }}>
                      <td style={{ padding: '6px 10px', color: '#64748b' }}>Total Principal</td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 600 }}>{inr(preview.summary.totalPayable - preview.summary.totalInterest)}</td>
                    </tr>
                    <tr style={{ borderBottom: '1px solid var(--emp-border)' }}>
                      <td style={{ padding: '6px 10px', color: '#64748b' }}>Total Interest</td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 600 }}>{inr(preview.summary.totalInterest)}</td>
                    </tr>
                    <tr style={{ background: '#f8fafc', fontWeight: 700 }}>
                      <td style={{ padding: '6px 10px' }}>Total Payable (EMI × Installments)</td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', color: 'var(--emp-primary)' }}>{inr(preview.summary.totalPayable)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Charges & Net Cash in Hand Disbursal Table */}
              {preview?.charges && (
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--emp-text)', marginBottom: 4 }}>
                    Deductions &amp; Net Disbursal Cash {isGroup ? '(per member)' : ''}:
                  </div>
                  <table style={{ width: '100%', fontSize: '0.76rem', borderCollapse: 'collapse', border: '1px solid var(--emp-border)' }}>
                    <tbody>
                      <tr style={{ borderBottom: '1px solid var(--emp-border)' }}>
                        <td style={{ padding: '6px 10px', color: '#64748b' }}>Processing Fee</td>
                        <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 600 }}>{inr(preview.charges.processingFee)}</td>
                      </tr>
                      <tr style={{ borderBottom: '1px solid var(--emp-border)' }}>
                        <td style={{ padding: '6px 10px', color: '#64748b' }}>File Charge</td>
                        <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 600 }}>{inr(preview.charges.fileCharge || 0)}</td>
                      </tr>
                      <tr style={{ borderBottom: '1px solid var(--emp-border)' }}>
                        <td style={{ padding: '6px 10px', color: '#64748b' }}>Insurance Fee</td>
                        <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 600 }}>{inr(preview.charges.cost)}</td>
                      </tr>
                      <tr style={{ borderBottom: '1px solid var(--emp-border)' }}>
                        <td style={{ padding: '6px 10px', color: '#64748b' }}>Security Deposit</td>
                        <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 600 }}>{inr(preview.charges.securityAmount)}</td>
                      </tr>
                      <tr style={{ borderBottom: '1px solid var(--emp-border)', color: '#dc2626' }}>
                        <td style={{ padding: '6px 10px', fontWeight: 600 }}>Total Deductions</td>
                        <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 700 }}>
                          −{inr(preview.charges.processingFee + (preview.charges.fileCharge || 0) + preview.charges.cost + preview.charges.securityAmount)}
                        </td>
                      </tr>
                      <tr style={{ background: '#ecfdf5', color: '#065f46', fontSize: '0.85rem' }}>
                        <td style={{ padding: '8px 10px', fontWeight: 800 }}>Net Cash in Hand Disbursal:</td>
                        <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800 }}>
                          {inr(preview.cash)}
                        </td>
                      </tr>
                      {isGroup && effCount > 1 && !amountsDiffer && (
                        <tr style={{ background: '#f0fdf4', color: '#166534', fontWeight: 700 }}>
                          <td style={{ padding: '6px 10px' }}>Total Cash for {effCount} Members:</td>
                          <td style={{ padding: '6px 10px', textAlign: 'right' }}>
                            {inr(preview.cash * effCount)}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* SUBMIT BUTTON */}
          <button
            type="submit"
            className="emp-btn-primary"
            style={{
              width: '100%',
              padding: '14px 0',
              fontSize: '1rem',
              fontWeight: 800,
              marginBottom: 20,
              cursor: isSunday ? 'not-allowed' : 'pointer',
              opacity: isSunday ? 0.6 : 1,
            }}
            disabled={isSunday || submitting}
          >
            {isSunday ? '⚠️ Sunday Locked' : 'Review & Submit Requisition'}
          </button>
            </>
          )}
        </form>
      )}

      {/* CONFIRMATION / REVIEW MODAL */}
      {confirmModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 12, width: '100%', maxWidth: 440, maxHeight: '90vh', overflowY: 'auto', padding: 18, boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)' }}>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 800, margin: '0 0 10px 0', color: 'var(--emp-text)' }}>
              Confirm Loan Requisition
            </h3>
            <p style={{ fontSize: '0.78rem', color: '#64748b', margin: '0 0 14px 0' }}>
              Please review all loan parameters, charges, and net cash before final submission:
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.78rem', marginBottom: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>Type:</span>
                <strong style={{ textTransform: 'capitalize' }}>{loanKind} Loan</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>{isGroup ? 'Group:' : 'Borrower:'}</span>
                <strong>{isGroup ? `${pickedGroup?.code} — ${pickedGroup?.name}` : `${pickedBorrower?.code} — ${pickedBorrower?.name}`}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>Branch:</span>
                <span>{branches.find((b) => b.id === selectedBranch)?.name || selectedBranch}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>Staff Name:</span>
                <span>{empUser?.name} ({empUser?.code})</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>Scheme:</span>
                <strong>{scheme?.name || form.schemeId}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>Loan Amount:</span>
                <strong>{isGroup ? (amountsDiffer ? 'Member-wise' : `${inr(refAmount)} / member`) : inr(form.amount)}</strong>
              </div>
              {isGroup && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#64748b' }}>Selected Members:</span>
                  <strong>{effCount} members (Total: {inr(isGroup ? groupTotal : Number(form.amount) * effCount)})</strong>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>Repayment:</span>
                <span>{form.mode} ({installments} installments)</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>EMI:</span>
                <strong style={{ color: 'var(--emp-primary)' }}>{isGroup ? (effCount === 1 ? inr(memberPreviews[chosenMemberIds[0]]?.data?.summary?.installmentAmount) : 'Member-wise') : inr(preview?.summary?.installmentAmount)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>Total Deductions:</span>
                <span style={{ color: '#dc2626' }}>
                  −{inr(isGroup ? groupCalc.deductions : ((preview?.charges?.processingFee || 0) + (preview?.charges?.fileCharge || 0) + (preview?.charges?.cost || 0) + (preview?.charges?.securityAmount || 0)))}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', background: '#ecfdf5', padding: '6px 8px', borderRadius: 6, fontWeight: 800, color: '#065f46', fontSize: '0.85rem' }}>
                <span>Net Cash in Hand Disbursal{isGroup && effCount > 1 ? ' (all members)' : ''}:</span>
                <span>{inr(isGroup ? groupCalc.cash : preview?.cash)}</span>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                className="emp-btn-secondary"
                style={{ flex: 1, padding: '10px 0', fontWeight: 700 }}
                disabled={submitting}
                onClick={() => setConfirmModal(false)}
              >
                Back
              </button>
              <button
                type="button"
                className="emp-btn-primary"
                style={{ flex: 1, padding: '10px 0', fontWeight: 800 }}
                disabled={submitting}
                onClick={handleSubmitFinal}
              >
                {submitting ? 'Submitting…' : 'Confirm & Submit'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RECENT REQUISITIONS LIST TAB */}
      {activeTab === 'list' && (
        <div className="emp-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <h3 style={{ fontSize: '1rem', fontWeight: 700, margin: 0, color: 'var(--emp-text)' }}>
              My Recent Requisitions ({requisitions.length})
            </h3>
            <button
              type="button"
              className="emp-btn-secondary"
              style={{ padding: '4px 10px', fontSize: '0.75rem' }}
              onClick={fetchRequisitions}
              disabled={listLoading}
            >
              {listLoading ? '...' : 'Refresh'}
            </button>
          </div>

          {listLoading ? (
            <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--emp-text-muted)' }}>
              Loading requisitions...
            </div>
          ) : requisitions.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '30px 16px', color: 'var(--emp-text-muted)' }}>
              No loan requisitions created yet.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {requisitions.map((r) => (
                <div
                  key={r.id || r._id}
                  style={{
                    border: '1px solid var(--emp-border)',
                    borderRadius: 8,
                    padding: 12,
                    background: 'var(--emp-card-bg)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <strong style={{ fontSize: '0.92rem', color: 'var(--emp-text)' }}>{r.borrowerName || r.groupName}</strong>
                      <div style={{ fontSize: '0.78rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                        Form: <strong>{r.formId}</strong> • Type: <span style={{ textTransform: 'capitalize' }}>{r.loanType || r.kind}</span>
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                        {r.schemeName} • {r.mode} ({r.term} installments)
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--emp-primary)' }}>
                        {inr(r.amount || (r.amountPaise ? r.amountPaise / 100 : 0))}
                      </div>
                      <div style={{ marginTop: 4 }}>
                        {r.status === 'approved' ? (
                          <span style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#dcfce7', color: '#166534', borderRadius: 4, fontWeight: 700 }}>Approved</span>
                        ) : r.status === 'rejected' ? (
                          <span style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#fee2e2', color: '#991b1b', borderRadius: 4, fontWeight: 700 }}>Rejected</span>
                        ) : (
                          <span style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#fef3c7', color: '#b45309', borderRadius: 4, fontWeight: 700 }}>Pending</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
