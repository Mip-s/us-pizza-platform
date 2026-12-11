// POST /api/heartbeat — receives Telegraf output from a POS terminal.
//
// Auth: "Authorization: Bearer <outlet heartbeat token>" (one token per outlet;
//       only its SHA-256 hash is stored, in Supabase and mirrored to D1).
// Body: Telegraf JSON (batch format) — see pos-agent/telegraf.conf.template.
// Effect: overwrites the latest state per station in D1 (no history kept).
//         Status transitions + alerts are done by the monitor Worker every minute.

import { parseTelegraf, parseLanPings, sha256Hex, combinePings, mayHavePausedLan, dropPausedLan } from './core.js';
import { applyLanNames } from './lan-names.js';
import { fillLanMacs } from './lan-macs.js';
import { monitorAndPush } from './monitor-pass.js';
import { hasLanBatch, expandLanBatch } from './lan-batch.js';
import { CONFIG } from './config.js';

// results tag(s) of a lanbatch body, to tell whether anything changed since the last one
const lanBatchResults = (body) =>
  JSON.stringify((Array.isArray(body?.metrics) ? body.metrics : []).filter((m) => m?.name === 'lanbatch').map((m) => m.tags?.results));

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

export async function handleHeartbeat(request, env, ctx) {
  if (request.method !== 'POST') return json({ error: 'use POST' }, 405);
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return json({ error: 'missing token' }, 401);

  const tokenRow = await env.DB.prepare('SELECT outlet_id FROM tokens WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .first();
  if (!tokenRow) return json({ error: 'invalid token' }, 401);
  const outletId = tokenRow.outlet_id;
  // outlet code, read at most once per heartbeat (several steps below need it)
  let codeP = null;
  const outletCode = () =>
    (codeP ||= env.DB.prepare('SELECT code FROM outlets WHERE outlet_id = ?').bind(outletId).first().then((r) => r?.code));

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'body must be JSON' }, 400);
  }
  // Android POS reporting many pings in one "lanbatch" metric (worker/lan-batch.js)
  if (hasLanBatch(body)) {
    const row = { code: await outletCode() };
    // Keep the last raw lanbatch body per outlet (meta table) so a misbehaving Automate flow can be checked
    // (only when the results changed, or every 30 min: this flow posts every ~90 s, 24 h a day)
    try {
      const key = `lanbatch_last:${row?.code}`;
      const prev = await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
      let same = false;
      try {
        const p = JSON.parse(prev?.value || 'null');
        same = p && Date.now() - p.at < 30 * 60 * 1000 && lanBatchResults(p.body) === lanBatchResults(body);
      } catch {}
      if (!same) {
        await env.DB.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
          .bind(key, JSON.stringify({ at: Date.now(), body }).slice(0, 4000)).run();
      }
    } catch {}
    body = expandLanBatch(body, row?.code);
  }

  let lanPings = await applyLanNames(env.DB, outletId, parseLanPings(body), outletCode).catch(() => parseLanPings(body));
  // No lan_mac tag (outlet still on the older telegraf.conf): take the MAC from lan_devices.csv instead
  if (lanPings.some((p) => !p.mac)) {
    try {
      lanPings = fillLanMacs(await outletCode(), lanPings);
    } catch {}
  }
  // Devices paused in config.js PAUSED_LAN (e.g. SS15 AI-BOX) are not stored, so they leave the dashboard
  if (mayHavePausedLan(lanPings)) {
    try {
      lanPings = dropPausedLan(await outletCode(), lanPings);
    } catch {}
  }
  const lanAccepted = await saveLanPings(env, outletId, lanPings);

  const reports = parseTelegraf(body);
  if (reports.size === 0) return json({ ok: true, accepted: 0, lan: lanAccepted });

  // Only accept stations that exist for this outlet
  const known = new Set(
    (await env.DB.prepare('SELECT channel, station FROM stations WHERE outlet_id = ?').bind(outletId).all()).results.map(
      (r) => `${r.channel}|${r.station}`
    )
  );

  const now = Date.now();
  const stmts = [];
  const ignored = [];
  for (const [key, r] of reports) {
    if (!known.has(key)) {
      ignored.push(key);
      continue;
    }
    // ODS pinged by several devices: online if ANY of them reached it recently (core.combinePings)
    if (r.detail?.via === 'ping' && r.ok !== null) {
      const prev = await env.DB.prepare('SELECT detail FROM station_state WHERE outlet_id = ? AND channel = ? AND station = ?')
        .bind(outletId, r.channel, r.station).first();
      let reporters = {};
      try {
        reporters = JSON.parse(prev?.detail || '{}').reporters || {};
      } catch {}
      const c = combinePings(reporters, r.detail.by, r.ok, now, now);
      r.ok = c.ok;
      r.detail = { ...r.detail, reporters: c.reporters };
    }
    // ok: 1 / 0 / null (null = "alive" signal only; keep the previous reported_ok, and carry over detail.app_at =
    // time of the last real app report, used by core.appWatchStale)
    stmts.push(
      env.DB.prepare(
        `INSERT INTO station_state (outlet_id, channel, station, reported_ok, last_seen_at, last_ok_at, status, detail, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, CASE WHEN COALESCE(?4, 1) = 1 THEN ?5 END, 'unknown', ?6, ?5)
         ON CONFLICT (outlet_id, channel, station) DO UPDATE SET
           reported_ok  = COALESCE(?4, station_state.reported_ok),
           last_seen_at = ?5,
           last_ok_at   = CASE WHEN COALESCE(?4, station_state.reported_ok, 1) = 1 THEN ?5 ELSE station_state.last_ok_at END,
           detail       = CASE WHEN ?4 IS NULL THEN json_set(?6, '$.app_at', json_extract(station_state.detail, '$.app_at'),
                                                         '$.running', json_extract(station_state.detail, '$.running'))
                               ELSE ?6 END,
           updated_at   = ?5`
      ).bind(outletId, r.channel, r.station, r.ok, now, JSON.stringify(r.ok === null ? r.detail || {} : { ...r.detail, app_at: now }))
    );
  }
  // A station that was suspected/confirmed down and reports in again: run the monitor now so the recovery
  // shows within seconds. (Going DOWN still waits for the cron's 11 min silence + 1 min confirm.)
  let recovering = false;
  if (stmts.length && ctx?.waitUntil) {
    try {
      const bad = (
        await env.DB.prepare("SELECT channel, station FROM station_state WHERE outlet_id = ? AND status IN ('suspected', 'confirmed', 'closed_early')")
          .bind(outletId).all()
      ).results;
      recovering = bad.some((b) => {
        const r = reports.get(`${b.channel}|${b.station}`);
        return r && r.ok !== 0; // reported again and not failing
      });
    } catch {}
  }
  if (stmts.length) await env.DB.batch(stmts);
  if (recovering) ctx.waitUntil(monitorAndPush(env).catch((err) => console.error('recovery pass failed:', err.message)));

  return json({ ok: true, accepted: stmts.length, ignored, lan: lanAccepted });
}


// LAN devices (CCTV, printers, router ...): dashboard-only, kept apart from stations so they can never
// raise alerts. Never lets a problem here fail the heartbeat itself.
//
// D1 free plan = 100k rows written per day (whole account). One statement per device (state + MAC together),
// and an unchanged device is only re-written once its last_seen_at is LAN_KEEPALIVE_MIN old. A change (up/down,
// IP, MAC, reporting station) is always written at once, so changed_at, LAN alerts and the dashboard colours
// behave exactly as before; last_seen_at may lag by up to LAN_KEEPALIVE_MIN (stale needs 11 min).
async function saveLanPings(env, outletId, pings) {
  if (!pings.length) return 0;
  const now = Date.now();
  const keepalive = CONFIG.LAN_KEEPALIVE_MIN * 60 * 1000;
  try {
    await env.DB.batch(
      pings.map((p) =>
        env.DB.prepare(
          `INSERT INTO lan_state (outlet_id, device, kind, ip, ok, last_seen_at, last_ok_at, changed_at, by_station, mac)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, CASE WHEN ?5 = 1 THEN ?6 END, ?6, ?7, ?8)
           ON CONFLICT (outlet_id, device) DO UPDATE SET
             kind = ?3, ip = ?4, by_station = ?7,
             changed_at   = CASE WHEN lan_state.ok IS NOT ?5 THEN ?6 ELSE lan_state.changed_at END,
             ok           = ?5,
             last_seen_at = ?6,
             last_ok_at   = CASE WHEN ?5 = 1 THEN ?6 ELSE lan_state.last_ok_at END,
             mac          = COALESCE(?8, lan_state.mac)
           WHERE lan_state.ok IS NOT ?5 OR lan_state.kind IS NOT ?3 OR lan_state.ip IS NOT ?4
              OR lan_state.by_station IS NOT ?7 OR (?8 IS NOT NULL AND lan_state.mac IS NOT ?8)
              OR lan_state.last_seen_at IS NULL OR ?6 - lan_state.last_seen_at >= ?9`
        ).bind(outletId, p.device, p.kind, p.ip, p.ok, now, p.by, p.mac || null, keepalive)
      )
    );
  } catch (err) {
    console.error('lan_state write failed:', err.message);
    return 0;
  }
  return pings.length;
}
