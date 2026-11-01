// @ts-check
import { Router } from 'express';
import { exec, many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zInt, zText } from '../lib/validate.js';

const router = Router();
const schema = z.object({
  title: zText(160).min(1),
  subject: zText(40).default(''),
  grade: zInt(1, 3).default(3),
  exam_year: zInt(2000, 2100),
  exam_month: zInt(0, 12).default(0),
  source_url: z.string().max(1000).default(''),
  answer_key: z.array(zInt(1, 5)).max(100).default([]),
  answers: z.array(zInt(0, 5)).max(100).default([]),
  // Accept an actual ISO calendar date (YYYY-MM-DD), not a literal "\\d" sequence.
  scheduled_date: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.null()]).default(null),
  score: z.union([z.number().min(0).max(100), z.null()]).optional(),
  completed_at: z.union([z.string().datetime({ offset: true }), z.null()]).optional(),
});

router.get('/', async (req, res) => {
  res.json(await many('SELECT * FROM mock_exam_records WHERE user_id=$1 ORDER BY updated_at DESC, scheduled_date DESC NULLS LAST', [req.session.userId]));
});
router.post('/', async (req, res) => {
  const b = parse(schema, req.body);
  if (b.source_url && !b.source_url.toLowerCase().startsWith('https://')) throw badRequest('시험지 링크는 https 주소만 사용할 수 있어요.');
  const id = uuid();
  const row = await one(
    `INSERT INTO mock_exam_records(id,user_id,title,subject,grade,exam_year,exam_month,source_url,answer_key,answers,scheduled_date,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()) RETURNING *`,
    [id, req.session.userId, b.title, b.subject, b.grade, b.exam_year, b.exam_month, b.source_url, JSON.stringify(b.answer_key), JSON.stringify(b.answers), b.scheduled_date],
  );
  res.status(201).json(row);
});
/** Official listing page per 학년 (EBSi); the exam files themselves stay with the publisher. */
const EBSI = { 1: 'D100', 2: 'D200', 3: 'D300' };
const bulkSchema = z.object({
  grades: z.array(zInt(1, 3)).min(1).max(3),
  years: z.array(zInt(2000, 2100)).min(1).max(12),
  months: z.array(zInt(3, 11)).min(1).max(7),
  subjects: z.array(zText(40).min(1)).min(1).max(8),
});
/** Register a whole run of past exams at once (title, link and slot only), skipping the ones already there. */
router.post('/bulk', async (req, res) => {
  const b = parse(bulkSchema, req.body);
  const jobs = [];
  for (const grade of b.grades) for (const year of b.years) for (const month of b.months) {
    if (month === 11 && grade !== 3) continue;
    if ([4, 7, 10].includes(month) && grade !== 3) continue;
    for (const subject of b.subjects) jobs.push({ grade, year, month, subject });
  }
  if (jobs.length > 400) throw badRequest('한 번에 400개까지만 등록할 수 있어요. 범위를 줄여 주세요.');
  const have = new Set((await many('SELECT title FROM mock_exam_records WHERE user_id=$1', [req.session.userId])).map((r) => r.title));
  let added = 0;
  for (const j of jobs) {
    const title = `${j.year}년 ${j.month}월 고${j.grade} ${j.month === 6 || j.month === 9 ? '모의평가' : j.month === 11 && j.grade === 3 ? '수능' : '학력평가'} ${j.subject}`;
    if (have.has(title)) continue;
    await exec(
      `INSERT INTO mock_exam_records(id,user_id,title,subject,grade,exam_year,exam_month,source_url,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now())`,
      [uuid(), req.session.userId, title, j.subject, j.grade, j.year, j.month, `https://www.ebsi.co.kr/ebs/xip/xipc/previousPaperList.ebs?targetCd=${EBSI[/** @type {1|2|3} */ (j.grade)]}`],
    );
    added++;
  }
  res.status(201).json({ added, skipped: jobs.length - added });
});
router.patch('/:id', async (req, res) => {
  const b = parse(schema.partial(), req.body);
  const fields = Object.keys(b);
  if (!fields.length) throw badRequest('수정할 내용이 없어요.');
  const allowed = new Set(['title','subject','grade','exam_year','exam_month','source_url','answer_key','answers','scheduled_date','score','completed_at']);
  const sets = [];
  const values = [req.params.id, req.session.userId];
  for (const key of fields) {
    if (!allowed.has(key)) continue;
    values.push(['answer_key','answers'].includes(key) ? JSON.stringify(b[key]) : b[key]);
    sets.push(`${key}=$${values.length}${['answer_key','answers'].includes(key) ? '::jsonb' : ''}`);
  }
  const row = await one(`UPDATE mock_exam_records SET ${sets.join(',')}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, values);
  if (!row) throw notFound('모의고사를 찾을 수 없어요.');
  res.json(row);
});
router.delete('/:id', async (req, res) => {
  if (!(await exec('DELETE FROM mock_exam_records WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('모의고사를 찾을 수 없어요.');
  res.json({ ok: true });
});
export default router;
