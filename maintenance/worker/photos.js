// Fault photos (9/10) — stored in Cloudflare R2 (binding PHOTOS, bucket us-pizza-maintenance-photos).
//
//   POST /api/photos          body = the (browser-compressed) image. Checks the login, stores it in R2 and records it in
//                             maintenance_tracker.photo_uploads. Returns { key }. The page then passes the key to
//                             report_fault() / mark_fixed() / add_fault_photos(), which only accept the uploader's own keys.
//   GET  /api/photos/<key>    the image — only if this person may see the fault (asks Supabase with their own login,
//                             so the same row-level security as the rest of the page decides).
//   cleanupUploads(env)       cron: uploads never attached to a fault (form abandoned) are deleted after a day.
//
// Auth: the page sends the signed-in user's Supabase token (Authorization: Bearer …). Photos are never public.
import { sb } from './supabase.js';

const MAX_BYTES = 4 * 1024 * 1024; // the page compresses to ~200–500 KB; this is only a ceiling
const KEY_RE = /^faults\/[0-9a-f-]{36}\.(jpg|png|webp)$/;
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Who is this? (Supabase checks the token.) Cached briefly so a page of thumbnails isn't one auth call per photo.
const userCache = new Map(); // token -> { id, until }
async function whoIs(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const hit = userCache.get(auth);
  if (hit && hit.until > Date.now()) return hit.id;
  const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth } });
  if (!res.ok) return null;
  const user = await res.json();
  if (!user?.id) return null;
  if (userCache.size > 500) userCache.clear();
  userCache.set(auth, { id: user.id, until: Date.now() + 60_000 });
  return user.id;
}

// What the bytes really are (not what the browser claims)
function sniff(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  return null;
}

async function upload(request, env) {
  const userId = await whoIs(request, env);
  if (!userId) return json({ error: 'Sign in again.' }, 401);
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BYTES) return json({ error: 'Photo is too big.' }, 413);
  const body = new Uint8Array(await request.arrayBuffer());
  if (!body.length) return json({ error: 'No photo.' }, 400);
  if (body.length > MAX_BYTES) return json({ error: 'Photo is too big.' }, 413);
  const ext = sniff(body);
  if (!ext) return json({ error: 'That file is not a photo (JPEG, PNG or WebP).' }, 415);

  const key = `faults/${crypto.randomUUID()}.${ext}`;
  await env.PHOTOS.put(key, body, {
    httpMetadata: { contentType: TYPES[ext] },
    customMetadata: { uploadedBy: userId },
  });
  try {
    await sb(env).insert('photo_uploads', { r2_key: key, uploaded_by: userId, bytes: body.length, content_type: TYPES[ext] });
  } catch (err) {
    await env.PHOTOS.delete(key);
    throw err;
  }
  return json({ key });
}

async function serve(request, env, key) {
  if (!KEY_RE.test(key)) return json({ error: 'not found' }, 404);
  const userId = await whoIs(request, env);
  if (!userId) return json({ error: 'Sign in again.' }, 401);
  // Ask Supabase as this person: the row only comes back if they can see the fault
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/fault_photos?select=id&r2_key=eq.${encodeURIComponent(key)}`, {
    headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: request.headers.get('Authorization'), 'Accept-Profile': 'maintenance_tracker' },
  });
  if (!res.ok || !(await res.json()).length) return json({ error: 'not found' }, 404);

  const obj = await env.PHOTOS.get(key);
  if (!obj) return json({ error: 'not found' }, 404);
  return new Response(obj.body, {
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || 'image/jpeg',
      'Cache-Control': 'private, max-age=604800, immutable', // a key never changes content
      ETag: obj.httpEtag,
    },
  });
}

export async function handlePhotos(request, env, pathname) {
  if (!env.PHOTOS) return json({ error: 'Photo storage is not set up (R2 binding PHOTOS).' }, 503);
  try {
    if (pathname === '/api/photos' && request.method === 'POST') return await upload(request, env);
    if (pathname.startsWith('/api/photos/') && request.method === 'GET') {
      return await serve(request, env, decodeURIComponent(pathname.slice('/api/photos/'.length)));
    }
    return json({ error: 'not found' }, 404);
  } catch (err) {
    console.error('photos:', err.stack || err.message);
    return json({ error: 'Could not handle the photo — try again.' }, 500);
  }
}

// Uploads nobody attached within a day (form closed, phone went offline…): remove from R2 and the list
export async function cleanupUploads(env) {
  if (!env.PHOTOS) return { cleaned: 0 };
  const db = sb(env);
  const before = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const rows = await db.get(`photo_uploads?select=r2_key&created_at=lt.${before}&limit=100`);
  if (!rows?.length) return { cleaned: 0 };
  const keys = rows.map((r) => r.r2_key);
  await env.PHOTOS.delete(keys);
  await db.del(`photo_uploads?r2_key=in.(${keys.map((k) => `"${k}"`).join(',')})`);
  return { cleaned: keys.length };
}
