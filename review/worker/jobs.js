// Scheduled jobs (kept out of index.js: the Worker entry file may only export handlers).
import { buildWeeklyTrends } from './trends.js';

export const WEEKLY_CRON = '0 17 * * SUN';

export async function runScheduled(cron, env) {
  if (cron === WEEKLY_CRON) {
    const r = await buildWeeklyTrends(env);
    console.log(`weekly trends ${r.week}: ${r.outlets} outlet(s), ${r.reviews} review(s)`);
    return r;
  }
  console.warn(`unknown cron ${cron}`);
  return null;
}
