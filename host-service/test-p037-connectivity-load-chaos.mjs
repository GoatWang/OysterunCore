// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  BootstrapFetchTransport,
  OysterunLogicalHostConnection,
} from "./connectivity/logical-host-connection.mjs";

const cycleCount = 40;
const requestsPerPath = 8;
const seenRequestIds = new Set();
let webRtcCloseCount = 0;

function recordRequestId(requestId) {
  assert.ok(requestId, "every request must retain a stable request id");
  assert.equal(
    seenRequestIds.has(requestId),
    false,
    `request id was dispatched twice: ${requestId}`
  );
  seenRequestIds.add(requestId);
}

function responseFor(path) {
  return {
    ok: true,
    response: {
      status: 200,
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode(JSON.stringify({ path, status: "ok" })),
    },
  };
}

const bootstrap = new BootstrapFetchTransport({
  origin: "https://h-p037-load.tunnel.oysterun.com",
  fetchImpl: async (url, init) => {
    recordRequestId(init.headers.get("X-Oysterun-Request-Id"));
    const parsed = new URL(url);
    return new Response(
      JSON.stringify({ path: parsed.pathname, status: "ok" }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }
    );
  },
});

const diagnostics = [];
const connection = new OysterunLogicalHostConnection({
  bootstrapTransport: bootstrap,
  diagnostic: (event) => diagnostics.push(event),
});
const releaseSync = connection.acquireSyncOwner("p037-load-sync-owner");

for (let cycle = 0; cycle < cycleCount; cycle += 1) {
  const webRtc = {
    async request(request, { requestId }) {
      recordRequestId(requestId);
      return responseFor(request.path);
    },
    async close() {
      webRtcCloseCount += 1;
    },
  };
  await connection.activateWebRtc({
    transport: webRtc,
    connectionId: `p037-load-webrtc-${cycle}`,
  });

  await Promise.all(
    Array.from({ length: requestsPerPath }, (_, index) =>
      connection.request(
        {
          method: "GET",
          path: `/session/messages?cycle=${cycle}&index=${index}`,
        },
        { requestId: `webrtc-${cycle}-${index}` }
      )
    )
  );
  await connection.request(
    {
      method: "GET",
      path: "/_matrix/client/v3/sync?timeout=30000",
    },
    {
      requestId: `webrtc-sync-${cycle}`,
      syncOwnerId: "p037-load-sync-owner",
    }
  );

  await connection.activateBootstrap({
    reason: `bounded_fallback_storm_${cycle}`,
  });
  await Promise.all(
    Array.from({ length: requestsPerPath }, (_, index) =>
      connection.request(
        {
          method: "GET",
          path: `/mail/items?cycle=${cycle}&index=${index}`,
        },
        { requestId: `bootstrap-${cycle}-${index}` }
      )
    )
  );
  await connection.request(
    {
      method: "GET",
      path: "/_matrix/client/v3/sync?timeout=30000",
    },
    {
      requestId: `bootstrap-sync-${cycle}`,
      syncOwnerId: "p037-load-sync-owner",
    }
  );
  assert.equal(
    connection.status().matrix_sync_owner_id,
    "p037-load-sync-owner"
  );
}

const expectedRequestCount =
  cycleCount * (requestsPerPath + 1) * 2;
assert.equal(seenRequestIds.size, expectedRequestCount);
assert.equal(webRtcCloseCount, cycleCount);
assert.equal(connection.status().active_path_kind, "bootstrap");
assert.ok(
  diagnostics.filter((event) => event.event_type === "active_path_changed")
    .length >= cycleCount * 2
);

releaseSync();
await connection.close();

process.stdout.write(
  `${JSON.stringify({
    status: "ok",
    bounded_cycles: cycleCount,
    requests: seenRequestIds.size,
    duplicate_request_ids: 0,
    duplicate_sync_owners: 0,
    web_rtc_transports_drained: webRtcCloseCount,
    final_path: "bootstrap",
  })}\n`
);
