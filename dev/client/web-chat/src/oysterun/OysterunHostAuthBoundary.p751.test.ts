import assert from 'node:assert/strict';
import test from 'node:test';

const storage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => {
      map.clear();
    },
  };
};

const replacedUrls: string[] = [];
const dispatchedEvents: string[] = [];
const mockWindow = {
  location: {
    origin: 'https://host.example',
    protocol: 'https:',
    hostname: 'host.example',
    pathname: '/app/sessions',
    search: '',
    href: 'https://host.example/app/sessions',
    replace: (url: string) => {
      replacedUrls.push(url);
    },
  },
  localStorage: storage(),
  sessionStorage: storage(),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: (event: { type?: string }) => {
    if (event?.type) dispatchedEvents.push(event.type);
    return true;
  },
  fetch: globalThis.fetch.bind(globalThis),
  navigator: { userAgent: 'node' },
  document: {
    visibilityState: 'visible',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  },
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
  Capacitor: undefined as unknown,
};

Object.defineProperty(globalThis, 'window', {
  value: mockWindow,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'document', {
  value: mockWindow.document,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'location', {
  value: mockWindow.location,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'localStorage', {
  value: mockWindow.localStorage,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'sessionStorage', {
  value: mockWindow.sessionStorage,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'WebSocket', {
  value: undefined,
  configurable: true,
  writable: true,
});

const {
  decideOysterunDashboardAuthentication,
  expireOysterunHostSession,
  HOST_SESSION_INACTIVITY_EXPIRED_NOTICE_COPY,
  OYSTERUN_HOST_SESSION_EXPIRED_EVENT,
  OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY,
} = await import('./OysterunHostAuthBoundary');

test('P751: decideOysterunDashboardAuthentication classifies 30-day inactivity expiry as really_expired with inactivity_expired reason', () => {
  const decision = decideOysterunDashboardAuthentication({
    sentToken: 'tok-expired-30d',
    currentToken: 'tok-expired-30d',
    responseStatus: 401,
    responseOk: false,
    payload: {
      error: 'Authentication required',
      code: 'dashboard_session_inactivity_expired',
    },
  });
  assert.deepEqual(decision, {
    status: 'really_expired',
    reason: 'inactivity_expired',
  });
  assert.match(HOST_SESSION_INACTIVITY_EXPIRED_NOTICE_COPY, /30 days of inactivity/i);
});

test('P751: generic 401, restart recovery expiry, and offline/5xx responses preserve existing semantics', () => {
  assert.deepEqual(
    decideOysterunDashboardAuthentication({
      sentToken: 'tok-revoked',
      currentToken: 'tok-revoked',
      responseStatus: 401,
      responseOk: false,
      payload: { error: 'Authentication required' },
    }),
    { status: 'really_expired', reason: 'authentication_required' }
  );

  assert.deepEqual(
    decideOysterunDashboardAuthentication({
      sentToken: 'tok-restart',
      currentToken: 'tok-restart',
      responseStatus: 401,
      responseOk: false,
      payload: {
        error: 'Dashboard sign-in recovery expired after Host restart',
        code: 'dashboard_restart_recovery_expired',
      },
    }),
    { status: 'really_expired', reason: 'restart_recovery_expired' }
  );

  assert.deepEqual(
    decideOysterunDashboardAuthentication({
      sentToken: 'tok-offline',
      currentToken: 'tok-offline',
      responseStatus: 503,
      responseOk: false,
      payload: { error: 'Service unavailable' },
    }),
    { status: 'unknown', showLogoutOption: false }
  );
});

test('P751: expireOysterunHostSession records inactivity_expired login notice and clears stored token', () => {
  dispatchedEvents.length = 0;
  mockWindow.localStorage.setItem('oysterun_token', 'tok-stale-30d');
  mockWindow.sessionStorage.clear();

  expireOysterunHostSession('inactivity_expired');

  assert.equal(mockWindow.localStorage.getItem('oysterun_token'), null);
  assert.equal(
    mockWindow.sessionStorage.getItem(OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY),
    'inactivity_expired'
  );
  assert.ok(dispatchedEvents.includes(OYSTERUN_HOST_SESSION_EXPIRED_EVENT));
});
