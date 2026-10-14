// AI summary + suggested fix per outlet for the weekly trends (Modal shared endpoint, OpenAI-compatible).
//
// Settings (wrangler.jsonc vars + Worker secret):
//   MODAL_LLM_URL    endpoint base URL, e.g. https://mip-s--ep-review-watcher-llm-server.us-west.modal.direct
//   MODAL_LLM_MODEL  model name; empty = use the first model the endpoint lists (GET /v1/models)
//   MODAL_LLM_KEY    secret: Modal proxy token "wk-….ws-…"
//   LLM_DISABLE_THINKING  "1" = ask Qwen-style models to skip their thinking step (vLLM chat_template_kwargs)
//   LLM_BATCH        outlets per request (default 1 = one outlet per request)
//   LLM_CONCURRENCY  requests at the same time (default + max 6 = Workers connection limit). Dedicated: 1 outlet × 6 parallel is
//                    fastest (vLLM batches them on the GPU). Shared endpoint (rate-limited): 8 × 1.
//   The first request goes alone to wake a scaled-to-zero endpoint (cold start), then the rest in parallel.
//
// Only complaint text, rating, platform and categories are sent — never customer names.
// Anything that fails returns null for that outlet, and the caller keeps the fixed line.

import { net, left } from './net.js';

const MAX_REVIEWS = 15; // complaints per outlet sent to the model (keeps token use predictable)
const MAX_CHARS = 400; // per review comment
const TIMEOUT_MS = 5 * 60 * 1000; // covers a dedicated endpoint's cold start (model loading)
const RETRIES = 3; // per batch, on 429 / 5xx / timeout / unreadable reply
const WARMUP_MS = 8 * 60 * 1000; // a scaled-to-zero dedicated endpoint answers 503 until its GPU container is up
const WARMUP_POLL_MS = 30 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SYSTEM = [
  'You are an operations advisor for US Pizza, a pizza restaurant chain in Malaysia and Singapore.',
  'You get several outlets, each with its customer complaint reviews from one week. Reviews may be in English, Malay or Manglish.',
  'For EVERY outlet, write:',
  '- summary: one sentence in English (max 30 words) naming the main recurring problem(s) customers describe.',
  '- fix: 1-2 concrete actions the outlet manager can do this week (max 45 words), in English.',
  'Base each outlet only on its own reviews. Do not invent details, names or numbers. If the reviews are vague, say so briefly.',
  'Reply with ONLY a JSON object, no other text:',
  '{"outlets": [{"code": "<outlet code>", "summary": "...", "fix": "..."}]}',
].join('\n');

export const llmEnabled = (env) => Boolean(env.MODAL_LLM_URL && env.MODAL_LLM_KEY);

export const base = (env) => env.MODAL_LLM_URL.replace(/\/+$/, '').replace(/\/v1$/, '');
export const headers = (env) => ({ Authorization: `Bearer ${env.MODAL_LLM_KEY}`, 'Content-Type': 'application/json' });

export async function withTimeout(env, url, init, timeoutMs = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await net(env)(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

// Wake the endpoint and wait until a container is serving (503/502/504 = still starting).
// 401/403 = wrong token (stop now). Anything else (200, 404 …) = the server is answering.
// pollMs: 30 s by default (14/10, was 15 s) so a cold start costs at most ~16 of the run's 50 requests.
export async function warmUp(env, { maxMs = WARMUP_MS, pollMs = WARMUP_POLL_MS } = {}) {
  const scale = env.LLM_WAIT_SCALE ?? 1;
  const deadline = Date.now() + maxMs;
  let last = 'no answer';
  for (let i = 0; ; i++) {
    try {
      const res = await withTimeout(env, `${base(env)}/v1/models`, { headers: headers(env) }, 60 * 1000);
      if (res.status === 401 || res.status === 403) {
        const err = new Error(`endpoint refused the token (${res.status}) — check MODAL_LLM_KEY`);
        err.permanent = true;
        throw err;
      }
      if (![429, 502, 503, 504].includes(res.status)) return i; // ready
      last = `HTTP ${res.status}`;
    } catch (err) {
      if (err.permanent || err.budget) throw err;
      last = err.name === 'AbortError' ? 'timed out' : err.message;
    }
    if (Date.now() + pollMs * scale > deadline) break;
    await sleep(pollMs * scale);
  }
  throw new Error(`endpoint still not ready after ${maxMs / 60000} min (last: ${last}) — check the container logs in Modal`);
}

export async function modelName(env) {
  if (env.MODAL_LLM_MODEL) return env.MODAL_LLM_MODEL;
  const res = await withTimeout(env, `${base(env)}/v1/models`, { headers: headers(env) });
  if (!res.ok) throw new Error(`models ${res.status}`);
  const body = await res.json();
  const id = body?.data?.[0]?.id;
  if (!id) throw new Error('endpoint lists no models');
  return id;
}

// Pull the JSON object out of a reply (models sometimes wrap it in ``` or add text / thinking).
export function extractJson(text) {
  const t = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(t.slice(start, end + 1));
  } catch {
    return null;
  }
}
const cleanPair = (o) => {
  const summary = String(o?.summary || '').trim().slice(0, 300);
  const fix = String(o?.fix || '').trim().slice(0, 400);
  return summary && fix ? { summary, fix } : null;
};

// Single {summary, fix} (kept for tests / one-outlet replies)
export function parseReply(text) {
  return cleanPair(extractJson(text));
}

// Batch reply -> Map(code -> {summary, fix})
export function parseBatchReply(text) {
  const o = extractJson(text);
  const out = new Map();
  for (const x of Array.isArray(o?.outlets) ? o.outlets : []) {
    const pair = cleanPair(x);
    if (pair && x.code != null) out.set(String(x.code).trim(), pair);
  }
  return out;
}

export function buildPrompt(item) {
  return outletBlock(item);
}

function outletBlock(item) {
  const t = item.trend;
  const lines = item.complaints
    .slice(0, MAX_REVIEWS)
    .map((c, i) => `${i + 1}. ${c.rating ?? '-'}★ ${c.platform || ''} [${(c.categories || []).join(', ') || 'uncategorised'}]: ${String(c.comment || '(no comment)').replace(/\s+/g, ' ').slice(0, MAX_CHARS)}`);
  return [
    `### Outlet code: ${item.code} — ${item.name || ''}`.trim(),
    `Week: ${t.week_start_date} to ${t.week_end_date}`,
    `Reviews this week: ${t.total_reviews}, average rating: ${t.average_rating ?? 'n/a'}`,
    `Complaints by category: food quality ${t.food_quality_complaints}, service ${t.service_complaints}, delivery ${t.delivery_complaints}, cleanliness ${t.cleanliness_complaints}`,
    `Top complaint driver: ${t.top_complaint_driver || 'none'}`,
    '',
    'Complaint reviews:',
    ...lines,
  ].join('\n');
}

const batchPrompt = (items) =>
  `${items.length} outlet(s). Answer for every outlet code listed.\n\n` + items.map(outletBlock).join('\n\n');
const setting = (v, def, min, max) => Math.min(Math.max(Number(v) || def, min), max);

// One request for a batch of outlets -> Map(code -> {summary, fix}). Throws on HTTP errors.
async function askBatch(env, model, items) {
  const res = await withTimeout(env, `${base(env)}/v1/chat/completions`, {
    method: 'POST',
    headers: headers(env),
    body: JSON.stringify({
      model,
      temperature: 0.3,
      max_tokens: 2000 + items.length * 500, // room for models that "think" before the JSON
      ...(env.LLM_DISABLE_THINKING === '1' ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: batchPrompt(items) },
      ],
    }),
  });
  if (!res.ok) {
    const err = new Error(`chat ${res.status} ${(await res.text()).slice(0, 200)}`);
    err.status = res.status;
    err.retryAfter = Number(res.headers.get('retry-after')) || 0;
    err.permanent = [400, 401, 403, 404].includes(res.status);
    throw err;
  }
  const body = await res.json();
  const parsed = parseBatchReply(body?.choices?.[0]?.message?.content);
  if (parsed.size === 0 && body?.choices?.[0]?.finish_reason === 'length') throw new Error('reply cut off (max_tokens) before the JSON');
  return parsed;
}

// Retries: waits longer each time, and as long as Modal asks (Retry-After) on 429.
async function askBatchWithRetry(env, model, items) {
  const scale = env.LLM_WAIT_SCALE ?? 1; // tests set 0 to skip the waits
  let last;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    try {
      const got = await askBatch(env, model, items);
      if (got.size > 0) return got;
      last = new Error('reply was not valid JSON');
    } catch (err) {
      if (err.budget) throw err; // out of requests for this run: retrying now can't help
      last = err.name === 'AbortError' ? new Error('timed out') : err;
      if (err.permanent) break; // wrong token / model: retrying won't help
    }
    if (attempt < RETRIES) await sleep(scale * Math.max((last.retryAfter || 0) * 1000, [10000, 30000, 60000][attempt]));
  }
  throw last;
}

// items: [{ outlet_id, code, name, trend, complaints: [{ rating, platform, comment, categories }] }]
// -> Map(outlet_id -> { summary, fix })  (outlets that failed are simply missing)
//    out.error = short reason when some/all outlets fell back to the fixed line (shown after a manual rebuild)
export async function suggestFixes(env, items) {
  const out = new Map();
  out.error = null;
  if (items.length === 0) return out;
  if (!llmEnabled(env)) {
    out.error = !env.MODAL_LLM_URL ? 'MODAL_LLM_URL is not set' : 'MODAL_LLM_KEY secret is not set on the review-watcher Worker';
    return out;
  }
  // Wait for the GPU to be up before sending outlets (otherwise every request gets an instant 503)
  try {
    const polls = await warmUp(env);
    if (polls) console.log(`LLM endpoint ready after ~${polls * 30}s warm-up`);
  } catch (err) {
    console.error('LLM endpoint not ready, using fixed lines:', err.message);
    out.error = err.message;
    return out;
  }
  let model;
  try {
    model = await modelName(env);
  } catch (err) {
    console.error('LLM unavailable, using fixed lines:', err.message);
    out.error = `could not get the model name from the endpoint (${err.message}) — set MODAL_LLM_MODEL`;
    return out;
  }
  const failures = [];
  // Request budget (14/10, Workers Free = 50 per run): keep 2 for saving the trends, and put more outlets in each
  // request when there are many (max 3 per request: 15 reviews each must fit the model's 8k-token context).
  // Outlets that still don't fit keep the fixed line.
  const RESERVE = 2;
  if (env.__budget) env.__budget.limit -= RESERVE;
  try {
  const room = Math.max(1, left(env));
  const size = Math.min(Math.max(setting(env.LLM_BATCH, 1, 1, 10), Math.ceil(items.length / room)), Math.max(3, setting(env.LLM_BATCH, 1, 1, 10)));
  if (items.length > room * size) {
    failures.push(...items.slice(room * size).map(() => 'not enough requests left this run'));
    items = items.slice(0, room * size);
  }
  const parallel = setting(env.LLM_CONCURRENCY, 6, 1, 6); // Workers: max 6 simultaneous outgoing connections
  const batches = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));

  const run = async (batch) => {
    try {
      const got = await askBatchWithRetry(env, model, batch);
      for (const item of batch) {
        const r = got.get(String(item.code));
        if (r) out.set(item.outlet_id, r);
        else failures.push(`no answer for ${item.code}`);
      }
    } catch (err) {
      console.warn(`LLM batch ${batch.map((b) => b.code).join(',')} failed: ${err.message} — fixed lines kept`);
      failures.push(...batch.map(() => err.message));
    }
  };
  // 1) first batch alone: wakes the endpoint (cold start) without piling requests onto a loading model
  await run(batches[0]);
  // 2) the rest, `parallel` at a time
  const queue = batches.slice(1);
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, async () => {
    while (queue.length) await run(queue.shift());
  }));
  } finally {
    if (env.__budget) env.__budget.limit += RESERVE;
  }
  if (failures.length) out.error = `${failures.length} outlet(s) fell back (model ${model}): ${failures[0]}`;
  return out;
}
