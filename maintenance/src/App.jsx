import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, HUB_URL } from './supabase.js';
import { usePush, useUpdateCheck, usePullToRefresh, PULL_THRESHOLD } from './hooks.js';
import { loadAll, ROLES } from './data.js';
import { ROLE, STATUS, duration, hoursUntil, when, money, shortName } from './format.js';
import ReportFault from './ReportFault.jsx';
import FaultCard from './FaultCard.jsx';
import Technicians from './Technicians.jsx';

const REFRESH_MS = 60 * 1000;

// Inside the hub the page lives at /maintenance; "back" goes to the hub home on the same site.
const IN_HUB = window.location.pathname.startsWith('/maintenance');
const hubHome = IN_HUB ? '/' : HUB_URL;

// Open faults: urgent first, then whatever runs out of time soonest
const byPriority = (a, b) =>
  (a.urgency === 'urgent' ? 0 : 1) - (b.urgency === 'urgent' ? 0 : 1) ||
  Date.parse(a.sla_due_at) - Date.parse(b.sla_due_at);

export default function App() {
  const [session, setSession] = useState(undefined); // undefined = checking
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [reporting, setReporting] = useState(false);
  const [flash, setFlash] = useState('');
  const [f, setF] = useState({ region: '', outlet: '', urgency: '', status: '', q: '' });
  const push = usePush(session);
  const { updateReady, check: checkForUpdate } = useUpdateCheck();
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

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

  // live countdowns
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30 * 1000);
    return () => clearInterval(t);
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

  const outletById = useMemo(() => Object.fromEntries((data?.outlets || []).map((o) => [o.outlet_id, o])), [data]);
  const typeById = useMemo(() => Object.fromEntries((data?.types || []).map((t) => [t.asset_type, t])), [data]);
  const regions = useMemo(() => [...new Set((data?.outlets || []).map((o) => o.region).filter(Boolean))].sort(), [data]);

  const inScope = (outletId) => {
    if (f.outlet && outletId !== f.outlet) return false;
    if (f.region && outletById[outletId]?.region !== f.region) return false;
    return true;
  };
  const scopedOpen = (data?.open || []).filter((x) => inScope(x.outlet_id));
  const openList = scopedOpen
    .filter((x) => !f.urgency || x.urgency === f.urgency)
    .filter((x) => !f.status || (f.status === 'overdue' ? hoursUntil(x.sla_due_at, now) < 0 : x.status === f.status))
    .filter((x) => {
      const q = f.q.trim().toLowerCase();
      return !q || `#${x.fault_no} ${x.description} ${x.asset_label} ${x.asset_type_label} ${x.outlet_code} ${x.outlet_name} ${x.technician_name || ''}`.toLowerCase().includes(q);
    })
    .sort(byPriority);
  const closed = (data?.closed || []).filter((x) => inScope(x.outlet_id));

  const urgentCount = scopedOpen.filter((x) => x.urgency === 'urgent').length;
  const overdueCount = scopedOpen.filter((x) => hoursUntil(x.sla_due_at, now) < 0).length;
  const awaitingCount = scopedOpen.filter((x) => x.status === 'reported').length;

  // ---------- not signed in / no access ----------
  if (session === undefined) return <div className="boot" />;
  const role = data?.profile?.role;
  const noAccess = data && !ROLES.includes(role);
  if (!session || error === 'signed_out' || noAccess) {
    return (
      <div className="gate">
        <div className="card gate-card">
          <img src={`${import.meta.env.BASE_URL}logo.jpeg`} alt="US Pizza" className="gate-logo" />
          <div className="eyebrow">Maintenance Tracker</div>
          <h1>{noAccess ? 'No access' : 'Please sign in'}</h1>
          <p className="muted">
            {noAccess
              ? "Your account doesn't have access to the Maintenance Tracker."
              : 'Sign in to the Operations Hub first, then open the Maintenance Tracker from there.'}
          </p>
          <a className="btn btn-primary block" href={hubHome}>Go to Operations Hub</a>
        </div>
      </div>
    );
  }

  const isOps = role === 'operations_team';
  const name = data?.profile?.full_name || session.user?.email;
  const pullVisible = pullDistance > 0 || refreshing;
  const clock = (ms) => new Date(ms).toLocaleTimeString('en-MY', { hour: '2-digit', minute: '2-digit' });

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
        <span>{refreshing ? 'Refreshing…' : pullDistance >= PULL_THRESHOLD ? 'Release to refresh' : 'Pull to refresh'}</span>
      </div>

      <header className="top">
        <div>
          <a className="back" href={hubHome}>← Operations Hub</a>
          <div className="eyebrow">Maintenance Tracker</div>
          <h1>Equipment faults</h1>
          <p className="muted">Report broken equipment, get a technician out, and keep every fault on the clock.</p>
        </div>
        <div className="toolbar">
          <button type="button" className="tool" onClick={handleRefresh} disabled={refreshing} title="Refresh faults now">
            <span className={`refresh-icon ${refreshing ? 'spinning' : ''}`} aria-hidden="true">⟳</span>
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
          {(push.supported || push.needsIosInstall) && (
            <button
              type="button"
              className={`tool push-toggle ${push.subscribed ? 'push-on' : ''}`}
              onClick={push.subscribed ? push.disable : push.enable}
              disabled={push.busy}
              title={push.needsIosInstall ? 'Add to Home Screen first (iOS requirement)' : push.error || undefined}
            >
              <span className="push-dot" aria-hidden="true" />
              {push.busy ? 'Working…' : push.subscribed ? 'Alerts on' : push.needsIosInstall ? 'Enable alerts (install first)' : 'Enable alerts'}
            </button>
          )}
          <div className="user-badge">
            <div className="user-avatar" aria-hidden="true">{(name || '?').charAt(0).toUpperCase()}</div>
            <div className="user-text">
              <strong>{name}</strong>
              <small>{data ? `${ROLE[role] || role} · ${data.outlets.length} outlet${data.outlets.length === 1 ? '' : 's'}` : 'Signed in'}</small>
            </div>
            <button type="button" className="logout-button" onClick={() => supabase.auth.signOut()}>Sign out</button>
          </div>
        </div>
      </header>

      {push.error && <div className="error">{push.error}</div>}
      {updateReady && (
        <div className="update-banner">
          <span>A new version of the Maintenance Tracker is available.</span>
          <button type="button" onClick={() => window.location.reload()}>Update now</button>
        </div>
      )}
      {data && <p className="updated muted small">Updated {clock(data.loadedAt)} · refreshes every minute</p>}
      {error && error !== 'signed_out' && <div className="error">Couldn't load faults: {error}</div>}
      {flash && (
        <div className="flash" role="status">
          <span>{flash}</span>
          <button type="button" className="link-btn" onClick={() => setFlash('')}>Dismiss</button>
        </div>
      )}

      {!data ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <div className="tiles">
            <div className="tile"><span className="tile-label">Open faults</span><span className="tile-value">{scopedOpen.length}</span><span className="muted small">not fixed yet</span></div>
            <div className={`tile ${urgentCount ? 'tile-alert' : ''}`}><span className="tile-label">Urgent</span><span className="tile-value">{urgentCount}</span><span className="muted small">ovens, fridges, freezers</span></div>
            <div className={`tile ${overdueCount ? 'tile-alert' : ''}`}><span className="tile-label">Overdue</span><span className="tile-value">{overdueCount}</span><span className="muted small">past fix-by time</span></div>
            <div className="tile"><span className="tile-label">Awaiting approval</span><span className="tile-value">{awaitingCount}</span><span className="muted small">{isOps ? 'need your OK' : 'with operations'}</span></div>
          </div>

          {reporting ? (
            <ReportFault
              data={data}
              session={session}
              defaultOutlet={f.outlet}
              onCancel={() => setReporting(false)}
              onDone={async (no) => {
                setReporting(false);
                setFlash(`Fault #${no} reported. Operations will approve it and send a technician.`);
                await load();
              }}
            />
          ) : (
            <button type="button" className="btn btn-primary report-btn" onClick={() => { setFlash(''); setReporting(true); }}>
              + Report a fault
            </button>
          )}

          <div className="filters" role="group" aria-label="Filters">
            {regions.length > 1 && (
              <select value={f.region} onChange={(e) => setF((p) => ({ ...p, region: e.target.value, outlet: '' }))} aria-label="Region">
                <option value="">All regions</option>
                {regions.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            )}
            {data.outlets.length > 1 && (
              <select value={f.outlet} onChange={set('outlet')} aria-label="Outlet">
                <option value="">All outlets</option>
                {data.outlets.filter((o) => !f.region || o.region === f.region).map((o) => (
                  <option key={o.outlet_id} value={o.outlet_id}>{o.code} · {shortName(o.name)}</option>
                ))}
              </select>
            )}
            <select value={f.urgency} onChange={set('urgency')} aria-label="Urgency">
              <option value="">Any urgency</option>
              <option value="urgent">Urgent</option>
              <option value="normal">Normal</option>
            </select>
            <select value={f.status} onChange={set('status')} aria-label="Stage">
              <option value="">Any stage</option>
              <option value="overdue">Overdue</option>
              {['reported', 'approved', 'assigned', 'in_progress', 'on_hold'].map((s) => (
                <option key={s} value={s}>{STATUS[s].label}</option>
              ))}
            </select>
            <input type="search" placeholder="Search faults, equipment, #number" value={f.q} onChange={set('q')} aria-label="Search faults" />
          </div>

          <section className="card">
            <div className="card-head">
              <h2>Open faults</h2>
              <span className="muted small">{openList.length} shown · urgent first, then soonest due</span>
            </div>
            {openList.length === 0 ? (
              <p className="all-clear">
                <span className="dot dot-green" aria-hidden="true">✓</span>
                {scopedOpen.length ? 'No open faults match these filters.' : 'No open faults.'}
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
                    isOps={isOps}
                    now={now}
                    session={session}
                    onChanged={load}
                  />
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Closed in the last 14 days</h2>
              <span className="muted small">{closed.length} fault{closed.length === 1 ? '' : 's'}</span>
            </div>
            {closed.length === 0 ? (
              <p className="muted">Nothing closed in the last 14 days.</p>
            ) : (
              <div className="table-wrap">
                <table className="grid-table closed-table">
                  <thead>
                    <tr>
                      <th scope="col">#</th><th scope="col">Outlet</th><th scope="col">Equipment</th><th scope="col">Reported</th>
                      <th scope="col">Time to fix</th><th scope="col">On time</th><th scope="col">Cost</th><th scope="col">Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {closed.map((x) => {
                      const o = outletById[x.outlet_id];
                      const fixed = x.status === 'resolved';
                      const hours = fixed && x.resolved_at ? (Date.parse(x.resolved_at) - Date.parse(x.reported_at)) / 3600000 : null;
                      const onTime = fixed && x.resolved_at && x.sla_due_at ? Date.parse(x.resolved_at) <= Date.parse(x.sla_due_at) : null;
                      return (
                        <tr key={x.id}>
                          <td className="muted">{x.fault_no}</td>
                          <th scope="row">{o ? <><span className="muted">{o.code}</span> {shortName(o.name)}</> : '–'}</th>
                          <td>{x.assets?.label || typeById[x.asset_type]?.label || x.asset_type}{x.urgency === 'urgent' && <span className="tag-urgent">urgent</span>}</td>
                          <td className="nowrap">{when(x.reported_at)}</td>
                          <td className="nowrap">{hours == null ? '–' : duration(hours)}</td>
                          <td>{onTime == null ? '–' : onTime ? <span className="ok-text">Yes</span> : <span className="late-text">Late</span>}</td>
                          <td className="nowrap">{money(x.repair_cost)}</td>
                          <td className="outcome">{fixed ? x.resolution_notes : <span className="muted">Cancelled: {x.cancelled_reason}</span>}</td>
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
