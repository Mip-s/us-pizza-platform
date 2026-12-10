// Dashboard API (served under /review/api/* inside the Operations hub).
//
// Auth: the page sends the user's Supabase access token (shared hub login). We ask Supabase who it
// is, read their role, and let Supabase RLS decide which outlets they can see (ops + CS: all,
// area manager: their outlets, outlet manager: own outlet). Review data is then read with the
// service key, filtered to exactly those outlets.

import { isHiddenOutlet } from '../../shared/platform.js';
import { sb } from './supabase.js';
import { classifyPending } from './classify.js';
import { buildWeeklyTrends } from './trends.js';
import { withBudget } from './net.js';

const DAY = 24 * 60 * 60 * 1000;
export const ROLES = ['operations_team', 'area_manager', 'outlet_manager', 'customer_service'];

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

async function asUser(env, auth, path) {
  const res = await fetch(`${env.SUPABASE_URL}${path}`, { headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth } });
  return res;
}

// -> { user, role, outlets } or a Response (401/403)
export async function whoAndWhere(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return json({ error: 'not signed in' }, 401);
  const u = await asUser(env, auth, '/auth/v1/user');
  if (!u.ok) return json({ error: 'session expired' }, 401);
  const user = await u.json();
  const [p, o] = await Promise.all([
    asUser(env, auth, `/rest/v1/profiles?select=full_name,role,preferred_language&user_id=eq.${encodeURIComponent(user.id)}`),
    asUser(env, auth, '/rest/v1/outlets?select=outlet_id,code,name,region,country&monitored=is.true&order=code'),
  ]);
  if (!p.ok || !o.ok) return json({ error: 'could not load your access' }, 502);
  const [profile] = await p.json();
  if (!ROLES.includes(profile?.role)) return json({ error: 'no access' }, 403);
  return { user, role: profile.role, name: profile.full_name, language: profile.preferred_language ?? null, outlets: (await o.json()).filter((x) => !isHiddenOutlet(x)) }; // Singapore hidden for now (shared/platform.js)
}

const inList = (ids) => `in.(${ids.join(',')})`;

// Alerts only CS (and operations) see and handle (14/10, 15/10)
export const CS_ONLY = ['misclick', 'spam', 'fs_check'];
const isCsOrOps = (role) => role === 'customer_service' || role === 'operations_team';
// 26/10 (mip): outlets and area managers may acknowledge a Critical (food safety) alert, but only CS or operations
// resolve it, so a food-safety case can't be closed before CS has seen it. Same rule in src/App.jsx (canResolve).
export const canResolve = (role, severity) => severity !== 'critical' || isCsOrOps(role);

// PostgREST returns at most 1000 rows per request: read in pages (stops at maxPages; `more` says rows were left out)
export const PAGE = 1000;
export async function getAll(db, path, maxPages = 10) {
  const rows = [];
  for (let page = 0; page < maxPages; page++) {
    const got = await db.get(`${path}&limit=${PAGE}&offset=${page * PAGE}`);
    rows.push(...got);
    if (got.length < PAGE) return { rows, more: false };
  }
  return { rows, more: true };
}

export async function handleData(request, env) {
  const who = await whoAndWhere(request, env);
  if (who instanceof Response) return who;
  const ids = who.outlets.map((o) => o.outlet_id);
  const base = { role: who.role, name: who.name, language: who.language, outlets: who.outlets, generated_at: Date.now() };
  if (!ids.length) return json({ ...base, reviews: [], alerts: [], trends: [] });

  const days = Math.min(Math.max(Number(new URL(request.url).searchParams.get('days')) || 30, 1), 90);
  const since = new Date(Date.now() - days * DAY).toISOString();
  const db = sb(env);
  // 26/10 (M5): all rows of the chosen period, not the first 500 reviews / 200 alerts
  const [{ rows: reviews, more: moreReviews }, { rows: alerts, more: moreAlerts }, trends] = await Promise.all([
    getAll(
      db,
      `reviews?select=id,outlet_id,platform,rating,author_name,comment,review_created_at,ingested_at,` +
        `review_classifications(categories,sentiment,flagged_items,summary_reason,requires_alert,source,llm_status,llm_detail)` +
        `&outlet_id=${inList(ids)}&ingested_at=gte.${encodeURIComponent(since)}&order=ingested_at.desc,id`
    ),
    getAll(
      db,
      `review_alerts?select=id,review_id,outlet_id,status,severity,route,sent_to_ops,sent_to_cs,sent_detail,ops_notes,cs_outreach_notes,dispatched_at,resolved_at,` +
        `reviews(platform,rating,author_name,comment,review_created_at,review_classifications(summary_reason,categories,sentiment,flagged_items,source,llm_status,llm_detail))` +
        `&outlet_id=${inList(ids)}&or=(status.neq.resolved,resolved_at.gte.${encodeURIComponent(new Date(Date.now() - 7 * DAY).toISOString())})` +
        `&order=dispatched_at.desc,id`
    ),
    db.get(`weekly_outlet_trends?select=*&outlet_id=${inList(ids)}&order=week_start_date.desc&limit=${ids.length * 8}`),
  ]);
  const one = (x) => (Array.isArray(x) ? x[0] || null : x || null);
  // "rating looks like a mistake" is a CS task: only CS and operations see it (14/10)
  // "spam → report to platform" too (14/10)
  const seesMisclick = isCsOrOps(who.role);
  // 15/10: "possible food safety, please check" is a CS task too (unconfirmed: not shown to outlets until CS confirms)
  const visibleAlerts = seesMisclick ? alerts : alerts.filter((a) => !CS_ONLY.includes(a.severity));
  return json({
    ...base,
    days,
    truncated: moreReviews || moreAlerts, // more than 10,000 rows: the page says the counts are incomplete
    reviews: reviews.map((r) => ({ ...r, classification: one(r.review_classifications), review_classifications: undefined })),
    alerts: visibleAlerts.map((a) => {
      const r = one(a.reviews);
      return { ...a, reviews: undefined, review: r ? { ...r, classification: one(r.review_classifications), review_classifications: undefined } : null };
    }),
    trends,
  });
}

// POST /api/alerts/:id  { status: 'acknowledged' | 'resolved' | 'sent', note?: string }
export async function handleAlertUpdate(request, env, alertId) {
  const who = await whoAndWhere(request, env);
  if (who instanceof Response) return who;
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'body must be JSON' }, 400);
  }
  const status = body.status;
  if (!['acknowledged', 'resolved'].includes(status)) return json({ error: 'status must be acknowledged or resolved' }, 400);
  const note = String(body.note || '').trim().slice(0, 1000);

  const db = sb(env);
  const [alert] = await db.get(
    `review_alerts?select=id,outlet_id,status,severity,ops_notes,cs_outreach_notes&id=eq.${encodeURIComponent(alertId)}`
  );
  if (!alert || !who.outlets.some((o) => o.outlet_id === alert.outlet_id)) return json({ error: 'not found' }, 404);
  // 26/10 (M4): CS-only alerts are hidden from outlets, so they can't change them by id either
  if (CS_ONLY.includes(alert.severity) && !isCsOrOps(who.role)) return json({ error: 'not found' }, 404);
  // A resolved alert stays resolved (acknowledging it used to clear resolved_at and reopen it)
  if (alert.status === 'resolved') return json({ error: 'already resolved' }, 409);
  if (status === 'resolved' && !canResolve(who.role, alert.severity)) {
    return json({ error: 'only customer service or operations can resolve a food-safety alert' }, 403);
  }

  const patch = { status };
  if (status === 'resolved') patch.resolved_at = new Date().toISOString();
  if (note) {
    // CS writes customer-outreach notes; everyone else writes ops notes. Notes are appended, signed and dated.
    const field = who.role === 'customer_service' ? 'cs_outreach_notes' : 'ops_notes';
    const stamp = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
    const line = `[${stamp}] ${who.name || who.user.email}: ${note}`;
    patch[field] = alert[field] ? `${alert[field]}\n${line}` : line;
  }
  // status=neq.resolved: two people acting at once can't reopen what the other just resolved
  await db.patch(`review_alerts?id=eq.${encodeURIComponent(alertId)}&status=neq.resolved`, patch);
  return json({ ok: true });
}

// ---------- Manual weekly-trends rebuild (operations team) ----------
// POST /api/trends/rebuild  { week: 'current' | 'last' }  — same job as the Monday cron, incl. AI fixes.
export async function handleTrendsRebuild(request, env) {
  const who = await whoAndWhere(request, env);
  if (who instanceof Response) return who;
  if (who.role !== 'operations_team') return json({ error: 'operations team only' }, 403);
  const body = await request.json().catch(() => ({}));
  const which = body.week === 'last' ? 'last' : 'current';
  const r = await buildWeeklyTrends(withBudget(env), Date.now(), { which });
  console.log(`manual trends rebuild (${which}) by ${who.user.email}: ${r.outlets} outlet(s), ${r.ai} AI fix(es)`);
  return json({ ok: true, ...r });
}

// ---------- Instant classification webhook ----------
// Supabase (trigger on review_watcher.reviews + pg_net) POSTs here right after reviews are inserted,
// with header x-webhook-secret = CLASSIFY_WEBHOOK_SECRET (Worker secret; same value in Supabase Vault).
// Overlapping runs can't double-alert (one classification per review). Pushes + AI checks go to the queue.
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function handleClassifyWebhook(request, env) {
  if (!env.CLASSIFY_WEBHOOK_SECRET || !sameSecret(request.headers.get('x-webhook-secret'), env.CLASSIFY_WEBHOOK_SECRET)) {
    return json({ error: 'unauthorized' }, 401);
  }
  try {
    const r = await classifyPending(withBudget(env));
    console.log(`webhook: classified ${r.classified}, alerts ${r.alerts}, pushed ${r.pushed}, AI checks ${r.ai}${r.more ? ' (more left: continues in the queue)' : ''}`);
    return json({ ok: true, ...r });
  } catch (err) {
    // Shown in Supabase (net._http_response) so failures are visible; the next insert retries.
    console.error('webhook classify failed:', err.stack || err.message);
    return json({ ok: false, error: err.message }, 502);
  }
}
