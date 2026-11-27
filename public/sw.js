self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch {}
  const fromBenita = d.from === 'benita';
  const title = fromBenita ? 'بنیتا' : 'متین';
  const body = fromBenita ? 'داره بهت زنگ می‌زنه 📞' : 'کارت داره ❤️';
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    list.forEach((c) => c.postMessage({ type: 'ring', from: d.from }));
    await self.registration.showNotification(title, {
      body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      vibrate: [700, 300, 700, 300, 700, 300, 700, 300, 700],
      tag: 'ring',
      renotify: true,
      requireInteraction: true,
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((l) =>
      l.length ? l[0].focus() : self.clients.openWindow('/')
    )
  );
});
