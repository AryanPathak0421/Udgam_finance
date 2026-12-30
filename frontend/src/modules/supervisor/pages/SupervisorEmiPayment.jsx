import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../../api/client.js';
import { useSupervisorApp } from '../SupervisorAppContext.jsx';
import Icon from '../../../components/Icon.jsx';
import { compressImage } from '../../../utils/image.js';
import OnlineEmiQrModal from '../../employee/components/OnlineEmiQrModal.jsx';

const LOAN_TYPES = [
  { id: 'group', label: 'Group Loan', color: '#059669', lightBg: '#ecfdf5' },
  { id: 'personal', label: 'Personal Loan', color: '#2563eb', lightBg: '#eff6ff' },
  { id: 'business_msme', label: 'Business / MSME', color: '#7c3aed', lightBg: '#f5f3ff' },
  { id: 'product', label: 'Product Loan', color: '#d97706', lightBg: '#fffbeb' },
];

const MODES = [
  { id: 'all', label: 'All Modes' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'daily', label: 'Daily' },
];

export default function SupervisorEmiPayment() {
  const { supUser } = useSupervisorApp();
  const [loanType, setLoanType] = useState('group');
  const [mode, setMode] = useState('all');
  const [date, setDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [branchId, setBranchId] = useState(() => String(supUser?.branch?.id || supUser?.branch?._id || ''));
  const [branches, setBranches] = useState(() => {
    const map = new Map();
    if (supUser?.branch) {
      const id = String(supUser.branch.id || supUser.branch._id || '');
      if (id) map.set(id, { id, code: supUser.branch.code || '', name: supUser.branch.name || 'My Branch' });
    }
    for (const b of (supUser?.supervisedBranches || [])) {
      const id = String(b?.id || b?._id || '');
      if (id && !map.has(id)) map.set(id, { id, code: b.code || '', name: b.name || id });
    }
    return [...map.values()];
  });
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    api.groups.branchOptions().then((r) => {
      if (Array.isArray(r?.items) && r.items.length) setBranches(r.items);
    }).catch(() => {});
  }, []);

  // Group loan state
  const [groups, setGroups] = useState([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [activeGroup, setActiveGroup] = useState(null);
  const [groupMembers, setGroupMembers] = useState([]);
  const [centerCardPhoto, setCenterCardPhoto] = useState('');
  const [centerCardBusy, setCenterCardBusy] = useState(false);
  const centerCardRef = useRef(null);
  const [loadingMembers, setLoadingMembers] = useState(false);

  // Individual loans state
  const [individualLoans, setIndividualLoans] = useState([]);
  const [loadingIndividual, setLoadingIndividual] = useState(false);

  // Tick selection & editable amounts
  const [collectionMap, setCollectionMap] = useState({});
  const [payMode, setPayMode] = useState('cash');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState({ text: '', type: '' });

  // Dynamic QR Code Modal
  const [onlineQr, setOnlineQr] = useState(null);
  const [qrLoading, setQrLoading] = useState(false);

  const getLoanKey = (m) => `${m.loanPaymentId || m.loanId || ''}_${m.memberCode || m.code || m.memberId || m._id || ''}`;

  const fetchGroups = async (keepActive = false) => {
    setLoadingGroups(true);
    if (!keepActive) setActiveGroup(null);
    try {
      const res = await api.employeeApp.emiGroups({ mode, date, ...(branchId ? { branchId } : {}) });
      setGroups(res.groups || []);
    } catch (err) {
      setMessage({ text: err.message || 'Failed to load borrower groups', type: 'error' });
      setGroups([]);
    } finally {
      setLoadingGroups(false);
    }
  };

  const openGroup = async (group) => {
    setActiveGroup(group);
    setLoadingMembers(true);
    setMessage({ text: '', type: '' });
    setSearchQuery('');
    try {
      const gCode = group.groupCode || group.code || group._id;
      const res = await api.employeeApp.groupEmiMembers(gCode, { date });
      const rawMembers = res.members || [];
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

      const live = members.filter((m) => !m.isNpa);
      const actualCol = live.reduce((s, m) => s + (m.emiAmount || 0), 0);
      const colToday = members.reduce((s, m) => s + (m.todayPaidAmount || 0), 0);
      const totalDue = live.reduce((s, m) => s + (m.totalDue || m.emiAmount || 0), 0);
      const pendingDue = live.reduce((s, m) => s + (m.dueAmount || 0), 0);
      const overDue = live.reduce((s, m) => s + (m.oldDue || 0), 0);
      setActiveGroup((prev) => ({
        ...prev,
        ...group,
        actualCollection: actualCol,
        totalDueAmount: totalDue,
        totalCollectedToday: colToday,
        pendingDue,
        oldDue: overDue,
      }));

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

  const fetchIndividualLoans = async () => {
    setLoadingIndividual(true);
    setMessage({ text: '', type: '' });
    try {
      const res = await api.employeeApp.individualLoans({ loanType, mode, date, ...(branchId ? { branchId } : {}) });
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
      setMessage({ text: err.message || 'Failed to load individual loans', type: 'error' });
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
  }, [loanType, mode, date, branchId]);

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

  const handleAmountChange = (key, val) => {
    setCollectionMap((prev) => ({
      ...prev,
      [key]: {
        ...prev[key],
        amount: val,
      },
    }));
  };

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

  const totalSelectedCollection = Object.entries(collectionMap)
    .filter(([k, v]) => {
      if (!v?.selected) return false;
      const m = groupMembers.find((gm) => getLoanKey(gm) === k) || individualLoans.find((il) => getLoanKey(il) === k);
      const isPaidToday = m ? Boolean(m.isAdvancePaid || m.alreadyPaidToday || ((m.todayPaidAmount || 0) >= (m.emiAmount || 0))) : false;
      const isPending = m ? Boolean(m.isPendingApproval) : false;
      return !isPaidToday && !isPending && !m?.isAdvancePaid && !m?.isNotDueYet;
    })
    .reduce((sum, [, v]) => sum + (Number(v.amount) || 0), 0);

  const selectedItems = () => Object.entries(collectionMap)
    .filter(([k, v]) => {
      if (!v?.selected || !(Number(v.amount) > 0)) return false;
      const m = groupMembers.find((gm) => getLoanKey(gm) === k) || individualLoans.find((il) => getLoanKey(il) === k);
      const isPaidToday = m ? Boolean(m.isAdvancePaid || m.alreadyPaidToday || ((m.todayPaidAmount || 0) >= (m.emiAmount || 0))) : false;
      const isPending = m ? Boolean(m.isPendingApproval) : false;
      return !isPaidToday && !isPending && !(m?.isAdvancePaid) && !(m?.isNotDueYet);
    })
    .map(([, v]) => ({
      loanPaymentId: v.loanPaymentId,
      memberCode: v.memberCode,
      memberId: v.memberId,
      amount: Number(v.amount),
      payMode,
    }));

  const handleOpenQr = async () => {
    const items = selectedItems();
    if (!items.length) {
      setMessage({ text: 'Tick the members who pay online first (already paid or approval pending members cannot be selected)', type: 'error' });
      return;
    }
    setQrLoading(true);
    setMessage({ text: '', type: '' });
    try {
      const res = await api.employeeApp.onlineEmiQr({
        items: items.map(({ loanPaymentId, memberCode, memberId, amount }) => ({ loanPaymentId, memberCode, memberId, amount })),
        date,
      });
      setOnlineQr(res);
    } catch (err) {
      setMessage({ text: err.message || 'Unable to make the QR code', type: 'error' });
    } finally {
      setQrLoading(false);
    }
  };

  const refreshAfterOnline = () => {
    if (loanType === 'group') {
      fetchGroups(true);
      if (activeGroup) openGroup(activeGroup);
    } else {
      fetchIndividualLoans();
    }
  };

  const isSunday = new Date().getDay() === 0;

  const handleSaveCollection = async () => {
    if (submitting) return;
    if (isSunday) {
      setMessage({ text: 'EMI collections are blocked on Sundays (Weekly Off).', type: 'error' });
      return;
    }
    const itemsToPay = selectedItems();
    if (!itemsToPay.length) {
      setMessage({ text: 'Please tick at least one member with amount to collect (already paid or approval pending members cannot be selected)', type: 'error' });
      return;
    }
    if (loanType === 'group' && !centerCardPhoto) {
      setMessage({ text: 'Please upload Center Card photo before saving Group EMI.', type: 'error' });
      return;
    }
    if (payMode === 'upi') {
      await handleOpenQr();
      return;
    }

    setSubmitting(true);
    setMessage({ text: '', type: '' });
    try {
      const res = await api.employeeApp.collectBulkEmi({
        items: itemsToPay,
        date,
        payMode,
        ...(centerCardPhoto ? { centerCardPhoto } : {}),
      });

      const failedResults = (res.results || []).filter((r) => r.status === 'error');
      const failReasons = failedResults.map((r) => `${r.memberName || r.memberCode}: ${r.message}`).slice(0, 3).join('; ');

      if ((res.collectedCount || 0) > 0) {
        setCollectionMap({});
        setCenterCardPhoto('');
        const failMsg = res.failedCount > 0 ? ` (${res.failedCount} skipped/failed: ${failReasons})` : '';
        setMessage({
          text: `✓ Successfully submitted EMI for ${res.collectedCount} member(s) (₹${(res.totalCollected || 0).toLocaleString('en-IN')}) to Loan EMI Approval!${failMsg}`,
          type: 'success',
        });
        setTimeout(() => {
          if (loanType === 'group') {
            fetchGroups(true);
            if (activeGroup) openGroup(activeGroup);
          } else {
            fetchIndividualLoans();
          }
        }, 1200);
      } else {
        setMessage({
          text: failReasons || 'No EMI collection was saved. Please check member due dates or pending approvals.',
          type: 'error',
        });
      }
    } catch (err) {
      setMessage({ text: err.message || 'Collection submission failed', type: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  const filteredGroups = groups.filter((g) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (g.groupName || g.name || '').toLowerCase().includes(q) || (g.groupCode || g.code || '').toLowerCase().includes(q);
  });

  const filteredGroupMembers = groupMembers.filter((m) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (m.memberName || m.name || '').toLowerCase().includes(q) || (m.memberCode || '').toLowerCase().includes(q) || (m.loanId || '').toLowerCase().includes(q);
  });

  const filteredIndividualLoans = individualLoans.filter((item) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (item.memberName || '').toLowerCase().includes(q) || (item.memberCode || '').toLowerCase().includes(q) || (item.loanId || '').toLowerCase().includes(q);
  });

  const activeLoanTypeMeta = LOAN_TYPES.find((lt) => lt.id === loanType) || LOAN_TYPES[0];

  return (
    <div className="sup-page-container" style={{ paddingBottom: 90 }}>
      <div style={{ marginBottom: 14 }}>
        <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800 }}>EMI Collection</h2>
        <div style={{ fontSize: '0.8rem', color: 'var(--sup-text-muted)' }}>
          Group &amp; Individual EMI Collection • Synced with Loan EMI Approval
        </div>
      </div>

      {/* Loan Type Tabs (Same as Employee App) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, marginBottom: 12 }}>
        {LOAN_TYPES.map((lt) => {
          const active = loanType === lt.id;
          return (
            <button
              key={lt.id}
              type="button"
              onClick={() => {
                setLoanType(lt.id);
                setActiveGroup(null);
                setSearchQuery('');
                setMessage({ text: '', type: '' });
              }}
              style={{
                padding: '8px 4px',
                borderRadius: 10,
                border: `1.5px solid ${active ? lt.color : 'var(--sup-border)'}`,
                background: active ? lt.lightBg : 'var(--sup-card-bg)',
                color: active ? lt.color : 'var(--sup-text-muted)',
                fontWeight: 700,
                fontSize: '0.72rem',
                cursor: 'pointer',
              }}
            >
              {lt.label}
            </button>
          );
        })}
      </div>

      {/* Branch Filter (when supervisor has branches) */}
      {branches.length > 0 && (
        <div style={{ marginBottom: 10 }}>
          <select
            aria-label="Filter by branch"
            className="sup-select"
            value={branchId}
            onChange={(e) => {
              setBranchId(e.target.value);
              setActiveGroup(null);
            }}
            style={{ width: '100%', padding: '7px 10px', fontSize: '0.82rem', fontWeight: 600 }}
          >
            {branches.length > 1 && <option value="">All Supervised Branches</option>}
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code ? `${b.code} — ${b.name}` : b.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Mode Filter & Date */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`sup-btn sm ${mode === m.id ? 'primary' : 'secondary'}`}
            style={{ width: 'auto', padding: '5px 10px', fontSize: '0.75rem' }}
            onClick={() => {
              setMode(m.id);
              setActiveGroup(null);
            }}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
        <input
          type="text"
          className="sup-input"
          style={{ flex: 1, fontSize: '0.84rem' }}
          placeholder={activeGroup ? 'Search member name, code or loan…' : 'Search group or member…'}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        <input
          type="date"
          className="sup-input"
          style={{ width: 135, fontSize: '0.84rem' }}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>

      {message.text && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 12px',
            background: message.type === 'success' ? 'var(--sup-success-light)' : 'var(--sup-danger-light)',
            color: message.type === 'success' ? 'var(--sup-success)' : 'var(--sup-danger)',
            borderRadius: 10,
            fontSize: '0.84rem',
            marginBottom: 12,
          }}
        >
          <Icon name={message.type === 'success' ? 'checkcircle' : 'alertcircle'} size={16} />
          <span>{message.text}</span>
        </div>
      )}

      {/* GROUP LIST */}
      {loanType === 'group' && !activeGroup && (
        <div>
          <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--sup-text-muted)', marginBottom: 8 }}>
            COLLECTION GROUPS ({filteredGroups.length})
          </div>
          {loadingGroups ? (
            <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--sup-text-muted)' }}>Loading groups…</div>
          ) : filteredGroups.length === 0 ? (
            <div className="sup-card" style={{ textAlign: 'center', padding: '24px 0', color: 'var(--sup-text-muted)' }}>
              No collection groups found for selected mode / date
            </div>
          ) : (
            filteredGroups.map((g) => (
              <div
                key={g.groupCode || g.code || g._id}
                className="sup-card"
                style={{ padding: 14, marginBottom: 10, cursor: 'pointer', borderLeft: `4px solid ${activeLoanTypeMeta.color}` }}
                onClick={() => openGroup(g)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <strong style={{ fontSize: '0.96rem' }}>{g.groupName || g.name || g.groupCode}</strong>
                    <div style={{ fontSize: '0.74rem', color: 'var(--sup-text-muted)', marginTop: 2 }}>
                      Code: {g.groupCode || g.code} • {g.membersCount || 0} Members
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                      <span style={{ fontSize: '0.7rem', padding: '2px 6px', background: 'var(--sup-border)', borderRadius: 4, textTransform: 'capitalize' }}>
                        {g.mode || 'Weekly'}
                      </span>
                      {g.totalCollectedToday > 0 && (
                        <span style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#dcfce7', color: '#166534', borderRadius: 4, fontWeight: 700 }}>
                          Paid: ₹{Math.round(g.totalCollectedToday).toLocaleString('en-IN')}
                        </span>
                      )}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '0.95rem', fontWeight: 800, color: activeLoanTypeMeta.color }}>
                      ₹{Math.round(g.actualCollection || g.totalDueAmount || 0).toLocaleString('en-IN')}
                    </div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--sup-text-muted)' }}>Collection Due</div>
                    <button type="button" className="sup-btn sm primary" style={{ width: 'auto', marginTop: 6, padding: '4px 10px', fontSize: '0.74rem' }}>
                      Collect EMI →
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* GROUP MEMBER TICK LIST */}
      {loanType === 'group' && activeGroup && (
        <div>
          <div className="sup-card" style={{ padding: 12, marginBottom: 10, borderTop: `4px solid ${activeLoanTypeMeta.color}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <strong style={{ fontSize: '1rem' }}>{activeGroup.groupName || activeGroup.name || activeGroup.groupCode}</strong>
                <div style={{ fontSize: '0.75rem', color: 'var(--sup-text-muted)' }}>
                  Code: {activeGroup.groupCode || activeGroup.code} • Due: ₹{Math.round(activeGroup.actualCollection || 0).toLocaleString('en-IN')}
                </div>
              </div>
              <button type="button" className="sup-btn sm secondary" style={{ width: 'auto' }} onClick={() => setActiveGroup(null)}>
                ← Back
              </button>
            </div>
          </div>

          {loadingMembers ? (
            <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--sup-text-muted)' }}>Loading group members…</div>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', background: 'var(--sup-card-bg)', borderRadius: 10, border: '1px solid var(--sup-border)', marginBottom: 10 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.84rem', fontWeight: 700, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={(() => {
                      const unpaid = filteredGroupMembers.filter((m) => !m.isAdvancePaid && !m.alreadyPaidToday && !m.isPendingApproval && !m.isNotDueYet && !m.isNpa && ((m.todayPaidAmount || 0) < (m.emiAmount || 0)));
                      return unpaid.length > 0 && unpaid.every((m) => collectionMap[getLoanKey(m)]?.selected);
                    })()}
                    onChange={(e) => handleSelectAll(e.target.checked, filteredGroupMembers)}
                    style={{ width: 18, height: 18 }}
                  />
                  <span>Select All Unpaid ({filteredGroupMembers.length})</span>
                </label>
                <strong style={{ color: 'var(--sup-primary)', fontSize: '0.9rem' }}>
                  ₹{Number(totalSelectedCollection).toLocaleString('en-IN')}
                </strong>
              </div>

              {filteredGroupMembers.map((m) => {
                const k = getLoanKey(m);
                const itemState = collectionMap[k] || { selected: false, amount: m.emiAmount };
                const isPaidToday = Boolean(m.isAdvancePaid || m.alreadyPaidToday || ((m.todayPaidAmount || 0) >= (m.emiAmount || 0)));
                const isPending = Boolean(m.isPendingApproval);
                const isAdvance = Boolean(m.isAdvancePaid);
                const isNotDueYet = Boolean(m.isNotDueYet);
                const isDisabled = isPaidToday || isPending || isAdvance || isNotDueYet;

                const dueAmt = Number(m.dueAmount ?? m.totalDue ?? m.emiAmount ?? 0);
                const enteredAmt = Number(itemState.amount || 0);
                const extraAdvance = !isDisabled && itemState.selected && dueAmt > 0 && enteredAmt > dueAmt ? (enteredAmt - dueAmt) : 0;

                return (
                  <div
                    key={k}
                    className="sup-card"
                    style={{
                      padding: 12,
                      marginBottom: 8,
                      opacity: isAdvance || isPaidToday || isPending ? 0.85 : 1,
                      background: isAdvance ? '#fefce8' : isPending ? '#fff7ed' : isPaidToday ? '#f0fdf4' : itemState.selected ? 'rgba(37, 99, 235, 0.04)' : 'var(--sup-card-bg)',
                      border: isAdvance ? '1px dashed #ca8a04' : isPending ? '1px solid #ea580c' : isPaidToday ? '1px solid #86efac' : itemState.selected ? '1px solid var(--sup-primary)' : '1px solid var(--sup-border)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(itemState.selected && !isDisabled)}
                        disabled={isDisabled}
                        onChange={() => toggleSelect(k)}
                        style={{ marginTop: 4, width: 18, height: 18, cursor: isDisabled ? 'not-allowed' : 'pointer' }}
                      />
                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                          <div>
                            <div style={{ fontSize: '0.92rem', fontWeight: 700, color: isPending ? '#c2410c' : isPaidToday ? '#15803d' : 'var(--sup-text)' }}>
                              {m.memberName || m.name}
                              {m.isNpa && (
                                <span style={{ marginLeft: 6, fontSize: '0.66rem', padding: '1px 6px', background: '#fee2e2', color: '#991b1b', borderRadius: 4 }}>
                                  NPA — tick manually
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.74rem', color: 'var(--sup-text-muted)', marginTop: 1 }}>
                              Code: <strong>{m.memberCode}</strong> • Loan A/c: <strong>{m.loanId}</strong>
                            </div>
                            <div style={{ fontSize: '0.78rem', color: '#059669', fontWeight: 700, marginTop: 2 }}>
                              EMI Amount: ₹{Number(m.emiAmount || m.suggestedAmount || 0).toLocaleString('en-IN')}
                              {m.oldDue > 0 && (
                                <span style={{ color: '#dc2626', fontSize: '0.73rem', marginLeft: 6 }}>
                                  • Overdue: ₹{Number(m.oldDue).toLocaleString('en-IN')}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.73rem', color: 'var(--sup-text-muted)', marginTop: 2 }}>
                              Total Due: <strong>₹{Number(m.totalDue || m.emiAmount || 0).toLocaleString('en-IN')}</strong>
                              {m.todayPaidAmount > 0 && (
                                <span style={{ color: '#16a34a', fontWeight: 700 }}> • Collected: ₹{Number(m.todayPaidAmount).toLocaleString('en-IN')}</span>
                              )}
                              {m.dueAmount > 0 && m.dueAmount !== (m.totalDue || m.emiAmount) && (
                                <span style={{ color: '#dc2626', fontWeight: 700 }}> • Remaining Due: ₹{Number(m.dueAmount).toLocaleString('en-IN')}</span>
                              )}
                            </div>
                          </div>

                          <div style={{ textAlign: 'right', flexShrink: 0 }}>
                            {isAdvance ? (
                              <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#a16207', background: '#fef08a', padding: '2px 8px', borderRadius: 6 }}>
                                Advance ₹{Number(m.advanceAmount || m.todayPaidAmount || 0).toLocaleString('en-IN')}
                              </span>
                            ) : isPending ? (
                              <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#c2410c', background: '#ffedd5', padding: '2px 8px', borderRadius: 6 }}>
                                ✓ Paid ₹{m.pendingApprovalAmount || m.emiAmount} · Pending
                              </span>
                            ) : isPaidToday ? (
                              <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#15803d', background: '#dcfce7', padding: '2px 8px', borderRadius: 6 }}>
                                ✓ Paid
                              </span>
                            ) : isNotDueYet ? (
                              <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#4b5563', background: '#f3f4f6', padding: '2px 8px', borderRadius: 6 }}>
                                ⏳ Not Due Today
                              </span>
                            ) : m.dueAmount <= 0 ? (
                              <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#4b5563', background: '#f3f4f6', padding: '2px 8px', borderRadius: 6 }}>
                                Up to date
                              </span>
                            ) : m.oldDue > 0 ? (
                              <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#dc2626', background: '#fee2e2', padding: '2px 8px', borderRadius: 6 }}>
                                Due ₹{m.dueAmount} (Overdue ₹{m.oldDue})
                              </span>
                            ) : (
                              <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#059669', background: '#ecfdf5', padding: '2px 8px', borderRadius: 6 }}>
                                Due ₹{m.dueAmount}
                              </span>
                            )}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
                          <div>
                            <span style={{ fontSize: '0.76rem', color: 'var(--sup-text-muted)' }}>EMI Amount:</span>
                            {extraAdvance > 0 && (
                              <span style={{ marginLeft: 8, fontSize: '0.72rem', fontWeight: 800, color: '#a16207', background: '#fef08a', padding: '1px 6px', borderRadius: 4 }}>
                                + Advance ₹{extraAdvance.toLocaleString('en-IN')}
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <span style={{ fontSize: '0.85rem', fontWeight: 700 }}>₹</span>
                            <input
                              type="number"
                              className="sup-input"
                              disabled={isDisabled || !itemState.selected}
                              value={isDisabled ? '' : (itemState.amount ?? '')}
                              onChange={(e) => handleAmountChange(k, e.target.value)}
                              placeholder={isDisabled ? '—' : '₹0'}
                              style={{ width: 96, padding: '5px 8px', fontSize: '0.86rem', textAlign: 'right', fontWeight: 700 }}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Payment Mode & Sticky Submit */}
              <div className="sup-card" style={{ marginTop: 12, padding: 12 }}>
                <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                  {['cash', 'upi'].map((pm) => (
                    <button
                      key={pm}
                      type="button"
                      className={`sup-btn sm ${payMode === pm ? 'primary' : 'secondary'}`}
                      style={{ flex: 1 }}
                      onClick={() => setPayMode(pm)}
                    >
                      {pm === 'cash' ? '💵 Cash' : '▦ Online QR'}
                    </button>
                  ))}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <span style={{ fontSize: '0.84rem', fontWeight: 700 }}>Selected Total ({selectedItems().length}):</span>
                  <strong style={{ fontSize: '1.1rem', color: 'var(--sup-primary)' }}>
                    ₹{Number(totalSelectedCollection).toLocaleString('en-IN')}
                  </strong>
                </div>
                {/* Upload Center Card */}
                <div style={{ marginBottom: 10, padding: '8px 10px', borderRadius: 10, border: '1px dashed var(--sup-border, #cbd5e1)', background: 'var(--sup-bg, #f8fafc)' }}>
                  <input
                    ref={centerCardRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    hidden
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (!f) return;
                      setCenterCardBusy(true);
                      try {
                        const b64 = await compressImage(f, { maxWidth: 1000, maxHeight: 1000, quality: 0.78 });
                        setCenterCardPhoto(b64);
                      } catch {
                        setMessage({ text: 'Failed to process Center Card photo', type: 'error' });
                      } finally {
                        setCenterCardBusy(false);
                      }
                    }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {centerCardPhoto ? (
                        <img src={centerCardPhoto} alt="Center Card" style={{ width: 40, height: 40, borderRadius: 6, objectFit: 'cover', border: '1px solid var(--sup-primary)' }} />
                      ) : (
                        <Icon name="camera" size={18} style={{ color: 'var(--sup-primary)' }} />
                      )}
                      <div>
                        <div style={{ fontSize: '0.8rem', fontWeight: 700 }}>
                          Upload Center Card {loanType === 'group' && <span style={{ color: '#dc2626' }}>*</span>}
                        </div>
                        <div style={{ fontSize: '0.7rem', color: centerCardPhoto ? '#15803d' : (loanType === 'group' ? '#b91c1c' : 'var(--sup-text-muted)') }}>
                          {centerCardPhoto ? 'Center card photo ready' : loanType === 'group' ? 'Required for Group EMI' : 'Optional center card photo'}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="sup-btn sm secondary"
                        disabled={centerCardBusy || submitting}
                        onClick={() => centerCardRef.current?.click()}
                      >
                        {centerCardBusy ? 'Processing…' : centerCardPhoto ? 'Change' : 'Upload Photo'}
                      </button>
                      {centerCardPhoto && (
                        <button
                          type="button"
                          className="sup-btn sm secondary"
                          style={{ color: '#dc2626' }}
                          disabled={submitting}
                          onClick={() => setCenterCardPhoto('')}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  className="sup-btn"
                  disabled={submitting || qrLoading || totalSelectedCollection <= 0 || isSunday}
                  onClick={handleSaveCollection}
                >
                  {submitting
                    ? 'Saving Collections…'
                    : isSunday
                      ? '⚠️ Blocked on Sundays'
                      : payMode === 'upi'
                        ? '▦ Make QR for Ticked Members'
                        : '✓ Save Group EMI (Send to Approval)'}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* INDIVIDUAL LOANS */}
      {loanType !== 'group' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', background: 'var(--sup-card-bg)', borderRadius: 10, border: '1px solid var(--sup-border)', marginBottom: 10 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.84rem', fontWeight: 700, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={(() => {
                  const unpaid = filteredIndividualLoans.filter((m) => !m.isAdvancePaid && !m.alreadyPaidToday && !m.isPendingApproval && !m.isNotDueYet);
                  return unpaid.length > 0 && unpaid.every((m) => collectionMap[getLoanKey(m)]?.selected);
                })()}
                onChange={(e) => handleSelectAll(e.target.checked, filteredIndividualLoans)}
                style={{ width: 18, height: 18 }}
              />
              <span>Select All ({filteredIndividualLoans.length})</span>
            </label>
            <strong style={{ color: 'var(--sup-primary)', fontSize: '0.9rem' }}>
              ₹{Number(totalSelectedCollection).toLocaleString('en-IN')}
            </strong>
          </div>

          {loadingIndividual ? (
            <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--sup-text-muted)' }}>Loading loans…</div>
          ) : filteredIndividualLoans.length === 0 ? (
            <div className="sup-card" style={{ textAlign: 'center', padding: '24px 0', color: 'var(--sup-text-muted)' }}>
              No individual loans found
            </div>
          ) : (
            <>
              {filteredIndividualLoans.map((item) => {
                const k = getLoanKey(item);
                const itemState = collectionMap[k] || { selected: false, amount: item.emiAmount };
                const isPaidToday = Boolean(item.isAdvancePaid || item.alreadyPaidToday || ((item.todayPaidAmount || 0) >= (item.emiAmount || 0)));
                const isPending = Boolean(item.isPendingApproval);
                const isAdvance = Boolean(item.isAdvancePaid);
                const isNotDueYet = Boolean(item.isNotDueYet);
                const isDisabled = isPaidToday || isPending || isAdvance || isNotDueYet;

                return (
                  <div
                    key={k}
                    className="sup-card"
                    style={{
                      padding: 12,
                      marginBottom: 8,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      background: isPending ? '#fff7ed' : isPaidToday ? '#f0fdf4' : itemState.selected ? 'rgba(37, 99, 235, 0.04)' : 'var(--sup-card-bg)',
                      border: isPending ? '1px solid #ea580c' : isPaidToday ? '1px solid #86efac' : itemState.selected ? '1px solid var(--sup-primary)' : '1px solid var(--sup-border)',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(itemState.selected && !isDisabled)}
                      disabled={isDisabled}
                      onChange={() => toggleSelect(k)}
                      style={{ width: 18, height: 18 }}
                    />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: '0.9rem', fontWeight: 700 }}>{item.memberName}</div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--sup-text-muted)' }}>
                        {item.memberCode} • Loan #{item.loanId} • EMI: ₹{item.emiAmount || 0}
                      </div>
                      {isPending && <div style={{ fontSize: '0.7rem', color: '#c2410c', fontWeight: 700 }}>⏳ Pending EMI Approval</div>}
                      {isPaidToday && !isPending && <div style={{ fontSize: '0.7rem', color: '#15803d', fontWeight: 700 }}>✓ Paid Today</div>}
                    </div>
                    <div style={{ width: 96 }}>
                      <input
                        type="number"
                        className="sup-input"
                        disabled={isDisabled || !itemState.selected}
                        value={isDisabled ? '' : (itemState.amount ?? '')}
                        onChange={(e) => handleAmountChange(k, e.target.value)}
                        placeholder={isDisabled ? '—' : '₹0'}
                        style={{ padding: '6px 8px', fontSize: '0.86rem', textAlign: 'right', fontWeight: 700 }}
                      />
                    </div>
                  </div>
                );
              })}

              <div className="sup-card" style={{ marginTop: 12, padding: 12 }}>
                <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                  {['cash', 'upi'].map((pm) => (
                    <button
                      key={pm}
                      type="button"
                      className={`sup-btn sm ${payMode === pm ? 'primary' : 'secondary'}`}
                      style={{ flex: 1 }}
                      onClick={() => setPayMode(pm)}
                    >
                      {pm === 'cash' ? '💵 Cash' : '▦ Online QR'}
                    </button>
                  ))}
                </div>
                {/* Upload Center Card */}
                <div style={{ marginBottom: 10, padding: '8px 10px', borderRadius: 10, border: '1px dashed var(--sup-border, #cbd5e1)', background: 'var(--sup-bg, #f8fafc)' }}>
                  <input
                    ref={centerCardRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    hidden
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (!f) return;
                      setCenterCardBusy(true);
                      try {
                        const b64 = await compressImage(f, { maxWidth: 1000, maxHeight: 1000, quality: 0.78 });
                        setCenterCardPhoto(b64);
                      } catch {
                        setMessage({ text: 'Failed to process Center Card photo', type: 'error' });
                      } finally {
                        setCenterCardBusy(false);
                      }
                    }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {centerCardPhoto ? (
                        <img src={centerCardPhoto} alt="Center Card" style={{ width: 40, height: 40, borderRadius: 6, objectFit: 'cover', border: '1px solid var(--sup-primary)' }} />
                      ) : (
                        <Icon name="camera" size={18} style={{ color: 'var(--sup-primary)' }} />
                      )}
                      <div>
                        <div style={{ fontSize: '0.8rem', fontWeight: 700 }}>
                          Upload Center Card {loanType === 'group' && <span style={{ color: '#dc2626' }}>*</span>}
                        </div>
                        <div style={{ fontSize: '0.7rem', color: centerCardPhoto ? '#15803d' : (loanType === 'group' ? '#b91c1c' : 'var(--sup-text-muted)') }}>
                          {centerCardPhoto ? 'Center card photo ready' : loanType === 'group' ? 'Required for Group EMI' : 'Optional center card photo'}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="sup-btn sm secondary"
                        disabled={centerCardBusy || submitting}
                        onClick={() => centerCardRef.current?.click()}
                      >
                        {centerCardBusy ? 'Processing…' : centerCardPhoto ? 'Change' : 'Upload Photo'}
                      </button>
                      {centerCardPhoto && (
                        <button
                          type="button"
                          className="sup-btn sm secondary"
                          style={{ color: '#dc2626' }}
                          disabled={submitting}
                          onClick={() => setCenterCardPhoto('')}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  className="sup-btn"
                  disabled={submitting || qrLoading || totalSelectedCollection <= 0 || isSunday}
                  onClick={handleSaveCollection}
                >
                  {submitting
                    ? 'Saving Collections…'
                    : isSunday
                      ? '⚠️ Blocked on Sundays'
                      : payMode === 'upi'
                        ? '▦ Make QR for Ticked Members'
                        : '✓ Save Collection (Send to Approval)'}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {onlineQr && (
        <OnlineEmiQrModal
          qr={onlineQr}
          onClose={() => setOnlineQr(null)}
          onPaid={() => {
            setOnlineQr(null);
            refreshAfterOnline();
          }}
        />
      )}
    </div>
  );
}
