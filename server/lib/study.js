// @ts-check
import { addDays, weekdayOf } from './dates.js';

/** Days until the next review for each stage (1 → 3 → 7 → 14 → 30 → done). */
export const REVIEW_INTERVALS = [1, 3, 7, 14, 30];

/**
 * Leitner-style scheduling: "알아요" moves up a stage, "몰라요" goes back to stage 0.
 * Passing the last stage marks the item mastered.
 * @param {{ stage: number }} item
 * @param {boolean} remembered
 * @param {string} today
 */
export function nextReview(item, remembered, today) {
  if (!remembered) return { stage: 0, next_review: addDays(today, 1), mastered: false };
  const stage = Math.min(item.stage + 1, REVIEW_INTERVALS.length);
  if (stage >= REVIEW_INTERVALS.length) return { stage, next_review: addDays(today, 60), mastered: true };
  return { stage, next_review: addDays(today, REVIEW_INTERVALS[stage]), mastered: false };
}

/**
 * Next occurrence date for a recurring task.
 * @param {string} date current due date
 * @param {'daily' | 'weekdays' | 'weekly' | 'monthly'} rule
 */
export function nextOccurrence(date, rule) {
  if (rule === 'daily') return addDays(date, 1);
  if (rule === 'weekly') return addDays(date, 7);
  if (rule === 'weekdays') {
    let d = addDays(date, 1);
    while ([0, 6].includes(weekdayOf(d))) d = addDays(d, 1);
    return d;
  }
  // monthly: same day next month, clamped to the month's last day
  const [y, m, day] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

/**
 * Split an amount (pages, problems, lectures) evenly over study days (투데잇-style).
 * @param {{ from: string, to: string, start: number, end: number, weekdays: number[], skip?: string[] }} o
 * @returns {{ date: string, from: number, to: number }[]}
 */
export function splitAmount(o) {
  const days = [];
  const skip = new Set(o.skip ?? []);
  for (let d = o.from; d <= o.to; d = addDays(d, 1)) if (o.weekdays.includes(weekdayOf(d)) && !skip.has(d)) days.push(d);
  const total = o.end - o.start + 1;
  if (!days.length || total <= 0) return [];
  const n = Math.min(days.length, total);
  const base = Math.floor(total / n);
  let extra = total % n;
  const out = [];
  let cursor = o.start;
  for (let i = 0; i < n; i++) {
    const size = base + (extra-- > 0 ? 1 : 0);
    out.push({ date: days[i], from: cursor, to: cursor + size - 1 });
    cursor += size;
  }
  return out;
}
