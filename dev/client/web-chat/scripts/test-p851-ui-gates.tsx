#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// P851 fix-r2 UI Issues #1 & #2 automated JSDOM regression:
// 1. Phone-reachable Pairing QR address resolution rejects loopback/unspecified origins
//    (localhost, 127.0.0.1, [::1], 0.0.0.0) while accepting LAN / self-hosted / Managed URLs.
// 2. AuthorizedDevicesSection aligns Passkey availability with Host RP policy:
//    disabled with plain explanation on http://127.0.0.1 (even when browser reports
//    isSecureContext=true + PublicKeyCredential), enabled on http://localhost and HTTPS domains.

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://127.0.0.1:8802/app/settings',
  pretendToBeVisual: true,
});
Object.assign(dom.window, { setTimeout, clearTimeout });
Object.defineProperty(dom.window, 'isSecureContext', { configurable: true, value: true });
Object.defineProperty(dom.window, 'PublicKeyCredential', {
  configurable: true,
  value: function PublicKeyCredential() {},
});
Object.defineProperty(dom.window.navigator, 'credentials', {
  configurable: true,
  value: {
    get: async () => null,
    create: async () => null,
  },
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
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});

const origFetch = globalThis.fetch;
const mockFetch = async () =>
  new Response(JSON.stringify({ devices: [] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
globals.fetch = mockFetch;
dom.window.fetch = mockFetch;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const {
  getWebAuthnPasskeyAvailability,
  isPhoneReachablePairingUrl,
  resolvePhoneReachablePairingUrl,
} = await import('../src/oysterun/OysterunZeroTrustAuthHelpers');
const { AuthorizedDevicesSection } = await import(
  '../src/oysterun/surfaces/settings/AuthorizedDevicesSection'
);

const flush = async (n = 8) => {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

try {
  // ── UI Issue #1: Phone-reachable Pairing QR target filtering ──────────────
  for (const loopback of [
    'http://localhost:8802',
    'http://127.0.0.1:8802',
    'http://[::1]:8802',
    'http://foo.localhost:8802',
    'http://0.0.0.0:8802',
    '',
    null,
  ]) {
    assert.equal(
      isPhoneReachablePairingUrl(loopback),
      false,
      `loopback/empty URL ${JSON.stringify(loopback)} must NOT be phone-reachable`
    );
  }
  for (const reachable of [
    'http://192.168.1.42:8802',
    'https://h-abc123.tunnel.oysterun.com',
    'https://mybox.example.com',
  ]) {
    assert.equal(isPhoneReachablePairingUrl(reachable), true, `${reachable} must be phone-reachable`);
  }
  assert.equal(
    resolvePhoneReachablePairingUrl(['', 'http://localhost:8802', 'http://127.0.0.1:8802']),
    '',
    'local-only loopback candidates must resolve to empty string (button disabled)'
  );
  assert.equal(
    resolvePhoneReachablePairingUrl(['http://localhost:8802', 'https://h-abc123.tunnel.oysterun.com']),
    'https://h-abc123.tunnel.oysterun.com'
  );

  // ── UI Issue #2: Passkey origin policy matches Host RP rules ──────────────
  const ipv4Avail = getWebAuthnPasskeyAvailability('http://127.0.0.1:8802');
  assert.equal(ipv4Avail.supported, false, '127.0.0.1 must NOT enable Add Passkey');
  assert.match(ipv4Avail.reason || '', /127\.0\.0\.1|localhost/i);

  assert.equal(getWebAuthnPasskeyAvailability('http://[::1]:8802').supported, false);
  assert.equal(getWebAuthnPasskeyAvailability('http://192.168.1.42:8802').supported, false);
  assert.equal(getWebAuthnPasskeyAvailability('https://tunnel.oysterun.com').supported, false);
  assert.equal(getWebAuthnPasskeyAvailability('http://localhost:8802').supported, true);
  assert.equal(getWebAuthnPasskeyAvailability('https://h-abc123.tunnel.oysterun.com').supported, true);
  assert.equal(getWebAuthnPasskeyAvailability('https://mybox.example.com').supported, true);

  // Mount real AuthorizedDevicesSection at http://127.0.0.1:8802 -> Add Passkey MUST be disabled + plain hint!
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(React.createElement(AuthorizedDevicesSection, { disabled: false }));
  });
  await flush();
  const addBtnIp = document.getElementById('host-add-passkey-btn') as HTMLButtonElement | null;
  assert.ok(addBtnIp, 'Add Passkey button must render');
  assert.equal(addBtnIp.disabled, true, 'Add Passkey MUST be disabled on 127.0.0.1');
  const hintIp = document.querySelector('[data-testid="host-add-passkey-unavailable-hint"]');
  assert.ok(hintIp, 'Plain explanation hint must render on 127.0.0.1');
  assert.match(hintIp.textContent || '', /127\.0\.0\.1|localhost/i);

  await act(async () => {
    root.unmount();
  });

  // Switch JSDOM URL to http://localhost:8802 -> Add Passkey MUST be enabled!
  dom.reconfigure({ url: 'http://localhost:8802/app/settings' });
  const rootLocal = createRoot(container);
  await act(async () => {
    rootLocal.render(React.createElement(AuthorizedDevicesSection, { disabled: false }));
  });
  await flush();
  const addBtnLocal = document.getElementById('host-add-passkey-btn') as HTMLButtonElement | null;
  assert.ok(addBtnLocal);
  assert.equal(addBtnLocal.disabled, false, 'Add Passkey MUST be enabled on http://localhost');
  assert.equal(document.querySelector('[data-testid="host-add-passkey-unavailable-hint"]'), null);
  await act(async () => {
    rootLocal.unmount();
  });

  console.log('P851 UI gates (loopback Pairing QR & 127.0.0.1 Passkey policy) PASS');
} finally {
  globals.fetch = origFetch;
  dom.window.close();
}
process.exit(0);
