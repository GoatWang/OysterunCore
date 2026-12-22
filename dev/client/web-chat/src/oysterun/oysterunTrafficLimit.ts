// P781 (Owner 2026-12-08 A): when this Host's monthly Oysterun traffic is used up, the Relay answers Dashboard data
// requests with 429 and its HTML explanation page (P697, P746). The Relay marks that answer with one fixed header
// (operation/connectivity/config/haproxy.cfg; documented in docs/routec/dev/managed_tunnel_transport.md, Usage And
// Quota State), so the page recognises it before any JSON parse and shows the same explanation, not a parse error.
export const OYSTERUN_RELAY_LIMIT_HEADER = 'X-Oysterun-Relay-Limit';
export const OYSTERUN_RELAY_HOST_HEADER = 'X-Oysterun-Relay-Host';
export const OYSTERUN_RELAY_LIMIT_OYSTERUN = 'oysterun';
export const OYSTERUN_TRAFFIC_LIMIT_CODE = 'oysterun_traffic_limit_reached';
export const OYSTERUN_TRAFFIC_LIMIT_EVENT = 'oysterun-traffic-limit-reached';
export const OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT = 'oysterun-traffic-limit-cleared';

// The Relay page's words (operation/connectivity/static/relay-quota.html, P746).
export const OYSTERUN_TRAFFIC_LIMIT_TITLE = 'Oysterun traffic limit reached';
export const OYSTERUN_TRAFFIC_LIMIT_TEXT =
  'This Host has used its monthly Oysterun traffic allowance through the Relay. Relay access resumes at the start of the next UTC month. ' +
  'On the same local network as the Host, you can use its Direct URL. Sites on this Host have their own allowance and still open.';
export const OYSTERUN_TRAFFIC_LIMIT_MESSAGE = `${OYSTERUN_TRAFFIC_LIMIT_TITLE}. ${OYSTERUN_TRAFFIC_LIMIT_TEXT}`;

export type OysterunTrafficLimitError = Error & {
  status: 429;
  code: string;
  data: { error: string; code: string };
  path: string;
  hostUrl?: string;
};

let lastOysterunTrafficLimitHostUrl = '';
let oysterunTrafficLimitActive = false;

export function getOysterunTrafficLimitHostUrl(): string {
  return lastOysterunTrafficLimitHostUrl;
}

export function isOysterunTrafficLimitActive(): boolean {
  return oysterunTrafficLimitActive;
}

/**
 * Recovery-exempt HAProxy routes (/health, /auth/*, /connectivity/*, /app*) still return
 * 200/202 while monthly Oysterun relay quota is enforced. A 2xx on these paths must NOT
 * clear confirmed traffic-limit parking; only a 2xx on a gated Host data path proves recovery.
 */
export function isRelayRecoveryExemptPath(rawPath: string): boolean {
  let pathname = String(rawPath || '').trim();
  if (!pathname) return true;
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      return true;
    }
  }
  const qIdx = pathname.indexOf('?');
  if (qIdx >= 0) pathname = pathname.slice(0, qIdx);
  return (
    pathname === '/health' ||
    pathname.startsWith('/health/') ||
    pathname === '/auth' ||
    pathname.startsWith('/auth/') ||
    pathname === '/connectivity' ||
    pathname.startsWith('/connectivity/') ||
    pathname === '/app' ||
    pathname.startsWith('/app/')
  );
}

export function clearOysterunTrafficLimitActive(reason = 'recovered'): boolean {
  if (!oysterunTrafficLimitActive) return false;
  oysterunTrafficLimitActive = false;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, { detail: { reason } }));
  }
  return true;
}

export function isOysterunTrafficLimitResponse(response: Pick<Response, 'status' | 'headers'>): boolean {
  return response.status === 429
    && (response.headers.get(OYSTERUN_RELAY_LIMIT_HEADER) || '').trim().toLowerCase() === OYSTERUN_RELAY_LIMIT_OYSTERUN;
}

export function isOysterunTrafficLimitError(reason: unknown): reason is OysterunTrafficLimitError {
  return Boolean(reason) && typeof reason === 'object' && (reason as { code?: unknown }).code === OYSTERUN_TRAFFIC_LIMIT_CODE;
}

function recordOysterunTrafficLimitResponse(
  response: Pick<Response, 'status' | 'headers'>,
  path: string
): string {
  const rawHost = (response.headers.get(OYSTERUN_RELAY_HOST_HEADER) || '').trim().toLowerCase();
  const hostUrl = rawHost ? (rawHost.startsWith('http') ? rawHost : `https://${rawHost}`) : '';
  if (hostUrl) lastOysterunTrafficLimitHostUrl = hostUrl;
  oysterunTrafficLimitActive = true;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(OYSTERUN_TRAFFIC_LIMIT_EVENT, { detail: { path, hostUrl } }));
  }
  return hostUrl;
}

/**
 * Observes a Host HTTP response (without throwing) to enter confirmed Oysterun traffic-limit
 * state on marked 429 responses or clear it once a gated Host data path returns 2xx again.
 */
export function observeOysterunHostResponse(
  response: Pick<Response, 'status' | 'headers'>,
  path: string
): boolean {
  if (isOysterunTrafficLimitResponse(response)) {
    recordOysterunTrafficLimitResponse(response, path);
    return true;
  }
  if (
    oysterunTrafficLimitActive &&
    response.status >= 200 &&
    response.status < 300 &&
    !isRelayRecoveryExemptPath(path)
  ) {
    clearOysterunTrafficLimitActive('host_request_succeeded');
  }
  return false;
}

/** Throws the explanation (and tells the page shell once per request) when the Relay marked this answer. */
export function throwIfOysterunTrafficLimit(response: Pick<Response, 'status' | 'headers'>, path: string): void {
  if (!isOysterunTrafficLimitResponse(response)) {
    if (
      oysterunTrafficLimitActive &&
      response.status >= 200 &&
      response.status < 300 &&
      !isRelayRecoveryExemptPath(path)
    ) {
      clearOysterunTrafficLimitActive('host_request_succeeded');
    }
    return;
  }
  const hostUrl = recordOysterunTrafficLimitResponse(response, path);
  const error = Object.assign(new Error(OYSTERUN_TRAFFIC_LIMIT_MESSAGE), {
    status: 429 as const,
    code: OYSTERUN_TRAFFIC_LIMIT_CODE,
    data: { error: OYSTERUN_TRAFFIC_LIMIT_MESSAGE, code: OYSTERUN_TRAFFIC_LIMIT_CODE },
    path,
    ...(hostUrl ? { hostUrl } : {}),
  });
  throw error;
}
