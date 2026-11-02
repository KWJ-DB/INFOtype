// Start asking who is signed in the moment the page starts loading, while the app's code is still downloading.
// The app picks up this answer instead of asking again (one round trip saved on every open).
try {
  if (!/^\/(s|p)\//.test(location.pathname) && location.pathname !== '/omr-print')
  window.__infotypeMe = fetch('/api/me', { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (window.__infotypeMe) window.__infotypeMe.catch(function () {});
} catch (e) {}
