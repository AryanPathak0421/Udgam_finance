import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMemberApp } from '../MemberAppContext.jsx';
import { api } from '../../../api/client.js';
import Icon from '../../../components/Icon.jsx';

export default function MemberHeader() {
  const { memUser, lang, toggleLang, t } = useMemberApp();
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);

  useEffect(() => {
    if (!memUser) return;
    api.memberApp.notifications()
      .then((res) => setNotifications(res?.notifications || []))
      .catch(() => {});
  }, [memUser]);

  if (!memUser) return null;

  return (
    <header className="mem-header" style={{ position: 'relative' }}>
      <div className="mem-header-brand">
        <img src="/logo.png" alt="Udgam" className="mem-header-logo" />
        <div>
          <div className="mem-header-title">{t('Udgam Member', 'Udgam Member')}</div>
          <div className="mem-header-subtitle">
            {memUser.branch?.name ? `${memUser.branch.name} Branch` : t('Customer Portal', 'Customer Portal')}
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button
          type="button"
          onClick={toggleLang}
          style={{
            background: '#f1f5f9',
            border: '1px solid #cbd5e1',
            borderRadius: 16,
            padding: '4px 10px',
            fontSize: '0.72rem',
            fontWeight: 700,
            cursor: 'pointer',
            color: '#0f172a',
          }}
        >
          {lang === 'hi' ? '🇮🇳 हिंदी' : 'EN'}
        </button>

        <button
          type="button"
          onClick={() => setNotifOpen((o) => !o)}
          style={{
            position: 'relative',
            background: '#f1f5f9',
            border: '1px solid #cbd5e1',
            borderRadius: 20,
            padding: '5px 8px',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
          aria-label="Notifications"
        >
          <Icon name="bell" size={16} />
          {notifications.length > 0 && (
            <span
              style={{
                position: 'absolute',
                top: -4,
                right: -4,
                background: '#dc2626',
                color: '#fff',
                fontSize: '0.62rem',
                fontWeight: 800,
                borderRadius: 10,
                padding: '1px 5px',
                lineHeight: 1.2,
              }}
            >
              {notifications.length}
            </span>
          )}
        </button>

        <Link
          to="/member/profile"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            background: 'var(--mem-primary-light)',
            padding: '4px 10px',
            borderRadius: 20,
            textDecoration: 'none',
            color: 'var(--mem-primary)',
            fontSize: '0.78rem',
            fontWeight: 700,
            border: '1px solid rgba(5, 150, 105, 0.2)',
          }}
        >
          <Icon name="user" size={14} />
          <span>{memUser.code || 'Profile'}</span>
        </Link>
      </div>

      {notifOpen && (
        <div
          style={{
            position: 'absolute',
            top: '100%',
            right: 12,
            left: 12,
            zIndex: 80,
            background: '#fff',
            borderRadius: 14,
            border: '1px solid #e2e8f0',
            boxShadow: '0 14px 32px rgba(0,0,0,0.18)',
            padding: 12,
            maxHeight: 340,
            overflowY: 'auto',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong style={{ fontSize: '0.9rem' }}>Notifications ({notifications.length})</strong>
            <button type="button" onClick={() => setNotifOpen(false)} style={{ border: 'none', background: 'none', fontWeight: 700, cursor: 'pointer' }}>✕</button>
          </div>
          {notifications.length === 0 ? (
            <div style={{ fontSize: '0.8rem', color: '#64748b', textAlign: 'center', padding: '14px 0' }}>
              No notifications yet.
            </div>
          ) : (
            notifications.map((n) => (
              <Link
                key={n.id}
                to={n.link || '/member'}
                onClick={() => setNotifOpen(false)}
                style={{
                  display: 'block',
                  padding: '8px 10px',
                  borderBottom: '1px solid #f1f5f9',
                  textDecoration: 'none',
                  color: '#0f172a',
                }}
              >
                <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>{n.title}</div>
                {n.message && <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: 2 }}>{n.message}</div>}
              </Link>
            ))
          )}
        </div>
      )}
    </header>
  );
}
