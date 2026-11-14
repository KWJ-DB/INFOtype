// @ts-check
import { config } from '../config.js';
import { getIntegration } from './accounts.js';
import { addDays } from './dates.js';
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
 * Without an API key NEIS only returns 5 rows per request (sample mode), so all pages are read.
 * @param {string} endpoint
 * @param {Record<string, string>} params
 * @param {string} key
 */
export async function neis(endpoint, params, key) {
  const size = key ? 1000 : 5;
  const first = await neisPage(endpoint, { ...params, pIndex: '1', pSize: String(size) }, key);
  // Without a key NEIS answers 5 rows at a time: the first answer says how many rows exist, so the other pages are asked together.
  const pages = Math.min(60, Math.ceil(first.total / size));
  if (first.rows.length < size || pages <= 1) return first.rows;
  const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => neisPage(endpoint, { ...params, pIndex: String(i + 2), pSize: String(size) }, key)));
  return [first.rows, ...rest.map((r) => r.rows)].flat();
}

async function neisPage(/** @type {string} */ endpoint, /** @type {Record<string, string>} */ params, /** @type {string} */ key) {
  const url = new URL(`${NEIS}/${endpoint}`);
  url.search = new URLSearchParams({ Type: 'json', ...(key ? { KEY: key } : {}), ...params }).toString();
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
    if (code === 'INFO-200') return { rows: /** @type {any[]} */ ([]), total: 0 };
    if (code === 'ERROR-290' || code === 'ERROR-300') throw upstream('나이스 인증키가 올바르지 않아요. 학교 설정에서 인증키를 확인해 주세요.');
    throw upstream(data?.RESULT?.MESSAGE || '나이스(NEIS) 데이터를 읽지 못했어요.');
  }
  const rows = /** @type {any[]} */ (block[1]?.row || []);
  const total = Number(block[0]?.head?.[0]?.list_total_count) || rows.length;
  return { rows, total };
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
        // "토요휴업일" and other day-off rows are not lessons.
        if (!subject || !period || /휴업|휴무|휴교/.test(subject)) continue;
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
