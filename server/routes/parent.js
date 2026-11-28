// @ts-check
/**
 * 학부모 확인: a read-only page opened by a link the student makes (no sign-in). It shows, day by day, what was
 * planned and when, whether it was done at its time (X kept), the study café's in and out times worked out from
 * 그린램프, and the time studied. Parents can turn on notifications for it.
 * Also the student's own web push sign-up.
 */
import { Router } from 'express';
import { exec, many, one } from '../db/pool.js';
import { randomToken, uuid } from '../lib/crypto.js';
import { addDays, todayKST } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zText } from '../lib/validate.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { subscribe, unsubscribe, vapid } from '../lib/push.js';
import { APPROVER_COOKIE, addApprover, codeMatches, decide, isApprover, makeMoveCode } from '../lib/plans.js';
import { managedFor } from './schedule.js';
import { withDefaults } from './me.js';
import { weekdayOf } from '../lib/dates.js';

const zSub = z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }) });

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
  res.json({ sent: await notify(req.session.userId, 'student', { title: 'INFOtype', body: '알림이 켜졌어요.', tag: 'test' }) });
});

studentRoutes.get('/notices', async (req, res) => {
  const { noticesSince } = await import('../lib/push.js');
  res.setHeader('Cache-Control', 'no-store');
  res.json(await noticesSince(req.session.userId, 'student', typeof req.query.after === 'string' ? req.query.after : undefined));
});
studentRoutes.get('/plan-requests', async (req, res) => {
  res.json(await many(`SELECT id, summary, status, result, created_at, decided_at FROM plan_requests WHERE user_id=$1 AND (status='pending' OR decided_at > now() - interval '14 days') ORDER BY created_at DESC LIMIT 50`, [req.session.userId]));
});
studentRoutes.post('/plan-requests/:id/cancel', async (req, res) => {
  await exec(`UPDATE plan_requests SET status='cancelled', decided_at=now() WHERE id=$1 AND user_id=$2 AND status='pending'`, [req.params.id, req.session.userId]);
  res.json({ ok: true });
});
studentRoutes.get('/parent-links', async (req, res) => {
  res.json(await many(`SELECT l.id, l.name, l.token, l.created_at, cardinality(l.approvers) AS approvers, (SELECT count(*)::int FROM push_subscriptions s WHERE s.parent_link_id=l.id) AS devices
    FROM parent_links l WHERE l.user_id=$1 ORDER BY l.created_at`, [req.session.userId]));
});
studentRoutes.post('/parent-links', async (req, res) => {
  const b = parse(z.object({ name: zText(20).default('학부모') }), req.body ?? {});
  if (Number((await one('SELECT count(*)::int AS n FROM parent_links WHERE user_id=$1', [req.session.userId]))?.n) >= 5) throw badRequest('링크는 5개까지 만들 수 있어요.');
  const row = await one('INSERT INTO parent_links(id, user_id, token, name) VALUES($1,$2,$3,$4) RETURNING id, name, token, created_at', [uuid(), req.session.userId, randomToken(24), b.name || '학부모']);
  res.status(201).json(row);
});
studentRoutes.delete('/parent-links/:id', async (req, res) => {
  await exec('DELETE FROM parent_links WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  res.json({ ok: true });
});

/* the parent (by link) --------------------------------------------------------------------- */
export const publicRoutes = Router();

async function linkOf(/** @type {string} */ token) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) throw notFound('링크를 찾을 수 없어요.');
  const l = await one('SELECT id, user_id, name, approvers FROM parent_links WHERE token=$1', [token]);
  if (!l) throw notFound('링크를 찾을 수 없어요.');
  return l;
}

const hmKST = (/** @type {Date} */ d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const hm = (/** @type {number} */ m) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** A week of days, newest first. */
export async function parentView(/** @type {string} */ userId, days = 7) {
  const user = await getUser(userId);
  const settings = withDefaults(userSettings(user));
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  const from = addDays(today, -(days - 1));
  const [tasks, checks, visits, study] = await Promise.all([
    many(`SELECT id, title, due_date::text AS date, start_time, duration_minutes, completed, category FROM tasks
      WHERE user_id=$1 AND due_date BETWEEN $2 AND $3 AND NOT dropped AND title NOT LIKE '% 숙제 없음' ORDER BY due_date, start_time NULLS LAST`, [userId, from, today]),
    many(`SELECT task_id, title, date::text AS date, start_time, end_time, result, note FROM task_checks WHERE user_id=$1 AND date BETWEEN $2 AND $3 ORDER BY date, start_time NULLS LAST, created_at`, [userId, from, today]),
    many(`SELECT date::text AS date, entered_at, left_at, minutes, error_minutes FROM cafe_visits WHERE user_id=$1 AND date BETWEEN $2 AND $3 ORDER BY entered_at`, [userId, from, today]),
    many(`SELECT date::text AS date, COALESCE(sum(minutes),0)::int AS minutes FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 GROUP BY date`, [userId, from, today]),
  ]);
  const out = [];
  for (let d = today; d >= from; d = addDays(d, -1)) {
    const dayTasks = tasks.filter((t) => t.date === d);
    const dayChecks = checks.filter((c) => c.date === d);
    // a task now on a later day keeps its X here (moved on)
    const rows = dayTasks.map((t) => {
      const c = dayChecks.filter((x) => x.task_id === t.id);
      const missed = c.some((x) => x.result === 'missed');
      const status = t.completed ? (missed ? 'late' : 'done') : missed ? 'missed' : 'open';
      let end = null;
      if (t.start_time) { const [h, m] = String(t.start_time).split(':').map(Number); end = hm(h * 60 + m + Number(t.duration_minutes || 0)); }
      return { title: t.title, start: t.start_time, end, minutes: Number(t.duration_minutes || 0), status, note: '' };
    });
    const gone = dayChecks.filter((c) => (c.result === 'missed' || c.result === 'moved') && !dayTasks.some((t) => t.id === c.task_id));
    for (const c of gone) {
      if (rows.some((r) => r.title === c.title && r.status === 'missed')) continue;
      if (c.result === 'missed') rows.push({ title: c.title, start: c.start_time, end: c.end_time, minutes: 0, status: 'missed', note: c.note });
    }
    rows.sort((a, b) => String(a.start ?? '99').localeCompare(String(b.start ?? '99')));
    const managed = settings.managed?.on ? managedFor(settings.managed, weekdayOf(d)).map(([s, e]) => [hm(s), hm(e)]) : [];
    out.push({
      date: d,
      tasks: rows,
      done: rows.filter((r) => r.status === 'done').length,
      missed: rows.filter((r) => r.status === 'missed' || r.status === 'late').length,
      visits: visits.filter((v) => v.date === d).map((v) => ({ in: hmKST(new Date(v.entered_at)), out: hmKST(new Date(v.left_at)), minutes: v.minutes, error: v.error_minutes })),
      studied: Number(study.find((s) => s.date === d)?.minutes ?? 0),
      managed,
    });
  }
  return { name: user?.name ?? '학생', today, days: out };
}

const secretOf = (/** @type {import('express').Request} */ req) => {
  const raw = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${APPROVER_COOKIE}=`));
  return raw ? decodeURIComponent(raw.slice(APPROVER_COOKIE.length + 1)) : undefined;
};
const keepSecret = (/** @type {import('express').Response} */ res, /** @type {string} */ secret) =>
  res.cookie(APPROVER_COOKIE, secret, { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', maxAge: 400 * 86400e3, path: '/api/parent-view' });

publicRoutes.get('/:token', async (req, res) => {
  const l = await linkOf(String(req.params.token));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const approver = isApprover(l, secretOf(req));
  const requests = await many(`SELECT id, summary, status, result, created_at, decided_at FROM plan_requests WHERE user_id=$1 AND (status='pending' OR decided_at > now() - interval '7 days') ORDER BY created_at DESC LIMIT 30`, [l.user_id]);
  res.json({ ...(await parentView(l.user_id)), viewer: l.name, key: (await vapid()).publicKey, approver, claimed: (l.approvers ?? []).length > 0, requests });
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
  if (isApprover(l, secretOf(req))) return res.json({ ok: true });
  if ((l.approvers ?? []).length && !(b.code && await codeMatches(l, b.code))) throw badRequest('승인하는 기기에서 받은 코드를 넣어 주세요.');
  const existing = secretOf(req);
  if (existing && existing.length >= 20) {
    const { createHash } = await import('node:crypto');
    await exec('UPDATE parent_links SET approvers = array_append(approvers, $2), move_code=NULL, move_code_until=NULL WHERE id=$1', [l.id, createHash('sha256').update(existing).digest('hex')]);
  } else keepSecret(res, await addApprover(l));
  res.json({ ok: true });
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
  res.json(r);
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
