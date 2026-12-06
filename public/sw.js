const CACHE_NAME = "elan-strum-shell-v2";
const CORE_URLS = ["/", "/manifest.webmanifest", "/songbook-icon.svg"];

async function cacheAppShell() {
  const cache = await caches.open(CACHE_NAME);
  const response = await fetch("/", { cache: "reload" });
  await cache.put("/", response.clone());
  const html = await response.text();
  const assets = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((match) => new URL(match[1], self.location.origin))
    .filter((url) => url.origin === self.location.origin)
    .map((url) => url.pathname);
  await cache.addAll([...new Set([...CORE_URLS, ...assets])]);
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheAppShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => (name.startsWith("elan-songbook-") || name.startsWith("elan-strum-")) && name !== CACHE_NAME).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;

  // /dojo/, /formality/, /sleepier/ and /pdf-shelf/ are separate apps with their own service
  // workers. Keep their HTML and assets out of STRUM's offline shell/cache. /sleeper/ is the
  // puzzle app's old address, which now only loads it from /sleepier/. /pdf-shelf/ is served
  // from its own repository (elanroth/pdf-shelf).
  if (url.pathname.startsWith("/dojo/") || url.pathname === "/formality" ||
      url.pathname.startsWith("/formality/") || url.pathname === "/sleepier" ||
      url.pathname.startsWith("/sleepier/") || url.pathname === "/sleeper" ||
      url.pathname.startsWith("/sleeper/") || url.pathname === "/pdf-shelf" ||
      url.pathname.startsWith("/pdf-shelf/")) return;

  if (event.request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(event.request);
        const cache = await caches.open(CACHE_NAME);
        await cache.put("/", response.clone());
        return response;
      } catch {
        return (await caches.match("/")) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(event.request);
    if (cached) return cached;
    const response = await fetch(event.request);
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(event.request, response.clone());
    }
    return response;
  })());
});
