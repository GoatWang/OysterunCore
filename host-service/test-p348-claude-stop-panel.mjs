import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P348 R4 in the Claude adapter (real bridge 0.93.0 traces, test-fixtures/p348):
// - the panel's rows (type, description, start, read-only detail) come from the task list, task_started,
//   task_progress and the starting tool call's input; stopped rows stay about 6 s;
// - × stops only that task without a Claude turn: a subagent through its child session (session/cancel with the
//   child id; the Host declares the subagents capability with perTaskStopAffordance off), a command or Monitor by
//   ending exactly its shell among this Session's runner descendants;
// - Stop stops the turn, every subagent, command and Monitor (not schedules), and the Session takes the next
//   message at once;
// - a child session's traffic belongs to the Session (it opens Claude's own turn when no prompt is open).

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p348-stop-"));
mkdirSync(join(testRoot, "config"), { recursive: true });
mkdirSync(join(testRoot, "workspace"), { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = join(testRoot, "config");
process.env.OYSTERUN_CLAUDE_ACP_TRACE = "0";

const {
  ClaudeCodeAdapter,
  CLAUDE_CLIENT_CAPABILITIES,
  CLAUDE_RAW_SDK_MESSAGE_FILTER,
  CLAUDE_STOPPED_TASK_LINGER_MS,
} = await import("./adapters/claude-code-adapter.mjs");
const { SessionManager } = await import("./session-manager.mjs");

const PROVIDER_SESSION = "p348-provider-session";
const RUNNER_PID = 41000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fixture = (label) =>
  JSON.parse(readFileSync(new URL(`./test-fixtures/p348/${label}.json`, import.meta.url), "utf8"));

function fakeProc() {
  const proc = new EventEmitter();
  proc.pid = RUNNER_PID;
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
          proc.emitLine({ id: message.id, result: {} });
        }
      }, 1);
    },
    end() { this.writable = false; },
  };
  proc.kill = (signal = "SIGTERM") => {
    if (proc.exited) return;
    proc.exited = true;
    queueMicrotask(() => proc.emit("exit", null, signal));
  };
  return proc;
}

function makeAdapter(proc, { processTable = () => "", kills = [] } = {}) {
  return new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p348-fake-claude-agent-acp", runner_source: "p348_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p348_fixture" },
    initializeTimeoutMs: 1000, sessionTimeoutMs: 5000, readinessTimeoutMs: 8000,
    claudeQuietEndMs: 300, claudeStopReactionMs: 40,
    processTableFn: processTable,
    killFn: (pid) => kills.push(pid),
    spawnFn: () => proc,
  });
}

async function startSession(options = {}) {
  const proc = fakeProc();
  const kills = [];
  const adapter = makeAdapter(proc, { ...options, kills });
  const session = adapter.startSession({ sessionId: `p348-stop-${Math.random().toString(16).slice(2, 8)}`,
    cwd: join(testRoot, "workspace"), agentId: "p348-agent" });
  const events = [];
  session.on("event", (event) => events.push(event));
  await session.waitUntilReady();
  return { session, proc, events, kills };
}

const frameFor = (record) => record.in === "session/update"
  ? { method: "session/update", params: { sessionId: PROVIDER_SESSION, update: record.update } }
  : record.in === "_claude/sdkMessage"
  ? { method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION, message: record.message } }
  : null;
const updateFrame = (update, sessionId = PROVIDER_SESSION) => ({ method: "session/update", params: { sessionId, update } });
const tasksFrame = (tasks) => ({ method: "_claude/sdkMessage",
  params: { sessionId: PROVIDER_SESSION, message: { type: "system", subtype: "background_tasks_changed", tasks } } });

// Feeds a fixture's first prompt segment up to the first moment the given number of tasks is listed.
async function feedUntilTasks(h, label, count) {
  const records = fixture(label).records;
  const start = records.findIndex((record) => record.out === "session/prompt");
  h.session.send(records[start].text, { messageId: `msg-${label}` });
  await sleep(10);
  let listed = false;
  for (const record of records.slice(start + 1)) {
    if (record.in === "prompt_response" || record.out) break;
    // Once enough tasks are listed, deliver only their start/progress frames, then stop.
    if (listed && !["task_started", "task_progress"].includes(record.message?.subtype)) {
      if (record.in === "session/update" || record.message?.subtype === "background_tasks_changed") break;
      continue;
    }
    const frame = frameFor(record);
    if (frame) h.proc.emitLine(frame);
    if (record.message?.subtype === "background_tasks_changed" && record.message.tasks.length >= count) listed = true;
  }
  await sleep(10);
  return records;
}

async function waitFor(predicate, label, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  assert.fail(`timed out: ${label}`);
}

test.after(() => rmSync(testRoot, { recursive: true, force: true }));

test("initialize declares the subagents capability; sessions opt into the task frames with perTaskStopAffordance off", async () => {
  const h = await startSession();
  const init = h.proc.requests.find((r) => r.method === "initialize");
  assert.deepEqual(init.params.clientCapabilities, CLAUDE_CLIENT_CAPABILITIES);
  assert.deepEqual(init.params.clientCapabilities.subagents, {});
  const created = h.proc.requests.find((r) => r.method === "session/new");
  // P760: Oysterun also passes Claude's workspaceTrust start option for the Session folder.
  assert.deepEqual(created.params._meta.claudeCode.options, { perTaskStopAffordance: false, extraArgs: { chrome: null },
    workspaceTrust: { accepted: true, directory: realpathSync(join(testRoot, "workspace")) } });
  assert.deepEqual(created.params._meta.claudeCode.emitRawSDKMessages.map((f) => f.subtype),
    ["api_retry", "background_tasks_changed", "task_started", "task_progress", "task_notification", undefined]);
  assert.deepEqual(CLAUDE_RAW_SDK_MESSAGE_FILTER, created.params._meta.claudeCode.emitRawSDKMessages);
  h.session.stop();
});

// P625: Claude in Chrome on every new and resumed Claude Session (the Scheduler uses the same adapter).
test("P625: session/new and session/load both pass --chrome to the Claude CLI", async () => {
  const fresh = await startSession();
  const created = fresh.proc.requests.find((r) => r.method === "session/new");
  assert.deepEqual(created.params._meta.claudeCode.options.extraArgs, { chrome: null });
  fresh.session.stop();
  const proc = fakeProc();
  const resumed = makeAdapter(proc).startSession({
    sessionId: "p625-resumed",
    cwd: join(testRoot, "workspace"),
    agentId: "p348-agent",
    resumeSessionId: "p625-provider-session",
  });
  await resumed.waitUntilReady();
  const loaded = proc.requests.find((r) => r.method === "session/load");
  assert.equal(loaded.params.sessionId, "p625-provider-session");
  // P760: Oysterun also passes Claude's workspaceTrust start option for the Session folder.
  assert.deepEqual(loaded.params._meta.claudeCode.options, { perTaskStopAffordance: false, extraArgs: { chrome: null },
    workspaceTrust: { accepted: true, directory: realpathSync(join(testRoot, "workspace")) } });
  assert.equal(proc.requests.some((r) => r.method === "session/new"), false);
  resumed.stop();
});

test("rows from real traces: commands (A2J), Monitor (AM), subagent with progress (AS)", async () => {
  const a2j = await startSession();
  await feedUntilTasks(a2j, "A2J_093", 2);
  let work = a2j.session.getClaudeBackgroundWork();
  assert.equal(work.tasks.length, 2);
  for (const row of work.tasks) {
    assert.equal(row.kind, "command");
    assert.equal(row.status, "running");
    assert.match(row.detail.command, /sleep|python3/);
    assert.ok(row.started_at && row.description);
  }
  assert.equal(work.still_working, true);
  assert.equal(work.blocks_next_message, false);
  a2j.session.stop();

  const am = await startSession();
  await feedUntilTasks(am, "AM_093", 1);
  work = am.session.getClaudeBackgroundWork();
  const monitor = work.tasks.find((row) => row.kind === "monitor");
  assert.ok(monitor, JSON.stringify(work.tasks));
  assert.ok(monitor.detail.command, "the Monitor row shows the command it watches");
  am.session.stop();

  const as = await startSession();
  await feedUntilTasks(as, "AS_093", 1);
  work = as.session.getClaudeBackgroundWork();
  const agent = work.tasks.find((row) => row.kind === "agent");
  assert.ok(agent, JSON.stringify(work.tasks));
  assert.equal(agent.detail.subagent_type, "general-purpose");
  assert.ok(agent.detail.task && agent.detail.task.length > 20, "the task Claude gave the subagent (Agent prompt)");
  assert.equal(work.blocks_next_message, false, "a subagent does not hold the next message");
  as.session.stop();
});

test("a subagent's progress fills the row: tool uses and what it does now", async () => {
  const h = await startSession();
  h.proc.emitLine(updateFrame({ sessionUpdate: "tool_call", toolCallId: "toolu_agent", status: "pending", title: "Task",
    rawInput: { subagent_type: "Explore", description: "Check the docs", prompt: "Compare docs/api with the routes." },
    _meta: { claudeCode: { toolName: "Agent" } } }));
  h.proc.emitLine(tasksFrame([{ task_id: "a1", task_type: "local_agent", description: "Check the docs" }]));
  h.proc.emitLine({ method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION, message: { type: "system",
    subtype: "task_started", task_id: "a1", tool_use_id: "toolu_agent", task_type: "local_agent", subagent_type: "Explore" } } });
  h.proc.emitLine({ method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION, message: { type: "system",
    subtype: "task_progress", task_id: "a1", description: "Reading host-service/routes.mjs", usage: { tool_uses: 7 },
    last_tool_name: "Read" } } });
  await sleep(10);
  const [row] = h.session.getClaudeBackgroundWork().tasks;
  assert.deepEqual(row.detail, { subagent_type: "Explore", tool_uses: 7, current: "Reading host-service/routes.mjs",
    task: "Compare docs/api with the routes." });
  h.session.stop();
});

test("× on a subagent cancels only its child session; the row stays stopped about 6 s", async () => {
  const h = await startSession();
  h.proc.emitLine(tasksFrame([{ task_id: "a1", task_type: "local_agent", description: "A" },
    { task_id: "a2", task_type: "local_agent", description: "B" }]));
  await sleep(10);
  const result = h.session.stopBackgroundTask("a1");
  assert.deepEqual(result, { stopped: true, task_id: "a1", kind: "agent" });
  const cancels = h.proc.requests.filter((r) => r.method === "session/cancel");
  assert.deepEqual(cancels.map((r) => r.params.sessionId), ["a1"], "only the child session, never the parent");
  let work = h.session.getClaudeBackgroundWork();
  assert.deepEqual(work.tasks.map((row) => [row.task_id, row.status]), [["a1", "stopped"], ["a2", "running"]],
    "the stopped row keeps its place");
  h.proc.emitLine(tasksFrame([{ task_id: "a2", task_type: "local_agent", description: "B" }]));
  await sleep(10);
  work = h.session.getClaudeBackgroundWork();
  assert.deepEqual(work.tasks.map((row) => [row.task_id, row.status]), [["a1", "stopped"], ["a2", "running"]],
    "the stopped row keeps its place");
  work = h.session.getClaudeBackgroundWork(Date.now() + CLAUDE_STOPPED_TASK_LINGER_MS + 100);
  assert.deepEqual(work.tasks.map((row) => row.task_id), ["a2"], "the stopped row leaves after about 6 s");
  assert.equal(h.session.stopBackgroundTask("a1").stopped, false, "already stopped");
  h.session.stop();
});

// A ps table: the runner (41000) -> Claude CLI (41001) -> the shells Claude Code runs for each background task.
const quoted = (command) => `eval '${command.replace(/'/g, `'"'"'`)}'`;
const shellLine = (pid, ppid, command) =>
  `${pid} ${ppid} /bin/zsh -c source ~/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && ${quoted(command)} < /dev/null && pwd -P >| /tmp/claude-1-cwd`;
const COMMAND = `for i in $(seq 1 20); do echo "it's $i" >> out.txt; sleep 2; done`;
const MONITOR = "for i in $(seq 1 20); do echo tick-$i; sleep 2; done";
const table = () => [
  "1 0 /sbin/launchd",
  `${RUNNER_PID} 1 node claude-agent-acp`,
  `41001 ${RUNNER_PID} claude --output-format stream-json`,
  shellLine(41010, 41001, COMMAND),
  "41011 41010 sleep 2",
  shellLine(41020, 41001, MONITOR),
  "41021 41020 sleep 2",
  // The same command outside this Session's process tree is never touched.
  shellLine(52000, 1, COMMAND),
].join("\n");

async function commandAndMonitor(h) {
  h.proc.emitLine(updateFrame({ sessionUpdate: "tool_call", toolCallId: "toolu_cmd", status: "pending", title: "Terminal",
    rawInput: { command: COMMAND, run_in_background: true }, _meta: { claudeCode: { toolName: "Bash" } } }));
  h.proc.emitLine(updateFrame({ sessionUpdate: "tool_call", toolCallId: "toolu_mon", status: "pending", title: "Monitor",
    rawInput: { command: MONITOR }, _meta: { claudeCode: { toolName: "Monitor" } } }));
  h.proc.emitLine(tasksFrame([{ task_id: "b1", task_type: "local_bash", description: "Append lines" },
    { task_id: "m1", task_type: "local_bash", description: "tick counter" }]));
  for (const [id, tool] of [["b1", "toolu_cmd"], ["m1", "toolu_mon"]]) {
    h.proc.emitLine({ method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION, message: { type: "system",
      subtype: "task_started", task_id: id, tool_use_id: tool, task_type: "local_bash" } } });
  }
  await sleep(10);
}

test("× on a command or Monitor ends exactly its shell (and its children) under this Session's runner", async () => {
  const h = await startSession({ processTable: table });
  await commandAndMonitor(h);
  const rows = h.session.getClaudeBackgroundWork().tasks;
  assert.deepEqual(rows.map((row) => [row.task_id, row.kind]), [["b1", "command"], ["m1", "monitor"]]);
  assert.deepEqual(h.session.stopBackgroundTask("b1"), { stopped: true, task_id: "b1", kind: "command" });
  assert.deepEqual(h.kills.sort(), [41010, 41011], "the command's shell and its child only, never pid 52000");
  assert.equal(h.proc.requests.filter((r) => r.method === "session/cancel").length, 0, "no Claude turn involved");
  h.kills.length = 0;
  assert.equal(h.session.stopBackgroundTask("m1").kind, "monitor");
  assert.deepEqual(h.kills.sort(), [41020, 41021]);
  h.session.stop();
});

test("× refuses an ambiguous or missing process instead of guessing", async () => {
  const twins = () => `${table()}\n${shellLine(41030, 41001, COMMAND)}`;
  const h = await startSession({ processTable: twins });
  await commandAndMonitor(h);
  assert.deepEqual(h.session.stopBackgroundTask("b1"),
    { stopped: false, task_id: "b1", kind: "command", reason: "claude_background_task_process_not_found" });
  assert.deepEqual(h.kills, []);
  assert.equal(h.session.stopBackgroundTask("nope").reason, "claude_background_task_not_running");
  h.session.stop();
});

test("Stop: background commands and Monitors end, session/cancel stops the turn and subagents; a waiting turn ends", async () => {
  const h = await startSession({ processTable: table });
  h.session.send("p348 start work", { messageId: "msg-stop" });
  await waitFor(() => h.proc.requests.some((r) => r.method === "session/prompt"), "prompt");
  await commandAndMonitor(h);
  h.proc.emitLine(tasksFrame([{ task_id: "b1", task_type: "local_bash" }, { task_id: "m1", task_type: "local_bash" },
    { task_id: "a1", task_type: "local_agent" }]));
  h.proc.emitLine(updateFrame({ sessionUpdate: "agent_message_chunk", messageId: "msg_p348_s", content: { type: "text", text: "Started." } }));
  h.proc.emitLine(updateFrame({ sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.01, currency: "USD" } }));
  const prompt = h.proc.requests.find((r) => r.method === "session/prompt");
  h.proc.emitLine({ id: prompt.id, result: { stopReason: "end_turn" } });
  await sleep(10);
  assert.equal(h.events.filter((e) => e.type === "turn.completed").length, 0, "waiting for background work");
  const result = h.session.interrupt();
  assert.equal(result.accepted, true);
  assert.deepEqual(h.kills.sort(), [41010, 41011, 41020, 41021], "every command and Monitor shell");
  assert.ok(h.proc.requests.some((r) => r.method === "session/cancel" && r.params.sessionId === PROVIDER_SESSION),
    "session/cancel (stops every background subagent with perTaskStopAffordance off)");
  const done = h.events.find((e) => e.type === "turn.completed");
  assert.equal(done.status, "interrupted");
  assert.equal(h.session.getClaudeBackgroundWork().tasks.filter((row) => row.status === "stopped").length, 0,
    "Stop all leaves no stopped rows");
  h.session.stop();
});

test("Stop with only background work left releases the Session at once (SessionManager)", async () => {
  const proc = fakeProc();
  const kills = [];
  const adapter = makeAdapter(proc, { processTable: table, kills });
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), adapter, getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) } });
  const session = manager.start({ agentId: "p348-stop-managed", cwd: join(testRoot, "workspace"), provider: "claude",
    sessionId: `p348-stop-managed-${Math.random().toString(16).slice(2, 8)}`, model: "sonnet", permissionMode: "default" });
  await session.waitUntilReady();
  // A command outlives Claude's own turn (e.g. a Host restart lost the turn): only background work is listed.
  await commandAndMonitor({ proc, session });
  const result = await manager.interruptSession(session.id);
  assert.equal(result.accepted, true, JSON.stringify(result));
  assert.equal(session._deliveryState, "ready", "nothing completes a turn here, so the Session is released");
  proc.emitLine(tasksFrame([]));
  await sleep(10);
  manager.sendToSession(session.id, "owner", "Owner", "p348 after Stop all");
  await waitFor(() => proc.requests.some((r) => r.method === "session/prompt"), "next message goes straight out");
  // × through the manager reaches the Claude Session only.
  await commandAndMonitor({ proc, session });
  assert.equal(manager.stopClaudeBackgroundTask(session.id, "m1").stopped, true);
  assert.ok(manager.getClaudeBackgroundWork(session.id).tasks.some((row) => row.task_id === "m1" && row.status === "stopped"));
  await manager.killSession(session.id);
});

test("a child session's traffic belongs to the Session: inside a prompt it is the prompt's, otherwise Claude's own turn", async () => {
  const h = await startSession();
  h.proc.emitLine(updateFrame({ sessionUpdate: "subagent_update", sessionId: "a1", title: "general-purpose",
    capabilities: { cancel: {} }, state: { state: "running" } }));
  h.proc.emitLine(updateFrame({ sessionUpdate: "session_message", content: { type: "text", text: "the child's prompt" } }, "a1"));
  await sleep(10);
  assert.equal(h.events.filter((e) => e.type === "session.notice" && e.subtype === "acp_update").length, 0,
    "the child announcement and prompt are not broadcast as notices");
  h.proc.emitLine(updateFrame({ sessionUpdate: "tool_call", toolCallId: "toolu_child", status: "pending", title: "Bash",
    rawInput: { command: "sleep 1" }, _meta: { claudeCode: { toolName: "Bash" } } }, "a1"));
  await sleep(10);
  const childTool = h.events.find((e) => e.type === "tool.call");
  assert.ok(childTool, "the child's tool call is shown in the Session");
  assert.equal(childTool.claude_initiated, true, "with no prompt open it belongs to Claude's own turn");
  // Only Claude's own cost marker ends the cycle; the child's output never does.
  h.proc.emitLine(updateFrame({ sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.01, currency: "USD" } }));
  await waitFor(() => h.events.some((e) => e.type === "turn.completed" && e.claude_initiated), "own turn ends");
  h.session.stop();
});

test("other providers have no background work panel or task stop", async () => {
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), adapter: makeAdapter(fakeProc()),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) } });
  const fakeCodex = Object.assign(new EventEmitter(), { id: "codex-1", provider: "codex", alive: true });
  manager.sessions.set("codex-1", fakeCodex);
  assert.equal(manager.getClaudeBackgroundWork("codex-1"), null);
  assert.throws(() => manager.stopClaudeBackgroundTask("codex-1", "x"), /Claude Sessions only/);
});

test("HP-2 regression: a subagent's own traffic does not block the hand-off; the next message goes out at once", async () => {
  const proc = fakeProc();
  const adapter = makeAdapter(proc);
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), adapter, getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) } });
  const session = manager.start({ agentId: "p348-handoff", cwd: join(testRoot, "workspace"), provider: "claude",
    sessionId: `p348-handoff-${Math.random().toString(16).slice(2, 8)}`, model: "sonnet", permissionMode: "default" });
  await session.waitUntilReady();
  const prompts = () => proc.requests.filter((r) => r.method === "session/prompt");
  manager.sendToSession(session.id, "owner", "Owner", "p348 start two subagents");
  await waitFor(() => prompts().length === 1, "first prompt");
  for (const id of ["a1", "a2"]) {
    proc.emitLine(updateFrame({ sessionUpdate: "subagent_update", sessionId: id, title: "general-purpose", state: { state: "running" } }));
  }
  proc.emitLine(tasksFrame([{ task_id: "a1", task_type: "local_agent" }, { task_id: "a2", task_type: "local_agent" }]));
  proc.emitLine(updateFrame({ sessionUpdate: "agent_message_chunk", messageId: "msg_p348_h", content: { type: "text", text: "HP2 started." } }));
  proc.emitLine(updateFrame({ sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.01, currency: "USD" } }));
  // The subagents keep working in their child sessions while the bridge holds the first prompt.
  proc.emitLine(updateFrame({ sessionUpdate: "tool_call", toolCallId: "toolu_child_a", status: "pending", title: "Bash",
    rawInput: { command: "for i in 1 2 3; do sleep 3; done" }, _meta: { claudeCode: { toolName: "Bash" } } }, "a1"));
  await sleep(20);
  assert.equal(session.getClaudeBackgroundWork().replying, false, "Claude is working, not typing");
  const outcomes = [];
  manager.on("runtimeEvent", (_agent, event) => { if (event.type === "outbox.message") outcomes.push(event); });
  manager.sendToSession(session.id, "owner", "Owner", "p348 question while the subagents run");
  await waitFor(() => prompts().length === 2, "the question goes out at once (hand-off)");
  const firstTurn = outcomes.filter((event) => event.message?.text === "p348 start two subagents" || event.text === "p348 start two subagents");
  const firstState = manager.getOutboxMessage(session, session._outbox?.[0]?.id)?.state;
  assert.equal(firstState, "completed", "the handed-off turn completes normally (a subagent's tool call is not its output)");
  proc.emitLine(updateFrame({ sessionUpdate: "tool_call_update", toolCallId: "toolu_child_a", status: "in_progress" }, "a1"));
  await sleep(10);
  assert.equal(session.getClaudeBackgroundWork().tasks.length, 2, "the subagents still run");
  await manager.killSession(session.id);
});
