import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.js';
import FormField from '../components/ui/FormField.jsx';
import Modal from '../components/ui/Modal.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import { Link } from 'react-router-dom';
import { OtpVerify, PhotoField } from './NewBorrower.jsx';
import { BankHolderCard, IFSC_REGEX, InlineAadhaarOkyc, PanDetailsCard, PanHolderBadge, VoterDetailsCard, useCgpayKyc } from '../components/CgpayVerifyWidgets.jsx';

// the optional details that are taken whether or not they were missing
const OPTIONAL = ['aadhaarBackPhoto', 'pan', 'voterId', 'voterPhoto'];
// A member imported from the old system: the branch fills in the details that are missing. A detail that is already there is changed only by an admin
// (under Edit details); the mobile number needs an OTP.
export default function CompleteDetails({ member, options, onClose, onSaved }) {
  const toast = useToast();
  const missing = new Set((member.missingDetails || []).map((d) => d.key));
  const [form, setForm] = useState({ mobile: member.mobile || '', husbandName: '', occupation: '', education: '', address: '', pincode: '', state: member.state || '', area: '', district: '', aadhaar: '', pan: member.pan || '', bankName: '', ifsc: '', accountNumber: '', passbookPhoto: '', memberPhoto: '', signaturePhoto: '', aadhaarPhoto: '', aadhaarBackPhoto: '', panPhoto: '', voterId: '', voterPhoto: '' });
  const [challengeId, setChallengeId] = useState('');
  const [aadhaarOkycData, setAadhaarOkycData] = useState(null);
  const [districts, setDistricts] = useState([]);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);

  const cgpay = useCgpayKyc({
    aadhaar: form.aadhaar || member.aadhaar || '',
    pan: form.pan || member.pan || '',
    voterId: form.voterId || member.voterId || '',
    accountNumber: form.accountNumber || '',
    ifsc: form.ifsc || member.ifsc || '',
    onPanFromAadhaar: (panVal) => {
      setForm((f) => ({ ...f, pan: f.pan || panVal }));
    },
    onBankHolderFound: (_holder, bankName) => {
      if (bankName) setForm((f) => ({ ...f, bankName: f.bankName || bankName }));
    },
  });
  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); setErrors((x) => ({ ...x, [k]: undefined })); };
  const digits = (k, n) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value.replace(/\D/g, '').slice(0, n) })); setErrors((x) => ({ ...x, [k]: undefined })); };
  const photo = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const resetOtp = useCallback(() => setChallengeId(''), []);

  useEffect(() => {
    if (!missing.has('district') || !form.state) return;
    api.members.districts(form.state).then((r) => setDistricts(r.cities)).catch(() => setDistricts([]));
  }, [form.state]); // eslint-disable-line react-hooks/exhaustive-deps

  // the post offices of the pincode, offered for the area
  const [areas, setAreas] = useState([]);
  const areaPin = form.pincode || member.pincode || '';
  useEffect(() => {
    if (!missing.has('area') || !/^\d{6}$/.test(areaPin)) return;
    api.members.pincode(areaPin).then((r) => setAreas(r.areas || [])).catch(() => setAreas([]));
  }, [areaPin]); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(e) {
    e.preventDefault();
    const body = {};
    Object.entries(form).forEach(([k, v]) => { if ((missing.has(k) || OPTIONAL.includes(k)) && String(v).trim() !== '') body[k] = v; });
    if (missing.has('district') && form.state && body.district) body.state = form.state;
    if (body.mobile) {
      if (!challengeId) return setErrors({ mobile: 'Verify the mobile number with an OTP first' });
      body.mobileChallengeId = challengeId;
    }
    if (!Object.keys(body).length && !aadhaarOkycData && !cgpay.panVerified && !cgpay.voterVerified && !cgpay.accountVerified) {
      return setErrors({ form: 'Fill in at least one of the missing details' });
    }
    setBusy(true);
    try {
      const r = await api.members.complete(member.id, {
        ...body,
        ...cgpay.submissionMeta,
        ...(aadhaarOkycData ? { aadhaarOkycVerified: true, aadhaarOkycData } : {}),
      });
      toast.success(`Saved: ${r.filled.length} detail${r.filled.length === 1 ? '' : 's'}`);
      onSaved();
    } catch (err) {
      setErrors({ ...(err.errors || {}), form: err.errors ? undefined : err.message });
    } finally {
      setBusy(false);
    }
  }

  const mobileValid = /^[6-9]\d{9}$/.test(form.mobile);
  return (
    <Modal open title={`Complete details — ${member.name} (${member.code})`} onClose={onClose} busy={busy} size="lg">
      <form onSubmit={submit} noValidate>
        <div className="notice" style={{ marginBottom: 12 }}>
          This member came from the old system. Fill in what is missing — you can save a few now and the rest later. Once a detail is saved only an admin can change it.
          The member cannot get a new loan until everything is complete.
        </div>
        {(missing.has('guarantor') || missing.has('nominee')) && (
          <div className="notice warn" style={{ marginBottom: 12 }}>
            {missing.has('guarantor') && <div>Guarantor: the name came from the old system; the Aadhaar number and documents are still to be added.</div>}
            {missing.has('nominee') && <div>Nominee: not added yet.</div>}
            <div style={{ marginTop: 6 }}><Link className="btn sm primary" to={`/members/guarantor-detail?member=${member.id}`}>Fill in the guarantor and the nominee</Link></div>
          </div>
        )}
        <div className="form-grid">
          {missing.has('mobile') && (
            <FormField id="cmobile" label="Mobile number" required error={errors.mobile} hint={member.mobile ? "Number from the old system. Send the OTP to verify it (or correct it first). After that only an admin can change it." : "Verified with an OTP; after that only an admin can change it"}>
              <input id="cmobile" inputMode="numeric" value={form.mobile} onChange={digits('mobile', 10)} disabled={Boolean(challengeId)} />
              <OtpVerify id="cmobile" label="Mobile number" value={form.mobile} valid={mobileValid} purpose="mobile" mobile={form.mobile} verified={Boolean(challengeId)} onVerified={setChallengeId} onReset={resetOtp} forMember exceptMember={member.id} />
            </FormField>
          )}
          {missing.has('husbandName') && (
            <FormField id="chusband" label="Husband name" required error={errors.husbandName}>
              <input id="chusband" value={form.husbandName} maxLength={80} onChange={set('husbandName')} />
            </FormField>
          )}
          {missing.has('occupation') && (
            <FormField id="coccupation" label="Occupation" required error={errors.occupation}>
              <select id="coccupation" value={form.occupation} onChange={set('occupation')}><option value="">Select</option>{options.occupations.map((o) => <option key={o} value={o}>{o}</option>)}</select>
            </FormField>
          )}
          {missing.has('education') && (
            <FormField id="ceducation" label="Education" required error={errors.education}>
              <select id="ceducation" value={form.education} onChange={set('education')}><option value="">Select</option>{options.educations.map((o) => <option key={o} value={o}>{o}</option>)}</select>
            </FormField>
          )}
          {missing.has('address') && <FormField id="caddress" label="Address" required error={errors.address} className="span-2"><input id="caddress" value={form.address} maxLength={300} onChange={set('address')} /></FormField>}
          {missing.has('pincode') && <FormField id="cpincode" label="Pincode" required error={errors.pincode}><input id="cpincode" inputMode="numeric" value={form.pincode} onChange={digits('pincode', 6)} /></FormField>}
          {(missing.has('district') || missing.has('state')) && (
            <>
              <FormField id="cstate" label="State" required error={errors.state}>
                <select id="cstate" value={form.state} onChange={(e) => setForm((f) => ({ ...f, state: e.target.value, district: '' }))}><option value="">Select</option>{options.states.map((s) => <option key={s} value={s}>{s}</option>)}</select>
              </FormField>
              <FormField id="cdistrict" label="District" required error={errors.district}>
                <select id="cdistrict" value={form.district} onChange={set('district')}><option value="">Select</option>{districts.map((d) => <option key={d} value={d}>{d}</option>)}</select>
              </FormField>
            </>
          )}
          {missing.has('area') && (
            <FormField id="carea" label="Area (post office)" required error={errors.area} hint="Choose a post office of the pincode, or type it">
              <input id="carea" list="carea-list" value={form.area} maxLength={80} onChange={set('area')} />
              <datalist id="carea-list">{areas.map((a) => <option key={a} value={a} />)}</datalist>
            </FormField>
          )}
          {(missing.has('aadhaar') || !member.aadhaarVerified) && (
            <FormField id="caadhaar" label="Aadhaar number & OKYC" required={missing.has('aadhaar')} error={errors.aadhaar} hint={missing.has('aadhaar') ? 'Enter 12-digit Aadhaar and verify with OTP' : `Aadhaar: ${member.aadhaar || '—'}`}>
              {missing.has('aadhaar') && <input id="caadhaar" inputMode="numeric" value={form.aadhaar} onChange={digits('aadhaar', 12)} />}
              <InlineAadhaarOkyc
                aadhaarNumber={form.aadhaar}
                memberId={!form.aadhaar ? member.id : ''}
                mobile={form.mobile || member.mobile || ''}
                onVerified={(aData) => setAadhaarOkycData(aData)}
              />
            </FormField>
          )}
          {!member.pan && (
            <FormField id="cpan" label="PAN number" error={errors.pan} hint={cgpay.panFromAadhaar ? 'Fetched from Aadhaar (locked).' : 'Optional'}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input id="cpan" value={form.pan} maxLength={10} readOnly={cgpay.panFromAadhaar}
                  style={{ flex: 1, background: cgpay.panFromAadhaar ? '#eff6ff' : undefined }}
                  onChange={(e) => !cgpay.panFromAadhaar && setForm((f) => ({ ...f, pan: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) }))} />
                {/^[A-Z]{5}\d{4}[A-Z]$/.test(form.pan) && !cgpay.panFromAadhaar && (
                  <button type="button" className="btn sm secondary" disabled={cgpay.panBusy} onClick={() => cgpay.verifyPanNumber(form.pan, true)}>
                    {cgpay.panBusy ? '…' : cgpay.panVerified ? '✓ Verified' : 'Verify PAN'}
                  </button>
                )}
              </div>
              <PanHolderBadge busy={cgpay.panBusy} holderName={cgpay.panHolderName} lockedFromAadhaar={cgpay.panFromAadhaar} error={cgpay.panError} onVerify={() => cgpay.verifyPanNumber(form.pan, true)} />
              <PanDetailsCard details={cgpay.panDetails} />
            </FormField>
          )}
          {missing.has('bankName') && <FormField id="cbank" label="Bank name" required error={errors.bankName}><input id="cbank" value={form.bankName} maxLength={80} onChange={set('bankName')} /></FormField>}
          {missing.has('ifsc') && <FormField id="cifsc" label="IFSC code" required error={errors.ifsc}><input id="cifsc" value={form.ifsc} maxLength={11} onChange={(e) => { setForm((f) => ({ ...f, ifsc: e.target.value.toUpperCase() })); setErrors((x) => ({ ...x, ifsc: undefined })); }} /></FormField>}
          {(missing.has('accountNumber') || !member.accountVerified) && (
            <FormField id="cacc" label="Account number" required={missing.has('accountNumber')} error={errors.accountNumber} hint={!missing.has('accountNumber') ? `IFSC: ${member.ifsc || '—'}` : undefined}>
              {missing.has('accountNumber') && <input id="cacc" inputMode="numeric" value={form.accountNumber} onChange={digits('accountNumber', 18)} />}
              <BankHolderCard
                busy={cgpay.bankBusy}
                holderName={cgpay.accountHolderName}
                details={cgpay.bankDetails}
                error={cgpay.bankError}
                canVerify={Boolean((form.accountNumber || member.accountNumber || '').length >= 6 && IFSC_REGEX.test(form.ifsc || member.ifsc || ''))}
                onVerify={() => cgpay.verifyBank(form.accountNumber || member.accountNumber, form.ifsc || member.ifsc, true)}
              />
            </FormField>
          )}
          {!member.passbookPhoto && <PhotoField id="passbookPhoto" label="Bank passbook / cheque photo" required={missing.has('passbookPhoto')} value={form.passbookPhoto} error={errors.passbookPhoto} onChange={photo('passbookPhoto')} />}
          {missing.has('memberPhoto') && <PhotoField id="memberPhoto" label="Member photo" required value={form.memberPhoto} error={errors.memberPhoto} onChange={photo('memberPhoto')} />}
          {missing.has('signaturePhoto') && <PhotoField id="signaturePhoto" label="Signature" required value={form.signaturePhoto} error={errors.signaturePhoto} onChange={photo('signaturePhoto')} />}
          {missing.has('panPhoto') && <PhotoField id="panPhoto" label="PAN photo" required value={form.panPhoto} error={errors.panPhoto} onChange={photo('panPhoto')} />}
          {missing.has('aadhaarPhoto') && <PhotoField id="aadhaarPhoto" label="Aadhaar front photo" required value={form.aadhaarPhoto} error={errors.aadhaarPhoto} onChange={photo('aadhaarPhoto')} />}
          {(!member.voterPhoto || missing.has('voterId')) && (
            <FormField id="cvoter" label="Voter ID number" error={errors.voterId}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input id="cvoter" value={form.voterId} maxLength={20} style={{ flex: 1 }} onChange={(e) => setForm((f) => ({ ...f, voterId: e.target.value.toUpperCase().replace(/[^A-Z0-9/-]/g, '') }))} />
                {form.voterId.length >= 6 && (
                  <button type="button" className="btn sm secondary" disabled={cgpay.voterBusy} onClick={() => cgpay.verifyVoter(form.voterId, true)}>
                    {cgpay.voterBusy ? '…' : cgpay.voterVerified ? '✓ Verified' : 'Verify Voter'}
                  </button>
                )}
              </div>
              <VoterDetailsCard details={cgpay.voterDetails} busy={cgpay.voterBusy} error={cgpay.voterError} />
            </FormField>
          )}
          {!member.voterPhoto && <PhotoField id="voterPhoto" label="Voter card photo" value={form.voterPhoto} error={errors.voterPhoto} onChange={photo('voterPhoto')} />}
          {!member.aadhaarBackPhoto && <PhotoField id="aadhaarBackPhoto" label="Aadhaar back photo" value={form.aadhaarBackPhoto} error={errors.aadhaarBackPhoto} onChange={photo('aadhaarBackPhoto')} />}
        </div>
        {errors.form && <div className="field-error" role="alert" style={{ marginTop: 10 }}>{errors.form}</div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save details'}</button>
        </div>
      </form>
    </Modal>
  );
}
