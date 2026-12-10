// @ts-check
/** 주간 리포트 to the parents, Monday 8:20: the seven days before (출석 일수, 공부 시간, 빠진 관리 교시). */
import cron from 'node-cron';
import { many } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { notify } from '../lib/push.js';
import { weekSummary, hoursWord } from '../lib/weekly.js';

export async function sendWeekly(/** @type {string} */ userId) {
  const { parentView } = await import('../routes/parent.js');
  const v = /** @type {any} */ (await parentView(userId, 8));
  const days = v.days.filter((/** @type {any} */ d) => d.date < v.today).slice(-7);
  const w = weekSummary(days);
  await notify(userId, 'parents', {
    title: '주간 리포트',
    body: `출석 ${w.attend}일 · 공부 ${hoursWord(w.minutes)} · 빠진 교시 ${w.missed}${w.noReason ? ` (사유 없음 ${w.noReason})` : ''}`,
    tag: `weekly-${v.today}`,
  });
}

export async function weeklyReportTick() {
  const users = (await many('SELECT DISTINCT user_id FROM parent_links').catch(() => [])).map((r) => r.user_id);
  for (const u of users) await sendWeekly(u).catch((err) => logger.warn({ userId: u, err: err.message }, 'weekly report failed'));
}

export function startWeeklyReport() {
  const job = cron.schedule('20 8 * * 1', weeklyReportTick, { timezone: 'Asia/Seoul' });
  return { stop: () => job.stop() };
}
