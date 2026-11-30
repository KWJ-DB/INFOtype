// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoPlace } from '../server/lib/scheduler.js';

test("반복 숙제 with no room on its day moves up to the day before its 학원; 분량 나누기 stays", () => {
  const free = { '2026-12-01': [[600, 620]], '2026-12-02': [[1320, 1425]] };
  const r = autoPlace([{ id: 'a', due_date: '2026-12-03', duration_minutes: 60, only_on: '2026-12-01', move_by: '2026-12-02' }], /** @type {any} */ (free));
  assert.deepEqual(r.unplaced, []);
  assert.equal(r.placed.length, 1);
  assert.equal(r.placed[0].date, '2026-12-02');
  // a full day: done ahead (from the class that gave it)
  const ahead = autoPlace([{ id: 'd', due_date: '2026-12-03', duration_minutes: 60, only_on: '2026-12-02', move_from: '2026-12-01', move_by: '2026-12-02' }], /** @type {any} */ ({ '2026-12-01': [[1200, 1300]], '2026-12-02': [[600, 620]] }));
  assert.equal(ahead.placed[0].date, '2026-12-01');
  // 분량 나누기 (no move_by) stays on its day
  const r3 = autoPlace([{ id: 'c', due_date: '2026-12-03', duration_minutes: 60, only_on: '2026-12-01' }], /** @type {any} */ (free));
  assert.ok(r3.placed.every((p) => p.date === '2026-12-01'));
  // never after its deadline: what fits on its day is placed, the rest is reported
  const r2 = autoPlace([{ id: 'b', due_date: '2026-12-01', duration_minutes: 60, only_on: '2026-12-01' }], /** @type {any} */ (free));
  assert.ok(r2.placed.every((p) => p.date === '2026-12-01'));
  assert.equal(r2.remaining.b, 40);
});

test('학원 반복 숙제 goes to the freest day between its classes; a 50-minute task fills a whole period; one 학원 not back to back', () => {
  // window 12-02..12-04: 12-03 has the most free time
  const free = { '2026-12-01': [[540, 1200]], '2026-12-02': [[540, 600]], '2026-12-03': [[540, 900]], '2026-12-04': [[540, 660]] };
  const r = autoPlace([{ id: 'a', due_date: '2026-12-04', duration_minutes: 50, only_on: '2026-12-02', move_from: '2026-12-02', move_by: '2026-12-04' }], /** @type {any} */ (free));
  assert.equal(r.placed[0].date, '2026-12-03');
  // 관리형: periods 9:00, 10:00, 11:00 (50 minutes, 10-minute breaks). A short task is placed first and opens 9:00;
  // the 50-minute one takes a whole fresh period (10:00), the second short one goes into the 9:00 period already begun.
  const breaks = { '2026-12-05': [[590, 600], [650, 660]] };
  const r2 = autoPlace([
    { id: 's1', due_date: '2026-12-05', duration_minutes: 20 },
    { id: 'f', due_date: '2026-12-06', duration_minutes: 50 },
    { id: 's2', due_date: '2026-12-06', duration_minutes: 20 },
  ], /** @type {any} */ ({ '2026-12-05': [[540, 710]], '2026-12-06': [] }), { breakMinutes: 5, breaks: /** @type {any} */ (breaks), periodLen: 50, periodStarts: [540, 600, 660] });
  const at = Object.fromEntries(r2.placed.map((p) => [p.id, p.start_time]));
  assert.equal(at.s1, '09:00');
  assert.equal(at.f, '10:00');
  assert.equal(at.s2, '09:25');
  // two homeworks of one 학원 are not put right after each other when another place exists
  const r3 = autoPlace([
    { id: 'm1', due_date: '2026-12-07', duration_minutes: 30, group: '수학학원' },
    { id: 'm2', due_date: '2026-12-07', duration_minutes: 30, group: '수학학원' },
    { id: 'e1', due_date: '2026-12-07', duration_minutes: 30, group: '영어학원' },
  ], /** @type {any} */ ({ '2026-12-07': [[540, 900]] }), { breakMinutes: 5 });
  const order = [...r3.placed].sort((a, b) => a.start_time.localeCompare(b.start_time)).map((p) => p.id);
  assert.notDeepEqual(order.slice(0, 2), ['m1', 'm2']);
  assert.notDeepEqual(order.slice(1, 3), ['m1', 'm2']);
});

test('집중도: heavy work goes to the hours focus goes best, light work to the weaker ones', () => {
  const focus = Array(24).fill(null);
  focus[14] = 2; focus[15] = 2; focus[19] = 5; focus[20] = 5;
  const r = autoPlace([
    { id: 'big', due_date: '2026-12-08', duration_minutes: 60 },
    { id: 'small', due_date: '2026-12-08', duration_minutes: 30 },
  ], /** @type {any} */ ({ '2026-12-08': [[840, 1320]] }), { breakMinutes: 15, focus });
  const at = Object.fromEntries(r.placed.map((p) => [p.id, p.start_time]));
  assert.equal(at.big, '19:00');
  assert.equal(at.small, '14:00');
});

test('단어 goes to the day\'s last free 교시, before anything else takes it', () => {
  const breaks = { '2026-12-09': [[590, 600], [650, 660], [710, 720]] };
  const r = autoPlace([
    { id: 'hw', due_date: '2026-12-09', duration_minutes: 50 },
    { id: 'hw2', due_date: '2026-12-09', duration_minutes: 50 },
    { id: 'v', due_date: '2026-12-09', duration_minutes: 30, only_on: '2026-12-09', last: true },
  ], /** @type {any} */ ({ '2026-12-09': [[540, 770]] }), { breakMinutes: 5, breaks: /** @type {any} */ (breaks), periodLen: 50, periodStarts: [540, 600, 660, 720] });
  const at = Object.fromEntries(r.placed.map((p) => [p.id, p.start_time]));
  assert.equal(at.v, '12:00');
  assert.ok(at.hw !== '12:00' && at.hw2 !== '12:00');
});

test('매일 고정: 단어 in the last 교시, 매3비 right before it every day; the 교시 before them waits for 밀린 것', () => {
  const day = (d) => ({ [d]: [[540, 830]] });
  const breaks = (d) => ({ [d]: [[590, 600], [650, 660], [710, 720], [770, 780]] });
  for (const d of ['2026-12-10', '2026-12-11']) {
    const r = autoPlace([
      { id: 'a', due_date: d, duration_minutes: 50 },
      { id: 'b', due_date: d, duration_minutes: 50 },
      { id: 'c', due_date: d, duration_minutes: 50 },
      { id: 'm3', due_date: d, duration_minutes: 50, only_on: d, rank: 1 },
      { id: 'v', due_date: d, duration_minutes: 30, only_on: d, rank: 0 },
    ], /** @type {any} */ (day(d)), { breakMinutes: 5, breaks: /** @type {any} */ (breaks(d)), periodLen: 50, periodStarts: [540, 600, 660, 720, 780], reserve: 660 });
    const at = Object.fromEntries(r.placed.map((p) => [p.id, p.start_time]));
    assert.equal(at.v, '13:00');
    assert.equal(at.m3, '12:00');
    // a, b take 9:00 and 10:00; c has nowhere else but the kept 11:00
    assert.deepEqual([at.a, at.b].sort(), ['09:00', '10:00']);
    const late = autoPlace([{ id: 'x', due_date: d, duration_minutes: 50 }, { id: 'old', due_date: d, duration_minutes: 50, late: true }],
      /** @type {any} */ (day(d)), { breakMinutes: 5, breaks: /** @type {any} */ (breaks(d)), periodLen: 50, periodStarts: [540, 600, 660, 720, 780], reserve: 660 });
    const at2 = Object.fromEntries(late.placed.map((p) => [p.id, p.start_time]));
    assert.equal(at2.old, '11:00');
    assert.equal(at2.x, '09:00');
  }
});
