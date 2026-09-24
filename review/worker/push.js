// Web Push for review alerts — same VAPID keys, subscriptions and recipients as the uptime monitor:
// every operations_team user + the outlet's manager(s) + its area manager.
// Arrives in the Operations hub app; tapping opens /review.

import { buildPushPayload } from '@block65/webcrypto-web-push';
import { sbPublic } from './supabase.js';

const PLATFORM = { grab: 'Grab', foodpanda: 'foodpanda', shopeefood: 'ShopeeFood', google: 'Google' };

async function recipients(db, outletId) {
  const [ops, outletMgrs, outletRow] = await Promise.all([
    db.get('profiles?select=user_id&role=eq.operations_team'),
    db.get(`outlet_managers?select=user_id&outlet_id=eq.${outletId}`),
    db.get(`outlets?select=name,area_manager_id&outlet_id=eq.${outletId}`),
  ]);
  const ids = new Set([...ops, ...outletMgrs].map((r) => r.user_id));
  const areaManagerId = outletRow[0]?.area_manager_id;
  if (areaManagerId) (await db.get(`area_managers?select=user_id&id=eq.${areaManagerId}`)).forEach((r) => ids.add(r.user_id));
  return { userIds: [...ids], outletName: outletRow[0]?.name || 'Unknown outlet' };
}

export function pushText(review, row, severity, outletName) {
  const platform = PLATFORM[review.platform] || review.platform || 'Review';
  const stars = review.rating != null ? `${Number(review.rating)}★ ` : '';
  const title =
    severity === 'critical'
      ? `🚨 Food-safety complaint · ${outletName}`
      : `⚠️ ${stars}${platform} review · ${outletName}`;
  const snippet = String(review.comment || '').trim().replace(/\s+/g, ' ');
  const body = `${snippet ? `"${snippet.length > 120 ? `${snippet.slice(0, 117)}…` : snippet}" ` : ''}(${row.summary_reason})`;
  return { title, body };
}

// Returns how many devices it was delivered to (0 = none, e.g. no VAPID key or nobody subscribed).
export async function sendReviewPush(env, review, row, severity) {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return 0;
  const db = sbPublic(env);
  const { userIds, outletName } = await recipients(db, review.outlet_id);
  if (!userIds.length) return 0;
  const subs = await db.get(`push_subscriptions?select=endpoint,p256dh,auth&user_id=in.(${userIds.join(',')})`);

  const { title, body } = pushText(review, row, severity, outletName);
  const data = JSON.stringify({ title, body, tag: `review-${review.id}`, url: '/review' });
  const vapid = {
    subject: env.VAPID_SUBJECT || 'mailto:admin@uspizza.com',
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
  };

  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        const payload = await buildPushPayload(
          { data, options: { ttl: 6 * 3600, urgency: severity === 'critical' ? 'high' : 'normal' } },
          { endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } },
          vapid
        );
        const res = await fetch(s.endpoint, payload);
        if (res.ok) sent += 1;
        else console.warn('push rejected', res.status, (await res.text()).slice(0, 120));
        // Expired subscriptions are cleaned up by the uptime Worker (same table).
      } catch (err) {
        console.error('push error', err.message);
      }
    })
  );
  return sent;
}
