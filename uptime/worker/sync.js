// Mirrors Supabase reference data into D1 (Supabase stays the source of truth):
// outlets + opening hours, station list, heartbeat token hashes.
//
// D1 free plan = 100k row writes/day. Rewriting ~500 rows (+ indexes) every 5 minutes used all of
// it, so we only rewrite when the Supabase data actually CHANGED (compared by a hash). A normal
// sync now costs one tiny write (the last_sync time).

import { CONFIG, sha256Hex, dropPausedStations, isHiddenOutlet } from './core.js';

// schema = which Supabase schema to read from (outlets live in public, uptime-only tables in uptime)
async function supabase(env, path, schema = 'public') {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Accept-Profile': schema,
    },
  });
  if (!res.ok) throw new Error(`Supabase ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

export async function syncMetadata(env, now = Date.now(), force = false) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY secret is not set');
  const db = env.DB;
  const last = await db.prepare("SELECT value FROM meta WHERE key = 'last_sync'").first();
  if (!force && last && now - Number(last.value) < CONFIG.SYNC_EVERY_MIN * 60 * 1000) return false;

  let [outlets, stations, tokens] = await Promise.all([
    // monitored = false (franchises, MFM kiosks — 6/10): left out entirely, their heartbeats are refused
    supabase(env, 'outlets?select=outlet_id,code,name,country,operating_hours,opening_time,closing_time&monitored=is.true&order=outlet_id'),
    supabase(env, 'outlet_stations?select=outlet_id,channel,station&order=outlet_id,channel,station', 'uptime'),
    supabase(env, 'heartbeat_tokens?select=outlet_id,token_hash&order=token_hash', 'uptime'),
  ]);

  outlets = outlets.filter((o) => !isHiddenOutlet(o)); // Singapore hidden for now (config.js HIDE_SINGAPORE)
  const kept = new Set(outlets.map((o) => o.outlet_id));
  // food delivery stations (Grab / foodpanda / ShopeeFood) are not monitored any more: left in Supabase, not mirrored
  stations = stations.filter((s) => kept.has(s.outlet_id) && s.channel !== 'delivery');
  // paused stations (config.js PAUSED_STATIONS, e.g. KD KDS-3) are left out too
  stations = dropPausedStations(outlets, stations);
  tokens = tokens.filter((t) => kept.has(t.outlet_id));

  // Nothing changed in Supabase? Just note the sync time.
  const hash = await sha256Hex(JSON.stringify([outlets, stations, tokens]));
  const prev = await db.prepare("SELECT value FROM meta WHERE key = 'sync_hash'").first();
  const stamp = db
    .prepare("INSERT INTO meta (key, value) VALUES ('last_sync', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .bind(String(now));
  if (!force && prev?.value === hash) {
    await stamp.run();
    return false;
  }

  const stmts = [db.prepare('DELETE FROM outlets'), db.prepare('DELETE FROM stations'), db.prepare('DELETE FROM tokens')];
  for (const o of outlets) {
    stmts.push(
      db
        .prepare('INSERT INTO outlets (outlet_id, code, name, country, operating_hours, opening_time, closing_time) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(
          o.outlet_id,
          o.code,
          o.name,
          o.country,
          o.operating_hours ? JSON.stringify(o.operating_hours) : null,
          o.opening_time ? String(o.opening_time).slice(0, 5) : null,
          o.closing_time ? String(o.closing_time).slice(0, 5) : null
        )
    );
  }
  for (const s of stations) {
    stmts.push(db.prepare('INSERT INTO stations (outlet_id, channel, station) VALUES (?, ?, ?)').bind(s.outlet_id, s.channel, s.station));
  }
  for (const t of tokens) {
    stmts.push(db.prepare('INSERT INTO tokens (token_hash, outlet_id) VALUES (?, ?)').bind(t.token_hash, t.outlet_id));
  }
  // Drop live state for outlets that are no longer monitored
  stmts.push(db.prepare('DELETE FROM outlet_state WHERE outlet_id NOT IN (SELECT outlet_id FROM outlets)'));
  // Drop live state for stations that no longer exist
  stmts.push(
    db.prepare(
      `DELETE FROM station_state WHERE NOT EXISTS (
         SELECT 1 FROM stations s WHERE s.outlet_id = station_state.outlet_id
           AND s.channel = station_state.channel AND s.station = station_state.station)`
    )
  );
  stmts.push(stamp);
  stmts.push(
    db.prepare("INSERT INTO meta (key, value) VALUES ('sync_hash', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(hash)
  );
  await db.batch(stmts);
  return true;
}
