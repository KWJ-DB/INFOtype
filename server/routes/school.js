// @ts-check
import { Router } from 'express';
import { config } from '../config.js';
import { getIntegration, getUser, saveIntegration, saveSettings, userSettings } from '../lib/accounts.js';
import { addDays, isValidDate, mondayOf, todayKST, weekdayOf } from '../lib/dates.js';
import { badRequest, upstream } from '../lib/errors.js';
import { parse, z, zText } from '../lib/validate.js';

const router = Router();
const NEIS = 'https://open.neis.go.kr/hub';
const compact = (/** @type {string} */ d) => d.replaceAll('-', '');
const expand = (/** @type {string} */ d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

async function neisKey(/** @type {string} */ userId) {
  return config.neisApiKey || (await getIntegration(userId, 'neis'))?.apiKey || '';
}

/**
 * Call a NEIS Open API endpoint. Returns [] when NEIS reports "no data" (INFO-200).
 * @param {string} endpoint
 * @param {Record<string, string>} params
 * @param {string} key
 */
async function neis(endpoint, params, key) {
  const url = new URL(`${NEIS}/${endpoint}`);
  url.search = new URLSearchParams({ Type: 'json', pIndex: '1', pSize: '1000', ...(key ? { KEY: key } : {}), ...params }).toString();
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  } catch {
    throw upstream('나이스(NEIS) 서버에 연결하지 못했어요.');
  }
  if (!res.ok) throw upstream(`나이스(NEIS) 응답 오류 (${res.status})`);
  const data = await res.json();
  const block = data?.[endpoint];
  if (!block) {
    const code = data?.RESULT?.CODE;
    if (code === 'INFO-200') return [];
    throw upstream(data?.RESULT?.MESSAGE || '나이스(NEIS) 데이터를 읽지 못했어요.');
  }
  return /** @type {any[]} */ (block[1]?.row || []);
}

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
  res.json({ ok: true, apiKeySaved: Boolean(apiKey || (await neisKey(req.session.userId))) });
});

/** Class timetable for a week (Mon–Fri) from NEIS. */
router.get('/timetable', async (req, res) => {
  const { s, key } = await schoolContext(req.session.userId);
  const grade = String(req.query.grade || s.schoolGrade || '');
  const klass = String(req.query.class || s.schoolClass || '');
  if (!grade || !klass) throw badRequest('학년과 반을 골라 주세요.');
  const from = mondayOf(isValidDate(req.query.from) ? String(req.query.from) : todayKST());
  const to = addDays(from, 4);
  const endpoint = `${s.schoolLevel || 'his'}Timetable`;
  const rows = await neis(endpoint, { ATPT_OFCDC_SC_CODE: s.schoolOfficeCode, SD_SCHUL_CODE: s.schoolCode, GRADE: grade, CLASS_NM: klass, TI_FROM_YMD: compact(from), TI_TO_YMD: compact(to) }, key);
  const days = Array.from({ length: 5 }, (_, i) => {
    const date = addDays(from, i);
    const lessons = rows
      .filter((r) => r.ALL_TI_YMD === compact(date))
      .map((r) => ({ period: Number(r.PERIO) || 0, subject: String(r.ITRT_CNTNT || '').replace(/^-/, '').trim() }))
      .sort((a, b) => a.period - b.period);
    return { date, weekday: weekdayOf(date), lessons };
  });
  res.json({ from, to, grade, class: klass, days });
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
