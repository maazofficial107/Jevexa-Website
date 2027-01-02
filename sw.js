/* JEVEXA service worker (A-08): offline fallback for the PWA shell.
   Strategy: navigations network-first (fresh HTML, offline page when the
   network is gone); same-origin static assets cache-first with runtime
   fill. API/auth/checkout traffic is never cached.
   Batch G fix: shell must cache '/offline' (canonical), not the
   .html variant — that URL 301-redirects, and returning a cached
   redirected response for a navigation fails with ERR_FAILED offline. */
const CACHE = 'jevexa-shell-v2';
const SHELL = ['/', '/pricing', '/offline', '/site.webmanifest',
  '/assets/icon-192.png', '/assets/icon-512.png', '/assets/favicon.svg'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      // Cache entries individually so one failure cannot empty the shell.
      .then(cache => Promise.allSettled(SHELL.map(url => cache.add(url))))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/config.js') return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok && !response.redirected) {
            const copy = response.clone();
            caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () =>
          (await caches.match(request, { ignoreSearch: true })) ||
          (await caches.match('/offline')) ||
          (await caches.match('/')) ||
          new Response('You are offline. Reconnect and reload JEVEXA.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          }))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {});
      }
      return response;
    }))
  );
});
