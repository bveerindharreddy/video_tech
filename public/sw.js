// Minimal PWA service worker: cache the app shell for installability and
// offline reload, always go to the network for API calls (event/viewer state
// must never be served stale) and for anything not previously cached.
const CACHE_NAME = 'vivent-shell-v1';
const SHELL_FILES = [
  '/app.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== 'GET') return;
  // Never touch cross-origin requests — HLS playback is served from a
  // separate CDN/origin media host (see src/urls.js), and those playlist
  // segments must always hit the network, never be served from this cache.
  if (url.origin !== self.location.origin) return;
  // Never cache API traffic or the SRS media server hooks — state must be live.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/hooks/')) return;
  // Belt-and-braces: never cache streaming media even if it's ever proxied
  // through this same origin.
  if (/\.(m3u8|ts|flv)$/i.test(url.pathname)) return;

  // The app shell document itself: go network-first so a fresh deploy is
  // picked up on the very next reload (this file's own bytes rarely change,
  // so relying on the SW's install/update cycle alone would leave visitors
  // stuck on a stale cached app.html indefinitely); fall back to the cached
  // shell when offline.
  if (request.mode === 'navigate' || url.pathname === '/app.html') {
    event.respondWith(
      fetch(request).then((response) => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        return response;
      }).catch(() => caches.match(request))
    );
    return;
  }

  // Static assets (manifest, icons): cache-first for instant offline reload.
  event.respondWith(
    caches.match(request).then((cached) =>
      cached || fetch(request).then((response) => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        return response;
      }).catch(() => cached)
    )
  );
});
