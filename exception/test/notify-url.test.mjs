import test from 'node:test';
import assert from 'node:assert/strict';
import { exceptionUrl } from '../worker/notify.js';

test('push link: one outlet is searched, several are narrowed, too many open the list', () => {
  assert.equal(exceptionUrl([{ code: '081' }, { code: '081' }]), '/exception?q=081');
  assert.equal(exceptionUrl([{ code: '081' }, { code: '004' }]), `/exception?outlets=${encodeURIComponent('081,004')}`);
  assert.equal(exceptionUrl(Array.from({ length: 31 }, (_, i) => ({ code: String(i) }))), '/exception');
  assert.equal(exceptionUrl([{ code: '?' }]), '/exception');
});
