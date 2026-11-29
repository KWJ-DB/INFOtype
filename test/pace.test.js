// @ts-check
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { pool, resetDatabase } from './helpers.js';

after(async () => { await pool.end(); });

test('반복 숙제 time learns from how long it took (done early: less; ran over: more)', async () => {
  await resetDatabase();
  const { one, exec } = await import('../server/db/pool.js');
  const { learnPace } = await import('../server/lib/pace.js');
  const u = await one(`INSERT INTO users(id, phone_hash, phone_enc, calendar_token) VALUES (gen_random_uuid(), 'hp', 'ep', 'tok_pace_test_xxxxxxxxxxxxx') RETURNING id`);
  const r = await one(`INSERT INTO task_routines(id, user_id, title, weekdays, duration_minutes) VALUES (gen_random_uuid(), $1, '국어', '{0,1,2,3,4,5,6}', 40) RETURNING id`, [u.id]);
  const mk = async (/** @type {string} */ d) => (await one(`INSERT INTO tasks(id, user_id, title, due_date, duration_minutes, routine_id) VALUES (gen_random_uuid(), $1, '국어', $2, 40, $3) RETURNING id`, [u.id, d, r.id])).id;
  const today = await mk('2026-01-10');
  const next = await mk('2026-01-11');
  await exec(`INSERT INTO study_sessions(id, user_id, date, minutes, started_at, ended_at, task_id) VALUES (gen_random_uuid(), $1, '2026-01-10', 20, now(), now(), $2)`, [u.id, today]);
  assert.deepEqual(await learnPace(u.id, today, 'done'), { from: 40, to: 35 });
  assert.equal((await one(`SELECT duration_minutes FROM tasks WHERE id=$1`, [next])).duration_minutes, 35);
  assert.equal((await one(`SELECT duration_minutes FROM task_routines WHERE id=$1`, [r.id])).duration_minutes, 35);
  // ran over: a little more; not started at all: nothing
  assert.deepEqual(await learnPace(u.id, next, 'over', 20), { from: 35, to: 40 });
  assert.equal(await learnPace(u.id, next, 'over', 0), null);
});
