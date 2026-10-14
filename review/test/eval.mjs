// Review Watcher test set scorer (14/10) — runs test/review_cases.json through the real pipeline and scores
// the alert each review ends with, per review type.
//
//   node test/eval.mjs               SetFit + rules + AI check   (needs SETFIT_API_KEY and MODAL_LLM_KEY)
//   node test/eval.mjs --no-ai       SetFit + rules only         (needs SETFIT_API_KEY)
//   node test/eval.mjs --rules-only  rules only, no network (sentiment from the stars) — quick sanity check
//
// PowerShell:  $env:SETFIT_API_KEY="..."; $env:MODAL_LLM_KEY="..."; node test/eval.mjs
// URLs and model come from wrangler.jsonc (override with SETFIT_API_URL / MODAL_LLM_URL / MODAL_LLM_MODEL).
// Results are also written to test/eval_results.json. The AI's first call may wait a few minutes (GPU cold start).

import { readFileSync, writeFileSync } from 'node:fs';
import { decide, needsJudgment, decideFromAi, sentimentFromRating } from '../worker/rules.js';
import { callModel } from '../worker/classify.js';
import { judgeReviews } from '../worker/judge.js';

const here = new URL('.', import.meta.url);
const args = new Set(process.argv.slice(2));
const rulesOnly = args.has('--rules-only');
const useAi = !rulesOnly && !args.has('--no-ai');

const wrangler = readFileSync(new URL('../wrangler.jsonc', here), 'utf8');
const v = (name) => process.env[name] || (wrangler.match(new RegExp(`"${name}"\\s*:\\s*"([^"]*)"`)) || [])[1] || '';
const env = {
  SETFIT_API_URL: v('SETFIT_API_URL'), SETFIT_API_KEY: process.env.SETFIT_API_KEY,
  MODAL_LLM_URL: v('MODAL_LLM_URL'), MODAL_LLM_MODEL: v('MODAL_LLM_MODEL'), MODAL_LLM_KEY: process.env.MODAL_LLM_KEY,
  LLM_DISABLE_THINKING: v('LLM_DISABLE_THINKING'),
};
if (!rulesOnly && !env.SETFIT_API_KEY) { console.error('Set SETFIT_API_KEY (or use --rules-only)'); process.exit(1); }
if (useAi && !env.MODAL_LLM_KEY) { console.error('Set MODAL_LLM_KEY (or use --no-ai)'); process.exit(1); }

const { cases } = JSON.parse(readFileSync(new URL('./review_cases.json', here), 'utf8'));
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
  process.stdout.write(`AI check: ${hard.length} of ${reviews.length} reviews (first call may wait for the GPU)… `);
  answers = await judgeReviews(env, hard);
  console.log(`${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

// 3) score
const rows = cases.map((c) => {
  const f = fast.get(c.id);
  const ai = answers.get(c.id);
  const final = ai ? decideFromAi(c, ai, f) : f;
  const got = final.severity || null;
  const earlyCritical = reasons.get(c.id).length > 0 && f.severity === 'critical'; // pushed before the AI answered
  return {
    id: c.id, type: c.type, rating: c.rating, comment: c.comment, expect: c.expect, got, ok: got === (c.expect || null),
    fast: f.severity || null, ai: ai || null, ai_checked: Boolean(ai), reasons: reasons.get(c.id),
    false_early_push: earlyCritical && c.expect !== 'critical',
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
const falseCrit = rows.filter((r) => r.got === 'critical' && r.expect !== 'critical').length;

console.log(`\nMode: ${rulesOnly ? 'rules only (no network)' : useAi ? 'SetFit + rules + AI check' : 'SetFit + rules'}`);
console.log(`Overall: ${okAll}/${rows.length} correct (${pct(okAll, rows.length)})`);
console.log(`Food safety caught: ${critCaught}/${crit.length} · false food-safety alerts: ${falseCrit}` +
  (useAi ? ` · early pushes later downgraded: ${rows.filter((r) => r.false_early_push).length}` : ''));
console.log(`AI checked: ${rows.filter((r) => r.ai_checked).length}/${rows.length}\n`);
console.log('Per type:');
for (const [type, t] of [...byType].sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n)) {
  console.log(`  ${pct(t.ok, t.n).padStart(4)}  ${String(`${t.ok}/${t.n}`).padEnd(5)} ${type}`);
}
const misses = rows.filter((r) => !r.ok);
if (misses.length) {
  console.log('\nMisses:');
  for (const r of misses) {
    console.log(`  ${r.id} [${r.type}] ${r.rating ?? '-'}★ "${r.comment.slice(0, 70)}" — expected ${r.expect || 'none'}, got ${r.got || 'none'}` +
      (r.ai ? ` (AI: ${r.ai.sentiment}${r.ai.food_safety ? ', food safety' : ''}; ${r.ai.summary})` : ''));
  }
}
writeFileSync(new URL('./eval_results.json', here), JSON.stringify({ mode: rulesOnly ? 'rules-only' : useAi ? 'ai' : 'no-ai', at: new Date().toISOString(), rows }, null, 1));
