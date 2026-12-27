import React, { FormEvent, ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import {
  closeManagedHostBrowserConnection,
  getManagedHostConfirmedAuthState,
  isTrustedManagedCloudApiOrigin,
  managedHostFetch,
  refreshManagedHostAuthentication,
  setManagedHostConfirmedAuthentication,
} from '../../../connectivity/managed-host-browser.mjs';
import { isManagedHostUnavailableResponse } from '../../../connectivity/managed-host-unavailable-response.mjs';
import './OysterunHostAuthBoundary.css';
import { isOysterunNativeApp } from './device/OysterunDevice';
import { OysterunChevron } from './OysterunControls';
import { OysterunOverlay } from './OysterunOverlay';
import { OysterunPageLoadingCard } from './OysterunPageLoadingCard';
import {
  buildWebAuthnPublicKeyRequestOptions,
  HostZeroTrustLoginOptions,
  isNonLoopbackHttpUrl,
  isWebAuthnPasskeySupported,
  serializeWebAuthnAssertionCredential,
} from './OysterunZeroTrustAuthHelpers';
import {
  clearOysterunCapacitorDashboardToken,
  isOysterunCapacitorAppRuntime,
  isOysterunCapacitorDashboardAuthRuntime,
  isOysterunHostAuthRejection,
  OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_COPY,
  OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_MS,
  redirectToOysterunCapacitorBootstrapAfterLogout,
  redirectToOysterunCapacitorBootstrapForRecovery,
  saveOysterunCapacitorDashboardToken,
} from './OysterunCapacitorDashboardAuth';
import {
  OYSTERUN_STALE_SESSION_NOTICE_PARAM,
  queueOysterunStaleSessionNotice,
} from './OysterunStaleSessionNotice';
import { ensureOysterunIOSPushRegistered } from './OysterunNotificationRuntime';
import {
  OYSTERUN_HOST_REQUEST_REJECTED_EVENT,
  requestOysterunSessionSurface,
  setOysterunHostSignedIn,
} from './OysterunHostClient';
import { openOysterunLifecycleResultHref, readOysterunLifecycleResult } from './OysterunLifecycleResult';
import { showOysterunLifecycleResultNotice } from './OysterunLifecycleResultNotice';
import { showLatestOysterunLifecycleResultNotice } from './OysterunLifecycleResultTrigger';
import {
  CapturedAccountLoginUrlParams,
  HOST_ACCOUNT_LOGIN_AUTO_PARAM,
  HOST_ACCOUNT_LOGIN_CODE_PARAM,
  HOST_ACCOUNT_LOGIN_ERROR_PARAM,
  HOST_AUTO_ACCOUNT_LOGIN_GUARD_STORAGE_KEY,
  HOST_AUTO_ACCOUNT_LOGIN_GUARD_WINDOW_MS,
  HostAccountLoginOptions,
  HostAccountLoginProvider,
  consumeAccountLoginParamsFromUrl,
  formatAccountLoginErrorMessage,
  isAllowedHostAccountLoginOrigin,
} from './OysterunAccountLoginHelpers';

export {
  HOST_ACCOUNT_LOGIN_AUTO_PARAM,
  HOST_ACCOUNT_LOGIN_CODE_PARAM,
  HOST_ACCOUNT_LOGIN_ERROR_PARAM,
  HOST_AUTO_ACCOUNT_LOGIN_GUARD_STORAGE_KEY,
  consumeAccountLoginParamsFromUrl,
  formatAccountLoginErrorMessage,
  isAllowedHostAccountLoginOrigin,
};
export type { CapturedAccountLoginUrlParams, HostAccountLoginOptions, HostAccountLoginProvider };

export const OYSTERUN_HOST_AUTH_CHANGED_EVENT = 'oysterun-host-auth-changed';
export const OYSTERUN_HOST_RESTART_GATE_EVENT = 'oysterun-host-restart-gate';
export const OYSTERUN_HOST_SESSION_EXPIRED_EVENT = 'oysterun-host-session-expired';

// R1027-OW15: the v1.6.0-beta.32 Host restart sign-in gate
// (dev/client/web/src/index.template.html:6856-7049, 22520-22523, 31116-31125).
// The boundary sits above the router, so the gate replaces every /app route.
export const HOST_RESTART_LOGIN_BLOCKED_COPY =
  'Oysterun is restarting. Sign in will be available when the Host is ready.';
export const HOST_RESTART_LOGIN_WAITING_COPY =
  'Waiting for the Host to become available before signing in.';
export const HOST_RESTART_LOGIN_READY_COPY = 'Oysterun is ready. Sign in again.';
// P450: named only when the gate belongs to the restart that started this Host
// process (current_host_restart) and this page saw that gate block sign-in.
export const hostRestartLoginReadyCopy = (kind: 'update' | 'restart' | undefined): string =>
  kind ? `Oysterun is ready. Sign in to see the result of the ${kind}.` : HOST_RESTART_LOGIN_READY_COPY;
export const HOST_UPDATE_LOGIN_BLOCKED_COPY =
  'Oysterun is updating and restarting. Sign in will be available when the Host is ready.';
function restartGateKind(mode: unknown): 'update' | 'restart' | undefined {
  if (mode === 'restart' || mode === 'restore') return 'restart';
  if (mode === 'latest' || mode === 'beta' || mode === 'repair' || mode === 'complete') return 'update';
  return undefined;
}
export const HOST_RESTART_LOGIN_EXPIRED_TITLE =
  'Oysterun restarted more than 10 minutes ago.';
export const hostRestartLoginExpiredDetail = (kind: string | undefined): string =>
  kind === 'restart' || kind === 'update'
    ? `For safety, this browser needs to sign in again. The ${kind} result appears at the top of the Sessions page after you sign in.`
    : 'For safety, this browser needs to sign in again.';
export const HOST_RESTART_LOGIN_RETURN_STORAGE_KEY = 'oysterun_host_restart_login_return';
export const HOST_RESTART_LOGIN_EXPIRED_KIND_STORAGE_KEY =
  'oysterun_host_restart_login_expired_kind';
export const HOST_RESTART_LOGIN_GATE_POLL_MS = 1000;
export const HOST_AUTH_RECONNECT_MESSAGE_DELAY_MS = 10000;
export const HOST_AUTH_CHECK_TIMEOUT_MS = 3000;
export const HOST_AUTH_RECONNECT_TITLE = "Can't reach the Host right now";
export const HOST_AUTH_RECONNECT_DETAIL =
  'Your sign-in is kept, and we keep trying. This usually clears when the Host finishes restarting.';
export const HOST_AUTH_RECONNECT_WAIT_DETAIL =
  'We suggest waiting about 30 more seconds first before clicking the button below.';
export const HOST_AUTH_RECONNECT_LOGOUT_LABEL = 'Log out and open login';
export const HOST_AUTH_RECONNECT_LOGOUT_NOTE = 'You can sign in again only after the Host is back.';
export const HOST_LOGIN_UNAVAILABLE_COPY =
  'The Host is unavailable right now. Start the Host, then try again.';

function canTriggerAutoAccountLogin(pathname: string): boolean {
  try {
    const raw = window.sessionStorage.getItem(HOST_AUTO_ACCOUNT_LOGIN_GUARD_STORAGE_KEY);
    if (!raw) return true;
    const parsed = JSON.parse(raw) as { pathname?: unknown; ts?: unknown };
    if (
      parsed.pathname === pathname &&
      typeof parsed.ts === 'number' &&
      Date.now() - parsed.ts < HOST_AUTO_ACCOUNT_LOGIN_GUARD_WINDOW_MS
    ) {
      return false;
    }
  } catch {
    // Allow one attempt if storage is unavailable.
  }
  return true;
}

function markAutoAccountLoginAttempted(pathname: string): void {
  try {
    window.sessionStorage.setItem(
      HOST_AUTO_ACCOUNT_LOGIN_GUARD_STORAGE_KEY,
      JSON.stringify({ pathname, ts: Date.now() })
    );
  } catch {
    // Best-effort loop guard.
  }
}

function clearAutoAccountLoginGuard(): void {
  try {
    window.sessionStorage.removeItem(HOST_AUTO_ACCOUNT_LOGIN_GUARD_STORAGE_KEY);
  } catch {
    // Ignore.
  }
}

let pendingAccountLoginParams: CapturedAccountLoginUrlParams | null = null;
function capturePendingAccountLoginParams(): CapturedAccountLoginUrlParams {
  const latest = consumeAccountLoginParamsFromUrl(window.location, (data, unused, url) =>
    window.history.replaceState(data, unused, url)
  );
  if (!pendingAccountLoginParams) {
    pendingAccountLoginParams = latest;
  } else if (latest.autoAccountLogin || latest.hostLoginCode || latest.accountLoginError) {
    pendingAccountLoginParams = {
      autoAccountLogin: pendingAccountLoginParams.autoAccountLogin || latest.autoAccountLogin,
      hostLoginCode: latest.hostLoginCode || pendingAccountLoginParams.hostLoginCode,
      accountLoginError: latest.accountLoginError || pendingAccountLoginParams.accountLoginError,
    };
  }
  return pendingAccountLoginParams;
}

function takePendingAccountLoginParams(): CapturedAccountLoginUrlParams {
  const current = capturePendingAccountLoginParams();
  pendingAccountLoginParams = {
    autoAccountLogin: false,
    hostLoginCode: null,
    accountLoginError: null,
  };
  return current;
}

type RestartLoginGate = {
  // checking: beta.32 initializeLoggedOutLoginAvailability ("Checking...");
  // blocked: login disabled ("Restarting..."); ready / none: login enabled.
  phase: 'none' | 'checking' | 'blocked' | 'ready';
  notice: string;
  // beta.32 showLoginNotice(message, isError): the expired-session notice is red.
  noticeIsError?: boolean;
};
let restartLoginGate: RestartLoginGate = { phase: 'none', notice: '' };
const restartLoginGateListeners = new Set<() => void>();
let restartLoginGatePollTimer: number | null = null;
let restartLoginGatePollGeneration = 0;
let restartLoginReturnPending = false;

export type OysterunHostAuthReconnectState = 'reconnecting' | 'restored' | 'expired';
let hostAuthReconnectState: OysterunHostAuthReconnectState = 'restored';
const hostAuthReconnectListeners = new Set<() => void>();

function setHostAuthReconnectState(next: OysterunHostAuthReconnectState): void {
  if (hostAuthReconnectState === next) return;
  hostAuthReconnectState = next;
  hostAuthReconnectListeners.forEach((listener) => listener());
}

// A successful sign-in ends an earlier expiry. Without this the state stayed
// 'expired' after signing in again on the same page, and the lifecycle overlay
// (which hides while expired) never opened until a reload (Owner recheck
// 2026-11-04, VM-F iPhone Safari). 'expired' -> 'restored' is not a reconnect:
// the Chat rebuild and the update-status refresh still need 'reconnecting'.
function endExpiredHostAuthReconnectState(): void {
  if (hostAuthReconnectState === 'expired') setHostAuthReconnectState('restored');
}

export function getOysterunHostAuthReconnectState(): OysterunHostAuthReconnectState {
  return hostAuthReconnectState;
}

export function subscribeOysterunHostAuthReconnectState(listener: () => void): () => void {
  hostAuthReconnectListeners.add(listener);
  return () => hostAuthReconnectListeners.delete(listener);
}

export function useOysterunHostAuthReconnectState(): OysterunHostAuthReconnectState {
  return useSyncExternalStore(
    subscribeOysterunHostAuthReconnectState,
    getOysterunHostAuthReconnectState
  );
}

async function showLatestLifecycleResultAfterSignIn(): Promise<void> {
  await showLatestOysterunLifecycleResultNotice({
    request: () => requestOysterunSessionSurface('/admin/lifecycle-status', { method: 'GET' }),
    showNotice: (value) => {
      // This boundary sits outside the router; the router registers its
      // navigation, so Open Update changes page inside the app (P450).
      showOysterunLifecycleResultNotice(readOysterunLifecycleResult(value), openOysterunLifecycleResultHref);
    },
  });
}

function setRestartLoginGate(next: RestartLoginGate): void {
  restartLoginGate = next;
  restartLoginGateListeners.forEach((listener) => listener());
}

function subscribeRestartLoginGate(listener: () => void): () => void {
  restartLoginGateListeners.add(listener);
  return () => restartLoginGateListeners.delete(listener);
}

function clearRestartLoginGatePoll(): void {
  restartLoginGatePollGeneration += 1;
  if (restartLoginGatePollTimer !== null) {
    window.clearTimeout(restartLoginGatePollTimer);
    restartLoginGatePollTimer = null;
  }
}

function markRestartLoginReturnPending(): void {
  restartLoginReturnPending = true;
  try {
    window.sessionStorage.setItem(HOST_RESTART_LOGIN_RETURN_STORAGE_KEY, '1');
  } catch {
    // In-memory state still preserves this tab's restart return.
  }
}

function consumeRestartLoginReturnPending(): boolean {
  let stored = false;
  try {
    stored = window.sessionStorage.getItem(HOST_RESTART_LOGIN_RETURN_STORAGE_KEY) === '1';
    window.sessionStorage.removeItem(HOST_RESTART_LOGIN_RETURN_STORAGE_KEY);
  } catch {
    // In-memory state remains authoritative for this tab.
  }
  const pending = restartLoginReturnPending || stored;
  restartLoginReturnPending = false;
  return pending;
}

// beta.32 replaceRouteForHostRestartLoginReturn: after a restart sign-in the
// page opens Sessions, except the standalone and clean Session surfaces that
// beta.32 returned to directly.
function replaceRouteForRestartLoginReturn(): void {
  const { pathname } = window.location;
  if (/^\/app\/(?:mail(?:\/[^/]+)?|web|browser|file-preview|explorer|folder-picker|change-password|tool-detail|terminal)\/?$/.test(pathname)) return;
  if (/^\/app\/sessions\/[^/]+\/(?:chat|profile|loop|file-preview|explorer)\/?$/.test(pathname)) return;
  window.history.replaceState(null, '', '/app/sessions');
  window.dispatchEvent(new PopStateEvent('popstate'));
}

async function readRestartStatus(): Promise<{ ok: boolean; status: Record<string, unknown> }> {
  const response = await fetch('/auth/restart-status', {
    method: 'GET',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const status = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: response.ok, status };
}

async function readCurrentRestartLifecycleKind(): Promise<string | undefined> {
  try {
    const { ok, status } = await readRestartStatus();
    if (!ok || status.current_host_restart !== true) return undefined;
    const mode = typeof status.mode === 'string' ? status.mode : '';
    if (mode === 'restart' || mode === 'restore') return 'restart';
    if (mode === 'latest' || mode === 'beta' || mode === 'repair' || mode === 'complete') {
      return 'update';
    }
  } catch {
    // Missing or stale restart attribution uses the secret-free neutral copy.
  }
  return undefined;
}

// beta.32 startHostRestartLoginGatePoll (index.template.html:6961-7003).
export function startOysterunHostRestartLoginGatePoll({
  notice = HOST_RESTART_LOGIN_BLOCKED_COPY,
  restartReturn = false,
  sawBlocked = false,
}: { notice?: string; restartReturn?: boolean; sawBlocked?: boolean } = {}): void {
  clearRestartLoginGatePoll();
  // beta.32 showHostRestartLoginBlockedState -> resetDashboardRuntimeStateForLogout also
  // forgets the App's Keychain token (R1027-OW18); a no-op in the browser.
  clearOysterunCapacitorDashboardToken();
  setRestartLoginGate({ phase: 'blocked', notice });
  if (restartReturn) markRestartLoginReturnPending();
  const generation = restartLoginGatePollGeneration;
  let pageSawBlockedGate = sawBlocked;
  const poll = async () => {
    if (generation !== restartLoginGatePollGeneration) return;
    restartLoginGatePollTimer = null;
    try {
      const { ok, status } = await readRestartStatus();
      if (generation !== restartLoginGatePollGeneration) return;
      if (ok && status.login_blocked !== true && status.status === 'ready') {
        clearRestartLoginGatePoll();
        const kind = pageSawBlockedGate && status.current_host_restart === true ? restartGateKind(status.mode) : undefined;
        setRestartLoginGate({ phase: 'ready', notice: hostRestartLoginReadyCopy(kind) });
        return;
      }
      if (status.login_blocked === true) {
        pageSawBlockedGate = true;
        // An active gate is the current restart; an update says so.
        if (restartGateKind(status.mode) === 'update' && restartLoginGate.notice === HOST_RESTART_LOGIN_BLOCKED_COPY) {
          setRestartLoginGate({ ...restartLoginGate, notice: HOST_UPDATE_LOGIN_BLOCKED_COPY });
        }
      }
    } catch {
      // Host downtime is expected. Keep login disabled and retry.
    }
    if (generation !== restartLoginGatePollGeneration) return;
    restartLoginGatePollTimer = window.setTimeout(poll, HOST_RESTART_LOGIN_GATE_POLL_MS);
  };
  restartLoginGatePollTimer = window.setTimeout(poll, 0);
}

export const OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY = 'oysterun.utility-login-notice';
// P539: the page whose sign-in ended; the next sign-in in this tab returns to it.
const HOST_EXPIRED_LOGIN_RETURN_STORAGE_KEY = 'oysterun.expired-login-return';
function returnToPageAfterExpiredSignIn(): void {
  let target: string | null = null;
  try {
    target = window.sessionStorage.getItem(HOST_EXPIRED_LOGIN_RETURN_STORAGE_KEY);
    window.sessionStorage.removeItem(HOST_EXPIRED_LOGIN_RETURN_STORAGE_KEY);
  } catch {
    return;
  }
  // A page opened while the login was shown is the newer choice and stays.
  if (!target || !/^\/(?:app|home)\//.test(target) || window.location.pathname !== '/app/sessions') return;
  window.history.replaceState(null, '', target);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
export const HOST_SESSION_EXPIRED_NOTICE_COPY = 'Your dashboard session expired. Please log in again.';
// P825 H29 (Owner Tweak 4 = A): unified 30-day inactivity copy across web & translator (P751 compatible).
export const HOST_SESSION_INACTIVITY_EXPIRED_NOTICE_COPY =
  'You were signed out after 30 days of inactivity. Sign in again.';
export const HOST_SESSION_SIGNED_OUT_NOTICE_COPY = 'You have been signed out. Sign in again.';
export const HOST_SESSION_REMOTE_REVOKED_NOTICE_COPY =
  'Remote access to this Host was revoked or disconnected. Re-pair or sign in locally to continue.';
export const HOST_SESSION_SUSPENDED_NOTICE_COPY =
  'Remote access for this Host is suspended. Check your computer or contact support.';
export const HOST_SESSION_ACCOUNT_SUSPENDED_NOTICE_COPY =
  'This Oysterun account has been suspended. Remote access is disabled.';
export const HOST_SESSION_ACCOUNT_DELETED_NOTICE_COPY =
  'This Oysterun account has been deleted. Remote access is disabled.';
export const HOST_PASSWORD_CHANGED_NOTICE_COPY = 'Password changed. Please log in again.';

const OYSTERUN_HOST_REMOTE_REVOKED_EVENT_NAME = 'oysterun-host-remote-revoked';
const OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT_NAME = 'oysterun-managed-remote-revoked';
const DEFAULT_MANAGED_TUNNEL_DOMAIN = 'tunnel.oysterun.com';
const DEFAULT_TRUSTED_CLOUD_API_ORIGIN = 'https://api.oysterun.com';

export function isTrustedManagedCloudOrigin(
  rawOrigin: string,
  managedDomain?: string | null
): boolean {
  return isTrustedManagedCloudApiOrigin(rawOrigin, { managedDomain });
}

function isManagedWebBrowserHostname(hostname: string, managedDomain: string): boolean {
  const normalizedHost = String(hostname || '').toLowerCase();
  const normalizedDomain = String(managedDomain || DEFAULT_MANAGED_TUNNEL_DOMAIN).toLowerCase();
  if (!normalizedHost.endsWith(`.${normalizedDomain}`)) return false;
  const label = normalizedHost.slice(0, -normalizedDomain.length - 1);
  return /^[a-z0-9-]+$/.test(label) && label !== 'bootstrap' && label !== 'turn';
}

function readTrustedHostDocumentJsonString(elementId: string): string {
  try {
    const el = document.getElementById(elementId);
    const parsed = el ? JSON.parse(el.textContent || 'null') : null;
    return typeof parsed === 'string' ? parsed.trim() : '';
  } catch {
    return '';
  }
}

export function resolveTrustedWebMyHostsExitUrl({
  locationHref = window.location.href,
  managedDomain,
  configuredCloudApiUrl,
  code,
}: {
  locationHref?: string;
  managedDomain?: string | null;
  configuredCloudApiUrl?: string | null;
  code?: string | null;
} = {}): string | null {
  let currentUrl: URL;
  try {
    currentUrl = new URL(locationHref);
  } catch {
    return null;
  }
  const effectiveManagedDomain =
    (typeof managedDomain === 'string' && managedDomain.trim()) ||
    readTrustedHostDocumentJsonString('host-managed-domain-json') ||
    DEFAULT_MANAGED_TUNNEL_DOMAIN;
  if (currentUrl.protocol !== 'https:' || !isManagedWebBrowserHostname(currentUrl.hostname, effectiveManagedDomain)) {
    // Direct / localhost / LAN origins keep local Host sign-in and never redirect off-origin.
    return null;
  }
  const rawCloudOrigin =
    (typeof configuredCloudApiUrl === 'string' && configuredCloudApiUrl.trim()) ||
    readTrustedHostDocumentJsonString('host-cloud-api-url-json') ||
    (effectiveManagedDomain.toLowerCase() === DEFAULT_MANAGED_TUNNEL_DOMAIN
      ? DEFAULT_TRUSTED_CLOUD_API_ORIGIN
      : '');
  if (!rawCloudOrigin) return null;
  let cloudOrigin = '';
  try {
    const parsed = new URL(rawCloudOrigin);
    if (!isTrustedManagedCloudOrigin(rawCloudOrigin, effectiveManagedDomain)) return null;
    cloudOrigin = parsed.origin;
  } catch {
    return null;
  }
  const normalizedCode = typeof code === 'string' ? code.trim() : '';
  if (normalizedCode === 'account_suspended' || normalizedCode === 'account_not_active') {
    const params = new URLSearchParams({
      next: '/account/status',
      error: HOST_SESSION_ACCOUNT_SUSPENDED_NOTICE_COPY,
    });
    return `${cloudOrigin}/account/login?${params.toString()}`;
  }
  return `${cloudOrigin}/account/status`;
}

function redirectManagedWebToTrustedMyHostsAfterRevocation(code?: string | null): boolean {
  if (isOysterunCapacitorAppRuntime()) return false;
  const targetUrl = resolveTrustedWebMyHostsExitUrl({ code });
  if (!targetUrl) return false;
  window.localStorage.removeItem('oysterun_token');
  setHostSignInExpiredMark(true);
  window.location.replace(targetUrl);
  return true;
}

export const OYSTERUN_REMOTE_REVOCATION_ERROR_CODES = new Set([
  'account_required_for_managed_tunnel',
  'verified_account_binding_required',
  'account_suspended',
  'account_not_active',
  'account_deleted',
  'host_abuse_suspended',
  'connectivity_route_suspended',
  'connectivity_credential_revoked',
]);

export function formatHostSessionRemoteRevokedNotice(code?: string | null): string {
  const normalized = typeof code === 'string' ? code.trim() : '';
  if (normalized === 'account_suspended' || normalized === 'account_not_active') {
    return HOST_SESSION_ACCOUNT_SUSPENDED_NOTICE_COPY;
  }
  if (normalized === 'account_deleted') {
    return HOST_SESSION_ACCOUNT_DELETED_NOTICE_COPY;
  }
  if (normalized === 'host_abuse_suspended' || normalized === 'connectivity_route_suspended') {
    return HOST_SESSION_SUSPENDED_NOTICE_COPY;
  }
  return HOST_SESSION_REMOTE_REVOKED_NOTICE_COPY;
}

async function readAuthResponsePayloadAndText(response: Response): Promise<{
  payload: { error?: unknown; code?: unknown; detail?: unknown };
  rawText: string;
}> {
  if (typeof response.text === 'function') {
    const rawText = await response.text().catch(() => '');
    if (!rawText) return { payload: {}, rawText: '' };
    try {
      const parsed = JSON.parse(rawText);
      return {
        payload: parsed && typeof parsed === 'object' ? (parsed as { error?: unknown; code?: unknown; detail?: unknown }) : {},
        rawText,
      };
    } catch {
      return { payload: {}, rawText };
    }
  }
  const payload = (await response.json().catch(() => ({}))) as { error?: unknown; code?: unknown; detail?: unknown };
  return { payload, rawText: '' };
}

function extractRemoteRevocationCode(
  response: Response | null | undefined,
  payload: { error?: unknown; code?: unknown; detail?: unknown } | null | undefined,
  rawText?: string | null
): string | null {
  const headerCode = response?.headers?.get?.('X-Oysterun-Error-Code')?.trim() || '';
  if (headerCode && !/^http_\d{3}$/i.test(headerCode) && OYSTERUN_REMOTE_REVOCATION_ERROR_CODES.has(headerCode)) {
    return headerCode;
  }
  const bodyCode = typeof payload?.code === 'string' ? payload.code.trim() : '';
  if (bodyCode && OYSTERUN_REMOTE_REVOCATION_ERROR_CODES.has(bodyCode)) {
    return bodyCode;
  }
  const detail = payload?.detail as { code?: unknown; error_code?: unknown } | string | undefined;
  if (typeof detail === 'string' && OYSTERUN_REMOTE_REVOCATION_ERROR_CODES.has(detail.trim())) {
    return detail.trim();
  }
  if (detail && typeof detail === 'object') {
    const nested =
      typeof detail.code === 'string'
        ? detail.code.trim()
        : typeof detail.error_code === 'string'
          ? detail.error_code.trim()
          : '';
    if (nested && OYSTERUN_REMOTE_REVOCATION_ERROR_CODES.has(nested)) {
      return nested;
    }
  }
  if (response?.status === 403 && typeof rawText === 'string' && rawText && rawText.length <= 16 * 1024) {
    const contentType = String(response.headers?.get?.('content-type') || '');
    if (
      (!contentType || contentType.toLowerCase().includes('text/html')) &&
      (rawText.includes('<title>Address suspended | Oysterun</title>') ||
        rawText.includes('<h1>This address is suspended</h1>') ||
        rawText.includes('<title>Remote access is disabled | Oysterun</title>') ||
        rawText.includes('<h1>Remote access is disabled.</h1>'))
    ) {
      // Neutral or generic managed edge 403 HTML without an explicit suspension code:
      // exit immediately with neutral revocation unless an authoritative header/body code
      // above explicitly confirmed suspension.
      return 'connectivity_credential_revoked';
    }
  }
  return null;
}

// beta.32 consumeUtilityLoginNotice (index.template.html:7005-7016).
function consumeUtilityLoginNotice(): Pick<RestartLoginGate, 'notice' | 'noticeIsError'> & {
  remoteRevoked?: boolean;
} {
  let utilityNotice: string | null = null;
  let utilityNoticeCode: string | null = null;
  try {
    utilityNotice = window.sessionStorage.getItem(OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY);
    window.sessionStorage.removeItem(OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY);
    utilityNoticeCode = window.sessionStorage.getItem('oysterun.utility-login-notice-code');
    window.sessionStorage.removeItem('oysterun.utility-login-notice-code');
  } catch {
    // No stored notice in this tab.
  }
  if (utilityNotice === 'password_changed') return { notice: HOST_PASSWORD_CHANGED_NOTICE_COPY, noticeIsError: false };
  if (utilityNotice === 'inactivity_expired') {
    return { notice: HOST_SESSION_INACTIVITY_EXPIRED_NOTICE_COPY, noticeIsError: true };
  }
  if (utilityNotice === 'remote_revoked') {
    return {
      notice: formatHostSessionRemoteRevokedNotice(utilityNoticeCode),
      noticeIsError: true,
      remoteRevoked: true,
    };
  }
  if (utilityNotice === 'expired') return { notice: HOST_SESSION_EXPIRED_NOTICE_COPY, noticeIsError: true };
  return { notice: '', noticeIsError: false };
}

/**
 * beta.32 handleHostPreferencesAuthFailure / doLogout(buildExpiredSessionLogoutOptions())
 * (index.template.html:22553-22559, 15656-15663): a Host page whose dashboard sign-in was
 * rejected signs out to Sessions with "Your dashboard session expired. Please log in again.".
 * In the iOS App, doLogout opens the App's own sign-in page instead (R1027-OW18).
 */
// P539 follow-up: this browser's sign-in ended by expiry (not by Logout), so its other tabs show the expired notice.
const HOST_SIGN_IN_EXPIRED_STORAGE_KEY = 'oysterun.sign-in-expired';
function setHostSignInExpiredMark(expired: boolean): void {
  try {
    if (expired) window.localStorage.setItem(HOST_SIGN_IN_EXPIRED_STORAGE_KEY, '1');
    else window.localStorage.removeItem(HOST_SIGN_IN_EXPIRED_STORAGE_KEY);
  } catch {
    // Without storage the other tabs fall back to the plain login.
  }
}
function hasHostSignInExpiredMark(): boolean {
  try {
    return window.localStorage.getItem(HOST_SIGN_IN_EXPIRED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

let hostAuthBoundarySessionEpoch = 0;
let hostAuthBoundaryCurrentState: 'checking' | 'authenticated' | 'unauthenticated' | 'setup' = 'checking';

function bumpHostAuthBoundarySessionEpoch(): number {
  hostAuthBoundarySessionEpoch += 1;
  hostSignInCheck = null;
  return hostAuthBoundarySessionEpoch;
}

function stopHostFeedsAndTransportForRevocation(): void {
  const nextEpoch = bumpHostAuthBoundarySessionEpoch();
  if (typeof hostAuthBoundaryCurrentState === 'string') {
    hostAuthBoundaryCurrentState = 'unauthenticated';
  }
  if (typeof setManagedHostConfirmedAuthentication === 'function') {
    setManagedHostConfirmedAuthentication(false, { authEpoch: nextEpoch, closeExistingPeer: true });
  }
  setOysterunHostSignedIn(false);
  void closeManagedHostBrowserConnection();
}

export function expireOysterunHostSession(
  reason?: 'inactivity_expired' | 'remote_revoked',
  code?: string
): void {
  if (reason === 'remote_revoked') {
    stopHostFeedsAndTransportForRevocation();
    if (
      redirectToOysterunCapacitorBootstrapAfterLogout({
        reason: 'remote_revoked',
        ...(code ? { code } : {}),
      })
    ) {
      return;
    }
    if (redirectManagedWebToTrustedMyHostsAfterRevocation(code)) {
      return;
    }
    window.localStorage.removeItem('oysterun_token');
    setHostSignInExpiredMark(true);
    showExpiredOysterunHostSignIn('remote_revoked', code);
    return;
  }
  const boundaryState =
    typeof hostAuthBoundaryCurrentState === 'string' ? hostAuthBoundaryCurrentState : 'checking';
  const hasConfirmedCookieSession =
    boundaryState !== 'setup' &&
    (boundaryState === 'authenticated' ||
      (typeof getManagedHostConfirmedAuthState === 'function' &&
        Boolean(getManagedHostConfirmedAuthState().authenticated)));
  if (!storedToken() && !hasConfirmedCookieSession) return;
  const nextEpoch = bumpHostAuthBoundarySessionEpoch();
  if (typeof hostAuthBoundaryCurrentState === 'string') {
    hostAuthBoundaryCurrentState = 'unauthenticated';
  }
  if (typeof setManagedHostConfirmedAuthentication === 'function') {
    setManagedHostConfirmedAuthentication(false, { authEpoch: nextEpoch, closeExistingPeer: true });
  }
  if (typeof setOysterunHostSignedIn === 'function') {
    setOysterunHostSignedIn(false);
  }
  if (typeof closeManagedHostBrowserConnection === 'function') {
    void closeManagedHostBrowserConnection();
  }
  if (
    redirectToOysterunCapacitorBootstrapAfterLogout(
      reason ? { reason, ...(code ? { code } : {}) } : undefined
    )
  ) {
    return;
  }
  window.localStorage.removeItem('oysterun_token');
  setHostSignInExpiredMark(true);
  showExpiredOysterunHostSignIn(reason, code);
}

// P539: the expired sign-in page for this tab, also when another tab of this browser already forgot the shared
// sign-in after the same password change.
function showExpiredOysterunHostSignIn(
  reason?: 'inactivity_expired' | 'remote_revoked',
  code?: string
): void {
  try {
    window.sessionStorage.setItem(
      OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY,
      reason === 'inactivity_expired'
        ? 'inactivity_expired'
        : reason === 'remote_revoked'
          ? 'remote_revoked'
          : 'expired'
    );
    if (reason === 'remote_revoked' && code) {
      window.sessionStorage.setItem('oysterun.utility-login-notice-code', code);
    } else if (typeof window.sessionStorage.removeItem === 'function') {
      window.sessionStorage.removeItem('oysterun.utility-login-notice-code');
    }
    if (window.location.pathname !== '/app/sessions') {
      window.sessionStorage.setItem(
        HOST_EXPIRED_LOGIN_RETURN_STORAGE_KEY,
        `${window.location.pathname}${window.location.search}`
      );
    }
  } catch {
    // The sign-in page still opens without the notice.
  }
  // beta.32 showLoggedOutState: the sign-in page opens without another auth check.
  // P793: the page leaves first, so the Sessions entry never mounts for a moment without the sign-in (its refused read
  // was the stray "Authentication required" shown after signing in again); then the address changes.
  window.dispatchEvent(new CustomEvent(OYSTERUN_HOST_SESSION_EXPIRED_EVENT));
  if (window.location.pathname !== '/app/sessions') {
    window.history.replaceState(null, '', '/app/sessions');
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
}

// beta.32 initializeLoggedOutLoginAvailability (index.template.html:7018-7049):
// a logged-out entry confirms the Host is not restarting before enabling login.
async function initializeLoggedOutLoginAvailability(): Promise<void> {
  clearRestartLoginGatePoll();
  const generation = restartLoginGatePollGeneration;
  const utilityNotice = consumeUtilityLoginNotice();
  if (utilityNotice.remoteRevoked) {
    setRestartLoginGate({ phase: 'none', notice: utilityNotice.notice, noticeIsError: true });
    return;
  }
  setRestartLoginGate({ phase: 'checking', ...utilityNotice });
  try {
    const { ok, status } = await readRestartStatus();
    if (generation !== restartLoginGatePollGeneration) return;
    if (status.login_blocked === true || status.code === 'host_restart_state_unavailable') {
      startOysterunHostRestartLoginGatePoll({ restartReturn: true, sawBlocked: status.login_blocked === true });
      return;
    }
    if (ok && status.status === 'ready') {
      setRestartLoginGate({ phase: 'none', ...utilityNotice });
      return;
    }
  } catch {
    // A cached page can outlive the Host process during restart.
  }
  if (generation !== restartLoginGatePollGeneration) return;
  startOysterunHostRestartLoginGatePoll({ notice: HOST_RESTART_LOGIN_WAITING_COPY });
}

/**
 * beta.32 enterHostRestartLoginGateAfterUpdate: Host Preferences signals this
 * after its restart countdown (or a 401/403 / sustained unreachability while it
 * follows the lifecycle operation). The boundary logs out and shows the gate.
 */
export function enterOysterunHostRestartGate(): void {
  window.dispatchEvent(new CustomEvent(OYSTERUN_HOST_RESTART_GATE_EVENT));
}

function storedToken(): string {
  return window.localStorage.getItem('oysterun_token')?.trim() ?? '';
}

function authHeaders(): HeadersInit {
  const token = storedToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// P554 (Release HP B28): a Logout the Host did not confirm (Host unreachable) is finished before this browser may
// be signed in by the Host's cookie again; until then the page shows the login. A new sign-in drops it.
const PENDING_LOGOUT_STORAGE_KEY = 'oysterun.pending-logout';

const HOST_AUTH_DIRECT_FETCH_TIMEOUT_MS = 8000;
const HOST_LOGOUT_FETCH_TIMEOUT_MS = 5000;

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  if (typeof AbortController !== 'function') return fetch(url, init);
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

async function sendHostLogout(token: string): Promise<boolean> {
  try {
    const response = await fetchWithTimeout(
      '/auth/logout',
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      },
      HOST_LOGOUT_FETCH_TIMEOUT_MS
    );
    return response.ok;
  } catch {
    return false;
  }
}

function readPendingLogout(): { token: string } | null {
  try {
    const raw = window.localStorage.getItem(PENDING_LOGOUT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { token?: unknown };
    return { token: typeof parsed.token === 'string' ? parsed.token : '' };
  } catch {
    return null;
  }
}

function clearPendingLogout(): void {
  try {
    window.localStorage.removeItem(PENDING_LOGOUT_STORAGE_KEY);
  } catch {
    // Nothing stored.
  }
}

export async function logoutOysterunHost(): Promise<void> {
  const token = storedToken();
  const nextEpoch = bumpHostAuthBoundarySessionEpoch();
  hostAuthBoundaryCurrentState = 'unauthenticated';
  if (typeof setManagedHostConfirmedAuthentication === 'function') {
    setManagedHostConfirmedAuthentication(false, { authEpoch: nextEpoch, closeExistingPeer: true });
  }
  setHostSignInExpiredMark(false);
  try {
    if (!(await sendHostLogout(token))) {
      window.localStorage.setItem(PENDING_LOGOUT_STORAGE_KEY, JSON.stringify({ token }));
    }
  } finally {
    // beta.32 doLogout (index.template.html:22806-22831): in the App, logout forgets the
    // Keychain token and returns to the App's own sign-in page (R1027-OW18).
    if (!redirectToOysterunCapacitorBootstrapAfterLogout()) {
      window.localStorage.removeItem('oysterun_token');
      window.dispatchEvent(new CustomEvent(OYSTERUN_HOST_AUTH_CHANGED_EVENT));
    }
  }
}

type BrowserAuthCheck =
  | { status: 'authenticated' }
  | { status: 'restart_recovery_expired'; lifecycleKind?: string }
  | { status: 'inactivity_expired' }
  | { status: 'remote_revoked'; code?: string }
  | { status: 'rejected' };

type CookiePrecheckResult = BrowserAuthCheck | { status: 'direct_network_error' };

// P867 (VC-0): When a browser holds a stale localStorage.oysterun_token after a P847
// single-hop 302 HttpOnly Cookie login, sending Authorization: Bearer <stale> causes the Host
// to reject the request with 401 without falling back to the Cookie (preserving site-origin CSRF
// invariants). Verify the same-origin HttpOnly Cookie first; only once the Cookie session is
// confirmed valid, probe the stored Bearer token with credentials:'omit' and clear
// localStorage.oysterun_token if the Host confirms that Bearer is expired/rejected.
async function verifySameOriginCookieBeforeBearer(
  sentToken: string,
  sentEpoch: number
): Promise<CookiePrecheckResult | null> {
  let cookieResponse: Response;
  try {
    cookieResponse = await fetchWithTimeout(
      '/auth/status',
      {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      },
      HOST_AUTH_DIRECT_FETCH_TIMEOUT_MS
    );
  } catch {
    return { status: 'direct_network_error' };
  }
  if (hostAuthBoundarySessionEpoch !== sentEpoch) return null;
  if (cookieResponse.ok) {
    try {
      const bearerProbe = await fetchWithTimeout(
        '/auth/status',
        {
          method: 'GET',
          credentials: 'omit',
          cache: 'no-store',
          headers: { Authorization: `Bearer ${sentToken}` },
        },
        HOST_AUTH_DIRECT_FETCH_TIMEOUT_MS
      );
      if (!bearerProbe.ok && (bearerProbe.status === 401 || bearerProbe.status === 403)) {
        const { payload: bearerPayload } = await readAuthResponsePayloadAndText(bearerProbe);
        const bearerConfirmedInvalid =
          bearerPayload.error === 'Authentication required' ||
          bearerPayload.code === 'dashboard_session_inactivity_expired' ||
          bearerPayload.code === 'dashboard_restart_recovery_expired';
        if (
          bearerConfirmedInvalid &&
          storedToken() === sentToken &&
          hostAuthBoundarySessionEpoch === sentEpoch
        ) {
          window.localStorage.removeItem('oysterun_token');
        }
      }
    } catch {
      // Do not clear localStorage.oysterun_token unless Host explicitly confirmed it expired.
    }
    return { status: 'authenticated' };
  }
  if (cookieResponse.status === 401) {
    const { payload } = await readAuthResponsePayloadAndText(cookieResponse);
    if (payload.code === 'dashboard_restart_recovery_expired') {
      const lifecycleKind = await readCurrentRestartLifecycleKind();
      return {
        status: 'restart_recovery_expired',
        ...(lifecycleKind ? { lifecycleKind } : {}),
      };
    }
  }
  if (cookieResponse.status === 403) {
    const { payload, rawText } = await readAuthResponsePayloadAndText(cookieResponse);
    const revocationCode = extractRemoteRevocationCode(cookieResponse, payload, rawText);
    if (revocationCode) {
      return { status: 'remote_revoked', code: revocationCode };
    }
  }
  return null;
}

async function checkBrowserAuthentication(): Promise<BrowserAuthCheck> {
  const pendingLogout = readPendingLogout();
  if (pendingLogout) {
    // P554: finish the earlier Logout first; signed out either way.
    if (await sendHostLogout(pendingLogout.token)) clearPendingLogout();
    return { status: 'rejected' };
  }
  const sentToken = storedToken();
  const sentEpoch = hostAuthBoundarySessionEpoch;
  let directPrecheckNetworkError = false;
  if (sentToken && typeof verifySameOriginCookieBeforeBearer === 'function') {
    const cookieCheck = await verifySameOriginCookieBeforeBearer(sentToken, sentEpoch);
    if (cookieCheck?.status === 'direct_network_error') {
      directPrecheckNetworkError = true;
    } else if (cookieCheck) {
      return cookieCheck;
    }
  }
  const request = {
    method: 'GET',
    credentials: 'same-origin',
    headers: authHeaders(),
  } satisfies RequestInit;
  // The bootstrap HTTP path can return the Host's specific expiry payload
  // before Managed WebRTC authentication rejects the same stale token at its
  // configuration layer. Prefer that exact response; use the managed path
  // when direct bootstrap transport is unavailable.
  let response: Response;
  if (directPrecheckNetworkError) {
    response = await managedHostFetch('/auth/status', request);
  } else {
    try {
      response = await fetchWithTimeout('/auth/status', request, HOST_AUTH_DIRECT_FETCH_TIMEOUT_MS);
    } catch {
      response = await managedHostFetch('/auth/status', request);
    }
  }
  if (response.ok) return { status: 'authenticated' };
  const { payload, rawText } = await readAuthResponsePayloadAndText(response);
  const revocationCode = extractRemoteRevocationCode(response, payload, rawText);
  if (payload.code !== 'dashboard_restart_recovery_expired') {
    // P684: only the Host's own refusal (401/403 "Authentication required", the P129 rule the App uses) signs out.
    // P849 Layer 4: explicit 403 revocation/enforcement codes also terminate immediately instead of retrying.
    // A Relay error page, a 5xx or a non-JSON answer keeps the sign-in: the caller shows "reconnecting" and retries.
    const decision = decideOysterunDashboardAuthentication({
      sentToken,
      currentToken: storedToken(),
      sentEpoch,
      currentEpoch: hostAuthBoundarySessionEpoch,
      responseStatus: response.status,
      responseOk: false,
      payload,
      revocationCode,
    });
    if (decision.status === 'really_expired') {
      if (decision.reason === 'inactivity_expired') return { status: 'inactivity_expired' };
      if (decision.reason === 'remote_revoked') {
        return { status: 'remote_revoked', ...(decision.code ? { code: decision.code } : {}) };
      }
      return { status: 'rejected' };
    }
    // The caller tells an HTTP answer (a Relay page, a 5xx, an unexpected 401/403) from no answer at all.
    throw Object.assign(new Error(`Host sign-in check answered ${response.status}`), {
      oysterunAuthStatus: response.status,
    });
  }
  const lifecycleKind = await readCurrentRestartLifecycleKind();
  return {
    status: 'restart_recovery_expired',
    ...(lifecycleKind ? { lifecycleKind } : {}),
  };
}

export type OysterunDashboardAuthDecision =
  | { status: 'valid' }
  | {
      status: 'really_expired';
      reason: 'authentication_required' | 'restart_recovery_expired' | 'inactivity_expired' | 'remote_revoked';
      code?: string;
    }
  | { status: 'unknown'; showLogoutOption: boolean };

export function decideOysterunDashboardAuthentication({
  sentToken,
  currentToken,
  sentEpoch,
  currentEpoch,
  responseStatus,
  responseOk,
  payload,
  revocationCode,
}: {
  sentToken: string;
  currentToken: string;
  sentEpoch?: number;
  currentEpoch?: number;
  responseStatus?: number;
  responseOk?: boolean;
  payload?: { error?: unknown; code?: unknown; detail?: unknown } | null;
  revocationCode?: string | null;
}): OysterunDashboardAuthDecision {
  const sameAuthEpoch =
    sentEpoch === undefined || currentEpoch === undefined || sentEpoch === currentEpoch;
  if (!sameAuthEpoch) {
    return {
      status: 'unknown',
      showLogoutOption: responseStatus === 401 || responseStatus === 403,
    };
  }
  if (responseOk) return { status: 'valid' };
  const sameStoredToken = Boolean(sentToken) && sentToken === currentToken;
  const sameSessionContext = sameStoredToken || currentToken === '';
  const resolvedRevocation =
    (revocationCode && OYSTERUN_REMOTE_REVOCATION_ERROR_CODES.has(revocationCode) ? revocationCode : null) ||
    extractRemoteRevocationCode(null, payload);
  if (sameSessionContext && responseStatus === 403 && resolvedRevocation) {
    return { status: 'really_expired', reason: 'remote_revoked', code: resolvedRevocation };
  }
  if (
    sameSessionContext &&
    responseStatus === 401 &&
    payload?.code === 'dashboard_session_inactivity_expired'
  ) {
    return { status: 'really_expired', reason: 'inactivity_expired' };
  }
  if (
    sameSessionContext &&
    (responseStatus === 401 || responseStatus === 403) &&
    payload?.error === 'Authentication required'
  ) {
    return { status: 'really_expired', reason: 'authentication_required' };
  }
  // P793: a page with no stored sign-in left (it was just forgotten) is signed out too.
  if (
    sameSessionContext &&
    responseStatus === 401 &&
    payload?.code === 'dashboard_restart_recovery_expired'
  ) {
    return { status: 'really_expired', reason: 'restart_recovery_expired' };
  }
  return {
    status: 'unknown',
    showLogoutOption: responseStatus === 401 || responseStatus === 403,
  };
}

export type OysterunHostRequestRejectionAction =
  | { action: 'none' }
  | {
      action: 'expire_session';
      reason?: 'inactivity_expired' | 'remote_revoked';
      code?: string;
    }
  | {
      action: 'show_expired_sign_in';
      reason?: 'inactivity_expired';
      markExpired: boolean;
    };

export function resolveOysterunHostRequestRejectionAction({
  tokenAtEvent,
  currentToken,
  epochAtEvent,
  currentEpoch,
  stateAtEvent,
  currentState,
  hasExpiredMark,
  decision,
}: {
  tokenAtEvent: string;
  currentToken: string;
  epochAtEvent: number;
  currentEpoch: number;
  stateAtEvent: 'checking' | 'authenticated' | 'unauthenticated' | 'setup';
  currentState: 'checking' | 'authenticated' | 'unauthenticated' | 'setup';
  hasExpiredMark: boolean;
  decision: OysterunDashboardAuthDecision;
}): OysterunHostRequestRejectionAction {
  // An answer about an earlier sign-in (or earlier cookie-only session) never ends one made meanwhile.
  if (currentToken !== tokenAtEvent || currentEpoch !== epochAtEvent) {
    return { action: 'none' };
  }
  if (decision.status === 'really_expired' && decision.reason === 'remote_revoked') {
    if (currentState === 'unauthenticated') return { action: 'none' };
    return { action: 'expire_session', reason: 'remote_revoked', code: decision.code };
  }
  if (!tokenAtEvent) {
    // Already on the login (or setup) screen: never reopen it and disable password/Log in while signing in.
    if (currentState === 'unauthenticated' || currentState === 'setup') {
      return { action: 'none' };
    }
    const reason =
      decision.status === 'really_expired' && decision.reason === 'inactivity_expired'
        ? 'inactivity_expired'
        : undefined;
    // P849/Case 1 c-13: an active cookie-only workspace session (state === 'authenticated' with no stored
    // localStorage token, e.g. P847 single-hop account sign-in) confirmed expired by /auth/status must exit
    // promptly even without a prior cross-tab expired mark. A logged-out reload (state === 'checking') with
    // no expired mark is not authenticated and stays out of this branch (preserving P539 Logout reload).
    if (
      stateAtEvent === 'authenticated' &&
      currentState === 'authenticated' &&
      decision.status === 'really_expired'
    ) {
      return { action: 'show_expired_sign_in', reason, markExpired: true };
    }
    // P539 cross-tab expiry: another tab already ended the shared sign-in by expiry (not Logout).
    if (hasExpiredMark) {
      return { action: 'show_expired_sign_in', reason, markExpired: false };
    }
    return { action: 'none' };
  }
  if (decision.status === 'really_expired') {
    if (currentState === 'unauthenticated') return { action: 'none' };
    return {
      action: 'expire_session',
      reason: decision.reason === 'inactivity_expired' ? 'inactivity_expired' : undefined,
      code: decision.code,
    };
  }
  return { action: 'none' };
}

type AppAuthCheck = OysterunDashboardAuthDecision;

let hostSignInCheck: { token: string; epoch: number; result: Promise<OysterunDashboardAuthDecision> } | null = null;

/**
 * P481: asks the Host once whether the stored sign-in has ended (one question at a time).
 * True only for the shared decision's really_expired; no answer keeps the sign-in.
 * P539: a question about another sign-in (signed in again meanwhile) is not shared.
 */
export function isOysterunHostSignInRejected(): Promise<boolean> {
  return askSharedHostSignInDecision().then((decision) => decision.status === 'really_expired');
}

function askSharedHostSignInDecision(): Promise<OysterunDashboardAuthDecision> {
  const token = storedToken();
  const epoch = typeof hostAuthBoundarySessionEpoch === 'number' ? hostAuthBoundarySessionEpoch : 0;
  if (!hostSignInCheck || hostSignInCheck.token !== token || hostSignInCheck.epoch !== epoch) {
    const check = {
      token,
      epoch,
      result: askHostSignInDecision().finally(() => {
        if (hostSignInCheck === check) hostSignInCheck = null;
      }),
    };
    hostSignInCheck = check;
  }
  return hostSignInCheck.result;
}

/** P481: a page request answered 401/403 ends the sign-in only when the Host confirms it. */
export async function isOysterunHostRequestSignInRejected(error: unknown): Promise<boolean> {
  if (!isOysterunHostAuthRejection(error)) return false;
  const tokenAtRequest = storedToken();
  const epochAtRequest = typeof hostAuthBoundarySessionEpoch === 'number' ? hostAuthBoundarySessionEpoch : 0;
  const rejected = await isOysterunHostSignInRejected();
  const currentEpoch = typeof hostAuthBoundarySessionEpoch === 'number' ? hostAuthBoundarySessionEpoch : 0;
  // P539: an answer about an earlier sign-in never ends one made meanwhile (signing in again during the check).
  return rejected && storedToken() === tokenAtRequest && currentEpoch === epochAtRequest;
}

/**
 * P793: what a refused page request means. "signed_out": the Host confirms this page's sign-in ended. "stale_sign_in":
 * the request was refused but the sign-in this page holds now is valid (it was sent with an earlier sign-in, for
 * example while another tab signed in again); the caller retries it once or ignores it, and never shows the refusal.
 * "other": any other failure, handled as before.
 */
export type OysterunHostRequestAuthOutcome = 'signed_out' | 'stale_sign_in' | 'other';
export async function classifyOysterunHostRequestAuthRejection(
  error: unknown
): Promise<OysterunHostRequestAuthOutcome> {
  if (!isOysterunHostAuthRejection(error)) return 'other';
  const tokenAtRequest = storedToken();
  const epochAtRequest = typeof hostAuthBoundarySessionEpoch === 'number' ? hostAuthBoundarySessionEpoch : 0;
  const decision = await askSharedHostSignInDecision();
  const currentEpoch = typeof hostAuthBoundarySessionEpoch === 'number' ? hostAuthBoundarySessionEpoch : 0;
  // The sign-in changed meanwhile (another tab signed in or out, or cookie-only relogin): the refusal was about the earlier one.
  if (storedToken() !== tokenAtRequest || currentEpoch !== epochAtRequest) return 'stale_sign_in';
  if (decision.status === 'really_expired') return 'signed_out';
  return decision.status === 'valid' ? 'stale_sign_in' : 'other';
}

/** A chat token was refused on a Host page: only the Host's answer about the sign-in ends it. */
export async function expireOysterunHostSessionIfRejected(): Promise<boolean> {
  const tokenAtRequest = storedToken();
  const epochAtRequest = typeof hostAuthBoundarySessionEpoch === 'number' ? hostAuthBoundarySessionEpoch : 0;
  const decision = await askSharedHostSignInDecision();
  const currentEpoch = typeof hostAuthBoundarySessionEpoch === 'number' ? hostAuthBoundarySessionEpoch : 0;
  if (storedToken() !== tokenAtRequest || currentEpoch !== epochAtRequest) {
    return false;
  }
  if (decision.status === 'really_expired') {
    const isRemoteRevoked = decision.reason === 'remote_revoked';
    const boundaryState =
      typeof hostAuthBoundaryCurrentState === 'string' ? hostAuthBoundaryCurrentState : 'checking';
    if (!isRemoteRevoked && !storedToken()) {
      const hasConfirmedCookieSession =
        boundaryState !== 'setup' &&
        (boundaryState === 'authenticated' ||
          (typeof getManagedHostConfirmedAuthState === 'function' &&
            Boolean(getManagedHostConfirmedAuthState().authenticated)));
      if (!hasConfirmedCookieSession) {
        return false;
      }
    } else if (isRemoteRevoked && boundaryState === 'unauthenticated') {
      return false;
    }
    expireOysterunHostSession(
      decision.reason === 'inactivity_expired'
        ? 'inactivity_expired'
        : isRemoteRevoked
          ? 'remote_revoked'
          : undefined,
      decision.code
    );
    return true;
  }
  return false;
}

async function askHostSignInDecision(): Promise<OysterunDashboardAuthDecision> {
  const sentToken = storedToken();
  const sentEpoch = typeof hostAuthBoundarySessionEpoch === 'number' ? hostAuthBoundarySessionEpoch : 0;
  try {
    if (sentToken && typeof verifySameOriginCookieBeforeBearer === 'function') {
      const cookieCheck = await verifySameOriginCookieBeforeBearer(sentToken, sentEpoch);
      if (cookieCheck?.status === 'authenticated') {
        return { status: 'valid' };
      }
      if (cookieCheck?.status === 'remote_revoked') {
        return {
          status: 'really_expired',
          reason: 'remote_revoked',
          ...(cookieCheck.code ? { code: cookieCheck.code } : {}),
        };
      }
    }
    const response = await fetchAuthenticationStatus({
      method: 'GET',
      credentials: 'same-origin',
      headers: authHeaders(),
      cache: 'no-store',
    });
    const currentEpoch = typeof hostAuthBoundarySessionEpoch === 'number' ? hostAuthBoundarySessionEpoch : 0;
    if (sentEpoch !== currentEpoch) {
      return { status: 'unknown', showLogoutOption: false };
    }
    if (response.ok) return { status: 'valid' };
    let rawText = '';
    let payload: { error?: unknown; code?: unknown; detail?: unknown } = {};
    if (typeof response.text === 'function') {
      rawText = await response.text().catch(() => '');
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === 'object') {
            payload = parsed as { error?: unknown; code?: unknown; detail?: unknown };
          }
        } catch {
          payload = {};
        }
      }
    } else {
      payload = (await response.json().catch(() => ({}))) as {
        error?: unknown;
        code?: unknown;
        detail?: unknown;
      };
    }
    const postReadEpoch = typeof hostAuthBoundarySessionEpoch === 'number' ? hostAuthBoundarySessionEpoch : 0;
    return decideOysterunDashboardAuthentication({
      sentToken,
      currentToken: storedToken(),
      sentEpoch,
      currentEpoch: postReadEpoch,
      responseStatus: response.status,
      responseOk: response.ok,
      payload,
      revocationCode: extractRemoteRevocationCode(response, payload, rawText),
    });
  } catch {
    // No answer says nothing about the sign-in.
    return { status: 'unknown', showLogoutOption: false };
  }
}

async function fetchAuthenticationStatus(request: RequestInit): Promise<Response> {
  const controller = new AbortController();
  let timeout: number | null = null;
  try {
    return await Promise.race([
      fetch('/auth/status', { ...request, signal: controller.signal }),
      new Promise<Response>((_resolve, reject) => {
        timeout = window.setTimeout(() => {
          controller.abort();
          reject(new Error('Dashboard authentication check timed out'));
        }, HOST_AUTH_CHECK_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeout !== null) window.clearTimeout(timeout);
  }
}

// beta.32 bootStoredDashboardSession + handleStoredTokenBootFailure in the App
// (index.template.html:15585-15596, 15683-15686, 22704-22711): only a confirmed rejection of the
// stored token signs out; any other failure keeps the token and retries.
async function checkAppAuthentication(): Promise<AppAuthCheck> {
  const sentToken = storedToken();
  const sentEpoch = hostAuthBoundarySessionEpoch;
  try {
    const response = await fetchAuthenticationStatus({
      method: 'GET',
      credentials: 'same-origin',
      headers: authHeaders(),
    });
    const { payload, rawText } = response.ok
      ? { payload: null, rawText: '' }
      : await readAuthResponsePayloadAndText(response);
    return decideOysterunDashboardAuthentication({
      sentToken,
      currentToken: storedToken(),
      sentEpoch,
      currentEpoch: hostAuthBoundarySessionEpoch,
      responseStatus: response.status,
      responseOk: response.ok,
      payload,
      revocationCode: response.ok ? null : extractRemoteRevocationCode(response, payload, rawText),
    });
  } catch {
    return decideOysterunDashboardAuthentication({
      sentToken,
      currentToken: storedToken(),
      sentEpoch,
      currentEpoch: hostAuthBoundarySessionEpoch,
    });
  }
}

async function recoverStaleCleanSessionPath(): Promise<void> {
  const match = window.location.pathname.match(/^\/app\/sessions\/([^/]+)(?:\/|$)/);
  if (!match) return;
  const sessionId = decodeURIComponent(match[1]);
  const response = await fetch(`/session/status?session_id=${encodeURIComponent(sessionId)}`, {
    credentials: 'same-origin',
    headers: authHeaders(),
  });
  if (response.status === 404) {
    queueOysterunStaleSessionNotice();
    window.history.replaceState(
      null,
      '',
      `/app/sessions?notice=${OYSTERUN_STALE_SESSION_NOTICE_PARAM}`
    );
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
}

type BrowserApprovalState = {
  transactionId: string;
  browserPollSecret: string;
  verificationCode: string;
  qrSvgDataUri: string;
  expiresAtMs: number;
  status: 'pending' | 'declined' | 'expired';
};

function LoginScreen({
  onAuthenticated,
  expiredLifecycleKind,
}: {
  onAuthenticated: () => void;
  expiredLifecycleKind?: string | null;
}) {
  const [error, setError] = useState('');
  const [accountErrorCode, setAccountErrorCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalState, setApprovalState] = useState<BrowserApprovalState | null>(null);
  const [approvalRemainingSeconds, setApprovalRemainingSeconds] = useState(0);
  const [pendingHttpConfirmOrigin, setPendingHttpConfirmOrigin] = useState<string | null>(null);
  const pendingHttpPasswordRef = useRef<string>('');
  const pendingHttpFormRef = useRef<HTMLFormElement | null>(null);
  const [handoffStateToken, setHandoffStateToken] = useState<string | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('passkey_handoff_state')?.trim() || null;
    } catch {
      return null;
    }
  });
  const [loginOptions, setLoginOptions] = useState<HostZeroTrustLoginOptions>({
    zero_trust_host_login: true,
    host_name: null,
    passkey_available: false,
    passkey_count: 0,
    passkey_rp_id: null,
    passkey_custom_handoff_url: null,
    phone_approval_available: false,
    phone_approval_count: 0,
    password_login_available: true,
    account_login_available: false,
    provider: null,
  });
  const gate = useSyncExternalStore(subscribeRestartLoginGate, () => restartLoginGate);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const gateBlocked = gate.phase === 'blocked' || gate.phase === 'checking';
  const webAuthnSupported = isWebAuthnPasskeySupported();
  const showPasskeyButton =
    Boolean(loginOptions.passkey_custom_handoff_url) ||
    (loginOptions.passkey_available && webAuthnSupported);
  const showPhoneApprovalButton = loginOptions.phone_approval_available;
  const showZeroTrustPrimary = showPasskeyButton || showPhoneApprovalButton;
  const anyMethodBusy = busy || passkeyBusy || approvalBusy;
  const displayError =
    error ||
    (accountErrorCode ? formatAccountLoginErrorMessage(accountErrorCode, loginOptions.provider) : '');
  // P578: when the Host cannot be reached, the expired notice is not the cause; show only the
  // Host-unavailable error.
  const gateNotice =
    displayError === HOST_LOGIN_UNAVAILABLE_COPY &&
    (gate.notice === HOST_SESSION_EXPIRED_NOTICE_COPY ||
      gate.notice === HOST_SESSION_INACTIVITY_EXPIRED_NOTICE_COPY)
      ? ''
      : gate.notice;

  const finalizeAuthenticatedSession = useCallback(
    async (token?: string | null, form?: HTMLFormElement | null) => {
      clearAutoAccountLoginGuard();
      const nextEpoch = bumpHostAuthBoundarySessionEpoch();
      if (token && token.trim()) {
        window.localStorage.setItem('oysterun_token', token);
        // beta.32 doLogin saveOysterunCapacitorDashboardToken: the App keeps this sign-in (R1027-OW18).
        saveOysterunCapacitorDashboardToken(token);
      } else {
        window.localStorage.removeItem('oysterun_token');
      }
      clearPendingLogout();
      setHostSignInExpiredMark(false);
      if (typeof setManagedHostConfirmedAuthentication === 'function') {
        setManagedHostConfirmedAuthentication(true, { authEpoch: nextEpoch });
      }
      await refreshManagedHostAuthentication();
      await recoverStaleCleanSessionPath();
      if (consumeRestartLoginReturnPending()) replaceRouteForRestartLoginReturn();
      else returnToPageAfterExpiredSignIn();
      setRestartLoginGate({ phase: 'none', notice: '' });
      setApprovalState(null);
      form?.reset();
      onAuthenticated();
      window.dispatchEvent(new CustomEvent(OYSTERUN_HOST_AUTH_CHANGED_EVENT));
    },
    [onAuthenticated]
  );

  useEffect(() => {
    if (gate.phase !== 'blocked') return;
    // beta.32 showHostRestartLoginBlockedState empties the password field.
    if (passwordRef.current) passwordRef.current.value = '';
    setError('');
    setAccountErrorCode(null);
    setApprovalState(null);
    setPendingHttpConfirmOrigin(null);
    pendingHttpPasswordRef.current = '';
  }, [gate.phase]);

  // P851: fetch minimal zero-trust login options (/auth/login-options, zero PII) on mount.
  useEffect(() => {
    let cancelled = false;
    void fetch('/auth/login-options', {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Record<string, unknown> | null) => {
        if (cancelled || !data) return;
        const provider =
          data.provider === 'apple' || data.provider === 'google' ? data.provider : null;
        const passkeyEnrolled = data.passkey_enrolled === true || data.passkey_available === true && (Number(data.passkey_count) || 0) > 0;
        const requiresCustomHandoff = data.passkey_requires_custom_handoff === true;
        setLoginOptions({
          zero_trust_host_login: data.zero_trust_login !== false && data.zero_trust_host_login !== false,
          host_name:
            typeof data.host_display_name === 'string' && data.host_display_name.trim()
              ? data.host_display_name.trim()
              : typeof data.host_name === 'string' && data.host_name.trim()
                ? data.host_name.trim()
                : null,
          passkey_available: data.passkey_available === true && (data.passkey_enrolled === true || requiresCustomHandoff),
          passkey_count: Number(data.passkey_count) || (passkeyEnrolled ? 1 : 0),
          passkey_rp_id: typeof data.passkey_rp_id === 'string' ? data.passkey_rp_id : null,
          passkey_custom_handoff_url: requiresCustomHandoff ? '/auth/passkey/custom-handoff/start' : null,
          phone_approval_available:
            data.phone_approval_available === true && data.has_paired_native_device === true,
          phone_approval_count: Number(data.phone_approval_count) || (data.has_paired_native_device === true ? 1 : 0),
          password_login_available: data.password_available !== false && data.password_login_available !== false,
          account_login_available: false,
          provider,
        });
      })
      .catch(() => {
        if (cancelled) return;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // P851: strip any legacy query parameters or Custom Address handoff error from the URL cleanly.
  useEffect(() => {
    const captured = takePendingAccountLoginParams();
    if (captured.accountLoginError) {
      if (
        captured.accountLoginError === 'host_restart_in_progress' ||
        captured.accountLoginError === 'host_restart_state_unavailable'
      ) {
        setAccountErrorCode(null);
        setError('');
        startOysterunHostRestartLoginGatePoll({
          restartReturn: true,
          sawBlocked: captured.accountLoginError === 'host_restart_in_progress',
        });
        return;
      }
      setAccountErrorCode(captured.accountLoginError);
      setError('');
    }
    try {
      const current = new URL(window.location.href);
      const handoffError = current.searchParams.get('passkey_handoff_error');
      const handoffState = current.searchParams.get('passkey_handoff_state');
      if (handoffError) {
        setError(
          handoffError === 'invalid_or_expired'
            ? 'Passkey sign-in expired or could not be verified for this Custom Address. Try again.'
            : `Passkey sign-in failed (${handoffError}).`
        );
        current.searchParams.delete('passkey_handoff_error');
        window.history.replaceState(null, '', `${current.pathname}${current.search}${current.hash}`);
      }
      if (handoffState && handoffState.trim()) {
        setHandoffStateToken(handoffState.trim());
      }
    } catch {
      // Ignore URL parsing errors.
    }
  }, []);

  const startPasskeyLogin = useCallback(async () => {
    if (gateBlocked || anyMethodBusy) return;
    setError('');
    setAccountErrorCode(null);
    setApprovalState(null);
    // Custom Address login-time handoff to permanent h-<id> RP ID origin:
    if (loginOptions.passkey_custom_handoff_url && !handoffStateToken) {
      const nextPath = `${window.location.pathname}${window.location.search}`;
      const sep = loginOptions.passkey_custom_handoff_url.includes('?') ? '&' : '?';
      window.location.assign(
        `${loginOptions.passkey_custom_handoff_url}${sep}next=${encodeURIComponent(nextPath)}`
      );
      return;
    }
    if (!isWebAuthnPasskeySupported()) {
      setError('Passkey sign-in requires HTTPS (or localhost) in a supported browser.');
      return;
    }
    setPasskeyBusy(true);
    try {
      const optionsRes = await fetch('/auth/passkey/login/options', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(handoffStateToken ? { handoff_state: handoffStateToken } : {}),
      });
      const hostUnavailable = await isManagedHostUnavailableResponse(optionsRes);
      const optionsPayload = (await optionsRes.json().catch(() => ({}))) as {
        ceremony_id?: string;
        publicKey?: Parameters<typeof buildWebAuthnPublicKeyRequestOptions>[0];
        error?: string;
        code?: string;
      };
      if (hostUnavailable) throw new Error(HOST_LOGIN_UNAVAILABLE_COPY);
      if (
        optionsPayload.code === 'host_restart_in_progress' ||
        optionsPayload.code === 'host_restart_state_unavailable'
      ) {
        startOysterunHostRestartLoginGatePoll({
          restartReturn: true,
          sawBlocked: optionsPayload.code === 'host_restart_in_progress',
        });
        return;
      }
      if (!optionsRes.ok || !optionsPayload.ceremony_id || !optionsPayload.publicKey) {
        throw new Error(optionsPayload.error || 'Could not start Passkey sign-in.');
      }

      const credential = (await navigator.credentials.get({
        publicKey: buildWebAuthnPublicKeyRequestOptions(optionsPayload.publicKey),
      })) as PublicKeyCredential | null;
      if (!credential) {
        throw new Error('Passkey sign-in was cancelled.');
      }

      const serialized = serializeWebAuthnAssertionCredential(credential);
      const verifyRes = await fetch('/auth/passkey/login/verify', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ceremony_id: optionsPayload.ceremony_id,
          credential_id: serialized.rawId || serialized.id,
          client_data_json: serialized.response.clientDataJSON,
          authenticator_data: serialized.response.authenticatorData,
          signature: serialized.response.signature,
          ...(handoffStateToken ? { handoff_state: handoffStateToken } : {}),
        }),
      });
      const verifyUnavailable = await isManagedHostUnavailableResponse(verifyRes);
      const verifyPayload = (await verifyRes.json().catch(() => ({}))) as {
        token?: string;
        handoff_redirect_url?: string;
        redirect_url?: string;
        error?: string;
        code?: string;
      };
      if (verifyUnavailable) throw new Error(HOST_LOGIN_UNAVAILABLE_COPY);
      if (!verifyRes.ok) {
        throw new Error(verifyPayload.error || `Passkey verification failed (HTTP ${verifyRes.status}).`);
      }
      const nextRedirect = verifyPayload.handoff_redirect_url || verifyPayload.redirect_url;
      if (nextRedirect) {
        window.location.assign(nextRedirect);
        return;
      }
      await finalizeAuthenticatedSession(verifyPayload.token ?? null);
    } catch (passkeyErr) {
      if (restartLoginGate.phase === 'ready') setRestartLoginGate({ phase: 'none', notice: '' });
      const msg =
        passkeyErr instanceof Error
          ? passkeyErr.name === 'NotAllowedError'
            ? 'Passkey sign-in was cancelled or timed out.'
            : passkeyErr.message
          : 'Passkey sign-in failed.';
      setError(msg);
    } finally {
      setPasskeyBusy(false);
    }
  }, [anyMethodBusy, finalizeAuthenticatedSession, gateBlocked, handoffStateToken, loginOptions.passkey_custom_handoff_url]);

  const startPhoneApproval = useCallback(async () => {
    if (gateBlocked || anyMethodBusy) return;
    setApprovalBusy(true);
    setError('');
    setAccountErrorCode(null);
    try {
      const response = await fetch('/auth/browser-approval/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const hostUnavailable = await isManagedHostUnavailableResponse(response);
      const payload = (await response.json().catch(() => ({}))) as {
        transaction_id?: string;
        browser_poll_secret?: string;
        verification_code?: string;
        qr_svg_data_uri?: string;
        expires_at?: string;
        expires_at_ms?: number;
        expires_in_seconds?: number;
        error?: string;
        code?: string;
      };
      if (hostUnavailable) throw new Error(HOST_LOGIN_UNAVAILABLE_COPY);
      if (
        payload.code === 'host_restart_in_progress' ||
        payload.code === 'host_restart_state_unavailable'
      ) {
        startOysterunHostRestartLoginGatePoll({
          restartReturn: true,
          sawBlocked: payload.code === 'host_restart_in_progress',
        });
        return;
      }
      if (
        !response.ok ||
        !payload.transaction_id ||
        !payload.browser_poll_secret ||
        !payload.verification_code ||
        !payload.qr_svg_data_uri
      ) {
        throw new Error(payload.error || 'Could not start phone approval QR.');
      }
      const parsedExpiry = Number.isFinite(payload.expires_at_ms)
        ? Number(payload.expires_at_ms)
        : payload.expires_at
          ? Date.parse(payload.expires_at)
          : NaN;
      const expiresAtMs = Number.isFinite(parsedExpiry)
        ? parsedExpiry
        : Date.now() + (Number(payload.expires_in_seconds) || 60) * 1000;
      setApprovalState({
        transactionId: payload.transaction_id,
        browserPollSecret: payload.browser_poll_secret,
        verificationCode: payload.verification_code,
        qrSvgDataUri: payload.qr_svg_data_uri,
        expiresAtMs,
        status: 'pending',
      });
      setApprovalRemainingSeconds(Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000)));
    } catch (approvalErr) {
      if (restartLoginGate.phase === 'ready') setRestartLoginGate({ phase: 'none', notice: '' });
      setError(approvalErr instanceof Error ? approvalErr.message : 'Could not start phone approval.');
    } finally {
      setApprovalBusy(false);
    }
  }, [anyMethodBusy, gateBlocked]);

  // Live 60s countdown + polling for Phone App QR browser approval.
  useEffect(() => {
    if (!approvalState || approvalState.status !== 'pending') return;
    let cancelled = false;
    const tickTimer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((approvalState.expiresAtMs - Date.now()) / 1000));
      setApprovalRemainingSeconds(remaining);
      if (remaining <= 0) {
        setApprovalState((current) =>
          current && current.transactionId === approvalState.transactionId && current.status === 'pending'
            ? { ...current, status: 'expired' }
            : current
        );
      }
    }, 500);
    const pollTimer = window.setInterval(() => {
      void (async () => {
        try {
          const res = await fetch('/auth/browser-approval/redeem', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              transaction_id: approvalState.transactionId,
              browser_poll_secret: approvalState.browserPollSecret,
            }),
          });
          if (cancelled) return;
          const payload = (await res.json().catch(() => ({}))) as {
            status?: string;
            token?: string;
            error?: string;
          };
          if (cancelled) return;
          if (res.ok && payload.status === 'approved') {
            await finalizeAuthenticatedSession(payload.token ?? null);
            return;
          }
          if (payload.status === 'declined' || res.status === 403) {
            setApprovalState((current) =>
              current && current.transactionId === approvalState.transactionId
                ? { ...current, status: 'declined' }
                : current
            );
            setError('Sign-in request was declined on your phone.');
            return;
          }
          if (payload.status === 'expired' || res.status === 410 || res.status === 404) {
            setApprovalState((current) =>
              current && current.transactionId === approvalState.transactionId
                ? { ...current, status: 'expired' }
                : current
            );
          }
        } catch {
          // Transient poll failure: retry on next interval until expiry.
        }
      })();
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(tickTimer);
      window.clearInterval(pollTimer);
    };
  }, [approvalState, finalizeAuthenticatedSession]);

  const performPasswordLogin = useCallback(
    async (password: string, form?: HTMLFormElement | null) => {
      if (!password || gateBlocked) return;
      setBusy(true);
      setError('');
      setAccountErrorCode(null);
      try {
        const response = await fetch('/auth/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password }),
        });
        const hostUnavailable = await isManagedHostUnavailableResponse(response);
        const payload = (await response.json().catch(() => ({}))) as {
          token?: string;
          error?: string;
          code?: string;
        };
        if (hostUnavailable) throw new Error(HOST_LOGIN_UNAVAILABLE_COPY);
        if (
          payload.code === 'host_restart_in_progress' ||
          payload.code === 'host_restart_state_unavailable'
        ) {
          // beta.32 doLogin: a restart-gate answer enters the gate, not an error.
          startOysterunHostRestartLoginGatePoll({
            restartReturn: true,
            sawBlocked: payload.code === 'host_restart_in_progress',
          });
          return;
        }
        if (!response.ok || !payload.token) {
          throw new Error(payload.error || `Login failed (HTTP ${response.status})`);
        }
        await finalizeAuthenticatedSession(payload.token, form);
      } catch (loginError) {
        // beta.32 doLogin clears the login notice beside an ordinary error.
        if (restartLoginGate.phase === 'ready') setRestartLoginGate({ phase: 'none', notice: '' });
        setError(loginError instanceof Error ? loginError.message : 'Could not open Oysterun.');
      } finally {
        setBusy(false);
      }
    },
    [finalizeAuthenticatedSession, gateBlocked]
  );

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const password = String(new FormData(form).get('password') ?? '');
    if (!password || gateBlocked || anyMethodBusy) return;
    // Owner 2026-12-24 P851/P852 amendment: non-loopback http:// Host Password sign-in
    // requires an explicit P449 OysterunOverlay security confirmation naming the exact http:// origin,
    // with default focus on Cancel so Enter never bypasses the warning.
    if (isNonLoopbackHttpUrl(window.location.origin)) {
      pendingHttpPasswordRef.current = password;
      pendingHttpFormRef.current = form;
      setPendingHttpConfirmOrigin(window.location.origin);
      return;
    }
    await performPasswordLogin(password, form);
  };

  return (
    <div className="oysterun-host-login" data-oysterun-react-login="true">
      <form className="oysterun-host-login-card" onSubmit={submit}>
        <span className="oysterun-host-login-eyebrow">
          {loginOptions.host_name || 'This Host'}
        </span>
        <h1>Oysterun</h1>
        <p>
          {handoffStateToken
            ? 'Verify with your Passkey on this Host to finish signing in to your Custom Address.'
            : 'Host-controlled zero-trust sign-in. Authenticate directly with your Host using a Passkey, your paired Phone App, or your Host password.'}
        </p>
        {expiredLifecycleKind !== undefined ? (
          <div className="oysterun-host-login-notice is-error" role="status">
            <strong>{HOST_RESTART_LOGIN_EXPIRED_TITLE}</strong>
            <span>{hostRestartLoginExpiredDetail(expiredLifecycleKind ?? undefined)}</span>
          </div>
        ) : null}
        {gateNotice ? (
          <div className={`oysterun-host-login-notice${gate.noticeIsError ? ' is-error' : ''}`} role="status">
            {gateNotice}
          </div>
        ) : null}
        {displayError ? (
          <div className="oysterun-host-login-error" role="alert" data-account-login-error={accountErrorCode || undefined}>
            {displayError}
          </div>
        ) : null}
        {showZeroTrustPrimary ? (
          <>
            <div className="oysterun-host-login-primary-actions" data-testid="oysterun-zero-trust-login-actions">
              {showPasskeyButton ? (
                <button
                  type="button"
                  className="oysterun-host-login-primary-btn is-passkey"
                  data-testid="oysterun-passkey-login-btn"
                  disabled={anyMethodBusy || gateBlocked}
                  onClick={() => void startPasskeyLogin()}
                >
                  <span>
                    {passkeyBusy
                      ? 'Waiting for Passkey…'
                      : handoffStateToken
                        ? 'Continue with Passkey'
                        : 'Sign in with Passkey'}
                  </span>
                </button>
              ) : null}
              {showPhoneApprovalButton ? (
                <button
                  type="button"
                  className="oysterun-host-login-primary-btn is-phone-qr"
                  data-testid="oysterun-phone-approval-btn"
                  disabled={anyMethodBusy || gateBlocked}
                  onClick={() => void startPhoneApproval()}
                >
                  <span>
                    {approvalBusy
                      ? 'Generating approval QR…'
                      : approvalState?.status === 'pending'
                        ? 'Refresh Phone Approval QR'
                        : 'Approve with Phone App'}
                  </span>
                </button>
              ) : null}
            </div>
            {approvalState ? (
              <div
                className="oysterun-host-login-approval-panel"
                data-testid="oysterun-browser-approval-panel"
              >
                {approvalState.status === 'pending' ? (
                  <>
                    <div className="oysterun-host-login-approval-header">
                      <strong>Scan with your paired Oysterun Phone App</strong>
                      <span
                        className="oysterun-host-login-approval-countdown"
                        data-testid="oysterun-browser-approval-countdown"
                      >
                        Expires in {approvalRemainingSeconds}s
                      </span>
                    </div>
                    <img
                      src={approvalState.qrSvgDataUri}
                      alt="Phone approval QR code"
                      className="oysterun-host-login-approval-qr"
                      data-testid="oysterun-browser-approval-qr"
                    />
                    <div className="oysterun-host-login-approval-code-block">
                      <span className="oysterun-host-login-approval-code-label">
                        Match this 4-digit code on your phone
                      </span>
                      <code
                        className="oysterun-host-login-approval-code"
                        data-testid="oysterun-browser-approval-code"
                      >
                        {approvalState.verificationCode}
                      </code>
                    </div>
                    <button
                      type="button"
                      className="oysterun-host-login-secondary-link"
                      onClick={() => setApprovalState(null)}
                    >
                      Cancel QR approval
                    </button>
                  </>
                ) : (
                  <div className="oysterun-host-login-approval-ended">
                    <span>
                      {approvalState.status === 'declined'
                        ? 'Approval was declined on your phone.'
                        : 'Approval QR expired.'}
                    </span>
                    <button
                      type="button"
                      className="oysterun-host-login-secondary-link"
                      disabled={anyMethodBusy || gateBlocked}
                      onClick={() => void startPhoneApproval()}
                    >
                      Generate new approval QR
                    </button>
                  </div>
                )}
              </div>
            ) : null}
            <div className="oysterun-host-login-divider" aria-hidden="true">
              <span>or use Host Password</span>
            </div>
          </>
        ) : null}
        <label
          htmlFor="oysterun-host-login-password"
          className={showZeroTrustPrimary ? 'has-account-divider' : undefined}
        >
          Host Password
        </label>
        <input
          id="oysterun-host-login-password"
          name="password"
          autoComplete="current-password"
          type="password"
          placeholder="••••••••"
          autoFocus={!showZeroTrustPrimary}
          ref={passwordRef}
          disabled={gateBlocked || passkeyBusy || approvalBusy}
        />
        <button type="submit" disabled={anyMethodBusy || gateBlocked}>
          {gate.phase === 'checking'
            ? 'Checking...'
            : gate.phase === 'blocked'
              ? 'Restarting...'
              : busy
                ? 'Opening…'
                : 'Open Oysterun'}
        </button>
      </form>
      <OysterunOverlay
        open={Boolean(pendingHttpConfirmOrigin)}
        title="Sign in over unencrypted HTTP?"
        testId="oysterun-http-password-confirm-overlay"
        backdropClassName="oysterun-host-login-overlay-backdrop"
        actions={[
          {
            label: 'Cancel',
            kind: 'secondary',
            buttonProps: {
              autoFocus: true,
              'data-testid': 'oysterun-http-confirm-cancel',
            },
            onClick: () => {
              setPendingHttpConfirmOrigin(null);
              pendingHttpPasswordRef.current = '';
              pendingHttpFormRef.current = null;
            },
          },
          {
            label: 'Continue over HTTP',
            kind: 'danger',
            buttonProps: {
              'data-testid': 'oysterun-http-confirm-continue',
            },
            onClick: () => {
              const pwd = pendingHttpPasswordRef.current;
              const frm = pendingHttpFormRef.current;
              setPendingHttpConfirmOrigin(null);
              pendingHttpPasswordRef.current = '';
              pendingHttpFormRef.current = null;
              void performPasswordLogin(pwd, frm);
            },
          },
        ]}
      >
        <p>
          You are about to send your Host password to{' '}
          <strong data-testid="oysterun-http-confirm-origin">{pendingHttpConfirmOrigin}</strong> over
          an unencrypted HTTP connection.
        </p>
        <p>
          Anyone on this network may be able to read your password in transit. Use HTTPS or local
          SSH port forwarding whenever possible.
        </p>
      </OysterunOverlay>
    </div>
  );
}

export function OysterunHostAuthBoundary({ children }: { children: ReactNode }) {
  const [state, setStateRaw] = useState<'checking' | 'authenticated' | 'unauthenticated' | 'setup'>('checking');
  // P539 follow-up: whether this tab shows the login, read by the refused-request listener.
  const stateRef = useRef(state);
  const setState = useCallback(
    (nextState: 'checking' | 'authenticated' | 'unauthenticated' | 'setup') => {
      stateRef.current = nextState;
      hostAuthBoundaryCurrentState = nextState;
      if (typeof setManagedHostConfirmedAuthentication === 'function') {
        if (nextState === 'authenticated') {
          setManagedHostConfirmedAuthentication(true, { authEpoch: hostAuthBoundarySessionEpoch });
        } else if (nextState === 'unauthenticated' || nextState === 'setup') {
          setManagedHostConfirmedAuthentication(false, {
            authEpoch: hostAuthBoundarySessionEpoch,
            closeExistingPeer: true,
          });
        }
      }
      setStateRaw(nextState);
    },
    []
  );
  stateRef.current = state;
  hostAuthBoundaryCurrentState = state;
  const [expiredLifecycleKind, setExpiredLifecycleKind] = useState<string | null | undefined>(() => {
    const stored = window.sessionStorage.getItem(HOST_RESTART_LOGIN_EXPIRED_KIND_STORAGE_KEY);
    return stored === null ? undefined : stored || null;
  });
  const [checkingMessage, setCheckingMessage] = useState('');
  const [authReconnectUnknown, setAuthReconnectUnknown] = useState<{
    visible: boolean;
    showLogoutOption: boolean;
  }>({ visible: false, showLogoutOption: false });
  const appRetryTimer = useRef<number | null>(null);
  const browserRetryTimer = useRef<number | null>(null);
  const reconnectTimer = useRef<number | null>(null);
  const reconnectMessageTimer = useRef<number | null>(null);
  const appCheckGeneration = useRef(0);
  const browserCheckGeneration = useRef(0);
  const reconnectCheckGeneration = useRef(0);
  const cancelAppCheck = useCallback(() => {
    appCheckGeneration.current += 1;
    if (appRetryTimer.current !== null) {
      window.clearTimeout(appRetryTimer.current);
      appRetryTimer.current = null;
    }
  }, []);
  const cancelReconnectCheck = useCallback(() => {
    reconnectCheckGeneration.current += 1;
    if (reconnectTimer.current !== null) {
      window.clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
  }, []);
  const clearReconnectUnknown = useCallback(() => {
    if (reconnectMessageTimer.current !== null) {
      window.clearTimeout(reconnectMessageTimer.current);
      reconnectMessageTimer.current = null;
    }
    setAuthReconnectUnknown({ visible: false, showLogoutOption: false });
  }, []);
  const noteReconnectUnknown = useCallback((showLogoutOption: boolean) => {
    setAuthReconnectUnknown((current) => ({
      ...current,
      showLogoutOption: current.showLogoutOption || showLogoutOption,
    }));
    if (reconnectMessageTimer.current !== null) return;
    reconnectMessageTimer.current = window.setTimeout(() => {
      reconnectMessageTimer.current = null;
      setAuthReconnectUnknown((current) => ({ ...current, visible: true }));
      setState('checking');
    }, HOST_AUTH_RECONNECT_MESSAGE_DELAY_MS);
  }, []);
  const cancelBrowserCheck = useCallback(() => {
    browserCheckGeneration.current += 1;
    if (browserRetryTimer.current !== null) {
      window.clearTimeout(browserRetryTimer.current);
      browserRetryTimer.current = null;
    }
  }, []);
  const check = useCallback(() => {
    cancelAppCheck();
    cancelBrowserCheck();
    cancelReconnectCheck();
    clearReconnectUnknown();
    setState('checking');
    if (isOysterunCapacitorDashboardAuthRuntime()) {
      // R1027-OW18: the iOS App follows beta.32; the browser path below is unchanged.
      if (!storedToken()) {
        // beta.32 index.template.html:46692: the App bootstrap restores the Keychain token.
        redirectToOysterunCapacitorBootstrapForRecovery();
        return;
      }
      setCheckingMessage('');
      const generation = appCheckGeneration.current;
      noteReconnectUnknown(false);
      const runAppCheck = () => {
        appRetryTimer.current = null;
        const epochAtCheck = hostAuthBoundarySessionEpoch;
        void checkAppAuthentication().then((result) => {
          if (
            generation !== appCheckGeneration.current ||
            epochAtCheck !== hostAuthBoundarySessionEpoch
          ) {
            return;
          }
          if (result.status === 'valid') {
            clearReconnectUnknown();
            setCheckingMessage('');
            setHostSignInExpiredMark(false);
            endExpiredHostAuthReconnectState();
            setState('authenticated');
            return;
          }
          if (!storedToken() && redirectToOysterunCapacitorBootstrapForRecovery()) return;
          if (result.status === 'really_expired') {
            clearReconnectUnknown();
            if (result.reason === 'remote_revoked') {
              stopHostFeedsAndTransportForRevocation();
            } else {
              bumpHostAuthBoundarySessionEpoch();
            }
            redirectToOysterunCapacitorBootstrapAfterLogout(
              result.reason === 'inactivity_expired'
                ? { reason: 'inactivity_expired' }
                : result.reason === 'remote_revoked'
                  ? { reason: 'remote_revoked', ...(result.code ? { code: result.code } : {}) }
                  : undefined
            );
            return;
          }
          // beta.32 showConnectivityUnknownState + scheduleDashboardConnectivityRetry.
          setCheckingMessage(OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_COPY);
          noteReconnectUnknown(result.showLogoutOption);
          appRetryTimer.current = window.setTimeout(
            runAppCheck,
            OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_MS
          );
        });
      };
      runAppCheck();
      return;
    }
    const loggedOut = () => {
      clearReconnectUnknown();
      if (!isOysterunNativeApp() && window.location.pathname === '/app/setup') {
        void fetch('/setup/status', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        })
          .then((res) => (res.ok ? res.json() : null))
          .then((payload: { setup_required?: unknown } | null) => {
            if (generation !== browserCheckGeneration.current) return;
            if (payload?.setup_required === true) {
              setState('setup');
              return;
            }
            setState('unauthenticated');
            void initializeLoggedOutLoginAvailability();
          })
          .catch(() => {
            if (generation !== browserCheckGeneration.current) return;
            setState('unauthenticated');
            void initializeLoggedOutLoginAvailability();
          });
        return;
      }
      // A StrictMode remount or overlapping auth-change check can receive a
      // generic 401 after the first request consumed the Host's recovery hash.
      // Preserve a specific expiry reason until a successful sign-in clears it.
      setState('unauthenticated');
      void initializeLoggedOutLoginAvailability();
    };
    const generation = browserCheckGeneration.current;
    let transportFailed = false;
    // P825 H29 (Auth 2b): start the 10s reconnect-unknown countdown before the first check when a
    // stored token exists, so a hung initial /auth/status surfaces the existing reconnect/logout screen.
    if (storedToken()) noteReconnectUnknown(true);
    const runBrowserCheck = () => {
      browserRetryTimer.current = null;
      const epochAtCheck = hostAuthBoundarySessionEpoch;
      void checkBrowserAuthentication().then((result) => {
        if (
          generation !== browserCheckGeneration.current ||
          epochAtCheck !== hostAuthBoundarySessionEpoch
        ) {
          return;
        }
        if (result.status === 'authenticated') {
          clearReconnectUnknown();
          setCheckingMessage('');
          setHostSignInExpiredMark(false);
          // A transport failure above set "reconnecting"; the Host answered
          // with the stored sign-in, so it is back (VM-P454 2026-11-03: the
          // state stayed "reconnecting" and the Chat never retried). Without
          // a failure nothing was restored (VM-P447 2026-11-03: every Chat
          // entry rebuilt its client while the first one was loading).
          if (transportFailed) setHostAuthReconnectState('restored');
          endExpiredHostAuthReconnectState();
          setState('authenticated');
          return;
        }
        if (result.status === 'restart_recovery_expired') {
          clearReconnectUnknown();
          setHostAuthReconnectState('expired');
          bumpHostAuthBoundarySessionEpoch();
          window.sessionStorage.setItem(
            HOST_RESTART_LOGIN_EXPIRED_KIND_STORAGE_KEY,
            result.lifecycleKind ?? ''
          );
          window.localStorage.removeItem('oysterun_token');
          setHostSignInExpiredMark(true);
          setRestartLoginGate({
            phase: 'none',
            notice: '',
          });
          setExpiredLifecycleKind(result.lifecycleKind ?? null);
          setState('unauthenticated');
          return;
        }
        if (result.status === 'inactivity_expired' || result.status === 'remote_revoked') {
          clearReconnectUnknown();
          setHostAuthReconnectState('expired');
          if (result.status === 'remote_revoked') {
            stopHostFeedsAndTransportForRevocation();
          } else {
            bumpHostAuthBoundarySessionEpoch();
          }
          if (
            redirectToOysterunCapacitorBootstrapAfterLogout({
              reason: result.status,
              ...(result.status === 'remote_revoked' && result.code ? { code: result.code } : {}),
            })
          ) {
            return;
          }
          if (
            result.status === 'remote_revoked' &&
            redirectManagedWebToTrustedMyHostsAfterRevocation(result.code)
          ) {
            return;
          }
          window.localStorage.removeItem('oysterun_token');
          setHostSignInExpiredMark(true);
          try {
            window.sessionStorage.setItem(
              OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY,
              result.status === 'remote_revoked' ? 'remote_revoked' : 'inactivity_expired'
            );
            if (result.status === 'remote_revoked' && result.code) {
              window.sessionStorage.setItem('oysterun.utility-login-notice-code', result.code);
            } else {
              window.sessionStorage.removeItem('oysterun.utility-login-notice-code');
            }
          } catch {
            // Still opens the login screen.
          }
          loggedOut();
          return;
        }
        loggedOut();
      })
        .catch((error: unknown) => {
          if (
            generation !== browserCheckGeneration.current ||
            epochAtCheck !== hostAuthBoundarySessionEpoch
          ) {
            return;
          }
          // P684: without a stored code the 30-day sign-in cookie may still be
          // valid (Safari drops script storage after 7 days). An HTTP answer that
          // is not the Host's refusal (a Relay page, a 5xx) keeps retrying below.
          // The Host's own 401/403, and no answer at all (the logged-out entry's
          // "waiting for the Host" sign-in page, P463/P578), show the login page.
          const answeredStatus = (error as { oysterunAuthStatus?: number } | null)?.oysterunAuthStatus;
          if (
            !storedToken() &&
            (answeredStatus === undefined || answeredStatus === 401 || answeredStatus === 403)
          ) {
            loggedOut();
            return;
          }
          // P437 / P825 H29: a transport failure is restart connectivity, not proof that
          // the stored sign-in was rejected. Keep the token, retry, and arm the 10s
          // existing "Can't reach the Host right now" + "More options" screen (covers Safari 5xx too).
          transportFailed = true;
          setHostAuthReconnectState('reconnecting');
          noteReconnectUnknown(true);
          setCheckingMessage(OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_COPY);
          browserRetryTimer.current = window.setTimeout(
            runBrowserCheck,
            OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_MS
          );
        });
    };
    runBrowserCheck();
  }, [cancelAppCheck, cancelBrowserCheck, cancelReconnectCheck, clearReconnectUnknown, noteReconnectUnknown]);
  // P437: downtime is not authentication loss. Keep the browser/App token and
  // routed page while the Host is unreachable; only a real 401/403 expires it.
  const enterRestartGate = useCallback(() => {
    cancelAppCheck();
    cancelReconnectCheck();
    setHostAuthReconnectState('reconnecting');
    noteReconnectUnknown(false);
    const generation = reconnectCheckGeneration.current;
    const run = async () => {
      reconnectTimer.current = null;
      const sentToken = storedToken();
      const sentEpoch = hostAuthBoundarySessionEpoch;
      try {
        const response = await fetchAuthenticationStatus({
          method: 'GET',
          credentials: 'same-origin',
          headers: authHeaders(),
          cache: 'no-store',
        });
        if (
          generation !== reconnectCheckGeneration.current ||
          sentEpoch !== hostAuthBoundarySessionEpoch
        ) {
          return;
        }
        const { payload, rawText } = response.ok
          ? { payload: null, rawText: '' }
          : await readAuthResponsePayloadAndText(response);
        if (
          generation !== reconnectCheckGeneration.current ||
          sentEpoch !== hostAuthBoundarySessionEpoch
        ) {
          return;
        }
        const decision = decideOysterunDashboardAuthentication({
          sentToken,
          currentToken: storedToken(),
          sentEpoch,
          currentEpoch: hostAuthBoundarySessionEpoch,
          responseStatus: response.status,
          responseOk: response.ok,
          payload,
          revocationCode: response.ok ? null : extractRemoteRevocationCode(response, payload, rawText),
        });
        if (decision.status === 'valid') {
          clearReconnectUnknown();
          setHostAuthReconnectState('restored');
          setState('authenticated');
          void showLatestLifecycleResultAfterSignIn().catch(() => undefined);
          return;
        }
        if (decision.status === 'really_expired') {
          clearReconnectUnknown();
          setHostAuthReconnectState('expired');
          const isRestartRecoveryExpired =
            payload?.code === 'dashboard_restart_recovery_expired' ||
            decision.reason === 'restart_recovery_expired';
          const isRemoteRevoked = decision.reason === 'remote_revoked';
          if (isRemoteRevoked) {
            stopHostFeedsAndTransportForRevocation();
          } else {
            bumpHostAuthBoundarySessionEpoch();
          }
          const inactivityReason =
            !isRestartRecoveryExpired && decision.reason === 'inactivity_expired'
              ? 'inactivity_expired'
              : undefined;
          const logoutOptions = isRemoteRevoked
            ? { reason: 'remote_revoked', ...(decision.code ? { code: decision.code } : {}) }
            : inactivityReason
              ? { reason: inactivityReason }
              : undefined;
          if (redirectToOysterunCapacitorBootstrapAfterLogout(logoutOptions)) {
            return;
          }
          if (isRemoteRevoked && redirectManagedWebToTrustedMyHostsAfterRevocation(decision.code)) {
            return;
          }
          window.localStorage.removeItem('oysterun_token');
          setHostSignInExpiredMark(true);
          // P825 H29: split restart_recovery_expired vs inactivity_expired vs generic authentication_required.
          if (isRestartRecoveryExpired) {
            const lifecycleKind = await readCurrentRestartLifecycleKind();
            try {
              window.sessionStorage.setItem(
                HOST_RESTART_LOGIN_EXPIRED_KIND_STORAGE_KEY,
                lifecycleKind ?? ''
              );
            } catch {
              // Still opens the login screen.
            }
            setRestartLoginGate({ phase: 'none', notice: '' });
            setExpiredLifecycleKind(lifecycleKind ?? null);
          } else {
            try {
              window.sessionStorage.removeItem(HOST_RESTART_LOGIN_EXPIRED_KIND_STORAGE_KEY);
              if (isRemoteRevoked) {
                window.sessionStorage.setItem(
                  OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY,
                  'remote_revoked'
                );
              } else if (inactivityReason) {
                window.sessionStorage.setItem(
                  OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY,
                  'inactivity_expired'
                );
              }
            } catch {
              // Still opens the login screen.
            }
            setRestartLoginGate({
              phase: 'none',
              notice: isRemoteRevoked
                ? formatHostSessionRemoteRevokedNotice(decision.code)
                : inactivityReason
                  ? HOST_SESSION_INACTIVITY_EXPIRED_NOTICE_COPY
                  : HOST_SESSION_SIGNED_OUT_NOTICE_COPY,
              noticeIsError: true,
            });
            setExpiredLifecycleKind(undefined);
          }
          setState('unauthenticated');
          return;
        }
        noteReconnectUnknown(decision.showLogoutOption);
      } catch {
        if (
          generation !== reconnectCheckGeneration.current ||
          sentEpoch !== hostAuthBoundarySessionEpoch
        ) {
          return;
        }
        // Connection failure means the Host is still restarting, not logout.
        noteReconnectUnknown(false);
      }
      if (
        generation !== reconnectCheckGeneration.current ||
        sentEpoch !== hostAuthBoundarySessionEpoch
      ) {
        return;
      }
      reconnectTimer.current = window.setTimeout(run, HOST_RESTART_LOGIN_GATE_POLL_MS);
    };
    void run();
  }, [cancelAppCheck, cancelReconnectCheck, clearReconnectUnknown, noteReconnectUnknown]);
  // expireOysterunHostSession: the rejected sign-in is already forgotten locally.
  const enterExpiredSignIn = useCallback(() => {
    bumpHostAuthBoundarySessionEpoch();
    cancelAppCheck();
    cancelBrowserCheck();
    cancelReconnectCheck();
    clearReconnectUnknown();
    if (typeof setManagedHostConfirmedAuthentication === 'function') {
      setManagedHostConfirmedAuthentication(false, {
        authEpoch: hostAuthBoundarySessionEpoch,
        closeExistingPeer: true,
      });
    }
    setOysterunHostSignedIn(false);
    void closeManagedHostBrowserConnection();
    stateRef.current = 'unauthenticated';
    hostAuthBoundaryCurrentState = 'unauthenticated';
    setState('unauthenticated');
    void initializeLoggedOutLoginAvailability();
  }, [cancelAppCheck, cancelBrowserCheck, cancelReconnectCheck, clearReconnectUnknown, setState]);

  const initialHandoff = useRef((window as Window & {
    __oysterunMatchesAppHandoff?: (token: string) => boolean;
  }).__oysterunMatchesAppHandoff);
  useEffect(() => {
    // P827: capture and immediately strip auto_account_login / host_login_code /
    // account_login_error from the URL before auth resolution, even if already signed in.
    capturePendingAccountLoginParams();
    delete (window as Window & { __oysterunMatchesAppHandoff?: unknown }).__oysterunMatchesAppHandoff;
    if (initialHandoff.current?.(storedToken()) && isOysterunCapacitorAppRuntime()) {
      endExpiredHostAuthReconnectState();
      setState('authenticated');
    } else {
      check();
    }
    const onAuthChanged = () => {
      bumpHostAuthBoundarySessionEpoch();
      check();
    };
    window.addEventListener(OYSTERUN_HOST_AUTH_CHANGED_EVENT, onAuthChanged);
    window.addEventListener(OYSTERUN_HOST_RESTART_GATE_EVENT, enterRestartGate);
    window.addEventListener(OYSTERUN_HOST_SESSION_EXPIRED_EVENT, enterExpiredSignIn);
    // P539: any page's refused request (Mail, Scheduler, Explorer, Web, ...) ends the sign-in when the Host confirms.
    const onRequestRejected = (event: Event) => {
      const tokenAtEvent = storedToken();
      const epochAtEvent = hostAuthBoundarySessionEpoch;
      const stateAtEvent = stateRef.current;
      if (!isOysterunHostAuthRejection((event as CustomEvent).detail)) return;
      void askSharedHostSignInDecision().then((decision) => {
        const outcome = resolveOysterunHostRequestRejectionAction({
          tokenAtEvent,
          currentToken: storedToken(),
          epochAtEvent,
          currentEpoch: hostAuthBoundarySessionEpoch,
          stateAtEvent,
          currentState: stateRef.current,
          hasExpiredMark: hasHostSignInExpiredMark(),
          decision,
        });
        if (outcome.action === 'expire_session') {
          expireOysterunHostSession(outcome.reason, outcome.code);
        } else if (outcome.action === 'show_expired_sign_in') {
          if (outcome.markExpired) setHostSignInExpiredMark(true);
          showExpiredOysterunHostSignIn(outcome.reason);
        }
      });
    };
    const onRemoteRevoked = (event: Event) => {
      if (stateRef.current === 'unauthenticated') return;
      const detail = (event as CustomEvent<{ code?: unknown }>).detail;
      const code = typeof detail?.code === 'string' && detail.code.trim() ? detail.code.trim() : undefined;
      expireOysterunHostSession('remote_revoked', code);
    };
    window.addEventListener(OYSTERUN_HOST_REQUEST_REJECTED_EVENT, onRequestRejected);
    window.addEventListener(OYSTERUN_HOST_REMOTE_REVOKED_EVENT_NAME, onRemoteRevoked);
    window.addEventListener(OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT_NAME, onRemoteRevoked);
    // P793: tabs of this site share one sign-in. Another tab forgetting it (Logout, an expired sign-in) shows the login
    // here at once, on the same page, so nothing keeps asking with it; another tab signing in brings this one back to
    // the page it was on (the Chat draft is kept in this page's memory).
    const onSignInChangedInAnotherTab = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage || (event.key !== null && event.key !== 'oysterun_token')) return;
      if (isOysterunCapacitorAppRuntime()) return;
      if (typeof bumpHostAuthBoundarySessionEpoch === 'function') {
        bumpHostAuthBoundarySessionEpoch();
      }
      if (storedToken()) {
        if (stateRef.current !== 'unauthenticated') return;
        // As after signing in here: the Managed WebRTC connection was opened with the earlier sign-in and must be
        // replaced (its requests were refused and shown on Mail), and an expired page returns to where it was.
        void (async () => {
          await refreshManagedHostAuthentication().catch(() => undefined);
          returnToPageAfterExpiredSignIn();
          check();
        })();
        return;
      }
      if (stateRef.current !== 'authenticated') return;
      if (hasHostSignInExpiredMark()) {
        try {
          window.sessionStorage.setItem(OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY, 'expired');
        } catch {
          // The login still opens without the notice.
        }
      }
      enterExpiredSignIn();
    };
    window.addEventListener('storage', onSignInChangedInAnotherTab);
    return () => {
      hostAuthBoundaryCurrentState = 'checking';
      window.removeEventListener('storage', onSignInChangedInAnotherTab);
      window.removeEventListener(OYSTERUN_HOST_REQUEST_REJECTED_EVENT, onRequestRejected);
      window.removeEventListener(OYSTERUN_HOST_REMOTE_REVOKED_EVENT_NAME, onRemoteRevoked);
      window.removeEventListener(OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT_NAME, onRemoteRevoked);
      window.removeEventListener(OYSTERUN_HOST_AUTH_CHANGED_EVENT, onAuthChanged);
      window.removeEventListener(OYSTERUN_HOST_RESTART_GATE_EVENT, enterRestartGate);
      window.removeEventListener(OYSTERUN_HOST_SESSION_EXPIRED_EVENT, enterExpiredSignIn);
      cancelAppCheck();
      cancelBrowserCheck();
      cancelReconnectCheck();
      if (reconnectMessageTimer.current !== null) {
        window.clearTimeout(reconnectMessageTimer.current);
        reconnectMessageTimer.current = null;
      }
    };
  }, [cancelAppCheck, cancelBrowserCheck, cancelReconnectCheck, check, enterExpiredSignIn, enterRestartGate]);

  // P793: signed out, the Session list feed and the unread readers stop asking (they were refused every few seconds);
  // signed in again, they start at once.
  // P867: sync confirmed /auth/status authentication + auth epoch into Managed WebRTC without
  // treating initial !oysterunHostSignedOut as authenticated or exposing HttpOnly Cookie to JS.
  useEffect(() => {
    if (state !== 'checking') setOysterunHostSignedIn(state === 'authenticated');
    if (typeof setManagedHostConfirmedAuthentication === 'function') {
      if (state === 'authenticated') {
        setManagedHostConfirmedAuthentication(true, { authEpoch: hostAuthBoundarySessionEpoch });
      } else if (state === 'unauthenticated' || state === 'setup') {
        setManagedHostConfirmedAuthentication(false, {
          authEpoch: hostAuthBoundarySessionEpoch,
          closeExistingPeer: true,
        });
      }
    }
  }, [state]);

  useEffect(() => {
    if (state !== 'authenticated') return;
    // beta.32 maybeAutoRegisterOysterunIOSPush ran after interactive login and
    // after a persisted signed-in App boot. This boundary owns both Host-page
    // transitions, including routes where no Chat has mounted.
    void ensureOysterunIOSPushRegistered();
    // P437: every already-signed-in page load checks the latest P450 result.
    // Let the child App shell subscribe to shell notices first; the presenter
    // marks a result seen as soon as it publishes, so publishing before that
    // subscription would lose the notice permanently on this browser.
    const lifecycleNoticeTimer = window.setTimeout(() => {
      void showLatestLifecycleResultAfterSignIn().catch(() => undefined);
    }, 0);
    return () => window.clearTimeout(lifecycleNoticeTimer);
  }, [state]);

  if (state === 'checking') {
    return (
      <OysterunPageLoadingCard
        authCheck
        title={authReconnectUnknown.visible ? HOST_AUTH_RECONNECT_TITLE : 'Opening Oysterun...'}
        copy={authReconnectUnknown.visible ? HOST_AUTH_RECONNECT_DETAIL : checkingMessage || 'Loading sessions...'}
      >
        {authReconnectUnknown.visible && authReconnectUnknown.showLogoutOption ? (
          <>
            <p className="oysterun-web-chat-loading-copy">{HOST_AUTH_RECONNECT_WAIT_DETAIL}</p>
            <details className="oysterun-host-auth-reconnect-options">
              <summary><OysterunChevron variant="inline" size={16} /><span>More options</span></summary>
              <button type="button" onClick={() => void logoutOysterunHost()}>
                {HOST_AUTH_RECONNECT_LOGOUT_LABEL}
              </button>
              <small>{HOST_AUTH_RECONNECT_LOGOUT_NOTE}</small>
            </details>
          </>
        ) : null}
      </OysterunPageLoadingCard>
    );
  }
  if (state === 'unauthenticated') {
    return (
      <LoginScreen
        expiredLifecycleKind={expiredLifecycleKind}
        onAuthenticated={() => {
          try {
            window.sessionStorage.removeItem(HOST_RESTART_LOGIN_EXPIRED_KIND_STORAGE_KEY);
            window.sessionStorage.removeItem(OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY);
          } catch {
            // Storage unavailable.
          }
          setExpiredLifecycleKind(undefined);
          endExpiredHostAuthReconnectState();
          setState('authenticated');
        }}
      />
    );
  }
  return <>{children}</>;
}
