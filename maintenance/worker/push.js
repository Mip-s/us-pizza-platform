// Web Push for the Maintenance Tracker: tapping opens /maintenance (optionally filtered to the fault).
// Sending code is shared by every app (shared/webpush.js).
import { pushEnabled, pushTo } from './webpush.js';
import { sbPublic } from './supabase.js';

// Send one message to every device of one person. -> number of devices it reached (0 = no alerts enabled)
export async function pushToUser(env, userId, { title, body, tag, urgency = 'normal', url = '/maintenance' }) {
  if (!pushEnabled(env)) return 0;
  const subs = await sbPublic(env).get(`push_subscriptions?select=endpoint,p256dh,auth&user_id=eq.${userId}`);
  return pushTo(env, subs, { title, body, tag, urgency, url }, {
    ttl: 6 * 3600,
    // the phone unsubscribed / reinstalled: forget this subscription (shared table, same rule as the other modules)
    onGone: (endpoint) => sbPublic(env).del(`push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`).catch(() => {}),
  });
}
