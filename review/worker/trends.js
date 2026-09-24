// Weekly (Monday 01:00 MYT): roll last week's classified reviews up into weekly_outlet_trends.
// Safe to re-run: rows are upserted on (outlet_id, week_start_date).

import { sb } from './supabase.js';
import { lastWeek, weeklyTrends } from './rules.js';

const PAGE = 1000;

export async function buildWeeklyTrends(env, now = Date.now()) {
  const db = sb(env);
  const week = lastWeek(now);
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await db.get(
      `reviews?select=outlet_id,rating,review_classifications!inner(categories,sentiment)` +
        `&review_created_at=gte.${encodeURIComponent(week.fromIso)}&review_created_at=lt.${encodeURIComponent(week.toIso)}` +
        `&order=id&limit=${PAGE}&offset=${offset}`
    );
    for (const r of page) {
      const c = Array.isArray(r.review_classifications) ? r.review_classifications[0] : r.review_classifications;
      rows.push({ outlet_id: r.outlet_id, rating: r.rating, categories: c?.categories || [], sentiment: c?.sentiment });
    }
    if (page.length < PAGE) break;
  }
  const trends = weeklyTrends(rows, week);
  if (trends.length) await db.insert('weekly_outlet_trends', trends, { onConflict: 'outlet_id,week_start_date' });
  return { week: week.week_start_date, outlets: trends.length, reviews: rows.length };
}
