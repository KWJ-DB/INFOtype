// @ts-check
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { upstream } from './errors.js';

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
  const res = await fetch(supabaseObjectUrl(objectPath), {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': contentType, 'x-upsert': 'false' },
    body: new Uint8Array(body),
  });
  if (!res.ok) throw upstream(`파일 저장소 업로드에 실패했습니다. (${res.status})`);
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
