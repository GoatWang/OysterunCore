// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P360: Claude's own turns go to Telegram by the source of the task they report, never "the last Telegram chat".
// Adapter: an own turn's completion names the starting tool calls of the tasks it reported (each task's
// notification carries its tool_use_id; the report cycle's result origin runId is task_started.run_id, probe
// 20261021); a schedule / wake-up fire names none. The Host resolves those tool calls to their prompts from durable
// Matrix rows (test-p348-claude-own-turns-http.mjs 2b/2c/3a). Bridge (mock Telegram only): one send per distinct
// Telegram chat among the sources, none for the web Chat or an unknown source, and never a fallback to another chat.

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p360-"));
mkdirSync(join(testRoot, "config"), { recursive: true });
mkdirSync(join(testRoot, "workspace"), { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = join(testRoot, "config");
process.env.OYSTERUN_CLAUDE_ACP_TRACE = "0";

const { ClaudeCodeAdapter } = await import("./adapters/claude-code-adapter.mjs");
const { TelegramMockAdapter } = await import("./telegram-adapter.mjs");
const { createTelegramBridgeManager } = await import("./telegram-bridge.mjs");
const { TelegramMediaTransactionStore } = await import("./telegram-media.mjs");

const PROVIDER_SESSION = "p360-provider-session";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
test.after(() => rmSync(testRoot, { recursive: true, force: true }));

function fakeProc() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr.setEncoding = () => {};
  proc.requests = [];
  proc.emitLine = (message) => proc.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  proc.stdin = {
    writable: true,
    write(chunk) {
      const message = JSON.parse(String(chunk));
      if (!("method" in message)) return;
      proc.requests.push(message);
      if (!Object.prototype.hasOwnProperty.call(message, "id") || message.method === "session/prompt") return;
      setTimeout(() => {
        if (message.method === "initialize") {
          proc.emitLine({ id: message.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        } else if (message.method === "session/new") {
          proc.emitLine({ id: message.id, result: { sessionId: PROVIDER_SESSION, configOptions: [] } });
        } else {
          proc.emitLine({ id: message.id, result: { configOptions: [] } });
        }
      }, 1);
    },
    end() { this.writable = false; },
  };
  proc.kill = () => {
    if (proc.exited) return;
    proc.exited = true;
    queueMicrotask(() => proc.emit("exit", null, "SIGTERM"));
  };
  return proc;
}

async function startSession(sessionId = `p360-${Math.random().toString(16).slice(2, 8)}`) {
  const proc = fakeProc();
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p360-fake-claude-agent-acp", runner_source: "p360_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p360_fixture" },
    initializeTimeoutMs: 1000, sessionTimeoutMs: 5000, readinessTimeoutMs: 8000,
    claudeQuietEndMs: 60,
    spawnFn: () => proc,
  });
  const session = adapter.startSession({ sessionId, cwd: join(testRoot, "workspace"), agentId: "p360-agent" });
  const events = [];
  session.on("event", (event) => events.push(event));
  await session.waitUntilReady();
  return { session, proc, events, sessionId };
}

const update = (u) => ({ method: "session/update", params: { sessionId: PROVIDER_SESSION, update: u } });
const sdk = (message) => ({ method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION, message } });
const chunk = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const cost = (origin) => update({ sessionUpdate: "usage_update", used: 1, size: 10, cost: { amount: 0.01, currency: "USD" },
  ...(origin ? { _meta: { "_claude/origin": origin } } : {}) });
const started = (taskId, runId) => sdk({ type: "system", subtype: "task_started", task_id: taskId, run_id: runId,
  tool_use_id: `toolu-${taskId}`, task_type: "local_bash", description: taskId });
const notified = (taskId, runId) => sdk({ type: "system", subtype: "task_notification", task_id: taskId, run_id: runId,
  tool_use_id: `toolu-${taskId}`, status: "completed", summary: `${taskId} done` });
const reportOrigin = (runId) => ({ kind: "task-notification", producer: "session-task", runId });

async function waitFor(predicate, label, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  assert.fail(`timed out: ${label}`);
}

// A prompt from the given Matrix user event that starts the given tasks (they are not listed, so it completes).
async function promptStarting(h, sourceUserEventId, tasks) {
  const prompts = () => h.proc.requests.filter((r) => r.method === "session/prompt");
  const promptCompletions = () => h.events.filter((e) => e.type === "turn.completed" && e.claude_initiated !== true).length;
  const before = prompts().length;
  const completedBefore = promptCompletions();
  h.session.send(`start ${tasks.map(([id]) => id).join(",")}`, { messageId: `msg-${sourceUserEventId}`, sourceUserEventId });
  await waitFor(() => prompts().length > before, "prompt dispatched");
  for (const [taskId, runId] of tasks) h.proc.emitLine(started(taskId, runId));
  // Listed as the Session's own background tasks (real bridge), then unlisted so the prompt is not held.
  h.proc.emitLine(sdk({ type: "system", subtype: "background_tasks_changed",
    tasks: tasks.map(([taskId]) => ({ task_id: taskId, task_type: "local_bash", description: taskId })) }));
  h.proc.emitLine(sdk({ type: "system", subtype: "background_tasks_changed", tasks: [] }));
  h.proc.emitLine(chunk("started"));
  // As the real bridge does (probe): the prompt's cycle ends with its cost-bearing usage_update (origin human).
  h.proc.emitLine(cost({ kind: "human" }));
  h.proc.emitLine({ id: prompts().at(-1).id, result: { stopReason: "end_turn" } });
  await waitFor(() => promptCompletions() > completedBefore, "prompt completed");
}

// Claude's own turn: the given notifications, then one cycle ending with the given result origin.
async function ownTurn(h, { notifications = [], origin = null, text = "own report" } = {}) {
  const before = h.events.filter((e) => e.type === "turn.completed" && e.claude_initiated === true).length;
  for (const [taskId, runId] of notifications) h.proc.emitLine(notified(taskId, runId));
  h.proc.emitLine(chunk(text));
  h.proc.emitLine(cost(origin));
  await waitFor(() => h.events.filter((e) => e.type === "turn.completed" && e.claude_initiated === true).length > before,
    "own turn completed");
  return h.events.filter((e) => e.type === "turn.completed" && e.claude_initiated === true).at(-1);
}

test("adapter: a task's report names the tool call that started it (its notification)", async () => {
  const h = await startSession();
  await promptStarting(h, "$tg-x-1", [["t1", "run-1"]]);
  const completion = await ownTurn(h, { notifications: [["t1", "run-1"]], origin: reportOrigin("run-1"), text: "T1 done" });
  assert.deepEqual(completion.claude_task_tool_use_ids, ["toolu-t1"]);
  h.session.stop();
});

test("adapter: one own turn reporting several tasks names each starting tool call once", async () => {
  const h = await startSession();
  await promptStarting(h, "$tg-x-2", [["t2", "run-2"]]);
  await promptStarting(h, "$tg-y-2", [["t3", "run-3"]]);
  await promptStarting(h, "$web-2", [["t4", "run-4"], ["t5", "run-5"]]);
  const completion = await ownTurn(h, {
    notifications: [["t2", "run-2"], ["t3", "run-3"], ["t4", "run-4"], ["t5", "run-5"]],
    origin: reportOrigin("run-2"),
  });
  assert.deepEqual(completion.claude_task_tool_use_ids, ["toolu-t2", "toolu-t3", "toolu-t4", "toolu-t5"]);
  h.session.stop();
});

test("adapter: a schedule / wake-up fire names no task; a notification inside an open prompt is that prompt's", async () => {
  const h = await startSession();
  // The fire's cycle has no origin (probe: cron and ScheduleWakeup results carry none).
  h.proc.emitLine(chunk("CRON-FIRED"));
  h.proc.emitLine(cost(null));
  await waitFor(() => h.events.some((e) => e.type === "turn.completed" && e.claude_initiated === true), "cron turn");
  const cron = h.events.find((e) => e.type === "turn.completed" && e.claude_initiated === true);
  assert.equal("claude_task_tool_use_ids" in cron, false);
  // A task that reports while a prompt is open continues that prompt's turn (P348 R3.2): no own turn names it.
  const prompts = () => h.proc.requests.filter((r) => r.method === "session/prompt");
  h.session.send("question", { messageId: "msg-open" });
  await waitFor(() => prompts().length === 1, "prompt dispatched");
  h.proc.emitLine(started("t6", "run-6"));
  h.proc.emitLine(notified("t6", "run-6"));
  h.proc.emitLine(chunk("answer"));
  h.proc.emitLine(cost({ kind: "human" }));
  h.proc.emitLine({ id: prompts()[0].id, result: { stopReason: "end_turn" } });
  await sleep(50);
  const later = await ownTurn(h, { origin: null, text: "CRON-FIRED again" });
  assert.equal("claude_task_tool_use_ids" in later, false);
  h.session.stop();
});

test("adapter: the result origin alone names its run's tool call; an unknown run names nothing", async () => {
  const h = await startSession();
  await promptStarting(h, "$tg-x-7", [["t7", "run-7"]]);
  const byOrigin = await ownTurn(h, { origin: reportOrigin("run-7") });
  assert.deepEqual(byOrigin.claude_task_tool_use_ids, ["toolu-t7"]);
  const unknown = await ownTurn(h, { origin: reportOrigin("run-never-started") });
  assert.equal("claude_task_tool_use_ids" in unknown, false, "no substitute source");
  h.session.stop();
});

test("adapter: a subagent's inner task (started, never listed) is not a reported task", async () => {
  const h = await startSession();
  await promptStarting(h, "$tg-x-10", [["sub10", "run-10"]]);
  h.proc.emitLine(started("inner10", "run-inner10"));
  const completion = await ownTurn(h, { notifications: [["inner10", "run-inner10"], ["sub10", "run-10"]], origin: reportOrigin("run-10") });
  assert.deepEqual(completion.claude_task_tool_use_ids, ["toolu-sub10"]);
  h.session.stop();
});

test("adapter: after a Host restart (a new adapter), a task's notification still names its tool call", async () => {
  const restarted = await startSession("p360-restart-session");
  const completion = await ownTurn(restarted, { notifications: [["t9", "run-9"]], origin: reportOrigin("run-9") });
  assert.deepEqual(completion.claude_task_tool_use_ids, ["toolu-t9"]);
  restarted.session.stop();
});

test("adapter: a report folded into a held prompt's turn names the reported task's starting tool call", async () => {
  const h = await startSession();
  const prompts = () => h.proc.requests.filter((r) => r.method === "session/prompt");
  const tasksFrame = (list) => sdk({ type: "system", subtype: "background_tasks_changed", tasks: list });
  h.session.send("question while the subagent runs", { messageId: "msg-held" });
  await waitFor(() => prompts().length === 1, "prompt dispatched");
  h.proc.emitLine(started("sub1", "run-sub1"));
  h.proc.emitLine(tasksFrame([{ task_id: "sub1", task_type: "local_agent", description: "sub1" }]));
  h.proc.emitLine(chunk("ANSWER"));
  h.proc.emitLine(cost({ kind: "human" }));
  h.proc.emitLine({ id: prompts()[0].id, result: { stopReason: "end_turn" } });
  await sleep(30);
  assert.equal(h.events.some((e) => e.type === "turn.completed"), false, "held while the subagent is listed");
  h.proc.emitLine(notified("sub1", "run-sub1"));
  h.proc.emitLine(chunk("SUB1-REPORT"));
  h.proc.emitLine(cost(reportOrigin("run-sub1")));
  h.proc.emitLine(tasksFrame([]));
  await waitFor(() => h.events.some((e) => e.type === "turn.completed"), "held prompt completed");
  const report = h.events.filter((e) => e.type === "message.assistant" && e.claude_background_continuation === true).at(-1);
  assert.ok(report, "the report is the held prompt's continuation");
  assert.deepEqual(report.claude_task_tool_use_ids, ["toolu-sub1"]);
  const answer = h.events.find((e) => e.type === "message.assistant" && e.claude_background_continuation !== true);
  assert.equal(answer?.claude_task_tool_use_ids, undefined, "the prompt's own answer names no task");
  h.session.stop();
});

// Case Design (P362) follow-up, adapter: a held prompt whose turn receives several task reports.
async function heldPrompt(h, tasks) {
  const prompts = () => h.proc.requests.filter((r) => r.method === "session/prompt");
  const tasksFrame = (list) => sdk({ type: "system", subtype: "background_tasks_changed", tasks: list });
  h.session.send("question while the subagents run", { messageId: "msg-held-multi" });
  await waitFor(() => prompts().length === 1, "prompt dispatched");
  for (const [taskId, runId, seen = true] of tasks) if (seen) h.proc.emitLine(started(taskId, runId));
  h.proc.emitLine(tasksFrame(tasks.map(([taskId]) => ({ task_id: taskId, task_type: "local_agent", description: taskId }))));
  h.proc.emitLine(chunk("ANSWER"));
  h.proc.emitLine(cost({ kind: "human" }));
  h.proc.emitLine({ id: prompts()[0].id, result: { stopReason: "end_turn" } });
  await sleep(30);
  assert.equal(h.events.some((e) => e.type === "turn.completed"), false, "held while the subagents are listed");
  return { done: async () => {
    h.proc.emitLine(tasksFrame([]));
    await waitFor(() => h.events.some((e) => e.type === "turn.completed"), "held prompt completed");
  } };
}
const continuation = (h, text) => h.events.filter((e) => e.type === "message.assistant" &&
  e.claude_background_continuation === true && e.text?.includes(text)).at(-1);

test("adapter: two reports folded into one held turn each name only their own task (U-MULTI-H)", async () => {
  const h = await startSession();
  const turn = await heldPrompt(h, [["subx", "run-subx"], ["suby", "run-suby"]]);
  h.proc.emitLine(notified("subx", "run-subx"));
  h.proc.emitLine(chunk("SUBX-REPORT"));
  h.proc.emitLine(cost(reportOrigin("run-subx")));
  // Y's notification arrives while X's report cycle is still open; its own cycle still names it.
  h.proc.emitLine(notified("suby", "run-suby"));
  h.proc.emitLine(chunk("SUBY-REPORT"));
  h.proc.emitLine(cost(reportOrigin("run-suby")));
  await turn.done();
  assert.deepEqual(continuation(h, "SUBX-REPORT")?.claude_task_tool_use_ids, ["toolu-subx"]);
  assert.deepEqual(continuation(h, "SUBY-REPORT")?.claude_task_tool_use_ids, ["toolu-suby"], "not the cumulative set");
  h.session.stop();
});

test("adapter: one continuation reporting both tasks together names both (requirement 3)", async () => {
  const h = await startSession();
  const turn = await heldPrompt(h, [["subx", "run-subx"], ["suby", "run-suby"]]);
  h.proc.emitLine(notified("subx", "run-subx"));
  h.proc.emitLine(notified("suby", "run-suby"));
  h.proc.emitLine(chunk("BOTH-REPORT"));
  h.proc.emitLine(cost(reportOrigin("run-subx")));
  await turn.done();
  assert.deepEqual([...continuation(h, "BOTH-REPORT").claude_task_tool_use_ids].sort(), ["toolu-subx", "toolu-suby"]);
  h.session.stop();
});

test("adapter: after a Host restart, a held turn's report of a task this process never saw start names it (U-RST-H)", async () => {
  const h = await startSession("p360-restart-held");
  const turn = await heldPrompt(h, [["t9", "run-t9", false]]);
  h.proc.emitLine(notified("t9", "run-t9"));
  h.proc.emitLine(chunk("T9-REPORT"));
  h.proc.emitLine(cost(reportOrigin("run-t9")));
  await turn.done();
  assert.deepEqual(continuation(h, "T9-REPORT")?.claude_task_tool_use_ids, ["toolu-t9"]);
  h.session.stop();
});

test("adapter: inside Y's still-open prompt, X's subagent output and X's report are sourced continuations (U-OPEN)", async () => {
  const h = await startSession();
  const prompts = () => h.proc.requests.filter((r) => r.method === "session/prompt");
  const childUpdate = (childId, u) => ({ method: "session/update", params: { sessionId: childId, update: u } });
  const announce = (childId) => update({ sessionUpdate: "subagent_update", sessionId: childId, title: childId });
  const tasksFrame = (list) => sdk({ type: "system", subtype: "background_tasks_changed",
    tasks: list.map((id) => ({ task_id: id, task_type: "local_agent", description: id })) });
  // Chat X's prompt starts a listed background subagent; it is held until Y's message hands it off (P348 (a)).
  h.session.send("X starts a subagent", { messageId: "msg-x-open", sourceUserEventId: "$x-open" });
  await waitFor(() => prompts().length === 1, "X prompt dispatched");
  h.proc.emitLine(started("subx", "run-subx"));
  h.proc.emitLine(announce("child-x"));
  h.proc.emitLine(tasksFrame(["subx"]));
  h.proc.emitLine(chunk("MH X started."));
  h.proc.emitLine(cost({ kind: "human" }));
  h.proc.emitLine({ id: prompts()[0].id, result: { stopReason: "end_turn" } });
  await sleep(30);
  // Chat Y's prompt hands X's turn off, starts its own subagent and stays open (no response yet) while both run.
  h.session.send("Y starts a subagent", { messageId: "msg-y-open", sourceUserEventId: "$y-open" });
  await waitFor(() => prompts().length === 2, "Y prompt dispatched");
  await waitFor(() => h.events.filter((e) => e.type === "turn.completed").length === 1, "X handed off");
  h.proc.emitLine(started("suby", "run-suby"));
  h.proc.emitLine(tasksFrame(["subx", "suby"]));
  h.proc.emitLine(announce("child-y"));
  h.proc.emitLine(chunk("MH Y started."));
  h.proc.emitLine(cost({ kind: "human" }));
  await sleep(20);
  // X's subagent output streams inside Y's open prompt, then X's task notification and the report cycle.
  h.proc.emitLine(childUpdate("child-x", { sessionUpdate: "agent_message_chunk", messageId: "msg_childx1", content: { type: "text", text: "SUB-X-CHILD" } }));
  h.proc.emitLine(notified("subx", "run-subx"));
  h.proc.emitLine(chunk("X finished."));
  h.proc.emitLine(cost(reportOrigin("run-subx")));
  // Y's own subagent: its output and report stay Y's ordinary output.
  h.proc.emitLine(childUpdate("child-y", { sessionUpdate: "agent_message_chunk", messageId: "msg_childy1", content: { type: "text", text: "SUB-Y-CHILD" } }));
  h.proc.emitLine(notified("suby", "run-suby"));
  h.proc.emitLine(chunk("Y finished."));
  h.proc.emitLine(cost(reportOrigin("run-suby")));
  h.proc.emitLine(tasksFrame([]));
  h.proc.emitLine({ id: prompts().at(-1).id, result: { stopReason: "end_turn" } });
  await waitFor(() => h.events.filter((e) => e.type === "turn.completed").length === 2, "Y prompt completed");
  const message = (text) => h.events.filter((e) => e.type === "message.assistant" && e.text?.includes(text)).at(-1);
  for (const text of ["SUB-X-CHILD", "X finished."]) {
    assert.equal(message(text)?.claude_background_continuation, true, `${text} is held`);
    assert.deepEqual(message(text)?.claude_task_tool_use_ids, ["toolu-subx"], `${text} names X's task`);
  }
  for (const text of ["MH Y started.", "SUB-Y-CHILD", "Y finished."]) {
    assert.notEqual(message(text)?.claude_background_continuation, true, `${text} stays Y's own output`);
    assert.equal(message(text)?.claude_task_tool_use_ids, undefined);
  }
  h.session.stop();
});

// ---- Telegram bridge with the mock Telegram adapter (never the real Telegram service) ----

const MARKER = "oysterun_provider_complete_message_notification_v1";
let seq = 0;
const userRow = (eventId, text) => ({ seq: ++seq, matrix_event_id: eventId, role: "user", text, semantic_type: "message.user" });
const assistantRow = (text, source, turn, extra = {}) => ({
  seq: ++seq, matrix_event_id: `$a-${seq}`, role: "assistant", text, semantic_type: "message.assistant",
  lifecycle: "provider_response_committed", semantic_lifecycle: "provider_response_committed",
  source_user_event_id: source, provider_turn_id: turn, provider_completion_marker: MARKER,
  provider_completion_state: "pending_turn_completion", ...extra,
});
const completionRow = (source, turn, extra = {}) => ({
  seq: ++seq, matrix_event_id: `$c-${seq}`, role: "control-status", text: "Provider turn completed.",
  semantic_type: "session_lifecycle", lifecycle: "completed", source_user_event_id: source, provider_turn_id: turn,
  provider_completion_turn_id: turn, provider_completion_marker: MARKER, provider_completion_state: "turn_completed",
  provider_completion_status: "completed", provider_completion_success: true, ...extra,
});
const own = (turn, sources) => ({ provider_turn_id: turn, provider_completion_turn_id: turn, claude_initiated: true,
  ...(sources ? { claude_task_source_user_event_ids: sources } : {}) });

function bridgeHarness(messages, store) {
  const adapter = new TelegramMockAdapter();
  const binding = { host_session_id: "p360-tg-session", host_agent_id: "p360-tg-agent",
    matrix_room_id: "!p360:oysterun.local", matrix_user_id: "@p360:oysterun.local" };
  const session = { id: binding.host_session_id, agentId: binding.host_agent_id, cwd: process.cwd(), provider: "claude",
    alive: true, telegramConfig: { enabled: true, sendToolMessages: false, botToken: "p360-token", allowedUsers: ["."] } };
  const manager = createTelegramBridgeManager({
    adapter, autoStartPolling: false, transactionStore: store,
    setTimeoutFn: (callback, delayMs) => ({ callback, delayMs }),
    clearTimeoutFn: (timer) => { if (timer) timer.cleared = true; },
    getSession: () => session, getBinding: () => binding,
    readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
    readTranscriptMessagesAfter: async ({ afterSeq }) => {
      const page = messages.filter((m) => m.seq > afterSeq).slice(0, 50);
      return { messages: page, sync: { next_after_seq: page.length ? page.at(-1).seq : afterSeq,
        latest_seq: messages.length ? messages.at(-1).seq : afterSeq, has_more: false } };
    },
    // Each Telegram message is committed as its own Matrix user event.
    commitMatrixUserMessage: async ({ clientRequestId }) => ({
      event_id: `$tg-${clientRequestId}`, txn_id: `txn-${clientRequestId}`, matrix_user_id: binding.matrix_user_id }),
    deliverMatrixUserEvent: async () => ({ delivered: true }),
    logger: { log() {}, info() {}, warn() {} },
  });
  return { adapter, manager, session };
}

const ownSends = (adapter) => adapter.getSentMessages().filter((o) => o.kind === "claude_initiated_message")
  .map((o) => [o.chat_id, o.text]);

async function telegramPrompt(h, messages, chatId, updateId) {
  h.adapter.queueMessage({ updateId, chatId, text: `job from ${chatId}`, fromId: "owner" });
  await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
  const source = [...h.manager.listeners.get(h.session.id).promptOriginRoutes.keys()].at(-1);
  messages.push(userRow(source, `job from ${chatId}`), assistantRow("started", source, `turn-${updateId}`),
    completionRow(source, `turn-${updateId}`));
  await h.manager.flushOutboundTranscript(h.session.id);
  return source;
}

test("bridge: reports go to each distinct Telegram chat of their sources, none for the web Chat, never another chat", async () => {
  seq = 0;
  const messages = [];
  // The real persisted Telegram state store (a task-owned temp file), so the restart reads what was written.
  const store = new TelegramMediaTransactionStore({ filePath: join(testRoot, "telegram-transactions.json") });
  const h = bridgeHarness(messages, store);
  await h.manager.ensureSession(h.session, "p360_test");
  const x = await telegramPrompt(h, messages, "chat-x", 1);
  const y = await telegramPrompt(h, messages, "chat-y", 2);
  messages.push(userRow("$web-1", "job from the web Chat"));
  const base = ownSends(h.adapter).length;
  assert.equal(base, 0);

  // A web-started task in a Session with Telegram history: no Telegram send.
  messages.push(assistantRow("WEB-JOB done", null, "own-web", own("own-web")), completionRow(null, "own-web", own("own-web", ["$web-1"])));
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.deepEqual(ownSends(h.adapter), []);

  // Started from X, Y spoke last: the report goes to X only.
  messages.push(assistantRow("X-JOB done", null, "own-x", own("own-x")), completionRow(null, "own-x", own("own-x", [x])));
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.deepEqual(ownSends(h.adapter), [["chat-x", "X-JOB done"]]);

  // One report for X, Y and web tasks: X and Y once each.
  messages.push(assistantRow("ALL done", null, "own-all", own("own-all")),
    completionRow(null, "own-all", own("own-all", [x, y, "$web-1", x])));
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.deepEqual(ownSends(h.adapter).slice(1), [["chat-x", "ALL done"], ["chat-y", "ALL done"]]);

  // A schedule / wake-up / loop fire (no source) and an unknown source: nothing.
  messages.push(assistantRow("CRON-FIRED", null, "own-cron", own("own-cron")), completionRow(null, "own-cron", own("own-cron")));
  messages.push(assistantRow("UNKNOWN", null, "own-unknown", own("own-unknown")),
    completionRow(null, "own-unknown", own("own-unknown", ["$never-seen"])));
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.equal(ownSends(h.adapter).length, 3);

  // Host restart: a new bridge restores the prompt routes and still sends X's report to X.
  const r = bridgeHarness(messages, store);
  await r.manager.ensureSession(r.session, "p360_restart");
  messages.push(assistantRow("X-LATE done", null, "own-x2", own("own-x2")), completionRow(null, "own-x2", own("own-x2", [x])));
  await r.manager.flushOutboundTranscript(r.session.id);
  assert.deepEqual(ownSends(r.adapter), [["chat-x", "X-LATE done"]]);
  const persisted = store.getSession(h.session.id);
  assert.equal("last_origin_route" in persisted, false);
  assert.deepEqual(persisted.prompt_origin_routes.map((route) => route.chat_id), ["chat-x", "chat-y"]);
});

test("bridge: the prompt-to-chat map keeps the newest 200 Telegram prompts; a source dropped from it sends nothing", async () => {
  seq = 0;
  const messages = [];
  const store = new TelegramMediaTransactionStore({ filePath: join(testRoot, "telegram-transactions-limit.json") });
  const h = bridgeHarness(messages, store);
  await h.manager.ensureSession(h.session, "p360_limit");
  const x = await telegramPrompt(h, messages, "chat-x", 1);
  // 200 newer Telegram prompts from chat Y (same route identity, persisted), then a bridge restart restores them.
  const persisted = store.getSession(h.session.id);
  const [xRoute] = persisted.prompt_origin_routes;
  const newer = Array.from({ length: 200 }, (_, i) => ({ ...xRoute, chat_id: "chat-y", update_id: 1000 + i,
    source_user_event_id: `$tg-newer-${i}`, client_request_id: `newer-${i}` }));
  store.putSession(h.session.id, { ...persisted, prompt_origin_routes: [xRoute, ...newer] });
  const r = bridgeHarness(messages, store);
  await r.manager.ensureSession(r.session, "p360_limit_restart");
  const routes = r.manager.listeners.get(r.session.id).promptOriginRoutes;
  assert.equal(routes.size, 200, "bounded to the newest 200");
  assert.equal(routes.has(x), false, "the oldest prompt (chat X) was dropped");
  messages.push(assistantRow("X-OLD done", null, "own-old", own("own-old")), completionRow(null, "own-old", own("own-old", [x])));
  await r.manager.flushOutboundTranscript(r.session.id);
  assert.deepEqual(ownSends(r.adapter), [], "an unknown (dropped) source sends nothing; no other chat is used");
  messages.push(assistantRow("Y-NEW done", null, "own-new", own("own-new")),
    completionRow(null, "own-new", own("own-new", ["$tg-newer-199"])));
  await r.manager.flushOutboundTranscript(r.session.id);
  assert.deepEqual(ownSends(r.adapter), [["chat-y", "Y-NEW done"]]);
});

// A Telegram prompt whose turn is built by `rows(source)` (assistant rows and its completion).
async function telegramTurnWith(h, messages, chatId, updateId, rows) {
  h.adapter.queueMessage({ updateId, chatId, text: `prompt from ${chatId}`, fromId: "owner" });
  await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
  const source = [...h.manager.listeners.get(h.session.id).promptOriginRoutes.keys()].at(-1);
  messages.push(userRow(source, `prompt from ${chatId}`), ...rows(source));
  await h.manager.flushOutboundTranscript(h.session.id);
  return source;
}
const sends = (adapter) => adapter.getSentMessages().filter((o) => o.operation !== "sendChatAction")
  .map((o) => [o.chat_id, o.kind, o.text]);
const held = (sources) => ({ claude_background_continuation: true,
  ...(sources ? { claude_task_source_user_event_ids: sources } : {}) });

test("bridge: a report folded into a newer prompt's turn (hand-off) goes by its task's source", async () => {
  seq = 0;
  const messages = [];
  const h = bridgeHarness(messages, null);
  await h.manager.ensureSession(h.session, "p360_handoff");
  // Chat X starts a subagent (its turn completes at the hand-off).
  const x = await telegramTurnWith(h, messages, "chat-x", 1, (src) => [assistantRow("X started", src, "t-x"), completionRow(src, "t-x")]);
  // Chat Y talks at once; its turn is held and then carries X's subagent report.
  await telegramTurnWith(h, messages, "chat-y", 2, (src) => [assistantRow("Y-ANSWER", src, "t-y"),
    assistantRow("X-SUB-REPORT", src, "t-y", held([x])), completionRow(src, "t-y")]);
  assert.deepEqual(sends(h.adapter), [["chat-x", "assistant_message", "X started"], ["chat-y", "assistant_message", "Y-ANSWER"],
    ["chat-x", "claude_task_report", "X-SUB-REPORT"]], "the report goes to X only; Y gets only its own answer");

  // A web-started subagent's report folded into chat X's turn: no chat.
  messages.push(userRow("$web-h", "web prompt"));
  await telegramTurnWith(h, messages, "chat-x", 3, (src) => [assistantRow("X-ANSWER-2", src, "t-x2"),
    assistantRow("WEB-SUB-REPORT", src, "t-x2", held(["$web-h"])), completionRow(src, "t-x2")]);
  assert.deepEqual(sends(h.adapter).slice(3), [["chat-x", "assistant_message", "X-ANSWER-2"]]);

  // The turn's own prompt started the task: unchanged, the report goes to the turn's own chat.
  await telegramTurnWith(h, messages, "chat-y", 4, (src) => [assistantRow("Y-STARTED", src, "t-y2"),
    assistantRow("Y-OWN-REPORT", src, "t-y2", held([src])), completionRow(src, "t-y2")]);
  assert.deepEqual(sends(h.adapter).slice(4), [["chat-y", "assistant_message", "Y-STARTED"], ["chat-y", "assistant_message", "Y-OWN-REPORT"]]);

  // No recorded source on the continuation (today's held report of the turn's own work): unchanged.
  await telegramTurnWith(h, messages, "chat-x", 5, (src) => [assistantRow("X-3", src, "t-x3"),
    assistantRow("X-3-DONE", src, "t-x3", held(null)), completionRow(src, "t-x3")]);
  assert.deepEqual(sends(h.adapter).slice(6), [["chat-x", "assistant_message", "X-3"], ["chat-x", "assistant_message", "X-3-DONE"]]);
});

test("bridge: a web Chat turn holding a Telegram prompt's task report sends it to that chat at completion", async () => {
  seq = 0;
  const messages = [];
  const h = bridgeHarness(messages, null);
  await h.manager.ensureSession(h.session, "p360_web_turn");
  const x = await telegramTurnWith(h, messages, "chat-x", 1, (src) => [assistantRow("X started", src, "t-x"), completionRow(src, "t-x")]);
  messages.push(userRow("$web-w", "web question"), assistantRow("WEB-ANSWER", "$web-w", "t-w"),
    assistantRow("X-SUB-REPORT", "$web-w", "t-w", held([x])));
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.deepEqual(sends(h.adapter), [["chat-x", "assistant_message", "X started"]], "nothing before the turn completes");
  messages.push(completionRow("$web-w", "t-w"));
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.deepEqual(sends(h.adapter).slice(1), [["chat-x", "claude_task_report", "X-SUB-REPORT"]]);
  // A web turn holding a web task's report: nothing.
  messages.push(userRow("$web-v", "web 2"), assistantRow("WEB-2", "$web-v", "t-v"),
    assistantRow("WEB-SUB", "$web-v", "t-v", held(["$web-v"])), completionRow("$web-v", "t-v"));
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.equal(sends(h.adapter).length, 2);
});

// Case Design (P362) follow-up, bridge: each source chat gets the last continuation that reported its task, once.
test("bridge: X's report held inside Y's open-prompt turn goes to X only; Y keeps its own messages (U-OPEN)", async () => {
  seq = 0;
  const messages = [];
  const h = bridgeHarness(messages, null);
  await h.manager.ensureSession(h.session, "p360_open");
  const x = await telegramTurnWith(h, messages, "chat-x", 1, (src) => [assistantRow("MH X started.", src, "t-x"), completionRow(src, "t-x")]);
  await telegramTurnWith(h, messages, "chat-y", 2, (src) => [assistantRow("MH Y started.", src, "t-y"),
    assistantRow("SUB-X-CHILD", src, "t-y", held([x])), assistantRow("X finished.", src, "t-y", held([x])),
    assistantRow("SUB-Y-CHILD", src, "t-y"), assistantRow("Y finished.", src, "t-y"), completionRow(src, "t-y")]);
  assert.deepEqual(sends(h.adapter), [["chat-x", "assistant_message", "MH X started."], ["chat-y", "assistant_message", "MH Y started."],
    ["chat-y", "assistant_message", "SUB-Y-CHILD"], ["chat-y", "assistant_message", "Y finished."],
    ["chat-x", "claude_task_report", "X finished."]], "nothing with X's text goes to Y; X gets its last report once");
});

test("bridge: two subagents from X and Y folded into Y's turn: X gets only X's report, Y its answer and Y's report (U-MULTI-H)", async () => {
  seq = 0;
  const messages = [];
  const h = bridgeHarness(messages, null);
  await h.manager.ensureSession(h.session, "p360_multi");
  const x = await telegramTurnWith(h, messages, "chat-x", 1, (src) => [assistantRow("X started", src, "t-x"), completionRow(src, "t-x")]);
  const y = await telegramTurnWith(h, messages, "chat-y", 2, (src) => [assistantRow("Y-ANSWER", src, "t-y"),
    assistantRow("X-SUB-REPORT", src, "t-y", held([x])), assistantRow("Y-SUB-REPORT", src, "t-y", held([src])),
    completionRow(src, "t-y")]);
  assert.deepEqual(sends(h.adapter), [["chat-x", "assistant_message", "X started"], ["chat-y", "assistant_message", "Y-ANSWER"],
    ["chat-x", "claude_task_report", "X-SUB-REPORT"], ["chat-y", "assistant_message", "Y-SUB-REPORT"]],
    "X never receives Y's report; Y gets its report once, through its own route");
  // One continuation that reports both tasks together goes once to each.
  await telegramTurnWith(h, messages, "chat-y", 3, (src) => [assistantRow("Y-ANSWER-2", src, "t-y2"),
    assistantRow("BOTH-REPORT", src, "t-y2", held([x, y])), completionRow(src, "t-y2")]);
  assert.deepEqual(sends(h.adapter).slice(4), [["chat-y", "assistant_message", "Y-ANSWER-2"],
    ["chat-x", "claude_task_report", "BOTH-REPORT"], ["chat-y", "assistant_message", "BOTH-REPORT"]]);
  // A web turn holding X's and Y's reports: each chat gets its own report; the web Chat none.
  messages.push(userRow("$web-m", "web question"), assistantRow("WEB-ANSWER", "$web-m", "t-wm"),
    assistantRow("X-REPORT-W", "$web-m", "t-wm", held([x])), assistantRow("Y-REPORT-W", "$web-m", "t-wm", held([y])),
    assistantRow("WEB-OWN", "$web-m", "t-wm", held(["$web-m"])), completionRow("$web-m", "t-wm"));
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.deepEqual(sends(h.adapter).slice(7), [["chat-x", "claude_task_report", "X-REPORT-W"],
    ["chat-y", "claude_task_report", "Y-REPORT-W"]]);
});

test("bridge: repeated reports from one source: one per held turn, and only the last within a turn (U-REP-a/b)", async () => {
  seq = 0;
  const messages = [];
  const h = bridgeHarness(messages, null);
  await h.manager.ensureSession(h.session, "p360_repeat");
  const x = await telegramTurnWith(h, messages, "chat-x", 1, (src) => [assistantRow("X started", src, "t-x"), completionRow(src, "t-x")]);
  // a: two successive held turns of Y each carry a report of X's task.
  for (const [n, update] of [[1, 2], [2, 3]]) {
    await telegramTurnWith(h, messages, "chat-y", update, (src) => [assistantRow(`Y-${n}`, src, `t-y${n}`),
      assistantRow(`X-REPORT-${n}`, src, `t-y${n}`, held([x])), completionRow(src, `t-y${n}`)]);
  }
  assert.deepEqual(sends(h.adapter).slice(1), [["chat-y", "assistant_message", "Y-1"], ["chat-x", "claude_task_report", "X-REPORT-1"],
    ["chat-y", "assistant_message", "Y-2"], ["chat-x", "claude_task_report", "X-REPORT-2"]]);
  // b: two reports of X's task inside one held turn: X gets the last one, once.
  await telegramTurnWith(h, messages, "chat-y", 4, (src) => [assistantRow("Y-3", src, "t-y3"),
    assistantRow("X-REPORT-3a", src, "t-y3", held([x])), assistantRow("X-REPORT-3b", src, "t-y3", held([x])),
    completionRow(src, "t-y3")]);
  assert.deepEqual(sends(h.adapter).slice(5), [["chat-y", "assistant_message", "Y-3"], ["chat-x", "claude_task_report", "X-REPORT-3b"]]);
});

test("bridge: after a Host restart, a held turn's report of a task from X still goes to X (U-RST-H)", async () => {
  seq = 0;
  const messages = [];
  const store = new TelegramMediaTransactionStore({ filePath: join(testRoot, "telegram-transactions-held-restart.json") });
  const h = bridgeHarness(messages, store);
  await h.manager.ensureSession(h.session, "p360_held_restart");
  const x = await telegramTurnWith(h, messages, "chat-x", 1, (src) => [assistantRow("X started", src, "t-x"), completionRow(src, "t-x")]);
  const r = bridgeHarness(messages, store);
  await r.manager.ensureSession(r.session, "p360_held_restart_2");
  await telegramTurnWith(r, messages, "chat-y", 2, (src) => [assistantRow("Y-AFTER", src, "t-y"),
    assistantRow("X-REPORT-AFTER", src, "t-y", held([x])), completionRow(src, "t-y")]);
  assert.deepEqual(sends(r.adapter), [["chat-y", "assistant_message", "Y-AFTER"], ["chat-x", "claude_task_report", "X-REPORT-AFTER"]]);
});

test("bridge: an unsuccessful held turn sends no report (U-FAIL-H; P348 behavior unchanged)", async () => {
  seq = 0;
  const messages = [];
  const h = bridgeHarness(messages, null);
  await h.manager.ensureSession(h.session, "p360_fail");
  const x = await telegramTurnWith(h, messages, "chat-x", 1, (src) => [assistantRow("X started", src, "t-x"), completionRow(src, "t-x")]);
  await telegramTurnWith(h, messages, "chat-y", 2, (src) => [assistantRow("Y-ANSWER", src, "t-y"),
    assistantRow("X-REPORT", src, "t-y", held([x])),
    completionRow(src, "t-y", { provider_completion_status: "failed", provider_completion_success: false })]);
  assert.deepEqual(sends(h.adapter), [["chat-x", "assistant_message", "X started"], ["chat-y", "assistant_message", "Y-ANSWER"]]);
});

test("bridge: no Telegram chat for this Session and a schedule fire: nothing is sent", async () => {
  seq = 0;
  const messages = [assistantRow("CRON-FIRED", null, "own-q", own("own-q")), completionRow(null, "own-q", own("own-q"))];
  const h = bridgeHarness(messages, null);
  await h.manager.ensureSession(h.session, "p360_test");
  const result = await h.manager.flushOutboundTranscript(h.session.id);
  assert.equal(result.status, "telegram_outbound_not_ready");
  assert.equal(h.adapter.getSentMessages().filter((o) => o.operation !== "sendChatAction").length, 0);
});
