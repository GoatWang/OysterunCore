// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert/strict";
import {
  mkdtempSync,
  readFileSync,
  statSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

import {
  appendClaudeAcpRawInboundTrace,
  ClaudeAcpAssistantMessageAssembler,
  ClaudeCodeSession,
  normalizeClaudeSessionUpdate,
} from "./adapters/claude-code-adapter.mjs";
import { replayClaudeAcpRawRecords } from "./replay-claude-acp-raw-events.mjs";

function update(sequence, sessionUpdate, payload = {}) {
  return {
    at: `2026-07-14T00:00:${String(sequence).padStart(2, "0")}.000Z`,
    sequence,
    direction: "in",
    message: {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "claude-replay-session",
        update: { sessionUpdate, ...payload },
      },
    },
  };
}

const normalized = normalizeClaudeSessionUpdate({
  update: {
    sessionUpdate: "agent_message_chunk",
    messageId: "message-a",
    content: { type: "text", text: "hello" },
  },
});
assert.equal(normalized.length, 1);
assert.equal(normalized[0].provider_message_id, "message-a");

for (const text of ["", "non-empty provider thinking must remain hidden"]) {
  assert.deepEqual(
    normalizeClaudeSessionUpdate({
      update: {
        sessionUpdate: "agent_thought_chunk",
        messageId: "message-a",
        content: { type: "text", text },
      },
    }),
    [],
    "Claude ACP thinking chunks must be skipped regardless of content"
  );
}

const legacySession = Object.create(ClaudeCodeSession.prototype);
legacySession.provider = "claude";
const legacyEvents = legacySession.normalizeMessage({
  type: "assistant",
  message: {
    content: [
      {
        type: "thinking",
        thinking: "non-empty legacy thinking must remain hidden",
      },
      { type: "text", text: "visible legacy assistant" },
    ],
  },
});
assert.deepEqual(
  legacyEvents.map((event) => [event.type, event.text]),
  [["message.assistant", "visible legacy assistant"]],
  "legacy Claude thinking blocks must be skipped without dropping assistant text"
);

const authoritativeCompleteAssembler = new ClaudeAcpAssistantMessageAssembler();
authoritativeCompleteAssembler.consume({
  type: "message.assistant",
  text: "streamed",
  delta: true,
  provider_message_id: "message-complete",
});
const authoritativeComplete = authoritativeCompleteAssembler.consume({
  type: "message.assistant",
  text: "streamed full message",
  provider_message_id: "message-complete",
});
assert.deepEqual(
  authoritativeComplete.map((event) => event.text),
  ["streamed full message"],
  "an authoritative non-delta message must replace buffered chunks for the same provider message"
);

const assembler = new ClaudeAcpAssistantMessageAssembler();
const emitted = [];
for (const event of [
  { type: "message.assistant", text: "Before ", delta: true, provider_message_id: "message-a" },
  { type: "message.assistant", text: "tool", delta: true, provider_message_id: "message-a" },
  { type: "message.thinking", text: "hidden", delta: true, provider_message_id: "message-a" },
  { type: "tool.call", tool_call_id: "call-a", provider_message_id: "message-a" },
  { type: "tool.result", tool_call_id: "call-a", provider_message_id: "message-a" },
  { type: "message.assistant", text: "After tool", delta: true, provider_message_id: "message-a" },
  { type: "message.assistant", text: "Second message", delta: true, provider_message_id: "message-b" },
]) {
  emitted.push(...assembler.consume(event));
}
const finalMessage = assembler.flush();
if (finalMessage) emitted.push(finalMessage);
assert.equal(
  emitted.filter((event) => event.type === "message.thinking").length,
  0,
  "Claude assistant assembly must not forward thinking events"
);

const confirmed = emitted.filter(
  (event) => event.type === "message.assistant" && event.delta !== true
);
assert.deepEqual(
  confirmed.map((event) => [
    event.provider_message_id,
    event.acp_message_segment_index,
    event.text,
  ]),
  [
    ["message-a", 1, "Before tool"],
    ["message-a", 2, "After tool"],
    ["message-b", 1, "Second message"],
  ]
);
assert.ok(
  emitted.findIndex((event) => event.text === "Before tool") <
    emitted.findIndex((event) => event.type === "tool.call"),
  "confirmed pre-tool assistant text must retain its position before the tool"
);

const records = [
  update(1, "agent_thought_chunk", {
    messageId: "message-a",
    content: { type: "text", text: "hidden replay thinking" },
  }),
  update(2, "agent_message_chunk", {
    messageId: "message-a",
    content: { type: "text", text: "Before " },
  }),
  update(3, "agent_message_chunk", {
    messageId: "message-a",
    content: { type: "text", text: "tool" },
  }),
  update(4, "tool_call", {
    messageId: "message-a",
    toolCallId: "call-a",
    title: "Bash",
  }),
  update(5, "tool_call_update", {
    messageId: "message-a",
    toolCallId: "call-a",
    status: "completed",
    rawOutput: "ok",
  }),
  update(6, "agent_message_chunk", {
    messageId: "message-b",
    content: { type: "text", text: "Done" },
  }),
  {
    sequence: 7,
    direction: "in",
    message: {
      jsonrpc: "2.0",
      id: 3,
      result: { stopReason: "end_turn" },
    },
  },
];
const replay = replayClaudeAcpRawRecords(records, {
  sessionId: "claude-replay-session",
});
assert.deepEqual(
  replay.visible_arrangement.map((entry) => entry.event.type),
  ["message.assistant", "tool.call", "tool.result", "message.assistant"]
);
assert.deepEqual(
  replay.visible_arrangement
    .filter((entry) => entry.event.type === "message.assistant")
    .map((entry) => entry.event.text),
  ["Before tool", "Done"]
);
assert.equal(
  replay.deterministic_events.filter(
    (entry) => entry.event.type === "message.thinking"
  ).length,
  0,
  "adapter replay must not emit thinking events"
);

const priorRawTrace = process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE;
const priorRawTracePath = process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE_PATH;
const traceDir = mkdtempSync(join(tmpdir(), "oysterun-claude-raw-trace-"));
const tracePath = join(traceDir, "trace.jsonl");
try {
  delete process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE;
  process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE_PATH = tracePath;
  appendClaudeAcpRawInboundTrace({ method: "disabled" });
  assert.throws(() => statSync(tracePath), /ENOENT/);

  process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE = "1";
  appendClaudeAcpRawInboundTrace({
    jsonrpc: "2.0",
    method: "session/update",
    params: { update: { sessionUpdate: "agent_message_chunk", text: "raw" } },
  });
  assert.equal(statSync(tracePath).mode & 0o777, 0o600);
  const rawRow = JSON.parse(readFileSync(tracePath, "utf8").trim());
  assert.equal(rawRow.direction, "in");
  assert.equal(rawRow.message.params.update.text, "raw");
} finally {
  if (priorRawTrace === undefined) {
    delete process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE;
  } else {
    process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE = priorRawTrace;
  }
  if (priorRawTracePath === undefined) {
    delete process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE_PATH;
  } else {
    process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE_PATH = priorRawTracePath;
  }
}

console.log("PASS P011 Claude ACP raw trace and adapter-only replay");
