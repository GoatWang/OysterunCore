import { createHostNotificationFeedController } from '../../../web/src/host-notification-feed.mjs';
import {
  getManagedHostConnectionStatus,
  subscribeManagedHostConnectionStatus,
  waitForManagedHostAvailability,
} from '../../../connectivity/managed-host-browser.mjs';
import {
  getOysterunHostSignInEpoch,
  getSharedOysterunManagedFeedRevocationGuard,
  isOysterunHostSignedOut,
  requestOysterunSessionSurface,
  subscribeOysterunHostAuthEpochChange,
  subscribeOysterunHostSettingsChange,
  subscribeOysterunHostSignInState,
} from './OysterunHostClient';
import {
  OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT,
  OYSTERUN_TRAFFIC_LIMIT_EVENT,
  isOysterunTrafficLimitActive,
} from './oysterunTrafficLimit';
import {
  createWebNotificationAudioPlayer,
  createWebNotificationCoordinator,
  decideWebNotificationPresentation,
  webNotificationClaimId,
  type WebNotificationAudioPlayer,
  type WebNotificationCoordinator,
} from '../../../notifications/web-notification-coordination.mjs';
import {
  normalizeHostAgentNotificationCandidate,
  normalizeHostMailNotificationCandidate,
  normalizeHostReplyNotificationCandidate,
  type HostWebNotification,
} from '../../../notifications/notification-open-target.mjs';
import { recordBrowserNotificationSoundStatus } from '../../../notifications/browser-notification-capability.mjs';
import { OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH } from '../../../session-data/completed-unread-favicon.mjs';
import { notificationPermission } from '../app/utils/dom';
import { showOysterunBrowserNotification } from './OysterunCompleteMessageNotification';
import {
  applyOysterunHostNotificationSoundPreferences,
  beginOysterunHostPreferencesSync,
  commitOysterunHostPreferencesSync,
  getOysterunNotificationSoundPreferences,
  invalidateOysterunHostPreferencesSync,
  setOysterunWebTestNotificationPresenter,
  type OysterunWebTestNotificationInput,
  type OysterunWebTestNotificationResult,
} from './OysterunNotificationRuntime';
import { oysterunHostSettingsChangeApplies } from './OysterunSettingsSync';
import { OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT } from './OysterunNativeWindowFocus';

export type OysterunNotificationFeedKind = 'reply' | 'mail' | 'agent';

export type OysterunUnifiedNotificationEvent = {
  kind: 'reply' | 'mail' | 'agent' | 'test';
  id: string;
  sessionId?: string;
  mailId?: string;
  matrixEventId?: string;
  title: string;
  body: string;
  url: string;
  icon?: string;
  onClick?: () => void;
};

const OYSTERUN_NOTIFICATION_SOUND_OGG_URL = '/app/chat-assets/public/sound/notification.ogg';
const OYSTERUN_NOTIFICATION_SOUND_MP3_URL = '/app/chat-assets/public/sound/notification.mp3';

let audioPlayer: WebNotificationAudioPlayer | undefined;
let coordinator: WebNotificationCoordinator | undefined;

/** P870: single root cross-browser audio player shared by every Web page & test notification. */
export function getOysterunWebNotificationAudioPlayer(): WebNotificationAudioPlayer {
  audioPlayer ??= createWebNotificationAudioPlayer({
    oggUrl: OYSTERUN_NOTIFICATION_SOUND_OGG_URL,
    mp3Url: OYSTERUN_NOTIFICATION_SOUND_MP3_URL,
    onStatus: recordBrowserNotificationSoundStatus,
  });
  return audioPlayer;
}

/** P403 C / P870: this tab's member of the cross-tab notification coordination. */
export function getOysterunWebNotificationCoordinator(): WebNotificationCoordinator {
  coordinator ??= createWebNotificationCoordinator({
    storage: window.localStorage,
    locks: navigator.locks,
    documentObject: document,
    isAudioUnlocked: () => getOysterunWebNotificationAudioPlayer().isUnlocked(),
  });
  return coordinator;
}

/**
 * P403 C / P870: plays the sound and shows the banner of one notification unless
 * another Oysterun tab already did; no banner for a reply of a Session that
 * some tab is watching, and no alert for a Mail item that some tab is viewing.
 */
export async function presentOysterunWebNotification({
  claimId,
  sessionId,
  mailId = '',
  bannerEnabled,
  soundEnabled,
  playSound,
  showBanner,
}: {
  claimId: string;
  sessionId: string;
  mailId?: string;
  bannerEnabled: boolean;
  soundEnabled: boolean;
  playSound: () => Promise<boolean>;
  showBanner: () => Promise<boolean>;
}): Promise<{ bannerShown: boolean; soundPlayed: boolean }> {
  const tabCoordinator = getOysterunWebNotificationCoordinator();
  const decision = decideWebNotificationPresentation({
    sessionId,
    watchedSessionIds: tabCoordinator.getWatchedSessionIds(),
    mailId,
    watchedMailIds: tabCoordinator.getWatchedMailIds(),
    bannerEnabled,
    soundEnabled,
  });
  const [soundPlayed, bannerShown] = await Promise.all([
    decision.sound ? tabCoordinator.claim('sound', claimId, playSound) : Promise.resolve(false),
    decision.banner ? tabCoordinator.claim('banner', claimId, showBanner) : Promise.resolve(false),
  ]);
  return { bannerShown, soundPlayed };
}

/**
 * P870: single normalized entry point for all Web notifications (Matrix timeline
 * replies, Host Reply Feed, Mail Feed, Agent Feed, and Send test notification).
 * Sound truth is strictly Host `notification_sound_web_enabled` (default true),
 * decoupled from legacy Cinny localStorage settings.
 */
export async function dispatchOysterunWebNotification(
  event: OysterunUnifiedNotificationEvent
): Promise<{ bannerShown: boolean; soundPlayed: boolean }> {
  const claimId = webNotificationClaimId(event.kind, event.id);
  const soundEnabled = getOysterunNotificationSoundPreferences().webSoundEnabled;
  const bannerEnabled = notificationPermission('granted');
  const icon = event.icon || OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH;
  const player = getOysterunWebNotificationAudioPlayer();

  return presentOysterunWebNotification({
    claimId,
    sessionId: event.sessionId ?? '',
    mailId: event.kind === 'mail' ? event.mailId ?? event.id : '',
    bannerEnabled,
    soundEnabled,
    playSound: () => player.play({ onStatus: recordBrowserNotificationSoundStatus }),
    showBanner: () =>
      showOysterunBrowserNotification({
        title: event.title,
        body: event.body,
        tag: claimId,
        icon,
        data: {
          url: event.url,
          session_id: event.sessionId ?? '',
          focus_event_id: event.matrixEventId ?? '',
        },
        onClick: () => {
          event.onClick?.();
        },
      }),
  });
}

/**
 * P870 (N03): Web `Send test notification` uses the exact same pipeline,
 * consistent `test:<uniqueId>` tag, and single root audio player.
 * Caller has already confirmed browser permission === `enabled` and passes the
 * Host's SAVED `notification_sound_web_enabled` boolean (ignoring dirty draft).
 */
export async function runOysterunWebTestNotification({
  title,
  body,
  icon,
  url,
  soundEnabled,
}: OysterunWebTestNotificationInput): Promise<OysterunWebTestNotificationResult> {
  const uniqueId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const claimId = webNotificationClaimId('test', uniqueId);
  const player = getOysterunWebNotificationAudioPlayer();

  const [bannerShown, soundPlayed] = await Promise.all([
    showOysterunBrowserNotification({
      title,
      body,
      tag: claimId,
      icon,
      data: { url },
      onClick: () => {
        window.focus();
      },
    }),
    soundEnabled
      ? player.play({
          onStatus: recordBrowserNotificationSoundStatus,
          fromUserGesture: true,
        })
      : Promise.resolve(false),
  ]);
  if (!bannerShown) {
    throw new Error('Could not send test notification.');
  }
  return { bannerShown, soundPlayed };
}

// Register immediately so HostPreferencesSurface can invoke the unified test path
// through OysterunNotificationRuntime without adding extra module imports.
setOysterunWebTestNotificationPresenter(runOysterunWebTestNotification);

// --- Root Host notification preference sync (single cold-start read + live Host push) ---

let prefsSyncRefs = 0;
let prefsInFlight: Promise<void> | null = null;
let prefsFetchRevision = 0;
let prefsTrailingRefreshNeeded = false;
let lastAuthPrefsFetchEpoch: number | null = null;
let teardownPrefsSync: (() => void) | undefined;

function isCurrentEpochRevoked(): boolean {
  return revokedAuthEpoch !== null && getOysterunHostSignInEpoch() === revokedAuthEpoch;
}

async function fetchOysterunHostNotificationPreferences({
  invalidateInFlight = false,
  detachInFlight = false,
}: {
  invalidateInFlight?: boolean;
  detachInFlight?: boolean;
} = {}): Promise<void> {
  if (invalidateInFlight || detachInFlight) {
    prefsFetchRevision += 1;
    invalidateOysterunHostPreferencesSync?.();
  }
  if (detachInFlight) {
    prefsInFlight = null;
  }
  if (isOysterunHostSignedOut() || isOysterunTrafficLimitActive() || isCurrentEpochRevoked()) {
    prefsTrailingRefreshNeeded = false;
    return;
  }
  if (prefsInFlight) {
    if (invalidateInFlight) {
      prefsTrailingRefreshNeeded = true;
    }
    await prefsInFlight;
    return;
  }
  const requestRevision = ++prefsFetchRevision;
  const epochAtStart = getOysterunHostSignInEpoch();
  const sharedToken =
    typeof beginOysterunHostPreferencesSync === 'function'
      ? beginOysterunHostPreferencesSync('read')
      : null;
  prefsTrailingRefreshNeeded = false;

  const run = requestOysterunSessionSurface<{
    notification_sound_web_enabled?: unknown;
    notification_sound_app_enabled?: unknown;
  }>('/dev/preferences')
    .then((data) => {
      if (
        prefsSyncRefs === 0 ||
        isOysterunHostSignedOut() ||
        isCurrentEpochRevoked() ||
        getOysterunHostSignInEpoch() !== epochAtStart ||
        prefsFetchRevision !== requestRevision
      ) {
        return;
      }
      if (sharedToken && typeof commitOysterunHostPreferencesSync === 'function') {
        // Passive GET updates this tab's snapshot only when still fresh against the shared
        // monotonic preferences coordinator, and NEVER re-broadcasts over a newer save.
        commitOysterunHostPreferencesSync(sharedToken, data, { broadcast: false });
      } else {
        applyOysterunHostNotificationSoundPreferences(data, { broadcast: false });
      }
    })
    .catch(() => undefined)
    .finally(() => {
      if (prefsInFlight !== run) return;
      prefsInFlight = null;
      if (
        prefsTrailingRefreshNeeded &&
        prefsSyncRefs > 0 &&
        !isOysterunHostSignedOut() &&
        !isOysterunTrafficLimitActive() &&
        !isCurrentEpochRevoked() &&
        getOysterunHostSignInEpoch() === epochAtStart
      ) {
        prefsTrailingRefreshNeeded = false;
        void fetchOysterunHostNotificationPreferences();
      }
    });
  prefsInFlight = run;
  await run;
}

/**
 * Loads Host notification preferences once at the authenticated app root and
 * keeps them synced across tabs/devices via `notifyHostSettingsChanged('host_preferences')`
 * with zero extra polling.
 */
export function startOysterunNotificationPreferencesSync(): () => void {
  prefsSyncRefs += 1;
  if (!teardownPrefsSync) {
    lastAuthPrefsFetchEpoch = isOysterunHostSignedOut() ? null : getOysterunHostSignInEpoch();
    void fetchOysterunHostNotificationPreferences();
    const stopSettings = subscribeOysterunHostSettingsChange((change) => {
      if (oysterunHostSettingsChangeApplies(change, 'host_preferences')) {
        void fetchOysterunHostNotificationPreferences({ invalidateInFlight: true });
      }
    });
    const syncPrefsForAuth = (signedIn: boolean) => {
      if (signedIn && !isOysterunHostSignedOut() && !isCurrentEpochRevoked()) {
        const nextEpoch = getOysterunHostSignInEpoch();
        if (lastAuthPrefsFetchEpoch === nextEpoch) {
          return;
        }
        lastAuthPrefsFetchEpoch = nextEpoch;
        void fetchOysterunHostNotificationPreferences({
          invalidateInFlight: true,
          detachInFlight: true,
        });
      } else {
        lastAuthPrefsFetchEpoch = null;
        prefsFetchRevision += 1;
        prefsTrailingRefreshNeeded = false;
        prefsInFlight = null;
        invalidateOysterunHostPreferencesSync?.({ resetWatermark: true });
      }
    };
    const stopSignIn = subscribeOysterunHostSignInState((signedIn) => {
      syncPrefsForAuth(signedIn);
    });
    const stopEpoch = subscribeOysterunHostAuthEpochChange(() => {
      syncPrefsForAuth(!isOysterunHostSignedOut());
    });
    teardownPrefsSync = () => {
      prefsFetchRevision += 1;
      prefsTrailingRefreshNeeded = false;
      prefsInFlight = null;
      lastAuthPrefsFetchEpoch = null;
      stopSettings();
      stopSignIn();
      stopEpoch();
      teardownPrefsSync = undefined;
    };
  }
  return () => {
    prefsSyncRefs = Math.max(0, prefsSyncRefs - 1);
    if (prefsSyncRefs === 0) {
      teardownPrefsSync?.();
    }
  };
}

// --- On-demand per-feed WebSocket controllers with P867/P851 auth-epoch-safe resume() ---

const HOST_NOTIFICATION_FEEDS: Record<
  OysterunNotificationFeedKind,
  {
    pathname: string;
    payloadType: string;
    normalize: (candidate: unknown) => HostWebNotification | null;
  }
> = {
  reply: {
    pathname: '/notifications/complete-message',
    payloadType: 'complete_message_notification',
    normalize: normalizeHostReplyNotificationCandidate,
  },
  mail: {
    pathname: '/notifications/mail',
    payloadType: 'mail_notification',
    normalize: normalizeHostMailNotificationCandidate,
  },
  agent: {
    pathname: '/notifications/agent',
    payloadType: 'agent_notification',
    normalize: normalizeHostAgentNotificationCandidate,
  },
};

const ALL_HOST_NOTIFICATION_FEEDS: readonly OysterunNotificationFeedKind[] = [
  'reply',
  'mail',
  'agent',
];

type FeedController = ReturnType<typeof createHostNotificationFeedController>;

const feedListeners: Record<
  OysterunNotificationFeedKind,
  Set<(notification: HostWebNotification) => void>
> = {
  reply: new Set(),
  mail: new Set(),
  agent: new Set(),
};
const activeFeeds = new Map<OysterunNotificationFeedKind, FeedController>();
let activeFeedAuthEpoch = -1;
let activeFeedsConnectedEpoch: number | null = null;
// Persisted at module scope across subscriber unmount/remount so a revoked epoch cannot
// reopen feeds until a genuinely new authenticated epoch is established.
let revokedAuthEpoch: number | null = null;
let persistentRevocationBound = false;
let teardownSharedLifecycle: (() => void) | undefined;

function handleFeedRevocation(): void {
  const currentEpoch = getOysterunHostSignInEpoch();
  activeFeedAuthEpoch = currentEpoch;
  activeFeedsConnectedEpoch = null;
  revokedAuthEpoch = currentEpoch;
  prefsFetchRevision += 1;
  prefsTrailingRefreshNeeded = false;
  lastAuthPrefsFetchEpoch = null;
  invalidateOysterunHostPreferencesSync?.({ resetWatermark: true });
  disconnectAllActiveFeeds({ resetCursors: true });
}

function ensurePersistentRevocationListener(): void {
  if (persistentRevocationBound) return;
  persistentRevocationBound = true;
  window.addEventListener('oysterun-host-remote-revoked', handleFeedRevocation);
  window.addEventListener('oysterun-managed-remote-revoked', handleFeedRevocation);
}

function maybeClearRevokedEpochForNewAuth(currentEpoch: number): void {
  if (revokedAuthEpoch !== null && currentEpoch !== revokedAuthEpoch) {
    revokedAuthEpoch = null;
  }
}

function canFeedConnectNow(): boolean {
  if (isOysterunHostSignedOut() || isOysterunTrafficLimitActive()) return false;
  const currentEpoch = getOysterunHostSignInEpoch();
  if (revokedAuthEpoch !== null && currentEpoch === revokedAuthEpoch) {
    return false;
  }
  return true;
}

function disconnectAllActiveFeeds({ resetCursors = false }: { resetCursors?: boolean } = {}): void {
  activeFeedsConnectedEpoch = null;
  activeFeeds.forEach((feed) => {
    feed.disconnect();
    if (resetCursors) feed.resetCursor?.();
  });
}

function connectAllActiveFeeds(): void {
  if (!canFeedConnectNow()) return;
  const currentEpoch = getOysterunHostSignInEpoch();
  activeFeedAuthEpoch = currentEpoch;
  maybeClearRevokedEpochForNewAuth(currentEpoch);
  activeFeeds.forEach((feed) => feed.connect());
  activeFeedsConnectedEpoch = activeFeeds.size > 0 ? currentEpoch : null;
}

function syncActiveFeedsForAuthTransition(signedIn: boolean, nextEpoch: number): void {
  if (signedIn) {
    maybeClearRevokedEpochForNewAuth(nextEpoch);
  }
  if (!signedIn || !canFeedConnectNow()) {
    activeFeedAuthEpoch = nextEpoch;
    disconnectAllActiveFeeds({ resetCursors: true });
    return;
  }
  // Coalesce back-to-back auth-epoch + sign-in callbacks from setOysterunHostSignedIn(true)
  // so fresh authentication opens each active feed once instead of tearing down and reopening.
  if (activeFeedsConnectedEpoch === nextEpoch && activeFeedAuthEpoch === nextEpoch) {
    return;
  }
  activeFeedAuthEpoch = nextEpoch;
  disconnectAllActiveFeeds({ resetCursors: true });
  connectAllActiveFeeds();
}

function resumeAllActiveFeeds(): void {
  if (!canFeedConnectNow()) return;
  const currentEpoch = getOysterunHostSignInEpoch();
  if (currentEpoch !== activeFeedAuthEpoch) {
    disconnectAllActiveFeeds({ resetCursors: true });
    connectAllActiveFeeds();
    return;
  }
  if (document.visibilityState === 'visible') {
    activeFeeds.forEach((feed) => feed.resume());
  }
}

function ensureSharedFeedLifecycle(): void {
  ensurePersistentRevocationListener();
  if (teardownSharedLifecycle) return;
  const currentEpoch = getOysterunHostSignInEpoch();
  activeFeedAuthEpoch = currentEpoch;
  maybeClearRevokedEpochForNewAuth(currentEpoch);

  const unsubscribeManaged = subscribeManagedHostConnectionStatus(
    (status: Record<string, unknown>) => {
      if (!canFeedConnectNow() && status?.managed_host_unavailable !== true) return;
      activeFeeds.forEach((feed) => feed.handleManagedHostStatus(status));
    }
  );
  const unsubscribeSignIn = subscribeOysterunHostSignInState((signedIn) => {
    syncActiveFeedsForAuthTransition(signedIn, getOysterunHostSignInEpoch());
  });
  const unsubscribeAuthEpoch = subscribeOysterunHostAuthEpochChange((nextEpoch) => {
    syncActiveFeedsForAuthTransition(!isOysterunHostSignedOut(), nextEpoch);
  });
  const stopForTrafficLimit = () => {
    disconnectAllActiveFeeds({ resetCursors: false });
  };
  const resumeAfterTrafficLimit = () => {
    if (canFeedConnectNow()) connectAllActiveFeeds();
  };
  const onVisibilityOrFocus = () => {
    resumeAllActiveFeeds();
  };
  const onOnline = () => {
    if (!canFeedConnectNow()) return;
    activeFeeds.forEach((feed) => feed.resume());
  };
  const onNativeWindowFocus = (event: Event) => {
    if ((event as CustomEvent<{ focused?: boolean }>).detail?.focused === true) {
      resumeAllActiveFeeds();
    }
  };

  window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT, stopForTrafficLimit);
  window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, resumeAfterTrafficLimit);
  document.addEventListener('visibilitychange', onVisibilityOrFocus);
  window.addEventListener('focus', onVisibilityOrFocus);
  window.addEventListener('pageshow', onVisibilityOrFocus);
  window.addEventListener('online', onOnline);
  window.addEventListener(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, onNativeWindowFocus);

  teardownSharedLifecycle = () => {
    window.removeEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT, stopForTrafficLimit);
    window.removeEventListener(OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, resumeAfterTrafficLimit);
    document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    window.removeEventListener('focus', onVisibilityOrFocus);
    window.removeEventListener('pageshow', onVisibilityOrFocus);
    window.removeEventListener('online', onOnline);
    window.removeEventListener(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, onNativeWindowFocus);
    unsubscribeAuthEpoch();
    unsubscribeSignIn();
    unsubscribeManaged();
    teardownSharedLifecycle = undefined;
  };
}

function ensureHostNotificationFeed(kind: OysterunNotificationFeedKind): void {
  ensureSharedFeedLifecycle();
  if (activeFeeds.has(kind)) return;
  const { pathname, payloadType, normalize } = HOST_NOTIFICATION_FEEDS[kind];
  const sharedRevocationGuard = getSharedOysterunManagedFeedRevocationGuard();
  const feed = createHostNotificationFeedController({
    pathname,
    payloadType,
    getToken: () => window.localStorage.getItem('oysterun_token') ?? undefined,
    getManagedHostStatus: getManagedHostConnectionStatus,
    waitForManagedHostAvailability,
    onBeforeReconnect: sharedRevocationGuard.onBeforeReconnect,
    onBeforeReconnectDecision: sharedRevocationGuard.onBeforeReconnectDecision,
    onPayload: (payload: { candidate?: unknown }) => {
      const notification = normalize(payload.candidate);
      if (!notification) return;
      feedListeners[kind].forEach((listener) => listener(notification));
    },
  });
  activeFeeds.set(kind, feed);
  if (canFeedConnectNow()) {
    feed.connect();
  }
}

function maybeTeardownHostNotificationFeed(kind: OysterunNotificationFeedKind): void {
  if (feedListeners[kind].size > 0) return;
  const feed = activeFeeds.get(kind);
  if (feed) {
    feed.close();
    activeFeeds.delete(kind);
  }
  if (activeFeeds.size === 0) {
    teardownSharedLifecycle?.();
  }
}

/**
 * P403 B, F, Mail and Agent notifications on web-chat pages (P870: on-demand
 * per-feed subscription so Mail-only consumers like iOS WebView open ONLY
 * `/notifications/mail`). None of them replays pre-connect backlog on first connect.
 */
export function subscribeOysterunHostNotificationFeeds(
  onNotification: (notification: HostWebNotification) => void,
  options?: { feeds?: readonly OysterunNotificationFeedKind[] }
): () => void {
  const requested =
    Array.isArray(options?.feeds) && options.feeds.length > 0
      ? [...new Set(options.feeds)]
      : [...ALL_HOST_NOTIFICATION_FEEDS];
  requested.forEach((kind) => {
    feedListeners[kind].add(onNotification);
    ensureHostNotificationFeed(kind);
  });
  return () => {
    requested.forEach((kind) => {
      feedListeners[kind].delete(onNotification);
      maybeTeardownHostNotificationFeed(kind);
    });
  };
}
