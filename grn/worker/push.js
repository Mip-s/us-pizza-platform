// Web Push — same VAPID keys and push_subscriptions as the uptime monitor / Review Watcher,
// so alerts arrive in the Operations hub app. Tapping opens /grn.

import { buildPushPayload } from '@block65/webcrypto-web-push';
import { sbPublic } from './supabase.js';

// A sender for one run: loads every push subscription ONCE (one request), then each message costs one request PER
// DEVICE. Cloudflare caps the requests one Worker run can make (50 on the free plan), so nothing per message may go
// back to Supabase. -> send(env, userId, msg) = number of devices it reached (0 = no alerts enabled)
//   send.load(env)     load the subscriptions now (so send.devices() is known before deciding what fits in a run)
//   send.devices(uid)  how many devices (= requests) one push to this person costs
//   send.cleanup(env)  delete the devices the push service said are gone (404 / 410) — ONE request for all of them,
//                      so dead phones stop using up the request budget (the uptime monitor already does this)
export function pushSender() {
  let subsBy = null;
  const dead = new Set();
  const load = async (env) => {
    if (subsBy) return;
    subsBy = {};
    if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return;
    for (const s of await sbPublic(env).get('push_subscriptions?select=user_id,endpoint,p256dh,auth')) (subsBy[s.user_id] ||= []).push(s);
  };
  const send = async (env, userId, msg) => {
    if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return 0;
    await load(env);
    return pushTo(env, subsBy[userId] || [], msg, dead);
  };
  send.load = load;
  send.devices = (userId) => (subsBy ? (subsBy[userId] || []).length : 1);
  send.cleanup = async (env) => {
    if (!dead.size) return 0;
    const list = [...dead].map((e) => `"${encodeURIComponent(e)}"`).join(',');
    try {
      await sbPublic(env).del(`push_subscriptions?endpoint=in.(${list})`);
    } catch (err) {
      console.error('removing dead push subscriptions failed:', err.message);
      return 0;
    }
    return dead.size;
  };
  return send;
}

// Send one message to every device of one person (looks up their devices). -> devices reached
export async function pushToUser(env, userId, msg) {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return 0;
  const subs = await sbPublic(env).get(`push_subscriptions?select=endpoint,p256dh,auth&user_id=eq.${userId}`);
  return pushTo(env, subs, msg);
}

// dead (optional Set): endpoints the push service says no longer exist (404 / 410) are added to it
// url (12/10): where tapping the notification goes — e.g. /grn?q=081 for one outlet's POs; default the board
async function pushTo(env, subs, { title, body, tag, urgency = 'normal', url = '/grn' }, dead = null) {
  if (!subs.length) return 0;
  const data = JSON.stringify({ title, body, tag, url });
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
        else {
          if ((res.status === 404 || res.status === 410) && dead) dead.add(s.endpoint);
          console.warn('push rejected', res.status, (await res.text()).slice(0, 120));
        }
      } catch (err) {
        console.error('push error', err.message);
      }
    })
  );
  return sent;
}
