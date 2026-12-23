/* Pickleball Vân Trì Service Worker - push notifications */
'use strict';

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (_) {
    payload = { body: event.data ? event.data.text() : '' };
  }

  const title = String(payload.title || 'Pickleball Vân Trì');
  const options = {
    body: String(payload.body || 'Bạn có thông báo mới từ sân.'),
    data: { url: payload.url || '/' },
    // Không yêu cầu trình duyệt tắt âm thanh thông báo.
    silent: false,
    // Rung trên các trình duyệt/thiết bị có hỗ trợ Notification.vibrate.
    vibrate: [250, 120, 250, 120, 450],
    renotify: false
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();

  let target = self.location.origin + '/';
  try {
    const parsed = new URL(
      (event.notification.data && event.notification.data.url) || '/',
      self.location.origin
    );
    if (parsed.origin === self.location.origin) target = parsed.href;
  } catch (_) {}

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true
    });

    for (const client of windows) {
      if ('focus' in client) {
        await client.focus();
        if ('navigate' in client && client.url !== target) {
          await client.navigate(target);
        }
        return;
      }
    }

    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
