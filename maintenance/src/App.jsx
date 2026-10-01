import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, HUB_URL } from './supabase.js';
import { usePush, useUpdateCheck, usePullToRefresh, PULL_THRESHOLD } from './hooks.js';
import { loadAll, saveTechnician, startLive, ROLES, REPORTER_ROLES } from './data.js';
import { ROLE, STATUS, duration, hoursUntil, when, money, shortName } from './format.js';
import { t, useLang, locale, syncLangFromProfile } from './i18n.js';
import ReportFault from './ReportFault.jsx';
import LangSelect from './LangSelect.jsx';
import FaultCard from './FaultCard.jsx';
import Technicians from './Technicians.jsx';

const REFRESH_MS = 60 * 1000;

// Inside the hub the page lives at /maintenance; "back" goes to the hub home on the same site.
const IN_HUB = window.location.pathname.startsWith('/maintenance');
const hubHome = IN_HUB ? '/' : HUB_URL;

const INTRO = {
  operations_team: 'Approve repairs, send the right technician, and keep every fault on the clock.',
  area_manager: 'Faults at your outlets: report, approve normal repairs, and confirm fixes.',
  outlet_manager: 'Report broken equipment and confirm when it has been fixed.',
  technician: 'Your repair jobs. Set your ETA, check in when you arrive, and mark the job fixed.',
  central_kitchen: 'Oven, fridge and freezer breakdowns at every outlet — stock at risk. You get an alert as soon as one is reported.',
};

// What needs this person first
function priorityFor(role, techId) {
  const needsMe = (f) =>
    role === 'technician' ? f.technician_id === techId && f.status !== 'fixed' :
    REPORTER_ROLES.includes(role) ? f.status === 'fixed' || (role === 'area_manager' && f.status === 'reported' && f.urgency === 'normal') :
    ['reported', 'approved'].includes(f.status);
  return (a, b) =>
    Number(needsMe(b)) - Number(needsMe(a)) ||
    (a.urgency === 'urgent' ? 0 : 1) - (b.urgency === 'urgent' ? 0 : 1) ||
    (Date.parse(a.sla_due_at) - Date.parse(b.sla_due_at) || 0) || // urgent: nearest fix-by first (normal faults have none)
    Date.parse(a.reported_at) - Date.parse(b.reported_at);
}

export default function App() {
  const [session, setSession] = useState(undefined); // undefined = checking
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [reporting, setReporting] = useState(false);
  const [flash, setFlash] = useState('');
  const [live, setLive] = useState(false);
  // ?q= (from a push or the HOD panel) pre-fills the search, e.g. #12
  const [f, setF] = useState(() => ({ region: '', outlet: '', urgency: '', status: '', q: new URLSearchParams(window.location.search).get('q') || '' }));
  const push = usePush(session);
  const { updateReady, check: checkForUpdate } = useUpdateCheck();
  useLang(); // re-render when the language changes (hub picker)
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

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

  // Live: anyone's change (report, approve, assign, fixed, confirm…) shows up for everyone watching.
  // Several rows change per action, so reload once after a short pause. The minute refresh stays as a backup.
  useEffect(() => {
    if (!session) return undefined;
    let timer;
    const stop = startLive({
      onFaultsChanged: () => {
        clearTimeout(timer);
        timer = setTimeout(load, 400);
      },
      onStatus: setLive,
    });
    return () => {
      clearTimeout(timer);
      stop();
      setLive(false);
    };
  }, [session, load]);

  // live countdowns
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30 * 1000);
    return () => clearInterval(timer);
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      if (await checkForUpdate()) {
        window.location.reload();
        return;
      }
      await load();
      setNow(Date.now());
    } finally {
      setRefreshing(false);
    }
  };
  const pullDistance = usePullToRefresh(handleRefresh);

  // directory = every outlet's code/name (display only); data.outlets = outlets this user works with
  const outletById = useMemo(() => Object.fromEntries((data?.directory || []).map((o) => [o.outlet_id, o])), [data]);
  const typeById = useMemo(() => Object.fromEntries((data?.types || []).map((ty) => [ty.asset_type, ty])), [data]);
  const regions = useMemo(() => [...new Set((data?.outlets || []).map((o) => o.region).filter(Boolean))].sort(), [data]);

  const role = data?.profile?.role;
  const viewer = { role, techId: data?.myTechId || null };

  const inScope = (outletId) => {
    if (f.outlet && outletId !== f.outlet) return false;
    if (f.region && outletById[outletId]?.region !== f.region) return false;
    return true;
  };
  const scopedOpen = (data?.open || []).filter((x) => inScope(x.outlet_id));
  const openList = scopedOpen
    .filter((x) => !f.urgency || x.urgency === f.urgency)
    .filter((x) => !f.status || (f.status === 'overdue' ? !x.fixed_at && hoursUntil(x.sla_due_at, now) < 0 : x.status === f.status))
    .filter((x) => {
      const q = f.q.trim().toLowerCase();
      return !q || `#${x.fault_no} ${x.description} ${x.asset_label} ${x.asset_type_label} ${x.outlet_code} ${x.outlet_name} ${x.technician_name || ''}`.toLowerCase().includes(q);
    })
    .sort(priorityFor(role, viewer.techId));
  const closed = (data?.closed || []).filter((x) => inScope(x.outlet_id));

  const active = scopedOpen.filter((x) => x.status !== 'fixed');
  const urgentCount = active.filter((x) => x.urgency === 'urgent').length;
  const overdueCount = active.filter((x) => hoursUntil(x.sla_due_at, now) < 0).length;
  const toConfirm = scopedOpen.filter((x) => x.status === 'fixed').length;
  const awaiting = scopedOpen.filter((x) => x.status === 'reported' && (role !== 'area_manager' || x.urgency === 'normal')).length;

  // ---------- not signed in / no access ----------
  if (session === undefined) return <div className="boot" />;
  const noAccess = data && !ROLES.includes(role);
  if (!session || error === 'signed_out' || noAccess) {
    return (
      <div className="gate">
        <div className="card gate-card">
          <img src={`${import.meta.env.BASE_URL}logo.jpeg`} alt="US Pizza" className="gate-logo" />
          <div className="eyebrow">{t('Maintenance Tracker')}</div>
          <h1>{noAccess ? t('No access') : t('Please sign in')}</h1>
          <p className="muted">
            {noAccess
              ? t("Your account doesn't have access to the Maintenance Tracker.")
              : t('Sign in to the Operations Hub first, then open the Maintenance Tracker from there.')}
          </p>
          <a className="btn btn-primary block" href={hubHome}>{t('Go to Operations Hub')}</a>
        </div>
      </div>
    );
  }

  const isOps = role === 'operations_team';
  const isTech = role === 'technician';
  const canReport = REPORTER_ROLES.includes(role);
  const me = isTech ? data?.technicians.find((x) => x.id === viewer.techId) : null;
  const name = data?.profile?.full_name || me?.name || session.user?.email;
  const pullVisible = pullDistance > 0 || refreshing;
  const clock = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

  const setAvailable = async (v) => {
    try {
      await saveTechnician({ id: me.id, is_available: v });
      await load();
    } catch (e) {
      setFlash(t("Couldn't update: {error}", { error: e.message }));
    }
  };

  const tiles = isTech
    ? [
        { label: t('My open jobs'), value: active.length, sub: t('assigned to you') },
        { label: t('Urgent'), value: urgentCount, sub: t('ovens, fridges, freezers'), alert: urgentCount > 0 },
        { label: t('Overdue'), value: overdueCount, sub: t('past fix-by time'), alert: overdueCount > 0 },
        { label: t('Waiting for outlet'), value: toConfirm, sub: t('you marked fixed') },
      ]
    : [
        { label: t('Open faults'), value: active.length, sub: t('not fixed yet') },
        { label: t('Urgent'), value: urgentCount, sub: t('ovens, fridges, freezers'), alert: urgentCount > 0 },
        { label: t('Overdue'), value: overdueCount, sub: t('past fix-by time'), alert: overdueCount > 0 },
        canReport
          ? { label: t('To confirm'), value: toConfirm, sub: t('technician says fixed'), alert: toConfirm > 0 }
          : { label: t('Awaiting approval'), value: awaiting, sub: t('need your OK'), alert: false },
      ];

  return (
    <div className="wrap">
      <div
        className={`pull-indicator ${pullVisible ? 'pull-visible' : ''} ${refreshing ? 'pull-refreshing' : ''}`}
        style={pullDistance > 0 ? { transform: `translate(-50%, ${pullDistance}px)`, transition: 'none' } : undefined}
        aria-hidden="true"
      >
        <span className="pull-arrow" style={{ transform: `rotate(${refreshing ? 0 : Math.min(pullDistance / PULL_THRESHOLD, 1) * 180}deg)` }}>
          {refreshing ? '' : '↓'}
        </span>
        <span>{refreshing ? t('Refreshing…') : pullDistance >= PULL_THRESHOLD ? t('Release to refresh') : t('Pull to refresh')}</span>
      </div>

      <header className="top">
        <div>
          <a className="back" href={hubHome}>{t('← Operations Hub')}</a>
          <div className="eyebrow">{t('Maintenance Tracker')}</div>
          <h1>{isTech ? t('My repair jobs') : t('Equipment faults')}</h1>
          <p className="muted">{t(INTRO[role] || INTRO.outlet_manager)}</p>
        </div>
        <div className="toolbar">
          <button type="button" className="tool" onClick={handleRefresh} disabled={refreshing} title={t('Refresh faults now')}>
            <span className={`refresh-icon ${refreshing ? 'spinning' : ''}`} aria-hidden="true">⟳</span>
            {refreshing ? t('Refreshing…') : t('Refresh')}
          </button>
          {(push.supported || push.needsIosInstall) && (
            <button
              type="button"
              className={`tool push-toggle ${push.subscribed ? 'push-on' : ''}`}
              onClick={push.subscribed ? push.disable : push.enable}
              disabled={push.busy}
              title={push.needsIosInstall ? t('Add to Home Screen first (iOS requirement)') : push.error || undefined}
            >
              <span className="push-dot" aria-hidden="true" />
              {push.busy ? t('Working…') : push.subscribed ? t('Alerts on') : push.needsIosInstall ? t('Enable alerts (install first)') : t('Enable alerts')}
            </button>
          )}
          <div className="user-badge">
            <div className="user-avatar" aria-hidden="true">{(name || '?').charAt(0).toUpperCase()}</div>
            <div className="user-text">
              <strong>{name}</strong>
              <small>
                {!data
                  ? t('Signed in')
                  : isTech
                    ? `${t(ROLE.technician)}${me?.company ? ` · ${me.company}` : ''}`
                    : `${ROLE[role] ? t(ROLE[role]) : role} · ${data.outlets.length === 1 ? t('1 outlet') : t('{n} outlets', { n: data.outlets.length })}`}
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
          <span>{t('A new version of the Maintenance Tracker is available.')}</span>
          <button type="button" onClick={() => window.location.reload()}>{t('Update now')}</button>
        </div>
      )}
      {data && (
        <p className="updated muted small">
          {live ? (
            <span className="live-dot" title={t('Changes by anyone appear here instantly')}><span aria-hidden="true" />{t('Live')}</span>
          ) : (
            <span className="live-dot is-off" title={t('Reconnecting — refreshing every minute meanwhile')}><span aria-hidden="true" />{t('Reconnecting…')}</span>
          )}
          {' '}· {t('updated {time}', { time: clock(data.loadedAt) })}
        </p>
      )}
      {error && error !== 'signed_out' && <div className="error">{t("Couldn't load faults: {error}", { error })}</div>}
      {flash && (
        <div className="flash" role="status">
          <span>{flash}</span>
          <button type="button" className="link-btn" onClick={() => setFlash('')}>{t('Dismiss')}</button>
        </div>
      )}

      {!data ? (
        <p className="muted">{t('Loading…')}</p>
      ) : isTech && !me ? (
        <div className="card">
          <h2>{t("Your login isn't linked yet")}</h2>
          <p className="muted">
            {t('Ask operations to add you to the technician list with this email:')} <strong>{session.user.email}</strong>.{' '}
            {t('Your jobs will show up here after that.')}
          </p>
        </div>
      ) : (
        <>
          {isTech && (
            <div className={`availability ${me.is_available ? 'is-on' : ''}`}>
              <span>
                <strong>{me.is_available ? t("You're available") : t("You're marked busy")}</strong> —{' '}
                {me.is_available ? t('operations can pick you first for new jobs.') : t("operations won't pick you first for new jobs.")}
              </span>
              <button type="button" className="btn" onClick={() => setAvailable(!me.is_available)}>
                {me.is_available ? t('Mark me busy') : t("I'm available")}
              </button>
            </div>
          )}

          <div className="tiles">
            {tiles.map((tile) => (
              <div key={tile.label} className={`tile ${tile.alert ? 'tile-alert' : ''}`}>
                <span className="tile-label">{tile.label}</span><span className="tile-value">{tile.value}</span><span className="muted small">{tile.sub}</span>
              </div>
            ))}
          </div>

          {canReport &&
            (reporting ? (
              <ReportFault
                data={data}
                session={session}
                defaultOutlet={f.outlet}
                onCancel={() => setReporting(false)}
                onDone={async (no) => {
                  setReporting(false);
                  setFlash(t('Fault #{no} reported. Operations will approve it and send a technician.', { no }));
                  await load();
                }}
              />
            ) : (
              <button type="button" className="btn btn-primary report-btn" onClick={() => { setFlash(''); setReporting(true); }}>
                {t('+ Report a fault')}
              </button>
            ))}

          <div className="filters" role="group" aria-label={t('Filters')}>
            {!isTech && regions.length > 1 && (
              <select value={f.region} onChange={(e) => setF((p) => ({ ...p, region: e.target.value, outlet: '' }))} aria-label={t('Region')}>
                <option value="">{t('All regions')}</option>
                {regions.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            )}
            {!isTech && data.outlets.length > 1 && (
              <select value={f.outlet} onChange={set('outlet')} aria-label={t('Outlet')}>
                <option value="">{t('All outlets')}</option>
                {data.outlets.filter((o) => !f.region || o.region === f.region).map((o) => (
                  <option key={o.outlet_id} value={o.outlet_id}>{o.code} · {shortName(o.name)}</option>
                ))}
              </select>
            )}
            <select value={f.urgency} onChange={set('urgency')} aria-label={t('Urgency')}>
              <option value="">{t('Any urgency')}</option>
              <option value="urgent">{t('Urgent')}</option>
              <option value="normal">{t('Normal')}</option>
            </select>
            <select value={f.status} onChange={set('status')} aria-label={t('Stage')}>
              <option value="">{t('Any stage')}</option>
              <option value="overdue">{t('Overdue')}</option>
              {(isTech ? ['assigned', 'in_progress', 'on_hold', 'fixed'] : ['reported', 'approved', 'assigned', 'in_progress', 'on_hold', 'fixed']).map((s) => (
                <option key={s} value={s}>{t(STATUS[s].label)}</option>
              ))}
            </select>
            <input type="search" placeholder={t('Search faults, equipment, #number')} value={f.q} onChange={set('q')} aria-label={t('Search faults')} />
          </div>

          <section className="card">
            <div className="card-head">
              <h2>{isTech ? t('My jobs') : t('Open faults')}</h2>
              <span className="muted small">{t('{n} shown · what needs you first, then urgent, then soonest due', { n: openList.length })}</span>
            </div>
            {openList.length === 0 ? (
              <p className="all-clear">
                <span className="dot dot-green" aria-hidden="true">✓</span>
                {scopedOpen.length ? t('No open faults match these filters.') : isTech ? t('No jobs assigned to you right now.') : t('No open faults.')}
              </p>
            ) : (
              <ul className="faults">
                {openList.map((x) => (
                  <FaultCard
                    key={x.id}
                    fault={x}
                    type={typeById[x.asset_type]}
                    outlet={outletById[x.outlet_id]}
                    technicians={data.technicians}
                    viewer={viewer}
                    now={now}
                    onChanged={load}
                  />
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h2>{t('Closed in the last 14 days')}</h2>
              <span className="muted small">{closed.length === 1 ? t('1 fault') : t('{n} faults', { n: closed.length })}</span>
            </div>
            {closed.length === 0 ? (
              <p className="muted">{t('Nothing closed in the last 14 days.')}</p>
            ) : (
              <div className="table-wrap">
                <table className="grid-table closed-table">
                  <thead>
                    <tr>
                      <th scope="col">#</th><th scope="col">{t('Outlet')}</th><th scope="col">{t('Equipment')}</th><th scope="col">{t('Reported')}</th>
                      <th scope="col">{t('Time to fix')}</th><th scope="col">{t('On time')}</th><th scope="col">{t('Cost')}</th><th scope="col">{t('Outcome')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {closed.map((x) => {
                      const o = outletById[x.outlet_id];
                      const fixed = x.status === 'resolved';
                      const doneAt = x.fixed_at || x.resolved_at;
                      const hours = fixed && doneAt ? (Date.parse(doneAt) - Date.parse(x.reported_at)) / 3600000 : null;
                      const onTime = fixed && doneAt && x.sla_due_at ? Date.parse(doneAt) <= Date.parse(x.sla_due_at) : null;
                      return (
                        <tr key={x.id}>
                          <td className="muted">{x.fault_no}</td>
                          <th scope="row">{o ? <><span className="muted">{o.code}</span> {shortName(o.name)}</> : '–'}</th>
                          <td>
                            {x.assets?.label || typeById[x.asset_type]?.label || x.asset_type}
                            {x.urgency === 'urgent' && <span className="tag-urgent">{t('urgent')}</span>}
                            {x.reopened_count > 0 && <span className="tag-reopened">{t('reopened')}</span>}
                          </td>
                          <td className="nowrap">{when(x.reported_at)}</td>
                          <td className="nowrap">{hours == null ? '–' : duration(hours)}</td>
                          <td>{onTime == null ? '–' : onTime ? <span className="ok-text">{t('Yes')}</span> : <span className="late-text">{t('Late')}</span>}</td>
                          <td className="nowrap">{money(x.repair_cost)}</td>
                          <td className="outcome">{fixed ? x.resolution_notes : <span className="muted">{t('Cancelled: {reason}', { reason: x.cancelled_reason })}</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {isOps && <Technicians technicians={data.technicians} types={data.types} regions={regions} onChanged={load} />}
        </>
      )}
    </div>
  );
}
