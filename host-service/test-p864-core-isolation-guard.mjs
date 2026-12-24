// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BLOCKED_PROD_IPS_ENV,
  BLOCKED_PRODUCTION_IP_DIGESTS,
  CloudIsolationGuardError,
  EXPECTED_CLOUD_URL_ENV,
  PRODUCTION_CLOUD_ORIGIN,
  assertCloudDestinationSafe,
  assertExpectedCloudOrigin,
  assertIceServerUrlsAllowed,
  assertIceServerUrlsSafe,
  assertManualTurnTargetAllowed,
  isStrictNonProductionIsolationActive,
  resolveManagedTunnelEndpointConfig,
} from "./connectivity/cloud-isolation-guard.mjs";
import { resolveCloudBackendUrl, getConfigValue } from "./config.mjs";
import { buildServiceRenderBundle } from "./lifecycle-service-render-bundle.mjs";
import {
  assertServiceMigrationInvariants,
  extractNonProductionServiceIsolation,
  renderServiceDefinition,
} from "./service-definition-migration.mjs";
import { loadProviderCompatList } from "./provider-compat-list.mjs";
import { FrpAgent } from "./frp-agent.mjs";
import { ManagedWebRtcSignalingService } from "./connectivity/webrtc-signaling-service.mjs";
import { startHostAccountBinding } from "./host-account-binding.mjs";
import {
  BROWSER_BLOCKED_PRODUCTION_IP_DIGESTS,
  ManagedHostBrowserConnection,
  assertBrowserIceServersAllowed,
  validateManagedWebRtcConfiguration,
} from "../dev/client/connectivity/managed-host-browser.mjs";
import { BLOCKED_DIGESTS } from "../tool_scripts/check_oysteruncore_boundary.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

// RFC 5737 TEST-NET-3 synthetic IPs registered via OYSTERUN_BLOCKED_PROD_IPS in
// tests so public OysterunCore contains zero plaintext production IP addresses.
const SYNTHETIC_BLOCKED_CLOUD_IP = "203.0.113.51";
const SYNTHETIC_BLOCKED_RELAY_IP = "203.0.113.84";

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withEnv(t, overrides) {
  const prev = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

test("P864 parity: Host Node and Browser/WKWebView IP blocklists include every blocked production IP digest from check_oysteruncore_boundary", () => {
  for (const digest of BLOCKED_DIGESTS.ip) {
    assert.ok(
      BLOCKED_PRODUCTION_IP_DIGESTS.includes(digest),
      `cloud-isolation-guard missing blocked production IP digest ${digest}`
    );
    assert.ok(
      BROWSER_BLOCKED_PRODUCTION_IP_DIGESTS.includes(digest),
      `managed-host-browser missing blocked production IP digest ${digest}`
    );
  }
});

test("P864 #17 (c-14): OYSTERUN_EXPECTED_CLOUD_URL fails closed before first I/O on missing cloud_identity, host.json-only mismatch, /api/provider-compat, and DNS prod IP", async (t) => {
  const dir = makeTempDir(t, "p864-c14-");
  writeFileSync(
    join(dir, "host.json"),
    JSON.stringify({ backend_url: "https://rehearsal-cloud.example" }),
    "utf8"
  );
  withEnv(t, {
    OYSTERUN_CONFIG_DIR: dir,
    OYSTERUN_BACKEND_URL: undefined,
    [EXPECTED_CLOUD_URL_ENV]: "https://rehearsal-cloud.example",
    [BLOCKED_PROD_IPS_ENV]: `${SYNTHETIC_BLOCKED_CLOUD_IP},${SYNTHETIC_BLOCKED_RELAY_IP}`,
  });

  // 1. resolveCloudBackendUrl() without cloud_identity.json falls back to api.oysterun.com -> MUST FAIL CLOSED!
  assert.throws(
    () => resolveCloudBackendUrl(),
    (err) => err instanceof CloudIsolationGuardError && err.code === "cloud_origin_mismatch"
  );

  // 2. /api/provider-compat MUST fail closed BEFORE calling fetchList on origin mismatch.
  let fetchCalled = 0;
  await assert.rejects(
    loadProviderCompatList({
      url: "https://api.oysterun.com/api/provider-compat",
      stage: "prod",
      cacheFile: join(dir, "compat.json"),
      fetchList: async () => {
        fetchCalled += 1;
        throw new Error("fetchList must not be called");
      },
    }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "cloud_origin_mismatch"
  );
  assert.equal(fetchCalled, 0, "Zero external I/O allowed on origin mismatch");

  // 3. DNS resolving to blocked production Cloud or Relay IPs MUST fail closed BEFORE fetchList!
  for (const blockedIp of [SYNTHETIC_BLOCKED_CLOUD_IP, SYNTHETIC_BLOCKED_RELAY_IP]) {
    await assert.rejects(
      loadProviderCompatList({
        url: "https://rehearsal-cloud.example/api/provider-compat",
        stage: "prod",
        cacheFile: join(dir, "compat.json"),
        lookupFn: async () => [{ address: blockedIp, family: 4 }],
        fetchList: async () => {
          fetchCalled += 1;
          throw new Error("fetchList must not be called");
        },
      }),
      (err) => err instanceof CloudIsolationGuardError && err.code === "cloud_dns_resolved_to_production_ip"
    );
  }
  assert.equal(fetchCalled, 0, "Zero external I/O allowed when DNS resolves to prod IP");

  // 4. /v1/account/bind-code fails closed before fetchFn when expected origin mismatches.
  await assert.rejects(
    startHostAccountBinding({
      returnOrigin: "http://127.0.0.1:8802",
      fetchFn: async () => {
        fetchCalled += 1;
        throw new Error("fetchFn must not be called");
      },
    }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "cloud_origin_mismatch"
  );
  assert.equal(fetchCalled, 0);

  // 5. Matching OYSTERUN_BACKEND_URL with non-prod DNS IP passes cleanly!
  process.env.OYSTERUN_BACKEND_URL = "https://rehearsal-cloud.example";
  assert.equal(resolveCloudBackendUrl(), "https://rehearsal-cloud.example");
  const safe = await assertCloudDestinationSafe({
    url: "https://rehearsal-cloud.example/api/device/register",
    effectiveBackendUrl: "https://rehearsal-cloud.example",
    lookupFn: async () => [{ address: "198.51.100.42", family: 4 }],
  });
  assert.equal(safe.isolated, true);
});

test("P864 #10 & #18: non-production Cloud refuses silent prod Managed/STUN/TURN fallbacks and blocks prod TURN/STUN before caching or automatic WebRTC ICE (Host Node + Browser)", async (t) => {
  withEnv(t, {
    [EXPECTED_CLOUD_URL_ENV]: "https://rehearsal-cloud.example",
    [BLOCKED_PROD_IPS_ENV]: `${SYNTHETIC_BLOCKED_CLOUD_IP},${SYNTHETIC_BLOCKED_RELAY_IP}`,
  });

  // 1. resolveManagedTunnelEndpointConfig never falls back to tunnel.oysterun.com on non-prod Cloud.
  const nonProdEndpoints = resolveManagedTunnelEndpointConfig({
    backendUrl: "https://rehearsal-cloud.example",
    backendStage: "prod",
  });
  assert.equal(nonProdEndpoints.strictNonProduction, true);
  assert.equal(nonProdEndpoints.bootstrapHost, null);
  assert.equal(nonProdEndpoints.managedDomain, null);

  assert.throws(
    () =>
      resolveManagedTunnelEndpointConfig({
        backendUrl: "https://rehearsal-cloud.example",
        bootstrapHost: "bootstrap.tunnel.oysterun.com",
      }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "production_relay_destination_forbidden"
  );
  assert.throws(
    () =>
      resolveManagedTunnelEndpointConfig({
        backendUrl: "https://rehearsal-cloud.example",
        managedDomain: SYNTHETIC_BLOCKED_RELAY_IP,
      }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "production_relay_destination_forbidden"
  );

  // 2. FrpAgent refuses prod endpoints and refuses _ensureAuthority without explicit non-prod endpoints.
  assert.throws(
    () =>
      new FrpAgent({
        deviceId: "h-nonprod000001",
        backendUrl: "https://rehearsal-cloud.example",
        localPort: 8802,
        deviceToken: "tok",
        bootstrapHost: "bootstrap.tunnel.oysterun.com",
        managedDomain: "rehearsal.example",
      }),
    (err) => err instanceof CloudIsolationGuardError
  );
  const isolatedFrp = new FrpAgent({
    deviceId: "h-nonprod000001",
    backendUrl: "https://rehearsal-cloud.example",
    localPort: 8802,
    deviceToken: "tok",
  });
  assert.equal(isolatedFrp.bootstrapHost, null);
  assert.equal(isolatedFrp.managedDomain, null);
  await assert.rejects(
    isolatedFrp._ensureAuthority(),
    (err) => err instanceof CloudIsolationGuardError && err.code === "non_prod_managed_tunnel_endpoints_required"
  );

  // 3. Host Node ManagedWebRtcSignalingService on non-prod Cloud:
  //    - Does NOT default stunHostname to stun.tunnel.oysterun.com.
  //    - Blocks Cloud-returned prod TURN/STUN URLs BEFORE caching turnCache or building ICE config!
  const webrtcService = new ManagedWebRtcSignalingService({
    backendUrl: "https://rehearsal-cloud.example",
    backendStage: "prod",
    deviceId: "h-nonprod000001",
    deviceToken: "tok",
    loopbackOrigin: "http://127.0.0.1:8802",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    dnsLookupFn: async () => [{ address: "198.51.100.42", family: 4 }],
    fetchImpl: async () =>
      Response.json({
        urls: [
          "turn:turn.tunnel.oysterun.com:3478?transport=udp",
          `turns:${SYNTHETIC_BLOCKED_RELAY_IP}:443?transport=tcp`,
        ],
        username: "u",
        credential: "p",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
  });
  assert.equal(webrtcService.stunHostname, null, "Must not silently default to stun.tunnel.oysterun.com");
  await assert.rejects(
    webrtcService.getIceConfiguration(),
    (err) => err instanceof CloudIsolationGuardError && err.code === "production_ice_destination_forbidden"
  );
  assert.equal(webrtcService.turnCache, null, "Forbidden prod TURN credential must NOT be cached");

  // Also rejects blocked IP in assertIceServerUrlsAllowed.
  assert.throws(
    () =>
      assertIceServerUrlsAllowed({
        urls: [`turn:${SYNTHETIC_BLOCKED_CLOUD_IP}:3478?transport=udp`],
        backendUrl: "http://127.0.0.1:18080",
      }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "production_ice_destination_forbidden"
  );

  // 4. Browser / WKWebView validateManagedWebRtcConfiguration blocks prod STUN/TURN before RTCPeerConnection!
  for (const badUrl of [
    "stun:stun.tunnel.oysterun.com:3478",
    "turn:turn.tunnel.oysterun.com:3478?transport=udp",
  ]) {
    assert.throws(
      () =>
        validateManagedWebRtcConfiguration(
          {
            status: "managed_webrtc_available",
            transport_contract: "oysterun.managed_webrtc.v1",
            transport_protocol_version: 1,
            ice_servers: [{ urls: [badUrl] }],
          },
          { origin: "https://h-rehearsal0001.rehearsal.example" }
        ),
      (err) => err.code === "production_ice_destination_forbidden",
      `Browser must block ${badUrl} on non-production origin`
    );
  }
  assert.throws(
    () =>
      assertBrowserIceServersAllowed(
        [{ urls: [`turns:${SYNTHETIC_BLOCKED_RELAY_IP}:443?transport=tcp`] }],
        {
          origin: "https://h-rehearsal0001.rehearsal.example",
          extraBlockedIps: [SYNTHETIC_BLOCKED_RELAY_IP],
        }
      ),
    (err) => err.code === "production_ice_destination_forbidden"
  );
  // Valid isolated non-prod ICE servers pass on non-prod origin.
  assert.doesNotThrow(() =>
    assertBrowserIceServersAllowed(
      [{ urls: ["stun:stun.rehearsal.example:3478", "turn:127.0.0.1:3478?transport=udp"] }],
      { origin: "https://h-rehearsal0001.rehearsal.example", managedDomain: "rehearsal.example" }
    )
  );
});

test("P864 #9 & #13: authorized production https://api.oysterun.com and offline *.invalid / loopback unit fixtures remain unaffected", (t) => {
  const dir = makeTempDir(t, "p864-prod-ok-");
  withEnv(t, {
    OYSTERUN_CONFIG_DIR: dir,
    OYSTERUN_BACKEND_URL: undefined,
    [EXPECTED_CLOUD_URL_ENV]: undefined,
  });

  // #9: Ordinary production user (including approved stage variants prod/beta/dev on https://api.oysterun.com)
  // has zero behavior change and no new setting required.
  assert.equal(resolveCloudBackendUrl(), PRODUCTION_CLOUD_ORIGIN);
  for (const stage of ["prod", "beta", "dev"]) {
    assert.equal(
      isStrictNonProductionIsolationActive({
        backendUrl: PRODUCTION_CLOUD_ORIGIN,
        backendStage: stage,
      }),
      false,
      `Approved prod Cloud origin with stage=${stage} must remain allowed`
    );
    const prodStageEndpoints = resolveManagedTunnelEndpointConfig({
      backendUrl: PRODUCTION_CLOUD_ORIGIN,
      backendStage: stage,
    });
    assert.equal(prodStageEndpoints.bootstrapHost, "bootstrap.tunnel.oysterun.com");
    assert.equal(prodStageEndpoints.managedDomain, "tunnel.oysterun.com");
  }
  // Origin-driven: non-prod Cloud origin with backendStage="prod" MUST still activate strict isolation!
  assert.equal(
    isStrictNonProductionIsolationActive({
      backendUrl: "https://rehearsal-cloud.example",
      backendStage: "prod",
    }),
    true
  );

  // Browser on authorized prod Host allows prod STUN/TURN.
  assert.doesNotThrow(() =>
    assertBrowserIceServersAllowed(
      [{ urls: ["stun:stun.tunnel.oysterun.com:3478", "turn:turn.tunnel.oysterun.com:3478?transport=udp"] }],
      { origin: "https://h-authorized001.tunnel.oysterun.com", managedDomain: "tunnel.oysterun.com" }
    )
  );

  // #13: Offline RFC 2606 *.invalid unit fixtures and loopback prod-stage unit fixtures stay supported.
  assert.equal(
    isStrictNonProductionIsolationActive({ backendUrl: "https://cloud.invalid", backendStage: "prod" }),
    false
  );
  const loopbackFixtureEndpoints = resolveManagedTunnelEndpointConfig({
    backendUrl: "http://127.0.0.1:18080",
    backendStage: "prod",
  });
  assert.equal(loopbackFixtureEndpoints.strictNonProduction, false);
  // Explicit OYSTERUN_EXPECTED_CLOUD_URL on loopback enforces strict isolation!
  const loopbackIsolated = assertExpectedCloudOrigin({
    effectiveBackendUrl: "http://127.0.0.1:18080",
    expectedCloudOrigin: "http://127.0.0.1:18080",
  });
  assert.equal(loopbackIsolated.isolated, true);
});

test("P864 #14: manual-p037-turn-data-plane.mjs removes prod fallbacks and fails closed on missing or prod targets", async (t) => {
  withEnv(t, {
    [BLOCKED_PROD_IPS_ENV]: `${SYNTHETIC_BLOCKED_CLOUD_IP},${SYNTHETIC_BLOCKED_RELAY_IP}`,
  });
  await assert.rejects(
    assertManualTurnTargetAllowed({ turnHost: "" }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "manual_turn_host_required"
  );
  for (const target of [
    "turn.tunnel.oysterun.com",
    "stun.tunnel.oysterun.com",
    "tunnel.oysterun.com",
    SYNTHETIC_BLOCKED_RELAY_IP,
    SYNTHETIC_BLOCKED_CLOUD_IP,
  ]) {
    await assert.rejects(
      assertManualTurnTargetAllowed({ turnHost: target }),
      (err) => err instanceof CloudIsolationGuardError && err.code === "production_turn_target_forbidden"
    );
  }
  await assert.rejects(
    assertManualTurnTargetAllowed({
      turnHost: "alias.rehearsal.example",
      lookupFn: async () => [{ address: SYNTHETIC_BLOCKED_RELAY_IP, family: 4 }],
    }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "production_turn_target_forbidden"
  );
  const ok = await assertManualTurnTargetAllowed({ turnHost: "127.0.0.1" });
  assert.equal(ok.turnHost, "127.0.0.1");

  const scriptPath = join(repoRoot, "host-service/manual-p037-turn-data-plane.mjs");
  const runManual = (envOverrides) =>
    new Promise((resolveRun) => {
      execFile(
        process.execPath,
        [scriptPath],
        {
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            ...envOverrides,
          },
          timeout: 10_000,
        },
        (error, stdout, stderr) => {
          resolveRun({ code: error ? error.code ?? 1 : 0, stdout, stderr });
        }
      );
    });

  const missingResult = await runManual({});
  assert.notEqual(missingResult.code, 0, "Missing OYSTERUN_P037_TURN_HOST must fail closed");
  assert.match(missingResult.stderr, /OYSTERUN_P037_TURN_HOST/);

  const prodResult = await runManual({ OYSTERUN_P037_TURN_HOST: "turn.tunnel.oysterun.com" });
  assert.notEqual(prodResult.code, 0, "Targeting turn.tunnel.oysterun.com must fail closed");
  assert.match(prodResult.stderr, /production_turn_target_forbidden|forbidden/i);
});

test("P864 #17 live Host process startup: server.mjs fails closed before first I/O or listen when OYSTERUN_EXPECTED_CLOUD_URL mismatches effective Cloud URL", async (t) => {
  const dir = makeTempDir(t, "p864-host-boot-mismatch-");
  const serverPath = join(repoRoot, "host-service/server.mjs");
  const result = await new Promise((resolveRun) => {
    execFile(
      process.execPath,
      [serverPath],
      {
        cwd: join(repoRoot, "host-service"),
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          OYSTERUN_CONFIG_DIR: dir,
          OYSTERUN_REPO_ROOT: repoRoot,
          OYSTERUN_BOUNDARY_TEST: "1",
          [EXPECTED_CLOUD_URL_ENV]: "http://127.0.0.1:19999",
        },
        timeout: 10_000,
      },
      (error, stdout, stderr) => {
        resolveRun({ code: error ? error.code ?? 1 : 0, stdout, stderr });
      }
    );
  });
  assert.notEqual(result.code, 0, "Host server.mjs must exit non-zero before listening on Cloud origin mismatch");
  assert.match(result.stderr, /cloud_origin_mismatch|OYSTERUN_EXPECTED_CLOUD_URL/i);
  assert.doesNotMatch(result.stdout, /Listening on http:\/\/localhost:/i);
});

test("P864 #10/#17/#18 upstream DNS & unverifiable ICE target enforcement before turnCache, browser handoff, and Node peer", async (t) => {
  withEnv(t, {
    [EXPECTED_CLOUD_URL_ENV]: "https://rehearsal-cloud.example",
    [BLOCKED_PROD_IPS_ENV]: `${SYNTHETIC_BLOCKED_CLOUD_IP},${SYNTHETIC_BLOCKED_RELAY_IP}`,
  });

  // 1. Unparseable / empty ICE entries fail closed (never skipped) in strict non-prod context.
  assert.throws(
    () =>
      assertIceServerUrlsAllowed({
        urls: ["not-a-valid-ice-entry"],
        backendUrl: "https://rehearsal-cloud.example",
      }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "unverifiable_ice_destination"
  );
  assert.throws(
    () =>
      assertIceServerUrlsAllowed({
        servers: [{ urls: [] }],
        backendUrl: "https://rehearsal-cloud.example",
      }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "unverifiable_ice_destination"
  );

  // 2. Host getIceConfiguration() resolves ICE hostnames via DNS and blocks prod-IP aliases BEFORE turnCache.
  const aliasToProdTurnService = new ManagedWebRtcSignalingService({
    backendUrl: "https://rehearsal-cloud.example",
    backendStage: "prod",
    deviceId: "h-nonprod000002",
    deviceToken: "tok",
    loopbackOrigin: "http://127.0.0.1:8802",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    dnsLookupFn: async (hostname) => {
      if (hostname === "rehearsal-cloud.example") return [{ address: "198.51.100.42", family: 4 }];
      if (hostname === "sneaky-alias.rehearsal.example") return [{ address: SYNTHETIC_BLOCKED_RELAY_IP, family: 4 }];
      throw new Error(`ENOTFOUND ${hostname}`);
    },
    fetchImpl: async () =>
      Response.json({
        urls: ["turn:sneaky-alias.rehearsal.example:3478?transport=udp"],
        username: "u",
        credential: "p",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
  });
  await assert.rejects(
    aliasToProdTurnService.getIceConfiguration(),
    (err) => err instanceof CloudIsolationGuardError && err.code === "production_ice_destination_forbidden"
  );
  assert.equal(aliasToProdTurnService.turnCache, null, "DNS-resolved prod IP alias must NOT enter turnCache");

  // 3. Unresolvable DNS for ICE host fails closed in strict mode BEFORE turnCache.
  const unresolvableTurnService = new ManagedWebRtcSignalingService({
    backendUrl: "https://rehearsal-cloud.example",
    backendStage: "prod",
    deviceId: "h-nonprod000003",
    deviceToken: "tok",
    loopbackOrigin: "http://127.0.0.1:8802",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    dnsLookupFn: async (hostname) => {
      if (hostname === "rehearsal-cloud.example") return [{ address: "198.51.100.42", family: 4 }];
      return [];
    },
    fetchImpl: async () =>
      Response.json({
        urls: ["turn:unverifiable.rehearsal.example:3478?transport=udp"],
        username: "u",
        credential: "p",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
  });
  await assert.rejects(
    unresolvableTurnService.getIceConfiguration(),
    (err) => err instanceof CloudIsolationGuardError && err.code === "unverifiable_ice_destination"
  );
  assert.equal(unresolvableTurnService.turnCache, null);

  // 4. browserConfiguration() blocks DNS-resolved prod IP override BEFORE browser/WKWebView handoff.
  const browserHandoffService = new ManagedWebRtcSignalingService({
    backendUrl: "https://rehearsal-cloud.example",
    backendStage: "prod",
    deviceId: "h-nonprod000004",
    deviceToken: "tok",
    loopbackOrigin: "http://127.0.0.1:8802",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    browserIceServersOverride: [{ urls: ["turn:sneaky-browser.rehearsal.example:3478?transport=udp"] }],
    dnsLookupFn: async (hostname) => {
      if (hostname === "rehearsal-cloud.example") return [{ address: "198.51.100.42", family: 4 }];
      if (hostname === "sneaky-browser.rehearsal.example") return [{ address: SYNTHETIC_BLOCKED_RELAY_IP, family: 4 }];
      return [{ address: "198.51.100.55", family: 4 }];
    },
    fetchImpl: async (url) => {
      if (String(url).includes("/quota")) {
        return Response.json({
          host_id: "h-nonprod000004",
          managed_hostname: "h-nonprod000004.rehearsal.example",
          period_start: "2026-12-01T00:00:00Z",
          state: "normal",
          relay_egress_bytes: 0,
          monthly_limit_bytes: 1_000_000,
          warning_threshold_bytes: 800_000,
          percent_used: 0,
          residual_turn_credential_max_seconds: 3600,
          bootstrap_relay_allowed: true,
          turn_credential_allowed: false,
          stun_direct_allowed: true,
          explicit_direct_allowed: true,
          transport_policy: {
            schema_version: "oysterun.connectivity.transport_policy.v1",
            rollout_mode: "public",
            rollout_cohort: "public",
            bootstrap_enabled: true,
            webrtc_enabled: true,
            turn_enabled: false,
            protocol_min_version: 1,
            protocol_max_version: 1,
          },
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });
  await assert.rejects(
    browserHandoffService.browserConfiguration(),
    (err) => err instanceof CloudIsolationGuardError && err.code === "production_ice_destination_forbidden"
  );

  // 5. Node peer ICE check blocks DNS-resolved prod IP alias & unparseable entry BEFORE peer creation.
  await assert.rejects(
    assertIceServerUrlsSafe({
      servers: [{ hostname: "node-sneaky.rehearsal.example", port: 3478 }],
      backendUrl: "https://rehearsal-cloud.example",
      lookupFn: async () => [{ address: SYNTHETIC_BLOCKED_RELAY_IP, family: 4 }],
      source: "node_webrtc_peer",
    }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "production_ice_destination_forbidden"
  );
  await assert.rejects(
    assertIceServerUrlsSafe({
      servers: [{ urls: [""] }],
      backendUrl: "https://rehearsal-cloud.example",
      lookupFn: async () => [{ address: "198.51.100.42", family: 4 }],
      source: "node_webrtc_peer",
    }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "unverifiable_ice_destination"
  );
});

test("P864 #18 real ManagedHostBrowserConnection consumer under production-format origin + local proxy blocks prod & unverifiable ICE before RTCPeerConnection without test-only args", async (t) => {
  let proxyIceServers = [{ urls: ["stun:stun.tunnel.oysterun.com:3478"] }];
  let proxyNonProdFlag = false;
  let proxyHits = 0;

  const localProxy = createServer((req, res) => {
    proxyHits += 1;
    if (req.url === "/connectivity/webrtc/configuration") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "managed_webrtc_available",
          host_id: "h-rehearsalproxy1",
          transport_contract: "oysterun.managed_webrtc.v1",
          transport_protocol_version: 1,
          supported_transport_protocol_versions: [1],
          ice_transport_policy: "all",
          non_production_isolation: proxyNonProdFlag,
          ice_servers: proxyIceServers,
        })
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
  await new Promise((resolveListen) => localProxy.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => localProxy.close(resolveClose)));
  const proxyOrigin = `http://127.0.0.1:${localProxy.address().port}`;

  // Install minimal realistic browser DOM + localStorage + RTCPeerConnection spy matching server.mjs <script> tags.
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const prevRtc = globalThis.RTCPeerConnection;
  const prevLocalStorage = globalThis.localStorage;
  let domTags = {};
  let rtcConstructorCalls = 0;

  globalThis.localStorage = {
    getItem: (key) => (key === "oysterun_token" ? "synth-dash-token-p864" : null),
    setItem() {},
    removeItem() {},
  };
  globalThis.document = {
    visibilityState: "visible",
    getElementById: (id) =>
      Object.prototype.hasOwnProperty.call(domTags, id)
        ? { textContent: JSON.stringify(domTags[id]) }
        : null,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = {
    location: { origin: "https://h-rehearsalproxy1.tunnel.oysterun.com", hostname: "h-rehearsalproxy1.tunnel.oysterun.com" },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.RTCPeerConnection = class SpyRTCPeerConnection {
    constructor(cfg) {
      rtcConstructorCalls += 1;
      this.cfg = cfg;
      throw new Error("spy_rtc_reached");
    }
  };
  t.after(() => {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevRtc === undefined) delete globalThis.RTCPeerConnection;
    else globalThis.RTCPeerConnection = prevRtc;
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;
  });

  // Proxied fetch routes production-format origin to our local loopback proxy — zero outbound to production!
  const proxiedFetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input.url;
    const parsed = new URL(rawUrl);
    assert.equal(parsed.origin, "https://h-rehearsalproxy1.tunnel.oysterun.com");
    return await fetch(`${proxyOrigin}${parsed.pathname}${parsed.search}`, init);
  };

  // Case A: Production-format origin with Host-injected non-prod cloud_api_url (NO test-only argument!).
  domTags = {
    "host-managed-domain-json": "tunnel.oysterun.com",
    "host-cloud-api-url-json": "https://rehearsal-cloud.example",
    "host-expected-cloud-url-json": "https://rehearsal-cloud.example",
  };
  proxyIceServers = [{ urls: ["stun:stun.tunnel.oysterun.com:3478"] }];
  proxyNonProdFlag = false;
  rtcConstructorCalls = 0;

  const connProdIce = new ManagedHostBrowserConnection({
    origin: "https://h-rehearsalproxy1.tunnel.oysterun.com",
    fetchImpl: proxiedFetch,
  });
  await assert.rejects(
    connProdIce.connectWebRtc({ lifecycleReason: "test_rehearsal" }),
    (err) =>
      (err?.code === "production_ice_destination_forbidden" ||
        err?.code === "managed_webrtc_configuration_invalid") &&
      /Blocked production STUN\/TURN destination/i.test(String(err?.message || ""))
  );
  assert.equal(rtcConstructorCalls, 0, "RTCPeerConnection must NEVER be constructed for prod ICE on proxied non-prod Host");
  assert.ok(proxyHits >= 1, "Must have exercised real configuration fetch through local proxy");
  connProdIce.close();

  // Case B: Unparseable ICE URL in strict non-prod context also rejected before RTCPeerConnection.
  proxyIceServers = [{ urls: ["not-a-valid-ice"] }];
  rtcConstructorCalls = 0;
  const connBadIce = new ManagedHostBrowserConnection({
    origin: "https://h-rehearsalproxy1.tunnel.oysterun.com",
    fetchImpl: proxiedFetch,
  });
  await assert.rejects(
    connBadIce.connectWebRtc({ lifecycleReason: "test_bad_ice" }),
    (err) =>
      (err?.code === "unverifiable_ice_destination" ||
        err?.code === "managed_webrtc_configuration_invalid") &&
      /Blocked unverifiable or malformed STUN\/TURN URL/i.test(String(err?.message || ""))
  );
  assert.equal(rtcConstructorCalls, 0, "RTCPeerConnection must NEVER be constructed for unverifiable ICE URL");
  connBadIce.close();

  // Case C: Ordinary production Host (host-cloud-api-url-json=https://api.oysterun.com, expected=null, non_production_isolation=false)
  // reaches RTCPeerConnection cleanly (P864 #9 preserved!).
  domTags = {
    "host-managed-domain-json": "tunnel.oysterun.com",
    "host-cloud-api-url-json": "https://api.oysterun.com",
    "host-expected-cloud-url-json": null,
  };
  proxyIceServers = [{ urls: ["stun:stun.tunnel.oysterun.com:3478"] }];
  proxyNonProdFlag = false;
  rtcConstructorCalls = 0;
  const connProdAllowed = new ManagedHostBrowserConnection({
    origin: "https://h-rehearsalproxy1.tunnel.oysterun.com",
    fetchImpl: proxiedFetch,
  });
  await assert.rejects(
    connProdAllowed.connectWebRtc({ lifecycleReason: "test_prod_ok" }),
    /spy_rtc_reached/
  );
  assert.equal(rtcConstructorCalls, 1, "Ordinary production Host must reach RTCPeerConnection cleanly");
  connProdAllowed.close();
});

test("P864 X1: resolveCloudBackendUrl and getConfigValue reject persisted cloud_identity/config mismatch even when OYSTERUN_BACKEND_URL matches OYSTERUN_EXPECTED_CLOUD_URL", (t) => {
  const dir = makeTempDir(t, "p864-x1-persisted-");
  mkdirSync(join(dir, "config"), { recursive: true });
  mkdirSync(join(dir, "credentials"), { recursive: true });

  withEnv(t, {
    OYSTERUN_CONFIG_DIR: dir,
    OYSTERUN_BACKEND_URL: "http://127.0.0.1:19612",
    [EXPECTED_CLOUD_URL_ENV]: "http://127.0.0.1:19612",
  });

  // 1. Clean fresh dir (no persisted mismatch): succeeds!
  assert.equal(resolveCloudBackendUrl(), "http://127.0.0.1:19612");
  assert.equal(getConfigValue("backend_url", "OYSTERUN_BACKEND_URL"), "http://127.0.0.1:19612");

  // 2. Persisted credentials/cloud_identity.json pointing to production Cloud MUST be rejected before I/O.
  writeFileSync(
    join(dir, "credentials", "cloud_identity.json"),
    JSON.stringify({ backend_url: "https://api.oysterun.com", host_id: "h-test-1" }),
    "utf8"
  );
  assert.throws(
    () => resolveCloudBackendUrl(),
    (err) => err instanceof CloudIsolationGuardError && err.code === "cloud_origin_mismatch"
  );
  assert.throws(
    () => getConfigValue("backend_url", "OYSTERUN_BACKEND_URL"),
    (err) => err instanceof CloudIsolationGuardError && err.code === "cloud_origin_mismatch"
  );

  // 3. Matching persisted credentials/cloud_identity.json succeeds.
  writeFileSync(
    join(dir, "credentials", "cloud_identity.json"),
    JSON.stringify({ backend_url: "http://127.0.0.1:19612", host_id: "h-test-1" }),
    "utf8"
  );
  assert.equal(resolveCloudBackendUrl(), "http://127.0.0.1:19612");

  // 4. Persisted config/host.json with mismatched Cloud URL MUST be rejected even with matching env & identity.
  writeFileSync(
    join(dir, "config", "host.json"),
    JSON.stringify({ backend_url: "http://127.0.0.1:19999" }),
    "utf8"
  );
  assert.throws(
    () => resolveCloudBackendUrl(),
    (err) => err instanceof CloudIsolationGuardError && err.code === "cloud_origin_mismatch"
  );

  // 5. Explicit setup --backend-url override mismatching OYSTERUN_EXPECTED_CLOUD_URL MUST be rejected.
  rmSync(join(dir, "config", "host.json"), { force: true });
  assert.throws(
    () => resolveCloudBackendUrl(null, { explicitBackendUrl: "http://127.0.0.1:19888" }),
    (err) => err instanceof CloudIsolationGuardError && err.code === "cloud_origin_mismatch"
  );

  // 6. Ordinary unpinned mode (OYSTERUN_EXPECTED_CLOUD_URL unset) preserves default behavior.
  delete process.env[EXPECTED_CLOUD_URL_ENV];
  delete process.env.OYSTERUN_BACKEND_URL;
  rmSync(join(dir, "credentials", "cloud_identity.json"), { force: true });
  assert.equal(resolveCloudBackendUrl(), PRODUCTION_CLOUD_ORIGIN);
});

test("P864 X2: non-production custom stack service render, launchd preflight, and child env allowlist propagate validated isolation and forbid production/mixed/drift targets", (t) => {
  const dir = makeTempDir(t, "p864-x2-service-");
  const stackRoot = join(dir, "stacks", "r1219-iso");
  const configDir = join(stackRoot, "host");
  const homeDir = join(dir, "home");
  mkdirSync(join(configDir, "state", "installation"), { recursive: true });
  mkdirSync(join(homeDir, "Library", "LaunchAgents"), { recursive: true });

  const toolchain = {
    node_path: process.execPath,
    node_realpath: process.execPath,
    node_version: process.version,
    node_abi: process.versions.modules,
    npm_cli_path: join(dirname(process.execPath), "npm"),
    npm_cli_realpath: join(dirname(process.execPath), "npm"),
    npm_version: "10.9.9",
    platform: process.platform,
    architecture: process.arch,
    toolchain_identity_digest: "a".repeat(64),
  };
  const registry = { source: "installed_package", override_active: false, url: null };

  // 1. Production service definition NEVER authorizes isolation overrides; ambient env produces bit-for-bit identical plist.
  const prodPlain = renderServiceDefinition(
    buildServiceRenderBundle({
      toolchain,
      stackName: "production",
      registry,
      packageRoot: repoRoot,
      packageVersion: "1.6.0-beta.65",
      configDir,
      configPath: join(configDir, "config.json"),
      port: 8802,
      environment: { USER: "tester" },
      homeDir,
    }),
    { compatibility: false }
  );
  const prodWithAmbient = renderServiceDefinition(
    buildServiceRenderBundle({
      toolchain,
      stackName: "production",
      registry,
      packageRoot: repoRoot,
      packageVersion: "1.6.0-beta.65",
      configDir,
      configPath: join(configDir, "config.json"),
      port: 8802,
      environment: {
        USER: "tester",
        OYSTERUN_EXPECTED_CLOUD_URL: "http://127.0.0.1:19612",
        OYSTERUN_BACKEND_URL: "http://127.0.0.1:19612",
        OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: "bootstrap.rehearsal.invalid",
        OYSTERUN_MANAGED_TUNNEL_DOMAIN: "rehearsal.invalid",
      },
      homeDir,
    }),
    { compatibility: false }
  );
  assert.equal(prodWithAmbient.sha256, prodPlain.sha256, "Production plist must be bit-for-bit unchanged by ambient isolation vars");
  assert.equal(prodWithAmbient.definition.EnvironmentVariables.OYSTERUN_EXPECTED_CLOUD_URL, undefined);
  assert.equal(prodWithAmbient.definition.EnvironmentVariables.OYSTERUN_BACKEND_URL, undefined);
  assert.equal(prodWithAmbient.definition.EnvironmentVariables.OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST, undefined);
  assert.equal(prodWithAmbient.definition.EnvironmentVariables.OYSTERUN_MANAGED_TUNNEL_DOMAIN, undefined);

  // Explicitly injecting bundle.isolation on a production bundle MUST throw fail-closed.
  const forcedProdBundle = buildServiceRenderBundle({
    toolchain,
    stackName: "production",
    registry,
    packageRoot: repoRoot,
    packageVersion: "1.6.0-beta.65",
    configDir,
    configPath: join(configDir, "config.json"),
    port: 8802,
    environment: { USER: "tester" },
    homeDir,
  });
  assert.throws(
    () =>
      renderServiceDefinition(
        {
          ...forcedProdBundle,
          isolation: {
            expected_cloud_url: "http://127.0.0.1:19612",
            backend_url: "http://127.0.0.1:19612",
            managed_tunnel_bootstrap_host: null,
            managed_tunnel_domain: null,
          },
        },
        { compatibility: false }
      ),
    /production or non-custom service definition forbids/
  );

  // 2. Unpinned custom stack (#9 HP) keeps zero isolation vars.
  const unpinnedCustom = renderServiceDefinition(
    buildServiceRenderBundle({
      toolchain,
      stackName: "r1219-hp",
      registry,
      packageRoot: repoRoot,
      packageVersion: "1.6.0-beta.65",
      configDir,
      configPath: join(configDir, "config.json"),
      port: 19610,
      environment: { USER: "tester" },
      homeDir,
    }),
    { compatibility: false }
  );
  assert.equal(unpinnedCustom.definition.EnvironmentVariables.OYSTERUN_EXPECTED_CLOUD_URL, undefined);
  assert.equal(unpinnedCustom.definition.EnvironmentVariables.OYSTERUN_BACKEND_URL, undefined);

  // 3. Pinned custom stack with Cloud + validated non-prod Managed pair renders all 4 vars into plist.
  const pinnedEnv = {
    USER: "tester",
    OYSTERUN_EXPECTED_CLOUD_URL: "http://127.0.0.1:19612/",
    OYSTERUN_BACKEND_URL: "http://127.0.0.1:19612",
    OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: "bootstrap.rehearsal.invalid",
    OYSTERUN_MANAGED_TUNNEL_DOMAIN: "rehearsal.invalid",
  };
  const pinnedBundle = buildServiceRenderBundle({
    toolchain,
    stackName: "r1219-iso",
    registry,
    packageRoot: repoRoot,
    packageVersion: "1.6.0-beta.65",
    configDir,
    configPath: join(configDir, "config.json"),
    port: 19610,
    environment: pinnedEnv,
    homeDir,
  });
  const pinnedRendered = renderServiceDefinition(pinnedBundle, { compatibility: false });
  assert.equal(pinnedRendered.definition.EnvironmentVariables.OYSTERUN_EXPECTED_CLOUD_URL, "http://127.0.0.1:19612");
  assert.equal(pinnedRendered.definition.EnvironmentVariables.OYSTERUN_BACKEND_URL, "http://127.0.0.1:19612");
  assert.equal(pinnedRendered.definition.EnvironmentVariables.OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST, "bootstrap.rehearsal.invalid");
  assert.equal(pinnedRendered.definition.EnvironmentVariables.OYSTERUN_MANAGED_TUNNEL_DOMAIN, "rehearsal.invalid");

  // Migration invariants reject drift in isolation fields.
  const driftedBundle = buildServiceRenderBundle({
    toolchain,
    stackName: "r1219-iso",
    registry,
    packageRoot: repoRoot,
    packageVersion: "1.6.0-beta.65",
    configDir,
    configPath: join(configDir, "config.json"),
    port: 19610,
    environment: { ...pinnedEnv, OYSTERUN_MANAGED_TUNNEL_DOMAIN: "other.invalid" },
    homeDir,
  });
  assert.throws(
    () => assertServiceMigrationInvariants(pinnedBundle, driftedBundle),
    /isolation\.managed_tunnel_domain/
  );

  // 4. Reject mixed, incomplete, production, and spoofed version_owned isolation targets.
  const invalidCases = [
    { OYSTERUN_BACKEND_URL: "http://127.0.0.1:19612" }, // missing expected
    { OYSTERUN_EXPECTED_CLOUD_URL: "http://127.0.0.1:19612" }, // missing backend
    { OYSTERUN_EXPECTED_CLOUD_URL: "http://127.0.0.1:19612", OYSTERUN_BACKEND_URL: "http://127.0.0.1:19613" }, // mismatched
    { OYSTERUN_EXPECTED_CLOUD_URL: "https://api.oysterun.com", OYSTERUN_BACKEND_URL: "https://api.oysterun.com" }, // prod cloud
    {
      OYSTERUN_EXPECTED_CLOUD_URL: "http://127.0.0.1:19612",
      OYSTERUN_BACKEND_URL: "http://127.0.0.1:19612",
      OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: "bootstrap.rehearsal.invalid",
    }, // half Managed pair
    {
      OYSTERUN_EXPECTED_CLOUD_URL: "http://127.0.0.1:19612",
      OYSTERUN_BACKEND_URL: "http://127.0.0.1:19612",
      OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: "bootstrap.tunnel.oysterun.com",
      OYSTERUN_MANAGED_TUNNEL_DOMAIN: "rehearsal.invalid",
    }, // prod Managed bootstrap
    {
      OYSTERUN_EXPECTED_CLOUD_URL: "http://127.0.0.1:19612",
      OYSTERUN_BACKEND_URL: "http://127.0.0.1:19612",
      OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: "bootstrap.rehearsal.invalid",
      OYSTERUN_MANAGED_TUNNEL_DOMAIN: "tunnel.oysterun.com",
    }, // prod Managed domain
    {
      OYSTERUN_EXPECTED_CLOUD_URL: "http://127.0.0.1:19612",
      OYSTERUN_BACKEND_URL: "http://127.0.0.1:19612",
      OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: SYNTHETIC_BLOCKED_RELAY_IP,
      OYSTERUN_MANAGED_TUNNEL_DOMAIN: "rehearsal.invalid",
      [BLOCKED_PROD_IPS_ENV]: `${SYNTHETIC_BLOCKED_CLOUD_IP},${SYNTHETIC_BLOCKED_RELAY_IP}`,
    }, // blocked prod IP
  ];
  for (const badEnv of invalidCases) {
    assert.throws(
      () => extractNonProductionServiceIsolation(badEnv, { production: false, stackKind: "custom" }),
      `must reject invalid isolation env ${JSON.stringify(badEnv)}`
    );
  }
  assert.throws(
    () =>
      renderServiceDefinition(
        {
          ...unpinnedCustom,
          schema_version: 1,
          ...pinnedBundle,
          version_owned: {
            ...pinnedBundle.version_owned,
            environment: { OYSTERUN_EXPECTED_CLOUD_URL: "http://127.0.0.1:19612" },
          },
        },
        { compatibility: false }
      ),
    /protected invariant: OYSTERUN_EXPECTED_CLOUD_URL/
  );

  // 5. Real oysterun_service_common.sh render + preflight + collect_routec_host_env_args end-to-end proof (zero launchctl mutation).
  writeFileSync(
    join(configDir, "node-npm-runtime-identity.json"),
    JSON.stringify(toolchain, null, 2),
    "utf8"
  );
  const plistPath = join(homeDir, "Library", "LaunchAgents", "com.oysterun.host.r1219-iso.plist");
  const shTest = spawnSync(
    "/bin/bash",
    [
      "-eu",
      "-o",
      "pipefail",
      "-c",
      `
        source "${join(repoRoot, "tool_scripts/oysterun_service_common.sh")}"
        # Custom pinned stack: render plist + verify preflight exact match + verify child env allowlist
        STACK_NAME="r1219-iso"
        HOST_PORT_OVERRIDE="19610"
        export OYSTERUN_STACKS_DIR="${join(dir, "stacks")}"
        configure_stack_runtime
        NODE_NPM_BUNDLE_NODE_PATH="${process.execPath}"
        NODE_NPM_BUNDLE_NPM_CLI_PATH="${toolchain.npm_cli_path}"
        render_macos_launch_agent_definition "${plistPath}" install "${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin" >/dev/null
        collect_routec_host_env_args
        printf 'CUSTOM_ENV=%s\\n' "\${ROUTEC_HOST_ENV_ARGS[*]}"
        # Stub launchctl_label_exists so we test pure file-level preflight with zero real launchd calls
        launchctl_label_exists() { return 1; }
        preflight_macos_launch_agent_definition "${process.execPath}" "${toolchain.npm_cli_path}" "${join(configDir, "node-npm-runtime-identity.json")}" "${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin"
        # Drift test: unset OYSTERUN_EXPECTED_CLOUD_URL and confirm preflight FAILS CLOSED (owned_field_changed)
        if env -u OYSTERUN_EXPECTED_CLOUD_URL -u OYSTERUN_BACKEND_URL -u OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST -u OYSTERUN_MANAGED_TUNNEL_DOMAIN \
          /bin/bash -eu -o pipefail -c '
            source "${join(repoRoot, "tool_scripts/oysterun_service_common.sh")}"
            STACK_NAME="r1219-iso"
            HOST_PORT_OVERRIDE="19610"
            export OYSTERUN_STACKS_DIR="${join(dir, "stacks")}"
            configure_stack_runtime
            NODE_NPM_BUNDLE_NODE_PATH="${process.execPath}"
            NODE_NPM_BUNDLE_NPM_CLI_PATH="${toolchain.npm_cli_path}"
            launchctl_label_exists() { return 1; }
            preflight_macos_launch_agent_definition "${process.execPath}" "${toolchain.npm_cli_path}" "${join(configDir, "node-npm-runtime-identity.json")}" "${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin"
          ' 2>"${join(dir, "drift.err")}"; then
          echo "DRIFT_UNEXPECTEDLY_PASSED" >&2
          exit 1
        fi
        # Production stack: collect_routec_host_env_args MUST NOT forward isolation vars
        STACK_NAME="production"
        HOST_PORT_OVERRIDE=""
        configure_stack_runtime
        collect_routec_host_env_args
        printf 'PROD_ENV=%s\\n' "\${ROUTEC_HOST_ENV_ARGS[*]}"
      `,
    ],
    {
      encoding: "utf8",
      env: {
        HOME: homeDir,
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
        USER: "tester",
        OYSTERUN_EXPECTED_CLOUD_URL: "http://127.0.0.1:19612",
        OYSTERUN_BACKEND_URL: "http://127.0.0.1:19612",
        OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: "bootstrap.rehearsal.invalid",
        OYSTERUN_MANAGED_TUNNEL_DOMAIN: "rehearsal.invalid",
      },
    }
  );
  assert.equal(shTest.status, 0, shTest.stdout + "\n" + shTest.stderr);
  const plistXml = readFileSync(plistPath, "utf8");
  assert.match(plistXml, /<key>OYSTERUN_EXPECTED_CLOUD_URL<\/key>\s*<string>http:\/\/127\.0\.0\.1:19612<\/string>/);
  assert.match(plistXml, /<key>OYSTERUN_BACKEND_URL<\/key>\s*<string>http:\/\/127\.0\.0\.1:19612<\/string>/);
  assert.match(plistXml, /<key>OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST<\/key>\s*<string>bootstrap\.rehearsal\.invalid<\/string>/);
  assert.match(plistXml, /<key>OYSTERUN_MANAGED_TUNNEL_DOMAIN<\/key>\s*<string>rehearsal\.invalid<\/string>/);
  assert.match(shTest.stdout, /CUSTOM_ENV=.*OYSTERUN_EXPECTED_CLOUD_URL=http:\/\/127\.0\.0\.1:19612/);
  assert.match(shTest.stdout, /CUSTOM_ENV=.*OYSTERUN_BACKEND_URL=http:\/\/127\.0\.0\.1:19612/);
  assert.match(shTest.stdout, /CUSTOM_ENV=.*OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST=bootstrap\.rehearsal\.invalid/);
  assert.match(shTest.stdout, /CUSTOM_ENV=.*OYSTERUN_MANAGED_TUNNEL_DOMAIN=rehearsal\.invalid/);
  assert.match(shTest.stdout, /check=service_definition_fields result=passed code=exact_match/);
  const driftErr = readFileSync(join(dir, "drift.err"), "utf8");
  assert.match(driftErr, /code=owned_field_changed/);
  assert.match(driftErr, /OYSTERUN_EXPECTED_CLOUD_URL/);
  const prodEnvLine = shTest.stdout.split("\n").find((l) => l.startsWith("PROD_ENV=")) || "";
  assert.doesNotMatch(prodEnvLine, /OYSTERUN_EXPECTED_CLOUD_URL|OYSTERUN_BACKEND_URL|OYSTERUN_MANAGED_TUNNEL_/);
});

test("P864 X1 live server.mjs process: rejects persisted cloud_identity mismatch before any Cloud HTTP I/O even when OYSTERUN_BACKEND_URL matches OYSTERUN_EXPECTED_CLOUD_URL", async (t) => {
  const dir = makeTempDir(t, "p864-x1-server-");
  mkdirSync(join(dir, "credentials"), { recursive: true });
  let spyHits = 0;
  const spyServer = createServer((req, res) => {
    spyHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise((resolveListen) => spyServer.listen(0, "127.0.0.1", resolveListen));
  t.after(() => spyServer.close());
  const spyOrigin = `http://127.0.0.1:${spyServer.address().port}`;

  writeFileSync(
    join(dir, "credentials", "cloud_identity.json"),
    JSON.stringify({ backend_url: "https://api.oysterun.com", host_id: "h-persisted-mismatch" }),
    "utf8"
  );

  const run = spawnSync(
    process.execPath,
    [join(repoRoot, "host-service/server.mjs")],
    {
      cwd: join(repoRoot, "host-service"),
      encoding: "utf8",
      timeout: 10000,
      env: {
        HOME: dir,
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        OYSTERUN_CONFIG_DIR: dir,
        OYSTERUN_PORT: "0",
        OYSTERUN_BACKEND_URL: spyOrigin,
        OYSTERUN_EXPECTED_CLOUD_URL: spyOrigin,
        OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(dir, "matrix.sqlite"),
        OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(dir, "media"),
      },
    }
  );
  assert.notEqual(run.status, 0, "server.mjs must fail closed on persisted cloud_identity mismatch");
  assert.match(run.stderr, /persisted credentials\/cloud_identity\.json field backend_url does not match OYSTERUN_EXPECTED_CLOUD_URL/);
  assert.equal(spyHits, 0, "Zero external Cloud HTTP I/O permitted on persisted mismatch");
});

test("P864 X3: persisted/env Cloud URL mismatch & malformed URL rejection never leak untrusted URLs, userinfo, queries, or fragments in errors or details across canonical and legacy files", async (t) => {
  const sentinel = "fixtureOnlyX3Token";
  const pin = "http://127.0.0.1:19612";
  const targetFiles = [
    "credentials/cloud_identity.json",
    "cloud_identity.json",
    "config/host.json",
    "config.json",
    "host.json",
  ];
  const badCases = [
    { name: "clean_mismatch", value: "https://other.invalid", expectedCode: "cloud_origin_mismatch", forbidSubstr: "other.invalid" },
    { name: "userinfo", value: `https://${sentinel}:pw${sentinel}@other.invalid`, expectedCode: "cloud_origin_invalid", forbidSubstr: sentinel },
    { name: "query", value: `https://other.invalid/?token=${sentinel}`, expectedCode: "cloud_origin_invalid", forbidSubstr: sentinel },
    { name: "fragment", value: `https://other.invalid/#${sentinel}`, expectedCode: "cloud_origin_invalid", forbidSubstr: sentinel },
    { name: "path", value: `https://other.invalid/secret/${sentinel}`, expectedCode: "cloud_origin_invalid", forbidSubstr: sentinel },
    { name: "malformed", value: `not-a-url-${sentinel}`, expectedCode: "cloud_origin_invalid", forbidSubstr: sentinel },
    { name: "non_http_scheme", value: `ftp://${sentinel}@other.invalid`, expectedCode: "cloud_origin_invalid", forbidSubstr: sentinel },
    { name: "non_string", value: { token: sentinel }, expectedCode: "cloud_origin_invalid", forbidSubstr: sentinel },
  ];

  for (const relFile of targetFiles) {
    // 1. Clean matching origin is accepted.
    const okDir = makeTempDir(t, "p864-x3-ok-");
    mkdirSync(join(okDir, "credentials"), { recursive: true });
    mkdirSync(join(okDir, "config"), { recursive: true });
    writeFileSync(join(okDir, relFile), JSON.stringify({ backend_url: pin }), "utf8");
    withEnv(t, {
      OYSTERUN_CONFIG_DIR: okDir,
      OYSTERUN_BACKEND_URL: pin,
      [EXPECTED_CLOUD_URL_ENV]: pin,
    });
    assert.equal(resolveCloudBackendUrl(), pin, `clean matching ${relFile} must pass`);

    // 2. Every mismatch / malformed / credential-bearing case fails closed with fixed actionable diagnostic and ZERO leak.
    for (const c of badCases) {
      const badDir = makeTempDir(t, `p864-x3-${c.name}-`);
      mkdirSync(join(badDir, "credentials"), { recursive: true });
      mkdirSync(join(badDir, "config"), { recursive: true });
      writeFileSync(join(badDir, relFile), JSON.stringify({ backend_url: c.value }), "utf8");
      process.env.OYSTERUN_CONFIG_DIR = badDir;
      process.env.OYSTERUN_BACKEND_URL = pin;
      process.env[EXPECTED_CLOUD_URL_ENV] = pin;

      let caught = null;
      try {
        resolveCloudBackendUrl();
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof CloudIsolationGuardError, `${relFile} (${c.name}) must throw CloudIsolationGuardError`);
      assert.equal(caught.code, c.expectedCode, `${relFile} (${c.name}) code mismatch`);
      assert.ok(caught.message.includes(relFile), `diagnostic must name source ${relFile}: ${caught.message}`);
      assert.ok(caught.message.includes("backend_url"), `diagnostic must name field backend_url: ${caught.message}`);
      assert.equal(caught.details?.source, relFile);
      assert.equal(caught.details?.field, "backend_url");
      const serialized = JSON.stringify(caught);
      assert.ok(!caught.message.includes(c.forbidSubstr), `${relFile} (${c.name}) leaked into message`);
      assert.ok(!serialized.includes(c.forbidSubstr), `${relFile} (${c.name}) leaked into serialized error`);
      assert.ok(!caught.message.includes(sentinel), `${relFile} (${c.name}) leaked sentinel into message`);
      assert.ok(!serialized.includes(sentinel), `${relFile} (${c.name}) leaked sentinel into serialized error`);
    }
  }

  // 3. Nested cloud.backend_url in legacy config.json with credential query also fails closed with zero leak.
  const nestedDir = makeTempDir(t, "p864-x3-nested-");
  writeFileSync(
    join(nestedDir, "config.json"),
    JSON.stringify({ cloud: { backend_url: `https://other.invalid/?token=${sentinel}` } }),
    "utf8"
  );
  process.env.OYSTERUN_CONFIG_DIR = nestedDir;
  process.env.OYSTERUN_BACKEND_URL = pin;
  process.env[EXPECTED_CLOUD_URL_ENV] = pin;
  assert.throws(
    () => resolveCloudBackendUrl(),
    (err) =>
      err instanceof CloudIsolationGuardError &&
      err.code === "cloud_origin_invalid" &&
      err.details?.source === "config.json" &&
      err.details?.field === "cloud.backend_url" &&
      !err.message.includes(sentinel) &&
      !JSON.stringify(err).includes(sentinel)
  );

  // 4. Malformed / credential-bearing OYSTERUN_EXPECTED_CLOUD_URL or OYSTERUN_BACKEND_URL never leaks raw value.
  const envDir = makeTempDir(t, "p864-x3-env-");
  process.env.OYSTERUN_CONFIG_DIR = envDir;
  process.env[EXPECTED_CLOUD_URL_ENV] = `https://${sentinel}@other.invalid/?t=${sentinel}`;
  assert.throws(
    () => resolveCloudBackendUrl(),
    (err) =>
      err instanceof CloudIsolationGuardError &&
      err.code === "expected_cloud_url_invalid" &&
      !err.message.includes(sentinel) &&
      !JSON.stringify(err).includes(sentinel)
  );
  process.env[EXPECTED_CLOUD_URL_ENV] = pin;
  process.env.OYSTERUN_BACKEND_URL = `https://${sentinel}@other.invalid/?t=${sentinel}`;
  assert.throws(
    () => resolveCloudBackendUrl(),
    (err) =>
      err instanceof CloudIsolationGuardError &&
      err.code === "cloud_origin_invalid" &&
      err.details?.field === "OYSTERUN_BACKEND_URL" &&
      !err.message.includes(sentinel) &&
      !JSON.stringify(err).includes(sentinel)
  );

  // 5. Live server.mjs startup with credential-bearing persisted identity fails closed with ZERO leak in stderr/stdout and ZERO HTTP hits.
  const srvDir = makeTempDir(t, "p864-x3-srv-");
  mkdirSync(join(srvDir, "credentials"), { recursive: true });
  let spyHits = 0;
  const spyServer = createServer((_req, res) => {
    spyHits += 1;
    res.writeHead(200);
    res.end("{}");
  });
  await new Promise((r) => spyServer.listen(0, "127.0.0.1", r));
  t.after(() => spyServer.close());
  const spyOrigin = `http://127.0.0.1:${spyServer.address().port}`;
  writeFileSync(
    join(srvDir, "credentials", "cloud_identity.json"),
    JSON.stringify({ backend_url: `https://${sentinel}:pw@${"other.invalid"}/?token=${sentinel}` }),
    "utf8"
  );
  const srvRun = spawnSync(process.execPath, [join(repoRoot, "host-service/server.mjs")], {
    cwd: join(repoRoot, "host-service"),
    encoding: "utf8",
    timeout: 10000,
    env: {
      HOME: srvDir,
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      OYSTERUN_CONFIG_DIR: srvDir,
      OYSTERUN_PORT: "0",
      OYSTERUN_BACKEND_URL: spyOrigin,
      OYSTERUN_EXPECTED_CLOUD_URL: spyOrigin,
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(srvDir, "matrix.sqlite"),
      OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(srvDir, "media"),
    },
  });
  assert.notEqual(srvRun.status, 0);
  assert.equal(spyHits, 0);
  assert.ok(!srvRun.stderr.includes(sentinel) && !srvRun.stdout.includes(sentinel), "server.mjs output must never leak sentinel");
  assert.match(srvRun.stderr, /credentials\/cloud_identity\.json field backend_url/);
});
