const VERSION = '2026.11.27.1';
const SCOPE = self.registration.scope;
const CACHE_PREFIX = 'japan-trip:' + SCOPE + ':';
const CACHE_NAME = CACHE_PREFIX + VERSION;
const PRECACHE = [
  './index.html',
  './manifest.webmanifest',
  './sw.js',
  './css/styles.css',
  './js/data.js',
  './js/sync.js',
  './js/app.js',
  './apps-script/Code.gs',
  './assets/fonts/noto-sans-tc.woff2',
  './assets/fonts/OFL.txt',
  './assets/icons/apple-touch-icon.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png'
];
const cachedFiles = new Set(PRECACHE.map(path => new URL(path, SCOPE).href));
const index = new URL('./index.html', SCOPE);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache =>
    cache.addAll([...cachedFiles].map(url => new Request(url, { cache: 'reload' })))
  ));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'ACTIVATE_UPDATE') event.waitUntil(self.skipWaiting());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const home = event.request.mode === 'navigate'
    && url.origin === index.origin && [new URL(SCOPE).pathname, index.pathname].includes(url.pathname);
  if (!home && !cachedFiles.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const key = home ? index.href : url.href;
    return await cache.match(key) || fetch(event.request);
  })());
});
