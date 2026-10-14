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
// A safety word counts as negated when one of these is one of the 2 words just before it, in the same clause.
export const NEGATORS = ['no', 'not', 'never', 'without', 'zero', 'none', 'nothing', "isn't", "wasn't", "weren't", "didn't", "don't", 'free',
  'tak', 'tk', 'x', 'tiada', 'takde', 'takda', 'tidak', 'bukan', 'tanpa', 'xde', 'xda', 'tade'];
const NEG_SET = new Set(NEGATORS);
// Chinese has no spaces between words: these are matched inside the text, negated by 没/不/无/沒/無 just before.
export const FOOD_SAFETY_CJK = ['头发', '頭髮', '蟑螂', '虫子', '蟲子', '苍蝇', '蒼蠅', '没熟', '沒熟', '生的', '拉肚子', '肚子痛', '食物中毒', '呕吐', '嘔吐', '变质', '變質', '发霉', '發霉', '过期', '過期', '塑料', '塑膠'];
const CJK_NEG = /[没不无沒無]$/u;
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
      const before = clause.split(/[^\p{L}\p{N}']+/u).filter(Boolean).slice(-2);
      if (!before.some((b) => NEG_SET.has(b))) allNeg = false;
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

  // Menu team: recommended when a negative review is about the food or price (no channel yet)
  const menu = Boolean(severity) && sentiment === 'negative' && categories.some((c) => c === 'FOOD_QUALITY' || c === 'PRICE');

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
export const ROUTE = { critical: ['outlet', 'cs', 'ops'], high: ['outlet', 'cs'], warning: ['outlet'] };

// ---------- which reviews the AI (LLM) double-checks (14/10) ----------
// Easy reviews stay with SetFit; these need judgment. Returns the reasons (empty = no AI check).
export const LOW_CONFIDENCE = 0.6;
// Complaint words that shouldn't appear in a truly positive review -> sarcasm / mixed ("Thanks for the burnt pizza")
export const COMPLAINT_HINTS = ['burnt', 'burned', 'hangus', 'soggy', 'lembik', 'dry', 'kering', 'hard', 'keras', 'tasteless', 'bland', 'tawar',
  'salty', 'masin', 'oily', 'berminyak', 'rubbery', 'plastic', 'stale', 'terrible', 'worst', 'awful', 'disgusting', 'teruk', 'hampeh',
  'wrong', 'salah', 'forgot', 'lupa', 'waited', 'tunggu', 'filthy', 'smelly'];
const SARCASM_EMOJI = /[🙄😒🤡😂🤣👏]/u;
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
  const top = (o) => (o && typeof o === 'object' ? Math.max(0, ...Object.values(o).map(Number).filter(Number.isFinite)) : null);
  const catTop = top(model?.scores);
  const sentTop = top(model?.sentiment_scores);
  if ((catTop != null && catTop < LOW_CONFIDENCE) || (sentTop != null && sentTop < LOW_CONFIDENCE)) why.push('low confidence');
  return why;
}

// ---------- decision from the AI check ----------
// ai: { categories, complaint_categories, sentiment, food_safety, food_safety_evidence, sarcastic, spam, summary }
// Same alert policy as decide(), but on the AI's reading of the review (negation, sarcasm, mixed reviews).
export function decideFromAi(review, ai, fast) {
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
  // warning: a cleanliness complaint ("food great, but the floor was filthy"), or a food complaint unless the customer is
  // clearly happy overall (a minor gripe in a positive review is no alert)
  else if (!spam && (complaints.includes('CLEANLINESS') || (sentiment !== 'positive' && complaints.includes('FOOD_QUALITY')))) severity = 'warning';
  const route = severity ? ROUTE[severity] : [];
  const menu = Boolean(severity) && complaints.some((c) => c === 'FOOD_QUALITY' || c === 'PRICE');

  const watch = findWords(review.comment, WATCH_WORDS);
  const safety = ai.food_safety ? fast.safetyFound : [];
  const why = [];
  if (rating != null) why.push(`${rating}★`);
  why.push(sentiment);
  if (categories.length) why.push(categories.join(', '));
  if (ai.food_safety) why.push(`food-safety words: ${safety.length ? safety.join(', ') : 'AI'}`);
  else if (watch.length) why.push(`mentions: ${watch.join(', ')}`);
  if (spam) why.push('spam / not about us');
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
      requires_alert: Boolean(severity),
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
