import { createClient } from '@supabase/supabase-js';

// Public values only (same as the uptime dashboard). Safe to ship in the browser:
// Row Level Security protects the data. NEVER put the Supabase secret / service-role
// key here — anything in src/ ends up in the public JavaScript bundle.
export const SUPABASE_URL = 'https://yqigynppqmhmsohwrdof.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_uYlMQegmT74Y3IgEf8E7wg_pA2fPBjq';

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
