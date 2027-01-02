// R1027-OW18: the v1.6.0-beta.32 dashboard sign-in handling inside the Oysterun iOS App
// (dev/client/web/src/index.template.html:21789-21884, 15585-15596, 15683-15686, 22704-22711,
// 22806-22831, 46692). The App keeps the dashboard token in the iOS Keychain through the native
// OysterunDashboardAuth plugin; its own bootstrap page is the App's sign-in page. Every function
// is a no-op outside the Capacitor App, so the browser behaviour is unchanged. P598: the Android
// App has no native token store yet, so only logout returns it to its own sign-in page.

import { getOysterunAppStartPageUrl, isOysterunNativeApp } from './device/OysterunDevice';

type OysterunDashboardAuthPlugin = {
  load: (options: { origin: string }) => Promise<unknown>;
  save: (options: { origin: string; token: string }) => Promise<unknown>;
  clear: (options: { origin: string }) => Promise<unknown>;
  enqueuePendingLogout?: (options: {
    origin: string;
    token: string;
    hostId?: string;
  }) => Promise<unknown>;
  listPendingLogouts?: (options?: { origin?: string }) => Promise<{
    entries?: Array<{ id: string; origin: string; token: string; hostId?: string; queuedAt?: number }>;
  }>;
  removePendingLogout?: (options: { id: string; origin?: string }) => Promise<unknown>;
};

type OysterunCapacitorWindow = Window & {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    isPluginAvailable?: (name: string) => boolean;
    nativePromise?: (
      pluginName: string,
      methodName: string,
      options: Record<string, unknown>
    ) => Promise<unknown>;
    Plugins?: { OysterunDashboardAuth?: Partial<OysterunDashboardAuthPlugin> };
  };
};

// beta.32 DASHBOARD_CONNECTIVITY_RETRY_MS (index.template.html:4600).
export const OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_MS = 3500;
export const OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_COPY =
  'Connection interrupted. Retrying stored session...';

const appWindow = () => window as OysterunCapacitorWindow;

export function isOysterunCapacitorAppRuntime(): boolean {
  return isOysterunNativeApp();
}

function getOysterunDashboardAuthPlugin(): OysterunDashboardAuthPlugin | null {
  const cap = appWindow().Capacitor;
  if (!cap) return null;
  const plugin = cap.Plugins?.OysterunDashboardAuth;
  const nativeFallback: OysterunDashboardAuthPlugin | null =
    typeof cap.isPluginAvailable === 'function' &&
    cap.isPluginAvailable('OysterunDashboardAuth') &&
    typeof cap.nativePromise === 'function'
      ? {
          load: (options) => cap.nativePromise?.('OysterunDashboardAuth', 'load', options) as Promise<unknown>,
          save: (options) => cap.nativePromise?.('OysterunDashboardAuth', 'save', options) as Promise<unknown>,
          clear: (options) => cap.nativePromise?.('OysterunDashboardAuth', 'clear', options) as Promise<unknown>,
          enqueuePendingLogout: (options) =>
            cap.nativePromise?.('OysterunDashboardAuth', 'enqueuePendingLogout', options) as Promise<unknown>,
          listPendingLogouts: (options) =>
            cap.nativePromise?.('OysterunDashboardAuth', 'listPendingLogouts', options || {}) as Promise<{
              entries?: Array<{
                id: string;
                origin: string;
                token: string;
                hostId?: string;
                queuedAt?: number;
              }>;
            }>,
          removePendingLogout: (options) =>
            cap.nativePromise?.('OysterunDashboardAuth', 'removePendingLogout', options) as Promise<unknown>,
        }
      : null;
  if (
    plugin &&
    typeof plugin.clear === 'function' &&
    typeof plugin.load === 'function' &&
    typeof plugin.save === 'function'
  ) {
    return plugin as OysterunDashboardAuthPlugin;
  }
  if (plugin && nativeFallback) {
    return {
      ...nativeFallback,
      ...plugin,
    } as OysterunDashboardAuthPlugin;
  }
  return nativeFallback;
}

/** The App with its native Keychain store: beta.32's condition for recovery and confirmed rejection. */
export function isOysterunCapacitorDashboardAuthRuntime(): boolean {
  return isOysterunCapacitorAppRuntime() && Boolean(getOysterunDashboardAuthPlugin());
}

export function clearOysterunCapacitorDashboardToken(): void {
  if (!isOysterunCapacitorAppRuntime()) return;
  const plugin = getOysterunDashboardAuthPlugin();
  if (!plugin) return;
  try {
    void plugin.clear({ origin: window.location.origin }).catch(() => undefined);
  } catch {
    // Native token clearing is best-effort; local logout continues.
  }
}

export function saveOysterunCapacitorDashboardToken(dashboardToken: string): void {
  if (!isOysterunCapacitorAppRuntime()) return;
  if (!dashboardToken) return;
  const plugin = getOysterunDashboardAuthPlugin();
  if (!plugin) return;
  try {
    void plugin.save({ origin: window.location.origin, token: dashboardToken }).catch(() => undefined);
  } catch {
    // Native token saving is best-effort; localStorage remains authoritative in-page.
  }
}

/**
 * P902 FIX-11.logout: persist an offline logout record keyed by (origin, token)
 * inside the native encrypted store so it survives bootstrap navigation and
 * flushes ONLY that original session on reconnect without harming newer logins.
 */
export async function enqueueOysterunCapacitorPendingLogout(
  dashboardToken: string,
  origin?: string
): Promise<boolean> {
  if (!isOysterunCapacitorAppRuntime()) return false;
  const plugin = getOysterunDashboardAuthPlugin();
  if (!plugin || typeof plugin.enqueuePendingLogout !== 'function') return false;
  const targetOrigin = origin || window.location.origin;
  try {
    await plugin.enqueuePendingLogout({
      origin: targetOrigin,
      token: dashboardToken,
    });
    return true;
  } catch {
    return false;
  }
}

export async function flushOysterunCapacitorPendingLogoutsForOrigin(
  sendLogoutForToken: (token: string) => Promise<boolean>,
  origin?: string
): Promise<void> {
  if (!isOysterunCapacitorAppRuntime()) return;
  const plugin = getOysterunDashboardAuthPlugin();
  if (
    !plugin ||
    typeof plugin.listPendingLogouts !== 'function' ||
    typeof plugin.removePendingLogout !== 'function'
  ) {
    return;
  }
  const targetOrigin = origin || window.location.origin;
  try {
    const result = await plugin.listPendingLogouts({ origin: targetOrigin });
    const entries = Array.isArray(result?.entries) ? result.entries : [];
    for (const entry of entries) {
      if (!entry?.id || entry.origin !== targetOrigin) continue;
      // eslint-disable-next-line no-await-in-loop
      const ended = await sendLogoutForToken(entry.token || '');
      if (ended) {
        // eslint-disable-next-line no-await-in-loop
        await plugin.removePendingLogout({ id: entry.id, origin: targetOrigin }).catch(() => undefined);
      }
    }
  } catch {
    // Retry on next reconnect.
  }
}

// beta.32 dashboardNativeRecoveryPending: one bootstrap navigation per page.
let bootstrapNavigationPending = false;

/**
 * No dashboard token in this page: the App bootstrap restores the saved Host's sign-in from the phone. P620 (Owner
 * 2026-11-20): the start screen takes no Host from its URL, so nothing is passed.
 */
export function redirectToOysterunCapacitorBootstrapForRecovery(): boolean {
  if (!isOysterunCapacitorDashboardAuthRuntime()) return false;
  if (bootstrapNavigationPending) return true;
  bootstrapNavigationPending = true;
  window.location.replace(getOysterunAppStartPageUrl());
  return true;
}

/** Logout or a confirmed rejection in the App: forget the token and open the App sign-in page. */
export function redirectToOysterunCapacitorBootstrapAfterLogout(options?: {
  reason?: string;
  code?: string;
}): boolean {
  if (!isOysterunCapacitorAppRuntime()) return false;
  clearOysterunCapacitorDashboardToken();
  window.localStorage.removeItem('oysterun_token');
  bootstrapNavigationPending = true;
  const params = new URLSearchParams({ logged_out: '1' });
  if (options?.reason) params.set('reason', options.reason);
  if (options?.code) params.set('code', options.code);
  window.location.replace(`${getOysterunAppStartPageUrl()}?${params.toString()}`);
  return true;
}

/**
 * A Host page request was answered 401 or 403. That alone does not end the sign-in (P481):
 * the page asks the Host through isOysterunHostRequestSignInRejected, the same rule in the
 * browser and the App.
 */
export function isOysterunHostAuthRejection(error: unknown): boolean {
  const e = error as { status?: number } | null;
  return [401, 403].includes(e?.status || 0);
}
