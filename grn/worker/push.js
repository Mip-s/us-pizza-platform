// Web Push — same VAPID keys and push_subscriptions as the uptime monitor / Review Watcher,
// so alerts arrive in the Operations hub app. Tapping opens /grn.

import { buildPushPayload } from '@block65/webcrypto-web-push';
import { sbPublic } from './supabase.js';

// A sender for one run: loads every push subscription ONCE (one request), then each message costs only the push
// itself. Cloudflare caps the requests one Worker run can make (50 on the free plan), so nothing per message may
// go back to Supabase. -> send(env, userId, msg) = number of devices it reached (0 = no alerts enabled)
export function pushSender() {
  let subsBy = null;
  return async (env, userId, msg) => {
    if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return 0;
    if (!subsBy) {
      subsBy = {};
      for (const s of await sbPublic(env).get('push_subscriptions?select=user_id,endpoint,p256dh,auth')) (subsBy[s.user_id] ||= []).push(s);
    }
    return pushTo(env, subsBy[userId] || [], msg);
  };
}

// Send one message to every device of one person (looks up their devices). -> devices reached
export async function pushToUser(env, userId, msg) {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return 0;
  const subs = await sbPublic(env).get(`push_subscriptions?select=endpoint,p256dh,auth&user_id=eq.${userId}`);
  return pushTo(env, subs, msg);
}

async function pushTo(env, subs, { title, body, tag, urgency = 'normal' }) {
  if (!subs.length) return 0;
  const data = JSON.stringify({ title, body, tag, url: '/grn' });
  const vapid = { subject: env.VAPID_SUBJECT || 'mailto:admin@uspizza.com', publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        const payload = await buildPushPayload(
          { data, options: { ttl: 12 * 3600, urgency } },
          { endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } },
          vapid
        );
        const res = await fetch(s.endpoint, payload);
        if (res.ok) sent += 1;
        else console.warn('push rejected', res.status, (await res.text()).slice(0, 120));
      } catch (err) {
        console.error('push error', err.message);
      }
    })
  );
  return sent;
}
