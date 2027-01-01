const CACHE_NAME = "fitness-world-gymos-v4";
const PREVIOUS_CACHE = "fitness-world-gymos-v3";
const APP_SHELL = ["/", "/manifest.webmanifest", "/favicon.svg", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys
      .filter((key) => key.startsWith("fitness-world-gymos-") && key !== CACHE_NAME && key !== PREVIOUS_CACHE)
      .map((key) => caches.delete(key)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  const navigation = request.mode === "navigate";
  const immutableAsset = url.pathname.startsWith("/assets/");
  if (!navigation && !immutableAsset && !APP_SHELL.includes(url.pathname)) return;

  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (immutableAsset && cached) return cached;
    try {
      const response = await fetch(request, navigation ? { signal: AbortSignal.timeout(8000) } : {});
      if (response.ok) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {}));
      }
      return response;
    } catch {
      if (cached) return cached;
      if (navigation) return (await caches.match("/")) || Response.error();
      return Response.error();
    }
  })());
});
