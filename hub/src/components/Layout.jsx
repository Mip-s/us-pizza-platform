import { Link, Outlet } from 'react-router-dom';
import { useState } from 'react';
import { useAuth, ROLE_LABELS, LANGUAGES } from '../auth.jsx';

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
            <div className="eyebrow">Operations Hub</div>
            <h1>
              US Pizza <span>Operations</span>
            </h1>
          </div>
        </div>
        <div className="user-badge">
          <div className="user-avatar" aria-hidden="true">{name.charAt(0).toUpperCase() || '?'}</div>
          <div className="user-text">
            <strong>{name}</strong>
            <small>{ROLE_LABELS[profile?.role] || ''}</small>
          </div>
          {profile?.role && profile.role !== 'admin' && (
            <select
              className="lang-select"
              value={profile.preferred_language || 'en'}
              onChange={(e) => setLanguage(e.target.value).then(() => setLangError(''), (err) => setLangError(err.message))}
              aria-label="Language for messages you receive"
              title={langError || 'Language for messages you receive (e.g. stock count reminders)'}
            >
              {LANGUAGES.map(([code, label]) => (
                <option key={code} value={code}>{label}</option>
              ))}
            </select>
          )}
          <Link to="/account/password" className="logout-button account-link" title="Change password">
            Change password
          </Link>
          <button type="button" className="logout-button" onClick={signOut}>
            Sign out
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
