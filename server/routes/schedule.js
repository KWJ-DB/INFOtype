// @ts-check
import { Router } from 'express';
import { buildSet, exec, many, one, tx } from '../db/pool.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { uuid } from '../lib/crypto.js';
import { addDays, dateRange, dayWindow, diffDays, isValidDate, mondayOf, todayKST, toMinutes, weekdayOf } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { externalEvents } from '../lib/external-calendar.js';
import { categoryOf, eventKey, matchesAssessment, sameSubject } from '../lib/classify.js';
import { comciganWeeks } from '../lib/comcigan.js';
import { classTimetableSafe } from '../lib/neis.js';
import { freeSlots, interval } from '../lib/scheduler.js';
import { parse, z, zColor, zDate, zInt, zText, zTime, zTimeOrNull, zTitle, zUuidOrNull } from '../lib/validate.js';
import { withDefaults } from './me.js';
import { academicEvents, isSaturdayOff } from './school.js';

const router = Router();

import { travelNow } from '../lib/route.js';
export const EVENT_CATEGORIES = ['학교', '학원', '집', '대회', '수업', '회의', '개인', '이동', '휴강', '보강', '기타'];

// Recurring weekly events (학원, 동아리, 고정 회의 …) ------------------------------
const recurringSchema = z
  .object({
    title: zTitle(180, '일정 이름'),
    category: z.enum(/** @type {[string, ...string[]]} */ (EVENT_CATEGORIES)).default('집'),
    weekday: zInt(0, 6),
    start_time: zTime,
    end_time: zTime,
    location: zText(180).default(''),
    color: zColor.default(''),
    valid_from: z.union([zDate, z.null()]).default(null),
    valid_until: z.union([zDate, z.null()]).default(null),
  })
  .refine((v) => v.start_time < v.end_time, '끝나는 시간이 시작 시간보다 늦어야 해요.')
  .refine((v) => !v.valid_from || !v.valid_until || v.valid_from <= v.valid_until, '적용 시작일이 끝나는 날보다 늦을 수 없어요.');

router.get('/recurring-events', async (req, res) => {
  res.json(await many('SELECT * FROM recurring_events WHERE user_id=$1 ORDER BY weekday, start_time', [req.session.userId]));
});
router.post('/recurring-events', async (req, res) => {
  const b = parse(recurringSchema, req.body);
  const duplicate = await one(`SELECT * FROM recurring_events WHERE user_id=$1 AND title=$2 AND category=$3 AND weekday=$4 AND start_time=$5 AND end_time=$6 AND location=$7 AND color=$8 AND valid_from IS NOT DISTINCT FROM $9::date AND valid_until IS NOT DISTINCT FROM $10::date LIMIT 1`, [req.session.userId, b.title, b.category, b.weekday, b.start_time, b.end_time, b.location, b.color, b.valid_from, b.valid_until]);
  if (duplicate) return res.json(duplicate);
  res.status(201).json(
    await one(
      `INSERT INTO recurring_events(id,user_id,title,category,weekday,start_time,end_time,location,color,valid_from,valid_until,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now(),now()) RETURNING *`,
      [uuid(), req.session.userId, b.title, b.category, b.weekday, b.start_time, b.end_time, b.location, b.color, b.valid_from, b.valid_until],
    ),
  );
});
router.patch('/recurring-events/:id', async (req, res) => {
  const old = await one('SELECT * FROM recurring_events WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!old) throw notFound('일정을 찾을 수 없어요.');
  const b = parse(recurringSchema, { ...old, ...req.body });
  res.json(
    await one(
      `UPDATE recurring_events SET title=$3,category=$4,weekday=$5,start_time=$6,end_time=$7,location=$8,color=$9,valid_from=$10,valid_until=$11,updated_at=now()
       WHERE id=$1 AND user_id=$2 RETURNING *`,
      [old.id, req.session.userId, b.title, b.category, b.weekday, b.start_time, b.end_time, b.location, b.color, b.valid_from, b.valid_until],
    ),
  );
});
// "From this date on it changes": the old entry ends the day before, and a new one with the new details starts on that date.
router.post('/recurring-events/:id/change-from', async (req, res) => {
  const old = await one('SELECT * FROM recurring_events WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!old) throw notFound('일정을 찾을 수 없어요.');
  const from = parse(z.object({ date: zDate }), req.body).date;
  const b = parse(recurringSchema, { ...old, ...req.body, valid_from: from, valid_until: old.valid_until ?? null });
  if (old.valid_from && from <= String(old.valid_from).slice(0, 10)) throw badRequest('바뀌는 날은 기존 일정이 시작한 날보다 뒤여야 해요.');
  const created = await tx(async (c) => {
    await c.query('UPDATE recurring_events SET valid_until=$3, updated_at=now() WHERE id=$1 AND user_id=$2', [old.id, req.session.userId, addDays(from, -1)]);
    return (
      await c.query(
        `INSERT INTO recurring_events(id,user_id,title,category,weekday,start_time,end_time,location,color,valid_from,valid_until,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now(),now()) RETURNING *`,
        [uuid(), req.session.userId, b.title, b.category, b.weekday, b.start_time, b.end_time, b.location, b.color, b.valid_from, b.valid_until],
      )
    ).rows[0];
  });
  res.status(201).json(created);
});
// One event on several weekdays (the same name grouped): save the whole set at once.
const groupSchema = z.object({
  ids: z.array(z.string().uuid()).max(14).default([]),
  title: zTitle(180, '일정 이름'),
  category: z.enum(/** @type {[string, ...string[]]} */ (EVENT_CATEGORIES)).default('집'),
  location: zText(180).default(''),
  color: zColor.default(''),
  days: z.array(z.object({ weekday: zInt(0, 6), start_time: zTime, end_time: zTime })).min(1, '요일을 하나 이상 골라 주세요.').max(7),
  valid_from: z.union([zDate, z.null()]).default(null),
  valid_until: z.union([zDate, z.null()]).default(null),
  from: z.union([zDate, z.null()]).default(null),
});
router.post('/recurring-events/group', async (req, res) => {
  const b = parse(groupSchema, req.body);
  const userId = req.session.userId;
  const days = [...new Map(b.days.map((d) => [d.weekday, d])).values()];
  if (days.some((d) => d.start_time >= d.end_time)) throw badRequest('끝나는 시간이 시작 시간보다 늦어야 해요.');
  if (b.valid_from && b.valid_until && b.valid_from > b.valid_until) throw badRequest('적용 시작일이 끝나는 날보다 늦을 수 없어요.');
  const out = await tx(async (c) => {
    const old = b.ids.length ? (await c.query('SELECT * FROM recurring_events WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, b.ids])).rows : [];
    const routines = old.length ? (await c.query('SELECT DISTINCT routine_id FROM academy_homework_links WHERE user_id=$1 AND academy_event_id = ANY($2::uuid[])', [userId, old.map((o) => o.id)])).rows.map((r) => r.routine_id) : [];
    const day = (/** @type {any} */ v) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
    /** @type {string[]} */
    const created = [];
    const insert = async (/** @type {any} */ d, /** @type {string | null} */ vf, /** @type {string | null} */ vu) => {
      const id = uuid();
      await c.query(`INSERT INTO recurring_events(id,user_id,title,category,weekday,start_time,end_time,location,color,valid_from,valid_until,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now(),now())`, [id, userId, b.title, b.category, d.weekday, d.start_time, d.end_time, b.location, b.color, vf, vu]);
      created.push(id);
    };
    const update = (/** @type {any} */ o, /** @type {any} */ d, /** @type {string | null} */ vf, /** @type {string | null} */ vu) => c.query(`UPDATE recurring_events SET title=$3,category=$4,weekday=$5,start_time=$6,end_time=$7,location=$8,color=$9,valid_from=$10,valid_until=$11,updated_at=now()
        WHERE id=$1 AND user_id=$2`, [o.id, userId, b.title, b.category, d.weekday, d.start_time, d.end_time, b.location, b.color, vf, vu]);
    if (!b.from) {
      for (const d of days) {
        const o = old.find((x) => x.weekday === d.weekday);
        if (o) await update(o, d, b.valid_from, b.valid_until); else await insert(d, b.valid_from, b.valid_until);
      }
      for (const o of old) if (!days.some((d) => d.weekday === o.weekday)) await c.query('DELETE FROM recurring_events WHERE id=$1 AND user_id=$2', [o.id, userId]);
    } else {
      // From that date on: what came before stays as it was.
      const from = b.from;
      const end = old.length ? day(old[0].valid_until) : b.valid_until;
      for (const o of old) {
        const d = days.find((x) => x.weekday === o.weekday);
        const startsLater = day(o.valid_from) && /** @type {string} */ (day(o.valid_from)) >= from;
        if (startsLater) { if (d) await update(o, d, day(o.valid_from), day(o.valid_until)); else await c.query('DELETE FROM recurring_events WHERE id=$1 AND user_id=$2', [o.id, userId]); continue; }
        await c.query('UPDATE recurring_events SET valid_until=$3, updated_at=now() WHERE id=$1 AND user_id=$2', [o.id, userId, addDays(from, -1)]);
        if (d) await insert(d, from, day(o.valid_until));
      }
      for (const d of days) if (!old.some((o) => o.weekday === d.weekday)) await insert(d, from, end);
    }
    if (b.category === '학원') for (const id of created) for (const r of routines) {
      await c.query('INSERT INTO academy_homework_links(user_id,academy_event_id,routine_id,updated_at) VALUES($1,$2,$3,now()) ON CONFLICT DO NOTHING', [userId, id, r]);
    }
    return created;
  });
  res.status(201).json({ ok: true, created: out });
});
router.delete('/recurring-events/:id', async (req, res) => {
  if (!(await exec('DELETE FROM recurring_events WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound();
  res.json({ ok: true });
});

// Timetable overrides: replace the lessons of a date (or only some periods) by a label, e.g. 기말고사 or 동아리.
const overrideSchema = z.object({
  date: zDate,
  periods: z.array(zInt(1, 12)).max(12).default([]),
  label: zTitle(40, '이름'),
});
router.get('/timetable-overrides', async (req, res) => {
  res.json(await many("SELECT id, date::text AS date, periods, label FROM timetable_overrides WHERE user_id=$1 AND date >= current_date - 30 ORDER BY date, label", [req.session.userId]));
});
router.post('/timetable-overrides', async (req, res) => {
  const b = parse(overrideSchema, req.body);
  res.status(201).json(await one('INSERT INTO timetable_overrides(id,user_id,date,periods,label) VALUES($1,$2,$3,$4,$5) RETURNING id, date::text AS date, periods, label', [uuid(), req.session.userId, b.date, b.periods.length ? b.periods : null, b.label]));
});
router.delete('/timetable-overrides/:id', async (req, res) => {
  if (!(await exec('DELETE FROM timetable_overrides WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound();
  res.json({ ok: true });
});

// One-off changes for a specific week (이번 주 변동사항) ---------------------------
const changeSchema = z
  .object({
    date: zDate,
    title: zTitle(180, '일정 이름'),
    category: z.enum(/** @type {[string, ...string[]]} */ (EVENT_CATEGORIES)).default('집'),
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
  const duplicate = await one(`SELECT * FROM weekly_schedule_entries WHERE user_id=$1 AND date=$2 AND title=$3 AND category=$4 AND start_time=$5 AND end_time=$6 AND location=$7 LIMIT 1`, [req.session.userId, b.date, b.title, b.category, b.start_time, b.end_time, b.location]);
  if (duplicate) return res.json(duplicate);
  const row = await one(
    `INSERT INTO weekly_schedule_entries(id,user_id,date,title,category,start_time,end_time,location,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,now(),now()) RETURNING *`,
    [uuid(), req.session.userId, b.date, b.title, b.category, b.start_time, b.end_time, b.location],
  );
  await (await import('../lib/routines.js')).ensureRoutineTasks(req.session.userId).catch(() => 0);
  // a plan with a time (친구랑 밥 …): tasks that were set on top of it move to free time
  if (b.start_time && b.end_time) {
    const { fixOverlaps } = await import('./tasks.js');
    await fixOverlaps(req.session.userId, b.date, b.date).catch(() => undefined);
  }
  res.status(201).json(row);
});
router.patch('/weekly-schedule/:id', async (req, res) => {
  const old = await one('SELECT * FROM weekly_schedule_entries WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!old) throw notFound('일정을 찾을 수 없어요.');
  const b = parse(changeSchema, { ...old, ...req.body });
  const row = await one(
    `UPDATE weekly_schedule_entries SET date=$3,title=$4,category=$5,start_time=$6,end_time=$7,location=$8,updated_at=now()
     WHERE id=$1 AND user_id=$2 RETURNING *`,
    [old.id, req.session.userId, b.date, b.title, b.category, b.start_time, b.end_time, b.location],
  );
  await (await import('../lib/routines.js')).ensureRoutineTasks(req.session.userId).catch(() => 0);
  res.json(row);
});
router.delete('/weekly-schedule/:id', async (req, res) => {
  if (!(await exec('DELETE FROM weekly_schedule_entries WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound();
  await (await import('../lib/routines.js')).ensureRoutineTasks(req.session.userId).catch(() => 0);
  res.json({ ok: true });
});

// Fixed weekly timetable (주간 고정 시간표) ----------------------------------------
const lessonSchema = z
  .object({
    weekday: zInt(0, 6),
    period: zInt(1, 12),
    week_pattern: z.enum(['every', 'A', 'B']).default('every'),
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
  res.json(await many('SELECT * FROM timetable WHERE user_id=$1 ORDER BY weekday, period, week_pattern', [req.session.userId]));
});
/** Upsert one cell (weekday + period). */
router.put('/timetable', async (req, res) => {
  const b = parse(lessonSchema, req.body);
  res.json(
    await one(
      `INSERT INTO timetable(id,user_id,weekday,period,subject,start_time,end_time,room,grade_level,class_name,color,week_pattern)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT(user_id,weekday,period,week_pattern) DO UPDATE SET subject=excluded.subject,start_time=excluded.start_time,end_time=excluded.end_time,
         room=excluded.room,grade_level=excluded.grade_level,class_name=excluded.class_name,color=excluded.color
       RETURNING *`,
      [uuid(), req.session.userId, b.weekday, b.period, b.subject, b.start_time, b.end_time, b.room, b.grade_level, b.class_name, b.color, b.week_pattern],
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
/** Names the school gives to activity periods whose real name (스포츠, 영화감상 …) only I know. */
const GENERIC_ACTIVITY = /^(동아리|창체|창의적\s*체험|자율활동|특별활동|스포츠클럽)/;

export const baseSubject = (/** @type {string} */ name) =>
  String(name || '').replace(/[\s()（）]/g, '').replace(/[A-Za-zⅠⅡⅢⅣⅤ0-9]+$/u, '') || String(name || '').trim();

/**
 * Everything that occupies time between `from` and `to`, plus free windows per day.
 * @param {string} userId
 * @param {string} from
 * @param {string} to
 * @param {{ external?: boolean }} [opts]
 */
/** The ticked periods of a weekday as minute ranges. */
export function managedFor(/** @type {any} */ managed, /** @type {number} */ wd) {
  const picks = (managed?.days?.[wd] ?? managed?.days?.[String(wd)] ?? []).map(Number);
  return picks.map((/** @type {number} */ n) => managed.times[n - 1]).filter(Boolean).map((/** @type {[string, string]} */ t) => interval(t[0], t[1]));
}
/**
 * 관리형 periods joined where only a short break (≤ 20 minutes) lies between them, so a long task can run through
 * the break; the breaks inside are returned too (a task that fits in one period does not straddle one).
 */
export function managedWindows(/** @type {any} */ managed, /** @type {number} */ wd) {
  const p = managedFor(managed, wd).sort((a, b) => a[0] - b[0]);
  /** @type {[number, number][]} */ const windows = [];
  /** @type {[number, number][]} */ const breaks = [];
  for (const [a, b] of p) {
    const last = windows[windows.length - 1];
    if (last && a - last[1] <= 20) { if (a > last[1]) breaks.push([last[1], a]); last[1] = Math.max(last[1], b); } else windows.push([a, b]);
  }
  return { windows, breaks };
}
/** Where two sets of ranges overlap. */
export function intersect(/** @type {[number, number][]} */ a, /** @type {[number, number][]} */ b) {
  /** @type {[number, number][]} */
  const out = [];
  for (const [s1, e1] of a) for (const [s2, e2] of b) { const s = Math.max(s1, s2), e = Math.min(e1, e2); if (e > s) out.push([s, e]); }
  return out.sort((x, y) => x[0] - y[0]);
}

/*
 * The week's timetable is asked for by many screens at once (오늘, 시간표, 플래너, 키오스크, 학부모): the same answer is
 * kept for a few seconds, and dropped as soon as anything of that student changes.
 */
const busyCache = new Map();
const BUSY_TTL = process.env.NODE_ENV === 'test' ? 0 : 15_000;
export function clearBusy(/** @type {string} */ userId) {
  for (const k of busyCache.keys()) if (k.startsWith(`${userId}|`)) busyCache.delete(k);
}
/** @param {string} userId @param {string} from @param {string} to @param {{ external?: boolean }} [opts] */
export function busyForRange(userId, from, to, opts = { external: true }) {
  const key = `${userId}|${from}|${to}|${opts.external !== false}`;
  const hit = busyCache.get(key);
  if (hit && Date.now() - hit.at < BUSY_TTL) return hit.p;
  const p = computeBusy(userId, from, to, opts);
  busyCache.set(key, { at: Date.now(), p });
  p.catch(() => busyCache.delete(key));
  if (busyCache.size > 500) for (const [k, v] of busyCache) if (Date.now() - v.at > BUSY_TTL) busyCache.delete(k);
  return p;
}

/** @param {string} userId @param {string} from @param {string} to @param {{ external?: boolean }} [opts] */
async function computeBusy(userId, from, to, opts = { external: true }) {
  const settings = withDefaults(userSettings(await getUser(userId)));
  const periodTimes = new Map(settings.periods.map((/** @type {any} */ p) => [p.period, p]));
  // Keep all independent reads in one parallel batch: the DB is remote, so serial round trips dominate latency.
  const [missedChecks, early, lessons, recurring, changes, tasks, external, neisLessons, sessions, comci, deadlines, copied, academic, overrides, classNames, adjustRows] = await Promise.all([
    // a task not done at its time keeps an X there, even after it moved on to another day
    many(`SELECT task_id, title, date::text AS date, start_time, end_time, note FROM task_checks
      WHERE user_id=$1 AND result='missed' AND start_time IS NOT NULL AND date BETWEEN $2::date AND $3::date`, [userId, from, to]).catch(() => /** @type {any[]} */ ([])),
    // 학원 let out early on some days: the class ends then
    many(`SELECT event_id, date::text AS date, to_char(ended_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS hm FROM academy_early WHERE user_id=$1 AND date BETWEEN $2::date AND $3::date`, [userId, from, to]).catch(() => /** @type {any[]} */ ([])),
    many('SELECT * FROM timetable WHERE user_id=$1', [userId]),
    many('SELECT * FROM recurring_events WHERE user_id=$1', [userId]),
    many('SELECT * FROM weekly_schedule_entries WHERE user_id=$1 AND date BETWEEN $2 AND $3', [userId, from, to]),
    many(`SELECT id,title,due_date,start_time,duration_minutes,completed,priority,category,all_day,material_id,vocab_book_id,material_range,material_page_from,material_page_to,completed_at
      FROM tasks WHERE user_id=$1 AND due_date BETWEEN $2 AND $3 AND NOT dropped
    UNION ALL
    SELECT id,title,planned_date AS due_date,start_time::text AS start_time,duration_minutes,(status='completed') AS completed,priority,task_kind AS category,all_day,
      NULL::uuid AS material_id,NULL::uuid AS vocab_book_id,''::text AS material_range,NULL::integer AS material_page_from,NULL::integer AS material_page_to,completed_at
      FROM task_items_v2 WHERE user_id=$1 AND origin<>'legacy' AND planned_date BETWEEN $2 AND $3 AND status NOT IN ('cancelled','skipped')
    ORDER BY start_time NULLS LAST`, [userId, from, to]),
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
    many(`SELECT id, kind, title, subject, deadline::text AS deadline, status FROM assessments WHERE user_id=$1 AND deadline BETWEEN $2 AND $3`, [userId, from, to]),
    opts.external === false ? Promise.resolve([]) : many('SELECT key FROM imported_events WHERE user_id=$1', [userId]),
    academicEvents(userId, from, to).catch(() => []),
    many('SELECT id, date::text AS date, periods, label FROM timetable_overrides WHERE user_id=$1 AND date BETWEEN $2 AND $3', [userId, from, to]),
    // The class timetable taken from the school's own timetable (컴시간), newest first.
    many("SELECT date::text AS date, period, subject FROM class_names WHERE user_id=$1 AND date BETWEEN $2::date - 200 AND $3 ORDER BY date DESC", [userId, from, to]).catch(() => []),
    // 점심·저녁·귀가 moved by hand for one day.
    many('SELECT date::text AS date, key, start_minute FROM day_adjustments WHERE user_id=$1 AND date BETWEEN $2 AND $3', [userId, from, to]).catch(() => []),
  ]);
  // books counted by 회차, not 쪽: their ranges say 회
  const roundBooks = new Set((await many("SELECT id FROM materials WHERE user_id=$1 AND progress_unit='round'", [userId]).catch(() => [])).map((r) => String(r.id)));
  /** @type {Map<string, number>} */
  const adjusted = new Map(adjustRows.map((/** @type {any} */ r) => /** @type {[string, number]} */ ([`${r.date}:${r.key}`, Number(r.start_minute)])));
  const copiedKeys = new Set(copied.map((/** @type {any} */ c) => c.key));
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

  const managedOn = Boolean(settings.managed?.on && settings.managed?.times?.length);
  const managedEnd = managedOn ? Math.max(...settings.managed.times.map((/** @type {[string, string]} */ t) => interval(t[0], t[1])[1])) : 0;
  /** @type {Record<string, [number, number][]>} */
  const free = {};
  /** @type {Record<string, [number, number][]>} */
  const breaks = {};
  const days = [];
  for (const date of dateRange(from, to)) {
    const wd = weekdayOf(date);
    const cycleOffset = Math.floor(diffDays(mondayOf(date), mondayOf(settings.timetableCycleStart || '2026-03-02')) / 7);
    const activeCycle = ((cycleOffset % 2) + 2) % 2 === 0 ? 'A' : 'B';
    /** @type {any[]} */
    const blocks = [];
    /** @type {any[]} */
    const allDay = [];
    const dayChanges = changes.filter((c) => c.date === date && !isSaturdayOff(c.title));
    /** @type {{ id: string, iv: [number, number] }[]} */
    const cancels = dayChanges
      .filter((c) => c.category === '휴강' && c.start_time && c.end_time)
      .map((c) => ({ id: c.id, iv: interval(c.start_time, c.end_time) }));

    // 컴시간알리미 is the timetable for the weeks it publishes (this week and next): it names my section
    // (영어A, 기가B …) and marks changed lessons. 나이스 fills the weeks 컴시간 does not have.
    const fromComci = Boolean(comci?.weeks.has(mondayOf(date)));
    const fromNeis = !fromComci && neisWeeks.has(mondayOf(date));
    // Schools whose 컴시간 names carry the section (국어A) need nothing more; where it is just "국어", the teacher tells the classes apart.
    /** @param {string} subject @param {string | undefined} teacher @param {string} room */
    const withTeacher = (subject, teacher, room) => (room || (!teacher || /[A-Za-zⅠⅡⅢ]$/.test(subject) ? room : `${teacher} 선생님`));
    const fixedCandidates = lessons
      .filter((x) => x.weekday === wd && (!x.week_pattern || x.week_pattern === 'every' || x.week_pattern === activeCycle))
      .sort((a, b) => Number(b.week_pattern === 'every') - Number(a.week_pattern === 'every'));
    const fixedDay = [...new Map(fixedCandidates.map((lesson) => [lesson.period, lesson])).values()];
    /** @type {any[]} */
    const timetableChanges = [];
    /** @type {any[]} */
    let dayLessons;
    if (fromComci) {
      // 컴시간 already names my section (영어A…) and marks the lessons changed this week.
      const day = comci?.days.get(date);
      dayLessons = (day?.lessons ?? []).map((n) => {
        const mine = GENERIC_ACTIVITY.test(n.subject) ? fixedDay.find((x) => x.period === n.period) : null;
        if (mine) return { id: `comci-${date}-${n.period}`, period: n.period, subject: mine.subject, start_time: mine.start_time, end_time: mine.end_time, room: mine.room, color: mine.color, grade_level: null, class_name: '', changed: false, was: '' };
        if (n.changed) timetableChanges.push({ period: n.period, type: n.was ? 'changed' : 'added', subject: n.subject, was: n.was });
        return { id: `comci-${date}-${n.period}`, period: n.period, subject: n.subject, start_time: null, end_time: null, room: withTeacher(n.subject, n.teacher, ''), color: '', grade_level: null, class_name: '', changed: n.changed, was: n.was };
      });
      for (const r of day?.removed ?? []) timetableChanges.push({ period: r.period, type: 'removed', subject: '', was: r.was });
    } else if (fromNeis) {
      const fromSchool = neisLessons?.get(date) ?? [];
      dayLessons = fromSchool.map((n) => {
        const fixed = /** @type {any} */ (fixedDay.find((x) => x.period === n.period));
        // Same subject as my fixed timetable (영어A vs 영어): keep my name, room and times.
        // The school (and 컴시간) call 스포츠클럽 etc. just "동아리" or "창체": when my own timetable names that period, my name stands.
        const generic = Boolean(fixed) && GENERIC_ACTIVITY.test(n.subject);
        const same = Boolean(fixed) && (generic || fixed.subject === n.subject || baseSubject(fixed.subject) === baseSubject(n.subject));
        // The school lists only the plain subject; my own section name (기가A, 영어B…) comes from my settings.
        const alias = settings.subjectAliases?.[n.subject];
        // 컴시간 only supplies the name (영어 → 영어A, 동아리 → 스포츠): a lesson 나이스 has as something else entirely (반별체험, 시험 …) keeps the 나이스 name.
        const comciLesson = comci?.days.get(date)?.lessons.find((c) => c.period === n.period && (GENERIC_ACTIVITY.test(n.subject) || sameSubject(n.subject, c.subject)));
        const comciName = comciLesson?.subject;
        const shown = generic ? fixed.subject : comciName || (same ? fixed.subject : alias || n.subject);
        let changed = false;
        if (fixedDay.length && fromSchool.length) {
          if (!fixed) { changed = true; timetableChanges.push({ period: n.period, type: 'added', subject: n.subject, was: '' }); }
          else if (!same && baseSubject(fixed.subject) !== baseSubject(shown)) { changed = true; timetableChanges.push({ period: n.period, type: 'changed', subject: n.subject, was: fixed.subject }); }
        }
        return {
          id: `neis-${date}-${n.period}`, period: n.period, subject: shown,
          start_time: same ? fixed.start_time : null, end_time: same ? fixed.end_time : null, room: withTeacher(shown, comciLesson?.teacher, same ? fixed.room || '' : ''),
          color: same ? fixed.color : '', grade_level: null, class_name: '', changed, was: changed && fixed ? fixed.subject : '',
        };
      });
      // 나이스 often leaves out activity periods (동아리, 체험 …) that 컴시간 has: on a day 나이스 has lessons for, those periods are filled in from 컴시간.
      if (fromSchool.length) {
        for (const c of comci?.days.get(date)?.lessons ?? []) {
          if (dayLessons.some((l) => l.period === c.period)) continue;
          const fixed = /** @type {any} */ (fixedDay.find((x) => x.period === c.period));
          dayLessons.push({ id: `comci-${date}-${c.period}`, period: c.period, subject: c.subject, start_time: fixed?.start_time ?? null, end_time: fixed?.end_time ?? null, room: withTeacher(c.subject, c.teacher, fixed?.room ?? ''), color: fixed?.color ?? '', grade_level: null, class_name: '', changed: false, was: '' });
        }
        dayLessons.sort((a, b) => a.period - b.period);
      }
      if (fixedDay.length && fromSchool.length) {
        for (const f of fixedDay) {
          if (!dayLessons.some((n) => n.period === f.period)) timetableChanges.push({ period: f.period, type: 'removed', subject: '', was: f.subject });
        }
      }
    } else {
      dayLessons = fixedDay.map((l) => ({ ...l, changed: false, was: '' }));
    }
    // The school's own timetable: the subject entered for this very date stands; on later weeks the latest entry for the
    // same weekday and period is used while the subject there is still the same one. Section letters (영어A) are left off.
    {
      const plain = (/** @type {string} */ x) => x.replace(/[A-Za-z]$/, '').replace(/실$/, '').trim();
      const exact = classNames.filter((/** @type {any} */ c) => c.date === date);
      for (const c of exact) {
        const l = dayLessons.find((x) => x.period === c.period);
        if (l) l.subject = plain(c.subject);
        else dayLessons.push({ id: `named-${date}-${c.period}`, period: c.period, subject: plain(c.subject), start_time: null, end_time: null, room: '', color: '', grade_level: null, class_name: '', changed: false, was: '' });
      }
      if (!exact.length) {
        for (const l of dayLessons) {
          const c = classNames.find((/** @type {any} */ x) => x.date < date && x.period === l.period && weekdayOf(x.date) === wd && (baseSubject(x.subject) === baseSubject(l.subject) || sameSubject(l.subject, x.subject)));
          if (c) l.subject = plain(c.subject);
        }
      }
      dayLessons.sort((a, b) => a.period - b.period);
    }
    // Days the timetable is replaced by a label (기말고사, 동아리 …): the lessons of those periods take the label, neighbours join into one block.
    const dayOverrides = overrides.filter((/** @type {any} */ o) => o.date === date);
    for (const o of dayOverrides) {
      const covered = (/** @type {number} */ period) => !o.periods?.length || o.periods.includes(period);
      for (const l of dayLessons) if (covered(l.period) && !l.overridden) { if (l.subject !== o.label) timetableChanges.push({ period: l.period, type: 'changed', subject: o.label, was: l.subject }); l.subject = o.label; l.overridden = o.periods?.length ? 'part' : 'all'; l.changed = false; l.was = ''; }
      for (const period of o.periods ?? []) if (!dayLessons.some((l) => l.period === period)) dayLessons.push({ id: `override-${date}-${period}`, period, subject: o.label, start_time: null, end_time: null, room: '', color: '', grade_level: null, class_name: '', changed: false, was: '', overridden: true });
    }
    if (dayOverrides.length) {
      dayLessons.sort((a, b) => a.period - b.period);
      for (let i = dayLessons.length - 1; i > 0; i--) {
        const a = dayLessons[i - 1];
        const b = dayLessons[i];
        if (a.overridden && b.overridden && a.subject === b.subject && (b.period === (a.lastPeriod ?? a.period) + 1 || (a.overridden === 'all' && b.overridden === 'all'))) {
          a.lastPeriod = b.lastPeriod ?? b.period;
          dayLessons.splice(i, 1);
        }
      }
      for (let i = timetableChanges.length - 1; i >= 0; i--) if (timetableChanges[i].type !== 'changed' && dayOverrides.some((o) => !o.periods?.length || o.periods.includes(timetableChanges[i].period))) timetableChanges.splice(i, 1);
    }
    timetableChanges.sort((a, b) => a.period - b.period);
    // 방학 (and other days the school is closed): no classes, no lunch, whatever timetable would otherwise fill the day
    const schoolOff = academic.some((/** @type {any} */ e) => e.date === date && ((/방학/.test(e.title) && !/방학식/.test(e.title)) || e.holiday));
    if (schoolOff) { dayLessons = []; timetableChanges.length = 0; }
    for (const l of dayLessons) {
      const p = periodTimes.get(l.period);
      const start = l.start_time || p?.start;
      const end = l.end_time || (l.lastPeriod ? periodTimes.get(l.lastPeriod)?.end : null) || p?.end;
      if (!start) continue;
      const [s, e] = interval(start, end, 45);
      const cancelEntry = cancels.find((c) => c.iv[0] < e && c.iv[1] > s);
      const cancelled = Boolean(cancelEntry);
      blocks.push({ kind: 'lesson', id: l.id, title: l.subject, start: s, end: e, period: l.period, week_pattern: l.week_pattern ?? 'every', room: l.room, color: l.color, cancelled, cancelEntryId: cancelEntry?.id, source: fromComci ? '컴시간' : fromNeis ? '나이스' : '', changed: l.changed, was: l.was });
    }
    // Lunch break between the morning and afternoon classes on school days; none on days without 5th/6th period.
    if (dayLessons.some((l) => l.period === 5 || l.period === 6) && wd >= 1 && wd <= 5 && settings.lunchStart && settings.lunchEnd) {
      const [ls, le] = interval(settings.lunchStart, settings.lunchEnd);
      // Moved by hand for this day (drag / 미루기): same length, new start.
      const movedLunch = adjusted.get(`${date}:lunch`);
      if (le > ls) blocks.push(movedLunch != null
        ? { kind: 'lunch', id: `lunch-${date}`, title: '점심시간', start: movedLunch, end: movedLunch + (le - ls), adjusted: true }
        : { kind: 'lunch', id: `lunch-${date}`, title: '점심시간', start: ls, end: le });
    }
    for (const x of sessions.filter((q) => q.date === date)) {
      const label = `${x.subject && !x.title.startsWith(x.subject) ? `${x.subject} ` : ''}${x.title} ${x.session_no}차시`;
      const bell = x.period ? periodTimes.get(x.period) : null;
      // A session held in a class period is shown on that lesson rather than on top of it.
      const lessonThen = x.period ? blocks.find((b) => b.kind === 'lesson' && b.period === x.period && !b.cancelled) : null;
      if (lessonThen) {
        lessonThen.note = label;
        lessonThen.assessmentId = x.assessment_id;
        lessonThen.sessionDone = x.done;
      } else if (bell) {
        const [s, e] = interval(bell.start, bell.end, 45);
        blocks.push({ kind: 'session', id: x.id, title: label, start: s, end: e, period: x.period, completed: x.done, assessmentId: x.assessment_id });
      } else {
        allDay.push({ kind: 'session', id: x.id, title: label, completed: x.done, assessmentId: x.assessment_id });
      }
    }
    for (const r of recurring.filter((x) => x.weekday === wd && (!x.valid_from || String(x.valid_from).slice(0, 10) <= date) && (!x.valid_until || String(x.valid_until).slice(0, 10) >= date))) {
      const [s, e0] = interval(r.start_time, r.end_time);
      const ended = early.find((x) => x.event_id === r.id && x.date === date);
      const e = ended ? Math.max(s, Math.min(e0, Number(ended.hm.slice(0, 2)) * 60 + Number(ended.hm.slice(3, 5)))) : e0;
      // A 휴강 entry at the same time cancels this one date only (e.g. 학원 closed that day).
      const cancelEntry = cancels.find((c) => c.iv[0] < e && c.iv[1] > s);
      // the same class saved twice (same name, same time): shown once
      if (blocks.some((b) => b.kind === 'recurring' && b.title === r.title && b.start === s)) continue;
      blocks.push({ kind: 'recurring', id: r.id, title: r.title, category: r.category, start: s, end: e, location: r.location, color: r.color, cancelled: Boolean(cancelEntry), cancelEntryId: cancelEntry?.id });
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
      // a change that is the very same as a class or another change already there (name and time): shown once
      if (blocks.some((b) => (b.kind === 'change' || b.kind === 'recurring') && !b.cancelled && b.title === c.title && b.start === s && b.end === e)) continue;
      blocks.push({ kind: 'change', id: c.id, title: c.title, category: c.category, start: s, end: e, location: c.location });
    }
    for (const t of tasks.filter((x) => x.due_date === date)) {
      if (!t.start_time || t.all_day) {
        allDay.push({ kind: 'task', id: t.id, title: String(t.title).replace(/\s*\((?:남은\s*\d+분|\d+\/\d+)\)\s*$/, ''), completed: t.completed, priority: t.priority, duration: t.duration_minutes, allDayTask: Boolean(t.all_day) });
        continue;
      }
      const [s, e] = late(interval(t.start_time, null, t.duration_minutes));
      const tt = String(t.title).replace(/\s*\((?:남은\s*\d+분|\d+\/\d+)\)\s*$/, '');
      // the same task twice at the same time (made twice by two homework rules): shown once (a done one wins)
      const twin = blocks.find((b) => b.kind === 'task' && b.title === tt && b.start === s);
      if (twin) { if (t.completed) twin.completed = true; continue; }
      // done before its time came (ticked off ahead): the kiosk leaves it out
      const doneEarly = Boolean(t.completed && t.completed_at && new Date(t.completed_at).getTime() < Date.parse(`${date}T00:00:00+09:00`) + s * 60_000);
      blocks.push({ kind: 'task', id: t.id, title: String(t.title).replace(/\s*\((?:남은\s*\d+분|\d+\/\d+)\)\s*$/, ''), category: t.category, start: s, end: e, completed: t.completed, doneEarly, priority: t.priority, material_id: t.material_id ?? null, vocab_book_id: t.vocab_book_id ?? null, range: t.material_range || (t.material_page_to != null ? (t.material_page_from != null && t.material_page_from !== t.material_page_to ? `${t.material_page_from}–${t.material_page_to}${roundBooks.has(String(t.material_id)) ? '회' : '쪽'}` : `${t.material_page_to}${roundBooks.has(String(t.material_id)) ? '회까지' : '쪽까지'}`) : null) });
    }
    // 수행평가·시험 due this day show once, from the tab; calendar copies of them are left out.
    const due = deadlines.filter((/** @type {any} */ a) => a.deadline === date);
    // 학사일정 (the school's academic calendar) is what the all-day row is for.
    // 방학 itself is not shown (방학식 is); each event says what it is: 국가시험 · 지필고사 · 수행평가 · 대회 · 학사일정
    for (const [i, e] of academic.filter((/** @type {any} */ e) => e.date === date && !(/방학/.test(e.title) && !/방학식/.test(e.title))).entries()) {
      const t = String(e.title);
      const category = /수능|모의고사|모의평가|학력평가/.test(t) ? '국가시험' : /고사|시험/.test(t) ? '지필고사' : /수행/.test(t) ? '수행평가' : /대회/.test(t) ? '대회' : '학사일정';
      allDay.push({ kind: 'academic', id: `${date}-${i}`, title: e.title, category, holiday: e.holiday });
    }
    const dupOfDue = (/** @type {string} */ title) => due.some((/** @type {any} */ a) => matchesAssessment(title, a));
    for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i].kind === 'change' && dupOfDue(blocks[i].title)) blocks.splice(i, 1);
    for (let i = allDay.length - 1; i >= 0; i--) if (allDay[i].kind === 'change' && dupOfDue(allDay[i].title)) allDay.splice(i, 1);
    const sameDay = new Set(changes.filter((/** @type {any} */ c) => String(c.date).slice(0, 10) === date || c.date === date).map((/** @type {any} */ c) => String(c.title).trim()));
    const next = addDays(date, 1);
    const isLate = (/** @type {any} */ e) => Boolean(lateCut && !e.allDay && e.time && toMinutes(e.time) < lateCut);
    // Calendar events just after midnight show in the night of the day before.
    for (const x of external.filter((e) => !isSaturdayOff(e.title) && ((e.date === date && !isLate(e)) || (e.date === next && isLate(e))))) {
      // Copied into the site already (it shows as the site's own entry), or a copy of a 수행평가·시험: skip.
      const xStart = x.allDay || x.dayIndex > 0 ? '' : x.time || '';
      if (copiedKeys.has(eventKey(x.date, String(x.title || '').trim() || '일정', xStart)) || (x.date === date && sameDay.has(String(x.title || '').trim())) || (x.date === date && dupOfDue(x.title))) continue;
      const category = categoryOf(x.title, x.source);
      if (x.allDay || !x.time) {
        allDay.push({ kind: 'external', id: x.uid, title: x.title, source: x.source, color: x.color, category, dayIndex: x.dayIndex, dayCount: x.dayCount });
        continue;
      }
      const [s0, e0] = interval(x.time, x.endTime || null, x.duration);
      const [s, e] = x.date === next ? [s0 + 1440, e0 + 1440] : [s0, e0];
      blocks.push({ kind: 'external', id: x.uid, title: x.title, start: s, end: e, source: x.source, color: x.color, category, dayIndex: x.dayIndex, dayCount: x.dayCount });
    }
    for (const c of missedChecks.filter((/** @type {any} */ c) => c.date === date)) {
      const [ms, me] = interval(c.start_time, c.end_time || null, 30);
      const s = ms < Number(settings.dayResetHour ?? 4) * 60 ? ms + 1440 : ms;
      const e = me <= ms ? me + 1440 : me + (s - ms);
      if (blocks.some((b) => b.kind === 'task' && b.id === c.task_id && b.start === s)) continue;
      blocks.push({ kind: 'missed', id: `x-${c.task_id}-${c.start_time}`, taskId: c.task_id, title: c.title, start: s, end: e, note: c.note || '' });
    }

    blocks.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
    // 15 minutes are kept clear around everything for getting from one place to the next.
    const buffer = Number.isFinite(Number(settings.travelBufferMinutes)) ? Number(settings.travelBufferMinutes) : 15;
    const pad = (/** @type {[number, number]} */ [a, b], by = buffer) => /** @type {[number, number]} */ ([a - by, b + by]);
    // 학원 and other plans keep the travel time (15분) around them; between tasks at the 독서실 a 5-minute rest is enough
    // the way to and from a 학원 (or any plan with a place) and from school: by the map once it is known
    const schoolWay = travelNow(String(settings.schoolName || ''));
    const wayOf = (/** @type {any} */ b) => {
      if (b.kind === 'task') return 5;
      if (b.kind === 'lesson') return schoolWay ?? buffer;
      if (b.category === '학원' || b.location) return travelNow(String(b.location || b.title)) ?? buffer;
      return buffer;
    };
    const taken = blocks.filter((b) => !b.cancelled && b.start != null && !(b.kind === 'task' && b.completed)).map((b) => pad([b.start, b.end + (b.kind === 'lesson' ? 10 : 0)], wayOf(b))); // after school: 종례 and getting out first
    // Dinner: 30 minutes in the evening, at the first time from 17:30 that is clear of everything (with travel time).
    // Meals: 30 minutes each, at the first clear time in their window. Weekends get lunch too (school has its own).
    if (settings.autoDinner !== false) {
      const meals = /** @type {[string, string, number, number][]} */ ([['dinner', '저녁', 17 * 60 + 30, 22 * 60 + 30]]);
      const hasSchool = blocks.some((b) => b.kind === 'lesson' && !b.cancelled);
      if (wd === 0 || wd === 6 || (managedOn && !hasSchool)) meals.unshift(['lunch', '점심', 12 * 60, 14 * 60 + 30]);
      for (const [key, title, from0, until] of meals) {
        const moved = adjusted.get(`${date}:${key}`);
        if (moved != null) {
          blocks.push({ kind: 'meal', id: `${key}-${date}`, title, category: '집', start: moved, end: moved + 30, adjusted: true });
          taken.push(pad([moved, moved + 30]));
          continue;
        }
        // A plan that already is a meal (외식, 점심 약속 …) in that window counts as the meal.
        if (blocks.some((b) => b.start != null && b.start < until && b.end > from0 && /외식|식사|밥|점심|저녁|브런치|회식/.test(String(b.title || '')))) continue;
        const len = 30;
        if (managedOn) {
          // 관리형: meals only in the timetable's lunch or dinner break; when that is taken, right after a 학원 class
          // (when it ends, or between two)
          const times = /** @type {[string, string][]} */ (settings.managed.times).map((t) => interval(t[0], t[1])).sort((a, b) => a[0] - b[0]);
          const gaps = times.slice(1).map((t, i) => /** @type {[number, number]} */ ([times[i][1], t[0]])).filter(([a, b]) => b - a >= 30);
          const gap = gaps.find(([a]) => (key === 'lunch' ? a >= 11 * 60 && a <= 14 * 60 + 30 : a >= 16 * 60 + 30 && a <= 20 * 60 + 30));
          const raw = blocks.filter((b) => b.start != null && b.end != null && !b.cancelled && b.kind !== 'meal' && b.kind !== 'trip');
          let at = null;
          if (gap) for (let t = gap[0]; t + len <= gap[1]; t += 5) if (!raw.some((b) => t < b.end && t + len > b.start)) { at = t; break; }
          if (at == null) {
            const academy = raw.filter((b) => b.kind !== 'task' && b.kind !== 'lesson' && (b.category === '학원' || /학원|샘|쌤|선생님|과외|특강|클리닉/.test(String(b.title || '')))).sort((a, b) => a.end - b.end);
            for (const a of academy) {
              const t = a.end;
              if (t < from0 - 60 || t + len > until + 60) continue;
              if (!raw.some((b) => t < b.end && t + len > b.start)) { at = t; break; }
            }
          }
          // a timetable with no meal break (그린램프 개별 시간표): the first 교시 in the window that is not checked
          if (at == null) {
            const ticked = new Set((settings.managed.days?.[wd] ?? settings.managed.days?.[String(wd)] ?? []).map(Number));
            const sorted = /** @type {[string, string][]} */ (settings.managed.times).map((t, i) => ({ i: i + 1, s: interval(t[0], t[1])[0] }));
            // every 교시 checked: then the first free 교시 in the window is the meal's
            for (const skipTicked of [true, false]) {
              for (const p of sorted) {
                if ((skipTicked && ticked.has(p.i)) || p.s < from0 || p.s + len > until) continue;
                if (!taken.some(([a, b]) => p.s < b && p.s + len > a)) { at = p.s; break; }
              }
              if (at != null) break;
            }
          }
          if (at != null) {
            blocks.push({ kind: 'meal', id: `${key}-${date}`, title, category: '집', start: at, end: at + len });
            taken.push([at, at + len]);
          }
          continue;
        }
        for (let t = from0; t + len <= until; t += 5) {
          if (!taken.some(([a, b]) => t < b && t + len > a)) {
            blocks.push({ kind: 'meal', id: `${key}-${date}`, title, category: '집', start: t, end: t + len });
            taken.push(pad([t, t + len]));
            break;
          }
        }
      }
      blocks.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
    }
    // Going home at night (독서실 → 집): a fixed trip at the set time, nothing is planned after it leaves.
    if (settings.homeTripAt && Number(settings.homeTripMinutes) > 0) {
      const movedHome = adjusted.get(`${date}:home`);
      const [s0, e0] = movedHome != null ? [movedHome, movedHome + Number(settings.homeTripMinutes)] : late(interval(settings.homeTripAt, null, Number(settings.homeTripMinutes)));
      if (s0 >= dayStart && s0 < dayEnd) {
        blocks.push({ kind: 'trip', id: `home-${date}`, title: '귀가', category: '이동', start: s0, end: e0 });
        taken.push(pad([s0, Math.max(e0, dayEnd)]));
        blocks.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
      }
    }
    const busy = taken;
    const today = todayKST(settings.dayResetHour);
    let windowStart = dayStart;
    if (date === today) {
      const now = new Date();
      let nowMin = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(now)) * 60 + now.getUTCMinutes();
      if (nowMin < settings.dayResetHour * 60) nowMin += 1440; // still "today" after midnight
      windowStart = Math.max(dayStart, Math.ceil(nowMin / 5) * 5);
    }
    let slots = date < todayKST(settings.dayResetHour) ? [] : freeSlots(busy, { dayStart: windowStart, dayEnd: managedOn ? Math.max(dayEnd, managedEnd) : dayEnd, minMinutes: 20 });
    // 관리형: study time is only the periods ticked for this weekday (school lessons still win on school days)
    if (managedOn) {
      const mw = managedWindows(settings.managed, wd);
      // a stretch with nothing before starts on the hour; after a 학원 the 15-minute way puts it at :15
      // (조용히 입실 until 10:20 / 16:20 makes that allowed)
      const study = mw.windows;
      slots = intersect(slots, study).filter(([a, b]) => b - a >= 20);
      breaks[date] = mw.breaks;
    }
    free[date] = slots;
    days.push({ date, weekday: wd, blocks, allDay, timetableChanges, overrides: dayOverrides.map((/** @type {any} */ o) => ({ label: o.label, periods: o.periods })), free: slots, freeMinutes: slots.reduce((sum, [s, e]) => sum + (e - s), 0) });
  }
  return { days, free, settings, breaks };
}

/**
 * Class periods of one day that are free, for choosing where to move a 보강 (make-up class).
 * A period is free when nothing busy overlaps its bell time; past periods of today are skipped.
 */
router.get('/schedule/free-periods', async (req, res) => {
  if (!isValidDate(req.query.date)) throw badRequest('날짜를 확인해 주세요.');
  const date = String(req.query.date);
  const { days, settings } = await busyForRange(req.session.userId, date, date, { external: true });
  const busy = (days[0]?.blocks ?? [])
    .filter((/** @type {any} */ b) => !b.cancelled && b.start != null && !(b.kind === 'task' && b.completed))
    .map((/** @type {any} */ b) => /** @type {[number, number]} */ ([b.start, b.end]));
  const now = new Date();
  const nowMin = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(now)) * 60 + now.getUTCMinutes();
  const isToday = date === todayKST(settings.dayResetHour);
  const out = [];
  for (const p of settings.periods) {
    if (!p.start || !p.end) continue;
    const [s, e] = interval(p.start, p.end, 45);
    if (isToday && e <= nowMin) continue;
    if (busy.some(([bs, be]) => bs < e && be > s)) continue;
    out.push({ period: p.period, start_time: p.start, end_time: p.end });
  }
  res.json(out);
});

/** Days in the coming two weeks where the school timetable differs from my usual one. */
/** Move 점심 / 저녁 / 귀가 on one day (drag or 미루기). `start: null` puts it back to the automatic time. */
router.put('/day-adjust', async (req, res) => {
  const b = parse(z.object({ date: zDate, key: z.enum(['lunch', 'dinner', 'home']), start: z.number().int().min(0).max(2880).nullable() }), req.body);
  if (b.start == null) await exec('DELETE FROM day_adjustments WHERE user_id=$1 AND date=$2 AND key=$3', [req.session.userId, b.date, b.key]);
  else {
    await exec(
      `INSERT INTO day_adjustments(user_id, date, key, start_minute) VALUES($1,$2,$3,$4)
       ON CONFLICT (user_id, date, key) DO UPDATE SET start_minute=EXCLUDED.start_minute`,
      [req.session.userId, b.date, b.key, b.start],
    );
  }
  res.json({ ok: true });
});

router.get('/schedule/changes', async (req, res) => {
  const from = todayKST();
  const { days } = await busyForRange(req.session.userId, from, addDays(from, 13), { external: false });
  // Based on NEIS: an exam day (기말고사 …) is listed by the school event itself; other days list only lessons whose subject changed.
  // Periods that simply have no class are never listed.
  const EXAM = /고사|시험|평가/;
  const itemsOf = (/** @type {any} */ d) => {
    const exams = [...d.allDay.filter((/** @type {any} */ x) => x.kind === 'academic' && !x.holiday && EXAM.test(x.title)), ...d.overrides.filter((/** @type {any} */ x) => EXAM.test(x.label))];
    if (exams.length) return exams.map((/** @type {any} */ x) => ({ period: 0, type: 'event', subject: x.title ?? x.label, was: '' }));
    return d.timetableChanges.filter((/** @type {any} */ c) => c.type === 'changed');
  };
  res.json(days.map((d) => ({ date: d.date, weekday: d.weekday, items: itemsOf(d) })).filter((d) => d.items.length));
});

router.get('/schedule/week', async (req, res) => {
  const from = isValidDate(req.query.from) ? String(req.query.from) : mondayOf(todayKST());
  const span = Math.min(42, Math.max(1, Number(req.query.days) || 7));
  const to = addDays(from, span - 1);
  const userId = req.session.userId;
  const [{ days }, unassignedTasks] = await Promise.all([
    busyForRange(userId, from, to, { external: req.query.external !== '0' }),
    many(`SELECT id,title,duration_minutes,task_kind,deadline FROM task_items_v2
      WHERE user_id=$1 AND origin<>'legacy' AND planned_date IS NULL AND start_time IS NULL
        AND status IN ('todo','in_progress') ORDER BY priority DESC,created_at`, [userId]).catch(() => []),
  ]);
  res.json({ from, to, days, unassignedTasks });
});

export default router;
