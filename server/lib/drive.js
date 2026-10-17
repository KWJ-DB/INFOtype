// @ts-check
import { drive as googleDrive } from '@googleapis/drive';
import { getIntegration, saveIntegration } from './accounts.js';
import { HttpError, notFound, upstream } from './errors.js';
import { authedClient } from '../routes/google.js';

/**
 * Google Drive is where INFOtype keeps files. The browser uploads straight to Drive
 * (a resumable session created here), so file bytes never pass through this server
 * and nothing is stored in our own database or object storage.
 */

export const FOLDER_NAME = 'INFOtype';
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB per file
const FIELDS = 'id,name,mimeType,size,webViewLink,thumbnailLink,trashed,parents';

/** Replaceable in tests. */
export const hooks = {
  fetch: /** @type {typeof fetch} */ ((input, init) => globalThis.fetch(input, init)),
  /** @param {any} auth */
  api: (auth) => /** @type {any} */ (googleDrive({ version: 'v3', auth })),
};

const notConnected = (/** @type {string} */ m = '구글 드라이브를 먼저 연결해 주세요. (설정 → 계정 연결)') => new HttpError(409, m, { code: 'DRIVE_NOT_CONNECTED' });

/** Turn Google API failures into messages the user can act on. */
export function driveError(/** @type {any} */ error) {
  if (error instanceof HttpError) return error;
  const status = Number(error?.code || error?.status || error?.response?.status || 0);
  const text = String(error?.message || '');
  if (/invalid_grant|invalid_token|Invalid Credentials/i.test(text) || status === 401) return notConnected('구글 드라이브 연결이 끊겼어요. 설정에서 다시 연결해 주세요.');
  if (status === 403 && /insufficient|scope/i.test(text)) return notConnected('드라이브 권한이 부족해요. 설정에서 구글 드라이브를 다시 연결해 주세요.');
  if (status === 403 && /storage|quota/i.test(text)) return new HttpError(507, '내 구글 드라이브 저장 공간이 가득 찼어요.', { code: 'DRIVE_FULL' });
  if (status === 404) return notFound('드라이브에서 파일을 찾을 수 없어요. 드라이브에서 지워졌을 수 있어요.');
  return upstream(`구글 드라이브 오류: ${text.slice(0, 120) || '알 수 없는 오류'}`);
}

/** The user's authenticated Drive client. Throws a 409 DRIVE_NOT_CONNECTED when not linked. */
export async function driveClient(/** @type {string} */ userId) {
  if (!(await getIntegration(userId, 'google'))) throw notConnected();
  const auth = await authedClient(userId, 'google');
  return { auth, api: hooks.api(auth) };
}

/** The "INFOtype" folder in the user's Drive (created on first use). */
export async function ensureFolder(/** @type {string} */ userId, /** @type {any} */ api) {
  const saved = await getIntegration(userId, 'google');
  if (saved?.folderId) {
    const alive = await api.files
      .get({ fileId: saved.folderId, fields: 'id,trashed' })
      .then((/** @type {any} */ r) => !r.data.trashed)
      .catch(() => false);
    if (alive) return /** @type {string} */ (saved.folderId);
  }
  const created = await api.files.create({ requestBody: { name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }, fields: 'id' });
  const folderId = String(created.data.id);
  await saveIntegration(userId, 'google', { ...((await getIntegration(userId, 'google')) || {}), folderId });
  return folderId;
}

/**
 * Start a resumable upload and hand the browser the session URL. Sending `Origin`
 * makes Google allow that origin to PUT the bytes from the page.
 * @param {string} userId
 * @param {{ name: string, mime: string, size: number, origin: string }} file
 */
export async function createUploadSession(userId, file) {
  try {
    const { auth, api } = await driveClient(userId);
    const folderId = await ensureFolder(userId, api);
    const token = (await auth.getAccessToken()).token;
    const res = await hooks.fetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=${encodeURIComponent(FIELDS)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': file.mime,
        'X-Upload-Content-Length': String(file.size),
        Origin: file.origin,
      },
      body: JSON.stringify({ name: file.name, mimeType: file.mime, parents: [folderId], appProperties: { infotype: '1' } }),
    });
    const uploadUrl = res.headers.get('location');
    if (!res.ok || !uploadUrl) {
      const body = await res.text().catch(() => '');
      throw Object.assign(new Error(body.slice(0, 200) || `HTTP ${res.status}`), { code: res.status });
    }
    return { uploadUrl, folderId };
  } catch (error) {
    throw driveError(error);
  }
}

/**
 * Metadata for a Drive file the app may see.
 * @returns {Promise<{ id: string, name: string, mimeType: string, size: number, webViewLink: string, thumbnailLink: string, parents: string[] }>}
 */
export async function describeFile(/** @type {string} */ userId, /** @type {string} */ fileId) {
  try {
    const { api } = await driveClient(userId);
    const r = await api.files.get({ fileId, fields: FIELDS });
    if (r.data.trashed) throw notFound('이 파일은 드라이브 휴지통에 있어요.');
    return {
      id: String(r.data.id),
      name: String(r.data.name || 'file'),
      mimeType: String(r.data.mimeType || 'application/octet-stream'),
      size: Number(r.data.size || 0),
      webViewLink: String(r.data.webViewLink || ''),
      thumbnailLink: String(r.data.thumbnailLink || ''),
      parents: r.data.parents || [],
    };
  } catch (error) {
    throw driveError(error);
  }
}

/** Move a file to the Drive trash (recoverable). Never throws. */
export async function trashFile(/** @type {string} */ userId, /** @type {string} */ fileId) {
  try {
    const { api } = await driveClient(userId);
    await api.files.update({ fileId, requestBody: { trashed: true }, fields: 'id' });
  } catch {
    /* already gone or Drive unlinked: the INFOtype entry is removed either way */
  }
}
