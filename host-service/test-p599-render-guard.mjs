// P599: the scheduler guard (F0) runs a task whose message was lost; the render check,
// Session upload readiness and rebuild signal records reach durable Host diagnostics
// outside the P482 daily budgets, and log retention removes them only by age.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "p599-render-guard-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");

const documentListeners = new Map();
globalThis.document = {
  visibilityState: "visible",
  addEventListener: (name, listener) => documentListeners.set(name, listener),
  removeEventListener: () => {},
};
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
const storage = new Map([["oysterun_token", "p599-token"]]);
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {} };
globalThis.RTCPeerConnection = function RTCPeerConnection() {};
globalThis.window ??= globalThis;
globalThis.location = new URL("https://host.invalid/app/sessions");

const { ManagedHostBrowserConnection, REPORTED_DIAGNOSTIC_EVENTS, sanitizeBrowserTransportDiagnostic } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);
const { ManagedWebRtcSignalingService, normalizeBrowserTransportDiagnostic, BROWSER_RESPONSIVENESS_DIAGNOSTIC_EVENT_TYPES } =
  await import("./connectivity/webrtc-signaling-service.mjs");
const { createDurableDailyDiagnostic, durableDiagnosticFileName, RESPONSIVENESS_DIAGNOSTICS_NAME } = await import(
  "./durable-diagnostics.mjs"
);
const { retainHostLogs, HOST_LOG_MAX_AGE_MS } = await import("./log-retention.mjs");
const { getHostRuntimeDiagnosticsPath } = await import("./host-runtime-diagnostics.mjs");

test.after(() => rmSync(root, { recursive: true, force: true }));

// The guard is the inline script in the page, before React loads.
function loadSchedulerGuard({ dropFirstMessage }) {
  const html = readFileSync(join(here, "../dev/client/web-chat/index.html"), "utf8");
  const source = /<script id="oysterun-scheduler-guard">([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(source, "the guard script is in index.html");
  const channels = [];
  let dropped = 0;
  class LossyMessageChannel extends MessageChannel {
    constructor() {
      super();
      channels.push(this);
      const post = this.port2.postMessage.bind(this.port2);
      this.port2.postMessage = (value) => {
        if (dropFirstMessage && dropped === 0) {
          dropped += 1;
          return;
        }
        post(value);
      };
    }
  }
  const window = { setTimeout, clearTimeout };
  vm.runInNewContext(source, { window, MessageChannel: LossyMessageChannel });
  return {
    window,
    close: () => channels.forEach((channel) => {
      channel.port1.close();
      channel.port2.close();
    }),
  };
}

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("F0: a task runs once on its message, with no timer rescue", async () => {
  const { window, close } = loadSchedulerGuard({ dropFirstMessage: false });
  try {
    const runs = [];
    window.setImmediate((value) => runs.push(value), "a");
    await settle(120);
    assert.deepEqual(runs, ["a"]);
    assert.equal(window.__oysterunSchedulerGuard.backstops, 0);
  } finally {
    close();
  }
});

test("F0: a task whose message is lost still runs, once, on the timer", async () => {
  const { window, close } = loadSchedulerGuard({ dropFirstMessage: true });
  try {
    const runs = [];
    window.setImmediate(() => runs.push("lost"));
    window.setImmediate(() => runs.push("next"));
    await settle(120);
    assert.deepEqual(runs.sort(), ["lost", "next"]);
    assert.equal(window.__oysterunSchedulerGuard.backstops, 1);
  } finally {
    close();
  }
});

test("F0: clearImmediate cancels both the message and the timer", async () => {
  const { window, close } = loadSchedulerGuard({ dropFirstMessage: true });
  try {
    const runs = [];
    window.clearImmediate(window.setImmediate(() => runs.push("cancelled")));
    await settle(120);
    assert.deepEqual(runs, []);
    assert.equal(window.__oysterunSchedulerGuard.backstops, 0);
  } finally {
    close();
  }
});

test("the page reports the render, upload and rebuild records with their bounded fields", () => {
  for (const eventType of ["ui_render_stalled", "ui_render_check", "composer_upload_ready", "managed_webrtc_rebuild_signal"]) {
    assert.ok(REPORTED_DIAGNOSTIC_EVENTS.has(eventType), eventType);
    assert.ok(BROWSER_RESPONSIVENESS_DIAGNOSTIC_EVENT_TYPES.has(eventType), eventType);
  }
  const event = {
    event_type: "ui_render_stalled",
    reason: "page_foregrounded",
    result: "stalled",
    stage: "f0_on",
    f0_backstop_count: 1,
    duration_ms: 2000,
    selected_path: "bootstrap",
    peer_state: "failed",
    ice_state: "disconnected",
    app_state: "active",
    page_visibility_state: "visible",
    signal_reason: "session_data_timeout",
    started_at: "2026-11-22T09:29:13.000Z",
  };
  const sanitized = sanitizeBrowserTransportDiagnostic({ ...event, message: "not kept" });
  assert.deepEqual(sanitized, event);
  assert.deepEqual(normalizeBrowserTransportDiagnostic(sanitized), { ...event, source: "browser" });
  const service = new ManagedWebRtcSignalingService({ cloudDiagnosticReportingEnabled: true });
  const recorded = [];
  service.diagnostic = (record) => recorded.push(record);
  service.recordBrowserDiagnostic("hash", sanitized);
  assert.equal(service.cloudDiagnosticPayload(recorded[0]), null, "Host diagnostics only, never Cloud");
});

function connectionWithPeer({ answers }) {
  const diagnostics = [];
  const connection = new ManagedHostBrowserConnection({
    origin: "https://host.invalid",
    fetchImpl: async () => Response.json({ status: "ok" }),
    diagnostic: (event) => diagnostics.push(event),
  });
  const restarts = [];
  connection.restartWebRtc = async (reason) => {
    restarts.push(reason);
    return true;
  };
  connection.nativeJson = async () => ({});
  connection.logicalConnection.status = () => ({ active_path_kind: "webrtc", transition_state: "stable" });
  connection.logicalConnection.activateBootstrap = async () => {};
  connection.peer = { connectionState: "connected", iceConnectionState: "connected", close() {} };
  connection.webRtcTransport = {
    closed: false,
    failedError: null,
    request: async () => {
      if (!answers) throw new Error("no answer");
      return {};
    },
  };
  connection.activeConnection = { connectionId: "p599-connection", connectionAttemptId: "a", connectedAt: Date.now() };
  const signals = () => diagnostics.filter((event) => event.event_type === "managed_webrtc_rebuild_signal");
  return { connection, signals, restarts };
}

test("rebuild timing: a kept peer is noted on each check and timed when it is finally closed", async () => {
  const { connection, signals } = connectionWithPeer({ answers: true });
  await connection.confirmSelectedWebRtcPath("session_data_timeout");
  await connection.confirmSelectedWebRtcPath("session_data_timeout");
  assert.deepEqual(
    signals().map((event) => [event.result, event.signal_reason, event.request_count]),
    [["preserved", "session_data_timeout", 1], ["preserved", "session_data_timeout", 2]]
  );
  await settle(15);
  await connection.closePeer("connection_failed", { initiator: "network" });
  const rebuilt = signals().at(-1);
  assert.equal(rebuilt.result, "rebuilt");
  assert.equal(rebuilt.reason, "connection_failed");
  assert.equal(rebuilt.signal_reason, "session_data_timeout");
  assert.equal(rebuilt.request_count, 2);
  assert.ok(rebuilt.duration_ms >= 10, "time from the first signal to the real rebuild");
  assert.ok(Number.isFinite(Date.parse(rebuilt.started_at)));
  assert.equal(connection.rebuildSignal, null);
});

test("rebuild timing: routine checks and closes without a signal record nothing", async () => {
  const { connection, signals } = connectionWithPeer({ answers: true });
  await connection.confirmSelectedWebRtcPath("page_foregrounded");
  await connection.closePeer("page_backgrounded");
  assert.deepEqual(signals(), []);
});

test("rebuild timing: an unanswered signal still restarts as before, and its close is timed", async () => {
  const { connection, signals, restarts } = connectionWithPeer({ answers: false });
  await connection.confirmSelectedWebRtcPath("session_data_timeout");
  assert.deepEqual(restarts, ["session_data_timeout"], "behavior unchanged: one restart request");
  assert.deepEqual(signals(), []);
  await connection.closePeer("session_data_timeout", { initiator: "network" });
  assert.deepEqual(signals().map((event) => [event.result, event.reason]), [["rebuilt", "session_data_timeout"]]);
});

test("durable diagnostics: one file per UTC day, its own daily limit and one limit record", () => {
  const folder = join(root, "durable-unit");
  let current = Date.parse("2026-11-22T23:59:00Z");
  const record = createDurableDailyDiagnostic({
    name: RESPONSIVENESS_DIAGNOSTICS_NAME,
    directory: () => folder,
    now: () => current,
    dailyRecordLimit: 2,
  });
  for (let index = 0; index < 4; index += 1) record({ kind: "managed_webrtc_observation", context: { index } });
  current = Date.parse("2026-11-23T00:01:00Z");
  record({ kind: "managed_webrtc_observation", context: { index: "next-day" } });
  const read = (day) =>
    readFileSync(join(folder, durableDiagnosticFileName(RESPONSIVENESS_DIAGNOSTICS_NAME, day)), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const first = read("2026-11-22");
  assert.deepEqual(first.map((line) => line.kind), [
    "managed_webrtc_observation",
    "managed_webrtc_observation",
    "durable_diagnostic_daily_limit_reached",
  ]);
  assert.ok(first.every((line) => line.raw_secret_material_exposed === false));
  assert.deepEqual(read("2026-11-23").map((line) => line.context.index), ["next-day"]);
  assert.throws(() => createDurableDailyDiagnostic({ name: "../escape" }), /file-name stem/);
});

test("retention keeps the day files through the size budget and removes them only after 7 days", () => {
  const logs = join(root, "retention", "logs");
  mkdirSync(join(logs, "diagnostics"), { recursive: true });
  const now = Date.now();
  const write = (relative, bytes, ageMs) => {
    const path = join(logs, relative);
    writeFileSync(path, "x".repeat(bytes));
    const time = new Date(now - ageMs);
    utimesSync(path, time, time);
    return path;
  };
  write("oysterun-host-production.log", 100, 60_000);
  write("oysterun-host-production.log.1", 100, 120_000);
  const recent = write("diagnostics/ui-responsiveness-2026-11-21.jsonl", 500, 6 * 24 * 3600_000);
  const old = write("diagnostics/ui-responsiveness-2026-11-10.jsonl", 500, HOST_LOG_MAX_AGE_MS + 3600_000);
  const result = retainHostLogs(logs, {
    activePaths: [],
    evidencePaths: [],
    pendingOperationPaths: [],
    now,
    maxBytes: 150,
    remove: true,
  });
  assert.ok(existsSync(recent), "within 7 days and outside the size budget");
  assert.ok(!existsSync(old), "removed by age");
  assert.ok(
    !result.candidates.some((file) => file.path === "diagnostics/ui-responsiveness-2026-11-21.jsonl"),
    JSON.stringify(result)
  );
  assert.ok(!existsSync(join(logs, "oysterun-host-production.log.1")), "the shared budget still applies to other logs");
});

test("Host: a signed-in render record is written to the durable day file after the P482 budget is used up", async () => {
  const { writeCloudIdentity, writeConfig } = await import("./config.mjs");
  const { hashDashboardPassword } = await import("./dashboard-password.mjs");
  const port = await new Promise((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port: free } = server.address();
      server.close(() => resolve(free));
    });
  });
  const password = "p599-isolated-test";
  writeConfig({
    port,
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(password),
    managed_tunnel_enabled: true,
    default_browse_path: root,
  });
  writeCloudIdentity({
    device_id: "p599-host",
    host_id: "p599-host",
    device_token: "p599-isolated-token",
    host_credential: "p599-isolated-token",
    backend_url: "http://127.0.0.1:1",
    cloud_registration_state: "registered",
  });
  const env = { ...process.env, OYSTERUN_PORT: String(port), OYSTERUN_BOUNDARY_TEST: "1", OYSTERUN_REPO_ROOT: join(here, "..") };
  const child = spawn(process.execPath, ["server.mjs"], { cwd: here, env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", (chunk) => { logs += chunk; });
  child.stderr.on("data", (chunk) => { logs += chunk; });
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 150 && !ready; attempt += 1) {
      try { ready = (await fetch(`${base}/health`)).ok; } catch {}
      if (!ready) await settle(100);
    }
    assert.ok(ready, logs);
    const login = await (await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password }),
    })).json();
    assert.ok(login.token, "dashboard login");
    const report = (event, clientInstanceId = "p599-client") =>
      fetch(`${base}/connectivity/webrtc/diagnostic`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${login.token}`, origin: base },
        body: JSON.stringify({ client_instance_id: clientInstanceId, event }),
      });
    // Distinct clients give distinct P482 rate-limit keys; 1500 of them use up the signed-in daily budget.
    for (let batch = 0; batch < 16; batch += 1) {
      const responses = await Promise.all(
        Array.from({ length: 100 }, (_, index) =>
          report({ event_type: "managed_webrtc_peer_failed", reason: "connection_failed" }, `p599-noise-${batch}-${index}`)
        )
      );
      assert.ok(responses.every((response) => response.status === 202));
    }
    const diagnosticsPath = getHostRuntimeDiagnosticsPath();
    assert.match(readFileSync(diagnosticsPath, "utf8"), /p482_daily_diagnostic_budget_exhausted/);
    for (const event of [
      { event_type: "ui_render_stalled", reason: "page_foregrounded", result: "stalled", stage: "f0_on", duration_ms: 2000, f0_backstop_count: 0 },
      { event_type: "ui_render_check", reason: "page_foregrounded", result: "recovered_after_stall", duration_ms: 4100, f0_backstop_count: 1 },
      { event_type: "composer_upload_ready", reason: "media_config_unavailable", result: "ready", duration_ms: 870 },
      { event_type: "ui_render_check", reason: "page_focused", result: "rendered", duration_ms: 40, f0_backstop_count: 0 },
    ]) {
      assert.equal((await report(event)).status, 202);
    }
    const day = new Date().toISOString().slice(0, 10);
    const durablePath = join(dirname(diagnosticsPath), durableDiagnosticFileName(RESPONSIVENESS_DIAGNOSTICS_NAME, day));
    let lines = [];
    for (let attempt = 0; attempt < 50 && lines.length < 4; attempt += 1) {
      lines = existsSync(durablePath) ? readFileSync(durablePath, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
      if (lines.length < 4) await settle(20);
    }
    assert.deepEqual(
      lines.map((line) => [line.context.event_type, line.context.result, line.context.duration_ms]),
      [
        ["ui_render_stalled", "stalled", 2000],
        ["ui_render_check", "recovered_after_stall", 4100],
        ["composer_upload_ready", "ready", 870],
        ["ui_render_check", "rendered", 40],
      ],
      "every record kept, none rate-limited or squeezed out by the P482 budget"
    );
    assert.equal(lines[1].context.f0_backstop_count, 1);
    assert.ok(lines.every((line) => line.context.client_reference_hash && line.context.source === "browser"));
    assert.ok(!readFileSync(diagnosticsPath, "utf8").includes("ui_render"), "not written to the budgeted file");
    assert.match(logs, /\[managed-webrtc\] \{"event_type":"ui_render_stalled"/);
    assert.ok(readdirSync(dirname(durablePath)).includes(durableDiagnosticFileName(RESPONSIVENESS_DIAGNOSTICS_NAME, day)));
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
  }
});
