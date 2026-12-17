// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

globalThis.window = {
  location: {
    href: "https://h-abcdefghijklmnop.tunnel.oysterun.com/app/sessions",
    origin: "https://h-abcdefghijklmnop.tunnel.oysterun.com",
  },
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener() {},
  removeEventListener() {},
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    onLine: true,
    connection: {
      addEventListener() {},
      removeEventListener() {},
    },
  },
});
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};

const { ManagedHostBrowserConnection } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);

const managedOrigin = window.location.origin;
const cloudOrigin = "https://api.oysterun.com";
const unavailableBody = `<!doctype html><html><head>
<meta name="oysterun-route-state" content="host-unavailable">
</head><body>Host unavailable</body></html>`;
const presenceConfiguration = {
  host_id: "host-p105",
  cloud_api_url: cloudOrigin,
  cloud_api_stage: "prod",
  route_token: "abcdefghijklmnop",
};

function unavailableResponse() {
  return new Response(unavailableBody, {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(unavailableBody)),
    },
  });
}

let matrixRequestCount = 0;
let healthProbeCount = 0;
let cloudWaitCount = 0;
const diagnostics = [];
const connection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  presenceHealthRecoveryDelaysMs: [1],
  diagnostic: (event) => diagnostics.push(event),
  fetchImpl: async (input, init = {}) => {
    const url = new URL(String(input), managedOrigin);
    if (url.origin === cloudOrigin) {
      if (url.pathname.endsWith("/wait")) {
        cloudWaitCount += 1;
        return await new Promise((_, reject) => {
          init.signal?.addEventListener(
            "abort",
            () =>
              reject(
                new DOMException("The operation was aborted.", "AbortError")
              ),
            { once: true }
          );
        });
      }
      return Response.json({
        schema_version: "oysterun.connectivity.route_presence.v1",
        route_status: "healthy",
        route_available: true,
        presence_revision: 7,
        changed: false,
        wait_timed_out: false,
      });
    }
    if (url.pathname === "/health") {
      healthProbeCount += 1;
      return healthProbeCount === 1
        ? unavailableResponse()
        : Response.json({ status: "ok" });
    }
    if (/^\/_matrix\/client\/[^/]+\/sync$/.test(url.pathname)) {
      matrixRequestCount += 1;
      return matrixRequestCount === 1
        ? unavailableResponse()
        : Response.json({ next_batch: "p105-recovered", rooms: { join: {} } });
    }
    return Response.json({ status: "ok" });
  },
});
connection.presenceConfiguration = presenceConfiguration;
connection.start = async () => {};

const syncRequest = connection.fetch(
  "/_matrix/client/v3/sync?timeout=30000"
);
const outcome = await Promise.race([
  syncRequest.then((response) => ({ kind: "response", response })),
  new Promise((resolve) =>
    setTimeout(() => resolve({ kind: "timeout" }), 100)
  ),
]);

if (outcome.kind === "timeout") {
  await connection.close();
  await assert.rejects(
    syncRequest,
    (error) =>
      ["AbortError", "managed_host_connection_closed"].includes(error?.name) ||
      ["AbortError", "managed_host_connection_closed"].includes(error?.code)
  );
  assert.fail(
    "a healthy Cloud route whose data plane recovered remained blocked on the 55-second presence wait"
  );
}

assert.deepEqual(await outcome.response.json(), {
  next_batch: "p105-recovered",
  rooms: { join: {} },
});
assert.equal(matrixRequestCount, 2);
assert.equal(healthProbeCount, 2);
assert.equal(
  cloudWaitCount,
  0,
  "healthy unchanged Cloud presence must not force a 55-second wait after the data plane recovers"
);
assert.equal(connection.status().managed_host_unavailable, false);
assert.ok(
  diagnostics.some(
    (event) => event.event_type === "managed_host_presence_recovered"
  )
);
assert.equal(
  diagnostics.filter(
    (event) => event.event_type === "matrix_sync_request_failed"
  ).length,
  1
);
assert.equal(
  diagnostics.find(
    (event) => event.event_type === "matrix_sync_request_failed"
  )?.error_code,
  "managed_host_route_unavailable_response"
);
assert.equal(
  diagnostics.filter(
    (event) => event.event_type === "matrix_sync_request_completed"
  ).length,
  1,
  "only the recovered 200 response may be reported as Matrix completion"
);
await connection.close();

const generic404Connection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  presenceHealthRecoveryDelaysMs: [1],
  fetchImpl: async () =>
    new Response("<html><body>ordinary Host application 404</body></html>", {
      status: 404,
      headers: { "Content-Type": "text/html" },
    }),
});
generic404Connection.presenceConfiguration = presenceConfiguration;
generic404Connection.start = async () => {};
const generic404 = await generic404Connection.fetch("/missing");
assert.equal(generic404.status, 404);
assert.equal(generic404Connection.status().managed_host_unavailable, false);
await generic404Connection.close();

let unchangedWaitStarted;
const unchangedWait = new Promise((resolve) => {
  unchangedWaitStarted = resolve;
});
let boundedFallbackHealthProbeCount = 0;
let boundedFallbackCloudWaitCount = 0;
const boundedFallbackConnection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  presenceHealthRecoveryDelaysMs: [1],
  fetchImpl: async (input, init = {}) => {
    const url = new URL(String(input), managedOrigin);
    if (url.origin === cloudOrigin) {
      if (url.pathname.endsWith("/wait")) {
        boundedFallbackCloudWaitCount += 1;
        unchangedWaitStarted();
        return await new Promise((_, reject) => {
          init.signal?.addEventListener(
            "abort",
            () =>
              reject(
                new DOMException("The operation was aborted.", "AbortError")
              ),
            { once: true }
          );
        });
      }
      return Response.json({
        schema_version: "oysterun.connectivity.route_presence.v1",
        route_status: "healthy",
        route_available: true,
        presence_revision: 11,
        changed: false,
        wait_timed_out: false,
      });
    }
    if (url.pathname === "/health") {
      boundedFallbackHealthProbeCount += 1;
    }
    return unavailableResponse();
  },
});
boundedFallbackConnection.presenceConfiguration = presenceConfiguration;
boundedFallbackConnection.start = async () => {};
const heldAfterBoundedRechecks = boundedFallbackConnection.fetch("/sessions");
await unchangedWait;
assert.equal(boundedFallbackHealthProbeCount, 2);
assert.equal(boundedFallbackCloudWaitCount, 1);
await boundedFallbackConnection.close();
await assert.rejects(
  heldAfterBoundedRechecks,
  (error) => error?.code === "managed_host_connection_closed"
);

process.stdout.write(
  `${JSON.stringify({
    status: "ok",
    route_owned_marker_classified: true,
    unchanged_cloud_presence_health_recheck: true,
    matrix_request_count: matrixRequestCount,
    health_probe_count: healthProbeCount,
    cloud_wait_count: cloudWaitCount,
    ordinary_application_404_preserved: true,
    bounded_rechecks_fall_back_to_cloud_wait: true,
  })}\n`
);
