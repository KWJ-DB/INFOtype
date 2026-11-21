// @ts-check
import crypto from 'node:crypto';
import { exec, many, one } from '../db/pool.js';
import { badRequest, notFound } from './errors.js';
import { addDays, mondayOf, todayKST, weekdayOf } from './dates.js';

const TOKEN = /^[A-Za-z0-9_-]{24,64}$/;
const gone = () => notFound('공유가 끝났거나 없는 링크예요.');

/**
 * One week of someone's class timetable, as shared by link: only the lessons (subject per period, changes and
 * cancellations), nothing else of the account. `w` moves by weeks from this week (on the weekend: the coming week).
 * @param {string} userId @param {number} w
 */
export async function weekOf(userId, w = 0) {
  const { busyForRange } = await import('../routes/schedule.js');
  const today = todayKST();
  const wd = weekdayOf(today);
  const base = wd === 6 ? addDays(today, 2) : wd === 0 ? addDays(today, 1) : mondayOf(today);
  const monday = addDays(base, Math.max(-26, Math.min(26, Math.trunc(w) || 0)) * 7);
  const week = /** @type {any} */ (await busyForRange(userId, monday, addDays(monday, 6), { external: false }));
  const periods = /** @type {{ period: number, start: string, end: string }[]} */ (week.settings?.periods || []);
  const toMin = (/** @type {string} */ t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const days = /** @type {any[]} */ (week.days).filter((d) => d.weekday >= 1 && d.weekday <= 5).map((d) => {
    const lessons = (d.blocks ?? []).filter((/** @type {any} */ b) => b.kind === 'lesson');
    return {
      date: d.date,
      weekday: d.weekday,
      off: (d.allDay ?? []).filter((/** @type {any} */ b) => b.kind === 'academic' && /휴업|휴무|휴교|방학|공휴일|대체/.test(String(b.title))).map((/** @type {any} */ b) => String(b.title))[0] ?? null,
      cells: periods.map((p) => {
        const s = toMin(p.start), e = toMin(p.end);
        const b = lessons.find((/** @type {any} */ x) => x.start < e && x.end > s);
        return b ? { title: String(b.title || ''), changed: Boolean(b.changed), cancelled: Boolean(b.cancelled) } : null;
      }),
    };
  });
  // Trailing periods nobody has that week are left off.
  let last = periods.length;
  while (last > 0 && days.every((d) => !d.cells[last - 1])) last--;
  // The whole week as a timeline (classes, 학원, plans, tasks, events): titles and times only.
  const pick = (/** @type {any} */ b, /** @type {number} */ i) => ({
    id: `${b.kind}-${i}`, kind: b.kind, title: String(b.title || ''), category: b.category ?? null, color: b.color ?? null,
    start: b.start ?? null, end: b.end ?? null, period: b.period ?? null, changed: Boolean(b.changed), cancelled: Boolean(b.cancelled),
    completed: Boolean(b.completed), holiday: Boolean(b.holiday), all_day: Boolean(b.all_day),
  });
  const timeline = /** @type {any[]} */ (week.days).map((d) => ({
    date: d.date, weekday: d.weekday, freeMinutes: 0, timetableChanges: [], free: [],
    blocks: (d.blocks ?? []).filter((/** @type {any} */ b) => b.kind !== 'external').map(pick),
    allDay: (d.allDay ?? []).filter((/** @type {any} */ b) => b.kind !== 'external').map(pick),
  }));
  return {
    monday, today, periods: periods.slice(0, last), days: days.map((d) => ({ ...d, cells: d.cells.slice(0, last) })),
    timeline, settings: { dayStart: week.settings?.dayStart || '07:00', subjects: week.settings?.subjects || [] },
  };
}

/** @param {string} token */
export async function sharedWeek(token, w = 0) {
  if (!TOKEN.test(token)) throw gone();
  const u = await one('SELECT id, display_name FROM users WHERE tt_share_token=$1', [token]);
  if (!u) throw gone();
  return { name: u.display_name || '', ...(await weekOf(u.id, w)) };
}

export const tokenFromLink = (/** @type {unknown} */ raw) => {
  const s = String(raw || '').trim();
  const m = /(?:\/t\/|^)([A-Za-z0-9_-]{24,64})(?:[/?#].*)?$/.exec(s);
  return m ? m[1] : null;
};

export const shareActions = {
  async mine(/** @type {string} */ userId) {
    const u = await one('SELECT tt_share_token FROM users WHERE id=$1', [userId]);
    const friends = await many(`SELECT f.id, f.token, COALESCE(NULLIF(u.display_name,''), f.name) AS name, (u.id IS NOT NULL) AS live
      FROM tt_friends f LEFT JOIN users u ON u.tt_share_token=f.token WHERE f.user_id=$1 ORDER BY f.created_at`, [userId]);
    return { token: u?.tt_share_token ?? null, friends };
  },
  async start(/** @type {string} */ userId, rotate = false) {
    const cur = await one('SELECT tt_share_token FROM users WHERE id=$1', [userId]);
    if (cur?.tt_share_token && !rotate) return { token: cur.tt_share_token };
    const token = crypto.randomBytes(18).toString('base64url');
    await exec('UPDATE users SET tt_share_token=$2 WHERE id=$1', [userId, token]);
    return { token };
  },
  async stop(/** @type {string} */ userId) {
    await exec('UPDATE users SET tt_share_token=NULL WHERE id=$1', [userId]);
    return { ok: true };
  },
  async addFriend(/** @type {string} */ userId, /** @type {unknown} */ link) {
    const token = tokenFromLink(link);
    if (!token) throw badRequest('시간표 공유 링크를 넣어 주세요.');
    const u = await one('SELECT id, display_name FROM users WHERE tt_share_token=$1', [token]);
    if (!u) throw gone();
    if (u.id === userId) throw badRequest('내 시간표 링크예요.');
    const row = await one(`INSERT INTO tt_friends(id,user_id,token,name) VALUES($1,$2,$3,$4)
      ON CONFLICT (user_id, token) DO UPDATE SET name=EXCLUDED.name RETURNING id, token, name`, [crypto.randomUUID(), userId, token, u.display_name || '']);
    return { ...row, live: true };
  },
  async removeFriend(/** @type {string} */ userId, /** @type {string} */ id) {
    await exec('DELETE FROM tt_friends WHERE id=$1 AND user_id=$2', [id, userId]);
    return { ok: true };
  },
};
