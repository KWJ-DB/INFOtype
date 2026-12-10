// /calendar/feed/*.week (빠른 시간표) is answered by the API through the Cloudflare worker. If the app page itself
// was served here, the worker is out (daily limit). Stay on this address — leaving it would throw a home-screen
// app out into Safari — and draw the timetable here: the last copy at once, then the fresh one from the API.
// Its own requests (/calendar/feed/…scan) are sent straight to the API too.
(function () {
  var p = location.pathname;
  if (!/^\/calendar\/feed\//.test(p)) return;
  var API = 'https://infotype-api.onrender.com';
  window.__infotypeFeed = true;
  if (!/\.week$/.test(p)) { location.replace(API + p + location.search); return; }
  var KEY = 'infotype.week.' + p;
  var shim = '<script>(function(){var A="' + API + '",f=window.fetch.bind(window);window.fetch=function(u,o){if(typeof u==="string"&&u.indexOf("/calendar/feed/")===0)u=A+u;return f(u,o);};})();<\/script>';
  var shown = '';
  function draw(html) {
    if (!html || html === shown) return;
    shown = html;
    var out = html.replace(/<head([^>]*)>/i, '<head$1>' + shim);
    document.open(); document.write(out); document.close();
  }
  var cached = null;
  try { cached = localStorage.getItem(KEY); } catch (e) {}
  if (cached) setTimeout(function () { draw(cached); }, 0);
  fetch(API + p + location.search, { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (html) {
    if (!html) return;
    try { localStorage.setItem(KEY, html); } catch (e) {}
    draw(html);
  }).catch(function () {});
})();
// Start asking who is signed in the moment the page starts loading, while the app's code is still downloading.
// The app picks up this answer instead of asking again (one round trip saved on every open).
try {
  if (!window.__infotypeFeed && !/^\/(s|p)\//.test(location.pathname) && location.pathname !== '/omr-print')
  window.__infotypeAuthStatus = fetch('/api/auth/status', {
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
    // This is only a warm-up request. If it stalls, let the app make its own bounded retry.
    signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(8_000)
      : undefined
  });
  if (window.__infotypeAuthStatus) window.__infotypeAuthStatus.catch(function () {});
} catch (e) {}
