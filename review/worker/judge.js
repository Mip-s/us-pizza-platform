// AI check for reviews that need judgment (14/10) — same Modal app as the weekly fixes (review-watcher-llm,
// Qwen3.6-35B-A3B on vLLM). SetFit sorts every review instantly; the reviews picked by needsJudgment() (rules.js)
// are read again here: negation ("not raw"), sarcasm, mixed reviews, Malay/Manglish slang, rating vs text.
// Up to PER_REQUEST reviews per request. Only the review text, rating and platform are sent — never names.

import { warmUp, modelName, withTimeout, base, headers, extractJson, llmEnabled } from './llm.js';
import { CATEGORIES } from './rules.js';

// 14/10: ONE review per request. With several per request the model once copied one review's answer onto its
// neighbour (holdout2: two short Tamil reviews). Parallel requests keep it fast — vLLM batches them on the GPU.
export const PER_REQUEST = 1;
export const PARALLEL = 8;
const MAX_CHARS = 1000;
const TIMEOUT_MS = 4 * 60 * 1000;

export const JUDGE_SYSTEM = [
  'You check customer reviews for US Pizza, a pizza restaurant chain in Malaysia and Singapore.',
  'Reviews may be in English, Malay, Manglish, Chinese, Tamil or a mix, with slang and short forms (x / tk = tak, mcm = macam, sgt = sangat, dlm = dalam), typos and emojis.',
  'Judge from the text. The star rating is context only (people misclick; a 1-star review full of praise is positive).',
  '',
  'For EVERY review return:',
  `- categories: topics the review talks about, from ${CATEGORIES.join(', ')}. OTHER = order accuracy (wrong or missing items), app or payment problems, anything else.`,
  '- complaint_categories: only the categories the customer actually complains about (cold, soggy, burnt or tasteless food is always FOOD_QUALITY, even when the main complaint is the wait) (praise is not a complaint). A suggestion or wish ("would be nice if…", "wish the menu listed…") is not a complaint: [] and neutral. [] if no complaint.',
  '- sentiment: "positive", "neutral" or "negative" = how the customer really feels overall. Sarcasm counts as what they mean ("Great, 2 hours for a cold pizza 👍" = negative; "sedap sangat sampai rasa macam makan kotak 😂" = tastes like cardboard = negative FOOD_QUALITY). A mixed review with a real complaint is "negative", unless the complaint is minor and they are clearly happy overall.',
  '- food_safety: true ONLY if the customer reports a real food-safety or hygiene problem they experienced or saw: a foreign object in the food (hair, plastic, metal, insect), raw or undercooked meat, spoiled / expired / rotten / bad-smelling food, someone ill after eating (stomach ache, vomiting, diarrhoea, food poisoning), an allergic reaction, pests or dirty food handling at the outlet.',
  '  Undercooked counts even when the customer only says it looks or feels that way: "macam tak masak", "mcm tk masak", "x masak lagi", "mentah", "pink inside", "still red in the middle" (chicken or meat) = true.',
  '  food_safety is false when it is negated ("not raw at all", "tak basi langsung", "no hair in it"), hypothetical, a question, or the word means something else ("Rawang outlet", "raw honesty", "staff rambut kemas").',
  '- food_safety_evidence: the exact words from the review that show the food-safety problem, "" if none.',
  '- sarcastic: true or false.',
  '- spam: true if the review is not about US Pizza\'s food, delivery or service (ads, gibberish, a review meant for another shop or business).',
  '- summary: one short English sentence of what the customer says (translate if needed). Never include names or phone numbers.',
  '',
  'Reply with ONLY a JSON object, no other text:',
  '{"reviews": [{"id": "<id>", "categories": [], "complaint_categories": [], "sentiment": "", "food_safety": false, "food_safety_evidence": "", "sarcastic": false, "spam": false, "summary": ""}]}',
].join('\n');

const PLATFORM = { grab: 'Grab', foodpanda: 'foodpanda', shopeefood: 'ShopeeFood', google: 'Google' };

export function judgePrompt(reviews) {
  return (
    `${reviews.length} review(s). Answer for every id.\n\n` +
    reviews
      .map((r) => {
        const rating = r.rating == null ? 'no rating' : `${Number(r.rating)} stars`;
        const text = String(r.comment || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
        return `### id: ${r.id} | ${rating} | ${PLATFORM[r.platform] || r.platform || 'review'}\n${text}`;
      })
      .join('\n\n')
  );
}

const bool = (v) => v === true || v === 'true';
const cats = (v) => (Array.isArray(v) ? [...new Set(v.map((c) => String(c).toUpperCase().trim()))].filter((c) => CATEGORIES.includes(c)) : []);

// Model reply -> Map(id -> cleaned answer). Answers with a missing/invalid sentiment are dropped (retried / fallback).
export function parseJudgeReply(text) {
  const o = extractJson(text);
  const out = new Map();
  for (const x of Array.isArray(o?.reviews) ? o.reviews : []) {
    if (x?.id == null) continue;
    const sentiment = String(x.sentiment || '').toLowerCase().trim();
    if (!['positive', 'neutral', 'negative'].includes(sentiment)) continue;
    out.set(String(x.id).trim(), {
      categories: cats(x.categories),
      complaint_categories: cats(x.complaint_categories),
      sentiment,
      food_safety: bool(x.food_safety),
      food_safety_evidence: String(x.food_safety_evidence || '').slice(0, 300),
      sarcastic: bool(x.sarcastic),
      spam: bool(x.spam),
      summary: String(x.summary || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    });
  }
  return out;
}

async function askOnce(env, model, reviews) {
  const res = await withTimeout(
    env,
    `${base(env)}/v1/chat/completions`,
    {
      method: 'POST',
      headers: headers(env),
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 600 + reviews.length * 250,
        ...(env.LLM_DISABLE_THINKING === '1' ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        messages: [
          { role: 'system', content: JUDGE_SYSTEM },
          { role: 'user', content: judgePrompt(reviews) },
        ],
      }),
    },
    TIMEOUT_MS
  );
  if (!res.ok) {
    const err = new Error(`AI check ${res.status} ${(await res.text()).slice(0, 200)}`);
    err.permanent = [400, 401, 403, 404].includes(res.status);
    throw err;
  }
  const body = await res.json();
  return parseJudgeReply(body?.choices?.[0]?.message?.content);
}

// reviews: [{ id, rating, comment, platform }] -> Map(id -> answer). Reviews the model skipped are simply missing.
// Throws when the endpoint is off / down (the queue retries later, then falls back to the SetFit decision).
export async function judgeReviews(env, reviews) {
  if (!reviews.length) return new Map();
  if (!llmEnabled(env)) throw new Error('AI check is off (MODAL_LLM_URL / MODAL_LLM_KEY not set)');
  await warmUp(env); // cold start: waits until the GPU container answers (max 8 min, ~16 requests)
  const model = await modelName(env);
  const out = new Map();
  const groups = [];
  for (let i = 0; i < reviews.length; i += PER_REQUEST) groups.push(reviews.slice(i, i + PER_REQUEST));
  // up to PARALLEL requests at the same time (the GPU batches them); any failure fails the run (the queue retries)
  await Promise.all(Array.from({ length: Math.min(PARALLEL, groups.length) }, async () => {
    while (groups.length) {
      const got = await askOnce(env, model, groups.shift());
      for (const [id, a] of got) out.set(id, a);
    }
  }));
  return out;
}
