// @ts-check
import { Router } from 'express';
import { buildSet, exec, many, one } from '../db/pool.js';
import { randomToken, uuid } from '../lib/crypto.js';
import { todayKST } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zColor, zDate, zDateOrNull, zInt, zText, zTitle } from '../lib/validate.js';
import { requireFreshPasskey } from '../middleware.js';
import { publicFile } from './files.js';

const router = Router();

export const BLOCK_TYPES = ['text', 'h1', 'h2', 'h3', 'todo', 'bullet', 'number', 'quote', 'callout', 'code', 'divider', 'file', 'page', 'summary', 'recent', 'tasks', 'video', 'bookmark'];
export const BLOCK_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];
/** One block of a project page body. */
export const blockSchema = z.object({
  id: z.string().min(1).max(40),
  type: z.enum(/** @type {[string, ...string[]]} */ (BLOCK_TYPES)),
  text: z.string().max(20_000, '한 블록이 너무 길어요.').default(''),
  checked: z.boolean().default(false),
  /** Text size: '' normal, s small, l large, xl extra large. */
  size: z.enum(['', 's', 'l', 'xl']).default(''),
  /** Text colour and highlight (background) colour; '' = none. */
  color: z.enum(/** @type {[string, ...string[]]} */ (['', ...BLOCK_COLORS])).default(''),
  bg: z.enum(/** @type {[string, ...string[]]} */ (['', ...BLOCK_COLORS])).default(''),
  /** For a 'file' block: the file it points to (text keeps its name). */
  fileId: z.union([z.literal(''), z.string().uuid()]).default(''),
  /** For a 'page' block: the project page it links to. */
  pageId: z.union([z.literal(''), z.string().uuid()]).default(''),
});

const projectSchema = z.object({
  title: zTitle(220, '프로젝트 이름'),
  icon: z.string().trim().max(16).regex(/^[a-z]*$/, '아이콘 이름이 이상해요.').default(''),
  content: z.array(blockSchema).max(1000, '블록이 너무 많아요.').default([]),
  description: zText(5000).default(''),
  category: zText(20).default('학교'),
  color: zColor.default(''),
  start_date: zDate.default(() => todayKST()),
  due_date: zDateOrNull.default(null),
  progress: zInt(0, 100).default(0),
  status: z.enum(['active', 'paused', 'done']).default('active'),
  pinned: z.boolean().default(false),
});

const PROJECT_LIST = `SELECT p.*,
  (SELECT count(*)::int FROM project_logs l WHERE l.project_id=p.id) AS log_count,
  (SELECT max(log_date) FROM project_logs l WHERE l.project_id=p.id) AS last_log,
  (SELECT count(*)::int FROM files f WHERE f.project_id=p.id) AS file_count,
  (SELECT count(*)::int FROM tasks t WHERE t.project_id=p.id AND t.completed=false) AS open_tasks
  FROM projects p WHERE p.user_id=$1`;

router.get('/', async (req, res) => {
  const rows = await many(`${PROJECT_LIST} ORDER BY p.pinned DESC, CASE p.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, p.due_date NULLS LAST, p.created_at DESC`, [req.session.userId]);
  // The page body is only needed on the project's own page.
  res.json(rows.map(({ content: _content, share_token, ...rest }) => ({ ...rest, shared: Boolean(share_token) })));
});

router.post('/', async (req, res) => {
  const b = parse(projectSchema, req.body);
  if (b.due_date && b.due_date < b.start_date) throw badRequest('마감일은 시작일 이후여야 해요.');
  const row = await one(
    `INSERT INTO projects(id,user_id,title,description,category,color,start_date,due_date,progress,status,pinned,icon,content,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,now(),now()) RETURNING *`,
    [uuid(), req.session.userId, b.title, b.description, b.category, b.color, b.start_date, b.due_date, b.progress, b.status, b.pinned, b.icon, JSON.stringify(b.content)],
  );
  res.status(201).json(row);
});

/** Project detail: logs (newest first), files, tasks and memos. */
router.get('/:id', async (req, res) => {
  const userId = req.session.userId;
  const project = await one(`${PROJECT_LIST} AND p.id=$2`, [userId, req.params.id]);
  if (!project) throw notFound('프로젝트를 찾을 수 없어요.');
  const [logs, files, tasks, memos] = await Promise.all([
    many('SELECT * FROM project_logs WHERE project_id=$1 AND user_id=$2 ORDER BY log_date DESC, created_at DESC', [project.id, userId]),
    many('SELECT * FROM files WHERE project_id=$1 AND user_id=$2 ORDER BY created_at DESC', [project.id, userId]),
    many('SELECT * FROM tasks WHERE project_id=$1 AND user_id=$2 ORDER BY completed, due_date', [project.id, userId]),
    many('SELECT id,title,body,color,pinned,updated_at, drawing IS NOT NULL AS has_drawing FROM memos WHERE project_id=$1 AND user_id=$2 ORDER BY updated_at DESC', [project.id, userId]),
  ]);
  res.json({ project, logs, files: files.map(publicFile), tasks, memos });
});

/** Turn on link sharing (or get a fresh link with `renew`). The token in the link is the only key. */
router.post('/:id/share', async (req, res) => {
  const renew = req.body?.renew === true;
  const row = await one(
    `UPDATE projects SET share_token=CASE WHEN $3 OR share_token IS NULL THEN $4 ELSE share_token END, updated_at=now()
     WHERE id=$1 AND user_id=$2 RETURNING share_token`,
    [req.params.id, req.session.userId, renew, randomToken(24)],
  );
  if (!row) throw notFound('프로젝트를 찾을 수 없어요.');
  res.json({ share_token: row.share_token });
});

/** Turn sharing off: the old link stops working immediately. */
router.delete('/:id/share', async (req, res) => {
  if (!(await exec('UPDATE projects SET share_token=NULL, updated_at=now() WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('프로젝트를 찾을 수 없어요.');
  res.json({ ok: true });
});

router.patch('/:id', async (req, res) => {
  const patch = parse(projectSchema.partial(), req.body);
  // The page body asks for the passkey on every save.
  if (patch.content !== undefined) await requireFreshPasskey(req);
  const { sql, values, count } = buildSet(patch, 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  const row = await one(`UPDATE projects SET ${sql}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, req.session.userId, ...values]);
  if (!row) throw notFound('프로젝트를 찾을 수 없어요.');
  if (row.due_date && row.due_date < row.start_date) throw badRequest('마감일은 시작일 이후여야 해요.');
  res.json(row);
});

router.delete('/:id', async (req, res) => {
  if (!(await exec('DELETE FROM projects WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('프로젝트를 찾을 수 없어요.');
  res.json({ ok: true });
});

// Dated journal entries: notes or code snippets -----------------------------------
const logSchema = z
  .object({
    log_date: zDate.default(() => todayKST()),
    kind: z.enum(['note', 'code']).default('note'),
    title: zText(160).default(''),
    language: zText(30).default(''),
    note: z.string().max(100_000, '기록이 너무 길어요.').default(''),
    content: z.array(blockSchema).max(1000, '블록이 너무 많아요.').default([]),
    progress: z.union([z.null(), zInt(0, 100)]).default(null),
  });
const hasBody = (/** @type {{ title?: string, note?: string, content?: any[] }} */ b) =>
  Boolean(b.title?.trim() || b.note?.trim() || b.content?.some((x) => x.text?.trim() || ['divider', 'file', 'page', 'summary', 'recent', 'tasks', 'video', 'bookmark'].includes(x.type)));

router.post('/:id/logs', async (req, res) => {
  const userId = req.session.userId;
  const project = await one('SELECT id FROM projects WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  if (!project) throw notFound('프로젝트를 찾을 수 없어요.');
  const b = parse(logSchema, req.body);
  if (!hasBody(b)) throw badRequest('기록 내용을 입력해 주세요.');
  if (b.content.length) await requireFreshPasskey(req);
  const row = await one(
    `INSERT INTO project_logs(id,project_id,user_id,log_date,kind,title,language,note,content,progress,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now()) RETURNING *`,
    [uuid(), project.id, userId, b.log_date, b.kind, b.title, b.language, b.note, JSON.stringify(b.content), b.progress],
  );
  if (b.progress != null) await exec('UPDATE projects SET progress=$1, updated_at=now() WHERE id=$2', [b.progress, project.id]);
  res.status(201).json(row);
});

router.patch('/:id/logs/:logId', async (req, res) => {
  const raw = parse(logSchema.partial(), req.body);
  // The body asks for the passkey on every save, like the project page.
  if (raw.content !== undefined) await requireFreshPasskey(req);
  const { sql, values, count } = buildSet(raw, 4);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  const row = await one(`UPDATE project_logs SET ${sql}, updated_at=now() WHERE id=$1 AND project_id=$2 AND user_id=$3 RETURNING *`, [
    req.params.logId, req.params.id, req.session.userId, ...values,
  ]);
  if (!row) throw notFound('기록을 찾을 수 없어요.');
  if (raw.progress != null) await exec('UPDATE projects SET progress=$1, updated_at=now() WHERE id=$2 AND user_id=$3', [raw.progress, req.params.id, req.session.userId]);
  res.json(row);
});

router.delete('/:id/logs/:logId', async (req, res) => {
  if (!(await exec('DELETE FROM project_logs WHERE id=$1 AND project_id=$2 AND user_id=$3', [req.params.logId, req.params.id, req.session.userId]))) throw notFound('기록을 찾을 수 없어요.');
  res.json({ ok: true });
});

export default router;
