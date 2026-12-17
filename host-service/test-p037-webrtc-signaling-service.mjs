// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import {
  ManagedWebRtcSignalingService,
  authenticatedManagedHostOrigin,
  classifySelectedPath,
  hashBrowserClientReference,
  negotiateManagedTransportPolicy,
  normalizeManagedIceTransportPolicy,
  normalizeBrowserCloseReason,
  normalizeBrowserConnectionId,
  sanitizeSelectedCandidatePair,
} from "./connectivity/webrtc-signaling-service.mjs";
import { shutdownNodeWebRtcRuntime } from "./connectivity/node-webrtc-runtime.mjs";
import { TransportUsageCircuitStore } from "./connectivity/transport-usage-circuit-store.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("../dev/client/web-chat/node_modules/esbuild");
const dashboardToken = "p037-dashboard-token";
const cloudCalls = [];
const serviceDiagnostics = [];
let service;

assert.equal(
  authenticatedManagedHostOrigin(
    "https://h-p037.tunnel.oysterun.com",
    "h-p037.tunnel.oysterun.com"
  ),
  "https://h-p037.tunnel.oysterun.com"
);
assert.throws(
  () =>
    authenticatedManagedHostOrigin(
      "https://attacker.invalid",
      "h-p037.tunnel.oysterun.com"
    ),
  /does not match route authority/
);
assert.throws(
  () =>
    authenticatedManagedHostOrigin(
      "http://h-p037.tunnel.oysterun.com",
      "h-p037.tunnel.oysterun.com"
    ),
  /does not match route authority/
);

function transportPolicy({
  webrtcEnabled = true,
  turnEnabled = true,
  minVersion = 1,
  maxVersion = 1,
} = {}) {
  return {
    schema_version: "oysterun.connectivity.transport_policy.v1",
    rollout_mode: "public",
    rollout_cohort: "public",
    bootstrap_enabled: true,
    webrtc_enabled: webrtcEnabled,
    turn_enabled: turnEnabled,
    protocol_min_version: minVersion,
    protocol_max_version: maxVersion,
  };
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function respondJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function bundleBrowserTransport() {
  const entryPath = fileURLToPath(
    new URL(
      "../dev/client/connectivity/managed-host-browser.mjs",
      import.meta.url
    )
  );
  return esbuild.buildSync({
    stdin: {
      contents: `
        import {
          ManagedHostBrowserConnection,
          classifyManagedHostBrowserOrigin,
          getManagedHostConnectionStatus,
          managedHostFetch,
          validateManagedWebRtcConfiguration
        } from ${JSON.stringify(entryPath)};
        window.p037DirectFetch = managedHostFetch;
        window.p037DirectStatus = getManagedHostConnectionStatus;
        window.p037ClassifyOrigin = classifyManagedHostBrowserOrigin;
        window.p037ManagedConnection = new ManagedHostBrowserConnection();
        window.p037ManagedFetch =
          window.p037ManagedConnection.fetch.bind(window.p037ManagedConnection);
        window.p037ManagedStatus =
          window.p037ManagedConnection.status.bind(window.p037ManagedConnection);
        window.p037ValidateConfiguration = validateManagedWebRtcConfiguration;
      `,
      resolveDir: process.cwd(),
      sourcefile: "p037-signaling-browser-entry.mjs",
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2020",
  }).outputFiles[0].text;
}

async function main() {
  assert.equal(normalizeManagedIceTransportPolicy(), "all");
  assert.equal(normalizeManagedIceTransportPolicy("relay"), "relay");
  assert.equal(
    normalizeBrowserConnectionId("p037-connection-id"),
    "p037-connection-id"
  );
  assert.throws(
    () => normalizeBrowserConnectionId(""),
    /Browser connection id is invalid/
  );
  assert.throws(
    () => normalizeManagedIceTransportPolicy("invalid"),
    /Unsupported Managed WebRTC ICE transport policy/
  );
  assert.equal(
    negotiateManagedTransportPolicy(transportPolicy()).protocolVersion,
    1
  );
  assert.equal(
    negotiateManagedTransportPolicy(
      transportPolicy({ webrtcEnabled: false })
    ).status,
    "managed_webrtc_not_enabled"
  );
  assert.equal(
    negotiateManagedTransportPolicy(
      transportPolicy({ minVersion: 2, maxVersion: 2 })
    ).status,
    "managed_webrtc_protocol_incompatible"
  );
  const browserBundle = bundleBrowserTransport();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end('<!doctype html><script src="/managed.js"></script>');
        return;
      }
      if (req.method === "GET" && url.pathname === "/managed.js") {
        res.writeHead(200, { "Content-Type": "text/javascript" });
        res.end(browserBundle);
        return;
      }
      if (url.pathname === "/echo") {
        assert.equal(req.headers.authorization, `Bearer ${dashboardToken}`);
        respondJson(res, 200, {
          status: "ok",
          via:
            req.headers["x-oysterun-logical-transport"] === "webrtc"
              ? "webrtc_loopback"
              : "bootstrap_http",
          request_id: req.headers["x-oysterun-request-id"] || null,
          value: url.searchParams.get("value"),
        });
        return;
      }
      if (!url.pathname.startsWith("/connectivity/webrtc/")) {
        respondJson(res, 404, { error: "not_found" });
        return;
      }
      assert.equal(req.headers.authorization, `Bearer ${dashboardToken}`);
      assert.equal(req.headers.origin, `http://${req.headers.host}`);
      const body = await readJson(req);
      const browserReferenceHash = hashBrowserClientReference(
        dashboardToken,
        body.client_instance_id
      );
      if (url.pathname.endsWith("/configuration")) {
        respondJson(res, 200, {
          ...(await service.browserConfiguration()),
          client_instance_id: body.client_instance_id,
        });
        return;
      }
      if (url.pathname.endsWith("/browser-ticket")) {
        const ticket = await service.issueBrowserTicket({
          browserReferenceHash,
          connectionAttemptId: body.connection_attempt_id,
          dtlsFingerprintSha256: body.dtls_fingerprint_sha256,
        });
        respondJson(res, 200, {
          status: "managed_webrtc_ticket_issued",
          credential: ticket.credential,
          credential_id: ticket.credential_id,
          expires_at: ticket.expires_at,
        });
        return;
      }
      if (url.pathname.endsWith("/connect")) {
        respondJson(
          res,
          201,
          await service.acceptBrowserOffer({
            clientAuthorityKind: body.client_authority_kind,
            browserReferenceHash,
            dashboardToken,
            clientInstanceId: body.client_instance_id,
            ticket: body.ticket,
            connectionAttemptId: body.connection_attempt_id,
            dtlsFingerprintSha256: body.dtls_fingerprint_sha256,
            offer: body.offer,
            candidates: body.candidates,
            authenticatedHostOrigin: "https://h-p037.tunnel.oysterun.com",
          })
        );
        return;
      }
      if (url.pathname.endsWith("/diagnostic")) {
        const event = service.recordBrowserDiagnostic(
          browserReferenceHash,
          body.event
        );
        respondJson(res, 202, {
          status: "managed_webrtc_diagnostic_recorded",
          event_type: event.event_type,
        });
        return;
      }
      if (url.pathname.endsWith("/status")) {
        respondJson(res, 200, service.status(browserReferenceHash));
        return;
      }
      if (url.pathname.endsWith("/disconnect")) {
        respondJson(
          res,
          200,
          await service.disconnectClient(browserReferenceHash, {
            connectionId: body.connection_id,
            reason: normalizeBrowserCloseReason(body.reason),
          })
        );
        return;
      }
      respondJson(res, 404, { error: "not_found" });
    } catch (error) {
      respondJson(res, 500, { error: error.message });
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  service = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p037-host",
    deviceToken: "p037-host-token",
    loopbackOrigin: origin,
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    stunHostname: "127.0.0.1",
    stunPort: 9,
    browserIceServersOverride: [],
    nodeIceServersOverride: [],
    transportUsageReportingEnabled: false,
    diagnostic: (event) => serviceDiagnostics.push(event),
    fetchImpl: async (rawUrl, init) => {
      const url = new URL(rawUrl);
      const body = init.body ? JSON.parse(init.body) : null;
      cloudCalls.push({ path: url.pathname, body });
      assert.equal(init.headers.Authorization, "Bearer p037-host-token");
      if (url.pathname.endsWith("/host/quota")) {
        return Response.json({
          host_id: "p037-host",
          managed_hostname: "h-p037.tunnel.oysterun.com",
          period_start: "2026-07-01",
          relay_egress_bytes: 1024,
          monthly_limit_bytes: 10 * 1024 * 1024 * 1024,
          warning_threshold_bytes: 8 * 1024 * 1024 * 1024,
          percent_used: 0.00001,
          state: "normal",
          bootstrap_relay_allowed: true,
          turn_credential_allowed: true,
          stun_direct_allowed: true,
          explicit_direct_allowed: true,
          residual_turn_credential_max_seconds: 3600,
          transport_policy: transportPolicy(),
        });
      }
      if (url.pathname.endsWith("/host/turn-credential")) {
        return Response.json({
          urls: [
            "turn:127.0.0.1:9?transport=udp",
            "turn:127.0.0.1:9?transport=tcp",
            "turns:127.0.0.1:9?transport=tcp",
          ],
          username: "p037-turn-user",
          credential: "p037-turn-password",
          expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        });
      }
      if (url.pathname.endsWith("/host/browser-webrtc-ticket")) {
        assert.match(body.client_reference_hash, /^[0-9a-f]{64}$/);
        return Response.json({
          credential: "p037-single-use-ticket",
          credential_id: "p037-ticket-id",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        });
      }
      if (url.pathname.endsWith("/host/webrtc-ticket/consume")) {
        assert.equal(body.ticket, "p037-single-use-ticket");
        return Response.json({
          status: "consumed",
          client_authority_kind: "host_owner_browser",
          host_id: "p037-host",
        });
      }
      return Response.json({ detail: "not_found" }, { status: 404 });
    },
  });
  const cloudDiagnosticReports = [];
  const reportingService = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p037-host",
    deviceToken: "p037-host-token",
    loopbackOrigin: origin,
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    cloudDiagnosticReportingEnabled: true,
    fetchImpl: async (rawUrl, init) => {
      cloudDiagnosticReports.push({
        path: new URL(rawUrl).pathname,
        body: JSON.parse(init.body),
      });
      return Response.json({
        status: "recorded",
        event_type: "managed_webrtc_connect_failed",
      });
    },
  });
  reportingService.emitDiagnostic({
    event_type: "managed_webrtc_connect_failed",
    selected_path: "stun_direct",
    reason: "connection_failed",
  });
  await reportingService.cloudDiagnosticFlushPromise;
  assert.deepEqual(cloudDiagnosticReports, [
    {
      path: "/api/connectivity/host/diagnostic",
      body: {
        event_type: "managed_webrtc_connect_failed",
        path_kind: "stun_direct",
        error_code: "connection_failed",
      },
    },
  ]);

  const usageReports = [];
  const usageDiagnostics = [];
  let releaseFirstUsageReport;
  const firstUsageReportGate = new Promise((resolve) => {
    releaseFirstUsageReport = resolve;
  });
  const usageService = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p059-host",
    deviceToken: "p059-host-token",
    loopbackOrigin: "http://127.0.0.1:9903",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    diagnostic: (event) => usageDiagnostics.push(event),
    fetchImpl: async (rawUrl, init) => {
      const path = new URL(rawUrl).pathname;
      const body = JSON.parse(init.body);
      usageReports.push({ path, body });
      if (usageReports.length === 1) await firstUsageReportGate;
      return Response.json({
        status: "recorded",
        ingress_delta_bytes: body.ingress_bytes,
        egress_delta_bytes: body.egress_bytes,
      });
    },
  });
  assert.equal(usageService.transportUsageReportIntervalMs, 30_000);
  const usageStats = {
    bytes_sent: 100,
    bytes_received: 200,
    rtt_ms: 4,
  };
  const usagePeer = {
    connectionId: "p059-stun-connection",
    stats: () => ({ ...usageStats }),
    selectedCandidatePair: () => null,
    close: () => {},
    state: () => "connected",
    iceState: () => "connected",
  };
  const usageRecord = {
    browserReferenceHash: "p059-browser-reference",
    clientInstanceId: "p059-browser",
    connectionAttemptId: "p059-attempt",
    peer: usagePeer,
    logicalTransport: null,
    createdAt: new Date().toISOString(),
    connectedAt: new Date().toISOString(),
    selectedPath: "stun_direct",
    transportUsageReportTimer: null,
    transportUsageReportPromise: null,
    transportUsagePending: null,
    transportUsagePendingFinal: false,
    transportUsageLastAcked: null,
  };
  usageService.queueStunDirectUsageReport(usageRecord);
  while (usageReports.length < 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  usageStats.bytes_sent = 150;
  usageStats.bytes_received = 260;
  usageService.queueStunDirectUsageReport(usageRecord);
  releaseFirstUsageReport();
  await usageRecord.transportUsageReportPromise;
  assert.deepEqual(
    usageReports.map((entry) => ({
      path: entry.path,
      path_kind: entry.body.path_kind,
      ingress_bytes: entry.body.ingress_bytes,
      egress_bytes: entry.body.egress_bytes,
    })),
    [
      {
        path: "/api/connectivity/host/transport-usage",
        path_kind: "stun_direct",
        ingress_bytes: 200,
        egress_bytes: 100,
      },
      {
        path: "/api/connectivity/host/transport-usage",
        path_kind: "stun_direct",
        ingress_bytes: 260,
        egress_bytes: 150,
      },
    ]
  );
  assert.match(
    usageReports[0].body.connection_id_hash,
    /^[0-9a-f]{64}$/
  );
  usageService.queueStunDirectUsageReport(usageRecord);
  await usageRecord.transportUsageReportPromise;
  assert.equal(usageReports.length, 2);

  usageStats.bytes_sent = 175;
  usageStats.bytes_received = 300;
  usageService.activeClients.set(
    usageRecord.browserReferenceHash,
    usageRecord
  );
  await usageService.closeClient(usageRecord.browserReferenceHash);
  await usageRecord.transportUsageReportPromise;
  assert.equal(usageReports.length, 3);
  assert.equal(usageReports[2].body.ingress_bytes, 300);
  assert.equal(usageReports[2].body.egress_bytes, 175);
  assert.equal(usageService.activeClients.size, 0);

  const nonStunRecord = {
    ...usageRecord,
    selectedPath: "turn_udp",
    transportUsageReportPromise: null,
    transportUsagePending: null,
    transportUsagePendingFinal: false,
    transportUsageLastAcked: null,
  };
  usageService.queueStunDirectUsageReport(nonStunRecord);
  assert.equal(nonStunRecord.transportUsageReportPromise, null);
  assert.equal(usageReports.length, 3);
  assert.equal(
    usageDiagnostics.some(
      (event) => event.event_type === "managed_webrtc_usage_report_failed"
    ),
    false
  );

  const staleDisconnectDiagnostics = [];
  const staleDisconnectService = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p064-stale-disconnect-host",
    deviceToken: "p064-stale-disconnect-token",
    loopbackOrigin: "http://127.0.0.1:9903",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    transportUsageReportingEnabled: false,
    diagnostic: (event) => staleDisconnectDiagnostics.push(event),
  });
  const staleDisconnectBrowserReference = "p064-browser-reference";
  const createDisconnectRecord = (connectionId) => {
    const state = { peerCloseCount: 0, transportCloseCount: 0 };
    return {
      state,
      record: {
        browserReferenceHash: staleDisconnectBrowserReference,
        clientInstanceId: "p064-browser",
        connectionAttemptId: `${connectionId}-attempt`,
        peer: {
          connectionId,
          selectedCandidatePair: () => null,
          stats: () => ({ bytes_sent: 0, bytes_received: 0, rtt_ms: 1 }),
          state: () => "connected",
          iceState: () => "connected",
          close: () => {
            state.peerCloseCount += 1;
          },
        },
        logicalTransport: {
          close: async () => {
            state.transportCloseCount += 1;
          },
        },
        createdAt: new Date().toISOString(),
        connectedAt: new Date().toISOString(),
        selectedPath: "lan",
        transportAccounting: {
          datachannel_request_count: 0,
          datachannel_response_bytes: 0,
          matrix_sync_datachannel_count: 0,
          session_snapshot_datachannel_count: 0,
          endpoint_request_counts: {},
          endpoint_response_bytes: {},
        },
        transportUsageReportTimer: null,
        transportUsageReportPromise: null,
        transportUsagePending: null,
        transportUsagePendingFinal: false,
      },
    };
  };
  const retiredDisconnect = createDisconnectRecord("p064-retired-connection");
  const replacementDisconnect = createDisconnectRecord(
    "p064-replacement-connection"
  );
  staleDisconnectService.activeClients.set(
    staleDisconnectBrowserReference,
    retiredDisconnect.record
  );
  staleDisconnectService.activeClients.set(
    staleDisconnectBrowserReference,
    replacementDisconnect.record
  );
  const staleDisconnectResult = await staleDisconnectService.disconnectClient(
    staleDisconnectBrowserReference,
    {
      connectionId: retiredDisconnect.record.peer.connectionId,
      reason: "connection_failed",
    }
  );
  assert.deepEqual(staleDisconnectResult, {
    status: "managed_webrtc_stale_disconnect_ignored",
    disconnected: false,
  });
  assert.equal(
    staleDisconnectService.activeClients.get(staleDisconnectBrowserReference),
    replacementDisconnect.record
  );
  assert.deepEqual(replacementDisconnect.state, {
    peerCloseCount: 0,
    transportCloseCount: 0,
  });
  assert.ok(
    staleDisconnectDiagnostics.some(
      (event) =>
        event.event_type === "stale_peer_event_ignored" &&
        event.connection_id === "p064-retired-connection" &&
        event.active_connection_id === "p064-replacement-connection" &&
        event.reason === "stale_disconnect_request"
    )
  );
  const currentDisconnectResult =
    await staleDisconnectService.disconnectClient(
      staleDisconnectBrowserReference,
      {
        connectionId: replacementDisconnect.record.peer.connectionId,
        reason: "connection_failed",
      }
    );
  assert.deepEqual(currentDisconnectResult, {
    status: "managed_webrtc_disconnected",
    disconnected: true,
  });
  assert.equal(staleDisconnectService.activeClients.size, 0);
  assert.deepEqual(replacementDisconnect.state, {
    peerCloseCount: 1,
    transportCloseCount: 1,
  });

  const staleTimeoutRetired = createDisconnectRecord(
    "p108-stale-timeout-connection"
  );
  const staleTimeoutReplacement = createDisconnectRecord(
    "p108-current-connection"
  );
  staleDisconnectService.activeClients.set(
    staleDisconnectBrowserReference,
    staleTimeoutReplacement.record
  );
  const staleTimeoutCleanupResult = await staleDisconnectService.closeClient(
    staleDisconnectBrowserReference,
    "channel_open_failed",
    staleTimeoutRetired.record
  );
  assert.equal(
    staleTimeoutCleanupResult,
    false,
    "an old attempt timeout must be ignored by the active-client registry"
  );
  assert.equal(
    staleDisconnectService.activeClients.get(staleDisconnectBrowserReference),
    staleTimeoutReplacement.record,
    "an old attempt timeout must preserve the exact replacement record"
  );
  assert.deepEqual(
    staleTimeoutReplacement.state,
    { peerCloseCount: 0, transportCloseCount: 0 },
    "an old attempt timeout must not close replacement resources"
  );
  assert.deepEqual(
    staleTimeoutRetired.state,
    { peerCloseCount: 1, transportCloseCount: 1 },
    "the timed-out attempt may close only its own record-local resources"
  );
  assert.ok(
    staleDisconnectDiagnostics.some(
      (event) =>
        event.event_type === "stale_peer_event_ignored" &&
        event.connection_id === "p108-stale-timeout-connection" &&
        event.active_connection_id === "p108-current-connection" &&
        event.reason === "stale_channel_open_timeout"
    )
  );
  const staleTimeoutDiagnosticCount = staleDisconnectDiagnostics.filter(
    (event) =>
      event.event_type === "stale_peer_event_ignored" &&
      event.connection_id === "p108-stale-timeout-connection" &&
      event.reason === "stale_channel_open_timeout"
  ).length;
  const repeatedStaleTimeoutCleanup = await staleDisconnectService.closeClient(
    staleDisconnectBrowserReference,
    "channel_open_failed",
    staleTimeoutRetired.record
  );
  assert.equal(repeatedStaleTimeoutCleanup, false);
  assert.deepEqual(staleTimeoutRetired.state, {
    peerCloseCount: 1,
    transportCloseCount: 1,
  });
  assert.equal(
    staleDisconnectDiagnostics.filter(
      (event) =>
        event.event_type === "stale_peer_event_ignored" &&
        event.connection_id === "p108-stale-timeout-connection" &&
        event.reason === "stale_channel_open_timeout"
    ).length,
    staleTimeoutDiagnosticCount,
    "repeated stale cleanup must be idempotent and emit no duplicate decision"
  );
  const activeTimeoutCleanupResult = await staleDisconnectService.closeClient(
    staleDisconnectBrowserReference,
    "channel_open_failed",
    staleTimeoutReplacement.record
  );
  assert.equal(
    activeTimeoutCleanupResult,
    true,
    "a timeout owned by the current attempt must retain normal cleanup"
  );
  assert.equal(staleDisconnectService.activeClients.size, 0);
  assert.deepEqual(staleTimeoutReplacement.state, {
    peerCloseCount: 1,
    transportCloseCount: 1,
  });

  const retryDiagnostics = [];
  let retryCount = 0;
  const retryDelays = [];
  const retryService = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p059-retry-host",
    deviceToken: "p059-retry-token",
    loopbackOrigin: "http://127.0.0.1:9903",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    transportUsageReportMaxAttempts: 3,
    retryRandom: () => 0.5,
    retrySleep: async (delay) => retryDelays.push(delay),
    diagnostic: (event) => retryDiagnostics.push(event),
    fetchImpl: async () => {
      retryCount += 1;
      return Response.json(
        { detail: "temporary_unavailable" },
        { status: 503 }
      );
    },
  });
  const retryRecord = {
    ...usageRecord,
    peer: {
      ...usagePeer,
      connectionId: "p059-retry-connection",
    },
    transportUsageReportPromise: null,
    transportUsagePending: null,
    transportUsagePendingFinal: false,
    transportUsageLastAcked: null,
  };
  retryService.queueStunDirectUsageReport(retryRecord, { final: true });
  await retryRecord.transportUsageReportPromise;
  assert.equal(retryCount, 3);
  assert.deepEqual(retryDelays, [500, 1000]);
  assert.equal(retryRecord.transportUsagePending, null);
  retryService.queueStunDirectUsageReport(retryRecord);
  assert.equal(
    retryCount,
    3,
    "an exhausted connection circuit must not restart on the next timer tick"
  );
  assert.ok(
    retryDiagnostics.some(
      (event) =>
        event.event_type === "managed_webrtc_usage_report_failed" &&
        event.retry_count === 3 &&
        event.final_report === true
    )
  );

  let rejectedReportCount = 0;
  const rejectedCircuitStore = new TransportUsageCircuitStore();
  const rejectedService = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p059-rejected-host",
    deviceToken: "p059-rejected-token",
    loopbackOrigin: "http://127.0.0.1:9903",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    transportUsageCircuitStore: rejectedCircuitStore,
    fetchImpl: async () => {
      rejectedReportCount += 1;
      return Response.json(
        { detail: "connectivity_transport_usage_counter_regressed" },
        { status: 409 }
      );
    },
  });
  const rejectedRecord = {
    ...retryRecord,
    peer: {
      ...usagePeer,
      connectionId: "p059-rejected-connection",
    },
    transportUsageReportPromise: null,
    transportUsagePending: null,
    transportUsagePendingFinal: false,
    transportUsageLastAcked: null,
  };
  rejectedService.queueStunDirectUsageReport(rejectedRecord);
  await rejectedRecord.transportUsageReportPromise;
  assert.equal(rejectedReportCount, 1);
  rejectedService.queueStunDirectUsageReport(rejectedRecord, {
    stats: { bytes_received: 999, bytes_sent: 999 },
  });
  assert.equal(
    rejectedReportCount,
    1,
    "a terminal unchanged connection circuit must suppress later samples"
  );
  assert.deepEqual(rejectedRecord.transportUsageCircuit, {
    ...rejectedRecord.transportUsageCircuit,
    state: "terminal",
    attempt_count: 1,
    error_code: "connectivity_transport_usage_counter_regressed",
    status_code: 409,
    retry_classification: "non_retryable",
    retry_reason: "request_rejected",
  });
  const restartedRejectedService = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p059-rejected-host",
    deviceToken: "p059-rejected-token",
    loopbackOrigin: "http://127.0.0.1:9903",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    transportUsageCircuitStore: rejectedCircuitStore,
    fetchImpl: async () => {
      rejectedReportCount += 1;
      throw new Error("restart must not send terminal report");
    },
  });
  restartedRejectedService.queueStunDirectUsageReport({
    ...rejectedRecord,
    transportUsageCircuit: null,
    transportUsageReportPromise: null,
  });
  assert.equal(rejectedReportCount, 1, "restart-safe store must retain terminal circuit");

  let cursorIngress = 500;
  let cursorEgress = 700;
  const endpointRequests = [];
  const regressionEndpoint = createServer(async (req, res) => {
    const body = await readJson(req);
    endpointRequests.push(body);
    if (body.ingress_bytes < cursorIngress || body.egress_bytes < cursorEgress) {
      res.setHeader("x-request-id", "p137-regression-request");
      respondJson(res, 409, {
        detail: "connectivity_transport_usage_counter_regressed",
      });
      return;
    }
    cursorIngress = body.ingress_bytes;
    cursorEgress = body.egress_bytes;
    respondJson(res, 200, { status: "recorded" });
  });
  await new Promise((resolve) => regressionEndpoint.listen(0, "127.0.0.1", resolve));
  const endpointPort = regressionEndpoint.address().port;
  const endpointDiagnostics = [];
  const endpointStore = new TransportUsageCircuitStore();
  const endpointService = new ManagedWebRtcSignalingService({
    backendUrl: `http://127.0.0.1:${endpointPort}`,
    backendStage: "prod",
    deviceId: "p137-endpoint-host",
    deviceToken: "fixture-token",
    loopbackOrigin: "http://127.0.0.1:9903",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    transportUsageCircuitStore: endpointStore,
    diagnostic: (event) => endpointDiagnostics.push(event),
  });
  const endpointRecord = {
    ...rejectedRecord,
    peer: { ...usagePeer, connectionId: "p137-endpoint-connection" },
    transportUsageCircuit: null,
    transportUsageReportPromise: null,
    transportUsagePending: null,
  };
  endpointService.queueStunDirectUsageReport(endpointRecord, {
    stats: { bytes_received: 499, bytes_sent: 700 },
  });
  await endpointRecord.transportUsageReportPromise;
  assert.equal(endpointRequests.length, 1);
  assert.equal(endpointRecord.transportUsageCircuit.state, "terminal");
  assert.equal(endpointRecord.transportUsageCircuit.status_code, 409);
  assert.equal(endpointRecord.transportUsageCircuit.error_code, "connectivity_transport_usage_counter_regressed");
  assert.equal(endpointRecord.transportUsageCircuit.sample_digest.length, 64);
  assert.equal(JSON.stringify(endpointDiagnostics).includes("ingress_bytes"), false);
  assert.equal(JSON.stringify(endpointDiagnostics).includes("egress_bytes"), false);
  await new Promise((resolve, reject) => regressionEndpoint.close((error) => error ? reject(error) : resolve()));

  let reconciledSendCount = 0;
  const capacityStore = new TransportUsageCircuitStore({ maxEntries: 1, maxPending: 1 });
  capacityStore.set({ identity: "occupied", state: "terminal", terminal_disposition: "dead_lettered", sample_digest: "occupied", accounting_sample_count: 1 });
  const reconciliationService = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p137-reconcile-host",
    deviceToken: "fixture-token",
    loopbackOrigin: "http://127.0.0.1:9903",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    transportUsageCircuitStore: capacityStore,
    fetchImpl: async () => {
      reconciledSendCount += 1;
      return Response.json({ status: "recorded" });
    },
  });
  const reconciliationRecord = {
    ...rejectedRecord,
    peer: { ...usagePeer, connectionId: "p137-reconcile-connection" },
    transportUsageCircuit: null,
    transportUsageReportPromise: null,
    transportUsagePending: null,
    transportUsageLastAcked: null,
  };
  reconciliationService.queueStunDirectUsageReport(reconciliationRecord, {
    stats: { bytes_received: 33, bytes_sent: 44 },
  });
  assert.equal(reconciledSendCount, 0);
  capacityStore.delete("occupied");
  reconciliationService.queueStunDirectUsageReport(reconciliationRecord, {
    stats: { bytes_received: 99, bytes_sent: 99 },
  });
  await reconciliationRecord.transportUsageReportPromise;
  assert.equal(reconciledSendCount, 1);
  assert.equal(reconciliationRecord.transportUsageLastAcked.ingress_bytes, 33);
  assert.equal(reconciliationRecord.transportUsageLastAcked.egress_bytes, 44);
  reconciliationService.queueStunDirectUsageReport(reconciliationRecord, {
    stats: { bytes_received: 33, bytes_sent: 44 },
  });
  await reconciliationRecord.transportUsageReportPromise;
  assert.equal(reconciledSendCount, 1, "reconciled candidate must not duplicate");

  const serviceConfiguration = await service.browserConfiguration();
  assert.equal(serviceConfiguration.ice_transport_policy, "all");
  assert.equal(serviceConfiguration.transport_protocol_version, 1);
  assert.deepEqual(
    serviceConfiguration.supported_transport_protocol_versions,
    [1]
  );
  assert.equal(service.status().relay_only_debug_enabled, false);
  assert.equal(service.status().quota.state, "normal");

  const suspendedCalls = [];
  const suspendedService = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p037-suspended-host",
    deviceToken: "p037-suspended-token",
    loopbackOrigin: "http://127.0.0.1:9903",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      suspendedCalls.push(url.pathname);
      if (url.pathname.endsWith("/host/quota")) {
        return Response.json({
          host_id: "p037-suspended-host",
          managed_hostname: "h-suspended.tunnel.oysterun.com",
          period_start: "2026-07-01",
          relay_egress_bytes: 10 * 1024 * 1024 * 1024,
          monthly_limit_bytes: 10 * 1024 * 1024 * 1024,
          warning_threshold_bytes: 8 * 1024 * 1024 * 1024,
          percent_used: 100,
          state: "relay_suspended",
          bootstrap_relay_allowed: false,
          turn_credential_allowed: false,
          stun_direct_allowed: true,
          explicit_direct_allowed: true,
          residual_turn_credential_max_seconds: 3600,
          transport_policy: transportPolicy(),
        });
      }
      throw new Error(`Unexpected suspended quota request: ${url.pathname}`);
    },
  });
  const suspendedConfiguration =
    await suspendedService.browserConfiguration();
  assert.deepEqual(suspendedCalls, ["/api/connectivity/host/quota"]);
  assert.deepEqual(suspendedConfiguration.ice_servers, [
    { urls: ["stun:stun.tunnel.oysterun.com:3478"] },
  ]);
  assert.equal(suspendedConfiguration.quota.state, "relay_suspended");
  assert.equal(suspendedConfiguration.turn_credential_expires_at, null);

  for (const {
    policy,
    expectedStatus,
  } of [
    {
      policy: transportPolicy({ webrtcEnabled: false }),
      expectedStatus: "managed_webrtc_not_enabled",
    },
    {
      policy: transportPolicy({ minVersion: 2, maxVersion: 2 }),
      expectedStatus: "managed_webrtc_protocol_incompatible",
    },
  ]) {
    const policyCalls = [];
    const policyService = new ManagedWebRtcSignalingService({
      backendUrl: "https://cloud.invalid",
      backendStage: "prod",
      deviceId: "p037-policy-host",
      deviceToken: "p037-policy-token",
      loopbackOrigin: "http://127.0.0.1:9903",
      buildCloudApiUrl: (base, path) => `${base}${path}`,
      fetchImpl: async (rawUrl) => {
        const url = new URL(rawUrl);
        policyCalls.push(url.pathname);
        if (url.pathname.endsWith("/host/quota")) {
          return Response.json({
            host_id: "p037-policy-host",
            managed_hostname: "h-policy.tunnel.oysterun.com",
            period_start: "2026-07-01",
            relay_egress_bytes: 0,
            monthly_limit_bytes: 10 * 1024 * 1024 * 1024,
            warning_threshold_bytes: 8 * 1024 * 1024 * 1024,
            percent_used: 0,
            state: "normal",
            bootstrap_relay_allowed: true,
            turn_credential_allowed: true,
            stun_direct_allowed: true,
            explicit_direct_allowed: true,
            residual_turn_credential_max_seconds: 3600,
            transport_policy: policy,
          });
        }
        throw new Error(`Unexpected policy request: ${url.pathname}`);
      },
    });
    const configuration = await policyService.browserConfiguration();
    assert.equal(configuration.status, expectedStatus);
    assert.equal(configuration.transport_protocol_version, null);
    assert.deepEqual(configuration.ice_servers, []);
    assert.deepEqual(policyCalls, ["/api/connectivity/host/quota"]);
  }

  const chromePath =
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({
    headless: true,
    executablePath: existsSync(chromePath) ? chromePath : undefined,
  });
  const page = await browser.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") {
      process.stderr.write(`[browser-console] ${message.text()}\n`);
    }
  });
  try {
    assert.equal(
      classifySelectedPath({
        local: { type: "host", protocol: "udp", address: "192.168.1.20" },
        remote: { type: "host", protocol: "udp", address: "192.168.1.30" },
      }),
      "lan"
    );
    assert.equal(
      classifySelectedPath({
        local: { type: "host", protocol: "udp", address: "fd00::20" },
        remote: { type: "host", protocol: "udp", address: "fd00::30" },
      }),
      "ipv6"
    );
    assert.equal(
      classifySelectedPath({
        local: { type: "srflx", protocol: "udp", address: "192.0.2.10" },
        remote: { type: "host", protocol: "udp", address: "198.51.100.10" },
      }),
      "stun_direct"
    );
    assert.equal(
      classifySelectedPath({
        local: { type: "host", protocol: "udp", address: "203.0.113.10" },
        remote: { type: "host", protocol: "udp", address: "198.51.100.10" },
      }),
      "stun_direct"
    );
    assert.equal(
      classifySelectedPath({
        local: { type: "relay", relayProtocol: "udp", address: "192.0.2.20" },
        remote: { type: "relay", protocol: "udp", address: "198.51.100.20" },
      }),
      "turn_udp"
    );
    assert.equal(
      classifySelectedPath({
        local: { type: "relay", relayProtocol: "tls", address: "192.0.2.30" },
        remote: { type: "relay", protocol: "tcp", address: "198.51.100.30" },
      }),
      "turn_tcp_tls"
    );
    // P563: node-datachannel shape; the browser's relay leg comes from its candidate priority.
    assert.equal(
      classifySelectedPath({
        local: { type: "srflx", transportType: "UDP", address: "192.0.2.40", priority: 1686052607 },
        remote: { type: "relay", transportType: "UDP", address: "198.51.100.40", priority: 8331007 },
      }),
      "turn_tcp_tls"
    );
    assert.equal(
      classifySelectedPath({
        local: { type: "srflx", transportType: "UDP", address: "192.0.2.41", priority: 1686052607 },
        remote: { type: "relay", transportType: "UDP", address: "198.51.100.41", priority: 41885439 },
      }),
      "turn_udp"
    );
    assert.equal(
      classifySelectedPath({
        local: { type: "relay", transportType: "UDP", address: "192.0.2.42", priority: 16777215 },
        remote: { type: "srflx", transportType: "UDP", address: "198.51.100.42", priority: 1686052607 },
      }),
      "turn_udp"
    );
    assert.deepEqual(
      sanitizeSelectedCandidatePair({
        local: {
          type: "relay",
          relayProtocol: "tls",
          address: "192.0.2.30",
          port: 50000,
        },
        remote: {
          type: "relay",
          protocol: "tcp",
          address: "198.51.100.30",
          port: 443,
        },
      }),
      {
        local_candidate_type: "relay",
        remote_candidate_type: "relay",
        transport_protocol: "tcp_tls",
      }
    );
    assert.equal(
      Object.hasOwn(
        sanitizeSelectedCandidatePair({
          local: {
            type: "host",
            protocol: "udp",
            address: "192.168.1.20",
            port: 50000,
          },
          remote: {
            type: "host",
            protocol: "udp",
            address: "192.168.1.30",
            port: 50001,
          },
        }),
        "address"
      ),
      false
    );
    await page.goto(origin);
    const browserPolicyErrors = await page.evaluate(() => {
      const errorCode = (configuration) => {
        try {
          window.p037ValidateConfiguration(configuration);
          return null;
        } catch (error) {
          return error.code;
        }
      };
      return {
        disabled: errorCode({ status: "managed_webrtc_not_enabled" }),
        incompatible: errorCode({
          status: "managed_webrtc_protocol_incompatible",
        }),
        oldHost: errorCode({
          status: "managed_webrtc_available",
          ice_servers: [],
        }),
      };
    });
    assert.deepEqual(browserPolicyErrors, {
      disabled: "managed_webrtc_not_enabled",
      incompatible: "managed_webrtc_protocol_incompatible",
      oldHost: "managed_webrtc_protocol_incompatible",
    });
    await page.evaluate((token) => {
      localStorage.setItem("oysterun_token", token);
    }, dashboardToken);
    const cloudCallCountBeforeDirect = cloudCalls.length;
    const directAdapterEvidence = await page.evaluate(async () => {
      const response = await window.p037DirectFetch("/echo?value=direct-http", {
        headers: { Authorization: `Bearer ${localStorage.oysterun_token}` },
      });
      return {
        result: await response.json(),
        status: window.p037DirectStatus(),
        managed_origin: window.p037ClassifyOrigin(
          "https://h-abcdefghijklmnop.tunnel.oysterun.com/app"
        ),
      };
    });
    assert.equal(directAdapterEvidence.result.via, "bootstrap_http");
    assert.equal(directAdapterEvidence.status.active_path_kind, "direct_host");
    assert.equal(directAdapterEvidence.status.managed_transport_enabled, false);
    assert.equal(
      directAdapterEvidence.status.transport_accounting.direct_request_count,
      1
    );
    assert.deepEqual(directAdapterEvidence.managed_origin, {
      kind: "managed_endpoint",
      managed_transport_enabled: true,
    });
    assert.equal(cloudCalls.length, cloudCallCountBeforeDirect);
    const bootstrapResult = await page.evaluate(async () => {
      const response = await window.p037ManagedFetch(
        "/echo?value=bootstrap",
        {
          headers: { Authorization: `Bearer ${localStorage.oysterun_token}` },
        }
      );
      return response.json();
    });
    assert.equal(bootstrapResult.via, "bootstrap_http");

    try {
      await page.waitForFunction(
        () =>
          window.p037ManagedStatus().active_path_kind === "webrtc" &&
          window.p037ManagedStatus().browser_peer_state === "connected",
        null,
        { timeout: 30_000 }
      );
    } catch (error) {
      const browserEvidence = await page.evaluate(() => ({
        status: window.p037ManagedStatus(),
        diagnostics: window.__oysterunManagedTransportDiagnostics,
      }));
      throw new Error(
        `${error.message}\nBrowser: ${JSON.stringify(browserEvidence)}\nHost: ${JSON.stringify(service.status())}\nCloud: ${JSON.stringify(cloudCalls)}`
      );
    }
    const webrtcResult = await page.evaluate(async () => {
      const response = await window.p037ManagedFetch("/echo?value=webrtc", {
        headers: { Authorization: `Bearer ${localStorage.oysterun_token}` },
      });
      return response.json();
    });
    assert.equal(webrtcResult.via, "webrtc_loopback");
    assert.equal(webrtcResult.value, "webrtc");
    assert.match(webrtcResult.request_id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(
      cloudCalls.map((call) => call.path),
      [
        "/api/connectivity/host/quota",
        "/api/connectivity/host/turn-credential",
        "/api/connectivity/host/browser-webrtc-ticket",
        "/api/connectivity/host/webrtc-ticket/consume",
      ]
    );
    assert.equal(service.status().active_peer_count, 1);
    assert.equal(
      service.status().transport_accounting.datachannel_request_count,
      1
    );
    assert.ok(
      service.status().transport_accounting.datachannel_response_bytes > 0
    );
    assert.equal(
      service.status().transport_accounting.endpoint_request_counts.other,
      1
    );
    assert.ok(
      service.status().transport_accounting.endpoint_response_bytes.other > 0
    );
    const browserTransportAccounting = await page.evaluate(
      () => window.p037ManagedStatus().transport_accounting
    );
    assert.equal(
      browserTransportAccounting.endpoint_request_counts.other.datachannel,
      1
    );
    assert.ok(
      browserTransportAccounting.endpoint_response_bytes.other.datachannel > 0
    );
    const stalePeerEvidence = await page.evaluate(async () => {
      const connection = window.p037ManagedConnection;
      const activePeer = connection.peer;
      const activeStatus = connection.status();
      const handled = await connection.handlePeerFailure(
        {
          connectionState: "closed",
          iceConnectionState: "closed",
        },
        {
          reason: "connection_closed",
          connectionId: "stale-peer-id",
          connectionAttemptId: "stale-attempt-id",
        }
      );
      return {
        handled,
        active_peer_preserved: connection.peer === activePeer,
        active_connection_id_preserved:
          connection.status().connection_id === activeStatus.connection_id,
        active_path_kind: connection.status().active_path_kind,
      };
    });
    assert.deepEqual(stalePeerEvidence, {
      handled: false,
      active_peer_preserved: true,
      active_connection_id_preserved: true,
      active_path_kind: "webrtc",
    });
    await page.waitForFunction(
      () =>
        window.__oysterunManagedTransportDiagnostics?.some(
          (entry) => entry.event_type === "stale_peer_event_ignored"
        ),
      null,
      { timeout: 5_000 }
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(service.status().active_peer_count, 1);
    assert.ok(
      service
        .status()
        .recent_transitions.some(
          (entry) => entry.event_type === "stale_peer_event_ignored"
        )
    );
    const preRestartEvidence = await page.evaluate(() => ({
      connection_id: window.p037ManagedStatus().connection_id,
      href: window.location.href,
    }));
    await page.evaluate(() =>
      window.p037ManagedConnection.restartWebRtc("stage7_network_changed")
    );
    await page.waitForFunction(
      (previousConnectionId) =>
        window.p037ManagedStatus().active_path_kind === "webrtc" &&
        window.p037ManagedStatus().browser_peer_state === "connected" &&
        window.p037ManagedStatus().connection_id !== previousConnectionId,
      preRestartEvidence.connection_id,
      { timeout: 30_000 }
    );
    const postRestartEvidence = await page.evaluate(async () => {
      const response = await window.p037ManagedFetch(
        "/echo?value=after-network-change",
        {
          headers: { Authorization: `Bearer ${localStorage.oysterun_token}` },
        }
      );
      return {
        result: await response.json(),
        connection_id: window.p037ManagedStatus().connection_id,
        href: window.location.href,
      };
    });
    assert.equal(postRestartEvidence.result.via, "webrtc_loopback");
    assert.equal(postRestartEvidence.result.value, "after-network-change");
    assert.notEqual(
      postRestartEvidence.connection_id,
      preRestartEvidence.connection_id
    );
    assert.equal(postRestartEvidence.href, preRestartEvidence.href);
    const staleDisconnectAfterReplacement = await page.evaluate(
      async (retiredConnectionId) => {
        const connection = window.p037ManagedConnection;
        const replacementConnectionId = connection.status().connection_id;
        const result = await connection.nativeJson(
          "/connectivity/webrtc/disconnect",
          {
            connection_id: retiredConnectionId,
            reason: "connection_failed",
          }
        );
        const response = await window.p037ManagedFetch(
          "/echo?value=after-stale-disconnect",
          {
            headers: {
              Authorization: `Bearer ${localStorage.oysterun_token}`,
            },
          }
        );
        window.history.pushState({}, "", "/app/settings");
        return {
          result,
          echo: await response.json(),
          replacement_connection_id: replacementConnectionId,
          active_connection_id: connection.status().connection_id,
          navigation_path: window.location.pathname,
        };
      },
      preRestartEvidence.connection_id
    );
    assert.deepEqual(staleDisconnectAfterReplacement.result, {
      status: "managed_webrtc_stale_disconnect_ignored",
      disconnected: false,
    });
    assert.equal(
      staleDisconnectAfterReplacement.active_connection_id,
      staleDisconnectAfterReplacement.replacement_connection_id
    );
    assert.equal(
      staleDisconnectAfterReplacement.echo.value,
      "after-stale-disconnect"
    );
    assert.equal(
      staleDisconnectAfterReplacement.echo.via,
      "webrtc_loopback"
    );
    assert.equal(staleDisconnectAfterReplacement.navigation_path, "/app/settings");
    assert.equal(service.status().active_peer_count, 1);
    const serializedStatus = JSON.stringify(service.status());
    assert.doesNotMatch(serializedStatus, /192\.0\.2\.|198\.51\.100\./);
    assert.doesNotMatch(serializedStatus, /p037-turn-password/);
    assert.doesNotMatch(serializedStatus, /candidate:/i);

    await page.evaluate(() => window.p037ManagedConnection.close());
    await page.waitForTimeout(100);
    assert.equal(service.status().active_peer_count, 0);
    process.stdout.write(
      `${JSON.stringify({
        status: "ok",
        bootstrap_first_usable: true,
        browser_owner_ticket_bound: true,
        cloud_signaling_mailbox_used: false,
        web_rtc_promoted_after_ready: true,
        loopback_host_auth_rechecked: true,
        one_foreground_peer: true,
        stale_peer_event_ignored: true,
        stale_disconnect_replacement_preserved: true,
        matching_disconnect_closes_current: true,
        local_navigation_during_stale_disconnect: true,
        network_change_without_page_reload: true,
        selected_path_redacted: true,
        durable_browser_diagnostic_recorded: serviceDiagnostics.some(
          (entry) => entry.event_type === "stale_peer_event_ignored"
        ),
      })}\n`
    );
  } finally {
    await page
      .evaluate(() => window.p037ManagedConnection?.close())
      .catch(() => {});
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => setTimeout(resolve, 100));
    shutdownNodeWebRtcRuntime();
  }
}

main().catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exitCode = 1;
});
