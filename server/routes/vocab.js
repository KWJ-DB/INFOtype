// @ts-check
/**
 * 단어장: a word book split into Days (as vocabulary books are), every word learnt by spaced repetition.
 * The words come from the student's own copy of the book (its PDF). A book keeps its structure: which Days are 유의어,
 * 반의어, 혼동어, 다의어 or 파생어 (`parts`), and which words belong together (`grp`: a synonym set, an antonym pair,
 * a confusable pair, a word family), so a round can ask what really tells them apart.
 */
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { exec, many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { addDays, todayKST } from '../lib/dates.js';
import { notFound } from '../lib/errors.js';
import { parse, z, zInt, zText } from '../lib/validate.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { withDefaults } from './me.js';

const router = Router();

/** Days until the next look at a word, by its box (0 = new). Box 6 counts as learnt for good. */
export const VOCAB_GAPS = [0, 1, 2, 4, 7, 15, 30];
export const MASTERED = 6;

const today = async (/** @type {string} */ userId) => todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);

async function myBook(/** @type {string} */ userId, /** @type {string} */ id) {
  const b = await one('SELECT * FROM vocab_books WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!b) throw notFound('단어장을 찾을 수 없어요.');
  return b;
}

router.get('/books', async (req, res) => {
  const userId = req.session.userId;
  const day = await today(userId);
  const rows = await many(
    `SELECT b.id, b.title, b.daily_days, b.created_at, b.parts,
       (SELECT COUNT(*)::int FROM tasks t WHERE t.user_id=b.user_id AND t.vocab_book_id=b.id AND NOT t.completed AND t.due_date <= $2::date) AS homework,
       (SELECT COUNT(*)::int FROM task_routines r WHERE r.vocab_book_id=b.id) AS routines,
       COUNT(w.id)::int AS total,
       COUNT(w.id) FILTER (WHERE w.box > 0)::int AS learning,
       COUNT(w.id) FILTER (WHERE w.box >= $3)::int AS mastered,
       COUNT(w.id) FILTER (WHERE w.box > 0 AND w.due <= $2::date)::int AS due,
       COALESCE(MAX(w.day), 0)::int AS days
     FROM vocab_books b LEFT JOIN vocab_words w ON w.book_id=b.id
     WHERE b.user_id=$1 GROUP BY b.id ORDER BY b.created_at`,
    [userId, day, MASTERED],
  );
  for (const b of rows) if (!(b.parts ?? []).length && b.total) b.parts = await fillStructure(b.id, b.title).catch(() => []);
  res.json(rows);
});

const zBook = z.object({ title: zText(80).min(1, '이름을 적어 주세요.'), daily_days: zInt(1, 5).default(1) });
router.post('/books', async (req, res) => {
  const b = parse(zBook, req.body);
  const id = uuid();
  await exec('INSERT INTO vocab_books(id, user_id, title, daily_days) VALUES($1,$2,$3,$4)', [id, req.session.userId, b.title, b.daily_days]);
  res.status(201).json({ id, ...b });
});
router.patch('/books/:id', async (req, res) => {
  await myBook(req.session.userId, req.params.id);
  const b = parse(zBook.partial(), req.body);
  if (b.title !== undefined) await exec('UPDATE vocab_books SET title=$2 WHERE id=$1', [req.params.id, b.title]);
  if (b.daily_days !== undefined) await exec('UPDATE vocab_books SET daily_days=$2 WHERE id=$1', [req.params.id, b.daily_days]);
  res.json({ ok: true });
});
router.delete('/books/:id', async (req, res) => {
  await myBook(req.session.userId, req.params.id);
  await exec('DELETE FROM vocab_books WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

/** Every word of a book (or one Day), with how far each one is. */
router.get('/books/:id/words', async (req, res) => {
  await myBook(req.session.userId, req.params.id);
  const day = req.query.day ? Number(req.query.day) : null;
  const rows = await many(
    `SELECT id, day, no, grp, word, meaning, example, box, due::text AS due, seen, wrong FROM vocab_words
     WHERE book_id=$1 AND ($2::int IS NULL OR day=$2) ORDER BY day, no, created_at`,
    [req.params.id, day],
  );
  res.json(rows);
});

const zWord = z.object({ word: zText(120).min(1), meaning: zText(400).default(''), example: zText(600).default('') });
router.post('/books/:id/words', async (req, res) => {
  const userId = req.session.userId;
  await myBook(userId, req.params.id);
  const b = parse(z.object({ day: zInt(1, 999), words: z.array(zWord).min(1).max(600) }), req.body);
  const last = await one('SELECT COALESCE(MAX(no), 0)::int AS n FROM vocab_words WHERE book_id=$1 AND day=$2', [req.params.id, b.day]);
  // a word already in this Day is not added twice (pasting the same page again)
  const have = new Set((await many('SELECT lower(word) AS w FROM vocab_words WHERE book_id=$1 AND day=$2', [req.params.id, b.day])).map((r) => r.w));
  let n = Number(last?.n ?? 0), added = 0;
  for (const w of b.words) {
    if (have.has(w.word.toLowerCase())) continue;
    have.add(w.word.toLowerCase());
    await exec('INSERT INTO vocab_words(id, user_id, book_id, day, no, word, meaning, example) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [uuid(), userId, req.params.id, b.day, ++n, w.word, w.meaning, w.example]);
    added++;
  }
  res.status(201).json({ added, skipped: b.words.length - added });
});
router.patch('/words/:id', async (req, res) => {
  const w = parse(zWord.partial().extend({ day: zInt(1, 999).optional() }), req.body);
  const row = await one('SELECT id FROM vocab_words WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!row) throw notFound('단어를 찾을 수 없어요.');
  for (const k of /** @type {const} */ (['word', 'meaning', 'example', 'day'])) if (w[k] !== undefined) await exec(`UPDATE vocab_words SET ${k}=$2 WHERE id=$1`, [req.params.id, w[k]]);
  res.json({ ok: true });
});
router.delete('/words/:id', async (req, res) => {
  await exec('DELETE FROM vocab_words WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  res.json({ ok: true });
});

/*
 * Word books read from their PDF ahead of time (the pages are pictures, so reading them takes an OCR run that is too
 * heavy for a phone). Kept by the PDF file's SHA-256: only someone who has that very file gets its words.
 */
const BOOKS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vocab-books');
/** @typedef {{ title: string, parts?: { from: number, to: number, kind: string }[], words: { day: number, word: string, meaning: string, example?: string, grp?: number }[] }} KnownBook */
function knownBook(/** @type {string} */ sha) {
  if (!/^[0-9a-f]{64}$/.test(sha)) return null;
  const f = path.join(BOOKS_DIR, `${sha}.json.gz`);
  if (!fs.existsSync(f)) return null;
  return /** @type {KnownBook} */ (JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8')));
}
/**
 * A book brought in before its structure was kept: matched to the known book of the same title, its words get their
 * groups (by Day and spelling; words the student fixed by hand keep no group) and the book its parts.
 */
async function fillStructure(/** @type {string} */ bookId, /** @type {string} */ title) {
  if (!fs.existsSync(BOOKS_DIR)) return [];
  for (const f of fs.readdirSync(BOOKS_DIR)) {
    const k = knownBook(f.replace(/\.json\.gz$/, ''));
    if (!k || k.title !== title || !k.parts?.length) continue;
    const ws = k.words.filter((w) => w.grp != null);
    await exec(`UPDATE vocab_words v SET grp=u.grp FROM unnest($2::int[], $3::text[], $4::int[]) AS u(day, word, grp)
      WHERE v.book_id=$1 AND v.day=u.day AND lower(v.word)=u.word AND v.grp IS NULL`, [bookId, ws.map((w) => w.day), ws.map((w) => w.word.toLowerCase()), ws.map((w) => Number(w.grp))]);
    await exec('UPDATE vocab_books SET parts=$2::jsonb WHERE id=$1', [bookId, JSON.stringify(k.parts)]);
    return k.parts;
  }
  return [];
}
router.post('/pdf', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), book_id: z.string().uuid().optional() }), req.body);
  const known = knownBook(b.sha256);
  if (!known) throw notFound('이 PDF는 아직 읽을 수 없어요.');
  let bookId = b.book_id;
  if (bookId) await myBook(userId, bookId);
  else {
    bookId = uuid();
    await exec('INSERT INTO vocab_books(id, user_id, title, parts) VALUES($1,$2,$3,$4::jsonb)', [bookId, userId, known.title, JSON.stringify(known.parts ?? [])]);
  }
  if (known.parts?.length) await exec(`UPDATE vocab_books SET parts=$2::jsonb WHERE id=$1 AND parts='[]'::jsonb`, [bookId, JSON.stringify(known.parts)]);
  const have = new Set((await many('SELECT day, lower(word) AS w FROM vocab_words WHERE book_id=$1', [bookId])).map((r) => `${r.day}|${r.w}`));
  const nos = new Map();
  /** @type {{ id: string, day: number, no: number, word: string, meaning: string, example: string, grp: number | null }[]} */
  const rows = [];
  for (const w of known.words) {
    const key = `${w.day}|${w.word.toLowerCase()}`;
    if (have.has(key)) continue;
    have.add(key);
    const no = (nos.get(w.day) ?? 0) + 1; nos.set(w.day, no);
    rows.push({ id: uuid(), day: w.day, no, word: w.word, meaning: w.meaning, example: w.example ?? '', grp: w.grp ?? null });
  }
  // all at once (a whole book is a couple of thousand words)
  for (let i = 0; i < rows.length; i += 1000) {
    const part = rows.slice(i, i + 1000);
    await exec(`INSERT INTO vocab_words(id, user_id, book_id, day, no, word, meaning, example, grp)
      SELECT u.id, $1, $2, u.day, u.no, u.word, u.meaning, u.example, u.grp
      FROM unnest($3::uuid[], $4::int[], $5::int[], $6::text[], $7::text[], $8::text[], $9::int[]) AS u(id, day, no, word, meaning, example, grp)`,
      [userId, bookId, part.map((r) => r.id), part.map((r) => r.day), part.map((r) => r.no), part.map((r) => r.word), part.map((r) => r.meaning), part.map((r) => r.example), part.map((r) => r.grp)]);
  }
  const added = rows.length;
  res.status(201).json({ book_id: bookId, title: known.title, added, days: new Set(known.words.map((w) => w.day)).size });
});

/**
 * Today's words: everything due again, then the next Day(s) not started yet (as many Days as the book's daily pace).
 * `day` asks for one Day as it is (all its words), `wrong` for the words missed most.
 */
router.get('/books/:id/study', async (req, res) => {
  const userId = req.session.userId;
  const book = await myBook(userId, req.params.id);
  const d = await today(userId);
  const cols = 'id, day, no, grp, word, meaning, example, box, wrong';
  if (req.query.day) {
    return res.json({ words: await many(`SELECT ${cols} FROM vocab_words WHERE book_id=$1 AND day=$2 ORDER BY no`, [book.id, Number(req.query.day)]), fresh: [] });
  }
  if (req.query.wrong) {
    return res.json({ words: await many(`SELECT ${cols} FROM vocab_words WHERE book_id=$1 AND wrong > 0 AND box < $2 ORDER BY wrong DESC, last_at DESC NULLS LAST LIMIT 60`, [book.id, MASTERED]), fresh: [] });
  }
  const due = await many(`SELECT ${cols} FROM vocab_words WHERE book_id=$1 AND box > 0 AND due <= $2::date ORDER BY due, box, day, no LIMIT 300`, [book.id, d]);
  // the Days started today count towards today's pace
  const startedToday = await one(`SELECT COUNT(DISTINCT day)::int AS n FROM vocab_words WHERE book_id=$1 AND seen > 0 AND (last_at AT TIME ZONE 'Asia/Seoul')::date = $2::date
    AND day NOT IN (SELECT day FROM vocab_words WHERE book_id=$1 AND seen > 0 AND (last_at AT TIME ZONE 'Asia/Seoul')::date < $2::date)`, [book.id, d]);
  const left = Math.max(0, Number(book.daily_days) - Number(startedToday?.n ?? 0));
  const newDays = left ? (await many('SELECT DISTINCT day FROM vocab_words WHERE book_id=$1 AND box = 0 ORDER BY day LIMIT $2', [book.id, left])).map((r) => r.day) : [];
  const fresh = newDays.length ? await many(`SELECT ${cols} FROM vocab_words WHERE book_id=$1 AND box = 0 AND day = ANY($2::int[]) ORDER BY day, no`, [book.id, newDays]) : [];
  res.json({ words: due, fresh, newDays });
});

/** A finished round: each word's first answer moves it up a box (or back to the start). */
router.post('/grades', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ results: z.array(z.object({ id: z.string().uuid(), correct: z.boolean() })).min(1).max(600) }), req.body);
  const d = await today(userId);
  let moved = 0;
  /** @type {string[]} */
  const missed = [];
  for (const r of b.results) {
    const w = await one('SELECT box FROM vocab_words WHERE id=$1 AND user_id=$2', [r.id, userId]);
    if (!w) continue;
    const box = r.correct ? Math.min(MASTERED, Number(w.box) + 1) : 1;
    await exec(`UPDATE vocab_words SET box=$2, due=$3::date, seen=seen+1, wrong=wrong+$4, last_at=now() WHERE id=$1`, [r.id, box, addDays(d, VOCAB_GAPS[box]), r.correct ? 0 : 1]);
    moved++;
    if (!r.correct) missed.push(r.id);
  }
  // a missed word brings its partners back tomorrow too (adapt with adopt, include with exclude): they are learnt apart
  if (missed.length) {
    await exec(`UPDATE vocab_words p SET due=$3::date FROM vocab_words w
      WHERE w.id = ANY($2::uuid[]) AND w.user_id=$1 AND w.grp IS NOT NULL AND p.book_id=w.book_id AND p.grp=w.grp AND p.id <> w.id
        AND p.box > 0 AND p.due > $3::date AND NOT (p.id = ANY($2::uuid[]))`, [userId, missed, addDays(d, 1)]);
  }
  res.json({ ok: true, moved });
});

/** Today's round of a book finished: its 단어 homework (a 반복 숙제 day, and any left from earlier days) is done. */
router.post('/books/:id/done', async (req, res) => {
  const userId = req.session.userId;
  const book = await myBook(userId, req.params.id);
  const d = await today(userId);
  const b = parse(z.object({ started_at: z.string().datetime().optional(), ended_at: z.string().datetime().optional() }), req.body ?? {});
  const tasks = await many(`UPDATE tasks SET completed=true, updated_at=now() WHERE user_id=$1 AND vocab_book_id=$2 AND NOT completed AND due_date <= $3::date RETURNING id, title`, [userId, book.id, d]);
  // the time it took goes into 공부 기록 as 영어 (a minute or more)
  let minutes = 0;
  if (b.started_at && b.ended_at) {
    const m = Math.round((Date.parse(b.ended_at) - Date.parse(b.started_at)) / 60000);
    if (m >= 1 && m <= 300) {
      const { recordStudySession } = await import('./study.js');
      await recordStudySession(userId, { subject: '영어', task_id: tasks[0]?.id ?? null, started_at: b.started_at, ended_at: b.ended_at, mode: 'stopwatch' }).then(() => { minutes = m; }, () => undefined);
    }
  }
  res.json({ done: tasks.length, task_id: tasks[0]?.id ?? null, title: tasks[0]?.title ?? book.title, minutes });
});

export default router;
