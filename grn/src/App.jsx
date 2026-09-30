import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, HUB_URL } from './supabase.js';
import { usePush, useUpdateCheck, usePullToRefresh, PULL_THRESHOLD } from './hooks.js';
import { loadAll, excuse, saveRule, runNow, localDate, ROLES } from './data.js';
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
  pending: { label: 'Not due yet', icon: '·', cls: 'wait' },
};
const shortName = (n = '') => n.replace(/^US Pizza /, '');
const dm = (ymd) => { const [, m, d] = ymd.split('-').map(Number); return `${d}/${m}`; };
const dayName = (ymd) => new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
const hm = (iso) => (iso ? new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '');
const dmhm = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
// The checks on the board (tabs), in order. Stock counts are judged by a time window (rules.frequency = 'window').
const TYPES = {
  grn: { tab: 'Goods receive (GRN)', none: 'No delivery' },
  opening_count: { tab: 'Opening stock count', none: 'No check' },
  closing_count: { tab: 'Close stock count', none: 'No check' },
};
const TYPE_KEYS = Object.keys(TYPES);
const isCount = (type) => type === 'opening_count' || type === 'closing_count';
// Status wording: stock counts PASS / FAILED (with why), GRN done / late / missing
const COUNT_LABEL = { on_time: 'Pass', late: 'Failed · outside window', missing: 'Failed · not counted' };
const GRN_LABEL = { on_time: 'Done', late: 'Late', missing: 'Missing' };
const statusLabel = (type, status) => (isCount(type) ? COUNT_LABEL : GRN_LABEL)[status] || STATUS[status]?.label || status;
// GRN report has the GRN date only (no time)
const keyedAt = (c) => (c.submission_type === 'grn' ? dm(new Date(Date.parse(c.submitted_at) + 8 * 3600e3).toISOString().slice(0, 10)) : dmhm(c.submitted_at)); // MYT day
const pct = (n) => (n == null ? '–' : `${Math.round(Number(n))}%`);
const regionName = (r) => (!r || r === 'Unassigned' ? t('Unassigned') : r);
// "GRNs are due the next day by 10:00" — whole sentences so each language can order them its own way
const dueText = (type, rule) => {
  const time = rule.due_time.slice(0, 5);
  if (type === 'grn') {
    if (!rule.due_offset_days && time >= '23:59') return t('GRNs are keyed in on the day of delivery');
    return rule.due_offset_days ? t('GRNs are due the next day by {time}', { time }) : t('GRNs are due the same day by {time}', { time });
  }
  const win = { from: (rule.window_start || '').slice(0, 5), to: time };
  return type === 'opening_count' ? t('Opening count window {from}–{to}', win) : t('Close count window {from}–{to}', win);
};

export default function App() {
  const [session, setSession] = useState(undefined);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [flash, setFlash] = useState('');
  const [f, setF] = useState(() => ({ region: '', q: new URLSearchParams(window.location.search).get('q') || '', offendersOnly: false })); // ?q= from the hub
  const [pickedType, setPickedType] = useState(null);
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

  // Which check the board shows: the one picked, else the one that has data (GRN first)
  const ruleOf = (ty) => data?.rules.find((r) => r.submission_type === ty);
  // Paused checks (rules.enabled = false) are hidden; ops still see them so they can switch them back on
  const shownTypes = TYPE_KEYS.filter((k) => ruleOf(k)?.enabled || (isOps && ruleOf(k)));
  const type = (shownTypes.includes(pickedType) && pickedType) || shownTypes.find((k) => ruleOf(k)?.active_from) || shownTypes[0] || 'grn';
  const T = TYPES[type];

  const today = localDate();
  const yesterday = localDate(Date.now() - DAY);
  const days14 = useMemo(() => Array.from({ length: 14 }, (_, i) => localDate(Date.now() - (14 - i) * DAY)), [data]); // up to yesterday
  const checks = (data?.checks || []).filter((c) => c.submission_type === type && inScope(c.outlet_id));
  const byOutletDay = useMemo(() => {
    const m = {};
    for (const c of data?.checks || []) if (c.submission_type === type) m[`${c.outlet_id}:${c.business_date}`] = c;
    return m;
  }, [data, type]);
  const board = (data?.board || []).filter((b) => b.submission_type === type && inScope(b.outlet_id));
  const boardBy = Object.fromEntries(board.map((b) => [b.outlet_id, b]));

  const yChecks = checks.filter((c) => c.business_date === yesterday && c.status !== 'excused');
  const yOnTime = yChecks.filter((c) => c.status === 'on_time').length;
  const yDue = yChecks.filter((c) => c.status !== 'pending').length;
  const missingNow = checks
    .filter((c) => c.status === 'missing' && c.business_date >= localDate(Date.now() - 2 * DAY))
    .sort((a, b) => Number(boardBy[b.outlet_id]?.is_repeat_offender || 0) - Number(boardBy[a.outlet_id]?.is_repeat_offender || 0) || a.due_at.localeCompare(b.due_at));
  const late7 = checks.filter((c) => c.status === 'late' && c.business_date >= localDate(Date.now() - 7 * DAY)).length;
  const offenders = board.filter((b) => b.is_repeat_offender);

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

  const outletRows = (data?.outlets || [])
    .filter((o) => inScope(o.outlet_id))
    .map((o) => ({ o, b: boardBy[o.outlet_id] }))
    .filter((r) => !f.offendersOnly || r.b?.is_repeat_offender)
    .sort((x, y) => (x.b?.compliance_pct_30d ?? 101) - (y.b?.compliance_pct_30d ?? 101) || x.o.code.localeCompare(y.o.code));

  const chases = (data?.chases || []).filter((c) => inScope(c.outlet_id));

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
  const rule = ruleOf(type);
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
          <h1>{t('GRN & stock count compliance')}</h1>
          <p className="muted">
            {t("From the Codemax reports. Outlets that haven't keyed in a GRN or stock count get chased in their own language; repeat offenders go to the area manager and HOD.")}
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
          {rule && ` · ${dueText(type, rule)}`}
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
          <div className="type-tabs" role="tablist" aria-label={t('Which check')}>
            {shownTypes.map((ty) => (
              <button key={ty} type="button" role="tab" aria-selected={type === ty} className={`type-tab ${type === ty ? 'is-on' : ''}`} onClick={() => setPickedType(ty)}>
                {t(TYPES[ty].tab)}
                {!ruleOf(ty)?.enabled ? <span className="muted small"> · {t('paused')}</span>
                  : !ruleOf(ty)?.active_from && <span className="muted small"> · {t('no data yet')}</span>}
              </button>
            ))}
          </div>
          {!rule?.active_from && (
            <div className="waiting">
              <strong>{t('Waiting for data.')}</strong>{' '}
              {type === 'grn'
                ? t('Nothing is checked or chased for GRNs until a Delivery Order Listing and a GRN Report Summary are uploaded.')
                : t('Nothing is checked or chased for stock counts until a Stock Movement Details export with the stock count rows is uploaded.')}
              {isOps ? ` ${t('Use "Upload Codemax reports" below.')}` : ` ${t('Operations uploads the Codemax reports.')}`}
            </div>
          )}

          <div className="tiles">
            <div className={`tile ${yDue && yOnTime < yDue ? '' : ''}`}>
              <span className="tile-label">{t('Yesterday on time')}</span>
              <span className="tile-value">{yDue ? `${Math.round((100 * yOnTime) / yDue)}%` : '–'}</span>
              <span className="muted small">{yDue ? `${t('{n} of {total} outlets', { n: yOnTime, total: yDue })} · ${dm(yesterday)}` : `${dm(yesterday)} · ${yChecks.length ? t('not due yet') : type === 'grn' ? t('no deliveries') : t('nothing expected')}`}</span>
            </div>
            <div className={`tile ${missingNow.length ? 'tile-alert' : ''}`}>
              <span className="tile-label">{t('Missing now')}</span><span className="tile-value">{missingNow.length}</span><span className="muted small">{type === 'grn' ? t('deliveries without a GRN') : t('window closed, not counted')}</span>
            </div>
            <div className="tile">
              <span className="tile-label">{isCount(type) ? t('Outside window · 7 days') : t('Late · 7 days')}</span><span className="tile-value">{late7}</span><span className="muted small">{isCount(type) ? t('counted, but not in the window') : t('keyed in after the delivery day')}</span>
            </div>
            <div className={`tile ${offenders.length ? 'tile-alert' : ''}`}>
              <span className="tile-label">{t('Repeat offenders')}</span><span className="tile-value">{offenders.length}</span>
              <span className="muted small">{rule ? t('{n}+ misses in {days} days', { n: rule.repeat_threshold, days: rule.repeat_window_days }) : ''}</span>
            </div>
          </div>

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
              <h2>{t('Missing now')}</h2>
              <span className="muted small">{t('repeat offenders first · chased every 3 h (9am–10pm), up to 3 times')}</span>
            </div>
            {missingNow.length === 0 ? (
              <p className="all-clear"><span className="dot dot-green" aria-hidden="true">✓</span> {type === 'grn' ? t('Every delivery has a GRN.') : t('Every outlet did this count.')}</p>
            ) : (
              <ul className="missing">
                {missingNow.map((c) => (
                  <MissingRow key={c.id} c={c} outlet={outletBy[c.outlet_id]} b={boardBy[c.outlet_id]} canExcuse={canExcuse}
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
                  {type === 'grn'
                    ? t('GRNs keyed on time · last 30 days · lowest first · tap a region to filter')
                    : t('Stock counts keyed on time · last 30 days · lowest first · tap a region to filter')}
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
              <h2>{single ? t('Your last 14 days') : t('Outlets')}</h2>
              <Legend type={type} />
            </div>
            {single ? (
              <SingleOutlet row={outletRows[0]} days14={days14} byOutletDay={byOutletDay} rule={rule} none={T.none} type={type} />
            ) : (
            <div className="table-wrap">
              <table className="grid-table outlets-table">
                <thead>
                  <tr>
                    <th scope="col">{t('Outlet')}</th>
                    <th scope="col">{t('On time · 30 d')}</th>
                    <th scope="col">{t('Last 14 days')} <span className="muted">({dm(days14[0])}–{dm(days14[13])})</span></th>
                    <th scope="col">{t('Misses · {n} d', { n: rule?.repeat_window_days || 14 })}</th>
                  </tr>
                </thead>
                <tbody>
                  {outletRows.map(({ o, b }) => (
                    <tr key={o.outlet_id}>
                      <th scope="row">
                        <span className="muted">{o.code}</span> {shortName(o.name)}
                        {b?.is_repeat_offender && <span className="tag-offender">{t('repeat offender')}</span>}
                        <div className="muted small">{regionName(o.region)}</div>
                      </th>
                      <td className="num">{b?.expected_30d ? pct(b.compliance_pct_30d) : <span className="muted">{t('no data')}</span>}</td>
                      <td>
                        <div className="strip" role="list" aria-label={t('{code} last 14 days', { code: o.code })}>
                          {days14.map((d) => {
                            const c = byOutletDay[`${o.outlet_id}:${d}`];
                            const s = STATUS[c?.status];
                            const tip = `${dayName(d)}: ${s ? t(statusLabel(type, c.status)) : t(T.none)}${c?.expected_docs ? ` · ${t('{n}/{total} received', { n: c.received_docs, total: c.expected_docs })}` : ''}${c?.submitted_at ? ` · ${t('keyed {time}', { time: keyedAt(c) })}` : ''}${c?.excuse_reason ? ` · ${c.excuse_reason}` : ''}`;
                            return <span key={d} role="listitem" className={`cell cell-${s?.cls || 'none'}`} title={tip} aria-label={tip}>{s && s.cls !== 'good' ? s.icon : ''}</span>;
                          })}
                        </div>
                      </td>
                      <td className="num">{b ? `${b.misses_in_window}` : '–'}</td>
                    </tr>
                  ))}
                  {outletRows.length === 0 && <tr><td colSpan={4} className="muted">{t('No outlets match.')}</td></tr>}
                </tbody>
              </table>
            </div>
            )}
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
                        <td className="nowrap">{outletBy[m.outlet_id]?.code}</td>
                        <td>{m.level === 'escalation' ? <span className="tag-offender">{t('Escalation')}</span> : t('Chase')}</td>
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

          {isOps && rule && <OpsSettings key={type} rule={rule} label={t(T.tab)} onSaved={async (msg) => { setFlash(msg); await load(); }} />}
        </>
      )}
    </div>
  );
}

function SingleOutlet({ row, days14, byOutletDay, rule, none, type }) {
  if (!row) return null;
  const { o, b } = row;
  return (
    <div className="single">
      <div className="single-stats">
        <div><span className="tile-label">{t('On time · 30 days')}</span><strong>{b?.expected_30d ? pct(b.compliance_pct_30d) : '–'}</strong></div>
        <div><span className="tile-label">{t('Misses · {n} days', { n: rule?.repeat_window_days || 14 })}</span><strong>{b ? b.misses_in_window : '–'}</strong>
          {b?.is_repeat_offender && <span className="tag-offender">{t('repeat offender')}</span>}</div>
      </div>
      <ol className="day-list" aria-label={t('{code} last 14 days', { code: o.code })}>
        {[...days14].reverse().map((d) => {
          const c = byOutletDay[`${o.outlet_id}:${d}`];
          const st = STATUS[c?.status];
          return (
            <li key={d}>
              <span className={`cell cell-${st?.cls || 'none'}`} aria-hidden="true">{st && st.cls !== 'good' ? st.icon : ''}</span>
              <span className="day-name">{dayName(d)}</span>
              <span className="muted small">{st ? t(statusLabel(type, c.status)) : t(none)}{c?.expected_docs ? ` · ${t('{n} of {total} deliveries received', { n: c.received_docs, total: c.expected_docs })}` : ''}{c?.submitted_at ? ` · ${t('keyed {time}', { time: keyedAt(c) })}` : ''}{c?.excuse_reason ? ` · ${c.excuse_reason}` : ''}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Legend({ type }) {
  return (
    <ul className="legend" aria-label={t('Legend')}>
      {['on_time', 'late', 'missing', 'excused', 'pending'].map((k) => (
        <li key={k}><span className={`cell cell-${STATUS[k].cls}`} aria-hidden="true">{STATUS[k].cls !== 'good' ? STATUS[k].icon : ''}</span>{t(statusLabel(type, k))}</li>
      ))}
    </ul>
  );
}

function MissingRow({ c, outlet, b, canExcuse, onExcused }) {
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
          {b?.is_repeat_offender && <span className="tag-offender">{t('repeat offender · {n} misses', { n: b.misses_in_window })}</span>}
          <div className="muted small">
            {c.expected_docs
              ? <>{t('GRN for deliveries on {day}', { day: dayName(c.business_date) })} · {t('{n} of {total} received', { n: c.received_docs, total: c.expected_docs })}{c.missing_refs?.length ? <> · {t('missing')} <strong>{c.missing_refs.join(', ')}</strong></> : ''}</>
              : <>{t('{type} for {day}', { type: t(TYPES[c.submission_type]?.tab || c.submission_type), day: dayName(c.business_date) })}{c.submitted_at ? <> · <span className="late-text">{t('counted {time} (outside window)', { time: dmhm(c.submitted_at) })}</span></> : ''}</>}
            {' '}· {isCount(c.submission_type) ? t('window closed {time}', { time: dmhm(c.due_at) }) : t('due {time}', { time: dmhm(c.due_at) })} · {regionName(outlet?.region)}
          </div>
        </div>
        <div className="miss-side small">
          <div>{c.chase_count ? `${t('Chased {n}×', { n: c.chase_count })}${c.last_chased_at ? ` · ${t('last {time}', { time: hm(c.last_chased_at) })}` : ''}` : t('Not chased yet')}</div>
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

function OpsSettings({ rule, label, onSaved }) {
  const [v, setV] = useState({
    due_time: rule.due_time.slice(0, 5), due_offset_days: rule.due_offset_days, repeat_threshold: rule.repeat_threshold,
    repeat_window_days: rule.repeat_window_days, escalate_after_hours: rule.escalate_after_hours,
    ...(rule.frequency === 'window' ? { window_start: (rule.window_start || '00:00').slice(0, 5) } : {}),
    // GRN: matched to delivery orders by outlet + day (the GRN report has dates only, no times)
    ...(rule.frequency === 'per_delivery'
      ? { grn_supplier: rule.grn_supplier || 'MY US FOOD SDN BHD', match_before_days: rule.match_before_days ?? 1, match_after_days: rule.match_after_days ?? 3 }
      : {}),
  });
  const isWindow = rule.frequency === 'window';
  const isGrn = rule.frequency === 'per_delivery';
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [run, setRun] = useState('');
  const set = (k) => (e) => setV((p) => ({ ...p, [k]: e.target.type === 'number' || k === 'due_offset_days' ? Number(e.target.value) : e.target.value }));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      // A window that ends at or before it starts runs past midnight (close count 22:00–03:00)
      await saveRule(rule.submission_type, isWindow ? { ...v, due_offset_days: v.due_time <= v.window_start ? 1 : 0 } : v);
      await onSaved(isGrn ? t('Rules saved. The last 7 days were re-checked.') : t('Rules saved. New due times apply to days not checked yet.'));
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  const runCheck = async () => {
    setRun(t('Running…'));
    try {
      const r = await runNow();
      setRun(t('Done: {missing} missing · {chased} chased · {escalated} escalated · {delivered}/{messages} messages reached a phone.', r));
      await onSaved(t('Check finished.'));
    } catch (e2) {
      setRun(t("Couldn't run: {error}", { error: e2.message }));
    }
  };
  return (
    <section className="card">
      <div className="card-head">
        <h2>{t('Rules · {label}', { label })}</h2>
        <button type="button" className="tool" onClick={runCheck}>{t('Run check + chase now')}</button>
      </div>
      {run && <p className="muted small">{run}</p>}
      <form onSubmit={save}>
        <div className="form-grid form-grid-3">
          {isGrn ? (
            <>
              <label className="field field-wide"><span>{t('Warehouse supplier (as printed in the GRN report)')}</span>
                <input value={v.grn_supplier} onChange={set('grn_supplier')} required maxLength={120} />
              </label>
              <label className="field"><span>{t('GRN may be dated up to (days before the DO)')}</span>
                <input type="number" min="0" max="7" value={v.match_before_days} onChange={set('match_before_days')} required />
              </label>
              <label className="field"><span>{t('Counts as late up to (days after the DO)')}</span>
                <input type="number" min="0" max="14" value={v.match_after_days} onChange={set('match_after_days')} required />
              </label>
            </>
          ) : isWindow ? (
            <>
              <label className="field"><span>{t('Window from (MYT)')}</span><input type="time" value={v.window_start} onChange={set('window_start')} required /></label>
              <label className="field"><span>{t('Window to (MYT)')}</span><input type="time" value={v.due_time} onChange={set('due_time')} required /></label>
            </>
          ) : (
            <>
              <label className="field"><span>{t('Due')}</span>
                <select value={v.due_offset_days} onChange={set('due_offset_days')}>
                  <option value={0}>{rule.frequency === 'per_delivery' ? t('Same day as delivery') : t('Same day')}</option><option value={1}>{rule.frequency === 'per_delivery' ? t('Day after delivery') : t('Next day')}</option>
                </select>
              </label>
              <label className="field"><span>{t('By (MYT)')}</span><input type="time" value={v.due_time} onChange={set('due_time')} required /></label>
            </>
          )}
          <label className="field"><span>{isWindow ? t('Escalate after (hours after the window)') : t('Escalate after (hours past due)')}</span><input type="number" min="0" max="48" value={v.escalate_after_hours} onChange={set('escalate_after_hours')} required /></label>
          <label className="field"><span>{t('Repeat offender at (misses)')}</span><input type="number" min="1" max="30" value={v.repeat_threshold} onChange={set('repeat_threshold')} required /></label>
          <label className="field"><span>{t('…within (days)')}</span><input type="number" min="1" max="90" value={v.repeat_window_days} onChange={set('repeat_window_days')} required /></label>
        </div>
        {err && <div className="error small">{err}</div>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? t('Saving…') : t('Save rules')}</button>
      </form>
      {isGrn && (
        <p className="muted small rules-note">
          {t('Each shipped delivery order needs a GRN from this supplier at the same outlet: on or before the delivery day = on time, within the late window = late, none = missing (chased from the next morning).')}
        </p>
      )}
      <p className="muted small rules-note">{t('Message wording in each language is in Supabase:')} <code>grn_chaser.message_templates</code>.</p>
    </section>
  );
}
