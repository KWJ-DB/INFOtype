/** 친구랑 겨루기: invite, the two timetables (a change needs the other's 동의), results and the 몬스터 owed. */
import { Router } from 'express';
import { z } from 'zod';
import { exec, many, one } from '../db/pool.js';
import { randomToken, uuid } from '../lib/crypto.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { notify } from '../lib/push.js';
import { todayKST, addDays } from '../lib/dates.js';
import { duelOf, judgeDuel, seatLabel, periodName, PERIODS, hm, unitOf, liveOf, syncDuelLinks } from '../lib/duel.js';

const router = Router();
const nameOf = async (/** @type {string | null} */ id) => (id ? String((await one('SELECT display_name FROM users WHERE id=$1', [id]))?.display_name || '친구') : '');
const other = (/** @type {any} */ d, /** @type {string} */ me) => (d.a_user === me ? d.b_user : d.a_user);
const zGrid = z.record(z.string().regex(/^[0-6]$/), z.array(z.number().int().min(1).max(PERIODS.length)).max(PERIODS.length));
const tell = (/** @type {string | null} */ to, /** @type {{ title: string, body: string }} */ m) => (to ? notify(to, 'student', { ...m, tag: `duel-${Date.now()}`, url: '/duel' }).catch(() => undefined) : undefined);

async function view(/** @type {string} */ me) {
  const d = await duelOf(me);
  if (!d) return { duel: null };
  const friend = other(d, me);
  if (d.status === 'active') await judgeDuel(d, todayKST()).catch(() => undefined);
  const plans = await many(`SELECT id, user_id, grid, seat, status, created_at, valid_from, source FROM duel_plans WHERE duel_id=$1 AND status IN ('active','pending') ORDER BY created_at`, [d.id]);
  const side = (/** @type {string | null} */ u) => ({
    plan: plans.filter((p) => p.user_id === u && p.status === 'active').at(-1) ?? null,
    pending: plans.find((p) => p.user_id === u && p.status === 'pending') ?? null,
  });
  const from = addDays(todayKST(), -13);
  const results = await many(`SELECT user_id, date::text AS date, n, result, seat_seen, paid_at FROM duel_results WHERE duel_id=$1 AND date >= $2 ORDER BY date DESC, n`, [d.id, from]);
  const owed = await many(`SELECT user_id, count(*)::int AS cans FROM duel_results WHERE duel_id=$1 AND result='missed' AND paid_at IS NULL GROUP BY user_id`, [d.id]);
  const cans = (/** @type {string | null} */ u) => owed.find((x) => x.user_id === u)?.cans ?? 0;
  const live = async (/** @type {string | null} */ u) => (u && d.status === 'active' ? liveOf(d, u).catch(() => null) : null);
  return {
    duel: {
      id: d.id, status: d.status, invite: d.status === 'pending' && d.a_user === me ? `/duel/join/${d.invite_token}` : null, endBy: d.end_by === me ? 'me' : d.end_by ? 'friend' : null,
      links: { me: d.a_user === me ? d.a_url : d.b_url, friend: d.a_user === me ? d.b_url : d.a_url },
      payPending: d.pay_pending ? { count: d.pay_pending, by: d.pay_by === me ? 'me' : 'friend' } : null,
      bet: d.bet, unit: unitOf(d.bet), betPending: d.bet_pending ? { bet: d.bet_pending, by: d.bet_by === me ? 'me' : 'friend' } : null,
    },
    me: { name: await nameOf(me), ...side(me), cans: cans(me), live: await live(me) },
    friend: friend ? { name: await nameOf(friend), ...side(friend), cans: cans(friend), live: await live(friend) } : null,
    results: results.map((r) => ({ ...r, who: r.user_id === me ? 'me' : 'friend', user_id: undefined })),
    periods: PERIODS.map(([s, e], i) => ({ n: i + 1, name: periodName(i + 1), time: `${hm(s)}–${hm(e)}` })),
  };
}

router.get('/duel', async (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(await view(req.session.userId)); });

// a new duel: an invite link for the friend
router.post('/duel', async (req, res) => {
  const me = req.session.userId;
  if (!(await duelOf(me))) await exec(`INSERT INTO duels(id,a_user,invite_token) VALUES($1,$2,$3)`, [uuid(), me, randomToken(18)]);
  res.json(await view(me));
});

// the friend opens the link (signed in to their own account)
router.post('/duel/join', async (req, res) => {
  const me = req.session.userId;
  const token = z.object({ token: z.string().min(10).max(80) }).parse(req.body ?? {}).token;
  const d = await one(`SELECT * FROM duels WHERE invite_token=$1`, [token]);
  if (!d || d.status === 'ended') throw notFound('초대가 끝났거나 없는 링크예요.');
  if (d.a_user === me) throw badRequest('내가 만든 초대예요. 친구에게 보내 주세요.');
  if (d.status === 'active' && d.b_user !== me) throw badRequest('이미 다른 친구와 시작한 경쟁이에요.');
  const mine = await duelOf(me);
  if (mine && mine.id !== d.id) throw badRequest('이미 하고 있는 경쟁이 있어요.');
  if (d.status === 'pending') {
    await exec(`UPDATE duels SET b_user=$2, status='active', started_at=now() WHERE id=$1`, [d.id, me]);
    await tell(d.a_user, { title: '경쟁 시작', body: `${await nameOf(me)}님이 초대를 받았어요. 시간표와 지정석을 정하세요.` });
  }
  res.json(await view(me));
});

// my timetable and 지정석: the first one at once, a change waits for the friend's 동의
router.put('/duel/plan', async (req, res) => {
  const me = req.session.userId;
  const b = z.object({ grid: zGrid, seat: z.string().trim().min(1).max(12) }).parse(req.body ?? {});
  const seat = seatLabel(b.seat);
  if (!seat || /^G/.test(seat)) throw badRequest('지정석은 클래스룸 자리로 적어 주세요. 예: C.S05');
  const d = await duelOf(me);
  if (!d || d.status !== 'active') throw badRequest('친구가 초대를 받은 뒤에 정할 수 있어요.');
  const grid = Object.fromEntries(Object.entries(b.grid).map(([k, v]) => [k, [...new Set(v)].sort((x, y) => x - y)]));
  const has = await one(`SELECT 1 FROM duel_plans WHERE duel_id=$1 AND user_id=$2 AND status='active'`, [d.id, me]);
  await exec(`UPDATE duel_plans SET status='cancelled' WHERE duel_id=$1 AND user_id=$2 AND status='pending'`, [d.id, me]);
  if (!has) {
    await exec(`INSERT INTO duel_plans(id,duel_id,user_id,grid,seat,status,valid_from) VALUES($1,$2,$3,$4,$5,'active',now())`, [uuid(), d.id, me, JSON.stringify(grid), seat]);
    await tell(other(d, me), { title: '경쟁 시간표', body: `${await nameOf(me)}님이 시간표를 정했어요 · ${seat}` });
  } else {
    await exec(`INSERT INTO duel_plans(id,duel_id,user_id,grid,seat,status) VALUES($1,$2,$3,$4,$5,'pending')`, [uuid(), d.id, me, JSON.stringify(grid), seat]);
    await tell(other(d, me), { title: '경쟁 시간표 변경 요청', body: `${await nameOf(me)}님이 시간표를 바꾸려고 해요. 동의해야 바뀌어요.` });
  }
  res.json(await view(me));
});

// the friend's change: 동의 or 거절 (only the other side)
router.post('/duel/plan/:id/:answer', async (req, res) => {
  const me = req.session.userId;
  const answer = req.params.answer;
  if (!['agree', 'reject', 'cancel'].includes(answer)) throw notFound();
  const p = await one(`SELECT p.*, d.a_user, d.b_user FROM duel_plans p JOIN duels d ON d.id=p.duel_id WHERE p.id=$1 AND p.status='pending' AND d.status='active'`, [req.params.id]);
  if (!p || (p.a_user !== me && p.b_user !== me)) throw notFound('요청이 없어요.');
  if (answer === 'cancel') {
    if (p.user_id !== me) throw forbidden();
    await exec(`UPDATE duel_plans SET status='cancelled' WHERE id=$1`, [p.id]);
    return res.json(await view(me));
  }
  if (p.user_id === me) throw forbidden('내 변경은 친구가 동의해야 해요.');
  if (answer === 'agree') {
    await exec(`UPDATE duel_plans SET status='replaced' WHERE duel_id=$1 AND user_id=$2 AND status='active'`, [p.duel_id, p.user_id]);
    await exec(`UPDATE duel_plans SET status='active', valid_from=now() WHERE id=$1`, [p.id]);
  } else await exec(`UPDATE duel_plans SET status='rejected' WHERE id=$1`, [p.id]);
  await tell(p.user_id, { title: answer === 'agree' ? '시간표 변경 동의' : '시간표 변경 거절', body: `${await nameOf(me)}님이 ${answer === 'agree' ? '동의해서 지금부터 바뀐 시간표로 겨뤄요' : '거절해서 시간표가 그대로예요'}.` });
  res.json(await view(me));
});

// 샀어요: the side owing says it bought N (at most what it owes); the other side 확인 (then they are paid) or 아니에요
router.post('/duel/bought', async (req, res) => {
  const me = req.session.userId;
  const count = z.object({ count: z.number().int().min(1).max(100) }).parse(req.body ?? {}).count;
  const d = await duelOf(me);
  if (!d || d.status !== 'active') throw notFound();
  const owed = Number((await one(`SELECT count(*)::int AS c FROM duel_results WHERE duel_id=$1 AND user_id=$2 AND result='missed' AND paid_at IS NULL`, [d.id, me]))?.c ?? 0);
  if (count > owed) throw badRequest(`갚을 게 ${owed}${unitOf(d.bet)}이에요.`);
  await exec(`UPDATE duels SET pay_pending=$2, pay_by=$3 WHERE id=$1`, [d.id, count, me]);
  await tell(other(d, me), { title: `${d.bet} ${count}${unitOf(d.bet)} 샀대요`, body: `${await nameOf(me)}님이 샀다고 했어요. 받았으면 확인을 눌러 주세요.` });
  res.json(await view(me));
});
router.post('/duel/bought/:answer', async (req, res) => {
  const me = req.session.userId;
  const d = await duelOf(me);
  if (!d || !d.pay_pending) throw notFound('요청이 없어요.');
  const answer = req.params.answer;
  if (answer === 'cancel') { if (d.pay_by !== me) throw forbidden(); }
  else if (answer === 'confirm' || answer === 'reject') { if (d.pay_by === me) throw forbidden('상대가 확인해야 해요.'); }
  else throw notFound();
  if (answer === 'confirm') {
    await exec(`UPDATE duel_results SET paid_at=now() WHERE (duel_id, user_id, date, n) IN (
      SELECT duel_id, user_id, date, n FROM duel_results WHERE duel_id=$1 AND user_id=$2 AND result='missed' AND paid_at IS NULL ORDER BY date, n LIMIT $3)`, [d.id, d.pay_by, d.pay_pending]);
  }
  await exec(`UPDATE duels SET pay_pending=NULL, pay_by=NULL WHERE id=$1`, [d.id]);
  if (answer !== 'cancel') await tell(d.pay_by, { title: answer === 'confirm' ? `${d.bet} 확인` : `${d.bet} 확인 안 됨`, body: answer === 'confirm' ? `${await nameOf(me)}님이 ${d.pay_pending}${unitOf(d.bet)} 받은 걸 확인했어요.` : `${await nameOf(me)}님이 아직 못 받았다고 했어요.` });
  res.json(await view(me));
});

// ending needs both: the first asks, the second agrees (a pending invite ends at once)
router.post('/duel/end', async (req, res) => {
  const me = req.session.userId;
  const d = await duelOf(me);
  if (!d) throw notFound();
  if (d.status === 'pending' || (d.end_by && d.end_by !== me)) {
    await exec(`UPDATE duels SET status='ended', ended_at=now() WHERE id=$1`, [d.id]);
    if (d.status === 'active') await tell(other(d, me), { title: '경쟁 끝', body: '둘 다 동의해서 경쟁을 끝냈어요.' });
  } else if (!d.end_by) {
    await exec(`UPDATE duels SET end_by=$2 WHERE id=$1`, [d.id, me]);
    await tell(other(d, me), { title: '경쟁 끝내기 요청', body: `${await nameOf(me)}님이 경쟁을 끝내려고 해요. 동의해야 끝나요.` });
  }
  res.json(await view(me));
});
router.post('/duel/end/cancel', async (req, res) => {
  const me = req.session.userId;
  const d = await duelOf(me);
  if (d && d.end_by === me) await exec(`UPDATE duels SET end_by=NULL WHERE id=$1`, [d.id]);
  res.json(await view(me));
});

// 전체 기록: every result by date, and the totals of each side
router.get('/duel/history', async (req, res) => {
  const me = req.session.userId;
  const d = await one(`SELECT * FROM duels WHERE (a_user=$1 OR b_user=$1) AND status <> 'pending' ORDER BY (status='active') DESC, created_at DESC LIMIT 1`, [me]);
  if (!d) return res.json({ days: [], me: null, friend: null });
  const rows = await many(`SELECT user_id, date::text AS date, n, result, seat_seen, paid_at FROM duel_results WHERE duel_id=$1 ORDER BY date DESC, n`, [d.id]);
  const friend = other(d, me);
  const total = (/** @type {string | null} */ u) => {
    const mine = rows.filter((r) => r.user_id === u);
    const sat = mine.filter((r) => r.result === 'sat').length, missed = mine.length - sat;
    // the longest run of 교시 in a row without a miss, oldest first
    let run = 0, best = 0;
    for (const r of [...mine].reverse()) { if (r.result === 'sat') { run += 1; best = Math.max(best, run); } else run = 0; }
    return { name: '', checked: mine.length, sat, missed, rate: mine.length ? Math.round((sat / mine.length) * 100) : 0, paid: mine.filter((r) => r.paid_at).length, owed: mine.filter((r) => r.result === 'missed' && !r.paid_at).length, streak: run, best };
  };
  /** @type {Record<string, any[]>} */
  const by = {};
  for (const r of rows) (by[r.date] ??= []).push({ who: r.user_id === me ? 'me' : 'friend', n: r.n, name: periodName(r.n), result: r.result, seat: r.seat_seen, paid: Boolean(r.paid_at) });
  res.json({
    bet: d.bet, unit: unitOf(d.bet), since: d.started_at,
    me: { ...total(me), name: await nameOf(me) }, friend: { ...total(friend), name: await nameOf(friend) },
    days: Object.entries(by).map(([date, list]) => ({ date, list })),
  });
});

// 내기 바꾸기: asked by one side, in force when the other agrees
router.post('/duel/bet', async (req, res) => {
  const me = req.session.userId;
  const bet = z.object({ bet: z.string().trim().min(1).max(30) }).parse(req.body ?? {}).bet;
  const d = await duelOf(me);
  if (!d || d.status !== 'active') throw badRequest('경쟁이 시작된 뒤에 바꿀 수 있어요.');
  if (bet === d.bet) throw badRequest('지금 내기와 같아요.');
  await exec(`UPDATE duels SET bet_pending=$2, bet_by=$3 WHERE id=$1`, [d.id, bet, me]);
  await tell(other(d, me), { title: '내기 변경 요청', body: `${await nameOf(me)}님이 내기를 ${d.bet}에서 ${bet}(으)로 바꾸려고 해요. 동의해야 바뀌어요.` });
  res.json(await view(me));
});
router.post('/duel/bet/:answer', async (req, res) => {
  const me = req.session.userId;
  const d = await duelOf(me);
  if (!d || !d.bet_pending) throw notFound('요청이 없어요.');
  const answer = req.params.answer;
  if (answer === 'cancel') { if (d.bet_by !== me) throw forbidden(); }
  else if (answer === 'agree' || answer === 'reject') { if (d.bet_by === me) throw forbidden('내 요청은 친구가 동의해야 해요.'); }
  else throw notFound();
  if (answer === 'agree') await exec(`UPDATE duels SET bet=bet_pending, bet_pending=NULL, bet_by=NULL WHERE id=$1`, [d.id]);
  else await exec(`UPDATE duels SET bet_pending=NULL, bet_by=NULL WHERE id=$1`, [d.id]);
  if (answer !== 'cancel') await tell(d.bet_by, { title: answer === 'agree' ? '내기 변경 동의' : '내기 변경 거절', body: answer === 'agree' ? `이제 ${d.bet_pending}(으)로 겨뤄요.` : `내기가 ${d.bet} 그대로예요.` });
  res.json(await view(me));
});

// a 그린램프 개별 학습 시간표 link for one side (mine or the friend's): that side's timetable follows it from now on
router.put('/duel/link', async (req, res) => {
  const me = req.session.userId;
  const b = z.object({ side: z.enum(['me', 'friend']), url: z.string().trim().max(300).regex(/^$|^https:\/\/(link\.millionz\.kr|(www\.)?greenlamp\.kr)\//, '그린램프 시간표 링크를 넣어 주세요.') }).parse(req.body ?? {});
  const d = await duelOf(me);
  if (!d || d.status !== 'active') throw badRequest('경쟁이 시작된 뒤에 넣을 수 있어요.');
  const aSide = (b.side === 'me') === (d.a_user === me);
  await exec(`UPDATE duels SET ${aSide ? 'a_url' : 'b_url'}=$2 WHERE id=$1`, [d.id, b.url]);
  const fresh = await one('SELECT * FROM duels WHERE id=$1', [d.id]);
  await syncDuelLinks(fresh).catch(() => 0);
  res.json(await view(me));
});

export default router;
