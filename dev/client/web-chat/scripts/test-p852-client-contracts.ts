import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const __dirname = dirname(fileURLToPath(import.meta.url));
const webChatDir = resolve(__dirname, '..');

// JSDOM globals so OysterunHostClient can execute directly in vite-node.
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://dash.p852.invalid/app/settings',
});
const mockLocalStorage = dom.window.localStorage;
const globals = globalThis as unknown as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
(dom.window as unknown as Record<string, unknown>).fetch = (...args: Parameters<typeof fetch>) =>
  globalThis.fetch(...args);

const {
  buildOysterunCloudHostPairRequestBody,
  ensureOysterunCloudHostPairing,
} = await import('../src/oysterun/OysterunHostClient');

// ── 1. Finding #2: Execute REAL capacitor-bootstrap/index.html parser & identity/URL helpers ──
{
  const bootstrapHtml = readFileSync(
    resolve(webChatDir, 'capacitor-bootstrap/index.html'),
    'utf8'
  );
  const extractFn = (src: string, startMarker: string, endMarker: string): string => {
    const start = src.indexOf(startMarker);
    assert.ok(start >= 0, `Could not find ${startMarker} in capacitor-bootstrap/index.html`);
    const end = src.indexOf(endMarker, start);
    assert.ok(end > start, `Could not find ${endMarker} after ${startMarker}`);
    return src.slice(start, end);
  };

  const parserBlock = extractFn(
    bootstrapHtml,
    'const OYSTERUN_DOWNLOAD_QR_NOTICE =',
    "if (payload.type === 'oysterun_browser_approval'"
  );
  const identityBlock = extractFn(
    bootstrapHtml,
    'async function loadBootstrapCloudInstallationIdentity(',
    'if (\n                payload.cloudPush'
  );

  const attestCalls: Array<{ key: string }> = [];
  const sandbox = {
    URL,
    ACCOUNT_CLOUD_ORIGIN: 'https://cloud.p852.invalid',
    normalizeHostOrigin: (u: string) => new URL(u).origin,
    window: {
      Capacitor: {
        Plugins: {
          OysterunAppAttest: {
            loadIdentity: async ({ key }: { key: string }) => {
              attestCalls.push({ key });
              return {
                identity: JSON.stringify({
                  installation_id: 'inst-p852-real-01',
                  installation_credential: 'cred-p852-secret-01',
                }),
              };
            },
          },
        },
      },
      localStorage: mockLocalStorage,
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(
    `${parserBlock}\nthrow new Error(NON_OYSTERUN_QR_NOTICE);\n}\n${identityBlock}\n` +
      `globalThis.__testExports = { parseQrPayload, loadBootstrapCloudInstallationIdentity, buildTrustedCloudApiUrl };`,
    sandbox
  );

  const {
    parseQrPayload,
    loadBootstrapCloudInstallationIdentity,
    buildTrustedCloudApiUrl,
  } = (sandbox as unknown as {
    __testExports: {
      parseQrPayload: (raw: string) => {
        kind: string;
        origin: string;
        hostId: string;
        targetKind: string | null;
        cloudPush: {
          host_id: string;
          notification_registration_token: string;
          purpose: string;
          cloud_api_url: string | null;
          cloud_api_stage: string;
          expires_at: string | null;
        } | null;
      };
      loadBootstrapCloudInstallationIdentity: (
        origin: string,
        stage: string
      ) => Promise<{ installation_id: string; installation_credential: string } | null>;
      buildTrustedCloudApiUrl: (path: string, stage: string) => string;
    };
  }).__testExports;

  // Exact Host server.mjs QR payload format:
  const hostQrJson = JSON.stringify({
    version: 2,
    type: 'oysterun_device_pair',
    host_id: 'host-p852-qr-01',
    local_host_id: 'lh-p852-01',
    host_display_name: 'Self-Hosted Studio Mac',
    host_fingerprint: 'fp-abc123',
    host_url: 'https://dash.p852.invalid',
    target_kind: 'self_hosted',
    cloud_push: {
      host_id: 'host-p852-qr-01',
      notification_registration_token: 'p852push_tok_xyz',
      purpose: 'push_only',
      cloud_api_url: 'https://cloud.p852.invalid',
      cloud_api_stage: 'beta',
      expires_at: '2026-12-28T00:00:00Z',
    },
    enrollment_id: 'enr-1',
    enrollment_secret: 'sec-1',
    expires_at: '2026-12-28T00:00:00Z',
  });
  const parsed = parseQrPayload(hostQrJson);
  assert.equal(parsed.kind, 'device_pair');
  assert.equal(parsed.origin, 'https://dash.p852.invalid');
  assert.equal(parsed.targetKind, 'self_hosted');
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.cloudPush)), {
    host_id: 'host-p852-qr-01',
    notification_registration_token: 'p852push_tok_xyz',
    purpose: 'push_only',
    cloud_api_url: 'https://cloud.p852.invalid',
    cloud_api_stage: 'beta',
    expires_at: '2026-12-28T00:00:00Z',
  });

  // Old broken bootstrap_token shape or purpose='managed' in cloud_push is rejected cleanly -> null.
  const brokenQr = JSON.parse(hostQrJson);
  brokenQr.cloud_push = {
    backend_url: 'https://cloud.p852.invalid',
    host_id: 'host-p852-qr-01',
    bootstrap_token: 'legacy-wrong-field',
  };
  assert.equal(parseQrPayload(JSON.stringify(brokenQr)).cloudPush, null);

  const wrongPurposeQr = JSON.parse(hostQrJson);
  wrongPurposeQr.cloud_push.purpose = 'managed';
  assert.equal(parseQrPayload(JSON.stringify(wrongPurposeQr)).cloudPush, null);

  // Real supported OysterunAppAttest.loadIdentity method + stage-aware URL builder:
  const ident = await loadBootstrapCloudInstallationIdentity('https://cloud.p852.invalid', 'beta');
  assert.deepEqual(JSON.parse(JSON.stringify(ident)), {
    installation_id: 'inst-p852-real-01',
    installation_credential: 'cred-p852-secret-01',
  });
  assert.deepEqual(attestCalls, [
    { key: 'oysterun.cloud.installation_identity.v1:beta:https://cloud.p852.invalid' },
  ]);
  assert.equal(
    buildTrustedCloudApiUrl('/api/host-installations/pair', 'beta'),
    'https://cloud.p852.invalid/api/host-installations/pair?oysterun_stage=beta'
  );
  assert.equal(
    buildTrustedCloudApiUrl('/api/host-installations/pair', 'prod'),
    'https://cloud.p852.invalid/api/host-installations/pair'
  );
}

// ── 2. Finding #3: Execute REAL OysterunHostClient Managed upgrade opt-in contract ──
{
  // Unit builder checks
  const defaultBody = buildOysterunCloudHostPairRequestBody({
    hostId: 'h-1',
    notificationRegistrationToken: 'tok-1',
  });
  assert.deepEqual(defaultBody, {
    host_id: 'h-1',
    notification_registration_token: 'tok-1',
    purpose: 'managed',
  });
  assert.equal('allow_upgrade_from_push_only' in defaultBody, false);

  const upgradeBody = buildOysterunCloudHostPairRequestBody({
    hostId: 'h-1',
    notificationRegistrationToken: 'tok-1',
    purpose: 'managed',
    allowUpgradeFromPushOnly: true,
  });
  assert.deepEqual(upgradeBody, {
    host_id: 'h-1',
    notification_registration_token: 'tok-1',
    purpose: 'managed',
    allow_upgrade_from_push_only: true,
  });

  // Live fetch execution against ensureOysterunCloudHostPairing:
  const prevFetch = globalThis.fetch;
  try {
    const requests: Array<{ url: string; method: string; auth?: string; body?: unknown }> = [];
    let currentPairs: Array<{ host_id: string; status: string }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const headers = (init?.headers || {}) as Record<string, string>;
      const parsedBody = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
      requests.push({ url, method, auth: headers.Authorization, body: parsedBody });

      if (url.includes('/api/host-installations?oysterun_stage=beta') && method === 'GET') {
        return new Response(JSON.stringify(currentPairs), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/cloud/notification-bootstrap') && method === 'POST') {
        return new Response(
          JSON.stringify({
            host_id: 'host-upgrade-01',
            notification_registration_token: 'managed-boot-tok-99',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/host-installations/pair?oysterun_stage=beta') && method === 'POST') {
        return new Response(
          JSON.stringify({
            status: 'paired',
            host_id: 'host-upgrade-01',
            installation_id: 'inst-phone-01',
            paired_at: '2026-12-27T12:00:00Z',
            last_seen_at: '2026-12-27T12:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ detail: `Unexpected ${method} ${url}` }), { status: 500 });
    }) as typeof fetch;

    const configuration = {
      host_id: 'host-upgrade-01',
      cloud_api_url: 'https://cloud.p852.invalid',
      cloud_api_stage: 'beta',
    };
    const identity = {
      installation_id: 'inst-phone-01',
      installation_credential: 'inst-cred-01',
    };

    // Case A: Existing paired_push_only + default allowUpgradeFromPushOnly=false -> NEVER silently upgrades!
    currentPairs = [{ host_id: 'host-upgrade-01', status: 'paired_push_only' }];
    requests.length = 0;
    await ensureOysterunCloudHostPairing({ configuration, identity });
    assert.equal(requests.length, 1, 'Default call on paired_push_only must only check GET /api/host-installations');
    assert.equal(requests[0]?.method, 'GET');

    // Case B: Unpaired Host + default allowUpgradeFromPushOnly=false -> sends Managed pair WITHOUT allow_upgrade_from_push_only!
    currentPairs = [];
    requests.length = 0;
    await ensureOysterunCloudHostPairing({ configuration, identity });
    const pairCallB = requests.find((r) => r.url.includes('/api/host-installations/pair'));
    assert.ok(pairCallB, 'Expected POST /api/host-installations/pair');
    assert.equal(pairCallB.auth, 'Bearer inst-cred-01');
    assert.deepEqual(pairCallB.body, {
      host_id: 'host-upgrade-01',
      notification_registration_token: 'managed-boot-tok-99',
      purpose: 'managed',
    });

    // Case C: Existing paired_push_only + explicit allowUpgradeFromPushOnly=true -> sends allow_upgrade_from_push_only: true!
    currentPairs = [{ host_id: 'host-upgrade-01', status: 'paired_push_only' }];
    requests.length = 0;
    await ensureOysterunCloudHostPairing({
      configuration,
      identity,
      allowUpgradeFromPushOnly: true,
    });
    const pairCallC = requests.find((r) => r.url.includes('/api/host-installations/pair'));
    assert.ok(pairCallC, 'Expected POST /api/host-installations/pair for explicit same-phone upgrade');
    assert.equal(pairCallC.auth, 'Bearer inst-cred-01');
    assert.deepEqual(pairCallC.body, {
      host_id: 'host-upgrade-01',
      notification_registration_token: 'managed-boot-tok-99',
      purpose: 'managed',
      allow_upgrade_from_push_only: true,
    });
  } finally {
    globalThis.fetch = prevFetch;
  }
}

dom.window.close();
console.log('test-p852-client-contracts: all executable QR parser + Managed upgrade contract checks passed');
process.exit(0);
