// @ts-check
import { zFocus } from '../lib/focus.js';
import { Router } from 'express';
import { emit } from '../lib/live.js';
import { buildSet, exec, many, one, tx } from '../db/pool.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { uuid } from '../lib/crypto.js';
import { addDays, isValidDate, studyDate, todayKST } from '../lib/dates.js';
import { withDefaults } from './me.js';
import { badRequest, notFound } from '../lib/errors.js';
import { splitAmount } from '../lib/study.js';
import { carveFromDay, GREENLAMP_SUBJECT } from '../lib/greenlamp.js';
import { parse, z, zBool, zDate, zInt, zText, zTitle, zUuidOrNull } from '../lib/validate.js';

const router = Router();

const resetHourOf = async (/** @type {string} */ userId) => withDefaults(userSettings(await getUser(userId))).dayResetHour;

// Other open devices (planner, pad, phone) refresh as soon as something here changes.
router.use((req, res, next) => {
  if (req.method !== 'GET' && !req.path.startsWith('/planner/')) res.on('finish', () => { if (res.statusCode < 400 && req.session?.userId) emit(req.session.userId, { type: 'changed' }); });
  next();
});

/* Study sessions & stats -------------------------------------------------------- */
const sessionSchema = z
  .object({
    subject: zText(40).default(''),
    task_id: zUuidOrNull.default(null),
    started_at: z.string().datetime({ offset: true }),
    ended_at: z.string().datetime({ offset: true }),
    mode: z.enum(['stopwatch', 'pomodoro', 'manual']).default('stopwatch'),
    focus: zFocus.optional(),
  })
  .refine((s) => Date.parse(s.ended_at) > Date.parse(s.started_at), '끝난 시각이 시작 시각보다 늦어야 해요.')
  .refine((s) => Date.parse(s.ended_at) <= Date.now() + 60_000, '미래 시각은 기록할 수 없어요.');

router.post('/study/sessions', async (req, res) => {
  res.status(201).json(await recordStudySession(req.session.userId, req.body));
});

/** Saves one study sitting (the in-app stopwatch, the phone-flip timer on the timetable page). */
export async function recordStudySession(/** @type {string} */ userId, /** @type {unknown} */ body) {
  const req = { session: { userId } };
  const b = parse(sessionSchema, body);
  const minutes = Math.round((Date.parse(b.ended_at) - Date.parse(b.started_at)) / 60000);
  if (minutes < 1) throw badRequest('1분 이상 공부해야 기록돼요.');
  if (minutes > 720) throw badRequest('한 번에 12시간까지만 기록할 수 있어요.');
  if (b.task_id && !(await one('SELECT 1 FROM tasks WHERE id=$1 AND user_id=$2', [b.task_id, req.session.userId]))) throw badRequest('연결할 할 일을 찾을 수 없어요.');
  const date = studyDate(new Date(b.started_at), await resetHourOf(req.session.userId));
  const row = await one(
    `INSERT INTO study_sessions(id,user_id,subject,task_id,started_at,ended_at,minutes,date,mode,focus) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING *`,
    [uuid(), req.session.userId, b.subject, b.task_id, b.started_at, b.ended_at, minutes, date, b.mode, b.focus ? JSON.stringify(b.focus) : null],
  );
  // Green Lamp's daily total already includes these subject sessions. Keep the café remainder
  // in its own row from the moment a session is saved, rather than waiting up to 30 minutes
  // for the next external sync (which temporarily double-counted today's study time).
  if (b.subject.trim() && b.subject.trim() !== GREENLAMP_SUBJECT) {
    await carveFromDay(req.session.userId, date, minutes);
  }
  return row;
}

/** Live stopwatch state shared with the parent and student apps. */
router.post('/study/live/start', async (req, res) => {
  const b = parse(z.object({ subject: zText(40).default(''), title: zText(120).default(''), task_id: zUuidOrNull.default(null) }), req.body ?? {});
  if (b.task_id && !(await one('SELECT 1 FROM tasks WHERE id=$1 AND user_id=$2', [b.task_id, req.session.userId]))) throw badRequest('할 일을 찾을 수 없어요.');
  const row = await one(`INSERT INTO open_sittings(user_id,task_id,subject,title,started_at,until,paused_at,paused_seconds)
    VALUES($1,$2,$3,$4,now(),NULL,NULL,0)
    ON CONFLICT(user_id) DO UPDATE SET task_id=EXCLUDED.task_id,subject=EXCLUDED.subject,title=EXCLUDED.title,started_at=now(),until=NULL,paused_at=NULL,paused_seconds=0
    RETURNING started_at`, [req.session.userId,b.task_id,b.subject,b.title]);
  emit(req.session.userId, { type: 'study-live', active: true });
  res.status(201).json({ ok: true, started_at: row?.started_at ?? new Date().toISOString() });
});
router.post('/study/live/pause', async (req, res) => {
  const b = parse(z.object({ paused: z.boolean() }), req.body ?? {});
  const row = await one(`UPDATE open_sittings SET
      paused_seconds = CASE WHEN $2 AND paused_at IS NULL THEN paused_seconds
        WHEN NOT $2 AND paused_at IS NOT NULL THEN paused_seconds + GREATEST(0,EXTRACT(EPOCH FROM now()-paused_at))::int
        ELSE paused_seconds END,
      paused_at = CASE WHEN $2 THEN COALESCE(paused_at,now()) ELSE NULL END
    WHERE user_id=$1 RETURNING paused_at,paused_seconds`, [req.session.userId,b.paused]);
  emit(req.session.userId, { type: 'study-live', active: Boolean(row), paused: b.paused });
  res.json({ ok: Boolean(row), paused_at: row?.paused_at ?? null, paused_seconds: row?.paused_seconds ?? 0 });
});
router.post('/study/live/end', async (req, res) => {
  await exec('DELETE FROM open_sittings WHERE user_id=$1', [req.session.userId]);
  emit(req.session.userId, { type: 'study-live', active: false });
  res.json({ ok: true });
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

/** 공부 잔디 + 이번 주 돌아보기: 26 weeks of daily minutes (Monday-aligned) and this week's recap. */
router.get('/study/recap', async (req, res) => {
  const userId = req.session.userId;
  const today = todayKST(await resetHourOf(userId));
  const dow = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const monday = addDays(today, -dow);
  const from = addDays(monday, -7 * 25);
  const [daily, doneRows, hwRows] = await Promise.all([
    many('SELECT date::text, sum(minutes)::int AS minutes FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 GROUP BY date', [userId, from, today]),
    many('SELECT due_date::text AS date, count(*)::int AS n FROM tasks WHERE user_id=$1 AND completed AND due_date BETWEEN $2 AND $3 GROUP BY due_date', [userId, monday, today]),
    one(`SELECT count(*)::int AS n FROM tasks WHERE user_id=$1 AND completed AND routine_id IS NOT NULL AND material_page_to IS NOT NULL
          AND due_date BETWEEN $2 AND $3`, [userId, monday, addDays(monday, 6)]),
  ]);
  const byDate = new Map(daily.map((d) => [d.date, d.minutes]));
  const doneBy = new Map(doneRows.map((d) => [d.date, d.n]));
  const heat = [];
  for (let d = from; d <= today; d = addDays(d, 1)) heat.push({ date: d, minutes: byDate.get(d) ?? 0 });
  const week = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    week.push({ date: d, minutes: d <= today ? (byDate.get(d) ?? 0) : null, done: doneBy.get(d) ?? 0 });
  }
  const past = week.filter((w) => w.minutes != null);
  /** @type {(typeof past)[number] | null} */
  let best = null;
  for (const w of past) if (!best || w.minutes > (best.minutes ?? 0)) best = w;
  const lastWeek = (() => { let m = 0; for (let i = 7; i < 14; i++) m += byDate.get(addDays(monday, i - 14)) ?? 0; return m; })();
  res.json({
    today, monday, heat, week,
    weekMinutes: past.reduce((s, w) => s + (w.minutes ?? 0), 0),
    lastWeekMinutes: lastWeek,
    tasksDone: week.reduce((s, w) => s + w.done, 0),
    homeworkDone: hwRows?.n ?? 0,
    best: best && best.minutes > 0 ? best : null,
    maxDay: Math.max(0, ...heat.map((h) => h.minutes)),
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
    // 자료함 book these days are for: the tasks are tied to it.
    material_id: zUuidOrNull.default(null),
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

/** A split task's name back into its parts: "쎈 B p.11–20" → base, unit and range. */
function readSplitTitle(/** @type {string} */ title) {
  const page = title.match(/^(.*) p\.(\d+)(?:–(\d+))?$/u);
  if (page) return { base: page[1], unit: '쪽', from: Number(page[2]), to: Number(page[3] ?? page[2]) };
  const other = title.match(/^(.*) (\d+)(?:–(\d+))?(문제|강|단원|회)$/u);
  if (other) return { base: other[1], unit: other[4], from: Number(other[2]), to: Number(other[3] ?? other[2]) };
  return null;
}
async function openSplits(/** @type {string} */ userId) {
  const rows = await many(`SELECT id, title, due_date::text AS due_date, duration_minutes, category, assessment_id, material_id FROM tasks WHERE user_id=$1 AND kind='split' AND completed=false ORDER BY due_date, created_at`, [userId]);
  /** @type {Map<string, any>} */
  const groups = new Map();
  for (const r of rows) {
    const t = readSplitTitle(r.title);
    if (!t) continue;
    const key = `${t.base}|${t.unit}|${r.material_id ?? ''}`;
    const g = groups.get(key) ?? { key, title: t.base, unit: t.unit, subject: r.category, material_id: r.material_id, assessment_id: r.assessment_id, duration_minutes: r.duration_minutes, start: t.from, end: t.to, from: r.due_date, to: r.due_date, count: 0, weekdays: [], ids: [] };
    g.start = Math.min(g.start, t.from); g.end = Math.max(g.end, t.to);
    if (r.due_date < g.from) g.from = r.due_date;
    if (r.due_date > g.to) g.to = r.due_date;
    const wd = new Date(`${r.due_date}T00:00:00Z`).getUTCDay();
    if (!g.weekdays.includes(wd)) g.weekdays.push(wd);
    g.count += 1; g.ids.push(r.id);
    groups.set(key, g);
  }
  return [...groups.values()];
}
/** What is still left of each split, so it can be changed: the amount per day, the days, the last day. */
router.get('/study/splits', async (req, res) => {
  res.json((await openSplits(req.session.userId)).map(({ ids, ...g }) => ({ ...g, per_day: Math.max(1, Math.ceil((g.end - g.start + 1) / g.count)) })));
});
router.delete('/study/splits', async (req, res) => {
  const key = String(req.query.key || '');
  const g = (await openSplits(req.session.userId)).find((x) => x.key === key);
  if (!g) throw badRequest('나눈 분량을 찾지 못했어요.');
  await exec('DELETE FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[]) AND completed=false', [req.session.userId, g.ids]);
  res.json({ ok: true, removed: g.ids.length });
});

router.post('/study/split', async (req, res) => {
  const b = parse(splitSchema, req.body);
  // Changing a split: what is left of the old one is taken away and the new days are made in its place.
  const replaceKey = typeof req.body?.replace === 'string' ? String(req.body.replace).slice(0, 300) : '';
  const replacing = replaceKey ? (await openSplits(req.session.userId)).find((x) => x.key === replaceKey) : null;
  const parts = splitAmount({ ...b, from: b.from < todayKST() ? todayKST() : b.from });
  if (!parts.length) throw badRequest('고른 기간에 공부할 날이 없어요.');
  if (parts.length > 366) throw badRequest('기간이 너무 길어요.');
  if (b.assessment_id && !(await one('SELECT 1 FROM assessments WHERE id=$1 AND user_id=$2', [b.assessment_id, req.session.userId]))) throw badRequest('연결할 평가를 찾을 수 없어요.');
  if (b.material_id && !(await one('SELECT 1 FROM materials WHERE id=$1 AND user_id=$2', [b.material_id, req.session.userId]))) throw badRequest('연결할 자료를 찾을 수 없어요.');
  await tx(async (client) => {
    if (replacing) await exec('DELETE FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[]) AND completed=false', [req.session.userId, replacing.ids], client);
    for (const p of parts) {
      await exec(
        `INSERT INTO tasks(id,user_id,title,due_date,duration_minutes,category,assessment_id,material_id,kind,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'split',now(),now())`,
        [uuid(), req.session.userId, splitTitle(b, p), p.date, b.duration_minutes, b.subject || '공부', b.assessment_id, b.material_id],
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
    many('SELECT id, title, due_date FROM tasks WHERE user_id=$1 AND due_date<=$2 AND completed=false AND NOT dropped ORDER BY due_date, start_time NULLS LAST', [req.session.userId, date]),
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

/* Daily study planner ---------------------------------------------------------------- */
/** One day on a page: goal, planned blocks, the day's tasks, what was actually studied, D-day, review. */
router.get('/planner/:date', async (req, res) => {
  if (!isValidDate(req.params.date)) throw badRequest('날짜를 확인해 주세요.');
  const userId = req.session.userId;
  const date = req.params.date;
  const [note, tasks, sessions, ddays, subjects] = await Promise.all([
    one('SELECT goal, plan, big3, marks, ink, lines, row_order, mood, reflection FROM daily_notes WHERE user_id=$1 AND date=$2', [userId, date]),
    many(`SELECT t.id, t.title, t.category, t.completed, t.start_time, t.routine_id, t.material_id, t.material_page_from, t.material_page_to, t.material_range,
                 NULLIF(m.subject, '') AS subject
            FROM tasks t LEFT JOIN materials m ON m.id=t.material_id
           WHERE t.user_id=$1 AND t.due_date=$2
             AND t.title NOT LIKE '% 숙제 없음'
           ORDER BY t.created_at, t.id`, [userId, date]),
    many(`SELECT s.id, s.subject, s.minutes, s.started_at, s.ended_at, COALESCE(m.title, t.title, '') AS title, ms.material_id, s.task_id, ms.page_from, ms.page_to, m.progress_unit
            FROM study_sessions s
            LEFT JOIN material_sessions ms ON ms.id = s.material_session_id
            LEFT JOIN materials m ON m.id = ms.material_id
            LEFT JOIN tasks t ON t.id = s.task_id
           WHERE s.user_id=$1 AND s.date=$2 ORDER BY s.started_at`, [userId, date]),
    many('SELECT id, title, date::text AS date, pinned FROM ddays WHERE user_id=$1 AND date >= $2 ORDER BY pinned DESC, date LIMIT 3', [userId, date]),
    many(`SELECT s FROM (
            SELECT nullif(subject,'') AS s, max(started_at) AS at FROM study_sessions WHERE user_id=$1 AND date >= $2::date - 30 GROUP BY 1
          ) x WHERE s IS NOT NULL ORDER BY at DESC LIMIT 12`, [userId, date]),
  ]);
  res.json({
    date,
    goal: note?.goal ?? '',
    plan: Array.isArray(note?.plan) ? note.plan : [],
    big3: Array.isArray(note?.big3) ? note.big3 : [],
    marks: note?.marks && typeof note.marks === 'object' ? note.marks : {},
    ink: note?.ink && typeof note.ink === 'object' ? note.ink : {},
    lines: Array.isArray(note?.lines) ? note.lines : [],
    row_order: Array.isArray(note?.row_order) ? note.row_order : [],
    mood: note?.mood ?? null,
    reflection: note?.reflection ?? '',
    tasks,
    sessions,
    ddays,
    recent_subjects: subjects.map((r) => r.s),
    study_minutes: sessions.reduce((a, s) => a + Number(s.minutes || 0), 0),
  });
});

const planBlock = z.object({ s: zInt(0, 1800), e: zInt(10, 1800), subject: zText(40) }).refine((b) => b.e > b.s, '끝은 시작보다 늦어야 해요.');
router.put('/planner/:date', async (req, res) => {
  if (!isValidDate(req.params.date)) throw badRequest('날짜를 확인해 주세요.');
  const b = parse(z.object({
    goal: zText(200).optional(),
    plan: z.array(planBlock).max(200).optional(),
    big3: z.array(z.object({ text: zText(120), done: z.boolean() })).max(3).optional(),
    marks: z.record(z.string().uuid(), z.enum(['half', 'no'])).optional(),
    ink: z.object({
      left: z.array(z.object({ c: z.string().max(16), w: z.number().min(0.5).max(40), p: z.array(z.array(z.number()).max(3)).max(4000) })).max(1500).optional(),
      right: z.array(z.object({ c: z.string().max(16), w: z.number().min(0.5).max(40), p: z.array(z.array(z.number()).max(3)).max(4000) })).max(1500).optional(),
    }).optional(),
    lines: z.array(z.object({ cat: zText(20).optional(), taskId: z.string().uuid().optional(), text: zText(120), mark: z.enum(['', 'done', 'half', 'no', 'later']) })).max(40).optional(),
    row_order: z.array(z.string().max(40)).max(80).optional(),
    mood: z.union([z.null(), zInt(1, 5)]).optional(),
    reflection: zText(5000).optional(),
  }), req.body);
  const row = await one(
    `INSERT INTO daily_notes(user_id,date,goal,plan,big3,marks,ink,lines,mood,reflection,row_order,updated_at)
       VALUES($1,$2,COALESCE($3,''),COALESCE($4::jsonb,'[]'::jsonb),COALESCE($8::jsonb,'[]'::jsonb),COALESCE($9::jsonb,'{}'::jsonb),COALESCE($10::jsonb,'{}'::jsonb),COALESCE($11::jsonb,'[]'::jsonb),$5,COALESCE($6,''),COALESCE($12::jsonb,'[]'::jsonb),now())
     ON CONFLICT(user_id,date) DO UPDATE SET
       goal=COALESCE($3, daily_notes.goal),
       plan=COALESCE($4::jsonb, daily_notes.plan),
       big3=COALESCE($8::jsonb, daily_notes.big3),
       ink=CASE WHEN $10::jsonb IS NULL THEN daily_notes.ink ELSE daily_notes.ink || $10::jsonb END,
       lines=COALESCE($11::jsonb, daily_notes.lines),
       row_order=COALESCE($12::jsonb, daily_notes.row_order),
       marks=COALESCE($9::jsonb, daily_notes.marks),
       mood=CASE WHEN $7 THEN $5 ELSE daily_notes.mood END,
       reflection=COALESCE($6, daily_notes.reflection),
       updated_at=now()
     RETURNING goal, plan, big3, marks, lines, mood, reflection`,
    [req.session.userId, req.params.date, b.goal ?? null, b.plan ? JSON.stringify(b.plan) : null, b.mood ?? null, b.reflection ?? null, b.mood !== undefined,
      b.big3 ? JSON.stringify(b.big3) : null, b.marks ? JSON.stringify(b.marks) : null,
      b.ink ? JSON.stringify(b.ink) : null, b.lines ? JSON.stringify(b.lines) : null, b.row_order ? JSON.stringify(b.row_order) : null],
  );
  // A task crossed out (X) leaves the to-do lists; taking the X off brings it back.
  if (b.marks) {
    const no = Object.entries(b.marks).filter(([, m]) => m === 'no').map(([id]) => id);
    await exec(`UPDATE tasks SET dropped=(id = ANY($3::uuid[])), updated_at=now()
      WHERE user_id=$1 AND due_date=$2 AND dropped <> (id = ANY($3::uuid[]))`, [req.session.userId, req.params.date, no]);
  }
  res.json(row);
});

/** Move unfinished tasks (due on or before a date) to another day. */
router.post('/daily/:date/carry-over', async (req, res) => {
  if (!isValidDate(req.params.date)) throw badRequest('날짜를 확인해 주세요.');
  const { to, ids } = parse(z.object({ to: zDate, ids: z.array(z.string().uuid()).max(500).optional() }), req.body);
  const params = /** @type {unknown[]} */ ([to, req.session.userId, req.params.date]);
  let extra = '';
  if (ids) extra = ` AND id = ANY($${params.push(ids)}::uuid[])`;
  const moved = await exec(
    // a crossed-out task moved on is a live task again on its new day
    `UPDATE tasks SET deadline=COALESCE(deadline, due_date), due_date=$1, start_time=NULL, dropped=false, updated_at=now()
     WHERE user_id=$2 AND completed=false AND due_date<=$3${extra}`,
    params,
  );
  res.json({ moved });
});

/** Undo a Planner postpone from its original day. deadline remains untouched. */
router.post('/daily/:date/carry-over/undo', async (req, res) => {
  if (!isValidDate(req.params.date)) throw badRequest('날짜를 확인해 주세요.');
  const { ids } = parse(z.object({ ids: z.array(z.string().uuid()).min(1).max(20) }), req.body);
  const restored = await exec(
    `UPDATE tasks SET due_date=$1::date, start_time=NULL, updated_at=now()
     WHERE user_id=$2 AND id=ANY($3::uuid[]) AND completed=false AND due_date>$1::date`,
    [req.params.date, req.session.userId, ids],
  );
  res.json({ restored });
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
const EXPORT_TABLES = ['tasks', 'projects', 'project_logs', 'assessments', 'plans', 'gradebooks', 'grade_items', 'grade_students', 'grade_scores', 'memos', 'lectures', 'timetable',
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
