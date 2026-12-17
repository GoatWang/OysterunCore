// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

const documentListeners = new Map();
const windowListeners = new Map();
const connectionListeners = new Map();
const navigatorState = {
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
};
const storage = new Map([["oysterun_token", "p072-test-token"]]);
const sessionStorageValues = new Map();

globalThis.window = {
  location: {
    href: "http://127.0.0.1:39072/app/sessions",
    origin: "http://127.0.0.1:39072",
  },
  fetch: globalThis.fetch,
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener(name, listener) {
    documentListeners.set(name, listener);
  },
  removeEventListener(name, listener) {
    if (documentListeners.get(name) === listener)
      documentListeners.delete(name);
  },
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: navigatorState,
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
    return sessionStorageValues.get(key) ?? null;
  },
  setItem(key, value) {
    sessionStorageValues.set(key, String(value));
  },
};
globalThis.RTCPeerConnection = function RTCPeerConnection() {};

const {
  DirectHostBrowserConnection,
  EpochBoundTransportReconciliationOwner,
  ManagedHostBrowserConnection,
} = await import("../dev/client/connectivity/managed-host-browser.mjs");

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const firstGate = deferred();
const reconciled = [];
let activeReconciliations = 0;
let maxActiveReconciliations = 0;
const owner = new EpochBoundTransportReconciliationOwner({
  async reconcile(request) {
    activeReconciliations += 1;
    maxActiveReconciliations = Math.max(
      maxActiveReconciliations,
      activeReconciliations
    );
    if (request.epoch === 1) await firstGate.promise;
    if (request.isCurrent()) reconciled.push(request.reason);
    activeReconciliations -= 1;
  },
});

const focusReconciliation = owner.request("page_focused");
const visibilityReconciliation = owner.request("page_foregrounded");
const onlineReconciliation = owner.request("browser_online");
assert.equal(focusReconciliation, visibilityReconciliation);
assert.equal(focusReconciliation, onlineReconciliation);
firstGate.resolve();
await focusReconciliation;
assert.deepEqual(reconciled, ["browser_online"]);
assert.equal(maxActiveReconciliations, 1);
assert.deepEqual(owner.status(), {
  epoch: 3,
  in_flight: false,
  pending: false,
  closed: false,
});

const failedGate = deferred();
const recoveryAfterError = [];
const errorOwner = new EpochBoundTransportReconciliationOwner({
  async reconcile(request) {
    if (request.epoch === 1) {
      await failedGate.promise;
      throw new Error("first epoch failed");
    }
    if (request.isCurrent()) recoveryAfterError.push(request.reason);
  },
});
const failedRun = errorOwner.request("failed_epoch");
errorOwner.request("replacement_after_failure");
failedGate.resolve();
await failedRun;
assert.deepEqual(recoveryAfterError, ["replacement_after_failure"]);
assert.equal(errorOwner.status().pending, false);
errorOwner.close();

const terminalErrorOwner = new EpochBoundTransportReconciliationOwner({
  async reconcile() {
    throw new Error("current epoch failed");
  },
});
await assert.rejects(
  terminalErrorOwner.request("terminal_failure"),
  /current epoch failed/
);
terminalErrorOwner.close();

let directRequestCount = 0;
const direct = new DirectHostBrowserConnection({
  origin: "http://127.0.0.1:39072",
  fetchImpl: async () => {
    directRequestCount += 1;
    return Response.json({ status: "ok" });
  },
});
direct.markRequestResult(true);
assert.equal(direct.status().connection_state, "recovering");
const focusHandler = windowListeners.get("focus");
const pageShowHandler = windowListeners.get("pageshow");
assert.equal(typeof focusHandler, "function");
assert.equal(typeof pageShowHandler, "function");
focusHandler();
pageShowHandler();
await direct.reconciliationOwner.runPromise;
assert.equal(
  direct.status().connection_state,
  "recovering",
  "Direct recovery must remain unproven until a caller-owned request succeeds"
);
assert.equal(directRequestCount, 0, "lifecycle events must not create polling");
assert.equal(direct.status().reconciliation_epoch, 2);
await direct.fetch("/health");
assert.equal(direct.status().connection_state, "connected");

navigatorState.onLine = false;
windowListeners.get("offline")();
await direct.reconciliationOwner.runPromise;
assert.equal(direct.status().connection_state, "disconnected");
assert.equal(
  directRequestCount,
  1,
  "offline reconciliation must not issue a probe"
);

await direct.close();
assert.equal(windowListeners.has("focus"), false);
assert.equal(windowListeners.has("pageshow"), false);
assert.equal(documentListeners.has("visibilitychange"), false);
assert.equal(connectionListeners.has("change"), false);

const managedCloseGate = deferred();
navigatorState.onLine = true;
document.visibilityState = "visible";
let managedCloseCount = 0;
let activeManagedCloseCount = 0;
let maxActiveManagedCloseCount = 0;
const managedCloseReasons = [];
const managedSchedules = [];
const managed = new ManagedHostBrowserConnection({
  origin: "https://h-abcdefghijklmnop.tunnel.oysterun.com",
  fetchImpl: async () => Response.json({ status: "ok" }),
});
// P776: a page with no WebRTC peer only starts a new attempt on these events; reconciliation (closePeer) runs for a
// kept WebRTC path that fails its checks. The managed page here keeps such a path (its peer has failed) so every
// lifecycle/network event goes through the epoch-bound reconciliation this test guards.
managed.peer = { connectionState: "failed", iceConnectionState: "failed", close() {} };
managed.webRtcTransport = { closed: false, failedError: null, request: async () => ({}) };
managed.activeConnection = { connectionId: "p072-managed", connectionAttemptId: "p072-attempt", connectedAt: Date.now() };
managed.logicalConnection.status = () => ({ active_path_kind: "webrtc", transition_state: "stable" });
managed.closePeer = async function closePeerForP072(reason) {
  managedCloseCount += 1;
  activeManagedCloseCount += 1;
  maxActiveManagedCloseCount = Math.max(
    maxActiveManagedCloseCount,
    activeManagedCloseCount
  );
  managedCloseReasons.push(reason);
  if (managedCloseCount === 1) await managedCloseGate.promise;
  activeManagedCloseCount -= 1;
  return false;
};
managed.scheduleReconnect = function scheduleReconnectForP072(
  reason,
  { reconciliationEpoch } = {}
) {
  if (this.reconciliationOwner.isCurrent(reconciliationEpoch)) {
    managedSchedules.push({ reason, reconciliationEpoch });
  }
};

windowListeners.get("focus")();
windowListeners.get("pageshow")();
void managed.handleNetworkChange("browser_online");
const managedBurst = managed.restartPromise;
managedCloseGate.resolve();
await managedBurst;
assert.equal(maxActiveManagedCloseCount, 1);
assert.deepEqual(managedCloseReasons, ["page_focused", "browser_online"]);
assert.deepEqual(managedSchedules, [
  { reason: "browser_online", reconciliationEpoch: 3 },
]);

navigatorState.onLine = false;
await managed.handleNetworkChange("browser_offline");
document.visibilityState = "hidden";
await managed.handleVisibilityChange();
assert.equal(
  managedSchedules.length,
  1,
  "offline/background reconciliation must not schedule a replacement"
);
navigatorState.onLine = true;
document.visibilityState = "visible";
await managed.handleVisibilityChange();
windowListeners.get("pageshow")();
await managed.restartPromise;
assert.equal(managedSchedules.at(-1).reason, "page_shown");
assert.equal(maxActiveManagedCloseCount, 1);
await managed.close();

owner.close();
console.log("P072 epoch-bound transport reconciliation checks passed");
