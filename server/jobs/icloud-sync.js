// @ts-check
import cron from 'node-cron';
import { icloudUsers, syncIcloud } from '../lib/icloud-sync.js';
import { logger } from '../lib/logger.js';

/** Every 10 minutes: pull changes made in Apple Calendar and push pending ones. */
export function startIcloudSync() {
  return cron.schedule('*/10 * * * *', async () => {
    const users = await icloudUsers().catch(() => []);
    for (const userId of users) {
      await syncIcloud(userId, { auto: true }).catch((err) => logger.warn({ userId, err: err.message }, 'scheduled icloud sync failed'));
    }
  });
}
