import { createClient } from '@supabase/supabase-js';
import { clearCache } from './sticky.js';

// Public values only (same project + key as the hub, so the hub login is shared on the same site).
export const supabase = createClient(
  'https://yqigynppqmhmsohwrdof.supabase.co',
  'sb_publishable_uYlMQegmT74Y3IgEf8E7wg_pA2fPBjq'
);

// Maintenance Tracker tables (schema must be listed under Data API → Exposed schemas)
export const mt = () => supabase.schema('maintenance_tracker');

export const HUB_URL = 'https://us-pizza-operations.fazdagroll.workers.dev/';

// 12/10: signing out also takes THIS device off the signed-out person's alerts (shared outlet phones). Its row in
// public.push_subscriptions is deleted while still signed in (row-level security: own rows only). The browser's
// subscription itself stays, so whoever signs in next on this device is linked to it by the hub without a tap.
// Best effort: never holds up signing out for more than ~3 s. (Same helper in the hub and every module.)
export async function signOutHere() {
  clearCache(); // this device's saved page data (9/12)
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    const sub = reg?.pushManager ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      await Promise.race([
        supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
  } catch {
    /* couldn't tidy up the alerts: still sign out */
  }
  return supabase.auth.signOut({ scope: 'local' });
}
