const CACHE_NAME = "fitness-world-gymos-v5";
const PREVIOUS_CACHE = "fitness-world-gymos-v4";
const APP_SHELL = ["/", "/manifest.webmanifest", "/favicon.svg", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((key) => key.startsWith("fitness-world-gymos-") && key !== CACHE_NAME && key !== PREVIOUS_CACHE)
    .map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

async function cachedResponse(request) {
  return (await (await caches.open(CACHE_NAME)).match(request)) ||
    (await (await caches.open(PREVIOUS_CACHE)).match(request));
}

async function storeResponse(request, response) {
  const cache = await caches.open(CACHE_NAME);
  await cache.put(request, response);
  const assets = (await cache.keys()).filter((key) => new URL(key.url).pathname.startsWith("/assets/"));
  await Promise.all(assets.slice(0, Math.max(0, assets.length - 80)).map((key) => cache.delete(key)));
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  const navigation = request.mode === "navigate";
  const immutableAsset = url.pathname.startsWith("/assets/");
  if (!navigation && !immutableAsset && !APP_SHELL.includes(url.pathname)) return;

  event.respondWith((async () => {
    if (immutableAsset) {
      const cached = await cachedResponse(request);
      if (cached) return cached;
    }
    const controller = new AbortController();
    const timer = navigation ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      const response = await fetch(request, navigation ? { signal: controller.signal } : {});
      // Never store authentication callback URLs or other navigation parameters.
      const safeNavigation = navigation && url.pathname === "/" && !url.search;
      if (response.ok && (safeNavigation || (!navigation && !url.search))) {
        event.waitUntil(storeResponse(request, response.clone()).catch(() => {}));
      }
      return response;
    } catch {
      if (navigation) return (await cachedResponse("/")) || Response.error();
      return (await cachedResponse(request)) || Response.error();
    } finally {
      if (timer) clearTimeout(timer);
    }
  })());
});
