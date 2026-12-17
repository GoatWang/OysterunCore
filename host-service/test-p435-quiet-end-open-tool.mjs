import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P435 RCA (uncommitted experiment): real adapter + SessionManager replaying the 8802 P433 frame shape.
// Scale: watchdog 400ms (production 45 s), quiet window 300ms (production CLAUDE_QUIET_END_MS 30 s).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BETA = new URL(".", import.meta.url).pathname;
const root = mkdtempSync(join(tmpdir(), "p435-repro-"));
mkdirSync(join(root, "config"), { recursive: true });
mkdirSync(join(root, "workspace"), { recursive: true });
process.env.HOME = root;
process.env.OYSTERUN_CONFIG_DIR = join(root, "config");
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, "config", "matrix", "homeserver.db");
process.env.OYSTERUN_CLAUDE_ACP_TRACE = "0";
// Scratch task config only (never a real Host); the port is never bound by this test.
writeFileSync(join(root, "config", "config.json"), JSON.stringify({ port: 18992 }));

const { SessionManager } = await import(`${BETA}/session-manager.mjs`);
const { ClaudeCodeAdapter } = await import(`${BETA}/adapters/claude-code-adapter.mjs`);
const { registerRouteCOutboxCorrelation, recordRouteCSendResponse } = await import(
  `${BETA}/matrix-event-correlator.mjs`
);

const WATCHDOG_MS = 400;
const QUIET_MS = 300;
const PROVIDER_SESSION = "p392-provider-session";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const timeline = [];
const mark = (what, extra = {}) => timeline.push({ ms: Date.now() - t0, what, ...extra });

function fakeProc(onPrompt) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr.setEncoding = () => {};
  proc.prompts = [];
  proc.emitLine = (m) => proc.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  proc.stdin = {
    writable: true,
    write(chunk) {
      const m = JSON.parse(String(chunk));
      if (!("method" in m) || !Object.prototype.hasOwnProperty.call(m, "id")) return;
      setTimeout(() => {
        if (m.method === "initialize") {
          proc.emitLine({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        } else if (m.method === "session/new") {
          proc.emitLine({ id: m.id, result: { sessionId: PROVIDER_SESSION, configOptions: [] } });
        } else if (m.method === "session/prompt") {
          proc.prompts.push(m.id);
          mark("bridge_received_session_prompt", { rpc_id: m.id });
          onPrompt(proc, m);
        } else {
          proc.emitLine({ id: m.id, result: {} });
        }
      }, 1);
    },
    end() { this.writable = false; },
  };
  proc.kill = () => { if (!proc.exited) { proc.exited = true; queueMicrotask(() => proc.emit("exit", null, "SIGTERM")); } };
  return proc;
}

const up = (update) => ({ method: "session/update", params: { sessionId: PROVIDER_SESSION, update } });
const sdk = (message) => ({ method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION, message } });
const text = (id, body) => up({ sessionUpdate: "agent_message_chunk", messageId: id, content: { type: "text", text: body } });
const thought = () => up({ sessionUpdate: "agent_thought_chunk", messageId: "msg_thought", content: { type: "text", text: "." } });
const toolCall = (id, command, bg = false) => up({ sessionUpdate: "tool_call", toolCallId: id, status: "pending", kind: "execute",
  title: "Bash", rawInput: { command, ...(bg ? { run_in_background: true } : {}) }, content: [], _meta: { claudeCode: { toolName: "Bash" } } });
const toolProgress = (id) => up({ sessionUpdate: "tool_call_update", toolCallId: id, _meta: { claudeCode: { toolName: "Bash" } } });
const toolTerminal = (id, status = "completed") => up({ sessionUpdate: "tool_call_update", toolCallId: id, status,
  content: [{ type: "content", content: { type: "text", text: "ok" } }], _meta: { claudeCode: { toolName: "Bash" } } });
const toolDone = (id) => toolTerminal(id, "completed");
const costEnd = (origin) => up({ sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.01, currency: "USD" },
  _meta: { "_claude/origin": origin } });
const BG_TASK = { task_id: "p392bg", run_id: "p392-run", task_type: "local_bash", description: "background job" };

async function startManager(onPrompt) {
  const proc = fakeProc(onPrompt);
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p392-fake-claude-agent-acp", runner_source: "p392_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p392_fixture" },
    initializeTimeoutMs: 1000, sessionTimeoutMs: 5000, readinessTimeoutMs: 8000,
    claudeQuietEndMs: QUIET_MS,
    spawnFn: () => proc,
  });
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), adapter, claudeClaimedTurnNoOutputTimeoutMs: WATCHDOG_MS });
  const events = [];
  manager.on("runtimeEvent", (_agentId, event) => {
    events.push({ ms: Date.now() - t0, type: event.type, subtype: event.subtype || null,
      code: event.error?.code || null, has_chat_delivery: Boolean(event.routec_matrix_delivery),
      delivery_source_event: event.routec_matrix_delivery?.source_user_event_id || null,
      claude_initiated: event.claude_initiated === true, continuation: event.claude_background_continuation === true });
  });
  const hostSessionId = `p392-${Math.random().toString(16).slice(2, 8)}`;
  const session = manager.start({ agentId: "p392-agent", cwd: join(root, "workspace"), provider: "claude",
    sessionId: hostSessionId, permissionMode: "plan" });
  await session.waitUntilReady?.();
  return { manager, session, proc, events, hostSessionId };
}

function deliver(h, n) {
  const matrixRoomId = `!p392-${h.hostSessionId}:oysterun.local`;
  const matrixUserId = "@p392-owner:oysterun.local";
  const txnId = `p392-txn-${n}`;
  const serverEventId = `$p392-event-${n}`;
  const content = { msgtype: "m.text", body: `message ${n}` };
  registerRouteCOutboxCorrelation({ hostSessionId: h.hostSessionId, matrixUserId, matrixRoomId, txnId,
    eventType: "m.room.message", clientRequestId: `client-${txnId}`, clientContent: content });
  recordRouteCSendResponse({ matrixRoomId, txnId, responseBody: { event_id: serverEventId }, forwardedContent: content });
  h.manager.deliverRouteCMatrixUserEventToProvider({ sessionId: h.hostSessionId, matrixUserId, matrixRoomId,
    serverEventId, txnId, text: content.body, nickname: "Owner" });
  mark("host_delivered", { n });
  return serverEventId;
}

const messageFor = (h, eventId) =>
  h.manager.getOutboxSnapshot(h.hostSessionId).find((m) => m.routec_matrix_delivery?.source_user_event_id === eventId);


const results = {};

// 8802 Session 57f70628 (2026-10-28): prompt answered (end_turn) while a background wait was listed; the wait ends;
// Claude's continuation cycle starts directly with a foreground Bash call (no assistant text) that stays silent
// longer than the quiet window (01:36:01.972 last frame, failure 01:36:32.187, tool result 01:36:42.835).
async function scenario(label, {
  silentMs,
  progressEveryMs = null,
  terminalStatus = "completed",
  finalReport = true,
}) {
  const h = await startManager((proc, m) => {
    (async () => {
      proc.emitLine(text("msg_a1", "Starting a background wait."));
      proc.emitLine(toolCall("tc_bg", "sleep 150", true));
      proc.emitLine(sdk({ type: "system", subtype: "background_tasks_changed", tasks: [BG_TASK] }));
      proc.emitLine(sdk({ type: "system", subtype: "task_started", task_id: BG_TASK.task_id, run_id: BG_TASK.run_id,
        tool_use_id: "tc_bg", task_type: "local_bash", description: BG_TASK.description, is_backgrounded: true }));
      proc.emitLine(toolDone("tc_bg"));
      proc.emitLine(text("msg_a2", "Waiting about two minutes."));
      proc.emitLine(costEnd({ kind: "human" }));
      await sleep(20);
      proc.emitLine({ id: m.id, result: { stopReason: "end_turn" } });
    })();
  });
  const eventId = deliver(h, label);
  for (let i = 0; i < 300 && !h.session.activePromptState?.withheldCompletion; i += 1) await sleep(10);
  assert.ok(h.session.activePromptState?.withheldCompletion, "prompt answered while the background wait is listed");
  h.proc.emitLine(sdk({ type: "system", subtype: "background_tasks_changed", tasks: [] }));
  h.proc.emitLine(sdk({ type: "system", subtype: "task_notification", task_id: BG_TASK.task_id, run_id: BG_TASK.run_id,
    tool_use_id: "tc_bg", status: "completed" }));
  const longStart = Date.now() - t0;
  h.proc.emitLine(toolCall("tc_long", "node read-only-test-run.mjs"));
  h.proc.emitLine(toolProgress("tc_long"));
  const until = Date.now() + silentMs;
  while (Date.now() < until) {
    await sleep(progressEveryMs || Math.max(1, until - Date.now()));
    if (progressEveryMs && Date.now() < until) h.proc.emitLine(toolProgress("tc_long"));
  }
  const whileToolRuns = {
    host_message_state: messageFor(h, eventId)?.state,
    host_message_reason: messageFor(h, eventId)?.ambiguity_reason || null,
    adapter_prompt_open: h.session.hasOpenPromptTurn(),
  };
  h.proc.emitLine(toolTerminal("tc_long", terminalStatus));
  if (finalReport) {
    h.proc.emitLine(text("msg_final", "P433 is done and pushed. Final report."));
    h.proc.emitLine(costEnd({ kind: "human" }));
  }
  await sleep(QUIET_MS + 400);
  const finalAssistant = h.events.filter((e) => e.type === "message.assistant" && e.ms > longStart).slice(-1)[0] || null;
  const failure = h.events.find((e) => e.type === "runtime.error" && String(e.code).startsWith("claude_claimed_provider_turn"));
  const out = {
    while_tool_runs: whileToolRuns,
    failure_code: failure?.code || null,
    failure_ms_after_long_tool_start: failure ? failure.ms - longStart : null,
    host_message_final_state: messageFor(h, eventId)?.state,
    turn_completed: h.events.filter((e) => e.type === "turn.completed")
      .map((e) => ({ ms_after_long_tool_start: e.ms - longStart, source: e.delivery_source_event, claude_initiated: e.claude_initiated })),
    final_assistant: finalAssistant && { source: finalAssistant.delivery_source_event, claude_initiated: finalAssistant.claude_initiated,
      continuation: finalAssistant.continuation },
  };
  results[label] = out;
  await h.manager.stopSession(h.hostSessionId);
  return { out, eventId };
}

test("R1: continuation starts with a silent foreground tool longer than the quiet window (8802 P433 shape)", async () => {
  const { out, eventId } = await scenario("R1_silent_tool", { silentMs: QUIET_MS * 2 });
  assert.equal(out.while_tool_runs.host_message_state, "running", "turn must stay open while the tool runs");
  assert.equal(out.failure_code, null, "no false no-output failure");
  assert.equal(out.host_message_final_state, "completed");
  assert.equal(out.final_assistant?.source, eventId, "final report belongs to the original message (callback result)");
  assert.equal(out.final_assistant?.claude_initiated, false);
});

test("R2 control: same tool reports progress inside the quiet window", async () => {
  const { out, eventId } = await scenario("R2_progress_tool", { silentMs: QUIET_MS * 2, progressEveryMs: QUIET_MS / 3 });
  assert.equal(out.failure_code, null);
  assert.equal(out.host_message_final_state, "completed");
  assert.equal(out.final_assistant?.source, eventId);
});

for (const terminalStatus of ["failed", "cancelled"]) {
  test(`terminal ${terminalStatus} tool update resumes the ordinary quiet-end rule`, async () => {
    const { out } = await scenario(`terminal_${terminalStatus}`, {
      silentMs: QUIET_MS * 2,
      terminalStatus,
      finalReport: false,
    });
    assert.equal(out.while_tool_runs.host_message_state, "running");
    assert.equal(out.host_message_final_state, "failed");
    assert.equal(
      out.failure_code,
      "claude_claimed_provider_turn_tool_result_no_assistant_completion"
    );
  });
}

test("child-session tools do not hold the parent Session quiet timer", async () => {
  const h = await startManager(() => {});
  h.proc.emitLine(up({ sessionUpdate: "subagent_update", sessionId: "child-1" }));
  h.proc.emitLine({
    method: "session/update",
    params: {
      sessionId: "child-1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "child-tool",
        status: "pending",
        kind: "execute",
        title: "Bash",
      },
    },
  });
  await sleep(QUIET_MS + 100);
  assert.equal(h.session.claudeOpenToolCalls.size, 0);
  assert.equal(h.session.claudeCycle, null);
  assert.ok(h.events.some((event) => event.type === "turn.completed"));
  await h.manager.stopSession(h.hostSessionId);
});

test("a no-tool, no-assistant cycle retains the ordinary quiet end", async () => {
  const h = await startManager(() => {});
  h.proc.emitLine(thought());
  await sleep(QUIET_MS + 100);
  assert.equal(h.session.claudeCycle, null);
  assert.ok(h.events.some((event) => event.type === "turn.completed"));
  await h.manager.stopSession(h.hostSessionId);
});

test("a cost-bearing cycle end clears an open tool with no terminal update", async () => {
  const h = await startManager(() => {});
  h.proc.emitLine(toolCall("missing-terminal-tool", "sleep 45"));
  await sleep(20);
  assert.equal(h.session.claudeOpenToolCalls.size, 1);
  assert.ok(h.session.claudeCycle);

  h.proc.emitLine(costEnd({ kind: "human" }));
  await sleep(20);
  assert.equal(h.session.claudeOpenToolCalls.size, 0, "the cycle boundary prevents a stale tool hold");
  assert.equal(h.session.claudeCycle, null);

  h.proc.emitLine(thought());
  await sleep(QUIET_MS + 100);
  assert.equal(h.session.claudeCycle, null, "a later quiet cycle still ends normally");
  await h.manager.stopSession(h.hostSessionId);
});

test("interrupt and process exit clear an own-session open tool", async () => {
  const interrupted = await startManager(() => {});
  interrupted.proc.emitLine(toolCall("interrupt-tool", "sleep 45"));
  await sleep(20);
  assert.equal(interrupted.session.claudeOpenToolCalls.size, 1);
  interrupted.session.interrupt();
  assert.equal(interrupted.session.claudeOpenToolCalls.size, 0);
  await interrupted.manager.stopSession(interrupted.hostSessionId);

  const exited = await startManager(() => {});
  exited.proc.emitLine(toolCall("exit-tool", "sleep 45"));
  await sleep(20);
  assert.equal(exited.session.claudeOpenToolCalls.size, 1);
  exited.proc.emit("exit", 1, null);
  assert.equal(exited.session.claudeOpenToolCalls.size, 0);
});

test.after(() => {
  const outPath = process.env.P435_RESULT_PATH;
  const payload = JSON.stringify({ watchdog_ms: WATCHDOG_MS, quiet_ms: QUIET_MS, results }, null, 2);
  if (outPath) writeFileSync(outPath, payload);
  console.log(payload);
  rmSync(root, { recursive: true, force: true });
});
