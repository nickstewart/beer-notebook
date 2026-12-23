/* Beer Notebook service worker.
 *
 * Bump CACHE_VERSION whenever any app file changes. The old cache is then
 * deleted and the new files are downloaded on the next launch.
 *
 * Strategy: network first (with a short timeout) for every app file, falling
 * back to the cache when offline. So even if the version is not bumped,
 * an online phone still picks up edits; the cache is only the offline copy.
 *
 * The Firebase library comes from Google's CDN. Its address contains its
 * version, so it never changes and is always served from the cache.
 */
const CACHE_VERSION = 'v1-2026-12-23';
const CACHE_NAME = 'beer-notebook-' + CACHE_VERSION;
const NETWORK_TIMEOUT_MS = 3000;

const APP_FILES = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/store.js',
  '/logic.js',
  '/config.js',
  '/beers.json',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png'
];

/* Must match the addresses at the top of store.js and in index.html. */
const SDK_BASE = 'https://www.gstatic.com/firebasejs/13.5.1/';
const SDK_CACHE = 'beer-notebook-sdk-13.5.1';
const SDK_FILES = ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js']
  .map((name) => SDK_BASE + name);

self.addEventListener('install', (event) => {
  event.waitUntil(
    cacheSdk()
      .then(() => caches.open(CACHE_NAME))
      .then((cache) => Promise.all(APP_FILES.map((url) =>
        fetch(fresh(url), { cache: 'no-store' }).then((response) => {
          if (!response.ok) throw new Error('Failed to fetch ' + url);
          return cache.put(url, response);
        })
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith('beer-notebook-') && key !== CACHE_NAME && key !== SDK_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (SDK_FILES.includes(request.url)) {
    event.respondWith(caches.match(request.url).then((cached) => cached || fetch(request)));
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Page loads (including #/beer/... routes) are all served by index.html.
  const cacheKey = request.mode === 'navigate' ? '/index.html' : url.pathname;
  event.respondWith(networkFirst(url.pathname + url.search, cacheKey));
});

function cacheSdk() {
  return caches.open(SDK_CACHE).then((cache) => Promise.all(SDK_FILES.map((url) =>
    cache.match(url).then((have) => have || fetch(url).then((response) => {
      if (!response.ok) throw new Error('Failed to fetch ' + url);
      return cache.put(url, response);
    }))
  )));
}

/* GitHub Pages' servers may hand out a copy up to 10 minutes old. A unique
   query string on every request gets the current file instead. */
function fresh(path) {
  return path + (path.indexOf('?') === -1 ? '?' : '&') + '_=' + Date.now();
}

function networkFirst(path, cacheKey) {
  const fromNetwork = fetch(fresh(path), { cache: 'no-store', credentials: 'same-origin' })
    .then((response) => {
      if (response && response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy));
      }
      return response;
    });

  return new Promise((resolve) => {
    let settled = false;
    const useCache = () => caches.match(cacheKey, { ignoreSearch: true }).then((cached) => cached || null);

    const timer = setTimeout(() => {
      useCache().then((cached) => {
        if (cached && !settled) { settled = true; resolve(cached); }
      });
    }, NETWORK_TIMEOUT_MS);

    fromNetwork
      .then((response) => {
        clearTimeout(timer);
        if (!settled) { settled = true; resolve(response); }
      })
      .catch(() => {
        clearTimeout(timer);
        useCache().then((cached) => {
          if (settled) return;
          settled = true;
          resolve(cached || new Response('Offline', { status: 503, statusText: 'Offline' }));
        });
      });
  });
}
