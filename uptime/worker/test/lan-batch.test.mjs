// One Automate flow reports many pings as "lanbatch" (Kota Damansara). Run: node worker/test/lan-batch.test.mjs
import { expandLanBatch, hasLanBatch } from '../lan-batch.js';
import { parseLanPings, parseTelegraf } from '../core.js';
import assert from 'node:assert/strict';
const body = { metrics: [{ name: 'lanbatch', tags: { channel: 'pos', station: 'POS-1', results: '103=0,104=1,105=0,121=0,123=1,230=0,231=0,229=1,54=0,999=0,' }, fields: { n: 1 } }] };
assert.ok(hasLanBatch(body));
const x = expandLanBatch(body, '081');
const st = parseTelegraf(x);
assert.equal(st.get('kds|KDS-1').ok, 1);
assert.equal(st.get('kds|KDS-2').ok, 0);
assert.equal(st.get('kds|KDS-3').ok, 1);
assert.ok(st.has('pos|POS-1'), 'the POS is alive');
assert.equal(st.size, 4, 'LAN devices never become stations');
const lan = parseLanPings(x);
assert.equal(lan.length, 6);
assert.deepEqual(lan.find((d) => d.device === 'LBL-WTR'), { ...lan.find((d) => d.device === 'LBL-WTR'), kind: 'printer', ok: 0, ip: '192.168.51.123' });
assert.equal(lan.find((d) => d.device === 'TV-43').ok, 1);
assert.equal(expandLanBatch(body, '001').metrics.length, 1, 'unknown outlet: nothing expanded');
console.log('all ok');
