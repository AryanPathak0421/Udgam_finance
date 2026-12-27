import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { LANGUAGES, getLanguage, setLanguage } from '../lib/language.js';
import Icon from './Icon.jsx';

export default function LanguageSwitcher({ className = '', style = {} }) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const current = getLanguage(pathname);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('touchstart', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('touchstart', close);
    };
  }, [open]);

  const activeLang = LANGUAGES.find((l) => l.code === current) || LANGUAGES[0];

  return (
    <div style={{ position: 'relative', display: 'inline-block' }} ref={ref} data-no-translate>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Change Language"
        aria-label="Change language"
        aria-expanded={open}
        className={className}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          padding: '4px 10px',
          borderRadius: 16,
          border: '1px solid #cbd5e1',
          background: '#f8fafc',
          color: '#0f172a',
          fontSize: '0.75rem',
          fontWeight: 700,
          cursor: 'pointer',
          ...style,
        }}
      >
        <Icon name="globe" size={14} />
        <span>{activeLang.native}</span>
      </button>

      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute',
            right: 0,
            top: 'calc(100% + 6px)',
            zIndex: 150,
            width: 190,
            background: '#fff',
            border: '1px solid #e2e8f0',
            borderRadius: 12,
            boxShadow: '0 12px 28px rgba(0,0,0,0.16)',
            padding: 6,
          }}
        >
          {LANGUAGES.map((l) => {
            const isSelected = current === l.code;
            return (
              <button
                key={l.code}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  if (l.code !== current) setLanguage(l.code);
                }}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '7px 10px',
                  border: 'none',
                  borderRadius: 8,
                  background: isSelected ? '#eff6ff' : 'transparent',
                  color: isSelected ? '#1d4ed8' : '#0f172a',
                  fontSize: '0.82rem',
                  fontWeight: isSelected ? 700 : 600,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <span>
                  {l.native}
                  {l.code !== 'en' && (
                    <span style={{ marginLeft: 6, fontSize: '0.7rem', color: '#64748b', fontWeight: 500 }}>
                      {l.label}
                    </span>
                  )}
                </span>
                {isSelected && <Icon name="check" size={14} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
