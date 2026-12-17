// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert";
import { createHash } from "crypto";
import Database from "better-sqlite3";
import { existsSync, readFileSync, realpathSync, statSync } from "fs";
import { dirname, join } from "path";
import { performance } from "perf_hooks";
import {
  getRouteCMatrixSQLiteStorageHealth,
  readRouteCMatrixSQLiteContextWindow,
  readRouteCMatrixSQLiteEarliestTimelineSeq,
  readRouteCMatrixSQLiteLatestPreviewRows,
  readRouteCMatrixSQLiteLatestTimelineSeq,
  readRouteCMatrixSQLiteMessagesWindow,
  readRouteCMatrixSQLiteSyncTimeline,
  routeCMatrixSQLiteTimelineExists,
} from "./routec-matrix-sqlite-store.mjs";

const rawCopyPath =
  process.env.OYSTERUN_P066_PRODUCTION_COPY_SQLITE_PATH || "";
const migrationCopyPath =
  process.env.OYSTERUN_P066_MIGRATION_COPY_SQLITE_PATH || "";
if (!rawCopyPath || !migrationCopyPath) {
  throw new Error(
    "OYSTERUN_P066_PRODUCTION_COPY_SQLITE_PATH and OYSTERUN_P066_MIGRATION_COPY_SQLITE_PATH are required"
  );
}
assert.notEqual(rawCopyPath, migrationCopyPath);
assert.equal(existsSync(rawCopyPath), true);
assert.equal(existsSync(migrationCopyPath), true);

function sha256(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function percentile(samples, percentileValue) {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[
    Math.min(
      sorted.length - 1,
      Math.ceil((percentileValue / 100) * sorted.length) - 1
    )
  ];
}

function measure(operation) {
  for (let index = 0; index < 5; index += 1) operation();
  const samples = [];
  for (let index = 0; index < 50; index += 1) {
    const started = performance.now();
    operation();
    samples.push(performance.now() - started);
  }
  return {
    samples: samples.length,
    p50_ms: percentile(samples, 50),
    p95_ms: percentile(samples, 95),
    max_ms: Math.max(...samples),
  };
}

const rawBefore = statSync(rawCopyPath);
const db = new Database(rawCopyPath, {
  readonly: true,
  fileMustExist: true,
});
const schemaName = db
  .prepare(`SELECT value FROM matrix_schema_meta WHERE key = 'schema_name'`)
  .get()?.value;
const schemaVersion = db
  .prepare(`SELECT value FROM matrix_schema_meta WHERE key = 'schema_version'`)
  .get()?.value;
const nextStreamSeqRaw = db
  .prepare(`SELECT value FROM matrix_schema_meta WHERE key = 'next_stream_seq'`)
  .get()?.value;
const nextStreamSeq = Number(nextStreamSeqRaw);
const latestStreamSeq = db
  .prepare(`SELECT stream_seq FROM matrix_events ORDER BY stream_seq DESC LIMIT 1`)
  .get()?.stream_seq;
const storeCounts = {
  room_count: db.prepare(`SELECT COUNT(*) AS count FROM matrix_rooms`).get()
    .count,
  timeline_event_count: db
    .prepare(`SELECT COUNT(*) AS count FROM matrix_events WHERE is_state = 0`)
    .get().count,
  state_event_count: db
    .prepare(`SELECT COUNT(*) AS count FROM matrix_events WHERE is_state = 1`)
    .get().count,
  actor_count: db
    .prepare(`SELECT COUNT(*) AS count FROM matrix_room_actors`)
    .get().count,
  txn_mapping_count: db
    .prepare(`SELECT COUNT(*) AS count FROM matrix_txn_map`)
    .get().count,
  search_row_count: db
    .prepare(`SELECT COUNT(*) AS count FROM matrix_event_search`)
    .get().count,
};
const largestRoom = db
  .prepare(
    `SELECT room_id, COUNT(*) AS event_count
     FROM matrix_events
     WHERE is_state = 0
     GROUP BY room_id
     ORDER BY event_count DESC
     LIMIT 1`
  )
  .get();
assert(largestRoom?.room_id);
const duplicateGroups = db
  .prepare(
    `SELECT stream_seq, COUNT(*) AS event_count
     FROM matrix_events
     GROUP BY stream_seq
     HAVING COUNT(*) > 1
     ORDER BY stream_seq ASC`
  )
  .all();
const duplicateEventRows = db
  .prepare(
    `SELECT e.stream_seq, e.room_id, e.event_id, e.is_state,
            e.origin_server_ts, e.semantic_type
     FROM matrix_events e
     JOIN (
       SELECT stream_seq
       FROM matrix_events
       GROUP BY stream_seq
       HAVING COUNT(*) > 1
     ) d ON d.stream_seq = e.stream_seq
     ORDER BY e.stream_seq ASC, e.room_id ASC, e.event_id ASC`
  )
  .all();
const duplicateInventoryHash = sha256(
  duplicateEventRows
    .map(
      (row) =>
        `${row.stream_seq}:${sha256(row.room_id)}:${sha256(row.event_id)}`
    )
    .join("\n")
);
const middleEvent = db
  .prepare(
    `SELECT event_id
     FROM matrix_events
     WHERE room_id = ? AND is_state = 0
     ORDER BY stream_seq ASC
     LIMIT 1 OFFSET ?`
  )
  .get(largestRoom.room_id, Math.floor(largestRoom.event_count / 2));
assert(middleEvent?.event_id);
const latestRoomSeq = readRouteCMatrixSQLiteLatestTimelineSeq(db, {
  roomId: largestRoom.room_id,
});
const queryOperations = {
  latest_room: () =>
    readRouteCMatrixSQLiteLatestTimelineSeq(db, {
      roomId: largestRoom.room_id,
    }),
  earliest_room: () =>
    readRouteCMatrixSQLiteEarliestTimelineSeq(db, {
      roomId: largestRoom.room_id,
    }),
  exists_room: () =>
    routeCMatrixSQLiteTimelineExists(db, { roomId: largestRoom.room_id }),
  preview_latest_20: () =>
    readRouteCMatrixSQLiteLatestPreviewRows(db, {
      roomId: largestRoom.room_id,
      limit: 20,
    }),
  messages_backward_100: () =>
    readRouteCMatrixSQLiteMessagesWindow(db, {
      roomId: largestRoom.room_id,
      direction: "b",
      startSeq: latestRoomSeq + 1,
      limit: 100,
    }),
  messages_forward_100: () =>
    readRouteCMatrixSQLiteMessagesWindow(db, {
      roomId: largestRoom.room_id,
      direction: "f",
      startSeq: 1,
      limit: 100,
    }),
  sync_initial_100: () =>
    readRouteCMatrixSQLiteSyncTimeline(db, {
      roomId: largestRoom.room_id,
      sinceSeq: null,
      limit: 100,
    }),
  sync_incremental_100: () =>
    readRouteCMatrixSQLiteSyncTimeline(db, {
      roomId: largestRoom.room_id,
      sinceSeq: Math.max(1, latestRoomSeq - 10_000),
      limit: 100,
    }),
  context_100: () =>
    readRouteCMatrixSQLiteContextWindow(db, {
      roomId: largestRoom.room_id,
      eventId: middleEvent.event_id,
      beforeLimit: 50,
      afterLimit: 50,
    }),
};
const warmQueryResults = Object.fromEntries(
  Object.entries(queryOperations).map(([name, operation]) => [
    name,
    measure(operation),
  ])
);
for (const [name, result] of Object.entries(warmQueryResults)) {
  assert(result.max_ms <= 100, `${name} warm wrapper exceeded 100ms`);
}
const plans = {
  messages_backward: db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT * FROM matrix_events
       WHERE room_id = ? AND is_state = 0 AND stream_seq < ?
       ORDER BY stream_seq DESC LIMIT 101`
    )
    .all(largestRoom.room_id, latestRoomSeq + 1)
    .map((row) => row.detail),
  messages_forward: db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT * FROM matrix_events
       WHERE room_id = ? AND is_state = 0 AND stream_seq >= ?
       ORDER BY stream_seq ASC LIMIT 101`
    )
    .all(largestRoom.room_id, 1)
    .map((row) => row.detail),
  latest_room: db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT stream_seq FROM matrix_events
       WHERE room_id = ? AND is_state = 0
       ORDER BY stream_seq DESC LIMIT 1`
    )
    .all(largestRoom.room_id)
    .map((row) => row.detail),
};
for (const [name, details] of Object.entries(plans)) {
  assert(
    details.some((detail) => /USING (?:COVERING )?INDEX/i.test(detail)),
    `${name} must use an index: ${details.join(" | ")}`
  );
}
db.close();
const rawAfter = statSync(rawCopyPath);
assert.equal(rawAfter.size, rawBefore.size);
assert.equal(rawAfter.mtimeMs, rawBefore.mtimeMs);

const migrationJsonStoragePath = join(dirname(migrationCopyPath), "homeserver.db");
const repairReportPath = `${migrationCopyPath}.stream-seq-repair.json`;
const repairReportMode = existsSync(repairReportPath)
  ? statSync(repairReportPath).mode & 0o777
  : null;
const repairReport = existsSync(repairReportPath)
  ? JSON.parse(readFileSync(repairReportPath, "utf8"))
  : null;
const migrationBeforeDb = new Database(migrationCopyPath, {
  readonly: true,
  fileMustExist: true,
});
const migrationDuplicateGroupsBefore = migrationBeforeDb
  .prepare(
    `SELECT COUNT(*) AS count FROM (
       SELECT stream_seq FROM matrix_events
       GROUP BY stream_seq HAVING COUNT(*) > 1
     )`
  )
  .get().count;
const migrationRepairMapReady = Boolean(
  migrationBeforeDb
    .prepare(
      `SELECT 1 AS ok FROM sqlite_master
       WHERE type = 'table' AND name = 'matrix_stream_seq_repair_map'`
    )
    .get()
);
const migrationRepairMapCount = migrationRepairMapReady
  ? migrationBeforeDb
      .prepare(`SELECT COUNT(*) AS count FROM matrix_stream_seq_repair_map`)
      .get().count
  : 0;
const migrationRepairRows = migrationRepairMapReady
  ? migrationBeforeDb
      .prepare(
        `SELECT repair.event_id, repair.previous_stream_seq,
                repair.repaired_stream_seq, repair.repair_version,
                event.room_id, event.stream_seq, event.is_state,
                event.origin_server_ts, event.semantic_type,
                search.stream_seq AS search_stream_seq
         FROM matrix_stream_seq_repair_map repair
         JOIN matrix_events event ON event.event_id = repair.event_id
         LEFT JOIN matrix_event_search search ON search.event_id = repair.event_id
         ORDER BY repair.previous_stream_seq ASC, repair.event_id ASC`
      )
      .all()
  : [];
const migrationRepairMetadata = Object.fromEntries(
  migrationBeforeDb
    .prepare(
      `SELECT key, value FROM matrix_schema_meta
       WHERE key IN (
         'stream_seq_duplicate_repair_version',
         'stream_seq_duplicate_repair_status',
         'stream_seq_duplicate_repair_move_count',
         'stream_seq_duplicate_repair_plan_sha256'
       )`
    )
    .all()
    .map((row) => [row.key, row.value])
);
migrationBeforeDb.close();
const rawDuplicateByEventId = new Map(
  duplicateEventRows.map((row) => [row.event_id, row])
);
const repairReportMoves = Array.isArray(repairReport?.moves)
  ? repairReport.moves
  : [];
const reportMoveByEventIdHash = new Map(
  repairReportMoves.map((move) => [move.event_id_hash, move])
);
const repairPlanHashVerified =
  repairReport?.plan_sha256 === sha256(JSON.stringify(repairReportMoves));
const repairMappingsVerified = migrationRepairRows.every((row) => {
  const raw = rawDuplicateByEventId.get(row.event_id);
  const reportMove = reportMoveByEventIdHash.get(sha256(row.event_id));
  const searchProjectionMatches =
    (row.is_state === 1 && row.search_stream_seq === null) ||
    (row.is_state === 0 && row.search_stream_seq === row.repaired_stream_seq);
  return Boolean(
    raw &&
      reportMove &&
      raw.stream_seq === row.previous_stream_seq &&
      raw.room_id === row.room_id &&
      raw.is_state === row.is_state &&
      raw.origin_server_ts === row.origin_server_ts &&
      raw.semantic_type === row.semantic_type &&
      row.stream_seq === row.repaired_stream_seq &&
      row.repair_version === 1 &&
      searchProjectionMatches &&
      reportMove.event_id_hash === sha256(row.event_id) &&
      reportMove.room_id_hash === sha256(row.room_id) &&
      reportMove.is_state === (row.is_state === 1) &&
      reportMove.origin_server_ts === row.origin_server_ts &&
      reportMove.semantic_type === row.semantic_type &&
      reportMove.previous_stream_seq === row.previous_stream_seq &&
      reportMove.repaired_stream_seq === row.repaired_stream_seq &&
      reportMove.room_order_preserved === true &&
      (reportMove.next_room_seq === null ||
        row.repaired_stream_seq < reportMove.next_room_seq)
  );
});
const verifiedOfflineRepair = Boolean(
  repairReport?.schema_version ===
    "routec.p066_stream_seq_repair_report.v1" &&
    repairReport?.status === "applied_offline" &&
    repairReport?.backup_verified === true &&
    repairReport?.backup_distinct_inode === true &&
    repairReport?.db_path_hash === sha256(realpathSync(migrationCopyPath)) &&
    repairReport?.backup_path_hash === sha256(realpathSync(rawCopyPath)) &&
    repairReport?.duplicate_group_count_before === duplicateGroups.length &&
    repairReport?.duplicate_group_count_after === 0 &&
    repairReport?.move_count ===
      duplicateEventRows.length - duplicateGroups.length &&
    repairReport?.event_count_preserved === true &&
    repairReport?.search_count_preserved === true &&
    repairReport?.txn_count_preserved === true &&
    repairReport?.next_stream_seq_preserved === true &&
    repairReport?.integrity_check === "ok" &&
    repairReport?.foreign_key_check_rows === 0 &&
    repairReport?.content_included === false &&
    repairReport?.unique_index_created === false &&
    repairReport?.unique_index_name === "matrix_events_stream_seq_idx" &&
    repairReportMode === 0o600 &&
    migrationDuplicateGroupsBefore === 0 &&
    migrationRepairMapCount === repairReport?.move_count &&
    migrationRepairRows.length === repairReportMoves.length &&
    repairPlanHashVerified &&
    repairMappingsVerified &&
    migrationRepairMetadata.stream_seq_duplicate_repair_version === "1" &&
    migrationRepairMetadata.stream_seq_duplicate_repair_status ===
      "applied_offline" &&
    Number(migrationRepairMetadata.stream_seq_duplicate_repair_move_count) ===
      repairReport?.move_count &&
    migrationRepairMetadata.stream_seq_duplicate_repair_plan_sha256 ===
      repairReport?.plan_sha256
);
const migrationStarted = performance.now();
let migrationStatus = "completed";
let migrationErrorCode = null;
let migrationError = null;
try {
  getRouteCMatrixSQLiteStorageHealth({
    jsonStoragePath: migrationJsonStoragePath,
    migrateIfNeeded: true,
  });
} catch (err) {
  migrationStatus = "failed_closed";
  migrationErrorCode = err?.code || null;
  migrationError = err?.message || String(err);
}
const migrationElapsedMs = performance.now() - migrationStarted;
const conflictReportPath = `${migrationCopyPath}.stream-seq-conflicts.json`;
const conflictReportMode = existsSync(conflictReportPath)
  ? statSync(conflictReportPath).mode & 0o777
  : null;
if (duplicateGroups.length > 0 && !verifiedOfflineRepair) {
  assert.equal(migrationStatus, "failed_closed");
  assert.equal(
    migrationErrorCode,
    "SQLITE_CONSTRAINT_STREAM_SEQ_DUPLICATE"
  );
  assert.equal(conflictReportMode, 0o600);
} else {
  assert.equal(migrationStatus, "completed");
}

let migrationUniqueIndexReady = false;
let migrationUniqueIndexVersion = null;
let migrationCountsPreserved = false;
let migrationIntegrityCheck = null;
let migrationForeignKeyRows = null;
if (migrationStatus === "completed") {
  const migratedDb = new Database(migrationCopyPath, {
    readonly: true,
    fileMustExist: true,
  });
  try {
    migrationUniqueIndexReady = migratedDb
      .prepare(
        `SELECT 1 AS ok FROM sqlite_master
         WHERE type = 'index' AND name = 'matrix_events_stream_seq_idx'
           AND sql LIKE 'CREATE UNIQUE INDEX%'`
      )
      .get()?.ok === 1;
    migrationUniqueIndexVersion = Number(
      migratedDb
        .prepare(
          `SELECT value FROM matrix_schema_meta
           WHERE key = 'stream_seq_unique_index_version'`
        )
        .get()?.value
    );
    const migratedCounts = {
      timeline_event_count: migratedDb
        .prepare(`SELECT COUNT(*) AS count FROM matrix_events WHERE is_state = 0`)
        .get().count,
      state_event_count: migratedDb
        .prepare(`SELECT COUNT(*) AS count FROM matrix_events WHERE is_state = 1`)
        .get().count,
      txn_mapping_count: migratedDb
        .prepare(`SELECT COUNT(*) AS count FROM matrix_txn_map`)
        .get().count,
      search_row_count: migratedDb
        .prepare(`SELECT COUNT(*) AS count FROM matrix_event_search`)
        .get().count,
      next_stream_seq: Number(
        migratedDb
          .prepare(
            `SELECT value FROM matrix_schema_meta WHERE key = 'next_stream_seq'`
          )
          .get()?.value
      ),
    };
    migrationCountsPreserved =
      migratedCounts.timeline_event_count === storeCounts.timeline_event_count &&
      migratedCounts.state_event_count === storeCounts.state_event_count &&
      migratedCounts.txn_mapping_count === storeCounts.txn_mapping_count &&
      migratedCounts.search_row_count === storeCounts.search_row_count &&
      migratedCounts.next_stream_seq === nextStreamSeq;
    const integrityRows = migratedDb.pragma("integrity_check");
    migrationIntegrityCheck =
      integrityRows.length === 1 ? integrityRows[0].integrity_check : null;
    migrationForeignKeyRows = migratedDb.pragma("foreign_key_check").length;
  } finally {
    migratedDb.close();
  }
  assert.equal(migrationUniqueIndexReady, true);
  assert.equal(migrationUniqueIndexVersion, 1);
  assert.equal(migrationCountsPreserved, true);
  assert.equal(migrationIntegrityCheck, "ok");
  assert.equal(migrationForeignKeyRows, 0);
}

const evidence = {
  schema_version: "routec.p066_production_copy_qualification.v1",
  raw_copy_path_hash: sha256(rawCopyPath),
  migration_copy_path_hash: sha256(migrationCopyPath),
  raw_copy_unchanged: true,
  sqlite_schema_name: schemaName,
  sqlite_schema_version: schemaVersion,
  exact_offline_counts: storeCounts,
  largest_room_id_hash: sha256(largestRoom.room_id),
  largest_room_event_count: largestRoom.event_count,
  next_stream_seq_metadata: Number.isSafeInteger(nextStreamSeq)
    ? nextStreamSeq
    : null,
  latest_stream_seq: latestStreamSeq,
  metadata_above_latest: nextStreamSeq > latestStreamSeq,
  duplicate_group_count: duplicateGroups.length,
  duplicate_event_row_count: duplicateEventRows.length,
  duplicate_inventory_hash: duplicateInventoryHash,
  duplicate_raw_identifiers_serialized: false,
  offline_repair_report_present: repairReport !== null,
  offline_repair_report_mode: repairReportMode,
  offline_repair_verified: verifiedOfflineRepair,
  offline_repair_plan_hash_verified: repairPlanHashVerified,
  offline_repair_mappings_verified: repairMappingsVerified,
  offline_repair_move_count: repairReport?.move_count || 0,
  migration_duplicate_group_count_before: migrationDuplicateGroupsBefore,
  migration_repair_map_count: migrationRepairMapCount,
  warm_query_results: warmQueryResults,
  query_plans: plans,
  migration_status: migrationStatus,
  migration_elapsed_ms: migrationElapsedMs,
  migration_error_code: migrationErrorCode,
  migration_error_redacted:
    migrationError === null ? null : migrationError.replace(/\/[^\s]+/g, "<path>"),
  conflict_report_mode: conflictReportMode,
  conflict_report_contains_content: false,
  migration_unique_index_ready: migrationUniqueIndexReady,
  migration_unique_index_version: migrationUniqueIndexVersion,
  migration_counts_preserved: migrationCountsPreserved,
  migration_integrity_check: migrationIntegrityCheck,
  migration_foreign_key_rows: migrationForeignKeyRows,
  production_copy_qualification_passed:
    migrationStatus === "completed" &&
    (duplicateGroups.length === 0 || verifiedOfflineRepair),
  live_database_modified: false,
};
console.log(JSON.stringify(evidence, null, 2));
console.log(
  migrationStatus === "completed"
    ? "P066 production copy qualification PASS"
    : "P066 production copy qualification BLOCKED_DUPLICATE_STREAM_SEQ"
);
