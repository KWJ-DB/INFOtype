// @ts-check
/**
 * Web push to the student's devices and to the parents' (학부모 페이지) devices.
 * The VAPID keys are made once and kept in the database, so nothing has to be set up on the server.
 */
import { exec, many, one } from '../db/pool.js';
import { uuid } from './crypto.js';
import { logger } from './logger.js';

// web-push is loaded only when there are actual device subscriptions to notify.
// Avoid createRequire: Cloudflare Workers do not provide Node's CommonJS resolver.
let webpushPromise;
async function getWebpush() {
  if (!webpushPromise) webpushPromise = import('web-push').then((m) => m.default ?? m);
  return webpushPromise;
}

/** @type {{ publicKey: string, privateKey: string } | null} */
let keys = null;
export async function vapid() {
  if (keys) return keys;
  const row = await one("SELECT value FROM app_secrets WHERE key='vapid'");
  if (row) keys = row.value;
  else {
    const webpush = await getWebpush();
    const made = webpush.generateVAPIDKeys();
    await exec("INSERT INTO app_secrets(key, value) VALUES('vapid', $1) ON CONFLICT (key) DO NOTHING", [JSON.stringify(made)]);
    keys = (await one("SELECT value FROM app_secrets WHERE key='vapid'"))?.value ?? made;
  }
  return /** @type {{ publicKey: string, privateKey: string }} */ (keys);
}

/** Keep a browser's subscription (for the student, or for one parent link). */
export async function subscribe(/** @type {string} */ userId, /** @type {string | null} */ parentLinkId, /** @type {{ endpoint: string, keys: { p256dh: string, auth: string }, app?: string, home?: string }} */ sub) {
  const app = sub.app === 'student' || sub.app === 'kiosk' ? sub.app : 'site';
  const home = app !== 'site' && typeof sub.home === 'string' && /^\/[sk](\/[A-Za-z0-9_-]{20,80})?$/.test(sub.home) ? sub.home : null;
  await exec(`INSERT INTO push_subscriptions(id, user_id, parent_link_id, endpoint, keys, app, home) VALUES($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id, parent_link_id=EXCLUDED.parent_link_id, keys=EXCLUDED.keys, app=EXCLUDED.app, home=EXCLUDED.home`,
  [uuid(), userId, parentLinkId, sub.endpoint, JSON.stringify(sub.keys), app, home]);
}
export async function unsubscribe(/** @type {string} */ endpoint) {
  await exec('DELETE FROM push_subscriptions WHERE endpoint=$1', [endpoint]);
}

/**
 * Send one notification. `to` picks who gets it: the student, the parents, or both.
 * @param {string} userId
 * @param {'student' | 'parents' | 'both'} to
 * @param {{ title: string, body: string, tag?: string, url?: string }} msg
 */
export async function notify(userId, to, msg) {
  // the same message twice in a short time is sent once
  if (process.env.NODE_ENV !== 'test') {
    const auds = to === 'both' ? ['student', 'parents'] : [to];
    const dup = await one(`SELECT 1 FROM notices WHERE user_id=$1 AND audience = ANY($2::text[]) AND title=$3 AND body=$4 AND created_at > now() - interval '30 minutes' LIMIT 1`, [userId, auds, msg.title, msg.body ?? '']).catch(() => null);
    if (dup) return 0;
  }
  // kept for the popups on the open site (and the 학부모 page)
  for (const a of to === 'both' ? ['student', 'parents'] : [to]) {
    await exec('INSERT INTO notices(id, user_id, audience, title, body, url) VALUES($1,$2,$3,$4,$5,$6)', [uuid(), userId, a, msg.title, msg.body ?? '', msg.url ?? null]).catch(() => undefined);
  }
  if (process.env.NODE_ENV === 'test') { sent.push({ userId, to, ...msg }); return 0; }
  // the student's devices (the 학생 앱 on a watch too) get what the parents get as well, in full; not the student's own
  // chat message or a request waiting on the parents
  const mine = to === 'parents' && /^(chat-|plan-)/.test(String(msg.tag ?? ''));
  // the parents' phones ring only for what matters (독서실 입실·퇴실, a missed 교시 and its reason, the day and week,
  // 학원 changes, chat, plan requests); the small things (자리 착석·비움, 좌석 이동, a task late or not done) reach the
  // student only, and stay on the 학부모 page without a sound
  const small = to === 'parents' && /^(seat$|seat-why-|cafe-move|miss-|late-|tl-|tr-|task-answer-)/.test(String(msg.tag ?? ''));
  const where = to === 'student' || small ? 'parent_link_id IS NULL' : to === 'parents' && mine ? 'parent_link_id IS NOT NULL' : 'TRUE';
  let subs = await many(`SELECT s.id, s.endpoint, s.keys, s.parent_link_id, s.app, s.home, p.token FROM push_subscriptions s LEFT JOIN parent_links p ON p.id = s.parent_link_id WHERE s.user_id=$1 AND ${where}`, [userId]);
  // the student's own notices go to the 학생 앱 and the kiosk once either is set up (not to the site as well)
  if (subs.some((s) => !s.parent_link_id && s.app !== 'site')) subs = subs.filter((s) => s.parent_link_id || s.app !== 'site');
  if (!subs.length) return 0;
  const webpush = await getWebpush();
  const k = await vapid();
  webpush.setVapidDetails('mailto:infotype@infotype.pages.dev', k.publicKey, k.privateKey);
  let n = 0;
  for (const s of subs) {
    const url = s.parent_link_id ? `/parent/${s.token}` : s.app !== 'site' ? (s.home || (s.app === 'kiosk' ? '/kiosk' : '/s')) : (msg.url ?? '/');
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify({ ...msg, url }), { TTL: 3600, urgency: 'high' });
      n++;
    } catch (err) {
      const code = /** @type {any} */ (err).statusCode;
      // gone for good: the browser dropped it
      if (code === 404 || code === 410) await exec('DELETE FROM push_subscriptions WHERE id=$1', [s.id]);
      else logger.warn({ userId, code, err: /** @type {Error} */ (err).message }, 'push failed');
    }
  }
  return n;
}
/** What would have gone out, in the test suite. */
export const sent = /** @type {any[]} */ ([]);

/** Notices newer than `after` (at most a day back), oldest first. */
// (created_at is compared to the millisecond: the page gets the time back in milliseconds, and with the database's
// microseconds the last notice would come again and again)
export async function noticesSince(/** @type {string} */ userId, /** @type {'student' | 'parents'} */ audience, /** @type {string | undefined} */ after) {
  const since = after && !Number.isNaN(Date.parse(after)) ? new Date(Math.max(Date.parse(after), Date.now() - 86400e3)) : new Date(Date.now() - 86400e3);
  return many(`SELECT id, title, body, url, created_at FROM notices WHERE user_id=$1 AND audience=$2 AND date_trunc('milliseconds', created_at) > $3 ORDER BY created_at LIMIT 20`, [userId, audience, since]);
}
