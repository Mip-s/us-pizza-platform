import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, api, HUB_URL } from './supabase.js';
import { usePush, useUpdateCheck, usePullToRefresh, PULL_THRESHOLD } from './hooks.js';

const REFRESH_MS = 60 * 1000;
const PLATFORM = { grab: 'Grab', foodpanda: 'foodpanda', shopeefood: 'ShopeeFood', google: 'Google' };
const CATEGORY = {
  FOOD_QUALITY: 'Food quality',
  SERVICE: 'Service',
  DELIVERY: 'Delivery',
  PRICE: 'Price',
  CLEANLINESS: 'Cleanliness',
  OTHER: 'Other',
};
const ROLE = {
  operations_team: 'Operations Team',
  area_manager: 'Area Manager',
  outlet_manager: 'Outlet Manager',
  customer_service: 'Customer Service',
};
const SEVERITY = {
  critical: { label: 'Food safety', icon: '✕', cls: 'red' },
  high: { label: 'Low rating', icon: '!', cls: 'amber' },
  warning: { label: 'Complaint', icon: '!', cls: 'amber' },
};
const STATUS = { pending: 'New', sent: 'New', acknowledged: 'Acknowledged', resolved: 'Resolved' };

// Inside the hub the page lives at /review; "back" goes to the hub home on the same site.
const IN_HUB = window.location.pathname.startsWith('/review');
const hubHome = IN_HUB ? '/' : HUB_URL;

const ago = (iso) => {
  if (!iso) return '';
  const m = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-MY', { day: 'numeric', month: 'short' });
};
const Stars = ({ n }) =>
  n == null ? <span className="muted">no rating</span> : (
    <span className="stars" aria-label={`${n} out of 5 stars`}>
      {'★'.repeat(Math.round(n))}
      <span className="stars-off">{'★'.repeat(5 - Math.round(n))}</span>
    </span>
  );
const severityOf = (cls, rating) =>
  /food-safety/.test(cls?.summary_reason || '') ? 'critical' : rating != null && Number(rating) <= 2 ? 'high' : 'warning';

function SentimentPill({ s }) {
  if (!s) return null;
  const map = { positive: ['green', '✓'], neutral: ['grey', '–'], negative: ['red', '✕'] };
  const [cls, icon] = map[s] || map.neutral;
  return (
    <span className={`pill pill-${cls}`}>
      <span className="pill-icon" aria-hidden="true">{icon}</span>
      {s[0].toUpperCase() + s.slice(1)}
    </span>
  );
}

function AlertCard({ alert, outletName, role, onUpdate }) {
  const r = alert.review || {};
  const cls = r.classification || {};
  const sev = SEVERITY[severityOf(cls, r.rating)];
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const done = alert.status === 'resolved';

  const act = async (status) => {
    setBusy(true);
    setErr('');
    try {
      await onUpdate(alert.id, status, note);
      setNote('');
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={`alert alert-${sev.cls} ${done ? 'is-done' : ''}`}>
      <div className="alert-top">
        <span className={`pill pill-${sev.cls}`}>
          <span className="pill-icon" aria-hidden="true">{sev.icon}</span>
          {sev.label}
        </span>
        <span className={`status status-${alert.status}`}>{STATUS[alert.status] || alert.status}</span>
        <span className="muted small">
          {outletName} · {PLATFORM[r.platform] || r.platform} · {ago(alert.dispatched_at)}
        </span>
      </div>
      <div className="alert-body">
        <Stars n={r.rating} />
        {r.comment ? <blockquote>“{r.comment}”</blockquote> : <p className="muted">No comment</p>}
        {r.author_name && <div className="muted small">— {r.author_name}</div>}
        {cls.summary_reason && <p className="reason">{cls.summary_reason}</p>}
        <div className="sent muted small">
          Sent to: {[alert.sent_to_ops && 'Outlet', alert.sent_to_cs && 'CS'].filter(Boolean).join(', ') || 'not delivered yet (no one subscribed to alerts)'}
        </div>
        {(alert.ops_notes || alert.cs_outreach_notes) && (
          <div className="notes">
            {alert.cs_outreach_notes && (
              <div>
                <strong>Customer outreach</strong>
                <pre>{alert.cs_outreach_notes}</pre>
              </div>
            )}
            {alert.ops_notes && (
              <div>
                <strong>Outlet / ops notes</strong>
                <pre>{alert.ops_notes}</pre>
              </div>
            )}
          </div>
        )}
      </div>
      {!done && (
        <div className="alert-actions">
          <textarea
            rows={2}
            placeholder={role === 'customer_service' ? 'Customer outreach note (optional)' : 'Action taken / note (optional)'}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            aria-label="Note"
          />
          <div className="buttons">
            {alert.status !== 'acknowledged' && (
              <button type="button" className="btn" disabled={busy} onClick={() => act('acknowledged')}>
                Acknowledge
              </button>
            )}
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act('resolved')}>
              Resolve
            </button>
          </div>
          {err && <div className="error small">{err}</div>}
        </div>
      )}
    </li>
  );
}

export default function App() {
  const [session, setSession] = useState(undefined); // undefined = checking
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [days, setDays] = useState(30);
  const [refreshing, setRefreshing] = useState(false);
  const push = usePush(session);
  const { updateReady, check: checkForUpdate } = useUpdateCheck();
  const [f, setF] = useState({ outlet: '', platform: '', sentiment: '', category: '', q: '', showResolved: false });
  const [tf, setTf] = useState({ q: '', category: '' }); // weekly-trends search + category
  const [rebuild, setRebuild] = useState({ busy: false, msg: '' });
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  const load = useCallback(async () => {
    try {
      setData(await api.data(days));
      setError('');
    } catch (e) {
      setError(e.status === 401 ? 'signed_out' : e.status === 403 ? 'no_access' : e.message);
    }
  }, [days]);

  useEffect(() => {
    if (!session) return undefined;
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [session, load]);

  // Refresh button / pull-to-refresh: also picks up a new dashboard version
  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      if (await checkForUpdate()) {
        window.location.reload();
        return;
      }
      await load();
    } finally {
      setRefreshing(false);
    }
  };
  const pullDistance = usePullToRefresh(handleRefresh);
  const signOut = () => supabase.auth.signOut();

  const outletName = useMemo(() => Object.fromEntries((data?.outlets || []).map((o) => [o.outlet_id, o.name])), [data]);

  const matches = (outletId, platform, text, cls) => {
    if (f.outlet && outletId !== f.outlet) return false;
    if (f.platform && platform !== f.platform) return false;
    if (f.sentiment && cls?.sentiment !== f.sentiment) return false;
    if (f.category && !(cls?.categories || []).includes(f.category)) return false;
    const q = f.q.trim().toLowerCase();
    return !q || `${text || ''} ${outletName[outletId] || ''}`.toLowerCase().includes(q);
  };

  const reviews = (data?.reviews || []).filter((r) => matches(r.outlet_id, r.platform, `${r.comment} ${r.author_name}`, r.classification));
  const alerts = (data?.alerts || [])
    .filter((a) => f.showResolved || a.status !== 'resolved')
    .filter((a) => matches(a.outlet_id, a.review?.platform, `${a.review?.comment} ${a.review?.author_name}`, a.review?.classification));
  const openAlerts = (data?.alerts || []).filter((a) => a.status !== 'resolved' && (!f.outlet || a.outlet_id === f.outlet));

  // Latest week per outlet
  const allTrends = useMemo(() => {
    const latest = new Map();
    for (const t of data?.trends || []) if (!latest.has(t.outlet_id)) latest.set(t.outlet_id, t);
    return [...latest.values()].sort((a, b) => (outletName[a.outlet_id] || '').localeCompare(outletName[b.outlet_id] || ''));
  }, [data, outletName]);
  const outletCode = useMemo(() => Object.fromEntries((data?.outlets || []).map((o) => [o.outlet_id, o.code])), [data]);
  // Category filter: outlets with complaints in that category (count column), or where it's the top complaint
  const TREND_COUNT = { FOOD_QUALITY: 'food_quality_complaints', SERVICE: 'service_complaints', DELIVERY: 'delivery_complaints', CLEANLINESS: 'cleanliness_complaints' };
  const trends = allTrends.filter((t) => {
    if (tf.category === 'NONE') { if (t.top_complaint_driver) return false; }
    else if (tf.category && !(t.top_complaint_driver === tf.category || Number(t[TREND_COUNT[tf.category]] || 0) > 0)) return false;
    const q = tf.q.trim().toLowerCase();
    return !q || `${outletCode[t.outlet_id] || ''} ${outletName[t.outlet_id] || ''}`.toLowerCase().includes(q);
  });

  const rated = reviews.filter((r) => r.rating != null);
  const avg = rated.length ? rated.reduce((s, r) => s + Number(r.rating), 0) / rated.length : null;
  const negPct = reviews.length ? Math.round((reviews.filter((r) => r.classification?.sentiment === 'negative').length / reviews.length) * 100) : null;

  // Operations team: rebuild this week's trends now (same job as Monday 1am, incl. AI fixes)
  const rebuildTrends = async () => {
    setRebuild({ busy: true, msg: '' });
    try {
      const r = await api.rebuildTrends('current');
      setRebuild({ busy: false, msg: `Rebuilt week of ${r.week}: ${r.outlets} outlet(s), ${r.ai} AI fix(es).${r.ai_error ? ` AI problem: ${r.ai_error}` : ''}` });
      await load();
    } catch (e) {
      setRebuild({ busy: false, msg: `Couldn't rebuild: ${e.message}` });
    }
  };

  const update = async (id, status, note) => {
    await api.updateAlert(id, status, note);
    await load();
  };

  // ---------- not signed in / no access ----------
  if (session === undefined) return <div className="boot" />;
  if (!session || error === 'signed_out' || error === 'no_access') {
    return (
      <div className="gate">
        <div className="card gate-card">
          <img src={`${import.meta.env.BASE_URL}logo.jpeg`} alt="US Pizza" className="gate-logo" />
          <div className="eyebrow">Review Watcher</div>
          <h1>{error === 'no_access' ? 'No access' : 'Please sign in'}</h1>
          <p className="muted">
            {error === 'no_access'
              ? "Your account doesn't have a role for Review Watcher yet."
              : 'Sign in to the Operations Hub first, then open Review Watcher from there.'}
          </p>
          <a className="btn btn-primary block" href={hubHome}>Go to Operations Hub</a>
        </div>
      </div>
    );
  }

  const platforms = [...new Set((data?.reviews || []).map((r) => r.platform))].sort();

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
          <div className="eyebrow">Review Watcher</div>
          <h1>Customer reviews</h1>
          <p className="muted">Grab, foodpanda, ShopeeFood and Google — classified automatically, serious ones sent the same day.</p>
        </div>
        <div className="toolbar">
          <button type="button" className="tool" onClick={handleRefresh} disabled={refreshing} title="Refresh reviews and alerts now">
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
            <div className="user-avatar" aria-hidden="true">{(data?.name || session.user?.email || '?').charAt(0).toUpperCase()}</div>
            <div className="user-text">
              <strong>{data?.name || session.user?.email}</strong>
              <small>
                {data ? `${ROLE[data.role] || data.role} · ${data.outlets.length} outlet${data.outlets.length === 1 ? '' : 's'}` : 'Signed in'}
              </small>
            </div>
            <button type="button" className="logout-button" onClick={signOut}>Sign out</button>
          </div>
        </div>
      </header>

      {push.error && <div className="error">{push.error}</div>}
      {updateReady && (
        <div className="update-banner">
          <span>A new version of Review Watcher is available.</span>
          <button type="button" onClick={() => window.location.reload()}>Update now</button>
        </div>
      )}
      {data && <p className="updated muted small">Updated {clock(data.generated_at)} · refreshes every minute</p>}

      {error && error !== 'signed_out' && <div className="error">Couldn't load reviews: {error}</div>}

      <div className="filters" role="group" aria-label="Filters">
        {data?.outlets?.length > 1 && (
          <select value={f.outlet} onChange={set('outlet')} aria-label="Outlet">
            <option value="">All outlets</option>
            {data.outlets.map((o) => (
              <option key={o.outlet_id} value={o.outlet_id}>{o.code} · {o.name.replace(/^US Pizza /, '')}</option>
            ))}
          </select>
        )}
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
        <select value={f.platform} onChange={set('platform')} aria-label="Platform">
          <option value="">All platforms</option>
          {platforms.map((p) => <option key={p} value={p}>{PLATFORM[p] || p}</option>)}
        </select>
        <select value={f.sentiment} onChange={set('sentiment')} aria-label="Sentiment">
          <option value="">Any sentiment</option>
          <option value="negative">Negative</option>
          <option value="neutral">Neutral</option>
          <option value="positive">Positive</option>
        </select>
        <select value={f.category} onChange={set('category')} aria-label="Category">
          <option value="">Any category</option>
          {Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input type="search" placeholder="Search reviews" value={f.q} onChange={set('q')} aria-label="Search reviews" />
      </div>

      <div className="tiles">
        <div className="tile"><span className="tile-label">Reviews</span><span className="tile-value">{data ? reviews.length : '–'}</span><span className="muted small">last {days} days</span></div>
        <div className="tile"><span className="tile-label">Average rating</span><span className="tile-value">{avg == null ? '–' : avg.toFixed(1)}<span className="tile-unit">★</span></span><span className="muted small">{rated.length} rated</span></div>
        <div className="tile"><span className="tile-label">Negative</span><span className="tile-value">{negPct == null ? '–' : `${negPct}%`}</span><span className="muted small">of reviews</span></div>
        <div className={`tile ${openAlerts.length ? 'tile-alert' : ''}`}><span className="tile-label">Open alerts</span><span className="tile-value">{data ? openAlerts.length : '–'}</span><span className="muted small">need follow-up</span></div>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Needs action</h2>
          <label className="check small">
            <input type="checkbox" checked={f.showResolved} onChange={set('showResolved')} /> Show resolved (7 days)
          </label>
        </div>
        {!data ? (
          <p className="muted">Loading…</p>
        ) : alerts.length === 0 ? (
          <p className="all-clear"><span className="dot dot-green" aria-hidden="true">✓</span> Nothing needs action.</p>
        ) : (
          <ul className="alerts">
            {alerts.map((a) => (
              <AlertCard key={a.id} alert={a} outletName={outletName[a.outlet_id]} role={data.role} onUpdate={update} />
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Weekly trends</h2>
          <span className="muted small">
            {allTrends.length ? `${trends.length} of ${allTrends.length} outlets · ` : ''}latest week per outlet · updated Mondays
          </span>
          {data?.role === 'operations_team' && (
            <button type="button" className="tool" onClick={rebuildTrends} disabled={rebuild.busy} title="Rebuild this week so far, including AI suggested fixes">
              {rebuild.busy ? 'Rebuilding… (can take 1–3 minutes)' : 'Rebuild this week'}
            </button>
          )}
        </div>
        {rebuild.msg && <p className="muted small">{rebuild.msg}</p>}
        {allTrends.length > 0 && (
          <div className="filters" role="group" aria-label="Weekly trends filters">
            <input type="search" placeholder="Search outlet name or code" value={tf.q} onChange={(e) => setTf((p) => ({ ...p, q: e.target.value }))} aria-label="Search outlets in weekly trends" />
            <select value={tf.category} onChange={(e) => setTf((p) => ({ ...p, category: e.target.value }))} aria-label="Complaint category">
              <option value="">All categories</option>
              {Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v} complaints</option>)}
              <option value="NONE">No complaints</option>
            </select>
          </div>
        )}
        {!data ? (
          <p className="muted">Loading…</p>
        ) : allTrends.length === 0 ? (
          <p className="muted">No weekly report yet — the first one is built on Monday 1am from the previous week's reviews.</p>
        ) : trends.length === 0 ? (
          <p className="muted">No outlets match this search.</p>
        ) : (
          <div className="table-wrap trends-wrap">
            <table className="trends">
              <thead>
                <tr>
                  <th scope="col">Outlet</th><th scope="col">Week</th><th scope="col">Reviews</th><th scope="col">Avg ★</th>
                  <th scope="col">Food</th><th scope="col">Service</th><th scope="col">Delivery</th><th scope="col">Clean</th>
                  <th scope="col">Top complaint → suggested fix</th>
                </tr>
              </thead>
              <tbody>
                {trends.map((t) => (
                  <tr key={t.id}>
                    <th scope="row"><span className="muted">{outletCode[t.outlet_id]}</span> {(outletName[t.outlet_id] || '').replace(/^US Pizza /, '')}</th>
                    <td className="nowrap">{new Date(t.week_start_date).toLocaleDateString('en-MY', { day: 'numeric', month: 'short' })}</td>
                    <td>{t.total_reviews}</td>
                    <td>{t.average_rating ?? '–'}</td>
                    <td>{t.food_quality_complaints}</td>
                    <td>{t.service_complaints}</td>
                    <td>{t.delivery_complaints}</td>
                    <td>{t.cleanliness_complaints}</td>
                    <td>
                      {t.top_complaint_driver ? (
                        <>
                          <strong>{CATEGORY[t.top_complaint_driver]}</strong>
                          {t.fix_source === 'ai' && <span className="ai-tag" title="Written by AI from this week's complaint reviews">AI</span>}
                          {t.ai_summary && <div className="ai-summary">{t.ai_summary}</div>}
                          <div>→ {t.suggested_fix}</div>
                        </>
                      ) : <span className="muted">No complaints</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head"><h2>Latest reviews</h2><span className="muted small">{reviews.length} shown</span></div>
        {!data ? (
          <p className="muted">Loading…</p>
        ) : reviews.length === 0 ? (
          <p className="muted">No reviews match these filters.</p>
        ) : (
          <ul className="reviews">
            {reviews.slice(0, 100).map((r) => (
              <li key={r.id}>
                <div className="review-top">
                  <Stars n={r.rating} />
                  <span className="muted small">{PLATFORM[r.platform] || r.platform} · {outletName[r.outlet_id]} · {ago(r.review_created_at || r.ingested_at)}</span>
                  {r.classification?.requires_alert && <span className="pill pill-amber"><span className="pill-icon">!</span>Alerted</span>}
                </div>
                {r.comment ? <p className="review-text">{r.comment}</p> : <p className="muted small">No comment</p>}
                <div className="chips">
                  {r.classification ? (
                    <>
                      <SentimentPill s={r.classification.sentiment} />
                      {r.classification.categories.map((c) => <span key={c} className="chip">{CATEGORY[c] || c}</span>)}
                    </>
                  ) : (
                    <span className="chip chip-wait">Classifying…</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

    </div>
  );
}
