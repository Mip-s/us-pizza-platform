import { createClient } from '@supabase/supabase-js';

// Public values only (same project + key as the hub, so the hub login is shared on the same site).
export const supabase = createClient(
  'https://yqigynppqmhmsohwrdof.supabase.co',
  'sb_publishable_uYlMQegmT74Y3IgEf8E7wg_pA2fPBjq'
);

// Maintenance Tracker tables (schema must be listed under Data API → Exposed schemas)
export const mt = () => supabase.schema('maintenance_tracker');

export const HUB_URL = 'https://us-pizza-operations.fazdagroll.workers.dev/';
