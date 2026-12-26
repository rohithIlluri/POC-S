// Keeps the app's own files so Tap opens with no signal. The network always
// wins when it answers quickly, so a fix reaches phones at once. API calls and
// anything personal are never touched or stored here.
const CACHE = 'tap-shell-v5';
const SHELL = ['/', '/style.css', '/app.js', '/crypto.js', '/game.js', '/career.js', '/media.js', '/geo.js', '/critter.js', '/world.js', '/arena.js', '/arena-sim.js', '/fx.js', '/lilita.woff2', '/manifest.json', '/icon.svg', '/icon-192.png',
  '/safety.html', '/rules.html', '/terms.html', '/privacy.html', '/legal.css']; // safety advice opens with no signal too
const SLOW_MS = 3000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/v1/') || url.pathname === '/healthz') return;
  e.respondWith(networkFirst(e.request));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const fresh = fetch(req).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  const slow = new Promise((resolve) => setTimeout(() => resolve(null), SLOW_MS));
  try {
    const won = await Promise.race([fresh, slow]);
    if (won) return won;
    return (await cache.match(req)) || fresh; // slow: show what we have, wait for the network if we have nothing
  } catch {
    return (await cache.match(req)) || Response.error(); // offline
  }
}
