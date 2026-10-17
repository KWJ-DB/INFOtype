// @ts-check
import { Router } from 'express';
import { buildSet, exec, many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zText, zUuidOrNull } from '../lib/validate.js';

const router = Router();

export const MEMO_COLORS = ['plain', 'yellow', 'green', 'blue', 'pink', 'purple'];

const point = z.tuple([z.number(), z.number()]).rest(z.number());
const drawingSchema = z
  .object({
    width: z.number().positive().max(10_000),
    height: z.number().positive().max(10_000),
    background: z.enum(['blank', 'grid', 'lines']).default('blank'),
    strokes: z
      .array(
        z.object({
          tool: z.enum(['pen', 'marker', 'eraser']).default('pen'),
          color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#1c1c1e'),
          size: z.number().min(0.5).max(80),
          points: z.array(point).min(1).max(20_000),
        }),
      )
      .max(4000),
  })
  .nullable();

const memoSchema = z.object({
  title: zText(160).default(''),
  body: z.string().max(50_000, '메모가 너무 길어요.').default(''),
  color: z.enum(/** @type {[string, ...string[]]} */ (MEMO_COLORS)).default('plain'),
  pinned: z.boolean().default(false),
  drawing: drawingSchema.default(null),
  project_id: zUuidOrNull.default(null),
});

async function checkProject(/** @type {string} */ userId, /** @type {string | null | undefined} */ projectId) {
  if (projectId && !(await one('SELECT 1 FROM projects WHERE id=$1 AND user_id=$2', [projectId, userId]))) throw badRequest('연결할 프로젝트를 찾을 수 없어요.');
}

router.get('/', async (req, res) => {
  const params = [req.session.userId];
  let where = 'user_id=$1';
  if (typeof req.query.q === 'string' && req.query.q.trim()) {
    const q = `%${req.query.q.trim().replace(/[%_\\]/g, '\\$&')}%`;
    where += ` AND (title ILIKE $${params.push(q)} OR body ILIKE $${params.length})`;
  }
  // The list includes drawings so cards can render thumbnails; they are compact vector strokes.
  res.json(await many(`SELECT * FROM memos WHERE ${where} ORDER BY pinned DESC, updated_at DESC LIMIT 500`, params));
});

router.post('/', async (req, res) => {
  const b = parse(memoSchema, req.body);
  if (!b.title.trim() && !b.body.trim() && !b.drawing?.strokes.length) throw badRequest('메모 내용이나 그림을 넣어 주세요.');
  await checkProject(req.session.userId, b.project_id);
  res.status(201).json(
    await one(
      `INSERT INTO memos(id,user_id,title,body,color,pinned,drawing,project_id,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now(),now()) RETURNING *`,
      [uuid(), req.session.userId, b.title, b.body, b.color, b.pinned, b.drawing ? JSON.stringify(b.drawing) : null, b.project_id],
    ),
  );
});

router.patch('/:id', async (req, res) => {
  const patch = parse(memoSchema.partial(), req.body);
  await checkProject(req.session.userId, patch.project_id);
  const { sql, values, count } = buildSet(patch, 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  const row = await one(`UPDATE memos SET ${sql}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, req.session.userId, ...values]);
  if (!row) throw notFound('메모를 찾을 수 없어요.');
  res.json(row);
});

router.delete('/:id', async (req, res) => {
  if (!(await exec('DELETE FROM memos WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('메모를 찾을 수 없어요.');
  res.json({ ok: true });
});

export default router;
