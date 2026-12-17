#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const inheritedConfigDir = process.env.OYSTERUN_CONFIG_DIR;
const workRoot = mkdtempSync(join(tmpdir(), "oysterun-p824-"));
process.env.OYSTERUN_CONFIG_DIR = join(workRoot, "host");
const agentFolder = join(workRoot, "agent");
mkdirSync(agentFolder, { recursive: true });

test.after(() => {
  if (inheritedConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = inheritedConfigDir;
  rmSync(workRoot, { recursive: true, force: true });
});

const {
  AgyAcpAdapter,
  AgyAssistantAssembler,
} = await import("./adapters/agy-acp-adapter.mjs");
const {
  GrokAcpAdapter,
  GrokAssistantAssembler,
} = await import("./adapters/grok-acp-adapter.mjs");

function waitForEvent(session, predicate, timeoutMs = 4_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      session.off("event", onEvent);
      reject(new Error("P824 fixture event timeout"));
    }, timeoutMs);
    const onEvent = (event) => {
      if (!predicate(event)) return;
      clearTimeout(timer);
      session.off("event", onEvent);
      resolve(event);
    };
    session.on("event", onEvent);
  });
}

function waitForExit(session, timeoutMs = 4_000) {
  if (!session.alive) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("P824 fixture exit timeout")),
      timeoutMs
    );
    session.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

// ── 1. Unit tests for AgyAssistantAssembler & GrokAssistantAssembler ────────

for (const [label, Assembler] of [
  ["AgyAssistantAssembler", AgyAssistantAssembler],
  ["GrokAssistantAssembler", GrokAssistantAssembler],
]) {
  test(`P824 unit (${label}): flushes non-whitespace text before every segment boundary`, () => {
    const boundaries = [
      { type: "tool.call", tool_call_id: "t1", name: "run" },
      { type: "tool.update", tool_call_id: "t1", status: "in_progress" },
      { type: "tool.result", tool_call_id: "t1", status: "completed" },
      { type: "control.request", request_id: "r1" },
      { type: "control.outcome", request_id: "r1" },
      { type: "runtime.error", message: "boom" },
      { type: "session.exit", code: 1 },
    ];
    const assembler = new Assembler();
    for (const boundary of boundaries) {
      const deltaOut = assembler.consume({
        type: "message.assistant",
        text: `before-${boundary.type}`,
        delta: true,
      });
      assert.equal(deltaOut.length, 1);
      assert.equal(deltaOut[0].delta, true);

      const boundaryOut = assembler.consume(boundary);
      assert.equal(boundaryOut.length, 2, `flushes before ${boundary.type}`);
      assert.deepEqual(boundaryOut[0], {
        type: "message.assistant",
        text: `before-${boundary.type}`,
      });
      assert.equal(boundaryOut[0].delta, undefined);
      assert.equal(boundaryOut[1], boundary);
    }
    assert.equal(assembler.flush(), null);
  });

  test(`P824 unit (${label}): whitespace-only & empty buffers clear without emitting empty bubbles`, () => {
    const assembler = new Assembler();
    assembler.consume({ type: "message.assistant", text: "   \n\t  ", delta: true });
    const out1 = assembler.consume({ type: "tool.call", tool_call_id: "t1" });
    assert.deepEqual(out1, [{ type: "tool.call", tool_call_id: "t1" }]);
    assert.equal(assembler.flush(), null);

    // Consecutive tool calls with no intervening text emit no assistant bubble.
    const out2 = assembler.consume({ type: "tool.call", tool_call_id: "t2" });
    assert.deepEqual(out2, [{ type: "tool.call", tool_call_id: "t2" }]);

    // Plain single-segment text flushes once at end of turn.
    assembler.consume({ type: "message.assistant", text: "Hello ", delta: true });
    assembler.consume({ type: "message.assistant", text: "world", delta: true });
    assert.deepEqual(assembler.flush(), {
      type: "message.assistant",
      text: "Hello world",
    });
    assert.equal(assembler.flush(), null);
  });
}

// ── 2. Fake agy ACP fixture for tool boundary + Stop(fully_idle:false) + invariants ──

const fakeAgyScript = join(workRoot, "fake-agy-p824.mjs");
writeFileSync(
  fakeAgyScript,
  `
import { appendFileSync } from "node:fs";
import readline from "node:readline";

const sessionId = "agy-p824-session-1";
const spoolPath = process.env.OYSTERUN_AGY_HOOK_SPOOL;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const update = (u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });
const writeHook = (record) => {
  if (spoolPath) appendFileSync(spoolPath, JSON.stringify({ conversation_id: sessionId, ...record }) + "\\n");
};

let pendingPromptId = null;

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
  }
  if (msg.method === "session/new" || msg.method === "session/resume" || msg.method === "session/load") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId, models: { availableModels: [], currentModelId: "gemini-2.5-pro" } } });
  }
  if (msg.method === "session/prompt") {
    const text = msg.params?.prompt?.[0]?.text || "";
    if (text === "TOOL_BOUNDARY") {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Part 1" } });
      update({ sessionUpdate: "tool_call", toolCallId: "tc-1", title: "run_cmd", kind: "execute", status: "in_progress" });
      update({ sessionUpdate: "tool_call_update", toolCallId: "tc-1", title: "run_cmd", status: "completed", rawOutput: { stdout: "ok" } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "   \\n  " } });
      update({ sessionUpdate: "tool_call", toolCallId: "tc-2", title: "run_cmd_2", kind: "execute", status: "in_progress" });
      update({ sessionUpdate: "tool_call_update", toolCallId: "tc-2", title: "run_cmd_2", status: "completed", rawOutput: { stdout: "ok2" } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Part 2" } });
      return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
    if (text === "STOP_HOOK_WAIT") {
      pendingPromptId = msg.id;
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Waiting 1" } });
      setTimeout(() => {
        writeHook({ event: "Stop", fully_idle: false });
      }, 30);
      setTimeout(() => {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Final" } });
        writeHook({ event: "Stop", fully_idle: true });
      }, 180);
      setTimeout(() => {
        send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } });
        pendingPromptId = null;
      }, 320);
      return;
    }
    if (text === "PLAIN_SINGLE") {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Only " } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "one bubble" } });
      return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
    if (text === "RESUME_PRE_ECHO") {
      // Simulate agy replaying prior turn before echoing current user prompt.
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "STALE_PRE_ECHO" } });
      update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "RESUME_PRE_ECHO" } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fresh reply" } });
      return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
  }
});
`
);

function createFakeAgyAdapter(extra = {}) {
  return new AgyAcpAdapter({
    command: "/fake/agy",
    spawnFn(_command, _args, options) {
      return spawn(process.execPath, [fakeAgyScript], options);
    },
    readinessTimeoutMs: 4_000,
    promptTimeoutMs: 4_000,
    ...extra,
  });
}

test("P824 agy fixture: tool boundary flushes Part 1 before tool.call, skips whitespace-only bubble, then flushes Part 2", async () => {
  const adapter = createFakeAgyAdapter({ agyHooks: false });
  const session = adapter.startSession({
    sessionId: "p824-agy-1",
    agentId: "p824-agy",
    cwd: agentFolder,
  });
  try {
    await waitForEvent(session, (e) => e.type === "session.ready");
    const observed = [];
    const onEvent = (e) => observed.push(e);
    session.on("event", onEvent);

    const done = waitForEvent(session, (e) => e.type === "turn.completed");
    session.send("TOOL_BOUNDARY");
    await done;
    session.off("event", onEvent);

    const nonDelta = observed.filter(
      (e) =>
        (e.type === "message.assistant" && e.delta !== true) ||
        e.type === "tool.call" ||
        e.type === "tool.result" ||
        e.type === "turn.completed"
    );
    assert.deepEqual(
      nonDelta.map((e) => (e.type === "message.assistant" ? `${e.type}:${e.text}` : e.type)),
      [
        "message.assistant:Part 1",
        "tool.call",
        "tool.result",
        "tool.call",
        "tool.result",
        "message.assistant:Part 2",
        "turn.completed",
      ]
    );
  } finally {
    session.stop();
    await waitForExit(session);
  }
});

test("P824 agy fixture: Stop(fully_idle:false) flushes mid-turn without turn.completed, Stop(fully_idle:true) + PromptResponse does not duplicate", async () => {
  const hookSpoolDir = join(workRoot, "agy-spools");
  const adapter = createFakeAgyAdapter({
    installHooksFn: () => ({ installed: true }),
    hookSpoolDir,
    hookPollMs: 20,
  });
  const session = adapter.startSession({
    sessionId: "p824-agy-2",
    agentId: "p824-agy",
    cwd: agentFolder,
  });
  try {
    await waitForEvent(session, (e) => e.type === "session.ready");
    const observed = [];
    let activePromptStateAtWait1 = null;
    let turnCompletedSeenAtWait1 = false;
    let wakeSeenAtWait1 = null;

    session.on("event", (e) => {
      observed.push(e);
      if (e.type === "message.assistant" && e.delta !== true && e.text === "Waiting 1") {
        activePromptStateAtWait1 = {
          present: Boolean(session.activePromptState),
          completed: session.activePromptState?.completed,
        };
        turnCompletedSeenAtWait1 = observed.some((x) => x.type === "turn.completed");
        wakeSeenAtWait1 = session.wake;
      }
    });

    const wait1Flushed = waitForEvent(
      session,
      (e) => e.type === "message.assistant" && e.delta !== true && e.text === "Waiting 1"
    );
    const done = waitForEvent(session, (e) => e.type === "turn.completed");
    session.send("STOP_HOOK_WAIT");

    await wait1Flushed;
    assert.deepEqual(activePromptStateAtWait1, { present: true, completed: false });
    assert.equal(turnCompletedSeenAtWait1, false, "turn.completed must NOT fire on Stop(fully_idle:false)");
    assert.equal(wakeSeenAtWait1, null, "background wake must NOT start during active prompt");

    await done;
    const confirmedMessages = observed.filter(
      (e) => e.type === "message.assistant" && e.delta !== true
    );
    assert.deepEqual(
      confirmedMessages.map((e) => e.text),
      ["Waiting 1", "Final"],
      "Final is emitted exactly once (not duplicated when PromptResponse arrives)"
    );
    assert.equal(
      observed.filter((e) => e.type === "turn.completed").length,
      1
    );

    // Wait one tick for prompt's .finally() to clear activePromptState.
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Background wake invariant (!activePromptState && this.wake) still works unchanged.
    session.handleHookRecord({
      conversation_id: session.providerSessionId,
      event: "PreInvocation",
      initial_num_steps: 1,
    });
    assert(session.wake, "background wake starts when no active prompt");
    session.handleHookRecord({
      conversation_id: session.providerSessionId,
      event: "Stop",
      fully_idle: true,
    });
    assert.equal(session.wake, null, "background wake finishes on Stop when no active prompt");
  } finally {
    session.stop();
    await waitForExit(session);
  }
});

test("P824 agy fixture: single-segment plain text and dropPreEcho invariants stay unchanged", async () => {
  const adapter = createFakeAgyAdapter({ agyHooks: false });
  const session = adapter.startSession({
    sessionId: "p824-agy-3",
    agentId: "p824-agy",
    cwd: agentFolder,
    resumeSessionId: "agy-p824-session-1",
  });
  try {
    await waitForEvent(session, (e) => e.type === "session.ready");
    const observed = [];
    session.on("event", (e) => observed.push(e));

    // dropPreEcho activates after a background wake already displayed an answer.
    session.shownWakeAnswers = 1;
    const done1 = waitForEvent(session, (e) => e.type === "turn.completed");
    session.send("RESUME_PRE_ECHO");
    await done1;
    assert.deepEqual(
      observed
        .filter((e) => e.type === "message.assistant" && e.delta !== true)
        .map((e) => e.text),
      ["Fresh reply"],
      "dropPreEcho still filters pre-echo chunks on resumed session"
    );

    observed.length = 0;
    const done2 = waitForEvent(session, (e) => e.type === "turn.completed");
    session.send("PLAIN_SINGLE");
    await done2;
    assert.deepEqual(
      observed
        .filter((e) => e.type === "message.assistant" && e.delta !== true)
        .map((e) => e.text),
      ["Only one bubble"]
    );
  } finally {
    session.stop();
    await waitForExit(session);
  }
});

// ── 3. Fake Grok ACP fixture for tool boundary + permission request boundary ──

const fakeGrokScript = join(workRoot, "fake-grok-p824.mjs");
writeFileSync(
  fakeGrokScript,
  `
import readline from "node:readline";

const sessionId = "grok-p824-session-1";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const update = (u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });

let pendingPromptId = null;

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [{ id: "cached_token", name: "Cached token" }],
      },
    });
  }
  if (msg.method === "authenticate") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { _meta: { authenticated: true } } });
  }
  if (msg.method === "session/new") {
    return send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId, models: { availableModels: [], currentModelId: "grok-4" } },
    });
  }
  if (msg.method === "session/prompt") {
    const text = msg.params?.prompt?.[0]?.text || "";
    if (text === "GROK_TOOL") {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Before tool" } });
      update({ sessionUpdate: "tool_call", toolCallId: "gt-1", title: "read_file", kind: "read", status: "in_progress" });
      update({ sessionUpdate: "tool_call_update", toolCallId: "gt-1", title: "read_file", status: "completed", content: [{ type: "content", content: { type: "text", text: "file-data" } }] });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "After tool" } });
      return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
    if (text === "GROK_PERMISSION") {
      pendingPromptId = msg.id;
      update({ sessionUpdate: "tool_call", toolCallId: "gp-1", title: "write_file", kind: "edit", status: "in_progress" });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Need approval" } });
      send({
        jsonrpc: "2.0",
        id: "perm-1",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "gp-1", title: "write_file" },
          options: [
            { optionId: "allow-edits-session", name: "Allow", kind: "allow_always" },
            { optionId: "reject-once", name: "Reject", kind: "reject_once" },
          ],
        },
      });
      return;
    }
  }
  if (msg.id === "perm-1" && msg.result && pendingPromptId !== null) {
    update({ sessionUpdate: "tool_call_update", toolCallId: "gp-1", title: "write_file", status: "completed" });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Approved and done" } });
    send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } });
    pendingPromptId = null;
  }
});
`
);

const supportedGrokVersion = Object.freeze({
  status: "supported",
  supported: true,
  update_required: false,
  version: "1.0.25",
  minimum_version: "1.0.25",
  notice: null,
});

function createFakeGrokAdapter(label) {
  return new GrokAcpAdapter({
    command: "/fake/grok",
    leaderSocket: join(workRoot, `p824-grok-${label}.sock`),
    versionProbe: () => supportedGrokVersion,
    spawnFn(_command, _args, options) {
      return spawn(process.execPath, [fakeGrokScript], options);
    },
    readinessTimeoutMs: 4_000,
    promptTimeoutMs: 4_000,
  });
}

test("P824 grok fixture: tool boundary flushes Before tool before tool.call, then flushes After tool", async () => {
  const adapter = createFakeGrokAdapter("tool");
  const session = adapter.startSession({
    sessionId: "p824-grok-1",
    agentId: "p824-grok",
    cwd: agentFolder,
  });
  try {
    await waitForEvent(session, (e) => e.type === "session.ready");
    const observed = [];
    session.on("event", (e) => observed.push(e));

    const done = waitForEvent(session, (e) => e.type === "turn.completed");
    session.send("GROK_TOOL");
    await done;

    const nonDelta = observed.filter(
      (e) =>
        (e.type === "message.assistant" && e.delta !== true) ||
        e.type === "tool.call" ||
        e.type === "tool.result" ||
        e.type === "turn.completed"
    );
    assert.deepEqual(
      nonDelta.map((e) => (e.type === "message.assistant" ? `${e.type}:${e.text}` : e.type)),
      [
        "message.assistant:Before tool",
        "tool.call",
        "tool.result",
        "message.assistant:After tool",
        "turn.completed",
      ]
    );
  } finally {
    session.stop();
    await waitForExit(session);
  }
});

test("P824 grok fixture: session/request_permission flushes Need approval before control.request", async () => {
  const adapter = createFakeGrokAdapter("perm");
  const session = adapter.startSession({
    sessionId: "p824-grok-2",
    agentId: "p824-grok",
    cwd: agentFolder,
    approvalPolicy: "on-request",
  });
  try {
    await waitForEvent(session, (e) => e.type === "session.ready");
    const observed = [];
    session.on("event", (e) => observed.push(e));

    const permReq = waitForEvent(session, (e) => e.type === "control.request");
    const done = waitForEvent(session, (e) => e.type === "turn.completed");
    session.send("GROK_PERMISSION");

    const controlEvent = await permReq;
    const beforeApproval = observed.filter(
      (e) =>
        (e.type === "message.assistant" && e.delta !== true) ||
        e.type === "tool.call" ||
        e.type === "control.request"
    );
    assert.deepEqual(
      beforeApproval.map((e) => (e.type === "message.assistant" ? `${e.type}:${e.text}` : e.type)),
      ["tool.call", "message.assistant:Need approval", "control.request"]
    );

    assert.equal(
      session.respondToControl({ request_id: controlEvent.request_id, allow: true }),
      true
    );
    await done;

    const allConfirmed = observed
      .filter((e) => e.type === "message.assistant" && e.delta !== true)
      .map((e) => e.text);
    assert.deepEqual(allConfirmed, ["Need approval", "Approved and done"]);
  } finally {
    session.stop();
    await waitForExit(session);
  }
});
