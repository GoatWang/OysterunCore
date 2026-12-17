// P340 requirement 8 and 8b. While the Managed URL is marked unavailable and
// Cloud presence keeps reporting the route available (a short Tunnel outage or
// Relay restart), the page probes the Managed URL directly and ends the wait as
// soon as the Host answers. A refused "open Chat" is never sent while the mark
// is set, and is redone once when the Host is back.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";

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
  value: { onLine: true, connection: { addEventListener() {}, removeEventListener() {} } },
});
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};

const { ManagedHostBrowserConnection } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);
const { watchManagedHostReopen } = await import(
  "../dev/client/connectivity/managed-host-reopen.mjs"
);

const managedOrigin = window.location.origin;
const cloudOrigin = "https://api.oysterun.com";
const unavailableBody = `<!doctype html><html><head>
<meta name="oysterun-route-state" content="host-unavailable">
</head><body>Host unavailable</body></html>`;
const unavailableResponse = () =>
  new Response(unavailableBody, {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(unavailableBody)),
    },
  });

// Host is back `outageMs` after the first request; Cloud presence stays
// "available" and its wait never returns (a short outage leaves it unchanged).
function scenario({ outageMs, managedUrlProbeIntervalMs, withPresence = true, relayAnswersPosts = false }) {
  const startedAt = Date.now();
  const hostBack = () => Date.now() - startedAt >= outageMs;
  const counts = { health: 0, cloudWait: 0, cloud: 0, bootstrapPosts: 0, sendPosts: 0 };
  const diagnostics = [];
  const connection = new ManagedHostBrowserConnection({
    origin: managedOrigin,
    presenceHealthRecoveryDelaysMs: [1],
    managedUrlProbeIntervalMs,
    diagnostic: (event) => diagnostics.push(event),
    fetchImpl: async (input, init = {}) => {
      const url = new URL(String(input), managedOrigin);
      if (url.origin === cloudOrigin) {
        counts.cloud += 1;
        if (url.pathname.endsWith("/wait")) {
          counts.cloudWait += 1;
          return new Promise((_, reject) =>
            init.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("The operation was aborted.", "AbortError")),
              { once: true },
            ),
          );
        }
        return Response.json({
          schema_version: "oysterun.connectivity.route_presence.v1",
          route_status: "healthy",
          route_available: true,
          presence_revision: 3,
          changed: false,
          wait_timed_out: false,
        });
      }
      if (url.pathname === "/health") {
        counts.health += 1;
        return hostBack() ? Response.json({ status: "ok" }) : unavailableResponse();
      }
      if (url.pathname.startsWith("/routec/") || init.method === "POST") {
        counts.bootstrapPosts += 1;
      }
      if (/\/send\//.test(url.pathname)) counts.sendPosts += 1;
      // The Relay answers a request it could not deliver with its marker page.
      if (relayAnswersPosts && init.method === "POST" && !hostBack()) {
        return unavailableResponse();
      }
      if (/\/sync$/.test(url.pathname)) {
        return hostBack()
          ? Response.json({ next_batch: "p340", rooms: { join: {} } })
          : unavailableResponse();
      }
      return Response.json({ status: "ok" });
    },
  });
  connection.presenceConfiguration = withPresence
    ? {
        host_id: "host-p340",
        cloud_api_url: cloudOrigin,
        cloud_api_stage: "prod",
        route_token: "abcdefghijklmnop",
      }
    : null;
  connection.start = async () => {};
  connection.restartWebRtc = async () => {};
  return { connection, counts, diagnostics, startedAt };
}

test("the page reconnects within one probe interval of the Host coming back", async () => {
  const { connection, counts, diagnostics, startedAt } = scenario({
    outageMs: 150,
    managedUrlProbeIntervalMs: 40,
  });
  const sync = connection.fetch("/_matrix/client/v3/sync?timeout=30000");
  const response = await Promise.race([
    sync,
    new Promise((_, reject) => setTimeout(() => reject(new Error("no recovery")), 2_000)),
  ]);
  const recoveredAfterMs = Date.now() - startedAt;
  assert.equal(response.status, 200);
  assert.ok(recoveredAfterMs < 150 + 40 * 3, `recovered after ${recoveredAfterMs} ms`);
  assert.ok(counts.cloudWait >= 1, "the Cloud presence wait was pending");
  assert.ok(diagnostics.some((event) => event.event_type === "managed_host_presence_recovered"));
  assert.equal(connection.status().managed_host_unavailable, false);
  await connection.close();
});

test("control: without the direct probe the page still waits on Cloud", async () => {
  const { connection } = scenario({ outageMs: 150, managedUrlProbeIntervalMs: 60_000 });
  const sync = connection.fetch("/_matrix/client/v3/sync?timeout=30000");
  const outcome = await Promise.race([
    sync.then(() => "recovered", () => "rejected"),
    new Promise((resolve) => setTimeout(() => resolve("still waiting"), 600)),
  ]);
  assert.equal(outcome, "still waiting");
  assert.equal(connection.status().managed_host_unavailable, true);
  await connection.close();
  await sync.catch(() => {});
});

test("8b: an open-Chat POST is refused in the browser while marked unavailable and redone once when the Host is back", async () => {
  const { connection, counts } = scenario({ outageMs: 150, managedUrlProbeIntervalMs: 40 });
  // The first request marks the Host unavailable.
  const sync = connection.fetch("/_matrix/client/v3/sync?timeout=30000");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(connection.status().managed_host_unavailable, true);
  const postsBefore = counts.bootstrapPosts;
  const openChatError = await connection
    .fetch("/routec/host-scoped-cinny-session/bootstrap", { method: "POST", body: "{}" })
    .then(
      () => null,
      (error) => error,
    );
  assert.equal(openChatError?.code, "managed_host_unavailable");
  assert.equal(counts.bootstrapPosts, postsBefore, "the open-Chat request never left the browser");

  const listeners = new Set();
  const subscribe = (listener) => {
    listeners.add(listener);
    listener(connection.status());
    return () => listeners.delete(listener);
  };
  let reopened = 0;
  const stop = watchManagedHostReopen({ error: openChatError, subscribe, reopen: () => (reopened += 1) });
  await sync;
  for (const listener of [...listeners]) listener(connection.status());
  for (const listener of [...listeners]) listener(connection.status());
  assert.equal(reopened, 1, "redone exactly once");
  assert.equal(listeners.size, 0, "the watch ends after the redo");
  stop();
  await connection.close();
});

test("8b: other errors, or leaving the page first, never redo", () => {
  let reopened = 0;
  const statuses = [];
  const subscribe = (listener) => {
    statuses.push(listener);
    return () => {};
  };
  watchManagedHostReopen({ error: new Error("Route C Host request failed 500"), subscribe, reopen: () => (reopened += 1) });
  assert.equal(statuses.length, 0);

  const listeners = new Set();
  const stop = watchManagedHostReopen({
    error: Object.assign(new Error("unavailable"), { code: "managed_host_unavailable" }),
    subscribe: (listener) => {
      listeners.add(listener);
      listener({ managed_host_unavailable: true });
      return () => listeners.delete(listener);
    },
    reopen: () => (reopened += 1),
  });
  stop();
  for (const listener of [...listeners]) listener({ managed_host_unavailable: false });
  assert.equal(reopened, 0);
  assert.equal(listeners.size, 0);
});

// P340 8b on the iPhone App: the first open-Chat request reaches the Relay
// before the page has Cloud presence (WebRTC configuration stage) and the
// Relay answers it with the marker. The marker may follow a request that
// reached the Host; only the open-Chat bootstrap is opened again, once.
test("8b App: an open-Chat POST answered by the Relay marker before Cloud presence enters the wait and is reopened once", async () => {
  const { connection, counts } = scenario({
    outageMs: 150,
    managedUrlProbeIntervalMs: 40,
    withPresence: false,
    relayAnswersPosts: true,
  });
  assert.equal(connection.status().managed_host_unavailable, false);
  const openChat = () =>
    connection.fetch("/routec/matrix/host-scoped-cinny-session-bootstrap", { method: "POST", body: "{}" });
  const openChatError = await openChat().then(
    () => null,
    (error) => error,
  );
  assert.equal(openChatError?.code, "managed_host_unavailable");
  assert.equal(counts.bootstrapPosts, 1, "the first open-Chat request reached the Relay");
  assert.equal(connection.status().managed_host_unavailable, true, "the requirement-8 wait is active");

  const listeners = new Set();
  const subscribe = (listener) => {
    listeners.add(listener);
    listener(connection.status());
    return () => listeners.delete(listener);
  };
  let reopened = 0;
  const stop = watchManagedHostReopen({
    error: openChatError,
    subscribe,
    reopen: () => {
      reopened += 1;
      void openChat();
    },
  });
  await connection.waitForPresenceRecovery();
  for (const listener of [...listeners]) listener(connection.status());
  for (const listener of [...listeners]) listener(connection.status());
  assert.equal(connection.status().managed_host_unavailable, false);
  assert.ok(counts.health >= 1, "the direct Managed URL probe ended the wait");
  assert.equal(counts.cloud, 0, "no Cloud presence call without presence configuration");
  assert.equal(reopened, 1, "opened again exactly once");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(counts.bootstrapPosts, 2, "one original request and one reopen");
  stop();
  await connection.close();
});

test("8b App: a message send answered by the Relay marker is never resent", async () => {
  const { connection, counts } = scenario({
    outageMs: 150,
    managedUrlProbeIntervalMs: 40,
    withPresence: false,
    relayAnswersPosts: true,
  });
  const sendError = await connection
    .fetch("/_matrix/client/v3/rooms/!r:p340/send/m.room.message/txn1", { method: "POST", body: "{}" })
    .then(
      () => null,
      (error) => error,
    );
  assert.equal(sendError?.code, "managed_host_unavailable");
  // A safe read in the same outage waits and completes once the Host is back.
  const sync = await connection.fetch("/_matrix/client/v3/sync?timeout=30000");
  assert.equal(sync.status, 200);
  assert.equal(connection.status().managed_host_unavailable, false);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(counts.sendPosts, 1, "the send was not replayed");
  assert.equal(counts.cloud, 0);
  await connection.close();
});
