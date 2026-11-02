// GET /api/freshness — "when did each part last run?" for the operations team (30/10), so a silent failure shows up
// on the hub instead of weeks later. One entry per part:
//   uptime    newest device report (D1)                       red after 15 min
//   review    newest review checked + backlog + AI provider   red = reviews waiting / stuck, amber = Modal fallback in use
//   trends    weekly roll-up (Mon 01:00 MYT)                  red after 7 days 6 h
//   grn       newest Purchases Analysis upload                amber after 36 h, red after 72 h
//   exception newest Sales Summary upload                     amber after 36 h, red after 72 h
// Each entry: { key, at (epoch ms or null), level: red|amber|green|grey, ...extra for the text }.
// Maintenance has no run log (its 5-minute chaser leaves no trace), so it isn't listed.

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Keep in sync with HOD_ROLES in src/auth.jsx
const HOD_ROLES = ['operations_team'];

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const UPTIME_RED = 15 * MIN;
const BACKLOG_AFTER = 10 * MIN; // a review should be classified within a minute or two; the AI part within 30 min
const AI_PENDING_AFTER = 30 * MIN;
const TRENDS_RED = 7 * DAY + 6 * HOUR;
const UPLOAD_AMBER = 36 * HOUR;
const UPLOAD_RED = 72 * HOUR;
const NO_NEW_REVIEWS = 7 * DAY; // ingestion is on hold: this is a note, not an alarm

const ms = (iso) => (iso ? Date.parse(iso) || null : null);

function sbGet(env, schema, path) {
  return fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Accept-Profile': schema },
  }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${schema}/${path}: ${r.status}`))));
}

const latest = async (env, schema, table, column) => {
  const [row] = await sbGet(env, schema, `${table}?select=${column}&order=${column}.desc.nullslast&limit=1`);
  return ms(row?.[column]);
};

// An upload entry is only as stale as the clock says; with no upload ever it stays grey.
const uploadLevel = (at, now) => (!at ? 'grey' : now - at > UPLOAD_RED ? 'red' : now - at > UPLOAD_AMBER ? 'amber' : 'green');

async function uptime(env, now) {
  const row = await env.UPTIME_DB.prepare('SELECT MAX(last_seen_at) AS at FROM station_state').first();
  const at = row?.at ? Number(row.at) : null;
  return { key: 'uptime', at, level: !at ? 'grey' : now - at > UPTIME_RED ? 'red' : 'green' };
}

async function review(env, now) {
  const before = (age) => encodeURIComponent(new Date(now - age).toISOString());
  const [classifiedAt, ingestedAt, backlog, aiPending, last24h] = await Promise.all([
    latest(env, 'review_watcher', 'review_classifications', 'classified_at'),
    latest(env, 'review_watcher', 'reviews', 'ingested_at'),
    // reviews that have waited too long for their first classification
    sbGet(env, 'review_watcher', `reviews?select=id,review_classifications!left(id)&review_classifications=is.null&ingested_at=lt.${before(BACKLOG_AFTER)}&limit=100`),
    sbGet(env, 'review_watcher', `review_classifications?select=review_id&llm_status=eq.pending&classified_at=lt.${before(AI_PENDING_AFTER)}&limit=100`),
    // which provider answered in the last 24 h (Workers AI models start with @cf/; anything else is the Modal fallback)
    sbGet(env, 'review_watcher', `review_classifications?select=model:llm_detail->>model&llm_detail=not.is.null&classified_at=gte.${before(DAY)}&limit=2000`),
  ]);
  const workersAi = last24h.filter((r) => String(r.model || '').startsWith('@cf/')).length;
  const modal = last24h.length - workersAi;
  const stuck = backlog.length + aiPending.length;
  const level = stuck ? 'red' : modal ? 'amber' : classifiedAt ? 'green' : 'grey';
  return {
    key: 'review',
    at: classifiedAt,
    level,
    waiting: backlog.length, // not classified after 10 min
    aiWaiting: aiPending.length, // AI check still pending after 30 min
    modal, // answered by the Modal fallback in 24 h (Workers AI's free neurons ran out)
    workersAi,
    lastReviewAt: ingestedAt,
    noNewReviews: Boolean(ingestedAt) && now - ingestedAt > NO_NEW_REVIEWS,
  };
}

async function trends(env, now) {
  const at = await latest(env, 'review_watcher', 'weekly_outlet_trends', 'created_at');
  return { key: 'trends', at, level: !at ? 'grey' : now - at > TRENDS_RED ? 'red' : 'green' };
}

async function grn(env, now) {
  const at = await latest(env, 'grn_chaser', 'import_batches', 'imported_at');
  return { key: 'grn', at, level: uploadLevel(at, now) };
}

async function exception(env, now) {
  const at = await latest(env, 'exception_agent', 'import_batches', 'imported_at');
  return { key: 'exception', at, level: uploadLevel(at, now) };
}

export async function handleFreshness(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return json({ error: 'not signed in' }, 401);
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'not configured' }, 500);

  const headers = { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth };
  const userRes = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers });
  if (!userRes.ok) return json({ error: 'session expired' }, 401);
  const user = await userRes.json();
  const profRes = await fetch(`${env.SUPABASE_URL}/rest/v1/profiles?select=role&user_id=eq.${encodeURIComponent(user.id)}`, { headers });
  const [profile] = profRes.ok ? await profRes.json() : [];
  if (!HOD_ROLES.includes(profile?.role)) return json({ error: 'not allowed' }, 403);

  const now = Date.now();
  // One failing part must not hide the others: it shows as unknown (the strip says "can't read").
  const parts = await Promise.all(
    [['uptime', uptime], ['review', review], ['trends', trends], ['grn', grn], ['exception', exception]].map(([key, fn]) =>
      fn(env, now).catch((err) => {
        console.error(`freshness ${key} failed:`, err.message);
        return { key, at: null, level: 'unknown' };
      })
    )
  );
  return json({ generated_at: now, items: parts });
}
