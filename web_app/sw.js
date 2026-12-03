const CACHE_NAME = 'pb-cache-v23';
const APP_SHELL = [
  '/app/',
  '/app/styles.css',
  '/app/app.js',
  '/app/favicon.svg',
  '/app/manifest.json',
  '/app/vendor/leaflet/leaflet.css',
  '/app/vendor/leaflet/leaflet.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(APP_SHELL).catch(() => {});
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => {
      return Promise.all(
        keys.map(key => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Never intercept non-GET requests or requests outside origin
  if (event.request.method !== 'GET' || url.origin !== location.origin) {
    return;
  }

  // Never intercept API, upload, preview, or WebSocket calls
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/upload') || url.pathname.startsWith('/ws') || url.pathname.startsWith('/files')) {
    return;
  }

  // Network-first with cache fallback for all app shell assets
  event.respondWith(
    fetch(event.request).then(response => {
      if (response.ok) {
        const clone = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
      }
      return response;
    }).catch(() => caches.match(event.request, { ignoreSearch: true }))
  );
});
