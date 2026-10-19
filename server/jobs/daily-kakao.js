// @ts-check
import cron from 'node-cron';
import { many } from '../db/pool.js';
import { saveSettings, userSettings } from '../lib/accounts.js';
import { kstTime, todayKST } from '../lib/dates.js';
import { logger } from '../lib/logger.js';
import { dailySummary, sendKakaoMemo } from '../routes/kakao.js';

const toMin = (/** @type {string} */ t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * Two KakaoTalk messages a day: the evening before (about tomorrow) and in the morning (about today).
 * Checked every minute; a message goes out once its time has come and it has not gone out yet that day,
 * so a missed minute (restart, slow tick) only delays it instead of skipping it. Nothing is sent more than 6 hours late.
 */
export function startDailyKakao() {
  return cron.schedule(
    '* * * * *',
    async () => {
      const day = todayKST();
      const now = toMin(kstTime());
      const users = await many(
        `SELECT u.id, u.settings_json FROM users u JOIN integrations i ON i.user_id=u.id AND i.provider='kakao'
         WHERE (u.settings_json->>'dailyKakao')::boolean IS TRUE`,
      ).catch(() => []);
      for (const user of users) {
        const s = userSettings(user);
        const slots = [
          { at: s.dailyKakaoTime || '20:00', key: 'dailyKakaoSentDate', which: /** @type {const} */ ('tomorrow') },
          ...(s.morningKakaoTime ? [{ at: s.morningKakaoTime, key: 'morningKakaoSentDate', which: /** @type {const} */ ('today') }] : []),
        ];
        for (const slot of slots) {
          const due = toMin(slot.at);
          if (s[slot.key] === day || now < due || now > due + 360) continue;
          try {
            await sendKakaoMemo(user.id, await dailySummary(user.id, slot.which));
            s[slot.key] = day;
            await saveSettings(user.id, s);
          } catch (error) {
            logger.warn({ userId: user.id, err: /** @type {Error} */ (error).message }, 'daily kakao reminder failed');
          }
        }
      }
    },
    { timezone: 'Asia/Seoul' },
  );
}
