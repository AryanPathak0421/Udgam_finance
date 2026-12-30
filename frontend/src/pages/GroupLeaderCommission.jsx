import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import FormField from '../components/ui/FormField.jsx';
import Modal from '../components/ui/Modal.jsx';
import { EmptyState, ErrorState, PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import useDebounce from '../hooks/useDebounce.js';
import { todayIso } from '../utils/format.js';

const FINANCE = ['super_admin', 'admin', 'accountant', 'branch_manager']; // who sees the Pay button (the branch manager pays the groups of his own branches)
const thisMonth = () => todayIso().slice(0, 7);
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const monthLabel = (m) => {
  const [y, mm] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mm - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};
const prevMonth = (m) => {
  const [y, mm] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mm - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const shortMonth = (m) => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m.slice(5)) - 1] || m;

// Pay everything that is due to a group: the leader's OTP is sent to the leader's registered mobile and checked, then the commission is paid.
function PayDialog({ group, onClose, onDone }) {
  const toast = useToast();
  const [sent, setSent] = useState(null);
  const [verified, setVerified] = useState(false);
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { user: me } = useAuth();
  const adminMe = ['super_admin', 'admin'].includes(me?.role);
  const [noOtpReason, setNoOtpReason] = useState('');
  // the admin chooses how to pay: with the OTP of the leader, or without it (the leader of some groups has no mobile: only 'without' is possible)
  const [payMode, setPayMode] = useState('otp');
  const withoutMode = adminMe && (payMode === 'none' || !group.hasMobile);
  // month wise: the months that are paid now (all due months are ticked to begin with)
  const [chosen, setChosen] = useState(() => group.entries.map((e) => e.month));
  const chosenEntries = group.entries.filter((e) => chosen.includes(e.month));
  // what is paid for a month can be less than what is due, never more
  const [amounts, setAmounts] = useState({});
  const payOf = (e) => (amounts[e.month] === undefined || amounts[e.month] === '' ? e.amount : Number(amounts[e.month]));
  const amountError = (e) => { const v = payOf(e); if (!Number.isFinite(v) || v < 1) return 'At least ₹1'; if (v > e.amount) return `Not more than ${inr(e.amount)}`; if (Math.round(v * 100) !== v * 100) return 'Up to 2 decimals'; return ''; };
  const amountsBad = chosenEntries.some((e) => amountError(e));
  const chosenTotal = chosenEntries.reduce((s, e) => s + (Number.isFinite(payOf(e)) ? payOf(e) : 0), 0);
  const sendAmounts = Object.fromEntries(chosenEntries.filter((e) => payOf(e) !== e.amount).map((e) => [e.month, String(payOf(e))]));
  const amountsArg = Object.keys(sendAmounts).length ? sendAmounts : undefined;
  function setAmount(m, v) { setAmounts((a) => ({ ...a, [m]: v })); setSent(null); setVerified(false); setOtp(''); setError(''); }
  const months = chosen.length === group.entries.length ? undefined : chosen;
  function toggleMonth(m) {
    setChosen((c) => (c.includes(m) ? c.filter((x) => x !== m) : [...c, m]));
    // another selection needs its own OTP
    setSent(null); setVerified(false); setOtp(''); setError('');
  }

  async function payWithoutOtp() {
    setBusy(true);
    setError('');
    try {
      const r = await api.groupCommission.payDue(group.groupId, undefined, noOtpReason, months, amountsArg, true);
      toast.success(`${inr(r.amount)} paid to ${group.leaderName} (${r.paid} month${r.paid === 1 ? '' : 's'})`);
      onDone();
    } catch (err) {
      setError(err.errors?.otp || err.message);
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    setBusy(true);
    setError('');
    try {
      const r = await api.groupCommission.sendDueOtp(group.groupId, months, amountsArg);
      setSent(r);
      setVerified(false);
      toast.success(`OTP sent to ${r.sentTo}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function verify(e) {
    e.preventDefault();
    if (!/^\d{6}$/.test(otp)) return setError('Enter the 6-digit OTP');
    setBusy(true);
    setError('');
    try {
      await api.groupCommission.verifyDueOtp(sent.challengeId, otp);
      setVerified(true);
      toast.success('OTP verified');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function pay() {
    setBusy(true);
    setError('');
    try {
      const r = await api.groupCommission.payDue(group.groupId, sent.challengeId, undefined, months, amountsArg);
      toast.success(`${inr(r.amount)} paid to ${group.leaderName} (${r.paid} month${r.paid === 1 ? '' : 's'})`);
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title={`Pay commission — ${group.groupCode}`} onClose={onClose} busy={busy} size="lg" footer={<button className="btn" onClick={onClose} disabled={busy}>Cancel</button>}>
      <dl className="detail-list">
        <div><dt>Group</dt><dd>{group.groupCode} — {group.groupName}</dd></div>
        <div><dt>Leader</dt><dd>{group.leaderName} ({group.leaderMobile || 'no mobile number'})</dd></div>
        <div><dt>Due</dt><dd><strong>{inr(group.totalDue)}</strong> for {group.entries.length} month{group.entries.length === 1 ? '' : 's'}</dd></div>
        <div><dt>Paying now</dt><dd><strong>{inr(chosenTotal)}</strong> for {chosenEntries.length} month{chosenEntries.length === 1 ? '' : 's'}</dd></div>
      </dl>
      <div className="table-wrap" style={{ marginBottom: 12 }}>
        <table className="data-table">
          <thead><tr><th style={{ width: 36 }}><input type="checkbox" aria-label="Select all months" checked={chosen.length === group.entries.length} onChange={(e) => { setChosen(e.target.checked ? group.entries.map((x) => x.month) : []); setSent(null); setVerified(false); setOtp(''); }} /></th><th>Month</th><th className="num">Loans</th><th className="num">Per loan</th><th className="num">Commission</th></tr></thead>
          <tbody>
            {group.entries.map((e) => (
              <tr key={e.id}>
                <td><input type="checkbox" aria-label={`Pay ${monthLabel(e.month)}`} checked={chosen.includes(e.month)} disabled={busy} onChange={() => toggleMonth(e.month)} /></td>
                <td data-label="Month">
                  <strong>{monthLabel(e.month)}</strong>
                  <div className="muted small">({monthLabel(prevMonth(e.month))} Commission)</div>
                </td>
                <td data-label="Loans" className="num">{e.loans}</td>
                <td data-label="Per loan" className="num">{e.perLoan === null ? 'Mixed' : inr(e.perLoan)}</td>
                <td data-label="Commission" className="num">{chosen.includes(e.month) ? (<div><input aria-label={`Commission of ${monthLabel(e.month)}`} inputMode="decimal" value={amounts[e.month] === undefined ? String(e.amount) : amounts[e.month]} disabled={busy} onChange={(ev) => setAmount(e.month, ev.target.value.replace(/[^0-9.]/g, ''))} style={{ width: 110, textAlign: 'right' }} />{amountError(e) ? <div className="field-error small">{amountError(e)}</div> : payOf(e) < e.amount ? <div className="muted small">due {inr(e.amount)}</div> : null}</div>) : inr(e.amount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={4} className="num"><strong>Selected to pay</strong></td><td className="num"><strong>{inr(chosenTotal)}</strong></td></tr></tfoot>
        </table>
      </div>

      {adminMe && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }} role="group" aria-label="How to pay">
          <button type="button" className={`btn sm${!withoutMode ? ' primary' : ''}`} disabled={busy || !group.hasMobile} title={group.hasMobile ? '' : 'The leader has no registered mobile number'} onClick={() => { setPayMode('otp'); setError(''); }}>OTP based</button>
          <button type="button" className={`btn sm${withoutMode ? ' primary' : ''}`} disabled={busy} onClick={() => { setPayMode('none'); setError(''); }}>Without OTP</button>
        </div>
      )}
      {withoutMode ? (
        <>
          <div className="notice warn">{group.hasMobile ? 'No OTP is asked: the commission is paid at once.' : 'The group leader has no registered mobile number, so only this way is possible. No OTP is asked: the commission is paid at once.'}</div>
          <div style={{ marginTop: 10 }}>
            <FormField id="gnootp" label="Remark (optional)" error={error}>
              <input id="gnootp" value={noOtpReason} maxLength={200} onChange={(e) => { setNoOtpReason(e.target.value); setError(''); }} />
            </FormField>
            <button className="btn primary" onClick={payWithoutOtp} disabled={busy || !chosen.length || amountsBad}>{busy ? 'Paying…' : `Pay ${inr(chosenTotal)} without OTP`}</button>
          </div>
        </>
      ) : !group.hasMobile ? (
        <div className="notice warn">The group leader has no registered mobile number, so the OTP cannot be sent. An admin adds it in Group Master or pays it without the OTP.</div>
      ) : !sent ? (
        <>
          <p className="muted">An OTP goes to the group leader's registered mobile number. The commission is paid only after the leader shares it.</p>
          {error && <div className="field-error" role="alert">{error}</div>}
          <button className="btn primary" onClick={send} disabled={busy || !chosen.length || amountsBad}>{busy ? 'Sending…' : 'Send OTP'}</button>
        </>
      ) : !verified ? (
        <form onSubmit={verify} noValidate>
          <p className="muted">OTP sent to <strong>{sent.sentTo}</strong>. Valid for 5 minutes.</p>
          <div className="notice" style={{ marginBottom: 12, fontSize: '0.875rem' }}>Ask the group leader for the OTP that came on the registered mobile number. Use "Resend OTP" if it is delayed.</div>
          <FormField id="gotp" label="Enter OTP" required error={error}>
            <input id="gotp" value={otp} inputMode="numeric" maxLength={6} autoFocus autoComplete="one-time-code" onChange={(e) => { setOtp(e.target.value.replace(/\D/g, '')); setError(''); }} />
          </FormField>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn primary" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify OTP'}</button>
            <button className="btn" type="button" onClick={send} disabled={busy}>Resend OTP</button>
          </div>
        </form>
      ) : (
        <>
          <div className="notice" style={{ marginBottom: 12 }}>✓ OTP verified. Pay {inr(chosenTotal)} to {group.leaderName} now.</div>
          {error && <div className="field-error" role="alert" style={{ marginBottom: 8 }}>{error}</div>}
          <button className="btn primary" onClick={pay} disabled={busy || !chosen.length || amountsBad}>{busy ? 'Paying…' : `Pay ${inr(chosenTotal)}`}</button>
        </>
      )}
    </Modal>
  );
}

function DueTab({ canPay }) {
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pay, setPay] = useState(null);
  const q = useDebounce(search);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api.groupCommission.due({ q }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [q]);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="panel">
      <div className="toolbar">
        <input type="search" className="toolbar-search" placeholder="Search by group code, group name or leader" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search group" />
        {data && <span className="muted small">{data.total} group{data.total === 1 ? '' : 's'} with commission due · total due {inr(data.totalDue)}</span>}
      </div>
      {loading && !data ? <Spinner label="Loading…" /> : error ? <ErrorState message={error} onRetry={load} /> : !data?.items.length ? (
        <EmptyState title={q ? 'No due commission for this group' : 'No group leader commission is due'} description="Commission is due from the month after loans are paid out. Generate it under Commission → Commission Generate." />
      ) : (
        <div className={`table-wrap${loading ? ' dim' : ''}`}>
          <table className="data-table">
            <thead><tr><th>Group code</th><th>Group name</th><th>Leader</th><th>Mobile</th><th className="num">Months due</th><th className="num">Loans</th><th className="num">Due commission</th>{canPay && <th className="actions-col">Actions</th>}</tr></thead>
            <tbody>
              {data.items.map((g) => (
                <tr key={g.groupId}>
                  <td data-label="Group code"><strong>{g.groupCode}</strong></td>
                  <td data-label="Group">{g.groupName}</td>
                  <td data-label="Leader">{g.leaderName}</td>
                  <td data-label="Mobile">{g.leaderMobile || '—'}</td>
                  <td data-label="Months" className="num">
                    {g.entries.length}
                    <div className="muted small">
                      {g.entries.map((en) => {
                        const cm = prevMonth(en.month);
                        return `${en.month.slice(5)}/${en.month.slice(2, 4)} (${shortMonth(cm)}): ₹${en.amount}`;
                      }).join(' · ')}
                    </div>
                  </td>
                  <td data-label="Loans" className="num">{g.loans}{g.loanMonths && g.loanMonths !== g.loans ? <div className="muted small">{g.loanMonths} loan-mo</div> : null}</td>
                  <td data-label="Due" className="num"><strong>{inr(g.totalDue)}</strong></td>
                  {canPay && <td data-label="Actions" className="actions-col"><button className="btn sm primary" onClick={() => setPay(g)}>Pay</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pay && <PayDialog group={pay} onClose={() => setPay(null)} onDone={() => { setPay(null); load(); }} />}
    </div>
  );
}

function ReportTab() {
  const [month, setMonth] = useState(thisMonth());
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const q = useDebounce(search);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api.groupCommission.report({ month, status, q }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [month, status, q]);
  useEffect(() => {
    load();
  }, [load]);
  const t = data?.totals;

  return (
    <>
      {t && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 12 }}>
          <div className="panel" style={{ padding: 14 }}><div className="muted small">Groups</div><strong style={{ fontSize: 22 }}>{t.groups}</strong></div>
          <div className="panel" style={{ padding: 14 }}><div className="muted small">Eligible loans</div><strong style={{ fontSize: 22 }}>{t.loans}</strong></div>
          <div className="panel" style={{ padding: 14 }}><div className="muted small">Pending ({t.pendingCount})</div><strong style={{ fontSize: 22 }}>{inr(t.pendingAmount)}</strong></div>
          <div className="panel" style={{ padding: 14 }}><div className="muted small">Paid ({t.depositedCount})</div><strong style={{ fontSize: 22 }}>{inr(t.depositedAmount)}</strong></div>
        </div>
      )}
      <div className="panel">
        <div className="toolbar">
          <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="Month" />
          <input type="search" className="toolbar-search" placeholder="Search group or leader" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
            <option value="">All status</option>
            <option value="pending">Pending</option>
            <option value="deposited">Paid</option>
          </select>
        </div>
        {loading && !data ? <Spinner label="Loading report…" /> : error ? <ErrorState message={error} onRetry={load} /> : !data?.items.length ? (
          <EmptyState title={`No commission for ${monthLabel(month)}`} description="Commission appears from the month after loans are paid out, once it has been generated." />
        ) : (
          <div className={`table-wrap${loading ? ' dim' : ''}`}>
            <table className="data-table">
              <thead><tr><th>Group code</th><th>Group name</th><th>Leader</th><th>Mobile</th><th className="num">Loans</th><th className="num">Per loan</th><th className="num">Commission</th><th>Status</th></tr></thead>
              <tbody>
                {data.items.map((e) => (
                  <tr key={e.id}>
                    <td data-label="Group code"><strong>{e.groupCode}</strong></td>
                    <td data-label="Group">{e.groupName}</td>
                    <td data-label="Leader">{e.leaderName}</td>
                    <td data-label="Mobile">{e.leaderMobile}</td>
                    <td data-label="Loans" className="num">{e.loans}{e.legacySummary ? <div className="muted small">legacy</div> : null}</td>
                    <td data-label="Per loan" className="num">{e.perLoan !== null ? inr(e.perLoan) : e.legacySummary ? 'Legacy paid' : e.autoPaid ? 'Auto' : 'Mixed'}</td>
                    <td data-label="Commission" className="num"><strong>{inr(e.amount)}</strong></td>
                    <td data-label="Status">
                      <span className={`badge ${e.status === 'deposited' ? 'green' : 'grey'}`}>
                        {e.status === 'deposited' ? (e.autoPaid ? 'Auto (cutoff)' : `Paid ${e.depositedAt ? new Date(e.depositedAt).toLocaleDateString('en-IN') : ''}`) : 'Pending'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function PaidTab() {
  const [paidFrom, setPaidFrom] = useState(() => `${thisMonth()}-01`);
  const [paidTo, setPaidTo] = useState(() => todayIso());
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const q = useDebounce(search);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api.groupCommission.report({ status: 'deposited', paidFrom, paidTo, q }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [paidFrom, paidTo, q]);

  useEffect(() => {
    load();
  }, [load]);

  const items = data?.items || [];
  const t = data?.totals;

  return (
    <>
      {t && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 12 }}>
          <div className="panel" style={{ padding: 14 }}><div className="muted small">Paid groups</div><strong style={{ fontSize: 22 }}>{items.length}</strong></div>
          <div className="panel" style={{ padding: 14 }}><div className="muted small">Eligible loans</div><strong style={{ fontSize: 22 }}>{t.loans}</strong></div>
          <div className="panel" style={{ padding: 14 }}><div className="muted small">Total paid commission</div><strong style={{ fontSize: 22, color: 'var(--success, #16a34a)' }}>{inr(t.depositedAmount)}</strong></div>
        </div>
      )}
      <div className="panel">
        <div className="toolbar" style={{ flexWrap: 'wrap' }}>
          <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            Paid from
            <input type="date" value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)} aria-label="Paid from date" />
          </label>
          <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            Paid to
            <input type="date" value={paidTo} onChange={(e) => setPaidTo(e.target.value)} aria-label="Paid to date" />
          </label>
          <input type="search" className="toolbar-search" placeholder="Search group or leader" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
          <button className="btn" onClick={load}>Refresh</button>
        </div>
        {loading && !data ? <Spinner label="Loading paid commissions…" /> : error ? <ErrorState message={error} onRetry={load} /> : !items.length ? (
          <EmptyState title="No paid commissions found" description="No group leader commissions were marked as paid in this date range." />
        ) : (
          <div className={`table-wrap${loading ? ' dim' : ''}`}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Paid on</th>
                  <th>Commission month</th>
                  <th>Group code</th>
                  <th>Group</th>
                  <th>Leader</th>
                  <th>Mobile</th>
                  <th className="num">Loans</th>
                  <th className="num">Commission</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id}>
                    <td data-label="Paid on"><strong>{e.depositedAt ? new Date(e.depositedAt).toLocaleDateString('en-IN') : '—'}</strong></td>
                    <td data-label="Commission month">{monthLabel(e.month)}</td>
                    <td data-label="Group code"><strong>{e.groupCode}</strong></td>
                    <td data-label="Group">{e.groupName}</td>
                    <td data-label="Leader">{e.leaderName}</td>
                    <td data-label="Mobile">{e.leaderMobile}</td>
                    <td data-label="Loans" className="num">{e.loans}</td>
                    <td data-label="Commission" className="num"><strong>{inr(e.amount)}</strong></td>
                    <td data-label="Status"><span className="badge green">{e.autoPaid ? 'Auto (cutoff)' : 'Paid'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

export default function GroupLeaderCommission() {
  const { user } = useAuth();
  const canPay = FINANCE.includes(user?.role);
  const [tab, setTab] = useState('due');

  return (
    <>
      <PageHeader
        title="Group Leader Commission Payment"
        description="Find the group by its code, see the commission that is due and pay it. The group leader's OTP is needed to pay."
        actions={<Link to="/commission/generate" className="btn">Commission Generate</Link>}
      />
      <div className="toolbar" style={{ marginBottom: 12 }}>
        <button className={`btn${tab === 'due' ? ' primary' : ''}`} onClick={() => setTab('due')}>Due commission</button>
        <button className={`btn${tab === 'report' ? ' primary' : ''}`} onClick={() => setTab('report')}>Monthly report</button>
        <button className={`btn${tab === 'paid' ? ' primary' : ''}`} onClick={() => setTab('paid')}>Paid commission</button>
      </div>
      {tab === 'due' ? <DueTab canPay={canPay} /> : tab === 'paid' ? <PaidTab /> : <ReportTab />}
    </>
  );
}
