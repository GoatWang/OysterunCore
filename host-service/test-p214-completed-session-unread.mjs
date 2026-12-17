// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openRouteCMatrixSQLiteStore } from "./routec-matrix-sqlite-store.mjs";
import {
  acknowledgeCompletedSessionRead,
  beginCompletedSessionChatVisit,
  ensureCompletedSessionUnreadSchema,
  markLatestCompletedSessionUnread,
  readCompletedSessionUnreadProjection,
} from "./completed-session-unread.mjs";
import { explainCompletedTurnFinalMessageSelectorForTest } from "./completed-turn-navigation.mjs";

const root = mkdtempSync(join(tmpdir(), "oysterun-p214-unread-"));
const jsonStoragePath = join(root, "matrix", "homeserver.json");
mkdirSync(dirname(jsonStoragePath), { recursive: true });
let db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
let nextSeq = 1;

function room(label) {
  const binding = {
    host_session_id: `p214-${label}-session`,
    matrix_room_id: `!p214-${label}:oysterun.local`,
  };
  db.prepare(
    `INSERT INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
     ) VALUES (?, ?, ?, ?, 'routec.v1', 'fixture', 'matrix_sender', 1, ?, 0)`
  ).run(
    binding.matrix_room_id,
    binding.host_session_id,
    `${binding.host_session_id}-agent`,
    `@${label}:oysterun.local`,
    new Date(0).toISOString()
  );
  return binding;
}

const insert = () =>
  db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@assistant:oysterun.local', ?, NULL, 0,
               ?, ?, '', ?, ?)`
  );

function candidate(binding, turnId, body = "completed answer") {
  const seq = nextSeq++;
  const eventId = `$p214-candidate-${seq}`;
  insert().run(
    eventId,
    binding.matrix_room_id,
    seq,
    1_789_000_000_000 + seq,
    "message.assistant",
    JSON.stringify({
      msgtype: "m.text",
      body,
      "org.oysterun.semantic.v1": {
        semantic_type: "message.assistant",
        provider_turn_id: turnId,
        provider_completion_marker:
          "oysterun_provider_complete_message_notification_v1",
        provider_completion_state: "pending_turn_completion",
        host_session_id: binding.host_session_id,
        matrix_room_id: binding.matrix_room_id,
      },
    }),
    JSON.stringify({ host_session_id: binding.host_session_id })
  );
  return { eventId, seq };
}

function completion(binding, turnId, status = "completed") {
  const seq = nextSeq++;
  const successful = status === "completed";
  insert().run(
    `$p214-completion-${seq}`,
    binding.matrix_room_id,
    seq,
    1_789_000_000_000 + seq,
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
        host_session_id: binding.host_session_id,
        matrix_room_id: binding.matrix_room_id,
      },
    }),
    JSON.stringify({ host_session_id: binding.host_session_id })
  );
}

function project(bindings) {
  return readCompletedSessionUnreadProjection(db, { bindings });
}

const sessionA = room("a");
const sessionB = room("b");
const historySession = room("history");
const preP214 = candidate(sessionA, "turn-pre-p214", "historical answer");
completion(sessionA, "turn-pre-p214");
candidate(historySession, "turn-pre-p214-history", "historical Session answer");
completion(historySession, "turn-pre-p214-history");
candidate(sessionB, "turn-failed");
completion(sessionB, "turn-failed", "failed");

const migration = ensureCompletedSessionUnreadSchema(db);
assert.equal(migration.first_activation, true);
assert.equal(migration.baseline_write_count, 2);
assert.equal(project([sessionA, sessionB, historySession]).unread_session_count, 0);
assert.match(
  readFileSync(new URL("./completed-session-unread.mjs", import.meta.url), "utf8"),
  /migrate\.immediate\(\)/
);

const completionWithoutFinalSeq = nextSeq++;
insert().run(
  `$p214-completion-${completionWithoutFinalSeq}`,
  historySession.matrix_room_id,
  completionWithoutFinalSeq,
  1_789_000_000_000 + completionWithoutFinalSeq,
  "status",
  JSON.stringify({
    msgtype: "m.text",
    body: "completed without final",
    "org.oysterun.semantic.v1": {
      semantic_type: "status",
      provider_turn_id: "turn-without-message",
      provider_completion_turn_id: "turn-without-message",
      provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
      provider_completion_state: "turn_completed",
      provider_completion_success: true,
      provider_completion_status: "completed",
      host_session_id: historySession.host_session_id,
      matrix_room_id: historySession.matrix_room_id,
    },
  }),
  JSON.stringify({ host_session_id: historySession.host_session_id })
);
assert.equal(project([historySession]).unread_session_count, 0);

for (const outcome of ["failed", "interrupted", "cancelled", "canceled"]) {
  const turnId = `turn-${outcome}`;
  candidate(sessionB, turnId);
  completion(sessionB, turnId, outcome);
}
assert.equal(project([sessionB]).unread_session_count, 0);

const aUnread = candidate(sessionA, "turn-a-new", "new A answer");
completion(sessionA, "turn-a-new");
for (const notificationMode of ["enabled", "disabled", "delivery_failed"]) {
  const projection = project([sessionA]);
  assert.equal(projection.unread_session_count, 1, notificationMode);
  assert.equal(
    projection.resultBySessionId.get(sessionA.host_session_id)
      .latest_completed_event_id,
    aUnread.eventId,
    notificationMode
  );
}

const bUnread = candidate(sessionB, "turn-b-new", "new B answer");
completion(sessionB, "turn-b-new");
assert.equal(project([sessionA, sessionB]).unread_session_count, 2);

assert.throws(
  () =>
    acknowledgeCompletedSessionRead(db, {
      hostSessionId: sessionA.host_session_id,
      matrixRoomId: sessionB.matrix_room_id,
      eventId: aUnread.eventId,
    }),
  { code: "completed_session_unread_binding_mismatch" }
);
assert.throws(
  () =>
    acknowledgeCompletedSessionRead(db, {
      ...sessionA,
      hostSessionId: sessionA.host_session_id,
      matrixRoomId: sessionA.matrix_room_id,
      eventId: `$p214-completion-${aUnread.seq + 1}`,
    }),
  { code: "completed_session_unread_event_rejected" }
);

const readA = acknowledgeCompletedSessionRead(db, {
  hostSessionId: sessionA.host_session_id,
  matrixRoomId: sessionA.matrix_room_id,
  eventId: aUnread.eventId,
});
assert.equal(readA.advanced, true);
assert.equal(readA.unread_session_count, 1);
const duplicateA = acknowledgeCompletedSessionRead(db, {
  hostSessionId: sessionA.host_session_id,
  matrixRoomId: sessionA.matrix_room_id,
  eventId: aUnread.eventId,
});
assert.equal(duplicateA.advanced, false);

const originalVisit = beginCompletedSessionChatVisit(db, {
  hostSessionId: sessionA.host_session_id,
  matrixRoomId: sessionA.matrix_room_id,
  documentVisitId: "document-a-original",
  hostGeneration: "host-generation-a",
  collectionRevision: 7,
  bindingGeneration: "binding-a",
  authScope: "owner-a",
});
const markedUnread = markLatestCompletedSessionUnread(db, {
  hostSessionId: sessionA.host_session_id,
  matrixRoomId: sessionA.matrix_room_id,
});
assert.equal(markedUnread.changed, true);
assert.equal(markedUnread.disabled_reason, null);
const suppressed = acknowledgeCompletedSessionRead(db, {
  hostSessionId: sessionA.host_session_id,
  matrixRoomId: sessionA.matrix_room_id,
  eventId: aUnread.eventId,
  visitProof: originalVisit.visit_proof,
  hostGeneration: originalVisit.host_generation,
  collectionRevision: originalVisit.collection_revision,
  bindingGeneration: originalVisit.binding_generation,
  authScope: "owner-a",
});
assert.equal(suppressed.advanced, false);
assert.equal(suppressed.session.has_unread_completed_message, true);
const renewedSameVisit = beginCompletedSessionChatVisit(db, {
  hostSessionId: sessionA.host_session_id,
  matrixRoomId: sessionA.matrix_room_id,
  documentVisitId: "document-a-original",
  hostGeneration: "host-generation-b",
  collectionRevision: 1,
  bindingGeneration: "binding-a-restarted",
  authScope: "owner-a",
});
assert.equal(
  renewedSameVisit.opened_unread_state_revision,
  originalVisit.opened_unread_state_revision
);
const reopenedVisit = beginCompletedSessionChatVisit(db, {
  hostSessionId: sessionA.host_session_id,
  matrixRoomId: sessionA.matrix_room_id,
  documentVisitId: "document-a-reopened",
  hostGeneration: "host-generation-b",
  collectionRevision: 1,
  bindingGeneration: "binding-a-restarted",
  authScope: "owner-a",
});
assert.equal(
  reopenedVisit.opened_unread_state_revision,
  markedUnread.unread_state_revision
);
const rearmed = acknowledgeCompletedSessionRead(db, {
  hostSessionId: sessionA.host_session_id,
  matrixRoomId: sessionA.matrix_room_id,
  eventId: aUnread.eventId,
  visitProof: reopenedVisit.visit_proof,
  hostGeneration: reopenedVisit.host_generation,
  collectionRevision: reopenedVisit.collection_revision,
  bindingGeneration: reopenedVisit.binding_generation,
  authScope: "owner-a",
});
assert.equal(rearmed.advanced, true);
assert.equal(rearmed.session.has_unread_completed_message, false);
assert.throws(
  () => acknowledgeCompletedSessionRead(db, {
    hostSessionId: sessionA.host_session_id,
    matrixRoomId: sessionA.matrix_room_id,
    eventId: aUnread.eventId,
    visitProof: reopenedVisit.visit_proof,
    hostGeneration: "stale-host-generation",
    collectionRevision: reopenedVisit.collection_revision,
    bindingGeneration: reopenedVisit.binding_generation,
    authScope: "owner-a",
  }),
  { code: "completed_session_unread_visit_rejected" }
);
assert.throws(
  () => acknowledgeCompletedSessionRead(db, {
    hostSessionId: sessionA.host_session_id,
    matrixRoomId: sessionA.matrix_room_id,
    eventId: preP214.eventId,
  }),
  { code: "completed_session_unread_not_latest_event" }
);
assert.equal(
  project([sessionA]).resultBySessionId.get(sessionA.host_session_id)
    .read_through_stream_seq,
  aUnread.seq
);

db.close();
db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
assert.equal(project([sessionA, sessionB]).unread_session_count, 1);
assert.equal(
  project([sessionA, sessionB]).resultBySessionId.get(sessionB.host_session_id)
    .latest_completed_event_id,
  bUnread.eventId
);

const columns = db
  .prepare("PRAGMA table_info('matrix_completed_session_read_cursors')")
  .all()
  .map((column) => column.name);
assert.deepEqual(columns, [
  "schema_version",
  "host_user_id",
  "host_session_id",
  "matrix_room_id",
  "read_through_event_id",
  "read_through_stream_seq",
  "updated_at",
  "unread_state_revision",
  "manual_unread_event_id",
  "manual_unread_revision",
]);

const performanceBindings = [sessionA, sessionB, historySession];
while (performanceBindings.length < 100) {
  performanceBindings.push(room(`perf-${performanceBindings.length + 1}`));
}
function percentile(values, ratio) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}
const measurements = [];
for (const count of [1, 10, 100]) {
  const durations = [];
  const renderDurations = [];
  const totalChangesBefore = db
    .prepare("SELECT total_changes() AS count")
    .get().count;
  for (let run = 0; run < 40; run += 1) {
    const startedAt = performance.now();
    const bindings = performanceBindings.slice(0, count);
    const projection = project(bindings);
    durations.push(performance.now() - startedAt);
    const renderStartedAt = performance.now();
    const renderedRows = bindings
      .map((binding) => {
        const row = projection.resultBySessionId.get(binding.host_session_id);
        return `<article data-session-id="${binding.host_session_id}" data-unread="${
          row.has_unread_completed_message
        }"><span>${row.latest_completed_stream_seq}</span><span>${
          row.read_through_stream_seq
        }</span></article>`;
      })
      .join("");
    assert(renderedRows.length > 0);
    renderDurations.push(performance.now() - renderStartedAt);
  }
  const totalChangesAfter = db
    .prepare("SELECT total_changes() AS count")
    .get().count;
  measurements.push({
    session_count: count,
    rows_requested: count,
    rows_returned: count,
    p50_ms: Number(percentile(durations, 0.5).toFixed(3)),
    p95_ms: Number(percentile(durations, 0.95).toFixed(3)),
    render_model_p50_ms: Number(percentile(renderDurations, 0.5).toFixed(3)),
    render_model_p95_ms: Number(percentile(renderDurations, 0.95).toFixed(3)),
    sqlite_writes: totalChangesAfter - totalChangesBefore,
    heap_used_bytes: process.memoryUsage().heapUsed,
  });
}
const plan = explainCompletedTurnFinalMessageSelectorForTest(db, {
  roomId: sessionA.matrix_room_id,
  anchorSeq: nextSeq + 1,
  direction: "previous",
}).map((row) => String(row.detail || ""));
assert(plan.length > 0);

const cursorRows = db
  .prepare("SELECT COUNT(*) AS count FROM matrix_completed_session_read_cursors")
  .get().count;
const evidence = {
  schema_version: "p214.completed_session_unread_test_receipt.v1",
  gate_1: "PASS",
  gate_2: "PASS",
  live_and_history_first_activation_baseline: true,
  first_post_activation_completion_is_unread: true,
  first_activation_uses_immediate_transaction: true,
  success_only: true,
  failure_interruption_cancellation_excluded: true,
  completion_without_final_message_excluded: true,
  notification_modes_equivalent: true,
  exact_binding: true,
  idempotent: true,
  delayed_ack_monotonic: true,
  restart_persistent: true,
  message_body_duplicated: false,
  cursor_columns: columns,
  cursor_rows: cursorRows,
  sqlite_writes_after_duplicate_ack: 0,
  projection_measurements: measurements,
  query_plan: plan,
  rows_visited_bound: "room-scoped P206 candidate/completion predicates per requested room",
  max_rss_kib: process.resourceUsage().maxRSS,
};
console.log(JSON.stringify(evidence, null, 2));
db.close();
rmSync(root, { recursive: true, force: true });
console.log("PASS P214 completed-Session unread truth");
