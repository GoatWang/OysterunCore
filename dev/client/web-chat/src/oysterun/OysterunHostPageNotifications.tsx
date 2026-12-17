import { useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import NotificationSound from '../../public/sound/notification.ogg';
import { getSettings } from '../app/state/settings';
import { notificationPermission } from '../app/utils/dom';
import { recordBrowserNotificationSoundStatus } from '../../../notifications/browser-notification-capability.mjs';
import {
  playWebNotificationSound,
  webNotificationClaimId,
} from '../../../notifications/web-notification-coordination.mjs';
import { OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH } from '../../../session-data/completed-unread-favicon.mjs';
import {
  bindOysterunIOSLocalNotificationActions,
  showOysterunBrowserNotification,
} from './OysterunCompleteMessageNotification';
import {
  bindOysterunIOSRemotePushNotificationActions,
  isOysterunCapacitorIOSRuntime,
  setOysterunInPageNotificationOpener,
} from './OysterunNotificationRuntime';
import {
  getSessionChatUrlSessionId,
  NOTIFICATION_OPEN_MESSAGE_TYPE,
  resolveInPageNotificationPath,
} from '../../../notifications/notification-open-target.mjs';
import {
  presentOysterunWebNotification,
  subscribeOysterunHostNotificationFeeds,
} from './OysterunWebNotifications';
import { openOysterunAppPath } from './OysterunInAppNavigation';

function isOpenMailItem(mailId: string): boolean {
  return window.location.pathname.replace(/\/$/, '') === `/app/mail/${encodeURIComponent(mailId)}`;
}

/**
 * P403 F on the React-only Host pages (Mail, Web, Explorer and the other
 * standalone surfaces): replies of every Session, Mail and Agent
 * notifications show a banner and play the page sound like the shared Host
 * pages, once across all Oysterun tabs. The open Mail item is not announced.
 * In the App, APNs presents them (P403 D2).
 */
export function OysterunHostPageNotifications(): null {
  const audioRef = useRef<HTMLAudioElement>();
  const navigate = useNavigate();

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

  useEffect(() => {
    setOysterunInPageNotificationOpener(({ sessionId, focusEventId }) =>
      openSessionNotificationInPage(sessionId, focusEventId)
    );
    void bindOysterunIOSLocalNotificationActions();
    void bindOysterunIOSRemotePushNotificationActions();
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
  }, [openSessionNotificationInPage]);

  useEffect(() => {
    if (isOysterunCapacitorIOSRuntime()) return undefined;
    return subscribeOysterunHostNotificationFeeds((notification) => {
      if (/^\/app\/sessions\/[^/]+\/chat\/?$/.test(window.location.pathname)) return;
      if (notification.kind === 'mail' && isOpenMailItem(notification.id)) return;
      const settings = getSettings();
      const claimId = webNotificationClaimId(notification.kind, notification.id);
      void presentOysterunWebNotification({
        claimId,
        sessionId: notification.sessionId,
        bannerEnabled: settings.showNotifications !== false && notificationPermission('granted'),
        soundEnabled: settings.isNotificationSounds !== false,
        playSound: () => {
          audioRef.current ??= new Audio(NotificationSound);
          return playWebNotificationSound(audioRef.current, {
            onStatus: recordBrowserNotificationSoundStatus,
          });
        },
        showBanner: () =>
          showOysterunBrowserNotification({
            title: notification.title,
            body: notification.body,
            tag: claimId,
            icon: OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH,
            data: {
              url: notification.url,
              session_id: notification.sessionId,
              focus_event_id: notification.matrixEventId ?? '',
            },
            onClick: () => {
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
          }),
      });
    });
  }, [openSessionNotificationInPage]);

  return null;
}
