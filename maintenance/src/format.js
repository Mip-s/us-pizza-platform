// Labels and time formatting shared by the components.

export const ROLE = {
  operations_team: 'Operations Team',
  area_manager: 'Area Manager',
  outlet_manager: 'Outlet Manager',
  technician: 'Technician',
};

export const STATUS = {
  reported: { label: 'Awaiting approval', cls: 'status-reported' },
  approved: { label: 'Approved · needs technician', cls: 'status-approved' },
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
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 24) return mins % 60 ? `${h}h ${mins % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

export const hoursSince = (iso, now = Date.now()) => (now - Date.parse(iso)) / HOUR;
export const hoursUntil = (iso, now = Date.now()) => (Date.parse(iso) - now) / HOUR;

// SLA state for an open fault: overdue / due soon (< 25% of the time left) / ok
export function slaState(f, slaHours, now = Date.now()) {
  if (!f.sla_due_at) return { cls: 'ok', text: '' };
  // technician marked it fixed: the clock stopped then
  if (f.fixed_at) {
    const late = hoursUntil(f.sla_due_at, Date.parse(f.fixed_at)) < 0;
    return late ? { cls: 'late-fixed', text: `Fixed ${duration(-hoursUntil(f.sla_due_at, Date.parse(f.fixed_at)))} late` } : { cls: 'ok', text: 'Fixed on time' };
  }
  const left = hoursUntil(f.sla_due_at, now);
  if (left < 0) return { cls: 'overdue', text: `Overdue by ${duration(-left)}` };
  const soon = left < Math.max(0.5, (slaHours || 24) * 0.25);
  return { cls: soon ? 'soon' : 'ok', text: `Due in ${duration(left)}` };
}

export const when = (iso) =>
  iso
    ? new Date(iso).toLocaleString('en-MY', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : '';

export const money = (n) => (n == null ? '–' : `RM ${Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

// <input type="datetime-local"> value <-> ISO
export function toLocalInput(iso) {
  const d = iso ? new Date(iso) : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);
