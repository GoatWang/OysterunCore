import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P392: real adapter + SessionManager, replaying bridge 0.93 frame shapes.
// Scale watchdog 400ms and quiet window 300ms; production remains 45 seconds.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BETA = new URL(".", import.meta.url).pathname;
const root = mkdtempSync(join(tmpdir(), "p392-repro-"));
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
async function waitFor(what, predicate, { timeoutMs = 3000, pulse } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    pulse?.();
    await sleep(20);
  }
  assert.fail(`timed out waiting for ${what}`);
}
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
const toolDone = (id) => up({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed",
  content: [{ type: "content", content: { type: "text", text: "ok" } }], _meta: { claudeCode: { toolName: "Bash" } } });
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

test("A: R1020-F2 shape - prompt answered while a background command runs; the continuation's foreground command outlasts the watchdog", async () => {
  let promptRpcId = null;
  const h = await startManager((proc, m) => {
    promptRpcId = m.id;
    (async () => {
      proc.emitLine(text("msg_a1", "Starting a background job."));
      proc.emitLine(toolCall("tc_bg", "sleep 600", true));
      proc.emitLine(sdk({ type: "system", subtype: "background_tasks_changed", tasks: [BG_TASK] }));
      proc.emitLine(sdk({ type: "system", subtype: "task_started", task_id: BG_TASK.task_id, run_id: BG_TASK.run_id,
        tool_use_id: "tc_bg", task_type: "local_bash", description: BG_TASK.description, is_backgrounded: true }));
      proc.emitLine(toolDone("tc_bg"));
      proc.emitLine(text("msg_a2", "Background job started; I will report when it ends."));
      proc.emitLine(costEnd({ kind: "human" }));
      await sleep(20);
      proc.emitLine({ id: m.id, result: { stopReason: "end_turn" } });
      mark("prompt_rpc_answered_background_still_listed");
    })();
  });
  const eventId = deliver(h, 1);
  await waitFor("background prompt completion to be withheld", () =>
    messageFor(h, eventId)?.state === "running" &&
    h.events.some((event) => event.subtype === "claude.turn_awaiting_background_work"));
  const promptState = h.session.activePromptState;
  results.A_after_rpc_answer = {
    adapter_prompt_open: Boolean(promptState) && promptState.completionEmitted !== true,
    adapter_withheld_completion: h.events.some((event) => event.subtype === "claude.turn_awaiting_background_work"),
    adapter_hasActivePromptInFlight: h.session.hasActivePromptInFlight(),
    host_message_state: messageFor(h, eventId)?.state,
  };
  // The background job ends; Claude Code reports it in a continuation cycle of the same turn (09:39:37 in R1020-F2).
  h.proc.emitLine(sdk({ type: "system", subtype: "background_tasks_changed", tasks: [] }));
  h.proc.emitLine(sdk({ type: "system", subtype: "task_notification", task_id: BG_TASK.task_id, run_id: BG_TASK.run_id,
    tool_use_id: "tc_bg", status: "completed" }));
  mark("task_notification");
  h.proc.emitLine(text("msg_b1", "The background job finished."));
  await waitFor("continuation assistant message", () => h.events.some((event) => event.type === "message.assistant" && event.continuation));
  h.proc.emitLine(toolCall("tc_short", "git status"));
  mark("continuation_tool_call_short");
  await waitFor("short continuation tool call", () => h.events.some((event) => event.type === "tool.call" && event.continuation));
  h.proc.emitLine(toolDone("tc_short"));
  await waitFor("short continuation tool result", () => h.events.some((event) => event.type === "tool.result" && event.continuation));
  h.proc.emitLine(thought());
  h.proc.emitLine(toolCall("tc_long", "npm test"));
  mark("continuation_tool_call_long_started");
  await waitFor("long continuation tool call", () => h.events.filter((event) => event.type === "tool.call" && event.continuation).length >= 2);
  for (let i = 0; i < 10; i += 1) {
    await sleep(150);
    h.proc.emitLine(toolProgress("tc_long"));
  }
  results.A_while_long_tool_runs = {
    host_message_state: messageFor(h, eventId)?.state,
    host_message_error_reason: messageFor(h, eventId)?.ambiguity_reason,
    host_active_message: h.session._activeOutboxMessageId || null,
    adapter_prompt_open: Boolean(h.session.activePromptState) && h.session.activePromptState.completionEmitted !== true,
  };
  h.proc.emitLine(toolDone("tc_long"));
  mark("continuation_tool_long_done");
  h.proc.emitLine(text("msg_b2", "Tests passed; here is the report."));
  h.proc.emitLine(costEnd({ kind: "task-notification", producer: "session-task", runId: BG_TASK.run_id }));
  await waitFor("continued turn completion", () => messageFor(h, eventId)?.state === "completed", { timeoutMs: QUIET_MS * 10 });
  const failure = h.events.find((e) => e.type === "runtime.error" && String(e.code).startsWith("claude_claimed_provider_turn"));
  const longStart = timeline.find((x) => x.what === "continuation_tool_call_long_started").ms;
  const shortStart = timeline.find((x) => x.what === "continuation_tool_call_short").ms;
  const realTurnCompletion = h.events.filter((e) => e.type === "turn.completed");
  results.A_final = {
    failure_code: failure?.code || null,
    failure_ms_after_short_tool_call: failure ? failure.ms - shortStart : null,
    failure_ms_after_long_tool_call: failure ? failure.ms - longStart : null,
    host_message_state: messageFor(h, eventId)?.state,
    real_turn_completed_events: realTurnCompletion.length,
    events_after_failure: h.events.filter((e) => failure && e.ms > failure.ms && e.type !== "session.notice").length,
    events_after_failure_with_chat_delivery: h.events.filter((e) => failure && e.ms > failure.ms && e.type !== "session.notice" && e.has_chat_delivery).length,
  };
  results.A_events = h.events;
  assert.equal(results.A_after_rpc_answer.adapter_withheld_completion, true, "prompt completion is withheld for background work");
  assert.equal(results.A_after_rpc_answer.adapter_hasActivePromptInFlight, false, "the Host's in-flight check already says not in flight");
  assert.equal(results.A_while_long_tool_runs.host_message_state, "running");
  assert.equal(results.A_final.failure_code, null);
  assert.equal(results.A_final.host_message_state, "completed");
  assert.ok(h.events.some(e => e.subtype === "provider.turn_still_running"));
  const continuationEvents = h.events.filter(e => e.ms >= longStart && ["tool.result", "message.assistant", "turn.completed"].includes(e.type));
  assert.ok(continuationEvents.length >= 3);
  assert.ok(continuationEvents.every(e => e.delivery_source_event === eventId), "continuation keeps original Chat correlation");
  await h.manager.stopSession(h.hostSessionId);
});

test("B: a message waits behind Claude's own turn longer than the watchdog (P348 R3.4 hold)", async () => {
  const h = await startManager((proc, m) => {
    (async () => {
      proc.emitLine(text("msg_c1", "Answer."));
      proc.emitLine(costEnd({ kind: "human" }));
      await sleep(10);
      proc.emitLine({ id: m.id, result: { stopReason: "end_turn" } });
    })();
  });
  // Claude starts a turn of its own (a wake-up), which runs a long foreground command.
  h.proc.emitLine(text("msg_own1", "Wake-up: checking."));
  h.proc.emitLine(toolCall("tc_own", "sleep 120"));
  await sleep(30);
  const eventId = deliver(h, 2);
  for (let i = 0; i < 6; i += 1) {
    await sleep(150);
    h.proc.emitLine(toolProgress("tc_own"));
  }
  results.B_while_waiting = {
    host_message_state: messageFor(h, eventId)?.state,
    host_message_error_reason: messageFor(h, eventId)?.ambiguity_reason,
    bridge_prompts_received: h.proc.prompts.length,
    adapter_queue_length: Array.isArray(h.session.queue) ? h.session.queue.length : null,
  };
  h.proc.emitLine(toolDone("tc_own"));
  h.proc.emitLine(text("msg_own2", "Done."));
  h.proc.emitLine(costEnd({ kind: "scheduled-task" }));
  await sleep(QUIET_MS + 300);
  results.B_final = { host_message_state: messageFor(h, eventId)?.state, bridge_prompts_received: h.proc.prompts.length };
  assert.equal(results.B_while_waiting.host_message_state, "queued");
  assert.equal(results.B_while_waiting.bridge_prompts_received, 0);
  assert.equal(results.B_final.host_message_state, "completed");
  await h.manager.stopSession(h.hostSessionId);
});

test("C: a new message stays queued during the old continuation and cannot inherit its output", async () => {
  let second = false;
  const h = await startManager((proc, m) => {
    (async () => {
      if (second) {
        proc.emitLine(text("msg_n1", "Answer to the new message."));
        proc.emitLine(costEnd({ kind: "human" }));
        await sleep(10);
        proc.emitLine({ id: m.id, result: { stopReason: "end_turn" } });
        return;
      }
      second = true;
      proc.emitLine(text("msg_a1", "Starting a background job."));
      proc.emitLine(toolCall("tc_bg", "sleep 600", true));
      proc.emitLine(sdk({ type: "system", subtype: "background_tasks_changed", tasks: [BG_TASK] }));
      proc.emitLine(sdk({ type: "system", subtype: "task_started", task_id: BG_TASK.task_id, run_id: BG_TASK.run_id,
        tool_use_id: "tc_bg", task_type: "local_bash", description: BG_TASK.description, is_backgrounded: true }));
      proc.emitLine(toolDone("tc_bg"));
      proc.emitLine(text("msg_a2", "Background job started."));
      proc.emitLine(costEnd({ kind: "human" }));
      await sleep(20);
      proc.emitLine({ id: m.id, result: { stopReason: "end_turn" } });
    })();
  });
  const first = deliver(h, 3);
  await waitFor("first prompt to enter background continuation", () =>
    messageFor(h, first)?.state === "running" &&
    h.proc.prompts.length === 1 &&
    h.events.some((event) => event.subtype === "claude.turn_awaiting_background_work"));
  h.proc.emitLine(sdk({ type: "system", subtype: "background_tasks_changed", tasks: [] }));
  h.proc.emitLine(sdk({ type: "system", subtype: "task_notification", task_id: BG_TASK.task_id, run_id: BG_TASK.run_id,
    tool_use_id: "tc_bg", status: "completed" }));
  h.proc.emitLine(text("msg_b1", "The background job finished."));
  h.proc.emitLine(toolCall("tc_long", "npm test"));
  await waitFor("continuation tool call", () => h.events.some((event) => event.type === "tool.call" && event.continuation));
  const watchdogDeadline = Date.now() + WATCHDOG_MS + 100;
  await waitFor(
    "the old continuation to outlast the watchdog",
    () => Date.now() >= watchdogDeadline && messageFor(h, first)?.state === "running",
    { timeoutMs: WATCHDOG_MS * 4, pulse: () => h.proc.emitLine(toolProgress("tc_long")) },
  );
  const firstStateAfterTimeout = messageFor(h, first)?.state;
  const promptsBefore = h.proc.prompts.length;
  const next = deliver(h, 4);
  await waitFor("the next message to queue", () => messageFor(h, next)?.state === "queued");
  const nextWhileOldTurnRuns = { state: messageFor(h, next)?.state, bridge_prompts: h.proc.prompts.length - promptsBefore };
  h.proc.emitLine(toolProgress("tc_long"));
  h.proc.emitLine(toolDone("tc_long"));
  h.proc.emitLine(text("msg_b2", "Old turn's report."));
  h.proc.emitLine(costEnd({ kind: "task-notification", producer: "session-task", runId: BG_TASK.run_id }));
  await waitFor("old turn completion", () => messageFor(h, first)?.state === "completed");
  const nextAfterOldTurnEnded = { state: messageFor(h, next)?.state, bridge_prompts: h.proc.prompts.length - promptsBefore };
  await waitFor("next prompt completion", () => messageFor(h, next)?.state === "completed" && h.proc.prompts.length > promptsBefore,
    { timeoutMs: QUIET_MS * 10 });
  const nextDeliveredAt = timeline.filter((x) => x.what === "host_delivered" && x.n === 4)[0].ms;
  const nextPromptAt = timeline.filter((x) => x.what === "bridge_received_session_prompt").slice(-1)[0].ms;
  results.C_old_turn_events_attributed_to_next_message = h.events.filter((e) => e.ms > nextDeliveredAt && e.ms < nextPromptAt &&
    e.delivery_source_event === next && ["tool.result", "message.assistant", "turn.completed"].includes(e.type)).map((e) => e.type);
  results.C_turn_completed_before_next_prompt = h.events.filter((e) => e.type === "turn.completed" && e.ms > nextDeliveredAt && e.ms <= nextPromptAt).length;
  results.C = {
    first_message_state_after_timeout: firstStateAfterTimeout,
    next_message_while_old_turn_runs: nextWhileOldTurnRuns,
    next_message_right_after_old_turn_ended: nextAfterOldTurnEnded,
    next_message_final: { state: messageFor(h, next)?.state, bridge_prompts: h.proc.prompts.length - promptsBefore },
  };
  assert.equal(firstStateAfterTimeout, "running");
  assert.equal(nextWhileOldTurnRuns.state, "queued");
  assert.equal(nextWhileOldTurnRuns.bridge_prompts, 0);
  assert.deepEqual(results.C_old_turn_events_attributed_to_next_message, []);
  assert.equal(messageFor(h, first)?.state, "completed");
  assert.equal(messageFor(h, next)?.state, "completed");
  const completions = h.events.filter(e => e.type === "turn.completed");
  assert.deepEqual(completions.map(e=>e.delivery_source_event), [first,next]);
  await h.manager.stopSession(h.hostSessionId);
});

for (const ending of ["stop", "exit", "error"]) test(`P392 open-turn guard closes on ${ending}`, async () => {
  const h = await startManager((proc, m) => {
    proc.emitLine(text("terminal-initial", "Working."));
    if (ending !== "error") {
      proc.emitLine(sdk({type:"system",subtype:"background_tasks_changed",tasks:[BG_TASK]}));
      proc.emitLine(costEnd({kind:"human"}));
      proc.emitLine({id:m.id,result:{stopReason:"end_turn"}});
    }
  });
  const id = deliver(h, `terminal-${ending}`);
  await sleep(100);
  assert.equal(h.session.hasOpenPromptTurn(), true);
  if (ending === "stop") await h.manager.interruptSession(h.hostSessionId);
  else if (ending === "exit") h.proc.kill();
  else h.proc.emitLine({id:h.proc.prompts[0],error:{code:-32603,message:"fixture provider failure"}});
  await sleep(100);
  assert.equal(h.session.hasOpenPromptTurn(), false);
  if (ending === "exit") assert.equal(h.manager.getSession(h.hostSessionId), null);
  else assert.notEqual(messageFor(h,id)?.state,"running");
  assert.ok(h.events.some(e=>e.type === "turn.completed" && e.delivery_source_event === id));
  if (h.manager.getSession(h.hostSessionId)) await h.manager.stopSession(h.hostSessionId);
});

test.after(() => {
  const out = process.env.P392_RESULT_PATH;
  const payload = JSON.stringify({ watchdog_ms: WATCHDOG_MS, quiet_ms: QUIET_MS, results, timeline }, null, 2);
  if (out) writeFileSync(out, payload);
  console.log(payload);
  rmSync(root, {recursive:true,force:true});
});
