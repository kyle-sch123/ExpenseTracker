// Slips are kept in a private Supabase Storage bucket. The dashboard gets a link
// that works for a few minutes, so a leaked address does not expose a slip.

import { createClient } from '@supabase/supabase-js';
import { nanoid } from 'nanoid';

const BUCKET = 'receipts';
const LINK_SECONDS = 600;
const EXTENSIONS = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic',
  'image/heif': 'heif', 'image/gif': 'gif', 'application/pdf': 'pdf',
};

let client;

/** The storage client, or null when storage is not configured. */
function storage() {
  if (!client && process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY) {
    client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false },
    });
  }
  return client ? client.storage.from(BUCKET) : null;
}

/** Create the bucket on first use, and close it to the public if it is open. */
export async function ensureBucket() {
  if (!storage()) {
    console.warn('[Storage] SUPABASE_URL / SUPABASE_SERVICE_KEY not set: slips will not be stored.');
    return;
  }
  const { data, error } = await client.storage.getBucket(BUCKET);
  if (error || !data) {
    const created = await client.storage.createBucket(BUCKET, { public: false });
    if (created.error) throw new Error(created.error.message);
    console.log('[Storage] Created a private bucket for slips.');
  } else if (data.public) {
    const updated = await client.storage.updateBucket(BUCKET, { public: false });
    if (updated.error) throw new Error(updated.error.message);
    console.log('[Storage] The slips bucket was public; it is now private.');
  }
}

/** Store a slip and return its path in the bucket, or null without storage. */
export async function saveFile(buffer, mimeType) {
  const bucket = storage();
  if (!bucket) return null;
  const path = `${Date.now()}-${nanoid(16)}.${EXTENSIONS[mimeType] || 'bin'}`;
  const { error } = await bucket.upload(path, buffer, { contentType: mimeType, upsert: false });
  if (error) throw new Error(`Storage upload failed: ${error.message}`);
  return path;
}

/** Older rows hold a public URL; newer ones hold just the path. */
export function pathOf(reference) {
  if (!reference) return null;
  const [, fromUrl] = String(reference).split(`/${BUCKET}/`);
  return decodeURIComponent((fromUrl || reference).split('?')[0]);
}

export async function signedUrl(reference) {
  const bucket = storage();
  if (!bucket || !reference) return null;
  const { data, error } = await bucket.createSignedUrl(pathOf(reference), LINK_SECONDS);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}

/** Returns the file's bytes, or null when it is gone. */
export async function readFile(reference) {
  const bucket = storage();
  if (!bucket || !reference) return null;
  const { data, error } = await bucket.download(pathOf(reference));
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

/** Delete slips. A failure only leaves an orphaned file, so it never blocks. */
export async function deleteFiles(references) {
  const paths = references.map(pathOf).filter(Boolean);
  const bucket = storage();
  if (!bucket || !paths.length) return;
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await bucket.remove(paths.slice(i, i + 100));
    if (error) console.warn('[Storage] Could not delete files:', error.message);
  }
}
