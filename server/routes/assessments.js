// @ts-check
import { Router } from 'express';
import { buildSet, exec, many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zDateOrNull, zInt, zNum, zText, zTitle } from '../lib/validate.js';
import { publicFile } from './files.js';

const router = Router();

const schema = z.object({
  kind: z.enum(['performance', 'exam', 'other']).default('performance'),
  title: zTitle(220, '평가 이름'),
  subject: zText(80).default(''),
  class_label: zText(80).default(''),
  description: zText(10_000).default(''),
  school_year: zInt(1, 12).default(1),
  semester: zInt(1, 2).default(1),
  start_date: zDateOrNull.default(null),
  deadline: zDateOrNull.default(null),
  weight: zNum(0, 100).default(0),
  progress: zInt(0, 100).default(0),
  status: z.enum(['in_progress', 'submitted']).default('in_progress'),
  score: z.union([z.null(), z.literal(''), zNum(0, 100)]).transform((v) => (v === '' ? null : v)).default(null),
  report_required: z.boolean().default(false),
});

router.get('/', async (req, res) => {
  const rows = await many(
    `SELECT a.*,
       (SELECT count(*)::int FROM files f WHERE f.assessment_id=a.id) AS file_count,
       (SELECT count(*)::int FROM files f WHERE f.assessment_id=a.id AND f.kind='notice') AS notice_count,
       (SELECT count(*)::int FROM tasks t WHERE t.assessment_id=a.id) AS task_count,
       (SELECT count(*)::int FROM tasks t WHERE t.assessment_id=a.id AND t.completed) AS task_done
     FROM assessments a WHERE a.user_id=$1
     ORDER BY CASE WHEN a.status='submitted' THEN 1 ELSE 0 END, a.deadline NULLS LAST, a.created_at DESC`,
    [req.session.userId],
  );
  res.json(rows);
});

router.get('/:id', async (req, res) => {
  const userId = req.session.userId;
  const a = await one('SELECT * FROM assessments WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  if (!a) throw notFound('평가를 찾을 수 없어요.');
  const [files, tasks, plans] = await Promise.all([
    many('SELECT * FROM files WHERE assessment_id=$1 AND user_id=$2 ORDER BY kind, created_at', [a.id, userId]),
    many('SELECT * FROM tasks WHERE assessment_id=$1 AND user_id=$2 ORDER BY due_date, start_time NULLS LAST', [a.id, userId]),
    many('SELECT * FROM plans WHERE assessment_id=$1 AND user_id=$2 ORDER BY created_at', [a.id, userId]),
  ]);
  res.json({ assessment: a, files: files.map(publicFile), tasks, plans });
});

router.post('/', async (req, res) => {
  const b = parse(schema, req.body);
  if (b.start_date && b.deadline && b.deadline < b.start_date) throw badRequest('마감일은 시작일 이후여야 해요.');
  const row = await one(
    `INSERT INTO assessments(id,user_id,kind,title,subject,class_label,description,school_year,semester,start_date,deadline,weight,progress,status,score,report_required,submitted_at,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,now(),now()) RETURNING *`,
    [uuid(), req.session.userId, b.kind, b.title, b.subject, b.class_label, b.description, b.school_year, b.semester, b.start_date, b.deadline, b.weight, b.progress,
      b.status, b.score, b.report_required, b.status === 'submitted' ? new Date() : null],
  );
  res.status(201).json(row);
});

router.patch('/:id', async (req, res) => {
  const patch = parse(schema.partial(), req.body);
  const old = await one('SELECT * FROM assessments WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!old) throw notFound('평가를 찾을 수 없어요.');
  if (patch.status === 'submitted' && old.report_required) {
    const reports = await one(`SELECT count(*)::int AS c FROM files WHERE assessment_id=$1 AND kind IN ('report','general')`, [old.id]);
    if (!reports?.c) throw badRequest('보고서 파일 첨부가 필요한 평가예요. 먼저 파일을 올려 주세요.');
  }
  /** @type {Record<string, unknown>} */
  const full = { ...patch };
  if (patch.status === 'submitted' && old.status !== 'submitted') full.submitted_at = new Date();
  if (patch.status === 'in_progress') full.submitted_at = null;
  const { sql, values, count } = buildSet(full, 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  res.json(await one(`UPDATE assessments SET ${sql}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, [old.id, req.session.userId, ...values]));
});

router.delete('/:id', async (req, res) => {
  if (!(await exec('DELETE FROM assessments WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('평가를 찾을 수 없어요.');
  res.json({ ok: true });
});

export default router;
