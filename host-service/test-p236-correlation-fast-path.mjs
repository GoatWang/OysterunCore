// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p236-correlation-"));
const configDir = join(tempRoot, "host");
mkdirSync(configDir, { recursive: true });
writeFileSync(
  join(configDir, "config.debug.json"),
  `${JSON.stringify({
    debug_host_artifact_writes_enabled: false,
    debug_routec_runtime_proof_artifacts_enabled: false,
  })}\n`
);
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_ARTIFACT_ROOT = join(tempRoot, "artifacts");

const {
  getRouteCCorrelationDiagnosticsForTest,
  getRouteCHost2IntakeProof,
  recordRouteCProviderAssistantSemanticResponse,
  recordRouteCSendResponse,
  registerRouteCOutboxCorrelation,
  resetRouteCCorrelationDiagnosticsForTest,
  writeRouteCHost2IntakeCancelabilityProof,
  writeRouteCProviderAssistantSemanticResponseProof,
} = await import(`./matrix-event-correlator.mjs?p236=${Date.now()}`);

function register({ session, room, txn, event }) {
  registerRouteCOutboxCorrelation({
    hostSessionId: session,
    matrixRoomId: room,
    matrixUserId: `@${session}:oysterun.local`,
    txnId: txn,
    eventType: "m.room.message",
    clientContent: { msgtype: "m.text", body: txn },
  });
  recordRouteCSendResponse({
    matrixRoomId: room,
    txnId: txn,
    responseBody: { event_id: event },
    forwardedContent: { msgtype: "m.text", body: txn },
  });
}

try {
  for (let index = 0; index < 2_000; index += 1) {
    register({
      session: `session-${index}`,
      room: `!room-${index}:oysterun.local`,
      txn: `txn-${index}`,
      event: `$event-${index}`,
    });
  }

  resetRouteCCorrelationDiagnosticsForTest();
  const target = getRouteCHost2IntakeProof({
    hostSessionId: "session-1999",
    matrixRoomId: "!room-1999:oysterun.local",
    serverEventId: "$event-1999",
  });
  assert.equal(target.matrix_txn_id, "txn-1999");
  let diagnostics = getRouteCCorrelationDiagnosticsForTest();
  assert.equal(diagnostics.exact_event_lookup_calls, 1);
  assert.equal(diagnostics.exact_event_lookup_candidate_checks, 1);
  assert.equal(diagnostics.exact_event_fallback_scans, 0);
  assert.equal(diagnostics.correlation_wide_proof_record_builds, 0);

  register({
    session: "isolated-a",
    room: "!shared-event-a:oysterun.local",
    txn: "isolated-txn-a",
    event: "$shared-event",
  });
  register({
    session: "isolated-b",
    room: "!shared-event-b:oysterun.local",
    txn: "isolated-txn-b",
    event: "$shared-event",
  });
  assert.equal(
    getRouteCHost2IntakeProof({
      hostSessionId: "isolated-a",
      matrixRoomId: "!shared-event-a:oysterun.local",
      serverEventId: "$shared-event",
    }).matrix_txn_id,
    "isolated-txn-a"
  );
  assert.equal(
    getRouteCHost2IntakeProof({
      hostSessionId: "isolated-b",
      matrixRoomId: "!shared-event-b:oysterun.local",
      serverEventId: "$shared-event",
    }).matrix_txn_id,
    "isolated-txn-b"
  );

  register({
    session: "collision-session",
    room: "!collision:oysterun.local",
    txn: "collision-first",
    event: "$collision-event",
  });
  register({
    session: "collision-session",
    room: "!collision:oysterun.local",
    txn: "collision-second",
    event: "$collision-event",
  });
  const collision = getRouteCHost2IntakeProof({
    hostSessionId: "collision-session",
    matrixRoomId: "!collision:oysterun.local",
    serverEventId: "$collision-event",
  });
  assert.equal(collision.matrix_txn_id, "collision-first");

  recordRouteCProviderAssistantSemanticResponse({
    hostSessionId: "session-1999",
    matrixRoomId: "!room-1999:oysterun.local",
    sourceServerEventId: "$event-1999",
    semanticEventId: "$assistant-1999",
    semanticTxnId: "assistant-txn-1999",
    semanticType: "message.assistant",
    semanticId: "semantic-1999",
    semanticContent: { body: "updated" },
    assistantBody: "updated",
    providerId: "debug-fixture",
    providerTurnId: "turn-1999",
    providerTurnIdKind: "provider_reported_turn_id",
  });
  const updated = getRouteCHost2IntakeProof({
    hostSessionId: "session-1999",
    matrixRoomId: "!room-1999:oysterun.local",
    serverEventId: "$event-1999",
  });
  assert.equal(updated.assistant_semantic_event_id, "$assistant-1999");
  assert.equal(updated.provider_turn_id, "turn-1999");

  diagnostics = getRouteCCorrelationDiagnosticsForTest();
  assert.equal(diagnostics.correlation_wide_proof_record_builds, 0);
  assert.equal(diagnostics.correlation_count, 2_004);
  assert.equal(diagnostics.exact_event_index_key_count, 2_003);

  writeFileSync(
    join(configDir, "config.debug.json"),
    `${JSON.stringify({
      debug_host_artifact_writes_enabled: true,
      debug_routec_runtime_proof_artifacts_enabled: true,
    })}\n`
  );
  resetRouteCCorrelationDiagnosticsForTest();
  const intakeProofPath = writeRouteCHost2IntakeCancelabilityProof();
  const assistantProofPath = writeRouteCProviderAssistantSemanticResponseProof();
  const intakeProof = JSON.parse(readFileSync(intakeProofPath, "utf8"));
  const assistantProof = JSON.parse(readFileSync(assistantProofPath, "utf8"));
  assert.equal(intakeProof.proofs.length, 2_004);
  assert.equal(assistantProof.proofs.length, 2_004);
  assert.equal(
    assistantProof.proofs.find(
      (proof) => proof.host_session_id === "session-1999"
    ).assistant_semantic_event_id,
    "$assistant-1999"
  );
  diagnostics = getRouteCCorrelationDiagnosticsForTest();
  assert.equal(diagnostics.correlation_wide_proof_record_builds, 4_008);
  process.stdout.write(`${JSON.stringify(diagnostics, null, 2)}\n`);
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
