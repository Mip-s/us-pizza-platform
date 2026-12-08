// Review Watcher test set scorer (14/10) — runs test/review_cases.json through the real pipeline and scores
// the alert each review ends with, per review type.
//
//   node test/eval.mjs               SetFit + rules + AI check   (needs SETFIT_API_KEY and MODAL_LLM_KEY)
//   node test/eval.mjs --no-ai       SetFit + rules only         (needs SETFIT_API_KEY)
//   node test/eval.mjs --rules-only  rules only, no network (sentiment from the stars) — quick sanity check
//   add --set holdout  to score the HOLDOUT set (review_cases_holdout.json: never used for tuning) — the honest score
//   add --mode model   models only, no keyword/hint lists (needs the v2 SetFit model with FOOD_SAFETY)
//   add --gate all     (model mode) the LLM reads every review; default hybrid = SetFit alone decides clearly-fine ones
//   add --size 50 [--part 1..4]  only a fixed, stratified 50-review slice of the set (saves neurons)
//   add --provider workers-ai | modal   which LLM does the AI check (default: LLM_PROVIDER in wrangler.jsonc).
//       workers-ai runs through wrangler's getPlatformProxy (same env.AI binding as the Worker): needs `npx wrangler login`,
//       no MODAL_LLM_KEY. Results go to eval_results_<set>_workers-ai.json so the Modal results are kept for comparison.
//
// PowerShell:  $env:SETFIT_API_KEY="..."; $env:MODAL_LLM_KEY="..."; node test/eval.mjs
// URLs and model come from wrangler.jsonc (override with SETFIT_API_URL / MODAL_LLM_URL / MODAL_LLM_MODEL).
// Results are also written to test/eval_results.json. The AI's first call may wait a few minutes (GPU cold start).

import { readFileSync, writeFileSync } from 'node:fs';
import { classifier, decideFromAi, sentimentFromRating } from '../worker/rules.js';
import { callModel } from '../worker/classify.js';
import { judgeReviews } from '../worker/judge.js';

const here = new URL('.', import.meta.url);
const args = new Set(process.argv.slice(2));
const rulesOnly = args.has('--rules-only');
const useAi = !rulesOnly && !args.has('--no-ai');
const argv = process.argv.slice(2);
const setName = argv.includes('--set') ? argv[argv.indexOf('--set') + 1] : 'main';
const casesFile = setName === 'main' ? 'review_cases.json' : `review_cases_${setName}.json`; // --set holdout | holdout2 | …
const mode = argv.includes('--mode') ? argv[argv.indexOf('--mode') + 1] : 'rules'; // rules | model
const gate = argv.includes('--gate') ? argv[argv.indexOf('--gate') + 1] : 'hybrid'; // model mode: hybrid | all
const { decide, needsJudgment } = classifier(mode, gate);

const wrangler = readFileSync(new URL('../wrangler.jsonc', here), 'utf8');
const v = (name) => process.env[name] || (wrangler.match(new RegExp(`"${name}"\\s*:\\s*"([^"]*)"`)) || [])[1] || '';
const env = {
  SETFIT_API_URL: v('SETFIT_API_URL'), SETFIT_API_KEY: process.env.SETFIT_API_KEY,
  MODAL_LLM_URL: v('MODAL_LLM_URL'), MODAL_LLM_MODEL: v('MODAL_LLM_MODEL'), MODAL_LLM_KEY: process.env.MODAL_LLM_KEY,
  LLM_DISABLE_THINKING: v('LLM_DISABLE_THINKING'),
  LLM_PROVIDER: argv.includes('--provider') ? argv[argv.indexOf('--provider') + 1] : v('LLM_PROVIDER') || 'modal',
  WORKERS_AI_MODEL: v('WORKERS_AI_MODEL'),
};
const wai = env.LLM_PROVIDER === 'workers-ai';
let proxy = null;
if (useAi && wai) {
  const { getPlatformProxy } = await import('wrangler');
  const { fileURLToPath } = await import('node:url');
  proxy = await getPlatformProxy({ configPath: fileURLToPath(new URL('../wrangler.jsonc', here)), remoteBindings: true });
  env.AI = proxy.env.AI;
  if (!env.AI) { console.error('No AI binding in wrangler.jsonc'); process.exit(1); }
}
if (!rulesOnly && !env.SETFIT_API_KEY) { console.error('Set SETFIT_API_KEY (or use --rules-only)'); process.exit(1); }
if (useAi && !wai && !env.MODAL_LLM_KEY) { console.error('Set MODAL_LLM_KEY (or use --no-ai / --provider workers-ai)'); process.exit(1); }

const all = JSON.parse(readFileSync(new URL(`./${casesFile}`, here), 'utf8')).cases;
// 15/10: --size 50 [--part 2] = score a 50-review slice to save Workers AI neurons. Slices are stratified (every
// slice gets its share of food safety, high, warning, …) and fixed, so part 1-4 of a 200 set never overlap.
const size = argv.includes('--size') ? Number(argv[argv.indexOf('--size') + 1]) : 0;
const parts = size > 0 ? Math.max(1, Math.ceil(all.length / size)) : 1;
const part = Math.min(Math.max(argv.includes('--part') ? Number(argv[argv.indexOf('--part') + 1]) : 1, 1), parts);
const seen = new Map();
const cases = all.filter((c) => {
  const k = String(c.expect);
  const i = seen.get(k) || 0;
  seen.set(k, i + 1);
  return i % parts === part - 1;
});
if (parts > 1) console.log(`Slice ${part} of ${parts}: ${cases.length} of ${all.length} reviews`);
const reviews = cases.map((c) => ({ id: c.id, rating: c.rating, comment: c.comment, platform: 'google' }));

// 1) fast pass: SetFit (or stars only) + rules
const withText = reviews.filter((r) => r.comment.trim());
const preds = new Map();
if (rulesOnly) {
  for (const r of withText) preds.set(r.id, { categories: [], sentiment: sentimentFromRating(r.rating) || 'neutral' });
} else {
  for (let i = 0; i < withText.length; i += 50) {
    const chunk = withText.slice(i, i + 50);
    const out = await callModel(env, chunk.map((r) => r.comment.trim()));
    chunk.forEach((r, j) => preds.set(r.id, out[j]));
  }
}
const fast = new Map(reviews.map((r) => [r.id, decide(r, preds.get(r.id) || null)]));
const reasons = new Map(reviews.map((r) => [r.id, useAi ? needsJudgment(r, preds.get(r.id) || null, fast.get(r.id)) : []]));

// 2) AI check for the hard ones
let answers = new Map();
const hard = reviews.filter((r) => reasons.get(r.id).length);
if (useAi && hard.length) {
  const t0 = Date.now();
  process.stdout.write(`AI check (${wai ? `Workers AI ${env.WORKERS_AI_MODEL || 'default model'}` : 'Modal'}): ${hard.length} of ${reviews.length} reviews${wai ? '' : ' (first call may wait for the GPU)'}… `);
  answers = await judgeReviews(env, hard);
  console.log(`${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

// 3) score
const rows = cases.map((c) => {
  const f = fast.get(c.id);
  const ai = answers.get(c.id);
  const final = ai ? decideFromAi(c, ai, f, { setfitFs: preds.get(c.id)?.scores?.FOOD_SAFETY }) : f;
  const got = final.severity || null;
  // if the AI were down: what the rules alone would alert (the deadline / fallback path)
  const fallback = reasons.get(c.id).length ? f.fallbackSeverity || null : f.severity || null;
  const shouldBeCritical = c.expect === 'critical' || (c.accept || []).includes('critical');
  return {
    id: c.id, type: c.type, rating: c.rating, comment: c.comment, expect: c.expect, got,
    // borderline reviews list other acceptable answers in `accept`
    ok: got === (c.expect || null) || (Array.isArray(c.accept) && c.accept.map((a) => a || null).includes(got)),
    fast: f.severity || null, ai: ai || null, mode,
    setfit: preds.get(c.id) ? { sentiment: preds.get(c.id).sentiment, food_safety: preds.get(c.id).scores?.FOOD_SAFETY ?? null } : null, ai_checked: Boolean(ai), reasons: reasons.get(c.id),
    fallback, fallback_ok: shouldBeCritical ? fallback === 'critical' : fallback !== 'critical',
  };
});
const byType = new Map();
for (const r of rows) {
  if (!byType.has(r.type)) byType.set(r.type, { n: 0, ok: 0 });
  const t = byType.get(r.type);
  t.n++;
  if (r.ok) t.ok++;
}
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');
const okAll = rows.filter((r) => r.ok).length;
const crit = rows.filter((r) => r.expect === 'critical');
const critCaught = crit.filter((r) => r.got === 'critical').length;
const falseCrit = rows.filter((r) => r.got === 'critical' && !r.ok).length;

console.log(`\nSet: ${casesFile} · Classifier: ${mode}${mode === 'model' ? ` (gate: ${gate})` : ''} · Mode: ${rulesOnly ? 'rules only (no network)' : useAi ? `SetFit + AI check (${env.LLM_PROVIDER})` : 'SetFit only'}`);
console.log(`Overall: ${okAll}/${rows.length} correct (${pct(okAll, rows.length)})`);
console.log(`Food safety caught: ${critCaught}/${crit.length} · false food-safety alerts: ${falseCrit}` +
  '');
{
  const fsCheckCrit = crit.filter((r) => r.got === 'fs_check').length;
  const fsCheckOther = rows.filter((r) => r.got === 'fs_check' && r.expect !== 'critical').length;
  const csAdded = rows.filter((r) => r.expect === 'critical' && r.got !== 'critical' && r.got !== 'fs_check' && r.ai && (r.ai.fs_disagree || false)).length;
  console.log(`Sent to CS as "possible food safety": ${fsCheckCrit} real food-safety review(s) (caught by a person) + ${fsCheckOther} other(s)` + (csAdded ? ` · ${csAdded} more flagged on a low-rating alert` : ''));
  console.log(`Food safety caught incl. CS checks: ${critCaught + fsCheckCrit}/${crit.length}`);
}
if (useAi) {
  const fbCaught = rows.filter((r) => (r.expect === 'critical') && r.fallback === 'critical').length;
  const fbFalse = rows.filter((r) => r.fallback === 'critical' && !(r.expect === 'critical' || (r.accept || []).includes('critical'))).length;
  console.log(`If the AI were down (${mode === 'model' ? 'SetFit alone' : 'keyword rules'}, after the 4-min deadline): food safety caught ${fbCaught}/${crit.length} · false food-safety alerts: ${fbFalse}`);
}
const nText = rows.filter((r) => r.comment.trim()).length;
console.log(`AI checked: ${rows.filter((r) => r.ai_checked).length}/${rows.length} · decided by SetFit alone: ${nText - rows.filter((r) => r.reasons.length).length} of ${nText} with text\n`);
console.log('Per type:');
for (const [type, t] of [...byType].sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n)) {
  console.log(`  ${pct(t.ok, t.n).padStart(4)}  ${String(`${t.ok}/${t.n}`).padEnd(5)} ${type}`);
}
const misses = rows.filter((r) => !r.ok);
if (misses.length) {
  console.log('\nMisses:');
  for (const r of misses) {
    console.log(`  ${r.id} [${r.type}] ${r.rating ?? '-'}★ "${r.comment.slice(0, 70)}" — expected ${r.expect || 'none'}, got ${r.got || 'none'}` +
      (r.ai ? ` (AI: ${r.ai.sentiment}${r.ai.food_safety ? ', food safety' : ''}; ${r.ai.summary})` : ' (not AI-checked)') +
      (r.setfit ? ` [SetFit: ${r.setfit.sentiment}${r.setfit.food_safety != null ? `, food safety ${Number(r.setfit.food_safety).toFixed(2)}` : ''}]` : ''));
  }
}
const tag = (useAi && wai ? '_workers-ai' : '') + (parts > 1 ? `_part${part}of${parts}` : '');
writeFileSync(new URL(setName === 'main' ? `./eval_results${tag}.json` : `./eval_results_${setName}${tag}.json`, here), JSON.stringify({ mode: rulesOnly ? 'rules-only' : useAi ? 'ai' : 'no-ai', provider: useAi ? env.LLM_PROVIDER : null, gate, at: new Date().toISOString(), rows }, null, 1));
if (proxy) await proxy.dispose();
