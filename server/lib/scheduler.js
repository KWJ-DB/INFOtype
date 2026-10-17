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
  const e = end && /^\d\d:\d\d$/.test(end) ? toMinutes(end) : s + fallback;
  return /** @type {Interval} */ ([s, e > s ? e : s + fallback]);
}

const PRIORITY = /** @type {Record<string, number>} */ ({ high: 0, normal: 1, low: 2 });

/**
 * Place unscheduled tasks into free slots across one or more days.
 * Tasks are ordered by due date, then priority, then duration (longest first),
 * and are only placed on or before their own due date.
 * @param {{ id: string, due_date: string, duration_minutes: number, priority?: string }[]} tasks
 * @param {Record<string, Interval[]>} freeByDate free slots keyed by YYYY-MM-DD (mutated copy is used)
 * @param {{ breakMinutes?: number, step?: number }} [opts]
 * @returns {{ placed: { id: string, date: string, start_time: string }[], unplaced: string[] }}
 */
export function autoPlace(tasks, freeByDate, opts = {}) {
  const step = opts.step ?? 5;
  const gap = opts.breakMinutes ?? 10;
  const slots = Object.fromEntries(Object.entries(freeByDate).map(([d, list]) => [d, list.map((x) => /** @type {Interval} */ ([...x]))]));
  const dates = Object.keys(slots).sort();
  const ordered = [...tasks].sort(
    (a, b) =>
      a.due_date.localeCompare(b.due_date) ||
      (PRIORITY[a.priority ?? 'normal'] ?? 1) - (PRIORITY[b.priority ?? 'normal'] ?? 1) ||
      b.duration_minutes - a.duration_minutes,
  );
  const placed = [];
  const unplaced = [];
  for (const task of ordered) {
    const need = Math.max(step, Number(task.duration_minutes) || 30);
    let done = false;
    for (const date of dates) {
      if (date > task.due_date) break;
      const list = slots[date];
      for (const slot of list) {
        const start = Math.ceil(slot[0] / step) * step;
        if (start + need <= slot[1]) {
          placed.push({ id: task.id, date, start_time: fromMinutes(start) });
          slot[0] = start + need + gap;
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (!done) unplaced.push(task.id);
  }
  return { placed, unplaced };
}

/** Backward-planning templates (마감일 역산). offset = days relative to the target date. */
export const PLAN_TEMPLATES = /** @type {const} */ ({
  'exam-teacher': {
    label: '지필평가 출제 (교사)',
    steps: [
      { title: '출제 계획·이원목적분류표 작성', offset: -28, minutes: 90 },
      { title: '문항 원안 작성', offset: -21, minutes: 180 },
      { title: '원안 제출', offset: -14, minutes: 30 },
      { title: '동료 교차 검토', offset: -10, minutes: 60 },
      { title: '수정본 최종 제출', offset: -7, minutes: 60 },
      { title: '인쇄본 검수·보안 점검', offset: -3, minutes: 45 },
      { title: '시험 시행', offset: 0, minutes: 50 },
      { title: '채점·이의신청 처리', offset: 3, minutes: 120 },
    ],
  },
  'exam-student': {
    label: '시험 공부 (학생)',
    steps: [
      { title: '시험 범위·자료 정리', offset: -21, minutes: 60 },
      { title: '개념 1회독', offset: -14, minutes: 120 },
      { title: '문제 풀이', offset: -7, minutes: 120 },
      { title: '오답 정리', offset: -3, minutes: 90 },
      { title: '최종 점검', offset: -1, minutes: 60 },
    ],
  },
  'performance-teacher': {
    label: '수행평가 운영 (교사)',
    steps: [
      { title: '평가 계획·루브릭 확정', offset: -14, minutes: 90 },
      { title: '학생 공지', offset: -10, minutes: 20 },
      { title: '수행평가 실시', offset: 0, minutes: 50 },
      { title: '채점', offset: 3, minutes: 120 },
      { title: '결과 입력·공개', offset: 7, minutes: 45 },
    ],
  },
  'performance-student': {
    label: '수행평가 준비 (학생)',
    steps: [
      { title: '공지 확인·계획 세우기', offset: -10, minutes: 30 },
      { title: '자료 조사', offset: -7, minutes: 90 },
      { title: '초안 작성', offset: -4, minutes: 120 },
      { title: '다듬기·검토', offset: -2, minutes: 60 },
      { title: '제출', offset: 0, minutes: 15 },
    ],
  },
});

/**
 * Resolve plan steps into dated tasks. Steps that would fall before `today`
 * are pulled forward to today and flagged so the UI can warn.
 * @param {string} target
 * @param {{ title: string, offset: number, minutes: number }[]} steps
 * @param {string} today
 */
export function resolvePlan(target, steps, today) {
  return steps
    .map((s) => {
      const ideal = addDays(target, s.offset);
      const late = ideal < today;
      return { title: s.title, due_date: late ? today : ideal, ideal_date: ideal, late, duration_minutes: s.minutes };
    })
    .sort((a, b) => a.due_date.localeCompare(b.due_date));
}
