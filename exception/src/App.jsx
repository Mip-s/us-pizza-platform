import { useCallback, useEffect, useMemo, useState } from 'react';
import { PagedSection } from './Paged.jsx';
import { supabase, HUB_URL, signOutHere } from './supabase.js';
import { usePush, useUpdateCheck, usePullToRefresh, PULL_THRESHOLD } from './hooks.js';
import { loadAll, updateException, ROLES } from './data.js';
import AccountMenu, { BackLink } from './AccountMenu.jsx';
import LangSelect from './LangSelect.jsx';
import DataTools from './DataTools.jsx';
import Trends from './Trends.jsx';
import { t, useLang, locale, syncLangFromProfile } from './i18n.js';
import { useSticky, useValidPicks, readCache, writeCache, anyFilter, clearLinkParams } from './sticky.js';

const REFRESH_MS = 2 * 60 * 1000;
const IN_HUB = window.location.pathname.startsWith('/exception');
const hubHome = IN_HUB ? '/' : HUB_URL;
const ROLE = { operations_team: 'Operations Team', area_manager: 'Area Manager', outlet_manager: 'Outlet Manager' };
const shortName = (n = '') => n.replace(/^US Pizza /, '');
const money = (v) => `RM${Math.round(Number(v) || 0).toLocaleString('en-MY')}`;
const dayName = (ymd) => new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
const hm = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
const dmhm = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const regionName = (r) => r || t('Unassigned');
const KIND = {
  sales_drop: 'Sales far below normal', no_sales: 'No sales in the report',
  discount_spike: 'Discounts far above usual', void_spike: 'Voids far above usual',
};
const SALES_KINDS = ['sales_drop', 'no_sales'];
const CRIT_RM = 500; // RM at stake from which an exception shows red (worker/rules.js)
const STATUS = { open: 'Open', acknowledged: 'Looking into it', resolved: 'Resolved' };

export default function App() {
  const [session, setSession] = useState(undefined);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [flash, setFlash] = useState('');
  const [trendOutlet, setTrendOutlet] = useState('');
  // Region remembered on this device, shared with the other apps (9/12); a link's ?q= (hub, push) starts from the plain view
  const [f, setF] = useSticky('exception', { region: '' }, { q: new URLSearchParams(window.location.search).get('q') || '', outlets: new URLSearchParams(window.location.search).get('outlets') || '' });
  const CACHE_KEY = 'exception';
  const push = usePush(session);
  const { updateReady, check: checkForUpdate } = useUpdateCheck();
  useLang();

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
      const d = await loadAll(35);
      syncLangFromProfile(d.profile?.preferred_language);
      setData(d);
      setCachedAt(0);
      writeCache(CACHE_KEY, session.user.id, d);
      setError('');
    } catch (e) {
      setError(e.status === 401 ? 'signed_out' : e.status === 403 ? 'no_access' : e.message);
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

  const outletBy = useMemo(() => Object.fromEntries((data?.outlets || []).map((o) => [o.outlet_id, o])), [data]);
  const regions = useMemo(() => [...new Set((data?.outlets || []).map((o) => o.region).filter(Boolean))].sort(), [data]);
  useValidPicks(f, setF, { region: regions });
  const salesBy = useMemo(() => {
    const m = {};
    for (const s of data?.sales || []) (m[s.outlet_id] ||= []).push(s);
    return m;
  }, [data]);
  const voidsBy = useMemo(() => {
    const m = {};
    for (const v of data?.voids || []) m[`${v.outlet_id}|${v.business_date}`] = Number(v.net) || 0;
    return m;
  }, [data]);
  const linkOutlets = f.outlets ? new Set(f.outlets.split(',').map((c) => c.trim()).filter(Boolean)) : null;
  const inScope = (outletId) => {
    const o = outletBy[outletId];
    if (!o) return false;
    if (f.region && o.region !== f.region) return false;
    if (linkOutlets && !linkOutlets.has(o.code)) return false; // ?outlets= from an alert about several outlets (9/12)
    const q = f.q.trim().toLowerCase();
    return !q || `${o.code} ${o.name}`.toLowerCase().includes(q);
  };

  // ---------- gate ----------
  if (session === undefined) return <div className="boot" />;
  const noAccess = error === 'no_access' || (data && !ROLES.includes(data.profile?.role));
  if (!session || error === 'signed_out' || noAccess) {
    return (
      <div className="gate">
        <div className="card gate-card">
          <img src={`${import.meta.env.BASE_URL}logo.jpeg`} alt="US Pizza" className="gate-logo" />
          <div className="eyebrow">{t('Exception Agent')}</div>
          <h1>{noAccess ? t('No access') : t('Please sign in')}</h1>
          <p className="muted">{noAccess ? t("Your account doesn't have access to the Exception Agent.") : t('Sign in to the Operations Hub first, then open the Exception Agent from there.')}</p>
          <a className="btn btn-primary block" href={hubHome}>{t('Go to Operations Hub')}</a>
        </div>
      </div>
    );
  }

  const exceptions = (data?.exceptions || []).filter((e) => inScope(e.outlet_id));
  const open = exceptions.filter((e) => e.status !== 'resolved');
  const resolved = exceptions.filter((e) => e.status === 'resolved');
  const lastDay = (data?.sales || []).reduce((m, s) => (s.business_date > m ? s.business_date : m), '');
  const lastDayFlags = [...new Set(exceptions.filter((e) => e.business_date === lastDay).map((e) => e.outlet_id))];
  const lastUpload = data?.uploads?.find((u) => u.kind !== 'voids');
  const name = data?.profile?.full_name || session.user?.email;
  const pullVisible = pullDistance > 0 || refreshing;
  const role = data?.profile?.role;

  // trends graph: the outlet asked for (?outlet=<code> or a card's Trends button), else the only outlet, else the
  // outlet of the top open exception
  const trendId = trendOutlet
    || (data?.outlets?.find((o) => o.code === new URLSearchParams(window.location.search).get('outlet'))?.outlet_id)
    || (data?.outlets?.length === 1 ? data.outlets[0].outlet_id : open[0]?.outlet_id) || '';
  const showTrends = (outletId) => {
    setTrendOutlet(outletId);
    requestAnimationFrame(() => document.getElementById('trends')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const act = async (e, status, note) => {
    try {
      await updateException(e.id, status, note);
      await load();
    } catch (err) {
      setFlash(t("Couldn't save: {error}", { error: err.message }));
    }
  };

  return (
    <div className="wrap">
      <div className={`pull-indicator ${pullVisible ? 'pull-visible' : ''} ${refreshing ? 'pull-refreshing' : ''}`}
        style={pullDistance > 0 ? { transform: `translate(-50%, ${pullDistance}px)`, transition: 'none' } : undefined} aria-hidden="true">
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
          <div className="eyebrow">{t('Exception Agent')}</div>
          <h1>{t('Daily exceptions')}</h1>
          <p className="muted">{t("Each outlet against its own normal: sales far below what an AI model (Chronos-2) expected, discounts or voids far above its usual. Ranked by RM at stake and sent to the area manager and HOD after each upload.")}</p>
        </div>
      </header>

      {push.error && <div className="error">{push.error}</div>}
      {updateReady && (
        <div className="update-banner">
          <span>{t('A new version of the Exception Agent is available.')}</span>
          <button type="button" onClick={() => window.location.reload()}>{t('Update now')}</button>
        </div>
      )}
      {data && <p className="updated muted small">{t('Updated {time}', { time: hm(data.generated_at) })}{cachedAt ? ` · ${t('Refreshing…')}` : ''}{lastUpload ? ` · ${t('Sales data up to {day} (uploaded {at})', { day: lastUpload.date_to ? dayName(lastUpload.date_to) : '–', at: dmhm(lastUpload.imported_at) })}` : ''}</p>}
      {error && !['signed_out', 'no_access'].includes(error) && <div className="error">{t("Couldn't load: {error}", { error })}</div>}
      {flash && <div className="flash" role="status"><span>{flash}</span><button type="button" className="link-btn" onClick={() => setFlash('')}>{t('Dismiss')}</button></div>}

      {!data ? (
        <p className="muted">{t('Loading…')}</p>
      ) : (
        <>
          {!lastUpload && (
            <div className="waiting">
              <strong>{t('Waiting for data.')}</strong> {data.is_ops ? t('Upload the Sales Summary Listing on the hub home page to start.') : t('Operations uploads the daily sales.')}
            </div>
          )}

          <div className="tiles">
            <div className={`tile ${open.length ? 'tile-alert' : ''}`}>
              <span className="tile-label">{t('Needs attention')}</span><span className="tile-value">{open.length}</span>
              <span className="muted small">{t('open exceptions · last {n} days', { n: data.days })}</span>
            </div>
            <div className="tile">
              <span className="tile-label">{t('Latest sales day')}</span><span className="tile-value tile-text">{lastDay ? dayName(lastDay) : '–'}</span>
              <span className="muted small">{lastDay ? (lastDayFlags.length === 1 ? t('1 outlet flagged') : t('{n} outlets flagged', { n: lastDayFlags.length })) : t('no sales uploaded yet')}</span>
            </div>
            <div className="tile">
              <span className="tile-label">{t('Resolved')}</span><span className="tile-value">{resolved.length}</span>
              <span className="muted small">{t('last {n} days', { n: data.days })}</span>
            </div>
          </div>

          {data.outlets.length > 1 && (
            <div className="filters" role="group" aria-label={t('Filters')}>
              {regions.length > 1 && (
                <select value={f.region} onChange={(e) => setF((p) => ({ ...p, region: e.target.value }))} aria-label={t('Region')}>
                  <option value="">{t('All regions')}</option>
                  {regions.map((r) => <option key={r} value={r}>{regionName(r)}</option>)}
                </select>
              )}
              <input type="search" placeholder={t('Search outlet name or code')} value={f.q} onChange={(e) => setF((p) => ({ ...p, q: e.target.value }))} aria-label={t('Search outlets')} />
              {linkOutlets && (
                <button type="button" className="link-chip" onClick={() => setF((p) => ({ ...p, outlets: '' }))} title={[...linkOutlets].join(', ')}>
                  {t('Showing {n} outlets from the alert', { n: linkOutlets.size })} · {t('Show all outlets')} ✕
                </button>
              )}
              {anyFilter({ region: f.region, q: f.q, outlets: f.outlets }) && (
                <button type="button" className="clear-filters" onClick={() => { setF((p) => ({ ...p, region: '', q: '', outlets: '' })); clearLinkParams(); }}>
                  ✕ {t('Clear filters')}
                </button>
              )}
            </div>
          )}

          <PagedSection id="exc-open" anchor="needs-attention" title={t('Needs attention')} items={open}
            empty={<p className="muted">{t('Nothing flagged on the days uploaded.')}</p>}>
            {(shown) => <ul className="exc-list">{shown.map((e) => <ExceptionCard key={e.id} e={e} o={outletBy[e.outlet_id]} sales={salesBy[e.outlet_id] || []} voids={voidsBy} onAct={act} onTrend={showTrends} />)}</ul>}
          </PagedSection>

          <Trends outlets={data.outlets} outletId={trendId} onPick={setTrendOutlet} />

          {data.is_ops && <DataTools outlets={data.outlets} uploads={data.uploads} />}

          <PagedSection id="exc-resolved" title={t('Resolved')} items={resolved} defaultOpen={false} showCount={false}
            empty={<p className="muted">{t('No resolved exceptions in this period.')}</p>}>
            {(shown) => <ul className="exc-list">{shown.map((e) => <ExceptionCard key={e.id} e={e} o={outletBy[e.outlet_id]} sales={salesBy[e.outlet_id] || []} voids={voidsBy} onAct={act} onTrend={showTrends} />)}</ul>}
          </PagedSection>

          <p className="muted small rules-note">
            {t('How it works: the AI model (Chronos-2) looks at each outlet\'s sales up to the day before and predicts that day, with a usual range. A day below half of the prediction is flagged; "no sales" means the outlet sold the week before but is missing from the report. When the model can\'t be reached, the outlet\'s usual sales for that weekday are used instead. Several outlets flagged on the same day usually means one common cause (rain, a holiday, a system problem).')}{' '}
            {t('Discounts and voids are compared with the outlet\'s own last 28 days: a day is flagged when its discount share is at least 10 points above usual (and RM150+ extra), or when it voided at least 3x its usual, RM200+ and 10%+ of that day\'s sales. Voids are only checked on days a Voids export was uploaded.')}
          </p>
        </>
      )}
    </div>
  );
}

function ExceptionCard({ e, o, sales, voids, onAct, onTrend }) {
  const [note, setNote] = useState('');
  const isSales = SALES_KINDS.includes(e.kind);
  const crit = isSales ? e.kind === 'no_sales' || e.pct_of_expected < 30 : Number(e.impact) >= CRIT_RM;
  const badge = e.kind === 'no_sales' ? t('No sales')
    : e.kind === 'sales_drop' ? `${e.pct_of_expected}%`
    : e.kind === 'discount_spike' ? t('{n}% disc.', { n: e.value })
    : money(e.value);
  // the sparkline follows what was flagged
  const series = e.kind === 'discount_spike'
    ? sales.filter((s) => Number(s.gross) > 0).map((s) => ({ d: s.business_date, v: (100 * Number(s.discount)) / Number(s.gross) }))
    : e.kind === 'void_spike'
      ? sales.map((s) => ({ d: s.business_date, v: voids[`${e.outlet_id}|${s.business_date}`] || 0 }))
      : sales.map((s) => ({ d: s.business_date, v: Number(s.net) }));
  const level = isSales ? e.expected : e.usual;
  return (
    <li className={`exc exc-${e.status} exc-kind-${e.kind}`}>
      <div className="exc-head">
        <div>
          <strong><span className="muted">{o?.code}</span> {shortName(o?.name)}</strong>
          <div className="muted small">{regionName(o?.region)} · {dayName(e.business_date)}</div>
        </div>
        <span className={`exc-badge ${crit ? 'crit' : 'warn'}`}>{badge}</span>
      </div>
      <div className="exc-body">
        <div>
          <strong>{t(KIND[e.kind])}</strong>
          <div className="small">
            {e.kind === 'no_sales' && t('Usually about {exp} on this day.', { exp: money(e.expected) })}
            {e.kind === 'sales_drop' && t('{net} from {bills} bills · usually about {exp}', { net: money(e.net_sales), bills: e.bills ?? '–', exp: money(e.expected) })}
            {e.kind === 'discount_spike' && t('Discounts were {value}% of sales (usually {usual}%) · about {extra} more discount than usual', { value: e.value, usual: e.usual, extra: money(e.impact) })}
            {e.kind === 'void_spike' && t('{value} voided in {bills} bills (usually about {usual} a day) · {pct}% of the day\'s sales', { value: money(e.value), bills: e.bills ?? '–', usual: money(e.usual), pct: e.net_sales > 0 ? Math.round((100 * e.value) / e.net_sales) : '–' })}
            {isSales && e.usual_low != null && <span className="muted"> ({t('normal range {low}–{high}', { low: money(e.usual_low), high: money(e.usual_high) })})</span>}
          </div>
          {isSales && e.same_day > 0 && <div className="muted small">{t('{n} other outlets were also low that day — possibly a common cause.', { n: e.same_day })}</div>}
          <div className="muted small">
            {isSales ? (e.method === 'chronos2' ? t('Expected by the AI model') : t('Expected from the weekday average')) : t("Compared with the outlet's last 28 days")}
            {e.impact > 0 && ` · ${t('{rm} at stake', { rm: money(e.impact) })}`} · {t(STATUS[e.status])}
          </div>
        </div>
        <Spark series={series} day={e.business_date} level={level} label={t(e.kind === 'discount_spike' ? 'Discount %, last 28 days' : e.kind === 'void_spike' ? 'Voids, last 28 days' : 'Sales, last 28 days')} />
      </div>
      {e.note && <pre className="exc-note small">{e.note}</pre>}
      <div className="exc-actions">
        <input type="text" placeholder={t('Note (what happened?)')} value={note} onChange={(ev) => setNote(ev.target.value)} maxLength={500} />
        {e.status === 'open' && <button type="button" className="btn" onClick={() => { onAct(e, 'acknowledged', note); setNote(''); }}>{t('Looking into it')}</button>}
        {e.status !== 'resolved' && <button type="button" className="btn btn-primary" onClick={() => { onAct(e, 'resolved', note); setNote(''); }}>{t('Resolve')}</button>}
        {e.status === 'resolved' && <button type="button" className="btn" onClick={() => { onAct(e, 'open', note); setNote(''); }}>{t('Reopen')}</button>}
        <button type="button" className="link-btn exc-trend-btn" onClick={() => onTrend(e.outlet_id)}>{t('📈 Trends')}</button>
      </div>
    </li>
  );
}

// The outlet's last 28 days up to the flagged day (sales, discount % or voids); the flagged day in red, the
// expected / usual level dashed. series: [{ d, v }] in date order
function Spark({ series, day, level, label }) {
  const pts = series.filter((p) => p.d <= day).slice(-28);
  if (pts.length < 3) return null;
  const W = 180;
  const H = 48;
  const max = Math.max(...pts.map((p) => p.v), Number(level) || 0, 1);
  const x = (i) => (i / (pts.length - 1)) * (W - 6) + 3;
  const y = (v) => H - 3 - (Number(v) / max) * (H - 6);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  return (
    <svg className="spark" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {level > 0 && <line x1="0" x2={W} y1={y(level)} y2={y(level)} className="spark-exp" />}
      <path d={line} className="spark-line" />
      {last.d === day && <circle cx={x(pts.length - 1)} cy={y(last.v)} r="3.5" className="spark-dot" />}
    </svg>
  );
}
