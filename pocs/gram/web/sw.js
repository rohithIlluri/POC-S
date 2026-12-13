// Offline support. Our own files: network first (so updates arrive the next
// time you open the app online), falling back to the cached copy offline.
// Requests to other origins (only the optional barcode lookup) are left alone
// and never cached. The ~96 MB food model is not handled here: it is only
// downloaded when you first use a photo, into its own cache (gram-model-v1),
// which survives app updates. The WebAssembly runtime (vendor/) is cached
// here on first use like any other file.
const VERSION = 'gram-v4';
const SHELL = [
  './', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
  'lib/foods.js', 'lib/parse.js', 'lib/nutrition.js', 'lib/targets.js', 'lib/store.js', 'lib/lookup.js',
  'lib/vision-core.js', 'lib/vision.js', 'lib/vision-worker.js', 'model/classes.json', 'model/text.bin',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && !k.startsWith('gram-model')).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.includes('/model/clip-image-')) return; // model parts: managed by lib/vision.js
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      return (await cache.match(req, { ignoreSearch: true }))
        || (req.mode === 'navigate' ? cache.match('index.html') : Response.error());
    }
  })());
});
