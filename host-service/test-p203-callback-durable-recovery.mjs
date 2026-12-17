// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  CALLBACK_INTERRUPTION_BOUNDARIES,
  CALLBACK_SQLITE_INDEX_NAMES,
  CALLBACK_SQLITE_SCHEMA_VERSION,
  CallbackInterruption,
  createCallbackInterruptionInjector,
  openDurableCallbackStore,
} from "./callback-durable-store.mjs";
import { createCallbackRequest } from "./callback-foundation.mjs";
import { openRouteCMatrixSQLiteStore } from "./routec-matrix-sqlite-store.mjs";

const sourceSession = {
  id: "p203-source",
  sessionName: "P203 Source",
  alive: true,
  runtimeCapabilityGrant: { token_hash: "p203-current-grant" },
};
const targetSession = {
  id: "p203-target",
  sessionName: "P203 Target",
  alive: true,
};
const auth = {
  mode: "runtime_capability",
  grant: { grant_kind: "live_session", token_hash: "p203-current-grant" },
  actorSession: sourceSession,
  scope: "session:send",
};
const sourceRoomId = "!p203-source:oysterun.local";
const targetRoomId = "!p203-target:oysterun.local";
const targetTurnId = "p203-target-turn";
const candidateEventId = "$p203-assistant-final";
const completionEventId = "$p203-completion";

function callbackRecord() {
  return {
    ...createCallbackRequest(
      {
        auth,
        targetSession,
        messageId: "p203-original-message",
        originalRequestMatrixEventId: "$p203-original-request",
        deliveryKind: "cross_session",
      },
      { idFactory: () => "p203-callback-opaque" }
    ),
    source_matrix_room_id: sourceRoomId,
    target_matrix_room_id: targetRoomId,
  };
}

function insertOriginalRequestEvent(db) {
  const semantic = {
    semantic_type: "message.user",
    host_session_id: targetSession.id,
    matrix_room_id: targetRoomId,
    delivery_kind: "cross_session",
    callback_requested: true,
    callback_id: "p203-callback-opaque",
    source_session_id: sourceSession.id,
    target_session_id: targetSession.id,
  };
  return db.prepare(
    `INSERT OR IGNORE INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES ('$p203-original-request', ?, 'm.room.message', '@host:oysterun.local', 0, NULL, 0,
               1789000000000, 'message.user', '', ?, '{}')`
  ).run(
    targetRoomId,
    JSON.stringify({ msgtype: "m.text", body: "original", "org.oysterun.semantic.v1": semantic })
  );
}

function openFixture() {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p203-g2-"));
  const jsonStoragePath = join(root, "matrix", "homeserver.db");
  mkdirSync(dirname(jsonStoragePath), { recursive: true });
  const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  seedRoom(db, sourceRoomId, sourceSession.id, "p203-source-agent");
  seedRoom(db, targetRoomId, targetSession.id, "p203-target-agent");
  insertOriginalRequestEvent(db);
  return { root, jsonStoragePath, db };
}

function seedRoom(db, roomId, sessionId, agentId) {
  db.prepare(
    `INSERT OR IGNORE INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
     ) VALUES (?, ?, ?, ?, 'routec.v1', 'fixture', 'matrix_sender', 1, ?, 0)`
  ).run(roomId, sessionId, agentId, `@${agentId}:oysterun.local`, new Date(0).toISOString());
}

function insertEvent(db, {
  eventId,
  roomId = targetRoomId,
  sessionId = targetSession.id,
  turnId = targetTurnId,
  semanticType,
  body,
  completion = false,
  status = "completed",
  seq,
}) {
  const semantic = completion
    ? {
        semantic_type: "status",
        provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
        provider_completion_turn_id: turnId,
        provider_completion_state: status === "completed" ? "turn_completed" : "turn_failed",
        provider_completion_success: status === "completed",
        provider_completion_status: status,
        host_session_id: sessionId,
        matrix_room_id: roomId,
      }
    : {
        semantic_type: semanticType,
        provider_turn_id: turnId,
        provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
        provider_completion_state: "pending_turn_completion",
        host_session_id: sessionId,
        matrix_room_id: roomId,
      };
  return db.prepare(
    `INSERT OR IGNORE INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', ?, NULL, 0,
               ?, ?, '', ?, '{}')`
  ).run(
    eventId,
    roomId,
    seq,
    1_789_000_000_000 + seq,
    completion ? "status" : semanticType,
    JSON.stringify({ msgtype: "m.text", body, "org.oysterun.semantic.v1": semantic })
  );
}

function seedSuccessTruth(db) {
  insertEvent(db, {
    eventId: candidateEventId,
    semanticType: "message.assistant",
    body: "Exact durable callback body\n\nNo truncation.",
    seq: 1,
  });
  insertEvent(db, {
    eventId: completionEventId,
    completion: true,
    body: "completed",
    seq: 2,
  });
}

function insertCallbackResultEvent(db, {
  callbackResultMessageId = "p203-callback-result-message",
  eventId = "$p203-callback-result",
} = {}) {
  const semantic = {
    semantic_type: "message.user",
    host_session_id: sourceSession.id,
    matrix_room_id: sourceRoomId,
    delivery_kind: "callback_result",
    callback_requested: false,
    callback_id: "p203-callback-opaque",
    callback_result_message_id: callbackResultMessageId,
    reply_to_message_id: "p203-original-message",
    original_request_matrix_event_id: "$p203-original-request",
    source_session_id: targetSession.id,
    target_session_id: sourceSession.id,
    target_provider_turn_id: targetTurnId,
    target_completion_event_id: completionEventId,
    target_result_event_id: candidateEventId,
    callback_state: "source_queued",
    target_outcome: "completed",
  };
  return db.prepare(
    `INSERT OR IGNORE INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', 100, NULL, 0,
               1789000000100, 'message.user', '', ?, '{}')`
  ).run(
    eventId,
    sourceRoomId,
    JSON.stringify({ msgtype: "m.text", body: "callback result", "org.oysterun.semantic.v1": semantic })
  );
}

function reopen(fixture) {
  fixture.db.close();
  fixture.db = openRouteCMatrixSQLiteStore({ jsonStoragePath: fixture.jsonStoragePath });
  return openDurableCallbackStore(fixture.db);
}

test("versioned callback schema owns required unique and bounded indexes", () => {
  const fixture = openFixture();
  try {
    const store = openDurableCallbackStore(fixture.db);
    assert.equal(CALLBACK_SQLITE_SCHEMA_VERSION, 4);
    assert.deepEqual(CALLBACK_SQLITE_INDEX_NAMES, [
      "idx_matrix_callbacks_request_idempotency_unique",
      "idx_matrix_callbacks_source_state_updated",
      "idx_matrix_callbacks_target_state_updated",
      "idx_matrix_callbacks_target_turn",
      "idx_matrix_callbacks_pending_updated",
      "idx_matrix_callbacks_source_turn_unique",
      "idx_matrix_events_callback_result_unique",
      "idx_matrix_callbacks_source_created",
    ]);
    assert.equal(store.health().ready, true);
    assert.equal(store.health().schema_version, CALLBACK_SQLITE_SCHEMA_VERSION);
    assert.deepEqual(store.health().index_names, CALLBACK_SQLITE_INDEX_NAMES);
    const created = store.create(callbackRecord());
    assert.equal(created.disposition, "callback_created");
    const duplicate = store.create({ ...callbackRecord(), callback_id: "different-random-retry" });
    assert.equal(duplicate.disposition, "duplicate_request_ignored");
    assert.equal(duplicate.record.callback_id, "p203-callback-opaque");
    assert.throws(
      () => store.create({ ...callbackRecord(), callback_request_idempotency_key: "different", callback_id: "p203-callback-opaque" }),
      /callback_id.*unique|identity conflict/i
    );
    fixture.db.exec(
      "DROP INDEX idx_matrix_callbacks_pending_updated; DELETE FROM matrix_schema_meta WHERE key = 'callback_schema_version'"
    );
    assert.equal(openDurableCallbackStore(fixture.db).health().ready, true);
    fixture.db.prepare("UPDATE matrix_schema_meta SET value = ? WHERE key = 'callback_schema_version'").run(String(CALLBACK_SQLITE_SCHEMA_VERSION + 1));
    assert.throws(() => openDurableCallbackStore(fixture.db), /newer than supported/i);
  } finally {
    fixture.db.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("get/list/cancel are bounded, authorized, indexed, and idempotent", () => {
  const fixture = openFixture();
  try {
    const store = openDurableCallbackStore(fixture.db);
    store.create(callbackRecord());
    assert.equal(store.get("p203-callback-opaque", { relatedSessionId: sourceSession.id }).callback_id, "p203-callback-opaque");
    assert.throws(
      () => store.get("p203-callback-opaque", { relatedSessionId: "unrelated" }),
      /not authorized/i
    );
    const page = store.list({ relatedSessionId: sourceSession.id, state: "pending", limit: 1 });
    assert.equal(page.records.length, 1);
    assert.equal(page.records[0].result_body, undefined);
    assert.equal(page.next_cursor, null);
    assert.equal(page.proof.bounded_indexed_query, true);
    assert.deepEqual(page.proof.index_names, [
      "idx_matrix_callbacks_source_state_updated",
      "idx_matrix_callbacks_target_state_updated",
    ]);
    const plan = fixture.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT * FROM matrix_callbacks
         WHERE (source_session_id = @related OR target_session_id = @related)
           AND callback_state IN ('waiting_target', 'result_ready', 'source_queued')
         ORDER BY updated_at DESC, callback_id DESC LIMIT 21`
      )
      .all({ related: sourceSession.id })
      .map((row) => row.detail)
      .join("\n");
    assert.match(plan, /idx_matrix_callbacks_source_state_updated/);
    assert.match(plan, /idx_matrix_callbacks_target_state_updated/);
    assert.equal(store.cancel("p203-callback-opaque").disposition, "cancelled");
    assert.equal(store.cancel("p203-callback-opaque").disposition, "already_cancelled");
  } finally {
    fixture.db.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("ordering, duplicate observation, and recovery replay converge once from exact Matrix truth", () => {
  const fixture = openFixture();
  try {
    const store = openDurableCallbackStore(fixture.db);
    store.create(callbackRecord());
    store.bindTargetTurn("p203-callback-opaque", targetTurnId);
    insertEvent(fixture.db, {
      eventId: completionEventId,
      completion: true,
      body: "completed",
      seq: 2,
    });
    assert.equal(store.recover("p203-callback-opaque").disposition, "completion_waiting_candidate");
    insertEvent(fixture.db, {
      eventId: "$adjacent-assistant",
      turnId: "adjacent-turn",
      semanticType: "message.assistant",
      body: "must never be selected",
      seq: 3,
    });
    insertEvent(fixture.db, {
      eventId: candidateEventId,
      semanticType: "message.assistant",
      body: "Exact durable callback body\n\nNo truncation.",
      seq: 1,
    });
    const recovered = store.recover("p203-callback-opaque");
    assert.equal(recovered.disposition, "result_ready");
    assert.equal(recovered.record.target_result_event_id, candidateEventId);
    assert.equal(recovered.record.target_completion_event_id, completionEventId);
    assert.equal(recovered.record.result_body, "Exact durable callback body\n\nNo truncation.");
    assert.equal(store.recover("p203-callback-opaque").disposition, "duplicate_recovery_ignored");
  } finally {
    fixture.db.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("six interruption boundaries recover exact identity and at-most-once delivery", () => {
  const boundaries = CALLBACK_INTERRUPTION_BOUNDARIES;
  const matrix = [];
  for (const boundary of boundaries) {
    const fixture = openFixture();
    try {
      const injector = createCallbackInterruptionInjector(boundary);
      let store = openDurableCallbackStore(fixture.db, { interruptionInjector: injector });
      assert.throws(() => {
        store.create(callbackRecord());
        if (boundary !== "request_commit") {
          store.bindTargetTurn("p203-callback-opaque", targetTurnId);
        }
        if (["assistant_candidate_commit", "target_terminal_marker", "result_ready_transition", "source_queue_commit"].includes(boundary)) {
          insertEvent(fixture.db, {
            eventId: candidateEventId,
            semanticType: "message.assistant",
            body: "Exact durable callback body\n\nNo truncation.",
            seq: 1,
          });
          injector.checkpoint("assistant_candidate_commit");
        }
        if (["target_terminal_marker", "result_ready_transition", "source_queue_commit"].includes(boundary)) {
          insertEvent(fixture.db, { eventId: completionEventId, completion: true, body: "completed", seq: 2 });
          injector.checkpoint("target_terminal_marker");
        }
        if (["result_ready_transition", "source_queue_commit"].includes(boundary)) {
          store.recover("p203-callback-opaque");
        }
        if (boundary === "source_queue_commit") {
          insertCallbackResultEvent(fixture.db);
          store.queueSource("p203-callback-opaque", {
            callbackResultMessageId: "p203-callback-result-message",
            callbackResultMatrixEventId: "$p203-callback-result",
          });
        }
      }, (error) => error instanceof CallbackInterruption && error.boundary === boundary);

      store = reopen(fixture);
      let record = store.get("p203-callback-opaque", { relatedSessionId: sourceSession.id });
      assert.equal(record.callback_id, "p203-callback-opaque");
      assert.equal(record.original_request_matrix_event_id, "$p203-original-request");
      if (!record.target_provider_turn_id) store.bindTargetTurn(record.callback_id, targetTurnId);
      seedSuccessTruth(fixture.db);
      store.recover(record.callback_id);
      record = store.get(record.callback_id, { relatedSessionId: sourceSession.id });
      if (record.callback_state === "result_ready") {
        insertCallbackResultEvent(fixture.db);
        store.queueSource(record.callback_id, {
          callbackResultMessageId: "p203-callback-result-message",
          callbackResultMatrixEventId: "$p203-callback-result",
        });
      }
      assert.equal(
        store.markDelivered(record.callback_id, { sourceProviderTurnId: "p203-source-turn" }).disposition,
        boundary === "source_queue_commit" ? "delivered" : "delivered"
      );
      assert.equal(
        store.markDelivered(record.callback_id, { sourceProviderTurnId: "p203-source-turn" }).disposition,
        "duplicate_delivery_ignored"
      );
      const final = store.get(record.callback_id, { relatedSessionId: sourceSession.id });
      assert.equal(final.callback_state, "delivered");
      assert.equal(final.target_provider_turn_id, targetTurnId);
      assert.equal(final.target_completion_event_id, completionEventId);
      assert.equal(final.target_result_event_id, candidateEventId);
      assert.equal(final.callback_result_matrix_event_id, "$p203-callback-result");
      assert.equal(final.source_provider_turn_id, "p203-source-turn");
      assert.equal(store.countCallbackResultEvents(record.callback_id), 1);
      assert.equal(insertCallbackResultEvent(fixture.db, { eventId: `$duplicate-${boundary}` }).changes, 0);
      assert.equal(store.countCallbackResultEvents(record.callback_id), 1);
      assert.equal(store.countSourceProviderTurns(record.callback_id), 1);
      matrix.push({ boundary, state: final.callback_state, callback_id: final.callback_id });
    } finally {
      fixture.db.close();
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }
  assert.deepEqual(matrix.map((row) => row.boundary), boundaries);
});

test("corruption, missing identity, illegal transition, and room/session mismatch fail closed", () => {
  const fixture = openFixture();
  try {
    const store = openDurableCallbackStore(fixture.db);
    assert.throws(() => store.create({ ...callbackRecord(), target_matrix_room_id: null }), /target_matrix_room_id/);
    assert.throws(() => store.create({ ...callbackRecord(), source_matrix_room_id: targetRoomId }), /room.*session mismatch/i);
    store.create(callbackRecord());
    assert.throws(
      () => store.queueSource("p203-callback-opaque", { callbackResultMessageId: "too-early", callbackResultMatrixEventId: "$too-early" }),
      /illegal.*transition|not ready/i
    );
    fixture.db.prepare("UPDATE matrix_callbacks SET callback_state = 'corrupt' WHERE callback_id = ?").run("p203-callback-opaque");
    assert.throws(() => store.get("p203-callback-opaque", { relatedSessionId: sourceSession.id }), /corrupt|callback_state/i);
  } finally {
    fixture.db.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("cancel/delivery winner and stopped-source recovery remain terminal and idempotent", () => {
  for (const winner of ["cancel", "delivery", "source_stopped"]) {
    const fixture = openFixture();
    try {
      const store = openDurableCallbackStore(fixture.db);
      store.create(callbackRecord());
      store.bindTargetTurn("p203-callback-opaque", targetTurnId);
      seedSuccessTruth(fixture.db);
      assert.equal(store.recover("p203-callback-opaque").disposition, "result_ready");
      if (winner === "cancel") {
        assert.equal(store.cancel("p203-callback-opaque").disposition, "cancelled");
        assert.equal(store.markDelivered("p203-callback-opaque", { sourceProviderTurnId: "forbidden" }).disposition, "cancelled_no_delivery");
      } else if (winner === "delivery") {
        insertCallbackResultEvent(fixture.db);
        store.queueSource("p203-callback-opaque", {
          callbackResultMessageId: "p203-callback-result-message",
          callbackResultMatrixEventId: "$p203-callback-result",
        });
        store.markDelivered("p203-callback-opaque", { sourceProviderTurnId: "p203-source-turn" });
        assert.equal(store.cancel("p203-callback-opaque").disposition, "already_delivered");
      } else {
        assert.equal(store.dropSourceStopped("p203-callback-opaque").disposition, "dropped_source_stopped");
        assert.equal(store.dropSourceStopped("p203-callback-opaque").disposition, "duplicate_source_drop_ignored");
        assert.equal(store.recover("p203-callback-opaque").disposition, "duplicate_recovery_ignored");
      }
      const recovered = reopen(fixture).get("p203-callback-opaque", { relatedSessionId: sourceSession.id });
      assert.equal(recovered.delivery_winner, winner === "delivery" ? "source_delivery" : winner);
      assert.ok(["cancelled", "delivered", "dropped_source_stopped"].includes(recovered.callback_state));
    } finally {
      fixture.db.close();
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});
