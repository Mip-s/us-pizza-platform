import { Link, Outlet } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { useAuth, ROLE_LABELS } from '../auth.jsx';
import { t } from '../i18n.js';
import LangSelect from './LangSelect.jsx';
import AlertsPrompt from './AlertsPrompt.jsx';
import { usePush, isSnoozed } from '../push.js';

// Page frame: brand header (with signed-in user + sign out) and footer.
// Alerts (9/10): one switch for every module on this device; the "Turn on alerts" step shows after sign-in until
// the user turns them on or taps "Not now" (asked again the next day). Not for the admin account.
export default function Layout() {
  const { user, profile, signOut, setLanguage } = useAuth();
  const [langError, setLangError] = useState('');
  const name = profile?.full_name || user?.email || '';
  const isAdmin = profile?.role === 'admin';
  const push = usePush(isAdmin ? null : user);
  const [asking, setAsking] = useState(false);
  const canAsk = ['off', 'blocked', 'install'].includes(push.state);
  useEffect(() => {
    if (!isAdmin && canAsk && !isSnoozed()) setAsking(true);
  }, [isAdmin, canAsk]);
  const showToggle = !isAdmin && !['checking', 'unsupported'].includes(push.state);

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
          {showToggle && (
            <button
              type="button"
              className={`alerts-toggle ${push.state === 'on' ? 'is-on' : ''}`}
              onClick={() => (push.state === 'on' ? push.disable() : setAsking(true))}
              disabled={push.busy}
              title={push.state === 'on' ? t('Tap to turn alerts off on this device') : push.error || undefined}
            >
              <span className="alerts-dot" aria-hidden="true" />
              {push.busy ? t('Working…') : push.state === 'on' ? t('Alerts on') : push.state === 'blocked' ? t('Alerts blocked') : t('Turn on alerts')}
            </button>
          )}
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
      {asking && canAsk && <AlertsPrompt push={push} role={profile?.role} onClose={() => setAsking(false)} />}
      <footer>US Pizza Operations</footer>
    </div>
  );
}
