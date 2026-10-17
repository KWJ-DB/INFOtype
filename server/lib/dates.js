// @ts-check
const TZ = 'Asia/Seoul';
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** YYYY-MM-DD in Korea time. */
export const kstDate = (/** @type {Date} */ d = new Date()) => dateFmt.format(d);
/** HH:MM in Korea time. */
export const kstTime = (/** @type {Date} */ d = new Date()) => timeFmt.format(d);
/**
 * Today's date in Korea time. With a reset hour (e.g. 4), times before 04:00
 * still count as the previous day, so late-night study stays on "today".
 */
export const todayKST = (resetHour = 0) => kstDate(new Date(Date.now() - resetHour * 3600_000));
/** The study-day date a moment belongs to, given the user's reset hour. */
export const studyDate = (/** @type {Date} */ d, resetHour = 0) => kstDate(new Date(d.getTime() - resetHour * 3600_000));

export function isValidDate(/** @type {unknown} */ s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(/** @type {string} */ date, /** @type {number} */ days) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function diffDays(/** @type {string} */ from, /** @type {string} */ to) {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000);
}

/** 0=Sunday … 6=Saturday, matching JS getDay(). */
export const weekdayOf = (/** @type {string} */ date) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Monday of the week containing `date`. */
export function mondayOf(/** @type {string} */ date) {
  const wd = weekdayOf(date);
  return addDays(date, wd === 0 ? -6 : 1 - wd);
}

export const toMinutes = (/** @type {string} */ hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
export const fromMinutes = (/** @type {number} */ total) =>   {
  const m = ((Math.round(total) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/**
 * Minutes for the user's day window. An end at or before the start runs past
 * midnight (e.g. 07:00–02:00 → [420, 1560]).
 */
export function dayWindow(/** @type {string} */ start, /** @type {string} */ end) {
  const s = toMinutes(start);
  let e = toMinutes(end);
  if (e <= s) e += 1440;
  return { start: s, end: e, overnight: e > 1440 };
}

export function* dateRange(/** @type {string} */ from, /** @type {string} */ to) {
  for (let d = from; d <= to; d = addDays(d, 1)) yield d;
}
