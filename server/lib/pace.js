// @ts-check
import { exec, many, one } from '../db/pool.js';
import { uuid } from './crypto.js';
import { logger } from './logger.js';

const round5 = (/** @type {number} */ n) => Math.round(n / 5) * 5;

/**
 * 반복 숙제 time, set by itself: a homework done in less time than planned gets a little less next time, one that ran
 * over (worked on but not finished in its time) a little more. Small steps, so one odd day does not swing it.
 * The coming copies and the routine itself are changed; each change is kept (shown in the day's report).
 * @param {string} userId @param {string} taskId @param {'done' | 'over'} kind @param {number} [worked] minutes worked in its time (for 'over')
 */
export async function learnPace(userId, taskId, kind, worked = 0) {
  try {
    const t = await one(`SELECT id, title, routine_id, routine_item, material_id, duration_minutes, due_date::text AS due_date FROM tasks WHERE id=$1 AND user_id=$2`, [taskId, userId]);
    if (!t?.routine_id) return null;
    const planned = Number(t.duration_minutes) || 0;
    if (planned <= 0) return null;
    let next = planned;
    if (kind === 'done') {
      const a = await one(`SELECT COALESCE(sum(minutes), 0)::int AS m FROM study_sessions WHERE user_id=$1 AND task_id=$2`, [userId, taskId]);
      const actual = Number(a?.m ?? 0);
      if (actual <= 0 || Math.abs(actual - planned) < 5) return null;
      next = planned + Math.max(-15, Math.min(15, (actual - planned) * 0.3));
    } else {
      if (worked <= 0) return null; // not started at all: not a matter of time
      next = planned + Math.min(15, Math.max(5, planned * 0.1));
    }
    next = Math.max(10, Math.min(240, round5(next)));
    if (next === planned) return null;
    // the coming copies of the same homework: untimed ones take the new length; a timed one only when it still fits
    // where it is (nothing is moved by itself: the rest waits for 다시 배정)
    const copies = await many(`SELECT id, due_date::text AS due_date, start_time FROM tasks WHERE user_id=$1 AND routine_id=$2 AND routine_item IS NOT DISTINCT FROM $3
        AND material_id IS NOT DISTINCT FROM $4::uuid AND NOT completed AND due_date > $5::date`, [userId, t.routine_id, t.routine_item, t.material_id, t.due_date]);
    const { fitsAt } = await import('../routes/tasks.js');
    for (const c of copies) {
      if (c.start_time && next > planned && !(await fitsAt(userId, /** @type {any} */ (c), next).catch(() => false))) continue;
      await exec('UPDATE tasks SET duration_minutes=$2, updated_at=now() WHERE id=$1', [c.id, next]);
    }
    // and the routine, so the next ones are made with it
    const r = await one(`SELECT items, book_minutes, duration_minutes FROM task_routines WHERE id=$1 AND user_id=$2`, [t.routine_id, userId]);
    if (r) {
      if (t.routine_item && Array.isArray(r.items)) {
        const items = r.items.map((/** @type {any} */ it) => (it.id === t.routine_item ? { ...it, minutes: next } : it));
        await exec(`UPDATE task_routines SET items=$3 WHERE id=$1 AND user_id=$2`, [t.routine_id, userId, JSON.stringify(items)]);
      } else if (t.material_id && r.book_minutes && r.book_minutes[t.material_id] != null) {
        await exec(`UPDATE task_routines SET book_minutes = book_minutes || jsonb_build_object($3::text, $4::int) WHERE id=$1 AND user_id=$2`, [t.routine_id, userId, t.material_id, next]);
      } else if (Number(r.duration_minutes) === planned) {
        await exec(`UPDATE task_routines SET duration_minutes=$3 WHERE id=$1 AND user_id=$2`, [t.routine_id, userId, next]);
      }
    }
    await exec(`INSERT INTO task_pace_log(id, user_id, routine_id, title, from_min, to_min, reason) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [uuid(), userId, t.routine_id, t.title, planned, next, kind === 'done' ? '일찍 끝남' : '시간 안에 못 끝냄']);
    return { from: planned, to: next };
  } catch (err) {
    logger.warn({ userId, taskId, err: /** @type {Error} */ (err).message }, 'pace learn failed');
    return null;
  }
}

/** Today's automatic changes, for the day's report. @param {string} userId */
export const paceToday = (userId) => many(`SELECT title, from_min, to_min, reason FROM task_pace_log WHERE user_id=$1 AND at > now() - interval '20 hours' ORDER BY at`, [userId]).catch(() => []);
