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
// A shared monotonic epoch + read sequence invalidates any outstanding GET or
// out-of-order mutation response when a newer local mutation, cross-tab
// publication, Host Mail WS event, or auth-epoch change arrives.
const countListeners = new Set<(count: number) => void>();
const conflictReconcileListeners = new Set<() => void>();
const localTabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let crossTabChannel: BroadcastChannel | null = null;
let crossTabBound = false;
let mailUnreadEpoch = 0;
let mailUnreadReadSeq = 0;
let lastAcceptedReadSeq = 0;
let localPublishSeq = 0;
let lastAcceptedWatermark = { at: 0, seq: 0, tabId: '' };

export type MailUnreadReadToken = {
  seq: number;
  epoch: number;
  authEpoch: number | null;
  startedAt: number;
};

export type MailUnreadMutationToken = {
  seq: number;
  epoch: number;
  authEpoch: number | null;
  startedAt: number;
};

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

function broadcastMailUnreadPayload(count: number, observedAt: number): void {
  ensureMailUnreadCrossTabSync();
  const normalized = Math.max(0, Number(count) || 0);
  const seq = ++localPublishSeq;
  const at = Math.max(observedAt, lastAcceptedWatermark.at);
  lastAcceptedWatermark = { at, seq, tabId: localTabId };
  const payload: MailUnreadSyncPayload = {
    count: normalized,
    tabId: localTabId,
    at,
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

function applyCrossTabMailUnreadPayload(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  if (isHostSignedOut()) return;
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
    if (
      incomingAt === lastAcceptedWatermark.at &&
      lastAcceptedWatermark.tabId !== '' &&
      incomingTabId !== '' &&
      incomingTabId !== lastAcceptedWatermark.tabId
    ) {
      // Two tabs committed in the exact same wall-clock millisecond: do not let an
      // arbitrary peer order overwrite local truth; invalidate in-flight reads and
      // reconcile passively against Host truth.
      mailUnreadEpoch += 1;
      conflictReconcileListeners.forEach((listener) => listener());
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

  mailUnreadEpoch += 1;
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
        mailUnreadEpoch += 1;
        lastAcceptedWatermark = { at: 0, seq: 0, tabId: '' };
      });
    }
  } catch {
    /* ignore optional auth subscription failures */
  }
  try {
    if (typeof OysterunHostClient.subscribeOysterunHostSignInState === 'function') {
      OysterunHostClient.subscribeOysterunHostSignInState((signedIn) => {
        if (!signedIn) {
          mailUnreadEpoch += 1;
          lastAcceptedWatermark = { at: 0, seq: 0, tabId: '' };
        }
      });
    }
  } catch {
    /* ignore optional auth subscription failures */
  }
}

export function subscribeMailUnreadCount(listener: (count: number) => void): () => void {
  ensureMailUnreadCrossTabSync();
  countListeners.add(listener);
  return () => {
    countListeners.delete(listener);
  };
}

export function subscribeMailUnreadConflictReconcile(listener: () => void): () => void {
  ensureMailUnreadCrossTabSync();
  conflictReconcileListeners.add(listener);
  return () => {
    conflictReconcileListeners.delete(listener);
  };
}

export function invalidateMailUnreadReads(): void {
  ensureMailUnreadCrossTabSync();
  mailUnreadEpoch += 1;
}

export function beginMailUnreadRead(): MailUnreadReadToken {
  ensureMailUnreadCrossTabSync();
  return {
    seq: ++mailUnreadReadSeq,
    epoch: mailUnreadEpoch,
    authEpoch: readHostAuthEpoch(),
    startedAt: Date.now(),
  };
}

export function beginMailUnreadMutation(): MailUnreadMutationToken {
  ensureMailUnreadCrossTabSync();
  mailUnreadEpoch += 1;
  return {
    seq: ++mailUnreadReadSeq,
    epoch: mailUnreadEpoch,
    authEpoch: readHostAuthEpoch(),
    startedAt: Date.now(),
  };
}

export function commitMailUnreadRead(
  token: MailUnreadReadToken,
  count: number,
  { broadcast = false }: { broadcast?: boolean } = {}
): boolean {
  if (isHostSignedOut()) return false;
  if (token.authEpoch !== null && readHostAuthEpoch() !== token.authEpoch) return false;
  if (token.epoch !== mailUnreadEpoch) return false;
  if (token.seq <= lastAcceptedReadSeq) return false;
  if (lastAcceptedWatermark.at > 0 && token.startedAt < lastAcceptedWatermark.at) return false;

  const normalized = Math.max(0, Number(count) || 0);
  lastAcceptedReadSeq = token.seq;
  if (broadcast) {
    mailUnreadEpoch += 1;
    notifyLocalMailUnreadListeners(normalized);
    broadcastMailUnreadPayload(normalized, token.startedAt);
  } else {
    if (token.startedAt > lastAcceptedWatermark.at) {
      lastAcceptedWatermark = { at: token.startedAt, seq: 0, tabId: '' };
    }
    notifyLocalMailUnreadListeners(normalized);
  }
  return true;
}

export function commitMailUnreadMutation(
  token: MailUnreadMutationToken,
  count: number,
  { broadcast = true }: { broadcast?: boolean } = {}
): boolean {
  if (isHostSignedOut()) return false;
  if (token.authEpoch !== null && readHostAuthEpoch() !== token.authEpoch) return false;
  if (token.epoch !== mailUnreadEpoch) return false;
  if (lastAcceptedWatermark.at > 0 && token.startedAt < lastAcceptedWatermark.at) return false;

  const normalized = Math.max(0, Number(count) || 0);
  lastAcceptedReadSeq = Math.max(lastAcceptedReadSeq, token.seq);
  mailUnreadEpoch += 1;
  notifyLocalMailUnreadListeners(normalized);
  if (broadcast) {
    broadcastMailUnreadPayload(normalized, token.startedAt);
  }
  return true;
}

export function publishMailUnreadCount(
  count: number,
  { broadcast = true }: { broadcast?: boolean } = {}
): void {
  const normalized = Math.max(0, Number(count) || 0);
  const now = Date.now();
  mailUnreadEpoch += 1;
  lastAcceptedReadSeq = ++mailUnreadReadSeq;
  notifyLocalMailUnreadListeners(normalized);
  if (!broadcast) {
    if (now >= lastAcceptedWatermark.at) {
      lastAcceptedWatermark = { at: now, seq: ++localPublishSeq, tabId: localTabId };
    }
    return;
  }
  broadcastMailUnreadPayload(normalized, now);
}

// `refreshKey`: a change reads the count again (the sidebar tile passes
// whether the Mail pages are shown, so leaving them refreshes it).
export function useMailUnreadCount(enabled = true, refreshKey = ''): number {
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    return subscribeMailUnreadCount((count) => setUnread(Math.max(0, count)));
  }, [enabled]);

  useEffect(() => {
    if (!enabled || typeof document.querySelector !== 'function') return;
    let live = true;
    const refresh = () => {
      if (isHostSignedOut()) return;
      const token = beginMailUnreadRead();
      void OysterunHostClient.requestOysterunSessionSurface<{ unread_count: number }>(
        '/mail/unread-count'
      )
        .then((result) => {
          if (!live) return;
          commitMailUnreadRead(token, Math.max(0, Number(result.unread_count) || 0), {
            broadcast: false,
          });
        })
        .catch(() => {});
    };
    refresh();
    const stop = subscribeMailChanges(() => {
      invalidateMailUnreadReads();
      refresh();
    });
    const stopConflict = subscribeMailUnreadConflictReconcile(() => {
      refresh();
    });
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      live = false;
      stop();
      stopConflict();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, refreshKey]);

  return unread;
}
