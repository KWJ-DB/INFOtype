// @ts-check
import cron from 'node-cron';
import { greenlampUsers, syncGreenlamp } from '../lib/greenlamp.js';
import { logger } from '../lib/logger.js';

async function run() {
  const users = await greenlampUsers().catch(() => []);
  for (const userId of users) await syncGreenlamp(userId).catch((err) => logger.warn({ userId, err: err.message }, 'greenlamp sync failed'));
}

/** Study café time (그린램프), refreshed at 20:00 and 01:30 every day. */
export function startGreenlampSync() {
  const jobs = ['0 20 * * *', '30 1 * * *'].map((when) => cron.schedule(when, run, { timezone: 'Asia/Seoul' }));
  return { stop: () => jobs.forEach((j) => j.stop()) };
}
