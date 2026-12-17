import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

// P339: Claude replays the whole saved conversation during session/load. A load that keeps making
// progress must not fail on a fixed total time; it fails only after its idle deadline without progress, and the
// whole readiness is bounded by 10 minutes. Restart restore, update restore and manual resume all
// start the Session through SessionManager.start -> ClaudeCodeAdapter, so they share this rule.
// Replayed history is not new use: it is not counted in the daily telemetry (finding B).
const root = mkdtempSync(join(tmpdir(), "p339-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "config");
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
const workspace = join(root, "workspace");
mkdirSync(workspace, { recursive: true });
test.after(() => rmSync(root, { recursive: true, force: true }));

const { ClaudeCodeAdapter } = await import("./adapters/claude-code-adapter.mjs");
const { SessionManager } = await import("./session-manager.mjs");
const { writeConfig } = await import("./config.mjs");
const { flushHostTelemetrySync, getHostTelemetryStorePath, recordRuntimeEventTelemetry } = await import("./host-telemetry.mjs");

const IDLE_LIMIT_MS = 450;
const MODEL_OPTION = [{ id: "model", values: [{ id: "sonnet", label: "Sonnet" }] }];
const MARGIN_MS = 2_000;

// Fake claude-agent-acp. session/load replays `replayCount` session/update messages, one every
// `replayIntervalMs`, then answers unless `answerLoad` is false. With `replayTools` the replay is
// tool calls and their completed results. session/new sends a message every `newNotifyEveryMs`
// before it answers after `newDelayMs`. session/prompt runs one tool call and ends the turn.
function fakeAcp({
  replayCount = 0,
  replayIntervalMs = 10,
  answerLoad = true,
  postReplayDelayMs = 0,
  initializeDelayMs = 2,
  newDelayMs = 2,
  newNotifyEveryMs = 0,
  modelDelayMs = 2,
  configOptions = [],
  replayTools = false,
} = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr.setEncoding = () => {};
  proc.timers = new Set();
  proc.replayed = 0;
  proc.loadSentAt = null;
  proc.lastReplayAt = null;
  const send = (message) => {
    if (!proc.exited) proc.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const later = (fn, ms) => {
    const timer = setTimeout(() => { proc.timers.delete(timer); fn(); }, ms);
    proc.timers.add(timer);
  };
  const every = (fn, ms) => {
    const timer = setInterval(fn, ms);
    proc.timers.add(timer);
    return () => { clearInterval(timer); proc.timers.delete(timer); };
  };
  const update = (sessionId, n) => ({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `replayed ${n}` } } },
  });
  const toolUpdate = (sessionId, id, done) => ({
    method: "session/update",
    params: { sessionId, update: done
      ? { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed",
          content: [{ type: "content", content: { type: "text", text: "ok" } }] }
      : { sessionUpdate: "tool_call", toolCallId: id, title: "echo", kind: "execute", status: "pending",
          rawInput: { command: "echo ok" } } },
  });
  proc.stdin = {
    writable: true,
    write(chunk) {
      const request = JSON.parse(String(chunk));
      if (!Object.prototype.hasOwnProperty.call(request, "id")) return;
      const answer = (result) => send({ id: request.id, result });
      if (request.method === "initialize") {
        later(() => answer({ capabilities: { loadSession: true } }), initializeDelayMs);
      } else if (request.method === "session/load") {
        const sessionId = request.params.sessionId;
        proc.loadSentAt = performance.now();
        const result = { sessionId, configOptions, commands: [] };
        if (replayCount === 0) {
          if (answerLoad) later(() => answer(result), 2);
          return;
        }
        const stop = every(() => {
          proc.replayed += 1;
          proc.lastReplayAt = performance.now();
          send(replayTools
            ? toolUpdate(sessionId, `toolu_replay_${Math.ceil(proc.replayed / 2)}`, proc.replayed % 2 === 0)
            : update(sessionId, proc.replayed));
          if (proc.replayed >= replayCount) {
            stop();
            if (answerLoad) later(() => answer(result), postReplayDelayMs);
          }
        }, replayIntervalMs);
      } else if (request.method === "session/new") {
        const sessionId = `claude-new-${request.id}`;
        const stop = newNotifyEveryMs > 0 ? every(() => send(update(sessionId, 0)), newNotifyEveryMs) : () => {};
        later(() => { stop(); answer({ sessionId, configOptions, commands: [] }); }, newDelayMs);
      } else if (request.method === "session/prompt") {
        const sessionId = request.params.sessionId;
        later(() => {
          send(toolUpdate(sessionId, "toolu_live_1", false));
          send(toolUpdate(sessionId, "toolu_live_1", true));
          answer({ stopReason: "end_turn" });
        }, 5);
      } else if (request.method === "session/set_config_option") {
        later(() => answer({}), modelDelayMs);
      } else {
        later(() => answer({}), 2);
      }
    },
    end() { this.writable = false; },
  };
  proc.kill = (signal = "SIGTERM") => {
    if (proc.exited) return;
    proc.exited = true;
    for (const timer of proc.timers) { clearTimeout(timer); clearInterval(timer); }
    proc.timers.clear();
    queueMicrotask(() => proc.emit("exit", null, signal));
  };
  return proc;
}

function harness(fakeOptions, adapterOptions = {}) {
  const processes = [];
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p339-fake-claude-agent-acp", runner_source: "p339_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p339_fixture" },
    ...adapterOptions,
    spawnFn: () => {
      const proc = fakeAcp(typeof fakeOptions === "function" ? fakeOptions(processes.length) : fakeOptions);
      processes.push(proc);
      return proc;
    },
  });
  const makeManager = () => new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter,
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
  });
  return { adapter, processes, makeManager };
}

// Manual resume: the Host resumes a stopped Session through SessionManager.start with its resume id.
function resumeClaude(manager, sessionId, providerResumeId = `claude-conv-${sessionId}`) {
  return manager.start({ agentId: `agent-${sessionId}`, cwd: workspace, provider: "claude", sessionId,
    sessionName: `P339 ${sessionId}`, resume: true, resumeSessionId: providerResumeId });
}

async function readinessError(session) {
  try {
    await session.waitUntilReady();
  } catch (error) {
    return error;
  }
  assert.fail(`${session.id} became ready but was expected to fail`);
}

describe("P339 default limits (real time)", { concurrency: true }, () => {
  test("a session/load that replays 3,000 updates steadily for 65 s becomes ready without a timeout", async () => {
    const h = harness({ replayCount: 3000, replayIntervalMs: 65_000 / 3000 });
    const session = resumeClaude(h.makeManager(), "steady");
    const ready = await session.waitUntilReady();
    const proc = h.processes[0];
    assert.equal(ready.type, "session.ready");
    assert.equal(session.providerSessionId, "claude-conv-steady");
    assert.equal(proc.replayed, 3000);
    const load = session.getReadinessDiagnostic().stage_timings["session/load"];
    assert.equal(load.success, true);
    assert.ok(load.duration_ms > 60_000, `load ran past both former limits: ${load.duration_ms} ms`);
    assert.ok(ready.runtime.readiness_total_ms > 60_000, "readiness ran past the former 60 s total limit");
    session.stop();
  });

  test("Claude can finish CLI startup after replay and a silent interval beyond 30 seconds", async () => {
    const h = harness({ replayCount: 2, replayIntervalMs: 5, postReplayDelayMs: 32_000 });
    const session = resumeClaude(h.makeManager(), "silent-then-ready");
    await session.waitUntilReady();
    assert.equal(session._ready, true);
    session.stop();
  });

  test("a session/load with no output fails with claude_acp_session_load_timeout at its configured idle deadline", async () => {
    const h = harness({ replayCount: 0, answerLoad: false }, { sessionTimeoutMs: IDLE_LIMIT_MS });
    const session = resumeClaude(h.makeManager(), "silent");
    const error = await readinessError(session);
    const elapsed = performance.now() - h.processes[0].loadSentAt;
    assert.equal(error.code, "claude_acp_session_load_timeout");
    assert.equal(error.readiness_stage, "session/load");
    assert.equal(error.data.timeout_ms, IDLE_LIMIT_MS);
    assert.ok(elapsed >= IDLE_LIMIT_MS - 50 && elapsed <= IDLE_LIMIT_MS + MARGIN_MS, `failed after ${elapsed} ms`);
    assert.equal(session.getReadinessDiagnostic().stage_timings["session/load"].error_code, "claude_acp_session_load_timeout");
  });

  test("a session/load that replays for 10 s and then stops fails at the configured deadline after the last progress", async () => {
    const h = harness({ replayCount: 500, replayIntervalMs: 20, answerLoad: false }, { sessionTimeoutMs: IDLE_LIMIT_MS });
    const session = resumeClaude(h.makeManager(), "stalled");
    const error = await readinessError(session);
    const proc = h.processes[0];
    const sinceLast = performance.now() - proc.lastReplayAt;
    const sinceLoad = performance.now() - proc.loadSentAt;
    assert.equal(proc.replayed, 500);
    assert.equal(error.code, "claude_acp_session_load_timeout");
    assert.ok(sinceLast >= IDLE_LIMIT_MS - 50 && sinceLast <= IDLE_LIMIT_MS + MARGIN_MS, `failed ${sinceLast} ms after the last progress`);
    assert.ok(sinceLoad >= 10_000 + IDLE_LIMIT_MS - 50, `failed ${sinceLoad} ms after the load request`);
  });

  test("Restart restore of Claude Sessions whose loads progress for 45 s restores every Session", async () => {
    const h = harness((index) => (index < 2 ? {} : { replayCount: 1500, replayIntervalMs: 30 }));
    const manager = h.makeManager();
    for (const id of ["restore-1", "restore-2"]) await resumeClaude(manager, id).waitUntilReady();
    const rows = manager.snapshotHostRestartState();
    for (const session of [...manager.sessions.values()]) session.stop?.();
    const next = h.makeManager();
    const result = next.restoreHostRestartState(rows, { restartId: "p339-restart", providerConversationEvidence: () => "present" });
    assert.deepEqual(result.failed, []);
    assert.deepEqual(result.restored.map((row) => row.session_id).sort(), ["restore-1", "restore-2"]);
    for (const row of result.restored) {
      const session = next.getSession(row.session_id);
      await session.waitUntilReady();
      assert.equal(session._ready, true);
      assert.ok(session.getReadinessDiagnostic().stage_timings["session/load"].duration_ms > 44_000);
      session.stop();
    }
    assert.deepEqual(h.processes.slice(2).map((proc) => proc.replayed), [1500, 1500]);
  });
});

test("the whole readiness still fails at the total limit while a session/load keeps progressing", async () => {
  const h = harness({ replayCount: Infinity, replayIntervalMs: 10 },
    { sessionTimeoutMs: 150, readinessTimeoutMs: 200, readinessTotalLimitMs: 1_000 });
  const session = resumeClaude(h.makeManager(), "endless");
  const started = performance.now();
  const error = await readinessError(session);
  const elapsed = performance.now() - started;
  assert.equal(error.code, "claude_acp_readiness_timeout");
  assert.equal(error.data.timeout_ms, 1_000);
  assert.ok(elapsed >= 950 && elapsed < 1_500, `total limit reached after ${elapsed} ms`);
  assert.ok(h.processes[0].replayed > 50);
});

test("time outside a progressing session/load still counts against the readiness limit", async () => {
  // initialize 200 ms + load 600 ms (progressing) + model 250 ms: only 450 ms count against 400 ms.
  const h = harness({ initializeDelayMs: 200, replayCount: 30, replayIntervalMs: 20, modelDelayMs: 250, configOptions: MODEL_OPTION },
    { initializeTimeoutMs: 1_000, sessionTimeoutMs: 150, modelTimeoutMs: 1_000, readinessTimeoutMs: 400 });
  const session = h.adapter.startSession({ sessionId: "budget", cwd: workspace, resumeSessionId: "claude-conv-budget",
    model: "sonnet" });
  const error = await readinessError(session);
  assert.equal(error.code, "claude_acp_readiness_timeout");
  assert.equal(error.data.timeout_ms, 400);
  assert.ok(error.data.progress_stage_ms >= 550, `load time excluded: ${error.data.progress_stage_ms} ms`);
  assert.equal(session.getReadinessDiagnostic().stage_timings["session/load"].success, true);
});

test("a progressing session/load within the readiness budget becomes ready (scaled limits)", async () => {
  const h = harness({ replayCount: 60, replayIntervalMs: 20 },
    { sessionTimeoutMs: 150, readinessTimeoutMs: 400, readinessTotalLimitMs: 5_000 });
  const session = h.adapter.startSession({ sessionId: "scaled", cwd: workspace, resumeSessionId: "claude-conv-scaled" });
  const ready = await session.waitUntilReady();
  assert.ok(session.getReadinessDiagnostic().stage_timings["session/load"].duration_ms > 1_000);
  assert.ok(ready.runtime.readiness_total_ms > 1_000);
  session.stop();
});

test("session/new keeps its fixed total limit even while messages arrive", async () => {
  const h = harness({ newDelayMs: 600, newNotifyEveryMs: 20 }, { sessionTimeoutMs: 150, readinessTimeoutMs: 2_000 });
  const session = h.adapter.startSession({ sessionId: "new", cwd: workspace });
  const started = performance.now();
  const error = await readinessError(session);
  assert.equal(error.code, "claude_acp_session_new_timeout");
  assert.equal(error.data.timeout_ms, 150);
  assert.ok(performance.now() - started < 500);
});

test("initialize and model limits are unchanged", async () => {
  const slowInit = harness({ initializeDelayMs: 300 }, { initializeTimeoutMs: 100, readinessTimeoutMs: 2_000 });
  const initError = await readinessError(slowInit.adapter.startSession({ sessionId: "init", cwd: workspace,
    resumeSessionId: "claude-conv-init" }));
  assert.equal(initError.code, "claude_acp_initialize_timeout");
  const slowModel = harness({ replayCount: 5, replayIntervalMs: 5, modelDelayMs: 300, configOptions: MODEL_OPTION },
    { modelTimeoutMs: 100, readinessTimeoutMs: 2_000 });
  const modelError = await readinessError(slowModel.adapter.startSession({ sessionId: "model", cwd: workspace,
    resumeSessionId: "claude-conv-model", model: "sonnet" }));
  assert.equal(modelError.code, "claude_acp_model_timeout");
});

test("replayed tool events are not counted in the daily telemetry; a live tool call still is", async () => {
  writeConfig({ daily_telemetry_enabled: true });
  const storePath = getHostTelemetryStorePath();
  const before = existsSync(storePath) ? readFileSync(storePath, "utf8") : null;
  const h = harness({ replayCount: 200, replayIntervalMs: 1, replayTools: true });
  const manager = h.makeManager();
  const seen = { replayed: 0, live: 0 };
  // The same wiring as server.mjs's runtimeEvent listener.
  manager.on("runtimeEvent", (agentId, event) => {
    const historyReplay = manager.getSession(event.sessionId || event.session_id)?.historyReplayActive === true;
    if (["tool.call", "tool.result"].includes(event.semantic_type || event.type)) seen[historyReplay ? "replayed" : "live"] += 1;
    recordRuntimeEventTelemetry(event, { historyReplay, logger: console });
  });
  const session = resumeClaude(manager, "telemetry");
  await session.waitUntilReady();
  assert.equal(seen.replayed, 200, "every replayed tool call and result reached the Host telemetry hook");
  assert.equal(seen.live, 0);
  const afterLoad = existsSync(storePath) ? readFileSync(storePath, "utf8") : null;
  assert.equal(afterLoad, before, "the load wrote nothing to daily-usage.json");

  manager.getAdapter("claude").sendMessage(session, { text: "run one tool", messageId: "p339-live-1" });
  const deadline = Date.now() + 5_000;
  while (seen.live < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(seen.live, 2);
  flushHostTelemetrySync();
  const counters = Object.values(JSON.parse(readFileSync(storePath, "utf8")).buckets)[0].counters;
  assert.equal(counters.tool_call_count, 1);
  assert.equal(counters.tool_result_count, 1);
  session.stop();
});

test("server.mjs passes the Session's history replay state to the telemetry hook", () => {
  const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(source, /recordRuntimeEventTelemetry\(enrichedEvent, \{\s*historyReplay:\s*sessionManager\.getSession\(enrichedEvent\.sessionId \|\| enrichedEvent\.session_id\)\s*\?\.historyReplayActive === true,/);
  assert.doesNotMatch(source, /function recordRuntimeEventTelemetry/);
});

// P391: verify the actual load path, including readiness after replay ends.
test("P391 Claude load replay preserves last activity, while a live own message advances it", async () => {
  const h = harness({ replayCount: 4, replayIntervalMs: 5 });
  const manager = h.makeManager();
  const old = "2026-01-01T00:00:00.000Z";
  const events = [];
  manager.on("runtimeEvent", (_agent, event) => events.push(event));
  const session = manager.start({ agentId: "p391-claude", cwd: workspace, provider: "claude",
    sessionId: "p391-claude", sessionName: "P391 Claude", resume: true,
    resumeSessionId: "claude-conv-p391", initialLastActiveAt: old, initialStartedAt: old });
  await session.waitUntilReady();
  assert.equal(session.lastActiveAt, old);
  const replay = events.filter(event => event.type === "message.assistant");
  assert.equal(replay.length, 4);
  assert.ok(replay.every(event => event.history_replay === true));
  session.emit("event", { type: "message.assistant", text: "own live message",
    claude_initiated: true, claude_initiated_turn_id: "p391-own" });
  assert.ok(session.lastActiveAt > old);
  session.stop();
});
