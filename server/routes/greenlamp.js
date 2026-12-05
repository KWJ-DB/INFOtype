// @ts-check
import { Router } from 'express';
import { deleteIntegration, getIntegration, saveIntegration } from '../lib/accounts.js';
import { fetchGreenlamp, syncGreenlamp } from '../lib/greenlamp.js';
import { parse, z } from '../lib/validate.js';

const router = Router();

/** Connect: the ID and password are checked against greenlamp.kr, stored encrypted, then the first sync runs. */
router.post('/greenlamp', async (req, res) => {
  const b = parse(z.object({ id: z.string().trim().min(1, '아이디를 입력해 주세요.').max(100), pw: z.string().min(1, '비밀번호를 입력해 주세요.').max(200) }), req.body);
  await fetchGreenlamp(b.id, b.pw);
  await saveIntegration(req.session.userId, 'greenlamp', { id: b.id, pw: b.pw });
  res.json(await syncGreenlamp(req.session.userId));
});

router.post('/greenlamp/sync', async (req, res) => {
  if (!(await getIntegration(req.session.userId, 'greenlamp'))) return res.json(null);
  res.json(await syncGreenlamp(req.session.userId));
});

/** What the looks so far say (for checking that the 입퇴실 reading works). */
router.get('/greenlamp/log', async (req, res) => {
  const saved = await getIntegration(req.session.userId, 'greenlamp');
  if (!saved) return res.json(null);
  const { many } = await import('../db/pool.js');
  const visits = await many(`SELECT entered_at, left_at, minutes, error_minutes FROM cafe_visits WHERE user_id=$1 ORDER BY left_at DESC LIMIT 10`, [req.session.userId]);
  res.json({ seat: saved.seat ?? null, lists: saved.lists ?? null, listsAt: saved.listsAt ?? null, syncedAt: saved.syncedAt ?? null, total: saved.total ?? null, error: saved.error ?? null, errorAt: saved.errorAt ?? null, looks: (saved.looks ?? []).slice(-24), visits });
});

router.delete('/greenlamp', async (req, res) => {
  await deleteIntegration(req.session.userId, 'greenlamp');
  res.json({ ok: true });
});

export default router;
