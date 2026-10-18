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

router.delete('/greenlamp', async (req, res) => {
  await deleteIntegration(req.session.userId, 'greenlamp');
  res.json({ ok: true });
});

export default router;
