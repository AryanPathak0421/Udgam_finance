import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import FormField from '../components/ui/FormField.jsx';
import SearchableSelect from '../components/ui/SearchableSelect.jsx';
import BankAccountSelect from '../components/BankAccountSelect.jsx';
import ConfirmDialog from '../components/ui/ConfirmDialog.jsx';
import Modal from '../components/ui/Modal.jsx';
import { EmptyState, ErrorState, PageHeader, Spinner } from '../components/ui/Feedback.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import { todayIso } from '../utils/format.js';
import { workDateOf } from '../utils/workDate.js';
import { EmployeeSelect } from './NewBorrower.jsx';
import { Search } from './PersonalLoanRequisition.jsx';

const ADMINS = ['super_admin', 'admin'];
const inr = (n) => (n === null || n === undefined || Number.isNaN(n) ? '—' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const dmy = (s) => (s ? new Date(`${s}T00:00:00`).toLocaleDateString('en-IN') : '—');
const modeLabel = (m) => (m === 'cash' ? 'Cash' : m === 'bank' ? 'Online (Bank)' : m === 'upi' ? 'Online (UPI)' : m || '—');

export default function ProductDirectSell() {
  const { user } = useAuth();
  const toast = useToast();
  const isAdmin = ADMINS.includes(user?.role);

  const [branches, setBranches] = useState([]);
  const [branch, setBranch] = useState('');
  const [saleDate, setSaleDate] = useState(todayIso());
  const [sellType, setSellType] = useState('company_member');

  // Product selection & stock
  const [stock, setStock] = useState([]);
  const [stockLoading, setStockLoading] = useState(false);
  const [productId, setProductId] = useState('');
  const [quantity, setQuantity] = useState('1');

  // Company Member Sell state
  const [pickedMember, setPickedMember] = useState(null);
  const [memberInfo, setMemberInfo] = useState(null);

  // Direct Unknown Customer state
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');

  // Payment & Staff
  const [payMode, setPayMode] = useState('cash');
  const [bankAccount, setBankAccount] = useState('');
  const [utrNumber, setUtrNumber] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [employeeName, setEmployeeName] = useState('');

  const [errors, setErrors] = useState({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastReceipt, setLastReceipt] = useState(null);

  // Sales history list state
  const [filterBranch, setFilterBranch] = useState('');
  const [filterSellType, setFilterSellType] = useState('');
  const [from, setFrom] = useState(todayIso());
  const [to, setTo] = useState(todayIso());
  const [search, setSearch] = useState('');
  const [salesData, setSalesData] = useState({ items: [], summary: { count: 0, totalQuantity: 0, totalAmount: 0, cashAmount: 0, onlineAmount: 0 } });
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [viewSale, setViewSale] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const selectedDateObj = saleDate ? new Date(`${saleDate}T00:00:00Z`) : new Date();
  const isSunday = !Number.isNaN(selectedDateObj.getTime()) && selectedDateObj.getUTCDay() === 0;

  useEffect(() => {
    api.groups.branchOptions().then((r) => {
      const items = r.items || [];
      setBranches(items);
      if (items.length === 1) {
        setBranch(items[0].id);
        setFilterBranch(items[0].id);
      }
    }).catch(() => {});
  }, []);

  const loadStock = useCallback((bId) => {
    if (!bId) {
      setStock([]);
      setProductId('');
      return;
    }
    setStockLoading(true);
    api.loanRequisitions.stockProducts(bId)
      .then((r) => setStock(r.items || []))
      .catch(() => setStock([]))
      .finally(() => setStockLoading(false));
  }, []);

  useEffect(() => {
    setProductId('');
    setPickedMember(null);
    setMemberInfo(null);
    setBankAccount('');
    loadStock(branch);
    if (branch) {
      workDateOf(branch).then((d) => {
        if (d) {
          setSaleDate(d);
          setFrom(d);
          setTo(d);
        }
      }).catch(() => {});
    }
  }, [branch, loadStock]);

  const loadSales = useCallback(async () => {
    setListLoading(true);
    setListError('');
    try {
      const r = await api.loanRequisitions.directSales({
        branch: filterBranch || undefined,
        sellType: filterSellType || undefined,
        from: from || undefined,
        to: to || undefined,
        q: search.trim() || undefined,
      });
      setSalesData(r);
    } catch (err) {
      setListError(err.message || 'Failed to load sales');
    } finally {
      setListLoading(false);
    }
  }, [filterBranch, filterSellType, from, to, search]);

  useEffect(() => {
    loadSales();
  }, [loadSales]);

  async function onPickMember(m) {
    setPickedMember(m);
    setErrors((e) => ({ ...e, memberId: undefined }));
    if (!m) {
      setMemberInfo(null);
      return;
    }
    setMemberInfo({
      id: m.id,
      code: m.code,
      name: m.name,
      mobile: m.mobile || '',
      husbandName: m.husbandName || '',
    });
    try {
      const r = await api.loanRequisitions.borrower(m.id);
      if (r?.borrower) {
        setMemberInfo({
          id: r.borrower.id,
          code: r.borrower.code,
          name: r.borrower.name,
          mobile: r.borrower.mobile || m.mobile || '',
          husbandName: r.borrower.husbandName || m.husbandName || '',
        });
      }
    } catch {
      // Keep basic picked details when full borrower detail fails
    }
  }

  const chosenProduct = stock.find((p) => p.id === productId);
  const qtyNum = Number(quantity) || 0;
  const totalAmount = chosenProduct && qtyNum > 0 ? Math.round(chosenProduct.unitPrice * qtyNum * 100) / 100 : 0;

  function validateForm(e) {
    e.preventDefault();
    const errs = {};
    if (!branch) errs.branch = 'Select the branch';
    if (!saleDate) errs.saleDate = 'Select the sale date';
    if (!productId) errs.productId = 'Select a product';
    if (!Number.isInteger(qtyNum) || qtyNum < 1) errs.quantity = 'Enter valid quantity (1 or more)';
    else if (chosenProduct && qtyNum > chosenProduct.stockQty) errs.quantity = `Only ${chosenProduct.stockQty} pcs available in stock`;

    if (sellType === 'company_member') {
      if (!pickedMember) errs.memberId = 'Select a company member';
    } else {
      if (customerName.trim().length < 2) errs.customerName = 'Enter the customer name';
      if (!/^\d{10}$/.test(customerMobile.replace(/\D/g, ''))) errs.customerMobile = 'Enter a 10-digit mobile number';
      if (customerAddress.trim().length < 3) errs.customerAddress = 'Enter the customer address';
    }

    if (!['cash', 'upi', 'bank'].includes(payMode)) errs.payMode = 'Select payment mode';
    if (!employeeCode) errs.employeeCode = 'Select the staff member';

    setErrors(errs);
    if (Object.keys(errs).length) return;
    setConfirmOpen(true);
  }

  async function submitSell() {
    setSaving(true);
    try {
      const payload = {
        branch,
        saleDate,
        sellType,
        productId,
        quantity: qtyNum,
        payMode,
        bankAccount: payMode === 'bank' ? bankAccount : undefined,
        utrNumber: payMode !== 'cash' ? utrNumber.trim() : undefined,
        employeeCode,
        ...(sellType === 'company_member'
          ? { memberId: pickedMember.id, memberCode: pickedMember.code }
          : {
              customerName: customerName.trim(),
              customerMobile: customerMobile.replace(/\D/g, ''),
              customerAddress: customerAddress.trim(),
            }),
      };
      const res = await api.loanRequisitions.createDirectSale(payload);
      toast.success(res.message || 'Product sold and recorded in Cashbook');
      setLastReceipt(res.sale);
      setConfirmOpen(false);
      setProductId('');
      setQuantity('1');
      setPickedMember(null);
      setMemberInfo(null);
      setCustomerName('');
      setCustomerMobile('');
      setCustomerAddress('');
      setUtrNumber('');
      setErrors({});
      loadStock(branch);
      loadSales();
    } catch (err) {
      setConfirmOpen(false);
      setErrors(err.errors || {});
      toast.error(err.message || 'Could not complete direct sell');
    } finally {
      setSaving(false);
    }
  }

  async function removeSale() {
    if (!deleting) return;
    setSaving(true);
    try {
      await api.loanRequisitions.removeDirectSale(deleting.id, 'Removed by admin');
      toast.success(`Sale ${deleting.receiptNo} removed and stock restored`);
      setDeleting(null);
      loadStock(branch);
      loadSales();
    } catch (err) {
      toast.error(err.message || 'Could not remove sale');
    } finally {
      setSaving(false);
    }
  }

  const branchName = branches.find((b) => b.id === branch);

  return (
    <>
      <PageHeader
        title="Product Direct Sell"
        description="Sell branch stock products directly to a company member or direct customer via Cash or Online payment. Received amount is immediately shown in Cashbook (Receive product amount)."
      />

      {isSunday && (
        <div className="notice danger" style={{ marginBottom: 14 }}>
          <strong>Sunday Weekly Off:</strong> Direct product sales are blocked on Sundays &amp; Company Holidays.
        </div>
      )}

      {lastReceipt && (
        <div className="notice success" style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <strong>Sale Recorded: {lastReceipt.receiptNo}</strong> · {lastReceipt.productName} × {lastReceipt.quantity} = <strong>{inr(lastReceipt.totalAmount)}</strong> ({modeLabel(lastReceipt.payMode)}) · Added to Cashbook.
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn sm" onClick={() => setViewSale(lastReceipt)}>View Receipt</button>
            <button type="button" className="btn sm" onClick={() => setLastReceipt(null)}>Dismiss</button>
          </div>
        </div>
      )}

      <form onSubmit={validateForm} noValidate>
        <div className="panel" style={{ padding: 18, marginBottom: 14 }}>
          <h3 className="section-title">Product Direct Sell</h3>
          <div className="form-grid">
            <FormField id="pds-branch" label="Branch" required error={errors.branch}>
              <select
                id="pds-branch"
                value={branch}
                onChange={(e) => { setBranch(e.target.value); setErrors((x) => ({ ...x, branch: undefined })); }}
              >
                <option value="">Select branch</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}
              </select>
            </FormField>

            <FormField
              id="pds-date"
              label="Sale date"
              required
              error={errors.saleDate}
              hint={isAdmin ? 'The working day of the branch. As admin you can choose a back date.' : 'The working day of the branch'}
            >
              <input
                id="pds-date"
                type="date"
                value={saleDate}
                max={todayIso()}
                readOnly={!isAdmin}
                disabled={!isAdmin}
                style={isAdmin ? undefined : { background: '#f1f5f9', cursor: 'not-allowed', color: '#64748b' }}
                onChange={(e) => { setSaleDate(e.target.value); setErrors((x) => ({ ...x, saleDate: undefined })); }}
              />
            </FormField>

            <FormField id="pds-selltype" label="Customer type (Sell Type)" required error={errors.sellType}>
              <select
                id="pds-selltype"
                value={sellType}
                onChange={(e) => {
                  setSellType(e.target.value);
                  setErrors({});
                  setPickedMember(null);
                  setMemberInfo(null);
                  setCustomerName('');
                  setCustomerMobile('');
                  setCustomerAddress('');
                }}
              >
                <option value="company_member">Company Member Sell</option>
                <option value="direct_customer">Direct Unknown Customer</option>
              </select>
            </FormField>

            <FormField
              id="pds-product"
              label="Select Product"
              required
              error={errors.productId}
              hint={!branch ? 'Select branch first' : stockLoading ? 'Loading branch stock…' : chosenProduct ? `Rate: ${inr(chosenProduct.unitPrice)} · Available Stock: ${chosenProduct.stockQty} pcs` : `${stock.length} product(s) available in stock`}
            >
              <SearchableSelect
                id="pds-product"
                value={productId}
                disabled={!branch || stockLoading}
                onChange={(e) => {
                  setProductId(e.target.value);
                  setQuantity('1');
                  setErrors((x) => ({ ...x, productId: undefined, quantity: undefined }));
                }}
              >
                <option value="">{stock.length ? 'Select product from stock' : 'No stock available in this branch'}</option>
                {stock.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.code}) — {inr(p.unitPrice)} · Stock: {p.stockQty}
                  </option>
                ))}
              </SearchableSelect>
            </FormField>

            <FormField
              id="pds-qty"
              label="Quantity"
              required
              error={errors.quantity}
              hint={chosenProduct ? `Max ${chosenProduct.stockQty} pcs` : undefined}
            >
              <input
                id="pds-qty"
                type="number"
                min={1}
                max={chosenProduct?.stockQty || 1}
                inputMode="numeric"
                value={quantity}
                disabled={!chosenProduct || chosenProduct.stockQty <= 0}
                onChange={(e) => {
                  const raw = e.target.value.replace(/\D/g, '').slice(0, 4);
                  if (!raw) {
                    setQuantity('');
                    setErrors((x) => ({ ...x, quantity: undefined }));
                    return;
                  }
                  const num = parseInt(raw, 10);
                  const maxQty = chosenProduct?.stockQty || 0;
                  if (maxQty > 0 && num > maxQty) {
                    setQuantity(String(maxQty));
                    setErrors((x) => ({ ...x, quantity: `Only ${maxQty} pcs available in stock` }));
                    return;
                  }
                  setQuantity(String(Math.max(1, num)));
                  setErrors((x) => ({ ...x, quantity: undefined }));
                }}
                onBlur={() => {
                  if (!quantity || Number(quantity) < 1) setQuantity('1');
                }}
              />
            </FormField>

            <FormField id="pds-total" label="Total Amount (auto)" hint={chosenProduct && qtyNum > 0 ? `${inr(chosenProduct.unitPrice)} × ${qtyNum}` : 'Rate × Quantity'}>
              <input id="pds-total" value={totalAmount > 0 ? inr(totalAmount) : '—'} readOnly disabled />
            </FormField>

            {sellType === 'company_member' ? (
              <>
                <div className="span-2">
                  <Search
                    id="pds-member"
                    label="Member search (Code, Name or Mobile)"
                    required
                    error={errors.memberId}
                    placeholder="Search member code, name or mobile…"
                    branch={branch}
                    value={pickedMember}
                    display={pickedMember ? `${pickedMember.code} — ${pickedMember.name}` : ''}
                    fetchItems={(q) => api.loanRequisitions.borrowers({ branch, q }).then((r) => r.items)}
                    render={(it) => <><strong>{it.code}</strong> — {it.name} <span className="muted">· {it.mobile}{it.husbandName ? ` · H/o ${it.husbandName}` : ''}</span></>}
                    onPick={onPickMember}
                  />
                </div>

                <FormField id="pds-mcode" label="Member Code (auto)">
                  <input id="pds-mcode" value={memberInfo?.code || '—'} readOnly disabled />
                </FormField>
                <FormField id="pds-mname" label="Member Name (auto)">
                  <input id="pds-mname" value={memberInfo?.name || '—'} readOnly disabled />
                </FormField>
                <FormField id="pds-mmobile" label="Mobile Number (auto)">
                  <input id="pds-mmobile" value={memberInfo?.mobile || '—'} readOnly disabled />
                </FormField>
                <FormField id="pds-mhusband" label="Husband Name (auto)">
                  <input id="pds-mhusband" value={memberInfo?.husbandName || '—'} readOnly disabled />
                </FormField>
              </>
            ) : (
              <>
                <FormField id="pds-cname" label="Customer Name" required error={errors.customerName}>
                  <input
                    id="pds-cname"
                    value={customerName}
                    maxLength={100}
                    placeholder="Full name"
                    onChange={(e) => { setCustomerName(e.target.value); setErrors((x) => ({ ...x, customerName: undefined })); }}
                  />
                </FormField>
                <FormField id="pds-cmobile" label="Mobile Number" required error={errors.customerMobile}>
                  <input
                    id="pds-cmobile"
                    inputMode="numeric"
                    maxLength={10}
                    value={customerMobile}
                    placeholder="10-digit mobile number"
                    onChange={(e) => { setCustomerMobile(e.target.value.replace(/\D/g, '').slice(0, 10)); setErrors((x) => ({ ...x, customerMobile: undefined })); }}
                  />
                </FormField>
                <FormField id="pds-caddress" label="Address" required error={errors.customerAddress} className="span-2">
                  <input
                    id="pds-caddress"
                    value={customerAddress}
                    maxLength={200}
                    placeholder="Village / Town, Post, District"
                    onChange={(e) => { setCustomerAddress(e.target.value); setErrors((x) => ({ ...x, customerAddress: undefined })); }}
                  />
                </FormField>
              </>
            )}

            <FormField id="pds-mode" label="Payment Mode (Cash / Online)" required error={errors.payMode}>
              <select
                id="pds-mode"
                value={payMode}
                onChange={(e) => {
                  setPayMode(e.target.value);
                  setErrors((x) => ({ ...x, payMode: undefined, bankAccount: undefined }));
                }}
              >
                <option value="cash">Cash</option>
                <option value="upi">Online (UPI / QR)</option>
                <option value="bank">Online (Bank Transfer)</option>
              </select>
            </FormField>

            <EmployeeSelect
              id="pds-staff"
              label="Staff Select"
              branch={branch}
              value={employeeCode}
              error={errors.employeeCode}
              onChange={(code, item) => {
                setEmployeeCode(code);
                setEmployeeName(item?.name || '');
                setErrors((x) => ({ ...x, employeeCode: undefined }));
              }}
            />

            <BankAccountSelect
              id="pds-bank"
              mode={payMode}
              branch={branch}
              value={bankAccount}
              onChange={(v) => { setBankAccount(v); setErrors((x) => ({ ...x, bankAccount: undefined })); }}
              error={errors.bankAccount}
            />

            {payMode !== 'cash' && (
              <FormField id="pds-utr" label="UTR / Transaction Reference" hint="Optional">
                <input
                  id="pds-utr"
                  value={utrNumber}
                  maxLength={60}
                  placeholder="UPI / Bank reference no."
                  onChange={(e) => setUtrNumber(e.target.value)}
                />
              </FormField>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14, gap: 10 }}>
            <button type="submit" className="btn primary" disabled={saving || isSunday}>
              {saving ? 'Selling…' : totalAmount > 0 ? `Sell (${inr(totalAmount)})` : 'Sell Product'}
            </button>
          </div>
        </div>
      </form>

      <div className="panel" style={{ padding: 18 }}>
        <h3 className="section-title">Product Direct Sales History</h3>
        <div className="toolbar" style={{ flexWrap: 'wrap' }}>
          {(branches.length > 1 || isAdmin) && (
            <select value={filterBranch} onChange={(e) => setFilterBranch(e.target.value)} aria-label="Filter branch">
              <option value="">All branches</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}
            </select>
          )}
          <select value={filterSellType} onChange={(e) => setFilterSellType(e.target.value)} aria-label="Sell type">
            <option value="">All sell types</option>
            <option value="company_member">Company Member Sell</option>
            <option value="direct_customer">Direct Unknown Customer</option>
          </select>
          <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            From <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            To <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
          <input
            type="search"
            className="toolbar-search"
            placeholder="Search receipt, member, mobile, product, staff…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="button" className="btn" onClick={loadSales} disabled={listLoading}>{listLoading ? 'Loading…' : 'Refresh'}</button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, margin: '12px 0' }}>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div className="muted small">Total Sales</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 700 }}>{salesData.summary.count} ({salesData.summary.totalQuantity} pcs)</div>
          </div>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div className="muted small">Total Receive Amount</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 700 }}>{inr(salesData.summary.totalAmount)}</div>
          </div>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div className="muted small">Cash Received</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 700 }}>{inr(salesData.summary.cashAmount)}</div>
          </div>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div className="muted small">Online Received</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 700 }}>{inr(salesData.summary.onlineAmount)}</div>
          </div>
        </div>

        {listLoading && !salesData.items.length ? (
          <Spinner label="Loading direct sales…" />
        ) : listError ? (
          <ErrorState message={listError} onRetry={loadSales} />
        ) : salesData.items.length === 0 ? (
          <EmptyState title="No direct product sales" description="Record a sale above to see it here and in the Cashbook." />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Receipt No</th>
                  <th>Date</th>
                  <th>Sell Type</th>
                  <th>Buyer Details</th>
                  <th>Product</th>
                  <th className="num">Qty</th>
                  <th>Mode</th>
                  <th className="num">Amount</th>
                  <th>Staff</th>
                  <th className="actions-col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {salesData.items.map((s) => (
                  <tr key={s.id}>
                    <td data-label="Receipt No"><strong>{s.receiptNo}</strong><div className="muted small">{s.branch?.code || ''}</div></td>
                    <td data-label="Date">{dmy(s.saleDate)}</td>
                    <td data-label="Sell Type">
                      <span className={`badge ${s.sellType === 'company_member' ? 'green' : 'grey'}`}>
                        {s.sellType === 'company_member' ? 'Company Member' : 'Direct Customer'}
                      </span>
                    </td>
                    <td data-label="Buyer Details">
                      <strong>{s.memberName}</strong>
                      {s.memberCode && s.memberCode !== 'DIRECT' && <span className="muted small"> ({s.memberCode})</span>}
                      <div className="muted small">
                        {s.husbandName ? `H/o ${s.husbandName} · ` : ''}{s.customerMobile || '—'}
                      </div>
                      {s.sellType === 'direct_customer' && s.customerAddress && <div className="muted small">{s.customerAddress}</div>}
                    </td>
                    <td data-label="Product">{s.productName}<div className="muted small">{s.productCode} · {inr(s.unitPrice)}/pc</div></td>
                    <td data-label="Qty" className="num">{s.quantity}</td>
                    <td data-label="Mode">
                      {modeLabel(s.payMode)}
                      {s.bankAccount && <div className="muted small">{s.bankAccount.label}</div>}
                      {s.utrNumber && <div className="muted small">Ref: {s.utrNumber}</div>}
                    </td>
                    <td data-label="Amount" className="num"><strong>{inr(s.totalAmount)}</strong></td>
                    <td data-label="Staff">{s.employeeCode}{s.employeeName ? <div className="muted small">{s.employeeName}</div> : ''}</td>
                    <td data-label="Actions" className="actions-col">
                      <div className="row-actions">
                        <button type="button" className="btn sm" onClick={() => setViewSale(s)}>Receipt</button>
                        {isAdmin && <button type="button" className="btn sm danger-outline" onClick={() => setDeleting(s)}>Delete</button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={confirmOpen}
        title="Confirm Product Direct Sell"
        onClose={() => !saving && setConfirmOpen(false)}
        busy={saving}
        footer={
          <>
            <button type="button" className="btn" disabled={saving} onClick={() => setConfirmOpen(false)}>Cancel</button>
            <button type="button" className="btn primary" disabled={saving} onClick={submitSell}>
              {saving ? 'Processing…' : `Confirm Sell (${inr(totalAmount)})`}
            </button>
          </>
        }
      >
        <div style={{ display: 'grid', gap: 8, fontSize: '0.92rem' }}>
          <div><strong>Branch:</strong> {branchName ? `${branchName.code} — ${branchName.name}` : '—'}</div>
          <div><strong>Sale Date:</strong> {dmy(saleDate)}</div>
          <div><strong>Sell Type:</strong> {sellType === 'company_member' ? 'Company Member Sell' : 'Direct Unknown Customer'}</div>
          {sellType === 'company_member' ? (
            <>
              <div><strong>Member:</strong> {memberInfo?.code} — {memberInfo?.name}</div>
              <div><strong>Mobile:</strong> {memberInfo?.mobile || '—'} · <strong>Husband:</strong> {memberInfo?.husbandName || '—'}</div>
            </>
          ) : (
            <>
              <div><strong>Customer:</strong> {customerName} ({customerMobile})</div>
              <div><strong>Address:</strong> {customerAddress}</div>
            </>
          )}
          <div><strong>Product:</strong> {chosenProduct?.name} × {qtyNum} ({inr(chosenProduct?.unitPrice)} each)</div>
          <div><strong>Total Amount:</strong> <strong>{inr(totalAmount)}</strong></div>
          <div><strong>Payment Mode:</strong> {modeLabel(payMode)}{utrNumber ? ` · Ref: ${utrNumber}` : ''}</div>
          <div><strong>Staff:</strong> {employeeCode}{employeeName ? ` — ${employeeName}` : ''}</div>
          <div className="notice" style={{ marginTop: 4 }}>
            Confirming will deduct <strong>{qtyNum}</strong> from branch stock and add <strong>{inr(totalAmount)}</strong> to Cashbook (Receive product amount).
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(viewSale)}
        title={viewSale ? `Direct Sale Receipt — ${viewSale.receiptNo}` : 'Receipt'}
        onClose={() => setViewSale(null)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => window.print()}>Print</button>
            <button type="button" className="btn primary" onClick={() => setViewSale(null)}>Close</button>
          </>
        }
      >
        {viewSale && (
          <div style={{ display: 'grid', gap: 8 }}>
            <div><strong>Receipt No:</strong> {viewSale.receiptNo}</div>
            <div><strong>Date:</strong> {dmy(viewSale.saleDate)} · <strong>Branch:</strong> {viewSale.branch?.code} — {viewSale.branch?.name}</div>
            <div><strong>Customer Type:</strong> {viewSale.sellType === 'company_member' ? 'Company Member Sell' : 'Direct Unknown Customer'}</div>
            <div><strong>Buyer:</strong> {viewSale.memberName}{viewSale.memberCode !== 'DIRECT' ? ` (${viewSale.memberCode})` : ''}</div>
            {viewSale.husbandName && <div><strong>Husband Name:</strong> {viewSale.husbandName}</div>}
            <div><strong>Mobile:</strong> {viewSale.customerMobile || '—'}</div>
            {viewSale.customerAddress && <div><strong>Address:</strong> {viewSale.customerAddress}</div>}
            <div><strong>Product:</strong> {viewSale.productName} ({viewSale.productCode})</div>
            <div><strong>Quantity:</strong> {viewSale.quantity} × {inr(viewSale.unitPrice)} = <strong>{inr(viewSale.totalAmount)}</strong></div>
            <div><strong>Payment Mode:</strong> {modeLabel(viewSale.payMode)}{viewSale.bankAccount ? ` · ${viewSale.bankAccount.label}` : ''}{viewSale.utrNumber ? ` · Ref: ${viewSale.utrNumber}` : ''}</div>
            <div><strong>Staff:</strong> {viewSale.employeeCode}{viewSale.employeeName ? ` — ${viewSale.employeeName}` : ''}</div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete Direct Product Sale"
        message={deleting ? `Delete ${deleting.receiptNo} (${deleting.productName} × ${deleting.quantity}, ${inr(deleting.totalAmount)})? Stock will be restored and Cashbook updated.` : ''}
        confirmLabel="Delete Sale"
        danger
        busy={saving}
        onConfirm={removeSale}
        onCancel={() => setDeleting(null)}
      />
    </>
  );
}
