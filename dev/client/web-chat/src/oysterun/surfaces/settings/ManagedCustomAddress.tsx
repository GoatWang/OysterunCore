import React, { useCallback, useEffect, useRef, useState } from 'react';
import { requestOysterunSessionSurface } from '../../OysterunHostClient';
import { getOysterunAppStartPageUrl, isOysterunNativeApp } from '../../device/OysterunDevice';
import { oysterunTranslateUserError } from '../../oysterunUserError';
import { showOysterunShellNotice } from '../../OysterunShellNotice';

// P484: a custom Managed address (<name>.<managed domain>) as a second name of this Host's route, next to the
// permanent h-<token> address (Owner answers 1-6). Cloud is the authority for the name rules; the page pre-checks
// the format and asks Cloud (through this Host) whether a name is free.

export const CUSTOM_ADDRESS_WARNING =
  'Apps paired with your Host identity can follow a rename. Older Apps paired only with the old name may need to scan the QR again. Shared links keep the old address.';
export const CUSTOM_ADDRESS_UNAVAILABLE =
  'Custom address is temporarily unavailable because Oysterun Cloud cannot be reached.';
// P574: a Cloud released before P484 has no custom-name API; the Host passes on its 404.
export const CUSTOM_ADDRESS_NOT_SUPPORTED = 'Custom addresses are not available on this Oysterun service yet.';
const PROBE_PATH = '/app/chat-assets/public/android/android-chrome-192x192.png';
const SWITCH_PROBE_INTERVAL_MS = 1500;
const SWITCH_PROBE_LIMIT_MS = 90_000;

export type CustomNameState = {
  managed_endpoint: string;
  custom_name: string | null;
  custom_hostname: string | null;
  custom_endpoint: string | null;
  public_endpoint: string;
  next_change_at: string | null;
  changed?: boolean;
  reconnect_required?: boolean;
};
type Availability = {
  name: string;
  endpoint: string;
  available: boolean;
  code: string | null;
  current: boolean;
  held_by_this_host: boolean;
};
type SwitchTo = { origin: string; handoff: { code: string; target_path: string } | null } | null;

const FORMAT_MESSAGES: Record<string, string> = {
  custom_name_too_short: 'Use at least 3 characters.',
  custom_name_too_long: 'Use at most 32 characters.',
  custom_name_invalid_characters: 'Use only lowercase letters, numbers and hyphens.',
  custom_name_must_start_with_letter: 'Start with a letter.',
  custom_name_trailing_hyphen: 'Do not end with a hyphen.',
  custom_name_double_hyphen: 'Do not use two hyphens in a row.',
  custom_name_reserved_prefix: 'Names cannot start with "h-".',
  custom_name_taken: 'Name already taken.',
};

/** Cloud's format rules, so the page can explain a bad name before asking (Cloud stays the authority). */
export function customNameFormatCode(name: string): string | null {
  if (name.length < 3) return 'custom_name_too_short';
  if (name.length > 32) return 'custom_name_too_long';
  if (!/^[a-z0-9-]+$/.test(name)) return 'custom_name_invalid_characters';
  if (!/^[a-z]/.test(name)) return 'custom_name_must_start_with_letter';
  if (name.endsWith('-')) return 'custom_name_trailing_hyphen';
  if (name.includes('--')) return 'custom_name_double_hyphen';
  if (name.startsWith('h-')) return 'custom_name_reserved_prefix';
  return null;
}

export function customNameMessage(code: string | null | undefined, nextChangeAt?: string | null): string {
  if (code === 'custom_name_change_limited') {
    return nextChangeAt
      ? `You can change it again after ${new Date(nextChangeAt).toLocaleString()}.`
      : 'You can change it again later.';
  }
  if (code === 'cloud_unreachable') return CUSTOM_ADDRESS_UNAVAILABLE;
  if (code === 'connectivity_route_suspended') return 'This Host’s Managed route is suspended.';
  if (code === 'connectivity_route_not_found' || code === 'managed_endpoint_unavailable') {
    return 'A custom address needs a Ready Oysterun Managed Endpoint.';
  }
  return (code && FORMAT_MESSAGES[code]) || 'The custom address could not be changed.';
}

export function managedDomainOf(endpoint: string): string {
  try {
    return new URL(endpoint).hostname.split('.').slice(1).join('.');
  } catch {
    return '';
  }
}

const KNOWN_CLOUD_CUSTOM_NAME_CODES = new Set([
  'custom_name_unsupported',
  'custom_name_taken',
  'custom_name_change_limited',
  'connectivity_route_suspended',
  'connectivity_route_not_found',
  'cloud_unreachable',
  'managed_endpoint_unavailable',
  ...Object.keys(FORMAT_MESSAGES),
]);

function errorCode(reason: unknown): string | null {
  const { status, data } =
    (reason as { status?: unknown; data?: { error?: unknown; code?: unknown; error_code?: unknown } } | null) || {};
  const rawCode =
    (typeof data?.code === 'string' && data.code.trim()) ||
    (typeof data?.error_code === 'string' && data.error_code.trim()) ||
    (typeof data?.error === 'string' && data.error.trim()) ||
    null;
  if (status === 404 && rawCode !== 'connectivity_route_not_found') return 'custom_name_unsupported';
  if (rawCode && KNOWN_CLOUD_CUSTOM_NAME_CODES.has(rawCode)) return rawCode;
  return null;
}

function formatCustomAddressError(reason: unknown, nextChangeAt?: string | null): string {
  const code = errorCode(reason);
  if (code === 'custom_name_unsupported') return CUSTOM_ADDRESS_NOT_SUPPORTED;
  if (code) return customNameMessage(code, nextChangeAt);
  return oysterunTranslateUserError(reason, { isUpload: false });
}

/** Resolves once the new address serves this Host (the Relay's not-found page is not an image). */
export function waitForOysterunHostAt(origin: string, win: Window = window): Promise<boolean> {
  const started = Date.now();
  return new Promise((resolve) => {
    const attempt = () => {
      const image = new win.Image();
      image.onload = () => resolve(true);
      image.onerror = () => {
        if (Date.now() - started >= SWITCH_PROBE_LIMIT_MS) resolve(false);
        else win.setTimeout(attempt, SWITCH_PROBE_INTERVAL_MS);
      };
      image.src = `${origin}${PROBE_PATH}?oysterun_probe=${Date.now()}`;
    };
    attempt();
  });
}

/**
 * After a rename on this device: the browser moves to the new address signed in. The App returns to its start screen,
 * where the user enters the new address or scans its QR code (P620, Owner 2026-11-20: the start screen takes no Host
 * from its URL).
 */
export function isLocalOrLanBrowserOrigin(origin: string): boolean {
  try {
    const hostname = new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname.endsWith('.local')) {
      return true;
    }
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export async function switchToNewOysterunAddress(switchTo: SwitchTo, win: Window = window): Promise<'stayed' | 'moved' | 'app'> {
  if (!switchTo?.origin) return 'stayed';
  const current = win.location.origin;
  if (isOysterunNativeApp()) {
    if (current === switchTo.origin) return 'stayed';
    win.location.replace(getOysterunAppStartPageUrl());
    return 'app';
  }
  // P848 UI-Q2=A: editing Custom Address from localhost or LAN stays on the current
  // local Host Preferences page instead of forcing navigation to the remote Tunnel URL.
  if (current === switchTo.origin || isLocalOrLanBrowserOrigin(current)) return 'stayed';
  await waitForOysterunHostAt(switchTo.origin, win);
  const handoff = switchTo.handoff;
  const target = handoff
    ? `${switchTo.origin}${handoff.target_path}#oysterun_app_handoff=${encodeURIComponent(handoff.code)}`
    : `${switchTo.origin}/app/settings`;
  win.location.replace(target);
  return 'moved';
}

export function ManagedCustomAddressField({
  managedEndpoint,
  refreshKey,
  disabled,
  onCopy,
  onDirtyChange,
  restoredDraft,
  onDraftChange,
}: {
  managedEndpoint: string;
  refreshKey: unknown;
  disabled: boolean;
  onCopy: (value: string, label: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  restoredDraft?: { value: string; seq: number } | null;
  onDraftChange?: (draft: { value: string; dirty: boolean }) => void;
}) {
  const [state, setState] = useState<CustomNameState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState(() => restoredDraft?.value ?? '');
  const appliedRestoredSeqRef = useRef<number>(restoredDraft?.seq ?? 0);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [status, setStatus] = useState('');
  const [switching, setSwitching] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const loadSeq = useRef(0);
  const checkSeq = useRef(0);
  const applySeq = useRef(0);
  const domain = managedDomainOf(state?.managed_endpoint || managedEndpoint);

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  useEffect(() => {
    if (!restoredDraft) return;
    if (restoredDraft.seq === appliedRestoredSeqRef.current) return;
    appliedRestoredSeqRef.current = restoredDraft.seq;
    setName(restoredDraft.value);
  }, [restoredDraft]);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const payload = await requestOysterunSessionSurface<{ state: CustomNameState }>('/dev/preferences/custom-name');
      if (!mountedRef.current || seq !== loadSeq.current) return;
      setState(payload.state);
      setLoadError(null);
    } catch (reason) {
      if (!mountedRef.current || seq !== loadSeq.current) return;
      setLoadError(formatCustomAddressError(reason));
    }
  }, []);
  useEffect(() => {
    if (managedEndpoint) void load();
  }, [load, managedEndpoint, refreshKey]);

  const formatCode = name ? customNameFormatCode(name) : null;
  useEffect(() => {
    setAvailability(null);
    setAvailabilityError(null);
    if (!name || formatCode) {
      setChecking(false);
      return undefined;
    }
    const seq = ++checkSeq.current;
    setChecking(true);
    const timer = setTimeout(() => {
      requestOysterunSessionSurface<Availability>(
        `/dev/preferences/custom-name/availability?name=${encodeURIComponent(name)}`
      )
        .then(
          (result) => {
            if (!mountedRef.current || seq !== checkSeq.current) return;
            setAvailability(result);
            setAvailabilityError(null);
          },
          () => {
            if (!mountedRef.current || seq !== checkSeq.current) return;
            setAvailability(null);
            setAvailabilityError("Couldn't check availability right now.");
          }
        )
        .finally(() => {
          if (mountedRef.current && seq === checkSeq.current) setChecking(false);
        });
    }, 400);
    return () => clearTimeout(timer);
  }, [name, formatCode]);

  const changeLimited = Boolean(state?.next_change_at && Date.parse(state.next_change_at) > Date.now());
  const unavailable = Boolean(loadError);
  const fieldDisabled = disabled || unavailable || !managedEndpoint || busy !== null || switching !== null;
  const previewCode = formatCode || (availability && !availability.available ? availability.code || 'custom_name_taken' : null);
  const preview = !name
    ? ''
    : previewCode
      ? customNameMessage(previewCode)
      : availabilityError
        ? availabilityError
        : checking
          ? 'Checking...'
          : !availability
            ? ''
            : availability.current
              ? 'This is already your custom address.'
              : 'Available.';
  const canSave =
    !fieldDisabled && !changeLimited && Boolean(name) && !formatCode && !availabilityError && availability?.available === true && !availability.current;
  const hasUnsavedDraft = Boolean((name && name !== (state?.custom_name || '')) || busy !== null);
  useEffect(() => {
    onDirtyChange?.(hasUnsavedDraft);
    onDraftChange?.({ value: name, dirty: hasUnsavedDraft });
  }, [hasUnsavedDraft, name, onDirtyChange, onDraftChange]);
  useEffect(
    () => () => {
      onDirtyChange?.(false);
      onDraftChange?.({ value: '', dirty: false });
    },
    [onDirtyChange, onDraftChange]
  );
  // P584 (Owner 2026-11-15): the full-address line follows the typed name; Copy only for the saved name Cloud
  // reports as this Host's active custom address, never while typing another name, saving or switching.
  const shownName = name || state?.custom_name || '';
  const canCopy =
    Boolean(state?.custom_endpoint) && !unavailable && busy === null && switching === null && (!name || name === state?.custom_name);

  const apply = async (method: 'PUT' | 'DELETE') => {
    const seq = ++applySeq.current;
    checkSeq.current += 1;
    setBusy(method === 'PUT' ? 'save' : 'remove');
    setStatus('');
    try {
      const result = await requestOysterunSessionSurface<{ state: CustomNameState; switch_to: SwitchTo }>(
        '/dev/preferences/custom-name',
        method === 'PUT'
          ? { method: 'PUT', body: JSON.stringify({ name, target_path: '/app/settings' }) }
          : { method: 'DELETE' }
      );
      if (!mountedRef.current || seq !== applySeq.current) return;
      setState(result.state);
      setName('');
      setAvailability(null);
      setAvailabilityError(null);
      const staysLocal = isLocalOrLanBrowserOrigin(globalThis.location?.origin || '');
      if (!staysLocal && result.switch_to?.origin && result.switch_to.origin !== globalThis.location?.origin) {
        setSwitching(result.switch_to.origin);
      }
      const outcome = await switchToNewOysterunAddress(staysLocal ? null : result.switch_to);
      if (mountedRef.current && seq === applySeq.current && outcome === 'stayed') {
        const message =
          method === 'PUT'
            ? result.state?.custom_endpoint
              ? `Custom address updated to ${result.state.custom_endpoint}.`
              : 'Custom address saved.'
            : 'Custom address removed.';
        setStatus(message);
        // P848 UI-Q2=A: standard P449 page-top beige OysterunNotice when staying on localhost/LAN.
        showOysterunShellNotice(message);
      }
    } catch (reason) {
      if (!mountedRef.current || seq !== applySeq.current) return;
      const code = errorCode(reason);
      // Clear stale "Available." preview when Save is rejected so UI never contradicts the failure notice.
      if (method === 'PUT') {
        setAvailability(null);
        setAvailabilityError(null);
        setChecking(false);
      }
      setStatus(formatCustomAddressError(reason, state?.next_change_at));
      if (code === 'custom_name_change_limited') void load();
    } finally {
      if (mountedRef.current && seq === applySeq.current) setBusy(null);
    }
  };

  return (
    <div className="value-stack" data-oysterun-p484-custom-address="host-preferences">
      <div className="p584-custom-address" data-oysterun-p584-custom-address="row">
        <div className="p584-custom-address-field">
          <input
            id="host-custom-name-input"
            type="text"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={40}
            placeholder={state?.custom_name || 'alex-mac-4821'}
            value={name}
            disabled={fieldDisabled || changeLimited}
            onChange={(event) => setName(event.target.value.trim().toLowerCase())}
            aria-describedby="host-custom-name-preview"
          />
          <span className="p584-custom-address-suffix" id="host-custom-name-suffix">.{domain || '--'}</span>
        </div>
        <div className="p584-custom-address-full" id="host-custom-name-full">
          <span className="p584-custom-address-full-label" id="host-custom-name-full-label">Full address:</span>{' '}
          <span className="p584-custom-address-url" id="host-custom-name-full-url">
            <span className="p584-custom-address-name"><span className={shownName ? '' : 'p584-custom-address-example'}>{shownName || '--'}</span></span>
            <b className="p584-custom-address-domain">{shownName ? `.${domain || '--'}` : ''}</b>
          </span>
        </div>
        <button className="btn-primary btn-compact settings-copy-url-btn p584-custom-address-copy" id="host-custom-name-copy-btn" type="button" disabled={!canCopy} onClick={() => onCopy(state?.custom_endpoint || '', 'Custom address')}>Copy</button>
      </div>
      <div className="field-hint" id="host-custom-name-preview" role="status" aria-live="polite">
        {unavailable
          ? loadError
          : changeLimited
            ? customNameMessage('custom_name_change_limited', state?.next_change_at)
            : name
              ? `https://${name}.${domain}${preview ? ` — ${preview}` : ''}`
              : ''}
      </div>
      <div className="toolbar">
        <button className="btn-primary settings-row-action-btn" type="button" id="host-custom-name-save-btn" disabled={!canSave} onClick={() => void apply('PUT')}>{busy === 'save' ? 'Saving...' : 'Save'}</button>
        {state?.custom_name ? (
          <button className="btn-ghost btn-compact" type="button" id="host-custom-name-remove-btn" disabled={fieldDisabled} onClick={() => void apply('DELETE')}>{busy === 'remove' ? 'Removing...' : 'Remove'}</button>
        ) : null}
      </div>
      {switching ? <div className="field-hint" id="host-custom-name-switching" role="status">Switching to {switching}...</div> : null}
      {status ? <div className="field-hint" id="host-custom-name-status" role="status">{status}</div> : null}
    </div>
  );
}
