import { workDateOf } from '../utils/workDate.js';
import BankAccountSelect from '../components/BankAccountSelect.jsx';
import { MemberCodeCell, MemberNameCell } from '../components/MemberCells.jsx';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import useOffDays from '../utils/offDays.js';
import { WeeklyDayChangeModal, DayChangeHistoryModal } from './WeeklyDayChange.jsx';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import FormField from '../components/ui/FormField.jsx';
import SearchableSelect from '../components/ui/SearchableSelect.jsx';
import Modal from '../components/ui/Modal.jsx';
import Pagination from '../components/ui/Pagination.jsx';
import { EmptyState, ErrorState, PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import useDebounce from '../hooks/useDebounce.js';
import { todayIso } from '../utils/format.js';

const LIMIT = 25;
const PAYERS = ['super_admin', 'admin', 'branch_manager', 'accountant'];
const KINDS = [['', 'All loans'], ['personal', 'Personal'], ['group', 'Group'], ['business', 'Business / MSME'], ['product', 'Product']];
const MODE_LABEL = { cash: 'Cash', bank: 'Bank transfer', upi: 'UPI', cheque: 'Cheque' };
const inr = (n) => (n === null || n === undefined || Number.isNaN(n) ? '—' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const dmy = (s) => (s ? new Date(`${s}T00:00:00`).toLocaleDateString('en-IN') : '—');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// a first installment date is never a Sunday or a holiday of the Holiday Master: it moves to the next working day (see useOffDays)

// Opens the receipts in their own window and prints them: one receipt for each member (each on its own page).
// `only` prints just the member with that code.
function printReceipt(p, only) {
  const lines = p.lines.filter((l) => !only || l.code === only);
  const rm = p.requisitionMeta || {};
  const comp = p.company || {};
  const branchText = p.branch ? `${p.branch.code} — ${p.branch.name}` : '—';
  const chk = (ok) => (ok ? '&#9745;' : '&#9744;');
  const val = (v) => (v !== null && v !== undefined && v !== '' ? esc(v) : '—');
  const numRs = (n) => (n !== null && n !== undefined && !Number.isNaN(n) ? `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
  const logoUrl = `${window.location.origin}/logo.png`;

  const revenueStampSvg = `
    <svg width="64" height="64" viewBox="0 0 80 80" xmlns="http://www.w3.org/2000/svg" style="display:block;margin:0 auto;">
      <rect x="2" y="2" width="76" height="76" fill="#fff5f5" stroke="#b91c1c" stroke-width="1.5" stroke-dasharray="3,2"/>
      <rect x="6" y="6" width="68" height="68" fill="none" stroke="#b91c1c" stroke-width="1"/>
      <text x="40" y="16" text-anchor="middle" font-size="7" font-weight="bold" fill="#b91c1c">भारत राजस्व 100प.</text>
      <circle cx="40" cy="40" r="18" fill="#fee2e2" stroke="#b91c1c" stroke-width="1.2"/>
      <text x="40" y="38" text-anchor="middle" font-size="7" font-weight="bold" fill="#b91c1c">REVENUE</text>
      <text x="40" y="47" text-anchor="middle" font-size="6.5" font-weight="bold" fill="#b91c1c">STAMP</text>
      <text x="15" y="70" text-anchor="start" font-size="7.5" font-weight="bold" fill="#b91c1c">100P.</text>
      <text x="65" y="70" text-anchor="end" font-size="7.5" font-weight="bold" fill="#b91c1c">INDIA</text>
    </svg>`;

  const pages = lines.map((l) => {
    const receiptNo = l.receiptNo || p.receiptNo;
    const loanId = l.loanId || p.loanId;
    const scheme = p.merged ? l : p;
    const m = l.memberInfo || {};
    const g = m.guarantor || {};
    const nom = m.nominee || {};
    const sv = rm.supervisorVerification || {};
    const vv = rm.visitVerification || {};
    const biz = rm.business || null;
    const ver = rm.verification || {};
    const verifierLabel = rm.kind === 'personal' ? 'BM' : 'SUPERVISOR';
    const verStatus = sv.status || (vv.visitType ? 'verified' : 'pending');
    const visitType = sv.visitType || vv.visitType || '';
    const prods = Array.isArray(l.products) ? l.products : [];
    const prodNames = prods.length ? prods.map((x) => `${x.name} × ${x.quantity}`).join(', ') : '';
    const payModeLower = String(p.payMode || '').toLowerCase();

    const approvalAmt = Number(rm.approvedAmount ?? l.amount ?? 0);
    const requestAmt = Number(rm.requestedAmount ?? l.amount ?? 0);
    const valueAmt = Number(sv.valueAmount ?? approvalAmt);
    const disburseAmt = Number(l.amount ?? approvalAmt);
    const procFee = Number(l.processingFee || 0);
    const fileChg = Number(l.fileCharge || 0);
    const insFee = Number(l.insuranceFee || 0);
    const secAmt = Number(l.security || 0);
    const totalDeductions = procFee + fileChg + insFee + secAmt;
    const prodAmt = Number(l.product || 0);
    const netCashPay = Math.max(0, approvalAmt - totalDeductions - prodAmt);

    const prevLoanAmt = Number(rm.previousLoanAmount || 0);
    const prevSecAmt = Number(rm.previousSecurityAmount || 0);
    const totalSecAmt = prevSecAmt + secAmt;

    const meetingDayName = scheme.emiStartDate
      ? new Date(`${scheme.emiStartDate}T00:00:00`).toLocaleDateString('en-US', { weekday: 'long' })
      : '';
    const meetingDayDisplay = meetingDayName
      ? `${meetingDayName} (${esc(scheme.modeLabel || 'Weekly')})`
      : esc(scheme.modeLabel || '—');

    const productRows = [0, 1, 2].map((idx) => {
      const pr = prods[idx];
      const lineAmt = pr ? Number(pr.amount ?? (Number(pr.price || 0) * Number(pr.quantity || 1))) : 0;
      const lineLabel = pr ? `${esc(pr.name)}${pr.quantity > 1 ? ` × ${pr.quantity}` : ''}` : '';
      return `
        <tr>
          <td style="width:14%;text-align:center;"><b>${idx + 1}.</b></td>
          <td style="width:54%;">${lineLabel}</td>
          <td style="width:32%;text-align:right;">${numRs(lineAmt)}</td>
        </tr>`;
    }).join('');

    const approvalDateText = rm.approvalDate
      ? `${dmy(rm.approvalDate)}${p.branch?.name ? ` (${esc(p.branch.name.toUpperCase())})` : ''}`
      : '—';

    return `
  <section class="page">
    <div class="top-hdr">
      <div class="top-brand">
        <div class="brand-row">
          <img src="${logoUrl}" alt="Logo" class="brand-logo" onerror="this.style.display='none'" />
          <div>
            <div class="brand-title">UDGAM</div>
            <div class="brand-sub">URBAN AND GRAMIN<br/>MICRO FINANCE</div>
          </div>
        </div>
        <div class="brand-meta">
          <div><b>Receipt No.:</b> ${esc(receiptNo)}</div>
          ${p.group ? `<div><b>Group:</b> ${esc(p.group)}</div>` : ''}
        </div>
      </div>

      <div class="top-center">
        <h1>${esc(comp.name || 'UDGAM URBAN AND GRAMIN MICRO FINANCE')}</h1>
        <div class="sub-banner">MEMBER LOAN APPLICATION &amp; DISBURSEMENT FORM</div>
        <div class="center-meta">
          <div><b>CIN:</b> ${val(comp.cin)}</div>
          <div><b>Branch:</b> ${esc(branchText)}</div>
          <div><b>Staff:</b> ${esc(p.employeeName || '—')}${p.employeeCode ? ` (${esc(p.employeeCode)})` : ''}</div>
          <div><b>BM Name:</b> ${val(p.bmName)} &nbsp;|&nbsp; <b>Supervisor Name:</b> ${val(p.supervisorName)}</div>
        </div>
      </div>

      <div class="photo-box">
        <div class="photo-lbl">MEMBER + GUARANTOR PHOTO</div>
        ${m.jointPhoto ? `<img src="${m.jointPhoto}" alt="Member + Guarantor" />` : '<div class="photo-empty">Photo</div>'}
      </div>
    </div>
    ${p.status === 'cancelled' ? `<div class="cancel-banner">CANCELLED: ${esc(p.cancelReason || 'Payment Cancelled')}</div>` : ''}

    <div class="sec-hdr">1. MEMBER DETAILS</div>
    <table class="grid">
      <tr>
        <td><b>Joining Date:</b> ${dmy(m.joiningDate)}</td>
        <td><b>Member Code:</b> ${val(m.code || l.code)}</td>
        <td><b>Form ID / Loan ID:</b> ${esc(l.formId || p.formId)} / <b>${esc(loanId || '—')}</b></td>
      </tr>
      <tr>
        <td><b>Member Name:</b> ${val(m.name || l.name)}</td>
        <td><b>Date of Birth:</b> ${dmy(m.dob)}</td>
        <td><b>Husband / Father Name:</b> ${val(m.husbandName)}</td>
      </tr>
      <tr>
        <td><b>Gender:</b> ${chk(String(m.gender).toLowerCase() === 'male')} Male ${chk(String(m.gender).toLowerCase() === 'female')} Female ${chk(m.gender && !['male', 'female'].includes(String(m.gender).toLowerCase()))} Other</td>
        <td><b>Occupation:</b> ${val(m.occupation)}</td>
        <td><b>Education:</b> ${val(m.education)}</td>
      </tr>
      <tr>
        <td><b>Mobile:</b> ${val(m.mobile)}</td>
        <td><b>Email ID:</b> ${val(m.email)}</td>
        <td><b>Marital / Income:</b> ${val(m.maritalStatus)} / ${m.monthlyIncome != null ? numRs(m.monthlyIncome) : '—'}</td>
      </tr>
    </table>

    <div class="sec-hdr">2. CONTACT, KYC &amp; BANK DETAILS</div>
    <table class="grid">
      <tr>
        <td><b>Address:</b> ${val(m.address)}</td>
        <td><b>Area / Post Office:</b> ${val(m.area)}</td>
        <td><b>District / State / PIN:</b> ${esc([m.district, m.state, m.pincode].filter(Boolean).join(', ') || '—')}</td>
      </tr>
      <tr>
        <td><b>Aadhaar:</b> ${val(m.aadhaar)}</td>
        <td><b>PAN Number:</b> ${val(m.pan)}</td>
        <td><b>Voter ID:</b> ${val(m.voterId || biz?.voterCardNumber)}</td>
      </tr>
      <tr>
        <td><b>Bank Name:</b> ${val(m.bankName)}</td>
        <td><b>Account Holder:</b> ${val(m.accountHolderName)}</td>
        <td><b>IFSC / Account No.:</b> ${esc([m.ifsc, m.accountNumber].filter(Boolean).join(' / ') || '—')}</td>
      </tr>
      <tr>
        <td><b>Passbook Verified:</b> ${chk(m.passbookVerified)} Yes ${chk(!m.passbookVerified)} No</td>
        <td><b>CIBIL / Civil Score:</b> ${m.civilScore != null ? esc(m.civilScore) : '—'}</td>
        <td><b>Civil Check Status:</b> ${val(m.civilStatus)}</td>
      </tr>
    </table>

    <div class="sec-hdr">3. GUARANTOR &amp; NOMINEE DETAILS</div>
    <table class="grid">
      <tr>
        <td><b>Guarantor Name:</b> ${val(g.name)}</td>
        <td><b>Phone:</b> ${val(g.mobile)}</td>
        <td><b>Relationship:</b> ${val(g.relation)}</td>
      </tr>
      <tr>
        <td><b>Occupation:</b> ${val(g.occupation)}</td>
        <td><b>Address:</b> ${val(g.address)}</td>
        <td><b>KYC ID:</b> ${val(g.idText)}</td>
      </tr>
      <tr>
        <td><b>Nominee Name:</b> ${val(nom.name)}</td>
        <td><b>Phone / Age:</b> ${esc([nom.mobile, nom.age ? `${nom.age} yrs` : ''].filter(Boolean).join(' / ') || '—')}</td>
        <td><b>Relation / Same as Guarantor:</b> ${val(nom.relation)} (${chk(nom.sameAsGuarantor)} Yes ${chk(!nom.sameAsGuarantor)} No)</td>
      </tr>
    </table>

    <div class="sec-hdr">4. LOAN, PRODUCT &amp; REPAYMENT DETAILS</div>
    <table class="grid">
      <tr>
        <td><b>Scheme / Type:</b> ${esc(scheme.schemeName)} (${esc(rm.kind || p.kind || '—')})</td>
        <td><b>Loan Amount:</b> <b>${numRs(disburseAmt)}</b></td>
        <td><b>Previous Loan Amt:</b> ${numRs(prevLoanAmt)}</td>
      </tr>
      <tr>
        <td><b>Product (if any):</b> ${val(prodNames)}</td>
        <td><b>Product Amount:</b> ${numRs(prodAmt)}</td>
        <td><b>Current Security Amt:</b> ${numRs(secAmt)}</td>
      </tr>
      <tr>
        <td><b>EMI Amount:</b> <b>${numRs(p.merged ? l.emi : (l.emi ?? p.emi))}</b></td>
        <td><b>Installments / Rate:</b> ${esc(scheme.installments)} (${esc(scheme.modeLabel)}) @ ${esc(l.rate ?? p.rate)}% p.a.</td>
        <td class="red-hl"><b>Total Security Amt. (Prev + Current):</b> <b>${numRs(totalSecAmt)}</b></td>
      </tr>
      <tr>
        <td colspan="3" style="text-align:center;color:#1e3a8a;font-weight:bold;background:#f8fafc;">
          Meeting Day: ${meetingDayDisplay} &nbsp;&nbsp;|&nbsp;&nbsp; First EMI Date: ${dmy(scheme.emiStartDate)}
        </td>
      </tr>
    </table>

    <div class="two-col">
      <div>
        <div class="sec-hdr">5. AMOUNT DETAILS</div>
        <table class="grid">
          <tr><td><b>Request Amount (Requisition Amt.):</b></td><td class="num"><b>${numRs(requestAmt)}</b></td></tr>
          <tr><td><b>Value Amount (Verification Amt.):</b></td><td class="num"><b>${numRs(valueAmt)}</b></td></tr>
          <tr><td><b>Approval Amount:</b></td><td class="num"><b>${numRs(approvalAmt)}</b></td></tr>
          <tr><td><b>Disbursement Amount:</b></td><td class="num"><b>${numRs(disburseAmt)}</b></td></tr>
        </table>
      </div>
      <div>
        <div class="sec-hdr">6. DEDUCTIONS / CHARGES (From Approval Amount)</div>
        <table class="grid">
          <tr class="th-yellow"><th>Particulars</th><th style="text-align:right;">Amount (₹)</th></tr>
          <tr><td><b>Processing Charge:</b></td><td class="num">${numRs(procFee)}</td></tr>
          <tr><td><b>File Charge:</b></td><td class="num">${numRs(fileChg)}</td></tr>
          <tr><td><b>Insurance Amount:</b></td><td class="num">${numRs(insFee)}</td></tr>
          <tr><td><b>Security Amount (Current):</b></td><td class="num">${numRs(secAmt)}</td></tr>
          <tr class="row-total-red"><td><b>Total Deductions:</b></td><td class="num"><b>${numRs(totalDeductions)}</b></td></tr>
        </table>
      </div>
    </div>

    <div class="two-col">
      <div>
        <div class="sec-hdr">7. PRODUCT DETAILS (If Any)</div>
        <table class="grid">
          <tr class="th-yellow"><th style="width:14%;text-align:center;">S. No.</th><th style="width:54%;">Product Name</th><th style="width:32%;text-align:right;">Product Amount (₹)</th></tr>
          ${productRows}
          <tr class="th-yellow"><td colspan="2" style="text-align:center;"><b>Total Product Amount:</b></td><td class="num"><b>${numRs(prodAmt)}</b></td></tr>
        </table>
      </div>
      <div>
        <div class="sec-hdr">8. PAYMENT SUMMARY</div>
        <table class="grid">
          <tr><td><b>Approval Amount:</b></td><td class="num"><b>${numRs(approvalAmt)}</b></td></tr>
          <tr><td><b>(-) Total Deductions:</b></td><td class="num">${numRs(totalDeductions)}</td></tr>
          <tr><td><b>(-) Total Product Amount:</b></td><td class="num">${numRs(prodAmt)}</td></tr>
          <tr class="row-total-red"><td><b>Total Cash Payment Amount:</b></td><td class="num"><b>${numRs(netCashPay)}</b></td></tr>
        </table>
      </div>
    </div>

    <div class="sec-hdr">9. VERIFICATION DETAILS (${esc(verifierLabel)})</div>
    <table class="grid">
      <tr>
        <td><b>Status:</b> ${chk(verStatus === 'verified')} Verified ${chk(verStatus !== 'verified')} Pending</td>
        <td><b>Visit Type:</b> ${chk(visitType === 'customer_home')} Home ${chk(visitType === 'customer_business')} Business</td>
        <td><b>Verified On:</b> ${sv.verifiedAt ? new Date(sv.verifiedAt).toLocaleString('en-IN') : '—'}</td>
      </tr>
      <tr>
        <td><b>Verifier Name / ID:</b> ${esc(sv.verifiedByName ? `${sv.verifiedByName} (${sv.verifiedByCode})` : (sv.verifiedByCode || '—'))}</td>
        <td><b>Value Amount:</b> ${sv.valueAmount != null ? numRs(sv.valueAmount) : numRs(valueAmt)}</td>
        <td><b>Remarks:</b> ${val(sv.remarks)}</td>
      </tr>
      <tr>
        <td><b>Business Name:</b> ${val(biz?.businessName)}</td>
        <td><b>GST Number:</b> ${val(biz?.gstNumber)}</td>
        <td><b>Udyam Number:</b> ${val(biz?.udgamNumber)}</td>
      </tr>
    </table>

    <div class="sec-hdr">10. REVENUE TICKET, SIGNATURES &amp; DECLARATION</div>
    <div class="rev-box">
      <div class="rev-decl">
        I confirm that I have received the loan amount disbursed by the Company and agree to the terms, conditions and repayment schedule.
      </div>
      <div class="rev-guarantor">
        <div class="g-lbl">Guarantor Signature</div>
        <div class="g-line"></div>
      </div>
      <div class="rev-stamp">
        ${revenueStampSvg}
      </div>
      <div class="rev-member">
        <div class="m-pill">
          <b>Member Signature</b><br/>
          <span>(Revenue Ticket के ऊपर करें)</span>
        </div>
      </div>
    </div>

    <div class="sec-hdr">11. APPROVAL &amp; DISBURSEMENT DETAILS</div>
    <table class="grid">
      <tr>
        <td><b>Group Leader:</b> ${val(rm.groupLeaderName || 'Not recorded')}</td>
        <td><b>Approved By:</b> ${val(rm.decidedByName || rm.decidedByCode)}</td>
        <td><b>Approval Date:</b> ${approvalDateText}</td>
      </tr>
      <tr>
        <td><b>Payment Mode:</b> ${chk(payModeLower === 'cash')} Cash ${chk(payModeLower !== 'cash')} ${esc(payModeLower === 'cash' ? 'Bank Transfer' : (MODE_LABEL[p.payMode] || p.payMode || 'Bank Transfer'))}</td>
        <td><b>Reference / UTR:</b> ${val(p.reference)}</td>
        <td><b>Disbursement Date:</b> ${dmy(p.paidOn)}</td>
      </tr>
      <tr>
        <td colspan="3"><b>Member OTP:</b> ${chk(Boolean(vv.otpVerifiedAt || ver.otpVerifiedAt))} Verified</td>
      </tr>
    </table>

    <div class="sign-row">
      <div>BM SIGNATURE &amp; COMPANY STAMP</div>
      <div>STAFF SIGNATURE</div>
    </div>
  </section>`;
  }).join('');

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Disbursement Form ${esc(only || p.receiptNo)}</title>
  <style>
    @page { size: A4; margin: 7mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { font-family: Arial, Helvetica, sans-serif; max-width: 790px; margin: 0 auto; color: #111827; font-size: 9.5px; line-height: 1.25; background: #fff; }
    .page { page-break-after: always; padding: 2px 0; }
    .page:last-child { page-break-after: auto; }
    .top-hdr { display: flex; justify-content: space-between; align-items: stretch; gap: 8px; margin-bottom: 5px; border-bottom: 2px solid #065f46; padding-bottom: 5px; }
    .top-brand { width: 175px; display: flex; flex-direction: column; justify-content: space-between; border-right: 1px solid #cbd5e1; padding-right: 8px; }
    .brand-row { display: flex; align-items: center; gap: 6px; }
    .brand-logo { width: 38px; height: 38px; object-fit: contain; }
    .brand-title { font-size: 16px; font-weight: 900; color: #065f46; letter-spacing: 0.4px; line-height: 1; }
    .brand-sub { font-size: 7px; font-weight: 700; color: #064e3b; line-height: 1.15; margin-top: 2px; }
    .brand-meta { font-size: 8.8px; margin-top: 4px; line-height: 1.35; }
    .top-center { flex: 1; text-align: center; display: flex; flex-direction: column; justify-content: center; }
    .top-center h1 { margin: 0; font-size: 14px; font-weight: 900; color: #065f46; letter-spacing: 0.3px; }
    .sub-banner { background: #065f46; color: #fff; font-weight: 800; font-size: 9.5px; padding: 3px 14px; margin: 3px auto; border-radius: 2px; display: inline-block; letter-spacing: 0.4px; border-bottom: 2px solid #facc15; }
    .center-meta { font-size: 8.8px; line-height: 1.38; color: #111827; }
    .photo-box { width: 122px; border: 1px solid #475569; text-align: center; display: flex; flex-direction: column; justify-content: space-between; background: #f8fafc; flex-shrink: 0; }
    .photo-lbl { background: #064e3b; color: #fff; font-size: 7.2px; font-weight: 800; padding: 3px 2px; letter-spacing: 0.2px; }
    .photo-box img { width: 100%; height: 70px; object-fit: cover; display: block; }
    .photo-empty { height: 70px; display: flex; align-items: center; justify-content: center; color: #94a3b8; font-size: 9px; }
    .cancel-banner { margin: 4px 0; padding: 3px 6px; background: #fee2e2; color: #b91c1c; font-weight: bold; border: 1px solid #f87171; text-align: center; }
    .sec-hdr { background: linear-gradient(115deg, #065f46 0%, #065f46 95%, #facc15 95%, #facc15 97.5%, transparent 97.5%); color: #fff; font-weight: 800; font-size: 9px; padding: 3px 8px; margin-top: 5px; letter-spacing: 0.3px; border-radius: 2px 0 0 0; }
    table.grid { width: 100%; border-collapse: collapse; margin-bottom: 1px; }
    table.grid td, table.grid th { border: 1px solid #94a3b8; padding: 2.5px 5px; font-size: 8.8px; }
    table.grid td.num { text-align: right; white-space: nowrap; }
    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; align-items: start; }
    .th-yellow th, .th-yellow td { background: #fef9c3 !important; font-weight: bold; }
    .row-total-red td { background: #fee2e2 !important; color: #dc2626 !important; font-weight: 800; }
    .red-hl { color: #dc2626; background: #fff5f5; }
    .rev-box { display: flex; align-items: center; border: 1px solid #94a3b8; padding: 5px 8px; gap: 10px; background: #fff; }
    .rev-decl { flex: 1.4; font-size: 8.3px; color: #1e293b; border-right: 1px solid #cbd5e1; padding-right: 8px; }
    .rev-guarantor { flex: 1; text-align: center; border-right: 1px dashed #94a3b8; padding-right: 8px; }
    .g-lbl { color: #1e3a8a; font-weight: 800; font-size: 8.8px; margin-bottom: 22px; }
    .g-line { border-bottom: 1px solid #111; width: 85%; margin: 0 auto; }
    .rev-stamp { width: 72px; text-align: center; flex-shrink: 0; }
    .rev-member { flex: 1; display: flex; justify-content: center; }
    .m-pill { background: #fee2e2; border: 1px solid #fca5a5; color: #b91c1c; padding: 6px 10px; border-radius: 6px; text-align: center; font-size: 8.5px; line-height: 1.3; }
    .sign-row { display: flex; justify-content: space-between; margin-top: 26px; gap: 40px; padding: 0 20px; }
    .sign-row div { flex: 1; border-top: 1.2px solid #111827; padding-top: 3px; text-align: center; font-size: 8.8px; font-weight: 800; }
  </style></head><body>
  ${pages}
  <script>window.onload=function(){window.print()}</script></body></html>`;
  const w = window.open('', '_blank', 'width=880,height=950');
  if (!w) return false;
  w.document.write(html);
  w.document.close();
  return true;
}

function ReceiptDialog({ payment, onClose, onPrintFailed }) {
  const [fullPayment, setFullPayment] = useState(payment);
  const [loadingFull, setLoadingFull] = useState(false);
  const p = fullPayment || payment;

  useEffect(() => {
    setFullPayment(payment);
    if (!payment?.id) return;
    let active = true;
    setLoadingFull(true);
    api.loanPayments.receiptData(payment.id)
      .then((res) => { if (active && res?.payment) setFullPayment(res.payment); })
      .catch(() => { })
      .finally(() => { if (active) setLoadingFull(false); });
    return () => { active = false; };
  }, [payment]);

  return (
    <Modal open title={`Receipt ${p.receiptNo}`} onClose={onClose} size="lg"
      footer={<><button className="btn" onClick={onClose}>Close</button><button className="btn primary" disabled={loadingFull} onClick={() => { if (!printReceipt(p)) onPrintFailed(); }}>{loadingFull ? 'Loading form…' : p.lines.length > 1 ? 'Print all (one form per member)' : 'Print Disbursement Form'}</button></>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        {p.loanId ? `Loan ID ${p.loanId} · ` : ''}{p.formId} · {p.branch?.name} · Paid {dmy(p.paidOn)} by {MODE_LABEL[p.payMode]}{p.reference ? ` (${p.reference})` : ''}{p.merged ? ` · ${p.lines.length} member loans` : ` · First installment ${dmy(p.emiStartDate)} · Last installment ${dmy(p.emiEndDate)}`}
        {p.failed > 0 && <span className="badge danger" style={{ marginLeft: 8 }}>{p.failed} could not be paid</span>}
        {p.status === 'cancelled' && <span className="badge danger" style={{ marginLeft: 8 }}>Cancelled: {p.cancelReason}</span>}
      </p>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr><th>Borrower</th><th>Loan ID</th><th className="num">Loan amount</th><th className="num">Processing</th><th className="num">File charge</th><th className="num">Insurance</th><th className="num">Security</th><th className="num">Product</th><th className="num">Cash paid</th><th /></tr></thead>
          <tbody>
            {p.lines.map((l) => (
              <tr key={l.code}>
                <td data-label="Borrower"><strong>{l.code}</strong> {l.name}{p.merged && <div className="muted small">{l.schemeName} · {l.installments} {l.modeLabel} installments of {inr(l.emi)}</div>}</td>
                <td data-label="Loan ID"><strong>{l.loanId || p.loanId || '—'}</strong>{(l.receiptNo || p.receiptNo) && <div className="muted small">{l.receiptNo || p.receiptNo}</div>}</td>
                <td data-label="Amount" className="num">{inr(l.amount)}</td>
                <td data-label="Processing" className="num">{inr(l.processingFee)}</td>
                <td data-label="File charge" className="num">{inr(l.fileCharge || 0)}</td>
                <td data-label="Insurance" className="num">{inr(l.insuranceFee)}</td>
                <td data-label="Security" className="num">{inr(l.security)}</td>
                <td data-label="Product" className="num">{inr(l.product)}{l.products.map((x, i) => <div key={i} className="muted small">{x.name} × {x.quantity}</div>)}</td>
                <td data-label="Cash" className="num"><strong>{inr(l.cash)}</strong></td>
                <td data-label="Print">{p.lines.length > 1 && <button className="btn sm" disabled={loadingFull} onClick={() => { if (!printReceipt(p, l.code)) onPrintFailed(); }}>Print</button>}</td>
              </tr>
            ))}
            {p.lines.length > 1 && <tr><td colSpan={8}><strong>Total cash</strong></td><td className="num"><strong>{inr(p.totalCash)}</strong></td><td /></tr>}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

// Pay every approved member loan of one group requisition together: one payment date and one way of paying, each member with her own
// scheme and deductions, an optional product per member, and one receipt with all of them.
function BatchPayDialog({ batch, onClose, onPaid }) {
  const toast = useToast();
  const [preps, setPreps] = useState(null);
  const [error, setError] = useState('');
  const [paidOn, setPaidOn] = useState(todayIso());
  const [emiStart, setEmiStart] = useState('');
  const off = useOffDays();
  const [payMode, setPayMode] = useState('cash');
  const [bankAccount, setBankAccount] = useState('');
  const [reference, setReference] = useState('');
  const [prod, setProd] = useState({}); // loan id -> { id, qty }
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState([]);

  useEffect(() => {
    const bId = batch.branch?.id || batch.branch;
    if (bId) {
      workDateOf(bId).then((d) => { if (d) setPaidOn(d); }).catch(() => { });
    }
  }, [batch]);

  useEffect(() => {
    Promise.all(batch.loans.map((l) => api.loanPayments.prepare(l.id, { paidOn: paidOn || undefined, emiStartDate: emiStart || undefined })))
      .then((r) => { setPreps(r); setError(''); })
      .catch((e) => setError(e.errors?.paidOn || e.errors?.emiStartDate || e.message));
  }, [paidOn, emiStart]); // eslint-disable-line react-hooks/exhaustive-deps

  const stock = preps?.[0]?.stock || [];
  const rows = (preps || []).map((p) => {
    const l = p.lines[0];
    const chosen = prod[p.requisition.id];
    const item = stock.find((x) => x.id === chosen?.id);
    const added = item ? item.unitPrice * (Number(chosen.qty) || 0) : 0;
    return { p, l, item, added, cash: Math.round((l.cash - added) * 100) / 100 };
  });
  const total = rows.reduce((s, r) => s + r.cash, 0);

  async function payAll() {
    setBusy(true);
    setErrors({});
    setFailed([]);
    try {
      const r = await api.loanPayments.payBatch({
        batchId: batch.batchId, paidOn, emiStartDate: emiStart || undefined, payMode, reference, bankAccount: payMode === 'bank' ? bankAccount : undefined,
        items: Object.entries(prod).filter(([, v]) => v.id).map(([requisition, v]) => ({ requisition, stockProduct: v.id, quantity: Number(v.qty) || 1 })),
      });
      const ok = r.results.filter((x) => x.ok).map((x) => x.payment);
      if (r.failedCount) setFailed(r.results.filter((x) => !x.ok));
      if (ok.length) {
        const first = ok[0];
        toast.success(`${ok.length} loan${ok.length === 1 ? '' : 's'} paid — ${inr(r.totalCash)}`);
        onPaid({
          merged: true, receiptNo: ok.map((x) => x.receiptNo).join(', '), formId: batch.batchFormId, group: first.group, branch: first.branch, paidOn: first.paidOn, payMode, reference,
          status: 'paid', lines: ok.flatMap((x) => x.lines), totalCash: r.totalCash, totalAmount: ok.reduce((t, x) => t + x.totalAmount, 0), failed: r.failedCount,
        });
      } else toast.error(r.results[0]?.message || 'Nothing could be paid');
    } catch (err) {
      setErrors(err.errors || {});
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title={`Pay all loans of ${batch.batchFormId}`} onClose={onClose} size="lg" busy={busy} footer={<button className="btn" onClick={onClose}>Close</button>}>
      {error ? <ErrorState message={error} /> : !preps ? <Spinner label="Loading…" /> : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>{batch.group} · {preps.length} approved member loan{preps.length === 1 ? '' : 's'} waiting for payment. Each member keeps her own scheme, installments and deductions.</p>
          <div className="form-grid">
            <FormField id="bpaidOn" label="Payment date" required error={errors.paidOn}>
              <input id="bpaidOn" type="date" min={preps.map((p) => p.dates.minPaidOn).sort().pop()} max={todayIso()} value={paidOn} onChange={(e) => { setPaidOn(e.target.value); setEmiStart(''); }} />
            </FormField>
            <FormField id="bstart" label="First installment date" hint="Leave empty: each member's first installment is one period after the payment date (on the group's collection day). It cannot be earlier; no Sundays or holidays." error={errors.emiStartDate}>
              <input id="bstart" type="date" min={preps.map((p) => p.dates.defaultEmiStartDate).sort().pop()} value={emiStart} onChange={(e) => setEmiStart(off.skip(e.target.value))} />
            </FormField>
            <FormField id="bmode" label="Paid by" required error={errors.payMode}>
              <select id="bmode" value={payMode} onChange={(e) => setPayMode(e.target.value)}>
                {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </FormField>
            <BankAccountSelect id="bbank" mode={payMode} value={bankAccount} onChange={setBankAccount} error={errors.bankAccount} />
            <FormField id="bref" label="Reference no." hint="Optional">
              <input id="bref" value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} />
            </FormField>
          </div>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data-table">
              <thead><tr><th>Member</th><th>Scheme</th><th className="num">Loan amount</th><th className="num">Charges</th><th>Product (optional)</th><th className="num">Cash to pay</th></tr></thead>
              <tbody>
                {rows.map(({ p, l, item, added, cash }) => (
                  <tr key={p.requisition.id}>
                    <td data-label="Member"><strong>{l.code}</strong> {l.name}<div className="muted small">{p.requisition.formId}</div></td>
                    <td data-label="Scheme">{p.requisition.schemeName}<div className="muted small">{p.requisition.term} {p.requisition.modeLabel} installments · EMI {inr(p.requisition.emi)}<br />First installment {dmy(p.dates.emiStartDate)}{p.dates.collectionDay ? ` (${p.dates.collectionDay})` : ""} · last {dmy(p.dates.emiEndDate)}</div></td>
                    <td data-label="Loan amount" className="num">{inr(l.amount)}</td>
                    <td data-label="Charges" className="num">− {inr(l.processingFee + (l.fileCharge || 0) + l.insuranceFee + l.security)}</td>
                    <td data-label="Product">
                      {p.requisition.kind === 'product' ? <span className="muted">—</span> : (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <select aria-label={`Product for ${l.code}`} value={prod[p.requisition.id]?.id || ''} onChange={(e) => setProd((x) => ({ ...x, [p.requisition.id]: { id: e.target.value, qty: x[p.requisition.id]?.qty || '1' } }))}>
                            <option value="">{stock.length ? 'None' : 'No product in stock'}</option>
                            {stock.map((s) => <option key={s.id} value={s.id}>{s.name} · {inr(s.unitPrice)}</option>)}
                          </select>
                          {item && <input aria-label={`Units for ${l.code}`} inputMode="numeric" style={{ width: 56 }} value={prod[p.requisition.id].qty} onChange={(e) => setProd((x) => ({ ...x, [p.requisition.id]: { ...x[p.requisition.id], qty: e.target.value.replace(/\D/g, '').slice(0, 4) } }))} />}
                        </div>
                      )}
                      {item && <div className="muted small">− {inr(added)}</div>}
                    </td>
                    <td data-label="Cash" className="num"><strong>{inr(cash)}</strong></td>
                  </tr>
                ))}
                <tr><td colSpan={5}><strong>Total cash for {rows.length} member{rows.length === 1 ? '' : 's'}</strong></td><td className="num"><strong>{inr(total)}</strong></td></tr>
              </tbody>
            </table>
          </div>
          {failed.length > 0 && <div className="notice warn" style={{ marginTop: 10 }}>{failed.map((f2) => <div key={f2.formId}>{f2.formId}: {f2.message}</div>)}</div>}
          <div style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={busy} onClick={payAll}>{busy ? 'Paying…' : `Pay ${inr(total)} to ${rows.length} member${rows.length === 1 ? '' : 's'} and generate the receipt`}</button>
          </div>
        </>
      )}
    </Modal>
  );
}

// Pay an approved loan: dates, deductions, optional products from the branch stock, then the balance cash.
function PayDialog({ id, onClose, onPaid }) {
  const toast = useToast();
  const [prep, setPrep] = useState(null);
  const [error, setError] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [emiStart, setEmiStart] = useState('');
  const off = useOffDays();
  const [payMode, setPayMode] = useState('cash');
  const [bankAccount, setBankAccount] = useState('');
  const [reference, setReference] = useState('');
  const [items, setItems] = useState([]); // { member, stockProduct, quantity }
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const dPaid = useDebounce(paidOn, 300);
  const dStart = useDebounce(emiStart, 300);

  const load = useCallback((p, s) => api.loanPayments.prepare(id, { paidOn: p || undefined, emiStartDate: s || undefined })
    .then((r) => { setPrep(r); setError(''); return r; }), [id]);
  useEffect(() => {
    load().then((r) => { setPaidOn(r.dates.paidOn); setEmiStart(r.dates.emiStartDate); }).catch((e) => setError(e.message));
  }, [load]);
  // A new payment date moves the first installment to its usual date (one period later, on the group's collection day).
  useEffect(() => {
    if (!prep || !dPaid || dPaid === prep.dates.paidOn) return;
    load(dPaid, '')
      .then((r) => { setEmiStart(r.dates.emiStartDate); setErrors((x) => ({ ...x, paidOn: undefined, emiStartDate: undefined, dates: undefined })); })
      .catch((e) => setErrors((x) => ({ ...x, paidOn: e.errors?.paidOn, dates: e.message })));
  }, [dPaid]); // eslint-disable-line react-hooks/exhaustive-deps
  // The last installment date follows the first installment date.
  useEffect(() => {
    if (!prep || !dStart || dStart === prep.dates.emiStartDate) return;
    load(dPaid, dStart).then(() => setErrors((x) => ({ ...x, emiStartDate: undefined, dates: undefined }))).catch((e) => setErrors((x) => ({ ...x, emiStartDate: e.errors?.emiStartDate, dates: e.message })));
  }, [dStart]); // eslint-disable-line react-hooks/exhaustive-deps

  const stock = prep?.stock || [];
  const isGroup = prep?.requisition.kind === 'group';
  const isProduct = prep?.requisition.kind === 'product';
  const lines = (prep?.lines || []).map((l) => {
    const mine = items.filter((it) => (isGroup ? String(it.member) === String(l.member) : true) && it.stockProduct);
    const product = mine.reduce((s, it) => s + (stock.find((x) => x.id === it.stockProduct)?.unitPrice || 0) * (Number(it.quantity) || 0), 0);
    return { ...l, addedProduct: product, cash: Math.round((l.cash - product) * 100) / 100 };
  });
  const totalCash = lines.reduce((s, l) => s + l.cash, 0);
  const setItem = (i, patch) => setItems((x) => x.map((it, j) => (j === i ? { ...it, ...patch } : it)));

  // the OTP of the member (personal, business / MSME and product loans): sent to his registered mobile, verified before the payment
  const [otpState, setOtpState] = useState({ challengeId: '', sentTo: '', otp: '', verified: false, devOtp: '', msg: '', err: '', busy: false });
  async function sendOtp() {
    setOtpState((o) => ({ ...o, busy: true, err: '', msg: '' }));
    try { const x = await api.loanPayments.sendOtp(id); setOtpState((o) => ({ ...o, busy: false, challengeId: x.challengeId, sentTo: x.sentTo, devOtp: x.devOtp || '', verified: false, otp: '', msg: `OTP sent to ${x.sentTo}` })); } catch (err) { setOtpState((o) => ({ ...o, busy: false, err: err.errors?.otp || err.message })); }
  }
  async function verifyOtp() {
    setOtpState((o) => ({ ...o, busy: true, err: '' }));
    try { await api.loanPayments.verifyOtp(otpState.challengeId, otpState.otp.trim()); setOtpState((o) => ({ ...o, busy: false, verified: true, msg: 'Mobile verified' })); } catch (err) { setOtpState((o) => ({ ...o, busy: false, err: err.errors?.otp || err.message })); }
  }

  async function pay() {
    setBusy(true);
    setErrors({});
    try {
      const r = await api.loanPayments.pay({
        otpChallengeId: isGroup ? undefined : otpState.challengeId || undefined,
        requisition: id, paidOn, emiStartDate: emiStart, payMode, reference, bankAccount: payMode === 'bank' ? bankAccount : undefined,
        items: items.filter((it) => it.stockProduct).map((it) => ({ member: isGroup ? it.member : undefined, stockProduct: it.stockProduct, quantity: Number(it.quantity) || 1 })),
      });
      toast.success(`Loan paid — receipt ${r.payment.receiptNo}`);
      onPaid(r.payment);
    } catch (err) {
      setErrors(err.errors || {});
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  const r = prep?.requisition;
  return (
    <Modal open title={r ? `Pay loan ${r.formId}` : 'Pay loan'} onClose={onClose} size="lg" busy={busy} footer={<button className="btn" onClick={onClose}>Close</button>}>
      {error ? <ErrorState message={error} /> : !prep ? <Spinner label="Loading…" /> : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            {r.subject} · {r.schemeName} · {r.term} {r.modeLabel} installments of {inr(r.emi)} · {r.rate}% p.a. · loan date {dmy(r.loanDate)}
          </p>
          {(r.supervisorVerification || r.civilCheck) && (
            <div className="notice" style={{ marginBottom: 10 }}>
              {r.supervisorVerification && (
                <div>
                  <strong>Supervisor Value Amount:</strong> {inr(r.supervisorVerification.valueAmount)}
                  {r.supervisorVerification.verifiedByName && <> · Verified by {r.supervisorVerification.verifiedByName} ({r.supervisorVerification.verifiedByCode})</>}
                  {r.supervisorVerification.remarks && <> · {r.supervisorVerification.remarks}</>}
                </div>
              )}
              {r.civilCheck && (
                <div>
                  <strong>Civil Score:</strong> {r.civilCheck.score} ({r.civilCheck.bureau || 'Bureau'}{r.civilCheck.reportDate ? `, ${dmy(r.civilCheck.reportDate)}` : ''})
                </div>
              )}
            </div>
          )}
          <div className="form-grid">
            <FormField id="ppaidOn" label="Payment date" required error={errors.paidOn}>
              <input id="ppaidOn" type="date" min={prep.dates.minPaidOn} max={todayIso()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
            </FormField>
            <FormField id="pstart" label="First installment date" error={errors.emiStartDate} hint={prep.dates.collectionDay ? `The group collects on ${prep.dates.collectionDay}: only those dates` : `Not before ${dmy(prep.dates.defaultEmiStartDate)} (one period after the payment date); no Sundays`}>
              {prep.dates.allowedEmiStartDates ? (
                <select id="pstart" value={emiStart} onChange={(e) => setEmiStart(e.target.value)}>
                  {prep.dates.allowedEmiStartDates.map((d) => <option key={d} value={d}>{new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })}</option>)}
                </select>
              ) : (
                <input id="pstart" type="date" min={prep.dates.defaultEmiStartDate} value={emiStart} onChange={(e) => setEmiStart(off.skip(e.target.value))} />
              )}
            </FormField>
            <FormField id="pend" label="Last installment date" hint="Worked out from the first installment">
              <input id="pend" value={dmy(prep.dates.emiEndDate)} disabled />
            </FormField>
            <FormField id="pmode" label="Paid by" required error={errors.payMode}>
              <select id="pmode" value={payMode} onChange={(e) => setPayMode(e.target.value)}>
                {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </FormField>
            <BankAccountSelect id="pbank" mode={payMode} value={bankAccount} onChange={setBankAccount} error={errors.bankAccount} />
            <FormField id="pref" label="Reference no." hint="Optional (UTR, cheque no.)">
              <input id="pref" value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} />
            </FormField>
          </div>
          {errors.dates && <div className="field-error" role="alert">{errors.dates}</div>}

          {isProduct ? (
            <div className="notice" style={{ margin: '10px 0' }}>Product loan: {prep.productLoan.name} × {prep.productLoan.quantity} ({inr(prep.productLoan.value)}) is handed over with this payment.</div>
          ) : (
            <div style={{ marginTop: 12 }}>
              <h3 className="section-title">Add product (from stock)</h3>
              <div className="muted small" style={{ marginBottom: 6 }}>A product taken at payment time is deducted from the cash. It comes out of this branch's stock.</div>
              {errors.items && <div className="field-error" role="alert">{errors.items}</div>}
              {items.map((it, i) => (
                <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                  {isGroup && (
                    <select aria-label="Member" value={it.member} onChange={(e) => setItem(i, { member: e.target.value })}>
                      <option value="">Select member</option>
                      {prep.lines.map((l) => <option key={l.member} value={l.member}>{l.code} — {l.name}</option>)}
                    </select>
                  )}
                  <SearchableSelect aria-label="Product" style={{ flex: 1, minWidth: 200 }} value={it.stockProduct} onChange={(e) => setItem(i, { stockProduct: e.target.value })}>
                    <option value="">{stock.length ? 'Select product' : 'No product in stock'}</option>
                    {stock.map((s) => <option key={s.id} value={s.id}>{s.name} · {inr(s.unitPrice)} · {s.stockQty} in stock</option>)}
                  </SearchableSelect>
                  <input aria-label="Units" inputMode="numeric" style={{ width: 70 }} value={it.quantity} onChange={(e) => setItem(i, { quantity: e.target.value.replace(/\D/g, '').slice(0, 4) })} />
                  <button type="button" className="btn sm danger-outline" onClick={() => setItems((x) => x.filter((_, j) => j !== i))}>Remove</button>
                </div>
              ))}
              <button type="button" className="btn sm" disabled={!stock.length} onClick={() => setItems((x) => [...x, { member: isGroup ? '' : prep.lines[0].member, stockProduct: '', quantity: '1' }])}>+ Add product</button>
            </div>
          )}

          <h3 className="section-title" style={{ marginTop: 14 }}>Payment</h3>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Borrower</th><th className="num">Loan amount</th><th className="num">Processing</th><th className="num">File charge</th><th className="num">Insurance</th><th className="num">Security</th><th className="num">Product</th><th className="num">Balance cash</th></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.member}>
                    <td data-label="Borrower"><strong>{l.code}</strong> {l.name}</td>
                    <td data-label="Amount" className="num">{inr(l.amount)}</td>
                    <td data-label="Processing" className="num">− {inr(l.processingFee)}</td>
                    <td data-label="File charge" className="num">− {inr(l.fileCharge || 0)}</td>
                    <td data-label="Insurance" className="num">− {inr(l.insuranceFee)}</td>
                    <td data-label="Security" className="num">− {inr(l.security)}</td>
                    <td data-label="Product" className="num">− {inr(l.product + l.addedProduct)}</td>
                    <td data-label="Cash" className="num"><strong>{inr(l.cash)}</strong></td>
                  </tr>
                ))}
                {lines.length > 1 && <tr><td colSpan={7}><strong>Total cash to pay</strong></td><td className="num"><strong>{inr(totalCash)}</strong></td></tr>}
              </tbody>
            </table>
          </div>
          {errors.amount && <div className="field-error" role="alert">{errors.amount}</div>}
          {!isGroup && (
            <div className="panel" style={{ padding: 12, marginTop: 12 }}>
              <strong>Member's OTP</strong>
              <div className="muted small">An OTP goes to the registered mobile number of the member. The loan is paid only after it is verified.</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                <button type="button" className="btn sm" disabled={otpState.busy || otpState.verified} onClick={sendOtp}>{otpState.challengeId ? 'Send the OTP again' : "Send OTP to the member's mobile"}</button>
                {otpState.challengeId && !otpState.verified && (
                  <>
                    <input aria-label="OTP" inputMode="numeric" maxLength={6} placeholder="6-digit OTP" value={otpState.otp} onChange={(e) => setOtpState((o) => ({ ...o, otp: e.target.value.replace(/\D/g, '') }))} style={{ width: 130 }} />
                    <button type="button" className="btn sm primary" disabled={otpState.busy || otpState.otp.length !== 6} onClick={verifyOtp}>Verify OTP</button>
                  </>
                )}
                {otpState.verified && <span className="badge green">Mobile verified</span>}
              </div>
              {otpState.msg && !otpState.verified && <div className="small" style={{ marginTop: 6 }}>{otpState.msg}</div>}
              {(otpState.err || errors.otp) && <div className="field-error" role="alert" style={{ marginTop: 6 }}>{otpState.err || errors.otp}</div>}
            </div>
          )}
          <div style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={busy || Boolean(errors.dates) || (!isGroup && !otpState.verified)} onClick={pay}>{busy ? 'Paying…' : `Pay ${isProduct && totalCash <= 0 ? '(hand over goods)' : inr(totalCash)} and generate receipt`}</button>
          </div>
        </>
      )}
    </Modal>
  );
}

function Filters({ f, set, branches, groups, showGroup }) {
  const hasFilters = f.kind || f.branch || f.group || f.from || f.to || f.search;
  return (
    <>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {KINDS.map(([k, label]) => <button key={k} className={`btn sm${f.kind === k ? ' primary' : ''}`} onClick={() => set({ kind: k })}>{label}</button>)}
      </div>
      <div className="toolbar" style={{ flexWrap: 'wrap' }}>
        <input type="search" className="toolbar-search" placeholder="Search form ID, receipt no, borrower or group" value={f.search} onChange={(e) => set({ search: e.target.value })} aria-label="Search" />
        {branches.length > 1 && (
          <select value={f.branch} onChange={(e) => set({ branch: e.target.value, group: '' })} aria-label="Branch">
            <option value="">All branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}
          </select>
        )}
        {showGroup && (
          <select value={f.group} onChange={(e) => set({ group: e.target.value })} aria-label="Group" disabled={!groups.length}>
            <option value="">{groups.length ? 'All groups' : 'Select a branch to filter groups'}</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.code} — {g.name}</option>)}
          </select>
        )}
        <input type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} aria-label="From date" />
        <input type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} aria-label="To date" />
        {hasFilters && <button className="btn" onClick={() => set({ kind: '', branch: '', group: '', from: '', to: '', search: '' })}>Clear</button>}
      </div>
    </>
  );
}

function useFilters() {
  const [f, setF] = useState({ kind: '', branch: '', group: '', from: '', to: '', search: '' });
  const [branches, setBranches] = useState([]);
  const [groups, setGroups] = useState([]);
  useEffect(() => {
    api.groups.branchOptions().then((r) => setBranches(r.items)).catch(() => { });
  }, []);
  const branchForGroups = f.branch || (branches.length === 1 ? branches[0].id : '');
  useEffect(() => {
    if (!branchForGroups) return setGroups([]);
    api.loanRequisitions.groups({ branch: branchForGroups }).then((r) => setGroups(r.items)).catch(() => setGroups([]));
    return undefined;
  }, [branchForGroups]);
  return { f, set: (patch) => setF((x) => ({ ...x, ...patch })), branches, groups };
}

export function PendingPayments() {
  const { user } = useAuth();
  const toast = useToast();
  const canPay = PAYERS.includes(user?.role);
  const { f, set, branches, groups } = useFilters();
  const [data, setData] = useState({ items: [], total: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [payId, setPayId] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [batch, setBatch] = useState(null);
  // all the approved, unpaid member loans of the same group requisition
  async function openBatch(r) {
    try {
      const res = await api.loanRequisitions.list({ status: 'approved', disbursed: 'no', batchId: r.batchId, limit: 100 });
      setBatch({ batchId: r.batchId, batchFormId: r.batchFormId, group: `${r.subjectCode} — ${r.subjectName}`, loans: res.items });
    } catch (err) {
      toast.error(err.message);
    }
  }
  const q = useDebounce(f.search);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api.loanRequisitions.list({ page, limit: LIMIT, status: 'approved', disbursed: 'no', kind: f.kind, branch: f.branch, group: f.group, from: f.from, to: f.to, q }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [page, f.kind, f.branch, f.group, f.from, f.to, q]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => setPage(1), [f.kind, f.branch, f.group, f.from, f.to, q]);

  return (
    <>
      <PageHeader title="Pending Payment" description="Approved loans waiting to be paid. Pay a loan to take off the charges and any product, set the installment dates and print the receipt." />
      <div className="panel">
        <Filters f={f} set={set} branches={branches} groups={groups} showGroup />
        {loading && !data.items.length ? <Spinner label="Loading…" /> : error ? <ErrorState message={error} onRetry={load} /> : data.items.length === 0 ? (
          <EmptyState title="No loan is waiting for payment" description="Loans appear here once they are approved." />
        ) : (
          <>
            <div className={`table-wrap${loading ? ' dim' : ''}`}>
              <table className="data-table">
                <thead><tr><th>Form ID</th><th>Loan date</th><th>Type</th><th>Group name</th><th>Member code</th><th>Member name</th><th>Staff name</th><th>Branch</th><th>Scheme</th><th className="num">Amount</th><th className="num">Cash after charges</th><th className="actions-col">Actions</th></tr></thead>
                <tbody>
                  {data.items.map((r) => (
                    <tr key={r.id}>
                      <td data-label="Form ID"><strong>{r.formId}</strong></td>
                      <td data-label="Loan date">{r.loanDate}</td>
                      <td data-label="Type">{r.kindLabel}</td>
                      <td data-label="Group name">{r.kind === 'group' ? `${r.subjectCode} — ${r.subjectName}` : '—'}</td>
                      <MemberCodeCell members={r.members} />
                      <MemberNameCell members={r.members} />
                      <td data-label="Staff name"><strong>{r.employeeName || r.employeeCode || '—'}</strong>{r.employeeCode && r.employeeName && r.employeeName !== r.employeeCode ? <div className="muted small">{r.employeeCode}</div> : null}</td>
                      <td data-label="Branch">{r.branch?.name || '—'}</td>
                      <td data-label="Scheme">{r.schemeName}</td>
                      <td data-label="Amount" className="num">{inr(r.amount)}{r.kind === 'group' && r.memberCount > 1 && <div className="muted small">× {r.memberCount} = {inr(r.totalAmount)}</div>}</td>
                      <td data-label="Cash" className="num">{r.kind === 'product' ? '—' : inr(r.totalCash)}</td>
                      <td data-label="Actions" className="actions-col">
                        {canPay ? (
                          <div className="row-actions">
                            <button className="btn sm primary" onClick={() => setPayId(r.id)}>Pay</button>
                            {r.batchCount > 1 && <button className="btn sm" onClick={() => openBatch(r)}>Pay all of {r.batchFormId}</button>}
                          </div>
                        ) : <span className="muted">Waiting</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page || page} totalPages={data.totalPages} total={data.total} limit={LIMIT} onPage={setPage} />
          </>
        )}
      </div>
      {payId && <PayDialog id={payId} onClose={() => setPayId(null)} onPaid={(p) => { setPayId(null); setReceipt(p); load(); }} />}
      {batch && <BatchPayDialog batch={batch} onClose={() => setBatch(null)} onPaid={(p) => { setBatch(null); setReceipt(p); load(); }} />}
      {receipt && <ReceiptDialog payment={receipt} onClose={() => setReceipt(null)} onPrintFailed={() => toast.error('Allow pop-ups to print the receipt')} />}
    </>
  );
}

export function PaidLoans() {
  const { user } = useAuth();
  const toast = useToast();
  const isAdmin = ['super_admin', 'admin'].includes(user?.role);
  const { f, set, branches } = useFilters();
  const [status, setStatus] = useState('paid');
  const [data, setData] = useState({ items: [], total: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [receipt, setReceipt] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState('');
  const [dateEditing, setDateEditing] = useState(null);
  const [editPaidOn, setEditPaidOn] = useState('');
  const [editStart, setEditStart] = useState('');
  const [editReason, setEditReason] = useState('');
  const [dateError, setDateError] = useState('');
  const [dayEditing, setDayEditing] = useState(null);
  const [dayHistoryLoan, setDayHistoryLoan] = useState(null);
  const [busy, setBusy] = useState(false);
  const q = useDebounce(f.search);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api.loanPayments.list({ page, limit: LIMIT, status, kind: f.kind, branch: f.branch, from: f.from, to: f.to, q }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [page, status, f.kind, f.branch, f.from, f.to, q]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => setPage(1), [status, f.kind, f.branch, f.from, f.to, q]);

  async function cancel() {
    if (reason.trim().length < 3) return setReasonError('Enter the reason');
    setBusy(true);
    try {
      await api.loanPayments.cancel(cancelling.id, reason.trim());
      toast.success('Payment cancelled — the loan is back in Pending Payment');
      setCancelling(null);
      setReason('');
      load();
    } catch (err) {
      setReasonError(err.errors?.reason || err.message);
    } finally {
      setBusy(false);
    }
  }

  function openDateEdit(p) {
    setDateEditing(p);
    setEditPaidOn(p.paidOn || '');
    setEditStart(p.emiStartDate || '');
    setEditReason('');
    setDateError('');
  }

  async function saveDateEdit() {
    setBusy(true);
    setDateError('');
    try {
      const payload = { reason: editReason.trim() };
      if (editPaidOn && editPaidOn !== dateEditing.paidOn) payload.paidOn = editPaidOn;
      if (editStart && editStart !== dateEditing.emiStartDate) payload.emiStartDate = editStart;
      if (!payload.paidOn && !payload.emiStartDate) {
        setBusy(false);
        setDateError('Change Paid on or First installment date before saving');
        return;
      }
      const res = await api.loanPayments.changeDate(dateEditing.id, payload);
      toast.success(res.message || 'Loan dates updated');
      setDateEditing(null);
      load();
    } catch (err) {
      setDateError(err.errors?.paidOn || err.errors?.emiStartDate || err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Paid Loans & Receipts"
        description="Loans that have been paid out. Open a payment to see the deductions, change dates (Admin) or change weekly collection day."
        actions={<Link className="btn sm" to="/loan-payment/weekly-day-change">Req Admin / Weekly Day Change</Link>}
      />
      <div className="panel">
        <Filters f={f} set={set} branches={branches} groups={[]} showGroup={false} />
        {isAdmin && (
          <div style={{ display: 'flex', gap: 6, margin: '8px 0' }}>
            <button className={`btn sm${status === 'paid' ? ' primary' : ''}`} onClick={() => setStatus('paid')}>Paid</button>
            <button className={`btn sm${status === 'cancelled' ? ' primary' : ''}`} onClick={() => setStatus('cancelled')}>Cancelled</button>
          </div>
        )}
        {loading && !data.items.length ? <Spinner label="Loading…" /> : error ? <ErrorState message={error} onRetry={load} /> : data.items.length === 0 ? (
          <EmptyState title={status === 'cancelled' ? 'No cancelled payment' : 'No paid loans yet'} description="Paid loans appear here with their receipt." />
        ) : (
          <>
            <div className={`table-wrap${loading ? ' dim' : ''}`}>
              <table className="data-table">
                <thead><tr><th>Loan ID</th><th>Receipt</th><th>Paid on</th><th>Form ID</th><th>Type</th><th>Group name</th><th>Member code</th><th>Member name</th><th>Staff name</th><th>Branch</th><th className="num">Loan amount</th><th className="num">Cash paid</th><th>First / last installment</th><th className="actions-col">Actions</th></tr></thead>
                <tbody>
                  {data.items.map((p) => (
                    <tr key={p.id}>
                      <td data-label="Loan ID"><strong>{p.loanId || '—'}</strong></td>
                      <td data-label="Receipt">{p.receiptNo}</td>
                      <td data-label="Paid on">{dmy(p.paidOn)}</td>
                      <td data-label="Form ID">{p.formId}</td>
                      <td data-label="Type">{p.kind}</td>
                      <td data-label="Group name">{p.group || '—'}{p.group && p.lines.length > 1 && <div className="muted small">{p.lines.length} members</div>}</td>
                      <MemberCodeCell members={p.lines} />
                      <MemberNameCell members={p.lines} />
                      <td data-label="Staff name"><strong>{p.employeeName || p.employeeCode || '—'}</strong>{p.employeeCode && p.employeeName && p.employeeName !== p.employeeCode ? <div className="muted small">{p.employeeCode}</div> : null}</td>
                      <td data-label="Branch">{p.branch?.name || '—'}</td>
                      <td data-label="Amount" className="num">{inr(p.totalAmount)}</td>
                      <td data-label="Cash" className="num">{inr(p.totalCash)}</td>
                      <td data-label="Installments">{dmy(p.emiStartDate)} → {dmy(p.emiEndDate)}</td>
                      <td data-label="Actions" className="actions-col">
                        <div className="row-actions">
                          <button className="btn sm" onClick={() => setReceipt(p)}>Receipt</button>
                          {p.status === 'paid' && p.mode === 'weekly' && (
                            <button className="btn sm" onClick={() => setDayEditing({ ...p, borrowerName: p.group || p.lines?.[0]?.name || '', borrowerCode: p.group || p.lines?.[0]?.code || '' })}>
                              Day{p.collectionDayName ? ` (${p.collectionDayName.slice(0, 3)})` : ''}
                            </button>
                          )}
                          {p.dayChangeHistory?.length > 0 && (
                            <button className="btn sm" onClick={() => setDayHistoryLoan(p)}>Day Log ({p.dayChangeHistory.length})</button>
                          )}
                          {isAdmin && p.status === 'paid' && <button className="btn sm" onClick={() => openDateEdit(p)}>Change Date</button>}
                          {isAdmin && p.status === 'paid' && <button className="btn sm danger-outline" onClick={() => { setCancelling(p); setReason(''); setReasonError(''); }}>Cancel</button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page || page} totalPages={data.totalPages} total={data.total} limit={LIMIT} onPage={setPage} />
          </>
        )}
      </div>
      {receipt && <ReceiptDialog payment={receipt} onClose={() => setReceipt(null)} onPrintFailed={() => toast.error('Allow pop-ups to print the receipt')} />}
      {cancelling && (
        <Modal open title={`Cancel payment ${cancelling.receiptNo}?`} onClose={() => setCancelling(null)} busy={busy}
          footer={<><button className="btn" onClick={() => setCancelling(null)} disabled={busy}>Keep</button><button className="btn danger-outline" onClick={cancel} disabled={busy}>Cancel payment</button></>}>
          <p style={{ marginTop: 0 }}>The loan goes back to Pending Payment (approved, not paid) and any product added at payment time returns to stock.</p>
          <FormField id="creason" label="Reason" required error={reasonError}>
            <input id="creason" value={reason} maxLength={200} autoFocus onChange={(e) => { setReason(e.target.value); setReasonError(''); }} />
          </FormField>
        </Modal>
      )}
      {dateEditing && (
        <Modal open title={`Change Loan Dates — ${dateEditing.loanId || dateEditing.receiptNo}`} onClose={() => setDateEditing(null)} busy={busy}
          footer={<><button className="btn" onClick={() => setDateEditing(null)} disabled={busy}>Close</button><button className="btn primary" onClick={saveDateEdit} disabled={busy}>Save Dates</button></>}>
          {dateError && <p className="field-error" style={{ marginTop: 0 }}>{dateError}</p>}
          <FormField id="lp-paid-on" label="Disbursement / Paid on date" required>
            <input id="lp-paid-on" type="date" value={editPaidOn} max={todayIso()} onChange={(e) => { setEditPaidOn(e.target.value); setDateError(''); }} />
          </FormField>
          <FormField id="lp-emi-start" label="First installment date (only before 1st EMI is collected)">
            <input id="lp-emi-start" type="date" value={editStart} onChange={(e) => { setEditStart(e.target.value); setDateError(''); }} />
          </FormField>
          <FormField id="lp-date-reason" label="Reason / Remark">
            <input id="lp-date-reason" value={editReason} maxLength={200} placeholder="e.g. Correcting disbursement entry date" onChange={(e) => setEditReason(e.target.value)} />
          </FormField>
          <p className="muted small" style={{ marginBottom: 0 }}>
            If Day Close is locked for the old or new date, please unlock/approve it first. For Weekly day shifts on active loans with collected EMIs, use Weekly Day Change.
          </p>
        </Modal>
      )}
      {dayEditing && (
        <WeeklyDayChangeModal loan={dayEditing} branchId={f.branch || undefined} onClose={() => setDayEditing(null)} onUpdated={() => { setDayEditing(null); load(); }} />
      )}
      {dayHistoryLoan && <DayChangeHistoryModal loan={dayHistoryLoan} onClose={() => setDayHistoryLoan(null)} />}
    </>
  );
}
