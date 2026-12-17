// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

const directOrigin = "http://127.0.0.1:4402";
const managedOrigin = "https://h-abcdefghijklmnop.tunnel.oysterun.com";
const windowListeners = new Map();
const storage = new Map([["oysterun_token", "p071-owner-token"]]);
const sessionStorageValues = new Map();
const navigatorState = {
  onLine: true,
  connection: {
    addEventListener() {},
    removeEventListener() {},
  },
};

globalThis.window = {
  location: {
    href: `${directOrigin}/app/sessions`,
    origin: directOrigin,
  },
  fetch: globalThis.fetch,
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener() {},
  removeEventListener() {},
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: navigatorState,
});
globalThis.addEventListener = (name, listener) => {
  const listeners = windowListeners.get(name) || new Set();
  listeners.add(listener);
  windowListeners.set(name, listeners);
};
globalThis.removeEventListener = (name, listener) => {
  windowListeners.get(name)?.delete(listener);
};
globalThis.localStorage = {
  getItem(key) {
    return storage.get(key) ?? null;
  },
  setItem(key, value) {
    storage.set(key, String(value));
  },
};
globalThis.sessionStorage = {
  getItem(key) {
    return sessionStorageValues.get(key) ?? null;
  },
  setItem(key, value) {
    sessionStorageValues.set(key, String(value));
  },
};

const { DirectHostBrowserConnection, ManagedHostBrowserConnection } =
  await import("../dev/client/connectivity/managed-host-browser.mjs");

function dispatchWindowEvent(name) {
  for (const listener of windowListeners.get(name) || []) listener();
}

let directRequestCount = 0;
let directMode = "success";
const direct = new DirectHostBrowserConnection({
  origin: directOrigin,
  fetchImpl: async () => {
    directRequestCount += 1;
    if (directMode === "failure") throw new TypeError("Failed to fetch");
    if (directMode === "abort") {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    return Response.json({ status: "ok" });
  },
});
const directStates = [];
direct.subscribeStatus(
  (status) => {
    directStates.push(status.connection_state);
  },
  { includeSelectedWebRtcPath: true },
);
assert.equal(
  directRequestCount,
  0,
  "status subscription must not issue a Direct Host request"
);
direct.notifyStatusListeners();
assert.deepEqual(
  directStates,
  ["connected"],
  "unchanged state is deduplicated"
);

directMode = "failure";
await assert.rejects(direct.fetch("/sessions"), /Failed to fetch/);
await assert.rejects(direct.fetch("/sessions"), /Failed to fetch/);
assert.deepEqual(
  directStates,
  ["connected", "recovering"],
  "repeated failures emit one recovering transition"
);

directMode = "success";
await direct.fetch("/sessions");
assert.equal(directStates.at(-1), "connected");

navigatorState.onLine = false;
dispatchWindowEvent("offline");
assert.equal(directStates.at(-1), "disconnected");
navigatorState.onLine = true;
dispatchWindowEvent("online");
assert.equal(
  directStates.at(-1),
  "recovering",
  "online remains unproven until an existing request succeeds"
);
assert.equal(
  directRequestCount,
  3,
  "online/offline status events must not create a probe request"
);

directMode = "abort";
await assert.rejects(
  direct.fetch("/sessions"),
  (error) => error.name === "AbortError"
);
assert.equal(
  directStates.at(-1),
  "recovering",
  "caller cancellation must not fabricate a new transport result"
);
directMode = "success";
await direct.fetch("/sessions");
assert.equal(directStates.at(-1), "connected");
await direct.close();
assert.equal(directStates.at(-1), "closed");

window.location.href = `${managedOrigin}/app/sessions`;
window.location.origin = managedOrigin;
let managedRequestCount = 0;
let selectedPathStatusReadCount = 0;
const managed = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  fetchImpl: async (url) => {
    managedRequestCount += 1;
    if (url.endsWith("/connectivity/webrtc/status")) {
      selectedPathStatusReadCount += 1;
      return Response.json({
        status: "ok",
        peers: [
          {
            connection_id: "p071-connection",
            selected_path: "stun_direct",
          },
        ],
      });
    }
    return Response.json({ status: "ok" });
  },
});
managed.start = () => null;
managed.emitDiagnostic = () => {};
const managedStatuses = [];
managed.subscribeStatus((status) => {
  managedStatuses.push({
    state: status.connection_state,
    path: status.active_path_kind,
    retry: status.retry_count,
  });
});
assert.equal(
  managedRequestCount,
  0,
  "status subscription must not issue a Managed Host request"
);
managed.notifyStatusListeners();
assert.equal(
  managedStatuses.length,
  1,
  "Managed unchanged state is deduplicated"
);

managed.lastRequestFailed = true;
managed.notifyStatusListeners();
managed.notifyStatusListeners();
assert.equal(managedStatuses.at(-1).state, "recovering");
assert.equal(managedStatuses.length, 2);

managed.lastRequestFailed = false;
managed.notifyStatusListeners();
assert.equal(managedStatuses.at(-1).state, "connected");

const webRtcTransport = {
  async request() {
    return {
      ok: true,
      response: {
        status: 200,
        status_text: "OK",
        headers: {},
        body_encoding: "base64",
        body_base64: "",
      },
    };
  },
  async close() {},
};
await managed.logicalConnection.activateWebRtc({
  transport: webRtcTransport,
  connectionId: "p071-connection",
});
managed.peer = {
  connectionState: "connected",
  iceConnectionState: "connected",
  close() {
    this.connectionState = "closed";
    this.iceConnectionState = "closed";
  },
};
managed.webRtcTransport = webRtcTransport;
managed.activeConnection = {
  connectionId: "p071-connection",
  connectionAttemptId: "p071-attempt",
  connectedAt: Date.now(),
};
managed.webrtcSelectedPathConnectionId = "p071-connection";
managed.notifyStatusListeners();
assert.equal(managedStatuses.at(-1).path, "webrtc");
const selectedPathStatuses = [];
const unsubscribeSelectedPath = managed.subscribeStatus(
  (status) => selectedPathStatuses.push(status.webrtc_selected_path),
  { includeSelectedWebRtcPath: true },
);
await managed.refreshSelectedWebRtcPath("p071-connection");
assert.equal(
  selectedPathStatusReadCount,
  1,
  "the selected path must be read once for the current WebRTC connection",
);
assert.equal(
  selectedPathStatuses.at(-1),
  "stun_direct",
  "the exact Host-selected path must reach the subscribed UI status",
);
await managed.refreshSelectedWebRtcPath("p071-connection");
assert.equal(
  selectedPathStatusReadCount,
  1,
  "repeat observers must reuse the completed status read",
);
unsubscribeSelectedPath();
await managed.closePeer("p071-test-fallback", { notifyHost: false });
assert.equal(
  managedStatuses.at(-1).path,
  "bootstrap",
  "WebRTC fallback publishes the replacement path"
);

managed.scheduleReconnect("p071-test-retry");
assert.equal(managedStatuses.at(-1).retry, 1);
await managed.closePeer("p071-cancel-test-retry", { notifyHost: false });
assert.equal(managed.reconnectTimer, null);
assert.equal(
  managedRequestCount,
  1,
  "path and retry transitions must add no request beyond the one selected-path read",
);
await managed.close();

let releaseStaleStatusRead;
const staleManaged = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  fetchImpl: async (url) => {
    assert(url.endsWith("/connectivity/webrtc/status"));
    return new Promise((resolve) => {
      releaseStaleStatusRead = () =>
        resolve(
          Response.json({
            status: "ok",
            peers: [
              {
                connection_id: "p071-stale-connection",
                selected_path: "turn_udp",
              },
            ],
          }),
        );
    });
  },
});
staleManaged.start = () => null;
staleManaged.emitDiagnostic = () => {};
await staleManaged.logicalConnection.activateWebRtc({
  transport: webRtcTransport,
  connectionId: "p071-stale-connection",
});
staleManaged.peer = {
  connectionState: "connected",
  iceConnectionState: "connected",
  close() {
    this.connectionState = "closed";
    this.iceConnectionState = "closed";
  },
};
staleManaged.webRtcTransport = webRtcTransport;
staleManaged.activeConnection = {
  connectionId: "p071-stale-connection",
  connectionAttemptId: "p071-stale-attempt",
  connectedAt: Date.now(),
};
staleManaged.webrtcSelectedPathConnectionId = "p071-stale-connection";
const staleStatuses = [];
staleManaged.subscribeStatus(
  (status) => staleStatuses.push(status.webrtc_selected_path),
  { includeSelectedWebRtcPath: true },
);
const staleReadPromise = staleManaged.selectedPathStatusReadPromise;
assert.equal(typeof releaseStaleStatusRead, "function");
staleManaged.activeConnection = {
  connectionId: "p071-new-connection",
  connectionAttemptId: "p071-new-attempt",
  connectedAt: Date.now(),
};
releaseStaleStatusRead();
await staleReadPromise;
assert(
  !staleStatuses.includes("turn_udp"),
  "a delayed response for an old connection must not update the UI status",
);
assert.equal(staleManaged.webrtcSelectedPath, null);
await staleManaged.closePeer("p071-stale-test-close", { notifyHost: false });
await staleManaged.close();

console.log("P071 browser connection status observer checks passed");
