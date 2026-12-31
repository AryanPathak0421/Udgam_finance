import { workDateOf } from '../utils/workDate.js';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import FormField from '../components/ui/FormField.jsx';
import SearchableSelect from '../components/ui/SearchableSelect.jsx';
import CivilMatch from '../components/CivilMatch.jsx';
import Modal from '../components/ui/Modal.jsx';
import { DetailList, PageHeader } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import useDebounce from '../hooks/useDebounce.js';
import { compressImage } from '../utils/image.js';
import { EmployeeSelect, PhotoField } from './NewBorrower.jsx';
import { ProductSchemeField } from './ProductSchemeField.jsx';
import { todayIso } from '../utils/format.js';
import { AadhaarOkycCard, GstDetailsCard, InlineAadhaarOkyc, PanDetailsCard, VoterDetailsCard } from '../components/CgpayVerifyWidgets.jsx';

const ADMINS = ['super_admin', 'admin'];
const todayISO = () => todayIso();
const inr = (n) => (n === null || n === undefined || Number.isNaN(n) ? '—' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const MAX_DOC_BYTES = 800 * 1024;
const EXTRA_PERCENT_TOPUP = 25;
// Days in one term unit / one repayment period (the same 30-day month the scheme limits use).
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

const KINDS = {
  personal: { title: 'Personal Loan Requisition', desc: 'Choose the borrower and the loan scheme, check the EMI, then confirm and submit.', path: '' },
  group: { title: 'Group Loan Requisition', desc: 'Filter the group by branch and employee, choose the group and the loan scheme, then confirm and submit.', path: '/group' },
  business: { title: 'Business / MSME Loan Requisition', desc: 'Choose the loan type and the borrower, add the business details and documents, then confirm and submit.', path: '/business' },
  product: { title: 'Product Loan Requisition', desc: 'Choose the borrower and the product, enter the requisition amount, then confirm and submit.', path: '/product' },
};

// ---- pickers --------------------------------------------------------------------------------------------------
export function Search({ id, label, required, error, hint, placeholder, branch, value, display, fetchItems, render, onPick, disabled }) {
  const [search, setSearch] = useState('');
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(false);
  const q = useDebounce(search);

  useEffect(() => {
    if (!branch || disabled) return undefined;
    let live = true;
    fetchItems(q).then((r) => live && setItems(r)).catch(() => live && setItems([]));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branch, q, disabled, fetchItems]);

  return (
    <FormField id={id} label={label} required={required} error={error} hint={!branch ? 'Select the branch first' : hint}>
      {value ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input id={id} value={display} disabled />
          <button type="button" className="btn sm" onClick={() => { onPick(null); setSearch(''); setOpen(true); }}>Change</button>
        </div>
      ) : (
        <div style={{ position: 'relative' }}>
          <input id={id} type="search" placeholder={placeholder} value={search} disabled={!branch || disabled} autoComplete="off"
            onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onChange={(e) => { setSearch(e.target.value); setOpen(true); }} />
          {open && branch && !disabled && (
            <div className="panel" style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, maxHeight: 240, overflow: 'auto', marginTop: 4 }}>
              {items.length === 0 ? (
                <div className="muted" style={{ padding: 10 }}>Nothing found</div>
              ) : (
                items.map((it) => (
                  <button key={it.id} type="button" className="btn" style={{ display: 'block', width: '100%', textAlign: 'left', border: 0, borderRadius: 0 }}
                    onClick={() => { onPick(it); setOpen(false); }}>
                    {render(it)}
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </FormField>
  );
}

// PDF or image, up to 800 KB (images are shrunk first).
function DocumentField({ id, label, required, value, name, error, onChange }) {
  const ref = useRef(null);
  const [err, setErr] = useState('');
  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr('');
    try {
      let data;
      if (file.type === 'application/pdf') {
        if (file.size > MAX_DOC_BYTES) throw new Error('The PDF must be 800 KB or smaller');
        data = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = () => reject(new Error('Could not read the file'));
          fr.readAsDataURL(file);
        });
      } else {
        data = await compressImage(file, { maxSide: 1600, quality: 0.75 });
      }
      onChange(data, file.name);
    } catch (ex) {
      setErr(ex.message);
    }
  }
  return (
    <FormField id={id} label={label} required={required} error={err || error}>
      <div className="stamp-upload">
        {value ? <div className="muted">{name || 'Document attached'}</div> : <div className="stamp-empty">No file</div>}
        <div className="stamp-actions">
          <input id={id} ref={ref} type="file" accept="application/pdf,image/png,image/jpeg" onChange={pick} hidden />
          <button type="button" className="btn sm" onClick={() => ref.current?.click()}>{value ? 'Change' : 'Upload'}</button>
          {value && <button type="button" className="btn sm danger-outline" onClick={() => onChange('', '')}>Remove</button>}
        </div>
      </div>
    </FormField>
  );
}

// OTP to the mobile registered on the borrower (business loan: confirms the Aadhaar of the borrower).
function BorrowerOtp({ member, verified, onVerified, onReset }) {
  const toast = useToast();
  const [challenge, setChallenge] = useState(null);
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setChallenge(null);
    setOtp('');
    setError('');
    onReset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member]);

  async function send() {
    setBusy(true);
    setError('');
    try {
      const r = await api.loanRequisitions.borrowerOtp(member);
      setChallenge(r);
      setOtp('');
      toast.success(`OTP sent to ${r.sentTo}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function verify() {
    if (!/^\d{6}$/.test(otp)) return setError('Enter the 6-digit OTP');
    setBusy(true);
    setError('');
    try {
      await api.members.verifyOtp(challenge.challengeId, otp);
      onVerified(challenge.challengeId);
      toast.success('Borrower verified with OTP');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (verified) return <span className="badge green">OTP verified</span>;
  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className="btn sm" disabled={busy || !member} onClick={send}>{challenge ? 'Resend OTP' : "Send OTP to the borrower's mobile"}</button>
        {challenge && (
          <>
            <input aria-label="OTP" inputMode="numeric" style={{ width: 110 }} placeholder="6-digit OTP" value={otp} maxLength={6}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} />
            <button type="button" className="btn sm primary" disabled={busy} onClick={verify}>Verify</button>
          </>
        )}
      </div>
      {challenge && <div className="muted small">OTP sent to {challenge.sentTo}{challenge.devOtp ? ` (dev OTP: ${challenge.devOtp})` : ''}</div>}
      {error && <div className="field-error" role="alert">{error}</div>}
    </div>
  );
}

// Mandatory Guarantor Phone OTP for Business / MSME Loan Requisition.
function GuarantorPhoneOtp({ mobile, verified, onVerified, onReset }) {
  const toast = useToast();
  const [challenge, setChallenge] = useState(null);
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setChallenge(null);
    setOtp('');
    setError('');
    onReset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobile]);

  async function send() {
    const cleanMob = String(mobile || '').replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(cleanMob)) return setError('Enter a valid 10-digit Guarantor mobile number');
    setBusy(true);
    setError('');
    try {
      const r = await api.members.sendOtp({ purpose: 'guarantor_mobile', mobile: cleanMob });
      setChallenge(r);
      setOtp('');
      toast.success(`Guarantor OTP sent to ${r.sentTo || cleanMob}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function verify() {
    if (!/^\d{6}$/.test(otp)) return setError('Enter the 6-digit OTP');
    setBusy(true);
    setError('');
    try {
      await api.members.verifyOtp(challenge.challengeId, otp);
      onVerified(challenge.challengeId);
      toast.success('Guarantor phone verified with OTP');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (verified) return <span className="badge green">Guarantor OTP verified</span>;
  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className="btn sm" disabled={busy || !/^[6-9]\d{9}$/.test(String(mobile || '').replace(/\D/g, '').slice(-10))} onClick={send}>
          {challenge ? 'Resend Guarantor OTP' : 'Send Guarantor OTP'}
        </button>
        {challenge && (
          <>
            <input aria-label="Guarantor OTP" inputMode="numeric" style={{ width: 110 }} placeholder="6-digit OTP" value={otp} maxLength={6}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} />
            <button type="button" className="btn sm primary" disabled={busy} onClick={verify}>Verify</button>
          </>
        )}
      </div>
      {challenge && <div className="muted small">OTP sent to {challenge.sentTo}{challenge.devOtp ? ` (dev OTP: ${challenge.devOtp})` : ''}</div>}
      {error && <div className="field-error" role="alert">{error}</div>}
    </div>
  );
}

// A member who already has a loan in the group takes a product loan on it: up to 25% of the running loan.
export function GroupTopUp({ members, stock, onDone }) {
  const toast = useToast();
  const [row, setRow] = useState({}); // { memberId: { id, qty, scheme, front, back } }
  const [productSchemes, setProductSchemes] = useState([]);
  useEffect(() => {
    api.loanRequisitions.schemes({ kind: 'product' }).then((r) => setProductSchemes(r.items)).catch(() => setProductSchemes([]));
  }, []);
  const [busy, setBusy] = useState('');
  const [errors, setErrors] = useState({});
  const eligible = members.filter((m) => m.runningInGroup && !m.isBlocked);
  if (!eligible.length) return null;
  const set = (mid, patch) => setRow((r) => ({ ...r, [mid]: { id: '', qty: '1', scheme: '', front: '', back: '', ...r[mid], ...patch } }));

  async function add(m) {
    const e = row[m.id] || {};
    const found = {};
    if (!e.id) found.additional = 'Select the product';
    if (e.id && !e.scheme) found.scheme = 'Select the product loan scheme';
    if (!e.front) found.front = 'Upload the front photo of the form';
    if (!e.back) found.back = 'Upload the back photo of the form';
    const p = stock.find((x) => x.id === e.id);
    const value = p ? p.unitPrice * (Number(e.qty) || 0) : 0;
    if (p && value > m.runningInGroup.topUpLeft) found.additional = `Product value (${inr(value)}) exceeds the 25% limit of ${inr(m.runningInGroup.topUpLeft)}. Product loan cannot be created.`;
    setErrors((x) => ({ ...x, [m.id]: found }));
    if (Object.keys(found).length) return;
    setBusy(m.id);
    try {
      await api.loanRequisitions.topUp(m.runningInGroup.requisitionId, {
        additional: [{ member: m.id, stockProduct: e.id, quantity: Number(e.qty) || 1, schemeId: e.scheme }],
      });
      toast.success(`Product loan added for ${m.code}`);
      setRow((r) => ({ ...r, [m.id]: undefined }));
      onDone();
    } catch (err) {
      setErrors((x) => ({ ...x, [m.id]: { additional: err.errors?.additional || err.message, scheme: err.errors?.schemeId } }));
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="panel" style={{ padding: 18, marginBottom: 14 }}>
      <h3 className="section-title">Product loan on a running group loan</h3>
      <div className="muted small" style={{ marginBottom: 8 }}>
        A member can have only one loan in a group. If a member needs more, only a product loan up to {EXTRA_PERCENT_TOPUP}% of the running loan is allowed (for example ₹10,000 → ₹2,500).
        Choose the product and the <strong>product loan scheme</strong>; the request amount is filled in from the product. The product loan is repaid with the installments of the running loan (same mode and number of installments). Upload this loan's own form photos for the member.
      </div>
      {eligible.map((m) => {
        const l = m.runningInGroup;
        const e = row[m.id] || { id: '', qty: '1', scheme: '', front: '', back: '' };
        const er = errors[m.id] || {};
        const p = stock.find((x) => x.id === e.id);
        const value = p ? Math.round(p.unitPrice * (Number(e.qty) || 0) * 100) / 100 : 0;
        return (
          <div key={m.id} className="panel" style={{ padding: 12, marginBottom: 10 }}>
            <div><strong>{m.code}</strong> — {m.name} <span className="muted">· running loan {l.formId} of {inr(l.amount)} · product loan limit {inr(l.topUpMax)}, left {inr(l.topUpLeft)}</span></div>
            {l.topUpLeft <= 0 ? <div className="muted small">The product loan limit is used up.</div> : (
              <div className="form-grid" style={{ marginTop: 8 }}>
                <FormField id={`tp-${m.id}`} label="Product" error={er.additional}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <SearchableSelect id={`tp-${m.id}`} value={e.id} onChange={(ev) => set(m.id, { id: ev.target.value })}>
                      <option value="">{stock.filter((s) => s.unitPrice <= l.topUpLeft).length ? 'Select product' : `No product within 25% (${inr(l.topUpLeft)}) limit`}</option>
                      {stock.filter((s) => s.unitPrice <= l.topUpLeft).map((s) => <option key={s.id} value={s.id}>{s.name} · {inr(s.unitPrice)}</option>)}
                    </SearchableSelect>
                    {e.id && <input aria-label={`Units for ${m.code}`} inputMode="numeric" style={{ width: 64 }} value={e.qty} onChange={(ev) => set(m.id, { qty: ev.target.value.replace(/\D/g, '').slice(0, 4) })} />}
                  </div>
                  {p && <div className="small muted">{inr(value)}</div>}
                </FormField>
                <FormField id={`tpa-${m.id}`} label="Request amount (25% product amount)" hint={`Filled in from the product, up to ${inr(l.topUpLeft)}`}>
                  <input id={`tpa-${m.id}`} value={p ? String(value) : ''} placeholder="Choose the product" disabled />
                </FormField>
                {e.id && (
                  <div className="span-2">
                    <ProductSchemeField id={`tps-${m.id}`} code={m.code} schemes={productSchemes} mode={l.mode} term={l.term} rate={l.rate} value={value} schemeId={e.scheme} onChange={(v) => set(m.id, { scheme: v })} error={er.scheme} />
                  </div>
                )}
                <div><button type="button" className="btn primary" disabled={busy === m.id} onClick={() => add(m)}>{busy === m.id ? 'Adding…' : 'Add product loan'}</button></div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---- the form ---------------------------------------------------------------------------------------------------
function RequisitionForm({ kind }) {
  const cfg = KINDS[kind];
  const isGroup = kind === 'group';
  const isBusiness = kind === 'business';
  const isPersonal = kind === 'personal';
  const toast = useToast();
  const navigate = useNavigate();
  const { user } = useAuth();
  const adminUser = ['super_admin', 'admin'].includes(user?.role);
  const isAdmin = ADMINS.includes(user?.role);

  const [branches, setBranches] = useState([]);
  const [schemes, setSchemes] = useState([]);
  const [form, setForm] = useState({ branch: '', loanDate: todayISO(), employeeCode: '', employeeName: '', filterEmployee: '', schemeId: '', amount: '', mode: '', term: '', rate: '', formFrontPhoto: '', formBackPhoto: '' });
  useEffect(() => {
    if (form.branch) {
      workDateOf(form.branch).then((d) => {
        if (d) setForm((f) => ({ ...f, loanDate: d }));
      }).catch(() => {});
    }
  }, [form.branch]);

  const isProduct = kind === 'product';
  const [stock, setStock] = useState([]); // product loan: products in stock
  const [prod, setProd] = useState({ id: '', qty: '1' });
  const [verif, setVerif] = useState(null); // business / MSME: PAN + Aadhaar OTP status
  const [extras, setExtras] = useState({}); // group loan: additional product per member { memberId: { id, qty } }
  const [chosen, setChosen] = useState([]); // group loan: ids of the members who get the loan
  const [civilScore, setCivilScore] = useState('');
  const [biz, setBiz] = useState({ loanType: '', businessName: '', gstNumber: '', udgamNumber: '', civilScore: '', shopPhotos: ['', '', ''], shopOwnerPhoto: '', voterCardNumber: '', voterCardPhoto: '', guarantorBusinessHomePhotos: ['', ''], guarantorStandingPhoto: '', guarantorStaffSelfie: '', guarantorAadhaar: '', guarantorPan: '', guarantorMobile: '', guarantorOtpId: '', bankStatement: '', bankStatementName: '', itr: '', itrName: '', agreement: '', agreementName: '', udyamCertificate: '', udyamCertificateName: '' });
  const [gPanCheck, setGPanCheck] = useState({ busy: false, details: null, error: '' });
  const [bPanInput, setBPanInput] = useState('');
  const [bPanCheck, setBPanCheck] = useState({ busy: false, details: null, error: '' });
  const [gOkycVerified, setGOkycVerified] = useState(false);
  const [gOkycData, setGOkycData] = useState(null);
  const [otpId, setOtpId] = useState(''); // borrower's registered mobile OTP verified
  const [visitType, setVisitType] = useState(''); // personal / product: customer_business | customer_home
  const [visitPhotos, setVisitPhotos] = useState(['', '', '']); // personal / product: 2 home/business + 1 staff selfie
  const [okycVerified, setOkycVerified] = useState(false);
  const [okycData, setOkycData] = useState(null);
  const [memberForms, setMemberForms] = useState({}); // group loan: form photos of each member { memberId: { front, back } }
  const [picked, setPicked] = useState(null);
  const [gstInfo, setGstInfo] = useState(null); // live check of the GST number
  const [voterCheck, setVoterCheck] = useState({ busy: false, details: null, error: '' });
  const [detail, setDetail] = useState(null);
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [errors, setErrors] = useState({});
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    if ((isProduct || isGroup) && form.branch) api.loanRequisitions.stockProducts(form.branch).then((r) => setStock(r.items)).catch(() => setStock([]));
    else setStock([]);
  }, [isProduct, isGroup, form.branch]);

  useEffect(() => {
    api.groups.branchOptions().then((r) => {
      setBranches(r.items);
      if (r.items.length === 1) setForm((f) => ({ ...f, branch: r.items[0].id }));
    }).catch(() => {});
  }, []);

  // Schemes depend on the kind (and, for business, on the chosen Business / MSME type).
  useEffect(() => {
    if (isBusiness && !biz.loanType) {
      setSchemes([]);
      return;
    }
    api.loanRequisitions.schemes({ kind, type: isBusiness ? biz.loanType : undefined }).then((r) => setSchemes(r.items)).catch(() => setSchemes([]));
  }, [kind, isBusiness, biz.loanType]);

  const scheme = schemes.find((s) => s.id === form.schemeId) || null;
  // The number of installments follows from the loan term and the repayment mode.
  const termDays = scheme && form.term ? Number(form.term) * UNIT_DAYS[scheme.termUnit] : 0;
  const installments = scheme && form.mode && termDays ? Math.max(1, Math.round(termDays / MODE_DAYS[form.mode])) : '';
  const evenSplit = !termDays || !form.mode || termDays % MODE_DAYS[form.mode] === 0;
  const setF = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setErrors((er) => ({ ...er, [key]: undefined }));
  };
  const setB = (key) => (e) => {
    setBiz((x) => ({ ...x, [key]: e.target.value }));
    setErrors((er) => ({ ...er, [`business.${key}`]: undefined }));
  };
  const clearScheme = () => {
    setForm((f) => ({ ...f, schemeId: '', amount: '', mode: '', term: '', rate: '' }));
    setPreview(null);
  };

  // A new branch means different borrowers / groups / employees.
  useEffect(() => {
    setPicked(null);
    setDetail(null);
    setForm((f) => ({ ...f, employeeCode: '', filterEmployee: '' }));
  }, [form.branch]);

  async function pick(item) {
    setPicked(item);
    setDetail(null);
    setErrors((er) => ({ ...er, member: undefined, group: undefined }));
    if (!item) return;
    try {
      const d = isGroup ? await api.loanRequisitions.group(item.id) : await api.loanRequisitions.borrower(item.id);
      setDetail(d);
      setExtras({});
      setMemberForms({});
      if (isGroup) setChosen(d.group.members.filter((x) => !x.isBlocked && !x.runningInGroup).map((x) => x.id));
      // A scheme in which the borrower still has an unfinished loan is not offered.
      else if (d.borrower.runningSchemeIds?.includes(form.schemeId)) clearScheme();
      // A group loan is looked after by the group's employee.
      if (isGroup && d.group.employeeCode) setForm((f) => ({ ...f, employeeCode: d.group.employeeCode }));
    } catch (err) {
      toast.error(err.message);
      setPicked(null);
    }
  }

  function chooseScheme(e) {
    const s = schemes.find((x) => x.id === e.target.value);
    setForm((f) => ({
      ...f,
      schemeId: e.target.value,
      // Starting values from the scheme, so the EMI is shown straight away; the user can change them.
      amount: s && !isProduct ? String(s.amountMin) : form.amount,
      mode: s ? (normalizeModes(s.modes)[0]?.value || 'weekly') : '',
      term: s ? String(s.termMin) : '',
      rate: s ? String(s.roiMin) : '',
    }));
    setErrors((er) => ({ ...er, schemeId: undefined }));
    setPreview(null);
  }

  // GST number: checked as soon as all 15 characters are in (against the borrower's PAN as well).
  useEffect(() => {
    if (!isBusiness || biz.gstNumber.length !== 15) {
      setGstInfo(null);
      return undefined;
    }
    let live = true;
    api.loanRequisitions.gst(biz.gstNumber, picked?.id).then((r) => {
      if (live) {
        setGstInfo(r);
        if (r?.ok && r?.businessName && !biz.businessName) {
          setBiz((b) => ({ ...b, businessName: r.businessName }));
        }
      }
    }).catch(() => live && setGstInfo(null));
    return () => {
      live = false;
    };
  }, [isBusiness, biz.gstNumber, picked]);

  // Group loan: a product on top of the loan, up to 25% of the loan amount, for the ticked members.
  const EXTRA_PERCENT = 25;
  const amountForLimit = Number(form.amount) || 0;
  const extraMax = Math.floor(amountForLimit * EXTRA_PERCENT) / 100;
  const extraRows = isGroup
    ? (detail?.group?.members || [])
        .filter((m) => chosen.includes(m.id) && !m.isBlocked && !m.runningInGroup && !(form.schemeId && m.runningSchemeIds?.includes(form.schemeId)))
        .map((m) => {
          const e = extras[m.id];
          const p = e ? stock.find((x) => x.id === e.id) : null;
          const qty = Number(e?.qty) || 0;
          return { m, p, qty, value: p && qty > 0 ? Math.round(p.unitPrice * qty * 100) / 100 : 0 };
        })
        .filter((r) => r.p && r.qty > 0)
    : [];
  const extraKey = extraRows.map((r) => r.value).join(',');
  const product = stock.find((p) => p.id === prod.id) || null;
  const qtyNum = Number(prod.qty) || 0;
  // A product loan is for the value of the goods.
  useEffect(() => {
    if (isProduct) setForm((f) => ({ ...f, amount: product && qtyNum > 0 ? String(Math.round(product.unitPrice * qtyNum * 100) / 100) : '' }));
  }, [isProduct, product, qtyNum]);

  // Business / MSME & Personal: Aadhaar / PAN verification for the chosen borrower.
  useEffect(() => {
    if ((!isBusiness && !isPersonal) || !picked) {
      setVerif(null);
      setOkycVerified(false);
      setOkycData(null);
      setGOkycVerified(false);
      setGOkycData(null);
      setBPanInput('');
      setBPanCheck({ busy: false, details: null, error: '' });
      setVoterCheck({ busy: false, details: null, error: '' });
      return;
    }
    api.loanRequisitions.verification(picked.id, isBusiness ? { verifyPan: 1 } : {}).then((res) => {
      setVerif(res);
      if (res?.aadhaar?.verified && res?.aadhaar?.details) {
        setOkycVerified(true);
        setOkycData(res.aadhaar.details);
      }
      if (res?.voter?.details) {
        setVoterCheck({ busy: false, details: res.voter.details, error: '' });
      }
      if (res?.guarantor) {
        setBiz((x) => ({
          ...x,
          guarantorAadhaar: x.guarantorAadhaar || (res.guarantor.aadhaarNumber && /^\d{12}$/.test(res.guarantor.aadhaarNumber) ? res.guarantor.aadhaarNumber : ''),
          guarantorPan: x.guarantorPan || res.guarantor.panNumber || '',
          guarantorMobile: x.guarantorMobile || res.guarantor.mobile || '',
        }));
      }
      if (res?.guarantor?.aadhaarVerified) {
        setGOkycVerified(true);
        setGOkycData(res.guarantor.aadhaarDetails || null);
      }
      if (res?.guarantor?.panDetails) {
        setGPanCheck({ busy: false, details: res.guarantor.panDetails, error: '' });
      }
    }).catch(() => setVerif(null));
  }, [isBusiness, isPersonal, picked]);

  // Auto-verify Voter ID in Business / MSME when 10+ characters are present
  useEffect(() => {
    if (!isBusiness) return undefined;
    const v = biz.voterCardNumber.trim().toUpperCase();
    if (v.length < 10) return undefined;
    if (voterCheck.details || voterCheck.busy) return undefined;
    const t = setTimeout(() => {
      setVoterCheck({ busy: true, details: null, error: '' });
      api.verify.voterId(v)
        .then((res) => setVoterCheck({ busy: false, details: res?.data || res, error: '' }))
        .catch((err) => setVoterCheck({ busy: false, details: null, error: err.message || 'Voter ID verification failed' }));
    }, 500);
    return () => clearTimeout(t);
  }, [isBusiness, biz.voterCardNumber]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-verify Guarantor PAN in Business / MSME when valid 10-char PAN is present
  useEffect(() => {
    if (!isBusiness) return undefined;
    const p = biz.guarantorPan.trim().toUpperCase();
    if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(p)) return undefined;
    if (gPanCheck.details || gPanCheck.busy) return undefined;
    const t = setTimeout(() => {
      setGPanCheck({ busy: true, details: null, error: '' });
      api.verify.panDetailed(p)
        .then((res) => setGPanCheck({ busy: false, details: res?.data || res, error: '' }))
        .catch((err) => setGPanCheck({ busy: false, details: null, error: err.message || 'PAN verification failed' }));
    }, 500);
    return () => clearTimeout(t);
  }, [isBusiness, biz.guarantorPan]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const cs = detail?.borrower?.civilCheck?.score;
    if (isBusiness) {
      const g = detail?.borrower?.guarantor || {};
      setBiz((x) => ({
        ...x,
        civilScore: cs != null ? String(cs) : '',
        voterCardNumber: x.voterCardNumber || detail?.borrower?.voterId || '',
        guarantorAadhaar: g.aadhaar && /^\d{12}$/.test(g.aadhaar) ? g.aadhaar : (x.guarantorAadhaar || ''),
        guarantorPan: g.pan || x.guarantorPan || '',
        guarantorMobile: g.mobile || x.guarantorMobile || '',
        guarantorOtpId: '',
      }));
      setGPanCheck({ busy: false, details: null, error: '' });
    }
    if (!isBusiness) setCivilScore(cs != null ? String(cs) : '');
  }, [isBusiness, detail]);

  // Live EMI.
  const debounced = useDebounce(JSON.stringify({ s: form.schemeId, a: form.amount, m: form.mode, t: installments, r: form.rate, x: extraKey }), 400);
  useEffect(() => {
    const { s, a, m, t, r, x } = JSON.parse(debounced);
    if (!s || !a || !m || !t || r === '') {
      setPreview(null);
      setPreviewError('');
      return;
    }
    const id = ++seq.current;
    api.loanRequisitions
      .preview({ schemeId: s, amount: a, mode: m, term: Number(t), rate: r, extras: x ? x.split(',').map(Number) : undefined })
      .then((res) => {
        if (id === seq.current) {
          setPreview(res);
          setPreviewError('');
        }
      })
      .catch((err) => {
        if (id === seq.current) {
          setPreview(null);
          setPreviewError(err.errors?.amount || err.errors?.term || err.errors?.rate || err.errors?.mode || err.message);
        }
      });
  }, [debounced]);

  function review(e) {
    e.preventDefault();
    const found = {};
    if (!form.branch) found.branch = 'Select a branch';
    if (isGroup) {
      if (!picked) found.group = 'Select the group';
      else if (detail?.issues?.length) found.group = detail.issues[0];
      else if (!effective.length) found.memberIds = 'Tick at least one member who gets the loan';
    } else if (!picked) found.member = 'Select the borrower';
    else if (detail?.issues?.length) found.member = detail.issues[0];
    if (!form.employeeCode) found.employeeCode = 'Select the employee';
    if (isGroup) {
      const over = extraRows.find((r) => r.value > extraMax);
      if (over) found.additional = `${over.m.code}: the product (${inr(over.value)}) is more than ${EXTRA_PERCENT}% of the loan (${inr(extraMax)})`;
      const noStock = extraRows.find((r) => r.qty > r.p.stockQty);
      if (noStock) found.additional = `Only ${noStock.p.stockQty} unit(s) of ${noStock.p.name} in stock`;
    }
    if (isProduct) {
      if (!prod.id) found.stockProduct = 'Select the product';
      if (!(qtyNum >= 1)) found.quantity = 'Enter the number of units';
      else if (product && qtyNum > product.stockQty) found.quantity = `Only ${product.stockQty} in stock`;
    }
    if (isBusiness && verif && !verif.pan.present) found.member = 'The borrower has no PAN. Add it first (Borrower Synopsis → Edit details)';
    if (isPersonal || isProduct) {
      if (!otpId) found.otp = "Verify the borrower's registered mobile OTP";
      if (isPersonal && !okycVerified) found.aadhaarOtp = 'Verify Aadhaar-linked mobile OTP (OKYC)';
      if (!visitType) found.visitType = 'Select Customer Business or Customer Home Visit';
      if (visitPhotos.filter(Boolean).length < 3) found.visitPhotos = 'Upload 2 Home/Business photos and 1 Staff selfie photo';
    }
    if (isBusiness) {
      if (!biz.loanType) found['business.loanType'] = 'Select Business or MSME';
      if (biz.businessName.trim().length < 2) found['business.businessName'] = 'Enter the business name';
      if (['msme', 'business'].includes(biz.loanType) && !biz.udgamNumber.trim()) found['business.udgamNumber'] = 'Udyam number is required for a business / MSME loan';
      // the GST number is mandatory for a business loan and for an MSME loan; its format is checked here and again by the server
      if (!biz.gstNumber.trim()) found['business.gstNumber'] = 'GST number is required for a business / MSME loan';
      else if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(biz.gstNumber.trim().toUpperCase())) found['business.gstNumber'] = 'Enter a valid 15-character GST number (e.g. 27ABCPD1234F1ZC)';
      else if (!gstInfo?.ok) found['business.gstNumber'] = gstInfo?.message || 'Verify GST number first (GST verification is mandatory)';
      const c = Number(biz.civilScore);
      if (!biz.civilScore || !Number.isInteger(c) || c < 300 || c > 900) {
        found['business.civilScore'] = 'No actual civil check on record. Complete Civil Check first.';
      } else if (scheme?.minCivilScore && c < scheme.minCivilScore) {
        found['business.civilScore'] = `The actual score (${c}) is below the ${scheme.minCivilScore} this scheme needs`;
      }
      if (biz.shopPhotos.filter(Boolean).length < 3) found['business.shopPhoto'] = 'Upload 3 photos of the shop';
      if (!biz.shopOwnerPhoto) found['business.shopOwnerPhoto'] = 'Upload Shop + Owner photo';
      if (!biz.bankStatement) found['business.bankStatement'] = 'Upload the bank statement';
      if (!biz.agreement) found['business.agreement'] = 'Upload 3-year Shop / Business Agreement';
      if (biz.guarantorBusinessHomePhotos.filter(Boolean).length < 2) found['business.guarantorBusinessHomePhotos'] = 'Upload 2 Guarantor Business / Home photos';
      if (!biz.guarantorStandingPhoto) found['business.guarantorStandingPhoto'] = 'Upload Guarantor standing photo';
      if (!biz.guarantorStaffSelfie) found['business.guarantorStaffSelfie'] = 'Upload Staff selfie with guarantor';
      if (biz.loanType === 'msme' && !biz.udyamCertificate) found['business.udyamCertificate'] = 'Upload the Udyam certificate';
      if (verif && !verif.aadhaar.present) found['business.aadhaarNumber'] = 'The borrower has no Aadhaar number on record';
      if (!otpId && !okycVerified) found['business.otp'] = "Verify the Aadhaar OTP or borrower's registered mobile OTP";
      if (!/^\d{12}$/.test(biz.guarantorAadhaar.replace(/\D/g, ''))) found['business.guarantorAadhaar'] = 'Enter valid 12-digit Guarantor Aadhaar number';
      if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(biz.guarantorPan.trim().toUpperCase())) found['business.guarantorPan'] = 'Enter valid 10-character Guarantor PAN number';
      if (!/^[6-9]\d{9}$/.test(biz.guarantorMobile.replace(/\D/g, '').slice(-10))) found['business.guarantorMobile'] = 'Enter valid 10-digit Guarantor mobile number';
      if (!biz.guarantorOtpId) found['business.guarantorOtp'] = 'Guarantor phone OTP verification is mandatory';
    }
    if (!form.schemeId) found.schemeId = kind === 'product' ? 'Select the product' : 'Select a loan scheme';
    if (scheme?.civilRequired) {
      const cv = Number(isBusiness ? biz.civilScore : civilScore);
      const key = isBusiness ? 'business.civilScore' : 'civilScore';
      if (!cv || !Number.isInteger(cv) || cv < 300 || cv > 900) {
        found[key] = 'No actual civil check on record. Complete Civil Check first.';
      } else if (scheme.minCivilScore && cv < scheme.minCivilScore) {
        found[key] = `The actual score (${cv}) is below the ${scheme.minCivilScore} this scheme needs`;
      }
    }
    if (!form.amount) found.amount = isGroup ? 'Enter the amount per member' : 'Enter the request amount';
    if (!form.mode) found.mode = 'Select the repayment mode';
    if (!form.term) found.term = 'Enter the loan term';
    else if (scheme && (Number(form.term) < scheme.termMin || Number(form.term) > scheme.termMax)) found.term = `Term must be ${scheme.termMin} to ${scheme.termMax} ${scheme.termUnit}`;
    if (form.rate === '') found.rate = 'Enter the interest rate';
    if (!found.amount && !found.term && !found.rate && !found.mode && previewError) found.amount = previewError;
    setErrors(found);
    if (Object.keys(found).length) return toast.error('Please correct the highlighted fields');
    setConfirm(true);
  }

  async function submit() {
    setSaving(true);
    try {
      const payload = {
        branch: form.branch,
        loanDate: form.loanDate,
        employeeCode: form.employeeCode,
        schemeId: form.schemeId,
        amount: form.amount,
        mode: form.mode,
        term: Number(installments),
        rate: form.rate,
        ...(!isBusiness && scheme?.civilRequired ? { civilScore } : {}),
        ...(isProduct ? { stockProduct: prod.id, quantity: qtyNum } : {}),
        ...(isGroup && extraRows.length ? { additional: extraRows.map((r) => ({ member: r.m.id, stockProduct: r.p.id, quantity: r.qty })) } : {}),
        ...(isGroup ? { group: picked.id, memberIds: effective.map((m) => m.id) } : { member: picked.id }),
        ...((isPersonal || isProduct) ? { otpChallengeId: otpId, visitType, visitPhotos, ...(isPersonal ? { aadhaarOkycVerified: okycVerified, aadhaarOkycData: okycData || undefined } : {}) } : {}),
        ...(isBusiness
          ? { business: { loanType: biz.loanType, businessName: biz.businessName.trim(), gstNumber: biz.gstNumber.trim(), udgamNumber: ['business', 'msme'].includes(biz.loanType) ? biz.udgamNumber.trim() : '', civilScore: Number(biz.civilScore), shopPhotos: biz.shopPhotos, shopOwnerPhoto: biz.shopOwnerPhoto, voterCardNumber: biz.voterCardNumber.trim().toUpperCase(), voterCardPhoto: biz.voterCardPhoto, guarantorBusinessHomePhotos: biz.guarantorBusinessHomePhotos, guarantorStandingPhoto: biz.guarantorStandingPhoto, guarantorStaffSelfie: biz.guarantorStaffSelfie, guarantorAadhaar: biz.guarantorAadhaar.replace(/\D/g, ''), guarantorPan: biz.guarantorPan.trim().toUpperCase(), guarantorMobile: biz.guarantorMobile.replace(/\D/g, '').slice(-10), guarantorOtpChallengeId: biz.guarantorOtpId, bankStatement: biz.bankStatement, itr: biz.itr, agreement: biz.agreement, udyamCertificate: biz.udyamCertificate, otpChallengeId: otpId || undefined, aadhaarOkycVerified: okycVerified, aadhaarOkycData: okycData || undefined, panDetails: verif?.pan?.details || bPanCheck.details || undefined, borrowerPan: bPanInput.trim().toUpperCase() || undefined, borrowerPanDetails: bPanCheck.details || undefined, guarantorOkycVerified: gOkycVerified, guarantorOkycData: gOkycData || undefined } }
          : {}),
      };
      const r = await api.loanRequisitions.create(kind, payload);
      toast.success(`Requisition submitted — ${r.requisition.formId}`);
      navigate('/loan-requisition/list');
    } catch (err) {
      setErrors(err.errors || {});
      setConfirm(false);
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  const b = detail?.borrower;
  const g = detail?.group;
  // Schemes the chosen borrower already has an unfinished loan in are not offered again.
  const runningIds = !isGroup ? b?.runningSchemeIds || [] : [];
  const visibleSchemes = schemes.filter((s) => !runningIds.includes(s.id));
  const hiddenSchemes = schemes.filter((s) => runningIds.includes(s.id));
  // Group loan: the members that are ticked and can get this loan.
  const memberOk = (m) => !m.isBlocked && !m.runningInGroup && !(form.schemeId && m.runningSchemeIds?.includes(form.schemeId));
  const effective = isGroup && g ? g.members.filter((m) => chosen.includes(m.id) && memberOk(m)) : [];
  const sum = preview?.summary;
  const modeUnit = normalizeModes(scheme?.modes).find((m) => m.value === form.mode)?.unit;
  const members = isGroup && g ? effective.length : 1;
  const amountNum = Number(form.amount) || 0;
  const schemeLabel = kind === 'product' ? 'Product' : 'Loan scheme';

  const isSunday = new Date().getDay() === 0;

  return (
    <>
      <PageHeader title={cfg.title} description={cfg.desc} />

      {isSunday && (
        <div className="notice danger" style={{ marginBottom: 14 }}>
          <strong>Sunday Weekly Off:</strong> Loan Requisitions and EMI collections are strictly blocked on Sundays &amp; Company Holidays.
        </div>
      )}
      {errors.guarantorChangeRequired === 'true' && (
        <div className="notice danger" style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <strong>Guarantor Change Required</strong>
            <div>{errors.member || errors.memberIds || 'इस सदस्य के पुराने लोन में दर्ज पति/गारंटर की मृत्यु हो चुकी है। नया लोन रिक्विजिशन बनाने से पहले नया गारंटर जोड़ना अनिवार्य है।'}</div>
          </div>
          <button
            type="button"
            className="btn primary"
            onClick={() => navigate(`/members/guarantor-change${errors.memberId ? `?memberId=${errors.memberId}` : ''}`)}
          >
            Change Guarantor
          </button>
        </div>
      )}

      <form onSubmit={review} noValidate>
        <div className="panel" style={{ padding: 18, marginBottom: 14 }}>
          <h3 className="section-title">Requisition</h3>
          <div className="form-grid">
            <FormField id="formid" label="Form ID" hint="Generated automatically on submit">
              <input id="formid" value="Auto" disabled />
            </FormField>
            <FormField id="branch" label="Branch" required error={errors.branch}>
              <select id="branch" value={form.branch} onChange={setF('branch')}>
                <option value="">Select branch</option>
                {branches.map((x) => <option key={x.id} value={x.id}>{x.code} — {x.name}</option>)}
              </select>
            </FormField>
            <FormField id="loanDate" label="Loan date" hint={adminUser ? 'The working day of the branch. As admin you can choose a back date.' : 'The working day of the branch'}>
              <input id="loanDate" type="date" value={form.loanDate || todayISO()} max={todayISO()} onChange={(e) => setForm((f) => ({ ...f, loanDate: e.target.value }))} readOnly={!adminUser} disabled={!adminUser} style={adminUser ? undefined : { background: '#f1f5f9', cursor: 'not-allowed', color: '#64748b' }} />
            </FormField>
            {isGroup && (
              <EmployeeSelect
                id="filterEmployee"
                branch={form.branch}
                value={form.filterEmployee}
                label="Filter groups by employee"
                required={false}
                autoDefault={false}
                onChange={(code) => { setForm((f) => ({ ...f, filterEmployee: code })); setPicked(null); setDetail(null); }}
              />
            )}
            {isBusiness && (
              <FormField id="loanType" label="Loan type" required error={errors['business.loanType']}>
                <select id="loanType" value={biz.loanType} onChange={(e) => { setB('loanType')(e); clearScheme(); }}>
                  <option value="">Select type</option>
                  <option value="business">Business loan</option>
                  <option value="msme">MSME loan</option>
                </select>
              </FormField>
            )}
            <div className="span-2">
              {isGroup ? (
                <Search
                  id="group" label="Select group" required error={errors.group} placeholder="Search by group code, name or leader"
                  branch={form.branch} value={picked} display={picked ? `${picked.code} — ${picked.name}` : ''}
                  fetchItems={(q) => api.loanRequisitions.groups({ branch: form.branch, employeeCode: form.filterEmployee, q }).then((r) => r.items)}
                  render={(it) => <><strong>{it.code}</strong> — {it.name} <span className="muted">· {it.memberCount} members · {it.employeeCode || 'no employee'}</span></>}
                  onPick={pick}
                />
              ) : (
                <Search
                  id="borrower" label="Select borrower" required error={errors.member} placeholder="Search by member code, name or mobile"
                  branch={form.branch} value={picked} display={picked ? `${picked.code} — ${picked.name}` : ''}
                  fetchItems={(q) => api.loanRequisitions.borrowers({ branch: form.branch, q }).then((r) => r.items)}
                  render={(it) => <><strong>{it.code}</strong> — {it.name} <span className="muted">· {it.mobile}</span></>}
                  onPick={pick}
                />
              )}
            </div>
            <EmployeeSelect
              branch={form.branch}
              value={form.employeeCode}
              error={errors.employeeCode}
              onChange={(code, it) => { setForm((f) => ({ ...f, employeeCode: code, employeeName: it?.name || '' })); setErrors((er) => ({ ...er, employeeCode: undefined })); }}
            />
          </div>
        </div>

        {picked && !isGroup && (
          <div className="panel" style={{ padding: 18, marginBottom: 14 }}>
            <h3 className="section-title">Borrower details (filled automatically)</h3>
            {!b ? <span className="muted">Loading…</span> : (
              <>
                {detail.issues.length > 0 && <div className="notice warn">{detail.issues.map((i) => <div key={i}>{i}</div>)}</div>}
                {!detail.issues.length && detail.unverifiedDocs?.length > 0 && (
                  <div className="notice warn">KYC pending (does not hold back the loan): {detail.unverifiedDocs.map((u) => `${u.label} (${u.status === 'rejected' ? 'Rejected' : 'Pending'})`).join(', ')}</div>
                )}
                <DetailList
                  items={[
                    ['Borrower code', b.code], ['Borrower name', b.name], ['Date of birth', b.dob], ['Age', `${b.age} years`],
                    ['Gender', cap(b.gender)], ['Phone', b.mobile], ...(b.writtenOff ? [['Written off', `Yes — due ${inr(b.writtenOff.due)}`]] : []), ['Member PAN', b.pan || '—'], ['Member voter ID', b.voterId || '—'], ['Guarantor name', b.guarantorName], ['Guarantor phone', b.guarantor?.mobile || '—'], ['Guarantor PAN', b.guarantor?.pan || '—'], ['Guarantor voter ID', b.guarantor?.voterId || '—'],
                    ['Previous loan amount', inr(b.previousLoanAmount)],
                    ['Civil score', b.civilCheck ? `${b.civilCheck.score} (${b.civilCheck.bureau}, ${b.civilCheck.reportDate})` : 'No civil check yet — use Civil Check'],
                    ['Civil charge / fee', b.civilCheck ? inr(b.civilCheck.fee || 0) : '—'],
                    ['Address', b.address],
                    ['Pincode', b.pincode], ['District / State', `${b.district}, ${b.state}`],
                  ]}
                />
              </>
            )}
          </div>
        )}

        {picked && isGroup && (
          <div className="panel" style={{ padding: 18, marginBottom: 14 }}>
            <h3 className="section-title">Group details (filled automatically)</h3>
            {!g ? <span className="muted">Loading…</span> : (
              <>
                {detail.issues.length > 0 && <div className="notice warn">{detail.issues.map((i) => <div key={i}>{i}</div>)}</div>}
                {!detail.issues.length && detail.unverifiedDocs?.length > 0 && (
                  <div className="notice warn">KYC pending (does not hold back the loan): {detail.unverifiedDocs.map((u) => `${u.label} (${u.status === 'rejected' ? 'Rejected' : 'Pending'})`).join(', ')}</div>
                )}
                <DetailList
                  items={[
                    ['Group code', g.code], ['Group name', g.name], ['Group leader', g.leaderName],
                    ['Employee', g.employeeCode ? `${g.employeeCode}${g.employeeName ? ` — ${g.employeeName}` : ''}` : ''],
                    ['Meeting', g.meetingType ? cap(g.meetingType) : ''], ['Members', String(g.memberCount)],
                  ]}
                />
                {g.members.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    <div className="muted small" style={{ marginBottom: 6 }}>
                      Tick the members who get this loan — <strong>{effective.length}</strong> of {g.members.length} selected
                    </div>
                    {errors.memberIds && <div className="field-error" role="alert">{errors.memberIds}</div>}
                    {errors.additional && <div className="field-error" role="alert">{errors.additional}</div>}
                    <div className="muted small" style={{ marginBottom: 6 }}>
                      Each member can also take a product (goods) on top of the loan, up to {EXTRA_PERCENT}% of the loan amount. The EMI of the product is worked out on its actual value only.
                    </div>
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th style={{ width: 40 }}>
                              <input
                                type="checkbox"
                                aria-label="Select all members"
                                checked={g.members.filter(memberOk).length > 0 && g.members.filter(memberOk).every((m) => chosen.includes(m.id))}
                                onChange={(e) => setChosen(e.target.checked ? g.members.filter(memberOk).map((m) => m.id) : [])}
                              />
                            </th>
                            <th>Member code</th><th>Name</th><th>Status</th>
                            <th>Additional product <span className="muted">(up to {EXTRA_PERCENT}%{extraMax ? ` = ${inr(extraMax)}` : ''})</span></th>
                          </tr>
                        </thead>
                        <tbody>
                          {g.members.map((m) => {
                            const ok = memberOk(m);
                            const busy = form.schemeId && m.runningSchemeIds?.includes(form.schemeId);
                            return (
                              <tr key={m.id} style={ok ? undefined : { opacity: 0.6 }}>
                                <td>
                                  <input
                                    type="checkbox"
                                    aria-label={`Select ${m.code}`}
                                    disabled={!ok}
                                    checked={ok && chosen.includes(m.id)}
                                    onChange={() => { setChosen((c) => (c.includes(m.id) ? c.filter((x) => x !== m.id) : [...c, m.id])); setErrors((er) => ({ ...er, memberIds: undefined })); }}
                                  />
                                </td>
                                <td data-label="Code"><strong>{m.code}</strong></td>
                                <td data-label="Name">{m.name}</td>
                                <td data-label="Status">
                                  {m.isBlocked ? <span className="badge danger">Blocked</span> : m.runningInGroup ? <span className="badge grey">Has loan {m.runningInGroup.formId} in this group — product loan only</span> : busy ? <span className="badge grey">Loan in this scheme not finished</span> : <span className="badge green">Eligible</span>}
                                </td>
                                <td data-label="Additional product">
                                  {ok && chosen.includes(m.id) ? (() => {
                                    const e = extras[m.id] || { id: '', qty: '1' };
                                    const p = stock.find((x) => x.id === e.id);
                                    const qty = Number(e.qty) || 0;
                                    const value = p && qty > 0 ? Math.round(p.unitPrice * qty * 100) / 100 : 0;
                                    const idx = extraRows.findIndex((r) => r.m.id === m.id);
                                    const emi = idx >= 0 ? preview?.extras?.[idx] : null;
                                    const over = value > extraMax;
                                    return (
                                      <div style={{ minWidth: 220 }}>
                                        <div style={{ display: 'flex', gap: 6 }}>
                                          <SearchableSelect aria-label={`Additional product for ${m.code}`} value={e.id}
                                            onChange={(ev) => setExtras((x) => ({ ...x, [m.id]: { id: ev.target.value, qty: x[m.id]?.qty || '1' } }))}
                                            disabled={extraMax <= 0}>
                                            <option value="">{extraMax <= 0 ? 'Enter loan amount first' : stock.filter((s) => s.unitPrice <= extraMax).length ? 'None' : `No product within 25% (${inr(extraMax)})`}</option>
                                            {extraMax > 0 && stock.filter((s) => s.unitPrice <= extraMax).map((s) => <option key={s.id} value={s.id}>{s.name} · {inr(s.unitPrice)}</option>)}
                                          </SearchableSelect>
                                          {e.id && (
                                            <input aria-label={`Units for ${m.code}`} inputMode="numeric" style={{ width: 64 }} value={e.qty}
                                              onChange={(ev) => setExtras((x) => ({ ...x, [m.id]: { ...x[m.id], qty: ev.target.value.replace(/\D/g, '').slice(0, 4) } }))} />
                                          )}
                                        </div>
                                        {p && qty > 0 && (
                                          <div className={`small ${over ? 'field-error' : 'muted'}`}>
                                            {over
                                              ? `${inr(value)} is more than ${inr(extraMax)}`
                                              : emi && !emi.error
                                                ? `${inr(value)} · EMI ${inr(emi.installmentAmount)}`
                                                : `${inr(value)}`}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })() : '—'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {isGroup && g && <GroupTopUp members={g.members} stock={stock} onDone={() => pick(picked)} />}

        {(isPersonal || isProduct) && (
          <div className="panel" style={{ padding: 18, marginBottom: 14 }}>
            <h3 className="section-title">Mobile OTP & Visit Verification</h3>
            {!picked ? (
              <div className="muted">Select the borrower first to verify mobile OTP and upload visit photos.</div>
            ) : (
              <div className="form-grid">
                <FormField id="visitOtp" label="Borrower Mobile OTP" required error={errors.otp} className="span-2">
                  <BorrowerOtp member={picked.id} verified={Boolean(otpId)} onVerified={(id) => { setOtpId(id); setErrors((er) => ({ ...er, otp: undefined })); }} onReset={() => setOtpId('')} />
                </FormField>
                {isPersonal && (
                  <FormField id="personalAadhaarOtp" label="Aadhaar Link Mobile OTP (CGPey OKYC)" required error={errors.aadhaarOtp} className="span-2">
                    <InlineAadhaarOkyc
                      memberId={picked.id}
                      alwaysShow
                      buttonLabel="Send Aadhaar OTP"
                      onVerified={(aData) => {
                        setOkycVerified(true);
                        setOkycData(aData);
                        setErrors((er) => ({ ...er, aadhaarOtp: undefined }));
                      }}
                    />
                  </FormField>
                )}
                <FormField id="visitType" label="Visit type" required error={errors.visitType}>
                  <select id="visitType" value={visitType} onChange={(e) => { setVisitType(e.target.value); setErrors((er) => ({ ...er, visitType: undefined })); }}>
                    <option value="">Select visit type</option>
                    <option value="customer_business">Customer Business</option>
                    <option value="customer_home">Customer Home Visit</option>
                  </select>
                </FormField>
                <div />
                {[0, 1, 2].map((i) => (
                  <PhotoField
                    key={i}
                    id={`visitPhoto${i + 1}`}
                    label={i === 2 ? 'Staff selfie photo (with Home / Business)' : `Home / Business photo ${i + 1}`}
                    cameraOnly
                    required
                    value={visitPhotos[i]}
                    error={i === 0 ? errors.visitPhotos : undefined}
                    onChange={(v) => {
                      setVisitPhotos((prev) => prev.map((p, j) => (j === i ? v : p)));
                      setErrors((er) => ({ ...er, visitPhotos: undefined }));
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {isBusiness && (
          <div style={{ display: 'grid', gap: 16, marginBottom: 16 }}>
            {/* 1. Borrower KYC & OTP Verification */}
            <div className="panel" style={{ padding: 18, borderRadius: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
                <h3 className="section-title" style={{ margin: 0 }}>1. Borrower KYC &amp; OTP Verification</h3>
                {picked && verif && (
                  <span className={`badge ${okycVerified || otpId ? 'green' : 'amber'}`}>
                    {okycVerified ? 'Aadhaar OTP Verified' : otpId ? 'Mobile OTP Verified' : 'OTP Pending'}
                  </span>
                )}
              </div>
              {!picked ? (
                <div className="muted" style={{ padding: '8px 0' }}>Select the borrower above to see PAN and Aadhaar verification.</div>
              ) : !verif ? (
                <div className="muted" style={{ padding: '8px 0' }}>Checking verification status…</div>
              ) : (
                <div style={{ display: 'grid', gap: 12 }}>
                  <div style={{ padding: 12, background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                    <div className="detail-label" style={{ marginBottom: 6 }}>PAN Verification</div>
                    <div>
                      {!verif.pan.present ? (
                        <div>
                          <span className="badge danger" style={{ marginBottom: 8, display: 'inline-block' }}>PAN missing on member — enter &amp; verify below</span>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 4 }}>
                            <input
                              id="borrowerPanFill"
                              maxLength={10}
                              placeholder="Enter 10-digit PAN (e.g. ABCDE1234F)"
                              value={bPanInput}
                              style={{ flex: 1 }}
                              onChange={(e) => {
                                const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
                                setBPanInput(v);
                                setBPanCheck({ busy: false, details: null, error: '' });
                                setErrors((er) => ({ ...er, 'business.borrowerPan': undefined }));
                              }}
                            />
                            {/^[A-Z]{5}\d{4}[A-Z]$/.test(bPanInput) && (
                              <button
                                type="button"
                                className={`btn sm ${bPanCheck.details ? 'success' : 'secondary'}`}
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
                                style={{ whiteSpace: 'nowrap' }}
                              >
                                {bPanCheck.busy ? 'Checking…' : bPanCheck.details ? '✓ Verified' : 'Verify PAN'}
                              </button>
                            )}
                          </div>
                          {errors['business.borrowerPan'] && <div className="field-error" role="alert">{errors['business.borrowerPan']}</div>}
                          {bPanCheck.error && <div className="field-error" role="alert">{bPanCheck.error}</div>}
                          {bPanCheck.details && <div style={{ marginTop: 8 }}><PanDetailsCard details={bPanCheck.details} /></div>}
                        </div>
                      ) : verif.pan.verified ? <span className="badge green">Verified{verif.pan.holderName ? ` — ${verif.pan.holderName}` : ''}</span>
                        : verif.pan.formatOk ? <span className="badge grey">Format valid</span>
                          : <span className="badge danger">PAN is not valid</span>}
                    </div>
                    {verif.pan.details && !verif.pan.details.error && <div style={{ marginTop: 8 }}><PanDetailsCard details={verif.pan.details} /></div>}
                  </div>

                  <div style={{ padding: 12, background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                    <div className="detail-label" style={{ marginBottom: 4 }}>Aadhaar Number</div>
                    <div>
                      <strong>{verif.aadhaar.masked || '—'}</strong> <span className="muted small">(from registration)</span>
                    </div>
                    {errors['business.aadhaarNumber'] && <div className="field-error" role="alert">{errors['business.aadhaarNumber']}</div>}
                  </div>

                  <div style={{ padding: 12, background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                    <div className="detail-label" style={{ marginBottom: 6 }}>Aadhaar Link OTP (CGPey OKYC)</div>
                    <InlineAadhaarOkyc
                      memberId={picked.id}
                      alwaysShow
                      buttonLabel="Verify Aadhaar OTP"
                      onVerified={(aData) => {
                        setOkycVerified(true);
                        setOkycData(aData);
                        setErrors((er) => ({ ...er, 'business.otp': undefined }));
                      }}
                    />
                    {errors['business.otp'] && <div className="field-error" role="alert">{errors['business.otp']}</div>}
                  </div>

                  <div style={{ padding: 12, background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                    <div className="detail-label" style={{ marginBottom: 6 }}>Mobile OTP (Optional fallback)</div>
                    <BorrowerOtp member={picked.id} verified={Boolean(otpId)} onVerified={setOtpId} onReset={() => setOtpId('')} />
                  </div>
                </div>
              )}
            </div>

            {/* 2. Business Details & Voter ID */}
            <div className="panel" style={{ padding: 18, borderRadius: 12 }}>
              <h3 className="section-title" style={{ marginBottom: 14 }}>2. Business Details &amp; Registration</h3>
              <div className="form-grid" style={{ gap: 14 }}>
                <FormField id="businessName" label="Business name" required error={errors['business.businessName']}>
                  <input id="businessName" value={biz.businessName} onChange={setB('businessName')} maxLength={100} />
                </FormField>
                <FormField id="civilScore" label="Civil score" required error={errors['business.civilScore']}
                  hint={detail?.borrower?.civilCheck ? `Actual check score: ${detail.borrower.civilCheck.score} (${detail.borrower.civilCheck.reportDate})` : 'No civil check on record. Complete Civil Check first.'}>
                  <input id="civilScore" value={biz.civilScore || ''} readOnly disabled placeholder="No civil check on record" />
                </FormField>
                {['msme', 'business'].includes(biz.loanType) && (
                  <FormField id="udgamNumber" label="Udyam number" required error={errors['business.udgamNumber']}>
                    <input id="udgamNumber" value={biz.udgamNumber} onChange={(e) => { setBiz((x) => ({ ...x, udgamNumber: e.target.value.toUpperCase() })); setErrors((er) => ({ ...er, 'business.udgamNumber': undefined })); }} maxLength={30} />
                  </FormField>
                )}
                <FormField id="gstNumber" label="GST number" required error={errors['business.gstNumber'] || (gstInfo && gstInfo.ok === false ? gstInfo.message : '')}
                  hint={gstInfo?.ok ? `✓ Valid GST number (${gstInfo.gstStatus || 'Active'})${gstInfo.businessName ? ` — ${gstInfo.businessName}` : ''}${gstInfo.panMatched ? ', PAN matches the borrower' : ''}` : 'Required: 15 characters, e.g. 27ABCPD1234F1ZC'}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input id="gstNumber" style={{ flex: 1 }} value={biz.gstNumber} onChange={(e) => { setBiz((x) => ({ ...x, gstNumber: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15) })); setErrors((er) => ({ ...er, 'business.gstNumber': undefined })); }} maxLength={15} />
                    {biz.gstNumber.length === 15 && (
                      <button
                        type="button"
                        className={`btn sm ${gstInfo?.ok ? 'success' : 'secondary'}`}
                        onClick={() => api.loanRequisitions.gst(biz.gstNumber, picked?.id).then((r) => setGstInfo(r)).catch((err) => setGstInfo({ ok: false, message: err.message || 'GST verification failed' }))}
                        style={{ whiteSpace: 'nowrap' }}
                      >
                        {gstInfo?.ok ? '✓ Verified' : 'Verify GST'}
                      </button>
                    )}
                  </div>
                  {gstInfo?.ok && <GstDetailsCard details={gstInfo.details || gstInfo} />}
                </FormField>
                <FormField id="voterCardNumber" label="Voter Card number (Optional)" error={errors['business.voterCardNumber']}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      id="voterCardNumber"
                      value={biz.voterCardNumber}
                      style={{ flex: 1 }}
                      onChange={(e) => {
                        setBiz((x) => ({ ...x, voterCardNumber: e.target.value.toUpperCase() }));
                        setErrors((er) => ({ ...er, 'business.voterCardNumber': undefined }));
                        setVoterCheck({ busy: false, details: null, error: '' });
                      }}
                      maxLength={20}
                    />
                    {biz.voterCardNumber.trim().length >= 6 && (
                      <button
                        type="button"
                        className={`btn sm ${voterCheck.details ? 'success' : 'secondary'}`}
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
                        style={{ whiteSpace: 'nowrap' }}
                      >
                        {voterCheck.busy ? 'Checking…' : voterCheck.details ? '✓ Verified' : 'Verify Voter ID'}
                      </button>
                    )}
                  </div>
                  <VoterDetailsCard details={voterCheck.details} busy={voterCheck.busy} error={voterCheck.error} />
                </FormField>
                <PhotoField id="voterCardPhoto" label="Voter Card photo (Optional)" cameraOnly value={biz.voterCardPhoto} error={errors['business.voterCardPhoto']}
                  onChange={(v) => { setBiz((x) => ({ ...x, voterCardPhoto: v })); setErrors((er) => ({ ...er, 'business.voterCardPhoto': undefined })); }} />
              </div>

              <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid #e2e8f0' }}>
                <h4 className="section-title" style={{ fontSize: 14, marginBottom: 10 }}>Business Documents</h4>
                <div className="form-grid" style={{ gap: 14 }}>
                  <DocumentField id="bankStatement" label="Bank statement" required value={biz.bankStatement} name={biz.bankStatementName} error={errors['business.bankStatement']}
                    onChange={(v, n) => { setBiz((x) => ({ ...x, bankStatement: v, bankStatementName: n })); setErrors((er) => ({ ...er, 'business.bankStatement': undefined })); }} />
                  <DocumentField id="itr" label="ITR (income tax return)" value={biz.itr} name={biz.itrName} error={errors['business.itr']}
                    onChange={(v, n) => { setBiz((x) => ({ ...x, itr: v, itrName: n })); setErrors((er) => ({ ...er, 'business.itr': undefined })); }} />
                  <DocumentField id="agreement" label="Shop / business agreement (3-year old)" required value={biz.agreement} name={biz.agreementName} error={errors['business.agreement']}
                    onChange={(v, n) => { setBiz((x) => ({ ...x, agreement: v, agreementName: n })); setErrors((er) => ({ ...er, 'business.agreement': undefined })); }} />
                  <DocumentField id="udyamCertificate" label="Udyam certificate" required={biz.loanType === 'msme'} value={biz.udyamCertificate} name={biz.udyamCertificateName} error={errors['business.udyamCertificate']}
                    onChange={(v, n) => { setBiz((x) => ({ ...x, udyamCertificate: v, udyamCertificateName: n })); setErrors((er) => ({ ...er, 'business.udyamCertificate': undefined })); }} />
                </div>
              </div>

              <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid #e2e8f0' }}>
                <h4 className="section-title" style={{ fontSize: 14, marginBottom: 10 }}>Shop &amp; Owner Photos</h4>
                <div className="form-grid" style={{ gap: 14 }}>
                  {[0, 1, 2].map((i) => (
                    <PhotoField key={i} id={`shopPhoto${i + 1}`} label={i === 2 ? 'Staff + shop photo' : `Shop photo ${i + 1}`} cameraOnly required value={biz.shopPhotos[i]} error={i === 0 ? errors['business.shopPhoto'] : undefined}
                      onChange={(v) => { setBiz((x) => ({ ...x, shopPhotos: x.shopPhotos.map((p, j) => (j === i ? v : p)) })); setErrors((er) => ({ ...er, 'business.shopPhoto': undefined })); }} />
                  ))}
                  <PhotoField id="shopOwnerPhoto" label="Shop + Owner photo" cameraOnly required value={biz.shopOwnerPhoto} error={errors['business.shopOwnerPhoto']}
                    onChange={(v) => { setBiz((x) => ({ ...x, shopOwnerPhoto: v })); setErrors((er) => ({ ...er, 'business.shopOwnerPhoto': undefined })); }} />
                </div>
              </div>
            </div>

            {/* 3. Guarantor Verification & Photos */}
            <div className="panel" style={{ padding: 18, borderRadius: 12 }}>
              <h3 className="section-title" style={{ marginBottom: 10 }}>3. Guarantor Verification &amp; Photos</h3>
              {picked && (
                <div className="small" style={{ marginBottom: 14, padding: '8px 12px', background: '#f8fafc', borderRadius: 8, border: '1px solid #e2e8f0' }}>
                  <strong>Guarantor on Record:</strong> {detail?.borrower?.guarantor?.name || verif?.guarantor?.name || '—'} ·{' '}
                  <strong>Aadhaar:</strong> {verif?.guarantor?.aadhaarMasked || (detail?.borrower?.guarantor?.aadhaar ? `XXXX XXXX ${String(detail.borrower.guarantor.aadhaar).slice(-4)}` : 'Not on record')} ·{' '}
                  <strong>PAN:</strong> {verif?.guarantor?.panNumber || detail?.borrower?.guarantor?.pan || 'Not on record'}
                </div>
              )}
              <div className="form-grid" style={{ gap: 14 }}>
                <FormField id="guarantorAadhaar" label="Guarantor Aadhaar number &amp; OKYC" required error={errors['business.guarantorAadhaar']} hint={verif?.guarantor?.aadhaarVerified ? 'Already verified on Member record' : '12-digit Aadhaar number of Guarantor (verify with Aadhaar OTP)'}>
                  <input
                    id="guarantorAadhaar"
                    inputMode="numeric"
                    maxLength={12}
                    value={biz.guarantorAadhaar}
                    onChange={(e) => {
                      const v = e.target.value.replace(/\D/g, '').slice(0, 12);
                      setBiz((x) => ({ ...x, guarantorAadhaar: v }));
                      setErrors((er) => ({ ...er, 'business.guarantorAadhaar': undefined }));
                    }}
                  />
                  {verif?.guarantor?.aadhaarVerified ? (
                    <div style={{ marginTop: 6 }}>
                      <span className="badge green">✓ Guarantor Aadhaar Verified ({verif.guarantor.aadhaarMasked})</span>
                      {verif.guarantor.aadhaarDetails && <div style={{ marginTop: 6 }}><AadhaarOkycCard data={verif.guarantor.aadhaarDetails} title="Guarantor Aadhaar OKYC" /></div>}
                    </div>
                  ) : (
                    <div style={{ marginTop: 6 }}>
                      <InlineAadhaarOkyc
                        aadhaarNumber={biz.guarantorAadhaar}
                        alwaysShow
                        buttonLabel="Send Guarantor Aadhaar OTP"
                        onVerified={(aData) => {
                          setGOkycVerified(true);
                          setGOkycData(aData);
                        }}
                      />
                    </div>
                  )}
                </FormField>
                <FormField id="guarantorPan" label="Guarantor PAN number" required error={errors['business.guarantorPan']} hint="10-character PAN of Guarantor">
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      id="guarantorPan"
                      maxLength={10}
                      style={{ flex: 1 }}
                      value={biz.guarantorPan}
                      onChange={(e) => {
                        const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
                        setBiz((x) => ({ ...x, guarantorPan: v }));
                        setErrors((er) => ({ ...er, 'business.guarantorPan': undefined }));
                        setGPanCheck({ busy: false, details: null, error: '' });
                      }}
                    />
                    {/^[A-Z]{5}\d{4}[A-Z]$/.test(biz.guarantorPan) && (
                      <button
                        type="button"
                        className={`btn sm ${gPanCheck.details ? 'success' : 'secondary'}`}
                        disabled={gPanCheck.busy}
                        onClick={async () => {
                          setGPanCheck({ busy: true, details: null, error: '' });
                          try {
                            const res = await api.verify.panDetailed(biz.guarantorPan);
                            setGPanCheck({ busy: false, details: res?.data || res, error: '' });
                          } catch (err) {
                            setGPanCheck({ busy: false, details: null, error: err.message || 'PAN verification failed' });
                          }
                        }}
                        style={{ whiteSpace: 'nowrap' }}
                      >
                        {gPanCheck.busy ? 'Checking…' : gPanCheck.details ? '✓ Verified' : 'Verify PAN'}
                      </button>
                    )}
                  </div>
                  {gPanCheck.error && <div className="field-error" role="alert">{gPanCheck.error}</div>}
                  {gPanCheck.details && <PanDetailsCard details={gPanCheck.details} title="Guarantor PAN Detailed" />}
                </FormField>
                <FormField id="guarantorMobile" label="Guarantor Mobile &amp; OTP (Mandatory)" required error={errors['business.guarantorMobile'] || errors['business.guarantorOtp']} className="span-2">
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
                    <input
                      id="guarantorMobile"
                      inputMode="numeric"
                      maxLength={10}
                      style={{ flex: '1 1 180px', maxWidth: 240 }}
                      placeholder="10-digit Guarantor mobile"
                      value={biz.guarantorMobile}
                      onChange={(e) => {
                        const v = e.target.value.replace(/\D/g, '').slice(0, 10);
                        setBiz((x) => ({ ...x, guarantorMobile: v, guarantorOtpId: '' }));
                        setErrors((er) => ({ ...er, 'business.guarantorMobile': undefined, 'business.guarantorOtp': undefined }));
                      }}
                    />
                    <GuarantorPhoneOtp
                      mobile={biz.guarantorMobile}
                      verified={Boolean(biz.guarantorOtpId)}
                      onVerified={(id) => {
                        setBiz((x) => ({ ...x, guarantorOtpId: id }));
                        setErrors((er) => ({ ...er, 'business.guarantorOtp': undefined }));
                      }}
                      onReset={() => setBiz((x) => ({ ...x, guarantorOtpId: '' }))}
                    />
                  </div>
                </FormField>
              </div>

              <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid #e2e8f0' }}>
                <h4 className="section-title" style={{ fontSize: 14, marginBottom: 10 }}>Guarantor Photos</h4>
                <div className="form-grid" style={{ gap: 14 }}>
                  {[0, 1].map((i) => (
                    <PhotoField key={`gbh-${i}`} id={`guarantorBizHome${i + 1}`} label={`Guarantor Business / Home photo ${i + 1}`} cameraOnly required value={biz.guarantorBusinessHomePhotos[i]} error={i === 0 ? errors['business.guarantorBusinessHomePhotos'] : undefined}
                      onChange={(v) => { setBiz((x) => ({ ...x, guarantorBusinessHomePhotos: x.guarantorBusinessHomePhotos.map((p, j) => (j === i ? v : p)) })); setErrors((er) => ({ ...er, 'business.guarantorBusinessHomePhotos': undefined })); }} />
                  ))}
                  <PhotoField id="guarantorStandingPhoto" label="Guarantor standing photo" cameraOnly required value={biz.guarantorStandingPhoto} error={errors['business.guarantorStandingPhoto']}
                    onChange={(v) => { setBiz((x) => ({ ...x, guarantorStandingPhoto: v })); setErrors((er) => ({ ...er, 'business.guarantorStandingPhoto': undefined })); }} />
                  <PhotoField id="guarantorStaffSelfie" label="Staff selfie (with Guarantor)" cameraOnly required value={biz.guarantorStaffSelfie} error={errors['business.guarantorStaffSelfie']}
                    onChange={(v) => { setBiz((x) => ({ ...x, guarantorStaffSelfie: v })); setErrors((er) => ({ ...er, 'business.guarantorStaffSelfie': undefined })); }} />
                </div>
              </div>
            </div>
          </div>
        )}

        {isProduct && (
          <div className="panel" style={{ padding: 18, marginBottom: 14 }}>
            <h3 className="section-title">Stock product</h3>
            <div className="form-grid">
              <FormField id="stockProduct" label="Select stock product" required error={errors.stockProduct} className="span-2"
                hint={stock.length ? undefined : 'No product is in stock in this branch. Add it under Stock → Stock Product Master, or order it from the admin under Product Orders.'}>
                <SearchableSelect id="stockProduct" value={prod.id} onChange={(e) => {
                  const nextProd = stock.find((s) => s.id === e.target.value);
                  const curQty = Number(prod.qty) || 1;
                  const nextQty = nextProd && nextProd.stockQty > 0 ? String(Math.min(curQty, nextProd.stockQty)) : '1';
                  setProd((p) => ({ ...p, id: e.target.value, qty: nextQty }));
                  setErrors((er) => ({ ...er, stockProduct: undefined, quantity: undefined }));
                }}>
                  <option value="">{stock.length ? 'Select product' : 'No product in stock'}</option>
                  {stock.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}{p.category ? ` (${p.category})` : ''} · {inr(p.unitPrice)} · {p.stockQty} in stock</option>)}
                </SearchableSelect>
              </FormField>
              <FormField id="quantity" label="Number of units" required error={errors.quantity} hint={product ? `${inr(product.unitPrice)} per unit · Max ${product.stockQty}` : undefined}>
                <input id="quantity" type="number" min={1} max={product?.stockQty || 1} inputMode="numeric" value={prod.qty} disabled={!product}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/\D/g, '').slice(0, 6);
                    if (!raw) {
                      setProd((p) => ({ ...p, qty: '' }));
                      setErrors((er) => ({ ...er, quantity: undefined }));
                      return;
                    }
                    const num = parseInt(raw, 10);
                    const maxQty = product?.stockQty || 0;
                    if (maxQty > 0 && num > maxQty) {
                      setProd((p) => ({ ...p, qty: String(maxQty) }));
                      setErrors((er) => ({ ...er, quantity: `Only ${maxQty} in stock` }));
                      return;
                    }
                    setProd((p) => ({ ...p, qty: String(Math.max(1, num)) }));
                    setErrors((er) => ({ ...er, quantity: undefined }));
                  }}
                  onBlur={() => {
                    if (!prod.qty || Number(prod.qty) < 1) setProd((p) => ({ ...p, qty: '1' }));
                  }}
                />
              </FormField>
              <FormField id="productValue" label="Value of the goods (loan amount)">
                <input id="productValue" value={product && qtyNum > 0 ? inr(product.unitPrice * qtyNum) : ''} disabled placeholder="Auto" />
              </FormField>
            </div>
          </div>
        )}

        <div className="panel" style={{ padding: 18, marginBottom: 14 }}>
          <h3 className="section-title">{kind === 'product' ? 'Product loan scheme' : 'Scheme detail'}</h3>
          <div className="form-grid">
            <FormField id="schemeId" label={schemeLabel} required error={errors.schemeId} className="span-2"
              hint={isBusiness && !biz.loanType ? 'Select the loan type first' : undefined}>
              <SearchableSelect id="schemeId" value={form.schemeId} onChange={chooseScheme} disabled={isBusiness && !biz.loanType}>
                <option value="">{visibleSchemes.length ? `Select ${schemeLabel.toLowerCase()}` : `No ${schemeLabel.toLowerCase()} available`}</option>
                {visibleSchemes.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
              </SearchableSelect>
            </FormField>
            {scheme?.civilRequired && <div className="span-2"><CivilMatch scheme={scheme} profile={detail?.borrower?.civilCheck} /></div>}
            {scheme?.civilRequired && !isBusiness && (
              <FormField id="civilScoreScheme" label="Civil score" required error={errors.civilScore}
                hint={detail?.borrower?.civilCheck ? `Actual check score: ${detail.borrower.civilCheck.score} (${detail.borrower.civilCheck.reportDate})` : 'No civil check on record. Complete Civil Check first.'}>
                <input id="civilScoreScheme" value={civilScore || ''} readOnly disabled placeholder="No civil check on record" />
              </FormField>
            )}
            {hiddenSchemes.length > 0 && (
              <div className="notice warn span-2">
                Not offered, because {b?.name || 'this borrower'} already has a loan in {hiddenSchemes.length === 1 ? 'it' : 'them'} that is not finished: {hiddenSchemes.map((s) => s.name).join(', ')}.
              </div>
            )}
          </div>

          {scheme && (
            <>
              <div style={{ margin: '12px 0' }}>
                <DetailList
                  items={[
                    ['Amount', `${inr(scheme.amountMin)} – ${inr(scheme.amountMax)}${isGroup ? ' per member' : ''}`],
                    ['Term', `${scheme.termMin} – ${scheme.termMax} ${scheme.termUnit}`],
                    ['Interest', `${scheme.roiMin}% – ${scheme.roiMax}% p.a. (${scheme.calculationType})`],
                    ['Age', `${scheme.ageMin} – ${scheme.ageMax} years`],
                    ['Repayment', normalizeModes(scheme.modes).map((m) => m.label).join(', ')],
                    ['Security', scheme.securityType === 'none' ? 'None' : `${scheme.securityType.replace('_', ' ')} (${scheme.securityDeposit?.type === 'fixed' ? inr(scheme.securityDeposit.value) : `${scheme.securityDeposit?.value ?? scheme.securityPercent}%`})`],
                  ]}
                />
              </div>
              <div className="form-grid">
                <FormField id="amount" label={isGroup ? 'Request amount per member (₹)' : isProduct ? 'Requisition amount (₹) — price × units' : 'Request amount (₹)'} required error={errors.amount}>
                  <input id="amount" inputMode="decimal" value={form.amount} disabled={isProduct} onChange={(e) => { setForm((f) => ({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })); setErrors((er) => ({ ...er, amount: undefined })); }} />
                </FormField>
                <FormField id="mode" label="Repayment mode" required error={errors.mode}>
                  <select id="mode" value={form.mode} onChange={setF('mode')}>
                    <option value="">Select mode</option>
                    {normalizeModes(scheme.modes).map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </FormField>
                <FormField id="term" label={`Loan term (${scheme.termUnit})`} required error={errors.term}
                  hint={scheme.termMin === scheme.termMax ? 'Fixed by the scheme' : `Between ${scheme.termMin} and ${scheme.termMax} ${scheme.termUnit}`}>
                  <input id="term" inputMode="numeric" value={form.term} disabled={scheme.termMin === scheme.termMax}
                    onChange={(e) => { setForm((f) => ({ ...f, term: e.target.value.replace(/\D/g, '') })); setErrors((er) => ({ ...er, term: undefined })); }} />
                </FormField>
                <FormField id="installments" label="Number of installments" hint={!form.mode ? 'Select the repayment mode' : evenSplit ? 'Calculated from the term and the repayment mode' : 'Calculated and rounded to the nearest whole installment'}>
                  <input id="installments" value={installments ? `${installments}${modeUnit ? ` ${modeUnit}s` : ''}` : ''} disabled placeholder="Auto" />
                </FormField>
                <FormField id="rate" label="Interest rate (% p.a.)" required error={errors.rate}
                  hint={scheme.roiMin === scheme.roiMax ? 'Fixed by the scheme' : `Between ${scheme.roiMin}% and ${scheme.roiMax}%`}>
                  <input id="rate" inputMode="decimal" value={form.rate} disabled={scheme.roiMin === scheme.roiMax}
                    onChange={(e) => { setForm((f) => ({ ...f, rate: e.target.value.replace(/[^\d.]/g, '') })); setErrors((er) => ({ ...er, rate: undefined })); }} />
                </FormField>
              </div>

              <div style={{ marginTop: 14 }}>
                {previewError && <div className="field-error" role="alert">{previewError}</div>}
                {sum && (
                  <div className="notice ok">
                    <strong>EMI {inr(sum.installmentAmount)}</strong>{isGroup ? ' per member' : ''} × {sum.installments} {modeUnit ? `${modeUnit}s` : 'installments'}
                    {' = '}<strong>{inr(sum.totalPayable)}</strong>
                    {sum.lastInstallmentAmount !== sum.installmentAmount && <span className="muted"> (the last installment is {inr(sum.lastInstallmentAmount)})</span>}
                    {isGroup && g && <> · <strong>Group total {inr(amountNum * members)}</strong> for {members} members</>}
                  </div>
                )}
                {sum && (
                  <div className="table-wrap" style={{ marginTop: 10, maxWidth: 460 }}>
                    <table className="data-table">
                      <thead><tr><th>Repayment{isGroup ? ' (per member)' : ''}</th><th className="num">Amount</th></tr></thead>
                      <tbody>
                        <tr><td>Total principal</td><td className="num">{inr(sum.totalPayable - sum.totalInterest)}</td></tr>
                        <tr><td>Total interest</td><td className="num">{inr(sum.totalInterest)}</td></tr>
                        <tr>
                          <td><strong>Total payable</strong> (EMI {inr(sum.installmentAmount)} × {sum.installments})</td>
                          <td className="num"><strong>{inr(sum.totalPayable)}</strong></td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}
                {preview?.charges && (
                  <div className="table-wrap" style={{ marginTop: 10, maxWidth: 460 }}>
                    <table className="data-table">
                      <thead><tr><th>Charges{isGroup ? ' (per member)' : ''}</th><th className="num">Amount</th></tr></thead>
                      <tbody>
                        <tr><td>Processing fee</td><td className="num">{inr(preview.charges.processingFee)}</td></tr>
                        <tr><td>File charge</td><td className="num">{inr(preview.charges.fileCharge || 0)}</td></tr>
                        <tr><td>Insurance fee</td><td className="num">{inr(preview.charges.cost)}</td></tr>
                        <tr>
                          <td>Security amount{preview.charges.securityType && preview.charges.securityType !== 'none' ? ` (${preview.charges.securityType.replace('_', ' ')})` : ''}</td>
                          <td className="num">{inr(preview.charges.securityAmount)}</td>
                        </tr>
                        <tr>
                          <td><strong>Total charges</strong></td>
                          <td className="num"><strong>{inr(preview.charges.processingFee + (preview.charges.fileCharge || 0) + preview.charges.cost + preview.charges.securityAmount)}</strong></td>
                        </tr>
                        <tr>
                          <td>{isGroup ? 'Loan amount (per member)' : 'Loan requisition amount'}</td>
                          <td className="num">{inr(amountNum)}</td>
                        </tr>
                        <tr style={{ background: 'var(--surface-2, #f4f7f7)' }}>
                          <td><strong>Cash {isGroup ? 'per member ' : ''}(amount − security − processing − insurance)</strong></td>
                          <td className="num"><strong>{inr(preview.cash)}</strong></td>
                        </tr>
                        {isGroup && g && (
                          <tr>
                            <td><strong>Total cash for {members} member{members === 1 ? '' : 's'}</strong></td>
                            <td className="num"><strong>{inr(preview.cash * members)}</strong></td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="submit" className="btn primary" disabled={isSunday}>{isSunday ? 'Blocked on Sundays' : 'Review & submit'}</button>
        </div>
      </form>

      <Modal
        open={confirm}
        title={`Confirm ${cfg.title.toLowerCase()}`}
        onClose={() => setConfirm(false)}
        busy={saving}
        footer={
          <>
            <button className="btn" onClick={() => setConfirm(false)} disabled={saving}>Back</button>
            <button className="btn primary" onClick={submit} disabled={saving}>{saving ? 'Submitting…' : 'Confirm & submit'}</button>
          </>
        }
      >
        {picked && scheme && sum && (
          <DetailList
            items={[
              [isGroup ? 'Group' : 'Borrower', `${picked.code} — ${picked.name}`], ['Branch', branches.find((x) => x.id === form.branch)?.name],
              ['Loan date', form.loanDate], ['Staff Name', form.employeeName ? `${form.employeeName} (${form.employeeCode})` : (form.employeeCode || '—')],
              ...(isBusiness ? [['Loan type', biz.loanType === 'msme' ? 'MSME loan' : 'Business loan'], ['Business', biz.businessName], ['Civil score', biz.civilScore]] : []),
              [schemeLabel, `${scheme.code} — ${scheme.name}`],
              [isGroup ? 'Amount per member' : 'Request amount', inr(amountNum)],
              ...(isGroup && g ? [['Members getting the loan', effective.map((m) => m.code).join(', ')], ['Number of members', String(members)], ['Group total', inr(amountNum * members)]] : []),
              ...(isGroup && extraRows.length ? [['Additional products', extraRows.map((r, i) => `${r.m.code}: ${r.p.name} × ${r.qty} = ${inr(r.value)}${preview?.extras?.[i]?.installmentAmount ? ` (EMI ${inr(preview.extras[i].installmentAmount)})` : ''}`).join('; ')]] : []),
              ['Loan term', `${form.term} ${scheme.termUnit}`],
              ['Mode & installments', `${normalizeModes(scheme?.modes).find((m) => m.value === form.mode)?.label || form.mode}, ${installments} installments`],
              ['Interest rate', `${form.rate}% p.a.`], ['EMI', inr(sum.installmentAmount)], ['Total payable', inr(sum.totalPayable)],
              ...(preview?.charges ? [['Processing fee', inr(preview.charges.processingFee)], ['File charge', inr(preview.charges.fileCharge || 0)], ['Insurance fee', inr(preview.charges.cost)], ['Security amount', inr(preview.charges.securityAmount)], [isGroup ? 'Cash per member' : 'Cash in hand', inr(preview.cash)]] : []),
              ...(preview?.charges && isGroup ? [['Total cash', inr(preview.cash * members)]] : []),
            ]}
          />
        )}
      </Modal>
    </>
  );
}

export const PersonalLoanRequisition = () => <RequisitionForm kind="personal" />;
export const BusinessLoanRequisition = () => <RequisitionForm kind="business" />;
export const ProductLoanRequisition = () => <RequisitionForm kind="product" />;
export default PersonalLoanRequisition;
