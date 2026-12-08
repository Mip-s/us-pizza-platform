import { useEffect, useRef, useState } from 'react';
import { MODULES } from '../modules.jsx';
import { canSeeModule } from '../auth.jsx';
import { t } from '../i18n.js';
import { clearSnooze, devicePlatform } from '../push.js';

// Full-screen "Turn on alerts" step after sign-in (9/10). One tap = alerts from every dashboard this user has
// (one subscription per device, see push.js). MANDATORY (Mip, 9/10): no "Not now" — the hub stays covered until
// alerts are on for this device; the only way out is signing out. Devices that can't do web push at all
// ('unsupported') are never blocked (see Layout.jsx). Three cases:
//   off     -> one big button (the browser then shows its own Allow box)
//   install -> iPhone: alerts only work from the Home Screen app, so show how to add it
//   blocked -> notifications were refused before: show how to allow them again, with the steps for THIS kind of
//              device (computer / Android / iPhone Home Screen app) (12/10)
// canSkip (12/10, desktops only): "Continue without alerts on this computer" — an office PC whose notifications are
// blocked must not lock ops out; their phone gets the alerts. Phones still have to turn alerts on.
export default function AlertsPrompt({ push, role, onClose, onSignOut, canSkip = false, onSkip }) {
  const [done, setDone] = useState(false);
  const btn = useRef(null);
  const covers = MODULES.filter((m) => m.url && canSeeModule(m, role)).map((m) => t(m.name));

  useEffect(() => {
    btn.current?.focus();
  }, []);
  // iPhone: once they open it from the Home Screen and come back, check again
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && push.recheck();
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const turnOn = async () => {
    if (await push.enable()) clearSnooze();
  };
  // On — from the tap here, or turned on in another tab / module: confirm briefly, then uncover the hub
  useEffect(() => {
    if (push.state !== 'on') return undefined;
    setDone(true);
    const timer = setTimeout(onClose, 1500);
    return () => clearTimeout(timer);
  }, [push.state, onClose]);
  const retry = async () => {
    await push.recheck();
    if (typeof Notification !== 'undefined' && Notification.permission !== 'denied') await turnOn();
  };

  const state = push.state;
  const platform = devicePlatform();
  return (
    <div className="alerts-overlay" role="dialog" aria-modal="true" aria-labelledby="alerts-title">
      <div className={`alerts-box ${state === 'install' && !done ? 'is-install' : ''}`}>
        <div className="alerts-bell" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
            <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          </svg>
        </div>

        {done ? (
          <>
            <h2 id="alerts-title">{t('Alerts are on')}</h2>
            <p>{t("You'll get alerts on this device from every dashboard you use.")}</p>
          </>
        ) : state === 'install' ? (
          <>
            <h2 id="alerts-title">{t('Add the hub to your Home Screen')}</h2>
            <p>{t('Alerts are required to use the hub. On iPhone, they only work from the Home Screen app.')}</p>
            <p className="alerts-hint alerts-inapp">{t('Opened this link from WhatsApp, Telegram or email? Open it in Safari first, then follow the steps.')}</p>
            {/* Picture guide (9/10): screenshots with the button to tap marked in red; sized to fit one iPhone screen */}
            <ol className="alerts-steps alerts-guide">
              <li>
                {t('Tap the Share button (square with an arrow) at the bottom of Safari.')}
                <img className="alerts-shot" src="/alerts-step1.webp" width="900" height="328" alt="" aria-hidden="true" />
              </li>
              <li>
                {t('Choose "Add to Home Screen", then "Add".')}
                <img className="alerts-shot" src="/alerts-step2.webp" width="900" height="262" alt="" aria-hidden="true" />
              </li>
              <li>
                {t('Open US Pizza from your Home Screen, sign in and tap "Turn on alerts".')}
                <img className="alerts-shot" src="/alerts-step3.webp" width="900" height="238" alt="" aria-hidden="true" />
              </li>
            </ol>

          </>
        ) : state === 'blocked' ? (
          <>
            <h2 id="alerts-title">{t('Alerts are blocked on this device')}</h2>
            <p>{t('Notifications for the hub were turned off. To allow them again:')}</p>
            {platform === 'desktop' ? (
              <ol className="alerts-steps">
                <li>{t('Click the icon to the left of the web address (a lock or sliders icon).')}</li>
                <li>{t('Find Notifications and set it to Allow, then reload the page.')}</li>
                <li>{t('Then come back and tap "Try again".')}</li>
              </ol>
            ) : platform === 'ios-app' ? (
              <ol className="alerts-steps">
                <li>{t('Open iPhone Settings → Notifications → US Pizza Ops → turn on Allow Notifications.')}</li>
                <li>{t('Then come back and tap "Try again".')}</li>
              </ol>
            ) : (
              <ol className="alerts-steps">
                <li>{t('In the browser: tap the icon next to the web address → Notifications (or Site settings → Notifications) → Allow.')}</li>
                <li>{t('Installed app on Android: hold the US Pizza icon → App info → Notifications → On.')}</li>
                <li>{t('Then come back and tap "Try again".')}</li>
              </ol>
            )}
            {platform === 'desktop' && (
              <p className="alerts-hint">{t('On a work computer, IT may have turned notifications off. You can continue without alerts here and get them on your phone instead.')}</p>
            )}
            <button ref={btn} type="button" className="alerts-main" onClick={retry} disabled={push.busy}>
              {push.busy ? t('Working…') : t('Try again')}
            </button>
          </>
        ) : (
          <>
            <h2 id="alerts-title">{t('Turn on alerts')}</h2>
            <p>{t('Alerts are required to use the hub. You get told on this device when something needs you: a device goes down, a fault is assigned, a GRN is missing, a customer complains.')}</p>
            {covers.length > 0 && (
              <p className="alerts-covers">
                <strong>{t('One tap covers:')}</strong> {covers.join(' · ')}
              </p>
            )}
            <button ref={btn} type="button" className="alerts-main" onClick={turnOn} disabled={push.busy}>
              {push.busy ? t('Working…') : t('Turn on alerts')}
            </button>
            <p className="alerts-hint">{t('Your browser will ask — tap "Allow".')}</p>
          </>
        )}
        {!done && canSkip && (state === 'off' || state === 'blocked') && (
          <button type="button" className="alerts-later alerts-skip" onClick={onSkip}>{t('Continue without alerts on this computer')}</button>
        )}
        {!done && (
          <button type="button" className="alerts-later" onClick={onSignOut}>{t('Sign out')}</button>
        )}
        {push.error && !done && <div className="alerts-error" role="alert">{push.error}</div>}
      </div>
    </div>
  );
}
