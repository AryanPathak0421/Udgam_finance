import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import { ErrorState, EmptyState, PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import { todayIso } from '../utils/format.js';

const fmtAmt = (n) => {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '0.00';
  return Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const inr = (n) => (n === null || n === undefined || Number.isNaN(Number(n)) ? '—' : `₹${fmtAmt(n)}`);

const dmy = (s) => {
  if (!s) return '—';
  const parts = String(s).slice(0, 10).split('-');
  if (parts.length !== 3) return String(s);
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
};

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function downloadCsv(filename, lines) {
  const content = `\uFEFF${lines.map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function CdsReports() {
  const toast = useToast();
  const [branches, setBranches] = useState([]);
  const [branch, setBranch] = useState('');
  const [from, setFrom] = useState(todayIso());
  const [to, setTo] = useState(todayIso());
  const [includeNpa, setIncludeNpa] = useState(false);

  const [summaryData, setSummaryData] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState('');
  const [summarySearch, setSummarySearch] = useState('');

  const [selectedGroupCode, setSelectedGroupCode] = useState('');
  const [detailData, setDetailData] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  useEffect(() => {
    api.groups.branchOptions().then((r) => {
      const items = r.items || [];
      setBranches(items);
      if (items.length === 1) setBranch(items[0].id);
    }).catch(() => setBranches([]));
  }, []);

  const branchLabel = useMemo(() => {
    if (!branch) return 'All branches';
    const b = branches.find((x) => x.id === branch);
    return b ? `${b.code} — ${b.name}` : 'Selected branch';
  }, [branch, branches]);

  async function loadSummary(e) {
    if (e?.preventDefault) e.preventDefault();
    if (from && to && to < from) {
      toast.error('To Date cannot be earlier than From Date');
      return;
    }
    setSelectedGroupCode('');
    setDetailData(null);
    setDetailError('');
    setSummaryLoading(true);
    setSummaryError('');
    try {
      const res = await api.reports.cdsSummary({
        branch: branch || undefined,
        from,
        to,
        includeNpa: includeNpa ? '1' : undefined,
      });
      setSummaryData(res);
    } catch (err) {
      setSummaryError(err.message || 'Failed to load CDS report');
      toast.error(err.message || 'Failed to load CDS report');
    } finally {
      setSummaryLoading(false);
    }
  }

  async function loadGroupDetail(groupCode, branchOverride, includeNpaOverride) {
    const code = String(groupCode || '').trim().toUpperCase();
    if (!code) return;
    setSelectedGroupCode(code);
    setDetailLoading(true);
    setDetailError('');
    try {
      const bParam = branchOverride !== undefined ? branchOverride : branch;
      const npaFlag = includeNpaOverride !== undefined ? includeNpaOverride : includeNpa;
      const res = await api.reports.cdsGroup({
        groupCode: code,
        branch: bParam || undefined,
        from,
        to,
        includeNpa: npaFlag ? '1' : undefined,
      });
      setDetailData(res);
    } catch (err) {
      setDetailError(err.message || 'Failed to load group member detail');
      toast.error(err.message || 'Failed to load group member detail');
    } finally {
      setDetailLoading(false);
    }
  }

  function handleShowReport(e) {
    if (e?.preventDefault) e.preventDefault();
    if (selectedGroupCode) {
      loadGroupDetail(selectedGroupCode);
    } else {
      loadSummary();
    }
  }

  function backToSummary() {
    setSelectedGroupCode('');
    setDetailData(null);
    setDetailError('');
    if (!summaryData) loadSummary();
  }

  const filteredSummaryRows = useMemo(() => {
    const rows = summaryData?.rows || [];
    const q = summarySearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      [r.centerName, r.groupCode, r.staffName, r.staffCode, r.branchCode]
        .some((v) => String(v || '').toLowerCase().includes(q))
    );
  }, [summaryData, summarySearch]);

  const filteredSummaryTotals = useMemo(() => ({
    totalMember: filteredSummaryRows.reduce((s, r) => s + (r.totalMember || 0), 0),
    totalCollection: filteredSummaryRows.reduce((s, r) => s + (r.totalCollection || 0), 0),
    todayReceiveAmt: filteredSummaryRows.reduce((s, r) => s + (r.todayReceiveAmt || 0), 0),
    todayDue: filteredSummaryRows.reduce((s, r) => s + (r.todayDue || 0), 0),
    dueMember: filteredSummaryRows.reduce((s, r) => s + (r.dueMember || 0), 0),
  }), [filteredSummaryRows]);

  async function handlePrintPdf() {
    let companyName = 'Udgam Microfinance';
    try {
      const lh = await api.hr.letterhead();
      if (lh?.company?.name) companyName = lh.company.name;
    } catch { /* fallback to default header */ }

    const w = window.open('', '_blank', 'width=1280,height=900');
    if (!w) {
      toast.error('Allow pop-ups to print or save PDF');
      return;
    }

    if (selectedGroupCode && detailData) {
      const g = detailData.group;
      const rows = detailData.rows || [];
      const t = detailData.totals || {};
      const cdsDateStr = g.fromDate === g.toDate ? dmy(g.cdsDate) : `${dmy(g.fromDate)} - ${dmy(g.toDate)}`;

      w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>CDS Member Detail - ${esc(g.groupCode)}</title>
      <style>
        @page { size: A3 landscape; margin: 8mm; }
        * { box-sizing: border-box; }
        body { font-family: Arial, Helvetica, sans-serif; color: #1f2937; font-size: 9.5px; margin: 0; }
        h1 { font-size: 14px; margin: 0 0 4px; color: #0b5d57; }
        .meta { background: #eef6f6; border: 1px solid #cfe6e6; padding: 7px 10px; margin: 6px 0 8px; display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px 14px; font-size: 10px; }
        .meta b { color: #164e4e; }
        .red { color: #b42318; font-weight: 700; }
        .green { color: #14532d; font-weight: 700; }
        .sec { font-weight: 700; color: #0b5d57; font-size: 11px; margin: 6px 0 4px; text-transform: uppercase; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #cbd5e1; padding: 4px 5px; text-align: left; vertical-align: middle; }
        th { background: #e9eef0; color: #1f2937; font-size: 8.5px; text-transform: uppercase; }
        .n { text-align: right; white-space: nowrap; }
        .sign { min-width: 90px; height: 24px; }
        tfoot td { font-weight: 700; background: #f3f5f6; border-top: 2px solid #94a3b8; }
        thead { display: table-header-group; }
        tr { page-break-inside: avoid; }
      </style></head><body>
        <h1>${esc(companyName)} — Center Wise Branch Collection &amp; CDS Report</h1>
        <div class="meta">
          <div><b>Collector Name:</b> ${esc(g.collectorName)}</div>
          <div><b>Group Name / Code:</b> ${esc(g.groupName)} / ${esc(g.groupCode)}</div>
          <div><b>NPA Amount / Member:</b> <span class="red">${esc(inr(g.npaAmountMember))}</span></div>
          <div><b>CDS Date:</b> ${esc(cdsDateStr)} &nbsp; <b>Day:</b> <span class="green">${esc(g.day)}</span></div>
          <div><b>Loan Claim:</b> ${esc(g.loanClaim)}</div>
          <div><b>Total Member:</b> ${esc(g.totalMember)}</div>
          <div><b>Total Outstanding:</b> <span class="red">${esc(inr(g.totalOutstanding))}</span></div>
          <div><b>Branch:</b> ${esc(g.branchCode || branchLabel)}</div>
        </div>
        <div class="sec">Member Collection Detail</div>
        <table>
          <thead><tr>
            <th>SR No</th><th>Member Code</th><th>Member Name</th><th>Husband Name</th><th>Mobile</th>
            <th>Loan Scheme</th><th class="n">Loan Amount</th><th>Disb Date</th><th>Loan ID</th>
            <th class="n">Total Collection</th><th class="n">Today Receive</th>
            <th class="n">Due Amount</th><th class="n">EMI Paid</th><th class="n">EMI Due</th>
            <th class="n">Advance</th><th class="n">Pay No</th><th class="n">Paid Pay No</th>
            <th class="n">Due No</th><th class="n">EMI</th><th class="sign">Signature</th>
          </tr></thead>
          <tbody>
            ${rows.map((r) => `<tr>
              <td class="n">${esc(r.srNo)}</td>
              <td>${esc(r.memberCode)}</td>
              <td>${esc(r.memberName)}</td>
              <td>${esc(r.husbandName)}</td>
              <td>${esc(r.mobileNumber)}</td>
              <td>${esc(r.loanScheme)}</td>
              <td class="n">${esc(fmtAmt(r.loanAmount))}</td>
              <td>${esc(dmy(r.disbursementDate))}</td>
              <td>${esc(r.loanId)}</td>
              <td class="n">${esc(fmtAmt(r.collectible))}</td>
              <td class="n">${esc(fmtAmt(r.periodPaid))}</td>
              <td class="n ${r.dueAmount > 0 ? 'red' : ''}">${esc(fmtAmt(r.dueAmount))}</td>
              <td class="n">${esc(fmtAmt(r.emiPaid))}</td>
              <td class="n ${r.emiDue > 0 ? 'red' : ''}">${esc(fmtAmt(r.emiDue))}</td>
              <td class="n">${esc(fmtAmt(r.advance))}</td>
              <td class="n">${esc(r.payNo)}</td>
              <td class="n">${esc(r.paidPayNo)}</td>
              <td class="n ${r.dueNo > 0 ? 'red' : ''}">${esc(r.dueNo)}</td>
              <td class="n">${esc(fmtAmt(r.emi))}</td>
              <td class="sign"></td>
            </tr>`).join('')}
          </tbody>
          <tfoot><tr>
            <td colspan="6">Total (${rows.length})</td>
            <td class="n">${esc(fmtAmt(t.loanAmount))}</td>
            <td colspan="2"></td>
            <td class="n">${esc(fmtAmt(t.totalCollection))}</td>
            <td class="n">${esc(fmtAmt(t.todayReceiveAmt))}</td>
            <td class="n red">${esc(fmtAmt(t.dueAmount))}</td>
            <td class="n">${esc(fmtAmt(t.emiPaid))}</td>
            <td class="n red">${esc(fmtAmt(t.emiDue))}</td>
            <td class="n">${esc(fmtAmt(t.advance))}</td>
            <td colspan="3"></td>
            <td class="n">${esc(fmtAmt(t.emi))}</td>
            <td></td>
          </tr></tfoot>
        </table>
        <script>window.onload=function(){window.print();}</script>
      </body></html>`);
      w.document.close();
      return;
    }

    if (summaryData) {
      const effFrom = summaryData.from || from;
      const effTo = summaryData.to || to;
      const periodStr = effFrom === effTo ? dmy(effFrom) : `${dmy(effFrom)} – ${dmy(effTo)}`;
      w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Center Wise Branch Collection & CDS Report</title>
      <style>
        @page { size: A4 landscape; margin: 10mm; }
        * { box-sizing: border-box; }
        body { font-family: Arial, Helvetica, sans-serif; color: #1f2937; font-size: 10px; margin: 0; }
        h1 { font-size: 14px; margin: 0 0 3px; color: #0b5d57; }
        .sub { margin: 0 0 8px; color: #4b5563; font-size: 10px; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #cbd5e1; padding: 4px 6px; text-align: left; }
        th { background: #e9eef0; color: #1f2937; font-size: 9px; text-transform: uppercase; }
        .n { text-align: right; white-space: nowrap; }
        tfoot td { font-weight: 700; background: #f3f5f6; border-top: 2px solid #94a3b8; }
        thead { display: table-header-group; }
        tr { page-break-inside: avoid; }
      </style></head><body>
        <h1>${esc(companyName)} — Center Wise Branch Collection &amp; CDS Report</h1>
        <div class="sub">Branch: ${esc(branchLabel)} · Date: ${esc(periodStr)} · ${filteredSummaryRows.length} center${filteredSummaryRows.length === 1 ? '' : 's'}</div>
        <table>
          <thead><tr>
            <th>SR No</th><th>Center Name</th><th>Group Code</th><th>Staff Name</th>
            <th class="n">Total Member</th><th class="n">Total Collection</th>
            <th class="n">Today Receive Amt</th><th class="n">Today Due</th><th class="n">Due Member</th>
          </tr></thead>
          <tbody>
            ${filteredSummaryRows.map((r, idx) => `<tr>
              <td class="n">${idx + 1}</td>
              <td>${esc(r.centerName)}</td>
              <td>${esc(r.groupCode)}</td>
              <td>${esc(r.staffName)}</td>
              <td class="n">${esc(r.totalMember)}</td>
              <td class="n">${esc(fmtAmt(r.totalCollection))}</td>
              <td class="n">${esc(fmtAmt(r.todayReceiveAmt))}</td>
              <td class="n">${esc(fmtAmt(r.todayDue))}</td>
              <td class="n">${esc(r.dueMember)}</td>
            </tr>`).join('')}
          </tbody>
          <tfoot><tr>
            <td colspan="4">Total (${filteredSummaryRows.length} centers)</td>
            <td class="n">${esc(filteredSummaryTotals.totalMember)}</td>
            <td class="n">${esc(fmtAmt(filteredSummaryTotals.totalCollection))}</td>
            <td class="n">${esc(fmtAmt(filteredSummaryTotals.todayReceiveAmt))}</td>
            <td class="n">${esc(fmtAmt(filteredSummaryTotals.todayDue))}</td>
            <td class="n">${esc(filteredSummaryTotals.dueMember)}</td>
          </tr></tfoot>
        </table>
        <script>window.onload=function(){window.print();}</script>
      </body></html>`);
      w.document.close();
    }
  }

  function handleExportExcel() {
    if (selectedGroupCode && detailData) {
      const g = detailData.group;
      const rows = detailData.rows || [];
      const t = detailData.totals || {};
      const cdsDateStr = g.fromDate === g.toDate ? dmy(g.cdsDate) : `${dmy(g.fromDate)} - ${dmy(g.toDate)}`;
      const lines = [
        ['CENTER WISE BRANCH COLLECTION & CDS REPORT - MEMBER COLLECTION DETAIL'],
        ['COLLECTOR NAME', g.collectorName, 'GROUP NAME / GROUP CODE', `${g.groupName} / ${g.groupCode}`, 'NPA AMOUNT / MEMBER', fmtAmt(g.npaAmountMember), 'CDS DATE', cdsDateStr, 'DAY', g.day],
        ['LOAN CLAIM', g.loanClaim, 'TOTAL MEMBER', g.totalMember, 'TOTAL OUTSTANDING', fmtAmt(g.totalOutstanding)],
        [],
        ['SR NO', 'MEMBER CODE', 'MEMBER NAME', 'HUSBAND NAME', 'MOBILE NUMBER', 'LOAN SCHEME', 'LOAN AMOUNT', 'DISBURSEMENT DATE', 'LOAN ID', 'TOTAL COLLECTION', 'TODAY RECEIVE AMT', 'DUE AMOUNT', 'EMI PAID', 'EMI DUE', 'ADVANCE', 'PAY NO', 'PAID PAY NO', 'DUE NO', 'EMI', 'SIGNATURE'],
        ...rows.map((r) => [
          r.srNo, r.memberCode, r.memberName, r.husbandName, r.mobileNumber, r.loanScheme,
          fmtAmt(r.loanAmount), dmy(r.disbursementDate), r.loanId, fmtAmt(r.collectible), fmtAmt(r.periodPaid), fmtAmt(r.dueAmount),
          fmtAmt(r.emiPaid), fmtAmt(r.emiDue), fmtAmt(r.advance), r.payNo, r.paidPayNo, r.dueNo, fmtAmt(r.emi), '',
        ]),
        ['TOTAL', '', '', '', '', '', fmtAmt(t.loanAmount), '', '', fmtAmt(t.totalCollection), fmtAmt(t.todayReceiveAmt), fmtAmt(t.dueAmount), fmtAmt(t.emiPaid), fmtAmt(t.emiDue), fmtAmt(t.advance), '', '', '', fmtAmt(t.emi), ''],
      ];
      downloadCsv(`CDS_Member_Detail_${g.groupCode}_${g.fromDate || from}_to_${g.toDate || to}.csv`, lines);
      return;
    }

    if (summaryData) {
      const effFrom = summaryData.from || from;
      const effTo = summaryData.to || to;
      const lines = [
        ['CENTER WISE BRANCH COLLECTION & CDS REPORT'],
        ['Branch', branchLabel, 'From Date', dmy(effFrom), 'To Date', dmy(effTo)],
        [],
        ['SR NO', 'CENTER NAME', 'GROUP CODE', 'STAFF NAME', 'TOTAL MEMBER', 'TOTAL COLLECTION', 'TODAY RECEIVE AMT', 'TODAY DUE', 'DUE MEMBER'],
        ...filteredSummaryRows.map((r, idx) => [
          idx + 1, r.centerName, r.groupCode, r.staffName, r.totalMember,
          fmtAmt(r.totalCollection), fmtAmt(r.todayReceiveAmt), fmtAmt(r.todayDue), r.dueMember,
        ]),
        ['TOTAL', '', '', '', filteredSummaryTotals.totalMember, fmtAmt(filteredSummaryTotals.totalCollection), fmtAmt(filteredSummaryTotals.todayReceiveAmt), fmtAmt(filteredSummaryTotals.todayDue), filteredSummaryTotals.dueMember],
      ];
      downloadCsv(`CDS_Center_Wise_Report_${effFrom}_to_${effTo}.csv`, lines);
    }
  }

  const hasResult = selectedGroupCode ? Boolean(detailData) : Boolean(summaryData);

  return (
    <>
      <PageHeader
        title="Center Wise Branch Collection & CDS Report"
        description="Center-wise branch collection summary with member collection detail, due breakdown, PDF print and Excel export."
      />

      <div className="panel">
        <form className="toolbar" onSubmit={handleShowReport} style={{ alignItems: 'center' }}>
          <select
            value={branch}
            aria-label="Branch"
            onChange={(e) => {
              setBranch(e.target.value);
              setSummaryData(null);
              setSummaryError('');
              if (selectedGroupCode) {
                setSelectedGroupCode('');
                setDetailData(null);
              }
            }}
          >
            {branches.length !== 1 && <option value="">All branches</option>}
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code}{b.name ? ` — ${b.name}` : ''}
              </option>
            ))}
          </select>

          <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0 }}>
            From <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
          </label>

          <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0 }}>
            To <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          </label>

          <label className="small" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer', whiteSpace: 'nowrap' }}>
            <input
              type="checkbox"
              checked={includeNpa}
              onChange={(e) => setIncludeNpa(e.target.checked)}
              style={{ width: 'auto', minWidth: 0, padding: 0, margin: 0 }}
            />
            Include NPA
          </label>

          <button type="submit" className="btn primary" disabled={summaryLoading || detailLoading}>
            {(summaryLoading || detailLoading) ? 'Loading…' : 'Show Report'}
          </button>

          {hasResult && (
            <>
              <button type="button" className="btn" onClick={handlePrintPdf}>
                Print / PDF
              </button>
              <button type="button" className="btn" onClick={handleExportExcel}>
                Excel
              </button>
            </>
          )}

          {selectedGroupCode && (
            <button type="button" className="btn" onClick={backToSummary}>
              ← Back to Summary
            </button>
          )}
        </form>

        {selectedGroupCode ? (
          detailLoading ? (
            <Spinner label={`Loading member detail for ${selectedGroupCode}…`} />
          ) : detailError ? (
            <ErrorState message={detailError} onRetry={() => loadGroupDetail(selectedGroupCode)} />
          ) : detailData ? (
            <>
              {detailData.excludedNpaCount > 0 && (
                <div className="notice" style={{ marginBottom: 12 }}>
                  <strong>{detailData.excludedNpaCount}</strong> NPA member loan{detailData.excludedNpaCount === 1 ? '' : 's'} (Due: {inr(detailData.excludedNpaDue)}) excluded by default. Tick <strong>Include NPA</strong> above and click Show Report if you want them included.
                </div>
              )}
              <div
                className="notice"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                  gap: '10px 20px',
                  marginBottom: 16,
                }}
              >
                <div>
                  <div className="muted small">Collector Name</div>
                  <strong>{detailData.group.collectorName}</strong>
                </div>
                <div>
                  <div className="muted small">Group Name / Group Code</div>
                  <strong>{detailData.group.groupName} / {detailData.group.groupCode}</strong>
                </div>
                <div>
                  <div className="muted small">NPA Amount / Member</div>
                  <strong style={{ color: 'var(--danger)' }}>{inr(detailData.group.npaAmountMember)}</strong>
                </div>
                <div>
                  <div className="muted small">CDS Date</div>
                  <strong>
                    {detailData.group.fromDate === detailData.group.toDate
                      ? dmy(detailData.group.cdsDate)
                      : `${dmy(detailData.group.fromDate)} – ${dmy(detailData.group.toDate)}`}
                  </strong>
                </div>
                <div>
                  <div className="muted small">Day</div>
                  <strong style={{ color: '#14532d' }}>{detailData.group.day}</strong>
                </div>
                <div>
                  <div className="muted small">Loan Claim</div>
                  <strong>{detailData.group.loanClaim}</strong>
                </div>
                <div>
                  <div className="muted small">Total Member</div>
                  <strong>{detailData.group.totalMember}</strong>
                </div>
                <div>
                  <div className="muted small">Total Collection</div>
                  <strong>{inr(detailData.totals?.totalCollection)}</strong>
                </div>
                <div>
                  <div className="muted small">Today Receive Amt</div>
                  <strong>{inr(detailData.totals?.todayReceiveAmt)}</strong>
                </div>
                <div>
                  <div className="muted small">Today Due</div>
                  <strong style={(detailData.totals?.todayDue || 0) > 0 ? { color: 'var(--danger)' } : undefined}>{inr(detailData.totals?.todayDue)}</strong>
                </div>
                <div>
                  <div className="muted small">Due Member</div>
                  <strong style={detailData.group.dueMember > 0 ? { color: 'var(--danger)' } : undefined}>{detailData.group.dueMember ?? 0}</strong>
                </div>
                <div>
                  <div className="muted small">Total Outstanding</div>
                  <strong style={{ color: 'var(--danger)' }}>{inr(detailData.group.totalOutstanding)}</strong>
                </div>
              </div>

              <h3 className="section-title">Member Collection Detail</h3>

              {detailData.rows.length === 0 ? (
                <EmptyState title="No active member loans" description="No active loans found for this group in the selected period." />
              ) : (
                <div className="table-wrap">
                  <table className="data-table compact grid-table">
                    <thead>
                      <tr>
                        <th className="num">SR No</th>
                        <th>Member Code</th>
                        <th>Member Name</th>
                        <th>Husband Name</th>
                        <th>Mobile</th>
                        <th>Loan Scheme</th>
                        <th className="num">Loan Amount</th>
                        <th>Disbursement Date</th>
                        <th>Loan ID</th>
                        <th className="num">Total Collection</th>
                        <th className="num">Today Receive Amt</th>
                        <th className="num">Due Amount</th>
                        <th className="num">EMI Paid</th>
                        <th className="num">EMI Due</th>
                        <th className="num">Advance</th>
                        <th className="num">Pay No</th>
                        <th className="num">Paid Pay No</th>
                        <th className="num">Due No</th>
                        <th className="num">EMI</th>
                        <th style={{ minWidth: 100 }}>Signature</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detailData.rows.map((r) => (
                        <tr key={`${r.loanId}-${r.memberCode}`}>
                          <td className="num" data-label="SR No">{r.srNo}</td>
                          <td data-label="Member Code"><strong>{r.memberCode}</strong></td>
                          <td data-label="Member Name">{r.memberName}</td>
                          <td data-label="Husband Name">{r.husbandName}</td>
                          <td data-label="Mobile">{r.mobileNumber}</td>
                          <td data-label="Loan Scheme">{r.loanScheme}</td>
                          <td className="num" data-label="Loan Amount">{fmtAmt(r.loanAmount)}</td>
                          <td data-label="Disbursement Date">{dmy(r.disbursementDate)}</td>
                          <td data-label="Loan ID"><strong>{r.loanId}</strong></td>
                          <td className="num" data-label="Total Collection">{fmtAmt(r.collectible)}</td>
                          <td className="num" data-label="Today Receive Amt">{fmtAmt(r.periodPaid)}</td>
                          <td className="num" data-label="Due Amount" style={r.dueAmount > 0 ? { color: 'var(--danger)', fontWeight: 700 } : undefined}>
                            {fmtAmt(r.dueAmount)}
                          </td>
                          <td className="num" data-label="EMI Paid">{fmtAmt(r.emiPaid)}</td>
                          <td className="num" data-label="EMI Due" style={r.emiDue > 0 ? { color: 'var(--danger)', fontWeight: 700 } : undefined}>
                            {fmtAmt(r.emiDue)}
                          </td>
                          <td className="num" data-label="Advance">{fmtAmt(r.advance)}</td>
                          <td className="num" data-label="Pay No">{r.payNo}</td>
                          <td className="num" data-label="Paid Pay No">{r.paidPayNo}</td>
                          <td className="num" data-label="Due No" style={r.dueNo > 0 ? { color: 'var(--danger)', fontWeight: 700 } : undefined}>
                            {r.dueNo}
                          </td>
                          <td className="num" data-label="EMI">{fmtAmt(r.emi)}</td>
                          <td data-label="Signature" />
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={6}><strong>Total ({detailData.rows.length})</strong></td>
                        <td className="num"><strong>{fmtAmt(detailData.totals.loanAmount)}</strong></td>
                        <td colSpan={2} />
                        <td className="num"><strong>{fmtAmt(detailData.totals.totalCollection)}</strong></td>
                        <td className="num"><strong>{fmtAmt(detailData.totals.todayReceiveAmt)}</strong></td>
                        <td className="num" style={{ color: 'var(--danger)' }}><strong>{fmtAmt(detailData.totals.dueAmount)}</strong></td>
                        <td className="num"><strong>{fmtAmt(detailData.totals.emiPaid)}</strong></td>
                        <td className="num" style={{ color: 'var(--danger)' }}><strong>{fmtAmt(detailData.totals.emiDue)}</strong></td>
                        <td className="num"><strong>{fmtAmt(detailData.totals.advance)}</strong></td>
                        <td colSpan={3} />
                        <td className="num"><strong>{fmtAmt(detailData.totals.emi)}</strong></td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </>
          ) : null
        ) : summaryLoading ? (
          <Spinner label="Loading Center Wise CDS Report…" />
        ) : summaryError ? (
          <ErrorState message={summaryError} onRetry={loadSummary} />
        ) : summaryData ? (
          <>
            {summaryData.excludedNpaCount > 0 && (
              <div className="notice" style={{ marginBottom: 12 }}>
                <strong>{summaryData.excludedNpaCount}</strong> NPA loan{summaryData.excludedNpaCount === 1 ? '' : 's'} (Due: {inr(summaryData.excludedNpaDue)}{summaryData.excludedNpaReceive > 0 ? `, Paid in period: ${inr(summaryData.excludedNpaReceive)}` : ''}) excluded by default to match regular collections. Tick <strong>Include NPA</strong> above and click Show Report to include them.
              </div>
            )}
            {summaryData.pendingAppCount > 0 && (
              <div className="notice" style={{ marginBottom: 12 }}>
                <strong>{summaryData.pendingAppCount}</strong> App EMI collection{summaryData.pendingAppCount === 1 ? '' : 's'} ({inr(summaryData.pendingAppAmount)}) in this period {summaryData.pendingAppCount === 1 ? 'is' : 'are'} still pending Admin approval and will appear in Today Receive Amt once approved.
              </div>
            )}
            <div className="toolbar" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 14 }}>
                <span>Centers <strong>{filteredSummaryRows.length}</strong></span>
                <span>Total Member <strong>{filteredSummaryTotals.totalMember}</strong></span>
                <span>Total Collection <strong>{inr(filteredSummaryTotals.totalCollection)}</strong></span>
                <span>Today Receive Amt <strong>{inr(filteredSummaryTotals.todayReceiveAmt)}</strong></span>
                <span>Today Due <strong style={filteredSummaryTotals.todayDue > 0 ? { color: 'var(--danger)' } : undefined}>{inr(filteredSummaryTotals.todayDue)}</strong></span>
                <span>Due Member <strong>{filteredSummaryTotals.dueMember}</strong></span>
              </div>
              <input
                type="search"
                placeholder="Search center, group code, staff…"
                value={summarySearch}
                onChange={(e) => setSummarySearch(e.target.value)}
                aria-label="Search centers"
                style={{ minWidth: 220 }}
              />
            </div>

            {filteredSummaryRows.length === 0 ? (
              <EmptyState title="No centers found" description="No groups or active collections matched your filter criteria." />
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>View Members</th>
                      <th className="num">SR No</th>
                      <th>Center Name</th>
                      <th>Group Code</th>
                      <th>Staff Name</th>
                      <th className="num">Total Member</th>
                      <th className="num">Total Collection</th>
                      <th className="num">Today Receive Amt</th>
                      <th className="num">Today Due</th>
                      <th className="num">Due Member</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSummaryRows.map((r, idx) => (
                      <tr key={`${r.branchId || ''}-${r.groupCode}`}>
                        <td data-label="View Members">
                          <button type="button" className="btn sm primary" onClick={() => loadGroupDetail(r.groupCode, branch || r.branchId)}>
                            View
                          </button>
                        </td>
                        <td className="num" data-label="SR No">{idx + 1}</td>
                        <td data-label="Center Name"><strong>{r.centerName}</strong></td>
                        <td data-label="Group Code">{r.groupCode}</td>
                        <td data-label="Staff Name">{r.staffName}</td>
                        <td className="num" data-label="Total Member">{r.totalMember}</td>
                        <td className="num" data-label="Total Collection">{fmtAmt(r.totalCollection)}</td>
                        <td className="num" data-label="Today Receive Amt">{fmtAmt(r.todayReceiveAmt)}</td>
                        <td className="num" data-label="Today Due" style={r.todayDue > 0 ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>
                          {fmtAmt(r.todayDue)}
                        </td>
                        <td className="num" data-label="Due Member">{r.dueMember}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={5}><strong>Total ({filteredSummaryRows.length} centers)</strong></td>
                      <td className="num"><strong>{filteredSummaryTotals.totalMember}</strong></td>
                      <td className="num"><strong>{fmtAmt(filteredSummaryTotals.totalCollection)}</strong></td>
                      <td className="num"><strong>{fmtAmt(filteredSummaryTotals.todayReceiveAmt)}</strong></td>
                      <td className="num" style={filteredSummaryTotals.todayDue > 0 ? { color: 'var(--danger)' } : undefined}>
                        <strong>{fmtAmt(filteredSummaryTotals.todayDue)}</strong>
                      </td>
                      <td className="num"><strong>{filteredSummaryTotals.dueMember}</strong></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </>
        ) : (
          <EmptyState
            title="Select Branch and Dates"
            description="Choose Branch, From Date, and To Date above, then click Show Report to view the Center Wise Branch Collection & CDS Report."
          />
        )}
      </div>
    </>
  );
}
