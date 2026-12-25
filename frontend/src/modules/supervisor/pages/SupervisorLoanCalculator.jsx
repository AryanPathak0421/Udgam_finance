import React, { useEffect, useState } from 'react';
import { api } from '../../../api/client.js';
import Icon from '../../../components/Icon.jsx';

function computeLocalLoan(amt, annualRate, termNum, repayMode, type, scheme) {
  const amount = Number(amt) || 0;
  const rate = Number(annualRate) || 0;
  const n = Number(termNum) || 1;
  const freqPerYear = repayMode === 'daily' ? 365 : repayMode === 'weekly' ? 52 : 12;

  let emi = 0;
  let totalInterest = 0;
  let totalPayable = 0;

  if (type === 'flat') {
    totalInterest = Math.round((amount * rate * (n / freqPerYear)) / 100);
    totalPayable = amount + totalInterest;
    emi = Math.round(totalPayable / n);
  } else {
    const r = rate / (freqPerYear * 100);
    if (r === 0) {
      emi = Math.round(amount / n);
      totalPayable = amount;
      totalInterest = 0;
    } else {
      emi = Math.round((amount * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1));
      totalPayable = emi * n;
      totalInterest = Math.max(0, totalPayable - amount);
    }
  }

  let processingFee = 0;
  let procDesc = '0%';
  let insurance = 0;
  let insDesc = '0%';
  let security = 0;
  let secDesc = 'None (0%)';
  const securityType = scheme?.securityType || 'none';

  if (scheme) {
    if (scheme.processingFee) {
      if (scheme.processingFee.type === 'fixed') {
        processingFee = Math.round((scheme.processingFee.value || 0) / 100);
        procDesc = `Fixed ₹${processingFee.toLocaleString('en-IN')}`;
      } else {
        const bp = scheme.processingFee.value || 0;
        processingFee = Math.round((amount * bp) / 10000);
        procDesc = `${bp / 100}%`;
      }
    } else if (scheme.processingFeeBp != null || scheme.processingFeePercent != null) {
      const pct = scheme.processingFeeBp != null ? scheme.processingFeeBp / 100 : Number(scheme.processingFeePercent || 0);
      processingFee = Math.round((amount * pct) / 100);
      procDesc = `${pct}%`;
    }

    if (scheme.cost) {
      if (scheme.cost.type === 'fixed') {
        insurance = Math.round((scheme.cost.value || 0) / 100);
        insDesc = `Fixed ₹${insurance.toLocaleString('en-IN')}`;
      } else {
        const bp = scheme.cost.value || 0;
        insurance = Math.round((amount * bp) / 10000);
        insDesc = `${bp / 100}%`;
      }
    } else if (scheme.insurancePercent != null) {
      const pct = Number(scheme.insurancePercent || 0);
      insurance = Math.round((amount * pct) / 100);
      insDesc = `${pct}%`;
    }

    if (securityType !== 'none') {
      if (scheme.securityDeposit?.type === 'fixed') {
        security = Math.round((scheme.securityDeposit.value || 0) / 100);
        secDesc = `Fixed ₹${security.toLocaleString('en-IN')}`;
      } else {
        const bp = scheme.securityDeposit?.value ?? scheme.securityBp ?? scheme.securityDepositBp ?? 0;
        security = Math.round((amount * bp) / 10000);
        secDesc = `${bp / 100}%`;
      }
    }
  } else {
    processingFee = Math.round(amount * 0.02);
    procDesc = '2%';
    insurance = Math.round(amount * 0.015);
    insDesc = '1.5%';
    security = Math.round(amount * 0.05);
    secDesc = '5%';
  }

  const totalDeductions = processingFee + insurance + security;
  const netDisbursed = Math.max(0, amount - totalDeductions);

  return {
    principal: amount,
    emi,
    totalInterest,
    totalPayable,
    procDesc,
    processingFee,
    insDesc,
    insurance,
    secDesc,
    security,
    totalDeductions,
    netDisbursed,
  };
}

export default function SupervisorLoanCalculator() {
  const [schemes, setSchemes] = useState([]);
  const [selectedSchemeId, setSelectedSchemeId] = useState('');
  const [amount, setAmount] = useState(25000);
  const [rate, setRate] = useState(18);
  const [term, setTerm] = useState(12);
  const [mode, setMode] = useState('monthly');
  const [calculationType, setCalculationType] = useState('flat');
  const [showSchedule, setShowSchedule] = useState(false);

  useEffect(() => {
    const loadSchemes = async () => {
      try {
        let list = [];
        if (api.employeeApp?.loanSchemes) {
          const res = await api.employeeApp.loanSchemes().catch(() => null);
          if (res?.items?.length) list = res.items;
        }
        if (!list.length && api.loanSchemes?.options) {
          const res = await api.loanSchemes.options().catch(() => null);
          if (res?.items?.length) list = res.items;
        }
        setSchemes(list);
        if (list.length > 0) handleSchemeSelect(list[0]);
      } catch {
        setSchemes([]);
      }
    };
    loadSchemes();
  }, []);

  const handleSchemeSelect = (scheme) => {
    if (!scheme) return;
    setSelectedSchemeId(scheme.id || scheme._id);
    const r = scheme.roiMin != null ? scheme.roiMin : (scheme.interestRate != null ? scheme.interestRate : 18);
    setRate(Number(r));
    const t = scheme.termMax || scheme.termMin || scheme.term || 12;
    setTerm(Number(t));
    const m = (Array.isArray(scheme.modes) && scheme.modes[0]?.value) || scheme.modes?.[0] || scheme.repaymentMode || 'monthly';
    setMode(String(m).toLowerCase());
    const cType = scheme.calculationType || scheme.interestType || 'flat';
    setCalculationType(String(cType).toLowerCase());
    const minAmt = scheme.amountMin || scheme.minAmount || 25000;
    setAmount(minAmt);
  };

  const activeScheme = schemes.find((s) => (s.id || s._id) === selectedSchemeId) || null;
  const result = computeLocalLoan(amount, rate, term, mode, calculationType, activeScheme);

  const scheduleRows = [];
  if (showSchedule && term > 0) {
    let remaining = result.totalPayable;
    for (let i = 1; i <= Math.min(term, 104); i += 1) {
      const inst = i === term ? remaining : result.emi;
      remaining = Math.max(0, remaining - inst);
      scheduleRows.push({ no: i, emi: inst, balance: remaining });
    }
  }

  return (
    <div className="sup-page-container">
      <div style={{ marginBottom: 14 }}>
        <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800 }}>Loan EMI Calculator</h2>
        <div style={{ fontSize: '0.8rem', color: 'var(--sup-text-muted)' }}>
          Staff App Scheme-Based Calculator (Select Scheme &amp; Enter Amount)
        </div>
      </div>

      <div className="sup-card" style={{ borderTop: '4px solid var(--sup-primary)' }}>
        <div className="sup-input-group">
          <label className="sup-label">Select Loan Scheme *</label>
          <select
            className="sup-select"
            value={selectedSchemeId}
            onChange={(e) => {
              const found = schemes.find((s) => (s.id || s._id) === e.target.value);
              if (found) handleSchemeSelect(found);
            }}
            style={{ fontWeight: 700 }}
          >
            {schemes.length === 0 && <option value="">Default Loan Scheme</option>}
            {schemes.map((s) => (
              <option key={s.id || s._id} value={s.id || s._id}>
                {s.name} ({s.code || (Array.isArray(s.modes) ? s.modes[0]?.value || s.modes[0] : s.repaymentMode) || 'monthly'})
              </option>
            ))}
          </select>
        </div>

        <div className="sup-input-group">
          <label className="sup-label">Enter Loan Amount (₹) *</label>
          <input
            type="number"
            className="sup-input"
            min={activeScheme?.amountMin || 1000}
            max={activeScheme?.amountMax || 500000}
            step="500"
            value={amount}
            onChange={(e) => setAmount(Number(e.target.value) || 0)}
            style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--sup-primary)' }}
          />
          {activeScheme && (
            <div style={{ fontSize: '0.72rem', color: 'var(--sup-text-muted)', marginTop: 4 }}>
              Scheme Range: ₹{(activeScheme.amountMin || activeScheme.minAmount || 0).toLocaleString('en-IN')} – ₹{(activeScheme.amountMax || activeScheme.maxAmount || 0).toLocaleString('en-IN')}
            </div>
          )}
        </div>

        {/* Auto-filled Scheme Terms (Read-only summary matching Staff App) */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8, padding: 10, background: 'var(--sup-bg)', borderRadius: 10, marginTop: 10, fontSize: '0.8rem' }}>
          <div>
            <span style={{ color: 'var(--sup-text-muted)' }}>Interest Rate:</span>{' '}
            <strong>{rate}% ({calculationType.toUpperCase()})</strong>
          </div>
          <div>
            <span style={{ color: 'var(--sup-text-muted)' }}>Tenure:</span>{' '}
            <strong>{term} {mode === 'daily' ? 'Days' : mode === 'weekly' ? 'Weeks' : 'Months'}</strong>
          </div>
          <div>
            <span style={{ color: 'var(--sup-text-muted)' }}>Mode:</span>{' '}
            <strong style={{ textTransform: 'capitalize' }}>{mode}</strong>
          </div>
          <div>
            <span style={{ color: 'var(--sup-text-muted)' }}>Security:</span>{' '}
            <strong>{result.secDesc}</strong>
          </div>
        </div>
      </div>

      {/* Results Card */}
      <div className="sup-card" style={{ borderLeft: '4px solid var(--sup-success)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <div>
            <span style={{ fontSize: '0.75rem', color: 'var(--sup-text-muted)' }}>Installment ({mode})</span>
            <div style={{ fontSize: '1.5rem', fontWeight: 900, color: 'var(--sup-primary)' }}>
              ₹{result.emi.toLocaleString('en-IN')}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--sup-text-muted)' }}>Net Disbursed</span>
            <div style={{ fontSize: '1.3rem', fontWeight: 800, color: 'var(--sup-success)' }}>
              ₹{result.netDisbursed.toLocaleString('en-IN')}
            </div>
          </div>
        </div>

        <div style={{ borderTop: '1px solid var(--sup-border)', paddingTop: 10, fontSize: '0.82rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ color: 'var(--sup-text-muted)' }}>Principal Amount</span>
            <strong>₹{result.principal.toLocaleString('en-IN')}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ color: 'var(--sup-text-muted)' }}>Total Interest</span>
            <strong>₹{result.totalInterest.toLocaleString('en-IN')}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ color: 'var(--sup-text-muted)' }}>Total Payable</span>
            <strong>₹{result.totalPayable.toLocaleString('en-IN')}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ color: 'var(--sup-text-muted)' }}>Processing Fee ({result.procDesc})</span>
            <strong style={{ color: 'var(--sup-danger)' }}>-₹{result.processingFee.toLocaleString('en-IN')}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ color: 'var(--sup-text-muted)' }}>Insurance / Cost ({result.insDesc})</span>
            <strong style={{ color: 'var(--sup-danger)' }}>-₹{result.insurance.toLocaleString('en-IN')}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: 'var(--sup-text-muted)' }}>Security Deposit ({result.secDesc})</span>
            <strong style={{ color: 'var(--sup-danger)' }}>-₹{result.security.toLocaleString('en-IN')}</strong>
          </div>
        </div>

        <button
          type="button"
          className="sup-btn sm secondary"
          style={{ marginTop: 12 }}
          onClick={() => setShowSchedule((s) => !s)}
        >
          <Icon name={showSchedule ? 'chevronup' : 'chevrondown'} size={14} />
          <span>{showSchedule ? 'Hide Repayment Schedule' : 'View Repayment Schedule'}</span>
        </button>

        {showSchedule && scheduleRows.length > 0 && (
          <div style={{ marginTop: 10, maxHeight: 220, overflowY: 'auto', border: '1px solid var(--sup-border)', borderRadius: 8 }}>
            {scheduleRows.map((row) => (
              <div key={row.no} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 10px', fontSize: '0.76rem', borderBottom: '1px solid var(--sup-border)' }}>
                <span>#{row.no}</span>
                <strong>₹{row.emi.toLocaleString('en-IN')}</strong>
                <span style={{ color: 'var(--sup-text-muted)' }}>Bal: ₹{row.balance.toLocaleString('en-IN')}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
