import { Link, Outlet } from 'react-router-dom';
import { useState } from 'react';
import { useAuth, ROLE_LABELS } from '../auth.jsx';
import { t } from '../i18n.js';
import LangSelect from './LangSelect.jsx';

// Page frame: brand header (with signed-in user + sign out) and footer.
export default function Layout() {
  const { user, profile, signOut, setLanguage } = useAuth();
  const [langError, setLangError] = useState('');
  const name = profile?.full_name || user?.email || '';

  return (
    <div className="wrap">
      <header className="hub-header">
        <div className="brand">
          <Link to="/">
            <img src="/logo.jpeg" alt="US Pizza" />
          </Link>
          <div>
            <div className="eyebrow">{t('Operations Hub')}</div>
            <h1>
              US Pizza <span>{t('Operations')}</span>
            </h1>
          </div>
        </div>
        <div className="user-badge">
          <div className="user-avatar" aria-hidden="true">{name.charAt(0).toUpperCase() || '?'}</div>
          <div className="user-text">
            <strong>{name}</strong>
            <small>{ROLE_LABELS[profile?.role] ? t(ROLE_LABELS[profile.role]) : ''}</small>
          </div>
          {profile?.role && profile.role !== 'admin' && (
            <LangSelect
              onChange={(lang) => setLanguage(lang).then(() => setLangError(''), (err) => setLangError(err.message))}
              title={langError || undefined}
            />
          )}
          <Link to="/account/password" className="logout-button account-link" title={t('Change password')}>
            {t('Change password')}
          </Link>
          <button type="button" className="logout-button" onClick={signOut}>
            {t('Sign out')}
          </button>
        </div>
      </header>
      <main>
        <Outlet />
      </main>
      <footer>US Pizza Operations</footer>
    </div>
  );
}
