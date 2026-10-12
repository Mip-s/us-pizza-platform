// Push alerts for the whole hub. ONE subscription per device covers every module: the hub, /uptime, /review,
// /maintenance and /grn share this origin, the root service worker (/sw.js), the VAPID key and
// public.push_subscriptions (each module's Worker sends to the user's rows there). So turning alerts on here
// = alerts from every dashboard the user works with, and turning them on in any module does the same.
import { useCallback, useEffect, useState } from 'react';
import { supabase } from './supabase.js';
import { t } from './i18n.js';

// Same VAPID public key as every module (their Workers sign pushes with the matching private key).
export const VAPID_PUBLIC_KEY = 'BGLP1a0KXimha7M4046OLzimiAVw5rmFca8RGz__XPy-MCaUCQnXhbJ6ep7Mdr2TWESXuezQhndQB_qdyXQdgG0';

function keyBytes(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from([...window.atob(b64)].map((c) => c.charCodeAt(0)));
}
function sameKey(sub) {
  try {
    const used = sub?.options?.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    if (!used) return true; // older browsers don't expose it
    const cur = keyBytes(VAPID_PUBLIC_KEY);
    return used.length === cur.length && used.every((b, i) => b === cur[i]);
  } catch {
    return true;
  }
}

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

// Which kind of device this is, for the right "how to allow alerts" steps (12/10):
//   'ios-app' (iPhone Home Screen app) | 'ios' (iPhone browser) | 'android' | 'mobile' (other phone) | 'desktop'
export function devicePlatform() {
  if (isIos()) return isStandalone() ? 'ios-app' : 'ios';
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'android';
  return /mobi|tablet/i.test(ua) ? 'mobile' : 'desktop';
}
export const isDesktop = () => devicePlatform() === 'desktop';

// "Continue without alerts on this computer" (12/10). Only offered on desktops: an office PC where notifications are
// blocked (by IT or an old "Block" tap) must not lock ops out of the hub. Phones still have to turn alerts on.
// Remembered per device; turning alerts on clears it.
const SKIP_KEY = 'ops.alertsSkipped';
let memorySkip = false; // private mode: remember for this tab at least
export function isAlertsSkipped() {
  try {
    return localStorage.getItem(SKIP_KEY) === '1';
  } catch {
    return memorySkip;
  }
}
export function setAlertsSkipped(on) {
  memorySkip = on;
  try {
    if (on) localStorage.setItem(SKIP_KEY, '1');
    else localStorage.removeItem(SKIP_KEY);
  } catch {
    /* private mode */
  }
}

async function save(userId, sub) {
  const json = sub.toJSON();
  const { error } = await supabase
    .from('push_subscriptions')
    .upsert({ user_id: userId, endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth }, { onConflict: 'endpoint' });
  if (error) throw error;
}

// state: 'checking' | 'on' | 'off' | 'blocked' (permission denied) | 'install' (iPhone: add to Home Screen first) | 'unsupported'
export function usePush(user) {
  const [state, setState] = useState('checking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const check = useCallback(async () => {
    if (!user) return;
    const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    if (!supported) {
      setState(isIos() && !isStandalone() ? 'install' : 'unsupported');
      return;
    }
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      if (Notification.permission === 'denied') return setState('blocked');
      const sub = await reg.pushManager.getSubscription();
      if (!sub || !sameKey(sub) || Notification.permission !== 'granted') return setState('off');
      // This device has a subscription — is it saved for THIS user? (a shared phone may belong to someone else)
      const { data } = await supabase.from('push_subscriptions').select('id').eq('endpoint', sub.endpoint).maybeSingle();
      if (data) return setState('on');
      // Allowed before (e.g. in a module) but not saved for this login: link it quietly, no tap needed
      try {
        await save(user.id, sub);
        setState('on');
      } catch {
        setState('off'); // saved for another user on this device: a tap re-subscribes it for this one
      }
    } catch (err) {
      console.error('push check failed:', err);
      setState('off');
    }
  }, [user]);

  useEffect(() => { check(); }, [check]);

  const enable = async () => {
    if (state === 'install') {
      setError(t('On iPhone, tap Share → "Add to Home Screen" first, then open the app from your Home Screen to enable alerts.'));
      return false;
    }
    setBusy(true);
    setError('');
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setState(perm === 'denied' ? 'blocked' : 'off');
        if (perm !== 'denied') setError(t('Notification permission was not granted.'));
        return false;
      }
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await supabase.from('push_subscriptions').delete().eq('endpoint', existing.endpoint);
        await existing.unsubscribe();
      }
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
      await save(user.id, sub);
      setAlertsSkipped(false);
      setState('on');
      return true;
    } catch (err) {
      console.error('enable alerts failed:', err);
      setError(t('Could not enable notifications. Please try again.'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    setError('');
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
        await sub.unsubscribe();
      }
      setState('off');
      return true;
    } catch (err) {
      console.error('disable alerts failed:', err);
      setError(t('Could not disable notifications. Please try again.'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { state, busy, error, enable, disable, recheck: check };
}

// "Not now": ask again from tomorrow (local midnight). Remembered per device.
const SNOOZE_KEY = 'ops.alertsAskAfter';
let memorySnooze = 0; // private mode: at least don't ask again in this tab
export function isSnoozed() {
  try {
    return Number(localStorage.getItem(SNOOZE_KEY) || 0) > Date.now();
  } catch {
    return memorySnooze > Date.now();
  }
}
export function snoozeUntilTomorrow() {
  const d = new Date();
  d.setHours(24, 0, 0, 0);
  memorySnooze = d.getTime();
  try {
    localStorage.setItem(SNOOZE_KEY, String(d.getTime()));
  } catch {
    /* private mode */
  }
}
export function clearSnooze() {
  memorySnooze = 0;
  try {
    localStorage.removeItem(SNOOZE_KEY);
  } catch {
    /* private mode */
  }
}
