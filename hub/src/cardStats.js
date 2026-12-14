// The live line on each hub card (from GET /api/stats, worker/stats.js): { level: 'red'|'amber'|'green'|'grey', text }.
// Numbers are in the user's own scope (their outlets / their jobs).
import { t } from './i18n.js';

const plural = (n, one, many) => (n === 1 ? t(one) : t(many, { n }));

export function cardStat(key, stats, role) {
  const s = stats?.[key];
  if (!s) return null;

  if (key === 'uptime') {
    // as uptime's own colours: red while an outlet is CRITICAL DOWN, orange when they are only DEGRADED (14/12)
    if (s.down) return { level: s.critical == null || s.critical ? 'red' : 'amber', text: plural(s.down, '1 outlet with a device down', '{n} outlets with a device down') };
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
    // 11/12: missing = outlet-days with a PO still missing its GRN in the last s.days days (as the GRN board's tile)
    const days = s.days || 14;
    const missing = s.missing === 1 ? t('1 missing GRN · last {d} days', { d: days }) : t('{n} missing GRNs · last {d} days', { n: s.missing, d: days });
    let stat;
    if (s.offenders) stat = { level: 'red', text: `${plural(s.offenders, '1 repeat offender', '{n} repeat offenders')} · ${missing}` };
    else if (s.missing) stat = { level: 'amber', text: missing };
    else stat = { level: 'green', text: t('No missing GRNs · last {d} days', { d: days }) };
    // Numbers only move when a Purchases Analysis is uploaded: say so when the last one is old (as the
    // "Last updated" strip: amber after 36 h, red after 72 h)
    const age = s.lastUpload ? Date.now() - s.lastUpload : null;
    if (!s.lastUpload) return { level: 'grey', text: t('No Purchases Analysis uploaded yet') };
    if (age > 36 * 60 * 60 * 1000) {
      const n = Math.max(2, Math.round(age / (24 * 60 * 60 * 1000)));
      return { level: stat.level === 'red' ? 'red' : 'amber', text: `${t('Last upload {n} days ago', { n })} · ${stat.text}` };
    }
    return stat;
  }

  if (key === 'exception') {
    // as the board's badges: red when an outlet has a red (critical) exception, amber when they are all smaller (14/12)
    if (s.outlets) return { level: s.red == null || s.red ? 'red' : 'amber', text: plural(s.outlets, '1 outlet with open exceptions', '{n} outlets with open exceptions') };
    if (s.data) return { level: 'green', text: t('No exceptions at any outlet') };
    return { level: 'grey', text: t('No sales uploaded yet') };
  }
  return null;
}
