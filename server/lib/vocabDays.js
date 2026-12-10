// @ts-check
import { exec, many } from '../db/pool.js';
import { addDays, todayKST } from './dates.js';
import { getUser, userSettings } from './accounts.js';


// 한 시간 분량: a new word takes about 45 seconds in the careful quiz, a word coming back for review about 24
export const HOUR = 60, NEW_MIN = 0.75, REVIEW_MIN = 0.4;
const GAPS = [0, 1, 2, 4, 7, 15, 30];

/**
 * The new Days that fit in the hour on each coming day, after that day's reviews: the reviews pile up as Days are
 * learnt (each word comes back after 1, 2, 4, 7 … days), so later days take fewer new Days, or none.
 * @param {{ day: number, box: number, due: string | null }[]} words  the book's words now
 * @param {string[]} dates  the days to plan, in order (the first may be today)
 * @param {number[]} begunToday  Days already started today (they count in today's hour)
 * @returns {Record<string, number[]>} new Days by date
 */
export function planHour(words, dates, begunToday = []) {
  const w = words.map((x) => ({ ...x }));
  const byDay = new Map();
  for (const x of w) byDay.set(x.day, [...(byDay.get(x.day) ?? []), x]);
  const freshDays = [...new Set(w.filter((x) => x.box === 0).map((x) => x.day))].sort((a, b) => a - b);
  /** @type {Record<string, number[]>} */
  const out = {};
  let at = 0;
  dates.forEach((d, i) => {
    const due = w.filter((x) => x.box > 0 && x.box < 6 && x.due && x.due <= d);
    let left = HOUR - due.length * REVIEW_MIN;
    for (const x of due) { x.box = Math.min(6, x.box + 1); x.due = addDays(d, GAPS[x.box]); }
    const take = [];
    const own = i === 0 ? begunToday : [];
    for (const day of own) left -= (byDay.get(day) ?? []).length * NEW_MIN;
    // One new Day per study day. If a Day has already been started today, the next Day waits until tomorrow.
    while (!own.length && take.length === 0 && at < freshDays.length) {
      const day = freshDays[at];
      if (own.includes(day)) { at++; continue; }
      const cost = (byDay.get(day) ?? []).length * NEW_MIN;
      // the first new Day may run ten minutes over the hour; more only while they fit
      if (cost > left + (take.length === 0 && own.length === 0 ? 10 : 0)) break;
      take.push(day); left -= cost; at++;
      for (const x of byDay.get(day) ?? []) { x.box = 1; x.due = addDays(d, 1); }
    }
    out[d] = [...own, ...take];
  });
  return out;
}

const label = (/** @type {number[]} */ days) => {
  if (!days.length) return '복습';
  const s = [...days].sort((a, b) => a - b);
  const run = s.every((d, i) => i === 0 || d === s[i - 1] + 1);
  return run && s.length > 1 ? `Day ${s[0]}–${s[s.length - 1]}` : `Day ${s.join(', ')}`;
};

/**
 * 단어 숙제 carry their Day: the coming ones, in date order, each take the book's pace of Days not started yet
 * (today's keeps the Days already begun today). Shown with the task like a book's range.
 * @param {string} userId
 */
export async function labelVocabDays(userId) {
  const reset = Number(userSettings(await getUser(userId)).dayResetHour ?? 4);
  const today = todayKST(reset);
  const tasks = await many(`SELECT t.id, t.due_date::text AS d, t.vocab_book_id AS book, COALESCE(t.material_range, '') AS range, b.daily_days
    FROM tasks t JOIN vocab_books b ON b.id = t.vocab_book_id
    WHERE t.user_id=$1 AND NOT t.completed AND NOT t.dropped AND t.due_date >= $2::date ORDER BY t.vocab_book_id, t.due_date, t.created_at`, [userId, today]).catch(() => []);
  /** @type {Map<string, any[]>} */
  const byBook = new Map();
  for (const t of tasks) byBook.set(t.book, [...(byBook.get(t.book) ?? []), t]);
  for (const [book, list] of byBook) {
    const begun = (await many(`SELECT DISTINCT day FROM vocab_words WHERE book_id=$1 AND seen > 0 AND ((last_at AT TIME ZONE 'Asia/Seoul') - make_interval(hours => $3))::date = $2::date
      AND day NOT IN (SELECT day FROM vocab_words WHERE book_id=$1 AND seen > 0 AND ((last_at AT TIME ZONE 'Asia/Seoul') - make_interval(hours => $3))::date < $2::date) ORDER BY day`, [book, today, reset])).map((r) => Number(r.day));
    const words = (await many('SELECT day, box, due::text AS due FROM vocab_words WHERE book_id=$1', [book])).map((r) => ({ day: Number(r.day), box: Number(r.box), due: r.due }));
    const dates = [...new Set(list.map((t) => t.d))].sort();
    const plan = planHour(words, dates, begun);
    const usedOn = new Set();
    for (const t of list) {
      // two tasks of one book on one day: the Days go with the first
      const days = usedOn.has(t.d) ? [] : plan[t.d] ?? [];
      usedOn.add(t.d);
      const l = label(days);
      if (l !== t.range) await exec('UPDATE tasks SET material_range=$2, updated_at=now() WHERE id=$1', [t.id, l]);
      await exec('UPDATE tasks SET duration_minutes=60, updated_at=now() WHERE id=$1 AND duration_minutes <> 60 AND start_time IS NULL', [t.id]);
    }
  }
}
