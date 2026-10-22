// Cloudflare Pages Function: proxy the public calendar/widget feed to the INFOtype API.
// Keep this under web/functions because Cloudflare Pages builds the frontend from web/.
const DEFAULT_BACKEND = "https://infotype-api.onrender.com";

export async function onRequest({ request, env }) {
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, env?.BACKEND_ORIGIN || DEFAULT_BACKEND);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  headers.set("x-forwarded-proto", "https");
  headers.set("x-forwarded-host", incoming.host);

  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
  }

  let upstream;
  try {
    upstream = await fetch(target, init);
  } catch {
    return Response.json(
      { error: "일정 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.", code: "UPSTREAM_UNREACHABLE" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const out = new Headers(upstream.headers);
  out.delete("content-length");
  out.delete("content-encoding");
  out.set("Cache-Control", "no-store");
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: out,
  });
}
