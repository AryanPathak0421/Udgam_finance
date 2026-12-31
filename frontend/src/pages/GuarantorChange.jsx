import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import FormField from '../components/ui/FormField.jsx';
import Modal from '../components/ui/Modal.jsx';
import { DetailList, EmptyState, PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import useDebounce from '../hooks/useDebounce.js';
import { EmployeeSelect, OtpVerify, PhotoField } from './NewBorrower.jsx';
import { downloadMemberPdf } from '../utils/memberPdf.js';
import { MemberVerificationSummary, PanDetailsCard, PanHolderBadge, VoterDetailsCard, useCgpayKyc } from '../components/CgpayVerifyWidgets.jsx';

const EMPTY = { employeeCode: '', name: '', mobile: '', aadhaar: '', pan: '', voterId: '', photo: '', signature: '', aadhaarPhoto: '', aadhaarBackPhoto: '', panPhoto: '', voterPhoto: '', jointPhoto: '', reason: '' };
const fmtTime = (d) => (d ? new Date(d).toLocaleString('en-IN') : '—');
const MANAGERS = ['super_admin', 'admin', 'branch_manager'];

function PersonCard({ title, p, note }) {
  return (
    <div className="panel" style={{ padding: 16 }}>
      <h3 className="section-title">
        {title}{' '}
        {p.deceasedOn && <span className="badge danger" style={{ marginLeft: 8 }}>Deceased ({new Date(p.deceasedOn).toLocaleDateString('en-IN')})</span>}
      </h3>
      {note && <div className="field-hint" style={{ marginBottom: 8 }}>{note}</div>}
      {p.deceasedOn && p.deathRemark && (
        <div className="small" style={{ marginBottom: 8, color: '#b91c1c' }}>
          Death Remark: {p.deathRemark}{p.deathRecordedByCode ? ` (Recorded by ${p.deathRecordedByCode})` : ''}
        </div>
      )}
      <DetailList items={[['Name', p.name], ['Phone', p.mobile ? `${p.mobile}${p.mobileVerified ? ' ✓' : ''}` : ''], ['Aadhaar', p.aadhaar], ['PAN', p.pan ? `${p.pan}${p.panVerified ? ' ✓ verified' : ''}${p.panHolderName ? ` (${p.panHolderName})` : ''}` : ''], ['Voter ID', p.voterId || ''], ['Employee ID', p.employeeCode]]} />
      <MemberVerificationSummary member={p} title="Saved Verification Details" />
      <div className="stamp-view sign-row" style={{ marginTop: 12 }}>
        {[['Photo', p.photo], ['Signature', p.signature], ['Aadhaar front', p.aadhaarPhoto], ['Aadhaar back', p.aadhaarBackPhoto], ['PAN', p.panPhoto], ['Voter ID', p.voterPhoto], ['Joint photo', p.jointPhoto], ...(p.deathCertificate ? [['Death Certificate', p.deathCertificate]] : [])].map(([l, src]) => (
          <div key={l}>
            <div className="detail-label">{l}</div>
            {src ? <img src={src} alt={l} className="stamp-img" /> : <span className="muted">—</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function GuarantorChange() {
  const toast = useToast();
  const { user } = useAuth();
  const isManager = MANAGERS.includes(user?.role);
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [pendingList, setPendingList] = useState([]);
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [decidingId, setDecidingId] = useState('');
  const [memberLookupCode, setMemberLookupCode] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookedUpKyc, setLookedUpKyc] = useState(null);
  const [member, setMember] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [challenge, setChallenge] = useState('');
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(false);
  const q = useDebounce(search);

  const cgpay = useCgpayKyc({
    aadhaar: form.aadhaar,
    pan: form.pan,
    voterId: form.voterId,
    onPanFromAadhaar: (panVal, holder) => {
      setForm((f) => ({ ...f, pan: panVal, ...(holder && !f.name ? { name: holder } : {}) }));
      setErrors((er) => ({ ...er, pan: undefined }));
    },
  });

  const loadPending = useCallback(() => {
    api.members
      .pendingGuarantorChanges()
      .then((r) => setPendingList(r.items || []))
      .catch(() => setPendingList([]));
  }, []);

  useEffect(() => {
    loadPending();
  }, [loadPending]);

  useEffect(() => {
    const mid = searchParams.get('memberId');
    if (mid && !member) {
      choose(mid);
    }
  }, [searchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (member) return undefined;
    let live = true;
    setSearching(true);
    api.members
      .list({ q, limit: 10 })
      .then((r) => live && setResults(r.items.filter((x) => x.hasGuarantor || !q)))
      .catch(() => live && setResults([]))
      .finally(() => live && setSearching(false));
    return () => {
      live = false;
    };
  }, [q, member]);

  async function choose(id) {
    try {
      const r = await api.members.get(id);
      setMember(r.member);
      setForm(EMPTY);
      setErrors({});
      setChallenge('');
      setChanged(false);
      setLookedUpKyc(null);
      setMemberLookupCode('');
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function fetchNewGuarantorByMemberId() {
    const code = memberLookupCode.trim().toUpperCase();
    if (!code) return toast.error('Enter a Member ID / Code to look up');
    setLookupBusy(true);
    try {
      const list = await api.members.list({ q: code, limit: 5 });
      const hit = (list.items || []).find((x) => String(x.code).toUpperCase() === code) || list.items?.[0];
      if (!hit) return toast.error(`No member found for "${code}"`);
      const detail = await api.members.get(hit.id);
      const gm = detail.member;
      setLookedUpKyc(gm);
      setForm((f) => ({
        ...f,
        name: gm.name || f.name,
        aadhaar: /^\d{12}$/.test(gm.aadhaar || '') ? gm.aadhaar : f.aadhaar,
        pan: gm.pan && !String(gm.pan).includes('X') ? gm.pan : f.pan,
        voterId: gm.voterId || f.voterId,
        photo: gm.memberPhoto || gm.photo || f.photo,
        signature: gm.signaturePhoto || f.signature,
        aadhaarPhoto: gm.aadhaarPhoto || f.aadhaarPhoto,
        aadhaarBackPhoto: gm.aadhaarBackPhoto || f.aadhaarBackPhoto,
        panPhoto: gm.panPhoto || f.panPhoto,
        voterPhoto: gm.voterPhoto || f.voterPhoto,
      }));
      toast.success(`Loaded details & KYC for ${gm.code} (${gm.name})`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLookupBusy(false);
    }
  }

  async function handleDecide(id, decision, reason = '') {
    setDecidingId(id);
    try {
      const res = await api.members.decideGuarantorChange(id, { decision, ...(reason ? { reason } : {}) });
      toast.success(res.message || 'Updated');
      setRejectTarget(null);
      setRejectReason('');
      loadPending();
      if (member && member.id === id) {
        const r = await api.members.get(id);
        setMember(r.member);
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDecidingId('');
    }
  }

  const set = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setErrors((er) => ({ ...er, [key]: undefined }));
  };
  const setDigits = (key, len) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value.replace(/\D/g, '').slice(0, len) }));
    setErrors((er) => ({ ...er, [key]: undefined }));
  };
  const setPhoto = (key) => (v) => {
    setForm((f) => ({ ...f, [key]: v }));
    setErrors((er) => ({ ...er, [key]: undefined }));
  };
  const resetChallenge = useCallback(() => setChallenge(''), []);
  const mobileValid = /^[6-9]\d{9}$/.test(form.mobile);

  async function submit(e) {
    e.preventDefault();
    const found = {};
    if (!form.employeeCode) found.employeeCode = 'Select the employee';
    if (form.name.trim().length < 2) found.name = 'Guarantor name is required';
    if (form.mobile && !mobileValid) found.mobile = 'Enter a valid 10-digit mobile number';
    else if (form.mobile && !challenge) found.mobile = 'Verify the phone number with an OTP, or clear the number';
    if (!/^\d{12}$/.test(form.aadhaar)) found.aadhaar = 'Enter the 12-digit Aadhaar number';
    if (form.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(form.pan)) found.pan = 'Enter a valid PAN (e.g. ABCDE1234F)';
    else if (form.pan && form.pan[3] !== 'P') found.pan = 'A PAN of an individual has P as the 4th letter';
    if (!form.photo) found.photo = 'Guarantor photo is required';
    if (!form.signature) found.signature = 'Signature is required';
    if (!form.aadhaarPhoto) found.aadhaarPhoto = 'Aadhaar front photo is required';
    if (!form.aadhaarBackPhoto) found.aadhaarBackPhoto = 'Aadhaar back photo is required';
    if (form.pan && !form.panPhoto) found.panPhoto = 'PAN photo is required when a PAN is given';
    if (!form.jointPhoto) found.jointPhoto = 'Member & guarantor joint photo is required';
    if (form.reason.trim().length < 3) found.reason = 'Enter the reason for the change';
    setErrors(found);
    if (Object.keys(found).length) return toast.error('Please correct the highlighted fields');

    setSaving(true);
    try {
      const res = await api.members.changeGuarantor(member.id, { ...form, ...cgpay.submissionMeta, reason: form.reason.trim(), mobileChallengeId: challenge || undefined });
      toast.success(res.message || 'New guarantor saved and sent for BM/Admin approval');
      const r = await api.members.get(member.id);
      setMember(r.member);
      setForm(EMPTY);
      setChallenge('');
      setChanged(true);
      loadPending();
    } catch (err) {
      setErrors(err.errors || {});
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  // ---- step 1: member code search ------------------------------------------------------------
  if (!member) {
    return (
      <>
        <PageHeader title="Guarantor Change" description="Search the member by member code to see the details and change the guarantor." />
        {pendingList.length > 0 && (
          <div className="panel" style={{ padding: 16, marginBottom: 14 }}>
            <h3 className="section-title">Pending BM / Admin Approval ({pendingList.length})</h3>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th>Member</th><th>Branch</th><th>Old Guarantor</th><th>New Guarantor</th><th>Reason / By</th><th className="actions-col">Actions</th></tr>
                </thead>
                <tbody>
                  {pendingList.map((item) => (
                    <tr key={item.id}>
                      <td><strong>{item.code}</strong><div className="small">{item.name}</div></td>
                      <td>{item.branch?.name || '—'}</td>
                      <td>
                        {item.oldGuarantor?.name || '—'}
                        {item.oldGuarantor?.deceasedOn && <span className="badge danger" style={{ marginLeft: 6 }}>Deceased</span>}
                      </td>
                      <td>
                        <strong>{item.guarantorChangeRequest?.newGuarantor?.name || '—'}</strong>
                        <div className="small">{item.guarantorChangeRequest?.newGuarantor?.aadhaar || ''}</div>
                      </td>
                      <td>
                        <div className="small">{item.guarantorChangeRequest?.reason}</div>
                        <div className="small muted">by {item.guarantorChangeRequest?.requestedByCode || '—'}</div>
                      </td>
                      <td className="actions-col">
                        <div className="row-actions">
                          <button className="btn sm" onClick={() => choose(item.id)}>View</button>
                          {isManager && (
                            <>
                              <button className="btn sm primary" disabled={decidingId === item.id} onClick={() => handleDecide(item.id, 'approve')}>Approve</button>
                              <button className="btn sm danger-outline" disabled={decidingId === item.id} onClick={() => { setRejectTarget(item); setRejectReason(''); }}>Reject</button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        <div className="panel">
          <div className="toolbar">
            <input type="search" className="toolbar-search" placeholder="Search by name, member code, form ID, mobile, last 4 digits of Aadhaar or PAN (guarantor details too)" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus aria-label="Search member" />
          </div>
          {searching && !results.length ? (
            <Spinner label="Searching…" />
          ) : results.length === 0 ? (
            <EmptyState title="No members found" description="Only members who already have a guarantor can be changed." />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Member code</th><th>Name</th><th>Branch</th><th>Mobile</th><th className="actions-col">Actions</th></tr></thead>
                <tbody>
                  {results.map((m) => (
                    <tr key={m.id}>
                      <td data-label="Code"><strong>{m.code}</strong></td>
                      <td data-label="Name">{m.name}</td>
                      <td data-label="Branch">{m.branch?.name || '—'}</td>
                      <td data-label="Mobile">{m.mobile}</td>
                      <td data-label="Actions" className="actions-col"><button className="btn sm primary" onClick={() => choose(m.id)}>Select</button></td>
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

  // ---- step 2: details + change -----------------------------------------------------------------
  const history = member.guarantorHistory || [];
  return (
    <>
      <PageHeader
        title="Guarantor Change"
        description={`${member.name} (${member.code}) — Form ID ${member.formId}`}
        actions={
          <>
            <button className="btn" onClick={() => downloadMemberPdf(member)}>Download PDF</button>
            <button className="btn" onClick={() => { setMember(null); setSearchParams({}); }}>Change member</button>
          </>
        }
      />
      {changed && <div className="notice ok">New guarantor saved and sent for BM/Admin approval. Once approved, the old guarantor and death certificate stay in history and new loans will be allowed.</div>}
      {member.guarantorChangeRequest?.status === 'pending' && (
        <div className="notice warn" style={{ marginBottom: 14 }}>
          <div><strong>Pending BM Approval:</strong> New guarantor <strong>{member.guarantorChangeRequest.newGuarantor?.name}</strong> (requested by {member.guarantorChangeRequest.requestedByCode || '—'} — {member.guarantorChangeRequest.reason}).</div>
          {isManager && (
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button className="btn sm primary" disabled={decidingId === member.id} onClick={() => handleDecide(member.id, 'approve')}>Approve Guarantor Change</button>
              <button className="btn sm danger-outline" disabled={decidingId === member.id} onClick={() => { setRejectTarget(member); setRejectReason(''); }}>Reject</button>
            </div>
          )}
        </div>
      )}
      {member.guarantorChangeRequest?.status === 'rejected' && (
        <div className="notice danger" style={{ marginBottom: 14 }}>
          <strong>Last Guarantor Change Rejected:</strong> {member.guarantorChangeRequest.rejectReason || '—'}
        </div>
      )}

      <div className="panel" style={{ padding: 16, marginBottom: 14 }}>
        <h3 className="section-title">Member details</h3>
        <div style={{ display: 'flex', gap: 20, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          {(member.photo || member.memberPhoto) && (
            <div style={{ textAlign: 'center' }}>
              <div className="detail-label" style={{ marginBottom: 4 }}>Member Photo</div>
              <img
                src={member.photo || member.memberPhoto}
                alt="Member"
                style={{ width: 100, height: 100, objectFit: 'cover', borderRadius: 8, border: '2px solid #0284c7' }}
              />
            </div>
          )}
          <div style={{ flex: 1, minWidth: 260 }}>
            <DetailList
              items={[
                ['Member code', member.code], ['Branch', member.branch ? `${member.branch.code} — ${member.branch.name}` : ''],
                ['Mobile', member.mobile], ['Aadhaar', member.aadhaar],
                ['Address', `${member.address}, ${member.district}, ${member.state} - ${member.pincode}`], ['Employee ID', member.employeeCode],
              ]}
            />
          </div>
        </div>
      </div>

      {!member.guarantor ? (
        <div className="notice">This member has no guarantor yet. Add one under <strong>Guarantor Detail</strong> first.</div>
      ) : (
        <>
          <PersonCard title="Current guarantor" p={member.guarantor} note={`Added ${fmtTime(member.guarantor.savedAt)}`} />

          {member.isBlocked && (
            <div className="notice warn" style={{ marginTop: 14 }}>
              This member is blocked{member.blockReason ? ` — ${member.blockReason}` : ''}. The guarantor cannot be changed until the member is unblocked.
            </div>
          )}
          <form onSubmit={submit} noValidate style={{ marginTop: 14 }}>
            <div className="panel" style={{ padding: 18, marginBottom: 14 }}>
              <h3 className="section-title">New guarantor</h3>
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 14, padding: 12, background: '#f8fafc', borderRadius: 8, border: '1px solid #e2e8f0' }}>
                <div style={{ flex: 1, minWidth: 220 }}>
                  <FormField id="memberLookup" label="New Guarantor Member ID (Optional — auto-fill details & KYC)">
                    <input
                      id="memberLookup"
                      value={memberLookupCode}
                      onChange={(e) => setMemberLookupCode(e.target.value.toUpperCase())}
                      placeholder="Enter Member Code (e.g. UD11524)"
                    />
                  </FormField>
                </div>
                <button type="button" className="btn secondary" disabled={lookupBusy} onClick={fetchNewGuarantorByMemberId}>
                  {lookupBusy ? 'Fetching…' : 'Fetch Member & KYC'}
                </button>
              </div>
              {lookedUpKyc && (
                <div style={{ marginBottom: 14 }}>
                  <MemberVerificationSummary member={lookedUpKyc} title={`KYC Summary — ${lookedUpKyc.code} (${lookedUpKyc.name})`} />
                </div>
              )}
              <div className="form-grid">
                <EmployeeSelect branch={member.branchId} value={form.employeeCode} error={errors.employeeCode}
                  onChange={(code) => { setForm((f) => ({ ...f, employeeCode: code })); setErrors((er) => ({ ...er, employeeCode: undefined })); }} />
                <FormField id="name" label="Guarantor name" required error={errors.name}>
                  <input id="name" value={form.name} onChange={set('name')} maxLength={80} />
                </FormField>
                <FormField id="mobile" label="Phone number" error={errors.mobile} hint="Optional. If entered, it must be verified with an OTP">
                  <input id="mobile" value={form.mobile} onChange={setDigits('mobile', 10)} inputMode="numeric" maxLength={10} />
                  {form.mobile && (
                    <OtpVerify id="gmobile" label="Phone number" purpose="mobile" value={form.mobile} valid={mobileValid} mobile={form.mobile}
                      verified={Boolean(challenge)} onVerified={setChallenge} onReset={resetChallenge} />
                  )}
                </FormField>
                <FormField id="aadhaar" label="Aadhaar number" required error={errors.aadhaar}
                  hint={cgpay.aadhaarBusy ? 'Checking Aadhaar-linked PAN…' : (cgpay.aadhaarPanMsg || undefined)}>
                  <input id="aadhaar" value={form.aadhaar} onChange={setDigits('aadhaar', 12)} inputMode="numeric" maxLength={12} />
                </FormField>
                <FormField id="pan" label="PAN number" error={errors.pan} hint={cgpay.panFromAadhaar ? 'Auto-fetched from Aadhaar (locked).' : /^[A-Z]{5}\d{4}[A-Z]$/.test(form.pan) && form.pan[3] === 'P' ? '✓ PAN format is valid' : 'Optional. Format: ABCDE1234F'}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input id="pan" value={form.pan} maxLength={10} readOnly={cgpay.panFromAadhaar}
                      style={{ flex: 1, background: cgpay.panFromAadhaar ? '#eff6ff' : undefined }}
                      onChange={(e) => { if (!cgpay.panFromAadhaar) setForm((f) => ({ ...f, pan: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) })); }} />
                    {/^[A-Z]{5}\d{4}[A-Z]$/.test(form.pan) && !cgpay.panFromAadhaar && (
                      <button type="button" className="btn sm secondary" disabled={cgpay.panBusy} onClick={() => cgpay.verifyPanNumber(form.pan, true)}>
                        {cgpay.panBusy ? '…' : cgpay.panVerified ? '✓ Verified' : 'Verify PAN'}
                      </button>
                    )}
                  </div>
                  <PanHolderBadge busy={cgpay.panBusy} holderName={cgpay.panHolderName} lockedFromAadhaar={cgpay.panFromAadhaar} error={cgpay.panError} />
                  <PanDetailsCard details={cgpay.panDetails} />
                </FormField>
                <FormField id="voterId" label="Voter ID number" error={errors.voterId} hint="Optional. Verify to load backend Voter details.">
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input id="voterId" value={form.voterId} maxLength={20} style={{ flex: 1 }}
                      onChange={(e) => setForm((f) => ({ ...f, voterId: e.target.value.toUpperCase().replace(/[^A-Z0-9/-]/g, '').slice(0, 20) }))} />
                    {form.voterId.length >= 6 && (
                      <button type="button" className="btn sm secondary" disabled={cgpay.voterBusy} onClick={() => cgpay.verifyVoter(form.voterId, true)}>
                        {cgpay.voterBusy ? '…' : cgpay.voterVerified ? '✓ Verified' : 'Verify Voter ID'}
                      </button>
                    )}
                  </div>
                  <VoterDetailsCard details={cgpay.voterDetails} busy={cgpay.voterBusy} error={cgpay.voterError} />
                </FormField>
                <FormField id="reason" label="Reason for change" required error={errors.reason} className="span-2">
                  <input id="reason" value={form.reason} onChange={set('reason')} maxLength={200} />
                </FormField>
              </div>
              <h3 className="section-title">Photos (Member &amp; Guarantor Own + Joint Photos)</h3>
              <div className="form-grid">
                <PhotoField id="photo" label="Guarantor own photo *" required value={form.photo} error={errors.photo} onChange={setPhoto('photo')} />
                <PhotoField id="jointPhoto" label="Member & guarantor joint photo *" required value={form.jointPhoto} error={errors.jointPhoto} onChange={setPhoto('jointPhoto')} />
                <PhotoField id="signature" label="Signature *" required value={form.signature} error={errors.signature} onChange={setPhoto('signature')} />
                <PhotoField id="aadhaarPhoto" label="Aadhaar front photo *" required value={form.aadhaarPhoto} error={errors.aadhaarPhoto} onChange={setPhoto('aadhaarPhoto')} />
                <PhotoField id="aadhaarBackPhoto" label="Aadhaar back photo *" required value={form.aadhaarBackPhoto} error={errors.aadhaarBackPhoto} onChange={setPhoto('aadhaarBackPhoto')} />
                <PhotoField id="panPhoto" label="PAN photo" required={Boolean(form.pan)} value={form.panPhoto} error={errors.panPhoto} onChange={setPhoto('panPhoto')} />
                <PhotoField id="voterPhoto" label="Voter ID photo" value={form.voterPhoto} error={errors.voterPhoto} onChange={setPhoto('voterPhoto')} />
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="submit" className="btn primary" disabled={saving || member.isBlocked}>{saving ? 'Saving…' : 'Save & Send for BM Approval'}</button>
            </div>
          </form>
        </>
      )}

      {rejectTarget && (
        <Modal
          open
          title={`Reject Guarantor Change — ${rejectTarget.code}`}
          onClose={() => setRejectTarget(null)}
          busy={Boolean(decidingId)}
          footer={
            <>
              <button className="btn" onClick={() => setRejectTarget(null)}>Cancel</button>
              <button
                className="btn danger-outline"
                disabled={Boolean(decidingId) || rejectReason.trim().length < 3}
                onClick={() => handleDecide(rejectTarget.id, 'reject', rejectReason.trim())}
              >
                Reject
              </button>
            </>
          }
        >
          <FormField id="gcr-reject" label="Reason for rejection" required>
            <input id="gcr-reject" value={rejectReason} maxLength={200} autoFocus onChange={(e) => setRejectReason(e.target.value)} />
          </FormField>
        </Modal>
      )}

      {history.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <h3 className="section-title">Previous guarantors</h3>
          <div style={{ display: 'grid', gap: 12 }}>
            {history.map((h) => (
              <PersonCard
                key={`${h.replacedAt}-${h.aadhaar}`}
                title={`${h.name}`}
                p={h}
                note={`Replaced on ${fmtTime(h.replacedAt)}${h.replacedByCode ? ` by ${h.replacedByCode}` : ''} · Reason: ${h.reason || '—'}`}
              />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
