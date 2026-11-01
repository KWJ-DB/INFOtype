// @ts-check
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { upstream } from './errors.js';
import { logger } from './logger.js';

/**
 * Private object storage. Supabase Storage in production (service-role key,
 * server-side only); a local folder for development and tests.
 */

const { storage } = config;

function supabaseObjectUrl(/** @type {string} */ objectPath) {
  return `${storage.supabaseUrl}/storage/v1/object/${encodeURIComponent(storage.bucket)}/${objectPath.split('/').map(encodeURIComponent).join('/')}`;
}
const authHeaders = () => ({ apikey: storage.supabaseKey, Authorization: `Bearer ${storage.supabaseKey}` });

function localPath(/** @type {string} */ objectPath) {
  const full = path.resolve(storage.localDir, objectPath);
  if (!full.startsWith(storage.localDir + path.sep)) throw new Error('invalid object path');
  return full;
}

export async function putObject(/** @type {string} */ objectPath, /** @type {Buffer} */ body, contentType = 'application/octet-stream') {
  if (storage.driver === 'local') {
    const full = localPath(objectPath);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, body);
    return;
  }
  const send = () => fetch(supabaseObjectUrl(objectPath), {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': contentType, 'x-upsert': 'true' },
    body: new Uint8Array(body),
  });
  let res = await send();
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    // A missing bucket comes back as 400 "Bucket not found": make it once (private), then try again.
    if (/bucket not found/i.test(detail) && (await ensureBucket())) res = await send();
    if (!res.ok) {
      const again = res.bodyUsed ? detail : await res.text().catch(() => detail);
      logger.error({ status: res.status, detail: again.slice(0, 300), objectPath }, 'storage upload failed');
      let why = '';
      try { why = String(JSON.parse(again).message || JSON.parse(again).error || ''); } catch { /* not JSON */ }
      throw upstream(`파일 저장소 업로드에 실패했습니다. (${res.status}${why ? `: ${why.slice(0, 80)}` : ''})`);
    }
  }
}

let bucketMade = false;
async function ensureBucket() {
  if (bucketMade) return true;
  const res = await fetch(`${storage.supabaseUrl}/storage/v1/bucket`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: storage.bucket, name: storage.bucket, public: false, file_size_limit: 104857600 }),
  });
  const text = await res.text().catch(() => '');
  bucketMade = res.ok || /already exists|Duplicate/i.test(text);
  if (!bucketMade) logger.error({ status: res.status, detail: text.slice(0, 300) }, 'storage bucket create failed');
  return bucketMade;
}

/** @returns {Promise<Buffer | null>} */
export async function getObject(/** @type {string} */ objectPath) {
  if (storage.driver === 'local') {
    try {
      return await fs.readFile(localPath(objectPath));
    } catch {
      return null;
    }
  }
  const res = await fetch(supabaseObjectUrl(objectPath), { headers: authHeaders() });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw upstream(`파일 저장소에서 읽지 못했습니다. (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

export async function deleteObject(/** @type {string | null | undefined} */ objectPath) {
  if (!objectPath) return;
  if (storage.driver === 'local') {
    await fs.rm(localPath(objectPath), { force: true });
    return;
  }
  const res = await fetch(`${storage.supabaseUrl}/storage/v1/object/${encodeURIComponent(storage.bucket)}`, {
    method: 'DELETE',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: [objectPath] }),
  });
  if (!res.ok && res.status !== 404) throw upstream(`파일 저장소에서 삭제하지 못했습니다. (${res.status})`);
}
