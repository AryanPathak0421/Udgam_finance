import React, { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useEmpApp } from '../EmployeeAppContext.jsx';
import Icon from '../../../components/Icon.jsx';
import LanguageSwitcher from '../../../components/LanguageSwitcher.jsx';

export default function EmployeeHeader({ title }) {
  const { lang, toggleLang, theme, toggleTheme, t, notifications, unreadCount, markNotificationRead, notifOpen, setNotifOpen, empUser } = useEmpApp();
  const navigate = useNavigate();
  const location = useLocation();
  const isRoot = location.pathname === '/employee' || location.pathname === '/employee/';
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');

  const handleSearch = (e) => {
    e.preventDefault();
    if (query.trim()) {
      navigate(`/employee/synopsis?q=${encodeURIComponent(query.trim())}`);
      setSearchOpen(false);
    }
  };

  return (
    <>
      <header className="emp-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {!isRoot ? (
            <button
              className="emp-icon-btn"
              onClick={() => navigate(-1)}
              aria-label="Back"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}
            >
              <Icon name="arrowleft" size={15} />
              <span style={{ fontSize: '0.85rem' }}>Back</span>
            </button>
          ) : (
            <div className="emp-header-brand" onClick={() => navigate('/employee')} style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8 }}>
              <img src="/logo.png" alt="Udgam" style={{ height: 24, borderRadius: 4 }} />
              <span style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--emp-primary)' }}>{t('app_title')}</span>
            </div>
          )}
        </div>

        <div className="emp-header-actions">
          <button className="emp-icon-btn" onClick={() => setSearchOpen((s) => !s)} title="Search borrower">
            <Icon name="search" size={16} />
          </button>
          <LanguageSwitcher />
          <button className="emp-icon-btn" onClick={toggleTheme} title="Switch theme">
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} />
          </button>
          <button className="emp-icon-btn" style={{ position: 'relative' }} onClick={() => setNotifOpen((o) => !o)} title="Notifications">
            <Icon name="bell" size={16} />
            {unreadCount > 0 && (
              <span style={{ position: 'absolute', top: -4, right: -4, background: 'var(--emp-danger)', color: '#fff', borderRadius: '50%', width: 16, height: 16, fontSize: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>
                {unreadCount}
              </span>
            )}
          </button>
          {empUser && (
            <button
              className="emp-icon-btn"
              onClick={() => navigate('/employee/profile')}
              style={{ padding: 4, borderRadius: '50%', width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              title="Profile"
            >
              {empUser.photo ? (
                <img src={empUser.photo} alt="avatar" style={{ width: 28, height: 28, borderRadius: '50%', objectFit: 'cover' }} />
              ) : (
                <Icon name="user" size={16} />
              )}
            </button>
          )}
        </div>
      </header>

      {/* Expandable search bar */}
      {searchOpen && (
        <form onSubmit={handleSearch} style={{ padding: '10px 14px', background: 'var(--emp-header-bg)', borderBottom: '1px solid var(--emp-border)', display: 'flex', gap: 8 }}>
          <input
            type="search"
            className="emp-input"
            autoFocus
            placeholder={t('search_placeholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ padding: '8px 12px', fontSize: '0.88rem' }}
          />
          <button type="submit" className="emp-btn sm" style={{ width: 'auto', flexShrink: 0 }}>
            Search
          </button>
        </form>
      )}

      {/* Notifications Drawer Modal */}
      {notifOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(8, 18, 18, 0.56)', backdropFilter: 'blur(4px)', display: 'flex', justifyContent: 'flex-end' }} onClick={() => setNotifOpen(false)}>
          <div
            style={{ width: '86%', maxWidth: 360, background: 'var(--emp-card-bg)', color: 'var(--emp-text)', height: '100%', padding: 18, boxSizing: 'border-box', overflowY: 'auto', borderLeft: '1px solid var(--emp-border)', boxShadow: 'var(--emp-shadow-lg)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, borderBottom: '1px solid var(--emp-border)', paddingBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Icon name="bell" size={18} style={{ color: 'var(--emp-primary)' }} />
                <h3 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 800 }}>Notifications</h3>
                {unreadCount > 0 && (
                  <span style={{ background: 'var(--emp-danger)', color: '#fff', padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 700 }}>
                    {unreadCount} new
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  type="button"
                  style={{ background: 'none', border: 'none', color: 'var(--emp-primary)', fontSize: '0.78rem', cursor: 'pointer', fontWeight: 700 }}
                  onClick={() => markNotificationRead()}
                >
                  Mark all read
                </button>
                <button className="emp-icon-btn" onClick={() => setNotifOpen(false)} aria-label="Close notifications">
                  <Icon name="cross" size={16} />
                </button>
              </div>
            </div>
            {notifications.length === 0 ? (
              <div style={{ textAlign: 'center', color: 'var(--emp-text-muted)', marginTop: 40, fontSize: '0.88rem' }}>
                No notifications or broadcasts yet.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {notifications.slice(0, 8).map((n) => (
                  <div
                    key={n._id || n.id}
                    onClick={() => {
                      if (!n.read) markNotificationRead(n._id || n.id);
                    }}
                    className={`emp-notif-card${n.read ? '' : ' unread'}`}
                    style={{ padding: 12 }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div className="notif-title" style={{ fontSize: '0.86rem' }}>{n.title}</div>
                      {n.isBroadcast && (
                        <span className="emp-notif-broadcast-tag">
                          BROADCAST
                        </span>
                      )}
                    </div>
                    {n.message && (
                      <div className="notif-msg" style={{ fontSize: '0.78rem', marginTop: 4 }}>
                        {n.message}
                      </div>
                    )}
                    <div className="emp-notif-meta">
                      <span>{n.createdAt ? new Date(n.createdAt).toLocaleDateString() : n.time || 'Recently'}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div style={{ marginTop: 16, borderTop: '1px solid var(--emp-border)', paddingTop: 12 }}>
              <button
                type="button"
                className="emp-btn-primary"
                style={{ width: '100%', padding: '8px', fontSize: '0.85rem', fontWeight: 700 }}
                onClick={() => {
                  setNotifOpen(false);
                  navigate('/employee/notifications');
                }}
              >
                View All Notifications Page →
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
