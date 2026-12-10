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

test('away only inside the break (:50 to the hour) is 쉬는 시간', async () => {
  const { inBreak } = await import('../server/routes/kiosk.js');
  const t = (/** @type {string} */ hm) => new Date(`2026-11-29T${hm}:00+09:00`);
  assert.equal(inBreak(t('13:52'), t('13:58')), true);
  assert.equal(inBreak(new Date(t('13:50').getTime() + 30_000), t('14:00')), true);
  assert.equal(inBreak(t('13:50'), t('13:55')), false);
  assert.equal(inBreak(t('13:52'), t('14:03')), false);
  assert.equal(inBreak(t('13:40'), t('13:55')), false);
});


test('15분 이내 복귀 또는 :50부터 다음 정각까지 복귀는 자동 쉬는 시간', async () => {
  const { isAutomaticBreak } = await import('../server/routes/kiosk.js');
  const t = (/** @type {string} */ hm) => new Date(`2026-11-29T${hm}:00+09:00`);
  assert.equal(isAutomaticBreak(15 * 60_000, t('13:10'), t('13:25')), false);
  assert.equal(isAutomaticBreak(15 * 60_000 + 1, t('13:10'), t('13:25')), false);
  assert.equal(isAutomaticBreak(30 * 60_000, t('13:52'), t('14:00')), true);
});

test('자리비움은 15분까지, 15분 초과 2시간 미만은 외출, 2시간부터 퇴실', async () => {
  const { awayKind } = await import('../server/routes/kiosk.js');
  assert.equal(awayKind(1), 'away');
  assert.equal(awayKind(15 * 60_000), 'away');
  assert.equal(awayKind(15 * 60_000 + 1), 'outing');
  assert.equal(awayKind(2 * 60 * 60_000), 'left');
  assert.equal(awayKind(3 * 60 * 60_000), 'left');
});
