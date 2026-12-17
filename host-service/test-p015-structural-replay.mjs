// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import {
  assertStructuralReplayDiversity,
  auditStructuralReplayMatrixRows,
  buildSanitizedStructuralReplayManifest,
  validateStructuralReplayManifest,
} from "./debug-routec-structural-replay.mjs";
import {
  DebugRouteCStructuralReplayProviderAdapter,
  DebugRouteCStructuralReplayProviderSession,
} from "./adapters/debug-routec-structural-replay-provider-adapter.mjs";
import { buildOysterunSemanticMatrixContent } from "./matrix-event-writer.mjs";
import { getProvider, listProviders } from "./provider-registry.mjs";

const serviceCommonSource = readFileSync(
  new URL("../tool_scripts/oysterun_service_common.sh", import.meta.url),
  "utf8"
);
assert(
  serviceCommonSource.includes("OYSTERUN_DEBUG_ROUTEC_STRUCTURAL_REPLAY_MANIFEST_PATH"),
  "the isolated Host launcher must preserve the structural replay manifest path"
);
assert(
  serviceCommonSource.includes("OYSTERUN_DEBUG_ROUTEC_STRUCTURAL_REPLAY_BATCH_DELAY_MS"),
  "the isolated Host launcher must preserve the structural replay batch delay"
);

const HUMAN = "@private-owner:private.example";

function row({
  sender,
  semanticType,
  body,
  timestamp,
  callId = null,
  isState = 0,
  msgtype = "m.text",
}) {
  return {
    sender,
    semantic_type: semanticType,
    is_state: isState,
    origin_server_ts: timestamp,
    content_json: JSON.stringify({
      msgtype,
      body,
      "org.oysterun.semantic.v1": callId
        ? { semantic_type: semanticType, tool_call_id: callId }
        : { semantic_type: semanticType },
    }),
  };
}

const sourceRows = [
  row({
    sender: HUMAN,
    semanticType: "m.room.message",
    body: "private prompt https://private.example",
    timestamp: 1,
  }),
  row({
    sender: "@assistant:private.example",
    semanticType: "message.assistant",
    body: "private assistant",
    timestamp: 2,
  }),
  row({
    sender: "@tool:private.example",
    semanticType: "tool.call",
    body: "/Users/private/project",
    timestamp: 3,
    callId: "private-call-a",
  }),
  row({
    sender: "@tool:private.example",
    semanticType: "tool.output",
    body: "private token abc",
    timestamp: 5,
    callId: "private-call-a",
  }),
  row({
    sender: "@tool:private.example",
    semanticType: "tool.result",
    body: "private result",
    timestamp: 20,
    callId: "private-call-a",
  }),
  row({
    sender: "@assistant:private.example",
    semanticType: "thinking.reasoning",
    body: "private thinking",
    timestamp: 22,
  }),
  row({
    sender: HUMAN,
    semanticType: "m.room.message",
    body: "second private prompt",
    timestamp: 50,
  }),
  row({
    sender: "@host:private.example",
    semanticType: "session_lifecycle",
    body: "private lifecycle",
    timestamp: 51,
  }),
  row({
    sender: "@tool:private.example",
    semanticType: "tool.failure",
    body: "private failure",
    timestamp: 60,
    callId: "private-call-b",
  }),
  row({
    sender: "@assistant:private.example",
    semanticType: "message.assistant",
    body: "private final",
    timestamp: 70,
  }),
];

const manifest = buildSanitizedStructuralReplayManifest({
  rows: sourceRows,
  humanSender: HUMAN,
});
assert.equal(manifest.turns.length, 2);
assert.equal(manifest.turns[0].events.length, 5);
assert.equal(manifest.turns[0].events[1].call_ref, "call-000001");
assert.equal(manifest.turns[0].events[3].call_ref, "call-000001");
assert.equal(manifest.turns[1].events[1].call_ref, "call-000002");
const serialized = JSON.stringify(manifest);
for (const privateValue of [
  "private prompt",
  "private assistant",
  "private token",
  "/Users/private",
  "private.example",
  "private-call-a",
]) {
  assert.equal(serialized.includes(privateValue), false, privateValue);
}
assert.deepEqual(
  buildSanitizedStructuralReplayManifest({
    rows: sourceRows,
    humanSender: HUMAN,
  }),
  manifest
);
assert.equal(validateStructuralReplayManifest(manifest), manifest);
assert.throws(
  () => validateStructuralReplayManifest({ ...manifest, checksum: "bad" }),
  /checksum mismatch/
);
assert.throws(
  () => assertStructuralReplayDiversity(manifest),
  /lacks required diversity/
);

const diverseRows = [];
let diverseTimestamp = 100;
const addDiverseRow = (options) => {
  diverseTimestamp += 1;
  diverseRows.push(row({ timestamp: diverseTimestamp, ...options }));
};
addDiverseRow({
  sender: HUMAN,
  semanticType: "m.room.message",
  body: "owner one",
});
addDiverseRow({
  sender: "@assistant:fixture",
  semanticType: "message.assistant",
  body: "assistant",
});
for (let index = 0; index < 3; index += 1) {
  addDiverseRow({
    sender: "@tool:fixture",
    semanticType: "tool.call",
    body: "tool",
  });
}
addDiverseRow({
  sender: "@assistant:fixture",
  semanticType: "thinking.reasoning",
  body: "thinking",
});
addDiverseRow({
  sender: "@host:fixture",
  semanticType: "session_lifecycle",
  body: "lifecycle",
});
addDiverseRow({
  sender: "@control:fixture",
  semanticType: "control.request",
  body: "request",
});
addDiverseRow({
  sender: "@control:fixture",
  semanticType: "control.outcome",
  body: "outcome",
});
addDiverseRow({
  sender: HUMAN,
  semanticType: "m.room.message",
  body: "owner two",
});
addDiverseRow({
  sender: "@assistant:fixture",
  semanticType: "message.assistant",
  body: "assistant one",
});
addDiverseRow({
  sender: "@assistant:fixture",
  semanticType: "message.assistant",
  body: "assistant two",
});
for (let index = 0; index < 10; index += 1) {
  addDiverseRow({
    sender: "@tool:fixture",
    semanticType: "tool.output",
    body: "tool",
  });
}
addDiverseRow({
  sender: HUMAN,
  semanticType: "m.room.message",
  body: "owner three",
});
addDiverseRow({
  sender: "@assistant:fixture",
  semanticType: "message.assistant",
  body: "assistant",
});
for (let index = 0; index < 11; index += 1) {
  addDiverseRow({
    sender: "@tool:fixture",
    semanticType: "tool.result",
    body: "tool",
  });
}
const diverseManifest = buildSanitizedStructuralReplayManifest({
  rows: diverseRows,
  humanSender: HUMAN,
});
assert.deepEqual(assertStructuralReplayDiversity(diverseManifest), {
  single_assistant_turns: 2,
  multiple_assistant_turns: 1,
  tool_runs_below_10: 1,
  tool_runs_equal_10: 1,
  tool_runs_above_10: 1,
  max_tool_run_length: 11,
  thinking_events: 1,
  lifecycle_events: 1,
  control_events: 2,
});

const matrixSemantic = (providerTurnId, completionState = null) =>
  JSON.stringify({
    body: completionState ? "Provider turn completed." : "Replay event",
    "org.oysterun.semantic.v1": {
      provider_turn_id: providerTurnId,
      provider_completion_state: completionState,
    },
  });
const orderedMatrixRows = [
  {
    semantic_type: "message.user",
    content_json: JSON.stringify({ body: "P015 Owner #0001 [test]" }),
  },
  {
    semantic_type: "message.assistant",
    content_json: matrixSemantic("debug-routec-structural-replay-turn-000001"),
  },
  {
    semantic_type: "session_lifecycle",
    content_json: matrixSemantic(
      "debug-routec-structural-replay-turn-000001",
      "turn_completed"
    ),
  },
  {
    semantic_type: "message.user",
    content_json: JSON.stringify({ body: "P015 Owner #0002 [test]" }),
  },
  {
    semantic_type: "tool.call",
    content_json: matrixSemantic("debug-routec-structural-replay-turn-000002"),
  },
  {
    semantic_type: "session_lifecycle",
    content_json: matrixSemantic(
      "debug-routec-structural-replay-turn-000002",
      "turn_completed"
    ),
  },
];
assert.deepEqual(auditStructuralReplayMatrixRows(orderedMatrixRows), {
  owner_event_count: 2,
  provider_event_count: 4,
  completed_turn_count: 2,
  ordering_valid: true,
});
assert.throws(
  () =>
    auditStructuralReplayMatrixRows([
      ...orderedMatrixRows.slice(0, 3),
      orderedMatrixRows[3],
      {
        semantic_type: "message.assistant",
        content_json: matrixSemantic(
          "debug-routec-structural-replay-turn-000001"
        ),
      },
      ...orderedMatrixRows.slice(4),
    ]),
  /crossed Owner boundary/
);

assert.equal(getProvider("debug-routec-structural-replay"), null);
assert.equal(
  listProviders({
    config: { debug_routec_structural_replay_provider_enabled: true },
  }).some(
    (provider) =>
      provider.id === "debug-routec-structural-replay" &&
      provider.capabilities.resume === true
  ),
  true
);
assert.equal(
  new DebugRouteCStructuralReplayProviderAdapter({ manifest }).supportsResume(),
  true
);
assert.throws(
  () =>
    new DebugRouteCStructuralReplayProviderAdapter({
      manifest,
      env: { OYSTERUN_DEBUG_ROUTEC_STRUCTURAL_REPLAY_BATCH_DELAY_MS: "invalid" },
    }).startSession({
      sessionId: "invalid-delay",
      cwd: "/tmp",
      agentId: "invalid-delay-agent",
      model: null,
    }),
  /must be an integer from 0 to 60000/
);
const delayedAdapterSession = new DebugRouteCStructuralReplayProviderAdapter({
  manifest,
  env: { OYSTERUN_DEBUG_ROUTEC_STRUCTURAL_REPLAY_BATCH_DELAY_MS: "25" },
}).startSession({
  sessionId: "delayed-adapter",
  cwd: "/tmp",
  agentId: "delayed-adapter-agent",
  model: null,
});
assert.equal(delayedAdapterSession._batchDelayMs, 25);
delayedAdapterSession.stop();
const serverSource = readFileSync(
  new URL("./server.mjs", import.meta.url),
  "utf8"
);
const sameSessionResumeStart = serverSource.indexOf(
  'if (req.method === "POST" && path === "/session/resume")'
);
assert(sameSessionResumeStart >= 0, "missing POST /session/resume route");
const sameSessionResumeEnd = serverSource.indexOf(
  "    // ── GET /sessions ─",
  sameSessionResumeStart
);
const sameSessionResumeSource = serverSource.slice(
  sameSessionResumeStart,
  sameSessionResumeEnd > sameSessionResumeStart
    ? sameSessionResumeEnd
    : serverSource.length
);
assert.match(
  sameSessionResumeSource,
  /const sourceRuntime = normalizeString\(sourceRecord\.runtime\)[\s\S]*?const resumeProvider = sourceRuntime[\s\S]*?resolveProviderResumeMetadataFromHistory/
);
assert.match(
  sameSessionResumeSource,
  /buildSessionSetupProviderModelPermissionFields\(\{[\s\S]*?requestedProvider: resumeProvider/
);
assert.match(
  sameSessionResumeSource,
  /HOST_SESSION_RESUME_IDENTITY_KIND[\s\S]*?normalizeString\(sourceRecord\.model\)[\s\S]*?buildSessionSetupProviderModelPermissionProof\(\{[\s\S]*?body: resumeProofBody[\s\S]*?requestedProvider: resumeProvider/
);

const session = new DebugRouteCStructuralReplayProviderSession({
  id: "test-session",
  cwd: "/tmp",
  agentId: "test-agent",
  manifest,
  batchDelayMs: 1,
  batchSize: 2,
});
const events = [];
session.on("event", (event) => events.push(event));
await once(session, "event");
session.send("P015 Owner #0001 [test]");
while (!events.some((event) => event.type === "turn.completed")) {
  await new Promise((resolveWait) => setTimeout(resolveWait, 5));
}
assert.deepEqual(
  events
    .filter((event) =>
      [
        "message.assistant",
        "message.thinking",
        "tool.call",
        "tool.output",
        "tool.result",
      ].includes(event.type)
    )
    .map((event) => event.type),
  [
    "message.assistant",
    "tool.call",
    "tool.output",
    "tool.result",
    "message.thinking",
  ]
);
assert.equal(
  events.filter((event) => event.type === "tool.call")[0].call_id,
  events.filter((event) => event.type === "tool.result")[0].call_id
);
session.stop();

const controlSession = new DebugRouteCStructuralReplayProviderSession({
  id: "control-test-session",
  cwd: "/tmp",
  agentId: "control-test-agent",
  manifest: diverseManifest,
  batchDelayMs: 1,
  batchSize: 20,
});
const controlEvents = [];
controlSession.on("event", (event) => controlEvents.push(event));
await once(controlSession, "event");
controlSession.send("P015 Owner #0001 [cycle 1, source turn 0001]");
while (!controlEvents.some((event) => event.type === "turn.completed")) {
  await new Promise((resolveWait) => setTimeout(resolveWait, 5));
}
const controlRequest = controlEvents.find(
  (event) => event.type === "control.request"
);
const controlOutcome = controlEvents.find(
  (event) => event.type === "control.outcome"
);
assert.equal(controlRequest?.control_kind, "permissions");
assert.equal(controlRequest?.control_family, "provider_request");
assert.equal(controlRequest?.control_origin, "provider");
assert.deepEqual(controlRequest?.allowed_actions, ["accept", "reject"]);
assert.equal(controlRequest?.expires_at, "1970-01-01T00:00:00.000Z");
assert.equal(
  controlOutcome?.control_request_id,
  controlRequest?.control_request_id
);
assert.equal(controlOutcome?.control_family, "provider_request");
assert.equal(controlOutcome?.control_origin, "host");
assert.equal(controlOutcome?.outcome, "accepted");
for (const controlEvent of [controlRequest, controlOutcome]) {
  const matrixContent = buildOysterunSemanticMatrixContent({
    semanticType: controlEvent.type,
    body: controlEvent.semantic_body,
    correlation: controlEvent,
  });
  assert.equal(
    matrixContent["org.oysterun.semantic.v1"].control_family,
    "provider_request"
  );
}
controlSession.stop();

console.log("P015 structural replay focused tests passed");
