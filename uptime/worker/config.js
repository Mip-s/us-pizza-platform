// Everything you might want to tweak, in one place. The rules that use these live in core.js / lan.js.
// Change a value, open a PR, merge: Workers Builds deploys it in about a minute.

// --- Timings ---------------------------------------------------------------
export const CONFIG = {
  HEARTBEAT_TIMEOUT_MIN: 11,
  // An Android device's App watch flow reports app running yes/no every ~1 min. When it has sent nothing for this
  // long while the device itself still reports (Heartbeat / ODS ping flows), its last 'app closed' is old news (the
  // watch flow stopped, e.g. after a failed request), so it no longer counts as app closed (KD SOK, 11/12/2026).
  APP_WATCH_STALE_MIN: 15,   // silence longer than this = suspected (2 missed 5-min heartbeats + margin)
  // Channels whose App watch 'app closed' (running = 0) is ignored for now: the station stays healthy and never shows
  // or alerts 'app closed'. It still goes DOWN when the device itself falls silent (HEARTBEAT_TIMEOUT_MIN).
  // 'kiosk' = SOK: its App watch flow kept sending a false 'app closed' then stopping (KD SOK 11, 12, 14/12/2026;
  // mip 14/12: "dont include sok app closed flow for now"). To use SOK app closed again, set this to [].
  APP_CLOSED_OFF: ['kiosk'],
  CONFIRM_AFTER_MIN: 1,        // suspected for this long = confirmed (filters restarts / blips)
  SYNC_EVERY_MIN: 5,           // refresh the Supabase metadata mirror this often
  TZ_OFFSET_MIN: 8 * 60,       // Malaysia & Singapore are both UTC+8, no DST
  CLOSED_EARLY_MIN: 30,        // a station that stops within this long before closing = 'closed early', not down
                               // (from 23/11-2/12 data: covers ~7 in 10 normal shutdowns, hid 1 real outage)
  LAN_CONFIRM_MIN: 5,          // a LAN device (CCTV, printer...) must be down this long before it alerts
  LAN_KEEPALIVE_MIN: 30,       // an UNCHANGED LAN device is re-saved at most this often (D1 free = 100k writes/day);
                               // changes are saved at once. Between saves the device counts as seen whenever its POS
                               // reports (lan.js lanSeenAt), so this no longer has to stay under HEARTBEAT_TIMEOUT_MIN.
                               // A device the POS stops listing goes 'stale' after at most this + HEARTBEAT_TIMEOUT_MIN.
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

// Singapore outlets are hidden for now: the switch HIDE_SINGAPORE now lives in shared/platform.js (one switch for
// uptime, the hub and every module). Uptime does not mirror them to D1 (no alerts, heartbeats refused) or show them.
export { HIDE_SINGAPORE } from '../../shared/platform.js';
