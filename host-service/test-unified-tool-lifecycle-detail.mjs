// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
  createLargeToolCallStore,
  shouldResetRouteCToolRunAfterSemanticWrite,
} from "./large-tool-call-store.mjs";
import { normalizeClaudeSessionUpdate } from "./adapters/claude-code-adapter.mjs";
import { CodexAppServerSession } from "./adapters/codex-app-server-adapter.mjs";
import {
  buildUnifiedToolLifecycleDetail,
  normalizeContinuationToolPhysicalRecord,
} from "./unified-tool-lifecycle-detail.mjs";

function record(index, semanticType, toolCallId, payload, extra = {}) {
  return {
    physical_event_index: index,
    semantic_type: semanticType,
    tool_call_id: toolCallId,
    tool_name: "exec_command",
    provider: "codex",
    provider_turn_id: "turn-1",
    payload,
    ...extra,
  };
}

function detail(physicalRecords, page = 1) {
  return buildUnifiedToolLifecycleDetail({
    sessionId: "session-1",
    matrixRoomId: "!room:oysterun.local",
    matrixEventId: "$anchor",
    physicalRecords,
    page,
  });
}

assert.equal(
  shouldResetRouteCToolRunAfterSemanticWrite({
    semanticType: "thinking.reasoning",
    writeResult: {
      status: "semantic_delta_ignored_until_final",
      semantic_matrix_event_committed: false,
    },
  }),
  false,
  "a hidden thinking delta must not reset the active P82 tool run"
);
assert.equal(
  shouldResetRouteCToolRunAfterSemanticWrite({
    semanticType: "message.assistant",
    writeResult: {
      status: "provider_semantic_matrix_event_committed",
      semantic_matrix_event_committed: true,
    },
  }),
  true,
  "a committed visible semantic remains a P82 tool-run boundary"
);

const claudeUpdate = normalizeClaudeSessionUpdate({
  update: {
    sessionUpdate: "tool_call_update",
    kind: "execute",
    toolCallId: "claude-call",
    rawInput: { command: "printf claude" },
    status: "in_progress",
  },
});
assert.equal(claudeUpdate.length, 1);
assert.equal(claudeUpdate[0].type, "tool.update");
assert.equal(claudeUpdate[0].update_kind, "input_refinement");
assert.equal(claudeUpdate[0].tool_input.command, "printf claude");

const claudeIncompleteUpdate = normalizeClaudeSessionUpdate({
  update: {
    sessionUpdate: "tool_call_update",
    toolCallId: "claude-incomplete-call",
    status: "incomplete",
  },
});
assert.equal(claudeIncompleteUpdate[0].type, "tool.update");

const claudeResult = normalizeClaudeSessionUpdate({
  update: {
    sessionUpdate: "tool_call_update",
    kind: "execute",
    toolCallId: "claude-call",
    rawOutput: "done",
    status: "completed",
  },
});
assert.equal(claudeResult[0].type, "tool.result");
assert.equal(claudeResult[0].tool_content, "done");

const codexAdapterEvents = [];
CodexAppServerSession.prototype.handleNotification.call(
  {
    provider: "codex",
    emit(type, event) {
      if (type === "event") codexAdapterEvents.push(event);
    },
  },
  "item/commandExecution/outputDelta",
  { itemId: "codex-call", delta: "chunk" }
);
assert.equal(codexAdapterEvents.length, 1);
assert.equal(codexAdapterEvents[0].type, "tool.update");
assert.equal(codexAdapterEvents[0].update_kind, "output_delta");
assert.equal(codexAdapterEvents[0].tool_call_id, "codex-call");

const interleaved = detail([
  record(1, "tool.call", "A", { command: "" }),
  record(2, "tool.call", "B", { command: "b" }),
  record(3, "tool.update", "A", { input: { command: "a" } }, {
    tool_update_kind: "input_refinement",
  }),
  record(4, "tool.update", "B", "b-output", {
    tool_update_kind: "output_delta",
  }),
  record(5, "tool.result", "B", { stdout: "b-output", status: "completed" }),
  record(6, "tool.update", "A", "a-output", {
    tool_update_kind: "output_delta",
  }),
  record(7, "tool.result", "A", { stdout: "a-output", status: "completed" }),
  record(8, "tool.update", "A", "late", {
    tool_update_kind: "output_delta",
  }),
]);
assert.deepEqual(
  interleaved.invocations.map((invocation) => invocation.tool_call_id),
  ["A", "B"]
);
assert.equal(interleaved.invocations[0].call.command, "a");
assert.equal(interleaved.invocations[0].output, "a-output");
assert.equal(interleaved.invocations[0].late_update_count, 1);
assert.equal(interleaved.invocations[1].output, "b-output");

const missingTerminal = detail([
  record(1, "tool.call", "missing-terminal", { command: "still running" }),
]);
assert.equal(missingTerminal.invocations[0].state, "incomplete");
assert.equal(
  missingTerminal.invocations[0].incomplete_reason,
  "missing_terminal_result"
);

const codexDeltas = [record(1, "tool.call", "C", { command: "run" })];
for (let index = 0; index < 30; index += 1) {
  codexDeltas.push(
    record(index + 2, "tool.update", "C", String(index % 10), {
      tool_update_kind: "output_delta",
    })
  );
}
codexDeltas.push(
  record(32, "tool.result", "C", {
    stdout: "AUTHORITATIVE",
    exit_code: 0,
    status: "completed",
  })
);
const codex = detail(codexDeltas);
assert.equal(codex.logical_invocation_count, 1);
assert.equal(codex.invocations[0].updates.length, 30);
assert.equal(codex.invocations[0].output, "AUTHORITATIVE");
assert.equal(codex.invocations[0].result.stdout, undefined);

const oldCodex = detail([
  record(1, "tool.call", "old", { command: "old" }),
  record(2, "tool.output", "old", "one"),
  record(3, "tool.output", "old", "two"),
  record(4, "tool.result", "old", { stdout: "onetwo", status: "completed" }),
]);
assert.equal(oldCodex.invocations[0].updates.length, 2);
assert.equal(oldCodex.invocations[0].output, "onetwo");

const elevenCalls = [];
for (let index = 0; index < 11; index += 1) {
  elevenCalls.push(record(index * 2 + 1, "tool.call", `call-${index}`, { index }));
  elevenCalls.push(
    record(index * 2 + 2, "tool.result", `call-${index}`, {
      status: "completed",
    })
  );
}
assert.equal(detail(elevenCalls, 1).page_count, 2);
assert.equal(detail(elevenCalls, 1).invocations.length, 10);
assert.equal(detail(elevenCalls, 2).invocations.length, 1);

const localPath =
  "/Users/example/.oysterun/large_tool_calls/session/tool-output.jsonl";
const pathDetail = detail([
  record(1, "tool.call", "path", { command: "cat path" }),
  record(2, "tool.result", "path", { stdout: localPath, status: "completed" }),
]);
assert.equal(pathDetail.invocations[0].output, localPath);

const configDir = mkdtempSync(join(tmpdir(), "oysterun-p011-tool-continuation-"));
try {
  const store = createLargeToolCallStore({ configDir });
  const identity = {
    source_host_session_id: "session-1",
    source_matrix_room_id: "!room:oysterun.local",
    provider_turn_id: "turn-1",
    target_turn_id: "turn-1",
    grouping_key: "turn-1",
    grouping_key_kind: "provider_turn_id",
    consecutive_run_index: 1,
    storage_generation: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
  };
  store.registerToolRun({
    identity,
    firstRetainedMatrixEventId: "$1",
    provider: "codex",
  });
  store.appendToolEvent({
    identity,
    firstRetainedMatrixEventId: "$1",
    event: {
      provider: "codex",
      type: "tool.result",
      tool_call_id: "path",
      content: { stdout: localPath, status: "completed" },
    },
    semanticType: "tool.result",
    toolEventIndex: 2,
  });
  const pageTwo = store.resolveLargeToolOutput({
    sessionId: "session-1",
    matrixRoomId: "!room:oysterun.local",
    storageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
    retainedMatrixEventId: "$1",
    page: 2,
  });
  assert.equal(pageTwo.status, "ok");
  assert.equal(pageTwo.items[0].payload.stdout, localPath);
  const physical = normalizeContinuationToolPhysicalRecord(pageTwo.items[0]);
  assert.equal(physical.payload.stdout, localPath);
  assert.equal(physical.source, "host_sqlite");
  store.close();
} finally {
  rmSync(configDir, { recursive: true, force: true });
}

console.log("PASS P011 unified provider tool lifecycle detail aggregation");
