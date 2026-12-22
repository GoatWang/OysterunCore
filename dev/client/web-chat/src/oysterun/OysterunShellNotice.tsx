import React, { useCallback, useEffect, useRef, useState } from 'react';
import { OysterunNotice } from './OysterunNotice';
import {
  OYSTERUN_TRAFFIC_LIMIT_EVENT,
  OYSTERUN_TRAFFIC_LIMIT_MESSAGE,
  getOysterunTrafficLimitHostUrl,
} from './oysterunTrafficLimit';
import { TrafficLimitIncreaseLine } from './TrafficLimitIncreaseLine';

export type OysterunShellNotice = {
  id: number;
  message: React.ReactNode;
  dedupeKey: string;
  error: boolean;
  durationMs: number | null;
  suppressAfterDismiss: boolean;
  compact: boolean;
  action?: { label: string; ariaLabel?: string; onClick?: () => void; href?: string };
  dismissLabel?: string;
  onDismiss?: () => void;
};

type Listener = (notice: OysterunShellNotice) => void;
export type OysterunShellNoticeHistoryEvent = {
  message: React.ReactNode;
  error: boolean;
  dedupeKey: string;
  action?: { label: string; ariaLabel?: string; onClick?: () => void; href?: string };
  createdAt: string;
  skipRemoteHistory?: boolean;
};
type HistoryRecorder = (event: OysterunShellNoticeHistoryEvent) => void;
const listeners = new Set<Listener>();
const resolvedListeners = new Set<(dedupeKey: string) => void>();
const dismissedDedupeKeys = new Set<string>();
let pendingNotices: OysterunShellNotice[] = [];
let historyRecorder: HistoryRecorder | null = null;
let pendingHistoryEvents: OysterunShellNoticeHistoryEvent[] = [];
// W9A: notices kept until the person closes them; a notice area that mounts later (the signed-in page is replaced
// while the Host connection is checked again) shows them again.
const keptNotices = new Map<string, OysterunShellNotice>();
let nextNoticeId = 0;

export const registerOysterunShellNoticeRecorder = (recorder: HistoryRecorder | null): void => {
  historyRecorder = recorder;
  if (historyRecorder && pendingHistoryEvents.length > 0) {
    const queued = pendingHistoryEvents;
    pendingHistoryEvents = [];
    queued.forEach((event) => historyRecorder?.(event));
  }
};

export const OYSTERUN_NOTICE_AUTO_DISMISS_MS = 4_000;

export const showOysterunShellNotice = (
  message: React.ReactNode,
  options: {
    error?: boolean;
    persistent?: boolean;
    durationMs?: number | null;
    dedupeKey?: string;
    suppressAfterDismiss?: boolean;
    compact?: boolean;
    action?: { label: string; ariaLabel?: string; onClick?: () => void; href?: string };
    dismissLabel?: string;
    /** Called when the person closes the notice with ×. */
    onDismiss?: () => void;
    /** Kept in page memory until closed, and shown again by a notice area that mounts later. */
    keepUntilDismissed?: boolean;
    /** Retain only in local notification history (do not POST /notifications/history). */
    skipRemoteHistory?: boolean;
  } = {}
): void => {
  const error = options.error ?? false;
  const persistent = options.persistent ?? error;
  // Legacy error callers often supply 3.2/4.2 second durations. P449 makes
  // errors persistent by default; only an explicit persistent:false opts out.
  const durationMs = persistent ? null : options.durationMs ?? OYSTERUN_NOTICE_AUTO_DISMISS_MS;
  // P781: every notice with the Oysterun-limit explanation is the same notice, whichever page reports it.
  const dedupeKey =
    message === OYSTERUN_TRAFFIC_LIMIT_MESSAGE
      ? `error:${OYSTERUN_TRAFFIC_LIMIT_MESSAGE}`
      : options.dedupeKey ??
        (typeof message === 'string' ? `${error ? 'error' : 'notice'}:${message}` : '');
  const suppressAfterDismiss = options.suppressAfterDismiss === true;
  if (suppressAfterDismiss && !options.dedupeKey?.trim()) {
    throw new Error('suppressAfterDismiss requires an explicit dedupeKey');
  }
  if (options.keepUntilDismissed && !options.dedupeKey?.trim()) {
    throw new Error('keepUntilDismissed requires an explicit dedupeKey');
  }
  const { action } = options;
  const compact = options.compact === true;
  if (dedupeKey && dismissedDedupeKeys.has(dedupeKey)) return;
  const alreadyKept = Boolean(dedupeKey && keptNotices.has(dedupeKey));
  if (!alreadyKept) {
    const historyEvent: OysterunShellNoticeHistoryEvent = {
      message,
      error,
      dedupeKey,
      action,
      createdAt: new Date().toISOString(),
      skipRemoteHistory:
        options.skipRemoteHistory === true || dedupeKey === OYSTERUN_TRAFFIC_LIMIT_NOTICE_KEY,
    };
    if (historyRecorder) {
      historyRecorder(historyEvent);
    } else {
      pendingHistoryEvents.push(historyEvent);
      if (pendingHistoryEvents.length > 20) pendingHistoryEvents.shift();
    }
  }
  nextNoticeId += 1;
  const notice = {
    id: nextNoticeId,
    message,
    dedupeKey,
    error,
    durationMs,
    suppressAfterDismiss,
    compact,
    action,
    onDismiss: options.onDismiss,
    dismissLabel: options.dismissLabel,
  };
  if (options.keepUntilDismissed) keptNotices.set(dedupeKey, notice);
  if (listeners.size === 0) {
    pendingNotices.push(notice);
    return;
  }
  listeners.forEach((listener) => listener(notice));
};

/**
 * Clears a caller-owned condition after it is no longer true. This removes an
 * active notice and permits the same dedupeKey to appear again if the
 * condition later returns. Dismissing with × suppresses that key until here.
 */
// P781: any page request the Relay refused because this Host's Oysterun traffic is used up shows one explanation at
// shell level. Its key is the default key of an error notice with the same text, so a page that shows the refused
// request's message joins this notice instead of adding another; once closed it stays closed for this page.
export const OYSTERUN_TRAFFIC_LIMIT_NOTICE_KEY = `error:${OYSTERUN_TRAFFIC_LIMIT_MESSAGE}`;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT, (event) => {
    const detail = (event as CustomEvent<{ hostUrl?: string }>).detail;
    const hostUrl = detail?.hostUrl || getOysterunTrafficLimitHostUrl();
    showOysterunShellNotice(
      <span data-testid="oysterun-traffic-limit-shell-notice">
        <span>{OYSTERUN_TRAFFIC_LIMIT_MESSAGE}</span>
        <TrafficLimitIncreaseLine bucket="oysterun" hostUrl={hostUrl} />
      </span>,
      {
        error: true,
        dedupeKey: OYSTERUN_TRAFFIC_LIMIT_NOTICE_KEY,
        suppressAfterDismiss: true,
        keepUntilDismissed: true,
        skipRemoteHistory: true,
      }
    );
  });
  window.addEventListener('oysterun-traffic-limit-cleared', () => {
    resolveOysterunShellNotice(OYSTERUN_TRAFFIC_LIMIT_NOTICE_KEY);
  });
}

export const resolveOysterunShellNotice = (dedupeKey: string): void => {
  if (!dedupeKey) return;
  dismissedDedupeKeys.delete(dedupeKey);
  keptNotices.delete(dedupeKey);
  pendingNotices = pendingNotices.filter((notice) => notice.dedupeKey !== dedupeKey);
  resolvedListeners.forEach((listener) => listener(dedupeKey));
};

export const subscribeOysterunShellNotice = (listener: Listener): (() => void) => {
  listeners.add(listener);
  if (listeners.size === 1 && pendingNotices.length > 0) {
    const pending = pendingNotices;
    pendingNotices = [];
    pending.forEach((notice) => listener(notice));
  }
  // A kept notice not closed yet is shown again by every new notice area (each area keeps one copy per dedupeKey).
  keptNotices.forEach((notice) => listener(notice));
  return () => {
    listeners.delete(listener);
  };
};

export function OysterunShellNoticeRegion({
  className,
  errorClassName,
}: {
  className: string;
  errorClassName: string;
}) {
  const [notices, setNotices] = useState<OysterunShellNotice[]>([]);
  const timersRef = useRef(new Map<number, number>());
  const noticesRef = useRef<OysterunShellNotice[]>([]);

  const commit = useCallback((next: OysterunShellNotice[]) => {
    noticesRef.current = next;
    setNotices(next);
  }, []);

  const remove = useCallback(
    (id: number) => {
      const timer = timersRef.current.get(id);
      if (timer !== undefined) window.clearTimeout(timer);
      timersRef.current.delete(id);
      commit(noticesRef.current.filter((notice) => notice.id !== id));
    },
    [commit]
  );

  useEffect(() => {
    const unsubscribeNotice = subscribeOysterunShellNotice((next) => {
      // Polling may report the same failure repeatedly. Keep the visible
      // instance instead of resetting its lifetime or flashing it again.
      if (
        next.dedupeKey &&
        noticesRef.current.some((notice) => notice.dedupeKey === next.dedupeKey)
      )
        return;
      commit([...noticesRef.current, next]);
      if (next.durationMs !== null) {
        const timer = window.setTimeout(() => remove(next.id), next.durationMs);
        timersRef.current.set(next.id, timer);
      }
    });
    const resolve = (dedupeKey: string) => {
      const matching = noticesRef.current.filter((notice) => notice.dedupeKey === dedupeKey);
      matching.forEach((notice) => {
        const timer = timersRef.current.get(notice.id);
        if (timer !== undefined) window.clearTimeout(timer);
        timersRef.current.delete(notice.id);
      });
      commit(noticesRef.current.filter((notice) => notice.dedupeKey !== dedupeKey));
    };
    resolvedListeners.add(resolve);
    return () => {
      unsubscribeNotice();
      resolvedListeners.delete(resolve);
    };
  }, [commit, remove]);

  useEffect(
    () => () => {
      timersRef.current.forEach((timer) => window.clearTimeout(timer));
      timersRef.current.clear();
      noticesRef.current = [];
    },
    []
  );

  if (!notices.length) return null;
  return (
    <>
      {notices.map((notice) => (
        <OysterunNotice
          key={notice.id}
          message={notice.message}
          error={notice.error}
          action={notice.action}
          compact={notice.compact}
          dismissLabel={notice.dismissLabel}
          className={`${className} ${notice.error ? errorClassName : ''}`}
          onDismiss={() => {
            if (notice.suppressAfterDismiss && notice.dedupeKey) {
              dismissedDedupeKeys.add(notice.dedupeKey);
            }
            if (notice.dedupeKey) keptNotices.delete(notice.dedupeKey);
            remove(notice.id);
            notice.onDismiss?.();
          }}
          data-oysterun-shell-notice-dedupe-key={notice.dedupeKey}
          data-oysterun-shell-notice-duration-ms={notice.durationMs ?? 'persistent'}
        />
      ))}
    </>
  );
}
