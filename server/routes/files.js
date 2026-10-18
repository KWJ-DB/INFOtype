// @ts-check
import path from 'node:path';
import { Router } from 'express';
import { config } from '../config.js';
import { buildSet, exec, many, one } from '../db/pool.js';
import { getIntegration } from '../lib/accounts.js';
import { uuid } from '../lib/crypto.js';
import { createUploadSession, describeFile, driveClient, driveError, MAX_UPLOAD_BYTES, trashFile } from '../lib/drive.js';
import { badRequest, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { deleteObject, getObject } from '../lib/storage.js';
import { parse, z, zInt, zText, zUuidOrNull } from '../lib/validate.js';
import { BLOCKED_EXT, safeName } from '../middleware.js';
import { GOOGLE_EXPORTS } from './google.js';

const router = Router();

export const FILE_KINDS = ['general', 'notice', 'report', 'photo', 'drawing'];
const TEXT_EXT = new Set(['.py', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.html', '.css', '.json', '.md', '.txt', '.c', '.cpp', '.h', '.hpp', '.java', '.kt', '.swift',
  '.ino', '.scad', '.xml', '.yaml', '.yml', '.csv', '.sql', '.sh', '.rs', '.go', '.rb', '.php', '.ipynb', '.toml', '.ini', '.log']);
const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|text\/plain|video\/(mp4|webm)|audio\/(mpeg|mp4|wav|webm))/i;

export function publicFile(/** @type {any} */ r) {
  return {
    id: r.id,
    project_id: r.project_id,
    assessment_id: r.assessment_id,
    original_name: r.original_name,
    mime_type: r.mime_type,
    size: Number(r.size || 0),
    kind: r.kind || 'general',
    folder: r.folder || '',
    created_at: r.created_at,
    extension: path.extname(r.original_name).slice(1).toLowerCase(),
    /** Opens in the Drive app / web. Empty for old files that lived on the server. */
    drive_link: r.drive_link || '',
    /** An old file stored on the server rather than in Drive. */
    legacy: !r.google_drive_file_id,
    /** INFOtype uploaded it to Drive (deleting it here moves it to the Drive trash). */
    drive_owned: Boolean(r.drive_owned),
  };
}

const linkSchema = z.object({
  project_id: zUuidOrNull.default(null),
  assessment_id: zUuidOrNull.default(null),
  kind: z.enum(/** @type {[string, ...string[]]} */ (FILE_KINDS)).default('general'),
  folder: zText(80).default(''),
});

async function checkLinks(/** @type {string} */ userId, /** @type {{ project_id?: string | null, assessment_id?: string | null }} */ b) {
  if (b.project_id && !(await one('SELECT 1 FROM projects WHERE id=$1 AND user_id=$2', [b.project_id, userId]))) throw badRequest('연결할 프로젝트를 찾을 수 없어요.');
  if (b.assessment_id && !(await one('SELECT 1 FROM assessments WHERE id=$1 AND user_id=$2', [b.assessment_id, userId]))) throw badRequest('연결할 평가를 찾을 수 없어요.');
}

router.get('/', async (req, res) => {
  const params = [req.session.userId];
  let where = 'user_id=$1';
  if (typeof req.query.project === 'string') where += ` AND project_id=$${params.push(req.query.project)}`;
  if (typeof req.query.assessment === 'string') where += ` AND assessment_id=$${params.push(req.query.assessment)}`;
  if (typeof req.query.kind === 'string' && FILE_KINDS.includes(req.query.kind)) where += ` AND kind=$${params.push(req.query.kind)}`;
  if (typeof req.query.q === 'string' && req.query.q.trim()) where += ` AND original_name ILIKE $${params.push(`%${req.query.q.trim().replace(/[%_\\]/g, '\\$&')}%`)}`;
  const rows = await many(`SELECT * FROM files WHERE ${where} ORDER BY created_at DESC LIMIT 500`, params);
  res.json(rows.map(publicFile));
});

/** Is Drive linked? The upload screens use this to show a connect hint instead of a dead drop zone. */
router.get('/drive-status', async (req, res) => {
  const saved = await getIntegration(req.session.userId, 'google');
  res.json({ connected: Boolean(saved), folderReady: Boolean(saved?.folderId) });
});

/** Step 1 of a direct upload: a Drive upload URL the browser can send the bytes to. */
router.post('/upload-session', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ name: zText(180).min(1), mime: zText(120).default('application/octet-stream'), size: zInt(0, MAX_UPLOAD_BYTES) }), req.body);
  if (b.size > MAX_UPLOAD_BYTES) throw badRequest('파일은 2GB 이하만 올릴 수 있어요.');
  if (BLOCKED_EXT.has(path.extname(b.name).toLowerCase())) throw badRequest('실행 파일은 업로드할 수 없어요.');
  const requestOrigin = req.get('origin');
  let origin = new URL(config.baseUrl).origin;
  try {
    if (requestOrigin) origin = new URL(requestOrigin).origin;
  } catch {
    /* keep the configured origin */
  }
  const { uploadUrl } = await createUploadSession(userId, { name: safeName(b.name), mime: b.mime || 'application/octet-stream', size: b.size, origin });
  res.json({ uploadUrl });
});

/** Insert/refresh the INFOtype entry for a Drive file. */
async function register(/** @type {string} */ userId, /** @type {Awaited<ReturnType<typeof describeFile>>} */ meta, /** @type {any} */ links, /** @type {boolean} */ owned) {
  const existing = await one('SELECT * FROM files WHERE user_id=$1 AND google_drive_file_id=$2', [userId, meta.id]);
  if (existing) {
    return one(
      `UPDATE files SET original_name=$3, mime_type=$4, size=$5, drive_link=$6,
         project_id=COALESCE($7, project_id), assessment_id=COALESCE($8, assessment_id), drive_owned=(drive_owned OR $9) WHERE id=$1 AND user_id=$2 RETURNING *`,
      [existing.id, userId, safeName(meta.name), meta.mimeType, meta.size, meta.webViewLink, links.project_id, links.assessment_id, owned],
    );
  }
  return one(
    `INSERT INTO files(id,user_id,project_id,assessment_id,original_name,stored_name,storage_path,mime_type,size,kind,folder,google_drive_file_id,drive_link,drive_owned,created_at)
     VALUES($1,$2,$3,$4,$5,$6,NULL,$7,$8,$9,$10,$6,$11,$12,now()) RETURNING *`,
    [uuid(), userId, links.project_id, links.assessment_id, safeName(meta.name), meta.id, meta.mimeType, meta.size, links.kind, links.folder, meta.webViewLink, owned],
  );
}

/** Step 2: the browser finished uploading; record the file. Only files in the INFOtype folder count. */
router.post('/complete', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(linkSchema.extend({ drive_file_id: zText(200).min(1) }), req.body);
  await checkLinks(userId, b);
  const meta = await describeFile(userId, b.drive_file_id);
  const folderId = (await getIntegration(userId, 'google'))?.folderId;
  if (!folderId || !meta.parents.includes(folderId)) throw badRequest('INFOtype 폴더에 올린 파일만 등록할 수 있어요.');
  res.status(201).json(publicFile(await register(userId, meta, b, true)));
});

/** Add a file that already lives in Drive to the list, without copying it. */
router.post('/link', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(linkSchema.extend({ drive_file_id: zText(200).min(1) }), req.body);
  await checkLinks(userId, b);
  const meta = await describeFile(userId, b.drive_file_id);
  if (meta.mimeType === 'application/vnd.google-apps.folder') throw badRequest('폴더는 추가할 수 없어요. 파일을 골라 주세요.');
  res.status(201).json(publicFile(await register(userId, meta, b, false)));
});

/** Old files that were stored on the server (not in Drive). */
router.get('/legacy', async (req, res) => {
  const r = await one(`SELECT count(*)::int AS count, COALESCE(sum(size),0)::bigint AS bytes FROM files WHERE user_id=$1 AND google_drive_file_id IS NULL`, [req.session.userId]);
  res.json({ count: r?.count ?? 0, bytes: Number(r?.bytes ?? 0) });
});

/** Delete every old server-stored file and frees that storage. Drive files are untouched. */
router.delete('/legacy', async (req, res) => {
  const rows = await many(`SELECT id, storage_path, stored_name FROM files WHERE user_id=$1 AND google_drive_file_id IS NULL`, [req.session.userId]);
  let removed = 0;
  for (const f of rows) {
    await deleteObject(f.storage_path || f.stored_name).catch((error) => logger.warn({ err: error.message }, 'legacy object delete failed'));
    await exec('DELETE FROM files WHERE id=$1 AND user_id=$2', [f.id, req.session.userId]);
    removed++;
  }
  res.json({ removed });
});

/**
 * Send a file's bytes (from Drive, or an old copy kept on the server) with safe headers.
 * Used for the owner's own downloads and for files in a shared project.
 * @param {import('express').Response} res
 * @param {any} f the files row
 * @param {string} userId the owner (whose Drive holds the file)
 * @param {boolean} download force a download instead of showing it in the browser
 * @param {string} [cache]
 */
export async function streamFile(res, f, userId, download, cache = 'private, max-age=300') {
  const ext = path.extname(f.original_name).toLowerCase();
  let type = f.mime_type || 'application/octet-stream';
  let filename = f.original_name;
  /** @type {Buffer | null} */
  let body = null;
  /** @type {any} */
  let stream = null;
  if (f.google_drive_file_id) {
    try {
      const { api } = await driveClient(userId);
      const meta = await api.files.get({ fileId: f.google_drive_file_id, fields: 'id,name,mimeType' });
      const exp = GOOGLE_EXPORTS[meta.data.mimeType || ''];
      if (exp) {
        type = exp[0];
        filename = `${path.basename(f.original_name, path.extname(f.original_name))}${exp[1]}`;
      } else if (meta.data.mimeType?.startsWith('application/vnd.google-apps.')) {
        throw badRequest('이 형식은 드라이브에서 열어 주세요.');
      }
      const r = exp
        ? await api.files.export({ fileId: f.google_drive_file_id, mimeType: exp[0] }, { responseType: 'stream' })
        : await api.files.get({ fileId: f.google_drive_file_id, alt: 'media' }, { responseType: 'stream' });
      stream = r.data;
    } catch (error) {
      throw driveError(error);
    }
  } else {
    body = await getObject(f.storage_path || f.stored_name);
    if (!body) throw notFound('저장된 파일 내용을 찾을 수 없어요.');
  }
  if (TEXT_EXT.has(ext) || ext === '.svg') type = 'text/plain; charset=utf-8';
  const inline = !download && INLINE.test(type);
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', cache);
  // PDFs need the browser's built-in viewer, which a sandboxed CSP would block.
  if (!type.startsWith('application/pdf')) res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`);
  if (stream) stream.on('error', () => res.destroy()).pipe(res);
  else res.send(body);
}

router.get('/:id/content', async (req, res) => {
  const f = await one('SELECT * FROM files WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!f) throw notFound('파일을 찾을 수 없어요.');
  await streamFile(res, f, req.session.userId, req.query.download === '1');
});

router.patch('/:id', async (req, res) => {
  const patch = parse(linkSchema.extend({ original_name: zText(180).min(1) }).partial(), req.body);
  await checkLinks(req.session.userId, patch);
  if (patch.original_name) patch.original_name = safeName(patch.original_name);
  const { sql, values, count } = buildSet(patch, 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  const row = await one(`UPDATE files SET ${sql} WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, req.session.userId, ...values]);
  if (!row) throw notFound('파일을 찾을 수 없어요.');
  res.json(publicFile(row));
});

router.delete('/:id', async (req, res) => {
  const f = await one('SELECT * FROM files WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!f) throw notFound('파일을 찾을 수 없어요.');
  // Files INFOtype uploaded go to the Drive trash; files that were only linked stay where they are.
  if (f.drive_owned && f.google_drive_file_id && req.query.keepInDrive !== '1') await trashFile(req.session.userId, f.google_drive_file_id);
  if (f.storage_path) await deleteObject(f.storage_path);
  await exec('DELETE FROM files WHERE id=$1 AND user_id=$2', [f.id, req.session.userId]);
  res.json({ ok: true });
});

export default router;
