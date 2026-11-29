// @ts-check
import cron from 'node-cron';
import { many } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { notify } from '../lib/push.js';
import { morning } from '../lib/coach.js';

/** 아침 8:55: today's plan sent to the student (the 학생 앱 / kiosk), for anyone with a task in the last two weeks. */
export function startMorning() {
  const job = cron.schedule('55 8 * * *', async () => {
    const users = await many(`SELECT DISTINCT user_id FROM tasks WHERE due_date >= (now() AT TIME ZONE 'Asia/Seoul')::date - 14`).catch(() => []);
    for (const { user_id: userId } of users) {
      try {
        const m = await morning(userId);
        const first = m.tasks.find((t) => t.at);
        const parts = [`할 일 ${m.tasks.length}개`, ...(m.academies.length ? [`학원 ${m.academies.map((a) => `${a.title} ${a.at}`).join(', ')}`] : []), ...(first ? [`첫 일정 ${first.at} ${first.title}`] : [])];
        await notify(userId, 'student', { title: '오늘 일정', body: parts.join(' · '), tag: 'morning' });
      } catch (err) { logger.warn({ userId, err: /** @type {Error} */ (err).message }, 'morning brief failed'); }
    }
  }, { timezone: 'Asia/Seoul' });
  // 7:00: what is still to go in the bag today (left for the morning the night before)
  const bag = cron.schedule('0 7 * * *', async () => {
    const users = await many(`SELECT DISTINCT user_id FROM supplies`).catch(() => []);
    for (const { user_id: userId } of users) {
      try {
        const m = await morning(userId);
        if (!m.supplies.length) continue;
        await notify(userId, 'student', { title: '오늘 챙길 준비물', body: m.supplies.map((x) => (x.items.length ? `${x.title}(${x.items.join(', ')})` : x.title)).join(', '), tag: 'supplies-morning' });
      } catch (err) { logger.warn({ userId, err: /** @type {Error} */ (err).message }, 'supplies reminder failed'); }
    }
  }, { timezone: 'Asia/Seoul' });
  return { stop: () => { job.stop(); bag.stop(); } };
}
