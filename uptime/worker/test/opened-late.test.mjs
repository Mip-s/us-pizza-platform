import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOpenedLate, sessionOpen, stationCause, pushTitle, composeAlert, evaluateOverall } from '../core.js';

const hours = (o, c) => JSON.stringify(Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map((d) => [d, [[o, c]]])));
const late = { operating_hours: hours('10:30', '02:00') }; // closes 2 AM
const mid = { operating_hours: hours('10:30', '00:00') };  // closes midnight
const allday = { operating_hours: hours('00:00', '00:00') };
const myt = (iso) => Date.parse(`${iso}+08:00`);
const st = (lastIso, extra = {}) => ({ channel: 'pos', station: 'POS-1', status: 'confirmed', reported_ok: 1, detail: '{}', last_ok_at: myt(lastIso), last_seen_at: myt(lastIso), ...extra });

test('sessionOpen gives the opening time of the current session', () => {
  assert.equal(sessionOpen(late, myt('2026-12-16T10:31:00')), myt('2026-12-16T10:30:00'));
  assert.equal(sessionOpen(late, myt('2026-12-17T01:00:00')), myt('2026-12-16T10:30:00'));
  assert.equal(sessionOpen(late, myt('2026-12-16T05:00:00')), null);
  assert.equal(sessionOpen(allday, myt('2026-12-16T05:00:00')), null);
});

test('switched off at / after closing and not on by opening = opened late', () => {
  assert.equal(isOpenedLate(late, st('2026-12-16T02:05:00'), myt('2026-12-16T10:31:00')), true); // after closing
  assert.equal(isOpenedLate(late, st('2026-12-16T01:48:00'), myt('2026-12-16T10:31:00')), true); // closed early
  assert.equal(isOpenedLate(mid, st('2026-12-16T00:12:00'), myt('2026-12-16T10:45:00')), true);
  assert.equal(stationCause(st('2026-12-16T01:48:00'), myt('2026-12-16T10:31:00'), late), 'opened_late');
});

test('went silent mid-session (real outage) = still down', () => {
  assert.equal(isOpenedLate(late, st('2026-12-15T21:00:00'), myt('2026-12-16T10:31:00')), false); // last night 9 PM
  assert.equal(isOpenedLate(late, st('2026-12-16T10:40:00'), myt('2026-12-16T10:55:00')), false); // up this session
  assert.equal(stationCause(st('2026-12-15T21:00:00'), myt('2026-12-16T10:31:00'), late), 'down');
});

test('not opened late: still reporting, closed now, no hours, pinged ODS, no outlet', () => {
  assert.equal(isOpenedLate(late, st('2026-12-16T10:28:00'), myt('2026-12-16T10:31:00')), false);
  assert.equal(isOpenedLate(late, st('2026-12-16T02:05:00'), myt('2026-12-16T09:00:00')), false);
  assert.equal(isOpenedLate(allday, st('2026-12-15T02:05:00'), myt('2026-12-16T10:31:00')), false);
  assert.equal(isOpenedLate(late, st('2026-12-16T02:05:00', { channel: 'ods', detail: '{"via":"ping"}' }), myt('2026-12-16T10:31:00')), false);
  assert.equal(stationCause(st('2026-12-16T02:05:00'), myt('2026-12-16T10:31:00')), 'down');
});

test('alert wording says opened late, not down', () => {
  const now = myt('2026-12-16T10:31:00');
  const stations = [{ ...st('2026-12-16T01:48:00'), cause: 'opened_late' }];
  assert.equal(evaluateOverall(stations), 'CRITICAL_DOWN');
  assert.equal(pushTitle('US Pizza Kelana Jaya', 'CRITICAL_DOWN', stations, now), '🕒 Kelana Jaya · OPENED LATE · POS NOT ON YET');
  assert.equal(
    composeAlert('US Pizza Kelana Jaya', 'CRITICAL_DOWN', stations),
    '🕒 OPENED LATE: US Pizza Kelana Jaya has not opened yet -- POS not switched on since opening time.'
  );
  assert.match(pushTitle('US Pizza Kelana Jaya', 'CRITICAL_DOWN', stations, now, null, 'ms'), /BUKA LEWAT/);
  // POS opened late + a KDS really down (went silent this session)
  const mixed = [...stations, { ...st('2026-12-16T10:40:00', { channel: 'kds', station: 'KDS-1' }), cause: 'down' }];
  assert.equal(pushTitle('US Pizza Kelana Jaya', 'CRITICAL_DOWN', mixed, myt('2026-12-16T10:55:00')), '🚨 Kelana Jaya · KDS DOWN · 🕒 POS NOT ON YET');
});
