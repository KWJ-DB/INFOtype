// @ts-check
import { exec, many, one, withAdvisoryLock } from '../db/pool.js';
import { notify } from '../lib/push.js';
import { logger } from '../lib/logger.js';
import { whereNow } from '../lib/greenlamp.js';

const hm = (/** @type {Date | string} */ value) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value));

/**
 * Worker replacement for the kiosk's 3-minute in-memory timer.
 * A pending away row is persisted in kiosk_seat; Cron checks it after 3 minutes,
 * confirms it is still the newest seat state under the same distributed seat lock,
 * then suppresses lounge/square movement or sends the one parent absence notice.
 */
export async function kioskAwayWatchTick() {
  const pending = await many(`
    SELECT s.id, s.user_id
    FROM kiosk_seat s
    WHERE s.kind='away'
      AND s.reason=''
      AND s.detail=''
      AND s.at <= now() - interval '3 minutes'
      AND NOT EXISTS (
        SELECT 1 FROM kiosk_seat newer
        WHERE newer.user_id=s.user_id
          AND newer.kind IN ('seated','away')
          AND newer.at > s.at
      )
    ORDER BY s.at
    LIMIT 100
  `);

  for (const item of pending) {
    await withAdvisoryLock(`kiosk-seat:${item.user_id}`, async () => {
      const current = await one(`
        SELECT id, at, reason, detail
        FROM kiosk_seat
        WHERE user_id=$1 AND kind IN ('seated','away')
        ORDER BY at DESC
        LIMIT 1
      `, [item.user_id]);
      if (!current || current.id !== item.id || current.reason || current.detail) return;

      const place = await whereNow(item.user_id).catch(() => null);
      if (place?.place === 'square' || place?.place === 'other') {
        await exec(
          'UPDATE kiosk_seat SET reason=$2 WHERE id=$1 AND reason=\'\' AND detail=\'\'',
          [item.id, place.place === 'square' ? '스퀘어' : '다른 좌석 이용'],
        );
        return;
      }

      const told = await one(
        `UPDATE kiosk_seat SET detail='told'
         WHERE id=$1 AND reason='' AND detail=''
         RETURNING at`,
        [item.id],
      );
      if (!told) return;
      await notify(item.user_id, 'parents', {
        title: '자리 비움',
        body: `${hm(told.at)}부터`,
        tag: 'seat',
      });
    }).catch((error) => logger.warn({
      userId: item.user_id,
      err: error instanceof Error ? error.message : String(error),
    }, 'kiosk away reminder failed'));
  }
}
