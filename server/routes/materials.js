// @ts-check
import { zFocus } from '../lib/focus.js';
import { answerActions } from '../lib/answerKeys.js';
import { Router } from 'express';
import { exec, many, one, tx } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { addDays, diffDays, studyDate, todayKST } from '../lib/dates.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { withDefaults } from './me.js';
import { badRequest, notFound, upstream } from '../lib/errors.js';
import { config } from '../config.js';
import { carveFromDay } from '../lib/greenlamp.js';
import { emit } from '../lib/live.js';
import { parse, z, zText, zTitle } from '../lib/validate.js';

/**
 * 자료함 — printouts and books with barcodes, modelled on home-library apps (Libib, BookBuddy):
 * every item gets a short code to print as a label; scanning the label (or a book's ISBN) finds it again.
 */
const router = Router();

const SIG_RE = /^[A-Za-z0-9+/]{96}\.[0-9a-f]{16}$/;

/**
 * How alike two cover fingerprints are, 0–1: mostly the colours (they survive angle, distance and light),
 * plus the layout (which half is darker where). Unrelated covers land around 0.1–0.4, the same cover 0.5+.
 */
export function sigSimilarity(/** @type {string} */ a, /** @type {string} */ b) {
  if (!SIG_RE.test(a) || !SIG_RE.test(b)) return 0;
  const [ha, da] = a.split('.');
  const [hb, db] = b.split('.');
  const A = Buffer.from(ha, 'base64');
  const B = Buffer.from(hb, 'base64');
  let inter = 0, sa = 0, sb = 0;
  for (let i = 0; i < 72; i++) { inter += Math.min(A[i], B[i]); sa += A[i]; sb += B[i]; }
  const hist = inter / Math.max(1, Math.min(sa, sb));
  let ham = 0;
  for (let i = 0; i < 16; i++) { let x = parseInt(da[i], 16) ^ parseInt(db[i], 16); while (x) { ham += x & 1; x >>= 1; } }
  const layout = Math.max(0, (1 - ham / 64 - 0.5) * 2);
  return 0.65 * hist + 0.35 * layout;
}

const STATUS = /** @type {const} */ (['new', 'doing', 'done', 'filed']);

const fields = z.object({
  kind: z.enum(['print', 'book', 'other']).default('print'),
  title: zTitle(200, '이름'),
  subject: zText(40).default(''),
  isbn: z.string().trim().max(20).default('').transform((v) => v.replace(/[^0-9X]/gi, '').toUpperCase()),
  author: zText(120).default(''),
  publisher: zText(120).default(''),
  // A picture from a book service, or the photo taken in the app (/api/materials/<id>/cover?v=…).
  cover_url: z.union([z.literal(''), z.string().url().max(500), z.string().regex(/^\/api\/materials\/[0-9a-f-]{36}\/cover\?v=\d+$/)]).default(''),
  received_on: z.union([z.literal(''), z.null(), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).transform((v) => v || null).default(null),
  status: z.enum(STATUS).default('new'),
  location: zText(80).default(''),
  pages_total: z.number().int().min(0).max(5000).nullable().default(null),
  pages_done: z.number().int().min(0).max(5000).nullable().default(null),
  time_limit_minutes: z.number().int().min(1).max(600).nullable().default(null),
  // Progress counted by page (p.120) or by 회차 (3회).
  progress_unit: z.enum(['page', 'round']).default('page'),
  // Finish by this day: the pages (or 회차, or 단원) left are spread over the days until then.
  target_date: z.union([z.literal(''), z.null(), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).transform((v) => v || null).default(null),
  // Tied to a test (수행평가·시험): finish its range (up to this page or 회차) by the day before it.
  exam_id: z.union([z.literal(''), z.null(), z.string().uuid()]).transform((v) => v || null).default(null),
  range_end: z.number().int().min(0).max(5000).nullable().default(null),
  // Picture fingerprint of the cover, made on the phone when the cover photo is taken (see web/src/lib/coversig.ts).
  cover_sig: z.union([z.literal(''), z.string().regex(SIG_RE)]).default(''),
  lent_to: zText(60).default(''),
  note: zText(2000).default(''),
  // Codes already printed on the item (a publisher's QR or barcode) that should find it too.
  alt_codes: z.array(z.string().trim().min(1).max(300)).max(11).default([]),
  // Text read from a photo of the first page, so the page itself can find it again.
  page_text: z.string().max(2000).default(''),
});

/** Pairs of neighbouring letters (Korean, Latin, digits), the unit two readings of a page are compared by. */
function bigrams(/** @type {string} */ text) {
  const s = String(text || '').replace(/[^가-힣a-zA-Z0-9]/g, '').toLowerCase();
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}
/** Share of the smaller set found in the other (1 = all of it). */
function overlap(/** @type {Set<string>} */ a, /** @type {Set<string>} */ b) {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / Math.min(a.size, b.size);
}

/** Letters and digits that cannot be mistaken for each other (no 0/O, 1/I). */
const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Prefix-free 12-character random ID, grouped for a clean, readable label. */
export function randomMaterialCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const raw = Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

/** All material types use the same prefix-free random code format. */
async function nextCode(/** @type {string} */ _userId, /** @type {'print' | 'book' | 'other'} */ _kind) {
  return randomMaterialCode();
}

/** Seven-character reusable labels are printed before an item exists, then claimed by scanning. */
const RANDOM_LABEL_CODE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}(?:-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}){2}$/;
const randomReservedLabelCode = () => randomMaterialCode();
const reservedLabelSchema = z.string().regex(/^(?:[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}(?:-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}){2}|I-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{7})$/, '미리 출력한 바코드 형식이 아니에요.');

const COLS = `id, kind, code, title, subject, isbn, author, publisher, cover_url, received_on::text AS received_on, status, location, pages_total, pages_done, lent_to, note, alt_codes, page_text, progress_unit, target_date::text AS target_date, pass_no, exam_id, range_end, cover_sig, time_limit_minutes,
  (SELECT a.title FROM assessments a WHERE a.id=materials.exam_id) AS exam_title, (SELECT a.deadline::text FROM assessments a WHERE a.id=materials.exam_id) AS exam_date,
  COALESCE((SELECT array_agg(f.name ORDER BY f.name) FROM material_folder_items fi JOIN material_folders f ON f.id=fi.folder_id WHERE fi.material_id=materials.id AND fi.user_id=materials.user_id), ARRAY[]::text[]) AS folder_names,
  created_at, updated_at`;


/** Unassigned labels can be printed in advance and later attached to any book, worksheet or folder. */
router.get('/labels/available', async (req, res) => {
  res.json(await many(
    `SELECT code, created_at FROM material_label_codes
      WHERE user_id=$1 AND assigned_material_id IS NULL AND assigned_folder_id IS NULL
      ORDER BY created_at DESC LIMIT 1000`,
    [req.session.userId],
  ));
});

router.post('/labels/batch', async (req, res) => {
  const { count } = parse(z.object({ count: z.number().int().min(1).max(500) }), req.body);
  const userId = req.session.userId;
  const codes = await tx(async (client) => {
    const created = [];
    for (let index = 0; index < count; index++) {
      let code = '';
      for (let attempt = 0; attempt < 40; attempt++) {
        const candidate = randomReservedLabelCode();
        const used = await one(
          `SELECT 1 FROM materials WHERE user_id=$1 AND (code=$2 OR $2=ANY(alt_codes))
           UNION ALL SELECT 1 FROM material_folders WHERE user_id=$1 AND code=$2 LIMIT 1`,
          [userId, candidate],
          client,
        );
        if (used) continue;
        const inserted = await one(
          `INSERT INTO material_label_codes(id,user_id,code) VALUES($1,$2,$3)
           ON CONFLICT (user_id,code) DO NOTHING RETURNING code`,
          [uuid(), userId, candidate],
          client,
        );
        if (inserted) { code = inserted.code; break; }
      }
      if (!code) throw badRequest('고유 바코드를 만들지 못했어요. 다시 시도해 주세요.');
      created.push(code);
    }
    return created;
  });
  res.status(201).json({ codes, count: codes.length });
});

router.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await many(`SELECT ${COLS} FROM materials WHERE user_id=$1 ORDER BY created_at DESC LIMIT 2000`, [req.session.userId]));
});

/** Small, fresh catalogue response for the kiosk picker; do not load covers, notes, aliases or folder aggregates. */
router.get('/picker', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await many(`SELECT id, title, subject, kind, status, time_limit_minutes, created_at, updated_at, cover_url, pages_done, pages_total, progress_unit
    FROM materials WHERE user_id=$1
    ORDER BY (status IN ('done','filed')) ASC, updated_at DESC, created_at DESC LIMIT 2000`, [req.session.userId]));
});

/* Sittings: scan → start → finish with the page reached ---------------------------------- */
const SESSION_COLS = `s.id, s.material_id, s.started_at, s.ended_at, s.page_from, s.page_to, s.minutes, s.pass_no, s.note, s.time_limit_minutes, s.paused_at, s.paused_seconds`;

/**
 * Where an item stands against its target date (Todait-style spreading): today's share is worked out from where
 * the day started, so it does not shrink while you study, and a missed day is spread over the days that are left.
 * Counted in pages (or 회차), or in 단원 when no total is set.
 */
export function planOf(/** @type {any} */ m, /** @type {{ doneToday: number, unitsTotal: number, unitsDone: number, unitsToday: number, perDayPace: number | null }} */ x, /** @type {string} */ today) {
  const byUnits = !m.pages_total && !m.range_end && x.unitsTotal > 0;
  // A test's range ends earlier than the book: count up to there, and finish the day before the test.
  const total = byUnits ? x.unitsTotal : (m.range_end || m.pages_total);
  if (m.exam_date) m = { ...m, target_date: addDays(m.exam_date, -1) };
  const done = byUnits ? x.unitsDone : (m.pages_done ?? 0);
  const doneToday = byUnits ? x.unitsToday : x.doneToday;
  const unit = byUnits ? '단원' : m.progress_unit === 'round' ? '회' : '쪽';
  if (!total) return { unit, total: null, done, doneToday, remaining: null, daysLeft: null, perDay: null, leftToday: null, finishBy: null };
  const remaining = Math.max(0, total - done);
  // Estimated finish at the recent pace (last 14 days).
  const finishBy = remaining === 0 ? today : x.perDayPace && x.perDayPace > 0 ? addDays(today, Math.ceil(remaining / x.perDayPace)) : null;
  if (!m.target_date) return { unit, total, done, doneToday, remaining, daysLeft: null, perDay: null, leftToday: null, finishBy };
  const daysLeft = Math.max(1, diffDays(today, m.target_date) + 1);
  const atDayStart = Math.max(0, total - (done - doneToday));
  const perDay = Math.ceil(atDayStart / daysLeft);
  return { unit, total, done, doneToday, remaining, daysLeft, perDay, leftToday: Math.max(0, perDay - doneToday), finishBy, late: m.target_date < today && remaining > 0 };
}

/** What a set of items did today and lately: progress today, 단원 counts, pace over the last 14 days. */
async function progressFacts(/** @type {string} */ userId, /** @type {string[]} */ ids, /** @type {string} */ today, /** @type {number} */ reset) {
  if (!ids.length) return new Map();
  const shift = `${reset} hours`;
  const [sess, units] = await Promise.all([
    many(
      `SELECT material_id,
              COALESCE(sum(GREATEST(0, page_to - COALESCE(page_from, 0))) FILTER (WHERE ((started_at AT TIME ZONE 'Asia/Seoul') - $3::interval)::date = $2::date), 0)::int AS today,
              COALESCE(sum(GREATEST(0, page_to - COALESCE(page_from, 0))) FILTER (WHERE started_at > now() - interval '14 days'), 0)::int AS recent,
              COALESCE(sum(minutes), 0)::int AS minutes, count(*)::int AS sittings,
              COALESCE(sum(GREATEST(0, page_to - COALESCE(page_from, 0))), 0)::int AS moved
         FROM material_sessions WHERE user_id=$1 AND material_id = ANY($4::uuid[]) AND ended_at IS NOT NULL GROUP BY material_id`,
      [userId, today, shift, ids],
    ),
    many(
      `SELECT material_id, count(*)::int AS total, count(*) FILTER (WHERE done)::int AS done,
              count(*) FILTER (WHERE done AND ((done_at AT TIME ZONE 'Asia/Seoul') - $3::interval)::date = $2::date)::int AS today
         FROM material_units WHERE user_id=$1 AND material_id = ANY($4::uuid[]) GROUP BY material_id`,
      [userId, today, shift, ids],
    ),
  ]);
  const out = new Map();
  for (const id of ids) {
    const a = sess.find((r) => r.material_id === id);
    const u = units.find((r) => r.material_id === id);
    out.set(id, {
      doneToday: a?.today ?? 0,
      perDayPace: a?.recent ? a.recent / 14 : null,
      minutes: a?.minutes ?? 0,
      sittings: a?.sittings ?? 0,
      perHour: a?.minutes ? Math.round(((a.moved ?? 0) / a.minutes) * 60) : null,
      unitsTotal: u?.total ?? 0,
      unitsDone: u?.done ?? 0,
      unitsToday: u?.today ?? 0,
    });
  }
  return out;
}

/** Only the student's own test can be tied to a book. */
async function ownExam(/** @type {string} */ userId, /** @type {string | null} */ id) {
  if (!id) return null;
  return (await one('SELECT id FROM assessments WHERE id=$1 AND user_id=$2', [id, userId]))?.id ?? null;
}

/** Today's share for every unfinished item with a target date (or a test), most urgent first. */
export async function todayPlans(/** @type {string} */ userId) {
  const { reset, today } = await dayInfo(userId);
  const rows = await many(`SELECT ${COLS} FROM materials WHERE user_id=$1 AND (target_date IS NOT NULL OR exam_id IS NOT NULL) AND status NOT IN ('done','filed') ORDER BY target_date NULLS LAST LIMIT 50`, [userId]);
  const facts = await progressFacts(userId, rows.map((r) => r.id), today, reset);
  const items = rows.map((m) => ({ id: m.id, code: m.code, title: m.title, kind: m.kind, subject: m.subject, cover_url: m.cover_url, progress_unit: m.progress_unit, pages_done: m.pages_done, target_date: m.target_date, pass_no: m.pass_no, exam_title: m.exam_title, exam_date: m.exam_date, minutesPerUnit: facts.get(m.id)?.perHour ? 60 / /** @type {number} */ (facts.get(m.id).perHour) : null, plan: planOf(m, facts.get(m.id), today) }))
    .filter((x) => x.plan.total && x.plan.perDay != null)
    .sort((a, b) => Number((b.plan.leftToday ?? 0) > 0) - Number((a.plan.leftToday ?? 0) > 0) || (a.plan.daysLeft ?? 999) - (b.plan.daysLeft ?? 999));
  return { today, items };
}

/** Name without spaces or marks, for matching "쎈 수학 p.31–50" to the book "쎈수학". */
const plain = (/** @type {string} */ t) => String(t || '').replace(/[\s·.,:()\[\]{}_\-–~]|\p{Extended_Pictographic}/gu, '').toLowerCase();

/** The last page (or 회차) a task's name covers: "p.31–50" → 50, "3–4회" → 4, "p.31" → 31. */
export function taskEnd(/** @type {string} */ title) {
  const t = String(title || '');
  const range = /(?:p\.?\s*)?(\d{1,4})\s*[–~\-]\s*(\d{1,4})\s*(쪽|회|p)?/i.exec(t);
  if (range && (/p\./i.test(t) || range[3])) return Number(range[2]);
  const one = /(?<![a-z])p\.?\s*(\d{1,4})\b/i.exec(t) || /(\d{1,4})\s*(쪽|회)/.exec(t);
  return one ? Number(one[1]) : null;
}

/**
 * A class's homework is entered once, and only after that class has started.
 * @param {string} userId @param {string} materialId @param {string} key
 */
async function assertOpenOccurrence(userId, materialId, key) {
  const hw = await scanActions.homework(userId, materialId);
  if (hw.prompt_key !== key) throw badRequest('수업 정보가 바뀌었어요. 다시 찍어 주세요.');
  if (hw.prompt_done) throw badRequest('이번 수업 숙제는 이미 적었어요.');
  if (!hw.academy_started) throw badRequest('수업이 시작한 뒤에 숙제를 적어요.');
}

/**
 * Link the weekly rows of one academy (by name) to repeating homework. `on` true adds this homework, false takes
 * it off; without `on` (older callers) it becomes the only one, and an empty id clears them all.
 * @param {string} userId @param {string} title @param {string} routineId @param {boolean | undefined} [on]
 */
export async function linkAcademyByTitle(userId, title, routineId, on) {
  const clear = (/** @type {string | null} */ rid) => exec(`DELETE FROM academy_homework_links l USING recurring_events e
      WHERE l.user_id=$1 AND e.id=l.academy_event_id AND e.user_id=l.user_id AND e.category='학원' AND e.title=$2 AND ($3::uuid IS NULL OR l.routine_id=$3::uuid)`, [userId, title, rid]);
  const linked = async () => many(`SELECT DISTINCT r.id AS routine_id, r.title AS routine_title FROM academy_homework_links l
      JOIN recurring_events e ON e.id=l.academy_event_id AND e.user_id=l.user_id JOIN task_routines r ON r.id=l.routine_id
     WHERE l.user_id=$1 AND e.category='학원' AND e.title=$2 ORDER BY r.title`, [userId, title]);
  if (!routineId || on === false) {
    await clear(routineId && isId(routineId) ? routineId : null);
    await emit(userId, { type: 'changed' });
    return { ok: true, linked: 0, routine_id: null, routine_title: null, routines: await linked() };
  }
  const routine = await one('SELECT id,title FROM task_routines WHERE id=$1 AND user_id=$2', [routineId, userId]);
  if (!routine) throw notFound('반복 숙제를 찾을 수 없어요.');
  const rows = await many(`SELECT id FROM recurring_events WHERE user_id=$1 AND category='학원' AND title=$2`, [userId, title]);
  if (!rows.length) throw notFound('학원 일정을 찾을 수 없어요.');
  if (on === undefined) await clear(null);
  for (const r of rows) await exec(`INSERT INTO academy_homework_links(user_id,academy_event_id,routine_id,updated_at)
    VALUES($1,$2,$3,now()) ON CONFLICT DO NOTHING`, [userId, r.id, routine.id]);
  const { ensureRoutineTasks } = await import('../lib/routines.js');
  await ensureRoutineTasks(userId);
  await emit(userId, { type: 'changed' });
  return { ok: true, linked: rows.length, routine_id: routine.id, routine_title: routine.title, routines: await linked() };
}

/**
 * The repeating homework and date a homework key stands for (academy class or plain routine day).
 * @param {string} userId @param {string | undefined | null} key
 */
async function keyOccasion(userId, key, materialId = '') {
  const a = key && /^academy:([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2})$/i.exec(key);
  if (a) {
    // an academy with several homeworks: the one that covers this book
    const l = await one(`SELECT l.routine_id FROM academy_homework_links l JOIN task_routines r ON r.id=l.routine_id AND r.user_id=l.user_id
      WHERE l.user_id=$1 AND l.academy_event_id=$2
      ORDER BY ((r.material_id::text=$3 OR $3=ANY(COALESCE(r.material_ids, ARRAY[]::uuid[])::text[])
        OR EXISTS (SELECT 1 FROM tasks t WHERE t.user_id=l.user_id AND t.routine_id=r.id AND t.material_id::text=$3))) DESC, l.created_at
      LIMIT 1`, [userId, a[1], materialId]);
    return { routine_id: l?.routine_id ?? null, date: a[2], after: true };
  }
  const r = key && /^routine:([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2})$/i.exec(key);
  if (r) {
    const t = await one('SELECT id FROM task_routines WHERE id=$1 AND user_id=$2', [r[1], userId]);
    return { routine_id: t?.id ?? null, date: r[2], after: false };
  }
  return { routine_id: null, date: null, after: false };
}

/**
 * The repeating homework's blank day that a class's homework belongs on: the first one on or after
 * the class day (within a week), else the latest blank one in the week before it.
 * @param {string} userId @param {string} materialId @param {string} routineId @param {string} date
 */
async function homeworkSlot(userId, materialId, routineId, date, after = true) {
  // Homework given at a class is done on the repeating homework's next day after that class
  // (e.g. given Monday, written on Wednesday); a plain repeating day keeps its own day.
  return one(`SELECT t.id, t.due_date::text AS due_date, r.title AS rtitle FROM tasks t JOIN task_routines r ON r.id=t.routine_id
    WHERE t.user_id=$1 AND t.material_id=$2 AND t.routine_id=$3 AND NOT t.completed AND t.material_page_to IS NULL
      AND t.due_date BETWEEN ($4::date - 6) AND ($4::date + 7)
    ORDER BY (CASE WHEN $5 THEN t.due_date > $4::date ELSE t.due_date >= $4::date END) DESC,
             CASE WHEN (CASE WHEN $5 THEN t.due_date > $4::date ELSE t.due_date >= $4::date END) THEN t.due_date END ASC,
             t.due_date DESC, t.created_at
    LIMIT 1`, [userId, materialId, routineId, date, after]);
}

/**
 * The repeating homework's first scheduled day after a class (or on/after a plain day).
 * @param {string} userId @param {string} routineId @param {string} date @param {boolean} after
 */
async function nextRoutineDay(userId, routineId, date, after = true) {
  const r = await one('SELECT weekdays FROM task_routines WHERE id=$1 AND user_id=$2', [routineId, userId]);
  const linked = await many(`SELECT DISTINCT e.weekday FROM academy_homework_links l
    JOIN recurring_events e ON e.id=l.academy_event_id AND e.user_id=l.user_id
    WHERE l.user_id=$1 AND l.routine_id=$2 AND e.category='학원'`, [userId, routineId]);
  // New routines use linked academy dates; saved weekday data remains a compatibility
  // fallback for older routines created before academy linking was available.
  const savedDays = (r?.weekdays ?? []).map(Number);
  const days = savedDays.length ? savedDays : [...new Set(linked.map((x) => (Number(x.weekday) + 6) % 7))];
  if (!days.length) return date;
  for (let i = after ? 1 : 0; i < 8; i += 1) {
    const d = new Date(Date.parse(`${date}T12:00:00Z`) + i * 86400000);
    if (days.includes(d.getUTCDay())) return d.toISOString().slice(0, 10);
  }
  return date;
}

/** Last page a task asks for. A repeating-homework slot without a written range has none (its title is just the book name). */
export function targetEnd(/** @type {any} */ t) {
  if (t.material_page_to != null) return Number(t.material_page_to);
  if (t.routine_id) return null;
  return taskEnd(String(t.title ?? ''));
}

/**
 * Tasks that are already about a book (made by hand or by 분량 나누기, named after it) get tied to it:
 * the book's own task for the day is then not made again, and finishing them moves the book forward.
 */
export async function linkExistingTasks(/** @type {string} */ userId, /** @type {string | null} */ materialId = null) {
  const mats = await many(`SELECT id, title FROM materials WHERE user_id=$1 AND COALESCE(status,'new') <> 'filed' ${materialId ? 'AND id=$2' : ''}`, materialId ? [userId, materialId] : [userId]);
  const named = mats.map((m) => ({ id: m.id, key: plain(m.title) })).filter((m) => m.key.length >= 3).sort((a, b) => b.key.length - a.key.length);
  if (!named.length) return 0;
  const tasks = await many(`SELECT id, title FROM tasks WHERE user_id=$1 AND material_id IS NULL AND due_date >= $2::date - 60`, [userId, todayKST()]);
  let n = 0;
  for (const t of tasks) {
    const key = plain(t.title);
    const hit = named.find((m) => key.startsWith(m.key) || (m.key.length >= 4 && key.includes(m.key)));
    if (hit) { await exec('UPDATE tasks SET material_id=$1 WHERE id=$2 AND material_id IS NULL', [hit.id, t.id]); n++; }
  }
  // A manually created task for the same book/day replaces the generated daily-share placeholder.
  // Keep the old row as dropped history rather than showing two tasks for one day's work.
  await exec(`UPDATE tasks generated SET dropped=true, updated_at=now()
    WHERE generated.user_id=$1 AND generated.material_id IS NOT NULL
      AND generated.description LIKE '자료함 오늘 분량%'
      AND NOT generated.dropped
      AND EXISTS (
        SELECT 1 FROM tasks manual
         WHERE manual.user_id=generated.user_id
           AND manual.material_id=generated.material_id
           AND manual.due_date=generated.due_date
           AND manual.id<>generated.id
           AND NOT manual.dropped
           AND NOT (manual.description LIKE '자료함 오늘 분량%')
      )`, [userId]);
  return n;
}

/** A finished task for a book: its last page becomes the page reached (never backwards). */
export async function progressFromTask(/** @type {string} */ userId, /** @type {any} */ task) {
  // Explicitly assigned page range wins; the title parser remains as a backward-compatible fallback.
  const end = targetEnd(task);
  if (end == null) return;
  const m = await one('SELECT id, kind, pages_total, pages_done, range_end FROM materials WHERE id=$1 AND user_id=$2', [task.material_id, userId]);
  if (!m || (m.pages_done ?? 0) >= end) return;
  const done = Boolean(m.pages_total && end >= m.pages_total);
  await exec(`UPDATE materials SET pages_done=GREATEST(COALESCE(pages_done,0),$2), status=CASE WHEN $3 THEN 'done' WHEN status='new' THEN 'doing' ELSE status END, updated_at=now() WHERE id=$1`, [m.id, end, done]);
  await tickCoveredTasks(userId, m.id, end);
}

/** After a sitting reaches a page: the book's tasks whose range is now covered are ticked. */
async function tickCoveredTasks(/** @type {string} */ userId, /** @type {string} */ materialId, /** @type {number | null} */ pageTo) {
  const u = (await one('SELECT progress_unit FROM materials WHERE id=$1', [materialId]).catch(() => null))?.progress_unit === 'round' ? '회' : '쪽';
  if (pageTo == null) return [];
  const open = await many(
    `SELECT id, title, description, material_page_from, material_page_to, routine_id, material_range
       FROM tasks
      WHERE user_id=$1 AND NOT completed
        AND (material_id=$2 OR $2 = ANY(COALESCE(material_ids, ARRAY[]::uuid[])))`,
    [userId, materialId],
  );
  const completed = [];
  for (const t of open) {
    const end = targetEnd(t);
    if (end != null && end <= pageTo
      && !String(t.description ?? '').startsWith('자료함 오늘 분량')
      && !String(t.title ?? '').endsWith(' 숙제 없음')) {
      const from = t.material_page_from == null ? null : Number(t.material_page_from);
      const range = t.material_range || (from == null ? `${end}${u}` : `${from}–${end}${u}`);
      const baseTitle = String(t.title ?? '').replace(/\s*[·•-]?\s*(?:\d+\s*[–~-]\s*\d+|\d+)\s*(?:쪽|회)?$/, '').trim();
      const title = t.routine_id ? (baseTitle.includes(range) ? baseTitle : `${baseTitle} · ${range}`) : t.title;
      const row = await one('UPDATE tasks SET title=$2, completed=true, updated_at=now() WHERE id=$1 AND NOT completed RETURNING id,title,description,material_page_to,due_date,start_time,duration_minutes,all_day', [t.id, title]);
      if (row) {
        completed.push(row);
        // a later day's homework already covered: its time on that day takes the work after it
        const { fillFreedTime } = await import('../lib/pull.js');
        await fillFreedTime(userId, row).catch(() => undefined);
      }
    }
  }
  return completed;
}

/** A task the student wrote for a book (숙제), not the daily share made by 자료함. */
const HOMEWORK = `description NOT LIKE '자료함 오늘 분량%' AND title NOT LIKE '% 숙제 없음'`;

/**
 * Persist a book's homework-series summary without assuming that every deployed
 * database already has the (user_id, material_id) unique index. Serialize writes
 * per book so finishing/assigning from two devices cannot create duplicate rows.
 */
/**
 * A homework not done yet when the next one is written: the two become one (pages together, time added up), on the
 * earlier day, so it shows once with the time it really takes.
 */
async function stackUnfinished(/** @type {string} */ userId, /** @type {any} */ m, /** @type {string | null} */ routineId, /** @type {string} */ newId) {
  const cols = `t.id, t.routine_id, t.title, t.due_date::text AS due_date, t.duration_minutes, t.material_page_from, t.material_page_to, t.material_range, r.title AS rtitle`;
  const cur = await one(`SELECT ${cols} FROM tasks t LEFT JOIN task_routines r ON r.id=t.routine_id WHERE t.id=$1 AND t.user_id=$2`, [newId, userId]);
  if (!cur || cur.material_page_to == null) return null;
  const olds = await many(`SELECT ${cols} FROM tasks t LEFT JOIN task_routines r ON r.id=t.routine_id
    WHERE t.user_id=$1 AND t.material_id=$2 AND t.id<>$3 AND NOT t.completed AND NOT COALESCE(t.dropped,false)
      AND t.material_page_to IS NOT NULL AND t.title NOT LIKE '% 숙제 없음'
      AND ($4::uuid IS NULL OR t.routine_id=$4) AND t.due_date <= $5::date
    ORDER BY t.due_date, t.created_at`, [userId, m.id, newId, routineId, cur.due_date]);
  if (!olds.length) return null;
  const unit = m.progress_unit === 'round' ? '회차' : '쪽';
  const text = (/** @type {any} */ t) => t.material_range || (t.material_page_from != null && t.material_page_from !== t.material_page_to ? `${t.material_page_from}–${t.material_page_to}` : `${t.material_page_to}`);
  const all = [...olds, cur];
  const ranges = [...new Set(all.map((t) => String(text(t)).replace(new RegExp(`${unit}(까지)?$`), '')))].join(', ');
  const title = `${cur.rtitle ? `${cur.rtitle} · ` : ''}${m.title} ${ranges}${unit}`.slice(0, 200);
  const minutes = Math.min(1440, all.reduce((a, t) => a + (Number(t.duration_minutes) || 30), 0));
  const from = Math.min(...all.map((t) => Number(t.material_page_from ?? t.material_page_to)));
  const to = Math.max(...all.map((t) => Number(t.material_page_to)));
  const first = olds[0].due_date < cur.due_date ? olds[0].due_date : cur.due_date;
  const ids = olds.map((t) => t.id);
  await exec('UPDATE material_homework_prompts SET task_id=$2 WHERE user_id=$1 AND task_id = ANY($3::uuid[])', [userId, cur.id, ids]);
  await exec('UPDATE study_sessions SET task_id=$2 WHERE user_id=$1 AND task_id = ANY($3::uuid[])', [userId, cur.id, ids]);
  // the merged ones are not made again by the weekly homework
  for (const t of olds) if (t.routine_id) await exec('INSERT INTO routine_task_skips(routine_id, due_date, material_key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [t.routine_id, t.due_date, m.id]);
  await exec('DELETE FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, ids]);
  await exec(`UPDATE tasks SET title=$2, duration_minutes=$3, material_page_from=$4, material_page_to=$5, material_range=$6, due_date=$7::date,
    deadline=COALESCE(deadline, $8::date), updated_at=now() WHERE id=$1`, [cur.id, title, minutes, from, to, ranges + unit, first, cur.due_date]);
  return { title, due_date: first };
}

async function saveHomeworkSeries(
  /** @type {string} */ userId,
  /** @type {string} */ materialId,
  /** @type {number | null} */ pageTo,
  /** @type {number} */ countDelta,
  /** @type {string} */ lastTitle,
  /** @type {boolean} */ advancePage = false,
) {
  return tx(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`homework:${userId}:${materialId}`]);
    const existing = await one(
      'SELECT id FROM homework_series WHERE user_id=$1 AND material_id=$2 ORDER BY created_at LIMIT 1 FOR UPDATE',
      [userId, materialId],
      client,
    );
    if (existing) {
      return one(
        `UPDATE homework_series
            SET page_to=CASE WHEN $2 THEN GREATEST(COALESCE(page_to,0), COALESCE($3,0)) ELSE page_to END,
                count=count+$4, last_title=$5, updated_at=now()
          WHERE id=$1 RETURNING count`,
        [existing.id, advancePage, pageTo, countDelta, lastTitle],
        client,
      );
    }
    return one(
      'INSERT INTO homework_series(id,user_id,material_id,page_to,count,last_title) VALUES($1,$2,$3,$4,$5,$6) RETURNING count',
      [uuid(), userId, materialId, pageTo, countDelta, lastTitle],
      client,
    );
  });
}

const ensuring = new Set();
/**
 * 오늘 할 분량 as tasks: each item with a target date gets a task for today ("쎈 수학 23쪽"), placed in free time.
 * Made once per item and day (a deleted one stays deleted), and ticked by itself when the day's share is done.
 */
export async function ensureMaterialTasks(/** @type {string} */ userId) {
  if (ensuring.has(userId)) return 0;
  ensuring.add(userId);
  try {
    await linkExistingTasks(userId).catch(() => 0);
    if (withDefaults(userSettings(await getUser(userId))).materialTasks === false) return 0;
    const { today, items } = await todayPlans(userId);
    /** @type {string[]} */
    const made = [];
    for (const x of items) {
      if (!x.plan.leftToday) continue;
      // The book already has a task for today (made by hand or by 분량 나누기): use that one.
      if (await one('SELECT 1 FROM tasks WHERE user_id=$1 AND material_id=$2 AND due_date=$3', [userId, x.id, today])) continue;
      const run = await one('INSERT INTO material_task_runs(material_id, date) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING date', [x.id, today]);
      if (!run) continue;
      const id = uuid();
      // How long it takes at this item's own pace (3 minutes a page until there is a pace), 10 minutes to 3 hours.
      const minutes = Math.min(180, Math.max(10, Math.round(((x.minutesPerUnit ?? (x.plan.unit === '쪽' ? 3 : 30)) * x.plan.leftToday) / 5) * 5));
      await exec(
        `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,priority,material_id,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,NULL,$6,$7,'normal',$8,now(),now())`,
        [id, userId, `${x.title} ${x.plan.leftToday}${x.plan.unit}`, x.exam_title ? `자료함 오늘 분량 · ${x.exam_title} 범위` : '자료함 오늘 분량', today, minutes, x.subject || '공부', x.id],
      );
      made.push(id);
    }
    if (made.length) {
      const { autoPlaceTasks } = await import('./tasks.js');
      await autoPlaceTasks(userId, { from: today, to: today, ids: made, whole: true }).catch(() => undefined);
    }
    return made.length;
  } finally {
    ensuring.delete(userId);
  }
}

/** After a sitting: when today's share of that item is done, its task for today is ticked too. */
async function tickMaterialTask(/** @type {string} */ userId, /** @type {string} */ materialId) {
  const { today, items } = await todayPlans(userId);
  const x = items.find((i) => i.id === materialId);
  if (x && x.plan.leftToday === 0) await exec('UPDATE tasks SET completed=true, updated_at=now() WHERE user_id=$1 AND material_id=$2 AND due_date=$3 AND NOT completed AND routine_id IS NULL', [userId, materialId, today]);
}

async function dayInfo(/** @type {string} */ userId) {
  const reset = withDefaults(userSettings(await getUser(userId))).dayResetHour;
  return { reset, today: todayKST(reset) };
}

/** A label read as a web address (…/s/<link>?c=CODE) means its code. */
function labelCode(/** @type {unknown} */ text) {
  const t = String(text ?? '').trim();
  if (/^https?:\/\//i.test(t)) { try { return new URL(t).searchParams.get('c') || t; } catch { return t; } }
  return t;
}
/** @param {unknown} text @returns {string} */
function normalizedLabelCode(text) {
  return String(labelCode(text) ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/* The scan actions, shared by the signed-in routes and the link-based quick scan (/calendar/feed/<token>.scan). */
export const scanActions = {
  /**
   * One round trip for a scanned code (was 4–6 in a row): 준비물 → L자파일 → 자료 + 숙제, and with
   * `autostart` the sitting starts right here when nothing needs asking first.
   */
  async resolve(/** @type {string} */ userId, /** @type {string} */ code, /** @type {{ autostart?: boolean, skipSupply?: boolean }} */ opts = {}) {
    const { supplyForCode } = await import('./daily.js');
    const [supply, folder, material, running] = await Promise.all([
      opts.skipSupply ? null : supplyForCode(userId, code).catch(() => null),
      scanActions.folderLookup(userId, code).catch(() => null),
      scanActions.lookup(userId, code).catch(() => null),
      opts.autostart ? scanActions.active(userId).catch(() => null) : null,
    ]);
    if (supply) return { supply };
    if (folder) return { folder };
    if (!material) return { material: null };
    const homework = await scanActions.homework(userId, material.id).catch(() => null);
    if (opts.autostart && !running && !homework?.ask && !material.time_limit_minutes) {
      const started = await scanActions.start(userId, material.id, {});
      return { material, homework, started };
    }
    return { material, homework };
  },
  async pause(/** @type {string} */ userId, /** @type {boolean} */ on) {
    const row = on
      ? await one(`UPDATE material_sessions SET paused_at=now() WHERE user_id=$1 AND ended_at IS NULL AND paused_at IS NULL RETURNING id`, [userId])
      : await one(`UPDATE material_sessions SET paused_seconds=paused_seconds + GREATEST(0, EXTRACT(EPOCH FROM now()-paused_at))::int, paused_at=NULL WHERE user_id=$1 AND ended_at IS NULL AND paused_at IS NOT NULL RETURNING id`, [userId]);
    if (row) await one(`INSERT INTO animation_events(event_key,user_id,title,kind) VALUES ($1,$2,$3,'pause') ON CONFLICT DO NOTHING RETURNING id`, [uuid(), userId, on ? '일시정지' : '다시 시작']).catch(() => null);
    const active = await scanActions.active(userId);
    if (row) await emit(userId, { type: 'active', active });
    return { ok: Boolean(row), active };
  },
  /** The sitting in progress, if any (shown as a bar on every screen). */
  async active(/** @type {string} */ userId) {
    const sitting = await one(
      `SELECT ${SESSION_COLS}, m.title, m.code, m.kind, m.subject, m.pages_total, m.pages_done, m.progress_unit, m.cover_url FROM material_sessions s JOIN materials m ON m.id=s.material_id
       WHERE s.user_id=$1 AND s.ended_at IS NULL ORDER BY s.started_at DESC LIMIT 1`,
      [userId],
    );
    if (!sitting) return null;
    // The mock-exam start timestamp is the authoritative clock shared by the
    // exam page, the iPad pad, and the phone's token-based timetable scanner.
    const exam = await one(
      `SELECT id, subject, title, answer_key, started_at
         FROM mock_exam_records
        WHERE user_id=$1 AND material_id=$2 AND completed_at IS NULL AND started_at IS NOT NULL
        ORDER BY started_at DESC LIMIT 1`,
      [userId, sitting.material_id],
    );
    if (!exam) return sitting;
    const duration_minutes = exam.title.startsWith('오답 노트')
      ? Math.max(5, Math.ceil((exam.answer_key ?? []).filter((a) => a).length * ({ 국어: 2, 수학: 3.5, 영어: 1.5 }[exam.subject] ?? 1.5)))
      : ({ 국어: 80, 수학: 100, 영어: 70, 한국사: 30 }[exam.subject] ?? 30);
    return { ...sitting, mock_exam: { id: exam.id, subject: exam.subject, title: exam.title, answer_key: exam.answer_key ?? [], started_at: exam.started_at, duration_minutes } };
  },
  /** Resolve an L-file label, including in the public quick-scan flow. */
  async folderLookup(/** @type {string} */ userId, /** @type {string} */ code) {
    code = labelCode(code);
    const folder = await one(`SELECT id, code, name, subject, color, location, note FROM material_folders
      WHERE user_id=$1 AND regexp_replace(upper(code),'[^A-Z0-9]','','g')=$2`,
      [userId, normalizedLabelCode(code)]);
    if (!folder) throw notFound('이 바코드에 연결된 L자파일이 없어요.');
    return folder;
  },
  /** Contents of one L-file, restricted to the owner even for token access. */
  async folderItems(/** @type {string} */ userId, /** @type {string} */ id) {
    const folder = await one('SELECT id FROM material_folders WHERE id=$1 AND user_id=$2', [id, userId]);
    if (!folder) throw notFound('L자파일을 찾을 수 없어요.');
    return many(`SELECT m.*, i.note AS folder_note, i.sort AS folder_sort, i.created_at AS added_at
      FROM material_folder_items i JOIN materials m ON m.id=i.material_id
      WHERE i.user_id=$1 AND i.folder_id=$2 ORDER BY i.sort, i.created_at, m.title`, [userId, id]);
  },
  /** Recent sittings of one item: where it stopped last time. */
  history(/** @type {string} */ userId, /** @type {string} */ id) {
    return many(`SELECT ${SESSION_COLS} FROM material_sessions s WHERE s.user_id=$1 AND s.material_id=$2 AND s.ended_at IS NOT NULL ORDER BY s.started_at DESC LIMIT 10`, [userId, id]);
  },
  /** Night move (23:00–01:00): what a label is and where it is now — a material (by code, ISBN or alias) or an L-file. */
  async where(/** @type {string} */ userId, /** @type {string} */ code) {
    code = String(labelCode(code) || '').trim();
    const f = await one(`SELECT id, name, location FROM material_folders
      WHERE user_id=$1 AND regexp_replace(upper(code),'[^A-Z0-9]','','g')=$2`, [userId, normalizedLabelCode(code)]);
    if (f) return { kind: 'folder', id: f.id, name: f.name, location: f.location || '' };
    const m = await scanActions.lookup(userId, code).catch(() => null);
    if (!m) throw notFound('등록된 자료가 없어요.');
    return { kind: 'material', id: m.id, name: m.title, location: m.location || '' };
  },
  /** Places used so far (most used first) plus the usual ones, for the location picker. */
  async places(/** @type {string} */ userId) {
    const rows = await many(`SELECT location, count(*)::int AS n FROM (
        SELECT location FROM materials WHERE user_id=$1 AND location<>'' UNION ALL SELECT location FROM material_folders WHERE user_id=$1 AND location<>''
      ) t GROUP BY location ORDER BY n DESC, location LIMIT 12`, [userId]);
    return [...new Set(['가방', '독서실 사물함', ...rows.map((r) => String(r.location))])];
  },
  /** Move what a label stands for to `location`. */
  async move(/** @type {string} */ userId, /** @type {string} */ code, /** @type {unknown} */ location) {
    const place = String(location ?? '').trim().slice(0, 80);
    if (!place) throw badRequest('옮길 위치를 골라 주세요.');
    const w = await scanActions.where(userId, code);
    if (w.kind === 'folder') await exec('UPDATE material_folders SET location=$3, updated_at=now() WHERE id=$1 AND user_id=$2', [w.id, userId, place]);
    else await exec('UPDATE materials SET location=$3, updated_at=now() WHERE id=$1 AND user_id=$2', [w.id, userId, place]);
    return { ...w, location: place };
  },
  /** A label code (P-0001) or an ISBN finds the item. */
  async lookup(/** @type {string} */ userId, /** @type {string} */ code) {
    code = labelCode(code);
    const raw = String(code || '').trim().toUpperCase();
    const normalized = normalizedLabelCode(raw);
    const isbn = raw.replace(/[^0-9X]/g, '');
    const row = await one(
      `SELECT ${COLS} FROM materials WHERE user_id=$1 AND (
         upper(code)=$2
         OR regexp_replace(upper(code),'[^A-Z0-9]','','g')=$3
         OR (isbn<>'' AND regexp_replace(upper(isbn),'[^0-9X]','','g')=$4)
         OR $5 = ANY(alt_codes)
         OR EXISTS (
           SELECT 1 FROM unnest(COALESCE(alt_codes, ARRAY[]::text[])) AS a(value)
           WHERE regexp_replace(upper(a.value),'[^A-Z0-9]','','g')=$3
         )
       )
       ORDER BY (upper(code)=$2) DESC,
         (regexp_replace(upper(code),'[^A-Z0-9]','','g')=$3) DESC,
         (isbn<>'' AND regexp_replace(upper(isbn),'[^0-9X]','','g')=$4) DESC
       LIMIT 1`,
      [userId, raw, normalized, isbn, String(code || '').trim()],
    );
    if (!row) throw notFound('등록된 자료가 없어요.');
    return row;
  },
  /**
   * Text read from a photo of a page → the items it most likely is (up to 3, best first):
   * compared with the text saved from each item's first page, and with each item's name in case it is printed on the page.
   */
  async match(/** @type {string} */ userId, /** @type {unknown} */ text, /** @type {unknown} */ sig = '') {
    const q = bigrams(parse(z.string().max(4000), text ?? ''));
    const pic = typeof sig === 'string' && SIG_RE.test(sig) ? sig : '';
    if (q.size < 6 && !pic) throw badRequest('글자를 거의 읽지 못했어요. 밝은 곳에서 페이지를 화면에 가득 차게 찍어 주세요.');
    const rows = await many(`SELECT ${COLS} FROM materials WHERE user_id=$1 AND status<>'filed' ORDER BY updated_at DESC LIMIT 2000`, [userId]);
    return rows
      .map((r) => {
        const page = bigrams(r.page_text);
        const title = bigrams(r.title);
        const byPage = q.size >= 6 && page.size >= 6 ? overlap(q, page) : 0;
        // The name only counts when most of it appears on the page.
        const byTitle = q.size >= 3 && title.size >= 3 ? [...title].filter((x) => q.has(x)).length / title.size * 0.9 : 0;
        // The cover's colours and layout (books whose cover photo was taken here).
        const byCover = pic && r.cover_sig ? sigSimilarity(pic, r.cover_sig) : 0;
        const text = Math.max(byPage, byTitle);
        const score = Math.max(text, byCover >= 0.45 ? byCover : 0) + (text >= 0.3 && byCover >= 0.45 ? 0.1 : 0);
        return { ...r, score: Math.round(Math.min(1, score) * 100) / 100 };
      })
      .filter((r) => r.score >= 0.45)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  },
  /** A photo of a shelf, read spine by spine: the books whose names are on the spines (best match per spine). */
  async shelf(/** @type {string} */ userId, /** @type {unknown} */ texts) {
    const spines = parse(z.array(z.string().max(1000)).max(20), texts ?? []).map(bigrams).filter((g) => g.size >= 2);
    if (!spines.length) throw badRequest('책 등의 글자를 읽지 못했어요. 책장을 밝게, 책 등이 화면에 크게 나오게 찍어 주세요.');
    const rows = await many(`SELECT ${COLS} FROM materials WHERE user_id=$1 AND kind='book' AND status<>'filed' LIMIT 2000`, [userId]);
    /** @type {Map<string, any>} */
    const found = new Map();
    for (const g of spines) {
      /** @type {any} */
      let best = null;
      for (const r of rows) {
        const t = bigrams(r.title);
        if (t.size < 2) continue;
        const score = [...t].filter((x) => g.has(x)).length / t.size;
        if (score >= 0.5 && (!best || score > best.score)) best = { ...r, score: Math.round(score * 100) / 100 };
      }
      if (best && (!found.has(best.id) || found.get(best.id).score < best.score)) found.set(best.id, best);
    }
    return [...found.values()].sort((a, b) => b.score - a.score);
  },
  /** Printouts still to do, newest first: pick one by hand when it has no label. */
  open(/** @type {string} */ userId) {
    return many(`SELECT ${COLS} FROM materials WHERE user_id=$1 AND status IN ('new','doing') ORDER BY (status='doing') DESC, updated_at DESC LIMIT 300`, [userId]);
  },
  /** Start a sitting (after scanning the label). A sitting left open elsewhere is closed first. */
  async start(/** @type {string} */ userId, /** @type {string} */ id, /** @type {unknown} */ body = {}) {
    const startOptions = parse(z.object({ use_time_limit: z.boolean().default(false) }), body ?? {});
    // Serialize starts per account. A close + insert must be one transaction:
    // otherwise overlapping phone/pad requests can briefly leave no active sitting
    // (or create two), making the timer flicker between scan and study views.
    return tx(async (client) => {
      await exec('SELECT pg_advisory_xact_lock(hashtext($1))', [userId], client);
      const m = await one(`SELECT ${COLS} FROM materials WHERE id=$1 AND user_id=$2 FOR UPDATE`, [id, userId], client);
      if (!m) throw notFound('자료를 찾을 수 없어요.');
      await exec(`UPDATE material_sessions SET ended_at=now(), minutes=GREATEST(0, round(extract(epoch from now()-started_at)/60))::int WHERE user_id=$1 AND ended_at IS NULL`, [userId], client);
      const row = await one(`INSERT INTO material_sessions(id,user_id,material_id,page_from,pass_no,time_limit_minutes) VALUES($1,$2,$3,$4,$5,$6) RETURNING id, started_at, page_from, pass_no, time_limit_minutes`, [uuid(), userId, m.id, m.pages_done, m.pass_no, startOptions.use_time_limit ? m.time_limit_minutes : null], client);
      if (m.status === 'new') await exec(`UPDATE materials SET status='doing', updated_at=now() WHERE id=$1`, [m.id], client);
      return { ...row, material: { ...m, status: m.status === 'new' ? 'doing' : m.status } };
    });
  },
  /** Finish a sitting: the page reached (books) or whether it is done (printouts). Counts as study time too. */
  async finish(/** @type {string} */ userId, /** @type {string} */ sid, /** @type {unknown} */ body) {
    const b = parse(z.object({
      page_to: z.number().int().min(0).max(5000).nullable().optional(),
      done: z.boolean().optional(),
      // A line about the sitting ("3단원 어려움") and the 단원 finished in it.
      note: z.string().trim().max(500).optional(),
      units: z.array(z.string().uuid()).max(100).optional(),
      // what the camera saw (numbers and a short log only)
      focus: zFocus.optional(),
    }), body ?? {});
    const s = await one(`SELECT s.*, m.kind, m.subject, m.title, m.pages_total, m.status, m.progress_unit FROM material_sessions s JOIN materials m ON m.id=s.material_id WHERE s.id=$1 AND s.user_id=$2`, [sid, userId]);
    if (!s) throw notFound('진행 중인 기록을 찾을 수 없어요.');
    const started = new Date(s.started_at);
    const ended = s.ended_at ? new Date(s.ended_at) : new Date();
    const pausedMs = (Number(s.paused_seconds) || 0) * 1000 + (s.paused_at ? Math.max(0, ended.getTime() - new Date(s.paused_at).getTime()) : 0);
    const minutes = Math.max(0, Math.min(720, Math.round((ended.getTime() - started.getTime() - pausedMs) / 60000)));
    const pageTo = b.page_to ?? s.page_to ?? null;
    // Atomically claim this session's finish. Multiple taps / timer callbacks
    // must never complete the same homework or publish multiple completion events.
    const claimed = await one(
      'UPDATE material_sessions SET ended_at=$2, minutes=$3, page_to=$4, note=COALESCE($5, note), focus=COALESCE($7::jsonb, focus) WHERE id=$1 AND user_id=$6 AND ended_at IS NULL RETURNING id',
      [s.id, ended, minutes, pageTo, b.note ?? null, userId, b.focus ? JSON.stringify(b.focus) : null],
    );
    if (!claimed) return { minutes: Number(s.minutes ?? 0), page_from: s.page_from, page_to: s.page_to ?? pageTo, done: false, homework: null, duplicate: true };
    if (b.units?.length) await exec('UPDATE material_units SET done=true, done_at=now() WHERE user_id=$1 AND material_id=$2 AND id = ANY($3::uuid[]) AND NOT done', [userId, s.material_id, b.units]);
    const units = await one('SELECT count(*)::int AS total, count(*) FILTER (WHERE done)::int AS done FROM material_units WHERE material_id=$1', [s.material_id]);
    const finished = b.done === true
      || ((s.kind === 'book' || s.kind === 'print') && s.pages_total && pageTo != null && pageTo >= s.pages_total)
      // Followed by 단원 only: done when the last one is ticked.
      || (!s.pages_total && Number(units?.total) > 0 && units?.done === units?.total);
    await exec(
      `UPDATE materials SET pages_done=COALESCE($2, pages_done), status=CASE WHEN $3 THEN 'done' ELSE CASE WHEN status='new' THEN 'doing' ELSE status END END, updated_at=now() WHERE id=$1`,
      [s.material_id, pageTo, Boolean(finished)],
    );
    if (minutes >= 1) {
      // Every material sitting is study time at Greenlamp, including books.
      const reset = withDefaults(userSettings(await getUser(userId))).dayResetHour;
      const day = studyDate(started, reset);
      const attributed = await one(
        `INSERT INTO study_sessions(id,user_id,subject,started_at,ended_at,minutes,date,mode,material_session_id,focus)
         SELECT $1,$2,$3,$4,$5,$6,$7,'stopwatch',$8,$9::jsonb
          WHERE NOT EXISTS (SELECT 1 FROM study_sessions WHERE material_session_id=$8)
         RETURNING id`,
        [uuid(), userId, s.subject || s.title, started, ended, minutes, day, s.id, b.focus ? JSON.stringify(b.focus) : null],
      );
      // Only subtract when this sitting was newly attributed; retries must not subtract twice.
      if (attributed) await carveFromDay(userId, day, minutes);
    }
    // Include both direct book links and multi-book links. A recurring task can
    // be associated through material_ids even when material_id is empty.
    const bookTasks = await many(
      `SELECT id,title,description,material_page_from,material_page_to,routine_id,material_range
         FROM tasks
        WHERE user_id=$1
          AND NOT completed
          AND routine_id IS NOT NULL
          AND material_page_to IS NOT NULL
          AND (material_id=$2 OR $2 = ANY(COALESCE(material_ids, ARRAY[]::uuid[])))`,
      [userId, s.material_id],
    );
    // Completion is based on the assigned target range, not the book's global
    // previous progress. Repeating homework may legitimately reuse the same pages.
    const doneHw = pageTo == null ? [] : bookTasks.filter((t) => {
      const title = String(t.title ?? '');
      const description = String(t.description ?? '');
      const endPage = targetEnd(t);
      return !description.startsWith('자료함 오늘 분량')
        && !title.endsWith(' 숙제 없음')
        && endPage != null && endPage <= Number(pageTo);
    });
    for (const task of doneHw) {
      const from = task.material_page_from == null ? null : Number(task.material_page_from);
      const to = task.material_page_to == null ? Number(pageTo) : Number(task.material_page_to);
      const u = s.progress_unit === 'round' ? '회' : '쪽';
      const range = task.material_range || (from == null ? `${to}${u}` : `${from}–${to}${u}`);
      const baseTitle = String(task.title ?? '').replace(/\s*[·•-]?\s*(?:\d+\s*[–~-]\s*\d+|\d+)\s*(?:쪽|회)?$/, '').trim();
      const title = baseTitle.includes(range) ? baseTitle : `${baseTitle} · ${range}`;
      // Complete the generated instance of the linked repeating homework.
      // Keep its routine/category links intact; never create an academic event.
      await exec(
        'UPDATE tasks SET title=$3, completed=true, updated_at=now() WHERE id=$1 AND user_id=$2 AND routine_id IS NOT NULL AND NOT completed',
        [task.id, userId, title],
      );
    }
    await tickMaterialTask(userId, s.material_id).catch(() => undefined);
    await tickCoveredTasks(userId, s.material_id, pageTo).catch(() => undefined);
    if (finished) await exec(`UPDATE tasks SET completed=true, updated_at=now() WHERE user_id=$1 AND material_id=$2 AND NOT completed AND NOT (${HOMEWORK})`, [userId, s.material_id]);
    /** @type {{ title: string, count: number } | null} */
    let homework = null;
    if (doneHw.length) {
      const top = Math.max(...doneHw.map((t) => Number(t.material_page_to ?? 0)), Number(pageTo ?? 0)) || null;
      const row = await saveHomeworkSeries(userId, s.material_id, top, doneHw.length, doneHw[0].title, true);
      homework = { title: doneHw[0].title, count: Number(row?.count ?? 1) };
    }
    return { minutes, page_from: s.page_from, page_to: pageTo, done: Boolean(finished), homework };
  },
  /** 반복 숙제 of a book: the series (after one was done by scanning) and the homework still open. */
  async homework(/** @type {string} */ userId, /** @type {string} */ id) {
    if (!isId(id)) throw notFound('자료를 찾을 수 없어요.');
    const series = await one('SELECT page_to, count, last_title FROM homework_series WHERE user_id=$1 AND material_id=$2 ORDER BY created_at LIMIT 1', [userId, id]);
    // Which class this scan belongs to: the latest class that has already started and whose homework
    // is not entered yet (so it stays open after the class ends, even past midnight, until the next
    // class starts); otherwise today's class once handled; otherwise the next class (shown, not entered).
    let classRow = await one(
      `WITH clock AS (
         SELECT (now() AT TIME ZONE 'Asia/Seoul')::date AS today,
                (now() AT TIME ZONE 'Asia/Seoul')::time AS nowt,
                (now() AT TIME ZONE 'Asia/Seoul') AS nowts,
                EXTRACT(DOW FROM (now() AT TIME ZONE 'Asia/Seoul'))::int AS dow
       ), links AS (
         -- Academy classes linked to a homework routine that covers this book (only the linked rows).
         SELECT l.academy_event_id AS link_id, l.routine_id, le.title, (l.created_at AT TIME ZONE 'Asia/Seoul')::date AS linked_on
           FROM academy_homework_links l
           JOIN recurring_events le ON le.id=l.academy_event_id AND le.user_id=l.user_id
           JOIN task_routines r ON r.id=l.routine_id AND r.user_id=l.user_id
             AND (
              r.material_id=$2::uuid
              OR $2::uuid = ANY(COALESCE(r.material_ids, ARRAY[]::uuid[]))
              OR EXISTS (
                SELECT 1 FROM tasks rt
                 WHERE rt.user_id=l.user_id AND rt.routine_id=r.id AND rt.material_id=$2::uuid
              )
            )
          WHERE l.user_id=$1
       ), weekly AS (
         SELECT e.*, k.link_id, k.routine_id, k.linked_on, c.today, c.nowt,
                (c.today - ((c.dow - e.weekday + 7) % 7))::date AS d
           FROM recurring_events e JOIN links k ON k.link_id=e.id CROSS JOIN clock c
          WHERE e.user_id=$1 AND e.category='학원'
       ), occ AS (
         SELECT link_id, routine_id, title, start_time, end_time, valid_from, valid_until, linked_on, user_id,
                CASE WHEN d=today AND start_time::time > nowt THEN d - 7 ELSE d END AS class_date, true AS started FROM weekly
         UNION ALL
         SELECT link_id, routine_id, title, start_time, end_time, valid_from, valid_until, linked_on, user_id,
                CASE WHEN d=today AND start_time::time > nowt THEN d ELSE d + 7 END AS class_date, false AS started FROM weekly
       ), ok AS (
         SELECT o.*, 'academy:' || o.link_id::text || ':' || o.class_date::text AS key FROM occ o
          WHERE (o.valid_from IS NULL OR o.valid_from <= o.class_date)
            AND (o.valid_until IS NULL OR o.valid_until >= o.class_date)
            AND NOT EXISTS (
              SELECT 1 FROM weekly_schedule_entries w
               WHERE w.user_id=o.user_id AND w.date=o.class_date AND w.category='휴강'
                 AND w.start_time::time < o.end_time::time
                 AND w.end_time::time > o.start_time::time
            )
       ), pick AS (
         (SELECT ok.*, 0 AS pri FROM ok WHERE started ORDER BY class_date DESC, start_time::time DESC LIMIT 1)
         UNION ALL
         (SELECT ok.*, 1 AS pri FROM ok WHERE NOT started ORDER BY class_date, start_time::time LIMIT 1)
       )
       SELECT p.key AS prompt_key, p.title AS academy_name, p.start_time::text AS academy_start_time,
              p.class_date::text AS academy_date, p.started AS academy_started, p.routine_id
         FROM pick p CROSS JOIN clock c
        WHERE NOT (p.started AND p.class_date <> c.today
                   AND EXISTS (SELECT 1 FROM material_homework_prompts h WHERE h.user_id=$1 AND h.material_id=$2 AND h.prompt_key=p.key))
        ORDER BY p.pri
        LIMIT 1`,
      [userId, id],
    );
    // A repeating homework not tied to an academy: its latest scheduled day (up to today) is the occasion.
    if (!classRow) {
      const slot = await one(
        `SELECT t.routine_id, t.due_date::text AS due_date, r.title
           FROM tasks t JOIN task_routines r ON r.id=t.routine_id AND r.user_id=t.user_id
          WHERE t.user_id=$1 AND t.material_id=$2 AND t.routine_id IS NOT NULL
            AND t.due_date <= (now() AT TIME ZONE 'Asia/Seoul')::date
            AND t.due_date >= (now() AT TIME ZONE 'Asia/Seoul')::date - 6
            AND NOT EXISTS (SELECT 1 FROM academy_homework_links l WHERE l.user_id=t.user_id AND l.routine_id=t.routine_id)
          ORDER BY t.due_date DESC, t.created_at DESC LIMIT 1`,
        [userId, id],
      );
      if (slot) classRow = { prompt_key: `routine:${slot.routine_id}:${slot.due_date}`, academy_name: slot.title, academy_start_time: null, academy_date: slot.due_date, academy_started: true, routine_id: slot.routine_id };
    }
    let promptDone = classRow ? await one(
      'SELECT task_id, no_homework FROM material_homework_prompts WHERE user_id=$1 AND material_id=$2 AND prompt_key=$3',
      [userId, id, classRow.prompt_key],
    ) : null;
    // Repair stale prompt markers left by an interrupted/older registration.
    // A marker is valid only when its task still exists and has a saved range.
    if (promptDone && !promptDone.no_homework && classRow) {
      const savedTask = promptDone.task_id ? await one(
        'SELECT id FROM tasks WHERE id=$1 AND user_id=$2 AND material_id=$3 AND material_page_to IS NOT NULL',
        [promptDone.task_id, userId, id],
      ) : null;
      if (!savedTask) {
        await exec(
          'DELETE FROM material_homework_prompts WHERE user_id=$1 AND material_id=$2 AND prompt_key=$3',
          [userId, id, classRow.prompt_key],
        );
        promptDone = null;
      }
    }
    const promptKey = classRow?.prompt_key ?? null;
    // A scan is scoped to the exact book + exact routine linked to its academy.
    // Never let an unrelated/manual task (routine_id NULL) leak into an academy's homework.
    // The routine defines the cadence; generated due dates are internal only.
    const open = classRow?.routine_id
      ? await many(
          `SELECT id, title, due_date::text AS due_date, material_page_from, material_page_to, routine_id, material_range
             FROM tasks
            WHERE user_id=$1 AND material_id=$2 AND routine_id=$3
              AND NOT completed AND ${HOMEWORK}
              AND (LEAST(due_date, COALESCE(deadline, due_date)) <= $4::date OR (material_page_to IS NOT NULL AND due_date <= $4::date + 7))
            ORDER BY due_date DESC, created_at DESC LIMIT 10`,
          [userId, id, classRow.routine_id, classRow.academy_date],
        )
      : await many(
          `SELECT id, title, due_date::text AS due_date, material_page_from, material_page_to, routine_id, material_range
             FROM tasks
            WHERE user_id=$1 AND material_id=$2 AND routine_id IS NULL
              AND NOT completed AND ${HOMEWORK}
              AND due_date <= (now() AT TIME ZONE 'Asia/Seoul')::date
            ORDER BY due_date, created_at LIMIT 10`,
          [userId, id],
        );
    const current = open.find((t) => t.material_page_to != null) ?? null;
    const fill = current ? null : open.find((t) => t.material_page_to == null) ?? null;
    // The range already registered for this book around this occurrence's class, for display.
    const registeredRange = classRow?.routine_id && classRow?.academy_date ? await one(
      `SELECT id, title, due_date::text AS due_date, material_page_from, material_page_to, completed, routine_id, material_range
         FROM tasks
        WHERE user_id=$1 AND material_id=$2 AND routine_id=$3
          AND due_date >= ($4::date - 6)
          AND due_date <= $4::date AND material_page_to IS NOT NULL
          AND ${HOMEWORK}
        ORDER BY due_date DESC, created_at DESC
        LIMIT 1`,
      [userId, id, classRow.routine_id, classRow.academy_date],
    ) : null;
    // Each academy occurrence's homework is entered once, only after that class starts.
    // A recorded prompt for THIS exact occurrence (a range entered, or "숙제 없음")
    // closes it so the form never reopens within the same class. The next class has its
    // own key and asks again only after its own start time — there is no entering a
    // future class's homework in advance (see the user's rule: 입력은 수업 시작 이후).
    const promptCompleted = Boolean(promptDone);
    const visibleFill = promptDone ? null : fill;
    // For a handled class, show exactly what was entered for it (nothing for 숙제 없음).
    const visibleRegistered = promptDone
      ? (promptDone.task_id ? await one(`SELECT id, title, due_date::text AS due_date, material_page_from, material_page_to, completed, routine_id, material_range FROM tasks WHERE id=$1 AND user_id=$2`, [promptDone.task_id, userId]) : null)
      : registeredRange;
    return {
      // Never leak a generic material-linked routine into an academy scan.
      // The routine shown must be the exact routine resolved for today's academy occurrence.
      series: classRow?.routine_id ? (series ?? null) : null, routine: classRow?.routine_id ? (await one('SELECT id,title,weekdays FROM task_routines WHERE id=$1 AND user_id=$2', [classRow.routine_id,userId])) ?? null : null, open: current ? [current] : [],
      current, fill: visibleFill, registered: visibleRegistered ?? null, academy_name: classRow?.academy_name ?? null, academy_start_time: classRow?.academy_start_time ?? null, academy_date: classRow?.academy_date ?? null,
      academy_started: Boolean(classRow?.academy_started), prompt_key: promptKey, prompt_done: promptCompleted, no_homework: Boolean(promptDone?.no_homework),
      can_enter_next: Boolean(promptKey && !promptCompleted), ask: Boolean(promptKey && classRow?.academy_started && !promptCompleted),
    };
  },
  /** The next 숙제 for a book, entered at the scan: a task tied to the book, and the series goes on. */
  async assign(/** @type {string} */ userId, /** @type {string} */ id, /** @type {unknown} */ body) {
    const b = parse(z.object({
      page_from: z.number().int().min(0).max(5000).nullable().optional(),
      page_to: z.number().int().min(0).max(5000).nullable().optional(),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      note: z.string().trim().max(120).optional(),
      prompt_key: z.string().trim().min(1).max(180).optional(),
      ranges: z.array(z.object({
        from: z.number().int().min(0).max(5000).nullable().optional(),
        to: z.number().int().min(0).max(5000),
      })).max(8).optional(),
    }), body ?? {});
    if (!isId(id)) throw notFound('자료를 찾을 수 없어요.');
    const m = await one(`SELECT ${COLS} FROM materials WHERE id=$1 AND user_id=$2`, [id, userId]);
    if (!m) throw notFound('자료를 찾을 수 없어요.');
    const unit = m.progress_unit === 'round' ? '회차' : '쪽';
    // Several ranges in one book (e.g. 12–15, 20–22쪽): one task, done when the last page is reached.
    const parts = (b.ranges ?? []).map((r) => ({ from: r.from ?? r.to, to: r.to }));
    if (parts.some((r) => r.to < r.from)) throw badRequest('끝 쪽은 시작 쪽보다 커야 해요.');
    parts.sort((a, c) => a.from - c.from);
    const multi = parts.length > 1;
    const from = multi ? parts[0].from : parts.length ? parts[0].from : (b.page_from ?? null);
    const to = multi ? Math.max(...parts.map((r) => r.to)) : parts.length ? parts[0].to : (b.page_to ?? null);
    if (to != null && from != null && to < from) throw badRequest('끝 쪽은 시작 쪽보다 커야 해요.');
    if (to == null && !b.note) throw badRequest('어디까지인지(쪽) 또는 숙제 내용을 적어 주세요.');
    const multiText = multi ? `${parts.map((r) => (r.from === r.to ? `${r.to}` : `${r.from}–${r.to}`)).join(', ')}${unit}` : '';
    const range = multi ? multiText : to != null ? (from != null && from !== to ? `${from}–${to}${unit}` : `${to}${m.progress_unit === 'round' ? '회차까지' : '쪽까지'}`) : '';
    // Resolve the exact academy routine from the occurrence key; never fill another academy's task.
    const occ = await keyOccasion(userId, b.prompt_key, m.id);
    const linkedRoutine = occ.routine_id ? { routine_id: occ.routine_id } : null;
    const occurrenceDate = occ.date ?? b.due_date ?? null;
    if (b.prompt_key) await assertOpenOccurrence(userId, m.id, b.prompt_key);
    // The homework goes on the day the repeating homework is scheduled: its next blank day from this
    // class on (the class day itself when they match); only the pages are added to it.
    let fill = linkedRoutine?.routine_id && occurrenceDate ? await homeworkSlot(userId, m.id, linkedRoutine.routine_id, occurrenceDate, occ.after) : null;
    // A slot that was ticked without any range written (old title-parsing bug) is still this
    // class's slot: reopen it instead of spilling into the next class's day.
    if (!fill && linkedRoutine?.routine_id) {
      fill = await one(`SELECT t.id, t.due_date::text AS due_date, r.title AS rtitle FROM tasks t JOIN task_routines r ON r.id=t.routine_id
        WHERE t.user_id=$1 AND t.material_id=$2 AND t.routine_id=$3 AND t.completed AND t.material_page_to IS NULL
          AND t.title NOT LIKE '% 숙제 없음'
          AND ($4::date IS NULL OR t.due_date BETWEEN ($4::date - 6) AND $4::date)
        ORDER BY t.due_date DESC, t.created_at DESC LIMIT 1`, [userId, m.id, linkedRoutine.routine_id, occurrenceDate]);
      if (fill) await exec('UPDATE tasks SET completed=false, updated_at=now() WHERE id=$1', [fill.id]);
    }
    if (fill) {
      const ftitle = `${fill.rtitle} · ${m.title} ${[range, b.note].filter(Boolean).join(' ')}`.trim().slice(0, 200);
      await exec('UPDATE tasks SET title=$2, material_page_from=$3, material_page_to=$4, material_range=$5, updated_at=now() WHERE id=$1', [fill.id, ftitle, to != null ? (from ?? to) : null, to, multiText]);
      const srow = await saveHomeworkSeries(userId, m.id, null, 0, ftitle);
      if (b.prompt_key) await exec(
        `INSERT INTO material_homework_prompts(user_id,material_id,prompt_key,task_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [userId, m.id, b.prompt_key, fill.id],
      );
      const stacked = await stackUnfinished(userId, m, linkedRoutine?.routine_id ?? null, fill.id);
      return { id: fill.id, title: stacked?.title ?? ftitle, due_date: stacked?.due_date ?? fill.due_date, nth: Number(srow?.count ?? 0) + 1 };
    }
    const title = `${m.title} ${[range, b.note].filter(Boolean).join(' ')}`.trim().slice(0, 200);
    if (!occurrenceDate && !b.due_date) throw badRequest('연결된 학원 반복 숙제 회차를 찾을 수 없어요. 학원과 반복 숙제 연결을 확인해 주세요.');
    const tid = uuid();
    await exec(
      `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,priority,material_id,material_ids,routine_id,material_page_from,material_page_to,material_range,all_day,created_at,updated_at)
       VALUES($1,$2,$3,'반복 숙제',$4,NULL,30,$5,'normal',$6,ARRAY[$6]::uuid[],$7,$8,$9,$10,true,now(),now())`,
      [tid, userId, title, linkedRoutine?.routine_id && occurrenceDate ? await nextRoutineDay(userId, linkedRoutine.routine_id, occurrenceDate, occ.after) : (occurrenceDate ?? b.due_date), m.subject || '숙제', m.id, linkedRoutine?.routine_id ?? null, to != null ? (from ?? to) : null, to, multiText],
    );
    const row = await saveHomeworkSeries(userId, m.id, null, 0, title);
    if (b.prompt_key) await exec(
      `INSERT INTO material_homework_prompts(user_id,material_id,prompt_key,task_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [userId, m.id, b.prompt_key, tid],
    );
    const stacked = await stackUnfinished(userId, m, linkedRoutine?.routine_id ?? null, tid);
    return { id: tid, title: stacked?.title ?? title, due_date: stacked?.due_date ?? b.due_date, nth: Number(row?.count ?? 0) + 1 };
  },
  /** Change the range of a homework entry already written (typo, or the teacher changed it). */
  async editHomework(/** @type {string} */ userId, /** @type {string} */ id, /** @type {unknown} */ body) {
    const b = parse(z.object({
      task_id: z.string().uuid(),
      ranges: z.array(z.object({ from: z.number().int().min(0).max(5000).nullable().optional(), to: z.number().int().min(0).max(5000) })).min(1).max(8),
    }), body ?? {});
    const t = await one(`SELECT t.id, t.title, r.title AS rtitle, m.title AS mtitle, m.progress_unit FROM tasks t
      JOIN materials m ON m.id=t.material_id LEFT JOIN task_routines r ON r.id=t.routine_id
      WHERE t.id=$1 AND t.user_id=$2 AND t.material_id=$3`, [b.task_id, userId, id]);
    if (!t) throw notFound('숙제를 찾을 수 없어요.');
    const unit = t.progress_unit === 'round' ? '회차' : '쪽';
    const parts = b.ranges.map((r) => ({ from: r.from ?? r.to, to: r.to })).sort((a, c) => a.from - c.from);
    if (parts.some((r) => r.to < r.from)) throw badRequest('끝 쪽은 시작 쪽보다 커야 해요.');
    const multi = parts.length > 1;
    const text = multi ? `${parts.map((r) => (r.from === r.to ? `${r.to}` : `${r.from}–${r.to}`)).join(', ')}${unit}` : (parts[0].from === parts[0].to ? `${parts[0].to}${unit}까지` : `${parts[0].from}–${parts[0].to}${unit}`);
    const title = `${t.rtitle ? `${t.rtitle} · ` : ''}${t.mtitle} ${text}`.slice(0, 200);
    await exec('UPDATE tasks SET title=$2, material_page_from=$3, material_page_to=$4, material_range=$5, completed=false, updated_at=now() WHERE id=$1',
      [t.id, title, parts[0].from, Math.max(...parts.map((r) => r.to)), multi ? text : '']);
    return this.homework(userId, id);
  },
  /** Undo 숙제 없음 for a class, so its homework can be written after all. */
  async reopenHomework(/** @type {string} */ userId, /** @type {string} */ id, /** @type {string | undefined} */ promptKey) {
    if (!isId(id) || !promptKey) throw badRequest('수업 정보를 다시 불러와 주세요.');
    const p = await one('DELETE FROM material_homework_prompts WHERE user_id=$1 AND material_id=$2 AND prompt_key=$3 RETURNING task_id, no_homework', [userId, id, promptKey]);
    if (p?.no_homework) {
      if (p.task_id) {
        // Written by an older version: the line was kept and ticked, so it is opened again.
        await exec(`UPDATE tasks t SET completed=false, title = CASE WHEN m.title IS NULL THEN r.title ELSE r.title || ' · ' || m.title END, updated_at=now()
          FROM task_routines r, materials m WHERE t.id=$1 AND t.user_id=$2 AND r.id=t.routine_id AND m.id=t.material_id`, [p.task_id, userId]);
      } else {
        // The line was taken off: let the repeating homework make it again.
        const occ = await keyOccasion(userId, promptKey, id);
        if (occ.routine_id && occ.date) {
          const day = await nextRoutineDay(userId, occ.routine_id, occ.date, occ.after);
          await exec('DELETE FROM routine_task_skips WHERE routine_id=$1 AND material_key=$2 AND due_date BETWEEN $3::date AND $4::date', [occ.routine_id, id, occ.date, day]);
          const { ensureRoutineTasks } = await import('../lib/routines.js');
          await ensureRoutineTasks(userId);
        }
      }
    }
    return this.homework(userId, id);
  },
  /** 숙제 없음: this book's next 반복 숙제 day has nothing to do — it is closed without counting. */
  async noHomework(/** @type {string} */ userId, /** @type {string} */ id, /** @type {string | undefined} */ promptKey) {
    if (!isId(id)) throw notFound('자료를 찾을 수 없어요.');
    const occ = await keyOccasion(userId, promptKey, id);
    const linkedRoutine = occ.routine_id ? { routine_id: occ.routine_id } : null;
    const occurrenceDate = occ.date;
    if (!promptKey || !linkedRoutine?.routine_id) throw badRequest('이 책에 연결된 반복 숙제가 없어요.');
    if (!occurrenceDate) throw badRequest('학원 회차 날짜를 찾을 수 없어요. 학원 일정을 확인해 주세요.');
    await assertOpenOccurrence(userId, id, promptKey);
    // No homework: that day's line for this book is simply taken off the repeating homework (and not made again).
    const slot = await homeworkSlot(userId, id, linkedRoutine.routine_id, occurrenceDate, occ.after);
    const day = slot?.due_date ?? await nextRoutineDay(userId, linkedRoutine.routine_id, occurrenceDate, occ.after);
    await exec('INSERT INTO routine_task_skips(routine_id, due_date, material_key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [linkedRoutine.routine_id, day, id]);
    if (slot) await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [slot.id, userId]);
    await exec(
      `INSERT INTO material_homework_prompts(user_id,material_id,prompt_key,task_id,no_homework) VALUES($1,$2,$3,NULL,true) ON CONFLICT DO NOTHING`,
      [userId, id, promptKey],
    );
    return this.homework(userId, id);
  },
  /** 반복 숙제 list, to tie the scanned book to one right from the scan. */
  routines(/** @type {string} */ userId) {
    return many('SELECT id, title, weekdays FROM task_routines WHERE user_id=$1 ORDER BY created_at', [userId]);
  },
  async linkRoutine(/** @type {string} */ userId, /** @type {string} */ routineId, /** @type {string} */ id) {
    if (!isId(id) || !isId(routineId)) throw notFound('찾을 수 없어요.');
    if (!(await one('SELECT 1 FROM materials WHERE id=$1 AND user_id=$2', [id, userId]))) throw notFound('자료를 찾을 수 없어요.');
    const r = await one('SELECT material_ids FROM task_routines WHERE id=$1 AND user_id=$2', [routineId, userId]);
    if (!r) throw notFound('반복 숙제를 찾을 수 없어요.');
    const { setRoutineBooks } = await import('../lib/routines.js');
    await setRoutineBooks(userId, routineId, [...new Set([...(r.material_ids ?? []), id])]);
    return this.homework(userId, id);
  },
  /** 단원 of an item, in order. */
  async units(/** @type {string} */ userId, /** @type {string} */ id) {
    if (!isId(id)) throw notFound('자료를 찾을 수 없어요.');
    return many('SELECT id, title, done, sort FROM material_units WHERE user_id=$1 AND material_id=$2 ORDER BY sort, created_at', [userId, id]);
  },
  /** Totals, pace and the plan for one item (shown before starting). */
  async insight(/** @type {string} */ userId, /** @type {string} */ id) {
    if (!isId(id)) throw notFound('자료를 찾을 수 없어요.');
    const m = await one(`SELECT ${COLS} FROM materials WHERE id=$1 AND user_id=$2`, [id, userId]);
    if (!m) throw notFound('자료를 찾을 수 없어요.');
    const { reset, today } = await dayInfo(userId);
    const f = (await progressFacts(userId, [m.id], today, reset)).get(m.id);
    const next = await one('SELECT id, title FROM material_units WHERE material_id=$1 AND NOT done ORDER BY sort, created_at LIMIT 1', [m.id]);
    return { minutes: f.minutes, sittings: f.sittings, perHour: f.perHour, plan: planOf(m, f, today), nextUnit: next ?? null };
  },
  /** Just the status (다 함 / 보관 …) from the scan screen. */
  async status(/** @type {string} */ userId, /** @type {string} */ id, /** @type {unknown} */ status) {
    const st = parse(z.enum(STATUS), status);
    const row = await one(`UPDATE materials SET status=$3, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${COLS}`, [id, userId, st]);
    if (!row) throw notFound('자료를 찾을 수 없어요.');
    return row;
  },
};
for (const k of /** @type {const} */ (['start', 'finish', 'pause', 'assign', 'noHomework', 'editHomework', 'reopenHomework', 'status', 'linkRoutine', 'move'])) {
  const f = /** @type {any} */ (scanActions)[k];
  /** @type {any} */ (scanActions)[k] = async (/** @type {string} */ userId, /** @type {any[]} */ ...rest) => {
    const r = await f.call(scanActions, userId, ...rest);
    await emit(userId, { type: 'changed', what: k });
    return r;
  };
}


router.get('/academy-links/:eventId', async (req, res) => {
  if (!isId(req.params.eventId)) return res.json([]);
  res.json(await many(`SELECT l.routine_id, r.title AS routine_title
    FROM academy_homework_links l JOIN recurring_events e ON e.id=l.academy_event_id AND e.user_id=l.user_id
    JOIN task_routines r ON r.id=l.routine_id AND r.user_id=l.user_id
    WHERE l.user_id=$1 AND l.academy_event_id=$2 AND e.category='학원' ORDER BY r.title`, [req.session.userId, req.params.eventId]));
});
router.post('/academy-links/by-title', async (req, res) => {
  const on = typeof req.body?.on === 'boolean' ? req.body.on : undefined;
  res.json(await linkAcademyByTitle(req.session.userId, String(req.body?.title || ''), String(req.body?.routine_id || ''), on));
});
router.put('/academy-links/:eventId', async (req, res) => {
  const event = await one("SELECT id FROM recurring_events WHERE id=$1 AND user_id=$2 AND category='학원'", [req.params.eventId, req.session.userId]);
  if (!event) throw notFound('학원 일정을 찾을 수 없어요.');
  const routineId = String(req.body?.routine_id || '');
  if (!routineId) {
    await exec('DELETE FROM academy_homework_links WHERE user_id=$1 AND academy_event_id=$2', [req.session.userId, event.id]);
    return res.json({ ok: true, routine_id: null });
  }
  const routine = await one('SELECT id,title FROM task_routines WHERE id=$1 AND user_id=$2', [routineId, req.session.userId]);
  if (!routine) throw notFound('반복 숙제를 찾을 수 없어요.');
  await exec('DELETE FROM academy_homework_links WHERE user_id=$1 AND academy_event_id=$2', [req.session.userId, event.id]);
  await exec(`INSERT INTO academy_homework_links(user_id,academy_event_id,routine_id,updated_at) VALUES($1,$2,$3,now())`, [req.session.userId,event.id,routine.id]);
  const { ensureRoutineTasks } = await import('../lib/routines.js');
  await ensureRoutineTasks(req.session.userId);
  await emit(req.session.userId, { type: 'changed' });
  res.json({ ok: true, routine_id: routine.id, routine_title: routine.title });
});
/** 학원 숙제 한눈에: entered academy homework not done yet, with the academy, range and pages left. */
router.get('/homework-overview', async (req, res) => {
  const rows = await many(
    // One row per book of each repeating homework: the nearest one still open (a later copy of the same
    // book is the next class's, not a second homework).
    `SELECT * FROM (
       SELECT DISTINCT ON (t.routine_id, t.material_id)
              t.id, t.title, t.due_date::text AS due_date, t.created_at, t.material_page_from, t.material_page_to,
              m.id AS material_id, m.title AS material_title, m.pages_done, m.progress_unit,
              (SELECT e.title FROM academy_homework_links l JOIN recurring_events e ON e.id = l.academy_event_id
                WHERE l.user_id = t.user_id AND l.routine_id = t.routine_id ORDER BY e.weekday, e.start_time LIMIT 1) AS academy
         FROM tasks t JOIN materials m ON m.id = t.material_id AND m.user_id = t.user_id
        WHERE t.user_id = $1 AND NOT t.completed AND t.routine_id IS NOT NULL
          AND t.material_page_to IS NOT NULL
          AND t.description NOT LIKE '자료함 오늘 분량%' AND t.title NOT LIKE '% 숙제 없음'
        ORDER BY t.routine_id, t.material_id, t.due_date, t.created_at
     ) x ORDER BY due_date, created_at LIMIT 12`,
    [req.session.userId],
  );
  res.json(rows.map((r) => {
    const from = r.material_page_from ?? r.material_page_to;
    const to = r.material_page_to;
    const done = Math.max(0, Math.min(to, Number(r.pages_done ?? 0)) - from + 1);
    const span = Math.max(1, to - from + 1);
    return { ...r, left: Math.max(0, span - done), progress: Math.round((done / span) * 100) };
  }));
});
router.get('/routines-for-scan', async (req, res) => { res.json(await scanActions.routines(req.session.userId)); });
router.post('/:id/homework/routine', async (req, res) => { res.json(await scanActions.linkRoutine(req.session.userId, String(req.body?.routine_id || ''), req.params.id)); });
router.post('/:id/homework/edit', async (req, res) => { res.json(await scanActions.editHomework(req.session.userId, req.params.id, req.body)); });
router.post('/:id/homework/reopen', async (req, res) => { res.json(await scanActions.reopenHomework(req.session.userId, req.params.id, req.body?.prompt_key)); });
router.post('/:id/homework/none', async (req, res) => { res.json(await scanActions.noHomework(req.session.userId, req.params.id, req.body?.prompt_key)); });
router.get('/:id/homework', async (req, res) => { res.json(await scanActions.homework(req.session.userId, req.params.id)); });
router.post('/:id/homework', async (req, res) => { res.status(201).json(await scanActions.assign(req.session.userId, req.params.id, req.body)); });
router.get('/active', async (req, res) => { res.json(await scanActions.active(req.session.userId)); });
router.get('/:id/history', async (req, res) => { res.json(await scanActions.history(req.session.userId, req.params.id)); });
router.post('/:id/start', async (req, res) => { res.status(201).json(await scanActions.start(req.session.userId, req.params.id, req.body)); });
router.post('/sessions/:sid/finish', async (req, res) => { res.json(await scanActions.finish(req.session.userId, req.params.sid, req.body)); });
/** One item's days: minutes and pages per day for the last 20 weeks (a 잔디-style calendar). */
router.get('/:id/days', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('자료를 찾을 수 없어요.');
  const { reset } = await dayInfo(req.session.userId);
  res.json(await many(
    `SELECT ((started_at AT TIME ZONE 'Asia/Seoul') - $3::interval)::date::text AS date, sum(COALESCE(minutes,0))::int AS minutes,
            sum(GREATEST(0, COALESCE(page_to, 0) - COALESCE(page_from, 0)))::int AS pages
       FROM material_sessions WHERE user_id=$1 AND material_id=$2 AND ended_at IS NOT NULL AND started_at > now() - interval '140 days'
      GROUP BY 1 ORDER BY 1`,
    [req.session.userId, req.params.id, `${reset} hours`],
  ));
});

/** The tasks tied to a book: coming ones first, then recently finished. */
router.get('/:id/tasks', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('자료를 찾을 수 없어요.');
  res.json(await many(
    `SELECT id, title, due_date::text AS due_date, completed, start_time, material_page_from, material_page_to,
            COALESCE(material_ids, ARRAY[]::uuid[]) AS material_ids
       FROM tasks
      WHERE user_id=$1 AND (material_id=$2 OR $2=ANY(COALESCE(material_ids, ARRAY[]::uuid[])))
      ORDER BY completed, CASE WHEN completed THEN NULL ELSE due_date END, due_date DESC LIMIT 200`,
    [req.session.userId, req.params.id],
  ));
});

/** Existing tasks that have not yet been connected to any book. */
router.get('/:id/available-tasks', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('책을 찾을 수 없어요.');
  const book = await one('SELECT id, kind FROM materials WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!book || book.kind !== 'book') throw notFound('책을 찾을 수 없어요.');
  res.json(await many(
    `SELECT id, title, due_date::text AS due_date, completed, start_time, all_day,
            material_id, COALESCE(material_ids, ARRAY[]::uuid[]) AS material_ids
       FROM tasks
      WHERE user_id=$1 AND completed=false
        AND material_id IS DISTINCT FROM $2
        AND NOT ($2=ANY(COALESCE(material_ids, ARRAY[]::uuid[])))
      ORDER BY due_date ASC, start_time NULLS LAST, created_at DESC
      LIMIT 1000`,
    [req.session.userId, book.id],
  ));
});

/** Assign many existing tasks to a book with an explicit from/to page range. */
router.post('/:id/assign-tasks', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('책을 찾을 수 없어요.');
  const { assignments } = parse(z.object({
    assignments: z.array(z.object({
      task_id: z.string().uuid(),
      page_from: z.number().int().min(0).max(5000),
      page_to: z.number().int().min(0).max(5000),
    }).refine((x) => x.page_to >= x.page_from, '끝 쪽은 시작 쪽보다 커야 해요.')).min(1).max(200),
  }), req.body);
  const book = await one('SELECT id, kind FROM materials WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!book || book.kind !== 'book') throw notFound('책을 찾을 수 없어요.');
  const ids = assignments.map((x) => x.task_id);
  if (new Set(ids).size !== ids.length) throw badRequest('같은 할 일을 두 번 선택했어요.');
  await tx(async (client) => {
    for (const item of assignments) {
      const changed = await exec(
        `UPDATE tasks
            SET material_id=COALESCE(material_id,$1),
                material_ids=ARRAY(
                  SELECT DISTINCT linked_id
                    FROM unnest(COALESCE(material_ids, ARRAY[]::uuid[]) || ARRAY[COALESCE(material_id,$1)::uuid, $1::uuid]) AS ids(linked_id)
                ),
                material_page_from=CASE WHEN material_id IS NULL OR material_id=$1 THEN $2 ELSE material_page_from END,
                material_page_to=CASE WHEN material_id IS NULL OR material_id=$1 THEN $3 ELSE material_page_to END,
                updated_at=now()
          WHERE id=$4 AND user_id=$5
            AND material_id IS DISTINCT FROM $1
            AND NOT ($1=ANY(COALESCE(material_ids, ARRAY[]::uuid[])))`,
        [book.id, item.page_from, item.page_to, item.task_id, req.session.userId],
        client,
      );
      if (!changed) throw badRequest('선택한 할 일 중 이미 다른 책에 연결되었거나 찾을 수 없는 항목이 있어요. 새로고침 후 다시 선택해 주세요.');
    }
  });
  const completed = await many(
    'SELECT id, title, material_page_to FROM tasks WHERE user_id=$1 AND material_id=$2 AND completed=true AND id=ANY($3::uuid[])',
    [req.session.userId, book.id, ids],
  );
  for (const task of completed) await progressFromTask(req.session.userId, { ...task, material_id: book.id });
  res.json({ linked: assignments.length, updatedProgress: completed.length });
});

/** Tie this book's tasks named after it (made earlier) to it now. */
router.post('/:id/link-tasks', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('자료를 찾을 수 없어요.');
  res.json({ linked: await linkExistingTasks(req.session.userId, req.params.id) });
});

/** Books with an answer key (OMR), the most recently marked first (for 공부 기록). */
router.get('/answer-books', async (req, res) => {
  res.json(await many(
    `SELECT m.id, m.title, m.cover_url,
            (SELECT count(*)::int FROM material_answer_keys k WHERE k.material_id=m.id) AS keys,
            (SELECT max(created_at) FROM material_answer_marks x WHERE x.material_id=m.id) AS last_at
       FROM materials m
      WHERE m.user_id=$1 AND (EXISTS (SELECT 1 FROM material_answer_keys k WHERE k.material_id=m.id) OR m.title ~ '매\\s*3\\s*비')
      ORDER BY last_at DESC NULLS LAST, m.updated_at DESC, m.title`,
    [req.session.userId],
  ));
});
router.delete('/:id/answers/marks', async (req, res) => { res.json(await answerActions.clearMarks(req.session.userId, req.params.id, req.query.who)); });
router.get('/sheet/:code', async (req, res) => { const { bookForSheet } = await import('../lib/answerKeys.js'); res.json(await bookForSheet(req.session.userId, req.params.code)); });
router.get('/:id/answers', async (req, res) => { res.json(await answerActions.keys(req.session.userId, req.params.id, req.query.who)); });
router.put('/:id/answers', async (req, res) => { res.json(await answerActions.save(req.session.userId, req.params.id, req.body?.text)); });
router.post('/:id/answers/pdf', async (req, res) => {
  const b64 = String(req.body?.data || '');
  if (!b64 || b64.length > 11_000_000) throw badRequest('PDF는 8MB까지 올릴 수 있어요.');
  const { keyTextFromPdf } = await import('../lib/answerKeys.js');
  res.json({ text: await keyTextFromPdf(new Uint8Array(Buffer.from(b64, 'base64'))) });
});
router.post('/:id/answers/:key/mark', async (req, res) => { res.status(201).json(await answerActions.mark(req.session.userId, req.params.id, req.params.key, req.body?.answers, req.body?.seconds, req.body?.who)); });
router.delete('/answer-marks/:mark', async (req, res) => { res.json(await answerActions.unmark(req.session.userId, req.params.mark)); });
router.get('/:id/units', async (req, res) => { res.json(await scanActions.units(req.session.userId, req.params.id)); });
router.get('/:id/insight', async (req, res) => { res.json(await scanActions.insight(req.session.userId, req.params.id)); });

/** Add 단원: one per line (a table of contents pasted in works). */
router.post('/:id/units', async (req, res) => {
  const { titles } = parse(z.object({ titles: z.array(z.string().trim().min(1).max(120)).min(1).max(200) }), req.body);
  const m = await one('SELECT id FROM materials WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!m) throw notFound('자료를 찾을 수 없어요.');
  const base = Number((await one('SELECT COALESCE(max(sort), 0)::int AS n FROM material_units WHERE material_id=$1', [m.id]))?.n || 0);
  const count = Number((await one('SELECT count(*)::int AS c FROM material_units WHERE material_id=$1', [m.id]))?.c || 0);
  if (count + titles.length > 300) throw badRequest('단원은 300개까지 넣을 수 있어요.');
  for (const [i, title] of titles.entries()) {
    await exec('INSERT INTO material_units(id,user_id,material_id,title,sort) VALUES($1,$2,$3,$4,$5)', [uuid(), req.session.userId, m.id, title, base + i + 1]);
  }
  res.status(201).json(await scanActions.units(req.session.userId, m.id));
});

router.patch('/units/:uid', async (req, res) => {
  const b = parse(z.object({ done: z.boolean().optional(), title: z.string().trim().min(1).max(120).optional() }), req.body);
  const row = await one(
    `UPDATE material_units SET done=COALESCE($3, done), done_at=CASE WHEN $3 IS TRUE AND NOT done THEN now() WHEN $3 IS FALSE THEN NULL ELSE done_at END, title=COALESCE($4, title)
     WHERE id=$1 AND user_id=$2 RETURNING id, title, done, sort, material_id`,
    [req.params.uid, req.session.userId, b.done ?? null, b.title ?? null],
  );
  if (!row) throw notFound('단원을 찾을 수 없어요.');
  res.json(row);
});

router.delete('/units/:uid', async (req, res) => {
  if (!(await exec('DELETE FROM material_units WHERE id=$1 AND user_id=$2', [req.params.uid, req.session.userId]))) throw notFound('단원을 찾을 수 없어요.');
  res.json({ ok: true });
});

/** 다음 회독: start the book again from the beginning, counting the pass. */
router.post('/:id/next-pass', async (req, res) => {
  const row = await one(
    `UPDATE materials SET pass_no=pass_no+1, pages_done=0, status='doing', updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${COLS}`,
    [req.params.id, req.session.userId],
  );
  if (!row) throw notFound('자료를 찾을 수 없어요.');
  await exec('UPDATE material_units SET done=false, done_at=NULL WHERE material_id=$1', [row.id]);
  res.json(row);
});

/** Today's share for every item that has a target date (오늘 할 분량), most behind first. */
router.get('/today', async (req, res) => {
  res.json(await todayPlans(req.session.userId));
});

router.get('/open', async (req, res) => { res.json(await scanActions.open(req.session.userId)); });
router.post('/match', async (req, res) => { res.json(await scanActions.match(req.session.userId, req.body?.text, req.body?.sig)); });
router.post('/shelf', async (req, res) => { res.json(await scanActions.shelf(req.session.userId, req.body?.texts)); });
router.get('/where/:code', async (req, res) => { res.json(await scanActions.where(req.session.userId, req.params.code)); });
router.get('/places', async (req, res) => { res.json(await scanActions.places(req.session.userId)); });
router.post('/move', async (req, res) => { res.json(await scanActions.move(req.session.userId, String(req.body?.code || ''), req.body?.location)); });
router.post('/active/pause', async (req, res) => { res.json(await scanActions.pause(req.session.userId, req.body?.paused !== false)); });
router.post('/resolve', async (req, res) => { res.json(await scanActions.resolve(req.session.userId, String(req.body?.code || ''), { autostart: req.body?.autostart === true, skipSupply: req.body?.skip_supply === true })); });
router.get('/lookup/:code', async (req, res) => { res.json(await scanActions.lookup(req.session.userId, req.params.code)); });

/** First page count in a string like "352 p." or "xii, 300 p.". */
const pagesOf = (/** @type {unknown} */ v) => Number(String(v ?? '').match(/(\d+)\s*(p|쪽|페이지)/i)?.[1] || String(v ?? '').match(/\d+/)?.[0] || 0) || null;
const https = (/** @type {unknown} */ u) => String(u || '').replace(/^http:/, 'https:');

/** 국립중앙도서관 ISBN 서지정보 (needs NL_API_KEY): best for Korean books, workbooks and textbooks. */
async function fromNationalLibrary(/** @type {string} */ isbn) {
  const key = config.nlApiKey || process.env.NL_API_KEY || '';
  if (!key) return null;
  const u = new URL('https://www.nl.go.kr/seoji/SearchApi.do');
  u.search = new URLSearchParams({ cert_key: key, result_style: 'json', page_no: '1', page_size: '1', isbn }).toString();
  const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
  const data = await r.json().catch(() => null);
  const d = data?.docs?.[0] ?? data?.result?.[0] ?? null;
  if (!d?.TITLE) return null;
  return { title: String(d.TITLE).slice(0, 200), author: String(d.AUTHOR || '').slice(0, 120), publisher: String(d.PUBLISHER || '').slice(0, 120), pages_total: pagesOf(d.PAGE), cover_url: https(d.TITLE_URL), source: '국립중앙도서관' };
}

/** 카카오 책 검색 (uses the Kakao REST key the site already has): strong on Korean books, no page count. */
async function fromKakao(/** @type {string} */ isbn) {
  const key = config.kakao.restKey;
  if (!key) return null;
  const r = await fetch(`https://dapi.kakao.com/v3/search/book?target=isbn&query=${isbn}`, { headers: { Authorization: `KakaoAK ${key}` }, signal: AbortSignal.timeout(8000) });
  const d = (await r.json().catch(() => null))?.documents?.[0];
  if (!d?.title) return null;
  return { title: String(d.title).slice(0, 200), author: (d.authors || []).join(', ').slice(0, 120), publisher: String(d.publisher || '').slice(0, 120), pages_total: null, cover_url: https(d.thumbnail), source: '카카오 책 검색' };
}

async function fromGoogleBooks(/** @type {string} */ isbn) {
  const r = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`, { signal: AbortSignal.timeout(8000) });
  const v = (await r.json().catch(() => null))?.items?.[0]?.volumeInfo;
  if (!v?.title) return null;
  return { title: [v.title, v.subtitle].filter(Boolean).join(': ').slice(0, 200), author: (v.authors || []).join(', ').slice(0, 120), publisher: String(v.publisher || '').slice(0, 120), pages_total: Number(v.pageCount) || null, cover_url: https(v.imageLinks?.thumbnail).replace('&edge=curl', ''), source: 'Google Books' };
}

async function fromOpenLibrary(/** @type {string} */ isbn) {
  const r = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`, { signal: AbortSignal.timeout(8000) });
  const v = (await r.json().catch(() => null))?.[`ISBN:${isbn}`];
  if (!v?.title) return null;
  return { title: String(v.title).slice(0, 200), author: (v.authors || []).map((/** @type {any} */ a) => a.name).join(', ').slice(0, 120), publisher: (v.publishers || []).map((/** @type {any} */ p) => p.name).join(', ').slice(0, 120), pages_total: Number(v.number_of_pages) || null, cover_url: https(v.cover?.medium), source: 'Open Library' };
}

/** Book details for an ISBN: 국립중앙도서관 (with NL_API_KEY), 카카오 책 검색, Google Books, then Open Library. */
router.get('/isbn/:isbn', async (req, res) => {
  const isbn = String(req.params.isbn || '').replace(/[^0-9X]/gi, '');
  if (!/^(\d{9}[\dX]|\d{13})$/i.test(isbn)) throw badRequest('ISBN은 10자리나 13자리 숫자예요.');
  let failed = 0;
  const sources = [fromNationalLibrary, fromKakao, fromGoogleBooks, fromOpenLibrary];
  for (const source of sources) {
    try {
      const found = await source(isbn);
      if (!found) continue;
      // Kakao has no page count: borrow it from Google Books when it knows the book.
      if (!found.pages_total) found.pages_total = (await fromGoogleBooks(isbn).catch(() => null))?.pages_total ?? null;
      // No picture from the first source: the next ones often have one.
      for (const other of [fromKakao, fromGoogleBooks]) {
        if (/^https:\/\//.test(found.cover_url) || other === source) continue;
        found.cover_url = (await other(isbn).catch(() => null))?.cover_url || '';
      }
      if (!/^https:\/\//.test(found.cover_url)) found.cover_url = '';
      return res.json({ isbn, ...found });
    } catch {
      failed++;
    }
  }
  if (failed === sources.length) throw upstream('책 정보를 가져오지 못했어요. 직접 입력해 주세요.');
  throw notFound(config.nlApiKey || process.env.NL_API_KEY ? '이 ISBN의 책 정보를 찾지 못했어요. 직접 입력해 주세요.' : '책 정보를 찾지 못했어요. 국립중앙도서관 API 키(NL_API_KEY)를 넣으면 국내 책도 찾을 수 있어요.');
});

router.post('/', async (req, res) => {
  const b = parse(fields, req.body);
  const reservedCode = req.body?.reserved_code ? parse(reservedLabelSchema, req.body.reserved_code) : null;
  const userId = req.session.userId;
  const n = Number((await one('SELECT count(*)::int AS c FROM materials WHERE user_id=$1', [userId]))?.c || 0);
  if (n >= 5000) throw badRequest('자료는 5000개까지 등록할 수 있어요.');
  const id = uuid();
  const examId = await ownExam(userId, b.exam_id);
  const insertValues = (code) => [id, userId, b.kind, code, b.title, b.subject, b.isbn, b.author, b.publisher, b.cover_url, b.received_on ?? todayKST(), b.status, b.location, b.pages_total, b.pages_done, b.lent_to, b.note, b.alt_codes, b.page_text, b.progress_unit, b.target_date, examId, b.range_end, b.cover_sig, b.time_limit_minutes];
  const insertSql = `INSERT INTO materials(id,user_id,kind,code,title,subject,isbn,author,publisher,cover_url,received_on,status,location,pages_total,pages_done,lent_to,note,alt_codes,page_text,progress_unit,target_date,exam_id,range_end,cover_sig,time_limit_minutes)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
    ON CONFLICT (user_id, code) DO NOTHING RETURNING ${COLS}`;

  if (reservedCode) {
    const row = await tx(async (client) => {
      // Insert first to satisfy the label table's immediate foreign key, then claim the label.
      const created = await one(insertSql, insertValues(reservedCode), client);
      if (!created) throw badRequest('이 바코드는 이미 사용 중이에요.');
      const claimed = await one(
        `UPDATE material_label_codes SET assigned_material_id=$3, assigned_at=now()
          WHERE user_id=$1 AND code=$2 AND assigned_material_id IS NULL AND assigned_folder_id IS NULL
          RETURNING code`,
        [userId, reservedCode, id],
        client,
      );
      if (!claimed) throw badRequest('이 바코드는 준비된 라벨이 아니거나 이미 다른 자료에 연결됐어요.');
      return created;
    });
    await ensureMaterialTasks(userId);
    return res.status(201).json(row);
  }

  // Two quick adds at once could pick the same random code: retry on collision.
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = await nextCode(userId, b.kind);
    const row = await one(insertSql, insertValues(code));
    if (row) { await ensureMaterialTasks(userId); return res.status(201).json(row); }
  }
  throw badRequest('코드를 만들지 못했어요. 다시 시도해 주세요.');
});
/** Reissue legacy sequential worksheet codes as random codes for the signed-in user only. */
router.post('/randomize-worksheet-codes', async (req, res) => {
  const userId = req.session.userId;
  const rows = await many(
    `SELECT id, code FROM materials
      WHERE user_id=$1 AND kind='print' AND code ~ '^P-[0-9]+$'
      ORDER BY created_at, id`,
    [userId],
  );
  const changed = [];
  for (const item of rows) {
    let saved = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = randomMaterialCode();
      try {
        const row = await one(
          `UPDATE materials
              SET code=$3,
                  alt_codes=CASE
                    WHEN NOT ($4 = ANY(COALESCE(alt_codes, ARRAY[]::text[])))
                     AND cardinality(COALESCE(alt_codes, ARRAY[]::text[])) < 11
                    THEN array_append(COALESCE(alt_codes, ARRAY[]::text[]), $4)
                    ELSE COALESCE(alt_codes, ARRAY[]::text[])
                  END,
                  updated_at=now()
            WHERE id=$1 AND user_id=$2 AND code=$4
            RETURNING id, code`,
          [item.id, userId, code, item.code],
        );
        if (row) changed.push(row);
        saved = true;
        break;
      } catch (error) {
        if ((/** @type {any} */ (error)).code !== '23505') throw error;
      }
    }
    if (!saved) throw badRequest('학습지 번호 재발급 중 충돌이 발생했어요. 다시 시도해 주세요.');
  }
  res.json({ updated: changed.length });
});

router.patch('/:id', async (req, res) => {
  const old = await one(`SELECT ${COLS} FROM materials WHERE id=$1 AND user_id=$2`, [req.params.id, req.session.userId]);
  if (!old) throw notFound('자료를 찾을 수 없어요.');
  const b = parse(fields.omit({ kind: true }), { ...old, ...req.body });
  res.json(await one(
    `UPDATE materials SET title=$3,subject=$4,isbn=$5,author=$6,publisher=$7,cover_url=$8,received_on=$9,status=$10,location=$11,pages_total=$12,pages_done=$13,lent_to=$14,note=$15,alt_codes=$16,page_text=$17,progress_unit=$18,target_date=$19,exam_id=$20,range_end=$21,cover_sig=$22,time_limit_minutes=$23,updated_at=now()
     WHERE id=$1 AND user_id=$2 RETURNING ${COLS}`,
    [old.id, req.session.userId, b.title, b.subject, b.isbn, b.author, b.publisher, b.cover_url, b.received_on, b.status, b.location, b.pages_total, b.pages_done, b.lent_to, b.note, b.alt_codes, b.page_text, b.progress_unit, b.target_date, await ownExam(req.session.userId, b.exam_id), b.range_end, b.cover_sig, b.time_limit_minutes],
  ));
});

/** The cover photo taken in the app: a JPEG data URL, already shrunk on the phone. */
const isId = (/** @type {unknown} */ v) => /^[0-9a-f-]{36}$/.test(String(v));

router.put('/:id/cover', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('자료를 찾을 수 없어요.');
  const { data } = parse(z.object({ data: z.string().max(700_000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/, '사진 형식이 맞지 않아요.') }), req.body);
  const bytes = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  if (bytes.length < 500 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw badRequest('사진을 읽지 못했어요.');
  const url = `/api/materials/${req.params.id}/cover?v=${Date.now()}`;
  const row = await one(`UPDATE materials SET cover_image=$3, cover_url=$4, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${COLS}`, [req.params.id, req.session.userId, bytes, url]);
  if (!row) throw notFound('자료를 찾을 수 없어요.');
  res.json(row);
});

router.get('/:id/cover', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('표지 사진이 없어요.');
  const row = await one('SELECT cover_image FROM materials WHERE id=$1 AND user_id=$2 AND cover_image IS NOT NULL', [req.params.id, req.session.userId]);
  if (!row) throw notFound('표지 사진이 없어요.');
  // The address changes with every new photo, so the browser may keep it.
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('image/jpeg').send(row.cover_image);
});


const folderFields = z.object({
  name: zTitle(120, '파일 이름'),
  subject: zText(40).default(''),
  color: z.enum(['blue', 'red', 'orange', 'yellow', 'green', 'purple', 'gray']).default('blue'),
  location: zText(80).default(''),
  note: zText(1000).default(''),
  // Existing printed labels: reusable I- pool labels and older B-/P- labels.
  reserved_code: z.string().regex(/^(?:[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}(?:-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}){2}|I-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{7}|[BP]-[A-Z0-9]{4,8})$/).nullable().default(null),
});
const folderPatchFields = folderFields.omit({ reserved_code: true }).partial();

/** Subject-specific physical L-files: a folder can contain many catalogued papers and books. */
router.get('/folders', async (req, res) => {
  await (await import('./daily.js')).settleBag(req.session.userId);
  res.json(await many(
    `SELECT f.id, f.code, f.name, f.subject, f.color, f.location, f.note, f.created_at, f.updated_at,
            count(i.material_id)::int AS item_count
       FROM material_folders f
       LEFT JOIN material_folder_items i ON i.folder_id=f.id
      WHERE f.user_id=$1
      GROUP BY f.id
      ORDER BY f.subject, f.name, f.created_at DESC`,
    [req.session.userId],
  ));
});

router.get('/folders/lookup/:code', async (req, res) => {
  const folder = await one(
    `SELECT id, code, name, subject, color, location, note
       FROM material_folders WHERE user_id=$1
         AND regexp_replace(upper(code),'[^A-Z0-9]','','g')=$2`,
    [req.session.userId, normalizedLabelCode(req.params.code)],
  );
  if (!folder) throw notFound('이 바코드에 연결된 L자파일이 없어요.');
  res.json(folder);
});

router.post('/folders', async (req, res) => {
  const b = parse(folderFields, req.body);
  const userId = req.session.userId;
  const id = uuid();
  const code = b.reserved_code || randomMaterialCode();
  const folder = await tx(async (client) => {
    const created = await one(
      `INSERT INTO material_folders(id,user_id,code,name,subject,color,location,note)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [id, userId, code, b.name, b.subject, b.color, b.location, b.note],
      client,
    );
    if (b.reserved_code) {
      if (b.reserved_code.startsWith('I-') || RANDOM_LABEL_CODE.test(b.reserved_code)) {
        // The current reusable-label pool is pre-registered in material_label_codes.
        const claimed = await one(
          `UPDATE material_label_codes SET assigned_folder_id=$3, assigned_at=now()
            WHERE user_id=$1 AND code=$2 AND assigned_material_id IS NULL AND assigned_folder_id IS NULL
            RETURNING code`,
          [userId, b.reserved_code, id],
          client,
        );
        if (!claimed) throw badRequest('이 바코드는 준비된 라벨이 아니거나 이미 다른 자료에 연결됐어요.');
      } else {
        // Older B-/P- labels may already identify a material. When the user scans one
        // from the L-file form, intentionally let that physical label identify the folder
        // too; scans resolve to the folder first, while the material record stays intact.
        const existingFolder = await one(
          `SELECT 1 FROM material_folders
            WHERE user_id=$1 AND code=$2 AND id<>$3`,
          [userId, b.reserved_code, id],
          client,
        );
        if (existingFolder) throw badRequest('이 바코드는 이미 다른 L자파일에 연결되어 있어요.');

        const existingMaterial = await one(
          `SELECT 1 FROM materials
            WHERE user_id=$1
              AND (code=$2 OR $2=ANY(COALESCE(alt_codes, ARRAY[]::text[])))
            LIMIT 1`,
          [userId, b.reserved_code],
          client,
        );
        const existingLabel = await one(
          `SELECT assigned_material_id, assigned_folder_id
             FROM material_label_codes
            WHERE user_id=$1 AND code=$2
            FOR UPDATE`,
          [userId, b.reserved_code],
          client,
        );
        if (existingLabel?.assigned_folder_id) throw badRequest('이 바코드는 이미 다른 L자파일에 연결되어 있어요.');

        // Keep an existing material-label assignment intact. Only claim legacy labels
        // that are not already attached to a material.
        if (!existingLabel?.assigned_material_id && (!existingMaterial || existingLabel)) {
          const claimed = await one(
            `INSERT INTO material_label_codes(id,user_id,code,assigned_folder_id,assigned_at)
             VALUES($1,$2,$3,$4,now())
             ON CONFLICT (user_id,code) DO UPDATE
               SET assigned_folder_id=$4, assigned_at=now()
               WHERE material_label_codes.assigned_material_id IS NULL
                 AND material_label_codes.assigned_folder_id IS NULL
             RETURNING code`,
            [uuid(), userId, b.reserved_code, id],
            client,
          );
          if (!claimed) throw badRequest('이 바코드는 이미 다른 자료나 L자파일에 연결됐어요.');
        }
      }
    }
    return created;
  });
  res.status(201).json(folder);
});

router.patch('/folders/:id', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('L자파일을 찾을 수 없어요.');
  const b = parse(folderPatchFields, req.body);
  const keys = Object.keys(b);
  if (!keys.length) throw badRequest('바꿀 내용이 없어요.');
  const allowed = new Set(['name', 'subject', 'color', 'location', 'note']);
  if (keys.some((key) => !allowed.has(key))) throw badRequest('수정할 수 없는 항목이에요.');
  const values = keys.map((key) => b[key]);
  const set = keys.map((key, index) => `${key}=$${index + 3}`).join(', ');
  const folder = await one(
    `UPDATE material_folders SET ${set}, updated_at=now()
      WHERE id=$1 AND user_id=$2 RETURNING *`,
    [req.params.id, req.session.userId, ...values],
  );
  if (!folder) throw notFound('L자파일을 찾을 수 없어요.');
  res.json(folder);
});

router.get('/folders/:id/items', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('L자파일을 찾을 수 없어요.');
  const folder = await one('SELECT id FROM material_folders WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!folder) throw notFound('L자파일을 찾을 수 없어요.');
  res.json(await many(
    `SELECT m.*, i.note AS folder_note, i.sort AS folder_sort, i.created_at AS added_at
       FROM material_folder_items i JOIN materials m ON m.id=i.material_id
      WHERE i.user_id=$1 AND i.folder_id=$2
      ORDER BY i.sort, i.created_at, m.title`,
    [req.session.userId, req.params.id],
  ));
});

router.post('/folders/:id/items', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('L자파일을 찾을 수 없어요.');
  const { material_ids, note } = parse(z.object({
    material_ids: z.array(z.string().uuid()).min(1).max(300),
    note: zText(500).default(''),
  }), req.body);
  const folder = await one('SELECT id FROM material_folders WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!folder) throw notFound('L자파일을 찾을 수 없어요.');
  if (new Set(material_ids).size !== material_ids.length) throw badRequest('같은 자료를 두 번 선택했어요.');
  const mine = await many('SELECT id FROM materials WHERE user_id=$1 AND id=ANY($2::uuid[])', [req.session.userId, material_ids]);
  if (mine.length !== material_ids.length) throw badRequest('다른 계정의 자료이거나 삭제된 자료가 포함되어 있어요.');
  await tx(async (client) => {
    for (const materialId of material_ids) {
      await exec(
        `INSERT INTO material_folder_items(user_id,folder_id,material_id,note)
         VALUES($1,$2,$3,$4)
         ON CONFLICT(folder_id,material_id) DO UPDATE SET note=EXCLUDED.note`,
        [req.session.userId, req.params.id, materialId, note],
        client,
      );
    }
  });
  res.json({ added: material_ids.length });
});

router.patch('/folders/:id/items/:materialId', async (req, res) => {
  if (!isId(req.params.id) || !isId(req.params.materialId)) throw notFound('자료를 찾을 수 없어요.');
  const b = parse(z.object({
    note: zText(500).optional(),
    sort: z.number().int().min(0).max(100000).optional(),
  }).refine((x) => Object.keys(x).length > 0, '수정할 내용이 없어요.'), req.body);
  const folder = await one('SELECT id FROM material_folders WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!folder) throw notFound('L자파일을 찾을 수 없어요.');
  const row = await one(
    `UPDATE material_folder_items i
        SET note=COALESCE($3::jsonb->>'note', i.note),
            sort=COALESCE(NULLIF($3::jsonb->>'sort', '')::int, i.sort)
      WHERE i.folder_id=$1 AND i.material_id=$2
      RETURNING i.folder_id, i.material_id, i.note, i.sort`,
    [req.params.id, req.params.materialId, JSON.stringify(b)],
  );
  if (!row) throw notFound('파일 안의 자료를 찾을 수 없어요.');
  res.json(row);
});

router.post('/folders/:id/items/:materialId/move', async (req, res) => {
  if (!isId(req.params.id) || !isId(req.params.materialId)) throw notFound('자료를 찾을 수 없어요.');
  const { target_folder_id } = parse(z.object({ target_folder_id: z.string().uuid() }), req.body);
  if (target_folder_id === req.params.id) throw badRequest('이미 이 L자파일에 들어 있는 자료예요.');
  const userId = req.session.userId;
  const result = await tx(async (client) => {
    const source = await one(
      `SELECT i.note, i.sort
         FROM material_folder_items i JOIN material_folders f ON f.id=i.folder_id
        WHERE f.user_id=$1 AND i.user_id=$1 AND i.folder_id=$2 AND i.material_id=$3
        FOR UPDATE OF i`,
      [userId, req.params.id, req.params.materialId], client,
    );
    if (!source) throw notFound('옮길 자료가 현재 파일에 없어요.');
    const target = await one('SELECT id FROM material_folders WHERE id=$1 AND user_id=$2', [target_folder_id, userId], client);
    if (!target) throw notFound('옮길 대상 L자파일을 찾을 수 없어요.');
    await exec(
      `INSERT INTO material_folder_items(user_id,folder_id,material_id,note,sort)
       VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(folder_id,material_id) DO UPDATE
         SET note=EXCLUDED.note, sort=EXCLUDED.sort`,
      [userId, target_folder_id, req.params.materialId, source.note, source.sort], client,
    );
    await exec('DELETE FROM material_folder_items WHERE user_id=$1 AND folder_id=$2 AND material_id=$3',
      [userId, req.params.id, req.params.materialId], client);
    return { moved: true, target_folder_id };
  });
  res.json(result);
});

router.post('/folders/:id/move-items', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('L자파일을 찾을 수 없어요.');
  const { target_folder_id, material_ids } = parse(z.object({
    target_folder_id: z.string().uuid(),
    material_ids: z.array(z.string().uuid()).min(1).max(300),
  }), req.body);
  if (target_folder_id === req.params.id) throw badRequest('이미 같은 L자파일이에요.');
  if (new Set(material_ids).size !== material_ids.length) throw badRequest('같은 자료를 두 번 선택했어요.');
  const userId = req.session.userId;
  const result = await tx(async (client) => {
    const source = await one('SELECT id FROM material_folders WHERE id=$1 AND user_id=$2', [req.params.id, userId], client);
    if (!source) throw notFound('현재 L자파일을 찾을 수 없어요.');
    const target = await one('SELECT id FROM material_folders WHERE id=$1 AND user_id=$2', [target_folder_id, userId], client);
    if (!target) throw notFound('옮길 대상 L자파일을 찾을 수 없어요.');
    const rows = await many(
      'SELECT material_id FROM material_folder_items WHERE user_id=$1 AND folder_id=$2 AND material_id=ANY($3::uuid[]) FOR UPDATE',
      [userId, req.params.id, material_ids], client,
    );
    if (rows.length !== material_ids.length) throw notFound('현재 파일에 없는 자료가 선택되어 있어요.');
    await exec(
      `INSERT INTO material_folder_items(user_id,folder_id,material_id,note,sort)
       SELECT user_id,$3,material_id,note,sort FROM material_folder_items
        WHERE user_id=$1 AND folder_id=$2 AND material_id=ANY($4::uuid[])
       ON CONFLICT(folder_id,material_id) DO UPDATE
         SET note=EXCLUDED.note, sort=EXCLUDED.sort`,
      [userId, req.params.id, target_folder_id, material_ids], client,
    );
    await exec('DELETE FROM material_folder_items WHERE user_id=$1 AND folder_id=$2 AND material_id=ANY($3::uuid[])',
      [userId, req.params.id, material_ids], client);
    return { moved: material_ids.length, target_folder_id };
  });
  res.json(result);
});

router.delete('/folders/:id/items/:materialId', async (req, res) => {
  if (!isId(req.params.id) || !isId(req.params.materialId)) throw notFound('자료를 찾을 수 없어요.');
  const deleted = await exec(
    `DELETE FROM material_folder_items i USING material_folders f
      WHERE i.folder_id=f.id AND f.user_id=$1 AND i.folder_id=$2 AND i.material_id=$3`,
    [req.session.userId, req.params.id, req.params.materialId],
  );
  if (!deleted) throw notFound('파일 안의 자료를 찾을 수 없어요.');
  res.json({ ok: true });
});

router.delete('/folders/:id', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('L자파일을 찾을 수 없어요.');
  if (!(await exec('DELETE FROM material_folders WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('L자파일을 찾을 수 없어요.');
  res.json({ ok: true });
});

/** Loan history is separate from the catalog record; returning never deletes the material. */
router.get('/:id/loans', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('자료를 찾을 수 없어요.');
  const material = await one('SELECT id FROM materials WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!material) throw notFound('자료를 찾을 수 없어요.');
  res.json(await many(
    `SELECT id, borrower, lent_at, due_at::text AS due_at, returned_at, note
       FROM material_loans WHERE user_id=$1 AND material_id=$2
      ORDER BY lent_at DESC LIMIT 100`,
    [req.session.userId, req.params.id],
  ));
});

router.post('/:id/loans', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('자료를 찾을 수 없어요.');
  const b = parse(z.object({
    borrower: zTitle(80, '빌려 간 사람'),
    due_at: z.union([z.literal(''), z.null(), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).transform((v) => v || null).default(null),
    note: zText(500).default(''),
  }), req.body);
  const userId = req.session.userId;
  const loan = await tx(async (client) => {
    const material = await one('SELECT id FROM materials WHERE id=$1 AND user_id=$2 FOR UPDATE', [req.params.id, userId], client);
    if (!material) throw notFound('자료를 찾을 수 없어요.');
    const active = await one('SELECT id FROM material_loans WHERE user_id=$1 AND material_id=$2 AND returned_at IS NULL FOR UPDATE', [userId, req.params.id], client);
    if (active) throw badRequest('아직 반납되지 않은 대여 기록이 있어요. 먼저 반납 처리해 주세요.');
    const created = await one(
      `INSERT INTO material_loans(id,user_id,material_id,borrower,due_at,note)
       VALUES($1,$2,$3,$4,$5,$6)
       RETURNING id, borrower, lent_at, due_at::text AS due_at, returned_at, note`,
      [uuid(), userId, req.params.id, b.borrower, b.due_at, b.note], client,
    );
    await exec('UPDATE materials SET lent_to=$3, updated_at=now() WHERE id=$1 AND user_id=$2',
      [req.params.id, userId, b.borrower], client);
    return created;
  });
  res.status(201).json(loan);
});

router.post('/:id/loans/legacy-return', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('자료를 찾을 수 없어요.');
  const userId = req.session.userId;
  const returned = await tx(async (client) => {
    const material = await one(
      'SELECT id, lent_to, updated_at FROM materials WHERE id=$1 AND user_id=$2 FOR UPDATE',
      [req.params.id, userId], client,
    );
    if (!material) throw notFound('자료를 찾을 수 없어요.');
    if (!material.lent_to) throw badRequest('이전 버전의 대여 정보가 없어요.');
    const row = await one(
      `INSERT INTO material_loans(id,user_id,material_id,borrower,lent_at,returned_at,note)
       VALUES($1,$2,$3,$4,$5,now(),'이전 버전에서 저장된 대여 정보를 반납 완료 기록으로 변환')
       RETURNING id, borrower, lent_at, due_at::text AS due_at, returned_at, note`,
      [uuid(), userId, req.params.id, material.lent_to, material.updated_at], client,
    );
    await exec("UPDATE materials SET lent_to='', updated_at=now() WHERE id=$1 AND user_id=$2",
      [req.params.id, userId], client);
    return row;
  });
  res.json(returned);
});

router.post('/:id/loans/return', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('자료를 찾을 수 없어요.');
  const userId = req.session.userId;
  const returned = await tx(async (client) => {
    const material = await one('SELECT id FROM materials WHERE id=$1 AND user_id=$2 FOR UPDATE', [req.params.id, userId], client);
    if (!material) throw notFound('자료를 찾을 수 없어요.');
    const loan = await one(
      `UPDATE material_loans SET returned_at=now()
        WHERE user_id=$1 AND material_id=$2 AND returned_at IS NULL
        RETURNING id, borrower, lent_at, due_at::text AS due_at, returned_at, note`,
      [userId, req.params.id], client,
    );
    if (!loan) throw badRequest('반납 처리할 대여 기록이 없어요.');
    await exec('UPDATE materials SET lent_to=\'\', updated_at=now() WHERE id=$1 AND user_id=$2',
      [req.params.id, userId], client);
    return loan;
  });
  res.json(returned);
});

router.delete('/:id', async (req, res) => {
  if (!(await exec('DELETE FROM materials WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('자료를 찾을 수 없어요.');
  res.json({ ok: true });
});

export default router;
