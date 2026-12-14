import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appClosedIgnored, stationCause, CONFIG } from '../core.js';

const now = Date.now();
const st = (channel, station, ok, detail = { running: ok, app_at: now }) => ({ channel, station, reported_ok: ok, last_seen_at: now, detail: JSON.stringify(detail) });

test('SOK app closed is ignored while kiosk is in APP_CLOSED_OFF', () => {
  assert.deepEqual(CONFIG.APP_CLOSED_OFF, ['kiosk']);
  assert.equal(appClosedIgnored(st('kiosk', 'SOK-1', 0)), true);
  assert.equal(appClosedIgnored(st('kiosk', 'SOK-1', 1)), false);
});

test('POS / KDS app closed still counts', () => {
  assert.equal(appClosedIgnored(st('pos', 'POS-1', 0)), false);
  assert.equal(appClosedIgnored(st('kds', 'KDS-1', 0)), false);
  assert.equal(stationCause(st('pos', 'POS-1', 0), now), 'app_closed');
});

test('a pinged device is never treated as app closed', () => {
  assert.equal(appClosedIgnored(st('kiosk', 'SOK-1', 0, { via: 'ping' })), false);
});

test('switching it back on: empty list = SOK app closed counts again', () => {
  const keep = CONFIG.APP_CLOSED_OFF;
  CONFIG.APP_CLOSED_OFF = [];
  try {
    assert.equal(appClosedIgnored(st('kiosk', 'SOK-1', 0)), false);
  } finally {
    CONFIG.APP_CLOSED_OFF = keep;
  }
});
