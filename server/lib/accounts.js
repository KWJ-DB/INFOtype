// @ts-check
import { one, exec, many } from '../db/pool.js';
import { decryptJSON, encryptJSON, decryptText } from './crypto.js';

/** Providers whose credentials live encrypted in public.integrations. */
export const PROVIDERS = ['google', 'gmail', 'icloud_mail', 'kakao', 'neis', 'apple_calendar', 'apple_caldav', 'apple_ics_import', 'greenlamp'];

/** @returns {Promise<any | null>} decrypted credentials */
export async function getIntegration(/** @type {string} */ userId, /** @type {string} */ provider) {
  const row = await one('SELECT tokens_enc FROM integrations WHERE user_id=$1 AND provider=$2', [userId, provider]);
  if (!row) return null;
  try {
    return decryptJSON(row.tokens_enc);
  } catch {
    return null;
  }
}

export async function saveIntegration(/** @type {string} */ userId, /** @type {string} */ provider, /** @type {unknown} */ data) {
  await exec(
    `INSERT INTO integrations(user_id, provider, tokens_enc, updated_at) VALUES($1,$2,$3,now())
     ON CONFLICT(user_id, provider) DO UPDATE SET tokens_enc=excluded.tokens_enc, updated_at=excluded.updated_at`,
    [userId, provider, encryptJSON(data)],
  );
}

export async function deleteIntegration(/** @type {string} */ userId, /** @type {string} */ provider) {
  await exec('DELETE FROM integrations WHERE user_id=$1 AND provider=$2', [userId, provider]);
}

/** Which providers are connected, without decrypting anything. */
export async function integrationStatus(/** @type {string} */ userId) {
  const rows = await many('SELECT provider, updated_at FROM integrations WHERE user_id=$1', [userId]);
  const map = new Map(rows.map((r) => [r.provider, r.updated_at]));
  return Object.fromEntries(PROVIDERS.map((p) => [p, map.has(p) ? { connected: true, updatedAt: map.get(p) } : { connected: false }]));
}

// Many screens request the same account row together (dashboard, planner, timetable and kiosk).
// Share in-flight reads and keep a very short per-process cache to avoid repeating the same remote DB round trip.
// Writes that change the row invalidate this cache; the TTL is only a fallback for writes from other modules.
const USER_CACHE_MS = 750;
/** @type {Map<string, { at: number, row: any | null }>} */
const userCache = new Map();
/** @type {Map<string, Promise<any | null>>} */
const userLoads = new Map();
/** @type {Map<string, number>} */
const userVersions = new Map();
export function invalidateUserCache(/** @type {string} */ userId) {
  userVersions.set(userId, (userVersions.get(userId) ?? 0) + 1);
  userCache.delete(userId);
  userLoads.delete(userId);
}
export async function getUser(/** @type {string} */ userId) {
  const cached = userCache.get(userId);
  if (cached && Date.now() - cached.at < USER_CACHE_MS) return cached.row;
  const pending = userLoads.get(userId);
  if (pending) return pending;
  const version = userVersions.get(userId) ?? 0;
  const load = one('SELECT * FROM users WHERE id=$1', [userId]).then((row) => {
    if ((userVersions.get(userId) ?? 0) === version) {
      userCache.set(userId, { at: Date.now(), row: row ?? null });
      // Keep this bounded if the service ever hosts more accounts.
      if (userCache.size > 256) {
        const oldest = userCache.keys().next().value;
        if (oldest) userCache.delete(oldest);
      }
    }
    return row ?? null;
  }).finally(() => {
    if (userLoads.get(userId) === load) userLoads.delete(userId);
  });
  userLoads.set(userId, load);
  return load;
}

export function userSettings(/** @type {any} */ user) {
  const raw = user?.settings_json;
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return raw;
}

export async function saveSettings(/** @type {string} */ userId, /** @type {Record<string, unknown>} */ settings) {
  await exec('UPDATE users SET settings_json=$1 WHERE id=$2', [JSON.stringify(settings), userId]);
  invalidateUserCache(userId);
}

export function maskPhone(/** @type {string} */ phone) {
  const s = String(phone || '');
  if (s.length < 8) return '등록된 번호';
  const local = s.startsWith('+82') ? `0${s.slice(3)}` : s;
  return `${local.slice(0, 3)}-••••-${local.slice(-4)}`;
}

export function userPhone(/** @type {any} */ user) {
  try {
    return decryptText(user.phone_enc);
  } catch {
    return '';
  }
}

/** Throws unless the row exists and belongs to the user. */
export async function owned(/** @type {string} */ table, /** @type {string} */ id, /** @type {string} */ userId) {
  if (!/^[a-z_]+$/.test(table)) throw new Error('bad table');
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return undefined;
  return one(`SELECT * FROM ${table} WHERE id=$1 AND user_id=$2`, [id, userId]);
}
