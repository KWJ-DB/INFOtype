// @ts-check
import { Router } from 'express';
import { buildSet, exec, many, one, tx } from '../db/pool.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { uuid } from '../lib/crypto.js';
import { addDays, isValidDate, studyDate, todayKST } from '../lib/dates.js';
import { withDefaults } from './me.js';
import { badRequest, notFound } from '../lib/errors.js';
import { nextReview, splitAmount } from '../lib/study.js';
import { parse, z, zBool, zDate, zInt, zText, zTitle, zUuidOrNull } from '../lib/validate.js';

const router = Router();

const resetHourOf = async (/** @type {string} */ userId) => withDefaults(userSettings(await getUser(userId))).dayResetHour;

/* Study sessions & stats -------------------------------------------------------- */
const sessionSchema = z
  .object({
    subject: zText(40).default(''),
    task_id: zUuidOrNull.default(null),
    started_at: z.string().datetime({ offset: true }),
    ended_at: z.string().datetime({ offset: true }),
    mode: z.enum(['stopwatch', 'pomodoro', 'manual']).default('stopwatch'),
  })
  .refine((s) => Date.parse(s.ended_at) > Date.parse(s.started_at), '끝난 시각이 시작 시각보다 늦어야 해요.')
  .refine((s) => Date.parse(s.ended_at) <= Date.now() + 60_000, '미래 시각은 기록할 수 없어요.');

router.post('/study/sessions', async (req, res) => {
  const b = parse(sessionSchema, req.body);
  const minutes = Math.round((Date.parse(b.ended_at) - Date.parse(b.started_at)) / 60000);
  if (minutes < 1) throw badRequest('1분 이상 공부해야 기록돼요.');
  if (minutes > 720) throw badRequest('한 번에 12시간까지만 기록할 수 있어요.');
  if (b.task_id && !(await one('SELECT 1 FROM tasks WHERE id=$1 AND user_id=$2', [b.task_id, req.session.userId]))) throw badRequest('연결할 할 일을 찾을 수 없어요.');
  const row = await one(
    `INSERT INTO study_sessions(id,user_id,subject,task_id,started_at,ended_at,minutes,date,mode) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [uuid(), req.session.userId, b.subject, b.task_id, b.started_at, b.ended_at, minutes, studyDate(new Date(b.started_at), await resetHourOf(req.session.userId)), b.mode],
  );
  res.status(201).json(row);
});

router.get('/study/sessions', async (req, res) => {
  const to = isValidDate(req.query.to) ? String(req.query.to) : todayKST(await resetHourOf(req.session.userId));
  const from = isValidDate(req.query.from) ? String(req.query.from) : addDays(to, -6);
  res.json(await many('SELECT * FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 ORDER BY started_at DESC LIMIT 1000', [req.session.userId, from, to]));
});

router.delete('/study/sessions/:id', async (req, res) => {
  if (!(await exec('DELETE FROM study_sessions WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('기록을 찾을 수 없어요.');
  res.json({ ok: true });
});

/** Today's total, daily totals for the last N days, subject split for the week, streak. */
router.get('/study/stats', async (req, res) => {
  const userId = req.session.userId;
  const today = todayKST(await resetHourOf(userId));
  const span = Math.min(60, Math.max(7, Number(req.query.days) || 14));
  const from = addDays(today, -(span - 1));
  const [daily, subjects, todaySubjects, streakRows] = await Promise.all([
    many('SELECT date::text, sum(minutes)::int AS minutes FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 GROUP BY date', [userId, from, today]),
    many(`SELECT coalesce(nullif(subject,''),'기타') AS subject, sum(minutes)::int AS minutes FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, [userId, addDays(today, -6), today]),
    many(`SELECT coalesce(nullif(subject,''),'기타') AS subject, sum(minutes)::int AS minutes FROM study_sessions WHERE user_id=$1 AND date=$2 GROUP BY 1 ORDER BY 2 DESC`, [userId, today]),
    many('SELECT DISTINCT date::text FROM study_sessions WHERE user_id=$1 AND date >= $2 ORDER BY date DESC', [userId, addDays(today, -400)]),
  ]);
  const byDate = new Map(daily.map((d) => [d.date, d.minutes]));
  const days = [];
  for (let d = from; d <= today; d = addDays(d, 1)) days.push({ date: d, minutes: byDate.get(d) ?? 0 });
  const studied = new Set(streakRows.map((r) => r.date));
  let streak = 0;
  for (let d = studied.has(today) ? today : addDays(today, -1); studied.has(d); d = addDays(d, -1)) streak++;
  const settings = withDefaults(userSettings(await getUser(userId)));
  res.json({
    today,
    todayMinutes: byDate.get(today) ?? 0,
    goalMinutes: Number(settings.dailyStudyGoal) || 180,
    todaySubjects,
    weekSubjects: subjects,
    weekMinutes: days.slice(-7).reduce((s, d) => s + d.minutes, 0),
    days,
    streak,
  });
});

/* D-days ------------------------------------------------------------------------ */
const ddaySchema = z.object({ title: zTitle(80, '이름'), date: zDate, pinned: z.boolean().default(false) });

router.get('/ddays', async (req, res) => {
  res.json(await many('SELECT * FROM ddays WHERE user_id=$1 ORDER BY pinned DESC, date', [req.session.userId]));
});
router.post('/ddays', async (req, res) => {
  const b = parse(ddaySchema, req.body);
  const row = await tx(async (client) => {
    if (b.pinned) await exec('UPDATE ddays SET pinned=false WHERE user_id=$1', [req.session.userId], client);
    return one('INSERT INTO ddays(id,user_id,title,date,pinned) VALUES($1,$2,$3,$4,$5) RETURNING *', [uuid(), req.session.userId, b.title, b.date, b.pinned], client);
  });
  res.status(201).json(row);
});
router.patch('/ddays/:id', async (req, res) => {
  const b = parse(ddaySchema.partial(), req.body);
  const row = await tx(async (client) => {
    if (b.pinned) await exec('UPDATE ddays SET pinned=false WHERE user_id=$1', [req.session.userId], client);
    const { sql, values, count } = buildSet(b, 3);
    if (!count) throw badRequest('바꿀 내용이 없어요.');
    return one(`UPDATE ddays SET ${sql} WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, req.session.userId, ...values], client);
  });
  if (!row) throw notFound('D-day를 찾을 수 없어요.');
  res.json(row);
});
router.delete('/ddays/:id', async (req, res) => {
  if (!(await exec('DELETE FROM ddays WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('D-day를 찾을 수 없어요.');
  res.json({ ok: true });
});

/* Wrong-answer notes & flashcards ----------------------------------------------- */
const reviewSchema = z.object({
  kind: z.enum(['wrong', 'card']).default('wrong'),
  subject: zText(40).default(''),
  unit: zText(80).default(''),
  deck: zText(60).default(''),
  front: zText(5000).default(''),
  back: zText(5000).default(''),
  my_answer: zText(1000).default(''),
  reason: zText(2000).default(''),
  source: zText(200).default(''),
  image_file_id: zUuidOrNull.default(null),
  mastered: z.boolean().default(false),
});

async function checkImage(/** @type {string} */ userId, /** @type {string | null | undefined} */ fileId) {
  if (fileId && !(await one('SELECT 1 FROM files WHERE id=$1 AND user_id=$2', [fileId, userId]))) throw badRequest('사진 파일을 찾을 수 없어요.');
}

router.get('/reviews', async (req, res) => {
  const params = /** @type {unknown[]} */ ([req.session.userId]);
  let where = 'user_id=$1';
  if (req.query.kind === 'wrong' || req.query.kind === 'card') where += ` AND kind=$${params.push(req.query.kind)}`;
  if (typeof req.query.subject === 'string' && req.query.subject) where += ` AND subject=$${params.push(req.query.subject)}`;
  if (req.query.due === '1') where += ` AND mastered=false AND next_review <= $${params.push(todayKST())}`;
  res.json(await many(`SELECT * FROM review_items WHERE ${where} ORDER BY mastered, next_review, created_at DESC LIMIT 1000`, params));
});

router.get('/reviews/summary', async (req, res) => {
  const today = todayKST();
  const rows = await many(
    `SELECT kind, count(*) FILTER (WHERE mastered=false AND next_review <= $2)::int AS due,
            count(*) FILTER (WHERE mastered=false)::int AS active, count(*) FILTER (WHERE mastered)::int AS mastered
     FROM review_items WHERE user_id=$1 GROUP BY kind`,
    [req.session.userId, today],
  );
  const pick = (/** @type {string} */ k) => rows.find((r) => r.kind === k) ?? { due: 0, active: 0, mastered: 0 };
  res.json({ wrong: pick('wrong'), card: pick('card') });
});

router.post('/reviews', async (req, res) => {
  const list = Array.isArray(req.body?.items) ? req.body.items : [req.body];
  const items = parse(z.array(reviewSchema).min(1).max(500), list);
  for (const b of items) {
    if (!b.front.trim() && !b.image_file_id) throw badRequest(b.kind === 'card' ? '카드 앞면을 입력해 주세요.' : '문제 내용이나 사진을 넣어 주세요.');
    await checkImage(req.session.userId, b.image_file_id);
  }
  const today = todayKST();
  const rows = await tx(async (client) => {
    const out = [];
    for (const b of items) {
      out.push(
        await one(
          `INSERT INTO review_items(id,user_id,kind,subject,unit,deck,front,back,my_answer,reason,source,image_file_id,next_review)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
          [uuid(), req.session.userId, b.kind, b.subject, b.unit, b.deck, b.front, b.back, b.my_answer, b.reason, b.source, b.image_file_id, addDays(today, 1)],
          client,
        ),
      );
    }
    return out;
  });
  res.status(201).json(rows.length === 1 ? rows[0] : rows);
});

router.patch('/reviews/:id', async (req, res) => {
  const b = parse(reviewSchema.partial(), req.body);
  await checkImage(req.session.userId, b.image_file_id);
  const { sql, values, count } = buildSet(b, 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  const row = await one(`UPDATE review_items SET ${sql}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, req.session.userId, ...values]);
  if (!row) throw notFound('항목을 찾을 수 없어요.');
  res.json(row);
});

/** Record a review result and schedule the next one. */
router.post('/reviews/:id/grade', async (req, res) => {
  const { remembered } = parse(z.object({ remembered: zBool }), req.body);
  const item = await one('SELECT * FROM review_items WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!item) throw notFound('항목을 찾을 수 없어요.');
  const today = todayKST();
  const next = nextReview(/** @type {any} */ (item), remembered, today);
  res.json(
    await one(
      `UPDATE review_items SET stage=$3, next_review=$4, mastered=$5, last_reviewed=$6, review_count=review_count+1, updated_at=now()
       WHERE id=$1 AND user_id=$2 RETURNING *`,
      [item.id, req.session.userId, next.stage, next.next_review, next.mastered, today],
    ),
  );
});

router.delete('/reviews/:id', async (req, res) => {
  if (!(await exec('DELETE FROM review_items WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('항목을 찾을 수 없어요.');
  res.json({ ok: true });
});

/* Split an amount over days (분량 나누기) ------------------------------------------ */
const splitSchema = z
  .object({
    title: zTitle(120, '교재 이름'),
    unit: z.enum(['쪽', '문제', '강', '단원', '회']).default('쪽'),
    start: zInt(0, 100000),
    end: zInt(0, 100000),
    from: zDate,
    to: zDate,
    weekdays: z.array(zInt(0, 6)).min(1, '공부할 요일을 하나 이상 골라 주세요.'),
    subject: zText(40).default(''),
    duration_minutes: zInt(5, 600).default(60),
    assessment_id: zUuidOrNull.default(null),
  })
  .refine((v) => v.end >= v.start, '끝 번호가 시작 번호보다 커야 해요.')
  .refine((v) => v.to >= v.from, '끝나는 날이 시작일보다 늦어야 해요.')
  .refine((v) => v.end - v.start < 5000, '한 번에 5000개까지만 나눌 수 있어요.');

function splitTitle(/** @type {{ title: string, unit: string }} */ b, /** @type {{ from: number, to: number }} */ part) {
  const range = part.from === part.to ? `${part.from}` : `${part.from}–${part.to}`;
  if (b.unit === '쪽') return `${b.title} p.${range}`;
  return `${b.title} ${range}${b.unit}`;
}

router.post('/study/split/preview', async (req, res) => {
  const b = parse(splitSchema, req.body);
  res.json(splitAmount({ ...b, from: b.from < todayKST() ? todayKST() : b.from }).map((p) => ({ ...p, title: splitTitle(b, p) })));
});

router.post('/study/split', async (req, res) => {
  const b = parse(splitSchema, req.body);
  const parts = splitAmount({ ...b, from: b.from < todayKST() ? todayKST() : b.from });
  if (!parts.length) throw badRequest('고른 기간에 공부할 날이 없어요.');
  if (parts.length > 366) throw badRequest('기간이 너무 길어요.');
  if (b.assessment_id && !(await one('SELECT 1 FROM assessments WHERE id=$1 AND user_id=$2', [b.assessment_id, req.session.userId]))) throw badRequest('연결할 평가를 찾을 수 없어요.');
  await tx(async (client) => {
    for (const p of parts) {
      await exec(
        `INSERT INTO tasks(id,user_id,title,due_date,duration_minutes,category,assessment_id,kind,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'split',now(),now())`,
        [uuid(), req.session.userId, splitTitle(b, p), p.date, b.duration_minutes, b.subject || '공부', b.assessment_id],
        client,
      );
    }
  });
  res.status(201).json({ created: parts.length, perDay: Math.ceil((b.end - b.start + 1) / parts.length) });
});

/* Daily reflection ------------------------------------------------------------------ */
router.get('/daily/:date', async (req, res) => {
  if (!isValidDate(req.params.date)) throw badRequest('날짜를 확인해 주세요.');
  const date = req.params.date;
  const [note, done, open, study] = await Promise.all([
    one('SELECT * FROM daily_notes WHERE user_id=$1 AND date=$2', [req.session.userId, date]),
    many('SELECT id, title FROM tasks WHERE user_id=$1 AND due_date=$2 AND completed ORDER BY updated_at', [req.session.userId, date]),
    many('SELECT id, title, due_date FROM tasks WHERE user_id=$1 AND due_date<=$2 AND completed=false ORDER BY due_date, start_time NULLS LAST', [req.session.userId, date]),
    one('SELECT coalesce(sum(minutes),0)::int AS minutes FROM study_sessions WHERE user_id=$1 AND date=$2', [req.session.userId, date]),
  ]);
  res.json({ date, note: note ?? null, done, open, studyMinutes: study?.minutes ?? 0 });
});

router.put('/daily/:date', async (req, res) => {
  if (!isValidDate(req.params.date)) throw badRequest('날짜를 확인해 주세요.');
  const b = parse(z.object({ mood: z.union([z.null(), zInt(1, 5)]).default(null), reflection: zText(5000).default('') }), req.body);
  res.json(
    await one(
      `INSERT INTO daily_notes(user_id,date,mood,reflection,updated_at) VALUES($1,$2,$3,$4,now())
       ON CONFLICT(user_id,date) DO UPDATE SET mood=excluded.mood, reflection=excluded.reflection, updated_at=now() RETURNING *`,
      [req.session.userId, req.params.date, b.mood, b.reflection],
    ),
  );
});

/** Move unfinished tasks (due on or before a date) to another day. */
router.post('/daily/:date/carry-over', async (req, res) => {
  if (!isValidDate(req.params.date)) throw badRequest('날짜를 확인해 주세요.');
  const { to, ids } = parse(z.object({ to: zDate, ids: z.array(z.string().uuid()).max(500).optional() }), req.body);
  const params = /** @type {unknown[]} */ ([to, req.session.userId, req.params.date]);
  let extra = '';
  if (ids) extra = ` AND id = ANY($${params.push(ids)}::uuid[])`;
  const moved = await exec(
    `UPDATE tasks SET deadline=COALESCE(deadline, due_date), due_date=$1, start_time=NULL, updated_at=now()
     WHERE user_id=$2 AND completed=false AND due_date<=$3${extra}`,
    params,
  );
  res.json({ moved });
});

/* Quick links ------------------------------------------------------------------------- */
const linkSchema = z.object({
  title: zTitle(40, '이름'),
  url: z.string().trim().url('주소를 확인해 주세요.').refine((u) => /^https?:\/\//i.test(u), 'http 또는 https 주소만 넣을 수 있어요.'),
  sort: zInt(0, 1000).default(0),
});
router.get('/links', async (req, res) => {
  res.json(await many('SELECT * FROM quick_links WHERE user_id=$1 ORDER BY sort, created_at', [req.session.userId]));
});
router.post('/links', async (req, res) => {
  const b = parse(linkSchema, req.body);
  res.status(201).json(await one('INSERT INTO quick_links(id,user_id,title,url,sort) VALUES($1,$2,$3,$4,$5) RETURNING *', [uuid(), req.session.userId, b.title, b.url, b.sort]));
});
router.patch('/links/:id', async (req, res) => {
  const { sql, values, count } = buildSet(parse(linkSchema.partial(), req.body), 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  const row = await one(`UPDATE quick_links SET ${sql} WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, req.session.userId, ...values]);
  if (!row) throw notFound('링크를 찾을 수 없어요.');
  res.json(row);
});
router.delete('/links/:id', async (req, res) => {
  if (!(await exec('DELETE FROM quick_links WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('링크를 찾을 수 없어요.');
  res.json({ ok: true });
});

/* Backup export ------------------------------------------------------------------------- */
const EXPORT_TABLES = ['tasks', 'projects', 'project_logs', 'assessments', 'plans', 'gradebooks', 'grade_items', 'grade_students', 'grade_scores', 'memos', 'timetable',
  'recurring_events', 'weekly_schedule_entries', 'study_sessions', 'ddays', 'review_items', 'daily_notes', 'quick_links'];

router.get('/export.json', async (req, res) => {
  const userId = req.session.userId;
  const user = await getUser(userId);
  /** @type {Record<string, unknown>} */
  const data = { exportedAt: new Date().toISOString(), app: 'INFOtype', version: 2, profile: { name: user?.display_name, settings: userSettings(user) } };
  for (const t of EXPORT_TABLES) data[t] = await many(`SELECT * FROM ${t} WHERE user_id=$1`, [userId]);
  data.files = (await many('SELECT id, original_name, mime_type, size, kind, project_id, assessment_id, created_at FROM files WHERE user_id=$1', [userId]));
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="infotype-backup-${todayKST()}.json"`);
  res.send(JSON.stringify(data, null, 2));
});

export default router;
