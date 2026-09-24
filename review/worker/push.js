// Web Push for review alerts — same VAPID keys and subscriptions as the uptime monitor.
// Recipients depend on the alert's route (see rules.js decide()). Arrives in the Operations hub
// app; tapping opens /review.

import { buildPushPayload } from '@block65/webcrypto-web-push';
import { sbPublic } from './supabase.js';

const PLATFORM = { grab: 'Grab', foodpanda: 'foodpanda', shopeefood: 'ShopeeFood', google: 'Google' };

// Who gets a review alert, by route group:
//   outlet -> that outlet's manager(s) + its area manager
//   cs     -> every customer_service user
//   ops    -> every operations_team user (HOD)
async function recipients(db, outletId, route) {
  const [outletRow] = await db.get(`outlets?select=name,area_manager_id&outlet_id=eq.${outletId}`);
  const groups = {};
  if (route.includes('outlet')) {
    const ids = (await db.get(`outlet_managers?select=user_id&outlet_id=eq.${outletId}`)).map((r) => r.user_id);
    if (outletRow?.area_manager_id) {
      (await db.get(`area_managers?select=user_id&id=eq.${outletRow.area_manager_id}`)).forEach((r) => ids.push(r.user_id));
    }
    groups.outlet = ids;
  }
  if (route.includes('cs')) groups.cs = (await db.get('profiles?select=user_id&role=eq.customer_service')).map((r) => r.user_id);
  if (route.includes('ops')) groups.ops = (await db.get('profiles?select=user_id&role=eq.operations_team')).map((r) => r.user_id);
  return { groups, outletName: outletRow?.name || 'Unknown outlet' };
}

export function pushText(review, row, severity, outletName) {
  const platform = PLATFORM[review.platform] || review.platform || 'Review';
  const stars = review.rating != null ? `${Number(review.rating)}★ ` : '';
  const title =
    severity === 'critical'
      ? `🚨 Food-safety complaint · ${outletName}`
      : severity === 'high'
      ? `⚠️ ${stars}${platform} review · ${outletName}`
      : `📝 ${stars}${platform} review · ${outletName}`;
  const snippet = String(review.comment || '').trim().replace(/\s+/g, ' ');
  const body = `${snippet ? `"${snippet.length > 120 ? `${snippet.slice(0, 117)}…` : snippet}" ` : ''}(${row.summary_reason})`;
  return { title, body };
}

// Sends to every device of every recipient (each person once, even if in two groups).
// Returns delivered-device counts per group, e.g. { outlet: 2, cs: 1, ops: 0, total: 3 }.
export async function sendReviewPush(env, review, row, severity, route) {
  const none = { outlet: 0, cs: 0, ops: 0, total: 0 };
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY || !route?.length) return none;
  const db = sbPublic(env);
  const { groups, outletName } = await recipients(db, review.outlet_id, route);
  const groupOf = new Map();
  for (const [g, ids] of Object.entries(groups)) for (const id of ids) if (!groupOf.has(id)) groupOf.set(id, g);
  if (!groupOf.size) return none;
  const subs = await db.get(`push_subscriptions?select=user_id,endpoint,p256dh,auth&user_id=in.(${[...groupOf.keys()].join(',')})`);

  const { title, body } = pushText(review, row, severity, outletName);
  const data = JSON.stringify({ title, body, tag: `review-${review.id}`, url: '/review' });
  const vapid = {
    subject: env.VAPID_SUBJECT || 'mailto:admin@uspizza.com',
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
  };

  const sent = { ...none };
  await Promise.all(
    subs.map(async (s) => {
      try {
        const payload = await buildPushPayload(
          { data, options: { ttl: 6 * 3600, urgency: severity === 'critical' ? 'high' : 'normal' } },
          { endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } },
          vapid
        );
        const res = await fetch(s.endpoint, payload);
        if (res.ok) {
          sent[groupOf.get(s.user_id)] += 1;
          sent.total += 1;
        } else console.warn('push rejected', res.status, (await res.text()).slice(0, 120));
        // Expired subscriptions are cleaned up by the uptime Worker (same table).
      } catch (err) {
        console.error('push error', err.message);
      }
    })
  );
  return sent;
}
