// @ts-check
import crypto from 'node:crypto';
import { config } from '../config.js';

const key = config.encryptionKey;

/** AES-256-GCM: iv(12) | tag(16) | ciphertext, base64. */
export function encryptText(/** @type {string} */ value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

export function decryptText(/** @type {string} */ value) {
  const packed = Buffer.from(value, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, packed.subarray(0, 12));
  decipher.setAuthTag(packed.subarray(12, 28));
  return Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8');
}

export const encryptJSON = (/** @type {unknown} */ value) => encryptText(JSON.stringify(value));
export const decryptJSON = (/** @type {string} */ value) => JSON.parse(decryptText(value));

/** Phone hashes stay keyed by SESSION_SECRET for compatibility with v1 accounts. */
export const phoneHash = (/** @type {string} */ phone) => crypto.createHmac('sha256', config.sessionSecret).update(phone).digest('hex');
export const dobHash = (/** @type {string} */ dob) => crypto.createHmac('sha256', key).update(`dob:${dob}`).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const uuid = () => crypto.randomUUID();

/** Constant-time comparison for secrets of possibly different length. */
export function safeEqual(/** @type {string} */ a, /** @type {string} */ b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y) && String(a).length === String(b).length;
}
