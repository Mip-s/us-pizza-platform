// 15/10: Workers AI provider (LLM_PROVIDER "workers-ai") — same judge / weekly-fix code, env.AI.run instead of Modal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeReviews } from '../worker/judge.js';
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
const env = (AI, extra = {}) => ({ LLM_PROVIDER: 'workers-ai', LLM_DISABLE_THINKING: '1', AI, ...extra });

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
