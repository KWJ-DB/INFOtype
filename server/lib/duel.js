/**
 * 친구랑 겨루기 (two students). Each side keeps a 교시 timetable (0교시 08:30–08:59, then :00–:50 up to 15교시) and a
 * 지정석. The first timetable takes effect at once; a later one only when the other side agrees (동의).
 * A checked 교시 is 착석 when 그린램프 had the student at the 지정석 from 5 minutes in (20 at 10:00 and 16:00, the
 * 독서실's entry times) to 5 minutes before its end; otherwise it is one 몬스터 owed to the other.
 */
import { exec, many, one } from '../db/pool.js';
import { seatInfo } from './greenlamp.js';

export const PERIODS = /** @type {[number, number][]} */ ([[8 * 60 + 30, 8 * 60 + 59], ...Array.from({ length: 15 }, (_, i) => /** @type {[number, number]} */ ([(9 + i) * 60, (9 + i) * 60 + 50]))]);
export const GRACE = 10; // minutes after a 교시 before it is judged (그린램프's looks come in late)
export const seatLabel = (/** @type {string} */ s) => seatInfo(s)?.label ?? '';
const kstMs = (/** @type {string} */ date, /** @type {number} */ min) => Date.parse(`${date}T00:00:00+09:00`) + min * 60_000;

/** The timetable of one side in force at a moment (the active version with valid_from ≤ at). */
export async function planAt(/** @type {string} */ duelId, /** @type {string} */ userId, /** @type {number} */ at) {
  return one(`SELECT * FROM duel_plans WHERE duel_id=$1 AND user_id=$2 AND status IN ('active','replaced') AND valid_from <= to_timestamp($3/1000.0)
    ORDER BY valid_from DESC LIMIT 1`, [duelId, userId, at]);
}

/** Was the student at `seat` (by 그린램프) through [from, to]? Each look holds until the next one. */
export async function atSeat(/** @type {string} */ userId, /** @type {string} */ seat, /** @type {number} */ from, /** @type {number} */ to) {
  const want = seatLabel(seat);
  if (!want) return { ok: false, seen: '' };
  const looks = await many(`SELECT seat, at FROM greenlamp_seats WHERE user_id=$1 AND at < to_timestamp($3/1000.0)
    AND at >= (SELECT COALESCE(max(at), '-infinity') FROM greenlamp_seats WHERE user_id=$1 AND at <= to_timestamp($2/1000.0)) ORDER BY at`, [userId, from, to]);
  let covered = 0, seen = '';
  for (let i = 0; i < looks.length; i += 1) {
    const a = Math.max(from, new Date(looks[i].at).getTime());
    const b = Math.min(to, i + 1 < looks.length ? new Date(looks[i + 1].at).getTime() : to);
    const s = seatLabel(looks[i].seat);
    if (s && !seen) seen = s;
    if (s === want && b > a) covered += b - a;
  }
  return { ok: covered >= to - from - 60_000, seen };
}

/** Judge every 교시 of `date` that is over (GRACE after its end) and not yet judged, for both sides of a duel. */
export async function judgeDuel(/** @type {any} */ d, /** @type {string} */ date, now = Date.now()) {
  /** @type {{ userId: string, n: number, result: string }[]} */
  const out = [];
  const wd = new Date(`${date}T12:00:00+09:00`).getUTCDay();
  for (const userId of [d.a_user, d.b_user]) {
    for (let i = 0; i < PERIODS.length; i += 1) {
      const n = i + 1, [s, e] = PERIODS[i];
      const start = kstMs(date, s), end = kstMs(date, e);
      if (now < end + GRACE * 60_000) continue;
      const plan = await planAt(d.id, userId, start);
      if (!plan) continue;
      const ticks = /** @type {number[]} */ ((plan.grid ?? {})[String(wd)] ?? []);
      if (!ticks.includes(n)) continue;
      const done = await one('SELECT 1 FROM duel_results WHERE duel_id=$1 AND user_id=$2 AND date=$3 AND n=$4', [d.id, userId, date, n]);
      if (done) continue;
      const lead = s === 10 * 60 || s === 16 * 60 ? 20 : 5;
      const { ok, seen } = await atSeat(userId, plan.seat, start + lead * 60_000, end - 5 * 60_000);
      const r = await one(`INSERT INTO duel_results(duel_id,user_id,date,n,result,seat_seen) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING result`, [d.id, userId, date, n, ok ? 'sat' : 'missed', seen]);
      if (r) out.push({ userId, n, result: r.result });
    }
  }
  return out;
}

export const periodName = (/** @type {number} */ n) => `${n - 1}교시`;
export const hm = (/** @type {number} */ m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** The duel a student is in (pending or active), newest first. */
export function duelOf(/** @type {string} */ userId) {
  return one(`SELECT * FROM duels WHERE (a_user=$1 OR b_user=$1) AND status <> 'ended' ORDER BY created_at DESC LIMIT 1`, [userId]);
}

export async function endDuel(/** @type {string} */ id) {
  await exec(`UPDATE duels SET status='ended', ended_at=now() WHERE id=$1`, [id]);
}

/** "몬스터" counts in 캔, anything else in 개 */
export const unitOf = (/** @type {string} */ bet) => (/몬스터|캔|콜라|사이다|음료/.test(bet) ? '캔' : '개');

/** Now: the 교시 going on (or null), and for one side whether it is checked and where 그린램프 has them. */
export async function liveOf(/** @type {any} */ d, /** @type {string} */ userId, now = Date.now()) {
  const k = new Date(now + 9 * 3600e3);
  const date = k.toISOString().slice(0, 10), min = k.getUTCHours() * 60 + k.getUTCMinutes(), wd = k.getUTCDay();
  const i = PERIODS.findIndex(([s, e]) => min >= s && min < e);
  const plan = await planAt(d.id, userId, now);
  const { glSeatNow } = await import('./greenlamp.js');
  // glSeatNow says whether 그린램프 has a seat for them now; the seat itself is its latest look
  const has = await glSeatNow(userId).catch(() => false);
  const last = has ? await one(`SELECT seat FROM greenlamp_seats WHERE user_id=$1 AND seat <> '' ORDER BY at DESC LIMIT 1`, [userId]).catch(() => null) : null;
  const seat = last ? seatLabel(String(last.seat)) : '';
  const want = plan ? seatLabel(plan.seat) : '';
  const ticks = /** @type {number[]} */ ((plan?.grid ?? {})[String(wd)] ?? []);
  const today = await many(`SELECT result FROM duel_results WHERE duel_id=$1 AND user_id=$2 AND date=$3`, [d.id, userId, date]);
  return {
    n: i >= 0 ? i + 1 : null,
    checked: i >= 0 && ticks.includes(i + 1),
    seat, atSeat: Boolean(want && seat === want),
    // where, in words: 스퀘어 G12 / 클래스룸1 C.S05 / 클래스룸2 C03, or '' when 그린램프 has no seat
    where: seat ? (/^G/.test(seat) ? `스퀘어 ${seat}` : [seatInfo(seat)?.room, seat].filter(Boolean).join(' ')) : '',
    todayChecked: ticks.length, todaySat: today.filter((r) => r.result === 'sat').length, todayMissed: today.filter((r) => r.result === 'missed').length,
  };
}

/** A 그린램프 duty table ({ times, duty }) as a 경쟁 grid: each marked row matched to the 교시 starting at its time. */
export function gridOfDuty(/** @type {{ times: [string, string][], duty: Record<string, number[]> }} */ d) {
  /** @type {Record<string, number[]>} */
  const grid = {};
  const m = (/** @type {string} */ t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  for (const [wd, rows] of Object.entries(d.duty ?? {})) {
    const ns = rows.map((r) => { const t = d.times[r - 1]; return t ? PERIODS.findIndex(([s]) => s === m(t[0])) + 1 : 0; }).filter((n) => n > 0);
    if (ns.length) grid[wd] = [...new Set(ns)].sort((a, b) => a - b);
  }
  return grid;
}

const sameGrid = (/** @type {any} */ a, /** @type {any} */ b) => ['0', '1', '2', '3', '4', '5', '6'].every((k) => JSON.stringify(a?.[k] ?? []) === JSON.stringify(b?.[k] ?? []));

/**
 * Follow the 그린램프 timetables: each side with a link (or, for a side without one, its own 그린램프 의무 교시 already
 * synced into its settings) gets a new plan as soon as the table changes, in force at once (it is the 독서실's own).
 * The 지정석 stays; with none yet, the side's fixed seat. Returns how many plans changed.
 */
export async function syncDuelLinks(/** @type {any} */ d) {
  const { fetchDutyLink, whereNow } = await import('./greenlamp.js');
  const { getUser, userSettings, getIntegration } = await import('./accounts.js');
  let changed = 0;
  for (const [userId, url] of [[d.a_user, d.a_url], [d.b_user, d.b_url]]) {
    if (!userId) continue;
    /** @type {any} */
    let table = null;
    if (url) {
      // read with whichever of the two has a 그린램프 account when the page wants a member
      const creds = (await getIntegration(userId, 'greenlamp').catch(() => null)) ?? (await getIntegration(userId === d.a_user ? d.b_user : d.a_user, 'greenlamp').catch(() => null));
      table = await fetchDutyLink(url, creds?.id ? { id: creds.id, pw: creds.pw } : null).catch(() => null);
    } else {
      const st = userSettings(await getUser(userId).catch(() => null));
      if (st?.managed?.duty && st.managed.times?.length) table = { times: st.managed.times, duty: st.managed.duty };
      else continue;
    }
    if (!table) continue;
    const grid = gridOfDuty(table);
    const cur = await one(`SELECT * FROM duel_plans WHERE duel_id=$1 AND user_id=$2 AND status='active' ORDER BY valid_from DESC LIMIT 1`, [d.id, userId]);
    if (cur && sameGrid(cur.grid, grid)) continue;
    const seat = cur?.seat || seatLabel(String((await whereNow(userId).catch(() => null))?.home ?? ''));
    if (!seat) continue;
    await exec(`UPDATE duel_plans SET status='replaced' WHERE duel_id=$1 AND user_id=$2 AND status='active'`, [d.id, userId]);
    await exec(`UPDATE duel_plans SET status='cancelled' WHERE duel_id=$1 AND user_id=$2 AND status='pending'`, [d.id, userId]);
    const { uuid } = await import('./crypto.js');
    await exec(`INSERT INTO duel_plans(id,duel_id,user_id,grid,seat,status,valid_from,source) VALUES($1,$2,$3,$4,$5,'active',now(),'greenlamp')`, [uuid(), d.id, userId, JSON.stringify(grid), seat]);
    changed += 1;
    const { notify } = await import('./push.js');
    for (const to of [d.a_user, d.b_user]) if (to) await notify(to, 'student', { title: '경쟁 시간표 바뀜', body: `${to === userId ? '내' : '상대'} 시간표가 그린램프 의무 교시에 맞춰 바뀌었어요.`, tag: `duel-sync-${d.id}-${userId}`, url: '/duel' }).catch(() => undefined);
  }
  return changed;
}
