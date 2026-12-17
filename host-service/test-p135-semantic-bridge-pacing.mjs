// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ROUTEC_P135_SEMANTIC_BRIDGE_BATCH_MAX_EVENTS,
  ROUTEC_P135_SEMANTIC_BRIDGE_FLUSH_DELAY_MS,
  buildRouteCP135SemanticWritePacing,
  flushRouteCP135SemanticBridgeBatch,
  takeRouteCP135SemanticBridgeBatch,
} from "./routec-p135-semantic-bridge-pacing.mjs";

const events = Array.from({ length: 26 }, (_, index) => ({
  type: "message.assistant",
  body: `payload-${index + 1}`,
}));
const firstBatch = takeRouteCP135SemanticBridgeBatch(events);
assert.equal(firstBatch.length, 25);
assert.deepEqual(events, [{ type: "message.assistant", body: "payload-26" }]);

const pacing = buildRouteCP135SemanticWritePacing({
  queueKey: "session\u001froom\u001fturn",
  batchIndex: 1,
  batchEventCount: firstBatch.length,
  batchEventIndex: 25,
  queuedAt: "2026-11-08T00:00:00.000Z",
  stableHash: () => "0123456789abcdef0123456789abcdef",
});
assert.deepEqual(
  {
    max: ROUTEC_P135_SEMANTIC_BRIDGE_BATCH_MAX_EVENTS,
    delay: ROUTEC_P135_SEMANTIC_BRIDGE_FLUSH_DELAY_MS,
    count: pacing.batch_event_count,
    index: pacing.batch_event_index,
    storageBatch: pacing.storage_batch_commit_used,
    durable: pacing.individual_durable_matrix_events_preserved,
    lifecycleChanged: pacing.provider_lifecycle_policy_changed,
    budgetChanged: pacing.matrix_budget_semantics_changed,
    dropped: pacing.payload_drop_or_truncation_used,
    rawLogged: pacing.raw_provider_or_tool_payload_logged,
  },
  {
    max: 25,
    delay: 50,
    count: 25,
    index: 25,
    storageBatch: true,
    durable: true,
    lifecycleChanged: false,
    budgetChanged: false,
    dropped: false,
    rawLogged: false,
  }
);

async function driveRealFlush({ count, diagnosticsEnabled }) {
  const queue = {
    key: "session\u001froom\u001fturn",
    events: Array.from({ length: count }, (_, index) => ({
      type: "message.assistant",
      sequence: index + 1,
      routec_semantic_write_pacing: { stale: true },
    })),
    batchIndex: 0,
  };
  const batches = [];
  const written = [];
  while (queue.events.length > 0) {
    let batchWrites;
    await flushRouteCP135SemanticBridgeBatch({
      queue,
      batchMaxEvents: ROUTEC_P135_SEMANTIC_BRIDGE_BATCH_MAX_EVENTS,
      diagnosticsEnabled,
      runStorageBatch: async (operation) => {
        batchWrites = [];
        batches.push(batchWrites);
        await operation();
      },
      writeSemanticEvent: async (event) => {
        batchWrites.push(event.sequence);
        written.push(event);
      },
      stableHash: () => "0123456789abcdef0123456789abcdef",
      queuedAt: "2026-11-08T00:00:00.000Z",
    });
  }
  return { batches, written };
}

const diagnosticsOn = await driveRealFlush({ count: 51, diagnosticsEnabled: true });
assert.deepEqual(diagnosticsOn.batches.map((batch) => batch.length), [25, 25, 1]);
assert.deepEqual(diagnosticsOn.batches.flat(), Array.from({ length: 51 }, (_, index) => index + 1));
for (const [index, event] of diagnosticsOn.written.entries()) {
  assert.equal(event.routec_semantic_write_pacing.batch_max_events, 25);
  assert.equal(event.routec_semantic_write_pacing.batch_event_index, (index % 25) + 1);
  assert.equal(event.routec_semantic_write_pacing.storage_batch_commit_used, true);
}

const diagnosticsOff = await driveRealFlush({ count: 26, diagnosticsEnabled: false });
assert.deepEqual(diagnosticsOff.batches.map((batch) => batch.length), [25, 1]);
assert.ok(diagnosticsOff.written.every((event) => !("routec_semantic_write_pacing" in event)));

const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
assert.match(
  serverSource,
  /const diagnosticsEnabled = isRouteCChatLivenessDiagnosticsEnabled\(\);[\s\S]*flushRouteCP135SemanticBridgeBatch\(\{[\s\S]*queue,[\s\S]*batchMaxEvents: ROUTEC_P135_SEMANTIC_BRIDGE_BATCH_MAX_EVENTS,[\s\S]*diagnosticsEnabled,[\s\S]*runStorageBatch: runRouteCMatrixStorageWriteBatch,[\s\S]*writeSemanticEvent: routeCP82WriteSemanticBridgeEvent/,
  "server must drive the tested P135 flush with the live diagnostics gate and real storage writer"
);

console.log("PASS P135 semantic bridge pacing runtime contract");
