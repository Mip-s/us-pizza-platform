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
  'hair in', 'rambut', 'plastic in', 'piece of plastic', 'found plastic', 'plastik dalam', 'ada plastik', 'jumpa plastik',
  'raw', 'mentah', 'undercooked', 'tak masak', 'expired', 'basi',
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
const findWords = (text, words) => {
  const t = String(text || '').toLowerCase();
  return words.filter((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(w)}${ENDING}(?=$|[^\\p{L}\\p{N}])`, 'u').test(t));
};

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

  const safety = findWords(review.comment, FOOD_SAFETY_WORDS);
  const watch = findWords(review.comment, WATCH_WORDS);
  const rating = review.rating == null ? null : Number(review.rating);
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
    for (const r of list) if (isComplaint(r)) for (const c of r.categories || []) if (c in count) count[c] += 1;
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
