export const WEB_NOTIFICATION_WATCHING_KEY_PREFIX: string;
export const WEB_NOTIFICATION_CLAIM_DB_NAME: string;
export const WEB_NOTIFICATION_CLAIM_LOCK_NAME: string;
export const WEB_NOTIFICATION_CLAIM_TTL_MS: number;
export const WEB_NOTIFICATION_WATCHING_TTL_MS: number;
export const WEB_NOTIFICATION_WATCHING_REFRESH_MS: number;

export function webNotificationClaimId(kind: "reply" | "mail" | "agent", id: string): string;

export function isDocumentWatched(documentObject?: Document): boolean;

export function decideWebNotificationPresentation(input: {
  sessionId?: string;
  watchedSessionIds?: readonly string[];
  bannerEnabled: boolean;
  soundEnabled: boolean;
}): { banner: boolean; sound: boolean; watched: boolean };

export type WebNotificationCoordinator = {
  tabId: string;
  claim(
    effect: "sound" | "banner",
    claimId: string,
    perform: () => Promise<boolean> | boolean
  ): Promise<boolean>;
  setWatchedSession(sessionId: string): void;
  getWatchedSessionIds(): string[];
};

export type WebNotificationClaimStore = {
  has(key: string, now: number, ttlMs: number): Promise<boolean>;
  put(key: string, record: { at: number; tab: string }): Promise<void>;
  remove(key: string): Promise<void>;
  insertIfAbsent(key: string, record: { at: number; tab: string }, now: number, ttlMs: number): Promise<boolean>;
  prune(now: number, ttlMs: number): Promise<void>;
};

export function createIndexedDbClaimStore(indexedDBImpl?: IDBFactory): WebNotificationClaimStore;

export function createWebNotificationCoordinator(input?: {
  storage?: Storage;
  locks?: LockManager;
  claimStore?: WebNotificationClaimStore;
  now?: () => number;
  tabId?: string;
}): WebNotificationCoordinator;

export function playWebNotificationSound(
  audioElement: HTMLAudioElement | null | undefined,
  options?: {
    onStatus?: (status: "played" | "blocked_by_browser") => void;
    timeoutMs?: number;
  }
): Promise<boolean>;
