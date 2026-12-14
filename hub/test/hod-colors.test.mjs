// The hub's outlet health follows each module's own colours (14/12).
import test from 'node:test';
import assert from 'node:assert/strict';
import { isRedException, complaintSignals, salesSignals, stockSignals } from '../worker/hod.js';

const env = { SUPABASE_URL: 'https://x', SUPABASE_SERVICE_ROLE_KEY: 'k', SUPABASE_PUBLISHABLE_KEY: 'p' };
const mockFetch = (routes) => {
  globalThis.fetch = async (url) => {
    const hit = Object.entries(routes).find(([k]) => String(url).includes(k));
    return new Response(JSON.stringify(hit ? hit[1] : []), { status: 200 });
  };
};

test('exception: red as the board badge', () => {
  assert.equal(isRedException({ kind: 'no_sales' }), true);
  assert.equal(isRedException({ kind: 'sales_drop', pct_of_expected: 25, impact: 100 }), true);
  // a sales drop with RM500+ at stake but 30%+ of normal is amber on the board
  assert.equal(isRedException({ kind: 'sales_drop', pct_of_expected: 40, impact: 900 }), false);
  assert.equal(isRedException({ kind: 'discount_spike', impact: 500 }), true);
  assert.equal(isRedException({ kind: 'void_spike', impact: 499 }), false);
});

test('exception: amber drop + red void -> red, text names the red one', async () => {
  mockFetch({
    'exceptions?': [
      { outlet_id: 'a', business_date: '2026-11-20', kind: 'sales_drop', pct_of_expected: 40, impact: 900 },
      { outlet_id: 'a', business_date: '2026-11-21', kind: 'void_spike', value: 620, impact: 620 },
      { outlet_id: 'b', business_date: '2026-11-20', kind: 'sales_drop', pct_of_expected: 45, impact: 800 },
    ],
    'daily_sales?': [{ outlet_id: 'a' }, { outlet_id: 'b' }, { outlet_id: 'c' }],
  });
  const out = await salesSignals(env, ['a', 'b', 'c', 'd'], Date.parse('2026-12-14T09:00:00Z'));
  assert.equal(out.a.status, 'red');
  assert.equal(out.a.text, 'Voids RM620 (21/11)');
  assert.equal(out.b.status, 'amber');
  assert.equal(out.c.status, 'green');
  assert.equal(out.d.status, 'grey');
});

test('review: low rating amber, food safety + possible food safety red', async () => {
  mockFetch({
    'review_alerts?': [
      { outlet_id: 'a', severity: 'high', reviews: { rating: 1 } },
      { outlet_id: 'b', severity: 'critical', reviews: { rating: 1 } },
      { outlet_id: 'c', severity: 'fs_check', reviews: { rating: 2 } },
      { outlet_id: 'd', severity: 'misclick', reviews: { rating: 1 } },
    ],
  });
  const out = await complaintSignals(env, ['a', 'b', 'c', 'd'], Date.now());
  assert.equal(out.a.status, 'amber');
  assert.equal(out.b.status, 'red');
  assert.equal(out.c.status, 'red');
  assert.equal(out.c.fsCheck, 1);
  assert.equal(out.c.open, 0);
  assert.equal(out.d.status, 'grey');
});

test('GRN: missing in 14 days amber, repeat offender red', async () => {
  mockFetch({
    'outlet_compliance?': [
      { outlet_id: 'a', is_repeat_offender: true, misses_in_window: 3, recent_deliveries: 5 },
      { outlet_id: 'b', is_repeat_offender: false, misses_in_window: 1, recent_deliveries: 5 },
      { outlet_id: 'c', is_repeat_offender: false, misses_in_window: 0, recent_deliveries: 5 },
    ],
    'compliance_checks?': [{ outlet_id: 'a' }, { outlet_id: 'b' }],
  });
  const out = await stockSignals(env, 'Bearer x', Date.now());
  assert.equal(out.a.status, 'red');
  assert.equal(out.b.status, 'amber');
  assert.equal(out.b.text, '1 missing GRN · last 14 days');
  assert.equal(out.c.status, 'green');
});
