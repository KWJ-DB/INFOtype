// Forward a request to the Render API, keeping cookies and the original host so
// sessions and passkeys stay on infotype.pages.dev.
// Override the target with a BACKEND_ORIGIN environment variable in Pages settings.
const DEFAULT_BACKEND = 'https://infotype-api.onrender.com';

export async function proxyToBackend(context) {
  const { request, env } = context;
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, env?.BACKEND_ORIGIN || DEFAULT_BACKEND);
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
  // The API host may be waking up (free tiers sleep). Retry reads once, and answer with a
  // readable JSON error instead of an empty 502 if it still cannot be reached.
  const canRetry = request.method === 'GET' || request.method === 'HEAD';
  let upstream;
  for (let attempt = 0; ; attempt++) {
    try {
      upstream = await fetch(target, init);
      if (upstream.status < 502 || upstream.status > 504 || !canRetry || attempt >= 1) break;
    } catch (error) {
      if (!canRetry || attempt >= 1) {
        return Response.json({ error: '서버가 깨어나는 중이거나 잠시 응답하지 못했어요. 30초 뒤 다시 시도해 주세요.', code: 'UPSTREAM_UNREACHABLE' }, { status: 503 });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  if (upstream.status >= 502 && upstream.status <= 504 && !(upstream.headers.get('content-type') || '').includes('json')) {
    return Response.json({ error: '서버가 깨어나는 중이거나 잠시 응답하지 못했어요. 30초 뒤 다시 시도해 주세요.', code: 'UPSTREAM_UNREACHABLE' }, { status: 503 });
  }
  const out = new Headers(upstream.headers);
  out.delete('content-length');
  out.delete('content-encoding');

  // Explicitly preserve session cookies across the Pages -> Render proxy.
  // Some Fetch Headers implementations expose Set-Cookie separately; copying
  // it explicitly avoids silently losing the session during native app login.
  const setCookies = typeof upstream.headers.getSetCookie === 'function'
    ? upstream.headers.getSetCookie()
    : (upstream.headers.get('set-cookie') ? [upstream.headers.get('set-cookie')] : []);
  out.delete('set-cookie');
  for (const cookie of setCookies) out.append('set-cookie', cookie);

  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}
