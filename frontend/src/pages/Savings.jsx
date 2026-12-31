import BankAccountSelect from '../components/BankAccountSelect.jsx';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { canDo } from '../config/nav.js';
import FormField from '../components/ui/FormField.jsx';
import Modal from '../components/ui/Modal.jsx';
import Pagination from '../components/ui/Pagination.jsx';
import { EmptyState, ErrorState, PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import useDebounce from '../hooks/useDebounce.js';

const LIMIT = 25;
const REQUESTERS = ['super_admin', 'admin', 'branch_manager', 'accountant'];
const MODE_LABEL = { cash: 'Cash', bank: 'Bank transfer', upi: 'UPI', cheque: 'Cheque' };
const KIND_LABEL = { withdraw: 'Withdrawal', adjust: 'Adjusted against EMI' };
const TONE = { pending: 'grey', awaiting_otp: 'grey', completed: 'green', rejected: 'danger' };
// the stages that wait for somebody are shown bold and in colour (amber: the admin has to decide, blue: the member's OTP is to be verified)
const STAGE_STYLE = {
  pending: { background: '#fef3c7', color: '#92400e', border: '1px solid #f59e0b', fontWeight: 800 },
  awaiting_otp: { background: '#dbeafe', color: '#1e3a8a', border: '1px solid #3b82f6', fontWeight: 800 },
  completed: { fontWeight: 700 },
  rejected: { fontWeight: 700 },
};
const STAGE_LABEL = { pending: 'Pending admin approval', awaiting_otp: 'Approved — OTP pending', completed: 'Completed', rejected: 'Rejected' };
const inr = (n) => (n === null || n === undefined || Number.isNaN(n) ? '—' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const dmy = (s) => (s ? new Date(s.length === 10 ? `${s}T00:00:00` : s).toLocaleDateString('en-IN') : '—');
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');

// Branch, from date and to date (and a search) that the two lists share.
function useFilters() {
  const [f, setF] = useState({ branch: '', from: '', to: '', search: '' });
  const [branches, setBranches] = useState([]);
  useEffect(() => {
    api.groups.branchOptions().then((r) => setBranches(r.items)).catch(() => {});
  }, []);
  return { f, set: (patch) => setF((x) => ({ ...x, ...patch })), branches };
}

function FilterBar({ f, set, branches, children }) {
  const has = f.branch || f.from || f.to || f.search;
  return (
    <div className="toolbar" style={{ flexWrap: 'wrap' }}>
      <input type="search" className="toolbar-search" placeholder="Search member code, name or Loan ID" value={f.search} onChange={(e) => set({ search: e.target.value })} aria-label="Search" />
      {branches.length > 1 && (
        <select value={f.branch} onChange={(e) => set({ branch: e.target.value })} aria-label="Branch">
          <option value="">All branches</option>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}
        </select>
      )}
      <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>From <input type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} aria-label="From date" /></label>
      <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>To <input type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} aria-label="To date" /></label>
      {children}
      {has && <button className="btn" onClick={() => set({ branch: '', from: '', to: '', search: '' })}>Clear</button>}
    </div>
  );
}

// ---- Admin-only Modal to edit a member's security deposit amount ---------------------------------------------------------
function EditSecurityModal({ target, onClose, onSaved }) {
  const toast = useToast();
  const [amount, setAmount] = useState(String(target.currentAmount ?? ''));
  const [remark, setRemark] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e) {
    e?.preventDefault();
    const num = Number(amount);
    if (!Number.isFinite(num) || num < 0) {
      setError('Enter a valid amount (0 or more)');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await api.savings.updateMemberSecurity(target.memberId, {
        amount,
        loanPaymentId: target.loanPaymentId || undefined,
        remark: remark.trim(),
      });
      toast.success(`Security updated for ${r.memberCode}: ${inr(r.previousTotal)} → ${inr(r.newTotal)}`);
      onSaved(r);
    } catch (err) {
      setError(err.errors?.amount || err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={target.loanId ? `Edit Security — ${target.memberCode} (${target.loanId})` : `Edit Member Security — ${target.memberCode}`}
      onClose={onClose}
      busy={busy}
      footer={(
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save Security'}</button>
        </>
      )}
    >
      <form onSubmit={save}>
        <p className="muted small" style={{ marginTop: 0 }}>
          Member: <strong>{target.memberCode} — {target.memberName}</strong>
          {target.loanId ? ` · Loan ${target.loanId}` : ' (Member total across loans)'}
        </p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          <span className="badge grey">Current: {inr(target.currentAmount)}</span>
          {target.minRequired > 0 && <span className="badge grey">Already withdrawn/pending: {inr(target.minRequired)}</span>}
        </div>
        <FormField id="edit-sec-amt" label="New Security Amount (₹)" required error={error} hint={target.minRequired > 0 ? `Minimum allowed total: ${inr(target.minRequired)}` : 'Enter the revised security amount (e.g. 500 or 1500)'}>
          <input
            id="edit-sec-amt"
            inputMode="decimal"
            autoFocus
            value={amount}
            onChange={(e) => { setAmount(e.target.value.replace(/[^\d.]/g, '')); setError(''); }}
          />
        </FormField>
        <FormField id="edit-sec-remark" label="Reason / Remark (optional)">
          <input id="edit-sec-remark" value={remark} maxLength={200} placeholder="e.g. Correction in member security deposit" onChange={(e) => setRemark(e.target.value)} />
        </FormField>
      </form>
    </Modal>
  );
}

// ---- Security Deposit List: branch wise, from - to date -------------------------------------------------------------------
export function SecurityDeposits() {
  const { user } = useAuth();
  const isAdminUser = ['super_admin', 'admin'].includes(user?.role);
  const { f, set, branches } = useFilters();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(null);
  const q = useDebounce(f.search);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api.savings.deposits({ page, limit: LIMIT, branch: f.branch, from: f.from, to: f.to, q }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [page, f.branch, f.from, f.to, q]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => setPage(1), [f.branch, f.from, f.to, q]);

  return (
    <>
      <PageHeader title="Security Deposit List" description="The security amount kept from each loan when it was paid out. Choose the branch and the from and to dates." />
      <div className="panel">
        <FilterBar f={f} set={set} branches={branches} />
        {data && <div className="muted small" style={{ margin: '6px 0' }}>{data.total} deposit{data.total === 1 ? '' : 's'} from {data.members} member{data.members === 1 ? '' : 's'} · total security {inr(data.totalAmount)}</div>}
        {loading && !data ? <Spinner label="Loading…" /> : error ? <ErrorState message={error} onRetry={load} /> : data.items.length === 0 ? (
          <EmptyState title="No security deposit" description="Security amounts appear here once loans with a security deposit are paid out." />
        ) : (
          <>
            <div className={`table-wrap${loading ? ' dim' : ''}`}>
              <table className="data-table">
                <thead><tr><th>Date</th><th>Member</th><th>Loan ID</th><th>Branch</th><th>Scheme</th><th className="num">Loan amount</th><th className="num">Security deposit</th>{isAdminUser && <th className="actions-col">Edit</th>}</tr></thead>
                <tbody>
                  {data.items.map((r) => (
                    <tr key={`${r.loanPaymentId}-${r.code}`}>
                      <td data-label="Date">{dmy(r.date)}</td>
                      <td data-label="Member"><strong>{r.code}</strong> {r.name}{r.group && <div className="muted small">{r.group}</div>}</td>
                      <td data-label="Loan ID">{r.loanId || r.formId}</td>
                      <td data-label="Branch">{r.branch?.name || '—'}</td>
                      <td data-label="Scheme">{r.schemeName}</td>
                      <td data-label="Loan amount" className="num">{inr(r.loanAmount)}</td>
                      <td data-label="Security" className="num"><strong>{inr(r.amount)}</strong></td>
                      {isAdminUser && (
                        <td data-label="Edit" className="actions-col">
                          <button type="button" className="btn sm" onClick={() => setEditing({ memberId: r.member, memberCode: r.code, memberName: r.name, loanPaymentId: r.loanPaymentId, loanId: r.loanId || r.formId, currentAmount: r.amount })}>Edit</button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page || page} totalPages={data.totalPages} total={data.total} limit={LIMIT} onPage={setPage} />
          </>
        )}
      </div>
      {editing && <EditSecurityModal target={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </>
  );
}

// ---- Security Withdrawal List: the same filters; the admin approves or rejects here ---------------------------------------
function printNocForm(w) {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const branchText = w.branch ? `${w.branch.code || ''} — ${w.branch.name || ''}` : '—';
  const totalAmt = inr(w.kind === 'withdraw' && w.interest > 0 ? w.total : w.amount);
  const logoUrl = `${window.location.origin}/logo.png`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>NOC — ${esc(w.memberCode)}</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body { font-family: Arial, Helvetica, sans-serif; color: #111827; max-width: 720px; margin: 0 auto; font-size: 13px; line-height: 1.6; }
    .hdr { display: flex; align-items: center; gap: 14px; border-bottom: 2.5px solid #065f46; padding-bottom: 10px; margin-bottom: 18px; }
    .hdr img { width: 52px; height: 52px; object-fit: contain; }
    .hdr h1 { margin: 0; font-size: 19px; color: #065f46; }
    .hdr .sub { font-size: 11px; color: #475569; }
    .title { text-align: center; background: #065f46; color: #fff; font-weight: 800; font-size: 15px; padding: 7px; letter-spacing: 0.8px; margin-bottom: 18px; border-radius: 3px; }
    .meta { display: flex; justify-content: space-between; margin-bottom: 14px; font-size: 12.5px; }
    .box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 14px 16px; background: #f8fafc; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; }
    td { border: 1px solid #cbd5e1; padding: 7px 10px; font-size: 12.5px; }
    .signs { display: flex; justify-content: space-between; margin-top: 64px; gap: 40px; }
    .signs div { flex: 1; border-top: 1.2px solid #111827; padding-top: 5px; text-align: center; font-weight: 700; font-size: 12px; }
  </style></head><body>
  <div class="hdr">
    <img src="${logoUrl}" alt="Logo" onerror="this.style.display='none'" />
    <div>
      <h1>UDGAM URBAN AND GRAMIN MICRO FINANCE</h1>
      <div class="sub">Branch: ${esc(branchText)}</div>
    </div>
  </div>
  <div class="title">NO OBJECTION CERTIFICATE (NOC) — SECURITY RETURN</div>
  <div class="meta">
    <div><b>NOC / Receipt No.:</b> ${esc(w.receiptNo)}</div>
    <div><b>Date:</b> ${esc(dmy(w.otpVerifiedAt || w.decidedAt || w.requestedOn))}</div>
  </div>
  <div class="box">
    This is to certify that <b>${esc(w.memberName)}</b> (Member Code: <b>${esc(w.memberCode)}</b>${w.memberMobile ? `, Mobile: ${esc(w.memberMobile)}` : ''})
    has settled all loan dues with <b>UDGAM URBAN AND GRAMIN MICRO FINANCE</b> and has received the full security deposit return as detailed below.
    <br/><br/>
    The Company has <b>No Objection</b> and confirms that no further security balance or loan liability remains pending against this member account as on date. Following this Security Return, the member account is marked as <b>Closed / Blocked</b> in our system.
  </div>
  <table>
    <tr><td><b>Member Code &amp; Name</b></td><td>${esc(w.memberCode)} — ${esc(w.memberName)}</td></tr>
    <tr><td><b>Branch</b></td><td>${esc(branchText)}</td></tr>
    <tr><td><b>Security Amount Returned</b></td><td>${esc(inr(w.amount))}</td></tr>
    <tr><td><b>Interest Paid</b></td><td>${esc(inr(w.interest || 0))}</td></tr>
    <tr><td><b>Total Paid</b></td><td><b>${esc(totalAmt)}</b> (${esc(MODE_LABEL[w.payMode] || w.payMode || 'Cash')}${w.reference ? ` · ${esc(w.reference)}` : ''})</td></tr>
    <tr><td><b>Processed / Verified By</b></td><td>${esc(w.completedByCode || w.decidedByCode || 'Admin')}</td></tr>
  </table>
  <div class="signs">
    <div>MEMBER SIGNATURE / THUMB</div>
    <div>BRANCH MANAGER SIGNATURE &amp; STAMP</div>
  </div>
  <script>window.onload=function(){window.print()}</script></body></html>`;
  const win = window.open('', '_blank', 'width=800,height=900');
  if (!win) return false;
  win.document.write(html);
  win.document.close();
  return true;
}

function WithdrawalTable({ approval }) {
  const { user } = useAuth();
  const toast = useToast();
  // the admin, or a rank that has Security Approval ticked in Menu Permission (e.g. a supervisor)
  const canApprove = canDo(user, '/savings/approval', 'view');
  // completing without the member's OTP is for the admin only (as the commission paid without OTP)
  const adminRole = ['super_admin', 'admin'].includes(user?.role);
  const { f, set, branches } = useFilters();
  const canDecide = approval && canApprove;
  const [status, setStatus] = useState('pending'); // pending | awaiting_otp | completed | rejected | '' (all)
  const [kind, setKind] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState('');
  const [noOtpFor, setNoOtpFor] = useState(null);
  const [noOtpReason, setNoOtpReason] = useState('');
  const [noOtpError, setNoOtpError] = useState('');
  const [busy, setBusy] = useState('');
  const [otpFor, setOtpFor] = useState(null);
  const [otpValue, setOtpValue] = useState('');
  const [otpError, setOtpError] = useState('');
  const [otpNote, setOtpNote] = useState('');
  const q = useDebounce(f.search);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const stage = status === 'awaiting_otp' || status === 'completed' ? status : undefined;
      setData(await api.savings.withdrawals({ page, limit: LIMIT, status: stage ? undefined : status, stage, kind, branch: f.branch, from: f.from, to: f.to, q }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [page, status, kind, f.branch, f.from, f.to, q]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => setPage(1), [status, kind, f.branch, f.from, f.to, q]);

  async function approve(w) {
    setBusy(w.id);
    try {
      const r = await api.savings.approve(w.id);
      if (w.kind === 'adjust') toast.success(`Approved — the security is adjusted against the EMI (receipt ${r.withdrawal.emiReceiptNo}). No OTP is needed.`);
      else toast.success(r.otp?.error ? `Approved, but the OTP could not be sent: ${r.otp.error}. Send it again from the Security Withdrawal List.` : `Approved — an OTP was sent to the member's phone (${r.otp?.sentTo}). The security is released when the OTP is verified.${r.otp?.devOtp ? ` [dev OTP ${r.otp.devOtp}]` : ''}`);
      load();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy('');
    }
  }
  function openOtp(w) { setOtpFor(w); setOtpValue(''); setOtpError(''); setOtpNote(''); }
  async function resendOtp() {
    setBusy(otpFor.id);
    setOtpError('');
    try {
      const r = await api.savings.sendOtp(otpFor.id);
      setOtpNote(`OTP sent to ${r.otp.sentTo}.${r.otp.devOtp ? ` [dev OTP ${r.otp.devOtp}]` : ''}`);
    } catch (err) {
      setOtpError(err.message);
    } finally {
      setBusy('');
    }
  }
  async function verifyOtp() {
    if (!/^\d{6}$/.test(otpValue)) return setOtpError('Enter the 6-digit OTP');
    setBusy(otpFor.id);
    try {
      const r = await api.savings.verifyOtp(otpFor.id, otpValue);
      toast.success(r.withdrawal.kind === 'adjust' ? `OTP verified — EMI receipt ${r.withdrawal.emiReceiptNo}` : `OTP verified — pay ${inr(r.withdrawal.total)} back to the member`);
      setOtpFor(null);
      load();
    } catch (err) {
      setOtpError(err.errors?.otp || err.message);
    } finally {
      setBusy('');
    }
  }
  async function reject() {
    if (reason.trim().length < 3) return setReasonError('Enter the reason');
    setBusy(rejecting.id);
    try {
      await api.savings.reject(rejecting.id, reason.trim());
      toast.success('Request rejected');
      setRejecting(null);
      setReason('');
      load();
    } catch (err) {
      setReasonError(err.errors?.reason || err.message);
    } finally {
      setBusy('');
    }
  }

  function openNoOtp(w) { setNoOtpFor(w); setNoOtpReason(''); setNoOtpError(''); }
  async function completeWithoutOtp() {
    setBusy(noOtpFor.id);
    setNoOtpError('');
    try {
      await api.savings.completeWithoutOtp(noOtpFor.id, noOtpReason.trim());
      toast.success(`${noOtpFor.receiptNo} completed without the member's OTP`);
      setNoOtpFor(null);
      load();
    } catch (err) {
      setNoOtpError(err.errors?.reason || err.message);
    } finally {
      setBusy('');
    }
  }

  const tab = (key, label) => <button key={key} className={`btn sm${status === key ? ' primary' : ''}`} style={{ fontWeight: 700, ...(status !== key && key === 'pending' ? { borderColor: '#f59e0b', color: '#92400e' } : {}), ...(status !== key && key === 'awaiting_otp' ? { borderColor: '#3b82f6', color: '#1e3a8a' } : {}) }} onClick={() => setStatus(key)}>{label}{key === 'pending' && data ? ` (${data.pending})` : ''}{key === 'awaiting_otp' && data?.awaitingOtp ? ` (${data.awaitingOtp})` : ''}</button>;
  return (
    <>
      <PageHeader
        title={approval ? 'Security Approval' : 'Security Withdrawal List'}
        description={approval ? 'Requests to withdraw the security or adjust it against an EMI. Check the request, the security left and the EMI due, then approve or reject. An adjustment against an EMI is done as soon as you approve (no OTP). For a withdrawal an OTP goes to the member and the security is released when the OTP is verified.' : 'Requests to withdraw the security or adjust it against an EMI, with their status. The admin approves them under Security Approval. An adjustment is done at once; for a withdrawal the member\'s OTP is verified here and then the security is released.'}
      />
      <div className="panel">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
          {tab('pending', approval ? 'Pending approval' : 'Pending admin approval')}{tab('awaiting_otp', 'Approved — OTP pending')}{tab('completed', 'Completed')}{tab('rejected', 'Rejected')}{tab('', 'All')}
        </div>
        <FilterBar f={f} set={set} branches={branches}>
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Type">
            <option value="">Withdrawal and adjustment</option>
            <option value="withdraw">Withdrawal</option>
            <option value="adjust">Adjusted against EMI</option>
          </select>
        </FilterBar>
        {data && <div className="muted small" style={{ margin: '6px 0' }}>{data.total} request{data.total === 1 ? '' : 's'} · total {inr(data.totalAmount)}</div>}
        {loading && !data ? <Spinner label="Loading…" /> : error ? <ErrorState message={error} onRetry={load} /> : data.items.length === 0 ? (
          <EmptyState title="No security withdrawal" description={status === 'pending' ? 'Nothing is waiting for approval.' : status === 'awaiting_otp' ? 'No approved request is waiting for the member\'s OTP.' : 'No request matches these filters.'} />
        ) : (
          <>
            <div className={`table-wrap${loading ? ' dim' : ''}`}>
              <table className="data-table">
                <thead><tr><th>Request</th><th>Date</th><th>Member</th><th>Branch</th><th>Type</th><th className="num">Amount</th><th>Status</th><th className="actions-col">Actions</th></tr></thead>
                <tbody>
                  {data.items.map((w) => (
                    <tr key={w.id}>
                      <td data-label="Request"><strong>{w.receiptNo}</strong></td>
                      <td data-label="Date">{dmy(w.requestedOn)}{w.requestedByCode && <div className="muted small">by {w.requestedByCode}</div>}</td>
                      <td data-label="Member"><strong>{w.memberCode}</strong> {w.memberName}<div className="muted small">{w.memberMobile ? `Mobile ${w.memberMobile}` : 'No mobile number'}</div></td>
                      <td data-label="Branch">{w.branch?.name || '—'}</td>
                      <td data-label="Type">
                        {KIND_LABEL[w.kind]}
                        {w.kind === 'adjust' && <div className="muted small">Loan {w.loanId}{w.emiReceiptNo ? ` · ${w.emiReceiptNo}` : ''}</div>}
                        {w.kind === 'withdraw' && w.payMode && <div className="muted small">{MODE_LABEL[w.payMode]}{w.reference ? ` · ${w.reference}` : ''}</div>}
                        {w.remark && <div className="muted small">{w.remark}</div>}
                        {w.status === 'pending' && w.info && (
                          <div className="small" style={{ marginTop: 4 }}>
                            Request {inr(w.info.requested)} of the security {inr(w.info.securityLeft)} ({inr(w.info.staysAfter)} stays){w.kind === 'withdraw' && w.interest > 0 ? ` · interest ${inr(w.interest)} → total ${inr(w.total)}` : ''}
                            {w.kind === 'adjust' && w.info.emiDue !== undefined && (
                              <> · EMI due {inr(w.info.emiDue)} (left {inr(w.info.emiLeft)}){w.info.emiDue > 0 ? " → " + inr(Math.min(w.amount, w.info.emiDue)) + " of the due EMI is covered" + (w.info.emiDue - w.amount > 0 ? ", " + inr(w.info.emiDue - w.amount) + " stays due" : "") : ""}</>
                            )}
                          </div>
                        )}
                      </td>
                      <td data-label="Amount" className="num">
                        <strong>{inr(w.kind === 'withdraw' && w.interest > 0 ? w.total : w.amount)}</strong>
                        {w.kind === 'withdraw' && w.interest > 0 && <div className="muted small">security {inr(w.amount)} + interest {inr(w.interest)}</div>}
                      </td>
                      <td data-label="Status">
                        <span className={`badge ${TONE[w.stage]}`} style={{ ...STAGE_STYLE[w.stage], fontSize: '0.82rem', padding: '3px 10px' }}>{STAGE_LABEL[w.stage]}</span>
                        {w.status === 'rejected' && <div className="muted small">{w.rejectReason}</div>}
                        {w.decidedByCode && <div className="muted small">approved/decided by {w.decidedByCode}</div>}
                        {w.stage === 'completed' && w.completedByCode && <div className="muted small">{w.withoutOtp ? 'Completed without OTP' : 'OTP verified'} · {w.completedByCode}</div>}
                      </td>
                      <td data-label="Actions" className="actions-col">
                        {canDecide && w.status === 'pending' ? (
                          <div className="row-actions">
                            <button className="btn sm primary" disabled={busy === w.id} onClick={() => approve(w)}>Approve</button>
                            <button className="btn sm danger-outline" disabled={busy === w.id} onClick={() => { setRejecting(w); setReason(''); setReasonError(''); }}>Reject</button>
                          </div>
                        ) : w.stage === 'awaiting_otp' && !approval && REQUESTERS.includes(user?.role) ? (
                          <div className="row-actions">
                            <button className="btn sm primary" onClick={() => openOtp(w)}>Verify OTP</button>
                            {adminRole && <button className="btn sm" disabled={busy === w.id} onClick={() => openNoOtp(w)}>Without OTP</button>}
                            {canApprove && <button className="btn sm danger-outline" disabled={busy === w.id} onClick={() => { setRejecting(w); setReason(''); setReasonError(''); }}>Reject</button>}
                          </div>
                        ) : w.stage === 'completed' && w.kind === 'withdraw' ? (
                          <div className="row-actions">
                            <button
                              type="button"
                              className="btn sm"
                              onClick={() => { if (!printNocForm(w)) toast.error('Allow pop-ups to print the NOC form'); }}
                            >
                              Print NOC
                            </button>
                          </div>
                        ) : <span className="muted">{w.stage === 'pending' ? 'Waiting for admin' : w.stage === 'awaiting_otp' ? 'Waiting for the member\'s OTP' : '—'}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page || page} totalPages={data.totalPages} total={data.total} limit={LIMIT} onPage={setPage} />
          </>
        )}
      </div>
      {otpFor && (
        <Modal open title={`Verify OTP — ${otpFor.receiptNo}`} onClose={() => setOtpFor(null)} busy={Boolean(busy)}
          footer={<><button className="btn" onClick={() => setOtpFor(null)}>Close</button><button className="btn primary" onClick={verifyOtp} disabled={Boolean(busy)}>{otpFor.kind === 'adjust' ? 'Verify and adjust the EMI' : 'Verify and release the security'}</button></>}>
          <p style={{ marginTop: 0 }}>{otpFor.memberCode} {otpFor.memberName} · {KIND_LABEL[otpFor.kind]} · {otpFor.kind === 'withdraw' && otpFor.interest > 0 ? <>security {inr(otpFor.amount)} + interest {inr(otpFor.interest)} = <strong>{inr(otpFor.total)}</strong></> : <strong>{inr(otpFor.amount)}</strong>}. Ask the member for the 6-digit OTP sent to {otpFor.memberMobile ? <strong>{otpFor.memberMobile}</strong> : 'the registered phone'}.</p>
          <FormField id="otpv" label="OTP" required error={otpError}>
            <input id="otpv" inputMode="numeric" maxLength={6} autoFocus value={otpValue} onChange={(e) => { setOtpValue(e.target.value.replace(/\D/g, '')); setOtpError(''); }} />
          </FormField>
          <button type="button" className="link-btn" disabled={Boolean(busy)} onClick={resendOtp}>Send the OTP again</button>
          {otpNote && <div className="muted small" style={{ marginTop: 6 }}>{otpNote}</div>}
        </Modal>
      )}
      {noOtpFor && (
        <Modal open title={`Complete ${noOtpFor.receiptNo} without OTP?`} onClose={() => setNoOtpFor(null)} busy={Boolean(busy)}
          footer={<><button className="btn" onClick={() => setNoOtpFor(null)}>Keep</button><button className="btn primary" onClick={completeWithoutOtp} disabled={Boolean(busy)}>Complete without OTP</button></>}>
          <p style={{ marginTop: 0 }}>{noOtpFor.memberCode} {noOtpFor.memberName} · {KIND_LABEL[noOtpFor.kind]} · <strong>{inr(noOtpFor.total)}</strong>. The member's OTP is not asked: the request is completed at once, and the remark is kept in the audit trail.</p>
          <FormField id="noOtpR" label="Remark (optional)" error={noOtpError}>
            <input id="noOtpR" value={noOtpReason} maxLength={200} autoFocus onChange={(e) => { setNoOtpReason(e.target.value); setNoOtpError(''); }} />
          </FormField>
        </Modal>
      )}
      {rejecting && (
        <Modal open title={`Reject ${rejecting.receiptNo}?`} onClose={() => setRejecting(null)} busy={Boolean(busy)}
          footer={<><button className="btn" onClick={() => setRejecting(null)}>Keep</button><button className="btn danger-outline" onClick={reject} disabled={Boolean(busy)}>Reject request</button></>}>
          <FormField id="rj" label="Reason for rejection" required error={reasonError}>
            <input id="rj" value={reason} maxLength={200} autoFocus onChange={(e) => { setReason(e.target.value); setReasonError(''); }} />
          </FormField>
        </Modal>
      )}
    </>
  );
}

export const SecurityWithdrawals = () => <WithdrawalTable approval={false} />;
export const SecurityApproval = () => <WithdrawalTable approval />;

// ---- Security Withdrawal: search the member code, choose one (adjust the EMI / withdraw), send for admin approval -----------
export function SecurityWithdraw() {
  const { user } = useAuth();
  const toast = useToast();
  const canRequest = REQUESTERS.includes(user?.role);
  const isAdminUser = ['super_admin', 'admin'].includes(user?.role);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [pageNo, setPageNo] = useState(1);
  const [pages, setPages] = useState({ total: 0, totalPages: 1 });
  const [member, setMember] = useState(null); // savings of the chosen member
  const [editingSecurity, setEditingSecurity] = useState(null);
  const [error, setError] = useState('');
  const [kind, setKind] = useState('adjust');
  const [form, setForm] = useState({ amount: '', loan: '', payMode: 'cash', bankAccount: '', reference: '', remark: '', includesInterest: false });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const q = useDebounce(search);

  useEffect(() => { setPageNo(1); }, [q]);
  const reloadMemberList = useCallback(() => {
    setSearching(true);
    api.savings.members({ q: q.trim() || undefined, page: pageNo, limit: 25 }).then((r) => { setResults(r.items); setPages({ total: r.total, totalPages: r.totalPages }); }).catch(() => setResults([])).finally(() => setSearching(false));
  }, [q, pageNo]);

  // the members that have a security amount are listed at once (the search narrows the list by code, name or loan)
  useEffect(() => {
    if (member) return undefined;
    let live = true;
    setSearching(true);
    api.savings.members({ q: q.trim() || undefined, page: pageNo, limit: 25 }).then((r) => { if (live) { setResults(r.items); setPages({ total: r.total, totalPages: r.totalPages }); } }).catch(() => live && setResults([])).finally(() => live && setSearching(false));
    return () => {
      live = false;
    };
  }, [q, member, pageNo]);

  async function open(id) {
    setError('');
    try {
      const d = await api.savings.member(id);
      setMember(d);
      const open = d.loans.filter((l) => l.open && !l.settled);
      setForm({ amount: '', loan: open[0]?.id || '', payMode: 'cash', bankAccount: '', reference: '', remark: '' });
      setKind(open.length ? 'adjust' : d.withdrawable >= 1 && d.member.hasMobile ? 'withdraw' : 'adjust');
      setErrors({});
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
    }
  }

  async function send() {
    setBusy(true);
    setErrors({});
    try {
      const r = await api.savings.request({ member: member.member.id, kind, amount: form.amount, includesInterest: kind === 'withdraw' && form.includesInterest ? true : undefined, loan: kind === 'adjust' ? form.loan : undefined, payMode: kind === 'withdraw' ? form.payMode : undefined, bankAccount: kind === 'withdraw' && form.payMode === 'bank' ? form.bankAccount : undefined, reference: form.reference, remark: form.remark });
      toast.success(`Request ${r.withdrawal.receiptNo} for ${inr(r.withdrawal.kind === 'withdraw' ? r.withdrawal.total : r.withdrawal.amount)} sent to the admin for approval`);
      await open(member.member.id);
    } catch (err) {
      setErrors(err.errors || {});
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); setErrors((x) => ({ ...x, [k]: undefined })); };
  const openLoans = member ? member.loans.filter((l) => l.open && !l.settled) : [];
  const chosenLoan = openLoans.find((l) => l.id === form.loan);
  // Adjust EMI: what the security can cover = the smaller of the security left and the EMI due (or the EMI left when nothing is due).
  const emiDue = chosenLoan ? (chosenLoan.due > 0 ? chosenLoan.due : chosenLoan.outstanding) : 0;
  const adjustable = member ? Math.round(Math.min(member.available, emiDue) * 100) / 100 : 0;
  const typed = Number(form.amount) || 0;

  return (
    <>
      <PageHeader title="Security Withdrawal" description="Search the member code to see the security amount. Choose one: adjust it against an EMI, or withdraw it. The admin has to approve it." />
      {!member ? (
        <div className="panel">
          <div className="toolbar">
            <input type="search" className="toolbar-search" placeholder="Search by member code, name or mobile" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus aria-label="Search member" />
          </div>
          {error && <ErrorState message={error} />}
          {searching && !results.length ? <Spinner label="Loading…" /> : results.length === 0 ? (
            <EmptyState title="No member found" description="Try the member code." />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Member code</th><th>Name</th><th>Branch</th><th className="num">Security deposited</th><th className="num">Withdrawn / waiting</th><th className="num">Balance</th><th className="actions-col">Actions</th></tr></thead>
                <tbody>
                  {results.map((m) => (
                    <tr key={m.id}>
                      <td data-label="Code"><strong>{m.code}</strong></td>
                      <td data-label="Name">{m.name}</td>
                      <td data-label="Branch">{m.branch?.name || '—'}</td>
                      <td data-label="Security deposited" className="num">{inr(m.deposited)}</td>
                      <td data-label="Withdrawn / waiting" className="num">{inr((m.withdrawn || 0) + (m.pending || 0))}</td>
                      <td data-label="Balance" className="num"><strong>{inr(m.balance)}</strong></td>
                      <td data-label="Actions" className="actions-col">
                        <div className="row-actions">
                          <button className="btn sm primary" onClick={() => open(m.id)}>Open</button>
                          {isAdminUser && (
                            <button
                              type="button"
                              className="btn sm"
                              onClick={() => setEditingSecurity({ memberId: m.id, memberCode: m.code, memberName: m.name, currentAmount: m.deposited, minRequired: (m.withdrawn || 0) + (m.pending || 0) })}
                            >
                              Edit Security
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Pagination page={pageNo} totalPages={pages.totalPages} total={pages.total} limit={25} onPage={setPageNo} />
            </div>
          )}
        </div>
      ) : (
        <>
          <div style={{ marginBottom: 10 }}><button className="btn" onClick={() => setMember(null)}>← Search another member</button></div>
          <div className="panel" style={{ padding: 16, marginBottom: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <h3 className="section-title" style={{ marginBottom: 4 }}>{member.member.code} — {member.member.name} {member.member.isBlocked && <span className="badge danger">Blocked</span>}</h3>
              {isAdminUser && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => setEditingSecurity({ memberId: member.member.id, memberCode: member.member.code, memberName: member.member.name, currentAmount: member.deposited, minRequired: (member.withdrawn || 0) + (member.pending || 0) })}
                >
                  Edit Member Security
                </button>
              )}
            </div>
            <div className="small" style={{ marginBottom: 8 }}>{member.member.hasMobile ? <>Mobile <strong>{member.member.mobile}</strong> <span className="muted">(the OTP of a withdrawal goes to this number)</span></> : <span className="field-error">No mobile number. A withdrawal needs the member's OTP, so add the mobile number under Member Details first. Adjusting an EMI needs no OTP.</span>}</div>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
              <span className="badge grey">Security deposited {inr(member.deposited)}</span>
              <span className="badge grey">Withdrawn / adjusted {inr(member.withdrawn)}</span>
              {member.pending > 0 && <span className="badge grey">Waiting for approval {inr(member.pending)}</span>}
              <span className="badge green">Available {inr(member.available)}</span>
              <span className="badge grey">In running loans (adjust only) {inr(member.runningSecurity)}</span>
              <span className="badge green">Withdraw balance {inr(member.withdrawable)}</span>
              <span className="badge grey">Interest on it ({member.interestRate}% a year) {inr(member.interestWithdrawable)}</span>
              <span className="badge green">Closed loan security + interest = {inr((member.withdrawable || 0) + (member.withdrawable > 0 ? (member.interestWithdrawable || 0) : 0))}</span>
            </div>
            {member.deposits.length === 0 ? <span className="muted">No security amount has been kept from this member's loans.</span> : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>Date</th><th>Loan ID</th><th>Scheme</th><th className="num">Loan amount</th><th className="num">Security</th><th>Loan</th><th className="num">Interest ({member.interestRate}% a year)</th>{isAdminUser && <th className="actions-col">Edit</th>}</tr></thead>
                  <tbody>
                    {member.deposits.map((d) => (
                      <tr key={d.loanPaymentId}>
                        <td data-label="Date">{dmy(d.date)}</td><td data-label="Loan ID">{d.loanId || d.formId}</td><td data-label="Scheme">{d.schemeName}</td>
                        <td data-label="Loan amount" className="num">{inr(d.loanAmount)}</td><td data-label="Security" className="num"><strong>{inr(d.amount)}</strong></td>
                        <td data-label="Loan">{d.closed ? <span className="badge green">Closed</span> : <span className="badge grey">Running</span>}</td>
                        <td data-label="Interest" className="num">{inr(d.interest)}<div className="muted small">{d.years} full year{d.years === 1 ? '' : 's'}</div></td>
                        {isAdminUser && (
                          <td data-label="Edit" className="actions-col">
                            <button
                              type="button"
                              className="btn sm"
                              onClick={() => setEditingSecurity({ memberId: member.member.id, memberCode: member.member.code, memberName: member.member.name, loanPaymentId: d.loanPaymentId, loanId: d.loanId || d.formId, currentAmount: d.amount, minRequired: Math.max(0, (member.withdrawn || 0) + (member.pending || 0) - ((member.deposited || 0) - (d.amount || 0))) })}
                            >
                              Edit
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="panel" style={{ padding: 16, marginBottom: 14 }}>
            <h3 className="section-title">Withdraw the security</h3>
            {member.member.isBlocked ? <div className="notice warn">This member is blocked. Unblock the member before any withdrawal.</div> : member.available < 1 ? <div className="notice">There is no security amount available to withdraw.</div> : !canRequest ? (
              <div className="muted">You can view the security but not request a withdrawal.</div>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 18, marginBottom: 10, flexWrap: 'wrap' }} role="radiogroup" aria-label="Choose one">
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" name="kind" checked={kind === 'adjust'} onChange={() => setKind('adjust')} disabled={!openLoans.length} /> Adjust EMI</label>
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" name="kind" checked={kind === 'withdraw'} onChange={() => setKind('withdraw')} disabled={member.withdrawable < 1 || !member.member.hasMobile} /> Withdrawal</label>
                </div>
                <div className="form-grid">
                  {kind === 'adjust' && (
                    <FormField id="wloan" label="Loan whose EMI is adjusted" required error={errors.loan} hint={chosenLoan ? `EMI due now ${inr(chosenLoan.due)} · EMI left ${inr(chosenLoan.outstanding)}` : undefined}>
                      <select id="wloan" value={form.loan} onChange={set('loan')}>
                        {openLoans.map((l) => <option key={l.id} value={l.id}>{l.loanId || l.formId} — {l.schemeName}</option>)}
                      </select>
                    </FormField>
                  )}
                  <FormField id="wamount" label={kind === 'withdraw' && form.includesInterest ? 'Total amount (₹): security + interest' : 'Amount (₹)'} required error={errors.amount} hint={kind === 'adjust' ? `Security ${inr(member.available)}, EMI ${chosenLoan?.due > 0 ? 'due' : 'left'} ${inr(emiDue)} → up to ${inr(adjustable)} can be adjusted` : form.includesInterest ? `Up to ${inr(member.withdrawable + (member.withdrawable >= member.closedSecurity ? member.interestWithdrawable : Math.round((member.interestWithdrawable * member.withdrawable) / member.closedSecurity * 100) / 100))} in all: security ${inr(member.withdrawable)} + its interest` : `Up to ${inr(member.withdrawable)} (security of closed loans). Interest is added: security + interest = total`}>
                    <input id="wamount" inputMode="decimal" value={form.amount} onChange={(e) => { setForm((f) => ({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })); setErrors((x) => ({ ...x, amount: undefined })); }} />
                  </FormField>
                  {kind === 'withdraw' && member.interestWithdrawable > 0 && (
                    <label className="span-2" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input type="checkbox" checked={form.includesInterest} onChange={(e) => { setForm((x) => ({ ...x, includesInterest: e.target.checked, amount: '' })); setErrors((x) => ({ ...x, amount: undefined })); }} />
                      Also withdraw the interest: the amount I enter is the total (security + interest){form.includesInterest ? '' : ' — e.g. security ₹500 and interest ₹50: request ₹550'}
                    </label>
                  )}
                  {kind === 'withdraw' && (
                    <>
                      <FormField id="wmode" label="Paid back by" required error={errors.payMode}>
                        <select id="wmode" value={form.payMode} onChange={set('payMode')}>
                          {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                        </select>
                      </FormField>
                      <BankAccountSelect id="wbank" mode={form.payMode} value={form.bankAccount} onChange={(v) => setForm((f) => ({ ...f, bankAccount: v }))} error={errors.bankAccount} />
                      <FormField id="wref" label="Reference no." hint="Optional"><input id="wref" value={form.reference} maxLength={60} onChange={set('reference')} /></FormField>
                    </>
                  )}
                  <FormField id="wremark" label="Remark" className="span-2"><input id="wremark" value={form.remark} maxLength={300} onChange={set('remark')} /></FormField>
                </div>
                {kind === 'withdraw' && form.includesInterest && typed > 0 && member.closedSecurity > 0 && (() => {
                  // the total asked for is split into the security and the interest that goes with it
                  const interestOf = (sec) => (sec >= member.closedSecurity ? member.interestWithdrawable : Math.round((member.interestWithdrawable * sec) / member.closedSecurity * 100) / 100);
                  const all = member.withdrawable + interestOf(member.withdrawable);
                  if (typed > all) return <div className="notice warn" style={{ margin: '10px 0' }}>Only {inr(all)} can be withdrawn: security {inr(member.withdrawable)} + interest {inr(interestOf(member.withdrawable))}.</div>;
                  const sec = typed >= all ? member.withdrawable : Math.round(((typed * member.closedSecurity) / (member.closedSecurity + member.interestWithdrawable)) * 100) / 100;
                  return <div className="notice" style={{ margin: '10px 0' }}>Total <strong>{inr(typed)}</strong> = security {inr(sec)} + interest {inr(Math.round((typed - sec) * 100) / 100)}. Both go to the admin for approval (confirmed with the member's OTP).{typed < all && <> <button type="button" className="link-btn" onClick={() => setForm((f) => ({ ...f, amount: String(all) }))}>Fill in {inr(all)}</button></>}</div>;
                })()}
                {kind === 'withdraw' && !form.includesInterest && typed > 0 && typed <= member.withdrawable && member.closedSecurity > 0 && (() => {
                  const interest = typed >= member.closedSecurity ? member.interestWithdrawable : Math.round((member.interestWithdrawable * typed) / member.closedSecurity * 100) / 100;
                  return <div className="notice" style={{ margin: '10px 0' }}>Only the security <strong>{inr(typed)}</strong> is requested, without interest (confirmed with the member's OTP). {interest > 0 ? <>The interest on it ({inr(interest)}) is not part of this request; tick "Also withdraw the interest" to request it too.</> : null}</div>;
                })()}
                {kind === 'adjust' && chosenLoan && (
                  <div style={{ margin: '10px 0' }}>
                    <div className="notice">
                      Security available {inr(member.available)} · EMI {chosenLoan.due > 0 ? 'due' : 'left'} {inr(emiDue)}. <strong>{inr(adjustable)}</strong> can be adjusted
                      {emiDue - adjustable > 0 ? <>, and {inr(emiDue - adjustable)} will still be due.</> : '.'}{' '}
                      <button type="button" className="link-btn" onClick={() => setForm((f) => ({ ...f, amount: String(adjustable) }))}>Fill in {inr(adjustable)}</button>
                    </div>
                    {typed > 0 && typed <= adjustable && <div className="muted small" style={{ marginTop: 4 }}>Adjusting {inr(typed)}: EMI {chosenLoan.due > 0 ? 'due' : 'left'} becomes {inr(Math.max(emiDue - typed, 0))}.</div>}
                  </div>
                )}
                {member.withdrawable < 1 && <div className="notice" style={{ margin: '10px 0' }}>The security of a running loan cannot be withdrawn. It can only be adjusted against an EMI. Withdrawal is possible once the loan is closed.</div>}
                <div className="notice" style={{ margin: '10px 0' }}>{kind === 'adjust' ? 'The request goes to the admin. When the admin approves it, the security is put against the EMI at once (no OTP).' : "The request goes to the admin. After the admin approves it, an OTP goes to the member's phone; nothing is paid until that OTP is verified."}</div>
                <button className="btn primary" disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send for admin approval'}</button>
              </>
            )}
          </div>

          {member.withdrawals.length > 0 && (
            <div className="panel" style={{ padding: 16 }}>
              <h3 className="section-title">Requests of this member</h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>Request</th><th>Date</th><th>Type</th><th className="num">Amount</th><th>Status</th></tr></thead>
                  <tbody>
                    {member.withdrawals.map((w) => (
                      <tr key={w.id}>
                        <td data-label="Request"><strong>{w.receiptNo}</strong></td><td data-label="Date">{dmy(w.requestedOn)}</td>
                        <td data-label="Type">{KIND_LABEL[w.kind]}{w.kind === 'adjust' && <div className="muted small">Loan {w.loanId}</div>}</td>
                        <td data-label="Amount" className="num">{inr(w.kind === 'withdraw' && w.interest > 0 ? w.total : w.amount)}{w.kind === 'withdraw' && w.interest > 0 && <div className="muted small">incl. interest {inr(w.interest)}</div>}</td>
                        <td data-label="Status"><span className={`badge ${TONE[w.stage]}`} style={{ ...STAGE_STYLE[w.stage], fontSize: '0.82rem', padding: '3px 10px' }}>{STAGE_LABEL[w.stage]}</span>{w.status === 'rejected' && <div className="muted small">{w.rejectReason}</div>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
      {editingSecurity && (
        <EditSecurityModal
          target={editingSecurity}
          onClose={() => setEditingSecurity(null)}
          onSaved={async () => {
            setEditingSecurity(null);
            if (member) await open(member.member.id);
            else reloadMemberList();
          }}
        />
      )}
    </>
  );
}
