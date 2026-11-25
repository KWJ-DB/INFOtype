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
type Options = { method?: string; body?: unknown; signal?: AbortSignal; stepUp?: boolean; face?: string };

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
/** Ask for the keychain (passkey) check once, even if several saves ask at the same time. */
function verifyPasskey(keychainOnly = false, faceTried = false) {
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
    // Signed in with the passkey on this visit: the face check on the page stands in for the keychain prompt.
    // (the face check sends my face's numbers to be matched; registering the face itself takes the keychain)
    if (!keychainOnly && !faceTried && await import('./faceCheck').then((m) => m.faceCheck()).catch(() => false)) return;
    const options = await api<Parameters<typeof startAuthentication>[0]['optionsJSON']>('/api/auth/step-up/options', { method: 'POST', body: {} });
    const response = await startAuthentication({ optionsJSON: options });
    await api('/api/auth/step-up/verify', { method: 'POST', body: { response } });
  })().finally(() => {
    stepUp = null;
  });
  return stepUp;
}

const inFlight = new Map<string, Promise<unknown>>();

/** Kinds of save (method and path, ids left out) that need the check: learnt from the server's answers, kept on this device. */
const GUARD_KEY = 'infotype.guarded';
const guarded = new Set<string>((() => { try { return JSON.parse(localStorage.getItem(GUARD_KEY) || '[]') as string[]; } catch { return []; } })());
const patternOf = (method: string, path: string) => `${method} ${path.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id').replace(/\/\d{4}-\d{2}-\d{2}/g, '/:date').replace(/\/\d+(?=\/|$)/g, '/:n')}`;
function remember(p: string) {
  if (guarded.has(p)) return;
  guarded.add(p);
  try { localStorage.setItem(GUARD_KEY, JSON.stringify([...guarded].slice(-200))); } catch { /* storage off */ }
}
/** The face check, with the save itself carrying the face (the island shows the real answer). */
async function withFace<T>(path: string, opts: Options): Promise<{ done: true; data: T } | { done: false }> {
  let data: T | undefined, err: unknown = null, sent = false;
  const ok = await import('./faceCheck').then((m) => m.faceWith(async (samples) => {
    sent = true;
    try { data = await request<T>(path, { ...opts, face: JSON.stringify(samples) }, true); return true; } catch (e) { err = e; return false; }
  })).catch(() => false);
  if (ok) return { done: true, data: data as T };
  // a real error from the save (not about the check): show it
  if (sent && err && !(err instanceof ApiError && (err.code === 'PASSKEY_REQUIRED' || err.code === 'KEYCHAIN_REQUIRED'))) throw err;
  return { done: false };
}

/** An identical save that is still on its way (a double tap, a second Enter) shares the first request instead of creating a duplicate. */
export function api<T = unknown>(path: string, opts: Options = {}, retried = false): Promise<T> {
  const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
  if (method === 'GET' || retried || opts.body instanceof FormData) return request<T>(path, opts, retried);
  const key = `${method} ${path} ${JSON.stringify(opts.body ?? null)}`;
  const running = inFlight.get(key);
  if (running) return running as Promise<T>;
  const p = request<T>(path, opts, retried).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

async function request<T = unknown>(path: string, opts: Options = {}, retried = false): Promise<T> {
  const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
  const headers: Record<string, string> = { Accept: 'application/json' };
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
  // a kind of save that asked for the check before: the face is read first and goes along with it (one trip)
  if (!retried && !opts.face && opts.stepUp !== false && guarded.has(patternOf(method, path)) && !qrSession() && !isNativeApp && (await import('./faceCheck').then((m) => m.knownEnrolled() !== false))) {
    const r = await withFace<T>(path, opts);
    if (r.done) return r.data as T;
  }
  let res: Response;
  let data: unknown;
  // While the server restarts (a deploy, or waking up) the proxy answers for it. Those requests never
  // reached the app, so they are safe to send again: wait and retry for about 20 seconds.
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(path, { method, headers, body, credentials: 'same-origin', signal: opts.signal, cache: method === 'GET' ? 'no-store' : 'default' });
    } catch (error) {
      if ((error as Error).name === 'AbortError') throw error;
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
    if (res.status === 403 && code === 'CSRF') {
      await refreshCsrf();
    }
    if (res.status === 403 && (code === 'PASSKEY_REQUIRED' || code === 'KEYCHAIN_REQUIRED') && !retried && opts.stepUp !== false) {
      if (code === 'PASSKEY_REQUIRED') {
        remember(patternOf(method, path));
        if (!qrSession() && !isNativeApp) {
          const r = await withFace<T>(path, opts);
          if (r.done) return r.data as T;
        }
      }
      try {
        await verifyPasskey(code === 'KEYCHAIN_REQUIRED', code === 'PASSKEY_REQUIRED');
      } catch (error) {
        const name = (error as { name?: string })?.name;
        const inApp = /KAKAOTALK|FBAN|FBAV|Instagram|Line\//i.test(navigator.userAgent);
        const msg = name === 'NotAllowedError' && inApp
          ? '카카오톡 안의 브라우저에서는 저장할 수 없어요. ⋯ 메뉴에서 "다른 브라우저로 열기"를 눌러 주세요.'
          : name === 'NotAllowedError' ? ((opts.method ?? 'GET') === 'GET' ? '키체인 확인이 취소되어 열지 않았어요.' : '키체인 확인이 취소되어 저장하지 않았어요.') : '키체인 확인을 하지 못했어요. 다시 시도해 주세요.';
        throw new ApiError(403, msg, 'PASSKEY_REQUIRED');
      }
      return request<T>(path, opts, true);
    }
    if (res.status === 401 && code === 'AUTH_REQUIRED' && !path.startsWith('/api/me')) window.dispatchEvent(new Event('infotype:signed-out'));
    throw new ApiError(res.status, message, code);
  }
  return data as T;
}

export async function refreshCsrf() {
  const r = await fetch('/api/auth/csrf', { credentials: 'same-origin', cache: 'no-store' });
  const d = await r.json();
  csrfToken = d.csrfToken;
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
