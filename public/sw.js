/* Rapport offline shell.
 *
 * The app is local-first, so a network outage should not make already-loaded
 * training data inaccessible. This worker caches successful same-origin GETs
 * and uses the most recent cached navigation response when a hard reload
 * happens offline. API calls are never cached.
 */

const CACHE_NAME = "rapport-shell-v2";

self.addEventListener("install", (event) => {
  const scopeRoot = new URL("./", self.registration.scope).toString();
  event.waitUntil(
    Promise.all([
      self.skipWaiting(),
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const response = await fetch(scopeRoot, { cache: "reload" });
          if (!response.ok) return;

          await cache.put(scopeRoot, response.clone());

          const html = await response.text();
          const assetUrls = Array.from(
            html.matchAll(/(?:src|href)=["']([^"']+)["']/g),
            (match) => match[1],
          )
            .filter((value) => value && value.includes("/_next/static/"))
            .map((value) => new URL(value, scopeRoot).toString())
            .filter((value) => new URL(value).origin === self.location.origin);

          await Promise.allSettled(
            [...new Set(assetUrls)].map(async (assetUrl) => {
              const asset = await fetch(assetUrl, { cache: "reload" });
              if (asset.ok) await cache.put(assetUrl, asset);
            }),
          );
        } catch {
          // First install can still complete if the network disappears halfway
          // through; runtime caching will fill any missing pieces later.
        }
      }),
    ]),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches.keys().then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      ),
    ]),
  );
});

function isSafeStaticAsset(url) {
  return (
    url.pathname.includes("/_next/static/") ||
    /\.(?:css|js|woff2?|png|jpe?g|webp|svg|ico)$/i.test(url.pathname)
  );
}

function isCacheable(request, response) {
  if (request.method !== "GET") return false;
  if (!response || !response.ok || response.type === "opaque") return false;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.includes("/api/")) return false;

  if (request.mode === "navigate") {
    // Query-string navigations can contain one-time auth or recovery tokens.
    return url.search === "";
  }

  return isSafeStaticAsset(url);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.includes("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (isCacheable(request, response)) {
            const copy = response.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)),
            );
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          const exact = await cache.match(request);
          if (exact) return exact;

          const keys = await cache.keys();
          for (const cachedRequest of keys.reverse()) {
            const cachedResponse = await cache.match(cachedRequest);
            if (
              cachedResponse &&
              (cachedRequest.mode === "navigate" ||
                cachedResponse.headers.get("content-type")?.includes("text/html"))
            ) {
              return cachedResponse;
            }
          }

          return new Response(
            "<!doctype html><html><body><main><h1>Rapport</h1><p>This page has not been cached yet. Reconnect once, then try again.</p></main></body></html>",
            { headers: { "content-type": "text/html; charset=utf-8" }, status: 503 },
          );
        }),
    );
    return;
  }

  if (!isSafeStaticAsset(url)) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (isCacheable(request, response)) {
            const copy = response.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)),
            );
          }
          return response;
        })
        .catch(() => cached);

      return cached ?? network;
    }),
  );
});
