import { createClient } from '@supabase/supabase-js';
import { clearCache } from './sticky.js';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, HUB_URL } from './platform.js';

// Public values only (same project + key as the hub, so the hub login is shared on the same site).
export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

export { HUB_URL }; // shared/platform.js

// Signing out also takes THIS device off the signed-out person's alerts (same helper in the hub and every module).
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
