// Pagefold web: the app shell and the default faces, ready for a second visit
// with no network.
//
// The store index is not part of the install. It is fetched when the Store
// page opens, and this worker keeps that answer for the next visit.

const CACHE = "pagefold-v19";
const SHELL = [
  "/",
  "/index.html",
  "/whats-new.html",
  "/help.html",
  "/contact.html",
  "/privacy.html",
  "/signin.html",
  "/shelf.html",
  "/developer.html",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/fonts/inter.woff2",
  "/fonts/literata.woff2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      for (const path of SHELL) {
        try {
          const response = await fetch(path, { cache: "reload" });
          if (!response.ok) {
            continue;
          }
          await cache.put(path, response.clone());
          if (path === "/" || path === "/index.html") {
            const html = await response.text();
            for (const asset of assetsOf(html)) {
              try {
                const answer = await fetch(asset, { cache: "reload" });
                if (answer.ok) {
                  await cache.put(asset, answer);
                }
              } catch {
                // One missing asset does not stop the install.
              }
            }
          }
        } catch {
          // A path that is not there does not stop the install.
        }
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  // The service worker serves static assets only. Account calls and any
  // request that carries credentials or an authorization header go straight
  // to the network, so one account never sees another account's answer.
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    return;
  }
  if (request.headers.has("authorization")) {
    return;
  }
  if (request.credentials === "include" && request.mode !== "navigate") {
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, "/index.html"));
    return;
  }
  if (url.pathname === "/store-index.json") {
    event.respondWith(networkFirst(request, null));
    return;
  }
  event.respondWith(cacheFirst(request));
});

function assetsOf(html) {
  const found = new Set();
  const pattern = /(?:src|href)="([^"]+)"/g;
  let match = pattern.exec(html);
  while (match) {
    const value = match[1];
    if (
      value.startsWith("/") &&
      /\.(?:js|css|woff2|png|svg)$/.test(value.split("?")[0])
    ) {
      found.add(value);
    }
    match = pattern.exec(html);
  }
  return [...found];
}

/// The kept copy of a request.
///
/// A server behind a proxy can answer with a `Vary` header, and a request that
/// carries a slightly different header then misses a copy that is really the
/// same file. The address is what names a built file, so the copy is looked up
/// by address as well as by request.
async function kept(cache, request, fallback) {
  const path = new URL(request.url).pathname;
  return (
    (await cache.match(request, { ignoreVary: true })) ||
    (await cache.match(path, { ignoreVary: true })) ||
    (fallback ? await cache.match(fallback, { ignoreVary: true }) : null)
  );
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const known = await kept(cache, request, null);
  if (known) {
    return known;
  }
  try {
    // The WASM file keeps one address across releases and the host marks it
    // immutable, so a new cache version must read it past the browser cache.
    const fresh = new URL(request.url).pathname.startsWith("/wasm/") ? { cache: "reload" } : undefined;
    const answer = await fetch(request, fresh);
    if (answer.ok) {
      await cache.put(request, answer.clone());
    }
    return answer;
  } catch {
    return new Response("This part of Pagefold is not kept yet.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
}

async function networkFirst(request, fallback) {
  const cache = await caches.open(CACHE);
  let answer = null;
  try {
    answer = await fetch(request);
    if (answer.ok) {
      await cache.put(request, answer.clone());
    }
  } catch {
    answer = null;
  }
  // A server that cannot answer, or a proxy in front of it, must not take the
  // app away from a reader who has it already. A 4xx answer is real, so it is
  // passed on; a 5xx answer and a network failure use the kept copy.
  if (answer && answer.status < 500) {
    return answer;
  }
  const known = await kept(cache, request, fallback);
  if (known) {
    return known;
  }
  if (answer) {
    return answer;
  }
  return new Response("Pagefold is offline, and this page is not kept yet.", {
    status: 503,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}
