#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM(
  `<!doctype html><html><head><script id="host-default-session-defaults-json" type="application/json">${JSON.stringify({
    claude: { model: 'claude-sonnet', reasoning_effort: 'medium', permission_mode: 'default' },
    codex: { model: 'gpt-5', reasoning_effort: 'medium', approval_policy: 'on-request' },
    xai: { model: 'grok-4', reasoning_effort: 'medium', approval_policy: 'always-approve' },
    agy: { model: 'gemini-3', reasoning_effort: 'medium' },
    opencode: { model: 'opencode-default', reasoning_effort: 'medium' },
  })}</script></head><body><div id="root"></div></body></html>`,
  {
    url: 'http://localhost:8802/app/settings',
    pretendToBeVisual: true,
  }
);
Object.assign(dom.window, { setTimeout, clearTimeout });
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;
globals.KeyboardEvent = dom.window.KeyboardEvent;
globals.MouseEvent = dom.window.MouseEvent;
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globals.ResizeObserver = MockResizeObserver;
(dom.window as unknown as Record<string, unknown>).ResizeObserver = MockResizeObserver;
globals.MutationObserver = dom.window.MutationObserver;
globals.getComputedStyle = dom.window.getComputedStyle;
globals.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0);
globals.cancelAnimationFrame = (id: number) => clearTimeout(id);
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});
if (!dom.window.matchMedia) {
  dom.window.matchMedia = () =>
    ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

type FetchRecord = { method: string; pathname: string; search: string; body: Record<string, unknown> | null };
type FetchResponder = (req: FetchRecord) => Promise<Response> | Response;

let fetchLog: FetchRecord[] = [];
let currentResponder: FetchResponder = () =>
  new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });

const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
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
  const rec: FetchRecord = { method, pathname: parsed.pathname, search: parsed.search, body };
  fetchLog.push(rec);
  return await currentResponder(rec);
};
const origFetch = globalThis.fetch;
globals.fetch = mockFetch;
dom.window.fetch = mockFetch;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { MemoryRouter, Route, Routes, RouterProvider, createMemoryRouter } = await import('react-router-dom');

const { HostPreferencesSurface } = await import(
  '../src/oysterun/surfaces/settings/HostPreferencesSurface'
);
const { OysterunSetupSurface } = await import(
  '../src/oysterun/surfaces/setup/OysterunSetupSurface'
);
const { WebsiteSurface } = await import(
  '../src/oysterun/surfaces/standalone/WebsiteSurface'
);
const { useOysterunConfirmation } = await import(
  '../src/oysterun/useOysterunConfirmation'
);
const { subscribeOysterunShellNotice } = await import(
  '../src/oysterun/OysterunShellNotice'
);

const jsonResponse = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const flush = async (n = 14) => {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
}

function basePreferences(overrides: Record<string, unknown> = {}) {
  return {
    platform: 'darwin',
    display_name: 'P852 UI Host',
    local_url: 'http://localhost:8802',
    managed_endpoint: null,
    host_address: 'http://localhost:8802',
    managed_tunnel_enabled: false,
    remote_runtime_enabled: false,
    remote_state: 'local_only',
    managed_tunnel_status: 'disabled',
    account: { bound: false, cloud_registered: false },
    default_browse_path: '/tmp/projects',
    config_path: '/tmp/config.json',
    host_restart_supported: false,
    self_hosted_dashboard_url: null,
    website_sharing_available: false,
    session_defaults: {
      default_provider: 'claude',
      interface_type: 'chat',
      notifications: { enabled: true },
      claude: { model: 'claude-sonnet', permission_mode: 'default' },
      codex: { model: 'gpt-5', approval_policy: 'on-request' },
      xai: { model: 'grok-4', approval_policy: 'on-request' },
      agy: { model: 'gemini-3' },
      opencode: { model: 'opencode-default' },
    },
    self_hosted: {
      self_hosted_enabled: false,
      self_hosted_configured: false,
      self_hosted_url: null,
      self_hosted_sites_url: null,
      self_hosted_agent_url_preference: 'self_hosted',
      self_hosted_qr_target_preference: 'self_hosted',
      local_port: 8802,
      site_port: 8803,
      verified: false,
      last_verification: null,
      phone_notifications: {
        ios_registered: false,
        android_registered: false,
        ios_count: 0,
        android_count: 0,
        cloud_available: false,
      },
    },
    ...overrides,
  };
}

// ── U1 & U2: Default-collapsed disclosure, account-free Save (not blocked by Test),
//             origin-separation validation, verified line cleared on edit, P449 notices ──
{
  const notices: Array<{ text: string; error?: boolean }> = [];
  const unsub = subscribeOysterunShellNotice((n) => {
    if (n) notices.push({ text: String(n.message ?? ''), error: n.error });
  });

  let prefsState = basePreferences();
  fetchLog = [];
  currentResponder = (req) => {
    if (req.pathname === '/dev/preferences') return jsonResponse(prefsState);
    if (req.pathname === '/providers') return jsonResponse({ providers: [] });
    if (req.pathname === '/sessions/provider-updates') return jsonResponse({ report: null });
    if (req.pathname === '/auth/devices') return jsonResponse({ devices: [] });
    if (req.pathname === '/dev/skills') return jsonResponse({ skills: [] });
    if (req.pathname === '/dev/self-hosted' && req.method === 'PUT') {
      prefsState = basePreferences({
        self_hosted_dashboard_url: req.body?.self_hosted_enabled ? req.body?.self_hosted_url : null,
        website_sharing_available: Boolean(req.body?.self_hosted_enabled && req.body?.self_hosted_sites_url),
        self_hosted: {
          ...prefsState.self_hosted,
          self_hosted_enabled: Boolean(req.body?.self_hosted_enabled),
          self_hosted_configured: Boolean(req.body?.self_hosted_url),
          self_hosted_url: req.body?.self_hosted_url || null,
          self_hosted_sites_url: req.body?.self_hosted_sites_url || null,
        },
      });
      return jsonResponse({ status: 'saved', ...prefsState.self_hosted, preferences: prefsState });
    }
    if (req.pathname === '/dev/self-hosted/test' && req.method === 'POST') {
      return jsonResponse({
        ok: true,
        summary: `Verified ${req.body?.self_hosted_url} and ${req.body?.self_hosted_sites_url}`,
      });
    }
    return jsonResponse({});
  };

  const container = document.createElement('div');
  document.body.innerHTML = '';
  document.body.appendChild(container);
  const root = createRoot(container);
  const router = createMemoryRouter(
    [
      { path: '/app/settings', element: React.createElement(HostPreferencesSurface) },
      { path: '/app/setup', element: React.createElement('div', null, 'Setup') },
      { path: '/app/sessions', element: React.createElement('div', null, 'Sessions') },
    ],
    { initialEntries: ['/app/settings'] }
  );
  try {
    await act(async () => {
      root.render(React.createElement(RouterProvider, { router }));
    });
    await flush();

    // Default collapsed when unconfigured!
    const disclosure = document.getElementById('host-self-hosted-section');
    assert.ok(disclosure, 'U1: self-hosted disclosure must exist');
    assert.equal(disclosure.getAttribute('data-oysterun-self-hosted-expanded'), 'false');
    assert.equal(document.getElementById('host-self-hosted-panel'), null);

    // Expand disclosure.
    const toggleBtn = document.getElementById('host-self-hosted-disclosure-btn') as HTMLButtonElement;
    await act(async () => { toggleBtn.click(); });
    await flush();
    assert.equal(disclosure.getAttribute('data-oysterun-self-hosted-expanded'), 'true');
    assert.ok(document.getElementById('host-self-hosted-panel'));
    assert.equal(
      document.getElementById('host-self-hosted-dual-mode-prefs'),
      null,
      'U1: Dual-mode dropdowns must NOT render when Managed Tunnel is off'
    );
    assert.equal(document.getElementById('host-self-hosted-ios-pill')?.textContent, 'iPhone: Not registered');
    assert.equal(document.getElementById('host-self-hosted-android-pill')?.textContent, 'Android: Not registered');

    // Origin separation check: same origin disables Save and displays warning.
    const urlInput = document.getElementById('host-self-hosted-url-input') as HTMLInputElement;
    const sitesInput = document.getElementById('host-self-hosted-sites-url-input') as HTMLInputElement;
    const saveBtn = document.getElementById('host-self-hosted-save-btn') as HTMLButtonElement;

    await act(async () => {
      setNativeInputValue(urlInput, 'https://oysterun.example.com');
      setNativeInputValue(sitesInput, 'https://oysterun.example.com');
    });
    await flush();
    assert.equal(saveBtn.disabled, true, 'U2: Save must be disabled when Websites URL equals Dashboard URL');
    assert.match(
      document.getElementById('host-self-hosted-validation-error')?.textContent || '',
      /different origin/i
    );

    // Distinct valid origins -> Save enabled IMMEDIATELY (never gated on Test Connection!).
    await act(async () => {
      setNativeInputValue(sitesInput, 'https://sites.example.com');
    });
    await flush();
    assert.equal(saveBtn.disabled, false, 'U2: Save must be enabled immediately for valid origins');

    await act(async () => { saveBtn.click(); });
    await flush();
    assert.equal(fetchLog.filter((r) => r.pathname === '/dev/self-hosted' && r.method === 'PUT').length, 1);
    assert.ok(
      notices.some((n) =>
        !n.error &&
        n.text.includes('Your domains for Oysterun (https://oysterun.example.com) and Websites (https://sites.example.com) are available now. Managed Tunnel remains unchanged (disabled).')
      ),
      `U2: expected simplified P449 save notice, got ${JSON.stringify(notices)}`
    );

    // Run Test Connection -> green verified line appears; editing URL clears it immediately!
    const testBtn = document.getElementById('host-self-hosted-test-btn') as HTMLButtonElement;
    await act(async () => { testBtn.click(); });
    await flush();
    assert.match(
      document.getElementById('host-self-hosted-test-status')?.textContent || '',
      /✓ Verified https:\/\/oysterun\.example\.com/
    );
    await act(async () => {
      setNativeInputValue(urlInput, 'https://oysterun2.example.com');
    });
    await flush();
    assert.equal(
      document.getElementById('host-self-hosted-test-status'),
      null,
      'U2: Editing URL must immediately clear green verified status'
    );
  } finally {
    unsub();
    await act(async () => { root.unmount(); });
    container.remove();
  }
}

// ── U3 & U4: Dual-mode dropdowns, Unbind self-hosted copy, Pair over HTTP? Portal focus trap ──
{
  const httpPrefs = basePreferences({
    managed_tunnel_enabled: true,
    remote_runtime_enabled: true,
    remote_state: 'remote_ready',
    managed_tunnel_status: 'ready',
    managed_endpoint: 'https://h-dual.tunnel.oysterun.com',
    account: { bound: true, bound_provider: 'apple', bound_email_display: 'owner@example.com' },
    self_hosted_dashboard_url: 'http://203.0.113.10:8802',
    self_hosted: {
      self_hosted_enabled: true,
      self_hosted_configured: true,
      self_hosted_url: 'http://203.0.113.10:8802',
      self_hosted_sites_url: null,
      self_hosted_agent_url_preference: 'self_hosted',
      self_hosted_qr_target_preference: 'self_hosted',
      local_port: 8802,
      site_port: 8803,
      verified: false,
      last_verification: null,
      phone_notifications: { ios_registered: true, android_registered: false, ios_count: 1, android_count: 0 },
    },
  });

  fetchLog = [];
  currentResponder = (req) => {
    if (req.pathname === '/dev/preferences') return jsonResponse(httpPrefs);
    if (req.pathname === '/providers') return jsonResponse({ providers: [] });
    if (req.pathname === '/sessions/provider-updates') return jsonResponse({ report: null });
    if (req.pathname === '/auth/devices') return jsonResponse({ devices: [] });
    if (req.pathname === '/dev/skills') return jsonResponse({ skills: [] });
    if (req.pathname === '/dev/preferences/account') return jsonResponse({ account: httpPrefs.account });
    if (req.pathname === '/devices/push/targets') {
      return jsonResponse({
        contract_version: 'v2',
        status: 'ready',
        cloud_configured: true,
        cloud_reachable: true,
        registration_epoch: 'ep_p852_ui',
        policy_revision: 1,
        rollout_mode: 'switched_to_v2',
        targets: [
          {
            installation_id: 'inst-p852-ios-1',
            platform: 'ios',
            display_label: 'iPhone · P852',
            short_code: 'P852',
            enabled: true,
            target_policy_version: 1,
            registered: true,
            permission_state: 'authorized',
            active_grant_sources: ['self_hosted_paired_qr'],
            updated_at: '2027-01-01T00:00:00Z',
          },
        ],
      });
    }
    if (req.pathname === '/auth/pairing-qr' && req.method === 'POST') {
      return jsonResponse(
        {
          host_url: 'http://203.0.113.10:8802',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          qr_svg_data_uri: 'data:image/svg+xml;base64,UVI=',
          qr_payload: { type: 'oysterun_device_pair', version: 2 },
        },
        201
      );
    }
    return jsonResponse({});
  };

  const container = document.createElement('div');
  document.body.innerHTML = '';
  document.body.appendChild(container);
  const root = createRoot(container);
  const router = createMemoryRouter(
    [
      { path: '/app/settings', element: React.createElement(HostPreferencesSurface) },
      { path: '/app/setup', element: React.createElement('div', null, 'Setup') },
      { path: '/app/sessions', element: React.createElement('div', null, 'Sessions') },
    ],
    { initialEntries: ['/app/settings'] }
  );
  try {
    await act(async () => {
      root.render(React.createElement(RouterProvider, { router }));
    });
    await flush();

    // P901: Self-Hosted stays collapsed by default; expand to inspect dual-mode dropdown & pills.
    await act(async () => {
      (document.getElementById('host-self-hosted-disclosure-btn') as HTMLButtonElement).click();
    });
    await flush();
    assert.ok(document.getElementById('host-self-hosted-dual-mode-prefs'), 'U3: Dual-mode dropdowns must render');
    assert.equal(document.getElementById('host-self-hosted-ios-pill')?.textContent, '✓ iPhone: Registered');

    // Unbind overlay copy notes Self-Hosted continues unaffected.
    const unbindBtn = document.getElementById('host-account-unbind-btn') as HTMLButtonElement;
    await act(async () => { unbindBtn.click(); });
    await flush();
    const unbindOverlay = document.querySelector('[data-testid="host-account-unbind-overlay"]');
    assert.match(unbindOverlay?.textContent || '', /Self-hosted access stays on/i);
    (document.getElementById('host-account-unbind-cancel-btn') as HTMLButtonElement).click();
    await flush();

    // Click Generate Pairing QR when target is http://203.0.113.10:8802 -> Pair over HTTP? overlay!
    const qrBtn = document.getElementById('host-login-qr-btn') as HTMLButtonElement;
    await act(async () => { qrBtn.click(); });
    await flush();
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length, 0, 'U4: Must not issue QR before confirmation');

    const overlay = document.querySelector('[data-testid="oysterun-http-pairing-qr-confirm-overlay"]') as HTMLElement;
    assert.ok(overlay, 'U4: Pair over HTTP? overlay must open');
    assert.match(overlay.textContent || '', /Pair over HTTP\?/);
    assert.match(overlay.textContent || '', /http:\/\/203\.0\.113\.10:8802/);

    const cancelBtn = document.querySelector('[data-testid="oysterun-http-pairing-qr-cancel"]') as HTMLButtonElement;
    const continueBtn = document.querySelector('[data-testid="oysterun-http-pairing-qr-continue"]') as HTMLButtonElement;
    assert.equal(cancelBtn.textContent, 'Cancel');
    assert.equal(continueBtn.textContent, 'Continue anyway');

    // Focus trap inside Portal: Tab moves Cancel -> Continue anyway, Shift+Tab loops back -> Cancel!
    cancelBtn.focus();
    assert.equal(document.activeElement, cancelBtn);
    await act(async () => {
      overlay.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    assert.equal(document.activeElement, continueBtn, 'U4: Tab must cycle inside Portal to Continue anyway');
    await act(async () => {
      overlay.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    });
    assert.equal(document.activeElement, cancelBtn, 'U4: Shift+Tab must loop back to Cancel');

    // Clicking Continue anyway issues POST /auth/pairing-qr.
    await act(async () => { continueBtn.click(); });
    await flush();
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length, 1);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
}

// ── U4b: C14 useOysterunConfirmation Portal focus trap + React.ReactNode description ──
{
  let resolvedValue: boolean | null = null;
  function ConfirmHarness() {
    const { ask, dialog } = useOysterunConfirmation();
    return React.createElement(
      'div',
      null,
      React.createElement(
        'button',
        {
          id: 'open-c14-confirm',
          type: 'button',
          onClick: () => {
            void ask({
              title: 'Pair over HTTP?',
              description: React.createElement('p', null, 'Target ', React.createElement('strong', null, 'http://203.0.113.10:8802')),
              cancel: 'Cancel',
              action: 'Continue anyway',
              danger: true,
            }).then((ok) => { resolvedValue = ok; });
          },
        },
        'Open'
      ),
      dialog
    );
  }
  const container = document.createElement('div');
  document.body.innerHTML = '';
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(React.createElement(ConfirmHarness)); });
    await flush();
    await act(async () => { (document.getElementById('open-c14-confirm') as HTMLButtonElement).click(); });
    await flush();
    const dialogEl = document.querySelector('section.oysterun-overlay') as HTMLElement;
    assert.ok(dialogEl);
    assert.ok(dialogEl.querySelector('strong')?.textContent === 'http://203.0.113.10:8802', 'C14: ReactNode description renders');
    const btns = Array.from(dialogEl.querySelectorAll('button'));
    assert.equal(btns.length, 2);
    btns[0].focus();
    await act(async () => {
      dialogEl.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    assert.equal(document.activeElement, btns[1], 'C14: Portal Tab trap works on useOysterunConfirmation');
    await act(async () => {
      dialogEl.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flush();
    assert.equal(resolvedValue, false);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
}

// ── U5: Setup ?step=phone&intent=direct_pair bypasses Cloud sync & prompts Pair over HTTP? ──
{
  fetchLog = [];
  currentResponder = (req) => {
    if (req.pathname === '/setup/status') {
      return jsonResponse({
        initialized: true,
        setup_required: false,
        local_only: false,
        remote_state: 'self_hosted',
        remote_ready: false,
        remote_url: 'http://203.0.113.10:8802',
        local_origin: 'http://localhost:8802',
        download_url: 'https://oysterun.com/download',
        download_qr_svg_data_uri: 'data:image/svg+xml;base64,REw=',
        init_token_valid: false,
      });
    }
    if (req.pathname === '/auth/pairing-qr' && req.method === 'POST') {
      return jsonResponse(
        {
          host_url: 'http://203.0.113.10:8802',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          qr_svg_data_uri: 'data:image/svg+xml;base64,UEFJUg==',
        },
        201
      );
    }
    return jsonResponse({ error: `unexpected ${req.pathname}` }, 500);
  };

  const container = document.createElement('div');
  document.body.innerHTML = '';
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/app/setup?step=phone&intent=direct_pair'] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: '/app/setup',
              element: React.createElement(OysterunSetupSurface),
            })
          )
        )
      );
    });
    await flush();
    await act(async () => { (document.getElementById('setup-phone-next-btn') as HTMLButtonElement).click(); });
    await flush();
    await act(async () => { (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click(); });
    await flush();
    assert.equal(fetchLog.filter((r) => r.pathname === '/dev/preferences/account').length, 0, 'U5: direct_pair must make 0 Cloud account sync calls');
    assert.ok(document.querySelector('[data-testid="setup-http-pairing-qr-confirm-overlay"]'), 'U5: direct_pair HTTP must show Pair over HTTP? overlay');
    await act(async () => {
      (document.querySelector('[data-testid="setup-http-pairing-qr-continue"]') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length, 1);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
}

// ── U6: WebsiteSurface channel-aware account-free unlock & dual-mode site_suspended copy ──
{
  const runtime = {
    requestCatalog: async () => ({
      websites: [
        {
          agent_id: 'demo-site',
          display_name: 'Demo Site',
          active: true,
          website: {
            available: true,
            availability: 'available',
            canonical_entry_path: '/sites/demo-site/',
            root: '/tmp/projects/demo-site',
            access: 'public',
          },
        },
      ],
    }),
    copyText: async () => {},
    createHandoff: async () => ({ launchUrl: 'https://sites.example.com/sites/demo-site/' }),
    isInternalBrowser: () => false,
    openPopup: () => null,
    origin: () => 'https://oysterun.example.com',
    requestPreferences: async () => ({
      account: { bound: false },
      website_sharing_available: true,
      managed_tunnel_quota: { site: { state: 'site_suspended' } },
      self_hosted: {
        self_hosted_enabled: true,
        self_hosted_url: 'https://oysterun.example.com',
        self_hosted_sites_url: 'https://sites.example.com',
      },
    }),
  };
  const container = document.createElement('div');
  document.body.innerHTML = '';
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/app/web'] },
          React.createElement(WebsiteSurface, { runtime })
        )
      );
    });
    await flush();
    assert.equal(
      document.querySelector('[data-oysterun-website-account-gate="website-surface"]'),
      null,
      'U6: Account-free self-hosted Websites must NOT show Bind to share gate'
    );
    assert.match(
      document.body.textContent || '',
      /Tunnel paused · Self-hosted active/,
      'U6: Dual-mode site_suspended must show Tunnel paused · Self-hosted active'
    );
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
}

// ── U7 (Finding #4): Saved Self-Hosted hydration across BOTH normal-first AND reconciled-first
//    response orders + preserving dirty user edits during background/reconciled refresh ──
{
  const notifRuntime = await import('../src/oysterun/OysterunNotificationRuntime');
  const savedPrefs = basePreferences({
    self_hosted_dashboard_url: 'https://dash.saved.invalid',
    website_sharing_available: true,
    self_hosted: {
      self_hosted_enabled: true,
      self_hosted_configured: true,
      self_hosted_url: 'https://dash.saved.invalid',
      self_hosted_sites_url: 'https://sites.saved.invalid',
      self_hosted_agent_url_preference: 'self_hosted',
      self_hosted_qr_target_preference: 'self_hosted',
      local_port: 8802,
      site_port: 8803,
      last_verified: {
        ok: true,
        summary: 'Dashboard HTTPS OK (42 ms) · Websites origin OK (38 ms)',
      },
      phone_notifications: {
        ios_registered: false,
        android_registered: false,
        ios_count: 0,
        android_count: 0,
        cloud_available: false,
      },
    },
  });

  for (const mode of ['normal_first', 'reconciled_first'] as const) {
    let prefCalls = 0;
    fetchLog = [];
    currentResponder = (req) => {
      if (req.pathname === '/dev/preferences') {
        prefCalls += 1;
        if (mode === 'reconciled_first' && prefCalls === 1) {
          // Simulate an interleaved Host preferences sync token while the first GET is in flight
          // so commitOysterunHostPreferencesSync returns false and load() enters reconcilePreferencesFromHost!
          const writeTok = notifRuntime.beginOysterunHostPreferencesSync('write');
          notifRuntime.commitOysterunHostPreferencesSync(writeTok, savedPrefs, { broadcast: false });
        }
        return jsonResponse(savedPrefs);
      }
      if (req.pathname === '/providers') return jsonResponse({ providers: [] });
      if (req.pathname === '/sessions/provider-updates') return jsonResponse({ report: null });
      if (req.pathname === '/auth/devices') return jsonResponse({ devices: [] });
      if (req.pathname === '/dev/skills') return jsonResponse({ skills: [] });
      return jsonResponse({});
    };

    const container = document.createElement('div');
    document.body.innerHTML = '';
    document.body.appendChild(container);
    const root = createRoot(container);
    const router = createMemoryRouter(
      [{ path: '/app/settings', element: React.createElement(HostPreferencesSurface) }],
      { initialEntries: ['/app/settings'] }
    );
    try {
      await act(async () => {
        root.render(React.createElement(RouterProvider, { router }));
      });
      await flush(24);
      if (mode === 'reconciled_first') {
        assert.ok(prefCalls >= 2, `reconciled_first must execute reconcilePreferencesFromHost (prefCalls=${prefCalls})`);
      }

      const disclosure = document.getElementById('host-self-hosted-section');
      assert.ok(disclosure, `U7 (${mode}): self-hosted disclosure must render`);
      assert.equal(
        disclosure.getAttribute('data-oysterun-self-hosted-expanded'),
        'false',
        `U7 (${mode}): saved self-hosted config stays collapsed by default (P901)`
      );
      await act(async () => {
        (document.getElementById('host-self-hosted-disclosure-btn') as HTMLButtonElement).click();
      });
      await flush();
      assert.equal(
        disclosure.getAttribute('data-oysterun-self-hosted-expanded'),
        'true',
        `U7 (${mode}): self-hosted disclosure expands on click`
      );
      const urlInput = document.getElementById('host-self-hosted-url-input') as HTMLInputElement;
      const sitesInput = document.getElementById('host-self-hosted-sites-url-input') as HTMLInputElement;
      const testBtn = document.getElementById('host-self-hosted-test-btn') as HTMLButtonElement;
      assert.equal(urlInput.value, 'https://dash.saved.invalid', `U7 (${mode}): Dashboard URL must hydrate`);
      assert.equal(sitesInput.value, 'https://sites.saved.invalid', `U7 (${mode}): Websites URL must hydrate`);
      assert.equal(testBtn.disabled, false, `U7 (${mode}): Test Connection must be enabled`);

      // User edits Dashboard URL -> subsequent refresh must preserve the user's unsaved edit!
      await act(async () => {
        setNativeInputValue(urlInput, 'https://edited.user.invalid');
      });
      await flush();
      assert.equal(urlInput.value, 'https://edited.user.invalid');
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.Event('focus'));
      });
      await flush(16);
      assert.equal(
        urlInput.value,
        'https://edited.user.invalid',
        `U7 (${mode}): refresh must preserve dirty user edit`
      );
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
    }
  }
}

globalThis.fetch = origFetch;
dom.window.close();
console.log('test-p852-self-hosted-ui: all 7 UI test groups passed (incl. reconciled-first hydration)');
process.exit(0);
