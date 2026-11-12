// Cloudflare Pages advanced-mode worker. It ships inside the build output (web/dist), so it works
// whichever folder the Pages project builds from (web/, netlify-site/ or the repo root) — unlike a
// functions/ folder, which only counts when it sits in the project's root directory.
//
//   /api/*            → the INFOtype API on Render (cookies and host kept, so sessions and passkeys work)
//   /calendar/feed/*  → the same API, answered from Cloudflare's cache at once while refreshing (calendar,
//                       widgets and the quick timetable page open instantly even while the API wakes up)
//   everything else   → the built site (static files, single-page app fallback)
const DEFAULT_BACKEND = 'https://infotype-api.onrender.com';

const backendUrl = (env, incoming) => new URL(incoming.pathname + incoming.search, env?.BACKEND_ORIGIN || DEFAULT_BACKEND);

function forwardInit(request, incoming) {
  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('content-length');
  headers.set('x-forwarded-proto', 'https');
  headers.set('x-forwarded-host', incoming.host);
  const init = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
    init.duplex = 'half';
  }
  return init;
}

function passHeaders(upstream, extra) {
  const out = new Headers(upstream.headers);
  out.delete('content-length');
  out.delete('content-encoding');
  // Keep every session cookie (some runtimes fold several Set-Cookie headers into one).
  const cookies = typeof upstream.headers.getSetCookie === 'function'
    ? upstream.headers.getSetCookie()
    : upstream.headers.get('set-cookie') ? [upstream.headers.get('set-cookie')] : [];
  out.delete('set-cookie');
  for (const c of cookies) out.append('set-cookie', c);
  if (extra) for (const [k, v] of Object.entries(extra)) out.set(k, v);
  return out;
}

const json = (body, status) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const asleep = () => json({ error: '서버가 깨어나는 중이거나 잠시 응답하지 못했어요. 30초 뒤 다시 시도해 주세요.', code: 'UPSTREAM_UNREACHABLE' }, 503);

async function proxyApi(request, env, incoming) {
  const target = backendUrl(env, incoming);
  const canRetry = request.method === 'GET' || request.method === 'HEAD';
  let upstream;
  for (let attempt = 0; ; attempt++) {
    try {
      upstream = await fetch(target, forwardInit(request, incoming));
      if (upstream.status < 502 || upstream.status > 504 || !canRetry || attempt >= 1) break;
    } catch {
      if (!canRetry || attempt >= 1) return asleep();
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  if (upstream.status >= 502 && upstream.status <= 504 && !(upstream.headers.get('content-type') || '').includes('json')) return asleep();
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: passHeaders(upstream) });
}

// How old a cached copy may be and still be shown at once.
const maxStaleMs = (path) => (/\.(ics|week|webmanifest)$/.test(path) ? 24 * 3600e3 : /\.(json|txt|html|png|live)$/.test(path) ? 3 * 60e3 : 0);

async function feed(request, env, ctx, incoming) {
  const toClient = (res, state) => new Response(res.body, {
    status: res.status, statusText: res.statusText,
    headers: passHeaders(res, { 'cache-control': 'no-store', ...(state ? { 'x-infotype-cache': state } : {}) }),
  });
  const maxStale = maxStaleMs(incoming.pathname);
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (request.method !== 'GET' || !maxStale || !cache) {
    try { return toClient(await fetch(backendUrl(env, incoming), forwardInit(request, incoming))); } catch { return asleep(); }
  }
  const key = new Request(incoming.toString(), { method: 'GET' });
  const refresh = async () => {
    const fresh = await fetch(backendUrl(env, incoming), forwardInit(request, incoming));
    if (fresh.ok) {
      const copy = new Response(fresh.clone().body, fresh);
      copy.headers.set('cache-control', 'public, max-age=172800');
      copy.headers.set('x-fetched-at', String(Date.now()));
      copy.headers.delete('set-cookie');
      await cache.put(key, copy).catch(() => {});
    }
    return fresh;
  };
  const hit = await cache.match(key).catch(() => null);
  if (hit && Date.now() - Number(hit.headers.get('x-fetched-at') || 0) < maxStale) {
    ctx.waitUntil(refresh().catch(() => {}));
    return toClient(hit, 'hit');
  }
  try {
    const fresh = await refresh();
    if (!fresh.ok && hit) return toClient(hit, 'stale');
    return toClient(fresh, 'miss');
  } catch {
    return hit ? toClient(hit, 'stale') : asleep();
  }
}

// 컴시간 turns away the API server, so its pages are fetched here, at the Cloudflare location nearest the student.
// Only 컴시간's own start page and data routes can be asked for.
async function comci(request, incoming) {
  const rest = incoming.pathname.slice('/api/comci/'.length);
  if (request.method !== 'GET' || !/^(st|\d{3,8})$/.test(rest)) return json({ error: '지원하지 않는 요청이에요.' }, 400);
  try {
    const res = await fetch(`http://comci.net:4082/${rest}${incoming.search}`, {
      headers: {
        'User-Agent': request.headers.get('user-agent') || 'Mozilla/5.0',
        Accept: '*/*', 'Accept-Language': 'ko-KR,ko;q=0.9', Referer: 'http://comci.net:4082/st',
      },
    });
    return new Response(res.body, { status: res.status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  } catch (error) {
    return json({ error: `컴시간 서버에 접속하지 못했어요 (${String(error && error.message ? error.message : error).slice(0, 80)})` }, 502);
  }
}

export default {
  async fetch(request, env, ctx) {
    const incoming = new URL(request.url);
    const p = incoming.pathname;
    if (p.startsWith('/api/comci/')) return comci(request, incoming);
    if (p === '/api' || p.startsWith('/api/')) return proxyApi(request, env, incoming);
    if (p.startsWith('/calendar/feed/')) return feed(request, env, ctx, incoming);
    const res = await env.ASSETS.fetch(request);
    // Hashed build files never change: keep them for a year (the _headers rule, applied here too).
    if (p.startsWith('/assets/') && res.ok) {
      const h = new Headers(res.headers);
      h.set('cache-control', 'public, max-age=31536000, immutable');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
    }
    return res;
  },
};
