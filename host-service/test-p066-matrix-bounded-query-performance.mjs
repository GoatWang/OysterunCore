// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert";
import Database from "better-sqlite3";
import { mkdtempSync, mkdirSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { performance } from "perf_hooks";
import {
  getRouteCMatrixSQLiteStorageHealth,
  getRouteCMatrixSQLiteStoragePath,
  initializeSchema,
  readRouteCMatrixSQLiteContextWindow,
  readRouteCMatrixSQLiteEarliestTimelineSeq,
  readRouteCMatrixSQLiteLatestPreviewRows,
  readRouteCMatrixSQLiteLatestTimelineSeq,
  readRouteCMatrixSQLiteMessagesWindow,
  readRouteCMatrixSQLiteSyncTimeline,
  routeCMatrixSQLiteTimelineExists,
} from "./routec-matrix-sqlite-store.mjs";

const SAMPLE_COUNT = 50;
const WARMUP_COUNT = 5;
const MAX_WARM_MS = 100;
const FIXTURE_BATCH_SIZE = 500;
const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p066-perf-"));

function insertRoom(db, roomId, label) {
  db.prepare(
    `INSERT INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    roomId,
    `${label}-session`,
    `${label}-agent`,
    `@${label}:oysterun.local`,
    "routec.matrix_room_actor_registry.v1",
    "host_session_provider_binding",
    "matrix_event_sender",
    0,
    new Date(0).toISOString(),
    0
  );
}

function createFixture({ label, largeRoomEventCount }) {
  const fixtureDir = join(tempRoot, label);
  mkdirSync(fixtureDir, { recursive: true });
  const jsonStoragePath = join(fixtureDir, "homeserver.db");
  const sqlitePath = getRouteCMatrixSQLiteStoragePath(jsonStoragePath);
  const largeRoomId = `!${label}-large:oysterun.local`;
  const smallRoomId = `!${label}-small:oysterun.local`;
  const db = new Database(sqlitePath);
  initializeSchema(db);
  insertRoom(db, largeRoomId, `${label}-large`);
  insertRoom(db, smallRoomId, `${label}-small`);
  const insertEvent = db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', ?, ?, NULL, 0, ?, 'message.user', ?, ?, '{}')`
  );
  const insertSearch = db.prepare(
    `INSERT INTO matrix_event_search(event_id, room_id, stream_seq, search_text)
     VALUES (?, ?, ?, ?)`
  );
  const insertBatch = db.transaction((start, end, roomId, sender, prefix) => {
    for (let seq = start; seq <= end; seq += 1) {
      const eventId = `$${prefix}-${seq}`;
      const body = `P066 fixed small payload ${seq}`;
      insertEvent.run(
        eventId,
        roomId,
        sender,
        seq,
        seq,
        body.toLowerCase(),
        JSON.stringify({ msgtype: "m.text", body })
      );
      insertSearch.run(eventId, roomId, seq, body.toLowerCase());
    }
  });
  for (
    let start = 1;
    start <= largeRoomEventCount;
    start += FIXTURE_BATCH_SIZE
  ) {
    insertBatch(
      start,
      Math.min(start + FIXTURE_BATCH_SIZE - 1, largeRoomEventCount),
      largeRoomId,
      `@${label}-large:oysterun.local`,
      `${label}-large`
    );
  }
  const smallStart = largeRoomEventCount + 1;
  insertBatch(
    smallStart,
    smallStart + 19,
    smallRoomId,
    `@${label}-small:oysterun.local`,
    `${label}-small`
  );
  db.prepare(
    `INSERT INTO matrix_schema_meta(key, value) VALUES ('next_stream_seq', ?)`
  ).run(String(smallStart + 20));
  db.close();
  const health = getRouteCMatrixSQLiteStorageHealth({
    jsonStoragePath,
    migrateIfNeeded: true,
  });
  assert.equal(health.storage_ready, true);
  return {
    label,
    jsonStoragePath,
    sqlitePath,
    largeRoomId,
    smallRoomId,
    largeRoomEventCount,
    smallStart,
  };
}

function percentile(samples, percentileValue) {
  const sorted = [...samples].sort((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.ceil((percentileValue / 100) * sorted.length) - 1
  );
  return sorted[index];
}

function measure(operation) {
  for (let index = 0; index < WARMUP_COUNT; index += 1) operation();
  const samples = [];
  for (let index = 0; index < SAMPLE_COUNT; index += 1) {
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

function querySuite(fixture) {
  const db = new Database(fixture.sqlitePath, {
    readonly: true,
    fileMustExist: true,
  });
  const roomId = fixture.largeRoomId;
  const latestSeq = fixture.largeRoomEventCount;
  const middleEventId = `$${fixture.label}-large-${Math.floor(latestSeq / 2)}`;
  const operations = {
    latest_room: () =>
      readRouteCMatrixSQLiteLatestTimelineSeq(db, { roomId }),
    earliest_room: () =>
      readRouteCMatrixSQLiteEarliestTimelineSeq(db, { roomId }),
    exists_room: () => routeCMatrixSQLiteTimelineExists(db, { roomId }),
    preview_latest_20: () =>
      readRouteCMatrixSQLiteLatestPreviewRows(db, { roomId, limit: 20 }),
    messages_backward_100: () =>
      readRouteCMatrixSQLiteMessagesWindow(db, {
        roomId,
        direction: "b",
        startSeq: latestSeq + 1,
        limit: 100,
      }),
    messages_forward_100: () =>
      readRouteCMatrixSQLiteMessagesWindow(db, {
        roomId,
        direction: "f",
        startSeq: 1,
        limit: 100,
      }),
    sync_initial_100: () =>
      readRouteCMatrixSQLiteSyncTimeline(db, {
        roomId,
        sinceSeq: null,
        limit: 100,
      }),
    sync_incremental_100: () =>
      readRouteCMatrixSQLiteSyncTimeline(db, {
        roomId,
        sinceSeq: Math.floor(latestSeq / 2),
        limit: 100,
      }),
    context_100: () =>
      readRouteCMatrixSQLiteContextWindow(db, {
        roomId,
        eventId: middleEventId,
        beforeLimit: 50,
        afterLimit: 50,
      }),
  };
  const results = Object.fromEntries(
    Object.entries(operations).map(([name, operation]) => [name, measure(operation)])
  );
  db.close();
  return results;
}

function explainPlans(fixture) {
  const db = new Database(fixture.sqlitePath, {
    readonly: true,
    fileMustExist: true,
  });
  const statements = {
    latest_room: [
      `SELECT stream_seq FROM matrix_events
       WHERE room_id = ? AND is_state = 0
       ORDER BY stream_seq DESC LIMIT 1`,
      [fixture.largeRoomId],
    ],
    earliest_room: [
      `SELECT stream_seq FROM matrix_events
       WHERE room_id = ? AND is_state = 0
       ORDER BY stream_seq ASC LIMIT 1`,
      [fixture.largeRoomId],
    ],
    exists_room: [
      `SELECT 1 FROM matrix_events
       WHERE room_id = ? AND is_state = 0 LIMIT 1`,
      [fixture.largeRoomId],
    ],
    messages_backward: [
      `SELECT * FROM matrix_events
       WHERE room_id = ? AND is_state = 0 AND stream_seq < ?
       ORDER BY stream_seq DESC LIMIT 101`,
      [fixture.largeRoomId, fixture.largeRoomEventCount + 1],
    ],
    messages_forward: [
      `SELECT * FROM matrix_events
       WHERE room_id = ? AND is_state = 0 AND stream_seq >= ?
       ORDER BY stream_seq ASC LIMIT 101`,
      [fixture.largeRoomId, 1],
    ],
    event_by_id: [
      `SELECT * FROM matrix_events WHERE room_id = ? AND event_id = ?`,
      [
        fixture.largeRoomId,
        `$${fixture.label}-large-${Math.floor(
          fixture.largeRoomEventCount / 2
        )}`,
      ],
    ],
    global_latest_maintenance: [
      `SELECT stream_seq FROM matrix_events
       ORDER BY stream_seq DESC LIMIT 1`,
      [],
    ],
  };
  const plans = {};
  for (const [name, [sql, params]] of Object.entries(statements)) {
    const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params);
    const details = rows.map((row) => row.detail);
    plans[name] = details;
    assert(
      details.every(
        (detail) =>
          !/SCAN matrix_events/i.test(detail) ||
          /SCAN matrix_events USING (?:COVERING )?INDEX/i.test(detail)
      ),
      `${name} must not scan matrix_events: ${details.join(" | ")}`
    );
    assert(
      details.some((detail) => /USING (?:COVERING )?INDEX/i.test(detail)),
      `${name} must use an index: ${details.join(" | ")}`
    );
  }
  db.close();
  return plans;
}

function smallRoomIsolationSuite(fixture) {
  const db = new Database(fixture.sqlitePath, {
    readonly: true,
    fileMustExist: true,
  });
  const roomId = fixture.smallRoomId;
  const operation = () =>
    readRouteCMatrixSQLiteMessagesWindow(db, {
      roomId,
      direction: "b",
      startSeq: fixture.smallStart + 20,
      limit: 20,
    });
  const result = measure(operation);
  db.close();
  return result;
}

function freshConnectionEvidence(fixture) {
  const attempts = [];
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const started = performance.now();
    const db = new Database(fixture.sqlitePath, {
      readonly: true,
      fileMustExist: true,
    });
    const openMs = performance.now() - started;
    const queryStarted = performance.now();
    db.prepare(
      `SELECT * FROM matrix_events
       WHERE room_id = ? AND is_state = 0
       ORDER BY stream_seq DESC LIMIT 101`
    ).all(fixture.largeRoomId);
    const firstQueryMs = performance.now() - queryStarted;
    db.close();
    attempts.push({ attempt, open_ms: openMs, first_query_ms: firstQueryMs });
  }
  return {
    os_cold_claimed: false,
    fresh_connection_attempts: attempts,
  };
}

const fixture20k = createFixture({
  label: "20k",
  largeRoomEventCount: 20_000,
});
const fixture200k = createFixture({
  label: "200k",
  largeRoomEventCount: 200_000,
});
const results20k = querySuite(fixture20k);
const results200k = querySuite(fixture200k);

for (const queryName of Object.keys(results20k)) {
  const baseline = results20k[queryName];
  const scaled = results200k[queryName];
  const relativeLimit = Math.max(
    2 * baseline.p95_ms,
    baseline.p95_ms + 10
  );
  assert(
    scaled.p95_ms <= relativeLimit,
    `${queryName} scaling failed: 20k p95=${baseline.p95_ms.toFixed(
      3
    )}ms, 200k p95=${scaled.p95_ms.toFixed(
      3
    )}ms, limit=${relativeLimit.toFixed(3)}ms`
  );
  assert(
    baseline.max_ms <= MAX_WARM_MS && scaled.max_ms <= MAX_WARM_MS,
    `${queryName} warm sample exceeded ${MAX_WARM_MS}ms`
  );
}

const evidence = {
  schema_version: "routec.p066_bounded_query_performance.v1",
  fixture_root: tempRoot,
  sample_count: SAMPLE_COUNT,
  warmup_count: WARMUP_COUNT,
  warm_gate: {
    relative_formula: "p95_200k <= max(2*p95_20k, p95_20k+10ms)",
    max_statement_ms: MAX_WARM_MS,
    results_20k: results20k,
    results_200k: results200k,
  },
  query_plans_200k: explainPlans(fixture200k),
  small_room_messages_in_200k_db: smallRoomIsolationSuite(fixture200k),
  fresh_connection_evidence_200k: freshConnectionEvidence(fixture200k),
  like_search_excluded: true,
  legacy_migration_excluded: true,
  index_build_excluded: true,
  deep_health_excluded: true,
  branch_copy_excluded: true,
  os_cold_claimed: false,
};

console.log(JSON.stringify(evidence, null, 2));
console.log("P066 Matrix bounded query performance tests PASS");
