// @ts-check
import { logger } from './logger.js';
import { exec, many, one, tx } from '../db/pool.js';
import { getIntegration, saveIntegration } from './accounts.js';
import { addDays, todayKST } from './dates.js';
import { badRequest, upstream } from './errors.js';
import { uuid } from './crypto.js';

const BASE = 'https://www.greenlamp.kr';
export const GREENLAMP_SUBJECT = '그린램프';
const STUDY_FROM_CAFE = /** @type {boolean} */ (false);

/** Cookies from a response, merged into a jar. */
function keep(/** @type {Map<string, string>} */ jar, /** @type {Response} */ res) {
  for (const line of res.headers.getSetCookie?.() ?? []) {
    const [pair] = line.split(';');
    const i = pair.indexOf('=');
    if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}
const cookieHeader = (/** @type {Map<string, string>} */ jar) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

/** "5시간 26분" / "26분" / "5시간" → minutes. */
export function minutesOf(/** @type {string} */ s) {
  const h = s.match(/(\d+)\s*시간/);
  const m = s.match(/(\d+)\s*분/);
  return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
}

/** Read the numbers from the 이용정보 page. */
export function parseUseInfo(/** @type {string} */ html) {
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const yesterday = text.match(/어제\s*학습시간\s*((?:\d+\s*시간\s*)?(?:\d+\s*분)?)/);
  const total = text.match(/총\s*학습시간\s*((?:\d+\s*시간\s*)?(?:\d+\s*분)?)/);
  const period = text.match(/이용기간\s*(\d{2})\.(\d{2})\.(\d{2})\s*~\s*(\d{2})\.(\d{2})\.(\d{2})/);
  const last = text.match(/최근이용일\s*(\d{2})\.(\d{2})\.(\d{2})/);
  if (!yesterday && !total) return null;
  return {
    yesterday: yesterday ? minutesOf(yesterday[1]) : 0,
    total: total ? minutesOf(total[1]) : 0,
    periodStart: period ? `20${period[1]}-${period[2]}-${period[3]}` : null,
    lastUsed: last ? `20${last[1]}-${last[2]}-${last[3]}` : null,
  };
}

const textOf = (/** @type {string} */ h) => h.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/**
 * 그린벨 page: the reading room and the seat the student is in right now ("-" for both when not inside: 외출 or 퇴실).
 * @returns {{ room: string, seat: string } | null}
 */
export function parseSeat(/** @type {string} */ html) {
  const after = (/** @type {string} */ label) => {
    const i = html.indexOf(label);
    if (i < 0) return null;
    const m = html.slice(i).match(/<div class="value">\s*(?:<div class="value">)?\s*([\s\S]*?)\s*<\/div>/);
    return m ? textOf(m[1]) : null;
  };
  const room = after('내가 이용 중 열람실'), seat = after('내 좌석');
  if (room == null && seat == null) return null;
  const clean = (/** @type {string | null} */ v) => (!v || v === '-' ? '' : v);
  return { room: clean(room), seat: clean(seat) };
}

/**
 * 그린벨's "방해 회원 위치" part, signed in: the seats around the student's own (what each choice says, its value, and
 * whether it is taken or free when the page marks it), so the room around the seat can be shown.
 */
export function parseNearby(/** @type {string} */ html) {
  const i = html.indexOf('noise-group');
  if (i < 0) return [];
  const part = html.slice(i, html.indexOf('greenbellGroup2', i) > 0 ? html.indexOf('greenbellGroup2', i) : i + 20000);
  /** @type {string[][]} */
  const rows = [];
  for (const m of part.matchAll(/<(input|button|li|label|span|div)\b([^>]*)>([\s\S]*?)<\/\1>|<input\b([^>]*)>/gi)) {
    const attrs = m[2] ?? m[4] ?? '';
    const text = textOf(m[3] ?? '');
    const value = (attrs.match(/value="([^"]*)"/) ?? [])[1] ?? '';
    const cls = (attrs.match(/class="([^"]*)"/) ?? [])[1] ?? '';
    const off = /disabled|checked/.test(attrs) ? (attrs.match(/disabled|checked/) ?? [''])[0] : '';
    if (text || value) rows.push([text, value, cls, off]);
  }
  return rows.slice(0, 200);
}

/** The rows of every table on a page, as text cells (the 마이페이지 lists: 스퀘어 이용, 관리 내역 …). */
export function parseRows(/** @type {string} */ html) {
  /** @type {string[][]} */
  const rows = [];
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = (tr.match(/<t[hd][\s\S]*?<\/t[hd]>/gi) ?? []).map(textOf);
    if (cells.some(Boolean)) rows.push(cells);
  }
  return rows.slice(0, 60);
}

/**
 * 그린램프 개별 학습 시간표 (popScheduleView): rows "N교시 | HH:MM~HH:MM | 월 … 일", a mark in the 교시 the member must be
 * there. Returns the clock times and, per weekday (0 = 일), the marked rows (1 = the first row), or null.
 */
export function parseDuty(/** @type {string} */ html) {
  /** @type {[string, string][]} */
  const times = [];
  /** @type {Record<string, number[]>} */
  const duty = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = tr.match(/<t[hd][\s\S]*?<\/t[hd]>/gi) ?? [];
    if (cells.length < 9 || !/\d+\s*교시/.test(textOf(cells[0] ?? ''))) continue;
    const t = /(\d{1,2}:\d{2})\s*[~\-–]\s*(\d{1,2}:\d{2})/.exec(textOf(cells[1] ?? ''));
    if (!t) continue;
    times.push([t[1].padStart(5, '0'), t[2].padStart(5, '0')]);
    const row = times.length;
    // 월 … 일 → 1 … 6, 0
    cells.slice(2, 9).forEach((c, i) => {
      const on = /<(img|svg|i)\b/i.test(c) || /class=["'][^"']*\b(on|check\w*|active|sel\w*|chk\w*)\b/i.test(c) || /[✓✔Vv●○O]/.test(textOf(c));
      if (on) duty[String((i + 1) % 7)].push(row);
    });
  }
  return times.length ? { times, duty } : null;
}

/**
 * A 개별 학습 시간표 link (link.millionz.kr/… or greenlamp.kr/…popScheduleView…), read as it is; when it needs a
 * signed-in member, with the given 그린램프 account. The parsed { times, duty } or null.
 */
export async function fetchDutyLink(/** @type {string} */ url, /** @type {{ id: string, pw: string } | null} */ creds = null) {
  if (!/^https:\/\/(link\.millionz\.kr|(www\.)?greenlamp\.kr)\//.test(url)) return null;
  const headers = { 'User-Agent': 'Mozilla/5.0 (INFOtype)', Accept: 'text/html' };
  const plain = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(12_000) }).catch(() => null);
  const first = plain?.ok ? parseDuty(await plain.text()) : null;
  if (first || !creds?.id) return first;
  const jar = new Map();
  const a = await fetch(`${BASE}/contents/front/user/login.asp`, { headers, redirect: 'manual', signal: AbortSignal.timeout(12_000) }).catch(() => null);
  if (a) keep(jar, a);
  const login = await fetch(`${BASE}/contents/front/user/login.asp`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', Cookie: cookieHeader(jar), Referer: `${BASE}/contents/front/user/login.asp` },
    body: new URLSearchParams({ act: 'frontLogin', go_url: '', web_id: creds.id, web_pw: creds.pw }), redirect: 'manual', signal: AbortSignal.timeout(12_000),
  }).catch(() => null);
  if (!login) return null;
  keep(jar, login);
  const r = await fetch(url, { headers: { ...headers, Cookie: cookieHeader(jar) }, redirect: 'follow', signal: AbortSignal.timeout(12_000) }).catch(() => null);
  return r?.ok ? parseDuty(await r.text()) : null;
}

const LISTS = /** @type {const} */ ([['square', 'squareUseList.asp?menu=lm0108'], ['watch', 'watchList.asp?menu=lm0103'], ['registration', 'registrationList.asp?menu=lm0102'], ['membership', 'membershipInfo.asp?menu=lm0107']]);

/** Sign in to greenlamp.kr and read the study summary. */
export async function fetchGreenlamp(/** @type {string} */ id, /** @type {string} */ pw, withLists = false, dutyUrl = '') {
  const jar = new Map();
  const headers = { 'User-Agent': 'Mozilla/5.0 (INFOtype)', Accept: 'text/html,application/json' };
  const first = await fetch(`${BASE}/contents/front/user/login.asp`, { headers, redirect: 'manual', signal: AbortSignal.timeout(12_000) });
  keep(jar, first);
  const body = new URLSearchParams({ act: 'frontLogin', go_url: '', web_id: id, web_pw: pw });
  const login = await fetch(`${BASE}/contents/front/user/login.asp`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', Cookie: cookieHeader(jar), Referer: `${BASE}/contents/front/user/login.asp` },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(12_000),
  });
  keep(jar, login);
  const result = await login.json().catch(() => null);
  if (!result || result.result_code !== 'success') throw badRequest('그린램프 아이디나 비밀번호가 맞지 않아요.');
  const page = await fetch(`${BASE}/contents/front/mypage/useInfo.asp?menu=lm0101`, { headers: { ...headers, Cookie: cookieHeader(jar) }, redirect: 'manual', signal: AbortSignal.timeout(12_000) });
  const info = parseUseInfo(await page.text());
  if (!info) throw upstream('그린램프 이용정보를 읽지 못했어요.');
  const get = async (/** @type {string} */ path) => {
    const r = await fetch(`${BASE}${path}`, { headers: { ...headers, Cookie: cookieHeader(jar) }, redirect: 'manual', signal: AbortSignal.timeout(12_000) });
    return r.ok ? r.text() : '';
  };
  // where the student sits right now (그린벨 shows it to the signed-in member)
  const bell = await get('/contents/front/contact/greenbell.asp').catch(() => '');
  const seat = parseSeat(bell);
  /** @type {Record<string, string[][]> | null} */
  let lists = null;
  if (withLists) {
    lists = {};
    let dutyLink = dutyUrl;
    for (const [k, path] of LISTS) {
      const html = await get(`/contents/front/mypage/${path}`).catch(() => '');
      lists[k] = parseRows(html);
      // the member's own 개별 학습 시간표 is linked from their pages
      const m = /(\/contents\/front\/training\/popScheduleView\.asp\?[^"'\s<>]+)/.exec(html);
      if (m && !dutyLink) dutyLink = `${BASE}${m[1].replace(/&amp;/g, '&')}`;
    }
    if (dutyLink) {
      const r = await fetch(dutyLink, { headers: { ...headers, Cookie: cookieHeader(jar) }, redirect: 'follow', signal: AbortSignal.timeout(12_000) }).catch(() => null);
      const parsed = r?.ok ? parseDuty(await r.text()) : null;
      if (parsed) lists.duty = /** @type {any} */ ([[JSON.stringify(parsed)]]);
    }
    lists.nearby = parseNearby(bell);
    // pages that may show which seats are free (register a seat, 스퀘어석): what they say, and where their scripts ask
    for (const [k, path] of /** @type {const} */ ([['location', '/contents/front/mypage/registrationLocation.asp'], ['squarePage', '/contents/front/mypage/squareUseList.asp?menu=lm0108']])) {
      const html = await get(path).catch(() => '');
      const urls = [...new Set([...html.matchAll(/["'](\/?[\w\/.-]*\.asp[^"'\s]*)["']/g)].map((m) => m[1]).filter((u) => !/menu\/|user\/|common\//.test(u)))].slice(0, 30);
      const text = textOf(html.replace(/<header[\s\S]*?<\/header>/i, '').replace(/<footer[\s\S]*?<\/footer>/i, '')).slice(0, 1500);
      lists[k] = [[text], ...urls.map((u) => [u])];
    }
  }
  return { ...info, seat, lists };
}

/**
 * One study session per day for the study café, replacing what was recorded for that day before.
 * Time already recorded under any subject or study mode stays inside the day's total, so only
 * the remaining membership time is kept as 그린램프.
 */
async function putDay(/** @type {any} */ client, /** @type {string} */ userId, /** @type {string} */ date, /** @type {number} */ minutes) {
  await client.query(`DELETE FROM study_sessions WHERE user_id=$1 AND date=$2 AND subject=$3 AND mode='manual'`, [userId, date, GREENLAMP_SUBJECT]);
  // 그린램프 is the 독서실 (being there, not studying): it is kept out of the study totals (입실·퇴실 stay in cafe_visits)
  if (STUDY_FROM_CAFE === false) return;
  const given = await client.query(`SELECT COALESCE(sum(minutes),0)::int AS m FROM study_sessions WHERE user_id=$1 AND date=$2`, [userId, date]);
  const m = Math.min(720, Math.round(minutes)) - Number(given.rows[0]?.m ?? 0);
  if (m < 1) return;
  const started = new Date(`${date}T09:00:00+09:00`);
  await client.query(
    `INSERT INTO study_sessions(id,user_id,subject,started_at,ended_at,minutes,date,mode) VALUES($1,$2,$3,$4,$5,$6,$7,'manual')`,
    [uuid(), userId, GREENLAMP_SUBJECT, started, new Date(started.getTime() + m * 60_000), m, date],
  );
}

/** A subject study session is already part of that day's café time, not extra: take its minutes out of the 그린램프 row. */
export async function carveFromDay(/** @type {string} */ userId, /** @type {string} */ date, /** @type {number} */ minutes) {
  const row = await one(`SELECT id, minutes FROM study_sessions WHERE user_id=$1 AND date=$2 AND subject=$3 AND mode='manual'`, [userId, date, GREENLAMP_SUBJECT]);
  if (!row) return;
  const left = Number(row.minutes) - minutes;
  if (left < 1) await exec('DELETE FROM study_sessions WHERE id=$1', [row.id]);
  else await exec(`UPDATE study_sessions SET minutes=$2, ended_at=started_at + make_interval(mins => $2::int) WHERE id=$1`, [row.id, left]);
}

/**
 * Which days to write: yesterday exactly, and the days since the last sync (or since the membership
 * started) sharing whatever part of the total is not accounted for yet.
 * @returns {[string, number][]}
 */
export function planDays(/** @type {any} */ saved, /** @type {{ yesterday: number, total: number, periodStart: string | null }} */ info, /** @type {string} */ yesterday) {
  const samePeriod = saved?.periodStart === info.periodStart;
  const seenTotal = samePeriod ? Number(saved?.total ?? 0) : 0;
  const lastDay = samePeriod && saved?.lastDay ? saved.lastDay : null;
  if (lastDay === yesterday) return saved.yesterday === info.yesterday ? [] : [[yesterday, info.yesterday]];
  /** @type {[string, number][]} */
  const out = [[yesterday, info.yesterday]];
  const from = lastDay ? addDays(lastDay, 1) : info.periodStart ?? yesterday;
  /** @type {string[]} */
  const gap = [];
  for (let d = from; d < yesterday; d = addDays(d, 1)) gap.push(d);
  // What the previous sync recorded for its own yesterday is already part of seenTotal.
  const rest = Math.max(0, info.total - seenTotal - info.yesterday);
  if (gap.length && rest > 0) {
    const each = Math.floor(rest / gap.length);
    let left = rest - each * gap.length;
    for (const d of gap) {
      out.push([d, each + (left > 0 ? 1 : 0)]);
      if (left > 0) left--;
    }
  }
  return out;
}

/**
 * Today's café time, from a known starting point only. greenlamp.kr gives the membership total and yesterday's
 * exact time, never today's, so today is the total minus what the total was when today began:
 *  - seen before today's first visit (최근이용일 is an earlier day): the total itself is that starting point;
 *  - or yesterday's starting point plus yesterday's exact time.
 * With neither, today's time is not known and nothing is written (guessing it from old records once showed
 * 12 hours on a day with no study).
 * @returns {{ minutes: number, base: { day: string, total: number } | null }}
 */
export function todayFromBase(/** @type {any} */ saved, /** @type {{ total: number, yesterday: number, periodStart: string | null, lastUsed: string | null }} */ info, /** @type {string} */ today, /** @type {string} */ yesterday, elapsed = (() => { const n = new Date(Date.now() + 9 * 3600e3); return n.getUTCHours() * 60 + n.getUTCMinutes(); })()) {
  const prev = saved?.periodStart === info.periodStart ? saved?.base : null;
  if (info.lastUsed !== today) return { minutes: 0, base: { day: today, total: info.total } };
  const base = prev?.day === today ? prev
    : prev?.day === yesterday ? { day: today, total: Number(prev.total) + info.yesterday }
      : null;
  if (!base) return { minutes: 0, base: null };
  return { minutes: Math.max(0, Math.min(720, elapsed, info.total - Number(base.total))), base };
}

/** Today's time so far: the membership total minus what is already recorded on earlier days. */
export const todayMinutes = (/** @type {number} */ total, /** @type {number} */ before) => Math.max(0, Math.min(720, total - before));

/**
 * Bring the study café's time into the study log. greenlamp.kr only shows yesterday's time and the
 * total for the current membership, so yesterday is recorded exactly, any days that were missed
 * (including the days before the first sync) share the rest of the total evenly, and today gets what
 * the total has beyond all earlier days.
 */
export async function syncGreenlamp(/** @type {string} */ userId) {
  const saved = await getIntegration(userId, 'greenlamp');
  if (!saved?.id) return null;
  // the 마이페이지 lists change slowly: read every ten minutes; the seat every look
  const withLists = !saved.listsAt || Date.now() - Date.parse(saved.listsAt) > 10 * 60_000;
  const { getUser, userSettings, saveSettings } = await import('./accounts.js');
  const settings = userSettings(await getUser(userId));
  const info = await fetchGreenlamp(saved.id, saved.pw, withLists, String(settings.managed?.dutyUrl ?? ''));
  // 의무 교시 from the 개별 학습 시간표: kept in the settings for 의무/자율 (tasks still go into every 교시)
  const dutyRow = info.lists?.duty?.[0]?.[0];
  if (dutyRow && settings.managed) {
    try { await applyDuty(userId, JSON.parse(dutyRow)); } catch (e) { logger.warn({ userId, err: /** @type {Error} */ (e).message }, 'greenlamp duty failed'); }
  }
  await noteSeat(userId, saved.seat ?? null, info.seat).catch((e) => logger.warn({ userId, err: e.message }, 'greenlamp seat failed'));
  const outToldAt = await outNotice(userId, saved).catch(() => null);
  const yesterday = addDays(todayKST(), -1);
  const days = planDays(saved, info, yesterday);
  const today = todayKST();
  const now = todayFromBase(saved, info, today, yesterday);
  await tx(async (client) => {
    for (const [date, minutes] of days) await putDay(client, userId, date, minutes);
    await putDay(client, userId, today, now.minutes);
  });
  // every look is kept for a day (a new membership period starts over), and the visits are read from them
  const at = new Date().toISOString();
  const looks = [...(saved.periodStart === info.periodStart && Array.isArray(saved.looks) ? saved.looks : []), { t: at, total: info.total }]
    .filter((x) => Date.now() - Date.parse(x.t) < 36 * 3600e3).slice(-2400);
  await noteVisit(userId, looks).catch((e) => logger.warn({ userId, err: e.message }, 'greenlamp visit failed'));
  await saveIntegration(userId, 'greenlamp', { ...saved, ...(info.seat ? { seat: { ...info.seat, at } } : {}), ...(info.lists ? { lists: info.lists, listsAt: at } : {}), total: info.total, yesterday: info.yesterday, lastDay: yesterday, periodStart: info.periodStart, base: now.base, syncedAt: at, looks, error: null, ...(outToldAt ? { outToldAt } : {}) });
  return { ...info, days: days.length };
}

/**
 * greenlamp.kr adds a visit to the total only when the seat is left (외출 or 퇴실). So a total that grew by N minutes
 * between two looks means a visit of N minutes ended in between: it ended about halfway between the looks, and began
 * N minutes before that. The looks are a few minutes apart, so the times are off by at most half of that.
 * @returns {{ entered: Date, left: Date, minutes: number, error: number } | null}
 */
export function visitFrom(/** @type {any} */ saved, /** @type {{ total: number, periodStart: string | null }} */ info, now = Date.now()) {
  if (!saved?.syncedAt || saved.periodStart !== info.periodStart) return null;
  const grew = info.total - Number(saved.total ?? 0);
  if (grew < 1 || grew > 720) return null;
  const last = Date.parse(saved.syncedAt);
  const gap = Math.max(0, now - last);
  // a long gap (the server slept) cannot place the end: it is taken as now, with that much doubt
  const left = gap <= 90 * 60_000 ? last + gap / 2 : now;
  return { entered: new Date(left - grew * 60_000), left: new Date(left), minutes: grew, error: Math.round((gap <= 90 * 60_000 ? gap / 2 : gap) / 60_000) };
}

const hmKST = (/** @type {Date} */ d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

/**
 * The visit that just ended, read from the looks so far (time, total), whichever way greenlamp.kr counts:
 *  - if the total grows only when the seat is left, one jump between two looks is one visit, ended between them;
 *  - if it grows while the student sits, the looks that keep growing are one visit, ended at the last growing look.
 * A visit is known once a look shows no more growth after it.
 * @param {{ t: string, total: number }[]} looks oldest first, the last is now
 * @returns {{ entered: Date, left: Date, minutes: number, error: number } | null}
 */
export function visitFromLooks(looks) {
  const n = looks.length;
  if (n < 3) return null;
  const grow = (/** @type {number} */ i) => Number(looks[i].total) - Number(looks[i - 1].total);
  if (grow(n - 1) !== 0 || grow(n - 2) <= 0) return null; // the last look shows nothing new, the one before did
  let k = n - 2;
  let minutes = 0;
  while (k >= 1 && grow(k) > 0) { minutes += grow(k); k--; }
  const first = k + 1, last = n - 2;
  if (minutes < 1 || minutes > 720) return null;
  const tPrev = Date.parse(looks[first - 1].t), tLast = Date.parse(looks[last].t);
  const gap = Math.max(0, Date.parse(looks[last].t) - Date.parse(looks[last - 1].t));
  // one jump: it ended between the two looks; several growing looks: it ended at the last of them
  const left = first === last ? (gap <= 90 * 60_000 ? tPrev + gap / 2 : tLast) : tLast;
  const error = Math.round((first === last ? (gap <= 90 * 60_000 ? gap / 2 : gap) : Math.max(0, Date.parse(looks[n - 1].t) - tLast) / 2) / 60_000);
  return { entered: new Date(left - minutes * 60_000), left: new Date(left), minutes, error };
}

async function noteVisit(/** @type {string} */ userId, /** @type {{ t: string, total: number }[]} */ looks) {
  const v = visitFromLooks(looks);
  if (!v) return;
  const { userSettings, getUser } = await import('./accounts.js');
  const reset = Number(userSettings(await getUser(userId)).dayResetHour ?? 4);
  const day = new Date(v.entered.getTime() + 9 * 3600e3 - reset * 3600e3).toISOString().slice(0, 10);
  // the same visit is kept once
  if (await one(`SELECT 1 FROM cafe_visits WHERE user_id=$1 AND abs(EXTRACT(EPOCH FROM (left_at - $2::timestamptz))) < 600 AND minutes=$3`, [userId, v.left, v.minutes])) return;
  await exec('INSERT INTO cafe_visits(id, user_id, date, entered_at, left_at, minutes, error_minutes) VALUES($1,$2,$3,$4,$5,$6,$7)', [uuid(), userId, day, v.entered, v.left, v.minutes, v.error]);
  // the parents hear of going out only once it is past 15 minutes (outNotice): a step out to the 화장실 is not told
}

/** The seat gone 15 minutes or more and not told yet: the parents hear of it now (once per going out). */
async function outNotice(/** @type {string} */ userId, /** @type {any} */ saved) {
  const gone = await one(`SELECT at FROM greenlamp_seats WHERE user_id=$1 ORDER BY at DESC LIMIT 1`, [userId]).catch(() => null);
  const last = await one(`SELECT room, seat FROM greenlamp_seats WHERE user_id=$1 AND seat <> '' ORDER BY at DESC LIMIT 1`, [userId]).catch(() => null);
  const cur = await one(`SELECT seat FROM greenlamp_seats WHERE user_id=$1 ORDER BY at DESC LIMIT 1`, [userId]).catch(() => null);
  if (!gone || cur?.seat) return null;
  const at = new Date(gone.at).getTime();
  if (Date.now() - at < 15 * 60_000 || saved?.outToldAt === new Date(at).toISOString()) return null;
  const { notify } = await import('./push.js');
  await notify(userId, 'parents', { title: '독서실 나감', body: `${hmKST(new Date(at))} · ${[last?.room, last?.seat].filter(Boolean).join(' ')}`, tag: 'cafe-out' });
  return new Date(at).toISOString();
}

/**
 * The seat as 그린램프 shows it, minute by minute: coming in (a seat appears) and going out (it goes) are kept with
 * their time, and the parents hear of coming in at once (going out is told when the visit's minutes are counted).
 */
async function noteSeat(/** @type {string} */ userId, /** @type {any} */ before, /** @type {{ room: string, seat: string } | null} */ now) {
  if (!now) return;
  const was = before?.seat ?? '';
  if (was === now.seat) return;
  await exec('INSERT INTO greenlamp_seats(id, user_id, room, seat) VALUES($1,$2,$3,$4)', [uuid(), userId, now.room, now.seat]);
  const { seatChanged } = await import('./seatBus.js');
  seatChanged(userId);
  const { notify } = await import('./push.js');
  // coming in: told, unless it is back from a step out of under 15 minutes (화장실); going out is told by outNotice
  // once it has lasted 15 minutes
  if (!was && now.seat) {
    const gone = await one(`SELECT at FROM greenlamp_seats WHERE user_id=$1 AND seat = '' ORDER BY at DESC LIMIT 1 OFFSET 0`, [userId]).catch(() => null);
    const short = Boolean(gone) && Date.now() - new Date(gone?.at).getTime() < 15 * 60_000;
    if (!short) await notify(userId, 'parents', { title: '독서실 입실', body: `${hmKST(new Date())} · ${[now.room, now.seat].filter(Boolean).join(' ')}`, tag: 'cafe-in' });
  }
  else if (was && now.seat) await notify(userId, 'parents', { title: '좌석 이동', body: `${hmKST(new Date())} · ${[now.room, now.seat].filter(Boolean).join(' ')}`, tag: 'cafe-move' });
}

/** Where the student is in the 독서실 now, from the 그린램프 seat and the kiosk. */
/** 그린램프 만촌 좌석 이름: C.S05 = 클래스룸1 싱글석 5번, C12 = 클래스룸2 셀석 12번, G03 = 그린스퀘어. */
export function seatInfo(/** @type {string} */ raw) {
  const t = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  const p2 = (/** @type {string} */ n) => String(Number(n)).padStart(2, '0');
  let m = /^C\.?S\.?-?(\d+)/.exec(t);
  if (m) return { label: `C.S${p2(m[1])}`, zone: 'desk', room: '클래스룸1', kind: '싱글석' };
  m = /^C-?(\d+)/.exec(t);
  if (m) return { label: `C${p2(m[1])}`, zone: 'cell', room: '클래스룸2', kind: '셀석' };
  m = /^G-?(\d+)/.exec(t);
  if (m) return { label: `G${p2(m[1])}`, zone: 'square', room: '그린스퀘어', kind: '자유석' };
  return t ? { label: t, zone: 'other', room: '', kind: '' } : null;
}

/**
 * The seat the student is registered to (등록 내역 · 회원 정보 · 좌석 등록 화면): the first 클래스룸 seat name found there,
 * newest rows first. 스퀘어 (G) is never a registered seat.
 */
export function registeredSeat(/** @type {Record<string, string[][]> | null | undefined} */ lists) {
  if (!lists) return '';
  for (const k of ['registration', 'membership', 'location']) {
    for (const row of lists[k] ?? []) {
      for (const cell of row) {
        const m = /(?:^|[^A-Za-z])(C\s?\.?\s?S\s?\.?\s?\d{1,3}|C\s?\d{1,3})(?!\d)/i.exec(String(cell));
        if (m) { const info = seatInfo(m[1]); if (info && info.zone !== 'square') return info.label; }
      }
    }
  }
  return '';
}

/** 좌석 이동 (one seat to another without 퇴실): the times of those looks, so a visit 그린램프 ended there is not a 퇴실 */
export async function seatMoves(/** @type {string} */ userId, /** @type {number} */ from, /** @type {number} */ to) {
  const rows = await many(`SELECT at, seat FROM greenlamp_seats WHERE user_id=$1 AND at BETWEEN $2 AND $3 ORDER BY at`, [userId, new Date(from - 12 * 3600e3), new Date(to)]).catch(() => []);
  /** @type {number[]} */
  const out = [];
  rows.forEach((/** @type {any} */ r, /** @type {number} */ i) => { const p = /** @type {any} */ (rows[i - 1]); if (p?.seat && r.seat && p.seat !== r.seat) out.push(new Date(r.at).getTime()); });
  return out;
}
/** a visit end within 3 minutes of a 좌석 이동 */
export const isMoveEnd = (/** @type {number[]} */ moves, /** @type {number} */ t) => moves.some((m) => Math.abs(m - t) <= 3 * 60_000);

/** 그린램프 has a seat given to the student right now (looked at within 10 minutes): without it, no 착석 and no kiosk screen. */
export async function glSeatNow(/** @type {string} */ userId) {
  const saved = await getIntegration(userId, 'greenlamp').catch(() => null);
  const seat = saved?.seat ?? null;
  // a fresh look decides; a look that could not read the seat (or a sync that failed) keeps the last seat 그린램프 gave,
  // until it says the seat is gone (a seat is given at 입실 and taken back at 퇴실)
  if (seat?.at && Date.now() - Date.parse(seat.at) < 10 * 60_000) return Boolean(seat.seat);
  const last = await one(`SELECT seat, at FROM greenlamp_seats WHERE user_id=$1 ORDER BY at DESC LIMIT 1`, [userId]).catch(() => null);
  const out = await one(`SELECT left_at FROM cafe_visits WHERE user_id=$1 AND left_at IS NOT NULL ORDER BY left_at DESC LIMIT 1`, [userId]).catch(() => null);
  if (!last?.seat || Date.now() - new Date(last.at).getTime() > 16 * 3600e3) return false;
  return !(out?.left_at && new Date(out.left_at).getTime() > new Date(last.at).getTime());
}

export async function whereNow(/** @type {string} */ userId) {
  const saved = await getIntegration(userId, 'greenlamp').catch(() => null);
  const seat = saved?.seat ?? null;
  const fresh = seat?.at && Date.now() - Date.parse(seat.at) < 10 * 60_000;
  const { currentSeat } = await import('../routes/kiosk.js');
  const k = await currentSeat(userId).catch(() => null);
  const inside = Boolean(fresh && seat.seat);
  // the desk is the kiosk seeing the face: 그린램프 having a seat (even the student's own) does not say it. A 'seated' the
  // kiosk kept without a face for 10 minutes, while 그린램프 has the student inside, is the lounge (or 스퀘어), not the desk.
  const face = await one(`SELECT 1 AS x FROM kiosk_seen WHERE user_id=$1 AND last_at > now() - interval '10 minutes' UNION ALL SELECT 1 FROM material_sessions WHERE user_id=$1 AND ended_at IS NULL UNION ALL SELECT 1 FROM open_sittings WHERE user_id=$1 LIMIT 1`, [userId]).catch(() => null);
  // 키오스크 사용 off (설정): a 클래스룸 seat inside is the desk, by the seat number alone
  const kioskOn = (await import('./accounts.js').then(async (a) => a.userSettings(await a.getUser(userId).catch(() => null))?.kioskUse).catch(() => true)) !== false;
  const atDesk = kioskOn ? k?.kind === 'seated' && !(inside && (/^G/i.test(seat.seat) || !face)) : inside && !/^G/i.test(seat.seat);
  // the seat the kiosk is at: learnt from where 그린램프 has the student while the kiosk sees them
  // each student's own seat, from 그린램프 (the seat they are registered to); else learnt from where 그린램프 has them while
  // the kiosk sees them
  const { getUser, userSettings } = await import('./accounts.js');
  const set = String(userSettings(await getUser(userId).catch(() => null))?.greenlampSeat ?? '').trim();
  // the first seat 그린램프 showed comes first; 설정, its registration or a learnt seat only before any was seen
  const reg = registeredSeat(saved?.lists);
  // the fixed seat: the first 클래스룸 seat 그린램프 ever showed for the student
  const firstSeat = String((await one(`SELECT seat FROM greenlamp_seats WHERE user_id=$1 AND seat <> '' AND seat !~* '^G' ORDER BY at ASC LIMIT 1`, [userId]).catch(() => null))?.seat ?? '');
  let home = seatInfo(firstSeat || set || reg || saved?.homeSeat || '')?.label ?? '';
  if (!set && !reg && atDesk && inside && !/^G/i.test(seat.seat) && seatInfo(seat.seat)?.label !== home) {
    home = seatInfo(seat.seat)?.label ?? seat.seat;
    await saveIntegration(userId, 'greenlamp', { ...saved, homeSeat: home }).catch(() => undefined);
  }
  // at the desk with no seat known yet: the seat 그린램프 has now, else the last one it had (the name always shows)
  if (atDesk && !home) {
    const last = inside ? { seat: seat.seat } : await one(`SELECT seat FROM greenlamp_seats WHERE user_id=$1 AND seat <> '' AND seat !~* '^G' ORDER BY at DESC LIMIT 1`, [userId]).catch(() => null);
    home = last?.seat ? (seatInfo(last.seat)?.label ?? String(last.seat)) : '';
  }
  /** @type {'desk' | 'square' | 'other' | 'lounge' | 'out' | 'unknown'} */
  let place = 'unknown';
  if (atDesk) place = 'desk';
  else if (fresh && !seat.seat) place = 'out';
  else if (inside && /^G/i.test(seat.seat)) place = 'square';
  // sitting at another seat (not the kiosk's): studying there, not away
  else if (inside && home && seatInfo(seat.seat)?.label !== home) place = 'other';
  else if (inside) place = 'lounge';
  const info = inside ? seatInfo(seat.seat) : null;
  const homeInfo = home ? seatInfo(home) : null;
  return { place, room: inside ? (info?.room || seat.room) : '', seat: inside ? (info?.label ?? seat.seat) : '', kind: info?.kind ?? '', zone: info?.zone ?? '', home, homeZone: homeInfo?.zone ?? '', homeRoom: homeInfo?.room ?? '', homeKind: homeInfo?.kind ?? '', since: seat?.at ?? null, kiosk: k?.kind ?? null, kioskOn };
}

export async function greenlampUsers() {
  return (await many(`SELECT user_id FROM integrations WHERE provider='greenlamp'`)).map((r) => r.user_id);
}



/**
 * 의무 교시 from a 개별 학습 시간표 into the settings: the duty marks, and the clock times too when the table's differ
 * (the 독서실's table is the source). True when something changed.
 */
export async function applyDuty(/** @type {string} */ userId, /** @type {{ times: [string, string][], duty: Record<string, number[]> }} */ d) {
  const { getUser, userSettings, saveSettings } = await import('./accounts.js');
  const settings = userSettings(await getUser(userId));
  if (!settings.managed || !d?.times?.length) return false;
  const sameTimes = JSON.stringify(d.times) === JSON.stringify(settings.managed.times);
  if (sameTimes && JSON.stringify(d.duty) === JSON.stringify(settings.managed.duty)) return false;
  await saveSettings(userId, { ...settings, managed: { ...settings.managed, times: sameTimes ? settings.managed.times : d.times.slice(0, 16), duty: d.duty } });
  return true;
}

/** Every user with a 시간표 link in the settings: read it (as is, or with their 그린램프 account) and apply it. */
export async function syncDutyLinks() {
  const rows = await many(`SELECT id FROM users WHERE settings_json::jsonb->'managed'->>'dutyUrl' LIKE 'https://%'`).catch(() => []);
  const { getUser, userSettings, getIntegration } = await import('./accounts.js');
  for (const r of rows) {
    const st = userSettings(await getUser(r.id).catch(() => null));
    const url = String(st?.managed?.dutyUrl ?? '');
    if (!url) continue;
    const creds = await getIntegration(r.id, 'greenlamp').catch(() => null);
    const d = await fetchDutyLink(url, creds?.id ? { id: creds.id, pw: creds.pw } : null).catch(() => null);
    if (d) await applyDuty(r.id, d).catch((e) => logger.warn({ userId: r.id, err: e.message }, 'duty link apply failed'));
  }
}
