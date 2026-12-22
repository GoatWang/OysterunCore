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

export type OysterunTrafficLimitRequestContext = {
  startedWhileActive: boolean;
  epoch: number;
  origin: string;
  transportKind?: string | null;
  cached?: boolean;
  staleScope?: boolean;
};

export type OysterunTrafficLimitRequestTracker = {
  setTransportKind: (kind: string | null | undefined) => void;
  snapshot: (overrides?: {
    transportKind?: string | null;
    cached?: boolean;
    staleScope?: boolean;
  }) => OysterunTrafficLimitRequestContext;
  bindResponse: (
    response: Pick<Response, 'status' | 'headers'> & { url?: string },
    overrides?: {
      transportKind?: string | null;
      cached?: boolean;
      staleScope?: boolean;
    }
  ) => OysterunTrafficLimitRequestContext;
};

const boundResponseRequestContexts = new WeakMap<
  Pick<Response, 'status' | 'headers'>,
  OysterunTrafficLimitRequestContext
>();

let lastOysterunTrafficLimitHostUrl = '';
let oysterunTrafficLimitActive = false;
let oysterunTrafficLimitEpoch = 0;
let oysterunTrafficLimitOrigin = '';
let oysterunTrafficLimitRelayHostOrigin = '';
let oysterunTrafficLimitTransport = '';

function currentWindowOrigin(): string {
  try {
    const origin =
      typeof window !== 'undefined' && typeof window.location?.origin === 'string'
        ? window.location.origin
        : '';
    if (!origin || origin === 'null') return '';
    return new URL(origin).origin.toLowerCase();
  } catch {
    return '';
  }
}

function resolveRequestOrigin(rawPath: string): string {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).origin.toLowerCase();
    } catch {
      return '';
    }
  }
  if (trimmed.startsWith('/')) {
    return currentWindowOrigin();
  }
  return '';
}

function isWebsiteScopedOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const hostname = new URL(origin).hostname.toLowerCase();
    const firstLabel = hostname.split('.')[0] || '';
    return firstLabel.endsWith('--sites');
  } catch {
    return false;
  }
}

function isManagedRelayOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:') return false;
    if (isWebsiteScopedOrigin(origin)) return false;
    const hostname = parsed.hostname.toLowerCase();
    if (hostname.endsWith('.tunnel.oysterun.com')) return true;
    const domainEl =
      typeof document !== 'undefined'
        ? document.getElementById?.('host-managed-domain-json')
        : null;
    if (domainEl?.textContent) {
      const configured = JSON.parse(domainEl.textContent);
      if (typeof configured === 'string' && configured.trim()) {
        return hostname.endsWith(`.${configured.trim().toLowerCase()}`);
      }
    }
  } catch {
    // ignore malformed origin/domain
  }
  return false;
}

export function getOysterunTrafficLimitHostUrl(): string {
  return lastOysterunTrafficLimitHostUrl;
}

export function isOysterunTrafficLimitActive(): boolean {
  return oysterunTrafficLimitActive;
}

/**
 * Captures the quota epoch and target origin BEFORE a Host/Matrix network request starts so
 * delayed pre-quota responses or non-Relay/cached/stale responses cannot falsely clear quota.
 */
export function beginOysterunTrafficLimitRequest(
  rawPath: string,
  options: {
    transportKind?: string | null;
    cached?: boolean;
    staleScope?: boolean;
  } = {}
): OysterunTrafficLimitRequestTracker {
  const startedWhileActive = oysterunTrafficLimitActive;
  const epoch = oysterunTrafficLimitEpoch;
  const origin = resolveRequestOrigin(rawPath);
  let transportKind: string | null | undefined = options.transportKind;
  return {
    setTransportKind(kind) {
      if (typeof kind === 'string' && kind) transportKind = kind;
    },
    snapshot(overrides = {}) {
      return {
        startedWhileActive,
        epoch,
        origin,
        transportKind:
          overrides.transportKind !== undefined ? overrides.transportKind : transportKind,
        cached: overrides.cached ?? options.cached ?? false,
        staleScope: overrides.staleScope ?? options.staleScope ?? false,
      };
    },
    bindResponse(response, overrides = {}) {
      const ctx: OysterunTrafficLimitRequestContext = {
        startedWhileActive,
        epoch,
        origin,
        transportKind:
          overrides.transportKind !== undefined ? overrides.transportKind : transportKind,
        cached: overrides.cached ?? options.cached ?? false,
        staleScope: overrides.staleScope ?? options.staleScope ?? false,
      };
      if (response && typeof response === 'object') {
        boundResponseRequestContexts.set(response, ctx);
      }
      return ctx;
    },
  };
}

/**
 * Recovery-exempt HAProxy routes (/health, /auth/*, /connectivity/*, /app*, /sites/*, and
 * --sites website origins) still return 200/202 while monthly Oysterun relay quota is enforced.
 * A 2xx on these paths/origins must NOT clear confirmed traffic-limit parking; only a fresh 2xx
 * on a gated Host data path over the affected Relay proves recovery.
 */
export function isRelayRecoveryExemptPath(rawPath: string): boolean {
  let pathname = String(rawPath || '').trim();
  if (!pathname) return true;
  if (/^https?:\/\//i.test(pathname)) {
    try {
      const parsed = new URL(pathname);
      if (isWebsiteScopedOrigin(parsed.origin.toLowerCase())) return true;
      pathname = parsed.pathname;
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
    pathname.startsWith('/app/') ||
    pathname === '/sites' ||
    pathname.startsWith('/sites/')
  );
}

export function clearOysterunTrafficLimitActive(reason = 'recovered'): boolean {
  if (!oysterunTrafficLimitActive) return false;
  oysterunTrafficLimitActive = false;
  oysterunTrafficLimitEpoch += 1;
  oysterunTrafficLimitOrigin = '';
  oysterunTrafficLimitRelayHostOrigin = '';
  oysterunTrafficLimitTransport = '';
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

function extractOysterunRelayHostUrl(response: Pick<Response, 'status' | 'headers'>): string {
  const rawHost = (response.headers.get(OYSTERUN_RELAY_HOST_HEADER) || '').trim().toLowerCase();
  return rawHost ? (rawHost.startsWith('http') ? rawHost : `https://${rawHost}`) : '';
}

function recordOysterunTrafficLimitResponse(
  response: Pick<Response, 'status' | 'headers'> & { url?: string },
  path: string,
  requestContext?: OysterunTrafficLimitRequestContext
): string {
  const hostUrl = extractOysterunRelayHostUrl(response);
  const relayHostOrigin = resolveRequestOrigin(hostUrl);
  if (hostUrl) lastOysterunTrafficLimitHostUrl = hostUrl;
  // Bind recovery origin to the actual affected request/response origin (so supported custom Host
  // origins recover on their own origin) while preserving permanent X-Oysterun-Relay-Host for P787's
  // increase-request link; fall back to relayHostOrigin only when no request/response origin exists.
  const affectedOrigin =
    resolveRequestOrigin(typeof response.url === 'string' ? response.url : '') ||
    (requestContext?.origin || '') ||
    resolveRequestOrigin(path) ||
    relayHostOrigin;
  const wasActive = oysterunTrafficLimitActive;
  if (!wasActive) {
    oysterunTrafficLimitEpoch += 1;
  }
  oysterunTrafficLimitActive = true;
  if (affectedOrigin) {
    oysterunTrafficLimitOrigin = affectedOrigin;
  }
  if (relayHostOrigin) {
    oysterunTrafficLimitRelayHostOrigin = relayHostOrigin;
  } else if (!wasActive) {
    oysterunTrafficLimitRelayHostOrigin = '';
  }
  if (requestContext?.transportKind) {
    oysterunTrafficLimitTransport = requestContext.transportKind;
  } else if (isManagedRelayOrigin(oysterunTrafficLimitOrigin)) {
    oysterunTrafficLimitTransport = 'bootstrap';
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(OYSTERUN_TRAFFIC_LIMIT_EVENT, { detail: { path, hostUrl } }));
  }
  return hostUrl;
}

function canClearOysterunTrafficLimit(
  response: Pick<Response, 'status' | 'headers'> & { url?: string },
  path: string,
  requestContext?: OysterunTrafficLimitRequestContext
): boolean {
  if (!oysterunTrafficLimitActive) return false;
  if (response.status < 200 || response.status >= 300) return false;
  if (isRelayRecoveryExemptPath(path)) return false;
  if (typeof response.url === 'string' && response.url.trim() && isRelayRecoveryExemptPath(response.url)) {
    return false;
  }
  // Fail closed: require fresh post-quota request context from the current confirmed quota epoch.
  if (!requestContext || requestContext.startedWhileActive !== true) return false;
  if (requestContext.epoch !== oysterunTrafficLimitEpoch) return false;
  if (requestContext.cached === true || requestContext.staleScope === true) return false;

  const transportKind = (requestContext.transportKind || '').trim().toLowerCase();
  // WebRTC DataChannel does not traverse Relay HTTP quota enforcement and cannot prove Relay recovery.
  if (transportKind === 'webrtc') return false;
  const requiresRelayBootstrap =
    oysterunTrafficLimitTransport === 'bootstrap' || isManagedRelayOrigin(oysterunTrafficLimitOrigin);
  if (requiresRelayBootstrap && transportKind !== 'bootstrap') return false;

  const responseUrlOrigin = resolveRequestOrigin(typeof response.url === 'string' ? response.url : '');
  const requestOrigin = requestContext.origin || resolveRequestOrigin(path);
  const effectiveOrigin = responseUrlOrigin || requestOrigin;
  if (!effectiveOrigin || isWebsiteScopedOrigin(effectiveOrigin)) return false;
  if (responseUrlOrigin && requestOrigin && responseUrlOrigin !== requestOrigin) return false;
  if (oysterunTrafficLimitOrigin && effectiveOrigin !== oysterunTrafficLimitOrigin) return false;

  const headerRelayHost = (response.headers.get(OYSTERUN_RELAY_HOST_HEADER) || '').trim().toLowerCase();
  if (headerRelayHost) {
    const headerOrigin = resolveRequestOrigin(
      headerRelayHost.startsWith('http') ? headerRelayHost : `https://${headerRelayHost}`
    );
    const matchesAffectedOrigin = Boolean(
      oysterunTrafficLimitOrigin && headerOrigin === oysterunTrafficLimitOrigin
    );
    const matchesRelayHostOrigin = Boolean(
      oysterunTrafficLimitRelayHostOrigin && headerOrigin === oysterunTrafficLimitRelayHostOrigin
    );
    if (!headerOrigin || (oysterunTrafficLimitOrigin && !matchesAffectedOrigin && !matchesRelayHostOrigin)) {
      return false;
    }
  }
  return true;
}

/**
 * Observes a Host HTTP response (without throwing) to enter confirmed Oysterun traffic-limit
 * state on marked 429 responses or clear it only when a fresh gated response proves recovery
 * on the affected Relay.
 */
export function observeOysterunHostResponse(
  response: Pick<Response, 'status' | 'headers'> & { url?: string },
  path: string,
  requestContext?: OysterunTrafficLimitRequestContext
): boolean {
  const effectiveContext = requestContext ?? boundResponseRequestContexts.get(response);
  if (isOysterunTrafficLimitResponse(response)) {
    // Late marked 429s from retired Matrix clients or prior sign-in scopes must have zero shared effects.
    if (effectiveContext?.staleScope === true) {
      return false;
    }
    recordOysterunTrafficLimitResponse(response, path, effectiveContext);
    return true;
  }
  if (canClearOysterunTrafficLimit(response, path, effectiveContext)) {
    clearOysterunTrafficLimitActive('host_request_succeeded');
  }
  return false;
}

/** Throws the explanation (and tells the page shell once per request) when the Relay marked this answer. */
export function throwIfOysterunTrafficLimit(
  response: Pick<Response, 'status' | 'headers'> & { url?: string },
  path: string,
  requestContext?: OysterunTrafficLimitRequestContext
): void {
  const effectiveContext = requestContext ?? boundResponseRequestContexts.get(response);
  if (!isOysterunTrafficLimitResponse(response)) {
    if (canClearOysterunTrafficLimit(response, path, effectiveContext)) {
      clearOysterunTrafficLimitActive('host_request_succeeded');
    }
    return;
  }
  // Preserve typed OysterunTrafficLimitError for stale callers while preventing any shared state,
  // increase-URL, feed-stop, notice, history, or event side effects.
  const hostUrl =
    effectiveContext?.staleScope === true
      ? extractOysterunRelayHostUrl(response)
      : recordOysterunTrafficLimitResponse(response, path, effectiveContext);
  const error = Object.assign(new Error(OYSTERUN_TRAFFIC_LIMIT_MESSAGE), {
    status: 429 as const,
    code: OYSTERUN_TRAFFIC_LIMIT_CODE,
    data: { error: OYSTERUN_TRAFFIC_LIMIT_MESSAGE, code: OYSTERUN_TRAFFIC_LIMIT_CODE },
    path,
    ...(hostUrl ? { hostUrl } : {}),
  });
  throw error;
}
