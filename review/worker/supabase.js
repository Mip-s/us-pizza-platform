// Supabase REST client for the review_watcher schema (code in shared/sb-client.js). Requests go through net.js
// (the per-run request budget). Review's insert returns the inserted rows and takes { onConflict, ignoreDuplicates }.
import { net } from './net.js';
import { sbClient } from './sb-client.js';

export const SCHEMA = 'review_watcher';

export function sb(env, { schema = SCHEMA } = {}) {
  const c = sbClient(env, { schema, fetcher: (...a) => net(env)(...a) });
  return {
    get: c.get,
    // Insert rows; returns inserted rows. onConflict = column list for upsert.
    insert: (table, rows, { onConflict, ignoreDuplicates = false } = {}) =>
      c.call('POST', `${table}${onConflict ? `?on_conflict=${onConflict}` : ''}`, rows, {
        Prefer: [
          'return=representation',
          onConflict ? (ignoreDuplicates ? 'resolution=ignore-duplicates' : 'resolution=merge-duplicates') : null,
        ]
          .filter(Boolean)
          .join(','),
      }),
    patch: c.patch,
    del: c.del,
  };
}

// Same client, but for tables in the public schema (outlets, managers, push_subscriptions).
export const sbPublic = (env) => sb(env, { schema: 'public' });
