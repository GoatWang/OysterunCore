import { App } from '@capacitor/app';
import { PushNotifications } from '@capacitor/push-notifications';
import { isOysterunIOSApp } from './device/OysterunDevice';
import * as OysterunHostClient from './OysterunHostClient';
import {
  readOysterunPushRegistrationStatus,
  recordOysterunRouteCNavigationDiagnostic,
  registerOysterunPushToken,
  resolveOysterunIOSPushRegistrationIdentity,
  sendOysterunPushTestNotification,
  type OysterunPushRegistrationStatus,
  type OysterunPushTestResponse,
} from './OysterunHostClient';
import { getSessionChatUrlSessionId } from '../../../notifications/notification-open-target.mjs';
import { sha256Hex } from '../../../connectivity/sha256.mjs';
import { openOysterunAppPath } from './OysterunInAppNavigation';

const OYSTERUN_IOS_APNS_REGISTERED_KEY = 'oysterun-ios-apns-remote-registered-v1';
const OYSTERUN_IOS_APNS_TOKEN_KEY = 'oysterun-ios-apns-token-v1';
const OYSTERUN_IOS_APNS_INVALID_RETRY_KEY = 'oysterun-ios-apns-invalid-retry-v1';
// Shared across dashboard/chat document navigation, but reset with the WebView process.
const OYSTERUN_IOS_APNS_PROCESS_REGISTRATION_KEY = 'oysterun-ios-apns-process-registration-v1';
const OYSTERUN_IOS_NOTIFICATION_SOUND_ENABLED_KEY = 'oysterun-ios-notification-sound-enabled-v1';
const OYSTERUN_HOST_NOTIFICATION_SOUND_PREFS_KEY = 'oysterun-host-notification-sound-prefs-v1';
const OYSTERUN_NOTIFICATION_SOUND_PREFS_CHANNEL = 'oysterun-notification-sound-prefs-v1';
const OYSTERUN_IOS_APNS_INVALID_RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const OYSTERUN_IOS_APNS_REGISTRATION_TIMEOUT_MS = 10 * 1000;
const OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS = [0, 3000, 10000] as const;
export const OYSTERUN_IOS_SILENT_NOTIFICATION_SOUND = 'oysterun_silent.caf';

export type OysterunNotificationSoundPreferences = {
  webSoundEnabled: boolean;
  appSoundEnabled: boolean;
  loaded: boolean;
};

export type OysterunHostPreferencesSyncToken = {
  seq: number;
  mutationEpoch: number;
  authEpoch: number | null;
  kind: 'read' | 'write';
  startedAt: number;
};

type OysterunNotificationSoundPrefsStorageRecord = {
  web_sound_enabled: boolean;
  app_sound_enabled: boolean;
  updated_at?: number;
  seq?: number;
  tab_id?: string;
  source?: 'read' | 'write';
};

let notificationSoundPreferences: OysterunNotificationSoundPreferences | null = null;
const notificationSoundPreferenceListeners = new Set<
  (prefs: OysterunNotificationSoundPreferences) => void
>();
let notificationSoundPrefsSyncBound = false;
let notificationSoundPrefsChannel: BroadcastChannel | null = null;
const localSoundPrefsTabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let localSoundPrefsPublishSeq = 0;
let prefsSyncSeq = 0;
let prefsMutationEpoch = 0;
let lastAppliedPrefsSeq = 0;
let soundPrefsWatermark = { at: 0, seq: 0, tabId: '' };

function readHostAuthEpochForPrefs(): number | null {
  return typeof OysterunHostClient.getOysterunHostSignInEpoch === 'function'
    ? OysterunHostClient.getOysterunHostSignInEpoch()
    : null;
}

function isHostSignedOutForPrefs(): boolean {
  return typeof OysterunHostClient.isOysterunHostSignedOut === 'function'
    ? OysterunHostClient.isOysterunHostSignedOut()
    : false;
}

export function invalidateOysterunHostPreferencesSync({
  resetWatermark = false,
}: { resetWatermark?: boolean } = {}): void {
  prefsMutationEpoch += 1;
  if (resetWatermark) {
    soundPrefsWatermark = { at: 0, seq: 0, tabId: '' };
  }
}

export function beginOysterunHostPreferencesSync(
  kind: 'read' | 'write' = 'read'
): OysterunHostPreferencesSyncToken {
  bindNotificationSoundPreferenceCrossTabSync();
  if (kind === 'write') {
    prefsMutationEpoch += 1;
  }
  return {
    seq: ++prefsSyncSeq,
    mutationEpoch: prefsMutationEpoch,
    authEpoch: readHostAuthEpochForPrefs(),
    kind,
    startedAt: Date.now(),
  };
}

export function isOysterunHostPreferencesSyncTokenFresh(
  token: OysterunHostPreferencesSyncToken | null | undefined
): boolean {
  if (!token) return true;
  if (isHostSignedOutForPrefs()) return false;
  if (token.authEpoch !== null && readHostAuthEpochForPrefs() !== token.authEpoch) {
    return false;
  }
  if (token.mutationEpoch !== prefsMutationEpoch) {
    return false;
  }
  if (soundPrefsWatermark.at > 0 && token.startedAt < soundPrefsWatermark.at) {
    return false;
  }
  if (token.kind === 'read' && token.seq < lastAppliedPrefsSeq) {
    return false;
  }
  return true;
}

function readCachedOysterunNotificationSoundPreferences(): OysterunNotificationSoundPreferences {
  let webSoundEnabled = true;
  let appSoundEnabled = true;
  let loaded = false;
  try {
    const raw = window.localStorage.getItem(OYSTERUN_HOST_NOTIFICATION_SOUND_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OysterunNotificationSoundPrefsStorageRecord>;
      if (typeof parsed.web_sound_enabled === 'boolean') {
        webSoundEnabled = parsed.web_sound_enabled;
        loaded = true;
      }
      if (typeof parsed.app_sound_enabled === 'boolean') {
        appSoundEnabled = parsed.app_sound_enabled;
        loaded = true;
      }
    }
    if (!loaded) {
      const legacyIos = window.localStorage.getItem(OYSTERUN_IOS_NOTIFICATION_SOUND_ENABLED_KEY);
      if (legacyIos === '0') appSoundEnabled = false;
      else if (legacyIos === '1') appSoundEnabled = true;
    }
  } catch {
    /* default ON when storage is unavailable */
  }
  return { webSoundEnabled, appSoundEnabled, loaded };
}

function applyRemoteSoundPrefsRecord(
  data: Partial<OysterunNotificationSoundPrefsStorageRecord> | null | undefined
): void {
  if (!data || typeof data !== 'object') return;
  if (isHostSignedOutForPrefs()) return;
  if (data.source === 'read') return;
  if (data.tab_id && data.tab_id === localSoundPrefsTabId) return;
  const incomingAt =
    typeof data.updated_at === 'number' && Number.isFinite(data.updated_at) ? data.updated_at : 0;
  const incomingSeq =
    typeof data.seq === 'number' && Number.isFinite(data.seq) ? data.seq : null;
  const incomingTabId = typeof data.tab_id === 'string' ? data.tab_id : '';

  if (incomingAt > 0 && soundPrefsWatermark.at > 0) {
    if (incomingAt < soundPrefsWatermark.at) {
      return;
    }
    if (
      incomingAt === soundPrefsWatermark.at &&
      incomingSeq !== null &&
      incomingTabId !== '' &&
      incomingTabId === soundPrefsWatermark.tabId &&
      incomingSeq <= soundPrefsWatermark.seq
    ) {
      return;
    }
  }

  if (incomingAt > soundPrefsWatermark.at) {
    soundPrefsWatermark = {
      at: incomingAt,
      seq: incomingSeq ?? 0,
      tabId: incomingTabId,
    };
  } else if (incomingAt === soundPrefsWatermark.at && incomingAt > 0) {
    soundPrefsWatermark = {
      at: incomingAt,
      seq:
        incomingTabId === soundPrefsWatermark.tabId
          ? Math.max(soundPrefsWatermark.seq, incomingSeq ?? 0)
          : incomingSeq ?? 0,
      tabId: incomingTabId || soundPrefsWatermark.tabId,
    };
  }

  // Cross-tab authoritative update invalidates any older in-flight GET or delayed PUT in this tab.
  prefsMutationEpoch += 1;
  applyOysterunHostNotificationSoundPreferencesInternal(
    {
      notification_sound_web_enabled: data.web_sound_enabled,
      notification_sound_app_enabled: data.app_sound_enabled,
    },
    { broadcast: false, writeStorage: false }
  );
}

function bindNotificationSoundPreferenceCrossTabSync(): void {
  if (notificationSoundPrefsSyncBound) return;
  notificationSoundPrefsSyncBound = true;
  try {
    if (typeof BroadcastChannel === 'function') {
      notificationSoundPrefsChannel = new BroadcastChannel(
        OYSTERUN_NOTIFICATION_SOUND_PREFS_CHANNEL
      );
      notificationSoundPrefsChannel.onmessage = (event: MessageEvent) => {
        applyRemoteSoundPrefsRecord(
          event?.data as Partial<OysterunNotificationSoundPrefsStorageRecord> | null
        );
      };
    }
  } catch {
    notificationSoundPrefsChannel = null;
  }
  try {
    window.addEventListener?.('storage', (event: StorageEvent) => {
      if (
        event.key !== OYSTERUN_HOST_NOTIFICATION_SOUND_PREFS_KEY &&
        event.key !== OYSTERUN_IOS_NOTIFICATION_SOUND_ENABLED_KEY
      ) {
        return;
      }
      if (event.key === OYSTERUN_HOST_NOTIFICATION_SOUND_PREFS_KEY && event.newValue) {
        try {
          applyRemoteSoundPrefsRecord(
            JSON.parse(event.newValue) as Partial<OysterunNotificationSoundPrefsStorageRecord>
          );
          return;
        } catch {
          /* fall through to legacy read */
        }
      }
      if (event.key === OYSTERUN_IOS_NOTIFICATION_SOUND_ENABLED_KEY) {
        try {
          if (window.localStorage.getItem(OYSTERUN_HOST_NOTIFICATION_SOUND_PREFS_KEY)) {
            return;
          }
        } catch {
          /* fall through to legacy read */
        }
      }
      prefsMutationEpoch += 1;
      const next = readCachedOysterunNotificationSoundPreferences();
      notificationSoundPreferences = next;
      notificationSoundPreferenceListeners.forEach((listener) => listener({ ...next }));
    });
  } catch {
    /* ignore non-DOM environments */
  }
  try {
    if (typeof OysterunHostClient.subscribeOysterunHostAuthEpochChange === 'function') {
      OysterunHostClient.subscribeOysterunHostAuthEpochChange(() => {
        invalidateOysterunHostPreferencesSync({ resetWatermark: true });
      });
    }
  } catch {
    /* ignore optional auth subscription failures */
  }
  try {
    if (typeof OysterunHostClient.subscribeOysterunHostSignInState === 'function') {
      OysterunHostClient.subscribeOysterunHostSignInState((signedIn) => {
        if (!signedIn) {
          invalidateOysterunHostPreferencesSync({ resetWatermark: true });
        }
      });
    }
  } catch {
    /* ignore optional auth subscription failures */
  }
}

export function getOysterunNotificationSoundPreferences(): OysterunNotificationSoundPreferences {
  bindNotificationSoundPreferenceCrossTabSync();
  if (!notificationSoundPreferences) {
    notificationSoundPreferences = readCachedOysterunNotificationSoundPreferences();
  }
  return { ...notificationSoundPreferences };
}

function applyOysterunHostNotificationSoundPreferencesInternal(
  prefs: {
    notification_sound_web_enabled?: unknown;
    notification_sound_app_enabled?: unknown;
  } | null | undefined,
  {
    broadcast = true,
    writeStorage = true,
    source = 'write',
    observedAt = Date.now(),
  }: {
    broadcast?: boolean;
    writeStorage?: boolean;
    source?: 'read' | 'write';
    observedAt?: number;
  } = {}
): OysterunNotificationSoundPreferences {
  bindNotificationSoundPreferenceCrossTabSync();
  const current = getOysterunNotificationSoundPreferences();
  const next: OysterunNotificationSoundPreferences = {
    webSoundEnabled:
      typeof prefs?.notification_sound_web_enabled === 'boolean'
        ? prefs.notification_sound_web_enabled
        : current.webSoundEnabled,
    appSoundEnabled:
      typeof prefs?.notification_sound_app_enabled === 'boolean'
        ? prefs.notification_sound_app_enabled
        : current.appSoundEnabled,
    loaded:
      current.loaded ||
      typeof prefs?.notification_sound_web_enabled === 'boolean' ||
      typeof prefs?.notification_sound_app_enabled === 'boolean',
  };
  const changed =
    next.webSoundEnabled !== current.webSoundEnabled ||
    next.appSoundEnabled !== current.appSoundEnabled ||
    next.loaded !== current.loaded;
  notificationSoundPreferences = next;
  if (writeStorage || broadcast) {
    const seq = ++localSoundPrefsPublishSeq;
    const timestamp =
      source === 'write' ? Math.max(observedAt, soundPrefsWatermark.at) : observedAt;
    if (broadcast && source === 'write') {
      soundPrefsWatermark = { at: timestamp, seq, tabId: localSoundPrefsTabId };
    }
    const record: OysterunNotificationSoundPrefsStorageRecord = {
      web_sound_enabled: next.webSoundEnabled,
      app_sound_enabled: next.appSoundEnabled,
      updated_at: timestamp,
      seq,
      tab_id: localSoundPrefsTabId,
      source,
    };
    if (writeStorage) {
      try {
        let shouldPersist = true;
        if (source === 'read') {
          const existingRaw = window.localStorage.getItem(
            OYSTERUN_HOST_NOTIFICATION_SOUND_PREFS_KEY
          );
          if (existingRaw) {
            try {
              const existing = JSON.parse(
                existingRaw
              ) as Partial<OysterunNotificationSoundPrefsStorageRecord>;
              if (
                existing.source === 'write' &&
                typeof existing.updated_at === 'number' &&
                existing.updated_at > timestamp
              ) {
                shouldPersist = false;
              }
            } catch {
              /* overwrite malformed record */
            }
          }
        }
        if (shouldPersist) {
          window.localStorage.setItem(
            OYSTERUN_HOST_NOTIFICATION_SOUND_PREFS_KEY,
            JSON.stringify(record)
          );
          window.localStorage.setItem(
            OYSTERUN_IOS_NOTIFICATION_SOUND_ENABLED_KEY,
            next.appSoundEnabled ? '1' : '0'
          );
        }
      } catch {
        /* storage unavailable - in-memory snapshot remains authoritative */
      }
    }
    if (broadcast && changed) {
      try {
        notificationSoundPrefsChannel?.postMessage(record);
      } catch {
        /* ignore BroadcastChannel failure */
      }
    }
  }
  if (changed) {
    notificationSoundPreferenceListeners.forEach((listener) => listener({ ...next }));
  }
  return { ...next };
}

export function commitOysterunHostPreferencesSync(
  token: OysterunHostPreferencesSyncToken,
  prefs: {
    notification_sound_web_enabled?: unknown;
    notification_sound_app_enabled?: unknown;
  } | null | undefined,
  { broadcast }: { broadcast?: boolean } = {}
): boolean {
  bindNotificationSoundPreferenceCrossTabSync();
  if (!isOysterunHostPreferencesSyncTokenFresh(token)) {
    return false;
  }
  lastAppliedPrefsSeq = Math.max(lastAppliedPrefsSeq, token.seq);
  const shouldBroadcast = token.kind === 'write' ? broadcast !== false : false;
  if (token.kind === 'write') {
    prefsMutationEpoch += 1;
  }
  applyOysterunHostNotificationSoundPreferencesInternal(prefs, {
    broadcast: shouldBroadcast,
    writeStorage: true,
    source: token.kind,
    observedAt: token.startedAt,
  });
  return true;
}

export function applyOysterunHostNotificationSoundPreferences(
  prefs: {
    notification_sound_web_enabled?: unknown;
    notification_sound_app_enabled?: unknown;
  } | null | undefined,
  {
    broadcast = true,
    token,
  }: { broadcast?: boolean; token?: OysterunHostPreferencesSyncToken } = {}
): OysterunNotificationSoundPreferences {
  bindNotificationSoundPreferenceCrossTabSync();
  if (token) {
    commitOysterunHostPreferencesSync(token, prefs, { broadcast });
    return getOysterunNotificationSoundPreferences();
  }
  if (broadcast) {
    prefsMutationEpoch += 1;
  }
  return applyOysterunHostNotificationSoundPreferencesInternal(prefs, {
    broadcast,
    writeStorage: true,
    source: broadcast ? 'write' : 'read',
  });
}

export function subscribeOysterunNotificationSoundPreferences(
  listener: (prefs: OysterunNotificationSoundPreferences) => void
): () => void {
  bindNotificationSoundPreferenceCrossTabSync();
  notificationSoundPreferenceListeners.add(listener);
  return () => notificationSoundPreferenceListeners.delete(listener);
}

export type OysterunWebTestNotificationInput = {
  title: string;
  body: string;
  icon: string;
  url: string;
  soundEnabled: boolean;
};

export type OysterunWebTestNotificationResult = {
  bannerShown: boolean;
  soundPlayed: boolean;
};

type OysterunWebTestNotificationPresenter = (
  input: OysterunWebTestNotificationInput
) => Promise<OysterunWebTestNotificationResult>;

let webTestNotificationPresenter: OysterunWebTestNotificationPresenter | undefined;

export function setOysterunWebTestNotificationPresenter(
  presenter: OysterunWebTestNotificationPresenter | undefined
): void {
  webTestNotificationPresenter = presenter;
}

export async function presentOysterunWebTestNotification(
  input: OysterunWebTestNotificationInput
): Promise<OysterunWebTestNotificationResult> {
  if (!webTestNotificationPresenter) {
    throw new Error('Web notification presenter is unavailable.');
  }
  return webTestNotificationPresenter(input);
}

type OysterunPushReconciliationSnapshot = {
  state: 'idle' | 'checking' | 'registered' | 'retrying' | 'blocked' | 'failed';
  cloudStatus: OysterunPushRegistrationStatus['status'] | 'unknown';
  retryAttempt: number;
  lastError: string;
  updatedAt: string;
};

let reconciliationSnapshot: OysterunPushReconciliationSnapshot = {
  state: 'idle',
  cloudStatus: 'unknown',
  retryAttempt: 0,
  lastError: '',
  updatedAt: new Date(0).toISOString(),
};
const reconciliationListeners = new Set<() => void>();

export function getOysterunPushReconciliationSnapshot(): OysterunPushReconciliationSnapshot {
  return { ...reconciliationSnapshot };
}

function updateReconciliationSnapshot(patch: Partial<OysterunPushReconciliationSnapshot>): void {
  reconciliationSnapshot = {
    ...reconciliationSnapshot,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  reconciliationListeners.forEach((listener) => listener());
}

export function subscribeOysterunPushReconciliation(listener: () => void): () => void {
  reconciliationListeners.add(listener);
  return () => reconciliationListeners.delete(listener);
}

export function isOysterunCapacitorIOSRuntime(): boolean {
  return isOysterunIOSApp();
}

export function isOysterunIOSRemoteAPNsRegistered(): boolean {
  if (!isOysterunCapacitorIOSRuntime()) return false;
  try {
    return window.localStorage.getItem(OYSTERUN_IOS_APNS_REGISTERED_KEY) === '1';
  } catch {
    return false;
  }
}

export function isOysterunIOSNotificationSoundEnabled(): boolean {
  if (!isOysterunCapacitorIOSRuntime()) return true;
  return getOysterunNotificationSoundPreferences().appSoundEnabled;
}

function markOysterunIOSRegistered(token: string): void {
  try {
    window.localStorage.setItem(OYSTERUN_IOS_APNS_REGISTERED_KEY, '1');
    window.localStorage.setItem(OYSTERUN_IOS_APNS_TOKEN_KEY, token);
    window.localStorage.removeItem(OYSTERUN_IOS_APNS_INVALID_RETRY_KEY);
  } catch {
    /* storage unavailable - Cloud remains authoritative */
  }
}

function markOysterunIOSUnregistered(): void {
  try {
    window.localStorage.removeItem(OYSTERUN_IOS_APNS_REGISTERED_KEY);
  } catch {
    /* storage unavailable - Cloud remains authoritative */
  }
}

export function markOysterunIOSRemoteAPNsRegistered(): void {
  try {
    window.localStorage.setItem(OYSTERUN_IOS_APNS_REGISTERED_KEY, '1');
  } catch {
    /* storage unavailable - Cloud remains authoritative */
  }
  updateReconciliationSnapshot({
    state: 'registered',
    cloudStatus: 'registered',
    retryAttempt: 0,
    lastError: '',
  });
}

function cachedOysterunIOSApnsToken(): string | null {
  try {
    return window.localStorage.getItem(OYSTERUN_IOS_APNS_TOKEN_KEY);
  } catch {
    return null;
  }
}

async function tokenHashPrefix(token: string): Promise<string> {
  const hex = await sha256Hex(token.trim().toLowerCase());
  return hex.slice(0, 8);
}

type OysterunIOSAPNsProcessRegistration = {
  token_hash_prefix: string;
  topic: string;
  environment: string;
};

function clearOysterunIOSAPNsProcessRegistration(): void {
  oysterunNativeRegistrationConfirmedThisProcess = false;
  try {
    window.sessionStorage.removeItem(OYSTERUN_IOS_APNS_PROCESS_REGISTRATION_KEY);
  } catch {
    /* process-local confirmation remains available when storage is unavailable */
  }
}

async function rememberOysterunIOSAPNsProcessRegistration(token: string): Promise<void> {
  oysterunNativeRegistrationConfirmedThisProcess = true;
  try {
    const identity = await resolveOysterunIOSPushRegistrationIdentity();
    const marker: OysterunIOSAPNsProcessRegistration = {
      token_hash_prefix: await tokenHashPrefix(token),
      topic: identity.topic,
      environment: identity.environment,
    };
    window.sessionStorage.setItem(
      OYSTERUN_IOS_APNS_PROCESS_REGISTRATION_KEY,
      JSON.stringify(marker)
    );
  } catch {
    /* process-local confirmation remains available when storage is unavailable */
  }
}

async function hasOysterunIOSAPNsProcessRegistration(
  token: string,
  status: OysterunPushRegistrationStatus
): Promise<boolean> {
  if (oysterunNativeRegistrationConfirmedThisProcess) return true;
  try {
    const raw = window.sessionStorage.getItem(OYSTERUN_IOS_APNS_PROCESS_REGISTRATION_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<OysterunIOSAPNsProcessRegistration>;
    const identity = await resolveOysterunIOSPushRegistrationIdentity();
    const prefix = await tokenHashPrefix(token);
    const matches =
      parsed.token_hash_prefix === prefix &&
      parsed.token_hash_prefix === status.token_hash_prefix &&
      parsed.topic === identity.topic &&
      parsed.topic === status.topic &&
      parsed.environment === identity.environment &&
      parsed.environment === status.environment;
    if (matches) oysterunNativeRegistrationConfirmedThisProcess = true;
    return matches;
  } catch {
    return false;
  }
}

function shouldThrottleInvalidTuple(status: OysterunPushRegistrationStatus): boolean {
  if (status.status !== 'invalid' || !status.token_hash_prefix) return false;
  try {
    const raw = window.localStorage.getItem(OYSTERUN_IOS_APNS_INVALID_RETRY_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { key?: string; attemptedAt?: number };
    const key = [status.token_hash_prefix, status.topic || '', status.environment || ''].join(':');
    return (
      parsed.key === key &&
      Number.isFinite(parsed.attemptedAt) &&
      Date.now() - Number(parsed.attemptedAt) < OYSTERUN_IOS_APNS_INVALID_RETRY_COOLDOWN_MS
    );
  } catch {
    return false;
  }
}

function rememberInvalidTupleRetry(status: OysterunPushRegistrationStatus): void {
  if (status.status !== 'invalid' || !status.token_hash_prefix) return;
  try {
    window.localStorage.setItem(
      OYSTERUN_IOS_APNS_INVALID_RETRY_KEY,
      JSON.stringify({
        key: [status.token_hash_prefix, status.topic || '', status.environment || ''].join(':'),
        attemptedAt: Date.now(),
      })
    );
  } catch {
    /* bounded retry state is best-effort when storage is unavailable */
  }
}

let oysterunPushListenersBound = false;
let oysterunPushActionBound = false;
let oysterunPushLifecycleBound = false;
let oysterunNativeRegistrationConfirmedThisProcess = false;
let oysterunPushReconciliationPromise: Promise<void> | null = null;
let oysterunNativeRegistrationWaiter: {
  resolve: (token: string) => void;
  reject: (error: Error) => void;
  timeoutId: number;
} | null = null;

async function bindOysterunIOSPushRegistrationListeners(): Promise<void> {
  if (oysterunPushListenersBound || !isOysterunCapacitorIOSRuntime()) return;
  oysterunPushListenersBound = true;
  try {
    await PushNotifications.addListener('registration', async (token) => {
      try {
        await registerOysterunPushToken({
          apns_token: token.value,
          permission_state: 'authorized',
        });
        await rememberOysterunIOSAPNsProcessRegistration(token.value);
        markOysterunIOSRegistered(token.value);
        updateReconciliationSnapshot({
          state: 'registered',
          cloudStatus: 'registered',
          retryAttempt: 0,
          lastError: '',
        });
        if (oysterunNativeRegistrationWaiter) {
          window.clearTimeout(oysterunNativeRegistrationWaiter.timeoutId);
          oysterunNativeRegistrationWaiter.resolve(token.value);
          oysterunNativeRegistrationWaiter = null;
        }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        if (oysterunNativeRegistrationWaiter) {
          window.clearTimeout(oysterunNativeRegistrationWaiter.timeoutId);
          oysterunNativeRegistrationWaiter.reject(error);
          oysterunNativeRegistrationWaiter = null;
        }
        // eslint-disable-next-line no-console
        console.warn('[oysterun-push] token register POST failed', error);
      }
    });
    await PushNotifications.addListener('registrationError', (value) => {
      const error = new Error(
        typeof value?.error === 'string' ? value.error : 'Native APNs registration failed.'
      );
      if (oysterunNativeRegistrationWaiter) {
        window.clearTimeout(oysterunNativeRegistrationWaiter.timeoutId);
        oysterunNativeRegistrationWaiter.reject(error);
        oysterunNativeRegistrationWaiter = null;
      }
      // eslint-disable-next-line no-console
      console.warn('[oysterun-push] APNs registration error', error);
    });
  } catch (err) {
    oysterunPushListenersBound = false;
    throw err;
  }
}

async function requestNativeAPNsRegistration(): Promise<string> {
  await bindOysterunIOSPushRegistrationListeners();
  if (oysterunNativeRegistrationWaiter) {
    throw new Error('Native APNs registration is already pending.');
  }
  const tokenPromise = new Promise<string>((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      if (!oysterunNativeRegistrationWaiter) return;
      oysterunNativeRegistrationWaiter = null;
      reject(new Error('Timed out waiting for the native APNs registration token.'));
    }, OYSTERUN_IOS_APNS_REGISTRATION_TIMEOUT_MS);
    oysterunNativeRegistrationWaiter = { resolve, reject, timeoutId };
  });
  await PushNotifications.register();
  return tokenPromise;
}

async function reconcileOysterunIOSPushOnce({
  requestPermission,
}: {
  requestPermission: boolean;
}): Promise<void> {
  await bindOysterunIOSPushRegistrationListeners();
  let permission = await PushNotifications.checkPermissions();
  if (permission.receive === 'prompt' && requestPermission) {
    permission = await PushNotifications.requestPermissions();
  }
  if (permission.receive !== 'granted') {
    const cachedToken = cachedOysterunIOSApnsToken();
    if (permission.receive === 'denied') {
      await registerOysterunPushToken({
        ...(cachedToken ? { apns_token: cachedToken } : {}),
        permission_state: 'denied',
      });
    }
    clearOysterunIOSAPNsProcessRegistration();
    markOysterunIOSUnregistered();
    updateReconciliationSnapshot({
      state: 'blocked',
      cloudStatus: 'permission_denied',
      lastError:
        permission.receive === 'prompt'
          ? 'Notification permission has not been granted.'
          : 'Notification permission is denied in iOS Settings.',
    });
    return;
  }

  const cloudStatus = await readOysterunPushRegistrationStatus();
  updateReconciliationSnapshot({
    cloudStatus: cloudStatus.status,
    lastError: cloudStatus.reason || '',
  });

  const cachedToken = cachedOysterunIOSApnsToken();
  const cachedPrefix = cachedToken ? await tokenHashPrefix(cachedToken) : '';
  const identity = await resolveOysterunIOSPushRegistrationIdentity();
  const cloudMatchesCachedToken =
    cloudStatus.status === 'registered' &&
    Boolean(cachedPrefix) &&
    cachedPrefix === cloudStatus.token_hash_prefix &&
    identity.topic === cloudStatus.topic &&
    identity.environment === cloudStatus.environment;
  if (
    cloudMatchesCachedToken &&
    (await hasOysterunIOSAPNsProcessRegistration(cachedToken as string, cloudStatus))
  ) {
    markOysterunIOSRegistered(cachedToken as string);
    updateReconciliationSnapshot({
      state: 'registered',
      retryAttempt: 0,
      lastError: '',
    });
    return;
  }

  if (cloudStatus.status === 'invalid' && shouldThrottleInvalidTuple(cloudStatus)) {
    clearOysterunIOSAPNsProcessRegistration();
    markOysterunIOSUnregistered();
    updateReconciliationSnapshot({
      state: 'blocked',
      lastError: cloudStatus.reason || 'Cloud rejected the current APNs token.',
    });
    return;
  }
  rememberInvalidTupleRetry(cloudStatus);
  clearOysterunIOSAPNsProcessRegistration();
  markOysterunIOSUnregistered();
  await requestNativeAPNsRegistration();
}

export async function reconcileOysterunIOSPushRegistration({
  requestPermission = false,
}: {
  requestPermission?: boolean;
} = {}): Promise<void> {
  if (!isOysterunCapacitorIOSRuntime()) return;
  if (oysterunPushReconciliationPromise) {
    await oysterunPushReconciliationPromise;
    return;
  }

  oysterunPushReconciliationPromise = (async () => {
    let lastError: Error | null = null;
    for (
      let attempt = 0;
      attempt < OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS.length;
      attempt += 1
    ) {
      const delay = OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS[attempt] ?? 0;
      if (delay > 0) {
        updateReconciliationSnapshot({
          state: 'retrying',
          retryAttempt: attempt + 1,
        });
        // Retries must remain serialized so one foreground event cannot create
        // concurrent Cloud registration attempts.
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, delay);
        });
      } else {
        updateReconciliationSnapshot({
          state: 'checking',
          retryAttempt: 1,
          lastError: '',
        });
      }
      try {
        // eslint-disable-next-line no-await-in-loop
        await reconcileOysterunIOSPushOnce({ requestPermission });
        return;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }
    markOysterunIOSUnregistered();
    updateReconciliationSnapshot({
      state: 'failed',
      retryAttempt: OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS.length,
      lastError: lastError?.message || 'APNs reconciliation failed.',
    });
    if (lastError) throw lastError;
  })().finally(() => {
    oysterunPushReconciliationPromise = null;
  });

  await oysterunPushReconciliationPromise;
}

export async function requestOysterunIOSRemotePushRegistrationFromUser(): Promise<boolean> {
  await reconcileOysterunIOSPushRegistration({ requestPermission: true });
  return isOysterunIOSRemoteAPNsRegistered();
}

async function isLocalIOSDeviceRegisteredInCloud(): Promise<boolean> {
  const cachedToken = cachedOysterunIOSApnsToken();
  if (!cachedToken) return false;
  try {
    const [cloudStatus, cachedPrefix, identity] = await Promise.all([
      readOysterunPushRegistrationStatus(),
      tokenHashPrefix(cachedToken),
      resolveOysterunIOSPushRegistrationIdentity(),
    ]);
    return (
      cloudStatus.status === 'registered' &&
      Boolean(cachedPrefix) &&
      cachedPrefix === cloudStatus.token_hash_prefix &&
      identity.topic === cloudStatus.topic &&
      identity.environment === cloudStatus.environment
    );
  } catch {
    return false;
  }
}

export async function sendOysterunIOSPushTestNotification(): Promise<OysterunPushTestResponse> {
  const result = await sendOysterunPushTestNotification();
  const cloudResult = Array.isArray(result.results)
    ? result.results.find((entry) => entry?.delivery === 'cloud') ?? result.results[0]
    : undefined;
  const selectedTokenCount = Number(cloudResult?.selected_token_count);
  if (Number.isFinite(selectedTokenCount) && selectedTokenCount <= 0) {
    throw new Error(
      'No registered iPhone token was found for this Host. Enable notifications on this iPhone first.'
    );
  }
  // P870: selected_token_count > 0 may belong to another iPhone paired to this Host.
  // Only confirm local APNs registration when THIS device's own token/topic/env is
  // verified registered in Cloud (never falsely disable local fallback on an unregistered phone).
  if (
    Number.isFinite(selectedTokenCount) &&
    selectedTokenCount > 0 &&
    (await isLocalIOSDeviceRegisteredInCloud())
  ) {
    markOysterunIOSRemoteAPNsRegistered();
  }
  return result;
}

export async function bindOysterunIOSPushLifecycleReconciliation(): Promise<void> {
  if (oysterunPushLifecycleBound || !isOysterunCapacitorIOSRuntime()) return;
  oysterunPushLifecycleBound = true;
  await bindOysterunIOSPushRegistrationListeners();
  await App.addListener('appStateChange', ({ isActive }) => {
    if (isActive) {
      reconcileOysterunIOSPushRegistration().catch((err) => {
        // eslint-disable-next-line no-console
        console.warn('[oysterun-push] foreground reconciliation failed', err);
      });
    }
  });
}

type OysterunInPageNotificationOpener = (target: {
  sessionId: string;
  focusEventId: string;
}) => boolean;

let inPageNotificationOpener: OysterunInPageNotificationOpener | undefined;

/**
 * P403 E / P289: the mounted unified app opens a Session Chat notification
 * in-page (through the Session transition when Chat is retained) instead of
 * reloading the WebView.
 */
export function setOysterunInPageNotificationOpener(
  opener: OysterunInPageNotificationOpener | undefined
): void {
  inPageNotificationOpener = opener;
}

export function openOysterunSessionNotificationInPage(target: {
  sessionId: string;
  focusEventId: string;
}): boolean {
  return inPageNotificationOpener?.(target) === true;
}

export async function bindOysterunIOSRemotePushNotificationActions(): Promise<void> {
  if (oysterunPushActionBound || !isOysterunCapacitorIOSRuntime()) return;
  oysterunPushActionBound = true;
  try {
    await PushNotifications.addListener('pushNotificationActionPerformed', (event) => {
      const data = event?.notification?.data || {};
      let url = '';
      if (typeof data.url === 'string') {
        url = data.url;
      } else if (typeof data.oysterun_route === 'string') {
        url = data.oysterun_route;
      }
      if (url && url.startsWith('/app')) {
        const sessionId = getSessionChatUrlSessionId(url);
        const dataSessionId = typeof data.host_session_id === 'string' ? data.host_session_id : '';
        if (
          sessionId &&
          (!dataSessionId || dataSessionId === sessionId) &&
          openOysterunSessionNotificationInPage({
            sessionId,
            focusEventId: typeof data.focus_event_id === 'string' ? data.focus_event_id : '',
          })
        ) {
          recordOysterunRouteCNavigationDiagnostic('notification_navigation', {
            navigation_source: 'web_chat_capacitor_remote_push_action',
            navigation_method: 'in_page_session_transition',
            target: url,
          });
          return;
        }
        recordOysterunRouteCNavigationDiagnostic('notification_navigation', {
          navigation_source: 'web_chat_capacitor_remote_push_action',
          navigation_method: 'in_app',
          target: url,
        });
        openOysterunAppPath(url, { replace: true });
      }
    });
  } catch (err) {
    oysterunPushActionBound = false;
    // eslint-disable-next-line no-console
    console.warn('[oysterun-push] action listener registration failed', err);
  }
}

/**
 * Initial signed-in app bootstrap may request permission. Later foreground
 * reconciliation never prompts and remains independent from dashboard login.
 */
export async function ensureOysterunIOSPushRegistered(): Promise<void> {
  await bindOysterunIOSPushLifecycleReconciliation();
  try {
    await reconcileOysterunIOSPushRegistration({ requestPermission: true });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[oysterun-push] initial reconciliation failed', err);
  }
}
