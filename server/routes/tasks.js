// @ts-check
import { Router } from 'express';
import { buildSet, exec, many, one, tx } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { addDays, isValidDate, todayKST } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zDate, zInt, zText, zTimeOrNull, zTitle, zUuidOrNull } from '../lib/validate.js';
import { autoPlace } from '../lib/scheduler.js';
import { nextOccurrence } from '../lib/study.js';
import { busyForRange } from './schedule.js';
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
});
const patchSchema = taskSchema.partial();

/** Ensure linked project/assessment belong to the user. */
async function checkLinks(/** @type {string} */ userId, /** @type {{ project_id?: string | null, assessment_id?: string | null }} */ b) {
  if (b.project_id && !(await one('SELECT 1 FROM projects WHERE id=$1 AND user_id=$2', [b.project_id, userId]))) throw badRequest('연결할 프로젝트를 찾을 수 없어요.');
  if (b.assessment_id && !(await one('SELECT 1 FROM assessments WHERE id=$1 AND user_id=$2', [b.assessment_id, userId]))) throw badRequest('연결할 평가를 찾을 수 없어요.');
}

router.get('/', async (req, res) => {
  const from = isValidDate(req.query.from) ? String(req.query.from) : null;
  const to = isValidDate(req.query.to) ? String(req.query.to) : null;
  const params = [req.session.userId];
  let where = 'user_id=$1';
  if (from) where += ` AND due_date >= $${params.push(from)}`;
  if (to) where += ` AND due_date <= $${params.push(to)}`;
  if (req.query.open === '1') where += ' AND completed=false';
  if (typeof req.query.project === 'string') where += ` AND project_id = $${params.push(req.query.project)}`;
  res.json(await many(`SELECT * FROM tasks WHERE ${where} ORDER BY due_date, start_time NULLS LAST, created_at LIMIT 1000`, params));
});

router.post('/', async (req, res) => {
  const b = parse(taskSchema, req.body);
  await checkLinks(req.session.userId, b);
  const duplicate = await one(
    `SELECT * FROM tasks WHERE user_id=$1 AND title=$2 AND description=$3 AND due_date=$4
      AND start_time IS NOT DISTINCT FROM $5::text AND duration_minutes=$6 AND category=$7 AND completed=$8 AND priority=$9
      AND project_id IS NOT DISTINCT FROM $10::uuid AND assessment_id IS NOT DISTINCT FROM $11::uuid
      AND deadline IS NOT DISTINCT FROM $12::date AND recurrence IS NOT DISTINCT FROM $13::text
      AND subtasks=$14::jsonb AND all_day=$15 LIMIT 1`,
    [req.session.userId, b.title, b.description, b.due_date, b.all_day ? null : b.start_time, b.duration_minutes, b.category, b.completed, b.priority, b.project_id, b.assessment_id, b.deadline, b.recurrence, JSON.stringify(b.subtasks), b.all_day],
  );
  if (duplicate) return res.json(duplicate);
  const row = await one(
    `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,completed,priority,project_id,assessment_id,deadline,recurrence,subtasks,all_day,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,now(),now()) RETURNING *`,
    [uuid(), req.session.userId, b.title, b.description, b.due_date, b.all_day ? null : b.start_time, b.duration_minutes, b.category, b.completed, b.priority, b.project_id, b.assessment_id, b.deadline, b.recurrence, JSON.stringify(b.subtasks), b.all_day],
  );
  res.status(201).json(row);
});

router.patch('/:id', async (req, res) => {
  const patch = parse(patchSchema, req.body);
  await checkLinks(req.session.userId, patch);
  const before = await one('SELECT * FROM tasks WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!before) throw notFound('할 일을 찾을 수 없어요.');
  if (patch.all_day) patch.start_time = null;
  const { sql, values, count } = buildSet(patch, 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  const row = await one(`UPDATE tasks SET ${sql}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, req.session.userId, ...values]);
  if (!row) throw notFound('할 일을 찾을 수 없어요.');
  // Completing a repeating task schedules its next occurrence (once).
  let next = null;
  if (row.recurrence && row.completed && !before.completed) {
    const date = nextOccurrence(row.due_date, row.recurrence);
    const exists = await one('SELECT id FROM tasks WHERE user_id=$1 AND title=$2 AND recurrence=$3 AND due_date=$4', [req.session.userId, row.title, row.recurrence, date]);
    if (!exists) {
      next = await one(
        `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,priority,project_id,assessment_id,recurrence,subtasks,all_day,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,now(),now()) RETURNING *`,
        [uuid(), req.session.userId, row.title, row.description, date, row.start_time, row.duration_minutes, row.category, row.priority, row.project_id, row.assessment_id, row.recurrence,
          JSON.stringify((row.subtasks || []).map((/** @type {any} */ s) => ({ ...s, done: false }))), row.all_day],
      );
    }
  }
  res.json(next ? { ...row, next } : row);
});

router.delete('/:id', async (req, res) => {
  if (!(await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('할 일을 찾을 수 없어요.');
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
router.post('/auto-place', async (req, res) => {
  const body = parse(z.object({ from: zDate.optional(), to: zDate.optional(), ids: z.array(z.string().uuid()).max(200).optional() }), req.body);
  const today = todayKST(withDefaults(userSettings(await getUser(req.session.userId))).dayResetHour);
  const from = body.from && body.from > today ? body.from : today;
  const to = body.to ?? addDays(from, 6);
  if (to < from || to > addDays(from, 31)) throw badRequest('기간은 최대 한 달까지 고를 수 있어요.');
  const userId = req.session.userId;
  const params = /** @type {unknown[]} */ ([userId, from, to]);
  let extra = '';
  if (body.ids?.length) extra = ` AND id = ANY($${params.push(body.ids)}::uuid[])`;
  // Untimed tasks in the window, plus overdue ones from the last two weeks (those go in as soon as possible).
  const tasks = await many(
    `SELECT *, (CASE WHEN COALESCE(deadline, due_date) < $2::date THEN $3::date ELSE COALESCE(deadline, due_date) END)::text AS due_date, deadline::text AS deadline_text
     FROM tasks WHERE user_id=$1 AND completed=false AND start_time IS NULL AND NOT all_day AND due_date BETWEEN $2::date - 14 AND $3${extra}`,
    params,
  );
  if (!tasks.length) return res.json({ placed: [], unplaced: [], message: '시간을 정할 할 일이 없어요.' });
  const { free } = await busyForRange(userId, from, to);
  // Tasks keep the same 15 minutes between them as other plans do.
  // By default nothing is planned for today: work goes from tomorrow on (what is due today still lands today).
  const settings = withDefaults(userSettings(await getUser(userId)));
  const notBefore = settings.autoPlaceNextDay === false ? undefined : addDays(today, 1);
  const result = autoPlace(/** @type {any[]} */ (tasks), free, { breakMinutes: 15, notBefore });
  const byId = new Map(tasks.map((t) => [t.id, t]));
  await tx(async (client) => {
    for (const p of result.placed) {
      const t = /** @type {any} */ (byId.get(p.id));
      const title = p.parts > 1 ? `${String(t.title).replace(/\s*\(\d+\/\d+\)$/, '')} (${p.part}/${p.parts})` : t.title;
      if (p.part === 1) {
        // The task itself becomes the first sitting.
        await exec(
          `UPDATE tasks SET deadline=COALESCE(deadline, CASE WHEN due_date<>$1 THEN due_date END), due_date=$1, start_time=$2, duration_minutes=$3, title=$4, updated_at=now()
           WHERE id=$5 AND user_id=$6`,
          [p.date, p.start_time, p.minutes, title, p.id, userId],
          client,
        );
      } else {
        // Further sittings are their own tasks, linked to the same project or 수행평가, due by the same day.
        await exec(
          `INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,priority,project_id,assessment_id,deadline,recurrence,subtasks,created_at,updated_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL,'[]',now(),now())`,
          [uuid(), userId, title, t.description ?? '', p.date, p.start_time, p.minutes, t.category || '개인', t.priority ?? 'normal', t.project_id, t.assessment_id, t.due_date],
          client,
        );
      }
    }
    // What did not fit before the deadline stays as one untimed task for the rest of the time.
    for (const [id, minutes] of Object.entries(result.remaining)) {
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
  const short = Object.keys(result.remaining).length;
  const split = new Set(result.placed.filter((p) => p.parts > 1).map((p) => p.id)).size;
  const tasksPlaced = new Set(result.placed.map((p) => p.id)).size;
  res.json({
    ...result,
    message: result.placed.length
      ? `${tasksPlaced}개 할 일을 빈 시간에 넣었어요.${split ? ` 긴 일 ${split}개는 여러 번으로 나눴어요.` : ''}${short ? ` ${short}개는 마감 전 빈 시간이 모자라 들어간 만큼만 넣고 남은 시간은 할 일로 남겨 뒀어요.` : ''}${result.unplaced.length ? ` ${result.unplaced.length}개는 마감 전 빈 시간이 없어요.` : ''}`
      : '빈 시간이 부족해 배치하지 못했어요.',
  });
});

export default router;
