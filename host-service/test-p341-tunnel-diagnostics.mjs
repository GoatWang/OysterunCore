// P341: the harmless frpc "invalid NewWorkConn" line is not a Tunnel failure,
// and the Host accepts the browser's Managed down/recovered diagnostics.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FrpAgent } from "./frp-agent.mjs";
import {
  BROWSER_DIAGNOSTIC_EVENT_TYPES,
  BROWSER_PROVIDER_CHECK_DIAGNOSTIC_EVENT_TYPES,
  ManagedWebRtcSignalingService,
  normalizeBrowserTransportDiagnostic,
} from "./connectivity/webrtc-signaling-service.mjs";
import {
  REPORTED_DIAGNOSTIC_EVENTS,
  sanitizeBrowserTransportDiagnostic,
} from "../dev/client/connectivity/managed-host-browser.mjs";

const SPARE_WORK_CONN_LINE =
  "2026-10-18 07:52:31.120 [W] [client/control.go:144] [5f1c2d3e4a5b6c7d] StartWorkConn contains error: invalid NewWorkConn";

function newAgent() {
  return new FrpAgent({
    deviceId: "host-p341",
    backendUrl: "https://api.oysterun.com",
    localPort: 9903,
    heartbeatInterval: 60_000,
    deviceToken: "device-token",
  });
}

function captureConsole(run) {
  const lines = { log: [], error: [] };
  const original = { log: console.log, error: console.error };
  console.log = (...args) => lines.log.push(args.join(" "));
  console.error = (...args) => lines.error.push(args.join(" "));
  try {
    run();
  } finally {
    console.log = original.log;
    console.error = original.error;
  }
  return lines;
}

for (const stream of ["stdout", "stderr"]) {
  test(`P341 frpc invalid NewWorkConn on ${stream} is logged at info and is not a failure`, () => {
    const agent = newAgent();
    const before = { last_error: agent.status.last_error, recent_failures: [...agent.status.recent_failures] };
    const lines = captureConsole(() => agent._handleLogLine(SPARE_WORK_CONN_LINE, { stream }));
    assert.equal(agent.status.last_error, before.last_error);
    assert.deepEqual(agent.status.recent_failures, before.recent_failures);
    assert.deepEqual(lines.error, []);
    assert.equal(lines.log.length, 1);
    assert.match(lines.log[0], /^\[frp-agent\] Relay discarded a spare work connection: .*invalid NewWorkConn/);
  });
}

test("P341 a real frpc error is still recorded as a failure", () => {
  const agent = newAgent();
  const line = "[E] [client/service.go:295] login to server failed: authorization failed";
  const lines = captureConsole(() => {
    agent._handleLogLine(SPARE_WORK_CONN_LINE);
    agent._handleLogLine(line);
  });
  assert.equal(agent.status.last_error, line);
  assert.deepEqual(agent.status.recent_failures, [line]);
  assert.ok(lines.error.some((entry) => entry.startsWith("[frp-agent] FRPC failure:")));
});

test("P341 every browser-reported diagnostic event is on the Host allow list", () => {
  assert.deepEqual(
    [...REPORTED_DIAGNOSTIC_EVENTS].filter(
      (eventType) =>
        !BROWSER_DIAGNOSTIC_EVENT_TYPES.has(eventType) &&
        !BROWSER_PROVIDER_CHECK_DIAGNOSTIC_EVENT_TYPES.has(eventType)
    ),
    []
  );
  for (const eventType of REPORTED_DIAGNOSTIC_EVENTS) {
    const browserEvent = sanitizeBrowserTransportDiagnostic({ event_type: eventType });
    assert.equal(normalizeBrowserTransportDiagnostic(browserEvent).event_type, eventType);
  }
});

function newService(cloudReports) {
  const diagnostics = [];
  const service = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p341-host",
    deviceToken: "p341-host-token",
    loopbackOrigin: "http://127.0.0.1:9",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    cloudDiagnosticReportingEnabled: true,
    fetchImpl: async (rawUrl, init) => {
      cloudReports.push({ path: new URL(rawUrl).pathname, body: JSON.parse(init.body) });
      return Response.json({ status: "recorded" });
    },
    diagnostic: (event) => diagnostics.push(event),
  });
  return { service, diagnostics };
}

test("P341 Managed down/recovered browser events are recorded with sanitized fields", async () => {
  const cloudReports = [];
  const { service, diagnostics } = newService(cloudReports);
  for (const [eventType, reason] of [
    ["managed_host_unavailable_detected", "relay_unavailable_marker"],
    ["managed_host_presence_recovered", "connector_presence_healthy"],
  ]) {
    const recorded = service.recordBrowserDiagnostic("browser-hash", {
      event_type: eventType,
      reason,
      initiator: "network",
      connection_id: "bad value with spaces",
      ice_candidate: "candidate:secret",
      token: "secret-token",
    });
    assert.deepEqual(recorded, { event_type: eventType, source: "browser", reason, initiator: "network" });
  }
  assert.deepEqual(
    diagnostics.map((event) => [event.event_type, event.reason, event.source]),
    [
      ["managed_host_unavailable_detected", "relay_unavailable_marker", "browser"],
      ["managed_host_presence_recovered", "connector_presence_healthy", "browser"],
    ]
  );
  for (const event of diagnostics) {
    assert.equal(Object.hasOwn(event, "token"), false);
    assert.equal(Object.hasOwn(event, "ice_candidate"), false);
    assert.equal(Object.hasOwn(event, "connection_id"), false);
  }
  assert.deepEqual(
    service.recentTransitions.map((transition) => transition.event_type),
    ["managed_host_unavailable_detected", "managed_host_presence_recovered"]
  );
  await service.cloudDiagnosticFlushPromise;
  assert.deepEqual(cloudReports, [], "presence events stay in Host diagnostics only");
});

test("P341 an unknown browser event is still rejected and the rejection names it (sanitized)", () => {
  const cloudReports = [];
  const { service, diagnostics } = newService(cloudReports);
  assert.throws(
    () => service.recordBrowserDiagnostic("browser-hash", { event_type: "managed_future_event" }),
    { message: "Browser transport diagnostic event type is not allowed: managed_future_event" }
  );
  assert.throws(
    () => normalizeBrowserTransportDiagnostic({ event_type: "<script>alert(1)</script>" }),
    { message: "Browser transport diagnostic event type is not allowed: unrecognized" }
  );
  assert.deepEqual(diagnostics, []);
});

test("P341 the Host log record list includes the Managed down/recovered events", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const start = server.indexOf("const MANAGED_WEBRTC_LOG_EVENT_TYPES = new Set([");
  const list = server.slice(start, server.indexOf("]);", start));
  for (const eventType of ["managed_host_unavailable_detected", "managed_host_presence_recovered"]) {
    assert.ok(list.includes(`"${eventType}"`), eventType);
  }
});
