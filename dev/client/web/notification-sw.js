self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// P403 E: same rule as dev/client/notifications/notification-open-target.mjs
// (this classic worker cannot import it): a notification for a Session Chat,
// opened on any already-open React /app page, switches Session in-page.
function sessionChatUrlSessionId(url) {
  let parsed;
  try {
    parsed = new URL(String(url || ""), self.location.origin);
  } catch (err) {
    return "";
  }
  const match = /^\/app\/sessions\/([^/]+)\/chat\/?$/.exec(parsed.pathname);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]).trim();
  } catch (err) {
    return "";
  }
}

function oysterunAppUrl(url) {
  try {
    const parsed = new URL(String(url || ""), self.location.origin);
    return parsed.pathname === "/app" || parsed.pathname.startsWith("/app/");
  } catch (err) {
    return false;
  }
}

function notificationOpenMessage(clientUrl, targetUrl, data) {
  if (!oysterunAppUrl(clientUrl)) return null;
  const targetSessionId = sessionChatUrlSessionId(targetUrl);
  const dataSessionId =
    data && typeof data.session_id === "string" ? data.session_id.trim() : "";
  const sessionId = dataSessionId || targetSessionId;
  if (!sessionId || targetSessionId !== sessionId) return null;
  return {
    type: "oysterunNotificationOpen",
    session_id: sessionId,
    focus_event_id:
      data && typeof data.focus_event_id === "string"
        ? data.focus_event_id.trim()
        : "",
    url: targetUrl,
  };
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = new URL(
    event.notification.data && event.notification.data.url
      ? event.notification.data.url
      : "/app",
    self.location.origin
  ).href;

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of windowClients) {
        const openMessage = notificationOpenMessage(
          client.url,
          targetUrl,
          event.notification.data
        );
        if (openMessage) {
          client.postMessage(openMessage);
        } else if ("navigate" in client && client.url !== targetUrl) {
          try {
            await client.navigate(targetUrl);
          } catch (err) {
            // Focus the existing client if navigation is not available.
          }
        }
        if ("focus" in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })()
  );
});
