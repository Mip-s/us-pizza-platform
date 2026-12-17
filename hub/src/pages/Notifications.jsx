import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { t, locale } from '../i18n.js';
import { supabase } from '../supabase.js';
import {
  MODULE_KEYS, MODULE_LABEL, TYPES, TONE, PAGE,
  fetchNotifications, markRead, markAllRead, announceChange, kindOf, markSeen,
} from '../notifications.js';

// Notification centre (15/10): the alerts every dashboard pushed to this person, newest first, kept 90 days.
// Filter by dashboard and type (kept in the address, so a link can open a filtered list), unread only.
// Tapping one marks it read and opens it where the push would have (same link).

const ICONS = {
  uptime: <path d="M3 12h4l3-8 4 16 3-8h4" />,
  review: <path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" />,
  maintenance: <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z" />,
  grn: (
    <>
      <path d="M21 8l-9-5-9 5 9 5 9-5z" />
      <path d="M3 8v8l9 5 9-5V8" />
      <path d="M12 13v8" />
    </>
  ),
  exception: (
    <>
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </>
  ),
};

const typeLabel = (m, c) => (TYPES[m]?.[c] ? t(TYPES[m][c]) : c);

function dayLabel(iso) {
  const d = new Date(iso);
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(new Date()) - start(d)) / 86400000);
  if (diff === 0) return t('Today');
  if (diff === 1) return t('Yesterday');
  return d.toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
}
// Back (15/10): to the page they came from (a module page or the hub, same site), else the hub home
const cameFromSite = () => {
  try {
    const r = new URL(document.referrer);
    return r.origin === window.location.origin && r.pathname !== '/notifications';
  } catch {
    return false;
  }
};

const timeOf = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });

export default function Notifications() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [canGoBack] = useState(() => cameFromSite() && window.history.length > 1);
  const goBack = () => (canGoBack ? window.history.back() : navigate('/'));
  const module = MODULE_KEYS.includes(params.get('module')) ? params.get('module') : '';
  const type = module && params.get('type') ? params.get('type') : '';
  const unread = params.get('unread') === '1';
  const q = (params.get('q') || '').trim();
  const filters = useMemo(() => ({ module, type, unread, q }), [module, type, unread, q]);
  // Search box (11/12): typed text goes into ?q= after a short pause, so the list doesn't reload on every key
  const [query, setQuery] = useState(() => params.get('q') || '');

  const [rows, setRows] = useState([]);
  const [more, setMore] = useState(false);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setStatus('loading');
    setError('');
    try {
      const page = await fetchNotifications(filters, 0);
      setRows(page);
      setMore(page.length === PAGE);
      setStatus('ready');
    } catch (e) {
      setError(e.message);
      setStatus('error');
    }
  }, [filters]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    document.title = `${t('Notifications')} · US Pizza ${t('Operations')}`;
  }, []);
  // Opening this page clears the bell: only alerts that arrive after this count as new (17/12)
  useEffect(() => {
    const seen = () =>
      supabase.auth.getSession().then(({ data }) => {
        const uid = data?.session?.user?.id;
        if (uid) {
          markSeen(uid);
          announceChange();
        }
      });
    seen();
    const onVisible = () => document.visibilityState === 'visible' && seen();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  // new alerts while the page is open: reload when the tab comes back
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  const loadMore = async () => {
    setBusy(true);
    try {
      const page = await fetchNotifications(filters, rows.length);
      setRows((r) => [...r, ...page]);
      setMore(page.length === PAGE);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const setFilter = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key === 'module') next.delete('type'); // types belong to one dashboard
    setParams(next, { replace: true });
  };

  useEffect(() => {
    if (query.trim() === q) return undefined;
    const id = setTimeout(() => setFilter('q', query.trim()), 350);
    return () => clearTimeout(id);
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  const anyFilterOn = Boolean(module || unread || q || query.trim());
  const clearAll = () => {
    setQuery('');
    const next = new URLSearchParams(params);
    ['module', 'type', 'unread', 'q'].forEach((k) => next.delete(k));
    setParams(next, { replace: true });
  };

  const open = async (n) => {
    if (!n.read_at) {
      try {
        await markRead([n.id]);
      } catch {
        /* still open it */
      }
    }
    if (n.url) window.location.href = n.url;
    else setRows((r) => r.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)));
  };

  const readAll = async () => {
    setBusy(true);
    try {
      await markAllRead();
      const now = new Date().toISOString();
      setRows((r) => (unread ? [] : r.map((x) => (x.read_at ? x : { ...x, read_at: now }))));
      announceChange();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const groups = [];
  for (const n of rows) {
    const label = dayLabel(n.created_at);
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(n);
  }
  const anyUnread = rows.some((n) => !n.read_at);

  return (
    <section aria-labelledby="notifs-title" className="notifs">
      <button type="button" className="notif-back" onClick={goBack}>
        {canGoBack ? t('← Back') : t('← Back to Operations')}
      </button>
      <div className="section-head">
        <div>
          <div className="eyebrow">{t('Every dashboard')}</div>
          <h2 id="notifs-title">{t('Notifications')}</h2>
          <p className="section-sub">{t('Alerts sent to you in the last 90 days, also the ones your phone missed.')}</p>
        </div>
        <button type="button" className="notif-readall" onClick={readAll} disabled={busy || !anyUnread}>
          {t('Mark all as read')}
        </button>
      </div>

      <div className="panel">
        <div className="search notif-search">
          <span className="search-icon" aria-hidden="true">⌕</span>
          <input
            type="search"
            className="search-input"
            placeholder={t('Search outlet, code or alert (e.g. Raja Uda, 081, CCTV)')}
            aria-label={t('Search notifications')}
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
        <div className="toolbar-row notif-filters">
          <select className="login-input" value={module} onChange={(e) => setFilter('module', e.target.value)} aria-label={t('Dashboard')}>
            <option value="">{t('All dashboards')}</option>
            {MODULE_KEYS.map((m) => (
              <option key={m} value={m}>{t(MODULE_LABEL[m])}</option>
            ))}
          </select>
          <select
            className="login-input"
            value={type}
            onChange={(e) => setFilter('type', e.target.value)}
            disabled={!module}
            aria-label={t('Type')}
            title={module ? undefined : t('Pick a dashboard first')}
          >
            <option value="">{t('All types')}</option>
            {module && Object.keys(TYPES[module]).map((c) => (
              <option key={c} value={c}>{typeLabel(module, c)}</option>
            ))}
          </select>
          <label className="notif-unread-toggle">
            <input type="checkbox" checked={unread} onChange={(e) => setFilter('unread', e.target.checked ? '1' : '')} />
            {t('Unread only')}
          </label>
          {anyFilterOn && (
            <button type="button" className="link-button notif-clear" onClick={clearAll}>
              ✕ {t('Clear filters')}
            </button>
          )}
        </div>

        {error && <div className="hod-error" role="alert">{t("Couldn't load notifications: {error}", { error })}</div>}
        {status === 'loading' && <p className="muted small" aria-busy="true">{t('Loading…')}</p>}
        {status === 'ready' && rows.length === 0 && (
          <p className="notif-empty muted">
            {q ? t('No notifications match "{q}".', { q }) : unread || module ? t('Nothing here with these filters.') : t('No notifications yet. Alerts from every dashboard will show up here.')}
          </p>
        )}

        {groups.map((g) => (
          <div key={g.label} className="notif-day">
            <h3 className="notif-day-label">{g.label}</h3>
            <ul className="notif-list">
              {g.items.map((n) => {
                const kind = kindOf(n);
                const tone = TONE[`${n.module}:${kind}`] || 'blue';
                return (
                  <li key={n.id}>
                    <button type="button" className={`notif-item${n.read_at ? '' : ' is-unread'}`} onClick={() => open(n)}>
                      <span className={`notif-icon tone-${tone}`} aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          {ICONS[n.module]}
                        </svg>
                      </span>
                      <span className="notif-main">
                        <span className="notif-title">
                          {!n.read_at && <span className="notif-dot" aria-label={t('Unread')} />}
                          {n.title}
                        </span>
                        {n.body && <span className="notif-body">{n.body}</span>}
                        <span className="notif-meta">
                          <span className={`notif-tag tone-${tone}`}>{t(MODULE_LABEL[n.module] || n.module)} · {typeLabel(n.module, kind)}</span>
                          <span>{timeOf(n.created_at)}</span>
                          {!n.delivered && <span className="notif-missed">{t('Not on your phone: alerts were off')}</span>}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}

        {more && (
          <button type="button" className="secondary-button notif-more" onClick={loadMore} disabled={busy}>
            {busy ? t('Loading…') : t('Show older')}
          </button>
        )}
      </div>
    </section>
  );
}
