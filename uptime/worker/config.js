// Everything you might want to tweak, in one place. The rules that use these live in core.js / lan.js.
// Change a value, open a PR, merge: Workers Builds deploys it in about a minute.

// --- Timings ---------------------------------------------------------------
export const CONFIG = {
  HEARTBEAT_TIMEOUT_MIN: 11,   // silence longer than this = suspected (2 missed 5-min heartbeats + margin)
  CONFIRM_AFTER_MIN: 1,        // suspected for this long = confirmed (filters restarts / blips)
  SYNC_EVERY_MIN: 5,           // refresh the Supabase metadata mirror this often
  TZ_OFFSET_MIN: 8 * 60,       // Malaysia & Singapore are both UTC+8, no DST
  CLOSED_EARLY_MIN: 30,        // a station that stops within this long before closing = 'closed early', not down
                               // (from 23/11-2/12 data: covers ~7 in 10 normal shutdowns, hid 1 real outage)
  LAN_CONFIRM_MIN: 5,          // a LAN device (CCTV, printer...) must be down this long before it alerts
  LAN_KEEPALIVE_MIN: 4,        // an UNCHANGED LAN device is re-saved at most this often (D1 free = 100k writes/day);
                               // changes are saved at once. Keep well under HEARTBEAT_TIMEOUT_MIN.
};

// --- Temporarily switched off ---------------------------------------------
// LAN devices taken off monitoring for now, by outlet code (internal code). Their pings are dropped on arrival,
// so no reinstall is needed at the outlet. To monitor one again, remove it here (lan_devices.csv still lists it).
// - 004 SS15 AI-BOX: off since 4/12, no reply to ping or arp (mip 7/12: "remove the ai box from monitoring for now")
export const PAUSED_LAN = { '004': ['AI-BOX'] };

// Stations taken off monitoring for now, by outlet code: left in Supabase, not mirrored to D1, so they leave the
// dashboard and never alert. To monitor one again, remove it here.
// - 081 Kota Damansara KDS-3 (expedite tablet .105): not on the network (mip 7/12: "just for now, ignore it")
export const PAUSED_STATIONS = { '081': ['kds|KDS-3'] };

// Outlets taken off the uptime dashboard for now (mip 7/12: "filter out singapore for now"). Left monitored in
// Supabase for the other modules; here they are not mirrored to D1 (no alerts, heartbeats refused) and not shown.
// To bring them back, set HIDE_SINGAPORE to false.
export const HIDE_SINGAPORE = true;
