// Copies the files in shared/ into each app, so every app still builds on its own (CRA can't import outside src/).
// The copies are git-ignored: edit shared/, never the copies. Runs automatically from each app's package.json
// (postinstall, prebuild, predev/prestart, pretest), or by hand from the repo root: node scripts/sync-shared.mjs
// With an app name (as the app scripts call it, from inside the app folder) only that app is synced.
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// file in shared/ -> where it goes in each app (relative to the app folder)
const SPA = { 'i18n.js': 'src/i18n.js', 'AccountMenu.jsx': 'src/AccountMenu.jsx', 'sw.js': 'static/sw.js', 'i18n-check.mjs': 'scripts/i18n-check.mjs', 'sticky.js': 'src/sticky.js', 'platform.js': 'src/platform.js' };
// Worker code shared by the apps that send pushes / talk to Supabase with the service key
const WORKER = { 'webpush.js': 'worker/webpush.js', 'sb-client.js': 'worker/sb-client.js' };
const APPS = {
  hub: { 'i18n.js': 'src/i18n.js', 'sw.js': 'static/sw.js', 'i18n-check.mjs': 'scripts/i18n-check.mjs', 'sticky.js': 'src/sticky.js', 'platform.js': 'src/platform.js' },
  uptime: { ...SPA, 'sw.js': 'public/sw.js', 'webpush.js': 'worker/webpush.js' },
  review: { ...SPA, ...WORKER },
  grn: { ...SPA, ...WORKER },
  maintenance: { ...SPA, ...WORKER },
  exception: { ...SPA, ...WORKER },
};

const only = process.argv[2];
for (const [app, files] of Object.entries(APPS)) {
  if (only && only !== app) continue;
  for (const [src, dest] of Object.entries(files)) {
    const to = path.join(root, app, dest);
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(path.join(root, 'shared', src), to);
  }
}
if (only && !APPS[only]) { console.error(`sync-shared: unknown app "${only}"`); process.exit(1); }
