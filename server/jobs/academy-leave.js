// @ts-check
/**
 * 나갈 시간 알림, on the minute, for a 학원 and for a 밥 약속 (any plan with 밥·식사·약속 in its name). Inside a 교시
 * nobody goes out, so the time to go is the latest break at or before (class − the way there):
 *   - 5 minutes before that: "곧 나가요"
 *   - at it: "지금 나가요" (when it comes early because of a 교시, the rest is spent in the 라운지 or 스퀘어 and a
 *     last "출발" comes when the way there begins)
 * Sent to the student app (and so the kiosk's popups), once each.
 */
import cron from 'node-cron';
import { many } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { notify } from '../lib/push.js';
import { todayKST } from '../lib/dates.js';
import { getUser, userSettings } from '../lib/accounts.js';

const told = new Set();
const hm = (/** @type {number} */ m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const isMealPlan = (/** @type {any} */ b) => /밥|식사|약속/.test(String(b.title ?? ''));
export const isOuting = (/** @type {any} */ b) => b.kind !== 'task' && !b.cancelled && b.start != null
  && (b.category === '학원' || ((b.kind === 'change' || b.kind === 'recurring') && isMealPlan(b)));

async function users() {
  const rows = await many(`SELECT DISTINCT user_id FROM recurring_events WHERE category IN ('학원','academy')
    UNION SELECT DISTINCT user_id FROM weekly_schedule_entries WHERE date >= (now() AT TIME ZONE 'Asia/Seoul')::date - 1`);
  return rows.map((r) => r.user_id);
}

/** When to go for one outing: { go, leave, early, lead, how } in minutes since midnight. */
export async function leavePlan(/** @type {any} */ b, /** @type {any} */ settings) {
  const meal = b.category !== '학원' && isMealPlan(b);
  const { routeTo, leadMinutes } = await import('../lib/route.js');
  const way = b.location || !meal ? await routeTo(b.location || b.title).catch(() => null) : null;
  // a 밥 약속 with no place: 5 minutes to get out
  const lead = way ? leadMinutes(way) : meal ? 5 : 15;
  const how = way ? (way.walk > 35 && way.car ? `차로 ${way.car}분` : `걸어서 ${way.walk}분`) : '';
  const { entryRules } = await import('../lib/entry.js');
  const rules = entryRules(settings);
  const go = b.start - lead;
  // the latest minute one may go out, told at the start of its break (the 교시's end, :50), not at its last minute
  let leave = rules.lastExit(go, go - 120);
  const ends = rules.times.map(([, e]) => e).filter((e) => e <= leave);
  const breakStart = ends.length ? Math.max(...ends) : null;
  if (breakStart != null && !rules.times.some(([a]) => a >= breakStart && a < leave)) leave = breakStart;
  return { meal, go, leave, early: go - leave, lead, how, way };
}

/**
 * 학원과 학원 사이: when one 학원 class ends and another comes later today, whether going back to the 독서실 between
 * them is worth it — the way back, the first time one may come in (not inside a 교시), and the latest break to leave
 * again for the next one. 20 minutes there or more: go; less: straight on. Told once, as the class ends.
 */
export async function betweenPlan(/** @type {any} */ b1, /** @type {any} */ b2, /** @type {any} */ settings) {
  const { routeTo, travelOf } = await import('../lib/route.js');
  const back = await routeTo(b1.location || b1.title).catch(() => null);
  const travel = back ? travelOf(back) : 15;
  const { entryRules } = await import('../lib/entry.js');
  const rules = entryRules(settings);
  const enter = rules.firstEnter(b1.end + travel);
  const p2 = await leavePlan(b2, settings);
  const stay = p2.leave - enter;
  return { travel, enter, leave: p2.leave, stay, go: stay >= 20 };
}

async function betweenClasses(/** @type {string} */ userId, /** @type {string} */ date, /** @type {any[]} */ blocks, /** @type {number} */ nowMin, /** @type {any} */ settings) {
  const classes = blocks.filter((b) => b.kind !== 'task' && !b.cancelled && b.category === '학원' && b.start != null && b.end != null).sort((a, b) => a.start - b.start);
  for (let i = 0; i < classes.length - 1; i++) {
    const b1 = classes[i], b2 = classes[i + 1];
    if (!(nowMin >= b1.end && nowMin <= b1.end + 1) || b2.start <= b1.end) continue;
    const key = `${userId}|${date}|${b1.id ?? b1.title}|${b1.end}|between`;
    if (told.has(key)) continue;
    told.add(key);
    const p = await betweenPlan(b1, b2, settings);
    await notify(userId, 'student', p.go
      ? { title: `스카 갈 수 있어요 · ${p.stay}분`, body: `${hm(p.enter)} 입실 · ${hm(p.leave)}에 ${b2.title}(으)로 출발 · ${hm(b2.start)} 시작`, tag: `between-${date}-${b1.end}` }
      : { title: `바로 ${b2.title}(으)로`, body: `스카 들르면 ${Math.max(0, p.stay)}분뿐 · ${hm(b2.start)} 시작`, tag: `between-${date}-${b1.end}` });
  }
}

export async function leaveFor(/** @type {string} */ userId, now = Date.now()) {
  const date = todayKST();
  const k = new Date(now + 9 * 3600e3);
  const nowMin = k.getUTCHours() * 60 + k.getUTCMinutes();
  const { busyForRange } = await import('../routes/schedule.js');
  const { days } = await busyForRange(userId, date, date, { external: false });
  const blocks = /** @type {any[]} */ (days)[0]?.blocks ?? [];
  const settings0 = userSettings(await getUser(userId));
  await betweenClasses(userId, date, blocks, nowMin, settings0).catch((err) => logger.warn({ userId, err: err.message }, 'between-classes notice failed'));
  const soon = blocks.filter((b) => isOuting(b) && b.start > nowMin && b.start - nowMin <= 180);
  if (!soon.length) return;
  const settings = settings0;
  const { whereNow } = await import('../lib/greenlamp.js');
  const where = await whereNow(userId).catch(() => null);
  const away = where?.place === 'out';
  for (const b of soon) {
    const p = await leavePlan(b, settings);
    const key = (/** @type {string} */ kind) => `${userId}|${date}|${b.id ?? b.title}|${b.start}|${kind}`;
    const what = p.meal ? b.title : `${b.title}`;
    const tag = `leave-${date}-${b.start}`;
    const at = (/** @type {number} */ t) => nowMin >= t && nowMin <= t + 1;
    const once = async (/** @type {string} */ kind, /** @type {any} */ msg) => { if (told.has(key(kind))) return; told.add(key(kind)); await notify(userId, 'student', { ...msg, tag }); };
    // already out of the 독서실: one word when it is time, nothing about breaks
    if (away) {
      if (at(p.go)) await once('go', { title: p.meal ? `${what} · 나갈 시간` : '학원 갈 시간', body: `${hm(b.start)} 시작${p.how ? ` · ${p.how}` : ''}` });
      continue;
    }
    if (at(p.leave - 5)) await once('soon', { title: `5분 뒤 나가요 · ${what}`, body: `${hm(p.leave)}에 나가요 · ${hm(b.start)} 시작${p.how ? ` · ${p.how}` : ''}` });
    if (at(p.leave)) {
      await once('leave', p.early > 10
        // time to wait before going: the 라운지 or 스퀘어 (the kiosk says the same)
        ? { title: p.meal ? `지금 나가요 · ${what}` : '쉬는 시간 · 라운지 또는 스퀘어로', body: `라운지 또는 스퀘어 · ${hm(p.go)}에 ${p.meal ? '출발' : '학원으로 출발'} · ${hm(b.start)} 시작` }
        : { title: p.meal ? `지금 나가요 · ${what}` : '바로 학원으로', body: `${hm(b.start)} 시작${p.how ? ` · ${p.how}` : ''}` });
    }
    if (p.early > 10 && at(p.go)) await once('go', { title: p.meal ? `${what} · 출발` : '학원 갈 시간', body: `${hm(b.start)} 시작${p.how ? ` · ${p.how}` : ''} · 지금 출발해요` });
  }
}

export function startAcademyLeave() {
  const job = cron.schedule('* 6-23 * * *', async () => {
    for (const userId of await users().catch(() => [])) await leaveFor(userId).catch((err) => logger.warn({ userId, err: err.message }, 'leave notice failed'));
    if (told.size > 5000) told.clear();
  }, { timezone: 'Asia/Seoul' });
  return { stop: () => job.stop() };
}
