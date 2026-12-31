import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import FormField from '../components/ui/FormField.jsx';
import { EmptyState, PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import useDebounce from '../hooks/useDebounce.js';
import { useAuth } from '../context/AuthContext.jsx';
import { EmployeeSelect, OtpVerify, PhotoField } from './NewBorrower.jsx';
import { downloadMemberPdf } from '../utils/memberPdf.js';
import { MemberVerificationSummary, PanDetailsCard, PanHolderBadge, VoterDetailsCard, useCgpayKyc } from '../components/CgpayVerifyWidgets.jsx';

const EMPTY = { employeeCode: '', name: '', mobile: '', aadhaar: '', pan: '', voterId: '', photo: '', signature: '', aadhaarPhoto: '', aadhaarBackPhoto: '', panPhoto: '', voterPhoto: '', jointPhoto: '' };

const fromPerson = (p) => ({
  employeeCode: p?.employeeCode || '',
  name: p?.name || '',
  mobile: p?.mobile || '',
  aadhaar: '',
  pan: '',
  voterId: p?.voterId || '',
  photo: p?.photo || '',
  signature: p?.signature || '',
  aadhaarPhoto: p?.aadhaarPhoto || '',
  aadhaarBackPhoto: p?.aadhaarBackPhoto || '',
  panPhoto: p?.panPhoto || '',
  voterPhoto: p?.voterPhoto || '',
  jointPhoto: p?.jointPhoto || '',
});

// One person's form: the guarantor, or the nominee (which has the "same as guarantor" tick box).
function PartySection({ kind, member, onSaved }) {
  const label = kind === 'guarantor' ? 'Guarantor' : 'Nominee';
  const toast = useToast();
  const { user } = useAuth();
  const existing = member[kind];
  // A phone number that was verified with an OTP can only be changed by an admin.
  const phoneLocked = Boolean(existing?.mobile && existing.mobileVerified && !['super_admin', 'admin'].includes(user?.role));
  const [form, setForm] = useState(() => fromPerson(existing));
  const [errors, setErrors] = useState({});
  const [challenge, setChallenge] = useState('');
  const [same, setSame] = useState(Boolean(kind === 'nominee' && existing?.sameAsGuarantor));
  const [saving, setSaving] = useState(false);

  const cgpay = useCgpayKyc({
    aadhaar: form.aadhaar,
    pan: form.pan,
    voterId: form.voterId,
    initialPanHolderName: existing?.panHolderName || '',
    initialPanFromAadhaar: Boolean(existing?.panFromAadhaar),
    initialVoterDetails: existing?.voterDetails || null,
    onPanFromAadhaar: (panVal, holder) => {
      setForm((f) => ({ ...f, pan: panVal, ...(holder && !f.name ? { name: holder } : {}) }));
      setErrors((er) => ({ ...er, pan: undefined }));
    },
  });

  // A different member (or fresh data after a save) resets the form.
  useEffect(() => {
    setForm(fromPerson(member[kind]));
    setSame(Boolean(kind === 'nominee' && member[kind]?.sameAsGuarantor));
    setChallenge('');
    setErrors({});
  }, [member, kind]);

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
  // The saved number stays verified as long as it is not changed.
  const mobileVerified = Boolean(challenge) || Boolean(existing?.mobileVerified && form.mobile && form.mobile === existing.mobile);
  const noGuarantor = kind === 'nominee' && !member.guarantor;
  // The guarantor can be added by the branch; after that only an admin edits it.
  const isAdminUser = ['super_admin', 'admin'].includes(user?.role);
  // a guarantor that came over from the old system is completed by the branch: what is already filled in stays, the rest is added
  const completing = kind === 'guarantor' && Boolean(existing?.name) && !isAdminUser && (member.missingDetails || []).some((d) => d.key === 'guarantor');
  const lockedGuarantor = kind === 'guarantor' && Boolean(existing?.name) && !isAdminUser && !completing;
  const blocked = Boolean(member.isBlocked);

  async function submit(e) {
    e.preventDefault();
    const found = {};
    if (!form.employeeCode) found.employeeCode = 'Select the employee';
    let payload;
    if (same) {
      payload = { employeeCode: form.employeeCode, sameAsGuarantor: true };
    } else {
      if (form.name.trim().length < 2) found.name = `${label} name is required`;
      if (form.mobile && !mobileValid) found.mobile = 'Enter a valid 10-digit mobile number';
      else if (form.mobile && !mobileVerified) found.mobile = 'Verify the phone number with an OTP, or clear the number';
      if (!/^\d{12}$/.test(form.aadhaar)) found.aadhaar = existing && !form.aadhaar ? 'Re-enter the 12-digit Aadhaar number to save' : 'Enter the 12-digit Aadhaar number';
      if (form.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(form.pan)) found.pan = 'Enter a valid PAN (e.g. ABCDE1234F)';
      else if (form.pan && form.pan[3] !== 'P') found.pan = 'A PAN of an individual has P as the 4th letter';
      if (!form.photo) found.photo = `${label} photo is required`;
      if (!form.signature) found.signature = 'Signature is required';
      if (!form.aadhaarPhoto) found.aadhaarPhoto = 'Aadhaar front photo is required';
      if (!form.aadhaarBackPhoto) found.aadhaarBackPhoto = 'Aadhaar back photo is required';
      if (form.pan && !form.panPhoto) found.panPhoto = 'PAN photo is required when a PAN is given';
      if (kind === 'guarantor' && !form.jointPhoto) found.jointPhoto = 'The joint photo of the member and the guarantor is required';
      payload = { ...form, ...cgpay.submissionMeta, mobileChallengeId: challenge || undefined };
    }
    setErrors(found);
    if (Object.keys(found).length) return toast.error('Please correct the highlighted fields');

    setSaving(true);
    try {
      const save = kind === 'guarantor' ? api.members.saveGuarantor : api.members.saveNominee;
      await save(member.id, payload);
      toast.success(same ? 'Nominee set as the guarantor' : `${label} saved`);
      await onSaved();
    } catch (err) {
      setErrors(err.errors || {});
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <div className="panel" style={{ padding: 18, marginBottom: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <h3 className="section-title" style={{ flex: 1 }}>{label} details</h3>
          {existing && <span className="badge green">Saved</span>}
        </div>

        {kind === 'nominee' && (
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
            <input type="checkbox" checked={same} disabled={noGuarantor} onChange={(e) => setSame(e.target.checked)} />
            <span>
              Nominee is the same person as the guarantor
              {noGuarantor && <span className="muted"> (save the guarantor first)</span>}
            </span>
          </label>
        )}
        {same && member.guarantor && (
          <div className="notice" style={{ marginBottom: 12 }}>
            The nominee will be <strong>{member.guarantor.name}</strong> (the guarantor). The nominee fields are not needed. Untick the box to enter a different nominee.
          </div>
        )}

        {lockedGuarantor && <div className="notice warn" style={{ marginBottom: 12 }}>The guarantor is saved. Only an admin can edit or change the guarantor.</div>}
        {completing && <div className="notice" style={{ marginBottom: 12 }}>This guarantor came from the old system with the name only. Add the Aadhaar number and the documents. Once saved, only an admin can change them.</div>}
        <fieldset disabled={lockedGuarantor} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div className="form-grid">
          <EmployeeSelect
            id={`${kind}-employee`}
            branch={member.branchId}
            value={form.employeeCode}
            error={errors.employeeCode}
            onChange={(code) => { setForm((f) => ({ ...f, employeeCode: code })); setErrors((er) => ({ ...er, employeeCode: undefined })); }}
          />
          {!same && (
            <>
              <FormField id={`${kind}-name`} label={`${label} name`} required error={errors.name}>
                <input id={`${kind}-name`} value={form.name} onChange={set('name')} maxLength={80} />
              </FormField>
              <FormField id={`${kind}-mobile`} label="Phone number" error={errors.mobile} hint={phoneLocked ? 'Verified number. Only an admin can change it' : 'Optional. If entered, it must be verified with an OTP'}>
                <input id={`${kind}-mobile`} value={form.mobile} onChange={setDigits('mobile', 10)} inputMode="numeric" maxLength={10} disabled={phoneLocked} />
                {form.mobile && (
                  <OtpVerify id={`${kind}-otp`} label="Phone number" purpose="mobile" value={form.mobile} valid={mobileValid} mobile={form.mobile}
                    verified={mobileVerified} onVerified={setChallenge} onReset={resetChallenge} />
                )}
              </FormField>
              <FormField id={`${kind}-aadhaar`} label="Aadhaar number" required error={errors.aadhaar}
                hint={cgpay.aadhaarBusy ? 'Checking Aadhaar-linked PAN…' : (cgpay.aadhaarPanMsg || (existing ? `Saved: ${existing.aadhaar}. Enter it again to save changes.` : undefined))}>
                <input id={`${kind}-aadhaar`} value={form.aadhaar} onChange={setDigits('aadhaar', 12)} inputMode="numeric" maxLength={12} />
              </FormField>
              <FormField id={`${kind}-pan`} label="PAN number" error={errors.pan} hint={
                  cgpay.panFromAadhaar ? 'Auto-fetched from Aadhaar (locked).'
                    : /^[A-Z]{5}\d{4}[A-Z]$/.test(form.pan)
                      ? (form.pan[3] === 'P' ? '✓ PAN format is valid' : 'A PAN of an individual has P as the 4th letter')
                      : existing?.pan ? `Saved: ${existing.pan}${existing.panVerified ? ' (verified)' : ''}. Enter it again to keep it.` : 'Optional. Format: ABCDE1234F'
                }>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input id={`${kind}-pan`} value={form.pan} maxLength={10} readOnly={cgpay.panFromAadhaar}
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
              <FormField id={`${kind}-voter`} label="Voter ID number" error={errors.voterId} hint="Optional. Verify to load Election Registry details.">
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input id={`${kind}-voter`} value={form.voterId} maxLength={20} style={{ flex: 1 }}
                    onChange={(e) => setForm((f) => ({ ...f, voterId: e.target.value.toUpperCase().replace(/[^A-Z0-9/-]/g, '').slice(0, 20) }))} />
                  {form.voterId.length >= 6 && (
                    <button type="button" className="btn sm secondary" disabled={cgpay.voterBusy} onClick={() => cgpay.verifyVoter(form.voterId, true)}>
                      {cgpay.voterBusy ? '…' : cgpay.voterVerified ? '✓ Verified' : 'Verify Voter ID'}
                    </button>
                  )}
                </div>
                <VoterDetailsCard details={cgpay.voterDetails} busy={cgpay.voterBusy} error={cgpay.voterError} />
              </FormField>
            </>
          )}
        </div>

        {!same && (
          <>
            <h3 className="section-title">Photos</h3>
            <div className="form-grid">
              <PhotoField id={`${kind}-photo`} label={`${label} photo`} required value={form.photo} error={errors.photo} onChange={setPhoto('photo')} />
              <PhotoField id={`${kind}-signature`} label="Signature" required value={form.signature} error={errors.signature} onChange={setPhoto('signature')} />
              <PhotoField id={`${kind}-aadhaarPhoto`} label="Aadhaar front photo" required value={form.aadhaarPhoto} error={errors.aadhaarPhoto} onChange={setPhoto('aadhaarPhoto')} />
              <PhotoField id={`${kind}-aadhaarBackPhoto`} label="Aadhaar back photo" required value={form.aadhaarBackPhoto} error={errors.aadhaarBackPhoto} onChange={setPhoto('aadhaarBackPhoto')} />
              <PhotoField id={`${kind}-panPhoto`} label="PAN photo" required={Boolean(form.pan)} value={form.panPhoto} error={errors.panPhoto} onChange={setPhoto('panPhoto')} />
              <PhotoField id={`${kind}-voterPhoto`} label="Voter ID photo" value={form.voterPhoto} error={errors.voterPhoto} onChange={setPhoto('voterPhoto')} />
              <PhotoField id={`${kind}-jointPhoto`} label={`Member & ${label.toLowerCase()} joint photo${kind === 'guarantor' ? '' : ' (optional)'}`} required={kind === 'guarantor'} value={form.jointPhoto} error={errors.jointPhoto} onChange={setPhoto('jointPhoto')} />
            </div>
          </>
        )}

        </fieldset>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
          <button type="submit" className="btn primary" disabled={saving || noGuarantor || blocked || lockedGuarantor}>
            {saving ? 'Saving…' : same ? 'Save nominee (same as guarantor)' : `Save ${label.toLowerCase()}`}
          </button>
        </div>
        {existing && <MemberVerificationSummary member={existing} title={`Saved ${label} Verification Summary`} />}
      </div>
    </form>
  );
}

// Guarantor and nominee are added together, on one page, for a chosen member.
export default function GuarantorNominee() {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [member, setMember] = useState(null);
  const q = useDebounce(search);
  const [params] = useSearchParams();

  // opened from Complete details of a member: that member is chosen already
  useEffect(() => {
    const id = params.get('member');
    if (id) open(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (member) return undefined;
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
  }, [q, member]);

  async function open(id) {
    try {
      setMember((await api.members.get(id)).member);
    } catch (err) {
      toast.error(err.message);
    }
  }
  const refresh = useCallback(async () => {
    if (member) setMember((await api.members.get(member.id)).member);
  }, [member]);

  if (!member) {
    return (
      <>
        <PageHeader title="Guarantor & Nominee Detail" description="Choose the member, then add the guarantor and the nominee on the same page." />
        <div className="panel">
          <div className="toolbar">
            <input type="search" className="toolbar-search" placeholder="Search by name, member code, form ID, mobile, last 4 digits of Aadhaar or PAN (guarantor details too)"
              value={search} onChange={(e) => setSearch(e.target.value)} autoFocus aria-label="Search member" />
          </div>
          {searching && !results.length ? (
            <Spinner label="Searching…" />
          ) : results.length === 0 ? (
            <EmptyState title="No members found" description="Register the borrower first under New Borrower." />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Member code</th><th>Name</th><th>Branch</th><th>Mobile</th><th>Guarantor</th><th>Nominee</th><th className="actions-col">Actions</th></tr></thead>
                <tbody>
                  {results.map((m) => (
                    <tr key={m.id}>
                      <td data-label="Code"><strong>{m.code}</strong></td>
                      <td data-label="Name">{m.name}{m.matchedVia === 'guarantor' && <div className="muted small">found via guarantor</div>}</td>
                      <td data-label="Branch">{m.branch?.name || '—'}</td>
                      <td data-label="Mobile">{m.mobile}</td>
                      <td data-label="Guarantor">{m.hasGuarantor ? 'Added' : 'Pending'}</td>
                      <td data-label="Nominee">{m.hasNominee ? 'Added' : 'Pending'}</td>
                      <td data-label="Actions" className="actions-col"><button className="btn sm primary" onClick={() => open(m.id)}>Select</button></td>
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

  return (
    <>
      <PageHeader
        title="Guarantor & Nominee Detail"
        description={`${member.name} (${member.code}) — Form ID ${member.formId}`}
        actions={
          <>
            <button className="btn" onClick={() => downloadMemberPdf(member)}>Download PDF</button>
            <button className="btn" onClick={() => setMember(null)}>Change member</button>
          </>
        }
      />
      {member.isBlocked && (
        <div className="notice warn">
          This member is blocked{member.blockReason ? ` — ${member.blockReason}` : ''}. No changes can be made until the member is unblocked.
        </div>
      )}
      <PartySection kind="guarantor" member={member} onSaved={refresh} />
      <PartySection kind="nominee" member={member} onSaved={refresh} />
    </>
  );
}
