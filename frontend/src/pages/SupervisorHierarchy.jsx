import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import { PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import FormField from '../components/ui/FormField.jsx';
import { useToast } from '../components/ui/Toast.jsx';

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const todayStr = () => new Date().toISOString().slice(0, 10);
const monthStartStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

const LEVEL_BADGE = {
  1: { label: 'L1 · ZM', color: '#7c3aed', bg: '#f5f3ff' },
  2: { label: 'L2 · RM', color: '#2563eb', bg: '#eff6ff' },
  3: { label: 'L3 · AM', color: '#059669', bg: '#ecfdf5' },
  4: { label: 'L4 · Branch', color: '#475569', bg: '#f1f5f9' },
};

export default function SupervisorHierarchy() {
  const toast = useToast();
  const [tab, setTab] = useState('tree'); // 'tree' | 'assign' | 'reports' | 'history'
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState({ designations: [], branches: [], employees: [], history: [] });

  // Single assign form
  const [editEmpId, setEditEmpId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [supervisorId, setSupervisorId] = useState('');
  const [branchSet, setBranchSet] = useState(new Set());
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  // Bulk subordinate assign (RMs -> ZM, AMs -> RM)
  const [bulkManagerId, setBulkManagerId] = useState('');
  const [bulkSubSet, setBulkSubSet] = useState(new Set());
  const [bulkNote, setBulkNote] = useState('');

  // Consolidated report state
  const [reportManagerId, setReportManagerId] = useState('');
  const [fromDate, setFromDate] = useState(monthStartStr);
  const [toDate, setToDate] = useState(todayStr);
  const [report, setReport] = useState(null);
  const [reportLoading, setReportLoading] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.hr.hierarchy();
      setData(res || { designations: [], branches: [], employees: [], history: [] });
    } catch (err) {
      toast.error(err.message || 'Failed to load hierarchy');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const loadReport = useCallback(async () => {
    setReportLoading(true);
    try {
      const res = await api.hr.hierarchyReport({
        managerId: reportManagerId || undefined,
        from: fromDate,
        to: toDate,
      });
      setReport(res);
    } catch (err) {
      toast.error(err.message || 'Failed to load consolidated report');
    } finally {
      setReportLoading(false);
    }
  }, [reportManagerId, fromDate, toDate, toast]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (tab === 'reports') loadReport();
  }, [tab, loadReport]);

  const employees = data.employees || [];
  const branches = data.branches || [];
  const designations = data.designations || [];
  const history = data.history || [];

  const selectEmployeeForEdit = (emp) => {
    setEditEmpId(emp.id);
    setDesignationId(emp.designation?.id || '');
    setSupervisorId(emp.supervisor?.id || '');
    setBranchSet(new Set((emp.supervisedBranches || []).map((b) => String(b.id))));
    setNote('');
    setTab('assign');
  };

  const handleSaveSingle = async (e) => {
    e.preventDefault();
    if (!editEmpId) return toast.error('Select an employee first');
    setSaving(true);
    try {
      await api.hr.assignHierarchy({
        employeeId: editEmpId,
        designationId: designationId || undefined,
        supervisorId,
        supervisedBranchIds: [...branchSet],
        note,
      });
      toast.success('Hierarchy assignment updated & logged');
      setNote('');
      loadOverview();
    } catch (err) {
      toast.error(err.message || 'Failed to update assignment');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveBulk = async (e) => {
    e.preventDefault();
    if (!bulkManagerId || bulkSubSet.size === 0) {
      return toast.error('Select a reporting manager and at least one subordinate');
    }
    setSaving(true);
    try {
      const res = await api.hr.assignHierarchy({
        supervisorId: bulkManagerId,
        subordinateIds: [...bulkSubSet],
        note: bulkNote,
      });
      toast.success(`Updated ${res.updatedCount || 0} reporting assignments`);
      setBulkSubSet(new Set());
      setBulkNote('');
      loadOverview();
    } catch (err) {
      toast.error(err.message || 'Bulk assignment failed');
    } finally {
      setSaving(false);
    }
  };

  // Build ZM -> RM -> AM -> Branches tree
  const zms = useMemo(() => employees.filter((e) => e.level === 1), [employees]);
  const rms = useMemo(() => employees.filter((e) => e.level === 2), [employees]);
  const ams = useMemo(() => employees.filter((e) => e.level === 3), [employees]);
  const managers = useMemo(() => employees.filter((e) => e.level <= 3), [employees]);

  const bySupervisor = useMemo(() => {
    const m = new Map();
    for (const e of employees) {
      const sid = String(e.supervisor?.id || 'unassigned');
      if (!m.has(sid)) m.set(sid, []);
      m.get(sid).push(e);
    }
    return m;
  }, [employees]);

  const branchStaffMap = useMemo(() => {
    const m = new Map();
    for (const e of employees) {
      const bid = String(e.branch?.id || '');
      if (!bid) continue;
      if (!m.has(bid)) m.set(bid, []);
      m.get(bid).push(e);
    }
    return m;
  }, [employees]);

  const renderAmNode = (am) => {
    const amBranches = am.supervisedBranches || [];
    return (
      <div key={am.id} style={{ marginLeft: 18, marginTop: 8, padding: 10, borderLeft: '3px solid #059669', background: '#f8fafc', borderRadius: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 6px', borderRadius: 4, background: LEVEL_BADGE[3].bg, color: LEVEL_BADGE[3].color, marginRight: 6 }}>L3 · AM</span>
            <strong>{am.employeeCode} — {am.name}</strong>
            <span className="muted small" style={{ marginLeft: 8 }}>({amBranches.length} branches)</span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn sm" onClick={() => { setReportManagerId(am.id); setTab('reports'); }}>Report</button>
            <button type="button" className="btn sm" onClick={() => selectEmployeeForEdit(am)}>Edit / Transfer</button>
          </div>
        </div>
        {amBranches.length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 8, marginTop: 8 }}>
            {amBranches.map((b) => {
              const bStaff = (branchStaffMap.get(String(b.id)) || []).filter((s) => s.level === 4);
              return (
                <div key={b.id} style={{ padding: 8, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 12 }}>
                  <strong>{b.code} — {b.name}</strong>
                  <div className="muted small" style={{ marginTop: 4 }}>
                    {bStaff.length === 0 ? 'No active branch staff' : bStaff.map((s) => `${s.employeeCode} (${s.designation?.name || 'Staff'})`).join(', ')}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderRmNode = (rm) => {
    const childAms = (bySupervisor.get(String(rm.id)) || []).filter((c) => c.level === 3 || (c.supervisedBranches?.length || 0) > 0);
    return (
      <div key={rm.id} style={{ marginLeft: 18, marginTop: 10, padding: 12, borderLeft: '3px solid #2563eb', background: '#fff', border: '1px solid #dbeafe', borderRadius: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 6px', borderRadius: 4, background: LEVEL_BADGE[2].bg, color: LEVEL_BADGE[2].color, marginRight: 6 }}>L2 · RM</span>
            <strong>{rm.employeeCode} — {rm.name}</strong>
            <span className="muted small" style={{ marginLeft: 8 }}>({childAms.length} AMs)</span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn sm" onClick={() => { setReportManagerId(rm.id); setTab('reports'); }}>Report</button>
            <button type="button" className="btn sm" onClick={() => selectEmployeeForEdit(rm)}>Edit / Transfer</button>
          </div>
        </div>
        {childAms.map(renderAmNode)}
      </div>
    );
  };

  const orphanRms = rms.filter((r) => !r.supervisor || !zms.some((z) => String(z.id) === String(r.supervisor.id)));
  const orphanAms = ams.filter((a) => !a.supervisor || !rms.some((r) => String(r.id) === String(a.supervisor.id)));

  return (
    <>
      <PageHeader
        title="Supervisor Hierarchy & Reporting System"
        description="Level 1 Zonal Manager (ZM) → Level 2 Regional Manager (RM) → Level 3 Area Manager (AM) → Branches → Level 4 Employees (CM, SCM, ABM, BM, SBM)"
      />

      <div className="panel" style={{ marginBottom: 14 }}>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <button type="button" className={`btn ${tab === 'tree' ? 'primary' : ''}`} onClick={() => setTab('tree')}>Hierarchy Tree</button>
          <button type="button" className={`btn ${tab === 'assign' ? 'primary' : ''}`} onClick={() => setTab('assign')}>Admin Assignment &amp; Transfer</button>
          <button type="button" className={`btn ${tab === 'reports' ? 'primary' : ''}`} onClick={() => setTab('reports')}>Consolidated Reports</button>
          <button type="button" className={`btn ${tab === 'history' ? 'primary' : ''}`} onClick={() => setTab('history')}>Transfer History ({history.length})</button>
          <button type="button" className="btn" onClick={loadOverview} disabled={loading}>Refresh</button>
        </div>
      </div>

      {loading ? <Spinner /> : null}

      {/* TAB 1: HIERARCHY TREE */}
      {!loading && tab === 'tree' && (
        <div className="panel">
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
            <div className="notice small"><strong>ZMs:</strong> {zms.length}</div>
            <div className="notice small"><strong>RMs:</strong> {rms.length}</div>
            <div className="notice small"><strong>AMs:</strong> {ams.length}</div>
            <div className="notice small"><strong>Branches:</strong> {branches.length}</div>
            <div className="notice small"><strong>Active Staff:</strong> {employees.length}</div>
          </div>

          {zms.map((zm) => {
            const childRms = (bySupervisor.get(String(zm.id)) || []).filter((c) => c.level === 2);
            const directAms = (bySupervisor.get(String(zm.id)) || []).filter((c) => c.level === 3);
            return (
              <div key={zm.id} style={{ marginBottom: 14, padding: 14, border: '1px solid #ddd6fe', borderLeft: '4px solid #7c3aed', borderRadius: 10, background: '#faf5ff' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 6px', borderRadius: 4, background: LEVEL_BADGE[1].bg, color: LEVEL_BADGE[1].color, marginRight: 6 }}>L1 · ZM</span>
                    <strong style={{ fontSize: 15 }}>{zm.employeeCode} — {zm.name}</strong>
                    <span className="muted small" style={{ marginLeft: 8 }}>({childRms.length} RMs)</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="btn sm primary" onClick={() => { setReportManagerId(zm.id); setTab('reports'); }}>Consolidated Report</button>
                    <button type="button" className="btn sm" onClick={() => selectEmployeeForEdit(zm)}>Edit / Transfer</button>
                  </div>
                </div>
                {childRms.map(renderRmNode)}
                {directAms.map(renderAmNode)}
              </div>
            );
          })}

          {orphanRms.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <strong>Regional Managers (Unassigned to ZM)</strong>
              {orphanRms.map(renderRmNode)}
            </div>
          )}

          {orphanAms.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <strong>Area Managers (Unassigned to RM)</strong>
              {orphanAms.map(renderAmNode)}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ADMIN ASSIGNMENT & TRANSFER */}
      {!loading && tab === 'assign' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
          <div className="panel">
            <h3>1. Assign Designation, Reporting Manager &amp; Branches</h3>
            <form onSubmit={handleSaveSingle} className="form-grid">
              <FormField id="hemp" label="Select Employee / Manager" required className="span-2">
                <select
                  id="hemp"
                  value={editEmpId}
                  onChange={(e) => {
                    const found = employees.find((x) => x.id === e.target.value);
                    if (found) selectEmployeeForEdit(found);
                    else setEditEmpId(e.target.value);
                  }}
                >
                  <option value="">-- Choose Employee --</option>
                  {employees.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.employeeCode} — {e.name} ({e.designation?.name || 'Staff'})
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField id="hdesig" label="Designation (CM / SCM / ABM / BM / SBM / AM / RM / ZM)" className="span-2">
                <select id="hdesig" value={designationId} onChange={(e) => setDesignationId(e.target.value)}>
                  <option value="">-- Keep Current --</option>
                  {designations.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </FormField>

              <FormField id="hsup" label="Reporting Manager (Supervisor)" className="span-2">
                <select id="hsup" value={supervisorId} onChange={(e) => setSupervisorId(e.target.value)}>
                  <option value="">-- None (Top Level / Unassigned) --</option>
                  {employees.filter((e) => e.id !== editEmpId).map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.employeeCode} — {e.name} ({e.designation?.name || 'Staff'})
                    </option>
                  ))}
                </select>
              </FormField>

              <div className="span-2">
                <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                  Assigned Supervised Branches (For Area Manager / Manager) ({branchSet.size} selected)
                </label>
                <div style={{ maxHeight: 190, overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: 8, padding: 8, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 4 }}>
                  {branches.map((b) => {
                    const checked = branchSet.has(String(b.id));
                    return (
                      <label key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const next = new Set(branchSet);
                            if (checked) next.delete(String(b.id));
                            else next.add(String(b.id));
                            setBranchSet(next);
                          }}
                        />
                        <span>{b.code} — {b.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <FormField id="hnote" label="Assignment / Transfer Note" className="span-2">
                <input id="hnote" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Promoted / Transferred to RM-02" />
              </FormField>

              <div className="span-2">
                <button type="submit" className="btn primary" disabled={saving || !editEmpId}>
                  {saving ? 'Saving…' : 'Save Hierarchy Assignment'}
                </button>
              </div>
            </form>
          </div>

          <div className="panel">
            <h3>2. Bulk Assign Multiple RMs / AMs / Staff Under a Manager</h3>
            <form onSubmit={handleSaveBulk} className="form-grid">
              <FormField id="bkmgr" label="Select Parent Manager (ZM / RM / AM)" required className="span-2">
                <select id="bkmgr" value={bulkManagerId} onChange={(e) => setBulkManagerId(e.target.value)}>
                  <option value="">-- Choose Parent Manager --</option>
                  {managers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.employeeCode} — {m.name} ({m.designation?.name || 'Manager'})
                    </option>
                  ))}
                </select>
              </FormField>

              <div className="span-2">
                <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                  Select Subordinate Managers / Staff ({bulkSubSet.size} selected)
                </label>
                <div style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: 8, padding: 8 }}>
                  {employees.filter((e) => e.id !== bulkManagerId).map((e) => {
                    const checked = bulkSubSet.has(String(e.id));
                    return (
                      <label key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, padding: '3px 0', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const next = new Set(bulkSubSet);
                            if (checked) next.delete(String(e.id));
                            else next.add(String(e.id));
                            setBulkSubSet(next);
                          }}
                        />
                        <span>
                          <strong>{e.employeeCode}</strong> — {e.name} ({e.designation?.name || 'Staff'})
                          {e.supervisor ? <span className="muted"> · Current: {e.supervisor.employeeCode}</span> : null}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <FormField id="bknote" label="Reason / Note" className="span-2">
                <input id="bknote" value={bulkNote} onChange={(e) => setBulkNote(e.target.value)} placeholder="Zone / Region restructuring" />
              </FormField>

              <div className="span-2">
                <button type="submit" className="btn primary" disabled={saving || !bulkManagerId || bulkSubSet.size === 0}>
                  {saving ? 'Assigning…' : 'Assign Selected Under Manager'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* TAB 3: CONSOLIDATED HIERARCHY REPORTS */}
      {!loading && tab === 'reports' && (
        <div className="panel">
          <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
            <select value={reportManagerId} onChange={(e) => setReportManagerId(e.target.value)} style={{ minWidth: 240 }}>
              <option value="">All Network (Super Admin Consolidated)</option>
              {managers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.employeeCode} — {m.name} ({m.designation?.name || 'Manager'})
                </option>
              ))}
            </select>
            <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            <button type="button" className="btn primary" onClick={loadReport} disabled={reportLoading}>
              {reportLoading ? 'Loading…' : 'Generate Report'}
            </button>
          </div>

          {reportLoading ? <Spinner /> : report?.summary && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 10, marginBottom: 18 }}>
                {[
                  ['Total Employees', report.summary.totalEmployees],
                  ['Total Branches', report.summary.totalBranches],
                  ['Total Loans', report.summary.totalLoans],
                  ['Total Disbursement', inr(report.summary.totalDisbursement)],
                  ['Total Collection', inr(report.summary.totalCollection)],
                  ['Daily Collection', inr(report.summary.dailyCollection)],
                  ['Monthly Collection', inr(report.summary.monthlyCollection)],
                  ['Pending Collection', inr(report.summary.pendingCollection)],
                  ['Overdue Collection', inr(report.summary.overdueCollection)],
                  ['NPA Accounts', report.summary.npaCount],
                  ['NPA Amount', inr(report.summary.npaAmount)],
                  ['NPA Recovery', inr(report.summary.recoveryAmount)],
                ].map(([label, val]) => (
                  <div key={label} style={{ padding: 12, border: '1px solid #e2e8f0', borderRadius: 8, background: '#f8fafc' }}>
                    <div className="muted small">{label}</div>
                    <strong style={{ fontSize: 16 }}>{val}</strong>
                  </div>
                ))}
              </div>

              <h3>Branch Performance</h3>
              <div className="table-wrap" style={{ marginBottom: 18 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Branch</th><th className="num">Staff</th><th className="num">Loans</th><th className="num">Disbursement</th><th className="num">Collection</th><th className="num">Daily</th><th className="num">Monthly</th><th className="num">Pending</th><th className="num">Overdue</th><th className="num">NPA</th><th className="num">Recovery</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(report.branchPerformance || []).map((b) => (
                      <tr key={b.branchId}>
                        <td><strong>{b.branchCode}</strong> — {b.branchName}</td>
                        <td className="num">{b.employeesCount}</td>
                        <td className="num">{b.totalLoans}</td>
                        <td className="num">{inr(b.totalDisbursement)}</td>
                        <td className="num">{inr(b.totalCollection)}</td>
                        <td className="num">{inr(b.dailyCollection)}</td>
                        <td className="num">{inr(b.monthlyCollection)}</td>
                        <td className="num">{inr(b.pendingCollection)}</td>
                        <td className="num">{inr(b.overdueCollection)}</td>
                        <td className="num">{b.npaCount} ({inr(b.npaAmount)})</td>
                        <td className="num">{inr(b.recoveryAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <h3>Employee Performance</h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Employee</th><th>Designation</th><th>Branch</th><th className="num">Loans</th><th className="num">Disbursement</th><th className="num">Collection</th><th className="num">Pending</th><th className="num">Overdue</th><th className="num">NPA</th><th className="num">Recovery</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(report.employeePerformance || []).map((ep) => (
                      <tr key={ep.employeeCode}>
                        <td><strong>{ep.employeeCode}</strong> — {ep.name}</td>
                        <td>{ep.designation}</td>
                        <td>{ep.branchCode || ep.branchName || '—'}</td>
                        <td className="num">{ep.totalLoans}</td>
                        <td className="num">{inr(ep.totalDisbursement)}</td>
                        <td className="num">{inr(ep.totalCollection)}</td>
                        <td className="num">{inr(ep.pendingCollection)}</td>
                        <td className="num">{inr(ep.overdueCollection)}</td>
                        <td className="num">{ep.npaCount} ({inr(ep.npaAmount)})</td>
                        <td className="num">{inr(ep.recoveryAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 4: ASSIGNMENT & TRANSFER HISTORY */}
      {!loading && tab === 'history' && (
        <div className="panel">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th><th>Employee</th><th>Action</th><th>From</th><th>To</th><th>Note</th><th>By</th>
                </tr>
              </thead>
              <tbody>
                {history.length === 0 ? (
                  <tr><td colSpan={7} className="muted">No hierarchy changes recorded yet.</td></tr>
                ) : history.map((h) => (
                  <tr key={h._id}>
                    <td>{h.createdAt ? new Date(h.createdAt).toLocaleString('en-IN') : '—'}</td>
                    <td><strong>{h.employeeCode}</strong> — {h.employeeName}</td>
                    <td style={{ textTransform: 'uppercase', fontWeight: 700, fontSize: 11 }}>{h.action}</td>
                    <td>
                      {h.action === 'designation' ? (h.fromDesignation || '—')
                        : h.action === 'branches' ? ((h.fromBranches || []).join(', ') || '—')
                          : (h.fromSupervisorCode ? `${h.fromSupervisorCode} (${h.fromSupervisorName})` : 'None')}
                    </td>
                    <td>
                      {h.action === 'designation' ? (h.toDesignation || '—')
                        : h.action === 'branches' ? ((h.toBranches || []).join(', ') || 'None')
                          : (h.toSupervisorCode ? `${h.toSupervisorCode} (${h.toSupervisorName})` : 'None')}
                    </td>
                    <td>{h.note || '—'}</td>
                    <td>{h.byCode || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
