#!/usr/bin/env node

// P486 fake `opencode`: `acp` is a scripted ACP peer, `export <id>` prints a
// stored-session record and `--version` prints the version, with the shapes
// recorded from real OpenCode 1.19.5 (proposal 20261108_7 evidence,
// 2026-11-08 and 2026-11-12). It holds no provider transcript. Every received
// ACP method and the launch environment's OpenCode variables are appended to
// FAKE_OPENCODE_LOG (JSON lines). Scenario: FAKE_OPENCODE_SCENARIO.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const scenario = process.env.FAKE_OPENCODE_SCENARIO || "normal";
const logPath = process.env.FAKE_OPENCODE_LOG || null;
const statePath = process.env.FAKE_OPENCODE_STATE || null;

function log(entry) {
  if (logPath) appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
}

const command = process.argv[2];
if (command === "--version") {
  process.stdout.write(`${process.env.FAKE_OPENCODE_VERSION || "1.19.5"}\n`);
  process.exit(0);
}

function readState() {
  if (!statePath || !existsSync(statePath)) return { sessions: {} };
  return JSON.parse(readFileSync(statePath, "utf8"));
}

function writeState(state) {
  if (statePath) writeFileSync(statePath, JSON.stringify(state));
}

if (command === "export") {
  const id = process.argv[3];
  log({ export: id });
  const state = readState();
  const session = state.sessions[id];
  if (!session) {
    process.stderr.write(`Session not found: ${id}\n`);
    process.exit(1);
  }
  if (scenario === "export-mismatch") {
    for (const message of session.messages) {
      if (message.info.role === "assistant") delete message.info.tokens.cache;
    }
  }
  process.stdout.write(`${JSON.stringify({ info: { id, version: "1.19.5", tokens: {} }, messages: session.messages }, null, 2)}\n`);
  process.exit(0);
}

if (command !== "acp") {
  process.stderr.write(`unsupported fake opencode command ${command}\n`);
  process.exit(2);
}

log({
  env: {
    OPENCODE_PERMISSION: process.env.OPENCODE_PERMISSION ?? null,
    // P645: the launch permission (full permission, task denied).
    OPENCODE_CONFIG_CONTENT: process.env.OPENCODE_CONFIG_CONTENT ?? null,
    OPENCODE_DISABLE_AUTOUPDATE: process.env.OPENCODE_DISABLE_AUTOUPDATE ?? null,
    OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS: process.env.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS ?? null,
  },
});

const MODELS = [
  ["opencode/big-pickle", "OpenCode Zen/Big Pickle"],
  // Listed first by real OpenCode, rejected with a ChatGPT sign-in.
  ["openai/gpt-5.3-codex-spark", "OpenAI/GPT-5.3 Codex Spark"],
  ["openai/gpt-6-luna", "OpenAI/GPT-6 Luna"],
  ["openai/gpt-6-sol", "OpenAI/GPT-6 Sol"],
  ["openai/gpt-5.4-mini", "OpenAI/GPT-5.4 mini"],
];
// gpt-5.4-mini offers no effort; gpt-6-sol has a different list.
const EFFORTS = {
  "openai/gpt-6-luna": { options: ["none", "low", "medium", "high", "xhigh", "max", "default"], current: "none" },
  "openai/gpt-6-sol": { options: ["low", "medium", "high", "default"], current: "medium" },
};
const signedOutModels = scenario === "signed-out"
  ? new Set(["openai/gpt-5.3-codex-spark", "openai/gpt-6-luna", "openai/gpt-6-sol", "openai/gpt-5.4-mini"]) : new Set();

let buffer = "";
let sessionId = null;
// A new conversation starts with OpenCode's configured default (opencode.json `model`), else the free model.
const config = { model: process.env.FAKE_OPENCODE_CONFIGURED_MODEL || "opencode/big-pickle", effort: null, mode: "build" };
let promptCount = 0;
let pendingPrompt = null;

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
function result(id, value) {
  write({ jsonrpc: "2.0", id, result: value });
}
function error(id, code, message, data) {
  write({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });
}
function update(value) {
  write({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
}

function configOptions() {
  const options = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: config.model,
      options: MODELS.filter(([value]) => !signedOutModels.has(value)).map(([value, name]) => ({ value, name })),
    },
    {
      id: "mode",
      name: "Session Mode",
      category: "mode",
      type: "select",
      currentValue: config.mode,
      options: [{ value: "build", name: "build" }, { value: "plan", name: "plan" }],
    },
  ];
  const effort = EFFORTS[config.model];
  if (effort) {
    options.push({
      id: "effort",
      name: "Effort",
      description: "Available effort levels for this model",
      category: "thought_level",
      type: "select",
      currentValue: config.effort,
      options: effort.options.map((value) => ({ value, name: value })),
    });
  }
  return options;
}

let msgSeq = 0;
const nowMs = () => Date.now();
function nextId(prefix) {
  msgSeq += 1;
  return `${prefix}_${String(nowMs()).padStart(13, "0")}${String(msgSeq).padStart(4, "0")}`;
}

// Stores one turn the way `opencode export` returns it.
function storeTurn(sid, text, calls, extra = {}) {
  const state = readState();
  state.sessions[sid] ||= { messages: [] };
  const userId = nextId("msg");
  const created = nowMs();
  state.sessions[sid].messages.push({
    info: { role: "user", id: userId, sessionID: sid, time: { created } },
    parts: [{ type: "text", text, synthetic: extra.synthetic === true }],
  });
  const ids = [];
  for (const call of calls) {
    const id = nextId("msg");
    ids.push(id);
    state.sessions[sid].messages.push({
      info: {
        role: "assistant",
        id,
        parentID: userId,
        modelID: call.model.split("/")[1],
        providerID: call.model.split("/")[0],
        tokens: { total: call.input + call.output + call.reasoning + call.read, input: call.input, output: call.output,
          reasoning: call.reasoning, cache: { write: 0, read: call.read } },
        cost: 0,
        finish: call.finish || "stop",
        time: { created: nowMs(), ...(call.incomplete ? {} : { completed: nowMs() + 1 }) },
      },
      parts: call.parts || [{ type: "step-start" }, { type: "step-finish" }],
    });
  }
  writeState(state);
  return ids;
}

function finishPrompt(id, usage, stopReason = "end_turn") {
  update({ sessionUpdate: "usage_update", used: usage.inputTokens, size: 1050000, cost: { amount: 0, currency: "USD" } });
  result(id, { stopReason, usage, _meta: {} });
}

function handlePrompt(message) {
  promptCount += 1;
  const text = message.params.prompt.map((block) => block.text || "").join("");
  log({ prompt: text, model: config.model, effort: config.effort });
  if (scenario === "token-refresh-failed") {
    error(message.id, -32603, "Internal error: Token refresh failed: 401", { service: "session", errorName: "UnknownError" });
    return;
  }
  if (text.includes("HANG")) {
    pendingPrompt = message;
    return;
  }
  if (text.includes("WAIT")) {
    pendingPrompt = message;
    update({ sessionUpdate: "tool_call", toolCallId: "call_wait", title: "bash", kind: "execute", status: "pending", rawInput: {} });
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_wait", title: "sleep 60", kind: "execute", status: "in_progress",
      rawInput: { command: "sleep 60" } });
    return;
  }
  if (text.includes("TOOLS")) {
    // Real 1.19.5 order: pending card with cwd, in_progress with the full input, then the result.
    update({ sessionUpdate: "tool_call", toolCallId: "call_t1", title: "bash", kind: "execute", status: "pending",
      locations: [], rawInput: { cwd: "/fake/cwd" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_t1", status: "in_progress", kind: "execute", title: "echo one",
      locations: [], rawInput: { command: "echo one", cwd: "/fake/cwd" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_t1", status: "completed", kind: "execute", title: "echo one",
      content: [{ type: "content", content: { type: "text", text: "one\n" } }],
      rawOutput: { output: "one\n", metadata: { exit: 0, truncated: false } } });
    update({ sessionUpdate: "agent_message_chunk", messageId: "msg_live_tools", content: { type: "text", text: "TOOLS-OK" } });
    storeTurn(sessionId, text, [
      { model: config.model, input: 176, output: 19, reasoning: 0, read: 4736, finish: "tool-calls" },
      { model: config.model, input: 144, output: 5, reasoning: 2, read: 4864 },
    ]);
    finishPrompt(message.id, { inputTokens: 144, outputTokens: 5, thoughtTokens: 2, totalTokens: 5015, cachedReadTokens: 4864 });
    return;
  }
  if (text.includes("SUBAGENT")) {
    const childId = "ses_child_fg";
    update({ sessionUpdate: "tool_call", toolCallId: "call_sub", title: "task", kind: "think", status: "pending", rawInput: {} });
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_sub", status: "in_progress", kind: "think",
      title: "Run requested shell command", rawInput: { description: "Run requested shell command", prompt: "sleep and report", subagent_type: "general" } });
    storeTurn(childId, "sleep and report", [{ model: "openai/gpt-6-sol", input: 4000, output: 30, reasoning: 0, read: 0 }]);
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_sub", status: "completed", title: "Run requested shell command",
      content: [{ type: "content", content: { type: "text", text: `<task id="${childId}" state="completed">\n<task_result>\nsub-done\n</task_result>\n</task>` } }],
      rawOutput: { output: "sub-done", metadata: { parentSessionId: sessionId, sessionId: childId, model: { modelID: "gpt-6-sol", providerID: "openai" } } } });
    update({ sessionUpdate: "agent_message_chunk", messageId: "msg_live_sub", content: { type: "text", text: "SUB-OK" } });
    storeTurn(sessionId, text, [
      { model: config.model, input: 4896, output: 49, reasoning: 0, read: 0, finish: "tool-calls" },
      { model: config.model, input: 264, output: 20, reasoning: 0, read: 4736 },
    ]);
    finishPrompt(message.id, { inputTokens: 264, outputTokens: 20, totalTokens: 5020, cachedReadTokens: 4736 });
    return;
  }
  if (text.includes("BACKGROUND")) {
    const childId = "ses_child_bg";
    // The subagent Session exists at once; its calls are stored as it works.
    const started = readState();
    started.sessions[childId] = { messages: [{ info: { role: "user", id: nextId("msg"), sessionID: childId,
      time: { created: nowMs() } }, parts: [{ type: "text", text: "sleep 30 and report" }] }] };
    writeState(started);
    update({ sessionUpdate: "tool_call", toolCallId: "call_bg", title: "task", kind: "think", status: "pending", rawInput: {} });
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_bg", status: "in_progress", kind: "think",
      title: "Run delayed shell command", rawInput: { description: "Run delayed shell command", prompt: "sleep 30 and report", subagent_type: "general" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_bg", status: "completed", title: "Run delayed shell command",
      content: [{ type: "content", content: { type: "text", text: `<task id="${childId}" state="running">\n<summary>Background task started</summary>\n</task>` } }],
      rawOutput: { output: "started", metadata: { parentSessionId: sessionId, sessionId: childId, background: true, jobId: childId,
        model: { modelID: "gpt-6-luna", providerID: "openai" } } } });
    update({ sessionUpdate: "agent_message_chunk", messageId: "msg_live_bg", content: { type: "text", text: "STARTED" } });
    storeTurn(sessionId, text, [{ model: config.model, input: 298, output: 6, reasoning: 0, read: 4864 }]);
    finishPrompt(message.id, { inputTokens: 298, outputTokens: 6, totalTokens: 5168, cachedReadTokens: 4864 });
    const wakeDelay = Number(process.env.FAKE_OPENCODE_WAKE_DELAY_MS || 300);
    setTimeout(() => {
      const childState = readState();
      childState.sessions[childId].messages.push({ info: { role: "assistant", id: nextId("msg"), modelID: "gpt-6-luna",
        providerID: "openai", tokens: { total: 3020, input: 3000, output: 20, reasoning: 0, cache: { write: 0, read: 0 } },
        finish: "stop", time: { created: nowMs(), completed: nowMs() + 1 } }, parts: [] });
      writeState(childState);
      storeTurn(sessionId, `<task id="${childId}" state="completed">\n<summary>Background task completed</summary>\n</task>`, [
        { model: config.model, input: 300, output: 12, reasoning: 0, read: 4900 },
      ], { synthetic: true });
      const state = readState();
      const wakeId = state.sessions[sessionId].messages.at(-1).info.id;
      for (const piece of ["The background ", "command finished."]) {
        update({ sessionUpdate: "agent_message_chunk", messageId: wakeId, content: { type: "text", text: piece } });
      }
    }, wakeDelay);
    return;
  }
  update({ sessionUpdate: "agent_message_chunk", messageId: "msg_live_plain", content: { type: "text", text: `REPLY-${promptCount}` } });
  storeTurn(sessionId, text, [{ model: config.model, input: 4852, output: 5, reasoning: 0, read: 0 }]);
  finishPrompt(message.id, { inputTokens: 4852, outputTokens: 5, totalTokens: 4857 });
}

function handle(message) {
  if (message.method) log({ method: message.method, params: message.method === "session/prompt" ? undefined : message.params });
  switch (message.method) {
    case "initialize":
      result(message.id, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true, image: true },
          sessionCapabilities: { close: {}, fork: {}, list: {}, resume: {} } },
        authMethods: [{ description: "Run `opencode auth login` in the terminal", name: "Login with opencode", id: "opencode-login" }],
        agentInfo: { name: "OpenCode", version: process.env.FAKE_OPENCODE_VERSION || "1.19.5" },
      });
      return;
    case "session/new":
      sessionId = `ses_fake_${process.pid}`;
      // P650: a broken start that the Host can name (no session id returned).
      result(message.id, scenario === "no-session-id" ? { configOptions: configOptions() } : { sessionId, configOptions: configOptions() });
      return;
    case "session/resume":
      sessionId = message.params.sessionId;
      result(message.id, { configOptions: configOptions() });
      return;
    case "session/set_config_option": {
      const { configId, value } = message.params;
      if (configId === "model") {
        if (!MODELS.some(([id]) => id === value) || signedOutModels.has(value)) {
          error(message.id, -32602, `Invalid params: model not found: ${value}`, { providerId: value.split("/")[0], modelId: value });
          return;
        }
        config.model = value;
        config.effort = EFFORTS[value]?.current ?? null;
      } else if (configId === "effort") {
        if (!EFFORTS[config.model]?.options.includes(value)) {
          error(message.id, -32602, `Invalid params: effort not found: ${value}`, { effort: value });
          return;
        }
        // P650: OpenCode accepts an offered effort but reads back the model default.
        config.effort = scenario === "effort-not-applied" ? EFFORTS[config.model].current : value;
      }
      update({ sessionUpdate: "config_option_update", configOptions: configOptions() });
      result(message.id, { configOptions: configOptions() });
      return;
    }
    case "session/prompt":
      handlePrompt(message);
      return;
    case "session/cancel":
      if (pendingPrompt) {
        const pending = pendingPrompt;
        pendingPrompt = null;
        result(pending.id, { stopReason: "cancelled", usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, _meta: {} });
      }
      return;
    case "session/close":
      result(message.id, {});
      return;
    default:
      if (message.id !== undefined && message.method) error(message.id, -32601, `Method not found: ${message.method}`);
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
