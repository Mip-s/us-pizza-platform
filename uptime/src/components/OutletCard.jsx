// One outlet card: status header, POS / KDS / SOK / ODS chips with their stations, LAN device chips,
// and the alert banner. Expanded chips / device rows are kept by the Dashboard so they survive refreshes.
import React from 'react';
import { t, locale } from '../i18n';
import { LAN_KIND_LABEL, LAN_KIND_ORDER, statusLabel, alertText } from '../lib/labels';
import { getChannelSummaries, getEffectiveStatus, isOutletClosed } from '../lib/outletStatus';

const getStatusColor = (status) => {
  switch (status) {
    case 'CRITICAL_DOWN':
      return 'outlet-card outlet-critical';
    case 'DEGRADED':
      return 'outlet-card outlet-degraded';
    case 'HEALTHY':
      return 'outlet-card outlet-healthy';
    default:
      return 'outlet-card outlet-unknown';
  }
};

const getStatusIcon = (status) => {
  switch (status) {
    case 'CRITICAL_DOWN':
      return '🚨';
    case 'DEGRADED':
      return '⚠️';
    case 'HEALTHY':
      return '✅';
    default:
      return 'ℹ️';
  }
};

// Opening time of a closed outlet, in Malaysia time (outlets are UTC+8): "10:30 AM", or "Mon 10:30 AM" when it
// isn't today.
const TZ = 'Asia/Kuala_Lumpur';
const opensLabel = (at) => {
  const d = new Date(at);
  const day = (x) => x.toLocaleDateString('en-CA', { timeZone: TZ });
  const time = d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit', timeZone: TZ });
  return day(d) === day(new Date()) ? time : `${d.toLocaleDateString(locale(), { weekday: 'short', timeZone: TZ })} ${time}`;
};

// compact (17/12): healthy and closed outlets show as one short line (name, status, a dot per device type); tapping it
// opens the full card, which then has a "show less" button (onToggleCompact). Problem outlets always get the full card.
export default function OutletCard({ outlet, channelsByOutlet, expandedChannels, toggleChannel, openDevices, toggleDevice, compact = false, onToggleCompact }) {
  // "seen" = the last time the device itself answered (last_ok_at), not the last time the POS checked it.
  const seenLabel = (okAt) => {
    if (!okAt) return t('never seen');
    const d = new Date(okAt);
    const time = d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(locale()) : d.toLocaleString(locale());
    return t('seen {time}', { time });
  };
  // Dropdown under a LAN device row: the IP the POS reached it at now (it can change: devices are found by MAC) and its MAC.
  const deviceDetails = (key, d) =>
    openDevices.has(key) && (
      <div className="device-details">
        <span>{t('IP address')}: <b>{d.ip || '-'}</b></span>
        {d.mac && <span>MAC: <b>{d.mac}</b></span>}
      </div>
    );
  const channelSummaries = getChannelSummaries(channelsByOutlet, outlet.outlet_id, outlet.lan);
  const totalDown = channelSummaries.reduce((sum, c) => sum + c.downCount - c.pingDownCount, 0);
  const effectiveStatus = getEffectiveStatus(outlet);
  const lanDownN = (outlet.lan || []).filter((d) => d.state === 'down').length; // includes pinged KDS
  const baseHealthy = (outlet.overall_status || 'UNMONITORED') === 'HEALTHY';
  const allOperational = baseHealthy && totalDown === 0 && lanDownN === 0;
  // Closed early (switched off shortly before closing): show it on the whole card in blue, not as a green
  // "HEALTHY" card with one small blue dot. Status filters and counts are unchanged (it still counts as healthy).
  const earlyStations = channelSummaries.flatMap((c) => c.stations.filter((s) => s.status === 'closed_early'));
  const closedEarly = allOperational && earlyStations.length > 0;
  const earlyAt = earlyStations.length ? Math.max(...earlyStations.map((s) => s.last_ok_at || s.last_seen_at || 0)) : 0;
  // Outlet closed now (opening hours in Supabase): the card shows as closed (grey, "Closed · opens 10:30 AM", no
  // "n down" badge or down banner), even if a device was left down; the device dots keep their real colours
  // (mip 9/12). Display only: alerts are unchanged; closed outlets sort to the end of the list (Dashboard).
  const isClosed = isOutletClosed(outlet);
  const closedText = outlet.opens_at ? t('Closed · opens {time}', { time: opensLabel(outlet.opens_at) }) : t('Closed');
  // Opened late (mip 16/12): devices not switched on since opening time and nothing else wrong -> purple card
  // "OPENED LATE" instead of a red down card. Status filters and counts are unchanged (it still counts as critical).
  const lateN = channelSummaries.reduce((sum, c) => sum + c.lateCount, 0);
  const closedN = channelSummaries.reduce((sum, c) => sum + c.closedCount, 0);
  const openedLate = !isClosed && lateN > 0 && totalDown === 0 && closedN === 0;
  const cardClass = isClosed ? 'outlet-card outlet-closed' : closedEarly ? 'outlet-card outlet-early' : openedLate ? 'outlet-card outlet-late' : getStatusColor(effectiveStatus);

  const earlyBanner = (
    <div className="alert-message alert-early">
      <p>
        🌙{' '}
        {t('Closed early: {systems} switched off at {time}, shortly before closing time.', {
          systems: earlyStations.map((s) => s.station).join(', '),
          time: earlyAt ? new Date(earlyAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '—',
        })}
      </p>
    </div>
  );

  // Closed outlet whose devices were switched off shortly before closing: the one-line row (17/12) has no room for the
  // blue banner, so the status line itself says "Closed early 1:45 AM · opens 10:00 AM" with the 🌙 (mip 18/12).
  const earlyTime = earlyAt ? new Date(earlyAt).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit', timeZone: TZ }) : '';
  const closedEarlyText = outlet.opens_at
    ? t('Closed early {early} · opens {time}', { early: earlyTime, time: opensLabel(outlet.opens_at) })
    : t('Closed early {early}', { early: earlyTime });
  const closedAfterEarly = isClosed && earlyStations.length > 0;
  const statusText = closedAfterEarly ? closedEarlyText : isClosed ? closedText : closedEarly ? t('CLOSED EARLY') : openedLate ? t('OPENED LATE') : statusLabel(effectiveStatus);
  const statusIcon = closedAfterEarly ? '🌙' : isClosed ? '💤' : closedEarly ? '🌙' : openedLate ? '🕒' : getStatusIcon(effectiveStatus);

  if (compact) {
    // One dot per device type (POS, KDS, CCTV...), same colours as the full card's chips
    const dots = [
      ...channelSummaries.map((c) => ({
        key: c.key,
        label: t(c.label),
        cls: c.downCount > 0 || c.closedCount > 0 ? 'channel-down' : c.lateCount > 0 ? 'channel-late' : c.closedEarlyCount > 0 ? 'channel-early' : c.monitored === 0 || c.staleCount === c.monitored ? 'channel-unknown' : 'channel-ok',
      })),
      ...LAN_KIND_ORDER.filter((k) => (outlet.lan || []).some((d) => (LAN_KIND_LABEL[d.kind] ? d.kind : 'other') === k)).map((kind) => {
        const lan = outlet.lan.filter((d) => (LAN_KIND_LABEL[d.kind] ? d.kind : 'other') === kind);
        const stale = lan.filter((d) => d.state === 'stale' || d.state === 'pos_offline').length;
        return { key: `lan-${kind}`, label: t(LAN_KIND_LABEL[kind]), cls: lan.some((d) => d.state === 'down') ? 'channel-down' : stale === lan.length ? 'channel-unknown' : 'channel-ok' };
      }),
    ];
    return (
      <button type="button" className={`${cardClass} outlet-compact${closedAfterEarly ? ' closed-after-early' : ''}`} onClick={onToggleCompact} aria-expanded="false" title={t('Show details')}>
        <span className="outlet-icon">{statusIcon}</span>
        <span className="compact-main">
          <span className="compact-name">{outlet.outlet_name || t('Unknown Outlet')}</span>
          <span className="outlet-status"><span className="status-pulse" /> {statusText}</span>
        </span>
        <span className="compact-dots">
          {dots.map((d) => (
            <span key={d.key} className={`compact-dot ${d.cls}`} title={d.label}>
              <span className="channel-dot" />
              <span className="compact-dot-label">{d.label}</span>
            </span>
          ))}
        </span>
        <span className="channel-caret" aria-hidden="true">▼</span>
      </button>
    );
  }

  return (
  <div
    className={cardClass}
  >
    {/* Header */}
    <div className="outlet-header">
      <div>
        <div className="outlet-title">
          <span className="outlet-icon">{statusIcon}</span>
          <h3>{outlet.outlet_name || t('Unknown Outlet')}</h3>
        </div>
        <div className="outlet-status">
          <span className="status-pulse" /> {statusText}
        </div>
      </div>
      {onToggleCompact && (
        <button type="button" className="compact-less" onClick={onToggleCompact} aria-expanded="true">
          ▲ {t('Show less')}
        </button>
      )}
      {!isClosed && (outlet.active_downtime_count || 0) > 0 && (
        <div className="downtime-badge">
          {t('{n} down', { n: outlet.active_downtime_count })}
        </div>
      )}
    </div>

    {/* Channel Breakdown: POS / KDS / SOK / ODS */}
    <div className="channel-grid">
      {channelSummaries.map((channel) => {
        const hasIssue = channel.downCount > 0 || channel.closedCount > 0 || channel.lateCount > 0;
        const lateOnly = channel.lateCount > 0 && channel.downCount === 0 && channel.closedCount === 0;
        const isEmpty = channel.total === 0;
        const notMonitored = !isEmpty && channel.monitored === 0;
        const noRecentData = !isEmpty && !notMonitored && !hasIssue && channel.staleCount === channel.monitored;
        const closedEarly = !isEmpty && !notMonitored && !hasIssue && !noRecentData && channel.closedEarlyCount > 0;
        const expandKey = `${outlet.outlet_id}:${channel.key}`;
        const isExpanded = expandedChannels.has(expandKey);
        return (
          <div key={channel.key} className="channel-block">
            <button
              type="button"
              className={`channel-chip ${
                isEmpty || notMonitored || noRecentData ? 'channel-unknown' : lateOnly ? 'channel-late' : hasIssue ? 'channel-down' : closedEarly ? 'channel-early' : 'channel-ok'
              }`}
              onClick={() => !isEmpty && toggleChannel(outlet.outlet_id, channel.key)}
              disabled={isEmpty}
            >
              <span className="channel-dot" />
              <span className="channel-label">{t(channel.label)}</span>
              <span className="channel-meta">
                {isEmpty
                  ? t('n/a')
                  : notMonitored
                  ? t('not monitored')
                  : hasIssue
                  ? channel.downCount > 0
                    ? t('{n}/{total} down', { n: channel.downCount, total: channel.total })
                    : channel.closedCount > 0
                    ? t('{n}/{total} app closed', { n: channel.closedCount, total: channel.total })
                    : t('{n}/{total} not on yet', { n: channel.lateCount, total: channel.total })
                  : noRecentData
                  ? t('no recent data')
                  : closedEarly
                  ? t('{n}/{total} closed early', { n: channel.closedEarlyCount, total: channel.total })
                  : t('{n}/{total} ok', { n: channel.total - channel.staleCount, total: channel.total })}
              </span>
              {!isEmpty && <span className="channel-caret">{isExpanded ? '▲' : '▼'}</span>}
            </button>
            {isExpanded && !isEmpty && (
              <div className="station-list">
                {channel.stations.map((s) => {
                  // 'suspected' is an internal grace period before
                  // confirmation - treat it visually the same as
                  // 'normal' so it never shows as an issue.
                  const isClosed = s.status === 'confirmed' && s.cause === 'app_closed';
                  const isLate = s.status === 'confirmed' && s.cause === 'opened_late'; // not switched on since opening
                  const isDown = s.status === 'confirmed' && !isClosed && !isLate;
                  const isUnknown = s.status === 'unknown' || s.status === 'stale';
                  const isEarly = s.status === 'closed_early'; // switched off shortly before closing
                  const devKey = `${outlet.outlet_id}:${channel.key}:${s.station}`;
                  const isDevice = !!s.ip; // KDS screen pinged by the POS: has an IP to show
                  return (
                    <React.Fragment key={s.station}>
                      <div
                        className={`station-row${isDevice ? ' device-row' : ''}`}
                        onClick={isDevice ? () => toggleDevice(devKey) : undefined}
                      >
                        <span className={`station-dot ${isDown ? 'station-down' : isClosed ? 'station-closed' : isLate ? 'station-late' : isEarly ? 'station-early' : isUnknown ? 'station-unknown' : 'station-ok'}`} />
                        <span className="station-name">{s.station}</span>
                        <span className="station-status">
                          {isDown ? t('down') : isClosed ? t('app closed · contact staff') : isLate ? t('not on yet · opened late') : isEarly ? t('closed early') : s.pos_offline ? t('no data · POS offline') : s.status === 'stale' ? t('no recent data') : isUnknown ? t('not monitored') : t('normal')}
                          {s.app_watch_silent && !isDown && <small className="station-seen"> · {t('app watch not reporting')}</small>}
                          {s.last_seen_at && <small className="station-seen"> · {seenLabel(s.last_ok_at)}</small>}
                        </span>
                        {isDevice && <span className="device-caret">{openDevices.has(devKey) ? '▲' : '▼'}</span>}
                      </div>
                      {isDevice && deviceDetails(devKey, s)}
                    </React.Fragment>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      {/* LAN devices (CCTV, printers, router) pinged by the POS: shown here only, they never change the outlet status or send alerts */}
      {LAN_KIND_ORDER.filter((k) => (outlet.lan || []).some((d) => (LAN_KIND_LABEL[d.kind] ? d.kind : 'other') === k)).map((kind) => {
        const lan = outlet.lan.filter((d) => (LAN_KIND_LABEL[d.kind] ? d.kind : 'other') === kind);
        const downN = lan.filter((d) => d.state === 'down').length;
        // 'pos_offline' = the POS (which pings these) is off or down: no data, grey, not counted as down (mip 10/12)
        const posOffline = lan.every((d) => d.state === 'pos_offline');
        const staleN = lan.filter((d) => d.state === 'stale' || d.state === 'pos_offline').length;
        const expandKey = `${outlet.outlet_id}:lan-${kind}`;
        const isExpanded = expandedChannels.has(expandKey);
        return (
          <div key={kind} className="channel-block">
            <button
              type="button"
              className={`channel-chip ${downN > 0 ? 'channel-down' : staleN === lan.length ? 'channel-unknown' : 'channel-ok'}`}
              onClick={() => toggleChannel(outlet.outlet_id, `lan-${kind}`)}
            >
              <span className="channel-dot" />
              <span className="channel-label">{t(LAN_KIND_LABEL[kind])}</span>
              <span className="channel-meta">
                {downN > 0
                  ? t('{n}/{total} down', { n: downN, total: lan.length })
                  : posOffline
                  ? t('no data · POS offline')
                  : staleN === lan.length
                  ? t('no recent data')
                  : t('{n}/{total} ok', { n: lan.length - staleN, total: lan.length })}
              </span>
              <span className="channel-caret">{isExpanded ? '▲' : '▼'}</span>
            </button>
            {isExpanded && (
              <div className="station-list">
                {lan.map((d) => {
                  const devKey = `${outlet.outlet_id}:lan:${d.device}`;
                  return (
                    <React.Fragment key={d.device}>
                      <div className="station-row device-row" onClick={() => toggleDevice(devKey)}>
                        <span className={`station-dot ${d.state === 'down' ? 'station-down' : d.state === 'stale' || d.state === 'pos_offline' ? 'station-unknown' : 'station-ok'}`} />
                        <span className="station-name">{d.device}</span>
                        <span className="station-status">
                          {d.state === 'down' ? t('no reply') : d.state === 'pos_offline' ? t('no data · POS offline') : d.state === 'stale' ? t('no recent data') : t('normal')}
                          <small className="station-seen"> · {seenLabel(d.last_ok_at)}</small>
                        </span>
                        <span className="device-caret">{openDevices.has(devKey) ? '▲' : '▼'}</span>
                      </div>
                      {deviceDetails(devKey, d)}
                    </React.Fragment>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>

    {/* Alert Message: green "all operational" banner takes priority once every channel is healthy */}
    {/* Closed outlet: "Closed · opens …" shows only under the name, no second banner (mip 10/12);
        closed early stays visible after closing time (mip 9/12) */}
    {isClosed ? (
      earlyStations.length > 0 && earlyBanner
    ) : closedEarly ? (
      earlyBanner
    ) : allOperational ? (
      <div className="alert-message alert-success">
        <p>✅ {outlet.outlet_name ? t('All systems at {name} are operational', { name: outlet.outlet_name }) : t('All systems at this outlet are operational')}</p>
      </div>
    ) : effectiveStatus === 'HEALTHY' && totalDown === 0 && lanDownN > 0 ? (
      <div className="alert-message">
        <p>⚠️ {t('Main systems are running, but {n} LAN device(s) are not responding', { n: lanDownN })}</p>
      </div>
    ) : (
      outlet.alert_message && (
        <div className="alert-message">
          <p>{alertText(outlet.alert_message)}</p>
        </div>
      )
    )}

    {/* Last Alert Time */}
    {outlet.last_alert_time && (
      <div className="last-update">
        <span>{t('Last alert')}</span>{new Date(outlet.last_alert_time).toLocaleString(locale())}
      </div>
    )}
  </div>
  );
}
