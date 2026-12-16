// GET /api/status — live outlet + station status for the signed-in user.
//
// Auth: the dashboard sends the user's Supabase access token. We verify it with
// Supabase, then ask Supabase which outlets this user may see (RLS does the
// filtering: ops = all, area manager = their outlets, outlet manager = own outlet),
// and return live state for just those outlets from D1.
//
// Query: ?since=<alert id>  -> also return alerts newer than that id (for toasts)

import { evaluateOverall, composeAlert, stationCause, appWatchStale, appClosedIgnored, CONFIG, isOutletOpen, nextOpen, isHiddenOutlet } from './core.js';
import { displayCode } from './displayCodes.js';
import { lanSeenAt, stationKey } from './lan.js';

// D1 can return rare transient errors (and the local simulator does on Windows): retry once.
async function withRetry(fn) {
  try {
    return await fn();
  } catch (err) {
    console.warn('D1 read failed, retrying once:', err.message);
    await new Promise((r) => setTimeout(r, 150));
    return fn();
  }
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

const UPTIME_ROLES = ['operations_team', 'area_manager', 'outlet_manager'];

// One shared read of the live tables for every viewer: each open dashboard polls every 30 s, and before this each
// poll ran its own D1 reads (D1 free plan: 5M rows read/day, hit on 7/12). The snapshot lives in this isolate's
// memory for SNAPSHOT_MS; a station change shows up at most that much later. Alerts for toasts are still read per
// request (cheap: newer than the client's last id).
const SNAPSHOT_MS = 20 * 1000;
// Cloudflare Workers can't share a pending promise between requests ("This promise was created by a request that
// has since ended, so it can never settle", 10/12), so only finished results are kept; each request that finds
// no fresh result does its own read.
let snapshot = null; // { at, data }

async function loadSnapshot(db) {
  if (snapshot && Date.now() - snapshot.at < SNAPSHOT_MS) return snapshot.data;
  const at = Date.now();
  const data = await readSnapshot(db);
  snapshot = { at, data };
  return data;
}

async function readSnapshot(db) {
  const [stationRows, lastAlerts, maxAlert] = await withRetry(() => db.batch([
    db.prepare(
      `SELECT s.outlet_id, s.channel, s.station, COALESCE(st.status, 'unknown') AS status,
              st.last_seen_at, st.last_ok_at, st.reported_ok, st.detail
         FROM stations s
         LEFT JOIN station_state st
           ON st.outlet_id = s.outlet_id AND st.channel = s.channel AND st.station = s.station`
    ),
    // one index seek per outlet (idx_alerts_outlet_id, migrations/0004) instead of scanning every alert:
    // the old GROUP BY version read the whole table on each refresh and used up D1's 5M reads/day (7/12)
    db.prepare(
      `SELECT a.outlet_id, a.message, a.created_at FROM alerts a
        WHERE a.id IN (SELECT (SELECT MAX(x.id) FROM alerts x WHERE x.outlet_id = o.outlet_id) FROM outlets o)`
    ),
    db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM alerts'),
  ]));
  // LAN devices pinged by the POS (dashboard-only). Optional: a missing table must not break the dashboard.
  let lan = [];
  try {
    lan = (await withRetry(() => db.prepare('SELECT * FROM lan_state').all())).results;
  } catch (err) {
    console.warn('lan_state read failed:', err.message);
  }
  return { stations: stationRows.results, lastAlerts: lastAlerts.results, maxAlertId: maxAlert.results[0].id, lan };
}

// test hook: forget the shared snapshot
export function _resetStatusSnapshot() {
  snapshot = null;
  access.clear(); // and the cached Supabase answers (tests switch users/roles)
}

// Supabase answers per signed-in token, kept in this isolate's memory for ACCESS_MS: each open dashboard polls
// every 30 s and every poll used to fetch the outlet list + profile from Supabase again (egress on the free plan).
// A change of role or outlets shows up within ACCESS_MS; a token Supabase refuses is never cached.
const ACCESS_MS = 2 * 60 * 1000;
const access = new Map(); // auth header -> { at, data } (finished answers only, see loadSnapshot)

async function userAccess(env, auth) {
  const now = Date.now();
  const hit = access.get(auth);
  if (hit && now - hit.at < ACCESS_MS) return hit.data;
  if (access.size > 200) for (const [k, v] of access) if (now - v.at >= ACCESS_MS) access.delete(k);
  const data = await loadAccess(env, auth);
  if (data.error) access.delete(auth);
  else access.set(auth, { at: now, data });
  return data;
}

async function loadAccess(env, auth) {
  const headers = { apikey: env.SUPABASE_ANON_KEY, Authorization: auth };
  const [res, pr] = await Promise.all([
    fetch(`${env.SUPABASE_URL}/rest/v1/outlets?select=outlet_id,code,name,region,operating_hours,opening_time,closing_time&monitored=is.true&order=code`, { headers }),
    // Only operations staff use the uptime monitor (customer service / technicians have no card for it,
    // and must not reach it by typing the URL either). profiles RLS returns just the caller's own row.
    fetch(`${env.SUPABASE_URL}/rest/v1/profiles?select=role`, { headers }),
  ]);
  if (res.status === 401 || res.status === 403) return { error: 'session expired', status: 401 };
  if (!res.ok) return { error: 'could not load outlets', status: 502 };
  const outlets = (await res.json()).filter((o) => !isHiddenOutlet(o)); // Singapore hidden for now (config.js HIDE_SINGAPORE)
  const [profile] = pr.ok ? await pr.json() : [];
  if (!UPTIME_ROLES.includes(profile?.role)) {
    return { error: 'Your account does not have access to the POS Uptime Monitor.', status: 403 };
  }
  return { outlets };
}

// test hook: forget cached Supabase answers
export function _resetAccessCache() {
  access.clear();
}

export async function handleStatus(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return json({ error: 'not signed in' }, 401);

  // Which outlets can this user see, and may they use the uptime monitor? (Supabase RLS decides; see userAccess)
  const acc = await userAccess(env, auth);
  if (acc.error) return json({ error: acc.error }, acc.status);
  const { outlets } = acc;
  if (outlets.length === 0) return json({ generated_at: Date.now(), outlets: [], alerts: [], last_alert_id: 0 });

  const ids = outlets.map((o) => o.outlet_id);
  const ph = ids.map(() => '?').join(',');
  const db = env.DB;
  const idSet = new Set(ids);

  // Live state of ALL outlets, shared by every viewer for SNAPSHOT_MS (see loadSnapshot); filtered to this user's
  // outlets here. Which outlets a user may see is still decided per request by Supabase above.
  const snap = await loadSnapshot(db);
  const mine = (rows) => rows.filter((r) => idSet.has(r.outlet_id));
  const stationRows = { results: mine(snap.stations) };
  const lastAlerts = { results: mine(snap.lastAlerts) };
  const maxAlert = { results: [{ id: snap.maxAlertId }] };
  // LAN devices count as seen whenever their POS reported (lan.js lanSeenAt: unchanged devices are re-saved only
  // every LAN_KEEPALIVE_MIN)
  const stationSeen = new Map(snap.stations.map((s) => [stationKey(s.outlet_id, `${s.channel}|${s.station}`), s.last_seen_at]));
  const lanBy = {};
  for (const r of mine(snap.lan)) (lanBy[r.outlet_id] ||= []).push({ ...r, last_seen_at: lanSeenAt(r, stationSeen.get(stationKey(r.outlet_id, r.by_station))) });

  const stationsBy = {};
  for (const r of stationRows.results) (stationsBy[r.outlet_id] ||= []).push(r);
  const lastAlertBy = Object.fromEntries(lastAlerts.results.map((r) => [r.outlet_id, r]));

  const now = Date.now();
  const staleAfter = CONFIG.HEARTBEAT_TIMEOUT_MIN * 60 * 1000;
  const payload = outlets.map((o) => {
    const stations = (stationsBy[o.outlet_id] || []).map((s) => ({ ...s, cause: stationCause(s, Date.now(), o) }));
    const overall = evaluateOverall(stations); // live, from current station states
    // KDS / SOK / ODS are checked BY the POS. When the POS stops reporting, their last
    // state is just old news - show them as 'stale' (grey, "no recent data"), not green.
    const display = (s) =>
      s.status === 'closed_early'
        ? 'closed_early' // switched off shortly before closing (core.js isClosedEarly): not stale, not down
        : s.channel !== 'pos' && s.status !== 'unknown' && s.status !== 'confirmed' &&
      s.last_seen_at && now - s.last_seen_at > staleAfter
        ? 'stale'
        : s.status;
    // POS offline (down, switched off or closed early): the POS runs the LAN pings, so its LAN devices' last state is
    // unknown, not "down" -> 'pos_offline' (grey, "no data · POS offline") until the POS reports again (mip 10/12).
    // A POS with only its app closed is still on and still pinging. Display only: alerts are unchanged.
    const pos = stations.filter((s) => s.channel === 'pos' && s.status !== 'unknown');
    const posOffline = pos.length > 0 && !pos.some((s) => s.status === 'normal' || s.status === 'suspected' || (s.status === 'confirmed' && s.cause === 'app_closed'));
    return {
      outlet_id: o.outlet_id,
      code: displayCode(o.code), // Zeoniq display code; o.code stays the internal key
      outlet_name: o.name,
      region: o.region,
      // Opening hours from Supabase (no D1 read): false while the outlet is closed -> grey card with when it opens.
      // Display only: alerting is unchanged (core.js monitor pass: no new alerts while closed, recoveries allowed).
      is_open: isOutletOpen(o, now),
      opens_at: isOutletOpen(o, now) ? null : nextOpen(o, now),
      overall_status: overall,
      // Worded from the CURRENT station states with the current code, so a deploy that changes the wording
      // (or a station that changed cause) shows at once, instead of the old text stored at the last alert.
      alert_message: overall === 'HEALTHY' || overall === 'UNMONITORED' ? null : composeAlert(o.name, overall, stations),
      last_alert_time: lastAlertBy[o.outlet_id]?.created_at || null,
      active_downtime_count: stations.filter((s) => s.status === 'confirmed' && s.cause !== 'app_closed' && s.cause !== 'opened_late').length,
      // 'up' / 'down'; 'pos_offline' while the POS is off/down; while the outlet is closed this is the last known state, and 'stale' only if the outlet is open but the POS has not reported
      lan: (lanBy[o.outlet_id] || [])
        .map((d) => ({
          device: d.device,
          kind: d.kind,
          ip: d.ip,
          mac: d.mac || null, // present once migrations/0003_lan_mac.sql is applied
          // Outlet closed: the POS is switched off, so keep the last known state. Open + silent = POS offline -> 'stale'.
          state: posOffline ? 'pos_offline' : now - d.last_seen_at > staleAfter && isOutletOpen(o, now) ? 'stale' : d.ok ? 'up' : 'down',
          last_seen_at: d.last_seen_at,
          last_ok_at: d.last_ok_at,
          changed_at: d.changed_at,
        }))
        .sort((a, b) => a.device.localeCompare(b.device, undefined, { numeric: true })),
      stations: stations.map((s) => ({ channel: s.channel, station: s.station, status: display(s), cause: s.status === 'confirmed' ? s.cause : null, app_watch_silent: (appWatchStale(s, now) && !appClosedIgnored(s)) || undefined, last_seen_at: s.last_seen_at, last_ok_at: s.last_ok_at })),
    };
  });

  // New alerts since the client's last poll (only for outlets this user can see)
  const since = Number(new URL(request.url).searchParams.get('since') || 0);
  let alerts = [];
  let lastAlertId = maxAlert.results[0].id;
  if (since > 0) {
    try {
      alerts = (
        await withRetry(() =>
          db
            .prepare(
              `SELECT id, outlet_id, overall_status, message, created_at FROM alerts
                WHERE id > ? AND outlet_id IN (${ph}) ORDER BY id LIMIT 50`
            )
            .bind(since, ...ids)
            .all()
        )
      ).results;
    } catch (err) {
      // Don't fail the whole dashboard over the toast feed: return the status now,
      // and keep the client's cursor so these alerts are picked up on the next poll.
      console.error('alerts-since query failed, will retry next poll:', err.message);
      lastAlertId = since;
    }
    // the snapshot's max id can be up to SNAPSHOT_MS old: never move the client's cursor backwards
    lastAlertId = Math.max(lastAlertId, since, ...alerts.map((x) => x.id));
  }

  return json({ generated_at: Date.now(), outlets: payload, alerts, last_alert_id: lastAlertId });
}
