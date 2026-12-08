// Live outlet + station status from /api/status, polled every 30 s while the tab is visible,
// plus toasts for alerts raised since the previous poll.
import { useState, useEffect, useCallback, useRef } from 'react';
import { t } from '../i18n';
import { supabase, BASE } from '../lib/env';

export default function useStatus() {
  const [outlets, setOutlets] = useState([]);
  const [channelRows, setChannelRows] = useState([]);
  const [toasts, setToasts] = useState([]);
  const dismissToast = useCallback((id) => setToasts((prev) => prev.filter((x) => x.id !== id)), []);
  const [loading, setLoading] = useState(true);
  const [statusError, setStatusError] = useState('');

  // Live status comes from the dashboard's own API (/api/status, Cloudflare D1),
  // which only returns the outlets this user is allowed to see.
  const lastAlertIdRef = useRef(0);
  const failCountRef = useRef(0); // only show the banner after 2 failed refreshes in a row

  const fetchingRef = useRef(false); // one poll at a time: overlapping polls added the same alerts twice
  const fetchStatus = useCallback(async () => {
    if (fetchingRef.current) return;
    fetchingRef.current = true;
    try {
      const { data: { session: current } } = await supabase.auth.getSession();
      if (!current) return;
      const since = lastAlertIdRef.current;
      const res = await fetch(`${BASE}/api/status${since ? `?since=${since}` : ''}`, {
        headers: { Authorization: `Bearer ${current.access_token}` },
        cache: 'no-store',
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      failCountRef.current = 0;
      setStatusError('');

      const order = { CRITICAL_DOWN: 0, DEGRADED: 1, HEALTHY: 2, UNMONITORED: 3 };
      const sorted = (data.outlets || [])
        .slice()
        .sort((a, b) => (order[a.overall_status] ?? 9) - (order[b.overall_status] ?? 9) || a.code.localeCompare(b.code));
      setOutlets(sorted);
      setChannelRows(sorted.flatMap((o) => o.stations.map((s) => ({ ...s, outlet_id: o.outlet_id }))));

      // Toasts for alerts raised since the previous poll (not on first load)
      if (since && data.alerts?.length) {
        // Skip alerts already on screen: a duplicate id gave two toasts the same React key, and the
        // leftover copy could no longer be closed with ×.
        setToasts((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          const fresh = data.alerts
            .map((a) => ({
              id: `alert-${a.id}`,
              message: a.message,
              type: a.overall_status === 'CRITICAL_DOWN' ? 'critical' : a.overall_status === 'DEGRADED' ? 'high' : 'resolved',
            }))
            .filter((x) => !seen.has(x.id) && seen.add(x.id));
          return fresh.length ? [...prev, ...fresh].slice(-5) : prev; // newest 5 only, so a night of alerts can't fill the screen
        });
      }
      lastAlertIdRef.current = data.last_alert_id || since;
    } catch (error) {
      console.error('Error fetching status:', error);
      failCountRef.current += 1;
      if (failCountRef.current < 2) return; // ignore a single blip; keep showing the last good data
      setStatusError(
        error instanceof TypeError || /404|Unexpected token/.test(String(error.message))
          ? t('Live status service is not reachable. (Running locally? Start the Worker with "npx wrangler dev" too.)')
          : t('Could not load live status: {error}', { error: error.message })
      );
    } finally {
      fetchingRef.current = false;
      setLoading(false);
    }
  }, []);

  // Poll every 30 seconds while the tab is visible (and immediately when it becomes visible again). Hidden tabs
  // don't poll: every poll reads ~1k D1 rows and D1's free plan allows 5M reads/day (hit on 7/12).
  useEffect(() => {
    fetchStatus();
    const timer = setInterval(() => document.visibilityState === 'visible' && fetchStatus(), 30000);
    const onVisible = () => document.visibilityState === 'visible' && fetchStatus();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [fetchStatus]);

  return { outlets, channelRows, toasts, dismissToast, loading, statusError, fetchStatus };
}
