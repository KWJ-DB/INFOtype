import 'dotenv/config';
// @ts-check
import { config } from './config.js';
import { createApp } from './app.js';
import { migrate } from './db/migrate.js';
import { keepConnectionsWarm, pool } from './db/pool.js';
import { logger } from './lib/logger.js';
import { startDailyKakao } from './jobs/daily-kakao.js';
import { startAcademyLeave } from './jobs/academy-leave.js';
import { startWeeklyReport } from './jobs/weekly-report.js';
import { startStudyWatch } from './jobs/study-watch.js';
import { startDuel } from './jobs/duel.js';
import { startDutyLinks } from './jobs/duty-links.js';
import { startGreenlampSync } from './jobs/greenlamp-sync.js';
import { startTaskWatch } from './jobs/task-watch.js';
import { startDailyMaintenance } from './jobs/daily-maintenance.js';
import { startMorning } from './jobs/morning.js';

try {
  await migrate();
} catch (error) {
  logger.fatal({ err: /** @type {Error} */ (error).message }, 'database migration failed');
  process.exit(1);
}

keepConnectionsWarm();
const server = createApp().listen(config.port, '0.0.0.0', () => {
  logger.info({ url: config.baseUrl, rpId: config.rpId, env: config.env, storage: config.storage.driver }, 'INFOtype API ready');
  if (!config.initialRegistrationSecret) logger.warn('INITIAL_REGISTRATION_SECRET is not set: first-time registration is disabled.');
});
// Render's free tier puts a service to sleep after ~15 minutes without incoming requests. A request to our own public
// address counts as one, so once awake the server keeps itself awake (RENDER_EXTERNAL_URL is set by Render).
const selfUrl = process.env.RENDER_EXTERNAL_URL;
const keepAwake = selfUrl && config.isProd
  ? setInterval(() => {
      fetch(`${selfUrl}/api/health`, { signal: AbortSignal.timeout(20_000) }).catch((error) => logger.warn({ err: String(error) }, 'self ping failed'));
    }, 8 * 60_000)
  : null;
keepAwake?.unref();
const job = startDailyKakao();
const greenlampJob = startGreenlampSync();
const taskWatchJob = startTaskWatch();
const dailyMaintenanceJob = startDailyMaintenance();
const morningJob = startMorning();
const academyLeaveJob = startAcademyLeave();
const weeklyReportJob = startWeeklyReport();
const studyWatchJob = startStudyWatch();
const duelJob = startDuel();
const dutyJob = startDutyLinks();

function shutdown(/** @type {string} */ signal) {
  logger.info({ signal }, 'shutting down');
  if (keepAwake) clearInterval(keepAwake);
  job.stop();
  greenlampJob.stop();
  academyLeaveJob.stop(); weeklyReportJob.stop(); studyWatchJob.stop(); duelJob.stop(); dutyJob.stop();
  taskWatchJob.stop();
  dailyMaintenanceJob.stop();
  morningJob.stop();
  server.close(() => pool.end().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
