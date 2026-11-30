// @ts-check
import { many, one } from '../db/pool.js';
import { addDays, todayKST } from './dates.js';
import { getUser, userSettings } from './accounts.js';

/** 받침 → the right particle (은/는, 이/가, 을/를, 으로/로, 이에요/예요). */
const jong = (/** @type {string} */ w) => { const c = w.trim().slice(-1).charCodeAt(0); if (c < 0xac00 || c > 0xd7a3) return /[013678]$/.test(w) ? 1 : 0; const j = (c - 0xac00) % 28; return j === 0 ? 0 : j === 8 ? 2 : 1; };
const j = (/** @type {string} */ w, /** @type {'은'|'이'|'을'|'으로'|'이에요'} */ p) => {
  const b = jong(w);
  const pick = { 은: ['는', '은', '은'], 이: ['가', '이', '이'], 을: ['를', '을', '을'], 으로: ['로', '으로', '로'], 이에요: ['예요', '이에요', '이에요'] }[p];
  return w + pick[b];
};
const words = (/** @type {number} */ m) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);

async function dayOf(/** @type {string} */ userId) {
  const { withDefaults } = await import('../routes/me.js');
  const settings = withDefaults(userSettings(await getUser(userId)));
  return { today: todayKST(Number(settings.dayResetHour ?? 4)), goal: Number(settings.dailyStudyGoal) || 180 };
}

/**
 * 학습 조언 at the day's end: read from the last two weeks (time, subjects, what was left undone, when), a few
 * plain lines on what to do more of, less of, and how to plan tomorrow.
 * @param {string} userId
 */
export async function advice(userId, mode = 'night') {
  const d0 = await dayOf(userId);
  const goal = d0.goal;
  // in the morning the advice reads yesterday (and "tomorrow" is today)
  const today = mode === 'morning' ? addDays(d0.today, -1) : d0.today;
  const from14 = addDays(today, -13);
  const from7 = addDays(today, -6);
  const [daily, subjNow, subjPrev, misses, tomorrowTasks, away] = await Promise.all([
    many(`SELECT date::text AS d, sum(minutes)::int AS m FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 GROUP BY date`, [userId, from14, today]),
    many(`SELECT coalesce(nullif(subject,''),'기타') AS s, sum(minutes)::int AS m FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 GROUP BY 1`, [userId, from7, today]),
    many(`SELECT coalesce(nullif(subject,''),'기타') AS s, sum(minutes)::int AS m FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 GROUP BY 1`, [userId, addDays(from7, -7), addDays(from7, -1)]),
    // not done by their time, the last two weeks: what kind, and at what hour
    many(`SELECT coalesce(nullif(t.category,''),'기타') AS c, t.start_time::text AS st FROM tasks t
           WHERE t.user_id=$1 AND ((t.due_date BETWEEN $2 AND $3 AND NOT t.completed AND NOT t.dropped)
              OR t.id IN (SELECT task_id FROM task_checks WHERE user_id=$1 AND result='missed' AND date BETWEEN $2 AND $3))`, [userId, from14, addDays(today, -1)]).catch(() => []),
    many(`SELECT coalesce(sum(duration_minutes),0)::int AS m, count(*)::int AS n FROM tasks WHERE user_id=$1 AND due_date=$2 AND NOT completed AND NOT dropped`, [userId, addDays(today, 1)]),
    many(`SELECT kind, at FROM kiosk_seat WHERE user_id=$1 AND at >= now() - interval '20 hours' AND (reason IS NULL OR reason NOT IN ('쉬는 시간', '퇴실')) ORDER BY at`, [userId]).catch(() => []),
  ]);
  const by = new Map(daily.map((r) => [r.d, r.m]));
  const todayMin = by.get(today) ?? 0;
  const week = Array.from({ length: 7 }, (_, i) => by.get(addDays(today, -i)) ?? 0);
  const avg = Math.round(week.reduce((a, b) => a + b, 0) / 7);
  const met = week.filter((m) => m >= goal).length;
  /** @type {{ kind: 'more' | 'less' | 'plan' | 'good', text: string }[]} */
  const out = [];

  // time against the goal
  if (todayMin >= goal && met >= 5) out.push({ kind: 'good', text: `이번 주 ${met}일 목표 달성, 목표를 ${j(words(Math.round((goal + 30) / 10) * 10), '으로')} 올려도 돼요.` });
  else if (avg < goal) out.push({ kind: 'plan', text: `평균이 목표보다 ${words(goal - avg)} 적어요. 내일은 30분 일찍 시작해요.` });
  else if (todayMin < goal) out.push({ kind: 'more', text: `오늘은 목표보다 ${words(goal - todayMin)} 덜 했어요.` });

  // subjects: the biggest drop against last week, and one taking too much of the time
  const prev = new Map(subjPrev.map((r) => [r.s, r.m]));
  const total = subjNow.reduce((a, r) => a + r.m, 0);
  const drops = subjPrev.map((r) => ({ s: r.s, d: r.m - (subjNow.find((x) => x.s === r.s)?.m ?? 0) })).filter((x) => x.s !== '기타' && x.d >= 30).sort((a, b) => b.d - a.d);
  if (drops[0]) out.push({ kind: 'more', text: `${j(drops[0].s, '이')} 지난주보다 줄었어요. 내일 ${words(Math.min(60, Math.round(drops[0].d / 5 / 10) * 10 || 20))} 더.` });
  const top = [...subjNow].sort((a, b) => b.m - a.m)[0];
  if (top && total >= 180 && top.m / total >= 0.55 && top.s !== '기타') out.push({ kind: 'less', text: `${j(top.s, '이')} ${Math.round((top.m / total) * 100)}%로 많아요. 다른 과목도 챙겨요.` });
  const fresh = subjNow.filter((r) => !prev.has(r.s) && r.m >= 60 && r.s !== '기타')[0];
  if (fresh && out.length < 4) out.push({ kind: 'good', text: `${j(fresh.s, '을')} 새로 시작했어요. 이어가요.` });

  // what is left undone, and when
  const missByCat = new Map();
  let late = 0;
  for (const r of misses) { missByCat.set(r.c, (missByCat.get(r.c) ?? 0) + 1); if (r.st && Number(r.st.slice(0, 2)) >= 22) late++; }
  const worst = [...missByCat.entries()].sort((a, b) => b[1] - a[1])[0];
  if (worst && worst[1] >= 3) out.push({ kind: 'plan', text: `${worst[0] === '기타' ? '할 일' : `${worst[0]} 할 일`}을 자주 못 끝내요. 시간을 넉넉히 잡아요.` });
  if (late >= 3 && late >= misses.length / 2) out.push({ kind: 'plan', text: `밤 10시 이후 할 일을 자주 못 끝내요. 무거운 건 저녁 전으로.` });

  // away from the seat today
  let awayMin = 0;
  for (let i = 0; i < away.length; i++) {
    if (away[i].kind !== 'away') continue;
    const back = away.slice(i + 1).find((x) => x.kind === 'seated');
    if (back) awayMin += Math.round((new Date(back.at).getTime() - new Date(away[i].at).getTime()) / 60000);
  }
  if (awayMin >= 40) out.push({ kind: 'less', text: `쉬는 시간 말고 ${words(awayMin)} 자리를 비웠어요.` });

  // tomorrow
  const t = tomorrowTasks[0];
  if (t && t.m > Math.max(avg, 60) * 1.2) out.push({ kind: 'plan', text: `내일 할 일이 ${j(words(t.m), '으로')} 많아요. 짧은 것부터 끝내요.` });

  // 집중도 (asked at each task's end): the hours it goes best and worst
  const { focusHours } = await import('./focusHours.js');
  const fh = await focusHours(userId).catch(() => null);
  if (fh?.best) out.push({ kind: 'plan', text: `집중이 잘 되는 시간은 ${fh.best.from}–${fh.best.to}시예요. 어려운 할 일은 이때 해요.` });
  if (fh?.worst) out.push({ kind: 'less', text: `${fh.worst.from}–${fh.worst.to}시에는 집중이 덜 돼요. 가벼운 할 일로 채워요.` });
  if (!out.length) out.push({ kind: 'good', text: '오늘 계획대로 잘 했어요. 내일도 같은 흐름으로 가요.' });
  const { paceToday } = await import('./pace.js');
  const lines = out.slice(0, 6).map((l) => (mode === 'morning' ? { ...l, text: l.text.replace(/내일/g, '오늘').replace(/^오늘은 목표보다/, '어제는 목표보다').replace(/^쉬는 시간 말고/, '어제 쉬는 시간 말고') } : l));
  return { today, todayMin, avg, goal, met, lines, pace: await paceToday(userId) };
}

/**
 * 아침 8:55: today in a few lines (what, when, the 학원, the homework), and how yesterday went.
 * @param {string} userId
 */
export async function morning(userId) {
  const { today, goal } = await dayOf(userId);
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const [tasks, academies, yesterday, missedY] = await Promise.all([
    many(`SELECT title, to_char(start_time::time, 'HH24:MI') AS at, duration_minutes AS m, material_range AS range FROM tasks
           WHERE user_id=$1 AND due_date=$2 AND NOT completed AND NOT dropped ORDER BY start_time::time NULLS LAST LIMIT 30`, [userId, today]),
    many(`SELECT e.title, to_char(e.start_time::time, 'HH24:MI') AS at, to_char(e.end_time::time, 'HH24:MI') AS until FROM recurring_events e
           WHERE e.user_id=$1 AND e.category='학원' AND e.weekday=$2
             AND (e.valid_from IS NULL OR e.valid_from <= $3) AND (e.valid_until IS NULL OR e.valid_until >= $3)
             AND NOT EXISTS (SELECT 1 FROM weekly_schedule_entries w WHERE w.user_id=e.user_id AND w.date=$3 AND w.category='휴강'
                              AND w.start_time::time < e.end_time::time AND w.end_time::time > e.start_time::time)
           ORDER BY e.start_time`, [userId, dow, today]).catch(() => []),
    one(`SELECT coalesce(sum(minutes),0)::int AS m FROM study_sessions WHERE user_id=$1 AND date=$2`, [userId, addDays(today, -1)]),
    one(`SELECT count(*)::int AS n FROM tasks WHERE user_id=$1 AND due_date=$2 AND NOT completed AND NOT dropped`, [userId, addDays(today, -1)]),
  ]);
  const minutes = tasks.reduce((a, t) => a + Number(t.m || 0), 0);
  // 준비물 for today still not in the bag (packing them in the morning is fine)
  const { suppliesFor } = await import('../routes/daily.js');
  const supplies = (/** @type {any[]} */ (await suppliesFor(userId, today).catch(() => []))).filter((x) => !x.packed).map((x) => ({ title: x.title, items: (x.items ?? []).filter((/** @type {any} */ i) => !i.packed).map((/** @type {any} */ i) => i.name) }));
  return { today, goal, tasks, academies, minutes, supplies, yesterday: yesterday?.m ?? 0, missedYesterday: missedY?.n ?? 0 };
}

/**
 * 변경사항 at the day's end: what was changed by itself today (homework time learned, work moved on, X kept).
 * @param {string} userId
 */
export async function changes(userId) {
  const { today } = await dayOf(userId);
  const { paceToday } = await import('./pace.js');
  const [pace, moved, missed] = await Promise.all([
    paceToday(userId),
    many(`SELECT DISTINCT ON (c.task_id) c.title, c.note FROM task_checks c WHERE c.user_id=$1 AND c.result='moved' AND c.created_at > now() - interval '20 hours' ORDER BY c.task_id, c.created_at DESC`, [userId]).catch(() => []),
    many(`SELECT title FROM task_checks WHERE user_id=$1 AND result='missed' AND date=$2 ORDER BY created_at`, [userId, today]).catch(() => []),
  ]);
  /** @type {{ kind: 'time' | 'moved' | 'missed', text: string }[]} */
  const out = [];
  for (const p of pace) out.push({ kind: 'time', text: `${p.title} ${p.from_min}분 → ${p.to_min}분 (${p.reason})` });
  for (const m of moved) out.push({ kind: 'moved', text: `${m.title} · ${m.note || '다음으로 옮김'}` });
  for (const m of missed) out.push({ kind: 'missed', text: `${m.title} · 시간 안에 못 함` });
  return out;
}
