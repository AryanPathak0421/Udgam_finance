import { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { printReceipt } from './LoanPayment.jsx';
import { DetailList, EmptyState, ErrorState, PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import Modal from '../components/ui/Modal.jsx';
import FormField from '../components/ui/FormField.jsx';
import useDebounce from '../hooks/useDebounce.js';
import { downloadMemberPdf } from '../utils/memberPdf.js';
import { useAuth } from '../context/AuthContext.jsx';
import { BorrowerForm } from './NewBorrower.jsx';
import CompleteDetails from './CompleteDetails.jsx';
import { MemberVerificationSummary } from '../components/CgpayVerifyWidgets.jsx';

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN') : '—');
const fmtTime = (d) => (d ? new Date(d).toLocaleString('en-IN') : '—');
const TONE = { pending: 'grey', approved: 'green', rejected: 'danger' };
const LABEL = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };

/** The written-off balance of a member is paid (the money goes to the cashbook as an NPA receipt). */
function WriteOffPay({ member, onClose, onDone }) {
  const toast = useToast();
  const [amount, setAmount] = useState(String(member.writeOff.due));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true); setError('');
    try { const r = await api.reports.writeOffPayment({ member: member.id, amount, payMode: 'cash' }); toast.success(`Received — receipt ${r.receiptNo}`); onDone(); } catch (err) { setError(err.errors?.amount || err.message); setBusy(false); }
  }
  return (
    <Modal open title="Pay the written-off due" onClose={onClose} busy={busy}
      footer={<><button className="btn" onClick={onClose} disabled={busy}>Cancel</button><button className="btn primary" onClick={go} disabled={busy}>{busy ? 'Saving…' : 'Receive'}</button></>}>
      <p className="muted">{member.code} {member.name} · written-off balance ₹{member.writeOff.due}</p>
      <FormField id="wopay" label="Amount received (₹, cash)" required error={error}><input id="wopay" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></FormField>
    </Modal>
  );
}

function Section({ title, children }) {
  return (
    <div className="panel" style={{ padding: 16, marginBottom: 14 }}>
      <h3 className="section-title">{title}</h3>
      {children}
    </div>
  );
}

function Photos({ items }) {
  const shown = items.filter(([, src]) => src);
  if (!shown.length) return <span className="muted">No documents uploaded</span>;
  return (
    <div className="stamp-view sign-row">
      {shown.map(([label, src]) => (
        <div key={label}>
          <div className="detail-label">{label}</div>
          <img src={src} alt={label} className="stamp-img" />
        </div>
      ))}
    </div>
  );
}

function Person({ p, oldPhone }) {
  return (
    <>
      <DetailList
        items={[
          ['Name', p.name],
          [
            'Phone',
            p.mobile ? (
              <span>
                <strong>{p.mobile}</strong>{p.mobileVerified ? ' ✓' : ''}
                {oldPhone ? (
                  <span style={{ marginLeft: 10, color: '#dc2626', fontWeight: 600, fontSize: '0.88rem' }}>
                    (Old: <del>{oldPhone}</del>)
                  </span>
                ) : null}
              </span>
            ) : '',
          ],
          ['Aadhaar', p.aadhaar],
          ['PAN', p.pan ? `${p.pan}${p.panVerified ? ' ✓ verified' : ''}${p.panHolderName ? ` (${p.panHolderName})` : ''}` : ''],
          ['Voter ID', p.voterId ? `${p.voterId}${p.voterVerified ? ' ✓ verified' : ''}` : ''],
          ['Employee ID', p.employeeCode],
          ...(p.sameAsGuarantor ? [['Note', 'Same person as the guarantor']] : []),
        ]}
      />
      <MemberVerificationSummary member={p} title="Saved Backend Verification Details" />
      <div style={{ marginTop: 10 }}>
        <Photos items={[['Photo', p.photo], ['Signature', p.signature], ['Aadhaar front', p.aadhaarPhoto], ['Aadhaar back', p.aadhaarBackPhoto], ['PAN', p.panPhoto], ['Voter ID', p.voterPhoto], ['Joint photo with member', p.jointPhoto]]} />
      </div>
    </>
  );
}

function UpdatePhoneModal({ member, onClose, onUpdated }) {
  const toast = useToast();
  const [targetType, setTargetType] = useState('member');
  const [newNumber, setNewNumber] = useState('');
  const [reason, setReason] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [otp, setOtp] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [devOtp, setDevOtp] = useState('');
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [countdown, setCountdown] = useState(0);

  useEffect(() => {
    if (countdown > 0) {
      const t = setTimeout(() => setCountdown(countdown - 1), 1000);
      return () => clearTimeout(t);
    }
  }, [countdown]);

  const currentNumber = targetType === 'member' ? (member.mobile || 'None') : (member.guarantor?.mobile || 'None');

  async function handleSendOtp() {
    if (!/^\d{10}$/.test(newNumber.trim())) {
      toast.error('Enter a valid 10-digit mobile number');
      return;
    }
    if (newNumber.trim() === currentNumber) {
      toast.error('New mobile number cannot be the same as current number');
      return;
    }
    setSending(true);
    try {
      const res = await api.members.sendPhoneUpdateOtp(member.id, {
        targetType,
        newNumber: newNumber.trim(),
      });
      setChallengeId(res.challengeId);
      setOtpSent(true);
      setCountdown(60);
      if (res.devOtp) setDevOtp(res.devOtp);
      toast.success(`OTP sent to ${newNumber.trim()}`);
    } catch (err) {
      toast.error(err.message || 'Failed to send OTP');
    } finally {
      setSending(false);
    }
  }

  async function handleSubmit() {
    if (!otpSent) {
      toast.error('Please send and verify OTP first');
      return;
    }
    if (!/^\d{6}$/.test(otp.trim())) {
      toast.error('Enter the 6-digit OTP');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.members.requestPhoneUpdate(member.id, {
        targetType,
        newNumber: newNumber.trim(),
        reason: reason.trim(),
        challengeId,
        otp: otp.trim(),
      });
      toast.success(res.message || 'Phone update request submitted to Admin KYC');
      onUpdated();
      onClose();
    } catch (err) {
      toast.error(err.message || 'Failed to submit request');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      title={`Update Phone Number — ${member.name}`}
      onClose={onClose}
      busy={submitting}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={submitting}>Cancel</button>
          <button className="btn primary" onClick={handleSubmit} disabled={submitting || !otpSent || otp.length !== 6}>
            {submitting ? 'Submitting…' : 'Submit for Admin Approval'}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <FormField label="Select Target to Update" required>
          <div style={{ display: 'flex', gap: 16, marginTop: 4 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="radio"
                name="targetType"
                value="member"
                checked={targetType === 'member'}
                onChange={() => { setTargetType('member'); setOtpSent(false); setOtp(''); }}
              />
              <span>Member Number (Current: <strong>{member.mobile || '—'}</strong>)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="radio"
                name="targetType"
                value="guarantor"
                checked={targetType === 'guarantor'}
                onChange={() => { setTargetType('guarantor'); setOtpSent(false); setOtp(''); }}
              />
              <span>Guarantor Number (Current: <strong>{member.guarantor?.mobile || '—'}</strong>)</span>
            </label>
          </div>
        </FormField>

        <FormField label="New 10-Digit Mobile Number" required>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="tel"
              maxLength={10}
              placeholder="Enter new 10-digit mobile number"
              value={newNumber}
              onChange={(e) => { setNewNumber(e.target.value.replace(/\D/g, '')); setOtpSent(false); setOtp(''); }}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="btn"
              onClick={handleSendOtp}
              disabled={sending || newNumber.length !== 10 || countdown > 0}
            >
              {sending ? 'Sending…' : countdown > 0 ? `Resend (${countdown}s)` : otpSent ? 'Resend OTP' : 'Send OTP'}
            </button>
          </div>
          {devOtp && (
            <div className="muted small" style={{ marginTop: 4, color: '#059669' }}>
              Dev OTP: <strong>{devOtp}</strong> (or use 123456)
            </div>
          )}
        </FormField>

        {otpSent && (
          <FormField label="Enter 6-Digit OTP" required hint={`Sent to +91 ${newNumber}`}>
            <input
              type="text"
              maxLength={6}
              placeholder="Enter 6-digit OTP"
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
            />
          </FormField>
        )}

        <FormField label="Reason for Phone Update" hint="Optional explanation for the admin">
          <input
            type="text"
            placeholder="e.g. SIM card lost, borrower changed primary contact number"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </FormField>

        <div className="notice info" style={{ fontSize: '0.82rem' }}>
          Once submitted, this request will be sent to <strong>Admin KYC / Member Approval</strong> section. Upon Admin approval, the number will be updated and the previous number will remain in permanent history.
        </div>
      </div>
    </Modal>
  );
}

export default function BorrowerSynopsis() {
  const toast = useToast();
  const { user } = useAuth();
  const isAdmin = ['super_admin', 'admin'].includes(user?.role);
  const [editing, setEditing] = useState(null); // { branches, options } while the admin edits
  const [payingWo, setPayingWo] = useState(false);
  const [photoLoan, setPhotoLoan] = useState(null);
  const [completing, setCompleting] = useState(null); // form options while the branch completes an imported member's details
  const [updatingPhone, setUpdatingPhone] = useState(false);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [data, setData] = useState(null);
  const [loadingId, setLoadingId] = useState(false);
  const [error, setError] = useState('');
  const q = useDebounce(search);

  useEffect(() => {
    if (data) return undefined;
    let live = true;
    setSearching(true);
    api.members
      .list({ q, limit: 10 })
      .then((r) => live && setResults(r.items))
      .catch(() => live && setResults([]))
      .finally(() => live && setSearching(false));
    return () => {
      live = false;
    };
  }, [q, data]);

  async function open(id) {
    setLoadingId(true);
    setError('');
    try {
      setData(await api.members.synopsis(id));
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
    } finally {
      setLoadingId(false);
    }
  }

  if (!data) {
    return (
      <>
        <PageHeader title="Borrower Synopsis" description="Search by member code to see everything about a borrower, from A to Z." />
        <div className="panel">
          <div className="toolbar">
            <input type="search" className="toolbar-search" placeholder="Search by member code, name, form ID, mobile, Aadhaar number (or last 4 digits) or PAN number" value={search}
              onChange={(e) => setSearch(e.target.value)} autoFocus aria-label="Search member" />
          </div>
          {error && <ErrorState message={error} />}
          {searching && !results.length ? (
            <Spinner label="Searching…" />
          ) : results.length === 0 ? (
            <EmptyState title="No members found" description="Try the member code, name or mobile number." />
          ) : (
            <div className={`table-wrap${loadingId ? ' dim' : ''}`}>
              <table className="data-table">
                <thead><tr><th>Member code</th><th>Name</th><th>Branch</th><th>Mobile</th><th>Status</th><th className="actions-col">Actions</th></tr></thead>
                <tbody>
                  {results.map((m) => (
                    <tr key={m.id}>
                      <td data-label="Code"><strong>{m.code}</strong></td>
                      <td data-label="Name">{m.name}</td>
                      <td data-label="Branch">{m.branch?.name || '—'}</td>
                      <td data-label="Mobile">{m.mobile}</td>
                      <td data-label="Status"><span className={`badge ${m.isBlocked ? 'danger' : 'green'}`}>{m.isBlocked ? 'Blocked' : 'Active'}</span></td>
                      <td data-label="Actions" className="actions-col"><button className="btn sm primary" disabled={loadingId} onClick={() => open(m.id)}>View synopsis</button></td>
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

  const { member: m, kyc, blockHistory, timeline, editHistory = [], groups = [], groupTransfers = [], loans = [], civilChecks = [] } = data;
  const inr = (n) => (n === null || n === undefined ? '—' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  const KIND = { personal: 'Personal', group: 'Group', business: 'Business / MSME', product: 'Product' };

  const memberPhoneChanges = (data.phoneHistory || m.phoneHistory || []).filter((h) => h.targetType === 'member');
  const latestOldMemberPhone = memberPhoneChanges.length > 0 ? memberPhoneChanges[memberPhoneChanges.length - 1].oldNumber : '';

  const guarantorPhoneChanges = (data.phoneHistory || m.phoneHistory || []).filter((h) => h.targetType === 'guarantor');
  const latestOldGuarantorPhone = guarantorPhoneChanges.length > 0 ? guarantorPhoneChanges[guarantorPhoneChanges.length - 1].oldNumber : '';

  async function startEdit() {
    try {
      const [b, o] = await Promise.all([api.groups.branchOptions(), api.members.options()]);
      setEditing({ branches: b.items, options: o });
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function startComplete() {
    try {
      setCompleting(await api.members.options());
    } catch (err) {
      toast.error(err.message);
    }
  }

  if (editing) {
    return (
      <>
        <PageHeader title={`Edit details — ${m.name} (${m.code})`} description="Only an admin can change a member's details. Replaced photos and a changed name or Aadhaar go back to KYC approval." />
        <BorrowerForm
          member={m}
          branches={editing.branches}
          options={editing.options}
          onCancel={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            setData(await api.members.synopsis(m.id));
          }}
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={`${m.name} — ${m.code}`}
        description={`Form ID ${m.formId} · ${m.branch ? m.branch.name : ''} · Joined ${fmtDate(m.joiningDate)}`}
        actions={
          <>
            {m.missingDetails?.length > 0 && <button className="btn primary" onClick={startComplete}>Complete details</button>}
            {isAdmin && <button className="btn primary" onClick={startEdit}>Edit details</button>}
            <button className="btn" onClick={() => setUpdatingPhone(true)}>Update Phone Number</button>
            <button className="btn" onClick={() => downloadMemberPdf(m)}>Download PDF</button>
            <button className="btn" onClick={() => setData(null)}>Search another</button>
          </>
        }
      />

      {updatingPhone && (
        <UpdatePhoneModal
          member={m}
          onClose={() => setUpdatingPhone(false)}
          onUpdated={async () => setData(await api.members.synopsis(m.id))}
        />
      )}

      {data.pendingPhoneRequest && (
        <div className="notice warn" style={{ marginBottom: 14 }}>
          <strong>Phone Update Request Pending Admin Approval:</strong> {data.pendingPhoneRequest.targetType === 'guarantor' ? 'Guarantor' : 'Member'} mobile {data.pendingPhoneRequest.oldNumber || '—'} → <strong>{data.pendingPhoneRequest.newNumber}</strong> waiting for Admin KYC approval. {data.pendingPhoneRequest.reason && `(Reason: ${data.pendingPhoneRequest.reason})`}
        </div>
      )}

      {completing && <CompleteDetails member={m} options={completing} onClose={() => setCompleting(null)} onSaved={async () => { setCompleting(null); setData(await api.members.synopsis(m.id)); }} />}
      {m.missingDetails?.length > 0 && (
        <div className="notice warn" style={{ marginBottom: 14 }}>
          Details still missing (imported from the old system): <strong>{m.missingDetails.map((d) => d.label).join(', ')}</strong>. The member cannot get a new loan until they are filled in.
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <span className={`badge ${m.isBlocked ? 'danger' : 'green'}`}>{m.isBlocked ? 'Blocked' : 'Active'}</span>
        {m.writeOff && <span className="badge danger">Written-off member</span>}
        <span className={`badge ${TONE[kyc.status]}`}>KYC {LABEL[kyc.status]}</span>
        <span className="badge grey">{m.guarantor ? 'Guarantor added' : 'No guarantor'}</span>
        <span className="badge grey">{m.nominee ? 'Nominee added' : 'No nominee'}</span>
      </div>
      {m.writeOff && (
        <div className="notice warn" style={{ marginBottom: 10 }}>
          <strong>Written-off member</strong> — the company wrote off {m.writeOff.total > 0 ? `₹${m.writeOff.total}` : 'a loan'}{m.writeOff.loans?.length ? ` (loan ${m.writeOff.loans.map((l) => l.loanId).join(', ')})` : ''}. Paid so far ₹{m.writeOff.paid}; <strong>due ₹{m.writeOff.due}</strong>.
          {m.writeOff.due > 0 && <button className="btn sm primary" style={{ marginLeft: 10 }} onClick={() => setPayingWo(true)}>Pay due</button>}
        </div>
      )}
      {payingWo && <WriteOffPay member={m} onClose={() => setPayingWo(false)} onDone={async () => { setPayingWo(false); setData(await api.members.synopsis(m.id)); }} />}
      {photoLoan && (
        <Modal
          open
          title={`Form & Visit Photos — ${photoLoan.loanId || photoLoan.formId}`}
          onClose={() => setPhotoLoan(null)}
          size="lg"
          footer={<button type="button" className="btn" onClick={() => setPhotoLoan(null)}>Close</button>}
        >
          {photoLoan.formPhotoReview && (
            <div style={{ marginBottom: 10 }}>
              <span className={`badge ${photoLoan.formPhotoReview.status === 'approved' ? 'green' : photoLoan.formPhotoReview.status === 'reupload_requested' ? 'danger' : 'grey'}`}>
                Form status: {photoLoan.formPhotoReview.status === 'approved' ? 'Approved' : photoLoan.formPhotoReview.status === 'reupload_requested' ? `Reupload requested${photoLoan.formPhotoReview.reason ? ` — ${photoLoan.formPhotoReview.reason}` : ''}` : 'Pending'}
              </span>
            </div>
          )}
          {(photoLoan.formFrontPhoto || photoLoan.formBackPhoto) && (
            <div style={{ marginBottom: 16 }}>
              <h4 className="section-title">Application Form</h4>
              <div className="stamp-view sign-row">
                {[['Form Front', photoLoan.formFrontPhoto, `${photoLoan.formId}-form-front.jpg`], ['Form Back', photoLoan.formBackPhoto, `${photoLoan.formId}-form-back.jpg`]].map(([lbl, src, fname]) => src ? (
                  <div key={lbl}>
                    <div className="detail-label">{lbl}</div>
                    <img src={src} alt={lbl} className="stamp-img" style={{ maxHeight: 200, display: 'block', marginBottom: 6 }} />
                    <a className="btn sm" href={src} download={fname}>Download</a>
                  </div>
                ) : null)}
              </div>
            </div>
          )}
          {photoLoan.memberForms?.length > 0 && photoLoan.memberForms.map((mf, idx) => (
            <div key={idx} style={{ marginBottom: 16 }}>
              <h4 className="section-title">Application Form — {mf.memberCode}{mf.topUp ? ' (Product Loan)' : ''}</h4>
              <div className="stamp-view sign-row">
                {[['Form Front', mf.front, `${photoLoan.formId}-${mf.memberCode}-front.jpg`], ['Form Back', mf.back, `${photoLoan.formId}-${mf.memberCode}-back.jpg`]].map(([lbl, src, fname]) => src ? (
                  <div key={lbl}>
                    <div className="detail-label">{lbl}</div>
                    <img src={src} alt={lbl} className="stamp-img" style={{ maxHeight: 200, display: 'block', marginBottom: 6 }} />
                    <a className="btn sm" href={src} download={fname}>Download</a>
                  </div>
                ) : null)}
              </div>
            </div>
          ))}
          {photoLoan.visitVerification && (
            <div style={{ marginBottom: 16 }}>
              <h4 className="section-title">
                Visit Verification — {photoLoan.visitVerification.visitType === 'customer_business' ? 'Customer Business' : 'Customer Home Visit'}
                {photoLoan.visitVerification.otpVerifiedAt && <span className="badge green" style={{ marginLeft: 8 }}>Mobile OTP Verified</span>}
              </h4>
              <div className="stamp-view sign-row">
                {(photoLoan.visitVerification.photos || []).map((src, idx) => (
                  <div key={idx}>
                    <div className="detail-label">{idx === 2 ? 'Staff selfie' : `Home / Business photo ${idx + 1}`}</div>
                    <img src={src} alt={`Visit ${idx + 1}`} className="stamp-img" style={{ maxHeight: 200, display: 'block', marginBottom: 6 }} />
                    <a className="btn sm" href={src} download={`${photoLoan.formId}-visit-${idx + 1}.jpg`}>Download</a>
                  </div>
                ))}
              </div>
            </div>
          )}
          {photoLoan.business && (
            <div style={{ marginBottom: 16 }}>
              <h4 className="section-title">Business / MSME Documents &amp; Photos</h4>
              <div className="muted small" style={{ marginBottom: 8 }}>
                {photoLoan.business.businessName && <>Business: <strong>{photoLoan.business.businessName}</strong> · </>}
                {photoLoan.business.voterCardNumber && <>Voter Card: <strong>{photoLoan.business.voterCardNumber}</strong></>}
              </div>
              <div className="stamp-view sign-row">
                {(photoLoan.business.shopPhotos || []).map((src, idx) => src ? (
                  <div key={`sp-${idx}`}>
                    <div className="detail-label">{idx === 2 ? 'Staff + Shop' : `Shop photo ${idx + 1}`}</div>
                    <img src={src} alt={`Shop ${idx + 1}`} className="stamp-img" style={{ maxHeight: 200, display: 'block', marginBottom: 6 }} />
                  </div>
                ) : null)}
                {photoLoan.business.shopOwnerPhoto && <div><div className="detail-label">Shop + Owner</div><img src={photoLoan.business.shopOwnerPhoto} alt="Shop + Owner" className="stamp-img" style={{ maxHeight: 200 }} /></div>}
                {photoLoan.business.voterCardPhoto && <div><div className="detail-label">Voter Card</div><img src={photoLoan.business.voterCardPhoto} alt="Voter Card" className="stamp-img" style={{ maxHeight: 200 }} /></div>}
                {(photoLoan.business.guarantorBusinessHomePhotos || []).map((src, idx) => src ? (
                  <div key={`gb-${idx}`}><div className="detail-label">Guarantor Biz/Home {idx + 1}</div><img src={src} alt={`Guarantor Biz/Home ${idx + 1}`} className="stamp-img" style={{ maxHeight: 200 }} /></div>
                ) : null)}
                {photoLoan.business.guarantorStandingPhoto && <div><div className="detail-label">Guarantor Standing</div><img src={photoLoan.business.guarantorStandingPhoto} alt="Guarantor Standing" className="stamp-img" style={{ maxHeight: 200 }} /></div>}
                {photoLoan.business.guarantorStaffSelfie && <div><div className="detail-label">Staff Selfie (Guarantor)</div><img src={photoLoan.business.guarantorStaffSelfie} alt="Staff Selfie" className="stamp-img" style={{ maxHeight: 200 }} /></div>}
                {[['Bank Statement', 'bankStatement'], ['ITR', 'itr'], ['3-Year Agreement', 'agreement'], ['Udyam Cert', 'udyamCertificate']].map(([lbl, k]) => photoLoan.business[k] ? (
                  <div key={k}><div className="detail-label">{lbl}</div><a className="btn sm" href={photoLoan.business[k]} download={`${photoLoan.formId}-${k}`} target="_blank" rel="noreferrer">Open / Download</a></div>
                ) : null)}
              </div>
            </div>
          )}
          {photoLoan.supervisorVerification && (
            <div>
              <h4 className="section-title">
                Supervisor Verification &amp; Value Amount ({photoLoan.supervisorVerification.valueAmount != null ? inr(photoLoan.supervisorVerification.valueAmount) : '—'})
              </h4>
              <div className="muted small" style={{ marginBottom: 8 }}>
                Verified by: <strong>{photoLoan.supervisorVerification.verifiedByName || photoLoan.supervisorVerification.verifiedByCode || '—'}</strong>
                {photoLoan.supervisorVerification.remarks && <> · Remarks: {photoLoan.supervisorVerification.remarks}</>}
              </div>
              <div className="stamp-view sign-row">
                {(photoLoan.supervisorVerification.businessHomePhotos || []).map((src, idx) => (
                  <div key={`sv-${idx}`}>
                    <div className="detail-label">Supervisor Shop/Home {idx + 1}</div>
                    <img src={src} alt={`Supervisor Shop/Home ${idx + 1}`} className="stamp-img" style={{ maxHeight: 200, display: 'block', marginBottom: 6 }} />
                  </div>
                ))}
                {photoLoan.supervisorVerification.customerPhoto && (
                  <div><div className="detail-label">Customer + Shop/Home</div><img src={photoLoan.supervisorVerification.customerPhoto} alt="Customer + Shop/Home" className="stamp-img" style={{ maxHeight: 200 }} /></div>
                )}
                {photoLoan.supervisorVerification.selfiePhoto && (
                  <div><div className="detail-label">Verifier Selfie</div><img src={photoLoan.supervisorVerification.selfiePhoto} alt="Verifier Selfie" className="stamp-img" style={{ maxHeight: 200 }} /></div>
                )}
                {(photoLoan.supervisorVerification.guarantorBusinessHomePhotos || []).map((src, idx) => (
                  <div key={`sv-g-${idx}`}>
                    <div className="detail-label">Guarantor Shop/Home {idx + 1}</div>
                    <img src={src} alt={`Guarantor Shop/Home ${idx + 1}`} className="stamp-img" style={{ maxHeight: 200, display: 'block', marginBottom: 6 }} />
                  </div>
                ))}
                {photoLoan.supervisorVerification.guarantorPhoto && (
                  <div><div className="detail-label">Guarantor + Shop/Home</div><img src={photoLoan.supervisorVerification.guarantorPhoto} alt="Guarantor + Shop/Home" className="stamp-img" style={{ maxHeight: 200 }} /></div>
                )}
                {photoLoan.supervisorVerification.guarantorSelfiePhoto && (
                  <div><div className="detail-label">Verifier Selfie (Guarantor)</div><img src={photoLoan.supervisorVerification.guarantorSelfiePhoto} alt="Verifier Selfie (Guarantor)" className="stamp-img" style={{ maxHeight: 200 }} /></div>
                )}
              </div>
            </div>
          )}
        </Modal>
      )}
      {m.isBlocked && <div className="notice warn">Blocked — {m.blockReason}</div>}

      <Section title="Personal details">
        <DetailList
          items={[
            ['Member name', m.name], ['Husband name', m.husbandName], ['Date of birth', m.dob], ['Gender', cap(m.gender)],
            ['Occupation', m.occupation], ['Education', m.education], ['Employee ID', m.employeeCode], ['Joining date', m.joiningDate],
          ]}
        />
      </Section>

      <Section title="Contact & address">
        <DetailList
          items={[
            [
              'Mobile',
              (
                <span>
                  <strong>{m.mobile || '—'}</strong>{m.mobileVerified ? ' ✓ verified' : ''}
                  {latestOldMemberPhone ? (
                    <span style={{ marginLeft: 10, color: '#dc2626', fontWeight: 600, fontSize: '0.88rem' }}>
                      (Old Number: <del>{latestOldMemberPhone}</del>)
                    </span>
                  ) : null}
                </span>
              ),
            ],
            ['Email', m.email],
            ['Address', m.address], ['Area / post office', m.area], ['District / State', `${m.district}, ${m.state}`], ['Pincode', m.pincode],
          ]}
        />
      </Section>

      <Section title={`Phone number history (${(data.phoneHistory || m.phoneHistory || []).length})`}>
        {(data.phoneHistory || m.phoneHistory || []).length === 0 ? (
          <span className="muted">No phone number changes recorded</span>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date & Time</th>
                  <th>Target</th>
                  <th>Old Number</th>
                  <th>New Number</th>
                  <th>Reason</th>
                  <th>Requested By</th>
                  <th>Approved By</th>
                </tr>
              </thead>
              <tbody>
                {(data.phoneHistory || m.phoneHistory || []).map((h, i) => (
                  <tr key={i}>
                    <td data-label="Date">{fmtTime(h.approvedAt || h.requestedAt)}</td>
                    <td data-label="Target"><strong>{h.targetType === 'guarantor' ? 'Guarantor' : 'Member'}</strong></td>
                    <td data-label="Old Number">{h.oldNumber || '—'}</td>
                    <td data-label="New Number"><strong>{h.newNumber}</strong></td>
                    <td data-label="Reason">{h.reason || '—'}</td>
                    <td data-label="Requested By">{h.requestedByCode || '—'}</td>
                    <td data-label="Approved By">{h.approvedByCode || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="KYC & bank">
        <DetailList
          items={[
            ['Aadhaar number', m.aadhaar],
            ['PAN number', m.pan ? `${m.pan}${m.panVerified ? ' ✓ verified' : ''}${m.panHolderName ? ` · Holder: ${m.panHolderName}` : ''}${m.panFromAadhaar ? ' (Aadhaar-linked)' : ''}` : ''],
            ['Voter ID', m.voterId ? `${m.voterId}${m.voterVerified ? ' ✓ verified' : ''}` : ''],
            ['Bank name', m.bankName],
            ['IFSC code', m.ifsc],
            ['Account number', m.accountNumber ? `${m.accountNumber}${m.accountVerified ? ' ✓ verified' : ''}${m.accountHolderName ? ` · Holder: ${m.accountHolderName}` : ''}` : ''],
          ]}
        />
        <MemberVerificationSummary member={m} title="CGPey Verification Snapshot" />
      </Section>

      <Section title={`Documents (${kyc.approved}/${kyc.total} approved)`}>
        {kyc.documents.length === 0 ? (
          <span className="muted">No documents uploaded</span>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Document</th><th>Of</th><th>Status</th><th>Reviewed</th><th>Remark</th></tr></thead>
              <tbody>
                {kyc.documents.map((d) => (
                  <tr key={d.key}>
                    <td data-label="Document">{d.label}</td>
                    <td data-label="Of">{d.who}</td>
                    <td data-label="Status"><span className={`badge ${TONE[d.status]}`}>{LABEL[d.status]}</span></td>
                    <td data-label="Reviewed">{d.reviewedAt ? `${fmtTime(d.reviewedAt)}${d.reviewedByCode ? ` · ${d.reviewedByCode}` : ''}` : '—'}</td>
                    <td data-label="Remark">{d.reason || (d.resubmitted && d.status === 'pending' ? 'Uploaded again' : '—')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div style={{ marginTop: 12 }}>
          <Photos items={[['Member photo', m.memberPhoto], ['Signature', m.signaturePhoto], ['Aadhaar front', m.aadhaarPhoto], ['Aadhaar back', m.aadhaarBackPhoto], ['PAN', m.panPhoto], ['Voter ID', m.voterPhoto], ['Bank passbook', m.passbookPhoto]]} />
        </div>
      </Section>

      <Section title={`Groups (${groups.length})`}>
        {groups.length === 0 ? (
          <span className="muted">This member is not in any group</span>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Group code</th><th>Group name</th><th>Leader</th><th className="num">Members</th><th>Added on</th><th>Added by</th><th>Status</th></tr></thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.id}>
                    <td data-label="Group code"><strong>{g.code}</strong></td>
                    <td data-label="Group name">{g.name}</td>
                    <td data-label="Leader">{g.leaderName}</td>
                    <td data-label="Members" className="num">{g.memberCount}</td>
                    <td data-label="Added on">{fmtTime(g.addedAt)}</td>
                    <td data-label="Added by">{g.addedBy ? `${g.addedBy.name}${g.addedBy.employeeCode ? ` · ${g.addedBy.employeeCode}` : ''}` : '—'}</td>
                    <td data-label="Status"><span className={`badge ${g.isCurrent ? 'green' : 'grey'}`}>{g.statusLabel || (g.isCurrent ? 'Active' : 'Previous / Transferred')}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {groupTransfers.length > 0 && (
        <Section title={`Group transfers (${groupTransfers.length})`}>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Date</th><th>From group</th><th>To group</th><th>Loans moved with the member</th><th>By</th></tr></thead>
              <tbody>
                {groupTransfers.map((t) => (
                  <tr key={t.id}>
                    <td data-label="Date">{fmtTime(t.at)}</td>
                    <td data-label="From">{t.from}</td>
                    <td data-label="To"><strong>{t.to}</strong></td>
                    <td data-label="Loans">{t.loans.length ? t.loans.join(', ') : <span className="muted">none</span>}</td>
                    <td data-label="By">{t.by || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      <Section title={`Loan record (${loans.length})`}>
        {loans.length === 0 ? (
          <span className="muted">No loan requisition for this member yet</span>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Loan ID</th><th>Date</th><th>Type</th><th>Scheme</th><th className="num">Amount</th><th className="num">Cash in hand</th><th className="num">EMI</th><th>Term</th><th>Status</th><th>Details</th><th>Forms &amp; Receipt</th></tr></thead>
              <tbody>
                {loans.map((l) => {
                  const hasForms = Boolean(l.formFrontPhoto || l.formBackPhoto || l.memberForms?.length || l.visitVerification?.photos?.length || l.supervisorVerification || l.business);
                  return (
                    <tr key={l.id}>
                      <td data-label="Loan ID">{l.loanId ? <strong>{l.loanId}</strong> : <span className="muted">Not paid out yet</span>}<div className="muted small">Form {l.formId}{l.receiptNo ? ` · ${l.receiptNo}` : ''}</div></td>
                      <td data-label="Date">{fmtDate(l.loanDate)}</td>
                      <td data-label="Type">{KIND[l.kind] || l.kind}</td>
                      <td data-label="Scheme">{l.scheme}</td>
                      <td data-label="Amount" className="num">{inr(l.amount)}</td>
                      <td data-label="Cash" className="num">{inr(l.cash)}</td>
                      <td data-label="EMI" className="num">{inr(l.emi)}</td>
                      <td data-label="Term">{l.term} installments ({l.mode})</td>
                      <td data-label="Status"><span className={`badge ${l.status === 'approved' ? 'green' : l.status === 'pending' ? 'grey' : 'danger'}`}>{cap(l.status)}</span></td>
                      <td data-label="Details">
                        {l.group && <div>Group {l.group}</div>}
                        {l.product && <div>Product {l.product}</div>}
                        {l.productLoans.map((p, i) => <div key={i}>Product loan: {p.product} = {inr(p.value)} (EMI {inr(p.emi)})</div>)}
                        {l.supervisorVerification?.valueAmount != null && (
                          <div className="small" style={{ color: '#0f766e', fontWeight: 700 }}>
                            Supervisor Value: {inr(l.supervisorVerification.valueAmount)}
                          </div>
                        )}
                        {l.civilCheck?.score && (
                          <div className="small muted">CIBIL: {l.civilCheck.score}</div>
                        )}
                        <div className="muted small">Employee {l.employeeCode}</div>
                      </td>
                      <td data-label="Forms & Receipt">
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {l.paymentId && (
                            <button
                              type="button"
                              className="btn sm primary"
                              onClick={async () => {
                                try {
                                  const res = await api.loanPayments.receiptData(l.paymentId);
                                  if (!res?.payment) return toast.error('Receipt data not found');
                                  if (!printReceipt(res.payment, m.code)) toast.error('Allow pop-ups to print the receipt');
                                } catch (err) {
                                  toast.error(err.message || 'Failed to load receipt');
                                }
                              }}
                            >
                              Print Receipt
                            </button>
                          )}
                          {hasForms && (
                            <button type="button" className="btn sm" onClick={() => setPhotoLoan(l)}>View / Download</button>
                          )}
                          {!l.paymentId && !hasForms && <span className="muted small">—</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title={`Civil checks (${civilChecks.length})`}>
        {civilChecks.length === 0 ? (
          <span className="muted">No civil check recorded</span>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Report date</th><th>Bureau</th><th>Report no.</th><th className="num">Score</th><th>Band</th><th>Remark</th><th>Recorded by</th><th>Recorded on</th></tr></thead>
              <tbody>{civilChecks.map((c, i) => (
                <tr key={c.id || i}>
                  <td data-label="Report date">{fmtDate(c.reportDate)}</td>
                  <td data-label="Bureau">{c.bureau}</td>
                  <td data-label="Report no.">{c.reportNumber || '—'}</td>
                  <td data-label="Score" className="num"><strong>{c.score}</strong></td>
                  <td data-label="Band"><span className={`badge ${c.score >= 700 ? 'green' : c.score >= 650 ? 'grey' : 'danger'}`}>{c.band}</span></td>
                  <td data-label="Remark">{c.remark || '—'}</td>
                  <td data-label="Recorded by">{c.employeeCode ? `${c.employeeCode}${c.employeeName ? ` — ${c.employeeName}` : ''}` : '—'}</td>
                  <td data-label="Recorded on">{c.recordedAt ? fmtTime(c.recordedAt) : '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Guarantor">
        {m.guarantor ? <Person p={m.guarantor} oldPhone={latestOldGuarantorPhone} /> : <span className="muted">No guarantor added yet</span>}
      </Section>

      {m.guarantorHistory?.length > 0 && (
        <Section title="Previous guarantors">
          {m.guarantorHistory.map((h) => (
            <div key={`${h.replacedAt}-${h.aadhaar}`} style={{ marginBottom: 16 }}>
              <div className="field-hint" style={{ marginBottom: 6 }}>
                Replaced on {fmtTime(h.replacedAt)}{h.replacedByCode ? ` by ${h.replacedByCode}` : ''} · Reason: {h.reason || '—'}
              </div>
              <Person p={h} />
            </div>
          ))}
        </Section>
      )}

      <Section title="Nominee">
        {m.nominee ? <Person p={m.nominee} /> : <span className="muted">No nominee added yet</span>}
      </Section>

      <Section title={`Edit record (${editHistory.length})`}>
        {editHistory.length === 0 ? (
          <span className="muted">The details have not been edited since registration</span>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Date & time</th><th>Edited by</th><th>What changed</th></tr></thead>
              <tbody>
                {editHistory.map((h, i) => (
                  <tr key={`${h.at}-${i}`}>
                    <td data-label="Date">{fmtTime(h.at)}</td>
                    <td data-label="Edited by">{h.by || '—'}</td>
                    <td data-label="Changed">
                      {h.changes.map((c) => (
                        <div key={c.field}>
                          <strong>{c.field}</strong>{c.to === 'replaced' && !c.from ? ': replaced' : `: ${c.from || '—'} → ${c.to || '—'}`}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Block history">
        {blockHistory.length === 0 ? (
          <span className="muted">Never blocked</span>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Date & time</th><th>Action</th><th>By</th><th>Reason</th></tr></thead>
              <tbody>
                {blockHistory.map((b) => (
                  <tr key={`${b.at}-${b.action}`}>
                    <td data-label="Date">{fmtTime(b.at)}</td>
                    <td data-label="Action"><span className={`badge ${b.action === 'block' ? 'danger' : 'green'}`}>{b.action === 'block' ? 'Blocked' : 'Unblocked'}</span></td>
                    <td data-label="By">{b.byCode || '—'}</td>
                    <td data-label="Reason">{b.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title={`NPA Visit Selfies (${(data.npaVisitPhotos || []).length})`}>
        {(data.npaVisitPhotos || []).length === 0 ? (
          <span className="muted">No NPA visit selfie photos uploaded</span>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12 }}>
            {(data.npaVisitPhotos || []).map((p) => (
              <div key={p.id} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 10, background: '#f8fafc' }}>
                {p.photo && (
                  <a href={p.photo} target="_blank" rel="noreferrer">
                    <img src={p.photo} alt="NPA Visit Selfie" style={{ width: '100%', height: 150, objectFit: 'cover', borderRadius: 8, marginBottom: 8 }} />
                  </a>
                )}
                <div className="small"><strong>Date:</strong> {p.visitDate || fmtDate(p.createdAt)} {p.visitTime ? `· ${p.visitTime}` : ''}</div>
                <div className="small"><strong>Staff:</strong> {p.employeeCode || '—'}{p.employeeName ? ` (${p.employeeName})` : ''}</div>
                {p.loanId && <div className="small"><strong>Loan:</strong> {p.loanId}</div>}
                {p.remark && <div className="small muted" style={{ marginTop: 4 }}>{p.remark}</div>}
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Activity">
        {timeline.length === 0 ? (
          <span className="muted">No activity recorded</span>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Date & time</th><th>Activity</th><th>By</th><th>Details</th></tr></thead>
              <tbody>
                {timeline.map((t, i) => (
                  <tr key={`${t.at}-${i}`}>
                    <td data-label="Date">{fmtTime(t.at)}</td>
                    <td data-label="Activity">{t.label}</td>
                    <td data-label="By">{t.by || '—'}</td>
                    <td data-label="Details">{t.detail || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
