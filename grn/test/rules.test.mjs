// The chaser's rules (worker/rules.js): who gets reminded / escalated, message filling, summaries, upload reminder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, compose, pickLanguage, fill, MAX_CHASES, buildSummary, decideUploadReminder, uploadReminderText } from '../worker/rules.js';

const at = (s) => Date.parse(s); // times written in MYT (+08:00)
const check = (o = {}) => ({
  status: 'missing', business_date: '2026-09-27', submission_type: 'grn',
  due_at: '2026-09-27T23:59:59+08:00', chase_count: 0, last_chased_at: null, escalated_at: null, late_days: 2, ...o,
});
const notRepeat = { misses_in_window: 1, repeat_threshold: 3, repeat_window_days: 14 };
const repeat = { misses_in_window: 3, repeat_threshold: 3, repeat_window_days: 14 };

test('every upload reminds while the GRN is open (no daily or count limit), repeat offenders escalated once missing', () => {
  const now = at('2026-09-30T08:00:00+08:00'); // any hour: uploads drive it, not the clock
  const g = (over) => ({ status: 'pending', business_date: '2026-09-28', uploads_seen: 1, chase_count: 0, escalated_at: null, ...over });
  const off = { misses_in_window: 1, repeat_threshold: 3 };
  const rep = { misses_in_window: 4, repeat_threshold: 3 };
  assert.deepEqual(decide(g({ uploads_seen: 0 }), off, now), { chase: false, escalate: false });   // no report yet
  assert.deepEqual(decide(g(), off, now), { chase: true, escalate: false });                        // upload 1 -> reminder 1
  assert.deepEqual(decide(g({ chase_count: 1 }), off, now), { chase: true, escalate: false });      // 2nd upload same day: reminded again
  assert.deepEqual(decide(g({ uploads_seen: 2, chase_count: 1 }), rep, now), { chase: true, escalate: false }); // not missing yet
  assert.deepEqual(decide(g({ status: 'missing', uploads_seen: 3, chase_count: 2 }), rep, now), { chase: true, escalate: true });
  assert.deepEqual(decide(g({ status: 'missing', uploads_seen: 3, chase_count: 2 }), off, now), { chase: true, escalate: false });
  assert.deepEqual(decide(g({ status: 'missing', uploads_seen: 5, chase_count: MAX_CHASES, escalated_at: 'x' }), rep, now), { chase: true, escalate: false }); // no max count; already escalated once
  // chased earlier today: still reminded on this upload
  const today = new Date(now).toISOString();
  assert.deepEqual(decide(g({ uploads_seen: 3, chase_count: 1, last_chased_at: today }), off, now), { chase: true, escalate: false });
  assert.deepEqual(decide(g({ status: 'on_time' }), rep, now), { chase: false, escalate: false });
  assert.deepEqual(decide(g({ status: 'keyed_after_missing' }), rep, now), { chase: false, escalate: false });
  assert.deepEqual(decide(g({ business_date: '2026-09-20', status: 'missing', uploads_seen: 1 }), rep, now), { chase: false, escalate: false }); // stale backlog
});

test('language: user setting, else outlet default, else English', () => {
  assert.equal(pickLanguage('my', 'ms'), 'my');
  assert.equal(pickLanguage(null, 'zh'), 'zh');
  assert.equal(pickLanguage(null, null), 'en');
  assert.equal(pickLanguage('xx', undefined), 'en');
});

test('messages are filled in the chosen language, name the POs without a GRN, escalation lists the misses', () => {
  const templates = {
    'chase:en': { title: '{type} not keyed — {code} {outlet}', body: 'The {type} for the PO due on {date} ({note}).' },
    'chase:my': { title: '{type} မထည့်ရသေးပါ — {code} {outlet}', body: '{date}' },
    'escalation:en': { title: 'Repeat miss: {code} {outlet}', body: '{misses} misses in {days} days.' },
  };
  const typeLabels = { 'grn:en': 'GRN', 'grn:my': 'GRN (my)' };
  const outlet = { code: '081', name: 'US Pizza Kota Damansara' };
  const en = compose({ templates, typeLabels, key: 'chase', lang: 'en', outlet, check: check({ missing_refs: ['PO-5', 'PO-9'] }), offender: notRepeat });
  assert.equal(en.title, 'GRN not keyed — 081 Kota Damansara');
  assert.equal(en.body, 'The GRN for the PO due on 27/9 (now marked missing). [PO: PO-5, PO-9]');
  const my = compose({ templates, typeLabels, key: 'chase', lang: 'my', outlet, check: check(), offender: notRepeat });
  assert.match(my.title, /^GRN \(my\)/);
  const zh = compose({ templates, typeLabels, key: 'chase', lang: 'zh', outlet, check: check(), offender: notRepeat });
  assert.equal(zh.title, 'GRN not keyed — 081 Kota Damansara', 'missing template falls back to English');
  const esc = compose({ templates, typeLabels, key: 'escalation', lang: 'en', outlet, check: check(), offender: repeat, history: ['2026-09-21', '2026-09-24', '2026-09-27'] });
  assert.equal(esc.body, '3 misses in 14 days. (21/9, 24/9, 27/9)');
  assert.equal(fill('{nope} {code}', { code: '1' }), '{nope} 1');
});

test('chase says when it turns missing (PO delivery date + grace days)', () => {
  const templates = { 'chase:en': { title: '{type} not keyed', body: 'PO due {date} ({note}).' } };
  const base = check({ business_date: '2026-09-28', status: 'pending' });
  assert.equal(compose({ templates, typeLabels: {}, key: 'chase', lang: 'en', outlet: {}, check: base }).body,
    'PO due 28/9 (counted as missing after 30/9 if not keyed).');
  assert.equal(compose({ templates, typeLabels: {}, key: 'chase', lang: 'en', outlet: {}, check: { ...base, status: 'missing' } }).body,
    'PO due 28/9 (now marked missing).');
});

test('Area manager summary: their outlets only, missing listed with dates, nothing to report -> null', () => {
  const outlets = [{ outlet_id: 'a', code: '041' }, { outlet_id: 'b', code: '008' }, { outlet_id: 'c', code: '007' }];
  const checks = [
    { outlet_id: 'a', business_date: '2026-09-29', status: 'missing', uploads_seen: 3 },
    { outlet_id: 'b', business_date: '2026-09-28', status: 'missing', uploads_seen: 3 },
    { outlet_id: 'b', business_date: '2026-09-30', status: 'pending', uploads_seen: 1 },
    { outlet_id: 'c', business_date: '2026-09-30', status: 'pending', uploads_seen: 0 }, // no upload since: not counted
    { outlet_id: 'zzz', business_date: '2026-09-29', status: 'missing', uploads_seen: 3 }, // someone else's outlet
  ];
  assert.deepEqual(buildSummary(outlets, checks, new Set(['c'])), { missing: '008 (28/9), 041 (29/9)', pending: '1', offenders: '007' });
  assert.equal(buildSummary(outlets, [], new Set()), null);
  assert.deepEqual(buildSummary(outlets, [], new Set(['a'])), { missing: '–', pending: '–', offenders: '041' });
});

test('upload reminder for ops: 11:00, again 16:00, only while the Purchases Analysis is missing today', () => {
  const none = { po: false };
  assert.equal(decideUploadReminder(none, 0, at('2026-10-01T10:30:00+08:00')), null);      // too early
  assert.equal(decideUploadReminder(none, 0, at('2026-10-01T11:00:00+08:00')), 'remind');  // first
  assert.equal(decideUploadReminder(none, 1, at('2026-10-01T13:00:00+08:00')), null);      // already sent
  assert.equal(decideUploadReminder(none, 1, at('2026-10-01T16:30:00+08:00')), 'remind');  // second
  assert.equal(decideUploadReminder(none, 2, at('2026-10-01T20:00:00+08:00')), null);      // max 2
  assert.equal(decideUploadReminder({ po: true }, 0, at('2026-10-01T12:00:00+08:00')), null);
  assert.match(uploadReminderText({ po: false }, 'en').body, /Purchases Analysis General/);
  // sales: reminded when known missing; unknown (null/undefined) never; both missing -> both named
  const noon = at('2026-10-01T12:00:00+08:00');
  assert.equal(decideUploadReminder({ po: true, sales: false }, 0, noon), 'remind');
  assert.equal(decideUploadReminder({ po: true, sales: true }, 0, noon), null);
  assert.equal(decideUploadReminder({ po: true, sales: null }, 0, noon), null);
  const both = uploadReminderText({ po: false, sales: false }, 'en').body;
  assert.match(both, /Purchases Analysis General \+ Sales/);
  const onlySales = uploadReminderText({ po: true, sales: false }, 'ms').body;
  assert.match(onlySales, /Sales/);
  assert.doesNotMatch(onlySales, /GRN/);
});
