import React from 'react';

type LoopTestRuntime = {
  chatPath: string;
  create: (draft: unknown) => Promise<unknown>;
  delete: (id: string) => Promise<void>;
  list: () => Promise<unknown[]>;
  toggle: (id: string, enabled: boolean) => Promise<unknown>;
  update: (id: string, draft: unknown) => Promise<unknown>;
};

const runtime = () =>
  (globalThis as typeof globalThis & { __p273LoopTestRuntime: LoopTestRuntime })
    .__p273LoopTestRuntime;

export const loopTestNotices: Array<{ message: string; error: boolean }> = [];
export const showOysterunShellNotice = (message: string, options?: { error?: boolean }) => {
  loopTestNotices.push({ message, error: options?.error === true });
};

// P550: LoopSurface removes its one error notice before showing a new one or when the error clears.
export const resolveOysterunShellNotice = (_dedupeKey: string) => undefined;

export const getOysterunHostSessionChatPath = () => runtime().chatPath;
export const getOysterunHostSessionIdFromPathname = (pathname: string) =>
  pathname.match(/^\/app\/sessions\/([^/]+)\//)?.[1];
export const listOysterunSessionLoops = () => runtime().list();
export const createOysterunSessionLoop = (draft: unknown) => runtime().create(draft);
export const updateOysterunSessionLoop = (id: string, draft: unknown) =>
  runtime().update(id, draft);
export const setOysterunSessionLoopEnabled = (id: string, enabled: boolean) =>
  runtime().toggle(id, enabled);
export const deleteOysterunSessionLoop = (id: string) => runtime().delete(id);

export const SessionSurfaceStatus = () => <div data-testid="surface-status" />;

// P506 G7: the settings resync hook; a test fires the page's read again.
export const p506SettingsResync: { reload?: () => void; scope?: string; sessionId?: string | null } = {};
export const useOysterunSettingsResync = (scope: string, reload: () => void, sessionId?: string | null) => {
  p506SettingsResync.reload = reload;
  p506SettingsResync.scope = scope;
  p506SettingsResync.sessionId = sessionId ?? null;
};
