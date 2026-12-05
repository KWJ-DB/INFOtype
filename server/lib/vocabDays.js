// @ts-check
import { exec, many } from '../db/pool.js';
import { todayKST } from './dates.js';
import { getUser, userSettings } from './accounts.js';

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
    const fresh = (await many('SELECT DISTINCT day FROM vocab_words WHERE book_id=$1 AND box = 0 ORDER BY day', [book])).map((r) => Number(r.day));
    const begun = (await many(`SELECT DISTINCT day FROM vocab_words WHERE book_id=$1 AND seen > 0 AND ((last_at AT TIME ZONE 'Asia/Seoul') - make_interval(hours => $3))::date = $2::date
      AND day NOT IN (SELECT day FROM vocab_words WHERE book_id=$1 AND seen > 0 AND ((last_at AT TIME ZONE 'Asia/Seoul') - make_interval(hours => $3))::date < $2::date) ORDER BY day`, [book, today, reset])).map((r) => Number(r.day));
    // 한 시간 분량: new words take about 45 seconds each in the careful quiz, and a quarter of the hour is kept for the
    // review that comes due; so each day takes the Days whose words fit in 45 minutes (at least one Day)
    const words = new Map((await many('SELECT day, COUNT(*)::int AS n FROM vocab_words WHERE book_id=$1 GROUP BY day', [book])).map((r) => [Number(r.day), Number(r.n)]));
    const fits = (/** @type {number[]} */ ds) => ds.reduce((a, d) => a + (words.get(d) ?? 30), 0) * 0.75 <= 45;
    let at = 0;
    for (const t of list) {
      const own = t.d === today ? begun.filter((d, i) => i === 0 || fits(begun.slice(0, i + 1))) : [];
      const take = [];
      while (at < fresh.length && (own.length + take.length === 0 || fits([...own, ...take, fresh[at]]))) take.push(fresh[at++]);
      const l = label([...own, ...take]);
      if (l !== t.range) await exec('UPDATE tasks SET material_range=$2, updated_at=now() WHERE id=$1', [t.id, l]);
      await exec('UPDATE tasks SET duration_minutes=60, updated_at=now() WHERE id=$1 AND duration_minutes <> 60 AND start_time IS NULL', [t.id]);
    }
  }
}
