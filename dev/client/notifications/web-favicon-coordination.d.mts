import type { UnreadFaviconCoordinator } from "../session-data/completed-unread-favicon.mjs";

export const WEB_FAVICON_DB_NAME: string;
export const WEB_FAVICON_CHANNEL_NAME: string;
export const WEB_FAVICON_FOCUS_TTL_MS: number;
export const WEB_FAVICON_FOCUS_REFRESH_MS: number;

export type WebFaviconStore = {
  setFocus(tabId: string, at: number | null): Promise<void>;
  readFocusedTabs(tabId: string, currentTime: number, ttlMs: number): Promise<string[]>;
  readSeen(): Promise<Map<string, number>>;
  mergeSeen(entries: ReadonlyArray<{ session_id: string; stream_seq: number }>): Promise<boolean>;
};

export function webFaviconCoordinationAvailable(indexedDBImpl?: IDBFactory): boolean;

export function createIndexedDbFaviconStore(indexedDBImpl?: IDBFactory): WebFaviconStore;

export type WebFaviconCoordinator = UnreadFaviconCoordinator & {
  tabId: string;
  close(): void;
};

export function createWebFaviconCoordinator(input?: {
  store?: WebFaviconStore;
  createChannel?: (name: string) => {
    postMessage(message: unknown): void;
    onmessage: ((event: { data?: unknown }) => void) | null;
    close?(): void;
  } | null;
  now?: () => number;
  setIntervalImpl?: (callback: () => void, ms: number) => unknown;
  clearIntervalImpl?: (timer: unknown) => void;
  tabId?: string;
}): WebFaviconCoordinator;
