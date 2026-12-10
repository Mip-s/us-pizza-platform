import { PagedSection } from './Paged.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase, HUB_URL, signOutHere } from './supabase.js';
import { usePush, useUpdateCheck, usePullToRefresh, PULL_THRESHOLD } from './hooks.js';
import { loadAll, saveRule, localDate, ROLES, outletContacts } from './data.js';
import AccountMenu, { BackLink } from './AccountMenu.jsx';
import LangSelect from './LangSelect.jsx';
import { t, useLang, locale, syncLangFromProfile, LANGUAGE_NAMES } from './i18n.js';
import { useSticky, useStickyValue, useValidPicks, readCache, writeCache, anyFilter, clearLinkParams } from './sticky.js';

const REFRESH_MS = 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const IN_HUB = window.location.pathname.startsWith('/grn');
const hubHome = IN_HUB ? '/' : HUB_URL;

const ROLE = { operations_team: 'Operations Team', area_manager: 'Area Manager', outlet_manager: 'Outlet Manager' };
const STATUS = {
  on_time: { label: 'On time', icon: '✓', cls: 'good' },
  late: { label: 'Late', icon: '!', cls: 'warn' }, // old checks only (before the PO-only check)
  missing: { label: 'Missing', icon: '✕', cls: 'crit' },
  excused: { label: 'Excused', icon: '–', cls: 'off' },
  pending: { label: 'Not keyed yet', icon: '·', cls: 'wait' },
  // GRN keyed after the PO was already missing: no longer chased, still counts as a miss
  keyed_after_missing: { label: 'Keyed after missing', icon: '✓', cls: 'recov' },
};
const shortName = (n = '') => n.replace(/^US Pizza /, '');
const dm = (ymd) => { const [, m, d] = ymd.split('-').map(Number); return `${d}/${m}`; };
const dayName = (ymd) => new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
const hm = (iso) => (iso ? new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '');
const dmhm = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
// One check: GRN per outlet per PO delivery date
const TYPE = 'grn';
const MAX_STRIP_DAYS = 31; // the day strip (and so the repeat-offender window) is capped at a month
// 15/10: how many days the outlet table shows (and the "GRN keyed in time" tile counts). Data is loaded for 31 days.
const RANGE_OPTIONS = [7, 14, 30];
const RANGE_KEY = 'grn.showDays';
const GRN_LABEL = { on_time: 'Done', late: 'Late', missing: 'Missing', pending: 'Not keyed yet' };
const statusLabel = (status) => GRN_LABEL[status] || STATUS[status]?.label || status;
// The PO report has the GRN date only (no time) -> the MYT day
const keyedAt = (c) => dm(new Date(Date.parse(c.submitted_at) + 8 * 3600e3).toISOString().slice(0, 10));
const pct = (n) => (n == null ? '–' : `${Math.round(Number(n))}%`);
const regionName = (r) => (!r || r === 'Unassigned' ? t('Unassigned') : r);
// The outlet table: a row per outlet, one column per day of the repeat-offender window (rules "…within (days)", max a
// month) with today on the right; scrolls sideways, the outlet stays put
const DAY_COL = 24; // px per day column (one coloured box per day — 31 days fit without scrolling on a laptop)
const OUTLET_COL = 190;

export default function App() {
  const [session, setSession] = useState(undefined);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [flash, setFlash] = useState('');
  // Region + "repeat offenders only" remembered on this device (9/12); a link's ?q= (hub, push) starts from the plain view
  const [regionsOpen, setRegionsOpen] = useStickyValue('grn', 'regionsOpen', true); // "Compliance by region" open/closed, per browser (9/12)
  const [f, setF] = useSticky('grn', { region: '', offendersOnly: false }, { q: new URLSearchParams(window.location.search).get('q') || '', outlets: new URLSearchParams(window.location.search).get('outlets') || '' });
  const CACHE_KEY = 'grn';
  const push = usePush(session);
  const { updateReady, check: checkForUpdate } = useUpdateCheck();
  useLang(); // re-render when the language changes (hub picker)

  useEffect(() => {
    supabase.auth.getSession().then(({ data: d }) => setSession(d.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  // Last data from this device first (9/12), then the live answer
  const userId = session?.user?.id;
  const [cachedAt, setCachedAt] = useState(0);
  useEffect(() => {
    if (!userId) return;
    const c = readCache(CACHE_KEY, userId);
    if (c) {
      setData((cur) => cur || c.data);
      setCachedAt((cur) => cur || c.at);
    }
  }, [userId, CACHE_KEY]);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const d = await loadAll(session.user.id);
      syncLangFromProfile(d.profile?.preferred_language);
      setData(d);
      setCachedAt(0);
      writeCache(CACHE_KEY, session.user.id, d);
      setError('');
    } catch (e) {
      setError(/JWT|jwt|expired/.test(e.message) ? 'signed_out' : e.message);
    }
  }, [session]);

  useEffect(() => {
    if (!session) return undefined;
    load();
    // refresh only while the tab is on screen (saves Supabase requests), and straight away when it comes back
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), REFRESH_MS);
    const onShow = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onShow);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [session, load]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      if (await checkForUpdate()) return window.location.reload();
      await load();
    } finally {
      setRefreshing(false);
    }
  };
  const pullDistance = usePullToRefresh(handleRefresh);

  // Repeat offenders' outlet / area manager contacts (ops + area managers see the section)
  const [contacts, setContacts] = useState({});
  const offenderKey = (data?.board || []).filter((b) => b.submission_type === TYPE && b.is_repeat_offender).map((b) => b.outlet_id).sort().join(',');
  useEffect(() => {
    if (!offenderKey) return;
    outletContacts(offenderKey.split(','))
      .then((rows) => {
        const m = {};
        for (const r of rows) (m[r.outlet_id] ||= []).push(r);
        setContacts(m);
      })
      .catch(() => setContacts({}));
  }, [offenderKey]);

  // ---------- derived ----------
  const role = data?.profile?.role;
  const isOps = role === 'operations_team';
  const outletBy = useMemo(() => Object.fromEntries((data?.outlets || []).map((o) => [o.outlet_id, o])), [data]);
  const regions = useMemo(() => [...new Set((data?.outlets || []).map((o) => o.region).filter(Boolean))].sort(), [data]);
  useValidPicks(f, setF, { region: regions });
  const linkOutlets = f.outlets ? new Set(f.outlets.split(',').map((c) => c.trim()).filter(Boolean)) : null;
  const inScope = (outletId) => {
    const o = outletBy[outletId];
    if (!o) return false;
    if (f.region && o.region !== f.region) return false;
    if (linkOutlets && !linkOutlets.has(o.code)) return false; // ?outlets= from an alert about several outlets (9/12)
    const q = f.q.trim().toLowerCase();
    return !q || `${o.code} ${o.name}`.toLowerCase().includes(q);
  };

  const type = TYPE;

  const today = localDate();
  // The strip shows the repeat-offender window (rules "…within (days)"), up to yesterday — same days the count uses
  const stripLen = Math.min(MAX_STRIP_DAYS, Math.max(1, data?.rules.find((r) => r.submission_type === TYPE)?.repeat_window_days || 14));
  const days14 = useMemo(() => Array.from({ length: stripLen }, (_, i) => localDate(Date.now() - (stripLen - i) * DAY)), [data, stripLen]);
  // The table = the repeat-offender window (same days the "missed n/d" count uses: today − window … yesterday) + today
  // 15/10: the period picker (7 / 14 / 30 days, remembered on this device); default = the repeat-offender window
  const [pickedDays, setPickedDays] = useState(() => {
    try {
      const n = Number(localStorage.getItem(RANGE_KEY));
      return RANGE_OPTIONS.includes(n) ? n : null;
    } catch {
      return null;
    }
  });
  const shownDays = pickedDays || (RANGE_OPTIONS.includes(stripLen) ? stripLen : 14);
  const pickDays = (n) => {
    setPickedDays(n);
    try {
      localStorage.setItem(RANGE_KEY, String(n));
    } catch {
      /* private mode: this visit only */
    }
  };
  const matrixDays = shownDays + 1;
  const days7 = useMemo(() => Array.from({ length: matrixDays }, (_, i) => localDate(Date.now() - (matrixDays - 1 - i) * DAY)), [data, matrixDays]);
  // Open the table scrolled to today (right edge) the first time data arrives / the day count changes
  const matrixRef = useRef(null);
  useEffect(() => {
    const el = matrixRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [matrixDays, Boolean(data)]);
  const byDay = useMemo(() => {
    const m = {};
    for (const c of data?.checks || []) if (c.submission_type === TYPE) m[`${c.outlet_id}:${c.business_date}`] = c;
    return m;
  }, [data]);
  const checks = (data?.checks || []).filter((c) => c.submission_type === type && inScope(c.outlet_id));
  const board = (data?.board || []).filter((b) => b.submission_type === type && inScope(b.outlet_id));
  const boardBy = Object.fromEntries(board.map((b) => [b.outlet_id, b]));

  const lateDays = data?.rules.find((r) => r.submission_type === TYPE)?.match_after_days ?? 2; // missing after this
  const offenders = board.filter((b) => b.is_repeat_offender)
    .sort((a, b) => b.misses_in_window - a.misses_in_window || a.code.localeCompare(b.code));

  const regionRows = useMemo(() => {
    const m = {};
    for (const b of (data?.board || []).filter((x) => x.submission_type === type)) {
      const r = (m[b.region || 'Unassigned'] ||= { region: b.region || 'Unassigned', expected: 0, onTime: 0, outlets: 0, offenders: 0 });
      r.expected += Number(b.expected_30d || 0);
      r.onTime += Number(b.on_time_30d || 0);
      r.outlets += 1;
      if (b.is_repeat_offender) r.offenders += 1;
    }
    return Object.values(m)
      .map((r) => ({ ...r, pct: r.expected ? (100 * r.onTime) / r.expected : null }))
      .sort((a, b) => (a.pct ?? 101) - (b.pct ?? 101));
  }, [data, type]);

  // How much needs attention for an outlet in the visible days (missing > not keyed)
  const WEIGHT = { missing: 3, pending: 2 };
  const weekWeight = (outletId) => days7.reduce((n, d) => n + (WEIGHT[byDay[`${outletId}:${d}`]?.status] || 0), 0);
  const outletRows = (data?.outlets || [])
    .filter((o) => inScope(o.outlet_id))
    .map((o) => ({ o, b: boardBy[o.outlet_id] }))
    .filter((r) => !f.offendersOnly || r.b?.is_repeat_offender)
    .map((r) => ({ ...r, weight: weekWeight(r.o.outlet_id) }))
    .sort((x, y) => y.weight - x.weight || (x.b?.compliance_pct_30d ?? 101) - (y.b?.compliance_pct_30d ?? 101) || x.o.code.localeCompare(y.o.code));

  // 15/10: "GRN keyed in time" = deliveries keyed on time / deliveries decided, for the outlets listed (filters) and the
  // days shown in the table. Not keyed yet (still in the late window) and excused days don't count either way.
  const DECIDED = ['on_time', 'late', 'keyed_after_missing', 'missing'];
  const listedIds = new Set(outletRows.map((r) => r.o.outlet_id));
  const rangeChecks = checks.filter((c) => listedIds.has(c.outlet_id) && c.business_date >= days7[0] && c.business_date <= today && DECIDED.includes(c.status));
  const rangeOnTime = rangeChecks.filter((c) => c.status === 'on_time').length;
  // 15/10: the other tiles count the same outlets and days too (was: always the last 7 days, all outlets in the filters)
  const inRange = (c) => listedIds.has(c.outlet_id) && c.business_date >= days7[0] && c.business_date <= today;
  const missingNow = checks.filter((c) => c.status === 'missing' && inRange(c));
  const notKeyed = checks.filter((c) => c.status === 'pending' && c.uploads_seen > 0 && inRange(c)); // seen by an upload, still in the late window
  const recovered7 = checks.filter((c) => c.status === 'keyed_after_missing' && inRange(c)).length;

  const chases = (data?.chases || []).filter((c) => !c.outlet_id || inScope(c.outlet_id)); // no outlet = summaries / upload reminders

  // ---------- gate ----------
  if (session === undefined) return <div className="boot" />;
  const noAccess = data && !ROLES.includes(role);
  if (!session || error === 'signed_out' || noAccess) {
    return (
      <div className="gate">
        <div className="card gate-card">
          <img src={`${import.meta.env.BASE_URL}logo.jpeg`} alt="US Pizza" className="gate-logo" />
          <div className="eyebrow">{t('GRN Chaser')}</div>
          <h1>{noAccess ? t('No access') : t('Please sign in')}</h1>
          <p className="muted">
            {noAccess ? t("Your account doesn't have access to the GRN Chaser.") : t('Sign in to the Operations Hub first, then open the GRN Chaser from there.')}
          </p>
          <a className="btn btn-primary block" href={hubHome}>{t('Go to Operations Hub')}</a>
        </div>
      </div>
    );
  }

  const name = data?.profile?.full_name || session.user?.email;
  const pullVisible = pullDistance > 0 || refreshing;
  const rule = data?.rules.find((r) => r.submission_type === TYPE);
  const single = (data?.outlets.length || 0) === 1;

  return (
    <div className="wrap">
      <div
        className={`pull-indicator ${pullVisible ? 'pull-visible' : ''} ${refreshing ? 'pull-refreshing' : ''}`}
        style={pullDistance > 0 ? { transform: `translate(-50%, ${pullDistance}px)`, transition: 'none' } : undefined}
        aria-hidden="true"
      >
        <span className="pull-arrow" style={{ transform: `rotate(${refreshing ? 0 : Math.min(pullDistance / PULL_THRESHOLD, 1) * 180}deg)` }}>{refreshing ? '' : '↓'}</span>
        <span>{refreshing ? t('Refreshing…') : pullDistance >= PULL_THRESHOLD ? t('Release to refresh') : t('Pull to refresh')}</span>
      </div>

      <header className="top">
        <div className="top-row">
          <BackLink hubHome={hubHome} />
          <div className="top-tools">
            <button type="button" className="icon-tool" onClick={handleRefresh} disabled={refreshing} title={t('Refresh')} aria-label={t('Refresh')}>
              <span className={`refresh-icon ${refreshing ? 'spinning' : ''}`} aria-hidden="true">⟳</span>
            </button>
            <span className="ops-bell-slot" />
            <AccountMenu
              name={name}
              detail={data ? `${ROLE[role] ? t(ROLE[role]) : role} · ${data.outlets.length === 1 ? t('1 outlet') : t('{n} outlets', { n: data.outlets.length })}` : t('Signed in')}
              push={push}
              hubHome={hubHome}
              onSignOut={signOutHere}
            >
              <LangSelect />
            </AccountMenu>
          </div>
        </div>
        <div>
          <div className="eyebrow">{t('GRN Chaser')}</div>
          <h1>{t('GRN compliance')}</h1>
          <p className="muted">
            {t("Every outlet purchase order (Codemax Purchases Analysis, all suppliers) checked for a GRN. Outlets that haven't keyed a GRN get chased in their own language; repeat offenders go to the area manager and HOD.")}
          </p>
        </div>
      </header>

      {push.error && <div className="error">{push.error}</div>}
      {updateReady && (
        <div className="update-banner">
          <span>{t('A new version of the GRN Chaser is available.')}</span>
          <button type="button" onClick={() => window.location.reload()}>{t('Update now')}</button>
        </div>
      )}
      {data && (
        <p className="updated muted small">
          {t('Updated {time} · refreshes every minute', { time: hm(new Date(data.loadedAt).toISOString()) })}
          {cachedAt ? ` · ${t('Refreshing…')}` : ''}
          {' · '}{t('Each PO needs a GRN once its delivery date has passed')}
        </p>
      )}
      {error && error !== 'signed_out' && <div className="error">{t("Couldn't load compliance: {error}", { error })}</div>}
      {flash && (
        <div className="flash" role="status"><span>{flash}</span><button type="button" className="link-btn" onClick={() => setFlash('')}>{t('Dismiss')}</button></div>
      )}

      {!data ? (
        <p className="muted">{t('Loading…')}</p>
      ) : (
        <>
          {!rule?.active_from && (
            <div className="waiting">
              <strong>{t('Waiting for data.')}</strong>{' '}
              {t('Nothing is checked or chased for GRNs until a Purchases Analysis General is uploaded.')}
              {isOps ? ` ${t('Upload the Purchases Analysis on the hub home page.')}` : ` ${t('Operations uploads the Purchases Analysis.')}`}
            </div>
          )}

          <div className="tiles">
            <div className="tile">
              <span className="tile-label">{t('GRN keyed in time')}</span>
              <span className="tile-value">{rangeChecks.length ? `${Math.round((100 * rangeOnTime) / rangeChecks.length)}%` : '–'}</span>
              <span className="muted small">
                {rangeChecks.length
                  ? t('{n} of {total} deliveries on time · last {d} days', { n: rangeOnTime, total: rangeChecks.length, d: shownDays })
                  : t('no deliveries decided in the last {d} days', { d: shownDays })}
              </span>
            </div>
            <div className="tile">
              <span className="tile-label">{t('Not keyed yet')}</span><span className="tile-value">{notKeyed.length}</span><span className="muted small">{t('being reminded · missing after the late window ({n} days)', { n: lateDays })}</span>
            </div>
            <div className={`tile ${missingNow.length ? 'tile-alert' : ''}`}>
              <span className="tile-label">{t('Missing · {n} days', { n: shownDays })}</span><span className="tile-value">{missingNow.length}</span><span className="muted small">{t('outlet-days with a PO without a GRN')}</span>
            </div>
            <div className="tile">
              <span className="tile-label">{t('Keyed after missing · {n} days', { n: shownDays })}</span><span className="tile-value">{recovered7}</span><span className="muted small">{t('keyed only after being chased · still a miss')}</span>
            </div>
            <div className={`tile ${offenders.length ? 'tile-alert' : ''}`}>
              <span className="tile-label">{t('Repeat offenders')}</span><span className="tile-value">{offenders.length}</span>
              <span className="muted small">{rule ? t('{n}+ misses or {pct}% missed · {days} days', { n: rule.repeat_threshold, pct: rule.repeat_pct || 50, days: rule.repeat_window_days }) : ''}</span>
            </div>
          </div>

          {(isOps || role === 'area_manager') && offenders.length > 0 && (
            <RepeatOffenders offenders={offenders} outletBy={outletBy} contacts={contacts} rule={rule}
              missDates={(id) => checks.filter((c) => c.outlet_id === id && (c.status === 'missing' || c.status === 'keyed_after_missing') && c.business_date >= days14[0] && c.business_date <= days14[days14.length - 1]).map((c) => c.business_date)} />
          )}

          {!single && (
            <div className="filters" role="group" aria-label={t('Filters')}>
              {regions.length > 1 && (
                <select value={f.region} onChange={(e) => setF((p) => ({ ...p, region: e.target.value }))} aria-label={t('Region')}>
                  <option value="">{t('All regions')}</option>
                  {regions.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              )}
              <input type="search" placeholder={t('Search outlet name or code')} value={f.q} onChange={(e) => setF((p) => ({ ...p, q: e.target.value }))} aria-label={t('Search outlets')} />
              {linkOutlets && (
                <button type="button" className="link-chip" onClick={() => setF((p) => ({ ...p, outlets: '' }))} title={[...linkOutlets].join(', ')}>
                  {t('Showing {n} outlets from the alert', { n: linkOutlets.size })} · {t('Show all outlets')} ✕
                </button>
              )}
              <label className="check small"><input type="checkbox" checked={f.offendersOnly} onChange={(e) => setF((p) => ({ ...p, offendersOnly: e.target.checked }))} /> {t('Repeat offenders only')}</label>
              {anyFilter({ region: f.region, q: f.q, outlets: f.outlets, offendersOnly: f.offendersOnly }) && (
                <button type="button" className="clear-filters" onClick={() => { setF((p) => ({ ...p, region: '', q: '', outlets: '', offendersOnly: false })); clearLinkParams(); }}>
                  ✕ {t('Clear filters')}
                </button>
              )}
            </div>
          )}

          {!single && regionRows.length > 1 && (
            <section className="card">
              <div className={`card-head ${regionsOpen ? '' : 'is-collapsed'}`}>
                <h2 className="fold-head">
                  <button type="button" className="fold-toggle" aria-expanded={regionsOpen} aria-controls="grn-regions" onClick={() => setRegionsOpen((o) => !o)}>
                    <span className="fold-chevron" aria-hidden="true">{regionsOpen ? '▾' : '▸'}</span>
                    {t('Compliance by region')}
                  </button>
                </h2>
                <span className="muted small">
                  {regionsOpen ? t('GRNs keyed on time · last 30 days · lowest first · tap a region to filter') : t('Show')}
                </span>
              </div>
              {regionsOpen && (
              <ul id="grn-regions" className="bars" aria-label={t('On-time rate by region, last 30 days')}>
                {regionRows.map((r) => (
                  <li key={r.region}>
                    <button type="button" className={`bar-row ${f.region === r.region ? 'is-active' : ''}`}
                      onClick={() => setF((p) => ({ ...p, region: p.region === r.region ? '' : r.region }))}
                      title={t('{region}: {pct} on time ({n} of {total}) · {outlets} outlets · {offenders} repeat offenders', { region: regionName(r.region), pct: pct(r.pct), n: r.onTime, total: r.expected, outlets: r.outlets, offenders: r.offenders })}>
                      <span className="bar-label">{regionName(r.region)}</span>
                      <span className="bar-track"><span className="bar-fill" style={{ width: `${r.pct ?? 0}%` }} /></span>
                      <span className="bar-value">{pct(r.pct)}</span>
                      <span className="bar-meta muted small">{r.offenders ? (r.offenders === 1 ? t('1 offender') : t('{n} offenders', { n: r.offenders })) : r.outlets === 1 ? t('1 outlet') : t('{n} outlets', { n: r.outlets })}</span>
                    </button>
                  </li>
                ))}
              </ul>
              )}
            </section>
          )}

          <section className="card">
            <div className="card-head">
              <h2>{single ? t('Your last {n} days', { n: shownDays }) : t('Outlets · last {n} days', { n: shownDays })}</h2>
              <label className="range-pick small">
                {t('Period')}
                <select value={shownDays} onChange={(e) => pickDays(Number(e.target.value))}>
                  {RANGE_OPTIONS.map((n) => <option key={n} value={n}>{t('Last {n} days', { n })}</option>)}
                </select>
              </label>
              <Legend />
            </div>
            {single && outletRows[0] && (
              <div className="single-stats m-single-stats">
                <div><span className="tile-label">{t('On time · 30 days')}</span><strong>{outletRows[0].b?.expected_30d ? pct(outletRows[0].b.compliance_pct_30d) : '–'}</strong></div>
                <div><span className="tile-label">{t('Missed · {n} days', { n: rule?.repeat_window_days || 14 })}</span><strong>{outletRows[0].b ? `${outletRows[0].b.misses_in_window}/${outletRows[0].b.recent_deliveries || 0}` : '–'}</strong>
                  {outletRows[0].b?.is_repeat_offender && <span className="tag-offender">{t('repeat offender')}</span>}</div>
              </div>
            )}
            <div className="table-wrap matrix-wrap" ref={matrixRef}>
              <table className={`matrix ${single ? 'matrix-single' : ''}`}
                style={{ minWidth: OUTLET_COL + matrixDays * DAY_COL }}>
                <thead>
                  <tr>
                    <th scope="col" className="m-outlet">{single ? t('GRN') : t('Outlet')}</th>
                    {days7.map((d, i) => {
                      const [, m, day] = d.split('-').map(Number);
                      return (
                        <th scope="col" key={d} className={`m-day ${d === today ? 'm-today' : ''}`} title={dayName(d)}>
                          {day}{(day === 1 || i === 0) && <small>/{m}</small>}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {outletRows.map(({ o, b }) => (
                    <tr key={o.outlet_id} className="m-first">
                      <th scope="row" className="m-outlet">
                        {single ? t('Goods receive (GRN)') : <><span className="muted">{o.code}</span> {shortName(o.name)}</>}
                        {!single && b?.is_repeat_offender && <span className="tag-offender">{t('repeat offender')}</span>}
                        {!single && <div className="muted small">{regionName(o.region)}</div>}
                        {!single && (
                          <div className="muted small m-stats">
                            {b?.expected_30d ? t('GRN on time {pct} · missed {n}/{d}', { pct: pct(b.compliance_pct_30d), n: b.misses_in_window, d: b.recent_deliveries || 0 }) : t('no data')}
                          </div>
                        )}
                      </th>
                      {days7.map((d) => <MatrixCell key={d} day={d} c={byDay[`${o.outlet_id}:${d}`]} />)}
                    </tr>
                  ))}
                  {outletRows.length === 0 && <tr><td colSpan={matrixDays + 1} className="muted">{t('No outlets match.')}</td></tr>}
                </tbody>
              </table>
            </div>
          </section>

          <PagedSection id="grn-messages" title={t('Messages sent · 7 days')} items={chases.slice(0, 100)}
            note={chases.length === 1 ? t('1 message') : t('{n} messages', { n: chases.length })}
            empty={<p className="muted">{t('No chase messages in the last 7 days.')}</p>}>
            {(shown) => (
              <div className="table-wrap">
                <table className="grid-table log-table">
                  <thead><tr><th scope="col">{t('Sent')}</th><th scope="col">{t('Outlet')}</th><th scope="col">{t('Type')}</th><th scope="col">{t('To')}</th><th scope="col">{t('Message')}</th><th scope="col">{t('Reached')}</th></tr></thead>
                  <tbody>
                    {shown.map((m) => (
                      <tr key={m.id}>
                        <td className="nowrap">{dmhm(m.sent_at)}</td>
                        <td className="nowrap">{m.outlet_id ? outletBy[m.outlet_id]?.code : t('All their outlets')}</td>
                        <td>{m.level === 'escalation' ? <span className="tag-offender">{t('Escalation')}</span> : m.level === 'summary' ? t('Summary') : m.level === 'upload_reminder' ? t('Upload reminder') : t('Chase')}</td>
                        <td className="nowrap">{ROLE[m.recipient_role] ? t(ROLE[m.recipient_role]) : m.recipient_role || '–'} · {LANGUAGE_NAMES[m.language]}</td>
                        <td className="msg"><strong>{m.title}</strong><div className="muted small">{m.body}</div></td>
                        <td>{m.delivered ? <span className="ok-text">{t('Yes')}</span> : <span className="late-text" title={m.error || ''}>{t('No')}{m.error ? ` — ${m.error}` : ''}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </PagedSection>

          {isOps && rule && <OpsSettings rule={rule} onSaved={async (msg) => { setFlash(msg); await load(); }} />}
        </>
      )}
    </div>
  );
}

function RepeatOffenders({ offenders, outletBy, contacts, rule, missDates }) {
  const person = (p) => (
    <div key={`${p.role}-${p.full_name}-${p.email}`} className="contact">
      <strong>{p.full_name || t('(no name)')}</strong>
      {p.phone && <a href={`tel:${p.phone.replace(/\s+/g, '')}`}>{p.phone}</a>}
      {p.email && <a href={`mailto:${p.email}`}>{p.email}</a>}
    </div>
  );
  return (
    <PagedSection id="grn-offenders" className="offenders-card" title={t('Repeat offenders')} items={offenders}
      note={t('{n}+ misses or {pct}% missed · {days} days', { n: rule?.repeat_threshold || 3, pct: rule?.repeat_pct || 50, days: rule?.repeat_window_days || 14 })}>
      {(shown) => (
      <div className="table-wrap">
        <table className="grid-table offenders-table">
          <thead>
            <tr>
              <th scope="col">{t('Outlet')}</th>
              <th scope="col">{t('Missed')}</th>
              <th scope="col">{t('Outlet manager')}</th>
              <th scope="col">{t('Area manager')}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((b) => {
              const o = outletBy[b.outlet_id] || b;
              const cs = contacts[b.outlet_id] || [];
              const oms = cs.filter((p) => p.role === 'outlet_manager');
              const ams = cs.filter((p) => p.role === 'area_manager');
              const dates = missDates(b.outlet_id);
              return (
                <tr key={b.outlet_id}>
                  <th scope="row">
                    <span className="muted">{o.code}</span> {shortName(o.name)}
                    <div className="muted small">{regionName(o.region)}</div>
                  </th>
                  <td>
                    <strong className="late-text">{t('{n} of {d}', { n: b.misses_in_window, d: b.recent_deliveries || 0 })}</strong>
                    {dates.length > 0 && <div className="muted small">{dates.map(dm).join(', ')}</div>}
                  </td>
                  <td>{oms.length ? oms.map(person) : <span className="late-text small">{t('No outlet manager login — nobody is reminded')}</span>}</td>
                  <td>{ams.length ? ams.map(person) : <span className="muted small">{t('None assigned')}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      )}
    </PagedSection>
  );
}

// One day of one check = a coloured box (icon too, never colour alone); the details are in the tooltip
function cellView(c) {
  if (!c) return { cls: 'none', icon: '', text: t('No PO due') };
  const st = STATUS[c.status] || STATUS.pending;
  const bits = [t(statusLabel(c.status))];
  if (c.expected_docs) bits.push(t('{n}/{total} received', { n: c.received_docs, total: c.expected_docs }));
  if (c.missing_refs?.length) bits.push(c.missing_refs.join(', '));
  if (c.submitted_at) bits.push(t('keyed {time}', { time: keyedAt(c) }));
  if (c.status === 'keyed_after_missing' && c.submitted_at) {
    const days = Math.round((Date.parse(c.submitted_at) + 8 * 3600e3 - Date.parse(`${c.business_date}T00:00:00Z`)) / DAY);
    bits.push(t('{n} days late · still counts as a miss', { n: days }));
  }
  if (c.excuse_reason) bits.push(c.excuse_reason);
  return { cls: st.cls, icon: st.cls !== 'good' ? st.icon : '', text: bits.join(' · ') };
}

function MatrixCell({ day, c }) {
  const v = cellView(c);
  const tip = `${dayName(day)} · GRN: ${v.text}`;
  return (
    <td className="m-day">
      <span className={`cell cell-${v.cls}`} title={tip} aria-label={tip}>{v.icon}</span>
    </td>
  );
}

function Legend() {
  return (
    <ul className="legend" aria-label={t('Legend')}>
      {[['good', '', t('Pass / Done')], ['crit', '✕', t('Failed / Missing')], ['recov', '✓', t('Keyed after missing')], ['wait', '·', t('Not keyed yet')], ['off', '–', t('Excused')], ['none', '', t('No PO due')]].map(([cls, icon, label]) => (
        <li key={cls}><span className={`cell cell-${cls}`} aria-hidden="true">{icon}</span>{label}</li>
      ))}
    </ul>
  );
}

function OpsSettings({ rule, onSaved }) {
  // Every PO (Purchases Analysis) needs a GRN; missing once its delivery date + match_after_days has passed
  const [v, setV] = useState({
    match_after_days: rule.match_after_days ?? 3,
    repeat_threshold: rule.repeat_threshold,
    repeat_window_days: rule.repeat_window_days,
    repeat_pct: rule.repeat_pct ?? 50,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setV((p) => ({ ...p, [k]: e.target.type === 'number' ? Number(e.target.value) : e.target.value }));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await saveRule(rule.submission_type, v);
      await onSaved(t('Rules saved. Every day on the board (last 35 days) was re-checked.'));
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <div className="card-head">
        <h2>{t('Rules · {label}', { label: t('Goods receive (GRN)') })}</h2>
      </div>
      <form onSubmit={save}>
        <div className="form-grid form-grid-3">
          <label className="field"><span>{t('Missing after (days past the PO delivery date)')}</span>
            <input type="number" min="0" max="14" value={v.match_after_days} onChange={set('match_after_days')} required />
          </label>
          <label className="field"><span>{t('Repeat offender at (misses)')}</span><input type="number" min="1" max="30" value={v.repeat_threshold} onChange={set('repeat_threshold')} required /></label>
          <label className="field"><span>{t('…or missed (% of PO days)')}</span><input type="number" min="1" max="100" value={v.repeat_pct} onChange={set('repeat_pct')} required /></label>
          <label className="field"><span>{t('…within (days)')}</span><input type="number" min="1" max={MAX_STRIP_DAYS} value={v.repeat_window_days} onChange={set('repeat_window_days')} required /></label>
        </div>
        {err && <div className="error small">{err}</div>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? t('Saving…') : t('Save rules')}</button>
      </form>
      <p className="muted small rules-note">
        {t('Each purchase order in the Purchases Analysis General (any supplier, cancelled POs ignored) needs a GRN. The PO delivery date is only the planned date, so there is no "late": a PO either has a GRN or not. A PO that was never delivered should be cancelled in Codemax.')}
      </p>
      <p className="muted small rules-note">
        {t('No GRN yet = "not keyed yet": the outlet manager gets a reminder every time a Purchases Analysis is uploaded while the GRN is still not keyed. Still no GRN that many days after the delivery date (and a report uploaded after it confirms it) = missing; a repeat offender is then escalated to the area manager and HOD. Keyed only after that = keyed after missing, still a miss. POs older than 7 days are not chased.')}
      </p>
      <p className="muted small rules-note">
        {t('Repeat offender: missing GRNs within the window reach the miss count, or the % of its PO days (the % rule needs at least 2 misses, so one miss never flags an outlet).')}
      </p>
      <p className="muted small rules-note">{t('Message wording in each language is in Supabase:')} <code>grn_chaser.message_templates</code>.</p>
    </section>
  );
}
