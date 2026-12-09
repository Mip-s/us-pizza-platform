import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isClosedEarly, isOutletOpen, sessionClose } from '../core.js';

const MIN = 60000;
const hours = (o, c) => JSON.stringify(Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map((d) => [d, [[o, c]]])));
const late = { operating_hours: hours('10:30', '02:00') };  // closes 2 AM (most outlets)
const mid = { operating_hours: hours('10:30', '00:00') };   // closes midnight
const allday = { operating_hours: hours('00:00', '00:00') };
const myt = (iso) => Date.parse(`${iso}+08:00`);
const st = (lastIso) => ({ last_ok_at: myt(lastIso), last_seen_at: myt(lastIso) });

test('sessionClose gives the closing time of the current session', () => {
  assert.equal(sessionClose(late, myt('2026-12-01T23:00:00')), myt('2026-12-02T02:00:00'));
  assert.equal(sessionClose(late, myt('2026-12-02T01:30:00')), myt('2026-12-02T02:00:00'));
  assert.equal(sessionClose(mid, myt('2026-12-01T23:50:00')), myt('2026-12-02T00:00:00'));
  assert.equal(sessionClose(late, myt('2026-12-02T05:00:00')), null);
  assert.equal(sessionClose(allday, myt('2026-12-01T23:50:00')), Infinity);
  assert.equal(isOutletOpen(allday, myt('2026-12-01T23:50:00')), true);
});

test('stopped within 30 min of closing = closed early', () => {
  assert.equal(isClosedEarly(late, st('2026-12-02T01:35:00'), myt('2026-12-02T01:47:00')), true);
  assert.equal(isClosedEarly(late, st('2026-12-02T01:30:00'), myt('2026-12-02T01:59:00')), true); // exactly 30 min
  assert.equal(isClosedEarly(mid, st('2026-12-01T23:45:00'), myt('2026-12-01T23:57:00')), true);
});

test('stopped earlier than 30 min before closing = not closed early (judged as down)', () => {
  assert.equal(isClosedEarly(late, st('2026-12-02T01:20:00'), myt('2026-12-02T01:32:00')), false);
  assert.equal(isClosedEarly(late, st('2026-12-01T20:00:00'), myt('2026-12-01T20:12:00')), false);
});

test('still silent in the next session = not closed early', () => {
  assert.equal(isClosedEarly(late, st('2026-12-02T01:45:00'), myt('2026-12-02T10:31:00')), false);
});

test('outlet open round the clock never closes early', () => {
  assert.equal(isClosedEarly(allday, st('2026-12-01T23:45:00'), myt('2026-12-01T23:57:00')), false);
});

test('nextOpen gives when a closed outlet opens next (grey dashboard card)', async () => {
  const { nextOpen } = await import('../core.js');
  assert.equal(nextOpen(late, myt('2026-12-02T05:00:00')), myt('2026-12-02T10:30:00'));
  assert.equal(nextOpen(mid, myt('2026-12-02T00:10:00')), myt('2026-12-02T10:30:00'));
  assert.equal(nextOpen({}, myt('2026-12-02T05:00:00')), null); // no hours set
  // Supabase returns operating_hours as an object, not a JSON string
  const obj = { operating_hours: JSON.parse(late.operating_hours) };
  assert.equal(isOutletOpen(obj, myt('2026-12-02T05:00:00')), false);
  assert.equal(isOutletOpen(obj, myt('2026-12-02T11:00:00')), true);
  // only opening_time / closing_time (e.g. '10:30:00' from Postgres time)
  const t = { opening_time: '10:30:00', closing_time: '00:00:00' };
  assert.equal(isOutletOpen(t, myt('2026-12-02T09:00:00')), false);
  assert.equal(nextOpen(t, myt('2026-12-02T09:00:00')), myt('2026-12-02T10:30:00'));
});
