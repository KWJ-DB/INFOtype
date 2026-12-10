// @ts-check
/**
 * 학부모 확인: a read-only page opened by a link the student makes (no sign-in). It shows, day by day, what was
 * planned and when, whether it was done at its time (X kept), the study café's in and out times worked out from
 * 그린램프, and the time studied. Parents can turn on notifications for it.
 * Also the student's own web push sign-up.
 */
import { seatVer, seatWait } from '../lib/seatBus.js';
import { config } from '../config.js';
import { subscribe as subscribeLive, emit, waitLiveSequence } from '../lib/live.js';
import { Router } from 'express';
import { exec, many, one } from '../db/pool.js';
import { randomToken, uuid } from '../lib/crypto.js';
import { addDays, todayKST } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zDate, zInt, zText, zTimeOrNull } from '../lib/validate.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { notify, subscribe, unsubscribe, vapid } from '../lib/push.js';
import { APPROVER_COOKIE, addApprover, codeMatches, decide, isApprover, makeMoveCode } from '../lib/plans.js';
import { busyForRange } from './schedule.js';
import { academicEvents } from './school.js';
import { currentSeat, loungeIfNotAtDesk, seatLog, seatedNow, startWatch, stopWatch, watchFrame } from './kiosk.js';
import { managedDay, pendingReasons, setReason } from '../lib/managed.js';
import { groupOf } from './calendar.js';
import { MASTERED } from './vocab.js';
import { withDefaults } from './me.js';
import { logger } from '../lib/logger.js';
import { chatList, chatPhoto, chatSend } from './chat.js';
import { smallUpload } from '../middleware.js';

const zSub = z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }), app: z.enum(['site', 'student', 'kiosk']).optional(), home: z.string().max(120).optional() });

/* the student (signed in) ----------------------------------------------------------------- */
export const studentRoutes = Router();
studentRoutes.get('/push/key', async (_req, res) => { res.json({ key: (await vapid()).publicKey }); });
studentRoutes.post('/push/subscribe', async (req, res) => {
  await subscribe(req.session.userId, null, parse(zSub, req.body));
  res.json({ ok: true });
});
studentRoutes.post('/push/unsubscribe', async (req, res) => {
  const b = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
  await exec('DELETE FROM push_subscriptions WHERE endpoint=$1 AND user_id=$2', [b.endpoint, req.session.userId]);
  res.json({ ok: true });
});
studentRoutes.post('/push/test', async (req, res) => {
  const { notify } = await import('../lib/push.js');
  res.json({ sent: await notify(req.session.userId, 'student', { title: 'CheckIn', body: '알림이 켜졌어요.', tag: 'test' }) });
});

studentRoutes.get('/notices', async (req, res) => {
  const { noticesSince } = await import('../lib/push.js');
  res.setHeader('Cache-Control', 'no-store');
  res.json(await noticesSince(req.session.userId, 'student', typeof req.query.after === 'string' ? req.query.after : undefined));
});
/* 관리형 교시: today's periods, the missed ones still waiting for a reason, and giving one */
/**
 * 통합 리포트 (the student's own): the last 7, 14 or 30 days at once — 출석, 공부 against the goal, 할 일, 의무 교시
 * (착석 / 부재 / 라운지 / 스퀘어) and each day's 독서실 visits, from the same view the parents see.
 */
studentRoutes.get('/report', async (req, res) => {
  const days = [7, 14, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
  const v = /** @type {any} */ (await parentView(req.session.userId, days));
  const past = v.days.filter((/** @type {any} */ d) => d.date <= v.today);
  const goal = v.goalMinutes;
  let attend = 0, minutes = 0, goalDays = 0, tasks = 0, done = 0, duty = 0, sat = 0, missed = 0, noReason = 0, cafe = 0;
  for (const d of past) {
    if ((d.visits?.length ?? 0) > 0 || Number(d.studied || 0) > 0) attend += 1;
    minutes += Number(d.studied || 0);
    cafe += Number(d.cafe || 0);
    if (Number(d.studied || 0) >= goal) goalDays += 1;
    tasks += d.tasks.length; done += d.done;
    for (const p of d.managed ?? []) {
      if (p.error || p.duty === false) continue;
      if (!['done', 'missed', 'school', 'away'].includes(p.status)) continue;
      duty += 1;
      if (p.status === 'done') sat += 1;
      if (p.status === 'missed') { missed += 1; if (!p.reason) noReason += 1; }
    }
  }
  res.json({ today: v.today, goal, days: past, summary: { days: past.length, attend, minutes, cafe, goalDays, tasks, done, duty, sat, missed, noReason } });
});
studentRoutes.get('/managed/day', async (req, res) => {
  const user = await getUser(req.session.userId);
  const settings = withDefaults(userSettings(user));
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : todayKST(Number(settings.dayResetHour ?? 4));
  res.json(await managedDay(req.session.userId, date, { settings }));
});
studentRoutes.get('/managed/pending', async (req, res) => { res.json(await pendingReasons(req.session.userId)); });
studentRoutes.post('/managed/reason', async (req, res) => {
  const b = parse(z.object({ date: zDate, n: zInt(1, 30), reason: zText(200).min(1, '사유를 적어 주세요.') }), req.body);
  if (!(await setReason(req.session.userId, b.date, b.n, b.reason.trim()))) throw notFound('사유를 적을 교시가 아니에요.');
  res.json({ ok: true });
});
/** what changed among the requests, in one short line (polled often, so a decision shows at once) */
const requestState = async (/** @type {string} */ userId) => {
  const rows = await many(`SELECT id, status FROM plan_requests WHERE user_id=$1 AND (status IN ('pending','applied') OR decided_at > now() - interval '1 day') ORDER BY created_at`, [userId]);
  // and anything new the parents were told (a reason given, an X, a seat change …): the page is fetched again then
  const n = await one(`SELECT max(created_at)::text AS at FROM notices WHERE user_id=$1 AND audience='parents'`, [userId]).catch(() => null);
  const r = await one(`SELECT max(reason_at)::text AS at FROM managed_checks WHERE user_id=$1`, [userId]).catch(() => null);
  return { state: rows.map((x) => `${String(x.id).slice(0, 8)}:${x.status}`).join(',') + `|${n?.at ?? ''}|${r?.at ?? ''}`, pending: rows.filter((x) => x.status === 'pending').length };
};
studentRoutes.get('/plan-requests/state', async (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(await requestState(req.session.userId)); });
studentRoutes.get('/plan-requests', async (req, res) => {
  res.json(await many(`SELECT id, summary, status, result, created_at, decided_at FROM plan_requests WHERE user_id=$1 AND (status IN ('pending','applied') OR decided_at > now() - interval '14 days') ORDER BY created_at DESC LIMIT 50`, [req.session.userId]));
});
studentRoutes.post('/plan-requests/:id/cancel', async (req, res) => {
  await exec(`UPDATE plan_requests SET status='cancelled', decided_at=now() WHERE id=$1 AND user_id=$2 AND status='pending'`, [req.params.id, req.session.userId]);
  res.json({ ok: true });
});
studentRoutes.get('/parent-links', async (req, res) => {
  res.json(await many(`SELECT l.id, l.name, l.token, l.created_at, cardinality(l.approvers) AS approvers, (SELECT count(*)::int FROM push_subscriptions s WHERE s.parent_link_id=l.id) AS devices
    FROM parent_links l WHERE l.user_id=$1 ORDER BY l.created_at DESC`, [req.session.userId]));
});
studentRoutes.post('/parent-links', async (req, res) => {
  const b = parse(z.object({ name: zText(20).default('학부모') }), req.body ?? {});
  // one link for the parents: asking again gives the same one
  const have = await one('SELECT id, name, token, created_at FROM parent_links WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [req.session.userId]);
  if (have) return res.json(have);
  const row = await one('INSERT INTO parent_links(id, user_id, token, name) VALUES($1,$2,$3,$4) RETURNING id, name, token, created_at', [uuid(), req.session.userId, randomToken(24), b.name || '학부모']);
  res.status(201).json(row);
});
studentRoutes.delete('/parent-links/:id', async (req, res) => {
  const deleted = await one('DELETE FROM parent_links WHERE id=$1 AND user_id=$2 RETURNING token', [req.params.id, req.session.userId]);
  if (deleted?.token) linkCache.delete(deleted.token);
  res.json({ ok: true });
});

/* the parent (by link) --------------------------------------------------------------------- */
export const publicRoutes = Router();

/** Token resolution is reused across the parent page's frequent camera frame requests. */
const linkCache = new Map();
async function linkOf(/** @type {string} */ token) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) throw notFound('링크를 찾을 수 없어요.');
  const hit = linkCache.get(token);
  if (hit && Date.now() - hit.at < 30_000) return hit.link;
  const l = await one('SELECT id, user_id, name, approvers FROM parent_links WHERE token=$1', [token]);
  if (!l) { linkCache.delete(token); throw notFound('링크를 찾을 수 없어요.'); }
  if (linkCache.size > 1000) for (const [key, value] of linkCache) if (Date.now() - value.at > 30_000) linkCache.delete(key);
  linkCache.set(token, { at: Date.now(), link: l });
  return l;
}

const hmKST = (/** @type {Date} */ d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const hm = (/** @type {number} */ m) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** A week of days, newest first. */
/** The parents' page is asked often (several phones, every 20 seconds): the same view is kept for 10 seconds. */
/** @type {Map<string, { at: number, view: Promise<any> }>} */
const views = new Map();
function cachedView(/** @type {string} */ userId) {
  const hit = views.get(userId);
  if (hit && Date.now() - hit.at < 2_000 && process.env.NODE_ENV !== 'test') return hit.view;
  const view = parentView(userId).catch((e) => { views.delete(userId); throw e; });
  views.set(userId, { at: Date.now(), view });
  return view;
}

export async function parentView(/** @type {string} */ userId, days = 7) {
  const user = await getUser(userId);
  const settings = withDefaults(userSettings(user));
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  const from = addDays(today, -(days - 1));
  const [tasks, checks, visits, study, sessions, activeStudy, activeMaterial, v2Tasks, v2Unassigned] = await Promise.all([
    many(`SELECT id, title, due_date::text AS date, start_time, duration_minutes, completed, category FROM tasks
      WHERE user_id=$1 AND due_date BETWEEN $2 AND $3 AND NOT dropped AND title NOT LIKE '% 숙제 없음' ORDER BY due_date, start_time NULLS LAST`, [userId, from, today]),
    many(`SELECT task_id, title, date::text AS date, start_time, end_time, result, note FROM task_checks WHERE user_id=$1 AND date BETWEEN $2 AND $3 ORDER BY date, start_time NULLS LAST, created_at`, [userId, from, today]),
    many(`SELECT date::text AS date, entered_at, left_at, minutes, error_minutes FROM cafe_visits WHERE user_id=$1 AND date BETWEEN $2 AND $3 ORDER BY entered_at`, [userId, from, today]),
    many(`SELECT date::text AS date, COALESCE(sum(minutes),0)::int AS minutes FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 GROUP BY date`, [userId, from, today]),
    many(`SELECT task_id, started_at, ended_at FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2::date - 1 AND $3::date + 1`, [userId, from, today]),
    one(`SELECT subject, title, started_at, until, paused_at, paused_seconds FROM open_sittings WHERE user_id=$1 AND (until IS NULL OR until > now())`, [userId]).catch(() => null),
    one(`SELECT m.subject, m.title, s.started_at, NULL::timestamptz AS until, s.paused_at, s.paused_seconds
      FROM material_sessions s JOIN materials m ON m.id=s.material_id AND m.user_id=s.user_id
      WHERE s.user_id=$1 AND s.ended_at IS NULL ORDER BY s.started_at DESC LIMIT 1`, [userId]).catch(() => null),
    many(`SELECT id,title,planned_date::text AS date,start_time,duration_minutes,(status='completed') AS completed,task_kind AS category
      FROM task_items_v2 WHERE user_id=$1 AND origin<>'legacy' AND planned_date BETWEEN $2 AND $3
        AND status NOT IN ('cancelled','skipped') ORDER BY planned_date,start_time NULLS LAST`, [userId, from, addDays(today,7)]).catch(() => []),
    many(`SELECT id,title,duration_minutes,task_kind,deadline FROM task_items_v2
      WHERE user_id=$1 AND origin<>'legacy' AND planned_date IS NULL AND start_time IS NULL
        AND status IN ('todo','in_progress') ORDER BY priority DESC,created_at`, [userId]).catch(() => []),
  ]);
  const reset = Number(settings.dayResetHour ?? 4);
  const nowMin = (() => { const k = new Date(Date.now() + 9 * 3600e3); const h = k.getUTCHours(); return (h < reset ? h + 24 : h) * 60 + k.getUTCMinutes(); })();
  const out = [];
  for (let d = today; d >= from; d = addDays(d, -1)) {
    const dayTasks = [...tasks, ...v2Tasks].filter((t) => t.date === d);
    const dayChecks = checks.filter((c) => c.date === d);
    // a task now on a later day keeps its X here (moved on)
    const rows = dayTasks.map((t) => {
      const c = dayChecks.filter((x) => x.task_id === t.id);
      let end = null, endMin = null;
      if (t.start_time) { const [h, m] = String(t.start_time).split(':').map(Number); endMin = h * 60 + m + Number(t.duration_minutes || 0); if (endMin < reset * 60) endMin += 1440; end = hm(endMin % 1440); }
      // not done by its set time (without a time, by 23:45) is missed; done after a miss is late
      const missed = c.some((x) => x.result === 'missed') || (!t.completed && (d < today || (d === today && nowMin >= (endMin ?? 23 * 60 + 45))));
      const status = t.completed ? 'done' : missed ? 'missed' : 'open';
      // how long the student studied in its planned time (sittings for it, or not tied to a task)
      let studied = 0;
      if (t.start_time) {
        const [h, m] = String(t.start_time).split(':').map(Number);
        let sm = h * 60 + m; if (sm < Number(settings.dayResetHour ?? 4) * 60) sm += 1440;
        const s0 = new Date(`${d}T00:00:00+09:00`).getTime() + sm * 60_000, e0 = s0 + Number(t.duration_minutes || 0) * 60_000;
        studied = Math.round(sessions.filter((x) => (x.task_id === t.id || !x.task_id)).reduce((a, x) => a + Math.max(0, Math.min(new Date(x.ended_at).getTime(), e0) - Math.max(new Date(x.started_at).getTime(), s0)), 0) / 60_000);
      }
      return { title: t.title, start: t.start_time, end, minutes: Number(t.duration_minutes || 0), status, note: [...c].reverse().find((x) => x.result === 'missed' && x.note && x.note !== '그날 끝내지 못함')?.note ?? c.find((x) => x.result === 'missed' && x.note)?.note ?? '', studied };
    });
    const gone = dayChecks.filter((c) => (c.result === 'missed' || c.result === 'moved') && !dayTasks.some((t) => t.id === c.task_id));
    for (const c of gone) {
      if (rows.some((r) => r.title === c.title && r.status === 'missed')) continue;
      if (c.result === 'missed') rows.push({ title: c.title, start: c.start_time, end: c.end_time, minutes: 0, status: 'missed', note: c.note, studied: 0 });
    }
    rows.sort((a, b) => String(a.start ?? '99').localeCompare(String(b.start ?? '99')));
    out.push({
      date: d,
      tasks: rows,
      done: rows.filter((r) => r.status === 'done').length,
      missed: rows.filter((r) => r.status === 'missed' || r.status === 'late').length,
      visits: visits.filter((v) => v.date === d).map((v) => ({ in: hmKST(new Date(v.entered_at)), out: hmKST(new Date(v.left_at)), minutes: v.minutes, error: v.error_minutes })),
      studied: Number(study.find((s) => s.date === d)?.minutes ?? 0),
    });
  }
  out.reverse();
  // the coming week too (planned, nothing checked yet)
  const ahead = addDays(today, 7);
  const future = await many(`SELECT title, due_date::text AS date, start_time, duration_minutes, completed FROM tasks
    WHERE user_id=$1 AND due_date > $2 AND due_date <= $3 AND NOT dropped AND title NOT LIKE '% 숙제 없음' ORDER BY due_date, start_time NULLS LAST`, [userId, today, ahead]);
  for (let d = addDays(today, 1); d <= ahead; d = addDays(d, 1)) {
    const rows = [...future, ...v2Tasks].filter((t) => t.date === d).map((t) => {
      let end = null;
      if (t.start_time) { const [h, m] = String(t.start_time).split(':').map(Number); end = hm(h * 60 + m + Number(t.duration_minutes || 0)); }
      return { title: t.title, start: t.start_time, end, minutes: Number(t.duration_minutes || 0), status: t.completed ? 'done' : 'open', note: '' };
    });
    out.push({ date: d, tasks: rows, done: rows.filter((r) => r.status === 'done').length, missed: 0, visits: [], studied: 0 });
  }
  // the day's timetable: classes, 학원, fixed plans, 수행평가 … (tasks are listed above; meals and the trip home left out)
  const sched = await busyForRange(userId, from, ahead, { external: false }).catch(() => ({ days: /** @type {any[]} */ ([]) }));
  const SKIP = new Set(['task', 'trip', 'external']);
  for (const day of out) {
    const s = sched.days.find((/** @type {any} */ x) => x.date === day.date);
    /** @type {any} */ (day).schedule = (s?.blocks ?? [])
      .filter((/** @type {any} */ b) => !SKIP.has(b.kind) && !b.cancelled && b.category !== '휴강' && b.start != null && b.end != null)
      .map((/** @type {any} */ b) => ({ start: hm(b.start % 1440), end: hm(b.end % 1440), title: b.kind === 'lesson' && b.period ? b.title : String(b.title || ''), period: b.kind === 'lesson' ? b.period ?? null : null, group: groupOf(b), changed: Boolean(b.changed), meal: b.kind === 'meal' || b.kind === 'lunch', homework: b.kind !== 'lesson' && /숙제/.test(String(b.title || '')) }))
      .sort((/** @type {any} */ a, /** @type {any} */ b) => a.start.localeCompare(b.start));
    /** @type {any} */ (day).managed = [];
    /** @type {any} */ (day).cafe = /** @type {any[]} */ (day.visits).reduce((/** @type {number} */ a, /** @type {any} */ v) => a + Number(v.minutes || 0), 0);
    /** @type {any} */ (day).allDay = (s?.allDay ?? [])
      .filter((/** @type {any} */ b) => !SKIP.has(b.kind) && !b.cancelled && !b.holiday && b.category !== '휴강' && !/방학/.test(String(b.title || '')))
      .map((/** @type {any} */ b) => ({ title: String(b.title || ''), group: groupOf(b) }));
  }
  // every day's 관리 교시 at once
  const mgs = await Promise.all(out.map((day) => managedDay(userId, day.date, { blocks: sched.days.find((/** @type {any} */ x) => x.date === day.date)?.blocks ?? [], settings }).catch((e) => { logger.warn({ userId, date: day.date, err: e.message }, 'parent view: managed day failed'); return [{ n: 0, error: e.message }]; })));
  out.forEach((day, i) => { /** @type {any} */ (day).managed = mgs[i]; });
  const [assess, routines, recurring, vocab] = await Promise.all([
    many(`SELECT kind, title, subject, deadline::text AS deadline, status FROM assessments WHERE user_id=$1 AND deadline BETWEEN $2 AND $3 ORDER BY deadline`, [userId, today, addDays(today, 60)]),
    many(`SELECT r.title, r.weekdays, r.duration_minutes, EXISTS(SELECT 1 FROM academy_homework_links l WHERE l.user_id=r.user_id AND l.routine_id=r.id) AS academy_linked FROM task_routines r WHERE r.user_id=$1 ORDER BY r.created_at`, [userId]),
    many(`SELECT title, category, weekday, start_time, end_time FROM recurring_events WHERE user_id=$1 ORDER BY weekday, start_time`, [userId]),
    many(`SELECT b.title, COUNT(w.id)::int AS total, COUNT(w.id) FILTER (WHERE w.box >= $2)::int AS mastered, COUNT(w.id) FILTER (WHERE w.box > 0)::int AS learning
      FROM vocab_books b LEFT JOIN vocab_words w ON w.book_id=b.id WHERE b.user_id=$1 GROUP BY b.id ORDER BY b.created_at`, [userId, MASTERED]),
  ]);
  // exams from the school calendar (지필고사, 모의고사 …) in the next two months
  const exams = [];
  // straight from the school calendar (not the whole timetable of two months: that made the page slow to open)
  const later = await academicEvents(userId, today, addDays(today, 60)).catch(() => /** @type {any[]} */ ([]));
  for (const e of later) if (!e.holiday && /고사|시험|평가/.test(String(e.title))) exams.push({ date: String(e.date), title: String(e.title) });
  const upcoming = [
    ...assess.map((a) => ({ date: a.deadline, title: a.subject && !String(a.title).includes(a.subject) ? `${a.subject} ${a.title}` : a.title, kind: a.kind === 'exam' ? 'exam' : a.kind === 'performance' ? 'performance' : 'other', done: a.status === 'submitted' })),
    ...exams.filter((e, i) => exams.findIndex((x) => x.title === e.title && x.date === e.date) === i).map((e) => ({ ...e, kind: /수능|모의|학력평가/.test(e.title) ? 'national' : 'exam', done: false })),
  ].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 30);
  const liveStudy = activeMaterial && activeStudy
    ? (new Date(activeMaterial.started_at).getTime() >= new Date(activeStudy.started_at).getTime() ? activeMaterial : activeStudy)
    : activeMaterial ?? activeStudy ?? null;
  return {
    name: user?.display_name || '', today, days: out,
    unassignedTasks: v2Unassigned.map((t) => ({ id: t.id, title: t.title, minutes: Number(t.duration_minutes || 0), kind: t.task_kind, deadline: t.deadline })),
    activeStudy: liveStudy ? { subject: liveStudy.subject, title: liveStudy.title, startedAt: liveStudy.started_at, until: liveStudy.until, pausedAt: liveStudy.paused_at, pausedSeconds: Number(liveStudy.paused_seconds || 0) } : null, upcoming,
    routines: routines.map((r) => ({ title: r.title, weekdays: r.weekdays, academyLinked: Boolean(r.academy_linked), minutes: r.duration_minutes })),
    recurring: recurring.map((r) => ({ title: r.title, category: r.category, weekday: r.weekday, start: r.start_time, end: r.end_time })),
    vocab: vocab.filter((v) => v.total > 0),
    managed: settings.managed?.on ? { times: settings.managed.times, days: settings.managed.days } : null,
    goalMinutes: Number(settings.dailyStudyGoal) || 180,
    // 자리 착석 / 비움 today, from the kiosk
    seat: await (async () => {
      const start = Date.parse(`${today}T00:00:00+09:00`) + Number(settings.dayResetHour ?? 4) * 3600e3;
      return seatLog(userId, start, start + 86400e3).catch(() => []);
    })(),
  };
}

const secretOf = (/** @type {import('express').Request} */ req) => {
  // kept by the page too (some phones drop the cookie: in-app browsers, the home-screen app)
  const h = req.headers['x-parent-approver'];
  if (typeof h === 'string' && h.length >= 20) return h;
  const raw = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${APPROVER_COOKIE}=`));
  return raw ? decodeURIComponent(raw.slice(APPROVER_COOKIE.length + 1)) : undefined;
};
const keepSecret = (/** @type {import('express').Response} */ res, /** @type {string} */ secret) =>
  res.cookie(APPROVER_COOKIE, secret, { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', maxAge: 400 * 86400e3, path: '/api/parent-view' });

publicRoutes.get('/:token/events', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  subscribeLive(l.user_id, req, res);
});
publicRoutes.get('/:token', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  // asked again because something changed: not the copy kept for a few seconds
  if (req.query.fresh) views.delete(l.user_id);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const approver = isApprover(l, secretOf(req));
  const requests = await many(`SELECT id, summary, status, result, created_at, decided_at FROM plan_requests WHERE user_id=$1 AND (status IN ('pending','applied') OR decided_at > now() - interval '7 days') ORDER BY created_at DESC LIMIT 30`, [l.user_id]);
  res.json({ ...(await cachedView(l.user_id)), viewer: l.name, key: (await vapid()).publicKey, approver, claimed: true, requests });
});
publicRoutes.get('/:token/requests-state', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  res.setHeader('Cache-Control', 'no-store');
  res.json(await requestState(l.user_id));
});
publicRoutes.get('/:token/notices', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  const { noticesSince } = await import('../lib/push.js');
  res.setHeader('Cache-Control', 'no-store');
  res.json(await noticesSince(l.user_id, 'parents', typeof req.query.after === 'string' ? req.query.after : undefined));
});
/** This device approves plan changes: the first device to ask, or one with a code from an approving device. */
publicRoutes.post('/:token/approver', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  const b = parse(z.object({ code: z.string().regex(/^\d{6}$/).optional() }), req.body ?? {});
  if (isApprover(l, secretOf(req))) return res.json({ ok: true, secret: secretOf(req) });
  if ((l.approvers ?? []).length && !(b.code && await codeMatches(l, b.code))) throw badRequest('승인하는 기기에서 받은 코드를 넣어 주세요.');
  const existing = secretOf(req);
  let secret = existing;
  if (existing && existing.length >= 20) {
    const { createHash } = await import('node:crypto');
    await exec('UPDATE parent_links SET approvers = array_append(approvers, $2), move_code=NULL, move_code_until=NULL WHERE id=$1', [l.id, createHash('sha256').update(existing).digest('hex')]);
  } else secret = await addApprover(l);
  if (secret) keepSecret(res, secret);
  res.json({ ok: true, secret });
});
/** An approving device makes a code for the parent's other device. */
publicRoutes.post('/:token/approver-code', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  if (!isApprover(l, secretOf(req))) throw badRequest('승인하는 기기에서만 만들 수 있어요.');
  res.json({ code: await makeMoveCode(l) });
});
publicRoutes.post('/:token/requests/:id/:verdict', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  if (!isApprover(l, secretOf(req))) throw badRequest('승인하는 기기에서만 할 수 있어요.');
  if (!['approve', 'reject'].includes(String(req.params.verdict))) throw notFound('알 수 없는 요청이에요.');
  const r = await decide(l, String(req.params.id), req.params.verdict === 'approve');
  if (!r) throw notFound('이미 처리된 요청이에요.');
  await emit(l.user_id, { type: 'changed' });
  res.json(r);
});
/** A word to the student: it pops up on their site (and kiosk) and their phone. */
publicRoutes.post('/:token/message', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  const b = parse(z.object({ body: zText(300).min(1, '내용을 적어 주세요.') }), req.body);
  // a word from the parent is a chat message too
  await chatSend(l.user_id, 'parent', { body: b.body, linkId: l.id, name: l.name || '엄마' });
  await emit(l.user_id, { type: 'changed' });
  res.json({ ok: true });
});
/* 자리, light and often (the page asks every few seconds while it is open) */
publicRoutes.get('/:token/seat', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  const u = await getUser(l.user_id);
  const settings = withDefaults(userSettings(u));
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  const start = Date.parse(`${today}T00:00:00+09:00`) + Number(settings.dayResetHour ?? 4) * 3600e3;
  res.setHeader('Cache-Control', 'no-store');
  // Worker isolates do not share the in-memory seat bus. Hold the request longer
  // to avoid the parent's 50ms refetch loop consuming the Free request allowance.
  const seatVersion = config.isWorker
    ? await waitLiveSequence(l.user_id, Number(req.query.since) || 0, 5_000)
    : (await seatWait(l.user_id, Number(req.query.since) || 0, 500), seatVer(l.user_id));
  const [log, current] = await Promise.all([
    seatLog(l.user_id, start, start + 86400e3),
    currentSeat(l.user_id),
  ]);
  const { whereNow } = await import('../lib/greenlamp.js');
  const where = req.query.v ? await whereNow(l.user_id).catch(() => null) : null;
  res.json(req.query.v ? { ver: seatVersion, log, current: loungeIfNotAtDesk(current, where), where } : log);
});
/* the parent page as its own app on the phone (name, icon, and the link it opens) */
publicRoutes.get('/:token/manifest.webmanifest', async (req, res) => {
  const token = String(req.params.token);
  await linkOf(token);
  res.setHeader('Content-Type', 'application/manifest+json');
  res.json({
    name: 'CheckIn 학부모', short_name: '학부모', start_url: `/parent/${token}`, id: `/parent/${token}`, scope: `/parent/${token}`, display: 'standalone',
    background_color: '#F8FAFF', theme_color: '#E8EEFF', lang: 'ko',
    icons: [{ src: '/icon-parent-192.png?v=2', sizes: '192x192', type: 'image/png' }, { src: '/icon-parent-512.png?v=2', sizes: '512x512', type: 'image/png' }],
  });
});
/* 카메라로 보기: only while the student sits at the kiosk; the student is told (the picture is not shown to them) */
publicRoutes.post('/:token/watch', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  if (!(await seatedNow(l.user_id))) {
    await stopWatch(l.user_id);
    throw badRequest('지금은 자리에 없어요.');
  }
  await startWatch(l.user_id, l.name || '엄마');
  res.json({ ok: true });
});
publicRoutes.delete('/:token/watch', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  await stopWatch(l.user_id);
  res.json({ ok: true });
});
publicRoutes.get('/:token/watch/frame', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  const w = await watchFrame(l.user_id);
  res.setHeader('Cache-Control', 'no-store');
  if (!w?.frame) return res.status(204).end();
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('X-Frame-At', String(w.at));
  res.send(w.frame);
});
/* 채팅 with the student (anyone with the link) */
publicRoutes.get('/:token/chat', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  res.setHeader('Cache-Control', 'no-store');
  res.json(await chatList(l.user_id, 'parent', typeof req.query.after === 'string' ? req.query.after : undefined));
});
publicRoutes.get('/:token/chat/photo/:id', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  await chatPhoto(l.user_id, String(req.params.id), res);
});
publicRoutes.post('/:token/chat', smallUpload.single('photo'), async (req, res) => {
  const l = await linkOf(String(req.params.token));
  res.status(201).json(await chatSend(l.user_id, 'parent', { body: req.body?.body, file: req.file, linkId: l.id, name: l.name || '엄마' }));
});
/** A task from the parent (an approving device): it goes straight onto the student's day. */
publicRoutes.post('/:token/tasks', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  if (!isApprover(l, secretOf(req))) throw badRequest('승인하는 기기에서만 할 수 있어요.');
  const b = parse(z.object({ title: zText(80).min(1, '할 일을 적어 주세요.'), date: zDate, start_time: zTimeOrNull.optional(), minutes: zInt(5, 300).default(50) }), req.body);
  const id = uuid();
  await exec(`INSERT INTO tasks(id, user_id, title, due_date, start_time, duration_minutes, category, completed, created_at, updated_at) VALUES($1,$2,$3,$4,$5,$6,'숙제',false,now(),now())`,
    [id, l.user_id, b.title.trim(), b.date, b.start_time ?? null, b.minutes]);
  await emit(l.user_id, { type: 'changed' });
  const [, mo, dd] = b.date.split('-').map(Number);
  await notify(l.user_id, 'student', { title: `${l.name || '학부모'}가 준 할 일`, body: `${mo}/${dd}${b.start_time ? ` ${b.start_time}` : ''} · ${b.title.trim()} · ${b.minutes}분`, tag: `pt-${id}`, url: '/tasks' });
  res.json({ ok: true, id });
});
publicRoutes.post('/:token/subscribe', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  await subscribe(l.user_id, l.id, parse(zSub, req.body));
  res.json({ ok: true });
});
publicRoutes.post('/:token/unsubscribe', async (req, res) => {
  await linkOf(String(req.params.token));
  await unsubscribe(parse(z.object({ endpoint: z.string().max(1000) }), req.body).endpoint);
  res.json({ ok: true });
});
/** Its own home-screen app (iPhone needs the page added to the home screen for notifications). */
publicRoutes.get('/:token/manifest.webmanifest', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  res.type('application/manifest+json').json({
    name: '공부 확인', short_name: '공부 확인', start_url: `/parent/${req.params.token}`, scope: `/parent/${req.params.token}`, display: 'standalone',
    background_color: '#f2f2f7', theme_color: '#f2f2f7', id: `/parent/${l.id}`,
    icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
  });
});
