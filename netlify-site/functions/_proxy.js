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
  const upstream = await fetch(target, init);
  const out = new Headers(upstream.headers);
  out.delete('content-length');
  out.delete('content-encoding');
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}
