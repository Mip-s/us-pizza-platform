// The chaser (re-check -> decide -> compose -> send + log). Runs every 30 minutes, and right after an upload.
// Only GRN checks exist: one per outlet per PO delivery date (SQL run_compliance).

import { sb, sbPublic } from './supabase.js';
import { pushSender } from './push.js';
import { decide, compose, pickLanguage, localDate, STALE_DAYS, buildSummary, fill, shortDate, decideUploadReminder, uploadReminderText } from './rules.js';

const DAY = 24 * 3600 * 1000;

// Cloudflare caps the requests one Worker run may make (50 on the free plan): everything is read up front, the
// chase log is written in one insert and the checks in a few grouped updates — the only per-message requests are
// the pushes themselves.
export async function runChaser(env, now = Date.now(), { send = pushSender() } = {}) {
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
  const result = { missing: open.filter((c) => c.status === 'missing').length, chased: 0, escalated: 0, messages: 0, delivered: 0 };
  if (!open.length) return result;

  const ruleBy = Object.fromEntries(rules.map((r) => [r.submission_type, r]));
  const offBy = Object.fromEntries(offenders.map((o) => [`${o.outlet_id}:${o.submission_type}`, o]));
  const tpl = Object.fromEntries(templates.map((t) => [`${t.template_key}:${t.language}`, t]));
  const lbl = Object.fromEntries(labels.map((t) => [`${t.submission_type}:${t.language}`, t.label]));

  const todo = open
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
  const outletLang = Object.fromEntries(settings.map((s) => [s.outlet_id, s.default_language]));
  const profileBy = Object.fromEntries(profiles.map((p) => [p.user_id, p]));
  const amUserBy = Object.fromEntries(ams.map((a) => [a.id, a.user_id]));
  const history = await missHistories(db, todo.filter((x) => x.act.escalate));

  const logRows = [];
  const patches = new Map(); // same change -> one PATCH for all those checks
  for (const { c, off, act } of todo) {
    const outlet = outletBy[c.outlet_id] || { name: 'Unknown outlet', code: '' };
    const deliver = async (key, userIds, level) => {
      for (const uid of [...new Set(userIds)]) {
        const p = profileBy[uid];
        const lang = pickLanguage(p?.preferred_language, outletLang[c.outlet_id]);
        const msg = compose({ templates: tpl, typeLabels: lbl, key, lang, outlet, check: { ...c, late_days: ruleBy.grn?.match_after_days ?? 2 }, offender: off, history: key === 'escalation' ? history(c, off) : [] });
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
      await deliver('escalation', [areaManager, ...ops.map((r) => r.user_id)].filter(Boolean), 'escalation');
      result.escalated += 1;
    }

    const patch = {};
    if (act.chase) Object.assign(patch, { chase_count: c.chase_count + 1, last_chased_at: new Date(now).toISOString() });
    if (act.escalate) patch.escalated_at = new Date(now).toISOString();
    const k = JSON.stringify(patch);
    patches.set(k, [...(patches.get(k) || []), c.id]);
  }
  if (logRows.length) await db.insert('chase_log', logRows);
  for (const [k, ids] of patches) await db.patch(`compliance_checks?id=in.(${ids.join(',')})`, JSON.parse(k));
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
export async function sendSummaries(env, now = Date.now(), { send = pushSender() } = {}) {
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
export async function remindUploads(env, now = Date.now(), { send = pushSender() } = {}) {
  const db = sb(env);
  const pub = sbPublic(env);
  const dayStart = new Date(Date.parse(`${localDate(now)}T00:00:00+08:00`)).toISOString();
  const [batches, sent] = await Promise.all([
    db.get(`import_batches?select=source&imported_at=gte.${encodeURIComponent(dayStart)}`),
    db.get(`chase_log?select=sent_at&level=eq.upload_reminder&sent_at=gte.${encodeURIComponent(dayStart)}`),
  ]);
  const uploaded = { po: batches.some((b) => b.source === 'codemax:po') };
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
