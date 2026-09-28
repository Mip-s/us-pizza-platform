// Minimal Supabase REST (PostgREST) client using the service key. Default schema: grn_chaser.

export function sb(env, { schema = 'grn_chaser' } = {}) {
  const base = `${env.SUPABASE_URL}/rest/v1`;
  const headers = (extra = {}) => ({
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'Accept-Profile': schema,
    'Content-Profile': schema,
    ...extra,
  });

  async function call(method, path, body, extra) {
    const res = await fetch(`${base}/${path}`, {
      method,
      headers: headers({ 'Content-Type': 'application/json', ...extra }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Supabase ${method} ${path.split('?')[0]}: ${res.status} ${await res.text()}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  return {
    get: (path) => call('GET', path),
    rpc: (fn, args = {}) => call('POST', `rpc/${fn}`, args),
    insert: (table, rows) => call('POST', table, rows, { Prefer: 'return=minimal' }),
    patch: (path, body) => call('PATCH', path, body, { Prefer: 'return=minimal' }),
  };
}

export const sbPublic = (env) => sb(env, { schema: 'public' });
