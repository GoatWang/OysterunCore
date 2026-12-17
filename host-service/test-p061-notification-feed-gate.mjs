// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHostNotificationFeedController } from "../dev/client/web/src/host-notification-feed.mjs";

const testDir = dirname(fileURLToPath(import.meta.url));
const reactNotifications = readFileSync(
  join(testDir, "../dev/client/web-chat/src/oysterun/OysterunWebNotifications.ts"),
  "utf8"
);

for (const source of [reactNotifications]) {
  assert.match(source, /subscribeManagedHostConnectionStatus/);
  assert.match(source, /waitForManagedHostAvailability/);
  assert.match(source, /createHostNotificationFeedController/);
  assert.match(source, /subscribeOysterunHostNotificationFeeds/);
}
assert.doesNotMatch(
  reactNotifications,
  /new WebSocket\(getHost(?:CompleteMessage|Mail)NotificationFeedUrl/
);

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }

  serverClose() {
    this.close();
  }
}

let nextTimerId = 1;
const timers = new Map();
const setTimeoutImpl = (callback) => {
  const id = nextTimerId++;
  timers.set(id, callback);
  return id;
};
const clearTimeoutImpl = (id) => {
  timers.delete(id);
};

let token = "dashboard-token";
let managedHostStatus = { managed_host_unavailable: false };
let resolveAvailabilityCheck;
let availabilityChecks = 0;
const waitForManagedHostAvailability = () => {
  availabilityChecks += 1;
  return new Promise((resolve) => {
    resolveAvailabilityCheck = resolve;
  });
};
const payloads = [];
const controller = createHostNotificationFeedController({
  pathname: "/notifications/mail",
  payloadType: "mail_notification",
  onPayload: (payload) => payloads.push(payload),
  getToken: () => token,
  getManagedHostStatus: () => managedHostStatus,
  waitForManagedHostAvailability,
  WebSocketCtor: FakeWebSocket,
  getLocation: () => ({
    protocol: "https:",
    host: "h-abcdefghijklmnop.tunnel.oysterun.com",
  }),
  setTimeoutImpl,
  clearTimeoutImpl,
});

assert.equal(controller.connect(), true);
assert.equal(FakeWebSocket.instances.length, 1);
const firstSocket = FakeWebSocket.instances[0];
assert.match(firstSocket.url, /^wss:/);
assert.equal(new URL(firstSocket.url).searchParams.has("token"), false);
firstSocket.open();
assert.equal(controller.connect(), false, "duplicate connect must be ignored");

firstSocket.onmessage({
  data: JSON.stringify({
    type: "mail_notification",
    candidate: { mail_id: "mail-p061" },
  }),
});
assert.equal(payloads.length, 1);
firstSocket.onmessage({ data: JSON.stringify({ type: "other" }) });
firstSocket.onmessage({ data: "invalid-json" });
assert.equal(payloads.length, 1);

firstSocket.serverClose();
assert.equal(
  availabilityChecks,
  1,
  "socket close must actively probe managed Host availability"
);
assert.equal(timers.size, 0, "reconnect must wait for availability proof");

managedHostStatus = { managed_host_unavailable: true };
controller.handleManagedHostStatus(managedHostStatus);
assert.equal(timers.size, 0, "unavailable state must clear reconnect timer");
assert.equal(controller.status().managed_host_unavailable, true);
resolveAvailabilityCheck(false);
await Promise.resolve();
await Promise.resolve();
assert.equal(
  FakeWebSocket.instances.length,
  1,
  "failed availability proof must not reconnect while Host is unavailable"
);
assert.equal(timers.size, 0);

managedHostStatus = { managed_host_unavailable: false };
controller.handleManagedHostStatus(managedHostStatus);
assert.equal(FakeWebSocket.instances.length, 2);
const recoveredSocket = FakeWebSocket.instances[1];
recoveredSocket.open();
controller.handleManagedHostStatus(managedHostStatus);
assert.equal(
  FakeWebSocket.instances.length,
  2,
  "duplicate recovery status must not create a second socket"
);

managedHostStatus = { managed_host_unavailable: true };
controller.handleManagedHostStatus(managedHostStatus);
assert.equal(recoveredSocket.readyState, FakeWebSocket.CLOSED);
assert.equal(timers.size, 0, "intentional unavailable close must not reconnect");

token = "";
managedHostStatus = { managed_host_unavailable: false };
controller.handleManagedHostStatus(managedHostStatus);
assert.equal(
  FakeWebSocket.instances.length,
  3,
  "cookie-authenticated recovery must not depend on a JavaScript-readable dashboard token"
);

controller.close();
assert.equal(controller.status().closed, true);
assert.equal(timers.size, 0);

console.log("P061 notification feed unavailable gate tests passed");
