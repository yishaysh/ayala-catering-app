// Push-only Service Worker for Ayala Simply Delicious Admin notifications.
// Intentionally omits any fetch/cache handlers so API and media traffic stay untouched.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json() || {};
    } catch {
      try {
        payload = { body: event.data.text() };
      } catch {
        payload = {};
      }
    }
  }

  const orderId =
    typeof payload.orderId === 'string' && payload.orderId.trim()
      ? payload.orderId.trim()
      : null;

  const targetUrl =
    typeof payload.url === 'string' && payload.url.trim()
      ? payload.url.trim()
      : orderId
      ? `/?admin=1&order=${encodeURIComponent(orderId)}`
      : '/?admin=1';

  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim()
      : 'הזמנה חדשה';

  const body =
    typeof payload.body === 'string' && payload.body.trim()
      ? payload.body.trim()
      : '';

  const tag = typeof payload.tag === 'string' && payload.tag.trim() ? payload.tag.trim() : undefined;
  const options = {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    dir: 'rtl',
    lang: 'he',
    vibrate: [200, 100, 200],
    tag,
    renotify: Boolean(tag),
    data: {
      orderId,
      url: targetUrl,
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = (event.notification && event.notification.data) || {};
  const orderId = typeof data.orderId === 'string' ? data.orderId : null;
  const targetUrl =
    typeof data.url === 'string' && data.url.trim()
      ? data.url.trim()
      : orderId
      ? `/?admin=1&order=${encodeURIComponent(orderId)}`
      : '/?admin=1';

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        const origin = self.location.origin;
        for (const client of clientList) {
          if (client.url && client.url.startsWith(origin) && 'focus' in client) {
            return client.focus().then((focusedClient) => {
              const target = focusedClient || client;
              try {
                target.postMessage({
                  type: 'AYALA_OPEN_ORDER',
                  orderId,
                  url: targetUrl,
                });
              } catch {
                // Ignore postMessage failures on closing windows
              }
              return target;
            });
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
  );
});
