// P329: Claude tool call rows must carry the real tool input. claude-agent-acp
// sends `tool_call` with `rawInput: {}` and the input in later updates; the
// adapter reports one tool.call with the complete input before the tool runs.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import {
  ClaudeAcpToolCallInputCoalescer,
  ClaudeCodeSession,
  normalizeClaudeSessionUpdate,
} from "./adapters/claude-code-adapter.mjs";
import { replayClaudeAcpRawRecords } from "./replay-claude-acp-raw-events.mjs";
import { normalizeGrokSessionUpdate } from "./adapters/grok-acp-adapter.mjs";

// Live claude-agent-acp captures (Empty Tool Call RCA, 2026-10-17): one Bash,
// one Read and one Edit per bridge version.
const FIXTURES = ["0.44.0", "0.93.0"].map((version) =>
  JSON.parse(
    readFileSync(
      new URL(
        `./test-fixtures/p329/claude-bridge-${version}-bash-read-edit.json`,
        import.meta.url
      ),
      "utf8"
    )
  )
);
const EXPECTED_INPUT_KEYS = {
  Bash: ["command", "description"],
  Read: ["file_path"],
  Edit: ["file_path", "new_string", "old_string", "replace_all"],
  Write: ["content", "file_path"],
};

function firstToolEventPerCall(events) {
  const first = new Map();
  for (const event of events) {
    if (
      typeof event?.type === "string" &&
      event.type.startsWith("tool.") &&
      !first.has(event.call_id)
    ) {
      first.set(event.call_id, event);
    }
  }
  return [...first.values()];
}

function newSession() {
  const session = Object.create(ClaudeCodeSession.prototype);
  EventEmitter.call(session);
  Object.assign(session, {
    provider: "claude",
    providerSessionId: "",
    activePromptState: null,
  });
  const emitted = [];
  session.on("event", (event) => emitted.push(event));
  return { session, emitted };
}

const update = (sessionUpdate) => ({
  jsonrpc: "2.0",
  method: "session/update",
  params: { sessionId: "", update: sessionUpdate },
});

// A Write call in the 0.44.0 shape (the RCA recording has Bash, Read and Edit only).
function writeCallRecords() {
  const toolCallId = "toolu_p329_write";
  const meta = { claudeCode: { toolName: "Write" } };
  const input = { file_path: "/tmp/p329/new.txt", content: "p329 write\n" };
  return [
    update({ _meta: meta, toolCallId, sessionUpdate: "tool_call", rawInput: {}, status: "pending", title: "Write", kind: "edit", content: [], locations: [] }),
    update({ _meta: meta, toolCallId, sessionUpdate: "tool_call_update", rawInput: input, title: `Write ${input.file_path}`, kind: "edit", content: [{ type: "diff", path: input.file_path, oldText: null, newText: input.content }], locations: [{ path: input.file_path }] }),
    update({ sessionUpdate: "usage_update", used: 100, size: 200000 }),
    update({ _meta: meta, toolCallId, sessionUpdate: "tool_call_update", status: "completed", rawOutput: `File created successfully at: ${input.file_path}` }),
  ];
}

for (const fixture of FIXTURES) {
  const updates = fixture.records.filter(
    (record) => record.message.method === "session/update"
  );

  test(`P329 bridge ${fixture.bridge_version}: the recorded first tool_call carries an empty input`, () => {
    const before = firstToolEventPerCall(
      updates.flatMap((record) => normalizeClaudeSessionUpdate(record.message.params))
    );
    assert.deepEqual(before.map((event) => event.name), ["Bash", "Read", "Edit"]);
    for (const event of before) {
      assert.equal(event.type, "tool.call");
      assert.deepEqual(event.input, {});
    }
  });

  test(`P329 bridge ${fixture.bridge_version}: replay reports each call once, with its complete input, before its result`, () => {
    const replay = replayClaudeAcpRawRecords(fixture.records);
    const events = replay.deterministic_events.map((entry) => entry.event);
    const first = firstToolEventPerCall(events);
    assert.deepEqual(first.map((event) => event.name), ["Bash", "Read", "Edit"]);
    for (const event of first) {
      assert.equal(event.type, "tool.call");
      assert.deepEqual(Object.keys(event.input).sort(), EXPECTED_INPUT_KEYS[event.name]);
      assert.deepEqual(event.tool_input, event.input);
    }
    assert.equal(first[0].input.command, "echo RCA-BASH-OK && ls");
    assert.equal(events.filter((event) => event.type === "tool.call").length, 3);
    assert.equal(
      events.filter((event) => event.update_kind === "input_refinement").length,
      0
    );
    for (const call of first) {
      const callIndex = events.indexOf(call);
      const resultIndex = events.findIndex(
        (event) => event.type === "tool.result" && event.call_id === call.call_id
      );
      assert.ok(callIndex < resultIndex, `${call.name} call precedes its result`);
    }
  });

  test(`P329 bridge ${fixture.bridge_version}: the live session emits the complete input before the tool runs`, () => {
    const { session, emitted } = newSession();
    for (const record of updates) session.handleNotification(record.message);
    const first = firstToolEventPerCall(emitted);
    assert.deepEqual(
      first.map((event) => [event.type, event.name]),
      [["tool.call", "Bash"], ["tool.call", "Read"], ["tool.call", "Edit"]]
    );
    for (const event of first) {
      assert.deepEqual(Object.keys(event.input).sort(), EXPECTED_INPUT_KEYS[event.name]);
      const callIndex = emitted.indexOf(event);
      const laterIndex = emitted.findIndex(
        (other) => other.call_id === event.call_id && other !== event
      );
      assert.ok(callIndex < laterIndex, `${event.name} call precedes its execution events`);
    }
    assert.equal(
      emitted.filter((event) => event.update_kind === "input_refinement").length,
      0
    );
  });
}

test("P329 Write: the live session emits the complete Write input", () => {
  const { session, emitted } = newSession();
  for (const message of writeCallRecords()) session.handleNotification(message);
  const [call] = firstToolEventPerCall(emitted);
  assert.equal(call.type, "tool.call");
  assert.equal(call.name, "Write");
  assert.deepEqual(Object.keys(call.input).sort(), EXPECTED_INPUT_KEYS.Write);
  assert.deepEqual(call.input, { file_path: "/tmp/p329/new.txt", content: "p329 write\n" });
  assert.ok(
    emitted.indexOf(call) <
      emitted.findIndex((event) => event.type === "tool.result" && event.call_id === call.call_id)
  );
});

// The order recorded in the P329 HP on bridge 0.44.0 (2026-10-20): the Write
// tool_call starts after the Edit input update and before the Edit result.
function editThenWriteRecords() {
  const edit = { claudeCode: { toolName: "Edit" } };
  const write = { claudeCode: { toolName: "Write" } };
  const path = "/tmp/p329/notes.txt";
  const editInput = { replace_all: false, file_path: path, old_string: "alpha", new_string: "beta" };
  const writeInput = { file_path: "/tmp/p329/hello.txt", content: "hello from P329\n" };
  return [
    update({ _meta: edit, toolCallId: "toolu_p329_edit", sessionUpdate: "tool_call", rawInput: {}, status: "pending", title: "Edit", kind: "edit", content: [], locations: [] }),
    update({ _meta: edit, toolCallId: "toolu_p329_edit", sessionUpdate: "tool_call_update", rawInput: editInput, title: `Edit ${path}`, kind: "edit", content: [{ type: "diff", path, oldText: "alpha", newText: "beta" }], locations: [{ path }] }),
    update({ _meta: write, toolCallId: "toolu_p329_write2", sessionUpdate: "tool_call", rawInput: {}, status: "pending", title: "Write", kind: "edit", content: [], locations: [] }),
    update({ _meta: { claudeCode: { toolName: "Edit", toolResponse: { filePath: path, oldString: "alpha", newString: "beta" } } }, toolCallId: "toolu_p329_edit", sessionUpdate: "tool_call_update", content: [{ type: "diff", path, oldText: "alpha", newText: "beta" }], locations: [{ path, line: 1 }] }),
    update({ _meta: edit, toolCallId: "toolu_p329_edit", sessionUpdate: "tool_call_update", status: "completed", rawOutput: `The file ${path} has been updated successfully.` }),
    update({ _meta: write, toolCallId: "toolu_p329_write2", sessionUpdate: "tool_call_update", rawInput: writeInput, title: `Write ${writeInput.file_path}`, kind: "edit", content: [{ type: "diff", path: writeInput.file_path, oldText: null, newText: writeInput.content }], locations: [{ path: writeInput.file_path }] }),
    update({ sessionUpdate: "usage_update", used: 100, size: 200000 }),
    update({ _meta: { claudeCode: { toolName: "Write", toolResponse: { type: "create", filePath: writeInput.file_path } } }, toolCallId: "toolu_p329_write2", sessionUpdate: "tool_call_update" }),
    update({ _meta: write, toolCallId: "toolu_p329_write2", sessionUpdate: "tool_call_update", status: "completed", rawOutput: `File created successfully at: ${writeInput.file_path}` }),
  ];
}

test("P329 a call started before the previous call's result keeps its own input", () => {
  const { session, emitted } = newSession();
  for (const message of editThenWriteRecords()) session.handleNotification(message);
  const first = firstToolEventPerCall(emitted);
  assert.deepEqual(first.map((event) => [event.type, event.name]), [["tool.call", "Edit"], ["tool.call", "Write"]]);
  assert.deepEqual(first[1].input, { file_path: "/tmp/p329/hello.txt", content: "hello from P329\n" });
  for (const event of first) {
    assert.deepEqual(Object.keys(event.input).sort(), EXPECTED_INPUT_KEYS[event.name]);
    assert.ok(
      emitted.indexOf(event) <
        emitted.findIndex((other) => other.call_id === event.call_id && other !== event),
      `${event.name} call precedes its execution events`
    );
  }
  assert.equal(emitted.filter((event) => event.update_kind === "input_refinement").length, 0);
});

const call = (id, name = "Read") => ({ type: "tool.call", call_id: id, name, input: {}, tool_input: {} });
const refine = (id, input) => ({ type: "tool.update", call_id: id, update_kind: "input_refinement", input, tool_input: input });
const usage = { type: "session.notice", subtype: "usage_update" };

test("P329 parallel empty calls keep their order and each gets its own input", () => {
  const coalescer = new ClaudeAcpToolCallInputCoalescer();
  const out = [
    ...coalescer.consume(call("a")),
    ...coalescer.consume(call("b")),
    ...coalescer.consume(refine("a", { file_path: "/a" })),
    ...coalescer.consume(refine("b", { file_path: "/b" })),
    ...coalescer.consume(usage),
  ];
  assert.deepEqual(
    out.map((event) => [event.type, event.call_id ?? null, event.input?.file_path ?? null]),
    [["tool.call", "a", "/a"], ["tool.call", "b", "/b"], ["session.notice", null, null]]
  );
});

test("P329 a mid-stream usage_update does not release a call that has no input yet", () => {
  const coalescer = new ClaudeAcpToolCallInputCoalescer();
  const out = [
    ...coalescer.consume(call("x", "Bash")),
    ...coalescer.consume(usage),
    ...coalescer.consume(refine("x", { command: "ls" })),
    ...coalescer.consume(usage),
  ];
  assert.deepEqual(
    out.map((event) => [event.type, event.input ?? null]),
    [["session.notice", null], ["tool.call", { command: "ls" }], ["session.notice", null]]
  );
});

test("P329 bridge 0.93.0 streamed partial inputs end as the complete input", () => {
  const coalescer = new ClaudeAcpToolCallInputCoalescer();
  const out = [
    ...coalescer.consume(call("a", "Edit")),
    ...coalescer.consume(refine("a", { file_path: "/a" })),
    ...coalescer.consume(refine("a", { file_path: "/a", old_string: "x" })),
    ...coalescer.consume(refine("a", { file_path: "/a", old_string: "x", new_string: "y", replace_all: false })),
    ...coalescer.consume(usage),
  ];
  assert.deepEqual(out.map((event) => event.type), ["tool.call", "session.notice"]);
  assert.deepEqual(out[0].input, { file_path: "/a", old_string: "x", new_string: "y", replace_all: false });
});

test("P329 an empty input update does not count as input", () => {
  const coalescer = new ClaudeAcpToolCallInputCoalescer();
  const out = [
    ...coalescer.consume(call("e", "Bash")),
    ...coalescer.consume(refine("e", {})),
    ...coalescer.consume(usage),
  ];
  assert.deepEqual(out.map((event) => event.type), ["session.notice"]);
  assert.deepEqual(coalescer.flush().map((event) => event.call_id), ["e"]);
});

test("P329 a call without input is released by its own execution update", () => {
  const coalescer = new ClaudeAcpToolCallInputCoalescer();
  const out = [
    ...coalescer.consume(call("n", "mcp__x__ping")),
    ...coalescer.consume({ type: "tool.update", call_id: "n", update_kind: "progress" }),
  ];
  assert.deepEqual(out.map((event) => event.type), ["tool.call", "tool.update"]);
});

test("P329 a tool event of a held call releases it and earlier calls, not later ones", () => {
  const coalescer = new ClaudeAcpToolCallInputCoalescer();
  const result = (id) => ({ type: "tool.update", call_id: id, update_kind: "progress" });
  const out = [
    ...coalescer.consume(call("a")),
    ...coalescer.consume(call("b")),
    ...coalescer.consume(refine("b", { file_path: "/b" })),
    ...coalescer.consume(call("c")),
    ...coalescer.consume(result("b")),
    ...coalescer.consume(refine("c", { file_path: "/c" })),
    ...coalescer.consume(result("c")),
  ];
  assert.deepEqual(
    out.map((event) => [event.type, event.call_id, event.input?.file_path ?? null]),
    [
      ["tool.call", "a", null],
      ["tool.call", "b", "/b"],
      ["tool.update", "b", null],
      ["tool.call", "c", "/c"],
      ["tool.update", "c", null],
    ]
  );
  assert.deepEqual(coalescer.flush(), []);
});

test("P329 a call whose first event has its input passes through unchanged", () => {
  const coalescer = new ClaudeAcpToolCallInputCoalescer();
  const event = { type: "tool.call", call_id: "c", name: "Bash", input: { command: "ls" }, tool_input: { command: "ls" } };
  assert.deepEqual(coalescer.consume(event), [event]);
  assert.deepEqual(coalescer.flush(), []);
});

test("P329 a held call is released before a permission request and at turn completion", () => {
  const { session, emitted } = newSession();
  const bash = { claudeCode: { toolName: "Bash" } };
  session.handleNotification(update({ sessionUpdate: "tool_call", toolCallId: "p1", rawInput: {}, status: "pending", _meta: bash }));
  assert.equal(emitted.length, 0);
  session.rpc = { respond() {}, reject() {} };
  session.shouldAutoApproveControlRequest = () => null;
  session.handleAgentRequest({
    id: 7,
    method: "session/request_permission",
    params: { toolCall: { toolCallId: "p1", rawInput: { command: "ls" } }, options: [] },
  });
  assert.deepEqual(emitted.map((event) => event.type), ["tool.call", "control.request"]);

  const promptState = { completionEmitted: false };
  session.activePromptState = promptState;
  session.releasePromptSlot = () => {};
  session.handleNotification(update({ sessionUpdate: "tool_call", toolCallId: "p2", rawInput: {}, status: "pending", _meta: bash }));
  session.emitPromptCompletion(promptState, { type: "turn.completed", status: "completed" });
  assert.deepEqual(
    emitted.slice(2).filter((event) => event.type !== "session.notice").map((event) => [event.type, event.call_id ?? null]),
    [["tool.call", "p2"], ["turn.completed", null]]
  );
});

// Grok (RCA): the first tool_call already carries the full input, so Grok is
// not changed. Recorded grok 1.0.50 updates for the same Bash, Read and Edit.
test("P329 Grok 1.0.50: the first tool_call already carries the full input", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("./test-fixtures/p329/grok-1.0.50-bash-read-edit.json", import.meta.url), "utf8")
  );
  const state = { toolCallIds: new Set() };
  const events = fixture.records.flatMap((record) =>
    normalizeGrokSessionUpdate(record.message.params, state)
  );
  const first = firstToolEventPerCall(events);
  assert.deepEqual(first.map((event) => [event.type, event.name]), [
    ["tool.call", "run_terminal_command"],
    ["tool.call", "read_file"],
    ["tool.call", "search_replace"],
  ]);
  assert.deepEqual(Object.keys(first[0].input).sort(), ["command", "description"]);
  assert.equal(first[0].input.command, "echo RCA-BASH-OK && ls");
  assert.deepEqual(Object.keys(first[1].input), ["target_file"]);
  assert.deepEqual(Object.keys(first[2].input).sort(), ["file_path", "new_string", "old_string"]);
});
