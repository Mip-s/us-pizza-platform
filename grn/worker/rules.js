// GRN & Stock Chaser — the rules, as pure functions (tested in test/rules.test.mjs).
//
//   chase      : count missing after its due time -> the outlet's manager(s), in their language.
//                Repeated every CHASE_EVERY_H hours, at most MAX_CHASES times, only during SEND_HOURS.
//   escalation : still missing ESCALATE_AFTER_H hours after due (rules.escalate_after_hours) AND the outlet
//                is a repeat offender (outlet_compliance.is_repeat_offender: in the last repeat_window_days up to
//                yesterday, >= repeat_threshold MISSING OR >= repeat_pct % of its deliveries missing, with at least 2)
//                -> area manager + operations team (HOD), once, with the miss history attached.
//   Not a repeat offender -> chased + logged only (it shows on the board).

export const MAX_CHASES = 3;
export const STALE_DAYS = 7; // GRN: deliveries older than this are never chased (a first upload of old data stays quiet)
export const CHASE_EVERY_H = 3;
export const SEND_HOURS = [9, 22]; // MYT: no pushes at night
export const CHASE_DAYS_BACK = 2; // don't chase counts older than this (they stay on the board)
export const LANGS = ['en', 'ms', 'zh', 'my'];

const HOUR = 3600 * 1000;
const TZ = 8 * HOUR; // MYT / SGT
export const localDate = (ms) => new Date(ms + TZ).toISOString().slice(0, 10);
const localHour = (ms) => new Date(ms + TZ).getUTCHours();

// "2026-09-27" -> "27/9";  timestamp -> "28/9 10:00"
export const shortDate = (ymd) => {
  const [, m, d] = String(ymd).split('-').map(Number);
  return `${d}/${m}`;
};
export const shortDateTime = (iso) => {
  const t = new Date(Date.parse(iso) + TZ);
  return `${t.getUTCDate()}/${t.getUTCMonth() + 1} ${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
};

export const inSendHours = (now) => {
  const h = localHour(now);
  return h >= SEND_HOURS[0] && h < SEND_HOURS[1];
};

// Language for one person: their hub setting, else the outlet's default, else English
export const pickLanguage = (userLang, outletLang) =>
  LANGS.includes(userLang) ? userLang : LANGS.includes(outletLang) ? outletLang : 'en';

// Fill {placeholders}; unknown ones are left as-is so a typo in a template is visible, not silent
export const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));

/**
 * What to do with one open check right now.
 * check: { status, business_date, due_at, chase_count, last_chased_at, escalated_at }
 * offender: { misses_in_window, repeat_threshold } for this outlet + type
 * rule: { escalate_after_hours }
 * -> { chase: bool, escalate: bool }
 */
export function decide(check, offender, rule, now = Date.now()) {
  const none = { chase: false, escalate: false };
  if (rule?.frequency === 'per_delivery') return decideGrn(check, offender, rule, now);
  if (check.status !== 'missing') return none;
  if (!inSendHours(now)) return none;
  if (check.business_date < localDate(now - CHASE_DAYS_BACK * 24 * HOUR)) return none;
  const due = Date.parse(check.due_at);
  if (now < due) return none;

  const chase =
    check.chase_count < MAX_CHASES &&
    (!check.last_chased_at || now - Date.parse(check.last_chased_at) >= CHASE_EVERY_H * HOUR - 60 * 1000);

  const repeat = (offender?.misses_in_window ?? 0) >= (offender?.repeat_threshold ?? Infinity);
  const escalate = !check.escalated_at && repeat && now >= due + (rule?.escalate_after_hours ?? 4) * HOUR;

  return { chase, escalate };
}

// Build one message. history = ['2026-09-21', …] miss dates (escalations list them)
export function compose({ templates, typeLabels, key, lang, outlet, check, offender, history = [] }) {
  const t = templates[`${key}:${lang}`] || templates[`${key}:en`];
  const type = typeLabels[`${check.submission_type}:${lang}`] || typeLabels[`${check.submission_type}:en`] || check.submission_type;
  const vars = {
    outlet: String(outlet.name || '').replace(/^US Pizza /, ''),
    code: outlet.code || '',
    date: shortDate(check.business_date),
    type,
    due: shortDateTime(check.due_at),
    misses: offender?.misses_in_window ?? '',
    days: offender?.repeat_window_days ?? '',
    reminder: check.reminder ?? '',
    max: check.max ?? '',
  };
  const title = fill(t.title, vars);
  let body = fill(t.body, vars);
  if (key === 'escalation' && history.length) body += ` (${history.map(shortDate).join(', ')})`;
  // GRN: name the delivery orders still without a store received note
  if (check.missing_refs?.length) body += ` [DO: ${check.missing_refs.slice(0, 5).join(', ')}${check.missing_refs.length > 5 ? ' …' : ''}]`;
  return { title, body };
}

/**
 * GRN: chasing follows the UPLOADS, not the clock (the board only learns about a GRN when ops upload a report).
 * check.uploads_seen = days with a GRN report upload after the delivery day. Each of those days = one reminder
 * (so a second upload the same day, or the 30-min run, never repeats it). While uploads_seen < missing_after_uploads
 * the check is 'pending' ("not keyed yet"); on the upload that reaches it, it turns 'missing' -> last reminder, and a
 * repeat offender is escalated to the area manager + HOD. Older than STALE_DAYS: never chased.
 */
export function decideGrn(check, offender, rule, now = Date.now()) {
  const none = { chase: false, escalate: false };
  if (check.status !== 'pending' && check.status !== 'missing') return none;
  if (check.business_date < localDate(now - STALE_DAYS * 24 * HOUR)) return none;
  const uploads = check.uploads_seen || 0;
  if (!uploads) return none; // no report since the delivery yet
  const chase = check.chase_count < Math.min(uploads, rule.missing_after_uploads || MAX_CHASES); // one per upload day
  const repeat = offender?.is_repeat_offender ?? (offender?.misses_in_window ?? 0) >= (offender?.repeat_threshold ?? Infinity);
  const escalate = check.status === 'missing' && !check.escalated_at && repeat;
  return { chase, escalate };
}

/**
 * Area manager summary (one push per upload day, covers all their outlets). Pure: tested in test/rules.test.mjs.
 * outlets: [{ outlet_id, code }] of this area manager · checks: open GRN checks ({ outlet_id, business_date, status,
 * uploads_seen }) of the last STALE_DAYS days · offenders: Set of repeat-offender outlet ids.
 * -> null when there is nothing to report, else { missing, pending, offenders } as display strings ('–' = none).
 */
export function buildSummary(outlets, checks, offenders, max = 6) {
  const codeOf = Object.fromEntries(outlets.map((o) => [o.outlet_id, o.code]));
  const mine = checks.filter((c) => codeOf[c.outlet_id]);
  const missing = mine
    .filter((c) => c.status === 'missing')
    .sort((a, b) => a.business_date.localeCompare(b.business_date) || codeOf[a.outlet_id].localeCompare(codeOf[b.outlet_id]))
    .map((c) => `${codeOf[c.outlet_id]} (${shortDate(c.business_date)})`);
  const pending = mine.filter((c) => c.status === 'pending' && c.uploads_seen > 0).length;
  const off = outlets.filter((o) => offenders.has(o.outlet_id)).map((o) => o.code).sort();
  if (!missing.length && !pending && !off.length) return null;
  const list = (xs) => (xs.length ? xs.slice(0, max).join(', ') + (xs.length > max ? ` +${xs.length - max}` : '') : '–');
  return { missing: list(missing), pending: String(pending || '–'), offenders: list(off) };
}
