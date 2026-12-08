// node --test test/ — maintenance chaser rules (worker/rules.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, compose, isOpen, CHASE_EVERY_MIN } from '../worker/rules.js';

// the first four fields (the other notices are tested below)
const core = ({ chaseTech, notifyCk, notifyOps, kind }) => ({ chaseTech, notifyCk, notifyOps, kind });

const at = (s) => Date.parse(s);
const fridge = { notify_supply_chain: true };
const printer = { notify_supply_chain: false };
const f = (over) => ({
  fault_no: 12, urgency: 'urgent', status: 'reported', reported_at: '2026-09-30T10:00:00+08:00', sla_due_at: '2026-09-30T12:00:00+08:00',
  technician_id: null, assigned_at: null, last_chased_at: null, notified_supply_chain_at: null, description: 'Chiller not cold', ...over,
});

test('normal faults: one "new job" push to the technician, no chasing, no Central Kitchen', () => {
  const n = { urgency: 'normal', status: 'assigned', technician_id: 't1', assigned_at: '2026-09-30T10:00:00+08:00', sla_due_at: null };
  assert.deepEqual(core(decide(f(n), fridge, at('2026-09-30T10:05:00+08:00'))), { chaseTech: true, notifyCk: false, notifyOps: false, kind: 'job' });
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
  assert.deepEqual(core(decide(f(a), fridge, at('2026-09-30T10:12:00+08:00'))), { chaseTech: true, notifyCk: true, notifyOps: false, kind: 'assigned' });
  const chased = { ...a, last_chased_at: '2026-09-30T10:12:00+08:00', notified_supply_chain_at: '2026-09-30T10:01:00+08:00' };
  assert.equal(decide(f(chased), fridge, at('2026-09-30T10:30:00+08:00')).chaseTech, false);
  assert.deepEqual(core(decide(f(chased), fridge, at(`2026-09-30T10:${12 + CHASE_EVERY_MIN}:00+08:00`))), { chaseTech: true, notifyCk: false, notifyOps: false, kind: 'not_arrived' });
});

test('re-assigned to another technician: they get a first push straight away', () => {
  const x = { status: 'assigned', technician_id: 't2', assigned_at: '2026-09-30T10:20:00+08:00', last_chased_at: '2026-09-30T10:12:00+08:00' };
  assert.equal(decide(f(x), fridge, at('2026-09-30T10:21:00+08:00')).kind, 'assigned');
});

test('arrived: quiet until the fix-by time, then every 30 min; on hold / fixed: quiet', () => {
  const x = { status: 'in_progress', technician_id: 't1', assigned_at: '2026-09-30T10:10:00+08:00', last_chased_at: '2026-09-30T10:40:00+08:00' };
  assert.equal(decide(f(x), fridge, at('2026-09-30T11:50:00+08:00')).chaseTech, false);
  assert.deepEqual(core(decide(f(x), fridge, at('2026-09-30T12:05:00+08:00'))), { chaseTech: true, notifyCk: true, notifyOps: false, kind: 'overdue' });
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
  assert.deepEqual(core(decide(f(n), printer, at('2026-09-30T15:00:00+08:00'))), { chaseTech: true, notifyCk: false, notifyOps: false, kind: 'reopened' });
  const u = { status: 'assigned', technician_id: 't1', assigned_at: '2026-09-30T10:00:00+08:00', reopened_count: 1, last_chased_at: null, notified_supply_chain_at: '2026-09-30T10:01:00+08:00' };
  assert.equal(decide(f(u), fridge, at('2026-09-30T13:00:00+08:00')).kind, 'reopened');
  assert.equal(decide(f({ ...u, last_chased_at: '2026-09-30T13:00:00+08:00' }), fridge, at('2026-09-30T13:31:00+08:00')).kind, 'not_arrived_late'); // past the 12:00 fix-by time
  const ctx = { fault: f({ fault_no: 7 }), assetLabel: 'Printer', outlet: { code: '032', name: 'US Pizza Citta Mall' } };
  assert.equal(compose('reopened', 'en', ctx).title, 'Not fixed — repair #7 reopened: Printer at 032 Citta Mall');
});

// ---------- 15/10 follow-ups ----------
const outlet = { operating_hours: { mon: [['10:30', '02:00']], tue: [['10:30', '02:00']], wed: [['10:30', '02:00']], thu: [['10:30', '22:00']], fri: [], sat: [['10:30', '02:00']], sun: [['10:30', '02:00']] } };

test('opening hours: past midnight, closed days, fallback, unknown', () => {
  assert.equal(isOpen(outlet, at('2026-10-14T11:00:00+08:00')), true); // Wed
  assert.equal(isOpen(outlet, at('2026-10-14T09:00:00+08:00')), false);
  assert.equal(isOpen(outlet, at('2026-10-15T01:30:00+08:00')), true); // Thu 01:30 = Wed's hours
  assert.equal(isOpen(outlet, at('2026-10-15T02:00:00+08:00')), false);
  assert.equal(isOpen(outlet, at('2026-10-15T23:00:00+08:00')), false); // Thu closes 22:00
  assert.equal(isOpen(outlet, at('2026-10-16T12:00:00+08:00')), false); // Fri: closed all day
  assert.equal(isOpen({ opening_time: '10:30:00+08', closing_time: '02:00:00+08' }, at('2026-10-16T01:00:00+08:00')), true);
  assert.equal(isOpen({ opening_time: '10:30:00+08', closing_time: '02:00:00+08' }, at('2026-10-16T05:00:00+08:00')), false);
  assert.equal(isOpen({}, at('2026-10-16T05:00:00+08:00')), true);
  assert.equal(isOpen(null, at('2026-10-16T05:00:00+08:00')), true);
});

test('quiet hours: reminders wait while the outlet is closed; first pushes and Central Kitchen do not', () => {
  const a = { status: 'assigned', technician_id: 't1', assigned_at: '2026-09-30T10:10:00+08:00' };
  const closed = { open: false };
  assert.equal(decide(f(a), fridge, at('2026-09-30T10:12:00+08:00'), closed).kind, 'assigned');
  assert.equal(decide(f(a), fridge, at('2026-09-30T10:12:00+08:00'), closed).notifyCk, true);
  const chased = { ...a, last_chased_at: '2026-09-30T10:12:00+08:00' };
  assert.equal(decide(f(chased), fridge, at('2026-09-30T11:00:00+08:00'), closed).chaseTech, false);
  assert.equal(decide(f(chased), fridge, at('2026-09-30T11:00:00+08:00')).chaseTech, true); // opens: one reminder
  assert.equal(decide(f({ uncovered: true }), fridge, at('2026-09-30T10:01:00+08:00'), closed).opsKind, 'no_tech');
});

test('not arrived and past the fix-by time: the reminder says overdue', () => {
  const a = { status: 'assigned', technician_id: 't1', assigned_at: '2026-09-30T10:10:00+08:00', last_chased_at: '2026-09-30T11:50:00+08:00' };
  assert.equal(decide(f(a), fridge, at('2026-09-30T12:20:00+08:00')).kind, 'not_arrived_late');
  assert.match(compose('not_arrived_late', 'en', { fault: f(a), assetLabel: 'Chiller', outlet: { code: '081', name: 'X' } }).title, /^Overdue: you haven't checked in/);
});

test('urgent on hold: technician every 2h, ops once after 4h (once per hold); normal on hold: quiet', () => {
  const h = { status: 'on_hold', technician_id: 't1', assigned_at: '2026-09-30T10:10:00+08:00', held_at: '2026-09-30T11:00:00+08:00', last_chased_at: '2026-09-30T10:40:00+08:00', notified_supply_chain_at: 'x' };
  assert.equal(decide(f(h), fridge, at('2026-09-30T12:30:00+08:00')).chaseTech, false);
  assert.deepEqual(core(decide(f(h), fridge, at('2026-09-30T13:00:00+08:00'))), { chaseTech: true, notifyCk: false, notifyOps: false, kind: 'hold' });
  assert.equal(decide(f({ ...h, last_chased_at: '2026-09-30T13:00:00+08:00' }), fridge, at('2026-09-30T14:00:00+08:00')).chaseTech, false);
  assert.equal(decide(f(h), fridge, at('2026-09-30T13:00:00+08:00'), { open: false }).chaseTech, false);
  assert.equal(decide(f(h), fridge, at('2026-09-30T15:00:00+08:00')).opsKind, 'ops_hold');
  assert.equal(decide(f({ ...h, chaser_notices: { ops_hold: h.held_at } }), fridge, at('2026-09-30T16:00:00+08:00')).notifyOps, false);
  assert.equal(decide(f({ ...h, held_at: '2026-09-30T13:00:00+08:00', chaser_notices: { ops_hold: h.held_at } }), fridge, at('2026-09-30T17:30:00+08:00')).opsKind, 'ops_hold'); // a new hold
  const n = decide(f({ ...h, urgency: 'normal' }), printer, at('2026-09-30T18:00:00+08:00'));
  assert.equal(n.chaseTech || n.notifyOps, false);
});

test('queued 24h (technicians busy): ops told once; not when nobody covers it (that is "no technician")', () => {
  const q = { urgency: 'normal' };
  assert.equal(decide(f(q), printer, at('2026-10-01T09:00:00+08:00')).notifyOps, false);
  assert.equal(decide(f(q), printer, at('2026-10-01T10:05:00+08:00')).opsKind, 'ops_queue');
  assert.equal(decide(f({ ...q, chaser_notices: { ops_queue: 'x' } }), printer, at('2026-10-01T11:00:00+08:00')).notifyOps, false);
  assert.equal(decide(f({ ...q, uncovered: true, last_chased_at: '2026-09-30T10:01:00+08:00' }), printer, at('2026-10-01T11:00:00+08:00')).notifyOps, false);
});

test('urgent and still open after 3 days: ops told once; reminders stopped; very old ones never', () => {
  const s = { status: 'assigned', technician_id: 't1', assigned_at: '2026-09-30T10:10:00+08:00', last_chased_at: '2026-10-03T09:00:00+08:00', notified_supply_chain_at: 'x' };
  const act = decide(f(s), fridge, at('2026-10-03T10:30:00+08:00'));
  assert.equal(act.opsKind, 'ops_stale');
  assert.equal(act.chaseTech, false);
  assert.equal(decide(f({ ...s, chaser_notices: { ops_stale: 'x' } }), fridge, at('2026-10-03T11:00:00+08:00')).notifyOps, false);
  assert.equal(decide(f(s), fridge, at('2026-10-20T10:30:00+08:00')).notifyOps, false);
  assert.equal(decide(f({ ...s, urgency: 'normal' }), printer, at('2026-10-03T10:30:00+08:00')).notifyOps, false);
});

test('fixed: Central Kitchen told it is back working; outlet asked after 24h (open hours), closed after 3 days', () => {
  const x = { status: 'fixed', technician_id: 't1', fixed_at: '2026-09-30T12:00:00+08:00', notified_supply_chain_at: '2026-09-30T10:01:00+08:00' };
  const now1 = decide(f(x), fridge, at('2026-09-30T12:05:00+08:00'));
  assert.equal(now1.ckBack, true);
  assert.equal(now1.notifyOutlet, false);
  assert.equal(decide(f({ ...x, chaser_notices: { ck_back: 'x' } }), fridge, at('2026-09-30T12:10:00+08:00')).ckBack, false);
  assert.equal(decide(f({ ...x, status: 'resolved' }), fridge, at('2026-09-30T12:05:00+08:00')).ckBack, true); // confirmed within 5 minutes
  const y = { ...x, chaser_notices: { ck_back: 'x' } };
  assert.equal(decide(f(y), fridge, at('2026-10-01T12:05:00+08:00')).notifyOutlet, true);
  assert.equal(decide(f(y), fridge, at('2026-10-01T12:05:00+08:00'), { open: false }).notifyOutlet, false);
  assert.equal(decide(f({ ...y, chaser_notices: { ck_back: 'x', confirm: 'x' } }), fridge, at('2026-10-02T12:05:00+08:00')).notifyOutlet, false);
  assert.equal(decide(f(y), fridge, at('2026-10-03T12:00:00+08:00'), { open: false }).autoClose, true);
  assert.equal(decide(f({ ...y, status: 'resolved' }), fridge, at('2026-10-03T12:00:00+08:00')).autoClose, false);
});

test('new messages in every language', () => {
  const ctx = { fault: f({ status: 'on_hold', held_at: '2026-09-30T11:00:00+08:00', fixed_at: '2026-09-30T12:00:00+08:00' }), assetLabel: 'Chiller 1', outlet: { code: '081', name: 'US Pizza Kota Damansara' }, techName: 'Ariff' };
  for (const k of ['not_arrived_late', 'hold', 'ops_hold', 'ops_queue', 'ops_stale', 'confirm', 'ck_back']) {
    for (const l of ['en', 'ms', 'zh', 'my']) {
      const m = compose(k, l, ctx);
      assert.ok(m.title && m.body && !/\{\w+\}/.test(m.title + m.body), `${k}/${l}: ${m.title} ${m.body}`);
    }
  }
  assert.match(compose('confirm', 'en', ctx).body, /Ariff marked it fixed on 30\/9 12:00.*closes by itself on 3\/10 12:00/);
  assert.match(compose('ops_stale', 'ms', ctx).body, /Sekarang: ditangguhkan/);
});
