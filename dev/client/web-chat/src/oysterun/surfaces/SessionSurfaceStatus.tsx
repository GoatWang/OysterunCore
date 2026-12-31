import React, { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  getManagedHostConnectionStatus,
  subscribeManagedHostConnectionStatus,
} from '../../../../connectivity/managed-host-browser.mjs';
import {
  connectionFeedbackPresentation,
  createHostConnectionFeedbackController,
  hostPageConnectionStatus,
  normalizeHostConnectionStatus,
} from '../../../../connectivity/host-connection-feedback.mjs';
import { requestOysterunSessionSurface } from '../OysterunHostClient';
import {
  getOysterunNativePushAdapter,
  getOysterunPushReconciliationSnapshot,
  isOysterunNativePushEligibleForCurrentHost,
  isOysterunNativePushRegistered,
  isOysterunNativePushRuntime,
  requestOysterunNativePushRegistrationFromUser,
  subscribeOysterunPushReconciliation,
} from '../OysterunNotificationRuntime';
import { showOysterunShellNotice } from '../OysterunShellNotice';
import { oysterunTranslateUserError } from '../oysterunUserError';

import './SessionSurfaceStatus.css';

type ConnectionPresentation = {
  visible: boolean;
  state: string;
  label: string;
  qualifier: string;
};

// P547: "Not now" is remembered in this browser, so the prompt is not asked again on every page load. Notifications
// can still be turned on in the browser's own site settings; the × close only hides the prompt for this view.
export const OYSTERUN_NOTIFICATION_PROMPT_NOT_NOW_KEY = 'oysterun.notification_prompt.not_now';
const notificationPromptDeclined = () =>
  window.localStorage?.getItem(OYSTERUN_NOTIFICATION_PROMPT_NOT_NOW_KEY) === '1';
const readNotificationPermission = (): 'default' | 'denied' | 'granted' | 'unsupported' =>
  'Notification' in window ? window.Notification.permission : 'unsupported';

export function SessionSurfaceStatus({
  appearance = "session",
  leadingNotification,
}: {
  appearance?: "session" | "original";
  // beta.32 Host pages: the update reminder row comes before the permission prompt.
  leadingNotification?: ReactNode;
} = {}) {
  const original = appearance === "original";
  const originalNotificationRegionRef = useRef<HTMLDivElement | null>(null);
  const nativePushAdapter = getOysterunNativePushAdapter();
  const nativePush = isOysterunNativePushRuntime();
  const [connection, setConnection] = useState<ConnectionPresentation>(() =>
    connectionFeedbackPresentation({
      signal: normalizeHostConnectionStatus(hostPageConnectionStatus(getManagedHostConnectionStatus())),
    })
  );
  const [notificationPermission, setNotificationPermission] = useState(readNotificationPermission);
  const [notificationPromptVisible, setNotificationPromptVisible] = useState(
    () => !notificationPromptDeclined() &&
      (nativePush ? !isOysterunNativePushRegistered() : readNotificationPermission() === 'default')
  );
  const [notificationPending, setNotificationPending] = useState(false);
  const [nativePushConfigured, setNativePushConfigured] = useState(false);
  const [nativePushRegistered, setNativePushRegistered] = useState(
    isOysterunNativePushRegistered
  );
  const [nativePushEligible, setNativePushEligible] = useState(
    isOysterunNativePushEligibleForCurrentHost
  );

  useEffect(() => {
    const controller = createHostConnectionFeedbackController({ onPresentation: setConnection });
    const unsubscribe = subscribeManagedHostConnectionStatus((status: Record<string, unknown>) => {
      // R1027-OW21: the Host page's own connection state only.
      controller.handleStatus(hostPageConnectionStatus(status));
    });
    return () => {
      unsubscribe();
      controller.close();
    };
  }, []);

  useEffect(() => {
    if (!nativePush) return undefined;
    let active = true;
    void requestOysterunSessionSurface<{ config?: { enabled?: boolean; cloud_delivery?: boolean } }>('/devices/push/status')
      .then((status) => {
        if (!active) return;
        setNativePushConfigured(status.config?.enabled === true);
      })
      .catch(() => {
        if (active) setNativePushConfigured(false);
      });
    const refresh = () => {
      if (!active) return;
      const registered = isOysterunNativePushRegistered()
        || getOysterunPushReconciliationSnapshot().state === 'registered';
      const eligible = isOysterunNativePushEligibleForCurrentHost();
      setNativePushRegistered(registered);
      setNativePushEligible(eligible);
      if (registered || !eligible) setNotificationPromptVisible(false);
    };
    const unsubscribe = subscribeOysterunPushReconciliation(refresh);
    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [nativePush]);

  useLayoutEffect(() => {
    if (!original) return undefined;
    const region = originalNotificationRegionRef.current;
    if (!region) return undefined;
    let frame = 0;
    const syncNoticeOffset = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        if (region.childElementCount === 0) {
          document.body.style.removeProperty('--oysterun-header-prompts-bottom');
          return;
        }
        const bottom = Math.ceil(region.getBoundingClientRect().bottom) + 12;
        document.body.style.setProperty('--oysterun-header-prompts-bottom', `${bottom}px`);
      });
    };
    const resizeObserver = new ResizeObserver(syncNoticeOffset);
    const mutationObserver = new MutationObserver(syncNoticeOffset);
    resizeObserver.observe(region);
    mutationObserver.observe(region, { childList: true });
    window.addEventListener('resize', syncNoticeOffset);
    syncNoticeOffset();
    return () => {
      window.cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener('resize', syncNoticeOffset);
      document.body.style.removeProperty('--oysterun-header-prompts-bottom');
    };
  }, [original]);

  const requestNotifications = async () => {
    if (nativePush) {
      setNotificationPending(true);
      try {
        const registered = await requestOysterunNativePushRegistrationFromUser();
        setNativePushRegistered(registered);
        if (registered) {
          showOysterunShellNotice('Notifications enabled');
        } else {
          // P825 H30 (Owner Tweak 5b = A): distinguish native permission denial from Cloud/registration/throttle failure.
          const snapshot = getOysterunPushReconciliationSnapshot();
          if (snapshot.cloudStatus === 'permission_denied') {
            showOysterunShellNotice(
              `Notifications are not enabled. Allow notifications in ${nativePushAdapter?.settingsLabel ?? 'device Settings'} to receive alerts.`,
              { error: true }
            );
          } else {
            const detail = snapshot.lastError
              ? oysterunTranslateUserError(snapshot.lastError, {
                  isUpload: false,
                  fallback: "Couldn't enable notifications right now. Try again.",
                })
              : "Couldn't enable notifications right now. Try again.";
            showOysterunShellNotice(detail, { error: true });
          }
        }
      } catch (reason) {
        showOysterunShellNotice(
          oysterunTranslateUserError(reason, {
            isUpload: false,
            fallback: "Couldn't enable notifications right now. Try again.",
          }),
          { error: true }
        );
      } finally {
        setNotificationPending(false);
        setNotificationPromptVisible(false);
      }
      return;
    }
    if (window.isSecureContext === false) {
      const status = getManagedHostConnectionStatus();
      const managedOrigin =
        typeof status?.origin === 'string' && /^https:\/\//i.test(status.origin) ? status.origin : '';
      showOysterunShellNotice(
        managedOrigin
          ? `Browser notifications require an HTTPS address. Open ${managedOrigin} instead.`
          : 'Browser notifications require an HTTPS address (or localhost).',
        { error: true }
      );
      setNotificationPromptVisible(false);
      return;
    }
    if (!('Notification' in window)) return;
    setNotificationPending(true);
    try {
      const permission = await window.Notification.requestPermission();
      setNotificationPermission(permission);
      setNotificationPromptVisible(false);
    } finally {
      setNotificationPending(false);
    }
  };

  const renderNotificationPrompt = () => (
        <section className={original ? "session-notification-row notification-permission-prompt" : "oysterun-session-notification"} role="status" aria-live="polite">
          <div className={original ? "session-notification-copy notification-permission-prompt-copy" : "oysterun-session-notification-copy"}>
            <strong>
              {nativePush
                ? nativePushAdapter?.platform === 'android'
                  ? 'Enable Oysterun Android notifications?'
                  : 'Enable Oysterun iPhone notifications?'
                : 'Enable Oysterun notifications?'}
            </strong>
            <p>
              {nativePush
                ? nativePushAdapter?.platform === 'android'
                  ? 'Oysterun can notify this Android device when assistant replies complete, even when the app is backgrounded.'
                  : 'Oysterun can notify this iPhone when assistant replies complete, even when the app is backgrounded.'
                : 'Oysterun can notify this browser when replies, schedules, mail, or agent work need attention.'}
            </p>
          </div>
          <div className={original ? "session-notification-actions notification-permission-prompt-actions" : "oysterun-session-notification-actions"}>
            <button
              className={original ? "btn-ghost btn-compact" : undefined}
              type="button"
              onClick={() => {
                window.localStorage?.setItem(OYSTERUN_NOTIFICATION_PROMPT_NOT_NOW_KEY, '1');
                setNotificationPromptVisible(false);
              }}
            >
              Not now
            </button>
            <button
              className={original ? "btn-primary btn-compact" : "oysterun-session-notification-enable"}
              type="button"
              disabled={notificationPending}
              onClick={() => requestNotifications().catch(() => setNotificationPending(false))}
            >
              {notificationPending ? 'Opening...' : 'Enable'}
            </button>
            <button
              className={original ? "icon-btn session-notification-close notification-permission-prompt-close" : "oysterun-session-notification-close"}
              type="button"
              aria-label="Dismiss notification prompt"
              onClick={() => setNotificationPromptVisible(false)}
            >
              ×
            </button>
          </div>
        </section>
  );

  const notificationPromptShown = nativePush
    ? notificationPromptVisible && nativePushConfigured && nativePushEligible && !nativePushRegistered
    : notificationPromptVisible && notificationPermission === 'default';

  return (
    <>
      {connection.visible ? (
        <div
          className={original ? `dashboard-connection-status ${connection.state}` : `oysterun-session-connection oysterun-session-connection-${connection.state}`}
          data-connection-state={connection.state}
          role="status"
        >
          <span className={original ? "dashboard-connection-status-dot" : "oysterun-session-connection-dot"} aria-hidden="true" />
          <strong>{connection.label}</strong>
          {connection.qualifier ? <span id={original ? "dashboard-connection-status-qualifier" : undefined}>{connection.qualifier}</span> : null}
        </div>
      ) : null}
      {original && <div ref={originalNotificationRegionRef} className="session-notification-region">{leadingNotification}{notificationPromptShown ? renderNotificationPrompt() : null}</div>}
      {!original && notificationPromptShown ? (
        renderNotificationPrompt()
      ) : null}
    </>
  );
}
