// @ts-check
/**
 * 관리형 공부: every planned time is checked.
 *  - when a task's time starts, the student gets a notice;
 *  - when its time is over, it either was done then (ticked off, or a sitting for it covered at least half the time)
 *    or it gets an X that stays on record, and both the student and the parents hear of it;
 *  - a task is that day's: what is left when the day ends gets an X for that day and moves to the next day's free
 *    time (the 관리형 periods), never quietly.
 */
import { exec, many, one } from '../db/pool.js';
import { uuid } from './crypto.js';
import { addDays, todayKST } from './dates.js';
import { getUser, userSettings } from './accounts.js';
import { notify } from './push.js';
import { logger } from './logger.js';

/** Minutes after a planned time ends before it is judged (a sitting may be saved a little late). */
export const GRACE = 10;

const hm = (/** @type {number} */ m) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const minutesOf = (/** @type {string} */ t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

/** When a task's planned time starts and ends, as instants (a time before the day's rollover belongs to that night). */
export function slotOf(/** @type {any} */ t, /** @type {number} */ resetHour) {
  let s = minutesOf(t.start_time);
  if (s < resetHour * 60) s += 1440;
  const start = new Date(`${t.due_date}T00:00:00+09:00`).getTime() + s * 60_000;
  const minutes = Math.max(5, Number(t.duration_minutes) || 30);
  return { start, end: start + minutes * 60_000, startHm: hm(s), endHm: hm(s + minutes) };
}

async function record(/** @type {string} */ userId, /** @type {any} */ t, /** @type {string} */ date, /** @type {string | null} */ startHm, /** @type {string | null} */ endHm, /** @type {string} */ result, note = '') {
  const row = await one(`INSERT INTO task_checks(id, user_id, task_id, title, date, start_time, end_time, result, note)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`, [uuid(), userId, t.id, t.title, date, startHm, endHm, result, note]);
  return Boolean(row);
}

/** Judge every planned time that is over and not judged yet. */
export async function checkSlots(/** @type {string} */ userId, now = Date.now()) {
  const settings = userSettings(await getUser(userId));
  const reset = Number(settings.dayResetHour ?? 4);
  const today = todayKST(reset);
  const tasks = await many(`SELECT t.id, t.title, t.due_date::text AS due_date, t.start_time, t.duration_minutes, t.completed, t.updated_at, t.vocab_book_id
    FROM tasks t WHERE t.user_id=$1 AND t.start_time IS NOT NULL AND NOT t.all_day AND NOT t.dropped AND t.due_date BETWEEN $2::date AND $3::date
      AND NOT EXISTS (SELECT 1 FROM task_checks c WHERE c.task_id=t.id AND c.date=t.due_date AND c.start_time IS NOT DISTINCT FROM t.start_time AND c.result IN ('done','missed'))`,
  [userId, addDays(today, -1), today]);
  let missed = 0;
  /** @type {{ id: string, to: string }[]} moved on to the next day: placed there once, now */
  const movedOn = [];
  for (const t of tasks) {
    const s = slotOf(t, reset);
    if (now < s.end + GRACE * 60_000) continue;
    let done = Boolean(t.completed);
    let worked = 0;
    if (!done) {
      // a sitting for this task (or one not tied to any task, e.g. a book scanned on the kiosk) during its time, at least half of it
      const cover = await one(`SELECT COALESCE(sum(EXTRACT(EPOCH FROM (LEAST(ended_at, $3::timestamptz) - GREATEST(started_at, $2::timestamptz))) / 60), 0)::int AS m
        FROM study_sessions WHERE user_id=$1 AND (task_id=$4 OR task_id IS NULL) AND ended_at > $2::timestamptz AND started_at < $3::timestamptz`,
      [userId, new Date(s.start), new Date(s.end), t.id]);
      worked = Number(cover?.m ?? 0);
      done = worked * 2 >= Number(t.duration_minutes);
    }
    const fresh = await record(userId, t, t.due_date, t.start_time, s.endHm, done ? 'done' : 'missed');
    if (fresh && !done) {
      missed++;
      // worked on but not finished in its time: the next ones get a little more time
      if (worked > 0) { const { learnPace } = await import('./pace.js'); await learnPace(userId, t.id, 'over', worked); }
      await notify(userId, 'parents', { title: `X ${t.title}`, body: `${s.startHm}–${s.endHm}에 하지 않았어요.`, tag: `miss-${t.id}` });
      await notify(userId, 'student', { title: `X ${t.title}`, body: `${s.startHm}–${s.endHm} · 못 한 사유를 적어 주세요.`, tag: `miss-${t.id}`, url: '/kiosk' });
      // the X stays at that time; the task itself goes on to the next day's free time (단어 is caught up by its own pace)
      if (!t.vocab_book_id) {
        await record(userId, t, t.due_date, t.start_time, s.endHm, 'moved', '다음 날로');
        const to = addDays(t.due_date > today ? t.due_date : today, 1);
        await exec(`UPDATE tasks SET due_date=$2, start_time=NULL, notified_at=NULL, updated_at=now() WHERE id=$1 AND NOT completed`, [t.id, to]);
        movedOn.push({ id: t.id, to });
      }
    }
  }
  if (movedOn.length) {
    const { autoPlaceTasks } = await import('../routes/tasks.js');
    // on the day it moved to, not earlier
    for (const day of [...new Set(movedOn.map((m) => m.to))]) {
      await autoPlaceTasks(userId, { from: day, to: day, ids: movedOn.filter((m) => m.to === day).map((m) => m.id), fromToday: true }).catch((e) => logger.warn({ userId, err: e.message }, 'moved task placing failed'));
    }
  }
  // done after its time was missed: kept as late, the X stays
  const late = await many(`SELECT t.id, t.title, c.date::text AS date, c.start_time, c.end_time FROM tasks t JOIN task_checks c ON c.task_id=t.id AND c.result='missed'
    WHERE t.user_id=$1 AND t.completed AND NOT EXISTS (SELECT 1 FROM task_checks x WHERE x.task_id=t.id AND x.result='late')`, [userId]);
  for (const t of late) {
    if (await record(userId, t, t.date, t.start_time, t.end_time, 'late', '시간이 지나고 끝냄')) {
      await notify(userId, 'parents', { title: `늦게 끝냄: ${t.title}`, body: `${t.start_time ?? ''} 계획이었어요.`, tag: `late-${t.id}` });
    }
  }
  return missed;
}

/** The student hears when a task's time starts. */
export async function noticeStarts(/** @type {string} */ userId, now = Date.now()) {
  const settings = userSettings(await getUser(userId));
  const reset = Number(settings.dayResetHour ?? 4);
  const today = todayKST(reset);
  const tasks = await many(`SELECT id, title, due_date::text AS due_date, start_time, duration_minutes FROM tasks
    WHERE user_id=$1 AND start_time IS NOT NULL AND NOT all_day AND NOT completed AND NOT dropped AND notified_at IS NULL AND due_date BETWEEN $2::date AND $3::date`,
  [userId, addDays(today, -1), today]);
  for (const t of tasks) {
    const s = slotOf(t, reset);
    if (now < s.start - 60_000 || now > s.end) continue;
    await exec('UPDATE tasks SET notified_at=now() WHERE id=$1', [t.id]);
    await notify(userId, 'student', { title: t.title, body: `지금 할 시간이에요 · ${s.startHm}–${s.endHm}`, tag: `start-${t.id}`, url: '/planner' });
  }
}

/**
 * The day is over: what is still open from an earlier day gets an X for that day and moves to today's free time.
 * 단어 homework is left to its own folding (one task with the time added).
 */
export async function rollOver(/** @type {string} */ userId) {
  const settings = userSettings(await getUser(userId));
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  const reset = Number(settings.dayResetHour ?? 4);
  const dayStart = Date.parse(`${today}T00:00:00+09:00`) + reset * 3600e3;
  const all = await many(`SELECT id, title, due_date::text AS due_date, start_time, duration_minutes, vocab_book_id, created_at FROM tasks
    WHERE user_id=$1 AND NOT completed AND NOT dropped AND due_date < $2::date AND due_date >= $2::date - 14
      AND title NOT LIKE '% 숙제 없음' ORDER BY due_date, start_time NULLS LAST`, [userId, today]);
  // added today with an earlier date (homework entered after its class): not left undone that day, just today's
  const fresh = all.filter((t) => new Date(t.created_at).getTime() >= dayStart && !t.vocab_book_id);
  if (fresh.length) {
    const ids = fresh.map((t) => t.id);
    await exec(`UPDATE tasks SET due_date=$2, start_time=NULL, notified_at=NULL, updated_at=now() WHERE id = ANY($1::uuid[])`, [ids, today]);
    const { autoPlaceTasks } = await import('../routes/tasks.js');
    await autoPlaceTasks(userId, { from: today, to: today, ids, fromToday: true }).catch((e) => logger.warn({ userId, err: e.message }, 'placing new past-dated tasks failed'));
  }
  const left = all.filter((t) => !fresh.includes(t));
  if (!left.length) return 0;
  /** @type {string[]} */
  const moved = [];
  for (const t of left) {
    const had = await one(`SELECT 1 FROM task_checks WHERE task_id=$1 AND date=$2 AND result='missed'`, [t.id, t.due_date]);
    if (!had) await record(userId, t, t.due_date, t.start_time, null, 'missed', '그날 끝내지 못함');
    if (t.vocab_book_id) continue;
    await record(userId, t, t.due_date, null, null, 'moved', `${today}로 옮김`);
    await exec('UPDATE tasks SET due_date=$2, start_time=NULL, notified_at=NULL, updated_at=now() WHERE id=$1', [t.id, today]);
    moved.push(t.id);
  }
  if (moved.length) {
    const { autoPlaceTasks } = await import('../routes/tasks.js');
    await autoPlaceTasks(userId, { from: today, to: today, ids: moved, fromToday: true }).catch((e) => logger.warn({ userId, err: e.message }, 'roll over placing failed'));
    await notify(userId, 'student', { title: `못 끝낸 할 일 ${moved.length}개`, body: `${left.filter((t) => moved.includes(t.id)).map((t) => t.title).slice(0, 4).join(', ')} · 오늘 빈 시간으로 옮겼어요.`, tag: `roll-${today}`, url: '/planner' });
  }
  return moved.length;
}

/** One pass for one student (the job runs it every few minutes). */
export async function watchUser(/** @type {string} */ userId, now = Date.now()) {
  // Expensive recurring-task generation runs in the background, never in the task-list request.
  const { ensureRoutineTasks } = await import('./routines.js');
  await ensureRoutineTasks(userId).catch((e) => logger.warn({ userId, err: e.message }, 'routine generation failed'));
  const { ensureMaterialTasks, linkExistingTasks } = await import('../routes/materials.js');
  // Link manually created tasks to their books before generating daily material placeholders.
  // This preserves the old GET behavior while keeping the interactive read path side-effect-free.
  await ensureMaterialTasks(userId).catch((e) => logger.warn({ userId, err: e.message }, 'material task generation failed'));
  // Link manual tasks and drop any daily-share placeholder created for the same book/day.
  await linkExistingTasks(userId).catch((e) => logger.warn({ userId, err: e.message }, 'existing task material linking failed'));
  // Keep legacy placeholder cleanup off the interactive GET /api/tasks read path.
  await exec(`UPDATE tasks bare SET dropped=true, updated_at=now()
    WHERE bare.user_id=$1 AND bare.routine_id IS NOT NULL AND bare.material_id IS NOT NULL
      AND bare.material_page_to IS NULL AND NOT bare.completed AND NOT bare.dropped
      AND EXISTS (
        SELECT 1 FROM tasks filled
         WHERE filled.user_id=bare.user_id AND filled.routine_id=bare.routine_id
           AND filled.material_id=bare.material_id AND filled.material_page_to IS NOT NULL
           AND filled.due_date >= bare.due_date AND NOT filled.dropped
           AND left(filled.title, length(bare.title)) = bare.title
      )`, [userId]).catch((e) => logger.warn({ userId, err: e.message }, 'placeholder cleanup failed'));
  const { endDueSittings, keepHeld } = await import('../routes/kiosk.js');
  await endDueSittings(userId, now);
  await keepHeld(userId).catch(() => undefined);
  await rollOver(userId);
  await noticeStarts(userId, now);
  const { clearBusy } = await import('../routes/schedule.js');
  clearBusy(userId);
  await checkSlots(userId, now);
  // nothing is laid out again by itself: only tasks still without a time (new ones, ones moved on) get one, the rest stays
  // where it is (다시 배정 lays out everything)
  {
    const st = userSettings(await getUser(userId));
    const today = todayKST(Number(st.dayResetHour ?? 4));
    const fresh = st.managed?.on === false ? [] : await many(`SELECT id FROM tasks WHERE user_id=$1 AND NOT completed AND NOT dropped AND NOT all_day AND start_time IS NULL AND due_date BETWEEN $2::date AND $2::date + 6`, [userId, today]);
    if (fresh.length) {
      const { autoPlaceTasks } = await import('../routes/tasks.js');
      await autoPlaceTasks(userId, { from: today, to: addDays(today, 6), ids: fresh.map((r) => String(r.id)), fromToday: true }).catch((e) => logger.warn({ userId, err: e.message }, 'new task placing failed'));
    }
  }
  clearBusy(userId);
  const { checkManaged, dailyReport } = await import('./managed.js');
  await checkManaged(userId, now);
  await dailyReport(userId, now);
}
