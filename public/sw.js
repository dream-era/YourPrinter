/* eslint-disable no-restricted-globals */
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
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
      icon: "/logo.png",
      badge: "/logo.png",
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
