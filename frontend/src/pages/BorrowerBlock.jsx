import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import FormField from '../components/ui/FormField.jsx';
import Modal from '../components/ui/Modal.jsx';
import Pagination from '../components/ui/Pagination.jsx';
import { EmptyState, ErrorState, PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import useDebounce from '../hooks/useDebounce.js';

const LIMIT = 25;
const ADMINS = ['super_admin', 'admin'];
const fmtTime = (d) => (d ? new Date(d).toLocaleString('en-IN') : '—');
const fmtMoney = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function AdminApproveUnblockDialog({ member, onClose, onDone }) {
  const toast = useToast();
  const [securityAmount, setSecurityAmount] = useState(
    member.securitySummary?.deposited > 0 ? String(member.securitySummary.deposited) : ''
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    const num = securityAmount.trim() === '' ? 0 : Number(securityAmount);
    if (!Number.isFinite(num) || num < 0) return setError('Enter a valid security amount (0 or more)');
    setBusy(true);
    try {
      const res = await api.members.setBlocked(member.id, { decision: 'approve', securityAmount: num });
      toast.success(res.message || 'Sent to branch for approval');
      onDone();
    } catch (err) {
      setError(err.errors?.securityAmount || err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={`Admin Review — Unblock ${member.name} (${member.code})`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary" type="submit" form="admin-unblock-form" disabled={busy}>
            {busy ? 'Sending…' : Number(securityAmount || 0) > 0 ? 'Send to Branch for Approval' : 'Approve & Unblock Now'}
          </button>
        </>
      }
    >
      <form id="admin-unblock-form" onSubmit={submit} noValidate>
        <div className="small" style={{ marginBottom: 12, padding: 10, background: '#f8fafc', borderRadius: 8, border: '1px solid #e2e8f0' }}>
          <div><strong>Member:</strong> {member.name} ({member.code}) · Mobile: {member.mobile || '—'}</div>
          <div><strong>Member Branch:</strong> {member.branch?.name || '—'}</div>
          <div><strong>Requesting Branch:</strong> {member.blockRequest?.requestedBranchName || member.branch?.name || '—'} (by {member.blockRequest?.requestedByCode || '—'})</div>
          <div><strong>Reason:</strong> {member.blockRequest?.reason || '—'}</div>
          <div><strong>Total Security Deposited:</strong> {fmtMoney(member.securitySummary?.deposited)} · <strong>Withdrawn:</strong> {fmtMoney(member.securitySummary?.withdrawn)} · <strong>Balance:</strong> {fmtMoney(member.securitySummary?.balance)}</div>
        </div>
        <FormField id="secAmt" label="Security Amount to Re-deposit (₹)" error={error} hint="Enter the security amount (> 0) to send to Branch for approval. Enter 0 to unblock directly without security deposit.">
          <input id="secAmt" inputMode="decimal" value={securityAmount} autoFocus onChange={(e) => { setSecurityAmount(e.target.value); setError(''); }} placeholder="e.g. 500" />
        </FormField>
      </form>
    </Modal>
  );
}

function RevertCreditDialog({ member, onClose, onDone }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const credit = member.activeUnblockCredit;

  async function confirmRevert() {
    setBusy(true);
    try {
      const res = await api.members.revertUnblockCredit(member.id, credit.id);
      toast.success(res.message || 'Unblock credit reverted');
      onDone();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={`Delete Unblock & Security Credit — ${member.code}`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn danger-outline" onClick={confirmRevert} disabled={busy}>
            {busy ? 'Reverting…' : 'Delete & Re-block Member'}
          </button>
        </>
      }
    >
      <p style={{ marginTop: 0 }}>
        Member <strong>{member.name} ({member.code})</strong> ne loan lene se mana kar diya hai toh kya aap ye unblock transaction delete karna chahte hain?
      </p>
      <div className="small" style={{ padding: 10, background: '#fef2f2', borderRadius: 8, border: '1px solid #fecaca' }}>
        <div><strong>Security Credit:</strong> {fmtMoney(credit?.amount)} ({credit?.branchName || member.branch?.name || 'Branch'})</div>
        <div>Delete karne par:</div>
        <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
          <li>Member ke account se {fmtMoney(credit?.amount)} security credit hat jayega</li>
          <li>Branch Cashbook se jama entry delete ho jayegi</li>
          <li>Member ID wapas <strong>Blocked</strong> ho jayegi</li>
        </ul>
      </div>
    </Modal>
  );
}

function ReasonDialog({ member, action, isRequest, onClose, onDone }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const blocking = action === 'block';
  const rejecting = action === 'reject';

  const title = rejecting
    ? `Reject ${member.blockRequest?.action || ''} request — ${member.name} (${member.code})`
    : action === 'branch_reject'
      ? `Branch Reject Unblock — ${member.name} (${member.code})`
      : `${isRequest ? `Request ${blocking ? 'Block' : 'Unblock'}` : (blocking ? 'Block' : 'Unblock')} — ${member.name} (${member.code})`;
  const isBranchReject = action === 'branch_reject';

  async function submit(e) {
    e.preventDefault();
    if (reason.trim().length < 3) return setError('Enter the reason (at least 3 characters)');
    setBusy(true);
    try {
      const payload = rejecting
        ? { decision: 'reject', reason: reason.trim() }
        : isBranchReject
          ? { decision: 'branch_reject', reason: reason.trim() }
          : { action, reason: reason.trim(), ...(isRequest ? { request: true } : {}) };
      const res = await api.members.setBlocked(member.id, payload);
      toast.success(res.message || (rejecting || isBranchReject ? 'Request rejected' : isRequest ? 'Request sent to Admin' : blocking ? 'Member blocked' : 'Member unblocked'));
      onDone();
    } catch (err) {
      setError(err.errors?.reason || err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className={`btn ${blocking || rejecting || isBranchReject ? 'danger-outline' : 'primary'}`} type="submit" form="block-form" disabled={busy}>
            {busy ? 'Saving…' : rejecting || isBranchReject ? 'Reject request' : isRequest ? 'Send Request to Admin' : (blocking ? 'Block member' : 'Unblock member')}
          </button>
        </>
      }
    >
      <form id="block-form" onSubmit={submit} noValidate>
        {isRequest && !blocking && (
          <div className="small" style={{ marginBottom: 10, padding: 8, background: '#f8fafc', borderRadius: 6, border: '1px solid #e2e8f0' }}>
            <div><strong>Member:</strong> {member.name} ({member.code}) · Branch: {member.branch?.name || '—'} · Mobile: {member.mobile || '—'}</div>
            <div><strong>Total Security:</strong> {fmtMoney(member.securitySummary?.deposited)} · <strong>Withdrawn:</strong> {fmtMoney(member.securitySummary?.withdrawn)} · <strong>Balance:</strong> {fmtMoney(member.securitySummary?.balance)}</div>
          </div>
        )}
        {rejecting || isBranchReject ? (
          <p className="muted" style={{ marginTop: 0 }}>
            Requested {member.blockRequest?.action || 'action'}: {member.blockRequest?.reason || '—'}
          </p>
        ) : blocking ? (
          <p className="muted" style={{ marginTop: 0 }}>A blocked borrower stays on record but must not be given new loans or services until unblocked.</p>
        ) : (
          <p className="muted" style={{ marginTop: 0 }}>Blocked for: {member.blockReason || '—'}</p>
        )}
        <FormField id="reason" label={rejecting || isBranchReject ? 'Reason for rejection' : 'Reason'} required error={error}>
          <input id="reason" value={reason} maxLength={200} autoFocus onChange={(e) => { setReason(e.target.value); setError(''); }} />
        </FormField>
      </form>
    </Modal>
  );
}

function HistoryDialog({ member, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.members.synopsis(member.id).then(setData).catch((e) => setError(e.message));
  }, [member.id]);
  return (
    <Modal open title={`Block history — ${member.code}`} onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      {error ? (
        <ErrorState message={error} />
      ) : !data ? (
        <Spinner label="Loading…" />
      ) : data.blockHistory.length === 0 ? (
        <EmptyState title="Never blocked" />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Date & time</th><th>Action</th><th>By</th><th>Reason</th></tr></thead>
            <tbody>
              {data.blockHistory.map((b) => (
                <tr key={`${b.at}-${b.action}`}>
                  <td data-label="Date">{fmtTime(b.at)}</td>
                  <td data-label="Action"><span className={`badge ${b.action === 'block' ? 'danger' : 'green'}`}>{b.action === 'block' ? 'Blocked' : 'Unblocked'}</span></td>
                  <td data-label="By">{b.byCode || '—'}</td>
                  <td data-label="Reason">{b.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

export default function BorrowerBlock() {
  const toast = useToast();
  const { user } = useAuth();
  const isAdminUser = ADMINS.includes(user?.role);
  const [decidingId, setDecidingId] = useState('');

  const [data, setData] = useState({ items: [], total: 0, totalPages: 1, pendingRequests: 0, awaitingBranchRequests: 0, unblockCreditedCount: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [state, setState] = useState('');
  const [dialog, setDialog] = useState(null);
  const q = useDebounce(search);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const blocked =
        state === 'blocked'
          ? 'true'
          : state === 'active'
            ? 'false'
            : state === 'pending_request'
              ? 'pending_request'
              : state === 'awaiting_branch'
                ? 'awaiting_branch'
                : state === 'unblock_credited'
                  ? 'unblock_credited'
                  : '';
      setData(await api.members.list({ page, limit: LIMIT, q, blocked, crossBranchBlocked: 'true' }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [page, q, state]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => setPage(1), [q, state]);

  return (
    <>
      <PageHeader title="Borrower Block & Unblock" description="Filter by member code, then block or unblock a borrower. Every change is recorded with the reason." />
      <div className="panel">
        <div className="tab-row" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          {[
            ['', 'All members'],
            ['active', 'Active'],
            ['blocked', 'Blocked'],
            ...(isAdminUser ? [['pending_request', `Admin Pending (${data.pendingRequests || 0})`]] : []),
            ['awaiting_branch', `Branch Approval (${data.awaitingBranchRequests || 0})`],
            ['unblock_credited', `Unblock Credited (${data.unblockCreditedCount || 0})`],
          ].map(([k, label]) => (
            <button
              key={k || 'all'}
              type="button"
              className={`btn sm ${state === k ? 'primary' : ''}`}
              style={(k === 'pending_request' && (data.pendingRequests || 0) > 0 && state !== k) || (k === 'awaiting_branch' && (data.awaitingBranchRequests || 0) > 0 && state !== k) ? { borderColor: '#d97706', color: '#b45309', fontWeight: 600 } : undefined}
              onClick={() => setState(k)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="toolbar">
          <input type="search" className="toolbar-search" placeholder="Search by name, member code, form ID, mobile, last 4 digits of Aadhaar or PAN (guarantor details too)" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search member" />
          <select value={state} onChange={(e) => setState(e.target.value)} aria-label="Filter by status">
            <option value="">All members</option>
            <option value="active">Active</option>
            <option value="blocked">Blocked</option>
            {isAdminUser && <option value="pending_request">Admin Pending ({data.pendingRequests || 0})</option>}
            <option value="awaiting_branch">Branch Approval ({data.awaitingBranchRequests || 0})</option>
            <option value="unblock_credited">Unblock Credited ({data.unblockCreditedCount || 0})</option>
          </select>
        </div>

        {loading && !data.items.length ? (
          <Spinner label="Loading…" />
        ) : error ? (
          <ErrorState message={error} onRetry={load} />
        ) : data.items.length === 0 ? (
          <EmptyState title="No members found" description="Try a different member code or clear the status filter." />
        ) : (
          <>
            <div className={`table-wrap${loading ? ' dim' : ''}`}>
              <table className="data-table">
                <thead><tr><th>Member code</th><th>Name</th><th>Branch</th><th>Mobile</th><th>Security</th><th>Status</th><th>Reason</th><th className="actions-col">Actions</th></tr></thead>
                <tbody>
                  {data.items.map((m) => (
                    <tr key={m.id}>
                      <td data-label="Member code"><strong>{m.code}</strong></td>
                      <td data-label="Name">{m.name}</td>
                      <td data-label="Branch">{m.branch?.name || '—'}</td>
                      <td data-label="Mobile">{m.mobile}</td>
                      <td data-label="Security">
                        <div className="small">Dep: {fmtMoney(m.securitySummary?.deposited)}</div>
                        <div className="small muted">Bal: {fmtMoney(m.securitySummary?.balance)}</div>
                      </td>
                      <td data-label="Status"><span className={`badge ${m.isBlocked ? 'danger' : 'green'}`}>{m.isBlocked ? 'Blocked' : 'Active'}</span></td>
                      <td data-label="Reason">
                        {m.blockReason || '—'}
                        {m.blockRequest?.status === 'pending' && (
                          <div className="small" style={{ marginTop: 4, color: '#b45309', fontWeight: 600 }}>
                            Pending Admin: {m.blockRequest.action} request{m.blockRequest.requestedByCode ? ` by ${m.blockRequest.requestedByCode}` : ''}{m.blockRequest.requestedBranchName ? ` (${m.blockRequest.requestedBranchName})` : ''}: {m.blockRequest.reason}
                          </div>
                        )}
                        {m.blockRequest?.status === 'awaiting_branch' && (
                          <div className="small" style={{ marginTop: 4, color: '#0369a1', fontWeight: 600 }}>
                            Awaiting Branch Approval ({m.blockRequest.requestedBranchName || m.branch?.name || 'Branch'}): Security {fmtMoney(m.blockRequest.securityAmount)} (set by {m.blockRequest.adminDecidedByCode || 'Admin'})
                          </div>
                        )}
                        {m.blockRequest?.status === 'rejected' && m.blockRequest?.rejectReason && (
                          <div className="small" style={{ marginTop: 4, color: '#b91c1c' }}>
                            Last {m.blockRequest.action} request rejected: {m.blockRequest.rejectReason}
                          </div>
                        )}
                        {!m.isBlocked && m.activeUnblockCredit && (
                          <div className="small" style={{ marginTop: 4, color: '#15803d', fontWeight: 600 }}>
                            Unblock Security Credited: {fmtMoney(m.activeUnblockCredit.amount)} ({m.activeUnblockCredit.branchName || 'Branch'})
                          </div>
                        )}
                      </td>
                      <td data-label="Actions" className="actions-col">
                        <div className="row-actions">
                          <button className="btn sm" onClick={() => setDialog({ type: 'history', member: m })}>History</button>
                          {m.blockRequest?.status === 'awaiting_branch' && m.blockRequest.canAct !== false && (
                            <>
                              <button
                                className="btn sm primary"
                                disabled={decidingId === m.id}
                                onClick={async () => {
                                  setDecidingId(m.id);
                                  try {
                                    const r = await api.members.setBlocked(m.id, { decision: 'branch_approve' });
                                    toast.success(r.message || 'Approved & security credited');
                                    load();
                                  } catch (err) { toast.error(err.message); }
                                  finally { setDecidingId(''); }
                                }}
                              >
                                Branch Approve ({fmtMoney(m.blockRequest.securityAmount)})
                              </button>
                              <button
                                className="btn sm danger-outline"
                                disabled={decidingId === m.id}
                                onClick={() => setDialog({ type: 'branch_reject', member: m })}
                              >
                                Branch Reject
                              </button>
                            </>
                          )}
                          {isAdminUser ? (
                            <>
                              {m.blockRequest?.status === 'pending' && (
                                <>
                                  <button
                                    className="btn sm primary"
                                    disabled={decidingId === m.id}
                                    onClick={async () => {
                                      if (m.blockRequest.action === 'unblock') {
                                        setDialog({ type: 'admin_unblock', member: m });
                                        return;
                                      }
                                      setDecidingId(m.id);
                                      try {
                                        const r = await api.members.setBlocked(m.id, { decision: 'approve' });
                                        toast.success(r.message || 'Request approved');
                                        load();
                                      } catch (err) { toast.error(err.message); }
                                      finally { setDecidingId(''); }
                                    }}
                                  >
                                    Approve {m.blockRequest.action}
                                  </button>
                                  <button
                                    className="btn sm danger-outline"
                                    disabled={decidingId === m.id}
                                    onClick={() => setDialog({ type: 'reject', member: m })}
                                  >
                                    Reject
                                  </button>
                                </>
                              )}
                              {!m.isBlocked && m.activeUnblockCredit && (
                                <button className="btn sm danger-outline" onClick={() => setDialog({ type: 'revert_credit', member: m })}>
                                  Delete Credit
                                </button>
                              )}
                              {m.isBlocked ? (
                                <button className="btn sm primary" onClick={() => setDialog({ type: 'unblock', member: m })}>Unblock</button>
                              ) : (
                                <button className="btn sm danger-outline" onClick={() => setDialog({ type: 'block', member: m })}>Block</button>
                              )}
                            </>
                          ) : m.blockRequest?.status === 'pending' ? (
                            <span className="badge amber">Pending Admin</span>
                          ) : m.blockRequest?.status === 'awaiting_branch' ? null : m.isBlocked ? (
                            <button className="btn sm primary" onClick={() => setDialog({ type: 'unblock', member: m, isRequest: true })}>Request Unblock</button>
                          ) : (
                            <button className="btn sm danger-outline" onClick={() => setDialog({ type: 'block', member: m, isRequest: true })}>Request Block</button>
                          )}
                        </div>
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

      {(dialog?.type === 'block' || dialog?.type === 'unblock' || dialog?.type === 'reject' || dialog?.type === 'branch_reject') && (
        <ReasonDialog member={dialog.member} action={dialog.type} isRequest={Boolean(dialog.isRequest)} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} />
      )}
      {dialog?.type === 'admin_unblock' && (
        <AdminApproveUnblockDialog member={dialog.member} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} />
      )}
      {dialog?.type === 'revert_credit' && (
        <RevertCreditDialog member={dialog.member} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} />
      )}
      {dialog?.type === 'history' && <HistoryDialog member={dialog.member} onClose={() => setDialog(null)} />}
    </>
  );
}
