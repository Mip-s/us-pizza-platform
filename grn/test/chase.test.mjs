// Full chaser run against a fake Supabase (fetch stub): who gets what, in which language, what is logged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runChaser } from '../worker/chase.js';

const NOW = Date.parse('2026-09-28T14:30:00+08:00');
const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc' };

function fakeSupabase() {
  const calls = [];
  const data = {
    compliance_checks: [
      // POs due 25/9 still without a GRN after 3 upload days. 081: first miss -> reminder only;
      // 002: repeat offender -> reminder + escalation
      { id: 1, outlet_id: 'o81', business_date: '2026-09-25', submission_type: 'grn', due_at: '2026-09-25T23:59:59+08:00', status: 'missing', chase_count: 0, last_chased_at: null, escalated_at: null, uploads_seen: 3, missing_refs: ['PO-1'] },
      { id: 2, outlet_id: 'o02', business_date: '2026-09-25', submission_type: 'grn', due_at: '2026-09-25T23:59:59+08:00', status: 'missing', chase_count: 1, last_chased_at: '2026-09-27T10:30:00+08:00', escalated_at: null, uploads_seen: 3, missing_refs: ['PO-2'] },
    ],
    rules: [{ submission_type: 'grn', match_after_days: 2 }],
    outlet_compliance: [
      { outlet_id: 'o81', submission_type: 'grn', misses_in_window: 1, repeat_threshold: 3, repeat_window_days: 14 },
      { outlet_id: 'o02', submission_type: 'grn', misses_in_window: 4, is_repeat_offender: true, repeat_threshold: 3, repeat_window_days: 14 },
    ],
    message_templates: [
      { template_key: 'chase', language: 'en', title: 'EN chase {code}', body: 'due {due}' },
      { template_key: 'chase', language: 'my', title: 'MY chase {code}', body: 'due {due}' },
      { template_key: 'escalation', language: 'en', title: 'EN esc {code}', body: '{misses} in {days}' },
      { template_key: 'escalation', language: 'ms', title: 'MS esc {code}', body: '{misses} dalam {days}' },
    ],
    type_labels: [{ submission_type: 'grn', language: 'en', label: 'GRN' }],
    outlets: [
      { outlet_id: 'o81', code: '081', name: 'US Pizza Kota Damansara', area_manager_id: 'am1' },
      { outlet_id: 'o02', code: '002', name: 'US Pizza Ampang', area_manager_id: 'am1' },
    ],
    outlet_managers: [{ outlet_id: 'o81', user_id: 'u-om81' }, { outlet_id: 'o02', user_id: 'u-om02' }],
    outlet_settings: [{ outlet_id: 'o81', default_language: 'en' }, { outlet_id: 'o02', default_language: 'en' }],
    area_managers: [{ id: 'am1', user_id: 'u-am' }],
    profiles_ops: [{ user_id: 'u-hod' }],
    profiles: [
      { user_id: 'u-om81', role: 'outlet_manager', preferred_language: 'my' },
      { user_id: 'u-om02', role: 'outlet_manager', preferred_language: null },
      { user_id: 'u-am', role: 'area_manager', preferred_language: 'ms' },
      { user_id: 'u-hod', role: 'operations_team', preferred_language: null },
    ],
    history: [{ outlet_id: 'o02', business_date: '2026-09-21' }, { outlet_id: 'o02', business_date: '2026-09-24' }, { outlet_id: 'o81', business_date: '2026-09-24' }, { outlet_id: 'o02', business_date: '2026-09-25' }],
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    calls.push({ method, u, body: init.body ? JSON.parse(init.body) : undefined });
    const ok = (b) => new Response(b === undefined ? '' : JSON.stringify(b), { status: 200 });
    if (u.includes('/rpc/run_compliance')) return ok([]);
    if (method !== 'GET') return ok();
    if (u.includes('compliance_checks?select=outlet_id,business_date')) return ok(data.history);
    if (u.includes('compliance_checks?')) return ok(data.compliance_checks);
    if (u.includes('role=eq.operations_team')) return ok(data.profiles_ops);
    for (const k of ['rules', 'outlet_compliance', 'message_templates', 'type_labels', 'outlet_managers', 'outlet_settings', 'area_managers', 'profiles', 'outlets']) {
      if (u.includes(`/rest/v1/${k}?`)) return ok(data[k]);
    }
    throw new Error(`unexpected ${u}`);
  };
  return calls;
}

test('chases first-time missers, escalates repeat offenders, in each person\'s language, and logs it', async () => {
  const calls = fakeSupabase();
  const sent = [];
  const send = async (_env, uid, msg) => { sent.push({ uid, ...msg }); return uid === 'u-hod' ? 0 : 1; };
  const r = await runChaser(env, NOW, { send });

  assert.deepEqual(r, { missing: 2, chased: 2, escalated: 1, messages: 4, delivered: 3 });
  const to = (uid) => sent.filter((s) => s.uid === uid);
  assert.equal(to('u-om81')[0].title, 'MY chase 081', 'Burmese for the 081 manager');
  assert.equal(to('u-om02')[0].title, 'EN chase 002', 'no setting -> outlet default English');
  assert.equal(to('u-am')[0].title, 'MS esc 002', 'area manager escalation in Malay');
  assert.equal(to('u-am')[0].body, '4 dalam 14 (21/9, 24/9, 25/9) [PO: PO-2]');
  assert.equal(to('u-om81')[0].body, 'due 25/9 23:59 [PO: PO-1]', 'names the PO without a GRN');
  assert.equal(to('u-hod').length, 1, 'HOD gets the escalation');
  assert.equal(sent.filter((s) => s.title.includes('081') && s.title.includes('esc')).length, 0, '081 is not escalated');

  const logs = calls.filter((c) => c.method === 'POST' && c.u.includes('/chase_log')).flatMap((c) => c.body);
  assert.equal(logs.length, 4);
  const hodLog = logs.find((l) => l.recipient_user_id === 'u-hod');
  assert.equal(hodLog.delivered, false);
  assert.equal(hodLog.error, 'no device with alerts enabled');
  const patches = calls.filter((c) => c.method === 'PATCH').map((c) => ({ u: decodeURIComponent(c.u), ...c.body }));
  assert.equal(patches.find((p) => p.u.includes('id=in.(1)')).chase_count, 1);
  assert.ok(patches.find((p) => p.u.includes('id=in.(2)')).escalated_at);
  assert.equal(patches.find((p) => p.u.includes('id=in.(2)')).chase_count, 2);
  // one log insert for the whole run, not one per check (Cloudflare caps requests per run)
  assert.equal(calls.filter((c) => c.method === 'POST' && c.u.includes('/chase_log')).length, 1);
  assert.ok(calls.length <= 25, `requests per run: ${calls.length}`); // fixed: ~13 reads + 1 insert + one PATCH per distinct change
});

test('a big upload day (60 outlets to remind) stays far below the request cap', async () => {
  const calls = fakeSupabase();
  const many = Array.from({ length: 60 }, (_, i) => ({ id: 100 + i, outlet_id: i % 2 ? 'o81' : 'o02', business_date: '2026-09-25', submission_type: 'grn',
    due_at: '2026-09-25T23:59:59+08:00', status: 'missing', chase_count: i % 3, last_chased_at: null, escalated_at: null, uploads_seen: 3, missing_refs: [`PO-${i}`] }));
  const realGet = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => (String(url).includes('compliance_checks?select=*')
    ? (calls.push({ method: 'GET', u: String(url) }), new Response(JSON.stringify(many)))
    : realGet(url, init));
  const r = await runChaser(env, NOW, { send: async () => 0 });
  assert.equal(r.chased, 60);
  assert.ok(calls.length <= 25, `requests per run: ${calls.length}`); // fixed: ~13 reads + 1 insert + one PATCH per distinct change
});

test('6/10: checks are marked BEFORE any push, and each person gets ONE push per level however many outlets', async () => {
  const calls = fakeSupabase();
  const many = Array.from({ length: 40 }, (_, i) => ({ id: 500 + i, outlet_id: i % 2 ? 'o81' : 'o02', business_date: '2026-09-25', submission_type: 'grn',
    due_at: '2026-09-25T23:59:59+08:00', status: 'missing', chase_count: 0, last_chased_at: null, escalated_at: null, uploads_seen: 2, missing_refs: [`PO-${i}`] }));
  const realGet = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => (String(url).includes('compliance_checks?select=*')
    ? (calls.push({ method: 'GET', u: String(url) }), new Response(JSON.stringify(many)))
    : realGet(url, init));
  const sent = [];
  const send = async (_env, uid, msg) => {
    // a push is a request too: by now every check must already be marked
    assert.ok(calls.some((c) => c.method === 'PATCH'), 'checks marked before the first push');
    sent.push({ uid, ...msg });
    return 1;
  };
  const r = await runChaser(env, NOW, { send });
  assert.equal(r.chased, 40);
  // o02 is a repeat offender: 20 escalations to the AM + HOD -> one push each; 2 outlet managers -> one push each
  assert.equal(sent.length, 4, `pushes: ${sent.map((s) => s.uid + ':' + s.title).join(' | ')}`);
  assert.equal(sent.filter((s) => s.uid === 'u-hod').length, 1);
  assert.match(sent.find((s) => s.uid === 'u-hod').body, /\+19 more/);
  const logs = calls.filter((c) => c.method === 'POST' && c.u.includes('/chase_log')).flatMap((c) => c.body);
  assert.equal(logs.length, 80, 'still one log row per message');
  assert.ok(logs.every((l) => l.delivered), 'grouped rows share the delivery result');
});

test('6/10: the timer no longer chases', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  const scheduled = src.slice(src.indexOf('async scheduled('));
  assert.ok(!scheduled.includes('runChaser('), 'scheduled() must not call runChaser');
  assert.ok(scheduled.includes("rpc('run_compliance'"));
});
