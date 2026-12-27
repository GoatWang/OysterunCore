import { useCallback, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  isDocumentWatched,
  WEB_NOTIFICATION_WATCHING_REFRESH_MS,
} from '../../../notifications/web-notification-coordination.mjs';
import {
  bindOysterunIOSLocalNotificationActions,
} from './OysterunCompleteMessageNotification';
import {
  bindOysterunNativeRemotePushNotificationActions,
  setOysterunInPageNotificationOpener,
} from './OysterunNotificationRuntime';
import {
  useOysterunAndroidForegroundRouteSync,
  useOysterunNativePushRuntime,
} from './useOysterunNativePushRuntime';
import {
  getSessionChatUrlSessionId,
  NOTIFICATION_OPEN_MESSAGE_TYPE,
  resolveInPageNotificationPath,
} from '../../../notifications/notification-open-target.mjs';
import {
  dispatchOysterunWebNotification,
  getOysterunWebNotificationAudioPlayer,
  getOysterunWebNotificationCoordinator,
  startOysterunNotificationPreferencesSync,
  subscribeOysterunHostNotificationFeeds,
} from './OysterunWebNotifications';
import { getOysterunBootstrappedHostSessionId } from './OysterunHostClient';
import { openOysterunAppPath } from './OysterunInAppNavigation';

function watchedMailIdFromPathname(pathname: string): string {
  const match = /^\/app\/mail\/([^/]+)\/?$/.exec(pathname);
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return match[1].trim();
  }
}

/**
 * P403 F / P870 root notification coordinator mounted once at OysterunUnifiedAppRoot:
 * - Syncs Host notification sound preferences (`notification_sound_web_enabled` &
 *   `notification_sound_app_enabled`) once at root and live via Host settings push.
 * - Owns the single root cross-browser audio player lifecycle (first-gesture unlock
 *   + wake health check) and cross-tab watched Mail tracking.
 * - Subscribes once to the three Host notification feeds on Web and routes every
 *   alert through the single unified notification pipeline (`dispatchOysterunWebNotification`),
 *   eliminating Retained Chat duplicate delivery and tag mismatches.
 * - In the iOS App, APNs presents remote notifications (P403 D2); only Host sound
 *   preferences and tap-action handlers run here (zero unnecessary reply/agent WS).
 */
export function OysterunHostPageNotifications(): null {
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  const nativePushRuntime = useOysterunNativePushRuntime();
  useOysterunAndroidForegroundRouteSync(`${pathname}${search}${hash}`);

  // The root owns notification navigation on every warm /app route. If a Chat
  // client is retained, navigate() is intercepted by ClientRoot and completed
  // through transitionToSession; a cold standalone page mounts Chat in-place.
  const openSessionNotificationInPage = useCallback(
    (sessionId: string, focusEventId: string): boolean => {
      const path = resolveInPageNotificationPath({
        // A retained Chat client may keep its binding while the Router shows
        // Sessions or another Host page. Only the visible Chat route counts as
        // already open; otherwise the notification must navigate back to Chat.
        currentSessionId: getSessionChatUrlSessionId(window.location.href, window.location.origin),
        sessionId,
        focusEventId,
      });
      if (path) navigate(path);
      // A notification for the already-open Session may have no focus event;
      // that is a handled no-op, not a reason to reload the document.
      return Boolean(sessionId.trim());
    },
    [navigate]
  );

  // Sync Host notification sound preferences (Web + iOS local fallback) once at root.
  useEffect(() => startOysterunNotificationPreferencesSync(), []);

  useEffect(() => {
    setOysterunInPageNotificationOpener(({ sessionId, focusEventId }) =>
      openSessionNotificationInPage(sessionId, focusEventId)
    );
    void bindOysterunIOSLocalNotificationActions();
    void bindOysterunNativeRemotePushNotificationActions();
    const serviceWorker = 'serviceWorker' in navigator ? navigator.serviceWorker : undefined;
    const onMessage = (event: MessageEvent) => {
      const data = event.data ?? {};
      if (data.type !== NOTIFICATION_OPEN_MESSAGE_TYPE) return;
      openSessionNotificationInPage(
        typeof data.session_id === 'string' ? data.session_id : '',
        typeof data.focus_event_id === 'string' ? data.focus_event_id : ''
      );
    };
    serviceWorker?.addEventListener('message', onMessage);
    return () => {
      setOysterunInPageNotificationOpener(undefined);
      serviceWorker?.removeEventListener('message', onMessage);
    };
  }, [openSessionNotificationInPage, nativePushRuntime]);

  // Single root audio player lifecycle (first gesture unlock + wake health check).
  // P871-B: disabled on iOS App and confirmed operational FCM Android App (native push owns sound/banners).
  useEffect(() => {
    if (nativePushRuntime) return undefined;
    return getOysterunWebNotificationAudioPlayer().bindLifecycle();
  }, [nativePushRuntime]);

  // Cross-tab watched Mail tracking so viewing a Mail item suppresses its alert across all tabs.
  useEffect(() => {
    if (nativePushRuntime) return undefined;
    const coordinator = getOysterunWebNotificationCoordinator();
    const refreshWatchedMail = () => {
      coordinator.setWatchedMail(
        isDocumentWatched(document) ? watchedMailIdFromPathname(window.location.pathname) : ''
      );
    };
    const clear = () => coordinator.setWatchedMail('');
    refreshWatchedMail();
    const timer = window.setInterval(refreshWatchedMail, WEB_NOTIFICATION_WATCHING_REFRESH_MS);
    window.addEventListener('focus', refreshWatchedMail);
    window.addEventListener('blur', clear);
    window.addEventListener('pagehide', clear);
    document.addEventListener('visibilitychange', refreshWatchedMail);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWatchedMail);
      window.removeEventListener('blur', clear);
      window.removeEventListener('pagehide', clear);
      document.removeEventListener('visibilitychange', refreshWatchedMail);
      clear();
    };
  }, [nativePushRuntime, pathname]);

  // Single root Host notification feed subscription for Web presentation.
  useEffect(() => {
    if (nativePushRuntime) return undefined;
    return subscribeOysterunHostNotificationFeeds((notification) => {
      // When actively on the matching Session's Chat route, its Matrix timeline
      // releases the reply with per-Session policy checks; avoid redundant work here.
      if (
        notification.kind === 'reply' &&
        /^\/app\/sessions\/[^/]+\/chat\/?$/.test(window.location.pathname) &&
        notification.sessionId === getOysterunBootstrappedHostSessionId()
      ) {
        return;
      }
      void dispatchOysterunWebNotification({
        kind: notification.kind,
        id: notification.id,
        sessionId: notification.sessionId,
        mailId: notification.kind === 'mail' ? notification.id : '',
        matrixEventId: notification.matrixEventId ?? '',
        title: notification.title,
        body: notification.body,
        url: notification.url,
        onClick: () => {
          if (window.closed) return;
          window.focus();
          if (notification.kind === 'reply') {
            openSessionNotificationInPage(
              notification.sessionId,
              notification.matrixEventId ?? ''
            );
          } else {
            openOysterunAppPath(notification.url);
          }
        },
      });
    });
  }, [nativePushRuntime, openSessionNotificationInPage]);

  return null;
}
