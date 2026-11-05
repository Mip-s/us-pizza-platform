// Queue consumer (14/10) — Cloudflare Queue "review-watcher-jobs" (binding REVIEW_QUEUE, see wrangler.jsonc).
// Each batch is one run with its own request budget (net.js). Message types:
//   { type: 'llm',  review_id }  AI check of a review that needs judgment (judge.js) -> final classification + alert
//   { type: 'push', alert_id }   send an alert's push to everyone it's for
//   { type: 'push', alert_id, groups, severity, from }  (26/10) the AI upgraded an alert that already went out:
//                                push only the groups the new severity adds (e.g. HOD for food safety)
//   { type: 'deadline', review_id }  (delayed AI_DEADLINE_S) food-safety words and the AI still hasn't answered:
//                                alert from the rules now, so a real case never waits on a cold GPU
//   { type: 'classify' }         keep classifying (the webhook stopped early: time / request budget)
// Work that doesn't fit this run's budget is retried a few seconds later; nothing is dropped half-way.

import { sb } from './supabase.js';
import { classifier, decideFromAi, ROUTE, QUIET } from './rules.js';
import { judgeReviews } from './judge.js';
import { classifyPending, enqueue, pushAndMark, AI_DEADLINE_S } from './classify.js';
import { sendReviewPush } from './push.js';
import { withBudget, BudgetError } from './net.js';

export const AI_ATTEMPTS = 3; // then fall back to the SetFit decision so the alert is never lost
const stamp = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
const note = (old, line) => (old ? `${old}\n[${stamp()}] ${line}` : `[${stamp()}] ${line}`);

export async function handleQueue(batch, env) {
  const run = withBudget(env);
  const by = { llm: [], push: [], classify: [], deadline: [] };
  for (const m of batch.messages) {
    if (by[m.body?.type]) by[m.body.type].push(m);
    else m.ack(); // unknown message: drop
  }
  if (by.llm.length) await runAiChecks(run, by.llm);
  for (const m of by.deadline) await runDeadline(run, m);
  for (const m of by.push) await runPush(run, m);
  if (by.classify.length) {
    try {
      const r = await classifyPending(run);
      console.log(`queue classify: ${r.classified} classified${r.more ? ' (more queued)' : ''}`);
      by.classify.forEach((m) => m.ack());
    } catch (err) {
      console.error('queue classify failed:', err.message);
      by.classify.forEach((m) => m.retry({ delaySeconds: 60 }));
    }
  }
}

// ---------- deadline: the AI didn't answer in time ----------
async function runDeadline(env, msg) {
  try {
    const db = sb(env);
    const [r] = await db.get(
      `reviews?select=id,outlet_id,review_classifications(llm_status,llm_detail),review_alerts(id)&id=eq.${msg.body.review_id}`
    );
    const cls = r && (Array.isArray(r.review_classifications) ? r.review_classifications[0] : r.review_classifications);
    const hasAlert = r && (Array.isArray(r.review_alerts) ? r.review_alerts.length : r.review_alerts);
    const sev = cls?.llm_detail?.fast_severity;
    if (!r || hasAlert || cls?.llm_status !== 'pending' || !sev) return msg.ack(); // AI answered (or nothing to do)
    const [alert] = await db.insert('review_alerts', [{
      review_id: r.id, outlet_id: r.outlet_id, status: 'pending', severity: sev, route: ROUTE[sev],
      ops_notes: note(null, `Sent from the keyword rules: the AI check didn't answer within ${Math.round(AI_DEADLINE_S / 60)} min. It will add its reading here when it does.`),
    }]);
    await enqueue(env, [{ type: 'push', alert_id: alert.id }]);
    msg.ack();
  } catch (err) {
    msg.retry({ delaySeconds: err instanceof BudgetError ? 5 : 30 });
  }
}

// ---------- push ----------
async function runPush(env, msg) {
  if (Array.isArray(msg.body.groups)) return runUpgradePush(env, msg);
  try {
    const [alert] = await sb(env).get(
      `review_alerts?select=id,status,severity,route,review_id,outlet_id,` +
        `reviews(id,outlet_id,platform,rating,comment,review_classifications(summary_reason))&id=eq.${msg.body.alert_id}`
    );
    if (!alert || alert.status !== 'pending') return msg.ack(); // gone, or already sent
    const review = Array.isArray(alert.reviews) ? alert.reviews[0] : alert.reviews;
    const cls = review && (Array.isArray(review.review_classifications) ? review.review_classifications[0] : review.review_classifications);
    const severity = alert.severity || 'warning';
    await pushAndMark(env, alert.id, review, { summary_reason: cls?.summary_reason || '' }, severity, alert.route || ROUTE[severity]);
    msg.ack(); // also when nobody has alerts on: the alert stays 'pending' = "not delivered yet" on the dashboard
  } catch (err) {
    if (err instanceof BudgetError) return msg.retry({ delaySeconds: 5 }); // nothing was sent: next run
    console.error(`push ${msg.body.alert_id} failed:`, err.message);
    msg.retry({ delaySeconds: 60 });
  }
}

// ---------- upgrade: the AI raised an alert that already went out (26/10) ----------
// Only the groups the new severity adds are pushed (they never got it); sent_detail adds their devices.
// Before 26/10 the severity changed on the board but nobody new was told (Low rating -> Food safety never reached HOD).
export function addedGroups(oldSeverity, oldRoute, newSeverity, newRoute) {
  if (!newSeverity) return [];
  const had = oldRoute?.length ? oldRoute : ROUTE[oldSeverity] || [];
  return (newRoute?.length ? newRoute : ROUTE[newSeverity] || []).filter((g) => !had.includes(g));
}

async function runUpgradePush(env, msg) {
  try {
    const [alert] = await sb(env).get(
      `review_alerts?select=id,status,severity,route,sent_detail,review_id,outlet_id,` +
        `reviews(id,outlet_id,platform,rating,comment,review_classifications(summary_reason))&id=eq.${msg.body.alert_id}`
    );
    if (!alert || alert.status === 'resolved') return msg.ack(); // gone, or already handled
    // Its first push hasn't run yet: that one reads the widened route, so everyone gets it once
    if (alert.status === 'pending' && !alert.sent_detail && !QUIET.has(msg.body.from)) return msg.ack();
    const review = Array.isArray(alert.reviews) ? alert.reviews[0] : alert.reviews;
    const cls = review && (Array.isArray(review.review_classifications) ? review.review_classifications[0] : review.review_classifications);
    const severity = msg.body.severity || alert.severity || 'warning';
    const sent = await sendReviewPush(env, review, { summary_reason: cls?.summary_reason || '' }, severity, msg.body.groups, alert.id);
    const old = alert.sent_detail || {};
    const sent_detail = { outlet: (old.outlet || 0) + sent.outlet, cs: (old.cs || 0) + sent.cs, ops: (old.ops || 0) + sent.ops };
    await sb(env).patch(`review_alerts?id=eq.${alert.id}`, { sent_detail });
    if (sent.total > 0 && alert.status === 'pending') {
      await sb(env).patch(`review_alerts?id=eq.${alert.id}&status=eq.pending`, { status: 'sent', sent_to_ops: sent_detail.outlet + sent_detail.ops > 0, sent_to_cs: sent_detail.cs > 0 });
    }
    msg.ack();
  } catch (err) {
    if (err instanceof BudgetError) return msg.retry({ delaySeconds: 5 }); // nothing was sent: next run
    console.error(`upgrade push ${msg.body.alert_id} failed:`, err.message);
    msg.retry({ delaySeconds: 60 });
  }
}

// ---------- AI checks ----------
async function runAiChecks(env, msgs) {
  const db = sb(env);
  const ids = [...new Set(msgs.map((m) => m.body.review_id))];
  let rows;
  try {
    rows = await db.get(
      `reviews?select=id,outlet_id,platform,rating,comment,` +
        `review_classifications(categories,sentiment,flagged_items,summary_reason,requires_alert,llm_status,llm_detail),` +
        `review_alerts(id,status,severity,route,ops_notes)&id=in.(${ids.join(',')})`
    );
  } catch (err) {
    msgs.forEach((m) => m.retry({ delaySeconds: err instanceof BudgetError ? 5 : 60 }));
    return;
  }
  const one = (x) => (Array.isArray(x) ? x[0] || null : x || null);
  const todo = rows
    .map((r) => ({ review: r, cls: one(r.review_classifications), alert: one(r.review_alerts) }))
    .filter((x) => x.cls && x.cls.llm_status === 'pending');
  const todoIds = new Set(todo.map((x) => x.review.id));
  msgs.filter((m) => !todoIds.has(m.body.review_id)).forEach((m) => m.ack()); // already done / deleted

  let answers = new Map();
  let failure = null;
  try {
    answers = await judgeReviews(env, todo.map((x) => x.review));
  } catch (err) {
    failure = err;
    console.warn(`AI check failed for ${todo.length} review(s): ${err.message}`);
  }

  // 5/11: attempts used up only by "out of requests this run" (5 s retries) don't count: the AI wasn't really tried
  const lastTry = (id) => !failure?.budget && msgs.some((m) => m.body.review_id === id && m.attempts >= AI_ATTEMPTS);
  const upserts = [];
  const newAlerts = [];
  const patches = [];
  const resend = [];
  const upgrades = []; // 26/10: push messages for the groups an upgrade adds
  const failed = []; // AI gave up: llm_status -> 'failed' (separate PATCH: a bulk upsert must have the same columns in every row)
  const finished = new Set();
  const retried = (id) => msgs.some((m) => m.body.review_id === id && m.attempts > 1);
  for (const x of todo) {
    const id = x.review.id;
    const ai = answers.get(id);
    const fast = classifier(env.CLASSIFIER_MODE).decide(x.review, { categories: x.cls.categories, sentiment: x.cls.sentiment });
    if (ai) {
      const d = decideFromAi(x.review, ai, fast, { setfitFs: x.cls.llm_detail?.setfit_fs });
      upserts.push({ ...d.row, source: 'llm', llm_status: 'done', llm_detail: { ...ai, reasons: x.cls.llm_detail?.reasons || [], setfit_fs: x.cls.llm_detail?.setfit_fs ?? null, model: ai.model || answers.model || null, provider: ai.provider || null } });
      if (x.alert) {
        if (x.alert.status === 'pending' && retried(id)) resend.push(x.alert.id); // made in an earlier, failed try
        // Already alerted (the deadline passed, or an earlier try): the AI confirms, or downgrades — a person closes it.
        // 5/11: a resolved alert is left alone (a late AI answer used to rewrite its severity / notes)
        if (d.severity !== x.alert.severity && x.alert.status !== 'resolved') {
          // No severity from the AI: only a food-safety alert is downgraded; a Low rating / Complaint keeps its level
          const keep = !d.severity && x.alert.severity !== 'critical';
          const line = d.severity
            ? `AI check: ${d.severity} rather than ${x.alert.severity || 'alert'} — ${ai.summary}`
            : keep
            ? `AI check: nothing more to flag — ${ai.summary}`
            : `AI check: no food-safety issue found — ${ai.summary}. Please confirm and resolve.`;
          const body = { severity: keep ? x.alert.severity : d.severity || 'warning', ops_notes: note(x.alert.ops_notes, line) };
          // An upgrade reaches the people the new severity is for (a downgrade keeps who already has it)
          const added = addedGroups(x.alert.severity, x.alert.route, d.severity, d.route);
          if (added.length) {
            const had = x.alert.route?.length ? x.alert.route : ROUTE[x.alert.severity] || [];
            body.route = [...had, ...added];
            // a quiet (CS-only, never pushed) alert gets the whole new route; others only the added groups
            upgrades.push({ type: 'push', alert_id: x.alert.id, groups: QUIET.has(x.alert.severity) ? body.route : added, severity: d.severity, from: x.alert.severity });
          }
          patches.push({ id: x.alert.id, body });
        }
      } else if (d.severity) {
        newAlerts.push({ review_id: id, outlet_id: x.review.outlet_id, status: 'pending', severity: d.severity, route: d.route });
      }
      finished.add(id);
    } else if (lastTry(id) || failure?.permanent) {
      // AI unavailable after retries: keep the SetFit decision (stored at insert) and alert from it
      failed.push(id);
      const sev = x.cls.llm_detail?.fast_severity || null;
      if (!x.alert && sev) {
        newAlerts.push({ review_id: id, outlet_id: x.review.outlet_id, status: 'pending', severity: sev, route: ROUTE[sev] });
      }
      finished.add(id);
    }
  }

  // Order matters: alerts + their pushes first, the classification (llm_status 'done') last. If anything fails
  // half-way the group is retried; an alert made in the failed try is then found as x.alert (no duplicate) and,
  // if still unsent, queued for push again.
  try {
    // 5/11: the deadline alert (or an earlier try) may have made an alert while the AI was thinking: no second alert
    let fresh = newAlerts;
    if (fresh.length) {
      const have = await db.get(`review_alerts?select=review_id&review_id=in.(${fresh.map((a) => a.review_id).join(',')})`);
      const taken = new Set(have.map((a) => String(a.review_id)));
      fresh = fresh.filter((a) => !taken.has(String(a.review_id)));
    }
    const created = fresh.length ? await db.insert('review_alerts', fresh) : [];
    // quiet alerts (misclick) are only shown on the dashboard, never pushed
    await enqueue(env, [...created.filter((a) => !QUIET.has(a.severity)).map((a) => ({ type: 'push', alert_id: a.id })), ...resend.map((id) => ({ type: 'push', alert_id: id }))]);
    // upgrades are queued before their patch: if the patch fails, the retry queues them again (a repeat beats a miss).
    // A first push still waiting reads the widened route when it runs, so runUpgradePush skips that alert.
    if (upgrades.length) await enqueue(env, upgrades);
    for (const p of patches) await db.patch(`review_alerts?id=eq.${p.id}&status=neq.resolved`, p.body);
    if (failed.length) await db.patch(`review_classifications?review_id=in.(${failed.join(',')})`, { llm_status: 'failed' });
    if (upserts.length) await db.insert('review_classifications', upserts, { onConflict: 'review_id' });
  } catch (err) {
    console.error('AI check save failed:', err.message);
    msgs.filter((m) => todoIds.has(m.body.review_id)).forEach((m) => m.retry({ delaySeconds: err instanceof BudgetError ? 5 : 60 }));
    return;
  }
  for (const m of msgs) {
    if (!todoIds.has(m.body.review_id)) continue;
    if (finished.has(m.body.review_id)) m.ack();
    else m.retry({ delaySeconds: failure?.budget ? 5 : 120 }); // AI asleep / busy: try again in 2 min
  }
  console.log(`AI check: ${finished.size}/${todo.length} done, ${newAlerts.length} new alert(s), ${patches.length} updated`);
}
