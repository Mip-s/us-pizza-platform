// Supabase REST client for this app (code in shared/sb-client.js). Default schema: maintenance_tracker.
import { sbClient } from './sb-client.js';

export const sb = (env, { schema = 'maintenance_tracker' } = {}) => sbClient(env, { schema });

export const sbPublic = (env) => sb(env, { schema: 'public' });
