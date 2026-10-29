// @ts-check
import ical from 'node-ical';
import { createDAVClient } from 'tsdav';
import { getIntegration } from './accounts.js';
import { badRequest, upstream } from './errors.js';
import { expandEvent } from './ics.js';
import { logger } from './logger.js';

/** @type {string[]} */
const PALETTE = ['#3478f6', '#e05252', '#25a56a', '#a15de0', '#e89b24', '#159eae', '#d84f9b', '#718096'];

export function normalizeAppleUrl(/** @type {string} */ input) {
  let raw = String(input || '').trim();
  if (raw.startsWith('webcal://')) raw = `https://${raw.slice(9)}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest('Apple 캘린더 공개 구독 URL을 확인해 주세요.');
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || !(host === 'icloud.com' || host.endsWith('.icloud.com')) || url.username || url.password || url.port) {
    throw badRequest('https://…icloud.com 형식의 Apple 캘린더 공개 구독 URL만 사용할 수 있어요.');
  }
  return url.toString();
}

/** Fetch an iCloud public calendar with manual, host-checked redirects and a size cap. */
export async function fetchAppleText(/** @type {string} */ input) {
  let url = normalizeAppleUrl(input);
  for (let hop = 0; hop <= 3; hop++) {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(12_000), headers: { Accept: 'text/calendar,*/*;q=0.1' } });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location');
      if (!location || hop === 3) throw upstream('Apple 캘린더 주소를 열 수 없어요.');
      url = normalizeAppleUrl(new URL(location, url).toString());
      continue;
    }
    if (!res.ok) throw upstream(`Apple 캘린더를 불러오지 못했어요. (HTTP ${res.status})`);
    const text = await res.text();
    if (Buffer.byteLength(text) > 5 * 1024 * 1024) throw badRequest('캘린더 파일은 5MB 이하만 지원해요.');
    return text;
  }
  throw upstream('Apple 캘린더를 불러오지 못했어요.');
}

export async function openCalDav(/** @type {string} */ email, /** @type {string} */ password) {
  const client = await createDAVClient({ serverUrl: 'https://caldav.icloud.com', credentials: { username: email, password }, authMethod: 'Basic', defaultAccountType: 'caldav' });
  const calendars = await client.fetchCalendars();
  return { client, calendars };
}

export const calendarName = (/** @type {any} */ c) => String(c.displayName || c.displayname || 'iCloud 캘린더');

/** The calendar's own colour from iCloud (e.g. "#FF2968FF"), or a palette fallback. */
export function calendarColor(/** @type {any} */ c, /** @type {number} */ index) {
  const raw = String(c?.calendarColor || '').trim();
  const m = raw.match(/^#?([0-9a-fA-F]{6})/);
  return m ? `#${m[1].toLowerCase()}` : PALETTE[index % PALETTE.length];
}

/**
 * Events from all connected external calendars in [from, to]. Failures are logged and skipped.
 * @returns {Promise<{ uid: string, title: string, date: string, time: string, endTime: string, duration: number, allDay: boolean, dayIndex: number, dayCount: number, source: string, color: string }[]>}
 */
const extCache = new Map();
/** Drop cached external events for a user (after connecting, disconnecting or choosing calendars). */
export function clearExternalCache(/** @type {string} */ userId) {
  for (const k of extCache.keys()) if (k.startsWith(`${userId}|`)) extCache.delete(k);
}

/**
 * Cached: fresh for 5 minutes; up to an hour old it is returned at once and refreshed in the background,
 * so the week view and the feeds do not wait for Apple's servers on every load.
 */
export async function externalEvents(/** @type {string} */ userId, /** @type {string} */ from, /** @type {string} */ to, all = false) {
  const key = `${userId}|${from}|${to}|${all ? 1 : 0}`;
  const hit = extCache.get(key);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < 5 * 60_000) return hit.data;
  const load = fetchExternal(userId, from, to, all).then((data) => {
    extCache.set(key, { at: Date.now(), data });
    if (extCache.size > 300) extCache.delete(/** @type {string} */ (extCache.keys().next().value));
    return data;
  });
  if (hit && age < 60 * 60_000) {
    load.catch(() => {});
    return hit.data;
  }
  return load;
}

/** @returns {Promise<{ uid: string, title: string, date: string, time: string, endTime: string, duration: number, allDay: boolean, dayIndex: number, dayCount: number, source: string, color: string }[]>} */
async function fetchExternal(/** @type {string} */ userId, /** @type {string} */ from, /** @type {string} */ to, all = false) {
  const out = [];
  const [publicCal, privateCal] = await Promise.all([getIntegration(userId, 'apple_calendar'), getIntegration(userId, 'apple_caldav')]);
  if (publicCal?.url) {
    try {
      const parsed = ical.parseICS(await fetchAppleText(publicCal.url));
      for (const item of Object.values(parsed)) {
        if (item.type !== 'VEVENT') continue;
        if (String(/** @type {any} */ (item).uid || '').startsWith('infotype-')) continue;
        for (const e of expandEvent(item, from, to)) out.push({ ...e, source: 'Apple 캘린더', color: '#8e8e93' });
      }
    } catch (error) {
      logger.warn({ err: /** @type {Error} */ (error).message }, 'apple public calendar fetch failed');
    }
  }
  if (privateCal?.email) {
    try {
      const { client, calendars } = await openCalDav(privateCal.email, privateCal.password);
      const selected = new Set(privateCal.selectedCalendarUrls || []);
      const timeRange = { start: `${from}T00:00:00+09:00`, end: `${to}T23:59:59+09:00` };
      await Promise.all(
        calendars.map(async (calendar, index) => {
          if (!all && selected.size && !selected.has(calendar.url)) return;
          const objects = await client.fetchCalendarObjects({ calendar, timeRange }).catch(() => []);
          for (const object of objects) {
            if (!object?.data) continue;
            let parsed;
            try {
              parsed = ical.parseICS(object.data);
            } catch {
              continue;
            }
            for (const item of Object.values(parsed)) {
              if (item.type !== 'VEVENT') continue;
              if (String(item.uid || '').startsWith('infotype-')) continue; // our own mirrored items
              for (const e of expandEvent(item, from, to)) out.push({ ...e, source: calendarName(calendar), color: calendarColor(calendar, index) });
            }
          }
        }),
      );
    } catch (error) {
      logger.warn({ err: /** @type {Error} */ (error).message }, 'icloud caldav fetch failed');
    }
  }
  return out;
}

export { PALETTE };
