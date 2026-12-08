// 14/10: negation, which reviews get the AI check, queue flow (bulk alerts, pushes, AI check, fallbacks), budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, needsJudgment, decideFromAi, findSafety } from '../worker/rules.js';
import { classifyPending } from '../worker/classify.js';
import { handleQueue } from '../worker/queue.js';
import { parseJudgeReply, judgePrompt } from '../worker/judge.js';
import { withBudget, BudgetError } from '../worker/net.js';

// ---------------- rules ----------------
test('negation: "not raw", "no hair in", "tak basi" are not food-safety words; real complaints still are', () => {
  assert.deepEqual(findSafety('Pizza was not raw at all, perfectly cooked'), { hits: [], negated: ['raw'] });
  assert.deepEqual(findSafety('Sedap, no hair in the food').hits, []);
  assert.deepEqual(findSafety('Tak basi langsung, fresh').hits, []);
  assert.deepEqual(findSafety('x basi pun').hits, []);
  // a negator in another clause doesn't count
  assert.deepEqual(findSafety('Not fresh, smells rotten').hits, ['rotten']);
  assert.deepEqual(findSafety('No sauce but chicken was raw').hits, ['raw']);
  assert.deepEqual(findSafety('chicken tak masak, merah lagi').hits, ['tak masak']);
  // "rambut" alone (staff hair) is not a complaint; hair in the food is
  assert.deepEqual(findSafety('Staff rambut kemas, service bagus').hits, []);
  assert.deepEqual(findSafety('Ada rambut dalam pizza!!').hits, ['ada rambut', 'rambut dalam']);
  assert.deepEqual(findSafety('Pizza ok but found a hair').hits, ['a hair']);
});

test('hypothetical / worry: not alerted from the word alone, the AI decides', () => {
  assert.deepEqual(findSafety('Worried about food poisoning with the heat but everything was fine').hits, []);
  assert.deepEqual(findSafety("If the chicken was raw I'd complain, but it was perfect").hits, []);
  assert.deepEqual(findSafety('Kalau ada lipas memang tak datang lagi').hits, []);
  assert.deepEqual(findSafety('Love this place but my chicken was a bit pink inside today').hits, ['pink inside']);
  const d = decide({ id: 'w', rating: 4, comment: 'Worried about food poisoning with the heat but everything was fine' }, { categories: [], sentiment: 'negative' });
  assert.equal(d.severity, null);
  assert.ok(needsJudgment({ rating: 4, comment: 'x' }, null, d).includes('safety words'));
});

test('happy 4★+ reviews never become critical from a word alone (the AI checks them instead)', () => {
  const happy = (comment, rating = 5) => decide({ id: 'h', rating, comment }, { categories: [], sentiment: 'positive' });
  for (const c of ['Raw honesty: best pizza in town', 'my kid has a nut allergy and staff were careful', 'Not raw at all, perfect']) {
    const d = happy(c);
    assert.equal(d.severity, null, c);
    assert.ok(needsJudgment({ comment: c, rating: 5 }, null, d).includes('safety words'), c);
  }
  // unhappy review with the same word: critical straight away
  assert.equal(decide({ id: 'u', rating: 2, comment: 'Chicken was raw inside' }, { categories: [], sentiment: 'negative' }).severity, 'critical');
});

test('needsJudgment: easy reviews skip the AI, hard ones go to it', () => {
  const j = (rating, comment, model) => needsJudgment({ rating, comment }, model, decide({ id: 'n', rating, comment }, model));
  const conf = { scores: { FOOD_QUALITY: 0.9 }, sentiment_scores: { positive: 0.95 } };
  assert.deepEqual(j(5, 'Sedap, fast delivery', { categories: ['FOOD_QUALITY'], sentiment: 'positive', ...conf }), []);
  assert.deepEqual(j(4, '', null), []); // no text
  assert.deepEqual(j(1, 'late again', { categories: ['DELIVERY'], sentiment: 'negative', ...conf }), ['low rating']);
  assert.deepEqual(j(5, 'worst pizza', { categories: ['FOOD_QUALITY'], sentiment: 'negative', ...conf }), ['high rating, negative text', 'check warning']);
  // sarcasm SetFit reads as positive: complaint words / eye-roll emoji send it to the AI
  assert.deepEqual(j(3, 'Thanks for the burnt pizza, really made my day', { categories: ['FOOD_QUALITY'], sentiment: 'positive', ...conf }), ['mixed / sarcasm', 'middle rating']);
  assert.deepEqual(j(null, 'Best soggy crust ever 😂', { categories: ['FOOD_QUALITY'], sentiment: 'positive', ...conf }), ['mixed / sarcasm']);
  assert.deepEqual(j(5, 'Love it 😂 so good', { categories: ['FOOD_QUALITY'], sentiment: 'positive', ...conf }), []);
  // what the 241-review set showed slipping through
  assert.ok(j(3, 'Kitchen staff not wearing gloves or hair nets', { categories: ['SERVICE'], sentiment: 'negative', ...conf }).includes('negative, no alert yet'));
  assert.ok(j(3, "Thanks for the 'extra cheese', I could count the pieces", { categories: ['FOOD_QUALITY'], sentiment: 'positive', ...conf }).includes('middle rating'));
  assert.ok(j(null, 'Portion smaller than before', { categories: ['PRICE'], sentiment: 'neutral', ...conf }).includes('no rating'));
  assert.ok(j(5, 'Love this place but please check the toilets', { categories: ['CLEANLINESS'], sentiment: 'positive', ...conf }).includes('positive with a "but"'));
  assert.deepEqual(j(1, 'best pizza ever', { categories: ['FOOD_QUALITY'], sentiment: 'positive', ...conf }), ['low rating', 'low rating, positive text']);
  assert.deepEqual(j(3, 'Great, 2 hours late and cold 👍', { categories: ['DELIVERY'], sentiment: 'positive', ...conf }), ['mixed / sarcasm', 'middle rating']);
  assert.deepEqual(j(3, 'hmm ok', { categories: ['OTHER'], sentiment: 'neutral', scores: { OTHER: 0.4 }, sentiment_scores: { neutral: 0.5 } }).sort(), ['low confidence', 'middle rating']);
});

test('decideFromAi: AI reading decides (negation, misclick, sarcasm, spam)', () => {
  const r = (rating, comment) => ({ id: 'x', rating, comment });
  const ai = (o) => ({ categories: [], complaint_categories: [], sentiment: 'neutral', food_safety: false, spam: false, summary: 's', ...o });
  const fast = (rev, s = 'negative') => decide(rev, { categories: [], sentiment: s });

  const notRaw = r(5, 'not raw at all');
  assert.equal(decideFromAi(notRaw, ai({ sentiment: 'positive' }), fast(notRaw, 'positive')).severity, null);
  const hair = r(4, 'found a hair, otherwise nice');
  const d = decideFromAi(hair, ai({ sentiment: 'negative', food_safety: true, complaint_categories: ['FOOD_QUALITY'] }), fast(hair));
  assert.equal(d.severity, 'critical');
  assert.deepEqual(d.route, ['outlet', 'cs', 'ops']);
  assert.match(d.row.summary_reason, /food-safety words: a hair .*AI checked/);
  // 1★ full of praise = misclick: no low-rating alert, a quiet CS item instead (ask the customer to fix the stars)
  const mc = decideFromAi(r(1, 'best pizza ever'), ai({ sentiment: 'positive' }), fast(r(1, 'x'), 'positive'));
  assert.equal(mc.severity, 'misclick');
  assert.deepEqual(mc.route, ['cs']);
  assert.match(mc.row.summary_reason, /rating looks like a mistake · → CS/);
  // 5★ praise is not a misclick; 1★ praise with a real complaint is a normal low-rating alert
  assert.equal(decideFromAi(r(5, 'best pizza ever'), ai({ sentiment: 'positive' }), fast(r(5, 'x'), 'positive')).severity, null);
  // sarcasm read as negative food complaint -> warning
  assert.equal(decideFromAi(r(3, 'Great, soggy again 👍'), ai({ sentiment: 'negative', complaint_categories: ['FOOD_QUALITY'] }), fast(r(3, 'x'))).severity, 'warning');
  // cleanliness complaint in an otherwise happy review still warns; a minor food gripe in a happy review doesn't
  assert.equal(decideFromAi(r(4, 'Food great, but the floor was filthy'), ai({ sentiment: 'neutral', complaint_categories: ['CLEANLINESS'] }), fast(r(4, 'x'), 'positive')).severity, 'warning');
  assert.equal(decideFromAi(r(4, 'Good value, pizza a bit dry'), ai({ sentiment: 'positive', complaint_categories: ['FOOD_QUALITY'] }), fast(r(4, 'x'), 'positive')).severity, null);
  // 1★ with nothing to follow up (wrong shop) -> no alert; 2★ neutral with a real complaint -> high
  assert.equal(decideFromAi(r(1, 'Sorry wrong shop, meant the laundry'), ai({ sentiment: 'neutral' }), fast(r(1, 'x'))).severity, null);
  assert.equal(decideFromAi(r(2, 'ok la, a bit late'), ai({ sentiment: 'neutral', complaint_categories: ['DELIVERY'] }), fast(r(2, 'x'))).severity, 'high');
  // mild food gripe on a neutral review -> no alert (4★ and 3★ alike); a negative one -> warning
  assert.equal(decideFromAi(r(4, 'Cheese could be more but ok'), ai({ sentiment: 'neutral', complaint_categories: ['FOOD_QUALITY'] }), fast(r(4, 'x'), 'neutral')).severity, null);
  assert.equal(decideFromAi(r(3, 'Bit salty this time'), ai({ sentiment: 'neutral', complaint_categories: ['FOOD_QUALITY'] }), fast(r(3, 'x'), 'neutral')).severity, null);
  assert.equal(decideFromAi(r(3, 'Bit salty this time'), ai({ sentiment: 'negative', complaint_categories: ['FOOD_QUALITY'] }), fast(r(3, 'x'), 'neutral')).severity, 'warning');
  // spam: never a real alert. 3★ or less -> quiet CS item to report it to the platform; 4-5★ spam -> nothing
  const sp = decideFromAi(r(1, 'buy crypto'), ai({ sentiment: 'negative', spam: true }), fast(r(1, 'x')));
  assert.equal(sp.severity, 'spam');
  assert.deepEqual(sp.route, ['cs']);
  assert.equal(sp.row.requires_alert, false);
  assert.equal(decideFromAi(r(5, 'follow my page'), ai({ sentiment: 'neutral', spam: true }), fast(r(5, 'x'))).severity, null);
  assert.equal(mc.row.requires_alert, false); // misclick is a quiet CS item too
});

test('parseJudgeReply: cleans categories, drops answers without a valid sentiment; prompt has id + rating', () => {
  const m = parseJudgeReply('```json\n{"reviews":[{"id":"a","categories":["food_quality","BOGUS"],"complaint_categories":["FOOD_QUALITY"],"sentiment":"Negative","food_safety":"true","summary":"Hair in pizza"},{"id":"b","sentiment":"mixed"}]}\n```');
  assert.deepEqual([...m.keys()], ['a']);
  assert.deepEqual(m.get('a').categories, ['FOOD_QUALITY']);
  assert.equal(m.get('a').food_safety, true);
  assert.equal(m.get('a').sentiment, 'negative');
  assert.match(judgePrompt([{ id: 'r9', rating: 2, platform: 'grab', comment: 'cold' }]), /### id: r9 \| 2 stars \| Grab\ncold/);
});

// ---------------- pipeline with fake Supabase + Modal + queue ----------------
function world({ reviews, ai = null, monitored = ['o1', 'o2'] }) {
  const s = { cls: [], alerts: [], queue: [], judgeCalls: 0, setfitCalls: 0 };
  const env = {
    SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'svc', SETFIT_API_URL: 'https://modal.test/predict', SETFIT_API_KEY: 'k',
    MODAL_LLM_URL: 'https://llm.test', MODAL_LLM_KEY: 'key', MODAL_LLM_MODEL: 'qwen', LLM_WAIT_SCALE: 0,
    AI_FS_CHECK: '0', // 15/10: these tests count requests; the food-safety question has its own tests (workers-ai.test.mjs)
    REVIEW_QUEUE: { sendBatch: async (msgs) => s.queue.push(...msgs.map((m) => m.body)) },
  };
  const reply = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
  const one = (id) => reviews.find((r) => r.id === id);
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    const q = decodeURIComponent(u.search);
    if (u.host === 'llm.test') {
      if (u.pathname === '/v1/models') return reply({ data: [{ id: 'qwen' }] });
      s.judgeCalls++;
      if (!ai) return reply({ error: 'down' }, 503);
      const ids = [...body.messages[1].content.matchAll(/### id: (\S+)/g)].map((m) => m[1]);
      return reply({ choices: [{ message: { content: JSON.stringify({ reviews: ids.map((id) => ({ id, ...ai(one(id)) })) }) } }] });
    }
    if (u.host === 'modal.test') {
      s.setfitCalls++;
      return reply({ results: body.texts.map((t) => ({
        categories: ['FOOD_QUALITY'], sentiment: /sedap|great|best|perfect/i.test(t) ? 'positive' : 'negative',
        scores: { FOOD_QUALITY: 0.9 }, sentiment_scores: { positive: 0.9, negative: 0.1 },
      })) });
    }
    const table = u.pathname.split('/').pop();
    const m = init.method || 'GET';
    if (m === 'GET' && table === 'outlets') return reply(monitored.map((outlet_id) => ({ outlet_id })));
    if (m === 'GET' && table === 'reviews' && q.includes('review_classifications=is.null')) {
      const done = new Set(s.cls.map((c) => c.review_id));
      return reply(reviews.filter((r) => !done.has(r.id)).slice(0, Number(u.searchParams.get('limit'))));
    }
    if (m === 'GET' && table === 'reviews' && (q.includes('id=in.(') || /[?&]id=eq\./.test(q))) {
      const ids = q.includes('id=in.(') ? q.match(/id=in\.\(([^)]*)\)/)[1].split(',') : [q.match(/id=eq\.([^&]+)/)[1]];
      return reply(reviews.filter((r) => ids.includes(r.id)).map((r) => ({
        ...r, review_classifications: s.cls.filter((c) => c.review_id === r.id), review_alerts: s.alerts.filter((a) => a.review_id === r.id),
      })));
    }
    if (m === 'GET' && table === 'review_alerts' && q.includes('review_id=in.(')) {
      const ids = q.match(/review_id=in\.\(([^)]*)\)/)[1].split(',');
      return reply(s.alerts.filter((a) => ids.includes(a.review_id)).map((a) => ({ review_id: a.review_id })));
    }
    if (m === 'GET' && table === 'review_alerts') {
      const id = q.match(/id=eq\.([^&\s]+)/)[1];
      return reply(s.alerts.filter((a) => a.id === id).map((a) => ({ ...a, reviews: { ...one(a.review_id), review_classifications: s.cls.filter((c) => c.review_id === a.review_id) } })));
    }
    if (m === 'POST' && table === 'review_classifications') {
      if ((init.headers.Prefer || '').includes('ignore-duplicates')) {
        const fresh = body.filter((b) => !s.cls.some((c) => c.review_id === b.review_id));
        s.cls.push(...fresh);
        return reply(fresh, 201);
      }
      for (const b of body) Object.assign(s.cls.find((c) => c.review_id === b.review_id), b); // merge upsert
      return reply(body, 201);
    }
    if (m === 'POST' && table === 'review_alerts') {
      const rows = body.map((b) => ({ id: `al${s.alerts.length + 1}-${b.review_id}`, ops_notes: null, ...b }));
      s.alerts.push(...rows);
      return reply(rows, 201);
    }
    if (m === 'PATCH') {
      const list = table === 'review_alerts' ? s.alerts : s.cls;
      const eq = q.match(/id=eq\.([^&\s]+)/);
      const inn = q.match(/review_id=in\.\(([^)]*)\)/);
      const notStatus = q.match(/status=neq\.(\w+)/);
      const onlyStatus = q.match(/status=eq\.(\w+)/);
      for (const row of list) if ((!notStatus || row.status === undefined || row.status !== notStatus[1]) && (!onlyStatus || row.status === onlyStatus[1]) && (eq && row.id === eq[1]) || (inn && inn[1].split(',').includes(row.review_id))) Object.assign(row, body);
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected ${m} ${url}`);
  };
  return { env, s };
}

// Run every queued message through the consumer, like Cloudflare would (attempts counted, retries re-queued)
async function drain(env, s, { maxRounds = 10 } = {}) {
  const attempts = new Map();
  for (let round = 0; round < maxRounds && s.queue.length; round++) {
    const bodies = s.queue.splice(0, 10);
    const messages = bodies.map((body) => {
      const key = JSON.stringify(body);
      attempts.set(key, (attempts.get(key) || 0) + 1);
      return { body, attempts: attempts.get(key), ack() { this.done = 'ack'; }, retry() { this.done = 'retry'; } };
    });
    await handleQueue({ messages }, env);
    for (const msg of messages) {
      assert.ok(msg.done, `message ${JSON.stringify(msg.body)} neither acked nor retried`);
      if (msg.done === 'retry') s.queue.push(msg.body);
    }
  }
}

const R = (id, rating, comment, outlet_id = 'o1') => ({ id, outlet_id, platform: 'grab', rating, comment, review_created_at: '2026-10-13T05:00:00Z' });

test('busy batch: every alert row is made in one go (the 29/9 bug: 17 needed, 6 made)', async () => {
  const many = Array.from({ length: 50 }, (_, i) => R(`b${i}`, i % 3 === 0 ? 1 : 5, i % 3 === 0 ? 'late and cold' : 'sedap'));
  const { env, s } = world({ reviews: many, ai: null });
  env.REVIEW_QUEUE = { sendBatch: async (msgs) => s.queue.push(...msgs.map((m) => m.body)) };
  delete env.MODAL_LLM_KEY; // AI off: alert straight away
  const r = await classifyPending(withBudget(env));
  assert.equal(r.classified, 50);
  assert.equal(s.alerts.length, 17);
  assert.equal(s.queue.filter((q) => q.type === 'push').length, 17);
});

test('queue flow: food safety + hard reviews wait for the AI, then alerts are made from its reading', async () => {
  const reviews = [
    R('r1', 1, 'Ayam mentah dalam pizza, anak sakit perut'), // clear: alert now + AI check
    R('r2', 2, 'Pizza ok la, a bit late'), // low rating: waits for AI
    R('r3', 5, 'Sedap gila, best pizza'), // easy: no AI
    R('r4', 2, 'Burnt crust, the chicken was raw', 'o9'), // franchise / not monitored: no alert, no AI
  ];
  const { env, s } = world({
    reviews,
    ai: (r) => r.id === 'r1'
      ? { categories: ['FOOD_QUALITY'], complaint_categories: ['FOOD_QUALITY'], sentiment: 'negative', food_safety: true, food_safety_evidence: 'ayam mentah', summary: 'Raw chicken; child got a stomach ache.' }
      : { categories: ['DELIVERY'], complaint_categories: ['DELIVERY'], sentiment: 'neutral', food_safety: false, summary: 'Pizza was fine but a bit late.' },
  });
  const r = await classifyPending(withBudget(env));
  assert.deepEqual(r, { classified: 4, alerts: 0, pushed: 0, ai: 2 }); // food safety waits for the AI too (with a deadline)
  assert.deepEqual(s.alerts, []);
  assert.deepEqual(s.queue.map((q) => q.type).sort(), ['deadline', 'llm', 'llm']);
  assert.equal(s.queue.find((q) => q.type === 'deadline').review_id, 'r1');
  assert.equal(s.cls.find((c) => c.review_id === 'r4').llm_status, null);

  await drain(env, s);
  const c = Object.fromEntries(s.cls.map((x) => [x.review_id, x]));
  assert.equal(c.r1.source, 'llm');
  assert.equal(c.r1.llm_status, 'done');
  assert.equal(c.r1.llm_detail.summary, 'Raw chicken; child got a stomach ache.');
  assert.equal(c.r3.source, 'setfit');
  // r2: 2★ but the AI reads it as neutral -> still a low-rating alert (rating <= 2, not praise), made after the AI
  assert.deepEqual(s.alerts.map((a) => [a.review_id, a.severity]), [['r1', 'critical'], ['r2', 'high']]);
  assert.equal(s.judgeCalls, 2); // one request per review (no answers mixed up between reviews)
  assert.equal(s.queue.length, 0);
});

test('false alarm (joke about hair): the AI answers before the deadline -> no alert ever goes out', async () => {
  const { env, s } = world({
    reviews: [R('f1', 3, 'The pizza had a hair in my opinion of crust, kidding, it was great but late')],
    ai: () => ({ categories: ['DELIVERY'], complaint_categories: ['DELIVERY'], sentiment: 'neutral', food_safety: false, summary: 'Joke about hair; pizza great but late.' }),
  });
  await classifyPending(withBudget(env));
  assert.equal(s.alerts.length, 0);
  await drain(env, s); // llm answers first, then the deadline finds it done
  assert.equal(s.alerts.length, 0);
  assert.equal(s.cls[0].llm_status, 'done');
});

test('AI down: retried, then falls back to the SetFit decision so the alert is never lost', async () => {
  const { env, s } = world({ reviews: [R('d1', 1, 'Late and cold')], ai: null });
  await classifyPending(withBudget(env));
  assert.equal(s.alerts.length, 0); // waits for the AI
  await drain(env, s);
  assert.equal(s.cls[0].llm_status, 'failed');
  assert.deepEqual(s.alerts.map((a) => [a.review_id, a.severity]), [['d1', 'high']]);
  assert.equal(s.judgeCalls, 3); // AI_ATTEMPTS
});

test('request budget: the webhook stops before the limit and hands the rest to the queue', async () => {
  const many = Array.from({ length: 200 }, (_, i) => R(`x${i}`, 5, `sedap ${i}`));
  const { env, s } = world({ reviews: many });
  const r = await classifyPending(withBudget(env, 9)); // 1 outlets + 4 per batch -> 2 batches fit
  assert.equal(r.more, true);
  assert.equal(r.classified, 100);
  assert.deepEqual(s.queue, [{ type: 'classify' }]);
  await drain(env, s, { maxRounds: 20 });
  assert.equal(s.cls.length, 200);
  assert.throws(() => { const e = withBudget(env, 0); e.__fetch('https://x'); }, BudgetError);
});

test('Chinese food-safety words (no spaces) + their negation; Malay short forms', () => {
  assert.deepEqual(findSafety('披萨里有头发，太恶心了').hits, ['头发']);
  assert.deepEqual(findSafety('没有头发，很干净').hits, []);
  assert.deepEqual(findSafety('吃完拉肚子').hits, ['拉肚子']);
  assert.deepEqual(findSafety('mcm tk masak je doh ayam dia').hits, ['tk masak']);
  assert.deepEqual(findSafety('There was a metal staple in my slice').hits, ['staple']);
});

test('AI down on a happy review with a real safety word -> still alerted (critical) from the fallback', async () => {
  const { env, s } = world({ reviews: [R('h1', 4, 'Love the pizza but found a hair this time')], ai: null });
  // fake SetFit: no "sedap/great/best" -> negative; force positive to test the happy-review path
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://modal.test')) {
      return new Response(JSON.stringify({ results: [{ categories: ['FOOD_QUALITY'], sentiment: 'positive', scores: { FOOD_QUALITY: 0.9 }, sentiment_scores: { positive: 0.9 } }] }));
    }
    return realFetch(url, init);
  };
  await classifyPending(withBudget(env));
  assert.equal(s.alerts.length, 0); // happy review: not pushed early, waits for the AI
  await drain(env, s);
  assert.deepEqual(s.alerts.map((a) => [a.review_id, a.severity]), [['h1', 'critical']]);
});

test('deadline: AI asleep/down -> food-safety alert goes out from the rules; the AI adds its reading later', async () => {
  const { env, s } = world({ reviews: [R('k1', 1, 'Chicken was raw inside, disgusting')], ai: null });
  await classifyPending(withBudget(env));
  assert.equal(s.alerts.length, 0);
  // the deadline message arrives while the AI still hasn't answered
  const deadline = s.queue.splice(s.queue.findIndex((q) => q.type === 'deadline'), 1)[0];
  const msg = { body: deadline, attempts: 1, ack() { this.done = 'ack'; }, retry() { this.done = 'retry'; } };
  await handleQueue({ messages: [msg] }, env);
  assert.equal(msg.done, 'ack');
  assert.deepEqual(s.alerts.map((a) => [a.review_id, a.severity]), [['k1', 'critical']]);
  assert.match(s.alerts[0].ops_notes, /AI check didn't answer within 4 min/);
  assert.ok(s.queue.some((q) => q.type === 'push'));
  // the AI comes back later and confirms: no second alert
});

test('non-food context and wider negation: "voucher expired", "tandas busuk", "tak ada bau basi", "not a single hair in sight"', () => {
  assert.deepEqual(findSafety('Voucher expired even though app says valid').hits, []);
  assert.deepEqual(findSafety('Pizza sedap tapi tandas busuk').hits, []);
  assert.deepEqual(findSafety('Tak ada bau basi langsung, semua fresh').hits, []);
  assert.deepEqual(findSafety('Not a single hair in sight, they wear hairnets').hits, []);
  assert.deepEqual(findSafety('Cheese was expired, smelled sour').hits, ['expired']);
  assert.deepEqual(findSafety('Ayam busuk, bau teruk').hits, ['busuk']);
});

// ---------------- model mode (no keyword lists) ----------------
import { decideModel, needsJudgmentModel, classifier } from '../worker/rules.js';
test('model mode: SetFit FOOD_SAFETY score decides food safety; LLM asked when unsure / low stars', () => {
  const m = (fs, sentiment = 'negative', extra = {}) => ({ categories: ['FOOD_QUALITY'], sentiment, scores: { FOOD_QUALITY: 0.9, FOOD_SAFETY: fs }, sentiment_scores: { [sentiment]: 0.9 }, ...extra });
  assert.equal(decideModel({ id: 1, rating: 1, comment: 'hair in pizza' }, m(0.92)).severity, 'critical');
  assert.equal(decideModel({ id: 2, rating: 5, comment: 'not raw at all' }, m(0.05, 'positive')).severity, null);
  assert.equal(decideModel({ id: 3, rating: 2, comment: 'cold and late' }, m(0.02)).severity, 'high');
  const easy = { id: 4, rating: 5, comment: 'sedap!' };
  assert.deepEqual(needsJudgmentModel(easy, m(0.01, 'positive'), decideModel(easy, m(0.01, 'positive'))), ['AI reads every review']);
  assert.deepEqual(needsJudgmentModel({ id: 8, rating: 4, comment: '' }), []); // no text: nothing to read
  const maybe = { id: 5, rating: 5, comment: 'love it but found something in the pizza' };
  assert.deepEqual(needsJudgmentModel(maybe, m(0.3, 'positive'), decideModel(maybe, m(0.3, 'positive'))), ['AI reads every review']);
  // 5★ but SetFit not sure / reads it as negative -> LLM ("Chicken was raw, please check")
  const raw = { id: 6, rating: 5, comment: 'Chicken was raw, please check' };
  const unsure = { ...m(0.05, 'positive'), sentiment_scores: { positive: 0.6, negative: 0.4 } };
  assert.deepEqual(needsJudgmentModel(raw, unsure, decideModel(raw, unsure)), ['AI reads every review']);
  // 3★ always goes to the LLM
  const mid = { id: 7, rating: 3, comment: 'ok la' };
  assert.deepEqual(needsJudgmentModel(mid, m(0.01, 'positive'), decideModel(mid, m(0.01, 'positive'))), ['AI reads every review']);
  assert.equal(classifier('model').decide, decideModel);
  assert.notEqual(classifier(undefined).decide, decideModel); // default stays 'rules' until the switch
});

// ---------------- hybrid gate (model mode default) ----------------
import { needsJudgmentHybrid } from '../worker/rules.js';
test('hybrid: SetFit alone decides short, sure, happy 4-5★ reviews; everything else goes to the LLM', () => {
  const m = (sentiment, sure, fs = 0.01) => ({ categories: ['FOOD_QUALITY'], sentiment, scores: { FOOD_QUALITY: 0.9, FOOD_SAFETY: fs }, sentiment_scores: { [sentiment]: sure } });
  const j = (rating, comment, model) => needsJudgmentHybrid({ rating, comment }, model, decideModel({ id: 1, rating, comment }, model));
  assert.deepEqual(j(5, 'Sedap! Fast delivery 🔥', m('positive', 0.95)), []); // SetFit alone
  assert.deepEqual(j(4, '好吃，服务好', m('positive', 0.9)), []);
  assert.deepEqual(j(5, '', m('positive', 0.9)), []); // stars only
  assert.deepEqual(j(5, 'Chicken was raw, please check', m('positive', 0.6)), ['SetFit not sure']);
  assert.deepEqual(j(5, 'Love it, found a hair', m('positive', 0.9, 0.55)), ['SetFit: possible food safety']);
  assert.deepEqual(j(5, 'Love the cheese crust', m('positive', 0.95, 0.4)), []); // 16/10 (v4, ask at 0.5): food praise ~0.3-0.4 skips the AI
  // 16/10: mixed / complaint words send a happy review to the AI (the fly scored only 0.29 food safety)
  assert.deepEqual(j(5, 'Pizza great as always. Small fly in my drink though', m('positive', 1, 0.29)), ['mixed review (but / though / tapi …)']);
  assert.deepEqual(j(5, 'Pizza dry and tasteless, very disappointed', m('positive', 1, 0.29)), ['complaint word']);
  assert.deepEqual(j(5, 'Sedap tapi lambat', m('positive', 0.95)), ['mixed review (but / though / tapi …)', 'complaint word']);
  // 16/10: very short 3★ that SetFit is sure is neutral: SetFit alone; otherwise the AI
  assert.deepEqual(j(3, 'Biasa je', m('neutral', 0.95)), []);
  assert.deepEqual(j(3, 'Normal', m('neutral', 0.85)), ['3★ or lower / no rating', 'SetFit: not positive']);
  assert.deepEqual(j(3, '2/10 would not recommend', m('neutral', 1, 0)), ['3★ or lower / no rating', 'SetFit: not positive']);
  assert.deepEqual(j(3, 'Ok but pricey', m('neutral', 0.95)), ['3★ or lower / no rating', 'SetFit: not positive', 'mixed review (but / though / tapi …)']);
  assert.deepEqual(j(4, 'Kids loved the pizza and the staff were very friendly to them. The only problem was the toilet: no soap, no tissue and a strong smell.', m('positive', 0.95)), ['long review']);
  assert.deepEqual(j(3, 'ok', m('positive', 0.9)), ['3★ or lower / no rating']);
  assert.deepEqual(j(5, 'worst pizza', m('negative', 0.9)), ['SetFit: not positive']);
  // 19/10: short neutral 4-5★ that SetFit is sure about: SetFit alone; unsure / complaint / mixed: the AI
  assert.deepEqual(j(4, 'Would order again', m('neutral', 0.9)), []);
  assert.deepEqual(j(5, 'Love the pepperoni', m('neutral', 0.85)), []);
  assert.deepEqual(j(4, 'Liked it', m('neutral', 0.6)), ['SetFit: not positive', 'SetFit not sure']);
  assert.deepEqual(j(4, 'Ok but pizza cold', m('neutral', 0.95)), ['SetFit: not positive', 'mixed review (but / though / tapi …)', 'complaint word']);
  assert.deepEqual(j(4, 'Liked it, found a hair', m('neutral', 0.95, 0.6)), ['SetFit: not positive', 'SetFit: possible food safety']);
  assert.equal(classifier('model').needsJudgment, needsJudgmentHybrid); // default gate
  assert.equal(classifier('model', 'all').needsJudgment, needsJudgmentModel);
});

// ---------------- Menu review (16/10) ----------------
test('Menu review: only food/recipe complaints — never food safety, never price or billing', () => {
  const r = (rating, comment) => ({ id: 'x', rating, comment });
  const ai = (o) => ({ categories: [], complaint_categories: [], sentiment: 'negative', food_safety: false, spam: false, summary: 's', ...o });
  const fast = (rev) => decide(rev, { categories: [], sentiment: 'negative' });
  const why = (rev, o) => decideFromAi(rev, ai(o), fast(rev)).row.summary_reason;
  assert.match(why(r(3, 'Bit salty this time'), { categories: ['FOOD_QUALITY'], complaint_categories: ['FOOD_QUALITY'] }), /Menu review/);
  // 19/10: recipe_issue decides when the AI gives it
  assert.match(why(r(3, 'Bit salty this time'), { categories: ['FOOD_QUALITY'], complaint_categories: ['FOOD_QUALITY'], recipe_issue: true }), /Menu review/);
  assert.doesNotMatch(why(r(1, 'Waited 2 hours, pizza cold'), { categories: ['DELIVERY', 'FOOD_QUALITY'], complaint_categories: ['DELIVERY', 'FOOD_QUALITY'], recipe_issue: false }), /Menu review/);
  assert.doesNotMatch(why(r(1, 'Ada lipas dalam kotak'), { categories: ['FOOD_QUALITY'], complaint_categories: ['FOOD_QUALITY'], food_safety: true, food_safety_evidence: 'lipas' }), /Menu review/);
  assert.doesNotMatch(why(r(1, 'Charged twice'), { categories: ['PRICE', 'SERVICE'], complaint_categories: ['PRICE'] }), /Menu review/);
  assert.doesNotMatch(why(r(2, 'Box crushed, pizza ruined'), { categories: ['DELIVERY'], complaint_categories: ['DELIVERY'] }), /Menu review/);
});

// ---------------- 26/10: an AI upgrade of an alert that already went out reaches the new people ----------------
import { addedGroups } from '../worker/queue.js';
test('addedGroups: only the groups the new severity adds; nothing on a downgrade', () => {
  assert.deepEqual(addedGroups('high', ['outlet', 'cs'], 'critical', ['outlet', 'cs', 'ops']), ['ops']);
  assert.deepEqual(addedGroups('fs_check', null, 'critical', null), ['outlet', 'ops']);
  assert.deepEqual(addedGroups('warning', [], 'high', null), ['cs']);
  assert.deepEqual(addedGroups('critical', null, 'high', ['outlet', 'cs']), []);
  assert.deepEqual(addedGroups('high', null, null, []), []);
});

function upgradeWorld(alert) {
  const w = world({
    reviews: [R('u1', 2, 'Late again and there was a hair baked into the cheese')],
    ai: () => ({ categories: ['FOOD_QUALITY'], complaint_categories: ['FOOD_QUALITY'], sentiment: 'negative', food_safety: true, food_safety_evidence: 'hair baked into the cheese', summary: 'Hair in the pizza.' }),
  });
  w.s.cls.push({ review_id: 'u1', categories: ['FOOD_QUALITY'], sentiment: 'negative', summary_reason: '2★ · negative', llm_status: 'pending', llm_detail: { fast_severity: 'high' } });
  w.s.alerts.push({ id: 'al1-u1', review_id: 'u1', outlet_id: 'o1', ops_notes: null, ...alert });
  w.sent = [];
  w.env.REVIEW_QUEUE = { sendBatch: async (msgs) => { w.sent.push(...msgs.map((m) => m.body)); w.s.queue.push(...msgs.map((m) => m.body)); } };
  w.s.queue.push({ type: 'llm', review_id: 'u1' });
  return w;
}

test('upgrade: a low-rating alert already sent to outlet + CS becomes food safety -> HOD is pushed, route widened', async () => {
  const { env, s, sent } = upgradeWorld({ status: 'sent', severity: 'high', route: ['outlet', 'cs'], sent_detail: { outlet: 1, cs: 1, ops: 0 } });
  await drain(env, s);
  const a = s.alerts[0];
  assert.equal(s.alerts.length, 1); // no second alert
  assert.equal(a.severity, 'critical');
  assert.deepEqual(a.route, ['outlet', 'cs', 'ops']);
  assert.deepEqual(sent, [{ type: 'push', alert_id: 'al1-u1', groups: ['ops'], severity: 'critical', from: 'high' }]);
  assert.deepEqual(a.sent_detail, { outlet: 1, cs: 1, ops: 0 }); // no VAPID key in tests: nobody reached, counts kept
  assert.equal(a.status, 'sent');
  assert.equal(s.queue.length, 0);
});

test('upgrade: first push not run yet -> no extra push (that push reads the widened route)', async () => {
  const { env, s, sent } = upgradeWorld({ status: 'pending', severity: 'high', route: ['outlet', 'cs'], sent_detail: null });
  await drain(env, s);
  assert.deepEqual(s.alerts[0].route, ['outlet', 'cs', 'ops']);
  assert.equal(sent.length, 1); // the upgrade message is queued, then skipped
  assert.equal(s.alerts[0].sent_detail, null);
  assert.equal(s.alerts[0].status, 'pending');
});

// ---------------- 5/11: bug sweep ----------------
test('AI answer: a resolved alert is left alone', async () => {
  const { env, s } = upgradeWorld({ status: 'resolved', severity: 'high', route: ['outlet', 'cs'], sent_detail: { outlet: 1, cs: 1, ops: 0 } });
  await drain(env, s);
  const a = s.alerts[0];
  assert.equal(a.severity, 'high');
  assert.equal(a.status, 'resolved');
  assert.equal(a.ops_notes, null);
});

test('AI finds nothing more on a Low-rating alert: it keeps its level (only a food-safety alert is downgraded)', async () => {
  const w = world({
    reviews: [R('u1', 3, 'Ok I guess')],
    ai: () => ({ categories: ['OTHER'], complaint_categories: [], sentiment: 'neutral', food_safety: false, summary: 'Neutral.' }),
  });
  w.s.cls.push({ review_id: 'u1', categories: [], sentiment: 'neutral', summary_reason: '', llm_status: 'pending', llm_detail: { fast_severity: 'high' } });
  w.s.alerts.push({ id: 'al1-u1', review_id: 'u1', outlet_id: 'o1', status: 'sent', severity: 'high', route: ['outlet', 'cs'], ops_notes: null });
  w.s.queue.push({ type: 'llm', review_id: 'u1' });
  await drain(w.env, w.s);
  assert.equal(w.s.alerts[0].severity, 'high');
  assert.match(w.s.alerts[0].ops_notes, /nothing more to flag/);
});

test('hybrid gate: no sentiment scores from the model = not sure, the AI reads it', () => {
  const rev = { id: 'x', rating: 5, comment: 'Great pizza' };
  const fast = decideModel(rev, { categories: [], sentiment: 'positive', scores: { FOOD_SAFETY: 0.1 } });
  assert.ok(needsJudgmentHybrid(rev, { scores: { FOOD_SAFETY: 0.1 } }, fast).includes('SetFit not sure'));
});

test('AI answer: no second alert when one was made meanwhile (deadline) for the same review', async () => {
  const w = world({
    reviews: [R('d1', 1, 'Terrible, cold and late')],
    ai: () => ({ categories: ['FOOD_QUALITY'], complaint_categories: ['FOOD_QUALITY'], sentiment: 'negative', food_safety: false, summary: 'Cold.' }),
  });
  w.s.cls.push({ review_id: 'd1', categories: [], sentiment: 'negative', summary_reason: '', llm_status: 'pending', llm_detail: { fast_severity: 'high' } });
  w.s.queue.push({ type: 'llm', review_id: 'd1' });
  // the rows are read first; an alert appears before the AI answer is saved
  const realFetch = globalThis.fetch;
  let injected = false;
  globalThis.fetch = async (url, init = {}) => {
    if (!injected && String(url).includes('llm.test') && String(url).includes('chat')) {
      injected = true;
      w.s.alerts.push({ id: 'dl1', review_id: 'd1', outlet_id: 'o1', status: 'pending', severity: 'high', route: ['outlet', 'cs'], ops_notes: null });
    }
    return realFetch(url, init);
  };
  await drain(w.env, w.s);
  assert.equal(w.s.alerts.filter((a) => a.review_id === 'd1').length, 1);
});
