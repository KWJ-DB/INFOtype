/** 친구랑 겨루기: every minute, each active duel's 교시 that ended (and its GRACE passed) are judged; both hear about a miss. */
import cron from 'node-cron';
import { many, one } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { notify } from '../lib/push.js';
import { todayKST } from '../lib/dates.js';
import { judgeDuel, periodName, unitOf, syncDuelLinks } from '../lib/duel.js';

export async function duelTick(now = Date.now()) {
  const duels = await many(`SELECT * FROM duels WHERE status='active'`);
  const date = todayKST();
  // the 그린램프 timetables, every ten minutes
  if (new Date(now).getUTCMinutes() % 10 === 0) for (const d of duels) await syncDuelLinks(d).catch((err) => logger.warn({ duel: d.id, err: err.message }, 'duel sync failed'));
  for (const d of duels) {
    const out = await judgeDuel(d, date, now).catch((err) => { logger.warn({ duel: d.id, err: err.message }, 'duel judge failed'); return []; });
    for (const r of out) {
      const friend = r.userId === d.a_user ? d.b_user : d.a_user;
      const name = String((await one('SELECT display_name FROM users WHERE id=$1', [r.userId]))?.display_name || '친구');
      const owed = Number((await one(`SELECT count(*)::int AS c FROM duel_results WHERE duel_id=$1 AND user_id=$2 AND result='missed' AND paid_at IS NULL`, [d.id, r.userId]))?.c ?? 0);
      const bet = d.bet || '몬스터', u = unitOf(bet);
      const name0 = String((await one('SELECT display_name FROM users WHERE id=$1', [friend]))?.display_name || '친구');
      if (r.result === 'missed') {
        await notify(r.userId, 'student', { title: `경쟁 ${periodName(r.n)} 부재 · ${bet} +1`, body: `${name0}에게 갚을 ${bet} ${owed}${u}`, tag: `duel-${d.id}-${r.n}`, url: '/duel' }).catch(() => undefined);
        await notify(friend, 'student', { title: `${name} ${periodName(r.n)} 부재 · ${bet} +1`, body: `받을 ${bet} ${owed}${u}`, tag: `duel-${d.id}-${r.n}-f`, url: '/duel' }).catch(() => undefined);
      } else {
        await notify(r.userId, 'student', { title: `경쟁 ${periodName(r.n)} 착석`, body: owed ? `갚을 ${bet} ${owed}${u}` : `갚을 ${bet} 없음`, tag: `duel-${d.id}-${r.n}`, url: '/duel' }).catch(() => undefined);
      }
    }
  }
}

export function startDuel() {
  const job = cron.schedule('* * * * *', () => { duelTick().catch((err) => logger.warn({ err: err.message }, 'duel tick failed')); }, { timezone: 'Asia/Seoul' });
  return { stop: () => job.stop() };
}
