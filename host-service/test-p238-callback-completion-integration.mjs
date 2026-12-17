// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  decorateMatrixEventsWithCompletedTurnProjection,
  MATRIX_COMPLETED_TURN_PROJECTION_KEY,
  readCompletedTurnFromSQLite,
} from "./completed-turn-service.mjs";
import {
  CALLBACK_SQLITE_SCHEMA_VERSION,
  openDurableCallbackStore,
} from "./callback-durable-store.mjs";
import { createCallbackRequest } from "./callback-foundation.mjs";
import { createCallbackHostIntegration } from "./callback-host-integration.mjs";
import { openRouteCMatrixSQLiteStore } from "./routec-matrix-sqlite-store.mjs";

const roomId = "!p238-target:oysterun.local";
const sourceRoomId = "!p238-source:oysterun.local";
const targetSession = { id: "p238-target", sessionName: "P238 Target", alive: true };
const sourceSession = {
  id: "p238-source",
  sessionName: "P238 Source",
  alive: true,
  runtimeCapabilityGrant: { token_hash: "p238-grant" },
};
const auth = {
  mode: "runtime_capability",
  scope: "session:send",
  grant: { grant_kind: "live_session", token_hash: "p238-grant" },
  actorSession: sourceSession,
};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p238-"));
  const jsonStoragePath = join(root, "matrix", "homeserver.db");
  mkdirSync(dirname(jsonStoragePath), { recursive: true });
  const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  const insertRoom = db.prepare(
    `INSERT INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
     ) VALUES (?, ?, ?, ?, 'routec.v1', 'p238_fixture', 'matrix_sender', 1, ?, 0)`
  );
  insertRoom.run(roomId, targetSession.id, "p238-target-agent", "@target:oysterun.local", new Date(0).toISOString());
  insertRoom.run(sourceRoomId, sourceSession.id, "p238-source-agent", "@source:oysterun.local", new Date(0).toISOString());
  return { root, jsonStoragePath, db };
}

function insertEvent(db, {
  eventId,
  turnId,
  seq,
  semanticType = "message.assistant",
  body = "",
  completion = false,
  status = "completed",
  sessionId = targetSession.id,
  targetRoomId = roomId,
  delta = false,
}) {
  const successful = status === "completed";
  const semantic = completion
    ? {
        semantic_type: "status",
        provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
        provider_completion_turn_id: turnId,
        provider_completion_state: successful ? "turn_completed" : "turn_failed",
        provider_completion_success: successful,
        provider_completion_status: status,
        host_session_id: sessionId,
        matrix_room_id: targetRoomId,
      }
    : {
        semantic_type: semanticType,
        provider_turn_id: turnId,
        provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
        provider_completion_state: "pending_turn_completion",
        host_session_id: sessionId,
        matrix_room_id: targetRoomId,
      };
  db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@assistant:oysterun.local', ?, NULL, 0,
               ?, ?, '', ?, '{}')`
  ).run(
    eventId,
    targetRoomId,
    seq,
    1_790_000_000_000 + seq,
    completion ? "status" : semanticType,
    JSON.stringify({
      msgtype: "m.text",
      body,
      ...(delta ? { delta: true } : {}),
      "org.oysterun.semantic.v1": semantic,
    })
  );
}

test("V01/V02 exact-turn reconstruction has no 16/256 reachability cap and preserves projections", () => {
  for (const pendingCount of [15, 16, 17, 255, 256, 257]) {
    const value = fixture();
    try {
      const turnId = `turn-${pendingCount}`;
      for (let seq = 1; seq <= pendingCount; seq += 1) {
        const last = seq === pendingCount;
        insertEvent(value.db, {
          eventId: `$candidate-${pendingCount}-${seq}`,
          turnId,
          seq,
          semanticType: last ? "message.assistant" : "tool.result",
          body: last ? `final assistant ${pendingCount}\n\nnot truncated` : `tool ${seq}`,
        });
      }
      insertEvent(value.db, {
        eventId: `$completion-${pendingCount}`,
        turnId,
        seq: pendingCount + 1,
        completion: true,
      });
      const completed = readCompletedTurnFromSQLite(value.db, {
        roomId,
        hostSessionId: targetSession.id,
        providerTurnId: turnId,
        getSession: () => targetSession,
      });
      assert.equal(completed.status, "terminal");
      assert.equal(completed.diagnostics.candidate_row_count, pendingCount);
      assert.equal(completed.projections.last_assistant_output_event_id, `$candidate-${pendingCount}-${pendingCount}`);
      assert.equal(completed.projections.last_notifiable_output_event_id, `$candidate-${pendingCount}-${pendingCount}`);
      assert.equal(completed.projections.callback_body, `final assistant ${pendingCount}\n\nnot truncated`);
    } finally {
      value.db.close();
      rmSync(value.root, { recursive: true, force: true });
    }
  }
});

test("V02 tool-tail notification and assistant callback projections stay distinct", () => {
  const value = fixture();
  try {
    const turnId = "turn-tool-tail";
    insertEvent(value.db, { eventId: "$assistant", turnId, seq: 1, body: "assistant\nbody" });
    insertEvent(value.db, { eventId: "$tool", turnId, seq: 2, semanticType: "tool.result", body: "tool tail" });
    insertEvent(value.db, { eventId: "$complete", turnId, seq: 3, completion: true });
    const completed = readCompletedTurnFromSQLite(value.db, {
      roomId,
      hostSessionId: targetSession.id,
      providerTurnId: turnId,
      getSession: () => targetSession,
    });
    assert.equal(completed.projections.last_notifiable_output_event_id, "$tool");
    assert.equal(completed.projections.last_assistant_output_event_id, "$assistant");
    assert.equal(completed.projections.callback_body, "assistant\nbody");
  } finally {
    value.db.close();
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("P218 named SQLite reconstruction binds one canonical title across a rename race", () => {
  const value = fixture();
  try {
    const turnId = "turn-p218-rename";
    insertEvent(value.db, {
      eventId: "$p218-answer",
      turnId,
      seq: 1,
      body: "unchanged notification body",
    });
    insertEvent(value.db, {
      eventId: "$p218-complete",
      turnId,
      seq: 2,
      completion: true,
    });
    let resolverCalls = 0;
    const session = { ...targetSession, sessionName: "Daily Platform Review" };
    const completed = readCompletedTurnFromSQLite(value.db, {
      roomId,
      hostSessionId: targetSession.id,
      providerTurnId: turnId,
      observation: "live",
      getSession: () => {
        resolverCalls += 1;
        const snapshot = { ...session };
        session.sessionName = "Renamed After Projection";
        return snapshot;
      },
    });
    assert.equal(resolverCalls, 1);
    assert.equal(completed.projections.notification_candidate.title, "Daily-Platform-Review");
    assert.equal(completed.projections.notification_candidate.body, "unchanged notification body");
    assert.equal(completed.projections.callback_body, "unchanged notification body");
    assert.equal(completed.diagnostics.notification_projection_reason, "accepted");
  } finally {
    value.db.close();
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("P218 missing or mismatched canonical name fails notification closed without blocking callback", () => {
  for (const entry of [
    {
      name: "missing",
      getSession: () => ({ ...targetSession, sessionName: "   " }),
      reason: "session_display_name_missing",
    },
    {
      name: "identity mismatch",
      getSession: () => ({ id: "another-session", sessionName: "Wrong" }),
      reason: "session_display_name_unresolvable",
    },
  ]) {
    const value = fixture();
    try {
      const turnId = `turn-p218-${entry.name.replace(/\s+/g, "-")}`;
      insertEvent(value.db, {
        eventId: `$p218-${entry.name}-answer`,
        turnId,
        seq: 1,
        body: "callback remains exact",
      });
      insertEvent(value.db, {
        eventId: `$p218-${entry.name}-complete`,
        turnId,
        seq: 2,
        completion: true,
      });
      const completed = readCompletedTurnFromSQLite(value.db, {
        roomId,
        hostSessionId: targetSession.id,
        providerTurnId: turnId,
        observation: "live",
        getSession: entry.getSession,
      });
      assert.equal(completed.projections.notification_candidate, null, entry.name);
      assert.equal(completed.projections.last_notifiable_output_event_id, null, entry.name);
      assert.equal(completed.projections.callback_body, "callback remains exact", entry.name);
      assert.equal(completed.terminal.outcome, "completed", entry.name);
      assert.equal(completed.diagnostics.side_effect_eligible, true, entry.name);
      assert.equal(completed.diagnostics.notification_projection_reason, entry.reason, entry.name);
      assert.equal(
        completed.diagnostics.notification_projection_source,
        "shared_completed_turn_service",
        entry.name
      );
    } finally {
      value.db.close();
      rmSync(value.root, { recursive: true, force: true });
    }
  }
});

test("V03/V04 outcomes fail closed and canonical Matrix projection is batched per page", () => {
  const value = fixture();
  try {
    insertEvent(value.db, { eventId: "$ok-answer", turnId: "turn-ok", seq: 1, body: "ok" });
    insertEvent(value.db, { eventId: "$ok-complete", turnId: "turn-ok", seq: 2, completion: true });
    insertEvent(value.db, { eventId: "$bad-answer", turnId: "turn-bad", seq: 3, body: "must not release" });
    insertEvent(value.db, { eventId: "$bad-complete", turnId: "turn-bad", seq: 4, completion: true, status: "failed" });
    const failed = readCompletedTurnFromSQLite(value.db, {
      roomId,
      hostSessionId: targetSession.id,
      providerTurnId: "turn-bad",
      getSession: () => targetSession,
    });
    assert.equal(failed.terminal.successful, false);
    assert.equal(failed.projections.notification_candidate, null);
    assert.equal(failed.projections.callback_body, null);

    const events = value.db.prepare(
      "SELECT event_id, room_id, type, content_json AS content, unsigned_json AS unsigned FROM matrix_events ORDER BY stream_seq"
    ).all();
    const decorated = decorateMatrixEventsWithCompletedTurnProjection(value.db, events, {
      roomId,
      hostSessionId: targetSession.id,
      getSession: () => targetSession,
    });
    const ok = decorated.find((event) => event.event_id === "$ok-answer");
    const projection = ok.unsigned[MATRIX_COMPLETED_TURN_PROJECTION_KEY];
    assert.equal(projection.final_assistant_event_id, "$ok-answer");
    assert.equal(projection.completion_event_id, "$ok-complete");
    const bad = decorated.find((event) => event.event_id === "$bad-answer");
    assert.equal(bad.unsigned[MATRIX_COMPLETED_TURN_PROJECTION_KEY].successful, false);
  } finally {
    value.db.close();
    rmSync(value.root, { recursive: true, force: true });
  }
});

function callbackRecord(index) {
  return {
    ...createCallbackRequest({
      auth,
      targetSession,
      messageId: `p238-message-${index}`,
      originalRequestMatrixEventId: `$p238-request-${index}`,
      deliveryKind: "cross_session",
    }, { idFactory: () => `p238-callback-${String(index).padStart(3, "0")}` }),
    source_matrix_room_id: sourceRoomId,
    target_matrix_room_id: roomId,
  };
}

function insertOriginalRequest(db, index) {
  const semantic = {
    semantic_type: "message.user",
    host_session_id: targetSession.id,
    matrix_room_id: roomId,
    delivery_kind: "cross_session",
    callback_requested: true,
    callback_id: `p238-callback-${String(index).padStart(3, "0")}`,
    source_session_id: sourceSession.id,
    target_session_id: targetSession.id,
  };
  db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', ?, NULL, 0,
               ?, 'message.user', '', ?, '{}')`
  ).run(
    `$p238-request-${index}`,
    roomId,
    10_000 + index,
    1_790_000_010_000 + index,
    JSON.stringify({
      msgtype: "m.text",
      body: `request ${index}`,
      "org.oysterun.semantic.v1": semantic,
    })
  );
}

function insertCallbackResult(db, record, { eventId, messageId, seq }) {
  const semantic = {
    semantic_type: "message.user",
    host_session_id: sourceSession.id,
    matrix_room_id: sourceRoomId,
    delivery_kind: "callback_result",
    callback_requested: false,
    callback_id: record.callback_id,
    callback_result_message_id: messageId,
    reply_to_message_id: record.reply_to_message_id,
    original_request_matrix_event_id: record.original_request_matrix_event_id,
    source_session_id: targetSession.id,
    target_session_id: sourceSession.id,
    target_provider_turn_id: record.target_provider_turn_id || "delivery_failed_before_start",
    target_completion_event_id: record.target_completion_event_id,
    target_result_event_id: record.target_result_event_id,
    target_delivery_failure_receipt_id: record.target_delivery_failure_receipt_id,
    callback_state: "source_queued",
    target_outcome: record.target_outcome,
  };
  db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', ?, NULL, 0,
               ?, 'message.user', '', ?, '{}')`
  ).run(
    eventId,
    sourceRoomId,
    seq,
    1_790_000_020_000 + seq,
    JSON.stringify({ msgtype: "m.text", body: "callback", "org.oysterun.semantic.v1": semantic })
  );
}

test("V05 fixed-cutoff keyset sweep considers all 205 rows in three pages", () => {
  const value = fixture();
  try {
    const store = openDurableCallbackStore(value.db);
    for (let index = 0; index < 205; index += 1) {
      insertOriginalRequest(value.db, index);
      store.create(callbackRecord(index));
    }
    const cutoff = new Date(Date.now() + 1_000).toISOString();
    const considered = [];
    let cursor = null;
    const pageSizes = [];
    do {
      const page = store.listPendingPage({ limit: 100, cutoff, cursor });
      pageSizes.push(page.length);
      considered.push(...page.map((row) => row.callback_id));
      const last = page.at(-1);
      cursor = page.length === 100
        ? { updated_at: last.updated_at, callback_id: last.callback_id }
        : null;
    } while (cursor);
    assert.deepEqual(pageSizes, [100, 100, 5]);
    assert.equal(new Set(considered).size, 205);
  } finally {
    value.db.close();
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("V05 bounded reconciliation isolates one poison record and reaches all 205 callbacks", async () => {
  const value = fixture();
  try {
    const baseStore = openDurableCallbackStore(value.db);
    for (let index = 0; index < 205; index += 1) {
      insertOriginalRequest(value.db, index);
      baseStore.create(callbackRecord(index));
    }
    const poisonId = "p238-callback-101";
    const store = {
      ...baseStore,
      recover(callbackId, options) {
        if (callbackId === poisonId) throw new Error("deterministic poison fixture");
        return baseStore.recover(callbackId, options);
      },
    };
    const integration = createCallbackHostIntegration({
      store,
      getSession: () => sourceSession,
      getRoomId: (sessionId) => sessionId === sourceSession.id ? sourceRoomId : roomId,
      commitMatrixMessage: async () => {
        throw new Error("waiting callbacks must not commit source results");
      },
      deliverProvider: async () => {
        throw new Error("waiting callbacks must not reach the provider");
      },
    });
    const result = await integration.reconcilePending({
      pageSize: 100,
      cutoff: new Date(Date.now() + 1_000).toISOString(),
    });
    assert.equal(result.considered_count, 205);
    assert.equal(new Set(result.considered).size, 205);
    assert.deepEqual(result.failures, [{
      callback_id: poisonId,
      error: "deterministic poison fixture",
    }]);
  } finally {
    value.db.close();
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("V11 cancellation remains available through dispatch invocation and closes only at true turn start", () => {
  const value = fixture();
  try {
    const store = openDurableCallbackStore(value.db);
    insertOriginalRequest(value.db, 1);
    const created = store.create(callbackRecord(1)).record;
    insertEvent(value.db, { eventId: "$answer", turnId: "turn-cancel", seq: 1, body: "answer" });
    insertEvent(value.db, { eventId: "$done", turnId: "turn-cancel", seq: 2, completion: true });
    store.bindTargetTurn(created.callback_id, "turn-cancel");
    store.recover(created.callback_id);
    insertCallbackResult(value.db, store.getInternal(created.callback_id), {
      eventId: "$result-event",
      messageId: "result-message",
      seq: 20_001,
    });
    store.queueSource(created.callback_id, {
      callbackResultMessageId: "result-message",
      callbackResultMatrixEventId: "$result-event",
    });
    store.reserveSourceDispatch(created.callback_id, { dispatchToken: "dispatch-token" });
    store.markSourceDispatchInvoked(created.callback_id, { dispatchToken: "dispatch-token" });
    assert.equal(store.cancel(created.callback_id).disposition, "cancelled");

    insertOriginalRequest(value.db, 2);
    const second = store.create(callbackRecord(2)).record;
    store.failBeforeTargetStart(second.callback_id, { receiptId: "prestart" });
    insertCallbackResult(value.db, store.getInternal(second.callback_id), {
      eventId: "$result-event-2",
      messageId: "result-message-2",
      seq: 20_002,
    });
    store.queueSource(second.callback_id, {
      callbackResultMessageId: "result-message-2",
      callbackResultMatrixEventId: "$result-event-2",
    });
    store.markDelivered(second.callback_id, { sourceProviderTurnId: "source-turn" });
    assert.equal(store.cancel(second.callback_id).disposition, "already_delivered");
  } finally {
    value.db.close();
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("V13 callback v2 migration is additive, atomic, and reentrant", () => {
  const value = fixture();
  try {
    insertOriginalRequest(value.db, 1);
    openDurableCallbackStore(value.db).create(callbackRecord(1));
    const columns = [
      "source_resend_count",
      "source_resend_body",
      "source_recovery_completed_at",
      "source_restore_transaction_id",
      "source_liveness_at_completion",
      "retry_reason",
      "retry_due_at",
      "retry_attempt",
      "source_turn_started_at",
      "source_acceptance_receipt_id",
      "source_dispatch_generation",
      "source_dispatch_token",
      "source_dispatch_state",
    ];
    for (const column of columns) value.db.exec(`ALTER TABLE matrix_callbacks DROP COLUMN ${column}`);
    value.db.prepare(
      "UPDATE matrix_schema_meta SET value = '2' WHERE key = 'callback_schema_version'"
    ).run();
    value.db.close();
    value.db = openRouteCMatrixSQLiteStore({ jsonStoragePath: value.jsonStoragePath });
    const migrated = openDurableCallbackStore(value.db);
    assert.equal(migrated.health().schema_version, CALLBACK_SQLITE_SCHEMA_VERSION);
    assert.equal(migrated.getInternal("p238-callback-001").source_dispatch_state, "not_scheduled");
    assert.equal(openDurableCallbackStore(value.db).health().schema_version, CALLBACK_SQLITE_SCHEMA_VERSION);
    assert.equal(migrated.getInternal("p238-callback-001").source_resend_count, 0);
  } finally {
    value.db.close();
    rmSync(value.root, { recursive: true, force: true });
  }
});
