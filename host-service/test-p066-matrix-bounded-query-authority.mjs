// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert";
import Database from "better-sqlite3";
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

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p066-bounded-"));
const configDir = join(tempRoot, "host");
const matrixDir = join(tempRoot, "matrix");
mkdirSync(configDir, { recursive: true });
mkdirSync(matrixDir, { recursive: true });
// Positively bind fixture metadata; no Host listener/service is started.
writeFileSync(join(configDir, "config.json"), JSON.stringify({ port: 12282 }) + "\n", { mode: 0o600 });
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
  matrixDir,
  "homeserver.db"
);

const config = await import(`./config.mjs?p066=${Date.now()}`);
const {
  createRouteCMatrixRoomBinding,
} = await import(`./matrix-room-binding.mjs?p066=${Date.now()}`);
const {
  checkRouteCMatrixStorageHealth,
  ensureRouteCMatrixRoomStorage,
  getRouteCMatrixStoragePath,
  handleRouteCMatrixStorageRequest,
  runRouteCMatrixStorageWriteBatch,
} = await import(`./routec-matrix-storage-adapter.mjs?p066=${Date.now()}`);
const {
  MATRIX_STREAM_SEQ_UNIQUE_INDEX,
  getRouteCMatrixSQLiteDeepHealth,
  getRouteCMatrixSQLiteStorageHealth,
  getRouteCMatrixSQLiteStoragePath,
  initializeSchema,
  routeCMatrixSQLiteSchemaIntrospection,
} = await import(`./routec-matrix-sqlite-store.mjs?p066=${Date.now()}`);

function bindingFor(label) {
  return createRouteCMatrixRoomBinding({
    session: {
      id: `p066-${label}-session`,
      sessionName: `P066 ${label}`,
      provider: "debug-fixture",
    },
    agentId: `p066-${label}-agent`,
  });
}

function semanticContent(index, searchBody = "p066 bounded needle") {
  return {
    msgtype: "m.text",
    body: `${searchBody} ${index}`,
    "org.oysterun.semantic.v1": {
      semantic_type: "message.user",
      semantic_category: "message.user",
      body: `${searchBody} ${index}`,
      text: `${searchBody} ${index}`,
      summary: `${searchBody} ${index}`,
    },
  };
}

function largeSemanticContent(body) {
  return {
    msgtype: "m.text",
    body,
    "org.oysterun.semantic.v1": {
      semantic_type: "message.user",
      semantic_category: "message.user",
    },
  };
}

async function matrixSend({ binding, txnId, index, content = null }) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    binding.matrix_room_id
  )}/send/m.room.message/${encodeURIComponent(txnId)}`;
  return handleRouteCMatrixStorageRequest({
    req: { method: "PUT" },
    path,
    url: new URL(`http://routec.test${path}`),
    body: content || semanticContent(index),
    binding,
  });
}

async function matrixMessages({
  binding,
  from = null,
  limit = 100,
  direction = "b",
}) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    binding.matrix_room_id
  )}/messages`;
  const url = new URL(`http://routec.test${path}`);
  url.searchParams.set("dir", direction);
  url.searchParams.set("limit", String(limit));
  if (from) url.searchParams.set("from", from);
  return handleRouteCMatrixStorageRequest({
    req: { method: "GET", aborted: false },
    path,
    url,
    body: null,
    binding,
  });
}

async function matrixSync({ binding, limit = 100, since = null }) {
  const path = "/_matrix/client/v3/sync";
  const url = new URL(`http://routec.test${path}`);
  url.searchParams.set(
    "filter",
    JSON.stringify({ room: { timeline: { limit } } })
  );
  if (since) url.searchParams.set("since", since);
  return handleRouteCMatrixStorageRequest({
    req: { method: "GET", on() {}, off() {} },
    path,
    url,
    body: null,
    binding,
  });
}

async function matrixSearch({ binding, nextBatch = null, limit = 100 }) {
  const path = "/_matrix/client/v3/search";
  const url = new URL(`http://routec.test${path}`);
  if (nextBatch) url.searchParams.set("next_batch", nextBatch);
  return handleRouteCMatrixStorageRequest({
    req: { method: "POST" },
    path,
    url,
    body: {
      search_categories: {
        room_events: {
          search_term: "p066 bounded needle",
          order_by: "recent",
          filter: { limit },
        },
      },
    },
    binding,
  });
}

function createPreP066Database({ label, events, nextStreamSeq }) {
  const fixtureDir = join(tempRoot, label);
  mkdirSync(fixtureDir, { recursive: true });
  const jsonStoragePath = join(fixtureDir, "homeserver.db");
  const sqlitePath = getRouteCMatrixSQLiteStoragePath(jsonStoragePath);
  const db = new Database(sqlitePath);
  initializeSchema(db);
  db.prepare(
    `INSERT INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `!${label}:oysterun.local`,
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
  const insert = db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', ?, ?, NULL, 0, ?, 'message.user', '', '{}', '{}')`
  );
  for (const event of events) {
    insert.run(
      event.eventId,
      `!${label}:oysterun.local`,
      `@${label}:oysterun.local`,
      event.streamSeq,
      event.streamSeq
    );
  }
  if (nextStreamSeq !== undefined) {
    db.prepare(
      `INSERT INTO matrix_schema_meta(key, value) VALUES ('next_stream_seq', ?)`
    ).run(String(nextStreamSeq));
  }
  db.close();
  return { jsonStoragePath, sqlitePath };
}

config.writeDebugConfig({
  debug_routec_chat_liveness_diagnostics_enabled: false,
});

const binding = bindingFor("request-path");
ensureRouteCMatrixRoomStorage({ binding });
for (let index = 1; index <= 103; index += 1) {
  const sent = await matrixSend({
    binding,
    txnId: `p066-event-${index}`,
    index,
  });
  assert.equal(sent.status, 200);
}

const firstMessages = await matrixMessages({ binding });
assert.equal(firstMessages.status, 200);
assert.equal(firstMessages.body.chunk.length, 100);
assert.equal(firstMessages.body.has_more, true);
assert.equal(firstMessages.body.routec_messages_checkpoint_proof, undefined);
assert.equal(firstMessages.body.routec_messages_transfer_budget_proof, undefined);
const secondMessages = await matrixMessages({
  binding,
  from: firstMessages.body.end,
});
assert.equal(secondMessages.body.chunk.length, 3);
assert.equal(secondMessages.body.has_more, false);
assert.equal(
  new Set([
    ...firstMessages.body.chunk.map((event) => event.event_id),
    ...secondMessages.body.chunk.map((event) => event.event_id),
  ]).size,
  103,
  "messages continuation must contain no duplicate or omitted event"
);

const firstForwardMessages = await matrixMessages({
  binding,
  direction: "f",
});
assert.equal(firstForwardMessages.body.chunk.length, 100);
assert.equal(firstForwardMessages.body.has_more, true);
const secondForwardMessages = await matrixMessages({
  binding,
  direction: "f",
  from: firstForwardMessages.body.end,
});
assert.equal(secondForwardMessages.body.chunk.length, 3);
assert.equal(secondForwardMessages.body.has_more, false);
assert.equal(
  new Set([
    ...firstForwardMessages.body.chunk.map((event) => event.event_id),
    ...secondForwardMessages.body.chunk.map((event) => event.event_id),
  ]).size,
  103,
  "forward messages continuation must contain no duplicate or omitted event"
);

const initialSync = await matrixSync({ binding });
const syncTimeline = initialSync.body.rooms.join[binding.matrix_room_id].timeline;
assert.equal(syncTimeline.events.length, 100);
assert.equal(syncTimeline.limited, true);
assert.equal(initialSync.body.routec_sync_checkpoint_proof, undefined);
assert.equal(initialSync.body.routec_sync_budget_proof, undefined);
const incrementalSync = await matrixSync({
  binding,
  since: "routec_s1",
});
const incrementalTimeline =
  incrementalSync.body.rooms.join[binding.matrix_room_id].timeline;
assert.equal(incrementalTimeline.events.length, 100);
assert.equal(incrementalTimeline.limited, true);
assert.equal(incrementalTimeline.prev_batch, "routec_s4");

const searchPage = await matrixSearch({ binding });
const roomSearch = searchPage.body.search_categories.room_events;
assert.equal(roomSearch.results.length, 100);
assert.equal(typeof roomSearch.next_batch, "string");
assert.equal(Object.prototype.hasOwnProperty.call(roomSearch, "count"), false);
assert.equal(searchPage.body.routec_body_keyword_search_proof, undefined);
const searchContinuation = await matrixSearch({
  binding,
  nextBatch: roomSearch.next_batch,
});
assert.equal(
  searchContinuation.body.search_categories.room_events.results.length,
  3
);
assert.equal(
  new Set([
    ...roomSearch.results.map((entry) => entry.result.event_id),
    ...searchContinuation.body.search_categories.room_events.results.map(
      (entry) => entry.result.event_id
    ),
  ]).size,
  103,
  "search continuation must contain no duplicate or omitted result"
);

const contextTarget = firstMessages.body.chunk[50].event_id;
const contextPath = `/_matrix/client/v3/rooms/${encodeURIComponent(
  binding.matrix_room_id
)}/context/${encodeURIComponent(contextTarget)}`;
const contextUrl = new URL(`http://routec.test${contextPath}`);
contextUrl.searchParams.set("limit", "100");
const context = await handleRouteCMatrixStorageRequest({
  req: { method: "GET" },
  path: contextPath,
  url: contextUrl,
  body: null,
  binding,
});
assert.equal(context.status, 200);
assert.equal(
  context.body.events_before.length + context.body.events_after.length,
  100
);
assert.equal(context.body.routec_context_focus_proof, undefined);

config.writeDebugConfig({
  debug_routec_chat_liveness_diagnostics_enabled: true,
});
const debugMessages = await matrixMessages({ binding, limit: 10 });
assert.equal(debugMessages.status, 200);
assert.equal(debugMessages.body.routec_messages_checkpoint_proof.count_limited, true);
assert.equal(debugMessages.body.routec_messages_checkpoint_proof.has_more, true);
assert.equal(
  Object.prototype.hasOwnProperty.call(
    debugMessages.body.routec_messages_checkpoint_proof,
    "total_bound_room_event_count"
  ),
  false
);
assert.equal(
  Object.prototype.hasOwnProperty.call(
    debugMessages.body.routec_messages_transfer_budget_proof,
    "candidate_event_count"
  ),
  false
);

const shallowHealth = checkRouteCMatrixStorageHealth();
assert.equal(shallowHealth.status, "ok");
assert.equal(shallowHealth.exact_counts_collected, false);
assert.equal(shallowHealth.unique_index_ready, true);
for (const countField of [
  "room_count",
  "timeline_event_count",
  "state_event_count",
  "actor_count",
  "txn_mapping_count",
  "latest_stream_seq",
  "search_row_count",
]) {
  assert.equal(Object.prototype.hasOwnProperty.call(shallowHealth, countField), false);
}
const deepHealth = getRouteCMatrixSQLiteDeepHealth({
  jsonStoragePath: getRouteCMatrixStoragePath(),
});
assert.equal(deepHealth.exact_counts_collected, true);
assert.equal(deepHealth.timeline_event_count, 103);

let thirdBatchEventExecuted = false;
let batchFailure = null;
try {
  await runRouteCMatrixStorageWriteBatch(async () => {
    const first = await matrixSend({
      binding,
      txnId: "p066-prefix-first",
      index: 104,
    });
    assert.equal(first.status, 200);
    throw Object.assign(new Error("p066 deterministic middle failure"), {
      code: "P066_MIDDLE_FAILURE",
    });
    // c8 ignore next 1
    thirdBatchEventExecuted = true;
  });
} catch (err) {
  batchFailure = err;
}
assert(batchFailure, "batch must expose the deterministic middle failure");
assert.equal(thirdBatchEventExecuted, false);
assert.equal(
  batchFailure.routec_matrix_storage_batch_failure.committed_prefix_count,
  1
);
assert.equal(
  batchFailure.routec_matrix_storage_batch_failure.failed_position,
  2
);
const retryBatch = await runRouteCMatrixStorageWriteBatch(async () => {
  const responses = [];
  responses.push(
    await matrixSend({ binding, txnId: "p066-prefix-first", index: 104 })
  );
  responses.push(
    await matrixSend({ binding, txnId: "p066-prefix-second", index: 105 })
  );
  responses.push(
    await matrixSend({ binding, txnId: "p066-prefix-third", index: 106 })
  );
  return responses;
});
assert.equal(retryBatch.result[0].body.duplicate_txn, true);
assert.equal(retryBatch.result[1].status, 200);
assert.equal(retryBatch.result[2].status, 200);
assert.equal(retryBatch.committed_prefix_count, 2);

const beforeBusyNextSeq = checkRouteCMatrixStorageHealth().next_stream_seq;
const lockHolder = new Database(
  getRouteCMatrixSQLiteStoragePath(getRouteCMatrixStoragePath())
);
lockHolder.pragma("busy_timeout = 0");
lockHolder.exec("BEGIN IMMEDIATE");
const busyWrite = await matrixSend({
  binding,
  txnId: "p066-busy-retry",
  index: 107,
});
assert.equal(busyWrite.status, 503);
assert.equal(busyWrite.body.errcode, "M_UNAVAILABLE");
assert.equal(busyWrite.body.retry_after_ms, 1000);
lockHolder.exec("ROLLBACK");
lockHolder.close();
assert.equal(
  checkRouteCMatrixStorageHealth().next_stream_seq,
  beforeBusyNextSeq,
  "failed BEGIN IMMEDIATE must not advance sequence metadata"
);
const busyRetry = await matrixSend({
  binding,
  txnId: "p066-busy-retry",
  index: 107,
});
assert.equal(busyRetry.status, 200);

const laneResults = await Promise.all([
  Promise.all(
    Array.from({ length: 25 }, (_, index) =>
      matrixSend({
        binding,
        txnId: `p066-concurrency-a-${index}`,
        index: 200 + index,
      })
    )
  ),
  Promise.all(
    Array.from({ length: 25 }, (_, index) =>
      matrixSend({
        binding,
        txnId: `p066-concurrency-b-${index}`,
        index: 300 + index,
      })
    )
  ),
]);
assert(
  laneResults.flat().every((result) => result.status === 200),
  "both deterministic concurrency lanes must complete without storage error"
);
const afterConcurrencyDeepHealth = getRouteCMatrixSQLiteDeepHealth({
  jsonStoragePath: getRouteCMatrixStoragePath(),
});
assert.equal(afterConcurrencyDeepHealth.timeline_event_count, 157);

const exactLimitBinding = bindingFor("exact-limit");
ensureRouteCMatrixRoomStorage({ binding: exactLimitBinding });
for (let index = 1; index <= 100; index += 1) {
  const result = await matrixSend({
    binding: exactLimitBinding,
    txnId: `p066-exact-limit-${index}`,
    index,
  });
  assert.equal(result.status, 200);
}
const exactLimitMessages = await matrixMessages({
  binding: exactLimitBinding,
});
assert.equal(exactLimitMessages.body.chunk.length, 100);
assert.equal(exactLimitMessages.body.has_more, false);
await matrixSend({
  binding: exactLimitBinding,
  txnId: "p066-limit-plus-one",
  index: 101,
});
const limitPlusOneMessages = await matrixMessages({
  binding: exactLimitBinding,
});
assert.equal(limitPlusOneMessages.body.chunk.length, 100);
assert.equal(limitPlusOneMessages.body.has_more, true);

const budgetBinding = bindingFor("transfer-budget");
ensureRouteCMatrixRoomStorage({ binding: budgetBinding });
for (let index = 1; index <= 5; index += 1) {
  const largeBody = `P066_BUDGET_${index}_${"x".repeat(300 * 1024)}`;
  const result = await matrixSend({
    binding: budgetBinding,
    txnId: `p066-budget-${index}`,
    index,
    content: largeSemanticContent(largeBody),
  });
  assert.equal(result.status, 200);
}
const bothLimited = await matrixMessages({
  binding: budgetBinding,
  limit: 3,
});
assert.equal(bothLimited.body.chunk.length, 1);
assert.equal(
  bothLimited.body.routec_messages_checkpoint_proof.count_limited,
  true
);
assert.equal(
  bothLimited.body.routec_messages_transfer_budget_proof.budget_limited,
  true
);
assert.equal(bothLimited.body.has_more, true);
const budgetContinuation = await matrixMessages({
  binding: budgetBinding,
  from: bothLimited.body.end,
  limit: 3,
});
assert.equal(budgetContinuation.body.chunk.length, 1);
assert.notEqual(
  budgetContinuation.body.chunk[0].event_id,
  bothLimited.body.chunk[0].event_id
);

const oversizedBody = `P066_OVERSIZED_${"y".repeat(700 * 1024)}`;
const oversizedSend = await matrixSend({
  binding: budgetBinding,
  txnId: "p066-single-oversized",
  index: 6,
  content: largeSemanticContent(oversizedBody),
});
assert.equal(oversizedSend.status, 200);
const oversizedPage = await matrixMessages({
  binding: budgetBinding,
  limit: 3,
});
assert.equal(oversizedPage.body.chunk.length, 1);
assert.equal(oversizedPage.body.chunk[0].event_id, oversizedSend.body.event_id);
assert.equal(
  oversizedPage.body.routec_messages_transfer_budget_proof
    .single_event_exceeds_budget,
  true
);
assert.notEqual(oversizedPage.body.start, oversizedPage.body.end);

const sqliteSchema = routeCMatrixSQLiteSchemaIntrospection({
  jsonStoragePath: getRouteCMatrixStoragePath(),
});
assert(
  sqliteSchema.indexes.some(
    (index) =>
      index.name === MATRIX_STREAM_SEQ_UNIQUE_INDEX &&
      /CREATE\s+UNIQUE\s+INDEX/i.test(index.sql)
  )
);

const tooLow = createPreP066Database({
  label: "repair-too-low",
  events: [
    { eventId: "$repair-low-2", streamSeq: 2 },
    { eventId: "$repair-low-5", streamSeq: 5 },
  ],
  nextStreamSeq: 3,
});
const tooLowPending = getRouteCMatrixSQLiteStorageHealth({
  jsonStoragePath: tooLow.jsonStoragePath,
});
assert.equal(tooLowPending.storage_ready, false);
const tooLowReady = getRouteCMatrixSQLiteStorageHealth({
  jsonStoragePath: tooLow.jsonStoragePath,
  migrateIfNeeded: true,
});
assert.equal(tooLowReady.storage_ready, true);
assert.equal(tooLowReady.next_stream_seq, 6);
assert.equal(tooLowReady.startup_repair.repair_reason, "too_low");

const missingMetadata = createPreP066Database({
  label: "repair-missing",
  events: [{ eventId: "$repair-missing-4", streamSeq: 4 }],
});
const missingMetadataReady = getRouteCMatrixSQLiteStorageHealth({
  jsonStoragePath: missingMetadata.jsonStoragePath,
  migrateIfNeeded: true,
});
assert.equal(missingMetadataReady.next_stream_seq, 5);
assert.equal(missingMetadataReady.startup_repair.repair_reason, "missing");

const invalidMetadata = createPreP066Database({
  label: "repair-invalid",
  events: [{ eventId: "$repair-invalid-4", streamSeq: 4 }],
  nextStreamSeq: "not-an-integer",
});
const invalidMetadataReady = getRouteCMatrixSQLiteStorageHealth({
  jsonStoragePath: invalidMetadata.jsonStoragePath,
  migrateIfNeeded: true,
});
assert.equal(invalidMetadataReady.next_stream_seq, 5);
assert.equal(invalidMetadataReady.startup_repair.repair_reason, "invalid");

const highGap = createPreP066Database({
  label: "preserve-high-gap",
  events: [{ eventId: "$high-gap-5", streamSeq: 5 }],
  nextStreamSeq: 9,
});
const highGapReady = getRouteCMatrixSQLiteStorageHealth({
  jsonStoragePath: highGap.jsonStoragePath,
  migrateIfNeeded: true,
});
assert.equal(highGapReady.next_stream_seq, 9);
assert.equal(highGapReady.startup_repair, null);

const corruptSequence = createPreP066Database({
  label: "corrupt-sequence",
  events: [{ eventId: "$corrupt-sequence", streamSeq: 1.5 }],
  nextStreamSeq: 2,
});
assert.throws(
  () =>
    getRouteCMatrixSQLiteStorageHealth({
      jsonStoragePath: corruptSequence.jsonStoragePath,
      migrateIfNeeded: true,
    }),
  /latest stream_seq is invalid/
);

const duplicate = createPreP066Database({
  label: "duplicate-sequence",
  events: [
    { eventId: "$duplicate-a", streamSeq: 7 },
    { eventId: "$duplicate-b", streamSeq: 7 },
  ],
  nextStreamSeq: 8,
});
let duplicateFailure = null;
try {
  getRouteCMatrixSQLiteStorageHealth({
    jsonStoragePath: duplicate.jsonStoragePath,
    migrateIfNeeded: true,
  });
} catch (err) {
  duplicateFailure = err;
}
assert(duplicateFailure, "duplicate stream_seq migration must fail closed");
assert.equal(
  duplicateFailure.code,
  "SQLITE_CONSTRAINT_STREAM_SEQ_DUPLICATE"
);
const conflictReportPath = `${duplicate.sqlitePath}.stream-seq-conflicts.json`;
assert.equal(existsSync(conflictReportPath), true);
assert.equal(statSync(conflictReportPath).mode & 0o777, 0o600);
const conflictReportText = readFileSync(conflictReportPath, "utf8");
assert.equal(conflictReportText.includes("$duplicate-a"), true);
assert.equal(conflictReportText.includes("content_json"), false);
const duplicateHealth = getRouteCMatrixSQLiteStorageHealth({
  jsonStoragePath: duplicate.jsonStoragePath,
});
assert.equal(duplicateHealth.storage_ready, false);
assert.equal(
  duplicateHealth.stream_seq_conflicts.bounded_groups.length,
  1
);
assert.equal(
  duplicateHealth.stream_seq_conflicts.bounded_groups[0].event_id_hashes.length,
  2
);

console.log("P066 Matrix bounded query and sequence authority tests PASS");
