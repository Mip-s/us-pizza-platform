import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayHavePausedLan, dropPausedLan } from '../core.js';

const pings = [{ device: 'AI-BOX', ip: '192.168.0.99' }, { device: 'KDS-1', ip: '192.168.0.101' }];

test('SS15 AI-BOX is dropped, other devices kept', () => {
  assert.equal(mayHavePausedLan(pings), true);
  assert.deepEqual(dropPausedLan('004', pings).map((p) => p.device), ['KDS-1']);
});

test('an AI-BOX at another outlet is still monitored', () => {
  assert.deepEqual(dropPausedLan('005', pings).map((p) => p.device), ['AI-BOX', 'KDS-1']);
});

test('no lookup needed when no paused name is present', () => {
  assert.equal(mayHavePausedLan([{ device: 'KDS-1' }]), false);
});
