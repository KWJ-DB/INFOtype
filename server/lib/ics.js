// @ts-check
import crypto from 'node:crypto';
import { addDays, kstDate, kstTime, toMinutes, fromMinutes } from './dates.js';

/** @typedef {{ uid: string, title: string, description?: string, date: string, time?: string | null, duration?: number, completed?: boolean }} IcsEvent */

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

export function makeIcs(/** @type {IcsEvent[]} */ events, name = 'INFOtype') {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//INFOtype//Workspace 2.0//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcs(name)}`, 'X-WR-TIMEZONE:Asia/Seoul', ...VTIMEZONE];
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
