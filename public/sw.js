// Keeps the app's own files on the phone so it opens at once and survives a weak signal.
// Business data is never stored here: every call to the Google script goes to the network.
const CACHE = 'littlenap-erp-1';
const KEEP = 80;

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil((async () => {
    const c = await caches.open(CACHE), res = await fetch('./', { cache: 'no-cache' });
    if (!res.ok || res.type !== 'basic') return;
    const html = await res.clone().text();
    await c.put('./', res);
    const files = [...html.matchAll(/(?:src|href)="(\.?\/?[^":#]+\.(?:js|css|png|webmanifest))"/g)].map(m => m[1]);
    await Promise.all(files.map(f => c.add(f).catch(() => {})));
  })().catch(() => {}));
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const r = e.request, url = new URL(r.url);
  if (r.method !== 'GET') return;
  const own = url.origin === location.origin;
  if (r.mode === 'navigate' && own) {
    // newest version first, the saved one when there is no signal
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      try {
        const res = await fetch(r);
        if (res.ok && res.type === 'basic') c.put('./', res.clone());
        return res;
      } catch (err) { const saved = await c.match('./', { ignoreVary: true }); if (saved) return saved; throw err; }
    })());
    return;
  }
  const font = url.hostname === 'fonts.gstatic.com' || url.hostname === 'fonts.googleapis.com';
  if (!(own && /\.(js|css|png|webmanifest|ttf|woff2)$/.test(url.pathname)) && !font) return;
  if (own && url.pathname.endsWith('/sw.js')) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE), hit = await c.match(r, { ignoreVary: true });
    if (hit) return hit;
    const res = await fetch(r);
    if (res.ok) { await c.put(r, res.clone()); const ks = await c.keys(); for (const k of ks.slice(0, Math.max(0, ks.length - KEEP))) if (/\/assets\//.test(k.url)) await c.delete(k); }
    return res;
  })());
});
