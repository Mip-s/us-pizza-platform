// node --test test/ — the chaser run (worker/chase.js) against a fake Supabase (needs `npm install` for push.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runChaser } from '../worker/chase.js';

const NOW = Date.parse('2026-10-08T10:30:00+08:00');
const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' };

function fakeSupabase(faults, { failPatchFor } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace('/rest/v1/', '');
    const method = init.method || 'GET';
    calls.push({ method, path, query: u.search, body: init.body && JSON.parse(init.body) });
    const ok = (data) => new Response(data === undefined ? '' : JSON.stringify(data), { status: 200 });
    if (path === 'rpc/assign_waiting') return ok(0);
    if (path === 'rpc/uncovered_faults') return ok([]);
    if (method === 'GET' && path === 'faults') return ok(faults);
    if (path === 'asset_types') return ok([{ asset_type: 'fridge', label: 'Fridge', notify_supply_chain: true }, { asset_type: 'printer', label: 'Printer', notify_supply_chain: false }]);
    if (path === 'outlets') return ok([{ outlet_id: 'o1', code: '032', name: 'US Pizza Citta Mall' }]);
    if (path === 'assets') return ok([]);
    if (path === 'technician_pool') return ok([{ id: 't1', name: 'Ariff', user_id: 'u1' }]);
    if (path === 'profiles') return ok(u.search.includes('central_kitchen') ? [{ user_id: 'ck1', preferred_language: 'ms' }] : [{ user_id: 'u1', preferred_language: 'en' }]);
    if (method === 'PATCH' && failPatchFor && u.search.includes(failPatchFor)) return new Response('boom', { status: 500 });
    if (method === 'PATCH' || method === 'POST') return ok();
    return new Response('not mocked', { status: 404 });
  };
  return calls;
}

const fault = (over) => ({
  id: 'f1', fault_no: 40, outlet_id: 'o1', asset_id: null, asset_type: 'fridge', description: 'Not cold', urgency: 'urgent',
  status: 'assigned', reported_at: '2026-10-08T10:20:00+08:00', sla_due_at: '2026-10-08T12:20:00+08:00', technician_id: 't1',
  assigned_at: '2026-10-08T10:20:00+08:00', last_chased_at: null, chase_count: 0, notified_supply_chain_at: null, reopened_count: 0, ...over,
});

test('urgent fridge: technician pushed, Central Kitchen told, both written to the fault + history', async () => {
  const calls = fakeSupabase([fault()]);
  const sent = [];
  const r = await runChaser(env, NOW, { send: async (_e, user, msg) => { sent.push({ user, msg }); return 1; } });
  assert.equal(r.tech_pushes, 1);
  assert.equal(r.ck_notices, 1);
  assert.deepEqual(sent.map((s) => s.user), ['u1', 'ck1']);
  assert.match(sent[1].msg.title, /Stok berisiko/);
  const patch = calls.find((c) => c.method === 'PATCH').body;
  assert.equal(patch.chase_count, 1);
  assert.ok(patch.notified_supply_chain_at && patch.last_chased_at);
  assert.equal(calls.find((c) => c.method === 'POST' && c.path === 'fault_events').body.length, 2);
});

test('one fault failing does not stop the others', async () => {
  fakeSupabase([fault({ id: 'bad' }), fault({ id: 'good', fault_no: 41 })], { failPatchFor: 'bad' });
  const sent = [];
  const r = await runChaser(env, NOW, { send: async (_e, user) => { sent.push(user); return 1; } });
  assert.equal(r.errors, 1);
  assert.equal(r.tech_pushes, 2);
});

test('nothing due: no pushes, no writes', async () => {
  const calls = fakeSupabase([fault({ last_chased_at: '2026-10-08T10:25:00+08:00', notified_supply_chain_at: '2026-10-08T10:25:00+08:00' })]);
  const r = await runChaser(env, NOW, { send: async () => 1 });
  assert.equal(r.tech_pushes, 0);
  assert.ok(!calls.some((c) => c.method === 'PATCH'));
});

// 15/10 (#32 on 7/10): a fault this run's own assign_waiting assigns gets assigned_at a moment AFTER the run's `now`.
// last_chased_at must not be earlier than that, or the next run sends the first "Urgent repair" push again.
test('assigned during this run: last_chased_at is not before assigned_at (no second first-push)', async () => {
  const assignedAt = new Date(NOW + 1500).toISOString();
  const calls = fakeSupabase([fault({ assigned_at: assignedAt, reported_at: '2026-10-08T10:20:00+08:00' })]);
  await runChaser(env, NOW, { send: async () => 1 });
  const patch = calls.find((c) => c.method === 'PATCH').body;
  assert.ok(Date.parse(patch.last_chased_at) >= Date.parse(assignedAt));
  // next run 5 minutes later: nothing to send (the 30-minute reminder isn't due yet)
  const calls2 = fakeSupabase([fault({ assigned_at: assignedAt, last_chased_at: patch.last_chased_at, chase_count: 1, notified_supply_chain_at: patch.notified_supply_chain_at })]);
  const sent = [];
  const r = await runChaser(env, NOW + 5 * 60 * 1000, { send: async (_e, user) => { sent.push(user); return 1; } });
  assert.equal(r.tech_pushes, 0);
  assert.equal(sent.length, 0);
  assert.equal(calls2.filter((c) => c.method === 'PATCH').length, 0);
});

test('notification centre: one insert for the whole run, one row per person told', async () => {
  const calls = fakeSupabase([fault(), fault({ id: 'f2', fault_no: 41 })]);
  await runChaser(env, NOW, { send: async () => 1 });
  const inserts = calls.filter((c) => c.method === 'POST' && c.path === 'notifications');
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].body.length, 4); // 2 faults x (technician + Central Kitchen)
  assert.deepEqual([...new Set(inserts[0].body.map((n) => n.category))].sort(), ['central_kitchen', 'technician']);
});
