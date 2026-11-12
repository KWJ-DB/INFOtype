// @ts-check
import { Router } from 'express';
import { logger } from '../lib/logger.js';
import { exec } from '../db/pool.js';
import { getUser, saveIntegration, saveSettings, userSettings } from '../lib/accounts.js';
import { uuid } from '../lib/crypto.js';
import { clearComciganCache, comciganWeeks, searchSchools, storeRelayed } from '../lib/comcigan.js';
import { classTimetable, cleanNumber, clearTimetableCache, compact, expand, neis, neisKey } from '../lib/neis.js';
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

/** Find my school on 컴시간 by name (and region) and remember its code. */
async function linkComcigan(/** @type {string} */ userId) {
  const user = await getUser(userId);
  const s = userSettings(user);
  const name = String(s.schoolName || '');
  if (!name) return null;
  const hits = (await searchSchools(name)).filter((h) => h.name === name);
  const office = String(s.schoolOfficeName || '');
  const best = hits.length === 1 ? hits[0] : hits.find((h) => office.startsWith(h.region.slice(0, 2)));
  if (!best) return null;
  await saveSettings(userId, { ...s, comciganCode: best.code, comciganName: best.name });
  clearComciganCache();
  return { name: best.name, region: best.region };
}

/** Week data the site fetched from 컴시간 on the student's side (the API server itself is refused there). */
router.post('/comcigan/push', async (req, res) => {
  const b = parse(z.object({ code: z.string().regex(/^\d{1,10}$/), name: zText(80), weeks: z.array(z.string().max(900_000)).min(1).max(2) }), req.body);
  const s = withDefaults(userSettings(await getUser(req.session.userId)));
  const grade = String(s.schoolGrade || s.defaultSchoolYear || '').replace(/\D/g, '');
  const klass = String(s.schoolClass || '').replace(/\D/g, '');
  if (!grade || !klass) throw badRequest('학년과 반을 먼저 정해 주세요.');
  const read = await storeRelayed(b.code, b.weeks, grade, klass);
  if (!read) throw badRequest('컴시간 자료에서 우리 반 시간표를 읽지 못했어요.');
  if (s.comciganCode !== b.code) await saveSettings(req.session.userId, { ...userSettings(await getUser(req.session.userId)), comciganCode: b.code, comciganName: b.name });
  clearTimetableCache(req.session.userId);
  res.json({ ok: true, weeks: read });
});

router.post('/comcigan/link', async (req, res) => {
  const linked = await linkComcigan(req.session.userId).catch((error) => {
    logger.warn({ err: String(error) }, 'comcigan link');
    throw upstream(error?.comci ? `${error.message}.` : '컴시간에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  });
  if (!linked) throw badRequest('컴시간에서 우리 학교를 찾지 못했어요. 학교 이름을 확인해 주세요.');
  res.json({ ok: true, ...linked });
});

router.post('/settings', async (req, res) => {
  const b = parse(
    z.object({
      schoolName: zText(80),
      schoolOfficeCode: zText(10),
      schoolOfficeName: zText(40).default(''),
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
  for (const k of academicCache.keys()) if (k.startsWith(`${req.session.userId}|`)) academicCache.delete(k);
  clearComciganCache();
  // Link 컴시간 for the same school when it can be found unambiguously (it has the A/B sections).
  const comcigan = await linkComcigan(req.session.userId).catch(() => null);
  res.json({ ok: true, comcigan, apiKeySaved: Boolean(apiKey || (await neisKey(req.session.userId))) });
});

/** Connection status for the school screens (is a NEIS key set?). */
router.get('/status', async (req, res) => {
  const s = withDefaults(userSettings(await getUser(req.session.userId)));
  res.json({
    configured: Boolean(s.schoolOfficeCode && s.schoolCode),
    comciganCode: String(s.comciganCode || ''),
    schoolOffice: String(s.schoolOfficeName || ''),
    comcigan: Boolean(s.comciganCode),
    comciganLoaded: Boolean(s.comciganCode) && Boolean(await comciganWeeks(s).catch(() => null)),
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
        `INSERT INTO timetable(id,user_id,weekday,period,subject,week_pattern) VALUES($1,$2,$3,$4,$5,'every')
         ON CONFLICT(user_id,weekday,period,week_pattern) DO UPDATE SET subject=excluded.subject`,
        [uuid(), req.session.userId, weekday, l.period, l.subject.slice(0, 80)],
      );
      saved++;
    }
  }
  res.json({ saved, week: from });
});

/** @type {Map<string, { at: number, data: any[] }>} */
const mealCache = new Map();

/** School meals for a date range, cached for 3 hours (shared by the meals screen and the watch widget). */
export async function schoolMeals(/** @type {string} */ userId, /** @type {string} */ from, /** @type {string} */ to) {
  const { s, key } = await schoolContext(userId);
  const cacheKey = `${userId}|${from}|${to}`;
  const hit = mealCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 3 * 60 * 60 * 1000) return hit.data;
  const rows = await neis('mealServiceDietInfo', { ATPT_OFCDC_SC_CODE: s.schoolOfficeCode, SD_SCHUL_CODE: s.schoolCode, MLSV_FROM_YMD: compact(from), MLSV_TO_YMD: compact(to) }, key);
  const data = rows.map((r) => ({
    date: expand(r.MLSV_YMD),
    meal: r.MMEAL_SC_NM,
    menu: String(r.DDISH_NM || '')
      .split(/<br\s*\/?>/i)
      .map((/** @type {string} */ line) => line.replace(/\s*\([\d.\s]+\)\s*$/, '').trim())
      .filter(Boolean),
    calories: r.CAL_INFO || '',
  }));
  mealCache.set(cacheKey, { at: Date.now(), data });
  return data;
}

/** School meals for a date range (default: this week). */
router.get('/meals', async (req, res) => {
  const from = isValidDate(req.query.from) ? String(req.query.from) : mondayOf(todayKST());
  const to = isValidDate(req.query.to) ? String(req.query.to) : addDays(from, 4);
  res.json(await schoolMeals(req.session.userId, from, to));
});

/** 학사일정 (academic calendar) for a range, filtered to my grade. Shared by the calendar screen and the daily message. */
/** @type {Map<string, { at: number, data: any[] }>} */
/** "토요휴업일" (every Saturday) is noise on a calendar; any spelling of it is left out everywhere. */
export const isSaturdayOff = (/** @type {unknown} */ title) => /토요\s*휴업/.test(String(title || ''));

const academicCache = new Map();

/** The school's calendar for a range. Cached for an hour; if NEIS fails or is slow, the last good copy is shown instead of nothing. */
export async function academicEvents(/** @type {string} */ userId, /** @type {string} */ from, /** @type {string} */ to) {
  const key = `${userId}|${from}|${to}`;
  const hit = academicCache.get(key);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.data;
  try {
    const data = await loadAcademicEvents(userId, from, to);
    academicCache.set(key, { at: Date.now(), data });
    return data;
  } catch (error) {
    logger.warn({ userId, from, to, err: /** @type {Error} */ (error).message }, 'academic calendar fetch failed');
    if (hit) return hit.data;
    throw error;
  }
}

async function loadAcademicEvents(/** @type {string} */ userId, /** @type {string} */ from, /** @type {string} */ to) {
  const user = await getUser(userId);
  const s = withDefaults(userSettings(user));
  if (!s.schoolOfficeCode || !s.schoolCode) return [];
  const rows = await neis('SchoolSchedule', { ATPT_OFCDC_SC_CODE: s.schoolOfficeCode, SD_SCHUL_CODE: s.schoolCode, AA_FROM_YMD: compact(from), AA_TO_YMD: compact(to) }, await neisKey(userId));
  const myGrade = Number(String(s.schoolGrade || '').replace(/\D/g, '')) || 0;
  return rows
    .filter((r) => r.EVENT_NM && !isSaturdayOff(r.EVENT_NM))
    .map((r) => ({
      date: expand(r.AA_YMD),
      title: r.EVENT_NM,
      detail: r.EVENT_CNTNT || '',
      holiday: r.SBTR_DD_SC_NM === '휴업일' || r.SBTR_DD_SC_NM === '공휴일',
      grades: ['ONE', 'TW', 'THREE', 'FR', 'FIV', 'SIX'].map((k, i) => (r[`${k}_GRADE_EVENT_YN`] === 'Y' ? i + 1 : 0)).filter(Boolean),
    }))
    .filter((e) => !myGrade || !e.grades.length || e.grades.includes(myGrade));
}

/** 학사일정 (academic calendar) for a range, default: this month ±. */
router.get('/calendar', async (req, res) => {
  await schoolContext(req.session.userId);
  const today = todayKST();
  const from = isValidDate(req.query.from) ? String(req.query.from) : `${today.slice(0, 7)}-01`;
  const to = isValidDate(req.query.to) ? String(req.query.to) : addDays(from, 92);
  res.json(await academicEvents(req.session.userId, from, to));
});

export default router;
