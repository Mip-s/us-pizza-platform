// Weekly (Monday 01:00 MYT): roll last week's classified reviews up into weekly_outlet_trends.
// Outlets with complaints get an AI summary + suggested fix (worker/llm.js); if the AI is off or
// fails, the fixed line per top complaint category is kept (fix_source = 'rule').
// Safe to re-run: rows are upserted on (outlet_id, week_start_date).

import { sb, sbPublic } from './supabase.js';
import { lastWeek, thisWeek, weeklyTrends, isComplaint } from './rules.js';
import { suggestFixes } from './llm.js';

const PAGE = 1000;

// which: 'last' (the Monday cron) | 'current' (manual rebuild of the week so far)
export async function buildWeeklyTrends(env, now = Date.now(), { which = 'last' } = {}) {
  const db = sb(env);
  const week = which === 'current' ? thisWeek(now) : lastWeek(now);
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await db.get(
      `reviews?select=outlet_id,rating,platform,comment,review_created_at,review_classifications!inner(categories,sentiment)` +
        `&review_created_at=gte.${encodeURIComponent(week.fromIso)}&review_created_at=lt.${encodeURIComponent(week.toIso)}` +
        `&order=id&limit=${PAGE}&offset=${offset}`
    );
    for (const r of page) {
      const c = Array.isArray(r.review_classifications) ? r.review_classifications[0] : r.review_classifications;
      rows.push({
        outlet_id: r.outlet_id,
        rating: r.rating,
        platform: r.platform,
        comment: r.comment,
        at: r.review_created_at,
        categories: c?.categories || [],
        sentiment: c?.sentiment,
      });
    }
    if (page.length < PAGE) break;
  }
  const trends = weeklyTrends(rows, week);

  // AI: one request per outlet that had complaints this week
  let ai = new Map();
  const withComplaints = trends.filter((t) => t.top_complaint_driver);
  if (withComplaints.length) {
    // monitored only: no AI fixes for franchises / MFM kiosks (6/10 — they're hidden from the dashboard anyway)
    const outlets = await sbPublic(env).get(`outlets?select=outlet_id,code,name&monitored=is.true&outlet_id=in.(${withComplaints.map((t) => t.outlet_id).join(',')})`);
    const info = Object.fromEntries(outlets.map((o) => [o.outlet_id, o]));
    ai = await suggestFixes(
      env,
      withComplaints.filter((t) => info[t.outlet_id]).map((t) => ({
        outlet_id: t.outlet_id,
        code: info[t.outlet_id]?.code,
        name: info[t.outlet_id]?.name,
        trend: t,
        complaints: rows
          .filter((r) => r.outlet_id === t.outlet_id && isComplaint(r) && r.comment)
          .sort((a, b) => String(b.at).localeCompare(String(a.at))),
      }))
    );
  }
  for (const t of trends) {
    const a = ai.get(t.outlet_id);
    t.ai_summary = a ? a.summary : null;
    if (a) t.suggested_fix = a.fix;
    t.fix_source = t.top_complaint_driver ? (a ? 'ai' : 'rule') : null;
  }

  if (trends.length) await db.insert('weekly_outlet_trends', trends, { onConflict: 'outlet_id,week_start_date' });
  return { week: week.week_start_date, outlets: trends.length, reviews: rows.length, ai: ai.size, ai_error: ai.error || null };
}
