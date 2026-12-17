// P654 F1 (Verifier 2026-11-23): after a short absence from the App, the reply already at the Host waited ~20 s
// because the Matrix sync request sent before leaving stayed on the dead WebRTC path until its own deadline (Pixel:
// reply drawn 20.1 / 21.9 s after that request started, while WebRTC itself was rebuilt 3.6 s after return). A sync
// request still waiting on a WebRTC path being given up now moves to the new path at once; mutations do not move.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { BootstrapFetchTransport, OysterunLogicalHostConnection } from "./connectivity/logical-host-connection.mjs";

const SYNC = "/_matrix/client/v3/sync?since=s1&timeout=20000";

function setup({ transportRetireTimeoutMs = 35_000 } = {}) {
  const bootstrapCalls = [];
  const bootstrap = new BootstrapFetchTransport({
    origin: "https://h-p654.tunnel.oysterun.com",
    fetchImpl: async (url, init) => {
      bootstrapCalls.push({ path: new URL(url).pathname + new URL(url).search, method: init.method });
      return new Response(JSON.stringify({ next_batch: "s2" }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  // A WebRTC path that went silent while the App was in the background: nothing it carries ever answers.
  const deadRtc = { calls: [], closed: null, request(request) { this.calls.push(request.path); return new Promise(() => {}); }, async close(options) { this.closed = options; } };
  const diagnostics = [];
  const connection = new OysterunLogicalHostConnection({
    bootstrapTransport: bootstrap,
    diagnostic: (event) => diagnostics.push(event),
    transportRetireTimeoutMs,
  });
  const releaseSync = connection.acquireSyncOwner("routec-matrix-client");
  return { connection, bootstrap, bootstrapCalls, deadRtc, diagnostics, releaseSync };
}

const within = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} did not finish within ${ms} ms`)), ms)),
]);

test("a sync request waiting on a WebRTC path being given up is sent again on the new path at once", async () => {
  const { connection, bootstrapCalls, deadRtc, diagnostics } = setup();
  await connection.activateWebRtc({ transport: deadRtc, connectionId: "c1" });
  const paths = [];
  const sync = connection.request({ method: "GET", path: SYNC, headers: {} }, {
    requestId: "sync-1", syncOwnerId: "routec-matrix-client", timeoutMs: 30_000, onDispatch: ({ pathKind }) => paths.push(pathKind),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(deadRtc.calls, [SYNC], "the sync request first went to the WebRTC path");
  // The App comes back: the dead peer is given up for the bootstrap path.
  await within(connection.activateBootstrap({ reason: "peer_disconnected" }), 1000, "falling back");
  const result = await within(sync, 1000, "the moved sync request");
  assert.equal(result.response.status, 200);
  assert.deepEqual(bootstrapCalls, [{ path: SYNC, method: "GET" }], "sent again on the new path with the same since token");
  assert.deepEqual(paths, ["webrtc", "bootstrap"], "the caller is told which path carried each attempt");
  assert.ok(diagnostics.some((event) => event.event_type === "matrix_sync_request_moved" && event.from_path_kind === "webrtc" && event.to_path_kind === "bootstrap"));
  assert.ok(diagnostics.some((event) => event.event_type === "logical_transport_retired" && event.graceful === true), "the dead path retired without waiting for the moved request");
  assert.equal(connection.status().active_in_flight_request_count, 0);
});

test("a mutation in flight on that path is never sent again on another path", async () => {
  const { connection, bootstrapCalls, deadRtc } = setup({ transportRetireTimeoutMs: 100 });
  await connection.activateWebRtc({ transport: deadRtc, connectionId: "c1" });
  let settled = false;
  const ack = connection.request({ method: "POST", path: "/sessions/completed-message-read-ack", headers: {}, body: "{}" }, { requestId: "ack-1" });
  void ack.then(() => { settled = true; }, () => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await connection.activateBootstrap({ reason: "peer_disconnected" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(deadRtc.calls, ["/sessions/completed-message-read-ack"]);
  assert.deepEqual(bootstrapCalls, [], "the mutation stays with its own path");
  assert.equal(settled, false, "its outcome is still the original path's");
});

test("a sync request on a healthy path is not moved when nothing is given up", async () => {
  const { connection, bootstrapCalls, diagnostics } = setup();
  const result = await connection.request({ method: "GET", path: SYNC, headers: {} }, { requestId: "sync-2", syncOwnerId: "routec-matrix-client" });
  assert.equal(result.response.status, 200);
  assert.equal(bootstrapCalls.length, 1);
  assert.ok(!diagnostics.some((event) => event.event_type === "matrix_sync_request_moved"));
});
