// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

const documentListeners = new Map();
const windowListeners = new Map();
const connectionListeners = new Map();
const storage = new Map([["oysterun_token", "p093-lifecycle-test-token"]]);
const sessionValues = new Map();

globalThis.window = {
  location: {
    href: "https://h-abcdefghijklmnop.tunnel.oysterun.com/app/sessions",
    origin: "https://h-abcdefghijklmnop.tunnel.oysterun.com",
  },
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener(name, listener) {
    documentListeners.set(name, listener);
  },
  removeEventListener(name, listener) {
    if (documentListeners.get(name) === listener) documentListeners.delete(name);
  },
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    onLine: true,
    connection: {
      addEventListener(name, listener) {
        connectionListeners.set(name, listener);
      },
      removeEventListener(name, listener) {
        if (connectionListeners.get(name) === listener) {
          connectionListeners.delete(name);
        }
      },
    },
  },
});
globalThis.addEventListener = (name, listener) => {
  windowListeners.set(name, listener);
};
globalThis.removeEventListener = (name, listener) => {
  if (windowListeners.get(name) === listener) windowListeners.delete(name);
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
    return sessionValues.get(key) ?? null;
  },
  setItem(key, value) {
    sessionValues.set(key, String(value));
  },
};
globalThis.RTCPeerConnection = function RTCPeerConnection() {};

const { DirectHostBrowserConnection, ManagedHostBrowserConnection } =
  await import("../dev/client/connectivity/managed-host-browser.mjs");

const diagnostics = [];
const connection = new ManagedHostBrowserConnection({
  fetchImpl: async () => Response.json({ status: "ok" }),
  diagnostic: (event) => diagnostics.push(event),
  managedBackgroundGraceMs: 1,
});
const restartReasons = [];
connection.restartWebRtc = async (reason, options) => {
  restartReasons.push({ reason, options });
  return true;
};
connection.logicalConnection.status = () => ({
  active_path_kind: "webrtc",
  transition_state: "stable",
});
connection.peer = {
  connectionState: "connected",
  iceConnectionState: "connected",
};
let probeAnswers = true;
connection.webRtcTransport = {
  closed: false,
  failedError: null,
  request: async () => {
    if (!probeAnswers) throw new Error("no answer");
    return {};
  },
};
connection.activeConnection = {
  connectionId: "p093-lifecycle-connection",
  connectionAttemptId: "p093-lifecycle-attempt",
  connectedAt: Date.now(),
};

await windowListeners.get("focus")();
await windowListeners.get("pageshow")();
await documentListeners.get("visibilitychange")();
await connection.healthProbePromise;
assert.deepEqual(
  restartReasons,
  [],
  "focus/pageshow/visible must preserve a healthy selected WebRTC path"
);
assert.deepEqual(
  diagnostics
    .filter(
      (event) =>
        event.event_type === "managed_webrtc_reconciliation_preserved"
    )
    .map((event) => event.reason),
  ["page_focused", "page_shown", "page_foregrounded"]
);

// P463: a failed request alone rebuilds nothing; the health request decides.
connection.lastRequestFailed = true;
await windowListeners.get("focus")();
assert.deepEqual(restartReasons, []);
assert.equal(connection.lastRequestFailed, false);
connection.lastRequestFailed = true;
probeAnswers = false;
await windowListeners.get("focus")();
assert.equal(restartReasons.at(-1).reason, "page_focused");
connection.lastRequestFailed = false;
probeAnswers = true;

connection.peer.connectionState = "failed";
await windowListeners.get("pageshow")();
assert.equal(restartReasons.at(-1).reason, "page_shown");
connection.peer.connectionState = "connected";

document.visibilityState = "hidden";
await documentListeners.get("visibilitychange")();
await new Promise((resolve) => setTimeout(resolve, 5));
assert.equal(restartReasons.at(-1).reason, "page_backgrounded");
connection.peer = null;
connection.webRtcTransport = null;
connection.activeConnection = null;
connection.logicalConnection.status = () => ({
  active_path_kind: "bootstrap",
  transition_state: "stable",
});
// P776: back in the foreground with no peer left, the connection starts a new WebRTC attempt (it owns the
// reconnect) instead of restarting a path that is already gone.
const startReasons = [];
connection.start = async ({ lifecycleReason } = {}) => {
  startReasons.push(lifecycleReason);
};
const restartsBeforeForeground = restartReasons.length;
document.visibilityState = "visible";
await documentListeners.get("visibilitychange")();
assert.deepEqual(startReasons, ["page_foregrounded"]);
assert.equal(restartReasons.length, restartsBeforeForeground, "no restart of a path that is already gone");

const secondTabConnection = new ManagedHostBrowserConnection({
  fetchImpl: async () => Response.json({ status: "ok" }),
});
assert.notEqual(
  connection.clientInstanceId,
  secondTabConnection.clientInstanceId,
  "two page runtimes must not share an instance identity through cloned storage"
);
assert.match(connection.clientInstanceId, /^[A-Za-z0-9._-]{1,128}$/);
assert.match(secondTabConnection.clientInstanceId, /^[A-Za-z0-9._-]{1,128}$/);

const direct = new DirectHostBrowserConnection({
  fetchImpl: async () => Response.json({ status: "ok" }),
});
await direct.focusHandler();
await direct.pageShowHandler();
assert.equal(
  direct.status().active_path_kind,
  "direct_host",
  "Direct lifecycle ownership remains unchanged"
);

await direct.close();
await secondTabConnection.close();
connection.peer = null;
connection.webRtcTransport = null;
connection.activeConnection = null;
await connection.close();

console.log("P093 healthy Managed lifecycle preservation checks passed");
