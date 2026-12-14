/* DexUp service worker: shows callout push notifications and opens the dashboard on click. */
self.addEventListener('install', () => {
  // A new version takes over at once rather than waiting for every tab to close.
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: event.data ? event.data.text() : 'DexUp' };
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'DexUp';
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/app';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      tag: url,
      renotify: true,
      data: { url },
    }),
  );
});

async function openCall(url) {
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const w of wins) {
    if (!w.url.startsWith(self.location.origin)) continue;
    try {
      const moved = 'navigate' in w ? await w.navigate(url) : null;
      return await (moved ?? w).focus();
    } catch {
      // navigate() fails for windows this worker does not control; open a new one instead.
      break;
    }
  }
  return self.clients.openWindow(url);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/app', self.location.origin).href;
  event.waitUntil(openCall(url).catch(() => self.clients.openWindow(url)));
});
