// @ts-check
import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { exec, one } from '../db/pool.js';
import { randomToken, uuid } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { requireFreshPasskey } from '../middleware.js';

const TTL_SECONDS = 120;
const sha = (/** @type {string} */ v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const limiter = (/** @type {number} */ limit) =>
  rateLimit({ windowMs: 60_000, limit: config.isTest ? 1000 : limit, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' } });

/** A short, readable name for the browser asking to sign in, shown on the phone. */
function deviceName(/** @type {string} */ ua) {
  const os = /Windows/i.test(ua) ? 'Windows' : /Mac OS X|Macintosh/i.test(ua) ? 'Mac' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iOS' : /Linux/i.test(ua) ? 'Linux' : '알 수 없는 기기';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '브라우저';
  return `${os} · ${br}`;
}

/** Public: the computer asks for a code and waits for a phone to approve it. */
export const qrPublic = Router();

qrPublic.post('/qr/start', limiter(10), async (req, res) => {
  await exec(`DELETE FROM qr_logins WHERE expires_at < now() - interval '10 minutes'`);
  const code = randomToken(24);
  const pollToken = randomToken(24);
  const pin = String(crypto.randomInt(0, 10000)).padStart(4, '0');
  await exec(`INSERT INTO qr_logins(id, code_hash, poll_hash, pin, device, expires_at) VALUES($1,$2,$3,$4,$5, now() + ($6 || ' seconds')::interval)`, [
    uuid(), sha(code), sha(pollToken), pin, deviceName(String(req.get('user-agent') || '')), String(TTL_SECONDS),
  ]);
  res.json({ code, pollToken, pin, expiresIn: TTL_SECONDS });
});

qrPublic.post('/qr/poll', limiter(90), async (req, res) => {
  const pollToken = String(req.body?.pollToken || '');
  if (!pollToken) throw badRequest('요청이 올바르지 않아요.');
  const hash = sha(pollToken);
  const row = await one('SELECT status, expires_at < now() AS expired FROM qr_logins WHERE poll_hash=$1', [hash]);
  if (!row || row.expired) return res.json({ status: 'expired' });
  if (row.status !== 'approved') return res.json({ status: row.status === 'used' ? 'expired' : 'pending' });
  // Single use: only the first poll after approval gets the sign-in.
  const used = await one(`UPDATE qr_logins SET status='used' WHERE poll_hash=$1 AND status='approved' AND expires_at > now() RETURNING user_id`, [hash]);
  if (!used) return res.json({ status: 'expired' });
  const { signIn } = await import('./auth.js');
  const csrfToken = await signIn(req, used.user_id, true);
  res.json({ status: 'approved', csrfToken });
});

/** Signed in (the phone): see who is asking, then approve with a passkey check. */
export const qrAccount = Router();

qrAccount.get('/auth/qr/info', async (req, res) => {
  const row = await one(`SELECT pin, device, status, extract(epoch from (expires_at - now()))::int AS left FROM qr_logins WHERE code_hash=$1 AND expires_at > now()`, [sha(String(req.query.c || ''))]);
  if (!row || row.status !== 'pending') throw notFound('이 QR 코드는 만료됐어요. 컴퓨터에서 새로 만들어 주세요.');
  res.json({ pin: row.pin, device: row.device, expiresIn: row.left });
});

qrAccount.post('/auth/qr/approve', async (req, res) => {
  const hash = sha(String(req.body?.code || ''));
  const row = await one(`SELECT status FROM qr_logins WHERE code_hash=$1 AND expires_at > now()`, [hash]);
  if (!row || row.status !== 'pending') throw notFound('이 QR 코드는 만료됐어요. 컴퓨터에서 새로 만들어 주세요.');
  await requireFreshPasskey(req);
  const done = await one(`UPDATE qr_logins SET status='approved', user_id=$2 WHERE code_hash=$1 AND status='pending' AND expires_at > now() RETURNING id`, [hash, req.session.userId]);
  if (!done) throw notFound('이 QR 코드는 만료됐어요. 컴퓨터에서 새로 만들어 주세요.');
  res.json({ ok: true });
});
