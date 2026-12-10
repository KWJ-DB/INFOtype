// @ts-check
/**
 * 워치로 보는 하루: the phone is handed in at the 독서실, so the student's watch (the 학생 앱's notifications) tells
 * the day as it goes, on the minute:
 *   - 교시 시작: which 교시, what is planned in it (when no task starts right then; that one has its own notice)
 *   - 쉬는 시간: how long, what comes next, the day's study so far
 *   - 할 일 끝: the task's time is up and what is next
 *   - 마무리 (23:50, once 15교시 is judged): 공부·과목, 의무 교시 each, 자리 비움, 한 일·못 한 일, 내일
 * In detail (the student reads it all on the wrist): where they sit, how each 교시 went minute by minute, what is next.
 * Nothing about the 독서실 when the student is known to be out of it.
 */
import cron from 'node-cron';
import { many, one } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { notify } from '../lib/push.js';
import { todayKST } from '../lib/dates.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { periodNo } from '../lib/managed.js';

const told = new Set();
const mins = (/** @type {string} */ t) => Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3, 5));
const hm = (/** @type {number} */ m) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const dur = (/** @type {number} */ m) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);
const clean = (/** @type {string} */ t) => String(t).replace(/\s*\((?:남은\s*\d+분|\d+\/\d+)\)/g, '');

export async function watchDay(/** @type {string} */ userId, now = Date.now()) {
  const settings = userSettings(await getUser(userId));
  const reset = Number(settings.dayResetHour ?? 4);
  const date = todayKST(reset);
  const k = new Date(now + 9 * 3600e3);
  let nowMin = k.getUTCHours() * 60 + k.getUTCMinutes();
  if (nowMin < reset * 60) nowMin += 1440;
  const once = async (/** @type {string} */ key, /** @type {any} */ msg) => {
    const id = `${userId}|${date}|${key}`;
    if (told.has(id)) return;
    told.add(id);
    await notify(userId, 'student', { ...msg, tag: msg.tag ?? `watch-${key}` });
  };
  const { busyForRange } = await import('../routes/schedule.js');
  const { days } = await busyForRange(userId, date, date, { external: false });
  const blocks = /** @type {any[]} */ (days)[0]?.blocks ?? [];
  const tasks = blocks.filter((b) => b.kind === 'task' && b.start != null && b.end != null).sort((a, b) => a.start - b.start);
  const times = /** @type {[string, string][]} */ (settings.managed?.on ? settings.managed.times ?? [] : []);
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  // 의무 교시 (그린램프 개별 학습 시간표): not being there is a 벌점
  const dutySrc = settings.managed?.duty ?? settings.managed?.days;
  const ticked = new Set((dutySrc?.[wd] ?? dutySrc?.[String(wd)] ?? []).map(Number));
  const busyAt = (/** @type {number} */ s, /** @type {number} */ e) => blocks.some((b) => ['lesson', 'lunch', 'recurring', 'change'].includes(b.kind) && !b.cancelled && !/밀린|딜레이/.test(String(b.title || '')) && b.start != null && Math.min(e, b.end) - Math.max(s, b.start) >= (e - s) / 2);
  const studied = async () => Number((await one('SELECT COALESCE(sum(minutes),0)::int AS m FROM study_sessions WHERE user_id=$1 AND date=$2', [userId, date]).catch(() => null))?.m ?? 0);
  const goal = Number(settings.dailyStudyGoal) || 180;
  const { whereNow } = await import('../lib/greenlamp.js');
  const out = (await whereNow(userId).catch(() => null))?.place === 'out';

  // 식사 시간: the meal the schedule worked out (in the timetable's lunch or dinner break, or right after a 학원 when that
  // break is taken). At its start: go eat, and be back by the next 교시; ten minutes before that 교시: come back.
  for (const m of blocks.filter((x) => x.kind === 'meal' && x.start != null)) {
    const nextP = times.map((t, k) => ({ k, s: mins(t[0]) })).find((t) => t.s >= m.end) ?? null;
    const back = nextP ? nextP.s : m.end;
    const no = nextP ? periodNo(times, nextP.k + 1) : null;
    if (nowMin === m.start && !out) await once(`meal-out-${m.id}`, { title: `${m.title} 시간 · 밥 먹으러 나가요`, body: `${hm(back)}까지 돌아와요${no ? ` · 다음 ${no}교시` : ''}` });
    if (nextP && nowMin === back - 10) await once(`meal-back-${m.id}`, { title: `10분 뒤 ${no}교시`, body: `${hm(back)} 시작 · 돌아올 시간이에요` });
  }
  // 의무 교시, 15 minutes before, while not at the 독서실 (and not at school or a 학원 then)
  if (out) {
    for (const n of ticked) {
      const t = times[n - 1];
      if (!t) continue;
      const s = mins(t[0]), e = mins(t[1]);
      if (nowMin === s - 15 && !busyAt(s, e)) await once(`duty-${n}`, { title: `15분 뒤 ${periodNo(times, n)}교시 의무`, body: `${hm(s)}까지 입실 · 안 가면 벌점` });
    }
  }
  // where the student sits now, said in the notices (클래스룸1 C.S05 / 스퀘어 G36)
  const w = /** @type {any} */ (await whereNow(userId).catch(() => null));
  const here = w ? (w.place === 'desk' ? [w.homeRoom || w.room, w.home || w.seat].filter(Boolean).join(' ') : w.place === 'square' ? `스퀘어 ${w.seat}` : w.place === 'other' ? [w.room, w.seat].filter(Boolean).join(' ') : w.place === 'lounge' ? '라운지' : '') : '';
  const left = () => tasks.filter((t) => !t.completed && t.start >= nowMin);
  if (!out) {
    for (let i = 0; i < times.length; i += 1) {
      const n = i + 1, s = mins(times[i][0]), e = mins(times[i][1]);
      const inside = tasks.filter((t) => t.start < e && t.end > s && !t.completed);
      const no = periodNo(times, n);
      const kind = ticked.has(n) ? '의무' : '자율';
      // 교시 시작: which, 의무 or 자율, where, and every task in it with its time
      if (nowMin === s) {
        await once(`p${n}`, {
          title: `${no}교시 시작 · ${kind}`,
          body: [`${hm(s)}–${hm(e)}`, here, ...inside.map((t) => `${hm(Math.max(t.start, s))}–${hm(Math.min(t.end, e))} ${clean(t.title)}`)].filter(Boolean).join('\n'),
        });
      }
      // 교시 끝 / 쉬는 시간: how the 교시 went (착석 where, or 라운지 / 부재), what comes next, the day so far.
      // Worked out a minute ahead and sent on the very second the 교시 ends; the look at the end itself is the fallback
      if (nowMin === e - 1 || nowMin === e) {
        const early = nowMin === e - 1;
        const next = times.slice(i + 1).map((x, j) => ({ n: n + 1 + j, s: mins(x[0]), e: mins(x[1]) })).find((x) => x.s >= e);
        const gap = next ? next.s - e : 0;
        const nextTask = tasks.find((t) => t.start >= e && !t.completed);
        const m = await studied();
        const { managedDay } = await import('../lib/managed.js');
        const row = /** @type {any} */ ((await managedDay(userId, date, { settings, now: Date.now() }).catch(() => [])).find((/** @type {any} */ x) => x.n === n));
        const how = row ? (row.sat ? `${row.seat ? `${row.seat} ` : ''}착석` : row.lounge || '부재') : '';
        const track = row?.track?.length > 1 ? row.track.map((/** @type {any} */ x) => `${x.from}–${x.to} ${x.what}`).join('\n') : '';
        const note = {
          title: `${no}교시 끝${how ? ` · ${how}` : ''}${next && gap <= 30 ? ` · 쉬는 시간 ${gap}분` : ''}`,
          body: [
            track,
            row && row.studied ? `이번 교시 공부 ${dur(row.studied)}` : '',
            next ? `다음 ${periodNo(times, next.n)}교시 ${hm(next.s)} · ${ticked.has(next.n) ? '의무' : '자율'}` : '',
            nextTask ? `다음 할 일 ${hm(nextTask.start)} ${clean(nextTask.title)}` : '',
            `오늘 공부 ${dur(m)} / ${dur(goal)} · 남은 할 일 ${left().length}개`,
          ].filter(Boolean).join('\n'),
        };
        if (early) { const wait = 60_000 - (Date.now() % 60_000); setTimeout(() => { void once(`b${n}`, note).catch(() => undefined); }, wait); }
        else await once(`b${n}`, note);
      }
    }
  }
  // 할 일 끝
  for (const t of tasks) {
    if (t.completed || nowMin !== t.end) continue;
    const next = tasks.find((x) => x.start >= t.end && x.id !== t.id && !x.completed);
    await once(`t${t.id}`, { title: `${clean(t.title)} 끝`, body: next ? `다음 ${hm(next.start)} ${clean(next.title)}` : '키오스크에서 완료 체크' });
  }
  // 마무리 at 23:50, once 15교시 is over and judged (착석 or 부재): the whole day in detail
  if (nowMin === 23 * 60 + 50) {
    const all = blocks.filter((b) => b.kind === 'task');
    const done = all.filter((b) => b.completed);
    const undone = all.filter((b) => !b.completed);
    const m = await studied();
    const { managedDay } = await import('../lib/managed.js');
    // judged as at the 교시's end (the job's minute may start a moment early)
    const md = /** @type {any[]} */ (await managedDay(userId, date, { settings, now: Math.max(Date.now(), now) }).catch(() => []));
    const word = (/** @type {any} */ p) => (p.sat ? `${p.seat ? `${p.seat} ` : ''}착석` : p.status === 'school' ? '학교' : p.status === 'away' ? (p.note || '일정') : p.lounge || '부재');
    const dutyRows = md.filter((p) => !p.error && ticked.has(p.n));
    const freeSat = md.filter((p) => !p.error && !ticked.has(p.n) && p.sat).length;
    const subj = await many(`SELECT coalesce(nullif(subject,''),'기타') AS subject, sum(minutes)::int AS minutes FROM study_sessions WHERE user_id=$1 AND date=$2 GROUP BY 1 ORDER BY 2 DESC`, [userId, date]).catch(() => []);
    const cafe = Number((await one(`SELECT COALESCE(sum(minutes),0)::int AS m FROM cafe_visits WHERE user_id=$1 AND date=$2`, [userId, date]).catch(() => null))?.m ?? 0);
    const { seatLog } = await import('../routes/kiosk.js');
    const start = Date.parse(`${date}T00:00:00+09:00`) + reset * 3600e3;
    const log = /** @type {any[]} */ (await seatLog(userId, start, start + 86400e3).catch(() => []));
    const aways = log.filter((x) => x.kind === 'away' && !['쉬는 시간', '라운지', '스퀘어'].includes(String(x.reason || '')));
    const { addDays } = await import('../lib/dates.js');
    const tmr = addDays(date, 1);
    const { days: next } = await busyForRange(userId, tmr, tmr, { external: false }).catch(() => ({ days: /** @type {any[]} */ ([]) }));
    const first = (/** @type {any[]} */ (next)[0]?.blocks ?? []).filter((x) => x.start != null && !x.cancelled && ['lesson', 'recurring', 'change', 'task'].includes(x.kind)).sort((x, y) => x.start - y.start).slice(0, 4);
    const sat = dutyRows.filter((p) => p.sat).length;
    await once('night', {
      title: `오늘 마무리 · 공부 ${dur(m)} · 할 일 ${done.length}/${all.length}${dutyRows.length ? ` · 의무 ${sat}/${dutyRows.length}` : ''}`,
      body: [
        `목표 ${dur(goal)}의 ${Math.round((m / goal) * 100)}% · 독서실 ${dur(cafe)}`,
        subj.length ? `과목 ${subj.slice(0, 5).map((x) => `${x.subject} ${dur(x.minutes)}`).join(', ')}` : '',
        dutyRows.length ? `의무 ${dutyRows.map((p) => `${p.no ?? p.n}교시 ${word(p)}`).join(', ')}` : '',
        freeSat ? `자율 교시 착석 ${freeSat}개` : '',
        `자리 비움 ${aways.length}번`,
        done.length ? `한 일 ${done.map((t) => clean(t.title)).slice(0, 6).join(', ')}` : '',
        undone.length ? `못 한 일 ${undone.map((t) => clean(t.title)).slice(0, 6).join(', ')}` : '',
        first.length ? `내일 ${first.map((x) => `${hm(x.start)} ${clean(x.title)}`).join(', ')}` : '',
      ].filter(Boolean).join('\n'),
    });
  }
}

export async function studyWatchTick() {
  const users = (await many('SELECT DISTINCT user_id FROM push_subscriptions WHERE parent_link_id IS NULL').catch(() => [])).map((r) => r.user_id);
  for (const u of users) await watchDay(u).catch((err) => logger.warn({ userId: u, err: err.message }, 'study watch failed'));
  if (told.size > 20000) told.clear();
}

export function startStudyWatch() {
  const job = cron.schedule('* 0,1,6-23 * * *', studyWatchTick, { timezone: 'Asia/Seoul' });
  return { stop: () => job.stop() };
}
