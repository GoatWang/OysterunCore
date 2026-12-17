// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

const documentListeners = new Map();
const windowListeners = new Map();
const connectionListeners = new Map();
const storage = new Map([["oysterun_token", "p093-bounded-test-token"]]);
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
      // P776: only a real change of connection type resets the promotion budget.
      type: "wifi",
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

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realDateNow = Date.now;
let now = 1_000_000;
let nextTimerId = 1;
const timers = new Map();
Date.now = () => now;
globalThis.setTimeout = (callback, delay) => {
  const id = nextTimerId++;
  timers.set(id, { callback, delay });
  return id;
};
globalThis.clearTimeout = (id) => {
  timers.delete(id);
};

const { ManagedHostBrowserConnection } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);

const diagnostics = [];
const connection = new ManagedHostBrowserConnection({
  fetchImpl: async () => Response.json({ status: "ok" }),
  diagnostic: (event) => diagnostics.push(event),
});
let attemptCount = 0;
connection.connectWebRtc = async function permanentlyFailingPromotion() {
  attemptCount += 1;
  const error = new Error("controlled P093 promotion failure");
  error.code = "managed_webrtc_configuration_fetch_failed";
  error.managedWebRtcStage = "configuration_fetch";
  throw error;
};

async function fireOnlyTimer() {
  assert.equal(timers.size, 1, "exactly one promotion retry timer must exist");
  const [id, timer] = timers.entries().next().value;
  timers.delete(id);
  now += timer.delay;
  timer.callback();
  await new Promise((resolve) => setImmediate(resolve));
  if (connection.startPromise) await connection.startPromise;
}

try {
  await connection.start();
  assert.equal(attemptCount, 1);
  assert.equal(timers.size, 1);

  for (let index = 0; index < 20; index += 1) {
    await connection.start();
  }
  assert.equal(
    attemptCount,
    1,
    "ordinary Host/Matrix requests must not bypass an owned retry timer"
  );

  await fireOnlyTimer();
  await fireOnlyTimer();
  await fireOnlyTimer();
  assert.equal(attemptCount, 4);
  assert.equal(timers.size, 0);
  assert.equal(connection.status().promotion_attempt_count, 4);
  assert.equal(connection.status().retry_quiesced, true);
  assert.equal(
    diagnostics.filter(
      (event) => event.event_type === "managed_webrtc_retry_quiesced"
    ).length,
    1
  );

  for (let index = 0; index < 20; index += 1) {
    await connection.start();
  }
  await connection.restartWebRtc("page_focused", { initiator: "browser" });
  assert.equal(attemptCount, 4, "focus must not reset a failed promotion budget");
  assert.equal(timers.size, 0);

  now += 30 * 60 * 1000;
  await connection.start();
  assert.equal(attemptCount, 5, "the next 30-minute window may retry promotion");
  assert.equal(connection.status().promotion_attempt_count, 1);
  assert.equal(connection.status().retry_quiesced, false);
  assert.equal(timers.size, 1);

  await fireOnlyTimer();
  await fireOnlyTimer();
  await fireOnlyTimer();
  assert.equal(attemptCount, 8);
  assert.equal(connection.status().retry_quiesced, true);
  assert.equal(timers.size, 0);

  // P776: a change event on the same connection type (quality jitter) keeps the spent budget.
  await connection.handleNetworkChange("browser_network_changed");
  assert.equal(timers.size, 0, "network jitter without a type change must not resume promotion");
  assert.equal(attemptCount, 8);

  globalThis.navigator.connection.type = "cellular";
  await connection.handleNetworkChange("browser_network_changed");
  assert.equal(timers.size, 1, "a causal network change may resume promotion");
  await fireOnlyTimer();
  assert.equal(attemptCount, 9);
  assert.equal(connection.status().promotion_attempt_count, 1);
  assert.ok(
    diagnostics.some(
      (event) =>
        event.event_type === "managed_webrtc_retry_budget_reset" &&
        event.reason === "browser_network_changed"
    )
  );

  await connection.close();
  assert.equal(timers.size, 0);
} finally {
  Date.now = realDateNow;
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
}

console.log("P093 managed promotion retry budget checks passed");
