/* eslint-disable no-restricted-globals */
const STATIC_CACHE = "yourprinter-static-v1";
const SAFE_STATIC_PREFIXES = ["/_next/static/", "/icons/"];
const SAFE_STATIC_EXACT = new Set(["/logo.png", "/manifest.webmanifest", "/splash-launch.jpg"]);

function isSafeStaticRequest(request) {
  if (request.method !== "GET") return false;
  if (request.headers.has("authorization")) return false;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }

  if (url.origin !== self.location.origin) return false;

  // Never cache API, auth, private pages, or document/payment routes
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/auth/") ||
    url.pathname.startsWith("/customer/") ||
    url.pathname.startsWith("/shop/")
  ) {
    return false;
  }

  if (SAFE_STATIC_EXACT.has(url.pathname)) return true;
  return SAFE_STATIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(["/splash-launch.jpg", "/icons/icon-192.png", "/logo.png"]))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      caches.keys().then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== STATIC_CACHE)
            .map((key) => caches.delete(key))
        )
      ),
      self.clients.claim(),
    ])
  );
});

self.addEventListener("fetch", (event) => {
  if (!isSafeStaticRequest(event.request)) {
    return;
  }

  event.respondWith(
    caches.open(STATIC_CACHE).then(async (cache) => {
      const cached = await cache.match(event.request);
      if (cached) {
        return cached;
      }
      const networkResponse = await fetch(event.request);
      if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
        cache.put(event.request, networkResponse.clone()).catch(() => {});
      }
      return networkResponse;
    })
  );
});

self.addEventListener("push", (event) => {
  if (!event.data) return;

  let payload = {
    title: "YourPrinter",
    body: "You have a new notification.",
    url: "/shop/orders",
    orderId: undefined,
    tag: "yourprinter-notification",
    type: "new_order",
  };

  try {
    const parsed = event.data.json();
    payload = { ...payload, ...parsed };
  } catch {
    payload.body = event.data.text() || payload.body;
  }

  const targetUrl =
    payload.url || (payload.orderId ? `/shop/orders?orderId=${payload.orderId}` : "/shop/orders");

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: payload.tag || (payload.orderId ? `new_order_${payload.orderId}` : "yourprinter"),
      renotify: true,
      requireInteraction: payload.type === "new_order",
      data: {
        url: targetUrl,
        orderId: payload.orderId,
      },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const targetPath = data.url || "/shop/orders";
  const targetUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clientList) => {
        for (const client of clientList) {
          if (client.url.startsWith(self.location.origin) && "focus" in client) {
            if ("navigate" in client) {
              try {
                await client.navigate(targetUrl);
              } catch {
                // Ignore if already on URL or navigation blocked
              }
            }
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
  );
});
