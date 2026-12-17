// P676 scope correction 1 (2026-11-29): after a failed WebRTC request the P463
// /health probe keeps the connection while data still arrives on it, and
// rebuilds as before when nothing arrives. The other probe reasons keep the
// plain 2 s probe. Browser client with a fake transport (P463 harness).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";

globalThis.document = {
  visibilityState: "visible",
  addEventListener: () => {},
  removeEventListener: () => {},
};
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {} };
globalThis.RTCPeerConnection = function RTCPeerConnection() {};
globalThis.window ??= globalThis;
globalThis.location = new URL("https://host.invalid/app/sessions");

const { ManagedHostBrowserConnection } = await import("../dev/client/connectivity/managed-host-browser.mjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// healthAfterMs: when /health answers (null = never). dataFlowsForMs: how long
// frames keep arriving after the probe starts.
function connectionWith({ healthAfterMs, dataFlowsForMs }) {
  const diagnostics = [];
  const connection = new ManagedHostBrowserConnection({
    origin: "https://host.invalid",
    fetchImpl: async () => Response.json({ status: "ok" }),
    diagnostic: (event) => diagnostics.push(event),
    managedHealthProbeTimeoutMs: 300,
  });
  const restarts = [];
  connection.restartWebRtc = async (reason) => { restarts.push(reason); return true; };
  connection.logicalConnection.status = () => ({ active_path_kind: "webrtc", transition_state: "stable" });
  connection.peer = { connectionState: "connected", iceConnectionState: "connected" };
  connection.activeConnection = { connectionId: "p676-c1", connectionAttemptId: "a", connectedAt: Date.now() };
  const timers = [];
  const transport = {
    closed: false,
    failedError: null,
    lastReceivedAt: Date.now(),
    probes: [],
    request: (request, { timeoutMs }) => {
      transport.probes.push(timeoutMs);
      assert.equal(request.path, "/health");
      const startedAt = Date.now();
      const flow = setInterval(() => {
        if (Date.now() - startedAt < dataFlowsForMs) transport.lastReceivedAt = Date.now();
      }, 50);
      timers.push(flow);
      return new Promise((resolve, reject) => {
        if (healthAfterMs !== null && healthAfterMs <= timeoutMs) timers.push(setTimeout(() => resolve({}), healthAfterMs));
        timers.push(setTimeout(() => reject(new Error("Request p timed out")), timeoutMs));
      });
    },
  };
  connection.webRtcTransport = transport;
  const done = () => timers.forEach((timer) => { clearInterval(timer); clearTimeout(timer); });
  return { connection, diagnostics, restarts, transport, done };
}

const trigger = (diagnostics, reason) =>
  diagnostics.filter((event) => event.event_type === "managed_webrtc_restart_trigger" && event.reason === reason);

test("request failed, /health queued behind data that keeps arriving: kept, decision logged", async () => {
  const { connection, diagnostics, restarts, done } = connectionWith({ healthAfterMs: 1_200, dataFlowsForMs: 1_200 });
  const rebuilt = await connection.confirmSelectedWebRtcPath("webrtc_request_failed");
  done();
  assert.equal(rebuilt, false);
  assert.deepEqual(restarts, []);
  const [event] = trigger(diagnostics, "webrtc_request_failed");
  assert.equal(event.result, "preserved");
  assert.equal(event.decision, "keep_progress");
  assert.ok(event.duration_ms >= 1_100, JSON.stringify(event));
  assert.equal(event.selected_path, "webrtc");
});

test("request failed, no data and no /health answer: rebuilt at the old probe limit", async () => {
  const { connection, diagnostics, restarts, transport, done } = connectionWith({ healthAfterMs: null, dataFlowsForMs: 0 });
  transport.lastReceivedAt = Date.now() - 5_000;
  const startedAt = Date.now();
  await connection.confirmSelectedWebRtcPath("webrtc_request_failed");
  done();
  assert.deepEqual(restarts, ["webrtc_request_failed"]);
  assert.ok(Date.now() - startedAt < 700, `rebuilt after ${Date.now() - startedAt} ms`);
  const [event] = trigger(diagnostics, "webrtc_request_failed");
  assert.equal(event.result, "restart");
  assert.equal(event.decision, "rebuild_dead");
  assert.equal(event.health_failed_check, "health_probe_unanswered");
});

test("request failed, data stops before /health answers: rebuilt about 2 s after the last frame", async () => {
  const { connection, diagnostics, restarts, done } = connectionWith({ healthAfterMs: null, dataFlowsForMs: 500 });
  const startedAt = Date.now();
  await connection.confirmSelectedWebRtcPath("webrtc_request_failed");
  done();
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(restarts, ["webrtc_request_failed"]);
  assert.ok(elapsed >= 2_400 && elapsed < 3_200, `rebuilt after ${elapsed} ms`);
  assert.equal(trigger(diagnostics, "webrtc_request_failed")[0].decision, "rebuild_dead");
});

test("request failed, /health answers within the probe limit: kept as before (health_answered)", async () => {
  const { connection, diagnostics, restarts, done } = connectionWith({ healthAfterMs: 50, dataFlowsForMs: 0 });
  await connection.confirmSelectedWebRtcPath("webrtc_request_failed");
  done();
  assert.deepEqual(restarts, []);
  assert.equal(trigger(diagnostics, "webrtc_request_failed")[0].decision, "health_answered");
});

test("peer disconnected keeps the plain probe: rebuilt at the probe limit even while data arrives", async () => {
  const { connection, diagnostics, restarts, transport, done } = connectionWith({ healthAfterMs: 1_200, dataFlowsForMs: 1_200 });
  await connection.confirmSelectedWebRtcPath("peer_disconnected");
  done();
  assert.deepEqual(transport.probes, [300]);
  assert.deepEqual(restarts, ["peer_disconnected"]);
  const [event] = trigger(diagnostics, "peer_disconnected");
  assert.equal(event.health_failed_check, "health_probe_unanswered");
  assert.equal(event.decision, undefined);
});
