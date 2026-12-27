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
  'return_path',
  'return_to',
  'next',
  'redirect',
  'callback',
  'section',
  'folder_picker_path',
]);

const SAFE_HASH_PATTERN = /^#[A-Za-z0-9_-]{1,80}$/;
const FORBIDDEN_RAW_CHARS_RE = /[\p{Cc}\p{Cf}\p{Cs}\\]/u;
const FORBIDDEN_ENCODED_CHARS_RE = /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c|2e|2f)/i;
const DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/;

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
  if (FORBIDDEN_RAW_CHARS_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;

  const pathPart = trimmed.split(/[?#]/, 1)[0];
  if (DOT_SEGMENT_RE.test(pathPart) || FORBIDDEN_ENCODED_CHARS_RE.test(pathPart)) {
    return null;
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
  const isAllowed =
    SETUP_RETURN_ALLOWED_EXACT.has(rawPathname) ||
    /^\/app\/sessions\/[^/]+\/chat$/.test(normalizedPathname) ||
    /^\/app\/mail\/[^/]+$/.test(normalizedPathname);
  if (!isAllowed) return null;

  // Preferences routes never require query parameters for return; reject any query on them.
  if (
    (normalizedPathname === '/app/settings' || normalizedPathname === '/app/host-preferences') &&
    (parsed.search || trimmed.includes('?'))
  ) {
    return null;
  }

  for (const key of parsed.searchParams.keys()) {
    if (SETUP_RETURN_FORBIDDEN_PARAMS.has(key.toLowerCase())) return null;
  }

  if (parsed.hash && !SAFE_HASH_PATTERN.test(parsed.hash)) {
    return null;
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
  const validatedQueryPath = normalizeSetupReturnPath(params.get('return_path'), origin);
  if (validatedQueryPath) {
    return { action: 'navigate_replace', to: validatedQueryPath };
  }

  return { action: 'navigate_replace', to: fallbackPath };
}
