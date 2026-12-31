// R1027-OW18: the v1.6.0-beta.32 dashboard sign-in handling inside the Oysterun iOS App
// (dev/client/web/src/index.template.html:21789-21884, 15585-15725, 22484-22496, 22704-22711,
// 22806-22831, 31663-31683, 46692). The real OysterunCapacitorDashboardAuth.ts,
// OysterunHostAuthBoundary.tsx and StandaloneUtilitySurfaces.tsx are compiled and run; only the
// Capacitor native bridge (OysterunDashboardAuth plugin), fetch, storage, location and timers are
// faked (pattern of test-r1027-ow15-restart-handoff.mjs). No request reaches a Host.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { oysterunSharedModules } from './p732-shared-modules.mjs';
const P732 = oysterunSharedModules(React);
import { isManagedHostUnavailableResponse } from '../../connectivity/managed-host-unavailable-response.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const here = path.dirname(fileURLToPath(import.meta.url));
const compile = (relative) => {
  const file = path.resolve(here, relative);
  return ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
};
const capacitorAuthSource = compile('../src/oysterun/OysterunCapacitorDashboardAuth.ts');
const boundarySource = compile('../src/oysterun/OysterunHostAuthBoundary.tsx');
// P681: the boundary's checking screen is the shared loading card.
const loadingCardSource = compile('../src/oysterun/OysterunPageLoadingCard.tsx');
const loadingCardModule = (React) => { const module = { exports: {} }; vm.runInNewContext(loadingCardSource, { module, exports: module.exports, require: (id) => { if (id === 'react') return React; throw new Error(`unexpected ${id}`); } }); return module.exports; };
const utilitySource = compile('../src/oysterun/surfaces/utilities/StandaloneUtilitySurfaces.tsx');

const ORIGIN = 'https://h-ow18.tunnel.oysterun.com';
const LOGGED_OUT_URL = 'capacitor://localhost/index.html?logged_out=1';
const READY = { status: 'ready', login_blocked: false, code: null, retry_after_seconds: 0 };
const BLOCKED = { status: 'restart_in_progress', login_blocked: true, code: 'host_restart_in_progress', retry_after_seconds: 1 };
const response = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body });

function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  const flush = async () => {
    for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, due: now + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    pending: () => timers.size,
    flush,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flush();
        const due = [...timers.entries()].filter(([, timer]) => timer.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
        if (!due) break;
        const [id, timer] = due;
        timers.delete(id);
        now = Math.max(now, timer.due);
        timer.fn();
      }
      now = end;
      await flush();
    },
  };
}

// runtime: 'app' = Capacitor iOS with the OysterunDashboardAuth plugin (the OysterunBeta App),
// 'ios-no-plugin' = Capacitor iOS without the plugin, 'web-capacitor' = Capacitor JS loaded in a
// browser (not native), 'browser' = no Capacitor at all.
function makeWindow({ runtime, path: initialPath = '/app/sessions', search = '', token = '' }) {
  const clock = fakeClock();
  const events = new EventTarget();
  const local = new Map(token ? [['oysterun_token', token]] : []);
  const session = new Map();
  const navigations = [];
  const plugin = [];
  const location = {
    origin: ORIGIN,
    pathname: initialPath,
    search,
    replace: (url) => navigations.push({ kind: 'replace', url }),
    assign: (url) => navigations.push({ kind: 'assign', url }),
  };
  const storage = (map) => ({
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const nativePlugin = {
    load: async (options) => { plugin.push({ method: 'load', options: plain(options) }); return { status: 'item_not_found', token: '' }; },
    save: async (options) => { plugin.push({ method: 'save', options: plain(options) }); return { saved: true }; },
    clear: async (options) => { plugin.push({ method: 'clear', options: plain(options) }); return { cleared: true }; },
  };
  const capacitor = {
    app: { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: { OysterunDashboardAuth: nativePlugin } },
    'ios-no-plugin': { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: {} },
    // P598: the Android App has no native dashboard-token store yet.
    android: { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} },
    'web-capacitor': { isNativePlatform: () => false, getPlatform: () => 'web', Plugins: { OysterunDashboardAuth: nativePlugin } },
    browser: undefined,
  }[runtime];
  const window = {
    Capacitor: capacitor,
    localStorage: storage(local),
    sessionStorage: storage(session),
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    location,
    history: {
      replaceState(_state, _title, url) {
        const parsed = new URL(url, ORIGIN);
        location.pathname = parsed.pathname;
        location.search = parsed.search;
      },
    },
    addEventListener: (...args) => events.addEventListener(...args),
    removeEventListener: (...args) => events.removeEventListener(...args),
    dispatchEvent: (event) => events.dispatchEvent(event),
  };
  return { clock, window, local, session, navigations, plugin };
}

function loadCapacitorAuth(window) {
  const module = { exports: {} };
  vm.runInNewContext(capacitorAuthSource, {
    module,
    exports: module.exports,
    window,
    URL,
    URLSearchParams,
    console,
    require(id) {
      if (id === './device/OysterunDevice') return {
        isOysterunNativeApp: () => window.Capacitor?.isNativePlatform?.() === true,
        getOysterunAppStartPageUrl: () =>
          window.Capacitor?.getPlatform?.() === 'android' ? 'https://localhost/index.html' : 'capacitor://localhost/index.html',
      };
      throw Error(`Unexpected Capacitor auth dependency ${id}`);
    },
  });
  return module.exports;
}

function loadBoundary(env, { status, restartStatus = () => response(200, READY), login }) {
  const { clock, window } = env;
  const fetches = [];
  const pushRegistrations = [];
  const shellNotices = [];
  const fakeFetch = async (url, init = {}) => {
    const entry = { url, method: init.method || 'GET', headers: init.headers, body: init.body, at: clock.now() };
    // P851 verifySameOriginCookieBeforeBearer probes GET /auth/status without Authorization first;
    // these legacy Bearer-token tests have no HttpOnly cookie, so answer 401 without counting as the Bearer check.
    if (url === '/auth/status' && init.credentials === 'same-origin' && !entry.headers?.Authorization) {
      return response(401, { error: 'Cookie not present' });
    }
    fetches.push(entry);
    if (url === '/auth/status') return status(entry, fetches.filter((item) => item.url === url).length, env);
    if (url === '/auth/restart-status') return restartStatus(entry, fetches.filter((item) => item.url === url).length);
    if (url === '/auth/login') return login(entry);
    if (url === '/auth/logout') return response(200, { status: 'logged_out' });
    if (url.startsWith('/session/status')) return response(200, {});
    throw new Error(`unexpected fetch ${url}`);
  };
  const capacitorAuth = loadCapacitorAuth(window);
  class PopStateEvent extends Event {}
  const module = { exports: {} };
  vm.runInNewContext(boundarySource, {
    module, exports: module.exports, console, window, fetch: fakeFetch, AbortController, CustomEvent, PopStateEvent, URL, URLSearchParams,
    FormData: class {
      constructor(form) { this.form = form; }
      get(name) { return this.form.values[name]; }
    },
    require(id) {
      if (id === 'react') return React;
      if (id === '../../../connectivity/managed-host-browser.mjs') return {
        closeManagedHostBrowserConnection: async () => {},
        getManagedHostConfirmedAuthState: () => null,
        isTrustedManagedCloudApiOrigin: () => false,
        managedHostFetch: fakeFetch,
        async refreshManagedHostAuthentication() {},
        setManagedHostConfirmedAuthentication() {},
      };
      if (id === '../../../connectivity/managed-host-unavailable-response.mjs') return {
        isManagedHostUnavailableResponse,
      };
      if (id === './OysterunHostAuthBoundary.css') return {};
      if (id === './device/OysterunDevice') return {
        isOysterunNativeApp: () => window.Capacitor?.isNativePlatform?.() === true,
        getOysterunAppStartPageUrl: () =>
          window.Capacitor?.getPlatform?.() === 'android' ? 'https://localhost/index.html' : 'capacitor://localhost/index.html',
      };
      if (id === './OysterunOverlay') return {
        OysterunOverlay: ({ open, children }) => (open ? React.createElement('div', null, children) : null),
      };
      if (id === './OysterunZeroTrustAuthHelpers') return {
        isNonLoopbackHttpUrl: () => false,
      };
      if (id === './OysterunPageLoadingCard') return loadingCardModule(React);
      if (id === './OysterunStaleSessionNotice') return { OYSTERUN_STALE_SESSION_NOTICE_PARAM: 'stale_clean_chat', queueOysterunStaleSessionNotice() {} };
      if (id === './OysterunCapacitorDashboardAuth') return capacitorAuth;
      if (id === './OysterunNotificationRuntime') return {
        bindOysterunNativePushLifecycleOnly: async () => { pushRegistrations.push(clock.now()); },
        ensureOysterunIOSPushRegistered: async () => { pushRegistrations.push(clock.now()); },
      };
      if (id === './OysterunHostClient') return {
        OYSTERUN_HOST_REQUEST_REJECTED_EVENT: 'oysterun-host-request-rejected',
        requestOysterunSessionSurface: async () => ({ lifecycle_result: null }),
        setActiveOysterunHostIdentity() {},
        setOysterunHostSignedIn() {},
      };
      if (id === './OysterunLifecycleResult') return {
        openOysterunLifecycleResultHref() {},
        readOysterunLifecycleResult: () => null,
      };
      if (id === './OysterunLifecycleResultNotice') return {
        showOysterunLifecycleResultNotice() {},
      };
      if (id === './OysterunLifecycleResultTrigger') return {
        showLatestOysterunLifecycleResultNotice: async () => false,
      };
      if (id === './OysterunShellNotice') return {
        OysterunShellNoticeRegion: () => null,
        showOysterunShellNotice: (message, options) => shellNotices.push({ message, options }),
        resolveOysterunShellNotice: (dedupeKey) => shellNotices.push({ resolve: dedupeKey }),
      };
      if (/\/(OysterunControls|useOysterunConfirmation)$/.test(id)) return id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation; // P732 shared modules
      if (id === './OysterunAccountLoginHelpers') return {
        HOST_ACCOUNT_LOGIN_AUTO_PARAM: 'auto_account_login',
        HOST_ACCOUNT_LOGIN_CODE_PARAM: 'host_login_code',
        HOST_ACCOUNT_LOGIN_ERROR_PARAM: 'account_login_error',
        HOST_AUTO_ACCOUNT_LOGIN_GUARD_STORAGE_KEY: 'oysterun.auto-account-login-attempted',
        HOST_AUTO_ACCOUNT_LOGIN_GUARD_WINDOW_MS: 30_000,
        isAllowedHostAccountLoginOrigin: () => false,
        formatAccountLoginErrorMessage: (code) => code || '',
        consumeAccountLoginParamsFromUrl: () => ({ autoAccountLogin: false, hostLoginCode: null, accountLoginError: null, cleanedUrl: null }),
      };
      throw Error(`Unexpected dependency ${id}`);
    },
  });
  return { boundary: module.exports, fetches, pushRegistrations, shellNotices };
}

function boundaryHarness({ runtime, path: initialPath, search, token = 'dash-token', exchangedToken, status, restartStatus = () => response(200, READY), login }) {
  const env = makeWindow({ runtime, path: initialPath, search, token });
  if (exchangedToken) env.window.__oysterunMatchesAppHandoff = token => token === exchangedToken;
  const { clock } = env;
  const { boundary, fetches, pushRegistrations, shellNotices } = loadBoundary(env, { status, restartStatus, login });
  function AppProbe() {
    return React.createElement('div', { id: 'app-probe' }, 'Sessions');
  }
  let renderer;
  act(() => {
    renderer = TestRenderer.create(React.createElement(boundary.OysterunHostAuthBoundary, null, React.createElement(AppProbe)));
  });
  const all = (predicate) => renderer.root.findAll(predicate);
  const textOf = (node) => (typeof node === 'string' ? node : (node.children || []).map(textOf).join(''));
  return {
    ...env, fetches, boundary, pushRegistrations, shellNotices,
    async settle(ms = 0) { await act(async () => { await clock.advance(ms); }); },
    app: () => all((node) => node.props.id === 'app-probe').length === 1,
    checking: () => {
      const [card] = all((node) => node.props['data-oysterun-host-auth-check'] === 'true');
      return card ? textOf(card) : null;
    },
    statusChecks: () => fetches.filter((entry) => entry.url === '/auth/status').length,
    login() {
      const [card] = all((node) => node.props['data-oysterun-react-login'] === 'true');
      if (!card) return null;
      const [button] = all((node) => node.type === 'button');
      const notice = all((node) => node.type === 'div' && typeof node.props.className === 'string' && node.props.className.split(' ')[0] === 'oysterun-host-login-notice');
      const error = all((node) => node.props.className === 'oysterun-host-login-error');
      return {
        button: textOf(button),
        buttonDisabled: button.props.disabled === true,
        notice: notice.length ? textOf(notice[0]) : '',
        noticeIsError: notice.length ? notice[0].props.className.split(' ').includes('is-error') : false,
        error: error.length ? textOf(error[0]) : '',
        async submit(password) {
          const [form] = all((node) => node.type === 'form');
          await act(async () => {
            form.props.onSubmit({ preventDefault() {}, currentTarget: { values: { password }, reset() {} } });
            await clock.advance(0);
          });
        },
      };
    },
    unmount() { act(() => renderer.unmount()); },
  };
}

const authOk = (entry) => response(entry.headers?.Authorization ? 200 : 401, entry.headers?.Authorization ? { authenticated: true } : { error: 'Authentication required' });

test('P731: only the App with the freshly exchanged token skips the initial status check', async () => {
  for (const [runtime, exchangedToken, expectedChecks] of [
    ['app', 'dash-token', 0], ['android', 'dash-token', 0],
    ['app', 'previous-token', 1], ['browser', 'dash-token', 1],
  ]) {
    const b = boundaryHarness({runtime, exchangedToken, status: authOk});
    await b.settle();
    assert.equal(b.statusChecks(), expectedChecks, runtime);
    assert.equal(b.app(), true);
    b.unmount();
  }
});

test('P556 Managed Host-unavailable login explains that the Host cannot be reached', async () => {
  const unavailable = `<!doctype html><html><head>
<meta name="oysterun-route-state" content="host-unavailable">
</head><body>Host unavailable</body></html>`;
  const b = boundaryHarness({
    runtime: 'browser',
    token: '',
    status: authOk,
    login: () => new Response(unavailable, {
      status: 404,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }),
  });
  await b.settle();
  const login = b.login();
  await login.submit('test-password');
  assert.equal(login.error, '');
  assert.equal(b.login().error, 'The Host is unavailable right now. Start the Host, then try again.');
  assert.doesNotMatch(b.login().error, /HTTP 404/);
  b.unmount();
});

// ------------------------------------------------------------------ logout

test('App: Logout clears the Keychain token and localStorage and opens the App sign-in page (beta.32 doLogout)', async () => {
  const b = boundaryHarness({ runtime: 'app', status: authOk });
  await b.settle();
  assert.equal(b.app(), true, 'signed in');
  const checksBefore = b.statusChecks();
  await act(async () => { await b.boundary.logoutOysterunHost(); await b.clock.advance(0); });
  await b.settle(10000);
  const logout = b.fetches.find((entry) => entry.url === '/auth/logout');
  assert.equal(logout.headers.Authorization, 'Bearer dash-token', 'beta.32 POST /auth/logout with the token');
  assert.deepEqual(b.plugin, [{ method: 'clear', options: { origin: ORIGIN } }], 'Keychain token cleared for this Host origin');
  assert.equal(b.local.has('oysterun_token'), false);
  assert.deepEqual(b.navigations, [{ kind: 'replace', url: LOGGED_OUT_URL }], 'only the logged-out bootstrap page, no recovery redirect');
  assert.equal(b.statusChecks(), checksBefore, 'no web re-check that would show the Host web login');
  assert.equal(b.login(), null, 'the Host web login ("Open Oysterun") is never shown');
  b.unmount();
});

test('App: a failed /auth/logout request still logs out to the App sign-in page', async () => {
  const b = boundaryHarness({ runtime: 'app', status: authOk });
  await b.settle();
  // Make the logout request reject (Host unreachable).
  const original = b.fetches.push.bind(b.fetches);
  b.fetches.push = (entry) => {
    original(entry);
    if (entry.url === '/auth/logout') throw new TypeError('Failed to fetch');
    return b.fetches.length;
  };
  await act(async () => { await b.boundary.logoutOysterunHost().catch(() => undefined); await b.clock.advance(0); });
  assert.ok(b.fetches.some((entry) => entry.url === '/auth/logout'));
  assert.deepEqual(b.plugin, [{ method: 'clear', options: { origin: ORIGIN } }]);
  assert.deepEqual(b.navigations, [{ kind: 'replace', url: LOGGED_OUT_URL }]);
  b.unmount();
});

test('Capacitor iOS without the plugin: logout still opens the App sign-in page (beta.32 checks the iOS runtime only)', async () => {
  const b = boundaryHarness({ runtime: 'ios-no-plugin', status: authOk });
  await b.settle();
  await act(async () => { await b.boundary.logoutOysterunHost(); await b.clock.advance(0); });
  assert.deepEqual(b.plugin, []);
  assert.equal(b.local.has('oysterun_token'), false);
  assert.deepEqual(b.navigations, [{ kind: 'replace', url: LOGGED_OUT_URL }]);
  b.unmount();
});

for (const runtime of ['browser', 'web-capacitor']) {
  test(`${runtime}: Logout is unchanged (Host web login, no native call, no navigation)`, async () => {
    const b = boundaryHarness({ runtime, status: authOk });
    await b.settle();
    assert.equal(b.app(), true);
    await act(async () => { await b.boundary.logoutOysterunHost(); await b.clock.advance(0); });
    await b.settle();
    assert.equal(b.local.has('oysterun_token'), false);
    assert.deepEqual(b.navigations, []);
    assert.deepEqual(b.plugin, []);
    assert.equal(b.app(), false);
    assert.equal(b.login().button, 'Open Oysterun', 'the browser shows the Host web login');
    b.unmount();
  });
}

test('App: a persisted signed-in Host page auto-registers iOS push without mounting Chat', async () => {
  const b = boundaryHarness({ runtime: 'app', path: '/app/settings', status: authOk });
  await b.settle();
  assert.equal(b.app(), true);
  assert.deepEqual(b.pushRegistrations, [0]);
  b.unmount();
});

// ------------------------------------------------------------------ boot / confirmed rejection

test('App: no token in the page -> one recovery redirect to the App bootstrap (beta.32 index.template.html:46692), loop-guarded', async () => {
  const b = boundaryHarness({ runtime: 'app', token: '', path: '/app/mail', search: '?mail=7', status: authOk });
  await b.settle();
  assert.equal(b.statusChecks(), 0, 'no web auth check without a token');
  assert.equal(b.navigations.length, 1);
  // P620 (Owner 2026-11-20): the start screen takes no Host from its URL, so the redirect carries nothing.
  assert.equal(b.navigations[0].url, 'capacitor://localhost/index.html');
  assert.equal(b.login(), null, 'the Host web login is not shown');
  assert.match(b.checking(), /Opening Oysterun\.\.\./);
  // A second auth signal in the same page does not navigate again (beta.32 dashboardNativeRecoveryPending).
  act(() => b.window.dispatchEvent(new CustomEvent('oysterun-host-auth-changed')));
  await b.settle(10000);
  assert.equal(b.navigations.length, 1, 'once per page');
  assert.deepEqual(b.plugin, [], 'recovery does not clear the Keychain');
  b.unmount();
});

test('App: a confirmed rejection (401 "Authentication required" for the stored token) logs out to the App sign-in page', async () => {
  for (const code of [401, 403]) {
    const b = boundaryHarness({ runtime: 'app', status: () => response(code, { error: 'Authentication required' }) });
    await b.settle();
    assert.deepEqual(b.plugin, [{ method: 'clear', options: { origin: ORIGIN } }], `${code}: Keychain cleared`);
    assert.equal(b.local.has('oysterun_token'), false);
    assert.deepEqual(b.navigations, [{ kind: 'replace', url: LOGGED_OUT_URL }]);
    assert.equal(b.login(), null);
    b.unmount();
  }
});

test('P463 App: restart-recovery expiry logs out even though its 401 message differs', async () => {
  const b = boundaryHarness({
    runtime: 'app',
    status: () => response(401, {
      error: 'Dashboard sign-in recovery expired after Host restart',
      code: 'dashboard_restart_recovery_expired',
    }),
  });
  await b.settle();
  assert.deepEqual(b.plugin, [{ method: 'clear', options: { origin: ORIGIN } }]);
  assert.equal(b.local.has('oysterun_token'), false);
  assert.deepEqual(b.navigations, [{ kind: 'replace', url: LOGGED_OUT_URL }]);
  b.unmount();
});

test('App: other 401s, server errors and network failures keep the token and retry (beta.32 connectivity unknown)', async () => {
  const failures = [
    ['401 with another error', () => response(401, { error: 'Managed connection authentication expired' })],
    ['403 Dashboard-only endpoint', () => response(403, { error: 'Dashboard-only endpoint' })],
    ['401 without a body', () => ({ ok: false, status: 401, json: async () => { throw new SyntaxError('no json'); } })],
    ['500', () => response(500, { error: 'Internal error' })],
    ['network error', () => { throw new TypeError('Load failed'); }],
  ];
  for (const [label, failure] of failures) {
    let recovered = false;
    const b = boundaryHarness({ runtime: 'app', status: (entry) => (recovered ? authOk(entry) : failure()) });
    await b.settle();
    assert.equal(b.app(), false, label);
    assert.equal(b.login(), null, `${label}: never the Host web login`);
    assert.match(b.checking(), /Connection interrupted\. Retrying stored session\.\.\./, label);
    assert.deepEqual(b.navigations, [], `${label}: no logout`);
    assert.deepEqual(b.plugin, [], `${label}: Keychain kept`);
    assert.equal(b.local.get('oysterun_token'), 'dash-token', `${label}: token kept`);
    assert.equal(b.statusChecks(), 1);
    await b.settle(3499);
    assert.equal(b.statusChecks(), 1, `${label}: beta.32 retries after 3500 ms`);
    await b.settle(1);
    assert.equal(b.statusChecks(), 2, `${label}: retried`);
    recovered = true;
    await b.settle(3500);
    assert.equal(b.app(), true, `${label}: the stored session opens once the Host answers`);
    assert.match(b.checking() ?? '', /^$/);
    b.unmount();
  }
});

test('P463 App: a never-answering status shows the stable reconnect message at 10 s', async () => {
  const b = boundaryHarness({ runtime: 'app', status: () => new Promise(() => {}) });
  await b.settle(9999);
  assert.doesNotMatch(b.checking(), /Can't reach the Host right now/);
  await b.settle(1);
  assert.match(b.checking(), /Can't reach the Host right now/);
  assert.match(b.checking(), /Your sign-in is kept/);
  assert.equal(b.local.get('oysterun_token'), 'dash-token');
  assert.deepEqual(b.navigations, []);
  b.unmount();
});

test('App: a rejection of a token replaced during the request is not a confirmed rejection', async () => {
  const b = boundaryHarness({
    runtime: 'app',
    status: (entry, count, env) => {
      if (count === 1) {
        env.local.set('oysterun_token', 'newer-token');
        return response(401, { error: 'Authentication required' });
      }
      return authOk(entry);
    },
  });
  await b.settle();
  assert.deepEqual(b.navigations, []);
  assert.deepEqual(b.plugin, []);
  assert.match(b.checking(), /Retrying stored session/);
  await b.settle(3500);
  assert.equal(b.app(), true);
  assert.equal(b.fetches.filter((entry) => entry.url === '/auth/status')[1].headers.Authorization, 'Bearer newer-token');
  b.unmount();
});

test('App: a token removed while the check failed goes to recovery, not logout', async () => {
  const b = boundaryHarness({
    runtime: 'app',
    status: (_entry, _count, env) => {
      env.local.delete('oysterun_token');
      throw new TypeError('Load failed');
    },
  });
  await b.settle();
  assert.equal(b.navigations.length, 1);
  assert.equal(b.navigations[0].url, 'capacitor://localhost/index.html');
  assert.deepEqual(b.plugin, []);
  b.unmount();
});

for (const runtime of ['browser', 'web-capacitor']) {
  test(`${runtime}: an HTTP rejection shows login, while connectivity loss keeps the stored sign-in`, async () => {
    // P684: only the Host's own refusal shows login; a 5xx or a Relay error page keeps the sign-in and retries.
    for (const unclear of [() => response(500, {}), () => response(502, {})]) {
      const kept = boundaryHarness({ runtime, status: unclear });
      await kept.settle();
      assert.equal(kept.login(), null);
      assert.match(kept.checking(), /Retrying stored session/);
      assert.equal(kept.local.get('oysterun_token'), 'dash-token');
      kept.unmount();
    }
    for (const failure of [() => response(401, { error: 'Authentication required' })]) {
      const b = boundaryHarness({ runtime, status: failure });
      await b.settle();
      assert.equal(b.login().button, 'Open Oysterun');
      assert.deepEqual(b.navigations, []);
      assert.deepEqual(b.plugin, []);
      assert.equal(b.local.get('oysterun_token'), 'dash-token');
      b.unmount();
    }
    const disconnected = boundaryHarness({
      runtime,
      status: () => { throw new TypeError('Failed to fetch'); },
    });
    await disconnected.settle();
    assert.equal(disconnected.login(), null);
    assert.match(disconnected.checking(), /Retrying stored session/);
    assert.equal(disconnected.local.get('oysterun_token'), 'dash-token');
    await disconnected.settle(3500);
    assert.equal(disconnected.statusChecks(), 4, 'each retry checks bootstrap, then Managed transport');
    assert.equal(disconnected.login(), null);
    disconnected.unmount();

    const b = boundaryHarness({ runtime, token: '', status: authOk });
    await b.settle();
    assert.equal(b.login().button, 'Open Oysterun', 'no token: Host web login, no redirect');
    assert.deepEqual(b.navigations, []);
    b.unmount();
  });
}

// ------------------------------------------------------------------ restart sign-in gate (OW15) and web login


test('P437 App: restart connectivity loss keeps the original page, local token and Keychain', async () => {
  let available = true;
  const b = boundaryHarness({
    runtime: 'app',
    path: '/app/settings',
    status: () => available ? response(200, { authenticated: true }) : (() => { throw new TypeError('Host restarting'); })(),
  });
  await b.settle();
  available = false;
  act(() => b.boundary.enterOysterunHostRestartGate());
  await b.settle();
  assert.equal(b.app(), true);
  assert.equal(b.local.get('oysterun_token'), 'dash-token');
  assert.equal(b.fetches.some((entry) => entry.url === '/auth/logout'), false);
  assert.deepEqual(b.plugin, []);
  available = true;
  await b.settle(1000);
  assert.equal(b.app(), true);
  assert.equal(b.window.location.pathname, '/app/settings');
  assert.deepEqual(b.navigations, []);
  b.unmount();
});

test('P437 App: only a confirmed 401 clears Keychain and opens App login', async () => {
  let reject = false;
  const b = boundaryHarness({
    runtime: 'app',
    status: () => reject ? response(401, { error: 'Authentication required' }) : response(200, { authenticated: true }),
  });
  await b.settle();
  reject = true;
  act(() => b.boundary.enterOysterunHostRestartGate());
  await b.settle();
  assert.equal(b.local.has('oysterun_token'), false);
  assert.deepEqual(b.plugin, [{ method: 'clear', options: { origin: ORIGIN } }]);
  assert.deepEqual(b.navigations, [{ kind: 'replace', url: LOGGED_OUT_URL }]);
  b.unmount();
});

test('P437 browser: an expired login without current-Host attribution uses the neutral inline explanation', async () => {
  let reject = false;
  const b = boundaryHarness({
    runtime: 'browser',
    status: () => reject ? response(401, {
      error: 'Authentication required',
      code: 'dashboard_restart_recovery_expired',
      lifecycle_result: { kind: 'update' },
    }) : response(200, { authenticated: true }),
  });
  await b.settle();
  reject = true;
  act(() => b.boundary.enterOysterunHostRestartGate());
  await b.settle();
  assert.equal(
    b.login().notice,
    'Oysterun restarted more than 10 minutes ago.For safety, this browser needs to sign in again.'
  );
  assert.equal(b.login().noticeIsError, true);
  assert.equal(b.shellNotices.length, 0);
  b.unmount();
});

// ------------------------------------------------------------------ Change Password / expired utility pages

// P481: hostAuth is the Host's /auth/status answer to the shared check: 'valid', 'ended'
// (Authentication required), 'no_answer' (unreachable) or a function returning a response promise.
const hostAuthStatus = (hostAuth) => () => {
  if (typeof hostAuth === 'function') return hostAuth();
  if (hostAuth === 'valid') return response(200, { authenticated: true });
  if (hostAuth === 'ended') return response(401, { error: 'Authentication required' });
  throw new TypeError('Failed to fetch');
};

function utilityHarness({ runtime, request, hostAuth = 'valid' }) {
  const env = makeWindow({ runtime, path: '/app/change-password', token: 'dash-token' });
  const shellNotices = [];
  const capacitorAuth = loadCapacitorAuth(env.window);
  const { boundary, fetches } = loadBoundary(env, { status: hostAuthStatus(hostAuth) });
  env.window.history.back = () => env.navigations.push({ kind: 'back' });
  const module = { exports: {} };
  vm.runInNewContext(utilitySource, {
    module, exports: module.exports, console, window: env.window, URLSearchParams, URL,
    require(id) {
      if (id === 'react') return React;
      if (id === 'react-router-dom') return { useSearchParams: () => [new URLSearchParams()], useNavigate: () => (target) => env.navigations.push({ kind: 'navigate', url: target }) };
      if (id === '../../OysterunHostClient') return { requestOysterunSessionSurface: request };
      if (id === '../../OysterunCapacitorDashboardAuth') return capacitorAuth;
      if (id === '../../OysterunHostAuthBoundary') return boundary;
      if (id === '../../OysterunShellNotice') return {
        showOysterunShellNotice: (message, options) => shellNotices.push({ message, options }),
      };
      if (id === '../../oysterunUserError') return {
        oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e)),
      };
      if (id === '../SessionSurfaceStatus') return { SessionSurfaceStatus: () => null };
      // P421: Terminal's sidebar toggle; Change Password keeps its back arrow.
      if (id === '../../OysterunSessionSwitcher') return { OysterunPageSidebarToggle: () => null };
      if (id === './ToolDetailLiveAdapter') return { subscribeToolDetailLiveGroup: () => () => undefined };
      if (id === './StandaloneUtilitySurfaces.css') return {};
      if (id === '../../OysterunPageTitle') return { OYSTERUN_CHAT_TITLE_STYLE: {} }; // P526: the Chat title style
      if (/\/(OysterunControls|useOysterunConfirmation)$/.test(id)) return id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation; // P732 shared modules
      if (id === './OysterunAccountLoginHelpers') return {
        HOST_ACCOUNT_LOGIN_AUTO_PARAM: 'auto_account_login',
        HOST_ACCOUNT_LOGIN_CODE_PARAM: 'host_login_code',
        HOST_ACCOUNT_LOGIN_ERROR_PARAM: 'account_login_error',
        HOST_AUTO_ACCOUNT_LOGIN_GUARD_STORAGE_KEY: 'oysterun.auto-account-login-attempted',
        HOST_AUTO_ACCOUNT_LOGIN_GUARD_WINDOW_MS: 30_000,
        isAllowedHostAccountLoginOrigin: () => false,
        formatAccountLoginErrorMessage: (code) => code || '',
        consumeAccountLoginParamsFromUrl: () => ({ autoAccountLogin: false, hostLoginCode: null, accountLoginError: null, cleanedUrl: null }),
      };
      throw Error(`Unexpected dependency ${id}`);
    },
  });
  return { ...env, utility: module.exports, shellNotices, boundary, statusChecks: () => fetches.filter((entry) => entry.url === '/auth/status').length };
}

async function changePassword(h, { keepMounted = false } = {}) {
  let r;
  await act(async () => { r = TestRenderer.create(React.createElement(h.utility.ChangePasswordSurface)); });
  const input = (id, value) => r.root.findByProps({ id }).props.onChange({ target: { value } });
  await act(async () => input('change-password-old', 'old'));
  await act(async () => input('change-password-new', 'new'));
  await act(async () => input('change-password-confirm', 'new'));
  await act(async () => {
    r.root.findByProps({ id: 'change-password-save-btn' }).props.onClick();
    await h.clock.flush();
  });
  const error = r.root.findAll((node) => node.props.id === 'change-password-error');
  const text = error.length ? error[0].children.join('') : '';
  if (keepMounted) return r;
  r.unmount();
  return text;
}
const rejection = (status, error) => Object.assign(new Error(error), { status, data: { error } });

test('App: a password change returns to the App sign-in page and forgets the Keychain token (beta.32 31663-31683)', async () => {
  const h = utilityHarness({ runtime: 'app', request: async () => ({ status: 'password_changed' }) });
  assert.equal(await changePassword(h), '');
  assert.deepEqual(h.plugin, [{ method: 'clear', options: { origin: ORIGIN } }]);
  assert.equal(h.local.has('oysterun_token'), false);
  assert.deepEqual(h.navigations, [{ kind: 'replace', url: LOGGED_OUT_URL }]);
});

// P481: a 401/403 on a page asks the Host once; browser and App follow the same rule.
for (const runtime of ['app', 'browser']) {
  test(`${runtime}: a wrong current password (401) is shown, not a logout, when the Host says the sign-in is valid`, async () => {
    const h = utilityHarness({ runtime, hostAuth: 'valid', request: async () => { throw rejection(401, 'Current password is incorrect'); } });
    assert.equal(await changePassword(h), '');
    assert.equal(h.statusChecks(), 1, 'the Host is asked once');
    assert.deepEqual(h.shellNotices.map((notice) => [notice.message, notice.options.error]), [['Current password is incorrect', true]]);
    assert.deepEqual(h.plugin, []);
    assert.equal(h.local.get('oysterun_token'), 'dash-token');
    assert.deepEqual(h.navigations, []);
  });

  test(`${runtime}: no answer from the Host keeps the sign-in and shows the error`, async () => {
    const h = utilityHarness({ runtime, hostAuth: 'no_answer', request: async () => { throw rejection(401, 'Current password is incorrect'); } });
    assert.equal(await changePassword(h), '');
    assert.deepEqual(h.shellNotices.map((notice) => notice.message), ['Current password is incorrect']);
    assert.equal(h.local.get('oysterun_token'), 'dash-token');
    assert.deepEqual(h.navigations, []);
  });
}

test('app: a sign-in the Host confirms ended returns to the App sign-in page and forgets the Keychain token', async () => {
  const h = utilityHarness({ runtime: 'app', hostAuth: 'ended', request: async () => { throw rejection(401, 'Authentication required'); } });
  assert.equal(await changePassword(h), '');
  assert.deepEqual(h.shellNotices, []);
  assert.deepEqual(h.plugin, [{ method: 'clear', options: { origin: ORIGIN } }]);
  assert.equal(h.local.has('oysterun_token'), false);
  assert.deepEqual(h.navigations, [{ kind: 'replace', url: LOGGED_OUT_URL }]);
});

test('browser: Change Password success signs in again; a confirmed ended sign-in opens login with the expired notice', async () => {
  let h = utilityHarness({ runtime: 'browser', request: async () => ({ status: 'password_changed' }) });
  assert.equal(await changePassword(h), '');
  assert.deepEqual(h.navigations, [{ kind: 'assign', url: '/app/sessions' }]);
  assert.equal(h.session.get('oysterun.utility-login-notice'), 'password_changed');
  assert.equal(h.local.has('oysterun_token'), false);
  assert.equal(h.statusChecks(), 0, 'success needs no check');
  h = utilityHarness({ runtime: 'browser', hostAuth: 'ended', request: async () => { throw rejection(401, 'Authentication required'); } });
  assert.equal(await changePassword(h), '');
  assert.deepEqual(h.navigations, [{ kind: 'assign', url: '/app/sessions' }]);
  assert.equal(h.session.get('oysterun.utility-login-notice'), 'expired');
  assert.deepEqual(h.shellNotices, []);
  assert.deepEqual(h.plugin, []);
});

test('the error is shown only after the Host answers', async () => {
  let answer;
  const h = utilityHarness({
    runtime: 'browser',
    hostAuth: () => new Promise((resolve) => { answer = resolve; }),
    request: async () => { throw rejection(401, 'Current password is incorrect'); },
  });
  const r = await changePassword(h, { keepMounted: true });
  assert.equal(h.statusChecks(), 1);
  assert.deepEqual(h.shellNotices, [], 'nothing shown while the Host has not answered');
  await act(async () => { answer(response(200, { authenticated: true })); await h.clock.flush(); });
  assert.deepEqual(h.shellNotices.map((notice) => notice.message), ['Current password is incorrect']);
  act(() => r.unmount());
});

test('one Host check at a time; no answer within 3 s keeps the sign-in', async () => {
  const env = makeWindow({ runtime: 'browser', token: 'dash-token' });
  const { boundary, fetches } = loadBoundary(env, { status: () => new Promise(() => undefined) });
  const first = boundary.isOysterunHostRequestSignInRejected({ status: 401 });
  const second = boundary.isOysterunHostRequestSignInRejected({ status: 403 });
  await env.clock.flush();
  assert.equal(fetches.filter((entry) => entry.url === '/auth/status').length, 1, 'concurrent rejections share one check');
  await env.clock.advance(3000);
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  assert.equal(await boundary.isOysterunHostRequestSignInRejected({ status: 500 }), false, 'not a 401/403: no check');
  assert.equal(fetches.filter((entry) => entry.url === '/auth/status').length, 1);
  assert.equal(env.local.get('oysterun_token'), 'dash-token');
});

test('a token replaced during the check is never cleared by the old answer', async () => {
  const env = makeWindow({ runtime: 'browser', token: 'old-token' });
  const { boundary } = loadBoundary(env, {
    status: async () => {
      env.local.set('oysterun_token', 'new-token');
      return response(401, { error: 'Authentication required' });
    },
  });
  assert.equal(await boundary.isOysterunHostRequestSignInRejected({ status: 401 }), false);
  assert.equal(env.local.get('oysterun_token'), 'new-token');
});

test('module: every helper is a no-op outside the Capacitor App', () => {
  for (const runtime of ['browser', 'web-capacitor']) {
    const env = makeWindow({ runtime, token: 'dash-token' });
    const auth = loadCapacitorAuth(env.window);
    assert.equal(auth.isOysterunCapacitorAppRuntime(), false);
    assert.equal(auth.isOysterunCapacitorDashboardAuthRuntime(), false);
    auth.saveOysterunCapacitorDashboardToken('x');
    auth.clearOysterunCapacitorDashboardToken();
    assert.equal(auth.redirectToOysterunCapacitorBootstrapForRecovery(), false);
    assert.equal(auth.redirectToOysterunCapacitorBootstrapAfterLogout(), false);
    assert.equal(auth.isOysterunHostAuthRejection({ status: 401 }), true, '401/403 rule');
    assert.equal(auth.isOysterunHostAuthRejection({ status: 500 }), false);
    assert.deepEqual(env.plugin, []);
    assert.deepEqual(env.navigations, []);
    assert.equal(env.local.get('oysterun_token'), 'dash-token');
  }
  const env = makeWindow({ runtime: 'app', token: 'dash-token' });
  const auth = loadCapacitorAuth(env.window);
  // P481: only "this is a 401/403" in both runtimes; the Host decides whether the sign-in ended.
  assert.equal(auth.isOysterunHostAuthRejection({ status: 401 }), true);
  assert.equal(auth.isOysterunHostAuthRejection({ status: 500 }), false);
  auth.saveOysterunCapacitorDashboardToken('');
  assert.deepEqual(env.plugin, [], 'an empty token is never saved');
});

test('P598 Android App: logout opens its own sign-in page at https://localhost; no native store is used', () => {
  const env = makeWindow({ runtime: 'android', token: 'dash-token' });
  const auth = loadCapacitorAuth(env.window);
  assert.equal(auth.isOysterunCapacitorAppRuntime(), true);
  assert.equal(auth.isOysterunCapacitorDashboardAuthRuntime(), false, 'no OysterunDashboardAuth plugin on Android yet');
  assert.equal(auth.redirectToOysterunCapacitorBootstrapForRecovery(), false);
  auth.saveOysterunCapacitorDashboardToken('x');
  assert.equal(auth.redirectToOysterunCapacitorBootstrapAfterLogout(), true);
  assert.deepEqual(env.navigations, [{ kind: 'replace', url: 'https://localhost/index.html?logged_out=1' }]);
  assert.equal(env.local.get('oysterun_token'), undefined);
  assert.deepEqual(env.plugin, []);
});
