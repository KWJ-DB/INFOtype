// @ts-check
import ical from 'node-ical';
import { exec, many } from '../db/pool.js';
import { getIntegration, getUser, saveIntegration, userSettings } from './accounts.js';
import { addDays, dayWindow, todayKST } from './dates.js';
import { withDefaults } from '../routes/me.js';
import { makeIcs, normalizeEvent, patchTaskIcs } from './ics.js';
import { openCalDav } from './external-calendar.js';
import { logger } from './logger.js';

/**
 * Two-way sync between INFOtype and one iCloud calendar (the "write" calendar).
 *
 * - INFOtype → iCloud: open tasks, this-period schedule changes, assessment
 *   deadlines and D-days are written as events with stable UIDs and kept updated.
 *   When an item is completed or deleted in INFOtype, its event is removed.
 * - iCloud → INFOtype: edits to those events (title, date, time, length) are
 *   pulled back for tasks and schedule changes; deleting a task/change event in
 *   Apple Calendar deletes it in INFOtype.
 * Conflicts: the side that changed since the last sync wins; if both changed, iCloud wins.
 */

const PREFIX = 'infotype-';
const SUFFIX = '@infotype.app';
/** @typedef {{ uid: string, kind: 'task' | 'change' | 'assessment' | 'dday', id: string, title: string, description: string, date: string, time: string | null, duration: number }} SyncItem */

const shape = (/** @type {{ title: string, description: string, date: string, time: string | null, duration: number }} */ x) =>
  JSON.stringify([x.title, x.description || '', x.date, x.time || '', x.time ? x.duration : 0]);

/**
 * With a day that runs past midnight (e.g. 07:00–02:00), a task stored as
 * "2026-10-17 01:00" happens on the calendar at 2026-10-18 01:00. Returns the
 * cutoff in minutes (0 = normal day).
 */
async function lateCutFor(/** @type {string} */ userId) {
  const s = withDefaults(userSettings(await getUser(userId)));
  const win = dayWindow(s.dayStart, s.dayEnd);
  return win.overnight ? Math.max(win.end - 1440, s.dayResetHour * 60) : 0;
}
const isLateTime = (/** @type {string | null | undefined} */ time, /** @type {number} */ cut) => Boolean(cut && time && toMin(time) < cut);

async function localItems(/** @type {string} */ userId, cut = 0) {
  const today = todayKST();
  const from = addDays(today, -1);
  const to = addDays(today, 120);
  const [tasks, changes, assessments, ddays] = await Promise.all([
    many('SELECT * FROM tasks WHERE user_id=$1 AND completed=false AND due_date BETWEEN $2 AND $3', [userId, from, to]),
    many('SELECT * FROM weekly_schedule_entries WHERE user_id=$1 AND date BETWEEN $2 AND $3', [userId, from, to]),
    many(`SELECT * FROM assessments WHERE user_id=$1 AND status<>'submitted' AND deadline BETWEEN $2 AND $3`, [userId, from, to]),
    many('SELECT * FROM ddays WHERE user_id=$1 AND date >= $2', [userId, from]),
  ]);
  const kindLabel = /** @type {Record<string, string>} */ ({ performance: '수행평가', exam: '시험', other: '평가' });
  /** @type {SyncItem[]} */
  const items = [
    ...tasks.map((t) => ({ uid: `${PREFIX}task-${t.id}${SUFFIX}`, kind: /** @type {const} */ ('task'), id: t.id, title: t.title, description: t.description || '', date: t.due_date, time: t.start_time, duration: Number(t.duration_minutes) || 30 })),
    ...changes.map((c) => {
      const dur = c.start_time && c.end_time ? toMin(c.end_time) - toMin(c.start_time) : 60;
      return { uid: `${PREFIX}change-${c.id}${SUFFIX}`, kind: /** @type {const} */ ('change'), id: c.id, title: c.title, description: [c.category, c.location].filter(Boolean).join(' · '), date: c.date, time: c.start_time || null, duration: dur > 0 ? dur : 60 };
    }),
    ...assessments.map((a) => ({ uid: `${PREFIX}assessment-${a.id}${SUFFIX}`, kind: /** @type {const} */ ('assessment'), id: a.id, title: `${kindLabel[a.kind] || '평가'} · ${a.title}`, description: a.subject || '', date: a.deadline, time: null, duration: 0 })),
    ...ddays.map((d) => ({ uid: `${PREFIX}dday-${d.id}${SUFFIX}`, kind: /** @type {const} */ ('dday'), id: d.id, title: `D-day · ${d.title}`, description: '', date: d.date, time: null, duration: 0 })),
  ];
  // Late-night items go on the next calendar day in Apple Calendar.
  return items.map((i) => (isLateTime(i.time, cut) ? { ...i, date: addDays(i.date, 1) } : i));
}

const toMin = (/** @type {string} */ hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const fromMin = (/** @type {number} */ m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const running = new Set();
const timers = new Map();

/** Run a sync for one user; concurrent calls for the same user are skipped. */
/**
 * @param {string} userId
 * @param {{ auto?: boolean, open?: typeof openCalDav }} [opts]
 */
export async function syncIcloud(userId, { auto = false, open = openCalDav } = {}) {
  if (running.has(userId)) return { skipped: true };
  running.add(userId);
  try {
    return await doSync(userId, auto, open);
  } finally {
    running.delete(userId);
  }
}

/** Debounced background sync after the user changes something. */
export function scheduleIcloudSync(/** @type {string} */ userId, delayMs = 4000) {
  clearTimeout(timers.get(userId));
  const t = setTimeout(() => {
    timers.delete(userId);
    syncIcloud(userId, { auto: true }).catch((err) => logger.warn({ userId, err: err.message }, 'icloud auto sync failed'));
  }, delayMs);
  t.unref();
  timers.set(userId, t);
}

async function doSync(/** @type {string} */ userId, auto = false, open = openCalDav) {
  const saved = await getIntegration(userId, 'apple_caldav');
  if (!saved?.email) return { connected: false };
  if (auto && saved.autoSync === false) return { connected: true, autoSync: false };
  const { client, calendars } = await open(saved.email, saved.password);
  const target = calendars.find((c) => c.url === saved.writeCalendarUrl) || calendars[0];
  if (!target) throw new Error('쓸 수 있는 iCloud 캘린더가 없어요.');

  // Snapshots belong to one calendar; switching calendars starts fresh (never mass-deletes).
  const snapshots = saved.syncCalendarUrl === target.url ? { ...(saved.syncSnapshots || {}) } : {};

  const objects = await client.fetchCalendarObjects({ calendar: target });
  /** @type {Map<string, { object: any, item: any }>} */
  const remote = new Map();
  for (const object of objects || []) {
    if (!object?.data) continue;
    try {
      for (const item of Object.values(ical.parseICS(object.data))) {
        if (item.type === 'VEVENT' && String(item.uid || '').startsWith(PREFIX)) remote.set(String(item.uid), { object, item });
      }
    } catch {
      /* unreadable object: ignore */
    }
  }

  const cut = await lateCutFor(userId);
  const local = await localItems(userId, cut);
  const localByUid = new Map(local.map((i) => [i.uid, i]));
  const stats = { created: 0, pushed: 0, pulled: 0, removedRemote: 0, removedLocal: 0 };

  // 1) Items that exist in INFOtype.
  for (const it of local) {
    const r = remote.get(it.uid);
    const localShape = shape(it);
    if (!r) {
      if (snapshots[it.uid] && (it.kind === 'task' || it.kind === 'change')) {
        // We created it before and it is gone from iCloud: the user deleted it there.
        if (it.kind === 'task') await exec('DELETE FROM tasks WHERE id=$1 AND user_id=$2', [it.id, userId]);
        else await exec('DELETE FROM weekly_schedule_entries WHERE id=$1 AND user_id=$2', [it.id, userId]);
        delete snapshots[it.uid];
        stats.removedLocal++;
        continue;
      }
      const res = await client.createCalendarObject({ calendar: target, filename: `${it.uid.replace(/[^a-zA-Z0-9-]/g, '')}.ics`, iCalString: makeIcs([{ uid: it.uid, title: it.title, description: it.description, date: it.date, time: it.time, duration: it.duration }]) });
      if (res && res.ok === false) throw new Error('iCloud에 일정을 저장하지 못했어요.');
      snapshots[it.uid] = localShape;
      stats.created++;
      continue;
    }
    const e = normalizeEvent(r.item);
    if (!e) continue;
    const remoteShape = shape({ title: e.title, description: e.description, date: e.date, time: e.time || null, duration: e.duration });
    const base = snapshots[it.uid];
    const remoteChanged = base !== undefined && remoteShape !== base;
    const localChanged = base === undefined ? localShape !== remoteShape : localShape !== base;
    if (remoteChanged && (it.kind === 'task' || it.kind === 'change')) {
      // Back to INFOtype's study day: 01:00 on the 18th belongs to the night of the 17th.
      const studyDay = isLateTime(e.time, cut) ? addDays(e.date, -1) : e.date;
      if (it.kind === 'task') {
        await exec('UPDATE tasks SET title=$1, description=$2, due_date=$3, start_time=$4, duration_minutes=$5, updated_at=now() WHERE id=$6 AND user_id=$7', [
          e.title, e.description, studyDay, e.time || null, e.time ? Math.max(5, Math.min(1440, e.duration)) : it.duration, it.id, userId,
        ]);
      } else {
        const start = e.time || '';
        const end = e.time ? fromMin(Math.min(1439, toMin(e.time) + e.duration)) : '';
        await exec('UPDATE weekly_schedule_entries SET title=$1, date=$2, start_time=$3, end_time=$4, updated_at=now() WHERE id=$5 AND user_id=$6', [e.title, studyDay, start, end, it.id, userId]);
      }
      snapshots[it.uid] = remoteShape;
      stats.pulled++;
    } else if (localChanged) {
      const data = patchTaskIcs(r.object.data, { title: it.title, description: it.description, due_date: it.date, start_time: it.time, duration_minutes: it.duration });
      const res = await client.updateCalendarObject({ calendarObject: { ...r.object, data } });
      if (res && res.ok === false) throw new Error('iCloud 일정을 고치지 못했어요.');
      snapshots[it.uid] = localShape;
      stats.pushed++;
    } else {
      snapshots[it.uid] = remoteShape;
    }
  }

  // 2) Our events in iCloud whose INFOtype item is gone, completed or out of range.
  const stale = [...remote.keys()].filter((uid) => !localByUid.has(uid));
  if (stale.length <= Math.max(20, remote.size * 0.6)) {
    for (const uid of stale) {
      const r = /** @type {{ object: any }} */ (remote.get(uid));
      // Keep past events as history; only remove upcoming ones.
      const e = normalizeEvent(/** @type {any} */ (remote.get(uid)).item);
      if (e && e.date < addDays(todayKST(), -1)) continue;
      await client.deleteCalendarObject({ calendarObject: r.object }).catch(() => {});
      delete snapshots[uid];
      stats.removedRemote++;
    }
  } else {
    logger.warn({ userId, stale: stale.length }, 'icloud sync: too many stale events, skipping remote deletes');
  }
  for (const uid of Object.keys(snapshots)) if (!localByUid.has(uid) && !remote.has(uid)) delete snapshots[uid];

  const at = new Date().toISOString();
  await saveIntegration(userId, 'apple_caldav', { ...saved, syncCalendarUrl: target.url, syncSnapshots: snapshots, lastSyncAt: at, lastSyncStats: stats });
  return { ...stats, at, calendar: target.displayName };
}

/** Users with iCloud connected (for the periodic pull). */
export async function icloudUsers() {
  return (await many(`SELECT user_id FROM integrations WHERE provider='apple_caldav'`)).map((r) => r.user_id);
}
