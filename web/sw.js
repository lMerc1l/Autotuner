// Works offline: serves the saved copy at once and refreshes it in the background,
// so an update shows up the next time the app is opened.
const CACHE = 'autotuner';
const FILES = [
  './', 'style.css', 'app.js', 'audio.js', 'dsp.js', 'tunings.js', 'headstock.js',
  'recorder-worklet.js', 'manifest.webmanifest', 'fonts/gabarito.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok) return cache.put(e.request, res.clone()).then(() => res);
      return res;
    });
    if (!saved) return fresh;
    e.waitUntil(fresh.catch(() => {}));
    return saved;
  })());
});
