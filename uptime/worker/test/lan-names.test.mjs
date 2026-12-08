// LAN display-name overrides by outlet + IP. Run: node worker/test/lan-names.test.mjs
import { applyLanNames } from '../lan-names.js';
import assert from 'node:assert/strict';
const db = (code) => ({ prepare: () => ({ bind: () => ({ first: async () => ({ code }) }) }) });
const pings = [{ device: 'CCTV 00DA', ip: '192.168.1.66' }, { device: 'NVR', ip: '192.168.1.240' }];
const out = await applyLanNames(db('035'), 'o1', pings);
assert.equal(out[0].device, 'CCTV Cashier', 'renamed by IP at Taiping');
assert.equal(out[1].device, 'NVR', 'other IPs untouched');
assert.equal((await applyLanNames(db('036'), 'o2', pings))[0].device, 'CCTV 00DA', 'other outlet with same IP untouched');
console.log('all ok');
