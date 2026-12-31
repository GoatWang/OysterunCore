import { IRoomTimelineData, MatrixEvent, Room, RoomEvent } from 'matrix-js-sdk';
import React, { ReactNode, useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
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
  type OysterunCompleteMessageNotificationCandidate,
  type OysterunCompleteMessageNotificationRelease,
} from '../../../oysterun/OysterunCompleteMessageNotification';
import { OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH } from '../../../../../session-data/completed-unread-favicon.mjs';
import { useOysterunUnreadFavicon } from '../../../oysterun/OysterunUnreadFavicon';
import {
  ensureOysterunNativePushRegistered,
  isOysterunCapacitorIOSRuntime,
} from '../../../oysterun/OysterunNotificationRuntime';
import {
  useOysterunAndroidForegroundRouteSync,
  useOysterunCapacitorAndroidFCMRuntime,
  useOysterunNativePushRuntime,
} from '../../../oysterun/useOysterunNativePushRuntime';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { getHomeRoomPath } from '../pathUtils';
import { attachOysterunCompletedTurnTimelineConsumer } from '../../../oysterun/OysterunCompletedTurnTimelineConsumer.mjs';
import {
  isDocumentWatched,
  WEB_NOTIFICATION_WATCHING_REFRESH_MS,
} from '../../../../../notifications/web-notification-coordination.mjs';
import {
  getSessionChatUrlSessionId,
  resolveInPageNotificationPath,
  resolveSessionReplyNotificationUrl,
} from '../../../../../notifications/notification-open-target.mjs';
import {
  dispatchOysterunWebNotification,
  getOysterunWebNotificationCoordinator,
} from '../../../oysterun/OysterunWebNotifications';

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
  const nativePushRuntime = useOysterunNativePushRuntime();

  useEffect(() => {
    if (!nativePushRuntime) return;
    // P903-I4: passive lifecycle bind only; never auto-pair or prompt OS permission on page mount.
    void ensureOysterunNativePushRegistered();
  }, [nativePushRuntime]);

  return null;
}

function OysterunCompleteMessageNotifications() {
  const mx = useMatrixClient();
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  const capacitorIOSRuntime = isOysterunCapacitorIOSRuntime();
  const capacitorAndroidFCMRuntime = useOysterunCapacitorAndroidFCMRuntime();
  const nativePushRuntime = capacitorIOSRuntime || capacitorAndroidFCMRuntime;
  useOysterunAndroidForegroundRouteSync(`${pathname}${search}${hash}`);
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
    if (nativePushRuntime) return;
    getOysterunWebNotificationCoordinator().setWatchedSession(
      isDocumentWatched(document) ? getSessionChatUrlSessionId(window.location.pathname) : ''
    );
  }, [nativePushRuntime]);

  useEffect(() => {
    if (nativePushRuntime) return undefined;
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
  }, [nativePushRuntime, refreshWatchedSession, pathname]);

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

      if (capacitorAndroidFCMRuntime) {
        // P871-B: FCM-capable Android App presents foreground/background notifications
        // natively in OysterunMessagingService (no Web audio/banner, no iOS local fallback).
        return;
      }

      if (capacitorIOSRuntime) {
        // The App's foreground presentation is native (P403 D2); this is only
        // the local-notification fallback while APNs is not registered.
        void notifyOysterunCompleteMessage(candidate, {
          icon: OYSTERUN_FAVICON_PATH,
          onClick,
        }).catch((err) => {
          // eslint-disable-next-line no-console
          console.warn('Oysterun complete-message notification failed', err);
        });
        return;
      }

      // P870: delegate to the single root unified Web notification pipeline
      // (consistent `reply:<matrixEventId>` claimId & tag, single root audio player,
      // and Host `notification_sound_web_enabled` truth).
      refreshWatchedSession();
      await dispatchOysterunWebNotification({
        kind: 'reply',
        id: candidate.matrixEventId,
        sessionId: candidate.sessionId,
        matrixEventId: candidate.matrixEventId,
        title: candidate.title,
        body: candidate.body,
        url: candidate.url,
        icon: OYSTERUN_FAVICON_PATH,
        onClick,
      });
    },
    [capacitorAndroidFCMRuntime, capacitorIOSRuntime, openNotificationInPage, refreshWatchedSession]
  );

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

  return null;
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
