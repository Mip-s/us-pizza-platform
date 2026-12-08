// Fault photo endpoints (worker/photos.js) with a fake R2 bucket and a fake Supabase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePhotos, cleanupUploads } from '../worker/photos.js';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
const USER = '11111111-1111-1111-1111-111111111111';

function fakeEnv() {
  const objects = new Map();
  const PHOTOS = {
    put: async (k, body, opts) => objects.set(k, { body, contentType: opts.httpMetadata.contentType, meta: opts.customMetadata }),
    get: async (k) => (objects.has(k) ? { body: objects.get(k).body, httpMetadata: { contentType: objects.get(k).contentType }, httpEtag: '"e"' } : null),
    delete: async (keys) => [].concat(keys).forEach((k) => objects.delete(k)),
  };
  return { objects, env: { PHOTOS, SUPABASE_URL: 'https://sb.test', SUPABASE_PUBLISHABLE_KEY: 'pub', SUPABASE_SERVICE_ROLE_KEY: 'svc' } };
}

// visible: keys the signed-in user may see (stands in for row-level security)
function fakeSupabase({ visible = new Set(), uploads = [] } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method || 'GET', path: u.pathname + u.search, body: init.body });
    const auth = init.headers?.Authorization;
    if (u.pathname === '/auth/v1/user') {
      return auth === 'Bearer good' ? Response.json({ id: USER }) : new Response('{}', { status: 401 });
    }
    if (u.pathname === '/rest/v1/fault_photos') {
      const key = u.searchParams.get('r2_key').slice(3);
      return Response.json(visible.has(key) ? [{ id: 1 }] : []);
    }
    if (u.pathname === '/rest/v1/photo_uploads') {
      if ((init.method || 'GET') === 'GET') return Response.json(uploads);
      return new Response('', { status: 201 });
    }
    return new Response('nope', { status: 404 });
  };
  return calls;
}

const req = (method, path, { token = 'good', body } = {}) =>
  new Request(`https://x.test${path}`, { method, body, headers: token ? { Authorization: `Bearer ${token}` } : {} });

test('upload: stores a real photo and records who uploaded it', async () => {
  const { env, objects } = fakeEnv();
  const calls = fakeSupabase();
  const res = await handlePhotos(req('POST', '/api/photos', { body: JPEG }), env, '/api/photos');
  assert.equal(res.status, 200);
  const { key } = await res.json();
  assert.match(key, /^faults\/[0-9a-f-]{36}\.jpg$/);
  assert.equal(objects.get(key).contentType, 'image/jpeg');
  const rec = calls.find((c) => c.method === 'POST' && c.path === '/rest/v1/photo_uploads');
  assert.deepEqual(JSON.parse(rec.body), { r2_key: key, uploaded_by: USER, bytes: JPEG.length, content_type: 'image/jpeg' });
});

test('upload: refuses no login, non-images and huge files', async () => {
  const { env, objects } = fakeEnv();
  fakeSupabase();
  assert.equal((await handlePhotos(req('POST', '/api/photos', { token: null, body: JPEG }), env, '/api/photos')).status, 401);
  assert.equal((await handlePhotos(req('POST', '/api/photos', { token: 'bad', body: JPEG }), env, '/api/photos')).status, 401);
  assert.equal((await handlePhotos(req('POST', '/api/photos', { body: new TextEncoder().encode('<html>hi</html>') }), env, '/api/photos')).status, 415);
  const big = new Uint8Array(4 * 1024 * 1024 + 1); big.set(JPEG);
  assert.equal((await handlePhotos(req('POST', '/api/photos', { body: big }), env, '/api/photos')).status, 413);
  assert.equal(objects.size, 0);
});

test('view: only when Supabase says this person can see the fault', async () => {
  const { env, objects } = fakeEnv();
  const key = 'faults/22222222-2222-2222-2222-222222222222.jpg';
  objects.set(key, { body: JPEG, contentType: 'image/jpeg' });
  fakeSupabase({ visible: new Set([key]) });
  const ok = await handlePhotos(req('GET', `/api/photos/${key}`), env, `/api/photos/${key}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Content-Type'), 'image/jpeg');
  assert.match(ok.headers.get('Cache-Control'), /^private/);

  fakeSupabase({ visible: new Set() });
  assert.equal((await handlePhotos(req('GET', `/api/photos/${key}`), env, `/api/photos/${key}`)).status, 404);
  assert.equal((await handlePhotos(req('GET', `/api/photos/${key}`, { token: null }), env, `/api/photos/${key}`)).status, 401);
  assert.equal((await handlePhotos(req('GET', '/api/photos/../secret'), env, '/api/photos/../secret')).status, 404);
});

test('cleanup: deletes day-old uploads nobody attached', async () => {
  const { env, objects } = fakeEnv();
  const key = 'faults/33333333-3333-3333-3333-333333333333.jpg';
  objects.set(key, { body: JPEG });
  const calls = fakeSupabase({ uploads: [{ r2_key: key }] });
  assert.deepEqual(await cleanupUploads(env), { cleaned: 1 });
  assert.equal(objects.size, 0);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.path.startsWith('/rest/v1/photo_uploads?r2_key=in.')));
});
