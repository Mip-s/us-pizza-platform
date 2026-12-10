// The chaser (re-check -> decide -> compose -> send + log). Runs right after an upload ("Upload and chase").
// Only GRN checks exist: one per outlet per PO delivery date (SQL run_compliance).

import { sb, sbPublic } from './supabase.js';
import { isHiddenOutlet } from '../../shared/platform.js';
import { pushSender } from './push.js';
import { decide, compose, pickLanguage, localDate, STALE_DAYS, buildSummary, fill, shortDate, decideUploadReminder, uploadReminderText } from './rules.js';

const DAY = 24 * 3600 * 1000;
// Cloudflare caps the requests one Worker run may make (50 on the free plan). A push costs one request PER DEVICE, so
// the pushes are budgeted by device: one run takes as many checks as fit, leaves the rest untouched and reports them
// as `remaining` — the board calls /api/run again until nothing is left (12/10: the old fixed cap of 25 pushes marked
// people past the cap as reminded without ever sending their push, and the area-manager summaries in the same run
// went over the cap). Summaries now run in their own request (POST /api/summaries).
export const REQUEST_CAP = 50;
// Requests of one /api/run that are not pushes: sign-in check 2, run_compliance 1, reads 5 + 4 + area managers 1 +
// profiles 1 + miss history 1, push subscriptions 1, chase log insert 1, dead-device cleanup 1, + a margin of 4.
// (The check PATCHes are counted per run below.)
const RUN_OVERHEAD = 22;
const SUMMARY_OVERHEAD = 16; // sign-in 2, reads 6 + profiles 1, subscriptions 1, log insert 1, cleanup 1, margin 4

// The PATCH a check gets when it is chased / escalated (same change -> one PATCH for all those checks)
const patchFor = (c, act, now) => {
  const patch = {};
  if (act.chase) Object.assign(patch, { chase_count: c.chase_count + 1, last_chased_at: new Date(now).toISOString() });
  if (act.escalate) patch.escalated_at = new Date(now).toISOString();
  return patch;
};

// Everything is read up front, the chase log is written in one insert and the checks in a few grouped updates — the
// only per-message requests are the pushes themselves.
export async function runChaser(env, now = Date.now(), { send = pushSender(), cap = REQUEST_CAP } = {}) {
  const db = sb(env);
  const pub = sbPublic(env);

  // Re-check the last week (a PO turns missing by calendar days)
  await db.rpc('run_compliance', {});

  // Open checks: 'pending' = not keyed yet, 'missing' — decide() works out who gets a reminder
  const since = localDate(now - STALE_DAYS * DAY);
  const [open, rules, offenders, templates, labels] = await Promise.all([
    db.get(`compliance_checks?select=*&status=in.(pending,missing)&business_date=gte.${since}&order=due_at`),
    db.get('rules?select=*'),
    db.get('outlet_compliance?select=outlet_id,submission_type,misses_in_window,repeat_threshold,repeat_window_days,repeat_pct,is_repeat_offender'),
    db.get('message_templates?select=*'),
    db.get('type_labels?select=*'),
  ]);
  const result = { missing: open.filter((c) => c.status === 'missing').length, chased: 0, escalated: 0, messages: 0, delivered: 0, remaining: 0 };
  if (!open.length) return result;

  const ruleBy = Object.fromEntries(rules.map((r) => [r.submission_type, r]));
  const offBy = Object.fromEntries(offenders.map((o) => [`${o.outlet_id}:${o.submission_type}`, o]));
  const tpl = Object.fromEntries(templates.map((t) => [`${t.template_key}:${t.language}`, t]));
  const lbl = Object.fromEntries(labels.map((t) => [`${t.submission_type}:${t.language}`, t.label]));

  let todo = open
    .map((c) => ({ c, off: offBy[`${c.outlet_id}:${c.submission_type}`], act: decide(c, offBy[`${c.outlet_id}:${c.submission_type}`], now) }))
    .filter((x) => x.act.chase || x.act.escalate);
  if (!todo.length) return result;

  // People + outlets we need
  const outletIds = [...new Set(todo.map((x) => x.c.outlet_id))];
  const [outlets, oms, settings, ops] = await Promise.all([
    pub.get(`outlets?select=outlet_id,code,name,region,area_manager_id&outlet_id=in.(${outletIds.join(',')})`),
    pub.get(`outlet_managers?select=outlet_id,user_id&outlet_id=in.(${outletIds.join(',')})`),
    db.get(`outlet_settings?select=outlet_id,default_language&outlet_id=in.(${outletIds.join(',')})`),
    pub.get('profiles?select=user_id&role=eq.operations_team'),
  ]);
  const amIds = [...new Set(outlets.map((o) => o.area_manager_id).filter(Boolean))];
  const ams = amIds.length ? await pub.get(`area_managers?select=id,user_id&id=in.(${amIds.join(',')})`) : [];
  const userIds = [...new Set([...oms.map((r) => r.user_id), ...ams.map((r) => r.user_id), ...ops.map((r) => r.user_id)])];
  const profiles = userIds.length ? await pub.get(`profiles?select=user_id,role,preferred_language&user_id=in.(${userIds.join(',')})`) : [];

  const outletBy = Object.fromEntries(outlets.map((o) => [o.outlet_id, o]));
  // Singapore hidden for now (shared/platform.js HIDE_SINGAPORE): no chase / escalation for them; checks stay as they are
  todo = todo.filter((x) => !isHiddenOutlet(outletBy[x.c.outlet_id]));
  if (!todo.length) return result;
  const outletLang = Object.fromEntries(settings.map((s) => [s.outlet_id, s.default_language]));
  const profileBy = Object.fromEntries(profiles.map((p) => [p.user_id, p]));
  const amUserBy = Object.fromEntries(ams.map((a) => [a.id, a.user_id]));

  // Who each check goes to. Reminders are for the outlet managers only (they key the GRN); the area manager is NOT
  // reminded — they hear about repeat offenders (escalation, together with the operations team / HOD).
  for (const x of todo) {
    const outlet = outletBy[x.c.outlet_id];
    const areaManager = outlet?.area_manager_id ? amUserBy[outlet.area_manager_id] : null;
    x.toOutlet = x.act.chase ? [...new Set(oms.filter((r) => r.outlet_id === x.c.outlet_id).map((r) => r.user_id))] : [];
    x.toEscalate = x.act.escalate ? [...new Set([areaManager, ...ops.map((r) => r.user_id)].filter(Boolean))] : [];
    x.patchKey = JSON.stringify(patchFor(x.c, x.act, now));
  }

  // Pick the checks that fit in this run's request budget (oldest due first). One push per person per level covers
  // all their checks, so a check only costs the devices of people not already being pushed, plus a new PATCH shape.
  if (send.load) await send.load(env);
  const devicesOf = (uid) => (send.devices ? send.devices(uid) : 1);
  const budget = cap - RUN_OVERHEAD;
  const groupsTaken = new Set();
  const patchesTaken = new Set();
  let cost = 0;
  const picked = [];
  for (const x of todo) {
    const groups = [...x.toOutlet.map((u) => `${u}|chase`), ...x.toEscalate.map((u) => `${u}|escalation`)].filter((g) => !groupsTaken.has(g));
    const add = groups.reduce((n, g) => n + devicesOf(g.split('|')[0]), 0) + (patchesTaken.has(x.patchKey) ? 0 : 1);
    if (picked.length && cost + add > budget) continue; // doesn't fit: left as it is for the next call
    picked.push(x);
    cost += add;
    groups.forEach((g) => groupsTaken.add(g));
    patchesTaken.add(x.patchKey);
  }
  result.remaining = todo.length - picked.length;
  const history = await missHistories(db, picked.filter((x) => x.act.escalate));

  const logRows = [];
  const outbox = []; // { uid, level, check, msg, row } — sent after the checks are marked
  const patches = new Map(); // same change -> one PATCH for all those checks
  for (const { c, off, act, toOutlet, toEscalate, patchKey } of picked) {
    const outlet = outletBy[c.outlet_id] || { name: 'Unknown outlet', code: '' };
    // Queue the message — nothing is sent inside this loop (see "Send" below)
    const deliver = (key, userIds, level) => {
      for (const uid of userIds) {
        const p = profileBy[uid];
        const lang = pickLanguage(p?.preferred_language, outletLang[c.outlet_id]);
        const msg = compose({ templates: tpl, typeLabels: lbl, key, lang, outlet, check: { ...c, late_days: ruleBy.grn?.match_after_days ?? 2 }, offender: off, history: key === 'escalation' ? history(c, off) : [] });
        const row = {
          check_id: c.id, outlet_id: c.outlet_id, level, channel: 'push', recipient_user_id: uid,
          recipient_role: p?.role || null, language: lang, title: msg.title, body: msg.body,
          delivered: false, error: null,
        };
        logRows.push(row);
        outbox.push({ uid, level, check: c, msg, row });
        result.messages += 1;
      }
    };

    if (act.chase) {
      // No outlet manager login -> nobody is reminded; the gap is logged so ops see it under "Messages sent" and can
      // add the login.
      if (toOutlet.length) {
        deliver('chase', toOutlet, 'chase');
      } else {
        const lang = pickLanguage(null, outletLang[c.outlet_id]);
        const msg = compose({ templates: tpl, typeLabels: lbl, key: 'chase', lang, outlet, check: { ...c, late_days: ruleBy.grn?.match_after_days ?? 2 }, offender: off });
        logRows.push({
          check_id: c.id, outlet_id: c.outlet_id, level: 'chase', channel: 'push', recipient_user_id: null,
          recipient_role: 'outlet_manager', language: lang, title: msg.title, body: msg.body,
          delivered: false, error: 'no outlet manager login for this outlet',
        });
        result.messages += 1;
      }
      result.chased += 1;
    }
    if (act.escalate) {
      deliver('escalation', toEscalate, 'escalation');
      result.escalated += 1;
    }
    patches.set(patchKey, [...(patches.get(patchKey) || []), c.id]);
  }
  // 1) Mark the checks as chased / escalated BEFORE anything is sent. If the run dies half way, nobody gets the same
  //    chase again on the next upload. (6/10: the old order — send, log, then mark — crashed on the log insert after
  //    ~50 requests and re-sent the same chases every 30 min, all night.) Only the checks that fit in this run are
  //    marked, and every one of them is sent below — nobody is marked as reminded without their push.
  for (const [k, ids] of patches) await db.patch(`compliance_checks?id=in.(${ids.join(',')})`, JSON.parse(k));

  // 2) Send: ONE push per person per level, however many outlets/dates it covers (an ops person used to get one push
  //    per repeat offender — 30+ at once). Every message is still logged per check below.
  const groups = new Map();
  for (const m of outbox) {
    const k = `${m.uid}|${m.level}`;
    groups.set(k, [...(groups.get(k) || []), m]);
  }
  for (const items of groups.values()) {
    const [first] = items;
    const more = items.length - 1;
    const codes = [...new Set(items.map((m) => outletBy[m.check.outlet_id]?.code).filter(Boolean))];
    const msg = more
      ? { title: first.msg.title, body: `${first.msg.body}\n+${more} more (${codes.slice(1, 8).join(', ')}${codes.length > 8 ? '…' : ''}) — see the GRN board` }
      : first.msg;
    let devices = 0;
    let error = null;
    try {
      // tap -> the board searched to that outlet when the push is about one outlet, else the board narrowed to the
      // outlets in the push (9/12; ?outlets=, up to 30 codes; more = the whole board)
      const url = codes.length === 1 ? `/grn?q=${encodeURIComponent(codes[0])}`
        : codes.length > 1 && codes.length <= 30 ? `/grn?outlets=${encodeURIComponent(codes.join(','))}` : '/grn';
      devices = await send(env, first.uid, { ...msg, url, tag: `grn-${first.level}-${localDate(now)}`, urgency: first.level === 'escalation' ? 'high' : 'normal' });
    } catch (err) {
      error = err.message;
    }
    for (const m of items) {
      m.row.delivered = devices > 0;
      m.row.error = error || (devices ? null : 'no device with alerts enabled');
    }
    if (devices) result.delivered += items.length;
  }

  // 3) Log every message (one insert), then forget the phones that dropped their alerts
  if (logRows.length) await db.insert('chase_log', logRows);
  if (send.cleanup) result.removed_devices = await send.cleanup(env);
  return result;
}

// Dates each escalated outlet MISSED inside its repeat window (oldest first) — the same misses the repeat-offender
// count uses: missing, and keyed after missing. One request for all of them -> (check, offender) => dates
async function missHistories(db, escalations) {
  if (!escalations.length) return () => [];
  const from = localDate(Math.min(...escalations.map(({ c, off }) =>
    Date.parse(`${c.business_date}T00:00:00+08:00`) - ((off?.repeat_window_days || 14) - 1) * DAY)));
  const ids = [...new Set(escalations.map(({ c }) => c.outlet_id))];
  const rows = await db.get(
    `compliance_checks?select=outlet_id,business_date&outlet_id=in.(${ids.join(',')})&submission_type=eq.grn` +
      `&status=in.(missing,keyed_after_missing)&business_date=gte.${from}&order=business_date`
  );
  return (c, off) => {
    const start = localDate(Date.parse(`${c.business_date}T00:00:00+08:00`) - ((off?.repeat_window_days || 14) - 1) * DAY);
    return rows.filter((r) => r.outlet_id === c.outlet_id && r.business_date >= start && r.business_date <= c.business_date).map((r) => r.business_date);
  };
}

// Area manager summary: after an upload (not the 30-min timer), each area manager gets ONE push a day about their
// outlets — missing GRNs, how many are not keyed yet, repeat offenders. Nothing to report -> nothing sent.
// Own request (POST /api/summaries), budgeted by device like runChaser: who doesn't fit is not logged, so they are
// counted in `remaining` and picked up by the next call (the board calls again until nothing is left).
export async function sendSummaries(env, now = Date.now(), { send = pushSender(), cap = REQUEST_CAP } = {}) {
  const db = sb(env);
  const pub = sbPublic(env);
  const today = localDate(now);
  const dayStart = new Date(Date.parse(`${today}T00:00:00+08:00`)).toISOString();
  const since = localDate(now - STALE_DAYS * DAY);
  const [ams, outlets, checks, board, templates, sent] = await Promise.all([
    pub.get('area_managers?select=id,user_id'),
    pub.get('outlets?select=outlet_id,code,area_manager_id&area_manager_id=not.is.null').then((l) => l.filter((o) => !isHiddenOutlet(o))), // Singapore hidden for now
    db.get(`compliance_checks?select=outlet_id,business_date,status,uploads_seen&submission_type=eq.grn&status=in.(pending,missing)&business_date=gte.${since}`),
    db.get('outlet_compliance?select=outlet_id&submission_type=eq.grn&is_repeat_offender=is.true'),
    db.get('message_templates?select=*&template_key=eq.summary'),
    db.get(`chase_log?select=recipient_user_id&level=eq.summary&sent_at=gte.${encodeURIComponent(dayStart)}`),
  ]);
  const result = { summaries: 0, summaries_delivered: 0, remaining: 0 };
  if (!ams.length) return result;
  const offenders = new Set(board.map((b) => b.outlet_id));
  const already = new Set(sent.map((r) => r.recipient_user_id));
  const tpl = Object.fromEntries(templates.map((t) => [t.language, t]));
  const userIds = [...new Set(ams.map((a) => a.user_id))];
  const profiles = await pub.get(`profiles?select=user_id,role,preferred_language&user_id=in.(${userIds.join(',')})`);
  const profileBy = Object.fromEntries(profiles.map((p) => [p.user_id, p]));
  if (send.load) await send.load(env);
  const devicesOf = (uid) => (send.devices ? send.devices(uid) : 1);
  const budget = cap - SUMMARY_OVERHEAD;
  let cost = 0;
  const logRows = [];
  for (const am of ams) {
    if (already.has(am.user_id)) continue; // once a day
    const mine = outlets.filter((o) => o.area_manager_id === am.id);
    const s = buildSummary(mine, checks, offenders);
    if (!s) continue;
    const add = devicesOf(am.user_id);
    if (result.summaries && cost + add > budget) {
      result.remaining += 1; // next call
      continue;
    }
    cost += add;
    const p = profileBy[am.user_id];
    const lang = pickLanguage(p?.preferred_language, null);
    const t = tpl[lang] || tpl.en;
    if (!t) break; // templates missing
    const vars = { ...s, date: shortDate(today) };
    const msg = { title: fill(t.title, vars), body: fill(t.body, vars) };
    let devices = 0;
    let error = null;
    try {
      devices = await send(env, am.user_id, { ...msg, tag: `grn-summary-${today}`, urgency: 'normal' });
    } catch (err) {
      error = err.message;
    }
    logRows.push({
      check_id: null, outlet_id: null, level: 'summary', channel: 'push', recipient_user_id: am.user_id,
      recipient_role: p?.role || 'area_manager', language: lang, title: msg.title, body: msg.body,
      delivered: devices > 0, error: error || (devices ? null : 'no device with alerts enabled'),
    });
    result.summaries += 1;
    if (devices) result.summaries_delivered += 1;
  }
  if (logRows.length) await db.insert('chase_log', logRows);
  if (send.cleanup) result.removed_devices = await send.cleanup(env);
  return result;
}

// Did the Exception Agent get a sales export today? true/false, or null when we can't tell (never reminded then).
async function salesUploadedToday(env, dayStart) {
  try {
    const rows = await sb(env, { schema: 'exception_agent' }).get(
      `import_batches?select=id&kind=eq.sales&imported_at=gte.${encodeURIComponent(dayStart)}&limit=1`);
    return rows.length > 0;
  } catch {
    return null;
  }
}

// Upload reminder: the operations team gets a push when no Codemax report or sales export has been uploaded today (11:00, again 16:00).
export async function remindUploads(env, now = Date.now(), { send = pushSender() } = {}) {
  const db = sb(env);
  const pub = sbPublic(env);
  const dayStart = new Date(Date.parse(`${localDate(now)}T00:00:00+08:00`)).toISOString();
  const [batches, sent] = await Promise.all([
    db.get(`import_batches?select=source&imported_at=gte.${encodeURIComponent(dayStart)}`),
    db.get(`chase_log?select=sent_at&level=eq.upload_reminder&sent_at=gte.${encodeURIComponent(dayStart)}`),
  ]);
  const uploaded = { po: batches.some((b) => b.source === 'codemax:po'), sales: await salesUploadedToday(env, dayStart) };
  const result = { upload_reminders: 0, upload_reminders_delivered: 0 };
  // one log row per slot -> count distinct send times (several ops people get the same slot)
  const slotsSent = new Set(sent.map((r) => r.sent_at.slice(0, 13))).size;
  if (!decideUploadReminder(uploaded, slotsSent, now)) return result;

  const ops = await pub.get('profiles?select=user_id,role,preferred_language&role=eq.operations_team');
  const stamp = new Date(now).toISOString();
  const logRows = [];
  for (const p of ops) {
    const lang = pickLanguage(p.preferred_language, null);
    const msg = uploadReminderText(uploaded, lang);
    let devices = 0;
    let error = null;
    try {
      // tap -> the hub home page, where the uploads are done (9/12; it used to open the GRN board)
      devices = await send(env, p.user_id, { ...msg, tag: `grn-upload-${localDate(now)}`, urgency: 'normal', url: '/' });
    } catch (err) {
      error = err.message;
    }
    logRows.push({
      check_id: null, outlet_id: null, level: 'upload_reminder', channel: 'push', recipient_user_id: p.user_id,
      recipient_role: p.role, language: lang, title: msg.title, body: msg.body, sent_at: stamp,
      delivered: devices > 0, error: error || (devices ? null : 'no device with alerts enabled'),
    });
    result.upload_reminders += 1;
    if (devices) result.upload_reminders_delivered += 1;
  }
  if (logRows.length) await db.insert('chase_log', logRows);
  if (send.cleanup) await send.cleanup(env);
  return result;
}
