// Labels and time formatting shared by the components. Labels are English keys: show them with t().
import { t, locale } from './i18n.js';

export const ROLE = {
  operations_team: 'Operations Team',
  area_manager: 'Area Manager',
  outlet_manager: 'Outlet Manager',
  technician: 'Technician',
  central_kitchen: 'Central Kitchen',
};

export const STATUS = {
  reported: { label: 'Waiting for a technician', cls: 'status-reported' }, // no technician could be auto-assigned
  approved: { label: 'Waiting for a technician', cls: 'status-approved' }, // legacy (approval step removed 7/10)
  assigned: { label: 'Technician assigned', cls: 'status-assigned' },
  in_progress: { label: 'Being fixed', cls: 'status-progress' },
  on_hold: { label: 'On hold', cls: 'status-hold' },
  fixed: { label: 'Fixed · waiting for outlet to confirm', cls: 'status-fixed' },
  resolved: { label: 'Resolved', cls: 'status-resolved' },
  cancelled: { label: 'Cancelled', cls: 'status-cancelled' },
};

export const SOURCE = { outlet_form: 'Outlet', ingestion: 'Imported', uptime_monitor: 'Uptime Monitor', manual: 'Operations' };

export const shortName = (name = '') => name.replace(/^US Pizza /, '');

const HOUR = 3600 * 1000;

// 0.5 -> "30m", 3.25 -> "3h 15m", 50 -> "2d 2h"
export function duration(hours) {
  const mins = Math.max(0, Math.round(Math.abs(hours) * 60));
  if (mins < 60) return t('{m}m', { m: mins });
  const h = Math.floor(mins / 60);
  if (h < 24) return mins % 60 ? t('{h}h {m}m', { h, m: mins % 60 }) : t('{h}h', { h });
  const d = Math.floor(h / 24);
  return h % 24 ? t('{d}d {h}h', { d, h: h % 24 }) : t('{d}d', { d });
}

export const hoursSince = (iso, now = Date.now()) => (now - Date.parse(iso)) / HOUR;
export const hoursUntil = (iso, now = Date.now()) => (Date.parse(iso) - now) / HOUR;

// SLA state for an open fault: overdue / due soon (< 25% of the time left) / ok
export function slaState(f, slaHours, now = Date.now()) {
  if (!f.sla_due_at) return { cls: 'ok', text: '' };
  // technician marked it fixed: the clock stopped then
  if (f.fixed_at) {
    const late = hoursUntil(f.sla_due_at, Date.parse(f.fixed_at)) < 0;
    return late
      ? { cls: 'late-fixed', text: t('Fixed {d} late', { d: duration(-hoursUntil(f.sla_due_at, Date.parse(f.fixed_at))) }) }
      : { cls: 'ok', text: t('Fixed on time') };
  }
  const left = hoursUntil(f.sla_due_at, now);
  if (left < 0) return { cls: 'overdue', text: t('Overdue by {d}', { d: duration(-left) }) };
  const soon = left < Math.max(0.5, (slaHours || 24) * 0.25);
  return { cls: soon ? 'soon' : 'ok', text: t('Due in {d}', { d: duration(left) }) };
}

export const when = (iso) =>
  iso
    ? new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : '';

export const money = (n) => (n == null ? '–' : `RM ${Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

// <input type="datetime-local"> value <-> ISO
export function toLocalInput(iso) {
  const d = iso ? new Date(iso) : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);
