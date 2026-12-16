// Display labels and the translation of alert texts written by the worker.
import { t } from '../i18n';

// Channel metadata: maps raw DB channel values to display labels/order
// ODS = order display screen (TV)
export const CHANNEL_META = {
  pos: { label: 'POS', order: 1 },
  kds: { label: 'KDS', order: 2 },
  kiosk: { label: 'SOK', order: 3 },
  ods: { label: 'ODS', order: 4 },
};
export const CHANNEL_ORDER = ['pos', 'kds', 'kiosk', 'ods'];
// Devices pinged from the POS (lan_state.kind): one chip per type, shown after POS/KDS/SOK/ODS
export const LAN_KIND_LABEL = { kds: 'KDS', kiosk: 'SOK', nvr: 'NVR', camera: 'CCTV', printer: 'Printers', card_reader: 'Card readers', speaker: 'Speakers', router: 'Router', switch: 'Switch', ap: 'Wi-Fi', display: 'Displays', other: 'Other devices' };
export const LAN_KIND_ORDER = ['nvr', 'camera', 'printer', 'card_reader', 'speaker', 'router', 'switch', 'ap', 'display', 'other'];

// Status names as shown (English keys for t())
export const STATUS_LABELS = { CRITICAL_DOWN: 'CRITICAL DOWN', DEGRADED: 'DEGRADED', HEALTHY: 'HEALTHY', UNMONITORED: 'UNMONITORED' };
export const statusLabel = (s) => (STATUS_LABELS[s] ? t(STATUS_LABELS[s]) : String(s || '').replace('_', ' '));

// Alert texts are written in English by worker/core.js (composeAlert); translate them for display.
export function alertText(msg) {
  if (!msg) return msg;
  let s = String(msg);
  let prefix = '';
  let m = s.match(/^✅ (.+?) back online\. (.*)$/s);
  if (m) {
    prefix = `${t('✅ {systems} back online.', { systems: m[1] })} `;
    s = m[2];
  }
  // Opened-late sentence appended last by composeAlert
  let lateSuffix = '';
  const ml = s.match(/^(.*?) ?🕒 Opened late: (.+) not switched on since opening time\.$/s);
  if (ml && ml[1]) {
    s = ml[1];
    lateSuffix = ` ${t('🕒 Opened late: {systems} not switched on since opening time.', { systems: ml[2] })}`;
  }
  // App-closed sentence appended by composeAlert
  const mc = s.match(/^(.*?) ?📴 App closed \(device is on\): (.+)\. Please contact the outlet staff to open it\.$/s);
  let suffix = '';
  if (mc) {
    s = mc[1];
    suffix = ` ${t('📴 App closed (device is on): {systems}. Please contact the outlet staff to open it.', { systems: mc[2] })}`;
  }
  const rules = [
    [/^🕒 OPENED LATE: (.+) has not opened yet -- (.+) not switched on since opening time\.$/s,
      (x) => t('🕒 OPENED LATE: {name} has not opened yet -- {systems} not switched on since opening time.', { name: x[1], systems: x[2] })],
    [/^🚨 CRITICAL: (.+) cannot take any orders -- the POS app is closed\.$/s,
      (x) => t('🚨 CRITICAL: {name} cannot take any orders -- the POS app is closed.', { name: x[1] })],
    [/^🚨 CRITICAL: (.+) has apps closed on several channels\.$/s,
      (x) => t('🚨 CRITICAL: {name} has apps closed on several channels.', { name: x[1] })],
    [/^🚨 CRITICAL OUTAGE: (.+) cannot take any orders -- POS is completely down \((.+)\)\. Dispatch immediately to restore service\.$/s,
      (x) => t('🚨 CRITICAL OUTAGE: {name} cannot take any orders — POS is completely down ({systems}). Dispatch immediately to restore service.', { name: x[1], systems: x[2] })],
    [/^🚨 CRITICAL OUTAGE: (.+) has multiple channels completely down: (.+)\. Dispatch immediately to restore service\.$/s,
      (x) => t('🚨 CRITICAL OUTAGE: {name} has multiple channels completely down: {systems}. Dispatch immediately to restore service.', { name: x[1], systems: x[2] })],
    [/^✅ RESOLVED: (.+) has recovered to normal operations\. All channels online\.$/s,
      (x) => t('✅ RESOLVED: {name} has recovered to normal operations. All channels online.', { name: x[1] })],
    [/^INFO: (.+) status is (.+)$/s, (x) => t('INFO: {name} status is {status}', { name: x[1], status: statusLabel(x[2]) })],
  ];
  for (const [re, fn] of rules) {
    m = s.match(re);
    if (m) return prefix + fn(m) + suffix + lateSuffix;
  }
  m = s.match(/^⚠️ DEGRADED SERVICE: (.+?) is operating at reduced capacity\.(.*)$/s);
  if (m) {
    const rest = m[2].replace(/ (Still fully down|Fully down|Still partially down|Partially down): (.+?)\.(?= |$)/g, (_, what, list) => ` ${t(what)}: ${list}.`);
    return prefix + t('⚠️ DEGRADED SERVICE: {name} is operating at reduced capacity.', { name: m[1] }) + rest + suffix + lateSuffix;
  }
  return prefix + s + suffix + lateSuffix;
}

// Role display labels
export const ROLE_LABELS = {
  operations_team: 'Operations Team',
  area_manager: 'Area Manager',
  outlet_manager: 'Outlet Manager',
};
