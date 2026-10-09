// Fault photos on the page: shrink in the browser, upload to the Worker (R2), show them with the user's login.
import { supabase } from './supabase.js';

const API = `${import.meta.env.BASE_URL}api/photos`;
export const MAX_PHOTOS = 5;
const MAX_SIDE = 1600;      // px, longest side — plenty to see a part number, ~200–500 KB
const QUALITY = [0.78, 0.65, 0.5];
const TARGET = 900 * 1024;  // try lower quality until under this

async function token() {
  const { data } = await supabase.auth.getSession();
  const tk = data.session?.access_token;
  if (!tk) throw new Error('Sign in again.');
  return tk;
}

function loadImage(file) {
  // createImageBitmap keeps phone photos the right way up; <img> is the fallback for older browsers
  if (window.createImageBitmap) {
    return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => viaImg(file));
  }
  return viaImg(file);
}
function viaImg(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a photo (JPEG, PNG or WebP).')); };
    img.src = url;
  });
}

// Any phone photo (several MB) -> JPEG, max 1600 px
export async function compressPhoto(file) {
  const img = await loadImage(file);
  const w = img.width, h = img.height;
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close?.();
  let blob = null;
  for (const q of QUALITY) {
    blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
    if (!blob) throw new Error('Could not read this photo — try another one.');
    if (blob.size <= TARGET) break;
  }
  return blob;
}

export async function uploadPhoto(blob) {
  const res = await fetch(API, { method: 'POST', headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': blob.type || 'image/jpeg' }, body: blob });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.key) throw new Error(out.error || 'Photo upload failed — try again.');
  return out.key;
}

// Shrink + upload several; returns the keys in order
export async function uploadPhotos(blobs, onProgress) {
  const keys = [];
  for (let i = 0; i < blobs.length; i++) {
    onProgress?.(i + 1, blobs.length);
    keys.push(await uploadPhoto(blobs[i]));
  }
  return keys;
}

// Viewing: the image needs the login, so fetch it and show a local object URL (kept for the session)
const urls = new Map(); // key -> Promise<objectURL>
export function photoUrl(key) {
  if (!urls.has(key)) {
    const p = token()
      .then((tk) => fetch(`${API}/${key}`, { headers: { Authorization: `Bearer ${tk}` } }))
      .then((res) => {
        if (!res.ok) throw new Error('Photo not available');
        return res.blob();
      })
      .then((b) => URL.createObjectURL(b));
    p.catch(() => urls.delete(key)); // try again next time
    urls.set(key, p);
  }
  return urls.get(key);
}
