// AI summary + suggested fix per outlet for the weekly trends (Modal shared endpoint, OpenAI-compatible).
//
// Settings (wrangler.jsonc vars + Worker secret):
//   MODAL_LLM_URL    endpoint base URL, e.g. https://mip-s--ep-review-watcher-llm-server.us-west.modal.direct
//   MODAL_LLM_MODEL  model name; empty = use the first model the endpoint lists (GET /v1/models)
//   MODAL_LLM_KEY    secret: Modal proxy token "wk-….ws-…"
//
// Only complaint text, rating, platform and categories are sent — never customer names.
// Anything that fails returns null for that outlet, and the caller keeps the fixed line.

const MAX_REVIEWS = 15; // most recent complaints per outlet (keeps token use predictable)
const MAX_CHARS = 400; // per review comment
const CONCURRENCY = 2; // shared endpoints can refuse bursts (429)
const TIMEOUT_MS = 90 * 1000;
const RETRIES = 2; // on 429 / 5xx / timeout / reply without JSON
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SYSTEM = [
  'You are an operations advisor for US Pizza, a pizza restaurant chain in Malaysia and Singapore.',
  'You get one outlet\'s customer complaint reviews from one week. Reviews may be in English, Malay or Manglish.',
  'Reply with ONLY a JSON object, no other text: {"summary": "...", "fix": "..."}',
  '- summary: one sentence in English (max 30 words) naming the main recurring problem(s) customers describe.',
  '- fix: 1-2 concrete actions the outlet manager can do this week (max 45 words), in English.',
  'Base both only on the reviews given. Do not invent details, names or numbers. If the reviews are vague, say so briefly.',
].join('\n');

export const llmEnabled = (env) => Boolean(env.MODAL_LLM_URL && env.MODAL_LLM_KEY);

const base = (env) => env.MODAL_LLM_URL.replace(/\/+$/, '').replace(/\/v1$/, '');
const headers = (env) => ({ Authorization: `Bearer ${env.MODAL_LLM_KEY}`, 'Content-Type': 'application/json' });

async function withTimeout(url, init) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

async function modelName(env) {
  if (env.MODAL_LLM_MODEL) return env.MODAL_LLM_MODEL;
  const res = await withTimeout(`${base(env)}/v1/models`, { headers: headers(env) });
  if (!res.ok) throw new Error(`models ${res.status}`);
  const body = await res.json();
  const id = body?.data?.[0]?.id;
  if (!id) throw new Error('endpoint lists no models');
  return id;
}

// Pull the first {...} JSON object out of a reply (models sometimes wrap it in ``` or add text).
export function parseReply(text) {
  const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const o = JSON.parse(s.slice(start, end + 1));
    const summary = String(o.summary || '').trim().slice(0, 300);
    const fix = String(o.fix || '').trim().slice(0, 400);
    return summary && fix ? { summary, fix } : null;
  } catch {
    return null;
  }
}

export function buildPrompt(item) {
  const t = item.trend;
  const lines = item.complaints
    .slice(0, MAX_REVIEWS)
    .map((c, i) => `${i + 1}. ${c.rating ?? '-'}★ ${c.platform || ''} [${(c.categories || []).join(', ') || 'uncategorised'}]: ${String(c.comment || '(no comment)').replace(/\s+/g, ' ').slice(0, MAX_CHARS)}`);
  return [
    `Outlet: ${item.code || ''} ${item.name || ''}`.trim(),
    `Week: ${t.week_start_date} to ${t.week_end_date}`,
    `Reviews this week: ${t.total_reviews}, average rating: ${t.average_rating ?? 'n/a'}`,
    `Complaints by category: food quality ${t.food_quality_complaints}, service ${t.service_complaints}, delivery ${t.delivery_complaints}, cleanliness ${t.cleanliness_complaints}`,
    `Top complaint driver: ${t.top_complaint_driver || 'none'}`,
    '',
    'Complaint reviews:',
    ...lines,
  ].join('\n');
}

// Retry wrapper: transient errors and replies that got cut off before the JSON.
async function askWithRetry(env, model, item) {
  let last;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt) await sleep(2000 * attempt);
    try {
      const r = await ask(env, model, item);
      if (r) return r;
      last = new Error('reply was not valid JSON');
    } catch (err) {
      last = err;
      if (err.permanent) break; // 400/401/403/404: retrying won't help
    }
  }
  throw last;
}

async function ask(env, model, item) {
  const res = await withTimeout(`${base(env)}/v1/chat/completions`, {
    method: 'POST',
    headers: headers(env),
    body: JSON.stringify({
      model,
      temperature: 0.3,
      max_tokens: 1500, // room for models that "think" before the JSON
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: buildPrompt(item) },
      ],
    }),
  });
  if (!res.ok) {
    const err = new Error(`chat ${res.status} ${(await res.text()).slice(0, 200)}`);
    err.permanent = [400, 401, 403, 404].includes(res.status);
    throw err;
  }
  const body = await res.json();
  const msg = body?.choices?.[0]?.message || {};
  const parsed = parseReply(msg.content);
  if (!parsed && body?.choices?.[0]?.finish_reason === 'length') throw new Error('reply cut off (max_tokens) before the JSON');
  return parsed;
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
  let model;
  try {
    model = await modelName(env);
  } catch (err) {
    console.error('LLM unavailable, using fixed lines:', err.message);
    out.error = `could not get the model name from the endpoint (${err.message}) — set MODAL_LLM_MODEL`;
    return out;
  }
  const failures = [];
  const queue = [...items];
  const worker = async () => {
    while (queue.length) {
      const item = queue.shift();
      try {
        out.set(item.outlet_id, await askWithRetry(env, model, item));
      } catch (err) {
        failures.push(err.name === 'AbortError' ? 'timed out' : err.message);
        console.warn(`LLM failed for ${item.code}: ${err.message} — fixed line kept`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  if (failures.length) out.error = `${failures.length} of ${items.length} outlet(s) failed (model ${model}): ${failures[0]}`;
  return out;
}
