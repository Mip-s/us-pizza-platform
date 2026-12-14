// Supabase REST client for this app (code in shared/sb-client.js). Default schema: grn_chaser.
import { sbClient } from './sb-client.js';

export const sb = (env, { schema = 'grn_chaser' } = {}) => sbClient(env, { schema });

export const sbPublic = (env) => sb(env, { schema: 'public' });
