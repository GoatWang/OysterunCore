import { useEffect, useState } from 'react';

import { requestOysterunSessionSurface } from '../../OysterunHostClient';
import { subscribeMailChanges } from './MailNotificationAdapter';

export function formatMailUnreadCount(unread: number): string {
  if (unread <= 0) return '';
  return unread > 99 ? '99+' : String(unread);
}

// P421: the Mail page reads the count again after each read, unread,
// archive and delete; the always-mounted sidebar Mail tile follows it.
const countListeners = new Set<(count: number) => void>();

export function publishMailUnreadCount(count: number): void {
  countListeners.forEach((listener) => listener(count));
}

// `refreshKey`: a change reads the count again (the sidebar tile passes
// whether the Mail pages are shown, so leaving them refreshes it).
export function useMailUnreadCount(enabled = true, refreshKey = ''): number {
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const listener = (count: number) => setUnread(Math.max(0, count));
    countListeners.add(listener);
    return () => {
      countListeners.delete(listener);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || typeof document.querySelector !== 'function') return;
    let live = true;
    let requested = 0;
    const refresh = () => {
      const request = ++requested;
      void requestOysterunSessionSurface<{ unread_count: number }>('/mail/unread-count')
        .then((result) => {
          if (live && request === requested) {
            setUnread(Math.max(0, Number(result.unread_count) || 0));
          }
        })
        .catch(() => {});
    };
    refresh();
    const stop = subscribeMailChanges(refresh);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      live = false;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, refreshKey]);

  return unread;
}
