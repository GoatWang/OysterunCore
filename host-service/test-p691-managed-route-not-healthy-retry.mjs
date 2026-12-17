// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

const documentListeners = new Map();
const windowListeners = new Map();
const connectionListeners = new Map();
const storage = new Map([["oysterun_token", "p691-bounded-test-token"]]);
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

// Each attempt goes through the real browser_ticket stage, so the production
// error classification decides whether the refusal uses the attempt budget.
let attemptCount = 0;
let ticketFailure = null;
let connected = false;
connection.connectWebRtc = async function p691Attempt({
  reconciliationEpoch,
  lifecycleReason,
  diagnosticFields,
}) {
  attemptCount += 1;
  const attempt = {
    connectionAttemptId: `p691-attempt-${attemptCount}`,
    connectionGeneration: attemptCount,
    reconciliationEpoch,
    lifecycleReason,
    diagnosticFields,
  };
  await this.runConnectionStage("browser_ticket", attempt, async () => {
    if (ticketFailure) throw ticketFailure();
    return { credential: "ticket", client_authority_kind: "host_owner_browser" };
  });
  connected = true;
  this.resetPromotionRetryBudget("managed_webrtc_connected", { emit: false });
};

// Browser path: the Host relays Cloud's 409 with code connectivity_route_not_healthy.
const browserRouteNotHealthy = () => {
  const error = new Error("connectivity_route_not_healthy");
  error.status = 409;
  error.code = "connectivity_route_not_healthy";
  return error;
};
// App path: Cloud answers directly; the FastAPI detail carries the reason.
const appRouteNotHealthy = () => {
  const error = new Error("Oysterun Cloud request failed 409: connectivity_route_not_healthy");
  error.status = 409;
  error.data = { detail: "connectivity_route_not_healthy" };
  return error;
};
const otherTicketFailure = () => {
  const error = new Error("Oysterun Cloud request failed 502");
  error.status = 502;
  error.code = "connectivity_cloud_request_failed";
  return error;
};

function onlyTimer() {
  assert.equal(timers.size, 1, "exactly one promotion retry timer must exist");
  return timers.entries().next().value;
}

async function fireOnlyTimer() {
  const [id, timer] = onlyTimer();
  timers.delete(id);
  now += timer.delay;
  timer.callback();
  await new Promise((resolve) => setImmediate(resolve));
  if (connection.startPromise) await connection.startPromise;
  return timer.delay;
}

try {
  // 1. Twelve route_not_healthy refusals (more than the 4-attempt budget) never
  //    quiesce; the waits are 5, 10, 20 and then 30 s.
  for (const makeError of [browserRouteNotHealthy, appRouteNotHealthy]) {
    connection.resetPromotionRetryBudget("p691_case_reset", { emit: false });
    attemptCount = 0;
    connected = false;
    ticketFailure = makeError;
    await connection.start();
    const delays = [];
    for (let index = 0; index < 11; index += 1) {
      delays.push(await fireOnlyTimer());
    }
    assert.equal(attemptCount, 12);
    assert.deepEqual(
      delays,
      [5_000, 10_000, 20_000, 30_000, 30_000, 30_000, 30_000, 30_000, 30_000, 30_000, 30_000]
    );
    assert.equal(connection.status().retry_quiesced, false);
    assert.equal(connection.status().promotion_attempt_count, 0);
    assert.equal(onlyTimer()[1].delay, 30_000);
    assert.ok(
      diagnostics.some(
        (event) =>
          event.event_type === "managed_webrtc_reconnect_scheduled" &&
          event.reason === "connectivity_route_not_healthy" &&
          event.reconnect_delay_ms === 5_000
      ),
      "the wait is recorded in the existing reconnect diagnostic"
    );
    assert.equal(
      diagnostics.filter((event) => event.event_type === "managed_webrtc_retry_quiesced").length,
      0
    );

    // 2. Cloud recovers: the next retry connects and no further timer runs.
    ticketFailure = null;
    await fireOnlyTimer();
    assert.equal(connected, true);
    assert.equal(attemptCount, 13);
    assert.equal(timers.size, 0);
  }

  // 3. A hidden page does not keep waiting.
  connection.resetPromotionRetryBudget("p691_case_reset", { emit: false });
  ticketFailure = browserRouteNotHealthy;
  attemptCount = 0;
  document.visibilityState = "hidden";
  await connection.start();
  assert.equal(attemptCount, 0, "no attempt while hidden");
  assert.equal(timers.size, 0);
  document.visibilityState = "visible";

  // 4. Other ticket errors keep the 4-attempt limit and quiesce.
  ticketFailure = otherTicketFailure;
  attemptCount = 0;
  await connection.start();
  await fireOnlyTimer();
  await fireOnlyTimer();
  await fireOnlyTimer();
  assert.equal(attemptCount, 4);
  assert.equal(timers.size, 0);
  assert.equal(connection.status().retry_quiesced, true);

  // 5. Mixed: route_not_healthy refusals between ordinary failures do not
  //    consume the budget; the ordinary failures alone reach the limit.
  connection.resetPromotionRetryBudget("p691_case_reset", { emit: false });
  attemptCount = 0;
  const sequence = [
    otherTicketFailure,
    browserRouteNotHealthy,
    browserRouteNotHealthy,
    otherTicketFailure,
    browserRouteNotHealthy,
    otherTicketFailure,
    otherTicketFailure,
  ];
  ticketFailure = () => sequence[attemptCount - 1]();
  await connection.start();
  while (timers.size > 0) await fireOnlyTimer();
  assert.equal(attemptCount, 7);
  assert.equal(connection.status().retry_quiesced, true);
  assert.equal(connection.status().promotion_attempt_count, 4);

  await connection.close();
  assert.equal(timers.size, 0);
} finally {
  Date.now = realDateNow;
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
}

console.log("P691 route_not_healthy ticket refusal retry checks passed");
