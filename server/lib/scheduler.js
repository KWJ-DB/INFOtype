// @ts-check
import { addDays, fromMinutes, toMinutes } from './dates.js';

/** @typedef {[number, number]} Interval minutes since midnight, [start, end) */

/** Merge overlapping/adjacent intervals. */
export function mergeIntervals(/** @type {Interval[]} */ intervals) {
  const sorted = intervals.filter(([s, e]) => e > s).map(([s, e]) => /** @type {Interval} */ ([s, e])).sort((a, b) => a[0] - b[0]);
  /** @type {Interval[]} */
  const out = [];
  for (const cur of sorted) {
    const last = out[out.length - 1];
    if (last && cur[0] <= last[1]) last[1] = Math.max(last[1], cur[1]);
    else out.push(cur);
  }
  return out;
}

/**
 * Free windows within [dayStart, dayEnd) not covered by `busy`, at least `minMinutes` long.
 * @param {Interval[]} busy
 * @param {{ dayStart?: number, dayEnd?: number, minMinutes?: number }} [opts]
 */
export function freeSlots(busy, opts = {}) {
  const dayStart = opts.dayStart ?? 7 * 60;
  const dayEnd = opts.dayEnd ?? 23 * 60;
  const min = opts.minMinutes ?? 15;
  /** @type {Interval[]} */
  const free = [];
  let cursor = dayStart;
  for (const [s, e] of mergeIntervals(busy)) {
    if (e <= cursor) continue;
    if (s >= dayEnd) break;
    if (s > cursor) free.push([cursor, Math.min(s, dayEnd)]);
    cursor = Math.max(cursor, e);
  }
  if (cursor < dayEnd) free.push([cursor, dayEnd]);
  return free.filter(([s, e]) => e - s >= min);
}

/** Interval from "HH:MM" strings; a missing/invalid end falls back to `fallback` minutes. */
export function interval(/** @type {string} */ start, /** @type {string | null | undefined} */ end, fallback = 60) {
  const s = toMinutes(start);
  const hasEnd = Boolean(end && /^\d\d:\d\d$/.test(end));
  let e = hasEnd ? toMinutes(/** @type {string} */ (end)) : s + fallback;
  if (hasEnd && e <= s && e + 1440 - s <= 12 * 60) e += 1440; // e.g. 23:30–01:00
  return /** @type {Interval} */ ([s, e > s ? e : s + fallback]);
}

const PRIORITY = /** @type {Record<string, number>} */ ({ high: 0, normal: 1, low: 2 });

/**
 * Place unscheduled tasks into free slots across one or more days.
 * Tasks are ordered by due date, then priority, then duration (longest first),
 * and are only placed on or before their own due date.
 * @param {{ id: string, due_date: string, duration_minutes: number, priority?: string }[]} tasks
 * @param {Record<string, Interval[]>} freeByDate free slots keyed by YYYY-MM-DD (mutated copy is used)
 * @param {{ breakMinutes?: number, step?: number, chunk?: number, minPart?: number }} [opts]
 * @returns {{ placed: { id: string, date: string, start_time: string, minutes: number, part: number, parts: number }[], unplaced: string[] }}
 */
export function autoPlace(tasks, freeByDate, opts = {}) {
  const step = opts.step ?? 5;
  const gap = opts.breakMinutes ?? 10;
  // Long work is split into sittings of at most `chunk` minutes, spread over the days before it is due.
  const chunk = opts.chunk ?? 50;
  const minPart = opts.minPart ?? 20;
  const slots = Object.fromEntries(Object.entries(freeByDate).map(([d, list]) => [d, list.map((x) => /** @type {Interval} */ ([...x]))]));
  const dates = Object.keys(slots).sort();
  const ordered = [...tasks].sort(
    (a, b) =>
      a.due_date.localeCompare(b.due_date) ||
      (PRIORITY[a.priority ?? 'normal'] ?? 1) - (PRIORITY[b.priority ?? 'normal'] ?? 1) ||
      b.duration_minutes - a.duration_minutes,
  );
  /** @type {{ id: string, date: string, start_time: string, minutes: number, part: number, parts: number }[]} */
  const placed = [];
  const unplaced = [];
  /** Take `want` minutes (or at least `least`) from the first slot of `date` that has room. */
  const take = (/** @type {string} */ date, /** @type {number} */ want, /** @type {number} */ least) => {
    for (const slot of slots[date] ?? []) {
      const start = Math.ceil(slot[0] / step) * step;
      const room = Math.floor((slot[1] - start) / step) * step;
      if (room >= least) {
        const len = Math.min(want, room);
        slot[0] = start + len + gap;
        return { start, len };
      }
    }
    return null;
  };
  for (const task of ordered) {
    const need = Math.max(step, Number(task.duration_minutes) || 30);
    const days = dates.filter((d) => d <= task.due_date);
    /** @type {{ date: string, start: number, len: number }[]} */
    const got = [];
    if (need <= chunk) {
      // Short: one sitting, as early as it fits.
      for (const d of days) {
        const t = take(d, need, need);
        if (t) { got.push({ date: d, ...t }); break; }
      }
    }
    if (!got.length) {
      // Long (or no single gap fits): split into sittings, one per day first, then more per day if needed.
      let left = need;
      const size = Math.min(chunk, Math.max(minPart, Math.ceil(need / Math.max(1, Math.ceil(need / chunk)))));
      for (let round = 0; round < 3 && left > 0; round++) {
        for (const d of days) {
          if (left <= 0) break;
          if (round === 0 && got.some((g) => g.date === d)) continue;
          const want = Math.min(size, left);
          const t = take(d, want, Math.min(want, minPart));
          if (t) { got.push({ date: d, ...t }); left -= t.len; }
        }
      }
      if (left > 0) {
        // Not enough room before it is due: give the time back and leave the task as it was.
        for (const g of got) {
          const list = slots[g.date];
          list.push([g.start, g.start + g.len]);
          list.sort((x, y) => x[0] - y[0]);
        }
        unplaced.push(task.id);
        continue;
      }
    }
    got.sort((x, y) => x.date.localeCompare(y.date) || x.start - y.start);
    got.forEach((g, i) => placed.push({ id: task.id, date: g.date, start_time: fromMinutes(g.start), minutes: g.len, part: i + 1, parts: got.length }));
  }
  return { placed, unplaced };
}
