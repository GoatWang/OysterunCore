import { IRoomTimelineData, MatrixEvent, Room, RoomEvent } from 'matrix-js-sdk';
import React, { ReactNode, useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import NotificationSound from '../../../../public/sound/notification.ogg';
import { notificationPermission } from '../../utils/dom';
import { useSetting } from '../../state/hooks/settings';
import { settingsAtom } from '../../state/settings';
import {
  getOysterunBootstrappedHostSessionId,
  getOysterunHostSessionChatPath,
  getOysterunCompletedTurnProjectionBinding,
  isOysterunCompleteMessageNotificationPolicyEnabled,
  invalidateOysterunSessionDecoration,
  refreshOysterunSessionDecoration,
} from '../../../oysterun/OysterunHostClient';
import { useOysterunCurrentHostSessionName } from '../../../oysterun/useOysterunCurrentHostSessionName';
import {
  getOysterunCompleteMessageNotificationCandidateFromMatrixEvent,
  getOysterunCompletedTurnProjectionFromMatrixEvent,
  getOysterunCompleteMessageNotificationReleaseFromMatrixEvent,
  notifyOysterunCompleteMessage,
  rememberOysterunCompleteMessageNotificationKey,
  showOysterunBrowserNotification,
  type OysterunCompleteMessageNotificationCandidate,
  type OysterunCompleteMessageNotificationRelease,
} from '../../../oysterun/OysterunCompleteMessageNotification';
import { recordBrowserNotificationSoundStatus } from '../../../../../notifications/browser-notification-capability.mjs';
import { OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH } from '../../../../../session-data/completed-unread-favicon.mjs';
import { useOysterunUnreadFavicon } from '../../../oysterun/OysterunUnreadFavicon';
import {
  ensureOysterunIOSPushRegistered,
  isOysterunCapacitorIOSRuntime,
} from '../../../oysterun/OysterunNotificationRuntime';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { getHomeRoomPath } from '../pathUtils';
import { attachOysterunCompletedTurnTimelineConsumer } from '../../../oysterun/OysterunCompletedTurnTimelineConsumer.mjs';
import {
  isDocumentWatched,
  playWebNotificationSound,
  WEB_NOTIFICATION_WATCHING_REFRESH_MS,
  webNotificationClaimId,
} from '../../../../../notifications/web-notification-coordination.mjs';
import {
  getSessionChatUrlSessionId,
  resolveInPageNotificationPath,
  resolveSessionReplyNotificationUrl,
} from '../../../../../notifications/notification-open-target.mjs';
import {
  getOysterunWebNotificationCoordinator,
  presentOysterunWebNotification,
  subscribeOysterunHostNotificationFeeds,
} from '../../../oysterun/OysterunWebNotifications';
import { openOysterunAppPath } from '../../../oysterun/OysterunInAppNavigation';

const OYSTERUN_FAVICON_PATH = OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH;
const MAX_COMPLETE_MESSAGE_NOTIFICATION_TURNS = 500;

function rememberCompleteMessageTurnState<T>(
  map: Map<string, T>,
  providerTurnId: string,
  value: T
): void {
  map.set(providerTurnId, value);
  while (map.size > MAX_COMPLETE_MESSAGE_NOTIFICATION_TURNS) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
}

function SystemEmojiFeature() {
  const [twitterEmoji] = useSetting(settingsAtom, 'twitterEmoji');

  if (twitterEmoji) {
    document.documentElement.style.setProperty('--font-emoji', 'Twemoji');
  } else {
    document.documentElement.style.setProperty('--font-emoji', 'Twemoji_DISABLED');
  }

  return null;
}

function PageZoomFeature() {
  const [pageZoom] = useSetting(settingsAtom, 'pageZoom');

  if (pageZoom === 100) {
    document.documentElement.style.removeProperty('font-size');
  } else {
    document.documentElement.style.setProperty('font-size', `calc(1em * ${pageZoom / 100})`);
  }

  return null;
}

function FaviconUpdater() {
  // The Session data (unread state included) stays fresh on Chat pages, also in
  // the App, which has no favicon.
  useEffect(() => {
    const triggerReconcile = () => {
      void refreshOysterunSessionDecoration().catch(() => undefined);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') triggerReconcile();
    };
    triggerReconcile();
    const timer = window.setInterval(triggerReconcile, 5000);
    window.addEventListener('focus', triggerReconcile);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', triggerReconcile);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // R1025-F14: the dot follows the one rule of every Oysterun page.
  useOysterunUnreadFavicon();

  return null;
}

function OysterunIOSPushLifecycle() {
  const capacitorIOSRuntime = isOysterunCapacitorIOSRuntime();

  useEffect(() => {
    if (!capacitorIOSRuntime) return;
    void ensureOysterunIOSPushRegistered();
  }, [capacitorIOSRuntime]);

  return null;
}

function OysterunCompleteMessageNotifications() {
  const mx = useMatrixClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const capacitorIOSRuntime = isOysterunCapacitorIOSRuntime();
  const audioRef = useRef<HTMLAudioElement>(null);
  const showNotificationsRef = useRef(true);
  const notificationSoundRef = useRef(true);
  const pendingCompleteMessageCandidatesRef = useRef<
    Map<string, OysterunCompleteMessageNotificationCandidate>
  >(new Map());
  const providerCompletionReleasesRef = useRef<
    Map<string, OysterunCompleteMessageNotificationRelease>
  >(new Map());
  const sessionName = useOysterunCurrentHostSessionName();
  const notificationUrl = resolveSessionReplyNotificationUrl({
    sessionId: getOysterunBootstrappedHostSessionId(),
    fallbackUrl:
      getOysterunHostSessionChatPath() || `${window.location.pathname}${window.location.search}`,
  });
  const [showNotifications] = useSetting(settingsAtom, 'showNotifications');
  const [notificationSound] = useSetting(settingsAtom, 'isNotificationSounds');

  useEffect(() => {
    showNotificationsRef.current = showNotifications;
  }, [showNotifications]);

  useEffect(() => {
    notificationSoundRef.current = !capacitorIOSRuntime && notificationSound;
  }, [capacitorIOSRuntime, notificationSound]);

  const playWebsiteNotificationSound = useCallback(
    () =>
      playWebNotificationSound(audioRef.current, {
        onStatus: recordBrowserNotificationSoundStatus,
      }),
    []
  );

  // P403 E: open a Session Chat notification like the Session switcher (the
  // router's Session transition); the current Session only scrolls to it.
  const openNotificationInPage = useCallback(
    (sessionId: string, focusEventId: string): boolean => {
      const path = resolveInPageNotificationPath({
        currentSessionId: getOysterunBootstrappedHostSessionId() ?? '',
        sessionId,
        focusEventId,
      });
      if (path) navigate(path);
      return true;
    },
    [navigate]
  );

  // P403 Q1 (b) and C: this tab tells the other Oysterun tabs which Session it
  // is watching (its Chat page visible and focused).
  const refreshWatchedSession = useCallback(() => {
    if (capacitorIOSRuntime) return;
    getOysterunWebNotificationCoordinator().setWatchedSession(
      isDocumentWatched(document) ? getSessionChatUrlSessionId(window.location.pathname) : ''
    );
  }, [capacitorIOSRuntime]);

  useEffect(() => {
    if (capacitorIOSRuntime) return undefined;
    const coordinator = getOysterunWebNotificationCoordinator();
    const clear = () => coordinator.setWatchedSession('');
    refreshWatchedSession();
    const timer = window.setInterval(refreshWatchedSession, WEB_NOTIFICATION_WATCHING_REFRESH_MS);
    window.addEventListener('focus', refreshWatchedSession);
    window.addEventListener('blur', clear);
    window.addEventListener('pagehide', clear);
    document.addEventListener('visibilitychange', refreshWatchedSession);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWatchedSession);
      window.removeEventListener('blur', clear);
      window.removeEventListener('pagehide', clear);
      document.removeEventListener('visibilitychange', refreshWatchedSession);
      clear();
    };
  }, [capacitorIOSRuntime, refreshWatchedSession, pathname]);

  // P403 C: one sound and one banner across all Oysterun tabs, and no banner
  // for a reply of a Session that some tab is watching.
  const presentWebNotification = useCallback(
    async ({
      claimId,
      sessionId,
      showBanner,
    }: {
      claimId: string;
      sessionId: string;
      showBanner: () => Promise<boolean>;
    }) => {
      refreshWatchedSession();
      await presentOysterunWebNotification({
        claimId,
        sessionId,
        bannerEnabled: showNotificationsRef.current && notificationPermission('granted'),
        soundEnabled: notificationSoundRef.current,
        playSound: playWebsiteNotificationSound,
        showBanner,
      });
    },
    [playWebsiteNotificationSound, refreshWatchedSession]
  );

  const notifyReleasedCandidate = useCallback(
    async (
      candidate: OysterunCompleteMessageNotificationCandidate,
      expectedGeneration?: string
    ) => {
      const per_session_notification_enabled =
        await isOysterunCompleteMessageNotificationPolicyEnabled(candidate);
      if (
        expectedGeneration &&
        getOysterunCompletedTurnProjectionBinding().generation !== expectedGeneration
      )
        return;
      if (!per_session_notification_enabled) return;
      if (!rememberOysterunCompleteMessageNotificationKey(candidate.key)) return;
      const onClick = () => {
        if (window.closed) return;
        window.focus();
        openNotificationInPage(candidate.sessionId, candidate.matrixEventId);
      };

      if (capacitorIOSRuntime) {
        // The App's foreground presentation is native (P403 D2); this is only
        // the local-notification fallback while APNs is not registered.
        if (showNotificationsRef.current) {
          void notifyOysterunCompleteMessage(candidate, {
            icon: OYSTERUN_FAVICON_PATH,
            onClick,
          }).catch((err) => {
            // eslint-disable-next-line no-console
            console.warn('Oysterun complete-message notification failed', err);
          });
        }
        return;
      }

      await presentWebNotification({
        claimId: webNotificationClaimId('reply', candidate.matrixEventId),
        sessionId: candidate.sessionId,
        showBanner: () =>
          notifyOysterunCompleteMessage(candidate, {
            icon: OYSTERUN_FAVICON_PATH,
            onClick,
          }).catch((err) => {
            // eslint-disable-next-line no-console
            console.warn('Oysterun complete-message notification failed', err);
            return false;
          }),
      });
    },
    [capacitorIOSRuntime, openNotificationInPage, presentWebNotification]
  );

  // P403 B, B+, Mail and Agent notifications: replies of the other Sessions,
  // Mail and Agent `notifications send` come from the Host feeds. The App
  // leaves them to APNs, which already shows and sounds them (P403 D2).
  useEffect(() => {
    if (capacitorIOSRuntime) return undefined;
    return subscribeOysterunHostNotificationFeeds((notification) => {
      if (!/^\/app\/sessions\/[^/]+\/chat\/?$/.test(window.location.pathname)) return;
      // The current Session's reply is released by its Matrix timeline.
      if (
        notification.kind === 'reply' &&
        notification.sessionId === getOysterunBootstrappedHostSessionId()
      )
        return;
      const claimId = webNotificationClaimId(notification.kind, notification.id);
      void presentWebNotification({
        claimId,
        sessionId: notification.sessionId,
        showBanner: () =>
          showOysterunBrowserNotification({
            title: notification.title,
            body: notification.body,
            tag: claimId,
            icon: OYSTERUN_FAVICON_PATH,
            data: {
              url: notification.url,
              session_id: notification.sessionId,
              focus_event_id: notification.matrixEventId ?? '',
            },
            onClick: () => {
              if (window.closed) return;
              window.focus();
              if (notification.kind === 'reply') {
                openNotificationInPage(notification.sessionId, notification.matrixEventId ?? '');
              } else {
                openOysterunAppPath(notification.url);
              }
            },
          }),
      });
    });
  }, [capacitorIOSRuntime, openNotificationInPage, presentWebNotification]);

  useEffect(() => {
    const handleNonCanonicalTimelineEvent = (
      mEvent: MatrixEvent,
      room: Room | undefined,
      toStartOfTimeline: boolean | undefined,
      removed: boolean,
      data: IRoomTimelineData
    ) => {
      if (!room || !data.liveEvent || toStartOfTimeline || removed || room.isSpaceRoom()) return;
      const eventPath = getHomeRoomPath(room.roomId, mEvent.getId() ?? undefined);
      const release = getOysterunCompleteMessageNotificationReleaseFromMatrixEvent(mEvent, room);
      if (release) {
        // P236 U2: completion, candidate, and unread signals share this one
        // controller; the five-second reconciliation remains the fallback.
        void invalidateOysterunSessionDecoration().catch(() => undefined);
        const pending = pendingCompleteMessageCandidatesRef.current.get(release.providerTurnId);
        pendingCompleteMessageCandidatesRef.current.delete(release.providerTurnId);
        rememberCompleteMessageTurnState(
          providerCompletionReleasesRef.current,
          release.providerTurnId,
          release
        );
        if (release.successful && pending) {
          void notifyReleasedCandidate(pending);
        }
        return;
      }

      const candidate = getOysterunCompleteMessageNotificationCandidateFromMatrixEvent(
        mEvent,
        room,
        {
          sessionName,
          url: notificationUrl || eventPath,
        }
      );
      if (!candidate) return;
      void invalidateOysterunSessionDecoration().catch(() => undefined);

      const providerTurnId = candidate.providerTurnId;
      if (!providerTurnId) return;
      const priorRelease = providerCompletionReleasesRef.current.get(providerTurnId);
      if (priorRelease) {
        if (priorRelease.successful) {
          void notifyReleasedCandidate(candidate);
        }
        return;
      }
      rememberCompleteMessageTurnState(
        pendingCompleteMessageCandidatesRef.current,
        providerTurnId,
        candidate
      );
    };

    const timelineConsumer = attachOysterunCompletedTurnTimelineConsumer({
      emitter: mx,
      eventName: RoomEvent.Timeline,
      getSyncState: () => mx.getSyncState(),
      getProjectionBinding: getOysterunCompletedTurnProjectionBinding,
      getProjection: getOysterunCompletedTurnProjectionFromMatrixEvent,
      getCandidate: (finalEvent: MatrixEvent, room: Room) =>
        getOysterunCompleteMessageNotificationCandidateFromMatrixEvent(finalEvent, room, {
          sessionName,
          url: notificationUrl || getHomeRoomPath(room.roomId, finalEvent.getId() ?? undefined),
        }),
      onRelease: notifyReleasedCandidate,
      onInvalidate: (live: boolean) => live
        ? invalidateOysterunSessionDecoration()
        : refreshOysterunSessionDecoration(),
      onNonCanonicalTimelineEvent: handleNonCanonicalTimelineEvent,
      reportDiagnostic: (diagnostic: Record<string, string>) => {
        // eslint-disable-next-line no-console
        console.warn('Oysterun completed-turn timeline consumer isolated a failure', diagnostic);
      },
    });
    return () => {
      timelineConsumer.dispose();
    };
  }, [capacitorIOSRuntime, mx, sessionName, notificationUrl, notifyReleasedCandidate]);

  return capacitorIOSRuntime ? null : (
    // eslint-disable-next-line jsx-a11y/media-has-caption
    <audio ref={audioRef} style={{ display: 'none' }}>
      <source src={NotificationSound} type="audio/ogg" />
    </audio>
  );
}

type ClientNonUIFeaturesProps = {
  children: ReactNode;
};

export function ClientNonUIFeatures({ children }: ClientNonUIFeaturesProps) {
  return (
    <>
      <SystemEmojiFeature />
      <PageZoomFeature />
      <FaviconUpdater />
      <OysterunIOSPushLifecycle />
      <OysterunCompleteMessageNotifications />
      {children}
    </>
  );
}
