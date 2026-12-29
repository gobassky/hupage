/* Hupage service worker: offline shell + Web Push pager alerts. */
const CACHE = 'hupage-v3.1';
const FILES = ['./','index.html','style.css','app.js','config.js','manifest.json',
  'fonts/vt323.ttf','fonts/pressstart.ttf',
  'icons/icon.svg','icons/icon-192.png','icons/icon-512.png','icons/icon-maskable-512.png','icons/apple-touch-icon.png','icons/badge-96.png'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });

// Same-origin GETs: network first (so updates show at once), cache as the offline fallback.
// API calls go to the Worker's own origin and are never cached.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});

// A page arrives from the Hupage server.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { code: e.data ? e.data.text() : '' }; }
  const from = d.fromDisplay || 'HUPAGE';
  const title = 'PAGE ' + from + (d.fromName ? ' \u00b7 ' + d.fromName : '');
  const body = [d.code, d.text].filter(Boolean).join('  ') || 'New page';
  e.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body,
      tag: 'hupage-' + (d.from || 'page'),     // one stack per sender, newest replaces older
      renotify: true,                           // still buzz for each new page
      icon: 'icons/icon-192.png',
      badge: 'icons/badge-96.png',              // Android status-bar icon
      timestamp: d.at || Date.now(),
      vibrate: [180, 90, 180, 400, 180, 90, 180],   // pager beep-beep pattern (Android)
      data: { id: d.id || null },
    });
    try {
      const n = (await self.registration.getNotifications()).length;
      if (self.navigator.setAppBadge) await self.navigator.setAppBadge(n || 1);
    } catch (err) {}
    const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    cs.forEach(c => c.postMessage({ type: 'page', id: d.id || null }));
  })());
});

// Tapping the alert opens (or focuses) Hupage on that page.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const id = e.notification.data && e.notification.data.id;
  e.waitUntil((async () => {
    const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of cs) {
      if (c.url.startsWith(self.registration.scope)) { await c.focus(); c.postMessage({ type: 'open', id }); return; }
    }
    await self.clients.openWindow(new URL('./' + (id ? '?page=' + id : ''), self.registration.scope).href);
  })());
});
