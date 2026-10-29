// @ts-check
import crypto from 'node:crypto';
import { addDays, kstDate, kstTime, toMinutes, fromMinutes } from './dates.js';

/** @typedef {{ uid: string, title: string, description?: string, date: string, time?: string | null, duration?: number, completed?: boolean, group?: 'school' | 'academy' | 'home' }} IcsEvent */

export const escapeIcs = (/** @type {unknown} */ v) =>
  String(v ?? '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

/** Fold lines longer than 75 octets per RFC 5545 (approximated by characters). */
export function foldIcs(/** @type {string} */ text) {
  return text
    .split(/\r?\n/)
    .flatMap((line) => {
      const out = [];
      let rest = line;
      while (rest.length > 73) {
        out.push(rest.slice(0, 73));
        rest = ` ${rest.slice(73)}`;
      }
      out.push(rest);
      return out;
    })
    .join('\r\n');
}

const compact = (/** @type {string} */ date) => date.replaceAll('-', '');
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** DTSTART/DTEND lines for an event; all-day when there is no time. */
export function eventTimeLines(/** @type {IcsEvent} */ e) {
  if (!e.time) return [`DTSTART;VALUE=DATE:${compact(e.date)}`, `DTEND;VALUE=DATE:${compact(addDays(e.date, 1))}`];
  const startMin = toMinutes(e.time);
  const endTotal = startMin + Math.max(5, Math.min(1440, Number(e.duration) || 30));
  const endDate = addDays(e.date, Math.floor(endTotal / 1440));
  const endTime = fromMinutes(endTotal % 1440);
  return [
    `DTSTART;TZID=Asia/Seoul:${compact(e.date)}T${e.time.replace(':', '')}00`,
    `DTEND;TZID=Asia/Seoul:${compact(endDate)}T${endTime.replace(':', '')}00`,
  ];
}

const VTIMEZONE = [
  'BEGIN:VTIMEZONE', 'TZID:Asia/Seoul', 'BEGIN:STANDARD', 'DTSTART:19700101T000000',
  'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'TZNAME:KST', 'END:STANDARD', 'END:VTIMEZONE',
];

export function makeIcs(/** @type {IcsEvent[]} */ events, name = 'INFOtype', color = '') {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//INFOtype//Workspace 2.0//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcs(name)}`, 'X-WR-TIMEZONE:Asia/Seoul', 'REFRESH-INTERVAL;VALUE=DURATION:PT15M', 'X-PUBLISHED-TTL:PT15M', ...(color ? [`X-APPLE-CALENDAR-COLOR:${color}`] : []), ...VTIMEZONE];
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp()}`, ...eventTimeLines(e), `SUMMARY:${escapeIcs(e.title)}`);
    if (e.description) lines.push(`DESCRIPTION:${escapeIcs(e.description)}`);
    lines.push(`STATUS:${e.completed ? 'CANCELLED' : 'CONFIRMED'}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${foldIcs(lines.join('\r\n'))}\r\n`;
}

/** A single-event calendar object, used when writing tasks to iCloud CalDAV. */
export function makeTaskIcs(/** @type {{ title: string, description?: string, due_date: string, start_time?: string | null, duration_minutes?: number }} */ task, /** @type {string} */ uid) {
  return makeIcs([{ uid, title: task.title, description: task.description, date: task.due_date, time: task.start_time, duration: task.duration_minutes }]);
}

/** Replace SUMMARY/DESCRIPTION/DTSTART/DTEND in an existing VEVENT, keeping everything else. */
export function patchTaskIcs(/** @type {string} */ original, /** @type {any} */ task) {
  const unfolded = String(original || '').replace(/\r?\n[ \t]/g, '');
  const start = unfolded.indexOf('BEGIN:VEVENT');
  const end = unfolded.indexOf('END:VEVENT', start);
  if (start < 0 || end < 0) return makeTaskIcs(task, `infotype-rebuilt-${crypto.randomUUID()}@infotype.app`);
  let event = unfolded.slice(start, end);
  const [dtStart, dtEnd] = eventTimeLines({ uid: '', title: task.title, date: task.due_date, time: task.start_time, duration: task.duration_minutes });
  const set = (/** @type {string} */ src, /** @type {string} */ name, /** @type {string} */ value) => {
    const re = new RegExp(`^${name}(?:;[^:\\r\\n]*)?:.*$`, 'm');
    return re.test(src) ? src.replace(re, value) : `${src}\r\n${value}`;
  };
  event = set(event, 'SUMMARY', `SUMMARY:${escapeIcs(task.title)}`);
  event = set(event, 'DESCRIPTION', `DESCRIPTION:${escapeIcs(task.description || '')}`);
  event = set(event, 'DTSTART', dtStart);
  event = set(event, 'DTEND', dtEnd);
  return foldIcs(unfolded.slice(0, start) + event + unfolded.slice(end));
}

// --- Parsing helpers for node-ical items ------------------------------------

export function isAllDay(/** @type {any} */ item) {
  const raw = String(item?.start?.toString?.() || '');
  return Boolean(item?.datetype === 'date' || item?.start?.dateOnly || /^\d{8}$/.test(raw) || /^\d{4}-\d{2}-\d{2}$/.test(raw));
}

/** Normalise a parsed VEVENT into date/time/duration in Korea time. */
export function normalizeEvent(/** @type {any} */ item) {
  const start = item.start instanceof Date ? item.start : new Date(item.start);
  if (Number.isNaN(start.getTime())) return null;
  const allDay = isAllDay(item);
  const end = item.end ? (item.end instanceof Date ? item.end : new Date(item.end)) : null;
  // node-ical builds all-day dates at local midnight, so read them with local getters.
  const localDate = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
  const date = allDay ? localDate : kstDate(start);
  const time = allDay ? '' : kstTime(start);
  const duration = allDay ? 1440 : end && !Number.isNaN(end.getTime()) ? Math.max(5, Math.min(1440, Math.round((end.getTime() - start.getTime()) / 60000))) : 30;
  return {
    uid: String(item.uid || `${date}-${item.summary}`).slice(0, 500),
    title: String(item.summary || '(제목 없음)').slice(0, 220),
    description: String(item.description || '').slice(0, 5000),
    date,
    time,
    endTime: time ? fromMinutes(Math.min(1439, toMinutes(time) + duration)) : '',
    duration,
    allDay,
  };
}

const asDate = (/** @type {any} */ v) => (v instanceof Date ? v : new Date(v));
const localYmd = (/** @type {Date} */ d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Every day an event touches within [from, to] (inclusive, YYYY-MM-DD), with
 * repeating events (RRULE, EXDATE, moved occurrences) expanded.
 * A 3-day trip becomes three all-day pieces; a timed event that crosses
 * midnight becomes "start → 24:00", full days in between, then "00:00 → end".
 * @param {any} item a parsed node-ical VEVENT
 * @param {string} from
 * @param {string} to
 */
export function expandEvent(item, from, to) {
  const start = asDate(item.start);
  if (Number.isNaN(start.getTime())) return [];
  const allDay = isAllDay(item);
  const end0 = item.end ? asDate(item.end) : null;
  const length = end0 && !Number.isNaN(end0.getTime()) && end0 > start ? end0.getTime() - start.getTime() : allDay ? 86_400_000 : 30 * 60_000;

  /** @type {{ src: any, start: Date, end: Date, key: string }[]} */
  const occurrences = [];
  if (item.rrule) {
    const lo = new Date(new Date(`${from}T00:00:00+09:00`).getTime() - length - 86_400_000);
    const hi = new Date(new Date(`${to}T23:59:59+09:00`).getTime() + 86_400_000);
    // node-ical gives rrule a DTSTART in "wall time as UTC" plus a TZID, and rrule then
    // converts through the server's own timezone. Expand in plain wall time instead
    // (no TZID) and shift back by the event's real offset, so results never depend
    // on where the server runs.
    /** @type {Date[]} */
    let starts = [];
    try {
      const RRuleCtor = item.rrule.constructor;
      const wall = new RRuleCtor({ ...item.rrule.origOptions, tzid: null });
      const dtstart = wall.options.dtstart;
      const shift = allDay ? 0 : start.getTime() - dtstart.getTime();
      starts = wall
        .between(new Date(lo.getTime() - shift), new Date(hi.getTime() - shift), true)
        // All-day dates are kept at local midnight, like node-ical's own DTSTART.
        .map((/** @type {Date} */ d) => (allDay ? new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) : new Date(d.getTime() + shift)));
    } catch {
      starts = [start];
    }
    const exdates = Object.values(item.exdate || {}).map((d) => asDate(d).getTime());
    for (const s of starts.slice(0, 400)) {
      const keys = [s.toISOString().slice(0, 10), localYmd(s), kstDate(s), s.toISOString()];
      if (exdates.includes(s.getTime()) || (allDay && keys.some((k) => item.exdate?.[k]))) continue; // deleted occurrence
      // A moved/edited occurrence is matched by its RECURRENCE-ID (the original start).
      const moved = Object.values(item.recurrences || {}).find((/** @type {any} */ r) => {
        if (!r?.recurrenceid) return false;
        const rid = asDate(r.recurrenceid);
        return allDay ? localYmd(rid) === localYmd(s) : rid.getTime() === s.getTime();
      });
      if (moved) {
        const ms = asDate(moved.start);
        const me = moved.end ? asDate(moved.end) : new Date(ms.getTime() + length);
        occurrences.push({ src: moved, start: ms, end: me, key: s.toISOString() });
      } else {
        occurrences.push({ src: item, start: s, end: new Date(s.getTime() + length), key: s.toISOString() });
      }
    }
  } else {
    occurrences.push({ src: item, start, end: new Date(start.getTime() + length), key: '' });
  }

  const out = [];
  for (const occ of occurrences) {
    const baseUid = String(item.uid || `${item.summary}`).slice(0, 400) + (occ.key ? `#${occ.key}` : '');
    const title = String(occ.src.summary || item.summary || '(제목 없음)').slice(0, 220);
    const description = String(occ.src.description || item.description || '').slice(0, 5000);
    /** @type {{ date: string, time: string, duration: number, allDay: boolean }[]} */
    const pieces = [];
    if (allDay) {
      // All-day DTEND is exclusive: 20→23 means the 20th, 21st and 22nd.
      const first = localYmd(occ.start);
      const last = addDays(localYmd(occ.end), -1);
      for (let d = first, n = 0; (d <= last || n === 0) && n < 62; d = addDays(d, 1), n++) pieces.push({ date: d, time: '', duration: 1440, allDay: true });
    } else {
      const sDate = kstDate(occ.start);
      const eDate = kstDate(new Date(occ.end.getTime() - 1));
      const sMin = toMinutes(kstTime(occ.start));
      if (sDate === eDate) {
        pieces.push({ date: sDate, time: kstTime(occ.start), duration: Math.max(5, Math.round((occ.end.getTime() - occ.start.getTime()) / 60000)), allDay: false });
      } else {
        const endMin = toMinutes(kstTime(occ.end)) || 1440;
        pieces.push(sMin === 0 ? { date: sDate, time: '', duration: 1440, allDay: true } : { date: sDate, time: kstTime(occ.start), duration: 1440 - sMin, allDay: false });
        let n = 0;
        for (let d = addDays(sDate, 1); d < eDate && n < 62; d = addDays(d, 1), n++) pieces.push({ date: d, time: '', duration: 1440, allDay: true });
        pieces.push(endMin >= 1440 ? { date: eDate, time: '', duration: 1440, allDay: true } : { date: eDate, time: '00:00', duration: endMin, allDay: false });
      }
    }
    pieces.forEach((p, i) => {
      if (p.date < from || p.date > to) return;
      out.push({
        uid: pieces.length > 1 ? `${baseUid}#${p.date}` : baseUid,
        title,
        description,
        date: p.date,
        time: p.time,
        endTime: p.time ? fromMinutes(Math.min(1439, toMinutes(p.time) + p.duration)) : '',
        duration: Math.min(1440, p.duration),
        allDay: p.allDay,
        dayIndex: i + 1,
        dayCount: pieces.length,
      });
    });
  }
  return out;
}
