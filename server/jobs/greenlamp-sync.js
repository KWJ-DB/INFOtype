// @ts-check
import cron from 'node-cron';
import { greenlampUsers, syncGreenlamp } from '../lib/greenlamp.js';
import { logger } from '../lib/logger.js';

/** Every morning (and again at noon in case the server was asleep): yesterday's study café time. */
export function startGreenlampSync() {
  return cron.schedule(
    '10 6,12,20 * * *',
    async () => {
      const users = await greenlampUsers().catch(() => []);
      for (const userId of users) await syncGreenlamp(userId).catch((err) => logger.warn({ userId, err: err.message }, 'greenlamp sync failed'));
    },
    { timezone: 'Asia/Seoul' },
  );
}
