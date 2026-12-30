import { useEffect, useState } from 'react';
import { api } from '../../../api/client.js';
import { useEmployeeApp } from '../EmployeeAppContext.jsx';
import Icon from '../../../components/Icon.jsx';
import NpaMemberToolsModal from '../../../components/NpaMemberToolsModal.jsx';
import RazorpayQrStatus from '../../../components/RazorpayQrStatus.jsx';

export default function EmployeeNpaRecovery() {
  const { t, empUser } = useEmployeeApp();
  const [npaLoans, setNpaLoans] = useState([]);
  const [settlements, setSettlements] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState({ text: '', type: '' });
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');

  // Point 4: Dropdown filters (Branch-wise, Center-wise, Staff-wise)
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [branchReady, setBranchReady] = useState(false);
  const [selectedCenter, setSelectedCenter] = useState('all');
  const [selectedStaff, setSelectedStaff] = useState('all');

  // Point 15: Loan Type Tab Filter (All | Group | Personal | Business | MSME | Product)
  const [loanKindFilter, setLoanKindFilter] = useState('all');
  const [selectedGroup, setSelectedGroup] = useState('all');

  // Online Pay State (Opens directly under the member card)
  const [activeNpa, setActiveNpa] = useState(null);
  const [recoveryAmount, setRecoveryAmount] = useState('');
  const [payMode, setPayMode] = useState('cash'); // 'cash' | 'upi'
  const [reference, setReference] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Dynamic QR Code State
  const [qrModal, setQrModal] = useState(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [toolsLoan, setToolsLoan] = useState(null);

  const fetchNpa = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.employeeApp.npaLoans();
      setNpaLoans(res.items || []);
      setSettlements(res.settlements || []);
    } catch (err) {
      setError(err.message || 'Failed to fetch NPA loans list');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchNpa();
  }, []);

  const handleTogglePay = (item) => {
    if (activeNpa?.loanId === item.loanId) {
      // close if already open
      setActiveNpa(null);
      setQrModal(null);
      return;
    }
    setActiveNpa(item);
    setRecoveryAmount(String(item.totalOverdue || item.totalBalance || ''));
    setPayMode('cash');
    setReference('');
    setQrModal(null);
    setMessage({ text: '', type: '' });
  };

  const handleOpenQr = async () => {
    if (!recoveryAmount || Number(recoveryAmount) <= 0) {
      alert('Please enter a valid recovery amount first');
      return;
    }
    setQrLoading(true);
    try {
      const res = await api.employeeApp.companyQr({
        amount: Number(recoveryAmount),
        loanId: activeNpa.loanId,
        memberName: activeNpa.memberName,
      });
      setQrModal(res);
      setPayMode('upi');
    } catch (err) {
      alert(err.message || 'Failed to generate company QR code');
    } finally {
      setQrLoading(false);
    }
  };

  const handleConfirmRecovery = async (e) => {
    e.preventDefault();
    if (!activeNpa) return;
    const amount = Number(recoveryAmount);
    if (!amount || amount < 1) {
      alert('Enter a valid recovery amount of ₹1 or more');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.employeeApp.recoverNpa({
        loanPaymentId: activeNpa.loanPaymentId,
        memberCode: activeNpa.memberCode,
        amount,
        payMode,
        reference,
      });

      setMessage({
        text: `✓ NPA Recovery of ₹${amount.toLocaleString('en-IN')} recorded successfully! Receipt: ${res.receiptNo}`,
        type: 'success',
      });
      setActiveNpa(null);
      setQrModal(null);
      fetchNpa();
    } catch (err) {
      alert(err.message || 'NPA recovery submission failed');
    } finally {
      setSubmitting(false);
    }
  };

  // Filter options for dropdowns (Item 18 Fix: Center & Staff options mapped with label & code)
  // The branches of these loans. The page opens on the branch the employee works in; "All branches" shows every branch.
  const rawHomeBranchId = String(empUser?.branch?.id || empUser?.branch?._id || '');
  const homeBranchId = /^[a-f\d]{24}$/i.test(rawHomeBranchId) ? rawHomeBranchId : '';
  const branchOptions = [...new Map(npaLoans.filter((i) => i.branchId).map((i) => [i.branchId, i.branchName])).entries()].map(([id, name]) => ({ id, name }));
  const inBranch = (item) => {
    if (homeBranchId && item.branchId && String(item.branchId) !== homeBranchId) return false;
    return selectedBranch === 'all' || String(item.branchId) === String(selectedBranch);
  };
  const scopedNpa = npaLoans.filter(inBranch);
  useEffect(() => {
    if (branchReady || !homeBranchId) return;
    setSelectedBranch(homeBranchId);
    setBranchReady(true);
  }, [homeBranchId, branchReady]);

  const centerMap = new Map();
  scopedNpa.forEach((i) => {
    const val = i.groupCode || i.groupName;
    if (val && !centerMap.has(val)) {
      const label = i.groupCode && i.groupName && i.groupCode !== i.groupName
        ? `${i.groupCode} — ${i.groupName}`
        : (i.groupName || i.groupCode);
      centerMap.set(val, label);
    }
  });

  const staffMap = new Map();
  scopedNpa.forEach((i) => {
    const code = (i.staffCode || '').trim();
    if (code && !staffMap.has(code)) {
      const label = i.staffName && i.staffName !== code ? `${code} — ${i.staffName}` : code;
      staffMap.set(code, label);
    }
  });

  // Filter NPA loans by dropdowns, search, category, and Point 15 Loan Kind
  const settlementsInBranch = settlements.filter((item) => {
    if (!inBranch(item)) return false;
    if (selectedStaff !== 'all') {
      const ss = selectedStaff.toLowerCase();
      if (!(item.staffCode && item.staffCode.toLowerCase() === ss)) return false;
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      const match =
        (item.memberName || '').toLowerCase().includes(q) ||
        (item.memberCode || '').toLowerCase().includes(q) ||
        (item.loanId || '').toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });
  const filteredNpa = scopedNpa.filter((item) => {
    // Point 15 Loan Kind Filter: Group / Personal / Business / MSME / Product
    if (loanKindFilter !== 'all') {
      const itemKind = (item.loanKind || item.loanType || (item.groupName ? 'group' : 'personal')).toLowerCase();
      if (loanKindFilter === 'group') {
        if (itemKind !== 'group') return false;
        if (selectedGroup !== 'all') {
          if (item.groupName !== selectedGroup && item.groupCode !== selectedGroup) return false;
        }
      } else if (loanKindFilter === 'business') {
        if (!itemKind.includes('business') && !itemKind.includes('msme')) return false;
      } else if (loanKindFilter === 'msme') {
        if (!itemKind.includes('msme') && !itemKind.includes('business')) return false;
      } else if (loanKindFilter === 'personal') {
        if (!itemKind.includes('personal')) return false;
      } else if (loanKindFilter === 'product') {
        if (!itemKind.includes('product')) return false;
      }
    }

    if (!inBranch(item)) return false;

    // Item 18 Fix: Robust case-insensitive Center matching
    if (selectedCenter !== 'all') {
      const sc = selectedCenter.toLowerCase();
      const matchCenter =
        (item.groupCode && item.groupCode.toLowerCase() === sc) ||
        (item.groupName && item.groupName.toLowerCase() === sc) ||
        (item.groupCode && sc.includes(item.groupCode.toLowerCase())) ||
        (item.groupName && sc.includes(item.groupName.toLowerCase()));
      if (!matchCenter) return false;
    }

    // Item 18 Fix: Robust case-insensitive Staff matching
    if (selectedStaff !== 'all') {
      const ss = selectedStaff.toLowerCase();
      const matchStaff =
        (item.staffCode && item.staffCode.toLowerCase() === ss) ||
        (item.staffName && item.staffName.toLowerCase() === ss) ||
        (item.staffCode && ss.includes(item.staffCode.toLowerCase())) ||
        (item.staffName && ss.includes(item.staffName.toLowerCase()));
      if (!matchStaff) return false;
    }

    if (categoryFilter !== 'all' && (item.npaCategory || '').toLowerCase() !== categoryFilter.toLowerCase()) {
      return false;
    }
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (
      (item.memberName || '').toLowerCase().includes(q) ||
      (item.memberCode || '').toLowerCase().includes(q) ||
      (item.loanId || '').toLowerCase().includes(q) ||
      (item.groupName || '').toLowerCase().includes(q) ||
      String(item.phone || '').includes(q)
    );
  });

  // One NPA card (a loan, or a settlement loan): the same card and recovery panel for both.
  const renderNpaCard = (item) => {
            const isCardActive = activeNpa?.loanId === item.loanId;
            return (
              <div
                key={`${item.loanId}-${item.memberCode}`}
                className="emp-card"
                style={{
                  margin: 0,
                  border: isCardActive ? '2px solid #dc2626' : '1px solid #fca5a5',
                  boxShadow: isCardActive ? '0 4px 14px rgba(220, 38, 38, 0.15)' : 'none',
                  transition: 'all 0.2s ease',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontWeight: 800, fontSize: '0.98rem', color: '#991b1b' }}>
                        {item.memberName}
                      </span>
                      <span className="emp-badge emp-badge-danger" style={{ fontSize: '0.7rem' }}>
                        {item.npaCategory}
                      </span>
                    </div>

                    <div style={{ fontSize: '0.78rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                      Code: <strong>{item.memberCode}</strong> • Loan A/c: <strong>{item.loanId}</strong>
                    </div>

                    {item.phone && (
                      <div style={{ fontSize: '0.75rem', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <Icon name="phone" size={13} />
                        <a href={`tel:${item.phone}`} style={{ color: 'var(--emp-primary)', fontWeight: 600, textDecoration: 'none' }}>{item.phone}</a>
                      </div>
                    )}
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#dc2626' }}>
                      ₹{Number(item.totalOverdue).toLocaleString('en-IN')}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: '#dc2626', fontWeight: 600 }}>
                      {item.dpd} Days Overdue (DPD)
                    </div>
                  </div>
                </div>

                {/* Overdue breakdown */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--emp-border)', fontSize: '0.75rem' }}>
                  <div>
                    <span style={{ color: 'var(--emp-text-muted)' }}>Overdue Prin.</span>
                    <div style={{ fontWeight: 600 }}>₹{Number(item.overduePrincipal).toLocaleString('en-IN')}</div>
                  </div>
                  <div>
                    <span style={{ color: 'var(--emp-text-muted)' }}>Overdue Int.</span>
                    <div style={{ fontWeight: 600 }}>₹{Number(item.overdueInterest).toLocaleString('en-IN')}</div>
                  </div>
                  <div>
                    <span style={{ color: 'var(--emp-text-muted)' }}>Total Balance</span>
                    <div style={{ fontWeight: 700, color: '#dc2626' }}>₹{Number(item.totalBalance).toLocaleString('en-IN')}</div>
                  </div>
                </div>

                {/* Pay Now + Selfie & Synopsis Buttons */}
                <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="emp-btn-primary"
                    style={{
                      flex: 1,
                      padding: '10px',
                      fontSize: '0.85rem',
                      fontWeight: 700,
                      background: isCardActive ? '#475569' : '#b91c1c',
                    }}
                    onClick={() => handleTogglePay(item)}
                  >
                    {isCardActive ? '✕ Close Recovery Form' : 'Pay Now / Recover NPA'}
                  </button>
                  <button
                    type="button"
                    className="emp-btn-secondary"
                    style={{ padding: '10px 12px', fontSize: '0.82rem', fontWeight: 700, width: 'auto' }}
                    onClick={() => setToolsLoan(item)}
                  >
                    📷 Selfie &amp; Synopsis
                  </button>
                </div>

                {/* Point 9: Inline Payment Option directly beneath the member */}
                {isCardActive && (
                  <div
                    style={{
                      marginTop: 14,
                      padding: 14,
                      background: '#fff',
                      border: '2px solid #ef4444',
                      borderRadius: 10,
                      boxShadow: '0 4px 12px rgba(239, 68, 68, 0.1)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, paddingBottom: 8, borderBottom: '1px solid #fecaca' }}>
                      <div style={{ fontWeight: 800, fontSize: '0.95rem', color: '#991b1b', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Icon name="cash" size={16} />
                        <span>Payment Recovery for {item.memberName}</span>
                      </div>
                      <span className="emp-badge emp-badge-success" style={{ fontSize: '0.7rem' }}>
                        Online Pay
                      </span>
                    </div>

                    <form onSubmit={handleConfirmRecovery} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div>
                        <label style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--emp-text)', display: 'block', marginBottom: 4 }}>
                          Recovery Amount (₹) *
                        </label>
                        <input
                          type="number"
                          className="emp-input"
                          value={recoveryAmount}
                          onChange={(e) => setRecoveryAmount(e.target.value)}
                          style={{ fontSize: '1.15rem', fontWeight: 800, color: '#b91c1c' }}
                          required
                        />
                        <div style={{ fontSize: '0.72rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                          Total Overdue: ₹{Number(item.totalOverdue).toLocaleString('en-IN')} • Total Balance: ₹{Number(item.totalBalance).toLocaleString('en-IN')}
                        </div>
                      </div>

                      <div>
                        <label style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--emp-text)', display: 'block', marginBottom: 6 }}>
                          Recovery Payment Mode
                        </label>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                          <button
                            type="button"
                            onClick={() => setPayMode('cash')}
                            style={{
                              padding: '8px',
                              borderRadius: 8,
                              border: payMode === 'cash' ? '2px solid var(--emp-primary)' : '1px solid var(--emp-border)',
                              background: payMode === 'cash' ? 'var(--emp-primary-light)' : '#f8fafc',
                              fontWeight: 700,
                              fontSize: '0.82rem',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 6,
                            }}
                          >
                            <Icon name="cash" size={15} />
                            <span>Cash Collection</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPayMode('upi');
                              handleOpenQr();
                            }}
                            style={{
                              padding: '8px',
                              borderRadius: 8,
                              border: payMode === 'upi' ? '2px solid #059669' : '1px solid var(--emp-border)',
                              background: payMode === 'upi' ? '#ecfdf5' : '#f8fafc',
                              fontWeight: 700,
                              fontSize: '0.82rem',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 6,
                            }}
                          >
                            <Icon name="qrcode" size={15} />
                            <span>Company UPI QR</span>
                          </button>
                        </div>
                      </div>

                      {payMode === 'upi' && (
                        <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: 10, marginTop: 4 }}>
                          {qrLoading ? (
                            <div style={{ textAlign: 'center', padding: '12px 0', fontSize: '0.8rem', color: '#15803d' }}>
                              Generating dynamic QR code...
                            </div>
                          ) : qrModal ? (
                            <div style={{ textAlign: 'center' }}>
                              <div style={{ fontSize: '0.78rem', color: '#166534', fontWeight: 700, marginBottom: 6 }}>
                                Borrower scans & pays to {qrModal.companyName}
                              </div>
                              <div style={{ display: 'inline-block', padding: 8, background: '#fff', borderRadius: 8, border: '1px solid #86efac' }}>
                                <img src={qrModal.qrImageUrl} alt="QR Code" style={{ width: 180, height: 180, display: 'block' }} />
                              </div>
                              <div style={{ fontSize: '1rem', fontWeight: 800, color: '#059669', marginTop: 4 }}>
                                ₹{Number(qrModal.amount).toLocaleString('en-IN')}
                              </div>
                              <div style={{ fontSize: '0.72rem', color: '#166534' }}>
                                {qrModal.razorpay ? <RazorpayQrStatus razorpay={qrModal.razorpay} check={api.employeeApp.companyQrStatus} /> : <>UPI ID: <strong>{qrModal.upiId}</strong></>}
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="emp-btn-primary"
                              style={{ width: '100%', padding: '8px', fontSize: '0.8rem', background: '#059669' }}
                              onClick={handleOpenQr}
                            >
                              Generate Company QR Code
                            </button>
                          )}

                          <div style={{ marginTop: 10 }}>
                            <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--emp-text-muted)', display: 'block', marginBottom: 4 }}>
                              UPI / UTR Transaction ID (Reference)
                            </label>
                            <input
                              type="text"
                              className="emp-input"
                              placeholder="Enter 12-digit UPI UTR"
                              value={reference}
                              onChange={(e) => setReference(e.target.value)}
                            />
                          </div>
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                        <button
                          type="button"
                          className="emp-btn-secondary"
                          style={{ flex: 1, padding: '10px', fontSize: '0.82rem' }}
                          onClick={() => setActiveNpa(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="emp-btn-primary"
                          style={{ flex: 2, padding: '10px', fontSize: '0.85rem', fontWeight: 800, background: '#b91c1c' }}
                          disabled={submitting}
                        >
                          {submitting ? 'Recording...' : `Confirm Recovery (₹${Number(recoveryAmount || 0).toLocaleString('en-IN')})`}
                        </button>
                      </div>
                    </form>
                  </div>
                )}
              </div>
            );
  };

  return (
    <div className="emp-page-container">
      {/* Header Card */}
      <div className="emp-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2 style={{ fontSize: '1.2rem', fontWeight: 800, margin: 0, color: 'var(--emp-text)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Icon name="alert" size={20} style={{ color: 'var(--emp-danger)' }} />
              <span>NPA Recovery Management</span>
            </h2>
            <p style={{ fontSize: '0.8rem', color: 'var(--emp-text-muted)', margin: '4px 0 0 0' }}>
              Overdue defaulted loans (DPD &gt; 90). Settlement loans are listed below. Fast lookup & online recovery collection.
            </p>
          </div>
          <div style={{ textAlign: 'right', flexShrink: 0 }}>
            <div style={{ fontSize: '1.08rem', fontWeight: 900, color: '#dc2626' }}>
              ₹{Math.round(filteredNpa.reduce((sum, i) => sum + Number(i.totalOverdue || i.totalBalance || 0), 0)).toLocaleString('en-IN')}
            </div>
            <span className="emp-badge emp-badge-danger" style={{ fontWeight: 800, display: 'inline-block', marginTop: 2 }}>
              {filteredNpa.length} NPA Recovery
            </span>
          </div>
        </div>

        {/* Dropdown Filters (Point 4) */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, marginTop: 12, padding: '10px 12px', background: 'var(--emp-surface-subtle)', borderRadius: 10, border: '1px solid var(--emp-border)' }}>
          <div>
            <label style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--emp-text-muted)' }}>Branch</label>
            {branchOptions.length > 1 ? (
              <select
                className="emp-select"
                value={selectedBranch}
                onChange={(e) => setSelectedBranch(e.target.value)}
                style={{ fontSize: '0.8rem', padding: '6px 8px', width: '100%' }}
              >
                <option value="all">All branches</option>
                {branchOptions.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            ) : (
              <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--emp-primary)', padding: '6px 8px', background: 'var(--emp-card-bg)', borderRadius: 6, border: '1px solid var(--emp-border)' }}>
                {branchOptions[0]?.name || 'My Branch'}
              </div>
            )}
          </div>
          <div>
            <label style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--emp-text-muted)' }}>Center</label>
            <select
              className="emp-select"
              value={selectedCenter}
              onChange={(e) => setSelectedCenter(e.target.value)}
              style={{ fontSize: '0.8rem', padding: '6px 8px', width: '100%' }}
            >
              <option value="all">All Centers</option>
              {Array.from(centerMap.entries()).map(([val, label]) => (
                <option key={val} value={val}>{label}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--emp-text-muted)' }}>Staff</label>
            <select
              className="emp-select"
              value={selectedStaff}
              onChange={(e) => setSelectedStaff(e.target.value)}
              style={{ fontSize: '0.8rem', padding: '6px 8px', width: '100%' }}
            >
              <option value="all">All Staff</option>
              {Array.from(staffMap.entries()).map(([code, label]) => (
                <option key={code} value={code}>{label}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Point 15: Loan Kind Selector Tabs (Group / Personal / Business / MSME / Product) */}
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--emp-text-muted)', textTransform: 'uppercase', marginBottom: 6 }}>
            Select Category / Loan Kind (Point 15):
          </div>
          <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 4 }}>
            {[
              { id: 'all', label: 'All Dues' },
              { id: 'group', label: 'Group Loan' },
              { id: 'personal', label: 'Personal Loan' },
              { id: 'business', label: 'Business Loan' },
              { id: 'msme', label: 'MSME Loan' },
              { id: 'product', label: 'Product Loan' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={loanKindFilter === tab.id ? 'emp-btn-primary' : 'emp-btn-secondary'}
                style={{
                  padding: '6px 14px',
                  fontSize: '0.8rem',
                  borderRadius: 20,
                  whiteSpace: 'nowrap',
                  width: 'auto',
                }}
                onClick={() => {
                  setLoanKindFilter(tab.id);
                  if (tab.id !== 'group') setSelectedGroup('all');
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Point 15: Group selector when Group is selected */}
          {loanKindFilter === 'group' && (
            <div style={{ marginTop: 10, padding: '10px 12px', background: '#e0f2fe', borderRadius: 8, border: '1px solid #7dd3fc' }}>
              <label style={{ fontSize: '0.74rem', fontWeight: 700, color: '#0369a1', display: 'block', marginBottom: 4 }}>
                Select Group to view Group Members (Point 15):
              </label>
              <select
                className="emp-select"
                value={selectedGroup}
                onChange={(e) => setSelectedGroup(e.target.value)}
                style={{ fontSize: '0.82rem', padding: '6px 10px', width: '100%', background: '#fff' }}
              >
                <option value="all">All Groups in Branch</option>
                {Array.from(centerMap.entries()).map(([val, label]) => (
                  <option key={val} value={val}>{label}</option>
                ))}
              </select>
            </div>
          )}

          {loanKindFilter !== 'all' && loanKindFilter !== 'group' && (
            <div style={{ marginTop: 8, fontSize: '0.75rem', color: '#059669', background: '#ecfdf5', padding: '6px 12px', borderRadius: 6, fontWeight: 600 }}>
              Showing whole branch loans for {loanKindFilter.toUpperCase()} category
            </div>
          )}
        </div>

        {/* Search Option Bar */}
        <div style={{ marginTop: 12 }}>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <span style={{ position: 'absolute', left: 12, color: 'var(--emp-text-muted)' }}>
              <Icon name="search" size={16} />
            </span>
            <input
              type="text"
              className="emp-input"
              placeholder="Search by borrower name, code, loan A/c, or phone..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ paddingLeft: 38, width: '100%', fontSize: '0.88rem' }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                style={{
                  position: 'absolute',
                  right: 12,
                  background: 'none',
                  border: 'none',
                  color: 'var(--emp-text-muted)',
                  cursor: 'pointer',
                  fontWeight: 800,
                }}
              >
                ✕
              </button>
            )}
          </div>
        </div>

        {/* Category Filter Chips */}
        <div style={{ display: 'flex', gap: 6, marginTop: 10, overflowX: 'auto', paddingBottom: 2 }}>
          {[
            { id: 'all', label: `All (${scopedNpa.length})` },
            { id: 'sub-standard', label: `Sub-Standard (${scopedNpa.filter((x) => (x.npaCategory || '').toLowerCase() === 'sub-standard').length})` },
            { id: 'doubtful', label: `Doubtful (${scopedNpa.filter((x) => (x.npaCategory || '').toLowerCase() === 'doubtful').length})` },
            { id: 'loss', label: `Loss (${scopedNpa.filter((x) => (x.npaCategory || '').toLowerCase() === 'loss').length})` },
          ].map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setCategoryFilter(cat.id)}
              style={{
                padding: '4px 10px',
                borderRadius: 20,
                fontSize: '0.74rem',
                fontWeight: 700,
                border: categoryFilter === cat.id ? '2px solid #b91c1c' : '1px solid var(--emp-border)',
                background: categoryFilter === cat.id ? '#fee2e2' : 'var(--emp-card-bg)',
                color: categoryFilter === cat.id ? '#991b1b' : 'var(--emp-text)',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {cat.label}
            </button>
          ))}
        </div>
      </div>

      {message.text && (
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 8,
            fontSize: '0.85rem',
            marginBottom: 12,
            background: message.type === 'success' ? '#dcfce7' : '#fee2e2',
            color: message.type === 'success' ? '#166534' : '#991b1b',
            fontWeight: 700,
          }}
        >
          {message.text}
        </div>
      )}

      {/* NPA List */}
      {loading ? (
        <div style={{ textAlign: 'center', padding: '30px 0', color: 'var(--emp-text-muted)' }}>
          Loading NPA loans...
        </div>
      ) : error ? (
        <div style={{ background: '#fee2e2', color: '#991b1b', padding: '12px', borderRadius: 8, fontSize: '0.85rem' }}>
          {error}
        </div>
      ) : filteredNpa.length === 0 && settlementsInBranch.length === 0 ? (
        <div className="emp-card" style={{ textAlign: 'center', padding: '36px 16px', color: 'var(--emp-text-muted)' }}>
          <div style={{ color: 'var(--emp-success)', marginBottom: 8 }}><Icon name="shieldcheck" size={40} /></div>
          <div style={{ fontWeight: 700, fontSize: '1rem', color: '#059669' }}>
            {scopedNpa.length === 0 ? 'Zero NPA in your portfolio!' : 'No NPA loans match your search'}
          </div>
          <div style={{ fontSize: '0.8rem', marginTop: 4 }}>
            {searchQuery ? 'Try clearing the search query or category filter.' : 'All loan dues and repayments are currently on track.'}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {filteredNpa.map(renderNpaCard)}
          {settlementsInBranch.length > 0 && (
            <>
              <div style={{ fontWeight: 800, fontSize: '0.95rem', margin: '10px 0 2px' }}>Settlement loans ({settlementsInBranch.length})</div>
              {settlementsInBranch.map(renderNpaCard)}
            </>
          )}
        </div>
      )}
      {toolsLoan && (
        <NpaMemberToolsModal
          loan={toolsLoan}
          appMode="employee"
          onClose={() => setToolsLoan(null)}
        />
      )}
    </div>
  );
}
