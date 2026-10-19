// @ts-check
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client, pool, resetDatabase, startServer } from './helpers.js';
import { addDays, mondayOf, todayKST } from '../server/lib/dates.js';

/** @type {import('node:http').Server} */
let server;
/** @type {string} */
let base;
const realFetch = globalThis.fetch;
/** @type {string[]} */
const neisCalls = [];

before(async () => {
  await resetDatabase();
  ({ server, base } = await startServer());
  // Pretend to be NEIS: my class has 수학(1)·영어(2) on Monday and 과학(1) on Tuesday of next week.
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname !== 'open.neis.go.kr') return realFetch(input, init);
    neisCalls.push(url.search);
    const mon = mondayOf(addDays(todayKST(), 7)).replaceAll('-', '');
    const from = url.searchParams.get('TI_FROM_YMD');
    const tue = addDays(mondayOf(addDays(todayKST(), 7)), 1).replaceAll('-', '');
    const rows = from === mon
      ? [{ ALL_TI_YMD: mon, PERIO: '1', ITRT_CNTNT: '수학' }, { ALL_TI_YMD: mon, PERIO: '2', ITRT_CNTNT: '영어' }, { ALL_TI_YMD: tue, PERIO: '1', ITRT_CNTNT: '-과학' }]
      : [];
    const body = rows.length ? { hisTimetable: [{ head: [] }, { row: rows }] } : { RESULT: { CODE: 'INFO-200', MESSAGE: '해당하는 데이터가 없습니다.' } };
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  };
});
after(async () => {
  globalThis.fetch = realFetch;
  server.close();
  await pool.end();
});

test('week view uses my class timetable from NEIS; fixed timetable is the fallback', async () => {
  const c = new Client(base);
  await c.login();
  const nextMon = mondayOf(addDays(todayKST(), 7));
  // Fixed timetable has 국어 on Monday period 1 — NEIS should win for weeks it covers.
  await c.put('/api/timetable', { weekday: 1, period: 1, subject: '국어' });
  const status0 = await c.get('/api/school/status');
  assert.equal(status0.data.configured, false);

  await c.post('/api/school/settings', { schoolName: '테스트고', schoolOfficeCode: 'B10', schoolCode: '7010000', schoolLevel: 'his', schoolGrade: '2', schoolClass: '3', apiKey: 'test-key' });
  const status = await c.get('/api/school/status');
  assert.deepEqual([status.data.configured, status.data.hasKey, status.data.grade, status.data.class], [true, true, '2', '3']);

  const week = await c.get(`/api/schedule/week?from=${nextMon}&external=0`);
  const mon = week.data.days[0].blocks.filter((/** @type {any} */ b) => b.kind === 'lesson');
  assert.deepEqual(mon.map((/** @type {any} */ b) => b.title), ['수학', '영어']);
  assert.equal(mon[0].source, '나이스');
  assert.equal(mon[0].start, 8 * 60 + 40, 'bell schedule gives the time');
  const tue = week.data.days[1].blocks.filter((/** @type {any} */ b) => b.kind === 'lesson');
  assert.deepEqual(tue.map((/** @type {any} */ b) => b.title), ['과학'], 'leading dash from NEIS is removed');
  assert.equal(week.data.days[2].blocks.filter((/** @type {any} */ b) => b.kind === 'lesson').length, 0, 'NEIS week: days without data have no lessons');

  // A week NEIS does not cover falls back to the fixed timetable.
  const later = await c.get(`/api/schedule/week?from=${addDays(nextMon, 21)}&external=0`);
  assert.deepEqual(later.data.days[0].blocks.filter((/** @type {any} */ b) => b.kind === 'lesson').map((/** @type {any} */ b) => b.title), ['국어']);

  const tt = await c.get(`/api/school/timetable?from=${nextMon}`);
  assert.equal(tt.data.days[0].lessons.length, 2);
  assert.ok(neisCalls.filter((q) => /Timetable/i.test(q)).every((q) => q.includes('GRADE=2') && (q.includes('CLASS_NM=3') || q.includes('CLASS_NM=03')) && q.includes('KEY=test-key')));

  const imported = await c.post('/api/school/timetable/import', { from: nextMon });
  assert.equal(imported.data.saved, 3);
  const fixed = (await c.get('/api/timetable')).data;
  assert.equal(fixed.find((/** @type {any} */ l) => l.weekday === 1 && l.period === 1).subject, '수학');
});
