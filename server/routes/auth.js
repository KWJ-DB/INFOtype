// @ts-check
import { forgetSessions } from '../lib/session-store.js';
import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { config } from '../config.js';
import { exec, many, one, trackRequestTask, withAdvisoryLock } from '../db/pool.js';
import { decryptText, dobHash, encryptText, phoneHash, randomToken, safeEqual, uuid } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, HttpError, notFound, unauthorized, unavailable } from '../lib/errors.js';
import { getUser, invalidateUserCache } from '../lib/accounts.js';
import { parse, z, zDate, zText } from '../lib/validate.js';
import { authLimiter, ensureCsrf, requireFreshPasskey } from '../middleware.js';
import { qrAccount, qrPublic } from './qr-login.js';

const router = Router();
router.use(qrPublic);

// Short-lived, one-use tickets bridge the system authentication session to WKWebView.
// Keep the map bounded; tickets expire quickly and are invalidated on first redemption.
const appAuthTickets = new Map();
const appStepUpTickets = new Map();
const appStepUpReturnTickets = new Map();
function pruneAppAuthTickets() {
  const now = Date.now();
  for (const [ticket, entry] of appAuthTickets) if (entry.expiresAt <= now) appAuthTickets.delete(ticket);
  while (appAuthTickets.size > 500) appAuthTickets.delete(appAuthTickets.keys().next().value);
  for (const [ticket, entry] of appStepUpTickets) if (entry.expiresAt <= now) appStepUpTickets.delete(ticket);
  while (appStepUpTickets.size > 500) appStepUpTickets.delete(appStepUpTickets.keys().next().value);
  for (const [ticket, entry] of appStepUpReturnTickets) if (entry.expiresAt <= now) appStepUpReturnTickets.delete(ticket);
  while (appStepUpReturnTickets.size > 500) appStepUpReturnTickets.delete(appStepUpReturnTickets.keys().next().value);
}

/** Normalise Korean and international numbers to E.164. */
export function normalizePhone(/** @type {string} */ input) {
  let n = String(input || '').replace(/[\s().-]/g, '');
  if (/^10\d{7,8}$/.test(n)) n = `+82${n}`;
  if (/^01[016789]\d{7,8}$/.test(n)) n = `+82${n.slice(1)}`;
  if (/^82\d+$/.test(n)) n = `+${n}`;
  if (!/^\+[1-9]\d{7,14}$/.test(n)) throw badRequest('휴대전화 번호를 확인해 주세요. 예: 010-1234-5678');
  return n;
}

const regenerate = (/** @type {import('express').Request} */ req) =>
  new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve(undefined))));

const deviceLabel = (/** @type {string} */ ua) => {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Windows/i.test(ua) ? 'Windows' : /Mac OS X|Macintosh/i.test(ua) ? 'Mac' : /Android/i.test(ua) ? 'Android' : /Linux/i.test(ua) ? 'Linux' : '기기';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '브라우저';
  return `${os} · ${br}`;
};

/** A computer signed in by QR (a shared one, say) logs itself out after this long without use. */
export const QR_IDLE_MS = 30 * 60 * 1000;

export async function signIn(/** @type {import('express').Request} */ req, /** @type {string} */ userId, verified = false, via = 'passkey') {
  const ua = String(req.get('user-agent') || '');
  await regenerate(req);
  req.session.userId = userId;
  req.session.device = deviceLabel(ua);
  req.session.loginAt = Date.now();
  req.session.via = via;
  if (via === 'qr') req.session.qrUntil = Date.now() + QR_IDLE_MS;
  if (verified) { req.session.verifiedAt = req.session.freshAt = Date.now(); req.session.freshVia = 'passkey'; req.session.faceFails = 0; }
  req.session.csrfToken = randomToken();
  return req.session.csrfToken;
}

const passkeyRows = (/** @type {string} */ userId) =>
  many('SELECT id, name, credential_id, device_type, backed_up, created_at, last_used_at, transports_json FROM passkeys WHERE user_id=$1 ORDER BY created_at', [userId]);

/** 학생 앱 by its secret address: this device is signed in as that student. */
router.post('/student-link', async (req, res) => {
  const token = String(req.body?.token ?? '');
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) throw notFound('링크를 찾을 수 없어요.');
  const row = await one('SELECT user_id FROM student_links WHERE token=$1', [token]);
  if (!row) throw notFound('링크를 찾을 수 없어요.');
  res.json({ csrfToken: await signIn(req, row.user_id, false, 'link') });
});
router.get('/student-link/:token/manifest.webmanifest', async (req, res) => {
  const token = String(req.params.token);
  const row = /^[A-Za-z0-9_-]{20,80}$/.test(token) ? await one('SELECT 1 FROM student_links WHERE token=$1', [token]) : null;
  if (!row) throw notFound('링크를 찾을 수 없어요.');
  res.setHeader('Content-Type', 'application/manifest+json');
  res.json({
    ...(req.query.kiosk
      ? { name: 'CheckIn 키오스크', short_name: '키오스크', start_url: `/k/${token}`, id: `/k/${token}` }
      : { name: 'CheckIn 학생', short_name: '학생', start_url: `/s/${token}`, id: `/s/${token}` }),
    scope: '/', display: 'standalone', background_color: '#F8FAFF', theme_color: '#E8EEFF', lang: 'ko',
    icons: req.query.kiosk
      ? [{ src: '/icon-kiosk-192.png?v=2', sizes: '192x192', type: 'image/png' }, { src: '/icon-kiosk-512.png?v=2', sizes: '512x512', type: 'image/png' }]
      : [{ src: '/icon-student-192.png?v=2', sizes: '192x192', type: 'image/png' }, { src: '/icon-student-512.png?v=2', sizes: '512x512', type: 'image/png' }],
  });
});

router.get('/app-exchange', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
  pruneAppAuthTickets();
  const entry = appAuthTickets.get(ticket);
  if (!ticket || !entry || entry.expiresAt <= Date.now()) {
    return res.status(401).send('앱 로그인이 만료되었어요. 앱에서 다시 로그인해 주세요.');
  }
  appAuthTickets.delete(ticket);
  await signIn(req, entry.userId, true, 'app');
  // The INFOtype app stays signed in (half a year, renewed whenever it is used); the website still asks each visit.
  req.session.cookie.maxAge = 180 * 24 * 60 * 60 * 1000;
  // Persist the regenerated session before the WKWebView follows the redirect.
  // This makes the Set-Cookie/session-store handoff deterministic on the native app.
  await new Promise((resolve, reject) => {
    req.session.save((error) => error ? reject(error) : resolve(undefined));
  });
  return res.redirect(303, '/');
});

/**
 * The WKWebView cannot reliably invoke WebAuthn itself. It asks for a short-lived,
 * one-use ticket, then the app opens this website in ASWebAuthenticationSession.
 * That browser session performs the passkey assertion and returns a second ticket
 * to the existing WKWebView session. No browser cookie is shared between the two.
 */
router.post('/native-step-up/options', authLimiter, async (req, res) => {
  const { ticket } = parse(z.object({ ticket: z.string().min(20).max(200) }), req.body);
  pruneAppAuthTickets();
  const entry = appStepUpTickets.get(ticket);
  if (!entry || entry.expiresAt <= Date.now()) throw unauthorized('앱 인증 요청이 만료되었어요. 앱에서 다시 시도해 주세요.');
  const mine = await passkeyRows(entry.userId);
  if (!mine.length) throw unauthorized('이 계정에 등록된 패스키가 없어요.');
  const options = await generateAuthenticationOptions({
    rpID: config.rpId,
    userVerification: 'required',
    allowCredentials: mine.map((p) => ({ id: p.credential_id, transports: Array.isArray(p.transports_json) ? p.transports_json : [] })),
    timeout: 60_000,
  });
  entry.challenge = options.challenge;
  entry.challengeExpiresAt = Date.now() + 90_000;
  res.setHeader('Cache-Control', 'no-store');
  res.json(options);
});

router.post('/native-step-up/verify', authLimiter, async (req, res) => {
  const { ticket, response } = parse(z.object({
    ticket: z.string().min(20).max(200),
    response: z.object({ id: z.string().min(1) }).passthrough(),
  }), req.body);
  pruneAppAuthTickets();
  const entry = appStepUpTickets.get(ticket);
  if (!entry || !entry.challenge || !entry.challengeExpiresAt || entry.challengeExpiresAt <= Date.now()) {
    appStepUpTickets.delete(ticket);
    throw unauthorized('인증 요청이 만료되었어요. 다시 시도해 주세요.');
  }
  // Consume the challenge before verification so the same assertion cannot be replayed.
  appStepUpTickets.delete(ticket);
  const passkey = await one('SELECT * FROM passkeys WHERE user_id=$1 AND credential_id=$2', [entry.userId, response.id]);
  if (!passkey) throw unauthorized('이 계정에 등록된 패스키가 아니에요.');
  let result;
  try {
    result = await verifyAuthenticationResponse({
      response: /** @type {import('@simplewebauthn/server').AuthenticationResponseJSON} */ (/** @type {unknown} */ (response)),
      expectedChallenge: entry.challenge,
      expectedOrigin: config.baseUrl,
      expectedRPID: config.rpId,
      requireUserVerification: true,
      credential: {
        id: passkey.credential_id,
        publicKey: Buffer.from(passkey.public_key, 'base64url'),
        counter: Number(passkey.counter),
        transports: Array.isArray(passkey.transports_json) ? passkey.transports_json : [],
      },
    });
  } catch {
    throw unauthorized('사이트에서 패스키를 확인하지 못했어요. 다시 시도해 주세요.');
  }
  if (!result.verified) throw unauthorized('패스키 인증에 실패했어요.');
  await exec('UPDATE passkeys SET counter=$1, last_used_at=now() WHERE id=$2', [result.authenticationInfo.newCounter, passkey.id]);
  const returnTicket = randomToken();
  appStepUpReturnTickets.set(returnTicket, { userId: entry.userId, expiresAt: Date.now() + 90_000 });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ returnTicket });
});

router.get('/csrf', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ csrfToken: ensureCsrf(req) });
});

router.get('/status', async (req, res) => {
  const users = Number((await one('SELECT count(*)::int AS c FROM users'))?.c || 0);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    authenticated: Boolean(req.session.userId),
    registrationOpen: users === 0 || config.allowAdditionalUsers,
    firstRegistration: users === 0,
    setupSecretConfigured: Boolean(config.initialRegistrationSecret),
    rpId: config.rpId,
    secureOrigin: config.baseUrl.startsWith('https://') || config.baseUrl.startsWith('http://localhost'),
    csrfToken: ensureCsrf(req),
  });
});

const registerSchema = z.object({
  name: zText(40).min(1, '이름을 입력해 주세요.'),
  phone: z.string().min(1, '휴대전화 번호를 입력해 주세요.'),
  dob: zDate,
  setupSecret: z.string().optional().default(''),
  agreeTerms: z.literal(true, { errorMap: () => ({ message: '개인정보 처리에 동의해 주세요.' }) }),
  noticeConsent: z.boolean().default(false),
});

router.post('/register', authLimiter, async (req, res) => {
  const body = parse(registerSchema, req.body);
  const totalUsers = Number((await one('SELECT count(*)::int AS c FROM users'))?.c || 0);
  if (totalUsers === 0) {
    if (!config.initialRegistrationSecret) throw unavailable('서버에 INITIAL_REGISTRATION_SECRET이 설정되지 않았어요.');
    if (!body.setupSecret) throw badRequest('최초 계정 등록 보안키를 입력해 주세요.');
    if (!safeEqual(body.setupSecret, config.initialRegistrationSecret)) throw new HttpError(401, '등록 보안키가 올바르지 않아요.');
  } else if (!config.allowAdditionalUsers) {
    throw forbidden('현재 회원가입이 닫혀 있어요. 관리자에게 회원가입 활성화를 요청해 주세요.');
  }
  if (body.dob > new Date().toISOString().slice(0, 10)) throw badRequest('생년월일을 확인해 주세요.');
  const phone = normalizePhone(body.phone);
  const hash = phoneHash(phone);
  const dobDigest = dobHash(body.dob);

  let user = await one('SELECT * FROM users WHERE phone_hash=$1', [hash]);
  if (user) {
    const keys = Number((await one('SELECT count(*)::int AS c FROM passkeys WHERE user_id=$1', [user.id]))?.c || 0);
    if (keys > 0) throw conflict('이미 패스키가 등록된 계정이에요. 패스키로 로그인해 주세요.');
    if (user.dob_hash && user.dob_hash !== dobDigest) throw new HttpError(401, '휴대전화 번호 또는 생년월일을 확인해 주세요.');
    await exec('UPDATE users SET dob_hash=$1, display_name=$2, notice_consent=$3, consent_at=now() WHERE id=$4', [dobDigest, body.name, body.noticeConsent, user.id]);
    invalidateUserCache(user.id);
  } else {
    const total = Number((await one('SELECT count(*)::int AS c FROM users'))?.c || 0);
    if (total > 0 && !config.allowAdditionalUsers) throw forbidden('이미 계정이 만들어졌어요. 등록된 패스키로 로그인해 주세요.');
    const id = uuid();
    await exec(
      `INSERT INTO users(id, phone_hash, phone_enc, dob_hash, display_name, notice_consent, consent_at, settings_json, calendar_token, created_at)
       VALUES($1,$2,$3,$4,$5,$6,now(),'{}',$7,now())`,
      [id, hash, encryptText(phone), dobDigest, body.name, body.noticeConsent, randomToken()],
    );
    user = await getUser(id);
  }
  const csrfToken = await signIn(req, /** @type {any} */ (user).id, true);
  res.status(201).json({ ok: true, passkeyRequired: true, csrfToken });
});

// Passkey sign-in ---------------------------------------------------------------
router.post('/passkey/options', authLimiter, async (req, res) => {
  const options = await generateAuthenticationOptions({ rpID: config.rpId, userVerification: 'required', allowCredentials: [], timeout: 60_000 });
  req.session.webauthn = { challenge: options.challenge, mode: 'authentication' };
  res.json(options);
});

router.post('/passkey/verify', authLimiter, async (req, res) => {
  const response = req.body?.response;
  const pending = req.session.webauthn;
  if (!pending || pending.mode !== 'authentication' || !response?.id) throw badRequest('인증 요청이 만료되었어요. 다시 시도해 주세요.');
  delete req.session.webauthn;
  const passkey = await one('SELECT * FROM passkeys WHERE credential_id=$1', [response.id]);
  if (!passkey) throw unauthorized('이 기기의 패스키가 CheckIn에 등록되어 있지 않아요.');
  let result;
  try {
    result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: config.baseUrl,
      expectedRPID: config.rpId,
      requireUserVerification: true,
      credential: {
        id: passkey.credential_id,
        publicKey: Buffer.from(passkey.public_key, 'base64url'),
        counter: Number(passkey.counter),
        transports: Array.isArray(passkey.transports_json) ? passkey.transports_json : [],
      },
    });
  } catch (error) {
    // Keep the browser message generic, but record the WebAuthn verifier's real
    // failure reason in Worker observability so origin/RP/challenge failures are diagnosable.
    console.error('[INFOtype WebAuthn sign-in verification failed]', {
      name: error instanceof Error ? error.name : 'UnknownError',
      message: error instanceof Error ? error.message : String(error),
      origin: req.get('origin') || null,
      host: req.get('host') || null,
      expectedOrigin: config.baseUrl,
      expectedRPID: config.rpId,
    });
    throw unauthorized('패스키 확인 요청을 검증하지 못했어요. 다시 시도해 주세요.');
  }
  if (!result.verified) throw unauthorized('패스키 인증에 실패했어요.');
  await exec('UPDATE passkeys SET counter=$1, last_used_at=now() WHERE id=$2', [result.authenticationInfo.newCounter, passkey.id]);
  const user = await getUser(passkey.user_id);
  const csrfToken = await signIn(req, passkey.user_id, true);
  setFaceDevice(res, passkey.user_id);
  // Name and photo for the welcome card, shown before the rest of the site has loaded.
  res.json({ ok: true, csrfToken, name: user?.display_name || '', avatar: user?.avatar_data || null });
});

/* Face login: a device that has signed in with the passkey keeps a signed mark (httpOnly) for 60 days; on that
   device the registered, live face then signs in too (the device and the face together). */
const FACE_DEVICE = 'infotype.fd', FACE_DEVICE_MS = 60 * 24 * 3600_000;
const faceSig = (/** @type {string} */ body) => crypto.createHmac('sha256', config.sessionSecret).update(`face-device:${body}`).digest('base64url');
function setFaceDevice(/** @type {import('express').Response} */ res, /** @type {string} */ userId) {
  const body = `${userId}.${Date.now() + FACE_DEVICE_MS}.${randomToken().slice(0, 16)}`;
  res.cookie(FACE_DEVICE, `${body}.${faceSig(body)}`, { httpOnly: true, sameSite: 'strict', secure: config.isProd, maxAge: FACE_DEVICE_MS, path: '/api/auth' });
}
function faceDevice(/** @type {import('express').Request} */ req) {
  const raw = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${FACE_DEVICE}=`))?.slice(FACE_DEVICE.length + 1);
  if (!raw) return null;
  const v = decodeURIComponent(raw); const cut = v.lastIndexOf('.');
  const body = v.slice(0, cut), sig = v.slice(cut + 1);
  if (!body || !safeEqual(sig, faceSig(body))) return null;
  const [userId, exp] = body.split('.');
  if (!userId || !(Number(exp) > Date.now())) return null;
  return { userId };
}
/** Wrong faces on a device: three in a row and face sign-in rests for 15 minutes. */
const faceLoginFails = new Map();
const FACE_REST_MS = 15 * 60_000;
const faceResting = (/** @type {string} */ id) => { const f = faceLoginFails.get(id); if (!f) return false; if (Date.now() - f.at > FACE_REST_MS) { faceLoginFails.delete(id); return false; } return f.n >= FACE_TRIES; };
const faceMissed = (/** @type {string} */ id) => { const f = faceLoginFails.get(id); faceLoginFails.set(id, { n: (f && Date.now() - f.at < FACE_REST_MS ? f.n : 0) + 1, at: Date.now() }); };
/**
 * 얼굴로 로그인 works on a device that is already known: one signed in with the passkey before (its cookie), or the
 * kiosk iPad (its kiosk address, kept on it). A device with no passcode cannot keep a passkey, so the face is its sign-in.
 */
async function faceDeviceOf(/** @type {import('express').Request} */ req) {
  const d = faceDevice(req);
  if (d) return d;
  const t = req.get('x-kiosk-token');
  if (!t || !/^[A-Za-z0-9_-]{20,80}$/.test(t)) return null;
  const { kioskHash } = await import('./kiosk.js');
  const row = await one('SELECT user_id FROM kiosk_devices WHERE token_hash=$1', [kioskHash(t)]);
  return row ? { userId: String(row.user_id) } : null;
}
/** The faces to sign in with: the registered one and the kiosk's. */
async function signInFaces(/** @type {string} */ userId) {
  const mine = await myFace(userId);
  const k = await one('SELECT descriptors FROM face_profiles WHERE user_id=$1', [userId]).catch(() => null);
  const kiosk = Array.isArray(k?.descriptors) ? /** @type {number[][]} */ (k.descriptors).filter((d) => Array.isArray(d) && d.length === 128) : [];
  return [...mine, ...kiosk];
}
/** Signing in by face: the two clearest looks close to the kept faces, and live (each look a little different). */
function faceSignInMatch(/** @type {number[][]} */ kept, /** @type {number[][]} */ samples) {
  const nearest = samples.map((s) => Math.min(...kept.map((m) => faceDistance(s, m))));
  const live = samples.every((s, i) => samples.every((t, j) => i === j || faceDistance(s, t) > 0.003)) && nearest.every((d) => d > 1e-4);
  const best = [...nearest].sort((a, b) => a - b).slice(0, 2);
  const mean = best.reduce((a, d) => a + d, 0) / best.length;
  return { ok: live && best.every((d) => d < 0.46) && mean < 0.43, nearest };
}
/** Face sign-in on a new device: phone identifies the account; live face samples prove it. */
router.post('/face-login-anywhere', authLimiter, async (req, res) => {
  const body = parse(z.object({ phone: z.string().trim().min(8).max(24), samples: zFace }), req.body);
  let user;
  try {
    user = await one('SELECT id, display_name, avatar_data FROM users WHERE phone_hash=$1', [phoneHash(normalizePhone(body.phone))]);
  } catch { user = null; }
  if (!user || faceResting(String(user.id))) throw unauthorized('휴대전화 번호 또는 얼굴을 확인해 주세요. 잠시 후 다시 시도할 수 있어요.');
  const kept = await signInFaces(String(user.id));
  if (!kept.length) throw unauthorized('휴대전화 번호 또는 얼굴을 확인해 주세요.');
  const match = faceSignInMatch(kept, body.samples);
  if (!match.ok) {
    faceMissed(String(user.id));
    throw unauthorized('휴대전화 번호 또는 얼굴을 확인해 주세요.');
  }
  faceLoginFails.delete(String(user.id));
  const csrfToken = await signIn(req, String(user.id), true, 'face');
  req.session.freshVia = 'face';
  setFaceDevice(res, String(user.id));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, csrfToken, name: user.display_name || '', avatar: user.avatar_data || null });
});

router.get('/face-login', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const d = await faceDeviceOf(req);
  if (!d || faceResting(d.userId)) return res.json({ available: false });
  res.json({ available: (await signInFaces(d.userId)).length > 0 });
});
router.post('/face-login', authLimiter, async (req, res) => {
  const d = await faceDeviceOf(req);
  if (!d) throw unauthorized('이 기기에서는 얼굴로 로그인할 수 없어요.');
  if (faceResting(d.userId)) throw unauthorized('15분 뒤에 다시 해 주세요.');
  const kept = await signInFaces(d.userId);
  if (!kept.length) throw unauthorized('등록된 얼굴이 없어요.');
  const samples = parse(z.object({ samples: zFace }), req.body).samples;
  const m = faceSignInMatch(kept, samples);
  if (!m.ok) { faceMissed(d.userId); throw unauthorized('등록된 얼굴과 달라요.'); }
  faceLoginFails.delete(d.userId);
  const user = await getUser(d.userId);
  if (!user) throw unauthorized('계정을 찾지 못했어요.');
  const csrfToken = await signIn(req, d.userId, true, 'face');
  req.session.freshVia = 'face';
  setFaceDevice(res, d.userId);
  res.json({ ok: true, csrfToken, name: user.display_name || '', avatar: user.avatar_data || null });
});

router.post('/logout', (req, res, next) => {
  const sent = req.get('x-csrf-token');
  if (req.session.userId && (!sent || sent !== req.session.csrfToken)) return next(new HttpError(403, '보안 토큰이 만료되었어요.'));
  req.session.destroy(() => {
    res.clearCookie('infotype.sid');
    res.json({ ok: true });
  });
});

if (config.isTest) {
  // Test-only sign-in. Never mounted outside NODE_ENV=test.
  router.post('/test-login', async (req, res) => {
    let id = req.body?.userId;
    if (!id) {
      id = uuid();
      await exec(`INSERT INTO users(id, phone_hash, phone_enc, display_name, settings_json, calendar_token) VALUES($1,$2,$3,$4,'{}',$5)`, [
        id, `test-${id}`, encryptText('+821000000000'), '테스트', randomToken(),
      ]);
    }
    res.json({ csrfToken: await signIn(req, id), userId: id });
  });
}

export default router;

// Signed-in passkey management (mounted behind requireAuth + CSRF) ---------------
export const passkeyAccountRoutes = Router();
passkeyAccountRoutes.use(qrAccount);

passkeyAccountRoutes.post('/auth/native-step-up-ticket', async (req, res) => {
  if (!req.session.userId) throw unauthorized();
  pruneAppAuthTickets();
  const ticket = randomToken();
  appStepUpTickets.set(ticket, { userId: req.session.userId, expiresAt: Date.now() + 120_000 });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ticket, expiresIn: 120 });
});

passkeyAccountRoutes.post('/auth/native-step-up-exchange', async (req, res) => {
  const { ticket } = parse(z.object({ ticket: z.string().min(20).max(200) }), req.body);
  pruneAppAuthTickets();
  const entry = appStepUpReturnTickets.get(ticket);
  if (!entry || entry.expiresAt <= Date.now() || entry.userId !== req.session.userId) {
    appStepUpReturnTickets.delete(ticket);
    throw unauthorized('사이트 인증 결과가 만료되었어요. 다시 확인해 주세요.');
  }
  appStepUpReturnTickets.delete(ticket);
  // This is the only point that renews the app's 10-minute passkey window.
  req.session.verifiedAt = Date.now();
  req.session.freshAt = Date.now();
  await new Promise((resolve, reject) => req.session.save((error) => error ? reject(error) : resolve(undefined)));
  res.json({ ok: true, verifiedAt: req.session.verifiedAt, windowMs: 10 * 60 * 1000 });
});

passkeyAccountRoutes.post('/auth/app-ticket', async (req, res) => {
  if (!req.session.userId) throw unauthorized();
  pruneAppAuthTickets();
  const ticket = randomToken();
  appAuthTickets.set(ticket, { userId: req.session.userId, expiresAt: Date.now() + 60_000 });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ticket, expiresIn: 60 });
});

// Top-level HTTP redirect is more reliable than assigning a custom URL from async JavaScript
// inside ASWebAuthenticationSession. The system session intercepts the registered scheme.
passkeyAccountRoutes.get('/auth/app-ticket-redirect', async (req, res) => {
  if (!req.session.userId) throw unauthorized();
  pruneAppAuthTickets();
  const ticket = randomToken();
  appAuthTickets.set(ticket, { userId: req.session.userId, expiresAt: Date.now() + 60_000 });
  res.setHeader('Cache-Control', 'no-store');
  return res.redirect(302, `infotype://auth?ticket=${encodeURIComponent(ticket)}`);
});

passkeyAccountRoutes.post('/auth/passkey/register/options', async (req, res) => {
  const user = await getUser(req.session.userId);
  if (!user) throw unauthorized();
  const existing = await passkeyRows(user.id);
  // Re-creating: the keychain replaces its entry for this account (with the account's name), so nothing is excluded.
  const replace = req.body?.replace === true;
  const options = await generateRegistrationOptions({
    rpName: config.rpName,
    rpID: config.rpId,
    userID: new TextEncoder().encode(user.id),
    userName: user.display_name || `infotype-${user.id.slice(0, 8)}`,
    userDisplayName: user.display_name || 'INFOtype 계정',
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    excludeCredentials: replace ? [] : existing.map((p) => ({ id: p.credential_id, transports: Array.isArray(p.transports_json) ? p.transports_json : [] })),
    timeout: 60_000,
    supportedAlgorithmIDs: [-7, -257],
  });
  req.session.webauthn = { challenge: options.challenge, mode: 'registration', replace };
  res.json(options);
});

passkeyAccountRoutes.post('/auth/passkey/register/verify', async (req, res) => {
  const pending = req.session.webauthn;
  if (!pending || pending.mode !== 'registration') throw badRequest('패스키 등록 요청이 만료되었어요. 다시 시도해 주세요.');
  delete req.session.webauthn;
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: req.body?.response,
      expectedChallenge: pending.challenge,
      expectedOrigin: config.baseUrl,
      expectedRPID: config.rpId,
      requireUserVerification: true,
    });
  } catch {
    throw badRequest('패스키 등록을 확인하지 못했어요. 다시 시도해 주세요.');
  }
  if (!verification.verified || !verification.registrationInfo) throw badRequest('패스키 등록을 확인하지 못했어요.');
  const info = verification.registrationInfo;
  const name = z.string().trim().max(40).catch('').parse(req.body?.name) || (await getUser(req.session.userId))?.display_name || guessDeviceName(req.get('user-agent'));
  await exec(
    `INSERT INTO passkeys(id, user_id, name, credential_id, public_key, counter, transports_json, device_type, backed_up, created_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`,
    [uuid(), req.session.userId, name, info.credential.id, Buffer.from(info.credential.publicKey).toString('base64url'), Number(info.credential.counter || 0),
      JSON.stringify(info.credential.transports || []), info.credentialDeviceType || null, Boolean(info.credentialBackedUp)],
  );
  // The old keychain entry was overwritten by the new one: forget the other passkeys so only the new one is used.
  if (pending.replace) await exec('DELETE FROM passkeys WHERE user_id=$1 AND credential_id<>$2', [req.session.userId, info.credential.id]);
  req.session.verifiedAt = req.session.freshAt = Date.now(); req.session.freshVia = 'passkey'; req.session.faceFails = 0;
  res.status(201).json({ ok: true, passkeys: await passkeyRows(req.session.userId) });
});

/** Distance between two face descriptors (lower is more alike; the same person is usually under 0.4). */
const faceDistance = (/** @type {number[]} */ a, /** @type {number[]} */ b) => Math.sqrt(a.reduce((n, v, i) => n + (v - (b[i] ?? 0)) ** 2, 0));
const FACE_MATCH = 0.42, FACE_MEAN = 0.38, FACE_TRIES = 3, FACE_LOGIN_MS = 6 * 3600_000;
const zFace = z.array(z.array(z.number().min(-2).max(2)).length(128)).min(2).max(12);
const zFaceEnroll = z.array(z.array(z.number().min(-2).max(2)).length(128)).min(4).max(40);
/** The registered face, kept encrypted at rest (older plain rows still read). */
/** The stored face, kept in memory for a while (reading and unlocking up to a thousand looks every check was slow). */
const faceCache = new Map();
async function myFace(/** @type {string} */ userId) {
  const hit = faceCache.get(userId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return /** @type {number[][]} */ (hit.v);
  const v = await readFace(userId);
  faceCache.set(userId, { at: Date.now(), v });
  if (faceCache.size > 500) faceCache.delete(faceCache.keys().next().value);
  return v;
}
async function readFace(/** @type {string} */ userId) {
  const row = await one('SELECT face_descriptor FROM users WHERE id=$1', [userId]);
  const v = row?.face_descriptor;
  if (Array.isArray(v)) return /** @type {number[][]} */ (v);
  if (v && typeof v === 'object' && typeof v.enc === 'string') { try { return /** @type {number[][]} */ (JSON.parse(decryptText(v.enc))); } catch { return []; } }
  return [];
}

passkeyAccountRoutes.get('/auth/face', async (req, res) => {
  const mine = await myFace(req.session.userId);
  res.json({ enrolled: mine.length > 0, looks: mine.length });
});
/** Register my face (numbers only, encrypted). Registering takes the keychain itself. */
passkeyAccountRoutes.put('/auth/face', async (req, res) => {
  await requireFreshPasskey(req, true);
  const b = parse(z.object({ samples: zFaceEnroll, fresh: z.boolean().default(false) }), req.body);
  // Each registration adds to the ones before (more angles and lights, better matching), unless starting over.
  const before = b.fresh ? [] : await myFace(req.session.userId);
  if (before.length) {
    // the new looks must be the same person as the registered face
    const near = b.samples.map((s) => Math.min(...before.map((m) => faceDistance(s, m))));
    if (near.reduce((a, d) => a + d, 0) / near.length > 0.5) throw badRequest('등록된 얼굴과 너무 달라요. 처음부터 다시 등록해 주세요.');
  }
  const all = [...before, ...b.samples].slice(-FACE_KEEP);
  await exec('UPDATE users SET face_descriptor=$2::jsonb WHERE id=$1', [req.session.userId, JSON.stringify({ enc: encryptText(JSON.stringify(all)) })]);
  invalidateUserCache(req.session.userId);
  faceCache.set(req.session.userId, { at: Date.now(), v: all });
  req.session.faceFails = 0;
  res.json({ ok: true, enrolled: true, looks: all.length });
});
passkeyAccountRoutes.delete('/auth/face', async (req, res) => {
  await requireFreshPasskey(req, true);
  clearTimeout(learnWrites.get(req.session.userId)); learnWrites.delete(req.session.userId);
  await exec('UPDATE users SET face_descriptor=NULL WHERE id=$1', [req.session.userId]);
  invalidateUserCache(req.session.userId);
  faceCache.delete(req.session.userId);
  res.json({ ok: true, enrolled: false });
});

/**
 * After signing in with the passkey on this visit (within 6 hours), a later check before saving can be my registered
 * face instead of the keychain: every look must be close to it, the looks must be live (slightly different from each
 * other, never a copy of the stored ones), and three misses turn the face check off until the keychain is used.
 * A computer signed in by QR keeps asking the phone; approving another device's sign-in always takes the keychain.
 */
/** How close the looks are to the registered face, and whether that passes (live looks only). */
/** Looks kept for one face (registered rounds add up; checks that pass add a few more, the oldest learnt ones go first). */
const FACE_KEEP = 1000;
function faceMatch(/** @type {number[][]} */ mine, /** @type {number[][]} */ samples) {
  const nearest = samples.map((s) => Math.min(...mine.map((m) => faceDistance(s, m))));
  const live = samples.every((s, i) => samples.every((t, j) => i === j || faceDistance(s, t) > 0.003)) && nearest.every((d) => d > 1e-4);
  // The face need not be straight in the middle: the two clearest looks of the burst decide.
  const best = [...nearest].sort((a, b) => a - b).slice(0, 2);
  const mean = best.reduce((a, d) => a + d, 0) / best.length;
  return { ok: live && best.every((d) => d < FACE_MATCH) && mean < FACE_MEAN, live, mean, nearest };
}
/** Like Face ID, a check that clearly passes teaches the stored face a little (new angles, light, hair). */
const learnWrites = new Map();
async function learnFace(/** @type {string} */ userId, /** @type {number[][]} */ mine, /** @type {number[][]} */ looks, /** @type {number[]} */ nearest) {
  // Workers do not retain a 30-second in-memory timer between requests.
  // Merge into the latest database value immediately under a shared lock so two
  // devices cannot overwrite one another's newly learned face samples.
  if (config.isWorker) {
    await withAdvisoryLock(`face-learn:${userId}`, async () => {
      const current = await readFace(userId);
      if (!current.length) return;
      const distances = looks.map((sample) => Math.min(...current.map((stored) => faceDistance(sample, stored))));
      const additions = looks.filter((_, i) => distances[i] < FACE_MEAN && distances[i] > 0.04).slice(0, 4);
      if (!additions.length) return;
      const merged = current.length + additions.length > FACE_KEEP
        ? [...current.slice(0, 400), ...current.slice(400 + current.length + additions.length - FACE_KEEP), ...additions]
        : [...current, ...additions];
      await exec('UPDATE users SET face_descriptor=$2::jsonb WHERE id=$1 AND face_descriptor IS NOT NULL', [userId, JSON.stringify({ enc: encryptText(JSON.stringify(merged)) })]);
      invalidateUserCache(userId);
      faceCache.set(userId, { at: Date.now(), v: merged });
    });
    return;
  }

  // only looks clearly me, and new enough to teach something (not near copies of stored ones)
  const add = looks.filter((_, i) => nearest[i] < FACE_MEAN && nearest[i] > 0.04).slice(0, 4);
  if (!add.length) return;
  // the first registration stays; newer learnt looks replace the oldest learnt ones
  const all = mine.length + add.length > FACE_KEEP ? [...mine.slice(0, 400), ...mine.slice(400 + mine.length + add.length - FACE_KEEP), ...add] : [...mine, ...add];
  faceCache.set(userId, { at: Date.now(), v: all });
  // saved now and then, not on every check (the answer never waits for it)
  if (learnWrites.has(userId)) return;
  learnWrites.set(userId, setTimeout(() => {
    learnWrites.delete(userId);
    const v = faceCache.get(userId)?.v;
    if (v) void exec('UPDATE users SET face_descriptor=$2::jsonb WHERE id=$1 AND face_descriptor IS NOT NULL', [userId, JSON.stringify({ enc: encryptText(JSON.stringify(v)) })]).then(() => invalidateUserCache(userId)).catch(() => undefined);
  }, 30_000));
  learnWrites.get(userId)?.unref?.();
}
/** Face checks run often during a sitting: their own limit, apart from sign-in. */
const faceLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: config.isTest ? 1000 : 150, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: '확인이 너무 잦아요. 잠시 후 다시 시도해 주세요.' } });
/** 본인 확인: how well my face matches now. With `renew`, a match (right after the passkey sign-in of this visit) also keeps the save check fresh. */
passkeyAccountRoutes.post('/auth/face-test', faceLimiter, async (req, res) => {
  const mine = await myFace(req.session.userId);
  if (!mine.length) throw new HttpError(400, '얼굴을 먼저 등록해 주세요.', { code: 'FACE_NOT_ENROLLED' });
  const samples = parse(z.object({ samples: zFace }), req.body).samples;
  const m = faceMatch(mine, samples);
  // similarity in plain terms: 100 at the same face, 0 at the pass line doubled
  const score = Math.max(0, Math.min(100, Math.round((1 - m.mean / (FACE_MATCH * 2)) * 100)));
  const fresh = (req.session.via === 'passkey' || req.session.via === 'face') && req.session.loginAt && Date.now() - Number(req.session.loginAt) < FACE_LOGIN_MS && (req.session.faceFails ?? 0) < FACE_TRIES;
  if (m.ok && req.body?.renew === true && fresh) { req.session.verifiedAt = req.session.freshAt = Date.now(); req.session.freshVia = 'face'; }
  if (m.ok) void trackRequestTask(learnFace(req.session.userId, mine, samples, m.nearest)).catch(() => undefined);
  res.json({ match: m.ok, live: m.live, score });
});
/**
 * The face sent along with a save itself (header X-Face): the same check as face-renew, without a separate trip.
 * True when it is me, right after this visit's sign-in; a wrong face counts towards the keychain fallback.
 */
export async function faceProof(/** @type {import('express').Request} */ req) {
  const raw = req.headers['x-face'];
  if (typeof raw !== 'string' || raw.length > 20000) return false;
  const fresh = (req.session.via === 'passkey' || req.session.via === 'face') && req.session.loginAt && Date.now() - Number(req.session.loginAt) < FACE_LOGIN_MS;
  if (!fresh || (req.session.faceFails ?? 0) >= FACE_TRIES) return false;
  let samples;
  try { samples = zFace.parse(JSON.parse(raw)); } catch { return false; }
  const mine = await myFace(req.session.userId);
  if (!mine.length) return false;
  const fm = faceMatch(mine, samples);
  if (!fm.ok) { req.session.faceFails = (req.session.faceFails ?? 0) + 1; return false; }
  req.session.faceFails = 0;
  req.session.verifiedAt = Date.now(); req.session.freshVia = 'face';
  void trackRequestTask(learnFace(req.session.userId, mine, samples, fm.nearest)).catch(() => undefined);
  return true;
}

passkeyAccountRoutes.post('/auth/face-renew', faceLimiter, async (req, res) => {
  // signed in by face (a device without a passkey): the face is its check for saving, at any time
  const byFace = req.session.via === 'face';
  const fresh = byFace || (req.session.via === 'passkey' && req.session.loginAt && Date.now() - Number(req.session.loginAt) < FACE_LOGIN_MS);
  if (byFace && faceResting(req.session.userId)) throw new HttpError(401, '15분 뒤에 다시 해 주세요.', { code: 'FACE_MISMATCH' });
  if (!fresh || (!byFace && (req.session.faceFails ?? 0) >= FACE_TRIES)) throw new HttpError(401, '키체인 확인이 필요해요.', { code: 'KEYCHAIN_REQUIRED' });
  const mine = byFace ? await signInFaces(req.session.userId) : await myFace(req.session.userId);
  if (!mine.length) throw new HttpError(401, '얼굴이 등록되어 있지 않아요.', { code: 'FACE_NOT_ENROLLED' });
  const samples = parse(z.object({ samples: zFace }), req.body).samples;
  const fm = byFace ? { ...faceSignInMatch(mine, samples) } : faceMatch(mine, samples);
  if (!fm.ok) {
    if (byFace) faceMissed(req.session.userId); else req.session.faceFails = (req.session.faceFails ?? 0) + 1;
    throw new HttpError(401, '등록된 얼굴과 달라요.', { code: 'FACE_MISMATCH' });
  }
  if (byFace) faceLoginFails.delete(req.session.userId);
  else void trackRequestTask(learnFace(req.session.userId, mine, samples, fm.nearest)).catch(() => undefined);
  req.session.faceFails = 0;
  req.session.verifiedAt = req.session.freshAt = Date.now();
  req.session.freshVia = 'face';
  res.json({ ok: true });
});

/** Re-check a passkey (Face ID / Touch ID via iCloud Keychain) before changing or saving anything. */
passkeyAccountRoutes.post('/auth/step-up/options', async (req, res) => {
  const mine = await passkeyRows(req.session.userId);
  const options = await generateAuthenticationOptions({
    rpID: config.rpId,
    userVerification: 'required',
    allowCredentials: mine.map((p) => ({ id: p.credential_id, transports: Array.isArray(p.transports_json) ? p.transports_json : [] })),
    timeout: 60_000,
  });
  req.session.webauthn = { challenge: options.challenge, mode: 'authentication' };
  res.json(options);
});

passkeyAccountRoutes.post('/auth/step-up/verify', async (req, res) => {
  const response = req.body?.response;
  const pending = req.session.webauthn;
  if (!pending || pending.mode !== 'authentication' || !response?.id) throw badRequest('인증 요청이 만료되었어요. 다시 시도해 주세요.');
  delete req.session.webauthn;
  const passkey = await one('SELECT * FROM passkeys WHERE credential_id=$1 AND user_id=$2', [response.id, req.session.userId]);
  if (!passkey) throw unauthorized('내 계정에 등록된 패스키가 아니에요.');
  let result;
  try {
    result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: config.baseUrl,
      expectedRPID: config.rpId,
      requireUserVerification: true,
      credential: {
        id: passkey.credential_id,
        publicKey: Buffer.from(passkey.public_key, 'base64url'),
        counter: Number(passkey.counter),
        transports: Array.isArray(passkey.transports_json) ? passkey.transports_json : [],
      },
    });
  } catch {
    throw unauthorized('패스키를 확인하지 못했어요. 다시 시도해 주세요.');
  }
  if (!result.verified) throw unauthorized('패스키 인증에 실패했어요.');
  await exec('UPDATE passkeys SET counter=$1, last_used_at=now() WHERE id=$2', [result.authenticationInfo.newCounter, passkey.id]);
  req.session.verifiedAt = req.session.freshAt = Date.now(); req.session.freshVia = 'passkey'; req.session.faceFails = 0;
  res.json({ ok: true });
});

passkeyAccountRoutes.get('/security/passkeys', async (req, res) => {
  res.json(await passkeyRows(req.session.userId));
});

passkeyAccountRoutes.patch('/security/passkeys/:id', async (req, res) => {
  const { name } = parse(z.object({ name: zText(40) }), req.body);
  const n = await exec('UPDATE passkeys SET name=$1 WHERE id=$2 AND user_id=$3', [name, req.params.id, req.session.userId]);
  if (!n) throw notFound('패스키를 찾을 수 없어요.');
  res.json({ ok: true });
});

passkeyAccountRoutes.delete('/security/passkeys/:id', async (req, res) => {
  const count = Number((await one('SELECT count(*)::int AS c FROM passkeys WHERE user_id=$1', [req.session.userId]))?.c || 0);
  if (count <= 1) throw badRequest('마지막 패스키는 삭제할 수 없어요. 다른 기기에 먼저 추가해 주세요.');
  const n = await exec('DELETE FROM passkeys WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!n) throw notFound('패스키를 찾을 수 없어요.');
  res.json({ ok: true });
});

function guessDeviceName(/** @type {string | undefined} */ ua = '') {
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  return '이 기기';
}

// Signed-in devices ----------------------------------------------------------------------
const sidKey = (/** @type {string} */ sid) => crypto.createHash('sha256').update(sid).digest('hex').slice(0, 16);

passkeyAccountRoutes.get('/security/sessions', async (req, res) => {
  const rows = await many(
    `SELECT sid, sess->>'device' AS device, sess->>'via' AS via, (sess->>'loginAt')::bigint AS login_at, expire
     FROM user_sessions WHERE sess->>'userId'=$1 AND expire > now() ORDER BY expire DESC`,
    [req.session.userId],
  );
  res.json(rows.map((r) => ({ id: sidKey(r.sid), device: r.device || '기기', via: r.via || 'passkey', loginAt: r.login_at ? Number(r.login_at) : null, current: r.sid === req.sessionID })));
});

passkeyAccountRoutes.delete('/security/sessions/:id', async (req, res) => {
  const rows = await many(`SELECT sid FROM user_sessions WHERE sess->>'userId'=$1`, [req.session.userId]);
  const hit = rows.find((r) => sidKey(r.sid) === req.params.id && r.sid !== req.sessionID);
  if (!hit) throw notFound('이미 로그아웃된 기기예요.');
  await exec('DELETE FROM user_sessions WHERE sid=$1', [hit.sid]);
  forgetSessions(hit.sid);
  res.json({ ok: true });
});

passkeyAccountRoutes.delete('/security/sessions', async (req, res) => {
  await exec(`DELETE FROM user_sessions WHERE sess->>'userId'=$1 AND sid<>$2`, [req.session.userId, req.sessionID]);
  forgetSessions();
  res.json({ ok: true });
});
