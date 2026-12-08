// AI check for reviews that need judgment (14/10) — same LLM as the weekly fixes: Workers AI or the Modal app,
// whichever LLM_PROVIDER picks (llm.js). SetFit sorts every review instantly; the reviews picked by needsJudgment() (rules.js)
// are read again here: negation ("not raw"), sarcasm, mixed reviews, Malay/Manglish slang, rating vs text.
// Up to PER_REQUEST reviews per request. Only the review text, rating and platform are sent — never names.

import { warmUp, modelName, chatCompletion, extractJson, llmEnabled, llmOffReason } from './llm.js';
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
  `- categories: ONLY the topics the review explicitly mentions, from ${CATEGORIES.join(', ')}. Do not guess or add topics the customer did not write about.`,
  '  FOOD_QUALITY = the food or drink itself (taste, temperature, freshness, portion). SERVICE = staff, counter, waiting in the outlet, queue. DELIVERY = only when a rider, delivery, arrival or delivery time is mentioned (never for dine-in). PRICE = only when price, value, cost or charges are mentioned. CLEANLINESS = the outlet, tables, toilets, packaging hygiene.',
  '  OTHER = order accuracy (wrong or missing items), the app, payment, parking, music, location, and vague praise with no specific topic ("Liked it", "Would order again", "Love it") = ["OTHER"].',
  '- complaint_categories: only the categories the customer actually complains about (cold, soggy, burnt or tasteless food is always FOOD_QUALITY, even when the main complaint is the wait) (praise is not a complaint). A suggestion or wish ("would be nice if…", "wish the menu listed…") is not a complaint: [] and neutral. [] if no complaint.',
  '- sentiment: "positive", "neutral" or "negative" = how the customer really feels overall. Sarcasm counts as what they mean ("Great, 2 hours for a cold pizza 👍" = negative; "sedap sangat sampai rasa macam makan kotak 😂" = tastes like cardboard = negative FOOD_QUALITY). A mixed review with a real complaint is "negative", unless the complaint is minor and they are clearly happy overall.',
  '- food_safety: true ONLY if the customer reports a real food-safety or hygiene problem they experienced or saw: a foreign object in the food (hair, plastic, metal, insect), raw or undercooked meat, spoiled / expired / rotten / bad-smelling food, someone ill after eating (stomach ache, vomiting, diarrhoea, food poisoning), an allergic reaction, pests or dirty food handling at the outlet.',
  '  Undercooked counts even when the customer only says it looks or feels that way: "macam tak masak", "mcm tk masak", "x masak lagi", "mentah", "pink inside", "still red in the middle" (chicken or meat) = true.',
  '  Chemical contamination counts too: food or drink that smells or tastes of detergent, soap, chemicals or petrol = true. Going to the toilet repeatedly / "whole night go toilet" after eating = diarrhoea = true.',
  '  Slang for illness or undercooked food: "lao sai", "cirit-birit", "buang air" (diarrhoea), "muntah" (vomit), "sakit perut" (stomach ache), "keracunan" (poisoning), "拉肚子", "肚子痛", "tak masak", "mentah", "basi" (spoiled), "lipas" (cockroach), "lalat" (fly), "ulat" (worm), "rambut" (hair).',
  '  The star rating does not matter for food_safety: a 5-star review that reports a bug, hair or raw chicken is still true. Undercooked dough or bread alone is food quality (false); undercooked meat, chicken or egg is true.',
  '  food_safety is false when it is negated ("not raw at all", "tak basi langsung", "no hair in it"), hypothetical, a question, or the word means something else ("Rawang outlet", "raw honesty", "staff rambut kemas").',
  '- food_safety_evidence: the exact words from the review that show the food-safety problem, "" if none.',
  '- recipe_issue: true ONLY if the customer complains about the recipe or how the dish is made: taste (too salty, too spicy, too sweet, bland), not enough or too much sauce / cheese / toppings, portion or pizza size, crust or dough texture, a menu item itself. false for cold or late food, long waits, wrong or missing items, delivery, service, price, hygiene or food safety.',
  '- sarcastic: true or false.',
  '- spam: true if the review is not about US Pizza\'s food, delivery or service (ads, gibberish, a review meant for another shop or business).',
  '- summary: one short English sentence of what the customer says (translate if needed). Never include names or phone numbers.',
  '',
  'Reply with ONLY a JSON object, no other text:',
  '{"reviews": [{"id": "<id>", "categories": [], "complaint_categories": [], "sentiment": "", "food_safety": false, "food_safety_evidence": "", "recipe_issue": false, "sarcastic": false, "spam": false, "summary": ""}]}',
].join('\n');

const PLATFORM = { grab: 'Grab', foodpanda: 'foodpanda', shopeefood: 'ShopeeFood', google: 'Google' };

// ---------- focused food-safety question (15/10) ----------
// One yes/no question per review, asked next to the full check. Small models answer a single question much more
// reliably than one field of an 8-field JSON. The model may think first (thinking: true). Its answer decides
// food_safety; when it disagrees with the full check, decideFromAi() sends the review to CS ("possible food safety").
export const FS_SYSTEM = [
  'You check ONE customer review of US Pizza (a pizza chain in Malaysia and Singapore) for FOOD SAFETY only.',
  'The review may be in English, Malay, Manglish, Singlish, Chinese, Tamil or a mix, with slang, typos and emojis.',
  'food_safety = true only if the customer reports a food-safety or hygiene problem they experienced or saw:',
  '- a foreign object in the food or drink (hair, plastic, metal, glass, insect, bug, fly, cockroach, worm)',
  '- raw or undercooked meat, chicken, seafood or egg (also when it only looks or feels raw: "pink inside", "macam tak masak")',
  '- spoiled, expired, rotten, mouldy, sour-smelling or bad-smelling food',
  '- someone ill after eating (stomach ache, vomiting, diarrhoea, food poisoning) or an allergic reaction',
  '- pests (rats, cockroaches, flies) or dirty food handling where food is made or packed',
  'Also true: food or drink that smells or tastes of detergent, soap or chemicals; repeated toilet trips after eating ("whole night go toilet") = diarrhoea.',
  'Slang: lao sai / cirit-birit / buang air / 拉肚子 = diarrhoea; muntah = vomit; sakit perut / 肚子痛 = stomach ache; keracunan = poisoning;',
  'tak masak / mentah / 没熟 = undercooked; basi = spoiled; berkulat = mouldy; lipas / 蟑螂 = cockroach; lalat = fly; ulat = worm; rambut / 头发 = hair.',
  'The star rating does not matter: a 5-star review that reports a bug or hair is still true.',
  'food_safety = false when: it is negated or reassuring ("not raw", "tak basi langsung", "never got sick"); hypothetical or a question;',
  'figurative ("killer pizza", "dangerously cheesy", "addictive"); or only about taste or quality (oily, salty, dry, burnt, soggy, cold, small, late),',
  'undercooked dough or bread, or dirty floors, tables, toilets or walls away from the food.',
  'Reply with ONLY a JSON object: {"food_safety": true or false, "evidence": "<the exact words that show it, or empty>"}',
].join('\n');

const bool0 = (v) => v === true || v === 'true';
export function parseFsReply(text) {
  const o = extractJson(text);
  if (!o || !('food_safety' in o)) return null;
  return { food_safety: bool0(o.food_safety), evidence: String(o.evidence || '').slice(0, 300) };
}

async function askFoodSafety(env, model, review) {
  const rating = review.rating == null ? 'no rating' : `${Number(review.rating)} stars`;
  const text = String(review.comment || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
  const reply = await chatCompletion(env, {
    model,
    temperature: 0,
    max_tokens: 2000, // room to think first
    thinking: true,
    messages: [
      { role: 'system', content: FS_SYSTEM },
      { role: 'user', content: `Review (${rating}):\n${text}` },
    ],
    timeoutMs: TIMEOUT_MS,
    label: 'food-safety check',
  });
  return parseFsReply(reply.content);
}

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
      recipe_issue: 'recipe_issue' in x ? bool(x.recipe_issue) : null, // 19/10: null = old answer without the field
      sarcastic: bool(x.sarcastic),
      spam: bool(x.spam),
      summary: String(x.summary || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    });
  }
  return out;
}

async function askOnce(env, model, reviews) {
  const reply = await chatCompletion(env, {
    model,
    temperature: 0,
    max_tokens: 600 + reviews.length * 250,
    messages: [
      { role: 'system', content: JUDGE_SYSTEM },
      { role: 'user', content: judgePrompt(reviews) },
    ],
    timeoutMs: TIMEOUT_MS,
    label: 'AI check',
  });
  // 16/10: who actually answered (Workers AI, or Modal when today's free neurons ran out) — stored in llm_detail
  const answers = parseJudgeReply(reply.content);
  for (const a of answers.values()) Object.assign(a, { provider: reply.provider || null, model: reply.model || model });
  return answers;
}

// reviews: [{ id, rating, comment, platform }] -> Map(id -> answer). Reviews the model skipped are simply missing.
// Throws when the endpoint is off / down (the queue retries later, then falls back to the SetFit decision).
export async function judgeReviews(env, reviews) {
  if (!reviews.length) return new Map();
  if (!llmEnabled(env)) throw new Error(`AI check is off (${llmOffReason(env)})`);
  await warmUp(env); // cold start: waits until the GPU container answers (max 8 min, ~16 requests)
  const model = await modelName(env);
  const out = new Map();
  out.model = model; // stored with each answer (llm_detail.model) so the dashboard / SQL can tell providers apart
  const groups = [];
  for (let i = 0; i < reviews.length; i += PER_REQUEST) groups.push(reviews.slice(i, i + PER_REQUEST));
  // up to PARALLEL requests at the same time (the GPU batches them); any failure fails the run (the queue retries)
  // 15/10: a reply that isn't valid JSON (Workers AI: ~1 in 200) is asked once more right away instead of
  // waiting 2 min for the queue retry — matters most for food-safety reviews.
  // 15/10: the focused food-safety question runs next to the full check (AI_FS_CHECK "0" turns it off).
  // A failed food-safety question never fails the run: the full check's food_safety is used instead.
  const fsOn = env.AI_FS_CHECK !== '0';
  const fsAnswers = new Map();
  const askFs = async (r) => {
    try {
      const a = await askFoodSafety(env, model, r);
      if (a) fsAnswers.set(String(r.id), a);
    } catch (err) {
      if (err.budget) throw err;
      console.warn(`food-safety check failed for ${r.id}: ${err.message}`);
    }
  };
  const ask = async (group, retry) => {
    const [got] = await Promise.all([askOnce(env, model, group), fsOn && retry ? Promise.all(group.map(askFs)) : null]);
    for (const [id, a] of got) out.set(id, a);
    const missing = group.filter((r) => !out.has(String(r.id)));
    if (retry && missing.length) await ask(missing, false);
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, groups.length) }, async () => {
    while (groups.length) await ask(groups.shift(), true);
  }));
  // food_safety: the focused answer decides; fs_disagree marks reviews where the two reads differ (decideFromAi)
  for (const [id, a] of out) {
    a.fs_main = a.food_safety;
    const f = fsAnswers.get(id);
    if (!f) continue;
    a.fs_focused = f.food_safety;
    a.fs_disagree = f.food_safety !== a.food_safety;
    a.food_safety = f.food_safety;
    if (f.food_safety && f.evidence) a.food_safety_evidence = f.evidence;
  }
  return out;
}
