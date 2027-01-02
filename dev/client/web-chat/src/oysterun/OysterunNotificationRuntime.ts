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

export type OysterunNativePushReconciliationOutcome =
  | 'registered'
  | 'blocked'
  | 'unavailable'
  | 'failed';

export type OysterunNativePushPermissionSnapshot =
  | 'granted'
  | 'denied'
  | 'prompt'
  | 'not_checked';

export type OysterunNativePushRegisterEventKind =
  | 'none'
  | 'registration'
  | 'registrationError'
  | 'timeout'
  | 'register_rejected';

export type OysterunNativePushReconciliationResult = {
  outcome: OysterunNativePushReconciliationOutcome;
  reason: string;
  cloudStatus: OysterunPushRegistrationStatus['status'] | 'unknown';
  permissionState: OysterunNativePushPermissionSnapshot;
  installationId: string | null;
  installationIdPresent: boolean;
  installationIdShortCode: string | null;
  adapter: 'ios' | 'android' | null;
  hostId: string | null;
  cloudStage: string | null;
  registrationEpoch: string | null;
  attempts: number;
  previousAttemptError: string;
  lastError: string;
  stoppedAt: string;
  joinedInFlight: boolean;
  registerCalled: boolean;
  registerEvent: OysterunNativePushRegisterEventKind;
  postConfirmed: boolean;
  cachedHit: boolean;
  cooldownRemainingMs: number;
  bridgeDiagnostics: OysterunHostClient.OysterunNativePushBridgeDiagnostics | null;
  updatedAt: string;
};

type OysterunPushReconciliationSnapshot = {
  state: 'idle' | 'checking' | 'registered' | 'retrying' | 'blocked' | 'failed';
  outcome: OysterunNativePushReconciliationOutcome | 'idle';
  reason: string;
  cloudStatus: OysterunPushRegistrationStatus['status'] | 'unknown';
  permissionState: OysterunNativePushPermissionSnapshot;
  installationIdPresent: boolean;
  installationIdShortCode: string | null;
  stoppedAt: string;
  previousAttemptError: string;
  registerCalled: boolean;
  registerEvent: OysterunNativePushRegisterEventKind;
  postConfirmed: boolean;
  cachedHit: boolean;
  cooldownRemainingMs: number;
  bridgeDiagnostics: OysterunHostClient.OysterunNativePushBridgeDiagnostics | null;
  retryAttempt: number;
  lastError: string;
  updatedAt: string;
};

let reconciliationSnapshot: OysterunPushReconciliationSnapshot = {
  state: 'idle',
  outcome: 'idle',
  reason: '',
  cloudStatus: 'unknown',
  permissionState: 'not_checked',
  installationIdPresent: false,
  installationIdShortCode: null,
  stoppedAt: '',
  previousAttemptError: '',
  registerCalled: false,
  registerEvent: 'none',
  postConfirmed: false,
  cachedHit: false,
  cooldownRemainingMs: 0,
  bridgeDiagnostics: null,
  retryAttempt: 0,
  lastError: '',
  updatedAt: new Date(0).toISOString(),
};
let lastReconciliationResult: OysterunNativePushReconciliationResult | null = null;
const reconciliationListeners = new Set<() => void>();

export function getOysterunPushReconciliationSnapshot(): OysterunPushReconciliationSnapshot {
  return { ...reconciliationSnapshot };
}

export function getLastOysterunNativePushReconciliationResult(): OysterunNativePushReconciliationResult | null {
  return lastReconciliationResult ? { ...lastReconciliationResult } : null;
}

type CapturedPushScope = {
  transport: OysterunPushTransport;
  hostId: string;
  cloudStage: string;
  registrationEpoch: string;
  authEpoch: number;
  scopeKey: string;
};

function readBridgeDiagnosticsSafe(): OysterunHostClient.OysterunNativePushBridgeDiagnostics | null {
  try {
    if (typeof OysterunHostClient.inspectOysterunNativePushBridgeDiagnostics === 'function') {
      return OysterunHostClient.inspectOysterunNativePushBridgeDiagnostics();
    }
  } catch {
    /* diagnostics are strictly best-effort */
  }
  return null;
}

function isHostCurrentlySignedOut(): boolean {
  try {
    if (typeof OysterunHostClient.isOysterunHostSignedOut === 'function') {
      return OysterunHostClient.isOysterunHostSignedOut();
    }
  } catch {
    /* ignore */
  }
  return false;
}

function toHostClientScopeExpectation(
  scope: CapturedPushScope
): OysterunHostClient.OysterunPushScopeExpectation {
  return {
    expectedAuthEpoch: scope.authEpoch,
    ...(scope.hostId ? { expectedHostId: scope.hostId } : {}),
    ...(scope.cloudStage ? { expectedCloudStage: scope.cloudStage } : {}),
    ...(scope.registrationEpoch
      ? { expectedRegistrationEpoch: scope.registrationEpoch }
      : {}),
  };
}

function lockCapturedPushScope(
  base: CapturedPushScope,
  observed: CapturedPushScope
): CapturedPushScope {
  const hostId = base.hostId || observed.hostId;
  const cloudStage = base.cloudStage || observed.cloudStage;
  const registrationEpoch = base.registrationEpoch || observed.registrationEpoch;
  return {
    transport: base.transport,
    hostId,
    cloudStage,
    registrationEpoch,
    authEpoch: base.authEpoch,
    scopeKey: `${base.transport}|${hostId}|${cloudStage}|${registrationEpoch}|${base.authEpoch}`,
  };
}

type EntryPushScopeSnapshot = {
  signedOut: boolean;
  authEpoch: number;
  hostId: string;
  cloudStage: string;
  registrationEpoch: string;
};

function captureEntryPushScopeSnapshot(
  overrides?: Partial<EntryPushScopeSnapshot>
): EntryPushScopeSnapshot {
  const signedOut = overrides?.signedOut ?? isHostCurrentlySignedOut();
  const authEpoch =
    typeof overrides?.authEpoch === 'number'
      ? overrides.authEpoch
      : typeof OysterunHostClient.getOysterunPushAuthEpoch === 'function'
        ? OysterunHostClient.getOysterunPushAuthEpoch()
        : 0;
  const hostId =
    overrides?.hostId !== undefined
      ? overrides.hostId
      : typeof OysterunHostClient.getActiveOysterunHostId === 'function'
        ? OysterunHostClient.getActiveOysterunHostId() || ''
        : '';
  // B4.3: Capture ONLY the verified cloudStage (never the unverified fallback default 'prod'!).
  const cloudStage =
    overrides?.cloudStage !== undefined
      ? overrides.cloudStage
      : typeof OysterunHostClient.getActiveOysterunVerifiedCloudStage === 'function'
        ? OysterunHostClient.getActiveOysterunVerifiedCloudStage() || ''
        : '';
  const registrationEpoch =
    overrides?.registrationEpoch !== undefined
      ? overrides.registrationEpoch
      : typeof OysterunHostClient.getActiveOysterunRegistrationEpoch === 'function'
        ? OysterunHostClient.getActiveOysterunRegistrationEpoch() || ''
        : '';
  return {
    signedOut,
    authEpoch,
    hostId,
    cloudStage,
    registrationEpoch,
  };
}

function isEntryPushScopeCurrent(entry: EntryPushScopeSnapshot): boolean {
  if (entry.signedOut || isHostCurrentlySignedOut()) return false;
  const live = captureEntryPushScopeSnapshot();
  if (live.authEpoch !== entry.authEpoch) return false;
  if (entry.hostId && live.hostId !== entry.hostId) return false;
  if (entry.cloudStage && live.cloudStage !== entry.cloudStage) return false;
  if (entry.registrationEpoch && live.registrationEpoch !== entry.registrationEpoch) return false;
  return true;
}

function readCurrentPushScope(
  adapter: OysterunNativePushAdapter,
  overrideAuthEpoch?: number
): CapturedPushScope {
  const hostId =
    typeof OysterunHostClient.getActiveOysterunHostId === 'function'
      ? OysterunHostClient.getActiveOysterunHostId() || ''
      : '';
  // B4.3: Strictly use verified cloudStage (empty string when unknown — NEVER treat fallback 'prod' as verified!).
  const cloudStage =
    typeof OysterunHostClient.getActiveOysterunVerifiedCloudStage === 'function'
      ? OysterunHostClient.getActiveOysterunVerifiedCloudStage() || ''
      : '';
  const registrationEpoch =
    typeof OysterunHostClient.getActiveOysterunRegistrationEpoch === 'function'
      ? OysterunHostClient.getActiveOysterunRegistrationEpoch() || ''
      : '';
  const authEpoch =
    typeof overrideAuthEpoch === 'number'
      ? overrideAuthEpoch
      : typeof OysterunHostClient.getOysterunPushAuthEpoch === 'function'
        ? OysterunHostClient.getOysterunPushAuthEpoch()
        : 0;
  return {
    transport: adapter.transport,
    hostId,
    cloudStage,
    registrationEpoch,
    authEpoch,
    scopeKey: `${adapter.transport}|${hostId}|${cloudStage}|${registrationEpoch}|${authEpoch}`,
  };
}

function isCapturedScopeCurrent(
  adapter: OysterunNativePushAdapter,
  captured: CapturedPushScope
): boolean {
  if (isHostCurrentlySignedOut()) return false;
  const live = readCurrentPushScope(adapter);
  if (live.transport !== captured.transport) return false;
  if (live.authEpoch !== captured.authEpoch) return false;
  if (captured.hostId && live.hostId !== captured.hostId) return false;
  if (captured.cloudStage && live.cloudStage !== captured.cloudStage) return false;
  if (captured.registrationEpoch && live.registrationEpoch !== captured.registrationEpoch) {
    return false;
  }
  return true;
}

function isStaleAuthEpochError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; staleAuthEpoch?: unknown };
  return e.staleAuthEpoch === true || e.code === 'oysterun_push_auth_epoch_changed';
}

function isNonRetryablePushError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { fatalNonRetryable?: unknown; code?: unknown };
  return e.fatalNonRetryable === true || e.code === 'installation_id_mismatch';
}

function withBoundedPushStepTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  createTimeoutError: () => Error
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timerId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(createTimeoutError());
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timerId);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timerId);
        reject(err);
      }
    );
  });
}

function createTaggedPushError(
  code: string,
  safeMessage: string,
  registerEvent?: OysterunNativePushRegisterEventKind
): Error & { code: string; safeMessage: string; registerEvent?: OysterunNativePushRegisterEventKind } {
  const err = new Error(safeMessage) as Error & {
    code: string;
    safeMessage: string;
    registerEvent?: OysterunNativePushRegisterEventKind;
  };
  err.code = code;
  err.safeMessage = safeMessage;
  if (registerEvent) {
    err.registerEvent = registerEvent;
  }
  return err;
}

// B1: Map ANY error strictly onto an allowlisted fixed code and safe message.
// NEVER forward raw Error.message strings (which could contain Bearer tokens,
// APNs/FCM device tokens, full hashes, credentials, or identifiable URLs).
export function classifyOysterunNativePushError(
  err: unknown,
  adapter?: OysterunNativePushAdapter | null
): { code: string; message: string } {
  const deviceLabel = adapter?.deviceLabel ?? 'iPhone';
  const settingsLabel = adapter?.settingsLabel ?? 'iOS Settings';
  const transportLabel = adapter?.transportLabel ?? 'APNs';
  const e = err && typeof err === 'object' ? (err as { code?: unknown; errorCode?: unknown; registerEvent?: unknown; staleAuthEpoch?: unknown }) : null;
  if (e?.staleAuthEpoch === true || e?.code === 'oysterun_push_auth_epoch_changed') {
    return { code: 'stale_auth_epoch', message: 'Sign-in state changed during push check.' };
  }
  const rawCode =
    typeof e?.code === 'string' && e.code.trim()
      ? e.code.trim()
      : typeof e?.errorCode === 'string' && e.errorCode.trim()
        ? e.errorCode.trim()
        : '';
  const regEvent = typeof e?.registerEvent === 'string' ? e.registerEvent : '';

  switch (rawCode) {
    case 'native_push_bridge_incomplete':
      return {
        code: 'native_push_bridge_incomplete',
        message: 'Native push bridge is incomplete on this App build.',
      };
    case 'app_build_env_unavailable':
      return {
        code: 'app_build_env_unavailable',
        message: 'Could not verify the native APNs build environment.',
      };
    case 'host_pairing_revoked':
      return {
        code: 'host_pairing_revoked',
        message: `This ${deviceLabel} is no longer paired for push notifications on this Host.`,
      };
    case 'host_not_paired':
    case 'pairing_required':
      return {
        code: 'host_not_paired',
        message: 'Push eligibility could not be verified for this Host.',
      };
    case 'permission_denied':
      return {
        code: 'permission_denied',
        message: `Notifications are turned off in ${settingsLabel}.`,
      };
    case 'permission_prompt':
      return {
        code: 'permission_prompt',
        message: `Notification permission has not been granted on this ${deviceLabel}.`,
      };
    case 'invalid_token_throttled':
      return {
        code: 'invalid_token_throttled',
        message: `${transportLabel} registration is temporarily paused after an invalid token.`,
      };
    case 'register_timeout':
    case 'timeout':
      return {
        code: 'register_timeout',
        message: `Timed out waiting for the native ${transportLabel} registration token.`,
      };
    case 'register_rejected':
      return {
        code: 'register_rejected',
        message: `Native ${transportLabel} registration could not start.`,
      };
    case 'registration_error':
    case 'registrationError':
      return {
        code: 'registration_error',
        message: `Native ${transportLabel} registration failed.`,
      };
    case 'registration_unconfirmed':
      return {
        code: 'registration_unconfirmed',
        message: `Cloud did not confirm ${transportLabel} token registration.`,
      };
    case 'status_mismatch':
      return {
        code: 'status_mismatch',
        message: `Cloud push status did not match this ${deviceLabel}.`,
      };
    case 'installation_id_mismatch':
      return {
        code: 'installation_id_mismatch',
        message: `Could not verify a consistent push installation for this ${deviceLabel}.`,
      };
    case 'empty_device_token':
      return {
        code: 'empty_device_token',
        message: `Received an empty ${transportLabel} device token.`,
      };
    default:
      break;
  }
  if (regEvent === 'timeout') {
    return {
      code: 'register_timeout',
      message: `Timed out waiting for the native ${transportLabel} registration token.`,
    };
  }
  if (regEvent === 'register_rejected') {
    return {
      code: 'register_rejected',
      message: `Native ${transportLabel} registration could not start.`,
    };
  }
  if (regEvent === 'registrationError') {
    return {
      code: 'registration_error',
      message: `Native ${transportLabel} registration failed.`,
    };
  }
  return {
    code: 'reconciliation_failed',
    message: `Could not refresh ${deviceLabel} notification status.`,
  };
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

function registeredScopeStorageKey(adapter: OysterunNativePushAdapter): string {
  return `${adapter.registeredKey}:scope`;
}

function isStoredScopeCompatible(
  adapter: OysterunNativePushAdapter,
  currentScope: CapturedPushScope,
  expectedInstallationId?: string | null
): boolean {
  try {
    const raw = window.localStorage.getItem(registeredScopeStorageKey(adapter));
    if (!raw) {
      // Allow legacy pre-scope test fixtures ONLY when no hostId/epoch/authEpoch scoping is active.
      return (
        !currentScope.hostId &&
        !currentScope.registrationEpoch &&
        currentScope.authEpoch === 0 &&
        !expectedInstallationId
      );
    }
    const parsed = JSON.parse(raw) as {
      hostId?: string;
      cloudStage?: string;
      registrationEpoch?: string;
      authEpoch?: number;
      installationId?: string | null;
      scopeKey?: string;
    };
    if (typeof parsed.authEpoch === 'number' && parsed.authEpoch !== currentScope.authEpoch) {
      return false;
    }
    if ((parsed.hostId || '') !== currentScope.hostId) {
      return false;
    }
    if ((parsed.cloudStage || '') !== currentScope.cloudStage) {
      return false;
    }
    if ((parsed.registrationEpoch || '') !== currentScope.registrationEpoch) {
      return false;
    }
    if (parsed.scopeKey && parsed.scopeKey !== currentScope.scopeKey) {
      return false;
    }
    if (expectedInstallationId && (parsed.installationId || '') !== expectedInstallationId) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isOysterunNativePushRegistered(): boolean {
  if (isHostCurrentlySignedOut()) return false;
  const adapter = getOysterunNativePushAdapter();
  if (!adapter) return false;
  const scope = readCurrentPushScope(adapter);
  if (oysterunNativeRegistrationConfirmedScope === scope.scopeKey) {
    return true;
  }
  try {
    return (
      window.localStorage.getItem(adapter.registeredKey) === '1' &&
      isStoredScopeCompatible(adapter, scope)
    );
  } catch {
    return oysterunNativeRegistrationConfirmedScope === scope.scopeKey;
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

function markOysterunNativeRegistered(
  adapter: OysterunNativePushAdapter,
  token: string,
  explicitScope?: CapturedPushScope,
  installationId?: string | null
): void {
  const scope = explicitScope ?? readCurrentPushScope(adapter);
  const normalized = adapter.normalizeToken(token);
  const normalizedInstallId =
    typeof installationId === 'string' && installationId.trim() ? installationId.trim() : null;
  oysterunNativeRegistrationConfirmedScope = scope.scopeKey;
  oysterunNativeRegistrationMemoryToken = {
    scope: scope.scopeKey,
    token: normalized,
    installationId: normalizedInstallId,
  };
  try {
    window.localStorage.setItem(adapter.registeredKey, '1');
    window.localStorage.setItem(
      registeredScopeStorageKey(adapter),
      JSON.stringify({
        hostId: scope.hostId,
        cloudStage: scope.cloudStage,
        registrationEpoch: scope.registrationEpoch,
        authEpoch: scope.authEpoch,
        installationId: normalizedInstallId,
        scopeKey: scope.scopeKey,
      })
    );
    window.localStorage.setItem(adapter.tokenKey, normalized);
    window.localStorage.removeItem(adapter.invalidRetryKey);
  } catch {
    /* storage unavailable - in-memory scope confirmation remains authoritative for this run */
  }
}

function markOysterunNativeUnregistered(adapter: OysterunNativePushAdapter): void {
  oysterunNativeRegistrationConfirmedScope = null;
  oysterunNativeRegistrationMemoryToken = null;
  try {
    window.localStorage.removeItem(adapter.registeredKey);
    window.localStorage.removeItem(registeredScopeStorageKey(adapter));
  } catch {
    /* storage unavailable - Cloud remains authoritative */
  }
}

export function markOysterunNativePushRegistered(): void {
  const adapter = getOysterunNativePushAdapter();
  if (adapter) {
    const scope = readCurrentPushScope(adapter);
    oysterunNativeRegistrationConfirmedScope = scope.scopeKey;
    try {
      window.localStorage.setItem(adapter.registeredKey, '1');
      window.localStorage.setItem(
        registeredScopeStorageKey(adapter),
        JSON.stringify({
          hostId: scope.hostId,
          cloudStage: scope.cloudStage,
          registrationEpoch: scope.registrationEpoch,
          authEpoch: scope.authEpoch,
          installationId: null,
          scopeKey: scope.scopeKey,
        })
      );
    } catch {
      /* storage unavailable - Cloud remains authoritative */
    }
  }
  updateReconciliationSnapshot({
    state: 'registered',
    outcome: 'registered',
    cloudStatus: 'registered',
    retryAttempt: 0,
    lastError: '',
  });
}

export function markOysterunIOSRemoteAPNsRegistered(): void {
  markOysterunNativePushRegistered();
}

function cachedOysterunNativeToken(
  adapter: OysterunNativePushAdapter,
  expectedInstallationId?: string | null
): string | null {
  if (isHostCurrentlySignedOut()) return null;
  const scope = readCurrentPushScope(adapter);
  if (oysterunNativeRegistrationMemoryToken?.scope === scope.scopeKey) {
    if (
      !expectedInstallationId ||
      oysterunNativeRegistrationMemoryToken.installationId === expectedInstallationId
    ) {
      return oysterunNativeRegistrationMemoryToken.token;
    }
    return null;
  }
  try {
    if (!isStoredScopeCompatible(adapter, scope, expectedInstallationId)) return null;
    const stored = window.localStorage.getItem(adapter.tokenKey);
    if (stored) return stored;
  } catch {
    /* fall through */
  }
  return null;
}

type OysterunNativeProcessRegistration = {
  token_hash_prefix: string;
  topic: string;
  environment: string;
  transport: OysterunPushTransport;
  host_id?: string;
  cloud_stage?: string;
  registration_epoch?: string;
  installation_id?: string;
  auth_epoch?: number;
};

function clearOysterunNativeProcessRegistration(adapter: OysterunNativePushAdapter): void {
  oysterunNativeRegistrationConfirmedScope = null;
  oysterunNativeRegistrationMemoryToken = null;
  try {
    window.sessionStorage.removeItem(adapter.processRegistrationKey);
  } catch {
    /* process-local confirmation remains available when storage is unavailable */
  }
}

function rememberOysterunNativeProcessRegistrationSync(
  adapter: OysterunNativePushAdapter,
  scope: CapturedPushScope,
  details: {
    tokenHashPrefix: string;
    topic: string;
    environment: string;
    installationId?: string | null;
  }
): void {
  const normalizedInstallId =
    typeof details.installationId === 'string' && details.installationId.trim()
      ? details.installationId.trim()
      : '';
  try {
    const marker: OysterunNativeProcessRegistration = {
      token_hash_prefix: details.tokenHashPrefix,
      topic: details.topic,
      environment: details.environment,
      transport: adapter.transport,
      ...(scope.hostId ? { host_id: scope.hostId } : {}),
      ...(scope.cloudStage ? { cloud_stage: scope.cloudStage } : {}),
      ...(scope.registrationEpoch ? { registration_epoch: scope.registrationEpoch } : {}),
      ...(normalizedInstallId ? { installation_id: normalizedInstallId } : {}),
      auth_epoch: scope.authEpoch,
    };
    window.sessionStorage.setItem(adapter.processRegistrationKey, JSON.stringify(marker));
  } catch {
    /* process-local confirmation remains available when storage is unavailable */
  }
}

async function hasOysterunNativeProcessRegistration(
  adapter: OysterunNativePushAdapter,
  token: string,
  status: OysterunPushRegistrationStatus,
  explicitScope?: CapturedPushScope,
  expectedInstallationId?: string | null,
  precomputedIdentity?: { topic: string; environment: string } | null
): Promise<boolean> {
  const scope = explicitScope ?? readCurrentPushScope(adapter);
  const normalizedToken = adapter.normalizeToken(token);
  const normalizedExpectedId =
    typeof expectedInstallationId === 'string' && expectedInstallationId.trim()
      ? expectedInstallationId.trim()
      : '';
  if (
    oysterunNativeRegistrationConfirmedScope === scope.scopeKey &&
    oysterunNativeRegistrationMemoryToken?.scope === scope.scopeKey &&
    oysterunNativeRegistrationMemoryToken.token === normalizedToken &&
    (!normalizedExpectedId ||
      oysterunNativeRegistrationMemoryToken.installationId === normalizedExpectedId)
  ) {
    return true;
  }
  try {
    const raw = window.sessionStorage.getItem(adapter.processRegistrationKey);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<OysterunNativeProcessRegistration>;
    if (typeof parsed.auth_epoch === 'number') {
      if (parsed.auth_epoch !== scope.authEpoch) return false;
    } else if (scope.authEpoch > 0) {
      return false;
    }
    if ((parsed.host_id || '') !== scope.hostId) {
      return false;
    }
    if ((parsed.cloud_stage || '') !== scope.cloudStage) {
      return false;
    }
    if ((parsed.registration_epoch || '') !== scope.registrationEpoch) {
      return false;
    }
    if (normalizedExpectedId && (parsed.installation_id || '') !== normalizedExpectedId) {
      return false;
    }
    const identity =
      precomputedIdentity ?? (await resolveNativePushIdentitySafe(adapter.transport));
    const prefix = await tokenHashPrefixForTransport(normalizedToken, adapter.transport);
    const matches =
      parsed.token_hash_prefix === prefix &&
      parsed.token_hash_prefix === status.token_hash_prefix &&
      parsed.topic === identity.topic &&
      parsed.topic === status.topic &&
      parsed.environment === identity.environment &&
      parsed.environment === status.environment;
    if (matches) {
      oysterunNativeRegistrationConfirmedScope = scope.scopeKey;
      oysterunNativeRegistrationMemoryToken = {
        scope: scope.scopeKey,
        token: normalizedToken,
        installationId: normalizedExpectedId || parsed.installation_id || null,
      };
    }
    return matches;
  } catch {
    return false;
  }
}

function getInvalidTupleCooldownRemainingMs(
  adapter: OysterunNativePushAdapter,
  status: OysterunPushRegistrationStatus
): number {
  if (status.status !== 'invalid' || !status.token_hash_prefix) return 0;
  try {
    const raw = window.localStorage.getItem(adapter.invalidRetryKey);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { key?: string; attemptedAt?: number };
    const key = [
      adapter.transport,
      status.token_hash_prefix,
      status.topic || '',
      status.environment || '',
    ].join(':');
    if (parsed.key !== key || !Number.isFinite(parsed.attemptedAt)) return 0;
    const elapsed = Date.now() - Number(parsed.attemptedAt);
    const remaining = OYSTERUN_IOS_APNS_INVALID_RETRY_COOLDOWN_MS - elapsed;
    return remaining > 0 ? remaining : 0;
  } catch {
    return 0;
  }
}

function shouldThrottleInvalidTuple(
  adapter: OysterunNativePushAdapter,
  status: OysterunPushRegistrationStatus
): boolean {
  return getInvalidTupleCooldownRemainingMs(adapter, status) > 0;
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
let oysterunPushListenersBindPromise: Promise<void> | null = null;
let oysterunPushActionBound = false;
let oysterunPushLifecycleBound = false;
let oysterunNativeRegistrationConfirmedScope: string | null = null;
let oysterunNativeRegistrationMemoryToken: {
  scope: string;
  token: string;
  installationId: string | null;
} | null = null;
let oysterunPushReconciliationInFlight: {
  scopeKey: string;
  requestPermission: boolean;
  promise: Promise<OysterunNativePushReconciliationResult>;
} | null = null;
let oysterunNativePushEligible = false;
let oysterunInFlightTokenSubmission: {
  key: string;
  promise: Promise<{
    token: string;
    installationId: string | null;
    confirmedStatus: OysterunPushRegistrationStatus | null;
    tokenHashPrefix: string;
    topic: string;
    environment: string;
  }>;
} | null = null;
let oysterunNativeRegistrationWaiter: {
  id: symbol;
  scope: CapturedPushScope;
  expectedInstallationId: string | null;
  onTokenConfirmed: (confirmed: {
    token: string;
    installationId: string | null;
    eventKind: OysterunNativePushRegisterEventKind;
    tokenHashPrefix: string;
    topic: string;
    environment: string;
  }) => void;
  onError: (error: Error, eventKind: OysterunNativePushRegisterEventKind) => void;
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

async function submitAndVerifyNativePushToken(
  adapter: OysterunNativePushAdapter,
  normalizedToken: string,
  expectedInstallationId: string | null,
  explicitScope?: CapturedPushScope,
  commitOnSuccess = true
): Promise<{
  token: string;
  installationId: string | null;
  confirmedStatus: OysterunPushRegistrationStatus;
  scope: CapturedPushScope;
  tokenHashPrefix: string;
  topic: string;
  environment: string;
}> {
  if (!normalizedToken) {
    throw createTaggedPushError(
      'empty_device_token',
      `Received an empty ${adapter.transportLabel} device token.`
    );
  }
  const capturedScope = explicitScope ?? readCurrentPushScope(adapter);
  if (!isCapturedScopeCurrent(adapter, capturedScope)) {
    throw createTaggedPushError(
      'oysterun_push_auth_epoch_changed',
      'Sign-in state changed during push check.'
    );
  }
  const submissionKey = `${capturedScope.scopeKey}|${expectedInstallationId || ''}|${normalizedToken}`;
  if (oysterunInFlightTokenSubmission?.key === submissionKey) {
    const coalesced = await oysterunInFlightTokenSubmission.promise;
    return {
      token: coalesced.token,
      installationId: coalesced.installationId,
      confirmedStatus: coalesced.confirmedStatus as OysterunPushRegistrationStatus,
      scope: capturedScope,
      tokenHashPrefix: coalesced.tokenHashPrefix,
      topic: coalesced.topic,
      environment: coalesced.environment,
    };
  }

  const runPromise = (async () => {
    const expectedPrefix = await tokenHashPrefixForTransport(normalizedToken, adapter.transport);
    const identity = await withBoundedPushStepTimeout(
      resolveNativePushIdentitySafe(adapter.transport),
      OYSTERUN_IOS_APNS_REGISTRATION_TIMEOUT_MS,
      () =>
        createTaggedPushError(
          'register_timeout',
          `Timed out waiting for the native ${adapter.transportLabel} registration token.`,
          'timeout'
        )
    );
    if (!isCapturedScopeCurrent(adapter, capturedScope)) {
      throw createTaggedPushError(
        'oysterun_push_auth_epoch_changed',
        'Sign-in state changed during push check.'
      );
    }

    // P903-I4: NEVER auto-pair or repair revoked installations during token registration.
    // B4 (scopeFlip3): Pass pinned scope into registerOysterunPushToken so a Host/stage/epoch
    // flip aborts BEFORE syncOysterunAndroidActiveHostContext or ANY native plugin call!
    const rawRegisterResult = (await registerOysterunPushToken(
      adapter.transport === 'fcm'
        ? {
            transport: 'fcm',
            fcm_token: normalizedToken,
            permission_state: 'authorized',
          }
        : {
            transport: 'apns',
            apns_token: normalizedToken,
            permission_state: 'authorized',
          },
      toHostClientScopeExpectation(capturedScope)
    )) as {
      status?: unknown;
      token_hash_prefix?: unknown;
      installation_id?: unknown;
    } | null | undefined;

    if (!isCapturedScopeCurrent(adapter, capturedScope)) {
      throw createTaggedPushError(
        'oysterun_push_auth_epoch_changed',
        'Sign-in state changed during push check.'
      );
    }

    // B3: Require status === 'registered' AND matching 8-char SHA-256 token_hash_prefix on authorized POST.
    if (!rawRegisterResult || rawRegisterResult.status !== 'registered') {
      throw createTaggedPushError(
        'registration_unconfirmed',
        `Cloud did not confirm ${adapter.transportLabel} token registration.`
      );
    }
    const postPrefix =
      typeof rawRegisterResult.token_hash_prefix === 'string'
        ? rawRegisterResult.token_hash_prefix.trim().toLowerCase()
        : '';
    if (!/^[a-f0-9]{8}$/.test(postPrefix) || postPrefix !== expectedPrefix.toLowerCase()) {
      throw createTaggedPushError(
        'registration_unconfirmed',
        `Cloud did not confirm ${adapter.transportLabel} token registration.`
      );
    }

    const confirmedStatus = await readOysterunPushRegistrationStatus(
      toHostClientScopeExpectation(capturedScope)
    );
    if (!isCapturedScopeCurrent(adapter, capturedScope)) {
      throw createTaggedPushError(
        'oysterun_push_auth_epoch_changed',
        'Sign-in state changed during push check.'
      );
    }

    // B3: Require COMPLETE readback proof (status, 8-char prefix, topic, environment, and native installation_id).
    if (confirmedStatus.status !== 'registered') {
      throw createTaggedPushError(
        'status_mismatch',
        `Cloud push status did not match this ${adapter.deviceLabel}.`
      );
    }
    const statusPrefix =
      typeof confirmedStatus.token_hash_prefix === 'string'
        ? confirmedStatus.token_hash_prefix.trim().toLowerCase()
        : '';
    if (!/^[a-f0-9]{8}$/.test(statusPrefix) || statusPrefix !== expectedPrefix.toLowerCase()) {
      throw createTaggedPushError(
        'status_mismatch',
        `Cloud push status did not match this ${adapter.deviceLabel}.`
      );
    }
    const statusTopic =
      typeof confirmedStatus.topic === 'string' ? confirmedStatus.topic.trim() : '';
    if (!statusTopic || !identity.topic || statusTopic !== identity.topic) {
      throw createTaggedPushError(
        'status_mismatch',
        `Cloud push status did not match this ${adapter.deviceLabel}.`
      );
    }
    const statusEnv =
      typeof confirmedStatus.environment === 'string' ? confirmedStatus.environment.trim() : '';
    if (!statusEnv || !identity.environment || statusEnv !== identity.environment) {
      throw createTaggedPushError(
        'status_mismatch',
        `Cloud push status did not match this ${adapter.deviceLabel}.`
      );
    }
    const statusInstallId =
      typeof confirmedStatus.installation_id === 'string' && confirmedStatus.installation_id.trim()
        ? confirmedStatus.installation_id.trim()
        : null;
    const bridgeDiag = readBridgeDiagnosticsSafe();
    if (bridgeDiag?.isolatedPushReady && !statusInstallId) {
      throw createTaggedPushError(
        'status_mismatch',
        `Cloud push status did not match this ${adapter.deviceLabel}.`
      );
    }
    if (expectedInstallationId && statusInstallId !== expectedInstallationId) {
      // B3: Identity drifted during registration readback — non-retryable fatal error!
      throw Object.assign(
        createTaggedPushError(
          'installation_id_mismatch',
          `Could not verify a consistent push installation for this ${adapter.deviceLabel}.`
        ),
        { fatalNonRetryable: true }
      );
    }
    const effectiveInstallId = statusInstallId ?? expectedInstallationId;

    const finalScope = readCurrentPushScope(adapter);
    if (!isCapturedScopeCurrent(adapter, capturedScope)) {
      throw createTaggedPushError(
        'oysterun_push_auth_epoch_changed',
        'Sign-in state changed during push check.'
      );
    }
    if (commitOnSuccess) {
      rememberOysterunNativeProcessRegistrationSync(adapter, finalScope, {
        tokenHashPrefix: expectedPrefix,
        topic: identity.topic,
        environment: identity.environment,
        installationId: effectiveInstallId,
      });
      markOysterunNativeRegistered(adapter, normalizedToken, finalScope, effectiveInstallId);
      oysterunNativePushEligible = true;
    }
    return {
      token: normalizedToken,
      installationId: effectiveInstallId,
      confirmedStatus,
      scope: finalScope,
      tokenHashPrefix: expectedPrefix,
      topic: identity.topic,
      environment: identity.environment,
    };
  })().finally(() => {
    if (oysterunInFlightTokenSubmission?.key === submissionKey) {
      oysterunInFlightTokenSubmission = null;
    }
  });

  oysterunInFlightTokenSubmission = { key: submissionKey, promise: runPromise };
  return runPromise;
}

async function bindOysterunNativePushRegistrationListeners(): Promise<void> {
  const adapter = getOysterunNativePushAdapter();
  if (!adapter) return;
  if (oysterunPushListenersBound) return;
  if (oysterunPushListenersBindPromise) {
    await oysterunPushListenersBindPromise;
    return;
  }

  oysterunPushListenersBindPromise = (async () => {
    let registrationHandle: { remove?: () => Promise<void> | void } | null = null;
    try {
      registrationHandle = (await PushNotifications.addListener('registration', async (token) => {
        const currentAdapter = getOysterunNativePushAdapter();
        const activeWaiter = oysterunNativeRegistrationWaiter;
        if (!currentAdapter) {
          activeWaiter?.onError(
            createTaggedPushError(
              'reconciliation_failed',
              'Native push adapter became unavailable.',
              'registration'
            ),
            'registration'
          );
          return;
        }
        const normalizedToken = currentAdapter.normalizeToken(String(token?.value || ''));
        if (activeWaiter) {
          if (!isCapturedScopeCurrent(currentAdapter, activeWaiter.scope)) {
            activeWaiter.onError(
              createTaggedPushError(
                'oysterun_push_auth_epoch_changed',
                'Sign-in state changed during push check.',
                'registration'
              ),
              'registration'
            );
            return;
          }
          try {
            // B5: Do NOT mark registered or update global snapshot until BOTH
            // PushNotifications.register() resolves AND token POST/verify succeeds!
            const confirmed = await submitAndVerifyNativePushToken(
              currentAdapter,
              normalizedToken,
              activeWaiter.expectedInstallationId,
              activeWaiter.scope,
              false
            );
            activeWaiter.onTokenConfirmed({
              token: confirmed.token,
              installationId: confirmed.installationId,
              eventKind: 'registration',
              tokenHashPrefix: confirmed.tokenHashPrefix,
              topic: confirmed.topic,
              environment: confirmed.environment,
            });
          } catch (err) {
            const classified = classifyOysterunNativePushError(err, currentAdapter);
            const tagged = createTaggedPushError(
              classified.code,
              classified.message,
              'registration'
            );
            if (isStaleAuthEpochError(err)) {
              (tagged as Error & { staleAuthEpoch?: boolean }).staleAuthEpoch = true;
              tagged.code = 'oysterun_push_auth_epoch_changed';
            }
            if (isNonRetryablePushError(err)) {
              (tagged as Error & { fatalNonRetryable?: boolean }).fatalNonRetryable = true;
            }
            activeWaiter.onError(tagged, 'registration');
            // B1: Log only safe classified code (never raw error messages or tokens).
            // eslint-disable-next-line no-console
            console.warn('[oysterun-push] token register POST failed', classified.code);
          }
          return;
        }

        // B4: Late unsolicited registration event (no active waiter): MUST re-verify current Host
        // eligibility, live OS notification permission, AND current scope before accepting!
        const lateScope = readCurrentPushScope(currentAdapter);
        if (!isCapturedScopeCurrent(currentAdapter, lateScope)) return;
        try {
          const liveStatus = await readOysterunPushRegistrationStatus(
            toHostClientScopeExpectation(lateScope)
          );
          if (!isCapturedScopeCurrent(currentAdapter, lateScope)) return;
          const latePinnedScope = lockCapturedPushScope(
            lateScope,
            readCurrentPushScope(currentAdapter)
          );
          const isIneligible =
            liveStatus.status === 'pairing_required' ||
            liveStatus.reason === 'host_pairing_revoked' ||
            liveStatus.reason === 'host_not_paired';
          if (isIneligible) {
            oysterunNativePushEligible = false;
            clearOysterunNativeProcessRegistration(currentAdapter);
            markOysterunNativeUnregistered(currentAdapter);
            return;
          }
          const livePermission = await PushNotifications.checkPermissions();
          if (!isCapturedScopeCurrent(currentAdapter, latePinnedScope)) return;
          if (livePermission?.receive !== 'granted') {
            clearOysterunNativeProcessRegistration(currentAdapter);
            markOysterunNativeUnregistered(currentAdapter);
            return;
          }
          const expectedId =
            typeof liveStatus.installation_id === 'string' && liveStatus.installation_id.trim()
              ? liveStatus.installation_id.trim()
              : null;
          const bridgeDiag = readBridgeDiagnosticsSafe();
          if (bridgeDiag?.isolatedPushReady && !expectedId) {
            return;
          }
          const confirmed = await submitAndVerifyNativePushToken(
            currentAdapter,
            normalizedToken,
            expectedId,
            latePinnedScope,
            true
          );
          if (!isCapturedScopeCurrent(currentAdapter, latePinnedScope)) return;
          updateReconciliationSnapshot({
            state: 'registered',
            outcome: 'registered',
            reason: 'registered_fresh',
            cloudStatus: 'registered',
            permissionState: 'granted',
            installationIdPresent: Boolean(confirmed.installationId),
            installationIdShortCode: null,
            stoppedAt: 'registered',
            registerCalled: true,
            registerEvent: 'registration',
            postConfirmed: true,
            cachedHit: false,
            cooldownRemainingMs: 0,
            retryAttempt: 0,
            lastError: '',
          });
        } catch (err) {
          const classified = classifyOysterunNativePushError(err, currentAdapter);
          // eslint-disable-next-line no-console
          console.warn('[oysterun-push] late token register failed', classified.code);
        }
      })) as unknown as { remove?: () => Promise<void> | void } | null;

      await PushNotifications.addListener('registrationError', () => {
        const currentAdapter = getOysterunNativePushAdapter();
        const label = currentAdapter?.transportLabel ?? 'push';
        const error = createTaggedPushError(
          'registration_error',
          `Native ${label} registration failed.`,
          'registrationError'
        );
        oysterunNativeRegistrationWaiter?.onError(error, 'registrationError');
        // B1: Never log raw native registrationError payload.
        // eslint-disable-next-line no-console
        console.warn(`[oysterun-push] ${label} registration error`, 'registration_error');
      });
      oysterunPushListenersBound = true;
    } catch (err) {
      oysterunPushListenersBound = false;
      if (registrationHandle && typeof registrationHandle.remove === 'function') {
        try {
          await registrationHandle.remove();
        } catch {
          /* ignore cleanup failure */
        }
      }
      throw err;
    }
  })().finally(() => {
    if (!oysterunPushListenersBound) {
      oysterunPushListenersBindPromise = null;
    }
  });

  await oysterunPushListenersBindPromise;
}

// B5: Co-settle PushNotifications.register() AND the registration/error/timeout waiter together
// with a single request-scoped cleanup so:
// - hanging register() settles cleanly at the 10s timeout with zero unhandled rejections;
// - registrationError arriving before register() resolves settles immediately with zero unhandled rejections;
// - registration arriving before register() rejects NEVER succeeds if register() rejects.
async function requestNativePushRegistration(
  adapter: OysterunNativePushAdapter,
  expectedInstallationId: string | null,
  capturedScope: CapturedPushScope
): Promise<{
  token: string;
  installationId: string | null;
  eventKind: OysterunNativePushRegisterEventKind;
}> {
  const label = adapter.transportLabel;
  await bindOysterunNativePushRegistrationListeners();
  if (!isCapturedScopeCurrent(adapter, capturedScope)) {
    throw createTaggedPushError(
      'oysterun_push_auth_epoch_changed',
      'Sign-in state changed during push check.'
    );
  }
  if (oysterunNativeRegistrationWaiter) {
    throw createTaggedPushError(
      'reconciliation_failed',
      `Native ${label} registration is already pending.`
    );
  }

  const requestId = Symbol('native-push-registration');
  return new Promise<{
    token: string;
    installationId: string | null;
    eventKind: OysterunNativePushRegisterEventKind;
  }>((resolve, reject) => {
    let settled = false;
    let registerResolved = false;
    let confirmedPayload: {
      token: string;
      installationId: string | null;
      eventKind: OysterunNativePushRegisterEventKind;
      tokenHashPrefix: string;
      topic: string;
      environment: string;
    } | null = null;

    const cleanup = () => {
      if (oysterunNativeRegistrationWaiter?.id === requestId) {
        window.clearTimeout(oysterunNativeRegistrationWaiter.timeoutId);
        oysterunNativeRegistrationWaiter = null;
      }
    };

    const finishReject = (error: Error, eventKind: OysterunNativePushRegisterEventKind) => {
      if (settled) return;
      settled = true;
      cleanup();
      const tagged = error as Error & { registerEvent?: OysterunNativePushRegisterEventKind };
      if (!tagged.registerEvent) {
        tagged.registerEvent = eventKind;
      }
      reject(tagged);
    };

    // B5: Single synchronous settlement point using the already-verified identity/hash from
    // submitAndVerifyNativePushToken — ZERO post-timeout async lookups, ZERO unsettled branches!
    const tryFinishResolve = () => {
      if (settled || !registerResolved || !confirmedPayload) return;
      if (!isCapturedScopeCurrent(adapter, capturedScope)) {
        finishReject(
          createTaggedPushError(
            'oysterun_push_auth_epoch_changed',
            'Sign-in state changed during push check.',
            confirmedPayload.eventKind
          ),
          confirmedPayload.eventKind
        );
        return;
      }
      settled = true;
      cleanup();
      const payload = confirmedPayload;
      const finalScope = readCurrentPushScope(adapter);
      rememberOysterunNativeProcessRegistrationSync(adapter, finalScope, {
        tokenHashPrefix: payload.tokenHashPrefix,
        topic: payload.topic,
        environment: payload.environment,
        installationId: payload.installationId,
      });
      markOysterunNativeRegistered(adapter, payload.token, finalScope, payload.installationId);
      oysterunNativePushEligible = true;
      updateReconciliationSnapshot({
        state: 'registered',
        outcome: 'registered',
        reason: 'registered_fresh',
        cloudStatus: 'registered',
        permissionState: 'granted',
        installationIdPresent: Boolean(payload.installationId),
        installationIdShortCode: null,
        stoppedAt: 'registered',
        registerCalled: true,
        registerEvent: 'registration',
        postConfirmed: true,
        cachedHit: false,
        cooldownRemainingMs: 0,
        retryAttempt: 0,
        previousAttemptError: '',
        lastError: '',
      });
      resolve({
        token: payload.token,
        installationId: payload.installationId,
        eventKind: payload.eventKind,
      });
    };

    const timeoutId = window.setTimeout(() => {
      finishReject(
        createTaggedPushError(
          'register_timeout',
          `Timed out waiting for the native ${label} registration token.`,
          'timeout'
        ),
        'timeout'
      );
    }, OYSTERUN_IOS_APNS_REGISTRATION_TIMEOUT_MS);

    oysterunNativeRegistrationWaiter = {
      id: requestId,
      scope: capturedScope,
      expectedInstallationId,
      onTokenConfirmed: (payload) => {
        confirmedPayload = payload;
        tryFinishResolve();
      },
      onError: (error, eventKind) => {
        finishReject(error, eventKind);
      },
      timeoutId,
    };

    const registerPromise = Promise.resolve().then(() => PushNotifications.register());
    registerPromise.then(
      () => {
        registerResolved = true;
        tryFinishResolve();
      },
      () => {
        finishReject(
          createTaggedPushError(
            'register_rejected',
            `Native ${label} registration could not start.`,
            'register_rejected'
          ),
          'register_rejected'
        );
      }
    );
  });
}

function buildReconciliationResult(
  partial: Partial<OysterunNativePushReconciliationResult> & {
    outcome: OysterunNativePushReconciliationOutcome;
    reason: string;
    stoppedAt: string;
  }
): OysterunNativePushReconciliationResult {
  const now = new Date().toISOString();
  const installationId =
    typeof partial.installationId === 'string' && partial.installationId.trim()
      ? partial.installationId.trim()
      : null;
  return {
    outcome: partial.outcome,
    reason: partial.reason,
    cloudStatus: partial.cloudStatus ?? 'unknown',
    permissionState: partial.permissionState ?? 'not_checked',
    installationId,
    installationIdPresent: partial.installationIdPresent ?? Boolean(installationId),
    // B1: Never synthesize short codes from installationId.slice(-4); short_code comes ONLY
    // from the matched authoritative Push Devices target row.
    installationIdShortCode: partial.installationIdShortCode ?? null,
    adapter: partial.adapter ?? null,
    hostId: partial.hostId ?? null,
    cloudStage: partial.cloudStage ?? null,
    registrationEpoch: partial.registrationEpoch ?? null,
    attempts: partial.attempts ?? 1,
    previousAttemptError: partial.previousAttemptError ?? '',
    lastError: partial.lastError ?? '',
    stoppedAt: partial.stoppedAt,
    joinedInFlight: partial.joinedInFlight ?? false,
    registerCalled: partial.registerCalled ?? false,
    registerEvent: partial.registerEvent ?? 'none',
    postConfirmed: partial.postConfirmed ?? false,
    cachedHit: partial.cachedHit ?? false,
    cooldownRemainingMs: partial.cooldownRemainingMs ?? 0,
    bridgeDiagnostics: partial.bridgeDiagnostics ?? readBridgeDiagnosticsSafe(),
    updatedAt: now,
  };
}

async function reconcileOysterunNativePushOnce({
  requestPermission,
  attemptNumber,
  previousAttemptError,
  capturedScope,
  pinnedInstallationRef,
}: {
  requestPermission: boolean;
  attemptNumber: number;
  previousAttemptError: string;
  capturedScope: CapturedPushScope;
  pinnedInstallationRef: { current: string | null };
}): Promise<OysterunNativePushReconciliationResult> {
  const adapter = getOysterunNativePushAdapter();
  const bridgeDiagnostics = readBridgeDiagnosticsSafe();
  if (!adapter) {
    const unavailable = buildReconciliationResult({
      outcome: 'unavailable',
      reason: 'native_adapter_unavailable',
      stoppedAt: 'no_adapter',
      attempts: attemptNumber,
      previousAttemptError,
      lastError: 'Native push runtime is unavailable.',
      bridgeDiagnostics,
    });
    if (isCapturedScopeCurrent(IOS_APNS_ADAPTER, capturedScope) || !capturedScope.authEpoch) {
      updateReconciliationSnapshot({
        state: 'blocked',
        outcome: 'unavailable',
        reason: unavailable.reason,
        cloudStatus: 'unknown',
        permissionState: 'not_checked',
        stoppedAt: unavailable.stoppedAt,
        previousAttemptError,
        lastError: unavailable.lastError,
        bridgeDiagnostics,
      });
    }
    return unavailable;
  }

  if (!isCapturedScopeCurrent(adapter, capturedScope)) {
    throw createTaggedPushError(
      'oysterun_push_auth_epoch_changed',
      'Sign-in state changed during push check.'
    );
  }
  await bindOysterunNativePushRegistrationListeners();
  if (!isCapturedScopeCurrent(adapter, capturedScope)) {
    throw createTaggedPushError(
      'oysterun_push_auth_epoch_changed',
      'Sign-in state changed during push check.'
    );
  }

  // P903-I4: Check eligibility FIRST without ever auto-pairing.
  // An ineligible phone (one-time QR, password-only, unpaired, or revoked) must NEVER
  // prompt OS permission, never pair, and never claim push registration.
  const cloudStatus = await readOysterunPushRegistrationStatus(
    toHostClientScopeExpectation(capturedScope)
  );
  if (!isCapturedScopeCurrent(adapter, capturedScope)) {
    throw createTaggedPushError(
      'oysterun_push_auth_epoch_changed',
      'Sign-in state changed during push check.'
    );
  }
  const activeScope = readCurrentPushScope(adapter);
  // B4 (scopeFlip3): Pin the Host/stage/epoch observed on the initial status check so
  // subsequent registerPushToken / readback calls abort BEFORE touching a different Host!
  const pinnedScope = lockCapturedPushScope(capturedScope, activeScope);
  const statusInstallationId =
    typeof cloudStatus.installation_id === 'string' && cloudStatus.installation_id.trim()
      ? cloudStatus.installation_id.trim()
      : null;
  // B3: Pin the FIRST confirmed installation_id across all retries of this reconciliation run;
  // if a retry observes a different (or missing) installation_id, abort immediately (non-retryable).
  if (pinnedInstallationRef.current) {
    if (!statusInstallationId || statusInstallationId !== pinnedInstallationRef.current) {
      throw Object.assign(
        createTaggedPushError(
          'installation_id_mismatch',
          `Could not verify a consistent push installation for this ${adapter.deviceLabel}.`
        ),
        { fatalNonRetryable: true }
      );
    }
  } else if (statusInstallationId) {
    pinnedInstallationRef.current = statusInstallationId;
  }
  const effectiveExpectedInstallationId = pinnedInstallationRef.current ?? statusInstallationId;
  const isIneligible =
    cloudStatus.status === 'pairing_required' ||
    cloudStatus.reason === 'host_pairing_revoked' ||
    cloudStatus.reason === 'host_not_paired';
  if (isIneligible) {
    const reason =
      cloudStatus.reason === 'host_pairing_revoked'
        ? 'host_pairing_revoked'
        : cloudStatus.reason === 'host_not_paired'
          ? 'host_not_paired'
          : 'pairing_required';
    const message =
      reason === 'host_pairing_revoked'
        ? 'This phone is no longer paired for push notifications on this Host.'
        : 'Push eligibility could not be verified for this Host.';
    oysterunNativePushEligible = false;
    clearOysterunNativeProcessRegistration(adapter);
    markOysterunNativeUnregistered(adapter);
    updateReconciliationSnapshot({
      state: 'blocked',
      outcome: 'blocked',
      reason,
      cloudStatus: 'pairing_required',
      permissionState: 'not_checked',
      installationIdPresent: Boolean(statusInstallationId),
      installationIdShortCode: null,
      stoppedAt: 'eligibility_check',
      previousAttemptError,
      registerCalled: false,
      registerEvent: 'none',
      postConfirmed: false,
      cachedHit: false,
      cooldownRemainingMs: 0,
      retryAttempt: attemptNumber,
      lastError: message,
      bridgeDiagnostics,
    });
    return buildReconciliationResult({
      outcome: 'blocked',
      reason,
      cloudStatus: 'pairing_required',
      permissionState: 'not_checked',
      installationId: statusInstallationId,
      adapter: adapter.platform,
      hostId: activeScope.hostId || null,
      cloudStage: activeScope.cloudStage || null,
      registrationEpoch: activeScope.registrationEpoch || null,
      attempts: attemptNumber,
      previousAttemptError,
      lastError: message,
      stoppedAt: 'eligibility_check',
      bridgeDiagnostics,
    });
  }

  oysterunNativePushEligible = true;
  if (!isCapturedScopeCurrent(adapter, capturedScope)) {
    throw createTaggedPushError(
      'oysterun_push_auth_epoch_changed',
      'Sign-in state changed during push check.'
    );
  }
  let permission = await PushNotifications.checkPermissions();
  if (!isCapturedScopeCurrent(adapter, capturedScope)) {
    throw createTaggedPushError(
      'oysterun_push_auth_epoch_changed',
      'Sign-in state changed during push check.'
    );
  }
  if (permission.receive === 'prompt' && requestPermission) {
    permission = await PushNotifications.requestPermissions();
    if (!isCapturedScopeCurrent(adapter, capturedScope)) {
      throw createTaggedPushError(
        'oysterun_push_auth_epoch_changed',
        'Sign-in state changed during push check.'
      );
    }
  }
  const normalizedPermission: OysterunNativePushPermissionSnapshot =
    permission.receive === 'granted'
      ? 'granted'
      : permission.receive === 'denied'
        ? 'denied'
        : 'prompt';
  if (normalizedPermission !== 'granted') {
    const cachedToken = cachedOysterunNativeToken(adapter);
    if (normalizedPermission === 'denied') {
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
            },
        toHostClientScopeExpectation(pinnedScope)
      );
      if (!isCapturedScopeCurrent(adapter, pinnedScope)) {
        throw createTaggedPushError(
          'oysterun_push_auth_epoch_changed',
          'Sign-in state changed during push check.'
        );
      }
    }
    const reason =
      normalizedPermission === 'prompt' ? 'permission_prompt' : 'permission_denied';
    const message =
      normalizedPermission === 'prompt'
        ? 'Notification permission has not been granted.'
        : `Notification permission is denied in ${adapter.settingsLabel}.`;
    clearOysterunNativeProcessRegistration(adapter);
    markOysterunNativeUnregistered(adapter);
    updateReconciliationSnapshot({
      state: 'blocked',
      outcome: 'blocked',
      reason,
      cloudStatus: 'permission_denied',
      permissionState: normalizedPermission,
      installationIdPresent: Boolean(statusInstallationId),
      installationIdShortCode: null,
      stoppedAt: 'permission_check',
      previousAttemptError,
      registerCalled: false,
      registerEvent: 'none',
      postConfirmed: false,
      cachedHit: false,
      cooldownRemainingMs: 0,
      retryAttempt: attemptNumber,
      lastError: message,
      bridgeDiagnostics,
    });
    return buildReconciliationResult({
      outcome: 'blocked',
      reason,
      cloudStatus: 'permission_denied',
      permissionState: normalizedPermission,
      installationId: statusInstallationId,
      adapter: adapter.platform,
      hostId: activeScope.hostId || null,
      cloudStage: activeScope.cloudStage || null,
      registrationEpoch: activeScope.registrationEpoch || null,
      attempts: attemptNumber,
      previousAttemptError,
      lastError: message,
      stoppedAt: 'permission_check',
      bridgeDiagnostics,
    });
  }

  updateReconciliationSnapshot({
    cloudStatus: cloudStatus.status,
    permissionState: 'granted',
    installationIdPresent: Boolean(statusInstallationId),
    installationIdShortCode: null,
    lastError: '',
    bridgeDiagnostics,
  });

  const cachedToken = cachedOysterunNativeToken(adapter, effectiveExpectedInstallationId);
  const cachedPrefix = cachedToken
    ? await tokenHashPrefixForTransport(cachedToken, adapter.transport)
    : '';
  const identity = await withBoundedPushStepTimeout(
    resolveNativePushIdentitySafe(adapter.transport),
    OYSTERUN_IOS_APNS_REGISTRATION_TIMEOUT_MS,
    () =>
      createTaggedPushError(
        'register_timeout',
        `Timed out waiting for the native ${adapter.transportLabel} registration token.`,
        'timeout'
      )
  );
  if (!isCapturedScopeCurrent(adapter, capturedScope)) {
    throw createTaggedPushError(
      'oysterun_push_auth_epoch_changed',
      'Sign-in state changed during push check.'
    );
  }
  const cloudMatchesCachedToken =
    cloudStatus.status === 'registered' &&
    Boolean(cachedPrefix) &&
    cachedPrefix === cloudStatus.token_hash_prefix &&
    Boolean(identity.topic) &&
    identity.topic === cloudStatus.topic &&
    Boolean(identity.environment) &&
    identity.environment === cloudStatus.environment &&
    (!bridgeDiagnostics?.isolatedPushReady || Boolean(effectiveExpectedInstallationId));
  if (
    cloudMatchesCachedToken &&
    (await hasOysterunNativeProcessRegistration(
      adapter,
      cachedToken as string,
      cloudStatus,
      activeScope,
      effectiveExpectedInstallationId,
      identity
    ))
  ) {
    if (!isCapturedScopeCurrent(adapter, capturedScope)) {
      throw createTaggedPushError(
        'oysterun_push_auth_epoch_changed',
        'Sign-in state changed during push check.'
      );
    }
    markOysterunNativeRegistered(
      adapter,
      cachedToken as string,
      activeScope,
      effectiveExpectedInstallationId
    );
    updateReconciliationSnapshot({
      state: 'registered',
      outcome: 'registered',
      reason: 'cached_match',
      cloudStatus: 'registered',
      permissionState: 'granted',
      installationIdPresent: Boolean(effectiveExpectedInstallationId),
      installationIdShortCode: null,
      stoppedAt: 'cache_hit',
      previousAttemptError: '',
      registerCalled: false,
      registerEvent: 'none',
      postConfirmed: true,
      cachedHit: true,
      cooldownRemainingMs: 0,
      retryAttempt: 0,
      lastError: '',
      bridgeDiagnostics,
    });
    return buildReconciliationResult({
      outcome: 'registered',
      reason: 'cached_match',
      cloudStatus: 'registered',
      permissionState: 'granted',
      installationId: effectiveExpectedInstallationId,
      adapter: adapter.platform,
      hostId: activeScope.hostId || null,
      cloudStage: activeScope.cloudStage || null,
      registrationEpoch: activeScope.registrationEpoch || null,
      attempts: attemptNumber,
      previousAttemptError: '',
      stoppedAt: 'cache_hit',
      postConfirmed: true,
      cachedHit: true,
      bridgeDiagnostics,
    });
  }

  const cooldownRemainingMs = getInvalidTupleCooldownRemainingMs(adapter, cloudStatus);
  if (cloudStatus.status === 'invalid' && cooldownRemainingMs > 0) {
    const message = `${adapter.transportLabel} registration is temporarily paused after an invalid token.`;
    clearOysterunNativeProcessRegistration(adapter);
    markOysterunNativeUnregistered(adapter);
    updateReconciliationSnapshot({
      state: 'blocked',
      outcome: 'blocked',
      reason: 'invalid_token_throttled',
      cloudStatus: 'invalid',
      permissionState: 'granted',
      installationIdPresent: Boolean(statusInstallationId),
      installationIdShortCode: null,
      stoppedAt: 'invalid_cooldown',
      previousAttemptError,
      registerCalled: false,
      registerEvent: 'none',
      postConfirmed: false,
      cachedHit: false,
      cooldownRemainingMs,
      retryAttempt: attemptNumber,
      lastError: message,
      bridgeDiagnostics,
    });
    return buildReconciliationResult({
      outcome: 'blocked',
      reason: 'invalid_token_throttled',
      cloudStatus: 'invalid',
      permissionState: 'granted',
      installationId: statusInstallationId,
      adapter: adapter.platform,
      hostId: activeScope.hostId || null,
      cloudStage: activeScope.cloudStage || null,
      registrationEpoch: activeScope.registrationEpoch || null,
      attempts: attemptNumber,
      previousAttemptError,
      lastError: message,
      stoppedAt: 'invalid_cooldown',
      cooldownRemainingMs,
      bridgeDiagnostics,
    });
  }
  rememberInvalidTupleRetry(adapter, cloudStatus);
  clearOysterunNativeProcessRegistration(adapter);
  markOysterunNativeUnregistered(adapter);
  const regResult = await requestNativePushRegistration(
    adapter,
    effectiveExpectedInstallationId,
    pinnedScope
  );
  if (!isCapturedScopeCurrent(adapter, pinnedScope)) {
    throw createTaggedPushError(
      'oysterun_push_auth_epoch_changed',
      'Sign-in state changed during push check.'
    );
  }
  const finalScope = readCurrentPushScope(adapter);
  const finalInstallationId = regResult.installationId ?? effectiveExpectedInstallationId;
  if (
    pinnedInstallationRef.current &&
    finalInstallationId !== pinnedInstallationRef.current
  ) {
    throw Object.assign(
      createTaggedPushError(
        'installation_id_mismatch',
        `Could not verify a consistent push installation for this ${adapter.deviceLabel}.`
      ),
      { fatalNonRetryable: true }
    );
  }
  return buildReconciliationResult({
    outcome: 'registered',
    reason: 'registered_fresh',
    cloudStatus: 'registered',
    permissionState: 'granted',
    installationId: finalInstallationId,
    adapter: adapter.platform,
    hostId: finalScope.hostId || null,
    cloudStage: finalScope.cloudStage || null,
    registrationEpoch: finalScope.registrationEpoch || null,
    attempts: attemptNumber,
    previousAttemptError: '',
    stoppedAt: 'registered',
    registerCalled: true,
    registerEvent: regResult.eventKind,
    postConfirmed: true,
    cachedHit: false,
    bridgeDiagnostics,
  });
}

export async function reconcileOysterunNativePushWithResult({
  requestPermission = false,
  expectedAuthEpoch,
  _entrySnapshot,
}: {
  requestPermission?: boolean;
  explicitUserAction?: boolean;
  expectedAuthEpoch?: number;
  _entrySnapshot?: EntryPushScopeSnapshot;
} = {}): Promise<OysterunNativePushReconciliationResult> {
  // B4.2 (epochEntry4 / wrapper4): Capture ALL known entry scope fields (signedOut, authEpoch,
  // hostId, verified cloudStage, registrationEpoch) SYNCHRONOUSLY BEFORE the very first await!
  const entryScope = _entrySnapshot
    ? _entrySnapshot
    : captureEntryPushScopeSnapshot(
        typeof expectedAuthEpoch === 'number' ? { authEpoch: expectedAuthEpoch } : undefined
      );
  if (!isEntryPushScopeCurrent(entryScope)) {
    return buildReconciliationResult({
      outcome: 'unavailable',
      reason: 'stale_auth_epoch',
      stoppedAt: 'stale_scope_aborted',
      hostId: entryScope.hostId || null,
      cloudStage: entryScope.cloudStage || null,
      registrationEpoch: entryScope.registrationEpoch || null,
      attempts: 0,
      lastError: 'Sign-in state changed during push check.',
    });
  }
  await ensureAndroidPushCapabilitiesChecked();
  if (!isEntryPushScopeCurrent(entryScope)) {
    return buildReconciliationResult({
      outcome: 'unavailable',
      reason: 'stale_auth_epoch',
      stoppedAt: 'stale_scope_aborted',
      hostId: entryScope.hostId || null,
      cloudStage: entryScope.cloudStage || null,
      registrationEpoch: entryScope.registrationEpoch || null,
      attempts: 0,
      lastError: 'Sign-in state changed during push check.',
    });
  }
  const adapter = getOysterunNativePushAdapter();
  if (!adapter) {
    const unavailable = buildReconciliationResult({
      outcome: 'unavailable',
      reason: 'native_adapter_unavailable',
      stoppedAt: 'no_adapter',
      attempts: 0,
      lastError: 'Native push runtime is unavailable.',
    });
    lastReconciliationResult = unavailable;
    return unavailable;
  }

  const initialScope: CapturedPushScope = {
    transport: adapter.transport,
    hostId: entryScope.hostId,
    cloudStage: entryScope.cloudStage,
    registrationEpoch: entryScope.registrationEpoch,
    authEpoch: entryScope.authEpoch,
    scopeKey: `${adapter.transport}|${entryScope.hostId}|${entryScope.cloudStage}|${entryScope.registrationEpoch}|${entryScope.authEpoch}`,
  };
  if (!isCapturedScopeCurrent(adapter, initialScope)) {
    return buildReconciliationResult({
      outcome: 'unavailable',
      reason: 'stale_auth_epoch',
      stoppedAt: 'stale_scope_aborted',
      adapter: adapter.platform,
      hostId: initialScope.hostId || null,
      cloudStage: initialScope.cloudStage || null,
      registrationEpoch: initialScope.registrationEpoch || null,
      attempts: 0,
      lastError: 'Sign-in state changed during push check.',
    });
  }

  if (oysterunPushReconciliationInFlight?.scopeKey === initialScope.scopeKey) {
    const joined = oysterunPushReconciliationInFlight;
    const joinedResult = await joined.promise;
    if (!isCapturedScopeCurrent(adapter, initialScope)) {
      return buildReconciliationResult({
        outcome: 'unavailable',
        reason: 'stale_auth_epoch',
        stoppedAt: 'stale_scope_aborted',
        adapter: adapter.platform,
        attempts: joinedResult.attempts,
        joinedInFlight: true,
        lastError: 'Sign-in state changed during push check.',
      });
    }
    // P6: If an explicit Enable click (requestPermission=true) joined a passive
    // reconciliation (requestPermission=false) that stopped at permission_prompt,
    // run ONE fresh reconciliation with requestPermission=true (re-checking eligibility first).
    if (
      requestPermission &&
      !joined.requestPermission &&
      joinedResult.outcome === 'blocked' &&
      joinedResult.reason === 'permission_prompt'
    ) {
      return reconcileOysterunNativePushWithResult({
        requestPermission: true,
        explicitUserAction: true,
        expectedAuthEpoch: entryScope.authEpoch,
        _entrySnapshot: entryScope,
      });
    }
    return {
      ...joinedResult,
      joinedInFlight: true,
    };
  }

  const runPromise = (async (): Promise<OysterunNativePushReconciliationResult> => {
    let lastClassified: { code: string; message: string } | null = null;
    let previousAttemptErrorCode = '';
    let lastRegisterEvent: OysterunNativePushRegisterEventKind = 'none';
    const pinnedInstallationRef: { current: string | null } = { current: null };
    let attemptsCompleted = 0;
    for (
      let attempt = 0;
      attempt < OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS.length;
      attempt += 1
    ) {
      if (!isCapturedScopeCurrent(adapter, initialScope)) {
        // B4: Stale scope/login — abort immediately WITHOUT mutating global state!
        return buildReconciliationResult({
          outcome: 'unavailable',
          reason: 'stale_auth_epoch',
          stoppedAt: 'stale_scope_aborted',
          adapter: adapter.platform,
          hostId: initialScope.hostId || null,
          cloudStage: initialScope.cloudStage || null,
          registrationEpoch: initialScope.registrationEpoch || null,
          attempts: attempt,
          lastError: 'Sign-in state changed during push check.',
        });
      }
      const delay = OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS[attempt] ?? 0;
      if (delay > 0) {
        updateReconciliationSnapshot({
          state: 'retrying',
          retryAttempt: attempt + 1,
          previousAttemptError: previousAttemptErrorCode,
        });
        // Retries must remain serialized so one foreground event cannot create
        // concurrent Cloud registration attempts.
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, delay);
        });
        if (!isCapturedScopeCurrent(adapter, initialScope)) {
          return buildReconciliationResult({
            outcome: 'unavailable',
            reason: 'stale_auth_epoch',
            stoppedAt: 'stale_scope_aborted',
            adapter: adapter.platform,
            hostId: initialScope.hostId || null,
            cloudStage: initialScope.cloudStage || null,
            registrationEpoch: initialScope.registrationEpoch || null,
            attempts: attempt,
            lastError: 'Sign-in state changed during push check.',
          });
        }
      } else {
        updateReconciliationSnapshot({
          state: 'checking',
          retryAttempt: 1,
          previousAttemptError: '',
          lastError: '',
        });
      }
      attemptsCompleted = attempt + 1;
      try {
        // eslint-disable-next-line no-await-in-loop
        const result = await reconcileOysterunNativePushOnce({
          requestPermission,
          attemptNumber: attempt + 1,
          previousAttemptError: previousAttemptErrorCode,
          capturedScope: initialScope,
          pinnedInstallationRef,
        });
        if (!isCapturedScopeCurrent(adapter, initialScope)) {
          return buildReconciliationResult({
            outcome: 'unavailable',
            reason: 'stale_auth_epoch',
            stoppedAt: 'stale_scope_aborted',
            adapter: adapter.platform,
            hostId: initialScope.hostId || null,
            cloudStage: initialScope.cloudStage || null,
            registrationEpoch: initialScope.registrationEpoch || null,
            attempts: attempt + 1,
            lastError: 'Sign-in state changed during push check.',
          });
        }
        lastReconciliationResult = result;
        return result;
      } catch (err) {
        if (isStaleAuthEpochError(err) || !isCapturedScopeCurrent(adapter, initialScope)) {
          // B4: NEVER retry or overwrite global snapshot/storage when scope/auth epoch changed!
          return buildReconciliationResult({
            outcome: 'unavailable',
            reason: 'stale_auth_epoch',
            stoppedAt: 'stale_scope_aborted',
            adapter: adapter.platform,
            hostId: initialScope.hostId || null,
            cloudStage: initialScope.cloudStage || null,
            registrationEpoch: initialScope.registrationEpoch || null,
            attempts: attempt + 1,
            lastError: 'Sign-in state changed during push check.',
          });
        }
        // B1: Store ONLY allowlisted safe error code (never raw err.message!).
        lastClassified = classifyOysterunNativePushError(err, adapter);
        previousAttemptErrorCode = lastClassified.code;
        const taggedEvent = (err as { registerEvent?: OysterunNativePushRegisterEventKind })
          ?.registerEvent;
        if (taggedEvent) {
          lastRegisterEvent = taggedEvent;
        }
        if (isNonRetryablePushError(err)) {
          // B3: Identity drift between reads/retries must terminate immediately without retrying!
          break;
        }
      }
    }
    if (!isCapturedScopeCurrent(adapter, initialScope)) {
      return buildReconciliationResult({
        outcome: 'unavailable',
        reason: 'stale_auth_epoch',
        stoppedAt: 'stale_scope_aborted',
        adapter: adapter.platform,
        attempts: attemptsCompleted || OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS.length,
        lastError: 'Sign-in state changed during push check.',
      });
    }
    markOysterunNativeUnregistered(adapter);
    const failedReason =
      lastClassified?.code ||
      (lastRegisterEvent !== 'none' ? lastRegisterEvent : 'reconciliation_failed');
    const failedMessage =
      lastClassified?.message || `Could not refresh ${adapter.deviceLabel} notification status.`;
    const failed = buildReconciliationResult({
      outcome: 'failed',
      reason: failedReason,
      cloudStatus: reconciliationSnapshot.cloudStatus,
      permissionState: reconciliationSnapshot.permissionState,
      adapter: adapter.platform,
      hostId: initialScope.hostId || null,
      cloudStage: initialScope.cloudStage || null,
      registrationEpoch: initialScope.registrationEpoch || null,
      attempts: attemptsCompleted || OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS.length,
      previousAttemptError: previousAttemptErrorCode,
      lastError: failedMessage,
      stoppedAt: failedReason === 'installation_id_mismatch' ? 'identity_mismatch' : 'retry_exhausted',
      registerCalled: lastRegisterEvent !== 'none',
      registerEvent: lastRegisterEvent,
      postConfirmed: false,
    });
    updateReconciliationSnapshot({
      state: 'failed',
      outcome: 'failed',
      reason: failed.reason,
      stoppedAt: failed.stoppedAt,
      previousAttemptError: previousAttemptErrorCode,
      registerCalled: failed.registerCalled,
      registerEvent: failed.registerEvent,
      postConfirmed: false,
      retryAttempt: attemptsCompleted || OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS.length,
      lastError: failedMessage,
      bridgeDiagnostics: failed.bridgeDiagnostics,
    });
    lastReconciliationResult = failed;
    return failed;
  })().finally(() => {
    if (oysterunPushReconciliationInFlight?.promise === runPromise) {
      oysterunPushReconciliationInFlight = null;
    }
  });

  oysterunPushReconciliationInFlight = {
    scopeKey: initialScope.scopeKey,
    requestPermission,
    promise: runPromise,
  };
  return runPromise;
}

export async function reconcileOysterunNativePushRegistration({
  requestPermission = false,
  explicitUserAction = false,
  expectedAuthEpoch,
  _entrySnapshot,
}: {
  requestPermission?: boolean;
  explicitUserAction?: boolean;
  expectedAuthEpoch?: number;
  _entrySnapshot?: EntryPushScopeSnapshot;
} = {}): Promise<void> {
  const entryScope = _entrySnapshot
    ? _entrySnapshot
    : captureEntryPushScopeSnapshot(
        typeof expectedAuthEpoch === 'number' ? { authEpoch: expectedAuthEpoch } : undefined
      );
  const result = await reconcileOysterunNativePushWithResult({
    requestPermission,
    explicitUserAction,
    expectedAuthEpoch: entryScope.authEpoch,
    _entrySnapshot: entryScope,
  });
  if (result.outcome === 'failed') {
    throw new Error(result.lastError || 'Native push reconciliation failed.');
  }
}

export async function reconcileOysterunIOSPushRegistration(
  options: {
    requestPermission?: boolean;
    explicitUserAction?: boolean;
    expectedAuthEpoch?: number;
  } = {}
): Promise<void> {
  return reconcileOysterunNativePushRegistration(options);
}

/**
 * P903-I4: SessionSurfaceStatus "Enable" button ONLY requests OS notification permission
 * and refreshes the token for an ALREADY-ELIGIBLE installation; it NEVER triggers pairing.
 */
export async function requestOysterunNativePushRegistrationFromUser(): Promise<boolean> {
  // B4.2 (wrapper4): Capture ALL known entry scope fields synchronously BEFORE first await!
  const entryScope = captureEntryPushScopeSnapshot();
  if (!isEntryPushScopeCurrent(entryScope)) return false;
  await reconcileOysterunNativePushRegistration({
    requestPermission: true,
    expectedAuthEpoch: entryScope.authEpoch,
    _entrySnapshot: entryScope,
  });
  if (!isEntryPushScopeCurrent(entryScope)) {
    return false;
  }
  return isOysterunNativePushRegistered();
}

export async function requestOysterunIOSRemotePushRegistrationFromUser(): Promise<boolean> {
  return requestOysterunNativePushRegistrationFromUser();
}

async function verifyLocalNativeDeviceRegisteredInCloud(
  adapter: OysterunNativePushAdapter,
  capturedScope: CapturedPushScope,
  expectedInstallationId: string | null,
  isIsolatedNativeApp: boolean
): Promise<{
  token: string;
  installationId: string | null;
} | null> {
  if (!isCapturedScopeCurrent(adapter, capturedScope)) return null;
  const cachedToken = cachedOysterunNativeToken(adapter, expectedInstallationId);
  if (!cachedToken) return null;
  try {
    // B3 / B4 / B5 (selfTest3, N16-18, selfBound3 N26): Strictly bound verification by 10s,
    // verify captured Host/stage/epoch/authEpoch AND installation_id, so self-test NEVER hangs
    // UI, NEVER writes E1 into E2, and NEVER clears installationId to null!
    const [cloudStatus, cachedPrefix, identity] = await withBoundedPushStepTimeout(
      Promise.all([
        readOysterunPushRegistrationStatus({
          allowInitialPair: false,
          ...toHostClientScopeExpectation(capturedScope),
        }),
        tokenHashPrefixForTransport(cachedToken, adapter.transport),
        resolveNativePushIdentitySafe(adapter.transport),
      ]),
      OYSTERUN_IOS_APNS_REGISTRATION_TIMEOUT_MS,
      () =>
        createTaggedPushError(
          'register_timeout',
          `Timed out verifying ${adapter.deviceLabel} push status.`
        )
    );
    if (!isCapturedScopeCurrent(adapter, capturedScope)) return null;
    const statusInstallId =
      typeof cloudStatus.installation_id === 'string' && cloudStatus.installation_id.trim()
        ? cloudStatus.installation_id.trim()
        : null;
    if (isIsolatedNativeApp && !statusInstallId) return null;
    if (expectedInstallationId && statusInstallId !== expectedInstallationId) {
      return null;
    }
    const matched =
      cloudStatus.status === 'registered' &&
      Boolean(cachedPrefix) &&
      cachedPrefix === cloudStatus.token_hash_prefix &&
      Boolean(identity.topic) &&
      identity.topic === cloudStatus.topic &&
      Boolean(identity.environment) &&
      identity.environment === cloudStatus.environment;
    if (!matched) return null;
    return {
      token: cachedToken,
      installationId: statusInstallId ?? expectedInstallationId,
    };
  } catch {
    return null;
  }
}

export async function sendOysterunNativePushTestNotification(): Promise<OysterunPushTestResponse> {
  const adapter = getOysterunNativePushAdapter();
  const deviceLabel = adapter?.deviceLabel ?? 'iPhone';
  const settingsLabel = adapter?.settingsLabel ?? 'iOS Settings';
  const initialScope = adapter ? readCurrentPushScope(adapter) : null;
  const bridgeDiag = readBridgeDiagnosticsSafe();
  const isIsolatedNativeApp = Boolean(
    bridgeDiag &&
      (bridgeDiag.isolatedPushReady ||
        bridgeDiag.pluginObjectPresent ||
        bridgeDiag.isPluginAvailable)
  );
  // P903-I3/I4 + Wave 1 (P22 / B2 / B4.1): Resolve this phone's own installation_id AND eligibility
  // strictly read-only with pinned scope expectation BEFORE any native plugin call so a mismatched
  // Host/stage/epoch response aborts immediately without polluting active verified identity!
  let pinnedScope = initialScope;
  let resolvedId: string | null = null;
  let resolveFailed = false;
  const hasResolveFn = typeof OysterunHostClient.resolveOysterunCurrentInstallationId === 'function';
  if (hasResolveFn) {
    try {
      const raw = await OysterunHostClient.resolveOysterunCurrentInstallationId({
        allowEnsure: false,
        ...(pinnedScope ? toHostClientScopeExpectation(pinnedScope) : {}),
      });
      resolvedId = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
    } catch (err) {
      if (isStaleAuthEpochError(err)) {
        throw createTaggedPushError(
          'oysterun_push_auth_epoch_changed',
          'Sign-in state changed during push check.'
        );
      }
      resolveFailed = true;
      resolvedId = null;
    }
  }
  if (adapter && pinnedScope) {
    if (!isCapturedScopeCurrent(adapter, pinnedScope)) {
      throw createTaggedPushError(
        'oysterun_push_auth_epoch_changed',
        'Sign-in state changed during push check.'
      );
    }
    pinnedScope = lockCapturedPushScope(pinnedScope, readCurrentPushScope(adapter));
  }
  let statusId: string | null = null;
  let statusResult: OysterunPushRegistrationStatus | null = null;
  let statusFailed = false;
  const hasStatusFn = typeof OysterunHostClient.readOysterunPushRegistrationStatus === 'function';
  if (hasStatusFn) {
    try {
      statusResult = await OysterunHostClient.readOysterunPushRegistrationStatus({
        allowInitialPair: false,
        ...(pinnedScope ? toHostClientScopeExpectation(pinnedScope) : {}),
      });
      if (typeof statusResult?.installation_id === 'string' && statusResult.installation_id.trim()) {
        statusId = statusResult.installation_id.trim();
      }
    } catch (err) {
      if (isStaleAuthEpochError(err)) {
        throw createTaggedPushError(
          'oysterun_push_auth_epoch_changed',
          'Sign-in state changed during push check.'
        );
      }
      statusFailed = true;
      statusResult = null;
    }
  }
  if (adapter && pinnedScope && !isCapturedScopeCurrent(adapter, pinnedScope)) {
    throw createTaggedPushError(
      'oysterun_push_auth_epoch_changed',
      'Sign-in state changed during push check.'
    );
  }
  if (adapter && pinnedScope) {
    pinnedScope = lockCapturedPushScope(pinnedScope, readCurrentPushScope(adapter));
  }
  // B2: Refuse to POST when pairing is revoked/not-paired, status lookup failed, or IDs are missing/inconsistent.
  if (statusResult) {
    const rawStatus = typeof statusResult.status === 'string' ? statusResult.status.trim() : '';
    const rawReason = typeof statusResult.reason === 'string' ? statusResult.reason.trim() : '';
    if (rawReason === 'host_pairing_revoked') {
      throw createTaggedPushError(
        'host_pairing_revoked',
        `This ${deviceLabel} is no longer paired for push notifications on this Host.`
      );
    }
    if (rawStatus === 'pairing_required' || rawReason === 'host_not_paired') {
      throw createTaggedPushError(
        'host_not_paired',
        'Push eligibility could not be verified for this Host.'
      );
    }
  }
  if (resolvedId && statusId && resolvedId !== statusId) {
    throw createTaggedPushError(
      'installation_id_mismatch',
      `Could not verify a consistent push installation for this ${deviceLabel}. Tap Re-check to check its status.`
    );
  }
  if (isIsolatedNativeApp) {
    if (
      resolveFailed ||
      statusFailed ||
      !resolvedId ||
      !statusId ||
      resolvedId !== statusId
    ) {
      throw createTaggedPushError(
        'installation_unverified',
        `Could not verify this ${deviceLabel}'s push installation for this Host. Tap Re-check to check its status.`
      );
    }
  } else if (statusFailed && !resolvedId) {
    throw createTaggedPushError(
      'installation_unverified',
      `Could not verify this ${deviceLabel}'s push installation for this Host. Tap Re-check to check its status.`
    );
  }
  const installationId = isIsolatedNativeApp ? resolvedId : resolvedId || statusId;

  let result: OysterunPushTestResponse;
  try {
    result = await sendOysterunPushTestNotification(
      installationId ? { installationId } : undefined
    );
  } catch (err) {
    // B1: Preserve HTTP 409 / 429 status, allowlisted code, and numeric Retry-After ONLY —
    // NEVER forward raw server error/detail/message strings into UI notices or errors!
    const httpErr = err as {
      status?: number;
      code?: string;
      data?: { code?: string };
      retryAfterSeconds?: unknown;
    };
    const rawCode =
      (typeof httpErr?.code === 'string' && httpErr.code.trim()) ||
      (typeof httpErr?.data?.code === 'string' && httpErr.data.code.trim()) ||
      '';
    if (httpErr?.status === 409 || rawCode === 'test_device_push_disabled') {
      const safeCode =
        rawCode === 'test_device_push_disabled'
          ? 'test_device_push_disabled'
          : 'test_push_conflict';
      const safeMessage =
        safeCode === 'test_device_push_disabled'
          ? `Notifications are turned off for this ${deviceLabel} on this Host. Turn them on in Push Devices before sending a test.`
          : `Could not send a test notification for this ${deviceLabel} right now. Tap Re-check and try again.`;
      throw Object.assign(createTaggedPushError(safeCode, safeMessage), {
        status: httpErr?.status ?? 409,
        safeUserMessage: true,
      });
    }
    if (httpErr?.status === 429) {
      const rawRetry = httpErr?.retryAfterSeconds;
      const retryAfterSeconds =
        typeof rawRetry === 'number' && Number.isFinite(rawRetry) && rawRetry > 0
          ? Math.ceil(rawRetry)
          : undefined;
      const safeMessage =
        typeof retryAfterSeconds === 'number'
          ? `Too many test notifications right now. Wait ${retryAfterSeconds} seconds and try again.`
          : 'Too many test notifications right now. Wait a moment and try again.';
      throw Object.assign(createTaggedPushError('rate_limited', safeMessage), {
        status: 429,
        safeUserMessage: true,
        ...(typeof retryAfterSeconds === 'number' ? { retryAfterSeconds } : {}),
      });
    }
    throw Object.assign(
      createTaggedPushError(
        'test_push_failed',
        `Couldn't send a test notification to your ${deviceLabel}.`
      ),
      { safeUserMessage: true }
    );
  }

  const cloudResult = Array.isArray(result.results)
    ? result.results.find((entry) => entry?.delivery === 'cloud') ?? result.results[0]
    : undefined;
  const rawSelectedCount = cloudResult?.selected_token_count;
  // Wave 1 (P23–P24 / B8): Strictly require non-negative safe integer (reject 0.5, -1, NaN, null, undefined, strings, booleans).
  if (
    typeof rawSelectedCount !== 'number' ||
    !Number.isSafeInteger(rawSelectedCount) ||
    rawSelectedCount < 0
  ) {
    throw Object.assign(
      createTaggedPushError(
        'test_push_unconfirmed',
        `Could not confirm whether a push token was selected for this ${deviceLabel}. Tap Re-check to verify registration status.`
      ),
      { safeUserMessage: true }
    );
  }
  if (rawSelectedCount === 0) {
    // Only tell the user to enable OS notifications when OS permission is actually denied/prompt.
    let livePermission: 'granted' | 'denied' | 'prompt' | 'unknown' = 'unknown';
    try {
      const perm = await PushNotifications.checkPermissions();
      if (perm?.receive === 'granted' || perm?.receive === 'denied' || perm?.receive === 'prompt') {
        livePermission = perm.receive;
      }
    } catch {
      livePermission = 'unknown';
    }
    if (livePermission === 'denied') {
      throw Object.assign(
        createTaggedPushError(
          'test_push_zero_selected_permission_denied',
          `No eligible push token was selected for this ${deviceLabel}. Allow notifications for Oysterun in ${settingsLabel}, then tap Re-check.`
        ),
        { safeUserMessage: true }
      );
    }
    if (livePermission === 'prompt') {
      throw Object.assign(
        createTaggedPushError(
          'test_push_zero_selected_permission_prompt',
          `No eligible push token was selected for this ${deviceLabel}. Enable notifications on this ${deviceLabel}, then tap Re-check.`
        ),
        { safeUserMessage: true }
      );
    }
    const snap = getOysterunPushReconciliationSnapshot();
    if (snap.reason === 'host_pairing_revoked') {
      throw Object.assign(
        createTaggedPushError(
          'test_push_zero_selected_revoked',
          `No eligible push token was selected for this ${deviceLabel}. This ${deviceLabel} is no longer paired for push notifications on this Host.`
        ),
        { safeUserMessage: true }
      );
    }
    if (snap.reason === 'host_not_paired' || snap.reason === 'pairing_required') {
      throw Object.assign(
        createTaggedPushError(
          'test_push_zero_selected_not_paired',
          `No eligible push token was selected for this ${deviceLabel}. Push eligibility could not be verified for this Host—tap Re-check to check its status.`
        ),
        { safeUserMessage: true }
      );
    }
    if (snap.reason === 'invalid_token_throttled') {
      throw Object.assign(
        createTaggedPushError(
          'test_push_zero_selected_throttled',
          `No eligible push token was selected for this ${deviceLabel}. ${adapter?.transportLabel ?? 'Push'} registration is temporarily paused after an invalid token.`
        ),
        { safeUserMessage: true }
      );
    }
    throw Object.assign(
      createTaggedPushError(
        'test_push_zero_selected_incomplete',
        `No eligible push token was selected for this ${deviceLabel}. This ${deviceLabel} is paired, but push registration hasn't completed. Tap Re-check to try again.`
      ),
      { safeUserMessage: true }
    );
  }
  // P870 + B3/B4/B5 (selfTest3, selfBound3): selected_token_count > 0 may belong to another
  // phone paired to this Host. Only refresh local registration when THIS exact device's
  // token/topic/env/installation_id AND captured scope are verified within the bounded timeout.
  if (adapter && pinnedScope && isCapturedScopeCurrent(adapter, pinnedScope)) {
    const verified = await verifyLocalNativeDeviceRegisteredInCloud(
      adapter,
      pinnedScope,
      installationId,
      isIsolatedNativeApp
    );
    if (verified && isCapturedScopeCurrent(adapter, pinnedScope)) {
      markOysterunNativeRegistered(
        adapter,
        verified.token,
        pinnedScope,
        verified.installationId
      );
      updateReconciliationSnapshot({
        state: 'registered',
        outcome: 'registered',
        cloudStatus: 'registered',
        retryAttempt: 0,
        lastError: '',
      });
    }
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
        const classified = classifyOysterunNativePushError(err, getOysterunNativePushAdapter());
        // eslint-disable-next-line no-console
        console.warn('[oysterun-push] foreground reconciliation failed', classified.code);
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
  // J01b: Warm cache may fast-reject an obvious stage mismatch, but NEVER bypasses a live
  // authoritative refresh (GET /auth/login-options?refresh_push_metadata=1) before allowing navigation.
  const cachedStage = OysterunHostClient.getActiveOysterunVerifiedCloudStage();
  if (cachedStage && syntax.cloudStage !== cachedStage) {
    return { ok: false, reason: 'stage_mismatch' };
  }
  const meta = await OysterunHostClient.ensureActiveOysterunHostPushMetadata({
    forceRefresh: true,
  });
  if (!meta) {
    return { ok: false, reason: 'unverifiable_host_metadata' };
  }
  const strict = validateOysterunNotificationTapPayload(data, {
    expectedCloudStage: meta.cloudStage,
    expectedRegistrationEpoch: meta.registrationEpoch,
    requireRegistrationEpoch: true,
  });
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
    console.warn(
      '[oysterun-push] action listener registration failed',
      classifyOysterunNativePushError(err).code
    );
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
    console.warn(
      '[oysterun-push] passive reconciliation failed',
      classifyOysterunNativePushError(err).code
    );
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
