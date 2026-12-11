import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPlatformProxy } from 'wrangler';
import { runLanMonitor, lanSeenAt } from '../lan.js';
import { CONFIG } from '../config.js';
import { runMonitor, sha256Hex, isOutletOpen } from '../core.js';
import { handleHeartbeat } from '../heartbeat.js';
import { handleStatus, _resetStatusSnapshot } from '../status.js';

const MIN = 60000;
const ALLDAY = JSON.stringify(Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(d => [d, [['00:00','00:00']]])));
const TOKEN = 'hb_test_token_004';

const { env, dispose } = await getPlatformProxy({ configPath: new URL('../../wrangler.jsonc', import.meta.url).pathname, persist: { path: new URL('../../.wstate/v3', import.meta.url).pathname } });
const db = env.DB;

async function reset() {
  await db.batch([
    ...['outlets','stations','tokens','station_state','outlet_state','downtime_log','alerts','meta'].map(t => db.prepare(`DELETE FROM ${t}`)),
    db.prepare(`INSERT INTO outlets VALUES ('o-004','004','US Pizza SS15','MY',?, '00:00','00:00')`).bind(ALLDAY),
    ...[['pos','POS-1'],['kds','KDS-1'],['kds','KDS-2']].map(([c,s]) =>
      db.prepare('INSERT INTO stations VALUES (?,?,?)').bind('o-004', c, s)),
    db.prepare('INSERT INTO tokens VALUES (?, ?)').bind(await sha256Hex(TOKEN), 'o-004'),
  ]);
}

// Telegraf-shaped batch
const tg = ({ running = 1, kds1 = true, kds2 = true } = {}) => ({ metrics: [
  { name: 'procstat_lookup', tags: { outlet_code: '004', pos_station: 'POS-1', host: 'POS004' }, fields: { running }, timestamp: Math.floor(Date.now()/1000) },
  { name: 'ping', tags: { pos_station: 'POS-1', peer_channel: 'kds', peer_station: 'KDS-1', url: '192.168.0.31' }, fields: { result_code: kds1 ? 0 : 2, percent_packet_loss: kds1 ? 0 : 100 }, timestamp: Math.floor(Date.now()/1000) },
  { name: 'ping', tags: { pos_station: 'POS-1', peer_channel: 'kds', peer_station: 'KDS-2', url: '192.168.0.32' }, fields: { result_code: kds2 ? 0 : 2, percent_packet_loss: kds2 ? 0 : 100 }, timestamp: Math.floor(Date.now()/1000) },
]});

async function send(body, token = TOKEN, ctx) {
  const req = new Request('https://x/api/heartbeat', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const res = await handleHeartbeat(req, env, ctx);
  return { status: res.status, body: await res.json() };
}
// heartbeat.js stamps Date.now(); shift stored timestamps to simulate time
const shift = (ms) => db.prepare('UPDATE station_state SET last_seen_at = last_seen_at + ?, last_ok_at = last_ok_at + ?').bind(ms, ms).run();
const states = async () => Object.fromEntries((await db.prepare('SELECT channel||"/"||station k, status FROM station_state').all()).results.map(r => [r.k, r.status]));

test('rejects bad token', async () => {
  await reset();
  assert.equal((await send(tg(), 'nope')).status, 401);
});

test('healthy heartbeat -> normal, no alert', async () => {
  await reset();
  const r = await send(tg());
  assert.equal(r.status, 200); assert.equal(r.body.accepted, 3);
  const alerts = await runMonitor(db, Date.now());
  assert.equal(alerts.length, 0);
  assert.deepEqual(await states(), { 'pos/POS-1': 'normal', 'kds/KDS-1': 'normal', 'kds/KDS-2': 'normal' });
});

test('KDS-1 unreachable -> suspected -> confirmed -> DEGRADED alert -> recovers', async () => {
  await reset();
  await send(tg()); await runMonitor(db, Date.now());
  await send(tg({ kds1: false }));
  const t0 = Date.now();
  assert.equal((await runMonitor(db, t0)).length, 0);
  assert.equal((await states())['kds/KDS-1'], 'suspected');
  const a = await runMonitor(db, t0 + 1.1*MIN);
  assert.equal(a.length, 1); assert.equal(a[0].overall, 'DEGRADED');
  assert.match(a[0].message, /Partially down: KDS \(1\/2\)/);
  await send(tg());
  const b = await runMonitor(db, t0 + 2*MIN);
  assert.equal(b[0].overall, 'HEALTHY');
  const dl = await db.prepare('SELECT * FROM downtime_log').all();
  assert.equal(dl.results.length, 1); assert.ok(dl.results[0].ended_at);
});

test('POS app closed -> CRITICAL_DOWN', async () => {
  await reset();
  await send(tg()); await runMonitor(db, Date.now());
  await send(tg({ running: 0 }));
  const t0 = Date.now(); await runMonitor(db, t0);
  const a = await runMonitor(db, t0 + 1.1*MIN);
  assert.equal(a[0].overall, 'CRITICAL_DOWN');
  // app closed (device still reporting) is NOT a breakdown: it says to contact the staff
  assert.match(a[0].message, /the POS app is closed\. 📴 App closed \(device is on\): POS\. Please contact the outlet staff/);
  assert.doesNotMatch(a[0].message, /completely down/);
  assert.match(a[0].texts.en.title, /POS APP CLOSED/);
  assert.doesNotMatch(a[0].texts.en.title, /DOWN/);
});

test('POS silent (device broke) is still DOWN, not app closed', async () => {
  await reset();
  await send(tg()); await runMonitor(db, Date.now());
  const t0 = Date.now();
  await runMonitor(db, t0 + 12*MIN);
  const a = await runMonitor(db, t0 + 13.2*MIN);
  assert.match(a[0].message, /POS is completely down/);
  assert.match(a[0].texts.en.title, /DOWN/);
  assert.doesNotMatch(a[0].message, /App closed/);
});

test('POS goes silent -> only after heartbeat timeout; KDS not double-counted', async () => {
  await reset();
  await send(tg()); await runMonitor(db, Date.now());
  const t0 = Date.now();
  assert.equal((await runMonitor(db, t0 + 10*MIN)).length, 0);           // within 11 min: fine
  assert.equal((await states())['pos/POS-1'], 'normal');
  await runMonitor(db, t0 + 12*MIN);                                        // suspected
  const a = await runMonitor(db, t0 + 13.2*MIN);                            // confirmed
  assert.equal(a[0].overall, 'CRITICAL_DOWN');
  const s = await states();
  assert.equal(s['pos/POS-1'], 'confirmed'); assert.equal(s['kds/KDS-1'], 'normal');
});

// ---- every POS / KDS / SOK runs its own agent; only the ODS is pinged by the POS ----
const selfAgent = (channel, station, running = 1) => ({ metrics: [
  { name: 'alive', tags: { channel, station }, fields: { up: 1 }, timestamp: Math.floor(Date.now()/1000) },
  { name: 'procstat_lookup', tags: { channel, station }, fields: { running }, timestamp: Math.floor(Date.now()/1000) },
]});
const posWithOds = (odsUp = true) => ({ metrics: [
  { name: 'procstat_lookup', tags: { pos_station: 'POS-1' }, fields: { running: 1 }, timestamp: Math.floor(Date.now()/1000) },
  { name: 'ping', tags: { pos_station: 'POS-1', peer_channel: 'ods', peer_station: 'ODS-1', url: '192.168.0.50' }, fields: { result_code: odsUp ? 0 : 2, percent_packet_loss: odsUp ? 0 : 100 }, timestamp: Math.floor(Date.now()/1000) },
]});
async function resetAgents() {
  await reset();
  await db.prepare('INSERT INTO stations VALUES (?,?,?)').bind('o-004', 'ods', 'ODS-1').run();
}

test('own agent: KDS reports itself (not as the POS)', async () => {
  await resetAgents();
  const r = await send(selfAgent('kds', 'KDS-1'));
  assert.equal(r.body.accepted, 1); assert.deepEqual(r.body.ignored, []);
  await runMonitor(db, Date.now());
  assert.deepEqual(await states(), { 'kds/KDS-1': 'normal' });
});

test('own agent: KDS app closed -> DEGRADED', async () => {
  await resetAgents();
  await send(posWithOds()); await send(selfAgent('kds', 'KDS-1')); await runMonitor(db, Date.now());
  await send(selfAgent('kds', 'KDS-1', 0));
  const t0 = Date.now(); await runMonitor(db, t0);
  const a = await runMonitor(db, t0 + 1.1*MIN);
  assert.equal(a[0].overall, 'DEGRADED');
  assert.equal((await states())['kds/KDS-1'], 'confirmed');
  assert.match(a[0].message, /📴 App closed \(device is on\): KDS\. Please contact the outlet staff/);
  assert.doesNotMatch(a[0].message, /Partially down|Fully down/);
  assert.match(a[0].texts.en.title, /KDS APP CLOSED/);
});

test('own agent: KDS goes silent -> down after heartbeat timeout, POS unaffected', async () => {
  await resetAgents();
  await send(posWithOds()); await send(selfAgent('kds', 'KDS-1')); await runMonitor(db, Date.now());
  await db.prepare("UPDATE station_state SET last_seen_at = last_seen_at - ?, last_ok_at = last_ok_at - ? WHERE channel = 'kds'").bind(12*MIN, 12*MIN).run();
  await send(posWithOds());                                   // POS + ODS keep reporting
  const t0 = Date.now(); await runMonitor(db, t0);
  await runMonitor(db, t0 + 1.1*MIN);
  const s = await states();
  assert.equal(s['kds/KDS-1'], 'confirmed'); assert.equal(s['pos/POS-1'], 'normal'); assert.equal(s['ods/ODS-1'], 'normal');
});

test('pinged ODS: follows the POS — not double-counted when the POS goes silent', async () => {
  await resetAgents();
  await send(posWithOds()); await runMonitor(db, Date.now());
  const t0 = Date.now();
  await runMonitor(db, t0 + 12*MIN); await runMonitor(db, t0 + 13.2*MIN);
  const s = await states();
  assert.equal(s['pos/POS-1'], 'confirmed'); assert.equal(s['ods/ODS-1'], 'normal');
});

test('pinged ODS: unreachable while POS is up -> DEGRADED', async () => {
  await resetAgents();
  await send(posWithOds()); await runMonitor(db, Date.now());
  await send(posWithOds(false));
  const t0 = Date.now(); await runMonitor(db, t0);
  const a = await runMonitor(db, t0 + 1.1*MIN);
  assert.equal(a[0].overall, 'DEGRADED');
  assert.equal((await states())['ods/ODS-1'], 'confirmed');
});

// Android App watch flow (separate from its Heartbeat flow) stops posting: its last "app closed" goes stale
const aliveOnly = (channel, station) => ({ metrics: [{ name: 'alive', tags: { channel, station }, fields: {}, timestamp: Math.floor(Date.now()/1000) }] });
const watchOnly = (channel, station, running) => ({ metrics: [{ name: 'procstat_lookup', tags: { channel, station }, fields: { running }, timestamp: Math.floor(Date.now()/1000) }] });
test('own agent: app closed stays while the App watch keeps reporting, clears when the App watch goes silent', async () => {
  await resetAgents();
  await send(posWithOds()); await send(watchOnly('kds', 'KDS-1', 1)); await runMonitor(db, Date.now());
  await send(watchOnly('kds', 'KDS-1', 0));
  await send(aliveOnly('kds', 'KDS-1'));                       // alive post keeps the app report + its time
  const row = await db.prepare("SELECT reported_ok, detail FROM station_state WHERE station='KDS-1'").first();
  assert.equal(row.reported_ok, 0);
  assert.equal(JSON.parse(row.detail).running, 0);
  assert.ok(JSON.parse(row.detail).app_at > 0);
  const t0 = Date.now(); await runMonitor(db, t0);
  await runMonitor(db, t0 + 1.1*MIN);
  assert.equal((await states())['kds/KDS-1'], 'confirmed');  // fresh watch says closed -> app closed
  // watch silent for > APP_WATCH_STALE_MIN while alive keeps coming
  await db.prepare("UPDATE station_state SET detail = json_set(detail, '$.app_at', ?) WHERE station='KDS-1'").bind(Date.now() - (CONFIG.APP_WATCH_STALE_MIN + 1)*MIN).run();
  await send(aliveOnly('kds', 'KDS-1'));
  await runMonitor(db, Date.now() + 2*MIN);
  assert.equal((await states())['kds/KDS-1'], 'normal');
  // watch comes back and still says closed -> app closed again
  await send(watchOnly('kds', 'KDS-1', 0));
  const t1 = Date.now(); await runMonitor(db, t1); await runMonitor(db, t1 + 1.1*MIN);
  assert.equal((await states())['kds/KDS-1'], 'confirmed');
});

test('rows saved before app_at existed: alive-only detail = stale, procstat detail = current', async () => {
  const { appWatchStale } = await import('../core.js');
  const now = Date.now();
  assert.equal(appWatchStale({ reported_ok: 0, detail: '{"metric":"alive"}' }, now), true);
  assert.equal(appWatchStale({ reported_ok: 0, detail: '{}' }, now), true);
  assert.equal(appWatchStale({ reported_ok: 0, detail: '{"running":0,"host":"X"}' }, now), false);
  assert.equal(appWatchStale({ reported_ok: 1, detail: '{}' }, now), false);
  assert.equal(appWatchStale({ reported_ok: 0, detail: '{"via":"ping"}' }, now), false);
});

test('POS back but KDS still down -> alert says POS is back, KDS still down', async () => {
  await resetAgents();
  await send(posWithOds()); await send(selfAgent('kds', 'KDS-1')); await runMonitor(db, Date.now());
  await send({ metrics: [{ name: 'procstat_lookup', tags: { pos_station: 'POS-1' }, fields: { running: 0 }, timestamp: Math.floor(Date.now()/1000) }] });
  await send(selfAgent('kds', 'KDS-1', 0));
  const t0 = Date.now(); await runMonitor(db, t0);
  const down = await runMonitor(db, t0 + 1.1*MIN);
  assert.equal(down[0].overall, 'CRITICAL_DOWN');
  await send(posWithOds());                                  // POS back, KDS still closed
  const back = await runMonitor(db, Date.now() + 1.2*MIN);
  assert.equal(back[0].overall, 'DEGRADED');
  assert.equal(back[0].title, '✅ SS15 · POS BACK UP · ⚠️ KDS APP CLOSED'); // KDS-2 never reported, so KDS-1 = all of KDS
  assert.match(back[0].message, /^✅ POS back online\. ⚠️ DEGRADED SERVICE/);
  assert.match(back[0].message, /📴 App closed \(device is on\): KDS\. Please contact the outlet staff/);
});

test('closed outlet: no transitions', async () => {
  await reset();
  await db.prepare(`UPDATE outlets SET operating_hours = ? WHERE outlet_id='o-004'`)
    .bind(JSON.stringify(Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(d => [d, [['03:00','03:01']]])))).run();
  await send(tg({ running: 0 }));
  const t0 = Date.now(); await runMonitor(db, t0); await runMonitor(db, t0 + 5*MIN);
  assert.equal((await states())['pos/POS-1'], 'unknown');
});

test('closed outlet: an old outage still recovers, but no new one starts', async () => {
  await reset();
  // Outage confirmed while open
  await send(tg({ running: 0 }));
  const t0 = Date.now(); await runMonitor(db, t0); await runMonitor(db, t0 + 2*MIN);
  assert.equal((await states())['pos/POS-1'], 'confirmed');
  // Outlet closes; POS app comes back -> recovers, downtime closed, RESOLVED alert
  await db.prepare(`UPDATE outlets SET operating_hours = ? WHERE outlet_id='o-004'`)
    .bind(JSON.stringify(Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(d => [d, [['03:00','03:01']]])))).run();
  await send(tg({ running: 1 }));
  const alerts = await runMonitor(db, Date.now());
  assert.equal((await states())['pos/POS-1'], 'normal');
  assert.equal(alerts.length, 1); assert.equal(alerts[0].overall, 'HEALTHY');
  const open = await db.prepare('SELECT count(*) n FROM downtime_log WHERE ended_at IS NULL').first();
  assert.equal(open.n, 0);
  // Still closed; app closes again -> nothing new
  await send(tg({ running: 0 }));
  const t1 = Date.now(); await runMonitor(db, t1); await runMonitor(db, t1 + 5*MIN);
  assert.equal((await states())['pos/POS-1'], 'normal');
});

test('opening hours: overnight, split shift, SG', () => {
  const o = { operating_hours: JSON.stringify({ mon:[['10:30','02:00']], tue:[['10:30','02:00']], wed:[['10:30','02:00']], thu:[['10:30','02:00']], fri:[['10:30','12:30'],['14:30','23:30']], sat:[['10:30','02:00']], sun:[['10:30','02:00']] }) };
  const at = (iso) => Date.parse(iso);
  assert.equal(isOutletOpen(o, at('2026-09-23T01:30:00+08:00')), true);   // Wed 01:30 (Tue spill)
  assert.equal(isOutletOpen(o, at('2026-09-23T02:30:00+08:00')), false);
  assert.equal(isOutletOpen(o, at('2026-09-25T13:30:00+08:00')), false);  // Fri prayer break
  assert.equal(isOutletOpen(o, at('2026-09-25T15:00:00+08:00')), true);
  assert.equal(isOutletOpen(o, at('2026-09-26T01:00:00+08:00')), false);  // Fri closes 23:30, no spill
});

test('status API: rejects missing auth', async () => {
  const res = await handleStatus(new Request('https://x/api/status'), env);
  assert.equal(res.status, 401);
});

test('procstat result survives later ping "alive" signals (real Telegraf timing)', async () => {
  await reset();
  const t = Math.floor(Date.now()/1000);
  const batch = (running) => ({ metrics: [
    { name: 'mem', tags: { outlet_code: '004', pos_station: 'POS-1', host: 'X' }, fields: { total: 1 }, timestamp: t },
    { name: 'procstat_lookup', tags: { outlet_code: '004', pos_station: 'POS-1', host: 'X' }, fields: { running }, timestamp: t },
    { name: 'ping', tags: { pos_station: 'POS-1', peer_channel: 'kds', peer_station: 'KDS-1' }, fields: { result_code: 0, percent_packet_loss: 0 }, timestamp: t + 2 },
    { name: 'ping', tags: { pos_station: 'POS-1', peer_channel: 'kds', peer_station: 'KDS-2' }, fields: { result_code: 0, percent_packet_loss: 0 }, timestamp: t + 2 },
  ]});
  await send(batch(1)); await runMonitor(db, Date.now());
  let row = await db.prepare("SELECT reported_ok FROM station_state WHERE channel='pos'").first();
  assert.equal(row.reported_ok, 1);
  await send(batch(0));
  row = await db.prepare("SELECT reported_ok FROM station_state WHERE channel='pos'").first();
  assert.equal(row.reported_ok, 0);
  const t0 = Date.now(); await runMonitor(db, t0);
  const a = await runMonitor(db, t0 + 1.1*MIN);
  assert.equal(a[0].overall, 'CRITICAL_DOWN');
});

test('an "alive"-only batch keeps the last known app state', async () => {
  await reset();
  await send(tg({ running: 0 }));
  await send({ metrics: [{ name: 'mem', tags: { pos_station: 'POS-1' }, fields: { total: 1 }, timestamp: Math.floor(Date.now()/1000) }] });
  const row = await db.prepare("SELECT reported_ok FROM station_state WHERE channel='pos'").first();
  assert.equal(row.reported_ok, 0);
});

test('status API: returns outlets, stations and new alerts since cursor', async () => {
  await reset();
  _resetStatusSnapshot();
  await send(tg({ running: 0 }));
  const t0 = Date.now(); await runMonitor(db, t0); await runMonitor(db, t0 + 1.1*MIN); // -> CRITICAL alert
  const realFetch = globalThis.fetch;
  let role = 'outlet_manager';
  let supabaseCalls = 0;
  globalThis.fetch = async (url) => (supabaseCalls++,
    String(url).includes('/profiles')
      ? new Response(JSON.stringify([{ role }]), { status: 200 })
      : new Response(JSON.stringify([{ outlet_id: 'o-004', code: '004', name: 'US Pizza SS15', region: 'Klang Valley' }]), { status: 200 }));
  try {
    const env2 = { ...env, SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon' };
    const call = async (q = '') => (await handleStatus(new Request('https://x/api/status' + q, { headers: { Authorization: 'Bearer user-jwt' } }), env2)).json();
    const first = await call();
    assert.equal(first.outlets.length, 1);
    assert.equal(first.outlets[0].overall_status, 'CRITICAL_DOWN');
    assert.ok(first.last_alert_id > 0);
    const second = await call(`?since=${first.last_alert_id - 1}`);
    assert.equal(second.alerts.length, 1);
    assert.match(second.alerts[0].message, /🚨/);
    const third = await call(`?since=${first.last_alert_id}`);
    assert.equal(third.alerts.length, 0);
    assert.equal(supabaseCalls, 2, 'outlets + profile asked once, then cached for this token (2 min)');
    // viewers share one snapshot for 20 s: a change in D1 shows after the snapshot expires, not on every poll
    await db.prepare("UPDATE station_state SET status='normal', reported_ok=1 WHERE channel='pos'").run();
    assert.equal((await call()).outlets[0].stations.find((x) => x.channel === 'pos').status, 'confirmed');
    _resetStatusSnapshot();
    assert.equal((await call()).outlets[0].stations.find((x) => x.channel === 'pos').status, 'normal');
    // POS offline -> its LAN devices show 'pos_offline' (no data), not their last 'down'; back to real state once the POS reports
    await db.prepare('DELETE FROM lan_state').run();
    await db.prepare("INSERT INTO lan_state (outlet_id, device, kind, ip, ok, last_seen_at, last_ok_at, changed_at) VALUES ('o-004', 'NVR', 'nvr', '192.168.0.50', 0, ?, 0, ?)").bind(Date.now(), Date.now()).run();
    await db.prepare("UPDATE station_state SET status='confirmed', reported_ok=1, last_seen_at=? WHERE channel='pos'").bind(Date.now() - 20*MIN).run(); // POS silent
    _resetStatusSnapshot();
    assert.equal((await call()).outlets[0].lan[0].state, 'pos_offline');
    await db.prepare("UPDATE station_state SET reported_ok=0, last_seen_at=? WHERE channel='pos'").bind(Date.now()).run(); // only the app closed: POS still pings
    _resetStatusSnapshot();
    assert.equal((await call()).outlets[0].lan[0].state, 'down');
    await db.prepare("UPDATE station_state SET status='normal', reported_ok=1 WHERE channel='pos'").run();
    _resetStatusSnapshot();
    assert.equal((await call()).outlets[0].lan[0].state, 'down');
    // customer service / technicians: no uptime access even by URL
    for (role of ['customer_service', 'technician']) {
      _resetStatusSnapshot(); // a role change applies once the cached answer expires
      const res = await handleStatus(new Request('https://x/api/status', { headers: { Authorization: 'Bearer user-jwt' } }), env2);
      assert.equal(res.status, 403);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test.after(() => dispose());

test('push title puts the down systems first', async () => {
  const { pushTitle } = await import('../core.js');
  const st = (channel, station, status) => ({ channel, station, status });
  const name = 'US Pizza Kota Damansara';
  assert.equal(
    pushTitle(name, 'CRITICAL_DOWN', [st('pos', 'POS-1', 'confirmed'), st('kds', 'KDS-1', 'normal')]),
    '🚨 Kota Damansara · POS DOWN'
  );
  assert.equal(
    pushTitle(name, 'DEGRADED', [
      st('pos', 'POS-1', 'normal'), st('kds', 'KDS-1', 'normal'), st('kds', 'KDS-2', 'confirmed'),
      st('ods', 'ODS-1', 'confirmed'), st('kiosk', 'SOK-1', 'unknown'),
    ]),
    '⚠️ Kota Damansara · KDS-2 · ODS DOWN'
  );
  assert.equal(pushTitle(name, 'HEALTHY', [st('pos', 'POS-1', 'normal')]), '✅ Kota Damansara · BACK ONLINE');
  assert.equal(
    pushTitle(name, 'CRITICAL_DOWN', [st('pos', 'POS-1', 'confirmed'), st('kds', 'KDS-1', 'confirmed'), st('kiosk', 'SOK-1', 'unknown')]),
    '🚨 Kota Damansara · ALL SYSTEMS DOWN'
  );
  const now = Date.now();
  // every device with an agent silent -> no signal from the outlet
  assert.equal(
    pushTitle(name, 'CRITICAL_DOWN', [
      { channel: 'pos', station: 'POS-1', status: 'confirmed', last_seen_at: now - 15 * MIN },
      { channel: 'kds', station: 'KDS-1', status: 'confirmed', last_seen_at: now - 15 * MIN },
      st('ods', 'ODS-1', 'normal'),
    ], now),
    '🚨 Kota Damansara · ALL SYSTEMS DOWN (NO SIGNAL)'
  );
  // POS silent but the KDS agent still reports -> only the POS is down
  assert.equal(
    pushTitle(name, 'CRITICAL_DOWN', [
      { channel: 'pos', station: 'POS-1', status: 'confirmed', last_seen_at: now - 15 * MIN },
      { channel: 'kds', station: 'KDS-1', status: 'normal', last_seen_at: now - 1 * MIN },
    ], now),
    '🚨 Kota Damansara · POS DOWN'
  );
  // POS came back, KDS still down
  assert.equal(
    pushTitle(name, 'DEGRADED', [st('pos', 'POS-1', 'normal'), st('kds', 'KDS-1', 'confirmed'), st('kds', 'KDS-2', 'normal')],
      now, new Set(['pos|POS-1'])),
    '✅ Kota Damansara · POS BACK UP · ⚠️ KDS-1 STILL DOWN'
  );
  // POS app closed but the PC is still reporting -> just POS
  assert.equal(
    pushTitle(name, 'CRITICAL_DOWN', [
      { channel: 'pos', station: 'POS-1', status: 'confirmed', last_seen_at: now - 1 * MIN },
      st('kds', 'KDS-1', 'normal'),
    ], now),
    '🚨 Kota Damansara · POS DOWN'
  );
});

test('sync rewrites D1 only when Supabase data changed (D1 free-tier write limit)', async () => {
  const { syncMetadata } = await import('../sync.js');
  await reset();
  await db.prepare("DELETE FROM meta").run();
  let data = {
    outlets: [{ outlet_id: 'o-004', code: '004', name: 'US Pizza SS15', country: 'MY', operating_hours: null, opening_time: '10:30:00', closing_time: '22:00:00' }],
    outlet_stations: [{ outlet_id: 'o-004', channel: 'pos', station: 'POS-1' }],
    heartbeat_tokens: [{ outlet_id: 'o-004', token_hash: 'h1' }],
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const table = new URL(url).pathname.split('/').pop();
    return new Response(JSON.stringify(data[table]), { headers: { 'Content-Type': 'application/json' } });
  };
  const env2 = { ...env, SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'k' };
  try {
    const t0 = Date.now();
    assert.equal(await syncMetadata(env2, t0), true); // first sync writes
    // sentinel row: survives only if the next sync does NOT rewrite the tables
    await db.prepare("INSERT INTO stations VALUES ('o-004','kds','SENTINEL')").run();
    assert.equal(await syncMetadata(env2, t0 + 6 * MIN), false); // unchanged -> no rewrite
    assert.equal((await db.prepare("SELECT count(*) n FROM stations WHERE station='SENTINEL'").first()).n, 1);
    assert.equal(Number((await db.prepare("SELECT value FROM meta WHERE key='last_sync'").first()).value), t0 + 6 * MIN);
    data = { ...data, outlet_stations: [...data.outlet_stations, { outlet_id: 'o-004', channel: 'kds', station: 'KDS-1' }] };
    assert.equal(await syncMetadata(env2, t0 + 12 * MIN), true); // changed -> rewrite
    assert.equal((await db.prepare("SELECT count(*) n FROM stations WHERE station='SENTINEL'").first()).n, 0);
    assert.equal((await db.prepare("SELECT count(*) n FROM stations WHERE outlet_id='o-004'").first()).n, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('message changed since the last alert (new wording / cause) -> one fresh alert, then no repeats', async () => {
  await reset();
  await send(tg()); await runMonitor(db, Date.now());
  await send(tg({ running: 0 }));
  const t0 = Date.now(); await runMonitor(db, t0);
  assert.equal((await runMonitor(db, t0 + 1.1*MIN)).length, 1);
  assert.equal((await runMonitor(db, t0 + 2*MIN)).length, 0);             // same text: no repeat
  await db.prepare("UPDATE outlet_state SET alert_message = 'OLD WORDING'").run(); // simulates a deploy that changed the text
  const a = await runMonitor(db, t0 + 3*MIN);
  assert.equal(a.length, 1); assert.match(a[0].message, /App closed/);
  assert.equal((await runMonitor(db, t0 + 4*MIN)).length, 0);
});

test('LAN devices: stored + shown, never alert, never become stations', async () => {
  await reset();
  await db.exec('CREATE TABLE IF NOT EXISTS lan_state (outlet_id TEXT NOT NULL, device TEXT NOT NULL, kind TEXT, ip TEXT, ok INTEGER, last_seen_at INTEGER, last_ok_at INTEGER, changed_at INTEGER, by_station TEXT, alerted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (outlet_id, device))');
  await db.prepare('DELETE FROM lan_state').run();
  const lan = (nvr, cam) => ({ metrics: [
    ...tg().metrics,
    { name: 'ping', tags: { pos_station: 'POS-1', lan_device: 'NVR', lan_kind: 'nvr', url: '192.168.0.50' }, fields: { result_code: nvr ? 0 : 1 }, timestamp: Math.floor(Date.now()/1000) },
    { name: 'ping', tags: { pos_station: 'POS-1', lan_device: 'CAM-01', lan_kind: 'camera', url: '192.168.0.51' }, fields: { result_code: cam ? 0 : 1 }, timestamp: Math.floor(Date.now()/1000) },
  ]});
  let r = await send(lan(true, true));
  assert.equal(r.body.lan, 2); assert.equal(r.body.accepted, 3);
  const t0 = Date.now(); await runMonitor(db, t0);
  const c1 = (await db.prepare("SELECT changed_at FROM lan_state WHERE device='CAM-01'").first()).changed_at;
  await new Promise((x) => setTimeout(x, 5));
  await send(lan(true, false));                     // camera goes down
  await send(lan(true, false));                     // repeat: changed_at must not move again
  const row = await db.prepare("SELECT ok, changed_at, last_ok_at FROM lan_state WHERE device='CAM-01'").first();
  assert.equal(row.ok, 0); assert.ok(row.changed_at > c1); assert.ok(row.last_ok_at);
  assert.equal((await runMonitor(db, t0 + 5*MIN)).length, 0, 'LAN down never alerts');
  assert.deepEqual(Object.keys(await states()).sort(), ['kds/KDS-1', 'kds/KDS-2', 'pos/POS-1']);
});

test('LAN writes: unchanged device re-saved only after the keep-alive, changes saved at once, MAC in the same write', async () => {
  await reset();
  await db.prepare('DELETE FROM lan_state').run();
  const ping = (ok, mac = 'AA-BB-CC-DD-EE-01') => ({ metrics: [
    { name: 'ping', tags: { pos_station: 'POS-1', lan_device: 'CAM-09', lan_kind: 'camera', url: '192.168.0.59', lan_mac: mac }, fields: { result_code: ok ? 0 : 1 }, timestamp: Math.floor(Date.now()/1000) },
  ]});
  const row = () => db.prepare("SELECT ok, mac, last_seen_at, changed_at FROM lan_state WHERE device='CAM-09'").first();
  await send(ping(true));
  const a = await row();
  assert.equal(a.mac, 'AA-BB-CC-DD-EE-01'); assert.equal(a.ok, 1);
  await new Promise((x) => setTimeout(x, 5));
  await send(ping(true));                                           // same state, seconds later: no write
  assert.equal((await row()).last_seen_at, a.last_seen_at);
  const K = (CONFIG.LAN_KEEPALIVE_MIN + 1) * MIN;
  await db.prepare("UPDATE lan_state SET last_seen_at = last_seen_at - ?").bind(K).run();
  await send(ping(true));                                           // keep-alive due: written
  assert.ok((await row()).last_seen_at > a.last_seen_at - K);
  await send(ping(true, 'AA-BB-CC-DD-EE-02'));                      // new MAC: written at once
  assert.equal((await row()).mac, 'AA-BB-CC-DD-EE-02');
  await send(ping(false));                                          // goes down: written at once
  const d = await row();
  assert.equal(d.ok, 0); assert.ok(d.changed_at >= a.changed_at);
});

test('LAN seen-at: an unsaved device counts as seen while its POS reports', () => {
  const t = 1_000_000_000_000;
  const K = CONFIG.LAN_KEEPALIVE_MIN * MIN, T = CONFIG.HEARTBEAT_TIMEOUT_MIN * MIN;
  assert.equal(lanSeenAt({ last_seen_at: t }, t + K - MIN), t + K - MIN, 'skipped re-saves: POS time');
  assert.equal(lanSeenAt({ last_seen_at: t }, t + K + T + MIN), t, 'POS stopped listing it: own time (goes stale)');
  assert.equal(lanSeenAt({ last_seen_at: t }, t - MIN), t, 'POS older: own time');
  assert.equal(lanSeenAt({ last_seen_at: t }, undefined), t, 'no POS row: own time');
});

test('LAN alert: separate, confirmed after 5 min, one grouped push, recovery, closed outlet', async () => {
  await reset();
  await db.prepare('DELETE FROM lan_state').run();
  const lan = (nvr, cam1, cam2) => ({ metrics: [
    ...tg().metrics,
    ...[['NVR', 'nvr', nvr], ['CAM-01', 'camera', cam1], ['CAM-02', 'camera', cam2]].map(([d, k, ok]) =>
      ({ name: 'ping', tags: { pos_station: 'POS-1', lan_device: d, lan_kind: k, url: '192.168.0.5' }, fields: { result_code: ok ? 0 : 1 }, timestamp: Math.floor(Date.now()/1000) })),
  ]});
  await send(lan(true, true, true));
  const t0 = Date.now();
  assert.equal((await runLanMonitor(db, t0)).length, 0);
  await send(lan(true, false, false));
  assert.equal((await runLanMonitor(db, t0 + 2*MIN)).length, 0, 'blip: not confirmed yet');
  await db.prepare('UPDATE lan_state SET changed_at = changed_at - ?').bind(6*MIN).run();
  const a = await runLanMonitor(db, Date.now());
  assert.equal(a.length, 1); assert.equal(a[0].overall, 'LAN_DOWN');
  assert.match(a[0].texts.en.title, /LAN CAM-01, CAM-02 NOT RESPONDING/);
  assert.equal((await runLanMonitor(db, Date.now())).length, 0, 'no repeat');
  assert.equal((await runMonitor(db, Date.now())).length, 0, 'outlet status/alerts untouched');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM alerts').first()).n, 0);
  await send(lan(true, true, false));                       // CAM-01 back, CAM-02 still down
  const b = await runLanMonitor(db, Date.now());
  assert.equal(b.length, 1); assert.equal(b[0].overall, 'LAN_OK'); assert.match(b[0].texts.en.title, /CAM-01 BACK/);
  // closed outlet: a new failure does not alert, a recovery still does
  await db.prepare("UPDATE outlets SET operating_hours = ?, opening_time = '03:00', closing_time = '03:01'").bind(JSON.stringify(Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(d => [d, [['03:00','03:01']]])))).run();
  await send(lan(false, true, false));
  await db.prepare('UPDATE lan_state SET changed_at = changed_at - ?').bind(10*MIN).run();
  const c = await runLanMonitor(db, Date.now());
  const closedNow = !isOutletOpen((await db.prepare('SELECT * FROM outlets').first()), Date.now());
  if (closedNow) assert.equal(c.length, 0, 'closed: no new LAN alert');
  await send(lan(true, true, true));
  if (closedNow) assert.equal((await runLanMonitor(db, Date.now()))[0]?.overall, 'LAN_OK', 'closed: recovery allowed');
});

test('CCTV alert: cameras that drop together give one push, "ALL CCTV" when NVR + every camera is down', async () => {
  await reset();
  await db.prepare('DELETE FROM lan_state').run();
  const lan = (devs) => ({ metrics: [
    ...tg().metrics,
    ...devs.map(([d, k, ok]) =>
      ({ name: 'ping', tags: { pos_station: 'POS-1', lan_device: d, lan_kind: k, url: '192.168.0.5' }, fields: { result_code: ok ? 0 : 1 }, timestamp: Math.floor(Date.now()/1000) })),
  ]});
  const all = (nvr, c1, c2, kds) => lan([['NVR', 'nvr', nvr], ['CCTV Cashier', 'camera', c1], ['CCTV Dining', 'camera', c2], ['KDS-1', 'kds', kds]]);
  await send(all(true, true, true, true));
  await send(all(true, false, true, true));                 // one camera drops first
  await db.prepare("UPDATE lan_state SET changed_at = changed_at - ? WHERE device = 'CCTV Cashier'").bind(6*MIN).run();
  await send(all(true, false, false, true));                // a second camera dropped 2 min ago
  await db.prepare("UPDATE lan_state SET changed_at = changed_at - ? WHERE device = 'CCTV Dining'").bind(2*MIN).run();
  let a = await runLanMonitor(db, Date.now());
  assert.equal(a.length, 1, 'one push for both cameras');
  assert.match(a[0].texts.en.title, /LAN CCTV Cashier, CCTV Dining NOT RESPONDING/);
  assert.equal((await runLanMonitor(db, Date.now() + 10*MIN)).length, 0, 'no repeat');
  await send(all(true, true, true, true));                  // both cameras back: one "back" push naming them
  a = await runLanMonitor(db, Date.now());
  assert.equal(a.length, 1); assert.match(a[0].texts.en.title, /LAN CCTV Cashier, CCTV Dining BACK/);
  // power cut: NVR + both cameras + KDS drop; the NVR passes 5 min first and takes the cameras along.
  // A KDS still waits its full LAN_CONFIRM_MIN (CCTV grouping does not touch other devices).
  await send(all(false, false, false, false));
  await db.prepare("UPDATE lan_state SET changed_at = changed_at - ? WHERE device = 'NVR'").bind(6*MIN).run();
  await db.prepare("UPDATE lan_state SET changed_at = changed_at - ? WHERE device <> 'NVR'").bind(2*MIN).run();
  a = await runLanMonitor(db, Date.now());
  assert.equal(a.length, 1);
  assert.match(a[0].texts.en.title, /· ALL CCTV DOWN \(3 devices\)$/);
  assert.equal((await db.prepare("SELECT alerted FROM lan_state WHERE device = 'KDS-1'").first()).alerted, 0, 'KDS not confirmed yet');
  await send(all(true, true, true, true));
  a = await runLanMonitor(db, Date.now());
  assert.equal(a.length, 1); assert.match(a[0].texts.en.title, /ALL CCTV BACK \(3 devices\)$/);
  assert.match(a[0].texts.ms.title, /SEMUA CCTV PULIH/);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM alerts').first()).n, 0, 'outlet alerts untouched');
});

test('closed outlet: changed message (e.g. night outage turns into "app closed") sends no re-check alert until it opens', async () => {
  await reset();
  await send(tg()); await runMonitor(db, Date.now());
  await send(tg({ running: 0 }));
  const t0 = Date.now(); await runMonitor(db, t0);
  assert.equal((await runMonitor(db, t0 + 1.1*MIN)).length, 1);
  await db.prepare("UPDATE outlet_state SET alert_message = 'OLD WORDING'").run();
  const never = JSON.stringify(Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(d => [d, []])));
  await db.prepare('UPDATE outlets SET operating_hours = ?').bind(never).run();       // closed all day
  assert.equal((await runMonitor(db, t0 + 3*MIN)).length, 0, 'closed: no re-check alert');
  await db.prepare('UPDATE outlets SET operating_hours = ?').bind(ALLDAY).run();      // opens
  const a = await runMonitor(db, t0 + 4*MIN);
  assert.equal(a.length, 1); assert.match(a[0].message, /App closed/);
});

test('a station that reports in again recovers at once (no wait for the cron tick)', async () => {
  await reset();
  await send(tg()); await runMonitor(db, Date.now());
  await send(tg({ running: 0 }));
  const t0 = Date.now(); await runMonitor(db, t0); await runMonitor(db, t0 + 1.1*MIN);
  assert.equal((await states())['pos/POS-1'], 'confirmed');
  // still failing -> no extra monitor pass
  const pending = [];
  await send(tg({ running: 0 }), TOKEN, { waitUntil: (p) => pending.push(p) });
  assert.equal(pending.length, 0);
  // reports healthy -> the monitor runs straight from the heartbeat
  await send(tg(), TOKEN, { waitUntil: (p) => pending.push(p) });
  assert.equal(pending.length, 1);
  await Promise.all(pending);
  assert.equal((await states())['pos/POS-1'], 'normal');
});

// Opening hours that close `closeIn` minutes from now (opened 2 h ago), as MYT HH:MM
function hoursClosingIn(closeIn) {
  const nowMin = Math.floor((Date.now() + 8 * 60 * MIN) / MIN) % 1440;
  const hhmm = (m) => { m = (m + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
  return JSON.stringify(Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(d => [d, [[hhmm(nowMin - 120), hhmm(nowMin + closeIn)]]])));
}

test('POS switched off within 30 min of closing -> closed early, no alert; comes back -> normal, no alert', async () => {
  await reset();
  await db.prepare(`UPDATE outlets SET operating_hours = ? WHERE outlet_id='o-004'`).bind(hoursClosingIn(20)).run();
  await send(tg());
  const t0 = Date.now();
  assert.equal((await runMonitor(db, t0)).length, 0);
  const a = [...await runMonitor(db, t0 + 12*MIN), ...await runMonitor(db, t0 + 14*MIN)];
  assert.equal(a.length, 0);
  const s = await states();
  assert.equal(s['pos/POS-1'], 'closed_early');
  assert.equal((await db.prepare('SELECT count(*) n FROM downtime_log').first()).n, 0);
  // back on before closing -> normal again, still no alert
  await send(tg());
  assert.equal((await runMonitor(db, Date.now())).length, 0);
  assert.equal((await states())['pos/POS-1'], 'normal');
});

test('POS switched off more than 30 min before closing -> still down + alert', async () => {
  await reset();
  await db.prepare(`UPDATE outlets SET operating_hours = ? WHERE outlet_id='o-004'`).bind(hoursClosingIn(50)).run();
  await send(tg());
  const t0 = Date.now(); await runMonitor(db, t0);
  await runMonitor(db, t0 + 12*MIN);
  const a = await runMonitor(db, t0 + 14*MIN);
  assert.equal((await states())['pos/POS-1'], 'confirmed');
  assert.equal(a.length, 1);
});
