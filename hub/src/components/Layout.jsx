import { Link, Outlet, useLocation } from 'react-router-dom';
import { useCallback, useEffect, useRef, useState, Suspense } from 'react';
import { useAuth, ROLE_LABELS } from '../auth.jsx';
import { t } from '../i18n.js';
import LangSelect from './LangSelect.jsx';
import AlertsPrompt from './AlertsPrompt.jsx';
import { usePush, isDesktop, isAlertsSkipped, setAlertsSkipped } from '../push.js';
import { useUnreadCount } from '../notifications.js';

// Page frame: brand header (with signed-in user + sign out) and footer.
// Alerts (9/10): one switch for every module on this device. Turning them on is MANDATORY: the full-screen step
// covers the hub until alerts are on (or the user signs out). Not for the admin account, and not on devices that
// can't do web push at all (they'd be locked out).
// Stopping alerts (9/10): tap "Alerts on" -> confirm -> alerts are turned off on this device AND the user is signed
// out (the hub can't be used without alerts; signing back in shows the alerts step again).
// Computers (12/10): the alerts step offers "Continue without alerts on this computer" (an office PC with notifications
// blocked must not lock ops out). A banner then says alerts are off here, with a button to turn them on. Browsers
// that can't do push at all (e.g. some in-app browsers) get the same banner instead of nothing.
export default function Layout() {
  const { user, profile, signOut, setLanguage } = useAuth();
  const [langError, setLangError] = useState('');
  const name = profile?.full_name || user?.email || '';
  const isAdmin = profile?.role === 'admin';
  const push = usePush(isAdmin ? null : user);
  const unread = useUnreadCount(Boolean(user) && !isAdmin); // 15/10: notification centre bell; 17/12: counts only alerts new since Notifications was last opened
  const desktop = isDesktop();
  const [skipped, setSkipped] = useState(isAlertsSkipped);
  const skipAlerts = () => {
    setAlertsSkipped(true);
    setSkipped(true);
    setConfirming(false);
  };
  const askAgain = () => {
    setAlertsSkipped(false);
    setSkipped(false);
  };
  const skippedHere = desktop && skipped && ['off', 'blocked'].includes(push.state);
  const mustTurnOn = !isAdmin && ['off', 'blocked', 'install'].includes(push.state) && !skippedHere;
  // keep the "Alerts are on" confirmation visible for a moment after the tap
  const [confirming, setConfirming] = useState(false);
  const closeConfirm = useCallback(() => setConfirming(false), []);
  useEffect(() => {
    if (mustTurnOn) setConfirming(true);
  }, [mustTurnOn]);
  useEffect(() => {
    if (push.state === 'on') setSkipped(false); // turned on (here or in a module): the skip is cleared in push.js
  }, [push.state]);
  const banner = isAdmin ? null : skippedHere ? 'skipped' : push.state === 'unsupported' ? 'unsupported' : null;
  const showToggle = !isAdmin && !['checking', 'unsupported'].includes(push.state);
  // Account menu: closes on a tap outside it, on Escape and when the page changes
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const location = useLocation();
  useEffect(() => setMenuOpen(false), [location.pathname]);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const away = (e) => menuRef.current && !menuRef.current.contains(e.target) && setMenuOpen(false);
    const esc = (e) => e.key === 'Escape' && setMenuOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [menuOpen]);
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
        {/* 12/10: one account button instead of five controls in the header — opens a menu with alerts,
            language, change password and sign out. The dot shows the alerts state at a glance. */}
        <div className="header-tools">
        {/* 15/10: notification centre. Phones use the bell in the bottom bar (static/nav.js), so this one is for wide screens */}
        {!isAdmin && (
          <Link
            to="/notifications"
            className={`header-bell${location.pathname === '/notifications' ? ' is-active' : ''}`}
            aria-label={unread ? t('Notifications ({n} new)', { n: unread }) : t('Notifications')}
            title={t('Notifications')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.7 21a2 2 0 0 1-3.4 0" />
            </svg>
            {unread > 0 && <span className="header-bell-count">{unread > 99 ? '99+' : unread}</span>}
          </Link>
        )}
        <div className="account" ref={menuRef}>
          <button
            type="button"
            className="account-button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls="account-menu"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span className="user-avatar" aria-hidden="true">
              {name.charAt(0).toUpperCase() || '?'}
              {showToggle && <span className={`avatar-dot ${push.state === 'on' ? 'is-on' : ''}`} />}
            </span>
            <span className="user-text">
              <strong>{name}</strong>
              <small>{ROLE_LABELS[profile?.role] ? t(ROLE_LABELS[profile.role]) : ''}</small>
            </span>
            <span className="account-chevron" aria-hidden="true">▾</span>
          </button>
          {menuOpen && (
            <div className="account-menu" id="account-menu" role="menu" aria-label={t('Account')}>
              {showToggle && (
                <div className="menu-row">
                  <span className="menu-label">
                    <span className={`menu-dot ${push.state === 'on' ? 'is-on' : ''}`} aria-hidden="true" />
                    {push.state === 'on' ? t('Alerts on') : push.state === 'blocked' ? t('Alerts blocked') : t('Alerts off')}
                  </span>
                  <button
                    type="button"
                    role="menuitem"
                    className={`menu-action ${push.state === 'on' ? '' : 'is-primary'}`}
                    disabled={push.busy}
                    title={push.state === 'on' ? t('Tap to stop alerts (you will be signed out)') : push.error || undefined}
                    onClick={() => {
                      setMenuOpen(false);
                      if (push.state === 'on') setStopping(true);
                      else if (skippedHere) askAgain();
                      else push.enable();
                    }}
                  >
                    {push.busy ? t('Working…') : push.state === 'on' ? t('Stop alerts') : t('Turn on alerts')}
                  </button>
                </div>
              )}
              {profile?.role && profile.role !== 'admin' && (
                <label className="menu-row">
                  <span className="menu-label">{t('Language')}</span>
                  <LangSelect
                    onChange={(lang) => setLanguage(lang).then(() => setLangError(''), (err) => setLangError(err.message))}
                    title={langError || undefined}
                  />
                </label>
              )}
              {langError && <div className="menu-error" role="alert">{langError}</div>}
              <Link to="/account/password" role="menuitem" className="menu-item" onClick={() => setMenuOpen(false)}>
                {t('Change password')}
              </Link>
              <button type="button" role="menuitem" className="menu-item is-danger" onClick={signOut}>
                {t('Sign out')}
              </button>
            </div>
          )}
        </div>
        </div>
      </header>
      {banner && (
        <div className="alerts-banner" role="status">
          <span>
            {banner === 'skipped'
              ? t("Alerts are off on this computer, so you won't be told when something needs you. Use your phone for alerts, or turn them on here.")
              : t("This browser can't show alerts, so you won't be told when something needs you. On Android use Chrome; on iPhone add the hub to your Home Screen.")}
          </span>
          {banner === 'skipped' && (
            <button type="button" className="alerts-banner-btn" onClick={askAgain}>{t('Turn on alerts')}</button>
          )}
        </div>
      )}
      <main>
        <Suspense fallback={<div className="boot" aria-busy="true" />}>
          <Outlet context={{ push }} />
        </Suspense>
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
        <AlertsPrompt push={push} role={profile?.role} onClose={closeConfirm} onSignOut={signOut} canSkip={desktop} onSkip={skipAlerts} />
      )}
      <footer>US Pizza Operations</footer>
    </div>
  );
}
