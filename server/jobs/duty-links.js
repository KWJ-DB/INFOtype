/** 그린램프 시간표 links in the settings (anyone's, with or without a 그린램프 account here): read every ten minutes. */
import cron from 'node-cron';
import { logger } from '../lib/logger.js';
import { syncDutyLinks } from '../lib/greenlamp.js';

export function dutyLinksTick() {
  return syncDutyLinks().catch((err) => logger.warn({ err: err.message }, 'duty links failed'));
}

export function startDutyLinks() {
  const job = cron.schedule('*/10 * * * *', dutyLinksTick, { timezone: 'Asia/Seoul' });
  return { stop: () => job.stop() };
}
