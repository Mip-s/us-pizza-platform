// The signed-in page: header, summary cards, search / filters / sort, toasts and the outlet cards.
// Data comes from hooks/useStatus; each card is components/OutletCard.
import React, { useState } from 'react';
import { t } from '../i18n';
import AccountMenu, { BackLink } from '../AccountMenu';
import { IN_HUB, hubHome } from '../lib/env';
import { CHANNEL_META, CHANNEL_ORDER, ROLE_LABELS, statusLabel } from '../lib/labels';
import { groupByOutlet, getEffectiveStatus, isOutletClosed, getChannelSummaries, isQuietOutlet } from '../lib/outletStatus';
import useStatus from '../hooks/useStatus';
import { useSticky, useValidPicks, anyFilter, clearLinkParams } from '../sticky';
import usePush from '../hooks/usePush';
import useUpdateCheck from '../hooks/useUpdateCheck';
import usePullToRefresh, { PULL_THRESHOLD } from '../hooks/usePullToRefresh';
import LangSelect, { saveLanguage } from './LangSelect';
import Toast from './Toast';
import OutletCard from './OutletCard';

export default function Dashboard({ session, profile, onLogout }) {
  const { outlets, channelRows, toasts, dismissToast, loading, statusError, fetchStatus, savedAt } = useStatus(session?.user?.id);
  const [expandedChannels, setExpandedChannels] = useState(() => new Set());
  const [openDevices, setOpenDevices] = useState(() => new Set()); // LAN device rows showing their IP / MAC
  const toggleDevice = (key) =>
    setOpenDevices((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  // Sort + Region -> Outlet -> Device filters (6/11). Region, outlet and sort are remembered on this device (9/12);
  // the status and device filters ("show what's down") are not. A link's ?q= (hub, push alert) starts from the plain
  // view so a remembered filter can't hide the outlet it points at.
  // ?outlet=<outlet_id> (hub, push alerts since 9/12) picks that exact outlet; ?q= (older links) searches.
  const linkOverrides = () => {
    const p = new URLSearchParams(window.location.search);
    // Only link values here: status/device ("show what's down") aren't remembered and default below. Passing them
    // here made every visit count as a link, so remembered region/outlet/sort never came back (fixed 9/12).
    const o = { q: p.get('q') || '' };
    if (p.get('outlet')) o.outlet = p.get('outlet');
    return o;
  };
  const [uf, setUf] = useSticky(
    'uptime',
    { sortKey: 'status', sortDir: 'asc', region: '', outlet: '' },
    linkOverrides()
  );
  const setter = (k) => (v) => setUf((p) => ({ ...p, [k]: typeof v === 'function' ? v(p[k]) : v }));
  const { status: filterStatus = 'ALL', sortKey, sortDir, region: fRegion, outlet: fOutlet, device: fDevice = '', q: searchQuery = '' } = uf;
  const setFilterStatus = setter('status');
  const setSortKey = setter('sortKey');
  const setSortDir = setter('sortDir');
  const setFRegion = setter('region');
  const setFOutlet = setter('outlet');
  const setFDevice = setter('device');
  const setSearchQuery = setter('q');
  // Region / outlet / device / sort sit behind one Filters button (17/12); the status buttons stay visible
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Quiet outlets (healthy or closed) opened from their one-line row into a full card (17/12)
  const [openQuiet, setOpenQuiet] = useState(() => new Set());
  const toggleQuiet = (id) =>
    setOpenQuiet((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const [refreshing, setRefreshing] = useState(false);
  const push = usePush(session);
  const { updateReady, checkForUpdate } = useUpdateCheck();

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      // Pull-to-refresh / Refresh button also picks up a new dashboard version
      if (await checkForUpdate()) {
        window.location.reload();
        return;
      }
      await fetchStatus();
    } finally {
      setRefreshing(false);
    }
  };
  const pullDistance = usePullToRefresh(handleRefresh);

  const channelsByOutlet = groupByOutlet(channelRows);

  const toggleChannel = (outletId, channelKey) => {
    const key = `${outletId}:${channelKey}`;
    setExpandedChannels((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };


  // Filter outlets by status (handle null overall_status)
  // Status filter + free-text search on outlet name / code / region
  const query = searchQuery.trim().toLowerCase();
  const STATUS_ORDER = { CRITICAL_DOWN: 0, DEGRADED: 1, HEALTHY: 2, UNMONITORED: 3 };
  // Cascading filters (6/11): Region -> Outlet (only that region's) -> Device (only types those outlets have; counts the ones down)
  const regions = [...new Set(outlets.map((o) => o.region).filter(Boolean))].sort();
  useValidPicks(uf, setUf, { region: regions, outlet: outlets.map((o) => o.outlet_id) });
  const regionOutlets = outlets.filter((o) => !fRegion || o.region === fRegion);
  const scopeOutlets = regionOutlets.filter((o) => !fOutlet || o.outlet_id === fOutlet);
  const scopeIds = new Set(scopeOutlets.map((o) => o.outlet_id));
  const deviceOptions = CHANNEL_ORDER.map((key) => {
    const rows = channelRows.filter((r) => scopeIds.has(r.outlet_id) && r.channel === key);
    return { key, total: rows.length, down: new Set(rows.filter((r) => r.status === 'confirmed').map((r) => r.outlet_id)).size };
  }).filter((d) => d.total > 0);
  const deviceDown = (o, key) => channelRows.some((r) => r.outlet_id === o.outlet_id && r.channel === key && r.status === 'confirmed');
  // Summary cards and status filters count every outlet by its real device state, closed or not, so the numbers
  // match the hub (mip 11/12). Closed outlets still show grey cards and have their own "Closed now" filter (mip 9/12).
  const shownStatus = (o) => getEffectiveStatus(o);
  const sortVal = {
    status: (o) => STATUS_ORDER[getEffectiveStatus(o)] ?? 9,
    code: (o) => o.code,
    name: (o) => String(o.outlet_name || ''),
    region: (o) => String(o.region || ''),
    down: (o) => o.active_downtime_count || 0,
    alert: (o) => o.last_alert_time || 0,
  }[sortKey];
  const dir = sortDir === 'asc' ? 1 : -1;
  const filteredOutlets = outlets
    .filter((o) => {
      if (filterStatus === 'CLOSED' ? !isOutletClosed(o) : filterStatus !== 'ALL' && shownStatus(o) !== filterStatus) return false;
      if (fRegion && o.region !== fRegion) return false;
      if (fOutlet && o.outlet_id !== fOutlet) return false;
      if (fDevice && !deviceDown(o, fDevice)) return false;
      if (!query) return true;
      return [o.outlet_name, o.code, o.region].some((v) => String(v || '').toLowerCase().includes(query));
    })
    .sort((a, b) => {
      // closed outlets (grey cards) always go to the end, whatever the sort (mip 9/12)
      const closed = isOutletClosed(a) - isOutletClosed(b);
      if (closed) return closed;
      const x = sortVal(a);
      const y = sortVal(b);
      const c = typeof x === 'string' ? x.localeCompare(y) : x - y;
      return dir * c || STATUS_ORDER[getEffectiveStatus(a)] - STATUS_ORDER[getEffectiveStatus(b)] || a.code.localeCompare(b.code);
    });

  // Problem outlets get full cards first; healthy and closed ones follow as one short line each (17/12). One outlet
  // picked (hub / push link, Outlet filter) always shows its full card.
  const allFull = !!fOutlet || filteredOutlets.length <= 1;
  const quiet = (o) => !allFull && isQuietOutlet(o, getChannelSummaries(channelsByOutlet, o.outlet_id, o.lan));
  const fullOutlets = filteredOutlets.filter((o) => !quiet(o));
  const quietOutlets = filteredOutlets.filter(quiet);
  const scopeOn = [fRegion, fOutlet, fDevice].filter(Boolean).length; // shown on the Filters button

  const closedNow = outlets.filter(isOutletClosed).length;
  const statusStats = {
    CRITICAL_DOWN: outlets.filter((o) => shownStatus(o) === 'CRITICAL_DOWN').length,
    DEGRADED: outlets.filter((o) => shownStatus(o) === 'DEGRADED').length,
    HEALTHY: outlets.filter((o) => shownStatus(o) === 'HEALTHY').length,
    UNMONITORED: outlets.filter((o) => shownStatus(o) === 'UNMONITORED').length,
  };

  const pullVisible = pullDistance > 0 || refreshing;
  return (
    <div className="dashboard-shell">
      <div
        className={`pull-indicator ${pullVisible ? 'pull-visible' : ''} ${refreshing ? 'pull-refreshing' : ''}`}
        style={pullDistance > 0 ? { transform: `translate(-50%, ${pullDistance}px)`, transition: 'none' } : undefined}
        aria-hidden="true"
      >
        <span
          className="pull-arrow"
          style={{ transform: `rotate(${refreshing ? 0 : Math.min(pullDistance / PULL_THRESHOLD, 1) * 180}deg)` }}
        >
          {refreshing ? '' : '↓'}
        </span>
        <span className="pull-text">
          {refreshing ? t('Refreshing…') : pullDistance >= PULL_THRESHOLD ? t('Release to refresh') : t('Pull to refresh')}
        </span>
      </div>
      <div className="dashboard-container">
        {/* Header */}
        {/* 23/10: same header as the other modules — back link, refresh and the account menu on one row, then the title */}
        <header className="dashboard-header">
          <div className="top-row">
            {IN_HUB ? <BackLink hubHome={hubHome} /> : <span />}
            <div className="top-tools">
              <button
                type="button"
                className="icon-tool"
                onClick={handleRefresh}
                disabled={refreshing}
                title={t('Refresh outlet and channel status now')}
                aria-label={t('Refresh')}
              >
                {/* also spins while the page shows this device's saved data and the live answer is on its way (9/12) */}
                <span className={`refresh-icon ${refreshing || savedAt ? 'spinning' : ''}`} aria-hidden="true">⟳</span>
              </button>
              <span className="ops-bell-slot" />
              <AccountMenu
                name={profile?.full_name || session?.user?.email}
                detail={ROLE_LABELS[profile?.role] ? t(ROLE_LABELS[profile.role]) : t('Signed in')}
                push={{ supported: push.pushSupported, needsIosInstall: push.needsIosInstall, subscribed: push.pushSubscribed, busy: push.pushBusy, error: push.pushError, enable: push.handleEnablePush }}
                hubHome={hubHome}
                onSignOut={onLogout}
              >
                <LangSelect onChange={saveLanguage} />
              </AccountMenu>
            </div>
          </div>
          <div>
            <div className="eyebrow"><span className="live-dot" /> {t('POS Uptime Monitor')}</div>
            <h1>{t('Outlet devices')}</h1>
            <p>{t('POS, KDS and kiosks check in every 5 minutes. Two missed check-ins and a device is marked down.')}</p>
          </div>
        </header>
        {push.pushError && <div className="push-error">{push.pushError}</div>}
        {statusError && <div className="push-error">{statusError}</div>}
        {updateReady && (
          <div className="update-banner">
            <span>{t('A new version of the dashboard is available.')}</span>
            <button type="button" onClick={() => window.location.reload()}>{t('Update now')}</button>
          </div>
        )}

        <div className="section-heading">
          <div><span className="section-kicker">{t('Network overview')}</span><h2>{t("Today's health snapshot")}</h2></div>
          <span className="outlet-count">
            {t('{n} of {total} outlets monitored', { n: outlets.length - statusStats.UNMONITORED, total: outlets.length })}
          </span>
        </div>

        {/* Status Summary Cards */}
        <div className="stats-grid">
          <div className="stat-card stat-critical">
            <div className="stat-icon">!</div>
            <div><strong>{statusStats.CRITICAL_DOWN}</strong><span>{t('Critical outages')}</span></div>
            <div className="stat-arrow">↗</div>
          </div>
          <div className="stat-card stat-degraded">
            <div className="stat-icon">~</div>
            <div><strong>{statusStats.DEGRADED}</strong><span>{t('Degraded service')}</span></div>
            <div className="stat-arrow">↗</div>
          </div>
          <div className="stat-card stat-healthy">
            <div className="stat-icon">✓</div>
            <div><strong>{statusStats.HEALTHY}</strong><span>{t('Healthy outlets')}</span></div>
            <div className="stat-arrow">↗</div>
          </div>
        </div>

        {/* Filter Buttons */}
        <div className="search-row">
          <input
            type="search"
            className="search-input"
            placeholder={t('Search outlets by name, code or area…')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label={t('Search outlets')}
          />
          {query && (
            <span className="search-count">
              {filteredOutlets.length === 1 ? t('1 match') : t('{n} matches', { n: filteredOutlets.length })}
            </span>
          )}
          <button
            type="button"
            className={`filter-button filters-toggle ${filtersOpen ? 'filters-open' : ''}`}
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            aria-controls="uptime-scope-filters"
          >
            ⚙ {t('Filters')}{scopeOn > 0 && <b className="filters-count">{scopeOn}</b>} <span aria-hidden="true">{filtersOpen ? '▲' : '▼'}</span>
          </button>
          {anyFilter({ filterStatus, fRegion, fOutlet, fDevice, searchQuery }) && (
            <button
              type="button"
              className="filter-button clear-filters"
              onClick={() => { setUf((p) => ({ ...p, status: 'ALL', region: '', outlet: '', device: '', q: '' })); clearLinkParams(); }}
            >
              ✕ {t('Clear filters')}
            </button>
          )}
        </div>
        <div className="filter-row">
          <span className="filter-label">{t('Filter by status')}</span>
          <div className="filter-buttons">
          {['ALL', 'CRITICAL_DOWN', 'DEGRADED', 'HEALTHY', 'UNMONITORED'].map((status) => (
            <button
              key={status}
              onClick={() => setFilterStatus(status)}
              className={`filter-button ${
                filterStatus === status
                  ? 'filter-active'
                  : ''
              }`}
            >
              {status === 'ALL' ? t('All outlets') : statusLabel(status)}
            </button>
          ))}
          {closedNow > 0 && (
            <button
              onClick={() => setFilterStatus((f) => (f === 'CLOSED' ? 'ALL' : 'CLOSED'))}
              className={`filter-button filter-closed ${filterStatus === 'CLOSED' ? 'filter-active' : ''}`}
            >
              💤 {t('Closed now · {n}', { n: closedNow })}
            </button>
          )}
          </div>
        </div>
        {/* Cascading filters (Region -> Outlet -> Device) + sort */}
        {filtersOpen && (
        <div className="scope-row" id="uptime-scope-filters" role="group" aria-label={t('Filters and sorting')}>
          <label className="scope-field">
            <span>{t('Region')}</span>
            <select value={fRegion} onChange={(e) => { setFRegion(e.target.value); setFOutlet(''); setFDevice(''); }}>
              <option value="">{t('All regions')}</option>
              {regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
          <label className="scope-field">
            <span>{t('Outlet')}</span>
            <select value={fOutlet} onChange={(e) => { setFOutlet(e.target.value); setFDevice(''); }}>
              <option value="">{fRegion ? t('All outlets in {region}', { region: fRegion }) : t('All outlets')}</option>
              {regionOutlets.slice().sort((a, b) => a.code.localeCompare(b.code)).map((o) => <option key={o.outlet_id} value={o.outlet_id}>{o.code} · {(o.outlet_name || '').replace(/^US Pizza /, '')}</option>)}
            </select>
          </label>
          <label className="scope-field">
            <span>{t('Device down')}</span>
            <select value={fDevice} onChange={(e) => setFDevice(e.target.value)}>
              <option value="">{t('Any device')}</option>
              {deviceOptions.map((d) => <option key={d.key} value={d.key}>{t(CHANNEL_META[d.key].label)} ({d.down})</option>)}
            </select>
          </label>
          <label className="scope-field">
            <span>{t('Sort by')}</span>
            <select value={sortKey} onChange={(e) => setSortKey(e.target.value)}>
              <option value="status">{t('Status')}</option>
              <option value="code">{t('Outlet code')}</option>
              <option value="name">{t('Outlet name')}</option>
              <option value="region">{t('Region')}</option>
              <option value="down">{t('Devices down')}</option>
              <option value="alert">{t('Last alert')}</option>
            </select>
          </label>
          <button
            type="button"
            className="filter-button sort-dir"
            onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            aria-label={sortDir === 'asc' ? t('Ascending') : t('Descending')}
            title={sortDir === 'asc' ? t('Ascending (click for descending)') : t('Descending (click for ascending)')}
          >
            {sortDir === 'asc' ? '↑' : '↓'} {sortDir === 'asc' ? t('Ascending') : t('Descending')}
          </button>
        </div>
        )}

        {/* Toast Notifications */}
        <div className="toast-stack">
          {toasts.map((toast) => (
            <Toast
              key={toast.id}
              id={toast.id}
              message={toast.message}
              type={toast.type}
              onClose={dismissToast}
            />
          ))}
        </div>

        {/* Outlets Grid */}
        {loading ? (
          <div className="empty-state">
            <div className="loading-spinner" />
            <div>{t('Loading outlets…')}</div>
          </div>
        ) : filteredOutlets.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">⌁</div>
            <strong>{t('No outlets found')}</strong>
            <div>{query ? t('Nothing matches "{q}". Try another name or clear the search.', { q: searchQuery.trim() }) : t('Try selecting a different status filter.')}</div>
          </div>
        ) : (
          <>
            {fullOutlets.length > 0 && (
              <div className="outlets-grid">
                {fullOutlets.map((outlet) => (
                  <OutletCard
                    key={outlet.outlet_id}
                    outlet={outlet}
                    channelsByOutlet={channelsByOutlet}
                    expandedChannels={expandedChannels}
                    toggleChannel={toggleChannel}
                    openDevices={openDevices}
                    toggleDevice={toggleDevice}
                  />
                ))}
              </div>
            )}
            {quietOutlets.length > 0 && (
              <>
                <h3 className="compact-heading">{t('Healthy or closed · {n}', { n: quietOutlets.length })}</h3>
                <div className="compact-list">
                  {quietOutlets.map((outlet) => (
                    <div key={outlet.outlet_id} className={openQuiet.has(outlet.outlet_id) ? 'compact-open' : undefined}>
                      <OutletCard
                        outlet={outlet}
                        channelsByOutlet={channelsByOutlet}
                        expandedChannels={expandedChannels}
                        toggleChannel={toggleChannel}
                        openDevices={openDevices}
                        toggleDevice={toggleDevice}
                        compact={!openQuiet.has(outlet.outlet_id)}
                        onToggleCompact={() => toggleQuiet(outlet.outlet_id)}
                      />
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>

      <style>{`
        @keyframes slide-in {
          from {
            transform: translateX(400px);
            opacity: 0;
          }
          to {
            transform: translateX(0);
            opacity: 1;
          }
        }
        .animate-slide-in {
          animation: slide-in 0.3s ease-out;
        }
      `}</style>
    </div>
  );
}
