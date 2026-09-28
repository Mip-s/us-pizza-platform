import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { apiGet } from '../api.js';

// HOD Operations: red / amber / green per outlet, rolled up by region.
//   red   = needs attention  amber = warning
//   green = fine             grey  = no data (not monitored / not connected yet)

const REFRESH_MS = 60 * 1000;

export const HEALTH = {
  red: { label: 'Needs attention', short: 'Critical', icon: '✕' },
  amber: { label: 'Warning', short: 'Warning', icon: '!' },
  green: { label: 'Healthy', short: 'OK', icon: '✓' },
  grey: { label: 'No data', short: 'No data', icon: '–' },
};
const ORDER = ['red', 'amber', 'green', 'grey'];

const SIGNALS = [
  { key: 'devices', label: 'Devices' },
  { key: 'z_report', label: 'Z report' },
  { key: 'stock', label: 'GRN / stock count' },
  { key: 'complaints', label: 'Complaints' },
];

// Region order: largest first, then the rest alphabetically
const REGION_ORDER = ['Klang Valley', 'KL', 'Penang', 'Kedah', 'Perak', 'Johor', 'Melaka', 'N9', 'Sabah', 'Sarawak', 'Singapore'];

const ago = (ms) => {
  if (!ms) return '';
  const m = Math.max(1, Math.round((Date.now() - ms) / 60000));
  return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d`;
};
const clock = (ms) => new Date(ms).toLocaleTimeString('en-MY', { hour: '2-digit', minute: '2-digit' });

function StatusPill({ status, text }) {
  const h = HEALTH[status] || HEALTH.grey;
  return (
    <span className={`pill pill-${status}`} title={text}>
      <span className="pill-icon" aria-hidden="true">{h.icon}</span>
      {text ?? h.short}
    </span>
  );
}

function RegionBar({ counts, total }) {
  return (
    <div className="rbar" role="img" aria-label={ORDER.map((k) => `${counts[k]} ${HEALTH[k].label}`).join(', ')}>
      {ORDER.filter((k) => counts[k] > 0).map((k) => (
        <span
          key={k}
          className={`rbar-seg seg-${k}`}
          style={{ flexGrow: counts[k] }}
          title={`${counts[k]} of ${total} · ${HEALTH[k].label}`}
        />
      ))}
    </div>
  );
}

export default function HodPanel({ scoped = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState(null); // null = all, or a health key
  const [query, setQuery] = useState(''); // search: outlet code / name / region / issue
  const [openRegions, setOpenRegions] = useState(() => new Set());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await apiGet('/api/hod'));
      setError('');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const outlets = data?.outlets || [];
  const counts = useMemo(() => {
    const c = { red: 0, amber: 0, green: 0, grey: 0 };
    outlets.forEach((o) => (c[o.health] += 1));
    return c;
  }, [outlets]);

  const regions = useMemo(() => {
    const by = {};
    for (const o of outlets) (by[o.region] ||= []).push(o);
    const names = Object.keys(by).sort((a, b) => {
      const ia = REGION_ORDER.indexOf(a);
      const ib = REGION_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
    return names.map((name) => {
      const list = by[name].sort((a, b) => ORDER.indexOf(a.health) - ORDER.indexOf(b.health) || a.code.localeCompare(b.code));
      const c = { red: 0, amber: 0, green: 0, grey: 0 };
      list.forEach((o) => (c[o.health] += 1));
      return { name, outlets: list, counts: c };
    });
  }, [outlets]);

  const needsYou = outlets.filter((o) => o.health === 'red');

  // Search matches code, name, region, or any issue text (e.g. "POS down", "stock")
  const q = query.trim().toLowerCase();
  const matches = (o) =>
    !q ||
    [
      o.code,
      o.name,
      o.region,
      // only problems are searchable, so "stock" finds outlets with a stock issue
      ...SIGNALS.map((s) => (['red', 'amber'].includes(o.signals[s.key]?.status) ? `${s.label} ${o.signals[s.key].text}` : '')),
    ]
      .filter(Boolean)
      .some((t) => String(t).toLowerCase().includes(q));
  const shown = regions
    .map((r) => ({ ...r, list: r.outlets.filter((o) => (!filter || o.health === filter) && matches(o)) }))
    .filter((r) => !(filter || q) || r.list.length > 0);
  const shownCount = shown.reduce((n, r) => n + r.list.length, 0);
  const toggleRegion = (name) =>
    setOpenRegions((s) => {
      const n = new Set(s);
      n.has(name) ? n.delete(name) : n.add(name);
      return n;
    });

  return (
    <section className="hod" aria-labelledby="hod-title">
      <div className="section-head">
        <div>
          <div className="eyebrow">HOD Operations</div>
          <h2 id="hod-title">{scoped ? 'Your outlets' : 'Outlet health'}</h2>
          <p className="section-sub">
            {data ? `Updated ${clock(data.generated_at)} · refreshes every minute` : 'Loading…'}
            {' · '}Live: devices, stock count. Not connected yet: Z report, complaints.
          </p>
        </div>
        <button type="button" className="ghost-button" onClick={load} disabled={loading}>
          {loading ? 'Refreshing…' : '↻ Refresh'}
        </button>
      </div>

      {error && <div className="hod-error" role="alert">Couldn't load outlet health: {error}</div>}

      {/* Headline counts — click to filter the region list */}
      <div className="tiles">
        {ORDER.map((k) => (
          <button
            type="button"
            key={k}
            className={`tile tile-${k} ${filter === k ? 'is-active' : ''}`}
            aria-pressed={filter === k}
            onClick={() => setFilter(filter === k ? null : k)}
          >
            <span className="tile-label">
              <span className={`dot dot-${k}`} aria-hidden="true">{HEALTH[k].icon}</span>
              {HEALTH[k].label}
            </span>
            <span className="tile-value">{data ? counts[k] : '–'}</span>
            <span className="tile-note">
              {k === 'red' && 'Act on these now'}
              {k === 'amber' && 'Keep an eye on these'}
              {k === 'green' && 'No issues'}
              {k === 'grey' && 'Not monitored yet'}
            </span>
          </button>
        ))}
      </div>

      {/* Red outlets: what needs acting on now */}
      <div className="panel">
        <h3>Needs attention</h3>
        {!data ? (
          <p className="muted">Loading…</p>
        ) : needsYou.length === 0 ? (
          <p className="all-clear">
            <span className="dot dot-green" aria-hidden="true">✓</span> Nothing needs you right now.
          </p>
        ) : (
          <ul className="attention">
            {needsYou.map((o) => (
              <li key={o.outlet_id}>
                <StatusPill status="red" text="Critical" />
                <div className="att-main">
                  <strong>
                    {o.code} · {o.name}
                  </strong>
                  <span className="muted">
                    {o.region} ·{' '}
                    {SIGNALS.filter((s) => ['red', 'amber'].includes(o.signals[s.key]?.status))
                      .map((s) => (s.key === 'devices' ? o.signals[s.key].text : `${s.label}: ${o.signals[s.key].text}`))
                      .join(' · ')}
                    {o.signals.devices.since ? ` · for ${ago(o.signals.devices.since)}` : ''}
                    {o.open === false ? ' · outlet closed now' : ''}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Outlets by region (search + roll-up) */}
      <div className="panel">
        <div className="panel-head">
          <h3>Outlets by region</h3>
          {filter && (
            <button type="button" className="link-button" onClick={() => setFilter(null)}>
              Showing {HEALTH[filter].label.toLowerCase()} only · clear
            </button>
          )}
        </div>
        <div className="search">
          <span className="search-icon" aria-hidden="true">⌕</span>
          <input
            type="search"
            className="search-input"
            placeholder="Search outlet, code, region or issue (e.g. 081, Penang, POS down)"
            aria-label="Search outlets"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
          />
          {query && (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQuery('')}>
              ×
            </button>
          )}
        </div>
        {(q || filter) && data && (
          <p className="search-count" aria-live="polite">
            {shownCount === 0 ? `No outlets match${q ? ` "${query.trim()}"` : ''}.` : `${shownCount} outlet${shownCount === 1 ? '' : 's'} shown`}
          </p>
        )}
        <div className="legend" aria-hidden="true">
          {ORDER.map((k) => (
            <span key={k}>
              <span className={`swatch seg-${k}`} /> {HEALTH[k].label}
            </span>
          ))}
        </div>
        <div className="regions">
          {shown.map((r) => {
            const { list } = r;
            const isOpen = openRegions.has(r.name) || Boolean(filter) || Boolean(q);
            return (
              <div key={r.name} className="region">
                <button type="button" className="region-row" aria-expanded={isOpen} onClick={() => toggleRegion(r.name)}>
                  <span className="region-name">
                    <span className="chev" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                    {r.name}
                  </span>
                  <RegionBar counts={r.counts} total={r.outlets.length} />
                  <span className="region-counts">
                    {r.counts.red > 0 && <span className="c-red">{r.counts.red} ✕</span>}
                    {r.counts.amber > 0 && <span className="c-amber">{r.counts.amber} !</span>}
                    <span className="muted">{r.outlets.length} outlets</span>
                  </span>
                </button>
                {isOpen && (
                  <div className="outlet-table-wrap">
                    <table className="outlet-table">
                      <thead>
                        <tr>
                          <th scope="col">Outlet</th>
                          {SIGNALS.map((s) => (
                            <th scope="col" key={s.key}>{s.label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {list.map((o) => (
                          <tr key={o.outlet_id}>
                            <th scope="row">
                              <span className={`dot dot-${o.health}`} title={HEALTH[o.health].label}>{HEALTH[o.health].icon}</span>
                              <span className="o-code">{o.code}</span> {o.name.replace(/^US Pizza /, '')}
                              {o.open === false && <span className="closed-tag">closed</span>}
                            </th>
                            {SIGNALS.map((s) => {
                              const sig = o.signals[s.key];
                              return (
                                <td key={s.key}>
                                  {sig.status === 'grey' ? (
                                    <span className="no-data" title={sig.text}>—</span>
                                  ) : (
                                    <StatusPill status={sig.status} text={sig.text} />
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
