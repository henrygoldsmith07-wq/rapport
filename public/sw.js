/* Rapport offline shell.
 *
 * The app is local-first, so a network outage should not make already-loaded
 * training data inaccessible. This worker caches successful same-origin GETs
 * and uses the cached copy of the requested route when a hard reload happens
 * offline. API calls are never cached.
 */

const LEGACY_CACHE_PREFIX = "rapport-shell-";
const scopePath = new URL(self.registration.scope).pathname;
// Cache Storage is shared by the whole origin even when service-worker scopes
// are not. Include the registration scope so /rapport/ and /preview/ cannot
// evict or serve each other's app shells.
const CACHE_PREFIX = `${LEGACY_CACHE_PREFIX}${encodeURIComponent(scopePath)}-`;
const CACHE_NAME = `${CACHE_PREFIX}v7`;
const CORE_ROUTE_PATHS = [
  "",
  "onboarding",
  "settings",
  "practise",
  "skills",
  "progress",
  "coach",
  "evidence",
];
const PUBLIC_SHELL_ASSET_PATHS = new Set([
  new URL("logo.svg", self.registration.scope).pathname,
  new URL("apple-touch-icon.png", self.registration.scope).pathname,
]);
const API_PATH = new URL("api", self.registration.scope).pathname.replace(/\/$/, "");

function isApiPath(pathname) {
  // Match both the API root itself and its descendants. The previous
  // `/api/` substring check missed an exact `/api` navigation, which meant a
  // cached response at that URL could be replayed while offline. Deriving the
  // path from the registration scope also keeps embedded deployments correct.
  return pathname === API_PATH || pathname.startsWith(`${API_PATH}/`);
}

// Every core route is precached, and activation waits for them, because a
// user who installs the app and then loses signal must still find the shell.
// The failure that made this hang was not the waiting: it was that a worker
// registered at a nested scope (/embedded/) resolves every route to a path
// that does not exist. Those fetches never settle quickly, and eight of them
// serialised past any reasonable budget.
//
// So the routes are fetched concurrently, and each is bounded. A route that
// does not exist fails fast instead of stalling the install, while the
// guarantee that matters - once the worker is active, the shell is cached -
// is preserved for every route that does exist.
const PRECACHE_ROUTE_TIMEOUT_MS = 4_000;

/**
 * Fetch with a deadline, returning undefined rather than rejecting.
 */
function fetchWithinBudget(url, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(url, { cache: "reload", signal: controller.signal })
    .catch(() => undefined)
    .finally(() => clearTimeout(timer));
}

self.addEventListener("install", (event) => {
  const scopeRoot = new URL("./", self.registration.scope).toString();
  event.waitUntil(
    Promise.all([
      self.skipWaiting(),
      caches.open(CACHE_NAME).then(async (cache) => {
        const assetUrls = new Set();

        await Promise.all(
          CORE_ROUTE_PATHS.map(async (path) => {
            const routeUrl = new URL(path, scopeRoot).toString();
            const response = await fetchWithinBudget(routeUrl, PRECACHE_ROUTE_TIMEOUT_MS);
            if (!response || !response.ok) return;

            await cache.put(routeUrl, response.clone());

            const html = await response.text();
            for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
              const value = match[1];
              if (!value || !value.includes("/_next/static/")) continue;
              const assetUrl = new URL(value, routeUrl);
              if (assetUrl.origin === self.location.origin) assetUrls.add(assetUrl.toString());
            }
          }),
        );

        await Promise.all(
          [...assetUrls].map(async (assetUrl) => {
            const asset = await fetchWithinBudget(assetUrl, PRECACHE_ROUTE_TIMEOUT_MS);
            if (asset && asset.ok) await cache.put(assetUrl, asset);
          }),
        );
      }),
    ]),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches.keys().then((keys) =>
        Promise.all(
          keys
            .filter((key) => {
              if (key === CACHE_NAME) return false;
              // A worker may retire only caches for its own scope. Root is the
              // sole deployment allowed to clean the pre-v6 unscoped caches;
              // an embedded deployment must not mistake those for its own.
              if (key.startsWith(CACHE_PREFIX)) return true;
              return scopePath === "/" && /^rapport-shell-v\d+$/.test(key);
            })
            .map((key) => caches.delete(key)),
        ),
      ),
    ]),
  );
});

function isSafeStaticAsset(url) {
  // Do not treat every same-origin file extension as application shell data.
  // Routes such as exports, attachments or future user-generated media may end
  // in .json/.png/.svg too. Only immutable Next build assets and Rapport's
  // explicit public shell assets belong in this long-lived offline cache.
  return url.pathname.includes("/_next/static/") || PUBLIC_SHELL_ASSET_PATHS.has(url.pathname);
}

function isCacheable(request, response) {
  if (request.method !== "GET") return false;
  if (!response || !response.ok || response.type === "opaque") return false;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (isApiPath(url.pathname)) return false;

  if (request.mode === "navigate") {
    // Query-string navigations can contain one-time auth or recovery tokens.
    return url.search === "";
  }

  return isSafeStaticAsset(url);
}

function canonicalNavigationUrl(request) {
  const url = new URL(request.url);
  url.search = "";
  url.hash = "";
  return url.toString();
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isApiPath(url.pathname)) return;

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
          // Never substitute a different cached page for the requested route.
          // Doing so can show the wrong screen (for example Coach at /settings)
          // and leaves the address bar inconsistent with the rendered content.
          const exact = await cache.match(canonicalNavigationUrl(request));
          if (exact) return exact;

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
    caches.open(CACHE_NAME).then(async (cache) => {
      // Cache Storage is origin-wide. Read only from this registration's cache:
      // caches.match(request) would allow an unrelated origin feature or another
      // Rapport scope to satisfy this request with stale or incompatible bytes.
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (isCacheable(request, response)) {
            const copy = response.clone();
            event.waitUntil(cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached ?? network;
    }),
  );
});
