// @ts-check
import { exec, many, one } from '../db/pool.js';
import { getUser, userSettings } from './accounts.js';
import { uuid } from './crypto.js';
import { addDays, todayKST, weekdayOf } from './dates.js';
import { logger } from './logger.js';
import { withDefaults } from '../routes/me.js';

/** How far ahead routine tasks are made (and placed). */
export const ROUTINE_DAYS = 7;
const busy = new Set();

/**
 * Make the next week's tasks for every 반복 숙제 and put them into free time on their own day.
 * Safe to call often: each (routine, day) is made once, even when called twice at the same moment.
 */
export async function ensureRoutineTasks(/** @type {string} */ userId) {
  if (busy.has(userId)) return 0;
  busy.add(userId);
  try {
    const routines = await many('SELECT * FROM task_routines WHERE user_id=$1', [userId]);
    if (!routines.length) return 0;
    const today = todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);
    // A book's homework day that passed with no range written was never homework: clear the empty slot
    // so it does not hang around as an unfinished task.
    await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id IS NOT NULL AND material_id IS NOT NULL
      AND material_page_to IS NULL AND NOT completed AND due_date < $2
      AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)`, [userId, today]);
    /** @type {string[]} */
    const made = [];
    for (let i = 0; i < ROUTINE_DAYS; i++) {
      const date = addDays(today, i);
      const wd = weekdayOf(date);
      for (const r of routines) {
        if (!(r.weekdays || []).map(Number).includes(wd)) continue;
        // Record that this routine/day is due. Missing tasks are repaired below, except
        // for an exact routine/day/book the student deliberately deleted.
        await one('INSERT INTO routine_runs(routine_id, date) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING date', [r.id, date]);
        // One task per book (none tied: one plain task). A book that already has its task that day is skipped.
        const books = (r.material_ids || []).length
          ? await many('SELECT id, title FROM materials WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, r.material_ids])
          : [null];
        for (const b of books) {
          const materialKey = b?.id ?? '';
          if (await one('SELECT 1 FROM routine_task_skips WHERE routine_id=$1 AND due_date=$2 AND material_key=$3', [r.id, date, materialKey])) continue;
          if (await one('SELECT 1 FROM tasks WHERE user_id=$1 AND routine_id=$2 AND due_date=$3 AND material_id IS NOT DISTINCT FROM $4::uuid', [userId, r.id, date, b?.id ?? null])) continue;
          const id = uuid();
          await exec(
            `INSERT INTO tasks(id,user_id,title,description,due_date,deadline,start_time,duration_minutes,category,priority,recurrence,subtasks,routine_id,material_id,material_ids,created_at,updated_at)
             VALUES($1,$2,$3,'',$4,$4,NULL,$5,$6,'normal',NULL,'[]',$7,$8::uuid,CASE WHEN $8::uuid IS NULL THEN '{}'::uuid[] ELSE ARRAY[$8::uuid] END,now(),now())`,
            [id, userId, b ? `${r.title} · ${b.title}` : r.title, date, r.duration_minutes, r.category || '숙제', r.id, b?.id ?? null],
          );
          made.push(id);
        }
      }
    }
    if (made.length) {
      const { autoPlaceTasks } = await import('../routes/tasks.js');
      await autoPlaceTasks(userId, { from: today, to: addDays(today, ROUTINE_DAYS - 1), ids: made }).catch((e) => logger.warn({ userId, err: e.message }, 'routine placement failed'));
    }
    return made.length;
  } finally {
    busy.delete(userId);
  }
}

/** Set the books of a 반복 숙제. Upcoming days whose range is not written yet are made again with the new books; filled-in ones stay. */
export async function setRoutineBooks(/** @type {string} */ userId, /** @type {string} */ id, /** @type {string[]} */ books) {
  const row = await one('UPDATE task_routines SET material_id=$3, material_ids=$4 WHERE id=$1 AND user_id=$2 RETURNING id, title, weekdays, duration_minutes, category, material_ids', [id, userId, books[0] ?? null, books]);
  if (!row) return null;
  const today = todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);
  await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND completed=false AND material_page_to IS NULL AND due_date >= $3
    AND (material_id IS NULL OR NOT (material_id = ANY($4::uuid[])))`, [userId, row.id, today, books]);
  await exec('DELETE FROM routine_runs WHERE routine_id=$1 AND date >= $2', [row.id, today]);
  await ensureRoutineTasks(userId);
  return row;
}
