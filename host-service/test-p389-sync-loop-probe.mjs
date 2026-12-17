// P389: the Chat page reports its Matrix sync loop state (which await the
// loop is in, last sync request/response, the error when it stopped) through
// the browser transport diagnostics.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { createMatrixSyncLoopProbe } from "../dev/client/connectivity/matrix-sync-loop-probe.mjs";

function harness({ storeReleaseAfterMs = 60_000 } = {}) {
  let clock = 1_000_000;
  const timers = [];
  const listeners = { document: {}, window: {} };
  const documentRef = {
    visibilityState: "visible",
    addEventListener: (type, fn) => (listeners.document[type] = fn),
    removeEventListener: () => {},
  };
  const windowRef = {
    addEventListener: (type, fn) => (listeners.window[type] = fn),
    removeEventListener: () => {},
    setInterval: (fn) => timers.push(fn),
    clearInterval: () => {},
    setTimeout: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      if (ms >= 1_000) timer.unref?.();
      return timer;
    },
    clearTimeout: (timer) => clearTimeout(timer),
  };
  const reports = [];
  const probe = createMatrixSyncLoopProbe({
    report: (event) => reports.push(event),
    now: () => clock,
    stallAfterMs: 90_000,
    storeReleaseAfterMs,
    windowRef,
    documentRef,
  });
  const client = new EventEmitter();
  client.syncApi = { running: true };
  return {
    probe,
    client,
    reports,
    documentRef,
    listeners,
    advance: (ms) => {
      clock += ms;
      for (const fn of timers) fn();
    },
  };
}

test("a failing store save is reported with its stage and error", async () => {
  const { probe, client, reports } = harness();
  const store = {
    setSyncData: async () => {},
    save: async () => {
      throw Object.assign(new Error("Connection to Indexed Database server lost"), { name: "UnknownError" });
    },
  };
  probe.wrapStore(store);
  probe.attach(client);
  await store.setSyncData({});
  await assert.rejects(store.save(), /Indexed Database/);
  const event = reports.find((report) => report.reason === "store_error");
  assert.equal(event.event_type, "matrix_sync_loop_state");
  assert.equal(event.stage, "store_save");
  assert.equal(event.error_code, "UnknownError");
});

test("a loop waiting on the store is reported as stalled and on return to the foreground", async () => {
  const { probe, client, reports, documentRef, listeners, advance } = harness();
  const fetchFn = probe.wrapFetch(async () => new Response("{}"));
  const store = { setSyncData: () => new Promise(() => {}), save: async () => {} };
  probe.wrapStore(store);
  probe.attach(client);
  client.emit("sync", "SYNCING", "SYNCING", {});
  await fetchFn("https://h/_matrix/client/v3/sync?timeout=30000");
  advance(20_000);
  void store.setSyncData({});
  advance(89_000);
  assert.equal(reports.filter((report) => report.reason === "stalled").length, 0);
  advance(2_000);
  const stalled = reports.filter((report) => report.reason === "stalled");
  assert.equal(stalled.length, 1);
  assert.equal(stalled[0].stage, "store_set_sync_data");
  assert.equal(stalled[0].sync_state, "SYNCING");
  assert.equal(stalled[0].loop_running, "true");
  assert.equal(stalled[0].since_last_sync_request_ms, 111_000);
  advance(30_000);
  assert.equal(reports.filter((report) => report.reason === "stalled").length, 1, "once per stall");
  documentRef.visibilityState = "visible";
  listeners.document.visibilitychange();
  const foreground = reports.at(-1);
  assert.equal(foreground.reason, "foreground");
  assert.equal(foreground.stage, "store_set_sync_data");
  assert.equal(foreground.stage_duration_ms, 121_000);
});

test("a sync request failure and an error state are reported; other requests pass through", async () => {
  const { probe, client, reports } = harness();
  let calls = 0;
  const fetchFn = probe.wrapFetch(async (url) => {
    calls += 1;
    if (String(url).includes("/sync")) throw Object.assign(new Error("down"), { code: "managed_host_unavailable" });
    return new Response("{}");
  });
  probe.attach(client);
  await fetchFn("https://h/_matrix/client/v3/rooms/r/messages");
  await assert.rejects(fetchFn("https://h/_matrix/client/v3/sync?timeout=0"));
  client.emit("sync", "ERROR", "SYNCING", { error: { errcode: "M_UNKNOWN" } });
  const event = reports.find((report) => report.reason === "sync_state");
  assert.equal(event.sync_state, "ERROR");
  assert.equal(event.error_code, "M_UNKNOWN");
  assert.equal(calls, 2);
  await assert.rejects(probe.wrapFetch(async () => {
    throw new DOMException("The operation was aborted.", "AbortError");
  })("https://h/_matrix/client/v3/sync?timeout=30000"));
  assert.equal(probe.snapshot("foreground").error_code, "AbortError");
});

test("fix: a store write that never finishes releases the loop once, and later writes do not wait", async () => {
  const { probe, client, reports } = harness({ storeReleaseAfterMs: 30 });
  let saves = 0;
  const store = {
    setSyncData: async () => {},
    save: () => {
      saves += 1;
      return new Promise(() => {}); // the suspended IndexedDB write
    },
  };
  probe.wrapStore(store);
  probe.attach(client);
  const startedAt = Date.now();
  assert.equal(await store.save(), undefined);
  assert.ok(Date.now() - startedAt >= 25, "waited for the bounded time");
  const released = reports.filter((report) => report.reason === "store_released");
  assert.equal(released.length, 1);
  assert.equal(released[0].stage, "store_save");
  const again = Date.now();
  await store.save();
  assert.ok(Date.now() - again < 25, "a later write does not wait while the earlier one is unfinished");
  assert.equal(saves, 2, "the store still receives every call");
  assert.equal(reports.filter((report) => report.reason === "store_released").length, 1);
});

test("fix: a normal store write is awaited as before", async () => {
  const { probe, client } = harness({ storeReleaseAfterMs: 30 });
  let written = false;
  const store = {
    setSyncData: async () => {},
    save: () => new Promise((resolve) => setTimeout(() => ((written = true), resolve("saved")), 5)),
  };
  probe.wrapStore(store);
  probe.attach(client);
  assert.equal(await store.save(), "saved");
  assert.equal(written, true);
});
