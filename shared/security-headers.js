// Browser security headers for every page and API answer (15/12/2026).
//
// Used in two places so every response gets them:
//   - worker.js adds them to everything the Worker answers (APIs and the app pages under /uptime, /review, ...)
//   - scripts/build-all.mjs writes them into dist/_headers for the hub's static files (served without the Worker)
//
// What each one does, in short:
//   Content-Security-Policy   the page may only run our own scripts and talk to our own site + Supabase.
//                             Stops injected scripts from loading code or sending data elsewhere, and stops
//                             other sites from showing our pages inside a frame (clickjacking).
//   Strict-Transport-Security browsers always use https for this site.
//   X-Frame-Options           the same "no framing" rule for older browsers.
//   X-Content-Type-Options    browsers don't guess file types (an upload can't be run as a script).
//   Referrer-Policy           other sites only see our domain, never full page addresses with ?q= etc.
//   Permissions-Policy        no microphone / location / payment access; camera only for our own pages.
//
// If the platform moves to another Supabase project, SUPABASE_URL in shared/platform.js changes and this follows.
import { SUPABASE_URL } from './platform.js';

const supabase = new URL(SUPABASE_URL);

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // charts and React set inline styles
  "img-src 'self' data: blob:", // photo previews before upload are blob: URLs
  "font-src 'self' data:",
  `connect-src 'self' ${supabase.origin} wss://${supabase.host}`, // Supabase API + live updates (maintenance)
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
};

// A copy of the response with the headers added (headers the app already set are kept)
export function withSecurityHeaders(response) {
  // WebSocket upgrades and opaque responses can't be changed
  if (!response || response.status === 101 || response.webSocket) return response;
  const res = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!res.headers.has(k)) res.headers.set(k, v);
  return res;
}

// Port of the monitor setup helper (hub/static/a/2g9br4/helper.ps1), which answers only on the POS's own 127.0.0.1
export const SETUP_HELPER = 'http://127.0.0.1:47615';

// The same headers as a dist/_headers block for every static file. The setup pages under /a/ use one small inline
// script, so there the policy also allows inline scripts (those pages have no login or data), and the monitor setup
// page may talk to the helper running on the same PC.
export function headersFile() {
  const lines = ['/*', ...Object.entries(SECURITY_HEADERS).map(([k, v]) => `  ${k}: ${v}`), ''];
  const a = CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace("connect-src 'self'", `connect-src 'self' ${SETUP_HELPER}`);
  lines.push('/a/*', '  ! Content-Security-Policy', `  Content-Security-Policy: ${a}`, '');
  return lines.join('\n');
}
