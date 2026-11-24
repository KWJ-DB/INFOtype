// @ts-check
import cron from 'node-cron';
import { createHash } from 'node:crypto';
import { exec, many } from '../db/pool.js';
import { userSettings } from '../lib/accounts.js';
import { withDefaults } from '../routes/me.js';
import { kstTime, todayKST, weekdayOf } from '../lib/dates.js';
import { logger } from '../lib/logger.js';
import { dailySummary, deadlineSummary, sendKakaoMemo, weeklySummary } from '../routes/kakao.js';

const toMin = (/** @type {string} */ t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * KakaoTalk messages: that day's schedule in the small hours (default 02:00) and the morning (06:30), a heads-up about tomorrow's deadlines in the evening (20:00, only when something is due), and a weekly recap on Sunday night (21:00).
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
         `,
      ).catch(() => []);
      for (const user of users) {
        const s = withDefaults(userSettings(user));
        const sunday = weekdayOf(day) === 0;
        /** @type {{ at: string; key: string; build: () => Promise<string | null> }[]} */
        const slots = [
          ...(s.dailyKakao !== false && s.dailyKakaoTime ? [{ at: s.dailyKakaoTime, key: 'dailyKakaoSentDate', build: () => dailySummary(user.id, 'today') }] : []),
          ...(s.dailyKakao !== false && s.morningKakaoTime ? [{ at: s.morningKakaoTime, key: 'morningKakaoSentDate', build: () => dailySummary(user.id, 'today') }] : []),
          ...(s.deadlineKakaoTime ? [{ at: s.deadlineKakaoTime, key: 'deadlineKakaoSentDate', build: () => deadlineSummary(user.id) }] : []),
          ...(s.weeklyKakao !== false && sunday ? [{ at: s.weeklyKakaoTime || '21:00', key: 'weeklyKakaoSentDate', build: () => weeklySummary(user.id) }] : []),
        ];
        for (const slot of slots) {
          const due = toMin(slot.at);
          if (s[slot.key] === day || now < due || now > due + 360) continue;
          // Merged into the stored settings so a concurrent settings change is not overwritten.
          const note = (/** @type {Record<string, unknown>} */ patch) => exec('UPDATE users SET settings_json = settings_json || $1::jsonb WHERE id=$2', [JSON.stringify(patch), user.id]);
          try {
            let text = await slot.build();
            // The morning message repeats the small-hours one only when something changed since.
            const digest = text ? createHash('sha1').update(text).digest('hex').slice(0, 16) : '';
            if (slot.key === 'morningKakaoSentDate' && s.dailyKakaoSentDate === day && s.dailyKakaoDigest === digest) text = null;
            if (slot.key === 'dailyKakaoSentDate' && text) await note({ dailyKakaoDigest: digest });
            // Nothing to say (no deadline tomorrow): skip quietly, once for the day.
            if (text) await sendKakaoMemo(user.id, text);
            await note(text ? { [slot.key]: day, kakaoLast: { at: new Date().toISOString(), ok: true, error: '' } } : { [slot.key]: day });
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
