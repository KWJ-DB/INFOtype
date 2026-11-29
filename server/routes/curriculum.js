// @ts-check
import { Router } from 'express';
import { one, exec } from '../db/pool.js';
import { parse, z } from '../lib/validate.js';

const router = Router();

/** The empty frame: terms from the coming winter break to the 수능, and the main subjects. */
const FRAME = {
  terms: ['고1 겨울방학', '고2 1학기', '고2 여름방학', '고2 2학기', '고2 겨울방학', '고3 1학기', '고3 여름방학', '고3 2학기'],
  subjects: ['국어', '수학', '영어', '탐구', '한국사'],
  cells: {},
  goals: {},
};

router.get('/curriculum', async (req, res) => {
  const row = await one('SELECT data, updated_at FROM curricula WHERE user_id=$1', [req.session.userId]);
  res.json(row ? { ...FRAME, ...row.data, updated_at: row.updated_at } : { ...FRAME, updated_at: null });
});

const zText = z.string().max(2000);
router.put('/curriculum', async (req, res) => {
  const b = parse(z.object({
    terms: z.array(z.string().trim().min(1).max(40)).min(1).max(24),
    subjects: z.array(z.string().trim().min(1).max(30)).min(1).max(20),
    // "subject|term" → what to study alone and what the 학원 does
    cells: z.record(z.string().max(80), z.object({ self: zText.default(''), academy: zText.default('') })).default({}),
    // per term: the goal or the exams of that time
    goals: z.record(z.string().max(40), zText).default({}),
  }), req.body);
  await exec(`INSERT INTO curricula(user_id, data, updated_at) VALUES ($1, $2, now())
    ON CONFLICT (user_id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()`, [req.session.userId, JSON.stringify(b)]);
  res.json({ ok: true });
});

export default router;
