// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p007-sqlite-"));
const tempHome = join(tempRoot, "home");
const tempConfigDir = join(tempRoot, "stack", "host");
const tempMatrixDir = join(tempRoot, "stack", "matrix");
mkdirSync(tempHome, { recursive: true });
mkdirSync(tempConfigDir, { recursive: true });
mkdirSync(tempMatrixDir, { recursive: true });

// Explicit legacy installation fixture: existing Matrix data requires its original Host port.
writeFileSync(join(tempConfigDir, "config.json"), JSON.stringify({port:18779, default_browse_path:tempHome}));
process.env.HOME = tempHome;
process.env.OYSTERUN_CONFIG_DIR = tempConfigDir;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
  tempMatrixDir,
  "homeserver.db"
);

const {
  createRouteCMatrixRoomBinding,
  getRouteCMatrixActorByKey,
} = await import(`./matrix-room-binding.mjs?p007=${Date.now()}`);
const {
  checkRouteCMatrixStorageHealth,
  ensureRouteCMatrixRoomStorage,
  getRouteCMatrixStorageBootMigrationStatusForTest,
  getRouteCMatrixLegacyStoreReconstructionDiagnosticsForTest,
  getRouteCMatrixStorageDeltaPath,
  getRouteCMatrixStoragePath,
  handleRouteCMatrixStorageRequest,
  readRouteCHostOwnerMessageNeighbors,
  readRouteCMatrixToolRun,
  resetRouteCMatrixLegacyStoreReconstructionDiagnosticsForTest,
  runRouteCMatrixStorageWriteBatch,
  searchRouteCMatrixRoomEvents,
  triggerRouteCMatrixStorageBootMigration,
} = await import(`./routec-matrix-storage-adapter.mjs?p007=${Date.now()}`);
const {
  MATRIX_SQLITE_INDEX_DEFINITIONS,
  MATRIX_SQLITE_SCHEMA_VERSION,
  MATRIX_SQLITE_TABLE_DEFINITIONS,
  MATRIX_STREAM_SEQ_UNIQUE_INDEX,
  getRouteCMatrixSQLiteMigrationDiagnosticsForTest,
  getRouteCMatrixSQLiteDeepHealth,
  getRouteCMatrixSQLiteStorageHealth,
  getRouteCMatrixSQLiteStoragePath,
  openRouteCMatrixSQLiteStore,
  resetRouteCMatrixSQLiteMigrationDiagnosticsForTest,
  routeCMatrixSQLiteSchemaIntrospection,
} = await import("./routec-matrix-sqlite-store.mjs");

const OYSTERUN_SEMANTIC_NAMESPACE = "org.oysterun.semantic.v1";

function bindingFor(label) {
  return createRouteCMatrixRoomBinding({
    session: {
      id: `p007-${label}-session`,
      sessionName: `P007 ${label}`,
      provider: "debug-fixture",
    },
    agentId: `p007-${label}-agent`,
  });
}

function semanticContent(type, body) {
  return {
    msgtype: "m.text",
    body,
    [OYSTERUN_SEMANTIC_NAMESPACE]: {
      semantic_type: type,
      semantic_category: type,
      body,
      text: body,
      summary: body,
    },
  };
}

function writeLegacyJsonFixture(binding) {
  const storagePath = getRouteCMatrixStoragePath();
  const deltaPath = getRouteCMatrixStorageDeltaPath(storagePath);
  const now = Date.now();
  const human = getRouteCMatrixActorByKey(binding, "human");
  assert(human, "fixture must resolve human actor");
  const first = {
    type: "m.room.message",
    room_id: binding.matrix_room_id,
    sender: human.matrix_user_id,
    content: semanticContent("message.user", "legacy snapshot searchable body 漢字🙂"),
    event_id: "$p007-legacy-snapshot",
    origin_server_ts: now,
    unsigned: {
      transaction_id: "legacy-snapshot-txn",
      routec_host_owned_matrix_storage: true,
      host_session_id: binding.host_session_id,
      routec_matrix_actor_key: human.actor_key,
      routec_matrix_actor_kind: human.actor_kind,
      routec_matrix_actor_display_name: human.display_name,
      routec_matrix_actor_sender_source: human.sender_source,
      committed_transcript_truth: "matrix_room_timeline",
    },
    routec_stream_seq: 1,
  };
  const second = {
    type: "m.room.message",
    room_id: binding.matrix_room_id,
    sender: human.matrix_user_id,
    content: semanticContent("message.user", "legacy delta searchable body"),
    event_id: "$p007-legacy-delta",
    origin_server_ts: now + 1,
    unsigned: {
      transaction_id: "legacy-delta-txn",
      routec_host_owned_matrix_storage: true,
      host_session_id: binding.host_session_id,
      routec_matrix_actor_key: human.actor_key,
      routec_matrix_actor_kind: human.actor_kind,
      routec_matrix_actor_display_name: human.display_name,
      routec_matrix_actor_sender_source: human.sender_source,
      committed_transcript_truth: "matrix_room_timeline",
    },
    routec_stream_seq: 2,
  };
  const room = {
    room_id: binding.matrix_room_id,
    host_session_id: binding.host_session_id,
    host_agent_id: binding.host_agent_id,
    matrix_user_id: binding.matrix_user_id,
    routec_matrix_actor_registry: binding.routec_matrix_actor_registry,
    created_at: new Date(now).toISOString(),
    created_at_ms: now,
    state_events: {},
    event_ids: [first.event_id],
  };
  writeFileSync(
    storagePath,
    JSON.stringify(
      {
        schema_version: "routec.host_owned_matrix_storage.v1",
        created_at: new Date(now).toISOString(),
        updated_at: new Date(now).toISOString(),
        next_stream_seq: 2,
        rooms: {
          [binding.matrix_room_id]: room,
        },
        events_by_id: {
          [first.event_id]: first,
        },
        txn_to_event_id: {
          [[binding.matrix_room_id, first.type, "legacy-snapshot-txn"].join(
            "\u001f"
          )]: first.event_id,
        },
        oversized_padding: "x".repeat(180_000),
      },
      null,
      2
    ) + "\n"
  );
  writeFileSync(
    deltaPath,
    JSON.stringify({
      schema_version: "routec.host_owned_matrix_storage.v1",
      delta_schema_version: "routec.host_owned_matrix_storage.delta.v1",
      recorded_at: new Date(now + 1).toISOString(),
      routec_matrix_storage_delta_persistence: true,
      full_store_json_stringify_per_batch_eliminated: true,
      storage_path_hash: "fixture",
      next_stream_seq_before: 2,
      next_stream_seq_after: 3,
      mutation_count: 1,
      created_rooms: [],
      events: [
        {
          txn_key: [binding.matrix_room_id, second.type, "legacy-delta-txn"].join(
            "\u001f"
          ),
          event: second,
        },
      ],
    }) + "\n"
  );
  return {
    storagePath,
    deltaPath,
    first,
    second,
    beforeJson: statSync(storagePath),
    beforeDelta: statSync(deltaPath),
  };
}

function writeLargeRoomMetadataLegacyFixture(binding, {
  eventCount = 650,
  extraRoomEventIds = 35_000,
} = {}) {
  const storagePath = getRouteCMatrixStoragePath();
  const deltaPath = getRouteCMatrixStorageDeltaPath(storagePath);
  const now = Date.now();
  const human = getRouteCMatrixActorByKey(binding, "human");
  assert(human, "large fixture must resolve human actor");
  const eventsById = {};
  const txnToEventId = {};
  const eventIds = [];
  for (let index = 1; index <= eventCount; index += 1) {
    const eventId = `$p007-large-${index}`;
    eventIds.push(eventId);
    const txnId = `large-txn-${index}`;
    eventsById[eventId] = {
      type: "m.room.message",
      room_id: binding.matrix_room_id,
      sender: human.matrix_user_id,
      content: semanticContent("message.user", `large metadata event ${index}`),
      event_id: eventId,
      origin_server_ts: now + index,
      unsigned: {
        transaction_id: txnId,
        routec_host_owned_matrix_storage: true,
        host_session_id: binding.host_session_id,
        routec_matrix_actor_key: human.actor_key,
        routec_matrix_actor_kind: human.actor_kind,
        routec_matrix_actor_display_name: human.display_name,
        routec_matrix_actor_sender_source: human.sender_source,
        committed_transcript_truth: "matrix_room_timeline",
      },
      routec_stream_seq: index,
    };
    txnToEventId[
      [binding.matrix_room_id, "m.room.message", txnId].join("\u001f")
    ] = eventId;
  }
  for (let index = 0; index < extraRoomEventIds; index += 1) {
    eventIds.push(`$p007-large-padding-${index}`);
  }
  const room = {
    room_id: binding.matrix_room_id,
    host_session_id: binding.host_session_id,
    host_agent_id: binding.host_agent_id,
    matrix_user_id: binding.matrix_user_id,
    routec_matrix_actor_registry: binding.routec_matrix_actor_registry,
    created_at: new Date(now).toISOString(),
    created_at_ms: now,
    state_events: {},
    event_ids: eventIds,
  };
  writeFileSync(
    storagePath,
    JSON.stringify({
      schema_version: "routec.host_owned_matrix_storage.v1",
      created_at: new Date(now).toISOString(),
      updated_at: new Date(now).toISOString(),
      next_stream_seq: eventCount + 1,
      rooms: {
        [binding.matrix_room_id]: room,
      },
      events_by_id: eventsById,
      txn_to_event_id: txnToEventId,
    }) + "\n"
  );
  writeFileSync(deltaPath, "");
  return {
    storagePath,
    deltaPath,
    eventCount,
    extraRoomEventIds,
    beforeJson: statSync(storagePath),
    beforeDelta: statSync(deltaPath),
  };
}

async function matrixSend({ binding, txnId, content }) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    binding.matrix_room_id
  )}/send/m.room.message/${encodeURIComponent(txnId)}`;
  return handleRouteCMatrixStorageRequest({
    req: { method: "PUT" },
    path,
    url: new URL(`http://routec.test${path}`),
    body: content,
    binding,
  });
}

async function matrixMessages({ binding, limit = 10 }) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    binding.matrix_room_id
  )}/messages`;
  const url = new URL(`http://routec.test${path}`);
  url.searchParams.set("dir", "b");
  url.searchParams.set("limit", String(limit));
  return handleRouteCMatrixStorageRequest({
    req: { method: "GET" },
    path,
    url,
    body: null,
    binding,
  });
}

async function matrixSync({ binding, since = null }) {
  const path = "/_matrix/client/v3/sync";
  const url = new URL(`http://routec.test${path}`);
  if (since) url.searchParams.set("since", since);
  url.searchParams.set("timeout", "0");
  return handleRouteCMatrixStorageRequest({
    req: { method: "GET" },
    path,
    url,
    body: null,
    binding,
  });
}

async function matrixContext({ binding, eventId }) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    binding.matrix_room_id
  )}/context/${encodeURIComponent(eventId)}`;
  return handleRouteCMatrixStorageRequest({
    req: { method: "GET" },
    path,
    url: new URL(`http://routec.test${path}`),
    body: null,
    binding,
  });
}

async function matrixSearch({ binding, searchTerm }) {
  const path = "/_matrix/client/v3/search";
  return handleRouteCMatrixStorageRequest({
    req: { method: "POST" },
    path,
    url: new URL(`http://routec.test${path}`),
    body: {
      search_categories: {
        room_events: {
          search_term: searchTerm,
          order_by: "recent",
          filter: { limit: 10 },
        },
      },
    },
    binding,
  });
}

function sameFileSignature(before, after) {
  return before.size === after.size && before.mtimeMs === after.mtimeMs;
}

async function waitForStorageReady({ timeoutMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let latest = null;
  while (Date.now() < deadline) {
    latest = checkRouteCMatrixStorageHealth();
    if (latest.status === "ok" && latest.storage_ready === true &&
        getRouteCMatrixStorageBootMigrationStatusForTest().status !== "running") return latest;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `Timed out waiting for Matrix SQLite storage readiness: ${JSON.stringify(
      latest,
      null,
      2
    )}`
  );
}

const binding = bindingFor("migration");
const fixture = writeLegacyJsonFixture(binding);
assert(
  statSync(fixture.storagePath).size > 128 * 1024,
  "fixture must cross multiple migration read chunks"
);
resetRouteCMatrixSQLiteMigrationDiagnosticsForTest();
openRouteCMatrixSQLiteStore({ jsonStoragePath: fixture.storagePath });
const health = checkRouteCMatrixStorageHealth();
const sqliteHealth = getRouteCMatrixSQLiteStorageHealth({
  jsonStoragePath: fixture.storagePath,
});
assert.equal(health.status, "ok", JSON.stringify(health, null, 2));
assert.equal(health.storage_mode, "sqlite");
assert.equal(health.sqlite_schema_version, MATRIX_SQLITE_SCHEMA_VERSION);
assert.equal(
  health.migration_status,
  "validated_existing_sqlite_navigation_indexes_optional_absent"
);
assert.equal(health.storage_ready, true);
assert.equal(sqliteHealth.storage_ready, true);
assert.equal(sqliteHealth.navigation_indexes_ready, false);
assert.equal(health.exact_counts_collected, false);
assert.equal(health.unique_index_ready, true);
assert.equal(health.unique_index_name, MATRIX_STREAM_SEQ_UNIQUE_INDEX);
assert.equal(health.next_stream_seq, 3);
for (const removedCountField of [
  "room_count",
  "timeline_event_count",
  "actor_count",
  "txn_mapping_count",
  "latest_stream_seq",
  "search_row_count",
]) {
  assert.equal(
    Object.prototype.hasOwnProperty.call(health, removedCountField),
    false,
    `shallow health must omit ${removedCountField}`
  );
}
const initialDeepHealth = getRouteCMatrixSQLiteDeepHealth({
  jsonStoragePath: getRouteCMatrixStoragePath(),
});
assert.equal(initialDeepHealth.exact_counts_collected, true);
assert.equal(initialDeepHealth.room_count, 1);
assert.equal(initialDeepHealth.timeline_event_count, 2);
assert.equal(
  initialDeepHealth.actor_count,
  binding.routec_matrix_actor_registry.actors.length
);
assert.equal(initialDeepHealth.txn_mapping_count, 2);
assert.equal(initialDeepHealth.latest_stream_seq, 3);
assert.equal(initialDeepHealth.search_row_count, 2);
assert.equal(
  getRouteCMatrixSQLiteStoragePath(getRouteCMatrixStoragePath()),
  join(tempMatrixDir, "homeserver.sqlite")
);
const migrationDiagnostics = getRouteCMatrixSQLiteMigrationDiagnosticsForTest();
assert.equal(
  migrationDiagnostics.snapshotFullReadJsonParseCount,
  0,
  "migration must not use JSON.parse(readFileSync(homeserver.db))"
);
assert.equal(
  migrationDiagnostics.snapshotImportMode,
  "streaming_top_level_entries"
);
assert.equal(migrationDiagnostics.deltaImportMode, "streaming_jsonl_lines");
assert.equal(migrationDiagnostics.deltaStreamingRecordParseCount, 1);
assert(
  migrationDiagnostics.snapshotStreamingEntryParseCount >= 3,
  "migration must parse snapshot entries through streaming callbacks"
);

const schema = routeCMatrixSQLiteSchemaIntrospection({
  jsonStoragePath: getRouteCMatrixStoragePath(),
});
for (const tableDefinition of MATRIX_SQLITE_TABLE_DEFINITIONS) {
  const match = tableDefinition.match(/CREATE TABLE IF NOT EXISTS ([a-z_]+)/);
  assert(match, `table definition must be parseable: ${tableDefinition}`);
  assert(schema.columns[match[1]], `missing SQLite table ${match[1]}`);
}
for (const indexDefinition of MATRIX_SQLITE_INDEX_DEFINITIONS) {
  const match = indexDefinition.match(/CREATE INDEX IF NOT EXISTS ([a-z_]+)/);
  assert(match, `index definition must be parseable: ${indexDefinition}`);
  assert(
    schema.indexes.some((entry) => entry.name === match[1]),
    `missing SQLite index ${match[1]}`
  );
}
assert(
  schema.indexes.some(
    (entry) =>
      entry.name === MATRIX_STREAM_SEQ_UNIQUE_INDEX &&
      /CREATE\s+UNIQUE\s+INDEX/i.test(entry.sql)
  ),
  "global stream_seq UNIQUE index must exist"
);
for (const column of [
  "event_id",
  "room_id",
  "type",
  "sender",
  "stream_seq",
  "state_key",
  "is_state",
  "origin_server_ts",
  "semantic_type",
  "search_text",
  "content_json",
  "unsigned_json",
]) {
  assert(schema.columns.matrix_events.includes(column), `missing column ${column}`);
}

resetRouteCMatrixLegacyStoreReconstructionDiagnosticsForTest();
process.env.OYSTERUN_ROUTEC_ASSERT_NO_FULL_STORE_RECONSTRUCTION = "1";

const initialSync = await matrixSync({ binding });
assert.equal(initialSync.status, 200);
assert.equal(initialSync.body.next_batch, "routec_s3");
const initialTimeline = initialSync.body.rooms.join[binding.matrix_room_id].timeline;
assert.equal(initialTimeline.limited, false);
assert.equal(
  initialTimeline.prev_batch,
  "routec_s1",
  "a complete non-empty initial timeline must retain a saved-sync anchor"
);
assert.equal(
  Object.prototype.hasOwnProperty.call(
    initialSync.body,
    "routec_sync_checkpoint_proof"
  ),
  false,
  "debug-off sync must omit nonstandard checkpoint proof"
);
assert.deepEqual(
  initialTimeline.events.map((event) => event.event_id),
  [fixture.first.event_id, fixture.second.event_id]
);

const completeIncrementalSync = await matrixSync({
  binding,
  since: "routec_s2",
});
const completeIncrementalTimeline =
  completeIncrementalSync.body.rooms.join[binding.matrix_room_id].timeline;
assert.equal(completeIncrementalTimeline.limited, false);
assert.equal(completeIncrementalTimeline.prev_batch, "routec_s2");
assert.deepEqual(
  completeIncrementalTimeline.events.map((event) => event.event_id),
  [fixture.second.event_id]
);

const currentCheckpointSync = await matrixSync({
  binding,
  since: "routec_s3",
});
const currentCheckpointTimeline =
  currentCheckpointSync.body.rooms.join[binding.matrix_room_id].timeline;
assert.equal(currentCheckpointTimeline.limited, false);
assert.equal(currentCheckpointTimeline.events.length, 0);
assert.equal(
  Object.prototype.hasOwnProperty.call(currentCheckpointTimeline, "prev_batch"),
  false
);

const emptyBinding = bindingFor("empty-room");
ensureRouteCMatrixRoomStorage({ binding: emptyBinding });
const emptyInitialSync = await matrixSync({ binding: emptyBinding });
const emptyInitialTimeline =
  emptyInitialSync.body.rooms.join[emptyBinding.matrix_room_id].timeline;
assert.equal(emptyInitialTimeline.limited, false);
assert.equal(emptyInitialTimeline.events.length, 0);
assert.equal(
  Object.prototype.hasOwnProperty.call(emptyInitialTimeline, "prev_batch"),
  false,
  "a truly empty room must not fabricate a backward timeline anchor"
);

const messages = await matrixMessages({ binding });
assert.equal(messages.status, 200);
assert.deepEqual(
  messages.body.chunk.map((event) => event.event_id),
  [fixture.second.event_id, fixture.first.event_id]
);

const neighbors = readRouteCHostOwnerMessageNeighbors({
  binding,
  roomId: binding.matrix_room_id,
  anchorPosition: "latest",
});
assert.equal(neighbors.status, "ok");
assert.equal(neighbors.previous, null);
assert.equal(neighbors.next, null);
assert.equal(neighbors.boundaries.no_completed_turns, true);
assert.equal(
  neighbors.proof.lookup_strategy,
  "unindexed_completed_turn_final_message"
);
assert.deepEqual(neighbors.proof.navigation_index_names, []);

const context = await matrixContext({ binding, eventId: fixture.second.event_id });
assert.equal(context.status, 200);
assert.equal(context.body.event.event_id, fixture.second.event_id);
assert.equal(context.body.events_before[0].event_id, fixture.first.event_id);

const search = await matrixSearch({ binding, searchTerm: "delta searchable" });
assert.equal(search.status, 200);
assert(
  search.body.search_categories.room_events.results.some(
    (entry) => entry.result.event_id === fixture.second.event_id
  ),
  "SQLite-backed search should find migrated delta event"
);
const productSearchFirstPage = searchRouteCMatrixRoomEvents({
  binding,
  searchTerm: "searchable body",
  limit: 1,
});
const productSearchFirstRoomEvents =
  productSearchFirstPage.search_categories.room_events;
assert.equal(productSearchFirstRoomEvents.results.length, 1);
assert.equal(
  productSearchFirstRoomEvents.results[0].result.event_id,
  fixture.second.event_id
);
assert.equal(productSearchFirstRoomEvents.results[0].category, "message.user");
assert.match(productSearchFirstRoomEvents.next_batch, /^routec_s[1-9]\d*$/);
const productSearchSecondPage = searchRouteCMatrixRoomEvents({
  binding,
  searchTerm: "searchable body",
  limit: 1,
  nextBatchToken: productSearchFirstRoomEvents.next_batch,
});
const productSearchSecondRoomEvents =
  productSearchSecondPage.search_categories.room_events;
assert.equal(productSearchSecondRoomEvents.results.length, 1);
assert.equal(
  productSearchSecondRoomEvents.results[0].result.event_id,
  fixture.first.event_id
);
assert.equal(productSearchSecondRoomEvents.next_batch, null);

const duplicate = await matrixSend({
  binding,
  txnId: "legacy-delta-txn",
  content: fixture.second.content,
});
assert.equal(duplicate.status, 200);
assert.equal(duplicate.body.event_id, fixture.second.event_id);
assert.equal(duplicate.body.duplicate_txn, true);

const batchProof = await runRouteCMatrixStorageWriteBatch(async () => {
  const first = await matrixSend({
    binding,
    txnId: "sqlite-runtime-first",
    content: semanticContent("tool.call", "sqlite runtime first"),
  });
  const second = await matrixSend({
    binding,
    txnId: "sqlite-runtime-second",
    content: semanticContent("tool.result", "sqlite runtime second"),
  });
  return [first.body.event_id, second.body.event_id];
});
assert.equal(batchProof.sqlite_transaction_used, true);
assert.equal(batchProof.json_delta_write_used, false);
assert.equal(batchProof.runtime_json_dual_write, false);
assert.equal(batchProof.full_store_json_stringify_per_batch_eliminated, true);
assert.equal(batchProof.durable_write_count, 2);
assert.equal(batchProof.committed_prefix_count, 2);
assert.equal(batchProof.result.length, 2);

const contiguousToolRun = readRouteCMatrixToolRun({
  binding,
  eventId: batchProof.result[0],
});
assert.equal(contiguousToolRun.status, "ok");
assert.deepEqual(
  contiguousToolRun.events.map((event) => event.event_id),
  batchProof.result
);
const retainedToolRun = readRouteCMatrixToolRun({
  binding,
  eventId: batchProof.result[1],
  retainedEventIds: [...batchProof.result].reverse(),
});
assert.equal(retainedToolRun.status, "ok");
assert.deepEqual(
  retainedToolRun.events.map((event) => event.event_id),
  batchProof.result
);
assert.deepEqual(getRouteCMatrixLegacyStoreReconstructionDiagnosticsForTest(), {
  legacy_full_store_reconstruction_count: 0,
  sqlite_live_no_full_store_reconstruction_guard_available: true,
});

const prePinCheckpointSync = await matrixSync({
  binding,
  since: "routec_s5",
});
assert.deepEqual(
  prePinCheckpointSync.body.rooms.join[binding.matrix_room_id].state.events,
  [],
  "incremental sync must not replay unchanged room state"
);

const pinnedPath = `/_matrix/client/v3/rooms/${encodeURIComponent(
  binding.matrix_room_id
)}/state/m.room.pinned_events/`;
const pinWrite = await handleRouteCMatrixStorageRequest({
  req: { method: "PUT" },
  path: pinnedPath,
  url: new URL(`http://routec.test${pinnedPath}`),
  body: { pinned: [batchProof.result[0]] },
  binding,
});
assert.equal(pinWrite.status, 200);
const pinIncrementalSync = await matrixSync({
  binding,
  since: "routec_s5",
});
assert.deepEqual(
  pinIncrementalSync.body.rooms.join[binding.matrix_room_id].state.events.map(
    (event) => event.type
  ),
  ["m.room.pinned_events"],
  "incremental sync must return state replaced after its checkpoint"
);
const postPinCheckpointSync = await matrixSync({
  binding,
  since: "routec_s6",
});
assert.deepEqual(
  postPinCheckpointSync.body.rooms.join[binding.matrix_room_id].state.events,
  [],
  "current-checkpoint sync must not replay the pinned state event"
);
const pinRead = await handleRouteCMatrixStorageRequest({
  req: { method: "GET" },
  path: pinnedPath,
  url: new URL(`http://routec.test${pinnedPath}`),
  body: null,
  binding,
});
assert.deepEqual(pinRead.body.pinned, [batchProof.result[0]]);

assert(
  sameFileSignature(fixture.beforeJson, statSync(fixture.storagePath)),
  "legacy homeserver.db must not change after SQLite runtime writes"
);
assert(
  sameFileSignature(fixture.beforeDelta, statSync(fixture.deltaPath)),
  "legacy homeserver.db.delta.jsonl must not change after SQLite runtime writes"
);

const finalHealth = checkRouteCMatrixStorageHealth();
assert.equal(finalHealth.storage_mode, "sqlite");
assert.equal(finalHealth.exact_counts_collected, false);
const finalDeepHealth = getRouteCMatrixSQLiteDeepHealth({
  jsonStoragePath: getRouteCMatrixStoragePath(),
});
assert.equal(finalDeepHealth.room_count, 2);
assert.equal(finalDeepHealth.timeline_event_count, 4);
assert.equal(finalDeepHealth.state_event_count, 1);
assert.equal(finalDeepHealth.txn_mapping_count, 4);
assert.equal(finalDeepHealth.search_row_count, 4);
assert.deepEqual(getRouteCMatrixLegacyStoreReconstructionDiagnosticsForTest(), {
  legacy_full_store_reconstruction_count: 0,
  sqlite_live_no_full_store_reconstruction_guard_available: true,
});
assert(
  readFileSync(finalHealth.migration_proof_path, "utf8").includes(
    "routec.matrix_sqlite_migration_proof.v1"
  ),
  "migration proof must be retained"
);
const finalMigrationProof = JSON.parse(
  readFileSync(finalHealth.migration_proof_path, "utf8")
);
assert.match(
  finalMigrationProof.source_json.sha256,
  /^[0-9a-f]{64}$/,
  "actual migration proof must retain full source JSON SHA-256"
);
assert.match(
  finalMigrationProof.source_delta.sha256,
  /^[0-9a-f]{64}$/,
  "actual migration proof must retain full source delta SHA-256"
);

const activeLockMatrixDir = join(tempRoot, "active-lock", "matrix");
mkdirSync(activeLockMatrixDir, { recursive: true });
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
  activeLockMatrixDir,
  "homeserver.db"
);
const activeLockBinding = bindingFor("active-lock");
const activeLockFixture = writeLegacyJsonFixture(activeLockBinding);
const activeLockSqlitePath = getRouteCMatrixSQLiteStoragePath(
  activeLockFixture.storagePath
);
writeFileSync(
  `${activeLockSqlitePath}.migration.lock`,
  JSON.stringify(
    {
      schema_version: "routec.matrix_sqlite_migration_lock.v1",
      pid: process.pid,
      started_at: new Date().toISOString(),
      target_path: activeLockSqlitePath,
    },
    null,
    2
  ) + "\n"
);
resetRouteCMatrixSQLiteMigrationDiagnosticsForTest();
const activeLockHealth = checkRouteCMatrixStorageHealth();
assert.equal(activeLockHealth.status, "degraded");
assert.equal(activeLockHealth.code, "matrix_storage_migration_not_ready");
assert.equal(activeLockHealth.storage_ready, false);
assert.equal(activeLockHealth.readiness_metadata_only, true);
assert.equal(
  activeLockHealth.migration_readiness_source,
  "bounded_stat_metadata_path_hash"
);
assert.equal(activeLockHealth.source_json.readiness_metadata_only, true);
assert.equal(activeLockHealth.source_delta.readiness_metadata_only, true);
assert.equal(activeLockHealth.source_json.content_sha256_computed, false);
assert.equal(activeLockHealth.source_delta.content_sha256_computed, false);
assert.equal(
  Object.hasOwn(activeLockHealth.source_json, "sha256"),
  false,
  "pending readiness must not expose a content SHA-256 for legacy JSON"
);
assert.equal(
  Object.hasOwn(activeLockHealth.source_delta, "sha256"),
  false,
  "pending readiness must not expose a content SHA-256 for legacy delta"
);
assert.match(activeLockHealth.source_json.path_hash, /^[0-9a-f]{64}$/);
assert.match(activeLockHealth.source_delta.path_hash, /^[0-9a-f]{64}$/);
const activeLockDiagnostics =
  getRouteCMatrixSQLiteMigrationDiagnosticsForTest();
assert.equal(
  activeLockDiagnostics.readinessFullFileSignatureCount,
  0,
  "pending readiness must not call full file signature hashing"
);
assert.equal(
  activeLockDiagnostics.readinessSignatureMode,
  "bounded_stat_metadata_path_hash"
);
assert(
  activeLockDiagnostics.readinessMetadataOnlySignatureCount >= 2,
  "pending readiness must use bounded metadata signatures for JSON and delta"
);
assert.equal(activeLockHealth.migration_status, "migration_in_progress_or_locked");
assert.equal(existsSync(activeLockSqlitePath), false);
const activeLockTrigger = triggerRouteCMatrixStorageBootMigration({
  reason: "p007_active_lock_guard",
});
assert.equal(activeLockTrigger.status, "blocked_active_lock");
assert.equal(existsSync(activeLockSqlitePath), false);

const staleLockMatrixDir = join(tempRoot, "stale-lock", "matrix");
mkdirSync(staleLockMatrixDir, { recursive: true });
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
  staleLockMatrixDir,
  "homeserver.db"
);
const staleLockBinding = bindingFor("stale-lock");
const staleLockFixture = writeLegacyJsonFixture(staleLockBinding);
const staleLockSqlitePath = getRouteCMatrixSQLiteStoragePath(
  staleLockFixture.storagePath
);
const staleLockPath = `${staleLockSqlitePath}.migration.lock`;
const orphanTempPath = `${staleLockSqlitePath}.tmp-interrupted-fixture`;
writeFileSync(
  staleLockPath,
  JSON.stringify(
    {
      schema_version: "routec.matrix_sqlite_migration_lock.v1",
      pid: 999999,
      started_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      target_path: staleLockSqlitePath,
    },
    null,
    2
  ) + "\n"
);
writeFileSync(orphanTempPath, "");
// Recovery depends on proved owner absence, including immediately after a crash.
assert.equal(checkRouteCMatrixStorageHealth().migration_lock.stale, true);
resetRouteCMatrixSQLiteMigrationDiagnosticsForTest();
openRouteCMatrixSQLiteStore({ jsonStoragePath: staleLockFixture.storagePath });
assert.equal(existsSync(staleLockSqlitePath), true);
assert.equal(existsSync(staleLockPath), false);
assert.equal(existsSync(orphanTempPath), true);
assert.equal(
  getRouteCMatrixSQLiteMigrationDiagnosticsForTest()
    .snapshotFullReadJsonParseCount,
  0
);
const staleLockHealth = checkRouteCMatrixStorageHealth();
assert.equal(staleLockHealth.status, "ok", JSON.stringify(staleLockHealth));
assert.equal(
  staleLockHealth.migration_status,
  "validated_existing_sqlite_navigation_indexes_optional_absent"
);

const bootTriggerMatrixDir = join(tempRoot, "boot-trigger", "matrix");
mkdirSync(bootTriggerMatrixDir, { recursive: true });
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
  bootTriggerMatrixDir,
  "homeserver.db"
);
const bootTriggerBinding = bindingFor("boot-trigger");
const bootTriggerFixture = writeLegacyJsonFixture(bootTriggerBinding);
const bootTriggerSqlitePath = getRouteCMatrixSQLiteStoragePath(
  bootTriggerFixture.storagePath
);
resetRouteCMatrixSQLiteMigrationDiagnosticsForTest();
const bootBefore = checkRouteCMatrixStorageHealth();
assert.equal(bootBefore.status, "degraded");
assert.equal(bootBefore.storage_ready, false);
assert.equal(bootBefore.migration_status, "migration_required");
assert.equal(bootBefore.readiness_metadata_only, true);
assert.equal(bootBefore.source_json.content_sha256_computed, false);
assert.equal(existsSync(bootTriggerSqlitePath), false);
const bootTrigger = triggerRouteCMatrixStorageBootMigration({
  reason: "p007_boot_trigger_test",
});
assert.equal(bootTrigger.status, "started");
const bootDuring = checkRouteCMatrixStorageHealth();
if (bootDuring.status === "degraded") {
  assert.equal(bootDuring.storage_ready, false);
  assert.equal(bootDuring.migration_status, "migration_in_progress_or_locked");
  assert.equal(bootDuring.readiness_metadata_only, true);
}
const bootReady = await waitForStorageReady();
assert.equal(bootReady.storage_mode, "sqlite");
assert.equal(bootReady.storage_ready, true);
assert.equal(
  bootReady.migration_status,
  "validated_existing_sqlite_navigation_indexes_optional_absent"
);
assert.equal(existsSync(bootTriggerSqlitePath), true);
const bootMigrationStatus = getRouteCMatrixStorageBootMigrationStatusForTest();
assert.equal(bootMigrationStatus.status, "completed");
assert.equal(bootMigrationStatus.reason, "p007_boot_trigger_test");

const largeMetadataMatrixDir = join(tempRoot, "large-room-metadata", "matrix");
mkdirSync(largeMetadataMatrixDir, { recursive: true });
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
  largeMetadataMatrixDir,
  "homeserver.db"
);
const largeMetadataBinding = bindingFor("large-room-metadata");
const largeMetadataFixture =
  writeLargeRoomMetadataLegacyFixture(largeMetadataBinding);
const largeMetadataSqlitePath = getRouteCMatrixSQLiteStoragePath(
  largeMetadataFixture.storagePath
);
resetRouteCMatrixSQLiteMigrationDiagnosticsForTest();
const largeMetadataBefore = checkRouteCMatrixStorageHealth();
assert.equal(largeMetadataBefore.status, "degraded");
assert.equal(largeMetadataBefore.storage_ready, false);
assert.equal(largeMetadataBefore.readiness_metadata_only, true);
assert.equal(existsSync(largeMetadataSqlitePath), false);
const largeMetadataTrigger = triggerRouteCMatrixStorageBootMigration({
  reason: "p007_large_room_metadata_oom_class",
});
assert.equal(largeMetadataTrigger.status, "started");
const largeMetadataReady = await waitForStorageReady({ timeoutMs: 30000 });
assert.equal(largeMetadataReady.storage_mode, "sqlite");
assert.equal(largeMetadataReady.storage_ready, true);
assert.equal(
  largeMetadataReady.migration_status,
  "validated_existing_sqlite_navigation_indexes_optional_absent"
);
assert.equal(largeMetadataReady.exact_counts_collected, false);
const largeMetadataDeepHealth = getRouteCMatrixSQLiteDeepHealth({
  jsonStoragePath: largeMetadataFixture.storagePath,
});
assert.equal(
  largeMetadataDeepHealth.timeline_event_count,
  largeMetadataFixture.eventCount
);
assert.equal(
  largeMetadataDeepHealth.txn_mapping_count,
  largeMetadataFixture.eventCount
);
assert.equal(existsSync(largeMetadataSqlitePath), true);
const largeMetadataBootStatus =
  getRouteCMatrixStorageBootMigrationStatusForTest();
assert.equal(largeMetadataBootStatus.status, "completed");
assert.equal(
  largeMetadataBootStatus.reason,
  "p007_large_room_metadata_oom_class"
);
const largeMetadataDiagnostics = largeMetadataBootStatus.diagnostics;
assert(largeMetadataDiagnostics, "worker must report migration diagnostics");
assert.equal(
  largeMetadataDiagnostics.snapshotFullReadJsonParseCount,
  0,
  "large room metadata migration must not full-parse the legacy snapshot"
);
assert.equal(
  largeMetadataDiagnostics.roomImportMode,
  "streaming_room_metadata_skip_event_ids"
);
assert.equal(largeMetadataDiagnostics.roomMetadataStreamingEntryParseCount, 1);
assert.equal(largeMetadataDiagnostics.roomEventIdsArraySkippedCount, 1);
assert.equal(
  largeMetadataDiagnostics.skippedJsonValueMode,
  "streaming_non_allocating"
);
assert(
  largeMetadataDiagnostics.nonAllocatingJsonSkipCount >= 1,
  "large migration must use the non-allocating JSON skip path"
);
assert(
  largeMetadataDiagnostics.nonAllocatingJsonSkipCharCount >
    largeMetadataFixture.extraRoomEventIds,
  "large migration must stream-skip the large room event_ids value"
);
assert(
  largeMetadataDiagnostics.sqliteWriteBatchCommitCount > 1,
  "large migration must commit SQLite writes in bounded batches"
);
const largeMetadataProof = JSON.parse(
  readFileSync(largeMetadataReady.migration_proof_path, "utf8")
);
assert.equal(
  largeMetadataProof.room_import_mode,
  "streaming_room_metadata_skip_event_ids"
);
assert.equal(
  largeMetadataProof.skipped_json_value_mode,
  "streaming_non_allocating"
);
assert.equal(largeMetadataProof.room_event_ids_array_skipped_count, 1);
assert(
  largeMetadataProof.non_allocating_json_skip_char_count >
    largeMetadataFixture.extraRoomEventIds,
  "migration proof must record non-allocating streamed skipped characters"
);
assert(
  largeMetadataProof.sqlite_write_batch_commit_count > 1,
  "migration proof must record bounded batch commits"
);

console.log("P007 Matrix SQLite focused tests PASS");
