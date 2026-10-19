// @ts-check
import cron from 'node-cron';
import { exec, many } from '../db/pool.js';
import { userSettings } from '../lib/accounts.js';
import { withDefaults } from '../routes/me.js';
import { kstTime, todayKST } from '../lib/dates.js';
import { logger } from '../lib/logger.js';
import { dailySummary, sendKakaoMemo } from '../routes/kakao.js';

const toMin = (/** @type {string} */ t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * Two KakaoTalk messages a day, both about that day's schedule: one in the small hours (default 02:00) and one in the morning (default 06:30).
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
         WHERE COALESCE((u.settings_json->>'dailyKakao')::boolean, true) IS TRUE`,
      ).catch(() => []);
      for (const user of users) {
        const s = withDefaults(userSettings(user));
        const slots = [
          ...(s.dailyKakaoTime ? [{ at: s.dailyKakaoTime, key: 'dailyKakaoSentDate' }] : []),
          ...(s.morningKakaoTime ? [{ at: s.morningKakaoTime, key: 'morningKakaoSentDate' }] : []),
        ];
        for (const slot of slots) {
          const due = toMin(slot.at);
          if (s[slot.key] === day || now < due || now > due + 360) continue;
          // Merged into the stored settings so a concurrent settings change is not overwritten.
          const note = (/** @type {Record<string, unknown>} */ patch) => exec('UPDATE users SET settings_json = settings_json || $1::jsonb WHERE id=$2', [JSON.stringify(patch), user.id]);
          try {
            await sendKakaoMemo(user.id, await dailySummary(user.id, 'today'));
            await note({ [slot.key]: day, kakaoLast: { at: new Date().toISOString(), ok: true, error: '' } });
          } catch (error) {
            const message = /** @type {Error} */ (error).message;
            logger.warn({ userId: user.id, err: message }, 'daily kakao reminder failed');
            await note({ kakaoLast: { at: new Date().toISOString(), ok: false, error: message } }).catch(() => {});
          }
        }
      }
    },
    { timezone: 'Asia/Seoul' },
  );
}
