// @ts-check
import path from 'node:path';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { config } from './config.js';
import { logger } from './lib/logger.js';
import { HttpError, unauthorized } from './lib/errors.js';
import { randomToken } from './lib/crypto.js';

/** @type {import('express').RequestHandler} */
export const requestLog = (req, res, next) => {
  const started = process.hrtime.bigint();
  // How long the server itself took (shows in the browser's network panel), to tell server time from network time.
  const writeHead = res.writeHead;
  res.writeHead = /** @type {any} */ (function (/** @type {any[]} */ ...args) {
    if (!res.headersSent) res.setHeader('Server-Timing', `app;dur=${(Number(process.hrtime.bigint() - started) / 1e6).toFixed(1)}`);
    return writeHead.apply(res, /** @type {any} */ (args));
  });
  res.on('finish', () => {
    if (!req.path.startsWith('/api/') || req.path === '/api/health') return;
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    logger[level]({ method: req.method, path: req.path, status: res.statusCode, ms: Math.round(ms) }, 'http');
  });
  return next();
};

/** @type {import('express').RequestHandler} */
export async function requireAuth(req, _res, next) {
  // the kiosk iPad and the 학생 앱 carry their own address: it signs the device (back) in, no login
  const token = req.get('x-kiosk-token');
  if (token && /^[A-Za-z0-9_-]{20,80}$/.test(token) && req.session && !req.session.userId) {
    try {
      const { one } = await import('./db/pool.js');
      const { kioskHash } = await import('./routes/kiosk.js');
      const row = await one('SELECT user_id FROM kiosk_devices WHERE token_hash=$1 UNION ALL SELECT user_id FROM student_links WHERE token=$2 LIMIT 1', [kioskHash(token), token]);
      if (row) {
        req.session.userId = row.user_id;
        req.session.via = 'link';
        req.session.loginAt = Date.now();
        req.session.csrfToken ??= randomToken();
        /** @type {any} */ (req).byLink = true;
      }
    } catch (error) { return next(error); }
  }
  if (!req.session?.userId) return next(unauthorized());
  // A computer signed in by QR (often a shared one) signs itself out after 30 minutes without use.
  if (req.session.via === 'qr') {
    if (Date.now() > Number(req.session.qrUntil || 0)) return req.session.destroy(() => next(unauthorized('자리를 비운 사이 자동으로 로그아웃됐어요. 다시 로그인해 주세요.')));
    req.session.qrUntil = Date.now() + 30 * 60 * 1000;
  }
  next();
}

/** Double-submit style CSRF: the token lives in the session and must be echoed in a header. */
/** @type {import('express').RequestHandler} */
export function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  // the kiosk / 학생 앱 address header: a custom header another site cannot send, so it proves same origin
  if (/** @type {any} */ (req).byLink || (req.get('x-kiosk-token') && req.session?.via === 'link')) return next();
  const sent = req.get('x-csrf-token');
  if (!sent || !req.session.csrfToken || sent !== req.session.csrfToken) {
    return next(new HttpError(403, '보안 토큰이 만료되었어요. 새로고침 후 다시 시도해 주세요.', { code: 'CSRF' }));
  }
  next();
}

/** How long a passkey check stays valid for saving/changing things. */
export const PASSKEY_WINDOW_MS = 10 * 60 * 1000;

/**
 * Saving or changing anything needs a recent passkey check (the keychain prompt).
 * Accounts without a passkey are not locked out, and the passkey endpoints themselves are exempt.
 * @type {import('express').RequestHandler}
 */
export async function requireRecentPasskey(req, _res, next) {
  try {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/auth/')) return next();
    // Looking a scanned code up is a read even though it is sent as POST; starting with it is a save like any other.
    if (req.path === '/materials/resolve' && req.body?.autostart !== true) return next();
    // ending the sitting already started on the kiosk only closes it (it may end itself when its time is up)
    // 채팅 goes out at once (no keychain prompt for a message)
    if (req.path === '/chat') return next();
    // 집중도 after a task is a tap, not a change to keep a keychain for
    if (req.path === '/focus') return next();
    if (req.path === '/kiosk/sitting/end' || req.path === '/kiosk/seen' || req.path === '/kiosk/hold' || req.path === '/kiosk/late' || req.path === '/kiosk/academy-early' || req.path.startsWith('/kiosk/seat') || req.path === '/kiosk/academy' || req.path === '/kiosk/frame') return next();
    // the kiosk iPad (set up once with the passkey) saves without asking
    const kiosk = req.get('x-kiosk-token');
    if (kiosk) {
      const { one } = await import('./db/pool.js');
      const { kioskHash } = await import('./routes/kiosk.js');
      const dev = await one('UPDATE kiosk_devices SET last_at=now() WHERE token_hash=$1 AND user_id=$2 RETURNING id', [kioskHash(kiosk), req.session.userId]);
      if (dev) return next();
      const link = await one('SELECT 1 FROM student_links WHERE token=$1 AND user_id=$2', [kiosk, req.session.userId]);
      if (link) return next();
    }
    // signed in by face (a device that cannot keep a passkey): the face already was the check, nothing more is asked
    // or by its own secret address (the 학생 앱 / kiosk link on this device): the same, nothing more is asked
    if (req.session.via === 'face' || req.session.via === 'link') return next();
    if (req.session.verifiedAt && Date.now() - req.session.verifiedAt < PASSKEY_WINDOW_MS) return next();
    const { one } = await import('./db/pool.js');
    const row = await one('SELECT count(*)::int AS c FROM passkeys WHERE user_id=$1', [req.session.userId]);
    if (!row?.c) return next();
    return next(new HttpError(403, '키체인(패스키) 확인이 필요해요.', { code: 'PASSKEY_REQUIRED' }));
  } catch (error) {
    return next(error);
  }
}

/** How long a passkey check stays usable for a save that needs a fresh check. */
export const FRESH_PASSKEY_MS = 2 * 60 * 1000;

/**
 * For saves that need a passkey check every single time (the page body): the check is used up by the
 * save, so the next save asks again. Accounts without a passkey (not yet set up) are not locked out.
 * @param {import('express').Request} req
 */
export async function requireFreshPasskey(req, keychainOnly = false) {
  const { one } = await import('./db/pool.js');
  const row = await one('SELECT count(*)::int AS c FROM passkeys WHERE user_id=$1', [req.session.userId]);
  if (!row?.c) return;
  const at = req.session.freshAt ?? 0;
  // only the passkey counts (the camera face check is retired)
  // a device signed in by face (no passkey on it): a face check in the last 10 minutes counts, except for the keychain-only steps
  // signed in by face: no step is held back (the face is that device's check, the keychain-only steps too)
  const byFace = req.session.via === 'face' || req.session.via === 'link';
  const ok = byFace || (at > 0 && Date.now() - at < FRESH_PASSKEY_MS && req.session.freshVia !== 'face');
  req.session.freshAt = 0;
  if (!ok) throw new HttpError(403, '저장하려면 키체인(패스키) 확인이 필요해요.', { code: keychainOnly ? 'KEYCHAIN_REQUIRED' : 'PASSKEY_REQUIRED' });
}

export function ensureCsrf(/** @type {import('express').Request} */ req) {
  if (!req.session.csrfToken) req.session.csrfToken = randomToken();
  return req.session.csrfToken;
}

/**
 * Cloudflare Workers cannot run the interval timer used by express-rate-limit's
 * default MemoryStore. This store expires entries lazily during access instead.
 * It is intentionally isolate-local; use a shared store if globally coordinated
 * rate limits are required across multiple Worker isolates.
 */
export class NoTimerRateLimitStore {
  /** @type {Map<string, { totalHits: number, resetAt: number }>} */
  entries = new Map();
  /** @type {number} */
  windowMs = 60_000;

  /** @param {{ windowMs: number }} options */
  init(options) {
    this.windowMs = options.windowMs;
  }

  /** @param {string} key */
  async get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.resetAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return { totalHits: entry.totalHits, resetTime: new Date(entry.resetAt) };
  }

  /** @param {string} key */
  async increment(key) {
    const now = Date.now();
    let entry = this.entries.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { totalHits: 0, resetAt: now + this.windowMs };
      this.entries.set(key, entry);
    }
    entry.totalHits += 1;
    return { totalHits: entry.totalHits, resetTime: new Date(entry.resetAt) };
  }

  /** @param {string} key */
  async decrement(key) {
    const entry = this.entries.get(key);
    if (entry && entry.resetAt > Date.now()) {
      entry.totalHits = Math.max(0, entry.totalHits - 1);
    }
  }

  /** @param {string} key */
  async resetKey(key) {
    this.entries.delete(key);
  }

  async resetAll() {
    this.entries.clear();
  }
}

export const authLimiter = rateLimit({
  store: new NoTimerRateLimitStore(),
  windowMs: 15 * 60 * 1000,
  limit: config.isTest ? 1000 : 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' },
});

export const sendLimiter = rateLimit({
  store: new NoTimerRateLimitStore(),
  windowMs: 60 * 1000,
  limit: config.isTest ? 1000 : 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: '너무 자주 보내고 있어요. 잠시 후 다시 시도해 주세요.' },
});

/** Public share links: generous, because visitors may share one address behind the proxy. */
export const shareLimiter = rateLimit({
  store: new NoTimerRateLimitStore(),
  windowMs: 60 * 1000,
  limit: config.isTest ? 1000 : 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' },
});

export const BLOCKED_EXT = new Set(['.exe', '.com', '.dll', '.msi', '.dmg', '.app', '.apk', '.scr', '.bat', '.cmd', '.ps1', '.vbs']);

export const safeName = (/** @type {string} */ name) =>
  path.basename(String(name || 'file')).normalize('NFC').replace(/[\x00-\x1f\x7f/\\]/g, '').slice(0, 180) || 'file';

/** In-memory multipart uploads; files are streamed on to object storage by the route. */
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.storage.maxFileBytes, files: 20 },
  fileFilter: (_req, file, cb) => {
    // Browsers send multipart filenames as latin1; recover UTF-8 (Korean) names.
    const recovered = Buffer.from(file.originalname, 'latin1').toString('utf8');
    if (!recovered.includes('�') && Buffer.from(recovered, 'utf8').toString('latin1') === file.originalname) file.originalname = recovered;
    if (BLOCKED_EXT.has(path.extname(file.originalname).toLowerCase())) return cb(new HttpError(400, '실행 파일은 업로드할 수 없어요.'));
    cb(null, true);
  },
});

export const smallUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

/** Paths whose writes change what is mirrored to the iCloud calendar. */
const SYNC_PATHS = /^\/api\/(tasks|weekly-schedule|assessments|ddays|study\/split|daily\/[^/]+\/carry-over|plans)(\/|$)/;

/** After a successful write to synced data, queue a background iCloud sync for the user. */
export function icloudAutoSync(/** @type {(userId: string) => void} */ schedule) {
  /** @type {import('express').RequestHandler} */
  const handler = (req, res, next) => {
    if (req.method !== 'GET' && SYNC_PATHS.test(req.originalUrl.split('?')[0])) {
      res.on('finish', () => {
        if (res.statusCode < 400 && req.session?.userId) schedule(req.session.userId);
      });
    }
    return next();
  };
  return handler;
}
