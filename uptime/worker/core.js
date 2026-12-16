// Monitoring rules for the US Pizza POS Uptime Monitor: opening hours, station status (normal / suspected /
// confirmed / closed early), outlet roll-up, alert wording and the every-minute monitoring pass.
// Numbers and on/off switches live in ./config.js; this file is the logic only.

import { CONFIG, PAUSED_LAN, PAUSED_STATIONS, HIDE_SINGAPORE } from './config.js';
export { CONFIG, PAUSED_LAN, PAUSED_STATIONS, HIDE_SINGAPORE }; // re-exported so older imports from core.js keep working

import { LANGS, tr } from './push-i18n.js';

const MIN = 60 * 1000;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// Channels: pos = POS terminal, kds = kitchen display, kiosk = self-order kiosk (SOK),
// ods = order display screen (TV)
export const CHANNELS = ['pos', 'kds', 'kiosk', 'ods'];
export const CHANNEL_LABEL = { pos: 'POS', kds: 'KDS', kiosk: 'SOK', ods: 'ODS' };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

// ---------------------------------------------------------------------------
// Opening hours (port of public.is_outlet_open)
//  - per-day ranges, a close time <= open time runs past midnight,
//  - multiple ranges per day = split shift (e.g. Friday prayer break).
// ---------------------------------------------------------------------------
// Closing time (ms timestamp) of the opening session the outlet is in at `now`:
//   null     = closed at `now`
//   Infinity = no hours set (treated as always open)
// Per-day hours { mon: [['10:30', '02:00']], ... } or null (no hours set). D1 keeps operating_hours as a JSON
// string; Supabase (read by /api/status) returns it as an object: accept both.
function outletHours(outlet) {
  let hours = null;
  try {
    const raw = outlet.operating_hours;
    hours = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
  } catch {
    hours = null;
  }
  if (!hours) {
    if (!outlet.opening_time || !outlet.closing_time) return null;
    const range = [[String(outlet.opening_time).slice(0, 5), String(outlet.closing_time).slice(0, 5)]];
    hours = Object.fromEntries(DAYS.map((d) => [d, range]));
  }
  return hours;
}

export function sessionClose(outlet, now = Date.now()) {
  const hours = outletHours(outlet);
  if (!hours) return Infinity;

  const off = CONFIG.TZ_OFFSET_MIN * MIN;
  const local = new Date(now + off);
  const nowMin = local.getUTCHours() * 60 + local.getUTCMinutes();
  const today = DAYS[local.getUTCDay()];
  const yday = DAYS[(local.getUTCDay() + 6) % 7];
  const dayStart = Math.floor((now + off) / (1440 * MIN)) * 1440 * MIN - off; // local midnight today, as UTC ms

  for (const [o, c] of hours[today] || []) {
    const open = toMinutes(o);
    const close = toMinutes(c);
    if (close === open) return Infinity; // open round the clock (e.g. 00:00-00:00): no closing time
    if (close > open) {
      if (nowMin >= open && nowMin < close) return dayStart + close * MIN;
    } else if (nowMin >= open) {
      return dayStart + (close + 1440) * MIN; // opened today, runs past midnight
    }
  }
  for (const [o, c] of hours[yday] || []) {
    const open = toMinutes(o);
    const close = toMinutes(c);
    if (close <= open && nowMin < close) return dayStart + close * MIN; // yesterday's overnight spill
  }
  return null;
}

export function isOutletOpen(outlet, now = Date.now()) {
  return sessionClose(outlet, now) !== null;
}

// When a closed outlet opens next (ms timestamp), or null if it has no hours / never opens in the coming week.
// Used by the dashboard's grey "Closed · opens 10:30 AM" card.
export function nextOpen(outlet, now = Date.now()) {
  const hours = outletHours(outlet);
  if (!hours) return null;
  const off = CONFIG.TZ_OFFSET_MIN * MIN;
  const local = new Date(now + off);
  const dayStart = Math.floor((now + off) / (1440 * MIN)) * 1440 * MIN - off;
  let best = null;
  for (let d = 0; d <= 7; d++) {
    for (const [o] of hours[DAYS[(local.getUTCDay() + d) % 7]] || []) {
      const at = dayStart + (d * 1440 + toMinutes(o)) * MIN;
      if (at > now && (best === null || at < best)) best = at;
    }
  }
  return best;
}

// 'Closed early': the station's last good report was within CLOSED_EARLY_MIN before the closing time of the
// session we are still in (staff switched it off a bit before closing). Not a breakdown: no down state, no alert.
// A station that is still silent in the NEXT session (e.g. not switched on next morning) is judged as usual.
export function isClosedEarly(outlet, s, now = Date.now()) {
  const last = s.last_ok_at || s.last_seen_at;
  if (!last) return false;
  const close = sessionClose(outlet, now);
  if (close === null || close === Infinity || sessionClose(outlet, last) !== close) return false;
  return close - last <= CONFIG.CLOSED_EARLY_MIN * MIN;
}

// Opening time (ms timestamp) of the session the outlet is in at `now`; null when closed or no hours set.
export function sessionOpen(outlet, now = Date.now()) {
  const close = sessionClose(outlet, now);
  if (close === null || close === Infinity) return null;
  // step back 15 min at a time, then 1 min at a time, until the outlet was closed (pure maths, no D1)
  let t = now;
  for (let i = 0; i < 4 * 24 * 2 && sessionClose(outlet, t - 15 * MIN) === close; i++) t -= 15 * MIN;
  for (let i = 0; i < 15 && sessionClose(outlet, t - MIN) === close; i++) t -= MIN;
  return Math.floor(t / MIN) * MIN;
}

// 'Opened late' (mip 16/12): the outlet is open, but a device with its own agent (POS / KDS / SOK) has not reported
// at all since this session opened, AND it was last seen at a normal switch-off (after closing time, or within
// CLOSED_EARLY_MIN before closing = closed early). So it simply has not been switched on yet: the outlet opened late.
// A device that went silent mid-session (a real outage carried over from the night before) is still 'down'.
// Worked out from times only (no extra D1 column or write), so it costs nothing per minute.
export function isOpenedLate(outlet, s, now = Date.now()) {
  if (!outlet || isPinged(s)) return false;
  const last = s.last_seen_at;
  if (!last || now - last <= CONFIG.HEARTBEAT_TIMEOUT_MIN * MIN) return false; // still reporting
  const close = sessionClose(outlet, now);
  if (close === null || close === Infinity) return false; // closed now, or no hours set
  const prev = sessionClose(outlet, last);
  if (prev === close) return false; // it was up earlier in THIS session -> a normal down
  if (prev === null) return true; // last seen while the outlet was closed (switched off at closing)
  if (prev === Infinity) return false;
  return prev - last <= CONFIG.CLOSED_EARLY_MIN * MIN; // switched off shortly before closing (closed early)
}

// ---------------------------------------------------------------------------
// Severity (port of public.get_channel_severity)
// ---------------------------------------------------------------------------
export function channelSeverity(channel, idleMinutes) {
  // pos/kds stop orders being made; kiosk/ods (TV) are inconveniences
  const chan = channel;
  if (idleMinutes >= 60) return ['kiosk', 'ods'].includes(chan) ? 'high' : 'critical';
  if (idleMinutes >= 30) return ['pos', 'kds'].includes(chan) ? 'critical' : 'medium';
  if (idleMinutes >= 20) return ['pos', 'kds'].includes(chan) ? 'high' : 'medium';
  return 'medium';
}

// ---------------------------------------------------------------------------
// Outlet rollup (port of public.evaluate_outlet_overall_status)
// Only stations that are actually monitored (status != 'unknown') count.
// ---------------------------------------------------------------------------
function groupByChannel(stations) {
  const byChan = {};
  for (const s of stations) {
    if (s.status === 'unknown') continue;
    (byChan[s.channel] ||= { total: 0, confirmed: 0, closed: 0, late: 0 });
    byChan[s.channel].total += 1;
    if (s.status === 'confirmed') {
      byChan[s.channel].confirmed += 1;
      if (s.cause === 'app_closed') byChan[s.channel].closed += 1;
      if (s.cause === 'opened_late') byChan[s.channel].late += 1;
    }
  }
  return byChan;
}

// ---------------------------------------------------------------------------
// Push notification title: the systems that are down come FIRST, so they are the
// first thing seen on a lock screen (push notifications can't use bold text).
//   🚨 POS DOWN · US Pizza Kota Damansara
//   ⚠️ KDS-2 · ODS DOWN · MFM Kota Damansara
//   🚨 ALL SYSTEMS DOWN · US Pizza Kota Damansara          (every monitored category down)
//   🚨 ALL SYSTEMS DOWN (NO SIGNAL) · US Pizza Kota Damansara (POS stopped reporting: power / internet)
//   ✅ BACK ONLINE · US Pizza Kota Damansara
// A fully-down channel is named by its category (POS, KDS);
// a partly-down one lists the actual stations (KDS-2).
// ---------------------------------------------------------------------------
const STATION_LABEL = {};

// Why a confirmed station is not healthy (set per pass by runMonitor / status.js):
//  'app_closed' = the device is on and still reporting, but its app is not running
//                 (Telegraf says procstat running = 0) -> staff must open the app again
//  'down'       = the device itself stopped reporting / is unreachable (broke, power, network)
//  'opened_late' = not switched on since the outlet opened, after a normal switch-off (isOpenedLate; needs `outlet`)
// Only devices with their own agent can be 'app_closed' / 'opened_late'; a pinged ODS is just up or down.
export function stationCause(s, now = Date.now(), outlet = null) {
  const fresh = s.last_seen_at && now - s.last_seen_at <= CONFIG.HEARTBEAT_TIMEOUT_MIN * MIN;
  if (fresh && s.reported_ok === 0 && !isPinged(s)) return 'app_closed';
  return isOpenedLate(outlet, s, now) ? 'opened_late' : 'down';
}

// The device reports (alive) but its 'app running = 0' is old: no app report for APP_WATCH_STALE_MIN.
// heartbeat.js keeps the time of the last real app report in detail.app_at; plain alive / ping posts carry it over.
// Rows from before app_at existed: stale when the last post had no 'running' field at all (Android alive/ping
// flows), while a Windows POS sends procstat in every batch, so its 'running' is always current.
export function appWatchStale(s, now = Date.now()) {
  if (s.reported_ok !== 0 || isPinged(s)) return false;
  let d = {};
  try {
    d = JSON.parse(s.detail || '{}') || {};
  } catch {}
  if (Number(d.app_at) > 0) return now - Number(d.app_at) > CONFIG.APP_WATCH_STALE_MIN * MIN;
  return d.running == null;
}

// 'app closed' from a channel switched off in CONFIG.APP_CLOSED_OFF (SOK for now): treated as healthy.
export function appClosedIgnored(s) {
  return s.reported_ok === 0 && !isPinged(s) && (CONFIG.APP_CLOSED_OFF || []).includes(s.channel);
}

function namedSystems(stations, pick) {
  const parts = [];
  for (const chan of CHANNELS) {
    const monitored = stations.filter((s) => s.channel === chan && s.status !== 'unknown');
    const hit = monitored.filter(pick);
    if (hit.length === 0) continue;
    if (hit.length === monitored.length) parts.push(CHANNEL_LABEL[chan] || chan.toUpperCase());
    else parts.push(...hit.map((s) => STATION_LABEL[s.station] || s.station).sort());
  }
  return parts;
}
const isClosed = (s) => s.status === 'confirmed' && s.cause === 'app_closed';
const isLate = (s) => s.status === 'confirmed' && s.cause === 'opened_late';
export const downSystems = (stations) => namedSystems(stations, (s) => s.status === 'confirmed' && s.cause !== 'app_closed' && s.cause !== 'opened_late');
export const closedSystems = (stations) => namedSystems(stations, isClosed);
export const lateSystems = (stations) => namedSystems(stations, isLate);

// Systems that came back in this monitoring pass (recovered = Set of "channel|station").
// Named like downSystems: the whole category if all of it recovered, else the stations.
export function recoveredSystems(stations, recovered) {
  if (!recovered || recovered.size === 0) return [];
  const parts = [];
  for (const chan of CHANNELS) {
    const monitored = stations.filter((s) => s.channel === chan && s.status !== 'unknown');
    const back = monitored.filter((s) => recovered.has(`${s.channel}|${s.station}`));
    if (back.length === 0) continue;
    if (back.length === monitored.length) parts.push(CHANNEL_LABEL[chan] || chan.toUpperCase());
    else parts.push(...back.map((s) => STATION_LABEL[s.station] || s.station).sort());
  }
  return parts;
}

// Devices that run their own agent (POS / KDS / SOK) — as opposed to a pinged ODS
const AGENT_CHANNELS = new Set(['pos', 'kds', 'kiosk']);

// lang: the recipient's language (push-i18n.js); 'en' gives the English text shown above.
export function pushTitle(outletName, overall, stations, now = Date.now(), recovered = null, lang = 'en') {
  const T = (en, vars) => tr(lang, en, vars);
  const names = (list) => list.map((p) => T(p)).join(' · '); // device names stay
  const status = T(String(overall).replace('_', ' '));
  // Outlet name FIRST (without the "US Pizza" prefix) so it is not cut off on a lock screen
  const name = (outletName || T('Unknown Outlet')).replace(/^US Pizza\s+/i, '');
  if (overall === 'HEALTHY') return T('✅ {name} · BACK ONLINE', { name });

  const late = lateSystems(stations);
  const lateTail = late.length ? ` · ${T('🕒 {what} NOT ON YET', { what: names(late) })}` : '';
  // Only 'opened late' (nothing broken, devices just not switched on since opening): say so, not DOWN / NO SIGNAL
  if (late.length && !downSystems(stations).length && !closedSystems(stations).length && !recoveredSystems(stations, recovered).length) {
    return T('🕒 {name} · OPENED LATE · {what} NOT ON YET', { name, what: names(late) });
  }

  // Outlet went silent: every device with an agent stopped reporting at all
  // -> likely power / internet loss, nothing at the outlet is visible.
  const agents = stations.filter((s) => AGENT_CHANNELS.has(s.channel) && s.status !== 'unknown');
  const silent = agents.length > 0 && agents.some((s) => s.channel === 'pos') && !agents.some(isLate) && agents.every(
    (s) => s.status === 'confirmed' && s.last_seen_at && now - s.last_seen_at > CONFIG.HEARTBEAT_TIMEOUT_MIN * MIN
  );
  if (silent) return T('🚨 {name} · ALL SYSTEMS DOWN (NO SIGNAL)', { name });

  // Something came back but the outlet is not fully healthy yet:
  //   ✅ POS BACK UP · ⚠️ KDS-1 STILL DOWN · US Pizza Kota Damansara
  const back = recoveredSystems(stations, recovered);
  if (back.length) {
    const still = downSystems(stations);
    const stillClosed = closedSystems(stations);
    const icon = overall === 'CRITICAL_DOWN' ? '🚨' : '⚠️';
    if (!still.length && stillClosed.length) {
      return T('✅ {name} · {back} BACK UP · {icon} {closed} APP CLOSED', { back: names(back), icon, closed: names(stillClosed), name }) + lateTail;
    }
    if (!still.length && late.length) return T('✅ {name} · {back} BACK UP', { back: names(back), name }) + lateTail;
    return (still.length
      ? T('✅ {name} · {back} BACK UP · {icon} {still} STILL DOWN', { back: names(back), icon, still: names(still), name })
      : T('✅ {name} · {back} BACK UP · {icon} {status}', { back: names(back), icon, status, name })) + lateTail;
  }

  // Every monitored category is completely down
  const monitoredChans = [...new Set(stations.filter((s) => s.status !== 'unknown').map((s) => s.channel))];
  const allDown = monitoredChans.length >= 2 && monitoredChans.every((c) =>
    stations.filter((s) => s.channel === c && s.status !== 'unknown').every((s) => s.status === 'confirmed' && s.cause !== 'app_closed' && s.cause !== 'opened_late')
  );
  if (allDown) return T('🚨 {name} · ALL SYSTEMS DOWN', { name });

  const down = downSystems(stations);
  const closed = closedSystems(stations);
  const icon = overall === 'CRITICAL_DOWN' ? '🚨' : '⚠️';
  // App closed (device is on): tell the staff to open it, rather than calling it a breakdown
  if (closed.length && down.length) return T('{icon} {name} · {what} DOWN · {closed} APP CLOSED', { icon, what: names(down), closed: names(closed), name }) + lateTail;
  if (closed.length) return T('{icon} {name} · {what} APP CLOSED', { icon, what: names(closed), name }) + lateTail;
  return (down.length ? T('{icon} {name} · {what} DOWN', { icon, what: names(down), name }) : `${icon} ${name} · ${status}`) + lateTail;
}

export function evaluateOverall(stations) {
  const byChan = groupByChannel(stations);
  const chans = Object.keys(byChan);
  if (chans.length === 0) return 'UNMONITORED';
  const pos = byChan.pos;
  const fullyDown = chans.filter((c) => byChan[c].total > 0 && byChan[c].confirmed === byChan[c].total).length;
  if ((pos && pos.total > 0 && pos.confirmed === pos.total) || fullyDown >= 2) return 'CRITICAL_DOWN';
  if (chans.some((c) => byChan[c].confirmed > 0)) return 'DEGRADED';
  return 'HEALTHY';
}

// ---------------------------------------------------------------------------
// Alert text (port of public.compose_outlet_alert)
// ---------------------------------------------------------------------------
// lang: the recipient's language for push (push-i18n.js). The stored/dashboard text is always 'en'
// (the dashboard translates it for display), so the English wording must not change.
export function composeAlert(outletName, overall, stations, recovered = null, lang = 'en') {
  const T = (en, vars) => tr(lang, en, vars);
  const name = outletName || T('Unknown Outlet');
  const back = recoveredSystems(stations, recovered).map((p) => T(p));
  const backText = back.length && overall !== 'HEALTHY' ? T('✅ {systems} back online. ', { systems: back.join(', ') }) : '';
  const byChan = groupByChannel(stations);
  const fully = [];
  const partially = [];
  let posFullyDown = false;
  for (const chan of CHANNELS) {
    const c = byChan[chan];
    if (!c || c.confirmed === 0) continue;
    const downN = c.confirmed - c.closed - c.late; // app-closed / opened-late stations are reported separately below
    if (downN === 0) continue;
    const label = `${T(CHANNEL_LABEL[chan] || chan.toUpperCase())} (${downN}/${c.total})`;
    if (downN === c.total) {
      fully.push(label);
      if (chan === 'pos') posFullyDown = true;
    } else {
      partially.push(label);
    }
  }
  const closed = closedSystems(stations).map((p) => T(p));
  const closedText = closed.length ? ` ${T('📴 App closed (device is on): {systems}. Please contact the outlet staff to open it.', { systems: closed.join(', ') })}` : '';
  const late = lateSystems(stations).map((p) => T(p));
  const lateText = late.length ? ` ${T('🕒 Opened late: {systems} not switched on since opening time.', { systems: late.join(', ') })}` : '';
  switch (overall) {
    case 'CRITICAL_DOWN':
      if (fully.length === 0 && !closed.length && late.length) {
        // Nothing is broken: the POS has just not been switched on since opening time (mip 16/12)
        return backText + T('🕒 OPENED LATE: {name} has not opened yet -- {systems} not switched on since opening time.', { name, systems: late.join(', ') });
      }
      if (fully.length === 0 && closed.length) {
        // Nothing is broken: the POS app is just closed (device on)
        const posClosed = stations.some((x) => x.channel === 'pos' && isClosed(x));
        return backText + (posClosed
          ? T('🚨 CRITICAL: {name} cannot take any orders -- the POS app is closed.', { name })
          : T('🚨 CRITICAL: {name} has apps closed on several channels.', { name })) + closedText + lateText;
      }
      return backText + (posFullyDown
        ? T('🚨 CRITICAL OUTAGE: {name} cannot take any orders -- POS is completely down ({systems}). Dispatch immediately to restore service.', { name, systems: fully.join(', ') })
        : T('🚨 CRITICAL OUTAGE: {name} has multiple channels completely down: {systems}. Dispatch immediately to restore service.', { name, systems: fully.join(', ') })) + closedText + lateText;
    case 'DEGRADED':
      return backText + T('⚠️ DEGRADED SERVICE: {name} is operating at reduced capacity.', { name }) +
        (fully.length ? ` ${T(back.length ? 'Still fully down' : 'Fully down')}: ${fully.join(', ')}.` : '') +
        (partially.length ? ` ${T(back.length ? 'Still partially down' : 'Partially down')}: ${partially.join(', ')}.` : '') +
        closedText + lateText;
    case 'HEALTHY':
      return T('✅ RESOLVED: {name} has recovered to normal operations. All channels online.', { name });
    default:
      return T('INFO: {name} status is {status}', { name, status: lang === 'en' ? overall || 'unknown' : T(String(overall || 'UNMONITORED').replace('_', ' ')) });
  }
}

// ---------------------------------------------------------------------------
// Heartbeat parsing (Telegraf JSON output, batch or single metric)
//
// Expected Telegraf tags:
//   global:  channel ("pos" | "kds" | "kiosk", default "pos") + station ("KDS-1"),
//            or the older pos_station ("POS-1") for a POS agent.
//            Every POS / KDS / SOK runs its own agent and reports ITSELF with these tags.
//   ping:    peer_channel ("ods") + peer_station ("ODS-1") — only for devices that can't run
//            an agent (the ODS TV), pinged by the POS it is connected to.
// Metrics used:
//   procstat_lookup.running  -> POS app running (>0)
//   ping.result_code / percent_packet_loss -> peer device reachable
//   anything else            -> just proves the reporting device is alive
// Returns a Map key "channel|station" -> { channel, station, ok|null, ts, detail }
// ---------------------------------------------------------------------------
export function parseTelegraf(body) {
  const metrics = Array.isArray(body) ? body : Array.isArray(body?.metrics) ? body.metrics : body ? [body] : [];
  const out = new Map();
  // Merge every reading about the same station in this batch:
  //  - ts   = newest reading of any kind (proves it is alive)
  //  - ok   = from the newest reading that actually says ok / not ok.
  //    A plain "alive" signal (ok === null) never overwrites a real result,
  //    even if it is timestamped later (e.g. pings finish ~2 s after procstat).
  const put = (channel, station, ok, ts, detail) => {
    const key = `${channel}|${station}`;
    const cur = out.get(key) || { channel, station, ok: null, okTs: -1, ts: 0, detail: {} };
    cur.ts = Math.max(cur.ts, ts);
    if (ok !== null && ts >= cur.okTs) {
      cur.ok = ok;
      cur.okTs = ts;
    }
    cur.detail = { ...cur.detail, ...detail };
    out.set(key, cur);
  };

  for (const m of metrics) {
    if (!m || typeof m !== 'object') continue;
    const tags = m.tags || {};
    const fields = m.fields || {};
    // Telegraf json timestamps default to seconds
    const tsRaw = Number(m.timestamp) || 0;
    const ts = tsRaw > 1e12 ? tsRaw : tsRaw * 1000;
    // The device that sent this metric (its own agent)
    const selfChannel = tags.channel || 'pos';
    const selfStation = tags.station || tags.pos_station || 'POS-1';

    if (m.name === 'procstat_lookup') {
      put(selfChannel, selfStation, Number(fields.running) > 0 ? 1 : 0, ts, { running: fields.running, host: tags.host });
    } else if (m.name === 'ping' && tags.peer_channel && tags.peer_station) {
      const ok = Number(fields.result_code) === 0 && Number(fields.percent_packet_loss ?? 100) < 100;
      put(tags.peer_channel, tags.peer_station, ok ? 1 : 0, ts, {
        via: 'ping',
        by: `${selfChannel}|${selfStation}`, // which device pinged (several may ping the same ODS)
        url: tags.url,
        result_code: fields.result_code,
        loss: fields.percent_packet_loss,
      });
      put(selfChannel, selfStation, null, ts, { host: tags.host }); // the pinging device is alive
    } else {
      put(selfChannel, selfStation, null, ts, { host: tags.host, metric: m.name });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// LAN devices (CCTV NVR / cameras, printers, router ...) pinged by the POS agent.
// Telegraf tags on a "ping" metric: lan_device ("NVR", "CAM-01"), lan_kind ("nvr"), url (the IP).
// Dashboard-only: never touches station_state, outlet status or alerts.
// -> [{ device, kind, ip, ok, ts, by }]  (newest reading per device)
// ---------------------------------------------------------------------------
const LAN_KINDS = new Set(['kds', 'kiosk', 'nvr', 'camera', 'printer', 'card_reader', 'speaker', 'router', 'switch', 'ap', 'display', 'other']);
export function parseLanPings(body) {
  const metrics = Array.isArray(body) ? body : Array.isArray(body?.metrics) ? body.metrics : body ? [body] : [];
  const out = new Map();
  for (const m of metrics) {
    if (!m || typeof m !== 'object' || m.name !== 'ping') continue;
    const tags = m.tags || {};
    let device = String(tags.lan_device || '').trim().slice(0, 40);
    if (!device) continue;
    const fields = m.fields || {};
    const tsRaw = Number(m.timestamp) || 0;
    const ts = tsRaw > 1e12 ? tsRaw : tsRaw * 1000;
    let kind = LAN_KINDS.has(tags.lan_kind) ? tags.lan_kind : 'other';
    // Older installs report a pinged SOK as "SOK" / kind 'other' (Tanjung Tokong, operations #43): treat it as the
    // SOK-1 kiosk so it fills the SOK card without reinstalling the POS agent.
    if (kind === 'other' && /^SOK(-\d+)?$/i.test(device)) {
      kind = 'kiosk';
      device = /^SOK$/i.test(device) ? 'SOK-1' : device.toUpperCase();
    }
    // switches are not monitored (mip 26/11): ignore reports from installs that still ping them,
    // except a switch listed on purpose in an Android LAN check (KD SW01, mip 4/12)
    if (kind === 'switch' && tags.src !== 'lanbatch') continue;
    const ok = Number(fields.result_code) === 0 && Number(fields.percent_packet_loss ?? 0) < 100 ? 1 : 0;
    const cur = out.get(device);
    if (cur && cur.ts > ts) continue;
    out.set(device, {
      device,
      kind,
      ip: String(tags.url || '').slice(0, 64),
      // MAC the POS found the device by (lan.ps1 tag lan_mac); shown in the device's dropdown
      mac: /^[0-9a-f]{2}([-:][0-9a-f]{2}){5}$/i.test(String(tags.lan_mac || '').trim())
        ? String(tags.lan_mac).trim().toUpperCase().replace(/:/g, '-')
        : null,
      ok,
      ts,
      by: `${tags.channel || 'pos'}|${tags.station || tags.pos_station || 'POS-1'}`,
    });
  }
  return [...out.values()].slice(0, 100);
}

// ---------------------------------------------------------------------------
// Several devices may ping the same ODS (e.g. the POS and the SOK). "Online wins": the ODS is up if ANY of them
// got a reply within the last HEARTBEAT_TIMEOUT_MIN; it is down only when every device still reporting fails.
// (A device that stopped reporting drops out after the timeout, so it can't keep the ODS green.)
// reporters: { "pos|POS-1": { ok: 1, ts } , ... } from the previous state; by/ok/ts = this report.
// -> { ok, reporters }
// ---------------------------------------------------------------------------
export function combinePings(reporters, by, ok, ts, now = ts) {
  const keep = {};
  for (const [k, v] of Object.entries(reporters || {})) {
    if (v && now - v.ts <= CONFIG.HEARTBEAT_TIMEOUT_MIN * MIN) keep[k] = v;
  }
  keep[by || 'unknown'] = { ok: ok ? 1 : 0, ts };
  return { ok: Object.values(keep).some((v) => v.ok) ? 1 : 0, reporters: keep };
}

// ---------------------------------------------------------------------------
// One monitoring pass (run by the cron Worker every minute)
// Returns list of { outlet, overall, message } for outlets whose alert changed.
// ---------------------------------------------------------------------------
// A station whose status comes from another device's ping (not its own agent).
// Only the parser's via:'ping' counts: a stray ping-shaped report (e.g. a setup test) must not
// turn an agent device into a pinged one, or it would be skipped once stale and never go down.
function isPinged(s) {
  try {
    const d = JSON.parse(s.detail || '{}');
    return d.via === 'ping';
  } catch {
    return false;
  }
}

// outlets: optional, the outlets rows already read this tick (index.js shares one read with the LAN monitor)
// stationSeen: optional Map, filled with each station's last_seen_at (lan.js stationKey) for the LAN pass
export async function runMonitor(db, now = Date.now(), outlets = null, stationSeen = null) {
  outlets ||= (await db.prepare('SELECT * FROM outlets').all()).results;
  const rows = (
    await db
      .prepare(
        `SELECT s.outlet_id, s.channel, s.station,
                st.reported_ok, st.last_seen_at, st.last_ok_at, st.detail,
                COALESCE(st.status, 'unknown') AS status, st.suspected_since, st.downtime_id
           FROM stations s
           LEFT JOIN station_state st
             ON st.outlet_id = s.outlet_id AND st.channel = s.channel AND st.station = s.station`
      )
      .all()
  ).results;

  const byOutlet = new Map(outlets.map((o) => [o.outlet_id, { outlet: o, stations: [] }]));
  for (const r of rows) byOutlet.get(r.outlet_id)?.stations.push(r);
  if (stationSeen) for (const r of rows) if (r.last_seen_at) stationSeen.set(`${r.outlet_id}|${r.channel}|${r.station}`, r.last_seen_at);

  const stmts = [];
  const changedOutlets = new Set();
  const recoveredBy = new Map(); // outlet_id -> Set("channel|station") that came back this pass
  const timeout = CONFIG.HEARTBEAT_TIMEOUT_MIN * MIN;

  for (const { outlet, stations } of byOutlet.values()) {
    // Closed outlet: no NEW problems (no suspected/confirmed, no down alerts),
    // but a station that is healthy again may still recover (clears old outages).
    const open = isOutletOpen(outlet, now);

    for (const s of stations) {
      if (!s.last_seen_at) continue; // never reported -> not monitored ('unknown')

      const fresh = now - s.last_seen_at <= timeout;
      s.cause = stationCause(s, now, outlet);
      // Pinged devices (ODS) are only judged while the device pinging them still reports, 
      // devices with their own agent (POS / KDS / SOK) go down when they fall silent.
      if (!fresh && isPinged(s)) continue;
      // 'app closed' from an App watch flow that has since gone silent is not trusted (appWatchStale),
      // and 'app closed' from a channel in CONFIG.APP_CLOSED_OFF is ignored (appClosedIgnored)
      const healthy = fresh && (s.reported_ok !== 0 || appClosedIgnored(s) || appWatchStale(s, now));
      const set = (fields) => {
        const keys = Object.keys(fields);
        stmts.push(
          db
            .prepare(
              `UPDATE station_state SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ?
                WHERE outlet_id = ? AND channel = ? AND station = ?`
            )
            .bind(...keys.map((k) => fields[k]), now, s.outlet_id, s.channel, s.station)
        );
      };

      if (healthy) {
        if (s.status === 'confirmed') {
          if (!recoveredBy.has(outlet.outlet_id)) recoveredBy.set(outlet.outlet_id, new Set());
          recoveredBy.get(outlet.outlet_id).add(`${s.channel}|${s.station}`);
          if (s.downtime_id) {
            stmts.push(db.prepare('UPDATE downtime_log SET ended_at = ? WHERE id = ?').bind(now, s.downtime_id));
          }
          changedOutlets.add(outlet.outlet_id);
        }
        if (s.status !== 'normal') {
          set({ status: 'normal', suspected_since: null, downtime_id: null });
          s.status = 'normal';
        }
      } else if (!open) {
        continue; // closed: not healthy, but don't raise or escalate anything
      } else if (s.status !== 'confirmed' && isClosedEarly(outlet, s, now)) {
        // switched off shortly before closing: 'closed early' instead of suspected/down (no alert)
        if (s.status !== 'closed_early') {
          set({ status: 'closed_early', suspected_since: null });
          s.status = 'closed_early';
        }
      } else if (s.status === 'normal' || s.status === 'unknown' || s.status === 'closed_early') {
        set({ status: 'suspected', suspected_since: now });
        s.status = 'suspected';
      } else if (s.status === 'suspected' && now - s.suspected_since >= CONFIG.CONFIRM_AFTER_MIN * MIN) {
        // Opened late: the outage starts at opening time, not at last night's switch-off (closed hours aren't downtime)
        const opened = s.cause === 'opened_late' ? sessionOpen(outlet, now) : null;
        const since = opened || s.last_ok_at || s.last_seen_at || s.suspected_since;
        const idle = (now - since) / MIN;
        const log = await db
          .prepare(
            `INSERT INTO downtime_log (outlet_id, channel, station, started_at, severity, idle_minutes)
             VALUES (?, ?, ?, ?, ?, ?) RETURNING id`
          )
          .bind(s.outlet_id, s.channel, s.station, since, channelSeverity(s.channel, idle), Math.round(idle * 10) / 10)
          .first();
        set({ status: 'confirmed', downtime_id: log.id });
        s.status = 'confirmed';
        changedOutlets.add(outlet.outlet_id);
      }
    }
  }
  if (stmts.length) await db.batch(stmts);

  // Roll up changed outlets and write alerts (port of recalc_and_alert_outlet)
  // Also re-check outlets that still have a confirmed station but did not change this pass: if the message
  // built from the CURRENT state differs from the stored one (new wording after a deploy, or a cause that
  // changed, e.g. app closed -> device silent), send a fresh alert. Unchanged text = no repeat.
  const stripBack = (m) => (m || '').replace(/^✅ .+? back online\. /, ''); // "back online" prefix belongs to one alert only
  const recheck = new Set();
  for (const { outlet, stations } of byOutlet.values()) {
    // Closed outlet: no fresh re-check alerts either (e.g. a night-time outage whose cause turns into 'app closed'
    // when the device is switched on before opening). The re-check runs once the outlet opens.
    if (!changedOutlets.has(outlet.outlet_id) && isOutletOpen(outlet, now) && stations.some((s) => s.status === 'confirmed')) recheck.add(outlet.outlet_id);
  }
  // Stored alert text, read only for the outlets looked at below (primary-key lookups, not the whole table each minute)
  const need = [...changedOutlets, ...recheck];
  const stored = new Map();
  for (let i = 0; i < need.length; i += 50) {
    const ids = need.slice(i, i + 50);
    const rows = (
      await db.prepare(`SELECT outlet_id, alert_message FROM outlet_state WHERE outlet_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()
    ).results;
    for (const r of rows) stored.set(r.outlet_id, r.alert_message);
  }
  const alerts = [];
  for (const outletId of [...changedOutlets, ...recheck]) {
    const { outlet, stations } = byOutlet.get(outletId);
    const overall = evaluateOverall(stations);
    const recovered = recoveredBy.get(outletId);
    const message = composeAlert(outlet.name, overall, stations, recovered);
    if (recheck.has(outletId) ? stripBack(stored.get(outletId)) === message : stored.get(outletId) === message) continue;
    await db.batch([
      db
        .prepare(
          `INSERT INTO outlet_state (outlet_id, overall_status, alert_message, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (outlet_id) DO UPDATE SET overall_status = excluded.overall_status,
             alert_message = excluded.alert_message, updated_at = excluded.updated_at`
        )
        .bind(outletId, overall, message, now),
      db
        .prepare('INSERT INTO alerts (outlet_id, overall_status, message, created_at) VALUES (?, ?, ?, ?)')
        .bind(outletId, overall, message, now),
    ]);
    const alert = await db.prepare('SELECT id FROM alerts WHERE outlet_id = ? ORDER BY id DESC LIMIT 1').bind(outletId).first();
    // Push text in every language; push.js picks each recipient's (hub language setting)
    const texts = Object.fromEntries(
      LANGS.map((l) => [l, { title: pushTitle(outlet.name, overall, stations, now, recovered, l), body: composeAlert(outlet.name, overall, stations, recovered, l) }])
    );
    alerts.push({ id: alert.id, outlet, overall, message, title: texts.en.title, texts });
  }
  return alerts;
}

// Paused stations / LAN devices (config.js PAUSED_STATIONS, PAUSED_LAN).
export function dropPausedStations(outlets, stations) {
  const codeOf = new Map(outlets.map((o) => [o.outlet_id, o.code]));
  return stations.filter((s) => !(PAUSED_STATIONS[codeOf.get(s.outlet_id)] || []).includes(`${s.channel}|${s.station}`));
}
const PAUSED_NAMES = new Set(Object.values(PAUSED_LAN).flat());

export function mayHavePausedLan(pings) {
  return pings.some((p) => PAUSED_NAMES.has(p.device));
}

export function dropPausedLan(code, pings) {
  const paused = PAUSED_LAN[code];
  return paused ? pings.filter((p) => !paused.includes(p.device)) : pings;
}

// Outlets hidden everywhere for now (shared/platform.js HIDE_SINGAPORE).
export { isHiddenOutlet } from '../../shared/platform.js';
