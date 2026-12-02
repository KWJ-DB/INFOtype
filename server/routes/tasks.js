// @ts-check
import { Router } from 'express';
import { emit } from '../lib/live.js';
import { buildSet, exec, many, one, tx } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { addDays, isValidDate, todayKST } from '../lib/dates.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { parse, z, zDate, zInt, zText, zTimeOrNull, zTitle, zUuidOrNull } from '../lib/validate.js';
import { autoPlace } from '../lib/scheduler.js';
import { ensureRoutineTasks, setRoutineBooks } from '../lib/routines.js';
import { nextOccurrence } from '../lib/study.js';
import { busyForRange, clearBusy } from './schedule.js';
import { withDefaults } from './me.js';
import { getUser, userSettings } from '../lib/accounts.js';

const router = Router();

const taskSchema = z.object({
  title: zTitle(220, '할 일'),
  description: zText(5000).default(''),
  due_date: zDate.default(() => todayKST()),
  start_time: zTimeOrNull.default(null),
  duration_minutes: zInt(5, 1440).default(30),
  category: zText(40).default('할 일'),
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
  completed: z.boolean().default(false),
  project_id: zUuidOrNull.default(null),
  assessment_id: zUuidOrNull.default(null),
  deadline: z.union([z.literal(''), z.null(), zDate]).transform((v) => v || null).default(null),
  recurrence: z.union([z.null(), z.literal(''), z.enum(['daily', 'weekdays', 'weekly', 'monthly'])]).transform((v) => v || null).default(null),
  subtasks: z.array(z.object({ title: zText(200).min(1), done: z.boolean().default(false) })).max(50).default([]),
  all_day: z.boolean().default(false),
  // 시간 고정: kept at its time (다시 배치 leaves it where it is)
  fixed: z.boolean().default(false),
  // The 자료함 book or printout this task is about.
  material_id: zUuidOrNull.default(null),
  material_ids: z.array(z.string().uuid()).max(50).default([]),
  material_page_from: z.number().int().min(0).max(5000).nullable().default(null),
  material_page_to: z.number().int().min(0).max(5000).nullable().default(null),
  material_range: zText(120).default(''),
  // homework to finish before this one
  after_ids: z.array(z.string().uuid()).max(20).default([]),
});
const patchSchema = taskSchema.partial();

/** The tasks this one waits for must be the user's own, and not lead back to it. */
async function checkOrder(/** @type {string} */ userId, /** @type {string | null} */ id, /** @type {string[]} */ after) {
  if (!after.length) return;
  if (id && after.includes(id)) throw badRequest('자기 자신을 먼저 할 일로 정할 수 없어요.');
  const rows = await many('SELECT id, after_ids FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, after]);
  if (rows.length !== new Set(after).size) throw badRequest('먼저 할 일을 찾을 수 없어요.');
  if (!id) return;
  // walking back from the chosen ones must not reach this task
  const seen = new Set(after); let todo = [...after];
  while (todo.length) {
    const next = (await many('SELECT after_ids FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, todo])).flatMap((r) => r.after_ids ?? []);
    if (next.includes(id)) throw badRequest('서로를 먼저 할 일로 정할 수 없어요.');
    todo = next.filter((x) => !seen.has(x)); todo.forEach((x) => seen.add(x));
  }
}

/** Ensure linked project/assessment belong to the user. */
async function checkLinks(/** @type {string} */ userId, /** @type {{ project_id?: string | null, assessment_id?: string | null, material_id?: string | null, material_ids?: string[], material_page_from?: number | null, material_page_to?: number | null, material_range?: string }} */ b) {
  if (b.project_id && !(await one('SELECT 1 FROM projects WHERE id=$1 AND user_id=$2', [b.project_id, userId]))) throw badRequest('연결할 프로젝트를 찾을 수 없어요.');
  if (b.assessment_id && !(await one('SELECT 1 FROM assessments WHERE id=$1 AND user_id=$2', [b.assessment_id, userId]))) throw badRequest('연결할 평가를 찾을 수 없어요.');
  const linkedMaterialIds = [...new Set([...(b.material_ids ?? []), ...(b.material_id ? [b.material_id] : [])])];
  if (linkedMaterialIds.length) {
    const owned = await many('SELECT id FROM materials WHERE id = ANY($1::uuid[]) AND user_id=$2', [linkedMaterialIds, userId]);
    if (owned.length !== linkedMaterialIds.length) throw badRequest('연결할 자료 중 찾을 수 없거나 접근할 수 없는 자료가 있어요.');
  }
  const hasFrom = b.material_page_from != null;
  const hasTo = b.material_page_to != null;
  if (hasFrom !== hasTo) throw badRequest('책 범위의 시작 쪽과 끝 쪽을 모두 입력해 주세요.');
  if (hasFrom && hasTo && (b.material_page_to ?? 0) < (b.material_page_from ?? 0)) throw badRequest('책 범위의 끝 쪽은 시작 쪽보다 커야 해요.');
  if (hasFrom && !b.material_id) throw badRequest('쪽수 범위를 지정하려면 책을 먼저 연결해 주세요.');
}

router.get('/', async (req, res) => {
  // 반복 숙제: make the coming days' tasks before listing (cheap when nothing is due).
  // a new day: yesterday's leftovers get their X and move to today first (before today's tasks are made)
  const { rollOver } = await import('../lib/watch.js');
  await rollOver(req.session.userId).catch(() => 0);
  // Keep existing book/task associations current without generating daily material tasks here.
  const { linkExistingTasks } = await import('./materials.js');
  await linkExistingTasks(req.session.userId).catch(() => 0);
  // A filled book-range task supersedes the bare placeholder for the same routine/book.
  // Preserve the old placeholder as dropped history.
  await exec(`UPDATE tasks bare SET dropped=true, updated_at=now()
    WHERE bare.user_id=$1 AND bare.routine_id IS NOT NULL AND bare.material_id IS NOT NULL
      AND bare.material_page_to IS NULL AND NOT bare.completed AND NOT bare.dropped
      AND EXISTS (
        SELECT 1 FROM tasks filled
         WHERE filled.user_id=bare.user_id AND filled.routine_id=bare.routine_id
           AND filled.material_id=bare.material_id AND filled.material_page_to IS NOT NULL
           AND filled.due_date >= bare.due_date AND NOT filled.dropped
           AND left(filled.title, length(bare.title)) = bare.title
      )`, [req.session.userId]);
  const from = isValidDate(req.query.from) ? String(req.query.from) : null;
  const to = isValidDate(req.query.to) ? String(req.query.to) : null;
  const params = [req.session.userId];
  let where = 'user_id=$1';
  if (from) where += ` AND due_date >= $${params.push(from)}`;
  if (to) where += ` AND due_date <= $${params.push(to)}`;
  if (req.query.open === '1') where += " AND (completed=false OR title LIKE '% 숙제 없음')";
  if (typeof req.query.project === 'string') where += ` AND project_id = $${params.push(req.query.project)}`;
  if (req.query.all !== '1') where += ' AND NOT dropped';
  res.json(await many(`SELECT * FROM tasks WHERE ${where} ORDER BY abs(due_date - (now() AT TIME ZONE 'Asia/Seoul')::date), due_date, start_time NULLS LAST, created_at LIMIT 1000`, params));
});

/** What happened at each planned time (done, X, moved, late), newest first. */
router.get('/checks', async (req, res) => {
  const from = isValidDate(req.query.from) ? String(req.query.from) : addDays(todayKST(), -13);
  const to = isValidDate(req.query.to) ? String(req.query.to) : todayKST();
  res.json(await many(`SELECT id, task_id, title, date::text AS date, start_time, end_time, result, note, created_at FROM task_checks
    WHERE user_id=$1 AND date BETWEEN $2 AND $3 ORDER BY date DESC, start_time NULLS LAST, created_at`, [req.session.userId, from, to]));
});

/** Why a task was not done at its time (asked on the kiosk when its time ends): kept with its X, and the parents hear it. */
/* "나중에" on the kiosk start pop: the task stays as it is, the parents are told why */
router.post('/checks/later', async (req, res) => {
  const b = parse(z.object({ task_id: z.string().uuid(), reason: zText(200).min(1, '사유를 적어 주세요.') }), req.body);
  const t = await one(`SELECT id, title, start_time FROM tasks WHERE id=$1 AND user_id=$2`, [b.task_id, req.session.userId]);
  if (!t) throw notFound('할 일을 찾을 수 없어요.');
  const { notify } = await import('../lib/push.js');
  void notify(req.session.userId, 'parents', { title: '할 일 나중에', body: `${t.start_time ? String(t.start_time).slice(0, 5) : ''} ${t.title} · ${b.reason.trim()}`.trim(), tag: `tl-${t.id}` }).catch(() => undefined);
  res.json({ ok: true });
});

router.post('/checks/reason', async (req, res) => {
  const b = parse(z.object({ task_id: z.string().uuid(), reason: zText(200).min(1, '사유를 적어 주세요.') }), req.body);
  const t = await one(`SELECT id, title, due_date::text AS date, start_time, duration_minutes FROM tasks WHERE id=$1 AND user_id=$2`, [b.task_id, req.session.userId]);
  if (!t) throw notFound('할 일을 찾을 수 없어요.');
  const reason = b.reason.trim();
  const kept = await one(`UPDATE task_checks SET note=$3 WHERE id = (SELECT id FROM task_checks WHERE user_id=$1 AND task_id=$2 AND result='missed' ORDER BY created_at DESC LIMIT 1) RETURNING id`, [req.session.userId, t.id, reason]);
  if (!kept) {
    let end = null;
    if (t.start_time) { const [h, m] = String(t.start_time).split(':').map(Number); const e = h * 60 + m + Number(t.duration_minutes || 0); end = `${String(Math.floor((e % 1440) / 60)).padStart(2, '0')}:${String(e % 60).padStart(2, '0')}`; }
    await exec(`INSERT INTO task_checks(id, user_id, task_id, title, date, start_time, end_time, result, note) VALUES($1,$2,$3,$4,$5,$6,$7,'missed',$8) ON CONFLICT DO NOTHING`, [uuid(), req.session.userId, t.id, t.title, t.date, t.start_time, end, reason]);
  }
  const { notify } = await import('../lib/push.js');
  await notify(req.session.userId, 'parents', { title: '할 일 못 함', body: `${t.start_time ?? ''} ${t.title} · ${reason}`.trim(), tag: `tr-${t.id}` });
  res.json({ ok: true });
});

// Other open devices (planner, pad, phone) refresh as soon as something here changes.
router.use((req, res, next) => {
  if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 400 && req.session?.userId) emit(req.session.userId, { type: 'changed' }); });
  next();
});

router.post('/', async (req, res) => {
  const b = parse(taskSchema, req.body);
  await checkLinks(req.session.userId, b);
  await checkOrder(req.session.userId, null, b.after_ids);
  const duplicate = await one(
    `SELECT * FROM tasks WHERE user_id=$1 AND title=$2 AND description=$3 AND due_date=$4
      AND start_time IS NOT DISTINCT FROM $5::text AND duration_minutes=$6 AND category=$7 AND completed=$8 AND priority=$9
      AND project_id IS NOT DISTINCT FROM $10::uuid AND assessment_id IS NOT DISTINCT FROM $11::uuid
      AND deadline IS NOT DISTINCT FROM $12::date AND recurrence IS NOT DISTINCT FROM $13::text
      AND subtasks=$14::jsonb AND all_day=$15
      AND material_page_from IS NOT DISTINCT FROM $16::int AND material_page_to IS NOT DISTINCT FROM $17::int
      AND material_id IS NOT DISTINCT FROM $18::uuid AND COALESCE(material_ids, ARRAY[]::uuid[]) = $19::uuid[]
      AND COALESCE(material_range, '') = $20 LIMIT 1`,
    [req.session.userId, b.title, b.description, b.due_date, b.all_day ? null : b.start_time, b.duration_minutes, b.category, b.completed, b.priority, b.project_id, b.assessment_id, b.deadline, b.recurrence, JSON.stringify(b.subtasks), b.all_day, b.material_page_from, b.material_page_to, b.material_id, [...new Set([...(b.material_ids ?? []), ...(b.material_id ? [b.material_id] : [])])], b.material_range],
  );
  if (duplicate) return res.json(duplicate);
  let row = await one(
    `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,completed,priority,project_id,assessment_id,deadline,recurrence,subtasks,all_day,material_id,material_page_from,material_page_to,material_ids,material_range,fixed,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,now(),now()) RETURNING *`,
    [uuid(), req.session.userId, b.title, b.description, b.due_date, b.all_day ? null : b.start_time, b.duration_minutes, b.category, b.completed, b.priority, b.project_id, b.assessment_id, b.deadline, b.recurrence, JSON.stringify(b.subtasks), b.all_day, b.material_id, b.material_page_from, b.material_page_to, [...new Set([...(b.material_ids ?? []), ...(b.material_id ? [b.material_id] : [])])], b.material_range, Boolean(b.fixed && b.start_time && !b.all_day)],
  );
  if (row && b.after_ids.length) row = await one('UPDATE tasks SET after_ids=$2 WHERE id=$1 RETURNING *', [row.id, [...new Set(b.after_ids)]]);
  // Undoing the deletion of a repeating-homework day puts it back as that day of the routine.
  const rid = typeof req.body?.routine_id === 'string' && /^[0-9a-f-]{36}$/i.test(req.body.routine_id) ? req.body.routine_id : null;
  if (rid && row && await one('SELECT 1 FROM task_routines WHERE id=$1 AND user_id=$2', [rid, req.session.userId])) {
    await exec('UPDATE tasks SET routine_id=$2 WHERE id=$1', [row.id, rid]);
    await exec('DELETE FROM routine_task_skips WHERE routine_id=$1 AND due_date=$2 AND material_key=$3', [rid, b.due_date, b.material_id ?? '']);
    row.routine_id = rid;
  }
  // 관리형: a new task without a time gets one at once, in the next free period before it is due
  if (row && !row.start_time && !row.all_day && withDefaults(userSettings(await getUser(req.session.userId))).managed?.on) {
    await autoPlaceTasks(req.session.userId, { from: todayKST(), to: b.due_date && b.due_date > todayKST() ? b.due_date : todayKST(), ids: [row.id], fromToday: true }).catch(() => undefined);
    const fresh = await one('SELECT * FROM tasks WHERE id=$1', [row.id]);
    if (fresh) return res.status(201).json(fresh);
  }
  res.status(201).json(row);
});

/** "쎈 31–50쪽", "p.31~50", "1–5, 8–10쪽", "50쪽까지": the pages a task title names, with the book's own name left out. */
export function pagesInTitle(/** @type {string} */ title, /** @type {string[]} */ skip = []) {
  let t = ` ${title} `;
  for (const k of skip) if (k) t = t.split(k).join(' ');
  t = t.replace(/\d+\s*교시|\d+\s*월|\d+\s*일|\d+\s*분|\d{1,2}:\d{2}/g, ' ');
  const parts = [...t.matchAll(/(?:p\.?\s*)?(\d{1,4})\s*[–\-~]\s*(?:p\.?\s*)?(\d{1,4})/gi)].map((m) => ({ from: Number(m[1]), to: Number(m[2]) })).filter((r) => r.to >= r.from);
  const rest = t.replace(/(?:p\.?\s*)?\d{1,4}\s*[–\-~]\s*(?:p\.?\s*)?\d{1,4}/gi, ' ');
  for (const m of rest.matchAll(/(?:p\.?\s*(\d{1,4}))|(?:(\d{1,4})\s*(?:쪽|페이지|p\b|회))/gi)) { const n = Number(m[1] ?? m[2]); parts.push({ from: n, to: n }); }
  if (!parts.length) return null;
  const from = parts[0].from, to = Math.max(...parts.map((r) => r.to));
  if (from < 1 || to > 5000) return null;
  const text = parts.length > 1 ? `${parts.map((r) => (r.from === r.to ? `${r.to}` : `${r.from}–${r.to}`)).join(', ')}쪽` : '';
  return { from, to, text };
}

router.patch('/:id', async (req, res) => {
  const patch = parse(patchSchema, req.body);
  const before = await one('SELECT * FROM tasks WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!before) throw notFound('할 일을 찾을 수 없어요.');
  await checkLinks(req.session.userId, { ...before, ...patch });
  if (patch.after_ids) { patch.after_ids = [...new Set(patch.after_ids)]; await checkOrder(req.session.userId, req.params.id, patch.after_ids); }
  // homework in order: what comes first must be done before this one is
  if (patch.completed && !before.completed) {
    const wait = await many('SELECT title FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[]) AND NOT completed ORDER BY due_date, start_time NULLS LAST', [req.session.userId, patch.after_ids ?? before.after_ids ?? []]);
    if (wait.length) throw conflict(`먼저 끝낼 일이 있어요: ${wait.map((w) => w.title).join(', ')}`);
  }
  // pages typed into a renamed book task ("쎈 31–50쪽") are what it covers now (a mistyped homework fixed by its title)
  let pagesFixed = false;
  if (typeof patch.title === 'string' && patch.title !== before.title && before.material_id
    && (patch.material_page_from === undefined || patch.material_page_from === before.material_page_from) && (patch.material_page_to === undefined || patch.material_page_to === before.material_page_to)) {
    const mt = await one('SELECT title, pages_total FROM materials WHERE id=$1 AND user_id=$2', [before.material_id, req.session.userId]);
    const got = pagesInTitle(patch.title, [mt?.title, (before.title || '').split(' · ')[0]].filter(Boolean));
    if (got && (!mt?.pages_total || got.to <= mt.pages_total + 50) && (got.from !== before.material_page_from || got.to !== before.material_page_to)) {
      if (got.from === got.to && /까지/.test(patch.title) && before.material_page_from != null && before.material_page_from <= got.to) got.from = before.material_page_from;
      patch.material_page_from = got.from; patch.material_page_to = got.to; patch.material_range = got.text;
      pagesFixed = true;
    }
  }
  if (patch.all_day) patch.start_time = null;
  // a task without a time is not kept at one
  if (patch.start_time === null || patch.all_day) patch.fixed = false;
  const { sql, values, count } = buildSet(patch, 3, ['material_ids', 'after_ids']);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  const row = await one(`UPDATE tasks SET ${sql}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, req.session.userId, ...values]);
  if (!row) throw notFound('할 일을 찾을 수 없어요.');
  // the latest homework of that book: the next one starts after the fixed page
  if (pagesFixed && row.material_page_to != null) {
    await exec(`UPDATE homework_series SET page_to=$3, last_title=$4 WHERE user_id=$1 AND material_id=$2
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.user_id=$1 AND t.material_id=$2 AND t.id<>$5 AND t.material_page_to IS NOT NULL AND (t.due_date > $6::date OR (t.due_date = $6::date AND t.created_at > $7)))`,
      [req.session.userId, row.material_id, row.material_page_to, row.title, row.id, row.due_date, row.created_at]).catch(() => undefined);
  }
  // done: how long it really took sets the next ones a little (반복 숙제)
  if (patch.completed && !before.completed) { const { learnPace } = await import('../lib/pace.js'); void learnPace(req.session.userId, row.id, 'done'); }
  // A finished task for a book ("쎈 수학 p.31–50") moves the book's page forward.
  if (row.material_id && row.completed && !before.completed) {
    const { progressFromTask } = await import('./materials.js');
    await progressFromTask(req.session.userId, row).catch(() => undefined);
  }
  // Completing a repeating task schedules its next occurrence (once).
  let next = null;
  if (row.recurrence && row.completed && !before.completed) {
    const date = nextOccurrence(row.due_date, row.recurrence);
    const exists = await one('SELECT id FROM tasks WHERE user_id=$1 AND title=$2 AND recurrence=$3 AND due_date=$4', [req.session.userId, row.title, row.recurrence, date]);
    if (!exists) {
      next = await one(
        `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,priority,project_id,assessment_id,recurrence,subtasks,all_day,fixed,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now(),now()) RETURNING *`,
        [uuid(), req.session.userId, row.title, row.description, date, row.start_time, row.duration_minutes, row.category, row.priority, row.project_id, row.assessment_id, row.recurrence,
          JSON.stringify((row.subtasks || []).map((/** @type {any} */ s) => ({ ...s, done: false }))), row.all_day, Boolean(row.fixed && row.start_time)],
      );
    }
  }
  res.json(next ? { ...row, next } : row);
});

router.delete('/:id', async (req, res) => {
  const userId = req.session.userId;
  const task = await one('SELECT id, routine_id, due_date::text AS due_date, material_id, routine_item FROM tasks WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  if (!task) throw notFound('할 일을 찾을 수 없어요.');
  if (task.routine_id) {
    // A deliberate deletion is different from an interrupted generation:
    // remember this exact routine/day/book so the next list refresh won't recreate it.
    await exec(
      `INSERT INTO routine_task_skips(routine_id, due_date, material_key)
       VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
      [task.routine_id, task.due_date, task.routine_item ? `item:${task.routine_item}` : task.material_id ?? ''],
    );
  }
  await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  res.json({ ok: true });
});

/* 반복 숙제 ------------------------------------------------------------------- */
const routineSchema = z.object({
  title: zTitle(120, '숙제'),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1, '요일을 하나 이상 골라 주세요.').max(7),
  duration_minutes: z.number().int().min(5).max(600).default(30),
  category: zText(30).default('숙제'),
  material_id: z.string().uuid().nullable().optional(),
  material_ids: z.array(z.string().uuid()).max(20).optional(),
  vocab_book_id: z.string().uuid().nullable().optional(),
  after_routine_ids: z.array(z.string().uuid()).max(10).optional(),
  start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
});

router.get('/routines', async (req, res) => {
  res.json(await many(`SELECT r.id, r.title, r.weekdays, r.duration_minutes, r.category, r.material_ids, r.vocab_book_id, r.after_routine_ids, r.book_minutes, r.start_time, r.start_times, r.day_minutes, r.items,
      COALESCE((SELECT json_agg(json_build_object('id', m.id, 'title', m.title) ORDER BY m.title) FROM materials m WHERE m.id = ANY(r.material_ids)), '[]') AS books,
      COALESCE((SELECT array_agg(m.title ORDER BY m.title) FROM materials m WHERE m.id = ANY(r.material_ids)), '{}') AS material_titles
    FROM task_routines r WHERE r.user_id=$1 ORDER BY r.created_at`, [req.session.userId]));
});

router.post('/routines', async (req, res) => {
  const b = parse(routineSchema, req.body);
  const n = Number((await one('SELECT count(*)::int AS c FROM task_routines WHERE user_id=$1', [req.session.userId]))?.c || 0);
  if (n >= 30) throw badRequest('반복 숙제는 30개까지 만들 수 있어요.');
  // a 단어장's homework is its daily round (no book pages)
  if (b.vocab_book_id && !(await one('SELECT 1 FROM vocab_books WHERE id=$1 AND user_id=$2', [b.vocab_book_id, req.session.userId]))) throw badRequest('단어장을 찾을 수 없어요.');
  const books = b.vocab_book_id ? [] : await ownBooks(req.session.userId, [...(b.material_ids ?? []), ...(b.material_id ? [b.material_id] : [])]);
  const row = await one(
    'INSERT INTO task_routines(id,user_id,title,weekdays,duration_minutes,category,material_id,material_ids,vocab_book_id,start_time) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, title, weekdays, duration_minutes, category, material_ids, vocab_book_id, start_time',
    [uuid(), req.session.userId, b.title, [...new Set(b.weekdays)].sort(), b.duration_minutes, b.category || '숙제', books[0] ?? null, books, b.vocab_book_id ?? null, b.start_time ?? null],
  );
  if (row && b.after_routine_ids?.length) {
    const own = await many('SELECT id FROM task_routines WHERE user_id=$1 AND id = ANY($2::uuid[])', [req.session.userId, b.after_routine_ids]);
    await exec('UPDATE task_routines SET after_routine_ids=$2 WHERE id=$1', [row.id, own.map((r) => r.id)]);
    row.after_routine_ids = own.map((r) => r.id);
  }
  const made = await ensureRoutineTasks(req.session.userId);
  res.status(201).json({ ...row, made });
});

/** The books (자료) of a 반복 숙제: each day gets one task per book; days not yet filled in are remade. */
async function ownBooks(/** @type {string} */ userId, /** @type {string[]} */ ids) {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return [];
  const rows = await many('SELECT id FROM materials WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, uniq]);
  if (rows.length !== uniq.length) throw badRequest('연결할 책을 찾을 수 없어요.');
  return uniq;
}
router.patch('/routines/:id', async (req, res) => {
  const userId = req.session.userId;
  const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '시간을 확인해 주세요.');
  const b = parse(z.object({
    material_ids: z.array(z.string().uuid()).max(20).optional(), material_id: z.string().uuid().nullable().optional(), after_routine_ids: z.array(z.string().uuid()).max(10).optional(), book_minutes: z.record(z.string().uuid(), zInt(5, 300)).optional(),
    title: zText(120).optional(), duration_minutes: zInt(5, 600).optional(), start_time: hm.nullable().optional(),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1, '요일을 하나 이상 골라 주세요.').max(7).optional(),
    items: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]{4,40}$/i), title: zText(60).min(1, '숙제 이름을 적어 주세요.'), minutes: zInt(5, 600), after: z.string().nullable().optional(), pos: z.enum(['first', 'last']).nullable().optional() })).max(15).optional(),
    start_times: z.record(z.string().regex(/^[0-6]$/), hm).optional(), day_minutes: z.record(z.string().regex(/^[0-6]$/), zInt(5, 600)).optional(),
  }), req.body);
  // the days of a 반복 숙제: a day taken off loses its coming (untouched) homework; a day added gets it
  if (b.weekdays) {
    const days = [...new Set(b.weekdays)].sort();
    const r = await one('UPDATE task_routines SET weekdays=$3 WHERE id=$1 AND user_id=$2 RETURNING *', [req.params.id, userId, days]);
    if (!r) throw notFound('반복 숙제를 찾을 수 없어요.');
    await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND NOT completed AND due_date >= $3::date AND material_page_to IS NULL
      AND NOT (EXTRACT(DOW FROM due_date)::int = ANY($4::int[]))
      AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)`, [userId, r.id, todayKST(), days]);
    const { ensureRoutineTasks } = await import('../lib/routines.js');
    await ensureRoutineTasks(userId);
    if (!b.items && b.title === undefined && b.duration_minutes === undefined && b.start_time === undefined && !b.start_times && !b.day_minutes && !b.book_minutes && b.material_ids === undefined && !b.after_routine_ids) return res.json(r);
  }
  // homeworks by name inside one 반복 숙제 (학원 숙제 여러 개): the coming days follow
  if (b.items) {
    const r = await one('UPDATE task_routines SET items=$3 WHERE id=$1 AND user_id=$2 RETURNING *', [req.params.id, userId, JSON.stringify(b.items)]);
    if (!r) throw notFound('반복 숙제를 찾을 수 없어요.');
    const keep = b.items.map((x) => x.id);
    await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND routine_item IS NOT NULL AND NOT (routine_item = ANY($3::text[])) AND NOT completed AND due_date >= $4::date`, [userId, r.id, keep, todayKST()]);
    for (const it of b.items) {
      await exec(`UPDATE tasks SET title=$4, duration_minutes=$5, updated_at=now() WHERE user_id=$1 AND routine_id=$2 AND routine_item=$3 AND NOT completed AND due_date >= $6::date`, [userId, r.id, it.id, `${r.title} · ${it.title}`, it.minutes, todayKST()]);
    }
    // the plain task of the day (no books, no named homework) gives way to the named ones
    if (b.items.length && !(r.material_ids ?? []).length) await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND routine_item IS NULL AND material_id IS NULL AND NOT completed AND due_date >= $3::date`, [userId, r.id, todayKST()]);
    const { ensureRoutineTasks } = await import('../lib/routines.js');
    await ensureRoutineTasks(userId);
    // the order changed: the coming homeworks are placed again in that order
    const open = await many(`SELECT id FROM tasks WHERE user_id=$1 AND routine_id=$2 AND routine_item IS NOT NULL AND NOT completed AND due_date >= $3::date`, [userId, r.id, todayKST()]);
    if (open.length) {
      await exec(`UPDATE tasks SET start_time=NULL, notified_at=NULL, updated_at=now() WHERE id = ANY($1::uuid[])`, [open.map((t) => t.id)]);
      await autoPlaceTasks(userId, { from: todayKST(), to: addDays(todayKST(), 13), ids: open.map((t) => t.id), fromToday: true }).catch(() => undefined);
    }
    if (b.title === undefined && b.duration_minutes === undefined && b.start_time === undefined && !b.start_times && !b.day_minutes && !b.book_minutes && b.material_ids === undefined && !b.after_routine_ids) return res.json(r);
  }
  // the times of a 반복 숙제 (how long, when; per weekday): the coming days follow
  if (b.title !== undefined || b.duration_minutes !== undefined || b.start_time !== undefined || b.start_times || b.day_minutes) {
    const r = await one(`UPDATE task_routines SET title=COALESCE($3, title), duration_minutes=COALESCE($4, duration_minutes),
        start_time=CASE WHEN $5::boolean THEN $6 ELSE start_time END, start_times=COALESCE($7::jsonb, start_times), day_minutes=COALESCE($8::jsonb, day_minutes)
      WHERE id=$1 AND user_id=$2 RETURNING *`,
    [req.params.id, userId, b.title?.trim() || null, b.duration_minutes ?? null, b.start_time !== undefined, b.start_time ?? null, b.start_times ? JSON.stringify(b.start_times) : null, b.day_minutes ? JSON.stringify(b.day_minutes) : null]);
    if (!r) throw notFound('반복 숙제를 찾을 수 없어요.');
    const { routineMinutes, routineStart } = await import('../lib/routines.js');
    const open = await many(`SELECT id, due_date::text AS d, material_id, routine_item FROM tasks WHERE user_id=$1 AND routine_id=$2 AND NOT completed AND due_date >= $3::date`, [userId, r.id, todayKST()]);
    const perDay = new Map();
    for (const t of open) perDay.set(t.d, (perDay.get(t.d) ?? 0) + 1);
    for (const t of open) {
      const wd = new Date(`${t.d}T12:00:00Z`).getUTCDay();
      await exec(`UPDATE tasks SET duration_minutes=$2, start_time=$3, fixed=($3::text IS NOT NULL), title=CASE WHEN $4::text IS NULL THEN title ELSE regexp_replace(title, '^[^·]*', $4 || ' ') END, updated_at=now() WHERE id=$1`,
        [t.id, t.routine_item ? (Number((r.items ?? []).find((/** @type {any} */ x) => x.id === t.routine_item)?.minutes) || routineMinutes(r, wd)) : routineMinutes(r, wd, t.material_id ?? undefined), perDay.get(t.d) > 1 ? null : routineStart(r, wd), b.title?.trim() && b.title.trim() !== '' ? b.title.trim() : null]);
    }
    if (!b.book_minutes && b.material_ids === undefined && b.material_id === undefined && !b.after_routine_ids) return res.json(r);
  }
  // each book's own time (one 학원, several homeworks of different lengths): the coming days follow
  if (b.book_minutes) {
    const r = await one('UPDATE task_routines SET book_minutes=$3 WHERE id=$1 AND user_id=$2 RETURNING id, duration_minutes', [req.params.id, userId, JSON.stringify(b.book_minutes)]);
    if (!r) throw notFound('반복 숙제를 찾을 수 없어요.');
    for (const [mid, m] of Object.entries(b.book_minutes)) {
      await exec(`UPDATE tasks SET duration_minutes=$4, start_time=NULL, updated_at=now() WHERE user_id=$1 AND routine_id=$2 AND material_id=$3 AND NOT completed AND due_date >= $5::date AND duration_minutes <> $4`, [userId, req.params.id, mid, m, todayKST()]);
    }
    if (b.material_ids === undefined && b.material_id === undefined && !b.after_routine_ids) return res.json({ id: req.params.id, book_minutes: b.book_minutes });
  }
  // which 반복 숙제 come first (not itself, and not one that already waits for this one)
  if (b.after_routine_ids) {
    const mine = await one('SELECT id FROM task_routines WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
    if (!mine) throw notFound('반복 숙제를 찾을 수 없어요.');
    const own = await many('SELECT id, after_routine_ids FROM task_routines WHERE user_id=$1 AND id = ANY($2::uuid[]) AND id <> $3', [userId, b.after_routine_ids, req.params.id]);
    if (own.some((r) => (r.after_routine_ids ?? []).includes(req.params.id))) throw badRequest('서로를 먼저 할 숙제로 정할 수 없어요.');
    await exec('UPDATE task_routines SET after_routine_ids=$2 WHERE id=$1', [req.params.id, own.map((r) => r.id)]);
    // days already made follow the new order
    await exec(`UPDATE tasks SET after_ids='{}' WHERE user_id=$1 AND routine_id=$2 AND NOT completed`, [userId, req.params.id]);
    await ensureRoutineTasks(userId);
    if (b.material_ids === undefined && b.material_id === undefined) return res.json({ id: req.params.id, after_routine_ids: own.map((r) => r.id) });
  }
  const books = await ownBooks(userId, b.material_ids ?? (b.material_id ? [b.material_id] : []));
  const row = await setRoutineBooks(userId, req.params.id, books);
  if (!row) throw notFound('반복 숙제를 찾을 수 없어요.');
  res.json(row);
});

router.delete('/routines/:id', async (req, res) => {
  const userId = req.session.userId;
  if (!(await one('SELECT 1 FROM task_routines WHERE id=$1 AND user_id=$2', [req.params.id, userId]))) throw notFound('반복 숙제를 찾을 수 없어요.');
  // Upcoming, unfinished tasks it made go with it; done ones stay as history.
  await exec('DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND completed=false AND due_date >= $3', [userId, req.params.id, todayKST()]);
  await exec('DELETE FROM task_routines WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  res.json({ ok: true });
});

/** Move open tasks to another day in one go (default: tomorrow). Without ids: everything overdue or due today. */
router.post('/postpone', async (req, res) => {
  const body = parse(z.object({ ids: z.array(z.string().uuid()).max(200).optional(), to: zDate.optional() }), req.body);
  const today = todayKST(withDefaults(userSettings(await getUser(req.session.userId))).dayResetHour);
  const to = body.to ?? addDays(today, 1);
  if (to <= today) throw badRequest('오늘 이후 날짜로만 미룰 수 있어요.');
  const params = /** @type {unknown[]} */ ([req.session.userId, to, today]);
  const which = body.ids?.length ? `id = ANY($${params.push(body.ids)}::uuid[])` : 'due_date <= $3::date';
  // moving by hand is kept on record too (never a quiet delay)
  await exec(`INSERT INTO task_checks(id, user_id, task_id, title, date, start_time, end_time, result, note)
    SELECT gen_random_uuid(), user_id, id, title, due_date, start_time, NULL, 'moved', $${params.length + 1}
    FROM tasks WHERE user_id=$1 AND completed=false AND ${which} AND due_date < $2::date ON CONFLICT DO NOTHING`, [...params, `${to}로 미룸`]);
  const n = await exec(
    `UPDATE tasks SET due_date=$2, start_time=NULL, updated_at=now() WHERE user_id=$1 AND completed=false AND ${which} AND due_date < $2::date`,
    params,
  );
  res.json({ ok: true, moved: n, to });
});

/**
 * Auto-place unscheduled open tasks into free time.
 * Considers tasks due between `from` and `to` (default: today … +6 days).
 */
/**
 * Put untimed open tasks into free time. Routine tasks (반복 숙제) only ever go on their own day.
 * @param {string} userId
 * @param {{ from?: string, to?: string, ids?: string[], whole?: boolean, replan?: boolean, fromToday?: boolean, noFix?: boolean, fix?: boolean }} body
 */
export function autoPlaceTasks(/** @type {string} */ userId, /** @type {Parameters<typeof placeTasks>[1]} */ body) {
  // one placing at a time per student: two at once would both see the same free time and put two tasks in it
  const prev = placing.get(userId) ?? Promise.resolve();
  const p = prev.catch(() => undefined).then(() => placeTasks(userId, body));
  const tail = p.catch(() => undefined);
  placing.set(userId, tail);
  void tail.then(() => { if (placing.get(userId) === tail) placing.delete(userId); });
  return p;
}
/** @type {Map<string, Promise<unknown>>} */
const placing = new Map();

/**
 * @param {string} userId
 * @param {{ from?: string, to?: string, ids?: string[], whole?: boolean, replan?: boolean, fromToday?: boolean, noFix?: boolean, fix?: boolean }} body
 */
async function placeTasks(userId, body) {
  const today = todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);
  const from = body.from && body.from > today ? body.from : today;
  const to = body.to ?? addDays(from, 6);
  if (to < from || to > addDays(from, 31)) throw badRequest('기간은 최대 한 달까지 고를 수 있어요.');
  const params = /** @type {unknown[]} */ ([userId, from, to]);
  let extra = '';
  if (body.ids?.length) extra = ` AND id = ANY($${params.push(body.ids)}::uuid[])`;
  // 다시 배치: times already given to open tasks in the window are taken back first, so everything is laid out afresh.
  // What is happening right now or already past today keeps its time.
  if (body.replan && !body.ids?.length) {
    const now = new Date(Date.now() + 9 * 3600e3);
    const hm = `${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}`;
    await exec(
      `UPDATE tasks SET start_time=NULL, updated_at=now()
        WHERE user_id=$1 AND completed=false AND NOT all_day AND start_time IS NOT NULL
          AND due_date BETWEEN $2::date AND $3::date AND (due_date > $4::date OR start_time > $5) AND (NOT fixed OR vocab_book_id IS NOT NULL OR routine_id IN (SELECT id FROM task_routines WHERE user_id=$1 AND start_time IS NULL AND (start_times IS NULL OR start_times::text = '{}')))`,
      [userId, from, to, todayKST(), hm]);
    // what was set earlier today and is over without being done (not the book open right now) is placed again from now
    await exec(
      `UPDATE tasks SET start_time=NULL, updated_at=now()
        WHERE user_id=$1 AND completed=false AND NOT all_day AND NOT fixed AND start_time IS NOT NULL AND due_date = $2::date
          AND start_time <= $3::time AND start_time + make_interval(mins => COALESCE(duration_minutes, 30)) <= $3::time
          AND start_time + make_interval(mins => COALESCE(duration_minutes, 30)) > start_time
          AND (material_id IS NULL OR material_id NOT IN (SELECT material_id FROM material_sessions WHERE user_id=$1 AND ended_at IS NULL AND material_id IS NOT NULL))`,
      [userId, todayKST(), hm]).catch(() => undefined);
  }
  // A task that was split into "(1/2)" "(2/2)" before is joined back into one before placing again,
  // so it goes into one sitting whenever a long enough free time exists now (and is split again only if not).
  if (!body.ids?.length) {
    const parts = await many(
      `SELECT id, title, duration_minutes, due_date::text AS due_date, deadline, COALESCE(deadline, due_date)::text AS deadline_day, category, project_id, assessment_id, routine_id, material_id, routine_item, created_at
         FROM tasks WHERE user_id=$1 AND completed=false AND title ~ '\\s\\(\\d+/\\d+\\)$'
          AND due_date >= $2::date - 14 ORDER BY created_at`, [userId, from]);
    /** @type {Map<string, any[]>} */
    const groups = new Map();
    for (const t of parts) {
      const base = String(t.title).replace(/\s*\(\d+\/\d+\)$/, '');
      // Pieces of a repeating homework belong to one day of it (its deadline), so pieces of different days are not joined.
      const k = [base, t.category, t.project_id ?? '', t.assessment_id ?? '', t.routine_id ? `${t.routine_id}|${t.material_id ?? ''}|${t.routine_item ?? ''}|${t.deadline_day ?? t.due_date}` : ''].join('|');
      groups.set(k, [...(groups.get(k) ?? []), { ...t, base }]);
    }
    for (const list of groups.values()) {
      if (list.length < 2) {
        // A piece left on its own (its sibling deleted) is simply the task again.
        const t = list[0];
        const done = await one(`SELECT 1 FROM tasks WHERE user_id=$1 AND completed AND regexp_replace(title, '\\s*\\(\\d+/\\d+\\)$', '')=$2 LIMIT 1`, [userId, t.base]);
        if (!done) await exec('UPDATE tasks SET title=$2, updated_at=now() WHERE id=$1 AND user_id=$3', [t.id, t.base, userId]);
        continue;
      }
      const [first, ...rest] = list;
      const minutes = list.reduce((a, t) => a + Number(t.duration_minutes || 0), 0);
      const due = list.map((t) => t.due_date).sort()[0];
      await exec('UPDATE tasks SET title=$2, duration_minutes=$3, start_time=NULL, due_date=$4, updated_at=now() WHERE id=$1 AND user_id=$5', [first.id, first.base, minutes, due, userId]);
      await exec('DELETE FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, rest.map((t) => t.id)]);
    }
  }
  // Untimed tasks in the window, plus overdue ones from the last two weeks (those go in as soon as possible).
  // A day's share of a split (분량 나누기) stays on its own day, like repeating homework: only its time is chosen.
  const tasks = await many(
    `SELECT *, (CASE WHEN COALESCE(deadline, due_date) < $2::date THEN $3::date ELSE COALESCE(deadline, due_date) END)::text AS due_date, deadline::text AS deadline_text, CASE WHEN routine_id IS NOT NULL OR (kind='split' AND due_date >= $2::date) THEN due_date::text END AS only_on,
       (COALESCE(deadline, due_date) < $2::date OR EXISTS (SELECT 1 FROM task_checks c WHERE c.task_id=tasks.id AND c.result='moved')) AS late
     FROM tasks WHERE user_id=$1 AND completed=false AND start_time IS NULL AND NOT all_day AND due_date BETWEEN $2::date - 14 AND $3${extra}`,
    params,
  );
  if (!tasks.length) {
    const moved = body.noFix || !(body.replan || body.fix) ? 0 : await fixOverlaps(userId, from, to, null, true).catch(() => 0);
    return { placed: [], unplaced: [], remaining: {}, message: moved ? `겹친 할 일 ${moved}개를 빈 시간으로 옮겼어요.` : '시간을 정할 할 일이 없어요.' };
  }
  // 반복 숙제 linked to a 학원 may move to a later day, up to the day before its next class
  if (tasks.some((/** @type {any} */ t) => t.routine_id && t.only_on)) {
    const links = await many(`SELECT l.routine_id, e.weekday, e.title FROM academy_homework_links l JOIN recurring_events e ON e.id=l.academy_event_id AND e.user_id=l.user_id WHERE l.user_id=$1`, [userId]).catch(() => []);
    /** @type {Map<string, Set<number>>} */
    const classDays = new Map();
    /** @type {Map<string, string>} the 학원 each homework belongs to (two of one 학원 are not put back to back) */
    const academyOf = new Map();
    for (const l of links) { classDays.set(l.routine_id, (classDays.get(l.routine_id) ?? new Set()).add(Number(l.weekday))); academyOf.set(l.routine_id, String(l.title || '').trim()); }
    for (const t of /** @type {any[]} */ (tasks)) {
      if (t.routine_id && academyOf.get(t.routine_id)) t.group = academyOf.get(t.routine_id);
      const days = t.routine_id && t.only_on ? classDays.get(t.routine_id) : null;
      if (!days?.size) continue;
      for (let i = 1; i <= 14; i++) {
        const d = addDays(t.only_on, i);
        if (days.has(new Date(`${d}T12:00:00Z`).getUTCDay())) { t.move_by = addDays(d, -1); break; }
      }
      if (t.move_by && t.move_by < t.only_on) t.move_by = null;
      // and from the day after the class that gave it (the homework is done any day in between)
      for (let i = 0; i <= 14; i++) {
        const d = addDays(t.only_on, -i);
        if (days.has(new Date(`${d}T12:00:00Z`).getUTCDay())) { t.move_from = addDays(d, 1); break; }
      }
      if (t.move_from && t.move_by && t.move_from > t.move_by) { t.move_from = null; t.move_by = null; }
    }
  }
  clearBusy(userId);
  const { free: free0, days, breaks } = await busyForRange(userId, from, to);
  // every task is over by 23:50
  const DAY_END = 23 * 60 + 50;
  /** @type {Record<string, [number, number][]>} */
  const free = Object.fromEntries(Object.entries(/** @type {Record<string, [number, number][]>} */ (free0)).map(([d, list]) => [d, list.map(([a, b]) => /** @type {[number, number]} */ ([a, Math.min(b, DAY_END)])).filter(([a, b]) => b > a)]));
  // 매일 고정, the same 교시 every day counted from the last: 단어 last, then the daily homework (매3비 …, 5 days a week
  // or more, not a 학원's) before it in the order they were made; the 교시 before those is kept for 밀린 것
  const daily = (await many(`SELECT r.id FROM task_routines r WHERE r.user_id=$1 AND r.vocab_book_id IS NULL AND cardinality(r.weekdays) >= 5
      AND NOT EXISTS (SELECT 1 FROM academy_homework_links l WHERE l.routine_id=r.id) ORDER BY r.created_at`, [userId]).catch(() => [])).map((r) => String(r.id));
  const hasVocab = (/** @type {any[]} */ (tasks)).some((t) => t.vocab_book_id && t.only_on) || Boolean(await one(`SELECT 1 FROM task_routines WHERE user_id=$1 AND vocab_book_id IS NOT NULL LIMIT 1`, [userId]).catch(() => null));
  for (const t of /** @type {any[]} */ (tasks)) {
    if (t.vocab_book_id && t.only_on) { t.rank = 0; t.move_by = null; t.move_from = null; }
    else if (t.routine_id && t.only_on && daily.includes(String(t.routine_id))) { t.rank = (hasVocab ? 1 : 0) + daily.indexOf(String(t.routine_id)); t.move_by = null; t.move_from = null; }
    else t.rank = null;
    if (t.rank != null) t.late = false;
  }
  // End of each day's classes (homework is placed after it when it can be).
  /** @type {Record<string, number>} */
  const afterByDate = {};
  for (const d of /** @type {any[]} */ (days)) {
    const ends = d.blocks.filter((/** @type {any} */ b) => (b.kind === 'lesson' || b.kind === 'lunch') && !b.cancelled && b.end != null).map((/** @type {any} */ b) => b.end);
    if (ends.length) afterByDate[d.date] = Math.max(...ends);
  }
  // Tasks keep the same 15 minutes between them as other plans do.
  // By default nothing is planned for today: work goes from tomorrow on (what is due today still lands today).
  const settings = withDefaults(userSettings(await getUser(userId)));
  // 다시 배정 with 관리형 periods: today's periods left from now on are used too
  const notBefore = settings.autoPlaceNextDay === false || body.fromToday || (body.replan && settings.managed?.on) ? undefined : addDays(today, 1);
  // homework that needs other homework first: where the already-timed open ones end
  const needs = [...new Set(tasks.flatMap((/** @type {any} */ t) => t.after_ids ?? []))];
  /** @type {Record<string, { date: string, end: number }>} */
  const doneBy = {};
  if (needs.length) {
    for (const p of await many(`SELECT id, due_date::text AS d, start_time, duration_minutes FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[]) AND NOT completed AND start_time IS NOT NULL`, [userId, needs])) {
      const [h, m] = String(p.start_time).split(':').map(Number);
      doneBy[p.id] = { date: p.d, end: h * 60 + m + Number(p.duration_minutes || 0) };
    }
  }
  // 관리형: the periods' own breaks (and travel time around other plans) are the rest; 5 minutes between one task and the next
  const managedOn = Boolean(settings.managed?.on);
  const periodLen = managedOn ? Math.max(20, ...(settings.managed.times ?? []).map((/** @type {[string, string]} */ [a, b]) => (Number(b.slice(0, 2)) * 60 + Number(b.slice(3, 5))) - (Number(a.slice(0, 2)) * 60 + Number(a.slice(3, 5))))) : 0;
  const periodStarts = managedOn ? (settings.managed.times ?? []).map((/** @type {[string, string]} */ [a]) => Number(a.slice(0, 2)) * 60 + Number(a.slice(3, 5))) : [];
  // 집중도: once there is enough to tell, heavy work goes to the hours focus goes best, light work to the weaker ones
  const { focusHours } = await import('../lib/focusHours.js');
  const fh = await focusHours(userId).catch(() => null);
  const focus = fh?.best ? fh.hours.map((/** @type {any} */ h) => (h.minutes >= 20 ? h.avg : null)) : null;
  // 일요일 22:00–23:50 is the student's own time to catch up: nothing is placed in it
  for (const d of Object.keys(free)) {
    if (new Date(`${d}T12:00:00Z`).getUTCDay() !== 0) continue;
    const a = 22 * 60, b = 23 * 60 + 50;
    free[d] = /** @type {[number, number][]} */ (free[d].flatMap(([x, y]) => (y <= a || x >= b ? [[x, y]] : [...(x < a ? [[x, a]] : []), ...(y > b ? [[b, y]] : [])])));
  }
  const result = autoPlace(/** @type {any[]} */ (tasks), free, { breakMinutes: managedOn ? 5 : 15, notBefore, afterByDate, doneBy, breaks: managedOn ? breaks : undefined, periodLen, periodStarts, focus });
  // Sittings of one task that ended up back to back on the same day are one sitting.
  {
    const toMin = (/** @type {string} */ hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
    /** @type {Map<string, any[]>} */
    const byTask = new Map();
    for (const p of result.placed) byTask.set(p.id, [...(byTask.get(p.id) ?? []), p]);
    /** @type {any[]} */
    const merged = [];
    for (const list of byTask.values()) {
      list.sort((a, b) => a.part - b.part);
      /** @type {any[]} */
      const out = [];
      for (const p of list) {
        const last = out[out.length - 1];
        if (last && last.date === p.date && toMin(last.start_time) + last.minutes === toMin(p.start_time)) last.minutes += p.minutes;
        else out.push({ ...p });
      }
      out.forEach((p, i) => { p.part = i + 1; p.parts = out.length; });
      merged.push(...out);
    }
    result.placed = merged;
  }
  const byId = new Map(tasks.map((t) => [t.id, t]));
  await tx(async (client) => {
    for (const p of result.placed) {
      const t = /** @type {any} */ (byId.get(p.id));
      // 자료함's daily share stays one task: it takes the first slot (whole length) and is never split
      // into "(2/2)" or "(남은 N분)" pieces, which late at night left two tasks for the same book.
      if (body.whole && p.part > 1) continue;
      const title = p.parts > 1 ? `${String(t.title).replace(/\s*\(\d+\/\d+\)$/, '')} (${p.part}/${p.parts})` : t.title;
      if (p.part === 1) {
        // The task itself becomes the first sitting.
        await exec(
          `UPDATE tasks SET deadline=COALESCE(deadline, CASE WHEN due_date<>$1 THEN due_date END), due_date=$1, start_time=$2, duration_minutes=$3, title=$4, fixed=(fixed OR $7::boolean), updated_at=now()
           WHERE id=$5 AND user_id=$6`,
          [p.date, p.start_time, body.whole ? t.duration_minutes : p.minutes, body.whole ? t.title : title, p.id, userId, Boolean(t.rank != null && p.parts === 1)],
          client,
        );
      } else {
        // Further sittings are their own tasks, linked to the same project or 수행평가, due by the same day.
        await exec(
          `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,priority,project_id,assessment_id,deadline,recurrence,subtasks,routine_id,material_id,material_ids,material_page_from,material_page_to,material_range,routine_item,created_at,updated_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL,'[]',$13,$14::uuid,COALESCE($15::uuid[],'{}'::uuid[]),$16,$17,$18,$19,now(),now())`,
          [uuid(), userId, title, t.description ?? '', p.date, p.start_time, p.minutes, t.category || '개인', t.priority ?? 'normal', t.project_id, t.assessment_id, t.deadline_text ?? t.due_date,
            t.routine_id ?? null, t.material_id ?? null, t.material_ids ?? [], t.material_page_from ?? null, t.material_page_to ?? null, t.material_range ?? '', t.routine_item ?? null],
          client,
        );
      }
    }
    // What did not fit before the deadline stays as one untimed task for the rest of the time.
    for (const [id, minutes] of Object.entries(body.whole ? {} : result.remaining)) {
      const t = /** @type {any} */ (byId.get(id));
      const base = String(t.title).replace(/\s*\((\d+\/\d+|남은 \d+분)\)$/, '');
      await exec(
        `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,priority,project_id,assessment_id,deadline,recurrence,subtasks,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,$10,$11,NULL,'[]',now(),now())`,
        [uuid(), userId, `${base} (남은 ${minutes}분)`, t.description ?? '', t.due_date, minutes, t.category || '개인', t.priority ?? 'normal', t.project_id, t.assessment_id, t.deadline_text ?? t.due_date],
        client,
      );
    }
  });
  clearBusy(userId);
  // nothing left on top of anything else (a time kept from before, a length learnt longer): moved to free time
  // asked (다시 배정, 빈 시간에 넣기): everything on top of something moves. Otherwise only what was just placed is
  // checked (it never sits on anything), and the others stay where they are
  if (!body.noFix) await fixOverlaps(userId, from, to, body.replan || body.fix ? null : new Set(result.placed.map((p) => String(p.id))), true).catch(() => undefined);
  const short = Object.keys(result.remaining).length;
  const split = new Set(result.placed.filter((p) => p.parts > 1).map((p) => p.id)).size;
  const tasksPlaced = new Set(result.placed.map((p) => p.id)).size;
  return {
    ...result,
    message: result.placed.length
      ? `${tasksPlaced}개 할 일을 빈 시간에 넣었어요.${split ? ` 긴 일 ${split}개는 여러 번으로 나눴어요.` : ''}${short ? ` ${short}개는 마감 전 빈 시간이 모자라 들어간 만큼만 넣고 남은 시간은 할 일로 남겨 뒀어요.` : ''}${result.unplaced.length ? ` ${result.unplaced.length}개는 마감 전 빈 시간이 없어요.` : ''}`
      : '빈 시간이 부족해 배치하지 못했어요.',
  };
}

/**
 * Whether a timed task could be `len` minutes long where it is, without running into the next plan.
 * @param {string} userId @param {{ id: string, due_date: string, start_time: string }} t @param {number} len
 */
export async function fitsAt(userId, t, len) {
  const { days } = await busyForRange(userId, t.due_date, t.due_date, { external: false });
  const [h, m] = String(t.start_time).split(':').map(Number);
  const s = h * 60 + m, e = s + len;
  const d = /** @type {any[]} */ (days)[0];
  return !(d?.blocks ?? []).some((/** @type {any} */ b) => b.id !== t.id && b.start != null && b.end != null && !b.cancelled && b.kind !== 'free' && b.kind !== 'lunch' && b.start < e && b.end > s);
}

/**
 * 겹침 없애기: open tasks with a time that sit on another plan (class, 학원, another task) lose that time and are
 * placed again in free time. 시간 고정 tasks stay; of two tasks on top of each other the later one moves.
 * @param {string} userId @param {string} from @param {string} to
 */
export async function fixOverlaps(userId, from, to, /** @type {Set<string> | null} */ only = null, inner = false) {
  clearBusy(userId);
  const { days } = await busyForRange(userId, from, to, { external: false });
  const fixedIds = new Set((await many(`SELECT id FROM tasks WHERE user_id=$1 AND fixed AND due_date BETWEEN $2::date AND $3::date`, [userId, from, to])).map((r) => String(r.id)));
  const now = new Date(Date.now() + 9 * 3600e3);
  const today = now.toISOString().slice(0, 10);
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const isNew = (/** @type {any} */ id) => !only || only.has(String(id));
  /** @type {Set<string>} */
  const move = new Set();
  for (const d of /** @type {any[]} */ (days)) {
    const blocks = (d.blocks ?? []).filter((/** @type {any} */ b) => b.start != null && b.end != null && !b.cancelled && b.kind !== 'free');
    const ahead = (/** @type {any} */ b) => d.date > today || b.start > nowMin;
    const tasks = blocks.filter((/** @type {any} */ b) => b.kind === 'task' && !b.completed && ahead(b)).sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start);
    const others = blocks.filter((/** @type {any} */ b) => b.kind !== 'task' && b.kind !== 'lunch');
    const hit = (/** @type {any} */ t, /** @type {any} */ x) => x.id !== t.id && x.start < t.end && x.end > t.start;
    // a new task kept at its time (시간 고정) pushes the movable ones under it out
    if (only) for (const f of tasks.filter((/** @type {any} */ t) => isNew(t.id) && fixedIds.has(String(t.id)))) {
      for (const x of tasks) if (!isNew(x.id) && !fixedIds.has(String(x.id)) && hit(f, x)) move.add(String(x.id));
    }
    /** @type {any[]} */
    const kept = blocks.filter((/** @type {any} */ b) => b.kind === 'task' && !move.has(String(b.id)) && (b.completed || fixedIds.has(String(b.id)) || !ahead(b) || !isNew(b.id)));
    for (const t of tasks) {
      if (fixedIds.has(String(t.id)) || !isNew(t.id) || move.has(String(t.id))) continue;
      if (others.some((x) => hit(t, x)) || kept.some((x) => hit(t, x))) move.add(String(t.id));
      else kept.push(t);
    }
  }
  if (!move.size) return 0;
  await exec('UPDATE tasks SET start_time=NULL, updated_at=now() WHERE user_id=$1 AND id = ANY($2::uuid[]) AND NOT fixed', [userId, [...move]]);
  const again = { from, to, ids: [...move], fromToday: true, noFix: true };
  await (inner ? placeTasks(userId, again) : autoPlaceTasks(userId, again));
  return move.size;
}

router.post('/auto-place', async (req, res) => {
  const body = parse(z.object({ from: zDate.optional(), to: zDate.optional(), ids: z.array(z.string().uuid()).max(200).optional(), replan: z.boolean().optional() }), req.body);
  res.json(await autoPlaceTasks(req.session.userId, { ...body, fix: !body.ids?.length }));
});

export default router;
, '') = bare.title
      )`, [req.session.userId]);
  const from = isValidDate(req.query.from) ? String(req.query.from) : null;
  const to = isValidDate(req.query.to) ? String(req.query.to) : null;
  const params = [req.session.userId];
  let where = 'user_id=$1';
  if (from) where += ` AND due_date >= $${params.push(from)}`;
  if (to) where += ` AND due_date <= $${params.push(to)}`;
  if (req.query.open === '1') where += " AND (completed=false OR title LIKE '% 숙제 없음')";
  if (typeof req.query.project === 'string') where += ` AND project_id = $${params.push(req.query.project)}`;
  if (req.query.all !== '1') where += ' AND NOT dropped';
  res.json(await many(`SELECT * FROM tasks WHERE ${where} ORDER BY abs(due_date - (now() AT TIME ZONE 'Asia/Seoul')::date), due_date, start_time NULLS LAST, created_at LIMIT 1000`, params));
});

/** What happened at each planned time (done, X, moved, late), newest first. */
router.get('/checks', async (req, res) => {
  const from = isValidDate(req.query.from) ? String(req.query.from) : addDays(todayKST(), -13);
  const to = isValidDate(req.query.to) ? String(req.query.to) : todayKST();
  res.json(await many(`SELECT id, task_id, title, date::text AS date, start_time, end_time, result, note, created_at FROM task_checks
    WHERE user_id=$1 AND date BETWEEN $2 AND $3 ORDER BY date DESC, start_time NULLS LAST, created_at`, [req.session.userId, from, to]));
});

/** Why a task was not done at its time (asked on the kiosk when its time ends): kept with its X, and the parents hear it. */
/* "나중에" on the kiosk start pop: the task stays as it is, the parents are told why */
router.post('/checks/later', async (req, res) => {
  const b = parse(z.object({ task_id: z.string().uuid(), reason: zText(200).min(1, '사유를 적어 주세요.') }), req.body);
  const t = await one(`SELECT id, title, start_time FROM tasks WHERE id=$1 AND user_id=$2`, [b.task_id, req.session.userId]);
  if (!t) throw notFound('할 일을 찾을 수 없어요.');
  const { notify } = await import('../lib/push.js');
  void notify(req.session.userId, 'parents', { title: '할 일 나중에', body: `${t.start_time ? String(t.start_time).slice(0, 5) : ''} ${t.title} · ${b.reason.trim()}`.trim(), tag: `tl-${t.id}` }).catch(() => undefined);
  res.json({ ok: true });
});

router.post('/checks/reason', async (req, res) => {
  const b = parse(z.object({ task_id: z.string().uuid(), reason: zText(200).min(1, '사유를 적어 주세요.') }), req.body);
  const t = await one(`SELECT id, title, due_date::text AS date, start_time, duration_minutes FROM tasks WHERE id=$1 AND user_id=$2`, [b.task_id, req.session.userId]);
  if (!t) throw notFound('할 일을 찾을 수 없어요.');
  const reason = b.reason.trim();
  const kept = await one(`UPDATE task_checks SET note=$3 WHERE id = (SELECT id FROM task_checks WHERE user_id=$1 AND task_id=$2 AND result='missed' ORDER BY created_at DESC LIMIT 1) RETURNING id`, [req.session.userId, t.id, reason]);
  if (!kept) {
    let end = null;
    if (t.start_time) { const [h, m] = String(t.start_time).split(':').map(Number); const e = h * 60 + m + Number(t.duration_minutes || 0); end = `${String(Math.floor((e % 1440) / 60)).padStart(2, '0')}:${String(e % 60).padStart(2, '0')}`; }
    await exec(`INSERT INTO task_checks(id, user_id, task_id, title, date, start_time, end_time, result, note) VALUES($1,$2,$3,$4,$5,$6,$7,'missed',$8) ON CONFLICT DO NOTHING`, [uuid(), req.session.userId, t.id, t.title, t.date, t.start_time, end, reason]);
  }
  const { notify } = await import('../lib/push.js');
  await notify(req.session.userId, 'parents', { title: '할 일 못 함', body: `${t.start_time ?? ''} ${t.title} · ${reason}`.trim(), tag: `tr-${t.id}` });
  res.json({ ok: true });
});

// Other open devices (planner, pad, phone) refresh as soon as something here changes.
router.use((req, res, next) => {
  if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 400 && req.session?.userId) emit(req.session.userId, { type: 'changed' }); });
  next();
});

router.post('/', async (req, res) => {
  const b = parse(taskSchema, req.body);
  await checkLinks(req.session.userId, b);
  await checkOrder(req.session.userId, null, b.after_ids);
  const duplicate = await one(
    `SELECT * FROM tasks WHERE user_id=$1 AND title=$2 AND description=$3 AND due_date=$4
      AND start_time IS NOT DISTINCT FROM $5::text AND duration_minutes=$6 AND category=$7 AND completed=$8 AND priority=$9
      AND project_id IS NOT DISTINCT FROM $10::uuid AND assessment_id IS NOT DISTINCT FROM $11::uuid
      AND deadline IS NOT DISTINCT FROM $12::date AND recurrence IS NOT DISTINCT FROM $13::text
      AND subtasks=$14::jsonb AND all_day=$15
      AND material_page_from IS NOT DISTINCT FROM $16::int AND material_page_to IS NOT DISTINCT FROM $17::int
      AND material_id IS NOT DISTINCT FROM $18::uuid AND COALESCE(material_ids, ARRAY[]::uuid[]) = $19::uuid[]
      AND COALESCE(material_range, '') = $20 LIMIT 1`,
    [req.session.userId, b.title, b.description, b.due_date, b.all_day ? null : b.start_time, b.duration_minutes, b.category, b.completed, b.priority, b.project_id, b.assessment_id, b.deadline, b.recurrence, JSON.stringify(b.subtasks), b.all_day, b.material_page_from, b.material_page_to, b.material_id, [...new Set([...(b.material_ids ?? []), ...(b.material_id ? [b.material_id] : [])])], b.material_range],
  );
  if (duplicate) return res.json(duplicate);
  let row = await one(
    `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,completed,priority,project_id,assessment_id,deadline,recurrence,subtasks,all_day,material_id,material_page_from,material_page_to,material_ids,material_range,fixed,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,now(),now()) RETURNING *`,
    [uuid(), req.session.userId, b.title, b.description, b.due_date, b.all_day ? null : b.start_time, b.duration_minutes, b.category, b.completed, b.priority, b.project_id, b.assessment_id, b.deadline, b.recurrence, JSON.stringify(b.subtasks), b.all_day, b.material_id, b.material_page_from, b.material_page_to, [...new Set([...(b.material_ids ?? []), ...(b.material_id ? [b.material_id] : [])])], b.material_range, Boolean(b.fixed && b.start_time && !b.all_day)],
  );
  if (row && b.after_ids.length) row = await one('UPDATE tasks SET after_ids=$2 WHERE id=$1 RETURNING *', [row.id, [...new Set(b.after_ids)]]);
  // Undoing the deletion of a repeating-homework day puts it back as that day of the routine.
  const rid = typeof req.body?.routine_id === 'string' && /^[0-9a-f-]{36}$/i.test(req.body.routine_id) ? req.body.routine_id : null;
  if (rid && row && await one('SELECT 1 FROM task_routines WHERE id=$1 AND user_id=$2', [rid, req.session.userId])) {
    await exec('UPDATE tasks SET routine_id=$2 WHERE id=$1', [row.id, rid]);
    await exec('DELETE FROM routine_task_skips WHERE routine_id=$1 AND due_date=$2 AND material_key=$3', [rid, b.due_date, b.material_id ?? '']);
    row.routine_id = rid;
  }
  // 관리형: a new task without a time gets one at once, in the next free period before it is due
  if (row && !row.start_time && !row.all_day && withDefaults(userSettings(await getUser(req.session.userId))).managed?.on) {
    await autoPlaceTasks(req.session.userId, { from: todayKST(), to: b.due_date && b.due_date > todayKST() ? b.due_date : todayKST(), ids: [row.id], fromToday: true }).catch(() => undefined);
    const fresh = await one('SELECT * FROM tasks WHERE id=$1', [row.id]);
    if (fresh) return res.status(201).json(fresh);
  }
  res.status(201).json(row);
});

/** "쎈 31–50쪽", "p.31~50", "1–5, 8–10쪽", "50쪽까지": the pages a task title names, with the book's own name left out. */
export function pagesInTitle(/** @type {string} */ title, /** @type {string[]} */ skip = []) {
  let t = ` ${title} `;
  for (const k of skip) if (k) t = t.split(k).join(' ');
  t = t.replace(/\d+\s*교시|\d+\s*월|\d+\s*일|\d+\s*분|\d{1,2}:\d{2}/g, ' ');
  const parts = [...t.matchAll(/(?:p\.?\s*)?(\d{1,4})\s*[–\-~]\s*(?:p\.?\s*)?(\d{1,4})/gi)].map((m) => ({ from: Number(m[1]), to: Number(m[2]) })).filter((r) => r.to >= r.from);
  const rest = t.replace(/(?:p\.?\s*)?\d{1,4}\s*[–\-~]\s*(?:p\.?\s*)?\d{1,4}/gi, ' ');
  for (const m of rest.matchAll(/(?:p\.?\s*(\d{1,4}))|(?:(\d{1,4})\s*(?:쪽|페이지|p\b|회))/gi)) { const n = Number(m[1] ?? m[2]); parts.push({ from: n, to: n }); }
  if (!parts.length) return null;
  const from = parts[0].from, to = Math.max(...parts.map((r) => r.to));
  if (from < 1 || to > 5000) return null;
  const text = parts.length > 1 ? `${parts.map((r) => (r.from === r.to ? `${r.to}` : `${r.from}–${r.to}`)).join(', ')}쪽` : '';
  return { from, to, text };
}

router.patch('/:id', async (req, res) => {
  const patch = parse(patchSchema, req.body);
  const before = await one('SELECT * FROM tasks WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!before) throw notFound('할 일을 찾을 수 없어요.');
  await checkLinks(req.session.userId, { ...before, ...patch });
  if (patch.after_ids) { patch.after_ids = [...new Set(patch.after_ids)]; await checkOrder(req.session.userId, req.params.id, patch.after_ids); }
  // homework in order: what comes first must be done before this one is
  if (patch.completed && !before.completed) {
    const wait = await many('SELECT title FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[]) AND NOT completed ORDER BY due_date, start_time NULLS LAST', [req.session.userId, patch.after_ids ?? before.after_ids ?? []]);
    if (wait.length) throw conflict(`먼저 끝낼 일이 있어요: ${wait.map((w) => w.title).join(', ')}`);
  }
  // pages typed into a renamed book task ("쎈 31–50쪽") are what it covers now (a mistyped homework fixed by its title)
  let pagesFixed = false;
  if (typeof patch.title === 'string' && patch.title !== before.title && before.material_id
    && (patch.material_page_from === undefined || patch.material_page_from === before.material_page_from) && (patch.material_page_to === undefined || patch.material_page_to === before.material_page_to)) {
    const mt = await one('SELECT title, pages_total FROM materials WHERE id=$1 AND user_id=$2', [before.material_id, req.session.userId]);
    const got = pagesInTitle(patch.title, [mt?.title, (before.title || '').split(' · ')[0]].filter(Boolean));
    if (got && (!mt?.pages_total || got.to <= mt.pages_total + 50) && (got.from !== before.material_page_from || got.to !== before.material_page_to)) {
      if (got.from === got.to && /까지/.test(patch.title) && before.material_page_from != null && before.material_page_from <= got.to) got.from = before.material_page_from;
      patch.material_page_from = got.from; patch.material_page_to = got.to; patch.material_range = got.text;
      pagesFixed = true;
    }
  }
  if (patch.all_day) patch.start_time = null;
  // a task without a time is not kept at one
  if (patch.start_time === null || patch.all_day) patch.fixed = false;
  const { sql, values, count } = buildSet(patch, 3, ['material_ids', 'after_ids']);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  const row = await one(`UPDATE tasks SET ${sql}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, req.session.userId, ...values]);
  if (!row) throw notFound('할 일을 찾을 수 없어요.');
  // the latest homework of that book: the next one starts after the fixed page
  if (pagesFixed && row.material_page_to != null) {
    await exec(`UPDATE homework_series SET page_to=$3, last_title=$4 WHERE user_id=$1 AND material_id=$2
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.user_id=$1 AND t.material_id=$2 AND t.id<>$5 AND t.material_page_to IS NOT NULL AND (t.due_date > $6::date OR (t.due_date = $6::date AND t.created_at > $7)))`,
      [req.session.userId, row.material_id, row.material_page_to, row.title, row.id, row.due_date, row.created_at]).catch(() => undefined);
  }
  // done: how long it really took sets the next ones a little (반복 숙제)
  if (patch.completed && !before.completed) { const { learnPace } = await import('../lib/pace.js'); void learnPace(req.session.userId, row.id, 'done'); }
  // A finished task for a book ("쎈 수학 p.31–50") moves the book's page forward.
  if (row.material_id && row.completed && !before.completed) {
    const { progressFromTask } = await import('./materials.js');
    await progressFromTask(req.session.userId, row).catch(() => undefined);
  }
  // Completing a repeating task schedules its next occurrence (once).
  let next = null;
  if (row.recurrence && row.completed && !before.completed) {
    const date = nextOccurrence(row.due_date, row.recurrence);
    const exists = await one('SELECT id FROM tasks WHERE user_id=$1 AND title=$2 AND recurrence=$3 AND due_date=$4', [req.session.userId, row.title, row.recurrence, date]);
    if (!exists) {
      next = await one(
        `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,priority,project_id,assessment_id,recurrence,subtasks,all_day,fixed,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now(),now()) RETURNING *`,
        [uuid(), req.session.userId, row.title, row.description, date, row.start_time, row.duration_minutes, row.category, row.priority, row.project_id, row.assessment_id, row.recurrence,
          JSON.stringify((row.subtasks || []).map((/** @type {any} */ s) => ({ ...s, done: false }))), row.all_day, Boolean(row.fixed && row.start_time)],
      );
    }
  }
  res.json(next ? { ...row, next } : row);
});

router.delete('/:id', async (req, res) => {
  const userId = req.session.userId;
  const task = await one('SELECT id, routine_id, due_date::text AS due_date, material_id, routine_item FROM tasks WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  if (!task) throw notFound('할 일을 찾을 수 없어요.');
  if (task.routine_id) {
    // A deliberate deletion is different from an interrupted generation:
    // remember this exact routine/day/book so the next list refresh won't recreate it.
    await exec(
      `INSERT INTO routine_task_skips(routine_id, due_date, material_key)
       VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
      [task.routine_id, task.due_date, task.routine_item ? `item:${task.routine_item}` : task.material_id ?? ''],
    );
  }
  await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  res.json({ ok: true });
});

/* 반복 숙제 ------------------------------------------------------------------- */
const routineSchema = z.object({
  title: zTitle(120, '숙제'),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1, '요일을 하나 이상 골라 주세요.').max(7),
  duration_minutes: z.number().int().min(5).max(600).default(30),
  category: zText(30).default('숙제'),
  material_id: z.string().uuid().nullable().optional(),
  material_ids: z.array(z.string().uuid()).max(20).optional(),
  vocab_book_id: z.string().uuid().nullable().optional(),
  after_routine_ids: z.array(z.string().uuid()).max(10).optional(),
  start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
});

router.get('/routines', async (req, res) => {
  res.json(await many(`SELECT r.id, r.title, r.weekdays, r.duration_minutes, r.category, r.material_ids, r.vocab_book_id, r.after_routine_ids, r.book_minutes, r.start_time, r.start_times, r.day_minutes, r.items,
      COALESCE((SELECT json_agg(json_build_object('id', m.id, 'title', m.title) ORDER BY m.title) FROM materials m WHERE m.id = ANY(r.material_ids)), '[]') AS books,
      COALESCE((SELECT array_agg(m.title ORDER BY m.title) FROM materials m WHERE m.id = ANY(r.material_ids)), '{}') AS material_titles
    FROM task_routines r WHERE r.user_id=$1 ORDER BY r.created_at`, [req.session.userId]));
});

router.post('/routines', async (req, res) => {
  const b = parse(routineSchema, req.body);
  const n = Number((await one('SELECT count(*)::int AS c FROM task_routines WHERE user_id=$1', [req.session.userId]))?.c || 0);
  if (n >= 30) throw badRequest('반복 숙제는 30개까지 만들 수 있어요.');
  // a 단어장's homework is its daily round (no book pages)
  if (b.vocab_book_id && !(await one('SELECT 1 FROM vocab_books WHERE id=$1 AND user_id=$2', [b.vocab_book_id, req.session.userId]))) throw badRequest('단어장을 찾을 수 없어요.');
  const books = b.vocab_book_id ? [] : await ownBooks(req.session.userId, [...(b.material_ids ?? []), ...(b.material_id ? [b.material_id] : [])]);
  const row = await one(
    'INSERT INTO task_routines(id,user_id,title,weekdays,duration_minutes,category,material_id,material_ids,vocab_book_id,start_time) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, title, weekdays, duration_minutes, category, material_ids, vocab_book_id, start_time',
    [uuid(), req.session.userId, b.title, [...new Set(b.weekdays)].sort(), b.duration_minutes, b.category || '숙제', books[0] ?? null, books, b.vocab_book_id ?? null, b.start_time ?? null],
  );
  if (row && b.after_routine_ids?.length) {
    const own = await many('SELECT id FROM task_routines WHERE user_id=$1 AND id = ANY($2::uuid[])', [req.session.userId, b.after_routine_ids]);
    await exec('UPDATE task_routines SET after_routine_ids=$2 WHERE id=$1', [row.id, own.map((r) => r.id)]);
    row.after_routine_ids = own.map((r) => r.id);
  }
  const made = await ensureRoutineTasks(req.session.userId);
  res.status(201).json({ ...row, made });
});

/** The books (자료) of a 반복 숙제: each day gets one task per book; days not yet filled in are remade. */
async function ownBooks(/** @type {string} */ userId, /** @type {string[]} */ ids) {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return [];
  const rows = await many('SELECT id FROM materials WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, uniq]);
  if (rows.length !== uniq.length) throw badRequest('연결할 책을 찾을 수 없어요.');
  return uniq;
}
router.patch('/routines/:id', async (req, res) => {
  const userId = req.session.userId;
  const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '시간을 확인해 주세요.');
  const b = parse(z.object({
    material_ids: z.array(z.string().uuid()).max(20).optional(), material_id: z.string().uuid().nullable().optional(), after_routine_ids: z.array(z.string().uuid()).max(10).optional(), book_minutes: z.record(z.string().uuid(), zInt(5, 300)).optional(),
    title: zText(120).optional(), duration_minutes: zInt(5, 600).optional(), start_time: hm.nullable().optional(),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1, '요일을 하나 이상 골라 주세요.').max(7).optional(),
    items: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]{4,40}$/i), title: zText(60).min(1, '숙제 이름을 적어 주세요.'), minutes: zInt(5, 600), after: z.string().nullable().optional(), pos: z.enum(['first', 'last']).nullable().optional() })).max(15).optional(),
    start_times: z.record(z.string().regex(/^[0-6]$/), hm).optional(), day_minutes: z.record(z.string().regex(/^[0-6]$/), zInt(5, 600)).optional(),
  }), req.body);
  // the days of a 반복 숙제: a day taken off loses its coming (untouched) homework; a day added gets it
  if (b.weekdays) {
    const days = [...new Set(b.weekdays)].sort();
    const r = await one('UPDATE task_routines SET weekdays=$3 WHERE id=$1 AND user_id=$2 RETURNING *', [req.params.id, userId, days]);
    if (!r) throw notFound('반복 숙제를 찾을 수 없어요.');
    await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND NOT completed AND due_date >= $3::date AND material_page_to IS NULL
      AND NOT (EXTRACT(DOW FROM due_date)::int = ANY($4::int[]))
      AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)`, [userId, r.id, todayKST(), days]);
    const { ensureRoutineTasks } = await import('../lib/routines.js');
    await ensureRoutineTasks(userId);
    if (!b.items && b.title === undefined && b.duration_minutes === undefined && b.start_time === undefined && !b.start_times && !b.day_minutes && !b.book_minutes && b.material_ids === undefined && !b.after_routine_ids) return res.json(r);
  }
  // homeworks by name inside one 반복 숙제 (학원 숙제 여러 개): the coming days follow
  if (b.items) {
    const r = await one('UPDATE task_routines SET items=$3 WHERE id=$1 AND user_id=$2 RETURNING *', [req.params.id, userId, JSON.stringify(b.items)]);
    if (!r) throw notFound('반복 숙제를 찾을 수 없어요.');
    const keep = b.items.map((x) => x.id);
    await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND routine_item IS NOT NULL AND NOT (routine_item = ANY($3::text[])) AND NOT completed AND due_date >= $4::date`, [userId, r.id, keep, todayKST()]);
    for (const it of b.items) {
      await exec(`UPDATE tasks SET title=$4, duration_minutes=$5, updated_at=now() WHERE user_id=$1 AND routine_id=$2 AND routine_item=$3 AND NOT completed AND due_date >= $6::date`, [userId, r.id, it.id, `${r.title} · ${it.title}`, it.minutes, todayKST()]);
    }
    // the plain task of the day (no books, no named homework) gives way to the named ones
    if (b.items.length && !(r.material_ids ?? []).length) await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND routine_item IS NULL AND material_id IS NULL AND NOT completed AND due_date >= $3::date`, [userId, r.id, todayKST()]);
    const { ensureRoutineTasks } = await import('../lib/routines.js');
    await ensureRoutineTasks(userId);
    // the order changed: the coming homeworks are placed again in that order
    const open = await many(`SELECT id FROM tasks WHERE user_id=$1 AND routine_id=$2 AND routine_item IS NOT NULL AND NOT completed AND due_date >= $3::date`, [userId, r.id, todayKST()]);
    if (open.length) {
      await exec(`UPDATE tasks SET start_time=NULL, notified_at=NULL, updated_at=now() WHERE id = ANY($1::uuid[])`, [open.map((t) => t.id)]);
      await autoPlaceTasks(userId, { from: todayKST(), to: addDays(todayKST(), 13), ids: open.map((t) => t.id), fromToday: true }).catch(() => undefined);
    }
    if (b.title === undefined && b.duration_minutes === undefined && b.start_time === undefined && !b.start_times && !b.day_minutes && !b.book_minutes && b.material_ids === undefined && !b.after_routine_ids) return res.json(r);
  }
  // the times of a 반복 숙제 (how long, when; per weekday): the coming days follow
  if (b.title !== undefined || b.duration_minutes !== undefined || b.start_time !== undefined || b.start_times || b.day_minutes) {
    const r = await one(`UPDATE task_routines SET title=COALESCE($3, title), duration_minutes=COALESCE($4, duration_minutes),
        start_time=CASE WHEN $5::boolean THEN $6 ELSE start_time END, start_times=COALESCE($7::jsonb, start_times), day_minutes=COALESCE($8::jsonb, day_minutes)
      WHERE id=$1 AND user_id=$2 RETURNING *`,
    [req.params.id, userId, b.title?.trim() || null, b.duration_minutes ?? null, b.start_time !== undefined, b.start_time ?? null, b.start_times ? JSON.stringify(b.start_times) : null, b.day_minutes ? JSON.stringify(b.day_minutes) : null]);
    if (!r) throw notFound('반복 숙제를 찾을 수 없어요.');
    const { routineMinutes, routineStart } = await import('../lib/routines.js');
    const open = await many(`SELECT id, due_date::text AS d, material_id, routine_item FROM tasks WHERE user_id=$1 AND routine_id=$2 AND NOT completed AND due_date >= $3::date`, [userId, r.id, todayKST()]);
    const perDay = new Map();
    for (const t of open) perDay.set(t.d, (perDay.get(t.d) ?? 0) + 1);
    for (const t of open) {
      const wd = new Date(`${t.d}T12:00:00Z`).getUTCDay();
      await exec(`UPDATE tasks SET duration_minutes=$2, start_time=$3, fixed=($3::text IS NOT NULL), title=CASE WHEN $4::text IS NULL THEN title ELSE regexp_replace(title, '^[^·]*', $4 || ' ') END, updated_at=now() WHERE id=$1`,
        [t.id, t.routine_item ? (Number((r.items ?? []).find((/** @type {any} */ x) => x.id === t.routine_item)?.minutes) || routineMinutes(r, wd)) : routineMinutes(r, wd, t.material_id ?? undefined), perDay.get(t.d) > 1 ? null : routineStart(r, wd), b.title?.trim() && b.title.trim() !== '' ? b.title.trim() : null]);
    }
    if (!b.book_minutes && b.material_ids === undefined && b.material_id === undefined && !b.after_routine_ids) return res.json(r);
  }
  // each book's own time (one 학원, several homeworks of different lengths): the coming days follow
  if (b.book_minutes) {
    const r = await one('UPDATE task_routines SET book_minutes=$3 WHERE id=$1 AND user_id=$2 RETURNING id, duration_minutes', [req.params.id, userId, JSON.stringify(b.book_minutes)]);
    if (!r) throw notFound('반복 숙제를 찾을 수 없어요.');
    for (const [mid, m] of Object.entries(b.book_minutes)) {
      await exec(`UPDATE tasks SET duration_minutes=$4, start_time=NULL, updated_at=now() WHERE user_id=$1 AND routine_id=$2 AND material_id=$3 AND NOT completed AND due_date >= $5::date AND duration_minutes <> $4`, [userId, req.params.id, mid, m, todayKST()]);
    }
    if (b.material_ids === undefined && b.material_id === undefined && !b.after_routine_ids) return res.json({ id: req.params.id, book_minutes: b.book_minutes });
  }
  // which 반복 숙제 come first (not itself, and not one that already waits for this one)
  if (b.after_routine_ids) {
    const mine = await one('SELECT id FROM task_routines WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
    if (!mine) throw notFound('반복 숙제를 찾을 수 없어요.');
    const own = await many('SELECT id, after_routine_ids FROM task_routines WHERE user_id=$1 AND id = ANY($2::uuid[]) AND id <> $3', [userId, b.after_routine_ids, req.params.id]);
    if (own.some((r) => (r.after_routine_ids ?? []).includes(req.params.id))) throw badRequest('서로를 먼저 할 숙제로 정할 수 없어요.');
    await exec('UPDATE task_routines SET after_routine_ids=$2 WHERE id=$1', [req.params.id, own.map((r) => r.id)]);
    // days already made follow the new order
    await exec(`UPDATE tasks SET after_ids='{}' WHERE user_id=$1 AND routine_id=$2 AND NOT completed`, [userId, req.params.id]);
    await ensureRoutineTasks(userId);
    if (b.material_ids === undefined && b.material_id === undefined) return res.json({ id: req.params.id, after_routine_ids: own.map((r) => r.id) });
  }
  const books = await ownBooks(userId, b.material_ids ?? (b.material_id ? [b.material_id] : []));
  const row = await setRoutineBooks(userId, req.params.id, books);
  if (!row) throw notFound('반복 숙제를 찾을 수 없어요.');
  res.json(row);
});

router.delete('/routines/:id', async (req, res) => {
  const userId = req.session.userId;
  if (!(await one('SELECT 1 FROM task_routines WHERE id=$1 AND user_id=$2', [req.params.id, userId]))) throw notFound('반복 숙제를 찾을 수 없어요.');
  // Upcoming, unfinished tasks it made go with it; done ones stay as history.
  await exec('DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND completed=false AND due_date >= $3', [userId, req.params.id, todayKST()]);
  await exec('DELETE FROM task_routines WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  res.json({ ok: true });
});

/** Move open tasks to another day in one go (default: tomorrow). Without ids: everything overdue or due today. */
router.post('/postpone', async (req, res) => {
  const body = parse(z.object({ ids: z.array(z.string().uuid()).max(200).optional(), to: zDate.optional() }), req.body);
  const today = todayKST(withDefaults(userSettings(await getUser(req.session.userId))).dayResetHour);
  const to = body.to ?? addDays(today, 1);
  if (to <= today) throw badRequest('오늘 이후 날짜로만 미룰 수 있어요.');
  const params = /** @type {unknown[]} */ ([req.session.userId, to, today]);
  const which = body.ids?.length ? `id = ANY($${params.push(body.ids)}::uuid[])` : 'due_date <= $3::date';
  // moving by hand is kept on record too (never a quiet delay)
  await exec(`INSERT INTO task_checks(id, user_id, task_id, title, date, start_time, end_time, result, note)
    SELECT gen_random_uuid(), user_id, id, title, due_date, start_time, NULL, 'moved', $${params.length + 1}
    FROM tasks WHERE user_id=$1 AND completed=false AND ${which} AND due_date < $2::date ON CONFLICT DO NOTHING`, [...params, `${to}로 미룸`]);
  const n = await exec(
    `UPDATE tasks SET due_date=$2, start_time=NULL, updated_at=now() WHERE user_id=$1 AND completed=false AND ${which} AND due_date < $2::date`,
    params,
  );
  res.json({ ok: true, moved: n, to });
});

/**
 * Auto-place unscheduled open tasks into free time.
 * Considers tasks due between `from` and `to` (default: today … +6 days).
 */
/**
 * Put untimed open tasks into free time. Routine tasks (반복 숙제) only ever go on their own day.
 * @param {string} userId
 * @param {{ from?: string, to?: string, ids?: string[], whole?: boolean, replan?: boolean, fromToday?: boolean, noFix?: boolean, fix?: boolean }} body
 */
export function autoPlaceTasks(/** @type {string} */ userId, /** @type {Parameters<typeof placeTasks>[1]} */ body) {
  // one placing at a time per student: two at once would both see the same free time and put two tasks in it
  const prev = placing.get(userId) ?? Promise.resolve();
  const p = prev.catch(() => undefined).then(() => placeTasks(userId, body));
  const tail = p.catch(() => undefined);
  placing.set(userId, tail);
  void tail.then(() => { if (placing.get(userId) === tail) placing.delete(userId); });
  return p;
}
/** @type {Map<string, Promise<unknown>>} */
const placing = new Map();

/**
 * @param {string} userId
 * @param {{ from?: string, to?: string, ids?: string[], whole?: boolean, replan?: boolean, fromToday?: boolean, noFix?: boolean, fix?: boolean }} body
 */
async function placeTasks(userId, body) {
  const today = todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);
  const from = body.from && body.from > today ? body.from : today;
  const to = body.to ?? addDays(from, 6);
  if (to < from || to > addDays(from, 31)) throw badRequest('기간은 최대 한 달까지 고를 수 있어요.');
  const params = /** @type {unknown[]} */ ([userId, from, to]);
  let extra = '';
  if (body.ids?.length) extra = ` AND id = ANY($${params.push(body.ids)}::uuid[])`;
  // 다시 배치: times already given to open tasks in the window are taken back first, so everything is laid out afresh.
  // What is happening right now or already past today keeps its time.
  if (body.replan && !body.ids?.length) {
    const now = new Date(Date.now() + 9 * 3600e3);
    const hm = `${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}`;
    await exec(
      `UPDATE tasks SET start_time=NULL, updated_at=now()
        WHERE user_id=$1 AND completed=false AND NOT all_day AND start_time IS NOT NULL
          AND due_date BETWEEN $2::date AND $3::date AND (due_date > $4::date OR start_time > $5) AND (NOT fixed OR vocab_book_id IS NOT NULL OR routine_id IN (SELECT id FROM task_routines WHERE user_id=$1 AND start_time IS NULL AND (start_times IS NULL OR start_times::text = '{}')))`,
      [userId, from, to, todayKST(), hm]);
    // what was set earlier today and is over without being done (not the book open right now) is placed again from now
    await exec(
      `UPDATE tasks SET start_time=NULL, updated_at=now()
        WHERE user_id=$1 AND completed=false AND NOT all_day AND NOT fixed AND start_time IS NOT NULL AND due_date = $2::date
          AND start_time <= $3::time AND start_time + make_interval(mins => COALESCE(duration_minutes, 30)) <= $3::time
          AND start_time + make_interval(mins => COALESCE(duration_minutes, 30)) > start_time
          AND (material_id IS NULL OR material_id NOT IN (SELECT material_id FROM material_sessions WHERE user_id=$1 AND ended_at IS NULL AND material_id IS NOT NULL))`,
      [userId, todayKST(), hm]).catch(() => undefined);
  }
  // A task that was split into "(1/2)" "(2/2)" before is joined back into one before placing again,
  // so it goes into one sitting whenever a long enough free time exists now (and is split again only if not).
  if (!body.ids?.length) {
    const parts = await many(
      `SELECT id, title, duration_minutes, due_date::text AS due_date, deadline, COALESCE(deadline, due_date)::text AS deadline_day, category, project_id, assessment_id, routine_id, material_id, routine_item, created_at
         FROM tasks WHERE user_id=$1 AND completed=false AND title ~ '\\s\\(\\d+/\\d+\\)$'
          AND due_date >= $2::date - 14 ORDER BY created_at`, [userId, from]);
    /** @type {Map<string, any[]>} */
    const groups = new Map();
    for (const t of parts) {
      const base = String(t.title).replace(/\s*\(\d+\/\d+\)$/, '');
      // Pieces of a repeating homework belong to one day of it (its deadline), so pieces of different days are not joined.
      const k = [base, t.category, t.project_id ?? '', t.assessment_id ?? '', t.routine_id ? `${t.routine_id}|${t.material_id ?? ''}|${t.routine_item ?? ''}|${t.deadline_day ?? t.due_date}` : ''].join('|');
      groups.set(k, [...(groups.get(k) ?? []), { ...t, base }]);
    }
    for (const list of groups.values()) {
      if (list.length < 2) {
        // A piece left on its own (its sibling deleted) is simply the task again.
        const t = list[0];
        const done = await one(`SELECT 1 FROM tasks WHERE user_id=$1 AND completed AND regexp_replace(title, '\\s*\\(\\d+/\\d+\\)$', '')=$2 LIMIT 1`, [userId, t.base]);
        if (!done) await exec('UPDATE tasks SET title=$2, updated_at=now() WHERE id=$1 AND user_id=$3', [t.id, t.base, userId]);
        continue;
      }
      const [first, ...rest] = list;
      const minutes = list.reduce((a, t) => a + Number(t.duration_minutes || 0), 0);
      const due = list.map((t) => t.due_date).sort()[0];
      await exec('UPDATE tasks SET title=$2, duration_minutes=$3, start_time=NULL, due_date=$4, updated_at=now() WHERE id=$1 AND user_id=$5', [first.id, first.base, minutes, due, userId]);
      await exec('DELETE FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, rest.map((t) => t.id)]);
    }
  }
  // Untimed tasks in the window, plus overdue ones from the last two weeks (those go in as soon as possible).
  // A day's share of a split (분량 나누기) stays on its own day, like repeating homework: only its time is chosen.
  const tasks = await many(
    `SELECT *, (CASE WHEN COALESCE(deadline, due_date) < $2::date THEN $3::date ELSE COALESCE(deadline, due_date) END)::text AS due_date, deadline::text AS deadline_text, CASE WHEN routine_id IS NOT NULL OR (kind='split' AND due_date >= $2::date) THEN due_date::text END AS only_on,
       (COALESCE(deadline, due_date) < $2::date OR EXISTS (SELECT 1 FROM task_checks c WHERE c.task_id=tasks.id AND c.result='moved')) AS late
     FROM tasks WHERE user_id=$1 AND completed=false AND start_time IS NULL AND NOT all_day AND due_date BETWEEN $2::date - 14 AND $3${extra}`,
    params,
  );
  if (!tasks.length) {
    const moved = body.noFix || !(body.replan || body.fix) ? 0 : await fixOverlaps(userId, from, to, null, true).catch(() => 0);
    return { placed: [], unplaced: [], remaining: {}, message: moved ? `겹친 할 일 ${moved}개를 빈 시간으로 옮겼어요.` : '시간을 정할 할 일이 없어요.' };
  }
  // 반복 숙제 linked to a 학원 may move to a later day, up to the day before its next class
  if (tasks.some((/** @type {any} */ t) => t.routine_id && t.only_on)) {
    const links = await many(`SELECT l.routine_id, e.weekday, e.title FROM academy_homework_links l JOIN recurring_events e ON e.id=l.academy_event_id AND e.user_id=l.user_id WHERE l.user_id=$1`, [userId]).catch(() => []);
    /** @type {Map<string, Set<number>>} */
    const classDays = new Map();
    /** @type {Map<string, string>} the 학원 each homework belongs to (two of one 학원 are not put back to back) */
    const academyOf = new Map();
    for (const l of links) { classDays.set(l.routine_id, (classDays.get(l.routine_id) ?? new Set()).add(Number(l.weekday))); academyOf.set(l.routine_id, String(l.title || '').trim()); }
    for (const t of /** @type {any[]} */ (tasks)) {
      if (t.routine_id && academyOf.get(t.routine_id)) t.group = academyOf.get(t.routine_id);
      const days = t.routine_id && t.only_on ? classDays.get(t.routine_id) : null;
      if (!days?.size) continue;
      for (let i = 1; i <= 14; i++) {
        const d = addDays(t.only_on, i);
        if (days.has(new Date(`${d}T12:00:00Z`).getUTCDay())) { t.move_by = addDays(d, -1); break; }
      }
      if (t.move_by && t.move_by < t.only_on) t.move_by = null;
      // and from the day after the class that gave it (the homework is done any day in between)
      for (let i = 0; i <= 14; i++) {
        const d = addDays(t.only_on, -i);
        if (days.has(new Date(`${d}T12:00:00Z`).getUTCDay())) { t.move_from = addDays(d, 1); break; }
      }
      if (t.move_from && t.move_by && t.move_from > t.move_by) { t.move_from = null; t.move_by = null; }
    }
  }
  clearBusy(userId);
  const { free: free0, days, breaks } = await busyForRange(userId, from, to);
  // every task is over by 23:50
  const DAY_END = 23 * 60 + 50;
  /** @type {Record<string, [number, number][]>} */
  const free = Object.fromEntries(Object.entries(/** @type {Record<string, [number, number][]>} */ (free0)).map(([d, list]) => [d, list.map(([a, b]) => /** @type {[number, number]} */ ([a, Math.min(b, DAY_END)])).filter(([a, b]) => b > a)]));
  // 매일 고정, the same 교시 every day counted from the last: 단어 last, then the daily homework (매3비 …, 5 days a week
  // or more, not a 학원's) before it in the order they were made; the 교시 before those is kept for 밀린 것
  const daily = (await many(`SELECT r.id FROM task_routines r WHERE r.user_id=$1 AND r.vocab_book_id IS NULL AND cardinality(r.weekdays) >= 5
      AND NOT EXISTS (SELECT 1 FROM academy_homework_links l WHERE l.routine_id=r.id) ORDER BY r.created_at`, [userId]).catch(() => [])).map((r) => String(r.id));
  const hasVocab = (/** @type {any[]} */ (tasks)).some((t) => t.vocab_book_id && t.only_on) || Boolean(await one(`SELECT 1 FROM task_routines WHERE user_id=$1 AND vocab_book_id IS NOT NULL LIMIT 1`, [userId]).catch(() => null));
  for (const t of /** @type {any[]} */ (tasks)) {
    if (t.vocab_book_id && t.only_on) { t.rank = 0; t.move_by = null; t.move_from = null; }
    else if (t.routine_id && t.only_on && daily.includes(String(t.routine_id))) { t.rank = (hasVocab ? 1 : 0) + daily.indexOf(String(t.routine_id)); t.move_by = null; t.move_from = null; }
    else t.rank = null;
    if (t.rank != null) t.late = false;
  }
  // End of each day's classes (homework is placed after it when it can be).
  /** @type {Record<string, number>} */
  const afterByDate = {};
  for (const d of /** @type {any[]} */ (days)) {
    const ends = d.blocks.filter((/** @type {any} */ b) => (b.kind === 'lesson' || b.kind === 'lunch') && !b.cancelled && b.end != null).map((/** @type {any} */ b) => b.end);
    if (ends.length) afterByDate[d.date] = Math.max(...ends);
  }
  // Tasks keep the same 15 minutes between them as other plans do.
  // By default nothing is planned for today: work goes from tomorrow on (what is due today still lands today).
  const settings = withDefaults(userSettings(await getUser(userId)));
  // 다시 배정 with 관리형 periods: today's periods left from now on are used too
  const notBefore = settings.autoPlaceNextDay === false || body.fromToday || (body.replan && settings.managed?.on) ? undefined : addDays(today, 1);
  // homework that needs other homework first: where the already-timed open ones end
  const needs = [...new Set(tasks.flatMap((/** @type {any} */ t) => t.after_ids ?? []))];
  /** @type {Record<string, { date: string, end: number }>} */
  const doneBy = {};
  if (needs.length) {
    for (const p of await many(`SELECT id, due_date::text AS d, start_time, duration_minutes FROM tasks WHERE user_id=$1 AND id = ANY($2::uuid[]) AND NOT completed AND start_time IS NOT NULL`, [userId, needs])) {
      const [h, m] = String(p.start_time).split(':').map(Number);
      doneBy[p.id] = { date: p.d, end: h * 60 + m + Number(p.duration_minutes || 0) };
    }
  }
  // 관리형: the periods' own breaks (and travel time around other plans) are the rest; 5 minutes between one task and the next
  const managedOn = Boolean(settings.managed?.on);
  const periodLen = managedOn ? Math.max(20, ...(settings.managed.times ?? []).map((/** @type {[string, string]} */ [a, b]) => (Number(b.slice(0, 2)) * 60 + Number(b.slice(3, 5))) - (Number(a.slice(0, 2)) * 60 + Number(a.slice(3, 5))))) : 0;
  const periodStarts = managedOn ? (settings.managed.times ?? []).map((/** @type {[string, string]} */ [a]) => Number(a.slice(0, 2)) * 60 + Number(a.slice(3, 5))) : [];
  // 집중도: once there is enough to tell, heavy work goes to the hours focus goes best, light work to the weaker ones
  const { focusHours } = await import('../lib/focusHours.js');
  const fh = await focusHours(userId).catch(() => null);
  const focus = fh?.best ? fh.hours.map((/** @type {any} */ h) => (h.minutes >= 20 ? h.avg : null)) : null;
  // 일요일 22:00–23:50 is the student's own time to catch up: nothing is placed in it
  for (const d of Object.keys(free)) {
    if (new Date(`${d}T12:00:00Z`).getUTCDay() !== 0) continue;
    const a = 22 * 60, b = 23 * 60 + 50;
    free[d] = /** @type {[number, number][]} */ (free[d].flatMap(([x, y]) => (y <= a || x >= b ? [[x, y]] : [...(x < a ? [[x, a]] : []), ...(y > b ? [[b, y]] : [])])));
  }
  const result = autoPlace(/** @type {any[]} */ (tasks), free, { breakMinutes: managedOn ? 5 : 15, notBefore, afterByDate, doneBy, breaks: managedOn ? breaks : undefined, periodLen, periodStarts, focus });
  // Sittings of one task that ended up back to back on the same day are one sitting.
  {
    const toMin = (/** @type {string} */ hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
    /** @type {Map<string, any[]>} */
    const byTask = new Map();
    for (const p of result.placed) byTask.set(p.id, [...(byTask.get(p.id) ?? []), p]);
    /** @type {any[]} */
    const merged = [];
    for (const list of byTask.values()) {
      list.sort((a, b) => a.part - b.part);
      /** @type {any[]} */
      const out = [];
      for (const p of list) {
        const last = out[out.length - 1];
        if (last && last.date === p.date && toMin(last.start_time) + last.minutes === toMin(p.start_time)) last.minutes += p.minutes;
        else out.push({ ...p });
      }
      out.forEach((p, i) => { p.part = i + 1; p.parts = out.length; });
      merged.push(...out);
    }
    result.placed = merged;
  }
  const byId = new Map(tasks.map((t) => [t.id, t]));
  await tx(async (client) => {
    for (const p of result.placed) {
      const t = /** @type {any} */ (byId.get(p.id));
      // 자료함's daily share stays one task: it takes the first slot (whole length) and is never split
      // into "(2/2)" or "(남은 N분)" pieces, which late at night left two tasks for the same book.
      if (body.whole && p.part > 1) continue;
      const title = p.parts > 1 ? `${String(t.title).replace(/\s*\(\d+\/\d+\)$/, '')} (${p.part}/${p.parts})` : t.title;
      if (p.part === 1) {
        // The task itself becomes the first sitting.
        await exec(
          `UPDATE tasks SET deadline=COALESCE(deadline, CASE WHEN due_date<>$1 THEN due_date END), due_date=$1, start_time=$2, duration_minutes=$3, title=$4, fixed=(fixed OR $7::boolean), updated_at=now()
           WHERE id=$5 AND user_id=$6`,
          [p.date, p.start_time, body.whole ? t.duration_minutes : p.minutes, body.whole ? t.title : title, p.id, userId, Boolean(t.rank != null && p.parts === 1)],
          client,
        );
      } else {
        // Further sittings are their own tasks, linked to the same project or 수행평가, due by the same day.
        await exec(
          `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,priority,project_id,assessment_id,deadline,recurrence,subtasks,routine_id,material_id,material_ids,material_page_from,material_page_to,material_range,routine_item,created_at,updated_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL,'[]',$13,$14::uuid,COALESCE($15::uuid[],'{}'::uuid[]),$16,$17,$18,$19,now(),now())`,
          [uuid(), userId, title, t.description ?? '', p.date, p.start_time, p.minutes, t.category || '개인', t.priority ?? 'normal', t.project_id, t.assessment_id, t.deadline_text ?? t.due_date,
            t.routine_id ?? null, t.material_id ?? null, t.material_ids ?? [], t.material_page_from ?? null, t.material_page_to ?? null, t.material_range ?? '', t.routine_item ?? null],
          client,
        );
      }
    }
    // What did not fit before the deadline stays as one untimed task for the rest of the time.
    for (const [id, minutes] of Object.entries(body.whole ? {} : result.remaining)) {
      const t = /** @type {any} */ (byId.get(id));
      const base = String(t.title).replace(/\s*\((\d+\/\d+|남은 \d+분)\)$/, '');
      await exec(
        `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,priority,project_id,assessment_id,deadline,recurrence,subtasks,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,$10,$11,NULL,'[]',now(),now())`,
        [uuid(), userId, `${base} (남은 ${minutes}분)`, t.description ?? '', t.due_date, minutes, t.category || '개인', t.priority ?? 'normal', t.project_id, t.assessment_id, t.deadline_text ?? t.due_date],
        client,
      );
    }
  });
  clearBusy(userId);
  // nothing left on top of anything else (a time kept from before, a length learnt longer): moved to free time
  // asked (다시 배정, 빈 시간에 넣기): everything on top of something moves. Otherwise only what was just placed is
  // checked (it never sits on anything), and the others stay where they are
  if (!body.noFix) await fixOverlaps(userId, from, to, body.replan || body.fix ? null : new Set(result.placed.map((p) => String(p.id))), true).catch(() => undefined);
  const short = Object.keys(result.remaining).length;
  const split = new Set(result.placed.filter((p) => p.parts > 1).map((p) => p.id)).size;
  const tasksPlaced = new Set(result.placed.map((p) => p.id)).size;
  return {
    ...result,
    message: result.placed.length
      ? `${tasksPlaced}개 할 일을 빈 시간에 넣었어요.${split ? ` 긴 일 ${split}개는 여러 번으로 나눴어요.` : ''}${short ? ` ${short}개는 마감 전 빈 시간이 모자라 들어간 만큼만 넣고 남은 시간은 할 일로 남겨 뒀어요.` : ''}${result.unplaced.length ? ` ${result.unplaced.length}개는 마감 전 빈 시간이 없어요.` : ''}`
      : '빈 시간이 부족해 배치하지 못했어요.',
  };
}

/**
 * Whether a timed task could be `len` minutes long where it is, without running into the next plan.
 * @param {string} userId @param {{ id: string, due_date: string, start_time: string }} t @param {number} len
 */
export async function fitsAt(userId, t, len) {
  const { days } = await busyForRange(userId, t.due_date, t.due_date, { external: false });
  const [h, m] = String(t.start_time).split(':').map(Number);
  const s = h * 60 + m, e = s + len;
  const d = /** @type {any[]} */ (days)[0];
  return !(d?.blocks ?? []).some((/** @type {any} */ b) => b.id !== t.id && b.start != null && b.end != null && !b.cancelled && b.kind !== 'free' && b.kind !== 'lunch' && b.start < e && b.end > s);
}

/**
 * 겹침 없애기: open tasks with a time that sit on another plan (class, 학원, another task) lose that time and are
 * placed again in free time. 시간 고정 tasks stay; of two tasks on top of each other the later one moves.
 * @param {string} userId @param {string} from @param {string} to
 */
export async function fixOverlaps(userId, from, to, /** @type {Set<string> | null} */ only = null, inner = false) {
  clearBusy(userId);
  const { days } = await busyForRange(userId, from, to, { external: false });
  const fixedIds = new Set((await many(`SELECT id FROM tasks WHERE user_id=$1 AND fixed AND due_date BETWEEN $2::date AND $3::date`, [userId, from, to])).map((r) => String(r.id)));
  const now = new Date(Date.now() + 9 * 3600e3);
  const today = now.toISOString().slice(0, 10);
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const isNew = (/** @type {any} */ id) => !only || only.has(String(id));
  /** @type {Set<string>} */
  const move = new Set();
  for (const d of /** @type {any[]} */ (days)) {
    const blocks = (d.blocks ?? []).filter((/** @type {any} */ b) => b.start != null && b.end != null && !b.cancelled && b.kind !== 'free');
    const ahead = (/** @type {any} */ b) => d.date > today || b.start > nowMin;
    const tasks = blocks.filter((/** @type {any} */ b) => b.kind === 'task' && !b.completed && ahead(b)).sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start);
    const others = blocks.filter((/** @type {any} */ b) => b.kind !== 'task' && b.kind !== 'lunch');
    const hit = (/** @type {any} */ t, /** @type {any} */ x) => x.id !== t.id && x.start < t.end && x.end > t.start;
    // a new task kept at its time (시간 고정) pushes the movable ones under it out
    if (only) for (const f of tasks.filter((/** @type {any} */ t) => isNew(t.id) && fixedIds.has(String(t.id)))) {
      for (const x of tasks) if (!isNew(x.id) && !fixedIds.has(String(x.id)) && hit(f, x)) move.add(String(x.id));
    }
    /** @type {any[]} */
    const kept = blocks.filter((/** @type {any} */ b) => b.kind === 'task' && !move.has(String(b.id)) && (b.completed || fixedIds.has(String(b.id)) || !ahead(b) || !isNew(b.id)));
    for (const t of tasks) {
      if (fixedIds.has(String(t.id)) || !isNew(t.id) || move.has(String(t.id))) continue;
      if (others.some((x) => hit(t, x)) || kept.some((x) => hit(t, x))) move.add(String(t.id));
      else kept.push(t);
    }
  }
  if (!move.size) return 0;
  await exec('UPDATE tasks SET start_time=NULL, updated_at=now() WHERE user_id=$1 AND id = ANY($2::uuid[]) AND NOT fixed', [userId, [...move]]);
  const again = { from, to, ids: [...move], fromToday: true, noFix: true };
  await (inner ? placeTasks(userId, again) : autoPlaceTasks(userId, again));
  return move.size;
}

router.post('/auto-place', async (req, res) => {
  const body = parse(z.object({ from: zDate.optional(), to: zDate.optional(), ids: z.array(z.string().uuid()).max(200).optional(), replan: z.boolean().optional() }), req.body);
  res.json(await autoPlaceTasks(req.session.userId, { ...body, fix: !body.ids?.length }));
});

export default router;
