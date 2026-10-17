// @ts-check
import { Router } from 'express';
import { buildSet, exec, many, one, tx } from '../db/pool.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { uuid } from '../lib/crypto.js';
import { addDays, dateRange, dayWindow, isValidDate, mondayOf, todayKST, toMinutes, weekdayOf } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { externalEvents } from '../lib/external-calendar.js';
import { comciganWeeks } from '../lib/comcigan.js';
import { classTimetableSafe } from '../lib/neis.js';
import { freeSlots, interval, PLAN_TEMPLATES, resolvePlan } from '../lib/scheduler.js';
import { parse, z, zColor, zDate, zInt, zText, zTime, zTimeOrNull, zTitle, zUuidOrNull } from '../lib/validate.js';
import { withDefaults } from './me.js';

const router = Router();

export const EVENT_CATEGORIES = ['수업', '회의', '학원', '학교', '개인', '이동', '휴강', '기타'];

// Recurring weekly events (학원, 동아리, 고정 회의 …) ------------------------------
const recurringSchema = z
  .object({
    title: zTitle(180, '일정 이름'),
    category: z.enum(/** @type {[string, ...string[]]} */ (EVENT_CATEGORIES)).default('개인'),
    weekday: zInt(0, 6),
    start_time: zTime,
    end_time: zTime,
    location: zText(180).default(''),
    color: zColor.default(''),
  })
  .refine((v) => v.start_time < v.end_time, '끝나는 시간이 시작 시간보다 늦어야 해요.');

router.get('/recurring-events', async (req, res) => {
  res.json(await many('SELECT * FROM recurring_events WHERE user_id=$1 ORDER BY weekday, start_time', [req.session.userId]));
});
router.post('/recurring-events', async (req, res) => {
  const b = parse(recurringSchema, req.body);
  res.status(201).json(
    await one(
      `INSERT INTO recurring_events(id,user_id,title,category,weekday,start_time,end_time,location,color,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),now()) RETURNING *`,
      [uuid(), req.session.userId, b.title, b.category, b.weekday, b.start_time, b.end_time, b.location, b.color],
    ),
  );
});
router.patch('/recurring-events/:id', async (req, res) => {
  const old = await one('SELECT * FROM recurring_events WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!old) throw notFound('일정을 찾을 수 없어요.');
  const b = parse(recurringSchema, { ...old, ...req.body });
  res.json(
    await one(
      `UPDATE recurring_events SET title=$3,category=$4,weekday=$5,start_time=$6,end_time=$7,location=$8,color=$9,updated_at=now()
       WHERE id=$1 AND user_id=$2 RETURNING *`,
      [old.id, req.session.userId, b.title, b.category, b.weekday, b.start_time, b.end_time, b.location, b.color],
    ),
  );
});
router.delete('/recurring-events/:id', async (req, res) => {
  if (!(await exec('DELETE FROM recurring_events WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound();
  res.json({ ok: true });
});

// One-off changes for a specific week (이번 주 변동사항) ---------------------------
const changeSchema = z
  .object({
    date: zDate,
    title: zTitle(180, '일정 이름'),
    category: z.enum(/** @type {[string, ...string[]]} */ (EVENT_CATEGORIES)).default('개인'),
    start_time: z.union([z.literal(''), zTime]).default(''),
    end_time: z.union([z.literal(''), zTime]).default(''),
    location: zText(180).default(''),
  })
  .refine((v) => !v.start_time || !v.end_time || v.start_time < v.end_time, '끝나는 시간이 시작 시간보다 늦어야 해요.');

router.get('/weekly-schedule', async (req, res) => {
  const from = isValidDate(req.query.from) ? String(req.query.from) : mondayOf(todayKST());
  const to = isValidDate(req.query.to) ? String(req.query.to) : addDays(from, 6);
  if (to < from || to > addDays(from, 62)) throw badRequest('조회 기간을 확인해 주세요.');
  res.json(await many('SELECT * FROM weekly_schedule_entries WHERE user_id=$1 AND date BETWEEN $2 AND $3 ORDER BY date, start_time', [req.session.userId, from, to]));
});
router.post('/weekly-schedule', async (req, res) => {
  const b = parse(changeSchema, req.body);
  res.status(201).json(
    await one(
      `INSERT INTO weekly_schedule_entries(id,user_id,date,title,category,start_time,end_time,location,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,now(),now()) RETURNING *`,
      [uuid(), req.session.userId, b.date, b.title, b.category, b.start_time, b.end_time, b.location],
    ),
  );
});
router.patch('/weekly-schedule/:id', async (req, res) => {
  const old = await one('SELECT * FROM weekly_schedule_entries WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!old) throw notFound('일정을 찾을 수 없어요.');
  const b = parse(changeSchema, { ...old, ...req.body });
  res.json(
    await one(
      `UPDATE weekly_schedule_entries SET date=$3,title=$4,category=$5,start_time=$6,end_time=$7,location=$8,updated_at=now()
       WHERE id=$1 AND user_id=$2 RETURNING *`,
      [old.id, req.session.userId, b.date, b.title, b.category, b.start_time, b.end_time, b.location],
    ),
  );
});
router.delete('/weekly-schedule/:id', async (req, res) => {
  if (!(await exec('DELETE FROM weekly_schedule_entries WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound();
  res.json({ ok: true });
});

// Fixed weekly timetable (주간 고정 시간표) ----------------------------------------
const lessonSchema = z
  .object({
    weekday: zInt(0, 6),
    period: zInt(1, 12),
    subject: zTitle(80, '과목'),
    start_time: zTimeOrNull.default(null),
    end_time: zTimeOrNull.default(null),
    room: zText(80).default(''),
    grade_level: z.union([z.null(), z.literal(''), zInt(1, 12)]).transform((v) => (v === '' ? null : v)).default(null),
    class_name: zText(40).default(''),
    color: zColor.default(''),
  })
  .refine((v) => !v.start_time || !v.end_time || v.start_time < v.end_time, '끝나는 시간이 시작 시간보다 늦어야 해요.');

router.get('/timetable', async (req, res) => {
  res.json(await many('SELECT * FROM timetable WHERE user_id=$1 ORDER BY weekday, period', [req.session.userId]));
});
/** Upsert one cell (weekday + period). */
router.put('/timetable', async (req, res) => {
  const b = parse(lessonSchema, req.body);
  res.json(
    await one(
      `INSERT INTO timetable(id,user_id,weekday,period,subject,start_time,end_time,room,grade_level,class_name,color)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT(user_id,weekday,period) DO UPDATE SET subject=excluded.subject,start_time=excluded.start_time,end_time=excluded.end_time,
         room=excluded.room,grade_level=excluded.grade_level,class_name=excluded.class_name,color=excluded.color
       RETURNING *`,
      [uuid(), req.session.userId, b.weekday, b.period, b.subject, b.start_time, b.end_time, b.room, b.grade_level, b.class_name, b.color],
    ),
  );
});
router.delete('/timetable/:id', async (req, res) => {
  if (!(await exec('DELETE FROM timetable WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound();
  res.json({ ok: true });
});
router.delete('/timetable', async (req, res) => {
  await exec('DELETE FROM timetable WHERE user_id=$1', [req.session.userId]);
  res.json({ ok: true });
});

// Week view + free time ---------------------------------------------------------

/** "영어A", "영어 Ⅱ", "수학1" → "영어", "수학": the subject without its section/level suffix. */
export const baseSubject = (/** @type {string} */ name) =>
  String(name || '').replace(/[\s()（）]/g, '').replace(/[A-Za-zⅠⅡⅢⅣⅤ0-9]+$/u, '') || String(name || '').trim();

/**
 * Everything that occupies time between `from` and `to`, plus free windows per day.
 * @param {string} userId
 * @param {string} from
 * @param {string} to
 * @param {{ external?: boolean }} [opts]
 */
export async function busyForRange(userId, from, to, opts = { external: true }) {
  const settings = withDefaults(userSettings(await getUser(userId)));
  const periodTimes = new Map(settings.periods.map((/** @type {any} */ p) => [p.period, p]));
  const [lessons, recurring, changes, tasks, external, neisLessons, sessions, comci] = await Promise.all([
    many('SELECT * FROM timetable WHERE user_id=$1', [userId]),
    many('SELECT * FROM recurring_events WHERE user_id=$1', [userId]),
    many('SELECT * FROM weekly_schedule_entries WHERE user_id=$1 AND date BETWEEN $2 AND $3', [userId, from, to]),
    many('SELECT * FROM tasks WHERE user_id=$1 AND due_date BETWEEN $2 AND $3 ORDER BY start_time NULLS LAST', [userId, from, to]),
    opts.external === false ? Promise.resolve([]) : externalEvents(userId, from, addDays(to, 1)),
    classTimetableSafe(userId, settings, mondayOf(from), addDays(mondayOf(to), 4)),
    many(
      `SELECT s.id, s.session_no, s.date::text AS date, s.period, s.memo, s.done, a.id AS assessment_id, a.title, a.subject,
         (SELECT count(*)::int FROM assessment_sessions x WHERE x.assessment_id=a.id) AS total
       FROM assessment_sessions s JOIN assessments a ON a.id=s.assessment_id
       WHERE s.user_id=$1 AND s.date BETWEEN $2 AND $3 ORDER BY s.date, s.period NULLS LAST`,
      [userId, from, to],
    ),
    comciganWeeks(settings),
  ]);
  // Weeks for which NEIS has my class timetable use it (holidays then show no lessons);
  // other weeks fall back to the fixed timetable I entered.
  const neisWeeks = new Set([...(neisLessons?.keys() ?? [])].map((d) => mondayOf(d)));
  const win = dayWindow(settings.dayStart, settings.dayEnd);
  const dayStart = win.start;
  const dayEnd = win.end;
  // With a day that runs past midnight, things timed before the day rollover
  // (e.g. a 01:00 task) belong to that date's late night, not its early morning.
  const lateCut = win.overnight ? Math.max(win.end - 1440, settings.dayResetHour * 60) : 0;
  /** @param {[number, number]} iv */
  const late = ([s, e]) => (s < lateCut ? /** @type {[number, number]} */ ([s + 1440, e + 1440]) : [s, e]);

  /** @type {Record<string, [number, number][]>} */
  const free = {};
  const days = [];
  for (const date of dateRange(from, to)) {
    const wd = weekdayOf(date);
    /** @type {any[]} */
    const blocks = [];
    /** @type {any[]} */
    const allDay = [];
    const dayChanges = changes.filter((c) => c.date === date);
    const cancels = dayChanges.filter((c) => c.category === '휴강' && c.start_time && c.end_time).map((c) => interval(c.start_time, c.end_time));

    const fromComci = Boolean(comci?.weeks.has(mondayOf(date)));
    const fromNeis = !fromComci && neisWeeks.has(mondayOf(date));
    const fixedDay = lessons.filter((x) => x.weekday === wd);
    /** @type {any[]} */
    const timetableChanges = [];
    /** @type {any[]} */
    let dayLessons;
    if (fromComci) {
      // 컴시간 already names my section (영어A…) and marks the lessons changed this week.
      const day = comci?.days.get(date);
      dayLessons = (day?.lessons ?? []).map((n) => {
        if (n.changed) timetableChanges.push({ period: n.period, type: n.was ? 'changed' : 'added', subject: n.subject, was: n.was });
        return { id: `comci-${date}-${n.period}`, period: n.period, subject: n.subject, start_time: null, end_time: null, room: '', color: '', grade_level: null, class_name: '', changed: n.changed, was: n.was };
      });
      for (const r of day?.removed ?? []) timetableChanges.push({ period: r.period, type: 'removed', subject: '', was: r.was });
    } else if (fromNeis) {
      const fromSchool = neisLessons?.get(date) ?? [];
      dayLessons = fromSchool.map((n) => {
        const fixed = /** @type {any} */ (fixedDay.find((x) => x.period === n.period));
        // Same subject as my fixed timetable (영어A vs 영어): keep my name, room and times.
        const same = Boolean(fixed) && (fixed.subject === n.subject || baseSubject(fixed.subject) === baseSubject(n.subject));
        // The school lists only the plain subject; my own section name (기가A, 영어B…) comes from my settings.
        const alias = settings.subjectAliases?.[n.subject];
        const shown = same ? fixed.subject : alias || n.subject;
        let changed = false;
        if (fixedDay.length && fromSchool.length) {
          if (!fixed) { changed = true; timetableChanges.push({ period: n.period, type: 'added', subject: n.subject, was: '' }); }
          else if (!same && baseSubject(fixed.subject) !== baseSubject(shown)) { changed = true; timetableChanges.push({ period: n.period, type: 'changed', subject: n.subject, was: fixed.subject }); }
        }
        return {
          id: `neis-${date}-${n.period}`, period: n.period, subject: shown,
          start_time: same ? fixed.start_time : null, end_time: same ? fixed.end_time : null, room: same ? fixed.room : '',
          color: same ? fixed.color : '', grade_level: null, class_name: '', changed, was: changed && fixed ? fixed.subject : '',
        };
      });
      if (fixedDay.length && fromSchool.length) {
        for (const f of fixedDay) {
          if (!fromSchool.some((n) => n.period === f.period)) timetableChanges.push({ period: f.period, type: 'removed', subject: '', was: f.subject });
        }
      }
    } else {
      dayLessons = fixedDay.map((l) => ({ ...l, changed: false, was: '' }));
    }
    timetableChanges.sort((a, b) => a.period - b.period);
    for (const l of dayLessons) {
      const p = periodTimes.get(l.period);
      const start = l.start_time || p?.start;
      const end = l.end_time || p?.end;
      if (!start) continue;
      const [s, e] = interval(start, end, 45);
      const cancelled = cancels.some(([cs, ce]) => cs < e && ce > s);
      blocks.push({ kind: 'lesson', id: l.id, title: l.subject, start: s, end: e, period: l.period, room: l.room, color: l.color, cancelled, source: fromComci ? '컴시간' : fromNeis ? '나이스' : '', changed: l.changed, was: l.was });
    }
    // Lunch break between the morning and afternoon classes on school days.
    if (dayLessons.length && wd >= 1 && wd <= 5 && settings.lunchStart && settings.lunchEnd) {
      const [ls, le] = interval(settings.lunchStart, settings.lunchEnd);
      if (le > ls) blocks.push({ kind: 'lunch', id: `lunch-${date}`, title: '점심시간', start: ls, end: le });
    }
    for (const x of sessions.filter((q) => q.date === date)) {
      const label = `${x.subject ? `${x.subject} ` : ''}${x.title} ${x.session_no}차시`;
      const bell = x.period ? periodTimes.get(x.period) : null;
      if (bell) {
        const [s, e] = interval(bell.start, bell.end, 45);
        blocks.push({ kind: 'session', id: x.id, title: label, start: s, end: e, period: x.period, completed: x.done, assessmentId: x.assessment_id });
      } else {
        allDay.push({ kind: 'session', id: x.id, title: label, completed: x.done, assessmentId: x.assessment_id });
      }
    }
    for (const r of recurring.filter((x) => x.weekday === wd)) {
      const [s, e] = interval(r.start_time, r.end_time);
      blocks.push({ kind: 'recurring', id: r.id, title: r.title, category: r.category, start: s, end: e, location: r.location, color: r.color });
    }
    for (const c of dayChanges) {
      if (c.category === '휴강') {
        // Shown through the cancelled lesson itself; listed with the day's notes.
        allDay.push({ kind: 'change', id: c.id, title: c.title, category: c.category });
        continue;
      }
      if (!c.start_time) {
        allDay.push({ kind: 'change', id: c.id, title: c.title, category: c.category, location: c.location });
        continue;
      }
      const [s, e] = late(interval(c.start_time, c.end_time));
      blocks.push({ kind: 'change', id: c.id, title: c.title, category: c.category, start: s, end: e, location: c.location });
    }
    for (const t of tasks.filter((x) => x.due_date === date)) {
      if (!t.start_time) {
        allDay.push({ kind: 'task', id: t.id, title: t.title, completed: t.completed, priority: t.priority, duration: t.duration_minutes });
        continue;
      }
      const [s, e] = late(interval(t.start_time, null, t.duration_minutes));
      blocks.push({ kind: 'task', id: t.id, title: t.title, start: s, end: e, completed: t.completed, priority: t.priority });
    }
    const next = addDays(date, 1);
    const isLate = (/** @type {any} */ e) => Boolean(lateCut && !e.allDay && e.time && toMinutes(e.time) < lateCut);
    // Calendar events just after midnight show in the night of the day before.
    for (const x of external.filter((e) => (e.date === date && !isLate(e)) || (e.date === next && isLate(e)))) {
      if (x.allDay || !x.time) {
        allDay.push({ kind: 'external', id: x.uid, title: x.title, source: x.source, color: x.color, dayIndex: x.dayIndex, dayCount: x.dayCount });
        continue;
      }
      const [s0, e0] = interval(x.time, x.endTime || null, x.duration);
      const [s, e] = x.date === next ? [s0 + 1440, e0 + 1440] : [s0, e0];
      blocks.push({ kind: 'external', id: x.uid, title: x.title, start: s, end: e, source: x.source, color: x.color, dayIndex: x.dayIndex, dayCount: x.dayCount });
    }

    blocks.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
    const busy = blocks.filter((b) => !b.cancelled && b.start != null && !(b.kind === 'task' && b.completed)).map((b) => /** @type {[number, number]} */ ([b.start, b.end]));
    const today = todayKST(settings.dayResetHour);
    let windowStart = dayStart;
    if (date === today) {
      const now = new Date();
      let nowMin = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(now)) * 60 + now.getUTCMinutes();
      if (nowMin < settings.dayResetHour * 60) nowMin += 1440; // still "today" after midnight
      windowStart = Math.max(dayStart, Math.ceil(nowMin / 5) * 5);
    }
    const slots = date < todayKST(settings.dayResetHour) ? [] : freeSlots(busy, { dayStart: windowStart, dayEnd, minMinutes: 20 });
    free[date] = slots;
    days.push({ date, weekday: wd, blocks, allDay, timetableChanges, free: slots, freeMinutes: slots.reduce((sum, [s, e]) => sum + (e - s), 0) });
  }
  return { days, free, settings };
}

/** Days in the coming two weeks where the school timetable differs from my usual one. */
router.get('/schedule/changes', async (req, res) => {
  const from = todayKST();
  const { days } = await busyForRange(req.session.userId, from, addDays(from, 13), { external: false });
  res.json(days.filter((d) => d.timetableChanges.length).map((d) => ({ date: d.date, weekday: d.weekday, items: d.timetableChanges })));
});

router.get('/schedule/week', async (req, res) => {
  const from = isValidDate(req.query.from) ? String(req.query.from) : mondayOf(todayKST());
  const span = Math.min(14, Math.max(1, Number(req.query.days) || 7));
  const to = addDays(from, span - 1);
  const { days } = await busyForRange(req.session.userId, from, to, { external: req.query.external !== '0' });
  res.json({ from, to, days });
});

// Backward plans (마감일 역산) -------------------------------------------------------
router.get('/plans/templates', (_req, res) => {
  res.json(Object.entries(PLAN_TEMPLATES).map(([id, t]) => ({ id, label: t.label, steps: t.steps })));
});

router.get('/plans', async (req, res) => {
  res.json(
    await many(
      `SELECT p.*, count(t.id)::int AS task_count, count(t.id) FILTER (WHERE t.completed)::int AS done_count
       FROM plans p LEFT JOIN tasks t ON t.plan_id=p.id WHERE p.user_id=$1 GROUP BY p.id ORDER BY p.target_date`,
      [req.session.userId],
    ),
  );
});

const planSchema = z.object({
  title: zTitle(160, '계획 이름'),
  template: zText(40).default('custom'),
  target_date: zDate,
  assessment_id: zUuidOrNull.default(null),
  category: zText(40).default('계획'),
  steps: z
    .array(z.object({ title: zTitle(160, '단계 이름'), offset: zInt(-365, 60), minutes: zInt(5, 1440).default(60) }))
    .min(1, '단계를 하나 이상 넣어 주세요.')
    .max(30),
});

/** Preview without saving: returns resolved dates. */
router.post('/plans/preview', async (req, res) => {
  const b = parse(planSchema, req.body);
  res.json(resolvePlan(b.target_date, b.steps, todayKST()));
});

router.post('/plans', async (req, res) => {
  const b = parse(planSchema, req.body);
  const userId = req.session.userId;
  if (b.assessment_id && !(await one('SELECT 1 FROM assessments WHERE id=$1 AND user_id=$2', [b.assessment_id, userId]))) throw badRequest('연결할 평가를 찾을 수 없어요.');
  const resolved = resolvePlan(b.target_date, b.steps, todayKST());
  const plan = await tx(async (client) => {
    const p = await one(
      'INSERT INTO plans(id,user_id,title,template,target_date,assessment_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
      [uuid(), userId, b.title, b.template, b.target_date, b.assessment_id],
      client,
    );
    for (const step of resolved) {
      await exec(
        `INSERT INTO tasks(id,user_id,title,description,due_date,duration_minutes,category,priority,assessment_id,plan_id,kind,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'plan',now(),now())`,
        [uuid(), userId, step.title, `${b.title} · 목표일 ${b.target_date}${step.late ? ` (원래 ${step.ideal_date})` : ''}`, step.due_date, step.duration_minutes, b.category,
          step.late ? 'high' : 'normal', b.assessment_id, /** @type {any} */ (p).id],
        client,
      );
    }
    return p;
  });
  res.status(201).json({ plan, tasks: resolved });
});

router.delete('/plans/:id', async (req, res) => {
  if (!(await exec('DELETE FROM plans WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('계획을 찾을 수 없어요.');
  res.json({ ok: true });
});

export default router;
