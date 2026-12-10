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

export function lanTexts(kind, outletName, names, lang) {
  const T = (en, vars) => tr(lang, en, vars);
  const name = short(outletName) || T('Unknown Outlet');
  const what = list(names);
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

export async function runLanMonitor(db, now = Date.now(), outletRows = null) {
  let rows;
  try {
    rows = (await db.prepare('SELECT * FROM lan_state').all()).results;
  } catch (err) {
    console.warn('lan monitor skipped:', err.message); // table not created yet
    return [];
  }
  if (!rows.length) return [];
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
    const newlyDown = devs.filter((r) => fresh(r) && !r.ok && !r.alerted && open && now - r.changed_at >= LAN_CONFIRM_MIN * MIN).sort(sort);
    const back = devs.filter((r) => fresh(r) && r.ok && r.alerted).sort(sort);
    for (const r of newlyDown) set(r, 1);
    for (const r of back) set(r, 0);
    for (const [kind, group] of [['down', newlyDown], ['back', back]]) {
      if (!group.length) continue;
      const names = group.map((r) => r.device);
      const texts = Object.fromEntries(LANGS.map((l) => [l, lanTexts(kind, outlet.name, names, l)]));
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
