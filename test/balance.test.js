import test, { after } from 'node:test';
import { pool, resetDatabase } from './helpers.js';
after(async () => { await pool.end(); });
import assert from 'node:assert/strict';
import { autoPlace } from '../server/lib/scheduler.js';

test('과목 균형: one subject does not fill a day when there are days left before it is due', () => {
  const free = { '2027-01-04': [[600, 1200]], '2027-01-05': [[600, 1200]], '2027-01-06': [[600, 1200]] };
  const tasks = [
    { id: 'm1', due_date: '2027-01-06', duration_minutes: 50, subject: '수학' },
    { id: 'm2', due_date: '2027-01-06', duration_minutes: 50, subject: '수학' },
    { id: 'm3', due_date: '2027-01-06', duration_minutes: 50, subject: '수학' },
    { id: 'k1', due_date: '2027-01-06', duration_minutes: 50, subject: '국어' },
    { id: 'e1', due_date: '2027-01-06', duration_minutes: 50, subject: '영어' },
  ];
  const { placed } = autoPlace(tasks, free);
  const day = (id) => placed.find((p) => p.id === id)?.date;
  assert.equal(new Set(['m1', 'm2', 'm3'].map(day)).size, 3, 'math spread over three days');
  assert.equal(day('k1'), '2027-01-04', 'other subjects still the earliest day');
  assert.equal(day('e1'), '2027-01-04');
  // due today: no choice, it stays today
  const { placed: p2 } = autoPlace([{ id: 'a', due_date: '2027-01-04', duration_minutes: 50, subject: '수학' }, { id: 'b', due_date: '2027-01-04', duration_minutes: 50, subject: '수학' }], free);
  assert.ok(p2.every((x) => x.date === '2027-01-04'));
});

test('모의고사 점수 기록 feeds 학습 조언', async () => {
  await resetDatabase();
  const { one, many } = await import('../server/db/pool.js');
  const { mockAdvice } = await import('../server/lib/coach.js');
  const u = await one(`INSERT INTO users(id, phone_hash, phone_enc, calendar_token) VALUES (gen_random_uuid(), 'h', 'e', 'tok_mock_advice_test_xxxxxx') RETURNING id`);
  const add = (s, y, m, score, wrong) => many(`INSERT INTO mock_exam_records(id,user_id,title,subject,grade,exam_year,exam_month,score,wrong,completed_at,updated_at) VALUES (gen_random_uuid(),$1,'t',$2,1,$3,$4,$5,$6::jsonb,now(),now())`, [u.id, s, y, m, score, JSON.stringify(wrong)]);
  await add('국어', 2026, 3, 88, [31, 33]);
  await add('국어', 2026, 6, 72, [32, 34, 35, 12]);
  await add('수학', 2026, 6, 92, [21]);
  const lines = (await mockAdvice(u.id)).map((l) => l.text).join('\n');
  assert.match(lines, /국어.*평균 80점/);
  assert.match(lines, /88점에서 72점/);
  assert.match(lines, /국어 오답이 31–40번/);
});
