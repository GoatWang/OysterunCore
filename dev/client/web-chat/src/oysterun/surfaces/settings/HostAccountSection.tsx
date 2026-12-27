import React, { useCallback, useEffect, useRef, useState } from 'react';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { isOysterunNativeApp } from '../../device/OysterunDevice';
import { requestOysterunSessionSurface } from '../../OysterunHostClient';
import { oysterunTranslateUserError } from '../../oysterunUserError';
import { OysterunOverlay } from '../../OysterunOverlay';
import { showOysterunShellNotice } from '../../OysterunShellNotice';

export type HostAccountSummary = {
  bound: boolean;
  bound_provider?: 'apple' | 'google' | null;
  bound_email_display?: string | null;
  claimed_at?: string | null;
  bound_user_id?: string | null;
  cloud_registered?: boolean;
};

export const APP_ACCOUNT_BIND_RETURN_URL = 'oysterun://account-bind';

export type HostAccountBindDeepLinkResult = {
  status: string;
  errorCode: string;
  message: string;
  boundHostsCount: string | null;
  maxHosts: string | null;
};

/**
 * Parse a Capacitor appUrlOpen URL for oysterun://account-bind.
 * Returns null for any unrelated URL so other deep links are untouched.
 */
export function parseOysterunAccountBindDeepLink(
  rawUrl: string | null | undefined
): HostAccountBindDeepLinkResult | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol.toLowerCase() !== 'oysterun:') return null;
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, '');
  if (host !== 'account-bind' || (path !== '' && path !== '/')) return null;
  return {
    status: (parsed.searchParams.get('status') || '').trim(),
    errorCode: (parsed.searchParams.get('error_code') || parsed.searchParams.get('error') || '').trim(),
    message: (parsed.searchParams.get('message') || '').trim(),
    boundHostsCount: parsed.searchParams.get('bound_hosts_count'),
    maxHosts: parsed.searchParams.get('max_hosts_per_account'),
  };
}

type PluginListenerHandle = { remove: () => Promise<void> | void };

export type HostAccountBindRuntime = {
  isNativeApp: () => boolean;
  openInAppBrowser: (url: string) => Promise<void>;
  closeInAppBrowser: () => Promise<void>;
  navigateBrowser: (url: string) => void;
  addAppUrlOpenListener: (cb: (event: { url: string }) => void) => Promise<PluginListenerHandle> | null;
  addAppStateChangeListener: (cb: (state: { isActive: boolean }) => void) => Promise<PluginListenerHandle> | null;
  addBrowserFinishedListener: (cb: () => void) => Promise<PluginListenerHandle> | null;
};

const defaultBindRuntime: HostAccountBindRuntime = {
  isNativeApp: () => isOysterunNativeApp(),
  openInAppBrowser: async (url: string) => {
    const winPlugin = (window as { Capacitor?: { Plugins?: { Browser?: { open?: (o: { url: string }) => Promise<void> } } } })
      .Capacitor?.Plugins?.Browser;
    if (typeof winPlugin?.open === 'function') {
      await winPlugin.open({ url });
      return;
    }
    await Browser.open({ url });
  },
  closeInAppBrowser: async () => {
    const winPlugin = (window as { Capacitor?: { Plugins?: { Browser?: { close?: () => Promise<void> } } } })
      .Capacitor?.Plugins?.Browser;
    if (typeof winPlugin?.close === 'function') {
      await winPlugin.close().catch(() => undefined);
      return;
    }
    await Browser.close().catch(() => undefined);
  },
  navigateBrowser: (url: string) => {
    window.location.assign(url);
  },
  addAppUrlOpenListener: (cb) =>
    isOysterunNativeApp() ? App.addListener('appUrlOpen', cb) : null,
  addAppStateChangeListener: (cb) =>
    isOysterunNativeApp() ? App.addListener('appStateChange', cb) : null,
  addBrowserFinishedListener: (cb) =>
    isOysterunNativeApp() ? Browser.addListener('browserFinished', cb) : null,
};

type Props = {
  account?: HostAccountSummary | null;
  disabled?: boolean;
  localOnly?: boolean;
  selfHostedActive?: boolean;
  onEnableRemote?: () => void;
  onAccountChanged?: (next: HostAccountSummary) => void;
  bindRuntime?: HostAccountBindRuntime;
  titleInfo?: React.ReactNode;
};

export const HOST_PREFERENCES_ACCOUNT_SECTION_ID = 'host-preferences-account-section';

const providerSignedInLabel = (provider?: string | null): string => {
  if (provider === 'apple') return 'Signed in with Apple';
  if (provider === 'google') return 'Signed in with Google';
  return 'Signed in';
};

const formatClaimedAt = (value?: string | null): string => {
  if (!value) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
};

const errorText = (reason: unknown, fallback: string): string =>
  oysterunTranslateUserError(reason, { fallback });

const formatBindErrorNotice = (parsed: HostAccountBindDeepLinkResult): string => {
  if (parsed.errorCode === 'max_hosts_per_account_reached') {
    return `Binding failed: This account already has ${parsed.boundHostsCount || '5'} of ${parsed.maxHosts || '5'} Hosts bound. Unbind an existing Host before binding a new one.`;
  }
  if (parsed.errorCode === 'oauth_cancelled') {
    return 'Sign-in was cancelled.';
  }
  if (parsed.message) {
    return oysterunTranslateUserError(parsed.message, { fallback: 'Account binding failed. Please try again.' });
  }
  if (parsed.errorCode) {
    return oysterunTranslateUserError({ code: parsed.errorCode }, { fallback: 'Account binding failed. Please try again.' });
  }
  return 'Account binding failed. Please try again.';
};

const cleanBindReturnParamsFromUrl = () => {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    const keys = [
      'account_bind_return',
      'status',
      'host_id',
      'provider',
      'bound_hosts_count',
      'max_hosts_per_account',
      'error_code',
      'message',
    ];
    let changed = false;
    for (const key of keys) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    if (changed) {
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  } catch {
    // Ignore history cleanup errors in restricted environments.
  }
};

export function HostAccountSection({
  account,
  disabled = false,
  localOnly = false,
  selfHostedActive = false,
  onEnableRemote,
  onAccountChanged,
  bindRuntime = defaultBindRuntime,
  titleInfo,
}: Props) {
  const [localAccount, setLocalAccount] = useState<HostAccountSummary | null>(account ?? null);
  const [binding, setBinding] = useState(false);
  const [unbinding, setUnbinding] = useState(false);
  const [unbindConfirmOpen, setUnbindConfirmOpen] = useState(false);
  const handledReturnRef = useRef(false);
  const bindingRef = useRef(false);
  const completingRef = useRef(false);
  const deepLinkSettledRef = useRef(false);

  const setBindingState = useCallback((next: boolean) => {
    bindingRef.current = next;
    setBinding(next);
  }, []);

  useEffect(() => {
    setLocalAccount(account ?? null);
  }, [account]);

  const completeBindWithHost = useCallback(
    async ({ silentOnUnbound = false }: { silentOnUnbound?: boolean } = {}) => {
      if (completingRef.current) return;
      completingRef.current = true;
      try {
        const result = await requestOysterunSessionSurface<{ account?: HostAccountSummary }>(
          '/dev/preferences/account/bind-complete',
          { method: 'POST', body: '{}' }
        );
        if (result?.account) {
          setLocalAccount(result.account);
          onAccountChanged?.(result.account);
          if (result.account.bound === true) {
            const providerText = providerSignedInLabel(result.account.bound_provider);
            const emailSuffix = result.account.bound_email_display
              ? ` (${result.account.bound_email_display})`
              : '';
            showOysterunShellNotice(
              `Host bound: ${providerText}${emailSuffix}. Remote access and website sharing are now enabled.`
            );
          }
        }
      } catch (reason) {
        if (!silentOnUnbound) {
          showOysterunShellNotice(
            errorText(reason, 'Could not confirm Host account binding.'),
            { error: true }
          );
        }
      } finally {
        completingRef.current = false;
        setBindingState(false);
      }
    },
    [onAccountChanged, setBindingState]
  );

  // P814: safety net for all platforms — returning to foreground or closing the in-app
  // OAuth browser while binding === true always unlocks the button and proactively syncs.
  const unlockAndSyncPendingBind = useCallback(() => {
    if (!bindingRef.current) return;
    setBindingState(false);
    if (deepLinkSettledRef.current || completingRef.current) return;
    void completeBindWithHost({ silentOnUnbound: true });
  }, [completeBindWithHost, setBindingState]);

  // P699 D1: re-check the binding with Cloud when the section opens, so an account
  // deleted or unbound elsewhere shows here. A Cloud that cannot be reached keeps
  // the current summary silently (offline and LAN use are unaffected).
  const cloudRegistered = account?.cloud_registered;
  const syncedRef = useRef(false);
  useEffect(() => {
    if (syncedRef.current || cloudRegistered === false) return;
    syncedRef.current = true;
    void requestOysterunSessionSurface<{ account?: HostAccountSummary; sync_error?: unknown }>(
      '/dev/preferences/account?sync=1'
    )
      .then((result) => {
        if (result?.account && !result.sync_error) {
          setLocalAccount(result.account);
          onAccountChanged?.(result.account);
        }
      })
      .catch(() => {
        // Keep the current summary; this background check never shows a notice.
      });
  }, [cloudRegistered, onAccountChanged]);

  // Web browser return path (?account_bind_return=1&status=bound|error) — unchanged.
  useEffect(() => {
    if (handledReturnRef.current || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('account_bind_return') !== '1') return;
    handledReturnRef.current = true;

    const parsed: HostAccountBindDeepLinkResult = {
      status: params.get('status') || '',
      errorCode: params.get('error_code') || '',
      message: params.get('message') || '',
      boundHostsCount: params.get('bound_hosts_count'),
      maxHosts: params.get('max_hosts_per_account'),
    };

    cleanBindReturnParamsFromUrl();

    if (parsed.status === 'error') {
      showOysterunShellNotice(formatBindErrorNotice(parsed), { error: true });
      return;
    }

    if (parsed.status === 'bound') {
      setBindingState(true);
      void completeBindWithHost({ silentOnUnbound: false });
    }
  }, [completeBindWithHost, setBindingState]);

  // P814: Capacitor App deep link (oysterun://account-bind), browserFinished, appStateChange,
  // and document visibilitychange listeners.
  useEffect(() => {
    let active = true;
    const handles: PluginListenerHandle[] = [];

    const register = (pending: Promise<PluginListenerHandle> | null) => {
      if (!pending) return;
      void pending
        .then((handle) => {
          if (!active) {
            void handle.remove();
            return;
          }
          handles.push(handle);
        })
        .catch(() => undefined);
    };

    register(
      bindRuntime.addAppUrlOpenListener((event) => {
        const parsed = parseOysterunAccountBindDeepLink(event?.url);
        if (!parsed) return;
        deepLinkSettledRef.current = true;
        void bindRuntime.closeInAppBrowser().catch(() => undefined);

        if (parsed.status === 'bound') {
          setBindingState(true);
          void completeBindWithHost({ silentOnUnbound: false });
          return;
        }
        if (parsed.status === 'error') {
          setBindingState(false);
          showOysterunShellNotice(formatBindErrorNotice(parsed), { error: true });
          return;
        }
        // Cancelled or other status: unlock immediately and quietly verify Host state.
        setBindingState(false);
        void completeBindWithHost({ silentOnUnbound: true });
      })
    );

    register(
      bindRuntime.addBrowserFinishedListener(() => {
        unlockAndSyncPendingBind();
      })
    );

    register(
      bindRuntime.addAppStateChangeListener((state) => {
        if (state?.isActive) {
          unlockAndSyncPendingBind();
        }
      })
    );

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        unlockAndSyncPendingBind();
      }
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      active = false;
      handles.forEach((handle) => {
        void handle.remove();
      });
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [bindRuntime, completeBindWithHost, setBindingState, unlockAndSyncPendingBind]);

  const current = localAccount ?? { bound: false, cloud_registered: false };
  const isBound = current.bound === true;
  const busy = disabled || binding || unbinding;

  const startBind = async () => {
    deepLinkSettledRef.current = false;
    setBindingState(true);
    try {
      const nativeApp = bindRuntime.isNativeApp();
      const returnOrigin =
        typeof window !== 'undefined' && window.location?.origin
          ? window.location.origin
          : null;
      const bodyPayload = nativeApp
        ? {
            return_origin: returnOrigin,
            client_kind: 'app',
            return_url: APP_ACCOUNT_BIND_RETURN_URL,
          }
        : { return_origin: returnOrigin };
      const result = await requestOysterunSessionSurface<{ login_url?: string }>(
        '/dev/preferences/account/bind-start',
        {
          method: 'POST',
          body: JSON.stringify(bodyPayload),
        }
      );
      if (!result?.login_url) {
        throw new Error("Couldn't open the sign-in page. Try again in a moment.");
      }
      if (nativeApp) {
        await bindRuntime.openInAppBrowser(result.login_url);
      } else {
        bindRuntime.navigateBrowser(result.login_url);
      }
    } catch (reason) {
      setBindingState(false);
      showOysterunShellNotice(
        errorText(reason, 'Could not start account binding.'),
        { error: true }
      );
    }
  };

  const confirmUnbind = async () => {
    setUnbinding(true);
    try {
      const result = await requestOysterunSessionSurface<{ account?: HostAccountSummary }>(
        '/dev/preferences/account/unbind',
        { method: 'POST', body: '{}' }
      );
      const next = result?.account ?? {
        bound: false,
        bound_provider: null,
        bound_email_display: null,
        claimed_at: null,
        bound_user_id: null,
        cloud_registered: current.cloud_registered,
      };
      setLocalAccount(next);
      onAccountChanged?.(next);
      setUnbindConfirmOpen(false);
      showOysterunShellNotice(
        'Account disconnected. Remote access stopped immediately (Local only). Your local files, chats, and Host password are unchanged.'
      );
    } catch (reason) {
      showOysterunShellNotice(
        errorText(reason, 'Could not unbind account.'),
        { error: true }
      );
    } finally {
      setUnbinding(false);
    }
  };

  return (
    <>
      <section
        className="table-panel"
        id={HOST_PREFERENCES_ACCOUNT_SECTION_ID}
        data-oysterun-host-account-section={isBound ? 'bound' : 'unbound'}
      >
        <div className="table-title">
          <div className="table-title-main">
            <span className="hp-title-with-info">
              <strong>Account &amp; Remote</strong>
              {titleInfo}
            </span>
            {!isBound ? (
              <span className="pill" id="host-account-status-pill">
                {localOnly ? 'Local only' : 'Unbound'}
              </span>
            ) : null}
          </div>
          {!titleInfo ? (
            <div className="table-copy">
              {isBound
                ? 'This Host is bound to your Oysterun account for passwordless sign-in, website sharing, and multi-device access.'
                : 'Bind this Host to your Apple or Google account for passwordless Host sign-in, sharing websites (password or public), and managing multiple Hosts across devices.'}
            </div>
          ) : null}
        </div>
        <div className="kv-table">
          {isBound ? (
            <>
              <div className="kv-label">Account</div>
              <div className="kv-value">
                <div className="value-stack">
                  <div id="host-account-provider">
                    <strong>{providerSignedInLabel(current.bound_provider)}</strong>
                  </div>
                  {current.bound_email_display ? (
                    <div className="mono-path" id="host-account-email">
                      {current.bound_email_display}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="kv-label">Bound At</div>
              <div className="kv-value">
                <div id="host-account-claimed-at">{formatClaimedAt(current.claimed_at)}</div>
              </div>
              <div className="kv-label">Actions</div>
              <div className="kv-value">
                <div className="toolbar">
                  <button
                    className="btn-ghost"
                    type="button"
                    id="host-account-unbind-btn"
                    disabled={busy}
                    onClick={() => setUnbindConfirmOpen(true)}
                  >
                    {unbinding ? 'Unbinding...' : 'Unbind Account'}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="kv-label">Oysterun Account</div>
              <div className="kv-value">
                <div className="value-stack">
                  {!titleInfo ? (
                    <div className="field-hint" id="host-account-unbound-hint">
                      Not bound. Local, LAN, and remote <code>owner_only</code> websites work without an account; bind an Apple or Google account to share <code>password</code> or <code>public</code> websites.
                    </div>
                  ) : null}
                  <div className="toolbar">
                    <button
                      className="btn-primary settings-row-action-btn"
                      type="button"
                      id="host-account-bind-btn"
                      disabled={busy}
                      onClick={() => void startBind()}
                    >
                      {binding
                        ? 'Starting sign-in...'
                        : localOnly
                          ? 'Sign in to Enable Remote'
                          : 'Bind this Host'}
                    </button>
                    {localOnly && onEnableRemote ? (
                      <button
                        className="btn-ghost settings-row-action-btn"
                        type="button"
                        id="host-account-enable-remote-btn"
                        disabled={busy}
                        onClick={onEnableRemote}
                      >
                        Enable Remote Access (Phone QR)
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </section>
      <OysterunOverlay
        open={unbindConfirmOpen}
        title="Unbind Account?"
        labelledBy="host-account-unbind-overlay-title"
        testId="host-account-unbind-overlay"
        actions={[
          {
            label: unbinding ? 'Unbinding...' : 'Unbind Account',
            kind: 'danger',
            disabled: unbinding,
            onClick: () => void confirmUnbind(),
            buttonProps: { id: 'host-account-unbind-confirm-btn' },
          },
          {
            label: 'Cancel',
            kind: 'secondary',
            disabled: unbinding,
            onClick: () => setUnbindConfirmOpen(false),
            buttonProps: { id: 'host-account-unbind-cancel-btn' },
          },
        ]}
      >
        <p>
          {selfHostedActive ? (
            <>
              Managed Tunnel and Managed-channel <code>password</code> or <code>public</code> website sharing will stop immediately. Your <strong>Self-Hosted access</strong>, local files, chats, and local Host password will continue unaffected.
            </>
          ) : (
            <>
              External remote access, Managed Tunnel, and any <code>password</code> or <code>public</code> website sharing will stop immediately, and this Host will return to <strong>Local only</strong> mode. Your local files, chats, and local Host password stay untouched.
            </>
          )}
        </p>
      </OysterunOverlay>
    </>
  );
}
