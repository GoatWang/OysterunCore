export type SetupReturnState = {
  returnPath?: string;
  tabSessionId?: string;
  fromIdx?: number | null;
};

export type SetupStep2aBackDecision =
  | { action: 'step2' }
  | { action: 'history_back'; to: string }
  | { action: 'navigate_replace'; to: string };

const SETUP_TAB_SESSION_KEY = '__oysterunSetupTabSessionId';

const SETUP_RETURN_ALLOWED_EXACT = new Set([
  '/app',
  '/app/sessions',
  '/app/settings',
  '/app/host-preferences',
  '/app/web',
  '/app/mail',
  '/app/scheduler',
  '/app/explorer',
  '/app/usage',
  '/app/session-setup',
  '/app/terminal',
]);

const SETUP_RETURN_PREFERENCES_PATHS = new Set(['/app/settings', '/app/host-preferences']);

const SETUP_RETURN_ALLOWED_QUERY_KEYS: Record<string, ReadonlySet<string>> = {
  '/app/settings': new Set(),
  '/app/host-preferences': new Set(),
  '/app/sessions': new Set(['tag', 'filter', 'tab', 'view']),
  '/app/web': new Set(['tab', 'view']),
  '/app/mail': new Set(['folder', 'filter', 'view']),
  '/app/scheduler': new Set(['tab', 'view', 'filter']),
  '/app/explorer': new Set(['path']),
  '/app/usage': new Set(['range', 'period', 'view', 'tab']),
  '/app/session-setup': new Set(),
  '/app/terminal': new Set(),
};

const SETUP_RETURN_FORBIDDEN_PARAMS = new Set([
  'init_token',
  'bind_code',
  'token',
  'access_token',
  'refresh_token',
  'session_token',
  'auth',
  'code',
  'state',
  'host_login_code',
  'auto_account_login',
  'account_bind_return',
  'account_login_error',
  'bootstrap_token',
  'qr',
  'qr_payload',
  'password',
  'secret',
  'key',
  'api_key',
  'apikey',
  'oauth',
  'jwt',
  'bearer',
  'cookie',
  'credential',
  'return_path',
  'return_to',
  'next',
  'redirect',
  'callback',
  'section',
  'folder_picker_path',
]);

const SAFE_HASH_PATTERN = /^#[A-Za-z0-9_-]{1,80}$/;
const SAFE_DYNAMIC_SEGMENT_RE = /^[A-Za-z0-9!._:@~-]{1,128}$/;
const SAFE_QUERY_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_QUERY_ENUM_VALUE_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_FOCUS_EVENT_ID_RE = /^\$?[A-Za-z0-9._~-]{1,128}$/;
const FORBIDDEN_CODEPOINT_RE =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\\]/u;
const MALFORMED_PERCENT_RE = /%(?![0-9A-Fa-f]{2})/;
const PERCENT_HEX_RE = /%[0-9A-Fa-f]{2}/;
const DOUBLE_ENCODED_PERCENT_RE = /%25[0-9A-Fa-f]{2}/i;
const FORBIDDEN_ENCODED_PATH_RE = /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c|2e|2f|25)/i;
const DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/;
const URL_SCHEME_OR_PROTOCOL_REL_RE = /(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const NESTED_APP_ROUTE_RE = /(?:^|\/)app(?:\/|$)/i;
const SENSITIVE_VALUE_TOKEN_RE =
  /(?:^|[^a-z0-9])(?:init_token|bind_code|access_token|refresh_token|session_token|bootstrap_token|host_login_code|account_bind_return|account_login_error|auto_account_login|qr_payload|return_path|return_to|folder_picker_path|password|secret|token|auth|redirect|callback|oauth|jwt|bearer|api_key|apikey)(?:$|[^a-z0-9])/i;
const FORBIDDEN_VALUE_SYNTAX_RE = /[?#&=\\;<>"'`\r\n\t\0]/;

function decodeStrictSingleLayer(raw: string, { plusAsSpace }: { plusAsSpace: boolean }): string | null {
  if (FORBIDDEN_CODEPOINT_RE.test(raw)) return null;
  if (MALFORMED_PERCENT_RE.test(raw) || DOUBLE_ENCODED_PERCENT_RE.test(raw)) return null;
  const candidate = plusAsSpace ? raw.replace(/\+/g, ' ') : raw;
  let decoded: string;
  try {
    decoded = decodeURIComponent(candidate);
  } catch {
    return null;
  }
  if (FORBIDDEN_CODEPOINT_RE.test(decoded)) return null;
  // Reject multi-layer / ambiguous percent-encoding (e.g. %25%32%65 -> %2e).
  if (PERCENT_HEX_RE.test(decoded)) return null;
  return decoded;
}

function isSensitiveParamKey(decodedKey: string): boolean {
  const lower = decodedKey.toLowerCase();
  if (SETUP_RETURN_FORBIDDEN_PARAMS.has(lower)) return true;
  const strippedBrackets = lower.replace(/\[[^\]]*\]/g, '');
  if (SETUP_RETURN_FORBIDDEN_PARAMS.has(strippedBrackets)) return true;
  const tokens = lower.split(/[^a-z0-9_]+/).filter(Boolean);
  for (const token of tokens) {
    if (SETUP_RETURN_FORBIDDEN_PARAMS.has(token)) return true;
  }
  return false;
}

function getAllowedQueryKeysForPathname(normalizedPathname: string): ReadonlySet<string> {
  if (Object.prototype.hasOwnProperty.call(SETUP_RETURN_ALLOWED_QUERY_KEYS, normalizedPathname)) {
    return SETUP_RETURN_ALLOWED_QUERY_KEYS[normalizedPathname];
  }
  if (/^\/app\/sessions\/[^/]+\/chat$/.test(normalizedPathname)) {
    return new Set(['focus_event_id']);
  }
  if (/^\/app\/mail\/[^/]+$/.test(normalizedPathname)) {
    return new Set();
  }
  return new Set();
}

function validateRouteQueryValue(
  normalizedPathname: string,
  key: string,
  decodedValue: string
): boolean {
  if (!decodedValue || decodedValue.length > 256) return false;
  if (FORBIDDEN_CODEPOINT_RE.test(decodedValue)) return false;
  if (FORBIDDEN_VALUE_SYNTAX_RE.test(decodedValue)) return false;
  if (URL_SCHEME_OR_PROTOCOL_REL_RE.test(decodedValue)) return false;
  if (NESTED_APP_ROUTE_RE.test(decodedValue)) return false;
  if (DOT_SEGMENT_RE.test(decodedValue)) return false;
  if (SENSITIVE_VALUE_TOKEN_RE.test(decodedValue)) return false;

  if (normalizedPathname === '/app/explorer' && key === 'path') {
    return decodedValue.startsWith('/') && !decodedValue.includes('//');
  }
  if (/^\/app\/sessions\/[^/]+\/chat$/.test(normalizedPathname) && key === 'focus_event_id') {
    return SAFE_FOCUS_EVENT_ID_RE.test(decodedValue);
  }
  return SAFE_QUERY_ENUM_VALUE_RE.test(decodedValue);
}

export function getSetupTabSessionId(
  win: Window | undefined = typeof window !== 'undefined' ? window : undefined
): string | null {
  if (!win) return null;
  const holder = win as Window & Record<string, unknown>;
  const existing = holder[SETUP_TAB_SESSION_KEY];
  if (typeof existing === 'string' && existing.trim()) return existing;
  const created = `setup-tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  holder[SETUP_TAB_SESSION_KEY] = created;
  return created;
}

export function normalizeSetupReturnPath(
  raw: unknown,
  origin: string = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'http://localhost'
): string | null {
  if (typeof raw !== 'string') return null;
  if (FORBIDDEN_CODEPOINT_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;

  const hashIdx = trimmed.indexOf('#');
  const withoutHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const rawHash = hashIdx >= 0 ? trimmed.slice(hashIdx) : '';
  const queryIdx = withoutHash.indexOf('?');
  const pathPart = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
  const rawSearch = queryIdx >= 0 ? withoutHash.slice(queryIdx) : '';

  if (pathPart.includes('//') || DOT_SEGMENT_RE.test(pathPart) || FORBIDDEN_ENCODED_PATH_RE.test(pathPart)) {
    return null;
  }

  const trimmedPathPart = pathPart.replace(/\/+$/, '') || '/';
  const rawSegments = trimmedPathPart.split('/').slice(1);
  const decodedSegments: string[] = [];
  for (const seg of rawSegments) {
    if (!seg) return null;
    const decodedSeg = decodeStrictSingleLayer(seg, { plusAsSpace: false });
    if (!decodedSeg || !decodedSeg.trim()) return null;
    if (
      decodedSeg === '.' ||
      decodedSeg === '..' ||
      decodedSeg.trim() === '.' ||
      decodedSeg.trim() === '..' ||
      decodedSeg.includes('/') ||
      decodedSeg.includes('\\') ||
      decodedSeg.includes('?') ||
      decodedSeg.includes('#') ||
      /\s/.test(decodedSeg)
    ) {
      return null;
    }
    decodedSegments.push(decodedSeg);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, origin);
  } catch {
    return null;
  }
  if (parsed.origin !== origin || parsed.username || parsed.password) return null;

  const rawPathname = parsed.pathname.replace(/\/+$/, '') || '/';
  if (rawPathname === '/app/setup' || rawPathname.startsWith('/app/setup/')) return null;

  const normalizedPathname = rawPathname === '/app' ? '/app/sessions' : rawPathname;
  const isExactAllowed = SETUP_RETURN_ALLOWED_EXACT.has(rawPathname);
  const isSessionChatAllowed =
    decodedSegments.length === 4 &&
    decodedSegments[0] === 'app' &&
    decodedSegments[1] === 'sessions' &&
    decodedSegments[3] === 'chat' &&
    SAFE_DYNAMIC_SEGMENT_RE.test(decodedSegments[2]) &&
    /^\/app\/sessions\/[^/]+\/chat$/.test(normalizedPathname);
  const isMailDetailAllowed =
    decodedSegments.length === 3 &&
    decodedSegments[0] === 'app' &&
    decodedSegments[1] === 'mail' &&
    SAFE_DYNAMIC_SEGMENT_RE.test(decodedSegments[2]) &&
    /^\/app\/mail\/[^/]+$/.test(normalizedPathname);

  if (!isExactAllowed && !isSessionChatAllowed && !isMailDetailAllowed) {
    return null;
  }

  // Preferences routes never require query parameters or fragments for return; reject both strictly.
  if (
    SETUP_RETURN_PREFERENCES_PATHS.has(normalizedPathname) &&
    (rawSearch !== '' || parsed.search !== '' || rawHash !== '' || parsed.hash !== '')
  ) {
    return null;
  }

  // Validate every raw and decoded query pair against route-specific constraints.
  if (rawSearch !== '') {
    if (rawSearch === '?') return null;
    const allowedKeys = getAllowedQueryKeysForPathname(normalizedPathname);
    if (allowedKeys.size === 0) return null;
    const rawPairs = rawSearch.slice(1).split('&');
    if (rawPairs.length === 0 || rawPairs.length > 8) return null;
    for (const pair of rawPairs) {
      if (!pair) return null;
      const eqIdx = pair.indexOf('=');
      const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
      const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : '';
      const decodedKey = decodeStrictSingleLayer(rawKey, { plusAsSpace: true });
      if (!decodedKey || !SAFE_QUERY_KEY_RE.test(decodedKey)) return null;
      if (isSensitiveParamKey(decodedKey)) return null;
      const lowerKey = decodedKey.toLowerCase();
      if (!allowedKeys.has(lowerKey)) return null;
      const decodedVal = decodeStrictSingleLayer(rawVal, { plusAsSpace: true });
      if (decodedVal === null) return null;
      if (!validateRouteQueryValue(normalizedPathname, lowerKey, decodedVal)) return null;
    }
  }

  if (rawHash !== '') {
    if (
      rawHash === '#' ||
      PERCENT_HEX_RE.test(rawHash) ||
      !SAFE_HASH_PATTERN.test(rawHash) ||
      parsed.hash !== rawHash
    ) {
      return null;
    }
  }

  const hash = parsed.hash || '';
  return `${normalizedPathname}${parsed.search}${hash}`;
}

export function resolveSetupStep2aBackDecision({
  enteredFromStep2,
  locationState,
  search,
  historyIdx,
  currentTabSessionId,
  fallbackPath = '/app/sessions',
  origin,
}: {
  enteredFromStep2: boolean;
  locationState: unknown;
  search: string;
  historyIdx: number | null;
  currentTabSessionId: string | null;
  fallbackPath?: string;
  origin?: string;
}): SetupStep2aBackDecision {
  if (enteredFromStep2) {
    return { action: 'step2' };
  }

  const stateObj =
    locationState && typeof locationState === 'object'
      ? (locationState as { oysterunSetupReturn?: SetupReturnState }).oysterunSetupReturn
      : undefined;
  const validatedStatePath = normalizeSetupReturnPath(stateObj?.returnPath, origin);
  if (
    validatedStatePath &&
    typeof stateObj?.tabSessionId === 'string' &&
    Boolean(stateObj.tabSessionId) &&
    currentTabSessionId !== null &&
    stateObj.tabSessionId === currentTabSessionId &&
    typeof stateObj.fromIdx === 'number' &&
    typeof historyIdx === 'number' &&
    historyIdx === stateObj.fromIdx + 1
  ) {
    return { action: 'history_back', to: validatedStatePath };
  }

  const params = new URLSearchParams(search || '');
  const returnPathValues = params.getAll('return_path');
  const validatedQueryPath =
    returnPathValues.length === 1 ? normalizeSetupReturnPath(returnPathValues[0], origin) : null;
  if (validatedQueryPath) {
    return { action: 'navigate_replace', to: validatedQueryPath };
  }

  return { action: 'navigate_replace', to: fallbackPath };
}
