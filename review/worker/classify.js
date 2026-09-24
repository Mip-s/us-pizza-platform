// On every review insert (Supabase webhook): find reviews without a classification, classify them (Modal: category +
// sentiment SetFit models), store the result, open alerts for serious ones and push them.
// Anything that fails (Modal asleep, network) stays unclassified and is retried on the next insert.

import { sb } from './supabase.js';
import { decide } from './rules.js';
import { sendReviewPush } from './push.js';

export const BATCH = 50;

// Calls the Modal app. Returns one { categories, sentiment } per text.
export async function callModel(env, texts) {
  if (texts.length === 0) return [];
  const res = await fetch(env.SETFIT_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': env.SETFIT_API_KEY },
    body: JSON.stringify({ texts, api_key: env.SETFIT_API_KEY }),
  });
  if (!res.ok) throw new Error(`model API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const { results } = await res.json();
  if (!Array.isArray(results) || results.length !== texts.length) throw new Error('model API returned wrong number of results');
  return results.map((r) => ({ categories: r.categories || [], sentiment: r.sentiment || null }));
}

export async function classifyPending(env) {
  const db = sb(env);
  // Reviews with no row in review_classifications (left join + is.null), oldest first
  const pending = await db.get(
    `reviews?select=id,outlet_id,platform,rating,comment,review_created_at,review_classifications!left(id)` +
      `&review_classifications=is.null&order=ingested_at.asc&limit=${BATCH}`
  );
  if (!pending.length) return { classified: 0, alerts: 0, pushed: 0 };

  // Only reviews with text go to the model; rating-only reviews are decided from the rating.
  const withText = pending.filter((r) => String(r.comment || '').trim());
  const predictions = await callModel(env, withText.map((r) => r.comment.trim()));
  const predById = new Map(withText.map((r, i) => [r.id, predictions[i]]));

  const decided = pending.map((r) => ({ review: r, ...decide(r, predById.get(r.id) || null) }));

  // One classification per review (unique review_id): ignore duplicates if two runs overlap.
  const inserted = await db.insert(
    'review_classifications',
    decided.map((d) => d.row),
    { onConflict: 'review_id', ignoreDuplicates: true }
  );
  const newIds = new Set((inserted || []).map((r) => r.review_id));

  // Alerts only for reviews this run actually classified (prevents double alerts).
  const toAlert = decided.filter((d) => d.row.requires_alert && newIds.has(d.review.id));
  let pushed = 0;
  for (const d of toAlert) {
    const [alert] = await db.insert('review_alerts', [{ review_id: d.review.id, outlet_id: d.review.outlet_id, status: 'pending' }]);
    try {
      const sent = await sendReviewPush(env, d.review, d.row, d.severity, d.route);
      if (sent.total > 0) {
        pushed += sent.total;
        // sent_to_ops = the outlet side (outlet/area manager or HOD) got it; sent_to_cs = CS got it
        await db.patch(`review_alerts?id=eq.${alert.id}`, {
          status: 'sent',
          sent_to_ops: sent.outlet + sent.ops > 0,
          sent_to_cs: sent.cs > 0,
        });
      }
    } catch (err) {
      console.error(`push failed for review ${d.review.id}:`, err.message); // alert stays 'pending' for the dashboard
    }
  }
  return { classified: newIds.size, alerts: toAlert.length, pushed };
}
