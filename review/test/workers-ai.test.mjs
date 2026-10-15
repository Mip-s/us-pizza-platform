// 15/10: Workers AI provider (LLM_PROVIDER "workers-ai") — same judge / weekly-fix code, env.AI.run instead of Modal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeReviews, FS_SYSTEM } from '../worker/judge.js';
import { decideFromAi, classifier } from '../worker/rules.js';
import { suggestFixes, llmEnabled, provider, WORKERS_AI_DEFAULT_MODEL } from '../worker/llm.js';

const answer = (id, extra = {}) => ({
  id, categories: ['FOOD_QUALITY'], complaint_categories: [], sentiment: 'positive', food_safety: false,
  food_safety_evidence: '', sarcastic: false, spam: false, summary: 'Customer liked the pizza.', ...extra,
});
const fakeAi = (reply) => {
  const calls = [];
  return {
    calls,
    run: async (model, input) => {
      calls.push({ model, input });
      return reply(model, input);
    },
  };
};
const env = (AI, extra = {}) => ({ LLM_PROVIDER: 'workers-ai', LLM_DISABLE_THINKING: '1', AI_FS_CHECK: '0', LLM_WAIT_SCALE: 0, AI, ...extra });

test('provider: workers-ai only when asked; needs the AI binding', () => {
  assert.equal(provider({}), 'modal');
  assert.equal(provider({ LLM_PROVIDER: 'Workers-AI' }), 'workers-ai');
  assert.equal(llmEnabled({ LLM_PROVIDER: 'workers-ai' }), false);
  assert.equal(llmEnabled(env({ run() {} })), true);
});

test('judge: Workers AI reply with an empty <think> block is parsed; /no_think added; no Modal calls', async () => {
  const AI = fakeAi((_, input) => {
    const id = input.messages[1].content.match(/### id: (\S+)/)[1];
    return { choices: [{ message: { content: `<think>\n\n</think>\n\n${JSON.stringify({ reviews: [answer(id)] })}` }, finish_reason: 'stop' }] };
  });
  const out = await judgeReviews(env(AI), [
    { id: 'a1', rating: 5, comment: 'Sedap la', platform: 'grab' },
    { id: 'a2', rating: 4, comment: 'Good pizza', platform: 'google' },
  ]);
  assert.equal(out.size, 2);
  assert.equal(out.get('a1').sentiment, 'positive');
  assert.equal(out.model, WORKERS_AI_DEFAULT_MODEL);
  assert.equal(AI.calls.length, 2); // one review per request
  assert.ok(AI.calls.every((c) => c.model === WORKERS_AI_DEFAULT_MODEL && c.input.messages[1].content.endsWith('/no_think')));
  assert.ok(AI.calls.every((c) => !c.input.messages[0].content.includes('/no_think'))); // only the user turn
});

test('judge: older { response } output shape also works; WORKERS_AI_MODEL overrides the model', async () => {
  const AI = fakeAi(() => ({ response: JSON.stringify({ reviews: [answer('b1', { sentiment: 'negative' })] }) }));
  const out = await judgeReviews(env(AI, { WORKERS_AI_MODEL: '@cf/other/model' }), [{ id: 'b1', rating: 2, comment: 'Cold pizza', platform: 'grab' }]);
  assert.equal(out.get('b1').sentiment, 'negative');
  assert.equal(AI.calls[0].model, '@cf/other/model');
});

test('judge: daily neuron limit (4006) is a permanent failure -> queue falls back to SetFit right away', async () => {
  const AI = fakeAi(() => { throw new Error('4006: you have used up your daily free allocation of 10,000 neurons'); });
  await assert.rejects(judgeReviews(env(AI), [{ id: 'c1', rating: 1, comment: 'Hair in pizza', platform: 'grab' }]), (err) => err.permanent === true);
});

test('judge: a temporary Workers AI error is not permanent (queue retries)', async () => {
  const AI = fakeAi(() => { throw new Error('3040: Capacity temporarily exceeded'); });
  await assert.rejects(judgeReviews(env(AI), [{ id: 'd1', rating: 1, comment: 'Late', platform: 'grab' }]), (err) => !err.permanent);
});

test('weekly fixes: run on Workers AI without any Modal warm-up', async () => {
  const AI = fakeAi((_, input) => {
    const code = input.messages[1].content.match(/Outlet code: (\S+)/)[1];
    return { choices: [{ message: { content: JSON.stringify({ outlets: [{ code, summary: 'Pizza often cold.', fix: 'Check the heat bags.' }] }) } }] };
  });
  const trend = { week_start_date: '2026-10-05', week_end_date: '2026-10-11', total_reviews: 3, average_rating: 2.5,
    food_quality_complaints: 2, service_complaints: 0, delivery_complaints: 1, cleanliness_complaints: 0, top_complaint_driver: 'FOOD_QUALITY' };
  const items = ['081', '036'].map((code, i) => ({ outlet_id: i + 1, code, name: code, trend, complaints: [{ rating: 2, platform: 'grab', comment: 'Pizza cold', categories: ['FOOD_QUALITY'] }] }));
  const out = await suggestFixes(env(AI, { LLM_WAIT_SCALE: 0 }), items);
  assert.equal(out.error, null);
  assert.equal(out.size, 2);
  assert.equal(out.get(1).fix, 'Check the heat bags.');
});

test('judge: a reply that is not valid JSON is asked once more straight away', async () => {
  let n = 0;
  const AI = fakeAi(() => (++n === 1 ? { choices: [{ message: { content: 'Sure! Here is' } }] } : { choices: [{ message: { content: JSON.stringify({ reviews: [answer('e1')] }) } }] }));
  const out = await judgeReviews(env(AI), [{ id: 'e1', rating: 1, comment: 'Ayam tak masak lah', platform: 'grab' }]);
  assert.equal(out.has('e1'), true);
  assert.equal(AI.calls.length, 2);
});

// ---------- 15/10: focused food-safety question + "possible food safety" for CS ----------
const fsEnv = (AI) => env(AI, { AI_FS_CHECK: '1' });
const twoReads = (mainFs, focusedFs) => fakeAi((_, input) => {
  if (input.messages[0].content === FS_SYSTEM) {
    return { choices: [{ message: { content: `<think>bug = insect in food</think>${JSON.stringify({ food_safety: focusedFs, evidence: focusedFs ? 'bug in my salad' : '' })}` } }] };
  }
  const id = input.messages[1].content.match(/### id: (\S+)/)[1];
  return { choices: [{ message: { content: JSON.stringify({ reviews: [answer(id, { food_safety: mainFs, sentiment: 'neutral' })] }) } }] };
});

test('food-safety question: asked next to the full check, may think (no /no_think), and its answer decides', async () => {
  const AI = twoReads(false, true);
  const out = await judgeReviews(fsEnv(AI), [{ id: 'f1', rating: 5, comment: 'Found a bug in my salad', platform: 'grab' }]);
  const a = out.get('f1');
  assert.equal(a.food_safety, true);
  assert.equal(a.fs_main, false);
  assert.equal(a.fs_disagree, true);
  assert.equal(a.food_safety_evidence, 'bug in my salad');
  const fsCall = AI.calls.find((c) => c.input.messages[0].content === FS_SYSTEM);
  assert.ok(fsCall && !fsCall.input.messages[1].content.includes('/no_think'));
});

test('food-safety question failing never fails the run: the full check decides', async () => {
  const AI = fakeAi((_, input) => {
    if (input.messages[0].content === FS_SYSTEM) throw new Error('3040: Capacity temporarily exceeded');
    return { choices: [{ message: { content: JSON.stringify({ reviews: [answer('g1', { food_safety: true })] }) } }] };
  });
  const out = await judgeReviews(fsEnv(AI), [{ id: 'g1', rating: 1, comment: 'Hair in pizza', platform: 'grab' }]);
  assert.equal(out.get('g1').food_safety, true);
  assert.equal(out.get('g1').fs_disagree, undefined);
});

const R = (rating, comment) => ({ id: 'x', rating, comment, platform: 'grab' });
const fastOf = (r) => classifier('model').decide(r, { categories: ['FOOD_QUALITY'], sentiment: 'neutral', scores: {} });

test('decide: the two AI reads disagree and the focused one says no -> CS checks it (pushed, CS only)', () => {
  const r = R(4, 'Spaghetti swimming in oil');
  const d = decideFromAi(r, answer('x', { food_safety: false, fs_disagree: true, sentiment: 'neutral' }), fastOf(r));
  assert.equal(d.severity, 'fs_check');
  assert.deepEqual(d.route, ['cs']);
  assert.equal(d.row.requires_alert, true);
  assert.match(d.row.summary_reason, /possible food safety, please check \(the two AI reads disagree\)/);
});

test('decide: SetFit fairly sure + not a happy review -> CS checks; a happy review is left alone', () => {
  const r = R(5, 'Found a bug in my salad');
  const d = decideFromAi(r, answer('x', { food_safety: false, sentiment: 'neutral' }), fastOf(r), { setfitFs: 0.7 });
  assert.equal(d.severity, 'fs_check');
  const happy = R(5, 'They have an allergen chart, very helpful');
  assert.equal(decideFromAi(happy, answer('x', { food_safety: false, sentiment: 'positive' }), fastOf(happy), { setfitFs: 0.72 }).severity, null);
});

test('decide: a 1-2 star alert keeps its level (high) when food safety is only possible', () => {
  const r = R(1, 'Eat already whole night, confirm the chicken problem');
  const d = decideFromAi(r, answer('x', { food_safety: false, fs_disagree: true, sentiment: 'negative', complaint_categories: ['FOOD_QUALITY'] }), fastOf(r));
  assert.equal(d.severity, 'high');
  assert.ok(d.route.includes('cs') && d.route.includes('outlet'));
  assert.match(d.row.summary_reason, /possible food safety/);
});

test('decide: food safety confirmed -> critical as before', () => {
  const r = R(5, 'Found a bug in my salad');
  assert.equal(decideFromAi(r, answer('x', { food_safety: true, fs_disagree: true, sentiment: 'negative' }), fastOf(r)).severity, 'critical');
});

test('Workers AI: a dropped connection is retried right away (no 2-min queue wait)', async () => {
  let n = 0;
  const AI = fakeAi(() => {
    if (++n === 1) throw new Error('Network connection lost.');
    return { choices: [{ message: { content: JSON.stringify({ reviews: [answer('h1')] }) } }] };
  });
  const out = await judgeReviews(env(AI), [{ id: 'h1', rating: 4, comment: 'Good', platform: 'grab' }]);
  assert.equal(out.has('h1'), true);
  assert.equal(AI.calls.length, 2);
});

test('decide: AI reads disagree on a happy review -> no CS check', () => {
  const r = R(5, 'Chicken cooked through, very safe');
  assert.equal(decideFromAi(r, answer('x', { food_safety: false, fs_disagree: true, sentiment: 'positive' }), fastOf(r)).severity, null);
});

test('decide: 1-2 star "praise" that SetFit reads as negative (sarcasm) -> high, not misclick', () => {
  const r = R(1, 'Loved the extra crunchy charcoal crust');
  const negFast = classifier('model').decide(r, { categories: ['FOOD_QUALITY'], sentiment: 'negative', scores: {} });
  assert.equal(decideFromAi(r, answer('x', { sentiment: 'positive' }), negFast).severity, 'high');
  const posFast = classifier('model').decide(r, { categories: ['OTHER'], sentiment: 'positive', scores: {} });
  assert.equal(decideFromAi(R(1, 'Best pizza ever'), answer('x', { sentiment: 'positive' }), posFast).severity, 'misclick');
});

test('Workers AI daily limit (4006): the same request goes to the Modal app instead, then Modal for the rest of the run', async () => {
  const AI = fakeAi(() => { throw new Error('4006: you have used up your daily free allocation of 10,000 neurons'); });
  const modalCalls = [];
  const e = env(AI, {
    MODAL_LLM_URL: 'https://llm.test', MODAL_LLM_KEY: 'key', MODAL_LLM_MODEL: 'qwen-modal',
    __fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      modalCalls.push(body);
      const id = body.messages[1].content.match(/### id: (\S+)/)[1];
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reviews: [answer(id)] }) } }] }), { status: 200 });
    },
  });
  const out = await judgeReviews(e, [
    { id: 'm1', rating: 4, comment: 'Good', platform: 'grab' },
    { id: 'm2', rating: 5, comment: 'Sedap', platform: 'grab' },
  ]);
  assert.equal(out.size, 2);
  assert.equal(modalCalls.length, 2);
  assert.ok(modalCalls.every((b) => b.model === 'qwen-modal' && b.chat_template_kwargs?.enable_thinking === false));
  assert.ok(AI.calls.length <= 2); // stops asking Workers AI once it knows the limit is reached
});

test('Workers AI daily limit with no Modal configured (or LLM_FALLBACK none): permanent -> SetFit decides', async () => {
  const AI = fakeAi(() => { throw new Error('4006: daily free allocation used'); });
  await assert.rejects(judgeReviews(env(AI, { MODAL_LLM_URL: 'https://llm.test', MODAL_LLM_KEY: 'k', MODAL_LLM_MODEL: 'q', LLM_FALLBACK: 'none' }), [{ id: 'z1', rating: 1, comment: 'Bad', platform: 'grab' }]), (err) => err.permanent === true);
});

test('weekly fixes: TRENDS_LLM_PROVIDER "modal" sends them to Modal while reviews stay on Workers AI', async () => {
  const AI = fakeAi(() => { throw new Error('should not be called'); });
  const urls = [];
  const e = env(AI, {
    TRENDS_LLM_PROVIDER: 'modal', MODAL_LLM_URL: 'https://llm.test', MODAL_LLM_KEY: 'key', MODAL_LLM_MODEL: 'qwen-modal',
    __fetch: async (url, init) => {
      urls.push(url);
      if (url.endsWith('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'qwen-modal' }] }), { status: 200 });
      const body = JSON.parse(init.body);
      const code = body.messages[1].content.match(/Outlet code: (\S+)/)[1];
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ outlets: [{ code, summary: 'Cold pizza.', fix: 'Check bags.' }] }) } }] }), { status: 200 });
    },
  });
  const trend = { week_start_date: '2026-10-05', week_end_date: '2026-10-11', total_reviews: 2, average_rating: 2,
    food_quality_complaints: 2, service_complaints: 0, delivery_complaints: 0, cleanliness_complaints: 0, top_complaint_driver: 'FOOD_QUALITY' };
  const out = await suggestFixes(e, [{ outlet_id: 1, code: '081', name: 'KD', trend, complaints: [{ rating: 2, platform: 'grab', comment: 'Cold', categories: ['FOOD_QUALITY'] }] }]);
  assert.equal(out.error, null);
  assert.equal(out.get(1).fix, 'Check bags.');
  assert.equal(AI.calls.length, 0);
  assert.ok(urls.some((u) => u.endsWith('/v1/chat/completions')));
});
