// /calendar/feed/* (빠른 시간표, 캘린더 구독) is answered by the API. If the app page itself was served here, the
// Cloudflare proxy is down (daily limit): open the same address on the API server instead of a blank app.
if (/^\/calendar\/feed\//.test(location.pathname)) location.replace('https://infotype-api.onrender.com' + location.pathname + location.search + location.hash);
// Start asking who is signed in the moment the page starts loading, while the app's code is still downloading.
// The app picks up this answer instead of asking again (one round trip saved on every open).
try {
  if (!/^\/(s|p)\//.test(location.pathname) && location.pathname !== '/omr-print')
  window.__infotypeMe = fetch('/api/me', { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (window.__infotypeMe) window.__infotypeMe.catch(function () {});
} catch (e) {}
