#!/usr/bin/env node
/**
 * P901 Host Preferences & Setup UI Verification Suite (Real React + JSDOM):
 * - U1: Hide Web Passkey UI (Owner 1059819 A), remove Revoked devices (Owner 1059580),
 *       compact Active devices with borderless Refresh icon, legacy browser grant details & revoke,
 *       empty state & anti-double-submit
 * - U2: Connection 4-section layout & TOC order, legacy hash aliases, macOS Folder Permissions
 *       default hidden + debug flag reveal (Owner 1059462), Host Settings, Update ⓘ target,
 *       Notification removes Blocked pill (no mock Push Devices), Oysterun Skills ⓘ + switch name (Owner 1059204),
 *       HostAccountSection loading/error/confirmed-unbound + Managed-origin disconnect warning
 * - U3: Self-Hosted App URL & collapsed default, Pairing QR red setup hint, dual-mode pending Relay
 *       no-fallback & hidden target selector, routine Pairing QR unchecked default & immediate cancel on uncheck (R6)
 * - U4: Setup Step 2B: no "Sign in on this computer instead", first-time default checked vs re-enable default unchecked (R5),
 *       immediate cancel on uncheck calling /setup/phone-pair/cancel + Cloud failure P449 error notice (R6)
 */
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
globals.KeyboardEvent = dom.window.KeyboardEvent;
globals.MouseEvent = dom.window.MouseEvent;
class MockObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globals.ResizeObserver = MockObserver;
globals.IntersectionObserver = MockObserver;
(dom.window as unknown as Record<string, unknown>).ResizeObserver = MockObserver;
(dom.window as unknown as Record<string, unknown>).IntersectionObserver = MockObserver;
globals.MutationObserver = dom.window.MutationObserver;
globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
globals.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0);
globals.cancelAnimationFrame = (id: number) => clearTimeout(id);
if (!dom.window.HTMLElement.prototype.scrollIntoView) {
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
}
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
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});

type FetchRecord = {
  method: string;
  pathname: string;
  search: string;
  body: Record<string, unknown> | null;
};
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
const { createMemoryRouter, MemoryRouter, Route, Routes, RouterProvider } = await import('react-router-dom');

const { HostPreferencesSurface, buildHostPreferencesTocItems } = await import(
  '../src/oysterun/surfaces/settings/HostPreferencesSurface'
);
const { AuthorizedDevicesSection } = await import(
  '../src/oysterun/surfaces/settings/AuthorizedDevicesSection'
);
const { HostAccountSection } = await import(
  '../src/oysterun/surfaces/settings/HostAccountSection'
);
const { OysterunSetupSurface } = await import(
  '../src/oysterun/surfaces/setup/OysterunSetupSurface'
);
const { subscribeOysterunShellNotice } = await import('../src/oysterun/OysterunShellNotice');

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

function basePreferences(overrides: Record<string, unknown> = {}) {
  return {
    platform: 'darwin',
    folder_access_settings_supported: true,
    debug_host_preferences_full_disk_access_block_enabled: false,
    display_name: 'P901 Host',
    local_url: 'http://localhost:8802',
    managed_endpoint: null,
    host_address: 'http://localhost:8802',
    managed_tunnel_enabled: false,
    remote_access_setup_completed_once: false,
    remote_runtime_enabled: false,
    remote_state: 'local_only',
    managed_tunnel_status: 'disabled',
    account: { bound: false, cloud_registered: false },
    default_browse_path: '/tmp/projects',
    config_path: '/tmp/config.json',
    host_restart_supported: true,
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
      phone_notifications: {
        ios_registered: false,
        android_registered: false,
        ios_count: 0,
        android_count: 0,
      },
    },
    ...overrides,
  };
}

try {
  // ── U1: AuthorizedDevicesSection (no Passkey UI, no Revoked devices, compact refresh, legacy details & revoke) ──
  {
    let devicesState = [
      {
        credential_id: 'dev-phone-1',
        type: 'native_hardware_key',
        label: 'Owner iPhone',
        created_at: '2026-12-30T01:00:47Z',
        last_used_at: '2026-12-31T02:05:22Z',
        status: 'active',
        active_session_count: 2,
        approved_browser_session_count: 1,
      },
      {
        credential_id: 'dev-phone-0',
        type: 'native_hardware_key',
        label: 'Spare Android',
        created_at: '2026-12-30T01:00:00Z',
        last_used_at: null,
        status: 'active',
        active_session_count: 3,
        approved_browser_session_count: 0,
      },
      {
        credential_id: 'dev-phone-2',
        type: 'native_hardware_key',
        label: 'Work iPad',
        created_at: '2026-12-30T01:00:00Z',
        last_used_at: '2026-12-31T04:15:59Z',
        status: 'active',
        active_session_count: 4,
        approved_browser_session_count: 2,
      },
      {
        credential_id: 'dev-legacy-passkey',
        type: 'webauthn_passkey',
        label: 'Mac Chrome Passkey',
        rp_id: 'h-abc123.tunnel.oysterun.com',
        created_at: '2026-12-20T01:00:11Z',
        last_used_at: '2026-12-29T05:00:33Z',
        status: 'active',
        active_session_count: 1,
      },
      {
        credential_id: 'dev-old-revoked',
        type: 'native_hardware_key',
        label: 'Old Revoked Phone',
        status: 'revoked',
        revoked_at: '2026-12-28T01:00:00Z',
      },
    ];
    fetchLog = [];
    currentResponder = (req) => {
      if (req.pathname === '/auth/devices') return jsonResponse({ devices: devicesState });
      if (req.pathname === '/auth/devices/dev-legacy-passkey/revoke' && req.method === 'POST') {
        devicesState = devicesState.map((d) =>
          d.credential_id === 'dev-legacy-passkey' ? { ...d, status: 'revoked' } : d
        );
        return jsonResponse({ status: 'revoked', revoked_session_count: 1 });
      }
      return jsonResponse({});
    };

    const container = document.createElement('div');
    document.body.innerHTML = '';
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(AuthorizedDevicesSection, { disabled: false }));
    });
    await flush();

    // Passkey UI & Revoked devices MUST be gone
    assert.equal(Boolean(document.getElementById('host-add-passkey-btn')), false, 'U1: + Add Passkey must be hidden');
    assert.equal(
      Boolean(document.querySelector('[data-testid="host-add-passkey-unavailable-hint"]')),
      false,
      'U1: Passkey unavailable hint must be hidden'
    );
    assert.equal(
      Boolean(document.querySelector('[data-testid="host-revoked-devices-details"]')),
      false,
      'U1: Revoked devices block must be removed'
    );
    assert.equal(
      document.body.textContent?.includes('Old Revoked Phone'),
      false,
      'U1: Revoked device must not appear in UI'
    );

    // Compact Refresh icon button exists with borderless transparent styling
    const refreshBtn = document.getElementById('host-devices-refresh-btn') as HTMLButtonElement;
    assert.ok(refreshBtn, 'U1: Refresh icon button must exist');
    assert.equal(refreshBtn.getAttribute('aria-label'), 'Refresh');
    assert.equal(refreshBtn.style.background, 'transparent');

    // Expand legacy browser grant row -> concise Browser prefix, Added/Last used without seconds, Domain (rp_id), no Device Key / Active sessions
    const legacyRow = document.querySelector('[data-testid="authorized-device-row-dev-legacy-passkey"]');
    assert.ok(legacyRow, 'U1: Legacy browser grant row must still be visible');
    const legacyToggle = legacyRow.querySelector('button[aria-expanded]') as HTMLButtonElement;
    await act(async () => {
      legacyToggle.click();
    });
    await flush();
    const legacyDetails = document.querySelector('[data-testid="authorized-device-details-dev-legacy-passkey"]');
    assert.ok(legacyDetails, 'U1: Legacy browser details must expand');
    const legacyText = legacyDetails.textContent || '';
    assert.match(legacyText, /^Browser · Added .+ · Last used .+ · Domain h-abc123\.tunnel\.oysterun\.com$/);
    assert.doesNotMatch(legacyText, /Device Key|Active sessions|Phone-approved browsers|Created /);
    assert.doesNotMatch(legacyText, /:\d{2}:\d{2}/, 'U1: Legacy timestamps must omit seconds');

    // Expand phone row (1 approved browser) -> P910 simplified metadata line
    const phoneRow = document.querySelector('[data-testid="authorized-device-row-dev-phone-1"]');
    assert.ok(phoneRow);
    await act(async () => {
      (phoneRow.querySelector('button[aria-expanded]') as HTMLButtonElement).click();
    });
    await flush();
    const phoneDetails = document.querySelector('[data-testid="authorized-device-details-dev-phone-1"]');
    const phoneText = phoneDetails?.textContent || '';
    assert.match(phoneText, /^Added .+ · Last used .+ · 1 approved browser$/);
    assert.doesNotMatch(phoneText, /Device Key|Active sessions|Phone-approved browsers|Created |Browser ·/);
    assert.doesNotMatch(phoneText, /:\d{2}:\d{2}/, 'U1: Phone timestamps must omit seconds');

    // Expand phone row (0 approved browsers, last_used_at = null) -> omits approved browsers & shows Last used Never
    const phone0Row = document.querySelector('[data-testid="authorized-device-row-dev-phone-0"]');
    assert.ok(phone0Row);
    await act(async () => {
      (phone0Row.querySelector('button[aria-expanded]') as HTMLButtonElement).click();
    });
    await flush();
    const phone0Text =
      document.querySelector('[data-testid="authorized-device-details-dev-phone-0"]')?.textContent || '';
    assert.match(phone0Text, /^Added .+ · Last used Never$/);
    assert.doesNotMatch(phone0Text, /approved browser|Device Key|Active sessions|Created /);

    // Expand phone row (2 approved browsers) -> pluralizes "2 approved browsers"
    const phone2Row = document.querySelector('[data-testid="authorized-device-row-dev-phone-2"]');
    assert.ok(phone2Row);
    await act(async () => {
      (phone2Row.querySelector('button[aria-expanded]') as HTMLButtonElement).click();
    });
    await flush();
    const phone2Text =
      document.querySelector('[data-testid="authorized-device-details-dev-phone-2"]')?.textContent || '';
    assert.match(phone2Text, /^Added .+ · Last used .+ · 2 approved browsers$/);
    assert.doesNotMatch(phone2Text, /Device Key|Active sessions|Phone-approved browsers|Created /);
    assert.doesNotMatch(phone2Text, /:\d{2}:\d{2}/, 'U1: Phone2 timestamps must omit seconds');

    // Revoke legacy browser grant individually without affecting active phone
    const revokeBtn = document.querySelector('[data-testid="revoke-device-btn-dev-legacy-passkey"]') as HTMLButtonElement;
    await act(async () => {
      revokeBtn.click();
    });
    await flush();
    const confirmBtn = document.querySelector('[data-testid="oysterun-revoke-device-confirm"]') as HTMLButtonElement;
    assert.ok(confirmBtn, 'U1: Revoke confirmation overlay must open');
    await act(async () => {
      confirmBtn.click();
    });
    await flush();
    assert.equal(Boolean(document.querySelector('[data-testid="authorized-device-row-dev-legacy-passkey"]')), false);
    assert.ok(document.querySelector('[data-testid="authorized-device-row-dev-phone-1"]'));
    assert.equal(Boolean(document.querySelector('[data-testid="host-revoked-devices-details"]')), false);

    await act(async () => {
      root.unmount();
    });
    console.log('PASS U1: AuthorizedDevicesSection');
  }

  // ── U2a: TOC order & macOS Folder Permissions default hidden (Owner 1059462) ──
  {
    const tocDefault = buildHostPreferencesTocItems({
      folderAccessVisible: false,
      debugOptionsVisible: false,
    });
    const hostMgmt = tocDefault.filter((i) => i.group === 'host-management').map((i) => i.label);
    assert.deepEqual(hostMgmt, [
      'Connection',
      'Authorized Devices',
      'Local Access',
      'Remote Access',
      'Pairing QR code',
      'Host Settings',
      'Update',
      'Notification',
    ]);
    const tocDebugFolder = buildHostPreferencesTocItems({
      folderAccessVisible: true,
      debugOptionsVisible: false,
    });
    const hostMgmtWithFolder = tocDebugFolder.filter((i) => i.group === 'host-management').map((i) => i.label);
    assert.deepEqual(hostMgmtWithFolder, [
      'Connection',
      'Authorized Devices',
      'Local Access',
      'Remote Access',
      'Pairing QR code',
      'macOS Folder Permissions',
      'Host Settings',
      'Update',
      'Notification',
    ]);
  }

  // ── U2b: HostAccountSection Managed-origin disconnect warning on unbind ──
  {
    dom.reconfigure({ url: 'https://h-myhost.tunnel.oysterun.com/app/settings' });
    const container = document.createElement('div');
    document.body.innerHTML = '';
    document.body.appendChild(container);
    const root = createRoot(container);
    currentResponder = () => jsonResponse({ account: { bound: true, bound_provider: 'google', bound_email_display: 'owner@example.com' } });
    await act(async () => {
      root.render(
        React.createElement(HostAccountSection, {
          account: {
            bound: true,
            bound_provider: 'google',
            bound_email_display: 'owner@example.com',
            claimed_at: '2026-12-30T00:00:00Z',
            cloud_registered: true,
          },
          managedEndpoint: 'https://h-myhost.tunnel.oysterun.com',
        })
      );
    });
    await flush();
    const unbindBtn = document.getElementById('host-account-unbind-btn') as HTMLButtonElement;
    assert.equal(unbindBtn.textContent, 'Unbind this Host');
    await act(async () => {
      unbindBtn.click();
    });
    await flush();
    const overlay = document.querySelector('[data-testid="host-account-unbind-overlay"]');
    assert.ok(overlay);
    const warn = document.querySelector('[data-testid="host-account-unbind-managed-disconnect-warning"]');
    assert.ok(warn, 'U2b: Managed-origin disconnect warning must render when unbinding via Managed URL');
    const buttons = Array.from(overlay.querySelectorAll('button'));
    assert.equal(buttons[0]?.id, 'host-account-unbind-cancel-btn', 'U2b: Cancel must be the first action');
    await act(async () => {
      root.unmount();
    });
    dom.reconfigure({ url: 'http://localhost:8802/app/settings' });
    console.log('PASS U2: TOC & HostAccountSection Managed-origin disconnect warning');
  }

  // ── U3: HostPreferencesSurface (red setup hint, dual-mode pending Relay no-fallback,
  //        routine QR default unchecked + immediate cancel on uncheck, Notification no Blocked pill,
  //        macOS Folder Permissions hidden by default, Skills ⓘ & missing hint) ──
  {
    const notices: Array<{ text: string; error?: boolean }> = [];
    const unsub = subscribeOysterunShellNotice((n) => {
      if (n) notices.push({ text: String(n.message ?? ''), error: n.error });
    });

    // Simulate secure-context blocked browser notifications to assert Blocked pill is removed
    const MockNotification = Object.assign(function Notification() {}, {
      permission: 'denied',
      requestPermission: async () => 'denied',
    });
    Object.defineProperty(dom.window, 'isSecureContext', { configurable: true, value: true });
    Object.defineProperty(dom.window, 'Notification', { configurable: true, value: MockNotification });
    globals.Notification = MockNotification;

    let prefs = basePreferences();
    let cancelShouldFail = false;
    fetchLog = [];
    currentResponder = (req) => {
      if (req.pathname === '/dev/preferences') return jsonResponse(prefs);
      if (req.pathname === '/dev/preferences/account') return jsonResponse({ account: prefs.account });
      if (req.pathname === '/providers') return jsonResponse({ providers: [] });
      if (req.pathname === '/sessions/provider-updates') return jsonResponse({ report: null });
      if (req.pathname === '/auth/devices') return jsonResponse({ devices: [] });
      if (req.pathname === '/devices/push/targets') {
        return jsonResponse({
          contract_version: 'v2',
          status: 'ready',
          cloud_configured: true,
          cloud_reachable: true,
          registration_epoch: 'ep_p901_test',
          policy_revision: 0,
          rollout_mode: 'switched_to_v2',
          targets: [],
        });
      }
      if (req.pathname === '/skills/status') {
        return jsonResponse({
          browse_root: '/tmp/projects',
          updatable: 0,
          checked_at: '2026-12-31T00:00:00Z',
          host_version: '1.6.0-beta.49',
          totals: { up_to_date: 0, outdated: 0, not_installed: 1, not_owned: 0, modified: 0, unreadable: 0 },
          job: null,
          reminder: { visible: false, version: '1.6.0-beta.49' },
          folders: [],
        });
      }
      if (req.pathname === '/auth/pairing-qr' && req.method === 'POST') {
        return jsonResponse(
          {
            status: 'pairing_qr_created',
            enrollment_id: 'enr-routine-1',
            allow_device_key: Boolean(req.body?.allow_device_key),
            host_url: 'https://desk.example.com',
            expires_at: '2026-12-31T01:00:00Z',
            qr_svg_data_uri: 'data:image/svg+xml;base64,UVI=',
          },
          201
        );
      }
      if (req.pathname === '/auth/pairing-qr/cancel' && req.method === 'POST') {
        if (cancelShouldFail) {
          return jsonResponse({ error: 'Host offline during cancel' }, 503);
        }
        return jsonResponse({ status: 'cancelled', enrollment_id: req.body?.enrollment_id, cancelled_enrollment: true });
      }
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
    await act(async () => {
      root.render(React.createElement(RouterProvider, { router }));
    });
    await flush();

    // Unbound local-only: Setup Remote Access shown, Pairing QR disabled with Owner's red hint
    assert.equal(document.getElementById('host-account-enable-remote-btn')?.textContent, 'Setup Remote Access');
    const qrBtn = document.getElementById('host-login-qr-btn') as HTMLButtonElement;
    assert.equal(qrBtn.disabled, true);
    assert.equal(
      document.getElementById('host-pairing-remote-hint')?.textContent?.trim(),
      'Set up remote access to generate a QR code.'
    );
    // macOS Folder Permissions hidden by default
    assert.ok(document.getElementById('host-folder-access-card')?.classList.contains('hidden'));
    // Notification Blocked pill removed; real P903 Push Devices renders from /devices/push/targets (empty -> No push devices, zero mock rows)
    assert.equal(
      document.getElementById('host-notification-state-pill')?.textContent ?? null,
      null,
      'U3: Blocked pill must be removed'
    );
    assert.equal(
      document.getElementById('host-push-devices-empty')?.textContent?.trim(),
      'No push devices',
      'U3: Real Push Devices renders empty state from /devices/push/targets'
    );
    // Skills missing-skills hint uses Install/Overwrite Oysterun Skills
    assert.match(
      document.getElementById('host-oysterun-skills-hint')?.textContent || '',
      /Install\/Overwrite Oysterun Skills/
    );
    // Self-Hosted collapsed by default even when configured; expand to check App URL label
    const shDisclosure = document.getElementById('host-self-hosted-disclosure-btn') as HTMLButtonElement;
    await act(async () => {
      shDisclosure.click();
    });
    await flush();
    assert.match(document.getElementById('host-self-hosted-panel')?.textContent || '', /App URL/);

    await act(async () => {
      root.unmount();
    });

    // U3b: Dual-mode with Relay pending & qr_target_preference=managed_tunnel -> target dropdown hidden, button disabled, NO silent fallback!
    prefs = basePreferences({
      account: { bound: true, bound_provider: 'google', bound_email_display: 'owner@example.com' },
      managed_tunnel_enabled: true,
      remote_runtime_enabled: true,
      remote_state: 'connecting',
      managed_tunnel_status: 'pending',
      managed_endpoint: 'https://h-pending.tunnel.oysterun.com',
      self_hosted: {
        self_hosted_enabled: true,
        self_hosted_configured: true,
        self_hosted_url: 'https://desk.example.com',
        self_hosted_sites_url: null,
        self_hosted_agent_url_preference: 'self_hosted',
        self_hosted_qr_target_preference: 'managed_tunnel',
        local_port: 8802,
        site_port: 8803,
      },
    });
    const rootPending = createRoot(container);
    const routerPending = createMemoryRouter(
      [{ path: '/app/settings', element: React.createElement(HostPreferencesSurface) }],
      { initialEntries: ['/app/settings'] }
    );
    await act(async () => {
      rootPending.render(React.createElement(RouterProvider, { router: routerPending }));
    });
    await flush();
    assert.equal(
      Boolean(document.getElementById('host-self-hosted-qr-target-pref')),
      false,
      'U3b: Pairing QR target dropdown must hide while Relay is pending'
    );
    assert.equal((document.getElementById('host-login-qr-btn') as HTMLButtonElement).disabled, true);
    assert.equal(
      document.getElementById('host-direct-access-status')?.textContent,
      'Waiting for Remote Access…'
    );
    // Also Self-Hosted stays collapsed by default even when configured
    assert.equal(
      document.getElementById('host-self-hosted-section')?.getAttribute('data-oysterun-self-hosted-expanded'),
      'false'
    );
    await act(async () => {
      rootPending.unmount();
    });

    // U3c: Routine Pairing QR default unchecked -> check -> generate -> uncheck immediately hides QR & calls /auth/pairing-qr/cancel
    prefs = basePreferences({
      self_hosted: {
        self_hosted_enabled: true,
        self_hosted_configured: true,
        self_hosted_url: 'https://desk.example.com',
        self_hosted_sites_url: null,
        self_hosted_agent_url_preference: 'self_hosted',
        self_hosted_qr_target_preference: 'self_hosted',
        local_port: 8802,
        site_port: 8803,
      },
    });
    fetchLog = [];
    const rootRoutine = createRoot(container);
    const routerRoutine = createMemoryRouter(
      [{ path: '/app/settings', element: React.createElement(HostPreferencesSurface) }],
      { initialEntries: ['/app/settings'] }
    );
    await act(async () => {
      rootRoutine.render(React.createElement(RouterProvider, { router: routerRoutine }));
    });
    await flush();
    const allowCb = document.getElementById('host-pairing-qr-allow-key') as HTMLInputElement;
    assert.equal(allowCb.checked, false, 'U3c: Routine Pairing QR checkbox MUST default unchecked');
    // Toggle before generating -> button stays Generate Pairing QR
    await act(async () => {
      allowCb.click();
    });
    await flush();
    assert.equal(allowCb.checked, true);
    assert.equal(document.getElementById('host-login-qr-btn')?.textContent, 'Generate Pairing QR');

    // Generate QR -> allow_device_key: true & result label "Allow future sign-ins with phone unlock"
    await act(async () => {
      (document.getElementById('host-login-qr-btn') as HTMLButtonElement).click();
    });
    await flush();
    const qrReq = fetchLog.find((r) => r.pathname === '/auth/pairing-qr');
    assert.equal(qrReq?.body?.allow_device_key, true);
    assert.equal(qrReq?.body?.expected_target_url, 'https://desk.example.com');
    assert.equal(qrReq?.body?.expected_target_kind, 'self_hosted');
    assert.equal(
      document.getElementById('host-login-qr-mode')?.textContent,
      'Allow future sign-ins with phone unlock'
    );
    assert.equal(document.getElementById('host-login-qr-panel')?.classList.contains('hidden'), false);

    // Uncheck after QR generated -> IMMEDIATELY hides QR & sends POST /auth/pairing-qr/cancel!
    // H01 regression: simulate offline cancel failure first -> enrollment_id MUST be retained and sent on reissue!
    cancelShouldFail = true;
    await act(async () => {
      allowCb.click();
    });
    await flush();
    assert.equal(allowCb.checked, false);
    assert.equal(document.getElementById('host-login-qr-panel')?.classList.contains('hidden'), true);
    assert.equal(document.getElementById('host-login-qr-btn')?.textContent, 'Generate New QR Code');
    const cancelReq = fetchLog.find((r) => r.pathname === '/auth/pairing-qr/cancel');
    assert.equal(cancelReq?.body?.enrollment_id, 'enr-routine-1');
    assert.ok(
      notices.some((n) => n.error && /Host offline during cancel/i.test(n.text)),
      'H01: Failed routine cancel must surface P449 error notice'
    );

    // Recover connection & click Generate New QR Code -> MUST pass retained enr-routine-1 in replace_enrollment_id(s)!
    cancelShouldFail = false;
    fetchLog = [];
    await act(async () => {
      (document.getElementById('host-login-qr-btn') as HTMLButtonElement).click();
    });
    await flush();
    const reissueReq = fetchLog.find((r) => r.pathname === '/auth/pairing-qr');
    assert.equal(reissueReq?.body?.allow_device_key, false);
    assert.equal(reissueReq?.body?.replace_enrollment_id, 'enr-routine-1', 'H01: retained ID must be forwarded on reissue');
    assert.deepEqual(reissueReq?.body?.replace_enrollment_ids, ['enr-routine-1'], 'H01: retained ID list must be forwarded');

    await act(async () => {
      rootRoutine.unmount();
    });
    unsub();
    console.log('PASS U3: HostPreferencesSurface Pairing QR (incl. H01 offline cancel retention), Self-Hosted, Notification, Folder, Skills');
  }

  // ── U4: Setup Step 2B (first-time checked vs re-enable unchecked, no Sign in on this computer instead,
  //        immediate cancel on uncheck calling /setup/phone-pair/cancel + Cloud failure P449 error) ──
  {
    const notices: Array<{ text: string; error?: boolean }> = [];
    const unsub = subscribeOysterunShellNotice((n) => {
      if (n) notices.push({ text: String(n.message ?? ''), error: n.error });
    });

    let completedOnce = false;
    let cancelStatus = 200;
    let startFailPartialCancel = false;
    let bindSeq = 0;
    fetchLog = [];
    currentResponder = (req) => {
      if (req.pathname === '/setup/status') {
        return jsonResponse({
          initialized: true,
          setup_required: false,
          local_only: true,
          remote_state: 'local_only',
          remote_ready: false,
          remote_access_setup_completed_once: completedOnce,
          local_origin: 'http://localhost:8802',
          remote_url: null,
          default_display_name: 'My Mac',
          init_token_valid: false,
        });
      }
      if (req.pathname === '/dev/preferences/account') {
        return jsonResponse({
          account: { bound: false },
          remote_eligible: false,
          remote_ineligible_reason: 'account_required_for_managed_tunnel',
          remote_state: 'local_only',
          remote_ready: false,
          remote_url: null,
        });
      }
      if (req.pathname === '/setup/phone-pair/start' && req.method === 'POST') {
        if (startFailPartialCancel) {
          return jsonResponse(
            {
              status: 'partial_cancel_failed',
              error: 'Cloud bind cancel failed during reissue (503)',
              cancelled_enrollment: true,
              cancelled_cloud_bind: false,
            },
            503
          );
        }
        bindSeq += 1;
        return jsonResponse({
          bind_code: `bind-setup-${bindSeq}`,
          enrollment_id: `enr-setup-${bindSeq}`,
          allow_device_key: Boolean(req.body?.allow_device_key),
          host_id: 'h-setup',
          host_display_name: 'My Mac',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          expires_in_seconds: 600,
          qr_svg_data_uri: 'data:image/svg+xml;base64,QklORA==',
        });
      }
      if (req.pathname === '/setup/phone-pair/cancel' && req.method === 'POST') {
        if (cancelStatus !== 200) {
          return jsonResponse(
            {
              status: 'partial_cancel_failed',
              error: 'Cloud bind cancel failed (503)',
              cancelled_enrollment: true,
              cancelled_cloud_bind: false,
            },
            cancelStatus
          );
        }
        return jsonResponse({
          status: 'cancelled',
          cancelled_enrollment: true,
          cancelled_cloud_bind: true,
        });
      }
      return jsonResponse({});
    };

    const container = document.createElement('div');
    document.body.innerHTML = '';
    document.body.appendChild(container);
    const rootFirst = createRoot(container);
    await act(async () => {
      rootFirst.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/app/setup?step=phone'] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/app/setup', element: React.createElement(OysterunSetupSurface) })
          )
        )
      );
    });
    await flush();

    // Enter Step 2B
    const nextBtn = document.getElementById('setup-phone-next-btn') as HTMLButtonElement;
    await act(async () => {
      nextBtn.click();
    });
    await flush();

    // First-time Remote Access Setup -> checkbox defaults CHECKED!
    const setupCb = document.getElementById('setup-allow-key') as HTMLInputElement;
    assert.equal(setupCb.checked, true, 'U4: First-time Remote Access Setup MUST default checked');
    assert.equal(
      document.getElementById('setup-pair-generate-btn')?.textContent,
      'Generate Pairing QR'
    );
    // Toggling before first generation keeps Generate Pairing QR
    await act(async () => { setupCb.click(); });
    await flush();
    assert.equal(setupCb.checked, false);
    assert.equal(document.getElementById('setup-pair-generate-btn')?.textContent, 'Generate Pairing QR');
    await act(async () => { setupCb.click(); });
    await flush();
    assert.equal(setupCb.checked, true);

    // Generate Binding QR -> shows Allow future sign-ins with phone unlock & NO Sign in on this computer instead!
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(document.getElementById('setup-pair-qr-mode')?.textContent, 'Allow future sign-ins with phone unlock');
    assert.equal(Boolean(document.getElementById('setup-open-account-remote-btn')), false);
    assert.equal(document.body.textContent?.includes('Sign in on this computer instead'), false);

    // Uncheck after Binding QR generated with Cloud 503 failure -> hides QR, calls /setup/phone-pair/cancel, surfaces P449 error!
    cancelStatus = 503;
    await act(async () => {
      setupCb.click();
    });
    await flush();
    assert.equal(Boolean(document.getElementById('setup-pair-qr-image')), false);
    assert.equal(document.getElementById('setup-pair-generate-btn')?.textContent, 'Generate New QR Code');
    const setupCancelReq = fetchLog.find((r) => r.pathname === '/setup/phone-pair/cancel');
    assert.equal(setupCancelReq?.body?.enrollment_id, 'enr-setup-1');
    assert.equal(setupCancelReq?.body?.bind_code, 'bind-setup-1');
    assert.ok(
      notices.some((n) => n.error && /Cloud bind cancel failed/i.test(n.text)),
      `U4: Cloud cancel failure must surface P449 error notice, got ${JSON.stringify(notices)}`
    );

    // H03 UI: Reissuing while Cloud cancel still fails MUST send retained bind-setup-1/enr-setup-1,
    // surface P449 error, and KEEP retained IDs for next retry!
    startFailPartialCancel = true;
    fetchLog = [];
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    const h03FailStart = fetchLog.find((r) => r.pathname === '/setup/phone-pair/start');
    assert.equal(h03FailStart?.body?.replace_bind_code, 'bind-setup-1', 'H03: retained bind_code sent on reissue');
    assert.equal(h03FailStart?.body?.replace_enrollment_id, 'enr-setup-1', 'H03: retained enrollment_id sent on reissue');

    // Cloud recovers -> retry sends the SAME retained IDs and succeeds with bind-setup-2!
    startFailPartialCancel = false;
    fetchLog = [];
    await act(async () => {
      (document.getElementById('setup-pair-retry-btn') as HTMLButtonElement).click();
    });
    await flush();
    const h03OkStart = fetchLog.find((r) => r.pathname === '/setup/phone-pair/start');
    assert.equal(h03OkStart?.body?.replace_bind_code, 'bind-setup-1', 'H03: retained bind_code preserved across failed retry');
    assert.equal(h03OkStart?.body?.replace_enrollment_id, 'enr-setup-1', 'H03: retained enrollment_id preserved across failed retry');
    assert.ok(document.getElementById('setup-pair-qr-image'), 'H03: new QR issued after Cloud recovery');

    // H02 UI: Click Back while bind-setup-2 is active -> immediately cancels bind-setup-2 on Host & Cloud;
    // even if Back cancel fails (503), re-entering Step 2B & generating MUST still pass bind-setup-2/enr-setup-2!
    cancelStatus = 503;
    fetchLog = [];
    await act(async () => {
      (document.getElementById('setup-pair-back-btn') as HTMLButtonElement).click();
    });
    await flush();
    const backCancelReq = fetchLog.find((r) => r.pathname === '/setup/phone-pair/cancel');
    assert.equal(backCancelReq?.body?.bind_code, 'bind-setup-2', 'H02: Back must cancel abandoned active bind_code');
    assert.equal(backCancelReq?.body?.enrollment_id, 'enr-setup-2', 'H02: Back must cancel abandoned enrollment_id');

    // Re-enter Step 2B & generate with Cloud recovered -> sends retained bind-setup-2/enr-setup-2!
    cancelStatus = 200;
    fetchLog = [];
    await act(async () => {
      (document.getElementById('setup-phone-next-btn') as HTMLButtonElement).click();
    });
    await flush();
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    const reenterStart = fetchLog.find((r) => r.pathname === '/setup/phone-pair/start');
    assert.equal(reenterStart?.body?.replace_bind_code, 'bind-setup-2', 'H02: re-entry reissue must forward unconfirmed bind_code');
    assert.equal(reenterStart?.body?.replace_enrollment_id, 'enr-setup-2', 'H02: re-entry reissue must forward unconfirmed enrollment_id');

    await act(async () => {
      rootFirst.unmount();
    });

    // Re-enabling Remote Access on previously-setup Host (remote_access_setup_completed_once: true) -> defaults UNCHECKED!
    completedOnce = true;
    fetchLog = [];
    const rootReenable = createRoot(container);
    await act(async () => {
      rootReenable.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/app/setup?step=phone'] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/app/setup', element: React.createElement(OysterunSetupSurface) })
          )
        )
      );
    });
    await flush();
    await act(async () => {
      (document.getElementById('setup-phone-next-btn') as HTMLButtonElement).click();
    });
    await flush();
    const reenableCb = document.getElementById('setup-allow-key') as HTMLInputElement;
    assert.equal(reenableCb.checked, false, 'U4: Re-enabling Remote Access MUST default unchecked');
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    const reenableStart = fetchLog.find((r) => r.pathname === '/setup/phone-pair/start');
    assert.equal(reenableStart?.body?.allow_device_key, false);
    assert.equal(document.getElementById('setup-pair-qr-mode')?.textContent, 'This sign-in only');

    await act(async () => {
      rootReenable.unmount();
    });
    unsub();
  }

  // ── U5 (H09): Setup direct_pair & login_qr branches MUST send expected_target_url/expected_target_kind
  //              and handle 409 pairing_qr_target_changed by refreshing /setup/status & surfacing P449 notice ──
  {
    const notices: Array<{ text: string; error?: boolean }> = [];
    const unsub = subscribeOysterunShellNotice((n) => {
      if (n) notices.push({ text: String(n.message ?? ''), error: n.error });
    });
    let currentRemoteUrl = 'https://test.example:8443';
    let currentTargetKind = 'self_hosted';
    fetchLog = [];
    currentResponder = (req) => {
      if (req.pathname === '/setup/status') {
        return jsonResponse({
          initialized: true,
          setup_required: false,
          local_only: true,
          remote_state: 'local_only',
          remote_ready: false,
          remote_access_setup_completed_once: true,
          local_origin: 'http://localhost:8802',
          remote_url: currentRemoteUrl,
          remote_target_kind: currentTargetKind,
          default_display_name: 'My Mac',
          init_token_valid: false,
        });
      }
      if (req.pathname === '/auth/pairing-qr' && req.method === 'POST') {
        if (req.body?.expected_target_url !== currentRemoteUrl) {
          return jsonResponse(
            {
              error: 'Pairing QR target changed. Save your remote settings or reload before generating a QR code.',
              code: 'pairing_qr_target_changed',
            },
            409
          );
        }
        return jsonResponse(
          {
            status: 'pairing_qr_created',
            enrollment_id: 'enr-h09-1',
            allow_device_key: Boolean(req.body?.allow_device_key),
            host_url: currentRemoteUrl,
            expires_at: '2026-12-31T01:00:00Z',
            qr_svg_data_uri: 'data:image/svg+xml;base64,UVI=',
          },
          201
        );
      }
      return jsonResponse({});
    };

    const container = document.createElement('div');
    document.body.innerHTML = '';
    document.body.appendChild(container);
    const rootH09 = createRoot(container);
    await act(async () => {
      rootH09.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/app/setup?step=phone&intent=direct_pair'] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/app/setup', element: React.createElement(OysterunSetupSurface) })
          )
        )
      );
    });
    await flush();
    await act(async () => {
      (document.getElementById('setup-phone-next-btn') as HTMLButtonElement).click();
    });
    await flush();
    assert.match(document.querySelector('[data-testid="setup-pair-idle-target"]')?.textContent || '', /https:\/\/test\.example:8443/);

    // Target flips HTTPS -> HTTP externally
    currentRemoteUrl = 'http://test.example:8443';
    fetchLog = [];
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    const stalePost = fetchLog.find((r) => r.pathname === '/auth/pairing-qr');
    assert.equal(stalePost?.body?.expected_target_url, 'https://test.example:8443', 'H09: must send displayed expected_target_url');
    assert.equal(stalePost?.body?.expected_target_kind, 'self_hosted', 'H09: must send expected_target_kind');
    assert.equal(Boolean(document.getElementById('setup-pair-qr-image')), false, 'H09: 409 must not render QR');
    assert.match(
      document.querySelector('[data-testid="setup-pair-idle-target"]')?.textContent || '',
      /http:\/\/test\.example:8443/,
      'H09: 409 must refresh Target to new HTTP URL'
    );
    assert.ok(notices.some((n) => n.error && /target changed/i.test(n.text)), 'H09: 409 must emit P449 error notice');

    // Next click must open Pair over HTTP? for http://test.example:8443
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(
      document.querySelector('[data-testid="setup-http-pairing-qr-url"]')?.textContent,
      'http://test.example:8443',
      'H09: next click must prompt Pair over HTTP? with updated URL'
    );
    await act(async () => {
      rootH09.unmount();
    });

    // H09a UI: Empty / failed /setup/status on BOTH direct_pair & login_qr branches MUST send 0 POST /auth/pairing-qr
    // and emit P449 error notice while keeping retry available (and never breaking unbound bind_qr flow)!
    let emptyMode: 'null_ok' | 'status_500' | 'status_network_err' | 'http_ready' = 'null_ok';
    let loginQrEmptyBranch = false;
    notices.length = 0;
    fetchLog = [];
    currentResponder = (req) => {
      if (req.pathname === '/setup/status') {
        if (emptyMode === 'status_network_err') {
          throw new Error('Network unreachable');
        }
        if (emptyMode === 'status_500') {
          return jsonResponse({ error: 'status unavailable' }, 500);
        }
        return jsonResponse({
          initialized: true,
          setup_required: false,
          local_only: !loginQrEmptyBranch,
          remote_state: loginQrEmptyBranch ? 'remote_ready' : 'local_only',
          remote_ready: loginQrEmptyBranch,
          remote_access_setup_completed_once: true,
          local_origin: 'http://localhost:8802',
          remote_url: emptyMode === 'http_ready' ? 'http://test.example:9443' : null,
          remote_target_kind: emptyMode === 'http_ready' ? 'self_hosted' : null,
          default_display_name: 'My Mac',
          init_token_valid: false,
        });
      }
      if (req.pathname === '/dev/preferences/account') {
        return jsonResponse({
          account: { bound: true, bound_email_display: 'owner@example.com' },
          remote_eligible: true,
          remote_ineligible_reason: null,
          remote_state: 'remote_ready',
          remote_ready: true,
          remote_url: null,
          remote_target_kind: null,
        });
      }
      if (req.pathname === '/auth/pairing-qr' && req.method === 'POST') {
        return jsonResponse(
          {
            status: 'pairing_qr_created',
            enrollment_id: 'enr-h09a-ok',
            allow_device_key: Boolean(req.body?.allow_device_key),
            host_url: 'http://test.example:9443',
            expires_at: '2026-12-31T01:00:00Z',
            qr_svg_data_uri: 'data:image/svg+xml;base64,UVI=',
          },
          201
        );
      }
      return jsonResponse({});
    };

    const rootH09a = createRoot(container);
    await act(async () => {
      rootH09a.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/app/setup?step=phone&intent=direct_pair'] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/app/setup', element: React.createElement(OysterunSetupSurface) })
          )
        )
      );
    });
    await flush();
    await act(async () => {
      (document.getElementById('setup-phone-next-btn') as HTMLButtonElement).click();
    });
    await flush();

    // 1. remote_url=null (200) -> 0 POST /auth/pairing-qr + P449 error notice
    fetchLog = [];
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length, 0, 'H09a UI: null remote_url must send 0 POST');
    assert.ok(notices.some((n) => n.error), 'H09a UI: null remote_url must emit P449 error');

    // 2. /setup/status 500 -> 0 POST /auth/pairing-qr
    emptyMode = 'status_500';
    fetchLog = [];
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length, 0, 'H09a UI: status 500 must send 0 POST');

    // 3. /setup/status network error -> 0 POST /auth/pairing-qr
    emptyMode = 'status_network_err';
    fetchLog = [];
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length, 0, 'H09a UI: network error must send 0 POST');

    // 4. Recovery: Host now returns http://test.example:9443 -> shows HTTP confirm overlay (0 POST), Continue anyway sends expected_target_url!
    emptyMode = 'http_ready';
    fetchLog = [];
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length, 0, 'H09a UI: HTTP confirm overlay must send 0 POST before confirm');
    assert.equal(document.querySelector('[data-testid="setup-http-pairing-qr-url"]')?.textContent, 'http://test.example:9443');
    await act(async () => {
      (document.querySelector('[data-testid="setup-http-pairing-qr-continue"]') as HTMLButtonElement).click();
    });
    await flush();
    const h09aPosts = fetchLog.filter((r) => r.pathname === '/auth/pairing-qr');
    assert.equal(h09aPosts.length, 1);
    assert.equal(h09aPosts[0]?.body?.expected_target_url, 'http://test.example:9443');
    assert.equal(h09aPosts[0]?.body?.expected_target_kind, 'self_hosted');
    await act(async () => {
      rootH09a.unmount();
    });

    // 5. Shared login_qr branch with null remote_url in syncData & /setup/status -> 0 POST /auth/pairing-qr!
    loginQrEmptyBranch = true;
    emptyMode = 'null_ok';
    fetchLog = [];
    const rootLoginEmpty = createRoot(container);
    await act(async () => {
      rootLoginEmpty.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/app/setup?step=phone'] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/app/setup', element: React.createElement(OysterunSetupSurface) })
          )
        )
      );
    });
    await flush();
    await act(async () => {
      (document.getElementById('setup-phone-next-btn') as HTMLButtonElement).click();
    });
    await flush();
    fetchLog = [];
    await act(async () => {
      (document.getElementById('setup-pair-generate-btn') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(
      fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length,
      0,
      'H09a UI: login_qr branch with empty remote_url must send 0 POST'
    );
    await act(async () => {
      rootLoginEmpty.unmount();
    });
    unsub();
  }

  console.log('P901 Host Preferences & Setup UI suite PASS (U1..U5 + H09a all green)');
} catch (err) {
  const e = err as Error & { actual?: unknown; expected?: unknown };
  process.stderr.write(
    `[p901-ui] FAILED: ${e?.name || 'Error'}: ${e?.message || String(err)} (actual=${JSON.stringify(e?.actual)}, expected=${JSON.stringify(e?.expected)})\n`
  );
  process.exitCode = 1;
} finally {
  for (const id of activeTimeouts) clearTimeout(id);
  activeTimeouts.clear();
  for (const id of activeIntervals) clearInterval(id);
  activeIntervals.clear();
  globals.fetch = origFetch;
  dom.window.close();
}
process.exit(process.exitCode || 0);
