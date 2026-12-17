// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import {
  ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
  createLargeToolCallStore,
} from "./large-tool-call-store.mjs";
import {
  buildUnifiedToolLifecycleDetail,
  normalizeContinuationToolPhysicalRecord,
  normalizeMatrixToolPhysicalRecord,
} from "./unified-tool-lifecycle-detail.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..");
const webChatRoot = join(repoRoot, "dev/client/web-chat");

const identity = {
  source_host_session_id: "session-p019",
  source_matrix_room_id: "!p019:oysterun.local",
  provider_turn_id: "turn-p019",
  target_turn_id: "turn-p019",
  grouping_key: "turn-p019",
  grouping_key_kind: "provider_turn_id",
  consecutive_run_index: 1,
  storage_generation: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
};
const matrixEventId = "$p019-first";

function continuationEvent({ type, callId, command = null, result = null }) {
  return {
    provider: "codex",
    type,
    tool_call_id: callId,
    tool_name: "exec_command",
    ...(command ? { tool_input: { command } } : {}),
    ...(result ? { tool_content: result } : {}),
    routec_matrix_delivery: {
      provider_turn_id: identity.provider_turn_id,
      target_turn_id: identity.target_turn_id,
    },
  };
}

const configDir = mkdtempSync(join(tmpdir(), "oysterun-p019-tool-detail-"));
let detail;
try {
  const store = createLargeToolCallStore({ configDir });
  store.registerToolRun({
    identity,
    firstRetainedMatrixEventId: matrixEventId,
    provider: "codex",
  });
  const continuationEvents = [
    continuationEvent({ type: "tool.call", callId: "call-B", command: "pwd" }),
    continuationEvent({
      type: "tool.result",
      callId: "call-B",
      result: { stdout: "/tmp", exit_code: 0 },
    }),
    continuationEvent({
      type: "tool.result",
      callId: "call-A",
      result: { stdout: "alpha", exit_code: 0 },
    }),
  ];
  continuationEvents.forEach((event, offset) => {
    store.appendToolEvent({
      identity,
      firstRetainedMatrixEventId: matrixEventId,
      event,
      semanticType: event.type,
      toolEventIndex: offset + 2,
    });
  });

  const resolved = store.resolveLargeToolRun({
    sessionId: identity.source_host_session_id,
    matrixRoomId: identity.source_matrix_room_id,
    storageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
    retainedMatrixEventId: matrixEventId,
  });
  assert.equal(resolved.status, "ok");
  const matrixRecord = normalizeMatrixToolPhysicalRecord({
    physicalIndex: 1,
    event: {
      event_id: matrixEventId,
      origin_server_ts: Date.now(),
      content: {
        body: "echo alpha",
        "org.oysterun.semantic.v1": {
          semantic_type: "tool.call",
          provider_id: "codex",
          provider_turn_id: identity.provider_turn_id,
          target_turn_id: identity.target_turn_id,
          tool_name: "exec_command",
          tool_call_id: "call-A",
          tool_input: { command: "echo alpha" },
          tool_storage_generation: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
        },
      },
    },
  });
  const continuationRecords = resolved.continuation_records.map(
    normalizeContinuationToolPhysicalRecord,
  );
  detail = buildUnifiedToolLifecycleDetail({
    sessionId: identity.source_host_session_id,
    matrixRoomId: identity.source_matrix_room_id,
    matrixEventId,
    physicalRecords: [matrixRecord, ...continuationRecords],
    page: 1,
    pageSize: 10,
  });
  assert.equal(detail.physical_event_count, 4);
  assert.equal(detail.logical_invocation_count, 2);
  assert.deepEqual(
    detail.invocations.map((invocation) => invocation.tool_call_id),
    ["call-A", "call-B"],
  );
  assert.equal(detail.invocations[0].call.command, "echo alpha");
  assert.equal(detail.invocations[0].output, "alpha");
  assert.equal(detail.invocations[1].call.command, "pwd");
  assert.equal(detail.invocations[1].output, "/tmp");
  store.close();
} finally {
  rmSync(configDir, { recursive: true, force: true });
}

const contractPath = join(
  webChatRoot,
  "src/oysterun/OysterunToolDetailResponseContract.ts",
);
const require = createRequire(import.meta.url);
const typescript = require(join(webChatRoot, "node_modules/typescript"));
const transpiledContract = typescript.transpileModule(
  readFileSync(contractPath, "utf8"),
  {
    compilerOptions: {
      module: typescript.ModuleKind.ESNext,
      target: typescript.ScriptTarget.ES2020,
    },
  },
).outputText;
const contractModule = await import(
  `data:text/javascript;base64,${Buffer.from(transpiledContract).toString("base64")}`
);
const assertResponse =
  contractModule.assertOysterunToolEventDetailResponseContract;

const currentResponse = {
  ...detail,
  status: "ok",
  tool_storage_generation: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
  continuation_storage_kind: "host_tool_event_continuation_sqlite",
  matrix_retained_plus_sqlite_continuation: true,
};
assert.equal(
  assertResponse(currentResponse, {
    toolStorageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
    page: 1,
  }),
  currentResponse,
);

const staleStageOneResponse = { ...detail, status: "ok" };
assert.throws(
  () =>
    assertResponse(staleStageOneResponse, {
      toolStorageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
      page: 1,
    }),
  /older Tool Detail pipeline.*Restart the Oysterun Host/,
);
assert.throws(
  () =>
    assertResponse({ ...currentResponse, page: 2 }, {
      toolStorageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
      page: 1,
    }),
  /older Tool Detail pipeline/,
);
assert.throws(
  () =>
    assertResponse({ ...currentResponse, invocations: [] }, {
      toolStorageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
      page: 1,
    }),
  /older Tool Detail pipeline/,
);

const hostClientSource = readFileSync(
  join(webChatRoot, "src/oysterun/OysterunHostClient.ts"),
  "utf8",
);
const semanticRendererSource = readFileSync(
  join(webChatRoot, "src/oysterun/OysterunSemanticRenderer.tsx"),
  "utf8",
);
const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
assert(
  hostClientSource.includes(
    "assertOysterunToolEventDetailResponseContract<OysterunToolEventDetailResponse>",
  ),
);
assert(
  serverSource.includes(
    "matrix_retained_plus_sqlite_continuation:",
  ),
);
assert(
  serverSource.includes(
    "storageGeneration !== ROUTEC_TOOL_STORAGE_GENERATION_SQLITE",
  ),
);
assert(
  semanticRendererSource.includes("invocations.map((invocation, index) =>"),
);

console.log("PASS P019 tool detail pipeline completeness and stale Host guard");
