/* Admin service worker: only shows push notifications (new paid order / new lead) and opens the admin when one is tapped. No caching. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: 'פרוטאין סטוק', body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    await self.registration.showNotification(d.title || 'פרוטאין סטוק', {
      body: d.body || '', tag: d.tag, renotify: true, lang: 'he', dir: 'rtl',
      icon: '/img/icon-192.png', badge: '/img/icon-192.png', data: { url: d.url || '/admin', kind: d.kind || '' },
    });
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    wins.forEach((w) => w.postMessage({ psAlert: 'refresh' }));   // open admin pages update their counts now
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/admin', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find((c) => new URL(c.url).pathname.startsWith('/admin'));
    if (w) { await w.focus(); w.postMessage({ psAlert: 'open', url }); return; }
    await self.clients.openWindow(url);
  })());
});
