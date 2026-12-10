// Public platform settings for every app's browser code: the ONE place to change them when the platform moves to
// other accounts or another address (see MIGRATION.md). Copied into each app's src/ by scripts/sync-shared.mjs.
// Public values only: Row Level Security protects the data. NEVER put a secret / service-role key here.
// The Worker side reads the same values from the root wrangler.jsonc "vars"; scripts/check-platform-config.mjs
// (run in CI) fails if the two, or hub/static/nav.js, disagree.
export const SUPABASE_URL = 'https://yqigynppqmhmsohwrdof.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_uYlMQegmT74Y3IgEf8E7wg_pA2fPBjq';
// Web push key. Keep the SAME pair after a move, or every phone has to turn alerts on again.
export const VAPID_PUBLIC_KEY = 'BGLP1a0KXimha7M4046OLzimiAVw5rmFca8RGz__XPy-MCaUCQnXhbJ6ep7Mdr2TWESXuezQhndQB_qdyXQdgG0';
// Hub home, only used when an app page is opened outside the hub (old per-app addresses).
export const HUB_URL = 'https://us-pizza-operations.fazdagroll.workers.dev/';

// --- Outlets hidden for now ------------------------------------------------
// Singapore outlets taken off EVERY module for now (mip 7/12 uptime, 10/12 hub + GRN / Exception / Maintenance /
// Review): not shown in lists, counts or filters, and no alerts / chases / pushes for them. Their data and the
// Supabase monitored flags are left alone, so setting this to false brings everything back as it was.
// Browser code reads it from its src/platform.js copy; Workers import shared/platform.js directly.
export const HIDE_SINGAPORE = true;

export function isHiddenOutlet(o) {
  if (!HIDE_SINGAPORE || !o) return false;
  return /^SG/i.test(String(o.code || '')) || /^(SG|SGP|Singapore)$/i.test(String(o.country || '')) || /^Singapore$/i.test(String(o.region || ''));
}
