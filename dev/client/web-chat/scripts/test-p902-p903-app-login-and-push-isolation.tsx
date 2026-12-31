#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const __dirname = dirname(fileURLToPath(import.meta.url));
const webChatDir = resolve(__dirname, '..');

// JSDOM environment simulating a browser/Capacitor Host page.
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'https://work-mac.tunnel.oysterun.com/app/sessions',
  pretendToBeVisual: true,
});
Object.assign(dom.window, {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
});
Object.defineProperty(dom.window, 'isSecureContext', { configurable: true, value: true });
Object.defineProperty(dom.window, 'PublicKeyCredential', {
  configurable: true,
  value: function PublicKeyCredential() {},
});
Object.defineProperty(dom.window, 'matchMedia', {
  configurable: true,
  value: () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }),
});

const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;
globals.CustomEvent = dom.window.CustomEvent;
globals.PopStateEvent = dom.window.PopStateEvent;
globals.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});

const origFetch = globalThis.fetch;
const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { Capacitor } = await import('@capacitor/core');

const flush = async (n = 8) => {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

try {
  // ── 1. P902 (Owner 1059819 A): Hide ALL Web Passkey UI on shared login screen ──
  {
    const { OysterunHostAuthBoundary } = await import('../src/oysterun/OysterunHostAuthBoundary');
    const loginOptionsResponses = [
      // Case A: Host has BOTH passkey enrolled AND paired phone -> show Approve with Phone App + Password ONLY (NO Passkey!)
      {
        zero_trust_login: true,
        host_id: 'host-work-1',
        host_display_name: 'Work Mac',
        passkey_available: true,
        passkey_enrolled: true,
        passkey_count: 2,
        passkey_requires_custom_handoff: true,
        phone_approval_available: true,
        has_paired_native_device: true,
        password_available: true,
      },
      // Case B: No paired phone -> show Host Password ONLY (NO Passkey, NO Phone Approval!)
      {
        zero_trust_login: true,
        host_id: 'host-work-1',
        host_display_name: 'Work Mac',
        passkey_available: true,
        passkey_enrolled: true,
        passkey_count: 1,
        phone_approval_available: true,
        has_paired_native_device: false,
        password_available: true,
      },
    ];

    for (let idx = 0; idx < loginOptionsResponses.length; idx += 1) {
      const mockLoginOpts = loginOptionsResponses[idx];
      const mockFetch = async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/auth/status')) {
          return new Response(JSON.stringify({ error: 'Authentication required' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/auth/restart-status')) {
          return new Response(JSON.stringify({ status: 'ready', login_blocked: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/auth/login-options')) {
          return new Response(JSON.stringify(mockLoginOpts), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };
      globals.fetch = mockFetch;
      dom.window.fetch = mockFetch as typeof window.fetch;

      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      await act(async () => {
        root.render(
          React.createElement(OysterunHostAuthBoundary, null, React.createElement('div', null, 'Authed'))
        );
      });
      await flush(12);

      // Web Passkey UI MUST be completely hidden in both cases!
      assert.equal(
        container.querySelector('[data-testid="oysterun-passkey-login-btn"]'),
        null,
        `Case ${idx}: Web Passkey login button must be hidden`
      );
      assert.doesNotMatch(
        container.textContent || '',
        /Passkey/i,
        `Case ${idx}: Login screen must not display Passkey copy`
      );
      // Host password field ALWAYS visible!
      assert.ok(
        container.querySelector('#oysterun-host-login-password'),
        `Case ${idx}: Host password field must always be visible`
      );
      const phoneBtn = container.querySelector('[data-testid="oysterun-phone-approval-btn"]');
      if (idx === 0) {
        assert.ok(phoneBtn, 'Case 0: Approve with Phone App must show when phone is paired');
        assert.match(phoneBtn.textContent || '', /Approve with Phone App/);
      } else {
        assert.equal(phoneBtn, null, 'Case 1: Approve with Phone App must hide when no paired phone');
      }

      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  }

  // ── 2. P902 (Owner 1059862 A / 1059886 A): Sidebar ☰ menu & Workspace same-Host QR approval ──
  {
    const { OysterunSidebarAccountMenu } = await import('../src/oysterun/OysterunSidebarFunctionBlock');
    const {
      parseWorkspaceApprovalQrPayload,
      validateAndLoadWorkspaceApprovalSummary,
      buildWorkspaceBrowserApprovalCanonicalPayload,
    } = await import('../src/oysterun/OysterunWorkspaceQrApproval');

    // Regular Web browser: NO "Scan QR Code" in ☰ menu (only Change Password, Logout).
    delete (dom.window as unknown as Record<string, unknown>).Capacitor;
    const webContainer = document.createElement('div');
    document.body.appendChild(webContainer);
    const webRoot = createRoot(webContainer);
    await act(async () => {
      webRoot.render(React.createElement(OysterunSidebarAccountMenu, { onOpen: () => undefined }));
    });
    await act(async () => {
      (webContainer.querySelector('[data-testid="oysterun-sidebar-account-menu-button"]') as HTMLButtonElement).click();
    });
    const webItems = Array.from(webContainer.querySelectorAll('[role="menuitem"]')).map(
      (el) => el.textContent?.trim()
    );
    assert.deepEqual(webItems, ['Change Password', 'Logout']);
    await act(async () => webRoot.unmount());
    webContainer.remove();

    // Phone App runtime: "Scan QR Code" MUST be FIRST item in ☰ menu, followed by Change Password & Logout.
    const origIsNative = Capacitor.isNativePlatform;
    const origGetPlatform = Capacitor.getPlatform;
    (Capacitor as unknown as Record<string, unknown>).isNativePlatform = () => true;
    (Capacitor as unknown as Record<string, unknown>).getPlatform = () => 'ios';
    (dom.window as unknown as Record<string, unknown>).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: {
        OysterunDeviceKey: {
          hasHostKey: async ({ hostId }: { hostId: string }) => ({
            exists: hostId === 'host-work-1',
            hardwareBacked: true,
            credentialId: hostId === 'host-work-1' ? 'cred-work-1' : null,
            publicKeyPem: '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----',
          }),
          signPayload: async () => ({ hardwareBacked: true, signatureBase64Url: 'sig-ok' }),
        },
      },
    };
    const appContainer = document.createElement('div');
    document.body.appendChild(appContainer);
    const appRoot = createRoot(appContainer);
    try {
      await act(async () => {
        appRoot.render(React.createElement(OysterunSidebarAccountMenu, { onOpen: () => undefined }));
      });
      await act(async () => {
        (appContainer.querySelector('[data-testid="oysterun-sidebar-account-menu-button"]') as HTMLButtonElement).click();
      });
      const appItems = Array.from(appContainer.querySelectorAll('[role="menuitem"]')).map(
        (el) => el.textContent?.trim()
      );
      assert.deepEqual(appItems, ['Scan QR Code', 'Change Password', 'Logout']);
    } finally {
      await act(async () => appRoot.unmount());
      appContainer.remove();
      (Capacitor as unknown as Record<string, unknown>).isNativePlatform = origIsNative;
      (Capacitor as unknown as Record<string, unknown>).getPlatform = origGetPlatform;
    }

    // Reject pairing QR & download QR in workspace scanner without switching Host.
    assert.equal(parseWorkspaceApprovalQrPayload('https://oysterun.com/download').ok, false);
    assert.equal(
      parseWorkspaceApprovalQrPayload(
        JSON.stringify({ type: 'oysterun_device_pair', version: 2, host_id: 'host-home-2' })
      ).ok,
      false
    );

    // Same-Host vs Foreign-Host browser approval verification:
    const fetchLog: string[] = [];
    const mockWorkspaceFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchLog.push(url);
      if (url === '/auth/login-options') {
        return new Response(
          JSON.stringify({ host_id: 'host-work-1', host_display_name: 'Work Mac' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/auth/browser-approval/summary?transaction_id=tx-work')) {
        return new Response(
          JSON.stringify({
            transaction_id: 'tx-work',
            host_id: 'host-work-1',
            host_display_name: 'Work Mac',
            host_fingerprint: 'fp-work',
            origin: 'https://verified-laptop-origin.example',
            browser_label: 'Chrome on macOS',
            verification_code: '4829',
            nonce: 'nonce-123',
            expires_at_ms: Date.now() + 60_000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
    };
    globals.fetch = mockWorkspaceFetch;
    dom.window.fetch = mockWorkspaceFetch as typeof window.fetch;

    // Foreign Host approval QR -> rejected BEFORE any summary fetch!
    fetchLog.length = 0;
    const foreignRes = await validateAndLoadWorkspaceApprovalSummary(
      JSON.stringify({
        type: 'oysterun_browser_approval',
        version: 2,
        host_id: 'host-home-2',
        host_url: 'https://evil-or-home.example',
        transaction_id: 'tx-home',
        verification_code: '9999',
      })
    );
    assert.equal(foreignRes.ok, false);
    assert.deepEqual(fetchLog, ['/auth/login-options'], 'Foreign approval QR must NEVER fetch summary or foreign origin');

    // Same-Host approval QR -> ignores spoofed payload.origin & displays Host-verified summary.origin + 4-digit code!
    fetchLog.length = 0;
    const sameRes = await validateAndLoadWorkspaceApprovalSummary(
      JSON.stringify({
        type: 'oysterun_browser_approval',
        version: 2,
        host_id: 'host-work-1',
        host_url: 'https://spoofed-qr-origin.invalid',
        transaction_id: 'tx-work',
        verification_code: '0000',
      })
    );
    assert.equal(sameRes.ok, true);
    if (sameRes.ok) {
      assert.equal(sameRes.summary.browserOrigin, 'https://verified-laptop-origin.example');
      assert.equal(sameRes.summary.verificationCode, '4829');
      assert.equal(sameRes.summary.credentialId, 'cred-work-1');
    }
    assert.deepEqual(fetchLog, [
      '/auth/login-options',
      '/auth/browser-approval/summary?transaction_id=tx-work',
    ]);

    // Verify canonical browser-approval signing payload matches P851 host contract.
    const canonical = buildWorkspaceBrowserApprovalCanonicalPayload({
      host_id: 'host-work-1',
      host_fingerprint: 'fp-work',
      credential_id: 'cred-work-1',
      transaction_id: 'tx-work',
      nonce: 'nonce-123',
      expires_at_ms: 1700000000000,
      decision: 'approve',
      verification_code: '4829',
    });
    assert.ok(canonical.startsWith('oysterun.p851.auth.v1\noperation=browser-approval\n'));
  }

  // ── 3. P903-I4: Notification Tap Validator (N04), Native Credential Isolation & Zero Auto-Pairing ──
  {
    const {
      validateOysterunNotificationTapPayload,
    } = await import('../src/oysterun/OysterunNotificationRuntime');
    const {
      readOysterunPushRegistrationStatus,
      registerOysterunPushToken,
      setOysterunHostSignedIn,
    } = await import('../src/oysterun/OysterunHostClient');

    const validTap = validateOysterunNotificationTapPayload(
      {
        oysterun_host_id: 'host-home-2',
        cloud_stage: 'beta',
        registration_epoch: 5,
        oysterun_route: '/app/sessions/s-1/chat?focus=1',
      },
      { expectedCloudStage: 'beta', minKnownEpoch: 4 }
    );
    assert.equal(validTap.ok, true);

    // All 6 invalid_tap_routes from contract.json MUST be rejected!
    for (const badRoute of [
      'https://evil.example/app',
      '//evil.example/app',
      '/app/../etc/passwd',
      '/app\\evil',
      '/evil',
      '/app/sessions/1\nLocation: evil',
    ]) {
      const res = validateOysterunNotificationTapPayload({
        oysterun_host_id: 'host-home-2',
        cloud_stage: 'prod',
        registration_epoch: 1,
        oysterun_route: badRoute,
      });
      assert.equal(res.ok, false, `Invalid route must be rejected: ${badRoute}`);
    }
    assert.equal(
      validateOysterunNotificationTapPayload({
        cloud_stage: 'prod',
        oysterun_route: '/app/sessions',
      }).ok,
      false,
      'Missing oysterun_host_id must be rejected'
    );
    assert.equal(
      validateOysterunNotificationTapPayload(
        {
          oysterun_host_id: 'host-home-2',
          cloud_stage: 'dev',
          registration_epoch: 1,
          oysterun_route: '/app/sessions',
        },
        { expectedCloudStage: 'prod' }
      ).ok,
      false,
      'Cross-stage payload must be rejected'
    );
    assert.equal(
      validateOysterunNotificationTapPayload(
        {
          oysterun_host_id: 'host-home-2',
          cloud_stage: 'prod',
          registration_epoch: 2,
          oysterun_route: '/app/sessions',
        },
        { expectedCloudStage: 'prod', minKnownEpoch: 3 }
      ).ok,
      false,
      'Stale registration_epoch must be rejected'
    );

    // Native Credential Isolation & Zero Auto-Pairing in OysterunHostClient:
    let loadIdentityCalled = false;
    let pairEndpointCalled = false;
    let nativeGetPushStatusCalled = false;
    let nativeRegisterCalled = false;

    (dom.window as unknown as Record<string, unknown>).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: {
        OysterunAppAttest: {
          loadIdentity: async () => {
            loadIdentityCalled = true;
            throw new Error('Host web JS must NEVER call loadIdentity');
          },
          ensureInstallation: async ({ cloudStage }: { cloudStage: string }) => ({
            installation_id: 'inst-native-1',
            cloud_stage: cloudStage || 'prod',
            registered: true,
          }),
          getPushStatus: async ({ hostId }: { hostId: string }) => {
            nativeGetPushStatusCalled = true;
            return {
              status: 'missing',
              reason: 'host_not_paired',
              host_id: hostId,
              installation_id: 'inst-native-1',
            };
          },
          registerPushToken: async () => {
            nativeRegisterCalled = true;
            return { status: 'registered', token_hash_prefix: 'abc12345' };
          },
        },
      },
    };
    const mockPushFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/host-installations/pair')) {
        pairEndpointCalled = true;
      }
      if (url.includes('/devices/push/status')) {
        return new Response(
          JSON.stringify({
            config: {
              enabled: true,
              cloud_delivery: true,
              host_id: 'host-work-1',
              cloud_api_url: 'https://api.oysterun.com',
              cloud_api_stage: 'prod',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };
    globals.fetch = mockPushFetch;
    dom.window.fetch = mockPushFetch as typeof window.fetch;

    setOysterunHostSignedIn(true);
    const status = await readOysterunPushRegistrationStatus({ allowInitialPair: true });
    assert.equal(status.status, 'missing');
    assert.equal(status.reason, 'host_not_paired');
    assert.equal(nativeGetPushStatusCalled, true, 'Must use native isolated getPushStatus');
    assert.equal(loadIdentityCalled, false, 'Host web JS must NEVER call loadIdentity');
    assert.equal(pairEndpointCalled, false, 'readOysterunPushRegistrationStatus must NEVER auto-pair');

    await registerOysterunPushToken(
      { transport: 'apns', apns_token: 'deadbeef', topic: 'com.example.oysterun.app' },
      { allowInitialPair: true, explicitUserRepair: true }
    );
    assert.equal(nativeRegisterCalled, true, 'Must use native isolated registerPushToken');
    assert.equal(loadIdentityCalled, false, 'Host web JS must NEVER call loadIdentity during token register');
    assert.equal(pairEndpointCalled, false, 'registerOysterunPushToken must NEVER auto-pair');

    // ── 3b. P903-I3/I4 Seam #1: Native self-test push sends installation_id & preserves 409/429 ──
    const { sendOysterunNativePushTestNotification } = await import(
      '../src/oysterun/OysterunNotificationRuntime'
    );
    const { sendOysterunPushTestNotification } = await import('../src/oysterun/OysterunHostClient');
    const pushTestBodies: Array<Record<string, unknown>> = [];
    let pushTestMode: 'ok' | 'disabled_409' | 'ratelimit_429' = 'ok';
    const seam1Fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/host-installations/pair')) {
        pairEndpointCalled = true;
        return new Response(JSON.stringify({}), { status: 500 });
      }
      if (url.includes('/devices/push/status')) {
        return new Response(
          JSON.stringify({
            config: {
              enabled: true,
              cloud_delivery: true,
              host_id: 'host-work-1',
              cloud_api_url: 'https://api.oysterun.com',
              cloud_api_stage: 'prod',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/devices/push/test')) {
        const rawBody =
          init?.body instanceof Uint8Array
            ? new TextDecoder().decode(init.body)
            : String(init?.body || '{}');
        pushTestBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        if (pushTestMode === 'disabled_409') {
          return new Response(
            JSON.stringify({
              code: 'test_device_push_disabled',
              error: 'Push notifications are turned off for this device.',
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (pushTestMode === 'ratelimit_429') {
          return new Response(
            JSON.stringify({
              code: 'rate_limited',
              error: 'Too many test notifications right now.',
            }),
            { status: 429, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            status: 'sent',
            results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };
    globals.fetch = seam1Fetch;
    dom.window.fetch = seam1Fetch as typeof window.fetch;

    // Explicit direct client call with installationId forwards installation_id
    await sendOysterunPushTestNotification({ installationId: 'inst-explicit-1' });
    assert.deepEqual(pushTestBodies.at(-1), { installation_id: 'inst-explicit-1' });

    // Native self-test resolves installation_id from native isolated plugin (no auto-pair, no credential leak)
    pushTestBodies.length = 0;
    pushTestMode = 'ok';
    await sendOysterunNativePushTestNotification();
    assert.equal(pushTestBodies.length, 1);
    assert.deepEqual(pushTestBodies[0], { installation_id: 'inst-native-1' });
    assert.equal(pairEndpointCalled, false, 'Self-test push must NEVER trigger auto-pair');
    assert.equal(loadIdentityCalled, false, 'Self-test push must NEVER call loadIdentity');

    // HTTP 409 test_device_push_disabled: preserved cleanly, zero retry, never misreported as "No registered ... token"
    pushTestBodies.length = 0;
    pushTestMode = 'disabled_409';
    await assert.rejects(
      sendOysterunNativePushTestNotification(),
      (err: Error & { status?: number; code?: string }) => {
        assert.equal(err.status, 409);
        assert.equal(err.code, 'test_device_push_disabled');
        assert.doesNotMatch(err.message, /No registered .* token/i);
        assert.match(err.message, /turned off/i);
        return true;
      }
    );
    assert.equal(pushTestBodies.length, 1, '409 must NOT auto-retry');

    // HTTP 429 rate limit: preserved cleanly, zero retry, never misreported as "No registered ... token"
    pushTestBodies.length = 0;
    pushTestMode = 'ratelimit_429';
    await assert.rejects(
      sendOysterunNativePushTestNotification(),
      (err: Error & { status?: number }) => {
        assert.equal(err.status, 429);
        assert.doesNotMatch(err.message, /No registered .* token/i);
        assert.match(err.message, /Too many/i);
        return true;
      }
    );
    assert.equal(pushTestBodies.length, 1, '429 must NOT auto-retry');
  }

  // ── 4. Capacitor Bootstrap static & contract audit (P902 + P903-I4 + Seam #2) ──
  {
    const bootstrapHtml = readFileSync(
      resolve(webChatDir, 'capacitor-bootstrap/index.html'),
      'utf8'
    );
    // setManualEntryVisible must be defined (fixes ReferenceError crash).
    assert.match(bootstrapHtml, /function setManualEntryVisible\s*\(/);
    // 3-state selector headings, 217px list window, strict statuses, unified Scan QR Code labels.
    assert.match(bootstrapHtml, /id="find-host-heading"[^>]*>Find a Host</);
    assert.match(bootstrapHtml, /id="saved-hosts-heading"[^>]*>Saved Hosts</);
    assert.match(bootstrapHtml, /id="my-hosts-heading"[^>]*>My Hosts</);
    assert.match(bootstrapHtml, /max-height:\s*217px/);
    assert.match(bootstrapHtml, /Device key saved/);
    assert.match(bootstrapHtml, /Sign-in required/);
    assert.match(bootstrapHtml, /id="one-time-qr-fallback-overlay"/);
    assert.match(bootstrapHtml, /Sign in this time only/);
    assert.match(bootstrapHtml, /\/auth\/qr\/redeem-one-time/);
    assert.match(bootstrapHtml, /Signing in to \$\{targetHost\.displayName\} will log you out of \$\{originHostName\}\./);
    assert.match(bootstrapHtml, /remainingAccountHosts\.length === 0 && !hasActiveAccountSession/);
    assert.match(bootstrapHtml, /enqueueBootstrapPendingLogout/);
    assert.match(bootstrapHtml, /flushBootstrapPendingLogouts/);
    assert.match(bootstrapHtml, /consumeNativePendingNotificationSwitch/);
    // Seam #2: resolveBootstrapLocalInstallationId wired into ALL 3 device-key endpoints
    // (QR enroll, authenticated session enroll, and /auth/verify-key) for Q3(b) B revocation sync.
    assert.match(bootstrapHtml, /async function resolveBootstrapLocalInstallationId\s*\(/);
    assert.match(
      bootstrapHtml,
      /async function enrollNativeHardwareKeyOnHost[\s\S]{0,2200}resolveBootstrapLocalInstallationId[\s\S]{0,1200}\/auth\/devices\/enroll[\s\S]{0,1200}installation_id:\s*installationId/
    );
    assert.match(
      bootstrapHtml,
      /async function enrollNativeHardwareKeyWithAuthenticatedSession[\s\S]{0,2200}resolveBootstrapLocalInstallationId[\s\S]{0,1200}\/auth\/devices\/enroll[\s\S]{0,1200}installation_id:\s*installationId/
    );
    assert.match(
      bootstrapHtml,
      /async function loginWithNativeHardwareKey[\s\S]{0,3600}resolveBootstrapLocalInstallationId[\s\S]{0,900}\/auth\/verify-key[\s\S]{0,900}installation_id:\s*installationId/
    );

    // Behavioral execution check of Seam #2 helper: returns native installation_id when available,
    // and resolves null without throwing (never blocking login) when native plugin fails/absent.
    const helperStart = bootstrapHtml.indexOf('async function resolveBootstrapLocalInstallationId(');
    const helperEnd = bootstrapHtml.indexOf('async function enrollNativeHardwareKeyOnHost(', helperStart);
    assert.ok(helperStart > 0 && helperEnd > helperStart, 'resolveBootstrapLocalInstallationId helper exists');
    const helperSrc = bootstrapHtml.slice(helperStart, helperEnd);
    const makeHelper = (cap: unknown, localStorageMap = new Map<string, string>()) =>
      new Function(
        'window',
        'ACCOUNT_CLOUD_ORIGIN',
        `${helperSrc}\nreturn resolveBootstrapLocalInstallationId;`
      )(
        {
          Capacitor: cap,
          localStorage: { getItem: (k: string) => localStorageMap.get(k) ?? null },
        },
        'https://api.oysterun.com'
      ) as (stage?: string) => Promise<string | null>;

    const iosEnsureHelper = makeHelper({
      getPlatform: () => 'ios',
      Plugins: {
        OysterunAppAttest: {
          ensureInstallation: async ({ cloudStage }: { cloudStage: string }) => ({
            installation_id: `inst-ios-${cloudStage}`,
          }),
        },
      },
    });
    assert.equal(await iosEnsureHelper('beta'), 'inst-ios-beta');

    const androidEnsureHelper = makeHelper({
      getPlatform: () => 'android',
      Plugins: {
        OysterunAndroidPush: {
          ensureInstallation: async ({ cloudStage }: { cloudStage: string }) => ({
            installation_id: `inst-and-${cloudStage}`,
          }),
        },
      },
    });
    assert.equal(await androidEnsureHelper('prod'), 'inst-and-prod');

    const failingPluginHelper = makeHelper({
      getPlatform: () => 'ios',
      Plugins: {
        OysterunAppAttest: {
          ensureInstallation: async () => {
            throw new Error('offline');
          },
          loadIdentity: async () => {
            throw new Error('keychain locked');
          },
        },
      },
    });
    assert.equal(await failingPluginHelper('prod'), null, 'Plugin errors must resolve null without blocking login');

    // All 5 scan buttons use unified "Scan QR Code" (no legacy "Scan QR Code to Pair a Host").
    assert.doesNotMatch(bootstrapHtml, /Scan QR Code to Pair a Host/);
    // Preserve P024 required bundle markers.
    assert.match(bootstrapHtml, /options\.replaceHistory === true/);
    assert.match(bootstrapHtml, /window\.location\.replace\(appUrl\)/);
    assert.match(bootstrapHtml, /bootstrapNavigation\.claim\('push_route'/);
    assert.match(bootstrapHtml, /\$\{stage\}_navigation_superseded/);
  }

  console.log('P902 + P903-I4 App login, workspace scan, Q8 switch & native push isolation PASS');
} finally {
  globals.fetch = origFetch;
  dom.window.close();
}
process.exit(0);
