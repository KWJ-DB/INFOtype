// @ts-nocheck
// INFOtype API on Cloudflare Workers. Pages continues to serve the static web app.
import { httpServerHandler } from 'cloudflare:node';
import { env } from 'cloudflare:workers';

globalThis.__INFOtypeWorkerBindings = {
  HYPERDRIVE: env.HYPERDRIVE,
  __INFOtypeWorker: true,
};

// Load configuration only after Worker bindings are available.
const { createApp } = await import('./app.js');
const app = createApp();
app.listen(3000);

const fetchApi = httpServerHandler({ port: 3000 });

async function runScheduledJobs(controller) {
  // Cloudflare Cron uses UTC. Convert to Korea time without relying on locale settings.
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const hour = kst.getUTCHours();
  const minute = kst.getUTCMinutes();
  const weekday = kst.getUTCDay();

  const jobs = [];
  const add = (name, run) => jobs.push({ name, run });

  // Same schedules as the current Render process, now executed by one free Cron Trigger.
  add('daily-kakao', async () => (await import('./jobs/daily-kakao.js')).dailyKakaoTick());

  if ((hour <= 1 || (hour >= 7 && hour <= 23)) || (hour >= 2 && hour <= 6 && minute % 30 === 0)) {
    add('greenlamp-sync', async () => (await import('./jobs/greenlamp-sync.js')).greenlampSyncTick());
  }
  if (minute % 5 === 0) add('task-watch', async () => (await import('./jobs/task-watch.js')).taskWatchTick());
  if (hour === 0 && minute === 5) add('daily-maintenance', async () => (await import('./jobs/daily-maintenance.js')).runDailyMaintenance());
  if (hour === 8 && minute === 55) add('morning-brief', async () => (await import('./jobs/morning.js')).morningBriefTick());
  if (hour === 7 && minute === 0) add('supplies-reminder', async () => (await import('./jobs/morning.js')).suppliesReminderTick());
  if (hour >= 6 && hour <= 23) add('academy-leave', async () => (await import('./jobs/academy-leave.js')).academyLeaveTick());
  if (weekday === 1 && hour === 8 && minute === 20) add('weekly-report', async () => (await import('./jobs/weekly-report.js')).weeklyReportTick());
  if ((hour === 0 || hour === 1 || (hour >= 6 && hour <= 23))) {
    add('study-watch', async () => (await import('./jobs/study-watch.js')).studyWatchTick());
  }
  add('duel', async () => (await import('./jobs/duel.js')).duelTick());
  if (minute % 10 === 0) add('duty-links', async () => (await import('./jobs/duty-links.js')).dutyLinksTick());

  // Run sequentially: avoid exceeding Workers' per-invocation concurrent outbound connection cap.
  for (const job of jobs) {
    try {
      await job.run();
    } catch (error) {
      console.error('[INFOtype scheduled job failed]', job.name, error instanceof Error ? error.message : String(error));
    }
  }
}

export default {
  fetch: fetchApi,
  async scheduled(controller, _env, ctx) {
    ctx.waitUntil(runScheduledJobs(controller));
  },
};
