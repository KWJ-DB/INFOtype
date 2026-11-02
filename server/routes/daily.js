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
  const rows = await many('SELECT id, title, subject, academy, weekdays, date::text AS date, packed_date::text AS packed_date, material_id, folder_id FROM supplies WHERE user_id=$1 ORDER BY created_at', [userId]);
  const blocks = ((await busyForRange(userId, day, day).catch(() => null))?.days[0]?.blocks ?? []).filter((b) => !b.cancelled);
  const lessons = blocks.filter((b) => b.kind === 'lesson').map((b) => String(b.title));
  // 학원 and other weekly events (recurring), by name.
  const norm = (/** @type {string} */ t) => String(t || '').replace(/\s+/g, '').toLowerCase();
  const weekly = blocks.filter((b) => b.kind === 'recurring' || b.kind === 'external').map((b) => norm(String(b.title)));
  return rows
    .filter((r) => (r.date ? r.date === day
      : (r.weekdays?.length && r.weekdays.includes(weekdayOf(day))) || (r.subject && lessons.some((l) => sameSubject(l, r.subject))) || (r.academy && weekly.some((t) => t.includes(norm(r.academy))))))
    .map((r) => ({ id: r.id, title: r.title, subject: r.subject, academy: r.academy, weekdays: r.weekdays, packed: r.packed_date === day, material_id: r.material_id, folder_id: r.folder_id }));
}

router.get('/supplies', async (req, res) => {
  const userId = req.session.userId;
  const today = await todayOf(userId);
  const day = nextSchoolDay(today);
  const all = await many('SELECT id, title, subject, academy, weekdays, date::text AS date, material_id, folder_id FROM supplies WHERE user_id=$1 ORDER BY created_at DESC', [userId]);
  res.json({ day, next: await suppliesFor(userId, day), all });
});

router.post('/supplies', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ title: zText(80).default(''), subject: zText(30).default(''), academy: zText(40).default(''), weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]), date: zDate.nullable().optional(), material_id: z.string().uuid().nullable().optional(), folder_id: z.string().uuid().nullable().optional() }), req.body);
  if (!b.subject && !b.academy && !b.date && !b.weekdays.length) throw badRequest('과목·학원·요일 중 하나를 고르거나 날짜를 정해 주세요.');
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
  const row = await one('INSERT INTO supplies(id,user_id,title,subject,academy,weekdays,date,material_id,folder_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, title, subject, academy, weekdays, date::text AS date, material_id, folder_id', [uuid(), userId, title, b.subject, b.academy, [...new Set(b.weekdays)], b.date || null, materialId, folderId]);
  res.status(201).json(row);
});

router.post('/supplies/:id/pack', async (req, res) => {
  const b = parse(z.object({ day: zDate, packed: z.boolean() }), req.body);
  const s = await one('SELECT material_id, folder_id FROM supplies WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!s) throw notFound('준비물을 찾을 수 없어요.');
  if (b.packed && (s.material_id || s.folder_id)) throw badRequest('라벨 QR을 폰 카메라로 찍으면 챙겨져요.');
  await exec('UPDATE supplies SET packed_date=$1 WHERE id=$2 AND user_id=$3', [b.packed ? b.day : null, req.params.id, req.session.userId]);
  res.json({ ok: true });
});

const codeOf = (/** @type {string} */ raw) => {
  let code = String(raw || '').trim();
  if (/^https?:\/\//i.test(code)) { try { code = new URL(code).searchParams.get('c') || code; } catch { /* keep */ } }
  return code.trim();
};

/**
 * The 준비물 a scanned label stands for: a supply linked to that material (or L-file) that is due on the next
 * school day and not packed yet. Null when the label is not a supply, so the scan goes on as usual.
 */
export async function supplyForCode(/** @type {string} */ userId, /** @type {string} */ raw) {
  const code = codeOf(raw);
  if (!code) return null;
  const day = nextSchoolDay(await todayOf(userId));
  const due = (await suppliesFor(userId, day)).filter((x) => !x.packed && (x.material_id || x.folder_id));
  if (!due.length) return null;
  const m = await one('SELECT id FROM materials WHERE user_id=$1 AND (upper(code)=upper($2) OR $2 = ANY(alt_codes))', [userId, code]);
  const f = await one('SELECT id FROM material_folders WHERE user_id=$1 AND upper(code)=upper($2)', [userId, code]);
  const hit = due.find((x) => (m && x.material_id === m.id) || (f && x.folder_id === f.id));
  if (!hit) return null;
  const where = hit.folder_id
    ? await one('SELECT location FROM material_folders WHERE id=$1 AND user_id=$2', [hit.folder_id, userId])
    : await one('SELECT location FROM materials WHERE id=$1 AND user_id=$2', [hit.material_id, userId]);
  return { id: hit.id, title: hit.title, subject: hit.subject, day, kind: hit.folder_id ? 'folder' : 'material', location: String(where?.location || '') };
}

/** Pack a linked supply: mark it packed for that day and move its material (or L-file) to '가방'. */
export async function packSupply(/** @type {string} */ userId, /** @type {string} */ id, /** @type {string} */ day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw badRequest('날짜가 올바르지 않아요.');
  const s = await one('SELECT id, material_id, folder_id FROM supplies WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!s) throw notFound('준비물을 찾을 수 없어요.');
  if (s.material_id) await exec("UPDATE materials SET location='가방', updated_at=now() WHERE id=$1 AND user_id=$2", [s.material_id, userId]);
  if (s.folder_id) await exec("UPDATE material_folders SET location='가방', updated_at=now() WHERE id=$1 AND user_id=$2", [s.folder_id, userId]);
  await exec('UPDATE supplies SET packed_date=$1 WHERE id=$2 AND user_id=$3', [day, s.id, userId]);
  return { ok: true, location: '가방' };
}

/** 준비물 page: checked → camera → this label. It must be the label of that 준비물's material or L-file. */
router.post('/supplies/:id/pack-scan', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ day: zDate, code: z.string().trim().min(1).max(400) }), req.body);
  const code = codeOf(b.code);
  const s = await one('SELECT id, material_id, folder_id FROM supplies WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  if (!s) throw notFound('준비물을 찾을 수 없어요.');
  if (!s.material_id && !s.folder_id) throw badRequest('자료함에 연결된 준비물이 아니에요.');
  const ok = s.material_id
    ? await one('SELECT 1 FROM materials WHERE id=$1 AND user_id=$2 AND (upper(code)=upper($3) OR $3 = ANY(alt_codes))', [s.material_id, userId, code])
    : await one('SELECT 1 FROM material_folders WHERE id=$1 AND user_id=$2 AND upper(code)=upper($3)', [s.folder_id, userId, code]);
  if (!ok) throw badRequest(s.material_id ? '이 준비물의 라벨이 아니에요. 다른 라벨을 찍었어요.' : '이 L자파일의 라벨이 아니에요. 다른 라벨을 찍었어요.');
  res.json(await packSupply(userId, s.id, b.day));
});

router.get('/supplies/for-code/:code', async (req, res) => { res.json(await supplyForCode(req.session.userId, req.params.code)); });
router.post('/supplies/:id/pack-code', async (req, res) => {
  const b = parse(z.object({ day: zDate }), req.body);
  res.json(await packSupply(req.session.userId, req.params.id, b.day));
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
