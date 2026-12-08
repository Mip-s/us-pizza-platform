// On every review insert (Supabase webhook): classify reviews that have no classification yet.
//
//   1. SetFit (Modal: category + sentiment) + rules.js decide()  — instant, every review
//   2. ALL alert rows of the batch are written in one go, right after the classifications (14/10: before, alerts
//      were written one by one and a busy batch hit the 50-request limit half-way, so 16 alerts were never made)
//   3. pushes + AI checks go to the Cloudflare Queue (REVIEW_QUEUE); each queue run has its own request budget,
//      so nothing is lost when there's a lot to send
//
// Reviews that need judgment (rules.js needsJudgment) get an AI check (judge.js) and their alert waits for it —
// ~10 s when the GPU is awake. A food-safety complaint never waits more than AI_DEADLINE_S: a delayed 'deadline'
// message alerts from the rules if the AI hasn't answered by then (cold start / AI down). 14/10: before, food-safety
// words were pushed instantly, and the holdout test showed false alarms ("voucher expired", "tandas busuk").
// Franchises / MFM kiosks (outlets.monitored = false): classified for the record, never alerted or AI-checked.
// Anything that fails (Modal asleep, network) stays unclassified and is retried by the next insert.

import { sb, sbPublic } from './supabase.js';
import { classifier, ROUTE } from './rules.js';
import { sendReviewPush } from './push.js';
import { llmEnabled } from './llm.js';
import { net, BudgetError } from './net.js';

export const BATCH = 50;
export const AI_DEADLINE_S = 240; // longest a food-safety alert waits for the AI (GPU cold start is ~2-4 min)

// Calls the Modal app. Returns one { categories, sentiment, scores, sentiment_scores } per text.
export async function callModel(env, texts) {
  if (texts.length === 0) return [];
  const res = await net(env)(env.SETFIT_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': env.SETFIT_API_KEY },
    body: JSON.stringify({ texts, api_key: env.SETFIT_API_KEY }),
  });
  if (!res.ok) throw new Error(`model API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const { results } = await res.json();
  if (!Array.isArray(results) || results.length !== texts.length) throw new Error('model API returned wrong number of results');
  return results.map((r) => ({
    categories: r.categories || [],
    sentiment: r.sentiment || null,
    scores: r.scores || null,
    sentiment_scores: r.sentiment_scores || null,
  }));
}

// Messages for the queue (consumer: queue.js). A body may carry delaySeconds (delivered later).
export async function enqueue(env, bodies) {
  if (!bodies.length) return 0;
  const msg = ({ delaySeconds, ...body }) => (delaySeconds ? { body, delaySeconds } : { body });
  for (let i = 0; i < bodies.length; i += 100) await env.REVIEW_QUEUE.sendBatch(bodies.slice(i, i + 100).map(msg));
  return bodies.length;
}

// Keep classifying batches until nothing is left. Stops early after TIME_BUDGET_MS (reply must reach Supabase
// before pg_net's 90 s timeout) or when the run's request budget is used up; with the queue, the rest continues
// in a queue run straight away, without one the next insert picks it up.
export const TIME_BUDGET_MS = 70 * 1000;
const MAX_BATCHES = 10; // 4 requests per batch -> fits the 50-request limit

export async function classifyPending(env, { budgetMs = TIME_BUDGET_MS } = {}) {
  const started = Date.now();
  const total = { classified: 0, alerts: 0, pushed: 0, ai: 0 };
  let more = false;
  try {
    const monitored = new Set(
      (await sbPublic(env).get('outlets?select=outlet_id&monitored=is.true')).map((o) => o.outlet_id)
    );
    for (let i = 0; ; i++) {
      if (i >= MAX_BATCHES) { more = true; break; }
      const r = await classifyBatch(env, monitored);
      for (const k of Object.keys(total)) total[k] += r[k];
      if (r.fetched < BATCH) break; // that was the last (partial) batch
      if (r.classified === 0) break; // another run is handling these; don't spin
      if (Date.now() - started > budgetMs) { more = true; break; }
    }
  } catch (err) {
    if (!(err instanceof BudgetError)) throw err;
    more = true;
  }
  if (more && env.REVIEW_QUEUE) await enqueue(env, [{ type: 'classify' }]); // continue in a queue run
  return more ? { ...total, more: true } : total;
}

const aiOn = (env) => Boolean(env.REVIEW_QUEUE) && llmEnabled(env);

// One batch: up to BATCH unclassified reviews, oldest first.
async function classifyBatch(env, monitored) {
  const db = sb(env);
  const pending = await db.get(
    `reviews?select=id,outlet_id,platform,rating,comment,review_created_at,review_classifications!left(id)` +
      `&review_classifications=is.null&order=ingested_at.asc&limit=${BATCH}`
  );
  const none = { classified: 0, alerts: 0, pushed: 0, ai: 0, fetched: pending.length };
  if (!pending.length) return none;

  // Only reviews with text go to the model; rating-only reviews are decided from the rating.
  const withText = pending.filter((r) => String(r.comment || '').trim());
  const predictions = await callModel(env, withText.map((r) => r.comment.trim()));
  const predById = new Map(withText.map((r, i) => [r.id, predictions[i]]));

  const { decide, needsJudgment } = classifier(env.CLASSIFIER_MODE, env.AI_GATE || 'hybrid');
  const decided = pending.map((r) => {
    const model = predById.get(r.id) || null;
    const fast = decide(r, model);
    const watched = monitored.has(r.outlet_id);
    const reasons = watched && aiOn(env) ? needsJudgment(r, model, fast) : [];
    // Alert now only when no AI check is needed; everything else waits for the AI (with a deadline for food safety)
    const alertNow = watched && fast.row.requires_alert && !reasons.length;
    return { review: r, fast, reasons, alertNow };
  });

  // One classification per review (unique review_id): ignore duplicates if two runs overlap.
  const inserted = await db.insert(
    'review_classifications',
    decided.map((d) => ({
      ...d.fast.row,
      source: predById.has(d.review.id) ? 'setfit' : 'rating',
      llm_status: d.reasons.length ? 'pending' : null,
      llm_detail: d.reasons.length
        ? { reasons: d.reasons, fast_severity: d.fast.fallbackSeverity, setfit_fs: predById.get(d.review.id)?.scores?.FOOD_SAFETY ?? null }
        : null,
    })),
    { onConflict: 'review_id', ignoreDuplicates: true }
  );
  const newIds = new Set((inserted || []).map((r) => r.review_id));
  const mine = decided.filter((d) => newIds.has(d.review.id)); // only what THIS run classified (no double alerts)

  // All alerts of the batch in one request
  const toAlert = mine.filter((d) => d.alertNow);
  const alerts = toAlert.length
    ? await db.insert(
        'review_alerts',
        toAlert.map((d) => ({ review_id: d.review.id, outlet_id: d.review.outlet_id, status: 'pending', severity: d.fast.severity, route: d.fast.route }))
      )
    : [];

  const toJudge = mine.filter((d) => d.reasons.length);
  let pushed = 0;
  if (env.REVIEW_QUEUE) {
    await enqueue(env, [
      ...alerts.map((a) => ({ type: 'push', alert_id: a.id })),
      ...toJudge.map((d) => ({ type: 'llm', review_id: d.review.id })),
      ...toJudge.filter((d) => d.fast.fallbackSeverity === 'critical').map((d) => ({ type: 'deadline', review_id: d.review.id, delaySeconds: AI_DEADLINE_S })),
    ]);
  } else {
    pushed = await pushNow(env, alerts, toAlert); // no queue configured: push here, as far as the budget allows
  }
  return { classified: newIds.size, alerts: alerts.length, pushed, ai: toJudge.length, fetched: pending.length };
}

// Without a queue: push inline. Alerts that don't fit stay 'pending' (shown on the dashboard as not delivered).
async function pushNow(env, alerts, decided) {
  let pushed = 0;
  const byReview = new Map(decided.map((d) => [d.review.id, d]));
  for (const alert of alerts) {
    const d = byReview.get(alert.review_id);
    try {
      pushed += await pushAndMark(env, alert.id, d.review, d.fast.row, d.fast.severity, d.fast.route);
    } catch (err) {
      if (err instanceof BudgetError) break;
      console.error(`push failed for review ${d.review.id}:`, err.message); // alert stays 'pending'
    }
  }
  return pushed;
}

// Push one alert and mark it sent. Returns devices reached.
export async function pushAndMark(env, alertId, review, row, severity, route) {
  const sent = await sendReviewPush(env, review, row, severity, route || ROUTE[severity] || [], alertId);
  // sent_detail (14/10) = devices reached per group, so the dashboard can say exactly who got it (and who has alerts off).
  // Saved even when nobody got it. sent_to_ops / sent_to_cs kept for older readers.
  const sent_detail = { outlet: sent.outlet, cs: sent.cs, ops: sent.ops };
  await sb(env).patch(`review_alerts?id=eq.${alertId}`, { sent_detail });
  // 5/11: only a still-pending alert becomes 'sent' (a slow push used to reopen an alert someone had already resolved)
  if (sent.total > 0) {
    await sb(env).patch(`review_alerts?id=eq.${alertId}&status=eq.pending`, { status: 'sent', sent_to_ops: sent.outlet + sent.ops > 0, sent_to_cs: sent.cs > 0 });
  }
  return sent.total;
}
