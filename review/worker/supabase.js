// Minimal Supabase REST (PostgREST) client for the review_watcher schema, using the service key.
import { net } from './net.js';

export const SCHEMA = 'review_watcher';

export function sb(env, { schema = SCHEMA } = {}) {
  const base = `${env.SUPABASE_URL}/rest/v1`;
  const headers = (extra = {}) => ({
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'Accept-Profile': schema, // which schema to read from
    'Content-Profile': schema, // which schema to write to
    ...extra,
  });

  async function call(method, path, body, extra) {
    const res = await net(env)(`${base}/${path}`, {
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
    // Insert rows; returns inserted rows. onConflict = column list for upsert.
    insert: (table, rows, { onConflict, ignoreDuplicates = false } = {}) =>
      call(
        'POST',
        `${table}${onConflict ? `?on_conflict=${onConflict}` : ''}`,
        rows,
        {
          Prefer: [
            'return=representation',
            onConflict ? (ignoreDuplicates ? 'resolution=ignore-duplicates' : 'resolution=merge-duplicates') : null,
          ]
            .filter(Boolean)
            .join(','),
        }
      ),
    patch: (path, body) => call('PATCH', path, body, { Prefer: 'return=minimal' }),
    del: (path) => call('DELETE', path, undefined, { Prefer: 'return=minimal' }),
  };
}

// Same client, but for tables in the public schema (outlets, managers, push_subscriptions).
export const sbPublic = (env) => sb(env, { schema: 'public' });
