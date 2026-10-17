// Proxies API traffic to the Render backend; everything else is the static SPA.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/calendar/feed/')) {
      const target = new URL(url.pathname + url.search, env.BACKEND_ORIGIN || 'https://infotype-api.onrender.com');
      const headers = new Headers(request.headers);
      headers.delete('host');
      headers.set('x-forwarded-proto', 'https');
      headers.set('x-forwarded-host', url.host);
      const init = { method: request.method, headers, redirect: 'manual' };
      if (!['GET', 'HEAD'].includes(request.method)) init.body = request.body;
      const upstream = await fetch(target, init);
      const out = new Headers(upstream.headers);
      out.delete('content-length');
      return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
    }
    return env.ASSETS.fetch(request);
  },
};
