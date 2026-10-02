import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase, HUB_URL } from './supabase.js';
import { usePush, useUpdateCheck, usePullToRefresh, PULL_THRESHOLD } from './hooks.js';
import { loadAll, excuse, saveRule, localDate, ROLES, outletContacts } from './data.js';
import LangSelect from './LangSelect.jsx';
import Upload from './Upload.jsx';
import { t, useLang, locale, syncLangFromProfile, LANGUAGE_NAMES } from './i18n.js';

const REFRESH_MS = 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const IN_HUB = window.location.pathname.startsWith('/grn');
const hubHome = IN_HUB ? '/' : HUB_URL;

const ROLE = { operations_team: 'Operations Team', area_manager: 'Area Manager', outlet_manager: 'Outlet Manager' };
const STATUS = {
  on_time: { label: 'On time', icon: '✓', cls: 'good' },
  late: { label: 'Late', icon: '!', cls: 'warn' },
  missing: { label: 'Missing', icon: '✕', cls: 'crit' },
  excused: { label: 'Excused', icon: '–', cls: 'off' },
  pending: { label: 'Not keyed yet', icon: '·', cls: 'wait' },
  // GRN keyed after the delivery was already missing: no longer chased, still counts as a miss
  keyed_after_missing: { label: 'Keyed after missing', icon: '✓', cls: 'recov' },
};
const shortName = (n = '') => n.replace(/^US Pizza /, '');
const dm = (ymd) => { const [, m, d] = ymd.split('-').map(Number); return `${d}/${m}`; };
const dayName = (ymd) => new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
const hm = (iso) => (iso ? new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '');
const dmhm = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
// The board shows the GRN check only (stock counts are paused; their rules stay in grn_chaser.rules)
const TYPE = 'grn';
const MAX_STRIP_DAYS = 31; // the day strip (and so the repeat-offender window) is capped at a month
const GRN_LABEL = { on_time: 'Done', late: 'Late', missing: 'Missing', pending: 'Not keyed yet' };
const statusLabel = (status) => GRN_LABEL[status] || STATUS[status]?.label || status;
// GRN report has the GRN date only (no time) -> the MYT day
const keyedAt = (c) => dm(new Date(Date.parse(c.submitted_at) + 8 * 3600e3).toISOString().slice(0, 10));
const pct = (n) => (n == null ? '–' : `${Math.round(Number(n))}%`);
const regionName = (r) => (!r || r === 'Unassigned' ? t('Unassigned') : r);
// The outlet table: one block per outlet, a row per check, one column per day of the repeat-offender window
// (rules "…within (days)", max a month) with today on the right; scrolls sideways, outlet + check stay put
const DAY_COL = 24; // px per day column (one coloured box per day — 31 days fit without scrolling on a laptop)
const OUTLET_COL = 190;
const KIND_COL = 140;
const KINDS = [
  { type: 'opening_count', label: 'Opening stock count' },
  { type: 'closing_count', label: 'Close stock count' },
  { type: 'grn', label: 'Goods receive (GRN)' },
];

export default function App() {
  const [session, setSession] = useState(undefined);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [flash, setFlash] = useState('');
  const [f, setF] = useState(() => ({ region: '', q: new URLSearchParams(window.location.search).get('q') || '', offendersOnly: false })); // ?q= from the hub
  const push = usePush(session);
  const { updateReady, check: checkForUpdate } = useUpdateCheck();
  useLang(); // re-render when the language changes (hub picker)

  useEffect(() => {
    supabase.auth.getSession().then(({ data: d }) => setSession(d.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const d = await loadAll(session.user.id);
      syncLangFromProfile(d.profile?.preferred_language);
      setData(d);
      setError('');
    } catch (e) {
      setError(/JWT|jwt|expired/.test(e.message) ? 'signed_out' : e.message);
    }
  }, [session]);

  useEffect(() => {
    if (!session) return undefined;
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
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
  const canExcuse = isOps || role === 'area_manager';
  const outletBy = useMemo(() => Object.fromEntries((data?.outlets || []).map((o) => [o.outlet_id, o])), [data]);
  const regions = useMemo(() => [...new Set((data?.outlets || []).map((o) => o.region).filter(Boolean))].sort(), [data]);
  const inScope = (outletId) => {
    const o = outletBy[outletId];
    if (!o) return false;
    if (f.region && o.region !== f.region) return false;
    const q = f.q.trim().toLowerCase();
    return !q || `${o.code} ${o.name}`.toLowerCase().includes(q);
  };

  const type = TYPE;

  const today = localDate();
  const yesterday = localDate(Date.now() - DAY);
  // The strip shows the repeat-offender window (rules "…within (days)"), up to yesterday — same days the count uses
  const stripLen = Math.min(MAX_STRIP_DAYS, Math.max(1, data?.rules.find((r) => r.submission_type === TYPE)?.repeat_window_days || 14));
  const days14 = useMemo(() => Array.from({ length: stripLen }, (_, i) => localDate(Date.now() - (stripLen - i) * DAY)), [data, stripLen]);
  // The table = the repeat-offender window (same days the "missed n/d" count uses: today − window … yesterday) + today
  const matrixDays = stripLen + 1;
  const days7 = useMemo(() => Array.from({ length: matrixDays }, (_, i) => localDate(Date.now() - (matrixDays - 1 - i) * DAY)), [data, matrixDays]);
  // Open the table scrolled to today (right edge) the first time data arrives / the day count changes
  const matrixRef = useRef(null);
  useEffect(() => {
    const el = matrixRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [matrixDays, Boolean(data)]);
  const byKind = useMemo(() => {
    const m = {};
    for (const c of data?.checks || []) m[`${c.outlet_id}:${c.submission_type}:${c.business_date}`] = c;
    return m;
  }, [data]);
  const ruleBy = useMemo(() => Object.fromEntries((data?.rules || []).map((r) => [r.submission_type, r])), [data]);
  const checks = (data?.checks || []).filter((c) => c.submission_type === type && inScope(c.outlet_id));
  const board = (data?.board || []).filter((b) => b.submission_type === type && inScope(b.outlet_id));
  const boardBy = Object.fromEntries(board.map((b) => [b.outlet_id, b]));

  const yChecks = checks.filter((c) => c.business_date === yesterday && c.status !== 'excused');
  const yOnTime = yChecks.filter((c) => c.status === 'on_time').length;
  const yDue = yChecks.filter((c) => c.status !== 'pending').length;
  // Open GRNs of the last week: missing (reached the upload limit) first, then not keyed yet; repeat offenders first
  const week = localDate(Date.now() - 7 * DAY);
  const openNow = checks
    .filter((c) => (c.status === 'missing' || (c.status === 'pending' && c.uploads_seen > 0)) && c.business_date >= week)
    .sort((a, b) => Number(b.status === 'missing') - Number(a.status === 'missing')
      || Number(boardBy[b.outlet_id]?.is_repeat_offender || 0) - Number(boardBy[a.outlet_id]?.is_repeat_offender || 0)
      || a.business_date.localeCompare(b.business_date));
  const missingNow = openNow.filter((c) => c.status === 'missing');
  const notKeyed = openNow.filter((c) => c.status === 'pending');
  const lateDays = data?.rules.find((r) => r.submission_type === TYPE)?.match_after_days ?? 2; // missing after this
  const late7 = checks.filter((c) => c.status === 'late' && c.business_date >= localDate(Date.now() - 7 * DAY)).length;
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

  // How much needs attention for an outlet in the visible week (missing / failed > not keyed > late)
  const WEIGHT = { missing: 3, pending: 2, late: 1 };
  const weekWeight = (outletId) => KINDS.reduce((sum, k) => sum + days7.reduce((n, d) => n + (WEIGHT[byKind[`${outletId}:${k.type}:${d}`]?.status] || 0), 0), 0);
  const outletRows = (data?.outlets || [])
    .filter((o) => inScope(o.outlet_id))
    .map((o) => ({ o, b: boardBy[o.outlet_id] }))
    .filter((r) => !f.offendersOnly || r.b?.is_repeat_offender)
    .map((r) => ({ ...r, weight: weekWeight(r.o.outlet_id) }))
    .sort((x, y) => y.weight - x.weight || (x.b?.compliance_pct_30d ?? 101) - (y.b?.compliance_pct_30d ?? 101) || x.o.code.localeCompare(y.o.code));

  const chases = (data?.chases || []).filter((c) => !c.outlet_id || inScope(c.outlet_id)); // no outlet = summaries / upload reminders

  // ---------- gate ----------
  if (session === undefined) return <div className="boot" />;
  const noAccess = data && !ROLES.includes(role);
  if (!session || error === 'signed_out' || noAccess) {
    return (
      <div className="gate">
        <div className="card gate-card">
          <img src={`${import.meta.env.BASE_URL}logo.jpeg`} alt="US Pizza" className="gate-logo" />
          <div className="eyebrow">{t('GRN & Stock Chaser')}</div>
          <h1>{noAccess ? t('No access') : t('Please sign in')}</h1>
          <p className="muted">
            {noAccess ? t("Your account doesn't have access to the GRN & Stock Chaser.") : t('Sign in to the Operations Hub first, then open the GRN & Stock Chaser from there.')}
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
        <div>
          <a className="back" href={hubHome}>{t('← Operations Hub')}</a>
          <div className="eyebrow">{t('GRN & Stock Chaser')}</div>
          <h1>{t('GRN compliance')}</h1>
          <p className="muted">
            {t("Warehouse deliveries (Codemax delivery orders) checked against the GRNs outlets keyed in. Outlets that haven't keyed a GRN get chased in their own language; repeat offenders go to the area manager and HOD.")}
          </p>
        </div>
        <div className="toolbar">
          <button type="button" className="tool" onClick={handleRefresh} disabled={refreshing}>
            <span className={`refresh-icon ${refreshing ? 'spinning' : ''}`} aria-hidden="true">⟳</span>
            {refreshing ? t('Refreshing…') : t('Refresh')}
          </button>
          {(push.supported || push.needsIosInstall) && (
            <button type="button" className={`tool push-toggle ${push.subscribed ? 'push-on' : ''}`} onClick={push.subscribed ? push.disable : push.enable} disabled={push.busy}
              title={push.needsIosInstall ? t('Add to Home Screen first (iOS requirement)') : push.error || undefined}>
              <span className="push-dot" aria-hidden="true" />
              {push.busy ? t('Working…') : push.subscribed ? t('Alerts on') : push.needsIosInstall ? t('Enable alerts (install first)') : t('Enable alerts')}
            </button>
          )}
          <div className="user-badge">
            <div className="user-avatar" aria-hidden="true">{(name || '?').charAt(0).toUpperCase()}</div>
            <div className="user-text">
              <strong>{name}</strong>
              <small>
                {data ? `${ROLE[role] ? t(ROLE[role]) : role} · ${data.outlets.length === 1 ? t('1 outlet') : t('{n} outlets', { n: data.outlets.length })} · ${LANGUAGE_NAMES[data.profile?.preferred_language] || 'English'}` : t('Signed in')}
              </small>
            </div>
            <LangSelect />
            <button type="button" className="logout-button" onClick={() => supabase.auth.signOut({ scope: 'local' })}>{t('Sign out')}</button>
          </div>
        </div>
      </header>

      {push.error && <div className="error">{push.error}</div>}
      {updateReady && (
        <div className="update-banner">
          <span>{t('A new version of the GRN & Stock Chaser is available.')}</span>
          <button type="button" onClick={() => window.location.reload()}>{t('Update now')}</button>
        </div>
      )}
      {data && (
        <p className="updated muted small">
          {t('Updated {time} · refreshes every minute', { time: hm(new Date(data.loadedAt).toISOString()) })}
          {' · '}{t('GRNs are keyed in on the day of delivery')}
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
              {t('Nothing is checked or chased for GRNs until a Delivery Order Listing and a Purchases Analysis General are uploaded.')}
              {isOps ? ` ${t('Use "Upload Codemax reports" below.')}` : ` ${t('Operations uploads the Codemax reports.')}`}
            </div>
          )}

          <div className="tiles">
            <div className={`tile ${yDue && yOnTime < yDue ? '' : ''}`}>
              <span className="tile-label">{t('Yesterday on time')}</span>
              <span className="tile-value">{yDue ? `${Math.round((100 * yOnTime) / yDue)}%` : '–'}</span>
              <span className="muted small">{yDue ? `${t('{n} of {total} outlets', { n: yOnTime, total: yDue })} · ${dm(yesterday)}` : `${dm(yesterday)} · ${yChecks.length ? t('not due yet') : t('no deliveries')}`}</span>
            </div>
            <div className="tile">
              <span className="tile-label">{t('Not keyed yet')}</span><span className="tile-value">{notKeyed.length}</span><span className="muted small">{t('being reminded · missing after the late window ({n} days)', { n: lateDays })}</span>
            </div>
            <div className={`tile ${missingNow.length ? 'tile-alert' : ''}`}>
              <span className="tile-label">{t('Missing · 7 days')}</span><span className="tile-value">{missingNow.length}</span><span className="muted small">{t('deliveries without a GRN')}</span>
            </div>
            <div className="tile">
              <span className="tile-label">{t('Late · 7 days')}</span><span className="tile-value">{late7}</span><span className="muted small">{t('keyed in after the delivery day')}</span>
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

          {isOps && <Upload onImported={async (msg) => { setFlash(msg); await load(); }} />}

          {!single && (
            <div className="filters" role="group" aria-label={t('Filters')}>
              {regions.length > 1 && (
                <select value={f.region} onChange={(e) => setF((p) => ({ ...p, region: e.target.value }))} aria-label={t('Region')}>
                  <option value="">{t('All regions')}</option>
                  {regions.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              )}
              <input type="search" placeholder={t('Search outlet name or code')} value={f.q} onChange={(e) => setF((p) => ({ ...p, q: e.target.value }))} aria-label={t('Search outlets')} />
              <label className="check small"><input type="checkbox" checked={f.offendersOnly} onChange={(e) => setF((p) => ({ ...p, offendersOnly: e.target.checked }))} /> {t('Repeat offenders only')}</label>
            </div>
          )}

          <section className="card">
            <div className="card-head">
              <h2>{t('Waiting for a GRN')}</h2>
              <span className="muted small">{t('last 7 days · one reminder per upload day · missing after the late window ({n} days)', { n: lateDays })}</span>
            </div>
            {openNow.length === 0 ? (
              <p className="all-clear"><span className="dot dot-green" aria-hidden="true">✓</span> {t('Every delivery has a GRN.')}</p>
            ) : (
              <ul className="missing">
                {openNow.map((c) => (
                  <MissingRow key={c.id} c={c} lateDays={lateDays} outlet={outletBy[c.outlet_id]} b={boardBy[c.outlet_id]} canExcuse={canExcuse}
                    onExcused={async (msg) => { setFlash(msg); await load(); }} />
                ))}
              </ul>
            )}
          </section>

          {!single && regionRows.length > 1 && (
            <section className="card">
              <div className="card-head">
                <h2>{t('Compliance by region')}</h2>
                <span className="muted small">
                  {t('GRNs keyed on time · last 30 days · lowest first · tap a region to filter')}
                </span>
              </div>
              <ul className="bars" aria-label={t('On-time rate by region, last 30 days')}>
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
            </section>
          )}

          <section className="card">
            <div className="card-head">
              <h2>{single ? t('Your last {n} days', { n: stripLen }) : t('Outlets · last {n} days', { n: stripLen })}</h2>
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
                style={{ minWidth: (single ? 0 : OUTLET_COL) + KIND_COL + matrixDays * DAY_COL }}>
                <thead>
                  <tr>
                    {!single && <th scope="col" className="m-outlet">{t('Outlet')}</th>}
                    <th scope="col" className="m-kind">{t('Check')}</th>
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
                  {outletRows.map(({ o, b }) => KINDS.map((k, i) => (
                    <tr key={`${o.outlet_id}:${k.type}`} className={i === 0 ? 'm-first' : ''}>
                      {!single && i === 0 && (
                        <th scope="rowgroup" rowSpan={KINDS.length} className="m-outlet">
                          <span className="muted">{o.code}</span> {shortName(o.name)}
                          {b?.is_repeat_offender && <span className="tag-offender">{t('repeat offender')}</span>}
                          <div className="muted small">{regionName(o.region)}</div>
                          <div className="muted small m-stats">
                            {b?.expected_30d ? t('GRN on time {pct} · missed {n}/{d}', { pct: pct(b.compliance_pct_30d), n: b.misses_in_window, d: b.recent_deliveries || 0 }) : t('no data')}
                          </div>
                        </th>
                      )}
                      <th scope="row" className="m-kind">{t(k.label)}</th>
                      {k.type !== 'grn' && !ruleBy[k.type]?.enabled ? (
                        <td colSpan={matrixDays} className="m-off"><span className="muted small">{t('Not tracked yet')}</span></td>
                      ) : days7.map((d) => (
                        <MatrixCell key={d} day={d} kind={k} c={byKind[`${o.outlet_id}:${k.type}:${d}`]} />
                      ))}
                    </tr>
                  )))}
                  {outletRows.length === 0 && <tr><td colSpan={matrixDays + 2} className="muted">{t('No outlets match.')}</td></tr>}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            <div className="card-head"><h2>{t('Messages sent · 7 days')}</h2><span className="muted small">{chases.length === 1 ? t('1 message') : t('{n} messages', { n: chases.length })}</span></div>
            {chases.length === 0 ? (
              <p className="muted">{t('No chase messages in the last 7 days.')}</p>
            ) : (
              <div className="table-wrap">
                <table className="grid-table log-table">
                  <thead><tr><th scope="col">{t('Sent')}</th><th scope="col">{t('Outlet')}</th><th scope="col">{t('Type')}</th><th scope="col">{t('To')}</th><th scope="col">{t('Message')}</th><th scope="col">{t('Reached')}</th></tr></thead>
                  <tbody>
                    {chases.slice(0, 100).map((m) => (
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
          </section>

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
    <section className="card offenders-card">
      <div className="card-head">
        <h2>{t('Repeat offenders')}</h2>
        <span className="muted small">{t('{n}+ misses or {pct}% missed · {days} days', { n: rule?.repeat_threshold || 3, pct: rule?.repeat_pct || 50, days: rule?.repeat_window_days || 14 })}</span>
      </div>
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
            {offenders.map((b) => {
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
    </section>
  );
}

// One day of one check = a coloured box (icon too, never colour alone); the details are in the tooltip
function cellView(type, c) {
  if (!c) return { cls: 'none', icon: '', text: type === 'grn' ? t('No delivery') : t('No count') };
  const st = STATUS[c.status] || STATUS.pending;
  const word = type === 'grn' ? t(statusLabel(c.status)) : t(COUNT_LABEL[c.status] || statusLabel(c.status));
  const bits = [word];
  if (type === 'grn') {
    if (c.expected_docs) bits.push(t('{n}/{total} received', { n: c.received_docs, total: c.expected_docs }));
    if (c.missing_refs?.length) bits.push(c.missing_refs.join(', '));
    if (c.submitted_at) bits.push(t('keyed {time}', { time: keyedAt(c) }));
    if (c.status === 'keyed_after_missing' && c.submitted_at) {
      const days = Math.round((Date.parse(c.submitted_at) + 8 * 3600e3 - Date.parse(`${c.business_date}T00:00:00Z`)) / DAY);
      bits.push(t('{n} days late · still counts as a miss', { n: days }));
    }
  } else if (c.submitted_at) {
    bits.push(hm(c.submitted_at));
  }
  if (c.excuse_reason) bits.push(c.excuse_reason);
  return { cls: st.cls, icon: st.cls !== 'good' ? st.icon : '', text: bits.join(' · ') };
}
const COUNT_LABEL = { on_time: 'Pass', late: 'Late', missing: 'Failed', pending: 'Not counted yet' };

function MatrixCell({ day, kind, c }) {
  const v = cellView(kind.type, c);
  const tip = `${dayName(day)} · ${t(kind.label)}: ${v.text}`;
  return (
    <td className="m-day">
      <span className={`cell cell-${v.cls}`} title={tip} aria-label={tip}>{v.icon}</span>
    </td>
  );
}

function Legend() {
  return (
    <ul className="legend" aria-label={t('Legend')}>
      {[['good', '', t('Pass / Done')], ['warn', '!', t('Late')], ['crit', '✕', t('Failed / Missing')], ['recov', '✓', t('Keyed after missing')], ['wait', '·', t('Not keyed yet')], ['off', '–', t('Excused')], ['none', '', t('No delivery')]].map(([cls, icon, label]) => (
        <li key={cls}><span className={`cell cell-${cls}`} aria-hidden="true">{icon}</span>{label}</li>
      ))}
    </ul>
  );
}

function MissingRow({ c, outlet, b, canExcuse, onExcused, lateDays }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await excuse(c.id, reason.trim());
      await onExcused(t('{code} {day} excused.', { code: outlet?.code, day: dm(c.business_date) }));
    } catch (e2) {
      setErr(e2.message);
      setBusy(false);
    }
  };
  return (
    <li className={`miss ${b?.is_repeat_offender ? 'miss-repeat' : ''}`}>
      <div className="miss-main">
        <div>
          <strong><span className="muted">{outlet?.code}</span> {shortName(outlet?.name)}</strong>
          {b?.is_repeat_offender && <span className="tag-offender">{t('repeat offender · {n} of {d} missed in {days} days', { n: b.misses_in_window, d: b.recent_deliveries || 0, days: b.repeat_window_days || 14 })}</span>}
          <div className="muted small">
            {c.status === 'missing'
              ? <span className="late-text"><strong>{t('Missing')}</strong></span>
              : <span>{t('Not keyed yet · missing after {day}', { day: dm(localDate(Date.parse(`${c.business_date}T12:00:00+08:00`) + lateDays * DAY)) })}</span>}
            {' · '}{t('GRN for deliveries on {day}', { day: dayName(c.business_date) })}
            {c.missing_refs?.length ? <> · {t('no GRN for')} <strong>{c.missing_refs.join(', ')}</strong></> : ''}
            {' '}· {regionName(outlet?.region)}
          </div>
        </div>
        <div className="miss-side small">
          <div>{c.chase_count ? `${t('Reminded {n}×', { n: c.chase_count })}${c.last_chased_at ? ` · ${t('last {time}', { time: dmhm(c.last_chased_at) })}` : ''}` : t('Not reminded yet')}</div>
          {c.escalated_at && <div className="late-text">{t('Escalated {time}', { time: hm(c.escalated_at) })}</div>}
          {canExcuse && <button type="button" className="link-btn" onClick={() => setOpen((v) => !v)}>{t('Excuse')}</button>}
        </div>
      </div>
      {open && (
        <form className="inline-form" onSubmit={submit}>
          <label className="field field-wide"><span>{t('Why is this excused?')}</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('e.g. Codemax down / outlet closed for renovation')} maxLength={300} required />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy || !reason.trim()}>{t('Excuse')}</button>
          {err && <div className="error small field-wide">{err}</div>}
        </form>
      )}
    </li>
  );
}

function OpsSettings({ rule, onSaved }) {
  // GRN: each shipped DO is matched to a warehouse GRN at the same outlet by day (the GRN report has dates only)
  const [v, setV] = useState({
    match_before_days: rule.match_before_days ?? 1,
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
          <label className="field"><span>{t('GRN may be dated up to (days before the DO)')}</span>
            <input type="number" min="0" max="7" value={v.match_before_days} onChange={set('match_before_days')} required />
          </label>
          <label className="field"><span>{t('Counts as late up to (days after the DO)')}</span>
            <input type="number" min="0" max="14" value={v.match_after_days} onChange={set('match_after_days')} required />
          </label>
          <div className="form-gap" aria-hidden="true" />
          <label className="field"><span>{t('Repeat offender at (misses)')}</span><input type="number" min="1" max="30" value={v.repeat_threshold} onChange={set('repeat_threshold')} required /></label>
          <label className="field"><span>{t('…or missed (% of deliveries)')}</span><input type="number" min="1" max="100" value={v.repeat_pct} onChange={set('repeat_pct')} required /></label>
          <label className="field"><span>{t('…within (days)')}</span><input type="number" min="1" max={MAX_STRIP_DAYS} value={v.repeat_window_days} onChange={set('repeat_window_days')} required /></label>
        </div>
        {err && <div className="error small">{err}</div>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? t('Saving…') : t('Save rules')}</button>
      </form>
      <p className="muted small rules-note">
        {t('Each shipped delivery order needs a GRN from its supplier at the same outlet: on or before the delivery day = on time, within the late window = late. The supplier for each delivery source (warehouse, central kitchen…) is set in Supabase: grn_chaser.delivery_sources.')}
      </p>
      <p className="muted small rules-note">
        {t('No GRN yet = "not keyed yet": the outlet manager gets one reminder each day a GRN report is uploaded (max 3). Still no GRN once the late window is over (and a report uploaded after it confirms it) = missing; a repeat offender is then escalated to the area manager and HOD. Deliveries older than 7 days are missing and not chased.')}
      </p>
      <p className="muted small rules-note">
        {t('Repeat offender: missing GRNs (late ones don\'t count) within the window reach the miss count, or the % of its deliveries (the % rule needs at least 2 misses, so one miss never flags an outlet).')}
      </p>
      <p className="muted small rules-note">{t('Message wording in each language is in Supabase:')} <code>grn_chaser.message_templates</code>.</p>
    </section>
  );
}
