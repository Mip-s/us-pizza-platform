// Minimal Supabase REST (PostgREST) client using the service key, shared by the review, maintenance, grn and exception
// Workers. Copied into <app>/worker/sb-client.js by scripts/sync-shared.mjs: edit this file, never the copies.
// Each app's worker/supabase.js picks its own default schema: sb(env) = the app's schema, sbPublic(env) = public.
// fetcher: review passes its request-budget wrapper (net.js); everyone else the plain fetch.
export function sbClient(env, { schema, fetcher = (...a) => fetch(...a) }) {
  const base = `${env.SUPABASE_URL}/rest/v1`;
  const headers = (extra = {}) => ({
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'Accept-Profile': schema, // which schema to read from
    'Content-Profile': schema, // which schema to write to
    ...extra,
  });

  async function call(method, path, body, extra) {
    const res = await fetcher(`${base}/${path}`, {
      method,
      headers: headers({ 'Content-Type': 'application/json', ...extra }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Supabase ${method} ${path.split('?')[0]}: ${res.status} ${await res.text()}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  return {
    call,
    get: (path) => call('GET', path),
    // every row of a query, 1000 at a time (PostgREST's row cap): one request per 1000 rows
    async all(path, pageSize = 1000) {
      const out = [];
      for (let from = 0; ; from += pageSize) {
        const rows = await call('GET', path, undefined, { Range: `${from}-${from + pageSize - 1}` });
        out.push(...rows);
        if (rows.length < pageSize) return out;
      }
    },
    rpc: (fn, args = {}) => call('POST', `rpc/${fn}`, args),
    insert: (table, rows) => call('POST', table, rows, { Prefer: 'return=minimal' }),
    insertReturning: (table, rows) => call('POST', table, rows, { Prefer: 'return=representation' }),
    // Upsert: ignore = keep existing rows (resolution=ignore-duplicates), else update them (merge-duplicates)
    upsert: (table, rows, onConflict, { ignore = false } = {}) =>
      call('POST', `${table}?on_conflict=${onConflict}`, rows, {
        Prefer: `return=minimal,resolution=${ignore ? 'ignore-duplicates' : 'merge-duplicates'}`,
      }),
    patch: (path, body) => call('PATCH', path, body, { Prefer: 'return=minimal' }),
    del: (path) => call('DELETE', path, undefined, { Prefer: 'return=minimal' }),
    // delete and return how many rows were removed (PostgREST Content-Range: */N)
    async delCount(path) {
      const res = await fetcher(`${base}/${path}`, { method: 'DELETE', headers: headers({ Prefer: 'return=minimal,count=exact' }) });
      if (!res.ok) throw new Error(`Supabase DELETE ${path.split('?')[0]}: ${res.status} ${await res.text()}`);
      return Number((res.headers.get('Content-Range') || '').split('/')[1]) || 0;
    },
  };
}
