// @ts-check
import { exec, many, one, withAdvisoryLock } from '../db/pool.js';
import { getUser, userSettings } from './accounts.js';
import { uuid } from './crypto.js';
import { addDays, todayKST, weekdayOf } from './dates.js';
import { logger } from './logger.js';
import { withDefaults } from '../routes/me.js';

/** How far ahead routine tasks are made (and placed). */
export const ROUTINE_DAYS = 14;
/** @type {Map<string, Promise<number>>} */
const busy = new Map();

/**
 * Make the next week's tasks for every 반복 숙제 and put them into free time on their own day.
 * Safe to call often: each (routine, day) is made once, even when called twice at the same moment.
 */
/** How long a 반복 숙제 takes that day: the book's own time, else that weekday's, else the usual. */
export const routineMinutes = (/** @type {any} */ r, /** @type {number} */ wd, /** @type {string | undefined} */ bookId = undefined) =>
  (bookId && Number(r.book_minutes?.[bookId])) || Number(r.day_minutes?.[wd] ?? r.day_minutes?.[String(wd)]) || Number(r.duration_minutes) || 30;
/** When it starts that day, if the student set it (else it goes into free time). */
export const routineStart = (/** @type {any} */ r, /** @type {number} */ wd) => r.start_times?.[wd] ?? r.start_times?.[String(wd)] ?? r.start_time ?? null;

export function ensureRoutineTasks(/** @type {string} */ userId, /** @type {{ place?: boolean }} */ options = {}) {
  // Do not silently skip a request while another generator is running. Queue it so
  // a just-linked routine or a just-edited homework range is always applied next.
  const previous = busy.get(userId) ?? Promise.resolve(0);
  const next = previous.catch(() => 0).then(() => withAdvisoryLock(`routine-tasks:${userId}`, () => makeRoutineTasks(userId, options)));
  busy.set(userId, next);
  void next.then(
    () => { if (busy.get(userId) === next) busy.delete(userId); },
    () => { if (busy.get(userId) === next) busy.delete(userId); },
  );
  return next;
}

async function makeRoutineTasks(/** @type {string} */ userId, /** @type {{ place?: boolean }} */ options = {}) {
  try {
    const routines = await many('SELECT * FROM task_routines WHERE user_id=$1', [userId]);
    if (!routines.length) return 0;
    const academyLinks = await many(`SELECT l.routine_id, e.weekday,
        e.valid_from::text AS valid_from, e.valid_until::text AS valid_until
      FROM academy_homework_links l
      JOIN recurring_events e ON e.id=l.academy_event_id AND e.user_id=l.user_id
      WHERE l.user_id=$1 AND e.category='학원'`, [userId]);
    const academyRules = new Map();
    for (const link of academyLinks) {
      const rules = academyRules.get(String(link.routine_id)) ?? [];
      rules.push(link);
      academyRules.set(String(link.routine_id), rules);
    }
    const today = todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);
    // A book's homework day that passed with no range written was never homework: clear the empty slot
    // so it does not hang around as an unfinished task.
    await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id IS NOT NULL AND material_id IS NOT NULL
      AND material_page_to IS NULL AND NOT completed AND due_date < $2
      AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)`, [userId, today]);
    await shiftForCancelledClasses(userId, today).catch((e) => logger.warn({ userId, err: e.message }, 'homework shift failed'));
    /** @type {string[]} */
    const made = [];
    for (let i = 0; i < ROUTINE_DAYS; i++) {
      const date = addDays(today, i);
      const wd = weekdayOf(date);
      for (const r of routines) {
        // New routines follow their linked academy classes. Keep saved weekdays only
        // as a compatibility fallback for older routines that were created before
        // academy linking existed; new routines default to an empty weekday list.
        const linkedRules = academyRules.get(String(r.id)) ?? [];
        const savedDays = (r.weekdays || []).map(Number);
        const nextClassDate = addDays(date, 1);
        const linkedClassTomorrow = linkedRules.some((rule) =>
          Number(rule.weekday) === weekdayOf(nextClassDate)
          && (!rule.valid_from || String(rule.valid_from).slice(0, 10) <= nextClassDate)
          && (!rule.valid_until || String(rule.valid_until).slice(0, 10) >= nextClassDate));
        // Linked homework is generated only for an actual in-range academy occurrence,
        // on the day before that class. Saved weekdays are legacy fallback only when unlinked.
        if (linkedRules.length ? !linkedClassTomorrow : !savedDays.includes(wd)) continue;
        // Record that this routine/day is due. Missing tasks are repaired below, except
        // for an exact routine/day/book the student deliberately deleted.
        await one('INSERT INTO routine_runs(routine_id, date) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING date', [r.id, date]);
        // One task per book and per named homework (none: one plain task). One that already has its task that day is skipped.
        const books = (r.material_ids || []).length
          ? await many('SELECT id, title FROM materials WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, r.material_ids])
          : [];
        const items = Array.isArray(r.items) ? r.items.filter((/** @type {any} */ x) => x && x.id && x.title) : [];
        /** @type {{ book: any, item: any }[]} */
        const parts = [...books.map((b) => ({ book: b, item: null })), ...items.map((/** @type {any} */ it) => ({ book: null, item: it }))];
        if (!parts.length) parts.push({ book: null, item: null });
        for (const { book: b, item } of parts) {
          const materialKey = item ? `item:${item.id}` : b?.id ?? '';
          if (await one('SELECT 1 FROM routine_task_skips WHERE routine_id=$1 AND due_date=$2 AND material_key=$3', [r.id, date, materialKey])) continue;
          if (await one('SELECT 1 FROM tasks WHERE user_id=$1 AND routine_id=$2 AND (due_date=$3 OR deadline=$3) AND material_id IS NOT DISTINCT FROM $4::uuid AND routine_item IS NOT DISTINCT FROM $5', [userId, r.id, date, b?.id ?? null, item?.id ?? null])) continue;
          // The legacy routine and planning-v2 homework rules can describe the same
          // academy/book/day. Do not create a second visible task for that same homework.
          const duplicateV2 = await one(`SELECT 1
            FROM task_items_v2 t
            JOIN homework_items_v2 hi ON hi.id=t.homework_item_id AND hi.user_id=t.user_id
            JOIN homework_assignments_v2 h ON h.id=hi.assignment_id AND h.user_id=hi.user_id
            WHERE t.user_id=$1 AND h.due_on=$2 AND h.title=$3
              AND hi.material_id IS NOT DISTINCT FROM $4::uuid
              AND hi.title=$5 AND t.status NOT IN ('cancelled','skipped')
            LIMIT 1`, [userId, date, r.title, b?.id ?? item?.material_id ?? null, item?.title ?? b?.title ?? r.title]);
          if (duplicateV2) continue;
          const id = uuid();
          const inserted = await one(
            `INSERT INTO tasks(id,user_id,title,description,due_date,deadline,start_time,duration_minutes,category,priority,recurrence,subtasks,routine_id,material_id,material_ids,vocab_book_id,routine_item,fixed,created_at,updated_at)
             VALUES($1,$2,$3,'',$4,$4,$10,$5,$6,'normal',NULL,'[]',$7,$8::uuid,CASE WHEN $8::uuid IS NULL THEN '{}'::uuid[] ELSE ARRAY[$8::uuid] END,$9::uuid,$11,$10::text IS NOT NULL,now(),now())
             RETURNING id`,
            [id, userId, b ? `${r.title} · ${b.title}` : item ? `${r.title} · ${item.title}` : r.title, date, item ? Number(item.minutes) || routineMinutes(r, wd) : routineMinutes(r, wd, b?.id), r.category || '숙제', r.id, b?.id ?? null, r.vocab_book_id ?? null, parts.length > 1 ? null : routineStart(r, wd), item?.id ?? null],
          );
          if (inserted?.id) made.push(inserted.id);
        }
      }
    }
    await foldVocabHomework(userId, today);
    { const { labelVocabDays } = await import('./vocabDays.js'); await labelVocabDays(userId).catch(() => undefined); }
    await collapseRoutineCopies(userId, today);
    await linkItemOrder(userId, today);
    await linkRoutineOrder(userId, today);
    if (made.length && options.place !== false) {
      const { autoPlaceTasks } = await import('../routes/tasks.js');
      await autoPlaceTasks(userId, { from: today, to: addDays(today, ROUTINE_DAYS - 1), ids: made }).catch((e) => logger.warn({ userId, err: e.message }, 'routine placement failed'));
      // the ones made with their own time (시간 고정) take it; anything movable under them goes to free time
      const { fixOverlaps } = await import('../routes/tasks.js');
      await fixOverlaps(userId, today, addDays(today, ROUTINE_DAYS - 1), new Set(made)).catch(() => undefined);
    }
    return made.length;
  } finally {
    // The outer per-user queue releases this run after it settles.
  }
}

/** A 반복 숙제 that comes after others: each of its days waits for their tasks of the same day. */
/**
 * The order inside one 학원's homework: a named homework can come after another one (먼저 할 숙제), be done first,
 * or be done last (after every other homework of that 학원 that day).
 */
async function linkItemOrder(/** @type {string} */ userId, /** @type {string} */ today) {
  const routines = await many(`SELECT id, items FROM task_routines WHERE user_id=$1 AND jsonb_array_length(items) > 0`, [userId]);
  for (const r of routines) {
    const items = /** @type {any[]} */ (r.items);
    if (!items.some((x) => x.after || x.pos)) continue;
    // grouped by the homework's own day (the placer may have pulled one to an earlier day)
    const tasks = await many(`SELECT id, COALESCE(deadline, due_date)::text AS d, routine_item, completed FROM tasks WHERE user_id=$1 AND routine_id=$2 AND COALESCE(deadline, due_date) >= $3::date`, [userId, r.id, today]);
    const byDay = new Map();
    for (const t of tasks) byDay.set(t.d, [...(byDay.get(t.d) ?? []), t]);
    for (const list of byDay.values()) {
      const itemOf = (/** @type {any} */ t) => items.find((x) => x.id === t.routine_item);
      for (const t of list) {
        if (t.completed) continue;
        const it = itemOf(t);
        /** @type {Set<string>} */
        const need = new Set();
        if (it?.after) for (const p of list) if (p.routine_item === it.after) need.add(p.id);
        if (it?.pos === 'last') for (const p of list) if (p.id !== t.id && itemOf(p)?.pos !== 'last') need.add(p.id);
        if (it?.pos !== 'first') for (const p of list) if (p.id !== t.id && itemOf(p)?.pos === 'first' && it?.pos !== 'first') need.add(p.id);
        await exec(`UPDATE tasks SET after_ids=$2::uuid[], updated_at=now() WHERE id=$1 AND after_ids IS DISTINCT FROM $2::uuid[]`, [t.id, [...need]]);
      }
    }
  }
}

/**
 * A repeating homework missed for several days does not pile up as copies of itself: of the bare ones
 * (no range written) whose day is today or past, only the newest stays; the older copies are set aside (their X records stay).
 */
export async function collapseRoutineCopies(/** @type {string} */ userId, /** @type {string} */ today) {
  // A named homework remains one item even if its material_id is linked after creation.
  // Keep the richer/earlier record and soft-drop only open placeholders. Split sittings stay separate.
  await exec(`UPDATE tasks t SET dropped=true, updated_at=now()
    FROM (
      SELECT id, row_number() OVER (
        PARTITION BY user_id,routine_id,COALESCE(deadline,due_date),routine_item,
          CASE WHEN routine_item IS NULL THEN material_id ELSE NULL::uuid END
        ORDER BY completed DESC,
          (material_page_to IS NOT NULL) DESC,
          EXISTS (SELECT 1 FROM material_homework_prompts p WHERE p.task_id=tasks.id) DESC,
          EXISTS (SELECT 1 FROM study_sessions s WHERE s.task_id=tasks.id) DESC,
          EXISTS (SELECT 1 FROM task_checks c WHERE c.task_id=tasks.id) DESC,
          (start_time IS NOT NULL) DESC, created_at ASC, id
      ) AS n
      FROM tasks
      WHERE user_id=$1 AND routine_id IS NOT NULL AND NOT dropped
        AND title !~ '\\s\\(\\d+/\\d+\\)$'
        AND title !~ '\\s\\(남은 \\d+분\\)$'
    ) d
    WHERE t.id=d.id AND d.n>1 AND NOT t.completed
      AND t.material_page_to IS NULL
      AND t.id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)`, [userId]);
  // Old bare book placeholders that passed their day without a submitted page range are retired.
  await exec(`UPDATE tasks t SET dropped=true, updated_at=now() FROM (
      SELECT id, row_number() OVER (PARTITION BY routine_id, material_id, routine_item, COALESCE(deadline, due_date)
        ORDER BY completed DESC, created_at, id) AS n
      FROM tasks WHERE user_id=$1 AND routine_id IS NOT NULL AND vocab_book_id IS NULL AND NOT dropped
        AND material_page_to IS NULL AND title !~ '\\s\\(\\d+/\\d+\\)$'
    ) d WHERE t.id=d.id AND d.n>1 AND NOT t.completed
      AND t.id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)`, [userId]);
  // Repeated unfinished homework does not pile up forever: keep the newest open occurrence.
  await exec(`UPDATE tasks t SET dropped=true, updated_at=now() FROM (
      SELECT id, row_number() OVER (PARTITION BY routine_id, material_id, routine_item
        ORDER BY COALESCE(deadline, due_date) DESC, created_at DESC, id DESC) AS n
      FROM tasks WHERE user_id=$1 AND routine_id IS NOT NULL AND vocab_book_id IS NULL AND NOT completed AND NOT dropped
        AND material_page_to IS NULL AND COALESCE(deadline, due_date) <= $2::date
        AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)
    ) d WHERE t.id=d.id AND d.n>1`, [userId, today]);
}

async function linkRoutineOrder(/** @type {string} */ userId, /** @type {string} */ today) {
  await exec(`UPDATE tasks t SET after_ids = sub.ids FROM (
      SELECT t2.id, array_agg(DISTINCT p.id) AS ids FROM tasks t2
        JOIN task_routines r ON r.id = t2.routine_id AND cardinality(r.after_routine_ids) > 0
        JOIN tasks p ON p.user_id = t2.user_id AND p.routine_id = ANY(r.after_routine_ids) AND p.due_date = t2.due_date
      WHERE t2.user_id=$1 AND t2.due_date >= $2::date AND NOT t2.completed GROUP BY t2.id) sub
    WHERE t.id = sub.id AND NOT (t.after_ids @> sub.ids)`, [userId, today]);
}

/**
 * 단어 homework left undone does not pile up as separate tasks: an earlier day's open round joins the next one
 * (one task, its time added), since finishing today's round covers the words of both.
 */
async function foldVocabHomework(/** @type {string} */ userId, /** @type {string} */ today) {
  const old = await many(`SELECT id, routine_id, vocab_book_id, due_date::text AS due_date, duration_minutes FROM tasks
    WHERE user_id=$1 AND vocab_book_id IS NOT NULL AND routine_id IS NOT NULL AND NOT completed AND due_date < $2 ORDER BY due_date`, [userId, today]);
  for (const t of old) {
    const next = await one(`SELECT id, duration_minutes FROM tasks WHERE user_id=$1 AND routine_id=$2 AND vocab_book_id=$3 AND NOT completed AND due_date >= $4
      ORDER BY due_date LIMIT 1`, [userId, t.routine_id, t.vocab_book_id, today]);
    if (!next) continue;
    await exec('UPDATE tasks SET duration_minutes=LEAST(600, duration_minutes + $2), updated_at=now() WHERE id=$1', [next.id, Number(t.duration_minutes)]);
    await exec(`INSERT INTO routine_task_skips(routine_id, due_date, material_key) VALUES($1,$2,'') ON CONFLICT DO NOTHING`, [t.routine_id, t.due_date]);
    await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [t.id, userId]);
  }
}

/** Set the books of a 반복 숙제. Upcoming days whose range is not written yet are made again with the new books; filled-in ones stay. */
export async function setRoutineBooks(/** @type {string} */ userId, /** @type {string} */ id, /** @type {string[]} */ books) {
  const row = await one('UPDATE task_routines SET material_id=$3, material_ids=$4 WHERE id=$1 AND user_id=$2 RETURNING id, title, weekdays, duration_minutes, category, material_ids', [id, userId, books[0] ?? null, books]);
  if (!row) return null;
  const today = todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);
  await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND completed=false AND material_page_to IS NULL AND due_date >= $3
    AND (material_id IS NULL OR NOT (material_id = ANY($4::uuid[])))`, [userId, row.id, today, books]);
  await exec('DELETE FROM routine_runs WHERE routine_id=$1 AND date >= $2', [row.id, today]);
  await ensureRoutineTasks(userId);
  return row;
}

const dayDiff = (/** @type {string} */ a, /** @type {string} */ b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/**
 * 휴강: when a 학원 class tied to a 반복 숙제 is cancelled, no new homework comes from it. The homework that was for
 * that class moves on to the next class that does happen (same weekdays, pushed by the gap), and the homework days
 * that would have been made for the next class are not made again. Done once per cancelled class.
 * @param {string} userId @param {string} today
 */
export async function shiftForCancelledClasses(userId, today) {
  const links = await many(`SELECT l.routine_id, r.weekdays, r.material_ids, e.title, e.weekday, e.start_time, e.end_time, e.valid_from::text AS valid_from, e.valid_until::text AS valid_until
    FROM academy_homework_links l JOIN task_routines r ON r.id=l.routine_id JOIN recurring_events e ON e.id=l.academy_event_id
    WHERE l.user_id=$1`, [userId]);
  // 휴강 entered earlier count too (the last two weeks, like undone work carried to today).
  const from = addDays(today, -14), to = addDays(today, 21);
  const cancels = await many(`SELECT date::text AS date, start_time, end_time FROM weekly_schedule_entries
    WHERE user_id=$1 AND category='휴강' AND date BETWEEN $2 AND $3::date + 56`, [userId, from, to]);
  // A class moved to another day (옮기기 / 보강: "틀잡 보강" on that day) takes its homework there.
  const makeups = await many(`SELECT date::text AS date, title FROM weekly_schedule_entries
    WHERE user_id=$1 AND category IN ('학원','보강','수업') AND date BETWEEN $2::date - 14 AND $3::date + 56`, [userId, from, to]);
  let moved = 0;
  for (const l of links) {
    const occurs = (/** @type {string} */ d) => weekdayOf(d) === Number(l.weekday) && (!l.valid_from || l.valid_from <= d) && (!l.valid_until || l.valid_until >= d);
    const cancelled = (/** @type {string} */ d) => cancels.some((c) => c.date === d && (!c.start_time || !c.end_time || (c.start_time < l.end_time && c.end_time > l.start_time)));
    const name = String(l.title || '').trim();
    /** The class before a cancelled one, and the class its homework goes to (a 보강 day, else the next class held). */
    const around = (/** @type {string} */ D) => {
      let P = addDays(D, -1);
      while (P > addDays(D, -14) && !occurs(P)) P = addDays(P, -1);
      /** @type {string | null} */
      let N = null;
      for (let x = addDays(D, 1); x <= addDays(D, 56); x = addDays(x, 1)) if (occurs(x) && !cancelled(x)) { N = x; break; }
      const makeup = makeups
        .filter((m) => m.date > P && m.date !== D && (!N || m.date < N) && name && String(m.title).replace(/\s*(보강|수업)$/, '').trim() === name)
        .sort((a, b) => (a.date < b.date ? -1 : 1))[0];
      if (makeup) N = makeup.date;
      return { P, N };
    };
    // 휴강 taken back (or the class moved again): the homework goes back to its days, the skipped days are made again,
    // and a new move is made below if the class is still off.
    const done = await many('SELECT class_date::text AS class_date, next_date::text AS next_date, log FROM routine_class_shifts WHERE routine_id=$1', [l.routine_id]);
    const savedWeekdays = (l.weekdays || []).map(Number);
    // When no explicit homework weekdays were supplied, the homework remains due the day before class.
    const weekdays = savedWeekdays.length ? savedWeekdays : [(Number(l.weekday) + 6) % 7];
    const keys = (l.material_ids || []).length ? l.material_ids.map(String) : [''];
    /**
     * Move what is still open for one homework day on to its new day. A book's empty slot (no range written) is
     * dropped when the real homework (with its range) is there, so the day is not left with a bare book title.
     * @param {string} X @param {string} target @param {{ moves: any[], skips: any[] }} log
     */
    const moveDay = async (X, target, log) => {
      const skip = async (/** @type {string} */ date, /** @type {string} */ key) => {
        const added = await one('INSERT INTO routine_task_skips(routine_id, due_date, material_key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING due_date', [l.routine_id, date, key]);
        if (added) log.skips.push({ date, key });
      };
      for (const key of keys) {
        const mat = key || null;
        // on its day, or already carried on to a later day (undone work moves to today, its day kept as the deadline)
        const opens = await many(`SELECT t.id, t.due_date::text AS due_date, t.material_page_to,
            EXISTS (SELECT 1 FROM material_homework_prompts h WHERE h.user_id=t.user_id AND h.task_id=t.id) AS prompted
          FROM tasks t WHERE t.user_id=$1 AND t.routine_id=$2 AND t.material_id IS NOT DISTINCT FROM $4::uuid AND NOT t.completed
            AND (t.due_date=$3 OR (t.deadline=$3 AND t.due_date > $3)) ORDER BY t.created_at`, [userId, l.routine_id, X, mat]);
        const real = opens.filter((t) => !mat || t.material_page_to != null || t.prompted);
        const slots = opens.filter((t) => !real.includes(t));
        // the homework the next class would have brought is not given: drop that day's fresh copy
        await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND due_date=$3 AND material_id IS NOT DISTINCT FROM $4::uuid AND NOT completed
          AND material_page_to IS NULL AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)
          AND NOT (id = ANY($5::uuid[]))`, [userId, l.routine_id, target, mat, [...opens.map((t) => t.id), ...log.moves.map((m) => m.task)]]);
        await skip(target, key);
        // the real homework already went ahead (an earlier move): a bare slot left behind is just dropped
        const ahead = mat && !real.length ? await one(`SELECT 1 FROM tasks t WHERE t.user_id=$1 AND t.routine_id=$2 AND t.material_id=$3::uuid AND NOT t.completed
          AND t.deadline=$4 AND (t.material_page_to IS NOT NULL OR EXISTS (SELECT 1 FROM material_homework_prompts h WHERE h.user_id=t.user_id AND h.task_id=t.id))`, [userId, l.routine_id, mat, target]) : null;
        const keep = real.length ? real : ahead ? [] : slots.slice(0, 1);
        const drop = opens.filter((t) => !keep.includes(t) && !t.prompted && t.material_page_to == null && Boolean(mat));
        for (const t of drop) await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [t.id, userId]);
        for (const t of keep) {
          // a next class already past: the homework is due now, for that class
          const due = target < today ? today : target;
          await exec('UPDATE tasks SET due_date=$2, deadline=$3, start_time=NULL, updated_at=now() WHERE id=$1', [t.id, due, target]);
          log.moves.push({ task: t.id, from: t.due_date, to: due, deadline: X });
          moved++;
        }
        // and its old day is not filled again
        if (opens.length) await skip(X, key);
      }
    };
    for (const sh of done) {
      const now = cancelled(sh.class_date) ? around(sh.class_date) : null;
      if (now && now.N === sh.next_date) {
        // still right: pick up anything left behind on the old days (made before this was fixed)
        const log = sh.log ?? { moves: [], skips: [] };
        const before = log.moves.length + log.skips.length;
        const delta = dayDiff(sh.class_date, sh.next_date);
        for (let X = addDays(now.P, 1); X <= sh.class_date; X = addDays(X, 1)) if (weekdays.includes(weekdayOf(X))) await moveDay(X, addDays(X, delta), log);
        if (log.moves.length + log.skips.length !== before) await exec('UPDATE routine_class_shifts SET log=$3::jsonb WHERE routine_id=$1 AND class_date=$2', [l.routine_id, sh.class_date, JSON.stringify(log)]);
        continue;
      }
      for (const m of sh.log?.moves ?? []) {
        await exec('UPDATE tasks SET due_date=$3, deadline=$5, start_time=NULL, updated_at=now() WHERE id=$1 AND user_id=$2 AND NOT completed AND due_date=$4', [m.task, userId, m.from, m.to, m.deadline ?? m.from]);
      }
      for (const k of sh.log?.skips ?? []) await exec('DELETE FROM routine_task_skips WHERE routine_id=$1 AND due_date=$2 AND material_key=$3', [l.routine_id, k.date, k.key]);
      await exec('DELETE FROM routine_class_shifts WHERE routine_id=$1 AND class_date=$2', [l.routine_id, sh.class_date]);
    }
    if (!cancels.length) continue;
    for (let D = from; D <= to; D = addDays(D, 1)) {
      if (!occurs(D) || !cancelled(D)) continue;
      if (await one('SELECT 1 FROM routine_class_shifts WHERE routine_id=$1 AND class_date=$2', [l.routine_id, D])) continue;
      const { P, N } = around(D);
      if (!N) continue;
      const delta = dayDiff(D, N);
      /** @type {{ moves: { task: string, from: string, to: string, deadline: string }[], skips: { date: string, key: string }[] }} */
      const log = { moves: [], skips: [] };
      for (let X = addDays(P, 1); X <= D; X = addDays(X, 1)) if (weekdays.includes(weekdayOf(X))) await moveDay(X, addDays(X, delta), log);
      await exec('INSERT INTO routine_class_shifts(routine_id, class_date, next_date, log) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING', [l.routine_id, D, N, JSON.stringify(log)]);
    }
  }
  return moved;
}

        AND title !~ '\\s\\(남은 \\d+분\\)
      SELECT id, row_number() OVER (PARTITION BY routine_id, material_id, routine_item, COALESCE(deadline, due_date) ORDER BY completed DESC, created_at, id) AS n
      FROM tasks WHERE user_id=$1 AND routine_id IS NOT NULL AND vocab_book_id IS NULL AND NOT dropped AND material_page_to IS NULL
        AND title !~ '\\s\\(\\d+/\\d+\\)$'
    ) d WHERE t.id = d.id AND d.n > 1 AND NOT t.completed
      AND t.id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)`, [userId]);
  await exec(`UPDATE tasks t SET dropped=true, updated_at=now() FROM (
      SELECT id, row_number() OVER (PARTITION BY routine_id, material_id, routine_item
        ORDER BY COALESCE(deadline, due_date) DESC, created_at DESC, id DESC) AS n
      FROM tasks WHERE user_id=$1 AND routine_id IS NOT NULL AND vocab_book_id IS NULL AND NOT completed AND NOT dropped
        AND material_page_to IS NULL AND COALESCE(deadline, due_date) <= $2::date
        AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)
    ) d WHERE t.id=d.id AND d.n>1`, [userId, today]);
}

async function linkRoutineOrder(/** @type {string} */ userId, /** @type {string} */ today) {
  await exec(`UPDATE tasks t SET after_ids = sub.ids FROM (
      SELECT t2.id, array_agg(DISTINCT p.id) AS ids FROM tasks t2
        JOIN task_routines r ON r.id = t2.routine_id AND cardinality(r.after_routine_ids) > 0
        JOIN tasks p ON p.user_id = t2.user_id AND p.routine_id = ANY(r.after_routine_ids) AND p.due_date = t2.due_date
      WHERE t2.user_id=$1 AND t2.due_date >= $2::date AND NOT t2.completed GROUP BY t2.id) sub
    WHERE t.id = sub.id AND NOT (t.after_ids @> sub.ids)`, [userId, today]);
}

/**
 * 단어 homework left undone does not pile up as separate tasks: an earlier day's open round joins the next one
 * (one task, its time added), since finishing today's round covers the words of both.
 */
async function foldVocabHomework(/** @type {string} */ userId, /** @type {string} */ today) {
  const old = await many(`SELECT id, routine_id, vocab_book_id, due_date::text AS due_date, duration_minutes FROM tasks
    WHERE user_id=$1 AND vocab_book_id IS NOT NULL AND routine_id IS NOT NULL AND NOT completed AND due_date < $2 ORDER BY due_date`, [userId, today]);
  for (const t of old) {
    const next = await one(`SELECT id, duration_minutes FROM tasks WHERE user_id=$1 AND routine_id=$2 AND vocab_book_id=$3 AND NOT completed AND due_date >= $4
      ORDER BY due_date LIMIT 1`, [userId, t.routine_id, t.vocab_book_id, today]);
    if (!next) continue;
    await exec('UPDATE tasks SET duration_minutes=LEAST(600, duration_minutes + $2), updated_at=now() WHERE id=$1', [next.id, Number(t.duration_minutes)]);
    await exec(`INSERT INTO routine_task_skips(routine_id, due_date, material_key) VALUES($1,$2,'') ON CONFLICT DO NOTHING`, [t.routine_id, t.due_date]);
    await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [t.id, userId]);
  }
}

/** Set the books of a 반복 숙제. Upcoming days whose range is not written yet are made again with the new books; filled-in ones stay. */
export async function setRoutineBooks(/** @type {string} */ userId, /** @type {string} */ id, /** @type {string[]} */ books) {
  const row = await one('UPDATE task_routines SET material_id=$3, material_ids=$4 WHERE id=$1 AND user_id=$2 RETURNING id, title, weekdays, duration_minutes, category, material_ids', [id, userId, books[0] ?? null, books]);
  if (!row) return null;
  const today = todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);
  await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND completed=false AND material_page_to IS NULL AND due_date >= $3
    AND (material_id IS NULL OR NOT (material_id = ANY($4::uuid[])))`, [userId, row.id, today, books]);
  await exec('DELETE FROM routine_runs WHERE routine_id=$1 AND date >= $2', [row.id, today]);
  await ensureRoutineTasks(userId);
  return row;
}

const dayDiff = (/** @type {string} */ a, /** @type {string} */ b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/**
 * 휴강: when a 학원 class tied to a 반복 숙제 is cancelled, no new homework comes from it. The homework that was for
 * that class moves on to the next class that does happen (same weekdays, pushed by the gap), and the homework days
 * that would have been made for the next class are not made again. Done once per cancelled class.
 * @param {string} userId @param {string} today
 */
export async function shiftForCancelledClasses(userId, today) {
  const links = await many(`SELECT l.routine_id, r.weekdays, r.material_ids, e.title, e.weekday, e.start_time, e.end_time, e.valid_from::text AS valid_from, e.valid_until::text AS valid_until
    FROM academy_homework_links l JOIN task_routines r ON r.id=l.routine_id JOIN recurring_events e ON e.id=l.academy_event_id
    WHERE l.user_id=$1`, [userId]);
  // 휴강 entered earlier count too (the last two weeks, like undone work carried to today).
  const from = addDays(today, -14), to = addDays(today, 21);
  const cancels = await many(`SELECT date::text AS date, start_time, end_time FROM weekly_schedule_entries
    WHERE user_id=$1 AND category='휴강' AND date BETWEEN $2 AND $3::date + 56`, [userId, from, to]);
  // A class moved to another day (옮기기 / 보강: "틀잡 보강" on that day) takes its homework there.
  const makeups = await many(`SELECT date::text AS date, title FROM weekly_schedule_entries
    WHERE user_id=$1 AND category IN ('학원','보강','수업') AND date BETWEEN $2::date - 14 AND $3::date + 56`, [userId, from, to]);
  let moved = 0;
  for (const l of links) {
    const occurs = (/** @type {string} */ d) => weekdayOf(d) === Number(l.weekday) && (!l.valid_from || l.valid_from <= d) && (!l.valid_until || l.valid_until >= d);
    const cancelled = (/** @type {string} */ d) => cancels.some((c) => c.date === d && (!c.start_time || !c.end_time || (c.start_time < l.end_time && c.end_time > l.start_time)));
    const name = String(l.title || '').trim();
    /** The class before a cancelled one, and the class its homework goes to (a 보강 day, else the next class held). */
    const around = (/** @type {string} */ D) => {
      let P = addDays(D, -1);
      while (P > addDays(D, -14) && !occurs(P)) P = addDays(P, -1);
      /** @type {string | null} */
      let N = null;
      for (let x = addDays(D, 1); x <= addDays(D, 56); x = addDays(x, 1)) if (occurs(x) && !cancelled(x)) { N = x; break; }
      const makeup = makeups
        .filter((m) => m.date > P && m.date !== D && (!N || m.date < N) && name && String(m.title).replace(/\s*(보강|수업)$/, '').trim() === name)
        .sort((a, b) => (a.date < b.date ? -1 : 1))[0];
      if (makeup) N = makeup.date;
      return { P, N };
    };
    // 휴강 taken back (or the class moved again): the homework goes back to its days, the skipped days are made again,
    // and a new move is made below if the class is still off.
    const done = await many('SELECT class_date::text AS class_date, next_date::text AS next_date, log FROM routine_class_shifts WHERE routine_id=$1', [l.routine_id]);
    const savedWeekdays = (l.weekdays || []).map(Number);
    // When no explicit homework weekdays were supplied, the homework remains due the day before class.
    const weekdays = savedWeekdays.length ? savedWeekdays : [(Number(l.weekday) + 6) % 7];
    const keys = (l.material_ids || []).length ? l.material_ids.map(String) : [''];
    /**
     * Move what is still open for one homework day on to its new day. A book's empty slot (no range written) is
     * dropped when the real homework (with its range) is there, so the day is not left with a bare book title.
     * @param {string} X @param {string} target @param {{ moves: any[], skips: any[] }} log
     */
    const moveDay = async (X, target, log) => {
      const skip = async (/** @type {string} */ date, /** @type {string} */ key) => {
        const added = await one('INSERT INTO routine_task_skips(routine_id, due_date, material_key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING due_date', [l.routine_id, date, key]);
        if (added) log.skips.push({ date, key });
      };
      for (const key of keys) {
        const mat = key || null;
        // on its day, or already carried on to a later day (undone work moves to today, its day kept as the deadline)
        const opens = await many(`SELECT t.id, t.due_date::text AS due_date, t.material_page_to,
            EXISTS (SELECT 1 FROM material_homework_prompts h WHERE h.user_id=t.user_id AND h.task_id=t.id) AS prompted
          FROM tasks t WHERE t.user_id=$1 AND t.routine_id=$2 AND t.material_id IS NOT DISTINCT FROM $4::uuid AND NOT t.completed
            AND (t.due_date=$3 OR (t.deadline=$3 AND t.due_date > $3)) ORDER BY t.created_at`, [userId, l.routine_id, X, mat]);
        const real = opens.filter((t) => !mat || t.material_page_to != null || t.prompted);
        const slots = opens.filter((t) => !real.includes(t));
        // the homework the next class would have brought is not given: drop that day's fresh copy
        await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND due_date=$3 AND material_id IS NOT DISTINCT FROM $4::uuid AND NOT completed
          AND material_page_to IS NULL AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)
          AND NOT (id = ANY($5::uuid[]))`, [userId, l.routine_id, target, mat, [...opens.map((t) => t.id), ...log.moves.map((m) => m.task)]]);
        await skip(target, key);
        // the real homework already went ahead (an earlier move): a bare slot left behind is just dropped
        const ahead = mat && !real.length ? await one(`SELECT 1 FROM tasks t WHERE t.user_id=$1 AND t.routine_id=$2 AND t.material_id=$3::uuid AND NOT t.completed
          AND t.deadline=$4 AND (t.material_page_to IS NOT NULL OR EXISTS (SELECT 1 FROM material_homework_prompts h WHERE h.user_id=t.user_id AND h.task_id=t.id))`, [userId, l.routine_id, mat, target]) : null;
        const keep = real.length ? real : ahead ? [] : slots.slice(0, 1);
        const drop = opens.filter((t) => !keep.includes(t) && !t.prompted && t.material_page_to == null && Boolean(mat));
        for (const t of drop) await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [t.id, userId]);
        for (const t of keep) {
          // a next class already past: the homework is due now, for that class
          const due = target < today ? today : target;
          await exec('UPDATE tasks SET due_date=$2, deadline=$3, start_time=NULL, updated_at=now() WHERE id=$1', [t.id, due, target]);
          log.moves.push({ task: t.id, from: t.due_date, to: due, deadline: X });
          moved++;
        }
        // and its old day is not filled again
        if (opens.length) await skip(X, key);
      }
    };
    for (const sh of done) {
      const now = cancelled(sh.class_date) ? around(sh.class_date) : null;
      if (now && now.N === sh.next_date) {
        // still right: pick up anything left behind on the old days (made before this was fixed)
        const log = sh.log ?? { moves: [], skips: [] };
        const before = log.moves.length + log.skips.length;
        const delta = dayDiff(sh.class_date, sh.next_date);
        for (let X = addDays(now.P, 1); X <= sh.class_date; X = addDays(X, 1)) if (weekdays.includes(weekdayOf(X))) await moveDay(X, addDays(X, delta), log);
        if (log.moves.length + log.skips.length !== before) await exec('UPDATE routine_class_shifts SET log=$3::jsonb WHERE routine_id=$1 AND class_date=$2', [l.routine_id, sh.class_date, JSON.stringify(log)]);
        continue;
      }
      for (const m of sh.log?.moves ?? []) {
        await exec('UPDATE tasks SET due_date=$3, deadline=$5, start_time=NULL, updated_at=now() WHERE id=$1 AND user_id=$2 AND NOT completed AND due_date=$4', [m.task, userId, m.from, m.to, m.deadline ?? m.from]);
      }
      for (const k of sh.log?.skips ?? []) await exec('DELETE FROM routine_task_skips WHERE routine_id=$1 AND due_date=$2 AND material_key=$3', [l.routine_id, k.date, k.key]);
      await exec('DELETE FROM routine_class_shifts WHERE routine_id=$1 AND class_date=$2', [l.routine_id, sh.class_date]);
    }
    if (!cancels.length) continue;
    for (let D = from; D <= to; D = addDays(D, 1)) {
      if (!occurs(D) || !cancelled(D)) continue;
      if (await one('SELECT 1 FROM routine_class_shifts WHERE routine_id=$1 AND class_date=$2', [l.routine_id, D])) continue;
      const { P, N } = around(D);
      if (!N) continue;
      const delta = dayDiff(D, N);
      /** @type {{ moves: { task: string, from: string, to: string, deadline: string }[], skips: { date: string, key: string }[] }} */
      const log = { moves: [], skips: [] };
      for (let X = addDays(P, 1); X <= D; X = addDays(X, 1)) if (weekdays.includes(weekdayOf(X))) await moveDay(X, addDays(X, delta), log);
      await exec('INSERT INTO routine_class_shifts(routine_id, class_date, next_date, log) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING', [l.routine_id, D, N, JSON.stringify(log)]);
    }
  }
  return moved;
}

    ) d
    WHERE t.id=d.id AND d.n>1 AND NOT t.completed
      AND t.material_page_to IS NULL
      AND t.id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)`, [userId]);
  // the same homework made twice for one day (a piece that lost its mark): one stays
  await exec(`DELETE FROM tasks t USING (
      SELECT id, row_number() OVER (PARTITION BY routine_id, material_id, routine_item, COALESCE(deadline, due_date) ORDER BY completed DESC, created_at, id) AS n
      FROM tasks WHERE user_id=$1 AND routine_id IS NOT NULL AND vocab_book_id IS NULL AND NOT dropped AND material_page_to IS NULL
        AND title !~ '\\s\\(\\d+/\\d+\\)$'
    ) d WHERE t.id = d.id AND d.n > 1 AND NOT t.completed
      AND t.id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)`, [userId]);
  await exec(`UPDATE tasks t SET dropped=true, updated_at=now() FROM (
      SELECT id, row_number() OVER (PARTITION BY routine_id, material_id, routine_item
        ORDER BY COALESCE(deadline, due_date) DESC, created_at DESC, id DESC) AS n
      FROM tasks WHERE user_id=$1 AND routine_id IS NOT NULL AND vocab_book_id IS NULL AND NOT completed AND NOT dropped
        AND material_page_to IS NULL AND COALESCE(deadline, due_date) <= $2::date
        AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)
    ) d WHERE t.id=d.id AND d.n>1`, [userId, today]);
}

async function linkRoutineOrder(/** @type {string} */ userId, /** @type {string} */ today) {
  await exec(`UPDATE tasks t SET after_ids = sub.ids FROM (
      SELECT t2.id, array_agg(DISTINCT p.id) AS ids FROM tasks t2
        JOIN task_routines r ON r.id = t2.routine_id AND cardinality(r.after_routine_ids) > 0
        JOIN tasks p ON p.user_id = t2.user_id AND p.routine_id = ANY(r.after_routine_ids) AND p.due_date = t2.due_date
      WHERE t2.user_id=$1 AND t2.due_date >= $2::date AND NOT t2.completed GROUP BY t2.id) sub
    WHERE t.id = sub.id AND NOT (t.after_ids @> sub.ids)`, [userId, today]);
}

/**
 * 단어 homework left undone does not pile up as separate tasks: an earlier day's open round joins the next one
 * (one task, its time added), since finishing today's round covers the words of both.
 */
async function foldVocabHomework(/** @type {string} */ userId, /** @type {string} */ today) {
  const old = await many(`SELECT id, routine_id, vocab_book_id, due_date::text AS due_date, duration_minutes FROM tasks
    WHERE user_id=$1 AND vocab_book_id IS NOT NULL AND routine_id IS NOT NULL AND NOT completed AND due_date < $2 ORDER BY due_date`, [userId, today]);
  for (const t of old) {
    const next = await one(`SELECT id, duration_minutes FROM tasks WHERE user_id=$1 AND routine_id=$2 AND vocab_book_id=$3 AND NOT completed AND due_date >= $4
      ORDER BY due_date LIMIT 1`, [userId, t.routine_id, t.vocab_book_id, today]);
    if (!next) continue;
    await exec('UPDATE tasks SET duration_minutes=LEAST(600, duration_minutes + $2), updated_at=now() WHERE id=$1', [next.id, Number(t.duration_minutes)]);
    await exec(`INSERT INTO routine_task_skips(routine_id, due_date, material_key) VALUES($1,$2,'') ON CONFLICT DO NOTHING`, [t.routine_id, t.due_date]);
    await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [t.id, userId]);
  }
}

/** Set the books of a 반복 숙제. Upcoming days whose range is not written yet are made again with the new books; filled-in ones stay. */
export async function setRoutineBooks(/** @type {string} */ userId, /** @type {string} */ id, /** @type {string[]} */ books) {
  const row = await one('UPDATE task_routines SET material_id=$3, material_ids=$4 WHERE id=$1 AND user_id=$2 RETURNING id, title, weekdays, duration_minutes, category, material_ids', [id, userId, books[0] ?? null, books]);
  if (!row) return null;
  const today = todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);
  await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND completed=false AND material_page_to IS NULL AND due_date >= $3
    AND (material_id IS NULL OR NOT (material_id = ANY($4::uuid[])))`, [userId, row.id, today, books]);
  await exec('DELETE FROM routine_runs WHERE routine_id=$1 AND date >= $2', [row.id, today]);
  await ensureRoutineTasks(userId);
  return row;
}

const dayDiff = (/** @type {string} */ a, /** @type {string} */ b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/**
 * 휴강: when a 학원 class tied to a 반복 숙제 is cancelled, no new homework comes from it. The homework that was for
 * that class moves on to the next class that does happen (same weekdays, pushed by the gap), and the homework days
 * that would have been made for the next class are not made again. Done once per cancelled class.
 * @param {string} userId @param {string} today
 */
export async function shiftForCancelledClasses(userId, today) {
  const links = await many(`SELECT l.routine_id, r.weekdays, r.material_ids, e.title, e.weekday, e.start_time, e.end_time, e.valid_from::text AS valid_from, e.valid_until::text AS valid_until
    FROM academy_homework_links l JOIN task_routines r ON r.id=l.routine_id JOIN recurring_events e ON e.id=l.academy_event_id
    WHERE l.user_id=$1`, [userId]);
  // 휴강 entered earlier count too (the last two weeks, like undone work carried to today).
  const from = addDays(today, -14), to = addDays(today, 21);
  const cancels = await many(`SELECT date::text AS date, start_time, end_time FROM weekly_schedule_entries
    WHERE user_id=$1 AND category='휴강' AND date BETWEEN $2 AND $3::date + 56`, [userId, from, to]);
  // A class moved to another day (옮기기 / 보강: "틀잡 보강" on that day) takes its homework there.
  const makeups = await many(`SELECT date::text AS date, title FROM weekly_schedule_entries
    WHERE user_id=$1 AND category IN ('학원','보강','수업') AND date BETWEEN $2::date - 14 AND $3::date + 56`, [userId, from, to]);
  let moved = 0;
  for (const l of links) {
    const occurs = (/** @type {string} */ d) => weekdayOf(d) === Number(l.weekday) && (!l.valid_from || l.valid_from <= d) && (!l.valid_until || l.valid_until >= d);
    const cancelled = (/** @type {string} */ d) => cancels.some((c) => c.date === d && (!c.start_time || !c.end_time || (c.start_time < l.end_time && c.end_time > l.start_time)));
    const name = String(l.title || '').trim();
    /** The class before a cancelled one, and the class its homework goes to (a 보강 day, else the next class held). */
    const around = (/** @type {string} */ D) => {
      let P = addDays(D, -1);
      while (P > addDays(D, -14) && !occurs(P)) P = addDays(P, -1);
      /** @type {string | null} */
      let N = null;
      for (let x = addDays(D, 1); x <= addDays(D, 56); x = addDays(x, 1)) if (occurs(x) && !cancelled(x)) { N = x; break; }
      const makeup = makeups
        .filter((m) => m.date > P && m.date !== D && (!N || m.date < N) && name && String(m.title).replace(/\s*(보강|수업)$/, '').trim() === name)
        .sort((a, b) => (a.date < b.date ? -1 : 1))[0];
      if (makeup) N = makeup.date;
      return { P, N };
    };
    // 휴강 taken back (or the class moved again): the homework goes back to its days, the skipped days are made again,
    // and a new move is made below if the class is still off.
    const done = await many('SELECT class_date::text AS class_date, next_date::text AS next_date, log FROM routine_class_shifts WHERE routine_id=$1', [l.routine_id]);
    const savedWeekdays = (l.weekdays || []).map(Number);
    // When no explicit homework weekdays were supplied, the homework remains due the day before class.
    const weekdays = savedWeekdays.length ? savedWeekdays : [(Number(l.weekday) + 6) % 7];
    const keys = (l.material_ids || []).length ? l.material_ids.map(String) : [''];
    /**
     * Move what is still open for one homework day on to its new day. A book's empty slot (no range written) is
     * dropped when the real homework (with its range) is there, so the day is not left with a bare book title.
     * @param {string} X @param {string} target @param {{ moves: any[], skips: any[] }} log
     */
    const moveDay = async (X, target, log) => {
      const skip = async (/** @type {string} */ date, /** @type {string} */ key) => {
        const added = await one('INSERT INTO routine_task_skips(routine_id, due_date, material_key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING due_date', [l.routine_id, date, key]);
        if (added) log.skips.push({ date, key });
      };
      for (const key of keys) {
        const mat = key || null;
        // on its day, or already carried on to a later day (undone work moves to today, its day kept as the deadline)
        const opens = await many(`SELECT t.id, t.due_date::text AS due_date, t.material_page_to,
            EXISTS (SELECT 1 FROM material_homework_prompts h WHERE h.user_id=t.user_id AND h.task_id=t.id) AS prompted
          FROM tasks t WHERE t.user_id=$1 AND t.routine_id=$2 AND t.material_id IS NOT DISTINCT FROM $4::uuid AND NOT t.completed
            AND (t.due_date=$3 OR (t.deadline=$3 AND t.due_date > $3)) ORDER BY t.created_at`, [userId, l.routine_id, X, mat]);
        const real = opens.filter((t) => !mat || t.material_page_to != null || t.prompted);
        const slots = opens.filter((t) => !real.includes(t));
        // the homework the next class would have brought is not given: drop that day's fresh copy
        await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND due_date=$3 AND material_id IS NOT DISTINCT FROM $4::uuid AND NOT completed
          AND material_page_to IS NULL AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE user_id=$1 AND task_id IS NOT NULL)
          AND NOT (id = ANY($5::uuid[]))`, [userId, l.routine_id, target, mat, [...opens.map((t) => t.id), ...log.moves.map((m) => m.task)]]);
        await skip(target, key);
        // the real homework already went ahead (an earlier move): a bare slot left behind is just dropped
        const ahead = mat && !real.length ? await one(`SELECT 1 FROM tasks t WHERE t.user_id=$1 AND t.routine_id=$2 AND t.material_id=$3::uuid AND NOT t.completed
          AND t.deadline=$4 AND (t.material_page_to IS NOT NULL OR EXISTS (SELECT 1 FROM material_homework_prompts h WHERE h.user_id=t.user_id AND h.task_id=t.id))`, [userId, l.routine_id, mat, target]) : null;
        const keep = real.length ? real : ahead ? [] : slots.slice(0, 1);
        const drop = opens.filter((t) => !keep.includes(t) && !t.prompted && t.material_page_to == null && Boolean(mat));
        for (const t of drop) await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [t.id, userId]);
        for (const t of keep) {
          // a next class already past: the homework is due now, for that class
          const due = target < today ? today : target;
          await exec('UPDATE tasks SET due_date=$2, deadline=$3, start_time=NULL, updated_at=now() WHERE id=$1', [t.id, due, target]);
          log.moves.push({ task: t.id, from: t.due_date, to: due, deadline: X });
          moved++;
        }
        // and its old day is not filled again
        if (opens.length) await skip(X, key);
      }
    };
    for (const sh of done) {
      const now = cancelled(sh.class_date) ? around(sh.class_date) : null;
      if (now && now.N === sh.next_date) {
        // still right: pick up anything left behind on the old days (made before this was fixed)
        const log = sh.log ?? { moves: [], skips: [] };
        const before = log.moves.length + log.skips.length;
        const delta = dayDiff(sh.class_date, sh.next_date);
        for (let X = addDays(now.P, 1); X <= sh.class_date; X = addDays(X, 1)) if (weekdays.includes(weekdayOf(X))) await moveDay(X, addDays(X, delta), log);
        if (log.moves.length + log.skips.length !== before) await exec('UPDATE routine_class_shifts SET log=$3::jsonb WHERE routine_id=$1 AND class_date=$2', [l.routine_id, sh.class_date, JSON.stringify(log)]);
        continue;
      }
      for (const m of sh.log?.moves ?? []) {
        await exec('UPDATE tasks SET due_date=$3, deadline=$5, start_time=NULL, updated_at=now() WHERE id=$1 AND user_id=$2 AND NOT completed AND due_date=$4', [m.task, userId, m.from, m.to, m.deadline ?? m.from]);
      }
      for (const k of sh.log?.skips ?? []) await exec('DELETE FROM routine_task_skips WHERE routine_id=$1 AND due_date=$2 AND material_key=$3', [l.routine_id, k.date, k.key]);
      await exec('DELETE FROM routine_class_shifts WHERE routine_id=$1 AND class_date=$2', [l.routine_id, sh.class_date]);
    }
    if (!cancels.length) continue;
    for (let D = from; D <= to; D = addDays(D, 1)) {
      if (!occurs(D) || !cancelled(D)) continue;
      if (await one('SELECT 1 FROM routine_class_shifts WHERE routine_id=$1 AND class_date=$2', [l.routine_id, D])) continue;
      const { P, N } = around(D);
      if (!N) continue;
      const delta = dayDiff(D, N);
      /** @type {{ moves: { task: string, from: string, to: string, deadline: string }[], skips: { date: string, key: string }[] }} */
      const log = { moves: [], skips: [] };
      for (let X = addDays(P, 1); X <= D; X = addDays(X, 1)) if (weekdays.includes(weekdayOf(X))) await moveDay(X, addDays(X, delta), log);
      await exec('INSERT INTO routine_class_shifts(routine_id, class_date, next_date, log) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING', [l.routine_id, D, N, JSON.stringify(log)]);
    }
  }
  return moved;
}
