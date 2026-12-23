/* Service worker for web push (T-717 part 4). It shows what the server sent and opens the app when
 * a notification is clicked. The payload is a small JSON object the worker built: { title, body, link }, where link is a path on this site.
 * Nothing sensitive is in it, and the click target must be a path on this site. */
self.addEventListener('push', (event) => {
  let data;
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title !== '' ? data.title : 'Autopilot';
  const body = typeof data.body === 'string' ? data.body : '';
  const link = typeof data.link === 'string' && data.link.startsWith('/') ? data.link : '/';
  event.waitUntil(self.registration.showNotification(title, { body, data: { link } }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = event.notification.data && event.notification.data.link;
  const url = new URL(
    typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? path : '/',
    self.location.origin,
  );
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const w of windows) {
        if (new URL(w.url).origin === url.origin && 'focus' in w) {
          // navigate() rejects for a window this worker does not control; open a new one then.
          return w
            .navigate(url.href)
            .then((moved) => (moved ?? w).focus())
            .catch(() => self.clients.openWindow(url.href));
        }
      }
      return self.clients.openWindow(url.href);
    }),
  );
});
