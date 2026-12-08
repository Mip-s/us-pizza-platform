// 26/10 (M6): the board reads every compliance check, not just the first 1000 (Supabase's per-request cap).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readAll } from '../src/data.js';

test('readAll pages until a short page, keeping the newest rows', async () => {
  const total = 2345;
  const ranges = [];
  const makeQuery = () => ({
    range: async (from, to) => {
      ranges.push([from, to]);
      return { data: Array.from({ length: Math.max(0, Math.min(to, total - 1) - from + 1) }, (_, i) => from + i), error: null };
    },
  });
  const rows = await readAll(makeQuery);
  assert.equal(rows.length, total);
  assert.equal(rows.at(-1), total - 1); // newest day (sorted oldest first) is not dropped
  assert.deepEqual(ranges, [[0, 999], [1000, 1999], [2000, 2999]]);
});

test('readAll passes Supabase errors on', async () => {
  await assert.rejects(readAll(() => ({ range: async () => ({ data: null, error: { message: 'boom' } }) })), /boom/);
});
