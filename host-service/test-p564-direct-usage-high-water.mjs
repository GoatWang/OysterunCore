// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P564: node-datachannel's byte counters read 0 once a peer has closed (the browser went
// away, for example around a Host restart). The Host's later usage report (the final one
// at cleanup, or a re-queued one) then fell below the Cloud cursor for that connection and
// was rejected with 409 connectivity_transport_usage_counter_regressed, losing the bytes
// since the last accepted report. A report now never falls below what the peer already
// counted, and the counters are also read at every peer/ICE state change. The Cloud check
// is unchanged: a real regression is still rejected (stubbed here exactly like
// backend/app/services/connectivity_authority.py).
import assert from "node:assert/strict";
import test from "node:test";
import { ManagedWebRtcSignalingService } from "./connectivity/webrtc-signaling-service.mjs";
import { TransportUsageCircuitStore } from "./connectivity/transport-usage-circuit-store.mjs";

// The Cloud's per-connection cursor: smaller counters are rejected, never re-based.
function cloudStub() {
  const cursors = new Map();
  const accepted = [];
  const rejected = [];
  return {
    accepted,
    rejected,
    total: () => accepted.reduce((sum, r) => ({ in: sum.in + r.ingress_delta, out: sum.out + r.egress_delta }), { in: 0, out: 0 }),
    fetchImpl: async (rawUrl, init) => {
      const body = JSON.parse(init.body);
      const cursor = cursors.get(body.connection_id_hash);
      if (cursor && (body.ingress_bytes < cursor.in || body.egress_bytes < cursor.out)) {
        rejected.push(body);
        return Response.json({ detail: "connectivity_transport_usage_counter_regressed" }, { status: 409 });
      }
      const ingress_delta = body.ingress_bytes - (cursor?.in || 0);
      const egress_delta = body.egress_bytes - (cursor?.out || 0);
      cursors.set(body.connection_id_hash, { in: body.ingress_bytes, out: body.egress_bytes });
      accepted.push({ ...body, ingress_delta, egress_delta });
      return Response.json({ status: "recorded", ingress_delta_bytes: ingress_delta, egress_delta_bytes: egress_delta });
    },
  };
}

function service(cloud) {
  return new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p564-host",
    deviceToken: "p564-host-token",
    loopbackOrigin: "http://127.0.0.1:9903",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    diagnostic: () => {},
    fetchImpl: cloud.fetchImpl,
    transportUsageCircuitStore: new TransportUsageCircuitStore(),
  });
}

// A peer whose counters read 0 once it is closed, as node-datachannel's do.
function peerRecord(connectionId) {
  const counters = { bytes_sent: 0, bytes_received: 0, closed: false };
  const peer = {
    connectionId,
    stats: () => (counters.closed
      ? { bytes_sent: 0, bytes_received: 0, rtt_ms: null }
      : { bytes_sent: counters.bytes_sent, bytes_received: counters.bytes_received, rtt_ms: 3 }),
    selectedCandidatePair: () => null,
    close: () => {},
    state: () => (counters.closed ? "closed" : "connected"),
    iceState: () => "connected",
  };
  const record = {
    browserReferenceHash: `${connectionId}-browser`,
    clientInstanceId: `${connectionId}-client`,
    connectionAttemptId: `${connectionId}-attempt`,
    peer,
    logicalTransport: null,
    createdAt: new Date().toISOString(),
    connectedAt: new Date().toISOString(),
    selectedPath: "stun_direct",
    transportUsageReportTimer: null,
    transportUsageReportPromise: null,
    transportUsagePending: null,
    transportUsagePendingFinal: false,
    transportUsageLastAcked: null,
    transportUsageHighWater: { bytes_sent: 0, bytes_received: 0 },
  };
  return { counters, record };
}

async function report(svc, record, options) {
  svc.queueStunDirectUsageReport(record, options);
  await record.transportUsageReportPromise;
}

test("P564 a report after the peer has closed (counters read 0) is accepted and counts nothing twice", async () => {
  const cloud = cloudStub();
  const svc = service(cloud);
  const { counters, record } = peerRecord("p564-closed-after-report");
  counters.bytes_sent = 1_000;
  counters.bytes_received = 4_000;
  await report(svc, record);
  counters.closed = true; // the browser side went away; node-datachannel now reads 0
  await report(svc, record, { final: true });
  await report(svc, record);
  assert.deepEqual(cloud.rejected, [], "no counter_regressed rejection");
  assert.deepEqual(cloud.total(), { in: 4_000, out: 1_000 }, "the counted total is exact");
});

test("P564 bytes counted before the close but after the last report are not lost", async () => {
  const cloud = cloudStub();
  const svc = service(cloud);
  const { counters, record } = peerRecord("p564-bytes-before-close");
  counters.bytes_sent = 500;
  counters.bytes_received = 2_000;
  await report(svc, record);
  // More traffic, read at a peer/ICE state change (before the counters reset), then close.
  counters.bytes_sent = 900;
  counters.bytes_received = 3_500;
  record.transportUsageHighWater.bytes_sent = Math.max(record.transportUsageHighWater.bytes_sent, counters.bytes_sent);
  record.transportUsageHighWater.bytes_received = Math.max(record.transportUsageHighWater.bytes_received, counters.bytes_received);
  counters.closed = true;
  await report(svc, record, { final: true });
  assert.deepEqual(cloud.rejected, []);
  assert.deepEqual(cloud.total(), { in: 3_500, out: 900 }, "the final report carries the last counted bytes");
});

test("P564 a new peer after a Host restart reports on its own connection id from zero", async () => {
  const cloud = cloudStub();
  const svc = service(cloud);
  const before = peerRecord("p564-before-restart");
  before.counters.bytes_sent = 300;
  before.counters.bytes_received = 700;
  await report(svc, before.record);
  const after = peerRecord("p564-after-restart"); // new random id, counters from 0
  after.counters.bytes_sent = 40;
  after.counters.bytes_received = 90;
  await report(svc, after.record);
  assert.deepEqual(cloud.rejected, []);
  assert.notEqual(cloud.accepted[0].connection_id_hash, cloud.accepted[1].connection_id_hash);
  assert.deepEqual(cloud.total(), { in: 790, out: 340 });
});

test("P564 the Cloud check itself still rejects a real regression", async () => {
  const cloud = cloudStub();
  const svc = service(cloud);
  const { counters, record } = peerRecord("p564-real-regression");
  counters.bytes_sent = 100;
  counters.bytes_received = 100;
  await report(svc, record);
  record.transportUsageHighWater = null; // a reporter without the P564 guard
  counters.bytes_sent = 10;
  counters.bytes_received = 10;
  await report(svc, record);
  assert.equal(cloud.rejected.length, 1, "the unchanged Cloud rule rejects a smaller counter");
});

test("P564 every peer/ICE state change refreshes the high-water mark while the counters still hold", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./connectivity/webrtc-signaling-service.mjs", import.meta.url), "utf8");
  assert.match(
    source,
    /diagnostic: \(event\) => \{\n\s*\/\/ P564[^\n]*\n[^\n]*\n\s*if \(peerForUsage && \/_state_changed\$\/\.test\(String\(event\?\.event_type \|\| ""\)\)\) \{\n\s*readPeerUsageHighWater\(usageHighWater, peerForUsage\);/
  );
  assert.match(source, /transportUsageHighWater: usageHighWater,/);
});
