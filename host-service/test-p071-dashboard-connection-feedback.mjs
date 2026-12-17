// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

import {
  HOST_CONNECTION_LOST_DELAY_MS,
  HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS,
  createHostConnectionFeedbackController,
  createPageRefreshController,
  normalizeHostConnectionStatus,
} from "../dev/client/connectivity/host-connection-feedback.mjs";

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  const runDueTimers = () => {
    while (true) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= now)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due) return;
      timers.delete(due[0]);
      due[1].callback();
    }
  };
  return {
    now: () => now,
    setTimeout(callback, delayMs) {
      const id = nextId++;
      timers.set(id, { callback, at: now + delayMs });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(delayMs) {
      now += delayMs;
      runDueTimers();
    },
    timerCount() {
      return timers.size;
    },
  };
}

assert.deepEqual(
  normalizeHostConnectionStatus({
    origin_kind: "managed_endpoint",
    active_path_kind: "webrtc",
    browser_online: true,
    connection_state: "connected",
  }),
  {
    connected: true,
    qualifier: "Managed WebRTC",
    origin_kind: "managed_endpoint",
    active_path_kind: "webrtc",
  }
);
assert.equal(
  normalizeHostConnectionStatus({
    origin_kind: "direct_host",
    browser_online: true,
    last_request_failed: true,
  }).connected,
  false
);

const clock = createFakeClock();
const presentations = [];
const feedback = createHostConnectionFeedbackController({
  onPresentation: (presentation) => presentations.push(presentation),
  now: clock.now,
  setTimeoutImpl: clock.setTimeout,
  clearTimeoutImpl: clock.clearTimeout,
});

feedback.handleStatus({
  origin_kind: "direct_host",
  browser_online: true,
  connection_state: "connected",
});
assert.deepEqual(presentations.at(-1), {
  visible: true,
  state: "connected",
  label: "Connected",
  qualifier: "Local address",
});

feedback.handleStatus({
  origin_kind: "direct_host",
  browser_online: false,
  connection_state: "disconnected",
});
assert.deepEqual(presentations.at(-1), {
  visible: false,
  state: "transient",
  label: "",
  qualifier: "Local address",
});
assert.equal(clock.timerCount(), 2, "disconnect uses two one-shot UI timers");

clock.advance(HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS - 1);
assert.equal(presentations.at(-1).state, "transient");
feedback.handleStatus({
  origin_kind: "direct_host",
  browser_online: true,
  last_request_failed: true,
  connection_state: "recovering",
});
clock.advance(1);
// P825 H31 (Owner Tweak 5a = A): Direct Host has no background reconnect, so >= 5s reports honest "Connection lost.".
assert.deepEqual(presentations.at(-1), {
  visible: true,
  state: "lost",
  label: "Connection lost.",
  qualifier: "Local address",
});

clock.advance(
  HOST_CONNECTION_LOST_DELAY_MS - HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS
);
assert.deepEqual(presentations.at(-1), {
  visible: true,
  state: "lost",
  label: "Connection lost.",
  qualifier: "Local address",
});

feedback.handleStatus({
  origin_kind: "managed_endpoint",
  active_path_kind: "bootstrap",
  browser_online: true,
  connection_state: "connected",
});
assert.deepEqual(presentations.at(-1), {
  visible: true,
  state: "connected",
  label: "Connected",
  qualifier: "Managed Endpoint",
});
assert.equal(clock.timerCount(), 0, "recovery clears threshold timers");

// Managed Endpoint still has background reconnect: 5-30s "Reconnecting..." -> >= 30s "Connection Lost. Still retrying."
feedback.handleStatus({
  origin_kind: "managed_endpoint",
  active_path_kind: "bootstrap",
  browser_online: true,
  managed_host_unavailable: true,
  connection_state: "recovering",
});
clock.advance(HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS);
assert.deepEqual(presentations.at(-1), {
  visible: true,
  state: "reconnecting",
  label: "Reconnecting...",
  qualifier: "Managed Endpoint",
});
clock.advance(
  HOST_CONNECTION_LOST_DELAY_MS - HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS
);
assert.deepEqual(presentations.at(-1), {
  visible: true,
  state: "lost",
  label: "Connection Lost. Still retrying.",
  qualifier: "Managed Endpoint",
});
feedback.handleStatus({
  origin_kind: "managed_endpoint",
  active_path_kind: "bootstrap",
  browser_online: true,
  connection_state: "connected",
});
assert.equal(clock.timerCount(), 0, "managed recovery clears threshold timers");
feedback.close();

const refreshClock = createFakeClock();
const pendingStates = [];
let reloadCount = 0;
let reloadArgumentCount = -1;
const refresh = createPageRefreshController({
  reload: (...args) => {
    reloadCount += 1;
    reloadArgumentCount = args.length;
  },
  onPendingChange: (pending) => pendingStates.push(pending),
  setTimeoutImpl: refreshClock.setTimeout,
  clearTimeoutImpl: refreshClock.clearTimeout,
});

assert.equal(refresh.request(), true);
assert.equal(
  refresh.request(),
  false,
  "repeat refresh is guarded while pending"
);
assert.equal(reloadCount, 1);
assert.equal(
  reloadArgumentCount,
  0,
  "same-location reload must not receive a replacement URL"
);
assert.deepEqual(pendingStates, [true]);
refreshClock.advance(1_500);
assert.deepEqual(pendingStates, [true, false]);
assert.equal(
  refresh.request(),
  true,
  "a cancelled reload can be requested again"
);
assert.equal(reloadCount, 2);
refresh.close();

console.log("P071 Dashboard connection feedback presentation checks passed");
