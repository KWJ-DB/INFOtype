// @ts-check
import path from 'node:path';
import { Router } from 'express';
import { many, one } from '../db/pool.js';
import { notFound } from '../lib/errors.js';
import { shareLimiter } from '../middleware.js';
import { streamFile } from './files.js';

/**
 * Public, read-only view of a project that its owner shared by link. No sign-in: the long random
 * token in the address is the key. Only the title, journal and files are visible; tasks, memos and
 * everything else of the account stay private.
 */
const router = Router();
router.use(shareLimiter);
// Shared pages must never be cached by a proxy or indexed, so switching sharing off takes effect at once.
router.use((_req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});

const TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const gone = () => notFound('공유가 끝났거나 없는 링크예요.');

async function sharedProject(/** @type {string} */ token) {
  if (!TOKEN.test(token)) throw gone();
  const project = await one('SELECT * FROM projects WHERE share_token=$1', [token]);
  if (!project) throw gone();
  return project;
}

router.get('/:token', async (req, res) => {
  const p = await sharedProject(req.params.token);
  const [logs, files] = await Promise.all([
    many('SELECT id, log_date, kind, title, language, note, content FROM project_logs WHERE project_id=$1 ORDER BY log_date DESC, created_at DESC', [p.id]),
    many('SELECT id, original_name, mime_type, size, created_at FROM files WHERE project_id=$1 ORDER BY created_at DESC', [p.id]),
  ]);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    project: {
      title: p.title, icon: p.icon, description: p.description, category: p.category, color: p.color, content: p.content,
      status: p.status, progress: p.progress, start_date: p.start_date, due_date: p.due_date,
    },
    logs,
    files: files.map((f) => ({
      id: f.id,
      name: f.original_name,
      mime_type: f.mime_type,
      size: Number(f.size || 0),
      extension: path.extname(f.original_name).slice(1).toLowerCase(),
      created_at: f.created_at,
    })),
  });
});

router.get('/:token/files/:id', async (req, res) => {
  const p = await sharedProject(req.params.token);
  if (!UUID.test(req.params.id)) throw notFound('파일을 찾을 수 없어요.');
  const f = await one('SELECT * FROM files WHERE id=$1 AND project_id=$2', [req.params.id, p.id]);
  if (!f) throw notFound('파일을 찾을 수 없어요.');
  await streamFile(res, f, p.user_id, req.query.download === '1', 'private, no-store');
});

export default router;
