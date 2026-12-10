// @ts-check
// Environment loading is handled by the Node entrypoint. Worker modules must not perform
// top-level asynchronous imports or filesystem I/O during isolate initialization.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const workerBindings = /** @type {any} */ (globalThis).__INFOtypeWorkerBindings || {};
/** @type {Record<string, string | undefined>} */
const workerEnv = Object.fromEntries(Object.entries(workerBindings).filter(([key, value]) => key !== 'HYPERDRIVE' && key !== '__INFOtypeWorker' && typeof value === 'string'));
// Do not read Hyperdrive.connectionString during module initialization: Cloudflare
// forbids binding I/O while the Worker isolate is in global scope. The pool reads
// the connection string lazily inside each request context.
const env = Object.assign({}, process.env, workerEnv);
const isWorker = workerBindings.__INFOtypeWorker === true || Boolean(workerBindings.HYPERDRIVE) || typeof globalThis.WebSocketPair !== 'undefined';
const hasHyperdrive = Boolean(workerBindings.HYPERDRIVE);
const NODE_ENV = env.NODE_ENV || 'development';
const isProd = NODE_ENV === 'production';
const isTest = NODE_ENV === 'test';
const port = Number(env.PORT || 3000);
const baseUrl = (env.BASE_URL || `http://localhost:${isProd ? port : 5173}`).replace(/\/$/, '');

/**
 * Accept common dashboard mistakes such as `RP_ID="RP_ID example.com"` and
 * fall back to the BASE_URL host unless the configured ID is a registrable parent.
 * @param {string | undefined} raw
 */
export function resolveRpId(raw, base) {
  const derived = new URL(base).hostname.toLowerCase();
  const cleaned = String(raw || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/^RP_ID[\s=:]+/i, '')
    .trim()
    .split(/\s+/)[0]
    .toLowerCase();
  if (cleaned && /^[a-z0-9.-]+$/.test(cleaned) && (derived === cleaned || derived.endsWith(`.${cleaned}`))) return cleaned;
  return derived;
}

function loadEncryptionKey() {
  if (env.TOKEN_ENCRYPTION_KEY) {
    const raw = Buffer.from(env.TOKEN_ENCRYPTION_KEY, 'base64');
    if (raw.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY는 base64로 인코딩한 32바이트 키여야 합니다. (openssl rand -base64 32)');
    return raw;
  }
  if (isProd || isWorker) throw new Error('Cloudflare Worker에는 TOKEN_ENCRYPTION_KEY secret이 필요합니다. 기존 운영 서버와 동일한 base64 32바이트 키를 설정하세요.');
  // Deterministic development-only fallback. Avoid crypto APIs during module initialization.
  if (isTest) return Buffer.from('696e666f747970652d746573742d6b65792d3030303030303030303030303030', 'hex');
  return Buffer.from('696e666f747970652d6c6f63616c2d6465762d30303030303030303030303030', 'hex');
}

function required(name) {
  const value = env[name];
  if (!value) throw new Error(`운영 환경에는 ${name} 설정이 필요합니다.`);
  return value;
}

if (isProd) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new Error('운영 환경에는 32자 이상의 SESSION_SECRET이 필요합니다.');
  if (!baseUrl.startsWith('https://')) throw new Error('운영 환경의 BASE_URL은 https:// 주소여야 합니다.');
  if (!isWorker) required('DATABASE_URL');
}

const supabaseUrl = String(env.SUPABASE_URL || '').replace(/\/$/, '');

export const config = Object.freeze({
  env: NODE_ENV,
  isProd,
  isTest,
  isWorker,
  port,
  baseUrl,
  rpId: resolveRpId(env.RP_ID, baseUrl),
  rpName: 'INFOtype',
  timeZone: 'Asia/Seoul',
  sessionSecret: env.SESSION_SECRET || 'local-development-secret-change-me-before-deploy',
  encryptionKey: loadEncryptionKey(),
  databaseUrl: env.DATABASE_URL || (isWorker ? '' : 'postgres://localhost:5432/infotype'),
  databaseSsl: hasHyperdrive ? false : (env.DATABASE_SSL === 'disable' ? false : (env.DATABASE_SSL === 'require' || isProd || /supabase\.(co|com)/.test(env.DATABASE_URL || ''))),
  // Supabase session pooler caps clients at 15; leave headroom for other services and
  // transient parallel requests instead of letting one API instance exhaust the pool.
  databasePoolMax: isWorker ? 1 : Math.min(10, Math.max(2, Number(env.DATABASE_POOL_MAX || 5))),
  initialRegistrationSecret: env.INITIAL_REGISTRATION_SECRET || '',
  allowAdditionalUsers: env.ALLOW_ADDITIONAL_USERS !== 'false',
  storage: {
    driver: supabaseUrl && env.SUPABASE_SERVICE_ROLE_KEY ? 'supabase' : 'local',
    supabaseUrl,
    supabaseKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
    bucket: env.SUPABASE_STORAGE_BUCKET || 'infotype-files',
    localDir: path.resolve(env.LOCAL_STORAGE_DIR || path.join(ROOT, 'data', 'uploads')),
    maxFileBytes: Number(env.MAX_UPLOAD_MB || 100) * 1024 * 1024,
  },
  google: {
    clientId: (env.GOOGLE_CLIENT_ID || '').trim() || '',
    clientSecret: (env.GOOGLE_CLIENT_SECRET || '').trim() || '',
    driveRedirect: env.GOOGLE_REDIRECT_URI || `${baseUrl}/api/integrations/google/callback`,
    gmailRedirect: env.GMAIL_REDIRECT_URI || `${baseUrl}/api/integrations/gmail/callback`,
  },
  kakao: {
    restKey: (env.KAKAO_REST_API_KEY || '').trim() || '',
    clientSecret: (env.KAKAO_CLIENT_SECRET || '').trim() || '',
    redirect: (env.KAKAO_REDIRECT_URI || '').trim() || `${baseUrl}/api/integrations/kakao/callback`,
  },
  neisApiKey: env.NEIS_API_KEY || '',
  /** 국립중앙도서관 ISBN 서지정보 API key (www.nl.go.kr → Open API → 인증키 신청). Korean books are looked up there first. */
  nlApiKey: env.NL_API_KEY || '',
  webDist: path.join(ROOT, 'web', 'dist'),
  logLevel: env.LOG_LEVEL || (isTest ? 'silent' : 'info'),
});

if (isProd && config.storage.driver !== 'supabase') {
  throw new Error('운영 환경에는 SUPABASE_URL과 SUPABASE_SERVICE_ROLE_KEY(비공개 파일 저장소)가 필요합니다.');
}
