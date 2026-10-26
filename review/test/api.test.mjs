// 26/10: alert acknowledge/resolve rules (M4) and paged reads of the dashboard data (M5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAlertUpdate, getAll, PAGE } from '../worker/api.js';

const env = { SUPABASE_URL: 'https://sb.test', SUPABASE_PUBLISHABLE_KEY: 'pk', SUPABASE_SERVICE_ROLE_KEY: 'sk' };

// Fake Supabase: one signed-in user with `role`, one alert; records PATCHes.
function world(role, alert) {
  const patches = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (u.endsWith('/auth/v1/user')) return ok({ id: 'u1', email: 'u1@uspizza.com' });
    if (u.includes('/rest/v1/profiles')) return ok([{ role, full_name: 'U1' }]);
    if (u.includes('/rest/v1/outlets')) return ok([{ outlet_id: 'o1' }]);
    if (u.includes('/rest/v1/review_alerts') && (opts.method || 'GET') === 'GET') return ok([alert]);
    if (opts.method === 'PATCH') {
      patches.push({ url: u, body: JSON.parse(opts.body) });
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected ${u}`);
  };
  return patches;
}
const update = (status) =>
  handleAlertUpdate(new Request('https://x/api/alerts/a1', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ status }) }), env, 'a1');
const alert = (over) => ({ id: 'a1', outlet_id: 'o1', status: 'sent', severity: 'high', ops_notes: null, cs_outreach_notes: null, ...over });

test('acknowledging a resolved alert does not reopen it', async () => {
  const patches = world('outlet_manager', alert({ status: 'resolved' }));
  assert.equal((await update('acknowledged')).status, 409);
  assert.equal(patches.length, 0);
});

test('acknowledge leaves resolved_at alone; resolve sets it; the patch never touches a resolved row', async () => {
  let patches = world('outlet_manager', alert());
  assert.equal((await update('acknowledged')).status, 200);
  assert.deepEqual(patches[0].body, { status: 'acknowledged' });
  assert.match(patches[0].url, /status=neq\.resolved/);
  patches = world('outlet_manager', alert());
  assert.equal((await update('resolved')).status, 200);
  assert.ok(patches[0].body.resolved_at);
});

test('outlets cannot change CS-only alerts (misclick, spam, fs_check)', async () => {
  for (const severity of ['misclick', 'spam', 'fs_check']) {
    const patches = world('outlet_manager', alert({ severity }));
    assert.equal((await update('resolved')).status, 404, severity);
    assert.equal(patches.length, 0);
  }
  world('customer_service', alert({ severity: 'fs_check' }));
  assert.equal((await update('resolved')).status, 200);
});

test('Critical: outlets and area managers acknowledge, only CS / operations resolve', async () => {
  for (const role of ['outlet_manager', 'area_manager']) {
    world(role, alert({ severity: 'critical' }));
    assert.equal((await update('resolved')).status, 403, role);
    world(role, alert({ severity: 'critical' }));
    assert.equal((await update('acknowledged')).status, 200, role);
  }
  for (const role of ['customer_service', 'operations_team']) {
    world(role, alert({ severity: 'critical' }));
    assert.equal((await update('resolved')).status, 200, role);
  }
});

test('getAll reads every page, and says when it stopped early', async () => {
  const total = PAGE * 2 + 5;
  const db = { get: async (path) => {
    const offset = Number(/offset=(\d+)/.exec(path)[1]);
    return Array.from({ length: Math.max(0, Math.min(PAGE, total - offset)) }, (_, i) => offset + i);
  } };
  const all = await getAll(db, 'reviews?select=id');
  assert.equal(all.rows.length, total);
  assert.equal(all.more, false);
  const capped = await getAll(db, 'reviews?select=id', 2);
  assert.equal(capped.rows.length, PAGE * 2);
  assert.equal(capped.more, true);
});
