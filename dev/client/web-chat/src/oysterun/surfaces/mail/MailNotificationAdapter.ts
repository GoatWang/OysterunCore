import { subscribeOysterunHostNotificationFeeds } from '../../OysterunWebNotifications';

const listeners = new Set<() => void>();
let stopFeed: (() => void) | undefined;

// Share the app-owned Mail feed ONLY (`/notifications/mail`); on iOS WebView
// this avoids opening unused `/notifications/complete-message` and `/notifications/agent`
// sockets. The normalized boundary accepts only a committed Mail item with a
// canonical `/app/mail/` target.
export function subscribeMailChanges(onCommitted: () => void): () => void {
  listeners.add(onCommitted);
  stopFeed ??= subscribeOysterunHostNotificationFeeds(
    (notification) => {
      if (notification.kind === 'mail') listeners.forEach((listener) => listener());
    },
    { feeds: ['mail'] }
  );
  return () => {
    listeners.delete(onCommitted);
    // React replaces one route with the next in the same turn. Delay teardown
    // so the App keeps its single feed connection across that remount.
    queueMicrotask(() => {
      if (listeners.size || !stopFeed) return;
      stopFeed();
      stopFeed = undefined;
    });
  };
}
