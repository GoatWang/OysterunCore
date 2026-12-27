import { useEffect, useState } from 'react';

import { requestOysterunSessionSurface } from '../../OysterunHostClient';
import { subscribeMailChanges } from './MailNotificationAdapter';

export const MAIL_UNREAD_SYNC_STORAGE_KEY = 'oysterun-mail-unread-sync-v1';
export const MAIL_UNREAD_SYNC_CHANNEL_NAME = 'oysterun-mail-unread-v1';

export function formatMailUnreadCount(unread: number): string {
  if (unread <= 0) return '';
  return unread > 99 ? '99+' : String(unread);
}

// P421 / P870: the Mail page reads the count again after each read, unread,
// archive and delete; the always-mounted sidebar Mail tile follows it in this
// tab AND across other Oysterun tabs in real time via BroadcastChannel + storage.
const countListeners = new Set<(count: number) => void>();
const localTabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let crossTabChannel: BroadcastChannel | null = null;
let crossTabBound = false;

type MailUnreadSyncPayload = {
  count: number;
  tabId: string;
  at: number;
};

function notifyLocalMailUnreadListeners(count: number): void {
  const normalized = Math.max(0, Number(count) || 0);
  countListeners.forEach((listener) => listener(normalized));
}

function applyCrossTabMailUnreadPayload(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  const typed = payload as Partial<MailUnreadSyncPayload>;
  if (typed.tabId === localTabId) return;
  const count = Number(typed.count);
  if (!Number.isFinite(count) || count < 0) return;
  notifyLocalMailUnreadListeners(count);
}

function ensureMailUnreadCrossTabSync(): void {
  if (crossTabBound) return;
  crossTabBound = true;
  try {
    if (typeof BroadcastChannel === 'function') {
      crossTabChannel = new BroadcastChannel(MAIL_UNREAD_SYNC_CHANNEL_NAME);
      crossTabChannel.onmessage = (event: MessageEvent) => {
        applyCrossTabMailUnreadPayload(event?.data);
      };
    }
  } catch {
    crossTabChannel = null;
  }
  try {
    window.addEventListener?.('storage', (event: StorageEvent) => {
      if (event.key !== MAIL_UNREAD_SYNC_STORAGE_KEY || !event.newValue) return;
      try {
        applyCrossTabMailUnreadPayload(JSON.parse(event.newValue));
      } catch {
        /* ignore malformed sync record */
      }
    });
  } catch {
    /* ignore non-DOM environments */
  }
}

export function publishMailUnreadCount(
  count: number,
  { broadcast = true }: { broadcast?: boolean } = {}
): void {
  const normalized = Math.max(0, Number(count) || 0);
  notifyLocalMailUnreadListeners(normalized);
  if (!broadcast) return;
  ensureMailUnreadCrossTabSync();
  const payload: MailUnreadSyncPayload = {
    count: normalized,
    tabId: localTabId,
    at: Date.now(),
  };
  try {
    crossTabChannel?.postMessage(payload);
  } catch {
    /* ignore BroadcastChannel errors */
  }
  try {
    window.localStorage?.setItem(MAIL_UNREAD_SYNC_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage quota / unavailable errors */
  }
}

// `refreshKey`: a change reads the count again (the sidebar tile passes
// whether the Mail pages are shown, so leaving them refreshes it).
export function useMailUnreadCount(enabled = true, refreshKey = ''): number {
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    ensureMailUnreadCrossTabSync();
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
