// Cloudflare Pages Function: proxy the public calendar/widget feed to the INFOtype API.
// Keep this under web/functions because Cloudflare Pages builds the frontend from web/.
//
// GET requests are kept in Cloudflare's cache and answered from it right away while a fresh copy is
// fetched in the background (stale-while-revalidate). The quick timetable page and the calendar
// subscriptions then open instantly even while the API server is still waking up.
const DEFAULT_BACKEND = "https://infotype-api.onrender.com";
// How old a cached copy may be and still be shown at once. "Now" widgets go stale quickly; calendars and the week page less so.
const MAX_STALE_MS = (path) => (/\.(ics|week|webmanifest)$/.test(path) ? 24 * 3600e3 : /\.(json|txt|html|png|live)$/.test(path) ? 3 * 60e3 : 0);

function forward(request, env, incoming) {
  const target = new URL(incoming.pathname + incoming.search, env?.BACKEND_ORIGIN || DEFAULT_BACKEND);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  headers.set("x-forwarded-proto", "https");
  headers.set("x-forwarded-host", incoming.host);
  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
  return fetch(target, init);
}

function toClient(upstream, state) {
  const out = new Headers(upstream.headers);
  out.delete("content-length");
  out.delete("content-encoding");
  out.set("Cache-Control", "no-store");
  if (state) out.set("x-infotype-cache", state);
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}

const unreachable = () =>
  Response.json(
    { error: "일정 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.", code: "UPSTREAM_UNREACHABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );

export async function onRequest(context) {
  const { request, env } = context;
  const incoming = new URL(request.url);
  const maxStale = MAX_STALE_MS(incoming.pathname);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (request.method !== "GET" || !maxStale || !cache) {
    try {
      return toClient(await forward(request, env, incoming));
    } catch {
      return unreachable();
    }
  }

  const key = new Request(incoming.toString(), { method: "GET" });
  const refresh = async () => {
    const fresh = await forward(request, env, incoming);
    if (fresh.ok) {
      const copy = new Response(fresh.clone().body, fresh);
      copy.headers.set("Cache-Control", "public, max-age=172800");
      copy.headers.set("x-fetched-at", String(Date.now()));
      copy.headers.delete("set-cookie");
      await cache.put(key, copy).catch(() => {});
    }
    return fresh;
  };

  const hit = await cache.match(key).catch(() => null);
  if (hit && Date.now() - Number(hit.headers.get("x-fetched-at") || 0) < maxStale) {
    context.waitUntil(refresh().catch(() => {}));
    return toClient(hit, "hit");
  }
  try {
    const fresh = await refresh();
    if (!fresh.ok && hit) return toClient(hit, "stale");
    return toClient(fresh, "miss");
  } catch {
    return hit ? toClient(hit, "stale") : unreachable();
  }
}
