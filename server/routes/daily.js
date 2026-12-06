// @ts-check
import { Router } from 'express';
import { exec, many, one } from '../db/pool.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { sameSubject } from '../lib/classify.js';
import { uuid } from '../lib/crypto.js';
import { addDays, kstTime, toMinutes, todayKST, weekdayOf } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zDate, zText, zTitle } from '../lib/validate.js';
import { withDefaults } from './me.js';
import { busyForRange } from './schedule.js';

const router = Router();
const todayOf = async (/** @type {string} */ userId) => todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);

/* 준비물 ------------------------------------------------------------------------ */

/** The next calendar day. Weekends are not skipped: Friday → Saturday, Saturday → Sunday. */
export function nextSchoolDay(/** @type {string} */ today) {
  return addDays(today, 1);
}

const LINK_COLS = `l.id, l.supply_id, l.material_id, l.folder_id, l.packed_date::text AS packed_date, l.sort,
  coalesce(m.title, f.name) AS name, coalesce(m.code, f.code) AS code, coalesce(m.location, f.location) AS location, m.cover_url, m.subject`;
/**
 * 하루가 끝나면(밤 10시) 가방에 있던 자료는 '독서실 사물함'으로 돌아간다. 10시 넘어 내일 것으로 미리 챙긴 건 가방에 남는다.
 * Runs lazily when 준비물 or 자료함 is opened, so no scheduler is needed.
 */
export const BAG = '가방';
export const LOCKER = '독서실 사물함';
export async function settleBag(/** @type {string} */ userId) {
  // The latest 10 pm that has passed: today's after 22:00, otherwise yesterday's.
  const cutoff = toMinutes(kstTime()) >= 22 * 60 ? todayKST() : addDays(todayKST(), -1);
  const sql = (/** @type {string} */ table) => `UPDATE ${table} SET location=$3, updated_at=now()
    WHERE user_id=$1 AND location=$4 AND updated_at < (($2::date)::timestamp + interval '22 hours') AT TIME ZONE 'Asia/Seoul'
      AND NOT EXISTS (SELECT 1 FROM supply_links l WHERE l.user_id=$1 AND l.${table === 'materials' ? 'material_id' : 'folder_id'}=${table}.id AND l.packed_date > $2::date)`;
  await exec(sql('materials'), [userId, cutoff, LOCKER, BAG]).catch(() => 0);
  await exec(sql('material_folders'), [userId, cutoff, LOCKER, BAG]).catch(() => 0);
}

/** The 자료 (materials or L-files) each 준비물 holds, with whether each was packed for `day`. */
async function linksOf(/** @type {string} */ userId, /** @type {string[]} */ ids, /** @type {string} */ day) {
  if (!ids.length) return new Map();
  const rows = await many(`SELECT ${LINK_COLS} FROM supply_links l LEFT JOIN materials m ON m.id=l.material_id LEFT JOIN material_folders f ON f.id=l.folder_id
    WHERE l.user_id=$1 AND l.supply_id = ANY($2::uuid[]) ORDER BY l.sort, l.id`, [userId, ids]);
  /** @type {Map<string, any[]>} */
  const map = new Map();
  for (const r of rows) {
    if (!r.name) continue; // the material was deleted
    const list = map.get(r.supply_id) ?? [];
    list.push({ id: r.id, kind: r.folder_id ? 'folder' : 'material', name: r.name, code: r.code, location: r.location || '', cover: r.cover_url || '', subject: r.subject || '', packed: r.packed_date === day });
    map.set(r.supply_id, list);
  }
  return map;
}

/** What to bring on `day`: items for a subject/학원/weekday that has it that day, plus items set for that date. */
/**
 * `laterToday` (minutes since midnight): today's list — only what is still ahead today: 학원 and other events that
 * have not ended yet, weekday and dated items. Subjects are left out (those were for this morning).
 */
export async function suppliesFor(/** @type {string} */ userId, /** @type {string} */ day, /** @type {number | null} */ laterToday = null) {
  const rows = await many('SELECT id, title, subject, academy, weekdays, date::text AS date, packed_date::text AS packed_date, skip_date::text AS skip_date FROM supplies WHERE user_id=$1 ORDER BY created_at', [userId]);
  const blocks = ((await busyForRange(userId, day, day).catch(() => null))?.days[0]?.blocks ?? []).filter((b) => !b.cancelled);
  const lessons = blocks.filter((b) => b.kind === 'lesson').map((b) => String(b.title));
  // 학원 and other weekly events (recurring), by name.
  const norm = (/** @type {string} */ t) => String(t || '').replace(/\s+/g, '').toLowerCase();
  // 학원 and other events (weekly, this week's changes, calendar), by name; later today only those not over yet.
  const weekly = blocks
    .filter((b) => !['lesson', 'meal', 'lunch', 'task', 'session'].includes(b.kind))
    .filter((b) => laterToday == null || b.end == null || Number(b.end) > laterToday)
    .map((b) => norm(String(b.title)));
  const due = rows.filter((r) => (r.date ? r.date === day
    : (r.weekdays?.length && r.weekdays.includes(weekdayOf(day)))
      || (laterToday == null && r.subject && lessons.some((l) => sameSubject(l, r.subject)))
      || (r.academy && weekly.some((t) => t.includes(norm(r.academy)) || norm(r.academy).includes(t)))));
  const links = await linksOf(userId, due.map((r) => r.id), day);
  return due.map((r) => {
    const items = links.get(r.id) ?? [];
    const skipped = r.skip_date === day;
    return { id: r.id, title: r.title, subject: r.subject, academy: r.academy, weekdays: r.weekdays, items, skipped, packed: skipped || (items.length ? items.every((x) => x.packed) : r.packed_date === day) };
  });
}

router.get('/supplies', async (req, res) => {
  const userId = req.session.userId;
  const today = await todayOf(userId);
  const day = nextSchoolDay(today);
  const all = await many('SELECT id, title, subject, academy, weekdays, date::text AS date FROM supplies WHERE user_id=$1 ORDER BY created_at DESC', [userId]);
  const links = await linksOf(userId, all.map((r) => r.id), day);
  const now = toMinutes(kstTime());
  // 오늘 이따 쓸 것은 밤 10시 전까지만 (그 뒤엔 다음 등교일 것만).
  const todayList = day === today || now >= 22 * 60 ? [] : await suppliesFor(userId, today, now);
  const next = await suppliesFor(userId, day);
  // split for the night before: 학교 (taken out tonight, school comes straight from home), 학원 (taken out tonight
  // when there is no going into the 독서실 between school and the class: inside a 교시 nobody goes in or out, only in
  // the breaks, 10:00–10:20 and 16:00–16:20 coming in), and what tomorrow's study at the 독서실 uses (stays there)
  const settings = withDefaults(userSettings(await getUser(userId)));
  const blocks = ((await busyForRange(userId, day, day).catch(() => null))?.days[0]?.blocks ?? []).filter((/** @type {any} */ b) => !b.cancelled);
  const schoolEnd = Math.max(0, ...blocks.filter((/** @type {any} */ b) => b.kind === 'lesson' && b.end != null).map((/** @type {any} */ b) => Number(b.end)));
  const { entryRules } = await import('../lib/entry.js');
  const { travelNow } = await import('../lib/route.js');
  // school → 독서실 by the map (15 until it is known), plus 10 for 종례 and getting out of school: after a full day it is
  // past 15:00 before the 독서실 is reached
  const fromSchool = (travelNow(String(settings.schoolName || '')) ?? 15) + 10;
  const rules = entryRules(settings);
  const times = rules.times;
  const canGoIn = (/** @type {number} */ from, /** @type {number} */ to) => { for (let t = from; t <= to; t += 1) if (rules.canEnter(t)) return true; return false; };
  const norm = (/** @type {string} */ t) => String(t || '').replace(/\s+/g, '').toLowerCase();
  const grouped = next.map((it) => {
    if (it.academy) {
      const cls = blocks.filter((/** @type {any} */ b) => b.kind !== 'lesson' && b.start != null && (norm(b.title).includes(norm(it.academy)) || norm(it.academy).includes(norm(b.title)))).sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start)[0];
      const way = cls ? travelNow(String(cls.location || cls.title)) : null;
      const leave = cls ? Number(cls.start) - (way != null ? way + 5 : 15) : null;
      const takeOut = leave != null && schoolEnd > 0 && leave > schoolEnd ? !canGoIn(schoolEnd + fromSchool, leave) : leave != null && schoolEnd > 0;
      return { ...it, group: 'academy', takeOut, at: cls ? `${String(Math.floor(cls.start / 60)).padStart(2, '0')}:${String(cls.start % 60).padStart(2, '0')}` : null };
    }
    if (it.subject) return { ...it, group: 'school', takeOut: true };
    return { ...it, group: 'other', takeOut: true };
  });
  // after school the 독서실 can be gone into only at a break (or 10:00–10:20, 16:00–16:20): the study planned before that
  // (in the 라운지 or 스퀘어) needs its books taken out tonight
  const firstIn = schoolEnd > 0 && times.length ? rules.firstEnter(schoolEnd + fromSchool) : null;
  const hm = (/** @type {number} */ m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const square = firstIn != null && firstIn > schoolEnd + fromSchool ? await many(`SELECT DISTINCT ON (m.id) m.id, m.title, t.start_time FROM tasks t JOIN materials m ON m.id = ANY(COALESCE(NULLIF(t.material_ids, '{}'), ARRAY[t.material_id]))
    WHERE t.user_id=$1 AND t.due_date=$2::date AND NOT t.completed AND NOT t.dropped AND t.start_time IS NOT NULL AND t.start_time::time >= $3::time AND t.start_time::time < $4::time
    ORDER BY m.id, t.start_time`, [userId, day, hm(schoolEnd), hm(firstIn)]).catch(() => []) : [];
  const studyPrep = await many(`WITH latest AS (
      SELECT DISTINCT ON (entity_id) entity_id, payload
      FROM planning_events_v2
      WHERE user_id=$1 AND entity_type='task' AND event_type='auto_assigned'
        AND payload->>'date'=$2
      ORDER BY entity_id, created_at DESC
    )
    SELECT DISTINCT ON (m.id) m.id, m.title, t.title AS task_title,
      m.subject AS subject, t.start_time, latest.payload->>'location' AS location
    FROM tasks t JOIN latest ON latest.entity_id=t.id
    LEFT JOIN LATERAL unnest(COALESCE(NULLIF(t.material_ids, '{}'), ARRAY[t.material_id])) AS linked(material_id) ON true
    LEFT JOIN materials m ON m.id=linked.material_id
    WHERE t.user_id=$1 AND t.due_date=$2::date AND NOT t.completed AND NOT t.dropped
      AND linked.material_id IS NOT NULL AND m.id IS NOT NULL
      AND latest.payload->>'location' IN ('lounge','green_square')
    ORDER BY m.id, t.start_time`, [userId, day]).catch(() => []);
  res.json({ day, next: grouped, square: square.map((r) => ({ id: r.id, title: r.title })), studyPrep: studyPrep.map((r) => ({
    id: r.id, title: r.title, taskTitle: r.task_title, subject: r.subject, time: r.start_time,
    location: r.location === 'lounge' ? '라운지' : '그린스퀘어'
  })), today: { day: today, items: todayList }, all: all.map((r) => ({ ...r, items: links.get(r.id) ?? [] })) });
});

router.post('/supplies', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({
    title: zText(80).default(''), subject: zText(30).default(''), academy: zText(40).default(''),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]), date: zDate.nullable().optional(),
    // 'm:<uuid>' (자료) or 'f:<uuid>' (L자파일)
    links: z.array(z.string().regex(/^[mf]:[0-9a-f-]{36}$/i)).max(30).default([]),
    material_id: z.string().uuid().nullable().optional(), folder_id: z.string().uuid().nullable().optional(),
  }), req.body);
  if (!b.subject && !b.academy && !b.date && !b.weekdays.length) throw badRequest('과목·학원·요일 중 하나를 고르거나 날짜를 정해 주세요.');
  const wanted = [...new Set([...b.links, ...(b.material_id ? ['m:' + b.material_id] : []), ...(b.folder_id ? ['f:' + b.folder_id] : [])])];
  /** @type {{ material_id: string | null, folder_id: string | null, name: string }[]} */
  const resolved = [];
  for (const k of wanted) {
    const id = k.slice(2);
    const row = k.startsWith('m:')
      ? await one('SELECT id, title AS name FROM materials WHERE id=$1 AND user_id=$2', [id, userId])
      : await one('SELECT id, name FROM material_folders WHERE id=$1 AND user_id=$2', [id, userId]);
    if (!row) throw notFound('자료함에서 자료를 찾을 수 없어요.');
    resolved.push({ material_id: k.startsWith('m:') ? row.id : null, folder_id: k.startsWith('f:') ? row.id : null, name: row.name });
  }
  const title = b.title.trim() || (resolved.length ? resolved[0].name + (resolved.length > 1 ? ` 외 ${resolved.length - 1}개` : '') : '');
  if (!title) throw badRequest('준비물 이름을 적어 주세요.');
  const row = await one('INSERT INTO supplies(id,user_id,title,subject,academy,weekdays,date) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id, title, subject, academy, weekdays, date::text AS date',
    [uuid(), userId, title, b.subject, b.academy, [...new Set(b.weekdays)], b.date || null]);
  if (!row) throw badRequest('준비물을 저장하지 못했어요.');
  const supplyId = row.id;
  let i = 0;
  for (const r of resolved) await exec('INSERT INTO supply_links(id,user_id,supply_id,material_id,folder_id,sort) VALUES($1,$2,$3,$4,$5,$6)', [uuid(), userId, supplyId, r.material_id, r.folder_id, i++]);
  res.status(201).json(row);
});

/** Plain 준비물: tick or untick. With 자료 in it, ticking happens by scanning; unticking clears every 자료. */
router.post('/supplies/:id/pack', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ day: zDate, packed: z.boolean() }), req.body);
  const s = await one('SELECT id FROM supplies WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  if (!s) throw notFound('준비물을 찾을 수 없어요.');
  const has = await one('SELECT 1 FROM supply_links WHERE supply_id=$1 LIMIT 1', [s.id]);
  if (b.packed && has) throw badRequest('자료 라벨을 하나씩 찍으면 챙겨져요.');
  if (!b.packed) await exec('UPDATE supply_links SET packed_date=NULL WHERE supply_id=$1 AND user_id=$2', [s.id, userId]);
  await exec('UPDATE supplies SET packed_date=$1 WHERE id=$2 AND user_id=$3', [b.packed ? b.day : null, s.id, userId]);
  res.json({ ok: true });
});

/** 안 챙겨요: not needed this time (marked for that day only); sent again with false to undo. */
router.post('/supplies/:id/skip', async (req, res) => {
  const b = parse(z.object({ day: zDate, skip: z.boolean().default(true) }), req.body);
  const row = await one('UPDATE supplies SET skip_date=$3 WHERE id=$1 AND user_id=$2 RETURNING id', [req.params.id, req.session.userId, b.skip ? b.day : null]);
  if (!row) throw notFound('준비물을 찾을 수 없어요.');
  res.json({ ok: true });
});

const codeOf = (/** @type {string} */ raw) => {
  let code = String(raw || '').trim();
  if (/^https?:\/\//i.test(code)) { try { code = new URL(code).searchParams.get('c') || code; } catch { /* keep */ } }
  return code.trim();
};

/** The not-yet-packed 자료 link a scanned label stands for, among the given supplies (or all due ones). */
async function linkForCode(/** @type {string} */ userId, /** @type {string} */ code, /** @type {string} */ day, /** @type {string | null} */ supplyId) {
  return one(`SELECT l.id, l.supply_id, s.title AS supply_title, s.subject, coalesce(m.title, f.name) AS name, coalesce(m.location, f.location) AS location,
      CASE WHEN l.folder_id IS NULL THEN 'material' ELSE 'folder' END AS kind
    FROM supply_links l JOIN supplies s ON s.id=l.supply_id
    LEFT JOIN materials m ON m.id=l.material_id LEFT JOIN material_folders f ON f.id=l.folder_id
    WHERE l.user_id=$1 AND (l.packed_date IS NULL OR l.packed_date<>$3::date) AND ($4::uuid IS NULL OR l.supply_id=$4::uuid)
      AND (
        (m.id IS NOT NULL AND (
          upper(m.code)=upper($2) OR $2 = ANY(m.alt_codes)
          OR (m.isbn<>'' AND length(regexp_replace(upper($2), '[^0-9X]', '', 'g')) IN (10,13)
              AND regexp_replace(upper(m.isbn), '[^0-9X]', '', 'g')=regexp_replace(upper($2), '[^0-9X]', '', 'g'))
        ))
        OR (f.id IS NOT NULL AND upper(f.code)=upper($2))
      )
    ORDER BY l.sort LIMIT 1`, [userId, code, day, supplyId]);
}

/** Pack one 자료: mark it for that day, move it to '가방', and mark the 준비물 packed once all its 자료 are in. */
async function packLink(/** @type {string} */ userId, /** @type {string} */ linkId, /** @type {string} */ day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw badRequest('날짜가 올바르지 않아요.');
  const l = await one('SELECT id, supply_id, material_id, folder_id FROM supply_links WHERE id=$1 AND user_id=$2', [linkId, userId]);
  if (!l) throw notFound('준비물 자료를 찾을 수 없어요.');
  if (l.material_id) await exec("UPDATE materials SET location='가방', updated_at=now() WHERE id=$1 AND user_id=$2", [l.material_id, userId]);
  if (l.folder_id) await exec("UPDATE material_folders SET location='가방', updated_at=now() WHERE id=$1 AND user_id=$2", [l.folder_id, userId]);
  await exec('UPDATE supply_links SET packed_date=$1 WHERE id=$2', [day, l.id]);
  const left = await one('SELECT count(*)::int AS n, count(*) FILTER (WHERE packed_date IS DISTINCT FROM $2::date)::int AS left FROM supply_links WHERE supply_id=$1', [l.supply_id, day]);
  if (left && left.left === 0) await exec('UPDATE supplies SET packed_date=$1 WHERE id=$2', [day, l.supply_id]);
  return { ok: true, location: '가방', total: left?.n ?? 1, done: (left?.n ?? 1) - (left?.left ?? 0), complete: left?.left === 0 };
}

/**
 * A scanned label that is one of the next school day's 준비물 자료 (not packed yet), or null so the scan goes on as usual.
 * `id` is the link to pack.
 */
export async function supplyForCode(/** @type {string} */ userId, /** @type {string} */ raw) {
  const code = codeOf(raw);
  if (!code) return null;
  const today = await todayOf(userId);
  const candidates = [[today, toMinutes(kstTime()) >= 22 * 60 ? [] : await suppliesFor(userId, today, toMinutes(kstTime()))], [nextSchoolDay(today), null]];
  /** @type {any} */ let l = null; let day = '';
  for (const [d, pre] of candidates) {
    const list = /** @type {any[]} */ (pre ?? await suppliesFor(userId, /** @type {string} */ (d)));
    const dueIds = new Set(list.map((x) => x.id));
    if (!dueIds.size) continue;
    const hit = await linkForCode(userId, code, /** @type {string} */ (d), null);
    if (hit && dueIds.has(hit.supply_id)) { l = hit; day = /** @type {string} */ (d); break; }
  }
  if (!l) return null;
  const count = await one('SELECT count(*)::int AS n, count(*) FILTER (WHERE packed_date = $2::date)::int AS done FROM supply_links WHERE supply_id=$1', [l.supply_id, day]);
  return { id: l.id, title: l.name, supply: l.supply_title, subject: l.subject, day, kind: l.kind, location: String(l.location || ''), total: count?.n ?? 1, done: count?.done ?? 0 };
}
/** For the link-based quick scan: pack the link that supplyForCode returned. */
export const packSupply = packLink;

/** 준비물 page: checked → camera → each 자료's label, one after another. */
router.post('/supplies/:id/pack-scan', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ day: zDate, code: z.string().trim().min(1).max(400) }), req.body);
  const s = await one('SELECT id FROM supplies WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  if (!s) throw notFound('준비물을 찾을 수 없어요.');
  const l = await linkForCode(userId, codeOf(b.code), b.day, s.id);
  if (!l) {
    const already = await one(`SELECT 1 FROM supply_links l LEFT JOIN materials m ON m.id=l.material_id LEFT JOIN material_folders f ON f.id=l.folder_id
      WHERE l.supply_id=$1 AND l.packed_date=$3::date AND (upper(coalesce(m.code, f.code))=upper($2) OR $2 = ANY(coalesce(m.alt_codes, '{}')))`, [s.id, codeOf(b.code), b.day]);
    throw badRequest(already ? '이미 챙긴 자료예요. 다음 자료를 찍어 주세요.' : '이 준비물의 자료가 아니에요. 다른 라벨을 찍었어요.');
  }
  res.json({ ...(await packLink(userId, l.id, b.day)), name: l.name, link: l.id });
});

router.get('/supplies/for-code/:code', async (req, res) => { res.json(await supplyForCode(req.session.userId, req.params.code)); });
router.post('/supplies/:id/pack-code', async (req, res) => {
  const b = parse(z.object({ day: zDate }), req.body);
  res.json(await packLink(req.session.userId, req.params.id, b.day));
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
