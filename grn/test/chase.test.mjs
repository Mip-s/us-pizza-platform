// Full chaser run against a fake Supabase (fetch stub): who gets what, in which language, what is logged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runChaser, sendSummaries } from '../worker/chase.js';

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

  assert.deepEqual(r, { missing: 2, chased: 2, escalated: 1, messages: 4, delivered: 3, remaining: 0 });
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

// 12/10: pushes cost one request per DEVICE. What doesn't fit in one run (50-request cap) is left untouched — not marked
// as reminded — and reported as `remaining`, so the board's next /api/run call sends it.
test('12/10: a run only takes the checks whose pushes fit; the rest stay unmarked and are reported as remaining', async () => {
  const calls = fakeSupabase();
  // 30 outlets, each with its own outlet manager who has 2 phones -> 2 requests per outlet
  const many = Array.from({ length: 30 }, (_, i) => ({ id: 900 + i, outlet_id: `x${i}`, business_date: '2026-09-25', submission_type: 'grn',
    due_at: '2026-09-25T23:59:59+08:00', status: 'pending', chase_count: 0, last_chased_at: null, escalated_at: null, uploads_seen: 1, missing_refs: [`PO-${i}`] }));
  const realGet = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('compliance_checks?select=*')) return (calls.push({ method: 'GET', u }), new Response(JSON.stringify(many)));
    if (u.includes('/rest/v1/outlet_managers?')) return (calls.push({ method: 'GET', u }), new Response(JSON.stringify(many.map((c) => ({ outlet_id: c.outlet_id, user_id: `om-${c.outlet_id}` })))));
    return realGet(url, init);
  };
  const sent = [];
  const send = Object.assign(async (_env, uid) => { sent.push(uid); return 2; }, { devices: () => 2 });
  const r = await runChaser(env, NOW, { send });
  const pushRequests = sent.length * 2;
  assert.ok(r.remaining > 0, 'some left for the next call');
  assert.equal(r.chased + r.remaining, 30);
  assert.equal(sent.length, r.chased, 'everyone marked as chased got their push');
  const marked = calls.filter((c) => c.method === 'PATCH').flatMap((c) => decodeURIComponent(c.u).match(/id=in\.\(([^)]*)\)/)[1].split(','));
  assert.equal(marked.length, r.chased, 'only the checks that were sent are marked');
  assert.ok(calls.length + pushRequests + 2 <= 50, `requests incl. pushes + sign-in: ${calls.length + pushRequests + 2}`);
});

test('12/10: phones the push service says are gone (404/410) are removed in one request', async () => {
  const { pushSender } = await import('../worker/push.js');
  const b64 = (buf) => Buffer.from(buf).toString('base64url');
  const vapid = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const device = async (endpoint) => {
    const k = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    return { user_id: 'u1', endpoint, p256dh: b64(await crypto.subtle.exportKey('raw', k.publicKey)), auth: b64(crypto.getRandomValues(new Uint8Array(16))) };
  };
  const pushEnv = {
    SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc',
    VAPID_PUBLIC_KEY: b64(await crypto.subtle.exportKey('raw', vapid.publicKey)),
    VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey('jwk', vapid.privateKey)).d,
  };
  const subs = [await device('https://push.example/alive'), await device('https://push.example/gone?x=1,2'), await device('https://push.example/expired')];
  const deleted = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    if (u.includes('/rest/v1/push_subscriptions') && method === 'GET') return new Response(JSON.stringify(subs));
    if (u.includes('/rest/v1/push_subscriptions') && method === 'DELETE') return (deleted.push(decodeURIComponent(u)), new Response(''));
    if (u === 'https://push.example/alive') return new Response('', { status: 201 });
    if (u === 'https://push.example/gone?x=1,2') return new Response('gone', { status: 410 });
    if (u === 'https://push.example/expired') return new Response('nope', { status: 404 });
    throw new Error(`unexpected ${u}`);
  };
  const send = pushSender();
  await send.load(pushEnv);
  assert.equal(send.devices('u1'), 3);
  assert.equal(send.devices('nobody'), 0);
  assert.equal(await send(pushEnv, 'u1', { title: 't', body: 'b' }), 1, 'one phone reached');
  assert.equal(await send.cleanup(pushEnv), 2);
  assert.equal(deleted.length, 1, 'one DELETE for all dead phones');
  assert.ok(deleted[0].includes('"https://push.example/gone?x=1,2"') && deleted[0].includes('"https://push.example/expired"'));
  assert.ok(!deleted[0].includes('alive'));
});

test('12/10: area manager summaries run on their own and leave who does not fit for the next call', async () => {
  const calls = [];
  const ams = Array.from({ length: 40 }, (_, i) => ({ id: `am${i}`, user_id: `u-am${i}` }));
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    calls.push({ method, u });
    const ok = (b) => new Response(b === undefined ? '' : JSON.stringify(b), { status: 200 });
    if (method !== 'GET') return ok();
    if (u.includes('/area_managers?')) return ok(ams);
    if (u.includes('/outlets?')) return ok(ams.map((a, i) => ({ outlet_id: `o${i}`, code: String(i).padStart(3, '0'), area_manager_id: a.id })));
    if (u.includes('/compliance_checks?')) return ok(ams.map((a, i) => ({ outlet_id: `o${i}`, business_date: '2026-09-25', status: 'missing', uploads_seen: 3 })));
    if (u.includes('/outlet_compliance?')) return ok([]);
    if (u.includes('/message_templates?')) return ok([{ template_key: 'summary', language: 'en', title: 'GRN {date}', body: '{missing}' }]);
    if (u.includes('/chase_log?')) return ok([]);
    if (u.includes('/profiles?')) return ok([]);
    throw new Error(`unexpected ${u}`);
  };
  const send = Object.assign(async () => 1, { devices: () => 1 });
  const r = await sendSummaries(env, NOW, { send });
  assert.equal(r.summaries + r.remaining, 40);
  assert.ok(r.remaining > 0);
  assert.ok(calls.length + r.summaries + 2 <= 50, `requests: ${calls.length + r.summaries + 2}`);
});

