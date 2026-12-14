// Checks that the platform's account-specific settings live in ONE place (shared/platform.js for browser code,
// root wrangler.jsonc "vars" for the Worker) and that the few copies that can't import it still match.
// Run in CI and before/after a move to other accounts (see MIGRATION.md):  node scripts/check-platform-config.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(root, f), 'utf8');
const errors = [];

// shared/platform.js values
const platform = {};
for (const m of read('shared/platform.js').matchAll(/export const (\w+) = '([^']*)'/g)) platform[m[1]] = m[2];
for (const k of ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'VAPID_PUBLIC_KEY', 'HUB_URL'])
  if (!platform[k]) errors.push(`shared/platform.js: ${k} missing`);

// root wrangler.jsonc vars (strip // comments that are not inside strings)
const jsonc = read('wrangler.jsonc').replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*/g, (m, str) => str ?? '');
const vars = JSON.parse(jsonc).vars || {};
const same = { SUPABASE_URL: 'SUPABASE_URL', SUPABASE_PUBLISHABLE_KEY: 'SUPABASE_PUBLISHABLE_KEY', SUPABASE_ANON_KEY: 'SUPABASE_PUBLISHABLE_KEY', VAPID_PUBLIC_KEY: 'VAPID_PUBLIC_KEY' };
for (const [v, p] of Object.entries(same))
  if (vars[v] !== platform[p]) errors.push(`wrangler.jsonc vars.${v} differs from shared/platform.js ${p}`);

// Per-app wrangler.jsonc (local dev only) keep copies of some vars: they must match the root, so an account move
// changes them all (CI fails otherwise).
for (const app of ['hub', 'uptime', 'review', 'grn', 'maintenance', 'exception']) {
  let appVars;
  try {
    appVars = JSON.parse(read(`${app}/wrangler.jsonc`).replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*/g, (m, str) => str ?? '')).vars || {};
  } catch (e) { errors.push(`${app}/wrangler.jsonc: can't parse (${e.message})`); continue; }
  for (const [k, v] of Object.entries(appVars))
    if (k in vars && vars[k] !== v) errors.push(`${app}/wrangler.jsonc vars.${k} differs from root wrangler.jsonc`);
}

// hub/static/nav.js is a plain script (not bundled), so it keeps its own copy
const nav = read('hub/static/nav.js');
const ref = new URL(platform.SUPABASE_URL).hostname.split('.')[0];
if (!nav.includes(`var SUPABASE_URL = '${platform.SUPABASE_URL}'`)) errors.push('hub/static/nav.js SUPABASE_URL differs from shared/platform.js');
if (!nav.includes(`'sb-${ref}-auth-token'`)) errors.push(`hub/static/nav.js TOKEN_KEY should be 'sb-${ref}-auth-token'`);

// No other copy of the Supabase URL / hub address in app code (src/ and worker/; tests and copies of shared/ skipped)
const literals = [platform.SUPABASE_URL, platform.HUB_URL.replace(/\/$/, '')];
const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = path.join(dir, n);
  if (n === 'node_modules' || n === 'test' || n === 'platform.js') return [];
  return statSync(p).isDirectory() ? walk(p) : /\.(m?js|jsx)$/.test(n) ? [p] : [];
});
for (const app of ['hub', 'uptime', 'review', 'grn', 'maintenance', 'exception'])
  for (const sub of ['src', 'worker']) {
    let files = [];
    try { files = walk(path.join(root, app, sub)); } catch { continue; }
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const lit of literals) if (text.includes(lit)) errors.push(`${path.relative(root, f)}: hard-coded ${lit} (import it from platform.js)`);
    }
  }

if (errors.length) { console.error('Platform config check failed:\n- ' + errors.join('\n- ')); process.exit(1); }
console.log('Platform config OK: one Supabase project, VAPID key and hub address (shared/platform.js + wrangler.jsonc vars).');
