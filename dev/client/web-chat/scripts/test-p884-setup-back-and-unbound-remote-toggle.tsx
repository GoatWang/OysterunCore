#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// P884: Setup Phone Back navigation to origin & unbound Remote Access interactive error notice.

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:8802/app/settings',
  pretendToBeVisual: true,
});
const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
const activeIntervals = new Set<ReturnType<typeof setInterval>>();
const trackedSetTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const id = setTimeout((...a: unknown[]) => {
    activeTimeouts.delete(id);
    fn(...a);
  }, ms, ...args);
  activeTimeouts.add(id);
  return id;
}) as typeof setTimeout;
const trackedClearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
  if (id !== undefined) {
    activeTimeouts.delete(id);
    clearTimeout(id);
  }
}) as typeof clearTimeout;
const trackedSetInterval = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const id = setInterval(fn, ms, ...args);
  activeIntervals.add(id);
  return id;
}) as typeof setInterval;
const trackedClearInterval = ((id?: ReturnType<typeof setInterval>) => {
  if (id !== undefined) {
    activeIntervals.delete(id);
    clearInterval(id);
  }
}) as typeof clearInterval;

Object.assign(dom.window, {
  setTimeout: trackedSetTimeout,
  clearTimeout: trackedClearTimeout,
  setInterval: trackedSetInterval,
  clearInterval: trackedClearInterval,
});
if (!dom.window.matchMedia) {
  dom.window.matchMedia = () =>
    ({
      matches: false,
      media: '',
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
if (!dom.window.IntersectionObserver) {
  dom.window.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
}
if (!dom.window.ResizeObserver) {
  dom.window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!dom.window.HTMLElement.prototype.scrollIntoView) {
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
}

const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.HTMLElement = dom.window.HTMLElement;
globals.HTMLInputElement = dom.window.HTMLInputElement;
globals.HTMLButtonElement = dom.window.HTMLButtonElement;
globals.Node = dom.window.Node;
globals.Element = dom.window.Element;
globals.SVGElement = dom.window.SVGElement;
globals.MutationObserver = dom.window.MutationObserver;
globals.ResizeObserver = dom.window.ResizeObserver;
globals.IntersectionObserver = dom.window.IntersectionObserver;
globals.matchMedia = dom.window.matchMedia;
globals.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
globals.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});

type FetchRecord = {
  method: string;
  url: string;
  pathname: string;
  search: string;
  body: Record<string, unknown> | null;
};
type FetchResponder = (req: FetchRecord) => Promise<Response> | Response;

let currentResponder: FetchResponder = () =>
  new Response(JSON.stringify({}), { status: 404, headers: { 'Content-Type': 'application/json' } });
let fetchLog: FetchRecord[] = [];

const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const urlStr =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(urlStr, 'http://localhost:8802');
  const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  let body: Record<string, unknown> | null = null;
  if (typeof init?.body === 'string' && init.body.trim()) {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = null;
    }
  }
  const rec: FetchRecord = { method, url: urlStr, pathname: parsed.pathname, search: parsed.search, body };
  fetchLog.push(rec);
  return await currentResponder(rec);
};

const origFetch = globalThis.fetch;
globals.fetch = mockFetch;
dom.window.fetch = mockFetch;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
const {
  getSetupTabSessionId,
  normalizeSetupReturnPath,
  resolveSetupStep2aBackDecision,
} = await import('../src/oysterun/surfaces/setup/setupReturnPath');
const { OysterunSetupSurface } = await import(
  '../src/oysterun/surfaces/setup/OysterunSetupSurface'
);
const { HostPreferencesSurface } = await import(
  '../src/oysterun/surfaces/settings/HostPreferencesSurface'
);
const { OysterunShellNoticeRegion, resolveOysterunShellNotice } = await import(
  '../src/oysterun/OysterunShellNotice'
);
const { decideOysterunBackKeyStep } = await import('../src/oysterun/OysterunAndroidBackKey');

const EXPECTED_UNBOUND_NOTICE =
  'Bind an Apple or Google account in Account & Remote above to enable Remote Access.';
const UNBOUND_DEDUPE_KEY = 'host-remote-access-account-required';
const BIND_QR_SVG = 'data:image/svg+xml;base64,QklORF9RUl9TVkc=';

const jsonResponse = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const flush = async (n = 16) => {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

function defaultSetupStatus(overrides: Record<string, unknown> = {}) {
  return {
    initialized: true,
    setup_required: false,
    local_only: true,
    remote_state: 'local_only',
    remote_ready: false,
    local_origin: 'http://localhost:8802',
    remote_url: null,
    download_url: 'https://oysterun.com/download',
    download_qr_svg_data_uri: 'data:image/svg+xml;base64,RE9XTkxPQUQ=',
    init_token_valid: false,
    ...overrides,
  };
}

function defaultPreferencesPayload(overrides: Record<string, unknown> = {}) {
  return {
    display_name: 'My Local Mac',
    default_browse_path: '/Users/example/Projects',
    config_path: '/Users/example/.oysterun/config.json',
    local_url: 'http://127.0.0.1:8802',
    managed_tunnel_enabled: false,
    remote_runtime_enabled: false,
    managed_endpoint: null,
    managed_tunnel_status: 'disabled',
    host_restart_supported: true,
    account: {
      bound: false,
      bound_email_display: null,
      provider: null,
    },
    providers: [],
    notifications: {
      sound_enabled: true,
      browser_enabled: false,
    },
    voice_input: {
      enabled: false,
      provider: 'openai',
      has_api_key: false,
      language: 'auto',
    },
    daily_telemetry_enabled: true,
    ...overrides,
  };
}

function makeDefaultResponder(opts: {
  preferences?: Record<string, unknown> | null;
  preferencesStatus?: number;
  preferencesPromise?: () => Promise<Response>;
  setupStatus?: Record<string, unknown>;
  bindStatusResponder?: () => Promise<Response> | Response;
} = {}): FetchResponder {
  return async (req) => {
    if (req.pathname === '/setup/status') {
      return jsonResponse(defaultSetupStatus(opts.setupStatus || {}));
    }
    if (req.pathname === '/dev/preferences') {
      if (opts.preferencesPromise) return await opts.preferencesPromise();
      if (opts.preferencesStatus && opts.preferencesStatus >= 400) {
        return jsonResponse({ error: 'Preferences unavailable' }, opts.preferencesStatus);
      }
      return jsonResponse(opts.preferences ?? defaultPreferencesPayload());
    }
    if (req.pathname === '/dev/preferences/account') {
      return jsonResponse({
        account: { bound: false, bound_email_display: null },
        remote_eligible: false,
        remote_ineligible_reason: 'account_required_for_managed_tunnel',
        remote_state: 'local_only',
        remote_ready: false,
      });
    }
    if (req.pathname === '/setup/phone-pair/start') {
      return jsonResponse({
        bind_code: 'bind-p884-0001',
        qr_svg_data_uri: BIND_QR_SVG,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        expires_in_seconds: 600,
        host_id: 'h-p884-test',
        host_display_name: 'My Local Mac',
      });
    }
    if (req.pathname === '/setup/phone-pair/status') {
      if (opts.bindStatusResponder) return await opts.bindStatusResponder();
      return jsonResponse({ status: 'waiting_scan', remote_ready: false });
    }
    if (req.pathname === '/dev/preferences/remote-access' && req.method === 'POST') {
      const enabled = Boolean(req.body?.enabled);
      return jsonResponse({
        remote_enabled: enabled,
        preferences: defaultPreferencesPayload({
          account: { bound: true, bound_email_display: 'owner@example.com', provider: 'apple' },
          managed_tunnel_enabled: enabled,
          remote_runtime_enabled: enabled,
          managed_tunnel_status: enabled ? 'pending' : 'disabled',
        }),
      });
    }
    if (req.pathname === '/dev/preferences/skills') {
      return jsonResponse({ skills: [], roots: [], updates_available: 0 });
    }
    if (req.pathname === '/dev/preferences/provider-updates') {
      return jsonResponse({ checked_at: null, providers: [] });
    }
    if (req.pathname === '/dev/preferences/update-status') {
      return jsonResponse({ supported: false, state: 'idle' });
    }
    if (req.pathname === '/dev/preferences/notification-preferences') {
      return jsonResponse({ sound_enabled: true });
    }
    if (req.pathname === '/dev/preferences/voice-input/catalog') {
      return jsonResponse({ providers: [] });
    }
    if (req.pathname === '/dev/preferences/voice-input/usage') {
      return jsonResponse({ month: '2026-12', seconds: 0 });
    }
    if (req.pathname === '/dev/preferences/managed-quota') {
      return jsonResponse({ state: 'ok' });
    }
    if (req.pathname === '/dev/preferences/diagnostics') {
      return jsonResponse({});
    }
    return jsonResponse({});
  };
}

const HOST_SESSION_DEFAULTS_JSON = JSON.stringify({
  claude: { model: 'claude', reasoning_effort: '', permission_mode: 'default' },
  codex: { model: 'codex', reasoning_effort: '', approval_policy: 'on-request' },
  xai: { model: 'grok', reasoning_effort: '', approval_policy: 'always-approve' },
  agy: { model: 'gemini', reasoning_effort: '' },
  opencode: { model: '', reasoning_effort: '' },
});

function renderApp(initialEntries: Array<string | { pathname: string; search?: string; state?: unknown }>) {
  const container = document.createElement('div');
  document.body.innerHTML = '';
  const defaultsScript = document.createElement('script');
  defaultsScript.id = 'host-default-session-defaults-json';
  defaultsScript.type = 'application/json';
  defaultsScript.textContent = HOST_SESSION_DEFAULTS_JSON;
  document.body.appendChild(defaultsScript);
  document.body.appendChild(container);
  const router = createMemoryRouter(
    [
      {
        path: '/app/settings',
        element: (
          <>
            <OysterunShellNoticeRegion className="shell-notice" errorClassName="shell-notice-error" />
            <HostPreferencesSurface />
          </>
        ),
      },
      {
        path: '/app/host-preferences',
        element: (
          <>
            <OysterunShellNoticeRegion className="shell-notice" errorClassName="shell-notice-error" />
            <HostPreferencesSurface />
          </>
        ),
      },
      {
        path: '/app/setup',
        element: (
          <>
            <OysterunShellNoticeRegion className="shell-notice" errorClassName="shell-notice-error" />
            <OysterunSetupSurface />
          </>
        ),
      },
      {
        path: '/app/sessions',
        element: <div id="sessions-sentinel">Sessions Home</div>,
      },
    ],
    { initialEntries }
  );
  const root = createRoot(container);
  act(() => {
    root.render(<RouterProvider router={router} />);
  });
  return {
    container,
    router,
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function setVisibleRect(el: Element) {
  Object.defineProperty(el, 'getClientRects', {
    configurable: true,
    value: () => [{ width: 100, height: 40, top: 0, left: 0, right: 100, bottom: 40 }],
  });
}

try {
  // ---------------------------------------------------------------------------
  // 1. Unit tests for setupReturnPath.ts (whitelist, security rejects, decisions)
  // ---------------------------------------------------------------------------
  assert.equal(normalizeSetupReturnPath('/app/settings', 'http://localhost:8802'), '/app/settings');
  assert.equal(normalizeSetupReturnPath('/app/settings/', 'http://localhost:8802'), '/app/settings');
  assert.equal(
    normalizeSetupReturnPath('/app/host-preferences', 'http://localhost:8802'),
    '/app/host-preferences'
  );
  assert.equal(
    normalizeSetupReturnPath('/app/host-preferences/', 'http://localhost:8802'),
    '/app/host-preferences'
  );
  assert.equal(normalizeSetupReturnPath('/app', 'http://localhost:8802'), '/app/sessions');
  assert.equal(normalizeSetupReturnPath('/app/sessions', 'http://localhost:8802'), '/app/sessions');
  assert.equal(
    normalizeSetupReturnPath('/app/sessions/room-123/chat', 'http://localhost:8802'),
    '/app/sessions/room-123/chat'
  );
  assert.equal(
    normalizeSetupReturnPath('/app/mail/thread-1', 'http://localhost:8802'),
    '/app/mail/thread-1'
  );
  assert.equal(
    normalizeSetupReturnPath('/app/mail?view=inbox', 'http://localhost:8802'),
    '/app/mail?view=inbox'
  );
  assert.equal(
    normalizeSetupReturnPath('/app/explorer?path=%2FUsers%2Fdemo', 'http://localhost:8802'),
    '/app/explorer?path=%2FUsers%2Fdemo'
  );
  assert.equal(
    normalizeSetupReturnPath('/app/usage?range=30d', 'http://localhost:8802'),
    '/app/usage?range=30d'
  );
  assert.equal(
    normalizeSetupReturnPath('/app/sessions#section-1', 'http://localhost:8802'),
    '/app/sessions#section-1'
  );

  const rejectedPaths: unknown[] = [
    null,
    undefined,
    '',
    '   ',
    'https://evil.example/app/settings',
    'http://localhost:8802/app/settings',
    '//evil.example/app/settings',
    '/\\evil.example/app/settings',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    '/app/setup',
    '/app/setup/',
    '/app/setup?step=phone',
    '/app/setup/phone',
    '/app/settings?tab=1',
    '/app/settings?',
    '/app/settings#',
    '/app/settings#host-preferences-account-section',
    '/app/settings?tab=x#hash',
    '/app/host-preferences?x=1',
    '/app/host-preferences?',
    '/app/host-preferences#section',
    '/app/host-preferences?bind_code=fixture',
    '/app/settings?password=fixture',
    '/app/settings/../login',
    '/app/setup/../settings',
    '/app/settings/%2e%2e/login',
    '/app/sessions/a%2fb/chat',
    '/app/settings%5cfoo',
    '/app//mail',
    '/login',
    '/app/login',
    '/auth/login',
    '/api/sessions',
    '/dev/preferences',
    '/setup/status',
    '/app/sessions?init_token=abc',
    '/app/sessions?bind_code=123',
    '/app/sessions?BIND_CODE=123',
    '/app/sessions?token=secret',
    '/app/sessions?return_path=%2Fapp%2Fsettings',
    '/app/sessions?qr=payload',
    '/app/sessions?password=pw',
    '/app/sessions?secret=s',
    '/app/settings\r\nX-Injected: 1',
    '/app/settings\0',
    '/app/settings\u202e',
    '/app/settings\u2060',
    '/app/settings#javascript:alert(1)',
    '/app/settings#bad/hash',
    // P884 fix-r2: All 9 Verifier Astra deep probes + same-class edge permutations
    '/app/mail?view=ok%26token%3Dfixture',
    '/app/mail?x=%2Fapp%2Fsettings%3Fpassword%3Dfixture',
    '/app/mail?token%5B0%5D=fixture',
    '/app/mail?x=%00',
    '/app/mail?return_path%5B%5D=fixture',
    '/app/usage?ref=%2Fapp%2Fmail%3Fbind_code%3Dfixture',
    '/app/mail/%E2%80%8B',
    '/app/mail/%252e%252e',
    '/app/mail/a\u034fb',
    '/app/mail/%25%32%65%25%32%65',
    '/app/mail/%C0%AF',
    '/app/mail/%EF%BB%BF',
    '/app/mail/%E2%80%AE',
    '/app/mail/..',
    '/app/mail?view=ok%00',
    '/app/mail?view=ok%E2%80%8B',
    '/app/mail?view=%2Fapp%2Fsettings',
    '/app/mail?view=https%3A%2F%2Fevil.example',
    '/app/mail?view=ok%2526token%253D1',
    '/app/mail?token[0]=fixture',
    '/app/mail?return_path[a]=fixture',
    '/app/mail?a[token]=1',
    '/app/mail?user.password=1',
    '/app/explorer?path=%2FUsers%2Fdemo%2F..%2Fsecret',
    '/app/explorer?path=%2Fapp%2Fsettings',
    '/app/sessions?tab=ok#bad%20hash',
  ];
  for (const bad of rejectedPaths) {
    assert.equal(
      normalizeSetupReturnPath(bad, 'http://localhost:8802'),
      null,
      `Expected return path to be rejected: ${JSON.stringify(bad)}`
    );
  }

  assert.deepEqual(
    resolveSetupStep2aBackDecision({
      enteredFromStep2: true,
      locationState: { oysterunSetupReturn: { returnPath: '/app/settings', tabSessionId: 't1', fromIdx: 1 } },
      search: '?step=phone&return_path=%2Fapp%2Fsettings',
      historyIdx: 2,
      currentTabSessionId: 't1',
      origin: 'http://localhost:8802',
    }),
    { action: 'step2' }
  );
  assert.deepEqual(
    resolveSetupStep2aBackDecision({
      enteredFromStep2: false,
      locationState: { oysterunSetupReturn: { returnPath: '/app/settings', tabSessionId: 't1', fromIdx: 1 } },
      search: '?step=phone&return_path=%2Fapp%2Fsettings',
      historyIdx: 2,
      currentTabSessionId: 't1',
      origin: 'http://localhost:8802',
    }),
    { action: 'history_back', to: '/app/settings' }
  );
  assert.deepEqual(
    resolveSetupStep2aBackDecision({
      enteredFromStep2: false,
      locationState: { oysterunSetupReturn: { returnPath: '/app/settings', tabSessionId: 'old-tab', fromIdx: 1 } },
      search: '?step=phone&return_path=%2Fapp%2Fsettings',
      historyIdx: 2,
      currentTabSessionId: 'new-tab',
      origin: 'http://localhost:8802',
    }),
    { action: 'navigate_replace', to: '/app/settings' }
  );
  assert.deepEqual(
    resolveSetupStep2aBackDecision({
      enteredFromStep2: false,
      locationState: { oysterunSetupReturn: { returnPath: '/app/settings', tabSessionId: 't1', fromIdx: 1 } },
      search: '?step=phone&return_path=%2Fapp%2Fhost-preferences',
      historyIdx: 5,
      currentTabSessionId: 't1',
      origin: 'http://localhost:8802',
    }),
    { action: 'navigate_replace', to: '/app/host-preferences' }
  );
  assert.deepEqual(
    resolveSetupStep2aBackDecision({
      enteredFromStep2: false,
      locationState: null,
      search: '?step=phone&return_path=https%3A%2F%2Fevil.example',
      historyIdx: 1,
      currentTabSessionId: 't1',
      origin: 'http://localhost:8802',
    }),
    { action: 'navigate_replace', to: '/app/sessions' }
  );
  assert.deepEqual(
    resolveSetupStep2aBackDecision({
      enteredFromStep2: false,
      locationState: null,
      search: '?step=phone',
      historyIdx: 0,
      currentTabSessionId: 't1',
      origin: 'http://localhost:8802',
    }),
    { action: 'navigate_replace', to: '/app/sessions' }
  );
  // Duplicate return_path parameters must fail closed to /app/sessions.
  assert.deepEqual(
    resolveSetupStep2aBackDecision({
      enteredFromStep2: false,
      locationState: null,
      search: '?step=phone&return_path=%2Fapp%2Fsettings&return_path=%2Fapp%2Fmail',
      historyIdx: 1,
      currentTabSessionId: 't1',
      origin: 'http://localhost:8802',
    }),
    { action: 'navigate_replace', to: '/app/sessions' }
  );
  console.log('PASS 1/8: setupReturnPath unit allowlist, security rejections & decision precedence');

  // ---------------------------------------------------------------------------
  // 2b. P884 fix-r2: Query/fragment-bearing Preferences origins NEVER grant history_back
  //     and Back replaces safely with /app/sessions; all 9 Astra crafted probes replace with /app/sessions.
  // ---------------------------------------------------------------------------
  for (const dirtyOrigin of [
    '/app/host-preferences?bind_code=fixture',
    '/app/settings?password=fixture',
    '/app/settings?tab=1',
    '/app/settings?return_path=fixture',
    '/app/settings?tab=x#hash',
    '/app/settings#section',
  ]) {
    fetchLog = [];
    currentResponder = makeDefaultResponder();
    const app = renderApp([dirtyOrigin]);
    await flush(24);
    const enableBtn = document.getElementById('host-account-enable-remote-btn') as HTMLButtonElement | null;
    assert.ok(enableBtn, `Expected Enable Remote Access button on ${dirtyOrigin}`);
    act(() => {
      enableBtn.click();
    });
    await flush(24);
    assert.equal(app.router.state.location.pathname, '/app/setup');
    assert.equal(
      app.router.state.location.search,
      '?step=phone',
      `Dirty preferences origin ${dirtyOrigin} must NOT propagate return_path`
    );
    const dirtyState = app.router.state.location.state as { oysterunSetupReturn?: unknown } | null;
    assert.equal(
      dirtyState?.oysterunSetupReturn,
      undefined,
      `Dirty preferences origin ${dirtyOrigin} must NOT grant oysterunSetupReturn / history_back`
    );
    const backBtn = document.getElementById('setup-phone-back-btn') as HTMLButtonElement | null;
    assert.ok(backBtn, 'Expected #setup-phone-back-btn');
    act(() => {
      backBtn.click();
    });
    await flush(24);
    assert.equal(
      app.router.state.location.pathname,
      '/app/sessions',
      `Back from dirty origin ${dirtyOrigin} must replace safely with /app/sessions`
    );
    assert.equal(app.router.state.location.search, '', 'Must never copy disallowed query parameters');
    assert.equal(app.router.state.location.hash, '', 'Must never copy disallowed fragment');
    app.unmount();
  }

  for (const craftedProbe of [
    '/app/mail?view=ok%26token%3Dfixture',
    '/app/mail?x=%2Fapp%2Fsettings%3Fpassword%3Dfixture',
    '/app/mail?token%5B0%5D=fixture',
    '/app/mail?x=%00',
    '/app/mail?return_path%5B%5D=fixture',
    '/app/usage?ref=%2Fapp%2Fmail%3Fbind_code%3Dfixture',
    '/app/mail/%E2%80%8B',
    '/app/mail/%252e%252e',
    '/app/mail/a\u034fb',
  ]) {
    fetchLog = [];
    currentResponder = makeDefaultResponder();
    const app = renderApp([`/app/setup?step=phone&return_path=${encodeURIComponent(craftedProbe)}`]);
    await flush(24);
    const backBtn = document.getElementById('setup-phone-back-btn') as HTMLButtonElement | null;
    assert.ok(backBtn, `Expected #setup-phone-back-btn for probe ${craftedProbe}`);
    act(() => {
      backBtn.click();
    });
    await flush(24);
    assert.equal(
      app.router.state.location.pathname,
      '/app/sessions',
      `Crafted probe ${craftedProbe} must fall back directly to /app/sessions`
    );
    assert.equal(app.router.state.location.search, '');
    app.unmount();
  }
  console.log('PASS 2b: Dirty Preferences origins & all 9 Astra crafted probes fail closed to /app/sessions');

  // ---------------------------------------------------------------------------
  // 2. Host Preferences (/app/settings & /app/host-preferences) -> 2A -> Back
  // ---------------------------------------------------------------------------
  for (const originPath of ['/app/settings', '/app/host-preferences']) {
    fetchLog = [];
    currentResponder = makeDefaultResponder();
    const app = renderApp([originPath]);
    await flush(24);
    const enableBtn = document.getElementById('host-account-enable-remote-btn') as HTMLButtonElement | null;
    assert.ok(enableBtn, `Expected Enable Remote Access button on ${originPath}`);
    act(() => {
      enableBtn.click();
    });
    await flush(24);
    assert.equal(app.router.state.location.pathname, '/app/setup');
    assert.equal(
      app.router.state.location.search,
      `?step=phone&return_path=${encodeURIComponent(originPath)}`
    );
    const routeState = app.router.state.location.state as {
      oysterunSetupReturn?: { returnPath?: string; tabSessionId?: string; fromIdx?: number | null };
    };
    assert.equal(routeState?.oysterunSetupReturn?.returnPath, originPath);
    assert.equal(typeof routeState?.oysterunSetupReturn?.tabSessionId, 'string');
    assert.deepEqual(
      Object.keys(routeState?.oysterunSetupReturn || {}).sort(),
      ['fromIdx', 'returnPath', 'tabSessionId'],
      'Route state must contain only clean origin metadata (no secrets/QR/drafts)'
    );
    const step2a = document.querySelector('[data-oysterun-setup-step="phone-download"]');
    assert.ok(step2a, 'Expected Step 2A phone download view');
    const backBtn = document.getElementById('setup-phone-back-btn') as HTMLButtonElement | null;
    assert.ok(backBtn, 'Expected #setup-phone-back-btn');
    assert.equal(backBtn.getAttribute('data-oysterun-back-action'), 'primary');
    act(() => {
      backBtn.click();
    });
    await flush(24);
    assert.equal(
      app.router.state.location.pathname,
      originPath,
      `Expected Back from 2A to return to exact origin ${originPath}`
    );
    assert.equal(
      document.querySelector('[data-oysterun-setup-step="choose"]'),
      null,
      'Must NOT fall back to Step 2 choose screen'
    );
    app.unmount();
  }
  console.log('PASS 2/8: /app/settings and /app/host-preferences -> 2A -> Back returns to exact origin');

  // ---------------------------------------------------------------------------
  // 3. 2A -> 2B -> Back stops polling, ignores late response, then 2A -> Back returns to origin
  // ---------------------------------------------------------------------------
  {
    fetchLog = [];
    let resolveLatePoll: ((res: Response) => void) | null = null;
    currentResponder = makeDefaultResponder({
      bindStatusResponder: () =>
        new Promise<Response>((resolve) => {
          resolveLatePoll = resolve;
        }),
    });
    const app = renderApp(['/app/settings']);
    await flush(24);
    act(() => {
      (document.getElementById('host-account-enable-remote-btn') as HTMLButtonElement).click();
    });
    await flush(24);
    act(() => {
      (document.getElementById('setup-phone-next-btn') as HTMLButtonElement).click();
    });
    await flush(24);
    assert.ok(document.querySelector('[data-oysterun-setup-step="phone-pair"]'), 'Expected Step 2B');
    const pairBackBtn = document.getElementById('setup-pair-back-btn') as HTMLButtonElement | null;
    assert.ok(pairBackBtn, 'Expected #setup-pair-back-btn');
    assert.equal(pairBackBtn.getAttribute('data-oysterun-back-action'), 'primary');

    // Wait slightly longer than the 2s poll interval so one in-flight poll starts, or leave timer pending.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2100));
    });
    const pollsBeforeBack = fetchLog.filter((r) => r.pathname === '/setup/phone-pair/status').length;
    assert.ok(pollsBeforeBack >= 1, 'Expected active Step 2B poll to have started');

    act(() => {
      pairBackBtn.click();
    });
    await flush(16);
    assert.ok(
      document.querySelector('[data-oysterun-setup-step="phone-download"]'),
      'First Back from 2B must return to 2A'
    );

    // Deliver late remote_ready response from the cancelled poll; it MUST be ignored!
    if (resolveLatePoll) {
      await act(async () => {
        resolveLatePoll!(
          jsonResponse({
            status: 'bound',
            remote_ready: true,
            remote_url: 'https://late.example.invalid',
            bound_email_display: 'late@example.com',
          })
        );
        await Promise.resolve();
      });
    }
    await flush(16);
    assert.ok(
      document.querySelector('[data-oysterun-setup-step="phone-download"]'),
      'Late poll response must NOT alter Step 2A screen'
    );
    assert.equal(document.querySelector('[data-oysterun-setup-pair-ready="true"]'), null);
    assert.equal(document.querySelector('.shell-notice'), null, 'Late poll must NOT show ready notice');

    // Wait 2.3s to prove no further polling fires after returning to 2A.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2300));
    });
    const pollsAfterBack = fetchLog.filter((r) => r.pathname === '/setup/phone-pair/status').length;
    assert.equal(pollsAfterBack, pollsBeforeBack, 'Polling must stop immediately after 2B -> 2A Back');

    // Second Back from 2A returns to /app/settings!
    act(() => {
      (document.getElementById('setup-phone-back-btn') as HTMLButtonElement).click();
    });
    await flush(24);
    assert.equal(app.router.state.location.pathname, '/app/settings');
    app.unmount();
  }
  console.log('PASS 3/8: 2B -> 2A stops polling, ignores late response, preserves origin for second Back');

  // ---------------------------------------------------------------------------
  // 4. Step 2 -> Use on Phone App -> 2A -> Back returns to Step 2 with 0 bind/sync/QR calls
  // ---------------------------------------------------------------------------
  {
    fetchLog = [];
    currentResponder = makeDefaultResponder();
    const app = renderApp(['/app/setup']);
    await flush(24);
    assert.ok(document.querySelector('[data-oysterun-setup-step="choose"]'), 'Expected Step 2');
    act(() => {
      (document.getElementById('setup-choose-phone-btn') as HTMLButtonElement).click();
    });
    await flush(16);
    assert.ok(document.querySelector('[data-oysterun-setup-step="phone-download"]'), 'Expected Step 2A');
    act(() => {
      (document.getElementById('setup-phone-back-btn') as HTMLButtonElement).click();
    });
    await flush(16);
    assert.ok(
      document.querySelector('[data-oysterun-setup-step="choose"]'),
      'Back from Step 2-originated 2A must return to Step 2'
    );
    const forbidden = fetchLog.filter(
      (r) =>
        r.pathname.includes('/dev/preferences/account') ||
        r.pathname.includes('/setup/phone-pair/') ||
        r.pathname.includes('/auth/bootstrap-token')
    );
    assert.equal(forbidden.length, 0, 'Step 2 -> 2A -> Back must emit 0 account/bind/QR requests');
    app.unmount();
  }
  console.log('PASS 4/8: Step 2 -> 2A -> Back returns to Step 2 with zero bind/sync/QR calls');

  // ---------------------------------------------------------------------------
  // 5. Direct / untrusted / reload entries & 2B "Sign in on this computer instead"
  // ---------------------------------------------------------------------------
  {
    for (const url of [
      '/app/setup?step=phone',
      '/app/setup?step=phone&return_path=https%3A%2F%2Fevil.example',
      '/app/setup?step=phone&return_path=%2Fapp%2Fsettings%3Ffoo%3D1',
      '/app/setup?step=phone&return_path=%2Fapp%2Fsetup',
      '/app/setup?step=phone&return_path=%2Fauth%2Flogin',
    ]) {
      fetchLog = [];
      currentResponder = makeDefaultResponder();
      const app = renderApp([url]);
      await flush(20);
      act(() => {
        (document.getElementById('setup-phone-back-btn') as HTMLButtonElement).click();
      });
      await flush(16);
      assert.equal(
        app.router.state.location.pathname,
        '/app/sessions',
        `Untrusted/direct entry ${url} must fall back to /app/sessions`
      );
      const pairCalls = fetchLog.filter((r) => r.pathname.includes('/setup/phone-pair/'));
      assert.equal(pairCalls.length, 0, '2A mount/back must never auto-issue pairing code');
      app.unmount();
    }

    // Reload / cloned tab with valid return_path replaces with validated return_path and does not auto-issue QR
    fetchLog = [];
    currentResponder = makeDefaultResponder();
    const reloadApp = renderApp([
      {
        pathname: '/app/setup',
        search: '?step=phone&return_path=%2Fapp%2Fhost-preferences',
        state: {
          oysterunSetupReturn: {
            returnPath: '/app/host-preferences',
            tabSessionId: 'stale-other-tab-id',
            fromIdx: 0,
          },
        },
      },
    ]);
    await flush(20);
    assert.equal(
      fetchLog.filter((r) => r.pathname.includes('/setup/phone-pair/')).length,
      0,
      'Reloaded 2A must not auto-issue pairing code'
    );
    act(() => {
      (document.getElementById('setup-phone-back-btn') as HTMLButtonElement).click();
    });
    await flush(16);
    assert.equal(reloadApp.router.state.location.pathname, '/app/host-preferences');
    reloadApp.unmount();

    // 2B "Sign in on this computer instead" navigates to /app/settings#host-preferences-account-section (replace)
    fetchLog = [];
    currentResponder = makeDefaultResponder();
    const signInInsteadApp = renderApp(['/app/settings']);
    await flush(24);
    act(() => {
      (document.getElementById('host-account-enable-remote-btn') as HTMLButtonElement).click();
    });
    await flush(20);
    act(() => {
      (document.getElementById('setup-phone-next-btn') as HTMLButtonElement).click();
    });
    await flush(24);
    const signInBtn = document.getElementById('setup-open-account-remote-btn') as HTMLButtonElement | null;
    assert.ok(signInBtn, 'Expected #setup-open-account-remote-btn on Step 2B');
    act(() => {
      signInBtn.click();
    });
    await flush(20);
    assert.equal(signInInsteadApp.router.state.location.pathname, '/app/settings');
    assert.equal(signInInsteadApp.router.state.location.hash, '#host-preferences-account-section');
    signInInsteadApp.unmount();
  }
  console.log('PASS 5/8: Direct/malicious/reload fallback & 2B sign-in-on-computer navigation');

  // ---------------------------------------------------------------------------
  // 6. Android primary back key integration (overlay-close priority first, then 2A/2B Back)
  // ---------------------------------------------------------------------------
  {
    fetchLog = [];
    currentResponder = makeDefaultResponder();
    const app = renderApp(['/app/setup?step=phone&return_path=%2Fapp%2Fsettings']);
    await flush(20);
    const backBtn = document.getElementById('setup-phone-back-btn') as HTMLButtonElement;
    setVisibleRect(backBtn);
    const stepNoOverlay = decideOysterunBackKeyStep(document);
    assert.equal(stepNoOverlay.kind, 'back_action');
    assert.equal(stepNoOverlay.control, backBtn);

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.textContent = 'Overlay';
    setVisibleRect(dialog);
    document.body.appendChild(dialog);
    const stepWithOverlay = decideOysterunBackKeyStep(document);
    assert.equal(stepWithOverlay.kind, 'close_overlay', 'Overlay must close BEFORE Setup primary Back');
    assert.equal(stepWithOverlay.overlay, dialog);
    dialog.remove();

    act(() => {
      (document.getElementById('setup-phone-next-btn') as HTMLButtonElement).click();
    });
    await flush(24);
    const pairBack = document.getElementById('setup-pair-back-btn') as HTMLButtonElement;
    setVisibleRect(pairBack);
    const step2bBack = decideOysterunBackKeyStep(document);
    assert.equal(step2bBack.kind, 'back_action');
    assert.equal(step2bBack.control, pairBack);
    app.unmount();
  }
  console.log('PASS 6/8: Android primary back action & overlay priority on Step 2A and 2B');

  // ---------------------------------------------------------------------------
  // 7. Unbound Remote Access switch: click/dedupe/dismiss/Enter/Space, checked===false,
  //    zero writes, draft preservation, clean no-fake-draft, and bound clear + normal toggle
  // ---------------------------------------------------------------------------
  {
    resolveOysterunShellNotice(UNBOUND_DEDUPE_KEY);
    fetchLog = [];
    currentResponder = makeDefaultResponder();
    const app = renderApp(['/app/settings']);
    await flush(24);

    const toggle = document.getElementById('host-remote-access-toggle') as HTMLInputElement;
    const nameInput = document.getElementById('host-display-name') as HTMLInputElement;
    const saveBtn = document.querySelector('button.oysterun-save') as HTMLButtonElement | null;
    assert.ok(toggle, 'Expected #host-remote-access-toggle');
    assert.equal(toggle.disabled, false, 'Confirmed unbound interactive toggle must receive events');
    assert.equal(toggle.getAttribute('aria-disabled'), 'true');
    assert.equal(toggle.dataset.oysterunUnboundBlocked, 'true');
    assert.equal(toggle.checked, false);
    assert.equal(toggle.getAttribute('aria-checked'), 'false');

    // Clean state: clicking unbound toggle must NOT mark form dirty / create fake draft
    const requestsBefore = fetchLog.length;
    act(() => {
      toggle.click();
    });
    await flush(12);
    assert.equal(toggle.checked, false, 'DOM checked MUST remain false after click');
    assert.equal(toggle.getAttribute('aria-checked'), 'false');
    if (saveBtn) {
      assert.equal(saveBtn.disabled, true, 'Clean Host Preferences must not create a fake draft');
    }
    const notices1 = Array.from(document.querySelectorAll('.shell-notice'));
    assert.equal(notices1.length, 1, 'Expected exactly 1 P449 error notice');
    assert.ok(notices1[0].classList.contains('shell-notice-error'), 'Notice must be P449 error style');
    assert.ok(notices1[0].textContent?.includes(EXPECTED_UNBOUND_NOTICE));
    assert.equal(
      notices1[0].getAttribute('data-oysterun-shell-notice-dedupe-key'),
      UNBOUND_DEDUPE_KEY
    );
    assert.equal(
      notices1[0].getAttribute('data-oysterun-shell-notice-duration-ms'),
      'persistent'
    );

    // Repeat click while notice is open -> deduped (still 1 notice), checked stays false
    act(() => {
      toggle.click();
    });
    await flush(12);
    assert.equal(document.querySelectorAll('.shell-notice').length, 1, 'Open notice must dedupe');
    assert.equal(toggle.checked, false);

    // Dismiss with × -> notice closes
    const closeBtn = notices1[0].querySelector('button') as HTMLButtonElement;
    assert.ok(closeBtn, 'Expected P449 notice dismiss button');
    act(() => {
      closeBtn.click();
    });
    await flush(12);
    assert.equal(document.querySelectorAll('.shell-notice').length, 0);

    // Edit Host Display Name (unsaved draft) -> trigger via Enter keydown -> notice re-triggers, draft preserved
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(nameInput, 'Draft Host Name P884');
      nameInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await flush(12);
    assert.equal(nameInput.value, 'Draft Host Name P884');

    act(() => {
      toggle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await flush(12);
    assert.equal(document.querySelectorAll('.shell-notice').length, 1, 'Enter must re-trigger notice');
    assert.equal(toggle.checked, false);
    assert.equal(nameInput.value, 'Draft Host Name P884', 'Unsaved draft must be preserved');

    // Dismiss and re-trigger via click/Space path
    act(() => {
      (document.querySelector('.shell-notice button') as HTMLButtonElement).click();
    });
    await flush(8);
    act(() => {
      toggle.click();
    });
    await flush(12);
    assert.equal(document.querySelectorAll('.shell-notice').length, 1);
    assert.equal(toggle.checked, false);

    const writeRequests = fetchLog
      .slice(requestsBefore)
      .filter((r) => r.method !== 'GET' || r.pathname.includes('/setup/phone-pair/'));
    assert.equal(
      writeRequests.length,
      0,
      `Unbound toggle interactions must emit ZERO writes/pairing calls, saw: ${JSON.stringify(writeRequests)}`
    );
    assert.equal(app.router.state.location.pathname, '/app/settings', 'Must not navigate away');
    app.unmount();

    // When bound, notice clears automatically and toggle sends POST /dev/preferences/remote-access
    fetchLog = [];
    currentResponder = makeDefaultResponder({
      preferences: defaultPreferencesPayload({
        account: { bound: true, bound_email_display: 'owner@example.com', provider: 'apple' },
        managed_tunnel_enabled: false,
        remote_runtime_enabled: false,
      }),
    });
    const boundApp = renderApp(['/app/settings']);
    await flush(24);
    assert.equal(
      document.querySelectorAll(`[data-oysterun-shell-notice-dedupe-key="${UNBOUND_DEDUPE_KEY}"]`).length,
      0,
      'Bound Host must clear unbound account-required notice'
    );
    const boundToggle = document.getElementById('host-remote-access-toggle') as HTMLInputElement;
    assert.equal(boundToggle.disabled, false);
    assert.equal(boundToggle.getAttribute('aria-disabled'), null);
    assert.equal(boundToggle.dataset.oysterunUnboundBlocked, undefined);
    act(() => {
      boundToggle.click();
    });
    await flush(24);
    const remoteCalls = fetchLog.filter(
      (r) => r.method === 'POST' && r.pathname === '/dev/preferences/remote-access'
    );
    assert.equal(remoteCalls.length, 1, 'Bound toggle must send POST /dev/preferences/remote-access');
    assert.deepEqual(remoteCalls[0].body, { enabled: true });
    boundApp.unmount();
  }
  console.log('PASS 7/8: Unbound Remote Access notice/dedupe/dismiss/Enter/draft & bound toggle');

  // ---------------------------------------------------------------------------
  // 8. Negative controls (loading, load-failed, unknown binding state) & CSS contract
  // ---------------------------------------------------------------------------
  {
    // 8a. Loading state -> native disabled, zero false unbound notice
    resolveOysterunShellNotice(UNBOUND_DEDUPE_KEY);
    let resolveLoad: ((res: Response) => void) | null = null;
    currentResponder = makeDefaultResponder({
      preferencesPromise: () =>
        new Promise<Response>((resolve) => {
          resolveLoad = resolve;
        }),
    });
    const loadingApp = renderApp(['/app/settings']);
    await flush(8);
    const loadingToggle = document.getElementById('host-remote-access-toggle') as HTMLInputElement;
    assert.equal(loadingToggle.disabled, true, 'Loading toggle must stay native disabled');
    assert.equal(loadingToggle.getAttribute('aria-disabled'), null);
    act(() => {
      loadingToggle.click();
      loadingToggle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush(8);
    assert.equal(
      document.querySelectorAll(`[data-oysterun-shell-notice-dedupe-key="${UNBOUND_DEDUPE_KEY}"]`).length,
      0,
      'Loading state must NEVER fire unbound error notice'
    );
    if (resolveLoad) resolveLoad(jsonResponse(defaultPreferencesPayload()));
    await flush(12);
    loadingApp.unmount();

    // 8b. Load-failed state -> native disabled, zero false unbound notice
    resolveOysterunShellNotice(UNBOUND_DEDUPE_KEY);
    currentResponder = makeDefaultResponder({ preferencesStatus: 500 });
    const failedApp = renderApp(['/app/settings']);
    await flush(24);
    const failedToggle = document.getElementById('host-remote-access-toggle') as HTMLInputElement;
    assert.equal(failedToggle.disabled, true, 'Load-failed toggle must stay native disabled');
    assert.equal(failedToggle.getAttribute('aria-disabled'), null);
    act(() => {
      failedToggle.click();
      failedToggle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush(8);
    assert.equal(
      document.querySelectorAll(`[data-oysterun-shell-notice-dedupe-key="${UNBOUND_DEDUPE_KEY}"]`).length,
      0,
      'Load-failed state must NEVER fire unbound error notice'
    );
    failedApp.unmount();

    // 8c. Unknown binding state (account === null) -> native disabled, zero false unbound notice
    resolveOysterunShellNotice(UNBOUND_DEDUPE_KEY);
    currentResponder = makeDefaultResponder({
      preferences: defaultPreferencesPayload({ account: null }),
    });
    const unknownApp = renderApp(['/app/settings']);
    await flush(24);
    const unknownToggle = document.getElementById('host-remote-access-toggle') as HTMLInputElement;
    assert.equal(unknownToggle.disabled, true, 'Unknown binding state must stay native disabled');
    assert.equal(unknownToggle.getAttribute('aria-disabled'), null);
    act(() => {
      unknownToggle.click();
      unknownToggle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush(8);
    assert.equal(
      document.querySelectorAll(`[data-oysterun-shell-notice-dedupe-key="${UNBOUND_DEDUPE_KEY}"]`).length,
      0,
      'Unknown binding state must NEVER fire unbound error notice'
    );
    unknownApp.unmount();

    // 8d. CSS disabled appearance parity for aria-disabled="true"
    const here = path.dirname(fileURLToPath(import.meta.url));
    const css = fs.readFileSync(path.resolve(here, '../src/oysterun/OysterunControls.css'), 'utf8');
    assert.match(
      css,
      /input\.oysterun-switch:disabled,\s*input\.oysterun-switch\[aria-disabled="true"\]\s*\{opacity:\.68;\}/
    );
    // Verify tab session ID helper creates stable ID
    const tabId1 = getSetupTabSessionId(dom.window as unknown as Window);
    const tabId2 = getSetupTabSessionId(dom.window as unknown as Window);
    assert.ok(tabId1 && tabId1 === tabId2);
  }
  console.log('PASS 8/8: Loading / load-failed / unknown-binding negative controls & CSS contract');
  console.log('ALL P884 REGRESSION CHECKS PASSED (8/8)');
} finally {
  for (const id of activeTimeouts) clearTimeout(id);
  activeTimeouts.clear();
  for (const id of activeIntervals) clearInterval(id);
  activeIntervals.clear();
  globals.fetch = origFetch;
  dom.window.close();
}
process.exit(0);
