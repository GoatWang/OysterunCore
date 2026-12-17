// P365: provider startup stage timings, restore attempt fields and the
// restore-log line format.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "oysterun-p365-timings-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
test.after(() => rmSync(root, { recursive: true, force: true }));

const { CodexAppServerSession } = await import("./adapters/codex-app-server-adapter.mjs");
const { GrokAcpAdapter } = await import("./adapters/grok-acp-adapter.mjs");
const {
  buildProviderStartupLifecycleEvent,
  buildProviderStartupRequestEvent,
} = await import("./provider-startup-preflight.mjs");
const {
  appendRestorePassSummary,
  appendRestoreSessionLine,
  formatRestoreSessionLine,
  writeRestorePassHeader,
} = await import("./restore-log.mjs");

const waitFor = async (read, timeoutMs = 3_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("waitFor timed out");
};

function codexSession({ resumeSessionId = null } = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  const writes = [];
  proc.stdin = {
    writable: true,
    write(line) {
      writes.push(JSON.parse(line));
      return true;
    },
    end() { this.writable = false; },
  };
  // P773: a failed startup now ends the app-server.
  proc.kill = () => queueMicrotask(() => proc.emit("exit", null, "SIGTERM"));
  const session = new CodexAppServerSession("p365-codex", proc, {
    cwd: root,
    agentId: "p365-agent",
    resumeSessionId,
  });
  const events = [];
  const errors = [];
  session.on("event", (event) => events.push(event));
  session.on("error", (error) => errors.push(error));
  return { session, writes, events, errors };
}

test("Codex ready carries initialize and thread/resume timings", async () => {
  const { session, writes, events } = codexSession({ resumeSessionId: "thread-1" });
  await waitFor(() => writes.find((entry) => entry.method === "initialize"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  session.handleMessage({ id: "1", result: {} });
  const resume = await waitFor(() => writes.find((entry) => entry.method === "thread/resume"));
  session.handleMessage({ id: resume.id, result: { thread: { id: "thread-1", turns: [] } } });
  const ready = await waitFor(() => events.find((event) => event.type === "session.ready"));
  const timings = ready.runtime.readiness_stage_timings;
  assert.deepEqual(Object.keys(timings), ["initialize", "thread/resume"]);
  assert.equal(timings.initialize.success, true);
  assert.ok(timings.initialize.duration_ms >= 15, JSON.stringify(timings));
  assert.equal(timings["thread/resume"].success, true);
  assert.ok(ready.runtime.readiness_total_ms >= timings.initialize.duration_ms);
  // A later ready (thread/start for a first message) is not a startup.
  session.emitReady();
  const later = events.filter((event) => event.type === "session.ready").at(-1);
  assert.equal(later.runtime, undefined);
});

test("Codex startup failure keeps the finished stages", async () => {
  const { session, writes, errors } = codexSession({ resumeSessionId: "thread-2" });
  await waitFor(() => writes.find((entry) => entry.method === "initialize"));
  session.handleMessage({ id: "1", result: {} });
  const resume = await waitFor(() => writes.find((entry) => entry.method === "thread/resume"));
  session.handleMessage({ id: resume.id, error: { code: -32000, message: "no such thread" } });
  const error = await waitFor(() => errors[0]);
  assert.equal(error.readiness_stage, "thread/resume");
  assert.equal(error.readiness_stage_timings.initialize.success, true);
  assert.equal(error.readiness_stage_timings["thread/resume"].success, false);
  assert.ok(Number.isFinite(error.readiness_total_ms));
});

const grokFixture = join(here, "fixtures", "p204-grok-acp-1.0.25-fixture.mjs");
function grokSession(scenario) {
  const adapter = new GrokAcpAdapter({
    command: "/fixture/official-grok",
    leaderSocket: join(tmpdir(), `p365-grok-${process.pid}-${scenario}.sock`),
    versionProbe: () => ({ status: "supported", supported: true, update_required: false, version: "1.0.25", minimum_version: "1.0.25", notice: null }),
    spawnFn: (command, args, options) => spawn(process.execPath, [grokFixture, scenario], options),
    readinessTimeoutMs: 3_000,
    promptTimeoutMs: 3_000,
  });
  const session = adapter.startSession({
    sessionId: `p365-grok-${scenario}`,
    agentId: "p365-agent",
    cwd: root,
    approvalPolicy: "always-approve",
    model: "grok-fixture",
    reasoningEffort: "high",
  });
  const events = [];
  session.on("event", (event) => events.push(event));
  session.on("error", () => {});
  return { session, events };
}

test("xAI ready carries initialize, authenticate and session/new timings", async () => {
  const { session, events } = grokSession("normal");
  try {
    const ready = await waitFor(() => events.find((event) => event.type === "session.ready"));
    assert.deepEqual(Object.keys(ready.runtime.readiness_stage_timings), [
      "initialize",
      "authenticate",
      "session/new",
      "session/set_config_option",
    ]);
    assert.ok(Number.isFinite(ready.runtime.readiness_total_ms));
  } finally {
    session.stop?.();
  }
});

test("xAI startup failure keeps the finished stages", async () => {
  const { session, events } = grokSession("auth_error");
  try {
    const failure = await waitFor(() => events.find((event) => event.type === "runtime.error"));
    const timings = failure.context.readiness_stage_timings;
    assert.equal(timings.initialize.success, true);
    assert.equal(timings.authenticate.success, false);
    assert.ok(Number.isFinite(failure.context.readiness_total_ms));
  } finally {
    session.stop?.();
  }
});

test("[provider-startup] lines add process_spawn and the restore ids for every provider", () => {
  const restore = { restore_id: "restore-1", trigger: "host_boot" };
  const start = buildProviderStartupRequestEvent({
    attemptId: "attempt-1",
    provider: "codex",
    agentId: "agent",
    cwd: root,
    sessionId: "session-1",
    phase: "restore",
    restore,
  });
  assert.equal(start.event, "session_start_request");
  assert.equal(start.attempt_id, "attempt-1");
  assert.equal(start.phase, "restore");
  assert.equal(start.restore_id, "restore-1");
  assert.equal(start.restore_trigger, "host_boot");

  for (const [provider, event] of [
    ["claude", { type: "session.ready", runtime: { readiness_stage_timings: { initialize: { success: true, duration_ms: 3 } }, readiness_total_ms: 9 } }],
    ["codex", { type: "session.ready", runtime: { readiness_stage_timings: { initialize: { success: true, duration_ms: 4 } }, readiness_total_ms: 8 } }],
    ["future-provider", { type: "session.ready" }],
  ]) {
    const session = {
      id: `session-${provider}`,
      provider,
      providerStartupAttemptId: "attempt-1",
      providerStartupRestore: restore,
      providerStartupSpawn: { success: true, duration_ms: 2 },
    };
    const line = buildProviderStartupLifecycleEvent({ session, event });
    assert.equal(line.event, "session_ready");
    assert.equal(line.attempt_id, "attempt-1");
    assert.equal(line.restore_id, "restore-1");
    assert.deepEqual(line.readiness_stage_timings.process_spawn, { success: true, duration_ms: 2 });
    if (event.runtime) {
      assert.ok(line.readiness_stage_timings.initialize, provider);
    }
  }
  const failure = buildProviderStartupLifecycleEvent({
    session: { id: "s", provider: "codex", providerStartupSpawn: { success: true, duration_ms: 1 } },
    event: {
      type: "runtime.error",
      error: "boom",
      context: { readiness_stage_timings: { initialize: { success: false, duration_ms: 5 } }, readiness_total_ms: 6 },
    },
  });
  assert.equal(failure.event, "runtime_error_before_ready");
  assert.equal(failure.readiness_stage_timings.initialize.success, false);
  assert.equal(failure.readiness_total_ms, 6);
  assert.equal("restore_id" in failure, false);
});

test("restore log: header, Session line and summary", () => {
  const path = join(root, "host-restart-restore-test.log");
  writeRestorePassHeader(path, {
    restoreId: "restore-1",
    trigger: "host_boot",
    stack: "p365",
    startedAt: "2026-10-22T10:00:00.000Z",
    hostUptimeSeconds: 12.4,
    osUptimeSecondsValue: 61.6,
  });
  appendRestoreSessionLine(path, {
    sessionId: "session-1",
    sessionName: "P365 one",
    provider: "codex",
    outcome: "ready",
    queuedAt: "2026-10-22T10:00:00.000Z",
    startedAt: "2026-10-22T10:00:30.000Z",
    settledAt: "2026-10-22T10:01:15.500Z",
    diagnostic: {
      attempt_id: "attempt-1",
      readiness_stage_timings: { process_spawn: { success: true, duration_ms: 3 } },
      readiness_total_ms: 45_000,
    },
  });
  appendRestoreSessionLine(path, {
    sessionId: "session-2",
    provider: "codex",
    outcome: "failed",
    reason: "restore_timeout",
    queuedAt: "2026-10-22T10:00:00.000Z",
    startedAt: "2026-10-22T10:00:00.000Z",
    settledAt: "2026-10-22T10:10:00.000Z",
    stoppedByHostAt: "2026-10-22T10:10:00.100Z",
  });
  appendRestorePassSummary(path, {
    restoreId: "restore-1",
    status: "completed_with_failures",
    completedAt: "2026-10-22T10:10:00.200Z",
    counts: { desired: 2, restored: 1, skipped: 0, failed: 1 },
  });
  const lines = readFileSync(path, "utf-8").trim().split("\n");
  assert.deepEqual(lines.slice(0, 6), [
    "[host-restart-restore] started restore-1",
    "trigger=host_boot",
    "stack=p365",
    "started_at=2026-10-22T10:00:00.000Z",
    "os_uptime_s=62",
    "host_uptime_s=12",
  ]);
  const sessionLines = lines.filter((line) => line.startsWith("[host-restart-restore] session "));
  const first = JSON.parse(sessionLines[0].slice("[host-restart-restore] session ".length));
  assert.equal(first.attempt_id, "attempt-1");
  assert.equal(first.queue_wait_ms, 30_000);
  assert.equal(first.restore_ms, 45_500);
  assert.equal(first.readiness_total_ms, 45_000);
  const second = JSON.parse(sessionLines[1].slice("[host-restart-restore] session ".length));
  assert.equal(second.reason, "restore_timeout");
  assert.equal(second.stopped_by_host_at, "2026-10-22T10:10:00.100Z");
  assert.equal(second.attempt_id, null);
  assert.ok(lines.includes("[host-restart-restore] completed restore-1"));
  assert.ok(lines.includes('counts={"desired":2,"restored":1,"skipped":0,"failed":1}'));
  assert.match(formatRestoreSessionLine({ sessionId: "x", outcome: "skipped", settledAt: "t" }), /^\[host-restart-restore\] session \{/);
});
