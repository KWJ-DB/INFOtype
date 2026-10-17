// @ts-check
import { config } from '../config.js';
import { getIntegration } from './accounts.js';
import { addDays, mondayOf } from './dates.js';
import { upstream } from './errors.js';
import { logger } from './logger.js';

const NEIS = 'https://open.neis.go.kr/hub';
export const compact = (/** @type {string} */ d) => d.replaceAll('-', '');
export const expand = (/** @type {string} */ d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

export async function neisKey(/** @type {string} */ userId) {
  return config.neisApiKey || (await getIntegration(userId, 'neis'))?.apiKey || '';
}

/**
 * Call a NEIS Open API endpoint. Returns [] when NEIS reports "no data" (INFO-200).
 * Without an API key NEIS only returns 5 rows per request (sample mode).
 * @param {string} endpoint
 * @param {Record<string, string>} params
 * @param {string} key
 */
export async function neis(endpoint, params, key) {
  const url = new URL(`${NEIS}/${endpoint}`);
  url.search = new URLSearchParams({ Type: 'json', pIndex: '1', pSize: key ? '1000' : '5', ...(key ? { KEY: key } : {}), ...params }).toString();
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
    if (code === 'ERROR-290' || code === 'ERROR-300') throw upstream('나이스 인증키가 올바르지 않아요. 학교 설정에서 인증키를 확인해 주세요.');
    throw upstream(data?.RESULT?.MESSAGE || '나이스(NEIS) 데이터를 읽지 못했어요.');
  }
  return /** @type {any[]} */ (block[1]?.row || []);
}

/** @type {Map<string, { at: number, data: Map<string, { period: number, subject: string }[]> }>} */
const cache = new Map();
const TTL = 3 * 60 * 60 * 1000;

/**
 * My class's timetable from NEIS for a date range, as lessons per date.
 * Cached for a few hours. Returns null when the school, grade or class is not set.
 * @param {string} userId
 * @param {Record<string, any>} s user settings
 * @param {string} from
 * @param {string} to
 */
export async function classTimetable(userId, s, from, to) {
  const grade = cleanNumber(s.schoolGrade || s.defaultSchoolYear);
  const klass = cleanNumber(s.schoolClass);
  if (!s.schoolOfficeCode || !s.schoolCode || !grade || !klass) return null;
  const key = await neisKey(userId);
  const cacheKey = `${userId}|${s.schoolCode}|${grade}|${klass}|${from}|${to}|${key ? 1 : 0}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < TTL) return hit.data;
  const endpoint = `${s.schoolLevel || 'his'}Timetable`;
  /** @param {string} className */
  const fetchAll = async (className) => {
    /** @type {Map<string, { period: number, subject: string }[]>} */
    const found = new Map();
    // NEIS can be slow for long ranges; ask week by week.
    for (let d = from; d <= to; d = addDays(d, 7)) {
      const end = addDays(d, 6) < to ? addDays(d, 6) : to;
      const rows = await neis(endpoint, { ATPT_OFCDC_SC_CODE: s.schoolOfficeCode, SD_SCHUL_CODE: s.schoolCode, GRADE: grade, CLASS_NM: className, TI_FROM_YMD: compact(d), TI_TO_YMD: compact(end) }, key);
      for (const r of rows) {
        const date = expand(String(r.ALL_TI_YMD));
        const subject = String(r.ITRT_CNTNT || '').replace(/^[-*\s]+/, '').trim();
        const period = Number(r.PERIO) || 0;
        if (!subject || !period) continue;
        const list = found.get(date) ?? [];
        if (!list.some((l) => l.period === period)) list.push({ period, subject });
        found.set(date, list);
      }
    }
    return found;
  };
  let byDate = await fetchAll(klass);
  // Some schools store class numbers zero-padded ("03"); if "3" found nothing at all, try that once.
  if (!byDate.size && klass.length === 1) {
    const padded = await fetchAll(klass.padStart(2, '0'));
    if (padded.size) byDate = padded;
  }
  for (const list of byDate.values()) list.sort((a, b) => a.period - b.period);
  cache.set(cacheKey, { at: Date.now(), data: byDate });
  if (cache.size > 500) cache.delete(/** @type {string} */ (cache.keys().next().value));
  return byDate;
}

/** "3반", "03", " 3 " → "3" (NEIS stores plain numbers). */
export const cleanNumber = (/** @type {unknown} */ v) => String(v ?? '').replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');

/**
 * Step-by-step check of why a class timetable does or does not load, in plain Korean.
 * Calls NEIS a handful of times (this week for my class, then wider queries to find what is wrong).
 * @param {string} userId
 * @param {Record<string, any>} s user settings
 * @param {string} from a Monday
 */
export async function diagnoseTimetable(userId, s, from) {
  /** @type {{ ok: boolean, label: string, detail: string }[]} */
  const steps = [];
  const add = (/** @type {boolean} */ ok, /** @type {string} */ label, /** @type {string} */ detail = '') => steps.push({ ok, label, detail });
  const grade = cleanNumber(s.schoolGrade || s.defaultSchoolYear);
  const klass = cleanNumber(s.schoolClass);
  const key = await neisKey(userId);
  const result = { steps, advice: '', sample: /** @type {string[]} */ ([]), classes: /** @type {string[]} */ ([]), suggestLevel: /** @type {string | null} */ (null), loaded: 0 };
  if (!s.schoolOfficeCode || !s.schoolCode) {
    add(false, '학교 연결', '설정 → 학교에서 학교를 검색해 연결해 주세요.');
    result.advice = '먼저 학교를 연결해 주세요.';
    return result;
  }
  add(true, '학교 연결', String(s.schoolName || ''));
  add(Boolean(key), '나이스 인증키', key ? '있음' : '없음 — 키가 없으면 요청마다 5줄만 받아서 시간표가 잘려요. open.neis.go.kr에서 무료로 발급받을 수 있어요.');
  if (!grade || !klass) {
    add(false, '내 학년·반', '설정 → 사용 방식에서 내 학년과 반을 숫자로 정해 주세요.');
    result.advice = '내 학년과 반을 정해 주세요.';
    return result;
  }
  const raw = String(s.schoolClass ?? '').trim();
  add(true, '내 학년·반', `${grade}학년 ${klass}반${raw && raw !== klass ? ` (입력한 "${raw}"를 숫자로 바꿔 조회해요)` : ''}`);

  const level = String(s.schoolLevel || 'his');
  const base = { ATPT_OFCDC_SC_CODE: s.schoolOfficeCode, SD_SCHUL_CODE: s.schoolCode, TI_FROM_YMD: compact(from), TI_TO_YMD: compact(addDays(from, 4)) };
  const label = /** @type {Record<string, string>} */ ({ els: '초등학교', mis: '중학교', his: '고등학교' });
  /** @param {string} lv @param {Record<string, string>} extra */
  const query = async (lv, extra) => {
    try {
      return { rows: await neis(`${lv}Timetable`, { ...base, ...extra }, key), error: '' };
    } catch (error) {
      return { rows: /** @type {any[]} */ ([]), error: /** @type {Error} */ (error).message };
    }
  };
  const fmt = (/** @type {any} */ r) => `${String(r.ALL_TI_YMD).slice(4, 6)}/${String(r.ALL_TI_YMD).slice(6, 8)} ${r.PERIO}교시 ${String(r.ITRT_CNTNT || '').replace(/^[-*\s]+/, '')}`;

  let r = await query(level, { GRADE: grade, CLASS_NM: klass });
  if (!r.rows.length && !r.error && klass.length === 1) r = await query(level, { GRADE: grade, CLASS_NM: klass.padStart(2, '0') });
  if (r.error) {
    add(false, `나이스 ${label[level] || ''} 시간표 조회`, r.error);
    result.advice = r.error;
    return result;
  }
  if (r.rows.length) {
    result.loaded = r.rows.length;
    result.sample = r.rows.slice(0, 6).map(fmt);
    const partial = !key && r.rows.length <= 5;
    add(!partial, `나이스 ${label[level] || ''} 시간표 조회`, partial ? `${r.rows.length}줄만 받았어요. 인증키가 없어서 5줄로 잘렸을 가능성이 커요.` : `이번 주 ${r.rows.length}교시 분량을 받았어요.`);
    result.advice = partial ? '나이스 인증키를 넣으면 한 주 전체가 들어와요. 설정 → 학교에서 입력해 주세요.' : '정상이에요. 시간표가 안 보이면 일정 화면을 새로 고침해 보세요.';
    return result;
  }
  add(false, `나이스 ${label[level] || ''} 시간표 조회`, `${grade}학년 ${klass}반의 이번 주 시간표가 나이스에 없어요.`);

  // Nothing for my class: is it the class number, the week, or the school type?
  const grade$ = await query(level, { GRADE: grade });
  const classes = [...new Set(grade$.rows.map((x) => String(x.CLASS_NM)))].sort((a, b) => Number(a) - Number(b));
  result.classes = classes;
  if (classes.length) {
    add(true, `${grade}학년 다른 반`, `이번 주 시간표가 있는 반: ${classes.join(', ')}`);
    result.advice = `이 학년에는 ${classes.join(', ')}반이 있어요. 내 반이 목록에 없으면 반 번호를 바꿔 주세요. 목록에 있는데도 안 나오면 선택과목제라서 반별 시간표가 나이스에 없을 수 있어요.`;
    return result;
  }
  for (const lv of ['his', 'mis', 'els'].filter((x) => x !== level)) {
    const other = await query(lv, { GRADE: grade, CLASS_NM: klass });
    if (other.rows.length) {
      result.suggestLevel = lv;
      add(false, '학교 종류', `설정은 ${label[level]}인데 ${label[lv]} 시간표에서 찾았어요.`);
      result.advice = `학교 종류가 ${label[lv]}로 바뀌어야 해요.`;
      return result;
    }
  }
  for (const [name, shift] of /** @type {[string, number][]} */ ([['지난주', -7], ['다음 주', 7]])) {
    const w = await neis(`${level}Timetable`, { ...base, TI_FROM_YMD: compact(addDays(from, shift)), TI_TO_YMD: compact(addDays(from, shift + 4)), GRADE: grade, CLASS_NM: klass }, key).catch(() => []);
    if (w.length) {
      add(true, `${name} 시간표`, '있어요. 이번 주 시간표만 아직 안 올라온 것 같아요.');
      result.advice = '학교가 이번 주 시간표를 아직 나이스에 올리지 않았어요. 올라오면 자동으로 들어와요. 그동안은 "나이스에서 가져오기"로 저장한 고정 시간표가 쓰여요.';
      return result;
    }
  }
  add(false, '나이스 시간표 데이터', '이 학교는 나이스에 반 시간표를 공개하지 않거나, 이번 학기 시간표를 올리지 않았어요.');
  result.advice = '이 학교는 나이스에 반 시간표가 없어요. 고정 시간표 화면에서 직접 입력해 주세요.';
  return result;
}

/** Same as classTimetable but never throws (used for the week view). */
export async function classTimetableSafe(/** @type {string} */ userId, /** @type {Record<string, any>} */ s, /** @type {string} */ from, /** @type {string} */ to) {
  try {
    return await classTimetable(userId, s, from, to);
  } catch (error) {
    logger.warn({ err: /** @type {Error} */ (error).message }, 'neis timetable failed');
    return null;
  }
}

export function clearTimetableCache(/** @type {string} */ userId) {
  for (const k of cache.keys()) if (k.startsWith(`${userId}|`)) cache.delete(k);
}
