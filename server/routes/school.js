// @ts-check
import { Router } from 'express';
import { exec } from '../db/pool.js';
import { getUser, saveIntegration, saveSettings, userSettings } from '../lib/accounts.js';
import { uuid } from '../lib/crypto.js';
import { classTimetable, cleanNumber, clearTimetableCache, compact, diagnoseTimetable, expand, neis, neisKey } from '../lib/neis.js';
import { withDefaults } from './me.js';
import { addDays, isValidDate, mondayOf, todayKST, weekdayOf } from '../lib/dates.js';
import { badRequest, upstream } from '../lib/errors.js';
import { parse, z, zText } from '../lib/validate.js';

const router = Router();
async function schoolContext(/** @type {string} */ userId) {
  const s = userSettings(await getUser(userId));
  if (!s.schoolOfficeCode || !s.schoolCode) throw badRequest('먼저 설정에서 학교를 검색해 연결해 주세요.');
  return { s, key: await neisKey(userId) };
}

router.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) throw badRequest('학교 이름을 두 글자 이상 입력해 주세요.');
  const rows = await neis('schoolInfo', { SCHUL_NM: q }, await neisKey(req.session.userId));
  res.json(
    rows.slice(0, 30).map((r) => ({
      officeCode: r.ATPT_OFCDC_SC_CODE,
      officeName: r.ATPT_OFCDC_SC_NM,
      schoolCode: r.SD_SCHUL_CODE,
      name: r.SCHUL_NM,
      kind: r.SCHUL_KND_SC_NM,
      level: r.SCHUL_KND_SC_NM?.includes('초') ? 'els' : r.SCHUL_KND_SC_NM?.includes('중') ? 'mis' : 'his',
      address: r.ORG_RDNMA || '',
    })),
  );
});

router.post('/settings', async (req, res) => {
  const b = parse(
    z.object({
      schoolName: zText(80),
      schoolOfficeCode: zText(10),
      schoolCode: zText(10),
      schoolLevel: z.enum(['els', 'mis', 'his']),
      schoolGrade: zText(2).default(''),
      schoolClass: zText(10).default(''),
      apiKey: zText(100).optional(),
    }),
    req.body,
  );
  const { apiKey, ...settings } = b;
  const user = await getUser(req.session.userId);
  await saveSettings(req.session.userId, { ...userSettings(user), ...settings });
  if (apiKey) await saveIntegration(req.session.userId, 'neis', { apiKey });
  clearTimetableCache(req.session.userId);
  res.json({ ok: true, apiKeySaved: Boolean(apiKey || (await neisKey(req.session.userId))) });
});

/** Connection status for the school screens (is a NEIS key set?). */
router.get('/status', async (req, res) => {
  const s = withDefaults(userSettings(await getUser(req.session.userId)));
  res.json({
    configured: Boolean(s.schoolOfficeCode && s.schoolCode),
    hasKey: Boolean(await neisKey(req.session.userId)),
    grade: String(s.schoolGrade || s.defaultSchoolYear || ''),
    class: String(s.schoolClass || ''),
    schoolName: s.schoolName || '',
  });
});

/** My class timetable for a week (Mon–Fri) from NEIS. */
router.get('/timetable', async (req, res) => {
  const { s } = await schoolContext(req.session.userId);
  const settings = withDefaults(s);
  const grade = cleanNumber(settings.schoolGrade || settings.defaultSchoolYear);
  const klass = cleanNumber(settings.schoolClass);
  if (!grade || !klass) throw badRequest('설정에서 내 학년과 반을 먼저 정해 주세요.');
  const from = mondayOf(isValidDate(req.query.from) ? String(req.query.from) : todayKST(settings.dayResetHour));
  const to = addDays(from, 4);
  const byDate = await classTimetable(req.session.userId, settings, from, to);
  const days = Array.from({ length: 5 }, (_, i) => {
    const date = addDays(from, i);
    return { date, weekday: weekdayOf(date), lessons: byDate?.get(date) ?? [] };
  });
  res.json({ from, to, grade, class: klass, days, hasKey: Boolean(await neisKey(req.session.userId)) });
});

/** Why does (or doesn't) my class timetable load? Step-by-step, in plain Korean. */
router.get('/timetable/check', async (req, res) => {
  const settings = withDefaults(userSettings(await getUser(req.session.userId)));
  const from = mondayOf(isValidDate(req.query.from) ? String(req.query.from) : todayKST(settings.dayResetHour));
  res.json(await diagnoseTimetable(req.session.userId, settings, from));
});

/** Save a NEIS week as my fixed timetable (used when NEIS has no data, e.g. vacation). */
router.post('/timetable/import', async (req, res) => {
  const { s } = await schoolContext(req.session.userId);
  const settings = withDefaults(s);
  let from = mondayOf(isValidDate(req.body?.from) ? String(req.body.from) : todayKST(settings.dayResetHour));
  let byDate = await classTimetable(req.session.userId, settings, from, addDays(from, 4));
  if (!byDate) throw badRequest('설정에서 학교와 내 학년·반을 먼저 정해 주세요.');
  if (!byDate.size) {
    // Try the previous school week (e.g. at the weekend before data is published).
    from = addDays(from, -7);
    byDate = await classTimetable(req.session.userId, settings, from, addDays(from, 4));
  }
  if (!byDate?.size) throw badRequest('나이스에 이 주 시간표가 없어요. 방학이거나 학교가 아직 올리지 않았을 수 있어요.');
  let saved = 0;
  for (const [date, lessons] of byDate) {
    const weekday = weekdayOf(date);
    for (const l of lessons) {
      await exec(
        `INSERT INTO timetable(id,user_id,weekday,period,subject) VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(user_id,weekday,period) DO UPDATE SET subject=excluded.subject`,
        [uuid(), req.session.userId, weekday, l.period, l.subject.slice(0, 80)],
      );
      saved++;
    }
  }
  res.json({ saved, week: from });
});

/** School meals for a date range (default: this week). */
router.get('/meals', async (req, res) => {
  const { s, key } = await schoolContext(req.session.userId);
  const from = isValidDate(req.query.from) ? String(req.query.from) : mondayOf(todayKST());
  const to = isValidDate(req.query.to) ? String(req.query.to) : addDays(from, 4);
  const rows = await neis('mealServiceDietInfo', { ATPT_OFCDC_SC_CODE: s.schoolOfficeCode, SD_SCHUL_CODE: s.schoolCode, MLSV_FROM_YMD: compact(from), MLSV_TO_YMD: compact(to) }, key);
  res.json(
    rows.map((r) => ({
      date: expand(r.MLSV_YMD),
      meal: r.MMEAL_SC_NM,
      menu: String(r.DDISH_NM || '')
        .split(/<br\s*\/?>/i)
        .map((/** @type {string} */ line) => line.replace(/\s*\([\d.\s]+\)\s*$/, '').trim())
        .filter(Boolean),
      calories: r.CAL_INFO || '',
    })),
  );
});

/** 학사일정 (academic calendar) for a range, default: this month ±. */
router.get('/calendar', async (req, res) => {
  const { s, key } = await schoolContext(req.session.userId);
  const today = todayKST();
  const from = isValidDate(req.query.from) ? String(req.query.from) : `${today.slice(0, 7)}-01`;
  const to = isValidDate(req.query.to) ? String(req.query.to) : addDays(from, 92);
  const rows = await neis('SchoolSchedule', { ATPT_OFCDC_SC_CODE: s.schoolOfficeCode, SD_SCHUL_CODE: s.schoolCode, AA_FROM_YMD: compact(from), AA_TO_YMD: compact(to) }, key);
  res.json(
    rows
      .filter((r) => r.EVENT_NM && r.EVENT_NM !== '토요휴업일')
      .map((r) => ({
        date: expand(r.AA_YMD),
        title: r.EVENT_NM,
        detail: r.EVENT_CNTNT || '',
        holiday: r.SBTR_DD_SC_NM === '휴업일' || r.SBTR_DD_SC_NM === '공휴일',
        grades: ['ONE', 'TW', 'THREE', 'FR', 'FIV', 'SIX'].map((k, i) => (r[`${k}_GRADE_EVENT_YN`] === 'Y' ? i + 1 : 0)).filter(Boolean),
      })),
  );
});

export default router;
