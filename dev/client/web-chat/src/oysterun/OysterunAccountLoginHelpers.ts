export const HOST_ACCOUNT_LOGIN_AUTO_PARAM = 'auto_account_login';
export const HOST_ACCOUNT_LOGIN_CODE_PARAM = 'host_login_code';
export const HOST_ACCOUNT_LOGIN_ERROR_PARAM = 'account_login_error';
export const HOST_AUTO_ACCOUNT_LOGIN_GUARD_STORAGE_KEY = 'oysterun.auto-account-login-attempted';
export const HOST_AUTO_ACCOUNT_LOGIN_GUARD_WINDOW_MS = 30_000;

export type HostAccountLoginProvider = 'apple' | 'google';
export type HostAccountLoginOptions = {
  account_login_available: boolean;
  provider: HostAccountLoginProvider | null;
};

export type CapturedAccountLoginUrlParams = {
  autoAccountLogin: boolean;
  hostLoginCode: string | null;
  accountLoginError: string | null;
};

export function isAllowedHostAccountLoginOrigin(rawOrigin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  }
  if (parsed.protocol !== 'https:') return false;
  return hostname === 'oysterun.com' || hostname.endsWith('.tunnel.oysterun.com');
}

export function formatAccountLoginErrorMessage(
  errorCode: string,
  provider?: HostAccountLoginProvider | null
): string {
  const providerName = provider === 'apple' ? 'Apple' : provider === 'google' ? 'Google' : null;
  switch (errorCode) {
    case 'not_host_owner':
      return providerName
        ? `This account is not the owner of this Host. Sign in with the bound ${providerName} account or use the Host password.`
        : 'This account is not the owner of this Host. Sign in with the bound account or use the Host password.';
    case 'oauth_cancelled':
      return 'Sign-in was cancelled.';
    case 'account_suspended':
      return 'This account is suspended. Contact support or use the Host password.';
    case 'host_suspended':
      return 'This Host is suspended and cannot accept account sign-in.';
    case 'host_not_bound':
      return 'This Host is not bound to an Oysterun account. Use the Host password.';
    case 'account_login_unavailable':
      return 'Account sign-in is not available on this Host. Use the Host password.';
    case 'account_user_mismatch':
      return 'This account does not match the bound Host owner. Use the Host password.';
    case 'cloud_unreachable':
      return 'Could not reach Oysterun Cloud to complete sign-in. Try again or use the Host password.';
    case 'login_state_mismatch':
    case 'login_nonce_missing':
    case 'host_login_code_nonce_mismatch':
      return 'Sign-in could not be verified in this browser. Try again or use the Host password.';
    case 'host_login_code_expired':
    case 'host_login_code_already_used':
      return 'This sign-in link has expired. Try signing in again or use the Host password.';
    default:
      return 'Account sign-in could not be completed. Try again or use the Host password.';
  }
}

export function consumeAccountLoginParamsFromUrl(
  loc: Pick<Location, 'pathname' | 'search' | 'hash'>,
  replaceState: (data: unknown, unused: string, url?: string | URL | null) => void
): CapturedAccountLoginUrlParams {
  const params = new URLSearchParams(loc.search);
  const autoAccountLogin = params.get(HOST_ACCOUNT_LOGIN_AUTO_PARAM) === '1';
  const hostLoginCode = params.get(HOST_ACCOUNT_LOGIN_CODE_PARAM)?.trim() || null;
  const accountLoginError = params.get(HOST_ACCOUNT_LOGIN_ERROR_PARAM)?.trim() || null;
  const hadAny =
    params.has(HOST_ACCOUNT_LOGIN_AUTO_PARAM) ||
    params.has(HOST_ACCOUNT_LOGIN_CODE_PARAM) ||
    params.has(HOST_ACCOUNT_LOGIN_ERROR_PARAM);
  if (hadAny) {
    params.delete(HOST_ACCOUNT_LOGIN_AUTO_PARAM);
    params.delete(HOST_ACCOUNT_LOGIN_CODE_PARAM);
    params.delete(HOST_ACCOUNT_LOGIN_ERROR_PARAM);
    const nextSearch = params.toString();
    const cleanUrl = `${loc.pathname}${nextSearch ? `?${nextSearch}` : ''}${loc.hash || ''}`;
    try {
      replaceState(null, '', cleanUrl);
    } catch {
      // Ignore history restriction in constrained runtimes.
    }
  }
  return { autoAccountLogin, hostLoginCode, accountLoginError };
}
