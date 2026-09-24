import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, lastWeek, weeklyTrends, sentimentFromRating } from '../worker/rules.js';
import { classifyPending } from '../worker/classify.js';
import { buildWeeklyTrends } from '../worker/trends.js';
import { pushText } from '../worker/push.js';
import { runScheduled, WEEKLY_CRON } from '../worker/jobs.js';

// ---------------- rules ----------------
test('food-safety words -> critical alert, even with a good rating', () => {
  const { row, severity } = decide(
    { id: 'r1', rating: 4, comment: 'Sedap tapi ada rambut dalam pizza' },
    { categories: ['FOOD_QUALITY'], sentiment: 'negative' }
  );
  assert.equal(severity, 'critical');
  assert.equal(row.requires_alert, true);
  assert.deepEqual(row.flagged_items, ['rambut']);
  assert.match(row.summary_reason, /food-safety words: rambut/);
  assert.match(row.summary_reason, /→ Outlet, CS, HOD, Menu review/);
});

test('routing: critical -> outlet+CS+HOD, low-star with comment -> outlet+CS, negative food -> outlet', () => {
  assert.deepEqual(decide({ id: 1, rating: 5, comment: 'ada lipas' }, { categories: [], sentiment: 'negative' }).route, ['outlet', 'cs', 'ops']);
  assert.deepEqual(decide({ id: 2, rating: 2, comment: 'late again' }, { categories: ['DELIVERY'], sentiment: 'negative' }).route, ['outlet', 'cs']);
  assert.deepEqual(decide({ id: 3, rating: 3, comment: 'soggy base' }, { categories: ['FOOD_QUALITY'], sentiment: 'negative' }).route, ['outlet']);
  assert.deepEqual(decide({ id: 4, rating: 3, comment: 'ok la' }, { categories: ['OTHER'], sentiment: 'neutral' }).route, []);
});

test('low rating -> high alert; positive review -> no alert', () => {
  assert.equal(decide({ id: 'a', rating: 1, comment: 'delivery super late' }, { categories: ['DELIVERY'], sentiment: 'negative' }).severity, 'high');
  const ok = decide({ id: 'b', rating: 5, comment: 'sedap!' }, { categories: ['FOOD_QUALITY'], sentiment: 'positive' });
  assert.equal(ok.severity, null);
  assert.equal(ok.row.requires_alert, false);
});

test('negative FOOD_QUALITY/CLEANLINESS alerts (warning) even at 3 stars; negative PRICE does not', () => {
  assert.equal(decide({ id: 'c', rating: 3, comment: 'pizza was soggy' }, { categories: ['FOOD_QUALITY'], sentiment: 'negative' }).severity, 'warning');
  assert.equal(decide({ id: 'd', rating: 3, comment: 'bit pricey' }, { categories: ['PRICE'], sentiment: 'negative' }).severity, null);
});

test('rating-only review (no text): no categories, sentiment from rating, no alert (nothing for CS to follow up)', () => {
  const { row, severity } = decide({ id: 'e', rating: 2, comment: '  ' }, null);
  assert.deepEqual(row.categories, []);
  assert.equal(row.sentiment, 'negative');
  assert.equal(severity, null);
  assert.equal(sentimentFromRating(4), 'positive');
  assert.equal(sentimentFromRating(3), 'neutral');
});

test('unknown categories/sentiment from the model are ignored safely', () => {
  const { row } = decide({ id: 'f', rating: null, comment: 'hmm' }, { categories: ['FOOD_QUALITY', 'BOGUS'], sentiment: 'angry' });
  assert.deepEqual(row.categories, ['FOOD_QUALITY']);
  assert.equal(row.sentiment, 'neutral');
});

test('lastWeek: Monday-Sunday in MYT', () => {
  // Wed 24 Sep 2026 15:00 MYT -> last week = Mon 14 Sep .. Sun 20 Sep
  const w = lastWeek(Date.parse('2026-09-24T07:00:00Z'));
  assert.equal(w.week_start_date, '2026-09-14');
  assert.equal(w.week_end_date, '2026-09-20');
  assert.equal(w.fromIso, '2026-09-13T16:00:00.000Z'); // Mon 00:00 MYT
  assert.equal(w.toIso, '2026-09-20T16:00:00.000Z');
  // Run exactly at Monday 01:00 MYT (the cron) -> the week that just ended
  assert.equal(lastWeek(Date.parse('2026-09-20T17:00:00Z')).week_start_date, '2026-09-14');
});

test('weeklyTrends: counts complaints per category, average rating, top driver', () => {
  const week = { week_start_date: '2026-09-14', week_end_date: '2026-09-20' };
  const [t] = weeklyTrends(
    [
      { outlet_id: 'o1', rating: 1, categories: ['DELIVERY', 'FOOD_QUALITY'], sentiment: 'negative' },
      { outlet_id: 'o1', rating: 2, categories: ['DELIVERY'], sentiment: 'negative' },
      { outlet_id: 'o1', rating: 5, categories: ['FOOD_QUALITY'], sentiment: 'positive' },
      { outlet_id: 'o1', rating: null, categories: ['SERVICE'], sentiment: 'neutral' },
    ],
    week
  );
  assert.equal(t.total_reviews, 4);
  assert.equal(t.average_rating, 2.67);
  assert.equal(t.delivery_complaints, 2);
  assert.equal(t.food_quality_complaints, 1);
  assert.equal(t.service_complaints, 0);
  assert.equal(t.top_complaint_driver, 'DELIVERY');
  assert.match(t.suggested_fix, /rider/);
});

test('push text', () => {
  const { title, body } = pushText(
    { platform: 'grab', rating: 1, comment: 'Cold pizza and missing drink' },
    { summary_reason: '1★ · negative · DELIVERY' },
    'high',
    'US Pizza SS15'
  );
  assert.equal(title, '⚠️ 1★ Grab review · US Pizza SS15');
  assert.equal(body, '"Cold pizza and missing drink" (1★ · negative · DELIVERY)');
});

// ---------------- pipeline with a fake Supabase + Modal ----------------
function fakeWorld({ reviews, modalFails = false }) {
  const state = { classifications: [], alerts: [], trends: [], modalCalls: [], patches: [] };
  const env = { SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'svc', SETFIT_API_URL: 'https://modal.test/predict', SETFIT_API_KEY: 'k' };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (u.host === 'modal.test') {
      state.modalCalls.push(body.texts);
      if (modalFails) return reply({ error: 'cold' }, 503);
      return reply({
        results: body.texts.map((t) => ({
          categories: /late|cold/.test(t) ? ['DELIVERY'] : ['FOOD_QUALITY'],
          sentiment: /sedap|great/.test(t) ? 2 === 2 && 'positive' : 'negative',
        })),
      });
    }
    assert.equal(init.headers.apikey, 'svc');
    const table = u.pathname.split('/').pop();
    if (init.method === 'GET' && table === 'reviews' && u.search.includes('review_classifications=is.null')) {
      const done = new Set(state.classifications.map((c) => c.review_id));
      return reply(reviews.filter((r) => !done.has(r.id)));
    }
    if (init.method === 'GET' && table === 'reviews') {
      // weekly query: classified reviews in range
      return reply(reviews.filter((r) => state.classifications.some((c) => c.review_id === r.id)).map((r) => ({
        outlet_id: r.outlet_id, rating: r.rating,
        review_classifications: [state.classifications.find((c) => c.review_id === r.id)],
      })));
    }
    if (init.method === 'POST' && table === 'review_classifications') {
      const fresh = body.filter((b) => !state.classifications.some((c) => c.review_id === b.review_id));
      state.classifications.push(...fresh);
      return reply(fresh, 201);
    }
    if (init.method === 'POST' && table === 'review_alerts') {
      const rows = body.map((b, i) => ({ id: `al${state.alerts.length + i}`, ...b }));
      state.alerts.push(...rows);
      return reply(rows, 201);
    }
    if (init.method === 'PATCH') { state.patches.push({ url: u.search, body }); return new Response(null, { status: 204 }); }
    if (init.method === 'POST' && table === 'weekly_outlet_trends') {
      assert.match(u.search, /on_conflict=outlet_id,week_start_date/);
      state.trends.push(...body);
      return reply(body, 201);
    }
    throw new Error(`unexpected ${init.method} ${url}`);
  };
  return { env, state };
}

const REVIEWS = [
  { id: 'r1', outlet_id: 'o1', platform: 'grab', rating: 1, comment: 'Pizza came cold and late', review_created_at: '2026-09-15T05:00:00Z' },
  { id: 'r2', outlet_id: 'o1', platform: 'google', rating: 5, comment: 'Sedap gila, great service', review_created_at: '2026-09-15T06:00:00Z' },
  { id: 'r3', outlet_id: 'o2', platform: 'foodpanda', rating: 3, comment: 'Ada lipas kat meja', review_created_at: '2026-09-16T06:00:00Z' },
  { id: 'r4', outlet_id: 'o2', platform: 'google', rating: 4, comment: '', review_created_at: '2026-09-16T07:00:00Z' },
];

test('classifyPending: classifies new reviews in one model call, alerts only serious ones, no push without VAPID', async () => {
  const { env, state } = fakeWorld({ reviews: REVIEWS });
  const r = await classifyPending(env);
  assert.deepEqual(r, { classified: 4, alerts: 2, pushed: 0 });
  assert.equal(state.modalCalls.length, 1);
  assert.equal(state.modalCalls[0].length, 3); // the empty-comment review is not sent to the model
  const byId = Object.fromEntries(state.classifications.map((c) => [c.review_id, c]));
  assert.equal(byId.r1.requires_alert, true);
  assert.equal(byId.r2.requires_alert, false);
  assert.equal(byId.r2.sentiment, 'positive');
  assert.equal(byId.r3.requires_alert, true); // 'lipas' = cockroach -> critical
  assert.deepEqual(byId.r4.categories, []);
  assert.equal(byId.r4.sentiment, 'positive'); // from 4 stars
  assert.deepEqual(state.alerts.map((a) => a.review_id).sort(), ['r1', 'r3']);
  assert.ok(state.alerts.every((a) => a.status === 'pending'));

  // Second run: nothing new, no duplicate alerts, no model call
  const again = await classifyPending(env);
  assert.deepEqual(again, { classified: 0, alerts: 0, pushed: 0 });
  assert.equal(state.modalCalls.length, 1);
  assert.equal(state.alerts.length, 2);
});

test('classifyPending: model down -> nothing written, picked up by the next insert', async () => {
  const { env, state } = fakeWorld({ reviews: REVIEWS, modalFails: true });
  await assert.rejects(() => classifyPending(env), /model API 503/);
  assert.equal(state.classifications.length, 0);
  assert.equal(state.alerts.length, 0);
});

test('weekly cron: builds trends per outlet for last week', async () => {
  const { env, state } = fakeWorld({ reviews: REVIEWS });
  await classifyPending(env);
  const r = await runScheduled(WEEKLY_CRON, env);
  assert.equal(r.outlets, 2);
  const o1 = state.trends.find((t) => t.outlet_id === 'o1');
  assert.equal(o1.total_reviews, 2);
  assert.equal(o1.average_rating, 3);
  assert.equal(o1.delivery_complaints, 1);
  assert.equal(o1.top_complaint_driver, 'DELIVERY');
});

test('keyword matching respects word starts (no strawberry = raw, chocolate = late)', () => {
  const flags = (comment) => decide({ id: 'x', rating: 5, comment }, { categories: [], sentiment: 'positive' }).row.flagged_items;
  assert.deepEqual(flags('Love the strawberry chocolate lava cake'), []);
  assert.deepEqual(flags('Pizza was RAW in the middle'), ['raw']);
  assert.deepEqual(flags('had diarrhea after'), ['diarrh']);
  assert.deepEqual(flags('Delivery late, pizza cold.'), ['cold', 'late']);
  assert.deepEqual(flags('(lipas!) kat meja'), ['lipas']);
});

test('instant webhook: wrong/missing secret -> 401, right secret -> classifies now, model down -> 502 with reason', async () => {
  const { default: worker } = await import('../worker/index.js');
  const call = (env, secret) =>
    worker.fetch(new Request('https://x/review/api/classify', { method: 'POST', headers: secret ? { 'x-webhook-secret': secret } : {} }), env);

  const { env, state } = fakeWorld({ reviews: REVIEWS });
  env.CLASSIFY_WEBHOOK_SECRET = 's3cret-value';
  assert.equal((await call(env)).status, 401);
  assert.equal((await call(env, 's3cret-valuX')).status, 401);
  assert.equal((await call({ ...env, CLASSIFY_WEBHOOK_SECRET: undefined }, 'anything')).status, 401);
  assert.equal(state.modalCalls.length, 0);

  const ok = await call(env, 's3cret-value');
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, classified: 4, alerts: 2, pushed: 0 });

  const down = fakeWorld({ reviews: REVIEWS, modalFails: true });
  down.env.CLASSIFY_WEBHOOK_SECRET = 's3cret-value';
  const bad = await call(down.env, 's3cret-value');
  assert.equal(bad.status, 502);
  assert.match((await bad.json()).error, /model API 503/);
});
