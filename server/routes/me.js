// @ts-check
import { Router } from 'express';
import { config } from '../config.js';
import { exec, many, one } from '../db/pool.js';
import { getUser, integrationStatus, invalidateUserCache, maskPhone, saveSettings, userPhone, userSettings } from '../lib/accounts.js';
import { addDays, dayWindow, mondayOf, todayKST } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zBool, zInt, zText, zTime } from '../lib/validate.js';

const router = Router();

export const DEFAULT_PERIODS = [
  { period: 1, start: '08:40', end: '09:25' },
  { period: 2, start: '09:35', end: '10:20' },
  { period: 3, start: '10:30', end: '11:15' },
  { period: 4, start: '11:25', end: '12:10' },
  { period: 5, start: '13:00', end: '13:45' },
  { period: 6, start: '13:55', end: '14:40' },
  { period: 7, start: '14:50', end: '15:35' },
];

/**
 * 관리형 독서실 timetable (방학 학습 계획): the bell times of its 13 periods and, for each weekday (0 = Sunday),
 * the periods the student is there to study. Tasks are only placed inside these periods while it is on.
 */
export const MANAGED_DEFAULT = {
  // off in the test suite, whose free-time checks predate it (its own test turns it on)
  on: process.env.NODE_ENV !== 'test',
  // 그린램프 만촌 개별 학습 시간표 (0교시 08:30, 1–15교시 매시 정각–50분); days: 1 = 0교시, 2 = 1교시 …
  times: [['08:30', '08:59'], ['09:00', '09:50'], ['10:00', '10:50'], ['11:00', '11:50'], ['12:00', '12:50'], ['13:00', '13:50'], ['14:00', '14:50'], ['15:00', '15:50'], ['16:00', '16:50'], ['17:00', '17:50'], ['18:00', '18:50'], ['19:00', '19:50'], ['20:00', '20:50'], ['21:00', '21:50'], ['22:00', '22:50'], ['23:00', '23:50']],
  // 의무 교시, from 그린램프's 개별 학습 시간표 (read on each sync; this until then): shown 의무/자율, checked with a reason
  duty: { 0: [15, 16], 1: [16], 2: [16], 3: [13, 14, 15, 16], 4: [16], 5: [13, 14, 15, 16], 6: [16] },
  // where tasks may go: every 교시, less what cannot be (학교, 학원, 일정)
  days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, Array.from({ length: 16 }, (_, i) => i + 1)])),
};

/** @returns {Record<string, any>} */
export function withDefaults(/** @type {Record<string, any>} */ s) {
  const { role: _role, ...rest } = s;
  return {
    schoolLevel: 'his',
    defaultSchoolYear: 1,
    defaultSemester: 1,
    dayStart: '07:00',
    dayEnd: '23:59',
    timetableColorBy: 'subject',
    dayResetHour: 4,
    travelBufferMinutes: 15,
    autoDinner: true,
    autoPlaceNextDay: true,
    homeTripAt: '01:00',
    homeTripMinutes: 30,
    projectCategories: ['학교', '개인', '가족'],
    periods: DEFAULT_PERIODS,
    // Monday that starts A week; alternating weeks are counted from this date.
    timetableCycleStart: '2026-03-02',
    lunchStart: '12:10',
    lunchEnd: '13:00',
    dailyKakao: true,
    dailyKakaoTime: '02:00',
    morningKakaoTime: '06:30',
    deadlineKakaoTime: '20:00',
    weeklyKakao: true,
    // 오늘 할 분량 from 자료함 becomes a task each day.
    materialTasks: true,
    dailyStudyGoal: 180,
    subjectAliases: {},
    subjects: ['국어', '수학', '영어', '과학', '사회', '정보'],
    managed: MANAGED_DEFAULT,
    // 입실 예외 시간: a 교시 has begun, yet one may come in quietly
    entryExceptions: [['10:00', '10:20'], ['16:00', '16:20']],
    // 그린램프 내 자리 (C.S05, C12 …): each student's own; empty until set or learnt
    greenlampSeat: '',
    // 키오스크: no face in front of it → the screen goes dark (off when studying on the iPad itself)
    kioskFaceSleep: true,
    kioskHead: false,
    kioskUse: true,
    ...rest,
  };
}

router.get('/me', async (req, res) => {
  const user = await getUser(req.session.userId);
  if (!user) throw notFound();
  const passkeys = Number((await one('SELECT count(*)::int AS c FROM passkeys WHERE user_id=$1', [user.id]))?.c || 0);
  res.json({
    id: user.id,
    name: user.display_name || '',
    avatarData: user.avatar_data || null,
    phone: maskPhone(userPhone(user)),
    noticeConsent: Boolean(user.notice_consent),
    createdAt: user.created_at,
    passkeyCount: passkeys,
    rpId: config.rpId,
    settings: withDefaults(userSettings(user)),
    integrations: await integrationStatus(user.id),
    csrfToken: req.session.csrfToken,
  });
});

router.patch('/me', async (req, res) => {
  const body = parse(z.object({ name: zText(40).min(1, '이름을 입력해 주세요.').optional(), noticeConsent: z.boolean().optional(), avatarData: z.union([z.string().max(1_400_000).regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'PNG, JPG 또는 WebP 이미지로 올려 주세요.'), z.literal(''), z.null()]).optional() }), req.body);
  if (body.name !== undefined) await exec('UPDATE users SET display_name=$1 WHERE id=$2', [body.name, req.session.userId]);
  if (body.noticeConsent !== undefined) await exec('UPDATE users SET notice_consent=$1, consent_at=now() WHERE id=$2', [body.noticeConsent, req.session.userId]);
  if (body.avatarData !== undefined) await exec('UPDATE users SET avatar_data=$1 WHERE id=$2', [body.avatarData || null, req.session.userId]);
  if (body.name !== undefined || body.noticeConsent !== undefined || body.avatarData !== undefined) invalidateUserCache(req.session.userId);
  res.json({ ok: true });
});

/** The scan/submit sound, shared by every device signed in to this account. */
router.get('/me/sound', async (req, res) => {
  const u = await one('SELECT scan_sound FROM users WHERE id=$1', [req.session.userId]);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ data: u?.scan_sound || null });
});
router.put('/me/sound', async (req, res) => {
  const b = parse(z.object({ data: z.union([z.string().max(1_450_000).regex(/^data:audio\/[\w.+-]+;base64,[A-Za-z0-9+/=]+$/, 'mp3, m4a, wav 같은 소리 파일로 올려 주세요.'), z.null()]) }), req.body);
  await exec('UPDATE users SET scan_sound=$1 WHERE id=$2', [b.data, req.session.userId]);
  invalidateUserCache(req.session.userId);
  res.json({ ok: true });
});

const settingsSchema = z
  .object({
    schoolName: zText(80),
    schoolLevel: z.enum(['els', 'mis', 'his']),
    schoolOfficeCode: zText(10),
    schoolCode: zText(10),
    schoolGrade: zText(2),
    schoolClass: zText(10),
    comciganCode: zText(10),
    comciganName: zText(80),
    defaultSchoolYear: zInt(1, 12),
    defaultSemester: zInt(1, 2),
    dayStart: zTime,
    dayEnd: zTime,
    timetableColorBy: z.enum(['grade', 'subject']),
    projectCategories: z.array(zText(20).min(1)).min(1).max(12),
    periods: z.array(z.object({ period: zInt(1, 12), start: zTime, end: zTime })).max(12),
    timetableCycleStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    lunchStart: zTime,
    lunchEnd: zTime,
    dailyKakao: zBool,
    dailyKakaoTime: zTime,
    morningKakaoTime: z.union([z.literal(''), zTime]),
    deadlineKakaoTime: z.union([z.literal(''), zTime]),
    weeklyKakao: zBool,
    materialTasks: zBool,
    mockExamsEnabled: zBool,
    dailyStudyGoal: zInt(10, 960),
    dayResetHour: zInt(0, 6),
    travelBufferMinutes: zInt(0, 60),
    autoDinner: zBool,
    autoPlaceNextDay: zBool,
    materialLocations: z.array(zText(80).min(1)).max(60),
    homeTripAt: z.union([z.literal(''), zTime]),
    homeTripMinutes: zInt(0, 180),
    subjects: z.array(zText(20).min(1)).max(20),
    kioskFaceSleep: zBool,
    kioskHead: zBool,
    kioskUse: zBool,
    managed: z.object({
      on: zBool,
      times: z.array(z.tuple([zTime, zTime])).min(1).max(16),
      days: z.record(z.enum(['0', '1', '2', '3', '4', '5', '6']), z.array(zInt(1, 16)).max(16)),
      duty: z.record(z.enum(['0', '1', '2', '3', '4', '5', '6']), z.array(zInt(1, 16)).max(16)).optional(),
      dutyUrl: z.string().trim().max(300).regex(/^$|^https:\/\/(link\.millionz\.kr|(www\.)?greenlamp\.kr)\//, '그린램프 시간표 링크를 넣어 주세요.').optional(),
    }),
    entryExceptions: z.array(z.tuple([zTime, zTime])).max(6),
    greenlampSeat: z.string().trim().max(12).regex(/^$|^[A-Za-z][A-Za-z0-9.\- ]{0,11}$/),
    subjectAliases: z.record(zText(30).min(1), zText(30).min(1)).refine((o) => Object.keys(o).length <= 40, '너무 많아요.'),
  })
  .partial()
  .refine((s) => !s.dayStart || !s.dayEnd || s.dayStart !== s.dayEnd, '하루 시작과 끝 시간이 같아요.')
  .refine((s) => !s.dayStart || !s.dayEnd || s.dayEnd > s.dayStart || s.dayEnd <= '06:00', '자정을 넘기는 끝 시간은 새벽 6시까지 정할 수 있어요.');

router.patch('/settings', async (req, res) => {
  const patch = parse(settingsSchema, req.body);
  const user = await getUser(req.session.userId);
  const next = { ...userSettings(user), ...patch };
  // A day that ends after midnight (e.g. 07:00–02:00) must not roll over before it ends.
  const merged = withDefaults(next);
  const win = dayWindow(merged.dayStart, merged.dayEnd);
  if (win.overnight) {
    if (win.end - 1440 > 6 * 60) throw badRequest('자정을 넘기는 끝 시간은 새벽 6시까지 정할 수 있어요.');
    const needed = Math.ceil((win.end - 1440) / 60);
    if (merged.dayResetHour < needed) next.dayResetHour = Math.min(6, needed);
  }
  await saveSettings(req.session.userId, next);
  // a new 그린램프 시간표 link: read it now (then every ten minutes)
  const url = String(/** @type {any} */ (next).managed?.dutyUrl ?? '');
  if (url && url !== String(/** @type {any} */ (userSettings(user))?.managed?.dutyUrl ?? '')) {
    const { fetchDutyLink, applyDuty } = await import('../lib/greenlamp.js');
    const { getIntegration } = await import('../lib/accounts.js');
    const creds = await getIntegration(req.session.userId, 'greenlamp').catch(() => null);
    const d = await fetchDutyLink(url, creds?.id ? { id: creds.id, pw: creds.pw } : null).catch(() => null);
    if (d && await applyDuty(req.session.userId, d).catch(() => false)) {
      return res.json({ ok: true, settings: withDefaults(userSettings(await getUser(req.session.userId))), duty: true });
    }
  }
  res.json({ ok: true, settings: withDefaults(next) });
});

/** Everything the home screen needs in one round trip. */
router.get('/dashboard', async (req, res) => {
  const userId = req.session.userId;
  // Material daily-share tasks are prepared by the background maintenance job, never during a dashboard read.
  const today = todayKST(withDefaults(userSettings(await getUser(userId))).dayResetHour);
  const monday = mondayOf(today);
  const sunday = addDays(monday, 6);
  const [todayTasks, overdue, upcoming, projects, memos, weekChanges, counts, recentFiles] = await Promise.all([
    many(`SELECT * FROM tasks WHERE user_id=$1 AND due_date=$2 AND NOT dropped ORDER BY completed, start_time NULLS LAST, priority`, [userId, today]),
    many(`SELECT * FROM tasks WHERE user_id=$1 AND due_date<$2 AND completed=false AND NOT dropped ORDER BY due_date LIMIT 20`, [userId, today]),
    many(`SELECT * FROM assessments WHERE user_id=$1 AND deadline BETWEEN $2 AND $3 AND status<>'submitted' ORDER BY deadline LIMIT 12`, [userId, today, addDays(today, 30)]),
    many(`SELECT p.*, (SELECT max(log_date) FROM project_logs l WHERE l.project_id=p.id) AS last_log
          FROM projects p WHERE user_id=$1 AND status='active' ORDER BY pinned DESC, due_date NULLS LAST LIMIT 6`, [userId]),
    many(`SELECT id, title, body, color, pinned, updated_at, drawing FROM memos WHERE user_id=$1 ORDER BY pinned DESC, updated_at DESC LIMIT 4`, [userId]),
    many(`SELECT * FROM weekly_schedule_entries WHERE user_id=$1 AND date BETWEEN $2 AND $3 ORDER BY date, start_time`, [userId, monday, sunday]),
    one(`SELECT
          (SELECT count(*)::int FROM files WHERE user_id=$1) AS files,
          (SELECT count(*)::int FROM tasks WHERE user_id=$1 AND completed=false AND NOT dropped AND due_date BETWEEN $2 AND $3) AS week_open,
          (SELECT count(*)::int FROM tasks WHERE user_id=$1 AND completed=true AND due_date BETWEEN $2 AND $3) AS week_done,
          (SELECT count(*)::int FROM projects WHERE user_id=$1 AND status='active') AS active_projects`, [userId, monday, sunday]),
    many(`SELECT id, original_name, mime_type, size, created_at FROM files WHERE user_id=$1 ORDER BY created_at DESC LIMIT 5`, [userId]),
  ]);
  res.json({ today, monday, sunday, todayTasks, overdue, upcoming, projects, memos, weekChanges, counts, recentFiles });
});

/** How much of each part of the site I have used (row counts): menus I never used stay out of the way. */
router.get('/me/usage', async (req, res) => {
  const row = /** @type {Record<string, number>} */ (await one(`SELECT
    (SELECT count(*)::int FROM daily_notes WHERE user_id=$1) AS planner,
    (SELECT count(*)::int FROM study_sessions WHERE user_id=$1) AS study,
    (SELECT count(*)::int FROM materials WHERE user_id=$1) AS materials,
    (SELECT count(*)::int FROM lectures WHERE user_id=$1) AS lectures,
    (SELECT count(*)::int FROM mock_exam_records WHERE user_id=$1) AS mock,
    (SELECT count(*)::int FROM assessments WHERE user_id=$1) AS assessments,
    (SELECT count(*)::int FROM grades WHERE user_id=$1) + (SELECT count(*)::int FROM gradebooks WHERE user_id=$1) AS grades,
    (SELECT count(*)::int FROM supplies WHERE user_id=$1) AS supplies,
    (SELECT count(*)::int FROM projects WHERE user_id=$1) AS projects,
    (SELECT count(*)::int FROM memos WHERE user_id=$1) AS memos,
    (SELECT count(*)::int FROM files WHERE user_id=$1) AS files,
    (SELECT count(*)::int FROM integrations WHERE user_id=$1 AND provider IN ('gmail','icloud_mail','imap','outlook')) AS mail,
    (SELECT count(*)::int FROM habits WHERE user_id=$1) AS habits`, [req.session.userId]));
  res.json({
    '/planner': row.planner, '/study': row.study, '/materials': row.materials, '/lectures': row.lectures, '/mock-exams': row.mock,
    '/assessments': row.assessments, '/grades': row.grades, '/supplies': row.supplies, '/projects': row.projects, '/memos': row.memos,
    '/files': row.files, '/mail': row.mail, '/habits': row.habits,
  });
});

export default router;
