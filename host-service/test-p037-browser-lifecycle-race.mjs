// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

const documentListeners = new Map();
const windowListeners = new Map();
const connectionListeners = new Map();
const storage = new Map([["oysterun_token", "p037-owner-token"]]);
const sessionStorageValues = new Map();

globalThis.window = {
  location: {
    href: "https://h-abcdefghijklmnop.tunnel.oysterun.com/app/sessions",
    origin: "https://h-abcdefghijklmnop.tunnel.oysterun.com",
  },
  fetch: async () => Response.json({ status: "ok" }),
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
    return sessionStorageValues.get(key) ?? null;
  },
  setItem(key, value) {
    sessionStorageValues.set(key, String(value));
  },
};
globalThis.RTCPeerConnection = function RTCPeerConnection() {};

const { ManagedHostBrowserConnection } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function testPeer(id) {
  return {
    id,
    connectionState: "connected",
    iceConnectionState: "connected",
    closed: false,
    close() {
      this.closed = true;
      this.connectionState = "closed";
      this.iceConnectionState = "closed";
    },
  };
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const diagnostics = [];
const firstAttemptGate = deferred();
const firstAttemptStarted = deferred();
const connection = new ManagedHostBrowserConnection({
  diagnostic: (event) => diagnostics.push(event),
});
let connectAttemptCount = 0;

connection.connectWebRtc = async function connectWebRtcForLifecycleRace() {
  connectAttemptCount += 1;
  const attemptNumber = connectAttemptCount;
  const connectionGeneration = ++this.connectionGeneration;
  const peer = testPeer(`peer-${attemptNumber}`);
  this.connectingPeer = peer;
  if (attemptNumber === 1) {
    firstAttemptStarted.resolve();
    await firstAttemptGate.promise;
  }
  if (
    connectionGeneration !== this.connectionGeneration ||
    this.connectingPeer !== peer
  ) {
    if (this.connectingPeer === peer) this.connectingPeer = null;
    peer.close();
    const error = new Error("Managed WebRTC connect attempt was replaced");
    error.code = "managed_webrtc_stale_connect_attempt";
    throw error;
  }
  this.connectingPeer = null;
  this.peer = peer;
  this.webRtcTransport = { attemptNumber };
  this.activeConnection = {
    connectionId: `connection-${attemptNumber}`,
    connectionAttemptId: `attempt-${attemptNumber}`,
    connectedAt: Date.now(),
  };
};

const initialStart = connection.start();
await firstAttemptStarted.promise;

const foregroundRestart = connection.restartWebRtc("page_foregrounded");
const networkRestart = connection.restartWebRtc("browser_network_changed");
const onlineRestart = connection.restartWebRtc("browser_online");

assert.equal(
  foregroundRestart,
  networkRestart,
  "overlapping foreground and network requests must share one restart owner"
);
assert.equal(
  foregroundRestart,
  onlineRestart,
  "online recovery must join the in-flight restart"
);

firstAttemptGate.resolve();
await Promise.all([initialStart, foregroundRestart, networkRestart, onlineRestart]);
await waitFor(
  () => connection.status().connection_id === "connection-2",
  "coalesced lifecycle restart did not establish one replacement peer"
);

assert.equal(connectAttemptCount, 2);
assert.equal(connection.peer?.id, "peer-2");
assert.equal(connection.webRtcTransport?.attemptNumber, 2);
assert.equal(connection.restartPromise, null);
assert.equal(connection.pendingRestartRequest, null);
assert.equal(connection.reconnectTimer, null);
assert.equal(
  diagnostics.filter(
    (entry) => entry.event_type === "managed_webrtc_reconnect_scheduled"
  ).length,
  1,
  "one lifecycle burst must schedule exactly one replacement"
);
assert.equal(
  diagnostics.filter(
    (entry) =>
      entry.event_type === "managed_webrtc_connect_failed" &&
      entry.error_code === "managed_webrtc_stale_connect_attempt"
  ).length,
  1,
  "the invalidated attempt must remain observable"
);

await new Promise((resolve) => setTimeout(resolve, 25));
assert.equal(connectAttemptCount, 2, "lifecycle recovery must not loop");

await connection.close();

const abandonedDiagnostics = [];
const abandonedAttemptGate = deferred();
const abandonedAttemptStarted = deferred();
const abandonedConnection = new ManagedHostBrowserConnection({
  diagnostic: (event) => abandonedDiagnostics.push(event),
});
let abandonedAttemptCount = 0;

abandonedConnection.connectWebRtc =
  async function connectWebRtcForAbandonedStaleAttempt() {
    abandonedAttemptCount += 1;
    const attemptNumber = abandonedAttemptCount;
    const connectionGeneration = ++this.connectionGeneration;
    const peer = testPeer(`abandoned-peer-${attemptNumber}`);
    this.connectingPeer = peer;
    if (attemptNumber === 1) {
      abandonedAttemptStarted.resolve();
      await abandonedAttemptGate.promise;
    }
    if (
      connectionGeneration !== this.connectionGeneration ||
      this.connectingPeer !== peer
    ) {
      if (this.connectingPeer === peer) this.connectingPeer = null;
      peer.close();
      const error = new Error("Managed WebRTC connect attempt was replaced");
      error.code = "managed_webrtc_stale_connect_attempt";
      throw error;
    }
    this.connectingPeer = null;
    this.peer = peer;
    this.webRtcTransport = { attemptNumber };
    this.activeConnection = {
      connectionId: `abandoned-connection-${attemptNumber}`,
      connectionAttemptId: `abandoned-attempt-${attemptNumber}`,
      connectedAt: Date.now(),
    };
  };

const abandonedStart = abandonedConnection.start();
await abandonedAttemptStarted.promise;
await abandonedConnection.closePeer("abandoned_connect_attempt", {
  notifyHost: false,
  initiator: "network",
});
abandonedAttemptGate.resolve();
await abandonedStart;
await waitFor(
  () =>
    abandonedConnection.status().connection_id === "abandoned-connection-2",
  "an abandoned stale attempt did not schedule one bounded self-recovery"
);

assert.equal(abandonedAttemptCount, 2);
assert.equal(
  abandonedDiagnostics.filter(
    (entry) =>
      entry.event_type === "managed_webrtc_reconnect_scheduled" &&
      entry.reason === "managed_webrtc_stale_connect_attempt"
  ).length,
  1,
  "a visible online stale attempt without a recovery owner must retry once"
);
await new Promise((resolve) => setTimeout(resolve, 25));
assert.equal(abandonedAttemptCount, 2, "stale self-recovery must not loop");
await abandonedConnection.close();

console.log("P037 managed Browser lifecycle race checks passed");
