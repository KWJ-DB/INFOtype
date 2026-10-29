// @ts-check
import { Router } from 'express';
import { exec, many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { todayKST } from '../lib/dates.js';
import { badRequest, notFound, upstream } from '../lib/errors.js';
import { parse, z, zText, zTitle } from '../lib/validate.js';

/**
 * 자료함 — printouts and books with barcodes, modelled on home-library apps (Libib, BookBuddy):
 * every item gets a short code to print as a label; scanning the label (or a book's ISBN) finds it again.
 */
const router = Router();

const PREFIX = /** @type {const} */ ({ print: 'P', book: 'B', other: 'M' });
const STATUS = /** @type {const} */ (['new', 'doing', 'done', 'filed']);

const fields = z.object({
  kind: z.enum(['print', 'book', 'other']).default('print'),
  title: zTitle(200, '이름'),
  subject: zText(40).default(''),
  isbn: z.string().trim().max(20).default('').transform((v) => v.replace(/[^0-9X]/gi, '').toUpperCase()),
  author: zText(120).default(''),
  publisher: zText(120).default(''),
  cover_url: z.union([z.literal(''), z.string().url().max(500)]).default(''),
  received_on: z.union([z.literal(''), z.null(), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).transform((v) => v || null).default(null),
  status: z.enum(STATUS).default('new'),
  location: zText(80).default(''),
  pages_total: z.number().int().min(0).max(5000).nullable().default(null),
  pages_done: z.number().int().min(0).max(5000).nullable().default(null),
  lent_to: zText(60).default(''),
  note: zText(2000).default(''),
});

/** Next free code for a kind: P-0001, P-0002 … (never reused after a delete within the same number). */
async function nextCode(/** @type {string} */ userId, /** @type {'print' | 'book' | 'other'} */ kind) {
  const p = PREFIX[kind];
  const row = await one(`SELECT max(substring(code from 3)::int) AS n FROM materials WHERE user_id=$1 AND code ~ $2`, [userId, `^${p}-[0-9]+$`]);
  return `${p}-${String(Number(row?.n || 0) + 1).padStart(4, '0')}`;
}

const COLS = `id, kind, code, title, subject, isbn, author, publisher, cover_url, received_on::text AS received_on, status, location, pages_total, pages_done, lent_to, note, created_at, updated_at`;

router.get('/', async (req, res) => {
  res.json(await many(`SELECT ${COLS} FROM materials WHERE user_id=$1 ORDER BY created_at DESC LIMIT 2000`, [req.session.userId]));
});

/** Scan result: a label code (P-0001) or an ISBN finds the item. */
router.get('/lookup/:code', async (req, res) => {
  const raw = String(req.params.code || '').trim().toUpperCase();
  const isbn = raw.replace(/[^0-9X]/g, '');
  const row = await one(`SELECT ${COLS} FROM materials WHERE user_id=$1 AND (upper(code)=$2 OR (isbn<>'' AND isbn=$3)) LIMIT 1`, [req.session.userId, raw, isbn]);
  if (!row) throw notFound('등록된 자료가 없어요.');
  res.json(row);
});

/** Book details for an ISBN (title, author, publisher, pages, cover) from Google Books. */
router.get('/isbn/:isbn', async (req, res) => {
  const isbn = String(req.params.isbn || '').replace(/[^0-9X]/gi, '');
  if (!/^(\d{9}[\dX]|\d{13})$/i.test(isbn)) throw badRequest('ISBN은 10자리나 13자리 숫자예요.');
  let data;
  try {
    const r = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`, { signal: AbortSignal.timeout(8000) });
    data = await r.json();
  } catch {
    throw upstream('책 정보를 가져오지 못했어요. 직접 입력해 주세요.');
  }
  const v = data?.items?.[0]?.volumeInfo;
  if (!v) throw notFound('이 ISBN의 책 정보를 찾지 못했어요. 직접 입력해 주세요.');
  res.json({
    isbn,
    title: [v.title, v.subtitle].filter(Boolean).join(': ').slice(0, 200),
    author: (v.authors || []).join(', ').slice(0, 120),
    publisher: String(v.publisher || '').slice(0, 120),
    pages_total: Number(v.pageCount) || null,
    cover_url: String(v.imageLinks?.thumbnail || '').replace(/^http:/, 'https:'),
  });
});

router.post('/', async (req, res) => {
  const b = parse(fields, req.body);
  const userId = req.session.userId;
  const n = Number((await one('SELECT count(*)::int AS c FROM materials WHERE user_id=$1', [userId]))?.c || 0);
  if (n >= 5000) throw badRequest('자료는 5000개까지 등록할 수 있어요.');
  // Two quick adds at once could pick the same number: try again with the next one.
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = await nextCode(userId, b.kind);
    const row = await one(
      `INSERT INTO materials(id,user_id,kind,code,title,subject,isbn,author,publisher,cover_url,received_on,status,location,pages_total,pages_done,lent_to,note)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (user_id, code) DO NOTHING RETURNING ${COLS}`,
      [uuid(), userId, b.kind, code, b.title, b.subject, b.isbn, b.author, b.publisher, b.cover_url, b.received_on ?? todayKST(), b.status, b.location, b.pages_total, b.pages_done, b.lent_to, b.note],
    );
    if (row) return res.status(201).json(row);
  }
  throw badRequest('코드를 만들지 못했어요. 다시 시도해 주세요.');
});

router.patch('/:id', async (req, res) => {
  const old = await one(`SELECT ${COLS} FROM materials WHERE id=$1 AND user_id=$2`, [req.params.id, req.session.userId]);
  if (!old) throw notFound('자료를 찾을 수 없어요.');
  const b = parse(fields.omit({ kind: true }), { ...old, ...req.body });
  res.json(await one(
    `UPDATE materials SET title=$3,subject=$4,isbn=$5,author=$6,publisher=$7,cover_url=$8,received_on=$9,status=$10,location=$11,pages_total=$12,pages_done=$13,lent_to=$14,note=$15,updated_at=now()
     WHERE id=$1 AND user_id=$2 RETURNING ${COLS}`,
    [old.id, req.session.userId, b.title, b.subject, b.isbn, b.author, b.publisher, b.cover_url, b.received_on, b.status, b.location, b.pages_total, b.pages_done, b.lent_to, b.note],
  ));
});

router.delete('/:id', async (req, res) => {
  if (!(await exec('DELETE FROM materials WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('자료를 찾을 수 없어요.');
  res.json({ ok: true });
});

export default router;
