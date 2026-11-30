// @ts-check
import { many } from '../db/pool.js';

/**
 * 집중 잘 되는 시간: the ratings of the last 30 days, each spread over the hours it covered (KST),
 * the best and the weakest two-hour stretch once there is enough to tell.
 * @param {string} userId
 */
export async function focusHours(userId) {
  const rows = await many(
    `SELECT extract(epoch FROM started_at)::bigint AS s, extract(epoch FROM ended_at)::bigint AS e, rating
       FROM task_focus WHERE user_id=$1 AND ended_at > now() - interval '30 days'`, [userId]).catch(() => []);
  /** weight (minutes) and weighted sum by hour 0–23 */
  const w = Array(24).fill(0), sum = Array(24).fill(0);
  for (const r of rows) {
    const s = Number(r.s), e = Math.max(Number(r.e), Number(r.s) + 60);
    for (let t = s; t < e; t += 60) {
      const h = Math.floor(((t + 9 * 3600) % 86400) / 3600);
      w[h] += 1; sum[h] += Number(r.rating);
    }
  }
  const hours = w.map((m, h) => ({ h, minutes: m, avg: m ? Math.round((sum[h] / m) * 10) / 10 : null }));
  /** two-hour stretches with at least 40 minutes rated in them */
  const pairs = [];
  for (let h = 0; h < 24; h++) {
    const a = hours[h], b = hours[(h + 1) % 24];
    const m = a.minutes + b.minutes;
    if (m < 40) continue;
    pairs.push({ from: h, to: (h + 2) % 24, avg: Math.round(((sum[h] + sum[(h + 1) % 24]) / m) * 10) / 10, minutes: m });
  }
  pairs.sort((x, y) => y.avg - x.avg || y.minutes - x.minutes);
  const enough = rows.length >= 5 && pairs.length >= 2;
  const best = enough ? pairs[0] : null;
  const worst = enough ? pairs[pairs.length - 1] : null;
  return { count: rows.length, hours, best, worst: worst && best && worst.avg < best.avg - 0.4 ? worst : null };
}
