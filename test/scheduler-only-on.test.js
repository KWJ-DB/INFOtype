// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoPlace } from '../server/lib/scheduler.js';

test("a day's homework with no room on its own day goes to free time before its deadline", () => {
  const free = { '2026-12-01': [[600, 620]], '2026-12-02': [[1320, 1425]] };
  const r = autoPlace([{ id: 'a', due_date: '2026-12-03', duration_minutes: 60, only_on: '2026-12-01' }], /** @type {any} */ (free));
  assert.deepEqual(r.unplaced, []);
  assert.equal(r.placed.length, 1);
  assert.equal(r.placed[0].date, '2026-12-02');
  // never after its deadline: what fits on its day is placed, the rest is reported
  const r2 = autoPlace([{ id: 'b', due_date: '2026-12-01', duration_minutes: 60, only_on: '2026-12-01' }], /** @type {any} */ (free));
  assert.ok(r2.placed.every((p) => p.date === '2026-12-01'));
  assert.equal(r2.remaining.b, 40);
});
