import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P348 R2/R3 in the Claude adapter, replayed from real bridge 0.93.0 traces (test-fixtures/p348, built from the
// 20261017 background experiment and the 20261016 option-B spike probes) at 1/100 of the recorded time:
// - a prompt's completion waits while Claude Code lists background work; the later report is that turn's
//   continuation (never "Claude-initiated") and the one completion comes after the cycle that leaves no work;
// - output with no prompt open is Claude's own turn: tagged, grouped, and always ended (cost marker, or the quiet
//   window for a cycle without an assistant message); cron and wake-up turns are such turns;
// - session/load replay is never a turn; a message waits for Claude's own turn and for background commands or
//   Monitors, not for subagents (hand-off).

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p348-own-"));
mkdirSync(join(testRoot, "config"), { recursive: true });
mkdirSync(join(testRoot, "workspace"), { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = join(testRoot, "config");
process.env.OYSTERUN_CLAUDE_ACP_TRACE = "0";

const { ClaudeCodeAdapter, CLAUDE_RAW_SDK_MESSAGE_FILTER, CLAUDE_QUIET_END_MS } = await import(
  "./adapters/claude-code-adapter.mjs"
);
const { runSchedulerAcpProviderCommand } = await import("./scheduler-acp-provider-runner.mjs");

const SCALE = 0.01;
const QUIET_MS = Math.round(CLAUDE_QUIET_END_MS * SCALE);
const PROVIDER_SESSION = "p348-provider-session";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fixture = (label) =>
  JSON.parse(readFileSync(new URL(`./test-fixtures/p348/${label}.json`, import.meta.url), "utf8"));

function fakeProc({ onLoad, onPrompt } = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr.setEncoding = () => {};
  proc.requests = [];
  proc.responses = [];
  proc.emitLine = (message) => proc.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  proc.stdin = {
    writable: true,
    write(chunk) {
      const message = JSON.parse(String(chunk));
      if (!("method" in message)) {
        proc.responses.push(message);
        return;
      }
      proc.requests.push(message);
      if (!Object.prototype.hasOwnProperty.call(message, "id")) return;
      setTimeout(async () => {
        if (message.method === "initialize") {
          proc.emitLine({ id: message.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        } else if (message.method === "session/new") {
          proc.emitLine({ id: message.id, result: { sessionId: PROVIDER_SESSION, configOptions: [] } });
        } else if (message.method === "session/load") {
          await onLoad?.(proc);
          proc.emitLine({ id: message.id, result: { configOptions: [] } });
        } else if (message.method === "session/prompt") {
          onPrompt?.(proc, message);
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

async function startSession({ resumeSessionId = null, onLoad } = {}) {
  const proc = fakeProc({ onLoad });
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p348-fake-claude-agent-acp", runner_source: "p348_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p348_fixture" },
    initializeTimeoutMs: 1000, sessionTimeoutMs: 5000, readinessTimeoutMs: 8000,
    claudeQuietEndMs: QUIET_MS,
    spawnFn: () => proc,
  });
  const session = adapter.startSession({ sessionId: `p348-${Math.random().toString(16).slice(2, 8)}`,
    cwd: join(testRoot, "workspace"), agentId: "p348-agent", resumeSessionId });
  const events = [];
  session.on("event", (event) => events.push({ ...event, at: Date.now() }));
  await session.waitUntilReady();
  return { session, proc, events };
}

const updateFrame = (update) => ({ method: "session/update", params: { sessionId: PROVIDER_SESSION, update } });
function frameFor(record) {
  if (record.in === "session/update") return updateFrame(record.update);
  if (record.in === "_claude/sdkMessage") {
    return { method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION, message: record.message } };
  }
  if (record.in === "session/request_permission") {
    return { id: `perm-${record.id}-${Math.random().toString(16).slice(2, 8)}`, method: "session/request_permission",
      params: { ...record.params, sessionId: PROVIDER_SESSION } };
  }
  return null;
}

async function waitFor(predicate, label, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  assert.fail(`timed out: ${label}`);
}

// Replays a fixture after readiness. Prompts are sent at their recorded time; a prompt response answers the Host
// request that carries the same prompt (the adapter may hold a message back, R3.4).
async function replay(label, { records = fixture(label).records, beforePrompt } = {}) {
  const h = await startSession();
  const promptOrder = [];
  let last = records.find((record) => record.out === "session/prompt")?.t ?? 0;
  let started = false;
  for (const record of records) {
    if (record.out === "session/load") continue;
    if (!started && record.out !== "session/prompt") continue;
    started = true;
    await sleep(Math.max(0, (record.t - last) * 1000 * SCALE));
    last = record.t;
    if (record.out === "session/prompt") {
      await beforePrompt?.(h, record);
      promptOrder.push(record.id);
      h.session.send(record.text, { messageId: `msg-${record.id}` });
      continue;
    }
    if (record.in === "prompt_response") {
      const index = promptOrder.indexOf(record.id);
      await waitFor(() => h.proc.requests.filter((r) => r.method === "session/prompt").length > index,
        `${label} prompt ${record.id} dispatched`);
      const hostRequest = h.proc.requests.filter((r) => r.method === "session/prompt")[index];
      h.proc.emitLine({ id: hostRequest.id, result: record.result ?? { stopReason: "end_turn" } });
      continue;
    }
    const frame = frameFor(record);
    if (frame) h.proc.emitLine(frame);
  }
  await sleep(QUIET_MS * 3);
  return h;
}

const completions = (events) => events.filter((event) => event.type === "turn.completed");
const finalTexts = (events, predicate = () => true) =>
  events.filter((event) => event.type === "message.assistant" && event.delta !== true && predicate(event))
    .map((event) => event.text);
const indexOfText = (events, needle) =>
  events.findIndex((event) => event.type === "message.assistant" && event.delta !== true && event.text.includes(needle));

test.after(() => rmSync(testRoot, { recursive: true, force: true }));

test("the Host asks the bridge for exactly the task frames it uses, on session/new and session/load", async () => {
  const fresh = await startSession();
  const newRequest = fresh.proc.requests.find((r) => r.method === "session/new");
  assert.deepEqual(newRequest.params._meta.claudeCode.emitRawSDKMessages, CLAUDE_RAW_SDK_MESSAGE_FILTER);
  // Part 2 needs the task list; Part 3 (the panel) adds the task start and a subagent's progress; P360 adds the
  // task notification (a report cycle names its run); P427 adds result frames for background usage.
  assert.deepEqual(CLAUDE_RAW_SDK_MESSAGE_FILTER.map((filter) => [filter.type, filter.subtype]),
    [["system", "api_retry"], ["system", "background_tasks_changed"], ["system", "task_started"], ["system", "task_progress"],
      ["system", "task_notification"], ["result", undefined]]);
  const resumed = await startSession({ resumeSessionId: "p348-earlier" });
  const loadRequest = resumed.proc.requests.find((r) => r.method === "session/load");
  assert.deepEqual(loadRequest.params._meta, newRequest.params._meta);
  fresh.session.stop();
  resumed.session.stop();
});

test("background Bash (A2m): one turn, completion only after Claude's report; nothing is Claude-initiated", async () => {
  const { events, session } = await replay("A2m_093");
  const done = completions(events);
  assert.equal(done.length, 2, JSON.stringify(done));
  const report = indexOfText(events, "BGA-REPORTED");
  assert.ok(report > indexOfText(events, "OK, started in the background"), "report after the start reply");
  assert.ok(events.indexOf(done[0]) > report, "the first prompt completes after the background report");
  assert.equal(events.filter((event) => event.claude_initiated).length, 0);
  const reportEvent = events[report];
  assert.equal(reportEvent.claude_background_continuation, true);
  assert.ok(events.some((event) => event.subtype === "claude.turn_awaiting_background_work"));
  const work = events.filter((event) => event.subtype === "claude.background_work");
  const states = work.map((event) => event.payload.still_working).filter((value, index, all) => index === 0 || all[index - 1] !== value);
  // P466: the notice when Claude begins replying comes before the job starts.
  assert.deepEqual(states, [false, true, false]);
  const started = work.find((event) => event.payload.still_working);
  assert.equal(started.payload.blocks_next_message, false, "P388: background work does not block the next message");
  assert.equal(started.payload.tasks[0].task_type, "local_bash");
  session.stop();
});

test("two jobs (A2J): the interim report is saved without completing; one completion at the end", async () => {
  const { events, session } = await replay("A2J_093");
  const [first] = completions(events);
  const texts = finalTexts(events);
  const allDone = texts.findIndex((text) => text.includes("ALL-DONE"));
  assert.ok(allDone >= 0, JSON.stringify(texts));
  const interim = texts.slice(0, allDone).filter((text) => /JOB-A|BGA|A-REPORT/i.test(text));
  assert.ok(interim.length > 0, `an interim report exists: ${JSON.stringify(texts)}`);
  assert.ok(events.indexOf(first) > indexOfText(events, "ALL-DONE"), "completion only after the last report");
  assert.equal(events.filter((event) => event.claude_initiated).length, 0);
  session.stop();
});

test("Monitor (AM) and killed job (SK): completion only when the list is empty and the last cycle ended", async () => {
  for (const label of ["AM_093", "SK_093"]) {
    const { events, session } = await replay(label);
    const [first] = completions(events);
    const lastBeforeQ2 = events.slice(0, events.indexOf(first)).filter((event) => event.type === "message.assistant" &&
      event.delta !== true).at(-1);
    assert.equal(lastBeforeQ2?.claude_background_continuation, true, `${label}: the report is the continuation`);
    const emptied = events.findIndex((event) => event.subtype === "claude.background_work" && !event.payload.still_working);
    assert.ok(emptied >= 0 && events.indexOf(first) > emptied, `${label}: completion after the list emptied`);
    assert.equal(events.filter((event) => event.claude_initiated).length, 0, label);
    session.stop();
  }
});

test("background subagent (AS): the bridge holds the prompt; one completion at its response, no queue block", async () => {
  const { events, session } = await replay("AS_093");
  const [first] = completions(events);
  assert.ok(events.indexOf(first) > indexOfText(events, "SUB-REPORTED"));
  const work = events.find((event) => event.subtype === "claude.background_work" && event.payload.still_working);
  assert.equal(work.payload.tasks[0].task_type, "local_agent");
  assert.equal(work.payload.blocks_next_message, false, "only a subagent: the next message is not held back");
  assert.equal(events.filter((event) => event.claude_initiated).length, 0);
  session.stop();
});

test("subagent hand-off: a message sent while only a subagent runs completes the waiting turn and goes out", async () => {
  const records = fixture("AS_093").records;
  const cut = records.findIndex((record) => record.in === "session/update" && record.update.sessionUpdate === "tool_call" &&
    record.update?._meta?.claudeCode?.toolName === "Bash");
  const h = await replay("AS_093", { records: records.slice(0, cut) });
  assert.equal(completions(h.events).length, 0, "held for the subagent");
  h.session.send("p348 hand-off question", { messageId: "msg-handoff" });
  await waitFor(() => h.proc.requests.filter((r) => r.method === "session/prompt").length === 2, "hand-off dispatch");
  const [first] = completions(h.events);
  // The bridge has not answered the held prompt yet; it settles it when the next prompt arrives.
  assert.equal(first.stop_reason, "handed_off_to_next_message");
  assert.equal(first.status, "completed");
  const dispatchedAt = h.proc.requests.filter((r) => r.method === "session/prompt")[1];
  assert.ok(dispatchedAt, "the next prompt went out while the subagent still runs");
  h.session.stop();
});

test("cron and wake-up (SC2): each firing is Claude's own turn, tagged, ended and grouped like a prompt", async () => {
  const { events, session } = await replay("SC2_093");
  const own = events.filter((event) => event.claude_initiated);
  const ownDone = completions(own);
  const ids = [...new Set(own.map((event) => event.claude_initiated_turn_id))];
  assert.equal(ownDone.length, ids.length, "every Claude-initiated turn ends");
  for (const marker of ["CRON-FIRED", "WAKE-FIRED"]) {
    const index = own.findIndex((event) => event.type === "message.assistant" && event.delta !== true &&
      event.text.includes(marker));
    assert.ok(index >= 0, `${marker} is a Claude-initiated message`);
    const turn = own[index].claude_initiated_turn_id;
    const done = ownDone.find((event) => event.claude_initiated_turn_id === turn);
    assert.equal(done.status, "completed");
    assert.equal(done.stop_reason, "result");
    assert.equal(done.claude_initiated_origin, null, `${marker}: cron and wake-up carry no origin`);
  }
  // The scheduling prompt itself completes at its response: schedules are not background work.
  const promptDone = completions(events).filter((event) => !event.claude_initiated);
  assert.ok(promptDone.length >= 1);
  const cronIndex = events.findIndex((event) => event.claude_initiated && event.type === "message.assistant" &&
    event.text?.includes("CRON-FIRED"));
  assert.ok(events.indexOf(promptDone[0]) < cronIndex);
  assert.ok(!events.some((event) => event.subtype === "claude.background_work" && event.payload.still_working));
  session.stop();
});

test("desync probe (R1): cron, peer, wake-up and task-notification turns all end; prompt output is never tagged", async () => {
  const { events, session } = await replay("R1_desync093");
  const own = events.filter((event) => event.claude_initiated);
  const ids = new Set(own.map((event) => event.claude_initiated_turn_id));
  assert.ok(ids.size >= 4, `Claude-initiated turns: ${ids.size}`);
  assert.equal(completions(own).length, ids.size, "every Claude-initiated turn ends");
  for (const marker of ["CRON-FIRED", "INJECT-PONG", "WAKE-FIRED"]) {
    assert.ok(own.some((event) => event.type === "message.assistant" && event.text?.includes(marker)), marker);
  }
  for (const marker of ["END-Q1", "END-Q2", "END-Q3", "END-Q4"]) {
    const index = indexOfText(events, marker);
    if (index >= 0) assert.notEqual(events[index].claude_initiated, true, `${marker} belongs to its prompt`);
  }
  session.stop();
});

test("a message sent during Claude's own turn waits until that turn ends (R2 owner-during)", async () => {
  const { events, proc, session } = await replay("R2_owner_during093");
  const handled = indexOfText(events, "BG-HANDLED");
  assert.equal(events[handled].claude_initiated, true, "the tail of Claude's turn stays in Claude's turn");
  const ownDone = completions(events).find((event) => event.claude_initiated);
  assert.ok(ownDone && events.indexOf(ownDone) > handled);
  const q3 = indexOfText(events, "15 END-Q3");
  assert.notEqual(events[q3].claude_initiated, true, "Q3's answer belongs to Q3");
  assert.ok(events.indexOf(ownDone) < q3, "Claude's own turn ended before Q3 ran");
  assert.ok(events.some((event) => event.subtype === "turn.queue_wait" || event.subtype === "claude.background_work") ||
    proc.requests.filter((r) => r.method === "session/prompt").length === 3);
  session.stop();
});

test("session/load replay (SL2) is never a turn and never tagged; the next prompt is normal", async () => {
  const records = fixture("SL2_093").records;
  const replayRecords = records.filter((record) => record.t < records.find((r) => r.out === "session/prompt").t);
  const h = await startSession({
    resumeSessionId: "p348-lost-session",
    onLoad: async (proc) => {
      for (const record of replayRecords) {
        const frame = frameFor(record);
        if (frame) proc.emitLine(frame);
      }
    },
  });
  const beforePrompt = h.events.length;
  assert.equal(h.events.filter((event) => event.claude_initiated).length, 0, "replay is not Claude's own turn");
  assert.equal(completions(h.events).length, 0);
  const promptRecords = records.filter((record) => record.t >= records.find((r) => r.out === "session/prompt").t);
  h.session.send(promptRecords[0].text, { messageId: "msg-sl2" });
  await waitFor(() => h.proc.requests.some((r) => r.method === "session/prompt"), "SL2 prompt");
  const promptRequest = h.proc.requests.find((r) => r.method === "session/prompt");
  for (const record of promptRecords.slice(1)) {
    if (record.in === "prompt_response") h.proc.emitLine({ id: promptRequest.id, result: record.result });
    else if (frameFor(record)) h.proc.emitLine(frameFor(record));
  }
  await waitFor(() => completions(h.events).length === 1, "SL2 completion");
  assert.equal(h.events.slice(beforePrompt).filter((event) => event.claude_initiated).length, 0);
  h.session.stop();
});

test("a Claude cycle without an assistant message ends after the quiet window", async () => {
  const h = await startSession();
  h.proc.emitLine(updateFrame({ sessionUpdate: "tool_call", toolCallId: "toolu_p348_quiet", status: "pending",
    title: "Read", kind: "read", rawInput: {}, _meta: { claudeCode: { toolName: "Read" } } }));
  h.proc.emitLine(updateFrame({ sessionUpdate: "tool_call_update", toolCallId: "toolu_p348_quiet", status: "completed",
    _meta: { claudeCode: { toolName: "Read" } } }));
  await sleep(QUIET_MS / 3);
  assert.equal(completions(h.events).length, 0, "not before the quiet window");
  await waitFor(() => completions(h.events).length === 1, "quiet end", QUIET_MS * 4);
  const [done] = completions(h.events);
  assert.equal(done.claude_initiated, true);
  assert.equal(done.stop_reason, "quiet");
  h.session.stop();
});

test("P388 queue rule: idle background commands, Monitors and subagents do not block", async () => {
  for (const task_type of ["local_bash", "local_agent"]) {
    const h = await startSession();
    h.proc.emitLine({ method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION,
      message: { type: "system", subtype: "background_tasks_changed", tasks: [{task_id:"task",task_type}] } } });
    assert.equal(h.session.blocksNextMessage(), false);
    h.session.send("p388 next message", {messageId:"next"});
    await waitFor(() => h.proc.requests.some(r=>r.method === "session/prompt"), "nonblocking dispatch");
    h.session.stop();
  }
});

test("the list is per process: exit completes a turn that waited for background work", async () => {
  const h = await startSession();
  h.session.send("p348 start a job", { messageId: "msg-exit" });
  await waitFor(() => h.proc.requests.some((r) => r.method === "session/prompt"), "exit prompt");
  const prompt = h.proc.requests.find((r) => r.method === "session/prompt");
  h.proc.emitLine({ method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION,
    message: { type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1", task_type: "local_bash" }] } } });
  h.proc.emitLine(updateFrame({ sessionUpdate: "agent_message_chunk", messageId: "msg_p348_exit",
    content: { type: "text", text: "OK, started." } }));
  h.proc.emitLine(updateFrame({ sessionUpdate: "usage_update", cost: { amount: 0.01, currency: "USD" }, used: 1, size: 2 }));
  h.proc.emitLine({ id: prompt.id, result: { stopReason: "end_turn" } });
  await sleep(20);
  assert.equal(completions(h.events).length, 0, "waiting for the job");
  h.session.stop();
  await waitFor(() => completions(h.events).length === 1, "completed at exit");
  assert.ok(h.events.findIndex((event) => event.type === "turn.completed") <
    h.events.findIndex((event) => event.type === "session.exit"));
});

// P348 R3.5: a Scheduler run whose prompt starts background work records its result after the work ends, within
// the Scheduler's existing time limit.
function schedulerAdapter(onPrompt) {
  return () => new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p348-fake-claude-agent-acp", runner_source: "p348_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p348_fixture" },
    initializeTimeoutMs: 1000, sessionTimeoutMs: 5000, readinessTimeoutMs: 8000,
    claudeQuietEndMs: QUIET_MS,
    spawnFn: () => fakeProc({ onPrompt }),
  });
}

function replaySegment(label) {
  return (proc, request) => {
    const { records } = fixture(label);
    const start = records.findIndex((record) => record.out === "session/prompt");
    const end = records.findIndex((record, index) => index > start && record.out === "session/prompt");
    const segment = records.slice(start + 1, end < 0 ? records.length : end);
    let last = records[start].t;
    (async () => {
      for (const record of segment) {
        await sleep(Math.max(0, (record.t - last) * 1000 * SCALE));
        last = record.t;
        if (record.in === "prompt_response") proc.emitLine({ id: request.id, result: record.result });
        else if (frameFor(record)) proc.emitLine(frameFor(record));
      }
    })();
  };
}

test("Scheduler run with background work records Claude's report as the run result", async () => {
  const startedAt = Date.now();
  const result = await runSchedulerAcpProviderCommand({
    runtime: { provider: "claude", model: "sonnet", permissionMode: "default" },
    cwd: join(testRoot, "workspace"), prompt: "p348 scheduler background job", messageId: "p348-scheduler",
    adapterFactory: schedulerAdapter(replaySegment("A2m_093")), timeoutMs: 20000,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.stdout, /OK, started in the background/);
  assert.match(result.stdout, /BGA-REPORTED JOB-A-OUTPUT-42/, "the result includes the report after the job ended");
  assert.ok(Date.now() - startedAt >= (124.9 - 0.98) * 1000 * SCALE, "the run waited for the background job");
});

test("Scheduler run whose background work never ends stops at the Scheduler time limit", async () => {
  const result = await runSchedulerAcpProviderCommand({
    runtime: { provider: "claude", model: "sonnet", permissionMode: "default" },
    cwd: join(testRoot, "workspace"), prompt: "p348 scheduler endless job", messageId: "p348-scheduler-endless",
    adapterFactory: schedulerAdapter((proc, request) => {
      proc.emitLine({ method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION,
        message: { type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "m1", task_type: "local_bash" }] } } });
      proc.emitLine(updateFrame({ sessionUpdate: "agent_message_chunk", messageId: "msg_p348_endless",
        content: { type: "text", text: "Watching." } }));
      proc.emitLine(updateFrame({ sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.01, currency: "USD" } }));
      proc.emitLine({ id: request.id, result: { stopReason: "end_turn" } });
    }),
    timeoutMs: 400,
  });
  assert.equal(result.ok, false);
  assert.equal(result.lifecycle_state, "timed_out");
  assert.match(result.stdout, /Watching\./);
});

// P348 R3.4 through the SessionManager outbox: a background command holds the next message; with only a subagent
// left the waiting turn hands over and the next message goes out; Claude's own turn never touches the outbox.
const { SessionManager } = await import("./session-manager.mjs");

async function managedSession() {
  const proc = fakeProc();
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p348-fake-claude-agent-acp", runner_source: "p348_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p348_fixture" },
    initializeTimeoutMs: 1000, sessionTimeoutMs: 5000, readinessTimeoutMs: 8000, claudeQuietEndMs: QUIET_MS,
    spawnFn: () => proc,
  });
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter,
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
  });
  const session = manager.start({ agentId: "p348-managed", cwd: join(testRoot, "workspace"), provider: "claude",
    sessionId: `p348-managed-${Math.random().toString(16).slice(2, 8)}`, model: "sonnet", permissionMode: "default" });
  const events = [];
  session.on("event", (event) => events.push(event));
  await session.waitUntilReady();
  const prompts = () => proc.requests.filter((r) => r.method === "session/prompt");
  const tasks = (list) => proc.emitLine({ method: "_claude/sdkMessage", params: { sessionId: PROVIDER_SESSION,
    message: { type: "system", subtype: "background_tasks_changed", tasks: list } } });
  const cycle = (text, origin = { kind: "human" }) => {
    proc.emitLine(updateFrame({ sessionUpdate: "agent_message_chunk", messageId: `msg_${Math.random().toString(16).slice(2)}`,
      content: { type: "text", text } }));
    proc.emitLine(updateFrame({ sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.01, currency: "USD" },
      _meta: { "_claude/origin": origin } }));
  };
  return { manager, session, proc, events, prompts, tasks, cycle };
}

for (const kind of ["command", "monitor", "subagent", "mixed"]) test(`P388 SessionManager: ${kind} hand-off completes fan-out before next prompt, without canceling work`, async () => {
  const m = await managedSession();
  const order=[]; let release;
  m.manager.completeClaudeHandOff=async()=>{
    assert.equal(completions(m.events).length,1,"earlier completion emitted first");
    order.push("notification");await new Promise(resolve=>{release=resolve;});
    order.push("telegram");order.push("callback");
  };
  m.manager.sendToSession(m.session.id,"owner","Owner","start background work");
  await waitFor(()=>m.prompts().length===1,"first prompt");
  const tasks=[{task_id:"job",task_type:kind === "subagent"?"local_agent":"local_bash",description:kind}];
  if(kind === "mixed")tasks.push({task_id:"agent",task_type:"local_agent"});
  m.tasks(tasks);m.cycle("Started in background.");
  if(kind !== "subagent")m.proc.emitLine({id:m.prompts()[0].id,result:{stopReason:"end_turn"}});
  await sleep(20);
  m.manager.sendToSession(m.session.id,"owner","Owner","answer now");
  await waitFor(()=>Boolean(release),"completion fan-out");
  assert.equal(m.prompts().length,1,"provider dispatch waits for completion delivery");
  assert.equal(m.session.backgroundTasks.length,tasks.length,"background work remains active");
  release();await waitFor(()=>m.prompts().length===2,"new prompt without background wait");
  order.push("new prompt");assert.deepEqual(order,["notification","telegram","callback","new prompt"]);
  assert.equal(m.proc.requests.some(r=>r.method==='session/cancel'),false);
  if (kind === "command" || kind === "monitor") {
    m.cycle("Next answer.");
    m.proc.emitLine({id:m.prompts()[1].id,result:{stopReason:"end_turn"}});
    await waitFor(()=>completions(m.events).length===2,"new answer completes without inherited wait");
    assert.equal(m.session.activePromptState,null);
    assert.equal(m.session.backgroundTasks.length,1);
    m.tasks([]);m.cycle("LATER REPORT",{kind:"task-notification"});
    await waitFor(()=>completions(m.events).some(e=>e.claude_initiated),"later own-turn report");
    assert.equal(m.session.handedOffBackgroundTasks.size,0,"detached task ids are pruned when no longer active");
  }
  await m.manager.killSession(m.session.id);
});

test("SessionManager: only a subagent left -> the waiting turn hands over and the next message goes out", async () => {
  const m = await managedSession();
  m.manager.sendToSession(m.session.id, "owner", "Owner", "p348 start a subagent");
  await waitFor(() => m.prompts().length === 1, "first prompt");
  m.tasks([{ task_id: "a1", task_type: "local_agent", description: "subagent" }]);
  m.cycle("OK, the subagent is running.");
  await sleep(20);
  assert.equal(completions(m.events).length, 0, "the bridge still holds the first prompt");
  m.manager.sendToSession(m.session.id, "owner", "Owner", "p348 question while the subagent runs");
  await waitFor(() => m.prompts().length === 2, "second prompt goes out at once");
  const [handedOff] = completions(m.events);
  assert.equal(handedOff.stop_reason, "handed_off_to_next_message");
  await m.manager.killSession(m.session.id);
});

test("SessionManager: Claude's own turn is not an outbox message and holds the next message until it ends", async () => {
  const m = await managedSession();
  m.proc.emitLine(updateFrame({ sessionUpdate: "agent_message_chunk", messageId: "msg_p348_own",
    content: { type: "text", text: "CRON-FIRED" } }));
  await sleep(10);
  assert.equal(m.manager.getActiveOutboxMessage(m.session), null);
  m.manager.sendToSession(m.session.id, "owner", "Owner", "p348 message during Claude's own turn");
  await sleep(50);
  assert.equal(m.prompts().length, 0, "waits for Claude's own turn");
  m.proc.emitLine(updateFrame({ sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.01, currency: "USD" } }));
  await waitFor(() => m.prompts().length === 1, "sent after Claude's own turn ended");
  const own = completions(m.events).find((event) => event.claude_initiated);
  assert.ok(own, "Claude's own turn completed first");
  assert.equal(own.claude_initiated_unsaved_reason, "no_matrix_room_or_user_message",
    "without a Matrix room the turn is not bound (the Host resolver supplies it in production)");
  await m.manager.killSession(m.session.id);
});

test("Stop ends a turn that waits for background work and Claude's own turn; the Session takes messages again", async () => {
  const m = await managedSession();
  m.manager.sendToSession(m.session.id, "owner", "Owner", "p348 start a job, then stop");
  await waitFor(() => m.prompts().length === 1, "first prompt");
  m.tasks([{ task_id: "b1", task_type: "local_bash", description: "job" }]);
  m.cycle("OK, started.");
  m.proc.emitLine({ id: m.prompts()[0].id, result: { stopReason: "end_turn" } });
  await sleep(20);
  const result = await m.manager.interruptSession(m.session.id);
  assert.equal(result.accepted, true, JSON.stringify(result));
  await waitFor(() => completions(m.events).some((event) => event.status === "interrupted"), "waiting turn interrupted");
  m.tasks([]);
  m.manager.sendToSession(m.session.id, "owner", "Owner", "p348 after stop");
  await waitFor(() => m.prompts().length === 2, "next message goes out after Stop");
  m.proc.emitLine({ id: m.prompts()[1].id, result: { stopReason: "end_turn" } });
  await sleep(20);
  // Claude's own turn: Stop cancels its cycle and ends it.
  m.proc.emitLine(updateFrame({ sessionUpdate: "agent_message_chunk", messageId: "msg_p348_own_stop",
    content: { type: "text", text: "Working on my own." } }));
  await sleep(10);
  const own = await m.manager.interruptSession(m.session.id);
  assert.equal(own.accepted, true, JSON.stringify(own));
  assert.ok(m.proc.requests.some((r) => r.method === "session/cancel"), "the running cycle is cancelled");
  await waitFor(() => completions(m.events).some((event) => event.claude_initiated && event.status === "interrupted"),
    "own turn interrupted");
  await m.manager.killSession(m.session.id);
});


test("P388 entire local hand-off is capped at 5s; late effects continue despite continuous background output", async () => {
  const m = await managedSession();
  let release; let completed = false;
  m.manager.completeClaudeHandOff = async () => {
    await new Promise(resolve => { release = resolve; });
    completed = true;
  };
  m.manager.sendToSession(m.session.id, "owner", "Owner", "start background");
  await waitFor(() => m.prompts().length === 1, "first prompt");
  m.tasks([{task_id:"job",task_type:"local_bash"}]);
  m.cycle("Started.");
  m.proc.emitLine({id:m.prompts()[0].id,result:{stopReason:"end_turn"}});
  await sleep(20);
  const start = Date.now();
  m.manager.sendToSession(m.session.id,"owner","Owner","answer now");
  const writer = setInterval(() => m.tasks([{task_id:"job",task_type:"local_bash",description:`output ${Date.now()}`}]), 20);
  try {
    await waitFor(() => m.prompts().length === 2, "bounded next prompt", 6500);
    assert.ok(Date.now() - start >= 4900);
    assert.ok(Date.now() - start < 6000);
    assert.equal(completed, false);
    release(); await waitFor(() => completed, "late delivery completes");
    assert.equal(m.prompts().length, 2);
  } finally { clearInterval(writer); await m.manager.killSession(m.session.id); }
});


test("P388 stalled completion delivery does not hold the next prompt; effects complete later", async () => {
  const { completeClaudeHandOff } = await import("./claude-handoff-completion.mjs");
  const m = await managedSession();
  const order=[]; let releaseNotification; let releaseTelegram;
  const notification = new Promise(resolve => { releaseNotification=()=>{order.push("notification-done");resolve();}; });
  let telegramDone;
  m.manager.completeClaudeHandOff = async (_session, handoff) => {
    const writes=Promise.resolve().then(()=>{
      order.push("committed");
      handoff.effects.push(Promise.resolve().then(()=>{
        order.push("notification-start"); void notification;
        order.push("callback-start");
      }));
    });
    await completeClaudeHandOff({writes:[writes], handoff, sessionId:m.session.id, telegram:{
      listeners:new Map([[m.session.id,{binding:{}}]]),
      readLatestCommittedSeq:async()=>({latest_committed_seq:42}),
      flushOutboundTranscript:(_id,options)=>{
        assert.deepEqual(options,{waitForIdle:true,throughSeq:42});order.push("telegram-start");
        telegramDone=new Promise(resolve=>{releaseTelegram=()=>{order.push("telegram-done");resolve();};});
        return telegramDone;
      },
    }});
  };
  m.manager.sendToSession(m.session.id,"owner","Owner","start background");
  await waitFor(()=>m.prompts().length===1,"first prompt");
  m.tasks([{task_id:"job",task_type:"local_bash"}]);m.cycle("Started.");
  m.proc.emitLine({id:m.prompts()[0].id,result:{stopReason:"end_turn"}});await sleep(20);
  const start=Date.now();m.manager.sendToSession(m.session.id,"owner","Owner","answer now");
  await waitFor(()=>m.prompts().length===2,"prompt despite stalled deliveries",1000);
  order.push("next-prompt");assert.ok(Date.now()-start<1000);
  assert.deepEqual(order,["committed","notification-start","callback-start","telegram-start","next-prompt"]);
  releaseNotification();releaseTelegram();await Promise.all([notification,telegramDone]);
  assert.deepEqual(order.slice(-2),["notification-done","telegram-done"]);
  await m.manager.killSession(m.session.id);
});
