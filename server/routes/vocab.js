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

const LIST = `SELECT b.id, b.title, b.daily_days, b.created_at, b.parts, b.version,
       (SELECT COUNT(*)::int FROM tasks t WHERE t.user_id=b.user_id AND t.vocab_book_id=b.id AND NOT t.completed AND t.due_date <= $2::date) AS homework,
       (SELECT COUNT(*)::int FROM task_routines r WHERE r.vocab_book_id=b.id) AS routines,
       COUNT(w.id)::int AS total,
       COUNT(w.id) FILTER (WHERE w.box > 0)::int AS learning,
       COUNT(w.id) FILTER (WHERE w.box >= $3)::int AS mastered,
       COUNT(w.id) FILTER (WHERE w.box > 0 AND w.due <= $2::date)::int AS due,
       COALESCE(MAX(w.day), 0)::int AS days
     FROM vocab_books b LEFT JOIN vocab_words w ON w.book_id=b.id
     WHERE b.user_id=$1 GROUP BY b.id ORDER BY b.created_at`;

router.get('/books', async (req, res) => {
  const userId = req.session.userId;
  const day = await today(userId);
  const rows = await many(LIST, [userId, day, MASTERED]);
  // a book brought in from an earlier reading of its PDF takes the newer one (progress and hand fixes kept)
  let synced = false;
  for (const b of rows) {
    const k = knownByTitle(b.title);
    if (k && Number(b.version) < Number(k.version ?? 1) && ((b.parts ?? []).length || b.total >= 500)) { await syncBook(userId, b.id, k).catch(() => undefined); synced = true; }
  }
  if (synced) return res.json(await many(LIST, [userId, day, MASTERED]));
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
  for (const k of /** @type {const} */ (['word', 'meaning', 'example', 'day'])) if (w[k] !== undefined) await exec(`UPDATE vocab_words SET ${k}=$2, edited=true WHERE id=$1`, [req.params.id, w[k]]);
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
/** @typedef {{ title: string, version?: number, parts?: { from: number, to: number, kind: string }[], words: { day: number, word: string, meaning: string, example?: string, grp?: number }[] }} KnownBook */
function knownBook(/** @type {string} */ sha) {
  if (!/^[0-9a-f]{64}$/.test(sha)) return null;
  const f = path.join(BOOKS_DIR, `${sha}.json.gz`);
  if (!fs.existsSync(f)) return null;
  return /** @type {KnownBook} */ (JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8')));
}
const known = new Map();
/** Every word book read ahead, by title (the newest reading of each). */
function knownByTitle(/** @type {string} */ title) {
  if (!known.size && fs.existsSync(BOOKS_DIR)) {
    for (const f of fs.readdirSync(BOOKS_DIR)) {
      const k = knownBook(f.replace(/\.json\.gz$/, ''));
      if (k && (!known.has(k.title) || Number(k.version ?? 1) > Number(known.get(k.title).version ?? 1))) known.set(k.title, k);
    }
  }
  return known.get(title) ?? null;
}

/**
 * Bring a book up to the newer reading: each word of the reading finds its row (same Day and spelling, in order),
 * takes the new meaning, example, group and place (a word fixed by hand keeps its text); words the reading missed
 * before are added, and rows the new reading no longer has go if they were never studied.
 * @param {string} userId @param {string} bookId @param {KnownBook} k
 */
async function syncBook(userId, bookId, k) {
  const rows = await many('SELECT id, day, lower(word) AS w, meaning, edited, seen FROM vocab_words WHERE book_id=$1 ORDER BY day, no, created_at', [bookId]);
  const pool = new Map();
  for (const r of rows) { const key = `${r.day}|${r.w}`; pool.set(key, [...(pool.get(key) ?? []), r]); }
  const used = new Set();
  /** @type {any[]} */ const upd = []; /** @type {any[]} */ const add = [];
  const nos = new Map();
  for (const w of k.words) {
    const no = (nos.get(w.day) ?? 0) + 1; nos.set(w.day, no);
    const cands = (pool.get(`${w.day}|${w.word.toLowerCase()}`) ?? []).filter((r) => !used.has(r.id));
    const r = cands.find((c) => c.meaning === w.meaning) ?? cands[0];
    if (r) { used.add(r.id); upd.push({ id: r.id, no, grp: w.grp ?? null, meaning: r.edited ? null : w.meaning, example: r.edited ? null : (w.example ?? '') }); }
    else add.push({ id: uuid(), day: w.day, no, word: w.word, meaning: w.meaning, example: w.example ?? '', grp: w.grp ?? null });
  }
  for (let i = 0; i < upd.length; i += 1000) {
    const p = upd.slice(i, i + 1000);
    await exec(`UPDATE vocab_words v SET no=u.no, grp=u.grp, meaning=COALESCE(u.meaning, v.meaning), example=COALESCE(u.example, v.example)
      FROM unnest($2::uuid[], $3::int[], $4::int[], $5::text[], $6::text[]) AS u(id, no, grp, meaning, example) WHERE v.id=u.id AND v.book_id=$1`,
    [bookId, p.map((x) => x.id), p.map((x) => x.no), p.map((x) => x.grp), p.map((x) => x.meaning), p.map((x) => x.example)]);
  }
  await insertWords(userId, bookId, add);
  const gone = rows.filter((r) => !used.has(r.id) && !r.edited && !Number(r.seen)).map((r) => r.id);
  if (gone.length) await exec('DELETE FROM vocab_words WHERE book_id=$1 AND id = ANY($2::uuid[])', [bookId, gone]);
  // what is left over (studied or fixed by hand) goes after the book's own words of its Day
  await exec(`UPDATE vocab_words SET no = 10000 + no, grp = NULL WHERE book_id=$1 AND NOT (id = ANY($2::uuid[]))`, [bookId, [...used, ...add.map((x) => x.id)]]);
  await exec('UPDATE vocab_books SET parts=$2::jsonb, version=$3 WHERE id=$1', [bookId, JSON.stringify(k.parts ?? []), Number(k.version ?? 1)]);
}

/** @param {string} userId @param {string} bookId @param {{ id: string, day: number, no: number, word: string, meaning: string, example: string, grp: number | null }[]} rows */
async function insertWords(userId, bookId, rows) {
  for (let i = 0; i < rows.length; i += 1000) {
    const part = rows.slice(i, i + 1000);
    await exec(`INSERT INTO vocab_words(id, user_id, book_id, day, no, word, meaning, example, grp)
      SELECT u.id, $1, $2, u.day, u.no, u.word, u.meaning, u.example, u.grp
      FROM unnest($3::uuid[], $4::int[], $5::int[], $6::text[], $7::text[], $8::text[], $9::int[]) AS u(id, day, no, word, meaning, example, grp)`,
    [userId, bookId, part.map((r) => r.id), part.map((r) => r.day), part.map((r) => r.no), part.map((r) => r.word), part.map((r) => r.meaning), part.map((r) => r.example), part.map((r) => r.grp)]);
  }
}

router.post('/pdf', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), book_id: z.string().uuid().optional() }), req.body);
  const k = knownBook(b.sha256);
  if (!k) throw notFound('이 PDF는 아직 읽을 수 없어요.');
  const days = new Set(k.words.map((w) => w.day)).size;
  // into a book already there: brought up to this reading, nothing doubled
  if (b.book_id) {
    await myBook(userId, b.book_id);
    const before = Number((await one('SELECT COUNT(*)::int AS n FROM vocab_words WHERE book_id=$1', [b.book_id]))?.n ?? 0);
    await syncBook(userId, b.book_id, k);
    const after = Number((await one('SELECT COUNT(*)::int AS n FROM vocab_words WHERE book_id=$1', [b.book_id]))?.n ?? 0);
    return res.status(201).json({ book_id: b.book_id, title: k.title, added: Math.max(0, after - before), days });
  }
  const bookId = uuid();
  await exec('INSERT INTO vocab_books(id, user_id, title, parts, version) VALUES($1,$2,$3,$4::jsonb,$5)', [bookId, userId, k.title, JSON.stringify(k.parts ?? []), Number(k.version ?? 1)]);
  const nos = new Map();
  const rows = k.words.map((w) => { const no = (nos.get(w.day) ?? 0) + 1; nos.set(w.day, no); return { id: uuid(), day: w.day, no, word: w.word, meaning: w.meaning, example: w.example ?? '', grp: w.grp ?? null }; });
  await insertWords(userId, bookId, rows);
  res.status(201).json({ book_id: bookId, title: k.title, added: rows.length, days });
});

/**
 * Today's words: everything due again, then the next Day(s) not started yet (as many Days as the book's daily pace).
 * `day` asks for one Day as it is (all its words), `wrong` for the words missed most.
 */
router.get('/books/:id/study', async (req, res) => {
  const userId = req.session.userId;
  const book = await myBook(userId, req.params.id);
  const d = await today(userId);
  // the day turns at the set hour (4 a.m.), not at midnight
  const reset = Number(withDefaults(userSettings(await getUser(userId))).dayResetHour ?? 4);
  const cols = 'id, day, no, grp, word, meaning, example, box, wrong';
  if (req.query.day) {
    return res.json({ words: await many(`SELECT ${cols} FROM vocab_words WHERE book_id=$1 AND day=$2 ORDER BY no`, [book.id, Number(req.query.day)]), fresh: [] });
  }
  // a whole part (or the whole book), 60 at a time: words due again first, then the new ones in book order
  if (req.query.from) {
    const from = Number(req.query.from), to = Number(req.query.to ?? req.query.from);
    return res.json({ words: await many(`SELECT ${cols} FROM vocab_words WHERE book_id=$1 AND day BETWEEN $2 AND $3 AND box < $4 AND (box = 0 OR due <= $5::date) ORDER BY (box = 0), due, day, no LIMIT 60`, [book.id, from, to, MASTERED, d]), fresh: [] });
  }
  if (req.query.wrong) {
    return res.json({ words: await many(`SELECT ${cols} FROM vocab_words WHERE book_id=$1 AND wrong > 0 AND box < $2 ORDER BY wrong DESC, last_at DESC NULLS LAST LIMIT 60`, [book.id, MASTERED]), fresh: [] });
  }
  const due = await many(`SELECT ${cols} FROM vocab_words WHERE book_id=$1 AND box > 0 AND due <= $2::date ORDER BY due, box, day, no LIMIT 300`, [book.id, d]);
  // the Days started today count towards today's pace
  const startedToday = await one(`SELECT COUNT(DISTINCT day)::int AS n FROM vocab_words WHERE book_id=$1 AND seen > 0 AND ((last_at AT TIME ZONE 'Asia/Seoul') - make_interval(hours => $3))::date = $2::date
    AND day NOT IN (SELECT day FROM vocab_words WHERE book_id=$1 AND seen > 0 AND ((last_at AT TIME ZONE 'Asia/Seoul') - make_interval(hours => $3))::date < $2::date)`, [book.id, d, reset]);
  // today's new Days: what fits in the hour after the reviews due (the Days started today count in it)
  const begun = (await many(`SELECT DISTINCT day FROM vocab_words WHERE book_id=$1 AND seen > 0 AND ((last_at AT TIME ZONE 'Asia/Seoul') - make_interval(hours => $3))::date = $2::date
    AND day NOT IN (SELECT day FROM vocab_words WHERE book_id=$1 AND seen > 0 AND ((last_at AT TIME ZONE 'Asia/Seoul') - make_interval(hours => $3))::date < $2::date)`, [book.id, d, reset])).map((r) => Number(r.day));
  const { planHour } = await import('../lib/vocabDays.js');
  const all = (await many('SELECT day, box, due::text AS due FROM vocab_words WHERE book_id=$1', [book.id])).map((r) => ({ day: Number(r.day), box: Number(r.box), due: r.due }));
  void startedToday;
  const newDays = (planHour(all, [d], begun)[d] ?? []).filter((x) => !begun.includes(x));
  const fresh = newDays.length ? await many(`SELECT ${cols} FROM vocab_words WHERE book_id=$1 AND box = 0 AND day = ANY($2::int[]) ORDER BY day, no`, [book.id, newDays]) : [];
  res.json({ words: due, fresh, newDays });
});

/** Record new words actually viewed in 묶음. This preserves exposure without falsely advancing mastery. */
router.post('/seen', async (req, res) => {
  const b = parse(z.object({ ids: z.array(z.string().uuid()).min(1).max(600) }), req.body);
  const ids = [...new Set(b.ids)];
  const rows = await many(`UPDATE vocab_words SET seen=seen+1, last_at=now()
    WHERE user_id=$1 AND id = ANY($2::uuid[]) RETURNING id`, [req.session.userId, ids]);
  res.json({ ok: true, saved: rows.length });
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
  { const { labelVocabDays } = await import('../lib/vocabDays.js'); void labelVocabDays(req.session.userId).catch(() => undefined); }
  res.json({ ok: true, moved });
});

/** Left in the middle: the time spent still goes into 공부 기록 as 영어 (a minute or more), nothing is marked done. */
router.post('/books/:id/time', async (req, res) => {
  const userId = req.session.userId;
  await myBook(userId, req.params.id);
  const b = parse(z.object({ started_at: z.string().datetime(), ended_at: z.string().datetime() }), req.body ?? {});
  const m = Math.round((Date.parse(b.ended_at) - Date.parse(b.started_at)) / 60000);
  if (m < 1 || m > 300) return res.json({ minutes: 0 });
  const { recordStudySession } = await import('./study.js');
  await recordStudySession(userId, { subject: '영어', task_id: null, started_at: b.started_at, ended_at: b.ended_at, mode: 'stopwatch' }).catch(() => undefined);
  res.json({ minutes: m });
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
  { const { labelVocabDays } = await import('../lib/vocabDays.js'); void labelVocabDays(req.session.userId).catch(() => undefined); }
  res.json({ done: tasks.length, task_id: tasks[0]?.id ?? null, title: tasks[0]?.title ?? book.title, minutes });
});

export default router;
