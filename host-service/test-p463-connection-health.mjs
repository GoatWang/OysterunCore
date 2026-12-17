// P463 items 1, 2, 4, 6: a connection is rebuilt only when it really stopped
// answering; a short background keeps it; a closing page tells the Host; a read
// interrupted by a rebuild is sent again and a write never is.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const documentListeners = new Map();
const windowListeners = new Map();
globalThis.document = {
  visibilityState: "visible",
  addEventListener: (name, listener) => documentListeners.set(name, listener),
  removeEventListener: () => {},
};
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
globalThis.addEventListener = (name, listener) => windowListeners.set(name, listener);
globalThis.removeEventListener = () => {};
const storage = new Map([["oysterun_token", "p463-token"]]);
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {} };
globalThis.RTCPeerConnection = function RTCPeerConnection() {};
globalThis.window ??= globalThis;
globalThis.location = new URL("https://host.invalid/app/sessions");

const { ManagedHostBrowserConnection } = await import("../dev/client/connectivity/managed-host-browser.mjs");

function healthyConnection({ answers = true, graceMs = 5, fetchImpl } = {}) {
  document.visibilityState = "visible";
  const diagnostics = [];
  const connection = new ManagedHostBrowserConnection({
    origin: "https://host.invalid",
    fetchImpl: fetchImpl || (async () => Response.json({ status: "ok" })),
    diagnostic: (event) => diagnostics.push(event),
    managedBackgroundGraceMs: graceMs,
  });
  const restarts = [];
  connection.restartWebRtc = async (reason, options) => {
    restarts.push({ reason, options });
    return true;
  };
  connection.logicalConnection.status = () => ({ active_path_kind: "webrtc", transition_state: "stable" });
  connection.peer = { connectionState: "connected", iceConnectionState: "connected" };
  const state = { answers, probes: 0 };
  connection.webRtcTransport = {
    closed: false,
    failedError: null,
    request: async (request) => {
      state.probes += 1;
      assert.equal(request.path, "/health");
      if (!state.answers) throw new Error("no answer");
      return {};
    },
  };
  connection.activeConnection = { connectionId: "p463-connection", connectionAttemptId: "a", connectedAt: Date.now() };
  return { connection, diagnostics, restarts, state };
}

const triggers = (diagnostics) =>
  diagnostics.filter((event) => event.event_type === "managed_webrtc_restart_trigger").map((event) => [event.reason, event.result]);

test("a browser network event keeps a connection that answers, with no probe needed", async () => {
  const { connection, restarts, state, diagnostics } = healthyConnection();
  await connection.handleNetworkChange("browser_network_changed");
  await connection.handleNetworkChange("browser_online");
  assert.deepEqual(restarts, []);
  assert.equal(state.probes, 0);
  assert.deepEqual(triggers(diagnostics), [["browser_network_changed", "preserved"], ["browser_online", "preserved"]]);
});

test("offline still closes at once", async () => {
  const { connection, restarts } = healthyConnection();
  await connection.handleNetworkChange("browser_offline");
  assert.equal(restarts[0].reason, "browser_offline");
});

test("a short background keeps the connection and checks it on return", async () => {
  const { connection, restarts, state } = healthyConnection({ graceMs: 50 });
  document.visibilityState = "hidden";
  await documentListeners.get("visibilitychange")();
  document.visibilityState = "visible";
  await documentListeners.get("visibilitychange")();
  await connection.healthProbePromise;
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.deepEqual(restarts, []);
  assert.equal(state.probes, 1);
});

test("a return to a connection that does not answer rebuilds it once", async () => {
  const { connection, restarts, diagnostics } = healthyConnection({ answers: false, graceMs: 50 });
  document.visibilityState = "hidden";
  await documentListeners.get("visibilitychange")();
  document.visibilityState = "visible";
  await documentListeners.get("visibilitychange")();
  await windowListeners.get("focus")();
  await connection.healthProbePromise;
  assert.deepEqual(restarts.map((entry) => entry.reason), ["page_foregrounded"]);
  assert.equal(diagnostics.find((event) => event.result === "restart").health_failed_check, "health_probe_unanswered");
});

test("the grace ends the connection when the page stays in the background", async () => {
  const { restarts } = healthyConnection({ graceMs: 2 });
  document.visibilityState = "hidden";
  await documentListeners.get("visibilitychange")();
  assert.deepEqual(restarts, []);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(restarts.map((entry) => entry.reason), ["page_backgrounded"]);
});

test("focus while hidden does not close the connection during the grace", async () => {
  const { restarts } = healthyConnection({ graceMs: 1000 });
  document.visibilityState = "hidden";
  await documentListeners.get("visibilitychange")();
  await windowListeners.get("focus")();
  await windowListeners.get("pageshow")();
  assert.deepEqual(restarts, []);
});

test("a page going away tells the Host with a request that outlives it", () => {
  const calls = [];
  const { connection } = healthyConnection({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return Response.json({});
    },
  });
  windowListeners.get("pagehide")();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://host.invalid/connectivity/webrtc/disconnect");
  assert.equal(calls[0].init.keepalive, true);
  assert.equal(calls[0].init.headers.Authorization, "Bearer p463-token");
  assert.equal(JSON.parse(calls[0].init.body).connection_id, "p463-connection");
  connection.activeConnection = null;
  windowListeners.get("pagehide")();
  assert.equal(calls.length, 1, "nothing to close, nothing sent");
});

function failingOnce(connection) {
  const seen = [];
  connection.start = async () => {};
  connection.logicalConnection.request = async (request) => {
    seen.push(request.method);
    if (seen.length === 1) throw Object.assign(new Error("Logical transport closed"), { code: "closed" });
    return { ok: true, response: { status: 200, headers: {}, body_encoding: "base64", body_base64: "" } };
  };
  return seen;
}

test("a read interrupted by a lost connection is sent once more", async () => {
  const { connection, restarts, diagnostics } = healthyConnection({ answers: false });
  const seen = failingOnce(connection);
  connection.logicalConnection.status = () => ({ active_path_kind: "webrtc", transition_state: "stable" });
  const response = await connection.performFetch("https://host.invalid/sessions", { method: "GET" });
  assert.equal(response.status, 200);
  assert.deepEqual(seen, ["GET", "GET"]);
  assert.equal(restarts[0].reason, "webrtc_request_failed");
  assert(diagnostics.some((event) => event.event_type === "webrtc_safe_read_retried"));
});

test("a write is never sent twice, but its failure still checks the connection", async () => {
  const { connection, restarts } = healthyConnection({ answers: false });
  const seen = failingOnce(connection);
  await assert.rejects(
    connection.performFetch("https://host.invalid/session/stop", { method: "POST", body: "{}" }),
    /Logical transport closed/
  );
  assert.deepEqual(seen, ["POST"]);
  assert.equal(restarts[0].reason, "webrtc_request_failed");
});

test("an aborted read is neither retried nor treated as a lost connection", async () => {
  const { connection, restarts, state } = healthyConnection();
  const seen = [];
  connection.start = async () => {};
  connection.logicalConnection.request = async (request) => {
    seen.push(request.method);
    throw new DOMException("aborted", "AbortError");
  };
  await assert.rejects(connection.performFetch("https://host.invalid/sessions", { method: "GET" }), /aborted/);
  assert.deepEqual(seen, ["GET"]);
  assert.equal(state.probes, 0);
  assert.deepEqual(restarts, []);
});

function sessionDataTimeoutRead(connection, { dispatchPathKind = null, answerAfterMs = null } = {}) {
  const controller = new AbortController();
  const sent = [];
  connection.start = async () => {};
  connection.logicalConnection.request = (request, options) => {
    sent.push(request.path);
    if (dispatchPathKind) options.onDispatch?.({ pathKind: dispatchPathKind });
    if (answerAfterMs === null) return new Promise(() => {});
    return new Promise((resolve) =>
      setTimeout(
        () => resolve({ ok: true, response: { status: 200, headers: {}, body_encoding: "base64", body_base64: "" } }),
        answerAfterMs
      )
    );
  };
  const read = connection.performFetch("https://host.invalid/sessions/collection?view=running", {
    method: "GET",
    signal: controller.signal,
  });
  const timeOut = () =>
    controller.abort(Object.assign(new Error("Session data refresh timed out."), {
      name: "AbortError",
      code: "session_data_refresh_timeout",
    }));
  return { read, sent, timeOut };
}

// P599 (Owner 2026-11-22 17:32): the peer answered its health check while Session
// data on it timed out, and nothing rebuilt it for 2 min 44 s.
test("P599: a Session data timeout on the peer rebuilds it at once, even when it still answers its health check", async () => {
  const { connection, restarts, state, diagnostics } = healthyConnection();
  const { read, sent, timeOut } = sessionDataTimeoutRead(connection);
  await new Promise((resolve) => setImmediate(resolve));
  timeOut();
  await assert.rejects(read, (error) => error?.name === "AbortError");
  assert.equal(state.probes, 0, "no health check decides it");
  assert.deepEqual(restarts.map((entry) => [entry.reason, entry.options.expectedPeer === connection.peer]), [
    ["session_data_timeout", true],
  ]);
  assert.deepEqual(triggers(diagnostics).at(-1), ["session_data_timeout", "restart"]);
  assert.deepEqual(sent, ["/sessions/collection?view=running"], "the read is not sent again");
});

test("P599: a stalled peer is rebuilt the same way", async () => {
  const { connection, restarts, state } = healthyConnection({ answers: false });
  const { read, timeOut } = sessionDataTimeoutRead(connection);
  await new Promise((resolve) => setImmediate(resolve));
  timeOut();
  await assert.rejects(read, (error) => error?.name === "AbortError");
  assert.equal(state.probes, 0);
  assert.deepEqual(restarts.map((entry) => entry.reason), ["session_data_timeout"]);
});

test("P599: a Session data timeout of a read sent on the Tunnel only checks the peer and keeps it", async () => {
  const { connection, restarts, state, diagnostics } = healthyConnection();
  const { read, timeOut } = sessionDataTimeoutRead(connection, { dispatchPathKind: "bootstrap" });
  await new Promise((resolve) => setImmediate(resolve));
  timeOut();
  await assert.rejects(read, (error) => error?.name === "AbortError");
  assert.equal(state.probes, 1);
  assert.deepEqual(restarts, []);
  assert.deepEqual(triggers(diagnostics).at(-1), ["session_data_timeout", "preserved"]);
});

test("P599: a slow Session data read that answers in time changes nothing", async () => {
  const { connection, restarts, state, diagnostics } = healthyConnection();
  const { read, sent } = sessionDataTimeoutRead(connection, { answerAfterMs: 30 });
  const response = await read;
  assert.equal(response.status, 200);
  assert.equal(state.probes, 0);
  assert.deepEqual(restarts, []);
  assert.deepEqual(triggers(diagnostics), []);
  assert.deepEqual(sent.length, 1);
});

test("P599: a peer already replaced when its read times out is not rebuilt again", async () => {
  const { connection, restarts, state } = healthyConnection();
  const { read, timeOut } = sessionDataTimeoutRead(connection);
  await new Promise((resolve) => setImmediate(resolve));
  connection.peer = { connectionState: "connected", iceConnectionState: "connected" };
  timeOut();
  await assert.rejects(read, (error) => error?.name === "AbortError");
  assert.deepEqual(restarts, []);
  assert.equal(state.probes, 1, "the new peer is only checked, as before");
});

test("a read during the move to Host unavailable waits for recovery and does not spin", async () => {
  const { connection } = healthyConnection();
  connection.start = async () => {};
  // The close waits for in-flight requests, so the wait for recovery must exist first.
  let finishClose;
  connection.closePeer = () => new Promise((resolve) => { finishClose = resolve; });
  connection.probeManagedUrlWhileUnavailable = async () => {};
  const activated = connection.activateHostUnavailable();
  let passes = 0;
  const performFetch = connection.performFetch.bind(connection);
  connection.performFetch = (...args) => {
    passes += 1;
    if (passes > 1000) throw new Error("performFetch is spinning");
    return performFetch(...args);
  };
  connection.logicalConnection.request = async () => ({
    status: 200,
    headers: {},
    bodyBase64: "",
  });
  const read = connection.performFetch("https://host.invalid/sessions", { method: "GET" }).catch((error) => error);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(passes, 1, "one pass, then waiting");
  finishClose(true);
  await activated;
  connection.completePresenceRecovery();
  connection.restartWebRtc = async () => true;
  await read;
  assert(passes >= 2, "the read continues after recovery");
});

test("P750: a failed sync waits for the path switch and reaches its caller before retirement ends", async () => {
  const { connection } = healthyConnection({ answers: false });
  const old = connection.webRtcTransport;
  await connection.logicalConnection.activateWebRtc({ transport: old, connectionId: "old" });
  const allowSwitch = Promise.withResolvers();
  const started = Promise.withResolvers();
  const allowClose = Promise.withResolvers();
  let retired = false;
  old.close = async () => {
    await allowClose.promise;
    retired = true;
  };
  connection.start = async () => {};
  let syncRequests = 0;
  old.request = async ({ path }) => {
    if (path === "/health") throw new Error("no answer");
    syncRequests++;
    throw new Error("sync deadline");
  };
  let restart;
  connection.restartWebRtc = () => {
    started.resolve();
    restart = allowSwitch.promise.then(() => connection.logicalConnection.activateBootstrap());
    return restart;
  };
  let delivered = false;
  const sync = connection.performFetch("https://host.invalid/_matrix/client/v3/sync").catch(error => {
    delivered = true;
    assert.equal(error.message, "sync deadline");
  });
  try {
    await started.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(delivered, false, "a queued restart still has the dead path selected");
    allowSwitch.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(connection.logicalConnection.activePathKind, "bootstrap");
    assert.equal(delivered, true, "the caller receives the sync error while close is pending");
    assert.equal(retired, false);
    assert.equal(syncRequests, 1, "only the sync loop retries a failed sync");
  } finally {
    allowSwitch.resolve();
    allowClose.resolve();
    await Promise.all([sync, restart]);
  }
  assert.equal(retired, true, "the original close finishes in the background");
});

test("P750: a restart that fails before switching paths still rejects its caller", async () => {
  const { connection } = healthyConnection({ answers: false });
  await connection.logicalConnection.activateWebRtc({ transport: connection.webRtcTransport, connectionId: "old" });
  connection.restartWebRtc = async () => { throw new Error("reconciliation failed"); };
  await assert.rejects(connection.confirmSelectedWebRtcPath("webrtc_request_failed"), /reconciliation failed/);
});

test("App signaling requests use same-origin cookies and refuse redirects", async () => {
  const calls = [];
  const { connection } = healthyConnection({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return Response.json({});
    },
  });
  const previous = globalThis.Capacitor;
  try {
    globalThis.Capacitor = { isNativePlatform: () => true };
    await connection.nativeJson("/connectivity/webrtc/status", {});
    connection.handlePageHide();
    assert.deepEqual(calls.map(({ url }) => new URL(url).pathname), [
      "/connectivity/webrtc/status", "/connectivity/webrtc/disconnect",
    ]);
    for (const { init } of calls) {
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.redirect, "error");
    }
  } finally {
    if (previous === undefined) delete globalThis.Capacitor;
    else globalThis.Capacitor = previous;
  }
});
