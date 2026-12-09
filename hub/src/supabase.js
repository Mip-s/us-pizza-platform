import { createClient } from '@supabase/supabase-js';
import { clearCache } from './sticky.js';

// Public values only (same as the uptime dashboard). Safe to ship in the browser:
// Row Level Security protects the data. NEVER put the Supabase secret / service-role
// key here — anything in src/ ends up in the public JavaScript bundle.
export const SUPABASE_URL = 'https://yqigynppqmhmsohwrdof.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_uYlMQegmT74Y3IgEf8E7wg_pA2fPBjq';

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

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
