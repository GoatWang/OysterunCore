// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  BootstrapFetchTransport,
  OysterunLogicalHostConnection,
} from "./connectivity/logical-host-connection.mjs";

const paths = [
  "/sessions",
  "/session/messages?session_id=p037",
  "/explorer/list?path=/tmp",
  "/mail/items",
  "/scheduler/schedules",
  "/websites",
  "/terminal/sessions",
];

function responseBody(path) {
  return new TextEncoder().encode(JSON.stringify({ path, status: "ok" }));
}

async function main() {
  const bootstrapRequests = [];
  const bootstrap = new BootstrapFetchTransport({
    origin: "https://h-p037.tunnel.oysterun.com",
    fetchImpl: async (url, init) => {
      bootstrapRequests.push({ url, init });
      const path = new URL(url).pathname + new URL(url).search;
      return new Response(responseBody(path), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  const diagnostics = [];
  const connection = new OysterunLogicalHostConnection({
    bootstrapTransport: bootstrap,
    diagnostic: (event) => diagnostics.push(event),
  });

  for (const [index, path] of paths.entries()) {
    const result = await connection.request(
      { method: "GET", path, headers: { Authorization: "Bearer p037" } },
      { requestId: `p037-bootstrap-${index}` }
    );
    assert.equal(result.ok, true);
    assert.equal(result.response.status, 200);
    assert.equal(
      bootstrapRequests[index].init.headers.get("X-Oysterun-Request-Id"),
      `p037-bootstrap-${index}`
    );
  }
  assert.equal(
    bootstrapRequests
      .slice(0, paths.length)
      .every(({ init }) => !("cache" in init)),
    true,
    "ordinary bootstrap requests must preserve the browser's existing cache behavior"
  );
  await bootstrap.request(
    {
      method: "GET",
      path: "/_matrix/client/v3/sync?since=p440&timeout=30000",
      headers: { Authorization: "Bearer p440" },
    },
    { requestId: "p440-bootstrap-sync" }
  );
  assert.equal(
    bootstrapRequests.at(-1).init.cache,
    "no-store",
    "only bootstrap Matrix /sync must bypass Chrome's same-URL cache lock"
  );

  const webRtcRequests = [];
  let webRtcClosed = false;
  const webRtc = {
    async request(request, { requestId, timeoutMs }) {
      webRtcRequests.push({ request, requestId, timeoutMs });
      return {
        ok: true,
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: responseBody(request.path),
        },
      };
    },
    async close() {
      webRtcClosed = true;
    },
  };
  await connection.activateWebRtc({
    transport: webRtc,
    connectionId: "p037-webrtc-1",
  });
  for (const [index, path] of paths.entries()) {
    const result = await connection.request(
      { method: "GET", path, headers: { Authorization: "Bearer p037" } },
      { requestId: `p037-webrtc-${index}` }
    );
    assert.equal(result.ok, true);
    assert.equal(result.response.status, 200);
    assert.equal(webRtcRequests[index].requestId, `p037-webrtc-${index}`);
    assert.deepEqual(
      result.response.body,
      responseBody(path),
      `${path} transport adapters returned different content`
    );
  }

  const releaseSync = connection.acquireSyncOwner("routec-matrix-client");
  assert.throws(
    () => connection.acquireSyncOwner("duplicate-matrix-client"),
    /duplicate stream rejected/
  );
  await assert.rejects(
    () =>
      connection.request({
        method: "GET",
        path: "/_matrix/client/v3/sync?timeout=30000",
      }),
    /single active sync owner/
  );
  const syncResult = await connection.request(
    {
      method: "GET",
      path: "/_matrix/client/v3/sync?timeout=30000",
    },
    {
      requestId: "p037-sync-1",
      syncOwnerId: "routec-matrix-client",
      timeoutMs: 45_000,
    }
  );
  assert.equal(syncResult.response.status, 200);
  assert.equal(
    webRtcRequests.at(-1).timeoutMs,
    45_000,
    "request-specific Matrix sync timeout must reach the active WebRTC transport"
  );

  await connection.activateBootstrap({ reason: "peer_replacement" });
  assert.equal(webRtcClosed, true);
  assert.equal(connection.status().active_path_kind, "bootstrap");
  assert.equal(
    connection.status().matrix_sync_owner_id,
    "routec-matrix-client",
    "path changes must not create a second Matrix sync owner"
  );

  let finishInflight;
  const inflightFinished = new Promise((resolve) => {
    finishInflight = resolve;
  });
  let drainingWebRtcClosed = false;
  const drainingWebRtc = {
    async request() {
      await inflightFinished;
      return {
        ok: true,
        response: {
          status: 200,
          headers: {},
          body: responseBody("/mail/items"),
        },
      };
    },
    async close() {
      drainingWebRtcClosed = true;
    },
  };
  await connection.activateWebRtc({
    transport: drainingWebRtc,
    connectionId: "p037-webrtc-drain",
  });
  const inflightRequest = connection.request(
    { method: "GET", path: "/mail/items" },
    { requestId: "p037-inflight-before-fallback" }
  );
  const retirement = connection.activateBootstrap({
    reason: "forced_network_change",
  });
  assert.equal(
    drainingWebRtcClosed,
    false,
    "path migration must not close a transport with an in-flight request"
  );
  assert.equal(connection.status().active_path_kind, "bootstrap");
  assert.equal(connection.status().transition_state, "falling_back_bootstrap");
  finishInflight();
  await inflightRequest;
  await retirement;
  for (let attempt = 0; attempt < 20 && !drainingWebRtcClosed; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(drainingWebRtcClosed, true);
  assert.equal(connection.status().transition_state, "stable");

  releaseSync();
  await connection.close();

  assert.ok(
    diagnostics.some(
      (event) =>
        event.event_type === "active_path_changed" &&
        event.next_path_kind === "webrtc"
    )
  );
  process.stdout.write(
    `${JSON.stringify({
      status: "ok",
      parity_paths: paths,
      bootstrap_request_count: bootstrapRequests.length,
      webrtc_request_count: webRtcRequests.length,
      single_matrix_sync_owner: true,
      stable_request_ids: true,
      inflight_cross_path_retry: false,
      inflight_transport_drain_before_close: true,
    })}\n`
  );
}

main().catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exitCode = 1;
});
