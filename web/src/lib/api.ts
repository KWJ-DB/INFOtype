import { startAuthentication } from '@simplewebauthn/browser';
import { isNativeApp, nativeStepUp } from './native';
/** Thin fetch wrapper: JSON in/out, session cookie, CSRF header, Korean error messages. */

let csrfToken = '';
export const setCsrf = (token: string | undefined) => {
  if (token) csrfToken = token;
};

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** `stepUp: false` never opens the keychain prompt: a background request just fails instead. */
type Options = { method?: string; body?: unknown; signal?: AbortSignal; stepUp?: boolean; face?: string; keepalive?: boolean };

const QR_FLAG = 'infotype.viaQr';
export const qrSession = () => {
  try { return sessionStorage.getItem(QR_FLAG) === '1'; } catch { return false; }
};
export function markQrSession(on: boolean) {
  try { on ? sessionStorage.setItem(QR_FLAG, '1') : sessionStorage.removeItem(QR_FLAG); } catch { /* private mode */ }
}
/** Ask the QR dialog (mounted in the app) to get the phone's confirmation; resolves when it is given. */
function qrStepUp() {
  return new Promise<void>((resolve, reject) => {
    window.dispatchEvent(new CustomEvent('infotype:qr-stepup', { detail: { resolve, reject } }));
  });
}

let stepUp: Promise<void> | null = null;
/**
 * The passkey prompt has to open right on the tap (Safari drops it when the tap is followed by a network wait),
 * so the challenge is fetched ahead of time and kept for a few minutes.
 */
type AuthOptions = Parameters<typeof startAuthentication>[0]['optionsJSON'];
let verifiedAt = 0;
/** The kiosk iPad's own token: while the kiosk screen is open its saves need no passkey. */
const KIOSK_KEY = 'infotype.kiosk-token';
let kioskToken: string | null = null;
export const readKioskToken = () => { try { return localStorage.getItem(KIOSK_KEY); } catch { return null; } };
export const saveKioskToken = (t: string | null) => { try { t ? localStorage.setItem(KIOSK_KEY, t) : localStorage.removeItem(KIOSK_KEY); } catch { /* storage off */ } };
export const setKioskToken = (t: string | null) => { kioskToken = t; };
// the kiosk and 학생 앱 addresses carry their token: every request (the first one too) signs in by it
try {
  const m = /^\/(?:s|k)\/([A-Za-z0-9_-]{20,80})$/.exec(window.location.pathname);
  if (m) kioskToken = m[1];
  else if (window.location.pathname === '/kiosk') kioskToken = localStorage.getItem(KIOSK_KEY);
  else if (window.location.pathname === '/s') kioskToken = localStorage.getItem('infotype.student-token');
} catch { /* storage off */ }
/** The 학생 app's own address token, used the same way (saves without the passkey) on its device. */
export const saveStudentToken = (t: string) => { try { localStorage.setItem('infotype.student-token', t); } catch { /* storage off */ } };
const faceSessionOn = () => { try { return localStorage.getItem('infotype.face-session') === '1'; } catch { return false; } };
let primed: { options: AuthOptions; at: number } | null = null;
let priming: Promise<void> | null = null;
const PRIME_MS = 4 * 60_000;
export function primePasskey() {
  if (faceSessionOn()) return;
  if (isNativeApp || qrSession() || priming) return;
  if (primed && Date.now() - primed.at < PRIME_MS) return;
  priming = api<AuthOptions>('/api/auth/step-up/options', { method: 'POST', body: {}, stepUp: false })
    .then((options) => { primed = { options, at: Date.now() }; })
    .catch(() => { primed = null; })
    .finally(() => { priming = null; });
}
/** Ask for the keychain (passkey) check once, even if several saves ask at the same time. */
export function verifyPasskey(): Promise<void> {
  // signed in by face: the keychain is never opened on this device
  if (faceSessionOn()) return Promise.resolve();
  // taken synchronously, before any await, so the prompt opens inside the tap
  const ready = primed && Date.now() - primed.at < PRIME_MS ? primed.options : null;
  if (ready) primed = null;
  stepUp ??= (async () => {
    // A computer signed in by QR has no passkey of its own: the phone confirms the save the same way.
    if (qrSession()) return qrStepUp();
    // WKWebView does not perform this site's WebAuthn assertion reliably. Send it to
    // the same website in ASWebAuthenticationSession, then exchange a one-use result
    // ticket back into this app's existing cookie-backed session.
    if (isNativeApp) {
      const { ticket } = await api<{ ticket: string }>('/api/auth/native-step-up-ticket', { method: 'POST', body: {} });
      const returnTicket = await nativeStepUp(ticket);
      await api('/api/auth/native-step-up-exchange', { method: 'POST', body: { ticket: returnTicket }, stepUp: false });
      return;
    }
    // a device signed in by face (no passkey on it, like an iPad without a passcode): the face confirms the save
    // Sensitive saves always use the device passkey.
    const options = ready ?? await api<AuthOptions>('/api/auth/step-up/options', { method: 'POST', body: {} });
    const response = await startAuthentication({ optionsJSON: options });
    await api('/api/auth/step-up/verify', { method: 'POST', body: { response } });
    verifiedAt = Date.now();
  })().finally(() => {
    stepUp = null;
    // the next check is ready before the next tap
    setTimeout(primePasskey, 300);
  });
  return stepUp;
}

/** What to tell the student when the passkey check did not go through. */
export function passkeyFailure(error: unknown, action = '저장하지') {
  const name = (error as { name?: string })?.name;
  const inApp = /KAKAOTALK|FBAN|FBAV|Instagram|Line\//i.test(navigator.userAgent);
  if (name === 'NotAllowedError' && inApp) return '카카오톡 안의 브라우저에서는 저장할 수 없어요. ⋯ 메뉴에서 "다른 브라우저로 열기"를 눌러 주세요.';
  if (name === 'NotAllowedError') return `패스키 창이 닫혀서 ${action} 않았어요. 한 번 더 눌러 주세요.`;
  if (error instanceof ApiError && error.message) return error.message;
  if (faceSessionOn() && error instanceof Error && error.message) return error.message;
  return `패스키로 확인하지 못해서 ${action} 않았어요. 한 번 더 눌러 주세요.`;
}

const inFlight = new Map<string, Promise<unknown>>();

/** Kinds of save (method and path, ids left out) that need the check: learnt from the server's answers, kept on this device. */
const GUARD_KEY = 'infotype.guarded';
const guarded = new Set<string>((() => { try { return (JSON.parse(localStorage.getItem(GUARD_KEY) || '[]') as string[]).filter((p) => !p.endsWith('/api/chat')); } catch { return []; } })());
const patternOf = (method: string, path: string) => `${method} ${path.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id').replace(/\/\d{4}-\d{2}-\d{2}/g, '/:date').replace(/\/\d+(?=\/|$)/g, '/:n')}`;
function remember(p: string) {
  if (guarded.has(p)) return;
  guarded.add(p);
  try { localStorage.setItem(GUARD_KEY, JSON.stringify([...guarded].slice(-200))); } catch { /* storage off */ }
}
/** An identical save that is still on its way (a double tap, a second Enter) shares the first request instead of creating a duplicate. */
export function api<T = unknown>(path: string, opts: Options = {}, retried = false): Promise<T> {
  const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
  // Share identical in-flight reads as well as writes. This prevents multiple kiosk panels
  // from requesting the same resource at once without keeping stale data between requests.
  if (method === 'GET' && !opts.signal) {
    const key = `GET ${path}`;
    const running = inFlight.get(key);
    if (running) return running as Promise<T>;
    const p = request<T>(path, opts, retried).finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
  }
  if (method === 'GET' || retried || opts.body instanceof FormData) return request<T>(path, opts, retried);
  const key = `${method} ${path} ${JSON.stringify(opts.body ?? null)}`;
  const running = inFlight.get(key);
  if (running) return running as Promise<T>;
  const p = request<T>(path, opts, retried).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

async function request<T = unknown>(path: string, opts: Options = {}, retried = false, csrfRetried = false): Promise<T> {
  const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
  // a save known to need the check, with no check in the last minutes: ask now, on the tap, not after a round trip
  if (method !== 'GET' && !retried && opts.stepUp !== false && !isNativeApp && !qrSession()
    && !kioskToken && !faceSessionOn() && guarded.has(patternOf(method, path)) && Date.now() - verifiedAt > 9 * 60_000) {
    try { await verifyPasskey(); } catch (error) { throw new ApiError(403, passkeyFailure(error), 'PASSKEY_REQUIRED'); }
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (kioskToken) headers['x-kiosk-token'] = kioskToken;
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) body = opts.body;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (method !== 'GET') {
    if (!csrfToken) await refreshCsrf();
    headers['X-CSRF-Token'] = csrfToken;
  }
  if (opts.face) headers['X-Face'] = opts.face;
  let res: Response;
  let data: unknown;
  // While the server restarts (a deploy, or waking up) the proxy answers for it. Those requests never
  // reached the app, so they are safe to send again: wait and retry for about 20 seconds.
  for (let attempt = 0; ; attempt++) {
    try {
      // The first /api/me request gates the entire app. A stalled proxy must not leave
      // the UI on its loading skeleton forever; give each retry its own timeout.
      const requestSignal = opts.signal ?? (path === '/api/me' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(12_000)
        : undefined);
      res = await fetch(path, { method, headers, body, credentials: 'same-origin', signal: requestSignal, cache: method === 'GET' ? 'no-store' : 'default', keepalive: opts.keepalive });
    } catch (error) {
      if ((error as { name?: string } | null)?.name === 'AbortError') throw error;
      if (attempt < 4) { await new Promise((r) => setTimeout(r, [1000, 2000, 4000, 6000][attempt])); continue; }
      throw new ApiError(0, '네트워크에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.');
    }
    const type = res.headers.get('content-type') ?? '';
    data = type.includes('application/json') ? await res.json().catch(() => null) : await res.text();
    const appCode = data && typeof data === 'object' && 'code' in data ? String((data as { code: string }).code) : '';
    const fromProxy = [502, 503, 504, 520, 521, 522, 523, 524].includes(res.status) && (!appCode || /unreachable/i.test(appCode) || /upstream_unreachable/i.test(typeof data === 'string' ? data : JSON.stringify(data)));
    if (!fromProxy || attempt >= 5) break;
    await new Promise((r) => setTimeout(r, [1000, 2000, 3000, 5000, 8000][attempt]));
  }
  if (!res.ok && /upstream_unreachable/i.test(typeof data === 'string' ? data : JSON.stringify(data ?? ''))) {
    throw new ApiError(res.status, '서버가 다시 켜지는 중이에요. 잠시 뒤 다시 시도해 주세요.');
  }
  if (!res.ok) {
    const message = (data && typeof data === 'object' && 'error' in data ? String((data as { error: string }).error) : '') || `요청을 처리하지 못했어요. (${res.status} ${method} ${path.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')})`;
    const code = data && typeof data === 'object' && 'code' in data ? String((data as { code: string }).code) : undefined;
    if (res.status === 403 && code === 'CSRF' && !csrfRetried) {
      // The CSRF middleware rejects the request before its route runs, so it is safe to
      // refresh the token and retry the exact request once instead of failing the save/login.
      await refreshCsrf();
      return request<T>(path, opts, retried, true);
    }
    if (res.status === 403 && (code === 'PASSKEY_REQUIRED' || code === 'KEYCHAIN_REQUIRED') && !retried && opts.stepUp !== false) {
      // signed in by face: no keychain is ever asked on this device (the few passkey-only steps just say so)
      if (faceSessionOn()) throw new ApiError(403, '이건 패스키가 있는 기기에서 해 주세요.', code);
      if (code === 'PASSKEY_REQUIRED') {
        remember(patternOf(method, path));
      }
      try {
        await verifyPasskey();
      } catch (error) {
        throw new ApiError(403, passkeyFailure(error, (opts.method ?? 'GET') === 'GET' ? '열지' : '저장하지'), 'PASSKEY_REQUIRED');
      }
      return request<T>(path, opts, true);
    }
    if (res.status === 401 && code === 'AUTH_REQUIRED' && !path.startsWith('/api/me')) window.dispatchEvent(new Event('infotype:signed-out'));
    throw new ApiError(res.status, message, code);
  }
  // a plan change kept for a parent's approval: not done yet, said so
  if (res.status === 202 && data && typeof data === 'object' && (data as { pending?: boolean }).pending) {
    window.dispatchEvent(new CustomEvent('infotype:plan-pending', { detail: data }));
    throw new ApiError(202, String((data as { error?: string }).error ?? '엄마에게 요청 보냈어요.'), 'PENDING');
  }
  return data as T;
}

let csrfRefresh: Promise<void> | null = null;

export async function refreshCsrf(): Promise<void> {
  // Share concurrent refreshes and validate the response before reading its token.
  if (csrfRefresh) return csrfRefresh;
  csrfRefresh = (async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch('/api/auth/csrf', {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        if (!r.ok) throw new ApiError(r.status, '보안 토큰을 가져오지 못했어요. 페이지를 새로고침해 주세요.', 'CSRF_REFRESH');
        const d: unknown = await r.json().catch(() => null);
        const token = d && typeof d === 'object' && 'csrfToken' in d
          ? (d as { csrfToken?: unknown }).csrfToken
          : null;
        if (typeof token === 'string' && token.length > 0) {
          csrfToken = token;
          return;
        }
        lastError = new Error('CSRF endpoint returned an invalid response');
      } catch (error) {
        lastError = error;
      }
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw lastError instanceof ApiError
      ? lastError
      : new ApiError(503, '보안 토큰 응답이 올바르지 않아요. 페이지를 새로고침해 주세요.', 'CSRF_REFRESH');
  })().finally(() => {
    csrfRefresh = null;
  });
  return csrfRefresh;
}

export const get = <T>(path: string) => api<T>(path);
export const post = <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body });
export const put = <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'PUT', body });
export const patch = <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'PATCH', body });
export const del = <T>(path: string) => api<T>(path, { method: 'DELETE' });

export const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : '';
};
