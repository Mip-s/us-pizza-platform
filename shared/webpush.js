// Web Push sending shared by every app's Worker (uptime, review, maintenance, grn, exception). Copied into
// <app>/worker/webpush.js by scripts/sync-shared.mjs: edit this file, never the copies.
// Same VAPID key pair and public.push_subscriptions table everywhere, so every alert arrives in the one hub app.
import { buildPushPayload } from '@block65/webcrypto-web-push';

export const pushEnabled = (env) => !!(env.VAPID_PRIVATE_KEY && env.VAPID_PUBLIC_KEY);

export const vapidOf = (env) => ({
  subject: env.VAPID_SUBJECT || 'mailto:admin@uspizza.com',
  publicKey: env.VAPID_PUBLIC_KEY,
  privateKey: env.VAPID_PRIVATE_KEY,
});

// Encrypt + send one message (data = JSON string) to one subscription row { endpoint, p256dh, auth }.
// -> { ok, status } or, when the push service refused it, { ok: false, status, text, gone } where gone = the device is
// no longer subscribed (404 / 410) and its row can be deleted. Throws on network / encryption errors (callers catch).
// fetcher: review passes its request-budget wrapper (net.js); everyone else the plain fetch.
export async function pushOne(env, s, data, { ttl, urgency = 'normal', fetcher = fetch }) {
  const payload = await buildPushPayload(
    { data, options: { ttl, urgency } },
    { endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } },
    vapidOf(env),
  );
  const res = await fetcher(s.endpoint, payload);
  if (res.ok) return { ok: true, status: res.status };
  const text = await res.text();
  return { ok: false, status: res.status, text, gone: res.status === 404 || res.status === 410 };
}

// One message { title, body, tag, urgency, url } to a list of devices. -> number of devices reached.
// Gone devices are added to `dead` (a Set of endpoints) when given; onGone(endpoint) is awaited for each one instead
// when the caller deletes them straight away.
export async function pushTo(env, subs, { title, body, tag, urgency = 'normal', url }, { ttl = 12 * 3600, dead = null, onGone = null } = {}) {
  if (!subs.length) return 0;
  const data = JSON.stringify({ title, body, tag, url });
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        const r = await pushOne(env, s, data, { ttl, urgency });
        if (r.ok) sent += 1;
        else if (r.gone && onGone) await onGone(s.endpoint);
        else {
          if (r.gone && dead) dead.add(s.endpoint);
          console.warn('push rejected', r.status, r.text.slice(0, 120));
        }
      } catch (err) {
        console.error('push error', err.message);
      }
    }),
  );
  return sent;
}

// A sender for one run: loads every push subscription ONCE (one request), then each message costs one request PER
// DEVICE. Cloudflare caps the requests one Worker run can make (50 on the free plan), so nothing per message may go
// back to Supabase. db = the app's public-schema client (sbPublic(env)); defaultUrl = where tapping opens.
//   send(env, userId, msg) -> devices reached (0 = no alerts enabled)
//   send.load(env)     load the subscriptions now (so send.devices() is known before deciding what fits in a run)
//   send.devices(uid)  how many devices (= requests) one push to this person costs
//   send.cleanup(env)  delete the devices the push service said are gone (404 / 410): ONE request for all of them
export function pushSender(db, defaultUrl) {
  let subsBy = null;
  const dead = new Set();
  const load = async (env) => {
    if (subsBy) return;
    subsBy = {};
    if (!pushEnabled(env)) return;
    for (const s of await db(env).get('push_subscriptions?select=user_id,endpoint,p256dh,auth')) (subsBy[s.user_id] ||= []).push(s);
  };
  const send = async (env, userId, msg) => {
    if (!pushEnabled(env)) return 0;
    await load(env);
    return pushTo(env, subsBy[userId] || [], { ...msg, url: msg.url === undefined ? defaultUrl : msg.url }, { dead });
  };
  send.load = load;
  send.devices = (userId) => (subsBy ? (subsBy[userId] || []).length : 1);
  send.cleanup = async (env) => {
    if (!dead.size) return 0;
    const list = [...dead].map((e) => `"${encodeURIComponent(e)}"`).join(',');
    try {
      await db(env).del(`push_subscriptions?endpoint=in.(${list})`);
    } catch (err) {
      console.error('removing dead push subscriptions failed:', err.message);
      return 0;
    }
    return dead.size;
  };
  return send;
}
