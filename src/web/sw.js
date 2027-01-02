self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function safePath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/";
  const parsed = URL.parse(value, self.location.origin);
  return parsed && parsed.origin === self.location.origin ? parsed.pathname + parsed.search + parsed.hash : "/";
}

self.addEventListener("push", (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch {
      data = { body: event.data.text() };
    }
  }
  const title = typeof data.title === "string" && data.title ? data.title : "ClearSky Aurora";
  const body = typeof data.body === "string" ? data.body : "Clear skies and aurora activity detected.";
  const tag = typeof data.tag === "string" && data.tag ? data.tag : "clearsky-aurora";
  const url = safePath(data.url);
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = safePath(event.notification.data?.url);
  const targetUrl = new URL(path, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url === targetUrl && "focus" in client) return client.focus();
      }
      for (const client of windowClients) {
        if (new URL(client.url).origin === self.location.origin && "focus" in client) {
          if ("navigate" in client) return client.navigate(targetUrl).then(() => client.focus());
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
