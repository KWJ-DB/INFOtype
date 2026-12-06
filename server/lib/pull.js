// @ts-check
/**
 * 미리 한 일: a task done on an earlier day than the one it was set for leaves its time on that day free. That time,
 * and only that time, takes work from the days after (soonest first), so the day stays as full as it was planned.
 * Something finished early on its own day leaves nothing to fill: the rest of that day stays where it is.
 */
import { exec, many } from '../db/pool.js';
import { addDays, todayKST } from './dates.js';
import { logger } from './logger.js';

const mins = (/** @type {string} */ t) => Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3, 5));
const hhmm = (/** @type {number} */ m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const dateOf = (/** @type {any} */ d) => (d instanceof Date ? new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10) : String(d ?? '').slice(0, 10));

/**
 * @param {string} userId
 * @param {any} task the task just done (id, due_date, start_time, duration_minutes, all_day)
 * @param {string} [today]
 * @returns {Promise<string[]>} the tasks moved into its time
 */
export async function fillFreedTime(userId, task, today = todayKST()) {
  const day = dateOf(task?.due_date);
  if (!task?.start_time || task.all_day || !day || day <= today) return [];
  const s = mins(task.start_time), e = s + Math.max(0, Number(task.duration_minutes) || 0);
  if (e - s < 10) return [];
  // what else is on that day inside the freed time stays (and narrows it)
  const there = await many(`SELECT start_time, duration_minutes FROM tasks WHERE user_id=$1 AND due_date=$2::date AND id<>$3
      AND NOT completed AND NOT all_day AND start_time IS NOT NULL`, [userId, day, task.id]);
  const busy = there.map((t) => [mins(t.start_time), mins(t.start_time) + Number(t.duration_minutes || 0)]).filter(([a, b]) => a < e && b > s);
  const later = await many(`SELECT id, title, due_date, start_time, duration_minutes, after_ids, deadline FROM tasks
      WHERE user_id=$1 AND NOT completed AND NOT fixed AND NOT all_day AND start_time IS NOT NULL
        AND due_date > $2::date AND due_date <= $3::date
      ORDER BY due_date, start_time`, [userId, day, addDays(day, 14)]);
  const open = new Map((await many(`SELECT id, due_date, start_time FROM tasks WHERE user_id=$1 AND NOT completed`, [userId])).map((r) => [String(r.id), r]));
  /** @type {string[]} */
  const moved = [];
  let at = s;
  for (const t of later) {
    const len = Number(t.duration_minutes) || 0;
    if (len <= 0) continue;
    // the next free stretch from `at` that holds it
    let from = at;
    for (const [a, b] of busy.sort((x, y) => x[0] - y[0])) if (from < b && from + len > a) from = b;
    if (from + len > e) continue;
    // homework that needs other work done first stays after it
    const waits = (t.after_ids ?? []).map(String).map((id) => open.get(id)).filter(Boolean);
    if (waits.some((w) => dateOf(w.due_date) > day || (dateOf(w.due_date) === day && (!w.start_time || mins(w.start_time) >= from)))) continue;
    await exec('UPDATE tasks SET due_date=$2::date, start_time=$3, updated_at=now() WHERE id=$1 AND user_id=$4 AND NOT completed', [t.id, day, hhmm(from), userId]);
    open.set(String(t.id), { ...t, due_date: day, start_time: hhmm(from) });
    busy.push([from, from + len]);
    moved.push(String(t.id));
    at = from + len + 5;
    if (at + 10 > e) break;
  }
  if (moved.length) logger.info({ userId, day, moved: moved.length }, 'pulled work into freed time');
  return moved;
}
