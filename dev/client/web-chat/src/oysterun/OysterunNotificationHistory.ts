import React from 'react';
import {
  oysterunSessionDataScope,
  requestOysterunSessionSurface,
} from './OysterunHostClient';
import {
  OYSTERUN_TRAFFIC_LIMIT_NOTICE_KEY,
  registerOysterunShellNoticeRecorder,
  type OysterunShellNoticeHistoryEvent,
} from './OysterunShellNotice';
import { isOysterunTrafficLimitActive } from './oysterunTrafficLimit';

export const MAX_NOTIFICATION_HISTORY = 20;
const LOCAL_STORAGE_PREFIX = 'oysterun:notification-history:v1:';

export type OysterunNotificationHistoryItem = {
  id: string;
  tone: 'error' | 'notice';
  title?: string | null;
  message: string;
  dedupe_key?: string | null;
  action_label?: string | null;
  action_href?: string | null;
  created_at: string;
  local_only?: boolean;
};

type NotificationHistoryResponse = {
  items?: OysterunNotificationHistoryItem[];
};

const historySubscribers = new Set<() => void>();

export function subscribeOysterunNotificationHistory(listener: () => void): () => void {
  historySubscribers.add(listener);
  return () => {
    historySubscribers.delete(listener);
  };
}

function notifyHistorySubscribers(): void {
  historySubscribers.forEach((listener) => listener());
}

export function extractNotificationHistoryText(node: React.ReactNode): {
  title: string | null;
  message: string;
} {
  let title: string | null = null;
  const parts: string[] = [];

  const walk = (value: React.ReactNode): void => {
    if (value === null || value === undefined || typeof value === 'boolean') return;
    if (typeof value === 'string' || typeof value === 'number') {
      const text = String(value).trim();
      if (text) parts.push(text);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (React.isValidElement(value)) {
      const props = value.props as { children?: React.ReactNode } | null;
      if (value.type === 'strong' && !title && parts.length === 0) {
        const strongParts: string[] = [];
        const collectStrong = (child: React.ReactNode): void => {
          if (typeof child === 'string' || typeof child === 'number') {
            const text = String(child).trim();
            if (text) strongParts.push(text);
          } else if (Array.isArray(child)) {
            child.forEach(collectStrong);
          } else if (React.isValidElement(child)) {
            collectStrong((child.props as { children?: React.ReactNode } | null)?.children);
          }
        };
        collectStrong(props?.children);
        const extracted = strongParts.join(' ').trim();
        if (extracted) {
          title = extracted;
          return;
        }
      }
      walk(props?.children);
    }
  };

  walk(node);
  const message = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (!message && title) {
    return { title: null, message: title };
  }
  return { title, message };
}

function storageKey(): string {
  return `${LOCAL_STORAGE_PREFIX}${oysterunSessionDataScope() || 'default'}`;
}

function readLocalCache(): OysterunNotificationHistoryItem[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(storageKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalCache(items: OysterunNotificationHistoryItem[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(storageKey(), JSON.stringify(items.slice(0, MAX_NOTIFICATION_HISTORY)));
  } catch {
    // Ignore storage quota / private browsing errors.
  }
}

function sortNewestFirst(
  items: OysterunNotificationHistoryItem[]
): OysterunNotificationHistoryItem[] {
  return [...items].sort((a, b) => {
    const diff = Date.parse(b.created_at || '') - Date.parse(a.created_at || '');
    if (Number.isFinite(diff) && diff !== 0) return diff;
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
}

export function mergeNotificationHistoryItems(
  hostItems: OysterunNotificationHistoryItem[],
  localItems: OysterunNotificationHistoryItem[]
): OysterunNotificationHistoryItem[] {
  const byDedupe = new Map<string, OysterunNotificationHistoryItem>();
  const byId = new Map<string, OysterunNotificationHistoryItem>();
  const ordered: OysterunNotificationHistoryItem[] = [];

  const insert = (item: OysterunNotificationHistoryItem) => {
    if (!item || !item.message?.trim()) return;
    const dedupe = item.dedupe_key?.trim() || '';
    if (dedupe) {
      const prior = byDedupe.get(dedupe);
      if (prior) {
        if (Date.parse(item.created_at || '') > Date.parse(prior.created_at || '')) {
          const index = ordered.indexOf(prior);
          if (index >= 0) ordered[index] = item;
          byDedupe.set(dedupe, item);
          byId.set(item.id, item);
        }
        return;
      }
      byDedupe.set(dedupe, item);
    }
    if (byId.has(item.id)) return;
    byId.set(item.id, item);
    ordered.push(item);
  };

  hostItems.forEach((item) => insert({ ...item, local_only: false }));
  localItems.filter((item) => item.local_only === true).forEach(insert);
  return sortNewestFirst(ordered).slice(0, MAX_NOTIFICATION_HISTORY);
}

function upsertLocalItem(
  items: OysterunNotificationHistoryItem[],
  next: OysterunNotificationHistoryItem
): OysterunNotificationHistoryItem[] {
  const dedupe = next.dedupe_key?.trim() || '';
  const filtered = items.filter((item) => {
    if (item.id === next.id) return false;
    if (dedupe && item.dedupe_key === dedupe) return false;
    return true;
  });
  return sortNewestFirst([next, ...filtered]).slice(0, MAX_NOTIFICATION_HISTORY);
}

export function formatNotificationHistoryTime(
  isoUtc: string,
  now: Date = new Date()
): string {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return '';
  const timePart = new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return timePart;
  const datePart = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
  }).format(date);
  return `${datePart}, ${timePart}`;
}

export function recordOysterunNotificationHistory(
  event: OysterunShellNoticeHistoryEvent
): void {
  const { title, message } = extractNotificationHistoryText(event.message);
  if (!message) return;
  const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const createdAt = event.createdAt || new Date().toISOString();
  const dedupeKey = event.dedupeKey?.trim() || null;
  const localEntry: OysterunNotificationHistoryItem = {
    id,
    tone: event.error ? 'error' : 'notice',
    title,
    message,
    dedupe_key: dedupeKey,
    action_label: event.action?.label?.trim() || null,
    action_href: event.action?.href?.trim() || null,
    created_at: createdAt,
    local_only: true,
  };
  writeLocalCache(upsertLocalItem(readLocalCache(), localEntry));
  notifyHistorySubscribers();

  if (
    event.skipRemoteHistory === true ||
    dedupeKey === OYSTERUN_TRAFFIC_LIMIT_NOTICE_KEY ||
    (typeof isOysterunTrafficLimitActive === 'function' && isOysterunTrafficLimitActive())
  ) {
    return;
  }

  void requestOysterunSessionSurface<NotificationHistoryResponse>('/notifications/history', {
    method: 'POST',
    body: JSON.stringify({
      id,
      tone: localEntry.tone,
      error: event.error,
      title: localEntry.title,
      message: localEntry.message,
      dedupe_key: localEntry.dedupe_key,
      action_label: localEntry.action_label,
      action_href: localEntry.action_href,
      created_at: localEntry.created_at,
    }),
  })
    .then((response) => {
      if (!Array.isArray(response?.items)) return;
      const localWithoutSynced = readLocalCache().filter((item) => {
        if (item.id === id) return false;
        if (dedupeKey && item.dedupe_key === dedupeKey) return false;
        return item.local_only === true;
      });
      writeLocalCache(mergeNotificationHistoryItems(response.items, localWithoutSynced));
      notifyHistorySubscribers();
    })
    .catch(() => {
      // Keep local_only entry so pure offline errors remain visible in the modal.
    });
}

export async function readOysterunNotificationHistory(): Promise<
  OysterunNotificationHistoryItem[]
> {
  const local = readLocalCache();
  if (typeof isOysterunTrafficLimitActive === 'function' && isOysterunTrafficLimitActive()) {
    return sortNewestFirst(local).slice(0, MAX_NOTIFICATION_HISTORY);
  }
  try {
    const response = await requestOysterunSessionSurface<NotificationHistoryResponse>(
      '/notifications/history',
      { method: 'GET' }
    );
    const hostItems = Array.isArray(response?.items) ? response.items : [];
    const merged = mergeNotificationHistoryItems(hostItems, local);
    writeLocalCache(merged);
    return merged;
  } catch {
    return sortNewestFirst(local).slice(0, MAX_NOTIFICATION_HISTORY);
  }
}

registerOysterunShellNoticeRecorder(recordOysterunNotificationHistory);
