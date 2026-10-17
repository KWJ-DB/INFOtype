// @ts-check
import cron from 'node-cron';
import { many } from '../db/pool.js';
import { saveSettings, userSettings } from '../lib/accounts.js';
import { kstTime, todayKST } from '../lib/dates.js';
import { logger } from '../lib/logger.js';
import { dailySummary, sendKakaoMemo } from '../routes/kakao.js';

/** Every minute: send the opted-in daily KakaoTalk summary at each user's chosen KST time. */
export function startDailyKakao() {
  return cron.schedule(
    '* * * * *',
    async () => {
      const day = todayKST();
      const now = kstTime();
      const users = await many(
        `SELECT u.id, u.settings_json FROM users u JOIN integrations i ON i.user_id=u.id AND i.provider='kakao'
         WHERE (u.settings_json->>'dailyKakao')::boolean IS TRUE`,
      ).catch(() => []);
      for (const user of users) {
        const s = userSettings(user);
        if ((s.dailyKakaoTime || '20:00') !== now || s.dailyKakaoSentDate === day) continue;
        try {
          await sendKakaoMemo(user.id, await dailySummary(user.id));
          await saveSettings(user.id, { ...s, dailyKakaoSentDate: day });
        } catch (error) {
          logger.warn({ userId: user.id, err: /** @type {Error} */ (error).message }, 'daily kakao reminder failed');
        }
      }
    },
    { timezone: 'Asia/Seoul' },
  );
}
