// @ts-check
import { config } from './config.js';
import { createApp } from './app.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { logger } from './lib/logger.js';
import { startDailyKakao } from './jobs/daily-kakao.js';
import { startIcloudSync } from './jobs/icloud-sync.js';
import { startGreenlampSync } from './jobs/greenlamp-sync.js';

try {
  await migrate();
} catch (error) {
  logger.fatal({ err: /** @type {Error} */ (error).message }, 'database migration failed');
  process.exit(1);
}

const server = createApp().listen(config.port, '0.0.0.0', () => {
  logger.info({ url: config.baseUrl, rpId: config.rpId, env: config.env, storage: config.storage.driver }, 'INFOtype API ready');
  if (!config.initialRegistrationSecret) logger.warn('INITIAL_REGISTRATION_SECRET is not set: first-time registration is disabled.');
});
const job = startDailyKakao();
const icloudJob = startIcloudSync();
const greenlampJob = startGreenlampSync();

function shutdown(/** @type {string} */ signal) {
  logger.info({ signal }, 'shutting down');
  job.stop();
  icloudJob.stop();
  greenlampJob.stop();
  server.close(() => pool.end().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
