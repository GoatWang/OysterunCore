import React from 'react';
import { translateHostErrorToUserMessage } from '../../../../../../../host-service/user-error-translation.mjs';

type ProfileTestRequestInit = { method?: string; body?: unknown };

type ProfileTestSessionRow = { session_id: string; session_name?: string; telegram_folder_owner_session_id?: string | null };

type ProfileTestRuntime = {
  chatPath: string;
  request<T>(path: string, init?: ProfileTestRequestInit): Promise<T>;
  sessionRows?: ProfileTestSessionRow[];
  sessionDataListeners?: Set<(view: { session_rows: ProfileTestSessionRow[] }) => void>;
};

declare global {
  /* eslint-disable-next-line vars-on-top, no-var */
  var __p273ProfileTestRuntime: ProfileTestRuntime;
}

export const getOysterunHostSessionChatPath = () => globalThis.__p273ProfileTestRuntime.chatPath;

export const getOysterunHostSessionChatPathForSession = (sessionId: string) =>
  `/app/sessions/${encodeURIComponent(sessionId)}/chat`;

// P343: Session collection rows (the folder Telegram owner) and their live updates.
export const getOysterunSessionDataSnapshot = () => ({
  session_rows: globalThis.__p273ProfileTestRuntime.sessionRows ?? [],
});

export const subscribeOysterunSessionData = (
  listener: (view: { session_rows: ProfileTestSessionRow[] }) => void
) => {
  const runtime = globalThis.__p273ProfileTestRuntime;
  runtime.sessionDataListeners ??= new Set();
  runtime.sessionDataListeners.add(listener);
  return () => runtime.sessionDataListeners?.delete(listener);
};

export const requestOysterunSessionSurface = <T,>(path: string, init?: ProfileTestRequestInit) =>
  globalThis.__p273ProfileTestRuntime.request<T>(path, init);

export const oysterunHostPageErrorText = (
  reason: unknown,
  options?: { isUpload?: boolean; fallback?: string }
) => translateHostErrorToUserMessage(reason, options);

export const profileTestNotices: Array<{ message: string; error: boolean }> = [];

export const showOysterunShellNotice = (
  message: string,
  options?: { error?: boolean }
) => {
  profileTestNotices.push({ message, error: options?.error === true });
};

export function SessionSurfaceStatus() {
  return <div data-testid="session-surface-status" />;
}

// P506 G7: the settings resync hook; a test fires the page's read again.
export const p506SettingsResync: { reload?: () => void; scope?: string; sessionId?: string | null } = {};
export const useOysterunSettingsResync = (scope: string, reload: () => void, sessionId?: string | null) => {
  p506SettingsResync.reload = reload;
  p506SettingsResync.scope = scope;
  p506SettingsResync.sessionId = sessionId ?? null;
};
