// @ts-nocheck
// INFOtype API on Cloudflare Workers. Pages continues to serve the static web app.
import { env } from 'cloudflare:workers';
import { cloudflareJobNames } from './lib/cloudflare-schedule.js';

// Copy Worker vars/secrets into the config bridge before importing Node modules.
// Do not rely on process.env population timing during module initialization.
const workerEnv = Object.fromEntries(Object.entries(env).filter(([, value]) => typeof value === 'string'));
globalThis.__INFOtypeWorkerBindings = {
  ...workerEnv,
  HYPERDRIVE: env.HYPERDRIVE,
  __INFOtypeWorker: true,
};

// The Express app imports the complete API route graph (including WebAuthn, PDF,
// calendar and file handlers). Defer that graph until the first HTTP request so
// Cloudflare's module-startup CPU budget is not spent evaluating the whole app.
let fetchApiPromise;
async function getFetchApi() {
  if (!fetchApiPromise) {
    fetchApiPromise = (async () => {
      const [{ handleAsNodeRequest }, { createApp }] = await Promise.all([
        import('cloudflare:node'),
        import('./app.js'),
      ]);
      const app = createApp();
      app.listen(3000);
      return (request) => handleAsNodeRequest(3000, request);
    })();
  }
  return fetchApiPromise;
}

const scheduledHandlers = {
  'daily-kakao': async () => (await import('./jobs/daily-kakao.js')).dailyKakaoTick(),
  'greenlamp-sync': async () => (await import('./jobs/greenlamp-sync.js')).greenlampSyncTick(),
  'task-watch': async () => (await import('./jobs/task-watch.js')).taskWatchTick(),
  'daily-maintenance': async () => (await import('./jobs/daily-maintenance.js')).runDailyMaintenance(),
  'morning-brief': async () => (await import('./jobs/morning.js')).morningBriefTick(),
  'supplies-reminder': async () => (await import('./jobs/morning.js')).suppliesReminderTick(),
  'academy-leave': async () => (await import('./jobs/academy-leave.js')).academyLeaveTick(),
  'weekly-report': async () => (await import('./jobs/weekly-report.js')).weeklyReportTick(),
  'study-watch': async () => (await import('./jobs/study-watch.js')).studyWatchTick(),
  'duel': async () => (await import('./jobs/duel.js')).duelTick(),
  'duty-links': async () => (await import('./jobs/duty-links.js')).dutyLinksTick(),
  'kiosk-away-watch': async () => (await import('./jobs/kiosk-away-watch.js')).kioskAwayWatchTick(),
};

async function runScheduledJobs(controller) {
  const due = cloudflareJobNames(Number(controller.scheduledTime) || Date.now(), String(controller.cron || '* * * * *'));
  // Run sequentially to avoid exceeding Workers' per-invocation concurrent outbound-connection cap.
  for (const name of due) {
    try {
      await scheduledHandlers[name]();
    } catch (error) {
      console.error('[INFOtype scheduled job failed]', name, error instanceof Error ? error.message : String(error));
    }
  }
}

export default {
  async fetch(request) {
    const handler = await getFetchApi();
    return handler(request);
  },
  async scheduled(controller, _env, ctx) {
    ctx.waitUntil((async () => {
      const { runWithRequestPool, withAdvisoryLock } = await import('./db/pool.js');
      await runWithRequestPool(() => withAdvisoryLock('cloudflare-scheduler-global', () => runScheduledJobs(controller)));
    })());
  },
};
