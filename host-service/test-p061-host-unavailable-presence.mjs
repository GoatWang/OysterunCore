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
let hostAvailable = false;
let hostRequestCount = 0;
let cloudPresenceCount = 0;
let cloudWaitCount = 0;
let releaseCloudWait;
const cloudWaitStarted = new Promise((resolve) => {
  releaseCloudWait = { started: resolve, recover: null };
});
const cloudRecovery = new Promise((resolve) => {
  releaseCloudWait.recover = resolve;
});

const fetchImpl = async (input) => {
  const url = new URL(String(input), managedOrigin);
  if (url.origin === cloudOrigin) {
    if (url.pathname.endsWith("/wait")) {
      cloudWaitCount += 1;
      releaseCloudWait.started();
      await cloudRecovery;
      return Response.json({
        schema_version: "oysterun.connectivity.route_presence.v1",
        route_status: "healthy",
        route_available: true,
        presence_revision: 2,
        changed: true,
        wait_timed_out: false,
      });
    }
    cloudPresenceCount += 1;
    return Response.json({
      schema_version: "oysterun.connectivity.route_presence.v1",
      route_status: "unavailable",
      route_available: false,
      presence_revision: 1,
      changed: false,
      wait_timed_out: false,
    });
  }
  hostRequestCount += 1;
  if (!hostAvailable) {
    return new Response(unavailableBody, {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(unavailableBody)),
      },
    });
  }
  if (url.pathname === "/health") {
    return Response.json({ status: "ok" });
  }
  return Response.json({ path: url.pathname, recovered: true });
};

const connection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  fetchImpl,
});
const statusTransitions = [];
const unsubscribeStatus = connection.subscribeStatus((status) => {
  statusTransitions.push(status.managed_host_unavailable === true);
});
connection.presenceConfiguration = {
  host_id: "host-p061",
  cloud_api_url: cloudOrigin,
  cloud_api_stage: "prod",
  route_token: "abcdefghijklmnop",
};

const sessionsRequest = connection.fetch("/sessions");
await cloudWaitStarted;
assert.equal(connection.status().managed_host_unavailable, true);
assert.equal(connection.status().presence_wait_active, true);
assert.deepEqual(
  statusTransitions,
  [false, true],
  "status subscribers must receive the unavailable transition once"
);
assert.equal(hostRequestCount, 1);
assert.equal(cloudPresenceCount, 1);
assert.equal(cloudWaitCount, 1);

const waitingRequests = Array.from({ length: 100 }, (_, index) =>
  connection.fetch(`/providers?waiter=${index}`)
);
await new Promise((resolve) => setTimeout(resolve, 10));
assert.equal(
  hostRequestCount,
  1,
  "confirmed unavailability must contain independent Host polling"
);

await assert.rejects(
  connection.fetch("/mail", { method: "POST", body: "{}" }),
  (error) => error.code === "managed_host_unavailable"
);
assert.equal(hostRequestCount, 1, "mutations must fail without replay");

const abortController = new AbortController();
const abortedRequest = connection.fetch("/agents/catalog", {
  signal: abortController.signal,
});
abortController.abort();
await assert.rejects(abortedRequest, (error) => error.name === "AbortError");
assert.equal(hostRequestCount, 1);

hostAvailable = true;
releaseCloudWait.recover();
const [sessionsResponse, ...waitingResponses] = await Promise.all([
  sessionsRequest,
  ...waitingRequests,
]);
assert.deepEqual(await sessionsResponse.json(), {
  path: "/sessions",
  recovered: true,
});
for (const response of waitingResponses) {
  assert.deepEqual(await response.json(), {
    path: "/providers",
    recovered: true,
  });
}
assert.equal(connection.status().managed_host_unavailable, false);
assert.equal(connection.status().presence_revision, 2);
assert.deepEqual(
  statusTransitions,
  [false, true, false],
  "status subscribers must receive one recovery transition"
);
assert.equal(
  hostRequestCount,
  103,
  "recovery performs one health confirmation and retries held reads once"
);
unsubscribeStatus();
await connection.close();

let genericRequestCount = 0;
const generic404Connection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  fetchImpl: async () => {
    genericRequestCount += 1;
    return new Response("<html><body>normal Host 404</body></html>", {
      status: 404,
      headers: { "Content-Type": "text/html" },
    });
  },
});
generic404Connection.presenceConfiguration = connection.presenceConfiguration;
const generic404 = await generic404Connection.fetch("/missing");
assert.equal(generic404.status, 404);
assert.equal(generic404Connection.status().managed_host_unavailable, false);
assert.equal(genericRequestCount, 1);
await generic404Connection.close();

let closeWaitStarted;
const closeWaitStart = new Promise((resolve) => {
  closeWaitStarted = resolve;
});
let closeWaitAbortObserved = false;
const closeDuringWaitConnection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  fetchImpl: async (input, init = {}) => {
    const url = new URL(String(input), managedOrigin);
    if (url.origin === cloudOrigin && url.pathname.endsWith("/wait")) {
      closeWaitStarted();
      return new Promise((_, reject) => {
        init.signal.addEventListener(
          "abort",
          () => {
            closeWaitAbortObserved = true;
            reject(
              new DOMException("The operation was aborted.", "AbortError")
            );
          },
          { once: true }
        );
      });
    }
    if (url.origin === cloudOrigin) {
      return Response.json({
        schema_version: "oysterun.connectivity.route_presence.v1",
        route_status: "unavailable",
        route_available: false,
        presence_revision: 1,
        changed: false,
        wait_timed_out: false,
      });
    }
    return new Response(unavailableBody, {
      status: 404,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  },
});
closeDuringWaitConnection.presenceConfiguration =
  connection.presenceConfiguration;
const heldDuringClose = closeDuringWaitConnection.fetch("/sessions");
await closeWaitStart;
await closeDuringWaitConnection.close();
await assert.rejects(
  heldDuringClose,
  (error) => error.code === "managed_host_connection_closed"
);
assert.equal(
  closeWaitAbortObserved,
  true,
  "closing the browser connection must abort the shared Cloud presence wait"
);

console.log("P061 Host unavailable presence gate tests passed");
