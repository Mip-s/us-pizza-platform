// Quick check of the AI check's speed (14/10): one request with 10 test reviews, prints time, tokens written,
// tokens per second and whether Qwen "thought" before answering.
//   CMD:  set MODAL_LLM_KEY=...   then   node test/check_llm_speed.mjs
import { readFileSync } from 'node:fs';
import { JUDGE_SYSTEM, judgePrompt } from '../worker/judge.js';

const here = new URL('.', import.meta.url);
const wrangler = readFileSync(new URL('../wrangler.jsonc', here), 'utf8');
const v = (n) => process.env[n] || (wrangler.match(new RegExp(`"${n}"\\s*:\\s*"([^"]*)"`)) || [])[1] || '';
if (!process.env.MODAL_LLM_KEY) { console.error('Set MODAL_LLM_KEY first'); process.exit(1); }

const { cases } = JSON.parse(readFileSync(new URL('./review_cases.json', here), 'utf8'));
const reviews = cases.filter((c) => c.comment).slice(20, 30).map((c) => ({ id: c.id, rating: c.rating, comment: c.comment, platform: 'google' }));

async function run(label, extra) {
  const t0 = Date.now();
  const res = await fetch(`${v('MODAL_LLM_URL').replace(/\/+$/, '')}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.MODAL_LLM_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: v('MODAL_LLM_MODEL'), temperature: 0, max_tokens: 3100, ...extra,
      messages: [{ role: 'system', content: JUDGE_SYSTEM }, { role: 'user', content: judgePrompt(reviews) }],
    }),
  });
  const secs = (Date.now() - t0) / 1000;
  if (!res.ok) { console.log(`${label}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`); return; }
  const body = await res.json();
  const msg = body.choices?.[0]?.message || {};
  const content = String(msg.content || '');
  const thought = /<\/?think>/.test(content) || Boolean(msg.reasoning_content || msg.reasoning);
  const out = body.usage?.completion_tokens ?? 0;
  console.log(`${label}: ${secs.toFixed(1)} s · input ${body.usage?.prompt_tokens} tokens · wrote ${out} tokens · ${(out / secs).toFixed(1)} tokens/s · thinking: ${thought ? 'YES' : 'no'}`);
}

console.log(`10 reviews, one request each way (if the GPU is asleep the first one also waits for it to start)\n`);
await run('thinking OFF (what the Worker sends)', { chat_template_kwargs: { enable_thinking: false } });
await run('thinking default            ', {});
