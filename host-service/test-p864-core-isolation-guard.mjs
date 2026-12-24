// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { resolveCloudBackendUrl } from "./config.mjs";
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
