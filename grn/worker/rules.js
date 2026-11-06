// GRN Chaser — the rules, as pure functions (tested in test/rules.test.mjs).
//   decide()               : per open GRN check — remind the outlet manager (on every upload, while the GRN is still open)
//                            and, once missing at a repeat offender, escalate to the area manager + HOD (once)
//   buildSummary()         : the area manager's daily summary
//   decideUploadReminder() : ops forgot today's Purchases Analysis upload
// Repeat offender (outlet_compliance.is_repeat_offender): in the last repeat_window_days up to yesterday,
// >= repeat_threshold misses OR >= repeat_pct % of its PO days missed, with at least 2.

export const MAX_CHASES = 3;
export const STALE_DAYS = 7; // POs due longer ago than this are never chased (a first upload of old data stays quiet)
export const SEND_HOURS = [9, 22]; // MYT: no pushes at night (upload reminders)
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

// The bracket in a chase message: when it turns missing (PO delivery date + rules.match_after_days), or that it is.
const NOTE = {
  en: { pending: 'counted as missing after {deadline} if not keyed', missing: 'now marked missing' },
  ms: { pending: 'dikira tiada selepas {deadline} jika belum dimasukkan', missing: 'kini ditanda tiada' },
  zh: { pending: '若未录入，{deadline} 后计为缺失', missing: '现已计为缺失' },
  my: { pending: 'မထည့်ပါက {deadline} နောက်ပိုင်း မရှိဟု သတ်မှတ်မည်', missing: 'ယခု မရှိဟု သတ်မှတ်ပြီး' },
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
  };
  const n = NOTE[lang] || NOTE.en;
  vars.note = fill(check.status === 'missing' ? n.missing : n.pending,
    { deadline: shortDate(addDays(check.business_date, Number(check.late_days ?? 2))) });
  const title = fill(t.title, vars);
  let body = fill(t.body, vars);
  if (key === 'escalation' && history.length) body += ` (${history.map(shortDate).join(', ')})`;
  // GRN: name the purchase orders still without a GRN
  if (check.missing_refs?.length) body += ` [PO: ${check.missing_refs.slice(0, 5).join(', ')}${check.missing_refs.length > 5 ? ' …' : ''}]`;
  return { title, body };
}

/**
 * Reminders follow the UPLOADS (the board only learns about a GRN when ops upload the Purchases Analysis).
 * 6/11 (mip): EVERY upload reminds the outlet manager of every GRN that is still open (pending/missing), as often
 * as ops upload and chase: no one-per-day limit and no max count. A GRN that is already keyed is no longer open
 * (run_compliance runs first), so that manager is not pushed. Several open POs of one manager are merged into one push
 * per run (chase.js). Only the upload triggers it: the 30-min cron never chases. The status itself is
 * by calendar days (run_compliance): 'pending' ("not keyed yet") until the late window is over, then 'missing' ->
 * a repeat offender is escalated to the area manager + HOD. Older than STALE_DAYS: never chased.
 */
export function decide(check, offender, now = Date.now()) {
  const none = { chase: false, escalate: false };
  if (check.status !== 'pending' && check.status !== 'missing') return none;
  if (check.business_date < localDate(now - STALE_DAYS * 24 * HOUR)) return none;
  const uploads = check.uploads_seen || 0;
  if (!uploads) return none; // no report since the PO delivery date yet
  const chase = true; // every upload while the check is open (6/11)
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
 * a Purchases Analysis General (the POs, which carry the GRNs) is needed every day; the Exception Agent likewise needs
 * the day's Sales exports.
 * Something not uploaded today (MYT) -> reminder at UPLOAD_REMIND_AT[0], again at [1] (max one per slot, never at night).
 * uploaded: { po: bool, sales?: bool|null } (today; sales null/undefined = couldn't tell, never reminded for it)
 * sentToday: reminders already sent today -> 'remind' | null
 */
export const UPLOAD_REMIND_AT = [11, 16]; // MYT hours
const missingUploads = (uploaded) => ['po', 'sales'].filter((k) => (k === 'po' ? !uploaded.po : uploaded.sales === false));
export function decideUploadReminder(uploaded, sentToday, now = Date.now()) {
  if (!missingUploads(uploaded).length) return null;
  const h = localHour(now);
  const due = UPLOAD_REMIND_AT.filter((x) => h >= x).length;
  return sentToday < due && inSendHours(now) ? 'remind' : null;
}

const UPLOAD_TEXT = {
  en: { title: "Upload today's reports", body: 'Not uploaded yet today: {files}. {why}',
    why: { po: "GRNs aren't checked and outlets aren't reminded until you upload.", sales: "Sales exceptions aren't checked until you upload." } },
  ms: { title: 'Muat naik laporan hari ini', body: 'Belum dimuat naik hari ini: {files}. {why}',
    why: { po: 'GRN tidak disemak dan outlet tidak diperingatkan sehingga anda memuat naik.', sales: 'Pengecualian jualan tidak disemak sehingga anda memuat naik.' } },
  zh: { title: '请上传今天的报表', body: '今天尚未上传：{files}。{why}',
    why: { po: '上传之前，系统不会核对 GRN，也不会提醒门店。', sales: '上传之前，系统不会检查销售异常。' } },
  my: { title: 'ယနေ့ အစီရင်ခံစာများ တင်ပါ', body: 'ယနေ့ မတင်ရသေးပါ- {files}။ {why}',
    why: { po: 'မတင်မချင်း GRN ကို မစစ်ဆေးနိုင်ဘဲ ဆိုင်များကိုလည်း သတိမပေးနိုင်ပါ။', sales: 'မတင်မချင်း အရောင်းချွင်းချက်များကို မစစ်ဆေးနိုင်ပါ။' } },
};
const FILE_NAMES = { po: 'Purchases Analysis General', sales: 'Sales (Active + Voided/Cancelled)' };
export function uploadReminderText(uploaded, lang) {
  const t = UPLOAD_TEXT[lang] || UPLOAD_TEXT.en;
  const missing = missingUploads(uploaded);
  const files = missing.map((k) => FILE_NAMES[k]).join(' + ');
  const why = missing.map((k) => t.why[k]).join(' ');
  return { title: t.title, body: fill(t.body, { files, why }) };
}
