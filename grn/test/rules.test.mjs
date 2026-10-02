import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, compose, pickLanguage, fill, MAX_CHASES, decideGrn, buildSummary, decideUploadReminder, uploadReminderText } from '../worker/rules.js';

const H = 3600e3;
const at = (s) => Date.parse(s); // times written in MYT (+08:00)
const check = (o = {}) => ({
  status: 'missing', business_date: '2026-09-27', submission_type: 'stock_count',
  due_at: '2026-09-28T10:00:00+08:00', chase_count: 0, last_chased_at: null, escalated_at: null, ...o,
});
const rule = { escalate_after_hours: 4 };
const notRepeat = { misses_in_window: 1, repeat_threshold: 3, repeat_window_days: 14 };
const repeat = { misses_in_window: 3, repeat_threshold: 3, repeat_window_days: 14 };

test('missing after due: chase the outlet', () => {
  assert.deepEqual(decide(check(), notRepeat, rule, at('2026-09-28T10:30:00+08:00')), { chase: true, escalate: false });
});
test('not yet due / not missing: nothing', () => {
  assert.deepEqual(decide(check({ status: 'pending' }), notRepeat, rule, at('2026-09-28T10:30:00+08:00')), { chase: false, escalate: false });
  assert.deepEqual(decide(check({ status: 'on_time' }), repeat, rule, at('2026-09-28T16:00:00+08:00')), { chase: false, escalate: false });
});
test('no pushes at night', () => {
  assert.deepEqual(decide(check(), repeat, rule, at('2026-09-28T23:30:00+08:00')), { chase: false, escalate: false });
  assert.deepEqual(decide(check(), repeat, rule, at('2026-09-29T08:30:00+08:00')), { chase: false, escalate: false });
});
test('re-chase every 3 h, at most 3 times', () => {
  const c = check({ chase_count: 1, last_chased_at: '2026-09-28T10:30:00+08:00' });
  assert.equal(decide(c, notRepeat, rule, at('2026-09-28T12:00:00+08:00')).chase, false);
  assert.equal(decide(c, notRepeat, rule, at('2026-09-28T13:30:00+08:00')).chase, true);
  assert.equal(decide(check({ chase_count: MAX_CHASES, last_chased_at: '2026-09-28T10:00:00+08:00' }), notRepeat, rule, at('2026-09-28T20:00:00+08:00')).chase, false);
});
test('repeat offender escalates once, 4 h after due; first-time misser never escalates', () => {
  assert.equal(decide(check(), repeat, rule, at('2026-09-28T13:00:00+08:00')).escalate, false);
  assert.equal(decide(check(), repeat, rule, at('2026-09-28T14:00:00+08:00')).escalate, true);
  assert.equal(decide(check({ escalated_at: '2026-09-28T14:00:00+08:00' }), repeat, rule, at('2026-09-28T17:00:00+08:00')).escalate, false);
  assert.equal(decide(check(), notRepeat, rule, at('2026-09-28T20:00:00+08:00')).escalate, false);
});
test('old counts are not chased any more', () => {
  assert.deepEqual(decide(check({ business_date: '2026-09-20', due_at: '2026-09-21T10:00:00+08:00' }), repeat, rule, at('2026-09-28T12:00:00+08:00')), { chase: false, escalate: false });
});
test('language: user setting, else outlet default, else English', () => {
  assert.equal(pickLanguage('my', 'ms'), 'my');
  assert.equal(pickLanguage(null, 'zh'), 'zh');
  assert.equal(pickLanguage(null, null), 'en');
  assert.equal(pickLanguage('xx', undefined), 'en');
});
test('messages are filled in the chosen language, escalation lists the misses', () => {
  const templates = {
    'chase:en': { title: '{type} missing — {code} {outlet}', body: 'The {type} for {date} was due {due}.' },
    'chase:my': { title: '{type} မထည့်ရသေးပါ — {code} {outlet}', body: '{date} {due}' },
    'escalation:en': { title: 'Repeat miss: {code} {outlet}', body: '{misses} misses in {days} days.' },
  };
  const typeLabels = { 'stock_count:en': 'Daily stock count', 'stock_count:my': 'နေ့စဉ် စတော့ရေတွက်ခြင်း' };
  const outlet = { code: '081', name: 'US Pizza Kota Damansara' };
  const en = compose({ templates, typeLabels, key: 'chase', lang: 'en', outlet, check: check(), offender: notRepeat });
  assert.equal(en.title, 'Daily stock count missing — 081 Kota Damansara');
  assert.equal(en.body, 'The Daily stock count for 27/9 was due 28/9 10:00.');
  const my = compose({ templates, typeLabels, key: 'chase', lang: 'my', outlet, check: check(), offender: notRepeat });
  assert.match(my.title, /^နေ့စဉ်/);
  const zh = compose({ templates, typeLabels, key: 'chase', lang: 'zh', outlet, check: check(), offender: notRepeat });
  assert.equal(zh.title, en.title, 'missing template falls back to English');
  const esc = compose({ templates, typeLabels, key: 'escalation', lang: 'en', outlet, check: check(), offender: repeat, history: ['2026-09-21', '2026-09-24', '2026-09-27'] });
  assert.equal(esc.body, '3 misses in 14 days. (21/9, 24/9, 27/9)');
  assert.equal(fill('{nope} {code}', { code: '1' }), '{nope} 1');
});

test('GRN messages name the delivery orders without a received note', () => {
  const templates = { 'chase:en': { title: '{type} missing — {code}', body: 'The {type} for {date} was due {due}.' } };
  const typeLabels = { 'grn:en': 'GRN' };
  const m = compose({ templates, typeLabels, key: 'chase', lang: 'en', outlet: { code: '003', name: 'X' },
    check: check({ submission_type: 'grn', missing_refs: ['DO-5', 'DO-9'] }), offender: notRepeat });
  assert.equal(m.title, 'GRN missing — 003');
  assert.equal(m.body, 'The GRN for 27/9 was due 28/9 10:00. [DO: DO-5, DO-9]');
});

test('GRN: one reminder per upload day (max 3), repeat offenders escalated once missing', () => {
  const grnRule = { frequency: 'per_delivery', match_after_days: 2 };
  const now = at('2026-09-30T08:00:00+08:00'); // any hour: uploads drive it, not the clock
  const g = (over) => ({ status: 'pending', business_date: '2026-09-28', uploads_seen: 1, chase_count: 0, escalated_at: null, ...over });
  const off = { misses_in_window: 1, repeat_threshold: 3 };
  const rep = { misses_in_window: 4, repeat_threshold: 3 };
  assert.deepEqual(decide(g({ uploads_seen: 0 }), off, grnRule, now), { chase: false, escalate: false });   // no report yet
  assert.deepEqual(decide(g(), off, grnRule, now), { chase: true, escalate: false });                        // upload 1 -> reminder 1
  assert.deepEqual(decide(g({ chase_count: 1 }), off, grnRule, now), { chase: false, escalate: false });     // 2nd upload same day
  assert.deepEqual(decide(g({ uploads_seen: 2, chase_count: 1 }), rep, grnRule, now), { chase: true, escalate: false }); // not missing yet
  assert.deepEqual(decide(g({ status: 'missing', uploads_seen: 3, chase_count: 2 }), rep, grnRule, now), { chase: true, escalate: true });
  assert.deepEqual(decide(g({ status: 'missing', uploads_seen: 3, chase_count: 2 }), off, grnRule, now), { chase: true, escalate: false });
  assert.deepEqual(decide(g({ status: 'missing', uploads_seen: 5, chase_count: MAX_CHASES, escalated_at: 'x' }), rep, grnRule, now), { chase: false, escalate: false });
  assert.deepEqual(decide(g({ status: 'on_time' }), rep, grnRule, now), { chase: false, escalate: false });
  assert.deepEqual(decide(g({ business_date: '2026-09-20', status: 'missing', uploads_seen: 1 }), rep, grnRule, now), { chase: false, escalate: false }); // stale backlog
  assert.equal(typeof decideGrn, 'function');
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

test('upload reminder for ops: 11:00, again 16:00, only while a report is missing today', () => {
  const none = { do: false, po: false };
  assert.equal(decideUploadReminder(none, 0, at('2026-10-01T10:30:00+08:00')), null);      // too early
  assert.equal(decideUploadReminder(none, 0, at('2026-10-01T11:00:00+08:00')), 'remind');  // first
  assert.equal(decideUploadReminder(none, 1, at('2026-10-01T13:00:00+08:00')), null);      // already sent
  assert.equal(decideUploadReminder(none, 1, at('2026-10-01T16:30:00+08:00')), 'remind');  // second
  assert.equal(decideUploadReminder(none, 2, at('2026-10-01T20:00:00+08:00')), null);      // max 2
  assert.equal(decideUploadReminder({ do: true, po: false }, 0, at('2026-10-01T12:00:00+08:00')), 'remind');
  assert.equal(decideUploadReminder({ do: true, po: true }, 0, at('2026-10-01T12:00:00+08:00')), null);
  assert.match(uploadReminderText({ do: true, po: false }, 'en').body, /Purchases Analysis General/);
  assert.doesNotMatch(uploadReminderText({ do: true, po: false }, 'en').body, /Delivery Order/);
});

test('GRN chase says when it turns missing (no more "reminder n of 3")', () => {
  const templates = { 'chase:en': { title: '{type} not keyed', body: 'Delivery on {date} ({note}).' } };
  const base = { submission_type: 'grn', business_date: '2026-09-28', status: 'pending', reminder: 2, max: 3, late_days: 2 };
  assert.equal(compose({ templates, typeLabels: {}, key: 'chase', lang: 'en', outlet: { code: '007', name: 'Dang Wangi' }, check: base }).body,
    'Delivery on 28/9 (counted as missing after 30/9 if not keyed).');
  assert.equal(compose({ templates, typeLabels: {}, key: 'chase', lang: 'en', outlet: {}, check: { ...base, status: 'missing' } }).body,
    'Delivery on 28/9 (now marked missing).');
  assert.equal(compose({ templates, typeLabels: {}, key: 'chase', lang: 'en', outlet: {}, check: { ...base, submission_type: 'closing_count', late_days: null } }).body,
    'Delivery on 28/9 (reminder 2 of 3).');
});
