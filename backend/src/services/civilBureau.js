/**
 * Civil score from the credit bureau, with the borrower's PAN number and phone number (the phone number gets an OTP first: the borrower's consent).
 *
 * Uses CGPey Credit Score / Credit Report APIs (`verify.cgpey.com`) when configured via CGPEY_* env vars,
 * or a custom external bureau endpoint when CIVIL_API_URL + CIVIL_SCORE_PATH are set.
 */
import { BUREAUS } from '../models/CivilCheck.js';
import { isCgpayConfigured, checkCreditScoreWithCgpay, fetchCreditReportWithCgpay } from './cgpayService.js';

export const civilApiConfigured = () =>
  Boolean((process.env.CIVIL_API_URL && process.env.CIVIL_SCORE_PATH) || isCgpayConfigured());

const fill = (tpl, vars, encode) => String(tpl).replace(/\{\{(\w+)\}\}/g, (_, k) => {
  const v = String(vars[k] ?? '');
  return encode ? encodeURIComponent(v) : JSON.stringify(v).slice(1, -1);
});
const pick = (obj, path) => String(path).split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);

const pickBureau = (raw, fallback = 'CIBIL') => {
  if (BUREAUS.includes(raw)) return raw;
  const s = String(raw || '').toLowerCase();
  if (s.includes('equifax')) return 'Equifax';
  if (s.includes('experian')) return 'Experian';
  if (s.includes('crif')) return 'CRIF High Mark';
  if (s.includes('cibil')) return 'CIBIL';
  return BUREAUS.includes(fallback) ? fallback : 'CIBIL';
};

/** Returns { status: 'ok', score, reportNumber, bureau, ... } | { status: 'error' | 'unavailable', message }. */
export async function fetchCivilScore({ pan, mobile, name, dob, gender, fullReport = false, bureau: requestedBureau } = {}) {
  const hasExternalApi = Boolean(process.env.CIVIL_API_URL && process.env.CIVIL_SCORE_PATH);
  if (hasExternalApi) {
    const vars = { pan, mobile, name };
    const method = (process.env.CIVIL_API_METHOD || 'POST').toUpperCase();
    const headers = { Accept: 'application/json' };
    if (method !== 'GET') headers['Content-Type'] = 'application/json';
    if (process.env.CIVIL_API_KEY) headers[process.env.CIVIL_API_KEY_HEADER || 'x-api-key'] = process.env.CIVIL_API_KEY;
    const url = method === 'GET' ? fill(process.env.CIVIL_API_URL, vars, true) : process.env.CIVIL_API_URL;
    const body = method === 'GET' ? undefined : fill(process.env.CIVIL_API_BODY || '{"pan":"{{pan}}","mobile":"{{mobile}}","name":"{{name}}"}', vars, false);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30000);
    let res;
    let json = null;
    try {
      res = await fetch(url, { method, headers, body, signal: ctl.signal });
      json = await res.json().catch(() => null);
    } catch (err) {
      return { status: 'error', message: `Bureau API error: ${err.message}` };
    } finally {
      clearTimeout(timer);
    }
    if (res?.ok) {
      const score = Number(pick(json, process.env.CIVIL_SCORE_PATH));
      if (Number.isInteger(score) && score >= 300 && score <= 900) {
        const reportNumber = process.env.CIVIL_REPORT_PATH ? String(pick(json, process.env.CIVIL_REPORT_PATH) ?? '').slice(0, 40) : `CIBIL-${Date.now().toString().slice(-8)}`;
        const bureau = BUREAUS.includes(process.env.CIVIL_BUREAU_NAME) ? process.env.CIVIL_BUREAU_NAME : 'CIBIL';
        return { status: 'ok', score, reportNumber, bureau };
      }
    }
    return { status: 'error', message: json?.message || `Bureau API returned ${res?.status || 'error'}` };
  }

  // Primary CGPey Credit Bureau integration (https://verify.cgpey.com)
  if (isCgpayConfigured()) {
    const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
    const cleanPan = String(pan || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    const mode = String(process.env.CGPEY_CREDIT_MODE || 'score').toLowerCase();
    const useReport = Boolean(fullReport) || mode === 'report';

    if (useReport) {
      if (!cleanName || !/^\d{10}$/.test(cleanMobile) || !/^[A-Z]{5}\d{4}[A-Z]$/.test(cleanPan)) {
        return { status: 'error', message: 'Full name, 10-digit mobile number, and valid 10-character PAN are required for full credit report' };
      }
      try {
        const r = await fetchCreditReportWithCgpay({ name: cleanName, mobile: cleanMobile, pan: cleanPan, dob, gender, consent: 'Y' });
        if (!r.reportFound || !Number.isInteger(r.creditScore)) {
          return { status: 'error', message: r.message || 'No credit bureau report found for this member' };
        }
        return {
          status: 'ok',
          score: r.creditScore,
          reportNumber: r.reportId || `CGPEY-${Date.now().toString().slice(-8)}`,
          bureau: pickBureau(r.bureau, requestedBureau),
          band: r.scoreBand || '',
          pan: r.pan || cleanPan,
          name: r.name || cleanName,
          creditBureauReport: r.creditBureauReport,
          provider: 'cgpey_report',
        };
      } catch (err) {
        return { status: 'error', message: err.message || 'Failed to fetch CGPey credit report' };
      }
    }

    if (!/^\d{10}$/.test(cleanMobile)) {
      return { status: 'error', message: 'Valid 10-digit mobile number is required to check credit score via CGPey' };
    }

    try {
      const r = await checkCreditScoreWithCgpay(cleanMobile);
      if (r.scoreFound && Number.isInteger(r.creditScore)) {
        return {
          status: 'ok',
          score: r.creditScore,
          reportNumber: r.reportId || `CGPEY-${Date.now().toString().slice(-8)}`,
          bureau: pickBureau(r.bureau, requestedBureau),
          band: r.scoreBand || '',
          pan: r.pan || cleanPan,
          name: r.name || cleanName,
          provider: 'cgpey_score',
        };
      }

      if (process.env.CGPEY_CREDIT_FALLBACK_REPORT === 'true' && cleanName && /^[A-Z]{5}\d{4}[A-Z]$/.test(cleanPan)) {
        const rep = await fetchCreditReportWithCgpay({ name: cleanName, mobile: cleanMobile, pan: cleanPan, dob, gender, consent: 'Y' });
        if (rep.reportFound && Number.isInteger(rep.creditScore)) {
          return {
            status: 'ok',
            score: rep.creditScore,
            reportNumber: rep.reportId || `CGPEY-${Date.now().toString().slice(-8)}`,
            bureau: pickBureau(rep.bureau, requestedBureau),
            band: rep.scoreBand || '',
            pan: rep.pan || cleanPan,
            name: rep.name || cleanName,
            creditBureauReport: rep.creditBureauReport,
            provider: 'cgpey_report',
          };
        }
      }

      return { status: 'error', message: r.message || 'No credit score found on this mobile number' };
    } catch (err) {
      return { status: 'error', message: err.message || 'Failed to fetch CGPey credit score' };
    }
  }

  return { status: 'unavailable', message: 'CGPey / Civil bureau API is not configured on the server' };
}
