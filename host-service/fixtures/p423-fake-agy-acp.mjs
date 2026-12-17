#!/usr/bin/env node

// P423 fake `agy acp`: a scripted ACP peer with the shapes recorded from real
// agy 1.5.3 (proposal 20261027_5 evidence, 2026-11-08/09). It contains no
// provider transcript. Every received method is appended to FAKE_AGY_LOG
// (JSON lines) so tests can prove what the Host sent and never sent.

import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";

const scenario = process.argv[2] || "normal";
const logPath = process.env.FAKE_AGY_LOG || null;
const knownSessionId = "fake-agy-known-session";
let sessionId = "fake-agy-session-1";
let buffer = "";
let pendingPrompt = null;
let backgroundChild = null;
let promptCount = 0;

function log(entry) {
  if (logPath) appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
}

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

const BASE_MODELS = [
  ["gemini-4-argon", "Gemini 4 Argon"],
  ["gemini-3.8-flash", "Gemini 3.8 Flash"],
  ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"],
];
const LEVELS = ["low", "medium", "high"];
const state = { model: "gemini-4-argon", level: "medium" };

function configOptions() {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: state.model,
      options: BASE_MODELS.map(([value, name]) => ({ value, name })),
    },
    {
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: state.level,
      options: LEVELS.map((value) => ({ value, name: value[0].toUpperCase() + value.slice(1) })),
    },
    { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "default",
      options: [{ value: "default", name: "Default" }] },
  ];
}

function sessionBody() {
  return {
    sessionId,
    models: {
      availableModels: [
        ...BASE_MODELS.slice(0, 2).flatMap(([value, name]) =>
          LEVELS.map((level) => ({ modelId: `${value}-${level}`, name: `${name} (${level})` }))
        ),
        { modelId: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
      ],
      currentModelId: `${state.model}-${state.level}`,
    },
    modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
    configOptions: configOptions(),
  };
}

const usage = { inputTokens: 100, outputTokens: 7, cachedReadTokens: 40, cachedWriteTokens: 0, thoughtTokens: 3, totalTokens: 150 };

function handlePrompt(message) {
  promptCount += 1;
  const text = message.params.prompt?.[0]?.text || "";
  log({ method: "session/prompt", text, count: promptCount, at: Date.now() });
  if (scenario === "prompt_unauth") {
    error(message.id, -32000, "Authentication required");
    return;
  }
  if (scenario === "logged_out") {
    error(message.id, -32000, "Logged out. Sign in again to continue; run agy.", { reason: "logged_out" });
    return;
  }
  update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
  if (scenario === "background") {
    // agy moves a long command into its own session and process group.
    backgroundChild = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" });
    backgroundChild.unref();
    if (process.env.FAKE_AGY_CHILD_PID_FILE) {
      writeFileSync(process.env.FAKE_AGY_CHILD_PID_FILE, String(backgroundChild.pid));
    }
    update({ sessionUpdate: "tool_call", toolCallId: "call_bg", name: "run_command",
      args: { CommandLine: "sleep 30" }, status: "in_progress", kind: "execute", title: "sleep 30",
      rawInput: { CommandLine: "sleep 30", WaitMsBeforeAsync: 500 } });
    pendingPrompt = message.id;
    return;
  }
  if (scenario === "slow") {
    pendingPrompt = message.id;
    setTimeout(() => {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `REPLY ${promptCount}` } });
      result(pendingPrompt, { stopReason: "end_turn", usage });
      pendingPrompt = null;
    }, 300);
    return;
  }
  if (text.includes("[orphan]")) {
    // A command agy moved to the background in an earlier turn reports when Stop ends it.
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_earlier", name: "run_command", status: "failed",
      kind: "execute", title: "sleep 90", rawOutput: { output: "" },
      content: [{ type: "content", content: { type: "text", text: "Command was terminated by signal or canceled.\n\nNo output from the command." } }] });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ORPHAN DONE" } });
    result(message.id, { stopReason: "end_turn", usage });
    return;
  }
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
  update({ sessionUpdate: "session_info_update", title: "Fake agy title" });
  update({ sessionUpdate: "tool_call", toolCallId: "call_1", name: "run_command",
    args: { CommandLine: "echo hi" }, status: "in_progress", kind: "execute", title: "echo hi",
    rawInput: { CommandLine: "echo hi", WaitMsBeforeAsync: 5000 } });
  update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", name: "run_command",
    status: "completed", kind: "execute", title: "echo hi",
    rawOutput: { output: "hi\n", exit_code: 0 }, content: [{ type: "content", content: { type: "text", text: "hi\n" } }] });
  update({ sessionUpdate: "tool_call", toolCallId: "call_2", name: "write_file",
    args: { Path: "/tmp/x.txt" }, status: "in_progress", kind: "edit", title: "File x.txt",
    rawInput: { Path: "/tmp/x.txt", Content: "X" } });
  update({ sessionUpdate: "tool_call_update", toolCallId: "call_2", name: "write_file",
    status: "completed", kind: "edit", title: "File x.txt", rawOutput: {},
    content: [{ type: "diff", path: "/tmp/x.txt", newText: "X\n" }] });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello " } });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "from agy" } });
  result(message.id, { stopReason: "end_turn", usage });
}

function handle(message) {
  if (!message.method) return;
  log({ method: message.method, params: message.params });
  switch (message.method) {
    case "initialize":
      result(message.id, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} } },
        agentInfo: { name: "Antigravity ACP Server", version: "1.5.3" },
        authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
      });
      return;
    case "session/new":
      if (scenario === "unauth") {
        error(message.id, -32000, "Authentication required");
        return;
      }
      result(message.id, sessionBody());
      update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "goal", description: "goal" }] });
      return;
    case "session/resume":
      if (message.params.sessionId !== knownSessionId) {
        error(message.id, -32603, `Failed to read session ${message.params.sessionId}; retry, or load it with session/load`);
        return;
      }
      sessionId = knownSessionId;
      result(message.id, sessionBody());
      return;
    case "session/load":
      sessionId = message.params.sessionId;
      result(message.id, sessionBody());
      return;
    case "session/close":
      result(message.id, {});
      return;
    case "session/set_model": {
      const id = message.params.modelId;
      const base = BASE_MODELS.find(([value]) => id === value || LEVELS.some((level) => id === `${value}-${level}`));
      if (!base) {
        error(message.id, -32602, `Model "${id}" is not offered`);
        return;
      }
      state.model = base[0];
      const level = LEVELS.find((entry) => id === `${base[0]}-${entry}`);
      if (level) state.level = level;
      result(message.id, {});
      update({ sessionUpdate: "config_option_update", configOptions: configOptions() });
      return;
    }
    case "session/set_config_option":
      if (message.params.configId === "thought_level" && !LEVELS.includes(message.params.value)) {
        error(message.id, -32602, `Thinking level "${message.params.value}" is not offered`);
        return;
      }
      if (message.params.configId === "thought_level") state.level = message.params.value;
      result(message.id, { configOptions: configOptions() });
      return;
    case "session/prompt":
      handlePrompt(message);
      return;
    case "session/cancel":
      if (pendingPrompt !== null) {
        // The background command keeps running after the cancel, as in agy.
        update({ sessionUpdate: "tool_call_update", toolCallId: "call_bg", name: "run_command",
          status: "failed", kind: "execute", title: "sleep 30", rawOutput: { output: "" } });
        result(pendingPrompt, { stopReason: "cancelled", usage });
        pendingPrompt = null;
      }
      return;
    default:
      if (message.id !== undefined) error(message.id, -32601, `Method not found: ${message.method}`);
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (line.trim()) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
