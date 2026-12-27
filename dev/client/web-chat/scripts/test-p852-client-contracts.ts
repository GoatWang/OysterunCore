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

// ONE shared exact-key mock OysterunAppAttest store (matching OysterunAppAttestPlugin.swift exact key lookup).
const exactKeyStore = new Map<string, string>();
const exactKeyAttestPlugin = {
  attest: async ({ challenge }: { challenge: string }) => ({
    app_attest_key_id: `key-${challenge}`,
    attestation_object: 'attest-obj',
  }),
  saveIdentity: async ({ key, identity }: { key: string; identity: string }) => {
    exactKeyStore.set(key, identity);
    return { saved: true };
  },
  loadIdentity: async ({ key }: { key: string }) => ({
    identity: exactKeyStore.has(key) ? exactKeyStore.get(key)! : null,
  }),
};
(dom.window as unknown as Record<string, unknown>).Capacitor = {
  Plugins: { OysterunAppAttest: exactKeyAttestPlugin },
};

const {
  buildOysterunCloudHostPairRequestBody,
  ensureOysterunCloudHostPairing,
  getOysterunCloudInstallationIdentityKey,
  loadOysterunCloudInstallationIdentityFromNative,
  normalizeOysterunCloudApiOrigin,
  normalizeOysterunCloudStage,
  saveOysterunCloudInstallationIdentityToNative,
} = await import('../src/oysterun/OysterunHostClient');

// ── 1. Finding #1/#2 (fix-r3): Producer-to-Consumer Exact-Key Round-Trip + Real QR & Upgrade Blocks ──
{
  const bootstrapHtml = readFileSync(
    resolve(webChatDir, 'capacitor-bootstrap/index.html'),
    'utf8'
  );
  const extractBlock = (src: string, startMarker: string, endMarker: string): string => {
    const start = src.indexOf(startMarker);
    assert.ok(start >= 0, `Could not find ${startMarker} in capacitor-bootstrap/index.html`);
    const end = src.indexOf(endMarker, start);
    assert.ok(end > start, `Could not find ${endMarker} after ${startMarker}`);
    return src.slice(start, end);
  };

  const parserBlock = extractBlock(
    bootstrapHtml,
    'const OYSTERUN_DOWNLOAD_QR_NOTICE =',
    "if (payload.type === 'oysterun_browser_approval'"
  );
  const helpersAndFlowBlock = extractBlock(
    bootstrapHtml,
    'function normalizeBootstrapCloudStage(',
    "setStatus('Opening Oysterun...', 'ok');"
  );

  const bootstrapRequests: Array<{ url: string; method: string; auth?: string; body?: unknown }> = [];
  const diagnostics: Array<{ origin: string; code: string; detail: unknown }> = [];
  let bootstrapCloudPairs: Array<Record<string, unknown>> = [];
  let bootstrapCloudStage = 'prod';

  const mockBootstrapFetch = async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const headers = (init?.headers || {}) as Record<string, string>;
    const body = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
    bootstrapRequests.push({ url, method, auth: headers.Authorization, body });

    if (url.endsWith('/cloud/notification-bootstrap') && method === 'POST') {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          host_id: 'host-p852-qr-01',
          notification_registration_token: `mgr-boot-tok-${bootstrapCloudStage}`,
          cloud_api_stage: bootstrapCloudStage,
        }),
      };
    }
    if (url.includes('/api/host-installations/pair') && method === 'POST') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: (body as { purpose?: string })?.purpose === 'push_only' ? 'paired_push_only' : 'paired',
          host_id: (body as { host_id?: string })?.host_id,
          installation_id: 'inst-p852-real',
          paired_at: '2026-12-27T12:00:00Z',
          last_seen_at: '2026-12-27T12:00:00Z',
        }),
      };
    }
    if (url.includes('/api/host-installations') && method === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => bootstrapCloudPairs,
      };
    }
    return { ok: false, status: 500, json: async () => ({ detail: `Unexpected ${method} ${url}` }) };
  };

  const sandbox = {
    URL,
    ACCOUNT_CLOUD_ORIGIN: 'HTTPS://CLOUD.P852.INVALID/',
    normalizeHostOrigin: (u: string) => new URL(u).origin,
    fetch: mockBootstrapFetch,
    recordCapacitorBootstrapDiagnostic: (origin: string, code: string, detail: unknown) => {
      diagnostics.push({ origin, code, detail });
    },
    window: {
      Capacitor: {
        Plugins: {
          OysterunAppAttest: exactKeyAttestPlugin,
        },
      },
      localStorage: mockLocalStorage,
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(
    `${parserBlock}\nthrow new Error(NON_OYSTERUN_QR_NOTICE);\n}\n` +
      `async function runBootstrapPostEnroll(payload, origin, token) {\n${helpersAndFlowBlock}\n}\n` +
      `globalThis.__testExports = { parseQrPayload, runBootstrapPostEnroll };`,
    sandbox
  );

  const { parseQrPayload, runBootstrapPostEnroll } = (sandbox as unknown as {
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
      runBootstrapPostEnroll: (payload: unknown, origin: string, token: string) => Promise<void>;
    };
  }).__testExports;

  // Verify canonical key + URL/stage normalization across ALL 3 stages (prod, beta, dev):
  assert.equal(normalizeOysterunCloudApiOrigin('HTTPS://CLOUD.P852.INVALID/'), 'https://cloud.p852.invalid');
  assert.equal(normalizeOysterunCloudStage(' BETA '), 'beta');
  assert.equal(normalizeOysterunCloudStage(' DEV '), 'dev');
  assert.equal(normalizeOysterunCloudStage(''), 'prod');

  for (const stage of ['prod', 'beta', 'dev'] as const) {
    exactKeyStore.clear();
    bootstrapRequests.length = 0;
    diagnostics.length = 0;

    // Producer: OysterunHostClient saves identity via OysterunAppAttest.saveIdentity
    // (deliberately using mixed-case/trailing-slash URL & padded stage to prove normalization).
    const producerStageInput = stage === 'prod' ? ' ' : ` ${stage.toUpperCase()} `;
    const producerIdentity = {
      installation_id: `inst-p852-${stage}`,
      installation_credential: `cred-p852-${stage}-secret`,
    };
    const saved = await saveOysterunCloudInstallationIdentityToNative(
      'HTTPS://CLOUD.P852.INVALID/',
      producerStageInput,
      producerIdentity
    );
    assert.equal(saved, true);
    const expectedKey = `oysterun-cloud-installation-identity-v1:${stage}:https://cloud.p852.invalid`;
    assert.equal(
      getOysterunCloudInstallationIdentityKey('https://cloud.p852.invalid/', stage),
      expectedKey
    );
    assert.equal(exactKeyStore.has(expectedKey), true, `Producer must store exact key ${expectedKey}`);
    const loadedByProducer = await loadOysterunCloudInstallationIdentityFromNative(
      'https://cloud.p852.invalid',
      stage
    );
    assert.deepEqual(loadedByProducer, producerIdentity);

    // Consumer: Real capacitor-bootstrap/index.html parses Host QR and executes POST /api/host-installations/pair
    // using the EXACT SAME shared exactKeyStore!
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
        notification_registration_token: `p852push_tok_${stage}`,
        purpose: 'push_only',
        cloud_api_url: 'https://cloud.p852.invalid/',
        cloud_api_stage: stage,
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
      notification_registration_token: `p852push_tok_${stage}`,
      purpose: 'push_only',
      cloud_api_url: 'https://cloud.p852.invalid',
      cloud_api_stage: stage,
      expires_at: '2026-12-28T00:00:00Z',
    });

    await runBootstrapPostEnroll(parsed, parsed.origin, 'dash-tok-1');
    const expectedPairUrl =
      stage === 'prod'
        ? 'https://cloud.p852.invalid/api/host-installations/pair'
        : `https://cloud.p852.invalid/api/host-installations/pair?oysterun_stage=${stage}`;
    assert.equal(
      bootstrapRequests.length,
      1,
      `Consumer (${stage}) must retrieve producer identity and execute pair POST`
    );
    assert.equal(bootstrapRequests[0]?.url, expectedPairUrl);
    assert.equal(bootstrapRequests[0]?.method, 'POST');
    assert.equal(bootstrapRequests[0]?.auth, `Bearer ${producerIdentity.installation_credential}`);
    assert.deepEqual(bootstrapRequests[0]?.body, {
      host_id: 'host-p852-qr-01',
      notification_registration_token: `p852push_tok_${stage}`,
      purpose: 'push_only',
    });
    assert.deepEqual(diagnostics, []);

    // Managed Tunnel QR scan on the SAME phone consuming REAL GET /api/host-installations payload
    // ({ status: "paired_push_only", managed_access_authorized: false }) -> explicit upgrade POST!
    bootstrapRequests.length = 0;
    bootstrapCloudStage = stage;
    bootstrapCloudPairs = [
      {
        host_id: 'host-p852-qr-01',
        installation_id: producerIdentity.installation_id,
        status: 'paired_push_only',
        managed_access_authorized: false,
        paired_at: '2026-12-27T11:00:00Z',
        last_seen_at: '2026-12-27T11:00:00Z',
      },
    ];
    const managedQrPayload = {
      kind: 'device_pair',
      origin: 'https://h-host-p852-qr-01.tunnel.oysterun.com',
      hostId: 'host-p852-qr-01',
      targetKind: 'managed_tunnel',
      cloudPush: null,
    };
    await runBootstrapPostEnroll(managedQrPayload, managedQrPayload.origin, 'dash-tok-mgr');
    const upgPost = bootstrapRequests.find((r) => r.url.includes('/api/host-installations/pair'));
    assert.ok(upgPost, `Managed QR (${stage}) must fire explicit same-phone upgrade POST`);
    assert.equal(upgPost.url, expectedPairUrl);
    assert.equal(upgPost.auth, `Bearer ${producerIdentity.installation_credential}`);
    assert.deepEqual(upgPost.body, {
      host_id: 'host-p852-qr-01',
      notification_registration_token: `mgr-boot-tok-${stage}`,
      purpose: 'managed',
      allow_upgrade_from_push_only: true,
    });
    assert.deepEqual(diagnostics, []);
  }

  // Invalid / legacy cloud_push shapes still fail closed -> null:
  const brokenQr = {
    version: 2,
    type: 'oysterun_device_pair',
    host_id: 'host-p852-qr-01',
    host_url: 'https://dash.p852.invalid',
    target_kind: 'self_hosted',
    enrollment_id: 'enr-1',
    enrollment_secret: 'sec-1',
    cloud_push: {
      backend_url: 'https://cloud.p852.invalid',
      host_id: 'host-p852-qr-01',
      bootstrap_token: 'legacy-wrong-field',
    },
  };
  assert.equal(parseQrPayload(JSON.stringify(brokenQr)).cloudPush, null);

  const wrongPurposeQr = {
    ...brokenQr,
    cloud_push: {
      host_id: 'host-p852-qr-01',
      notification_registration_token: 'p852push_tok_bad',
      purpose: 'managed',
    },
  };
  assert.equal(parseQrPayload(JSON.stringify(wrongPurposeQr)).cloudPush, null);
}

// ── 2. Finding #3 (fix-r3): Execute REAL OysterunHostClient Managed upgrade opt-in contract ──
{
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

  // Live fetch execution against ensureOysterunCloudHostPairing consuming REAL Cloud listing shape:
  const prevFetch = globalThis.fetch;
  try {
    const requests: Array<{ url: string; method: string; auth?: string; body?: unknown }> = [];
    let currentPairs: Array<{
      host_id: string;
      installation_id: string;
      status: string;
      managed_access_authorized: boolean;
      paired_at: string;
      last_seen_at: string;
    }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const headers = (init?.headers || {}) as Record<string, string>;
      const parsedBody =
        typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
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
      return new Response(JSON.stringify({ detail: `Unexpected ${method} ${url}` }), {
        status: 500,
      });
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

    // Case A: Existing paired_push_only (managed_access_authorized: false) + default allowUpgradeFromPushOnly=false
    //         -> NEVER silently upgrades!
    currentPairs = [
      {
        host_id: 'host-upgrade-01',
        installation_id: 'inst-phone-01',
        status: 'paired_push_only',
        managed_access_authorized: false,
        paired_at: '2026-12-27T11:00:00Z',
        last_seen_at: '2026-12-27T11:00:00Z',
      },
    ];
    requests.length = 0;
    await ensureOysterunCloudHostPairing({ configuration, identity });
    assert.equal(
      requests.length,
      1,
      'Default call on paired_push_only must only check GET /api/host-installations'
    );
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

    // Case C: Existing paired_push_only (managed_access_authorized: false) + explicit allowUpgradeFromPushOnly=true
    //         -> sends allow_upgrade_from_push_only: true!
    currentPairs = [
      {
        host_id: 'host-upgrade-01',
        installation_id: 'inst-phone-01',
        status: 'paired_push_only',
        managed_access_authorized: false,
        paired_at: '2026-12-27T11:00:00Z',
        last_seen_at: '2026-12-27T11:00:00Z',
      },
    ];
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
console.log(
  'test-p852-client-contracts: all producer-to-consumer exact-key + real GET /api/host-installations upgrade checks passed'
);
process.exit(0);
