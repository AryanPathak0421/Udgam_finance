import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import { ErrorState, EmptyState, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import { todayIso } from '../utils/format.js';

const fmtAmt = (n) => {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '0.00';
  return Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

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
    if (!branch) return 'All Branches';
    const b = branches.find((x) => x.id === branch);
    return b ? `${b.code} — ${b.name}` : 'Selected Branch';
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
      const res = await api.reports.cdsSummary({ branch: branch || undefined, from, to });
      setSummaryData(res);
    } catch (err) {
      setSummaryError(err.message || 'Failed to load CDS report');
      toast.error(err.message || 'Failed to load CDS report');
    } finally {
      setSummaryLoading(false);
    }
  }

  async function loadGroupDetail(groupCode, branchOverride) {
    const code = String(groupCode || '').trim().toUpperCase();
    if (!code) return;
    setSelectedGroupCode(code);
    setDetailLoading(true);
    setDetailError('');
    try {
      const bParam = branchOverride !== undefined ? branchOverride : branch;
      const res = await api.reports.cdsGroup({
        groupCode: code,
        branch: bParam || undefined,
        from,
        to,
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
    let companyName = 'UDGAM MICROFINANCE';
    try {
      const lh = await api.hr.letterhead();
      if (lh?.company?.name) companyName = lh.company.name;
    } catch { /* fallback to default header */ }

    const w = window.open('', '_blank', 'width=1280,height=900');
    if (!w) {
      toast.error('Please allow pop-ups to print or save PDF');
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
        body { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 9.5px; margin: 0; }
        .hdr { background: #3358a8; color: #fff; padding: 6px 10px; font-weight: 700; font-size: 13px; letter-spacing: 0.3px; }
        .meta { background: #dff4fb; border: 1px solid #9bd7ec; padding: 8px 10px; margin: 6px 0; display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px 14px; font-size: 10px; }
        .meta b { color: #0f172a; }
        .red { color: #dc2626; font-weight: 700; }
        .green { color: #16a34a; font-weight: 700; }
        .sec { font-weight: 700; color: #3358a8; font-size: 11px; margin: 6px 0 4px; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #8ab4cc; padding: 4px 5px; text-align: left; vertical-align: middle; }
        th { background: #3358a8; color: #fff; font-size: 8.5px; text-transform: uppercase; }
        tr:nth-child(even) td { background: #f2fbfe; }
        .n { text-align: right; white-space: nowrap; }
        .sign { min-width: 90px; height: 24px; }
        tfoot td { font-weight: 700; background: #dcebfa; border-top: 2px solid #3358a8; }
        thead { display: table-header-group; }
        tr { page-break-inside: avoid; }
      </style></head><body>
        <div class="hdr">${esc(companyName)} — CENTER WISE BRANCH COLLECTION &amp; CDS REPORT</div>
        <div class="meta">
          <div><b>COLLECTOR NAME:</b> ${esc(g.collectorName)}</div>
          <div><b>GROUP NAME / CODE:</b> ${esc(g.groupName)} / ${esc(g.groupCode)}</div>
          <div><b>NPA AMOUNT / MEMBER:</b> <span class="red">${esc(fmtAmt(g.npaAmountMember))}</span></div>
          <div><b>CDS DATE:</b> ${esc(cdsDateStr)} &nbsp; <b>DAY:</b> <span class="green">${esc(g.day)}</span></div>
          <div><b>LOAN CLAIM:</b> ${esc(g.loanClaim)}</div>
          <div><b>TOTAL MEMBER:</b> ${esc(g.totalMember)}</div>
          <div><b>TOTAL OUTSTANDING:</b> <span class="red">${esc(fmtAmt(g.totalOutstanding))}</span></div>
          <div><b>BRANCH:</b> ${esc(g.branchCode || branchLabel)}</div>
        </div>
        <div class="sec">MEMBER COLLECTION DETAIL</div>
        <table>
          <thead><tr>
            <th>SR NO</th><th>MEMBER CODE</th><th>MEMBER NAME</th><th>HUSBAND NAME</th><th>MOBILE NUMBER</th>
            <th>LOAN SCHEME</th><th class="n">LOAN AMOUNT</th><th>DISB DATE</th><th>LOAN ID</th>
            <th class="n">DUE AMOUNT</th><th class="n">EMI PAID</th><th class="n">EMI DUE</th>
            <th class="n">ADVANCE</th><th class="n">PAY NO</th><th class="n">PAID PAY NO</th>
            <th class="n">DUE NO</th><th class="n">EMI</th><th class="sign">SIGNATURE</th>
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
            <td colspan="6">TOTAL (${rows.length})</td>
            <td class="n">${esc(fmtAmt(t.loanAmount))}</td>
            <td colspan="2"></td>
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
      const periodStr = effFrom === effTo ? dmy(effFrom) : `${dmy(effFrom)} to ${dmy(effTo)}`;
      w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Center Wise Branch Collection & CDS Report</title>
      <style>
        @page { size: A4 landscape; margin: 10mm; }
        * { box-sizing: border-box; }
        body { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 10px; margin: 0; }
        .hdr { background: #3358a8; color: #fff; padding: 7px 10px; font-weight: 700; font-size: 13px; }
        .sub { margin: 6px 0 8px; color: #334155; font-size: 10.5px; font-weight: 600; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #8ab4cc; padding: 4px 6px; text-align: left; }
        th { background: #3358a8; color: #fff; font-size: 9px; text-transform: uppercase; }
        tr:nth-child(even) td { background: #f2fbfe; }
        .n { text-align: right; white-space: nowrap; }
        tfoot td { font-weight: 700; background: #dcebfa; border-top: 2px solid #3358a8; }
        thead { display: table-header-group; }
        tr { page-break-inside: avoid; }
      </style></head><body>
        <div class="hdr">${esc(companyName)} — CENTER WISE BRANCH COLLECTION &amp; CDS REPORT</div>
        <div class="sub">Branch: ${esc(branchLabel)} &nbsp;|&nbsp; Date: ${esc(periodStr)} &nbsp;|&nbsp; Total Centers: ${filteredSummaryRows.length}</div>
        <table>
          <thead><tr>
            <th>SR NO</th><th>CENTER NAME</th><th>GROUP CODE</th><th>STAFF NAME</th>
            <th class="n">TOTAL MEMBER</th><th class="n">TOTAL COLLECTION</th>
            <th class="n">TODAY RECEIVE AMT</th><th class="n">TODAY DUE</th><th class="n">DUE MEMBER</th>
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
            <td colspan="4">TOTAL (${filteredSummaryRows.length} Centers)</td>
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
        ['SR NO', 'MEMBER CODE', 'MEMBER NAME', 'HUSBAND NAME', 'MOBILE NUMBER', 'LOAN SCHEME', 'LOAN AMOUNT', 'DISBURSEMENT DATE', 'LOAN ID', 'DUE AMOUNT', 'EMI PAID', 'EMI DUE', 'ADVANCE', 'PAY NO', 'PAID PAY NO', 'DUE NO', 'EMI', 'SIGNATURE'],
        ...rows.map((r) => [
          r.srNo, r.memberCode, r.memberName, r.husbandName, r.mobileNumber, r.loanScheme,
          fmtAmt(r.loanAmount), dmy(r.disbursementDate), r.loanId, fmtAmt(r.dueAmount),
          fmtAmt(r.emiPaid), fmtAmt(r.emiDue), fmtAmt(r.advance), r.payNo, r.paidPayNo, r.dueNo, fmtAmt(r.emi), '',
        ]),
        ['TOTAL', '', '', '', '', '', fmtAmt(t.loanAmount), '', '', fmtAmt(t.dueAmount), fmtAmt(t.emiPaid), fmtAmt(t.emiDue), fmtAmt(t.advance), '', '', '', fmtAmt(t.emi), ''],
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
    <div className="cds-report-page">
      <style>{`
        .cds-report-page { display: flex; flex-direction: column; gap: 0; border-radius: 8px; overflow: hidden; border: 1px solid #bae6fd; background: #fff; box-shadow: 0 1px 4px rgba(15, 23, 42, 0.06); }
        .cds-banner { background: linear-gradient(90deg, #2b4c9b 0%, #3b63bd 100%); color: #fff; padding: 10px 16px; font-weight: 700; font-size: 0.95rem; letter-spacing: 0.3px; display: flex; align-items: center; gap: 8px; }
        .cds-filter-bar { background: #d4f3fc; padding: 12px 16px; display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; border-bottom: 1px solid #a5dff4; }
        .cds-field { display: flex; flex-direction: column; gap: 4px; min-width: 175px; }
        .cds-field label { margin: 0; font-size: 0.78rem; font-weight: 700; color: #1e293b; }
        .cds-field select, .cds-field input { height: 34px; width: 100%; padding: 4px 10px; border: 1px solid #94a3b8; border-radius: 4px; background: #fff; font-size: 0.85rem; color: #0f172a; }
        .cds-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
        .cds-btn { height: 34px; padding: 0 14px; border: none; border-radius: 4px; font-weight: 600; font-size: 0.83rem; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; color: #fff; transition: opacity 0.15s; }
        .cds-btn:disabled { opacity: 0.6; cursor: not-allowed; }
        .cds-btn-show { background: #1d6fd6; }
        .cds-btn-pdf { background: #dc2626; }
        .cds-btn-excel { background: #16a34a; }
        .cds-btn-back { background: #64748b; }
        .cds-subbar { padding: 10px 16px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; background: #f8fdff; border-bottom: 1px solid #e2e8f0; }
        .cds-subtitle { font-size: 0.86rem; font-weight: 700; color: #2b4c9b; text-transform: uppercase; }
        .cds-search { height: 30px; width: 250px; max-width: 100%; padding: 4px 10px; border: 1px solid #cbd5e1; border-radius: 4px; font-size: 0.82rem; }
        .cds-table-wrap { width: 100%; overflow-x: auto; }
        .cds-table { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
        .cds-table th { background: #3358a8; color: #fff; font-weight: 700; padding: 8px 10px; text-align: left; white-space: nowrap; font-size: 0.76rem; letter-spacing: 0.2px; border: 1px solid #486ec0; }
        .cds-table th.num, .cds-table td.num { text-align: right; font-variant-numeric: tabular-nums; }
        .cds-table td { padding: 6px 10px; border: 1px solid #bae6fd; color: #0f172a; white-space: nowrap; }
        .cds-table tbody tr:nth-child(odd) { background: #e6f7fd; }
        .cds-table tbody tr:nth-child(even) { background: #d4f0fb; }
        .cds-table tbody tr:hover { background: #c2ebfa; }
        .cds-table tfoot td { background: #cfe8f7; font-weight: 700; border-top: 2px solid #3358a8; padding: 7px 10px; }
        .cds-view-btn { background: #1d6fd6; color: #fff; border: none; border-radius: 4px; padding: 4px 12px; font-size: 0.74rem; font-weight: 700; cursor: pointer; letter-spacing: 0.3px; }
        .cds-view-btn:hover { background: #1558b0; }
        .cds-meta-card { margin: 12px 16px 8px; padding: 12px 16px; background: #dff5fc; border: 1px solid #9bd7ec; border-radius: 4px; display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px 18px; font-size: 0.82rem; }
        .cds-meta-item { display: flex; flex-direction: column; gap: 2px; }
        .cds-meta-label { font-weight: 700; color: #1e293b; font-size: 0.74rem; text-transform: uppercase; }
        .cds-meta-val-blue { color: #0284c7; font-weight: 600; }
        .cds-meta-val-red { color: #dc2626; font-weight: 700; }
        .cds-meta-val-green { color: #16a34a; font-weight: 700; }
        .cds-detail-title { padding: 8px 16px 6px; font-weight: 700; font-size: 0.85rem; color: #3358a8; text-transform: uppercase; border-top: 1px solid #e2e8f0; }
        .cds-red { color: #dc2626 !important; font-weight: 700; }
        .cds-body-pad { padding: 24px 16px; }
      `}</style>

      <div className="cds-banner">
        <span>📊</span>
        <span>CENTER WISE BRANCH COLLECTION &amp; CDS REPORT</span>
      </div>

      <form className="cds-filter-bar" onSubmit={handleShowReport}>
        <div className="cds-field" style={{ minWidth: 220 }}>
          <label htmlFor="cds-branch">Branch</label>
          <select
            id="cds-branch"
            value={branch}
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
            <option value="">-- All Branch --</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code}{b.name ? ` — ${b.name}` : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="cds-field">
          <label htmlFor="cds-from">From Date</label>
          <input id="cds-from" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </div>

        <div className="cds-field">
          <label htmlFor="cds-to">To Date</label>
          <input id="cds-to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </div>

        <div className="cds-actions">
          <button type="submit" className="cds-btn cds-btn-show" disabled={summaryLoading || detailLoading}>
            🔍 {(summaryLoading || detailLoading) ? 'Loading…' : 'Show Report'}
          </button>
          {hasResult && (
            <>
              <button type="button" className="cds-btn cds-btn-pdf" onClick={handlePrintPdf}>
                📄 Print PDF
              </button>
              <button type="button" className="cds-btn cds-btn-excel" onClick={handleExportExcel}>
                📊 Excel
              </button>
            </>
          )}
          {selectedGroupCode && (
            <button type="button" className="cds-btn cds-btn-back" onClick={backToSummary}>
              ← Back to Summary
            </button>
          )}
        </div>
      </form>

      {selectedGroupCode ? (
        detailLoading ? (
          <div className="cds-body-pad"><Spinner label={`Loading member detail for ${selectedGroupCode}…`} /></div>
        ) : detailError ? (
          <div className="cds-body-pad"><ErrorState message={detailError} onRetry={() => loadGroupDetail(selectedGroupCode)} /></div>
        ) : detailData ? (
          <>
            <div className="cds-meta-card">
              <div className="cds-meta-item">
                <span className="cds-meta-label">COLLECTOR NAME:</span>
                <span className="cds-meta-val-blue">{detailData.group.collectorName}</span>
              </div>
              <div className="cds-meta-item">
                <span className="cds-meta-label">GROUP NAME / GROUP CODE:</span>
                <span className="cds-meta-val-blue">{detailData.group.groupName} / {detailData.group.groupCode}</span>
              </div>
              <div className="cds-meta-item">
                <span className="cds-meta-label">NPA AMOUNT / MEMBER:</span>
                <span className="cds-meta-val-red">{fmtAmt(detailData.group.npaAmountMember)}</span>
              </div>
              <div className="cds-meta-item">
                <span className="cds-meta-label">CDS DATE:</span>
                <span>
                  {detailData.group.fromDate === detailData.group.toDate
                    ? dmy(detailData.group.cdsDate)
                    : `${dmy(detailData.group.fromDate)} - ${dmy(detailData.group.toDate)}`}
                </span>
              </div>
              <div className="cds-meta-item">
                <span className="cds-meta-label">DAY:</span>
                <span className="cds-meta-val-green">{detailData.group.day}</span>
              </div>
              <div className="cds-meta-item">
                <span className="cds-meta-label">LOAN CLAIM:</span>
                <span>{detailData.group.loanClaim}</span>
              </div>
              <div className="cds-meta-item">
                <span className="cds-meta-label">TOTAL MEMBER:</span>
                <span>{detailData.group.totalMember}</span>
              </div>
              <div className="cds-meta-item">
                <span className="cds-meta-label">TOTAL OUTSTANDING:</span>
                <span className="cds-meta-val-red">{fmtAmt(detailData.group.totalOutstanding)}</span>
              </div>
            </div>

            <div className="cds-detail-title">MEMBER COLLECTION DETAIL</div>

            {detailData.rows.length === 0 ? (
              <div className="cds-body-pad"><EmptyState title="No active member loans" description="No active loans found for this group in the selected period." /></div>
            ) : (
              <div className="cds-table-wrap">
                <table className="cds-table">
                  <thead>
                    <tr>
                      <th className="num">SR NO</th>
                      <th>MEMBER CODE</th>
                      <th>MEMBER NAME</th>
                      <th>HUSBAND NAME</th>
                      <th>MOBILE NUMBER</th>
                      <th>LOAN SCHEME</th>
                      <th className="num">LOAN AMOUNT</th>
                      <th>DISBURSEMENT DATE</th>
                      <th>LOAN ID</th>
                      <th className="num">DUE AMOUNT</th>
                      <th className="num">EMI PAID</th>
                      <th className="num">EMI DUE</th>
                      <th className="num">ADVANCE</th>
                      <th className="num">PAY NO</th>
                      <th className="num">PAID PAY NO</th>
                      <th className="num">DUE NO</th>
                      <th className="num">EMI</th>
                      <th style={{ minWidth: 100 }}>SIGNATURE</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detailData.rows.map((r) => (
                      <tr key={`${r.loanId}-${r.memberCode}`}>
                        <td className="num">{r.srNo}</td>
                        <td>{r.memberCode}</td>
                        <td>{r.memberName}</td>
                        <td>{r.husbandName}</td>
                        <td>{r.mobileNumber}</td>
                        <td>{r.loanScheme}</td>
                        <td className="num">{fmtAmt(r.loanAmount)}</td>
                        <td>{dmy(r.disbursementDate)}</td>
                        <td>{r.loanId}</td>
                        <td className={`num ${r.dueAmount > 0 ? 'cds-red' : ''}`}>{fmtAmt(r.dueAmount)}</td>
                        <td className="num">{fmtAmt(r.emiPaid)}</td>
                        <td className={`num ${r.emiDue > 0 ? 'cds-red' : ''}`}>{fmtAmt(r.emiDue)}</td>
                        <td className="num">{fmtAmt(r.advance)}</td>
                        <td className="num">{r.payNo}</td>
                        <td className="num">{r.paidPayNo}</td>
                        <td className={`num ${r.dueNo > 0 ? 'cds-red' : ''}`}>{r.dueNo}</td>
                        <td className="num">{fmtAmt(r.emi)}</td>
                        <td />
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={6}>TOTAL ({detailData.rows.length})</td>
                      <td className="num">{fmtAmt(detailData.totals.loanAmount)}</td>
                      <td colSpan={2} />
                      <td className="num cds-red">{fmtAmt(detailData.totals.dueAmount)}</td>
                      <td className="num">{fmtAmt(detailData.totals.emiPaid)}</td>
                      <td className="num cds-red">{fmtAmt(detailData.totals.emiDue)}</td>
                      <td className="num">{fmtAmt(detailData.totals.advance)}</td>
                      <td colSpan={3} />
                      <td className="num">{fmtAmt(detailData.totals.emi)}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </>
        ) : null
      ) : summaryLoading ? (
        <div className="cds-body-pad"><Spinner label="Loading Center Wise CDS Report…" /></div>
      ) : summaryError ? (
        <div className="cds-body-pad"><ErrorState message={summaryError} onRetry={loadSummary} /></div>
      ) : summaryData ? (
        <>
          <div className="cds-subbar">
            <div className="cds-subtitle">PAGE 1 :- CENTER WISE BRANCH COLLECTION &amp; CDS REPORT</div>
            <input
              type="search"
              className="cds-search"
              placeholder="Search center, group code, staff…"
              value={summarySearch}
              onChange={(e) => setSummarySearch(e.target.value)}
              aria-label="Search centers"
            />
          </div>
          {filteredSummaryRows.length === 0 ? (
            <div className="cds-body-pad"><EmptyState title="No centers found" description="No groups or active collections matched your filter criteria." /></div>
          ) : (
            <div className="cds-table-wrap">
              <table className="cds-table">
                <thead>
                  <tr>
                    <th>VIEW MEMBERS</th>
                    <th className="num">SR NO</th>
                    <th>CENTER NAME</th>
                    <th>GROUP CODE</th>
                    <th>STAFF NAME</th>
                    <th className="num">TOTAL MEMBER</th>
                    <th className="num">TOTAL COLLECTION</th>
                    <th className="num">TODAY RECEIVE AMT</th>
                    <th className="num">TODAY DUE</th>
                    <th className="num">DUE MEMBER</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSummaryRows.map((r, idx) => (
                    <tr key={r.groupCode}>
                      <td>
                        <button type="button" className="cds-view-btn" onClick={() => loadGroupDetail(r.groupCode, branch || r.branchId)}>
                          VIEW
                        </button>
                      </td>
                      <td className="num">{idx + 1}</td>
                      <td>{r.centerName}</td>
                      <td>{r.groupCode}</td>
                      <td>{r.staffName}</td>
                      <td className="num">{r.totalMember}</td>
                      <td className="num">{fmtAmt(r.totalCollection)}</td>
                      <td className="num">{fmtAmt(r.todayReceiveAmt)}</td>
                      <td className="num">{fmtAmt(r.todayDue)}</td>
                      <td className="num">{r.dueMember}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={5}>TOTAL ({filteredSummaryRows.length} Centers)</td>
                    <td className="num">{filteredSummaryTotals.totalMember}</td>
                    <td className="num">{fmtAmt(filteredSummaryTotals.totalCollection)}</td>
                    <td className="num">{fmtAmt(filteredSummaryTotals.todayReceiveAmt)}</td>
                    <td className="num">{fmtAmt(filteredSummaryTotals.todayDue)}</td>
                    <td className="num">{filteredSummaryTotals.dueMember}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>
      ) : (
        <div className="cds-body-pad" style={{ color: '#64748b', fontSize: '0.86rem' }}>
          Select Branch, From Date, To Date and click <strong>Show Report</strong> to view the Center Wise Branch Collection &amp; CDS Report.
        </div>
      )}
    </div>
  );
}
