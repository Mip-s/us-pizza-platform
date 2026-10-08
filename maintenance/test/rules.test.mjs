// node --test test/ — maintenance chaser rules (worker/rules.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, compose, CHASE_EVERY_MIN } from '../worker/rules.js';

const at = (s) => Date.parse(s);
const fridge = { notify_supply_chain: true };
const printer = { notify_supply_chain: false };
const f = (over) => ({
  fault_no: 12, urgency: 'urgent', status: 'reported', reported_at: '2026-09-30T10:00:00+08:00', sla_due_at: '2026-09-30T12:00:00+08:00',
  technician_id: null, assigned_at: null, last_chased_at: null, notified_supply_chain_at: null, description: 'Chiller not cold', ...over,
});

test('normal faults: one "new job" push to the technician, no chasing, no Central Kitchen', () => {
  const n = { urgency: 'normal', status: 'assigned', technician_id: 't1', assigned_at: '2026-09-30T10:00:00+08:00', sla_due_at: null };
  assert.deepEqual(decide(f(n), fridge, at('2026-09-30T10:05:00+08:00')), { chaseTech: true, notifyCk: false, notifyOps: false, kind: 'job' });
  assert.equal(decide(f({ ...n, last_chased_at: '2026-09-30T10:05:00+08:00' }), fridge, at('2026-09-30T14:00:00+08:00')).chaseTech, false);
  assert.equal(decide(f({ ...n, status: 'in_progress' }), fridge, at('2026-09-30T10:05:00+08:00')).chaseTech, false);
});

test('no technician covers the outlet: ops told once; just queued (technician busy): ops not told', () => {
  assert.equal(decide(f({ uncovered: true }), fridge, at('2026-09-30T10:01:00+08:00')).notifyOps, true);
  assert.equal(decide(f({ uncovered: true, urgency: 'normal' }), printer, at('2026-09-30T10:01:00+08:00')).notifyOps, true);
  assert.equal(decide(f({ urgency: 'normal' }), printer, at('2026-09-30T10:01:00+08:00')).notifyOps, false);
  assert.equal(decide(f({ uncovered: true, last_chased_at: '2026-09-30T10:01:00+08:00' }), fridge, at('2026-09-30T10:40:00+08:00')).notifyOps, false);
  assert.equal(decide(f({ status: 'assigned', technician_id: 't1', assigned_at: '2026-09-30T10:00:00+08:00' }), fridge, at('2026-09-30T10:01:00+08:00')).notifyOps, false);
});

test('queued normal fault assigned days later still gets its "new job" push', () => {
  const q = { urgency: 'normal', status: 'assigned', technician_id: 't1', reported_at: '2026-09-25T10:00:00+08:00', assigned_at: '2026-09-30T09:00:00+08:00', sla_due_at: null };
  assert.equal(decide(f(q), printer, at('2026-09-30T09:05:00+08:00')).kind, 'job');
});

test('assigned after ops were told: technician chase starts fresh', () => {
  const x = { status: 'assigned', technician_id: 't1', last_chased_at: '2026-09-30T10:01:00+08:00', assigned_at: '2026-09-30T10:20:00+08:00' };
  assert.equal(decide(f(x), fridge, at('2026-09-30T10:21:00+08:00')).kind, 'assigned');
});

test('Central Kitchen: once, for an urgent oven / fridge / freezer fault that is still open', () => {
  assert.equal(decide(f(), fridge, at('2026-09-30T10:01:00+08:00')).notifyCk, true);
  assert.equal(decide(f({ notified_supply_chain_at: '2026-09-30T10:01:00+08:00' }), fridge, at('2026-09-30T10:06:00+08:00')).notifyCk, false);
  assert.equal(decide(f(), printer, at('2026-09-30T10:01:00+08:00')).notifyCk, false);
  assert.equal(decide(f({ status: 'cancelled' }), fridge, at('2026-09-30T10:01:00+08:00')).notifyCk, false);
});

test('technician: first push on assignment, every 30 min until arrived, none while waiting in between', () => {
  const a = { status: 'assigned', technician_id: 't1', assigned_at: '2026-09-30T10:10:00+08:00' };
  assert.deepEqual(decide(f(a), fridge, at('2026-09-30T10:12:00+08:00')), { chaseTech: true, notifyCk: true, notifyOps: false, kind: 'assigned' });
  const chased = { ...a, last_chased_at: '2026-09-30T10:12:00+08:00', notified_supply_chain_at: '2026-09-30T10:01:00+08:00' };
  assert.equal(decide(f(chased), fridge, at('2026-09-30T10:30:00+08:00')).chaseTech, false);
  assert.deepEqual(decide(f(chased), fridge, at(`2026-09-30T10:${12 + CHASE_EVERY_MIN}:00+08:00`)), { chaseTech: true, notifyCk: false, notifyOps: false, kind: 'not_arrived' });
});

test('re-assigned to another technician: they get a first push straight away', () => {
  const x = { status: 'assigned', technician_id: 't2', assigned_at: '2026-09-30T10:20:00+08:00', last_chased_at: '2026-09-30T10:12:00+08:00' };
  assert.equal(decide(f(x), fridge, at('2026-09-30T10:21:00+08:00')).kind, 'assigned');
});

test('arrived: quiet until the fix-by time, then every 30 min; on hold / fixed: quiet', () => {
  const x = { status: 'in_progress', technician_id: 't1', assigned_at: '2026-09-30T10:10:00+08:00', last_chased_at: '2026-09-30T10:40:00+08:00' };
  assert.equal(decide(f(x), fridge, at('2026-09-30T11:50:00+08:00')).chaseTech, false);
  assert.deepEqual(decide(f(x), fridge, at('2026-09-30T12:05:00+08:00')), { chaseTech: true, notifyCk: true, notifyOps: false, kind: 'overdue' });
  assert.equal(decide(f({ ...x, status: 'on_hold' }), fridge, at('2026-09-30T12:05:00+08:00')).chaseTech, false);
  assert.equal(decide(f({ ...x, status: 'fixed' }), fridge, at('2026-09-30T12:05:00+08:00')).chaseTech, false);
});

test('messages in the person\'s language', () => {
  const ctx = { fault: f(), assetLabel: 'Chiller 1', outlet: { code: '081', name: 'US Pizza Kota Damansara' } };
  assert.equal(compose('ck', 'en', ctx).title, 'Stock at risk: Chiller 1 down at 081 Kota Damansara');
  assert.match(compose('assigned', 'ms', ctx).body, /Siapkan sebelum 30\/9 12:00/);
  assert.equal(compose('assigned', 'xx', ctx).title, 'Urgent repair #12: Chiller 1 at 081 Kota Damansara');
  assert.equal(compose('job', 'en', { ...ctx, fault: f({ urgency: 'normal', sla_due_at: null }) }).title, 'New repair #12: Chiller 1 at 081 Kota Damansara');
  assert.match(compose('no_tech', 'zh', ctx).title, /无技术员/);
});

test('reopened by the outlet: the technician is told again (normal faults too), then urgent ones are chased as usual', () => {
  const n = { urgency: 'normal', status: 'assigned', technician_id: 't1', assigned_at: '2026-09-30T10:00:00+08:00', sla_due_at: null, reopened_count: 1, last_chased_at: null };
  assert.deepEqual(decide(f(n), printer, at('2026-09-30T15:00:00+08:00')), { chaseTech: true, notifyCk: false, notifyOps: false, kind: 'reopened' });
  const u = { status: 'assigned', technician_id: 't1', assigned_at: '2026-09-30T10:00:00+08:00', reopened_count: 1, last_chased_at: null, notified_supply_chain_at: '2026-09-30T10:01:00+08:00' };
  assert.equal(decide(f(u), fridge, at('2026-09-30T13:00:00+08:00')).kind, 'reopened');
  assert.equal(decide(f({ ...u, last_chased_at: '2026-09-30T13:00:00+08:00' }), fridge, at('2026-09-30T13:31:00+08:00')).kind, 'not_arrived');
  const ctx = { fault: f({ fault_no: 7 }), assetLabel: 'Printer', outlet: { code: '032', name: 'US Pizza Citta Mall' } };
  assert.equal(compose('reopened', 'en', ctx).title, 'Not fixed — repair #7 reopened: Printer at 032 Citta Mall');
});
