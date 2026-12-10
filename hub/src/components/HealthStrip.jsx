import { useCallback, useEffect, useState } from 'react';
import { apiGet } from '../api.js';
import { t } from '../i18n.js';

// "Last updated" strip (30/10, operations only): when each part last ran, from GET /api/freshness. A part that has
// gone quiet turns amber / red here instead of failing unnoticed. Rules and thresholds live in worker/freshness.js.
const LABELS = {
  uptime: 'Device reports',
  review: 'Review checks',
  trends: 'Weekly trends',
  grn: 'GRN upload',
  exception: 'Sales upload',
};

export function ago(at, now = Date.now()) {
  if (!at) return t('never');
  const min = Math.max(0, Math.round((now - at) / 60000));
  if (min < 1) return t('just now');
  if (min < 60) return t('{n} min ago', { n: min });
  const h = Math.round(min / 60);
  if (h < 48) return t('{n} h ago', { n: h });
  return t('{n} days ago', { n: Math.round(h / 24) });
}

// Extra line under the time (only when something is worth saying)
function note(it) {
  if (it.key === 'review') {
    if (it.waiting) return t('{n} reviews waiting to be checked', { n: it.waiting });
    if (it.aiWaiting) return t('{n} AI checks stuck', { n: it.aiWaiting });
    if (it.modal) return t('Workers AI free limit reached, Modal is answering ({n} in 24 h)', { n: it.modal });
    if (it.noNewReviews) return t('No new reviews since {time}', { time: ago(it.lastReviewAt) });
  }
  if (it.level === 'unknown') return t("Can't read this right now");
  return null;
}

export default function HealthStrip() {
  const [data, setData] = useState(null);
  const load = useCallback(() => apiGet('/api/freshness').then(setData, () => setData(null)), []);
  useEffect(() => {
    load();
    // on screen only, refreshed when the tab comes back
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 5 * 60 * 1000);
    const onShow = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onShow);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [load]);

  if (!data?.items) return null;
  return (
    <section className="health-strip" aria-label={t('When each part last ran')}>
      <div className="eyebrow">{t('Last updated')}</div>
      <ul>
        {data.items.map((it) => {
          const level = it.level === 'unknown' ? 'grey' : it.level;
          const extra = note(it);
          return (
            <li key={it.key} className={`health-item health-${level}`}>
              <span className={`dot dot-${level}`} aria-hidden="true">{level === 'green' ? '✓' : level === 'grey' ? '' : '!'}</span>
              <span>
                <strong>{t(LABELS[it.key])}</strong> · {ago(it.at, data.generated_at)}
                {extra && <span className="health-note">{extra}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
