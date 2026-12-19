import React, { useEffect, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { requestOysterunSessionSurface } from './OysterunHostClient';

// beta.32 OYSTERUN_UPDATE_AUTOMATIC_CHECK_DELAY_MS.
const AUTOMATIC_CHECK_DELAY_MS = 7000;
// beta.32 served these pages from the Host document whose authenticated entry
// (showAuthenticatedAppState) scheduled the automatic update check. Chat and
// the other pages were a separate document without it. Entering these pages
// stands for that document load; leaving them stands for its unload.
const HOST_DOCUMENT_PAGE =
  /^\/app\/(?:sessions|session-setup|settings|scheduler|usage|folder-sessions|host-preferences\/voice-input-usage)\/?$/;

export type OysterunAutomaticUpdateResult = Record<string, unknown> & {
  should_notify?: boolean;
  newest_version?: string | null;
  latest_version?: string | null;
};

let reminderVersion = '';
const reminderListeners = new Set<() => void>();
const resultListeners = new Set<(update: OysterunAutomaticUpdateResult) => void>();

function setReminderVersion(version: string): void {
  if (version === reminderVersion) return;
  reminderVersion = version;
  reminderListeners.forEach((listener) => listener());
}

function subscribeReminder(listener: () => void): () => void {
  reminderListeners.add(listener);
  return () => {
    reminderListeners.delete(listener);
  };
}

/** beta.32 feeds every automatic result into Host Preferences ("Last checked automatic"). */
export function subscribeOysterunAutomaticUpdateResult(
  listener: (update: OysterunAutomaticUpdateResult) => void
): () => void {
  resultListeners.add(listener);
  return () => {
    resultListeners.delete(listener);
  };
}

/** beta.32 dismissOysterunUpdateReminder. */
export function dismissOysterunUpdateReminder(): void {
  setReminderVersion('');
}

// beta.32 runAutomaticOysterunUpdateCheck; the Host enforces the cooldown.
async function runAutomaticUpdateCheck(isCurrent: () => boolean): Promise<void> {
  try {
    const data = await requestOysterunSessionSurface<OysterunAutomaticUpdateResult>(
      '/admin/update-check',
      { method: 'POST', body: JSON.stringify({ source: 'automatic' }) }
    );
    if (!isCurrent()) return;
    resultListeners.forEach((listener) => listener(data));
    if (data.should_notify === true) {
      setReminderVersion(String(data.newest_version || data.latest_version || '').trim());
    }
  } catch (reason) {
    console.warn('Automatic Oysterun update check failed', reason);
  }
}

/**
 * beta.32 scheduleAutomaticOysterunUpdateCheck: one check 7 s after the Host
 * pages open. The app unmounts on logout, which clears the timer and the
 * reminder like beta.32 showRealLoginFormState.
 */
export function OysterunAutomaticUpdateCheck(): null {
  const { pathname } = useLocation();
  const hostDocumentPage = HOST_DOCUMENT_PAGE.test(pathname);
  useEffect(() => {
    if (!hostDocumentPage) return undefined;
    let current = true;
    const timer = window.setTimeout(() => {
      runAutomaticUpdateCheck(() => current).catch(() => undefined);
    }, AUTOMATIC_CHECK_DELAY_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
      dismissOysterunUpdateReminder();
    };
  }, [hostDocumentPage]);
  return null;
}

/** beta.32 UpdateReminderBox, the first row of the Host page notification region. */
export function OysterunUpdateReminderBox() {
  const navigate = useNavigate();
  const version = useSyncExternalStore(subscribeReminder, () => reminderVersion);
  if (!version) return null;
  return (
    <div
      id="update-reminder-box"
      className="session-notification-row update-reminder-box"
      role="status"
      aria-live="polite"
      data-session-notification-kind="update_available"
      data-session-notification-order="10"
    >
      <div className="session-notification-copy update-reminder-copy">
        <strong id="update-reminder-title">Oysterun update available</strong>
        <p id="update-reminder-body">{`Oysterun ${version} is available.`}</p>
      </div>
      <div className="session-notification-actions update-reminder-actions">
        <button
          className="btn-ghost btn-compact"
          type="button"
          id="update-reminder-not-now-btn"
          onClick={dismissOysterunUpdateReminder}
        >
          Not now
        </button>
        <button
          className="btn-primary btn-compact"
          type="button"
          id="update-reminder-host-preferences-btn"
          onClick={() => {
            dismissOysterunUpdateReminder();
            navigate('/app/settings#host-preferences-update-section');
          }}
        >
          Host Preferences
        </button>
        <button
          className="icon-btn session-notification-close update-reminder-close"
          type="button"
          id="update-reminder-close-btn"
          aria-label="Dismiss update reminder"
          onClick={dismissOysterunUpdateReminder}
        >
          ×
        </button>
      </div>
    </div>
  );
}
