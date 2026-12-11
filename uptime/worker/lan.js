// Separate alert for LAN devices (CCTV NVR / cameras, printers, router ...), pinged by the POS agent.
//
// Kept apart from the outlet status on purpose: it never touches station_state, outlet_state, the alerts
// table or downtime_log, so POS/KDS/SOK/ODS alerts and the opening-hours rules behave exactly as before.
//   - A device must be down for LAN_CONFIRM_MIN minutes in a row before it alerts (filters cable/Wi-Fi blips).
//   - One push per outlet per pass, naming every newly-down device ("NVR, CAM-03").
//   - Closed outlet: no NEW alerts, but a device that came back still sends its "back" message.
//   - If the POS stops reporting, the devices are 'stale', not judged (the POS alert already covers that).
import { CONFIG, isOutletOpen } from './core.js';
import { LANGS, tr } from './push-i18n.js';

const MIN = 60 * 1000;
export const LAN_CONFIRM_MIN = CONFIG.LAN_CONFIRM_MIN;

const list = (names) => (names.length > 6 ? `${names.slice(0, 6).join(', ')} +${names.length - 6}` : names.join(', '));
const short = (name) => String(name || '').replace(/^US Pizza\s+/i, '');

// CCTV = the NVR + its cameras. Handled as one group per outlet (10/12, mip "alerts for cctv too, just like kds").
export const CCTV_KINDS = new Set(['nvr', 'camera']);
// A CCTV device that is already down this long rides along with a CCTV alert that is going out anyway, so cameras
// that drop together (switch/NVR/power cut) give ONE push, not one per minute as each passes LAN_CONFIRM_MIN.
export const CCTV_GROUP_MIN = 1;

// allCctv: { n } when EVERY CCTV device of the outlet is down/alerted -> one short "ALL CCTV DOWN" line
export function lanTexts(kind, outletName, names, lang, allCctv = null) {
  const T = (en, vars) => tr(lang, en, vars);
  const name = short(outletName) || T('Unknown Outlet');
  const what = list(names);
  if (allCctv) {
    // other LAN devices in the same push are listed after it ("ALL CCTV (12) + KDS-1")
    const n = allCctv.n;
    const extra = names.length ? ` + ${what}` : '';
    return kind === 'down'
      ? {
          title: T('📹 {name} · ALL CCTV DOWN ({n} devices)', { name, n }) + extra,
          body: T('{name}: NVR and all cameras not replying for {min} min. Check power, cable and network at the outlet.', { name, min: LAN_CONFIRM_MIN }),
        }
      : {
          title: T('✅ {name} · ALL CCTV BACK ({n} devices)', { name, n }) + extra,
          body: T('{name}: NVR and all cameras are replying again.', { name }),
        };
  }
  if (kind === 'down') {
    return {
      title: T('📹 {name} · LAN {what} NOT RESPONDING', { name, what }),
      body: T('{name}: no reply from {what} for {min} min. Check power, cable and network at the outlet.', { name, what, min: LAN_CONFIRM_MIN }),
    };
  }
  return {
    title: T('✅ {name} · LAN {what} BACK', { name, what }),
    body: T('{name}: {what} is replying again.', { name, what }),
  };
}

// When the device was last heard of. heartbeat.js skips re-saving an unchanged device until its last_seen_at is
// LAN_KEEPALIVE_MIN old, so its own last_seen_at can lag. Every report from its POS (by_station) still lands in
// station_state, so while the POS kept reporting within keep-alive + timeout of the device's last save, the device
// was in those reports too and counts as seen when the POS was. POS silent -> stale after HEARTBEAT_TIMEOUT_MIN as
// before; a device the POS stopped listing -> stale after at most LAN_KEEPALIVE_MIN + HEARTBEAT_TIMEOUT_MIN.
export function lanSeenAt(d, reporterSeen) {
  if (!d.last_seen_at || !reporterSeen) return d.last_seen_at;
  const window = (CONFIG.LAN_KEEPALIVE_MIN + CONFIG.HEARTBEAT_TIMEOUT_MIN) * MIN;
  return reporterSeen > d.last_seen_at && reporterSeen - d.last_seen_at <= window ? reporterSeen : d.last_seen_at;
}
export const stationKey = (outletId, byStation) => `${outletId}|${byStation}`;

// stationSeen: Map stationKey(outlet_id, 'channel|station') -> last_seen_at, from the monitor pass's station read
// (index.js). Left out: read here (one small station_state read).
export async function runLanMonitor(db, now = Date.now(), outletRows = null, stationSeen = null) {
  let rows;
  try {
    rows = (await db.prepare('SELECT * FROM lan_state').all()).results;
  } catch (err) {
    console.warn('lan monitor skipped:', err.message); // table not created yet
    return [];
  }
  if (!rows.length) return [];
  if (!stationSeen) {
    stationSeen = new Map();
    try {
      for (const s of (await db.prepare('SELECT outlet_id, channel, station, last_seen_at FROM station_state').all()).results)
        stationSeen.set(stationKey(s.outlet_id, `${s.channel}|${s.station}`), s.last_seen_at);
    } catch {}
  }
  for (const r of rows) r.last_seen_at = lanSeenAt(r, stationSeen.get(stationKey(r.outlet_id, r.by_station)));
  const outlets = new Map((outletRows || (await db.prepare('SELECT * FROM outlets').all()).results).map((o) => [o.outlet_id, o]));
  const byOutlet = new Map();
  for (const r of rows) (byOutlet.get(r.outlet_id) || byOutlet.set(r.outlet_id, []).get(r.outlet_id)).push(r);

  const stmts = [];
  const alerts = [];
  const set = (r, alerted) => stmts.push(db.prepare('UPDATE lan_state SET alerted = ? WHERE outlet_id = ? AND device = ?').bind(alerted, r.outlet_id, r.device));
  for (const [outletId, devs] of byOutlet) {
    const outlet = outlets.get(outletId);
    if (!outlet) continue;
    const open = isOutletOpen(outlet, now);
    const fresh = (r) => now - r.last_seen_at <= CONFIG.HEARTBEAT_TIMEOUT_MIN * MIN;
    const sort = (a, b) => a.device.localeCompare(b.device, undefined, { numeric: true });
    const newlyDown = devs.filter((r) => fresh(r) && !r.ok && !r.alerted && open && now - r.changed_at >= LAN_CONFIRM_MIN * MIN);
    // CCTV burst: if a CCTV alert goes out now, take along the other CCTV devices already down >= CCTV_GROUP_MIN
    if (newlyDown.some((r) => CCTV_KINDS.has(r.kind))) {
      for (const r of devs) {
        if (CCTV_KINDS.has(r.kind) && fresh(r) && !r.ok && !r.alerted && !newlyDown.includes(r) && now - r.changed_at >= CCTV_GROUP_MIN * MIN) newlyDown.push(r);
      }
    }
    newlyDown.sort(sort);
    const back = devs.filter((r) => fresh(r) && r.ok && r.alerted).sort(sort);
    const cctv = devs.filter((r) => CCTV_KINDS.has(r.kind));
    for (const r of newlyDown) set(r, 1);
    for (const r of back) set(r, 0);
    for (const [kind, group] of [['down', newlyDown], ['back', back]]) {
      if (!group.length) continue;
      // every CCTV device of the outlet in this push -> name them as one "ALL CCTV (n)" instead of 12 camera names
      const cctvIn = group.filter((r) => CCTV_KINDS.has(r.kind));
      const whole = cctv.length >= 2 && cctvIn.length === cctv.length;
      const others = group.filter((r) => !whole || !CCTV_KINDS.has(r.kind)).map((r) => r.device);
      const texts = Object.fromEntries(LANGS.map((l) => [l, lanTexts(kind, outlet.name, others, l, whole ? { n: cctv.length } : null)]));
      alerts.push({
        outlet,
        overall: kind === 'down' ? 'LAN_DOWN' : 'LAN_OK',
        message: texts.en.body,
        title: texts.en.title,
        texts,
        tag: `lan-${outletId}`, // its own notification slot: never replaces the POS alert on a phone
      });
    }
  }
  if (stmts.length) await db.batch(stmts);
  return alerts;
}
