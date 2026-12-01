/* HeyRanks service worker: lets Android and iOS install the site as an app and shows /offline when there's
   no connection. Pages always come from the network (never a stale score, price or report), and /api and
   other sites are never touched. Bump CACHE when the offline page changes. */
const CACHE = "heyranks-v1";
const OFFLINE = "/offline";

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.add(OFFLINE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    // Starts the page request while the worker boots, so pages load as fast as without a worker.
    await self.registration?.navigationPreload?.enable();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || req.mode !== "navigate") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  e.respondWith((async () => {
    try {
      return (await e.preloadResponse) || (await fetch(req));
    } catch {
      return (await caches.match(OFFLINE)) || Response.error();
    }
  })());
});
