// Lists every file in the repo that names a personal account or address, grouped by what has to happen to it when
// the platform moves to company accounts (see MIGRATION.md). Read-only.   npm run account-refs
import { execFileSync } from 'node:child_process';

// Account-bound names: Cloudflare workers.dev subdomain, personal domain, Modal workspace, Supabase project ref.
const NAMES = ['fazdagroll', 'mipelysium', 'mip-s--', 'yqigynppqmhmsohwrdof'];

const files = execFileSync('git', ['grep', '-I', '-c', '-F', ...NAMES.flatMap((n) => ['-e', n]), '--', '.', ':!*package-lock.json'],
  { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map((l) => { const i = l.lastIndexOf(':'); return [l.slice(0, i), +l.slice(i + 1)]; });

const groups = [
  ['Live config (change these; npm run check:config keeps the copies in step)', (f) => /(^|\/)wrangler\.jsonc$|^shared\/platform\.js$|^hub\/static\/nav\.js$/.test(f)],
  ['Outlet agent files (repoint with npm run outlet-hosts, then reinstall at the outlet)', (f) => f.startsWith('hub/static/f/') || f.startsWith('hub/static/a/')],
  ['Scripts, SQL and Modal source', (f) => /\.(py|ps1|mjs|js|jsx|cmd|sql)$/.test(f)],
  ['Docs (update the text)', () => true],
];
const seen = new Set();
for (const [title, test] of groups) {
  const hit = files.filter(([f]) => !seen.has(f) && test(f));
  if (!hit.length) continue;
  hit.forEach(([f]) => seen.add(f));
  console.log(`\n${title}: ${hit.length} file(s)`);
  if (title.startsWith('Outlet')) {
    const outlets = new Set(hit.map(([f]) => f.split('/')[4]).filter(Boolean));
    console.log(`  ${outlets.size} outlet folders under hub/static/f/2g9br4/ (details: npm run outlet-hosts)`);
  } else for (const [f, n] of hit) console.log(`  ${f} (${n})`);
}
