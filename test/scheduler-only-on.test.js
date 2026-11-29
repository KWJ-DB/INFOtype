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
