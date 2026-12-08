import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleDelete } from '../worker/import.js';

// handleDelete with a fake PostgREST: records every DELETE url
async function run(body) {
  const urls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    urls.push(decodeURIComponent(String(url)).replace('https://x.test/rest/v1/', ''));
    return new Response(null, { status: 204, headers: { 'Content-Range': '*/3' } });
  };
  try {
    const r = await handleDelete(body, { SUPABASE_URL: 'https://x.test', SUPABASE_SERVICE_ROLE_KEY: 'k' });
    return { r, urls };
  } finally {
    globalThis.fetch = real;
  }
}
const OUT = '0b4c1a52-0000-4000-8000-000000000001';

test('default deletes sales, voids and their open exceptions for all outlets', async () => {
  const { r, urls } = await run({ from: '2026-11-01', to: '2026-11-03' });
  assert.equal(urls.length, 3);
  assert.ok(urls[0].startsWith('daily_sales?') && urls[1].startsWith('daily_voids?'));
  assert.ok(!urls.some((u) => u.includes('outlet_id')));
  assert.deepEqual([r.sales, r.voids, r.exceptions], [3, 3, 3]);
});

test('kind=voids only touches voids and void_spike exceptions, for one outlet', async () => {
  const { r, urls } = await run({ from: '2026-11-01', to: '2026-11-03', kind: 'voids', outlet_id: OUT });
  assert.equal(urls.length, 2);
  assert.ok(urls[0].startsWith('daily_voids?') && urls[0].includes(`outlet_id=eq.${OUT}`));
  assert.ok(urls[1].includes('kind=in.(void_spike)'));
  assert.equal(r.sales, 0);
});

test('kind=sales leaves voids alone', async () => {
  const { urls } = await run({ from: '2026-11-01', to: '2026-11-03', kind: 'sales' });
  assert.ok(!urls.some((u) => u.startsWith('daily_voids')));
  assert.ok(urls.at(-1).includes('sales_drop,no_sales,discount_spike'));
});

test('rejects a bad range, kind or outlet', async () => {
  await assert.rejects(run({ from: '2026-11-03', to: '2026-11-01' }), /date range/);
  await assert.rejects(run({ from: '2026-11-01', to: '2026-11-03', kind: 'x' }), /kind/);
  await assert.rejects(run({ from: '2026-11-01', to: '2026-11-03', outlet_id: 'a;b' }), /outlet/);
});
