// P616: P482 records survive the hourly log cleanup for 7 days within their own size
// cap; WebRTC usage report failures become one summary per hour outside the P482
// daily budgets, so other records (a failed Session switch) are still written; a
// page being frozen keeps its record and sends it after the resume.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "p616-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
test.after(() => rmSync(root, { recursive: true, force: true }));

const DAY = 24 * 3600_000;
const { rotateHostRuntimeDiagnostics, appendHostRuntimeDiagnostic, getHostRuntimeDiagnosticsPath } = await import(
  "./host-runtime-diagnostics.mjs"
);
const { retainHostLogs, HOST_LOG_MAX_AGE_MS, HOST_DIAGNOSTICS_MAX_BYTES } = await import("./log-retention.mjs");
const { createUsageReportFailureSummary } = await import("./usage-report-failure-summary.mjs");
const { createRateLimitedRuntimeDiagnostic } = await import("./refusal-observability.mjs");

const setTime = (path, ms) => utimesSync(path, new Date(ms), new Date(ms));

test("item 1: the diagnostics file moves to a day file on the first write of a later day", () => {
  const folder = join(root, "rotate");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "host-runtime-diagnostics.jsonl");
  const now = new Date("2026-11-22T00:00:05Z");
  writeFileSync(path, '{"day":"21"}\n');
  setTime(path, Date.parse("2026-11-21T23:59:00Z"));
  assert.equal(rotateHostRuntimeDiagnostics(path, now), `${path}.2026-11-21`);
  assert.equal(existsSync(path), false);
  writeFileSync(path, '{"day":"22"}\n');
  setTime(path, Date.parse("2026-11-22T00:00:01Z"));
  assert.equal(rotateHostRuntimeDiagnostics(path, now), null, "same day: no rotation");
  // A day file that already exists is never overwritten.
  setTime(path, Date.parse("2026-11-21T23:59:30Z"));
  assert.equal(rotateHostRuntimeDiagnostics(path, now), `${path}.2026-11-21-2`);
  assert.equal(readFileSync(`${path}.2026-11-21`, "utf8"), '{"day":"21"}\n');
  assert.equal(rotateHostRuntimeDiagnostics(join(folder, "missing.jsonl"), now), null);
});

test("item 1: the Host's own writer rotates before appending", () => {
  const path = getHostRuntimeDiagnosticsPath();
  appendHostRuntimeDiagnostic({ kind: "p616_before" });
  setTime(path, Date.now() - 2 * DAY);
  appendHostRuntimeDiagnostic({ kind: "p616_after" });
  const day = new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10);
  assert.match(readFileSync(`${path}.${day}`, "utf8"), /p616_before/);
  assert.match(readFileSync(path, "utf8"), /p616_after/);
  assert.doesNotMatch(readFileSync(path, "utf8"), /p616_before/);
});

function logTree(name) {
  const logs = join(root, name, "logs");
  mkdirSync(join(logs, "diagnostics"), { recursive: true });
  return logs;
}
const retain = (logs, options) =>
  retainHostLogs(logs, { activePaths: [], evidencePaths: [], pendingOperationPaths: [], remove: true, ...options });

test("item 1: a simulated week of hourly cleanups keeps 7 days of P482 records while the Host log fills the budget", () => {
  const logs = logTree("week");
  const now = Date.parse("2026-11-22T12:00:00Z");
  const hostLog = join(logs, "oysterun-host.log");
  writeFileSync(hostLog, "x".repeat(400));
  const diag = (suffix, ageMs) => {
    const path = join(logs, `diagnostics/host-runtime-diagnostics.jsonl${suffix}`);
    writeFileSync(path, "d".repeat(50));
    setTime(path, now - ageMs);
    return path;
  };
  const current = diag("", 60_000);
  const days = [1, 2, 3, 4, 5, 6].map((age) => diag(`.2026-11-${22 - age}`, age * DAY - 3600_000));
  const expired = diag(".2026-11-13", 9 * DAY);
  const trace = join(logs, "diagnostics/claude-acp-jsonrpc-trace.jsonl");
  writeFileSync(trace, "t".repeat(300));
  setTime(trace, now - 2 * 3600_000);
  // The always-open Host log is protected and alone exceeds the shared budget of 200 bytes.
  for (let hour = 0; hour < 24; hour += 1) {
    retain(logs, { now: now + hour * 3600_000 - 24 * 3600_000 + 3600_000, maxBytes: 200, activePaths: [hostLog] });
  }
  assert.ok(existsSync(current));
  for (const path of days) assert.ok(existsSync(path), path);
  assert.ok(!existsSync(expired), "older than 7 days");
  assert.ok(!existsSync(trace), "other logs still yield to the shared budget");
  assert.ok(existsSync(hostLog));
  assert.equal(HOST_LOG_MAX_AGE_MS, 7 * DAY);
});

test("item 1: the diagnostics have their own size cap; the oldest day goes first, today's file last", () => {
  const logs = logTree("cap");
  const now = Date.parse("2026-11-22T12:00:00Z");
  const files = ["", ".2026-11-21", ".2026-11-20", ".2026-11-19"].map((suffix, index) => {
    const path = join(logs, `diagnostics/host-runtime-diagnostics.jsonl${suffix}`);
    writeFileSync(path, "d".repeat(100));
    setTime(path, now - index * DAY - 60_000);
    return path;
  });
  const render = join(logs, "diagnostics/ui-responsiveness-2026-11-18.jsonl");
  writeFileSync(render, "r".repeat(100));
  setTime(render, now - 4 * DAY);
  const result = retain(logs, { now, maxDiagnosticBytes: 250 });
  assert.deepEqual(
    [render, ...files].map((path) => existsSync(path)),
    [false, true, true, false, false],
    JSON.stringify(result)
  );
  assert.equal(result.retainedDiagnosticBytes, 200);
  assert.equal(HOST_DIAGNOSTICS_MAX_BYTES, 64 * 1024 * 1024);
});

test("item 2: an hour of usage report failures becomes one summary per kind, outside the P482 budget", () => {
  let current = Date.parse("2026-11-22T10:00:00Z");
  const appended = [];
  const logged = [];
  const summary = createUsageReportFailureSummary({
    now: () => current,
    append: (payload) => appended.push(payload),
    log: (line) => logged.push(line),
  });
  for (let minute = 0; minute < 60; minute += 1) {
    current = Date.parse("2026-11-22T10:00:00Z") + minute * 60_000;
    summary.record({
      event_type: "managed_webrtc_usage_report_failed",
      error_code: "transport_usage_circuit_reservation_failed",
      retry_classification: "durability_refused",
      retry_reason: "circuit_store_unavailable",
      circuit_state: "refused_before_send",
      circuit_identity_hash: "e084cf17",
      sample_digest: "54a2847e",
      request_id: "req-secret-looking",
      authorization: "Bearer never-log-this",
    });
    summary.record({
      event: "transport_usage_store_full_refused",
      error_code: "transport_usage_store_full_refused",
      terminal_disposition: "pending",
    });
  }
  assert.deepEqual(appended, [], "nothing until the hour ends");
  current = Date.parse("2026-11-22T11:00:30Z");
  summary.tick();
  assert.equal(appended.length, 2);
  assert.equal(logged.length, 2);
  const [reservation, capacity] = appended.map((payload) => payload.context);
  assert.deepEqual(reservation, {
    event_type: "managed_webrtc_usage_report_failed_summary",
    window_started_at: "2026-11-22T10:00:00.000Z",
    window_ended_at: "2026-11-22T11:00:00.000Z",
    failure_count: 60,
    first_failure_at: "2026-11-22T10:00:00.000Z",
    last_failure_at: "2026-11-22T10:59:00.000Z",
    error_code: "transport_usage_circuit_reservation_failed",
    retry_classification: "durability_refused",
    retry_reason: "circuit_store_unavailable",
    circuit_state: "refused_before_send",
  });
  assert.equal(capacity.failure_count, 60);
  const text = JSON.stringify(appended) + logged.join("\n");
  assert.doesNotMatch(text, /never-log-this|req-secret-looking|e084cf17|54a2847e/);
  summary.tick();
  assert.equal(appended.length, 2, "an empty hour writes nothing");
});

test("item 2: with the usage failures summarised, a failed Session switch is still recorded on a busy day", () => {
  const appended = [];
  let current = Date.parse("2026-11-22T00:00:00Z");
  const recordAuthenticated = createRateLimitedRuntimeDiagnostic({
    budget: "authenticated",
    now: () => current,
    append: (payload) => {
      appended.push(payload);
      return { written: true };
    },
  });
  const summary = createUsageReportFailureSummary({ now: () => current, append: (payload) => appended.push(payload), log: () => {} });
  // A day of failures every 30 s, as on 8802 (about 2,880), all go to the summary.
  for (let index = 0; index < 2_880; index += 1) {
    current += 30_000;
    summary.record({ error_code: "transport_usage_circuit_reservation_failed" });
    summary.tick();
  }
  const switchFailed = recordAuthenticated("managed-webrtc:session_switch_failed:client:event", {
    kind: "managed_webrtc_observation",
    context: { event_type: "session_switch_failed" },
  });
  assert.equal(switchFailed.written, true);
  assert.equal(appended.filter((payload) => payload.kind === "managed_webrtc_usage_report_failed_summary").length, 23);
  assert.equal(appended.filter((payload) => payload.kind === "p482_daily_diagnostic_budget_exhausted").length, 0);
});

test("item 2: the Host sends usage failures and circuit-store evidence only to the hourly summary", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /evidence\.store_event\s*\? recordUsageStoreEvent\(evidence\)\s*: usageReportFailureSummary\.record\(evidence\)/);
  assert.match(server, /managedWebRtcSignalingService\?\.startStoredUsageRetries\(\);/);
  assert.match(
    server,
    /if \(record\?\.event_type === "managed_webrtc_usage_report_failed"\) \{\s*usageReportFailureSummary\.record\(record\);\s*return;\s*\}/
  );
  assert.match(server, /setInterval\(\(\) => usageReportFailureSummary\.tick\(\), 60_000\)\.unref\(\)/);
});

test("item 3: a page being frozen keeps its record and sends it after the next record goes out", async () => {
  const listeners = new Map();
  globalThis.document = {
    visibilityState: "visible",
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  const storage = new Map();
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  globalThis.sessionStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  globalThis.window ??= globalThis;
  globalThis.location = new URL("https://host.invalid/app/sessions");
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body).event);
    return new Response("{}", { status: 202 });
  };
  const browser = await import("../dev/client/connectivity/managed-host-browser.mjs");
  browser.getManagedHostBrowserConnection();
  listeners.get("freeze")();
  assert.deepEqual(sent, [], "a frozen page sends nothing");
  const held = [...storage.values()].join("");
  assert.match(held, /browser_page_frozen/);
  listeners.get("resume")();
  for (let attempt = 0; attempt < 50 && sent.length < 3; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(
    sent.map((event) => event.event_type),
    ["browser_page_resumed", "browser_page_frozen", "browser_diagnostic_failures_resent"]
  );
  assert.ok(Number.isFinite(Date.parse(sent[1].started_at)), "the record keeps the time of the freeze");
  assert.equal(sent[2].buffered_count, 1);
});

test("item 2 store: a 502 stays retryable and is sent again from the store; a final refusal becomes terminal", async () => {
  const { ManagedWebRtcSignalingService } = await import("./connectivity/webrtc-signaling-service.mjs");
  const { TransportUsageCircuitStore } = await import("./connectivity/transport-usage-circuit-store.mjs");
  let now = Date.parse("2026-11-22T12:00:00Z");
  const store = new TransportUsageCircuitStore({ now: () => now });
  const answers = [];
  const sent = [];
  const service = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "p616-host",
    deviceToken: "p616-token",
    loopbackOrigin: "http://127.0.0.1:9616",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    transportUsageCircuitStore: store,
    transportUsageReportMaxAttempts: 1,
    retrySleep: async () => {},
    fetchImpl: async (url, init) => {
      sent.push(JSON.parse(init.body));
      const [status, detail] = answers.shift();
      return Response.json(status === 200 ? { status: "recorded" } : { detail }, { status });
    },
  });
  const record = (connectionId) => ({
    selectedPath: "stun_direct",
    peer: { connectionId },
    transportUsageReportPromise: null,
    transportUsagePending: null,
    transportUsagePendingFinal: false,
    transportUsageLastAcked: null,
  });
  const live = record("p616-connection");
  answers.push([502, "bad_gateway"]);
  service.queueStunDirectUsageReport(live, { stats: { bytes_received: 10, bytes_sent: 20 }, final: true });
  await live.transportUsageReportPromise;
  const [stored] = store.entries.values();
  assert.equal(stored.state, "retryable", "a 502 is not a final answer");
  assert.equal(stored.terminal_disposition, "pending_retry");
  assert.equal(await service.retryStoredUsageReports(), 0, "not before its retry time");
  assert.equal(sent.length, 1);
  now += 60_000;
  answers.push([200]);
  assert.equal(await service.retryStoredUsageReports(), 1, "sent again although the connection is gone");
  assert.deepEqual([sent[1].ingress_bytes, sent[1].egress_bytes], [10, 20]);
  assert.equal(store.entries.size, 0);

  const other = record("p616-other");
  answers.push([409, "connectivity_route_not_healthy"]);
  service.queueStunDirectUsageReport(other, { stats: { bytes_received: 5, bytes_sent: 5 }, final: true });
  await other.transportUsageReportPromise;
  assert.equal([...store.entries.values()][0].state, "retryable", "route not healthy is not final either");
  now += 60_000;
  answers.push([409, "connectivity_transport_usage_counter_regressed"]);
  await service.retryStoredUsageReports();
  const [final] = store.entries.values();
  assert.equal(final.state, "terminal");
  assert.equal(final.error_code, "connectivity_transport_usage_counter_regressed");
  now += 24 * 3600_000;
  assert.equal(await service.retryStoredUsageReports(), 0);
  assert.equal(sent.length, 4, "a permanent refusal is never sent again");
});
