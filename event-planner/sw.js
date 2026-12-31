// Keeps the app working without a signal. Libraries never change, so they come from the cache first;
// app files are served from the cache at once and refreshed in the background.
const CACHE = 'event-planner-v2';
const SHELL = ['./', 'app.js', 'parse.js', 'import.js', 'raster.js', 'xlsx.js', 'style.css', 'manifest.webmanifest', 'icon-192.png',
  'lib/fflate.mjs', 'lib/pdf.min.mjs', 'lib/pdf.worker.min.mjs'];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('event-planner-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(e.request, { ignoreSearch: true });
    if (hit && url.pathname.includes('/lib/')) return hit;
    const fresh = fetch(e.request, hit ? { cache: 'no-cache' } : {}).then(res => { if (res.ok) cache.put(e.request, res.clone()); return res; });
    if (!hit) return fresh;
    e.waitUntil(fresh.catch(() => {}));
    return hit;
  })());
});
