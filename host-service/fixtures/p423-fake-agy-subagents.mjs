#!/usr/bin/env node

// P423 stage 2c fake `agy acp` with subagents. It keeps a transcript_full.jsonl
// in agy's recorded format (2026-11-09 evidence) and fires hooks the way agy
// does: it reads ~/.gemini/config/hooks.json (FAKE_AGY_HOOKS_HOME) and runs
// every group's command with the JSON payload on stdin. No provider transcript.
//
// Prompts drive the scenario:
//   "spawn <role>"            invoke_subagent; the turn ends at once
//   "kill <role>"             the user asks agy to stop a subagent: manage_subagents kill
//   "finish <role>"           (sent by the test through FAKE control) see control file
//   anything else            a plain reply
// Background events are triggered by the test writing lines to FAKE_AGY_CONTROL
// ({"action":"report","role":...,"fullyIdle":false,"preInvocations":2,"answer":"..."}).

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sessionId = "fake-agy-sub-session";
const hooksHome = process.env.FAKE_AGY_HOOKS_HOME;
const brain = join(process.env.FAKE_AGY_BRAIN, sessionId, ".system_generated", "logs");
mkdirSync(brain, { recursive: true });
const transcriptPath = join(brain, "transcript_full.jsonl");
writeFileSync(transcriptPath, "");
const logPath = process.env.FAKE_AGY_LOG || null;
let step = 0;
let buffer = "";
let promptId = null;
const subagents = new Map(); // role -> conversationId
let pendingReplay = "";
const pendingInTurn = [];
let replayTool = false;

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const result = (id, value) => write({ jsonrpc: "2.0", id, result: value });
const update = (value) => write({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
const log = (entry) => logPath && appendFileSync(logPath, `${JSON.stringify(entry)}\n`);

function record(type, fields) {
  const entry = { step_index: step, source: type === "SYSTEM_MESSAGE" ? "SYSTEM" : "MODEL", type, status: "DONE", created_at: new Date().toISOString(), ...fields };
  appendFileSync(transcriptPath, `${JSON.stringify(entry)}\n`);
  step += 1;
  return entry.step_index;
}

function fireHook(event, payload) {
  const path = join(hooksHome, ".gemini", "config", "hooks.json");
  if (!existsSync(path)) return;
  let config;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return; // agy keeps running when its hooks file is broken.
  }
  for (const [group, events] of Object.entries(config)) {
    for (const entry of events?.[event] || []) {
      const commands = Array.isArray(entry.hooks) ? entry.hooks : [entry];
      for (const hook of commands) {
        const run = spawnSync("/bin/sh", ["-c", hook.command], {
          input: JSON.stringify({ conversationId: sessionId, transcriptPath, workspacePaths: [process.cwd()], ...payload }),
          encoding: "utf8",
        });
        log({ hook: event, group, stdout: (run.stdout || "").trim(), status: run.status });
      }
    }
  }
}

const usage = { inputTokens: 10, outputTokens: 2, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 12 };

function handlePrompt(message) {
  const text = message.params.prompt?.[0]?.text || "";
  log({ method: "session/prompt", text });
  // A background answer shown since the last prompt is sent again before the user echo.
  if (pendingReplay) {
    if (replayTool) {
      update({ sessionUpdate: "tool_call", toolCallId: "call_replay", name: "manage_subagents", status: "completed", kind: "other", title: "Run manage_subagents", rawInput: { Action: "list" } });
    }
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: pendingReplay } });
    pendingReplay = "";
    replayTool = false;
  }
  update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
  record("USER_INPUT", { source: "USER_EXPLICIT", content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
  const initial = step;
  fireHook("PreInvocation", { initialNumSteps: initial, invocationNum: 0 });
  for (const control of pendingInTurn.splice(0)) report(control, true);
  if (text.startsWith("spawn ")) {
    const role = text.slice(6).trim();
    const conversationId = `0000000${subagents.size + 1}-0000-4000-8000-00000000000${subagents.size + 1}`;
    subagents.set(role, conversationId);
    const input = { Prompt: `work for ${role}`, Role: role, TypeName: "self" };
    record("PLANNER_RESPONSE", { tool_calls: [{ name: "invoke_subagent", args: input }] });
    update({ sessionUpdate: "tool_call", toolCallId: `call_${role}`, name: "invoke_subagent", args: input, status: "in_progress", kind: "other", title: "Run invoke_subagent", rawInput: input });
    const createdContent = `Created At: x\nCompleted At: x\nCreated the following subagent:\n{\n  "conversationId":  "${conversationId}",\n  "logAbsoluteUri":  "file:///x"\n}\nThe subagent will send you a message when it has finished.`;
    if (process.env.FAKE_AGY_LATE_CREATED === "1") {
      // agy may run PostToolUse before the "Created" record is in the transcript.
      const created = step;
      step += 1;
      fireHook("PostToolUse", { stepIdx: created, toolCall: { name: "invoke_subagent", args: input }, error: "" });
      setTimeout(() => appendFileSync(transcriptPath, `${JSON.stringify({ step_index: created, source: "MODEL", type: "GENERIC", status: "DONE", content: createdContent })}\n`), 400);
    } else {
      const created = record("GENERIC", { content: createdContent });
      fireHook("PostToolUse", { stepIdx: created, toolCall: { name: "invoke_subagent", args: input }, error: "" });
    }
    update({ sessionUpdate: "tool_call_update", toolCallId: `call_${role}`, name: "invoke_subagent", args: input, status: "completed", kind: "other", title: "Run invoke_subagent", rawInput: input });
    record("PLANNER_RESPONSE", { content: `Started ${role}.` });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Started ${role}.` } });
  } else if (text.startsWith("kill ")) {
    const role = text.slice(5).trim();
    const input = { Action: "kill", ConversationIds: [subagents.get(role)] };
    record("PLANNER_RESPONSE", { tool_calls: [{ name: "manage_subagents", args: input }] });
    update({ sessionUpdate: "tool_call", toolCallId: `call_kill_${role}`, name: "manage_subagents", status: "in_progress", kind: "other", title: "Run manage_subagents", rawInput: input });
    const killed = record("GENERIC", { content: `Successfully killed 1 subagent(s).\nKilled roles: ${role}` });
    fireHook("PostToolUse", { stepIdx: killed, toolCall: { name: "manage_subagents", args: input }, error: "" });
    update({ sessionUpdate: "tool_call_update", toolCallId: `call_kill_${role}`, name: "manage_subagents", status: "completed", kind: "other", title: "Run manage_subagents", rawInput: input });
    subagents.delete(role);
    record("PLANNER_RESPONSE", { content: `Stopped ${role}.` });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Stopped ${role}.` } });
  } else {
    record("PLANNER_RESPONSE", { content: `Reply to ${text}` });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Reply to ${text}` } });
  }
  fireHook("Stop", { executionNum: 0, fullyIdle: subagents.size === 0, terminationReason: "NO_TOOL_CALL", error: "" });
  result(message.id, { stopReason: "end_turn", usage });
}

// A subagent reports: agy wakes the main Agent (PreInvocation, no ACP turn), it writes, then Stop.
function report(control, insideTurn = false) {
  const conversationId = subagents.get(control.role);
  record("SYSTEM_MESSAGE", { content: `<SYSTEM_MESSAGE>\n[Message] timestamp=x sender=${conversationId} priority=MESSAGE_PRIORITY_HIGH content=${control.role}_DONE\n</SYSTEM_MESSAGE>` });
  const initial = step - 1;
  if (insideTurn) {
    // The report arrives while an ACP turn is open: the answer streams in that turn.
    fireHook("PreInvocation", { initialNumSteps: initial, invocationNum: 1 });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: control.answer } });
    record("PLANNER_RESPONSE", { content: control.answer });
    return;
  }
  fireHook("PreInvocation", { initialNumSteps: initial, invocationNum: 0 });
  if ((control.preInvocations || 1) > 1) {
    record("PLANNER_RESPONSE", { tool_calls: [{ name: "manage_subagents", args: { Action: "list" } }] });
    record("GENERIC", { content: "You have 0 active subagent(s)" });
    fireHook("PreInvocation", { initialNumSteps: initial, invocationNum: 1 });
    replayTool = true;
  }
  record("PLANNER_RESPONSE", { content: control.answer });
  if (control.corruptTranscript) appendFileSync(transcriptPath, "{not json\n");
  pendingReplay += control.answer;
  fireHook("Stop", { executionNum: 1, fullyIdle: control.fullyIdle === true, terminationReason: "NO_TOOL_CALL", error: "" });
}

let controlOffset = 0;
setInterval(() => {
  const path = process.env.FAKE_AGY_CONTROL;
  if (!path || !existsSync(path)) return;
  const size = statSync(path).size;
  if (size <= controlOffset) return;
  const text = readFileSync(path, "utf8").slice(controlOffset);
  controlOffset = size;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const control = JSON.parse(line);
    if (control.action === "report" && control.inTurn) pendingInTurn.push(control);
    else if (control.action === "report") report(control);
  }
}, 50);

function handle(message) {
  if (!message.method) return;
  log({ method: message.method });
  switch (message.method) {
    case "initialize":
      result(message.id, { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.3" }, authMethods: [] });
      return;
    case "session/new":
      result(message.id, { sessionId, models: { availableModels: [{ modelId: "gemini-4-argon-medium" }] },
        configOptions: [{ id: "model", currentValue: "gemini-4-argon", options: [{ value: "gemini-4-argon", name: "Gemini 4 Argon" }] },
          { id: "thought_level", currentValue: "medium", options: [{ value: "medium", name: "Medium" }] }] });
      fireHook("SessionStart", {});
      return;
    case "session/prompt":
      promptId = message.id;
      handlePrompt(message);
      promptId = null;
      return;
    case "session/cancel":
      log({ method: "session/cancel", promptOpen: promptId !== null });
      return;
    default:
      if (message.id !== undefined) write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } });
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";
  for (const line of lines) if (line.trim()) handle(JSON.parse(line));
});
process.stdin.on("end", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
