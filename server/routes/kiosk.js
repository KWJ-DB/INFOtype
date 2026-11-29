// @ts-check
/**
 * 키오스크 sittings: at the study café the phone is handed in, so the iPad starts and ends the sitting. Starting is a
 * save like any other (passkey); ending only closes the open one (no prompt, so it can end itself when the time is up).
 */
import { Router } from 'express';
import { exec, one } from '../db/pool.js';
import { parse, z, zText } from '../lib/validate.js';
import { badRequest } from '../lib/errors.js';
import { recordStudySession } from './study.js';

const router = Router();

router.get('/kiosk/sitting', async (req, res) => {
  res.json({ sitting: (await one(`SELECT task_id, subject, title, started_at, until FROM open_sittings WHERE user_id=$1`, [req.session.userId])) ?? null });
});
router.post('/kiosk/sitting', async (req, res) => {
  const b = parse(z.object({ task_id: z.string().uuid().nullable().optional(), subject: zText(40).default(''), title: zText(120).default(''), until: z.string().datetime({ offset: true }).nullable().optional() }), req.body ?? {});
  if (b.task_id && !(await one('SELECT 1 FROM tasks WHERE id=$1 AND user_id=$2', [b.task_id, req.session.userId]))) throw badRequest('할 일을 찾을 수 없어요.');
  await endSitting(req.session.userId);
  await exec(`INSERT INTO open_sittings(user_id, task_id, subject, title, started_at, until) VALUES($1,$2,$3,$4,now(),$5)
    ON CONFLICT (user_id) DO UPDATE SET task_id=EXCLUDED.task_id, subject=EXCLUDED.subject, title=EXCLUDED.title, started_at=now(), until=EXCLUDED.until`,
  [req.session.userId, b.task_id ?? null, b.subject, b.title, b.until ?? null]);
  res.status(201).json({ sitting: await one(`SELECT task_id, subject, title, started_at, until FROM open_sittings WHERE user_id=$1`, [req.session.userId]) });
});
/** A face in front of the kiosk (at most once a minute): one stretch while the pings keep coming (gap under 3 minutes). */
router.post('/kiosk/seen', async (req, res) => {
  const userId = req.session.userId;
  const open = await one(`UPDATE kiosk_seen SET last_at=now() WHERE id = (SELECT id FROM kiosk_seen WHERE user_id=$1 AND last_at > now() - interval '3 minutes' ORDER BY last_at DESC LIMIT 1) RETURNING id`, [userId]);
  if (!open) await exec(`INSERT INTO kiosk_seen(user_id, started_at, last_at) VALUES($1, now(), now())`, [userId]);
  res.json({ ok: true });
});
router.post('/kiosk/sitting/end', async (req, res) => {
  res.json({ minutes: await endSitting(req.session.userId) });
});

/** Close the open sitting (at its end time if that has passed) and keep it as a study session. */
export async function endSitting(/** @type {string} */ userId, now = Date.now()) {
  const s = await one(`DELETE FROM open_sittings WHERE user_id=$1 RETURNING task_id, subject, title, started_at, until`, [userId]);
  if (!s) return 0;
  const start = new Date(s.started_at).getTime();
  const cap = start + 6 * 3600_000;
  const end = Math.min(now, s.until ? new Date(s.until).getTime() : cap, cap);
  if (end - start < 60_000) return 0;
  const row = await recordStudySession(userId, { subject: s.subject || '', task_id: s.task_id, started_at: new Date(start).toISOString(), ended_at: new Date(end).toISOString(), mode: 'stopwatch' }).catch(() => null);
  return row ? Number(row.minutes) : 0;
}

/** Sittings whose time is up end by themselves (the watch job). */
export async function endDueSittings(/** @type {string} */ userId, now = Date.now()) {
  const s = await one(`SELECT until, started_at FROM open_sittings WHERE user_id=$1`, [userId]);
  if (!s) return 0;
  const due = s.until ? new Date(s.until).getTime() : new Date(s.started_at).getTime() + 6 * 3600_000;
  return now >= due ? endSitting(userId, now) : 0;
}

export default router;
