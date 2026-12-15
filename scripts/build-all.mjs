// Builds every app and puts the static files together in dist/ for the one Worker:
//   dist/            <- hub/dist
//   dist/uptime/     <- uptime/build (Vite, outDir build)
//   dist/<app>/      <- <app>/dist   (Vite, base '/<app>/')
// Run from the repo root: npm run build   (installs each app's packages first unless --no-install)
import { execSync } from 'node:child_process';
import { cpSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { headersFile } from '../shared/security-headers.js';

const APPS = [
  ['hub', 'dist', ''],
  ['uptime', 'build', 'uptime'],
  ['review', 'dist', 'review'],
  ['maintenance', 'dist', 'maintenance'],
  ['grn', 'dist', 'grn'],
  ['exception', 'dist', 'exception'],
];
const install = !process.argv.includes('--no-install');
const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, CI: 'false' } });

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
for (const [dir, out, mountAt] of APPS) {
  console.log(`\n=== ${dir} ===`);
  if (install || !existsSync(`${dir}/node_modules`)) run('npm ci --no-audit --no-fund', dir);
  run('npm run build', dir);
  cpSync(`${dir}/${out}`, mountAt ? `dist/${mountAt}` : 'dist', { recursive: true });
}
// Security headers (CSP, HSTS, ...) for the static files the Worker doesn't touch: added in front of hub/static/_headers
const own = existsSync('dist/_headers') ? readFileSync('dist/_headers', 'utf8') : '';
writeFileSync('dist/_headers', `${headersFile()}\n${own}`);
console.log('\ndist/ ready');
