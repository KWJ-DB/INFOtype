// @ts-check

/**
 * Calculate the existing background-job schedule in Korea time.
 * Cloudflare Cron fires in UTC, so all business schedules are evaluated after a fixed +09:00 conversion.
 * @param {number} timestamp UTC epoch milliseconds from ScheduledController.scheduledTime
 * @param {string} cron Trigger expression from ScheduledController.cron
 * @returns {string[]}
 */
export function cloudflareJobNames(timestamp, cron = '* * * * *') {
  // Keep the minute, five-minute and ten-minute workloads in separate Cron invocations.
  if (cron === '*/5 * * * *') return ['task-watch'];
  if (cron === '*/10 * * * *') return ['duty-links'];
  const kst = new Date(timestamp + 9 * 60 * 60 * 1000);
  const hour = kst.getUTCHours();
  const minute = kst.getUTCMinutes();
  const weekday = kst.getUTCDay();
  const jobs = ['daily-kakao', 'kiosk-away-watch'];

  if ((hour <= 1 || (hour >= 7 && hour <= 23)) || (hour >= 2 && hour <= 6 && minute % 30 === 0)) jobs.push('greenlamp-sync');
  if (hour === 0 && minute === 5) jobs.push('daily-maintenance');
  if (hour === 8 && minute === 55) jobs.push('morning-brief');
  if (hour === 7 && minute === 0) jobs.push('supplies-reminder');
  if (hour >= 6 && hour <= 23) jobs.push('academy-leave');
  if (weekday === 1 && hour === 8 && minute === 20) jobs.push('weekly-report');
  if (hour === 0 || hour === 1 || (hour >= 6 && hour <= 23)) jobs.push('study-watch');
  jobs.push('duel');

  return jobs;
}
