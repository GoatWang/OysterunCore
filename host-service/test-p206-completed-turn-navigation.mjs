// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  MATRIX_COMPLETED_TURN_CANDIDATE_INDEX,
  MATRIX_COMPLETED_TURN_COMPLETION_INDEX,
  ensureCompletedTurnNavigationIndexMigration,
  getRouteCMatrixSQLiteStorageHealth,
  openRouteCMatrixSQLiteStore,
} from "./routec-matrix-sqlite-store.mjs";
import {
  explainCompletedTurnFinalMessageSelectorForTest,
  readCompletedTurnFinalMessageNeighborsFromSQLite,
} from "./completed-turn-navigation.mjs";

const root = mkdtempSync(join(tmpdir(), "oysterun-p206-navigation-"));
const jsonStoragePath = join(root, "matrix", "homeserver.db");
mkdirSync(dirname(jsonStoragePath), { recursive: true });
const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
ensureCompletedTurnNavigationIndexMigration(db);

const roomId = "!p206:oysterun.local";
const sessionId = "p206-session";
db.prepare(
  `INSERT INTO matrix_rooms(
     room_id, host_session_id, host_agent_id, matrix_user_id,
     actor_registry_version, actor_registry_source_of_truth,
     committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
).run(
  roomId,
  sessionId,
  "p206-agent",
  "@p206:oysterun.local",
  "routec.v1",
  "fixture",
  "matrix_sender",
  1,
  new Date(0).toISOString(),
  0
);

const insert = db.prepare(
  `INSERT INTO matrix_events(
     event_id, room_id, type, sender, stream_seq, state_key, is_state,
     origin_server_ts, semantic_type, search_text, content_json, unsigned_json
   ) VALUES (?, ?, 'm.room.message', '@assistant:oysterun.local', ?, NULL, 0,
             ?, ?, '', ?, ?)`
);

function candidate(seq, turnId, semanticType, body, { delta = false } = {}) {
  insert.run(
    `$p206_candidate_${seq}`,
    roomId,
    seq,
    1_788_000_000_000 + seq,
    semanticType,
    JSON.stringify({
      msgtype: "m.text",
      body,
      ...(delta ? { delta: true } : {}),
      "org.oysterun.semantic.v1": {
        semantic_type: semanticType,
        provider_turn_id: turnId,
        provider_completion_marker:
          "oysterun_provider_complete_message_notification_v1",
        provider_completion_state: "pending_turn_completion",
        host_session_id: sessionId,
        matrix_room_id: roomId,
      },
    }),
    JSON.stringify({ host_session_id: sessionId })
  );
}

function completion(seq, turnId, status = "completed") {
  const successful = status === "completed";
  insert.run(
    `$p206_completion_${seq}`,
    roomId,
    seq,
    1_788_000_000_000 + seq,
    "status",
    JSON.stringify({
      msgtype: "m.text",
      body: `${turnId} ${status}`,
      "org.oysterun.semantic.v1": {
        semantic_type: "status",
        provider_turn_id: turnId,
        provider_completion_turn_id: turnId,
        provider_completion_marker:
          "oysterun_provider_complete_message_notification_v1",
        provider_completion_state: successful ? "turn_completed" : "turn_failed",
        provider_completion_success: successful,
        provider_completion_status: status,
        host_session_id: sessionId,
        matrix_room_id: roomId,
      },
    }),
    JSON.stringify({ host_session_id: sessionId })
  );
}

candidate(1, "turn-1", "message.assistant", "first answer");
candidate(2, "turn-1", "tool.result", "last output for turn one");
completion(3, "turn-1");
candidate(4, "turn-failed", "message.assistant", "must be skipped");
completion(5, "turn-failed", "failed");
candidate(6, "turn-2", "message.assistant", "turn two answer");
completion(7, "turn-2");

const insertNoise = db.prepare(
  `INSERT INTO matrix_events(
     event_id, room_id, type, sender, stream_seq, state_key, is_state,
     origin_server_ts, semantic_type, search_text, content_json, unsigned_json
   ) VALUES (?, ?, 'm.room.message', '@system:oysterun.local', ?, NULL, 0,
             ?, 'status', '', '{"msgtype":"m.text","body":"noise"}', '{}')`
);
db.transaction(() => {
  for (let seq = 8; seq <= 200_108; seq += 1) {
    insertNoise.run(`$p206_noise_${seq}`, roomId, seq, 1_788_000_000_000 + seq);
  }
})();
candidate(200_109, "turn-3", "message.assistant", "far completed answer");
completion(200_110, "turn-3");

const aroundTurnTwo = readCompletedTurnFinalMessageNeighborsFromSQLite(db, {
  roomId,
  hostSessionId: sessionId,
  anchorEventId: "$p206_candidate_6",
});
assert.equal(aroundTurnTwo.status, "ok");
assert.equal(aroundTurnTwo.previous.event_id, "$p206_candidate_2");
assert.equal(aroundTurnTwo.next.event_id, "$p206_candidate_200109");
assert.equal(aroundTurnTwo.previous.provider_turn_id, "turn-1");
assert.equal(aroundTurnTwo.next.provider_turn_id, "turn-3");
assert.equal(aroundTurnTwo.proof.raw_event_scan_limit, null);

const latest = readCompletedTurnFinalMessageNeighborsFromSQLite(db, {
  roomId,
  hostSessionId: sessionId,
  anchorPosition: "latest",
});
assert.equal(latest.previous.event_id, "$p206_candidate_200109");
assert.equal(latest.next, null);

for (const direction of ["previous", "next"]) {
  const plan = explainCompletedTurnFinalMessageSelectorForTest(db, {
    roomId,
    anchorSeq: 6,
    direction,
  });
  const detail = plan.map((row) => row.detail).join("\n");
  assert.match(detail, new RegExp(MATRIX_COMPLETED_TURN_CANDIDATE_INDEX));
  assert.match(detail, new RegExp(MATRIX_COMPLETED_TURN_COMPLETION_INDEX));
}

const beforeMigrationCount = db.prepare("SELECT COUNT(*) AS count FROM matrix_events").get().count;
db.exec(`DROP INDEX ${MATRIX_COMPLETED_TURN_CANDIDATE_INDEX}`);
db.exec(`DROP INDEX ${MATRIX_COMPLETED_TURN_COMPLETION_INDEX}`);
db.prepare("DELETE FROM matrix_schema_meta WHERE key = ?").run(
  "completed_turn_navigation_index_version"
);
db.prepare(
  `INSERT INTO matrix_schema_meta(key, value) VALUES ('next_stream_seq', ?)
   ON CONFLICT(key) DO UPDATE SET value = excluded.value`
).run(String(200_111));
db.close();

const pending = getRouteCMatrixSQLiteStorageHealth({ jsonStoragePath });
assert.equal(pending.storage_ready, true);
assert.equal(pending.navigation_indexes_ready, false);
assert.equal(
  pending.migration_status,
  "validated_existing_sqlite_navigation_indexes_optional_absent"
);
const sizeBeforeMigrationBytes = statSync(pending.sqlite_storage_path).size;
const unindexed = openRouteCMatrixSQLiteStore({ jsonStoragePath });
const unindexedAroundTurnTwo = readCompletedTurnFinalMessageNeighborsFromSQLite(
  unindexed,
  {
    roomId,
    hostSessionId: sessionId,
    anchorEventId: "$p206_candidate_6",
  }
);
assert.equal(unindexedAroundTurnTwo.status, "ok");
assert.equal(unindexedAroundTurnTwo.previous.event_id, "$p206_candidate_2");
assert.equal(unindexedAroundTurnTwo.next.event_id, "$p206_candidate_200109");
const migrationStartedAtMs = performance.now();
const migration = ensureCompletedTurnNavigationIndexMigration(unindexed);
const measuredMigrationDurationMs = performance.now() - migrationStartedAtMs;
unindexed.close();
const migrated = getRouteCMatrixSQLiteStorageHealth({ jsonStoragePath });
assert.equal(migrated.storage_ready, true);
assert.equal(migrated.navigation_indexes_ready, true);
const sizeAfterMigrationBytes = statSync(migrated.sqlite_storage_path).size;
const reopened = openRouteCMatrixSQLiteStore({ jsonStoragePath });
assert.equal(
  reopened.prepare("SELECT COUNT(*) AS count FROM matrix_events").get().count,
  beforeMigrationCount
);

const repoRoot = join(import.meta.dirname, "..");
const serverSource = readFileSync(join(repoRoot, "host-service/server.mjs"), "utf8");
const sqliteStoreSource = readFileSync(
  join(repoRoot, "host-service/routec-matrix-sqlite-store.mjs"),
  "utf8"
);
const navigationSource = readFileSync(
  join(repoRoot, "host-service/completed-turn-navigation.mjs"),
  "utf8"
);
assert.doesNotMatch(
  sqliteStoreSource,
  /completed-turn navigation index migration is required/
);
const forcedNavigationIndexes = [
  ...navigationSource.matchAll(/INDEXED BY\s+\$\{([^}]+)\}/g),
].map((match) => match[1]);
assert.deepEqual(forcedNavigationIndexes, [
  "MATRIX_COMPLETED_TURN_COMPLETION_INDEX",
]);
assert.match(
  navigationSource,
  /readCompletedTurnNavigationIndexCapabilities\(db\)[^]*hasSuccessfulCompletion/
);
const bootstrapOffset = serverSource.indexOf(
  "const STARTUP_MATRIX_STORAGE_READINESS"
);
const callbackStoreOffset = serverSource.indexOf("const callbackStore");
assert.ok(bootstrapOffset >= 0 && bootstrapOffset < callbackStoreOffset);
assert.equal(
  [...serverSource.matchAll(/ensureRouteCMatrixStorageReadyBeforeHostListen\(\)/g)]
    .length,
  1
);

const hostClientSource = readFileSync(
  join(repoRoot, "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
  "utf8"
);
const timelineSource = readFileSync(
  join(repoRoot, "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"),
  "utf8"
);
assert.match(serverSource, /path === "\/session\/completed-message-neighbors"/);
assert.match(serverSource, /ensureRouteCMatrixStorageReadyBeforeHostListen\(\)/);
assert.doesNotMatch(serverSource, /path === "\/session\/host-owner-message-neighbors"/);
assert.match(hostClientSource, /getOysterunCompletedMessageNeighbors/);
assert.match(hostClientSource, /\/session\/completed-message-neighbors/);
assert.match(timelineSource, /Previous completed message/);
assert.match(timelineSource, /Next completed message/);
assert.match(timelineSource, /data-oysterun-routec-completed-message-neighbor-nav/);

reopened.close();
console.log(
  JSON.stringify({
    schema_version: "p206.completed_turn_navigation_migration_measurement.v1",
    event_rows: beforeMigrationCount,
    measured_migration_duration_ms: Number(measuredMigrationDurationMs.toFixed(3)),
    reported_migration_duration_ms: migration.duration_ms,
    size_before_migration_bytes: sizeBeforeMigrationBytes,
    size_after_migration_bytes: sizeAfterMigrationBytes,
    size_delta_bytes: sizeAfterMigrationBytes - sizeBeforeMigrationBytes,
    max_rss_kib: process.resourceUsage().maxRSS,
    navigation_indexes_ready: migrated.navigation_indexes_ready,
    event_count_unchanged: true,
  })
);
rmSync(root, { recursive: true, force: true });
console.log("PASS P206 indexed completed-turn navigation and upgrade migration");
