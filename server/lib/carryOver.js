// @ts-check
import { exec } from '../db/pool.js';
import { getUser, userSettings } from './accounts.js';
import { addDays, todayKST } from './dates.js';
import { logger } from './logger.js';
import { withDefaults } from '../routes/me.js';

/** userId -> the day already carried over to (once per day per server). */
const done = new Map();
const resetHours = new Map();
const RESET_HOUR_TTL = 60_000;

/**
 * What was left undone on a past day moves to today on its own (the first request of the day does it).
 * Its original day is kept as the deadline. Only the last two weeks: anything older was left on purpose.
 * A 반복 숙제 book slot that never got a range is not moved (it was never homework and is cleared elsewhere).
 * @param {string} userId
 */
export async function carryOverUndone(userId) {
  let reset = resetHours.get(userId);
  if (!reset || Date.now() - reset.at > RESET_HOUR_TTL) {
    const user = await getUser(userId);
    reset = { hour: Number(withDefaults(userSettings(user)).dayResetHour ?? 4), at: Date.now() };
    resetHours.set(userId, reset);
  }
  const today = todayKST(reset.hour);
  if (done.get(userId) === today) return 0;
  done.set(userId, today);
  return exec(
    `UPDATE tasks SET deadline=COALESCE(deadline, due_date), due_date=$2::date, start_time=NULL, updated_at=now()
      WHERE user_id=$1 AND completed=false AND NOT dropped AND due_date < $2::date AND due_date >= $3::date
        AND NOT (routine_id IS NOT NULL AND material_id IS NOT NULL AND material_page_to IS NULL)`,
    [userId, today, addDays(today, -14)],
  );
}

/** @type {import('express').RequestHandler} */
export function carryOverMiddleware(req, _res, next) {
  const userId = req.session?.userId;
  if (!userId) return next();
  carryOverUndone(userId).then(() => next(), (e) => { logger.warn({ err: e }, 'carry-over failed'); next(); });
}

/** For tests. */
export const resetCarryOver = () => { done.clear(); resetHours.clear(); };
