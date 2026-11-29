// @ts-check
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { pool, resetDatabase } from './helpers.js';

after(async () => { await pool.end(); });

test('sitting down again after a 그린램프 퇴실 is a new 착석', async () => {
  await resetDatabase();
  const { one, exec } = await import('../server/db/pool.js');
  const { recordSeat } = await import('../server/routes/kiosk.js');
  const u = await one(`INSERT INTO users(id, phone_hash, phone_enc, calendar_token) VALUES (gen_random_uuid(), 'h', 'e', 'tok_seat_left_test_xxxxxxx') RETURNING id`);
  await recordSeat(u.id, 'seated');
  assert.equal((await recordSeat(u.id, 'seated')).same, true);
  await exec(`UPDATE kiosk_seat SET at = now() - interval '2 hours' WHERE user_id=$1`, [u.id]);
  await exec(`INSERT INTO cafe_visits(id, user_id, date, entered_at, left_at, minutes) VALUES (gen_random_uuid(), $1, CURRENT_DATE, now() - interval '3 hours', now() - interval '1 hour', 120)`, [u.id]);
  const r = await recordSeat(u.id, 'seated');
  assert.notEqual(r.same, true);
  assert.equal((await one(`SELECT count(*)::int AS c FROM kiosk_seat WHERE user_id=$1`, [u.id])).c, 2);
});
