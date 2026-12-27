import { useEffect, useState } from 'react';

import * as OysterunHostClient from '../../OysterunHostClient';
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
// A shared monotonic `mailUnreadRevision` invalidates any outstanding GET when
// a newer local mutation, cross-tab publication, or auth-epoch change arrives.
const countListeners = new Set<(count: number) => void>();
const localTabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let crossTabChannel: BroadcastChannel | null = null;
let crossTabBound = false;
let mailUnreadRevision = 0;
let localPublishSeq = 0;
let lastAcceptedWatermark = { at: 0, seq: 0, tabId: '' };

type MailUnreadSyncPayload = {
  count: number;
  tabId: string;
  at: number;
  seq?: number;
};

function readHostAuthEpoch(): number | null {
  return typeof OysterunHostClient.getOysterunHostSignInEpoch === 'function'
    ? OysterunHostClient.getOysterunHostSignInEpoch()
    : null;
}

function isHostSignedOut(): boolean {
  return typeof OysterunHostClient.isOysterunHostSignedOut === 'function'
    ? OysterunHostClient.isOysterunHostSignedOut()
    : false;
}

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

  const incomingAt = typeof typed.at === 'number' && Number.isFinite(typed.at) ? typed.at : 0;
  const incomingSeq = typeof typed.seq === 'number' && Number.isFinite(typed.seq) ? typed.seq : null;
  const incomingTabId = typeof typed.tabId === 'string' ? typed.tabId : '';

  if (incomingAt > 0 && lastAcceptedWatermark.at > 0) {
    if (incomingAt < lastAcceptedWatermark.at) {
      return;
    }
    if (
      incomingAt === lastAcceptedWatermark.at &&
      incomingSeq !== null &&
      incomingTabId !== '' &&
      incomingTabId === lastAcceptedWatermark.tabId &&
      incomingSeq <= lastAcceptedWatermark.seq
    ) {
      return;
    }
  }

  if (incomingAt > lastAcceptedWatermark.at) {
    lastAcceptedWatermark = {
      at: incomingAt,
      seq: incomingSeq ?? 0,
      tabId: incomingTabId,
    };
  } else if (incomingAt === lastAcceptedWatermark.at && incomingAt > 0) {
    lastAcceptedWatermark = {
      at: incomingAt,
      seq:
        incomingTabId === lastAcceptedWatermark.tabId
          ? Math.max(lastAcceptedWatermark.seq, incomingSeq ?? 0)
          : incomingSeq ?? 0,
      tabId: incomingTabId || lastAcceptedWatermark.tabId,
    };
  }

  mailUnreadRevision += 1;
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
  try {
    if (typeof OysterunHostClient.subscribeOysterunHostAuthEpochChange === 'function') {
      OysterunHostClient.subscribeOysterunHostAuthEpochChange(() => {
        mailUnreadRevision += 1;
        lastAcceptedWatermark = { at: 0, seq: 0, tabId: '' };
      });
    }
  } catch {
    /* ignore optional auth subscription failures */
  }
}

export function publishMailUnreadCount(
  count: number,
  { broadcast = true }: { broadcast?: boolean } = {}
): void {
  const normalized = Math.max(0, Number(count) || 0);
  const now = Date.now();
  const seq = ++localPublishSeq;
  mailUnreadRevision += 1;
  if (now >= lastAcceptedWatermark.at) {
    lastAcceptedWatermark = { at: now, seq, tabId: localTabId };
  }
  notifyLocalMailUnreadListeners(normalized);
  if (!broadcast) return;
  ensureMailUnreadCrossTabSync();
  const payload: MailUnreadSyncPayload = {
    count: normalized,
    tabId: localTabId,
    at: now,
    seq,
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
    const refresh = () => {
      if (isHostSignedOut()) return;
      const requestRevision = ++mailUnreadRevision;
      const requestStartedAt = Date.now();
      const epochAtStart = readHostAuthEpoch();
      void OysterunHostClient.requestOysterunSessionSurface<{ unread_count: number }>(
        '/mail/unread-count'
      )
        .then((result) => {
          if (
            live &&
            !isHostSignedOut() &&
            requestRevision === mailUnreadRevision &&
            (epochAtStart === null || readHostAuthEpoch() === epochAtStart)
          ) {
            if (requestStartedAt > lastAcceptedWatermark.at) {
              lastAcceptedWatermark = { at: requestStartedAt, seq: 0, tabId: '' };
            }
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
