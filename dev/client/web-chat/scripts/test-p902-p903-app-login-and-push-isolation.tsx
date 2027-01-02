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

    // J01: Opaque Cloud string registration_epoch (contract.json: 1..64 non-empty string, exact match)
    const liveCloudEpoch = 'ep_2b59d23531cf8c5b0ad354d5';
    const staleCloudEpoch = 'ep_000000000000000000000001';
    const validTap = validateOysterunNotificationTapPayload(
      {
        oysterun_host_id: 'host-p903-live',
        cloud_stage: 'dev',
        registration_epoch: liveCloudEpoch,
        oysterun_route: '/app/sessions/session-j/chat?focus=1',
      },
      { expectedCloudStage: 'dev', expectedRegistrationEpoch: liveCloudEpoch }
    );
    assert.equal(validTap.ok, true);
    if (validTap.ok) {
      assert.equal(validTap.registrationEpoch, liveCloudEpoch);
    }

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
        registration_epoch: liveCloudEpoch,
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
          registration_epoch: liveCloudEpoch,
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
          cloud_stage: 'dev',
          registration_epoch: staleCloudEpoch,
          oysterun_route: '/app/sessions',
        },
        { expectedCloudStage: 'dev', expectedRegistrationEpoch: liveCloudEpoch }
      ).ok,
      false,
      'Stale/mismatched opaque registration_epoch must be rejected'
    );
    assert.equal(
      validateOysterunNotificationTapPayload(
        {
          oysterun_host_id: 'host-home-2',
          cloud_stage: 'dev',
          oysterun_route: '/app/sessions',
        },
        { expectedCloudStage: 'dev', expectedRegistrationEpoch: liveCloudEpoch }
      ).ok,
      false,
      'Missing registration_epoch when current epoch is known must be rejected'
    );
    assert.equal(
      validateOysterunNotificationTapPayload({
        oysterun_host_id: 'host-home-2',
        cloud_stage: 'dev',
        registration_epoch: 7 as unknown as string,
        oysterun_route: '/app/sessions',
      }).ok,
      false,
      'Non-string registration_epoch must be rejected'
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
            if (nativeRegisterCalled) {
              return {
                status: 'registered',
                host_id: hostId,
                installation_id: 'inst-native-1',
                token_hash_prefix: 'abc12345',
                topic: 'com.example.oysterun.app',
                environment: 'production',
              };
            }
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
    // Seam #2 + J02: resolveBootstrapLocalInstallationId requires trusted Host cloud_stage
    // and is wired into ALL 3 device-key endpoints with installation_id + installation_stage.
    assert.match(bootstrapHtml, /async function resolveBootstrapLocalInstallationId\s*\(/);
    const extractFnSlice = (startMarker: string, endMarker: string): string => {
      const s = bootstrapHtml.indexOf(startMarker);
      const e = bootstrapHtml.indexOf(endMarker, s);
      assert.ok(s > 0 && e > s, `Expected slice ${startMarker} .. ${endMarker}`);
      return bootstrapHtml.slice(s, e);
    };
    const enrollSlice = extractFnSlice(
      'async function enrollNativeHardwareKeyOnHost(',
      'async function enrollNativeHardwareKeyWithAuthenticatedSession('
    );
    assert.match(enrollSlice, /resolveBootstrapLocalInstallationId/);
    assert.match(enrollSlice, /\/auth\/devices\/enroll/);
    assert.match(enrollSlice, /installation_id:\s*resolvedInst\.installationId/);
    assert.match(enrollSlice, /selectEnrollmentSessionToken\(enrollData\)/);

    const authEnrollSlice = extractFnSlice(
      'async function enrollNativeHardwareKeyWithAuthenticatedSession(',
      'async function fetchHostZeroTrustLoginOptions('
    );
    assert.match(authEnrollSlice, /resolveBootstrapLocalInstallationId/);
    assert.match(authEnrollSlice, /\/auth\/devices\/enroll/);
    assert.match(authEnrollSlice, /installation_id:\s*resolvedInst\.installationId/);
    assert.match(authEnrollSlice, /selectEnrollmentSessionToken\(enrollData\)/);

    const loginKeySlice = extractFnSlice(
      'async function loginWithNativeHardwareKey(',
      'function closeBrowserApprovalOverlay('
    );
    assert.match(loginKeySlice, /resolveBootstrapLocalInstallationId/);
    assert.match(loginKeySlice, /\/auth\/verify-key/);
    assert.match(loginKeySlice, /installation_id:\s*resolvedInst\.installationId/);

    // Behavioral execution check of Seam #2 + J02 helper:
    // - Uses explicit trusted Host stage ('dev'/'beta'/'prod')
    // - NEVER guesses/defaults to 'prod' when stage is missing/null/invalid (returns null)
    // - Resolves null without throwing when plugin fails/absent
    const helperStart = bootstrapHtml.indexOf('function normalizeTrustedHostCloudStage(');
    const helperEnd = bootstrapHtml.indexOf('async function resolveTrustedStageForHostOrigin(', helperStart);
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
      ) as (stage?: string | null) => Promise<{ installationId: string; cloudStage: string } | null>;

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
    assert.deepEqual(await iosEnsureHelper('dev'), {
      installationId: 'inst-ios-dev',
      cloudStage: 'dev',
    });
    assert.deepEqual(await iosEnsureHelper('beta'), {
      installationId: 'inst-ios-beta',
      cloudStage: 'beta',
    });
    assert.equal(
      await iosEnsureHelper(null),
      null,
      'J02: missing trusted cloud_stage MUST return null instead of guessing prod'
    );
    assert.equal(
      await iosEnsureHelper(''),
      null,
      'J02: empty trusted cloud_stage MUST return null instead of guessing prod'
    );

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
    assert.deepEqual(await androidEnsureHelper('prod'), {
      installationId: 'inst-and-prod',
      cloudStage: 'prod',
    });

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

    // J01 Bootstrap validator & cold/warm cache trusted metadata verification (with real Cloud ep_<hex> string):
    const tapStart = bootstrapHtml.indexOf('const P903_NOTIFICATION_ROUTE_RE =');
    const tapEnd = bootstrapHtml.indexOf('function resolveTrustedTargetForNotificationHostId(', tapStart);
    assert.ok(tapStart > 0 && tapEnd > tapStart);
    const metaStore = new Map<string, string>();
    const nativeSynced: Array<{ hostId: string; cloudStage?: string; registrationEpoch?: string }> = [];
    let mockLoginOptionsResponder: (origin: string, opts?: { forceRefresh?: boolean }) => Promise<Record<string, unknown> | null> =
      async () => ({
        host_id: 'host-p903-live',
        cloud_stage: 'dev',
        registration_epoch: 'ep_2b59d23531cf8c5b0ad354d5',
        push_metadata_verified: true,
      });
    const bootstrapTapHelpers = new Function(
      'window',
      'normalizeTrustedHostCloudStage',
      'fetchHostZeroTrustLoginOptions',
      `${bootstrapHtml.slice(tapStart, tapEnd)}
      return {
        validateBootstrapNotificationTapPayload,
        verifyNotificationTargetMetadata,
        cacheTrustedHostPushMetadata,
        readCachedTrustedHostPushMetadata,
      };`
    )(
      {
        localStorage: {
          getItem: (k: string) => metaStore.get(k) ?? null,
          setItem: (k: string, v: string) => metaStore.set(k, v),
        },
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        Capacitor: {
          getPlatform: () => 'ios',
          Plugins: {
            OysterunAppAttest: {
              syncTrustedHostPushMetadata: async (p: {
                hostId: string;
                cloudStage?: string;
                registrationEpoch?: string;
              }) => {
                nativeSynced.push(p);
                return { ok: true };
              },
            },
          },
        },
      },
      (raw: unknown) => {
        const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
        return s === 'prod' || s === 'beta' || s === 'dev' ? s : null;
      },
      async (origin: string, _sig?: unknown, opts?: { forceRefresh?: boolean }) =>
        mockLoginOptionsResponder(origin, opts)
    ) as {
      validateBootstrapNotificationTapPayload: (
        data: Record<string, unknown>,
        expected?: string | Record<string, unknown> | null
      ) => { ok: boolean; registrationEpoch?: string | null; reason?: string };
      verifyNotificationTargetMetadata: (
        targetHost: { hostId: string; origin: string },
        validated: { hostId: string; cloudStage: string; registrationEpoch: string | null },
        options?: { forceRefresh?: boolean }
      ) => Promise<{ ok: boolean; reason?: string; cloudStage?: string; registrationEpoch?: string }>;
      cacheTrustedHostPushMetadata: (hostId: string, stage?: string | null, epoch?: string | null) => void;
      readCachedTrustedHostPushMetadata: (hostId: string) => { cloudStage: string | null; registrationEpoch: string | null } | null;
    };

    const validateBootstrapTap = bootstrapTapHelpers.validateBootstrapNotificationTapPayload;
    const bootOk = validateBootstrapTap(
      {
        oysterun_host_id: 'host-p903-live',
        cloud_stage: 'dev',
        registration_epoch: 'ep_2b59d23531cf8c5b0ad354d5',
        oysterun_route: '/app/sessions/session-j/chat',
      },
      'ep_2b59d23531cf8c5b0ad354d5'
    );
    assert.equal(bootOk.ok, true, 'J01: bootstrap must accept Cloud opaque ep_<hex> string');
    assert.equal(bootOk.registrationEpoch, 'ep_2b59d23531cf8c5b0ad354d5');
    assert.equal(
      validateBootstrapTap(
        {
          oysterun_host_id: 'host-p903-live',
          cloud_stage: 'dev',
          registration_epoch: 'ep_000000000000000000000001',
          oysterun_route: '/app/sessions/session-j/chat',
        },
        'ep_2b59d23531cf8c5b0ad354d5'
      ).ok,
      false,
      'J01: bootstrap must reject mismatched opaque registration_epoch'
    );
    assert.equal(
      validateBootstrapTap(
        {
          oysterun_host_id: 'host-p903-live',
          cloud_stage: 'dev',
          oysterun_route: '/app/sessions/session-j/chat',
        },
        { requireEpoch: true }
      ).ok,
      false,
      'J01: bootstrap must reject missing registration_epoch when requireEpoch=true'
    );

    // Cold cache (empty localStorage): queries Host /auth/login-options -> accepts matching dev+epoch,
    // rejects wrong stage (beta), rejects wrong epoch, rejects unreachable/no-epoch Host!
    const targetHostFixture = { hostId: 'host-p903-live', origin: 'https://home.tunnel.oysterun.com' };
    metaStore.clear();
    const coldOk = await bootstrapTapHelpers.verifyNotificationTargetMetadata(targetHostFixture, {
      hostId: 'host-p903-live',
      cloudStage: 'dev',
      registrationEpoch: 'ep_2b59d23531cf8c5b0ad354d5',
    });
    assert.equal(coldOk.ok, true, 'J01: cold cache must verify via /auth/login-options and accept matching dev+epoch');
    assert.equal(
      bootstrapTapHelpers.readCachedTrustedHostPushMetadata('host-p903-live')?.registrationEpoch,
      'ep_2b59d23531cf8c5b0ad354d5',
      'J01: cold-cache verification must populate warm cache'
    );
    assert.ok(
      nativeSynced.some(
        (s) =>
          s.hostId === 'host-p903-live' &&
          s.cloudStage === 'dev' &&
          s.registrationEpoch === 'ep_2b59d23531cf8c5b0ad354d5'
      ),
      'J01: caching metadata must also sync to native plugin'
    );

    // Warm cache: wrong stage (beta) -> rejected fail-closed!
    const warmWrongStage = await bootstrapTapHelpers.verifyNotificationTargetMetadata(targetHostFixture, {
      hostId: 'host-p903-live',
      cloudStage: 'beta',
      registrationEpoch: 'ep_2b59d23531cf8c5b0ad354d5',
    });
    assert.equal(warmWrongStage.ok, false);
    assert.equal(warmWrongStage.reason, 'cloud_stage_mismatch');

    // Warm cache: stale epoch -> refreshes Host once, still rejected fail-closed!
    const warmStaleEpoch = await bootstrapTapHelpers.verifyNotificationTargetMetadata(targetHostFixture, {
      hostId: 'host-p903-live',
      cloudStage: 'dev',
      registrationEpoch: 'ep_stale_0000000000000001',
    });
    assert.equal(warmStaleEpoch.ok, false);
    assert.equal(warmStaleEpoch.reason, 'stale_registration_epoch');

    // Host rotated epoch to ep_new_rotated -> refresh picks up new epoch, rejects old epoch!
    mockLoginOptionsResponder = async () => ({
      host_id: 'host-p903-live',
      cloud_stage: 'dev',
      registration_epoch: 'ep_new_rotated_9999',
      push_metadata_verified: true,
    });
    const rotatedAccept = await bootstrapTapHelpers.verifyNotificationTargetMetadata(targetHostFixture, {
      hostId: 'host-p903-live',
      cloudStage: 'dev',
      registrationEpoch: 'ep_new_rotated_9999',
    });
    assert.equal(rotatedAccept.ok, true, 'J01: rotated epoch must be accepted after refresh');
    const postLoginOldEpoch = await bootstrapTapHelpers.verifyNotificationTargetMetadata(
      targetHostFixture,
      {
        hostId: 'host-p903-live',
        cloudStage: 'dev',
        registrationEpoch: 'ep_2b59d23531cf8c5b0ad354d5',
      },
      { forceRefresh: true }
    );
    assert.equal(postLoginOldEpoch.ok, false, 'J01: post-login forceRefresh must reject old epoch after rotation');

    // J01b: Warm cache STILL holding old epoch E1 while Host rotated to E2 -> MUST perform live
    // forceRefresh=true check and REJECT stale E1 (never trust matching warm cache blindly!)
    bootstrapTapHelpers.cacheTrustedHostPushMetadata('host-p903-live', 'dev', 'ep_2b59d23531cf8c5b0ad354d5');
    let j01bRefreshCalls = 0;
    mockLoginOptionsResponder = async (_origin, opts) => {
      if (opts?.forceRefresh) j01bRefreshCalls += 1;
      return {
        host_id: 'host-p903-live',
        cloud_stage: 'dev',
        registration_epoch: 'ep_new_rotated_9999',
        push_metadata_verified: true,
      };
    };
    const warmCachedOldE1Rejected = await bootstrapTapHelpers.verifyNotificationTargetMetadata(targetHostFixture, {
      hostId: 'host-p903-live',
      cloudStage: 'dev',
      registrationEpoch: 'ep_2b59d23531cf8c5b0ad354d5',
    });
    assert.equal(warmCachedOldE1Rejected.ok, false, 'J01b: warm cache matching stale E1 MUST be rejected when Host rotated to E2');
    assert.equal(warmCachedOldE1Rejected.reason, 'stale_registration_epoch');
    assert.equal(j01bRefreshCalls, 1, 'J01b: warm cache match MUST still issue live forceRefresh=true query');

    // J01b: Warm cache matching E2 when Host is offline/503/unverified -> MUST reject fail-closed!
    bootstrapTapHelpers.cacheTrustedHostPushMetadata('host-p903-live', 'dev', 'ep_new_rotated_9999');
    mockLoginOptionsResponder = async () => null;
    const warmOfflineFail = await bootstrapTapHelpers.verifyNotificationTargetMetadata(targetHostFixture, {
      hostId: 'host-p903-live',
      cloudStage: 'dev',
      registrationEpoch: 'ep_new_rotated_9999',
    });
    assert.equal(warmOfflineFail.ok, false, 'J01b: warm cache match MUST fail closed when Host is offline');
    assert.equal(warmOfflineFail.reason, 'unverifiable_host_metadata');

    // J01a: Host returns push_metadata_verified=false (e.g. Cloud 503) -> MUST fail closed!
    mockLoginOptionsResponder = async () => ({
      host_id: 'host-p903-live',
      cloud_stage: 'dev',
      registration_epoch: null,
      push_metadata_verified: false,
    });
    const unverifiedCloudDown = await bootstrapTapHelpers.verifyNotificationTargetMetadata(
      targetHostFixture,
      {
        hostId: 'host-p903-live',
        cloudStage: 'dev',
        registrationEpoch: 'ep_new_rotated_9999',
      },
      { forceRefresh: true }
    );
    assert.equal(unverifiedCloudDown.ok, false, 'J01a: push_metadata_verified=false / null epoch MUST fail closed');
    assert.equal(unverifiedCloudDown.reason, 'unverifiable_host_metadata');

    // J01d: Bootstrap forced check MUST reject omitted host_id, blank host_id, omitted push_metadata_verified, or null flag!
    for (const [label, badOpts] of [
      ['absent_host_id', { cloud_stage: 'dev', registration_epoch: 'ep_new_rotated_9999', push_metadata_verified: true }],
      ['blank_host_id', { host_id: '   ', cloud_stage: 'dev', registration_epoch: 'ep_new_rotated_9999', push_metadata_verified: true }],
      ['absent_verified_flag', { host_id: 'host-p903-live', cloud_stage: 'dev', registration_epoch: 'ep_new_rotated_9999' }],
      ['null_verified_flag', { host_id: 'host-p903-live', cloud_stage: 'dev', registration_epoch: 'ep_new_rotated_9999', push_metadata_verified: null }],
    ] as Array<[string, Record<string, unknown>]>) {
      mockLoginOptionsResponder = async () => badOpts;
      const res = await bootstrapTapHelpers.verifyNotificationTargetMetadata(
        targetHostFixture,
        {
          hostId: 'host-p903-live',
          cloudStage: 'dev',
          registrationEpoch: 'ep_new_rotated_9999',
        },
        { forceRefresh: true }
      );
      assert.equal(res.ok, false, `J01d bootstrap MUST fail closed on ${label}`);
      assert.equal(res.reason, 'unverifiable_host_metadata');
    }

    // Cold cache + unreachable Host -> fail-closed!
    metaStore.clear();
    mockLoginOptionsResponder = async () => null;
    const unreachableFail = await bootstrapTapHelpers.verifyNotificationTargetMetadata(targetHostFixture, {
      hostId: 'host-p903-live',
      cloudStage: 'dev',
      registrationEpoch: 'ep_new_rotated_9999',
    });
    assert.equal(unreachableFail.ok, false);
    assert.equal(unreachableFail.reason, 'unverifiable_host_metadata');

    // Cold cache + Host returning no registration_epoch -> fail-closed!
    mockLoginOptionsResponder = async () => ({
      host_id: 'host-p903-live',
      cloud_stage: 'dev',
      registration_epoch: null,
    });
    const noEpochFail = await bootstrapTapHelpers.verifyNotificationTargetMetadata(targetHostFixture, {
      hostId: 'host-p903-live',
      cloudStage: 'dev',
      registrationEpoch: 'ep_new_rotated_9999',
    });
    assert.equal(noEpochFail.ok, false);
    assert.equal(noEpochFail.reason, 'unverifiable_host_metadata');

    // J01a/J01b SPA validateActiveHostRemotePushTap: ALWAYS live-refreshes refresh_push_metadata=1
    // even when warm cache matches E1; rejects rotated E2 or Cloud 503/unverified, accepts live E2!
    const origGlobalFetchForJ01 = globalThis.fetch;
    try {
      const { setActiveOysterunHostIdentity } = await import('../src/oysterun/OysterunHostClient');
      const { validateActiveHostRemotePushTap } = await import('../src/oysterun/OysterunNotificationRuntime');
      setActiveOysterunHostIdentity('host-spa-j01', 'dev', 'ep_spa_live_1234');
      let spaFetchUrls: string[] = [];
      let spaServerResponse: Record<string, unknown> = {
        host_id: 'host-spa-j01',
        cloud_stage: 'dev',
        registration_epoch: 'ep_spa_live_1234',
        push_metadata_verified: true,
      };
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        spaFetchUrls.push(String(input));
        return new Response(JSON.stringify(spaServerResponse), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const spaOk = await validateActiveHostRemotePushTap({
        oysterun_host_id: 'host-spa-j01',
        cloud_stage: 'dev',
        registration_epoch: 'ep_spa_live_1234',
        oysterun_route: '/app/sessions/s1/chat',
      });
      assert.equal(spaOk.ok, true, 'J01b SPA: live refresh match must accept');
      assert.ok(
        spaFetchUrls.some((u) => u.includes('refresh_push_metadata=1')),
        'J01b SPA: even on warm cache match, MUST call /auth/login-options?refresh_push_metadata=1'
      );

      // Warm cache still has ep_spa_live_1234, Host rotated to ep_spa_rotated_e2 -> MUST REJECT E1!
      spaFetchUrls = [];
      spaServerResponse = {
        host_id: 'host-spa-j01',
        cloud_stage: 'dev',
        registration_epoch: 'ep_spa_rotated_e2',
        push_metadata_verified: true,
      };
      const spaWarmRotated = await validateActiveHostRemotePushTap({
        oysterun_host_id: 'host-spa-j01',
        cloud_stage: 'dev',
        registration_epoch: 'ep_spa_live_1234',
        oysterun_route: '/app/sessions/s1/chat',
      });
      assert.equal(spaWarmRotated.ok, false, 'J01b SPA: warm cache E1 MUST be rejected when Host rotated to E2');
      assert.equal(spaWarmRotated.reason, 'stale_registration_epoch');

      // J01a SPA: Host reports push_metadata_verified=false (Cloud 503) -> MUST reject fail-closed!
      spaServerResponse = {
        host_id: 'host-spa-j01',
        cloud_stage: 'dev',
        registration_epoch: null,
        push_metadata_verified: false,
      };
      const spaCloudDown = await validateActiveHostRemotePushTap({
        oysterun_host_id: 'host-spa-j01',
        cloud_stage: 'dev',
        registration_epoch: 'ep_spa_rotated_e2',
        oysterun_route: '/app/sessions/s1/chat',
      });
      assert.equal(spaCloudDown.ok, false, 'J01a SPA: push_metadata_verified=false MUST fail closed');
      assert.equal(spaCloudDown.reason, 'unverifiable_host_metadata');

      // J01d SPA: omitted host_id or omitted push_metadata_verified MUST fail closed (never backfill cached hostId)!
      for (const [label, badSpaOpts] of [
        ['spa_absent_host_id', { cloud_stage: 'dev', registration_epoch: 'ep_spa_rotated_e2', push_metadata_verified: true }],
        ['spa_blank_host_id', { host_id: ' ', cloud_stage: 'dev', registration_epoch: 'ep_spa_rotated_e2', push_metadata_verified: true }],
        ['spa_absent_verified_flag', { host_id: 'host-spa-j01', cloud_stage: 'dev', registration_epoch: 'ep_spa_rotated_e2' }],
        ['spa_null_verified_flag', { host_id: 'host-spa-j01', cloud_stage: 'dev', registration_epoch: 'ep_spa_rotated_e2', push_metadata_verified: null }],
      ] as Array<[string, Record<string, unknown>]>) {
        spaServerResponse = badSpaOpts;
        const badSpaRes = await validateActiveHostRemotePushTap({
          oysterun_host_id: 'host-spa-j01',
          cloud_stage: 'dev',
          registration_epoch: 'ep_spa_rotated_e2',
          oysterun_route: '/app/sessions/s1/chat',
        });
        assert.equal(badSpaRes.ok, false, `J01d SPA MUST fail closed on ${label}`);
        assert.equal(badSpaRes.reason, 'unverifiable_host_metadata');
      }

      // Restore live E2 -> wrong stage beta still fast-rejected, live E2 accepted!
      spaServerResponse = {
        host_id: 'host-spa-j01',
        cloud_stage: 'dev',
        registration_epoch: 'ep_spa_rotated_e2',
        push_metadata_verified: true,
      };
      const spaWrongStage = await validateActiveHostRemotePushTap({
        oysterun_host_id: 'host-spa-j01',
        cloud_stage: 'beta',
        registration_epoch: 'ep_spa_rotated_e2',
        oysterun_route: '/app/sessions/s1/chat',
      });
      assert.equal(spaWrongStage.ok, false, 'J01 SPA: wrong stage beta must be rejected');
      const spaWrongEpoch = await validateActiveHostRemotePushTap({
        oysterun_host_id: 'host-spa-j01',
        cloud_stage: 'dev',
        registration_epoch: 'ep_spa_stale_0000',
        oysterun_route: '/app/sessions/s1/chat',
      });
      assert.equal(spaWrongEpoch.ok, false, 'J01 SPA: stale epoch must be rejected');
    } finally {
      globalThis.fetch = origGlobalFetchForJ01;
    }

    // J01a direct behavioral check on real finalizeSignInAndNavigate:
    // When post-login live refresh_push_metadata=1 returns unverifiable (Cloud 503 / epoch rotated),
    // finalizeSignInAndNavigate MUST throw, clear pending switch, and make ZERO /auth/logout,
    // ZERO clearDashboardToken, and ZERO /auth/app-handoff calls!
    const finStart = bootstrapHtml.indexOf('async function finalizeSignInAndNavigate(');
    const finEnd = bootstrapHtml.indexOf('async function connectWithQrPayload(', finStart);
    assert.ok(finStart > 0 && finEnd > finStart);
    const j01aEvents: string[] = [];
    const runFinalizeHarness = new Function(
      'deps',
      `let activeNotificationSwitch = deps.initialSwitch;
      let activeNotificationSwitchGen = 1;
      let activeSignInTarget = { hostId: 'host-home' };
      const {
        verifyNotificationTargetMetadata, clearNativePendingNotificationSwitch,
        loadDashboardToken, clearDashboardToken, fetch, enqueueBootstrapPendingLogout,
        persistDashboardTokenForLogin, saveTarget, requestAppDashboardHandoff,
        allowAppHostOrigin, buildAppUrl, setStatus, window
      } = deps;
      ${bootstrapHtml.slice(finStart, finEnd)}
      return { finalizeSignInAndNavigate, getActiveSwitch: () => activeNotificationSwitch };`
    );
    const switchFixture = {
      switchId: 'sw-j01a-1',
      targetHostId: 'host-home',
      targetOrigin: 'https://home.example.test',
      targetRoute: '/app/sessions/session-j/chat',
      cloudStage: 'dev',
      registrationEpoch: 'ep_old_e1',
      originHostId: 'host-work',
      originOrigin: 'https://work.example.test',
      originToken: 'work-tok-alive',
    };
    const finHarness = runFinalizeHarness({
      initialSwitch: switchFixture,
      verifyNotificationTargetMetadata: async () => {
        j01aEvents.push('verify:unverifiable');
        return { ok: false, reason: 'unverifiable_host_metadata' };
      },
      clearNativePendingNotificationSwitch: async () => {
        j01aEvents.push('clearPending');
      },
      loadDashboardToken: async () => {
        j01aEvents.push('loadOldToken');
        return { token: 'work-tok-alive' };
      },
      clearDashboardToken: async () => {
        j01aEvents.push('clearOldToken');
      },
      fetch: async (u: string) => {
        j01aEvents.push(`fetch:${u}`);
        return { ok: true, status: 200 };
      },
      enqueueBootstrapPendingLogout: async () => {
        j01aEvents.push('enqueueLogout');
      },
      persistDashboardTokenForLogin: async () => {
        j01aEvents.push('persistNewToken');
      },
      saveTarget: async () => {
        j01aEvents.push('saveTarget');
      },
      requestAppDashboardHandoff: async () => {
        j01aEvents.push('handoff');
        return { code: 'h-1', target_path: '/app/sessions/session-j/chat' };
      },
      allowAppHostOrigin: async () => {
        j01aEvents.push('allowOrigin');
      },
      buildAppUrl: () => 'https://home.example.test/app',
      setStatus: () => {},
      window: { location: { replace: () => j01aEvents.push('replace'), assign: () => j01aEvents.push('assign') } },
    }) as {
      finalizeSignInAndNavigate: (args: Record<string, unknown>) => Promise<boolean>;
      getActiveSwitch: () => unknown;
    };
    await assert.rejects(
      () =>
        finHarness.finalizeSignInAndNavigate({
          origin: 'https://home.example.test',
          savedOrigin: 'https://home.example.test',
          token: 'home-tok',
          hostId: 'host-home',
          displayName: 'Home Mac',
          switchContext: switchFixture,
          switchGen: 1,
        }),
      /no longer current/
    );
    assert.equal(finHarness.getActiveSwitch(), null, 'J01a: activeNotificationSwitch must be cleared');
    assert.deepEqual(
      j01aEvents,
      ['verify:unverifiable', 'clearPending'],
      'J01a: MUST NOT call /auth/logout, clearDashboardToken, or /auth/app-handoff when post-login refresh fails!'
    );

    // J03 + P909: Timeout (401 challenge_expired / 403 timeout) AND transient Host transport
    // (502/503/504 / TypeError) MUST NOT clear local native key index; ONLY explicit revocation
    // codes (device_revoked, credential_revoked, device_not_authorized) clear it.
    assert.match(bootstrapHtml, /const NATIVE_CREDENTIAL_CLEAR_CODES = new Set\(/);
    const reqHelperStart = bootstrapHtml.indexOf('function isAbortError(');
    const reqHelperEnd = bootstrapHtml.indexOf('function assertEnrollmentHostIdentityMatches(', reqHelperStart);
    assert.ok(reqHelperStart > 0 && reqHelperEnd > reqHelperStart);
    const loginFnStart = bootstrapHtml.indexOf('const NATIVE_CREDENTIAL_CLEAR_CODES =');
    const loginFnEnd = bootstrapHtml.indexOf('function closeBrowserApprovalOverlay(', loginFnStart);
    assert.ok(loginFnStart > 0 && loginFnEnd > loginFnStart);
    let clearedHosts: string[] = [];
    let verifyResponse: { ok: boolean; status: number; body: Record<string, unknown> } = {
      ok: false,
      status: 401,
      body: { code: 'challenge_expired', error: 'Challenge expired.' },
    };
    const runLoginWithKey = new Function(
      'fetch',
      'getDeviceKeyPlugin',
      'readJson',
      'clearNativeDeviceCredential',
      'buildP851CanonicalPayload',
      'utf8ToBase64',
      'resolveTrustedStageForHostOrigin',
      'resolveBootstrapLocalInstallationId',
      'buildHostUnreachableMessage',
      `${bootstrapHtml.slice(reqHelperStart, reqHelperEnd)}\n${bootstrapHtml.slice(loginFnStart, loginFnEnd)}\nreturn loginWithNativeHardwareKey;`
    )(
      async (url: string) => {
        if (url.endsWith('/auth/challenge')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              challenge_id: 'chl-1',
              host_id: 'host-j03',
              host_fingerprint: 'fp-1',
              nonce: 'n-1',
              expires_at_ms: Date.now() + 30_000,
              canonical_payload: 'canon',
              cloud_stage: 'dev',
            }),
          };
        }
        return {
          ok: verifyResponse.ok,
          status: verifyResponse.status,
          json: async () => verifyResponse.body,
        };
      },
      () => ({
        signPayload: async () => ({ hardwareBacked: true, signatureBase64Url: 'sig-1' }),
      }),
      async (res: { json: () => Promise<unknown> }) => res.json(),
      (hostId: string) => clearedHosts.push(hostId),
      () => 'canon',
      (s: string) => Buffer.from(s).toString('base64'),
      async () => 'dev',
      async () => ({ installationId: 'inst-dev-a', cloudStage: 'dev' }),
      (o: string) => `Cannot reach an Oysterun Host at ${o}.`
    ) as (origin: string, hostId: string, credId: string) => Promise<string>;

    // 1. 401 challenge_expired + P909 502/503/504 gateway errors MUST keep key index intact
    //    (wrapped in one IIFE so top-level await count stays identical to baseline TS 4.9.4 check)
    await (async () => {
      clearedHosts = [];
      verifyResponse = { ok: false, status: 401, body: { code: 'challenge_expired', error: 'Challenge expired.' } };
      await assert.rejects(runLoginWithKey('https://work.tunnel.oysterun.com', 'host-j03', 'cred-1'), (err: Error & { code?: string }) => {
        assert.equal(err.code, 'challenge_expired');
        return true;
      });
      assert.deepEqual(clearedHosts, [], 'J03: 401 challenge_expired must NEVER clear local key index');

      for (const gwStatus of [502, 503, 504]) {
        verifyResponse = { ok: false, status: gwStatus, body: {} };
        await assert.rejects(
          runLoginWithKey('https://work.tunnel.oysterun.com', 'host-j03', 'cred-1'),
          (err: Error & { errorTarget?: string; transportUnavailable?: boolean; hostTransportUnavailable?: boolean; httpStatus?: number }) => {
            assert.equal(err.errorTarget, 'host');
            assert.equal(err.transportUnavailable, true);
            assert.equal(err.hostTransportUnavailable, true);
            assert.equal(err.httpStatus, gwStatus);
            return true;
          }
        );
        assert.deepEqual(clearedHosts, [], `P909: HTTP ${gwStatus} must NEVER clear local key index`);
      }
    })();

    // 2. 403 timeout / non-revocation error MUST keep key index intact
    verifyResponse = { ok: false, status: 403, body: { code: 'request_timeout', error: 'Timed out' } };
    await assert.rejects(runLoginWithKey('https://work.tunnel.oysterun.com', 'host-j03', 'cred-1'));
    assert.deepEqual(clearedHosts, [], 'J03: 403 timeout must NEVER clear local key index');

    // 3. Retry succeeds with fresh challenge once user unlocks in time
    verifyResponse = { ok: true, status: 200, body: { token: 'dash-tok-ok' } };
    assert.equal(await runLoginWithKey('https://work.tunnel.oysterun.com', 'host-j03', 'cred-1'), 'dash-tok-ok');

    // 4. Explicit verified revocation (device_revoked) DOES clear local key index
    verifyResponse = { ok: false, status: 401, body: { code: 'device_revoked', error: 'Revoked' } };
    await assert.rejects(runLoginWithKey('https://work.tunnel.oysterun.com', 'host-j03', 'cred-1'), (err: Error & { code?: string }) => {
      assert.equal(err.code, 'credential_revoked');
      return true;
    });
    assert.deepEqual(clearedHosts, ['host-j03'], 'J03: explicit device_revoked MUST clear local key index');

    // J04: Host list cards MUST use flex column + flex: 0 0 auto + minmax(0, 1fr) + full wrapping (no nowrap/ellipsis truncation)
    assert.match(bootstrapHtml, /\.section\s*\{[\s\S]{0,120}grid-template-columns:\s*minmax\(0,\s*1fr\);/);
    assert.match(bootstrapHtml, /\.host-list-scroll-box\s*\{[\s\S]{0,180}display:\s*flex;[\s\S]{0,80}flex-direction:\s*column;/);
    assert.match(bootstrapHtml, /\.host-list-scroll-box\s*>\s*\*\s*\{[\s\S]{0,120}flex:\s*0\s+0\s+auto;/);
    assert.match(bootstrapHtml, /\.my-host-card\s*\{[\s\S]{0,160}flex:\s*0\s+0\s+auto;/);
    assert.match(bootstrapHtml, /\.my-host-open-area\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto;/);
    assert.match(bootstrapHtml, /\.my-host-name\s*\{[^}]*overflow-wrap:\s*anywhere;/);
    assert.match(bootstrapHtml, /\.my-host-url\s*\{[^}]*overflow-wrap:\s*anywhere;/);
    assert.doesNotMatch(bootstrapHtml, /\.my-host-name\s*\{[^}]*white-space:\s*nowrap/);
    assert.doesNotMatch(bootstrapHtml, /\.my-host-url\s*\{[^}]*white-space:\s*nowrap/);

    // J05: Workspace QR decoder bundles jsQR directly (decodes REAL approval QR with BarcodeDetector=undefined & window.jsQR=undefined)
    const { decodeWorkspaceQrImageData } = await import('../src/oysterun/OysterunWorkspaceQrApproval');
    assert.equal(typeof decodeWorkspaceQrImageData, 'function');
    const origBarcode = (dom.window as unknown as Record<string, unknown>).BarcodeDetector;
    const origWindowJsQr = (dom.window as unknown as Record<string, unknown>).jsQR;
    (dom.window as unknown as Record<string, unknown>).BarcodeDetector = undefined;
    (dom.window as unknown as Record<string, unknown>).jsQR = undefined;
    try {
      const { createRequire } = await import('node:module');
      const reqRoot = createRequire(resolve(webChatDir, '../../../package.json'));
      const QRCode = reqRoot('qrcode-terminal/vendor/QRCode/index.js');
      const qrPayloadStr = JSON.stringify({
        type: 'oysterun_browser_approval',
        version: 1,
        host_id: 'host-work-1',
        transaction_id: 'tx-j05-real',
        approval_secret: 'sec-j05-real',
      });
      const qr = new QRCode(-1, 1);
      qr.addData(qrPayloadStr);
      qr.make();
      const scale = 6;
      const margin = 4;
      const n = qr.modules.length;
      const size = (n + margin * 2) * scale;
      const rgba = new Uint8ClampedArray(size * size * 4).fill(255);
      for (let r = 0; r < n; r += 1) {
        for (let c = 0; c < n; c += 1) {
          if (!qr.modules[r][c]) continue;
          for (let dy = 0; dy < scale; dy += 1) {
            for (let dx = 0; dx < scale; dx += 1) {
              const py = (r + margin) * scale + dy;
              const px = (c + margin) * scale + dx;
              const idx = (py * size + px) * 4;
              rgba[idx] = 0;
              rgba[idx + 1] = 0;
              rgba[idx + 2] = 0;
              rgba[idx + 3] = 255;
            }
          }
        }
      }
      const decodedReal = decodeWorkspaceQrImageData(rgba, size, size);
      assert.equal(
        decodedReal,
        qrPayloadStr,
        'J05: bundled jsQR must decode real browser-approval QR with BarcodeDetector & window.jsQR both undefined'
      );
      const workspaceSrc = readFileSync(
        resolve(webChatDir, 'src/oysterun/OysterunWorkspaceQrApproval.tsx'),
        'utf8'
      );
      assert.match(workspaceSrc, /import jsQR from 'jsqr';/);
      // J06: Workspace approval confirmation modal uses dedicated z-index above P449 notice rail (330)
      assert.match(workspaceSrc, /backdropClassName="oysterun-workspace-approval-backdrop"/);
      const workspaceCss = readFileSync(
        resolve(webChatDir, 'src/oysterun/OysterunWorkspaceQrApproval.css'),
        'utf8'
      );
      const zMatch = workspaceCss.match(/\.oysterun-overlay-backdrop\.oysterun-workspace-approval-backdrop[\s\S]{0,120}z-index:\s*(\d+)/);
      assert.ok(zMatch && Number(zMatch[1]) > 330, 'J06: approval modal backdrop z-index must exceed notice rail (330)');
    } finally {
      (dom.window as unknown as Record<string, unknown>).BarcodeDetector = origBarcode;
      (dom.window as unknown as Record<string, unknown>).jsQR = origWindowJsQr;
    }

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
