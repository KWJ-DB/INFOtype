// @ts-check
import { Router } from 'express';
import { badRequest } from '../lib/errors.js';
import { shareActions, sharedWeek, weekOf } from '../lib/ttShare.js';
import { one } from '../db/pool.js';

/** My timetable link and the friends' timetables I keep (signed in). */
const router = Router();
router.get('/', async (req, res) => { res.json(await shareActions.mine(req.session.userId)); });
router.post('/', async (req, res) => { res.json(await shareActions.start(req.session.userId, req.body?.rotate === true)); });
router.delete('/', async (req, res) => { res.json(await shareActions.stop(req.session.userId)); });
router.get('/week', async (req, res) => { res.json(await weekOf(req.session.userId, Number(req.query.w) || 0)); });
router.post('/friends', async (req, res) => { res.status(201).json(await shareActions.addFriend(req.session.userId, req.body?.link)); });
router.delete('/friends/:id', async (req, res) => { res.json(await shareActions.removeFriend(req.session.userId, req.params.id)); });
router.get('/friends/:id/week', async (req, res) => {
  const f = await one('SELECT token FROM tt_friends WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!f) throw badRequest('친구 시간표를 찾을 수 없어요.');
  res.json(await sharedWeek(f.token, Number(req.query.w) || 0));
});
export default router;
