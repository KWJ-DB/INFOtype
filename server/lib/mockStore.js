// @ts-check
import { getIntegration, saveIntegration } from './accounts.js';
import { driveClient, driveError, ensureFolder, hooks } from './drive.js';
import { deleteObject, getObject, putObject } from './storage.js';

/**
 * Where mock exam files (문제지, 정답표, OMR 그림) live: the user's Google Drive
 * ("INFOtype/모의고사") when it is connected, otherwise the server's own storage.
 * A Drive file is referenced as `drive:<fileId>.<ext>`, so `.pdf` / `.zip` checks keep working.
 */

const SUB = '모의고사';
const isDrive = (/** @type {string} */ ref) => ref.startsWith('drive:');
const driveId = (/** @type {string} */ ref) => ref.slice(6, ref.lastIndexOf('.') > 6 ? ref.lastIndexOf('.') : undefined);

async function mockFolder(/** @type {string} */ userId, /** @type {any} */ api) {
  const saved = await getIntegration(userId, 'google');
  if (saved?.mockFolderId) {
    const alive = await api.files.get({ fileId: saved.mockFolderId, fields: 'id,trashed' }).then((/** @type {any} */ r) => !r.data.trashed).catch(() => false);
    if (alive) return /** @type {string} */ (saved.mockFolderId);
  }
  const parent = await ensureFolder(userId, api);
  const made = await api.files.create({ requestBody: { name: SUB, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }, fields: 'id' });
  const mockFolderId = String(made.data.id);
  await saveIntegration(userId, 'google', { ...((await getIntegration(userId, 'google')) || {}), mockFolderId });
  return mockFolderId;
}

/** Is Drive linked for this user? */
export async function driveLinked(/** @type {string} */ userId) {
  return Boolean(await getIntegration(userId, 'google').catch(() => null));
}

/**
 * Save one file. Returns the reference to keep in the database.
 * @param {string} userId
 * @param {string} fallbackPath object path used when Drive is not linked (must end in the extension)
 * @param {string} name file name shown in Drive
 * @param {Buffer} body
 * @param {string} mime
 */
export async function saveMock(userId, fallbackPath, name, body, mime) {
  const ext = fallbackPath.slice(fallbackPath.lastIndexOf('.'));
  if (!(await driveLinked(userId))) {
    await putObject(fallbackPath, body, mime);
    return fallbackPath;
  }
  try {
    const { auth, api } = await driveClient(userId);
    const folder = await mockFolder(userId, api);
    const token = (await auth.getAccessToken()).token;
    const boundary = `infotype${Date.now().toString(36)}`;
    const meta = JSON.stringify({ name, mimeType: mime, parents: [folder], appProperties: { infotype: 'mock' } });
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
      body,
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    const res = await hooks.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
      body: new Uint8Array(payload),
    });
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(text.slice(0, 200) || `HTTP ${res.status}`), { code: res.status });
    return `drive:${JSON.parse(text).id}${ext}`;
  } catch (error) {
    throw driveError(error);
  }
}

/** Read a saved file (null when it is gone). */
export async function loadMock(/** @type {string} */ userId, /** @type {string | null | undefined} */ ref) {
  if (!ref) return null;
  if (!isDrive(ref)) return getObject(ref);
  try {
    const { auth } = await driveClient(userId);
    const token = (await auth.getAccessToken()).token;
    const res = await hooks.fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveId(ref))}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 404) return null;
    if (!res.ok) throw Object.assign(new Error((await res.text().catch(() => '')).slice(0, 200) || `HTTP ${res.status}`), { code: res.status });
    return Buffer.from(await res.arrayBuffer());
  } catch (error) {
    throw driveError(error);
  }
}

/** Remove a saved file (Drive: to the trash). Never throws. */
export async function dropMock(/** @type {string} */ userId, /** @type {string | null | undefined} */ ref) {
  if (!ref) return;
  try {
    if (!isDrive(ref)) { await deleteObject(ref); return; }
    const { api } = await driveClient(userId);
    await api.files.update({ fileId: driveId(ref), requestBody: { trashed: true }, fields: 'id' });
  } catch {
    /* already gone */
  }
}
