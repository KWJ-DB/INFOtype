// @ts-check
/**
 * 쉬는 시간 이동 알림, on the minute: before a 학원 the student is told when to get up — at the break before it
 * (스퀘어·라운지 when there is more than 15 minutes left, else straight to the 학원) and again 15 minutes before
 * the class. Sent to the student app and the kiosk, once each.
 */
import cron from 'node-cron';
import { many } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { notify } from '../lib/push.js';
import { todayKST } from '../lib/dates.js';
import { getUser, userSettings } from '../lib/accounts.js';

const told = new Set();
const mins = (/** @type {string} */ t) => Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3, 5));
const hm = (/** @type {number} */ m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

async function users() {
  return (await many(`SELECT DISTINCT user_id FROM recurring_events WHERE category IN ('학원','academy')`)).map((r) => r.user_id);
}

export async function leaveFor(/** @type {string} */ userId, now = Date.now()) {
  const date = todayKST();
  const k = new Date(now + 9 * 3600e3);
  const nowMin = k.getUTCHours() * 60 + k.getUTCMinutes();
  const { busyForRange } = await import('../routes/schedule.js');
  const { days } = await busyForRange(userId, date, date, { external: false });
  const blocks = /** @type {any[]} */ (days)[0]?.blocks ?? [];
  const academies = blocks.filter((b) => b.kind !== 'task' && b.category === '학원' && !b.cancelled && b.start != null && b.start > nowMin && b.start - nowMin <= 120);
  if (!academies.length) return;
  const settings = userSettings(await getUser(userId));
  const ends = (settings.managed?.on ? settings.managed.times ?? [] : []).map((/** @type {[string, string]} */ t) => mins(t[1]));
  const { whereNow } = await import('../lib/greenlamp.js');
  const where = await whereNow(userId).catch(() => null);
  // out of the 독서실 already: nothing to tell
  if (where?.place === 'out') return;
  const { routeTo, leadMinutes } = await import('../lib/route.js');
  for (const a of academies) {
    const way = await routeTo(a.location || a.title).catch(() => null);
    const lead = leadMinutes(way);
    const how = way ? (way.walk > 35 && way.car ? `차로 ${way.car}분` : `걸어서 ${way.walk}분`) : '';
    const exits = ends.filter((/** @type {number} */ e) => e <= a.start && e > nowMin - 2);
    const leave = exits.length ? Math.max(...exits) : null;
    const key = (/** @type {string} */ kind) => `${userId}|${date}|${a.id ?? a.title}|${kind}`;
    // the break before it: where to go now
    if (leave != null && nowMin >= leave && nowMin <= leave + 1 && !told.has(key('break'))) {
      told.add(key('break'));
      const left = a.start - leave;
      await notify(userId, 'student', left > lead
        ? { title: '쉬는 시간 · 라운지 또는 스퀘어로', body: `${a.title} ${hm(a.start)} 시작 · ${hm(a.start - lead)}에 학원으로 출발해요${how ? ` · ${how}` : ''}`, tag: `leave-${date}-${a.start}` }
        : { title: '학원으로 출발', body: `${a.title} ${hm(a.start)} 시작${how ? ` · ${how}` : ''}`, tag: `leave-${date}-${a.start}` });
    }
    // when it is time to leave: the way there and 5 minutes to get out
    if (a.start - nowMin <= lead && a.start - nowMin >= lead - 2 && !told.has(key('go'))) {
      told.add(key('go'));
      await notify(userId, 'student', { title: '학원 갈 시간', body: `${a.title} ${hm(a.start)} 시작 · ${how ? `${how} · ` : ''}지금 출발해요`, tag: `leave-${date}-${a.start}` });
    }
  }
}

export function startAcademyLeave() {
  const job = cron.schedule('* 7-23 * * *', async () => {
    for (const userId of await users().catch(() => [])) await leaveFor(userId).catch((err) => logger.warn({ userId, err: err.message }, 'academy leave failed'));
    if (told.size > 5000) told.clear();
  }, { timezone: 'Asia/Seoul' });
  return { stop: () => job.stop() };
}
