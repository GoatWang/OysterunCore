import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { OYSTERUN_HOST_AUTH_CHANGED_EVENT } from '../../OysterunHostAuthBoundary';
import { OysterunInfoButton } from '../../OysterunInfoButton';
import { OysterunOverlay } from '../../OysterunOverlay';
import { isNonLoopbackHttpUrl } from '../../OysterunZeroTrustAuthHelpers';
import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';
import { getSetupTabSessionId, resolveSetupStep2aBackDecision } from './setupReturnPath';
import OysterunAvatarUrl from '../../../../public/res/oysterun/avatars/oysterun.png';
import './OysterunSetupSurface.css';

export type SetupStep = 'step1' | 'step2' | 'step2a' | 'step2b';

export type HostSetupStatusPayload = {
  initialized: boolean;
  setup_required: boolean;
  local_only: boolean;
  remote_state: string;
  remote_ready: boolean;
  remote_access_setup_completed_once?: boolean;
  local_origin: string;
  remote_url?: string | null;
  remote_target_kind?: string | null;
  download_url?: string;
  download_qr_svg_data_uri?: string;
  init_token_valid: boolean;
  default_display_name?: string;
  default_browse_root?: string;
  default_telemetry_enabled?: boolean;
};

type Step2bPairQrPayload = {
  mode: 'bind' | 'login';
  bind_code?: string | null;
  enrollment_id?: string | null;
  allow_device_key?: boolean;
  qr_svg_data_uri?: string;
  expires_at?: string;
  host_id?: string | null;
  host_display_name?: string | null;
  remote_url?: string | null;
};

type Step2bPairState =
  | 'idle'
  | 'loading'
  | 'waiting_scan'
  | 'connecting_remote'
  | 'remote_ready'
  | 'cancelled'
  | 'expired'
  | 'error';

type BrowseFoldersPayload = {
  current_path: string;
  parent_path: string | null;
  directories: Array<{ name: string; path: string }>;
};

const DOWNLOAD_URL = 'https://oysterun.com/download';
const STEP2B_PAIR_POLL_INTERVAL_MS = 2000;

export function parseUtcExpiryMs(
  expiresAt: unknown,
  expiresInSeconds?: unknown,
  nowMs: number = Date.now()
): number {
  if (typeof expiresAt === 'string' && expiresAt.trim()) {
    const raw = expiresAt.trim();
    const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
    const parsed = Date.parse(hasTz ? raw : `${raw}Z`);
    if (Number.isFinite(parsed)) return parsed;
  }
  const fallbackSec =
    typeof expiresInSeconds === 'number' && Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
      ? expiresInSeconds
      : 600;
  return nowMs + fallbackSec * 1000;
}

const SETUP_REMOTE_URL_FORBIDDEN_CHARS_RE =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}\u180E\s\\]/u;
const SETUP_REMOTE_URL_COMBINING_MARK_RE = /^\p{M}$/u;
const SETUP_REMOTE_URL_COMBINING_BASE_RE = /^[\p{L}\p{N}]$/u;
const SETUP_REMOTE_URL_ABSOLUTE_HTTP_RE = /^(https?):\/\/([^/?#\\]+)(.*)$/i;

function hasUnattachedCombiningMark(candidate: string): boolean {
  let hasValidBase = false;
  for (const cp of candidate) {
    if (SETUP_REMOTE_URL_COMBINING_MARK_RE.test(cp)) {
      if (!hasValidBase) return true;
      continue;
    }
    hasValidBase = SETUP_REMOTE_URL_COMBINING_BASE_RE.test(cp);
  }
  return false;
}

export function normalizeSetupRemoteUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // Trim only outer ASCII spaces; reject any control, invisible formatting,
  // surrogate, separator, default-ignorable, Unicode noncharacter, unattached
  // combining mark, whitespace, or backslash code point before URL parsing so
  // browser/Node URL normalization never repairs or hides it.
  const candidate = value.replace(/^ +| +$/g, '');
  if (!candidate) return null;
  if (SETUP_REMOTE_URL_FORBIDDEN_CHARS_RE.test(candidate)) return null;
  if (hasUnattachedCombiningMark(candidate)) return null;
  const match = SETUP_REMOTE_URL_ABSOLUTE_HTTP_RE.exec(candidate);
  if (!match) return null;
  const authority = match[2];
  const rest = match[3];
  if (!authority || authority.includes('@') || authority.startsWith(':')) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
      return null;
    }
    // Verify anchor resolution against any local Setup origin yields the exact same URL.
    const againstBase = new URL(candidate, 'http://localhost:8802/app/setup');
    if (againstBase.href !== parsed.href) {
      return null;
    }
    if (!rest && parsed.pathname === '/' && !parsed.search && !parsed.hash) {
      return parsed.origin;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function isStep2bBindExpiredLocally(
  expiresAtMs: number | null,
  alreadyBound: boolean,
  nowMs: number = Date.now()
): boolean {
  if (alreadyBound) return false;
  return typeof expiresAtMs === 'number' && Number.isFinite(expiresAtMs) && nowMs >= expiresAtMs;
}

export type Step2bAccountSyncPayload = {
  account?: { bound?: boolean; bound_email_display?: string | null } | null;
  remote_eligible?: boolean | null;
  remote_ineligible_reason?: string | null;
  remote_state?: string | null;
  remote_ready?: boolean;
  remote_url?: string | null;
  remote_target_kind?: string | null;
  sync_error?: { code?: string; message?: string } | null;
};

export type Step2bQrDecision =
  | { action: 'login_qr' }
  | { action: 'bind_qr' }
  | { action: 'error'; code: string; message: string };

const STEP2B_BIND_RESOLVABLE_INELIGIBLE_REASONS = new Set([
  'host_not_registered',
  'account_required_for_managed_tunnel',
  'verified_account_binding_required',
  'account_not_active',
]);

export function resolveStep2bQrAction(
  syncPayload: Step2bAccountSyncPayload | null | undefined
): Step2bQrDecision {
  if (!syncPayload || typeof syncPayload !== 'object') {
    return {
      action: 'error',
      code: 'host_account_sync_invalid',
      message: 'Could not verify Host account eligibility with Oysterun Cloud.',
    };
  }
  if (syncPayload.sync_error) {
    return {
      action: 'error',
      code:
        typeof syncPayload.sync_error.code === 'string' && syncPayload.sync_error.code.trim()
          ? syncPayload.sync_error.code.trim()
          : 'host_account_sync_failed',
      message:
        typeof syncPayload.sync_error.message === 'string' && syncPayload.sync_error.message.trim()
          ? syncPayload.sync_error.message.trim()
          : 'Could not reach Oysterun Cloud to verify Host account eligibility.',
    };
  }
  if (typeof syncPayload.remote_eligible !== 'boolean') {
    return {
      action: 'error',
      code: 'host_account_eligibility_unknown',
      message: 'Could not verify Host remote access eligibility.',
    };
  }
  if (syncPayload.remote_eligible === false) {
    const reason =
      typeof syncPayload.remote_ineligible_reason === 'string' &&
      syncPayload.remote_ineligible_reason.trim()
        ? syncPayload.remote_ineligible_reason.trim()
        : null;
    if (reason && !STEP2B_BIND_RESOLVABLE_INELIGIBLE_REASONS.has(reason)) {
      const messageByReason: Record<string, string> = {
        host_abuse_suspended: 'Remote access for this Host is suspended.',
        account_suspended: 'This Oysterun account is suspended.',
        host_deprovisioned: 'This Host has been deprovisioned.',
      };
      return {
        action: 'error',
        code: reason,
        message: messageByReason[reason] || `Remote access is unavailable (${reason}).`,
      };
    }
    if (!reason && syncPayload.account?.bound === true) {
      return {
        action: 'error',
        code: 'host_remote_ineligible',
        message: 'Remote access is currently unavailable for this Host.',
      };
    }
    return { action: 'bind_qr' };
  }
  if (syncPayload.remote_ready === true) {
    return { action: 'login_qr' };
  }
  return { action: 'bind_qr' };
}

export function OysterunSetupSurface({
  onSetupCompleted,
}: {
  onSetupCompleted?: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const initialInitToken = useMemo(() => searchParams.get('init_token')?.trim() || '', [searchParams]);
  const requestedStep = useMemo(() => searchParams.get('step')?.trim() || '', [searchParams]);
  const requestedIntent = useMemo(() => searchParams.get('intent')?.trim() || '', [searchParams]);
  const isDirectPairIntent = requestedIntent === 'direct_pair';

  const [initToken] = useState(initialInitToken);
  const [status, setStatus] = useState<HostSetupStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [step, setStep] = useState<SetupStep>(() => (requestedStep === 'phone' ? 'step2a' : 'step1'));
  const [enteredStep2aFromStep2, setEnteredStep2aFromStep2] = useState(false);
  const statusGenRef = useRef(0);

  const [displayName, setDisplayName] = useState('');
  const [browseRoot, setBrowseRoot] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // P848 Override 2: Help improve Oysterun? defaults to ON (true) in Desktop /app/setup.
  const [telemetryEnabled, setTelemetryEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  // Folder picker state for Step 1 desktop browser convenience.
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerData, setPickerData] = useState<BrowseFoldersPayload | null>(null);
  const [pickerError, setPickerError] = useState('');
  const [projectRootInfoOpen, setProjectRootInfoOpen] = useState(false);
  const closeProjectRootInfo = useCallback(() => setProjectRootInfoOpen(false), []);

  // Step 2B QR pairing state (P849: on-demand local Cloud identity + 10-min single-use Binding QR
  // with zero-restart dynamic Managed Tunnel activation; NEVER triggered from Step 2 localhost or Step 2A Back/Skip).
  // P901 (Owner 1059666 A / R5): ONLY true first-time Remote Access setup defaults allowKey to checked.
  const [allowKey, setAllowKey] = useState(false);
  const allowKeyUserTouchedRef = useRef(false);
  const [regenerating, setRegenerating] = useState(false);
  const [keyInfoOpen, setKeyInfoOpen] = useState(false);
  const closeKeyInfo = useCallback(() => setKeyInfoOpen(false), []);
  const unconfirmedEnrollmentIdsRef = useRef<Set<string>>(new Set());
  const unconfirmedBindCodesRef = useRef<Set<string>>(new Set());
  const step2bInFlightRef = useRef(false);
  const [step2bQr, setStep2bQr] = useState<Step2bPairQrPayload | null>(null);
  const [step2bQrRenderSeq, setStep2bQrRenderSeq] = useState(0);
  const step2bQrImgRef = useRef<HTMLImageElement | null>(null);
  const lastScrolledStep2bQrKeyRef = useRef<string | null>(null);
  const [step2bState, setStep2bState] = useState<Step2bPairState>('idle');
  const [step2bError, setStep2bError] = useState('');
  const [step2bBoundEmail, setStep2bBoundEmail] = useState<string | null>(null);
  const [step2bRemoteUrl, setStep2bRemoteUrl] = useState<string | null>(null);
  const [pendingHttpPairUrl, setPendingHttpPairUrl] = useState<string | null>(null);
  const step2bPollTimerRef = useRef<number | null>(null);
  const step2bGenRef = useRef(0);

  const stopStep2bPolling = useCallback(() => {
    step2bGenRef.current += 1;
    if (step2bPollTimerRef.current !== null) {
      window.clearTimeout(step2bPollTimerRef.current);
      step2bPollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      statusGenRef.current += 1;
      stopStep2bPolling();
    };
  }, [stopStep2bPolling]);

  const loadStatus = useCallback(async () => {
    const gen = (statusGenRef.current += 1);
    setLoading(true);
    setLoadError('');
    try {
      const qs = initToken ? `?init_token=${encodeURIComponent(initToken)}` : '';
      const response = await fetch(`/setup/status${qs}`, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        throw new Error(`Unable to check setup status (${response.status})`);
      }
      const payload = (await response.json()) as HostSetupStatusPayload;
      if (gen !== statusGenRef.current) return;
      setStatus(payload);
      if (payload.default_display_name && !displayName) {
        setDisplayName(payload.default_display_name);
      }
      if (payload.default_browse_root && !browseRoot) {
        setBrowseRoot(payload.default_browse_root);
      }
      if (typeof payload.default_telemetry_enabled === 'boolean') {
        setTelemetryEnabled(payload.default_telemetry_enabled);
      }
      if (!allowKeyUserTouchedRef.current) {
        const isTrueFirstTimeRemoteSetup =
          !isDirectPairIntent &&
          (payload.remote_access_setup_completed_once === false ||
            (payload.remote_access_setup_completed_once === undefined && payload.remote_ready !== true));
        setAllowKey(isTrueFirstTimeRemoteSetup);
      }
      if (payload.initialized) {
        setEnteredStep2aFromStep2(false);
        setStep(requestedStep === 'phone' ? 'step2a' : 'step2');
      } else {
        setEnteredStep2aFromStep2(false);
        setStep('step1');
      }
    } catch (err) {
      if (gen !== statusGenRef.current) return;
      setLoadError(err instanceof Error ? err.message : 'Unable to reach Oysterun Host.');
    } finally {
      if (gen === statusGenRef.current) setLoading(false);
    }
  }, [initToken, requestedStep]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const browseDirectory = useCallback(
    async (targetPath?: string) => {
      setPickerLoading(true);
      setPickerError('');
      try {
        const response = await fetch('/setup/browse-folders', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            init_token: initToken || undefined,
            path: targetPath || browseRoot || undefined,
          }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(payload?.error || 'Could not browse folders.');
        }
        setPickerData(payload as BrowseFoldersPayload);
      } catch (err) {
        setPickerError(err instanceof Error ? err.message : 'Could not browse folders.');
      } finally {
        setPickerLoading(false);
      }
    },
    [browseRoot, initToken]
  );

  const handleStep1Submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    if (!displayName.trim()) {
      setFormError('Please enter a Host name.');
      return;
    }
    if (!browseRoot.trim()) {
      setFormError('Please enter a Default project browse root.');
      return;
    }
    if (!password.trim()) {
      setFormError('Please set a Host password.');
      return;
    }
    if (password !== confirmPassword) {
      setFormError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/setup/complete', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          init_token: initToken,
          display_name: displayName.trim(),
          default_browse_root: browseRoot.trim(),
          password,
          daily_telemetry_enabled: telemetryEnabled,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.error || `Setup failed (${response.status})`);
      }

      // Immediately scrub the one-time init token from browser history URL.
      try {
        window.history.replaceState(null, '', '/app/setup');
      } catch {
        // Ignore history restrictions in synthetic test environments.
      }
      setPassword('');
      setConfirmPassword('');
      setStatus((prev) =>
        prev
          ? { ...prev, initialized: true, setup_required: false, init_token_valid: false }
          : prev
      );
      window.dispatchEvent(new Event(OYSTERUN_HOST_AUTH_CHANGED_EVENT));
      onSetupCompleted?.();
      setEnteredStep2aFromStep2(false);
      setStep('step2');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save setup.');
    } finally {
      setSubmitting(false);
    }
  };

  // Step 2B ONLY: resolve authoritative live binding/eligibility at actual QR
  // generation or regeneration time (never trusting stale cached status.remote_ready).
  // NEVER invoked on Step 2 localhost path or Step 2A (Back / Skip).
  // P852 D1-A: intent=direct_pair issues a direct hardware-key Pairing QR via POST /auth/pairing-qr
  // (offline/pure self-hosted compatible; prompts Pair over HTTP? when target is non-loopback http://).
  const recordUnconfirmedCancel = useCallback(
    (entry: { enrollment_id?: string | null; bind_code?: string | null } | null | undefined) => {
      const enr = typeof entry?.enrollment_id === 'string' ? entry.enrollment_id.trim() : '';
      const code = typeof entry?.bind_code === 'string' ? entry.bind_code.trim() : '';
      if (enr) unconfirmedEnrollmentIdsRef.current.add(enr);
      if (code) unconfirmedBindCodesRef.current.add(code);
    },
    []
  );

  const clearConfirmedCancel = useCallback(
    (enrollmentIds: string[], bindCodes: string[] = []) => {
      for (const enr of enrollmentIds) {
        if (enr) unconfirmedEnrollmentIdsRef.current.delete(enr);
      }
      for (const code of bindCodes) {
        if (code) unconfirmedBindCodesRef.current.delete(code);
      }
    },
    []
  );

  const cancelStep2bQrOnHost = useCallback(
    async (prevQr: Step2bPairQrPayload) => {
      const enrId = typeof prevQr.enrollment_id === 'string' ? prevQr.enrollment_id.trim() : '';
      const bindCode = typeof prevQr.bind_code === 'string' ? prevQr.bind_code.trim() : '';
      recordUnconfirmedCancel({ enrollment_id: enrId, bind_code: bindCode });
      try {
        if (prevQr.mode === 'bind' || bindCode) {
          const res = await fetch('/setup/phone-pair/cancel', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              enrollment_id: enrId || null,
              bind_code: bindCode || null,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || (bindCode && data?.cancelled_cloud_bind !== true)) {
            throw new Error(
              data?.error ||
                'Could not cancel the previous binding QR code on both Host and Cloud.'
            );
          }
          clearConfirmedCancel(enrId ? [enrId] : [], bindCode ? [bindCode] : []);
        } else if (enrId) {
          const res = await fetch('/auth/pairing-qr/cancel', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ enrollment_id: enrId }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data?.error || 'Could not cancel the previous QR code on the Host.');
          }
          clearConfirmedCancel([enrId], []);
        }
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Could not invalidate the previous QR code on the Host. Check your connection and try again.';
        showOysterunShellNotice(msg, { error: true });
      }
    },
    [clearConfirmedCancel, recordUnconfirmedCancel]
  );

  const refreshSetupStatusOnly = useCallback(async (): Promise<
    { ok: true; payload: HostSetupStatusPayload } | { ok: false }
  > => {
    try {
      const qs = initToken ? `?init_token=${encodeURIComponent(initToken)}` : '';
      const response = await fetch(`/setup/status${qs}`, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!response.ok) return { ok: false };
      const payload = (await response.json()) as HostSetupStatusPayload;
      setStatus((prev) => (prev ? { ...prev, ...payload } : payload));
      return { ok: true, payload };
    } catch {
      return { ok: false };
    }
  }, [initToken]);

  const abortUnavailableDirectQrTarget = useCallback((message: string) => {
    setPendingHttpPairUrl(null);
    setStep2bQr(null);
    setStep2bError('');
    setStep2bState('idle');
    showOysterunShellNotice(message, {
      error: true,
      dedupeKey: 'setup-pair-target-unavailable',
    });
  }, []);

  const issueDirectPairingQr = useCallback(
    async (
      gen: number,
      {
        allowDeviceKey,
        replaceEnrollmentIds = [],
        expectedTargetUrl = null,
        expectedTargetKind = null,
      }: {
        allowDeviceKey: boolean;
        replaceEnrollmentIds?: string[];
        expectedTargetUrl?: string | null;
        expectedTargetKind?: string | null;
      }
    ) => {
      const trimmedExpectedUrl =
        typeof expectedTargetUrl === 'string' && expectedTargetUrl.trim()
          ? expectedTargetUrl.trim()
          : null;
      const trimmedExpectedKind =
        typeof expectedTargetKind === 'string' && expectedTargetKind.trim()
          ? expectedTargetKind.trim()
          : null;
      // P901 H09a (Fail-Closed): NEVER send POST /auth/pairing-qr from Setup without an explicit
      // user-visible expected_target_url so another tab cannot silently enable HTTP without consent.
      if (!trimmedExpectedUrl) {
        if (gen !== step2bGenRef.current) return;
        abortUnavailableDirectQrTarget(
          'No phone-reachable remote address is available yet. Configure Remote Access or Self-Hosted access and try again.'
        );
        return;
      }
      const loginResponse = await fetch('/auth/pairing-qr', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          allow_device_key: allowDeviceKey,
          expected_target_url: trimmedExpectedUrl,
          ...(trimmedExpectedKind ? { expected_target_kind: trimmedExpectedKind } : {}),
          ...(replaceEnrollmentIds.length > 0
            ? {
                replace_enrollment_id: replaceEnrollmentIds[0],
                replace_enrollment_ids: replaceEnrollmentIds,
              }
            : {}),
        }),
      });
      const loginData = await loginResponse.json().catch(() => ({}));
      if (loginResponse.status === 409 && loginData?.code === 'pairing_qr_target_changed') {
        if (gen !== step2bGenRef.current) return;
        setPendingHttpPairUrl(null);
        setStep2bQr(null);
        setStep2bError('');
        setStep2bState('idle');
        await refreshSetupStatusOnly();
        showOysterunShellNotice(
          loginData?.error || 'Pairing QR target changed. Review the updated target and try again.',
          { error: true, dedupeKey: 'setup-pair-target-changed' }
        );
        return;
      }
      if (!loginResponse.ok || !loginData?.qr_svg_data_uri) {
        if (gen !== step2bGenRef.current) return;
        throw new Error(loginData?.error || 'Could not generate Pairing QR code.');
      }
      clearConfirmedCancel(replaceEnrollmentIds, []);
      if (gen !== step2bGenRef.current) {
        if (loginData?.enrollment_id) {
          void cancelStep2bQrOnHost({
            mode: 'login',
            enrollment_id: String(loginData.enrollment_id),
          });
        }
        return;
      }
      setStep2bQr({
        mode: 'login',
        enrollment_id: loginData.enrollment_id || null,
        allow_device_key:
          typeof loginData.allow_device_key === 'boolean' ? loginData.allow_device_key : allowDeviceKey,
        qr_svg_data_uri: loginData.qr_svg_data_uri,
        expires_at: loginData.expires_at,
        host_display_name: loginData.host_display_name || null,
        remote_url: loginData.host_url || null,
      });
      setStep2bQrRenderSeq((seq) => seq + 1);
      setRegenerating(true);
      setStep2bState('waiting_scan');
    },
    [abortUnavailableDirectQrTarget, cancelStep2bQrOnHost, clearConfirmedCancel, refreshSetupStatusOnly]
  );

  const abandonActiveStep2bQr = useCallback(() => {
    const activeQr = step2bQr;
    const isUnfinished =
      Boolean(activeQr) &&
      step2bState !== 'remote_ready' &&
      step2bState !== 'connecting_remote' &&
      step2bState !== 'expired' &&
      step2bState !== 'cancelled';
    stopStep2bPolling();
    step2bInFlightRef.current = false;
    setStep2bQr(null);
    if (isUnfinished && activeQr) {
      recordUnconfirmedCancel(activeQr);
      void cancelStep2bQrOnHost(activeQr);
    }
  }, [cancelStep2bQrOnHost, recordUnconfirmedCancel, step2bQr, step2bState, stopStep2bPolling]);

  const handleStep2bAllowKeyToggle = (nextChecked: boolean) => {
    allowKeyUserTouchedRef.current = true;
    const prevQr = step2bQr;
    setAllowKey(nextChecked);
    if (prevQr || step2bState === 'expired' || step2bState === 'cancelled') {
      setRegenerating(true);
    }
    if (prevQr) {
      stopStep2bPolling();
      step2bInFlightRef.current = false;
      setStep2bQr(null);
      setStep2bState('idle');
      recordUnconfirmedCancel(prevQr);
      if (!nextChecked) {
        // P901 R6 / H03 (Owner 1059908 A): unchecking immediately invalidates the unused QR on Host (& Cloud for Bind QR),
        // retaining IDs in unconfirmed*Ref until both Host and Cloud confirm cancellation.
        void cancelStep2bQrOnHost(prevQr);
      }
    }
  };

  const startStep2bQr = useCallback(async ({ confirmedHttpUrl = null }: { confirmedHttpUrl?: string | null } = {}) => {
    if (step2bInFlightRef.current) return;
    step2bInFlightRef.current = true;
    if (
      step2bQr &&
      step2bState !== 'remote_ready' &&
      step2bState !== 'connecting_remote'
    ) {
      if (step2bState === 'cancelled' || step2bState === 'expired') {
        recordUnconfirmedCancel({ enrollment_id: step2bQr.enrollment_id, bind_code: null });
      } else {
        recordUnconfirmedCancel(step2bQr);
      }
    }
    const replaceEnrollmentIds = Array.from(unconfirmedEnrollmentIdsRef.current);
    const replaceBindCodes = Array.from(unconfirmedBindCodesRef.current);
    stopStep2bPolling();
    const gen = step2bGenRef.current;
    setStep2bState('loading');
    setStep2bError('');
    setStep2bQr(null);
    setStep2bBoundEmail(null);
    setStep2bRemoteUrl(null);
    setPendingHttpPairUrl(null);
    resolveOysterunShellNotice('setup-phone-pair-expired');
    const flushPendingBindCancelsBeforeDirectQr = async () => {
      if (replaceBindCodes.length === 0) return;
      const cancelRes = await fetch('/setup/phone-pair/cancel', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          enrollment_id: replaceEnrollmentIds[0] || null,
          enrollment_ids: replaceEnrollmentIds,
          bind_code: replaceBindCodes[0] || null,
          bind_codes: replaceBindCodes,
        }),
      });
      const cancelData = await cancelRes.json().catch(() => ({}));
      const alreadyConsumed =
        cancelRes.status === 409 && cancelData?.error_code === 'bind_code_already_used';
      if (!alreadyConsumed && (!cancelRes.ok || cancelData?.cancelled_cloud_bind !== true)) {
        const errMsg =
          cancelData?.error ||
          'Could not cancel the previous binding QR code on both Host and Cloud.';
        showOysterunShellNotice(errMsg, { error: true });
        throw new Error(errMsg);
      }
      clearConfirmedCancel(replaceEnrollmentIds, replaceBindCodes);
    };
    try {
      if (isDirectPairIntent) {
        let candidateTarget = (confirmedHttpUrl || status?.remote_url || '').trim();
        let candidateKind = status?.remote_target_kind || null;
        if (!candidateTarget) {
          const refreshed = await refreshSetupStatusOnly();
          if (gen !== step2bGenRef.current) return;
          if (!refreshed.ok) {
            abortUnavailableDirectQrTarget(
              'Could not verify the current pairing target from this Host. Check your connection and try again.'
            );
            return;
          }
          candidateTarget = (refreshed.payload.remote_url || '').trim();
          candidateKind = refreshed.payload.remote_target_kind || candidateKind;
          if (!candidateTarget) {
            abortUnavailableDirectQrTarget(
              'No phone-reachable remote address is available yet. Configure Remote Access or Self-Hosted access and try again.'
            );
            return;
          }
        }
        if (isNonLoopbackHttpUrl(candidateTarget) && confirmedHttpUrl !== candidateTarget) {
          setPendingHttpPairUrl(candidateTarget);
          setStep2bState('idle');
          return;
        }
        await flushPendingBindCancelsBeforeDirectQr();
        if (gen !== step2bGenRef.current) return;
        await issueDirectPairingQr(gen, {
          allowDeviceKey: allowKey,
          replaceEnrollmentIds: Array.from(unconfirmedEnrollmentIdsRef.current),
          expectedTargetUrl: candidateTarget,
          expectedTargetKind: candidateKind,
        });
        return;
      }

      const syncResponse = await fetch('/dev/preferences/account?sync=1&require_eligibility=1', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      const syncData = (await syncResponse.json().catch(() => ({}))) as Step2bAccountSyncPayload & {
        error?: string;
      };
      if (gen !== step2bGenRef.current) return;
      if (!syncResponse.ok) {
        throw new Error(
          syncData?.error || `Could not verify Host eligibility (${syncResponse.status})`
        );
      }
      if (
        !syncData.sync_error &&
        typeof syncData.remote_eligible === 'boolean' &&
        typeof syncData.remote_ready === 'boolean'
      ) {
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                local_only: syncData.remote_state
                  ? syncData.remote_state === 'local_only'
                  : !syncData.remote_ready,
                remote_ready: syncData.remote_ready === true,
                remote_state: syncData.remote_state || prev.remote_state,
                remote_url: syncData.remote_ready ? syncData.remote_url || prev.remote_url || null : null,
                remote_target_kind: syncData.remote_ready
                  ? syncData.remote_target_kind || prev.remote_target_kind || 'managed_tunnel'
                  : prev.remote_target_kind || null,
              }
            : prev
        );
      }
      const decision = resolveStep2bQrAction(syncData);
      if (decision.action === 'error') {
        setStep2bError(decision.message);
        setStep2bState('error');
        return;
      }
      if (decision.action === 'login_qr') {
        let freshTarget = (syncData.remote_url || status?.remote_url || '').trim();
        let freshKind =
          syncData.remote_target_kind ||
          status?.remote_target_kind ||
          (syncData.remote_ready ? 'managed_tunnel' : null);
        if (!freshTarget) {
          const refreshed = await refreshSetupStatusOnly();
          if (gen !== step2bGenRef.current) return;
          if (!refreshed.ok) {
            abortUnavailableDirectQrTarget(
              'Could not verify the current pairing target from this Host. Check your connection and try again.'
            );
            return;
          }
          freshTarget = (refreshed.payload.remote_url || '').trim();
          freshKind = refreshed.payload.remote_target_kind || freshKind;
          if (!freshTarget) {
            abortUnavailableDirectQrTarget(
              'No phone-reachable remote address is available yet. Configure Remote Access or Self-Hosted access and try again.'
            );
            return;
          }
        }
        if (confirmedHttpUrl && freshTarget && confirmedHttpUrl !== freshTarget) {
          setPendingHttpPairUrl(null);
          setStep2bState('idle');
          showOysterunShellNotice(
            'Pairing QR target changed. Review the updated target and try again.',
            { error: true, dedupeKey: 'setup-pair-target-changed' }
          );
          return;
        }
        if (isNonLoopbackHttpUrl(freshTarget) && confirmedHttpUrl !== freshTarget) {
          setPendingHttpPairUrl(freshTarget);
          setStep2bState('idle');
          return;
        }
        await flushPendingBindCancelsBeforeDirectQr();
        if (gen !== step2bGenRef.current) return;
        await issueDirectPairingQr(gen, {
          allowDeviceKey: allowKey,
          replaceEnrollmentIds: Array.from(unconfirmedEnrollmentIdsRef.current),
          expectedTargetUrl: freshTarget,
          expectedTargetKind: freshKind,
        });
        return;
      }

      const response = await fetch('/setup/phone-pair/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          allow_device_key: allowKey,
          ...(replaceEnrollmentIds.length > 0
            ? {
                replace_enrollment_id: replaceEnrollmentIds[0],
                replace_enrollment_ids: replaceEnrollmentIds,
              }
            : {}),
          ...(replaceBindCodes.length > 0
            ? {
                replace_bind_code: replaceBindCodes[0],
                replace_bind_codes: replaceBindCodes,
              }
            : {}),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (gen !== step2bGenRef.current) return;
        const errMsg = data?.error || `Could not create pairing QR code (${response.status})`;
        if (data?.status === 'partial_cancel_failed') {
          showOysterunShellNotice(errMsg, { error: true });
        }
        throw new Error(errMsg);
      }
      // P901 H03: Clear replaced IDs ONLY after Host + Cloud confirmed replacement succeeded.
      clearConfirmedCancel(replaceEnrollmentIds, replaceBindCodes);
      if (gen !== step2bGenRef.current) {
        // Flow was superseded (e.g. Back clicked mid-flight): immediately cancel the orphaned QR.
        if (data?.bind_code || data?.enrollment_id) {
          void cancelStep2bQrOnHost({
            mode: 'bind',
            bind_code: data?.bind_code ? String(data.bind_code) : null,
            enrollment_id: data?.enrollment_id ? String(data.enrollment_id) : null,
          });
        }
        return;
      }
      if (data?.remote_ready === true) {
        if (data?.bound_email_display) {
          setStep2bBoundEmail(String(data.bound_email_display));
        }
        setStep2bState('remote_ready');
        setStep2bRemoteUrl(data.remote_url || null);
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                local_only: false,
                remote_ready: true,
                remote_state: 'ready',
                remote_access_setup_completed_once: true,
                remote_url: data.remote_url || prev.remote_url || null,
              }
            : prev
        );
        return;
      }
      if (!data?.bind_code || !data?.qr_svg_data_uri) {
        throw new Error('Pairing QR code payload was incomplete.');
      }
      const bindCode = String(data.bind_code);
      let bindExpiresAtMs = parseUtcExpiryMs(data.expires_at, data.expires_in_seconds);
      let sawBound = false;
      setStep2bQr({
        mode: 'bind',
        bind_code: bindCode,
        enrollment_id: data.enrollment_id || null,
        allow_device_key:
          typeof data.allow_device_key === 'boolean' ? data.allow_device_key : allowKey,
        qr_svg_data_uri: data.qr_svg_data_uri,
        expires_at: data.expires_at,
        host_id: data.host_id || null,
        host_display_name: data.host_display_name || null,
      });
      setStep2bQrRenderSeq((seq) => seq + 1);
      setRegenerating(true);
      setStep2bState('waiting_scan');

      const expireLocallyIfPastDeadline = (): boolean => {
        if (!isStep2bBindExpiredLocally(bindExpiresAtMs, sawBound)) return false;
        stopStep2bPolling();
        setStep2bState('expired');
        showOysterunShellNotice(
          'Pairing QR code expired. Generate a new QR code to pair your phone.',
          { error: true, dedupeKey: 'setup-phone-pair-expired' }
        );
        return true;
      };

      const pollOnce = async () => {
        if (gen !== step2bGenRef.current) return;
        step2bPollTimerRef.current = null;
        if (expireLocallyIfPastDeadline()) return;
        try {
          const pollRes = await fetch(
            `/setup/phone-pair/status?bind_code=${encodeURIComponent(bindCode)}`,
            {
              method: 'GET',
              credentials: 'same-origin',
              headers: { Accept: 'application/json' },
              cache: 'no-store',
            }
          );
          const pollData = await pollRes.json().catch(() => ({}));
          if (gen !== step2bGenRef.current) return;
          if (pollRes.ok) {
            if (pollData?.expires_at) {
              bindExpiresAtMs = parseUtcExpiryMs(pollData.expires_at, data.expires_in_seconds);
            }
            if (pollData?.bound_email_display) {
              setStep2bBoundEmail(String(pollData.bound_email_display));
            }
            if (pollData?.remote_ready === true) {
              stopStep2bPolling();
              setStep2bState('remote_ready');
              setStep2bRemoteUrl(pollData.remote_url || null);
              setStatus((prev) =>
                prev
                  ? {
                      ...prev,
                      local_only: false,
                      remote_ready: true,
                      remote_state: 'ready',
                      remote_access_setup_completed_once: true,
                      remote_url: pollData.remote_url || prev.remote_url || null,
                    }
                  : prev
              );
              showOysterunShellNotice(
                'Remote Access is ready. Your Host stayed running with zero restart.',
                { dedupeKey: 'setup-phone-pair-remote-ready' }
              );
              return;
            }
            if (pollData?.status === 'bound' || pollData?.bound === true) {
              sawBound = true;
              setStep2bState('connecting_remote');
            } else if (pollData?.status === 'cancelled') {
              stopStep2bPolling();
              setStep2bState('cancelled');
              showOysterunShellNotice(
                'Pairing was cancelled on your phone. Generate a new QR code to try again.',
                { dedupeKey: 'setup-phone-pair-cancelled' }
              );
              return;
            } else if (pollData?.status === 'expired') {
              stopStep2bPolling();
              setStep2bState('expired');
              showOysterunShellNotice(
                'Pairing QR code expired. Generate a new QR code to pair your phone.',
                { error: true, dedupeKey: 'setup-phone-pair-expired' }
              );
              return;
            }
          }
        } catch {
          // Transient poll hiccup: keep waiting until local expires_at deadline or user cancels.
        }
        if (gen !== step2bGenRef.current) return;
        if (expireLocallyIfPastDeadline()) return;
        step2bPollTimerRef.current = window.setTimeout(
          () => void pollOnce(),
          STEP2B_PAIR_POLL_INTERVAL_MS
        );
      };
      if (!expireLocallyIfPastDeadline()) {
        step2bPollTimerRef.current = window.setTimeout(
          () => void pollOnce(),
          STEP2B_PAIR_POLL_INTERVAL_MS
        );
      }
    } catch (err) {
      if (gen !== step2bGenRef.current) return;
      const msg = err instanceof Error ? err.message : 'Could not prepare pairing QR code.';
      setStep2bError(msg);
      setStep2bState('error');
    } finally {
      if (gen === step2bGenRef.current) {
        step2bInFlightRef.current = false;
      }
    }
  }, [
    abortUnavailableDirectQrTarget,
    allowKey,
    cancelStep2bQrOnHost,
    clearConfirmedCancel,
    isDirectPairIntent,
    issueDirectPairingQr,
    recordUnconfirmedCancel,
    refreshSetupStatusOnly,
    status?.remote_target_kind,
    status?.remote_url,
    step2bQr,
    step2bState,
    stopStep2bPolling,
  ]);

  const enterStep2B = async () => {
    setStep('step2b');
    // P901 H02: Do NOT clear unconfirmedEnrollmentIdsRef / unconfirmedBindCodesRef on re-entry;
    // any abandoned QR whose cancellation has not yet been confirmed is passed on next generation.
    setRegenerating(false);
    setStep2bQr(null);
    setStep2bError('');
    setStep2bState('idle');
  };

  const openSessionsLocal = () => {
    abandonActiveStep2bQr();
    navigate('/app/sessions', { replace: true });
  };

  const handleStep2aBack = () => {
    stopStep2bPolling();
    const historyIdx =
      typeof window !== 'undefined' && typeof window.history?.state?.idx === 'number'
        ? (window.history.state.idx as number)
        : null;
    const decision = resolveSetupStep2aBackDecision({
      enteredFromStep2: enteredStep2aFromStep2,
      locationState: location.state,
      search: location.search,
      historyIdx,
      currentTabSessionId: getSetupTabSessionId(),
      fallbackPath: '/app/sessions',
    });
    if (decision.action === 'step2') {
      setEnteredStep2aFromStep2(false);
      setStep('step2');
      return;
    }
    if (decision.action === 'history_back') {
      navigate(-1);
      return;
    }
    navigate(decision.to, { replace: true });
  };

  const validStep2bRemoteUrl = useMemo(
    () => normalizeSetupRemoteUrl(step2bRemoteUrl),
    [step2bRemoteUrl]
  );

  const handleCopyRemoteUrl = async () => {
    if (!validStep2bRemoteUrl) return;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Could not copy Remote URL.');
      }
      await navigator.clipboard.writeText(validStep2bRemoteUrl);
      showOysterunShellNotice('Copied Remote URL');
    } catch (reason) {
      const msg =
        reason instanceof Error && reason.message.trim()
          ? reason.message.trim()
          : 'Could not copy Remote URL.';
      showOysterunShellNotice(msg, { error: true });
    }
  };

  const activeStep2bQrScrollKey =
    step2bQr?.qr_svg_data_uri &&
    step2bState !== 'cancelled' &&
    step2bState !== 'expired' &&
    step2bState !== 'remote_ready' &&
    step2bState !== 'connecting_remote'
      ? `${step2bQrRenderSeq}:${step2bQr.enrollment_id || ''}:${step2bQr.bind_code || ''}:${step2bQr.qr_svg_data_uri}`
      : null;

  const ensureStep2bQrVisibleOnce = useCallback((qrKey: string | null) => {
    if (!qrKey || lastScrolledStep2bQrKeyRef.current === qrKey) return;
    const img = step2bQrImgRef.current;
    if (!img || typeof img.getBoundingClientRect !== 'function' || typeof window === 'undefined') return;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pageEl =
      typeof img.closest === 'function' ? (img.closest('.oysterun-setup-page') as HTMLElement | null) : null;
    const containerRect =
      pageEl && typeof pageEl.getBoundingClientRect === 'function' ? pageEl.getBoundingClientRect() : null;
    const visTop = containerRect ? Math.max(0, containerRect.top) : 0;
    const visBottom = containerRect ? Math.min(window.innerHeight, containerRect.bottom) : window.innerHeight;
    const fullyVisible = rect.top >= visTop + 1 && rect.bottom <= visBottom - 1;
    if (!fullyVisible) {
      if (pageEl && typeof pageEl.scrollTo === 'function') {
        const available = Math.max(0, visBottom - visTop);
        const desiredTop = visTop + Math.max(4, (available - rect.height) / 2);
        const nextTop = Math.max(0, pageEl.scrollTop + (rect.top - desiredTop));
        pageEl.scrollTo({ top: nextTop, behavior: 'instant' as ScrollBehavior });
      } else if (typeof img.scrollIntoView === 'function') {
        img.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
      }
    }
    lastScrolledStep2bQrKeyRef.current = qrKey;
  }, []);

  useEffect(() => {
    if (!activeStep2bQrScrollKey) {
      lastScrolledStep2bQrKeyRef.current = null;
      return undefined;
    }
    if (typeof requestAnimationFrame !== 'function') {
      ensureStep2bQrVisibleOnce(activeStep2bQrScrollKey);
      return undefined;
    }
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        ensureStep2bQrVisibleOnce(activeStep2bQrScrollKey);
      });
    });
    return () => {
      if (raf1 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
      if (raf2 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
    };
  }, [activeStep2bQrScrollKey, ensureStep2bQrVisibleOnce]);

  const stepBadgeLabel =
    step === 'step1'
      ? 'FIRST-RUN SETUP · STEP 1 OF 2'
      : step === 'step2'
        ? 'HOST READY · STEP 2 OF 2'
        : step === 'step2a'
          ? 'PHONE PAIRING · STEP 2A'
          : 'PHONE PAIRING · STEP 2B';

  return (
    <div className="oysterun-setup-page" data-oysterun-setup-page={step}>
      <header className="oysterun-setup-header">
        <div className="oysterun-setup-brand">
          <img src={OysterunAvatarUrl} alt="Oysterun Host" />
          <span className="oysterun-setup-brand-title">Oysterun Host</span>
        </div>
        <span className="oysterun-setup-step-badge" id="oysterun-setup-step-badge">
          {stepBadgeLabel}
        </span>
      </header>

      <main className="oysterun-setup-card">
        {loading ? (
          <p className="oysterun-setup-lead">Checking Oysterun Host setup…</p>
        ) : loadError ? (
          <>
            <h1>Unable to load setup</h1>
            <div className="oysterun-setup-error" role="alert">
              {loadError}
            </div>
            <div className="oysterun-setup-actions">
              <button
                type="button"
                className="oysterun-setup-btn-primary"
                onClick={() => void loadStatus()}
              >
                Retry
              </button>
            </div>
          </>
        ) : step === 'step1' ? (
          status && !status.init_token_valid ? (
            <div data-oysterun-setup-init-token="invalid">
              <h1>Local setup token required</h1>
              <p className="oysterun-setup-lead">
                First-run setup can only be opened using the one-time localhost link created by the
                Oysterun Host launcher on this computer.
              </p>
              <div className="oysterun-setup-error" role="alert">
                Open <strong>Oysterun Host</strong> from Applications or the menu bar (or run{' '}
                <code>oysterun setup</code> in your terminal) to begin first-run setup.
              </div>
            </div>
          ) : (
            <form onSubmit={(event) => void handleStep1Submit(event)} data-oysterun-setup-form="step1">
              <h1>Set up Oysterun Host</h1>
              <p className="oysterun-setup-lead">
                Works locally on this computer right away — no Oysterun account or remote tunnel
                needed.
              </p>

              {formError ? (
                <div className="oysterun-setup-error" role="alert" id="oysterun-setup-error">
                  {formError}
                </div>
              ) : null}

              <div className="oysterun-setup-field">
                <label htmlFor="setup-display-name">1. Host name</label>
                <input
                  id="setup-display-name"
                  type="text"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="My Mac"
                  autoComplete="off"
                  required
                />
              </div>

              <div className="oysterun-setup-field">
                <div className="oysterun-setup-label-row">
                  <label htmlFor="setup-browse-root">2. Default project browse root</label>
                  <OysterunInfoButton
                    sectionId="setup-project-root"
                    label="Default project browse root"
                    open={projectRootInfoOpen}
                    onToggle={() => setProjectRootInfoOpen((current) => !current)}
                    onClose={closeProjectRootInfo}
                  >
                    <p>
                      <strong>Default project browse root (Project Root):</strong> Top-level folder
                      where your projects live on this Host (created automatically if needed).
                    </p>
                    <p>
                      Only first-level project folders directly under Project Root can use Oysterun
                      Website, Scheduler, and one-click Skills updates.
                    </p>
                  </OysterunInfoButton>
                </div>
                <div className="oysterun-setup-input-row">
                  <input
                    id="setup-browse-root"
                    type="text"
                    value={browseRoot}
                    onChange={(event) => setBrowseRoot(event.target.value)}
                    placeholder="~/OysterunAgents"
                    autoComplete="off"
                    required
                  />
                  <button
                    type="button"
                    className="oysterun-setup-btn-secondary"
                    id="setup-browse-picker-btn"
                    onClick={() => {
                      const next = !pickerOpen;
                      setPickerOpen(next);
                      if (next) void browseDirectory(browseRoot);
                    }}
                  >
                    {pickerOpen ? 'Hide' : 'Browse…'}
                  </button>
                </div>
                {pickerOpen ? (
                  <div className="oysterun-setup-folder-picker" id="setup-folder-picker">
                    {pickerError ? (
                      <div className="oysterun-setup-error">{pickerError}</div>
                    ) : pickerLoading ? (
                      <div className="oysterun-setup-hint">Loading folders…</div>
                    ) : pickerData ? (
                      <>
                        <div className="oysterun-setup-input-row">
                          <span className="oysterun-setup-hint" style={{ flex: 1 }}>
                            {pickerData.current_path}
                          </span>
                          {pickerData.parent_path ? (
                            <button
                              type="button"
                              className="oysterun-setup-btn-secondary"
                              onClick={() => void browseDirectory(pickerData.parent_path!)}
                            >
                              Up
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="oysterun-setup-btn-primary"
                            onClick={() => {
                              setBrowseRoot(pickerData.current_path);
                              setPickerOpen(false);
                            }}
                          >
                            Use folder
                          </button>
                        </div>
                        <ul className="oysterun-setup-folder-list">
                          {pickerData.directories.map((dir) => (
                            <li key={dir.path}>
                              <button
                                type="button"
                                onClick={() => void browseDirectory(dir.path)}
                              >
                                {dir.name}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="oysterun-setup-field">
                <label htmlFor="setup-password">3. Host password</label>
                <input
                  id="setup-password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Create a local Host password"
                  autoComplete="new-password"
                  required
                />
              </div>

              <div className="oysterun-setup-field">
                <label htmlFor="setup-password-confirm">Confirm Host password</label>
                <input
                  id="setup-password-confirm"
                  type="password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="Re-enter Host password"
                  autoComplete="new-password"
                  required
                />
                <div className="oysterun-setup-hint">
                  Protects this Host on localhost and LAN. This browser stays signed in across
                  restarts for 30 days of activity.
                </div>
              </div>

              <div className="oysterun-setup-toggle-card">
                <div>
                  <div className="oysterun-setup-toggle-title">4. Help improve Oysterun?</div>
                  <div className="oysterun-setup-toggle-desc">
                    Send an anonymous daily summary directly to Oysterun Cloud. Never sends chats,
                    files, or paths. You can turn this off now or anytime in Host Preferences.
                  </div>
                </div>
                <button
                  id="setup-telemetry-toggle"
                  type="button"
                  role="switch"
                  aria-label="Help improve Oysterun?"
                  aria-checked={telemetryEnabled ? 'true' : 'false'}
                  className="oysterun-setup-switch"
                  onClick={() => setTelemetryEnabled((current) => !current)}
                />
              </div>

              <div className="oysterun-setup-actions">
                <button
                  id="setup-save-start-btn"
                  type="submit"
                  className="oysterun-setup-btn-primary"
                  disabled={submitting}
                >
                  {submitting ? 'Saving…' : 'Save & Start Oysterun'}
                </button>
              </div>
            </form>
          )
        ) : step === 'step2' ? (
          <div data-oysterun-setup-step="choose">
            <h1>Where do you want to use Oysterun?</h1>
            <p className="oysterun-setup-lead">
              Your local Host is running and signed in on this browser. Choose how you want to start.
            </p>
            <div className="oysterun-setup-choice-grid">
              <button
                id="setup-choose-localhost-btn"
                type="button"
                className="oysterun-setup-choice-btn"
                onClick={openSessionsLocal}
              >
                <strong>Use on this computer (localhost)</strong>
                <span>
                  Open Oysterun right away in Local only mode. No account, no remote tunnel, and no
                  QR code required.
                </span>
              </button>
              <button
                id="setup-choose-phone-btn"
                type="button"
                className="oysterun-setup-choice-btn"
                onClick={() => {
                  setEnteredStep2aFromStep2(true);
                  setStep('step2a');
                }}
              >
                <strong>Use on Phone App (Remote Access)</strong>
                <span>
                  Download the Oysterun mobile app and pair this computer for remote access from
                  anywhere.
                </span>
              </button>
            </div>
          </div>
        ) : step === 'step2a' ? (
          <div data-oysterun-setup-step="phone-download">
            <h1>Download Oysterun App</h1>
            <p className="oysterun-setup-lead">
              Scan this smart QR code with your phone camera to install Oysterun for iOS or Android,
              or continue if you already have the app.
            </p>
            <div className="oysterun-setup-qr-box" data-oysterun-setup-download-qr="true">
              {status?.download_qr_svg_data_uri ? (
                <img
                  id="setup-download-qr-image"
                  src={status.download_qr_svg_data_uri}
                  alt="QR code to download Oysterun App at oysterun.com/download"
                />
              ) : null}
              <a
                href={status?.download_url || DOWNLOAD_URL}
                target="_blank"
                rel="noreferrer"
                style={{ color: '#8e451f', fontWeight: 700, fontSize: '13.5px' }}
              >
                {status?.download_url || DOWNLOAD_URL}
              </a>
            </div>
            <div className="oysterun-setup-actions" style={{ justifyContent: 'space-between' }}>
              <button
                id="setup-phone-back-btn"
                type="button"
                data-oysterun-back-action="primary"
                className="oysterun-setup-btn-secondary"
                onClick={handleStep2aBack}
              >
                ← Back
              </button>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  id="setup-phone-skip-btn"
                  type="button"
                  className="oysterun-setup-btn-secondary"
                  onClick={openSessionsLocal}
                >
                  Skip &amp; Open Oysterun
                </button>
                <button
                  id="setup-phone-next-btn"
                  type="button"
                  className="oysterun-setup-btn-primary"
                  onClick={() => void enterStep2B()}
                >
                  I have the Oysterun App →
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div
            data-oysterun-setup-step="phone-pair"
            data-oysterun-setup-pair-state={step2bState}
          >
            {step2bState === 'remote_ready' ? (
              <div className="oysterun-setup-ready" data-oysterun-setup-pair-ready="true">
                <div className="oysterun-setup-ready-heading-row">
                  <span className="oysterun-setup-ready-check" aria-hidden="true">
                    <svg viewBox="0 0 16 16" width="16" height="16" fill="none">
                      <path
                        d="M3.2 8.4L6.4 11.6L12.8 4.8"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                  <h1>Remote Ready</h1>
                </div>
                <p className="oysterun-setup-ready-lead">
                  Your Host is ready for remote access.
                </p>
                <p className="oysterun-setup-ready-meta">
                  {step2bBoundEmail
                    ? `Bound to ${step2bBoundEmail} · No Host restart required`
                    : 'No Host restart required'}
                </p>

                {validStep2bRemoteUrl ? (
                  <div className="oysterun-setup-remote-url-box">
                    <div className="oysterun-setup-remote-url-label">REMOTE URL</div>
                    <div className="oysterun-setup-remote-url-row">
                      <code
                        id="setup-pair-remote-url"
                        className="oysterun-setup-remote-url-value"
                      >
                        {validStep2bRemoteUrl}
                      </code>
                      <button
                        id="setup-pair-copy-remote-url-btn"
                        type="button"
                        className="oysterun-setup-remote-url-copy"
                        onClick={() => void handleCopyRemoteUrl()}
                      >
                        Copy
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    id="setup-pair-remote-url-missing"
                    className="oysterun-setup-remote-url-missing"
                  >
                    Remote URL is not available yet. You can view or copy it later in Host
                    Preferences.
                  </div>
                )}

                <button
                  id="setup-pair-ready-open-btn"
                  type="button"
                  className="oysterun-setup-btn-primary oysterun-setup-ready-primary-btn"
                  onClick={openSessionsLocal}
                >
                  Open Oysterun on This Computer
                </button>

                {validStep2bRemoteUrl ? (
                  <div className="oysterun-setup-remote-open-block">
                    <a
                      id="setup-pair-open-remote-link"
                      className="oysterun-setup-remote-open-link"
                      href={validStep2bRemoteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span>Open Remote URL</span>
                      <svg
                        viewBox="0 0 16 16"
                        width="14"
                        height="14"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M6.5 3.5H3.5C2.95 3.5 2.5 3.95 2.5 4.5V12.5C2.5 13.05 2.95 13.5 3.5 13.5H11.5C12.05 13.5 12.5 13.05 12.5 12.5V9.5M9.5 2.5H13.5V6.5M13.25 2.75L7.5 8.5"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </a>
                    <p className="oysterun-setup-remote-open-note">
                      Opens in a new tab. You may need to sign in if not already signed in remotely.
                    </p>
                  </div>
                ) : null}
              </div>
            ) : (
              <>
                <h1>
                  {step2bState === 'connecting_remote'
                    ? 'Account bound, connecting remote…'
                    : status?.remote_ready
                      ? 'Sign in on your phone'
                      : 'Link your account & sign in'}
                </h1>
                <div className="oysterun-setup-label-row">
                  <label
                    className="toggle-row"
                    style={{ minHeight: 44, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10 }}
                  >
                    <input
                      type="checkbox"
                      id="setup-allow-key"
                      data-testid="setup-pairing-qr-allow-key"
                      checked={allowKey}
                      disabled={step2bState === 'loading' || step2bState === 'connecting_remote'}
                      onChange={(event) => handleStep2bAllowKeyToggle(event.target.checked)}
                      style={{ width: 20, height: 20, flexShrink: 0, appearance: 'auto', accentColor: '#903e19' }}
                    />
                    <strong>Use phone unlock for future sign-ins</strong>
                  </label>
                  <OysterunInfoButton
                    sectionId="setup-key"
                    label="Device key"
                    open={keyInfoOpen}
                    onToggle={() => setKeyInfoOpen((open) => !open)}
                    onClose={closeKeyInfo}
                  >
                    <p>
                      Each code works once. This saves a device key on the phone that scans the
                      code. To sign in again, use your phone’s unlock method or your Host password.
                      Leave this unchecked to sign in just once.
                    </p>
                  </OysterunInfoButton>
                </div>
                {step2bState === 'idle' ? (
                  <div className="oysterun-setup-qr-box" data-oysterun-setup-pair-idle="true">
                    <strong
                      data-testid="setup-pair-idle-target"
                      style={{
                        width: '100%',
                        maxWidth: '100%',
                        minWidth: 0,
                        overflowWrap: 'anywhere',
                        wordBreak: 'break-word',
                      }}
                    >
                      Target: {status?.remote_url || status?.default_display_name || 'This Host'}
                    </strong>
                    <button
                      id="setup-pair-generate-btn"
                      data-testid="setup-pair-generate-btn"
                      type="button"
                      className="oysterun-setup-btn-primary"
                      style={{ minHeight: 44 }}
                      onClick={() => void startStep2bQr()}
                    >
                      {regenerating ? 'Generate New QR Code' : 'Generate Pairing QR'}
                    </button>
                  </div>
                ) : step2bState === 'loading' ? (
                  <p className="oysterun-setup-lead">Preparing pairing code…</p>
                ) : step2bState === 'connecting_remote' ? (
                  <div className="oysterun-setup-qr-box" data-oysterun-setup-pair-connecting="true">
                    <strong>Account bound, connecting remote…</strong>
                    <div className="oysterun-setup-hint">
                      {step2bBoundEmail ? `Signed in as ${step2bBoundEmail}. ` : ''}
                      Starting Managed Tunnel without restarting your Host. Your phone will connect
                      automatically as soon as Remote Ready completes.
                    </div>
                  </div>
                ) : step2bState === 'cancelled' || step2bState === 'expired' ? (
                  <div className="oysterun-setup-qr-box" data-oysterun-setup-pair-expired={step2bState}>
                    {step2bState === 'expired' ? <strong>QR code expired</strong> : null}
                    {step2bState === 'cancelled' ? (
                      <strong>Pairing was cancelled on your phone</strong>
                    ) : null}
                    <button
                      id="setup-pair-regenerate-btn"
                      style={{ minHeight: 44 }}
                      type="button"
                      className="oysterun-setup-btn-primary"
                      onClick={() => void startStep2bQr()}
                    >
                      Generate New QR Code
                    </button>
                  </div>
                ) : step2bQr?.qr_svg_data_uri ? (
                  <div className="oysterun-setup-qr-box" data-oysterun-setup-pair-qr="true">
                    <img
                      ref={step2bQrImgRef}
                      id="setup-pair-qr-image"
                      src={step2bQr.qr_svg_data_uri}
                      alt="Oysterun Host pairing QR code"
                      onLoad={() => ensureStep2bQrVisibleOnce(activeStep2bQrScrollKey)}
                    />
                    <div
                      className="oysterun-setup-hint"
                      data-testid="setup-pair-qr-meta"
                      style={{
                        width: '100%',
                        maxWidth: '100%',
                        minWidth: 0,
                        overflowWrap: 'anywhere',
                        wordBreak: 'break-word',
                      }}
                    >
                      <strong id="setup-pair-qr-mode">
                        {(step2bQr.allow_device_key ?? allowKey)
                          ? 'Allow future sign-ins with phone unlock'
                          : 'This sign-in only'}
                      </strong>
                      <br />
                      <span
                        data-testid="setup-pair-qr-target"
                        style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
                      >
                        Target:{' '}
                        {step2bQr.remote_url ||
                          step2bQr.host_display_name ||
                          status?.remote_url ||
                          status?.default_display_name ||
                          'This Host'}
                      </span>
                      <br />
                      Expires at {step2bQr.expires_at || '--'}.
                    </div>
                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
                      <button
                        id="setup-pair-refresh-btn"
                        type="button"
                        className="oysterun-setup-btn-secondary"
                        style={{ minHeight: 44 }}
                        onClick={() => void startStep2bQr()}
                      >
                        Generate New QR Code
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="oysterun-setup-qr-box" data-oysterun-setup-pair-shell="true">
                    <strong>Could not prepare pairing QR code</strong>
                    <div className="oysterun-setup-hint">
                      {step2bError || 'Check your connection to Oysterun Cloud and try again.'}
                    </div>
                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
                      <button
                        id="setup-pair-retry-btn"
                        type="button"
                        className="oysterun-setup-btn-primary"
                        style={{ minHeight: 44 }}
                        onClick={() => void startStep2bQr()}
                      >
                        Try Again
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
            <div className="oysterun-setup-actions" style={{ justifyContent: 'space-between' }}>
              <button
                id="setup-pair-back-btn"
                type="button"
                data-oysterun-back-action="primary"
                className="oysterun-setup-btn-secondary"
                onClick={() => {
                  // P901 H02: Leaving Step 2B via Back cancels any unfinished active QR on Host & Cloud
                  // while preserving unconfirmed IDs for retry on re-entry (never cancelling completed pairings).
                  abandonActiveStep2bQr();
                  setStep('step2a');
                }}
              >
                ← Back
              </button>
              {step2bState !== 'remote_ready' ? (
                <button
                  id="setup-pair-open-local-btn"
                  type="button"
                  className="oysterun-setup-btn-secondary"
                  onClick={openSessionsLocal}
                >
                  Open Oysterun
                </button>
              ) : null}
            </div>
          </div>
        )}
      </main>
      <OysterunOverlay
        open={Boolean(pendingHttpPairUrl)}
        title="Pair over HTTP?"
        testId="setup-http-pairing-qr-confirm-overlay"
        onDialogKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setPendingHttpPairUrl(null);
            return;
          }
          if (event.key === 'Tab') {
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
            );
            if (buttons.length === 0) return;
            event.preventDefault();
            const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const nextIdx = event.shiftKey
              ? idx <= 0
                ? buttons.length - 1
                : idx - 1
              : idx < 0 || idx >= buttons.length - 1
                ? 0
                : idx + 1;
            buttons[nextIdx]?.focus();
          }
        }}
        actions={[
          {
            label: 'Cancel',
            kind: 'secondary',
            buttonProps: { autoFocus: true, 'data-testid': 'setup-http-pairing-qr-cancel' },
            onClick: () => setPendingHttpPairUrl(null),
          },
          {
            label: 'Continue anyway',
            kind: 'danger',
            buttonProps: { 'data-testid': 'setup-http-pairing-qr-continue' },
            onClick: () => {
              const target = pendingHttpPairUrl;
              setPendingHttpPairUrl(null);
              if (target) void startStep2bQr({ confirmedHttpUrl: target });
            },
          },
        ]}
      >
        <p style={{ overflowWrap: 'anywhere', wordBreak: 'break-word', maxWidth: '100%' }}>
          This QR code points to{' '}
          <strong
            data-testid="setup-http-pairing-qr-url"
            style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
          >
            {pendingHttpPairUrl}
          </strong>
          , which uses unencrypted HTTP. Someone on the network could steal your credentials or take
          over your session when you pair or sign in.
        </p>
      </OysterunOverlay>
    </div>
  );
}
