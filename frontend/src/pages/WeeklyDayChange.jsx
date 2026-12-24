import { Fragment, useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import FormField from '../components/ui/FormField.jsx';
import Modal from '../components/ui/Modal.jsx';
import { EmptyState, ErrorState, PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import useDebounce from '../hooks/useDebounce.js';

const WEEKDAYS = [
  { value: 1, label: 'Monday' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
  { value: 6, label: 'Saturday' },
];

const LIMIT_MSG = 'Maximum 3 Day Change Limit Reached. Please Contact Admin.';
const dmy = (s) => (s ? new Date(`${String(s).slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN') : '—');
const dmyTime = (s) => (s ? new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const inr = (n) => (n == null || Number.isNaN(Number(n)) ? '—' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/**
 * Shared modal to inspect preserved Weekly Collection Day change history and old schedule snapshots.
 */
export function DayChangeHistoryModal({ loan, onClose }) {
  const [openSchedIdx, setOpenSchedIdx] = useState(null);
  if (!loan) return null;
  const history = [...(loan.dayChangeHistory || [])].reverse();

  return (
    <Modal open title={`Collection Day History — ${loan.loanId || loan.formId}`} size="lg" onClose={onClose}
      footer={<button className="btn primary" onClick={onClose}>Close</button>}>
      <div className="muted small" style={{ marginBottom: 10 }}>
        Current Day: <strong>{loan.collectionDayName || '—'}</strong> · Scheme: {loan.schemeName} · EMI: {inr(loan.emi)} (Unchanged) · Total: {inr(loan.totalAmount)} (Unchanged)
      </div>
      {history.length === 0 ? (
        <EmptyState title="No day changes recorded" description="Whenever the weekly collection day changes, old schedules and employee audit details appear here." />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date &amp; Time</th>
                <th>Changed By</th>
                <th>Branch</th>
                <th>Old → New Day</th>
                <th>From Inst.</th>
                <th>Type</th>
                <th>Reason</th>
                <th>Old Schedule</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h, i) => (
                <Fragment key={`${h.changedAt}-${i}`}>
                  <tr>
                    <td>{dmyTime(h.changedAt)}</td>
                    <td><strong>{h.changedByName || 'Staff'}</strong>{h.changedByCode ? <div className="muted small">{h.changedByCode}</div> : null}</td>
                    <td>{h.actorBranchName || '—'}</td>
                    <td><span className="badge grey">{h.oldDayName}</span> → <span className="badge green">{h.newDayName}</span></td>
                    <td>#{h.effectiveFromInstallment || 1}</td>
                    <td>
                      {h.viaAdminApproval ? (
                        <span className="badge">Admin Approved{h.approvedByName ? ` (${h.approvedByName})` : ''}</span>
                      ) : h.isOtherBranch ? (
                        <span className="badge grey">Other Branch</span>
                      ) : (
                        <span className="badge green">Direct</span>
                      )}
                    </td>
                    <td>{h.reason || '—'}</td>
                    <td>
                      {h.oldSchedule?.length ? (
                        <button type="button" className="btn sm" onClick={() => setOpenSchedIdx(openSchedIdx === i ? null : i)}>
                          {openSchedIdx === i ? 'Hide' : `View (${h.oldSchedule.length})`}
                        </button>
                      ) : '—'}
                    </td>
                  </tr>
                  {openSchedIdx === i && h.oldSchedule?.length > 0 && (
                    <tr>
                      <td colSpan={8} style={{ background: '#f8fafc', padding: 10 }}>
                        <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>
                          Preserved Old Schedule Snapshot (Old End Date: {dmy(h.oldEmiEndDate)} → New End Date: {dmy(h.newEmiEndDate)})
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {h.oldSchedule.slice(0, 60).map((s) => (
                            <span key={s.no} className="badge grey">#{s.no}: {dmy(s.dueDate)}</span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

/**
 * Shared modal for Weekly Collection Day Change (Direct for Admin/Same Branch/Other Branch <=3,
 * and Admin Approval Request submission after 3 Other-Branch changes).
 */
export function WeeklyDayChangeModal({ loan, branchId, forceRequest = false, onClose, onUpdated }) {
  const { user } = useAuth();
  const toast = useToast();
  const isAdmin = ['super_admin', 'admin'].includes(user?.role);
  const currentDay = Number(loan?.collectionDay || 1);
  const firstChoice = WEEKDAYS.find((d) => d.value !== currentDay)?.value || 1;

  const [newDay, setNewDay] = useState(firstChoice);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [limitHit, setLimitHit] = useState(Boolean(loan?.limitReached && !isAdmin));

  if (!loan) return null;
  const used = loan.otherBranchDayChangeCount || 0;
  const limit = loan.otherBranchLimit || 3;
  const hasPending = Boolean(loan.pendingRequest);
  const requestMode = forceRequest || limitHit;

  async function submitDirect() {
    setBusy(true);
    setErr('');
    try {
      const res = await api.loanPayments.changeCollectionDay(loan.id, { newDay: Number(newDay), reason: reason.trim(), branch: branchId });
      toast.success(res.message || 'Collection day updated');
      onUpdated();
    } catch (e) {
      if (e.status === 403 || String(e.message).includes('Maximum 3 Day Change Limit')) {
        setLimitHit(true);
        setErr(LIMIT_MSG);
      } else {
        setErr(e.message || 'Unable to update collection day');
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitRequest() {
    setBusy(true);
    setErr('');
    try {
      const res = await api.loanPayments.requestDayChange(loan.id, { newDay: Number(newDay), reason: reason.trim(), branch: branchId });
      toast.success(res.message || 'Day change request sent to Admin for approval');
      onUpdated();
    } catch (e) {
      setErr(e.message || 'Unable to send request');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title={`${forceRequest ? 'Req Admin (Day Change Request)' : 'Weekly Collection Day Change'} — ${loan.loanId || loan.formId}`} onClose={onClose} busy={busy}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          {requestMode ? (
            !hasPending && <button className="btn primary" onClick={submitRequest} disabled={busy}>Send for Admin Approval</button>
          ) : (
            <button className="btn primary" onClick={submitDirect} disabled={busy}>Update Collection Day</button>
          )}
        </>
      }>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8, marginBottom: 12, padding: 10, borderRadius: 8, background: '#f8fafc' }}>
        <div><div className="muted small">Loan ID</div><strong>{loan.loanId || loan.formId}</strong></div>
        <div><div className="muted small">Borrower</div><strong>{loan.borrowerName || loan.lines?.[0]?.name || '—'}</strong></div>
        <div><div className="muted small">Loan Branch</div><strong>{loan.branch?.name || '—'}</strong></div>
        <div><div className="muted small">Current Day</div><span className="badge green">{loan.collectionDayName || '—'}</span></div>
        <div><div className="muted small">EMI (Unchanged)</div><strong>{inr(loan.emi)}</strong></div>
        <div><div className="muted small">Total Amount (Unchanged)</div><strong>{inr(loan.totalAmount)}</strong></div>
      </div>

      {!isAdmin && (
        <div className="muted small" style={{ marginBottom: 10 }}>
          Day Changes Used: <strong>{used} / {limit}</strong> ({Math.max(0, limit - used)} remaining without Admin approval)
        </div>
      )}

      {limitHit && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b' }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>3-Change Limit Reached</div>
          <div className="small">{LIMIT_MSG} Select the new collection day below and send an approval request to Admin.</div>
        </div>
      )}

      {hasPending && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 8, background: '#f0f9ff', border: '1px solid #bae6fd', color: '#075985' }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Pending Admin Approval</div>
          <div className="small">Already requested: <strong>{loan.pendingRequest.oldDayName} → {loan.pendingRequest.newDayName}</strong> by {loan.pendingRequest.requestedByName}.</div>
        </div>
      )}

      {err && !limitHit && <p className="field-error" style={{ marginTop: 0 }}>{err}</p>}

      {!hasPending && (
        <>
          <FormField id="wd-new-day" label="New Collection Day" required>
            <select id="wd-new-day" value={newDay} onChange={(e) => setNewDay(Number(e.target.value))}>
              {WEEKDAYS.filter((d) => d.value !== currentDay).map((d) => (
                <option key={d.value} value={d.value}>{d.label}</option>
              ))}
            </select>
          </FormField>
          <FormField id="wd-reason" label="Reason / Remark">
            <input id="wd-reason" value={reason} maxLength={200} placeholder="e.g. Borrower unavailable on previous weekday" onChange={(e) => setReason(e.target.value)} />
          </FormField>
        </>
      )}
      <p className="muted small" style={{ marginBottom: 0 }}>
        Only this Loan ID&apos;s unpaid weekly schedule shifts to the selected day. EMI amount, total amount, interest, and old schedules stay preserved.
      </p>
    </Modal>
  );
}

/**
 * Page for Weekly Loan Collection Day Change, Other-Branch Loan ID Pinning, and Admin 4th+ Request Approvals.
 */
export default function WeeklyDayChange() {
  const { user } = useAuth();
  const toast = useToast();
  const isAdmin = ['super_admin', 'admin'].includes(user?.role);

  const [tab, setTab] = useState('pinned');
  const [branches, setBranches] = useState([]);
  const [branch, setBranch] = useState('');
  const [search, setSearch] = useState('');
  const q = useDebounce(search, 300);

  const [searchRows, setSearchRows] = useState([]);
  const [searching, setSearching] = useState(false);

  const [pinnedRows, setPinnedRows] = useState([]);
  const [loadingPinned, setLoadingPinned] = useState(true);
  const [errorPinned, setErrorPinned] = useState('');

  const [reqStatus, setReqStatus] = useState('pending');
  const [requests, setRequests] = useState([]);
  const [loadingReqs, setLoadingReqs] = useState(false);

  const [changeLoan, setChangeLoan] = useState(null);
  const [reqAdminMode, setReqAdminMode] = useState(false);
  const [historyLoan, setHistoryLoan] = useState(null);
  const [rejecting, setRejecting] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [busyId, setBusyId] = useState('');

  useEffect(() => {
    api.groups.branchOptions().then((r) => {
      const items = r.items || [];
      setBranches(items);
      if (items.length === 1) setBranch(items[0].id);
    }).catch(() => {});
  }, []);

  const loadPinned = useCallback(async () => {
    setLoadingPinned(true);
    setErrorPinned('');
    try {
      const r = await api.loanPayments.pinned(branch || undefined);
      setPinnedRows(r.items || []);
    } catch (e) {
      setErrorPinned(e.message || 'Failed to load pinned loans');
    } finally {
      setLoadingPinned(false);
    }
  }, [branch]);

  const loadRequests = useCallback(async () => {
    setLoadingReqs(true);
    try {
      const r = await api.loanPayments.dayChangeRequests({ status: reqStatus || undefined });
      setRequests(r.items || []);
    } catch (e) {
      toast.error(e.message || 'Failed to load requests');
    } finally {
      setLoadingReqs(false);
    }
  }, [reqStatus, toast]);

  const runSearch = useCallback(async () => {
    if (q.trim().length < 2) { setSearchRows([]); return; }
    setSearching(true);
    try {
      const r = await api.loanPayments.weeklySearch(q.trim(), branch || undefined);
      setSearchRows(r.items || []);
    } catch (e) {
      toast.error(e.message || 'Search failed');
    } finally {
      setSearching(false);
    }
  }, [q, branch, toast]);

  useEffect(() => { loadPinned(); }, [loadPinned]);
  useEffect(() => { loadRequests(); }, [loadRequests]);
  useEffect(() => { runSearch(); }, [runSearch]);

  async function refreshAll() {
    await Promise.all([loadPinned(), loadRequests(), runSearch()]);
  }

  async function handleUnpin(loan) {
    setBusyId(loan.id);
    try {
      await api.loanPayments.unpin(loan.id, branch || undefined);
      toast.success(`Unpinned ${loan.loanId || loan.formId}`);
      await refreshAll();
    } catch (e) {
      toast.error(e.message || 'Unpin failed');
    } finally {
      setBusyId('');
    }
  }

  async function approveReq(r) {
    setBusyId(r.id);
    try {
      const res = await api.loanPayments.decideDayChangeRequest(r.id, { decision: 'approve' });
      toast.success(res.message || 'Day change request approved');
      await refreshAll();
    } catch (e) {
      toast.error(e.message || 'Approval failed');
    } finally {
      setBusyId('');
    }
  }

  async function rejectReq() {
    if (rejectReason.trim().length < 2) return toast.error('Enter a rejection reason');
    setBusyId(rejecting.id);
    try {
      await api.loanPayments.decideDayChangeRequest(rejecting.id, { decision: 'reject', reason: rejectReason.trim() });
      toast.success('Request rejected');
      setRejecting(null);
      setRejectReason('');
      await refreshAll();
    } catch (e) {
      toast.error(e.message || 'Rejection failed');
    } finally {
      setBusyId('');
    }
  }

  const pendingCount = requests.filter((x) => x.status === 'pending').length;

  return (
    <>
      <PageHeader
        title="Weekly Collection Day Change &amp; Req Admin"
        description="Search Weekly loans of your branch to change collection day (up to 3 direct changes) or select a day and send a request to Admin (Req Admin)."
      />
      <div className="panel">
        <div className="toolbar" style={{ flexWrap: 'wrap', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className={`btn sm${tab === 'pinned' ? ' primary' : ''}`} onClick={() => setTab('pinned')}>
              Search, Req Admin &amp; Day Change ({pinnedRows.length})
            </button>
            <button type="button" className={`btn sm${tab === 'requests' ? ' primary' : ''}`} onClick={() => setTab('requests')}>
              Admin Approval Requests {reqStatus === 'pending' && pendingCount > 0 ? `(${pendingCount})` : ''}
            </button>
          </div>
          {branches.length > 1 && (
            <select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Panel Branch">
              <option value="">{isAdmin ? 'All branches' : 'My primary branch'}</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}
            </select>
          )}
        </div>

        {tab === 'pinned' ? (
          <>
            <div style={{ margin: '12px 0' }}>
              <FormField id="weekly-pin-search" label="Search Weekly Loan ID (Your Branch)">
                <input
                  id="weekly-pin-search"
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Enter Loan ID, Form ID or Receipt No (min 2 chars, e.g. UDGAMPL or UDGRP)"
                />
              </FormField>
            </div>

            {searching && <Spinner label="Searching weekly loans…" />}
            {!searching && q.trim().length >= 2 && (
              <div style={{ marginBottom: 18 }}>
                <h4 style={{ margin: '0 0 8px' }}>Search Results ({searchRows.length})</h4>
                {searchRows.length === 0 ? (
                  <EmptyState title="No matching weekly loans" description="Only active Weekly collection loans appear here." />
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Loan ID</th>
                          <th>Borrower</th>
                          <th>Loan Branch</th>
                          <th>Scheme / Type</th>
                          <th className="num">EMI</th>
                          <th>Current Day</th>
                          <th>Day Change Count</th>
                          <th className="actions-col">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {searchRows.map((row) => (
                          <tr key={row.id}>
                            <td><strong>{row.loanId || row.formId}</strong><div className="muted small">{row.receiptNo}</div></td>
                            <td><strong>{row.borrowerCode}</strong> {row.borrowerName}</td>
                            <td>{row.branch?.name || '—'} {row.isOtherBranch && <span className="badge grey">Other Branch</span>}</td>
                            <td>{row.schemeName} <span className="muted small">({row.kind})</span></td>
                            <td className="num">{inr(row.emi)}</td>
                            <td><span className="badge green">{row.collectionDayName || '—'}</span></td>
                            <td>
                              {row.otherBranchDayChangeCount || 0} / {row.otherBranchLimit || 3}
                              {row.limitReached && !isAdmin && <div className="small" style={{ color: '#b91c1c' }}>Limit Reached</div>}
                            </td>
                            <td className="actions-col">
                              <div className="row-actions">
                                <button type="button" className="btn sm primary" onClick={() => { setReqAdminMode(true); setChangeLoan(row); }}>
                                  Req Admin
                                </button>
                                {!row.limitReached || isAdmin ? (
                                  <button type="button" className="btn sm" onClick={() => { setReqAdminMode(false); setChangeLoan(row); }}>
                                    Change Day
                                  </button>
                                ) : null}
                                {row.pinned && (
                                  <button type="button" className="btn sm" disabled={busyId === row.id} onClick={() => handleUnpin(row)}>Unpin</button>
                                )}
                                <button type="button" className="btn sm" onClick={() => setHistoryLoan(row)}>History</button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            <h4 style={{ margin: '10px 0 8px' }}>Pinned / Requested Loans in Branch Panel ({pinnedRows.length})</h4>
            {loadingPinned ? <Spinner label="Loading pinned loans…" /> : errorPinned ? <ErrorState message={errorPinned} onRetry={loadPinned} /> : pinnedRows.length === 0 ? (
              <EmptyState title="No loans requested/pinned yet" description="Search a Weekly Loan ID above and click 'Req Admin' to select a day and send an Admin approval request." />
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Loan ID</th>
                      <th>Borrower</th>
                      <th>Loan Branch</th>
                      <th>Scheme</th>
                      <th className="num">EMI</th>
                      <th>Collection Day</th>
                      <th>Day Change Count</th>
                      <th>Schedule</th>
                      <th className="actions-col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pinnedRows.map((row) => (
                      <tr key={row.id}>
                        <td><strong>{row.loanId || row.formId}</strong><div className="muted small">Pinned by {row.pinnedByName || 'Staff'}</div></td>
                        <td><strong>{row.borrowerCode}</strong> {row.borrowerName}</td>
                        <td>{row.branch?.name || '—'} {row.isOtherBranch && <span className="badge grey">Other Branch</span>}</td>
                        <td>{row.schemeName}</td>
                        <td className="num">{inr(row.emi)}</td>
                        <td><span className="badge green">{row.collectionDayName || '—'}</span></td>
                        <td>
                          <strong>{row.otherBranchDayChangeCount || 0} / {row.otherBranchLimit || 3}</strong>
                          {row.pendingRequest && <div className="small" style={{ color: '#0369a1' }}>Pending: {row.pendingRequest.newDayName}</div>}
                        </td>
                        <td>{dmy(row.emiStartDate)} → {dmy(row.emiEndDate)}</td>
                        <td className="actions-col">
                          <div className="row-actions">
                            <button type="button" className="btn sm primary" onClick={() => { setReqAdminMode(row.limitReached && !isAdmin); setChangeLoan(row); }}>
                              {row.limitReached && !isAdmin ? 'Req Admin' : 'Change Day'}
                            </button>
                            {!row.limitReached && !isAdmin && !row.pendingRequest && (
                              <button type="button" className="btn sm" onClick={() => { setReqAdminMode(true); setChangeLoan(row); }}>Req Admin</button>
                            )}
                            <button type="button" className="btn sm" onClick={() => setHistoryLoan(row)}>History ({row.dayChangeHistory?.length || 0})</button>
                            <button type="button" className="btn sm danger-outline" disabled={busyId === row.id} onClick={() => handleUnpin(row)}>Unpin</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 6, margin: '10px 0' }}>
              {[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['', 'All']].map(([k, lbl]) => (
                <button key={k || 'all'} type="button" className={`btn sm${reqStatus === k ? ' primary' : ''}`} onClick={() => setReqStatus(k)}>{lbl}</button>
              ))}
            </div>
            {loadingReqs ? <Spinner label="Loading requests…" /> : requests.length === 0 ? (
              <EmptyState title="No day change requests" description="4th+ Other-Branch weekly collection day change requests appear here for Admin approval." />
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Requested On</th>
                      <th>Loan ID</th>
                      <th>Loan Branch</th>
                      <th>Requested By</th>
                      <th>Old → New Day</th>
                      <th>Reason</th>
                      <th>Status</th>
                      {isAdmin && <th className="actions-col">Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map((r) => (
                      <tr key={r.id}>
                        <td>{dmyTime(r.createdAt)}</td>
                        <td><strong>{r.loanId}</strong></td>
                        <td>{r.loanBranch || '—'}</td>
                        <td><strong>{r.requestedByName}</strong>{r.requestedByBranchName ? <div className="muted small">{r.requestedByBranchName}</div> : null}</td>
                        <td><span className="badge grey">{r.oldDayName}</span> → <span className="badge green">{r.newDayName}</span></td>
                        <td>{r.reason || '—'}{r.rejectReason ? <div className="small" style={{ color: '#b91c1c' }}>Rejected: {r.rejectReason}</div> : null}</td>
                        <td>
                          <span className={`badge ${r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'danger' : ''}`}>
                            {r.status}
                          </span>
                          {r.decidedByName && <div className="muted small">by {r.decidedByName}</div>}
                        </td>
                        {isAdmin && (
                          <td className="actions-col">
                            {r.status === 'pending' ? (
                              <div className="row-actions">
                                <button type="button" className="btn sm primary" disabled={busyId === r.id} onClick={() => approveReq(r)}>Approve</button>
                                <button type="button" className="btn sm danger-outline" disabled={busyId === r.id} onClick={() => { setRejecting(r); setRejectReason(''); }}>Reject</button>
                              </div>
                            ) : '—'}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>

      {changeLoan && (
        <WeeklyDayChangeModal
          key={`${changeLoan.id}-${reqAdminMode}-${changeLoan.collectionDay}-${changeLoan.otherBranchDayChangeCount || 0}-${changeLoan.pendingRequest?.id || ''}`}
          loan={changeLoan}
          branchId={branch || undefined}
          forceRequest={reqAdminMode}
          onClose={() => { setChangeLoan(null); setReqAdminMode(false); }}
          onUpdated={() => { setChangeLoan(null); setReqAdminMode(false); refreshAll(); }}
        />
      )}
      {historyLoan && <DayChangeHistoryModal loan={historyLoan} onClose={() => setHistoryLoan(null)} />}
      {rejecting && (
        <Modal open title={`Reject Day Change — ${rejecting.loanId}`} onClose={() => setRejecting(null)} busy={Boolean(busyId)}
          footer={<><button className="btn" onClick={() => setRejecting(null)}>Back</button><button className="btn danger-outline" onClick={rejectReq} disabled={Boolean(busyId)}>Reject</button></>}>
          <FormField id="dc-rej-reason" label="Reason" required>
            <input id="dc-rej-reason" value={rejectReason} maxLength={200} autoFocus onChange={(e) => setRejectReason(e.target.value)} />
          </FormField>
        </Modal>
      )}
    </>
  );
}
