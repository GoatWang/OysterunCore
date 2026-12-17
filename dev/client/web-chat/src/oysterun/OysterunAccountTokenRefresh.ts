/**
 * P699-C (Q2=B): Silent background refresh of 15-minute Cloud ES256 Host access tokens.
 *
 * When a dashboard session originated from an Oysterun Account login, this helper
 * refreshes the 15-minute ES256 JWT at Cloud and exchanges it at Host
 * POST /auth/cloud-token-login before expiry so the user is never interrupted.
 */

export const ACCOUNT_SESSION_STORAGE_KEY = 'oysterun.account.session.v1';
export const ACCOUNT_ACTIVE_HOST_KEY = 'oysterun.account.active_host.v1';
export const DEFAULT_REFRESH_LEAD_MS = 3 * 60 * 1000; // Refresh 3 minutes before 15m expiry

export type AccountRefreshContext = {
  host_id: string;
  origin: string;
  saved_origin?: string;
  cloud_origin: string;
  token_expires_at?: string | null;
  expires_in_seconds?: number;
};

export type AccountSessionRecord = {
  session_token: string;
  user_id?: string;
  provider?: string;
  email_display?: string | null;
};

export function computeNextRefreshDelayMs(
  tokenExpiresAt: string | null | undefined,
  expiresInSeconds = 900,
  nowMs = Date.now(),
  leadMs = DEFAULT_REFRESH_LEAD_MS
): number {
  const parsedExp = tokenExpiresAt ? Date.parse(tokenExpiresAt) : Number.NaN;
  const targetMs = Number.isFinite(parsedExp)
    ? parsedExp - leadMs
    : nowMs + Math.max(expiresInSeconds * 1000 - leadMs, 60_000);
  return Math.max(targetMs - nowMs, 30_000);
}

export async function refreshCloudAccountHostSession({
  accountSession,
  context,
  fetchFn = globalThis.fetch,
}: {
  accountSession: AccountSessionRecord;
  context: AccountRefreshContext;
  fetchFn?: typeof fetch;
}): Promise<{ refreshed: boolean; token?: string; expiresAt?: string | null; revoked?: boolean }> {
  const cloudBase = String(context.cloud_origin || 'https://api.oysterun.com').replace(/\/+$/, '');
  const tokenResp = await fetchFn(
    `${cloudBase}/v1/account/hosts/${encodeURIComponent(context.host_id)}/access-token`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accountSession.session_token}`,
        Accept: 'application/json',
      },
    }
  );
  if (tokenResp.status === 401 || tokenResp.status === 403) {
    return { refreshed: false, revoked: true };
  }
  if (!tokenResp.ok) {
    return { refreshed: false, revoked: false };
  }
  const tokenData = (await tokenResp.json()) as {
    access_token?: string;
    expires_at?: string | null;
  };
  if (!tokenData.access_token) {
    return { refreshed: false, revoked: false };
  }

  const hostOrigin = String(context.origin || '').replace(/\/+$/, '');
  const loginResp = await fetchFn(`${hostOrigin}/auth/cloud-token-login`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      'X-Oysterun-Paired-Host': context.host_id,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({}),
  });
  if (loginResp.status === 401 || loginResp.status === 403 || loginResp.status === 409) {
    return { refreshed: false, revoked: true };
  }
  if (!loginResp.ok) {
    return { refreshed: false, revoked: false };
  }
  const loginData = (await loginResp.json()) as { token?: string };
  return {
    refreshed: Boolean(loginData.token),
    token: loginData.token,
    expiresAt: tokenData.expires_at || null,
    revoked: false,
  };
}
