import { useEffect, useState } from 'react';
import { api } from '../../../api/client.js';
import { useEmployeeApp } from '../EmployeeAppContext.jsx';
import Icon from '../../../components/Icon.jsx';
import OnlineEmiQrModal from '../components/OnlineEmiQrModal.jsx';

const LOAN_TYPES = [
  {
    id: 'group',
    label: 'Group Loan',
    icon: 'group',
    color: '#059669',
    gradient: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
    borderColor: '#059669',
    lightBg: '#ecfdf5',
  },
  {
    id: 'personal',
    label: 'Personal Loan',
    icon: 'customer',
    color: '#2563eb',
    gradient: 'linear-gradient(135deg, #1d4ed8 0%, #3b82f6 100%)',
    borderColor: '#2563eb',
    lightBg: '#eff6ff',
  },
  {
    id: 'business_msme',
    label: 'Business / MSME',
    icon: 'building',
    color: '#7c3aed',
    gradient: 'linear-gradient(135deg, #6d28d9 0%, #8b5cf6 100%)',
    borderColor: '#7c3aed',
    lightBg: '#f5f3ff',
  },
  {
    id: 'product',
    label: 'Product Loan',
    icon: 'product',
    color: '#d97706',
    gradient: 'linear-gradient(135deg, #d97706 0%, #f59e0b 100%)',
    borderColor: '#d97706',
    lightBg: '#fffbeb',
  },
];

const MODES = [
  { id: 'all', label: 'All Modes' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'daily', label: 'Daily' },
];

const PAY_MODE_LABEL = { cash: 'Cash', upi: 'Online', bank: 'Bank', cheque: 'Cheque', mixed: 'Cash + Online' };

export default function EmployeeEmiPayment() {
  const { t } = useEmployeeApp();
  const [loanType, setLoanType] = useState('group');
  const [mode, setMode] = useState('all');
  const today = new Date().toISOString().split('T')[0];
  const [date, setDate] = useState(today);
  const [searchQuery, setSearchQuery] = useState('');

  // Group loan state
  const [groups, setGroups] = useState([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [activeGroup, setActiveGroup] = useState(null); // when a group is clicked
  const [groupMembers, setGroupMembers] = useState([]);
  const [loadingMembers, setLoadingMembers] = useState(false);

  // Individual loans state
  const [individualLoans, setIndividualLoans] = useState([]);
  const [loadingIndividual, setLoadingIndividual] = useState(false);

  // Selection & editable amounts
  // memberCode -> { selected: boolean, amount: number, loanPaymentId, memberId }
  const [collectionMap, setCollectionMap] = useState({});
  const [payMode, setPayMode] = useState('cash');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState({ text: '', type: '' });

  // Dynamic QR Code Modal
  const [onlineQr, setOnlineQr] = useState(null);
  const [qrLoading, setQrLoading] = useState(false);

  const getLoanKey = (m) => `${m.loanPaymentId || ''}_${m.memberCode || ''}`;

  // 1. Fetch Groups when loanType === 'group' or mode/date changes
  const fetchGroups = async (keepActive = false) => {
    setLoadingGroups(true);
    if (!keepActive) {
      setActiveGroup(null);
    }
    try {
      const res = await api.employeeApp.emiGroups({ mode, date });
      setGroups(res.groups || []);
    } catch (err) {
      console.error(err);
      setGroups([]);
    } finally {
      setLoadingGroups(false);
    }
  };

  // 2. Fetch Group Members when a group is selected
  const openGroup = async (group) => {
    setActiveGroup(group);
    setLoadingMembers(true);
    setMessage({ text: '', type: '' });
    setSearchQuery('');
    try {
      const res = await api.employeeApp.groupEmiMembers(group.groupCode, { date });
      const rawMembers = res.members || [];
      // Item 10 Fix: Deduplicate by memberCode so duplicate loans never show members twice in group EMI payment
      const memberMap = new Map();
      rawMembers.forEach((m) => {
        const code = (m.memberCode || '').toUpperCase();
        if (code && !memberMap.has(code)) {
          memberMap.set(code, m);
        } else if (!code) {
          memberMap.set(m.loanPaymentId || Math.random(), m);
        }
      });
      const members = Array.from(memberMap.values());
      setGroupMembers(members);

      // Whole group collection summary: strictly compute from deduplicated members list so totals ALWAYS match!
      const live = members.filter((m) => !m.isNpa);
      const actualCol = live.reduce((s, m) => s + (m.emiAmount || 0), 0);
      const colToday = members.reduce((s, m) => s + (m.todayPaidAmount || 0), 0);
      const totalDue = live.reduce((s, m) => s + (m.totalDue || m.emiAmount || 0), 0);
      const pendingDue = live.reduce((s, m) => s + (m.dueAmount || 0), 0);
      const overDue = live.reduce((s, m) => s + (m.oldDue || 0), 0); // the dues of the earlier installments, up to today
      setActiveGroup((prev) => ({
        ...prev,
        ...group,
        actualCollection: actualCol,
        totalDueAmount: totalDue,
        totalCollectedToday: colToday,
        pendingDue: pendingDue,
        oldDue: overDue,
      }));

      // Pre-fill collection map: Only select UNPAID and NOT PENDING members!
      const initialMap = {};
      members.forEach((m) => {
        const k = getLoanKey(m);
        const isPaidToday = Boolean(m.isAdvancePaid || m.alreadyPaidToday || ((m.todayPaidAmount || 0) >= (m.emiAmount || 0)));
        const isPending = Boolean(m.isPendingApproval);
        const isNotDueYet = Boolean(m.isNotDueYet);
        const canCollect = !isPaidToday && !isPending && !m.isAdvancePaid && !isNotDueYet;
        const defaultEmi = m.emiAmount || m.suggestedAmount || 0;
        initialMap[k] = {
          selected: canCollect && !m.isNpa,
          amount: canCollect && !m.isNpa ? defaultEmi : 0,
          defaultAmount: defaultEmi,
          loanPaymentId: m.loanPaymentId,
          memberId: m.memberId,
          memberCode: m.memberCode,
          isAdvancePaid: Boolean(m.isAdvancePaid),
          alreadyPaidToday: Boolean(m.alreadyPaidToday),
          isPendingApproval: isPending,
          isNotDueYet,
          isNpa: Boolean(m.isNpa),
        };
      });
      setCollectionMap(initialMap);
    } catch (err) {
      setMessage({ text: err.message || 'Failed to load group members', type: 'error' });
    } finally {
      setLoadingMembers(false);
    }
  };

  // 3. Fetch Individual Loans when loanType !== 'group'
  const fetchIndividualLoans = async () => {
    setLoadingIndividual(true);
    setMessage({ text: '', type: '' });
    try {
      const res = await api.employeeApp.individualLoans({ loanType, mode, date });
      const items = res.items || [];
      setIndividualLoans(items);

      const initialMap = {};
      items.forEach((item) => {
        const k = getLoanKey(item);
        const isPaidToday = Boolean(item.isAdvancePaid || item.alreadyPaidToday || ((item.todayPaidAmount || 0) >= (item.emiAmount || 0)));
        const isPending = Boolean(item.isPendingApproval);
        const isNotDueYet = Boolean(item.isNotDueYet);
        const canCollect = !isPaidToday && !isPending && !item.isAdvancePaid && !isNotDueYet && (item.dueAmount > 0 || !item.alreadyPaidToday);
        const defaultEmi = item.emiAmount || item.suggestedAmount || 0;
        initialMap[k] = {
          selected: canCollect,
          amount: canCollect ? defaultEmi : 0,
          defaultAmount: defaultEmi,
          loanPaymentId: item.loanPaymentId,
          memberId: item.memberId,
          memberCode: item.memberCode,
          isAdvancePaid: Boolean(item.isAdvancePaid),
          alreadyPaidToday: Boolean(item.alreadyPaidToday),
          isPendingApproval: isPending,
          isNotDueYet,
        };
      });
      setCollectionMap(initialMap);
    } catch (err) {
      console.error(err);
      setIndividualLoans([]);
    } finally {
      setLoadingIndividual(false);
    }
  };

  useEffect(() => {
    if (loanType === 'group') {
      fetchGroups();
    } else {
      fetchIndividualLoans();
    }
  }, [loanType, mode, date]);

  // Handle single tick checkbox toggle
  const toggleSelect = (key) => {
    setCollectionMap((prev) => {
      const current = prev[key] || {};
      if (current.isAdvancePaid || current.isPendingApproval || current.isNotDueYet) return prev;
      const nextSelected = !current.selected;
      return {
        ...prev,
        [key]: {
          ...current,
          selected: nextSelected,
          amount: nextSelected
            ? (Number(current.amount) > 0 ? current.amount : (current.defaultAmount || 0))
            : 0,
        },
      };
    });
  };

  // Handle editable amount change
  const handleAmountChange = (key, val) => {
    setCollectionMap((prev) => ({
      ...prev,
      [key]: {
        ...prev[key],
        amount: val,
      },
    }));
  };

  // Toggle Select All (only selects/deselects unpaid and non-pending members!)
  const handleSelectAll = (checked, list) => {
    setCollectionMap((prev) => {
      const next = { ...prev };
      list.forEach((m) => {
        const k = getLoanKey(m);
        const isPaidToday = Boolean(m.isAdvancePaid || m.alreadyPaidToday || ((m.todayPaidAmount || 0) >= (m.emiAmount || 0)));
        const isPending = Boolean(m.isPendingApproval);
        if (!isPaidToday && !isPending && !m.isAdvancePaid && !m.isNotDueYet && !m.isNpa) {
          const current = next[k] || {};
          next[k] = {
            ...current,
            selected: checked,
            amount: checked
              ? (Number(current.amount) > 0 ? current.amount : (current.defaultAmount || m.emiAmount || 0))
              : 0,
          };
        }
      });
      return next;
    });
  };

  // Calculate live total collection (strictly for selected UNPAID & NON-PENDING members)
  const totalSelectedCollection = Object.entries(collectionMap)
    .filter(([k, v]) => {
      if (!v?.selected) return false;
      const m = groupMembers.find((gm) => getLoanKey(gm) === k) || individualLoans.find((il) => getLoanKey(il) === k);
      const isPaidToday = m ? Boolean(m.isAdvancePaid || m.alreadyPaidToday || ((m.todayPaidAmount || 0) >= (m.emiAmount || 0))) : false;
      const isPending = m ? Boolean(m.isPendingApproval) : false;
      return !isPaidToday && !isPending && !m?.isAdvancePaid && !m?.isNotDueYet;
    })
    .reduce((sum, [, v]) => sum + (Number(v.amount) || 0), 0);

  // The members that are ticked and can be collected: what is saved (cash) or paid by the QR (online)
  const selectedItems = () => Object.entries(collectionMap)
    .filter(([k, v]) => {
      if (!v?.selected || !(Number(v.amount) > 0)) return false;
      const m = groupMembers.find((gm) => getLoanKey(gm) === k) || individualLoans.find((il) => getLoanKey(il) === k);
      const isPaidToday = m ? Boolean(m.isAdvancePaid || m.alreadyPaidToday || ((m.todayPaidAmount || 0) >= (m.emiAmount || 0))) : false;
      const isPending = m ? Boolean(m.isPendingApproval) : false;
      return !isPaidToday && !isPending && !(m?.isAdvancePaid) && !(m?.isNotDueYet);
    })
    .map(([, v]) => ({ loanPaymentId: v.loanPaymentId, memberCode: v.memberCode, memberId: v.memberId, amount: Number(v.amount), payMode }));

  // One QR for the total of the ticked members: when it is paid the EMIs are saved as online payments, by themselves
  const handleOpenQr = async () => {
    const items = selectedItems();
    if (!items.length) {
      setMessage({ text: 'Tick the members who pay online first (already paid or approval pending members cannot be selected)', type: 'error' });
      return;
    }
    setQrLoading(true);
    setMessage({ text: '', type: '' });
    try {
      const res = await api.employeeApp.onlineEmiQr({ items: items.map(({ loanPaymentId, memberCode, memberId, amount }) => ({ loanPaymentId, memberCode, memberId, amount })), date });
      setOnlineQr(res);
    } catch (err) {
      setMessage({ text: err.message || 'Unable to make the QR code', type: 'error' });
    } finally {
      setQrLoading(false);
    }
  };

  // The online payment is done: the list shows the members as paid
  const refreshAfterOnline = () => {
    if (loanType === 'group') {
      fetchGroups(true);
      if (activeGroup) openGroup(activeGroup);
    } else {
      fetchIndividualLoans();
    }
  };

  const isSunday = new Date().getDay() === 0;

  // Submit Bulk EMI Collection (Save / Done)
  const handleSaveCollection = async () => {
    if (submitting) return;
    if (isSunday) {
      setMessage({ text: 'EMI collections and Loan Requisitions are blocked on Sundays (Weekly Off).', type: 'error' });
      return;
    }
    const itemsToPay = selectedItems();

    if (!itemsToPay.length) {
      setMessage({ text: 'Please select at least one member with amount to collect (already paid or approval pending members cannot be selected)', type: 'error' });
      return;
    }

    // online: the QR is made for these members, the EMIs are saved when it is paid (nothing is saved as paid before)
    if (payMode === 'upi') { await handleOpenQr(); return; }

    setSubmitting(true);
    setMessage({ text: '', type: '' });
    try {
      const res = await api.employeeApp.collectBulkEmi({
        items: itemsToPay,
        date,
        payMode,
      });

      // Point 2 Fix: Immediately clear collectionMap so double submissions cannot occur
      setCollectionMap({});

      const failMsg = res.failedCount > 0 ? ` (${res.failedCount} skipped/failed)` : '';
      setMessage({
        text: `✓ Successfully saved EMI collection for ${res.collectedCount} member(s) (₹${(res.totalCollected || 0).toLocaleString('en-IN')})!${failMsg}`,
        type: res.collectedCount > 0 ? 'success' : 'error',
      });

      // Refresh list to update status without resetting active group
      if (loanType === 'group') {
        setTimeout(() => {
          fetchGroups(true);
          if (activeGroup) openGroup(activeGroup);
        }, 1200);
      } else {
        setTimeout(() => {
          fetchIndividualLoans();
        }, 1200);
      }
    } catch (err) {
      setMessage({ text: err.message || 'Collection submission failed', type: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  // Filter groups by search query
  const filteredGroups = groups.filter((g) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (g.groupName || '').toLowerCase().includes(q) || (g.groupCode || '').toLowerCase().includes(q);
  });

  // Filter group members by search query
  const filteredGroupMembers = groupMembers.filter((m) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (m.memberName || '').toLowerCase().includes(q) || (m.memberCode || '').toLowerCase().includes(q) || (m.loanId || '').toLowerCase().includes(q);
  });

  // Filter individual loans by search query
  const filteredIndividualLoans = individualLoans.filter((item) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (item.memberName || '').toLowerCase().includes(q) || (item.memberCode || '').toLowerCase().includes(q) || (item.loanId || '').toLowerCase().includes(q);
  });

  return (
    <div className="emp-page-container">
      {/* Sunday Block Banner (Point 23) */}
      {isSunday && (
        <div style={{ background: '#fee2e2', border: '1.5px solid #ef4444', color: '#991b1b', padding: '12px 14px', borderRadius: 8, fontSize: '0.85rem', marginBottom: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="alert" size={18} />
          <div>
            <div>Sunday Weekly Off — Collections Blocked</div>
            <div style={{ fontSize: '0.74rem', fontWeight: 500, marginTop: 2 }}>Posting EMI collections and Loan Requisitions is strictly blocked on Sundays & Company Holidays.</div>
          </div>
        </div>
      )}

      {/* 1. Loan Category Tabs - Vibrant and Colorful */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8, marginBottom: 12 }}>
        {LOAN_TYPES.map((lt) => {
          const isActive = loanType === lt.id;
          return (
            <button
              key={lt.id}
              type="button"
              onClick={() => {
                setLoanType(lt.id);
                setActiveGroup(null);
                setCollectionMap({});
                setMessage({ text: '', type: '' });
                setSearchQuery('');
              }}
              style={{
                padding: '12px 10px',
                borderRadius: 10,
                border: isActive ? `2px solid ${lt.borderColor}` : '1px solid var(--emp-border)',
                background: isActive ? lt.gradient : 'var(--emp-card-bg)',
                color: isActive ? '#ffffff' : 'var(--emp-text)',
                boxShadow: isActive ? `0 4px 14px ${lt.color}40` : '0 1px 3px rgba(0,0,0,0.05)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                fontWeight: 800,
                fontSize: '0.88rem',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
              }}
            >
              <Icon name={lt.icon} size={18} style={{ color: isActive ? '#ffffff' : lt.color }} />
              <span>{lt.label}</span>
            </button>
          );
        })}
      </div>

      {/* 2. Frequency Filter Tabs (Daily, Weekly, Monthly) */}
      <div className="emp-card" style={{ padding: '12px 14px', marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <label style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--emp-text)', whiteSpace: 'nowrap' }}>Collection Frequency</label>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="emp-input"
            style={{ width: 'auto', fontSize: '0.8rem', padding: '5px 10px', borderRadius: 8 }}
          />
        </div>
        <div className="emp-pill-tabs" style={{ marginBottom: 0 }}>
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`emp-pill-tab${mode === m.id ? ' active' : ''}`}
              onClick={() => {
                setMode(m.id);
                setActiveGroup(null);
              }}
              style={{ padding: '7px 6px', fontSize: '0.8rem' }}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* 3. Search Option Bar */}
      <div style={{ marginBottom: 12 }}>
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <span style={{ position: 'absolute', left: 12, color: 'var(--emp-text-muted)' }}>
            <Icon name="search" size={16} />
          </span>
          <input
            type="text"
            className="emp-input"
            placeholder={
              loanType === 'group' && !activeGroup
                ? 'Search group name or group code...'
                : 'Search borrower name, code, or loan ID...'
            }
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ paddingLeft: 38, width: '100%', fontSize: '0.85rem' }}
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

      {message.text && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 8,
            fontSize: '0.85rem',
            marginBottom: 12,
            background: message.type === 'success' ? '#dcfce7' : '#fee2e2',
            color: message.type === 'success' ? '#166534' : '#991b1b',
            fontWeight: 600,
          }}
        >
          {message.text}
        </div>
      )}

      {/* ========================================================= */}
      {/* CASE A: GROUP LOAN VIEW */}
      {/* ========================================================= */}
      {loanType === 'group' && !activeGroup && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <h3 style={{ fontSize: '1rem', fontWeight: 800, margin: 0, color: 'var(--emp-text)' }}>
              {mode.toUpperCase()} Groups ({filteredGroups.length})
            </h3>
            <span style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)' }}>Tap group card to collect</span>
          </div>

          {loadingGroups ? (
            <div style={{ textAlign: 'center', padding: '30px 0', color: 'var(--emp-text-muted)' }}>Loading groups...</div>
          ) : filteredGroups.length === 0 ? (
            <div className="emp-card" style={{ textAlign: 'center', padding: '30px 16px', color: 'var(--emp-text-muted)' }}>
              <div style={{ color: 'var(--emp-text-muted)', marginBottom: 8 }}><Icon name="group" size={40} /></div>
              <div style={{ fontWeight: 600 }}>No {mode} groups scheduled for this date</div>
              {searchQuery && <div style={{ fontSize: '0.8rem', marginTop: 4 }}>Try clearing the search query</div>}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {filteredGroups.map((g) => {
                const is100Percent = Boolean(g.isScheduled && (g.isCompleted || g.collectionProgressPercent >= 100) && (g.totalCollectedToday > 0));

                return (
                  <div
                    key={g.groupCode}
                    onClick={() => openGroup(g)}
                    className="emp-card"
                    style={{
                      margin: 0,
                      cursor: 'pointer',
                      border: is100Percent ? '2px solid #16a34a' : '1px solid var(--emp-border)',
                      background: is100Percent ? '#dcfce7' : 'var(--emp-card-bg)',
                      boxShadow: is100Percent ? '0 4px 14px rgba(22, 163, 74, 0.15)' : 'none',
                      borderRadius: 12,
                      padding: 14,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 800, fontSize: '1.05rem', color: is100Percent ? '#15803d' : 'var(--emp-text)' }}>
                            {g.groupName}
                          </span>
                          <span
                            style={{
                              background: is100Percent ? '#dcfce7' : '#e0e7ff',
                              color: is100Percent ? '#166534' : '#3730a3',
                              padding: '2px 8px',
                              borderRadius: 6,
                              fontSize: '0.72rem',
                              fontWeight: 800,
                            }}
                          >
                            Actual: ₹{Number(g.actualCollection || g.totalDueAmount || 0).toLocaleString('en-IN')}
                          </span>
                          {is100Percent && (
                            <span style={{ background: '#16a34a', color: '#fff', padding: '2px 8px', borderRadius: 6, fontSize: '0.72rem', fontWeight: 800 }}>
                              ✓ 100% Collection Complete
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.78rem', color: is100Percent ? '#166534' : 'var(--emp-text-muted)', marginTop: 2 }}>
                          Code: <strong>{g.groupCode}</strong> • {g.membersCount} Members • {g.scheduledDay || 'Weekly'}
                        </div>
                      </div>

                      {/* Dues in RED */}
                      <div style={{ textAlign: 'right' }}>
                        <span style={{
                          display: 'inline-block',
                          fontSize: '0.82rem',
                          fontWeight: 800,
                          color: '#dc2626',
                          background: '#fee2e2',
                          border: '1px solid #fecaca',
                          padding: '2px 8px',
                          borderRadius: 6,
                        }}>
                          Dues: {g.dueCount !== undefined ? g.dueCount : 0}
                        </span>
                      </div>
                    </div>

                    {/* Actual Group Collection vs Target vs Pending Due (Point 2) */}
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr 1fr',
                      gap: 8,
                      marginTop: 10,
                      padding: '10px 12px',
                      background: is100Percent ? '#bbf7d0' : 'var(--emp-surface-subtle)',
                      border: '1px solid var(--emp-border)',
                      borderRadius: 10,
                      alignItems: 'stretch',
                    }}>
                      <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 3 }}>
                        <div style={{ fontSize: '0.68rem', color: is100Percent ? '#166534' : 'var(--emp-text-muted)', fontWeight: 600 }}>
                          Actual (Group)
                        </div>
                        <div style={{ fontSize: '0.98rem', fontWeight: 800, color: 'var(--emp-primary)' }}>
                          ₹{Number(g.actualCollection || g.totalDueAmount || 0).toLocaleString('en-IN')}
                        </div>
                      </div>
                      <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 3 }}>
                        <div style={{ fontSize: '0.68rem', color: is100Percent ? '#166534' : 'var(--emp-text-muted)', fontWeight: 600 }}>
                          Collected
                        </div>
                        <div style={{ fontSize: '0.98rem', fontWeight: 800, color: '#15803d' }}>
                          ₹{Number(g.totalCollectedToday || 0).toLocaleString('en-IN')}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 3 }}>
                        <div style={{ fontSize: '0.68rem', color: is100Percent ? '#166534' : '#b91c1c', fontWeight: 600 }}>
                          Overdue
                        </div>
                        <div style={{ fontSize: '0.98rem', fontWeight: 800, color: '#dc2626' }}>
                          ₹{Number(g.oldDue || 0).toLocaleString('en-IN')}
                        </div>
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div style={{ marginTop: 10 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: is100Percent ? '#166534' : 'var(--emp-text-muted)', marginBottom: 3 }}>
                        <span>Progress</span>
                        <strong>{g.collectionProgressPercent}%</strong>
                      </div>
                      <div style={{ height: 6, borderRadius: 3, background: is100Percent ? '#86efac' : 'var(--emp-border)', overflow: 'hidden' }}>
                        <div
                          style={{
                            height: '100%',
                            width: `${g.collectionProgressPercent}%`,
                            background: is100Percent ? '#16a34a' : 'var(--emp-primary)',
                            transition: 'width 0.3s ease',
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================= */}
      {/* CASE B: ACTIVE GROUP EMI COLLECTION VIEW (TABLE / DESIGN) */}
      {/* ========================================================= */}
      {loanType === 'group' && activeGroup && (
        <div>
          {/* Back button & Group Header */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <button
              type="button"
              className="emp-btn-secondary"
              style={{ padding: '6px 12px', fontSize: '0.8rem' }}
              onClick={() => setActiveGroup(null)}
            >
              ← Back to Groups
            </button>
            <div style={{ flex: 1, textAlign: 'right' }}>
              <span className="emp-badge emp-badge-info" style={{ textTransform: 'capitalize' }}>
                {mode} Collection
              </span>
            </div>
          </div>

          {/* Group Details Header Card */}
          <div
            className="emp-card"
            style={{
              background: (activeGroup.isScheduled && activeGroup.isCompleted && (activeGroup.totalCollectedToday > 0)) ? '#f0fdf4' : 'var(--emp-card-bg)',
              border: (activeGroup.isScheduled && activeGroup.isCompleted && (activeGroup.totalCollectedToday > 0)) ? '2px solid #16a34a' : '1px solid var(--emp-border)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: '1.1rem', fontWeight: 800, margin: 0, color: 'var(--emp-text)' }}>
                  {activeGroup.groupName}
                </h3>
                <div style={{ fontSize: '0.8rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                  Group Code: <strong>{activeGroup.groupCode}</strong>
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)' }}>Selected Collection</div>
                <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#059669' }}>
                  ₹{Number(totalSelectedCollection).toLocaleString('en-IN')}
                </div>
              </div>
            </div>

            {/* Whole Group Collection Breakdown Bar */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr 1fr',
                gap: 8,
                marginTop: 12,
                padding: '8px 12px',
                background: 'var(--emp-bg-subtle, #f8fafc)',
                borderRadius: 8,
                border: '1px solid var(--emp-border)',
              }}
            >
              <div>
                <div style={{ fontSize: '0.7rem', color: 'var(--emp-text-muted)', fontWeight: 600 }}>Actual Collection (Whole Group):</div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--emp-primary)' }}>
                  ₹{Number(activeGroup.actualCollection || activeGroup.totalDueAmount || 0).toLocaleString('en-IN')}
                </div>
              </div>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '0.7rem', color: 'var(--emp-text-muted)', fontWeight: 600 }}>Collected:</div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#15803d' }}>
                  ₹{Number(activeGroup.totalCollectedToday || 0).toLocaleString('en-IN')}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '0.7rem', color: '#b91c1c', fontWeight: 600 }}>Overdue (till today):</div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#dc2626' }}>
                  ₹{Number(activeGroup.oldDue || 0).toLocaleString('en-IN')}
                </div>
              </div>
            </div>
          </div>

          {/* Members Collection List / Table */}
          {loadingMembers ? (
            <div style={{ textAlign: 'center', padding: '30px 0', color: 'var(--emp-text-muted)' }}>Loading group members...</div>
          ) : filteredGroupMembers.length === 0 ? (
            <div className="emp-card" style={{ textAlign: 'center', padding: '30px 16px', color: 'var(--emp-text-muted)' }}>
              <Icon name="group" size={36} style={{ opacity: 0.4, marginBottom: 8 }} />
              <div style={{ fontWeight: 700 }}>No active members found in this group</div>
              <div style={{ fontSize: '0.8rem', marginTop: 4 }}>All members might be settled or have no pending schedule.</div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 4px' }}>
                {(() => {
                  const unpaidMembers = filteredGroupMembers.filter(
                    (m) => !m.isAdvancePaid && !m.alreadyPaidToday && !m.isNotDueYet && !m.isNpa && ((m.todayPaidAmount || 0) < (m.emiAmount || 0))
                  );
                  const isAllUnpaidChecked = unpaidMembers.length > 0 && unpaidMembers.every((m) => collectionMap[getLoanKey(m)]?.selected);
                  return (
                    <label style={{ fontSize: '0.8rem', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 7, cursor: unpaidMembers.length > 0 ? 'pointer' : 'default', whiteSpace: 'nowrap' }}>
                      <input
                        type="checkbox"
                        checked={isAllUnpaidChecked}
                        disabled={unpaidMembers.length === 0}
                        onChange={(e) => handleSelectAll(e.target.checked, filteredGroupMembers)}
                        style={{ width: 16, height: 16, accentColor: 'var(--emp-primary)', flexShrink: 0 }}
                      />
                      <span>Select All ({unpaidMembers.length < filteredGroupMembers.length ? `${unpaidMembers.length} Unpaid` : `${filteredGroupMembers.length}`})</span>
                    </label>
                  );
                })()}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="emp-btn-secondary"
                    style={{ fontSize: '0.72rem', padding: '4px 9px', whiteSpace: 'nowrap' }}
                    onClick={() => {
                      const reset = {};
                      groupMembers.forEach((m) => {
                        const k = getLoanKey(m);
                        const isPaidToday = Boolean(m.isAdvancePaid || m.alreadyPaidToday || ((m.todayPaidAmount || 0) >= (m.emiAmount || 0)));
                        const isNotDueYet = Boolean(m.isNotDueYet);
                        const defaultEmi = m.emiAmount || m.suggestedAmount || 0;
                        reset[k] = {
                          selected: !isPaidToday && !isNotDueYet && !m.isNpa,
                          amount: isPaidToday || isNotDueYet || m.isNpa ? 0 : defaultEmi,
                          isNpa: Boolean(m.isNpa),
                          isNotDueYet,
                          defaultAmount: defaultEmi,
                          loanPaymentId: m.loanPaymentId,
                          memberId: m.memberId,
                          memberCode: m.memberCode,
                          isAdvancePaid: Boolean(m.isAdvancePaid),
                          alreadyPaidToday: Boolean(m.alreadyPaidToday),
                        };
                      });
                      setCollectionMap(reset);
                    }}
                  >
                    Reset to Group EMI
                  </button>
                  <span style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)' }}>{filteredGroupMembers.length} Members</span>
                </div>
              </div>

              {filteredGroupMembers.map((m) => {
                const k = getLoanKey(m);
                const itemState = collectionMap[k] || { selected: false, amount: m.emiAmount };
                const isAdvance = m.isAdvancePaid;
                const isNotDueYet = Boolean(m.isNotDueYet);
                const isPending = Boolean(m.isPendingApproval);
                const isCollectedToday = Boolean(m.todayPaidAmount > 0 || (m.alreadyPaidToday && m.todayPaidAmount > 0));
                const isPaidToday = isAdvance || isCollectedToday || isPending || isNotDueYet;

                return (
                  <div
                    key={k}
                    className="emp-card"
                    style={{
                      margin: 0,
                      padding: 12,
                      opacity: isAdvance || isPaidToday || isPending ? 0.85 : 1,
                      background: isAdvance ? '#fefce8' : isPending ? '#fff7ed' : isCollectedToday ? '#f0fdf4' : itemState.selected ? 'rgba(37, 99, 235, 0.04)' : 'var(--emp-card-bg)',
                      border: isAdvance ? '1px dashed #ca8a04' : isPending ? '1px solid #ea580c' : isCollectedToday ? '1px solid #86efac' : itemState.selected ? '1px solid var(--emp-primary)' : '1px solid var(--emp-border)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(itemState.selected && !isPaidToday && !isPending && !isAdvance)}
                        disabled={isAdvance || isPaidToday || isPending}
                        onChange={() => toggleSelect(k)}
                        style={{ marginTop: 4, width: 18, height: 18, cursor: (isAdvance || isPaidToday || isPending) ? 'not-allowed' : 'pointer' }}
                      />

                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 700, fontSize: '0.92rem', color: isPending ? '#c2410c' : isCollectedToday ? '#15803d' : 'var(--emp-text)' }}>
                              {m.memberName}
                              {m.isNpa && <span style={{ marginLeft: 6, fontSize: '0.66rem', padding: '1px 6px', background: '#fee2e2', color: '#991b1b', borderRadius: 4, fontWeight: 700 }}>NPA — tick him yourself</span>}
                            </div>
                            <div style={{ fontSize: '0.74rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                              Code: <strong>{m.memberCode}</strong> • Loan A/c: <strong>{m.loanId}</strong>
                            </div>
                            {/* EMI Amount directly under member name */}
                            <div style={{ fontSize: '0.78rem', color: '#059669', fontWeight: 700, marginTop: 4, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span>EMI: ₹{Number(m.emiAmount || m.suggestedAmount || 0).toLocaleString('en-IN')}</span>
                              {m.oldDue > 0 && (
                                <span style={{ color: '#dc2626', fontWeight: 700, fontSize: '0.72rem', background: '#fee2e2', padding: '1px 6px', borderRadius: 4 }}>
                                  Overdue: ₹{Number(m.oldDue).toLocaleString('en-IN')}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.73rem', color: 'var(--emp-text-muted)', marginTop: 3 }}>
                              <span>Total Due: <strong>₹{Number(m.totalDue || m.emiAmount).toLocaleString('en-IN')}</strong></span>
                              {m.todayPaidAmount > 0 && (
                                <span style={{ color: '#16a34a', fontWeight: 700 }}> • Collected: ₹{Number(m.todayPaidAmount).toLocaleString('en-IN')}</span>
                              )}
                              {m.dueAmount > 0 && m.dueAmount !== (m.totalDue || m.emiAmount) && (
                                <span style={{ color: '#dc2626', fontWeight: 700 }}> • Remaining: ₹{Number(m.dueAmount).toLocaleString('en-IN')}</span>
                              )}
                            </div>
                          </div>

                          <div style={{ flexShrink: 0, textAlign: 'right' }}>
                            {isAdvance ? (
                              <span className="emp-badge emp-badge-warning" style={{ fontSize: '0.7rem', whiteSpace: 'nowrap' }}>
                                Advance ₹{m.advanceAmount}
                              </span>
                            ) : isPending ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.7rem', fontWeight: 800, color: '#c2410c', background: '#ffedd5', padding: '3px 8px', borderRadius: 6, whiteSpace: 'nowrap' }}>
                                <Icon name="check" size={12} />
                                <span>{PAY_MODE_LABEL[m.pendingPayMode] ? `${PAY_MODE_LABEL[m.pendingPayMode]} ` : ''}Paid ₹{m.pendingApprovalAmount || m.emiAmount} · pending</span>
                              </span>
                            ) : isCollectedToday ? (
                              <span className="emp-badge emp-badge-success" style={{ fontSize: '0.7rem', display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
                                <Icon name="check" size={12} />
                                <span>{PAY_MODE_LABEL[m.todayPayMode] ? `${PAY_MODE_LABEL[m.todayPayMode]} ` : ''}Paid</span>
                              </span>
                            ) : isNotDueYet ? (
                              <span className="emp-badge emp-badge-secondary" style={{ fontSize: '0.7rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                <Icon name="clock" size={12} />
                                <span>1st EMI: {m.firstDueDate || 'Upcoming'}</span>
                              </span>
                            ) : m.dueAmount <= 0 ? (
                              <span className="emp-badge emp-badge-secondary" style={{ fontSize: '0.7rem', whiteSpace: 'nowrap' }}>
                                Up to date
                              </span>
                            ) : m.oldDue > 0 ? (
                              <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#dc2626', background: '#fee2e2', padding: '3px 8px', borderRadius: 6, lineHeight: 1.3 }}>
                                <div>Due ₹{Number(m.dueAmount).toLocaleString('en-IN')}</div>
                                <div style={{ fontSize: '0.65rem', opacity: 0.9 }}>Overdue ₹{Number(m.oldDue).toLocaleString('en-IN')}</div>
                              </div>
                            ) : (
                              <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#059669', background: '#ecfdf5', padding: '3px 8px', borderRadius: 6, whiteSpace: 'nowrap' }}>
                                Due ₹{Number(m.dueAmount).toLocaleString('en-IN')}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Editable EMI Amount */}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
                          <span style={{ fontSize: '0.78rem', color: 'var(--emp-text-muted)' }}>EMI Amount:</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <span style={{ fontSize: '0.85rem', fontWeight: 700 }}>₹</span>
                            <input
                              type="number"
                              className="emp-input"
                              disabled={isAdvance || isPaidToday || isPending || !itemState.selected}
                              value={itemState.amount}
                              onChange={(e) => handleAmountChange(k, e.target.value)}
                              style={{
                                width: 90,
                                padding: '4px 8px',
                                fontSize: '0.85rem',
                                fontWeight: 700,
                                textAlign: 'right',
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Bottom Sticky Action Bar */}
              <div
                className="emp-card"
                style={{
                  position: 'sticky',
                  bottom: 66,
                  boxShadow: 'var(--emp-shadow-lg)',
                  borderTop: '2.5px solid var(--emp-primary)',
                  zIndex: 20,
                  marginTop: 10,
                  padding: '12px 14px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                  <div>
                    <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--emp-text-muted)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Payment Mode</div>
                    <div style={{ display: 'inline-flex', gap: 4, padding: 3, borderRadius: 10, background: 'var(--emp-surface-subtle)', border: '1px solid var(--emp-border)' }}>
                      <button
                        type="button"
                        onClick={() => setPayMode('cash')}
                        style={{
                          border: 'none',
                          borderRadius: 7,
                          padding: '5px 10px',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          background: payMode === 'cash' ? 'var(--emp-primary)' : 'transparent',
                          color: payMode === 'cash' ? '#fff' : 'var(--emp-text-muted)',
                        }}
                      >
                        <Icon name="cash" size={13} />
                        <span>Cash</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPayMode('upi');
                          handleOpenQr();
                        }}
                        style={{
                          border: 'none',
                          borderRadius: 7,
                          padding: '5px 10px',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          background: payMode === 'upi' ? 'var(--emp-primary)' : 'transparent',
                          color: payMode === 'upi' ? '#fff' : 'var(--emp-text-muted)',
                        }}
                      >
                        <Icon name="qrcode" size={13} />
                        <span>Online QR</span>
                      </button>
                    </div>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--emp-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Total to Save</div>
                    <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--emp-success)', lineHeight: 1.2 }}>
                      ₹{Number(totalSelectedCollection).toLocaleString('en-IN')}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  className="emp-btn-primary"
                  style={{ width: '100%', padding: '12px', fontSize: '0.95rem', fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                  onClick={handleSaveCollection}
                  disabled={submitting || totalSelectedCollection <= 0}
                >
                  {!submitting && <Icon name={payMode === 'upi' ? 'qrcode' : 'checkcircle'} size={17} />}
                  <span>{submitting ? 'Saving Collections...' : payMode === 'upi' ? 'Make QR for the ticked members' : 'Done / Save Group EMI'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================================= */}
      {/* CASE C: PERSONAL / BUSINESS / PRODUCT LOANS VIEW */}
      {/* ========================================================= */}
      {loanType !== 'group' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <h3 style={{ fontSize: '1rem', fontWeight: 800, margin: 0, color: 'var(--emp-text)', textTransform: 'capitalize' }}>
              {loanType.replace(/_/g, ' ')} Loans ({filteredIndividualLoans.length})
            </h3>
            <span style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)' }}>{mode.toUpperCase()}</span>
          </div>

          {loadingIndividual ? (
            <div style={{ textAlign: 'center', padding: '30px 0', color: 'var(--emp-text-muted)' }}>Loading loans...</div>
          ) : filteredIndividualLoans.length === 0 ? (
            <div className="emp-card" style={{ textAlign: 'center', padding: '30px 16px', color: 'var(--emp-text-muted)' }}>
              <div style={{ color: 'var(--emp-text-muted)', marginBottom: 8 }}><Icon name="briefcase" size={40} /></div>
              <div style={{ fontWeight: 600 }}>No {loanType} loans scheduled for this date</div>
              {searchQuery && <div style={{ fontSize: '0.8rem', marginTop: 4 }}>Try clearing the search query</div>}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 4px' }}>
                <label style={{ fontSize: '0.82rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={
                      filteredIndividualLoans.filter((m) => !m.isAdvancePaid && !m.isNotDueYet).length > 0 &&
                      filteredIndividualLoans.filter((m) => !m.isAdvancePaid && !m.isNotDueYet).every((m) => collectionMap[getLoanKey(m)]?.selected)
                    }
                    onChange={(e) => handleSelectAll(e.target.checked, filteredIndividualLoans)}
                  />
                  Select All Unpaid
                </label>
                <span style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)' }}>
                  Total: ₹{Number(totalSelectedCollection).toLocaleString('en-IN')}
                </span>
              </div>

              {filteredIndividualLoans.map((item) => {
                const k = getLoanKey(item);
                const itemState = collectionMap[k] || { selected: false, amount: item.emiAmount };
                const isAdvance = item.isAdvancePaid;
                const isNotDueYet = Boolean(item.isNotDueYet);
                const isPending = Boolean(item.isPendingApproval);
                const isCollectedToday = Boolean(item.todayPaidAmount > 0 || (item.alreadyPaidToday && item.todayPaidAmount > 0));
                const isCompleted = item.isCompleted || isCollectedToday;
                const isDisabled = isAdvance || isCompleted || isPending || isNotDueYet;

                return (
                  <div
                    key={k}
                    className="emp-card"
                    style={{
                      margin: 0,
                      padding: 12,
                      opacity: isDisabled ? 0.85 : 1,
                      background: isPending ? '#fff7ed' : isCompleted ? '#dcfce7' : isAdvance ? '#fefce8' : itemState.selected ? 'rgba(37, 99, 235, 0.04)' : 'var(--emp-card-bg)',
                      border: isPending ? '1px solid #ea580c' : isCompleted ? '2px solid #16a34a' : isAdvance ? '1px dashed #ca8a04' : itemState.selected ? '1px solid var(--emp-primary)' : '1px solid var(--emp-border)',
                      borderRadius: 12,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(itemState.selected && !isCompleted && !isAdvance && !isPending)}
                        disabled={isDisabled}
                        onChange={() => toggleSelect(k)}
                        style={{ marginTop: 4, width: 18, height: 18, cursor: isDisabled ? 'not-allowed' : 'pointer' }}
                      />

                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: '0.92rem', color: isPending ? '#c2410c' : isCompleted ? '#15803d' : 'var(--emp-text)' }}>
                              {item.memberName}
                            </div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--emp-text-muted)', marginTop: 1 }}>
                              Code: <strong>{item.memberCode}</strong> • Loan A/c: <strong>{item.loanId}</strong>
                            </div>
                            {/* EMI Amount directly under member name */}
                            <div style={{ fontSize: '0.8rem', color: '#059669', fontWeight: 700, marginTop: 2, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span>EMI Amount: ₹{Number(item.emiAmount || item.suggestedAmount || 0).toLocaleString('en-IN')}</span>
                              {item.oldDue > 0 && (
                                <span style={{ color: '#dc2626', fontWeight: 700, fontSize: '0.74rem' }}>
                                  • Overdue: ₹{Number(item.oldDue).toLocaleString('en-IN')}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.74rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                              <span>Total Due: <strong>₹{Number(item.totalDue || item.emiAmount).toLocaleString('en-IN')}</strong></span>
                              {item.todayPaidAmount > 0 && (
                                <span style={{ color: '#16a34a', fontWeight: 700 }}> • Collected: ₹{Number(item.todayPaidAmount).toLocaleString('en-IN')}</span>
                              )}
                              {item.dueAmount > 0 && item.dueAmount !== (item.totalDue || item.emiAmount) && (
                                <span style={{ color: '#dc2626', fontWeight: 700 }}> • Remaining Due: ₹{Number(item.dueAmount).toLocaleString('en-IN')}</span>
                              )}
                            </div>
                          </div>

                          <div>
                            {isAdvance ? (
                              <span className="emp-badge emp-badge-warning" style={{ fontSize: '0.72rem' }}>
                                Advance ₹{item.advanceAmount}
                              </span>
                            ) : isPending ? (
                              <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#c2410c', background: '#ffedd5', padding: '2px 8px', borderRadius: 6 }}>
                                ✓ Paid ₹{item.pendingApprovalAmount || item.emiAmount} · approval pending
                              </span>
                            ) : isCollectedToday ? (
                              <span style={{ background: '#16a34a', color: '#fff', padding: '2px 8px', borderRadius: 6, fontSize: '0.72rem', fontWeight: 800 }}>
                                ✓ 100% Paid
                              </span>
                            ) : item.dueAmount > 0 ? (
                              <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#dc2626', background: '#fee2e2', padding: '2px 8px', borderRadius: 6 }}>
                                Due ₹{item.dueAmount}
                              </span>
                            ) : isNotDueYet ? (
                              <span className="emp-badge emp-badge-secondary" style={{ fontSize: '0.72rem' }}>
                                ⏳ 1st EMI: {item.firstDueDate || 'Upcoming'} (Not Due Today)
                              </span>
                            ) : (
                              <span className="emp-badge emp-badge-secondary" style={{ fontSize: '0.72rem' }}>
                                Up to date
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Editable EMI Amount */}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
                          <span style={{ fontSize: '0.78rem', color: 'var(--emp-text-muted)' }}>EMI Amount:</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <span style={{ fontSize: '0.85rem', fontWeight: 700 }}>₹</span>
                            <input
                              type="number"
                              className="emp-input"
                              disabled={isDisabled || !itemState.selected}
                              value={itemState.amount}
                              onChange={(e) => handleAmountChange(k, e.target.value)}
                              style={{
                                width: 90,
                                padding: '4px 8px',
                                fontSize: '0.85rem',
                                fontWeight: 700,
                                textAlign: 'right',
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Bottom Sticky Action Bar */}
              <div
                className="emp-card"
                style={{
                  position: 'sticky',
                  bottom: 66,
                  boxShadow: 'var(--emp-shadow-lg)',
                  borderTop: '2.5px solid var(--emp-primary)',
                  zIndex: 20,
                  marginTop: 10,
                  padding: '12px 14px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                  <div>
                    <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--emp-text-muted)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Payment Mode</div>
                    <div style={{ display: 'inline-flex', gap: 4, padding: 3, borderRadius: 10, background: 'var(--emp-surface-subtle)', border: '1px solid var(--emp-border)' }}>
                      <button
                        type="button"
                        onClick={() => setPayMode('cash')}
                        style={{
                          border: 'none',
                          borderRadius: 7,
                          padding: '5px 10px',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          background: payMode === 'cash' ? 'var(--emp-primary)' : 'transparent',
                          color: payMode === 'cash' ? '#fff' : 'var(--emp-text-muted)',
                        }}
                      >
                        <Icon name="cash" size={13} />
                        <span>Cash</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPayMode('upi');
                          handleOpenQr();
                        }}
                        style={{
                          border: 'none',
                          borderRadius: 7,
                          padding: '5px 10px',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          background: payMode === 'upi' ? 'var(--emp-primary)' : 'transparent',
                          color: payMode === 'upi' ? '#fff' : 'var(--emp-text-muted)',
                        }}
                      >
                        <Icon name="qrcode" size={13} />
                        <span>Online QR</span>
                      </button>
                    </div>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--emp-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Total to Save</div>
                    <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--emp-success)', lineHeight: 1.2 }}>
                      ₹{Number(totalSelectedCollection).toLocaleString('en-IN')}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  className="emp-btn-primary"
                  style={{ width: '100%', padding: '12px', fontSize: '0.95rem', fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                  onClick={handleSaveCollection}
                  disabled={submitting || totalSelectedCollection <= 0 || isSunday}
                >
                  {!submitting && <Icon name={isSunday ? 'alert' : payMode === 'upi' ? 'qrcode' : 'checkcircle'} size={17} />}
                  <span>{submitting ? 'Saving Collections...' : isSunday ? 'Blocked on Sundays' : payMode === 'upi' ? 'Make QR for the ticked members' : 'Done / Save Collection'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* One Razorpay QR for the ticked members: the EMIs are saved when it is paid */}
      {onlineQr && (
        <OnlineEmiQrModal
          qr={onlineQr}
          onClose={() => setOnlineQr(null)}
          onDone={refreshAfterOnline}
        />
      )}
    </div>
  );
}
