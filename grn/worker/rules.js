// GRN & Stock Chaser — the rules, as pure functions (tested in test/rules.test.mjs).
// GRN: decideGrn() (reminders per upload day) · ops: decideUploadReminder(). The block below is for the (paused)
// opening / close stock counts:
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

// The bracket in a chase message. GRN: when it turns missing (calendar days: delivery day + late window), or that
// it already is. Stock counts (no late window): the old "reminder n of max".
const NOTE = {
  en: { pending: 'counted as missing after {deadline} if not keyed', missing: 'now marked missing', count: 'reminder {reminder} of {max}' },
  ms: { pending: 'dikira tiada selepas {deadline} jika belum dimasukkan', missing: 'kini ditanda tiada', count: 'peringatan {reminder} daripada {max}' },
  zh: { pending: '若未录入，{deadline} 后计为缺失', missing: '现已计为缺失', count: '第 {reminder}/{max} 次提醒' },
  my: { pending: 'မထည့်ပါက {deadline} နောက်ပိုင်း မရှိဟု သတ်မှတ်မည်', missing: 'ယခု မရှိဟု သတ်မှတ်ပြီး', count: 'သတိပေးချက် {reminder}/{max}' },
};
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10);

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
  const n = NOTE[lang] || NOTE.en;
  vars.note = fill(
    check.late_days == null ? n.count : check.status === 'missing' ? n.missing : n.pending,
    { ...vars, deadline: check.late_days == null ? '' : shortDate(addDays(check.business_date, Number(check.late_days))) }
  );
  const title = fill(t.title, vars);
  let body = fill(t.body, vars);
  if (key === 'escalation' && history.length) body += ` (${history.map(shortDate).join(', ')})`;
  // GRN: name the delivery orders still without a store received note
  if (check.missing_refs?.length) body += ` [DO: ${check.missing_refs.slice(0, 5).join(', ')}${check.missing_refs.length > 5 ? ' …' : ''}]`;
  return { title, body };
}

/**
 * GRN: reminders follow the UPLOADS (the board only learns about a GRN when ops upload a report).
 * check.uploads_seen = days with a GRN report upload after the delivery day. Each of those days = one reminder
 * (so a second upload the same day, or the 30-min run, never repeats it), at most MAX_CHASES. The status itself is
 * by calendar days (run_compliance): 'pending' ("not keyed yet") until the late window is over, then 'missing' ->
 * a repeat offender is escalated to the area manager + HOD. Older than STALE_DAYS: never chased.
 */
export function decideGrn(check, offender, rule, now = Date.now()) {
  const none = { chase: false, escalate: false };
  if (check.status !== 'pending' && check.status !== 'missing') return none;
  if (check.business_date < localDate(now - STALE_DAYS * 24 * HOUR)) return none;
  const uploads = check.uploads_seen || 0;
  if (!uploads) return none; // no report since the delivery yet
  const chase = check.chase_count < Math.min(uploads, MAX_CHASES); // one per upload day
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

/**
 * Upload reminder for the operations team: the board only knows about GRNs from the Codemax reports ops upload, so
 * a Delivery Order Listing + a Purchases Analysis General (the POs, which carry the GRNs) are needed every day.
 * Not both uploaded today (MYT) -> reminder at UPLOAD_REMIND_AT[0], again at [1] (max one per slot, never at night).
 * uploaded: { do: bool, po: bool } (today) · sentToday: reminders already sent today -> 'remind' | null
 */
export const UPLOAD_REMIND_AT = [11, 16]; // MYT hours
export function decideUploadReminder(uploaded, sentToday, now = Date.now()) {
  if (uploaded.do && uploaded.po) return null;
  const h = localHour(now);
  const due = UPLOAD_REMIND_AT.filter((x) => h >= x).length;
  return sentToday < due && inSendHours(now) ? 'remind' : null;
}

const UPLOAD_TEXT = {
  en: { title: "Upload today's Codemax reports", body: "Not uploaded on the GRN board yet today: {files}. GRNs aren't checked and outlets aren't reminded until you upload." },
  ms: { title: 'Muat naik laporan Codemax hari ini', body: 'Belum dimuat naik ke papan GRN hari ini: {files}. GRN tidak disemak dan outlet tidak diperingatkan sehingga anda memuat naik.' },
  zh: { title: '请上传今天的 Codemax 报表', body: '今天尚未上传到 GRN 看板：{files}。上传之前，系统不会核对 GRN，也不会提醒门店。' },
  my: { title: 'ယနေ့ Codemax အစီရင်ခံစာများ တင်ပါ', body: 'ယနေ့ GRN ဘုတ်သို့ မတင်ရသေးပါ- {files}။ မတင်မချင်း GRN ကို မစစ်ဆေးနိုင်ဘဲ ဆိုင်များကိုလည်း သတိမပေးနိုင်ပါ။' },
};
const FILE_NAMES = { do: 'Delivery Order Listing', po: 'Purchases Analysis General' };
export function uploadReminderText(uploaded, lang) {
  const t = UPLOAD_TEXT[lang] || UPLOAD_TEXT.en;
  const files = ['do', 'po'].filter((k) => !uploaded[k]).map((k) => FILE_NAMES[k]).join(' + ');
  return { title: t.title, body: fill(t.body, { files }) };
}
