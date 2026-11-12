// @ts-check
import { Router } from 'express';
import { buildSet, exec, many, one, tx } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { gradebookToScores } from '../lib/grade-link.js';
import { computeGradebook, defaultCutoffs, itemMax, normalizeCutoffs, SCALES } from '../lib/grading.js';
import { parse, z, zInt, zNum, zText, zTitle } from '../lib/validate.js';

const router = Router();

const bookSchema = z.object({
  title: zTitle(120, '성적표 이름'),
  subject: zText(80).default(''),
  school_year: zInt(1, 12).default(1),
  semester: zInt(1, 2).default(1),
  class_label: zText(80).default(''),
  scale: z.enum(/** @type {[string, ...string[]]} */ (Object.keys(SCALES))).default('A-E'),
  cutoffs: z.record(z.coerce.number()).optional(),
  round_digits: zInt(0, 3).default(1),
});

const rubricSchema = z
  .array(
    z.object({
      criterion: zTitle(120, '평가 기준'),
      levels: z.array(z.object({ label: zText(40).min(1, '단계 이름을 입력해 주세요.'), points: zNum(0, 1000) })).min(2, '단계는 2개 이상이어야 해요.').max(8),
    }),
  )
  .max(15);

const itemSchema = z.object({
  name: zTitle(80, '평가 항목'),
  kind: z.enum(['written', 'performance']).default('performance'),
  weight: zNum(0, 100),
  max_score: zNum(0.01, 1000).default(100),
  rubric: rubricSchema.default([]),
  /** The assessment this item stands for: scores are kept in step with it. */
  assessment_id: z.union([z.null(), z.string().uuid()]).default(null),
});

const studentSchema = z.object({
  number: z.union([z.null(), z.literal(''), zInt(0, 9999)]).transform((v) => (v === '' ? null : v)).default(null),
  name: zTitle(60, '이름'),
  note: zText(500).default(''),
});

/** Load and compute a full gradebook, scoped to the user. */
async function loadBook(/** @type {string} */ userId, /** @type {string} */ id) {
  const book = await one('SELECT * FROM gradebooks WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!book) throw notFound('성적표를 찾을 수 없어요.');
  const [items, students, scores] = await Promise.all([
    many('SELECT * FROM grade_items WHERE gradebook_id=$1 ORDER BY sort, created_at', [id]),
    many('SELECT * FROM grade_students WHERE gradebook_id=$1 ORDER BY number NULLS LAST, name', [id]),
    many('SELECT s.* FROM grade_scores s JOIN grade_items i ON i.id=s.item_id WHERE i.gradebook_id=$1', [id]),
  ]);
  return { book, items, students, scores, computed: computeGradebook(/** @type {any} */ (book), /** @type {any} */ (items), /** @type {any} */ (students), /** @type {any} */ (scores)) };
}

router.get('/', async (req, res) => {
  const books = await many('SELECT * FROM gradebooks WHERE user_id=$1 ORDER BY school_year DESC, semester DESC, title', [req.session.userId]);
  const out = [];
  for (const b of books) {
    const full = await loadBook(req.session.userId, b.id);
    out.push({ ...b, item_count: full.items.length, student_count: full.students.length, weightSum: full.computed.weightSum, summary: full.computed.summary, distribution: full.computed.distribution });
  }
  res.json(out);
});

router.post('/', async (req, res) => {
  const b = parse(bookSchema.extend({ preset: z.enum(['written-performance', 'blank']).default('written-performance'), items: z.array(z.object({ name: zText(40), kind: z.enum(['written', 'performance']), weight: z.number().min(0).max(100) })).max(10).optional() }), req.body);
  const cutoffs = b.cutoffs ? safeCutoffs(b.scale, b.cutoffs) : defaultCutoffs(b.scale);
  const id = await tx(async (client) => {
    const id = uuid();
    await exec(
      `INSERT INTO gradebooks(id,user_id,title,subject,school_year,semester,class_label,scale,cutoffs,round_digits) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, req.session.userId, b.title, b.subject, b.school_year, b.semester, b.class_label, b.scale, JSON.stringify(cutoffs), b.round_digits],
      client,
    );
    if (b.items?.length) {
      // The ratio chosen when making the book (6:4, 2:2:3:3, or my own): one item per part.
      for (const [i, item] of b.items.entries()) {
        await exec('INSERT INTO grade_items(id,gradebook_id,user_id,name,kind,weight,max_score,sort) VALUES($1,$2,$3,$4,$5,$6,100,$7)', [uuid(), id, req.session.userId, item.name, item.kind, item.weight, i], client);
      }
    } else if (b.preset === 'written-performance') {
      for (const [i, item] of [['지필평가', 'written', 60], ['수행평가', 'performance', 40]].entries()) {
        await exec('INSERT INTO grade_items(id,gradebook_id,user_id,name,kind,weight,max_score,sort) VALUES($1,$2,$3,$4,$5,$6,100,$7)', [uuid(), id, req.session.userId, item[0], item[1], item[2], i], client);
      }
    }
    await exec('INSERT INTO grade_students(id,gradebook_id,user_id,number,name) VALUES($1,$2,$3,1,$4)', [uuid(), id, req.session.userId, '나'], client);
    return id;
  });
  res.status(201).json(await loadBook(req.session.userId, id));
});

function safeCutoffs(/** @type {string} */ scale, /** @type {Record<string, number>} */ input) {
  try {
    return normalizeCutoffs(scale, input);
  } catch (error) {
    throw badRequest(/** @type {Error} */ (error).message);
  }
}

router.get('/:id', async (req, res) => {
  res.json(await loadBook(req.session.userId, req.params.id));
});

router.patch('/:id', async (req, res) => {
  const patch = parse(bookSchema.partial(), req.body);
  const old = await one('SELECT * FROM gradebooks WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!old) throw notFound('성적표를 찾을 수 없어요.');
  /** @type {Record<string, unknown>} */
  const full = { ...patch };
  if (patch.scale || patch.cutoffs) {
    const scale = patch.scale ?? old.scale;
    full.cutoffs = patch.cutoffs ? safeCutoffs(scale, patch.cutoffs) : scale !== old.scale ? defaultCutoffs(scale) : old.cutoffs;
  }
  const { sql, values, count } = buildSet(full, 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  await exec(`UPDATE gradebooks SET ${sql}, updated_at=now() WHERE id=$1 AND user_id=$2`, [old.id, req.session.userId, ...values]);
  res.json(await loadBook(req.session.userId, old.id));
});

router.delete('/:id', async (req, res) => {
  if (!(await exec('DELETE FROM gradebooks WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('성적표를 찾을 수 없어요.');
  res.json({ ok: true });
});

// Items ------------------------------------------------------------------------
async function ownAssessment(/** @type {string} */ userId, /** @type {string | null | undefined} */ id) {
  if (id && !(await one('SELECT id FROM assessments WHERE id=$1 AND user_id=$2', [id, userId]))) throw badRequest('연결할 수행평가·시험을 찾을 수 없어요.');
}

async function ownBook(/** @type {string} */ userId, /** @type {string} */ id) {
  const b = await one('SELECT id FROM gradebooks WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!b) throw notFound('성적표를 찾을 수 없어요.');
  return b;
}
const touch = (/** @type {string} */ id) => exec('UPDATE gradebooks SET updated_at=now() WHERE id=$1', [id]);

router.post('/:id/items', async (req, res) => {
  await ownBook(req.session.userId, req.params.id);
  const b = parse(itemSchema, req.body);
  const sort = Number((await one('SELECT coalesce(max(sort),-1)+1 AS n FROM grade_items WHERE gradebook_id=$1', [req.params.id]))?.n || 0);
  await ownAssessment(req.session.userId, b.assessment_id);
  await exec('INSERT INTO grade_items(id,gradebook_id,user_id,name,kind,weight,max_score,rubric,sort,assessment_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
    uuid(), req.params.id, req.session.userId, b.name, b.kind, b.weight, b.rubric.length ? itemMax(/** @type {any} */ ({ rubric: b.rubric })) : b.max_score, JSON.stringify(b.rubric), sort, b.assessment_id,
  ]);
  await touch(req.params.id);
  res.status(201).json(await loadBook(req.session.userId, req.params.id));
});

router.patch('/:id/items/:itemId', async (req, res) => {
  await ownBook(req.session.userId, req.params.id);
  const patch = parse(itemSchema.partial().extend({ sort: zInt(0, 1000).optional() }), req.body);
  if (patch.assessment_id) await ownAssessment(req.session.userId, patch.assessment_id);
  /** @type {Record<string, unknown>} */
  const full = { ...patch };
  if (patch.rubric) {
    full.rubric = patch.rubric;
    if (patch.rubric.length) full.max_score = itemMax(/** @type {any} */ ({ rubric: patch.rubric }));
  }
  const { sql, values, count } = buildSet(full, 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  if (!(await exec(`UPDATE grade_items SET ${sql} WHERE id=$1 AND gradebook_id=$2`, [req.params.itemId, req.params.id, ...values]))) throw notFound('평가 항목을 찾을 수 없어요.');
  // Newly linked: the gradebook's score (if any) goes to the assessment, otherwise the assessment's score comes in.
  if (patch.assessment_id) {
    await tx(async (client) => {
      const has = await client.query(`SELECT 1 FROM grade_scores sc JOIN grade_items i ON i.id=sc.item_id WHERE i.id=$1 AND sc.score IS NOT NULL`, [req.params.itemId]);
      if (has.rowCount) await gradebookToScores(req.session.userId, req.params.id, client);
      else {
        const a = await client.query('SELECT score FROM assessments WHERE id=$1', [patch.assessment_id]);
        if (a.rows[0]?.score != null) {
          const { scoreToGradebook } = await import('../lib/grade-link.js');
          await scoreToGradebook(req.session.userId, /** @type {string} */ (patch.assessment_id), Number(a.rows[0].score), client);
        }
      }
    });
  }
  await touch(req.params.id);
  res.json(await loadBook(req.session.userId, req.params.id));
});

router.delete('/:id/items/:itemId', async (req, res) => {
  await ownBook(req.session.userId, req.params.id);
  if (!(await exec('DELETE FROM grade_items WHERE id=$1 AND gradebook_id=$2', [req.params.itemId, req.params.id]))) throw notFound('평가 항목을 찾을 수 없어요.');
  await touch(req.params.id);
  res.json(await loadBook(req.session.userId, req.params.id));
});

// Students ---------------------------------------------------------------------
router.post('/:id/students', async (req, res) => {
  await ownBook(req.session.userId, req.params.id);
  const list = Array.isArray(req.body?.students) ? req.body.students : [req.body];
  const students = parse(z.array(studentSchema).min(1).max(300), list);
  await tx(async (client) => {
    for (const s of students) {
      await exec('INSERT INTO grade_students(id,gradebook_id,user_id,number,name,note) VALUES($1,$2,$3,$4,$5,$6)', [uuid(), req.params.id, req.session.userId, s.number, s.name, s.note], client);
    }
  });
  await touch(req.params.id);
  res.status(201).json(await loadBook(req.session.userId, req.params.id));
});

router.patch('/:id/students/:studentId', async (req, res) => {
  await ownBook(req.session.userId, req.params.id);
  const { sql, values, count } = buildSet(parse(studentSchema.partial(), req.body), 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  if (!(await exec(`UPDATE grade_students SET ${sql} WHERE id=$1 AND gradebook_id=$2`, [req.params.studentId, req.params.id, ...values]))) throw notFound('학생을 찾을 수 없어요.');
  res.json(await loadBook(req.session.userId, req.params.id));
});

router.delete('/:id/students/:studentId', async (req, res) => {
  await ownBook(req.session.userId, req.params.id);
  if (!(await exec('DELETE FROM grade_students WHERE id=$1 AND gradebook_id=$2', [req.params.studentId, req.params.id]))) throw notFound('학생을 찾을 수 없어요.');
  res.json(await loadBook(req.session.userId, req.params.id));
});

// Scores -----------------------------------------------------------------------
const scoreSchema = z.object({
  student_id: z.string().uuid(),
  item_id: z.string().uuid(),
  score: z.union([z.null(), z.literal(''), z.coerce.number()]).transform((v) => (v === '' ? null : v)).optional(),
  rubric_levels: z.record(z.coerce.number().int().min(0)).optional(),
});

router.put('/:id/scores', async (req, res) => {
  const { book, items, students } = await loadBook(req.session.userId, req.params.id);
  const updates = parse(z.array(scoreSchema).min(1).max(5000), req.body?.scores);
  const itemMap = new Map(items.map((i) => [i.id, i]));
  const studentIds = new Set(students.map((s) => s.id));
  for (const u of updates) {
    const item = itemMap.get(u.item_id);
    if (!item || !studentIds.has(u.student_id)) throw badRequest('성적표에 없는 학생이나 항목이에요.');
    if (u.score != null && (u.score < 0 || u.score > Number(item.max_score))) throw badRequest(`${item.name} 점수는 0~${item.max_score} 사이여야 해요.`);
    if (u.rubric_levels) {
      for (const [k, v] of Object.entries(u.rubric_levels)) {
        const criterion = item.rubric?.[Number(k)];
        if (!criterion || !criterion.levels[v]) throw badRequest(`${item.name}의 루브릭 단계를 확인해 주세요.`);
      }
    }
  }
  await tx(async (client) => {
    for (const u of updates) {
      await exec(
        `INSERT INTO grade_scores(student_id,item_id,user_id,score,rubric_levels,updated_at) VALUES($1,$2,$3,$4,$5,now())
         ON CONFLICT(student_id,item_id) DO UPDATE SET
           score = CASE WHEN $6 THEN excluded.score ELSE grade_scores.score END,
           rubric_levels = CASE WHEN $7 THEN excluded.rubric_levels ELSE grade_scores.rubric_levels END,
           updated_at = now()`,
        [u.student_id, u.item_id, req.session.userId, u.score ?? null, JSON.stringify(u.rubric_levels ?? {}), u.score !== undefined, u.rubric_levels !== undefined],
        client,
      );
    }
    // Linked assessments get the new scores too (personal gradebooks).
    await gradebookToScores(req.session.userId, book.id, client);
  });
  await touch(book.id);
  res.json(await loadBook(req.session.userId, book.id));
});

/** CSV export with a BOM so Excel opens Korean correctly. */
router.get('/:id/export.csv', async (req, res) => {
  const { book, items, students, computed } = await loadBook(req.session.userId, req.params.id);
  const cell = (/** @type {unknown} */ v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['번호', '이름', ...items.flatMap((i) => [`${i.name}(${i.max_score}점)`, `${i.name} 환산(${i.weight}%)`]), '환산 합계', '백분율', '등급', '석차'];
  const lines = [header.map(cell).join(',')];
  for (const s of students) {
    const row = computed.rows.find((r) => r.student_id === s.id);
    lines.push([s.number, s.name, ...items.flatMap((i) => [row?.cells[i.id]?.raw, row?.cells[i.id]?.converted]), row?.total, row?.percent, row?.letter ?? '', row?.rank ?? ''].map(cell).join(','));
  }
  const filename = `${book.title}${book.class_label ? `_${book.class_label}` : ''}_성적.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.send(`﻿${lines.join('\r\n')}\r\n`);
});

export default router;
