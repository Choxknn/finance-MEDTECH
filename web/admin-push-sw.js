const FALLBACK_URL = './?view=dashboard';

function safeTarget(value) {
  try {
    const target = new URL(value || FALLBACK_URL, self.location.origin);
    return target.origin === self.location.origin
      ? target
      : new URL(FALLBACK_URL, self.location.origin);
  } catch {
    return new URL(FALLBACK_URL, self.location.origin);
  }
}

self.addEventListener('push', event => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data?.text?.() || '' };
  }
  const title = String(payload.title || 'Finance MEDTECH').slice(0, 90);
  event.waitUntil(self.registration.showNotification(title, {
    body: String(payload.body || 'มีการแจ้งเตือนใหม่').slice(0, 180),
    icon: new URL('./medtech-mark-20261011.png', self.registration.scope).href,
    badge: new URL('./medtech-mark-20261011.png', self.registration.scope).href,
    tag: String(payload.tag || 'finance-medtech-admin').slice(0, 100),
    renotify: false,
    data: { url: safeTarget(payload.url).href },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = safeTarget(event.notification.data?.url).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
    for (const client of clients) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      if (typeof client.navigate === 'function') await client.navigate(target);
      if (typeof client.focus === 'function') return client.focus();
    }
    return self.clients.openWindow(target);
  }));
});
