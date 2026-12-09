import { useCallback, useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { apiGet } from '../api.js';
import { cardStat } from '../cardStats.js';
import { useAuth, HOD_ROLES, canSeeModule } from '../auth.jsx';
import { MODULES } from '../modules.jsx';
import ModuleCard from '../components/ModuleCard.jsx';
import HodPanel from '../components/HodPanel.jsx';
import HealthStrip from '../components/HealthStrip.jsx';
import UploadDropzone from '../components/UploadDropzone.jsx';
import { t } from '../i18n.js';
import { isDesktop, isAlertsSkipped } from '../push.js';
import { readCache, writeCache } from '../sticky.js';

// Home: HOD Operations (outlet health) first, then one card per dashboard —
// both filtered by the signed-in user's role. Each card shows a live line (/api/stats, refreshed every minute).
// Someone with only one dashboard (technician, Central Kitchen, Customer Service) is taken straight into it —
// once per browser session, after alerts are on, so "← Operations Hub" still brings them back here.
export default function Hub() {
  const { profile, user } = useAuth();
  const role = profile?.role;
  const modules = MODULES.filter((m) => !m.hidden && canSeeModule(m, role));
  const showHod = HOD_ROLES.includes(role);
  const { push } = useOutletContext() || {};
  // Last card numbers saved on this device first (9/12), then the live ones
  const [stats, setStats] = useState(() => readCache('stats', user?.id)?.data || null);

  const loadStats = useCallback(
    () =>
      apiGet('/api/stats').then((d) => {
        setStats(d);
        writeCache('stats', user?.id, d);
      }, () => {}),
    [user?.id]
  );
  useEffect(() => {
    loadStats();
    const timer = setInterval(() => document.visibilityState === 'visible' && loadStats(), 60 * 1000); // on screen only (9/12)
    // A phone freezes the timer while the app is in the background (iOS), so the card kept the old numbers —
    // refresh as soon as the app comes back to the front.
    const onShow = () => {
      if (document.visibilityState === 'visible') loadStats();
    };
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('focus', onShow);
    window.addEventListener('pageshow', onShow);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('focus', onShow);
      window.removeEventListener('pageshow', onShow);
    };
  }, [loadStats]);

  // Only one dashboard: open it (alerts first — the hub's alerts step must be done)
  const only = modules.length === 1 && !showHod && modules[0].url ? modules[0].url : null;
  // ready = alerts on, or this device can't / chose not to (computer, 12/10) — the alerts step is out of the way
  const ready = push && (['on', 'unsupported'].includes(push.state) || (isDesktop() && isAlertsSkipped()));
  useEffect(() => {
    if (!only || !ready) return;
    try {
      if (sessionStorage.getItem('ops.autoOpened')) return;
      sessionStorage.setItem('ops.autoOpened', '1');
    } catch {
      return; // can't remember it: don't redirect (would loop)
    }
    window.location.replace(only);
  }, [only, ready]);

  useEffect(() => {
    document.title = `US Pizza ${t('Operations')}`;
  }, []);

  // 12/10: cards that need attention first (red, then amber), otherwise the usual order
  const RANK = { red: 0, amber: 1 };
  const cards = modules
    .map((m, i) => ({ m, i, stat: cardStat(m.key, stats, role) }))
    .sort((a, b) => (RANK[a.stat?.level] ?? 2) - (RANK[b.stat?.level] ?? 2) || a.i - b.i);

  return (
    <>
      {role === 'operations_team' && <UploadDropzone />}
      {role === 'operations_team' && <HealthStrip />}
      {showHod && <HodPanel scoped={role !== 'operations_team'} />}
      <section aria-labelledby="modules-title">
        <div className="section-head">
          <div>
            <div className="eyebrow">{t('Dashboards')}</div>
            <h2 id="modules-title">{t('Operations tools')}</h2>
          </div>
        </div>
        <div className="grid">
          {cards.map(({ m, stat }) => (
            <ModuleCard key={m.key} module={m} stat={stat} />
          ))}
        </div>
      </section>
    </>
  );
}
