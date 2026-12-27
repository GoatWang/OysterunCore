import { useCallback, useEffect, useRef, useState } from 'react';
import {
  oysterunHostPageErrorText,
  requestOysterunSessionSurface,
} from '../../OysterunHostClient';
import { showOysterunShellNotice } from '../../OysterunShellNotice';

// P879 Q9-1 / Q9-4 (§04.3): Dedicated Mac login auto-start preference hook.
// Completely independent of HostPreferencesSurface's general Save/draft/baseline
// pipeline so toggling Mac login saves immediately without submitting, clearing,
// or resetting any other unsaved drafts, and without restarting the active Core.

export type MacLoginEffectiveStatus =
  | 'active'
  | 'inactive'
  | 'pending_approval'
  | 'denied'
  | 'unknown';

export type MacLoginPreferenceSnapshot = {
  host_key: string;
  enabled: boolean | null;
  source?: string;
  revision: number;
  etag?: string | null;
  service_installed?: boolean;
  registration: 'registered' | 'not_registered' | 'unknown';
  approval: 'approved' | 'requires_approval' | 'denied' | 'unknown';
  effective: MacLoginEffectiveStatus;
  reason?: string | null;
  observed_generation?: number;
  host_running?: boolean;
  saved?: boolean;
  warning?: string;
};

export type UseMacLoginPreferenceResult = {
  supported: boolean;
  loaded: boolean;
  loading: boolean;
  saving: boolean;
  unknown: boolean;
  enabled: boolean;
  indeterminate: boolean;
  snapshot: MacLoginPreferenceSnapshot | null;
  inlineStatusText: string;
  inlineStatusWarning: boolean;
  toggle: (nextEnabled: boolean) => Promise<void>;
  refresh: () => Promise<void>;
};

function makeIdempotencyKey(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `maclogin-${rand}`;
}

function getHttpStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const status = (error as { status?: unknown; statusCode?: unknown }).status
    ?? (error as { statusCode?: unknown }).statusCode;
  return typeof status === 'number' && Number.isFinite(status) ? status : null;
}

function sanitizeMacLoginUserText(
  raw: unknown,
  fallback = 'Saved preference, but macOS login registration could not be updated on this Mac.'
): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  const withoutUrls = text.replace(/\bhttps?:\/\/[^\s'"<>)]+/gi, ' ');
  if (
    /\bE(?:ACCES|AGAIN|BADF|BUSY|DEADLK|EXIST|FAULT|FBIG|ILSEQ|INVAL|IO|ISDIR|LOOP|MFILE|MLINK|NAMETOOLONG|NFILE|NOENT|NOLCK|NOMEM|NOSPC|NOTDIR|NOTEMPTY|NOTSUP|OPNOTSUPP|PERM|PIPE|RANGE|ROFS|SPIPE|SRCH|STALE|TXTBSY|XDEV)\b/.test(
      withoutUrls
    ) ||
    /\bE[A-Z][A-Z0-9_]{1,15}\s*:/.test(withoutUrls) ||
    /(?:^|[\s'"(=,:])(?:~\/|\/[A-Za-z0-9._-]+\/[A-Za-z0-9._~/@+-]*)/.test(withoutUrls) ||
    /(?:^|[\s'"(=,:])\/(?:Users|private|var|tmp|Library|Applications|opt|usr|Volumes|etc|System|Network|bin|sbin|dev|home|root|mnt|proc|sys)(?:\/|[\s'".,):;]|$)/.test(
      withoutUrls
    ) ||
    /[A-Za-z]:\\/.test(withoutUrls) ||
    /\b(?:mkdir|open|unlink|rename|rmdir|chmod|chown|stat|lstat|realpath|symlink|readlink|writeFile|readFile|copyFile|scandir|fsync)\b\s*['"`~\/]/i.test(
      withoutUrls
    )
  ) {
    return fallback;
  }
  return text;
}

function deriveInlineStatus(
  snapshot: MacLoginPreferenceSnapshot | null,
  saving: boolean,
  unknown: boolean
): { text: string; warning: boolean } {
  if (saving) {
    return { text: 'Saving…', warning: false };
  }
  if (unknown) {
    return {
      text: 'Could not confirm whether the change was saved. Reloaded status may still be updating.',
      warning: true,
    };
  }
  if (!snapshot) return { text: '', warning: false };
  if (snapshot.warning) {
    return { text: sanitizeMacLoginUserText(snapshot.warning), warning: true };
  }
  if (snapshot.enabled === null) {
    return {
      text: 'Existing Mac login preference could not be determined automatically. Toggle to set explicitly.',
      warning: false,
    };
  }
  if (snapshot.approval === 'denied' || snapshot.effective === 'denied') {
    return {
      text: 'Saved, but disabled in macOS Login Items on this Mac. Allow Oysterun in System Settings to activate.',
      warning: true,
    };
  }
  if (
    snapshot.enabled === true &&
    (snapshot.approval === 'requires_approval' || snapshot.effective === 'pending_approval')
  ) {
    return {
      text: 'Saved. macOS approval is still required on this Mac before automatic login start takes effect.',
      warning: false,
    };
  }
  if (snapshot.enabled === true && snapshot.effective === 'unknown') {
    return {
      text: 'Saved, but macOS login approval status could not be verified.',
      warning: false,
    };
  }
  // Normal active or inactive states show ZERO always-visible helper text (Q9-1 approved UI).
  return { text: '', warning: false };
}

export function useMacLoginPreference({
  supported,
  hostScopeKey,
}: {
  supported: boolean;
  hostScopeKey: string;
}): UseMacLoginPreferenceResult {
  const [snapshot, setSnapshot] = useState<MacLoginPreferenceSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unknown, setUnknown] = useState(false);

  const scopeRef = useRef(hostScopeKey);
  const reqSeqRef = useRef(0);
  const writeSeqRef = useRef(0);
  const snapshotRef = useRef<MacLoginPreferenceSnapshot | null>(null);
  snapshotRef.current = snapshot;

  const refresh = useCallback(async () => {
    if (!supported) return;
    const seq = ++reqSeqRef.current;
    const writeFloor = writeSeqRef.current;
    const targetScope = scopeRef.current;
    setLoading(true);
    try {
      const data = await requestOysterunSessionSurface<MacLoginPreferenceSnapshot>(
        '/dev/preferences/mac-login',
        { method: 'GET', cache: 'no-store' }
      );
      // Discard stale GETs from an older Host scope or started before a newer PUT (§04.3).
      if (
        scopeRef.current !== targetScope ||
        reqSeqRef.current !== seq ||
        writeSeqRef.current !== writeFloor
      ) {
        return;
      }
      if (data && typeof data === 'object') {
        setSnapshot(data);
        setLoaded(true);
        setUnknown(false);
      }
    } catch {
      if (scopeRef.current !== targetScope || reqSeqRef.current !== seq) return;
      setLoaded(true);
    } finally {
      if (scopeRef.current === targetScope && reqSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [supported]);

  useEffect(() => {
    scopeRef.current = hostScopeKey;
    reqSeqRef.current += 1;
    writeSeqRef.current += 1;
    setSnapshot(null);
    setLoaded(false);
    setSaving(false);
    setUnknown(false);
    if (supported) {
      void refresh();
    }
  }, [supported, hostScopeKey, refresh]);

  const toggle = useCallback(
    async (nextEnabled: boolean) => {
      if (!supported || saving) return;
      const targetScope = scopeRef.current;
      const writeSeq = ++writeSeqRef.current;
      const prior = snapshotRef.current;
      const headers: Record<string, string> = {
        'Idempotency-Key': makeIdempotencyKey(),
      };
      if (prior?.etag) {
        headers['If-Match'] = prior.etag;
      }
      setSaving(true);
      setUnknown(false);
      try {
        const result = await requestOysterunSessionSurface<MacLoginPreferenceSnapshot>(
          '/dev/preferences/mac-login',
          {
            method: 'PUT',
            headers,
            body: JSON.stringify({ enabled: nextEnabled }),
          }
        );
        if (scopeRef.current !== targetScope || writeSeqRef.current !== writeSeq) return;
        if (result && typeof result === 'object') {
          setSnapshot(result);
          setLoaded(true);
          setUnknown(false);
          if (result.warning) {
            showOysterunShellNotice(sanitizeMacLoginUserText(result.warning), { error: true });
          }
        }
      } catch (reason) {
        if (scopeRef.current !== targetScope || writeSeqRef.current !== writeSeq) return;
        const status = getHttpStatus(reason);
        const msg = sanitizeMacLoginUserText(
          oysterunHostPageErrorText(reason, {
            fallback: "Couldn't update Mac login preference.",
          }),
          "Couldn't update Mac login preference."
        );
        showOysterunShellNotice(msg, { error: true });
        if (status === 412) {
          // Stale revision: re-read authoritative Host state without overwriting.
          void refresh();
        } else if (status !== null && status >= 400 && status < 500) {
          // Confirmed pre-write rejection: preserve prior confirmed value.
          setUnknown(false);
        } else {
          // Unknown outcome (network drop / timeout / 5xx): mark unverified & reconcile by fresh GET.
          setUnknown(true);
          void refresh();
        }
      } finally {
        if (scopeRef.current === targetScope && writeSeqRef.current === writeSeq) {
          setSaving(false);
        }
      }
    },
    [supported, saving, refresh]
  );

  const inline = deriveInlineStatus(snapshot, saving, unknown);
  return {
    supported,
    loaded,
    loading,
    saving,
    unknown,
    enabled: snapshot?.enabled === true,
    indeterminate: snapshot?.enabled === null,
    snapshot,
    inlineStatusText: inline.text,
    inlineStatusWarning: inline.warning,
    toggle,
    refresh,
  };
}
