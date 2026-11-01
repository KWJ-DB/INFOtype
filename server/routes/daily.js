// @ts-check
import { Router } from 'express';
import { exec, many, one } from '../db/pool.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { sameSubject } from '../lib/classify.js';
import { uuid } from '../lib/crypto.js';
import { addDays, todayKST, weekdayOf } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zDate, zText, zTitle } from '../lib/validate.js';
import { withDefaults } from './me.js';
import { busyForRange } from './schedule.js';

const router = Router();
const todayOf = async (/** @type {string} */ userId) => todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);

/* 준비물 ------------------------------------------------------------------------ */

/** The next day with classes: tomorrow, or Monday from Friday and the weekend. */
export function nextSchoolDay(/** @type {string} */ today) {
  const wd = weekdayOf(today);
  return addDays(today, wd === 5 ? 3 : wd === 6 ? 2 : 1);
}

/** What to bring on `day`: items for a subject that has class that day, plus items set for that date. */
export async function suppliesFor(/** @type {string} */ userId, /** @type {string} */ day) {
  const rows = await many('SELECT id, title, subject, date::text AS date, packed_date::text AS packed_date, material_id, folder_id FROM supplies WHERE user_id=$1 ORDER BY created_at', [userId]);
  const lessons = ((await busyForRange(userId, day, day).catch(() => null))?.days[0]?.blocks ?? []).filter((b) => b.kind === 'lesson' && !b.cancelled).map((b) => String(b.title));
  return rows
    .filter((r) => (r.date ? r.date === day : r.subject && lessons.some((l) => sameSubject(l, r.subject))))
    .map((r) => ({ id: r.id, title: r.title, subject: r.subject, packed: r.packed_date === day, material_id: r.material_id, folder_id: r.folder_id }));
}

router.get('/supplies', async (req, res) => {
  const userId = req.session.userId;
  const today = await todayOf(userId);
  const day = nextSchoolDay(today);
  const all = await many('SELECT id, title, subject, date::text AS date, material_id, folder_id FROM supplies WHERE user_id=$1 ORDER BY created_at DESC', [userId]);
  res.json({ day, next: await suppliesFor(userId, day), all });
});

router.post('/supplies', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ title: zText(80).default(''), subject: zText(30).default(''), date: zDate.nullable().optional(), material_id: z.string().uuid().nullable().optional(), folder_id: z.string().uuid().nullable().optional() }), req.body);
  if (!b.subject && !b.date) throw badRequest('과목을 고르거나 날짜를 정해 주세요.');
  let title = b.title.trim();
  let materialId = null;
  let folderId = null;
  if (b.material_id) {
    const m = await one('SELECT id, title FROM materials WHERE id=$1 AND user_id=$2', [b.material_id, userId]);
    if (!m) throw notFound('자료함에서 자료를 찾을 수 없어요.');
    materialId = m.id; title = title || m.title;
  } else if (b.folder_id) {
    const f = await one('SELECT id, name FROM material_folders WHERE id=$1 AND user_id=$2', [b.folder_id, userId]);
    if (!f) throw notFound('L자파일을 찾을 수 없어요.');
    folderId = f.id; title = title || f.name;
  }
  if (!title) throw badRequest('준비물 이름을 적어 주세요.');
  const row = await one('INSERT INTO supplies(id,user_id,title,subject,date,material_id,folder_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id, title, subject, date::text AS date, material_id, folder_id', [uuid(), userId, title, b.subject, b.date || null, materialId, folderId]);
  res.status(201).json(row);
});

router.post('/supplies/:id/pack', async (req, res) => {
  const b = parse(z.object({ day: zDate, packed: z.boolean() }), req.body);
  const s = await one('SELECT material_id, folder_id FROM supplies WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!s) throw notFound('준비물을 찾을 수 없어요.');
  if (b.packed && (s.material_id || s.folder_id)) throw badRequest('자료함 자료는 QR을 찍어서 챙겨 주세요.');
  await exec('UPDATE supplies SET packed_date=$1 WHERE id=$2 AND user_id=$3', [b.packed ? b.day : null, req.params.id, req.session.userId]);
  res.json({ ok: true });
});

/** QR/바코드를 찍어 챙김: 맞는 라벨이면 챙긴 것으로 표시하고 그 자료(또는 L자파일)의 위치를 '가방'으로 바꾼다. */
router.post('/supplies/:id/pack-scan', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ day: zDate, code: z.string().trim().min(1).max(400) }), req.body);
  let code = b.code;
  if (/^https?:\/\//i.test(code)) { try { code = new URL(code).searchParams.get('c') || code; } catch { /* keep */ } }
  code = code.trim();
  const s = await one('SELECT id, material_id, folder_id FROM supplies WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  if (!s) throw notFound('준비물을 찾을 수 없어요.');
  if (!s.material_id && !s.folder_id) throw badRequest('자료함에 연결된 준비물이 아니에요.');
  let place = '';
  if (s.material_id) {
    const m = await one('SELECT id, code, alt_codes FROM materials WHERE id=$1 AND user_id=$2', [s.material_id, userId]);
    if (!m || !(m.code.toUpperCase() === code.toUpperCase() || (m.alt_codes || []).includes(code))) throw badRequest('이 준비물의 라벨이 아니에요. 다른 라벨을 찍었어요.');
    await exec("UPDATE materials SET location='가방', updated_at=now() WHERE id=$1 AND user_id=$2", [m.id, userId]);
    place = 'material';
  } else {
    const f = await one('SELECT id, code FROM material_folders WHERE id=$1 AND user_id=$2', [s.folder_id, userId]);
    if (!f || f.code.toUpperCase() !== code.toUpperCase()) throw badRequest('이 L자파일의 라벨이 아니에요. 다른 라벨을 찍었어요.');
    await exec("UPDATE material_folders SET location='가방', updated_at=now() WHERE id=$1 AND user_id=$2", [f.id, userId]);
    place = 'folder';
  }
  await exec('UPDATE supplies SET packed_date=$1 WHERE id=$2 AND user_id=$3', [b.day, s.id, userId]);
  res.json({ ok: true, place, location: '가방' });
});

router.delete('/supplies/:id', async (req, res) => {
  if (!(await exec('DELETE FROM supplies WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('준비물을 찾을 수 없어요.');
  res.json({ ok: true });
});

/* 습관 -------------------------------------------------------------------------- */

/** Days in a row up to today; a day still open today does not break the streak yet. */
export function streakOf(/** @type {Set<string>} */ done, /** @type {string} */ today) {
  let day = done.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (done.has(day)) {
    n++;
    day = addDays(day, -1);
  }
  return n;
}

router.get('/habits', async (req, res) => {
  const userId = req.session.userId;
  const today = await todayOf(userId);
  const habits = await many('SELECT id, title FROM habits WHERE user_id=$1 ORDER BY created_at', [userId]);
  const logs = await many('SELECT habit_id, date::text AS date FROM habit_logs WHERE habit_id IN (SELECT id FROM habits WHERE user_id=$1) AND date >= $2', [userId, addDays(today, -400)]);
  const byHabit = new Map();
  for (const l of logs) (byHabit.get(l.habit_id) ?? byHabit.set(l.habit_id, new Set()).get(l.habit_id)).add(l.date);
  res.json({
    today,
    habits: habits.map((h) => {
      const done = byHabit.get(h.id) ?? new Set();
      return { id: h.id, title: h.title, doneToday: done.has(today), streak: streakOf(done, today), total: done.size, week: Array.from({ length: 7 }, (_, i) => done.has(addDays(today, i - 6))) };
    }),
  });
});

router.post('/habits', async (req, res) => {
  const b = parse(z.object({ title: zTitle(40, '습관') }), req.body);
  const n = Number((await one('SELECT count(*)::int AS c FROM habits WHERE user_id=$1', [req.session.userId]))?.c || 0);
  if (n >= 20) throw badRequest('습관은 20개까지 만들 수 있어요.');
  res.status(201).json(await one('INSERT INTO habits(id,user_id,title) VALUES($1,$2,$3) RETURNING id, title', [uuid(), req.session.userId, b.title]));
});

router.post('/habits/:id/toggle', async (req, res) => {
  const b = parse(z.object({ done: z.boolean() }), req.body);
  const userId = req.session.userId;
  if (!(await one('SELECT 1 FROM habits WHERE id=$1 AND user_id=$2', [req.params.id, userId]))) throw notFound('습관을 찾을 수 없어요.');
  const today = await todayOf(userId);
  if (b.done) await exec('INSERT INTO habit_logs(habit_id,date) VALUES($1,$2) ON CONFLICT DO NOTHING', [req.params.id, today]);
  else await exec('DELETE FROM habit_logs WHERE habit_id=$1 AND date=$2', [req.params.id, today]);
  res.json({ ok: true });
});

router.delete('/habits/:id', async (req, res) => {
  if (!(await exec('DELETE FROM habits WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('습관을 찾을 수 없어요.');
  res.json({ ok: true });
});

export default router;
