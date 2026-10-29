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
 * @param {{ id: string, due_date: string, duration_minutes: number, priority?: string, only_on?: string | null }[]} tasks
 * @param {Record<string, Interval[]>} freeByDate free slots keyed by YYYY-MM-DD (mutated copy is used)
 * @param {{ breakMinutes?: number, step?: number, minPart?: number, notBefore?: string, afterByDate?: Record<string, number> }} [opts]
 * @returns {{ placed: { id: string, date: string, start_time: string, minutes: number, part: number, parts: number }[], unplaced: string[], remaining: Record<string, number> }}
 */
export function autoPlace(tasks, freeByDate, opts = {}) {
  const step = opts.step ?? 5;
  const gap = opts.breakMinutes ?? 10;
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
  /** @type {Record<string, number>} minutes that did not fit before the deadline */
  const remaining = {};
  /** Take `want` minutes (or at least `least`) from the first slot of `date` that has room. */
  /** `after`: ignore free time before this minute (e.g. homework goes after school). */
  const take = (/** @type {string} */ date, /** @type {number} */ want, /** @type {number} */ least, after = 0) => {
    for (const slot of slots[date] ?? []) {
      const start = Math.ceil(Math.max(slot[0], after) / step) * step;
      const room = Math.floor((slot[1] - start) / step) * step;
      if (room >= least) {
        const len = Math.min(want, room);
        if (start > slot[0] + gap) {
          // Keep the part of the gap before it free (split the slot).
          const list = slots[date];
          list.splice(list.indexOf(slot), 0, /** @type {Interval} */ ([slot[0], start - gap]));
        }
        slot[0] = start + len + gap;
        return { start, len };
      }
    }
    return null;
  };
  for (const task of ordered) {
    const need = Math.max(step, Number(task.duration_minutes) || 30);
    // `notBefore` keeps work off earlier days (e.g. today), unless the task is due before that day anyway.
    const days = task.only_on
      ? dates.filter((d) => d === task.only_on)
      : dates.filter((d) => d <= task.due_date && (!opts.notBefore || d >= opts.notBefore || task.due_date < opts.notBefore));
    /** @type {{ date: string, start: number, len: number }[]} */
    const got = [];
    // Routine homework goes after that day's classes when there is room then.
    const after = task.only_on ? opts.afterByDate?.[task.only_on] ?? 0 : 0;
    if (after) {
      const t = take(/** @type {string} */ (task.only_on), need, need, after);
      if (t) got.push({ date: /** @type {string} */ (task.only_on), ...t });
    }
    // First choice: the whole task in one free gap, the earliest one before it is due.
    for (const d of got.length ? [] : days) {
      const t = take(d, need, need);
      if (t) { got.push({ date: d, ...t }); break; }
    }
    if (!got.length) {
      // No single gap is long enough: fill the earliest gaps before the deadline, in pieces of at least `minPart`.
      let left = need;
      for (const d of days) {
        while (left > 0) {
          const t = take(d, left, Math.min(left, minPart));
          if (!t) break;
          got.push({ date: d, ...t });
          left -= t.len;
        }
        if (left <= 0) break;
      }
      if (left > 0) {
        // Not enough room before it is due: keep what fits and report the rest so it stays on the list.
        if (!got.length) { unplaced.push(task.id); continue; }
        remaining[task.id] = left;
      }
    }
    got.sort((x, y) => x.date.localeCompare(y.date) || x.start - y.start);
    got.forEach((g, i) => placed.push({ id: task.id, date: g.date, start_time: fromMinutes(g.start), minutes: g.len, part: i + 1, parts: got.length }));
  }
  return { placed, unplaced, remaining };
}
