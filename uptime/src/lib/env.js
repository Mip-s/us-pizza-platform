// Supabase client, URLs and keys shared by the whole page.
import { createClient } from '@supabase/supabase-js';

export const SUPABASE_URL = import.meta.env.REACT_APP_SUPABASE_URL;
export const SUPABASE_ANON_KEY = import.meta.env.REACT_APP_SUPABASE_ANON_KEY;
export const VAPID_PUBLIC_KEY = import.meta.env.REACT_APP_VAPID_PUBLIC_KEY;
export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// The app lives under /uptime (vite.config.js base). API + files use this base ('/uptime', no trailing slash).
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');
// Inside the hub the URL path starts with /uptime -> show a way back to the hub home.
export const IN_HUB = window.location.pathname.startsWith('/uptime');
export const hubHome = IN_HUB ? '/' : 'https://us-pizza-operations.fazdagroll.workers.dev/';

// Converts a base64url VAPID key into the Uint8Array format the Push API expects.
export function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  return Uint8Array.from([...rawData].map((char) => char.charCodeAt(0)));
}
