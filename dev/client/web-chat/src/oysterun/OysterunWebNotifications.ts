import { createHostNotificationFeedController } from '../../../web/src/host-notification-feed.mjs';
import {
  getManagedHostConnectionStatus,
  subscribeManagedHostConnectionStatus,
  waitForManagedHostAvailability,
} from '../../../connectivity/managed-host-browser.mjs';
import {
  getSharedOysterunManagedFeedRevocationGuard,
  isOysterunHostSignedOut,
  subscribeOysterunHostSignInState,
} from './OysterunHostClient';
import {
  OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT,
  OYSTERUN_TRAFFIC_LIMIT_EVENT,
  isOysterunTrafficLimitActive,
} from './oysterunTrafficLimit';
import {
  createWebNotificationCoordinator,
  decideWebNotificationPresentation,
  type WebNotificationCoordinator,
} from '../../../notifications/web-notification-coordination.mjs';
import {
  normalizeHostAgentNotificationCandidate,
  normalizeHostMailNotificationCandidate,
  normalizeHostReplyNotificationCandidate,
  type HostWebNotification,
} from '../../../notifications/notification-open-target.mjs';

let coordinator: WebNotificationCoordinator | undefined;

/** P403 C: this tab's member of the cross-tab notification coordination. */
export function getOysterunWebNotificationCoordinator(): WebNotificationCoordinator {
  coordinator ??= createWebNotificationCoordinator({
    storage: window.localStorage,
    locks: navigator.locks,
  });
  return coordinator;
}

/**
 * P403 C: plays the sound and shows the banner of one notification unless
 * another Oysterun tab already did; no banner for a reply of a Session that
 * some tab is watching.
 */
export async function presentOysterunWebNotification({
  claimId,
  sessionId,
  bannerEnabled,
  soundEnabled,
  playSound,
  showBanner,
}: {
  claimId: string;
  sessionId: string;
  bannerEnabled: boolean;
  soundEnabled: boolean;
  playSound: () => Promise<boolean>;
  showBanner: () => Promise<boolean>;
}): Promise<void> {
  const tabCoordinator = getOysterunWebNotificationCoordinator();
  const decision = decideWebNotificationPresentation({
    sessionId,
    watchedSessionIds: tabCoordinator.getWatchedSessionIds(),
    bannerEnabled,
    soundEnabled,
  });
  await Promise.all([
    decision.sound ? tabCoordinator.claim('sound', claimId, playSound) : undefined,
    decision.banner ? tabCoordinator.claim('banner', claimId, showBanner) : undefined,
  ]);
}

const HOST_NOTIFICATION_FEEDS = {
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
} as const;

const hostNotificationListeners = new Set<(notification: HostWebNotification) => void>();
let closeHostNotificationFeeds: (() => void) | undefined;

function ensureOysterunHostNotificationFeeds(): void {
  if (closeHostNotificationFeeds) return;
  const sharedRevocationGuard = getSharedOysterunManagedFeedRevocationGuard();
  const feeds = Object.values(HOST_NOTIFICATION_FEEDS).map(({ pathname, payloadType, normalize }) =>
    createHostNotificationFeedController({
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
        hostNotificationListeners.forEach((listener) => listener(notification));
      },
    })
  );
  const unsubscribe = subscribeManagedHostConnectionStatus((status: Record<string, unknown>) => {
    if (isOysterunTrafficLimitActive() && status?.managed_host_unavailable !== true) return;
    feeds.forEach((feed) => feed.handleManagedHostStatus(status));
  });
  const unsubscribeSignIn = subscribeOysterunHostSignInState((signedIn) => {
    if (signedIn && !isOysterunTrafficLimitActive()) feeds.forEach((feed) => feed.connect());
    else feeds.forEach((feed) => feed.disconnect());
  });
  const stopForRevocation = () => {
    feeds.forEach((feed) => feed.disconnect());
  };
  const resumeAfterTrafficLimit = () => {
    if (!isOysterunHostSignedOut()) feeds.forEach((feed) => feed.connect());
  };
  window.addEventListener('oysterun-host-remote-revoked', stopForRevocation);
  window.addEventListener('oysterun-managed-remote-revoked', stopForRevocation);
  window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT, stopForRevocation);
  window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, resumeAfterTrafficLimit);
  if (!isOysterunHostSignedOut() && !isOysterunTrafficLimitActive()) {
    feeds.forEach((feed) => feed.connect());
  }
  closeHostNotificationFeeds = () => {
    window.removeEventListener('oysterun-host-remote-revoked', stopForRevocation);
    window.removeEventListener('oysterun-managed-remote-revoked', stopForRevocation);
    window.removeEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT, stopForRevocation);
    window.removeEventListener(OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, resumeAfterTrafficLimit);
    unsubscribeSignIn();
    unsubscribe();
    feeds.forEach((feed) => feed.close());
    closeHostNotificationFeeds = undefined;
  };
}

/**
 * P403 B, F, Mail and Agent notifications on web-chat pages: the Host's
 * all-Session reply feed, the Mail feed and the Agent `notifications send`
 * feed, with the same Host-owned sockets and token as the Mail feed. None of
 * them replays on connect.
 */
export function subscribeOysterunHostNotificationFeeds(
  onNotification: (notification: HostWebNotification) => void
): () => void {
  hostNotificationListeners.add(onNotification);
  ensureOysterunHostNotificationFeeds();
  return () => {
    hostNotificationListeners.delete(onNotification);
    if (hostNotificationListeners.size > 0) return;
    closeHostNotificationFeeds?.();
  };
}
