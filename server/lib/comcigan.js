// @ts-check
import { addDays } from './dates.js';
import { logger } from './logger.js';

/**
 * 컴시간(comci.net) class timetable. It has no official API: the page `/st` names a route and a
 * search prefix, schools are searched with an EUC-KR query, and a week's data is a JSON blob
 * requested with a base64 token. Section names such as 영어A or 기가B are part of its subject names.
 */
import { exec, many } from '../db/pool.js';

export let BASE = 'http://comci.net:4082';
const TIMEOUT_MS = 10_000;
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15', Accept: '*/*', 'Accept-Language': 'ko-KR,ko;q=0.9' };

/** @param {string} url */
async function getText(url) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { ...HEADERS, Referer: `${BASE}/st` } });
  } catch (error) {
    throw Object.assign(new Error(`컴시간 서버에 접속하지 못했어요 (${String(/** @type {any} */ (error)?.cause?.code || /** @type {any} */ (error)?.name || error)})`), { comci: 'network' });
  }
  if (!res.ok) throw Object.assign(new Error(`컴시간 서버가 응답하지 않아요 (HTTP ${res.status})`), { comci: 'network' });
  return new TextDecoder('utf-8').decode(await res.arrayBuffer());
}

/** The JSON is followed by padding; cut after the last closing brace. */
export function parseBlob(/** @type {string} */ text) {
  return JSON.parse(text.slice(0, text.lastIndexOf('}') + 1));
}

/** @type {Map<string, string> | null} */
let euckrMap = null;
/** Percent-encode a name the way 컴시간 expects (EUC-KR), without needing an encoder library. */
export function encodeEucKr(/** @type {string} */ text) {
  if (!euckrMap) {
    euckrMap = new Map();
    const dec = new TextDecoder('euc-kr');
    for (let lead = 0xb0; lead <= 0xc8; lead++) {
      for (let trail = 0xa1; trail <= 0xfe; trail++) {
        const ch = dec.decode(new Uint8Array([lead, trail]));
        if (ch.length === 1 && ch !== '�') euckrMap.set(ch, `%${lead.toString(16).toUpperCase()}%${trail.toString(16).toUpperCase()}`);
      }
    }
  }
  let out = '';
  for (const ch of text) {
    if (/[A-Za-z0-9]/.test(ch)) out += ch;
    else {
      const mapped = euckrMap.get(ch);
      if (!mapped) throw new Error(`지원하지 않는 글자: ${ch}`);
      out += mapped;
    }
  }
  return out;
}

/** @type {{ route: string, search: string, prefix: string, at: number } | null} */
let endpointCache = null;
/** Route and prefixes change now and then, so read them from the start page. */
async function endpoint(force = false) {
  if (!force && endpointCache && Date.now() - endpointCache.at < 6 * 3600_000) return endpointCache;
  let page;
  try {
    page = await getText(`${BASE}/st`);
  } catch (error) {
    // The address itself moves now and then; the public student page (컴시간학생.kr) always frames the current one.
    const home = await getText('http://xn--s39aj90b0nb2xw6xh.kr').catch(() => '');
    const found = home.match(/(https?:\/\/[\w.-]+(?::\d+)?)\/st\b/i)?.[1];
    if (!found || found === BASE) throw error;
    BASE = found;
    page = await getText(`${BASE}/st`);
  }
  // The route and prefix live in the page's script (or in a script file it loads).
  const read = (/** @type {string} */ text) => ({
    url: text.match(/url\s*:\s*['"]\.?\/?(\d+)\?(\w+)['"]/),
    sc: text.match(/sc_data\(\s*['"](\d+_)['"]/),
  });
  let { url, sc } = read(page);
  if (!url || !sc) {
    for (const src of [...page.matchAll(/<script[^>]+src=['"]([^'"]+)['"]/gi)].map((m) => m[1]).slice(0, 6)) {
      const text = await getText(new URL(src, `${BASE}/st`).href).catch(() => '');
      const more = read(text);
      url = url || more.url; sc = sc || more.sc;
      if (url && sc) break;
    }
  }
  if (!url || !sc) throw Object.assign(new Error('컴시간 페이지 형식이 바뀌어서 읽지 못했어요'), { comci: 'format' });
  endpointCache = { route: url[1], search: url[2], prefix: sc[1], at: Date.now() };
  return endpointCache;
}

async function withEndpoint(/** @type {(e: NonNullable<typeof endpointCache>) => Promise<any>} */ fn) {
  try {
    return await fn(await endpoint());
  } catch {
    return fn(await endpoint(true));
  }
}

/** @returns {Promise<{ region: string, name: string, code: string }[]>} */
export async function searchSchools(/** @type {string} */ name) {
  const data = await withEndpoint(async (e) => parseBlob(await getText(`${BASE}/${e.route}?${e.search}${encodeEucKr(name.trim())}`)));
  return (data['학교검색'] || []).map((/** @type {any[]} */ r) => ({ region: String(r[1]), name: String(r[2]), code: String(r[3]) }));
}

/** @param {string} code @param {1 | 2} r 1 = the week after the school's current week data starts, 2 = the one after. */
export async function fetchWeek(code, r) {
  return withEndpoint(async (e) => parseBlob(await getText(`${BASE}/${e.route}?${Buffer.from(`${e.prefix}${code}_0_${r}`).toString('base64')}`)));
}

/**
 * One week of my class from a 컴시간 blob. `자료147` is the current timetable (cells starting with ">"
 * were changed), `자료481` the regular one.
 * @param {any} data
 * @param {string | number} grade
 * @param {string | number} klass
 * @returns {{ monday: string, days: Map<string, { lessons: { period: number, subject: string, changed: boolean, was: string, teacher: string }[], removed: { period: number, was: string }[] }> } | null}
 */
export function parseWeek(data, grade, klass) {
  const sep = Number(data?.['분리']) > 0 ? Number(data['분리']) : 1000;
  // 컴시간 renames its 자료NNN fields from time to time, so they are recognised by shape, with the known names tried first.
  const entries = Object.entries(data || {}).filter(([k, v]) => /^자료/.test(k) && Array.isArray(v));
  const isTeacherList = (/** @type {any[]} */ v) => v.length > 3 && v.slice(1).filter((x) => typeof x === 'string' && /^[가-힣]{1,4}\*?$/.test(x)).length >= Math.max(3, (v.length - 1) * 0.6);
  const strings = entries.filter(([, v]) => v.length > 3 && v.slice(1).filter((/** @type {any} */ x) => typeof x === 'string').length >= (v.length - 1) * 0.8);
  // Teacher names ("김*", "이선") and subject names are both lists of strings; the subjects are the one that is not names of people.
  const teachers = /** @type {string[]} */ (strings.find(([k, v]) => k !== '자료492' && isTeacherList(v))?.[1] || []);
  /** @type {string[]} */
  const names = Array.isArray(data?.['자료492']) ? data['자료492']
    : /** @type {string[]} */ (strings.filter(([, v]) => v !== teachers).sort((a, b) => b[1].length - a[1].length)[0]?.[1] || []);
  // Timetables are [grade][class][day][period]; the one for this week marks changed cells or simply differs from the regular one.
  const tables = entries.filter(([, v]) => Array.isArray(v?.[Number(grade)]?.[Number(klass)]?.[1]) && v[Number(grade)][Number(klass)].slice(1, 6).every((/** @type {any} */ d) => !d || (Array.isArray(d) && d.every((x) => typeof x === 'number' || typeof x === 'string'))));
  const marked = (/** @type {any} */ v) => JSON.stringify(v?.[Number(grade)]?.[Number(klass)] ?? '').includes('>');
  const current = data?.['자료147'] ?? tables.find(([, v]) => marked(v))?.[1] ?? data?.['자료481'] ?? tables[tables.length - 1]?.[1];
  const regular = data?.['자료481'] ?? tables.find(([, v]) => v !== current)?.[1] ?? current;
  const mine = current?.[Number(grade)]?.[Number(klass)];
  const start = String(data?.['시작일'] || '').match(/^\d{4}-\d{2}-\d{2}$/)?.[0];
  if (!Array.isArray(mine) || !start) return null;
  const regularMine = regular?.[Number(grade)]?.[Number(klass)];
  // A cell packs teacher and subject. With 분리 100 the teacher comes first; otherwise the subject does.
  const subjectIndex = (/** @type {number} */ code) => (sep === 100 ? code % sep : Math.floor(code / sep));
  const teacherIndex = (/** @type {number} */ code) => (sep === 100 ? Math.floor(code / sep) : code % sep);
  const subjectOf = (/** @type {number} */ code) => (code > 0 ? String(names[subjectIndex(code)] || '') : '');
  const teacherOf = (/** @type {number} */ code) => (code > 0 ? String(teachers[teacherIndex(code)] || '').replace(/\*$/, '') : '');
  const days = new Map();
  for (let d = 1; d <= 5; d++) {
    const day = mine[d];
    if (!Array.isArray(day)) continue;
    const base = regularMine?.[d];
    const count = Math.max(Number(day[0]) || 0, Number(base?.[0]) || 0);
    /** @type {{ period: number, subject: string, changed: boolean, was: string, teacher: string }[]} */
    const lessons = [];
    /** @type {{ period: number, was: string }[]} */
    const removed = [];
    for (let p = 1; p <= count; p++) {
      const cell = day[p];
      const changed = typeof cell === 'string' && cell.startsWith('>');
      const subject = subjectOf(Number(String(cell ?? 0).replace('>', '')) || 0);
      const was = changed ? subjectOf(Number(base?.[p]) || 0) : '';
      const teacher = teacherOf(Number(String(cell ?? 0).replace('>', '')) || 0);
      if (subject) lessons.push({ period: p, subject, changed, was, teacher });
      else if (changed && was) removed.push({ period: p, was });
    }
    days.set(addDays(start, d - 1), { lessons, removed });
  }
  return { monday: start, days };
}

/** @type {Map<string, { at: number, value: any }>} */
const weekCache = new Map();

/**
 * The weeks 컴시간 publishes for my class (this and next). Null if it is not set up or unreachable.
 * @param {{ comciganCode?: string, schoolGrade?: string, defaultSchoolYear?: number, schoolClass?: string }} settings
 */
export async function comciganWeeks(settings) {
  const code = String(settings.comciganCode || '');
  const grade = String(settings.schoolGrade || settings.defaultSchoolYear || '').replace(/\D/g, '');
  const klass = String(settings.schoolClass || '').replace(/\D/g, '');
  if (!code || !grade || !klass) return null;
  const key = `${code}|${grade}|${klass}`;
  const hit = weekCache.get(key);
  if (hit && Date.now() - hit.at < (hit.value ? 15 : 1) * 60_000) return hit.value;
  /** @type {Awaited<ReturnType<typeof parseWeek>>[]} */
  let weeks = [];
  try {
    // What the site relayed from the student's network comes first; the API asks 컴시간 itself only when that is missing or old.
    const stored = await many("SELECT data FROM comcigan_blobs WHERE code=$1 AND fetched_at > now() - interval '8 days' ORDER BY r", [code]).catch(() => []);
    weeks = stored.map((row) => parseWeek(row.data, grade, klass)).filter(Boolean);
    if (!weeks.length) {
      const blobs = await Promise.all([fetchWeek(code, 1), fetchWeek(code, 2)].map((p) => p.catch(() => null)));
      weeks = blobs.map((b) => (b ? parseWeek(b, grade, klass) : null)).filter(Boolean);
    }
  } catch (error) {
    logger.warn({ err: String(error) }, 'comcigan');
  }
  const value = weeks.length ? { weeks: new Set(weeks.map((w) => w?.monday)), days: new Map(weeks.flatMap((w) => [...(w?.days ?? [])])) } : null;
  weekCache.set(key, { at: Date.now(), value });
  return value;
}

export function clearComciganCache() {
  weekCache.clear();
}

/** Keep week data the site fetched on the student's side. Returns how many weeks could be read for this class. */
export async function storeRelayed(/** @type {string} */ code, /** @type {string[]} */ texts, /** @type {string} */ grade, /** @type {string} */ klass) {
  let ok = 0;
  for (let i = 0; i < texts.length && i < 2; i++) {
    let data;
    try { data = parseBlob(texts[i]); } catch { continue; }
    if (!parseWeek(data, grade, klass)) continue;
    await exec('INSERT INTO comcigan_blobs(code, r, data, fetched_at) VALUES($1,$2,$3::jsonb,now()) ON CONFLICT(code, r) DO UPDATE SET data=excluded.data, fetched_at=now()', [code, i + 1, JSON.stringify(data)]);
    ok += 1;
  }
  if (ok) weekCache.clear();
  return ok;
}
