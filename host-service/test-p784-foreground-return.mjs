// P784 (Owner 2026-12-08 A): coming back to the iPhone App shows new messages as fast as a notification tap.
// F1: the shown Session's long-poll is ended on return on the Managed transport too (Direct slot count unchanged).
// F2: a shown client in RECONNECTING retries at once on return; other states are left alone.
// F3: after more than the threshold in the background, return moves to bootstrap at once (no health probe) and
// cancels the pending background close; under the threshold the P463/P776 behavior is unchanged.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { createBackgroundSyncGate, retryReconnectingClientsOnReturn, DIRECT_BACKGROUND_SYNC_SLOTS } = await import(
  pathToFileURL(join(root, "dev/client/connectivity/background-sync-gate.mjs")).href
);
const { ManagedHostBrowserConnection } = await import(
  pathToFileURL(join(root, "dev/client/connectivity/managed-host-browser.mjs")).href
);
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

// A long-poll that never answers (its path died while the App slept) unless aborted.
function deadConnectionServer() {
  const open = [];
  const fetchFn = (url, init) => new Promise((resolve, reject) => {
    const entry = { url: String(url), aborted: false, finish: () => resolve(new Response("{}")) };
    init?.signal?.addEventListener("abort", () => { entry.aborted = true; reject(new Error("aborted")); }, { once: true });
    open.push(entry);
  });
  return { fetchFn, open };
}

// ---------------------------------------------------------------- F1

test("F1: on the Managed transport (no slot limit) the shown long-poll sent before leaving ends on return", async () => {
  const gate = createBackgroundSyncGate({ maxConcurrent: Infinity });
  const server = deadConnectionServer();
  const shown = gate.client().wrapFetch(server.fetchFn);
  const poll = shown("https://h/_matrix/client/v3/sync?since=m7&timeout=30000");
  await tick();
  const leftAt = Date.now() + 1;
  await tick(10);
  gate.endForegroundLongPollsStartedBefore(leftAt);
  const response = await poll;
  assert.deepEqual(await response.json(), { next_batch: "m7", rooms: { join: {}, invite: {}, leave: {} } });
  assert.equal(server.open[0].aborted, true, "the old /sync on the dead path is aborted");
  // The next /sync is the P655 catch-up (no long-poll).
  const catchUp = shown("https://h/_matrix/client/v3/sync?since=m7&timeout=30000").catch(() => undefined);
  await tick();
  assert.match(server.open[1].url, /[?&]timeout=0(&|$)/);
  server.open[1].finish();
  await catchUp;
});

test("F1 (Pixel HP): on Managed the catch-up after a return goes once, with no 1 s deadline", async () => {
  const gate = createBackgroundSyncGate({ maxConcurrent: Infinity });
  const calls = [];
  const fetchFn = (url, init) => new Promise((resolve, reject) => {
    const call = { url: String(url), aborted: false };
    calls.push(call);
    init?.signal?.addEventListener("abort", () => { call.aborted = true; reject(new Error("aborted")); }, { once: true });
    if (/[?&]timeout=0(&|$)/.test(call.url)) setTimeout(() => resolve(new Response(JSON.stringify({ next_batch: "w2" }))), 1_500);
  });
  const shown = gate.client().wrapFetch(fetchFn);
  const stuck = shown("https://h/_matrix/client/v3/sync?since=w1&timeout=30000");
  await tick();
  gate.endForegroundLongPollsStartedBefore(Date.now() + 1);
  await stuck;
  const response = await shown("https://h/_matrix/client/v3/sync?since=w1&timeout=30000");
  assert.deepEqual(await response.json(), { next_batch: "w2" }, "a slow first answer (1.5 s) still arrives");
  const catchUps = calls.slice(1);
  assert.equal(catchUps.length, 1, "one catch-up, no burst");
  assert.match(catchUps[0].url, /[?&]timeout=0(&|$)/);
  assert.equal(catchUps[0].aborted, false);
});

test("F1: on a Direct address the P655 catch-up burst is unchanged", async () => {
  const gate = createBackgroundSyncGate();
  const calls = [];
  const fetchFn = (url, init) => new Promise((resolve, reject) => {
    calls.push(String(url));
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    if (calls.length === 7) resolve(new Response("{}"));
  });
  const shown = gate.client().wrapFetch(fetchFn);
  const stuck = shown("https://h/_matrix/client/v3/sync?since=d1&timeout=30000");
  await tick();
  gate.endForegroundLongPollsStartedBefore(Date.now() + 1);
  await stuck;
  await shown("https://h/_matrix/client/v3/sync?since=d1&timeout=30000");
  assert.equal(calls.length, 7, "the ended long-poll, one 1 s catch-up, then a burst of 5");
});

test("F1 (HP): a long-poll sent while the page was hidden, before suspension, is ended on return too", async () => {
  const gate = createBackgroundSyncGate({ maxConcurrent: Infinity });
  const server = deadConnectionServer();
  const leftAt = Date.now();
  await tick(10);
  const poll = gate.client().wrapFetch(server.fetchFn)("https://h/_matrix/client/v3/sync?since=h9&timeout=30000");
  await tick();
  gate.endForegroundLongPollsStartedBefore(Date.now()); // the page passes the return time, not leftAt
  assert.ok(leftAt < Date.now());
  assert.deepEqual(await (await poll).json(), { next_batch: "h9", rooms: { join: {}, invite: {}, leave: {} } });
  assert.equal(server.open[0].aborted, true);
});

test("F1: on Managed a long-poll started after the return and background long-polls are kept", async () => {
  const gate = createBackgroundSyncGate({ maxConcurrent: Infinity });
  const server = deadConnectionServer();
  const warm = gate.client();
  warm.setBackground(true);
  let warmSettled = false;
  void warm.wrapFetch(server.fetchFn)("https://h/_matrix/client/v3/sync?since=w1&timeout=30000").then(() => { warmSettled = true; });
  const before = Date.now() - 1000;
  let shownSettled = false;
  void gate.client().wrapFetch(server.fetchFn)("https://h/_matrix/client/v3/sync?since=s1&timeout=30000").then(() => { shownSettled = true; });
  await tick();
  gate.endForegroundLongPollsStartedBefore(before);
  gate.endForegroundLongPollsStartedBefore(Date.now() + 1000);
  await tick();
  assert.equal(warmSettled, false, "a parked client's long-poll is not ended");
  assert.equal(server.open.find((e) => e.url.includes("since=w1")).aborted, false);
  assert.equal(shownSettled, true, "only the shown one is ended");
  server.open.forEach((entry) => entry.finish());
});

test("F1: Direct slot limits (P408) are unchanged and Managed still has no limit", async () => {
  const direct = createBackgroundSyncGate();
  assert.equal(direct.status().maxConcurrent, DIRECT_BACKGROUND_SYNC_SLOTS);
  assert.equal(DIRECT_BACKGROUND_SYNC_SLOTS, 2);
  const server = deadConnectionServer();
  const warm = [1, 2, 3, 4, 5].map(() => direct.client());
  warm.forEach((c) => c.setBackground(true));
  warm.forEach((c, i) => void c.wrapFetch(server.fetchFn)(`https://h/_matrix/client/v3/sync?since=d${i}&timeout=30000`));
  await tick();
  assert.deepEqual(direct.status(), { active: 2, waiting: 3, maxConcurrent: 2 });
  assert.equal(server.open.length, 2);
  // A shown client never waits for a slot.
  void direct.client().wrapFetch(server.fetchFn)("https://h/_matrix/client/v3/sync?since=shown&timeout=30000");
  await tick();
  assert.equal(server.open.length, 3);

  const managed = createBackgroundSyncGate({ maxConcurrent: Infinity });
  const mServer = deadConnectionServer();
  const mWarm = [1, 2, 3, 4, 5].map(() => managed.client());
  mWarm.forEach((c) => c.setBackground(true));
  mWarm.forEach((c, i) => void c.wrapFetch(mServer.fetchFn)(`https://h/_matrix/client/v3/sync?since=m${i}&timeout=30000`));
  await tick();
  assert.equal(mServer.open.length, 5);
  assert.equal(managed.status().waiting, 0);
  server.open.forEach((entry) => entry.finish());
  mServer.open.forEach((entry) => entry.finish());
});

// ---------------------------------------------------------------- F2

test("F2: only a client in RECONNECTING is retried", () => {
  const states = ["RECONNECTING", "SYNCING", "PREPARED", "ERROR", "CATCHUP", "STOPPED", null];
  const clients = states.map((state) => ({ state, retries: 0, getSyncState() { return this.state; }, retryImmediately() { this.retries += 1; return true; } }));
  assert.equal(retryReconnectingClientsOnReturn(new Set(clients)), 1);
  assert.deepEqual(clients.map((c) => [c.state, c.retries]), states.map((s) => [s, s === "RECONNECTING" ? 1 : 0]));
});

test("F2: a real matrix-js-sdk client in RECONNECTING syncs again at once instead of after its 2-7 s back-off", async () => {
  const { createClient, MemoryStore } = await import(
    pathToFileURL(join(root, "dev/client/web-chat/node_modules/matrix-js-sdk/lib/index.js")).href
  );
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const syncs = [];
  let failNext = false;
  const fetchFn = async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith("/sync")) {
      syncs.push(Date.now());
      if (syncs.length === 1) return json({ next_batch: "s1", rooms: { join: {} } });
      if (failNext) { failNext = false; throw new TypeError("Load failed"); }
      // The retried /sync (after return) answers at once, as a healthy Host does with new messages.
      if (syncs.length === 3) return json({ next_batch: "s3", rooms: { join: {} } });
      // A long-poll with nothing new: held until the client stops.
      return new Promise((_resolve, reject) => {
        const abort = () => reject(new DOMException("aborted", "AbortError"));
        if (init.signal?.aborted) abort();
        else init.signal?.addEventListener("abort", abort, { once: true });
      });
    }
    if (parsed.pathname.endsWith("/filter") && init.method === "POST") return json({ filter_id: "f" });
    if (parsed.pathname.endsWith("/versions")) return json({ versions: ["v1.11"] });
    return json({});
  };
  failNext = true;
  // matrix-js-sdk leaves request timers (up to the 110 s sync deadline) running after stopClient; the ones
  // created during this test are cleared at its end so the file does not wait for them.
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  const sdkTimers = new Set();
  globalThis.setTimeout = (...args) => { const id = realSetTimeout(...args); sdkTimers.add(id); return id; };
  globalThis.setInterval = (...args) => { const id = realSetInterval(...args); sdkTimers.add(id); return id; };
  const mx = createClient({ baseUrl: "https://h", accessToken: "t", userId: "@u:x", deviceId: "D", store: new MemoryStore(), fetchFn });
  try {
    await mx.startClient();
    for (let i = 0; i < 100 && mx.getSyncState() !== "RECONNECTING"; i += 1) await tick(10);
    assert.equal(mx.getSyncState(), "RECONNECTING", "the second /sync failed (a dead path after sleep)");
    const syncsBefore = syncs.length;
    const returnedAt = Date.now();
    assert.equal(retryReconnectingClientsOnReturn([mx]), 1);
    for (let i = 0; i < 100 && syncs.length === syncsBefore; i += 1) await tick(10);
    assert.ok(syncs.length > syncsBefore, "a new /sync was sent");
    const retriedAfterMs = syncs[syncsBefore] - returnedAt;
    assert.ok(retriedAfterMs < 1000, `sent ${retriedAfterMs} ms after return (back-off is 2000-7000 ms)`);
    for (let i = 0; i < 100 && mx.getSyncState() === "RECONNECTING"; i += 1) await tick(10);
    assert.equal(mx.getSyncState(), "SYNCING", "the answered retry ends RECONNECTING");
    // Now SYNCING: another return does not poke it.
    assert.equal(retryReconnectingClientsOnReturn([mx]), 0);
  } finally {
    mx.stopClient();
    globalThis.setTimeout = realSetTimeout;
    globalThis.setInterval = realSetInterval;
    await tick(20);
    sdkTimers.forEach((id) => { clearTimeout(id); clearInterval(id); });
  }
});

test("F1/F2 wiring: the page ends old long-polls and retries shown clients on visibility, pageshow and App foreground", () => {
  const source = readFileSync(join(root, "dev/client/web-chat/src/client/initMatrix.ts"), "utf8");
  assert.doesNotMatch(
    readFileSync(join(root, "dev/client/connectivity/background-sync-gate.mjs"), "utf8"),
    /maxConcurrent === Infinity \? null/,
    "foreground long-poll registration no longer depends on the slot count"
  );
  // Every long-poll sent before the return, including one sent while hidden before the App was suspended.
  assert.match(source, /routeCBackgroundSyncGate\.endForegroundLongPollsStartedBefore\(Date\.now\(\)\);\s*retryReconnectingClientsOnReturn\(routeCShownClients\);/);
  assert.match(source, /document\.addEventListener\('visibilitychange', \(\) => \(document\.visibilityState === 'hidden' \? left\(\) : back\(\)\)\);/);
  assert.match(source, /window\.addEventListener\('pageshow', back\);/);
  assert.match(source, /addListener\?\.\('appStateChange', \(\{ isActive \}: \{ isActive: boolean \}\) =>\s*isActive \? back\(\) : left\(\)/);
  // Shown clients are tracked: added when created or shown, removed when parked or retired.
  assert.match(source, /if \(background\) routeCShownClients\.delete\(mx\);\s*else routeCShownClients\.add\(mx\);/);
  assert.match(source, /routeCBackgroundSyncClients\.set\(mx, backgroundSync\);\s*routeCShownClients\.add\(mx\);/);
  assert.match(source, /mx\.stopClient\(\);\s*routeCShownClients\.delete\(mx\);/);
});

// ---------------------------------------------------------------- F3

function createBlackholeTransport() {
  const pending = [];
  return {
    closed: false,
    failedError: null,
    pending,
    request(req, { signal, timeoutMs } = {}) {
      return new Promise((_resolve, reject) => {
        pending.push({ req });
        let timer = null;
        const finish = (err) => { clearTimeout(timer); reject(err); };
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) timer = setTimeout(() => finish(new Error("Request timed out")), timeoutMs);
        if (signal) {
          const onAbort = () => finish(new DOMException("The operation was aborted.", "AbortError"));
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }
      });
    },
    close() { this.closed = true; },
  };
}

function installBrowserGlobals() {
  const listeners = { doc: new Map(), win: new Map(), conn: new Map(), app: new Set() };
  const add = (map, ev, fn) => { if (!map.has(ev)) map.set(ev, new Set()); map.get(ev).add(fn); };
  const rem = (map, ev, fn) => map.get(ev)?.delete(fn);
  const connection = { type: "wifi", addEventListener: (ev, fn) => add(listeners.conn, ev, fn), removeEventListener: (ev, fn) => rem(listeners.conn, ev, fn) };
  const storage = new Map([["oysterun_token", "test-dash-token"]]);
  const prev = {
    document: globalThis.document, window: globalThis.window, navigator: globalThis.navigator, localStorage: globalThis.localStorage,
    RTCPeerConnection: globalThis.RTCPeerConnection, addEventListener: globalThis.addEventListener,
    removeEventListener: globalThis.removeEventListener, Capacitor: globalThis.Capacitor,
  };
  globalThis.document = { visibilityState: "visible", addEventListener: (ev, fn) => add(listeners.doc, ev, fn), removeEventListener: (ev, fn) => rem(listeners.doc, ev, fn) };
  globalThis.window = {
    location: { origin: "https://h-p784test12345678.tunnel.oysterun.com", href: "https://h-p784test12345678.tunnel.oysterun.com/app/" },
    addEventListener: (ev, fn) => add(listeners.win, ev, fn), removeEventListener: (ev, fn) => rem(listeners.win, ev, fn),
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true, connection } });
  globalThis.localStorage = { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
  globalThis.addEventListener = (ev, fn) => add(listeners.win, ev, fn);
  globalThis.removeEventListener = (ev, fn) => rem(listeners.win, ev, fn);
  globalThis.RTCPeerConnection = function FakeRTCPeerConnection() {};
  globalThis.Capacitor = { Plugins: { App: { addListener: (ev, fn) => { if (ev === "appStateChange") listeners.app.add(fn); return Promise.resolve({ remove() {} }); } } } };
  return {
    setVisibility(state) {
      globalThis.document.visibilityState = state;
      listeners.doc.get("visibilitychange")?.forEach((fn) => fn());
    },
    emitFocus: () => listeners.win.get("focus")?.forEach((fn) => fn()),
    emitAppState: (isActive) => listeners.app.forEach((fn) => fn({ isActive })),
    restore() {
      globalThis.document = prev.document;
      globalThis.window = prev.window;
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: prev.navigator });
      globalThis.localStorage = prev.localStorage;
      globalThis.RTCPeerConnection = prev.RTCPeerConnection;
      globalThis.addEventListener = prev.addEventListener;
      globalThis.removeEventListener = prev.removeEventListener;
      globalThis.Capacitor = prev.Capacitor;
    },
  };
}

// A connection kept on a WebRTC path that died silently while the App slept; reconnects are counted, not run.
async function sleptConnection({ foregroundAfterMs, probeTimeoutMs = 2_000 }) {
  const env = installBrowserGlobals();
  const diagnostics = [];
  const conn = new ManagedHostBrowserConnection({
    origin: "https://h-p784test12345678.tunnel.oysterun.com",
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    diagnostic: (ev) => diagnostics.push(ev),
    managedHealthProbeTimeoutMs: probeTimeoutMs,
    managedForegroundBootstrapAfterMs: foregroundAfterMs,
  });
  const reconnects = [];
  conn.connectWebRtc = (input) => {
    reconnects.push(input);
    return new Promise(() => {});
  };
  const dead = createBlackholeTransport();
  conn.peer = { connectionState: "connected", iceConnectionState: "connected", close() { this.connectionState = "closed"; } };
  conn.webRtcTransport = dead;
  conn.activeConnection = { connectionId: "conn-slept", connectionAttemptId: "att-1", connectedAt: Date.now() - 60_000 };
  conn.lastWebRtcActivityAt = Date.now();
  await conn.logicalConnection.activateWebRtc({ transport: dead, connectionId: "conn-slept" });
  return { env, conn, dead, diagnostics, reconnects };
}

const overThreshold = (diagnostics) =>
  diagnostics.filter((d) => d.event_type === "managed_webrtc_restart_trigger" && d.health_failed_check === "background_over_threshold");

test("F3: the default threshold is 15 s", () => {
  const source = readFileSync(join(root, "dev/client/connectivity/managed-host-browser.mjs"), "utf8");
  assert.match(source, /const MANAGED_FOREGROUND_BOOTSTRAP_AFTER_MS = 15_000;/);
});

for (const [label, comeBack] of [
  ["visibilitychange", (env) => env.setVisibility("visible")],
  ["focus before visibilitychange (iOS)", (env) => { globalThis.document.visibilityState = "visible"; env.emitFocus(); }],
]) {
  test(`F3: over the threshold, return by ${label} moves to bootstrap at once and cancels the background close`, async () => {
    const { env, conn, dead, diagnostics, reconnects } = await sleptConnection({ foregroundAfterMs: 30 });
    try {
      env.setVisibility("hidden");
      assert.notEqual(conn.backgroundCloseTimer, null, "the 30 s background close is pending");
      await tick(50);
      const returnedAt = Date.now();
      comeBack(env);
      assert.equal(conn.backgroundCloseTimer, null, "the pending background close is cancelled");
      for (let i = 0; i < 50 && conn.logicalConnection.status().active_path_kind !== "bootstrap"; i += 1) await tick(2);
      assert.equal(conn.logicalConnection.status().active_path_kind, "bootstrap");
      assert.ok(Date.now() - returnedAt < 500, "no 2 s health probe wait");
      assert.equal(dead.pending.filter((p) => p.req.path === "/health").length, 0, "no health probe on the dead path");
      assert.equal(overThreshold(diagnostics).length, 1);
      assert.equal(conn.status().connection_state, "recovering", "the status shows Reconnecting while WebRTC is rebuilt");
      // Requests go through bootstrap now.
      const response = await conn.fetch("https://h-p784test12345678.tunnel.oysterun.com/providers");
      assert.equal(response.status, 200);
      for (let i = 0; i < 50 && reconnects.length === 0; i += 1) await tick(2);
      assert.equal(reconnects.length, 1, "WebRTC is rebuilt behind it");
      // The other foreground events of the same return do nothing more.
      env.emitFocus();
      env.setVisibility("visible");
      await tick(10);
      assert.equal(overThreshold(diagnostics).length, 1);
    } finally {
      await conn.close();
      env.restore();
    }
  });
}

test("F3: App backgrounding (appStateChange) also starts the background clock", async () => {
  const { env, conn, diagnostics } = await sleptConnection({ foregroundAfterMs: 30 });
  try {
    env.emitAppState(false);
    assert.notEqual(conn.backgroundedAt, null);
    await tick(50);
    env.emitAppState(true);
    env.emitFocus();
    for (let i = 0; i < 50 && conn.logicalConnection.status().active_path_kind !== "bootstrap"; i += 1) await tick(2);
    assert.equal(conn.logicalConnection.status().active_path_kind, "bootstrap");
    assert.equal(overThreshold(diagnostics).length, 1);
  } finally {
    await conn.close();
    env.restore();
  }
});

test("F3: under the threshold the return keeps the existing health probe and the path", async () => {
  const { env, conn, dead, diagnostics } = await sleptConnection({ foregroundAfterMs: 60_000, probeTimeoutMs: 200 });
  try {
    env.setVisibility("hidden");
    await tick(20);
    env.setVisibility("visible");
    assert.equal(conn.backgroundCloseTimer, null, "the background close is cancelled as before");
    await tick(10);
    assert.equal(dead.pending.filter((p) => p.req.path === "/health").length, 1, "the P463 page_foregrounded probe runs");
    assert.equal(conn.logicalConnection.status().active_path_kind, "webrtc", "kept until the probe decides");
    assert.equal(overThreshold(diagnostics).length, 0);
    assert.equal(conn.backgroundedAt, null);
  } finally {
    await conn.close();
    env.restore();
  }
});

test("F3 + P776: an attempt already under way is not interrupted", async () => {
  const { env, conn, diagnostics, reconnects } = await sleptConnection({ foregroundAfterMs: 30 });
  try {
    env.setVisibility("hidden");
    await tick(50);
    conn.connectingPeer = { close() {} };
    env.setVisibility("visible");
    await tick(20);
    assert.equal(overThreshold(diagnostics).length, 0);
    assert.equal(reconnects.length, 0);
    assert.equal(conn.logicalConnection.status().active_path_kind, "webrtc");
    conn.connectingPeer = null;
  } finally {
    await conn.close();
    env.restore();
  }
});

test("F3: a media upload in flight keeps the WebRTC path (Owner walk 2026-11-08)", async () => {
  const { env, conn, diagnostics } = await sleptConnection({ foregroundAfterMs: 30, probeTimeoutMs: 200 });
  try {
    env.setVisibility("hidden");
    await tick(50);
    conn.uploadsInFlight = 1;
    env.setVisibility("visible");
    await tick(10);
    assert.equal(overThreshold(diagnostics).length, 0);
    assert.equal(conn.logicalConnection.status().active_path_kind, "webrtc");
    conn.uploadsInFlight = 0;
  } finally {
    await conn.close();
    env.restore();
  }
});

test("F3: a desktop window focus without leaving the page changes nothing", async () => {
  const { env, conn, dead, diagnostics } = await sleptConnection({ foregroundAfterMs: 0 });
  try {
    env.emitFocus();
    await tick(10);
    assert.equal(overThreshold(diagnostics).length, 0);
    assert.equal(dead.pending.length, 0, "a recently active path is kept without a probe (P776)");
    assert.equal(conn.logicalConnection.status().active_path_kind, "webrtc");
  } finally {
    await conn.close();
    env.restore();
  }
});
