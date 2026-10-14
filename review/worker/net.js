// Outgoing-request budget (14/10). Workers Free allows 50 external requests (fetch to Supabase, Modal, push
// services) per invocation; going over throws "Too many subrequests" in the middle of a job — that is how 16 alerts
// were lost before. Every job now runs with a budget: work that doesn't fit is handed to the next queue run
// instead of failing half-way.

export const FREE_LIMIT = 50;
export const BUDGET = 46; // a little head-room under the limit

export class BudgetError extends Error {
  constructor() {
    super('request budget for this run is used up (continues in the next run)');
    this.budget = true;
  }
}

// env copy whose requests are counted. Call once per incoming request / cron / queue batch.
export function withBudget(env, limit = BUDGET) {
  const b = { used: 0, limit };
  return {
    ...env,
    __budget: b,
    __cache: new Map(),
    __fetch: (...args) => {
      if (b.used >= b.limit) throw new BudgetError();
      b.used += 1;
      return fetch(...args);
    },
  };
}

// fetch to use for outgoing requests (counted when the env has a budget)
export const net = (env) => (env && env.__fetch) || ((...args) => fetch(...args));
export const left = (env) => (env && env.__budget ? env.__budget.limit - env.__budget.used : Infinity);
// Throws BudgetError now (before doing anything) when fewer than n requests are left
export function need(env, n) {
  if (left(env) < n) throw new BudgetError();
}
// Small per-run cache (e.g. the CS / operations user lists, same for every alert in a run)
export async function cached(env, key, load) {
  const c = env && env.__cache;
  if (!c) return load();
  if (!c.has(key)) c.set(key, load());
  return c.get(key);
}
