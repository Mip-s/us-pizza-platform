// node --test test/ — the chaser run (worker/chase.js) against a fake Supabase (needs `npm install` for push.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runChaser } from '../worker/chase.js';

const NOW = Date.parse('2026-10-08T10:30:00+08:00');
const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' };

function fakeSupabase(faults, { failPatchFor, outlets } = {}) {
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
    if (path === 'outlets') return ok(outlets || [{ outlet_id: 'o1', code: '032', name: 'US Pizza Citta Mall' }]);
    if (path === 'outlet_managers') return ok([{ user_id: 'om1', outlet_id: 'o1' }, { user_id: 'om2', outlet_id: 'o9' }]);
    if (path === 'assets') return ok([]);
    if (path === 'technician_pool') return ok([{ id: 't1', name: 'Ariff', user_id: 'u1' }]);
    if (path === 'profiles') {
      if (u.search.includes('central_kitchen')) return ok([{ user_id: 'ck1', preferred_language: 'ms' }]);
      if (u.search.includes('operations_team')) return ok([{ user_id: 'ops1', preferred_language: 'en' }]);
      return ok([{ user_id: 'u1', preferred_language: 'en' }, { user_id: 'om1', preferred_language: 'zh' }]);
    }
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

// ---------- 15/10 follow-ups ----------
const H = 3600 * 1000;
const sentTo = () => {
  const sent = [];
  return { sent, send: async (_e, user, msg) => { sent.push({ user, msg }); return 1; } };
};

test('fixed 25h ago, not confirmed: the outlet (managers + reporter) is asked once, in their language', async () => {
  const calls = fakeSupabase([fault({ status: 'fixed', fixed_at: new Date(NOW - 25 * H).toISOString(), reported_by: 'om1', notified_supply_chain_at: 'x', chaser_notices: { ck_back: 'x' } })]);
  const { sent, send } = sentTo();
  const r = await runChaser(env, NOW, { send });
  assert.equal(r.outlet_notices, 1);
  assert.deepEqual(sent.map((s) => s.user), ['om1']); // om2 manages another outlet; reporter = om1 (once)
  assert.match(sent[0].msg.title, /修好了吗/);
  const patch = calls.find((c) => c.method === 'PATCH').body;
  assert.ok(patch.chaser_notices.confirm && patch.chaser_notices.ck_back);
  assert.equal(calls.find((c) => c.path === 'notifications').body[0].category, 'confirm_fix');
});

test('fixed 3 days ago, still not confirmed: closed automatically, nobody pushed', async () => {
  const calls = fakeSupabase([fault({ status: 'fixed', fixed_at: new Date(NOW - 73 * H).toISOString(), chaser_notices: { confirm: 'x' } })]);
  const { sent, send } = sentTo();
  const r = await runChaser(env, NOW, { send });
  assert.equal(r.auto_closed, 1);
  assert.equal(sent.length, 0);
  const p = calls.find((c) => c.method === 'PATCH');
  assert.deepEqual(p.body, { status: 'resolved' });
  assert.match(p.query, /status=eq.fixed/); // not if the outlet answered meanwhile
});

test('urgent fridge fixed: Central Kitchen told it is back working (replaces the stock-at-risk alert)', async () => {
  const calls = fakeSupabase([fault({ status: 'fixed', fixed_at: new Date(NOW - 5 * 60 * 1000).toISOString(), notified_supply_chain_at: '2026-10-08T09:00:00+08:00' })]);
  const { sent, send } = sentTo();
  await runChaser(env, NOW, { send });
  assert.deepEqual(sent.map((s) => s.user), ['ck1']);
  assert.match(sent[0].msg.title, /Berfungsi semula/);
  assert.equal(sent[0].msg.tag, 'mt-ck-f1');
  assert.ok(calls.find((c) => c.method === 'PATCH').body.chaser_notices.ck_back);
});

test('on hold 4h+: ops told once, remembered by that hold', async () => {
  const held = new Date(NOW - 4.5 * H).toISOString();
  const calls = fakeSupabase([fault({ status: 'on_hold', held_at: held, assigned_at: new Date(NOW - 6 * H).toISOString(), reported_at: new Date(NOW - 6 * H).toISOString(), last_chased_at: new Date(NOW - 0.5 * H).toISOString(), notified_supply_chain_at: 'x' })]);
  const { sent, send } = sentTo();
  const r = await runChaser(env, NOW, { send });
  assert.equal(r.ops_notices, 1);
  assert.deepEqual(sent.map((s) => s.user), ['ops1']);
  assert.match(sent[0].msg.body, /Ariff/);
  assert.equal(calls.find((c) => c.method === 'PATCH').body.chaser_notices.ops_hold, held);
  assert.equal(calls.find((c) => c.path === 'notifications').body[0].category, 'on_hold');
});

test('outlet closed: the 30-minute reminder waits for opening', async () => {
  const shut = [{ outlet_id: 'o1', code: '032', name: 'US Pizza Citta Mall', operating_hours: { thu: [['11:00', '22:00']], wed: [['11:00', '22:00']] } }];
  const f0 = fault({ reported_at: '2026-10-08T09:50:00+08:00', assigned_at: '2026-10-08T09:50:00+08:00', last_chased_at: '2026-10-08T09:55:00+08:00', notified_supply_chain_at: 'x' }); // NOW = Thu 10:30
  fakeSupabase([f0], { outlets: shut });
  const { sent, send } = sentTo();
  assert.equal((await runChaser(env, NOW, { send })).tech_pushes, 0);
  fakeSupabase([f0], { outlets: shut });
  assert.equal((await runChaser(env, NOW + 31 * 60 * 1000, { send })).tech_pushes, 1); // 11:01, open
  assert.equal(sent.length, 1);
});

test('busy run: stops at the request budget, defers the rest untouched, urgent first', async () => {
  const many = Array.from({ length: 30 }, (_, i) => fault({ id: `f${i}`, fault_no: 100 + i, asset_type: 'printer', urgency: i === 29 ? 'urgent' : 'normal', status: 'assigned' }));
  const calls = fakeSupabase(many);
  const sent = [];
  const r = await runChaser(env, NOW, { send: async (_e, user) => { sent.push(user); return 3; } });
  assert.ok(r.deferred > 0, 'some faults deferred');
  assert.equal(r.tech_pushes + r.deferred + (r.errors || 0), 30 + 0, 'every fault either handled or deferred');
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, r.tech_pushes, 'only handled faults are marked');
  assert.equal(sent[0], 'u1');
});

test('reopened more than 3 days after the first assignment: restarted (assigned_at, fresh fix-by) and chased', async () => {
  const calls = fakeSupabase([fault({ reported_at: '2026-10-03T10:00:00+08:00', assigned_at: '2026-10-03T10:00:00+08:00', sla_due_at: '2026-10-03T12:00:00+08:00', reopened_count: 1, last_chased_at: null })]);
  const sent = [];
  const r = await runChaser(env, NOW, { send: async (_e, user, msg) => { sent.push({ user, msg }); return 1; } });
  assert.equal(r.tech_pushes, 1);
  assert.equal(sent[0].user, 'u1');
  const patch = calls.find((c) => c.method === 'PATCH').body;
  assert.equal(patch.assigned_at, new Date(NOW).toISOString());
  assert.equal(patch.sla_due_at, new Date(NOW + 2 * 3600e3).toISOString());
  assert.ok(patch.last_chased_at);
});
