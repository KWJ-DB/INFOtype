// @ts-check
import cron from 'node-cron';
import { exec, many } from '../db/pool.js';
import { todayKST } from '../lib/dates.js';
import { logger } from '../lib/logger.js';

/**
 * Work that used to run synchronously when a user opened a page:
 * - return yesterday's bag items to the study-cafe locker after 22:00;
 * - backfill mock-exam study sessions for accurate planner/study totals.
 * Run once daily in the background so list and planner GETs remain read-only and fast.
 */
export async function runDailyMaintenance() {
  // Session pruning is normally handled by connect-pg-simple's Node timer. Workers
  // disable that process timer and prune expired rows from the daily Cron instead.
  await Promise.all([
    exec('DELETE FROM user_sessions WHERE expire < now()'),
    exec(`DELETE FROM public.runtime_locks WHERE expires_at < now() - interval '1 day'`).catch((error) => logger.warn({ err: String(error) }, 'expired runtime lock cleanup failed')),
  ]).catch((error) => logger.warn({ err: String(error) }, 'database cleanup failed'));

  const users = await many(
    'SELECT user_id FROM materials UNION SELECT user_id FROM mock_exam_records',
  );
  const today = todayKST();
  for (let i = 0; i < users.length; i += 4) {
    const batch = users.slice(i, i + 4);
    await Promise.all(batch.map(async ({ user_id: userId }) => {
      try {
        const [{ settleBag }, { backfillExamTime }, { ensureMaterialTasks }] = await Promise.all([
          import('../routes/daily.js'),
          import('../routes/mock-exams.js'),
          import('../routes/materials.js'),
        ]);
        await Promise.all([
          settleBag(userId),
          backfillExamTime(userId, today),
          ensureMaterialTasks(userId),
        ]);
      } catch (error) {
        logger.warn({ userId, err: error instanceof Error ? error.message : String(error) }, 'daily planning maintenance failed');
      }
    }));
  }
}

export function startDailyMaintenance() {
  const job = cron.schedule('5 0 * * *', () => {
    void runDailyMaintenance().catch((error) => logger.warn({ err: String(error) }, 'daily planning maintenance failed'));
  }, { timezone: 'Asia/Seoul' });
  // On a deploy/restart, catch up shortly after the server is accepting requests.
  const warmup = setTimeout(() => {
    void runDailyMaintenance().catch((error) => logger.warn({ err: String(error) }, 'daily planning maintenance failed'));
  }, 20_000);
  warmup.unref();
  return { stop: () => { job.stop(); clearTimeout(warmup); } };
}
