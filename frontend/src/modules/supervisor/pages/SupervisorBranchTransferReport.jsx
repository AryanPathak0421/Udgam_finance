import React, { useEffect, useState } from 'react';
import { api } from '../../../api/client.js';
import Icon from '../../../components/Icon.jsx';

export default function SupervisorBranchTransferReport() {
  const [transfers, setTransfers] = useState([]);
  const [branches, setBranches] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Transfer Staff Modal
  const [showNewModal, setShowNewModal] = useState(false);
  const [selectedEmpId, setSelectedEmpId] = useState('');
  const [toBranchId, setToBranchId] = useState('');
  const [effectiveDate, setEffectiveDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    loadTransfers();
  }, []);

  async function loadTransfers() {
    setLoading(true);
    setError('');
    try {
      const res = await api.supervisorApp.branchTransferReport();
      setTransfers(res.transfers || []);
      setBranches(res.branches || []);
      setStaffList(res.staff || []);
    } catch (err) {
      setError(err.message || 'Failed to load branch transfer report');
    } finally {
      setLoading(false);
    }
  }

  async function handleDecide(id, action) {
    setBusyId(id);
    setError('');
    setSuccess('');
    try {
      const res = await api.supervisorApp.decideBranchTransfer(id, { action });
      setSuccess(res.message || `Transfer ${action} successfully`);
      loadTransfers();
    } catch (err) {
      setError(err.message || `Failed to ${action} transfer`);
    } finally {
      setBusyId('');
    }
  }

  async function handleCreateTransfer(e) {
    e.preventDefault();
    if (!selectedEmpId || !toBranchId) {
      setError('Please select both staff member and target branch');
      return;
    }
    setSubmitting(true);
    setError('');
    setSuccess('');
    try {
      const res = await api.supervisorApp.requestStaffBranchTransfer({
        employeeId: selectedEmpId,
        toBranchId,
        effectiveDate,
        reason: reason.trim(),
      });
      setSuccess(res.message || 'Transfer request submitted!');
      setShowNewModal(false);
      setSelectedEmpId('');
      setToBranchId('');
      setReason('');
      loadTransfers();
    } catch (err) {
      setError(err.message || 'Failed to submit transfer request');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="sup-page-container">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800 }}>Branch Transfer Requests</h2>
          <div style={{ fontSize: '0.8rem', color: 'var(--sup-text-muted)' }}>
            Approve/Reject &amp; Transfer Staff to Another Branch
          </div>
        </div>
        <button
          type="button"
          className="sup-btn sm primary"
          style={{ width: 'auto' }}
          onClick={() => setShowNewModal(true)}
        >
          + Transfer Staff
        </button>
      </div>

      {error && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', background: 'var(--sup-danger-light)', color: 'var(--sup-danger)', borderRadius: 10, fontSize: '0.85rem', marginBottom: 14 }}>
          <Icon name="alertcircle" size={16} />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', background: 'var(--sup-success-light)', color: 'var(--sup-success)', borderRadius: 10, fontSize: '0.85rem', marginBottom: 14 }}>
          <Icon name="checkcircle" size={16} />
          <span>{success}</span>
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: 'center', padding: '30px 0', color: 'var(--sup-text-muted)' }}>
          Loading transfer requests…
        </div>
      ) : transfers.length === 0 ? (
        <div className="sup-card" style={{ textAlign: 'center', padding: '24px 0', color: 'var(--sup-text-muted)' }}>
          No branch transfer requests found for your supervised branches
        </div>
      ) : (
        transfers.map((t) => {
          const emp = t.employee || {};
          const isPending = !t.status || t.status === 'pending';
          return (
            <div key={t._id} className="sup-card" style={{ padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <strong style={{ fontSize: '0.95rem' }}>{emp.name || t.employeeName || 'Staff Member'}</strong>
                  <div style={{ fontSize: '0.75rem', color: 'var(--sup-text-muted)' }}>
                    {emp.employeeCode || t.employeeCode || '—'} • {emp.designation?.name || 'Staff'}
                  </div>
                </div>
                <span
                  style={{
                    background: t.status === 'approved' ? 'var(--sup-success-light)' : t.status === 'rejected' ? 'var(--sup-danger-light)' : 'var(--sup-warning-light)',
                    color: t.status === 'approved' ? 'var(--sup-success)' : t.status === 'rejected' ? 'var(--sup-danger)' : 'var(--sup-warning)',
                    padding: '2px 8px',
                    borderRadius: 10,
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                  }}
                >
                  {t.status || 'Pending'}
                </span>
              </div>

              <div style={{ marginTop: 10, fontSize: '0.82rem', padding: '10px', background: 'var(--sup-bg)', borderRadius: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--sup-text-muted)', display: 'block' }}>From Branch</span>
                    <strong>{t.fromBranch?.name || t.fromBranchName || 'Current Branch'}</strong>
                  </div>
                  <Icon name="arrowright" size={16} color="var(--sup-primary)" />
                  <div style={{ textAlign: 'right' }}>
                    <span style={{ fontSize: '0.72rem', color: 'var(--sup-text-muted)', display: 'block' }}>To Branch</span>
                    <strong>{t.toBranch?.name || t.toBranchName || 'Target Branch'}</strong>
                  </div>
                </div>

                {t.effectiveDate && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                    <span style={{ color: 'var(--sup-text-muted)' }}>Effective Date:</span>
                    <strong>{new Date(t.effectiveDate).toLocaleDateString()}</strong>
                  </div>
                )}

                {t.remark && (
                  <div style={{ marginTop: 4 }}>
                    <span style={{ color: 'var(--sup-text-muted)' }}>Reason: </span>
                    <span>{t.remark}</span>
                  </div>
                )}
              </div>

              {isPending && (
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <button
                    type="button"
                    className="sup-btn sm"
                    style={{ flex: 1, background: 'var(--sup-success)' }}
                    disabled={busyId === t._id}
                    onClick={() => handleDecide(t._id, 'approved')}
                  >
                    ✓ Approve
                  </button>
                  <button
                    type="button"
                    className="sup-btn sm"
                    style={{ flex: 1, background: 'var(--sup-danger)' }}
                    disabled={busyId === t._id}
                    onClick={() => handleDecide(t._id, 'rejected')}
                  >
                    ✕ Reject
                  </button>
                </div>
              )}
            </div>
          );
        })
      )}

      {/* New Staff Branch Transfer Modal */}
      {showNewModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'var(--sup-card-bg)', width: '100%', maxWidth: 400, borderRadius: 16, padding: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <strong style={{ fontSize: '1.05rem' }}>Transfer Staff to Branch</strong>
              <button className="sup-icon-btn" onClick={() => setShowNewModal(false)}>
                <Icon name="cross" size={16} />
              </button>
            </div>
            <form onSubmit={handleCreateTransfer}>
              <div className="sup-input-group">
                <label className="sup-label">Select Staff *</label>
                <select className="sup-select" required value={selectedEmpId} onChange={(e) => setSelectedEmpId(e.target.value)}>
                  <option value="">-- Choose Staff --</option>
                  {staffList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code}) — {s.branchName || 'Branch'}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sup-input-group">
                <label className="sup-label">Target Branch *</label>
                <select className="sup-select" required value={toBranchId} onChange={(e) => setToBranchId(e.target.value)}>
                  <option value="">-- Choose Target Branch --</option>
                  {branches.map((b) => (
                    <option key={b._id} value={b._id}>
                      {b.code} — {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sup-input-group">
                <label className="sup-label">Effective Date *</label>
                <input type="date" required className="sup-input" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
              </div>
              <div className="sup-input-group">
                <label className="sup-label">Transfer Reason</label>
                <textarea rows={2} className="sup-textarea" placeholder="Reason for transfer…" value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              <button type="submit" className="sup-btn" disabled={submitting}>
                {submitting ? 'Submitting…' : 'Submit Branch Transfer'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
