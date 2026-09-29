import { supabase } from './supabase.js';

// Calls a hub API endpoint with the signed-in user's Supabase token.
// If the API says the session is no longer valid (401: token expired, or the session was ended —
// e.g. "Sign out" in a module or on another device), refresh the token once and retry.
// If that doesn't fix it, sign out on this device: the hub then shows the sign-in page, not an error.
async function call(method, path, payload) {
  const send = async () => {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    return fetch(path, {
      method,
      headers: {
        ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  };

  const endSession = async () => {
    await supabase.auth.signOut({ scope: 'local' }); // AuthProvider switches to the sign-in page
    throw new Error('signed_out');
  };

  let res = await send();
  if (res.status === 401) {
    const { error } = await supabase.auth.refreshSession();
    if (error) return endSession();
    res = await send();
    if (res.status === 401) return endSession();
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

// GET a hub API endpoint
export const apiGet = (path) => call('GET', path);

// POST / PATCH / DELETE a hub API endpoint
export const apiSend = (method, path, payload) => call(method, path, payload);
