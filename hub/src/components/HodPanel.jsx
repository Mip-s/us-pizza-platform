import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { apiGet } from '../api.js';
import { readCache, useStickyValue, writeCache } from '../sticky.js';
import { useAuth } from '../auth.jsx';
import { t } from '../i18n.js';

// Signal texts come from worker/hod.js in English; translate them here (parts joined by '; ').
const STOCK_RE = /^(GRN|Stock count|Opening count|Close count) (missing|keyed late|done|outside window|not keyed yet) \((\d+\/\d+)\)(.*)$/;
export function signalText(text) {
  if (!text) return text;
  return String(text)
    .split('; ')
    .map((part) => {
      let m = part.match(STOCK_RE);
      if (m) {
        const rest = m[4]
          .replace(/repeat offender, (\d+) of (\d+) missed/, (_, n, d) => t('repeat offender, {n} of {d} missed', { n, d }))
          .replace(/repeat offender, (\d+) misses/, (_, n) => t('repeat offender, {n} misses', { n }));
        return t(`{what} ${m[2]} ({day})`, { what: t(m[1]), day: m[3] }) + rest;
      }
      m = part.match(/^GRN repeat offender \((\d+) of (\d+) missed, (\d+) days\)$/);
      if (m) return t('GRN repeat offender ({n} of {d} missed, {days} days)', { n: m[1], d: m[2], days: m[3] });
      m = part.match(/^GRN OK \((\d+) of (\d+) missed, (\d+) days\)$/);
      if (m) return t('GRN OK ({n} of {d} missed, {days} days)', { n: m[1], d: m[2], days: m[3] });
      m = part.match(/^(\d+) missing GRNs? · last (\d+) days$/);
      if (m) return m[1] === '1' ? t('1 missing GRN · last {d} days', { d: m[2] }) : t('{n} missing GRNs · last {d} days', { n: m[1], d: m[2] });
      m = part.match(/^(Food-safety complaint|Possible food safety|Low-rating review|Complaint) · (\d+) open$/);
      if (m) return t(`${m[1]} · {n} open`, { n: m[2] });
      m = part.match(/^(\d+) negative reviews in 7 days$/);
      if (m) return t('{n} negative reviews in 7 days', { n: m[1] });
      m = part.match(/^Urgent fault (overdue|open) \((\d+)\)$/);
      if (m) return t(`Urgent fault ${m[1]} ({n})`, { n: m[2] });
      m = part.match(/^Fault waiting (\d+)\+ days \((\d+)\)$/);
      if (m) return t('Fault waiting {d}+ days ({n})', { d: m[1], n: m[2] });
      m = part.match(/^Sales (\d+)% of normal \((\d+\/\d+)\)$/);
      if (m) return t('Sales {pct}% of normal ({day})', { pct: m[1], day: m[2] });
      m = part.match(/^No sales in the report \((\d+\/\d+)\)$/);
      if (m) return t('No sales in the report ({day})', { day: m[1] });
      m = part.match(/^Discounts (\d+)% of sales \((\d+\/\d+)\)$/);
      if (m) return t('Discounts {pct}% of sales ({day})', { pct: m[1], day: m[2] });
      m = part.match(/^Voids RM(\d+) \((\d+\/\d+)\)$/);
      if (m) return t('Voids RM{rm} ({day})', { rm: m[1], day: m[2] });
      m = part.match(/^(\d+) faults open$/);
      if (m) return t('{n} faults open', { n: m[1] });
      m = part.match(/^(.+) down$/);
      if (m) return t('{x} down', { x: m[1] });
      return t(part);
    })
    .join('; ');
}

// HOD Operations: red / amber / green per outlet, rolled up by region.
//   red   = needs attention  amber = warning
//   green = fine             grey  = no data (not monitored / not connected yet)

const REFRESH_MS = 60 * 1000;
const ATT_SIZES = [10, 25, 50, 100, 0]; // "Needs attention": outlets per page, picked by the viewer (0 = all)
const ATT_SIZE_KEY = 'hod.needsAttention.perPage';
const ATT_KEY = 'hod.needsAttentionOpen'; // remembered per browser
const REG_KEY = 'hod.regionsOpen'; // "Outlets by region" open/closed, remembered per browser (9/12)

export const HEALTH = {
  red: { label: 'Needs attention', short: 'Critical', icon: '✕' },
  amber: { label: 'Warning', short: 'Warning', icon: '!' },
  green: { label: 'Healthy', short: 'OK', icon: '✓' },
  grey: { label: 'No data', short: 'No data', icon: '–' },
};
const ORDER = ['red', 'amber', 'green', 'grey'];

// Where each signal is handled: clicking it opens that dashboard already filtered to the outlet.
const SIGNAL_LINK = {
  // by outlet_id: uptime shows Zeoniq display codes, so the hub's code (e.g. 035) names a different outlet there (9/12)
  devices: (o) => `/uptime?outlet=${encodeURIComponent(o.outlet_id)}`,
  faults: (o) => `/maintenance?q=${encodeURIComponent(o.code)}`,
  stock: (o) => `/grn?q=${encodeURIComponent(o.code)}`,
  sales: (o) => `/exception?q=${encodeURIComponent(o.code)}`,
  // Open complaint -> outlet's alerts (Needs action). Negative-review spike, nothing open -> its Weekly trends row.
  complaints: (o) =>
    `/review?outlet=${encodeURIComponent(o.outlet_id)}&q=${encodeURIComponent(o.code)}` +
    (/negative reviews in 7 days/.test(o.signals.complaints?.text || '') ? '#trends' : ''),
};
const OPEN_IN = {
  devices: 'Open in POS Uptime Monitor',
  faults: 'Open in Maintenance Tracker',
  stock: 'Open in GRN & Stock Chaser',
  complaints: 'Open in Review Watcher',
  sales: 'Open in Exception Agent',
};
const linkFor = (key, o) => SIGNAL_LINK[key]?.(o) || null;

const SIGNALS = [
  { key: 'devices', label: 'Devices' },
  { key: 'faults', label: 'Faults' }, // Maintenance Tracker (9/10); Z report dropped 6/10
  { key: 'stock', label: 'GRN' },
  { key: 'complaints', label: 'Complaints' },
  { key: 'sales', label: 'Sales' },
];

// Region order: largest first, then the rest alphabetically
const REGION_ORDER = ['Klang Valley', 'KL', 'Penang', 'Kedah', 'Perak', 'Johor', 'Melaka', 'N9', 'Sabah', 'Sarawak', 'Singapore'];

const ago = (ms) => {
  if (!ms) return '';
  const m = Math.max(1, Math.round((Date.now() - ms) / 60000));
  return m < 60
    ? t('{n} min', { n: m })
    : m < 48 * 60
      ? t('{h} h {m} min', { h: Math.floor(m / 60), m: m % 60 })
      : t('{n} d', { n: Math.floor(m / 1440) });
};
const clock = (ms) => new Date(ms).toLocaleTimeString('en-MY', { hour: '2-digit', minute: '2-digit' });

// Shorter label for the narrow table cells; the full text stays in the hover title (10/12: GRN OK text was cut off)
function pillText(text) {
  const m = String(text).match(/^GRN OK \((\d+) of (\d+) missed, \d+ days\)$/);
  if (m) return t('GRN OK ({n}/{d} missed)', { n: m[1], d: m[2] });
  return signalText(text);
}

function StatusPill({ status, text }) {
  const h = HEALTH[status] || HEALTH.grey;
  return (
    <span className={`pill pill-${status}`} title={text != null ? signalText(text) : undefined}>
      <span className="pill-icon" aria-hidden="true">{h.icon}</span>
      {text != null ? pillText(text) : t(h.short)}
    </span>
  );
}

function RegionBar({ counts, total }) {
  return (
    <div className="rbar" role="img" aria-label={ORDER.map((k) => `${counts[k]} ${t(HEALTH[k].label)}`).join(', ')}>
      {ORDER.filter((k) => counts[k] > 0).map((k) => (
        <span
          key={k}
          className={`rbar-seg seg-${k}`}
          style={{ flexGrow: counts[k] }}
          title={t('{n} of {total} · {label}', { n: counts[k], total, label: t(HEALTH[k].label) })}
        />
      ))}
    </div>
  );
}

export default function HodPanel({ scoped = false }) {
  const { user } = useAuth();
  // Last answer saved on this device first (9/12), then the live one
  const [data, setData] = useState(() => readCache('hod', user?.id)?.data || null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState(null); // null = all, or a health key
  const [query, setQuery] = useState(''); // search: outlet code / name / region / issue
  // Each region's open/closed choice (10/12). Without a filter or search: remembered per account on this browser
  // (closed by default). With a filter or search: regions start open and the person's clicks hold until the filter
  // or search changes. The minute refresh never touches either.
  const [openRegions, setOpenRegions] = useStickyValue('hub', 'regionOpen', {});
  const [filteredOpen, setFilteredOpen] = useState({});
  // "Needs attention": collapsible (remembered) + 10 per page, so ops can get to the region list quickly
  const [attOpen, setAttOpen] = useState(() => {
    try { return localStorage.getItem(ATT_KEY) !== '0'; } catch { return true; }
  });
  const [attPage, setAttPage] = useState(0);
  const [regOpen, setRegOpen] = useState(() => {
    try { return localStorage.getItem(REG_KEY) !== '0'; } catch { return true; }
  });
  const [attSize, setAttSize] = useState(() => {
    try {
      const v = localStorage.getItem(ATT_SIZE_KEY);
      return v !== null && ATT_SIZES.includes(Number(v)) ? Number(v) : ATT_SIZES[0];
    } catch {
      return ATT_SIZES[0];
    }
  });
  const changeAttSize = (v) => {
    setAttSize(v);
    setAttPage(0);
    try { localStorage.setItem(ATT_SIZE_KEY, String(v)); } catch { /* private mode */ }
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await apiGet('/api/hod');
      setData(d);
      writeCache('hod', user?.id, d);
      setError('');
    } catch (e) {
      if (e.message !== 'signed_out') setError(e.message); // signed out: the sign-in page takes over
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  // Polls only while the page is on screen (9/12): each refresh reads the uptime D1 (5M reads/day free)
  useEffect(() => {
    load();
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), REFRESH_MS);
    const onShow = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onShow);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    };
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
  const ATT_PAGE = attSize === 0 ? Math.max(1, needsYou.length) : attSize;
  const attPages = Math.max(1, Math.ceil(needsYou.length / ATT_PAGE));
  const attPg = Math.min(attPage, attPages - 1); // list can shrink on refresh
  const attShown = needsYou.slice(attPg * ATT_PAGE, (attPg + 1) * ATT_PAGE);
  const toggleReg = () => {
    const v = !regOpen;
    setRegOpen(v);
    try { localStorage.setItem(REG_KEY, v ? '1' : '0'); } catch { /* private mode: just don't remember */ }
  };
  // picking a health filter above opens the region list for this visit, so the filtered outlets are visible
  useEffect(() => { if (filter) setRegOpen(true); }, [filter]);
  // a new filter or search starts with its regions open again
  useEffect(() => { setFilteredOpen({}); }, [filter, query]);
  const toggleAtt = () => {
    const v = !attOpen;
    setAttOpen(v);
    try { localStorage.setItem(ATT_KEY, v ? '1' : '0'); } catch { /* private mode: just don't remember */ }
  };

  // Search matches code, name, region, or any issue text (e.g. "POS down", "stock")
  const q = query.trim().toLowerCase();
  const matches = (o) =>
    !q ||
    [
      o.code,
      o.name,
      o.region,
      // only problems are searchable, so "stock" finds outlets with a stock issue
      // (English and the chosen language, so either works)
      ...SIGNALS.map((s) =>
        ['red', 'amber'].includes(o.signals[s.key]?.status)
          ? `${s.label} ${o.signals[s.key].text} ${t(s.label)} ${signalText(o.signals[s.key].text)}`
          : ''
      ),
    ]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q));
  const shown = regions
    .map((r) => ({ ...r, list: r.outlets.filter((o) => (!filter || o.health === filter) && matches(o)) }))
    .filter((r) => !(filter || q) || r.list.length > 0);
  const shownCount = shown.reduce((n, r) => n + r.list.length, 0);
  const narrowed = Boolean(filter) || Boolean(q);
  const regionIsOpen = (name) =>
    narrowed ? filteredOpen[name] ?? true : Boolean(openRegions && openRegions[name]);
  const toggleRegion = (name) => {
    const v = !regionIsOpen(name);
    if (narrowed) setFilteredOpen((s) => ({ ...s, [name]: v }));
    else setOpenRegions((s) => ({ ...(s && typeof s === 'object' ? s : {}), [name]: v }));
  };

  return (
    <section className="hod" aria-labelledby="hod-title">
      <div className="section-head">
        <div>
          <div className="eyebrow">{t('HOD Operations')}</div>
          <h2 id="hod-title">{scoped ? t('Your outlets') : t('Outlet health')}</h2>
          <p className="section-sub">
            {data ? t('Updated {time} · refreshes every minute', { time: clock(data.generated_at) }) : t('Loading…')}
            {' · '}
            {t('Live: devices, faults, GRN, complaints, sales.')}
          </p>
        </div>
        <button type="button" className="ghost-button" onClick={load} disabled={loading}>
          {loading ? t('Refreshing…') : t('↻ Refresh')}
        </button>
      </div>

      {error && <div className="hod-error" role="alert">{t("Couldn't load outlet health: {error}", { error })}</div>}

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
              {t(HEALTH[k].label)}
            </span>
            <span className="tile-value">{data ? counts[k] : '–'}</span>
            <span className="tile-note">
              {k === 'red' && t('Act on these now')}
              {k === 'amber' && t('Keep an eye on these')}
              {k === 'green' && t('No issues')}
              {k === 'grey' && t('Not monitored yet')}
            </span>
          </button>
        ))}
      </div>

      {/* Red outlets: what needs acting on now */}
      <div className="panel">
        <h3 className="att-head">
          <button type="button" className="att-toggle" aria-expanded={attOpen} aria-controls="hod-attention" onClick={toggleAtt}>
            <span className="att-chevron" aria-hidden="true">{attOpen ? '▾' : '▸'}</span>
            {t('Needs attention')}
            {data && needsYou.length > 0 && <span className="att-count">{needsYou.length}</span>}
            <span className="att-hint">{attOpen ? t('Hide') : t('Show')}</span>
          </button>
        </h3>
        {!attOpen ? null : !data ? (
          <p className="muted">{t('Loading…')}</p>
        ) : needsYou.length === 0 ? (
          <p className="all-clear">
            <span className="dot dot-green" aria-hidden="true">✓</span> {t('Nothing needs you right now.')}
          </p>
        ) : (
          <div id="hod-attention">
          <ul className="attention">
            {attShown.map((o) => (
              <li key={o.outlet_id} className={o.open === false ? 'row-closed' : undefined}>
                <StatusPill status="red" />
                <div className="att-main">
                  <strong>
                    {o.code} · {o.name}
                  </strong>
                  <span className="muted">
                    {o.region === 'Unassigned' ? t('Unassigned') : o.region}
                    {o.open === false ? ` · ${t('outlet closed now')}` : ''}
                  </span>
                  {/* Each problem links to the dashboard where it's handled */}
                  <span className="att-issues">
                    {SIGNALS.filter((s) => ['red', 'amber'].includes(o.signals[s.key]?.status)).map((s) => {
                      const sig = o.signals[s.key];
                      const text = s.key === 'devices' ? signalText(sig.text) : `${t(s.label)}: ${signalText(sig.text)}`;
                      const since = sig.since ? ` · ${t(s.key === 'complaints' ? 'open for {d}' : 'for {d}', { d: ago(sig.since) })}` : '';
                      const href = linkFor(s.key, o);
                      return href ? (
                        <a key={s.key} className={`att-link att-${sig.status}`} href={href} title={t(OPEN_IN[s.key])}>
                          {text}
                          {since} →
                        </a>
                      ) : (
                        <span key={s.key} className={`att-link att-${sig.status} is-static`}>{text}{since}</span>
                      );
                    })}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {needsYou.length > ATT_SIZES[0] && (
            <nav className="att-pager" aria-label={t('Needs attention pages')}>
              <span className="muted">
                {t('{from}–{to} of {n}', { from: attPg * ATT_PAGE + 1, to: Math.min((attPg + 1) * ATT_PAGE, needsYou.length), n: needsYou.length })}
              </span>
              <label className="att-pager-size muted">
                {t('Per page')}
                <select value={attSize} onChange={(e) => changeAttSize(Number(e.target.value))}>
                  {ATT_SIZES.map((n) => <option key={n} value={n}>{n === 0 ? t('All') : n}</option>)}
                </select>
              </label>
              {attPages > 1 && <span className="att-pager-btns">
                <button type="button" className="ghost-button" disabled={attPg === 0} onClick={() => setAttPage(attPg - 1)}>{t('← Prev')}</button>
                <span className="att-pager-page">{t('Page {p} of {n}', { p: attPg + 1, n: attPages })}</span>
                <button type="button" className="ghost-button" disabled={attPg >= attPages - 1} onClick={() => setAttPage(attPg + 1)}>{t('Next →')}</button>
              </span>}
            </nav>
          )}
          </div>
        )}
      </div>

      {/* Outlets by region (search + roll-up) */}
      <div className="panel">
        <div className="panel-head">
          <h3 className="att-head reg-head">
            <button type="button" className="att-toggle" aria-expanded={regOpen} aria-controls="hod-regions" onClick={toggleReg}>
              <span className="att-chevron" aria-hidden="true">{regOpen ? '▾' : '▸'}</span>
              {t('Outlets by region')}
              <span className="att-hint">{regOpen ? t('Hide') : t('Show')}</span>
            </button>
          </h3>
          {regOpen && (filter || query) && (
            <button type="button" className="link-button" onClick={() => { setFilter(null); setQuery(''); }}>
              {filter ? `${t('Showing {label} only', { label: t(HEALTH[filter].label) })} · ` : ''}✕ {t('Clear filters')}
            </button>
          )}
        </div>
        {regOpen && (
        <div id="hod-regions">
        <div className="search">
          <span className="search-icon" aria-hidden="true">⌕</span>
          <input
            type="search"
            className="search-input"
            placeholder={t('Search outlet, code, region or issue (e.g. 081, Penang, POS down)')}
            aria-label={t('Search outlets')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
          />
          {query && (
            <button type="button" className="search-clear" aria-label={t('Clear search')} onClick={() => setQuery('')}>
              ×
            </button>
          )}
        </div>
        {(q || filter) && data && (
          <p className="search-count" aria-live="polite">
            {shownCount === 0
              ? q
                ? t('No outlets match "{q}".', { q: query.trim() })
                : t('No outlets match.')
              : shownCount === 1
                ? t('1 outlet shown')
                : t('{n} outlets shown', { n: shownCount })}
          </p>
        )}
        <div className="legend" aria-hidden="true">
          {ORDER.map((k) => (
            <span key={k}>
              <span className={`swatch seg-${k}`} /> {t(HEALTH[k].label)}
            </span>
          ))}
        </div>
        <div className="regions">
          {shown.map((r) => {
            const { list } = r;
            const isOpen = regionIsOpen(r.name);
            return (
              <div key={r.name} className="region">
                <button type="button" className="region-row" aria-expanded={isOpen} onClick={() => toggleRegion(r.name)}>
                  <span className="region-name">
                    <span className="chev" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                    {r.name === 'Unassigned' ? t('Unassigned') : r.name}
                  </span>
                  <RegionBar counts={r.counts} total={r.outlets.length} />
                  <span className="region-counts">
                    {r.counts.red > 0 && <span className="c-red">{r.counts.red} ✕</span>}
                    {r.counts.amber > 0 && <span className="c-amber">{r.counts.amber} !</span>}
                    <span className="muted">{t('{n} outlets', { n: r.outlets.length })}</span>
                  </span>
                </button>
                {isOpen && (
                  <div className="outlet-table-wrap">
                    <table className="outlet-table">
                      <thead>
                        <tr>
                          <th scope="col">{t('Outlet')}</th>
                          {SIGNALS.map((s) => (
                            <th scope="col" key={s.key}>{t(s.label)}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {list.map((o) => (
                          <tr key={o.outlet_id} className={o.open === false ? 'row-closed' : undefined}>
                            <th scope="row">
                              <span className={`dot dot-${o.health}`} title={t(HEALTH[o.health].label)}>{HEALTH[o.health].icon}</span>
                              <span className="o-code">{o.code}</span> {o.name.replace(/^US Pizza /, '')}
                              {o.open === false && <span className="closed-tag">{t('closed')}</span>}
                            </th>
                            {SIGNALS.map((s) => {
                              const sig = o.signals[s.key];
                              return (
                                <td key={s.key}>
                                  {sig.status === 'grey' ? (
                                    <span className="no-data" title={signalText(sig.text)}>—</span>
                                  ) : (
                                    linkFor(s.key, o) ? (
                                      <a className="pill-link" href={linkFor(s.key, o)} title={t(OPEN_IN[s.key])}>
                                        <StatusPill status={sig.status} text={sig.text} />
                                      </a>
                                    ) : (
                                      <StatusPill status={sig.status} text={sig.text} />
                                    )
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
        )}
      </div>
    </section>
  );
}
