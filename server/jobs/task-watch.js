// @ts-check
import cron from 'node-cron';
import { many } from '../db/pool.js';
import { watchUser } from '../lib/watch.js';
import { logger } from '../lib/logger.js';

/** Users who plan with tasks (anyone with a task in the last two weeks). */
async function users() {
  return (await many(`SELECT user_id FROM tasks WHERE due_date >= (now() AT TIME ZONE 'Asia/Seoul')::date - 14
    UNION SELECT user_id FROM task_routines
    UNION SELECT user_id FROM materials WHERE target_date IS NOT NULL AND status <> 'done'`)).map((r) => r.user_id);
}

/** 관리형 task monitor tick, shared by Node cron and Cloudflare Cron Triggers. */
export async function taskWatchTick() {
  for (const userId of await users().catch(() => [])) await watchUser(userId).catch((err) => logger.warn({ userId, err: err.message }, 'task watch failed'));
}

/** Managed tasks checked every five minutes. */
export function startTaskWatch() {
  const job = cron.schedule('*/5 * * * *', taskWatchTick, { timezone: 'Asia/Seoul' });
  return { stop: () => job.stop() };
}
