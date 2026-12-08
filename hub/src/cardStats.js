// The live line on each hub card (from GET /api/stats, worker/stats.js): { level: 'red'|'amber'|'green'|'grey', text }.
// Numbers are in the user's own scope (their outlets / their jobs).
import { t } from './i18n.js';

const plural = (n, one, many) => (n === 1 ? t(one) : t(many, { n }));

export function cardStat(key, stats, role) {
  const s = stats?.[key];
  if (!s) return null;

  if (key === 'uptime') {
    if (s.down) return { level: 'red', text: plural(s.down, '1 outlet with a device down', '{n} outlets with a device down') };
    if (s.monitored) return { level: 'green', text: plural(s.monitored, 'All devices online · 1 outlet monitored', 'All devices online · {n} outlets monitored') };
    return { level: 'grey', text: t('No devices connected yet') };
  }

  if (key === 'review') {
    if (s.urgent) return { level: 'red', text: `${plural(s.open, '1 open complaint', '{n} open complaints')} · ${t('{n} urgent', { n: s.urgent })}` };
    if (s.open) return { level: 'amber', text: plural(s.open, '1 open complaint', '{n} open complaints') };
    return { level: 'green', text: t('No open complaints') };
  }

  if (key === 'maintenance') {
    if (role === 'technician') {
      if (!s.mine) return { level: 'green', text: t('No jobs for you right now') };
      const parts = [plural(s.mine, '1 job for you', '{n} jobs for you')];
      if (s.urgent) parts.push(t('{n} urgent', { n: s.urgent }));
      return { level: s.urgent ? 'red' : 'amber', text: parts.join(' · ') };
    }
    const parts = [];
    let level = 'green';
    if (s.urgent) {
      level = 'red';
      parts.push(plural(s.urgent, '1 urgent fault', '{n} urgent faults') + (s.overdue ? ` (${t('{n} overdue', { n: s.overdue })})` : ''));
    }
    const normal = s.open - s.urgent;
    if (normal > 0) parts.push(plural(normal, '1 other fault open', '{n} other faults open'));
    if (s.toConfirm && ['outlet_manager', 'area_manager'].includes(role)) {
      if (level === 'green') level = 'amber';
      parts.push(plural(s.toConfirm, '1 fix to confirm', '{n} fixes to confirm'));
    }
    return { level, text: parts.length ? parts.join(' · ') : t('No open faults') };
  }

  if (key === 'grn') {
    const missing = plural(s.missing, '1 PO without a GRN', '{n} POs without a GRN');
    if (s.offenders) return { level: 'red', text: `${plural(s.offenders, '1 repeat offender', '{n} repeat offenders')} · ${missing}` };
    if (s.missing) return { level: 'amber', text: missing };
    return { level: 'green', text: t('Every PO has a GRN') };
  }

  if (key === 'exception') {
    if (s.outlets) return { level: 'red', text: plural(s.outlets, '1 outlet with open exceptions', '{n} outlets with open exceptions') };
    if (s.data) return { level: 'green', text: t('No exceptions at any outlet') };
    return { level: 'grey', text: t('No sales uploaded yet') };
  }
  return null;
}
