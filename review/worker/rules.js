// Review Watcher rules — pure functions, no I/O (easy to test and to change).
//
// A review gets an alert when someone should act on it the same day (see decide()):
//   critical: food-safety words, whole words only (food poisoning, cockroach, hair in, raw, expired …) -> outlet + CS + HOD
//   high:     1–2★ WITH a comment -> outlet + CS (CS reaches out to the customer)
//   warning:  negative review about FOOD_QUALITY / CLEANLINESS -> outlet
// Everything else is stored (for trends) but not alerted.

export const CATEGORIES = ['FOOD_QUALITY', 'SERVICE', 'DELIVERY', 'PRICE', 'CLEANLINESS', 'OTHER'];

// Lower-case WHOLE words/phrases (see findWords). English + Malay + common Manglish spellings.
// 'plastic' alone is too common ("plastic box"), so only phrases that mean plastic in the food count.
export const FOOD_SAFETY_WORDS = [
  'food poisoning', 'poisoning', 'keracunan', 'sakit perut', 'stomach ache', 'stomachache', 'diarrhea', 'diarrhoea',
  'cirit', 'muntah', 'vomit', 'cockroach', 'lipas', 'insect', 'serangga', 'ulat', 'worm', 'fly in', 'lalat',
  'hair in', 'a hair', 'strand of hair', 'found hair', 'ada rambut', 'rambut dalam', 'rambut dlm', 'jumpa rambut', 'plastic in', 'piece of plastic', 'found plastic', 'plastik dalam', 'ada plastik', 'jumpa plastik',
  'raw', 'mentah', 'undercooked', 'tak masak', 'x masak', 'tk masak', 'belum masak', 'expired', 'basi',
  'staple', 'piece of metal', 'metal piece', 'threw up', 'throw up', 'throwing up',
  'pink inside', 'pink in the middle', 'still pink', 'red inside', 'masih merah',
  'முடி', // Tamil: hair
  'spoiled', 'spoilt', 'rotten', 'busuk', 'mould', 'mold', 'kulat', 'allergy', 'allergic', 'alergi',
];

// Worth noting in the alert, but not a safety issue on their own.
export const WATCH_WORDS = [
  'wrong order', 'salah order', 'missing', 'tertinggal', 'tak sampai', 'never arrived', 'not delivered',
  'refund', 'scam', 'tipu', 'rude', 'kurang ajar', 'cold', 'sejuk', 'late', 'lambat', 'dirty', 'kotor',
];

export const SUGGESTED_FIX = {
  FOOD_QUALITY: 'Review prep & holding times with the kitchen; spot-check pizzas before dispatch.',
  SERVICE: 'Coach front-of-house on greeting and complaint handling; check staffing at peak hours.',
  DELIVERY: 'Check rider handover times and packaging; review delivery-platform prep time settings.',
  PRICE: 'Check promo/price display on platforms matches POS; consider value bundles.',
  CLEANLINESS: 'Run a cleanliness audit (dining area, washroom, kitchen) and tighten the closing checklist.',
  OTHER: 'Read the reviews in detail; check order accuracy (wrong/missing items).',
};

const SENTIMENTS = ['positive', 'neutral', 'negative'];

export function sentimentFromRating(rating) {
  if (rating == null) return null;
  const r = Number(rating);
  return r >= 4 ? 'positive' : r <= 2 ? 'negative' : 'neutral';
}

// A word counts only as a WHOLE word: "raw" matches "raw pizza" but not "strawberry" or "Rawang";
// "basi" doesn't match "basikal". Simple English endings are allowed (insects, vomiting, mouldy, refunded).
// Letters of any script count as word characters.
const escapeRe = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ENDING = '(?:s|es|ed|ing|y)?';
const wordRe = (w, flags = 'u') => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(w)}${ENDING}(?=$|[^\\p{L}\\p{N}])`, flags);
const findWords = (text, words) => {
  const t = String(text || '').toLowerCase();
  return words.filter((w) => wordRe(w).test(t));
};

// Negation (14/10): "not raw at all", "no hair in the food", "tak basi langsung" are NOT food-safety complaints.
// A safety word counts as negated when one of these is one of the 3 words just before it, in the same clause
// ("tak ada bau basi", "not a single hair in sight").
export const NEGATORS = ['no', 'not', 'never', 'without', 'zero', 'none', 'nothing', "isn't", "wasn't", "weren't", "didn't", "don't", 'free',
  'tak', 'tk', 'x', 'tiada', 'takde', 'takda', 'tidak', 'bukan', 'tanpa', 'xde', 'xda', 'tade'];
const NEG_SET = new Set(NEGATORS);
// Hypothetical / worry words anywhere earlier in the same clause: "Worried about food poisoning … but everything was fine",
// "If the chicken was raw I'd complain". Not alerted from the word alone; the AI check decides.
export const HYPOTHETICAL = ['if', 'worried', 'worry', 'afraid', 'scared', 'hope', 'hopefully', 'would', 'kalau', 'takut', 'harap', 'unless', 'in case'];
const HYPO_RE = new RegExp(`(^|[^\\p{L}])(${HYPOTHETICAL.join('|')})(?=$|[^\\p{L}])`, 'u');
// Chinese has no spaces between words: these are matched inside the text, negated by 没/不/无/沒/無 just before.
export const FOOD_SAFETY_CJK = ['头发', '頭髮', '蟑螂', '虫子', '蟲子', '苍蝇', '蒼蠅', '没熟', '沒熟', '生的', '拉肚子', '肚子痛', '食物中毒', '呕吐', '嘔吐', '变质', '變質', '发霉', '發霉', '过期', '過期', '塑料', '塑膠'];
const CJK_NEG = /[没不无沒無]$/u;
// A safety word right next to one of these is about something else: "voucher expired", "tandas busuk", "raw deal on the promo"
export const NON_FOOD = new Set(['voucher', 'vouchers', 'promo', 'code', 'coupon', 'points', 'point', 'card', 'membership', 'subscription', 'offer', 'deal',
  'toilet', 'toilets', 'washroom', 'restroom', 'bathroom', 'tandas', 'longkang', 'drain', 'bin', 'bins', 'sampah', 'garbage', 'parking', 'carpet', 'mop']);
// -> { hits: words that count, negated: words found but negated }
export function findSafety(text) {
  const t = String(text || '').toLowerCase();
  const hits = [];
  const negated = [];
  for (const w of FOOD_SAFETY_WORDS) {
    const re = wordRe(w, 'gu');
    let m;
    let any = false;
    let allNeg = true;
    while ((m = re.exec(t))) {
      any = true;
      // same clause only (stop at , . ! ? ; and "but/tapi"), last 2 words: "Not fresh, smells rotten" stays a complaint
      const clause = t.slice(0, m.index + m[1].length).split(/[,.!?;:\n]|\b(?:but|tapi|tetapi|cuma)\b/u).pop();
      const before = clause.split(/[^\p{L}\p{N}']+/u).filter(Boolean).slice(-3);
      const after = t.slice(m.index + m[0].length).split(/[,.!?;:\n]/u)[0].split(/[^\p{L}\p{N}']+/u).filter(Boolean).slice(0, 2);
      const nonFood = [...before.slice(-2), ...after].some((x) => NON_FOOD.has(x)); // "voucher expired", "tandas busuk"
      if (!before.some((b) => NEG_SET.has(b)) && !HYPO_RE.test(clause) && !nonFood) allNeg = false;
    }
    if (any) (allNeg ? negated : hits).push(w);
  }
  for (const w of FOOD_SAFETY_CJK) {
    let i = t.indexOf(w);
    if (i < 0) continue;
    let allNeg = true;
    for (; i >= 0; i = t.indexOf(w, i + 1)) if (!CJK_NEG.test(t.slice(Math.max(0, i - 2), i).replace(/有$/u, ''))) allNeg = false;
    (allNeg ? negated : hits).push(w);
  }
  return { hits, negated };
}

/**
 * Turn a review + model output into the review_classifications row (+ alert decision).
 * review: { id, rating, comment, platform }
 * model:  { categories: string[], sentiment?: string } | null (null = no text to classify)
 */
export function decide(review, model) {
  const hasText = Boolean(String(review.comment || '').trim());
  const categories = hasText ? (model?.categories || []).filter((c) => CATEGORIES.includes(c)) : [];
  let sentiment = SENTIMENTS.includes(model?.sentiment) ? model.sentiment : null;
  if (!sentiment) sentiment = sentimentFromRating(review.rating) || 'neutral';

  const rating = review.rating == null ? null : Number(review.rating);
  // Safety words only count when not negated, and not on a clearly happy review (4★+ and positive, e.g.
  // "Raw honesty: best pizza in town") — those go to the AI check instead (needsJudgment) to decide.
  const found = findSafety(review.comment);
  const happy = rating != null && rating >= 4 && sentiment === 'positive';
  const safety = happy ? [] : found.hits;
  const watch = findWords(review.comment, WATCH_WORDS);
  const lowStarWithComment = hasText && rating != null && rating <= 2;
  const negativeCore = hasText && sentiment === 'negative' && categories.some((c) => c === 'FOOD_QUALITY' || c === 'CLEANLINESS');

  // Severity + who gets it (same day):
  //   critical  food-safety words            -> outlet + CS + HOD (ops team)
  //   high      low-star (<=2) with comment  -> outlet + CS (CS reaches out to the customer)
  //   warning   negative food/cleanliness    -> outlet
  let severity = null;
  let route = [];
  if (safety.length) [severity, route] = ['critical', ['outlet', 'cs', 'ops']];
  else if (lowStarWithComment) [severity, route] = ['high', ['outlet', 'cs']];
  else if (negativeCore) [severity, route] = ['warning', ['outlet']];

  // Menu team: recommended when a negative review is about the food itself (16/10: not food safety, not price)
  const menu = Boolean(severity) && severity !== 'critical' && sentiment === 'negative' && categories.includes('FOOD_QUALITY');

  const why = [];
  if (rating != null) why.push(`${rating}★`);
  why.push(sentiment);
  if (categories.length) why.push(categories.join(', '));
  if (safety.length) why.push(`food-safety words: ${safety.join(', ')}`);
  else if (watch.length) why.push(`mentions: ${watch.join(', ')}`);
  const names = { outlet: 'Outlet', cs: 'CS', ops: 'HOD' };
  if (route.length) why.push(`→ ${[...route.map((r) => names[r]), ...(menu ? ['Menu review'] : [])].join(', ')}`);

  return {
    row: {
      review_id: review.id,
      categories,
      sentiment,
      flagged_items: [...safety, ...watch],
      summary_reason: why.join(' · '),
      requires_alert: Boolean(severity),
    },
    severity,
    route,
    safetyFound: [...found.hits, ...found.negated], // incl. negated / happy-review ones (for needsJudgment)
    // If the AI check can't run: alert anyway when a safety word wasn't negated (even on a happy review)
    fallbackSeverity: severity || (found.hits.length && hasText ? 'critical' : null),
  };
}

// Same severity -> who gets it, used by both the fast pass and the AI check
// misclick (14/10): 1-2★ but the review is clearly happy -> CS may ask the customer to fix the stars. Quiet: no push.
// spam (14/10): not a review of US Pizza (ad, gibberish, wrong shop) at 3★ or less -> CS reports it to the platform.
// fs_check (15/10): possible food safety the AI didn't confirm -> CS reads it and calls the outlet if it's real (pushed).
export const ROUTE = { critical: ['outlet', 'cs', 'ops'], high: ['outlet', 'cs'], warning: ['outlet'], misclick: ['cs'], spam: ['cs'], fs_check: ['cs'] };
export const MODEL_FS_CHECK = 0.45; // 3/11: 0.6 -> 0.45 (matches the deployed Worker; raise to 0.5 if too many CS checks)
// was 0.6: SetFit FOOD_SAFETY score that sends a not-happy review to CS when the AI says no
export const QUIET = new Set(['misclick', 'spam']); // CS-only dashboard items, never pushed

// ---------- which reviews the AI (LLM) double-checks (14/10) ----------
// Easy reviews stay with SetFit; these need judgment. Returns the reasons (empty = no AI check).
export const LOW_CONFIDENCE = 0.6;
// Complaint words that shouldn't appear in a truly positive review -> sarcasm / mixed ("Thanks for the burnt pizza")
export const COMPLAINT_HINTS = ['burnt', 'burned', 'hangus', 'soggy', 'lembik', 'dry', 'kering', 'hard', 'keras', 'tasteless', 'bland', 'tawar',
  'salty', 'masin', 'oily', 'berminyak', 'rubbery', 'plastic', 'stale', 'terrible', 'worst', 'awful', 'disgusting', 'teruk', 'hampeh',
  'wrong', 'salah', 'forgot', 'lupa', 'waited', 'tunggu', 'filthy', 'smelly'];
const SARCASM_EMOJI = /[🙄😒🤡😂🤣👏]/u;
const CONTRAST = ['but', 'tapi', 'cuma', 'however', 'though', 'except', 'please check', 'tolong check'];
export function needsJudgment(review, model, fast) {
  if (!String(review.comment || '').trim()) return []; // rating-only: nothing to read
  const why = [];
  const rating = review.rating == null ? null : Number(review.rating);
  const sentiment = fast.row.sentiment;
  if (fast.safetyFound.length) why.push('safety words');
  if (rating != null && rating <= 2) why.push('low rating');
  if (rating != null && rating >= 4 && sentiment === 'negative') why.push('high rating, negative text');
  if (rating != null && rating <= 2 && sentiment === 'positive') why.push('low rating, positive text');
  if (sentiment === 'positive' && (findWords(review.comment, WATCH_WORDS).length || findWords(review.comment, COMPLAINT_HINTS).length ||
      (SARCASM_EMOJI.test(review.comment) && !(rating >= 4)))) why.push('mixed / sarcasm');
  // a 'warning' rests only on SetFit's category guess (e.g. "Wrong pizza delivered" read as food quality): AI confirms it
  if (fast.severity === 'warning') why.push('check warning');
  // 14/10 (bigger test set): reviews SetFit lets through without an alert but that may hide one
  if (sentiment === 'negative' && !fast.severity) why.push('negative, no alert yet'); // "staff not wearing gloves"
  if (rating === 3) why.push('middle rating'); // 3★ is where sarcasm and mild complaints hide ("thanks for the 'extra cheese'")
  if (rating == null && sentiment !== 'positive') why.push('no rating');
  if (sentiment === 'positive' && findWords(review.comment, CONTRAST).length) why.push('positive with a "but"'); // "love this place but…"
  const top = (o) => (o && typeof o === 'object' ? Math.max(0, ...Object.values(o).map(Number).filter(Number.isFinite)) : null);
  const catTop = top(model?.scores);
  const sentTop = top(model?.sentiment_scores);
  if ((catTop != null && catTop < LOW_CONFIDENCE) || (sentTop != null && sentTop < LOW_CONFIDENCE)) why.push('low confidence');
  return why;
}

// ---------- decision from the AI check ----------
// ai: { categories, complaint_categories, sentiment, food_safety, food_safety_evidence, sarcastic, spam, summary }
// Same alert policy as decide(), but on the AI's reading of the review (negation, sarcasm, mixed reviews).
// opts.setfitFs: SetFit's FOOD_SAFETY score for this review (stored in llm_detail.setfit_fs at classify time)
export function decideFromAi(review, ai, fast, opts = {}) {
  const rating = review.rating == null ? null : Number(review.rating);
  const categories = (ai.categories || []).filter((c) => CATEGORIES.includes(c));
  const complaints = (ai.complaint_categories || []).filter((c) => CATEGORIES.includes(c));
  const sentiment = SENTIMENTS.includes(ai.sentiment) ? ai.sentiment : fast.row.sentiment;
  const spam = Boolean(ai.spam);

  let severity = null;
  if (!spam && ai.food_safety) severity = 'critical';
  // 1-2★ -> CS reaches out, but only when there's something to follow up: a negative review or an actual complaint
  // (1★ praise = misclick; "wrong shop, meant the laundry next door" = nothing about us)
  else if (!spam && rating != null && rating <= 2 && sentiment !== 'positive' && (sentiment === 'negative' || complaints.length)) severity = 'high';
  // warning: a cleanliness complaint ("food great, but the floor was filthy"), or a food complaint from an unhappy customer:
  // negative, or neutral with 3★ or less. A mild gripe on a 4-5★ review is no alert ("Cheese could be more but ok", 4★).
  else if (!spam && (complaints.includes('CLEANLINESS') ||
    (complaints.includes('FOOD_QUALITY') && (sentiment === 'negative' || (sentiment === 'neutral' && !(rating >= 4)))))) severity = 'warning';
  // 1-2★ with nothing but praise: probably tapped the wrong star (it still drags the outlet's public rating down)
  // 15/10: ...but only when SetFit agrees it isn't negative. "Loved the extra crunchy charcoal crust" (1★) is sarcasm the
  // AI can read as praise: when the two models disagree, CS follows it up as a low-rating review instead.
  else if (!spam && rating != null && rating <= 2 && sentiment === 'positive' && fast?.row?.sentiment === 'negative') severity = 'high';
  else if (!spam && rating != null && rating <= 2 && sentiment === 'positive' && !complaints.length) severity = 'misclick';
  // spam that drags the rating down (or has no stars): CS can ask Google / Grab / foodpanda to remove it
  else if (spam && (rating == null || rating <= 3)) severity = 'spam';
  // 15/10: possible food safety the AI didn't confirm -> a person checks: the two AI reads disagree, or SetFit is
  // fairly sure while the customer isn't happy. A low-rating / complaint alert keeps its level and CS is added.
  const sfFs = Number(opts.setfitFs);
  // Never on a happy review: "鸡肉熟透了，很安全" (chicken cooked through, very safe) made one AI read say yes.
  const possibleFs = !spam && !ai.food_safety && sentiment !== 'positive' &&
    (Boolean(ai.fs_disagree) || (opts.setfitFs != null && Number.isFinite(sfFs) && sfFs >= MODEL_FS_CHECK));
  if (possibleFs && (!severity || severity === 'misclick')) severity = 'fs_check';
  const route = severity ? [...ROUTE[severity]] : [];
  if (possibleFs && severity && !route.includes('cs')) route.push('cs');
  // 16/10: Menu review = complaints about the food itself (recipe: too salty, too spicy, crust too hard) — not food
  // safety (2/10: hair / bugs / spoiled go to HOD, not the menu team) and not price or billing ("Charged twice").
  // 19/10: ...and only when the AI says it's about the recipe (recipe_issue) — "Waited 2 hours, pizza cold" is not a menu
  // problem. Older answers without the field keep the previous rule.
  const menu = Boolean(severity) && !QUIET.has(severity) && severity !== 'fs_check' && severity !== 'critical' && !ai.food_safety &&
    complaints.includes('FOOD_QUALITY') && (ai.recipe_issue == null ? true : ai.recipe_issue === true);

  const evidence = ai.food_safety && ai.food_safety_evidence ? [ai.food_safety_evidence] : [];
  const safety = ai.food_safety ? (fast.safetyFound?.length ? fast.safetyFound : evidence) : [];
  const watch = [];
  const why = [];
  if (rating != null) why.push(`${rating}★`);
  why.push(sentiment);
  if (categories.length) why.push(categories.join(', '));
  if (ai.food_safety) why.push(`food-safety words: ${safety.length ? safety.join(', ') : 'AI'}`);
  else if (watch.length) why.push(`mentions: ${watch.join(', ')}`);
  if (spam) why.push(severity === 'spam' ? 'spam / not about us → report to platform' : 'spam / not about us');
  if (severity === 'misclick') why.push('rating looks like a mistake');
  if (possibleFs) why.push(`possible food safety, please check (${ai.fs_disagree ? 'the two AI reads disagree' : `SetFit ${sfFs.toFixed(2)}`})`);
  const names = { outlet: 'Outlet', cs: 'CS', ops: 'HOD' };
  if (route.length) why.push(`→ ${[...route.map((r) => names[r]), ...(menu ? ['Menu review'] : [])].join(', ')}`);
  why.push('AI checked');

  return {
    row: {
      review_id: review.id,
      categories,
      sentiment,
      flagged_items: [...safety, ...watch],
      summary_reason: why.join(' · '),
      requires_alert: Boolean(severity) && !QUIET.has(severity), // quiet CS items are not alerts
    },
    severity,
    route,
  };
}

// ---------- weekly trends ----------
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const TZ = 8 * 60 * MIN; // MYT / SGT

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

// Last complete Monday–Sunday week in MYT, relative to `now`.
export function lastWeek(now = Date.now()) {
  const local = new Date(now + TZ);
  const dow = (local.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
  const todayStartLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const thisMonLocal = todayStartLocal - dow * DAY;
  const startLocal = thisMonLocal - 7 * DAY;
  return {
    week_start_date: ymd(startLocal),
    week_end_date: ymd(startLocal + 6 * DAY),
    fromIso: new Date(startLocal - TZ).toISOString(), // inclusive, UTC
    toIso: new Date(thisMonLocal - TZ).toISOString(), // exclusive, UTC
  };
}

// The week so far (this Monday 00:00 MYT until now) — for a manual rebuild before Monday.
export function thisWeek(now = Date.now()) {
  const local = new Date(now + TZ);
  const dow = (local.getUTCDay() + 6) % 7;
  const todayStartLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const startLocal = todayStartLocal - dow * DAY;
  return {
    week_start_date: ymd(startLocal),
    week_end_date: ymd(startLocal + 6 * DAY),
    fromIso: new Date(startLocal - TZ).toISOString(),
    toIso: new Date(now).toISOString(),
  };
}

export const isComplaint = (r) => r.sentiment === 'negative' || (r.rating != null && Number(r.rating) <= 2);

/**
 * rows: [{ outlet_id, rating, categories: [], sentiment }]  (one per classified review in the week)
 * returns weekly_outlet_trends rows (one per outlet with at least one review)
 */
export function weeklyTrends(rows, week) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.outlet_id)) by.set(r.outlet_id, []);
    by.get(r.outlet_id).push(r);
  }
  const out = [];
  for (const [outlet_id, list] of by) {
    const rated = list.filter((r) => r.rating != null);
    const count = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
    // AI-checked reviews: count only what the customer actually complained about (complaint_categories)
    for (const r of list) if (isComplaint(r)) for (const c of r.complaints || r.categories || []) if (c in count) count[c] += 1;
    const top = CATEGORIES.reduce((best, c) => (count[c] > (best ? count[best] : 0) ? c : best), null);
    out.push({
      outlet_id,
      week_start_date: week.week_start_date,
      week_end_date: week.week_end_date,
      total_reviews: list.length,
      average_rating: rated.length ? Math.round((rated.reduce((s, r) => s + Number(r.rating), 0) / rated.length) * 100) / 100 : null,
      food_quality_complaints: count.FOOD_QUALITY,
      service_complaints: count.SERVICE,
      delivery_complaints: count.DELIVERY,
      cleanliness_complaints: count.CLEANLINESS,
      top_complaint_driver: top,
      suggested_fix: top ? SUGGESTED_FIX[top] : null,
    });
  }
  return out;
}

// =====================================================================================================
// MODEL MODE (14/10) — the models decide, no keyword / hint lists. Turn on with CLASSIFIER_MODE = "model"
// (needs the v2 SetFit model with the FOOD_SAFETY label). Compare with: node test/eval.mjs --mode model
// The only if/else left: who gets alerted for what (policy) and when to ask the LLM.
// =====================================================================================================
const topScore = (o) => (o && typeof o === 'object' ? Math.max(0, ...Object.values(o).map(Number).filter(Number.isFinite)) : null);
export const MODEL_FS_ALERT = 0.5; // SetFit FOOD_SAFETY score that counts as food safety
export const MODEL_FS_ASK = 0.5; // 16/10: 0.3 -> 0.5 with the v4 MiniLM model (compare_v4.py: no review that should alert skips the AI at 0.5 on all 5 test sets; happy 4-5★ skipping the AI 57% -> 66%). v3 is NOT safe above 0.3. Before: ...that is enough to ask the LLM (15/10: 0.1 -> 0.3 with the v3 model: no food-safety review in the 4 test sets skips the AI; happy 4-5★ reviews sent to the LLM 65% -> 47%)
export const MODEL_SURE = 0.8; // SetFit at least this sure -> no LLM needed

export function decideModel(review, model) {
  const hasText = Boolean(String(review.comment || '').trim());
  const rating = review.rating == null ? null : Number(review.rating);
  const categories = hasText ? (model?.categories || []).filter((c) => CATEGORIES.includes(c)) : [];
  let sentiment = SENTIMENTS.includes(model?.sentiment) ? model.sentiment : null;
  if (!sentiment) sentiment = sentimentFromRating(rating) || 'neutral';
  const fs = hasText ? Number(model?.scores?.FOOD_SAFETY ?? ((model?.categories || []).includes('FOOD_SAFETY') ? 1 : 0)) : 0;

  let severity = null;
  if (fs >= MODEL_FS_ALERT) severity = 'critical';
  else if (hasText && rating != null && rating <= 2 && sentiment !== 'positive') severity = 'high';
  else if (hasText && sentiment === 'negative' && categories.some((c) => c === 'FOOD_QUALITY' || c === 'CLEANLINESS')) severity = 'warning';
  const route = severity ? ROUTE[severity] : [];

  const why = [];
  if (rating != null) why.push(`${rating}★`);
  why.push(sentiment);
  if (categories.length) why.push(categories.join(', '));
  if (severity === 'critical') why.push(`food-safety: model ${fs.toFixed(2)}`);
  const names = { outlet: 'Outlet', cs: 'CS', ops: 'HOD' };
  if (route.length) why.push(`→ ${route.map((r) => names[r]).join(', ')}`);
  return {
    row: { review_id: review.id, categories, sentiment, flagged_items: [], summary_reason: why.join(' · '), requires_alert: Boolean(severity) },
    severity,
    route,
    safetyFound: [],
    fallbackSeverity: severity,
    fsScore: fs,
  };
}

// When to ask the LLM: EVERY review with text (14/10). The only reviews it skipped before were happy 4-5★ ones, and
// holdout2 showed the problem: a long happy review with a dirty-toilet complaint at the end was skipped. No gate = no
// gate misses. SetFit is still used: its reading is stored, and it decides alone when the AI is down (fallback).
export function needsJudgmentModel(review) {
  return String(review.comment || '').trim() ? ['AI reads every review'] : [];
}

// (gate used until 14/10 — skipped happy 4-5★ reviews SetFit was sure about; kept for reference, not used)
export function needsJudgmentModelGated(review, model, fast) {
  if (!String(review.comment || '').trim()) return [];
  const sentSure = topScore(model?.sentiment_scores);
  const clearlyFine = review.rating != null && Number(review.rating) >= 4 && fast.row.sentiment === 'positive' &&
    fast.fsScore < MODEL_FS_ASK && (sentSure == null || sentSure >= MODEL_SURE);
  return clearlyFine ? [] : ['not clearly fine'];
}

// (previous, more detailed gate — kept for reference, not used)
export function needsJudgmentModelDetailed(review, model, fast) {
  if (!String(review.comment || '').trim()) return [];
  const rating = review.rating == null ? null : Number(review.rating);
  const why = [];
  if (fast.fsScore >= MODEL_FS_ASK) why.push('model: possible food safety');
  if (rating == null || rating <= 3) why.push('rating 3 or lower / none');
  if (rating != null && rating >= 4 && fast.row.sentiment === 'negative') why.push('high rating, negative text');
  const cat = topScore(model?.scores);
  const sent = topScore(model?.sentiment_scores);
  if ((cat != null && cat < MODEL_SURE) || (sent != null && sent < MODEL_SURE)) why.push('model not sure');
  return why;
}

// ---------- HYBRID gate (14/10): SetFit decides most reviews alone, the LLM only reads the ones that need it ----------
// Reviews come in ~2-3 a day, so every LLM call is its own GPU wake-up: skipping the clearly-fine ones saves real money.
// SetFit alone decides a review only when ALL of these hold — otherwise the LLM reads it:
//   4-5★ · SetFit sure it's positive · ~no food-safety signal · short (a long happy review can hide a complaint)
export const HYBRID_MAX_WORDS = 20;
const wordCount = (text) => {
  const t = String(text || '').trim();
  const cjk = (t.match(/[\u3040-\u30ff\u3400-\u9fff]/gu) || []).length; // Chinese/Japanese: ~2 characters per word
  return t.split(/\s+/).filter(Boolean).length + Math.floor(cjk / 2);
};
// 16/10: words that make a happy review a mixed one ("Pizza great as always. Small fly in my drink though", 5★, SetFit
// food safety 0.29 — skipped by the gate before) and plain complaint words SetFit sometimes reads as happy ("Pizza dry
// and tasteless, very disappointed", 5★). Used ONLY to decide whether the AI reads a review, never to classify it.
// Test sets (940 reviews): sends 16 more happy reviews to the AI, and no review expecting an alert skips it any more.
export const CONTRAST_RE = /\b(but|though|tho|however|except|unfortunately|only issue|wish|tapi|cuma|cumanya|kecuali|sayang|malangnya|walaupun|lain kali)\b|但|可是|不过|就是|可惜/i;
export const COMPLAINT_RE = /disappoint|tasteless|\bbland|\bdry\b|\bcold\b|\blate\b|\bslow|dirty|wrong|missing|kecewa|teruk|lambat|sejuk|salah|tak sedap|失望|难吃/i;
// 16/10: very short 3★ reviews ("ok", "Biasa je", "Normal", "Ok la") — SetFit alone when it is sure they're neutral
export const HYBRID_MID_MAX_WORDS = 3;
export const HYBRID_NEUTRAL_MAX_WORDS = 8; // 19/10: short neutral 4-5★ reviews SetFit is sure about skip the AI
export const MODEL_SURE_MID = 0.9;
export const MODEL_FS_MID = 0.1;
export function needsJudgmentHybrid(review, model, fast) {
  const text = String(review.comment || '').trim();
  if (!text) return []; // stars only: nothing to read
  const rating = review.rating == null ? null : Number(review.rating);
  const sure = topScore(model?.sentiment_scores);
  const words = wordCount(text);
  const mixed = CONTRAST_RE.test(text);
  if (rating === 3 && fast.row.sentiment === 'neutral' && sure != null && sure >= MODEL_SURE_MID &&
    fast.fsScore < MODEL_FS_MID && words <= HYBRID_MID_MAX_WORDS && !mixed) return [];
  // 19/10: short 4-5★ reviews SetFit is sure are neutral ("Liked it", "Would order again", "Love the pepperoni"):
  // SetFit alone, like the sure positive ones — no contrast or complaint words, no food-safety signal.
  if (rating != null && rating >= 4 && fast.row.sentiment === 'neutral' && sure != null && sure >= MODEL_SURE &&
    fast.fsScore < MODEL_FS_ASK && words <= HYBRID_NEUTRAL_MAX_WORDS && !mixed && !COMPLAINT_RE.test(text)) return [];
  const why = [];
  if (rating == null || rating <= 3) why.push('3★ or lower / no rating');
  if (fast.row.sentiment !== 'positive') why.push('SetFit: not positive');
  if (sure == null || sure < MODEL_SURE) why.push('SetFit not sure'); // 5/11: no scores = not sure
  if (fast.fsScore >= MODEL_FS_ASK) why.push('SetFit: possible food safety');
  if (words > HYBRID_MAX_WORDS) why.push('long review');
  if (mixed) why.push('mixed review (but / though / tapi …)');
  if (COMPLAINT_RE.test(text)) why.push('complaint word');
  return why;
}

// Pick the classifier: 'rules' (keywords + hints, default) or 'model' (models only).
// gate (model mode): 'hybrid' (default: SetFit decides the clearly-fine ones) | 'all' (the LLM reads every review)
export const classifier = (mode, gate = 'hybrid') =>
  mode === 'model'
    ? { decide: decideModel, needsJudgment: gate === 'all' ? needsJudgmentModel : needsJudgmentHybrid }
    : { decide, needsJudgment };
