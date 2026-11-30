// INFOtype service worker: notifications, and the built files (hashed names, never change) kept on the device
// so the apps open fast; the pages themselves always come fresh.
self.addEventListener('install', () => self.skipWaiting());
const KEEP = 'checkin-assets-v2';
// older keeps are dropped (one could hold a page saved under a file's name while a new version was going out)
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== KEEP) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin || !(u.pathname.startsWith('/assets/') || u.pathname.startsWith('/models/'))) return;
  e.respondWith((async () => {
    const cache = await caches.open(KEEP);
    const hit = await cache.match(e.request);
    if (hit) return hit;
    const res = await fetch(e.request);
    // only the file itself is kept: never a page answered in its place
    const type = res.headers.get('content-type') || '';
    if (res.ok && !type.includes('text/html')) cache.put(e.request, res.clone()).catch(() => undefined);
    return res;
  })());
});
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'INFOtype', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'INFOtype', {
    body: d.body || '', tag: d.tag, renotify: Boolean(d.tag), icon: '/icon-192.png', badge: '/favicon-96.png', data: { url: d.url || '/' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const same = all.find((c) => c.url.startsWith(self.location.origin));
    if (same) { await same.focus(); if ('navigate' in same) await same.navigate(url).catch(() => undefined); return; }
    await self.clients.openWindow(url);
  })());
});
