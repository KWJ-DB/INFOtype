/**
 * Fallback when the Cloudflare proxy in front of the API is unavailable (the free daily limit makes Pages
 * answer /api with the web page itself). The site then talks to the API on Render directly and carries the
 * session in a header, since Safari drops cookies for another site. Kept for this browser tab only.
 */
const API = 'https://infotype.502duck.workers.dev';
const MODE = 'infotype.direct';
const TOKEN = 'infotype.directSession';

const ss = {
  get: (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => { try { v === null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* private mode */ } },
};

let direct = ss.get(MODE) === '1';
let probe: Promise<boolean> | null = null;
const native = window.fetch.bind(window);

const isApiPath = (url: string) => url.startsWith('/api/') || url === '/api' || url.startsWith('/calendar/feed/');

/** Ask the site's own /api once: JSON means the proxy works; a web page means it does not. */
function checkProxy() {
  probe ??= native('/api/health', { cache: 'no-store' })
    .then((r) => !(r.headers.get('content-type') || '').includes('application/json'))
    .catch(() => false)
    .then((broken) => {
      if (broken) { direct = true; ss.set(MODE, '1'); }
      return broken;
    });
  return probe;
}

export function installDirectApi() {
  if (!/\.pages\.dev$|infotype/i.test(location.hostname) || location.hostname === 'localhost') return;
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : '';
    if (!url || !isApiPath(url)) return native(input, init);
    if (!direct) {
      const res = await native(input, init);
      const type = res.headers.get('content-type') || '';
      // Pages answered with the app's HTML instead of the API: switch to direct mode and send again.
      if (type.includes('text/html') && !(await checkProxy())) return res;
      if (!type.includes('text/html')) return res;
    }
    const headers = new Headers(init?.headers);
    const token = ss.get(TOKEN);
    if (token) headers.set('X-Infotype-Session', token);
    const res = await native(API + url, { ...init, headers, credentials: 'omit', mode: 'cors' });
    const next = res.headers.get('X-Infotype-Session');
    if (next) ss.set(TOKEN, next);
    if (res.status === 401) ss.set(TOKEN, null);
    return res;
  };
}

export const isDirectApi = () => direct;
