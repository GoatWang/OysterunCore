import type { BrowserNotificationSoundStatus } from "./browser-notification-capability.mjs";

export const WEB_NOTIFICATION_WATCHING_KEY_PREFIX: string;
export const WEB_NOTIFICATION_WATCHING_MAIL_KEY_PREFIX: string;
export const WEB_NOTIFICATION_CLAIM_DB_NAME: string;
export const WEB_NOTIFICATION_CLAIM_LOCK_NAME: string;
export const WEB_NOTIFICATION_BANNER_LOCK_NAME: string;
export const WEB_NOTIFICATION_SOUND_LOCK_NAME: string;
export const WEB_NOTIFICATION_CLAIM_TTL_MS: number;
export const WEB_NOTIFICATION_WATCHING_TTL_MS: number;
export const WEB_NOTIFICATION_WATCHING_REFRESH_MS: number;
export const WEB_NOTIFICATION_FOCUSED_LOCKED_SOUND_YIELD_MS: number;
export const WEB_NOTIFICATION_BACKGROUND_SOUND_YIELD_MS: number;

export function webNotificationClaimId(
  kind: "reply" | "mail" | "agent" | "test",
  id: string
): string;

export function webNotificationClaimLockName(effect: "sound" | "banner"): string;

export function isDocumentWatched(documentObject?: Document): boolean;

export function decideWebNotificationPresentation(input: {
  sessionId?: string;
  watchedSessionIds?: readonly string[];
  mailId?: string;
  watchedMailIds?: readonly string[];
  bannerEnabled: boolean;
  soundEnabled: boolean;
}): { banner: boolean; sound: boolean; watched: boolean };

export type WebNotificationCoordinator = {
  tabId: string;
  claim(
    effect: "sound" | "banner",
    claimId: string,
    perform: () => Promise<boolean> | boolean,
    options?: { skipPriorityYield?: boolean }
  ): Promise<boolean>;
  setWatchedSession(sessionId: string): void;
  getWatchedSessionIds(): string[];
  setWatchedMail(mailId: string): void;
  getWatchedMailIds(): string[];
};

export type WebNotificationClaimStore = {
  has(key: string, now: number, ttlMs: number): Promise<boolean>;
  put(key: string, record: { at: number; tab: string }): Promise<void>;
  remove(key: string): Promise<void>;
  insertIfAbsent(
    key: string,
    record: { at: number; tab: string },
    now: number,
    ttlMs: number
  ): Promise<boolean>;
  prune(now: number, ttlMs: number): Promise<void>;
};

export function createIndexedDbClaimStore(indexedDBImpl?: IDBFactory): WebNotificationClaimStore;

export function createWebNotificationCoordinator(input?: {
  storage?: Storage;
  locks?: LockManager;
  claimStore?: WebNotificationClaimStore;
  now?: () => number;
  tabId?: string;
  documentObject?: Document;
  isAudioUnlocked?: () => boolean;
  getSoundPriority?: () => number;
  focusedLockedSoundYieldMs?: number;
  backgroundSoundYieldMs?: number;
  setTimeoutImpl?: typeof setTimeout;
}): WebNotificationCoordinator;

export function classifyWebNotificationSoundError(
  err: unknown,
  audioElement?: HTMLAudioElement | null
): Exclude<BrowserNotificationSoundStatus, "disabled" | "enabled_not_tested" | "played">;

export function playWebNotificationSound(
  audioElement: HTMLAudioElement | null | undefined,
  options?: {
    onStatus?: (
      status: Exclude<BrowserNotificationSoundStatus, "disabled" | "enabled_not_tested">
    ) => void;
    timeoutMs?: number;
    setTimeoutImpl?: typeof setTimeout;
    clearTimeoutImpl?: typeof clearTimeout;
  }
): Promise<boolean>;

export function selectWebNotificationSoundSources(
  sources: { oggUrl?: string; mp3Url?: string; m4aUrl?: string },
  probeAudio?: Pick<HTMLAudioElement, "canPlayType"> | null
): string[];

export type WebNotificationAudioPlayer = {
  play(options?: {
    onStatus?: (
      status: Exclude<BrowserNotificationSoundStatus, "disabled" | "enabled_not_tested">
    ) => void;
    fromUserGesture?: boolean;
  }): Promise<boolean>;
  unlock(): Promise<boolean>;
  bindLifecycle(): () => void;
  checkHealthOnWake(): void;
  isUnlocked(): boolean;
  getSelectedSources(): string[];
  getCurrentSource(): string;
  dispose(): void;
};

export function createWebNotificationAudioPlayer(input?: {
  oggUrl?: string;
  mp3Url?: string;
  m4aUrl?: string;
  createAudio?: (src: string) => HTMLAudioElement | null;
  onStatus?: (
    status: Exclude<BrowserNotificationSoundStatus, "disabled" | "enabled_not_tested">
  ) => void;
  timeoutMs?: number;
  windowObject?: Window;
  documentObject?: Document;
  setTimeoutImpl?: typeof setTimeout;
  clearTimeoutImpl?: typeof clearTimeout;
}): WebNotificationAudioPlayer;
