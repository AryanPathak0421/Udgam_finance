import { useEffect, useState } from 'react';
import { api } from '../../../api/client.js';
import { useEmployeeApp } from '../EmployeeAppContext.jsx';
import Icon from '../../../components/Icon.jsx';

export default function EmployeeReports() {
  const { t } = useEmployeeApp();
  const [tab, setTab] = useState('disbursements'); // 'disbursements' | 'requisitions' | 'approvals' | 'npa' | 'targets'
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [loading, setLoading] = useState(true);
  const [reportData, setReportData] = useState(null);
  const [error, setError] = useState('');

  const fetchReports = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.employeeApp.employeeReports({ dateFrom, dateTo });
      setReportData(res);
    } catch (err) {
      setError(err.message || 'Failed to fetch employee reports');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchReports();
  }, [dateFrom, dateTo]);

  const summary = reportData?.summary || {};

  return (
    <div className="emp-page-container">
      {/* Header & Date Filter Card */}
      <div className="emp-card">
        <h2 style={{ fontSize: '1.2rem', fontWeight: 800, margin: '0 0 8px 0', color: 'var(--emp-text)', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="chart" size={20} style={{ color: 'var(--emp-primary)' }} /> My Performance &amp; Reports
        </h2>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10 }}>
          <div>
            <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 2 }}>From Date:</label>
            <input type="date" className="emp-input" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} style={{ padding: '6px' }} />
          </div>
          <div>
            <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 2 }}>To Date:</label>
            <input type="date" className="emp-input" value={dateTo} onChange={(e) => setDateTo(e.target.value)} style={{ padding: '6px' }} />
          </div>
        </div>
      </div>

      {/* KPI Overview Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10, marginBottom: 12 }}>
        <div className="emp-card" style={{ margin: 0, padding: 12, background: 'linear-gradient(135deg, #1e40af, #3b82f6)', color: '#fff' }}>
          <div style={{ fontSize: '0.72rem', opacity: 0.9 }}>My Disbursements</div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, marginTop: 2 }}>
            ₹{Number(summary.totalDisbursed || 0).toLocaleString('en-IN')}
          </div>
          <div style={{ fontSize: '0.7rem', opacity: 0.85, marginTop: 2 }}>
            {summary.disbursementCount || 0} Loans Disbursed
          </div>
        </div>

        <div className="emp-card" style={{ margin: 0, padding: 12, background: 'linear-gradient(135deg, #065f46, #10b981)', color: '#fff' }}>
          <div style={{ fontSize: '0.72rem', opacity: 0.9 }}>NPA Recovered</div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, marginTop: 2 }}>
            ₹{Number(summary.totalNpaRecovered || 0).toLocaleString('en-IN')}
          </div>
          <div style={{ fontSize: '0.78rem', background: 'rgba(255,255,255,0.22)', padding: '2px 8px', borderRadius: 6, display: 'inline-block', marginTop: 4, fontWeight: 700 }}>
            10% Incentive: ₹{Number(summary.npaRecoveryCommission || ((summary.totalNpaRecovered || 0) * 0.1)).toLocaleString('en-IN')}
          </div>
          <div style={{ fontSize: '0.7rem', opacity: 0.85, marginTop: 2 }}>
            {summary.npaRecoveryCount || 0} Recoveries
          </div>
        </div>

        {/* Item 16: New Members Added KPI Card */}
        <div className="emp-card" style={{ margin: 0, padding: 12, background: 'linear-gradient(135deg, #0284c7, #0ea5e9)', color: '#fff' }}>
          <div style={{ fontSize: '0.72rem', opacity: 0.9 }}>New Members Added</div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, marginTop: 2 }}>
            {summary.newMembersCount || 0}
          </div>
          <div style={{ fontSize: '0.7rem', opacity: 0.85, marginTop: 2 }}>
            Registered by Staff
          </div>
        </div>

        <div className="emp-card" style={{ margin: 0, padding: 12, border: '1px solid var(--emp-border)' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--emp-text-muted)' }}>Requisitions</div>
          <div style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--emp-text)', marginTop: 2 }}>
            {summary.requisitionCount || 0}
          </div>
          <div style={{ fontSize: '0.7rem', color: '#059669', marginTop: 2 }}>
            {summary.approvalCount || 0} Approved
          </div>
        </div>

        <div className="emp-card" style={{ margin: 0, padding: 12, border: '1px solid var(--emp-border)' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--emp-text-muted)' }}>Center Surveys</div>
          <div style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--emp-primary)', marginTop: 2 }}>
            {summary.centerSurveyCount || 0}
          </div>
          <div style={{ fontSize: '0.7rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
            Surveyed Centers
          </div>
        </div>

        {/* Point 16 & Item 11: Product Sales Metric */}
        <div className="emp-card" style={{ margin: 0, padding: 12, background: 'linear-gradient(135deg, #7c3aed, #a855f7)', color: '#fff' }}>
          <div style={{ fontSize: '0.72rem', opacity: 0.9 }}>Actual Product Sales</div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, marginTop: 2 }}>
            ₹{Number(summary.totalProductSales || 0).toLocaleString('en-IN')}
          </div>
          <div style={{ fontSize: '0.7rem', opacity: 0.85, marginTop: 2 }}>
            {summary.productSalesCount || 0} Delivered / Completed
            {Boolean(summary.pendingBookingsCount) && (
              <span style={{ display: 'block', opacity: 0.9, marginTop: 2, fontSize: '0.68rem' }}>
                • {summary.pendingBookingsCount} Bookings Pending Approval
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', overflowX: 'auto', gap: 6, marginBottom: 12, paddingBottom: 4 }}>
        {[
          { id: 'disbursements', label: 'Disbursements' },
          { id: 'members', label: 'New Members Added' },
          { id: 'productSales', label: 'Product Sell Requests' },
          { id: 'surveys', label: 'New Center Surveys' },
          { id: 'requisitions', label: 'Requisitions' },
          { id: 'approvals', label: 'Approvals' },
          { id: 'npa', label: 'NPA Recovery' },
          { id: 'targets', label: 'Targets' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            style={{
              padding: '6px 12px',
              borderRadius: 20,
              fontSize: '0.78rem',
              fontWeight: 700,
              whiteSpace: 'nowrap',
              border: tab === t.id ? '2px solid var(--emp-primary)' : '1px solid var(--emp-border)',
              background: tab === t.id ? 'var(--emp-primary)' : 'var(--emp-card-bg)',
              color: tab === t.id ? '#fff' : 'var(--emp-text)',
              cursor: 'pointer',
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Content */}
      {loading ? (
        <div style={{ textAlign: 'center', padding: '30px', color: 'var(--emp-text-muted)' }}>Loading reports...</div>
      ) : error || !reportData ? (
        <div className="emp-card" style={{ textAlign: 'center', padding: '24px' }}>
          <div style={{ color: '#dc2626', fontWeight: 700, marginBottom: 8 }}>
            {error || 'Unable to load reports right now.'}
          </div>
          <button
            type="button"
            onClick={fetchReports}
            style={{
              padding: '8px 16px',
              borderRadius: 8,
              border: 'none',
              background: 'var(--emp-primary)',
              color: '#fff',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Retry
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* Tab 1: Disbursements */}
          {tab === 'disbursements' && (
            (reportData.disbursements || []).length === 0 ? (
              <div className="emp-card" style={{ textAlign: 'center', padding: '24px', color: 'var(--emp-text-muted)' }}>
                No disbursements under your code for this period.
              </div>
            ) : (
              (reportData.disbursements || []).map((d, i) => (
                <div key={i} className="emp-card" style={{ margin: 0, padding: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '0.92rem' }}>{d.borrower}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)' }}>
                        Loan: <strong>{d.loanId}</strong> • Date: {d.date} • {d.mode}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: 800, color: 'var(--emp-primary)' }}>₹{d.amount.toLocaleString('en-IN')}</div>
                      <span className="emp-badge emp-badge-success" style={{ fontSize: '0.68rem' }}>Disbursed</span>
                    </div>
                  </div>
                </div>
              ))
            )
          )}

          {/* Item 16: Tab New Members Added */}
          {tab === 'members' && (
            (reportData.newMembers || []).length === 0 ? (
              <div className="emp-card" style={{ textAlign: 'center', padding: '24px', color: 'var(--emp-text-muted)' }}>
                No new members registered under your code for this period.
              </div>
            ) : (
              (reportData.newMembers || []).map((m) => (
                <div key={m.id || m.code} className="emp-card" style={{ margin: 0, padding: 12, border: '1px solid var(--emp-border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--emp-text)' }}>{m.name}</div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                        Code: <strong>{m.code}</strong> • Mobile: <strong>{m.mobile || 'N/A'}</strong>
                      </div>
                      {m.fatherName && (
                        <div style={{ fontSize: '0.74rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                          Guardian / Spouse: {m.fatherName}
                        </div>
                      )}
                      {m.village && (
                        <div style={{ fontSize: '0.72rem', color: 'var(--emp-text-muted)', marginTop: 1 }}>
                          Location: {m.village}
                        </div>
                      )}
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <span className="emp-badge emp-badge-success" style={{ fontSize: '0.68rem' }}>
                        Registered
                      </span>
                      <div style={{ fontSize: '0.72rem', color: 'var(--emp-text-muted)', marginTop: 4 }}>
                        {m.date}
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )
          )}

          {/* Tab 2: New Center Surveys */}
          {tab === 'surveys' && (
            (reportData.centerSurveys || []).length === 0 ? (
              <div className="emp-card" style={{ textAlign: 'center', padding: '24px', color: 'var(--emp-text-muted)' }}>
                No center surveys recorded under your code for this period.
              </div>
            ) : (
              (reportData.centerSurveys || []).map((c, i) => (
                <div key={i} className="emp-card" style={{ margin: 0, padding: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '0.98rem', color: 'var(--emp-primary)' }}>{c.centerName}</div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--emp-text)', marginTop: 2 }}>
                        Contact: <strong>{c.contactName}</strong> ({c.contactNumber})
                      </div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                        📍 {c.location?.address || (c.location?.lat ? `GPS: ${c.location.lat.toFixed(4)}, ${c.location.lng.toFixed(4)}` : 'Location not recorded')}
                      </div>
                      {c.notes && (
                        <div style={{ fontSize: '0.74rem', color: 'var(--emp-text-muted)', marginTop: 4, background: '#f8fafc', padding: '4px 8px', borderRadius: 4 }}>
                          Notes: {c.notes}
                        </div>
                      )}
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <span className="emp-badge emp-badge-info" style={{ fontSize: '0.68rem' }}>
                        {c.date}
                      </span>
                    </div>
                  </div>
                  {c.image && (
                    <div style={{ marginTop: 8 }}>
                      <img src={c.image} alt={c.centerName} style={{ maxHeight: 120, maxWidth: '100%', borderRadius: 6, objectFit: 'cover' }} />
                    </div>
                  )}
                </div>
              ))
            )
          )}

          {/* Tab 3: Requisitions */}
          {tab === 'requisitions' && (
            (reportData.requisitions || []).length === 0 ? (
              <div className="emp-card" style={{ textAlign: 'center', padding: '24px', color: 'var(--emp-text-muted)' }}>
                No loan requisitions created in this period.
              </div>
            ) : (
              (reportData.requisitions || []).map((r, i) => (
                <div key={i} className="emp-card" style={{ margin: 0, padding: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '0.92rem' }}>{r.borrower}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)' }}>
                        Form: {r.formId} • Date: {r.date}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: 800 }}>₹{r.amount.toLocaleString('en-IN')}</div>
                      <span className={`emp-badge ${r.status === 'approved' ? 'emp-badge-success' : 'emp-badge-warning'}`} style={{ fontSize: '0.68rem' }}>
                        {r.status}
                      </span>
                    </div>
                  </div>
                </div>
              ))
            )
          )}

          {/* Tab 3: Approvals */}
          {tab === 'approvals' && (
            (reportData.approvals || []).length === 0 ? (
              <div className="emp-card" style={{ textAlign: 'center', padding: '24px', color: 'var(--emp-text-muted)' }}>
                No approved requisitions found.
              </div>
            ) : (
              (reportData.approvals || []).map((a, i) => (
                <div key={i} className="emp-card" style={{ margin: 0, padding: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '0.92rem' }}>{a.borrower}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)' }}>Form: {a.formId}</div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: 800, color: '#059669' }}>₹{a.amount.toLocaleString('en-IN')}</div>
                      <span className="emp-badge emp-badge-success" style={{ fontSize: '0.68rem', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <Icon name="checkcircle" size={10} /> Approved
                      </span>
                    </div>
                  </div>
                </div>
              ))
            )
          )}

          {/* Tab 4: NPA Recovery */}
          {tab === 'npa' && (
            (reportData.npaRecovery || []).length === 0 ? (
              <div className="emp-card" style={{ textAlign: 'center', padding: '24px', color: 'var(--emp-text-muted)' }}>
                No NPA recovery payments logged in this period.
              </div>
            ) : (
              (reportData.npaRecovery || []).map((p, i) => (
                <div key={i} className="emp-card" style={{ margin: 0, padding: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '0.92rem' }}>{p.member}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)' }}>
                        Rcpt: {p.receiptNo} • Date: {p.date} • Mode: {p.payMode}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: 800, color: '#059669' }}>+₹{p.amount.toLocaleString('en-IN')}</div>
                      <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#15803d', marginTop: 2 }}>
                        10% Incentive: +₹{Number(p.commission || (p.amount * 0.1)).toLocaleString('en-IN')}
                      </div>
                      <span className="emp-badge emp-badge-danger" style={{ fontSize: '0.68rem', marginTop: 2 }}>NPA Recovered</span>
                    </div>
                  </div>
                </div>
              ))
            )
          )}

          {/* Point 16: Tab Product Sell Requests */}
          {tab === 'productSales' && (
            (reportData.productSales || []).length === 0 ? (
              <div className="emp-card" style={{ textAlign: 'center', padding: '24px', color: 'var(--emp-text-muted)' }}>
                No product sell requests recorded for this period.
              </div>
            ) : (
              (reportData.productSales || []).map((p, i) => (
                <div key={p.id || i} className="emp-card" style={{ margin: 0, padding: 12, border: '1px solid var(--emp-border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <strong style={{ fontSize: '0.92rem', color: 'var(--emp-text)' }}>{p.productName}</strong>
                      <div style={{ fontSize: '0.78rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                        Order: <strong>{p.orderId}</strong> • Member: {p.memberName || p.memberCode}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                        Qty: <strong>{p.quantity}</strong> • Mode: <span style={{ textTransform: 'capitalize' }}>{p.payMode}</span> • Date: {p.date}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: 800, color: '#7c3aed', fontSize: '1rem' }}>
                        ₹{Number(p.totalAmount).toLocaleString('en-IN')}
                      </div>
                      <span
                        className={`emp-badge ${p.isActualSale || p.status === 'completed' || p.status === 'approved' ? 'emp-badge-success' : 'emp-badge-warning'}`}
                        style={{ fontSize: '0.68rem', textTransform: 'capitalize' }}
                      >
                        {p.isActualSale || p.status === 'completed' || p.status === 'approved' ? '✓ Completed Sale' : '⏳ Booking (Pending)'}
                      </span>
                    </div>
                  </div>
                </div>
              ))
            )
          )}

          {/* Tab 5: Targets Show */}
          {tab === 'targets' && (
            (reportData.targets || []).length === 0 ? (
              <div className="emp-card" style={{ textAlign: 'center', padding: '24px', color: 'var(--emp-text-muted)' }}>
                No active targets assigned.
              </div>
            ) : (
              (reportData.targets || []).map((t) => (
                <div key={t.id} className="emp-card">
                  <h4 style={{ fontSize: '0.95rem', fontWeight: 800, margin: '0 0 10px 0' }}>
                    Period: {new Date(t.fromDate).toLocaleDateString()} — {new Date(t.toDate).toLocaleDateString()}
                  </h4>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: 2 }}>
                        <span>Disbursement Target (D6):</span>
                        <strong>₹{t.achieved?.d6 || 0} / ₹{t.targets?.d6 || 0}</strong>
                      </div>
                      <div style={{ height: 6, borderRadius: 3, background: 'var(--emp-border)', overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${Math.min(100, Math.round(((t.achieved?.d6 || 0) / (t.targets?.d6 || 1)) * 100))}%`, background: 'var(--emp-primary)' }} />
                      </div>
                    </div>

                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: 2 }}>
                        <span>NPA Recovery Target:</span>
                        <strong>₹{t.achieved?.npaRecovery || 0} / ₹{t.targets?.npaRecoveryPaise ? t.targets.npaRecoveryPaise / 100 : 0}</strong>
                      </div>
                      <div style={{ height: 6, borderRadius: 3, background: 'var(--emp-border)', overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${Math.min(100, Math.round(((t.achieved?.npaRecovery || 0) / (t.targets?.npaRecoveryPaise ? t.targets.npaRecoveryPaise / 100 : 1)) * 100))}%`, background: '#059669' }} />
                      </div>
                      <div style={{ fontSize: '0.74rem', color: '#059669', fontWeight: 700, marginTop: 3 }}>
                        10% Incentive Earned: ₹{Number(t.achieved?.npaRecoveryCommission || ((t.achieved?.npaRecovery || 0) * 0.1)).toLocaleString('en-IN')}
                      </div>
                    </div>

                    {/* Point 16 & Item 11: Product Sell Target */}
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: 2 }}>
                        <span>Product Sell Target (Actual Completed Sales):</span>
                        <strong>₹{t.achieved?.productSales || 0} / ₹{t.targets?.productSales || 10000}</strong>
                      </div>
                      <div style={{ height: 6, borderRadius: 3, background: 'var(--emp-border)', overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${Math.min(100, Math.round(((t.achieved?.productSales || 0) / (t.targets?.productSales || 10000)) * 100))}%`, background: '#7c3aed' }} />
                      </div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                        * Target counts actual completed product sales only. Booked orders are counted once delivered/approved.
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )
          )}
        </div>
      )}
    </div>
  );
}

