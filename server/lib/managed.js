// @ts-check
/**
 * 관리형 교시: each ticked period of the 관리형 timetable is checked once it is over.
 *  - the duty is being at the study café for it (그린램프 visits cover at least half of it); other times are free;
 *  - studied: minutes of sittings during it (shown, not judged);
 *  - school: a period during school hours (that day's classes) does not count;
 *  - missed: parents hear at once; the student is asked for a reason, and the parents hear the reason too.
 * After the day turns, the parents get the day's report.
 */
import { exec, many, one } from '../db/pool.js';
import { addDays, todayKST, weekdayOf } from './dates.js';
import { getUser, userSettings } from './accounts.js';
import { notify } from './push.js';
import { logger } from './logger.js';

export const GRACE = 10;
const minutesOf = (/** @type {string} */ t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const at = (/** @type {string} */ date, /** @type {number} */ m) => new Date(`${date}T00:00:00+09:00`).getTime() + m * 60_000;

/**
 * The 독서실's own number of a period: its timetable counts 점심시간 and 저녁시간 as periods too (15 in all), so each
 * long break (an hour or more between two periods) before this one adds one.
 */
export function periodNo(/** @type {[string, string][]} */ times, /** @type {number} */ n) {
  // a short first slot before 09:00 is 0교시, so the count starts at 0
  let no = times.length && minutesOf(times[0][1]) - minutesOf(times[0][0]) < 40 && minutesOf(times[0][0]) < 9 * 60 ? n - 1 : n;
  for (let i = 1; i < n && i < times.length; i++) if (minutesOf(times[i][0]) - minutesOf(times[i - 1][1]) >= 60) no++;
  return no;
}
/** "N교시" as the 독서실 says it, from the settings */
export const periodName = (/** @type {any} */ settings, /** @type {number} */ n) => `${periodNo(settings?.managed?.times ?? [], n)}교시`;

/**
 * The 의무 교시 of that date (그린램프's own 개별 학습 시간표, kept as `duty`; `days` before it was read): number (교시),
 * minutes, and the clock times. Only these are checked 착석/부재 with a reason; `days` is where tasks may go.
 */
export function periodsOf(/** @type {any} */ settings, /** @type {string} */ date) {
  const m = settings?.managed;
  if (!m?.on || !m.times?.length) return [];
  const wd = weekdayOf(date);
  const src = m.duty ?? m.days;
  const picks = (src?.[wd] ?? src?.[String(wd)] ?? []).map(Number).sort((/** @type {number} */ a, /** @type {number} */ b) => a - b);
  return picks.filter((/** @type {number} */ n) => m.times[n - 1]).map((/** @type {number} */ n) => {
    const [st, en] = m.times[n - 1];
    return { n, no: periodNo(m.times, n), start: st, end: en, s: minutesOf(st), e: minutesOf(en) };
  });
}

/** School hours of a day from its blocks (first class to last class, lunch included). */
export function schoolSpan(/** @type {any[]} */ blocks) {
  const l = (blocks ?? []).filter((b) => (b.kind === 'lesson' || b.kind === 'lunch') && !b.cancelled && b.start != null && b.end != null);
  if (!l.some((b) => b.kind === 'lesson')) return null;
  return [Math.min(...l.map((b) => b.start)), Math.max(...l.map((b) => b.end))];
}
async function blocksOf(/** @type {string} */ userId, /** @type {string} */ date) {
  const { busyForRange } = await import('../routes/schedule.js');
  const r = await busyForRange(userId, date, date, { external: false }).catch(() => ({ days: /** @type {any[]} */ ([]) }));
  return r.days[0]?.blocks ?? [];
}

async function overlap(/** @type {string} */ userId, /** @type {'study_sessions' | 'cafe_visits'} */ table, /** @type {number} */ s, /** @type {number} */ e) {
  const [a, b] = table === 'study_sessions' ? ['started_at', 'ended_at'] : ['entered_at', 'left_at'];
  const r = await one(`SELECT COALESCE(sum(EXTRACT(EPOCH FROM (LEAST(${b}, $3::timestamptz) - GREATEST(${a}, $2::timestamptz))) / 60), 0)::int AS m
    FROM ${table} WHERE user_id=$1 AND ${b} > $2::timestamptz AND ${a} < $3::timestamptz`, [userId, new Date(s), new Date(e)]);
  return Math.max(0, Number(r?.m ?? 0));
}

/** Other plans of the day that take a period away (학원, fixed plans …), from its blocks. */
function awayBlocks(/** @type {any[]} */ blocks) {
  // 학원 and other plans, and the meal the schedule set (out to eat for that 교시)
  // 딜레이 해결 (밀린 일 처리) is time at the 독서실, not a plan away from it
  return (blocks ?? []).filter((b) => (b.kind === 'recurring' || b.kind === 'change' || b.kind === 'meal') && !b.cancelled && b.category !== '휴강' && b.start != null && b.end != null
    && !/밀린|딜레이/.test(String(b.title || '')));
}

/**
 * Every period of that day as it stands (ticked or not): kept checks as they were; the others worked out now.
 * Status: done (at the study café) · missed (not there) · pending (not known yet) · school (classes) · away (학원 or another plan) · upcoming · now · free (not ticked).
 * @param {{ blocks?: any[], settings?: any, now?: number }} [opts]
 */
export async function managedDay(/** @type {string} */ userId, /** @type {string} */ date, opts = {}) {
  const settings = opts.settings ?? userSettings(await getUser(userId));
  const m = settings?.managed;
  if (!m?.on || !m.times?.length) return [];
  const ticked = new Set(periodsOf(settings, date).map((p) => p.n));
  const now = opts.now ?? Date.now();
  const kept = await many('SELECT period, studied, cafe, result, reason FROM managed_checks WHERE user_id=$1 AND date=$2 AND period > 0', [userId, date]);
  const blocks = opts.blocks ?? await blocksOf(userId, date);
  const school = schoolSpan(blocks);
  const away = awayBlocks(blocks);
  const dayStart = at(date, 0), dayEnd = at(date, 1440);
  const [sessions, visits] = await Promise.all([
    many('SELECT started_at, ended_at FROM study_sessions WHERE user_id=$1 AND ended_at > $2 AND started_at < $3', [userId, new Date(dayStart), new Date(dayEnd)]),
    many('SELECT entered_at, left_at FROM cafe_visits WHERE user_id=$1 AND left_at > $2 AND entered_at < $3', [userId, new Date(dayStart), new Date(dayEnd)]),
  ]);
  // 입실 outside an 입실 time (not in the break before a 교시, nor the allowed 10:00-10:20 / 16:00-16:20): the seat the count
  // shows may be the lounge, so being in the 열람실 is the kiosk seeing the face. Such a visit counts as being there only from
  // the first face inside it; none seen, none counted. (The 입실/퇴실 themselves are still read from the count.)
  const faces = await many('SELECT started_at, last_at FROM kiosk_seen WHERE user_id=$1 AND started_at < $2 AND last_at > $3 ORDER BY started_at', [userId, new Date(dayEnd), new Date(dayStart)]).catch(() => []);
  const starts0 = /** @type {[string, string][]} */ (m.times).map(([st]) => at(date, minutesOf(st)));
  const hm0 = (/** @type {number} */ t) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));
  const onTime = (/** @type {number} */ t) => starts0.some((a) => t >= a - 20 * 60_000 && t <= a + 3 * 60_000) || (hm0(t) >= '10:00' && hm0(t) <= '10:20') || (hm0(t) >= '16:00' && hm0(t) <= '16:20');
  const inRoom = visits.flatMap((v) => {
    const a = new Date(v.entered_at).getTime(), b = new Date(v.left_at).getTime();
    // a visit of a minute or two is the count's own blip, not a stay
    if (b - a < 3 * 60_000) return [];
    // coming back from a step out (within 2 hours) keeps the same seat
    if (settings?.kioskUse === false || onTime(a) || visits.some((w) => { const l = new Date(w.left_at).getTime(); return l <= a + 60_000 && a - l <= 2 * 3600e3 && l > new Date(w.entered_at).getTime(); } )) return [v];
    const f = faces.find((x) => new Date(x.last_at).getTime() + 60_000 > a && new Date(x.started_at).getTime() < b);
    return f ? [{ ...v, entered_at: new Date(Math.max(a, new Date(f.started_at).getTime())) }] : [];
  });
  // studying (a sitting, the kiosk, a scan) counts as being there too: the 그린램프 count can be late or missing.
  // A kiosk sitting still open runs up to now (also one of an active book sitting); a face seen by the kiosk iPad (it stays at 독서실).
  // a sitting left open runs to its end time at most (3 hours when it has none), never on and on
  const open = await many(`SELECT started_at, LEAST(now(), COALESCE(until, started_at + interval '3 hours')) AS ended_at FROM open_sittings WHERE user_id=$1 AND started_at < $2
    UNION ALL SELECT started_at, LEAST(now(), started_at + interval '3 hours') AS ended_at FROM material_sessions WHERE user_id=$1 AND ended_at IS NULL AND started_at < $2
    UNION ALL SELECT started_at, last_at + interval '1 minute' AS ended_at FROM kiosk_seen WHERE user_id=$1 AND started_at < $2 AND last_at > $3`, [userId, new Date(dayEnd), new Date(dayStart)]).catch((e) => { logger.warn({ userId, err: e.message }, 'managed: open sittings failed'); return []; });
  const seen = [...sessions.map((r) => [new Date(r.started_at).getTime(), new Date(r.ended_at).getTime()]), ...open.map((r) => [new Date(r.started_at).getTime(), new Date(r.ended_at).getTime()]),
    ...inRoom.map((r) => [new Date(r.entered_at).getTime(), new Date(r.left_at).getTime()])]
    // a record of a minute or two (a stray look or ping) is not a stay
    .filter(([a, b]) => b - a >= 3 * 60_000).sort((a, b) => a[0] - b[0]);
  /** minutes inside s–e covered by any of them (overlaps counted once) */
  const thereIn = (/** @type {number[][]} */ list, /** @type {number} */ s, /** @type {number} */ e) => {
    let sum = 0, upTo = s;
    for (const [a, b] of list) { const x = Math.max(a, upTo), y = Math.min(b, e); if (y > x) { sum += y - x; upTo = y; } }
    return Math.round(sum / 60_000);
  };
  const there = (/** @type {number} */ s, /** @type {number} */ e) => thereIn(seen, s, e);
  // being at the desk is the kiosk seeing the face (or studying): 그린램프 alone cannot tell the desk from the lounge
  const cover = (/** @type {any[]} */ rows, /** @type {string} */ a, /** @type {string} */ b, /** @type {number} */ s, /** @type {number} */ e) =>
    Math.round(rows.reduce((sum, r) => sum + Math.max(0, Math.min(new Date(r[b]).getTime(), e) - Math.max(new Date(r[a]).getTime(), s)), 0) / 60_000);
  // 독서실 in and out (그린램프 visits and the kiosk seeing the face), joined when the gap is under 5 minutes
  // 그린램프 seat looks of the day: which seat the student sat in, per 교시
  const seatLooks = /** @type {any[]} */ (await many(`SELECT at, room, seat FROM greenlamp_seats WHERE user_id=$1 AND at < $2 AND at > $3 ORDER BY at`, [userId, new Date(dayEnd), new Date(dayStart - 12 * 3600e3)]).catch(() => []));
  // 착석 needs both: 그린램프 has the student in (a seat given) and the kiosk sees the face (or studying there).
  // Either one alone is not 착석.
  // the screen on = the kiosk seeing the face (a timer left running is not someone at the desk)
  // a face not seen for two minutes is still the student at the desk
  /** @type {number[][]} */
  const deskRaw = [];
  for (const r of faces) {
    const a = new Date(r.started_at).getTime(), b = new Date(r.last_at).getTime() + 60_000;
    const l = deskRaw[deskRaw.length - 1];
    if (l && a - l[1] <= 2 * 60_000) l[1] = Math.max(l[1], b); else deskRaw.push([a, b]);
  }
  const { glSeatNow } = await import('./greenlamp.js');
  const glNow = await glSeatNow(userId).catch(() => false);
  // 그린램프 in: its visits (known once they end) and, for the stay going on, its seat looks (a seat from one look to the next)
  const glIv = inRoom.map((r) => [new Date(r.entered_at).getTime(), new Date(r.left_at).getTime()]);
  seatLooks.forEach((/** @type {any} */ r, /** @type {number} */ i) => {
    if (!r.seat || /^G/i.test(r.seat)) return;
    const a = new Date(r.at).getTime(), next = seatLooks[i + 1];
    // the newest look runs on to now only while 그린램프 still has the seat (else 10 minutes past it)
    glIv.push([a, next ? new Date(next.at).getTime() : glNow ? now : Math.min(now, a + 10 * 60_000)]);
  });
  // 스퀘어 by 그린램프 (a G seat from one look to the next): shown where the student was, never 착석
  /** @type {[number, number, string][]} */
  const squareIv = [];
  seatLooks.forEach((/** @type {any} */ r, /** @type {number} */ i) => {
    if (!r.seat || !/^G/i.test(r.seat)) return;
    const a = new Date(r.at).getTime(), next = seatLooks[i + 1];
    squareIv.push([a, next ? new Date(next.at).getTime() : glNow ? now : Math.min(now, a + 10 * 60_000), String(r.seat)]);
  });
  // 키오스크 사용 off (설정): no 라운지; the seat number alone says 착석 (a 클래스룸 seat inside 그린램프's count)
  const kioskOn = settings?.kioskUse !== false;
  if (!kioskOn) { deskRaw.length = 0; for (const iv of glIv) deskRaw.push([iv[0], iv[1]]); }
  const deskSeen = deskRaw.flatMap(([a, b]) => glIv.map(([c, d]) => [Math.max(a, c), Math.min(b, d)]).filter(([x, y]) => y > x)).sort((a, b) => a[0] - b[0]);
  // the student's own seat when 그린램프 had no look in a period: the fixed seat, the first 클래스룸 seat it ever showed
  const mySeat = String((await one(`SELECT seat FROM greenlamp_seats WHERE user_id=$1 AND seat <> '' AND seat !~* '^G' ORDER BY at ASC LIMIT 1`, [userId]).catch(() => null))?.seat ?? '');
  const seatAt = (/** @type {number} */ a, /** @type {number} */ b) => {
    const inside = seatLooks.filter((r) => { const t = new Date(r.at).getTime(); return t >= a && t < b && r.seat; });
    const before = seatLooks.filter((r) => new Date(r.at).getTime() < a).at(-1);
    const r = inside[0] ?? (before?.seat ? before : null);
    return r ? String(r.seat) : '';
  };
  /** minute by minute inside a–b: at the desk (the face) with its seat, 스퀘어 with its seat or 라운지 (그린램프 has the student inside, no face), or 부재 (a sitting or a timer alone is not being at 독서실); joined into stretches */
  const trackOf = (/** @type {number} */ a, /** @type {number} */ b) => {
    const inIv = (/** @type {number[][]} */ list, /** @type {number} */ t) => list.some(([x, y]) => x <= t && t < y);
    /** @type {{ from: string, to: string, what: string }[]} */
    const out = [];
    let cur = '', start = a;
    for (let t = a; t < b; t += 60_000) {
      const sq = squareIv.find(([x, y]) => x <= t && t < y);
      const here = seatAt(t, t + 60_000);
      const what = inIv(deskSeen, t) ? `${here || mySeat} 착석`.trim()
        : sq ? `스퀘어 ${sq[2]}` : inIv(glIv, t) ? '라운지' : '부재';
      if (what !== cur) { if (cur && t > start) out.push({ from: hmOf(start), to: hmOf(t), what: cur }); cur = what; start = t; }
    }
    if (cur && b > start) out.push({ from: hmOf(start), to: hmOf(b), what: cur });
    // a stretch of a minute or two (a look or a ping out of place) goes into the one before it
    const mm = (/** @type {string} */ t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    /** @type {typeof out} */
    const merged = [];
    for (const x of out) {
      const l = merged[merged.length - 1];
      if (l && (mm(x.to) - mm(x.from) <= 2 || l.what === x.what)) { l.to = x.to; continue; }
      merged.push({ ...x });
    }
    return merged;
  };
  const kiosk = await many(`SELECT started_at, last_at FROM kiosk_seen WHERE user_id=$1 AND started_at < $2 AND last_at > $3 ORDER BY started_at`, [userId, new Date(dayEnd), new Date(dayStart)]).catch((e) => { logger.warn({ userId, err: e.message }, 'managed: kiosk seen failed'); return []; });
  const raw = [...visits.map((r) => ({ a: new Date(r.entered_at).getTime(), b: new Date(r.left_at).getTime(), live: false })),
    ...kiosk.map((r) => ({ a: new Date(r.started_at).getTime(), b: new Date(r.last_at).getTime() + 60_000, live: now - new Date(r.last_at).getTime() < 3 * 60_000 }))].sort((x, y) => x.a - y.a);
  /** @type {{ a: number, b: number, live: boolean }[]} */
  const stays = [];
  for (const r of raw) {
    const l = stays[stays.length - 1];
    if (l && r.a - l.b <= 5 * 60_000) { if (r.b >= l.b) { l.b = r.b; l.live = r.live; } } else stays.push({ ...r });
  }
  const hmOf = (/** @type {number} */ t) => Number.isNaN(t) ? '' : new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));
  // each in/out goes to the period whose stretch (its start up to the next one's start) holds it
  const times = /** @type {[string, string][]} */ (m.times);
  const slotOf = (/** @type {number} */ t) => {
    let k = 0;
    for (let i = 0; i < times.length; i++) if (t >= at(date, minutesOf(times[i][0]))) k = i;
    return k + 1;
  };
  /** @type {Record<number, { kind: 'in' | 'out' | 'outing' | 'back', at: string, minutes?: number }[]>} */
  const moves = {};
  // what happened before the day's first 교시 (the night before, past midnight) is not this day's
  const firstAt = times.length ? Math.max(dayStart, at(date, minutesOf(times[0][0])) - 30 * 60_000) : dayStart;
  // back within 15 minutes is one stay (nothing written); longer is 퇴실 and the next 입실 (no 외출 any more).
  // 퇴실 comes only from 그린램프's own count;
  // 입실 is the first sign of being there (그린램프 or the kiosk seeing the face).
  // a 좌석 이동 ends 그린램프's visit too: not a 퇴실
  const { seatMoves, isMoveEnd } = await import('./greenlamp.js');
  const seatMv = await seatMoves(userId, dayStart, dayEnd).catch(() => []);
  const ends = visits.map((v) => new Date(v.left_at).getTime()).filter((t) => t <= now && !isMoveEnd(seatMv, t)).sort((x, y) => x - y);
  const starts = stays.map((st) => st.a);
  /** @type {Map<number, number>} return time of each outing, by its start */
  const outings = new Map();
  /** returns from a short step out: not written either */
  const quiet = new Set();
  for (const b of ends) {
    const back = starts.find((a) => a > b - 60_000 && a - b <= 2 * 3600e3);
    // back within 15 minutes (화장실, or the count's own gap): one stay, nothing written
    if (back != null && back - b <= 15 * 60_000) { outings.set(b, back); quiet.add(back); continue; }
    if (back == null) {
      // just gone: wait the 15 minutes before writing it
      if (now - b < 15 * 60_000) continue;
      if (b >= firstAt && b < dayEnd) (moves[slotOf(b)] ??= []).push({ kind: 'out', at: hmOf(b) });
      continue;
    }
    if (b >= firstAt && b < dayEnd) (moves[slotOf(b)] ??= []).push({ kind: 'out', at: hmOf(b) });
  }
  const backs = new Set(outings.values());
  for (const st of stays) {
    if (quiet.has(st.a)) continue;
    if (st.a >= firstAt && st.a < dayEnd) (moves[slotOf(st.a)] ??= []).push({ kind: backs.has(st.a) ? 'back' : 'in', at: hmOf(st.a) });
  }
  for (const k of Object.keys(moves)) moves[Number(k)].sort((x, y) => x.at.localeCompare(y.at));
  const out = [];
  for (const [i, [st, en]] of /** @type {[string, string][]} */ (m.times).entries()) {
    const p = { n: i + 1, no: periodNo(m.times, i + 1), start: st, end: en, s: minutesOf(st), e: minutesOf(en), duty: ticked.has(i + 1) };
    // a check kept under an older timetable for what is now 자율 is not used
    // (one kept as 일정 is worked out again: being seated through it wins over the plan)
    const k = ticked.has(p.n) ? kept.find((x) => x.period === p.n && !(x.result === 'school' && x.reason)) : undefined;
    if (k) { const away = k.result === 'school' && k.reason; out.push({ ...p, track: trackOf(at(date, p.s), Math.min(at(date, p.e), now)), moves: moves[p.n] ?? [], seat: k.result === 'done' ? seatAt(at(date, p.s), at(date, p.e)) || mySeat : '', status: away ? 'away' : k.result, studied: k.studied, cafe: k.cafe, present: Math.max(k.cafe, k.studied), reason: away ? '' : k.reason, note: away ? k.reason : k.result === 'school' ? '학교' : '' }); continue; }
    const s = at(date, p.s), e = at(date, p.e);
    const half = (p.e - p.s) / 2;
    const past = now >= s;
    const studied = past ? cover(sessions, 'started_at', 'ended_at', s, Math.min(e, now)) : 0;
    const cafe = past ? cover(inRoom, 'entered_at', 'left_at', s, Math.min(e, now)) : 0;
    // minutes there by any record (그린램프, studying, the kiosk), shown for every period, ticked or not
    const present = past ? there(s, Math.min(e, now)) : 0;
    const atDesk = past ? thereIn(deskSeen, s, Math.min(e, now)) : 0;
    // 착석 is the whole 교시 at the desk, give or take 5 minutes at each end
    // 조용히 입실 (10:00–10:20, 16:00–16:20): coming in up to 20 minutes late still makes the 교시 whole
    const lead = (p.start === '10:00' || p.start === '16:00' ? 20 : 5) * 60_000;
    const coreEnd = Math.min(e - 5 * 60_000, now), coreLen = Math.round((coreEnd - (s + lead)) / 60_000);
    const full = past && (coreLen > 0 ? thereIn(deskSeen, s + lead, coreEnd) >= coreLen - 1 : atDesk > 0);
    const gl = present > 0 ? (seatAt(s, Math.min(e, now)) || (atDesk > 0 ? mySeat : '')) : '';
    const track = past ? trackOf(s, Math.min(e, now)) : [];
    // not 착석: where the student mostly was instead (스퀘어 with its seat, or 라운지), from the minutes of the track
    const mins = (/** @type {{ from: string, to: string }} */ x) => { const m = (/** @type {string} */ v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)); return (m(x.to) - m(x.from) + 1440) % 1440; };
    /** @type {Record<string, number>} */
    const spots = {};
    let deskMin = 0, awayMin = 0;
    for (const x of track) { if (/착석$/.test(x.what)) deskMin += mins(x); else if (x.what === '부재') awayMin += mins(x); else spots[x.what] = (spots[x.what] ?? 0) + mins(x); }
    const spot = Object.entries(spots).sort((a, b) => b[1] - a[1])[0];
    // 스퀘어 is said whenever the student was there in the 교시, however short; 라운지 only when it was most of it
    // (mostly away and in the lounge at the end is 부재)
    const square = Object.entries(spots).filter(([k]) => k.startsWith('스퀘어')).sort((a, b) => b[1] - a[1])[0];
    const lounge = full ? '' : square ? square[0] : spot && spot[1] > deskMin && spot[1] > awayMin ? spot[0] : '';
    const base = { ...p, track, moves: moves[p.n] ?? [], studied, cafe, present, seat: full ? gl : '', sat: full, lounge, reason: '', note: '' };
    // the duty is being at the study café (그린램프). Its total grows only when the student goes out, so a period is
    // known when a visit covers it, or when a later visit ends without covering it, or when the day is over.
    // every period (자율 too) is spent there whole once inside: 입실/퇴실 only in the 10-minute breaks: no going out in it, no coming in late.
    // A few minutes are allowed for the count (그린램프 is looked at once a minute).
    const edge = 3 * 60_000;
    // going out inside a period is not possible there (the door stays shut in a period): a 퇴실 the count shows inside
    // one is its own glitch, so it never breaks the period, the time until the next 입실 counts as there, and that
    // 입실 is not a late coming-in
    const gaps = visits.map((v) => new Date(v.left_at).getTime()).filter((t) => t > s + edge && t < e - edge && t <= now)
      .map((t) => [t, Math.min(...visits.map((v) => new Date(v.entered_at).getTime()).filter((x) => x >= t), e)]);
    const out1 = undefined;
    const inAny = visits.map((v) => new Date(v.entered_at).getTime()).find((t) => t > s + edge && t < e - edge && t <= now
      && ![...outings].some(([o, back]) => back - o <= 15 * 60_000 && Math.abs(back - t) < 60_000)
      && !gaps.some(([, back]) => Math.abs(back - t) < 60_000));
    // 조용히 입실: coming in from 10:00 to 10:20 and from 16:00 to 16:20 is allowed (the time before counts as there)
    const hm = inAny ? hmOf(inAny) : '';
    const quietIn = Boolean(inAny) && ((hm >= '10:00' && hm <= '10:20') || (hm >= '16:00' && hm <= '16:20'));
    const in1 = quietIn ? undefined : inAny;
    const broke = { ...(out1 ? { left: hmOf(out1) } : {}), ...(in1 ? { came: hmOf(in1) } : {}) };
    if (!ticked.has(p.n)) { out.push({ ...base, status: 'free' }); continue; }
    // seated through it (그린램프 seat and the kiosk face): 착석, whatever plan the schedule had for that time
    if (full && (now >= e || now - s > 10 * 60_000)) { out.push({ ...base, status: now >= e ? 'done' : 'now' }); continue; }
    if (school && Math.min(p.e, school[1]) - Math.max(p.s, school[0]) >= half) { out.push({ ...base, status: 'school', note: '학교' }); continue; }
    const other = away.find((b) => Math.min(p.e, b.end) - Math.max(p.s, b.start) >= half);
    if (other) { out.push({ ...base, status: 'away', note: String(other.title || other.category || '') }); continue; }
    if (!past) { out.push({ ...base, status: 'upcoming' }); continue; }
    // minutes of short 외출 inside the period count as being there
    let short = 0;
    for (const [o, back] of outings) if (back - o <= 15 * 60_000) short += Math.max(0, Math.min(back, e) - Math.max(o, s)) / 60_000;
    if (quietIn && inAny) short += Math.max(0, inAny - s) / 60_000;
    for (const [o, back] of gaps) if (!outings.has(o) || /** @type {number} */ (outings.get(o)) - o > 15 * 60_000) short += Math.max(0, Math.min(back, e) - o) / 60_000;
    if (!out1 && !in1 && present + Math.round(short) >= p.e - p.s - 3) { out.push({ ...base, status: 'done' }); continue; }
    if (now < e + GRACE * 60_000) { out.push({ ...base, ...broke, status: 'now' }); continue; }
    if (out1 || in1) { out.push({ ...base, ...broke, status: 'missed' }); continue; }
    const later = visits.some((v) => new Date(v.left_at).getTime() > e) || sessions.some((v) => new Date(v.started_at).getTime() >= e);
    const dayOver = now >= at(date, 1440 + Number(settings.dayResetHour ?? 4) * 60);
    out.push({ ...base, status: later || dayOver ? 'missed' : 'pending' });
  }
  return out;
}

const line = (/** @type {any} */ p) => `${p.no ?? p.n}교시 ${p.start}–${p.end}`;

/** Keep the checks of the periods that are over; tell the parents of a missed one and ask the student why. */
export async function checkManaged(/** @type {string} */ userId, now = Date.now()) {
  const settings = userSettings(await getUser(userId));
  if (!settings.managed?.on) return 0;
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  // watched from the first run on (period 0 marks it): nothing before that is judged
  let since = await one(`SELECT created_at FROM managed_checks WHERE user_id=$1 AND period=0 ORDER BY created_at LIMIT 1`, [userId]);
  if (!since) {
    await exec(`INSERT INTO managed_checks(user_id, date, period, start_time, end_time, result, created_at) VALUES($1,$2,0,'','','school',$3) ON CONFLICT DO NOTHING`, [userId, today, new Date(now)]);
    return 0;
  }
  const from = new Date(since.created_at).getTime();
  let missed = 0;
  for (const date of [addDays(today, -1), today]) {
    const periods = periodsOf(settings, date).filter((p) => now >= at(date, p.e) + GRACE * 60_000 && at(date, p.e) > from);
    if (!periods.length) continue;
    const kept = new Set((await many('SELECT period FROM managed_checks WHERE user_id=$1 AND date=$2', [userId, date])).map((r) => r.period));
    if (periods.every((p) => kept.has(p.n))) continue;
    const day = await managedDay(userId, date, { settings, now });
    for (const p of day) {
      if (kept.has(p.n) || !['done', 'missed', 'school', 'away'].includes(p.status) || at(date, p.e) <= from || now < at(date, p.e) + GRACE * 60_000) continue;
      const row = await one(`INSERT INTO managed_checks(user_id, date, period, start_time, end_time, studied, cafe, result, reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT DO NOTHING RETURNING period`, [userId, date, p.n, p.start, p.end, p.studied, p.cafe, p.status === 'away' ? 'school' : p.status, p.status === 'away' ? p.note : '']);
      if (row && p.status === 'missed') {
        missed++;
        await notify(userId, 'parents', { title: `${p.no ?? p.n}교시 의무 · 부재`, body: `${line(p)} · 독서실 ${p.cafe}분 · 공부 ${p.studied}분`, tag: `mg-${date}-${p.n}` });
        await notify(userId, 'student', { title: `${p.no ?? p.n}교시 사유`, body: `${line(p)} 독서실에 없었어요. 사유를 적어 주세요.`, tag: `mg-${date}-${p.n}`, url: '/' });
      }
    }
  }
  return missed;
}

/** Missed periods (today and yesterday) still without a reason. */
export async function pendingReasons(/** @type {string} */ userId) {
  const settings = userSettings(await getUser(userId));
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  const rows = await many(`SELECT date::text AS date, period AS n, start_time AS start, end_time AS "end", studied, cafe FROM managed_checks
    WHERE user_id=$1 AND result='missed' AND reason='' AND date >= $2 ORDER BY date, period`, [userId, addDays(today, -1)]);
  return rows.map((r) => ({ ...r, no: periodNo(settings?.managed?.times ?? [], r.n) }));
}

/** The student's reason for a missed period; the parents hear it. */
export async function setReason(/** @type {string} */ userId, /** @type {string} */ date, /** @type {number} */ n, /** @type {string} */ reason) {
  const row = await one(`UPDATE managed_checks SET reason=$4, reason_at=now() WHERE user_id=$1 AND date=$2 AND period=$3 AND result='missed' RETURNING start_time, end_time`, [userId, date, n, reason]);
  if (!row) return false;
  const st = userSettings(await getUser(userId));
  await notify(userId, 'parents', { title: `${periodName(st, n)} 사유`, body: `${row.start_time}–${row.end_time} · ${reason}`, tag: `mg-${date}-${n}` });
  return true;
}

/** Once the day has turned: the day's report for the parents. */
export async function dailyReport(/** @type {string} */ userId, now = Date.now()) {
  const settings = userSettings(await getUser(userId));
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  const date = addDays(today, -1);
  if (await one('SELECT 1 FROM daily_reports WHERE user_id=$1 AND date=$2', [userId, date])) return null;
  if (!(await one('SELECT 1 FROM parent_links WHERE user_id=$1 LIMIT 1', [userId]))) return null;
  const [day, tasks, study, cafe] = await Promise.all([
    managedDay(userId, date, { settings, now }),
    one(`SELECT count(*) FILTER (WHERE completed)::int AS done, count(*)::int AS total FROM tasks WHERE user_id=$1 AND due_date=$2 AND NOT dropped AND title NOT LIKE '% 숙제 없음'`, [userId, date]),
    one('SELECT COALESCE(sum(minutes),0)::int AS m FROM study_sessions WHERE user_id=$1 AND date=$2', [userId, date]),
    one('SELECT COALESCE(sum(minutes),0)::int AS m FROM cafe_visits WHERE user_id=$1 AND date=$2', [userId, date]),
  ]);
  const x = await one(`SELECT count(*)::int AS n FROM task_checks WHERE user_id=$1 AND date=$2 AND result='missed'`, [userId, date]);
  const counted = day.filter((p) => p.status === 'done' || p.status === 'missed');
  const dur = (/** @type {number} */ m) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);
  const parts = [
    counted.length ? `관리 ${counted.filter((p) => p.status === 'done').length}/${counted.length}교시` : '',
    `할 일 ${tasks?.done ?? 0}/${tasks?.total ?? 0}`,
    `공부 ${dur(Number(study?.m ?? 0))}`,
    `독서실 ${dur(Number(cafe?.m ?? 0))}`,
    Number(x?.n) ? `X ${x?.n}` : '',
  ].filter(Boolean);
  await exec('INSERT INTO daily_reports(user_id, date) VALUES($1,$2) ON CONFLICT DO NOTHING', [userId, date]);
  const [, mo, dd] = date.split('-').map(Number);
  await notify(userId, 'parents', { title: `${mo}/${dd} 하루 기록`, body: parts.join(' · '), tag: `day-${date}` });
  return parts;
}
