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
 * A task with `after_ids` (homework that needs other homework done first) goes after those: never on an earlier
 * day, and on the same day only after they end (`doneBy` gives where already-timed ones end).
 * @param {{ id: string, due_date: string, duration_minutes: number, subject?: string | null, priority?: string, only_on?: string | null, move_by?: string | null, move_from?: string | null, after_ids?: string[] | null, group?: string | null, last?: boolean, rank?: number | null, late?: boolean, place_days?: number[] | null }[]} tasks
 * @param {Record<string, Interval[]>} freeByDate free slots keyed by YYYY-MM-DD (mutated copy is used)
 * @param {{ breakMinutes?: number, step?: number, notBefore?: string, afterByDate?: Record<string, number>, doneBy?: Record<string, { date: string, end: number }>, breaks?: Record<string, Interval[]>, periodLen?: number, periodStarts?: number[], focus?: (number | null)[] | null, reserveDays?: Record<string, [number, number]>, subjectWeight?: Record<string, number> }} [opts]
 * @returns {{ placed: { id: string, date: string, start_time: string, minutes: number, part: number, parts: number }[], unplaced: string[], remaining: Record<string, number> }}
 */
export function autoPlace(tasks, freeByDate, opts = {}) {
  const step = opts.step ?? 5;
  const gap = opts.breakMinutes ?? 10;
  const slots = Object.fromEntries(Object.entries(freeByDate).map(([d, list]) => [d, list.map((x) => /** @type {Interval} */ ([...x]))]));
  const dates = Object.keys(slots).sort();
  const sorted = [...tasks].sort(
    (a, b) =>
      a.due_date.localeCompare(b.due_date) ||
      (PRIORITY[a.priority ?? 'normal'] ?? 1) - (PRIORITY[b.priority ?? 'normal'] ?? 1) ||
      b.duration_minutes - a.duration_minutes,
  );
  // what must come first is placed first (a loop of "first"s is broken where it closes)
  const byId = new Map(sorted.map((t) => [t.id, t]));
  /** @type {typeof tasks} */
  const ordered = [];
  const seen = new Set();
  const visit = (/** @type {any} */ t, /** @type {Set<string>} */ path) => {
    if (seen.has(t.id) || path.has(t.id)) return;
    path.add(t.id);
    for (const a of t.after_ids ?? []) { const p = byId.get(a); if (p) visit(p, path); }
    path.delete(t.id);
    seen.add(t.id); ordered.push(t);
  };
  for (const t of sorted) visit(t, new Set());
  // 매일 고정 (단어 last, 매3비 … before it) first, then 밀린 것, so nothing else takes their 교시
  const rk = (/** @type {any} */ t) => (t.rank != null ? t.rank : t.last ? 0 : null);
  // 오늘 마감/다가오는 마감 작업을 먼저 배치한다. 밀린 작업(late)은 오늘·미래 마감 작업을
  // 모두 배치한 뒤에만 시도한다. rank는 같은 마감 우선순위 안에서만 적용한다.
  const overdueByDate = (/** @type {{ due_date: string }} */ t) => Boolean(opts.notBefore && t.due_date < opts.notBefore);
  // 매일 고정 (their own 교시 every day) first; then the nearest deadline first (today's before tomorrow's); 밀린 것
  // (overdue) after everything that is still on time, into the catch-up time first and else the next free time
  ordered.sort((a, b) =>
    ((rk(a) ?? 99) - (rk(b) ?? 99)) ||
    Number(overdueByDate(a) || Boolean(a.late)) - Number(overdueByDate(b) || Boolean(b.late)) ||
    a.due_date.localeCompare(b.due_date) ||
    b.duration_minutes - a.duration_minutes
  );
  // two homeworks of one 학원 in a row: another due the same day goes between them (when what it waits for is already before)
  for (let i = 1; i < ordered.length; i++) {
    const g = ordered[i].group;
    if (!g || ordered[i - 1].group !== g) continue;
    const before = new Set(ordered.slice(0, i).map((t) => t.id));
    const j = ordered.findIndex((t, k) => k > i && t.group !== g && t.due_date === ordered[i].due_date && (t.after_ids ?? []).every((a) => before.has(a) || !byId.has(a)));
    if (j > i) ordered.splice(i, 0, ...ordered.splice(j, 1));
  }
  /** @type {Record<string, { date: string, end: number }>} where each task (or the last piece of it) ends */
  const ends = { ...(opts.doneBy ?? {}) };
  /** @type {{ id: string, date: string, start_time: string, minutes: number, part: number, parts: number }[]} */
  const placed = [];
  const unplaced = [];
  /** @type {Record<string, number>} minutes that did not fit before the deadline */
  const remaining = {};
  /** what is already placed on each day, with its 학원 (two homeworks of one 학원 are not put back to back) */
  /** @type {Record<string, { s: number, e: number, g: string }[]>} */
  const onDay = {};
  const periodLen = opts.periodLen || 50;
  /**
   * 과목 균형: minutes of each subject already put on each day. A task with a subject goes to the earliest day (before it
   * is due) where that subject has less than an hour yet (more for a subject weak in 모의고사), so every day sees
   * several subjects instead of one subject filling a day.
   */
  /** @type {Record<string, Record<string, number>>} */
  const subjDay = {};
  const SUBJ_CAP = 60;
  const starts = [...new Set(opts.periodStarts ?? [])].sort((a, b) => a - b);
  const reserveDays = opts.reserveDays ?? {};
  /**
   * Take `want` minutes (or at least `least`) from `date`. `after`: ignore free time before this minute.
   * Preferred, in order: not right next to homework of the same 학원 (`group`); with 관리형 periods, a period-long task
   * fills one whole period (from its start), and a short one goes into a period already begun before opening a fresh one.
   */
  const focus = opts.focus ?? null;
  /** how well focus goes over [start, start+len): the rated hours' average, 3 when none of them is rated */
  const focusAt = (/** @type {number} */ start, /** @type {number} */ len) => {
    if (!focus) return 3;
    const hs = [];
    for (let m = start; m < start + Math.max(len, 1); m += 60) { const v = focus[Math.floor(m / 60) % 24]; if (v != null) hs.push(v); }
    return hs.length ? hs.reduce((a, b) => a + b, 0) / hs.length : 3;
  };
  /** @param {{ slot: Interval, start: number, len: number }[]} pool  heavy work goes where focus goes best, light work where it goes worst (when it differs by half a point or more) */
  const byFocus = (pool, /** @type {number} */ want) => {
    if (!focus || pool.length < 2 || (want > 30 && want < 40)) return pool[0];
    const heavy = want >= 40;
    let best = pool[0];
    for (const c of pool) if (heavy ? focusAt(c.start, c.len) > focusAt(best.start, best.len) : focusAt(c.start, c.len) < focusAt(best.start, best.len)) best = c;
    return Math.abs(focusAt(best.start, best.len) - focusAt(pool[0].start, pool[0].len)) >= 0.5 ? best : pool[0];
  };
  const take = (/** @type {string} */ date, /** @type {number} */ want, /** @type {number} */ least, after = 0, /** @type {string | null} */ group = null, latest = false, /** @type {number | null} */ rank = null, late = false) => {
    /** @type {{ slot: Interval, start: number, len: number }[]} */
    const cands = [];
    for (const slot of slots[date] ?? []) {
      // where it may start: the gap's start, each 교시's start, and (to follow the focus hours) each full hour
      const hours = focus ? Array.from({ length: 24 }, (_, h) => h * 60).filter((x) => x > slot[0] && x < slot[1]) : [];
      // as late as it goes (단어: the day's last 교시): also right at the end of the gap
      const tail = latest ? [Math.floor((slot[1] - want) / step) * step].filter((x) => x > slot[0]) : [];
      const reserveStart = reserveDays[date]?.[0];
      const pts = [...new Set([slot[0], ...(reserveStart != null && reserveStart > slot[0] && reserveStart < slot[1] ? [reserveStart] : []), ...(opts.breaks?.[date] ? starts.filter((x) => x > slot[0] && x < slot[1]) : []), ...hours, ...tail])].sort((a, b) => a - b);
      for (const p of pts) {
        let start = Math.ceil(Math.max(p, after) / step) * step;
        // 관리형: what fits in one period does not straddle a break (it starts after it instead); longer work runs through
        if (opts.breaks?.[date] && want <= periodLen) {
          const br = opts.breaks[date].find(([a, b]) => start < b && start + Math.min(want, slot[1] - start) > a);
          if (br) start = Math.max(start, br[1]);
        }
        const room = slot[1] - start;
        if (room >= least && !cands.some((c) => c.slot === slot && c.start === start)) cands.push({ slot, start, len: Math.min(want, room) });
      }
    }
    if (!cands.length) return null;
    const near = (/** @type {{ start: number, len: number }} */ c) => Boolean(group) && (onDay[date] ?? []).some((x) => x.g === group && ((x.e <= c.start && c.start - x.e <= gap + 15) || (x.s >= c.start + c.len && x.s - (c.start + c.len) <= gap + 15)));
    const managed = Boolean(opts.breaks?.[date] && starts.length);
    const atStart = (/** @type {{ start: number }} */ c) => starts.includes(c.start);
    const full = managed && want >= periodLen - 10 && want <= periodLen;
    const short = managed && want < periodLen - 10;
    /** @type {((c: { start: number, len: number }) => boolean)[]} */
    const tiers = full
      ? [(c) => atStart(c) && c.len === want && !near(c), (c) => atStart(c) && c.len === want, (c) => !near(c), () => true]
      : short
        ? [(c) => !atStart(c) && c.len === want && !near(c), (c) => !near(c), () => true]
        : [(c) => !near(c), () => true];
    let pick = null;
    // 매일 고정 (단어, 매3비 …): the same 교시 every day, counted from the day's last one; 밀린 것: the 교시 kept for them
    const want0 = rank != null && managed ? starts[starts.length - 1 - rank] : null;
    if (want0 != null) pick = cands.find((c) => c.start === want0 && c.len === want) ?? null;
    // 밀린 것 처리 시간 (일요일 오후): left to them while anything else fits; they go into it first
    const rz = reserveDays[date];
    const inRz = (/** @type {{ start: number, len: number }} */ c) => Boolean(rz) && c.start < rz[1] && c.start + c.len > rz[0];
    const kept = (/** @type {{ start: number, len: number }} */ c) => rank == null && !late && inRz(c);
    if (!pick && late && rz) pick = cands.find((c) => inRz(c) && c.len === want) ?? null;
    if (pick) { /* the set 교시 */ }
    else if (latest || rank != null) {
      // the last 교시 that is free (whole), else the latest place it fits
      for (const t of [(/** @type {any} */ c) => atStart(c) && c.len === want, (/** @type {any} */ c) => c.len === want, () => true]) { const pool = cands.filter(t); if (pool.length) { pick = pool[pool.length - 1]; break; } }
    } else {
      for (const t of tiers) { const pool = cands.filter((c) => t(c) && !kept(c)); if (pool.length) { pick = byFocus(pool, want); break; } }
      if (!pick) pick = cands.find((c) => !kept(c)) ?? cands[0];
    }
    if (!pick) return null;
    const { slot, start, len } = pick;
    if (start > slot[0] + gap) {
      // Keep the part of the gap before it free (split the slot).
      const list = slots[date];
      list.splice(list.indexOf(slot), 0, /** @type {Interval} */ ([slot[0], start - gap]));
    }
    slot[0] = start + len + gap;
    if (group) (onDay[date] ??= []).push({ s: start, e: start + len, g: group });
    return { start, len };
  };
  /** free minutes left on a day */
  const freeOn = (/** @type {string} */ d) => (slots[d] ?? []).reduce((a, x) => a + Math.max(0, x[1] - x[0]), 0);
  for (const task of ordered) {
    const need = Math.max(step, Number(task.duration_minutes) || 30);
    // '오늘 마감'은 미룸 표시가 있더라도 밀린 과거 마감보다 먼저 배정한다.
    const overdue = overdueByDate(task) || Boolean(task.late);
    // `notBefore` keeps work off earlier days (e.g. today), unless the task is due before that day anyway.
    // not before what it needs done first
    let first = null;
    for (const a of task.after_ids ?? []) { const e = ends[a]; if (e && (!first || e.date > first.date || (e.date === first.date && e.end > first.end))) first = e; }
    // 반복 숙제 with chosen weekdays (place_days): only those days
    const okDay = (/** @type {string} */ d) => !task.place_days?.length || task.place_days.includes(new Date(`${d}T12:00:00Z`).getUTCDay());
    const days0 = task.only_on
      ? dates.filter((d) => d === task.only_on)
      : dates.filter((d) => d <= task.due_date && (!opts.notBefore || d >= opts.notBefore || task.due_date < opts.notBefore));
    const days = first ? days0.filter((d) => d >= /** @type {any} */ (first).date) : days0;
    const floor = (/** @type {string} */ d) => (first && first.date === d ? first.end : 0);
    /** @type {{ date: string, start: number, len: number }[]} */
    const got = [];
    // Routine homework goes after that day's classes when there is room then.
    const after = task.only_on && !task.move_by && okDay(task.only_on) ? Math.max(opts.afterByDate?.[task.only_on] ?? 0, floor(task.only_on)) : 0;
    if (after) {
      const t = take(/** @type {string} */ (task.only_on), need, need, after, task.group ?? null, Boolean(task.last), rk(task), overdue);
      if (t) got.push({ date: /** @type {string} */ (task.only_on), ...t });
    }
    /** @returns {boolean} false when nothing of it could be placed in `list` */
    const fill = (/** @type {string[]} */ list) => {
      // First choice: the whole task in one free gap, the earliest one before it is due (과목 균형: a day where its
      // subject has room first; only when it is not due on the first day anyway)
      const subj = task.subject ?? null;
      const cap = subj ? SUBJ_CAP * (opts.subjectWeight?.[subj] ?? 1) : Infinity;
      const roomy = (/** @type {string} */ d) => { const cur = subjDay[d]?.[subj ?? ''] ?? 0; return cur === 0 || cur + need <= cap; };
      const order = subj && list.length > 1 ? [...list.filter(roomy), ...list.filter((d) => !roomy(d))] : list;
      for (const d of got.length ? [] : order) {
        const t = take(d, need, need, floor(d), task.group ?? null, Boolean(task.last), rk(task), overdue);
        if (t) { got.push({ date: d, ...t }); break; }
      }
      if (!got.length && rk(task) != null) {
        // 매일 고정 (단어 …) is never cut into pieces or left with a rest: the latest gap that day, as long as it is
        for (const d of [...list].reverse()) {
          const t = take(d, need, need, floor(d), task.group ?? null, true, rk(task));
          if (t) { got.push({ date: d, ...t }); break; }
        }
        return got.length > 0;
      }
      // A task is indivisible: if no single continuous free interval can fit its full
      // duration before the deadline, leave the entire task unassigned. Never create
      // numbered pieces or a separate "remaining N minutes" task.
      if (!got.length) return false;
      return true;
    };
    let ok;
    // Overdue/moved work is catch-up work, not a reason to consume the next day's
    // normal study slots. Place it only in an explicitly reserved catch-up window.
    if (overdue && !got.length) {
      for (const d of days.filter((x) => reserveDays[x])) {
        const t = take(d, need, need, Math.max(floor(d), reserveDays[d][0]), task.group ?? null, false, null, true);
        if (t) { got.push({ date: d, ...t }); break; }
      }
    }
    if (got.length) ok = true;
    else if (task.only_on && task.move_by && !got.length) {
      // 반복 숙제 of a 학원: any day from the day after the class that gave it up to the day before the next class,
      // whole on the day with the most free time left (so the week stays even); if it does not fit, leave it unplaced.
      // 분량 나누기 (no move_by) stays on its day.
      const moveBy = /** @type {string} */ (task.move_by);
      const from = task.move_from ?? /** @type {string} */ (task.only_on);
      const ok2 = (/** @type {string} */ d) => (!opts.notBefore || d >= opts.notBefore) && (!first || d >= first.date);
      const win0 = dates.filter((d) => d >= from && d <= moveBy && ok2(d));
      // chosen weekdays first; none of them in the window: any day in it
      const win = win0.some(okDay) ? win0.filter(okDay) : win0;
      const list = win.length ? win : days;
      const byRoom = [...list].sort((a, b) => freeOn(b) - freeOn(a) || a.localeCompare(b));
      for (const d of byRoom) {
        const t = take(d, need, need, Math.max(floor(d), opts.afterByDate?.[d] ?? 0), task.group ?? null) ?? take(d, need, need, floor(d), task.group ?? null);
        if (t) { got.push({ date: d, ...t }); break; }
      }
      ok = got.length > 0 || fill(list);
    } else ok = fill(days);
    if (!ok) { unplaced.push(task.id); continue; }
    got.sort((x, y) => x.date.localeCompare(y.date) || x.start - y.start);
    const last = got[got.length - 1];
    if (last) ends[task.id] = { date: last.date, end: last.start + last.len };
    got.forEach((g, i) => placed.push({ id: task.id, date: g.date, start_time: fromMinutes(g.start), minutes: g.len, part: i + 1, parts: got.length }));
    if (task.subject) for (const g of got) { const m = (subjDay[g.date] ??= {}); m[task.subject] = (m[task.subject] ?? 0) + g.len; }
  }
  return { placed, unplaced, remaining };
}
