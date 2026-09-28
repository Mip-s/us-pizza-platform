import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, HUB_URL } from './supabase.js';
import { usePush, useUpdateCheck, usePullToRefresh, PULL_THRESHOLD } from './hooks.js';
import { loadAll, excuse, saveRule, runNow, localDate, ROLES } from './data.js';

const REFRESH_MS = 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const IN_HUB = window.location.pathname.startsWith('/grn');
const hubHome = IN_HUB ? '/' : HUB_URL;

const ROLE = { operations_team: 'Operations Team', area_manager: 'Area Manager', outlet_manager: 'Outlet Manager' };
const LANG = { en: 'English', ms: 'Melayu', zh: '中文', my: 'မြန်မာ' };
const STATUS = {
  on_time: { label: 'On time', icon: '✓', cls: 'good' },
  late: { label: 'Late', icon: '!', cls: 'warn' },
  missing: { label: 'Missing', icon: '✕', cls: 'crit' },
  excused: { label: 'Excused', icon: '–', cls: 'off' },
  pending: { label: 'Not due yet', icon: '·', cls: 'wait' },
};
const shortName = (n = '') => n.replace(/^US Pizza /, '');
const dm = (ymd) => { const [, m, d] = ymd.split('-').map(Number); return `${d}/${m}`; };
const dayName = (ymd) => new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString('en-MY', { weekday: 'short', day: 'numeric', month: 'short' });
const hm = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-MY', { hour: '2-digit', minute: '2-digit' }) : '');
const dmhm = (iso) => (iso ? new Date(iso).toLocaleString('en-MY', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
// What each check is called on the board
const TYPES = {
  grn: { tab: 'GRN', noun: 'GRN', nounPlural: 'GRNs', source: 'Delivery Order Listing + Store Received Notes', none: 'No delivery' },
  stock_count: { tab: 'Daily stock count', noun: 'stock count', nounPlural: 'stock counts', source: 'daily stock count export', none: 'No count expected' },
};
const pct = (n) => (n == null ? '–' : `${Math.round(Number(n))}%`);

export default function App() {
  const [session, setSession] = useState(undefined);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [flash, setFlash] = useState('');
  const [f, setF] = useState({ region: '', q: '', offendersOnly: false });
  const [pickedType, setPickedType] = useState(null);
  const push = usePush(session);
  const { updateReady, check: checkForUpdate } = useUpdateCheck();

  useEffect(() => {
    supabase.auth.getSession().then(({ data: d }) => setSession(d.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      setData(await loadAll(session.user.id));
      setError('');
    } catch (e) {
      setError(/JWT|jwt|expired/.test(e.message) ? 'signed_out' : e.message);
    }
  }, [session]);

  useEffect(() => {
    if (!session) return undefined;
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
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
  const ruleOf = (t) => data?.rules.find((r) => r.submission_type === t);
  const type = pickedType || (ruleOf('grn')?.active_from || !ruleOf('stock_count')?.active_from ? 'grn' : 'stock_count');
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
          <div className="eyebrow">GRN &amp; Stock Chaser</div>
          <h1>{noAccess ? 'No access' : 'Please sign in'}</h1>
          <p className="muted">
            {noAccess ? "Your account doesn't have access to the GRN & Stock Chaser." : 'Sign in to the Operations Hub first, then open the GRN & Stock Chaser from there.'}
          </p>
          <a className="btn btn-primary block" href={hubHome}>Go to Operations Hub</a>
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
        <span>{refreshing ? 'Refreshing…' : pullDistance >= PULL_THRESHOLD ? 'Release to refresh' : 'Pull to refresh'}</span>
      </div>

      <header className="top">
        <div>
          <a className="back" href={hubHome}>← Operations Hub</a>
          <div className="eyebrow">GRN &amp; Stock Chaser</div>
          <h1>GRN &amp; stock count compliance</h1>
          <p className="muted">
            From the Codemax reports. Outlets that haven't keyed in a GRN or stock count get chased in their own language;
            repeat offenders go to the area manager and HOD.
          </p>
        </div>
        <div className="toolbar">
          <button type="button" className="tool" onClick={handleRefresh} disabled={refreshing}>
            <span className={`refresh-icon ${refreshing ? 'spinning' : ''}`} aria-hidden="true">⟳</span>
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
          {(push.supported || push.needsIosInstall) && (
            <button type="button" className={`tool push-toggle ${push.subscribed ? 'push-on' : ''}`} onClick={push.subscribed ? push.disable : push.enable} disabled={push.busy}
              title={push.needsIosInstall ? 'Add to Home Screen first (iOS requirement)' : push.error || undefined}>
              <span className="push-dot" aria-hidden="true" />
              {push.busy ? 'Working…' : push.subscribed ? 'Alerts on' : push.needsIosInstall ? 'Enable alerts (install first)' : 'Enable alerts'}
            </button>
          )}
          <div className="user-badge">
            <div className="user-avatar" aria-hidden="true">{(name || '?').charAt(0).toUpperCase()}</div>
            <div className="user-text">
              <strong>{name}</strong>
              <small>
                {data ? `${ROLE[role] || role} · ${data.outlets.length} outlet${data.outlets.length === 1 ? '' : 's'} · ${LANG[data.profile?.preferred_language] || 'English'}` : 'Signed in'}
              </small>
            </div>
            <button type="button" className="logout-button" onClick={() => supabase.auth.signOut()}>Sign out</button>
          </div>
        </div>
      </header>

      {push.error && <div className="error">{push.error}</div>}
      {updateReady && (
        <div className="update-banner">
          <span>A new version of the GRN &amp; Stock Chaser is available.</span>
          <button type="button" onClick={() => window.location.reload()}>Update now</button>
        </div>
      )}
      {data && <p className="updated muted small">Updated {hm(new Date(data.loadedAt).toISOString())} · refreshes every minute{rule && ` · ${T.nounPlural} are due ${rule.due_offset_days ? 'the next day' : 'the same day'} by ${rule.due_time.slice(0, 5)}`}</p>}
      {error && error !== 'signed_out' && <div className="error">Couldn't load compliance: {error}</div>}
      {flash && (
        <div className="flash" role="status"><span>{flash}</span><button type="button" className="link-btn" onClick={() => setFlash('')}>Dismiss</button></div>
      )}

      {!data ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <div className="type-tabs" role="tablist" aria-label="Which check">
            {['grn', 'stock_count'].map((t) => (
              <button key={t} type="button" role="tab" aria-selected={type === t} className={`type-tab ${type === t ? 'is-on' : ''}`} onClick={() => setPickedType(t)}>
                {TYPES[t].tab}
                {!ruleOf(t)?.active_from && <span className="muted small"> · no data yet</span>}
              </button>
            ))}
          </div>
          {!rule?.active_from && (
            <div className="waiting">
              <strong>Waiting for data.</strong> Nothing is checked or chased for {T.nounPlural} until the {T.source} start arriving from Codemax
              {type === 'stock_count' ? ' — the Report Center has no outlet stock count report yet.' : '.'}
            </div>
          )}

          <div className="tiles">
            <div className={`tile ${yDue && yOnTime < yDue ? '' : ''}`}>
              <span className="tile-label">Yesterday on time</span>
              <span className="tile-value">{yDue ? `${Math.round((100 * yOnTime) / yDue)}%` : '–'}</span>
              <span className="muted small">{yDue ? `${yOnTime} of ${yDue} outlets · ${dm(yesterday)}` : `${dm(yesterday)} · ${yChecks.length ? 'not due yet' : type === 'grn' ? 'no deliveries' : 'nothing expected'}`}</span>
            </div>
            <div className={`tile ${missingNow.length ? 'tile-alert' : ''}`}>
              <span className="tile-label">Missing now</span><span className="tile-value">{missingNow.length}</span><span className="muted small">{type === 'grn' ? 'deliveries without a received note' : 'past due, not keyed in'}</span>
            </div>
            <div className="tile">
              <span className="tile-label">Late · 7 days</span><span className="tile-value">{late7}</span><span className="muted small">keyed in after the cut-off</span>
            </div>
            <div className={`tile ${offenders.length ? 'tile-alert' : ''}`}>
              <span className="tile-label">Repeat offenders</span><span className="tile-value">{offenders.length}</span>
              <span className="muted small">{rule ? `${rule.repeat_threshold}+ misses in ${rule.repeat_window_days} days` : ''}</span>
            </div>
          </div>

          {!single && (
            <div className="filters" role="group" aria-label="Filters">
              {regions.length > 1 && (
                <select value={f.region} onChange={(e) => setF((p) => ({ ...p, region: e.target.value }))} aria-label="Region">
                  <option value="">All regions</option>
                  {regions.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              )}
              <input type="search" placeholder="Search outlet name or code" value={f.q} onChange={(e) => setF((p) => ({ ...p, q: e.target.value }))} aria-label="Search outlets" />
              <label className="check small"><input type="checkbox" checked={f.offendersOnly} onChange={(e) => setF((p) => ({ ...p, offendersOnly: e.target.checked }))} /> Repeat offenders only</label>
            </div>
          )}

          <section className="card">
            <div className="card-head">
              <h2>Missing now</h2>
              <span className="muted small">repeat offenders first · chased every 3 h (9am–10pm), up to 3 times</span>
            </div>
            {missingNow.length === 0 ? (
              <p className="all-clear"><span className="dot dot-green" aria-hidden="true">✓</span> {type === 'grn' ? 'Every delivery has a store received note.' : 'Every outlet has keyed in its stock count.'}</p>
            ) : (
              <ul className="missing">
                {missingNow.map((c) => (
                  <MissingRow key={c.id} c={c} noun={T.noun} outlet={outletBy[c.outlet_id]} b={boardBy[c.outlet_id]} canExcuse={canExcuse}
                    onExcused={async (msg) => { setFlash(msg); await load(); }} />
                ))}
              </ul>
            )}
          </section>

          {!single && regionRows.length > 1 && (
            <section className="card">
              <div className="card-head">
                <h2>Compliance by region</h2>
                <span className="muted small">{T.nounPlural} keyed on time · last 30 days · lowest first · tap a region to filter</span>
              </div>
              <ul className="bars" aria-label={`On-time ${T.noun} rate by region, last 30 days`}>
                {regionRows.map((r) => (
                  <li key={r.region}>
                    <button type="button" className={`bar-row ${f.region === r.region ? 'is-active' : ''}`}
                      onClick={() => setF((p) => ({ ...p, region: p.region === r.region ? '' : r.region }))}
                      title={`${r.region}: ${pct(r.pct)} on time (${r.onTime} of ${r.expected} counts) · ${r.outlets} outlets · ${r.offenders} repeat offender${r.offenders === 1 ? '' : 's'}`}>
                      <span className="bar-label">{r.region}</span>
                      <span className="bar-track"><span className="bar-fill" style={{ width: `${r.pct ?? 0}%` }} /></span>
                      <span className="bar-value">{pct(r.pct)}</span>
                      <span className="bar-meta muted small">{r.offenders ? `${r.offenders} offender${r.offenders === 1 ? '' : 's'}` : `${r.outlets} outlet${r.outlets === 1 ? '' : 's'}`}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="card">
            <div className="card-head">
              <h2>{single ? 'Your last 14 days' : 'Outlets'}</h2>
              <Legend />
            </div>
            {single ? (
              <SingleOutlet row={outletRows[0]} days14={days14} byOutletDay={byOutletDay} rule={rule} none={T.none} />
            ) : (
            <div className="table-wrap">
              <table className="grid-table outlets-table">
                <thead>
                  <tr>
                    <th scope="col">Outlet</th>
                    <th scope="col">On time · 30 d</th>
                    <th scope="col">Last 14 days <span className="muted">({dm(days14[0])}–{dm(days14[13])})</span></th>
                    <th scope="col">Misses · {rule?.repeat_window_days || 14} d</th>
                  </tr>
                </thead>
                <tbody>
                  {outletRows.map(({ o, b }) => (
                    <tr key={o.outlet_id}>
                      <th scope="row">
                        <span className="muted">{o.code}</span> {shortName(o.name)}
                        {b?.is_repeat_offender && <span className="tag-offender">repeat offender</span>}
                        <div className="muted small">{o.region}</div>
                      </th>
                      <td className="num">{b?.expected_30d ? pct(b.compliance_pct_30d) : <span className="muted">no data</span>}</td>
                      <td>
                        <div className="strip" role="list" aria-label={`${o.code} last 14 days`}>
                          {days14.map((d) => {
                            const c = byOutletDay[`${o.outlet_id}:${d}`];
                            const s = STATUS[c?.status];
                            const tip = `${dayName(d)}: ${s ? s.label : T.none.toLowerCase()}${c?.expected_docs ? ` · ${c.received_docs}/${c.expected_docs} received` : ''}${c?.submitted_at ? ` · keyed ${dmhm(c.submitted_at)}` : ''}${c?.excuse_reason ? ` · ${c.excuse_reason}` : ''}`;
                            return <span key={d} role="listitem" className={`cell cell-${s?.cls || 'none'}`} title={tip} aria-label={tip}>{s && s.cls !== 'good' ? s.icon : ''}</span>;
                          })}
                        </div>
                      </td>
                      <td className="num">{b ? `${b.misses_in_window}` : '–'}</td>
                    </tr>
                  ))}
                  {outletRows.length === 0 && <tr><td colSpan={4} className="muted">No outlets match.</td></tr>}
                </tbody>
              </table>
            </div>
            )}
          </section>

          <section className="card">
            <div className="card-head"><h2>Messages sent · 7 days</h2><span className="muted small">{chases.length} message{chases.length === 1 ? '' : 's'}</span></div>
            {chases.length === 0 ? (
              <p className="muted">No chase messages in the last 7 days.</p>
            ) : (
              <div className="table-wrap">
                <table className="grid-table log-table">
                  <thead><tr><th scope="col">Sent</th><th scope="col">Outlet</th><th scope="col">Type</th><th scope="col">To</th><th scope="col">Message</th><th scope="col">Reached</th></tr></thead>
                  <tbody>
                    {chases.slice(0, 100).map((m) => (
                      <tr key={m.id}>
                        <td className="nowrap">{dmhm(m.sent_at)}</td>
                        <td className="nowrap">{outletBy[m.outlet_id]?.code}</td>
                        <td>{m.level === 'escalation' ? <span className="tag-offender">Escalation</span> : 'Chase'}</td>
                        <td className="nowrap">{ROLE[m.recipient_role] || m.recipient_role || '–'} · {LANG[m.language]}</td>
                        <td className="msg"><strong>{m.title}</strong><div className="muted small">{m.body}</div></td>
                        <td>{m.delivered ? <span className="ok-text">Yes</span> : <span className="late-text" title={m.error || ''}>No{m.error ? ` — ${m.error}` : ''}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {isOps && rule && <OpsSettings key={type} rule={rule} label={T.tab} onSaved={async (msg) => { setFlash(msg); await load(); }} />}
        </>
      )}
    </div>
  );
}

function SingleOutlet({ row, days14, byOutletDay, rule, none }) {
  if (!row) return null;
  const { o, b } = row;
  return (
    <div className="single">
      <div className="single-stats">
        <div><span className="tile-label">On time · 30 days</span><strong>{b?.expected_30d ? pct(b.compliance_pct_30d) : '–'}</strong></div>
        <div><span className="tile-label">Misses · {rule?.repeat_window_days || 14} days</span><strong>{b ? b.misses_in_window : '–'}</strong>
          {b?.is_repeat_offender && <span className="tag-offender">repeat offender</span>}</div>
      </div>
      <ol className="day-list" aria-label={`${o.code} last 14 days`}>
        {[...days14].reverse().map((d) => {
          const c = byOutletDay[`${o.outlet_id}:${d}`];
          const st = STATUS[c?.status];
          return (
            <li key={d}>
              <span className={`cell cell-${st?.cls || 'none'}`} aria-hidden="true">{st && st.cls !== 'good' ? st.icon : ''}</span>
              <span className="day-name">{dayName(d)}</span>
              <span className="muted small">{st ? st.label : none}{c?.expected_docs ? ` · ${c.received_docs} of ${c.expected_docs} deliveries received` : ''}{c?.submitted_at ? ` · keyed ${dmhm(c.submitted_at)}` : ''}{c?.excuse_reason ? ` · ${c.excuse_reason}` : ''}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Legend() {
  return (
    <ul className="legend" aria-label="Legend">
      {['on_time', 'late', 'missing', 'excused', 'pending'].map((k) => (
        <li key={k}><span className={`cell cell-${STATUS[k].cls}`} aria-hidden="true">{STATUS[k].cls !== 'good' ? STATUS[k].icon : ''}</span>{STATUS[k].label}</li>
      ))}
    </ul>
  );
}

function MissingRow({ c, noun, outlet, b, canExcuse, onExcused }) {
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
      await onExcused(`${outlet?.code} ${dm(c.business_date)} excused.`);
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
          {b?.is_repeat_offender && <span className="tag-offender">repeat offender · {b.misses_in_window} misses</span>}
          <div className="muted small">
            {c.expected_docs
              ? <>GRN for deliveries on {dayName(c.business_date)} · {c.received_docs} of {c.expected_docs} received{c.missing_refs?.length ? <> · missing <strong>{c.missing_refs.join(', ')}</strong></> : ''}</>
              : <>{noun === 'stock count' ? 'Stock count' : noun} for {dayName(c.business_date)}</>}
            {' '}· due {dmhm(c.due_at)} · {outlet?.region}
          </div>
        </div>
        <div className="miss-side small">
          <div>{c.chase_count ? `Chased ${c.chase_count}×${c.last_chased_at ? ` · last ${hm(c.last_chased_at)}` : ''}` : 'Not chased yet'}</div>
          {c.escalated_at && <div className="late-text">Escalated {hm(c.escalated_at)}</div>}
          {canExcuse && <button type="button" className="link-btn" onClick={() => setOpen((v) => !v)}>Excuse</button>}
        </div>
      </div>
      {open && (
        <form className="inline-form" onSubmit={submit}>
          <label className="field field-wide"><span>Why is this excused?</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Codemax down / outlet closed for renovation" maxLength={300} required />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy || !reason.trim()}>Excuse</button>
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
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [run, setRun] = useState('');
  const set = (k) => (e) => setV((p) => ({ ...p, [k]: e.target.type === 'number' || k === 'due_offset_days' ? Number(e.target.value) : e.target.value }));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await saveRule(rule.submission_type, v);
      await onSaved('Rules saved. New due times apply to days not checked yet.');
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  const runCheck = async () => {
    setRun('Running…');
    try {
      const r = await runNow();
      setRun(`Done: ${r.missing} missing · ${r.chased} chased · ${r.escalated} escalated · ${r.delivered}/${r.messages} messages reached a phone.`);
      await onSaved('Check finished.');
    } catch (e2) {
      setRun(`Couldn't run: ${e2.message}`);
    }
  };
  return (
    <section className="card">
      <div className="card-head">
        <h2>Rules · {label}</h2>
        <button type="button" className="tool" onClick={runCheck}>Run check + chase now</button>
      </div>
      {run && <p className="muted small">{run}</p>}
      <form onSubmit={save}>
        <div className="form-grid form-grid-3">
          <label className="field"><span>Due</span>
            <select value={v.due_offset_days} onChange={set('due_offset_days')}>
              <option value={0}>{rule.frequency === 'per_delivery' ? 'Same day as delivery' : 'Same day'}</option><option value={1}>{rule.frequency === 'per_delivery' ? 'Day after delivery' : 'Next day'}</option>
            </select>
          </label>
          <label className="field"><span>By (MYT)</span><input type="time" value={v.due_time} onChange={set('due_time')} required /></label>
          <label className="field"><span>Escalate after (hours past due)</span><input type="number" min="0" max="48" value={v.escalate_after_hours} onChange={set('escalate_after_hours')} required /></label>
          <label className="field"><span>Repeat offender at (misses)</span><input type="number" min="1" max="30" value={v.repeat_threshold} onChange={set('repeat_threshold')} required /></label>
          <label className="field"><span>…within (days)</span><input type="number" min="1" max="90" value={v.repeat_window_days} onChange={set('repeat_window_days')} required /></label>
        </div>
        {err && <div className="error small">{err}</div>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save rules'}</button>
      </form>
      <p className="muted small rules-note">Message wording in each language is in Supabase: <code>grn_chaser.message_templates</code>.</p>
    </section>
  );
}
