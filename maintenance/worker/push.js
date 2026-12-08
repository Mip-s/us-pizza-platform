// Web Push — same VAPID keys + public.push_subscriptions as the other hub modules, so alerts arrive in the
// Operations hub app. Tapping opens the Maintenance Tracker (optionally filtered to the fault).

import { buildPushPayload } from '@block65/webcrypto-web-push';
import { sbPublic } from './supabase.js';

// Send one message to every device of one person. -> number of devices it reached (0 = no alerts enabled)
export async function pushToUser(env, userId, { title, body, tag, urgency = 'normal', url = '/maintenance' }) {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return 0;
  const subs = await sbPublic(env).get(`push_subscriptions?select=endpoint,p256dh,auth&user_id=eq.${userId}`);
  const data = JSON.stringify({ title, body, tag, url });
  const vapid = { subject: env.VAPID_SUBJECT || 'mailto:admin@uspizza.com', publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        const payload = await buildPushPayload(
          { data, options: { ttl: 6 * 3600, urgency } },
          { endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } },
          vapid
        );
        const res = await fetch(s.endpoint, payload);
        if (res.ok) sent += 1;
        else if (res.status === 404 || res.status === 410) {
          // the phone unsubscribed / reinstalled: forget this subscription (shared table, same rule as the other modules)
          await sbPublic(env).del(`push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`).catch(() => {});
        } else console.warn('push rejected', res.status, (await res.text()).slice(0, 120));
      } catch (err) {
        console.error('push error', err.message);
      }
    })
  );
  return sent;
}
