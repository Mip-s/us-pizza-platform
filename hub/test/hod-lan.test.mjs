import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceSignal, lanDownNames } from '../worker/hod.js';
const now = Date.now();
const pos = { channel: 'pos', station: 'POS-1', status: 'normal', last_seen_at: now - 60000 };
test('lan down -> amber', () => {
  const lan = [{ device: 'NVR', ok: 0, by_station: 'pos|POS-1', last_seen_at: now - 7 * 60000 }];
  const names = lanDownNames(lan, [pos], true, now);
  assert.deepEqual(names, ['NVR']);
  assert.equal(deviceSignal([pos], names).status, 'amber');
});
test('pos offline -> no lan', () => {
  const lan = [{ device: 'NVR', ok: 0, by_station: 'pos|POS-1', last_seen_at: now - 60000 }];
  assert.deepEqual(lanDownNames(lan, [{ ...pos, status: 'confirmed', last_seen_at: now - 60 * 60000 }], true, now), []);
});
test('stale while open -> ignored, closed -> kept', () => {
  const lan = [{ device: 'NVR', ok: 0, by_station: 'pos|POS-1', last_seen_at: now - 60 * 60000 }];
  const p = { ...pos, last_seen_at: now - 60 * 60000 };
  assert.deepEqual(lanDownNames(lan, [{ ...p, status: 'suspected' }], true, now), []);
  assert.deepEqual(lanDownNames(lan, [{ ...p, status: 'suspected' }], false, now), ['NVR']);
});
test('red stays red', () => {
  assert.equal(deviceSignal([{ ...pos, status: 'confirmed' }], ['NVR']).status, 'red');
});
