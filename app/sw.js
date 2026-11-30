// Offline support for the hosted (HTTPS) version: network first, so updates show up right away,
// falling back to the last copy when there's no connection. Only the app's own files are cached;
// projects live in IndexedDB, not here.
//
// Every request is revalidated with the server (cache: 'no-cache'). GitHub Pages lets browsers keep
// files for 10 minutes, and without this a page load right after an update could mix the new
// index.html with an old editor.js (or the reverse), which breaks the editor in odd ways.
// Unchanged files cost only a small "304 Not Modified" round trip.
const CACHE = 'framesketch-v2';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      return (await cache.match(req, { ignoreSearch: true })) || (await cache.match('./')) || Response.error();
    }
  })());
});
