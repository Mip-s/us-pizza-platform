// Web Push for review alerts — same VAPID keys and subscriptions as the uptime monitor.
// Recipients depend on the alert's route (see rules.js decide()). Arrives in the Operations hub
// app; tapping opens /review.

import { buildPushPayload } from '@block65/webcrypto-web-push';
import { sbPublic } from './supabase.js';
import { LANGS, pickLang, tr, reasonText } from './push-i18n.js';
import { net, need, cached } from './net.js';
import { isHiddenOutlet } from '../../shared/platform.js';

const PLATFORM = { grab: 'Grab', foodpanda: 'foodpanda', shopeefood: 'ShopeeFood', google: 'Google' };

// Who gets a review alert, by route group:
//   outlet -> that outlet's manager(s) + its area manager
//   cs     -> every customer_service user
//   ops    -> every operations_team user (HOD)
async function recipients(db, outletId, route) {
  const [outletRow] = await db.get(`outlets?select=code,country,name,area_manager_id,monitored&outlet_id=eq.${outletId}`);
  const groups = {};
  // franchises / MFM kiosks (monitored = false, 6/10): nobody is alerted
  if (outletRow && outletRow.monitored === false) return { groups, outletName: outletRow.name || null };
  // Singapore hidden for now (shared/platform.js HIDE_SINGAPORE): the alert is still saved (shows again when switched
  // back on), but nobody is pushed
  if (isHiddenOutlet(outletRow)) return { groups, outletName: outletRow.name || null };
  if (route.includes('outlet')) {
    const ids = (await db.get(`outlet_managers?select=user_id&outlet_id=eq.${outletId}`)).map((r) => r.user_id);
    if (outletRow?.area_manager_id) {
      (await db.get(`area_managers?select=user_id&id=eq.${outletRow.area_manager_id}`)).forEach((r) => ids.push(r.user_id));
    }
    groups.outlet = ids;
  }
  // CS / operations lists are the same for every alert: loaded once per run
  if (route.includes('cs')) groups.cs = (await cached(db.env, 'cs', () => db.get('profiles?select=user_id&role=eq.customer_service'))).map((r) => r.user_id);
  if (route.includes('ops')) groups.ops = (await cached(db.env, 'ops', () => db.get('profiles?select=user_id&role=eq.operations_team'))).map((r) => r.user_id);
  return { groups, outletName: outletRow?.name || null };
}

// lang: the recipient's language (push-i18n.js); 'en' = the original English wording.
export function pushText(review, row, severity, outletName, lang = 'en') {
  const T = (en, vars) => tr(lang, en, vars);
  const name = outletName || T('Unknown outlet');
  const platform = PLATFORM[review.platform] || review.platform || T('Review');
  const stars = review.rating != null ? `${Number(review.rating)}★ ` : '';
  const title =
    severity === 'critical'
      ? T('🚨 Food-safety complaint · {name}', { name })
      : severity === 'fs_check'
      ? T('🔎 Possible food safety, please check · {name}', { name })
      : severity === 'high'
      ? T('⚠️ {stars}{platform} review · {name}', { stars, platform, name })
      : T('📝 {stars}{platform} review · {name}', { stars, platform, name });
  const snippet = String(review.comment || '').trim().replace(/\s+/g, ' ');
  const body = `${snippet ? `"${snippet.length > 120 ? `${snippet.slice(0, 117)}…` : snippet}" ` : ''}(${reasonText(row.summary_reason, lang)})`;
  return { title, body };
}

// Sends to every device of every recipient (each person once, even if in two groups).
// Returns delivered-device counts per group, e.g. { outlet: 2, cs: 1, ops: 0, total: 3 }.
// alertId (12/10): tapping the alert opens Review Watcher on that alert (?outlet=…&alert=…#needs-action).
export function alertUrl(review, alertId) {
  const q = new URLSearchParams();
  if (review?.outlet_id) q.set('outlet', review.outlet_id);
  if (alertId) q.set('alert', alertId);
  const qs = q.toString();
  return `/review${qs ? `?${qs}` : ''}#needs-action`;
}

export async function sendReviewPush(env, review, row, severity, route, alertId = null) {
  const none = { outlet: 0, cs: 0, ops: 0, total: 0 };
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY || !route?.length) return none;
  const db = sbPublic(env);
  db.env = env;
  const { groups, outletName } = await recipients(db, review.outlet_id, route);
  const groupOf = new Map();
  for (const [g, ids] of Object.entries(groups)) for (const id of ids) if (!groupOf.has(id)) groupOf.set(id, g);
  if (!groupOf.size) return none;
  const ids = [...groupOf.keys()].join(',');
  const [subs, profiles] = await Promise.all([
    db.get(`push_subscriptions?select=user_id,endpoint,p256dh,auth&user_id=in.(${ids})`),
    db.get(`profiles?select=user_id,preferred_language&user_id=in.(${ids})`),
  ]);
  // Each person gets the alert in their hub language
  const langOf = new Map(profiles.map((p) => [p.user_id, pickLang(p.preferred_language)]));
  const dataBy = Object.fromEntries(
    LANGS.map((l) => {
      const { title, body } = pushText(review, row, severity, outletName, l);
      return [l, JSON.stringify({ title, body, tag: `review-${review.id}`, url: alertUrl(review, alertId) })];
    })
  );
  const vapid = {
    subject: env.VAPID_SUBJECT || 'mailto:admin@uspizza.com',
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
  };

  // All devices or none: never send to only some of them and then retry (that would double-alert people)
  // (+1: the notification-centre rows below, +2: the two PATCHes that save the result afterwards (pushAndMark) — running
  // out of requests after the pushes went out would retry the message and alert everyone twice)
  need(env, subs.length + 3);
  const sent = { ...none };
  const reached = new Map(); // user -> devices reached
  await Promise.all(
    subs.map(async (s) => {
      try {
        const payload = await buildPushPayload(
          { data: dataBy[langOf.get(s.user_id) || 'en'], options: { ttl: 6 * 3600, urgency: severity === 'critical' ? 'high' : 'normal' } },
          { endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } },
          vapid
        );
        const res = await net(env)(s.endpoint, payload);
        if (res.ok) {
          sent[groupOf.get(s.user_id)] += 1;
          sent.total += 1;
          reached.set(s.user_id, (reached.get(s.user_id) || 0) + 1);
        } else console.warn('push rejected', res.status, (await res.text()).slice(0, 120));
        // Expired subscriptions are cleaned up by the uptime Worker (same table).
      } catch (err) {
        console.error('push error', err.message);
      }
    })
  );
  // 15/10: notification centre (hub /notifications) — one row per person, also for people with alerts off
  // (delivered = false), in the language they got it in. One request; never fails the alert.
  try {
    await db.insert(
      'notifications',
      [...groupOf.keys()].filter(Boolean).map((uid) => {
        const d = JSON.parse(dataBy[langOf.get(uid) || 'en']);
        return { user_id: uid, module: 'review', category: severity, title: d.title, body: d.body, url: d.url, outlet_id: review.outlet_id || null, delivered: (reached.get(uid) || 0) > 0 };
      })
    );
  } catch (err) {
    console.error('notification centre: saving failed:', err.message);
  }
  return sent;
}
