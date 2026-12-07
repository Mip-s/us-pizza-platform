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

import { dropPausedStations } from '../core.js';

test('KD KDS-3 is left out of the mirrored stations, other stations kept', () => {
  const outlets = [{ outlet_id: 'kd', code: '081' }, { outlet_id: 'x', code: '005' }];
  const stations = [
    { outlet_id: 'kd', channel: 'kds', station: 'KDS-3' },
    { outlet_id: 'kd', channel: 'kds', station: 'KDS-1' },
    { outlet_id: 'x', channel: 'kds', station: 'KDS-3' },
  ];
  assert.deepEqual(dropPausedStations(outlets, stations).map((s) => `${s.outlet_id}|${s.station}`), ['kd|KDS-1', 'x|KDS-3']);
});

import { isHiddenOutlet } from '../core.js';

test('Singapore outlets are hidden, Malaysian ones kept', () => {
  assert.equal(isHiddenOutlet({ code: 'SG-002', region: 'Singapore' }), true);
  assert.equal(isHiddenOutlet({ code: 'X1', country: 'SG' }), true);
  assert.equal(isHiddenOutlet({ code: '081', country: 'MY', region: 'Klang Valley' }), false);
});
