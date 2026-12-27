import React, { useCallback, useEffect, useState } from 'react';
import { OysterunDraftBlockerGuard } from '../../OysterunNavigationBlocker';
import { unsavedChangesQuestion, useOysterunConfirmation } from '../../useOysterunConfirmation';

export type HostPreferencesSubRouteSource = 'folder-picker' | 'voice-input-usage';

export type HostPreferencesDraftHandoff = {
  hostKey: string;
  authEpoch: number;
  source: HostPreferencesSubRouteSource;
  generalDelta: Record<string, unknown>;
  debugDelta: Record<string, unknown>;
  voiceToken: string;
  customAddressDraft: string | null;
  hasUnsavedChanges: boolean;
  activeInSubRoute: boolean;
  returnArmed: boolean;
};

const LEGACY_DRAFT_STORAGE_KEY = 'oysterun_host_preferences_react_draft_v1';
const HOST_PREFERENCES_SELF_PATH = /^\/app\/(?:settings|host-preferences)\/?$/;
const FOLDER_PICKER_PATH = /^\/app\/folder-picker\/?$/;
const VOICE_INPUT_USAGE_PATH = /^\/app\/host-preferences\/voice-input-usage\/?$/;
const UNSAVED_MESSAGE = 'Unsaved changes\n\nChanges you made have not been saved yet.';

// Purely Host-scoped in-memory handoff (never persisted to sessionStorage/localStorage)
// so independent drafts—including secrets like Voice Token—survive folder-picker/usage
// round-trips without ever touching Web Storage, stay guarded while inside sub-routes,
// and are cleared immediately upon confirmed departure, save, or revert.
let activeHandoff: HostPreferencesDraftHandoff | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* ignore subscriber errors */
    }
  }
}

export function clearLegacyHostPreferencesStorageDraft(): void {
  try {
    if (typeof sessionStorage !== 'undefined' && typeof sessionStorage.removeItem === 'function') {
      sessionStorage.removeItem(LEGACY_DRAFT_STORAGE_KEY);
    }
  } catch {
    /* ignore storage errors */
  }
}

export function isHostPreferencesSelfPath(pathname: string): boolean {
  return HOST_PREFERENCES_SELF_PATH.test(pathname);
}

export function isHostPreferencesSubRoutePath(
  source: HostPreferencesSubRouteSource,
  pathname: string
): boolean {
  return source === 'folder-picker'
    ? FOLDER_PICKER_PATH.test(pathname)
    : VOICE_INPUT_USAGE_PATH.test(pathname);
}

export function subscribeHostPreferencesDraftHandoff(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearHostPreferencesDraftHandoff(): void {
  clearLegacyHostPreferencesStorageDraft();
  if (!activeHandoff) return;
  activeHandoff = null;
  notifyListeners();
}

export function clearHostPreferencesDraftHandoffIfNotReturning(
  source: HostPreferencesSubRouteSource
): void {
  if (!activeHandoff) return;
  if (activeHandoff.source === source && !activeHandoff.returnArmed) {
    activeHandoff = null;
    notifyListeners();
  }
}

export function clearHostPreferencesDraftHandoffIfReturning(): void {
  if (!activeHandoff) return;
  if (activeHandoff.returnArmed) {
    activeHandoff = null;
    notifyListeners();
  }
}

export function storeHostPreferencesDraftHandoff(input: {
  hostKey: string;
  authEpoch: number;
  source: HostPreferencesSubRouteSource;
  generalDelta: Record<string, unknown>;
  debugDelta: Record<string, unknown>;
  voiceToken: string;
  customAddressDraft: string | null;
  hasUnsavedChanges: boolean;
}): void {
  clearLegacyHostPreferencesStorageDraft();
  const hasAnyDraft =
    input.hasUnsavedChanges ||
    Object.keys(input.generalDelta).length > 0 ||
    Object.keys(input.debugDelta).length > 0 ||
    Boolean(input.voiceToken) ||
    Boolean(input.customAddressDraft);
  if (!hasAnyDraft) {
    clearHostPreferencesDraftHandoff();
    return;
  }
  activeHandoff = {
    hostKey: input.hostKey,
    authEpoch: input.authEpoch,
    source: input.source,
    generalDelta: { ...input.generalDelta },
    debugDelta: { ...input.debugDelta },
    voiceToken: input.voiceToken,
    customAddressDraft: input.customAddressDraft,
    hasUnsavedChanges: input.hasUnsavedChanges,
    activeInSubRoute: true,
    returnArmed: false,
  };
  notifyListeners();
}

export function hasActiveHostPreferencesSubRouteHandoff(
  source: HostPreferencesSubRouteSource
): boolean {
  return Boolean(
    activeHandoff &&
      activeHandoff.source === source &&
      activeHandoff.activeInSubRoute &&
      activeHandoff.hasUnsavedChanges
  );
}

export function armHostPreferencesDraftReturn(source: HostPreferencesSubRouteSource): void {
  if (!activeHandoff || activeHandoff.source !== source) return;
  if (activeHandoff.returnArmed && !activeHandoff.activeInSubRoute) return;
  activeHandoff = {
    ...activeHandoff,
    activeInSubRoute: false,
    returnArmed: true,
  };
  notifyListeners();
}

export function consumeHostPreferencesDraftHandoff(scope: {
  hostKey: string;
  authEpoch: number;
}): HostPreferencesDraftHandoff | null {
  clearLegacyHostPreferencesStorageDraft();
  const current = activeHandoff;
  activeHandoff = null;
  if (current) notifyListeners();
  if (!current) return null;
  if (!current.returnArmed) return null;
  if (current.hostKey !== scope.hostKey) return null;
  if (current.authEpoch !== scope.authEpoch) return null;
  return current;
}

export function useHostPreferencesSubRouteDraftGuard(
  source: HostPreferencesSubRouteSource,
  enabled: boolean
): {
  active: boolean;
  blocker: React.ReactNode;
  dialog: React.ReactNode;
} {
  const { dialog, ask } = useOysterunConfirmation();
  const [active, setActive] = useState(
    () => enabled && hasActiveHostPreferencesSubRouteHandoff(source)
  );

  useEffect(() => {
    const sync = () => {
      setActive(enabled && hasActiveHostPreferencesSubRouteHandoff(source));
    };
    sync();
    return subscribeHostPreferencesDraftHandoff(sync);
  }, [enabled, source]);

  useEffect(() => {
    if (!active) return undefined;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return undefined;
    }
    const guard = (event: BeforeUnloadEvent) => {
      if (hasActiveHostPreferencesSubRouteHandoff(source)) {
        event.preventDefault();
        event.returnValue = UNSAVED_MESSAGE;
      }
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [active, source]);

  useEffect(
    () => () => {
      if (enabled) clearHostPreferencesDraftHandoffIfNotReturning(source);
    },
    [enabled, source]
  );

  const shouldBlock = useCallback(
    ({ nextLocation }: { nextLocation: { pathname: string } }) => {
      if (!enabled || !hasActiveHostPreferencesSubRouteHandoff(source)) return false;
      if (isHostPreferencesSubRoutePath(source, nextLocation.pathname)) return false;
      if (isHostPreferencesSelfPath(nextLocation.pathname)) {
        armHostPreferencesDraftReturn(source);
        return false;
      }
      return true;
    },
    [enabled, source]
  );

  const confirmLeave = useCallback(() => ask(unsavedChangesQuestion), [ask]);

  return {
    active,
    blocker: enabled ? (
      <OysterunDraftBlockerGuard
        when={shouldBlock}
        confirmLeave={confirmLeave}
        onLeaveConfirmed={clearHostPreferencesDraftHandoff}
      />
    ) : null,
    dialog,
  };
}
