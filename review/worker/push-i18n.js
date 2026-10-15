// Review alert push wording per language (the user's hub language setting, profiles.preferred_language).
// Key = the English template in push.js; English is the key itself. Placeholders like {name} stay as they are.
// The review text itself is never translated.
export const LANGS = ['en', 'ms', 'zh', 'my'];
export const pickLang = (l) => (LANGS.includes(l) ? l : 'en');

const ms = {
  '🚨 Food-safety complaint · {name}': '🚨 Aduan keselamatan makanan · {name}',
  '🔎 Possible food safety, please check · {name}': '🔎 Mungkin isu keselamatan makanan, sila semak · {name}',
  '⚠️ {stars}{platform} review · {name}': '⚠️ Ulasan {stars}{platform} · {name}',
  '📝 {stars}{platform} review · {name}': '📝 Ulasan {stars}{platform} · {name}',
  Review: 'Ulasan', 'Unknown outlet': 'Cawangan tidak diketahui',
  positive: 'positif', neutral: 'neutral', negative: 'negatif',
  FOOD_QUALITY: 'Kualiti makanan', SERVICE: 'Layanan', DELIVERY: 'Penghantaran', PRICE: 'Harga', CLEANLINESS: 'Kebersihan', OTHER: 'Lain-lain',
  'food-safety words: {words}': 'perkataan keselamatan makanan: {words}', 'mentions: {words}': 'menyebut: {words}',
  Outlet: 'Cawangan', CS: 'CS', HOD: 'HOD', 'Menu review': 'Semakan menu',
};
const zh = {
  '🚨 Food-safety complaint · {name}': '🚨 食品安全投诉 · {name}',
  '🔎 Possible food safety, please check · {name}': '🔎 可能涉及食品安全，请核查 · {name}',
  '⚠️ {stars}{platform} review · {name}': '⚠️ {stars}{platform} 评论 · {name}',
  '📝 {stars}{platform} review · {name}': '📝 {stars}{platform} 评论 · {name}',
  Review: '评论', 'Unknown outlet': '未知分店',
  positive: '正面', neutral: '中性', negative: '负面',
  FOOD_QUALITY: '食物质量', SERVICE: '服务', DELIVERY: '外送', PRICE: '价格', CLEANLINESS: '清洁', OTHER: '其他',
  'food-safety words: {words}': '食品安全关键词：{words}', 'mentions: {words}': '提及：{words}',
  Outlet: '分店', CS: '客服', HOD: 'HOD', 'Menu review': '菜单审查',
};
const my = {
  '🚨 Food-safety complaint · {name}': '🚨 အစားအစာ ဘေးကင်းရေး တိုင်ကြားချက် · {name}',
  '🔎 Possible food safety, please check · {name}': '🔎 အစားအစာ ဘေးကင်းရေး ဖြစ်နိုင်၊ စစ်ဆေးပါ · {name}',
  '⚠️ {stars}{platform} review · {name}': '⚠️ {stars}{platform} သုံးသပ်ချက် · {name}',
  '📝 {stars}{platform} review · {name}': '📝 {stars}{platform} သုံးသပ်ချက် · {name}',
  Review: 'သုံးသပ်ချက်', 'Unknown outlet': 'အမည်မသိ ဆိုင်ခွဲ',
  positive: 'အပြုသဘော', neutral: 'ကြားနေ', negative: 'အနုတ်လက္ခဏာ',
  FOOD_QUALITY: 'အစားအစာ အရည်အသွေး', SERVICE: 'ဝန်ဆောင်မှု', DELIVERY: 'ပို့ဆောင်မှု', PRICE: 'စျေးနှုန်း', CLEANLINESS: 'သန့်ရှင်းမှု', OTHER: 'အခြား',
  'food-safety words: {words}': 'အစားအစာ ဘေးကင်းရေး စကားလုံးများ- {words}', 'mentions: {words}': 'ဖော်ပြချက်- {words}',
  Outlet: 'ဆိုင်ခွဲ', CS: 'CS', HOD: 'HOD', 'Menu review': 'မီနူး ပြန်လည်သုံးသပ်ရန်',
};
const STRINGS = { ms, zh, my };

export function tr(lang, en, vars) {
  let s = (lang !== 'en' && STRINGS[lang]?.[en]) || en;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
}

// summary_reason (rules.js, English): "2★ · negative · FOOD_QUALITY, SERVICE · food-safety words: basi · → Outlet, CS, HOD"
export function reasonText(s, lang) {
  if (!s || lang === 'en') return s;
  const T = (en, vars) => tr(lang, en, vars);
  return s
    .split(' · ')
    .map((part) => {
      if (['positive', 'neutral', 'negative'].includes(part)) return T(part);
      let m = part.match(/^food-safety words: (.*)$/);
      if (m) return T('food-safety words: {words}', { words: m[1] });
      m = part.match(/^mentions: (.*)$/);
      if (m) return T('mentions: {words}', { words: m[1] });
      m = part.match(/^→ (.*)$/);
      if (m) return `→ ${m[1].split(', ').map((n) => T(n)).join(', ')}`;
      if (/^[A-Z_]+(, [A-Z_]+)*$/.test(part)) return part.split(', ').map((c) => T(c)).join(', ');
      return part;
    })
    .join(' · ');
}
