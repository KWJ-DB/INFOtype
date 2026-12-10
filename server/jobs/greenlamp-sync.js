// @ts-check
import cron from 'node-cron';
import { greenlampUsers, syncGreenlamp } from '../lib/greenlamp.js';
import { logger } from '../lib/logger.js';
import { getIntegration, saveIntegration } from '../lib/accounts.js';

let running = false;
export async function greenlampSyncTick() {
  // a look still going when the next minute comes: that minute is skipped
  if (running) return;
  running = true;
  try { await runAll(); } finally { running = false; }
}
async function runAll() {
  const users = await greenlampUsers().catch(() => []);
  for (const userId of users) {
    await syncGreenlamp(userId).catch(async (err) => {
      logger.warn({ userId, err: err.message }, 'greenlamp sync failed');
      // kept so the settings page can say why
      const saved = await getIntegration(userId, 'greenlamp').catch(() => null);
      if (saved) await saveIntegration(userId, 'greenlamp', { ...saved, error: String(err.message || err), errorAt: new Date().toISOString() }).catch(() => undefined);
    });
  }
}

/**
 * Study café time (그린램프), looked at every minute from 7 in the morning to 2 at night: the total only grows when
 * a seat is left, so frequent looks tell when each visit ended (and so when it began). Every 30 minutes otherwise.
 */
export function startGreenlampSync() {
  const jobs = ['* 0-1,7-23 * * *', '*/30 2-6 * * *'].map((when) => cron.schedule(when, greenlampSyncTick, { timezone: 'Asia/Seoul' }));
  return { stop: () => jobs.forEach((j) => j.stop()) };
}
