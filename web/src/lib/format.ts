/** Date/time helpers. All calendar dates are Korea-time YYYY-MM-DD strings. */

const TZ = 'Asia/Seoul';
let resetHour = 0;
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Hours after midnight that still belong to the previous day (late-night study). */
export const setDayReset = (h: number) => {
  resetHour = Math.max(0, Math.min(6, Number(h) || 0));
};
export const todayKST = () => dateFmt.format(new Date(Date.now() - resetHour * 3600_000));
/** Minutes since the start of "today"; after midnight but before the reset hour this exceeds 24h (e.g. 01:30 → 25:30). */
export const nowMinutesKST = () => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
  const [h, m] = parts.split(':').map(Number);
  return (h < resetHour ? h + 24 : h) * 60 + m;
};

/** A day is closed at 23:45 (the kiosk asks then whether to move what is left): a task not done by then is missed. */
export const dayClosed = (date: string) => { const t = todayKST(); return date < t || (date === t && nowMinutesKST() >= 23 * 60 + 45); };
/** Not done by its set time (its end minute; without a time, by the day's close at 23:50). */
export const pastDue = (date: string, end: number | null | undefined) => {
  if (end == null) return dayClosed(date);
  const t = todayKST();
  return date < t || (date === t && nowMinutesKST() >= end);
};

export function addDays(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
export function mondayOf(date: string) {
  const wd = weekdayOf(date);
  return addDays(date, wd === 0 ? -6 : 1 - wd);
}
/** The week worth looking at: from Saturday on, that is the coming week. */
export function viewWeekOf(date: string) {
  const wd = weekdayOf(date);
  return wd === 6 || wd === 0 ? addDays(date, wd === 6 ? 2 : 1) : mondayOf(date);
}
export const diffDays = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000);

export const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** "10월 17일 (토)" */
export function longDate(date: string, withWeekday = true) {
  const [, m, d] = date.split('-').map(Number);
  return `${m}월 ${d}일${withWeekday ? ` (${WEEKDAYS[weekdayOf(date)]})` : ''}`;
}
/** "10/17" */
export const shortDate = (date: string | null | undefined) => (date ? `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}` : '');

/** D-day label relative to today. */
export function dday(date: string | null | undefined, today = todayKST()) {
  if (!date) return '';
  const n = diffDays(today, date);
  if (n === 0) return '오늘';
  if (n === 1) return '내일';
  if (n === -1) return '어제';
  return n > 0 ? `D-${n}` : `${-n}일 지남`;
}

export const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
export const fromMinutes = (n: number) => `${String(Math.floor(n / 60) % 24).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

export function durationLabel(minutes: number) {
  if (minutes < 60) return `${minutes}분`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}시간 ${m}분` : `${h}시간`;
}

export function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function relativeTime(iso: string) {
  const diff = (Date.now() - Date.parse(iso)) / 1000;
  if (diff < 60) return '방금';
  if (diff < 3600) return `${Math.floor(diff / 60)}분 전`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}시간 전`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}일 전`;
  return longDate(dateFmt.format(new Date(iso)), false);
}

