// Web Push: is it supported here, is this browser subscribed, and the "enable alerts" action.
import { useState, useEffect } from 'react';
import { t } from '../i18n';
import { supabase, VAPID_PUBLIC_KEY, urlBase64ToUint8Array } from '../lib/env';

export default function usePush(session) {
  const [pushSupported, setPushSupported] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState('');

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

  return { pushSupported, needsIosInstall, pushSubscribed, pushBusy, pushError, handleEnablePush };
}
