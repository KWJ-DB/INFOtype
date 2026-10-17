// @ts-check
import path from 'node:path';
import { Router } from 'express';
import { buildSet, exec, many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { deleteObject, getObject, putObject } from '../lib/storage.js';
import { parse, z, zText, zUuidOrNull } from '../lib/validate.js';
import { safeName, upload } from '../middleware.js';
import { mirrorToDrive } from './google.js';

const router = Router();

export const FILE_KINDS = ['general', 'notice', 'report', 'photo', 'drawing'];
const TEXT_EXT = new Set(['.py', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.html', '.css', '.json', '.md', '.txt', '.c', '.cpp', '.h', '.hpp', '.java', '.kt', '.swift',
  '.ino', '.scad', '.xml', '.yaml', '.yml', '.csv', '.sql', '.sh', '.rs', '.go', '.rb', '.php', '.ipynb', '.toml', '.ini', '.log']);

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
    drive_synced: Boolean(r.google_drive_file_id),
  };
}

/**
 * Store a buffer as a user file (object storage + metadata). Rolls back the object on DB failure.
 * @param {string} userId
 * @param {{ buffer: Buffer, name: string, mime?: string }} file
 * @param {{ project_id?: string | null, assessment_id?: string | null, kind?: string, folder?: string }} [links]
 */
export async function storeFile(userId, file, links = {}) {
  const id = uuid();
  const name = safeName(file.name);
  const objectPath = `${userId}/${id}${path.extname(name).slice(0, 16).toLowerCase()}`;
  const mime = file.mime || 'application/octet-stream';
  await putObject(objectPath, file.buffer, mime);
  try {
    return await one(
      `INSERT INTO files(id,user_id,project_id,assessment_id,original_name,stored_name,storage_path,mime_type,size,kind,folder,created_at)
       VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,now()) RETURNING *`,
      [id, userId, links.project_id || null, links.assessment_id || null, name, objectPath, mime, file.buffer.length, links.kind || 'general', links.folder || ''],
    );
  } catch (error) {
    await deleteObject(objectPath).catch(() => {});
    throw error;
  }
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

router.post('/', upload.array('files', 20), async (req, res) => {
  const userId = req.session.userId;
  const links = parse(linkSchema, req.body);
  await checkLinks(userId, links);
  const files = /** @type {Express.Multer.File[]} */ (req.files || []);
  if (!files.length) throw badRequest('올릴 파일을 선택해 주세요.');
  const saved = [];
  const warnings = [];
  for (const f of files) {
    const record = /** @type {any} */ (await storeFile(userId, { buffer: f.buffer, name: f.originalname, mime: f.mimetype }, links));
    const mirror = await mirrorToDrive(userId, record, f.buffer).catch((error) => {
      logger.warn({ err: error.message }, 'drive mirror failed');
      return { error: 'Google Drive 사본 저장에 실패했어요.' };
    });
    if (mirror && 'error' in mirror && mirror.error) warnings.push(`${record.original_name}: ${mirror.error}`);
    saved.push(publicFile(record));
  }
  res.status(201).json({ files: saved, warnings });
});

const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|text\/plain|video\/(mp4|webm)|audio\/(mpeg|mp4|wav|webm))/i;

router.get('/:id/content', async (req, res) => {
  const f = await one('SELECT * FROM files WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!f) throw notFound('파일을 찾을 수 없어요.');
  const body = await getObject(f.storage_path || f.stored_name);
  if (!body) throw notFound('저장된 파일 내용을 찾을 수 없어요.');
  const ext = path.extname(f.original_name).toLowerCase();
  let type = f.mime_type || 'application/octet-stream';
  if (TEXT_EXT.has(ext) || ext === '.svg') type = 'text/plain; charset=utf-8';
  const inline = req.query.download !== '1' && INLINE.test(type);
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  // PDFs need the browser's built-in viewer, which a sandboxed CSP would block.
  if (!type.startsWith('application/pdf')) res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.original_name)}`);
  res.send(body);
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
  await deleteObject(f.storage_path || f.stored_name);
  await exec('DELETE FROM files WHERE id=$1 AND user_id=$2', [f.id, req.session.userId]);
  res.json({ ok: true });
});

export default router;
