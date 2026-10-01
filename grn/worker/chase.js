// The chaser (P2 re-check -> P3 compose -> P4 send + log). Runs every 30 minutes, and on demand
// from the board ("Run check now", operations only).

import { sb, sbPublic } from './supabase.js';
import { pushToUser } from './push.js';
import { decide, compose, pickLanguage, localDate, STALE_DAYS, MAX_CHASES, buildSummary, fill, shortDate, decideUploadReminder, uploadReminderText } from './rules.js';

const DAY = 24 * 3600 * 1000;

export async function runChaser(env, now = Date.now(), { send = pushToUser } = {}) {
  const db = sb(env);
  const pub = sbPublic(env);

  // P2: rebuild expected rows for the last week and flip anything past due to 'missing'
  await db.rpc('run_compliance', {});

  // GRN checks that are still open ('pending' = not keyed yet) count too — decide() works out who gets a reminder
  const since = localDate(now - STALE_DAYS * DAY);
  const [open, rules, offenders, templates, labels] = await Promise.all([
    db.get(`compliance_checks?select=*&status=in.(pending,missing)&business_date=gte.${since}&order=due_at`),
    db.get('rules?select=*'),
    db.get('outlet_compliance?select=outlet_id,submission_type,misses_in_window,repeat_threshold,repeat_window_days,repeat_pct,is_repeat_offender'),
    db.get('message_templates?select=*'),
    db.get('type_labels?select=*'),
  ]);
  const result = { missing: open.filter((c) => c.status === 'missing').length, chased: 0, escalated: 0, messages: 0, delivered: 0 };
  if (!open.length) return result;

  const ruleBy = Object.fromEntries(rules.map((r) => [r.submission_type, r]));
  const offBy = Object.fromEntries(offenders.map((o) => [`${o.outlet_id}:${o.submission_type}`, o]));
  const tpl = Object.fromEntries(templates.map((t) => [`${t.template_key}:${t.language}`, t]));
  const lbl = Object.fromEntries(labels.map((t) => [`${t.submission_type}:${t.language}`, t.label]));

  const todo = open
    .map((c) => ({ c, off: offBy[`${c.outlet_id}:${c.submission_type}`], act: decide(c, offBy[`${c.outlet_id}:${c.submission_type}`], ruleBy[c.submission_type], now) }))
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
  const outletLang = Object.fromEntries(settings.map((s) => [s.outlet_id, s.default_language]));
  const profileBy = Object.fromEntries(profiles.map((p) => [p.user_id, p]));
  const amUserBy = Object.fromEntries(ams.map((a) => [a.id, a.user_id]));

  for (const { c, off, act } of todo) {
    const outlet = outletBy[c.outlet_id] || { name: 'Unknown outlet', code: '' };
    const logRows = [];
    const deliver = async (key, userIds, level) => {
      for (const uid of [...new Set(userIds)]) {
        const p = profileBy[uid];
        const lang = pickLanguage(p?.preferred_language, outletLang[c.outlet_id]);
        const history = key === 'escalation' ? await missHistory(db, c, off) : [];
        const msg = compose({ templates: tpl, typeLabels: lbl, key, lang, outlet, check: { ...c, reminder: c.chase_count + 1, max: MAX_CHASES, late_days: c.submission_type === 'grn' ? ruleBy.grn?.match_after_days ?? 2 : null }, offender: off, history });
        let devices = 0;
        let error = null;
        try {
          devices = await send(env, uid, { ...msg, tag: `grn-${c.id}-${level}`, urgency: level === 'escalation' ? 'high' : 'normal' });
        } catch (err) {
          error = err.message;
        }
        logRows.push({
          check_id: c.id, outlet_id: c.outlet_id, level, channel: 'push', recipient_user_id: uid,
          recipient_role: p?.role || null, language: lang, title: msg.title, body: msg.body,
          delivered: devices > 0, error: error || (devices ? null : 'no device with alerts enabled'),
        });
        result.messages += 1;
        if (devices) result.delivered += 1;
      }
    };

    const areaManager = outlet.area_manager_id ? amUserBy[outlet.area_manager_id] : null;
    if (act.chase) {
      // Reminders are for the outlet managers only (they key the GRN). The area manager is NOT reminded — they
      // hear about repeat offenders (escalation below). No outlet manager login -> nobody is reminded; the gap is
      // logged so ops see it under "Messages sent" and can add the login.
      const toOutlet = oms.filter((r) => r.outlet_id === c.outlet_id).map((r) => r.user_id);
      if (toOutlet.length) {
        await deliver('chase', toOutlet, 'chase');
      } else {
        const lang = pickLanguage(null, outletLang[c.outlet_id]);
        const msg = compose({ templates: tpl, typeLabels: lbl, key: 'chase', lang, outlet, check: { ...c, reminder: c.chase_count + 1, max: MAX_CHASES, late_days: c.submission_type === 'grn' ? ruleBy.grn?.match_after_days ?? 2 : null }, offender: off });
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
      await deliver('escalation', [areaManager, ...ops.map((r) => r.user_id)].filter(Boolean), 'escalation');
      result.escalated += 1;
    }

    if (logRows.length) await db.insert('chase_log', logRows);
    const patch = {};
    if (act.chase) Object.assign(patch, { chase_count: c.chase_count + 1, last_chased_at: new Date(now).toISOString() });
    if (act.escalate) patch.escalated_at = new Date(now).toISOString();
    await db.patch(`compliance_checks?id=eq.${c.id}`, patch);
  }
  return result;
}

// Dates this outlet MISSED (no GRN at all — late ones don't count) inside the repeat window, oldest first.
// GRN: among its last N decided deliveries (pending / excused don't count); other checks: the last N days.
async function missHistory(db, c, off) {
  if (off?.repeat_last_deliveries) { // (unused since 30/9: GRN uses the day window too, plus the % rule)
    const rows = await db.get(
      `compliance_checks?select=business_date,status&outlet_id=eq.${c.outlet_id}&submission_type=eq.${c.submission_type}` +
        `&status=in.(on_time,late,missing)&business_date=lte.${c.business_date}&order=business_date.desc&limit=${off.repeat_last_deliveries}`
    );
    return rows.filter((r) => r.status !== 'on_time').map((r) => r.business_date).reverse();
  }
  const days = off?.repeat_window_days || 14;
  const from = localDate(Date.parse(`${c.business_date}T00:00:00+08:00`) - (days - 1) * DAY);
  const rows = await db.get(
    `compliance_checks?select=business_date&outlet_id=eq.${c.outlet_id}&submission_type=eq.${c.submission_type}` +
      `&status=eq.missing&business_date=gte.${from}&business_date=lte.${c.business_date}&order=business_date`
  );
  return rows.map((r) => r.business_date);
}

// Area manager summary: after an upload (not the 30-min timer), each area manager gets ONE push a day about their
// outlets — missing GRNs, how many are not keyed yet, repeat offenders. Nothing to report -> nothing sent.
export async function sendSummaries(env, now = Date.now(), { send = pushToUser } = {}) {
  const db = sb(env);
  const pub = sbPublic(env);
  const today = localDate(now);
  const dayStart = new Date(Date.parse(`${today}T00:00:00+08:00`)).toISOString();
  const since = localDate(now - STALE_DAYS * DAY);
  const [ams, outlets, checks, board, templates, sent] = await Promise.all([
    pub.get('area_managers?select=id,user_id'),
    pub.get('outlets?select=outlet_id,code,area_manager_id&area_manager_id=not.is.null'),
    db.get(`compliance_checks?select=outlet_id,business_date,status,uploads_seen&submission_type=eq.grn&status=in.(pending,missing)&business_date=gte.${since}`),
    db.get('outlet_compliance?select=outlet_id&submission_type=eq.grn&is_repeat_offender=is.true'),
    db.get('message_templates?select=*&template_key=eq.summary'),
    db.get(`chase_log?select=recipient_user_id&level=eq.summary&sent_at=gte.${encodeURIComponent(dayStart)}`),
  ]);
  const result = { summaries: 0, summaries_delivered: 0 };
  if (!ams.length) return result;
  const offenders = new Set(board.map((b) => b.outlet_id));
  const already = new Set(sent.map((r) => r.recipient_user_id));
  const tpl = Object.fromEntries(templates.map((t) => [t.language, t]));
  const userIds = [...new Set(ams.map((a) => a.user_id))];
  const profiles = await pub.get(`profiles?select=user_id,role,preferred_language&user_id=in.(${userIds.join(',')})`);
  const profileBy = Object.fromEntries(profiles.map((p) => [p.user_id, p]));
  const logRows = [];
  for (const am of ams) {
    if (already.has(am.user_id)) continue; // once a day
    const mine = outlets.filter((o) => o.area_manager_id === am.id);
    const s = buildSummary(mine, checks, offenders);
    if (!s) continue;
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
  return result;
}

// Upload reminder: the operations team gets a push when no Codemax report has been uploaded today (11:00, again 16:00).
export async function remindUploads(env, now = Date.now(), { send = pushToUser } = {}) {
  const db = sb(env);
  const pub = sbPublic(env);
  const dayStart = new Date(Date.parse(`${localDate(now)}T00:00:00+08:00`)).toISOString();
  const [batches, sent] = await Promise.all([
    db.get(`import_batches?select=source&imported_at=gte.${encodeURIComponent(dayStart)}`),
    db.get(`chase_log?select=sent_at&level=eq.upload_reminder&sent_at=gte.${encodeURIComponent(dayStart)}`),
  ]);
  const uploaded = { do: batches.some((b) => b.source === 'codemax:do'), grn: batches.some((b) => b.source === 'codemax:grn') };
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
      devices = await send(env, p.user_id, { ...msg, tag: `grn-upload-${localDate(now)}`, urgency: 'normal' });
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
  return result;
}
