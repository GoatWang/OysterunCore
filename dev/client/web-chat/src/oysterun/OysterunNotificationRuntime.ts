import { App } from '@capacitor/app';
import { PushNotifications } from '@capacitor/push-notifications';
import { isOysterunIOSApp } from './device/OysterunDevice';
import * as OysterunHostClient from './OysterunHostClient';
import {
  readOysterunPushRegistrationStatus,
  recordOysterunRouteCNavigationDiagnostic,
  registerOysterunPushToken,
  sendOysterunPushTestNotification,
  type OysterunPushRegistrationStatus,
  type OysterunPushTestResponse,
  type OysterunPushTransport,
} from './OysterunHostClient';
import { getSessionChatUrlSessionId } from '../../../notifications/notification-open-target.mjs';
import { sha256Hex } from '../../../connectivity/sha256.mjs';
import { openOysterunAppPath } from './OysterunInAppNavigation';

const OYSTERUN_IOS_APNS_REGISTERED_KEY = 'oysterun-ios-apns-remote-registered-v1';
const OYSTERUN_IOS_APNS_TOKEN_KEY = 'oysterun-ios-apns-token-v1';
const OYSTERUN_IOS_APNS_INVALID_RETRY_KEY = 'oysterun-ios-apns-invalid-retry-v1';
// Shared across dashboard/chat document navigation, but reset with the WebView process.
const OYSTERUN_IOS_APNS_PROCESS_REGISTRATION_KEY = 'oysterun-ios-apns-process-registration-v1';
const OYSTERUN_ANDROID_FCM_REGISTERED_KEY = 'oysterun-android-fcm-remote-registered-v1';
const OYSTERUN_ANDROID_FCM_TOKEN_KEY = 'oysterun-android-fcm-token-v1';
const OYSTERUN_ANDROID_FCM_INVALID_RETRY_KEY = 'oysterun-android-fcm-invalid-retry-v1';
const OYSTERUN_ANDROID_FCM_PROCESS_REGISTRATION_KEY = 'oysterun-android-fcm-process-registration-v1';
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

export type OysterunNativePushAdapter = {
  platform: 'ios' | 'android';
  transport: OysterunPushTransport;
  registeredKey: string;
  tokenKey: string;
  invalidRetryKey: string;
  processRegistrationKey: string;
  deviceLabel: string;
  settingsLabel: string;
  transportLabel: string;
  normalizeToken: (raw: string) => string;
};

const IOS_APNS_ADAPTER: OysterunNativePushAdapter = {
  platform: 'ios',
  transport: 'apns',
  registeredKey: OYSTERUN_IOS_APNS_REGISTERED_KEY,
  tokenKey: OYSTERUN_IOS_APNS_TOKEN_KEY,
  invalidRetryKey: OYSTERUN_IOS_APNS_INVALID_RETRY_KEY,
  processRegistrationKey: OYSTERUN_IOS_APNS_PROCESS_REGISTRATION_KEY,
  deviceLabel: 'iPhone',
  settingsLabel: 'iOS Settings',
  transportLabel: 'APNs',
  normalizeToken: (raw: string) => raw.trim().toLowerCase(),
};

const ANDROID_FCM_ADAPTER: OysterunNativePushAdapter = {
  platform: 'android',
  transport: 'fcm',
  registeredKey: OYSTERUN_ANDROID_FCM_REGISTERED_KEY,
  tokenKey: OYSTERUN_ANDROID_FCM_TOKEN_KEY,
  invalidRetryKey: OYSTERUN_ANDROID_FCM_INVALID_RETRY_KEY,
  processRegistrationKey: OYSTERUN_ANDROID_FCM_PROCESS_REGISTRATION_KEY,
  deviceLabel: 'Android device',
  settingsLabel: 'Android Settings',
  transportLabel: 'FCM',
  // Proposal §2.C / §3.C: FCM registration tokens are case-sensitive; NEVER lowercase.
  normalizeToken: (raw: string) => raw.trim(),
};

export function normalizePushTokenForTransport(
  rawToken: string,
  transport: OysterunPushTransport
): string {
  return transport === 'fcm' ? rawToken.trim() : rawToken.trim().toLowerCase();
}

export async function tokenHashPrefixForTransport(
  rawToken: string,
  transport: OysterunPushTransport
): Promise<string> {
  const hex = await sha256Hex(normalizePushTokenForTransport(rawToken, transport));
  return hex.slice(0, 8);
}

export function isOysterunCapacitorIOSRuntime(): boolean {
  return isOysterunIOSApp();
}

export function isOysterunCapacitorAndroidFCMRuntime(): boolean {
  return typeof OysterunHostClient.isOysterunAndroidNativePushCapable === 'function'
    ? OysterunHostClient.isOysterunAndroidNativePushCapable()
    : false;
}

async function resolveNativePushIdentitySafe(transport: OysterunPushTransport): Promise<{
  topic: string;
  environment: string;
}> {
  if (typeof OysterunHostClient.resolveOysterunNativePushRegistrationIdentity === 'function') {
    return OysterunHostClient.resolveOysterunNativePushRegistrationIdentity(transport);
  }
  if (typeof OysterunHostClient.resolveOysterunIOSPushRegistrationIdentity === 'function') {
    return OysterunHostClient.resolveOysterunIOSPushRegistrationIdentity();
  }
  return { topic: '', environment: transport === 'fcm' ? 'fcm' : 'sandbox' };
}

export function isOysterunNativePushRuntime(): boolean {
  return isOysterunCapacitorIOSRuntime() || isOysterunCapacitorAndroidFCMRuntime();
}

export function subscribeOysterunNativePushRuntime(
  listener: (nativeRuntime: boolean) => void
): () => void {
  if (typeof OysterunHostClient.subscribeOysterunAndroidNativePushCapability !== 'function') {
    return () => undefined;
  }
  return OysterunHostClient.subscribeOysterunAndroidNativePushCapability(() => {
    listener(isOysterunNativePushRuntime());
  });
}

async function ensureAndroidPushCapabilitiesChecked(): Promise<void> {
  if (
    !isOysterunCapacitorIOSRuntime() &&
    typeof OysterunHostClient.refreshOysterunAndroidPushCapabilities === 'function'
  ) {
    await OysterunHostClient.refreshOysterunAndroidPushCapabilities().catch(() => null);
  }
}

export function getOysterunNativePushAdapter(): OysterunNativePushAdapter | null {
  if (isOysterunCapacitorIOSRuntime()) return IOS_APNS_ADAPTER;
  if (isOysterunCapacitorAndroidFCMRuntime()) return ANDROID_FCM_ADAPTER;
  return null;
}

export function isOysterunNativePushRegistered(): boolean {
  const adapter = getOysterunNativePushAdapter();
  if (!adapter) return false;
  try {
    return window.localStorage.getItem(adapter.registeredKey) === '1';
  } catch {
    return false;
  }
}

export function isOysterunIOSRemoteAPNsRegistered(): boolean {
  if (!isOysterunCapacitorIOSRuntime()) return false;
  return isOysterunNativePushRegistered();
}

export function isOysterunIOSNotificationSoundEnabled(): boolean {
  if (!isOysterunCapacitorIOSRuntime()) return true;
  return getOysterunNotificationSoundPreferences().appSoundEnabled;
}

function markOysterunNativeRegistered(adapter: OysterunNativePushAdapter, token: string): void {
  try {
    window.localStorage.setItem(adapter.registeredKey, '1');
    window.localStorage.setItem(adapter.tokenKey, adapter.normalizeToken(token));
    window.localStorage.removeItem(adapter.invalidRetryKey);
  } catch {
    /* storage unavailable - Cloud remains authoritative */
  }
}

function markOysterunNativeUnregistered(adapter: OysterunNativePushAdapter): void {
  try {
    window.localStorage.removeItem(adapter.registeredKey);
  } catch {
    /* storage unavailable - Cloud remains authoritative */
  }
}

export function markOysterunNativePushRegistered(): void {
  const adapter = getOysterunNativePushAdapter();
  if (adapter) {
    try {
      window.localStorage.setItem(adapter.registeredKey, '1');
    } catch {
      /* storage unavailable - Cloud remains authoritative */
    }
  }
  updateReconciliationSnapshot({
    state: 'registered',
    cloudStatus: 'registered',
    retryAttempt: 0,
    lastError: '',
  });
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

function cachedOysterunNativeToken(adapter: OysterunNativePushAdapter): string | null {
  try {
    return window.localStorage.getItem(adapter.tokenKey);
  } catch {
    return null;
  }
}

type OysterunNativeProcessRegistration = {
  token_hash_prefix: string;
  topic: string;
  environment: string;
  transport: OysterunPushTransport;
};

function clearOysterunNativeProcessRegistration(adapter: OysterunNativePushAdapter): void {
  oysterunNativeRegistrationConfirmedThisProcess = false;
  try {
    window.sessionStorage.removeItem(adapter.processRegistrationKey);
  } catch {
    /* process-local confirmation remains available when storage is unavailable */
  }
}

async function rememberOysterunNativeProcessRegistration(
  adapter: OysterunNativePushAdapter,
  token: string
): Promise<void> {
  oysterunNativeRegistrationConfirmedThisProcess = true;
  try {
    const identity = await resolveNativePushIdentitySafe(adapter.transport);
    const marker: OysterunNativeProcessRegistration = {
      token_hash_prefix: await tokenHashPrefixForTransport(token, adapter.transport),
      topic: identity.topic,
      environment: identity.environment,
      transport: adapter.transport,
    };
    window.sessionStorage.setItem(adapter.processRegistrationKey, JSON.stringify(marker));
  } catch {
    /* process-local confirmation remains available when storage is unavailable */
  }
}

async function hasOysterunNativeProcessRegistration(
  adapter: OysterunNativePushAdapter,
  token: string,
  status: OysterunPushRegistrationStatus
): Promise<boolean> {
  if (oysterunNativeRegistrationConfirmedThisProcess) return true;
  try {
    const raw = window.sessionStorage.getItem(adapter.processRegistrationKey);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<OysterunNativeProcessRegistration>;
    const identity = await resolveNativePushIdentitySafe(adapter.transport);
    const prefix = await tokenHashPrefixForTransport(token, adapter.transport);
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

function shouldThrottleInvalidTuple(
  adapter: OysterunNativePushAdapter,
  status: OysterunPushRegistrationStatus
): boolean {
  if (status.status !== 'invalid' || !status.token_hash_prefix) return false;
  try {
    const raw = window.localStorage.getItem(adapter.invalidRetryKey);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { key?: string; attemptedAt?: number };
    const key = [
      adapter.transport,
      status.token_hash_prefix,
      status.topic || '',
      status.environment || '',
    ].join(':');
    return (
      parsed.key === key &&
      Number.isFinite(parsed.attemptedAt) &&
      Date.now() - Number(parsed.attemptedAt) < OYSTERUN_IOS_APNS_INVALID_RETRY_COOLDOWN_MS
    );
  } catch {
    return false;
  }
}

function rememberInvalidTupleRetry(
  adapter: OysterunNativePushAdapter,
  status: OysterunPushRegistrationStatus
): void {
  if (status.status !== 'invalid' || !status.token_hash_prefix) return;
  try {
    window.localStorage.setItem(
      adapter.invalidRetryKey,
      JSON.stringify({
        key: [
          adapter.transport,
          status.token_hash_prefix,
          status.topic || '',
          status.environment || '',
        ].join(':'),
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
let oysterunNativePushEligible = false;
let oysterunNativeRegistrationWaiter: {
  resolve: (token: string) => void;
  reject: (error: Error) => void;
  timeoutId: number;
} | null = null;

export function isOysterunNativePushEligibleForCurrentHost(): boolean {
  return oysterunNativePushEligible;
}

const P903_NOTIFICATION_ROUTE_RE =
  /^\/app(?:\/[A-Za-z0-9._~:@!$&'()*+,;=-]+)*(?:\?[A-Za-z0-9._~:@!$&'()*+,;=/?%-]*)?$/;
const P903_HOST_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const P903_REGISTRATION_EPOCH_RE = /^[^\s\x00-\x1f\x7f]{1,64}$/;

export type ValidatedNotificationTapPayload =
  | {
      ok: true;
      hostId: string;
      cloudStage: 'prod' | 'beta' | 'dev';
      registrationEpoch: string | null;
      route: string;
    }
  | {
      ok: false;
      reason:
        | 'missing_host_id'
        | 'invalid_host_id'
        | 'invalid_cloud_stage'
        | 'stage_mismatch'
        | 'invalid_registration_epoch'
        | 'missing_registration_epoch'
        | 'stale_registration_epoch'
        | 'invalid_route';
    };

/**
 * P903-I4 / N04 strict notification tap payload validator matching contract.json.
 * registration_epoch is an opaque 1..64 char string (e.g. "ep_2b59d23531cf8c5b0ad354d5")
 * compared by exact string equality against expectedRegistrationEpoch.
 * Rejects missing hostId, cross-stage payloads, stale/mismatched epochs, absolute URLs,
 * protocol-relative URLs, path traversal (..), backslashes, newlines, and non-/app routes.
 */
export function validateOysterunNotificationTapPayload(
  rawData: Record<string, unknown> | null | undefined,
  options: {
    expectedCloudStage?: string | null;
    expectedRegistrationEpoch?: string | null;
    requireRegistrationEpoch?: boolean;
  } = {}
): ValidatedNotificationTapPayload {
  const data = rawData && typeof rawData === 'object' ? rawData : {};
  const hostId = String(data.oysterun_host_id ?? '').trim();
  if (!hostId) return { ok: false, reason: 'missing_host_id' };
  if (!P903_HOST_ID_RE.test(hostId)) return { ok: false, reason: 'invalid_host_id' };

  const rawStage = String(data.cloud_stage ?? '').trim().toLowerCase();
  if (rawStage !== 'prod' && rawStage !== 'beta' && rawStage !== 'dev') {
    return { ok: false, reason: 'invalid_cloud_stage' };
  }
  if (options.expectedCloudStage) {
    const expected = OysterunHostClient.normalizeOysterunCloudStage(options.expectedCloudStage);
    if (rawStage !== expected) return { ok: false, reason: 'stage_mismatch' };
  }

  let registrationEpoch: string | null = null;
  if (data.registration_epoch !== undefined && data.registration_epoch !== null) {
    if (typeof data.registration_epoch !== 'string') {
      return { ok: false, reason: 'invalid_registration_epoch' };
    }
    const trimmedEpoch = data.registration_epoch.trim();
    if (trimmedEpoch) {
      if (!P903_REGISTRATION_EPOCH_RE.test(trimmedEpoch)) {
        return { ok: false, reason: 'invalid_registration_epoch' };
      }
      registrationEpoch = trimmedEpoch;
    }
  }
  if (options.requireRegistrationEpoch === true && !registrationEpoch) {
    return { ok: false, reason: 'missing_registration_epoch' };
  }
  const expectedEpoch =
    typeof options.expectedRegistrationEpoch === 'string'
      ? options.expectedRegistrationEpoch.trim()
      : '';
  if (expectedEpoch) {
    if (!registrationEpoch || registrationEpoch !== expectedEpoch) {
      return { ok: false, reason: 'stale_registration_epoch' };
    }
  }

  const route =
    typeof data.oysterun_route === 'string' && data.oysterun_route
      ? data.oysterun_route
      : typeof data.url === 'string'
        ? data.url
        : '';
  if (
    !route ||
    route.includes('://') ||
    route.startsWith('//') ||
    route.includes('..') ||
    route.includes('\\') ||
    route.includes('\n') ||
    route.includes('\r') ||
    !P903_NOTIFICATION_ROUTE_RE.test(route)
  ) {
    return { ok: false, reason: 'invalid_route' };
  }

  return {
    ok: true,
    hostId,
    cloudStage: rawStage,
    registrationEpoch,
    route,
  };
}

async function bindOysterunNativePushRegistrationListeners(): Promise<void> {
  const adapter = getOysterunNativePushAdapter();
  if (oysterunPushListenersBound || !adapter) return;
  oysterunPushListenersBound = true;
  try {
    await PushNotifications.addListener('registration', async (token) => {
      const currentAdapter = getOysterunNativePushAdapter();
      if (!currentAdapter) return;
      const normalizedToken = currentAdapter.normalizeToken(token.value);
      try {
        // P903-I4: NEVER auto-pair or repair revoked installations during token registration.
        await registerOysterunPushToken(
          currentAdapter.transport === 'fcm'
            ? {
                transport: 'fcm',
                fcm_token: normalizedToken,
                permission_state: 'authorized',
              }
            : {
                transport: 'apns',
                apns_token: normalizedToken,
                permission_state: 'authorized',
              }
        );
        await rememberOysterunNativeProcessRegistration(currentAdapter, normalizedToken);
        markOysterunNativeRegistered(currentAdapter, normalizedToken);
        oysterunNativePushEligible = true;
        updateReconciliationSnapshot({
          state: 'registered',
          cloudStatus: 'registered',
          retryAttempt: 0,
          lastError: '',
        });
        if (oysterunNativeRegistrationWaiter) {
          window.clearTimeout(oysterunNativeRegistrationWaiter.timeoutId);
          oysterunNativeRegistrationWaiter.resolve(normalizedToken);
          oysterunNativeRegistrationWaiter = null;
        }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        const isRevokedOrUnpaired =
          (error as Error & { errorCode?: string }).errorCode === 'host_pairing_revoked' ||
          error.message.includes('host_pairing_revoked') ||
          error.message.includes('host_not_paired');
        if (isRevokedOrUnpaired) {
          oysterunNativePushEligible = false;
          clearOysterunNativeProcessRegistration(currentAdapter);
          markOysterunNativeUnregistered(currentAdapter);
          updateReconciliationSnapshot({
            state: 'blocked',
            cloudStatus: 'pairing_required',
            lastError:
              'This phone is not paired for push notifications on this Host. Scan a Pairing QR with device key enabled.',
          });
        }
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
      const currentAdapter = getOysterunNativePushAdapter();
      const label = currentAdapter?.transportLabel ?? 'push';
      const error = new Error(
        typeof value?.error === 'string' ? value.error : `Native ${label} registration failed.`
      );
      if (oysterunNativeRegistrationWaiter) {
        window.clearTimeout(oysterunNativeRegistrationWaiter.timeoutId);
        oysterunNativeRegistrationWaiter.reject(error);
        oysterunNativeRegistrationWaiter = null;
      }
      // eslint-disable-next-line no-console
      console.warn(`[oysterun-push] ${label} registration error`, error);
    });
  } catch (err) {
    oysterunPushListenersBound = false;
    throw err;
  }
}

async function requestNativePushRegistration(): Promise<string> {
  const adapter = getOysterunNativePushAdapter();
  const label = adapter?.transportLabel ?? 'push';
  await bindOysterunNativePushRegistrationListeners();
  if (oysterunNativeRegistrationWaiter) {
    throw new Error(`Native ${label} registration is already pending.`);
  }
  const tokenPromise = new Promise<string>((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      if (!oysterunNativeRegistrationWaiter) return;
      oysterunNativeRegistrationWaiter = null;
      reject(new Error(`Timed out waiting for the native ${label} registration token.`));
    }, OYSTERUN_IOS_APNS_REGISTRATION_TIMEOUT_MS);
    oysterunNativeRegistrationWaiter = { resolve, reject, timeoutId };
  });
  await PushNotifications.register();
  return tokenPromise;
}

async function reconcileOysterunNativePushOnce({
  requestPermission,
}: {
  requestPermission: boolean;
}): Promise<void> {
  const adapter = getOysterunNativePushAdapter();
  if (!adapter) return;
  await bindOysterunNativePushRegistrationListeners();

  // P903-I4: Check eligibility FIRST without ever auto-pairing.
  // An ineligible phone (one-time QR, password-only, unpaired, or revoked) must NEVER
  // prompt OS permission, never pair, and never claim push registration.
  const cloudStatus = await readOysterunPushRegistrationStatus();
  const isIneligible =
    cloudStatus.status === 'pairing_required' ||
    cloudStatus.reason === 'host_pairing_revoked' ||
    cloudStatus.reason === 'host_not_paired';
  if (isIneligible) {
    oysterunNativePushEligible = false;
    clearOysterunNativeProcessRegistration(adapter);
    markOysterunNativeUnregistered(adapter);
    updateReconciliationSnapshot({
      state: 'blocked',
      cloudStatus: 'pairing_required',
      retryAttempt: 0,
      lastError:
        cloudStatus.reason === 'host_pairing_revoked'
          ? 'This phone is no longer paired for push notifications on this Host.'
          : 'This phone does not have push eligibility for this Host.',
    });
    return;
  }

  oysterunNativePushEligible = true;
  let permission = await PushNotifications.checkPermissions();
  if (permission.receive === 'prompt' && requestPermission) {
    permission = await PushNotifications.requestPermissions();
  }
  if (permission.receive !== 'granted') {
    const cachedToken = cachedOysterunNativeToken(adapter);
    if (permission.receive === 'denied') {
      // Never call PushNotifications.unregister() (would delete global FCM token for all Hosts)
      // and never re-pair a revoked Host when reporting permission denial.
      await registerOysterunPushToken(
        adapter.transport === 'fcm'
          ? {
              transport: 'fcm',
              ...(cachedToken ? { fcm_token: cachedToken } : {}),
              permission_state: 'denied',
            }
          : {
              transport: 'apns',
              ...(cachedToken ? { apns_token: cachedToken } : {}),
              permission_state: 'denied',
            }
      );
    }
    clearOysterunNativeProcessRegistration(adapter);
    markOysterunNativeUnregistered(adapter);
    updateReconciliationSnapshot({
      state: 'blocked',
      cloudStatus: 'permission_denied',
      lastError:
        permission.receive === 'prompt'
          ? 'Notification permission has not been granted.'
          : `Notification permission is denied in ${adapter.settingsLabel}.`,
    });
    return;
  }

  updateReconciliationSnapshot({
    cloudStatus: cloudStatus.status,
    lastError: cloudStatus.reason || '',
  });

  const cachedToken = cachedOysterunNativeToken(adapter);
  const cachedPrefix = cachedToken
    ? await tokenHashPrefixForTransport(cachedToken, adapter.transport)
    : '';
  const identity = await resolveNativePushIdentitySafe(adapter.transport);
  const cloudMatchesCachedToken =
    cloudStatus.status === 'registered' &&
    Boolean(cachedPrefix) &&
    cachedPrefix === cloudStatus.token_hash_prefix &&
    identity.topic === cloudStatus.topic &&
    identity.environment === cloudStatus.environment;
  if (
    cloudMatchesCachedToken &&
    (await hasOysterunNativeProcessRegistration(adapter, cachedToken as string, cloudStatus))
  ) {
    markOysterunNativeRegistered(adapter, cachedToken as string);
    updateReconciliationSnapshot({
      state: 'registered',
      retryAttempt: 0,
      lastError: '',
    });
    return;
  }

  if (cloudStatus.status === 'invalid' && shouldThrottleInvalidTuple(adapter, cloudStatus)) {
    clearOysterunNativeProcessRegistration(adapter);
    markOysterunNativeUnregistered(adapter);
    updateReconciliationSnapshot({
      state: 'blocked',
      lastError:
        cloudStatus.reason || `Cloud rejected the current ${adapter.transportLabel} token.`,
    });
    return;
  }
  rememberInvalidTupleRetry(adapter, cloudStatus);
  clearOysterunNativeProcessRegistration(adapter);
  markOysterunNativeUnregistered(adapter);
  await requestNativePushRegistration();
}

export async function reconcileOysterunNativePushRegistration({
  requestPermission = false,
}: {
  requestPermission?: boolean;
  explicitUserAction?: boolean;
} = {}): Promise<void> {
  await ensureAndroidPushCapabilitiesChecked();
  const adapter = getOysterunNativePushAdapter();
  if (!adapter) return;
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
        await reconcileOysterunNativePushOnce({ requestPermission });
        return;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }
    markOysterunNativeUnregistered(adapter);
    updateReconciliationSnapshot({
      state: 'failed',
      retryAttempt: OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS.length,
      lastError: lastError?.message || `${adapter.transportLabel} reconciliation failed.`,
    });
    if (lastError) throw lastError;
  })().finally(() => {
    oysterunPushReconciliationPromise = null;
  });

  await oysterunPushReconciliationPromise;
}

export async function reconcileOysterunIOSPushRegistration(
  options: { requestPermission?: boolean; explicitUserAction?: boolean } = {}
): Promise<void> {
  return reconcileOysterunNativePushRegistration(options);
}

/**
 * P903-I4: SessionSurfaceStatus "Enable" button ONLY requests OS notification permission
 * and refreshes the token for an ALREADY-ELIGIBLE installation; it NEVER triggers pairing.
 */
export async function requestOysterunNativePushRegistrationFromUser(): Promise<boolean> {
  await reconcileOysterunNativePushRegistration({
    requestPermission: true,
  });
  return isOysterunNativePushRegistered();
}

export async function requestOysterunIOSRemotePushRegistrationFromUser(): Promise<boolean> {
  return requestOysterunNativePushRegistrationFromUser();
}

async function isLocalNativeDeviceRegisteredInCloud(): Promise<boolean> {
  const adapter = getOysterunNativePushAdapter();
  if (!adapter) return false;
  const cachedToken = cachedOysterunNativeToken(adapter);
  if (!cachedToken) return false;
  try {
    const [cloudStatus, cachedPrefix, identity] = await Promise.all([
      readOysterunPushRegistrationStatus(),
      tokenHashPrefixForTransport(cachedToken, adapter.transport),
      resolveNativePushIdentitySafe(adapter.transport),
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

export async function sendOysterunNativePushTestNotification(): Promise<OysterunPushTestResponse> {
  const adapter = getOysterunNativePushAdapter();
  const deviceLabel = adapter?.deviceLabel ?? 'iPhone';
  // P903-I3/I4: Resolve this phone's own installation_id without triggering auto-pair so
  // POST /devices/push/test strictly targets THIS device (never falling back to other phones).
  let installationId: string | null = null;
  if (typeof OysterunHostClient.resolveOysterunCurrentInstallationId === 'function') {
    installationId = await OysterunHostClient.resolveOysterunCurrentInstallationId().catch(
      () => null
    );
  }
  if (!installationId && typeof OysterunHostClient.readOysterunPushRegistrationStatus === 'function') {
    try {
      const status = await OysterunHostClient.readOysterunPushRegistrationStatus({
        allowInitialPair: false,
      });
      if (typeof status?.installation_id === 'string' && status.installation_id.trim()) {
        installationId = status.installation_id.trim();
      }
    } catch {
      // Never auto-pair or block the Host error path when status lookup fails.
    }
  }

  let result: OysterunPushTestResponse;
  try {
    result = await sendOysterunPushTestNotification(
      installationId ? { installationId } : undefined
    );
  } catch (err) {
    // Preserve HTTP 409 test_device_push_disabled and HTTP 429 rate-limit responses cleanly
    // (never rewrite them as "No registered token" and never auto-retry).
    const httpErr = err as {
      status?: number;
      code?: string;
      data?: { code?: string; error?: string; detail?: string };
      message?: string;
    };
    const errorCode =
      (typeof httpErr?.code === 'string' && httpErr.code.trim()) ||
      (typeof httpErr?.data?.code === 'string' && httpErr.data.code.trim()) ||
      '';
    if (httpErr?.status === 409 || errorCode === 'test_device_push_disabled') {
      const message =
        (typeof httpErr?.data?.error === 'string' && httpErr.data.error.trim()) ||
        (typeof httpErr?.message === 'string' && httpErr.message.trim()) ||
        `Notifications are turned off for this ${deviceLabel} on this Host. Turn them on in Push Devices before sending a test.`;
      throw Object.assign(new Error(message), {
        status: httpErr?.status ?? 409,
        code: errorCode || 'test_device_push_disabled',
        data: httpErr?.data,
      });
    }
    if (httpErr?.status === 429) {
      const retryAfterSeconds = (err as { retryAfterSeconds?: number })?.retryAfterSeconds;
      const message =
        (typeof httpErr?.data?.error === 'string' && httpErr.data.error.trim()) ||
        (typeof httpErr?.message === 'string' && httpErr.message.trim()) ||
        'Too many test notifications right now. Wait a moment and try again.';
      throw Object.assign(new Error(message), {
        status: 429,
        code: errorCode || 'rate_limited',
        data: httpErr?.data,
        ...(typeof retryAfterSeconds === 'number' ? { retryAfterSeconds } : {}),
      });
    }
    throw err;
  }

  const cloudResult = Array.isArray(result.results)
    ? result.results.find((entry) => entry?.delivery === 'cloud') ?? result.results[0]
    : undefined;
  const selectedTokenCount = Number(cloudResult?.selected_token_count);
  if (Number.isFinite(selectedTokenCount) && selectedTokenCount <= 0) {
    throw new Error(
      `No registered ${deviceLabel} token was found for this Host. Enable notifications on this ${deviceLabel} first.`
    );
  }
  // P870: selected_token_count > 0 may belong to another phone paired to this Host.
  // Only confirm local registration when THIS device's own token/topic/env is verified in Cloud.
  if (
    Number.isFinite(selectedTokenCount) &&
    selectedTokenCount > 0 &&
    (await isLocalNativeDeviceRegisteredInCloud())
  ) {
    markOysterunNativePushRegistered();
  }
  return result;
}

export async function sendOysterunIOSPushTestNotification(): Promise<OysterunPushTestResponse> {
  return sendOysterunNativePushTestNotification();
}

export async function bindOysterunNativePushLifecycleReconciliation(): Promise<void> {
  await ensureAndroidPushCapabilitiesChecked();
  if (oysterunPushLifecycleBound || !isOysterunNativePushRuntime()) return;
  oysterunPushLifecycleBound = true;
  await bindOysterunNativePushRegistrationListeners();
  await App.addListener('appStateChange', ({ isActive }) => {
    if (isActive) {
      reconcileOysterunNativePushRegistration({
        requestPermission: false,
        explicitUserAction: false,
      }).catch((err) => {
        // eslint-disable-next-line no-console
        console.warn('[oysterun-push] foreground reconciliation failed', err);
      });
    }
  });
}

export async function bindOysterunIOSPushLifecycleReconciliation(): Promise<void> {
  return bindOysterunNativePushLifecycleReconciliation();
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

export async function validateActiveHostRemotePushTap(
  data: Record<string, unknown> | null | undefined
): Promise<
  | { ok: true; validated: Extract<ValidatedNotificationTapPayload, { ok: true }> }
  | { ok: false; reason: string; targetHostId?: string; activeHostId?: string | null }
> {
  const syntax = validateOysterunNotificationTapPayload(data, {
    requireRegistrationEpoch: true,
  });
  if (!syntax.ok) {
    return { ok: false, reason: syntax.reason };
  }
  const activeHostId = OysterunHostClient.getActiveOysterunHostId();
  if (!activeHostId || syntax.hostId !== activeHostId) {
    return {
      ok: false,
      reason: 'cross_host',
      targetHostId: syntax.hostId,
      activeHostId: activeHostId || null,
    };
  }
  let meta = await OysterunHostClient.ensureActiveOysterunHostPushMetadata({ forceRefresh: false });
  if (!meta) {
    return { ok: false, reason: 'unverifiable_host_metadata' };
  }
  let strict = validateOysterunNotificationTapPayload(data, {
    expectedCloudStage: meta.cloudStage,
    expectedRegistrationEpoch: meta.registrationEpoch,
    requireRegistrationEpoch: true,
  });
  if (!strict.ok && strict.reason === 'stale_registration_epoch') {
    // Re-check Host /auth/login-options once in case the Host rotated its epoch since cache write.
    const refreshed = await OysterunHostClient.ensureActiveOysterunHostPushMetadata({
      forceRefresh: true,
    });
    if (!refreshed) {
      return { ok: false, reason: 'unverifiable_host_metadata' };
    }
    meta = refreshed;
    strict = validateOysterunNotificationTapPayload(data, {
      expectedCloudStage: meta.cloudStage,
      expectedRegistrationEpoch: meta.registrationEpoch,
      requireRegistrationEpoch: true,
    });
  }
  if (!strict.ok) {
    return { ok: false, reason: strict.reason };
  }
  return { ok: true, validated: strict };
}

export async function bindOysterunNativeRemotePushNotificationActions(): Promise<void> {
  await ensureAndroidPushCapabilitiesChecked();
  if (oysterunPushActionBound || !isOysterunNativePushRuntime()) return;
  oysterunPushActionBound = true;
  try {
    await PushNotifications.addListener('pushNotificationActionPerformed', (event) => {
      void (async () => {
        const data = (event?.notification?.data || {}) as Record<string, unknown>;
        // P903-I4 / N04 / J01: strictly validate tap payload (hostId, cloudStage,
        // registrationEpoch against trusted Host metadata, and /app relative route)
        // fail-closed BEFORE navigating inside the current Host SPA.
        const check = await validateActiveHostRemotePushTap(data);
        if (!check.ok) {
          if (check.reason === 'cross_host') {
            recordOysterunRouteCNavigationDiagnostic('notification_navigation', {
              navigation_source: 'web_chat_capacitor_remote_push_action',
              navigation_method: 'aborted_cross_host',
              target_host_id: check.targetHostId || null,
              active_host_id: check.activeHostId || null,
            });
          } else {
            recordOysterunRouteCNavigationDiagnostic('notification_navigation', {
              navigation_source: 'web_chat_capacitor_remote_push_action',
              navigation_method: 'aborted_invalid_payload',
              reason: check.reason,
            });
          }
          return;
        }
        const validated = check.validated;
        const url = validated.route;
        const sessionId = getSessionChatUrlSessionId(url);
        const dataSessionId =
          typeof data.host_session_id === 'string'
            ? data.host_session_id
            : typeof data.oysterun_session_id === 'string'
              ? data.oysterun_session_id
              : '';
        const focusEventId =
          typeof data.focus_event_id === 'string'
            ? data.focus_event_id
            : typeof data.oysterun_focus_event_id === 'string'
              ? data.oysterun_focus_event_id
              : '';
        if (
          sessionId &&
          (!dataSessionId || dataSessionId === sessionId) &&
          openOysterunSessionNotificationInPage({
            sessionId,
            focusEventId,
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
      })();
    });
  } catch (err) {
    oysterunPushActionBound = false;
    // eslint-disable-next-line no-console
    console.warn('[oysterun-push] action listener registration failed', err);
  }
}

export async function bindOysterunIOSRemotePushNotificationActions(): Promise<void> {
  return bindOysterunNativeRemotePushNotificationActions();
}

/**
 * P903-I4: Passive lifecycle binding only — never prompts OS permission and never auto-pairs.
 * Reconciles token refresh strictly when the phone is ALREADY push-eligible for this Host.
 */
export async function bindOysterunNativePushLifecycleOnly(): Promise<void> {
  await bindOysterunNativePushLifecycleReconciliation();
  try {
    await reconcileOysterunNativePushRegistration({
      requestPermission: false,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[oysterun-push] passive reconciliation failed', err);
  }
}

/**
 * P903-I4: Closing the auto-pairing & auto-prompting bypass on sign-in/mount.
 * Delegates strictly to passive lifecycle reconciliation (no permission prompt, no auto-pair).
 */
export async function ensureOysterunNativePushRegistered(): Promise<void> {
  await bindOysterunNativePushLifecycleOnly();
}

export async function ensureOysterunIOSPushRegistered(): Promise<void> {
  return bindOysterunNativePushLifecycleOnly();
}
