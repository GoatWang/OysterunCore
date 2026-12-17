// P776 (Owner 2026-12-07 A): idle page shows "Connected" while requests never complete.
// Covers all 5 RCA scenarios + truthful status bar + HostPreferencesSurface initial-load recovery.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { OysterunLogicalHostConnection } from "../dev/client/connectivity/logical-host-connection.mjs";
import { OysterunWebRtcLogicalTransport } from "../dev/client/connectivity/webrtc-logical-transport.mjs";
import {
  hostPageConnectionStatus,
  normalizeHostConnectionStatus,
} from "../dev/client/connectivity/host-connection-feedback.mjs";
import { ManagedHostBrowserConnection } from "../dev/client/connectivity/managed-host-browser.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function createBlackholeTransport() {
  const pending = [];
  return {
    closed: false,
    failedError: null,
    pending,
    request(req, { signal, timeoutMs } = {}) {
      return new Promise((_resolve, reject) => {
        const entry = { req, reject };
        pending.push(entry);
        let timer = null;
        const finish = (err) => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          reject(err);
        };
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
          timer = setTimeout(() => finish(new Error("Request timed out")), timeoutMs);
        }
        if (signal) {
          const onAbort = () => finish(new DOMException("The operation was aborted.", "AbortError"));
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }
      });
    },
    close() {
      this.closed = true;
    },
  };
}

function createFakeBootstrapTransport(handler) {
  const calls = [];
  return {
    calls,
    async request(req) {
      calls.push({ method: req.method, path: req.path });
      return handler(req);
    },
  };
}

function installBrowserGlobals() {
  const listeners = { doc: new Map(), win: new Map(), conn: new Map() };
  const add = (map, ev, fn) => {
    if (!map.has(ev)) map.set(ev, new Set());
    map.get(ev).add(fn);
  };
  const rem = (map, ev, fn) => map.get(ev)?.delete(fn);
  const connection = {
    type: "wifi",
    effectiveType: "4g",
    rtt: 50,
    downlink: 10,
    addEventListener: (ev, fn) => add(listeners.conn, ev, fn),
    removeEventListener: (ev, fn) => rem(listeners.conn, ev, fn),
  };
  const storage = new Map([["oysterun_token", "test-dash-token"]]);
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    navigator: globalThis.navigator,
    localStorage: globalThis.localStorage,
    RTCPeerConnection: globalThis.RTCPeerConnection,
    addEventListener: globalThis.addEventListener,
    removeEventListener: globalThis.removeEventListener,
  };
  globalThis.document = {
    visibilityState: "visible",
    addEventListener: (ev, fn) => add(listeners.doc, ev, fn),
    removeEventListener: (ev, fn) => rem(listeners.doc, ev, fn),
  };
  globalThis.window = {
    location: {
      origin: "https://h-p776test12345678.tunnel.oysterun.com",
      href: "https://h-p776test12345678.tunnel.oysterun.com/app/",
    },
    addEventListener: (ev, fn) => add(listeners.win, ev, fn),
    removeEventListener: (ev, fn) => rem(listeners.win, ev, fn),
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { onLine: true, connection },
  });
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.addEventListener = (ev, fn) => add(listeners.win, ev, fn);
  globalThis.removeEventListener = (ev, fn) => rem(listeners.win, ev, fn);
  globalThis.RTCPeerConnection = function FakeRTCPeerConnection() {};

  return {
    connection,
    emitConn: () => listeners.conn.get("change")?.forEach((fn) => fn()),
    emitFocus: () => listeners.win.get("focus")?.forEach((fn) => fn()),
    restore() {
      globalThis.document = prev.document;
      globalThis.window = prev.window;
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: prev.navigator });
      globalThis.localStorage = prev.localStorage;
      globalThis.RTCPeerConnection = prev.RTCPeerConnection;
      globalThis.addEventListener = prev.addEventListener;
      globalThis.removeEventListener = prev.removeEventListener;
    },
  };
}

test("P776 Scenario 2a: abandoning dead WebRTC moves in-flight safe GETs to Bootstrap immediately and releases leases; writes never auto-retry", async () => {
  const bootstrap = createFakeBootstrapTransport(async (req) => ({
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: req.path, ok: true }),
  }));
  const logical = new OysterunLogicalHostConnection({
    bootstrapTransport: bootstrap,
    transportRetireTimeoutMs: 500,
  });
  const deadWebRtc = createBlackholeTransport();
  await logical.activateWebRtc({ transport: deadWebRtc, connectionId: "conn-1" });

  // Issue two safe GET reads (/providers and /dev/preferences) + one unsafe POST mutation on dead WebRTC.
  const providersPromise = logical.request({ method: "GET", path: "/providers", headers: {} });
  const prefsPromise = logical.request({ method: "GET", path: "/dev/preferences", headers: {} });
  const writeAbort = new AbortController();
  const postPromise = logical.request({
    method: "POST",
    path: "/sessions",
    headers: {},
    signal: writeAbort.signal,
  });

  await Promise.resolve();
  assert.equal(logical.transportStates.get(deadWebRtc).inFlight, 3);

  // Abandon dead WebRTC -> switch to Bootstrap.
  const retirePromise = logical.activateBootstrap({ reason: "health_probe_unanswered" });

  // Both safe GET reads must move to Bootstrap immediately and resolve.
  const [providersRes, prefsRes] = await Promise.all([providersPromise, prefsPromise]);
  assert.equal(providersRes.status, 200);
  assert.equal(prefsRes.status, 200);
  assert.deepEqual(
    bootstrap.calls.map((c) => `${c.method} ${c.path}`).sort(),
    ["GET /dev/preferences", "GET /providers"]
  );
  // Only the POST mutation remains on deadWebRtc (writes NEVER move or auto-retry).
  assert.equal(logical.transportStates.get(deadWebRtc)?.inFlight, 1);
  assert.ok(!bootstrap.calls.some((c) => c.method === "POST"));

  // Abort the POST so retirement completes cleanly without waiting for timeout.
  writeAbort.abort();
  await assert.rejects(postPromise, (err) => err?.name === "AbortError");
  await retirePromise;
});

test("P776 Scenario 2c: OysterunWebRtcLogicalTransport.request honours AbortSignal for general requests and releases lease immediately", async () => {
  const sent = [];
  const makeChannel = (label) => ({
    label,
    open: true,
    isOpen() { return this.open; },
    bufferedAmount() { return 0; },
    setBufferedAmountLowThreshold() {},
    onBufferedAmountLow() {},
    onMessage() {},
    onClose() {},
    onError() {},
    sendBinary(frame) { sent.push(frame); return { buffered: false }; },
    close() { this.open = false; },
  });
  const transport = new OysterunWebRtcLogicalTransport({
    channels: {
      control: makeChannel("control"),
      events: makeChannel("events"),
      bulk: makeChannel("bulk"),
    },
  });
  const bootstrap = createFakeBootstrapTransport(async () => ({ status: 200, headers: {}, body: "{}" }));
  const logical = new OysterunLogicalHostConnection({ bootstrapTransport: bootstrap });
  await logical.activateWebRtc({ transport, connectionId: "conn-abort" });

  const controller = new AbortController();
  const reqPromise = logical.request(
    { method: "GET", path: "/sessions/previews", headers: {}, signal: controller.signal },
    { timeoutMs: 30_000 }
  );
  await Promise.resolve();
  assert.equal(transport.pendingRequests.size, 1);
  assert.equal(logical.transportStates.get(transport).inFlight, 1);

  // Trigger 5s session_data_refresh_timeout abort.
  controller.abort();
  await assert.rejects(reqPromise, (err) => err?.name === "AbortError");
  assert.equal(transport.pendingRequests.size, 0, "pendingRequests must be cleared immediately on abort");
  assert.equal(logical.transportStates.get(transport).inFlight, 0, "logicalConnection lease must be released immediately");
});

test("P776 Scenarios 1 & 3: browser_network_changed/focus do not interrupt in-flight connect; start() enforces 4-attempt budget and respects reconciliation", async () => {
  const env = installBrowserGlobals();
  const diagnostics = [];
  let conn = null;
  try {
    conn = new ManagedHostBrowserConnection({
      origin: "https://h-p776test12345678.tunnel.oysterun.com",
      fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      diagnostic: (ev) => diagnostics.push(ev),
    });

    // Stub connectWebRtc to stay in-flight until we resolve it.
    let resolveConnect;
    let connectCalls = 0;
    conn.connectWebRtc = () => {
      connectCalls += 1;
      conn.connectingPeer = { close() {} };
      return new Promise((resolve) => {
        resolveConnect = () => {
          conn.connectingPeer = null;
          resolve();
        };
      });
    };

    const startP = conn.start({ lifecycleReason: "initial_start" });
    assert.equal(connectCalls, 1);

    // Fire 10 network quality jitter events + 5 focus events while connect is in progress.
    for (let i = 0; i < 10; i += 1) {
      env.connection.rtt = 40 + i * 15;
      env.emitConn();
    }
    for (let i = 0; i < 5; i += 1) {
      env.emitFocus();
    }
    await Promise.resolve();

    assert.equal(connectCalls, 1, "in-flight connect must not be interrupted or restarted");
    assert.equal(
      diagnostics.filter((d) => d.event_type === "managed_webrtc_retry_budget_reset").length,
      0,
      "network quality jitter during in-flight connect must not reset retry budget"
    );
    assert.equal(
      diagnostics.filter((d) => d.error_code === "managed_webrtc_stale_connect_attempt").length,
      0
    );
    resolveConnect();
    await startP;

    // Scenario 3: start() enforces BACKGROUND_PROMOTION_ATTEMPT_LIMIT (4) even if retryQuiesced was not set.
    conn.promotionAttemptCount = 4;
    conn.retryQuiesced = false;
    await conn.start({ lifecycleReason: "poll_trigger" });
    assert.equal(connectCalls, 1, "start() must enforce 4-attempt budget");
    assert.equal(conn.retryQuiesced, true);

    // start() also does not race with an active restartPromise.
    conn.promotionAttemptCount = 0;
    conn.retryQuiesced = false;
    conn.restartPromise = Promise.resolve();
    await conn.start({ lifecycleReason: "race_check" });
    assert.equal(connectCalls, 1, "start() must not race with restartPromise");
    conn.restartPromise = null;

    await conn.close();
  } finally {
    env.restore();
  }
});

test("P776 Scenarios 2b & 4: idle page_focused probes stale WebRTC, shows Reconnecting on failure, and recovers to Connected", async () => {
  const env = installBrowserGlobals();
  const diagnostics = [];
  let conn = null;
  try {
    conn = new ManagedHostBrowserConnection({
      origin: "https://h-p776test12345678.tunnel.oysterun.com",
      fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      diagnostic: (ev) => diagnostics.push(ev),
      managedHealthProbeTimeoutMs: 40,
    });
    conn.idleWebRtcProbeThresholdMs = 10;

    // Put connection into a seemingly-open WebRTC state whose DataChannel is silently dead.
    const deadTransport = createBlackholeTransport();
    const fakePeer = { connectionState: "connected", iceConnectionState: "connected", close() { this.connectionState = "closed"; } };
    conn.peer = fakePeer;
    conn.webRtcTransport = deadTransport;
    conn.activeConnection = { connectionId: "conn-idle", connectionAttemptId: "att-1", connectedAt: Date.now() - 60_000 };
    conn.lastWebRtcActivityAt = Date.now() - 60_000;
    await conn.logicalConnection.activateWebRtc({ transport: deadTransport, connectionId: "conn-idle" });

    // Trigger page_focused after long idle -> MUST probe (not preserve!) and enter recovering state.
    const recoveryPromise = conn.handleLifecycleRecovery("page_focused");
    await recoveryPromise;

    assert.equal(
      diagnostics.filter((d) => d.event_type === "managed_webrtc_reconciliation_preserved").length,
      0,
      "idle page_focused must probe instead of blindly preserving a dead peer"
    );
    const st = conn.status();
    assert.equal(st.connection_state, "recovering");
    assert.equal(hostPageConnectionStatus(st).connection_state, "recovering");
    assert.equal(normalizeHostConnectionStatus(st).connected, false);

    // Once a request succeeds on Bootstrap, status returns to Connected.
    const resp = await conn.fetch("https://h-p776test12345678.tunnel.oysterun.com/providers");
    assert.equal(resp.status, 200);
    assert.equal(conn.status().connection_state, "connected");
    assert.equal(normalizeHostConnectionStatus(conn.status()).connected, true);
  } finally {
    if (conn) await conn.close();
    env.restore();
  }
});

test("P776 Scenario 5: HostPreferencesSurface retries initial /dev/preferences and /providers on resync", () => {
  const src = readFileSync(
    join(repoRoot, "dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"),
    "utf8"
  );
  // Must retry full load() when initial /dev/preferences failed (!baselineRef.current).
  assert.match(src, /if \(!baselineRef\.current\)\s*\{\s*if \(!loadingRef\.current\) void load\(\);\s*return;\s*\}/);
  // Must also retry loadProviders() if /dev/preferences succeeded earlier but /providers had not loaded.
  assert.match(src, /if \(!catalogRef\.current\.loaded && !catalogRef\.current\.loading\)\s*\{\s*void loadProviders\(\);\s*\}/);
});
