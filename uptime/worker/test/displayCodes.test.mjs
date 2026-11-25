import test from 'node:test';
import assert from 'node:assert/strict';
import { DISPLAY_CODES, displayCode } from '../displayCodes.js';

test('display codes follow Zeoniq, internal key unchanged', () => {
  assert.equal(displayCode('010'), '011'); // Ayer Keroh
  assert.equal(displayCode('011'), '012'); // Kota Laksamana
  assert.equal(displayCode('031'), '034'); // SB Mall
  assert.equal(displayCode('081'), '081'); // Kota Damansara stays on FeedMe code
  assert.equal(displayCode('SG-004'), 'SG06'); // Woodleigh
  assert.equal(displayCode('SG-008'), 'SG08'); // Jurong
  assert.equal(displayCode('999'), '999'); // unknown passes through
});

test('display codes are unique', () => {
  const v = Object.values(DISPLAY_CODES);
  assert.equal(new Set(v).size, v.length);
});
