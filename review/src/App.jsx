import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, api, HUB_URL, signOutHere } from './supabase.js';
import { usePush, useUpdateCheck, usePullToRefresh, PULL_THRESHOLD } from './hooks.js';
import AccountMenu, { BackLink } from './AccountMenu.jsx';
import LangSelect from './LangSelect.jsx';
import { PagedSection } from './Paged.jsx';
import Legend from './Legend.jsx';
import { t, useLang, locale, syncLangFromProfile } from './i18n.js';
import { useSticky, useStickyValue, useValidPicks, readCache, writeCache, hasLink } from './sticky.js';

const REFRESH_MS = 60 * 1000;
// Monday (yyyy-mm-dd, MYT) of the last complete Mon–Sun week — the week the Monday 1am job builds
const LAST_WEEK = (() => {
  const local = new Date(Date.now() + 8 * 3600 * 1000);
  const dow = (local.getUTCDay() + 6) % 7; // Mon = 0
  const thisMon = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - dow * 86400000;
  return new Date(thisMon - 7 * 86400000).toISOString().slice(0, 10);
})();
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
  misclick: { label: 'Rating looks like a mistake', icon: 'i', cls: 'blue' }, // 1-2★ but happy text: CS may ask to fix the stars
  spam: { label: 'Spam: report to platform', icon: '⊘', cls: 'grey' }, // not about us, 3★ or less: CS asks the platform to remove it
  fs_check: { label: 'Possible food safety: please check', icon: '?', cls: 'red' }, // 15/10: AI not sure -> CS reads it, calls the outlet if real
};
const QUIET = new Set(['misclick', 'spam']); // CS-only, no push, listed after the real alerts
const RANK = { critical: 0, fs_check: 1, high: 2, warning: 3 };
const severityRank = (sev) => (sev in RANK ? RANK[sev] : 4);
const isSpam = (cls) => Boolean(cls?.llm_detail?.spam);
const STATUS = { pending: 'New', sent: 'New', acknowledged: 'Acknowledged', resolved: 'Resolved' };
const SENTIMENT = { positive: 'Positive', neutral: 'Neutral', negative: 'Negative' };
const catLabel = (c) => (CATEGORY[c] ? t(CATEGORY[c]) : c);

// summary_reason is written by worker/rules.js in English, e.g.
// "2★ · negative · FOOD_QUALITY, SERVICE · food-safety words: basi · → Outlet, CS, HOD, Menu review"
const ROUTE_NAMES = { Outlet: 'Outlet', CS: 'CS', HOD: 'HOD', 'Menu review': 'Menu review' };
function reasonText(s) {
  if (!s) return s;
  return s
    .split(' · ')
    .map((part) => {
      if (SENTIMENT[part]) return t(SENTIMENT[part]).toLowerCase();
      let m = part.match(/^food-safety words: (.*)$/);
      if (m) return t('food-safety words: {words}', { words: m[1] });
      m = part.match(/^mentions: (.*)$/);
      if (m) return t('mentions: {words}', { words: m[1] });
      m = part.match(/^→ (.*)$/);
      if (m) return `→ ${m[1].split(', ').map((n) => (ROUTE_NAMES[n] ? t(n) : n)).join(', ')}`;
      if (/^[A-Z_]+(, [A-Z_]+)*$/.test(part)) return part.split(', ').map(catLabel).join(', ');
      return part;
    })
    .join(' · ');
}

// Inside the hub the page lives at /review; "back" goes to the hub home on the same site.
const IN_HUB = window.location.pathname.startsWith('/review');
const hubHome = IN_HUB ? '/' : HUB_URL;

const ago = (iso) => {
  if (!iso) return '';
  const m = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 60) return t('{n} min ago', { n: m });
  if (m < 48 * 60) return t('{n} h ago', { n: Math.round(m / 60) });
  return new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
};
const Stars = ({ n }) =>
  n == null ? <span className="muted">{t('no rating')}</span> : (
    <span className="stars" aria-label={t('{n} out of 5 stars', { n })}>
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
      {SENTIMENT[s] ? t(SENTIMENT[s]) : s}
    </span>
  );
}

// Who got the push (14/10): uses sent_detail (devices per group) when present, else the older yes/no flags.
const GROUP_NAME = { outlet: 'Outlet', cs: 'CS', ops: 'HOD' };
function SentTo({ alert }) {
  if (alert.severity === 'misclick') return <>{t('For CS · no push (low priority): the customer may have tapped the wrong star')}</>;
  if (alert.severity === 'spam') return <>{t('For CS · no push (low priority): flag it for removal on {platform}', { platform: PLATFORM[alert.review?.platform] || alert.review?.platform || t('the platform') })}</>;
  const route = alert.route && alert.route.length ? alert.route : ['outlet', ...(alert.sent_to_cs ? ['cs'] : [])];
  const d = alert.sent_detail;
  if (!d) {
    const got = [alert.sent_to_ops && t('Outlet / HOD'), alert.sent_to_cs && t('CS')].filter(Boolean);
    return <>{t('Sent to:')} {got.join(', ') || t('not delivered yet')}</>;
  }
  const got = route.filter((g) => d[g] > 0).map((g) => t(GROUP_NAME[g]));
  const missed = route.filter((g) => !(d[g] > 0)).map((g) => t(GROUP_NAME[g]));
  return (
    <>
      {got.length ? <>{t('Sent to:')} {got.join(', ')}</> : t('Not delivered')}
      {missed.length > 0 && (
        <> · <span title={t('Nobody in this group has turned on alerts in the Operations Hub')}>{t('alerts off: {who}', { who: missed.join(', ') })}</span></>
      )}
    </>
  );
}

// 26/10: only CS or operations resolve a Critical (food safety) alert; outlets acknowledge it. Same rule in worker/api.js.
const canResolve = (role, severity) => severity !== 'critical' || role === 'customer_service' || role === 'operations_team';

function AlertCard({ alert, outletName, role, onUpdate, focused = false }) {
  const r = alert.review || {};
  const cls = r.classification || {};
  const sev = SEVERITY[alert.severity] || SEVERITY[severityOf(cls, r.rating)]; // severity stored since 14/10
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
    <li id={`alert-${alert.id}`} className={`alert alert-${sev.cls} ${done ? 'is-done' : ''} ${focused ? 'is-focus' : ''}`}>
      <div className="alert-top">
        <span className={`pill pill-${sev.cls}`}>
          <span className="pill-icon" aria-hidden="true">{sev.icon}</span>
          {t(sev.label)}
        </span>
        <span className={`status status-${alert.status}`}>{STATUS[alert.status] ? t(STATUS[alert.status]) : alert.status}</span>
        <span className="muted small">
          {outletName} · {PLATFORM[r.platform] || r.platform} · {ago(alert.dispatched_at)}
        </span>
      </div>
      <div className="alert-body">
        <Stars n={r.rating} />
        {r.comment ? <blockquote>“{r.comment}”</blockquote> : <p className="muted">{t('No comment')}</p>}
        {r.author_name && <div className="muted small">— {r.author_name}</div>}
        {cls.summary_reason && <p className="reason">{reasonText(cls.summary_reason)}</p>}
        {cls.source === 'llm' && cls.llm_detail?.summary && <p className="ai-summary small"><span className="ai-tag">AI</span> {cls.llm_detail.summary}</p>}
        {cls.llm_status === 'pending' && <p className="muted small">{t('AI check in progress…')}</p>}
        <div className="sent muted small">
          <SentTo alert={alert} />
        </div>
        {(alert.ops_notes || alert.cs_outreach_notes) && (
          <div className="notes">
            {alert.cs_outreach_notes && (
              <div>
                <strong>{t('Customer outreach')}</strong>
                <pre>{alert.cs_outreach_notes}</pre>
              </div>
            )}
            {alert.ops_notes && (
              <div>
                <strong>{t('Outlet / ops notes')}</strong>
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
            placeholder={role === 'customer_service' ? t('Customer outreach note (optional)') : t('Action taken / note (optional)')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            aria-label={t('Note')}
          />
          <div className="buttons">
            {alert.status !== 'acknowledged' && (
              <button type="button" className="btn" disabled={busy} onClick={() => act('acknowledged')}>
                {t('Acknowledge')}
              </button>
            )}
            {canResolve(role, alert.severity) && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act('resolved')}>
                {t('Resolve')}
              </button>
            )}
          </div>
          {!canResolve(role, alert.severity) && <div className="muted small">{t('Customer service or operations will resolve this food-safety alert.')}</div>}
          {err && <div className="error small">{err}</div>}
        </div>
      )}
    </li>
  );
}

export default function App() {
  const [session, setSession] = useState(undefined); // undefined = checking
  const [data, setData] = useState(null);
  const [cachedAt, setCachedAt] = useState(0); // showing the last saved data (from this device) until the refresh lands
  const [error, setError] = useState('');
  // Opened from a link (hub, push alert): start from the plain view so the remembered filters can't hide the item
  const [link] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    return { outlet: p.get('outlet') || '', q: p.get('q') || '', alert: p.get('alert') || '' };
  });
  const [days, setDays] = useStickyValue('review.days', 'days', 30, hasLink(link));
  const [refreshing, setRefreshing] = useState(false);
  const push = usePush(session);
  const { updateReady, check: checkForUpdate } = useUpdateCheck();
  useLang(); // re-render when the language changes (hub picker)
  // Filters are remembered on this device (9/12); search and "show resolved" are not. A link starts from the plain view.
  const [f, setF] = useSticky(
    'review',
    { outlet: '', platform: '', sentiment: '', category: '' },
    { ...(link.outlet && { outlet: link.outlet }), q: '', showResolved: false, _link: link.q || link.alert }
  );
  // weekly-trends search + category. From the HOD panel: ?q=<outlet code> (and #trends to jump there)
  const [tf, setTf] = useState(() => ({ q: new URLSearchParams(window.location.search).get('q') || '', category: '' }));
  const [rebuild, setRebuild] = useState({ busy: false, msg: '' });
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  // Last data from this device first (9/12), then the live answer
  const userId = session?.user?.id;
  useEffect(() => {
    if (!userId) return;
    const c = readCache(`review.${days}`, userId);
    if (c) {
      setData((cur) => cur || c.data);
      setCachedAt((cur) => cur || c.at);
    }
  }, [userId, days]);

  const load = useCallback(async () => {
    try {
      const d = await api.data(days);
      if (d.language !== undefined) syncLangFromProfile(d.language);
      setData(d);
      setCachedAt(0);
      writeCache(`review.${days}`, userId, d);
      setError('');
    } catch (e) {
      setError(e.status === 401 ? 'signed_out' : e.status === 403 ? 'no_access' : e.message);
    }
  }, [days, userId]);

  useEffect(() => {
    if (!session) return undefined;
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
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
  const signOut = () => signOutHere(); // this device only; also takes it off their alerts (12/10)

  // Opened from a push alert (12/10): ?outlet=<id>&alert=<id>#needs-action -> that outlet's alerts, this one marked
  const focusAlert = link.alert;
  // Opened from the HOD panel with #trends: scroll to Weekly trends once the data is there
  const hasData = Boolean(data);
  useEffect(() => {
    if (!hasData || !focusAlert) return;
    const a = (data.alerts || []).find((x) => x.id === focusAlert);
    if (a?.status === 'resolved') setF((p) => (p.showResolved ? p : { ...p, showResolved: true })); // already handled: still show it
    // after the list renders (and the resolved toggle applies)
    setTimeout(() => document.getElementById(`alert-${focusAlert}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 150);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasData, focusAlert]);
  useEffect(() => {
    if (hasData && window.location.hash === '#trends') document.getElementById('trends')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hasData]);

  useValidPicks(f, setF, { outlet: (data?.outlets || []).map((o) => o.outlet_id) });
  const outletName = useMemo(() => Object.fromEntries((data?.outlets || []).map((o) => [o.outlet_id, o.name])), [data]);

  const matches = (outletId, platform, text, cls) => {
    if (f.outlet && outletId !== f.outlet) return false;
    if (f.platform && platform !== f.platform) return false;
    // "spam" isn't a sentiment: it picks the spam reviews, and the real sentiments leave spam out (same as the numbers)
    if (f.sentiment === 'spam') { if (!isSpam(cls)) return false; }
    else if (f.sentiment && (cls?.sentiment !== f.sentiment || isSpam(cls))) return false;
    if (f.category && !(cls?.categories || []).includes(f.category)) return false;
    const q = f.q.trim().toLowerCase();
    return !q || `${text || ''} ${outletName[outletId] || ''}`.toLowerCase().includes(q);
  };

  const reviews = (data?.reviews || []).filter((r) => matches(r.outlet_id, r.platform, `${r.comment} ${r.author_name}`, r.classification));
  const alerts = (data?.alerts || [])
    // 5/11: most urgent first (food safety, possible food safety, low rating, complaint), then the quiet CS items;
    // newest-first within each level (the sort is stable)
    .slice().sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
    .filter((a) => f.showResolved || a.status !== 'resolved')
    .filter((a) => matches(a.outlet_id, a.review?.platform, `${a.review?.comment} ${a.review?.author_name}`, a.review?.classification));
  // 5/11: quiet CS items (misclick, spam) are not "need follow-up" alerts: the tile counts what was pushed
  const openAlerts = (data?.alerts || []).filter((a) => a.status !== 'resolved' && !QUIET.has(a.severity) && (!f.outlet || a.outlet_id === f.outlet));

  // 14/10: ONE week for every outlet (was: each outlet's latest row ever — old weeks looked current when no reviews came in).
  // Default = last complete Mon–Sun week (MYT); the picker also lists earlier weeks that have data and "this week so far".
  const weekOptions = useMemo(() => {
    const set = new Set((data?.trends || []).map((r) => r.week_start_date));
    set.add(LAST_WEEK);
    return [...set].sort().reverse();
  }, [data]);
  const shownWeek = tf.week || LAST_WEEK;
  const allTrends = useMemo(() => {
    const byOutlet = new Map((data?.trends || []).filter((r) => r.week_start_date === shownWeek).map((r) => [r.outlet_id, r]));
    // every outlet the user can see: its row for that week, or "no reviews that week"
    const rows = (data?.outlets || []).map((o) => byOutlet.get(o.outlet_id) ||
      { id: `none-${o.outlet_id}`, outlet_id: o.outlet_id, week_start_date: shownWeek, total_reviews: 0, empty: true });
    // outlets with complaints first, then with reviews, then the quiet ones; A–Z within each group
    const rank = (r) => (r.top_complaint_driver ? 0 : r.total_reviews > 0 ? 1 : 2);
    return rows.sort((a, b) => rank(a) - rank(b) || (outletName[a.outlet_id] || '').localeCompare(outletName[b.outlet_id] || ''));
  }, [data, outletName, shownWeek]);
  const weekLabel = (ymd) => new Date(`${ymd}T00:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
  const outletCode = useMemo(() => Object.fromEntries((data?.outlets || []).map((o) => [o.outlet_id, o.code])), [data]);
  // Category filter: outlets with complaints in that category (count column), or where it's the top complaint
  const TREND_COUNT = { FOOD_QUALITY: 'food_quality_complaints', SERVICE: 'service_complaints', DELIVERY: 'delivery_complaints', CLEANLINESS: 'cleanliness_complaints' };
  const trends = allTrends.filter((row) => {
    if (tf.category === 'NONE') { if (row.top_complaint_driver || row.empty) return false; }
    else if (tf.category && !(row.top_complaint_driver === tf.category || Number(row[TREND_COUNT[tf.category]] || 0) > 0)) return false;
    const q = tf.q.trim().toLowerCase();
    return !q || `${outletCode[row.outlet_id] || ''} ${outletName[row.outlet_id] || ''}`.toLowerCase().includes(q);
  });

  // numbers leave spam out (14/10): a bot's 1★ ad must not pull an outlet's average down
  const counted = reviews.filter((r) => !isSpam(r.classification));
  const rated = counted.filter((r) => r.rating != null);
  const avg = rated.length ? rated.reduce((s, r) => s + Number(r.rating), 0) / rated.length : null;
  const negPct = counted.length ? Math.round((counted.filter((r) => r.classification?.sentiment === 'negative').length / counted.length) * 100) : null;

  // Operations team: rebuild this week's trends now (same job as Monday 1am, incl. AI fixes)
  const rebuildTrends = async () => {
    setRebuild({ busy: true, msg: '' });
    try {
      const r = await api.rebuildTrends('current');
      setRebuild({ busy: false, msg: `${t('Rebuilt week of {week}: {outlets} outlet(s), {ai} AI fix(es).', r)}${r.ai_error ? ` ${t('AI problem: {error}', { error: r.ai_error })}` : ''}` });
      await load();
      if (r.week) setTf((p) => ({ ...p, week: r.week })); // show the week that was just rebuilt
    } catch (e) {
      setRebuild({ busy: false, msg: t("Couldn't rebuild: {error}", { error: e.message }) });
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
          <div className="eyebrow">{t('Review Watcher')}</div>
          <h1>{error === 'no_access' ? t('No access') : t('Please sign in')}</h1>
          <p className="muted">
            {error === 'no_access'
              ? t("Your account doesn't have a role for Review Watcher yet.")
              : t('Sign in to the Operations Hub first, then open Review Watcher from there.')}
          </p>
          <a className="btn btn-primary block" href={hubHome}>{t('Go to Operations Hub')}</a>
        </div>
      </div>
    );
  }

  const platforms = [...new Set((data?.reviews || []).map((r) => r.platform))].sort();

  const pullVisible = pullDistance > 0 || refreshing;
  const clock = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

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
        <div className="top-row">
          <BackLink hubHome={hubHome} />
          <div className="top-tools">
            <button type="button" className="icon-tool" onClick={handleRefresh} disabled={refreshing} title={t('Refresh reviews and alerts now')} aria-label={t('Refresh')}>
              <span className={`refresh-icon ${refreshing ? 'spinning' : ''}`} aria-hidden="true">⟳</span>
            </button>
            <span className="ops-bell-slot" />
            <AccountMenu
              name={data?.name || session.user?.email}
              detail={data ? `${ROLE[data.role] ? t(ROLE[data.role]) : data.role} · ${data.outlets.length === 1 ? t('1 outlet') : t('{n} outlets', { n: data.outlets.length })}` : t('Signed in')}
              push={push}
              hubHome={hubHome}
              onSignOut={signOut}
            >
              <LangSelect />
            </AccountMenu>
          </div>
        </div>
        <div>
          <div className="eyebrow">{t('Review Watcher')}</div>
          <h1>{t('Customer reviews')}</h1>
          <p className="muted">{t('Grab, foodpanda, ShopeeFood and Google — classified automatically, serious ones sent the same day.')}</p>
        </div>
      </header>

      {push.error && <div className="error">{push.error}</div>}
      {updateReady && (
        <div className="update-banner">
          <span>{t('A new version of Review Watcher is available.')}</span>
          <button type="button" onClick={() => window.location.reload()}>{t('Update now')}</button>
        </div>
      )}
      {data && <p className="updated muted small">{t('Updated {time} · refreshes every minute', { time: clock(data.generated_at) })}{cachedAt ? ` · ${t('Refreshing…')}` : ''}</p>}

      {data?.truncated && <div className="error">{t('Too many reviews to show them all: counts for this period are incomplete. Choose a shorter period.')}</div>}
      {error && error !== 'signed_out' && <div className="error">{t("Couldn't load reviews: {error}", { error })}</div>}

      <div className="filters" role="group" aria-label={t('Filters')}>
        {data?.outlets?.length > 1 && (
          <select value={f.outlet} onChange={set('outlet')} aria-label={t('Outlet')}>
            <option value="">{t('All outlets')}</option>
            {data.outlets.map((o) => (
              <option key={o.outlet_id} value={o.outlet_id}>{o.code} · {o.name.replace(/^US Pizza /, '')}</option>
            ))}
          </select>
        )}
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label={t('Period')}>
          <option value={7}>{t('Last {n} days', { n: 7 })}</option>
          <option value={30}>{t('Last {n} days', { n: 30 })}</option>
          <option value={90}>{t('Last {n} days', { n: 90 })}</option>
        </select>
        <select value={f.platform} onChange={set('platform')} aria-label={t('Platform')}>
          <option value="">{t('All platforms')}</option>
          {platforms.map((p) => <option key={p} value={p}>{PLATFORM[p] || p}</option>)}
        </select>
        <select value={f.sentiment} onChange={set('sentiment')} aria-label={t('Sentiment')}>
          <option value="">{t('Any sentiment')}</option>
          <option value="negative">{t('Negative')}</option>
          <option value="neutral">{t('Neutral')}</option>
          <option value="positive">{t('Positive')}</option>
          <option value="spam">{t('Spam / not about us')}</option>
        </select>
        <select value={f.category} onChange={set('category')} aria-label={t('Category')}>
          <option value="">{t('Any category')}</option>
          {Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
        </select>
        <input type="search" placeholder={t('Search reviews')} value={f.q} onChange={set('q')} aria-label={t('Search reviews')} />
      </div>

      <div className="tiles">
        <div className="tile"><span className="tile-label">{t('Reviews')}</span><span className="tile-value">{data ? counted.length : '–'}</span><span className="muted small">{t('last {n} days', { n: days })}{reviews.length > counted.length ? ` · ${t('{n} spam not counted', { n: reviews.length - counted.length })}` : ''}</span></div>
        <div className="tile"><span className="tile-label">{t('Average rating')}</span><span className="tile-value">{avg == null ? '–' : avg.toFixed(1)}<span className="tile-unit">★</span></span><span className="muted small">{t('{n} rated', { n: rated.length })}</span></div>
        <div className="tile"><span className="tile-label">{t('Negative')}</span><span className="tile-value">{negPct == null ? '–' : `${negPct}%`}</span><span className="muted small">{t('of reviews')}</span></div>
        <div className={`tile ${openAlerts.length ? 'tile-alert' : ''}`}><span className="tile-label">{t('Open alerts')}</span><span className="tile-value">{data ? openAlerts.length : '–'}</span><span className="muted small">{t('need follow-up')}</span></div>
      </div>

      <Legend
        items={[
          { color: 'red', label: t('Food safety'), text: t('Possible food-safety problem. The outlet, customer service and HOD are alerted.') },
          { color: 'amber', label: t('Low rating'), text: t('1 or 2 stars with a comment. The outlet and customer service are alerted.') },
          { color: 'amber', label: t('Complaint'), text: t('Negative comment about food quality or cleanliness. The outlet is alerted.') },
          { label: t('Acknowledge'), text: t('You have seen it and are handling it.') },
          { label: t('Resolve'), text: t('It is dealt with. Food-safety alerts can only be resolved by customer service or operations.') },
        ]}
        note={t('1 or 2 stars without a comment never raise an alert.')}
      />

      <PagedSection id="rw-needs-action" anchor="needs-action" title={t('Needs action')} items={alerts} loading={!data}
        actions={(
          <label className="check small">
            <input type="checkbox" checked={f.showResolved} onChange={set('showResolved')} /> {t('Show resolved (7 days)')}
          </label>
        )}
        empty={<p className="all-clear"><span className="dot dot-green" aria-hidden="true">✓</span> {t('Nothing needs action.')}</p>}>
        {(shown) => (
          <ul className="alerts">
            {shown.map((a) => (
              <AlertCard key={a.id} alert={a} outletName={outletName[a.outlet_id]} role={data.role} onUpdate={update} focused={a.id === focusAlert} />
            ))}
          </ul>
        )}
      </PagedSection>

      <PagedSection id="rw-trends" anchor="trends" title={t('Weekly trends')} items={trends} loading={!data} showCount={false}
        note={<span className="muted small">
            {allTrends.length ? `${t('{n} of {total} outlets', { n: trends.length, total: allTrends.length })} · ` : ''}
            {t('week of {date}', { date: weekLabel(shownWeek) })} · {t('built every Monday 1am')}
          </span>}
        actions={<>{data?.role === 'operations_team' && (
            <button type="button" className="tool" onClick={rebuildTrends} disabled={rebuild.busy} title={t('Rebuild this week so far, including AI suggested fixes')}>
              {rebuild.busy ? t('Rebuilding… (can take 1–3 minutes)') : t('Rebuild this week')}
            </button>
          )}</>}
        top={<>
        {rebuild.msg && <p className="muted small">{rebuild.msg}</p>}
        {allTrends.length > 0 && (
          <div className="filters" role="group" aria-label={t('Weekly trends filters')}>
            <select value={shownWeek} onChange={(e) => setTf((p) => ({ ...p, week: e.target.value }))} aria-label={t('Week')}>
              {weekOptions.map((w) => (
                <option key={w} value={w}>
                  {w === LAST_WEEK ? t('Last week ({date})', { date: weekLabel(w) }) : w > LAST_WEEK ? t('This week so far ({date})', { date: weekLabel(w) }) : t('Week of {date}', { date: weekLabel(w) })}
                </option>
              ))}
            </select>
            <input type="search" placeholder={t('Search outlet name or code')} value={tf.q} onChange={(e) => setTf((p) => ({ ...p, q: e.target.value }))} aria-label={t('Search outlets in weekly trends')} />
            <select value={tf.category} onChange={(e) => setTf((p) => ({ ...p, category: e.target.value }))} aria-label={t('Complaint category')}>
              <option value="">{t('All categories')}</option>
              {Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{t('{category} complaints', { category: t(v) })}</option>)}
              <option value="NONE">{t('No complaints')}</option>
            </select>
          </div>
        )}
        </>}
        empty={allTrends.length === 0
          ? <p className="muted">{t("No weekly report yet — the first one is built on Monday 1am from the previous week's reviews.")}</p>
          : <p className="muted">{t('No outlets match this search.')}</p>}>
        {(shown) => (
          <div className="table-wrap trends-wrap">
            <table className="trends">
              <thead>
                <tr>
                  <th scope="col">{t('Outlet')}</th><th scope="col">{t('Week')}</th><th scope="col">{t('Reviews')}</th><th scope="col">{t('Avg ★')}</th>
                  <th scope="col">{t('Food')}</th><th scope="col">{t('Service')}</th><th scope="col">{t('Delivery')}</th><th scope="col">{t('Clean')}</th>
                  <th scope="col">{t('Top complaint → suggested fix')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.id}>
                    <th scope="row"><span className="muted">{outletCode[row.outlet_id]}</span> {(outletName[row.outlet_id] || '').replace(/^US Pizza /, '')}</th>
                    <td className="nowrap">{weekLabel(row.week_start_date)}</td>
                    <td>{row.total_reviews}</td>
                    <td>{row.average_rating ?? '–'}</td>
                    <td>{row.empty ? '–' : row.food_quality_complaints}</td>
                    <td>{row.empty ? '–' : row.service_complaints}</td>
                    <td>{row.empty ? '–' : row.delivery_complaints}</td>
                    <td>{row.empty ? '–' : row.cleanliness_complaints}</td>
                    <td>
                      {row.empty ? <span className="muted">{t('No reviews that week')}</span> : row.top_complaint_driver ? (
                        <>
                          <strong>{catLabel(row.top_complaint_driver)}</strong>
                          {row.fix_source === 'ai' && <span className="ai-tag" title={t("Written by AI from this week's complaint reviews")}>AI</span>}
                          {row.ai_summary && <div className="ai-summary">{row.ai_summary}</div>}
                          {/* the fixed fallback lines are translated; AI-written ones stay as written */}
                          <div>→ {row.fix_source === 'ai' ? row.suggested_fix : t(row.suggested_fix)}</div>
                        </>
                      ) : <span className="muted">{t('No complaints')}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PagedSection>

      <PagedSection id="rw-reviews" title={t('Latest reviews')} items={reviews} loading={!data}
        note={t('{n} shown', { n: reviews.length })}
        empty={<p className="muted">{t('No reviews match these filters.')}</p>}>
        {(shown) => (
          <ul className="reviews">
            {shown.map((r) => (
              <li key={r.id}>
                <div className="review-top">
                  <Stars n={r.rating} />
                  <span className="muted small">{PLATFORM[r.platform] || r.platform} · {outletName[r.outlet_id]} · {ago(r.review_created_at || r.ingested_at)}</span>
                  {/* while the AI is still reading it, the SetFit tags are only a first guess and nothing has been sent */}
                  {r.classification?.llm_status === 'pending'
                    ? <span className="pill pill-grey" title={t('First guess only. The AI is still reading this review, no alert has been sent yet.')}><span className="pill-icon">…</span>{t('AI checking…')}</span>
                    : r.classification?.requires_alert && <span className="pill pill-amber"><span className="pill-icon">!</span>{t('Alerted')}</span>}
                  {r.classification?.source === 'llm' && <span className="ai-tag" title={t('Checked by AI (negation, sarcasm, mixed reviews)')}>AI</span>}
                </div>
                {r.comment ? <p className="review-text">{r.comment}</p> : <p className="muted small">{t('No comment')}</p>}
                <div className={`chips${r.classification?.llm_status === 'pending' ? ' chips-provisional' : ''}`}>
                  {r.classification ? (
                    <>
                      {isSpam(r.classification) && <span className="pill pill-grey" title={t('The AI says this is not a review of US Pizza (ad, gibberish or another shop). Not counted in the numbers.')}><span className="pill-icon">⊘</span>{t('Spam / not about us')}</span>}
                      <SentimentPill s={r.classification.sentiment} />
                      {r.classification.categories.map((c) => <span key={c} className="chip">{catLabel(c)}</span>)}
                    </>
                  ) : (
                    <span className="chip chip-wait">{t('Classifying…')}</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </PagedSection>

    </div>
  );
}
