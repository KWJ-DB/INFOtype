import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client, pool, resetDatabase, startServer } from './helpers.js';
import { todayKST, addDays } from '../server/lib/dates.js';
import { judgeDuel } from '../server/lib/duel.js';

let server; /** @type {string} */ let base;
before(async () => { await resetDatabase(); ({ server, base } = await startServer()); });
after(async () => { server.close(); await pool.end(); });

test('겨루기: invite, plans (a change waits for 동의), a 교시 judged by the 지정석, 몬스터 owed and paid', async () => {
  const a = new Client(base), b = new Client(base);
  const aId = await a.login(); const bId = await b.login();
  assert.notEqual(aId, bId);
  const made = await a.post('/api/duel');
  assert.equal(made.data.duel.status, 'pending');
  const token = made.data.duel.invite.split('/').pop();
  assert.equal((await a.post('/api/duel/join', { token })).status, 400);
  const joined = await b.post('/api/duel/join', { token });
  assert.equal(joined.data.duel.status, 'active');
  // a 스퀘어 seat is no 지정석
  assert.equal((await a.put('/api/duel/plan', { grid: {}, seat: 'G12' })).status, 400);
  // the day before yesterday's weekday, 1교시 (09:00) and 2교시 (10:00)
  const date = addDays(todayKST(), -2);
  const wd = String(new Date(`${date}T12:00:00+09:00`).getUTCDay());
  const first = await a.put('/api/duel/plan', { grid: { [wd]: [2, 3] }, seat: 'cs5' });
  assert.equal(first.data.me.plan.seat, 'C.S05');
  assert.equal(first.data.me.pending, null);
  await b.put('/api/duel/plan', { grid: { [wd]: [2] }, seat: 'C.S07' });
  // a change: pending until the friend agrees
  const change = await a.put('/api/duel/plan', { grid: { [wd]: [2] }, seat: 'C.S05' });
  assert.ok(change.data.me.pending);
  assert.deepEqual(change.data.me.plan.grid[wd], [2, 3]);
  assert.equal((await a.post(`/api/duel/plan/${change.data.me.pending.id}/agree`)).status, 403);
  const rej = await b.post(`/api/duel/plan/${change.data.me.pending.id}/reject`);
  assert.equal(rej.data.friend.pending, null);
  assert.deepEqual(rej.data.friend.plan.grid[wd], [2, 3]);
  // plans in force from before that day
  await pool.query(`UPDATE duel_plans SET valid_from = $1::date - 1`, [date]);
  // 그린램프: a at C.S05 08:55–10:20 (1교시 full, 2교시 left early), b at C.S07 through 1교시
  const at = (/** @type {string} */ t) => `${date} ${t}+09`;
  await pool.query(`INSERT INTO greenlamp_seats(id, user_id, seat, at) VALUES (gen_random_uuid(),$1,'C.S05',$2),(gen_random_uuid(),$1,'',$3),(gen_random_uuid(),$4,'C.S07',$5),(gen_random_uuid(),$4,'',$6)`, [aId, at('08:55'), at('10:20'), bId, at('08:58'), at('09:50')]);
  const d = (await pool.query(`SELECT * FROM duels`)).rows[0];
  const out = await judgeDuel(d, date);
  const res = (/** @type {string} */ u, /** @type {number} */ n) => out.find((x) => x.userId === u && x.n === n)?.result;
  assert.equal(res(aId, 2), 'sat');
  assert.equal(res(aId, 3), 'missed');
  assert.equal(res(bId, 2), 'sat');
  assert.equal((await judgeDuel(d, date)).length, 0);
  const v = await b.get('/api/duel');
  assert.equal(v.data.friend.cans, 1);
  // 샀어요 by the one owing, 확인 by the other
  assert.equal((await a.post('/api/duel/bought', { count: 2 })).status, 400);
  const bought = await a.post('/api/duel/bought', { count: 1 });
  assert.equal(bought.data.duel.payPending.by, 'me');
  assert.equal((await a.post('/api/duel/bought/confirm')).status, 403);
  const paid = await b.post('/api/duel/bought/confirm');
  assert.equal(paid.data.friend.cans, 0);
  assert.equal(paid.data.duel.payPending, null);
  // live status and the full record
  assert.ok('live' in v.data.me);
  const h = await a.get('/api/duel/history');
  assert.equal(h.data.me.sat, 1);
  assert.equal(h.data.me.missed, 1);
  assert.equal(h.data.me.paid, 1);
  assert.equal(h.data.friend.rate, 100);
  assert.equal(h.data.days[0].list.length, 3);
  // the bet: changed only with the friend's 동의
  const ask = await a.post('/api/duel/bet', { bet: '초코우유' });
  assert.equal(ask.data.duel.betPending.by, 'me');
  assert.equal((await a.post('/api/duel/bet/agree')).status, 403);
  const ok = await b.post('/api/duel/bet/agree');
  assert.equal(ok.data.duel.bet, '초코우유');
  assert.equal(ok.data.duel.unit, '개');
  // ending needs both
  const e1 = await a.post('/api/duel/end');
  assert.equal(e1.data.duel.endBy, 'me');
  const e2 = await b.post('/api/duel/end');
  assert.equal(e2.data.duel, null);
});

test('경쟁: a 그린램프 duty table becomes the grid (rows matched by start time)', async () => {
  const { gridOfDuty } = await import('../server/lib/duel.js');
  const times = [['08:30', '08:59'], ['09:00', '09:50'], ['10:00', '10:50'], ['23:00', '23:50']];
  assert.deepEqual(gridOfDuty({ times, duty: { 0: [], 1: [4], 3: [1, 2], 6: [] } }), { 1: [16], 3: [1, 2] });
});
