// R1027-OW21: a Host page shows only its own connection state. Requests of the Chat client
// kept loaded behind it (Matrix, /_matrix/...) do not mark the Host page disconnected; Host-page
// requests and transport events still do. The real browser connection and feedback modules run.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

const origin = "http://127.0.0.1:4402";
const windowListeners = new Map();
globalThis.window = { location: { href: `${origin}/app/scheduler`, origin }, fetch: globalThis.fetch };
globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
const navigatorState = { onLine: true, connection: { addEventListener() {}, removeEventListener() {} } };
Object.defineProperty(globalThis, "navigator", { configurable: true, value: navigatorState });
globalThis.addEventListener = (name, listener) => {
  const listeners = windowListeners.get(name) || new Set();
  listeners.add(listener);
  windowListeners.set(name, listeners);
};
globalThis.removeEventListener = (name, listener) => windowListeners.get(name)?.delete(listener);
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.sessionStorage = { getItem: () => null, setItem() {} };

const { DirectHostBrowserConnection, ManagedHostBrowserConnection } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);
const { hostPageConnectionStatus, normalizeHostConnectionStatus } = await import(
  "../dev/client/connectivity/host-connection-feedback.mjs"
);

let mode = "success";
const connection = new DirectHostBrowserConnection({
  origin,
  fetchImpl: async () => {
    if (mode === "failure") throw new TypeError("Failed to fetch");
    if (mode === "abort") throw new DOMException("The operation was aborted.", "AbortError");
    return Response.json({ ok: true });
  },
});
const notifications = [];
connection.subscribeStatus((status) => notifications.push(status));
const request = async (path, outcome) => {
  mode = outcome;
  await connection.fetch(`${origin}${path}`).catch(() => undefined);
  return connection.status();
};
const hostPage = (status) => normalizeHostConnectionStatus(hostPageConnectionStatus(status));
const overall = (status) => normalizeHostConnectionStatus(status);
const CHAT_SYNC = "/_matrix/client/v3/sync?timeout=30000";
const SCHEDULER = "/scheduler/jobs";

let status = await request(SCHEDULER, "success");
assert.equal(status.connection_state, "connected");
assert.equal(status.host_page_connection_state, "connected");
assert.equal(status.host_page_last_request_failed, false);

// The hidden Chat's request times out or fails: overall state as before, Host page unaffected.
status = await request(CHAT_SYNC, "failure");
assert.equal(status.last_request_failed, true, "the Chat keeps its own failure signal");
assert.equal(status.connection_state, "recovering");
assert.equal(status.host_page_last_request_failed, false);
assert.equal(status.host_page_connection_state, "connected");
assert.equal(hostPage(status).connected, true, "the Host page's green line stays");
assert.equal(overall(status).connected, false, "callers of the overall state are unchanged");
assert.ok(notifications.length > 0);

// A real Host-page request failure is shown on the Host page.
status = await request(SCHEDULER, "failure");
assert.equal(status.host_page_last_request_failed, true);
assert.equal(status.host_page_connection_state, "recovering");
assert.equal(hostPage(status).connected, false, "a Host outage still shows on the Host page");

// A Chat success does not hide a Host-page failure; the next Host-page success clears it.
status = await request(CHAT_SYNC, "success");
assert.equal(status.last_request_failed, false);
assert.equal(status.host_page_last_request_failed, true);
assert.equal(hostPage(status).connected, false);
status = await request(SCHEDULER, "success");
assert.equal(status.host_page_last_request_failed, false);
assert.equal(hostPage(status).connected, true);

// A Chat failure after a Host-page failure keeps the Host-page failure.
await request(SCHEDULER, "failure");
status = await request(CHAT_SYNC, "failure");
assert.equal(status.host_page_last_request_failed, true);
await request(SCHEDULER, "success");

// Aborted requests change nothing.
const before = connection.status();
status = await request(SCHEDULER, "abort");
assert.equal(status.host_page_last_request_failed, before.host_page_last_request_failed);
assert.equal(status.last_request_failed, before.last_request_failed);

// A transport event (browser offline) counts for the Host page too.
navigatorState.onLine = false;
for (const listener of windowListeners.get("offline") || []) listener();
status = connection.status();
assert.equal(status.connection_state, "disconnected");
assert.equal(status.host_page_connection_state, "disconnected");
assert.equal(hostPage(status).connected, false);
navigatorState.onLine = true;
for (const listener of windowListeners.get("online") || []) listener();
await request(SCHEDULER, "success");

// A status without the Host-page view (older caller) passes through unchanged.
const legacy = { last_request_failed: true, connection_state: "recovering" };
assert.equal(hostPageConnectionStatus(legacy), legacy);

// The Managed connection has the same split.
for (const name of ["lastRequestFailed"]) {
  const descriptor = Object.getOwnPropertyDescriptor(ManagedHostBrowserConnection.prototype, name);
  assert.equal(typeof descriptor?.get, "function");
  assert.equal(typeof descriptor?.set, "function");
}
const managedLike = Object.create(ManagedHostBrowserConnection.prototype);
managedLike.notifyStatusListeners = () => {};
managedLike.lastRequestFailed = false;
managedLike.markRequestResult(true, CHAT_SYNC);
assert.equal(managedLike.lastRequestFailed, true);
assert.equal(managedLike.hostPageRequestFailed, false);
managedLike.markRequestResult(true, SCHEDULER);
assert.equal(managedLike.hostPageRequestFailed, true);
managedLike.lastRequestFailed = false;
assert.equal(managedLike.hostPageRequestFailed, false, "a transport event resets both");

console.log("PASS R1027-OW21 Host page connection view");
