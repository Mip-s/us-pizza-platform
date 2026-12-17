// Pure helpers that turn /api/status data into what each outlet card shows (no React, no state).
import { CHANNEL_META, CHANNEL_ORDER } from './labels';

// Group channel status rows by outlet, then by channel (pos/kds/kiosk/ods)
export const groupByOutlet = (channelRows) => channelRows.reduce((acc, row) => {
  if (!acc[row.outlet_id]) acc[row.outlet_id] = {};
  if (!acc[row.outlet_id][row.channel]) acc[row.outlet_id][row.channel] = [];
  acc[row.outlet_id][row.channel].push(row);
  return acc;
}, {});


// KDS screens / SOK kiosks pinged by the POS (lan kind 'kds' / 'kiosk') share the one KDS / SOK card with the
// stations from the flows. A flow station that has data wins; a ping fills in stations that are unknown/stale
// and adds the ones with no flow.
export const withPings = (outletId, channel, rows, lan) => {
  const pings = (lan || []).filter((d) => d.kind === channel);
  if (!pings.length) return rows;
  const byName = new Map(rows.map((r) => [r.station, r]));
  for (const d of pings) {
    const cur = byName.get(d.device);
    if (cur && cur.status !== 'unknown' && cur.status !== 'stale') continue;
    byName.set(d.device, {
      outlet_id: outletId,
      channel,
      station: d.device,
      status: d.state === 'down' ? 'confirmed' : d.state === 'stale' || d.state === 'pos_offline' ? 'stale' : 'normal',
      pos_offline: d.state === 'pos_offline', // POS off/down: it does the pinging, so no data
      cause: d.state === 'down' ? 'ping' : null,
      last_seen_at: d.last_seen_at,
      last_ok_at: d.last_ok_at,
      ip: d.ip,
      mac: d.mac,
    });
  }
  return [...byName.values()];
};

export const getChannelSummaries = (channelsByOutlet, outletId, lan) => {
  const channels = { ...(channelsByOutlet[outletId] || {}) };
  for (const ch of ['kds', 'kiosk']) {
    const pinged = withPings(outletId, ch, channels[ch] || [], lan);
    if (pinged.length) channels[ch] = pinged;
  }
  // Only show channels this outlet actually has (e.g. most outlets have no SOK / ODS)
  return CHANNEL_ORDER.filter((key) => (channels[key] || []).length > 0).map((key) => {
    const stations = (channels[key] || []).slice().sort((a, b) => a.station.localeCompare(b.station));
    // Only 'confirmed' counts as down. 'suspected' is an internal grace
    // period before confirmation and is intentionally treated the same
    // as 'normal' here so it never surfaces in the UI or notifications.
    const closedCount = stations.filter((s) => s.status === 'confirmed' && s.cause === 'app_closed').length;
    // 'opened_late' = not switched on since the outlet opened (worker core.js isOpenedLate): own colour, not "down"
    const lateCount = stations.filter((s) => s.status === 'confirmed' && s.cause === 'opened_late').length;
    const confirmedCount = stations.filter((s) => s.status === 'confirmed').length - closedCount - lateCount;
    // 'unknown' = no heartbeat has ever reported this station (not monitored yet)
    const monitored = stations.filter((s) => s.status !== 'unknown').length;
    // 'stale' = checked by the POS, but the POS hasn't reported for a while (no recent data)
    const staleCount = stations.filter((s) => s.status === 'stale').length;
    // 'closed_early' = switched off shortly before closing time: not an issue, no alert
    const closedEarlyCount = stations.filter((s) => s.status === 'closed_early').length;
    return {
      key,
      label: CHANNEL_META[key].label,
      stations,
      downCount: confirmedCount,
      pingDownCount: stations.filter((s) => s.status === 'confirmed' && s.cause === 'ping').length, // KDS / SOK found down by ping: counted as a LAN device for the outlet banner
      closedCount, // device on, app closed -> staff must open it (not a breakdown)
      lateCount, // not switched on since opening time (outlet opened late)
      total: stations.length,
      monitored,
      staleCount,
      closedEarlyCount,
    };
  });
};

// Status is computed server-side (/api/status) from live station states:
// CRITICAL_DOWN | DEGRADED | HEALTHY | UNMONITORED (no heartbeat received yet).
// A healthy outlet with any LAN device (KDS etc.) down shows as DEGRADED (orange) so it isn't mistaken for all-green.
export const getEffectiveStatus = (outlet) => {
  const base = outlet.overall_status || 'UNMONITORED';
  if (base === 'HEALTHY' && (outlet.lan || []).some((d) => d.state === 'down')) return 'DEGRADED';
  return base;
};

// Outlet outside its opening hours right now (/api/status is_open, from Supabase hours). Shown as a grey "Closed" card
// and sorted to the end of the list.
export const isOutletClosed = (outlet) => outlet.is_open === false;

// Quiet outlet (17/12): nothing for anyone to do, so the list shows it as one short line instead of a full card.
// Closed outlets are always quiet (they show as closed even with a device left down, mip 9/12); open ones only when
// healthy with no device down, app closed, opened late, closed early or LAN device down.
export const isQuietOutlet = (outlet, summaries) => {
  if (isOutletClosed(outlet)) return true;
  if ((outlet.overall_status || 'UNMONITORED') !== 'HEALTHY') return false;
  if ((outlet.lan || []).some((d) => d.state === 'down')) return false;
  return summaries.every((c) => c.downCount === 0 && c.closedCount === 0 && c.lateCount === 0 && c.closedEarlyCount === 0);
};
