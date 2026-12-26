import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../../api/client.js';
import { useMemberApp } from '../MemberAppContext.jsx';
import Icon from '../../../components/Icon.jsx';

export default function MemberProductBooking() {
  const { lang } = useMemberApp();
  const isHi = lang === 'hi';
  const [products, setProducts] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [selectedCode, setSelectedCode] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    loadAll();
  }, []);

  async function loadAll() {
    setLoading(true);
    setError('');
    try {
      const [pRes, bRes] = await Promise.all([
        api.memberApp.products(),
        api.memberApp.productBookings().catch(() => ({ items: [] })),
      ]);
      const pList = pRes?.items || [];
      setProducts(pList);
      if (pList.length > 0 && !selectedCode) setSelectedCode(pList[0].code);
      setBookings(bRes?.items || []);
    } catch (err) {
      setError(err.message || 'Failed to load products');
    } finally {
      setLoading(false);
    }
  }

  const activeProduct = products.find((p) => p.code === selectedCode) || null;
  const totalAmount = activeProduct ? (activeProduct.unitPrice || 0) * Math.max(1, Number(quantity) || 1) : 0;

  async function handleBook(e) {
    e.preventDefault();
    if (!selectedCode) return setError(isHi ? 'कृपया प्रोडक्ट चुनें' : 'Please select a product');
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api.memberApp.bookProduct({
        productCode: selectedCode,
        quantity: Math.max(1, Number(quantity) || 1),
        notes,
      });
      setSuccess(res.message || (isHi ? 'प्रोडक्ट बुक हो गया!' : 'Product booked successfully!'));
      setNotes('');
      setQuantity(1);
      loadAll();
    } catch (err) {
      setError(err.message || 'Booking failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Link
        to="/member"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          color: 'var(--mem-primary)',
          textDecoration: 'none',
          fontSize: '0.82rem',
          fontWeight: 700,
          marginBottom: 12,
        }}
      >
        &larr; {isHi ? 'डैशबोर्ड पर वापस जाएं' : 'Back to Dashboard'}
      </Link>

      <div className="mem-card" style={{ borderTop: '4px solid var(--mem-primary)' }}>
        <h2 style={{ fontSize: '1.15rem', fontWeight: 800, margin: '0 0 4px', color: 'var(--mem-text)' }}>
          {isHi ? 'प्रोडक्ट बुकिंग (Product Booking)' : 'Product Booking'}
        </h2>
        <p style={{ margin: '0 0 14px', fontSize: '0.8rem', color: 'var(--mem-text-muted)' }}>
          {isHi ? 'अपनी ब्रांच के उपलब्ध प्रोडक्ट देखें और बुक करें।' : 'Browse available products at your branch and place a booking.'}
        </p>

        {error && (
          <div className="mem-alert danger">
            <Icon name="alert" size={16} />
            <span>{error}</span>
          </div>
        )}
        {success && (
          <div className="mem-alert success">
            <Icon name="checkcircle" size={16} />
            <span>{success}</span>
          </div>
        )}

        {loading ? (
          <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--mem-text-muted)' }}>
            {isHi ? 'प्रोडक्ट लोड हो रहे हैं…' : 'Loading products…'}
          </div>
        ) : products.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '20px 0', color: 'var(--mem-text-muted)', fontSize: '0.85rem' }}>
            {isHi ? 'आपकी ब्रांच में अभी कोई प्रोडक्ट उपलब्ध नहीं है।' : 'No products currently available in your branch.'}
          </div>
        ) : (
          <form onSubmit={handleBook}>
            <div className="mem-input-group">
              <label className="mem-label">{isHi ? 'प्रोडक्ट चुनें *' : 'Select Product *'}</label>
              <select className="mem-select" value={selectedCode} onChange={(e) => setSelectedCode(e.target.value)}>
                {products.map((p) => (
                  <option key={p.id || p.code} value={p.code}>
                    {p.name} — ₹{(p.unitPrice || 0).toLocaleString('en-IN')} ({p.stockQty} left)
                  </option>
                ))}
              </select>
            </div>

            <div className="mem-input-group">
              <label className="mem-label">{isHi ? 'मात्रा (Quantity) *' : 'Quantity *'}</label>
              <input
                type="number"
                min="1"
                max={activeProduct?.stockQty || 10}
                className="mem-input"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </div>

            <div className="mem-input-group">
              <label className="mem-label">{isHi ? 'टिप्पणी (Optional)' : 'Notes (Optional)'}</label>
              <input
                type="text"
                className="mem-input"
                placeholder={isHi ? 'डिलीवरी या मॉडल से जुड़ी जानकारी…' : 'Delivery or model note…'}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', background: '#f0fdf4', borderRadius: 10, marginBottom: 12 }}>
              <span style={{ fontSize: '0.84rem', fontWeight: 700, color: '#166534' }}>
                {isHi ? 'कुल राशि:' : 'Total Amount:'}
              </span>
              <strong style={{ fontSize: '1.1rem', color: '#059669' }}>
                ₹{totalAmount.toLocaleString('en-IN')}
              </strong>
            </div>

            <button type="submit" className="mem-btn" disabled={busy}>
              {busy ? (isHi ? 'बुक हो रहा है…' : 'Booking…') : (isHi ? '✓ प्रोडक्ट बुक करें' : '✓ Book Product')}
            </button>
          </form>
        )}
      </div>

      {/* Booking History */}
      <div className="mem-card" style={{ marginTop: 12 }}>
        <div className="mem-card-title">
          <span>{isHi ? 'मेरी प्रोडक्ट बुकिंग्स' : 'My Product Bookings'} ({bookings.length})</span>
        </div>
        {bookings.length === 0 ? (
          <div style={{ fontSize: '0.82rem', color: 'var(--mem-text-muted)', textAlign: 'center', padding: '12px 0' }}>
            {isHi ? 'अभी तक कोई बुकिंग नहीं है।' : 'No product bookings yet.'}
          </div>
        ) : (
          bookings.map((b) => (
            <div key={b._id} style={{ padding: '10px 0', borderBottom: '1px solid var(--mem-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <strong style={{ fontSize: '0.88rem' }}>{b.productName || b.productCode}</strong>
                <div style={{ fontSize: '0.74rem', color: 'var(--mem-text-muted)' }}>
                  Qty: {b.quantity || 1} • {b.createdAt ? new Date(b.createdAt).toLocaleDateString('en-IN') : ''}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <strong style={{ color: 'var(--mem-primary)' }}>₹{(b.totalAmount || 0).toLocaleString('en-IN')}</strong>
                <div style={{ fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 700, color: b.status === 'completed' || b.status === 'approved' ? '#16a34a' : '#d97706' }}>
                  {b.status || 'pending'}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
