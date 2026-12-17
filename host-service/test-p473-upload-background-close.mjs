// Owner walk 2026-11-08 (P473): a hidden page does not close Managed WebRTC under a
// media upload; the close waits for the upload and happens only if the page is still
// hidden. Other requests keep today's 30-second rule.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const documentListeners = new Map();
globalThis.document = {
  visibilityState: "visible",
  addEventListener: (name, listener) => documentListeners.set(name, listener),
  removeEventListener: () => {},
};
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
const storage = new Map([["oysterun_token", "p473-token"]]);
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {} };
globalThis.RTCPeerConnection = function RTCPeerConnection() {};
globalThis.window ??= globalThis;
globalThis.location = new URL("https://host.invalid/app/sessions");

const { ManagedHostBrowserConnection } = await import("../dev/client/connectivity/managed-host-browser.mjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function connectionWithPendingRequests(graceMs = 5) {
  document.visibilityState = "visible";
  const connection = new ManagedHostBrowserConnection({
    origin: "https://host.invalid",
    fetchImpl: async () => Response.json({ status: "ok" }),
    diagnostic: () => {},
    managedBackgroundGraceMs: graceMs,
  });
  const restarts = [];
  connection.restartWebRtc = async (reason) => {
    restarts.push(reason);
    return true;
  };
  connection.logicalConnection.status = () => ({ active_path_kind: "webrtc", transition_state: "stable" });
  connection.peer = { connectionState: "connected", iceConnectionState: "connected" };
  const pending = [];
  connection.performFetch = () => new Promise((resolve) => pending.push(() => resolve(Response.json({ content_uri: "mxc://x" }))));
  return { connection, restarts, pending };
}

const hide = async () => {
  document.visibilityState = "hidden";
  await documentListeners.get("visibilitychange")();
};

test("a hidden page keeps WebRTC while an upload runs, then closes it if still hidden", async () => {
  const { connection, restarts, pending } = connectionWithPendingRequests();
  const upload = connection.fetch("https://host.invalid/_matrix/media/v3/upload", { method: "POST" }, { upload: true });
  await hide();
  await sleep(30);
  assert.deepEqual(restarts, [], "no close while the upload runs");
  pending[0]();
  await upload;
  assert.deepEqual(restarts, ["page_backgrounded"], "closed once the upload ended");
});

test("the page coming back before the upload ends cancels the waiting close", async () => {
  const { connection, restarts, pending } = connectionWithPendingRequests();
  const upload = connection.fetch("https://host.invalid/_matrix/media/v3/upload", { method: "POST" }, { upload: true });
  await hide();
  await sleep(30);
  document.visibilityState = "visible";
  await documentListeners.get("visibilitychange")();
  pending[0]();
  await upload;
  await sleep(10);
  assert.ok(!restarts.includes("page_backgrounded"));
});

test("an ordinary request does not hold the close", async () => {
  const { connection, restarts, pending } = connectionWithPendingRequests();
  const read = connection.fetch("https://host.invalid/session/status", { method: "GET" });
  await hide();
  await sleep(30);
  assert.deepEqual(restarts, ["page_backgrounded"]);
  pending[0]();
  await read;
});
