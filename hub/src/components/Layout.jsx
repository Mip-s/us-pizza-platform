import { Link, Outlet } from 'react-router-dom';
import { useCallback, useEffect, useState } from 'react';
import { useAuth, ROLE_LABELS } from '../auth.jsx';
import { t } from '../i18n.js';
import LangSelect from './LangSelect.jsx';
import AlertsPrompt from './AlertsPrompt.jsx';
import { usePush } from '../push.js';

// Page frame: brand header (with signed-in user + sign out) and footer.
// Alerts (9/10): one switch for every module on this device. Turning them on is MANDATORY: the full-screen step
// covers the hub until alerts are on (or the user signs out). Not for the admin account, and not on devices that
// can't do web push at all (they'd be locked out).
// Stopping alerts (9/10): tap "Alerts on" -> confirm -> alerts are turned off on this device AND the user is signed
// out (the hub can't be used without alerts; signing back in shows the alerts step again).
export default function Layout() {
  const { user, profile, signOut, setLanguage } = useAuth();
  const [langError, setLangError] = useState('');
  const name = profile?.full_name || user?.email || '';
  const isAdmin = profile?.role === 'admin';
  const push = usePush(isAdmin ? null : user);
  const mustTurnOn = !isAdmin && ['off', 'blocked', 'install'].includes(push.state);
  // keep the "Alerts are on" confirmation visible for a moment after the tap
  const [confirming, setConfirming] = useState(false);
  const closeConfirm = useCallback(() => setConfirming(false), []);
  useEffect(() => {
    if (mustTurnOn) setConfirming(true);
  }, [mustTurnOn]);
  const showToggle = !isAdmin && !['checking', 'unsupported'].includes(push.state);
  const [stopping, setStopping] = useState(false); // "Stop alerts?" dialog open
  const [leaving, setLeaving] = useState(false); // turning off + signing out: don't flash the alerts step
  const stopAndSignOut = async () => {
    setLeaving(true);
    if (await push.disable()) {
      await signOut();
    } else {
      setLeaving(false); // couldn't turn them off: alerts stay on, still signed in (the dialog shows the error)
    }
  };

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
              onClick={() => (push.state === 'on' ? setStopping(true) : push.enable())}
              disabled={push.busy}
              title={push.state === 'on' ? t('Tap to stop alerts (you will be signed out)') : push.error || undefined}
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
        <Outlet context={{ push }} />
      </main>
      {stopping && (
        <div className="alerts-overlay" role="dialog" aria-modal="true" aria-labelledby="stop-alerts-title">
          <div className="alerts-box">
            <h2 id="stop-alerts-title">{t('Stop alerts?')}</h2>
            <p>{t("You'll stop getting alerts on this device from every dashboard, and you'll be signed out. To use the hub again you'll need to turn alerts back on.")}</p>
            <button type="button" className="alerts-main" onClick={stopAndSignOut} disabled={leaving}>
              {leaving ? t('Working…') : t('Stop alerts and sign out')}
            </button>
            <button type="button" className="alerts-later" onClick={() => setStopping(false)} disabled={leaving}>
              {t('Keep alerts on')}
            </button>
            {push.error && <div className="alerts-error" role="alert">{push.error}</div>}
          </div>
        </div>
      )}
      {(mustTurnOn || confirming) && !isAdmin && !leaving && (
        <AlertsPrompt push={push} role={profile?.role} onClose={closeConfirm} onSignOut={signOut} />
      )}
      <footer>US Pizza Operations</footer>
    </div>
  );
}
