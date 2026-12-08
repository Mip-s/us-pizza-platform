import React, { useState, useEffect, useCallback, useRef } from 'react';
import { createClient } from '@supabase/supabase-js';
import logo from './logo.jpeg';
import './App.css';
import AccountMenu, { BackLink } from './AccountMenu';
import { t, useLang, locale, setLang, getLang, syncLangFromProfile, LANGS, LANGUAGE_NAMES } from './i18n';

// Initialize Supabase
const SUPABASE_URL = process.env.REACT_APP_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.REACT_APP_SUPABASE_ANON_KEY;
const VAPID_PUBLIC_KEY = process.env.REACT_APP_VAPID_PUBLIC_KEY;
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// The app lives under /uptime (package.json "homepage"). Served both inside the Operations
// hub (us-pizza-operations…/uptime) and on its own Worker URL; API + files use this base.
const BASE = process.env.PUBLIC_URL || '';
// Inside the hub the URL path starts with /uptime -> show a way back to the hub home.
const IN_HUB = window.location.pathname.startsWith('/uptime');
const hubHome = IN_HUB ? '/' : 'https://us-pizza-operations.fazdagroll.workers.dev/';

// Converts a base64url VAPID key into the Uint8Array format the Push API expects.
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  return Uint8Array.from([...rawData].map((char) => char.charCodeAt(0)));
}

// Channel metadata: maps raw DB channel values to display labels/order
// ODS = order display screen (TV)
const CHANNEL_META = {
  pos: { label: 'POS', order: 1 },
  kds: { label: 'KDS', order: 2 },
  kiosk: { label: 'SOK', order: 3 },
  ods: { label: 'ODS', order: 4 },
};
const CHANNEL_ORDER = ['pos', 'kds', 'kiosk', 'ods'];
// Devices pinged from the POS (lan_state.kind): one chip per type, shown after POS/KDS/SOK/ODS
const LAN_KIND_LABEL = { kds: 'KDS', kiosk: 'SOK', nvr: 'NVR', camera: 'CCTV', printer: 'Printers', card_reader: 'Card readers', speaker: 'Speakers', router: 'Router', switch: 'Switch', ap: 'Wi-Fi', display: 'Displays', other: 'Other devices' };
const LAN_KIND_ORDER = ['nvr', 'camera', 'printer', 'card_reader', 'speaker', 'router', 'switch', 'ap', 'display', 'other'];

// Pull-to-refresh: how far (px, after resistance) to drag before releasing refreshes
const PULL_THRESHOLD = 70;

// Status names as shown (English keys for t())
const STATUS_LABELS = { CRITICAL_DOWN: 'CRITICAL DOWN', DEGRADED: 'DEGRADED', HEALTHY: 'HEALTHY', UNMONITORED: 'UNMONITORED' };
const statusLabel = (s) => (STATUS_LABELS[s] ? t(STATUS_LABELS[s]) : String(s || '').replace('_', ' '));

// Alert texts are written in English by worker/core.js (composeAlert); translate them for display.
function alertText(msg) {
  if (!msg) return msg;
  let s = String(msg);
  let prefix = '';
  let m = s.match(/^✅ (.+?) back online\. (.*)$/s);
  if (m) {
    prefix = `${t('✅ {systems} back online.', { systems: m[1] })} `;
    s = m[2];
  }
  // App-closed sentence appended by composeAlert
  const mc = s.match(/^(.*?) ?📴 App closed \(device is on\): (.+)\. Please contact the outlet staff to open it\.$/s);
  let suffix = '';
  if (mc) {
    s = mc[1];
    suffix = ` ${t('📴 App closed (device is on): {systems}. Please contact the outlet staff to open it.', { systems: mc[2] })}`;
  }
  const rules = [
    [/^🚨 CRITICAL: (.+) cannot take any orders -- the POS app is closed\.$/s,
      (x) => t('🚨 CRITICAL: {name} cannot take any orders -- the POS app is closed.', { name: x[1] })],
    [/^🚨 CRITICAL: (.+) has apps closed on several channels\.$/s,
      (x) => t('🚨 CRITICAL: {name} has apps closed on several channels.', { name: x[1] })],
    [/^🚨 CRITICAL OUTAGE: (.+) cannot take any orders -- POS is completely down \((.+)\)\. Dispatch immediately to restore service\.$/s,
      (x) => t('🚨 CRITICAL OUTAGE: {name} cannot take any orders — POS is completely down ({systems}). Dispatch immediately to restore service.', { name: x[1], systems: x[2] })],
    [/^🚨 CRITICAL OUTAGE: (.+) has multiple channels completely down: (.+)\. Dispatch immediately to restore service\.$/s,
      (x) => t('🚨 CRITICAL OUTAGE: {name} has multiple channels completely down: {systems}. Dispatch immediately to restore service.', { name: x[1], systems: x[2] })],
    [/^✅ RESOLVED: (.+) has recovered to normal operations\. All channels online\.$/s,
      (x) => t('✅ RESOLVED: {name} has recovered to normal operations. All channels online.', { name: x[1] })],
    [/^INFO: (.+) status is (.+)$/s, (x) => t('INFO: {name} status is {status}', { name: x[1], status: statusLabel(x[2]) })],
  ];
  for (const [re, fn] of rules) {
    m = s.match(re);
    if (m) return prefix + fn(m) + suffix;
  }
  m = s.match(/^⚠️ DEGRADED SERVICE: (.+?) is operating at reduced capacity\.(.*)$/s);
  if (m) {
    const rest = m[2].replace(/ (Still fully down|Fully down|Still partially down|Partially down): (.+?)\.(?= |$)/g, (_, what, list) => ` ${t(what)}: ${list}.`);
    return prefix + t('⚠️ DEGRADED SERVICE: {name} is operating at reduced capacity.', { name: m[1] }) + rest + suffix;
  }
  return prefix + s + suffix;
}

// Language picker (the same setting as the hub's; saved to the profile so push messages follow it too)
const LangSelect = ({ onChange }) => (
  <select className="lang-select" value={getLang()} onChange={(e) => onChange(e.target.value)} aria-label={t('Language')}>
    {LANGS.map((code) => (
      <option key={code} value={code} lang={code}>{LANGUAGE_NAMES[code]}</option>
    ))}
  </select>
);
const saveLanguage = async (lang) => {
  setLang(lang);
  const { error } = await supabase.rpc('set_my_language', { p_language: lang });
  if (error) console.error('Could not save language:', error.message);
};

// Role display labels
const ROLE_LABELS = {
  operations_team: 'Operations Team',
  area_manager: 'Area Manager',
  outlet_manager: 'Outlet Manager',
};

// Login screen shown when there is no active session
const Login = ({ onLogin, loading, errorMessage }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const handleSubmit = (e) => {
    e.preventDefault();
    onLogin(email, password);
  };

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={handleSubmit}>
        <LangSelect onChange={setLang} />
        <img src={logo} alt="US Pizza" className="login-logo" />
        <div className="eyebrow"><span className="live-dot" /> {t('Live operations')}</div>
        <h1 className="login-title">US Pizza <span>{t('Operations')}</span></h1>
        <p className="login-subtitle">{t('Sign in with your admin or manager account.')}</p>

        {errorMessage && <div className="login-error">{errorMessage}</div>}

        <label className="login-label" htmlFor="email">{t('Email')}</label>
        <input
          id="email"
          type="email"
          className="login-input"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="username"
          required
        />

        <label className="login-label" htmlFor="password">{t('Password')}</label>
        <input
          id="password"
          type="password"
          className="login-input"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />

        <button type="submit" className="login-button" disabled={loading}>
          {loading ? t('Signing in…') : t('Sign in')}
        </button>
      </form>
    </div>
  );
};

// Toast notification component
// onClose must be stable (useCallback): an inline arrow changes on every parent render, which restarted the
// 6 s timer on every 15 s poll so toasts never went away by themselves.
const Toast = ({ id, message, type, onClose }) => {
  const close = useCallback(() => onClose(id), [onClose, id]);
  useEffect(() => {
    const timer = setTimeout(close, 6000);
    return () => clearTimeout(timer);
  }, [close]);

  const tone = {
    critical: 'toast-critical',
    high: 'toast-warning',
    resolved: 'toast-success',
    info: 'toast-info',
  }[type] || 'toast-info';

  return (
    <div
      className={`toast ${tone} animate-slide-in`}
      onClick={close}
      role="alert"
      title={t('Click to dismiss')}
    >
      <span className="toast-dot" aria-hidden="true" />
      <span className="toast-text">{alertText(message)}</span>
      <button
        type="button"
        className="toast-close"
        onClick={(e) => {
          e.stopPropagation();
          close();
        }}
        aria-label={t('Close notification')}
      >
        ×
      </button>
    </div>
  );
};

// Main Dashboard Component (rendered once a session + profile are loaded)

function Dashboard({ session, profile, onLogout }) {
  const [outlets, setOutlets] = useState([]);
  const [channelRows, setChannelRows] = useState([]);
  const [expandedChannels, setExpandedChannels] = useState(() => new Set());
  const [openDevices, setOpenDevices] = useState(() => new Set()); // LAN device rows showing their IP / MAC
  const toggleDevice = (key) =>
    setOpenDevices((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  // "seen" = the last time the device itself answered (last_ok_at), not the last time the POS checked it.
  const seenLabel = (okAt) => {
    if (!okAt) return t('never seen');
    const d = new Date(okAt);
    const time = d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(locale()) : d.toLocaleString(locale());
    return t('seen {time}', { time });
  };
  // Dropdown under a LAN device row: the IP the POS reached it at now (it can change: devices are found by MAC) and its MAC.
  const deviceDetails = (key, d) =>
    openDevices.has(key) && (
      <div className="device-details">
        <span>{t('IP address')}: <b>{d.ip || '-'}</b></span>
        {d.mac && <span>MAC: <b>{d.mac}</b></span>}
      </div>
    );
  const [toasts, setToasts] = useState([]);
  const dismissToast = useCallback((id) => setToasts((prev) => prev.filter((x) => x.id !== id)), []);
  const [filterStatus, setFilterStatus] = useState('ALL');
  // sort + cascading filters (Region -> Outlet -> Device), 6/11
  const [sortKey, setSortKey] = useState('status');
  const [sortDir, setSortDir] = useState('asc');
  const [fRegion, setFRegion] = useState('');
  const [fOutlet, setFOutlet] = useState('');
  const [fDevice, setFDevice] = useState('');
  const [searchQuery, setSearchQuery] = useState(() => new URLSearchParams(window.location.search).get('q') || ''); // ?q= from the hub
  const [loading, setLoading] = useState(true);
  const [pushSupported, setPushSupported] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [statusError, setStatusError] = useState('');

  // iOS only supports Web Push for a site installed via "Add to Home
  // Screen" (running standalone), not a regular Safari tab. Detect this
  // so we can show the right instructions instead of a silently-broken button.
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const needsIosInstall = isIos && !isStandalone;

  // Check whether this browser already has an active push subscription.
  useEffect(() => {
    const supported = 'serviceWorker' in navigator && 'PushManager' in window && !!VAPID_PUBLIC_KEY;
    setPushSupported(supported);
    if (!supported) return;

    // Root service worker on purpose: inside the hub it's the hub's single worker (one alert
    // subscription for the whole hub); on the old uptime URL it's this app's own /sw.js.
    navigator.serviceWorker.register('/sw.js').then(async (registration) => {
      const existing = await registration.pushManager.getSubscription();
      // A subscription made with a different (old) VAPID key can't receive alerts:
      // treat it as "not subscribed" so the button offers to re-enable.
      let matchesKey = !!existing;
      try {
        const current = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
        const used = existing?.options?.applicationServerKey
          ? new Uint8Array(existing.options.applicationServerKey)
          : null;
        if (used) matchesKey = used.length === current.length && used.every((b, i) => b === current[i]);
      } catch {
        /* older browsers don't expose options — assume it matches */
      }
      setPushSubscribed(!!existing && matchesKey);
    }).catch((err) => console.error('Service worker registration failed:', err));
  }, []);

  const handleEnablePush = async () => {
    if (needsIosInstall) {
      setPushError(t('On iPhone, tap Share → "Add to Home Screen" first, then open the app from your Home Screen to enable alerts.'));
      return;
    }
    setPushBusy(true);
    setPushError('');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setPushError(t('Notification permission was not granted.'));
        setPushBusy(false);
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      // If this browser still has a subscription made with an older VAPID key
      // (e.g. after rotating keys), the browser refuses to re-subscribe with the
      // new key — remove the old one first (from the browser and from Supabase).
      const existing = await registration.pushManager.getSubscription();
      if (existing) {
        await supabase.from('push_subscriptions').delete().eq('endpoint', existing.endpoint);
        await existing.unsubscribe();
      }
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });

      const json = subscription.toJSON();
      const { error } = await supabase.from('push_subscriptions').upsert(
        {
          user_id: session.user.id,
          endpoint: json.endpoint,
          p256dh: json.keys.p256dh,
          auth: json.keys.auth,
        },
        { onConflict: 'endpoint' }
      );
      if (error) throw error;

      setPushSubscribed(true);
    } catch (err) {
      console.error('Failed to enable push notifications:', err);
      setPushError(t('Could not enable notifications. Please try again.'));
    } finally {
      setPushBusy(false);
    }
  };

  // No disable (9/10): alerts are required for the hub; this dashboard can only turn them on.

  // Live status comes from the dashboard's own API (/api/status, Cloudflare D1),
  // which only returns the outlets this user is allowed to see.
  const lastAlertIdRef = useRef(0);
  const failCountRef = useRef(0); // only show the banner after 2 failed refreshes in a row

  const fetchingRef = useRef(false); // one poll at a time: overlapping polls added the same alerts twice
  const fetchStatus = useCallback(async () => {
    if (fetchingRef.current) return;
    fetchingRef.current = true;
    try {
      const { data: { session: current } } = await supabase.auth.getSession();
      if (!current) return;
      const since = lastAlertIdRef.current;
      const res = await fetch(`${BASE}/api/status${since ? `?since=${since}` : ''}`, {
        headers: { Authorization: `Bearer ${current.access_token}` },
        cache: 'no-store',
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      failCountRef.current = 0;
      setStatusError('');

      const order = { CRITICAL_DOWN: 0, DEGRADED: 1, HEALTHY: 2, UNMONITORED: 3 };
      const sorted = (data.outlets || [])
        .slice()
        .sort((a, b) => (order[a.overall_status] ?? 9) - (order[b.overall_status] ?? 9) || a.code.localeCompare(b.code));
      setOutlets(sorted);
      setChannelRows(sorted.flatMap((o) => o.stations.map((s) => ({ ...s, outlet_id: o.outlet_id }))));

      // Toasts for alerts raised since the previous poll (not on first load)
      if (since && data.alerts?.length) {
        // Skip alerts already on screen: a duplicate id gave two toasts the same React key, and the
        // leftover copy could no longer be closed with ×.
        setToasts((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          const fresh = data.alerts
            .map((a) => ({
              id: `alert-${a.id}`,
              message: a.message,
              type: a.overall_status === 'CRITICAL_DOWN' ? 'critical' : a.overall_status === 'DEGRADED' ? 'high' : 'resolved',
            }))
            .filter((x) => !seen.has(x.id) && seen.add(x.id));
          return fresh.length ? [...prev, ...fresh].slice(-5) : prev; // newest 5 only, so a night of alerts can't fill the screen
        });
      }
      lastAlertIdRef.current = data.last_alert_id || since;
    } catch (error) {
      console.error('Error fetching status:', error);
      failCountRef.current += 1;
      if (failCountRef.current < 2) return; // ignore a single blip; keep showing the last good data
      setStatusError(
        error instanceof TypeError || /404|Unexpected token/.test(String(error.message))
          ? t('Live status service is not reachable. (Running locally? Start the Worker with "npx wrangler dev" too.)')
          : t('Could not load live status: {error}', { error: error.message })
      );
    } finally {
      fetchingRef.current = false;
      setLoading(false);
    }
  }, []);

  // New-version check: an open page (especially the installed phone app, which is
  // rarely closed) keeps running the old code after a deploy. Compare the script this
  // page loaded with the latest build's asset-manifest.json.
  const [updateReady, setUpdateReady] = useState(false);
  const checkForUpdate = useCallback(async () => {
    if (process.env.NODE_ENV !== 'production') return false;
    try {
      const current = document.querySelector('script[src*="/static/js/main."]')?.getAttribute('src');
      if (!current) return false;
      const res = await fetch(`${BASE}/asset-manifest.json`, { cache: 'no-store' });
      if (!res.ok) return false;
      const latest = (await res.json())?.files?.['main.js'];
      const isNew = Boolean(latest && latest !== current);
      if (isNew) setUpdateReady(true);
      return isNew;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    checkForUpdate();
    const timer = setInterval(checkForUpdate, 2 * 60 * 1000);
    // Coming back to the app (e.g. reopening it from the phone's app switcher):
    // if a new version is out, load it straight away - nobody is mid-task.
    const onVisible = async () => {
      if (document.visibilityState === 'visible' && (await checkForUpdate())) window.location.reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [checkForUpdate]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      // Pull-to-refresh / Refresh button also picks up a new dashboard version
      if (await checkForUpdate()) {
        window.location.reload();
        return;
      }
      await fetchStatus();
    } finally {
      setRefreshing(false);
    }
  };

  // Pull-to-refresh for phones: at the very top of the page, drag down past the
  // threshold and let go. Works in the installed (home screen) app too, where the
  // browser's own pull-to-refresh isn't available.
  const [pullDistance, setPullDistance] = useState(0);
  const pullRef = useRef({ startY: null, distance: 0 });
  const refreshRef = useRef(handleRefresh);
  refreshRef.current = handleRefresh;

  useEffect(() => {
    const onStart = (e) => {
      // only when already scrolled to the top, and with a single finger
      pullRef.current.startY = window.scrollY <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null;
      pullRef.current.distance = 0;
    };
    const onMove = (e) => {
      if (pullRef.current.startY === null) return;
      const dy = e.touches[0].clientY - pullRef.current.startY;
      if (dy <= 0 || window.scrollY > 0) {
        pullRef.current.distance = 0;
        setPullDistance(0);
        return;
      }
      const distance = Math.min(dy * 0.5, 110); // resistance, like native pull-to-refresh
      pullRef.current.distance = distance;
      setPullDistance(distance);
      if (e.cancelable) e.preventDefault(); // stop the page from bouncing while pulling
    };
    const onEnd = () => {
      if (pullRef.current.startY === null) return;
      const pulledEnough = pullRef.current.distance >= PULL_THRESHOLD;
      pullRef.current = { startY: null, distance: 0 };
      setPullDistance(0);
      if (pulledEnough) refreshRef.current();
    };
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
    window.addEventListener('touchcancel', onEnd);
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onEnd);
    };
  }, []);

  // Poll every 30 seconds while the tab is visible (and immediately when it becomes visible again). Hidden tabs
  // don't poll: every poll reads ~1k D1 rows and D1's free plan allows 5M reads/day (hit on 7/12).
  useEffect(() => {
    fetchStatus();
    const timer = setInterval(() => document.visibilityState === 'visible' && fetchStatus(), 30000);
    const onVisible = () => document.visibilityState === 'visible' && fetchStatus();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [fetchStatus]);

  // Group channel status rows by outlet, then by channel (pos/kds/kiosk/ods)
  const channelsByOutlet = channelRows.reduce((acc, row) => {
    if (!acc[row.outlet_id]) acc[row.outlet_id] = {};
    if (!acc[row.outlet_id][row.channel]) acc[row.outlet_id][row.channel] = [];
    acc[row.outlet_id][row.channel].push(row);
    return acc;
  }, {});

  // KDS screens / SOK kiosks pinged by the POS (lan kind 'kds' / 'kiosk') share the one KDS / SOK card with the
  // stations from the flows. A flow station that has data wins; a ping fills in stations that are unknown/stale
  // and adds the ones with no flow.
  const withPings = (outletId, channel, rows, lan) => {
    const pings = (lan || []).filter((d) => d.kind === channel);
    if (!pings.length) return rows;
    const byName = new Map(rows.map((r) => [r.station, r]));
    for (const d of pings) {
      const cur = byName.get(d.device);
      if (cur && cur.status !== 'unknown' && cur.status !== 'stale') continue;
      byName.set(d.device, {
        outlet_id: outletId,
        channel,
        station: d.device,
        status: d.state === 'down' ? 'confirmed' : d.state === 'stale' ? 'stale' : 'normal',
        cause: d.state === 'down' ? 'ping' : null,
        last_seen_at: d.last_seen_at,
        last_ok_at: d.last_ok_at,
        ip: d.ip,
        mac: d.mac,
      });
    }
    return [...byName.values()];
  };

  const getChannelSummaries = (outletId, lan) => {
    const channels = { ...(channelsByOutlet[outletId] || {}) };
    for (const ch of ['kds', 'kiosk']) {
      const pinged = withPings(outletId, ch, channels[ch] || [], lan);
      if (pinged.length) channels[ch] = pinged;
    }
    // Only show channels this outlet actually has (e.g. most outlets have no SOK / ODS)
    return CHANNEL_ORDER.filter((key) => (channels[key] || []).length > 0).map((key) => {
      const stations = (channels[key] || []).slice().sort((a, b) => a.station.localeCompare(b.station));
      // Only 'confirmed' counts as down. 'suspected' is an internal grace
      // period before confirmation and is intentionally treated the same
      // as 'normal' here so it never surfaces in the UI or notifications.
      const closedCount = stations.filter((s) => s.status === 'confirmed' && s.cause === 'app_closed').length;
      const confirmedCount = stations.filter((s) => s.status === 'confirmed').length - closedCount;
      // 'unknown' = no heartbeat has ever reported this station (not monitored yet)
      const monitored = stations.filter((s) => s.status !== 'unknown').length;
      // 'stale' = checked by the POS, but the POS hasn't reported for a while (no recent data)
      const staleCount = stations.filter((s) => s.status === 'stale').length;
      // 'closed_early' = switched off shortly before closing time: not an issue, no alert
      const closedEarlyCount = stations.filter((s) => s.status === 'closed_early').length;
      return {
        key,
        label: CHANNEL_META[key].label,
        stations,
        downCount: confirmedCount,
        pingDownCount: stations.filter((s) => s.status === 'confirmed' && s.cause === 'ping').length, // KDS / SOK found down by ping: counted as a LAN device for the outlet banner
        closedCount, // device on, app closed -> staff must open it (not a breakdown)
        total: stations.length,
        monitored,
        staleCount,
        closedEarlyCount,
      };
    });
  };

  const toggleChannel = (outletId, channelKey) => {
    const key = `${outletId}:${channelKey}`;
    setExpandedChannels((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Status is computed server-side (/api/status) from live station states:
  // CRITICAL_DOWN | DEGRADED | HEALTHY | UNMONITORED (no heartbeat received yet).
  // A healthy outlet with any LAN device (KDS etc.) down shows as DEGRADED (orange) so it isn't mistaken for all-green.
  const getEffectiveStatus = (outlet) => {
    const base = outlet.overall_status || 'UNMONITORED';
    if (base === 'HEALTHY' && (outlet.lan || []).some((d) => d.state === 'down')) return 'DEGRADED';
    return base;
  };

  // Filter outlets by status (handle null overall_status)
  // Status filter + free-text search on outlet name / code / region
  const query = searchQuery.trim().toLowerCase();
  const STATUS_ORDER = { CRITICAL_DOWN: 0, DEGRADED: 1, HEALTHY: 2, UNMONITORED: 3 };
  // Cascading filters (6/11): Region -> Outlet (only that region's) -> Device (only types those outlets have; counts the ones down)
  const regions = [...new Set(outlets.map((o) => o.region).filter(Boolean))].sort();
  const regionOutlets = outlets.filter((o) => !fRegion || o.region === fRegion);
  const scopeOutlets = regionOutlets.filter((o) => !fOutlet || o.outlet_id === fOutlet);
  const scopeIds = new Set(scopeOutlets.map((o) => o.outlet_id));
  const deviceOptions = CHANNEL_ORDER.map((key) => {
    const rows = channelRows.filter((r) => scopeIds.has(r.outlet_id) && r.channel === key);
    return { key, total: rows.length, down: new Set(rows.filter((r) => r.status === 'confirmed').map((r) => r.outlet_id)).size };
  }).filter((d) => d.total > 0);
  const deviceDown = (o, key) => channelRows.some((r) => r.outlet_id === o.outlet_id && r.channel === key && r.status === 'confirmed');
  const sortVal = {
    status: (o) => STATUS_ORDER[getEffectiveStatus(o)] ?? 9,
    code: (o) => o.code,
    name: (o) => String(o.outlet_name || ''),
    region: (o) => String(o.region || ''),
    down: (o) => o.active_downtime_count || 0,
    alert: (o) => o.last_alert_time || 0,
  }[sortKey];
  const dir = sortDir === 'asc' ? 1 : -1;
  const filteredOutlets = outlets
    .filter((o) => {
      if (filterStatus !== 'ALL' && getEffectiveStatus(o) !== filterStatus) return false;
      if (fRegion && o.region !== fRegion) return false;
      if (fOutlet && o.outlet_id !== fOutlet) return false;
      if (fDevice && !deviceDown(o, fDevice)) return false;
      if (!query) return true;
      return [o.outlet_name, o.code, o.region].some((v) => String(v || '').toLowerCase().includes(query));
    })
    .sort((a, b) => {
      const x = sortVal(a);
      const y = sortVal(b);
      const c = typeof x === 'string' ? x.localeCompare(y) : x - y;
      return dir * c || STATUS_ORDER[getEffectiveStatus(a)] - STATUS_ORDER[getEffectiveStatus(b)] || a.code.localeCompare(b.code);
    });
  const anyScope = fRegion || fOutlet || fDevice;

  const statusStats = {
    CRITICAL_DOWN: outlets.filter((o) => getEffectiveStatus(o) === 'CRITICAL_DOWN').length,
    DEGRADED: outlets.filter((o) => getEffectiveStatus(o) === 'DEGRADED').length,
    HEALTHY: outlets.filter((o) => getEffectiveStatus(o) === 'HEALTHY').length,
    UNMONITORED: outlets.filter((o) => getEffectiveStatus(o) === 'UNMONITORED').length,
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'CRITICAL_DOWN':
        return 'outlet-card outlet-critical';
      case 'DEGRADED':
        return 'outlet-card outlet-degraded';
      case 'HEALTHY':
        return 'outlet-card outlet-healthy';
      default:
        return 'outlet-card outlet-unknown';
    }
  };

  const getStatusIcon = (status) => {
    switch (status) {
      case 'CRITICAL_DOWN':
        return '🚨';
      case 'DEGRADED':
        return '⚠️';
      case 'HEALTHY':
        return '✅';
      default:
        return 'ℹ️';
    }
  };

  const pullVisible = pullDistance > 0 || refreshing;
  return (
    <div className="dashboard-shell">
      <div
        className={`pull-indicator ${pullVisible ? 'pull-visible' : ''} ${refreshing ? 'pull-refreshing' : ''}`}
        style={pullDistance > 0 ? { transform: `translate(-50%, ${pullDistance}px)`, transition: 'none' } : undefined}
        aria-hidden="true"
      >
        <span
          className="pull-arrow"
          style={{ transform: `rotate(${refreshing ? 0 : Math.min(pullDistance / PULL_THRESHOLD, 1) * 180}deg)` }}
        >
          {refreshing ? '' : '↓'}
        </span>
        <span className="pull-text">
          {refreshing ? t('Refreshing…') : pullDistance >= PULL_THRESHOLD ? t('Release to refresh') : t('Pull to refresh')}
        </span>
      </div>
      <div className="dashboard-container">
        {/* Header */}
        {/* 23/10: same header as the other modules — back link, refresh and the account menu on one row, then the title */}
        <header className="dashboard-header">
          <div className="top-row">
            {IN_HUB ? <BackLink hubHome={hubHome} /> : <span />}
            <div className="top-tools">
              <button
                type="button"
                className="icon-tool"
                onClick={handleRefresh}
                disabled={refreshing}
                title={t('Refresh outlet and channel status now')}
                aria-label={t('Refresh')}
              >
                <span className={`refresh-icon ${refreshing ? 'spinning' : ''}`} aria-hidden="true">⟳</span>
              </button>
              <span className="ops-bell-slot" />
              <AccountMenu
                name={profile?.full_name || session?.user?.email}
                detail={ROLE_LABELS[profile?.role] ? t(ROLE_LABELS[profile.role]) : t('Signed in')}
                push={{ supported: pushSupported, needsIosInstall, subscribed: pushSubscribed, busy: pushBusy, error: pushError, enable: handleEnablePush }}
                hubHome={hubHome}
                onSignOut={onLogout}
              >
                <LangSelect onChange={saveLanguage} />
              </AccountMenu>
            </div>
          </div>
          <div>
            <div className="eyebrow"><span className="live-dot" /> {t('POS Uptime Monitor')}</div>
            <h1>{t('Outlet devices')}</h1>
            <p>{t('POS, KDS and kiosks check in every 5 minutes. Two missed check-ins and a device is marked down.')}</p>
          </div>
        </header>
        {pushError && <div className="push-error">{pushError}</div>}
        {statusError && <div className="push-error">{statusError}</div>}
        {updateReady && (
          <div className="update-banner">
            <span>{t('A new version of the dashboard is available.')}</span>
            <button type="button" onClick={() => window.location.reload()}>{t('Update now')}</button>
          </div>
        )}

        <div className="section-heading">
          <div><span className="section-kicker">{t('Network overview')}</span><h2>{t("Today's health snapshot")}</h2></div>
          <span className="outlet-count">
            {t('{n} of {total} outlets monitored', { n: outlets.length - statusStats.UNMONITORED, total: outlets.length })}
          </span>
        </div>

        {/* Status Summary Cards */}
        <div className="stats-grid">
          <div className="stat-card stat-critical">
            <div className="stat-icon">!</div>
            <div><strong>{statusStats.CRITICAL_DOWN}</strong><span>{t('Critical outages')}</span></div>
            <div className="stat-arrow">↗</div>
          </div>
          <div className="stat-card stat-degraded">
            <div className="stat-icon">~</div>
            <div><strong>{statusStats.DEGRADED}</strong><span>{t('Degraded service')}</span></div>
            <div className="stat-arrow">↗</div>
          </div>
          <div className="stat-card stat-healthy">
            <div className="stat-icon">✓</div>
            <div><strong>{statusStats.HEALTHY}</strong><span>{t('Healthy outlets')}</span></div>
            <div className="stat-arrow">↗</div>
          </div>
        </div>

        {/* Filter Buttons */}
        <div className="search-row">
          <input
            type="search"
            className="search-input"
            placeholder={t('Search outlets by name, code or area…')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label={t('Search outlets')}
          />
          {query && (
            <span className="search-count">
              {filteredOutlets.length === 1 ? t('1 match') : t('{n} matches', { n: filteredOutlets.length })}
            </span>
          )}
        </div>
        <div className="filter-row">
          <span className="filter-label">{t('Filter by status')}</span>
          <div className="filter-buttons">
          {['ALL', 'CRITICAL_DOWN', 'DEGRADED', 'HEALTHY', 'UNMONITORED'].map((status) => (
            <button
              key={status}
              onClick={() => setFilterStatus(status)}
              className={`filter-button ${
                filterStatus === status
                  ? 'filter-active'
                  : ''
              }`}
            >
              {status === 'ALL' ? t('All outlets') : statusLabel(status)}
            </button>
          ))}
          </div>
        </div>

        {/* Cascading filters (Region -> Outlet -> Device) + sort */}
        <div className="scope-row" role="group" aria-label={t('Filters and sorting')}>
          <label className="scope-field">
            <span>{t('Region')}</span>
            <select value={fRegion} onChange={(e) => { setFRegion(e.target.value); setFOutlet(''); setFDevice(''); }}>
              <option value="">{t('All regions')}</option>
              {regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
          <label className="scope-field">
            <span>{t('Outlet')}</span>
            <select value={fOutlet} onChange={(e) => { setFOutlet(e.target.value); setFDevice(''); }}>
              <option value="">{fRegion ? t('All outlets in {region}', { region: fRegion }) : t('All outlets')}</option>
              {regionOutlets.slice().sort((a, b) => a.code.localeCompare(b.code)).map((o) => <option key={o.outlet_id} value={o.outlet_id}>{o.code} · {(o.outlet_name || '').replace(/^US Pizza /, '')}</option>)}
            </select>
          </label>
          <label className="scope-field">
            <span>{t('Device down')}</span>
            <select value={fDevice} onChange={(e) => setFDevice(e.target.value)}>
              <option value="">{t('Any device')}</option>
              {deviceOptions.map((d) => <option key={d.key} value={d.key}>{t(CHANNEL_META[d.key].label)} ({d.down})</option>)}
            </select>
          </label>
          <label className="scope-field">
            <span>{t('Sort by')}</span>
            <select value={sortKey} onChange={(e) => setSortKey(e.target.value)}>
              <option value="status">{t('Status')}</option>
              <option value="code">{t('Outlet code')}</option>
              <option value="name">{t('Outlet name')}</option>
              <option value="region">{t('Region')}</option>
              <option value="down">{t('Devices down')}</option>
              <option value="alert">{t('Last alert')}</option>
            </select>
          </label>
          <button
            type="button"
            className="filter-button sort-dir"
            onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            aria-label={sortDir === 'asc' ? t('Ascending') : t('Descending')}
            title={sortDir === 'asc' ? t('Ascending (click for descending)') : t('Descending (click for ascending)')}
          >
            {sortDir === 'asc' ? '↑' : '↓'} {sortDir === 'asc' ? t('Ascending') : t('Descending')}
          </button>
          {anyScope && (
            <button type="button" className="filter-button" onClick={() => { setFRegion(''); setFOutlet(''); setFDevice(''); }}>{t('Clear filters')}</button>
          )}
        </div>

        {/* Toast Notifications */}
        <div className="toast-stack">
          {toasts.map((toast) => (
            <Toast
              key={toast.id}
              id={toast.id}
              message={toast.message}
              type={toast.type}
              onClose={dismissToast}
            />
          ))}
        </div>

        {/* Outlets Grid */}
        {loading ? (
          <div className="empty-state">
            <div className="loading-spinner" />
            <div>{t('Loading outlets…')}</div>
          </div>
        ) : filteredOutlets.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">⌁</div>
            <strong>{t('No outlets found')}</strong>
            <div>{query ? t('Nothing matches "{q}". Try another name or clear the search.', { q: searchQuery.trim() }) : t('Try selecting a different status filter.')}</div>
          </div>
        ) : (
          <div className="outlets-grid">
            {filteredOutlets.map((outlet) => {
              const channelSummaries = getChannelSummaries(outlet.outlet_id, outlet.lan);
              const totalDown = channelSummaries.reduce((sum, c) => sum + c.downCount - c.pingDownCount, 0);
              const effectiveStatus = getEffectiveStatus(outlet);
              const lanDownN = (outlet.lan || []).filter((d) => d.state === 'down').length; // includes pinged KDS
              const baseHealthy = (outlet.overall_status || 'UNMONITORED') === 'HEALTHY';
              const allOperational = baseHealthy && totalDown === 0 && lanDownN === 0;
              // Closed early (switched off shortly before closing): show it on the whole card in blue, not as a green
              // "HEALTHY" card with one small blue dot. Status filters and counts are unchanged (it still counts as healthy).
              const earlyStations = channelSummaries.flatMap((c) => c.stations.filter((s) => s.status === 'closed_early'));
              const closedEarly = allOperational && earlyStations.length > 0;
              const earlyAt = closedEarly ? Math.max(...earlyStations.map((s) => s.last_ok_at || s.last_seen_at || 0)) : 0;

              return (
              <div
                key={outlet.outlet_id}
                className={closedEarly ? 'outlet-card outlet-early' : getStatusColor(effectiveStatus)}
              >
                {/* Header */}
                <div className="outlet-header">
                  <div>
                    <div className="outlet-title">
                      <span className="outlet-icon">{closedEarly ? '🌙' : getStatusIcon(effectiveStatus)}</span>
                      <h3>{outlet.outlet_name || t('Unknown Outlet')}</h3>
                    </div>
                    <div className="outlet-status">
                      <span className="status-pulse" /> {closedEarly ? t('CLOSED EARLY') : statusLabel(effectiveStatus)}
                    </div>
                  </div>
                  {(outlet.active_downtime_count || 0) > 0 && (
                    <div className="downtime-badge">
                      {t('{n} down', { n: outlet.active_downtime_count })}
                    </div>
                  )}
                </div>

                {/* Channel Breakdown: POS / KDS / SOK / ODS */}
                <div className="channel-grid">
                  {channelSummaries.map((channel) => {
                    const hasIssue = channel.downCount > 0 || channel.closedCount > 0;
                    const isEmpty = channel.total === 0;
                    const notMonitored = !isEmpty && channel.monitored === 0;
                    const noRecentData = !isEmpty && !notMonitored && !hasIssue && channel.staleCount === channel.monitored;
                    const closedEarly = !isEmpty && !notMonitored && !hasIssue && !noRecentData && channel.closedEarlyCount > 0;
                    const expandKey = `${outlet.outlet_id}:${channel.key}`;
                    const isExpanded = expandedChannels.has(expandKey);
                    return (
                      <div key={channel.key} className="channel-block">
                        <button
                          type="button"
                          className={`channel-chip ${
                            isEmpty || notMonitored || noRecentData ? 'channel-unknown' : hasIssue ? 'channel-down' : closedEarly ? 'channel-early' : 'channel-ok'
                          }`}
                          onClick={() => !isEmpty && toggleChannel(outlet.outlet_id, channel.key)}
                          disabled={isEmpty}
                        >
                          <span className="channel-dot" />
                          <span className="channel-label">{t(channel.label)}</span>
                          <span className="channel-meta">
                            {isEmpty
                              ? t('n/a')
                              : notMonitored
                              ? t('not monitored')
                              : hasIssue
                              ? channel.downCount > 0
                                ? t('{n}/{total} down', { n: channel.downCount, total: channel.total })
                                : t('{n}/{total} app closed', { n: channel.closedCount, total: channel.total })
                              : noRecentData
                              ? t('no recent data')
                              : closedEarly
                              ? t('{n}/{total} closed early', { n: channel.closedEarlyCount, total: channel.total })
                              : t('{n}/{total} ok', { n: channel.total - channel.staleCount, total: channel.total })}
                          </span>
                          {!isEmpty && <span className="channel-caret">{isExpanded ? '▲' : '▼'}</span>}
                        </button>
                        {isExpanded && !isEmpty && (
                          <div className="station-list">
                            {channel.stations.map((s) => {
                              // 'suspected' is an internal grace period before
                              // confirmation - treat it visually the same as
                              // 'normal' so it never shows as an issue.
                              const isClosed = s.status === 'confirmed' && s.cause === 'app_closed';
                              const isDown = s.status === 'confirmed' && !isClosed;
                              const isUnknown = s.status === 'unknown' || s.status === 'stale';
                              const isEarly = s.status === 'closed_early'; // switched off shortly before closing
                              const devKey = `${outlet.outlet_id}:${channel.key}:${s.station}`;
                              const isDevice = !!s.ip; // KDS screen pinged by the POS: has an IP to show
                              return (
                                <React.Fragment key={s.station}>
                                  <div
                                    className={`station-row${isDevice ? ' device-row' : ''}`}
                                    onClick={isDevice ? () => toggleDevice(devKey) : undefined}
                                  >
                                    <span className={`station-dot ${isDown ? 'station-down' : isClosed ? 'station-closed' : isEarly ? 'station-early' : isUnknown ? 'station-unknown' : 'station-ok'}`} />
                                    <span className="station-name">{s.station}</span>
                                    <span className="station-status">
                                      {isDown ? t('down') : isClosed ? t('app closed · contact staff') : isEarly ? t('closed early') : s.status === 'stale' ? t('no recent data') : isUnknown ? t('not monitored') : t('normal')}
                                      {s.last_seen_at && <small className="station-seen"> · {seenLabel(s.last_ok_at)}</small>}
                                    </span>
                                    {isDevice && <span className="device-caret">{openDevices.has(devKey) ? '▲' : '▼'}</span>}
                                  </div>
                                  {isDevice && deviceDetails(devKey, s)}
                                </React.Fragment>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {/* LAN devices (CCTV, printers, router) pinged by the POS: shown here only, they never change the outlet status or send alerts */}
                  {LAN_KIND_ORDER.filter((k) => (outlet.lan || []).some((d) => (LAN_KIND_LABEL[d.kind] ? d.kind : 'other') === k)).map((kind) => {
                    const lan = outlet.lan.filter((d) => (LAN_KIND_LABEL[d.kind] ? d.kind : 'other') === kind);
                    const downN = lan.filter((d) => d.state === 'down').length;
                    const staleN = lan.filter((d) => d.state === 'stale').length;
                    const expandKey = `${outlet.outlet_id}:lan-${kind}`;
                    const isExpanded = expandedChannels.has(expandKey);
                    return (
                      <div key={kind} className="channel-block">
                        <button
                          type="button"
                          className={`channel-chip ${downN > 0 ? 'channel-down' : staleN === lan.length ? 'channel-unknown' : 'channel-ok'}`}
                          onClick={() => toggleChannel(outlet.outlet_id, `lan-${kind}`)}
                        >
                          <span className="channel-dot" />
                          <span className="channel-label">{t(LAN_KIND_LABEL[kind])}</span>
                          <span className="channel-meta">
                            {downN > 0
                              ? t('{n}/{total} down', { n: downN, total: lan.length })
                              : staleN === lan.length
                              ? t('no recent data')
                              : t('{n}/{total} ok', { n: lan.length - staleN, total: lan.length })}
                          </span>
                          <span className="channel-caret">{isExpanded ? '▲' : '▼'}</span>
                        </button>
                        {isExpanded && (
                          <div className="station-list">
                            {lan.map((d) => {
                              const devKey = `${outlet.outlet_id}:lan:${d.device}`;
                              return (
                                <React.Fragment key={d.device}>
                                  <div className="station-row device-row" onClick={() => toggleDevice(devKey)}>
                                    <span className={`station-dot ${d.state === 'down' ? 'station-down' : d.state === 'stale' ? 'station-unknown' : 'station-ok'}`} />
                                    <span className="station-name">{d.device}</span>
                                    <span className="station-status">
                                      {d.state === 'down' ? t('no reply') : d.state === 'stale' ? t('no recent data') : t('normal')}
                                      <small className="station-seen"> · {seenLabel(d.last_ok_at)}</small>
                                    </span>
                                    <span className="device-caret">{openDevices.has(devKey) ? '▲' : '▼'}</span>
                                  </div>
                                  {deviceDetails(devKey, d)}
                                </React.Fragment>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Alert Message: green "all operational" banner takes priority once every channel is healthy */}
                {closedEarly ? (
                  <div className="alert-message alert-early">
                    <p>
                      🌙{' '}
                      {t('Closed early: {systems} switched off at {time}, shortly before closing time.', {
                        systems: earlyStations.map((s) => s.station).join(', '),
                        time: earlyAt ? new Date(earlyAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '—',
                      })}
                    </p>
                  </div>
                ) : allOperational ? (
                  <div className="alert-message alert-success">
                    <p>✅ {outlet.outlet_name ? t('All systems at {name} are operational', { name: outlet.outlet_name }) : t('All systems at this outlet are operational')}</p>
                  </div>
                ) : effectiveStatus === 'HEALTHY' && totalDown === 0 && lanDownN > 0 ? (
                  <div className="alert-message">
                    <p>⚠️ {t('Main systems are running, but {n} LAN device(s) are not responding', { n: lanDownN })}</p>
                  </div>
                ) : (
                  outlet.alert_message && (
                    <div className="alert-message">
                      <p>{alertText(outlet.alert_message)}</p>
                    </div>
                  )
                )}

                {/* Last Alert Time */}
                {outlet.last_alert_time && (
                  <div className="last-update">
                    <span>{t('Last alert')}</span>{new Date(outlet.last_alert_time).toLocaleString(locale())}
                  </div>
                )}
              </div>
              );
            })}
          </div>
        )}
      </div>

      <style>{`
        @keyframes slide-in {
          from {
            transform: translateX(400px);
            opacity: 0;
          }
          to {
            transform: translateX(0);
            opacity: 1;
          }
        }
        .animate-slide-in {
          animation: slide-in 0.3s ease-out;
        }
      `}</style>
    </div>
  );
}

// Fetch the signed-in user's role (and outlet assignments, if any) from the DB.
const loadProfile = async (userId) => {
  const { data, error } = await supabase
    .from('profiles')
    .select('role, full_name, preferred_language')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    console.error('Error loading profile:', error);
    return { profile: null, status: 'error' };
  }
  syncLangFromProfile(data?.preferred_language); // same language as the hub
  return { profile: data, status: data ? 'ok' : 'none' };
};

// Sends the signed-in user to the hub home (used when this module has no profile for them).
function RedirectToHub({ hubHome }) {
  useEffect(() => { window.location.replace(hubHome); }, [hubHome]);
  return (
    <div className="dashboard-shell">
      <div className="empty-state" style={{ marginTop: 80 }}>
        <div className="loading-spinner" />
        <a className="logout-button" href={hubHome}>{t('Go to Operations Hub')}</a>
      </div>
    </div>
  );
}

// Top-level App: manages the auth session and the signed-in user's profile/role,
// showing the Login screen until both are available.
export default function App() {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  // 'loading' | 'ok' | 'none' (signed in but no profile row, e.g. the admin account) | 'error' (lookup failed)
  const [profileStatus, setProfileStatus] = useState('loading');
  const [authLoading, setAuthLoading] = useState(true);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState('');
  useLang(); // re-render everything when the language changes

  const loadedFor = useRef(null); // user id whose profile is loaded (or loading)
  const applyProfile = useCallback(async (userId) => {
    loadedFor.current = userId;
    setProfileStatus('loading');
    const r = await loadProfile(userId);
    if (loadedFor.current !== userId) return; // signed out / switched user meanwhile
    setProfile(r.profile);
    setProfileStatus(r.status);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      setSession(session);
      if (session?.user) await applyProfile(session.user.id);
      setAuthLoading(false);
    });

    // No awaited Supabase calls inside this callback: it runs while supabase-js holds its auth lock, and a query
    // here waits for that same lock (can hang on "Loading your access profile…"). Defer the lookup instead, and
    // skip it when only the token was refreshed for the same user.
    const { data: authListener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
      const userId = newSession?.user?.id || null;
      if (!userId) {
        loadedFor.current = null;
        setProfile(null);
        setProfileStatus('loading');
      } else if (userId !== loadedFor.current) {
        setTimeout(() => applyProfile(userId), 0);
      }
    });

    return () => {
      authListener.subscription.unsubscribe();
    };
  }, [applyProfile]);

  const handleLogin = async (email, password) => {
    setLoginLoading(true);
    setLoginError('');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setLoginError(error.message);
    }
    setLoginLoading(false);
  };

  const handleLogout = async () => {
    // 12/10: also take THIS device off the signed-out person's alerts (shared outlet phones): delete its row in
    // push_subscriptions while still signed in. The browser subscription stays, so the next person to sign in is
    // linked to it by the hub. Best effort, never holds up signing out for more than ~3 s.
    try {
      const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
      const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await Promise.race([
          supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
      }
    } catch (err) {
      console.warn('alerts cleanup on sign-out failed:', err.message);
    }
    await supabase.auth.signOut({ scope: 'local' }); // this device only
  };

  if (authLoading) {
    return (
      <div className="dashboard-shell">
        <div className="empty-state" style={{ marginTop: 80 }}>
          <div className="loading-spinner" />
          <div>{t('Checking session…')}</div>
        </div>
      </div>
    );
  }

  if (!session) {
    return <Login onLogin={handleLogin} loading={loginLoading} errorMessage={loginError} />;
  }

  // Signed in but no profile row here (the admin account, or a user not set up yet): the hub decides what to show
  // (admin -> user management, no role -> its own "no access" page). The hub never sends anyone back to a module
  // they can't open, so this can't loop. Plain link as a fallback if the redirect is blocked.
  if (profileStatus === 'none') {
    return <RedirectToHub hubHome={hubHome} />;
  }

  if (profileStatus === 'error') {
    return (
      <div className="dashboard-shell">
        <div className="empty-state" style={{ marginTop: 80 }}>
          <div>
            {t('Could not load your access profile. Check your connection and try again.')}
          </div>
          <div style={{ marginTop: 16 }}>
            <button className="logout-button" onClick={() => applyProfile(session.user.id)}>
              {t('Try again')}
            </button>
            <button className="logout-button" onClick={handleLogout}>
              {t('Sign out')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="dashboard-shell">
        <div className="empty-state" style={{ marginTop: 80 }}>
          <div className="loading-spinner" />
          <div>{t('Loading your access profile…')}</div>
        </div>
      </div>
    );
  }

  return <Dashboard session={session} profile={profile} onLogout={handleLogout} />;
}
