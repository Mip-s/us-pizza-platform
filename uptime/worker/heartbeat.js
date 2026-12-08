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

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'body must be JSON' }, 400);
  }
  // Android POS reporting many pings in one "lanbatch" metric (worker/lan-batch.js)
  if (hasLanBatch(body)) {
    const row = await env.DB.prepare('SELECT code FROM outlets WHERE outlet_id = ?').bind(outletId).first();
    // Keep the last raw lanbatch body per outlet (meta table) so a misbehaving Automate flow can be checked
    try {
      await env.DB.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
        .bind(`lanbatch_last:${row?.code}`, JSON.stringify({ at: Date.now(), body }).slice(0, 4000)).run();
    } catch {}
    body = expandLanBatch(body, row?.code);
  }

  let lanPings = await applyLanNames(env.DB, outletId, parseLanPings(body)).catch(() => parseLanPings(body));
  // No lan_mac tag (outlet still on the older telegraf.conf): take the MAC from lan_devices.csv instead
  if (lanPings.some((p) => !p.mac)) {
    try {
      const row = await env.DB.prepare('SELECT code FROM outlets WHERE outlet_id = ?').bind(outletId).first();
      lanPings = fillLanMacs(row?.code, lanPings);
    } catch {}
  }
  // Devices paused in config.js PAUSED_LAN (e.g. SS15 AI-BOX) are not stored, so they leave the dashboard
  if (mayHavePausedLan(lanPings)) {
    try {
      const row = await env.DB.prepare('SELECT code FROM outlets WHERE outlet_id = ?').bind(outletId).first();
      lanPings = dropPausedLan(row?.code, lanPings);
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
    // ok: 1 / 0 / null (null = "alive" signal only; keep the previous reported_ok)
    stmts.push(
      env.DB.prepare(
        `INSERT INTO station_state (outlet_id, channel, station, reported_ok, last_seen_at, last_ok_at, status, detail, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, CASE WHEN COALESCE(?4, 1) = 1 THEN ?5 END, 'unknown', ?6, ?5)
         ON CONFLICT (outlet_id, channel, station) DO UPDATE SET
           reported_ok  = COALESCE(?4, station_state.reported_ok),
           last_seen_at = ?5,
           last_ok_at   = CASE WHEN COALESCE(?4, station_state.reported_ok, 1) = 1 THEN ?5 ELSE station_state.last_ok_at END,
           detail       = ?6,
           updated_at   = ?5`
      ).bind(outletId, r.channel, r.station, r.ok, now, JSON.stringify(r.detail || {}))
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
async function saveLanPings(env, outletId, pings) {
  if (!pings.length) return 0;
  const now = Date.now();
  try {
    await env.DB.batch(
      pings.map((p) =>
        env.DB.prepare(
          `INSERT INTO lan_state (outlet_id, device, kind, ip, ok, last_seen_at, last_ok_at, changed_at, by_station)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, CASE WHEN ?5 = 1 THEN ?6 END, ?6, ?7)
           ON CONFLICT (outlet_id, device) DO UPDATE SET
             kind = ?3, ip = ?4, by_station = ?7,
             changed_at   = CASE WHEN lan_state.ok IS NOT ?5 THEN ?6 ELSE lan_state.changed_at END,
             ok           = ?5,
             last_seen_at = ?6,
             last_ok_at   = CASE WHEN ?5 = 1 THEN ?6 ELSE lan_state.last_ok_at END`
        ).bind(outletId, p.device, p.kind, p.ip, p.ok, now, p.by)
      )
    );
  } catch (err) {
    console.error('lan_state write failed:', err.message);
    return 0;
  }
  // MAC is optional (column added by migrations/0003_lan_mac.sql): a missing column must not lose the pings above.
  const withMac = pings.filter((p) => p.mac);
  if (withMac.length) {
    try {
      await env.DB.batch(
        withMac.map((p) =>
          env.DB.prepare('UPDATE lan_state SET mac = ?3 WHERE outlet_id = ?1 AND device = ?2').bind(outletId, p.device, p.mac)
        )
      );
    } catch {}
  }
  return pings.length;
}
