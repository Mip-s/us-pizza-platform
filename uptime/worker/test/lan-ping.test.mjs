// LAN device pings (CCTV etc.) must be parsed separately and never become stations. Run: node worker/test/lan-ping.test.mjs
import { parseLanPings, parseTelegraf } from '../core.js';
import assert from 'node:assert/strict';
const ping = (device, rc, ts, extra = {}) => ({
  name: 'ping', timestamp: ts,
  tags: { pos_station: 'POS-1', lan_device: device, lan_kind: device.startsWith('CAM') ? 'camera' : 'nvr', url: '192.168.0.10', ...extra },
  fields: { result_code: rc },
});
const body = { metrics: [ping('NVR', 0, 100), ping('CAM-01', 1, 100), ping('CAM-01', 0, 160), { name: 'mem', timestamp: 100, tags: { pos_station: 'POS-1' }, fields: { total: 1 } }, ping('', 0, 100, { lan_device: '' })] };
const lan = parseLanPings(body);
assert.equal(lan.length, 2, 'unnamed + non-ping ignored, duplicates merged');
assert.equal(lan.find((d) => d.device === 'CAM-01').ok, 1, 'newest reading wins');
assert.equal(lan.find((d) => d.device === 'NVR').kind, 'nvr');
assert.equal(lan[0].by, 'pos|POS-1');
assert.equal(parseLanPings({ metrics: [ping('CAM-02', 1, 100)] })[0].ok, 0, 'result_code 1 = no reply');
assert.equal(parseLanPings({ metrics: [ping('X', 0, 1, { lan_kind: 'toaster' })] })[0].kind, 'other');
assert.equal(parseLanPings({ metrics: [ping('SW01', 1, 100, { lan_kind: 'switch' })] }).length, 0, 'switches are ignored');
// LAN pings only prove the POS is alive; they never create a station entry of their own
assert.deepEqual([...parseTelegraf(body).keys()], ['pos|POS-1']);
console.log('all ok');
