// Monitor setup page (static/a/2g9br4/monitor.html): the install.cmd it builds in the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = path.join(here, '..', 'static', 'a', '2g9br4');
const files = path.join(here, '..', 'static', 'f', '2g9br4');
const read = (p) => fs.readFileSync(p, 'utf8');
// a plain browser script: run it like the page does and take window.MonitorBuild
const win = {};
vm.runInNewContext(read(path.join(page, 'monitor-build.js')).replace(/\}\)\(this\);\s*$/, '})(win);'), { win });
const B = win.MonitorBuild;
const plain = (v) => JSON.parse(JSON.stringify(v)); // objects from the vm context
const lanAll = JSON.parse(read(path.join(page, 'lan.json')));
const template = read(path.join(page, 'lan-template.ps1'));
const posDirs = fs.readdirSync(files).map((f) => path.join(files, f, 'POS')).filter((d) => fs.existsSync(path.join(d, 'telegraf.conf')));
const codeOf = (conf) => conf.match(/outlet_code = "([^"]+)"/)[1];
// the same regex setup.ps1 / the install.cmd one-liner use
const part = (cmd, name) => {
  const m = cmd.match(new RegExp('::==FILE ' + name.replace(/\./g, '\\.') + '==\\r\\n([\\s\\S]*?)\\r\\n::==END=='));
  return m && m[1] + '\r\n';
};

test('lan-template + lan.json rebuild every outlet lan.ps1 byte for byte', () => {
  let n = 0;
  for (const d of posDirs) {
    const ps = path.join(d, 'lan.ps1');
    if (!fs.existsSync(ps)) continue;
    const code = codeOf(read(path.join(d, 'telegraf.conf')));
    assert.equal(B.buildLan(template, code, lanAll[code]), read(ps), d);
    n++;
  }
  assert.ok(n > 20);
});

test('unchanged choices give the same telegraf.conf apart from the app-check comments', () => {
  const strip = (s) => s.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim() && !l.startsWith('#') && !/lan\.ps1/.test(l)).join('\n');
  for (const d of posDirs) {
    const conf = read(path.join(d, 'telegraf.conf'));
    const n = (lanAll[codeOf(conf)] || []).length;
    const out = B.buildConf(conf, B.currentApp(conf), n);
    assert.equal(strip(out), strip(conf), d);
    assert.equal((out.match(/\[\[inputs\.procstat\]\]/g) || []).length, 1);
    assert.ok(!/[^\r]\n/.test(out), 'CRLF only');
  }
});

test('app choices: other exe, pick on the POS, none', () => {
  const conf = read(path.join(files, 'PandanIndah', 'POS', 'telegraf.conf'));
  assert.deepEqual(plain(B.currentApp(conf)), { mode: 'exe', exe: 'Zeoniq.Pos.exe' });
  const other = B.buildConf(conf, { mode: 'exe', exe: 'MyPos.exe' }, 0);
  assert.match(other, /exe = "MyPos\.exe"/);
  assert.doesNotMatch(other, /Zeoniq|inputs\.exec/);
  assert.match(B.buildConf(conf, { mode: 'pick' }, 1), /exe = "__PICK_APP__"[\s\S]*inputs\.exec/);
  assert.doesNotMatch(B.buildConf(conf, { mode: 'none' }, 1), /procstat/);
  // building twice (a custom conf as input) stays stable
  const twice = B.buildConf(B.buildConf(conf, { mode: 'pick' }, 2), { mode: 'exe', exe: 'A.exe' }, 2);
  assert.equal(twice, B.buildConf(conf, { mode: 'exe', exe: 'A.exe' }, 2));
  assert.deepEqual(B.checkApp({ mode: 'exe', exe: 'zeoniq' }).length, 1);
  assert.deepEqual(plain(B.checkApp({ mode: 'exe', exe: 'Zeoniq.Pos.exe' })), []);
});

test('install.cmd carries the files after exit and keeps the normal install steps', () => {
  const d = path.join(files, 'PandanIndah', 'POS');
  const conf0 = read(path.join(d, 'telegraf.conf'));
  const install = read(path.join(d, 'install.cmd'));
  const devs = [...lanAll['008'], { n: 'TV Left', k: 'display', ip: '192.168.0.30', mac: '' }];
  const conf = B.buildConf(conf0, { mode: 'pick' }, devs.length);
  const lan = B.buildLan(template, '008', devs);
  const cmd = B.buildInstall({ folder: 'PandanIndah', code: '008' }, install, conf, lan);
  assert.ok(!/[^\r]\n/.test(cmd), 'CRLF only');
  assert.equal(part(cmd, 'telegraf.conf'), conf);
  assert.equal(part(cmd, 'lan.ps1'), lan);
  assert.match(part(cmd, 'setup.ps1'), /Read-Host/);
  assert.match(cmd, /^set VER=1\.40\.3\r$/m);
  assert.match(cmd, /^set WANT=273867d9/m);
  // the commands end before the files; the only labels are :fail
  const head = cmd.slice(0, cmd.indexOf('\r\n::==FILE'));
  assert.match(head, /exit \/b 1\r\nREM/);
  assert.deepEqual(cmd.split('\r\n').filter((l) => /^:[^:]/.test(l)), [':fail']);
  // every line except the extra config steps comes from the normal installer
  const normal = new Set(install.split('\r\n'));
  const extra = head.split('\r\n').filter((l) => l && !normal.has(l));
  assert.ok(extra.every((l) => /^(title|REM|set "SELF|echo \[3\/5\]|powershell)/.test(l)), extra.join('\n'));
  // without LAN devices: no lan.ps1 part and no LAN test run
  const plain = B.buildInstall({ folder: 'PandanIndah' }, install, B.buildConf(conf0, { mode: 'none' }, 0), null);
  assert.equal(part(plain, 'lan.ps1'), null);
  assert.doesNotMatch(plain, /LAN check result/);
});

test('device checks and arp paste', () => {
  assert.deepEqual(plain(B.checkDevices([{ n: 'NVR', k: 'nvr', ip: '192.168.0.2', mac: 'd4:d6:df:91:6a:5e' }])), []);
  const bad = B.checkDevices([
    { n: "it's", k: 'nvr', ip: '192.168.0.2', mac: '' },
    { n: 'A', k: 'x', ip: '192.168.0.300', mac: '12-34' },
    { n: 'a', k: 'nvr', ip: '1.2.3.4', mac: '' },
  ]);
  assert.equal(bad.length, 5, bad.join('\n'));
  const arp = `Interface: 192.168.0.10 --- 0x7
  Internet Address      Physical Address      Type
  192.168.0.1           50-91-e3-aa-bb-cc     dynamic
  192.168.0.20          d4-d6-df-91-6a-5e     dynamic
  192.168.0.255         ff-ff-ff-ff-ff-ff     static
  224.0.0.22            01-00-5e-00-00-16     static
  192.168.0.20          d4-d6-df-91-6a-5e     dynamic`;
  assert.deepEqual(plain(B.parseArp(arp)), [
    { ip: '192.168.0.1', mac: '50-91-E3-AA-BB-CC', info: '' },
    { ip: '192.168.0.20', mac: 'D4-D6-DF-91-6A-5E', info: '' },
  ]);
  assert.equal(B.csvRows('008', [{ n: 'NVR', k: 'nvr', ip: '1.2.3.4', mac: '' }]), '008,NVR,nvr,1.2.3.4,monitor setup page,');
});

test('scan.cmd list: tick list guesses', () => {
  const scan = '#usp-scan 192.168.0.0 from 192.168.0.10\r\n192.168.0.1\t50-91-E3-AA-BB-CC\trouter (gateway)\r\n' +
    '192.168.0.240\tD4-D6-DF-91-6A-5E\tCCTV VIGI NVR1008H\r\n192.168.0.30\tC8-FB-54-11-22-33\t\r\n192.168.0.31\t02-11-22-33-44-55\tdesktop-x';
  const got = plain(B.parseArp(scan));
  assert.equal(got.length, 4);
  assert.equal(got[1].info, 'CCTV VIGI NVR1008H');
  const pre = B.prefixKinds(lanAll);
  assert.deepEqual(got.map((d) => B.suggest(d, pre).kind), ['router', 'nvr', 'kds', 'other']);
  assert.match(B.suggest(got[2], pre).why, /same maker as \d+ KDS screens/);
});

test('helper.ps1 answers only the setup page addresses, on the CSP port', async () => {
  const ps = read(path.join(page, 'helper.ps1'));
  const { HUB_URL } = await import('../../shared/platform.js');
  const { SETUP_HELPER, headersFile } = await import('../../shared/security-headers.js');
  const origins = ps.match(/\$ORIGINS = @\(([^)]*)\)/)[1];
  assert.ok(origins.includes(new URL(HUB_URL).origin), 'hub address allowed');
  assert.equal(SETUP_HELPER, 'http://127.0.0.1:' + ps.match(/\$PORT = (\d+)/)[1]);
  assert.match(headersFile(), new RegExp('/a/\\*[\\s\\S]*connect-src \'self\' ' + SETUP_HELPER.replace(/[.]/g, '\\.')));
  assert.match(read(path.join(page, 'monitor.html')), new RegExp("HELPER = '" + SETUP_HELPER + "'"));
});
