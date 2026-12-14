// Supabase REST client for this app (code in shared/sb-client.js). Default schema: exception_agent.
import { sbClient } from './sb-client.js';

export const sb = (env, { schema = 'exception_agent' } = {}) => sbClient(env, { schema });

export const sbPublic = (env) => sb(env, { schema: 'public' });
