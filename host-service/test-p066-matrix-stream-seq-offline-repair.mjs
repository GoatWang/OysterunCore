// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert/strict";
import Database from "better-sqlite3";
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  statSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  getRouteCMatrixSQLiteStorageHealth,
  initializeSchema,
  readRouteCMatrixSQLiteTimelineEvents,
} from "./routec-matrix-sqlite-store.mjs";
import {
  analyzeRouteCMatrixStreamSeqRepair,
  repairRouteCMatrixStreamSeqOffline,
} from "./routec-matrix-stream-seq-repair.mjs";

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p066-seq-repair-"));
const dbPath = join(tempRoot, "homeserver.sqlite");
const backupPath = join(tempRoot, "homeserver.pre-repair.sqlite");
const jsonStoragePath = join(tempRoot, "homeserver.db");

function insertRoom(db, roomId) {
  db.prepare(
    `INSERT INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender,
       created_at, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    roomId,
    `session-${roomId}`,
    `agent-${roomId}`,
    "@owner:oysterun.local",
    "v1",
    "fixture",
    "matrix_event_sender",
    0,
    "2026-08-01T00:00:00.000Z",
    1
  );
}

function insertEvent(
  db,
  { eventId, roomId, streamSeq, originServerTs, isState = false, semanticType }
) {
  db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    eventId,
    roomId,
    isState ? "m.room.pinned_events" : "m.room.message",
    "@owner:oysterun.local",
    streamSeq,
    isState ? "" : null,
    isState ? 1 : 0,
    originServerTs,
    semanticType || (isState ? "m.room.pinned_events" : "m.room.message"),
    isState ? "" : `event ${streamSeq}`,
    isState ? '{"pinned":[]}' : `{"body":"event ${streamSeq}","msgtype":"m.text"}`,
    "{}"
  );
  if (isState) {
    db.prepare(
      `INSERT INTO matrix_room_state(room_id, type, state_key, event_id)
       VALUES (?, 'm.room.pinned_events', '', ?)`
    ).run(roomId, eventId);
  } else {
    db.prepare(
      `INSERT INTO matrix_event_search(event_id, room_id, stream_seq, search_text)
       VALUES (?, ?, ?, ?)`
    ).run(eventId, roomId, streamSeq, `event ${streamSeq}`);
    db.prepare(
      `INSERT INTO matrix_txn_map(room_id, event_type, txn_id, event_id)
       VALUES (?, 'm.room.message', ?, ?)`
    ).run(roomId, `txn-${eventId}`, eventId);
  }
}

const db = new Database(dbPath);
initializeSchema(db);
for (const roomId of [
  "!filler:oysterun.local",
  "!state:oysterun.local",
  "!five:oysterun.local",
  "!twenty-a:oysterun.local",
  "!twenty-b:oysterun.local",
  "!thirty-isolated:oysterun.local",
]) {
  insertRoom(db, roomId);
}

const occupied = new Set([5, 20, 30]);
for (let seq = 1; seq <= 33; seq += 1) {
  if ([10, 23, 32].includes(seq) || occupied.has(seq)) continue;
  const roomId = [6].includes(seq)
    ? "!five:oysterun.local"
    : [31].includes(seq)
      ? "!twenty-b:oysterun.local"
      : "!filler:oysterun.local";
  insertEvent(db, {
    eventId: `$fixture-${seq}`,
    roomId,
    streamSeq: seq,
    originServerTs: seq * 100,
  });
}
insertEvent(db, {
  eventId: "$duplicate-five-state",
  roomId: "!state:oysterun.local",
  streamSeq: 5,
  originServerTs: 500,
  isState: true,
});
insertEvent(db, {
  eventId: "$duplicate-five-timeline",
  roomId: "!five:oysterun.local",
  streamSeq: 5,
  originServerTs: 5_000,
});
insertEvent(db, {
  eventId: "$duplicate-twenty-earlier",
  roomId: "!twenty-a:oysterun.local",
  streamSeq: 20,
  originServerTs: 20_000,
  semanticType: "tool.result",
});
insertEvent(db, {
  eventId: "$duplicate-twenty-later",
  roomId: "!twenty-b:oysterun.local",
  streamSeq: 20,
  originServerTs: 20_001,
  semanticType: "tool.output",
});
insertEvent(db, {
  eventId: "$duplicate-thirty-isolated",
  roomId: "!thirty-isolated:oysterun.local",
  streamSeq: 30,
  originServerTs: 30_000,
});
insertEvent(db, {
  eventId: "$duplicate-thirty-constrained",
  roomId: "!twenty-b:oysterun.local",
  streamSeq: 30,
  originServerTs: 30_001,
  semanticType: "tool.output",
});
db.prepare(
  `INSERT INTO matrix_schema_meta(key, value) VALUES ('next_stream_seq', '50')
   ON CONFLICT(key) DO UPDATE SET value = excluded.value`
).run();
db.close();
chmodSync(dbPath, 0o600);
copyFileSync(dbPath, backupPath);
chmodSync(backupPath, 0o600);

const dryRun = analyzeRouteCMatrixStreamSeqRepair(dbPath);
assert.equal(dryRun.duplicate_group_count, 3);
assert.equal(dryRun.duplicate_event_row_count, 6);
assert.equal(dryRun.move_count, 3);
assert.deepEqual(
  dryRun.moves.map((move) => [
    move.previous_stream_seq,
    move.repaired_stream_seq,
    move.is_state,
  ]),
  [
    [5, 10, true],
    [20, 23, false],
    [30, 32, false],
  ]
);
assert(dryRun.moves.every((move) => move.room_order_preserved));

assert.throws(
  () =>
    repairRouteCMatrixStreamSeqOffline({
      dbPath,
      backupPath,
      confirmation: "wrong",
    }),
  /requires --confirm/
);

const report = repairRouteCMatrixStreamSeqOffline({
  dbPath,
  backupPath,
  confirmation: "P066_OFFLINE_STREAM_SEQ_REPAIR",
});
assert.equal(report.status, "applied_offline");
assert.equal(report.duplicate_group_count_after, 0);
assert.equal(report.move_count, 3);
assert.equal(report.next_stream_seq_preserved, true);
assert.equal(statSync(report.report_path).mode & 0o777, 0o600);
const reportText = readFileSync(report.report_path, "utf8");
for (const rawValue of [
  "$duplicate-five-state",
  "$duplicate-twenty-later",
  "$duplicate-thirty-isolated",
  "!state:oysterun.local",
  "!twenty-b:oysterun.local",
]) {
  assert.equal(reportText.includes(rawValue), false);
}

const repairedDb = new Database(dbPath, { readonly: true });
assert.equal(
  repairedDb
    .prepare(
      `SELECT COUNT(*) AS count FROM (
         SELECT stream_seq FROM matrix_events
         GROUP BY stream_seq HAVING COUNT(*) > 1
       )`
    )
    .get().count,
  0
);
assert.equal(
  repairedDb
    .prepare("SELECT stream_seq FROM matrix_events WHERE event_id = ?")
    .get("$duplicate-five-state").stream_seq,
  10
);
assert.equal(
  repairedDb
    .prepare("SELECT stream_seq FROM matrix_event_search WHERE event_id = ?")
    .get("$duplicate-twenty-later").stream_seq,
  23
);
assert.equal(
  repairedDb
    .prepare("SELECT value FROM matrix_schema_meta WHERE key = ?")
    .get("next_stream_seq").value,
  "50"
);
assert.equal(
  repairedDb
    .prepare("SELECT COUNT(*) AS count FROM matrix_stream_seq_repair_map")
    .get().count,
  3
);
repairedDb.close();

const backupDb = new Database(backupPath, { readonly: true });
assert.equal(
  backupDb
    .prepare(
      `SELECT COUNT(*) AS count FROM (
         SELECT stream_seq FROM matrix_events
         GROUP BY stream_seq HAVING COUNT(*) > 1
       )`
    )
    .get().count,
  3
);
backupDb.close();

const migrated = getRouteCMatrixSQLiteStorageHealth({
  jsonStoragePath,
  migrateIfNeeded: true,
});
assert.equal(migrated.storage_ready, true);
assert.equal(migrated.unique_index_ready, true);
assert.equal(migrated.next_stream_seq, 50);

const migratedDb = new Database(dbPath, { readonly: true });
const roomTwentyB = readRouteCMatrixSQLiteTimelineEvents(migratedDb, {
  roomId: "!twenty-b:oysterun.local",
  order: "asc",
  limit: 100,
});
assert.deepEqual(
  roomTwentyB.map((event) => [event.event_id, event.routec_stream_seq]),
  [
    ["$duplicate-twenty-later", 23],
    ["$duplicate-thirty-constrained", 30],
    ["$fixture-31", 31],
  ]
);
const oldSinceReplay = readRouteCMatrixSQLiteTimelineEvents(migratedDb, {
  roomId: "!twenty-b:oysterun.local",
  afterSeq: 20,
  order: "asc",
  limit: 100,
});
assert.deepEqual(
  oldSinceReplay.map((event) => event.event_id),
  [
    "$duplicate-twenty-later",
    "$duplicate-thirty-constrained",
    "$fixture-31",
  ],
  "old cursor may replay the moved event id but must not omit later room events"
);
assert.equal(
  migratedDb.pragma("foreign_key_check").length,
  0
);
migratedDb.close();

console.log("P066 Matrix offline stream_seq repair tests PASS");
