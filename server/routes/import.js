// @ts-check
import { Router } from 'express';
import { exec, many, tx } from '../db/pool.js';
import { getIntegration, getUser, userSettings } from '../lib/accounts.js';
import { addDays, todayKST } from '../lib/dates.js';
import { externalEvents } from '../lib/external-calendar.js';
import { withDefaults } from './me.js';
import { uuid } from '../lib/crypto.js';
import { parse, z, zDateOrNull, zInt, zNum, zText, zTitle } from '../lib/validate.js';
import { blockSchema } from './projects.js';
import { defaultCutoffs } from '../lib/grading.js';

const router = Router();

const assessmentItem = z.object({
  kind: z.enum(['performance', 'exam', 'other']).default('performance'),
  title: zTitle(220, '평가 이름'),
  subject: zText(80).default(''),
  description: zText(10_000).default(''),
  school_year: z.union([z.null(), zInt(1, 12)]).default(null),
  semester: zInt(1, 2).default(1),
  deadline: zDateOrNull.default(null),
  weight: zNum(0, 100).default(0),
  status: z.enum(['in_progress', 'submitted']).default('in_progress'),
  score: z.union([z.null(), zNum(0, 100)]).default(null),
});

const projectItem = z.object({
  title: zTitle(220, '프로젝트 이름'),
  icon: zText(8).default(''),
  category: zText(20).default('개인'),
  description: zText(5000).default(''),
  content: z.array(blockSchema).max(1000).default([]),
  start_date: zDateOrNull.default(null),
  due_date: zDateOrNull.default(null),
  progress: zInt(0, 100).default(0),
  status: z.enum(['active', 'paused', 'done']).default('active'),
  replace: z.boolean().default(false),
  logs: z.array(z.object({ log_date: zDateOrNull.default(null), title: zText(160).default(''), content: z.array(blockSchema).max(1000).default([]) })).max(200).default([]),
});

const gradebookItem = z.object({
  title: zTitle(120, '성적표 이름'),
  subject: zText(80).default(''),
  school_year: zInt(1, 12),
  semester: zInt(1, 2),
  class_label: zText(80).default(''),
  scale: z.enum(['A-E', 'A-C', 'P/F']).default('A-E'),
  /** Replace a gradebook of the same subject and term instead of skipping it (an official record wins). */
  replace: z.boolean().default(false),
  items: z.array(z.object({
    name: zTitle(80, '평가 항목'),
    kind: z.enum(['written', 'performance']).default('written'),
    weight: zNum(0, 100),
    score: z.union([z.null(), zNum(0, 100)]).default(null),
    /** Also put this item in the 수행평가·시험 tab, linked so a score entered there fills the gradebook. */
    assessment: z.object({ kind: z.enum(['performance', 'exam', 'other']).default('performance'), title: zTitle(220, '평가 이름'), description: zText(10_000).default(''), deadline: zDateOrNull.default(null) }).optional(),
  })).min(1).max(20),
});

const studyItem = z.object({
  date: zDateOrNull.refine((v) => v != null, '날짜가 필요해요.'),
  start: z.string().regex(/^\d{1,2}:\d{2}$/, '시작 시간은 HH:MM이에요.'),
  minutes: zInt(1, 720),
  subject: zText(80).default('그린램프'),
});

const bodySchema = z.object({
  study_sessions: z.array(studyItem).max(5000).default([]),
  gradebooks: z.array(gradebookItem).max(500).default([]),
  /** Used for assessments that do not say their own school year. */
  school_year: zInt(1, 12).default(1),
  assessments: z.array(assessmentItem).max(1000).default([]),
  projects: z.array(projectItem).max(200).default([]),
});

/**
 * Bring in data prepared elsewhere (for example from Notion). Nothing that already exists is changed:
 * an assessment with the same name, subject, year, semester and deadline, or a project with the same
 * title, is skipped, so uploading the same file twice does not duplicate anything.
 */
router.post('/', async (req, res) => {
  const b = parse(bodySchema, req.body);
  const userId = req.session.userId;
  const result = await tx(async (client) => {
    const have = await many('SELECT id, title, subject, school_year, semester, deadline::text AS deadline FROM assessments WHERE user_id=$1', [userId], client);
    const seen = new Set(have.map((a) => [a.title, a.subject, a.school_year, a.semester, a.deadline ?? ''].join('|')));
    let addedAssessments = 0;
    for (const a of b.assessments) {
      const year = a.school_year ?? b.school_year;
      const key = [a.title, a.subject, year, a.semester, a.deadline ?? ''].join('|');
      if (seen.has(key)) continue;
      // The same entry without a date yet: give it the date instead of adding another.
      const undated = a.deadline ? have.find((h) => !h.deadline && h.title === a.title && h.subject === a.subject && h.school_year === year && h.semester === a.semester) : null;
      if (undated) {
        await client.query('UPDATE assessments SET deadline=$1, description=CASE WHEN $2 <> \'\' THEN $2 ELSE description END, updated_at=now() WHERE id=$3', [a.deadline, a.description, undated.id]);
        undated.deadline = a.deadline;
        seen.add(key);
        continue;
      }
      seen.add(key);
      await client.query(
        `INSERT INTO assessments(id,user_id,kind,title,subject,class_label,description,school_year,semester,start_date,deadline,weight,progress,status,score,report_required,submitted_at,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,'',$6,$7,$8,NULL,$9,$10,$11,$12,$13,false,$14,now(),now())`,
        [uuid(), userId, a.kind, a.title, a.subject, a.description, year, a.semester, a.deadline, a.weight, a.status === 'submitted' ? 100 : 0, a.status, a.score, a.status === 'submitted' ? new Date() : null],
      );
      addedAssessments++;
    }
    const existingProjects = await many('SELECT id, title, description FROM projects WHERE user_id=$1', [userId], client);
    /** @type {Map<string, any[]>} */
    const byTitle = new Map();
    for (const x of existingProjects) byTitle.set(x.title, [...(byTitle.get(x.title) ?? []), x]);
    const titles = new Set(existingProjects.map((x) => x.title));
    let addedProjects = 0;
    let replacedProjects = 0;
    for (const p of b.projects) {
      if (titles.has(p.title)) {
        // A newer copy of a page that came from Notion replaces the older import (and its logs).
        // Pages made or rewritten on the site (no Notion note in the description) are left alone.
        const old = (byTitle.get(p.title) ?? []).filter((x) => /노션/.test(x.description || ''));
        if (!p.replace || !old.length) continue;
        await client.query('DELETE FROM projects WHERE id = ANY($1::uuid[]) AND user_id=$2', [old.map((x) => x.id), userId]);
        replacedProjects += old.length;
      }
      titles.add(p.title);
      const projectId = uuid();
      await client.query(
        `INSERT INTO projects(id,user_id,title,icon,description,category,content,start_date,due_date,progress,status,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,COALESCE($8::date, CURRENT_DATE),$9,$10,$11,now(),now())`,
        [projectId, userId, p.title, p.icon, p.description, p.category, JSON.stringify(p.content), p.start_date, p.due_date && p.start_date && p.due_date < p.start_date ? null : p.due_date, p.status === 'done' ? 100 : p.progress, p.status],
      );
      for (const l of p.logs) {
        await client.query(
          `INSERT INTO project_logs(id,project_id,user_id,log_date,kind,title,language,note,content,progress,created_at,updated_at)
           VALUES($1,$2,$3,COALESCE($4::date, $5::date, CURRENT_DATE),'note',$6,'','',$7,NULL,now(),now())`,
          [uuid(), projectId, userId, l.log_date, p.start_date, l.title, JSON.stringify(l.content)],
        );
      }
      addedProjects++;
    }
    const norm = (/** @type {string} */ t) => t.replace(/[·\s]/g, '');
    const existing = await many('SELECT id, title, school_year, semester FROM gradebooks WHERE user_id=$1', [userId], client);
    /** @type {Map<string, string[]>} */
    const books = new Map();
    for (const g of existing) {
      const k = [norm(g.title), g.school_year, g.semester].join('|');
      books.set(k, [...(books.get(k) ?? []), g.id]);
    }
    let addedBooks = 0;
    for (const g of b.gradebooks) {
      const key = [norm(g.title), g.school_year, g.semester].join('|');
      if (books.has(key)) {
        if (!g.replace) continue;
        // Every earlier copy of this subject and term goes, so duplicates from older uploads are cleaned up too.
        await client.query('DELETE FROM gradebooks WHERE id = ANY($1::uuid[]) AND user_id=$2', [books.get(key), userId]);
      }
      books.set(key, []);
      const id = uuid();
      await client.query(
        `INSERT INTO gradebooks(id,user_id,title,subject,school_year,semester,class_label,scale,cutoffs,round_digits) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,2)`,
        [id, userId, g.title, g.subject, g.school_year, g.semester, g.class_label, g.scale, JSON.stringify(defaultCutoffs(g.scale))],
      );
      const studentId = uuid();
      await client.query('INSERT INTO grade_students(id,gradebook_id,user_id,number,name) VALUES($1,$2,$3,1,$4)', [studentId, id, userId, '나']);
      for (const [i, it] of g.items.entries()) {
        const itemId = uuid();
        /** @type {string | null} */
        let assessmentId = null;
        if (it.assessment) {
          // Reuse an assessment already in the tab for this subject and term (same title), or make one.
          const found = await client.query('SELECT id FROM assessments WHERE user_id=$1 AND title=$2 AND school_year=$3 AND semester=$4 LIMIT 1', [userId, it.assessment.title, g.school_year, g.semester]);
          assessmentId = found.rows[0]?.id ?? uuid();
          if (!found.rowCount) {
            await client.query(
              `INSERT INTO assessments(id,user_id,kind,title,subject,class_label,description,school_year,semester,start_date,deadline,weight,progress,status,score,report_required,submitted_at,created_at,updated_at)
               VALUES($1,$2,$3,$4,$5,'',$6,$7,$8,NULL,$9,$10,$11,$12,$13,false,$14,now(),now())`,
              [assessmentId, userId, it.assessment.kind, it.assessment.title, g.subject, it.assessment.description, g.school_year, g.semester, it.assessment.deadline, it.weight,
                it.score != null ? 100 : 0, it.score != null ? 'submitted' : 'in_progress', it.score, it.score != null ? new Date() : null],
            );
          }
        }
        await client.query('INSERT INTO grade_items(id,gradebook_id,user_id,name,kind,weight,max_score,sort,assessment_id) VALUES($1,$2,$3,$4,$5,$6,100,$7,$8)', [itemId, id, userId, it.name, it.kind, it.weight, i, assessmentId]);
        if (it.score != null) await client.query(`INSERT INTO grade_scores(student_id,item_id,user_id,score,rubric_levels,updated_at) VALUES($1,$2,$3,$4,'{}',now())`, [studentId, itemId, userId, it.score]);
      }
      addedBooks++;
    }
    const sessions = new Set((await many(`SELECT to_char(started_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') AS k FROM study_sessions WHERE user_id=$1`, [userId], client)).map((r) => r.k));
    let addedSessions = 0;
    for (const st of b.study_sessions) {
      const [h, m] = st.start.split(':').map(Number);
      const key = `${st.date} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      if (sessions.has(key)) continue;
      sessions.add(key);
      const started = new Date(`${key}:00+09:00`);
      const ended = new Date(started.getTime() + st.minutes * 60_000);
      await client.query(
        `INSERT INTO study_sessions(id,user_id,subject,started_at,ended_at,minutes,date,mode) VALUES($1,$2,$3,$4,$5,$6,$7,'manual')`,
        [uuid(), userId, st.subject, started, ended, st.minutes, st.date],
      );
      addedSessions++;
    }
    return { replaced_projects: replacedProjects, study_sessions: addedSessions, assessments: addedAssessments, projects: addedProjects, gradebooks: addedBooks, skipped: b.assessments.length - addedAssessments + (b.projects.length - addedProjects) + (b.gradebooks.length - addedBooks) + (b.study_sessions.length - addedSessions) };
  });
  res.json(result);
});

const EXAM = /기말|중간|고사|시험|모의|지필|월말|단원평가|평가고사/;
const PERFORMANCE = /수행|발표|실험|보고서|제출|포트폴리오|토론|듣기평가|퀴즈|과제|마감|실기|논술|서술형|쪽지|테스트|평가|프로젝트|조별|모둠|독후감|감상문|작문|말하기|면접/;

/** Is this calendar item an exam or a performance assessment? Returns null for anything else. */
export function classify(/** @type {string} */ title) {
  if (EXAM.test(title)) return /** @type {'exam'} */ ('exam');
  if (PERFORMANCE.test(title)) return /** @type {'performance'} */ ('performance');
  return null;
}

/** Apple events from 400 days back to 400 days ahead, fetched in half-year windows so a big range cannot make iCloud refuse the whole request. */
async function appleRange(/** @type {string} */ userId, /** @type {string} */ today) {
  /** @type {Awaited<ReturnType<typeof externalEvents>>} */
  const all = [];
  const seen = new Set();
  let lastError = '';
  for (let from = -400; from < 400; from += 120) {
    try {
      for (const e of await externalEvents(userId, addDays(today, from), addDays(today, from + 120))) {
        const key = `${e.uid}|${e.date}|${e.title}`;
        if (!seen.has(key)) { seen.add(key); all.push(e); }
      }
    } catch (error) {
      lastError = /** @type {Error} */ (error).message;
    }
  }
  if (!all.length && lastError) throw new Error(lastError);
  return all;
}

const calendarBody = z.object({ apply: z.boolean().default(false), includeSubjects: z.boolean().default(false) });

/**
 * Calendar stand-in cleanup: weekly schedule entries, tasks and events of a linked Apple calendar that are really exams or performance
 * assessments get an entry in the 수행평가·시험 tab. Nothing is deleted: calendar items stay where they
 * are, tasks are linked to their new assessment, Apple calendar events are only read. `apply: false` only lists what would be moved.
 */
router.post('/from-calendar', async (req, res) => {
  const { apply, includeSubjects } = parse(calendarBody, req.body ?? {});
  const userId = req.session.userId;
  const settings = withDefaults(userSettings(await getUser(userId)));
  const subjects = [...new Set([...(Array.isArray(settings.subjects) ? settings.subjects : []), ...Object.keys(settings.subjectAliases ?? {})])]
    .filter((x) => typeof x === 'string' && x)
    .sort((a, b) => b.length - a.length);
  const matchSubject = (/** @type {string} */ t) => subjects.find((x) => t.includes(x) || (x.startsWith('생활') && t.includes(x.slice(2)))) ?? '';
  const year = Number(settings.defaultSchoolYear) || 1;
  const today = todayKST();

  const [integ1, integ2] = await Promise.all([getIntegration(userId, 'apple_calendar'), getIntegration(userId, 'apple_caldav')]);
  const linked = Boolean(integ1?.url || integ2?.email);
  let appleError = '';
  const [entries, tasks, have, apple] = await Promise.all([
    many('SELECT id, title, date::text AS date FROM weekly_schedule_entries WHERE user_id=$1', [userId]),
    many('SELECT id, title, due_date::text AS date, completed FROM tasks WHERE user_id=$1 AND assessment_id IS NULL', [userId]),
    many('SELECT id, kind, title, subject, deadline::text AS deadline FROM assessments WHERE user_id=$1', [userId]),
    appleRange(userId, today).catch((/** @type {Error} */ e) => { appleError = e.message; return []; }),
  ]);
  const known = new Map(have.map((a) => [`${a.title}|${a.deadline ?? ''}`, a.id]));
  const haveFull = have;
  /** @type {{ source: 'entry' | 'task' | 'apple', id: string, title: string, date: string, kind: 'exam' | 'performance', subject: string, done: boolean, exists: boolean }[]} */
  const found = [];
  for (const [source, list] of /** @type {const} */ ([['entry', entries], ['task', tasks]])) {
    for (const r of list) {
      const kind = classify(r.title);
      if (!kind) continue;
      const subject = matchSubject(r.title);
      const done = source === 'task' ? Boolean(r.completed) : r.date < today;
      found.push({ source, id: r.id, title: r.title, date: r.date, kind, subject, done, exists: known.has(`${r.title}|${r.date}`) });
    }
  }
  for (const e of apple) {
    if (e.dayIndex > 0) continue;
    const subject = matchSubject(e.title);
    const kind = classify(e.title) ?? (includeSubjects && subject ? /** @type {const} */ ('performance') : null);
    if (!kind) continue;
    found.push({ source: 'apple', id: e.uid, title: e.title, date: e.date, kind, subject, done: e.date < today, exists: known.has(`${e.title}|${e.date}`) });
  }
  // Already in the tab under another name (e.g. "3학년 1학기 기말고사 · 국어" for the calendar's "국어 기말고사")?
  for (const f of found) {
    if (f.exists) continue;
    const twin = haveFull.find((a) => a.kind === f.kind && a.deadline === f.date && (squash(a.title) === squash(f.title) || (a.subject && (squash(f.title).includes(squash(a.subject)) || squash(f.title).includes(squash(a.subject).replace(/^생활/, ''))))));
    if (twin) { f.exists = true; known.set(`${f.title}|${f.date}`, twin.id); }
  }
  found.sort((a, b) => a.date.localeCompare(b.date));
  const appleInfo = { linked, events: apple.filter((e) => e.dayIndex === 0).length, error: appleError };
  if (!apply) return res.json({ items: found, created: 0, apple: appleInfo });

  let created = 0;
  await tx(async (client) => {
    for (const f of found) {
      let id = known.get(`${f.title}|${f.date}`);
      if (!id) {
        id = uuid();
        const month = Number(f.date.slice(5, 7));
        await client.query(
          `INSERT INTO assessments(id,user_id,kind,title,subject,class_label,description,school_year,semester,start_date,deadline,weight,progress,status,score,report_required,submitted_at,created_at,updated_at)
           VALUES($1,$2,$3,$4,$5,'','캘린더에서 옮겨 왔어요.',$6,$7,NULL,$8,0,$9,$10,NULL,false,$11,now(),now())`,
          [id, userId, f.kind, f.title, f.subject, year, month >= 3 && month <= 8 ? 1 : 2, f.date, f.done ? 100 : 0, f.done ? 'submitted' : 'in_progress', f.done ? new Date() : null],
        );
        known.set(`${f.title}|${f.date}`, id);
        created++;
      }
      if (f.source === 'task') await client.query('UPDATE tasks SET assessment_id=$1, updated_at=now() WHERE id=$2 AND user_id=$3', [id, f.id, userId]);
    }
  });
  const tidied = await tidyAssessments(userId, true);
  res.json({ items: found, created, tidied: tidied.length, apple: appleInfo });
});

const SWEPT = '캘린더에서 옮겨 왔어요.';
const WRONG_ACCOUNT = /^노션 (Homework Tracker|시험 성적 입력기)에서 가져옴/;
const squash = (/** @type {string} */ t) => String(t || '').replace(/[·\s]/g, '');

/**
 * Tidy the 수행평가·시험 tab after imports: the same exam can arrive from the Notion file, the site's
 * schedule and the Apple calendar. Within one kind and one day, a copy made by the calendar sweep is
 * folded into another entry for the same subject (or the same title); rows from the Notion workspace
 * that was connected by mistake are removed. Tasks, files and sessions move to the entry that stays.
 * Entries the user made by hand are never removed.
 */
export async function tidyAssessments(/** @type {string} */ userId, /** @type {boolean} */ apply) {
  const rows = await many('SELECT id, kind, title, subject, deadline::text AS deadline, description, score, created_at FROM assessments WHERE user_id=$1 ORDER BY created_at', [userId]);
  /** @type {{ id: string, keep: string | null, title: string, reason: string }[]} */
  const drop = [];
  for (const r of rows) if (WRONG_ACCOUNT.test(r.description || '')) drop.push({ id: r.id, keep: null, title: r.title, reason: '다른 노션 계정에서 잘못 가져온 항목' });
  const gone = new Set(drop.map((d) => d.id));
  /** @type {Map<string, any[]>} */
  const groups = new Map();
  for (const r of rows) {
    if (gone.has(r.id) || !r.deadline) continue;
    const k = `${r.kind}|${r.deadline}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const same = (/** @type {any} */ a, /** @type {any} */ b) => {
    const sa = squash(a.subject), sb = squash(b.subject), ta = squash(a.title), tb = squash(b.title);
    if (ta === tb) return true;
    if (sa && sb) return sa === sb || sa.endsWith(sb) || sb.endsWith(sa);
    const subj = sa || sb, title = sa ? tb : ta;
    return Boolean(subj) && (title.includes(subj) || title.includes(subj.replace(/^생활/, '')));
  };
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    // Prefer entries that were not made by the sweep, then ones with a score, then the oldest.
    const ranked = [...list].sort((a, b) => Number(a.description === SWEPT) - Number(b.description === SWEPT) || Number(b.score != null) - Number(a.score != null) || a.created_at - b.created_at);
    /** @type {any[]} */
    const kept = [];
    for (const r of ranked) {
      const twin = kept.find((k) => same(k, r));
      if (twin && r.description === SWEPT) drop.push({ id: r.id, keep: twin.id, title: r.title, reason: `${twin.title}${twin.subject ? ` (${twin.subject})` : ''}와 같은 일정` });
      else kept.push(r);
    }
  }
  if (apply && drop.length) {
    await tx(async (client) => {
      for (const d of drop) {
        if (d.keep) {
          for (const t of ['tasks', 'files', 'plans']) await client.query(`UPDATE ${t} SET assessment_id=$1 WHERE assessment_id=$2 AND user_id=$3`, [d.keep, d.id, userId]);
          await client.query('UPDATE assessment_sessions SET assessment_id=$1 WHERE assessment_id=$2', [d.keep, d.id]);
        }
        await client.query('DELETE FROM assessments WHERE id=$1 AND user_id=$2', [d.id, userId]);
      }
    });
  }
  return drop;
}

router.post('/tidy', async (req, res) => {
  const { apply } = parse(z.object({ apply: z.boolean().default(false) }), req.body ?? {});
  const removed = await tidyAssessments(req.session.userId, apply);
  res.json({ removed: removed.map(({ title, reason }) => ({ title, reason })), applied: apply });
});

/** Which of 학교 / 학원 / 집 / 대회 an Apple calendar event belongs to, from its title and calendar name. */
export function categoryOf(/** @type {string} */ title, /** @type {string} */ calendar = '') {
  const t = `${title} ${calendar}`;
  if (/대회|경진|올림피아드|콘테스트|공모전|챌린지|해커톤|경연|대전|예선|본선|결선|시상/.test(t)) return '대회';
  if (/학원|샘|쌤|선생님|과외|강의|인강|ET\b|틀잡|지대연|김채원|손샘|릴라|클리닉|특강/.test(t)) return '학원';
  if (/학교|시험|고사|수행|방과후|조회|체육대회|축제|소풍|수학여행|입학|졸업|개학|방학식|야영|동아리|학급|담임|반별|체험학습|교과|등교|하교|급식|자율학습/.test(t)) return '학교';
  return '집';
}

/**
 * Bring every event of the linked Apple calendars into the site's own schedule (one entry per day,
 * from 400 days back to 400 days ahead), sorted into 학교 / 학원 / 집 / 대회. With `disconnect`, the
 * Apple calendar links are removed afterwards so the site no longer reads or writes Apple Calendar —
 * only when every event was read without errors.
 */
router.post('/from-apple', async (req, res) => {
  const { apply, disconnect } = parse(z.object({ apply: z.boolean().default(false), disconnect: z.boolean().default(false) }), req.body ?? {});
  const userId = req.session.userId;
  const today = todayKST();
  const [publicCal, privateCal] = await Promise.all([getIntegration(userId, 'apple_calendar'), getIntegration(userId, 'apple_caldav')]);
  if (!publicCal?.url && !privateCal?.email) return res.json({ linked: false, items: [], created: 0, counts: {} });
  let failed = '';
  const events = await appleRange(userId, today).catch((/** @type {Error} */ e) => { failed = e.message; return []; });
  const have = await many(`SELECT date::text AS date, title, start_time FROM weekly_schedule_entries WHERE user_id=$1`, [userId]);
  const seen = new Set(have.map((h) => `${h.date}|${h.title}|${h.start_time}`));
  /** @type {{ date: string, title: string, start_time: string, end_time: string, category: string, source: string }[]} */
  const items = [];
  for (const e of events) {
    const title = String(e.title || '').trim().slice(0, 180) || '일정';
    const start = e.allDay ? '' : e.dayIndex === 0 ? e.time : '';
    const end = e.allDay ? '' : e.dayIndex === e.dayCount - 1 ? e.endTime : '';
    const k = `${e.date}|${title}|${start}`;
    if (seen.has(k)) continue;
    seen.add(k);
    items.push({ date: e.date, title, start_time: /^\d\d:\d\d$/.test(start) ? start : '', end_time: /^\d\d:\d\d$/.test(end) && (!start || end > start) ? end : '', category: categoryOf(title, e.source), source: e.source });
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || a.start_time.localeCompare(b.start_time));
  /** @type {Record<string, number>} */
  const counts = {};
  for (const i of items) counts[i.category] = (counts[i.category] ?? 0) + 1;
  let created = 0;
  let disconnected = false;
  if (apply) {
    await tx(async (client) => {
      for (const i of items) {
        await client.query(
          `INSERT INTO weekly_schedule_entries(id,user_id,date,title,category,start_time,end_time,location,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'',now(),now())`,
          [uuid(), userId, i.date, i.title, i.category, i.start_time, i.end_time],
        );
        created++;
      }
    });
    if (disconnect && !failed && (events.length || created)) {
      await exec(`DELETE FROM integrations WHERE user_id=$1 AND provider IN ('apple_calendar','apple_caldav')`, [userId]);
      disconnected = true;
    }
  }
  res.json({ linked: true, error: failed, read: events.length, items: apply ? [] : items.slice(0, 300), total: items.length, counts, created, disconnected });
});

export default router;
