import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { createCallbackRequest } from "./callback-foundation.mjs";
import { openDurableCallbackStore } from "./callback-durable-store.mjs";
import { openRouteCMatrixSQLiteStore } from "./routec-matrix-sqlite-store.mjs";

const [action, databasePath, evidenceDirectory] = process.argv.slice(2);
if (!["prepare", "recover"].includes(action) || !databasePath || !evidenceDirectory) {
  throw new Error("usage: p203-callback-restart-fixture.mjs <prepare|recover> <database> <evidence-directory>");
}

const ids = Object.freeze({
  callback: "p203-g2-real-callback",
  requestMessage: "p203-g2-real-request-message",
  requestEvent: "$p203-g2-real-request-event",
  sourceSession: "p203-g2-real-source-session",
  sourceRoom: "!p203-g2-real-source:oysterun.local",
  targetSession: "p203-g2-real-target-session",
  targetRoom: "!p203-g2-real-target:oysterun.local",
  targetTurn: "p203-g2-real-target-turn",
  candidateEvent: "$p203-g2-real-assistant-event",
  completionEvent: "$p203-g2-real-completion-event",
  resultMessage: "p203-g2-real-result-message",
  resultEvent: "$p203-g2-real-result-event",
  sourceTurn: "p203-g2-real-source-turn",
});

function writeReceipt(name, value) {
  mkdirSync(evidenceDirectory, { recursive: true, mode: 0o700 });
  const path = resolve(evidenceDirectory, name);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

function seedRoom(db, roomId, sessionId) {
  db.prepare(
    `INSERT OR IGNORE INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
     ) VALUES (?, ?, ?, ?, 'routec.v1', 'p203_gate2_fixture', 'matrix_sender', 1, ?, ?)`
  ).run(roomId, sessionId, `${sessionId}-agent`, `@${sessionId}:oysterun.local`, new Date().toISOString(), Date.now());
}

function insertEvent(db, { eventId, roomId, sessionId, semanticType, body, turnId, completion = false, sequence }) {
  const semantic = completion
    ? {
        semantic_type: "status",
        provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
        provider_completion_turn_id: turnId,
        provider_completion_state: "turn_completed",
        provider_completion_success: true,
        provider_completion_status: "completed",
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
     ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', ?, NULL, 0, ?, ?, '', ?, '{}')`
  ).run(
    eventId,
    roomId,
    sequence,
    Date.now(),
    completion ? "status" : semanticType,
    JSON.stringify({ msgtype: "m.text", body, "org.oysterun.semantic.v1": semantic })
  );
}

function snapshot(record, store) {
  return {
    schema_version: "p203.callback.real_restart.v1",
    action,
    observed_at: new Date().toISOString(),
    callback_id: record.callback_id,
    callback_state: record.callback_state,
    target_outcome: record.target_outcome,
    original_request_matrix_event_id: record.original_request_matrix_event_id,
    target_provider_turn_id: record.target_provider_turn_id,
    target_completion_event_id: record.target_completion_event_id,
    target_result_event_id: record.target_result_event_id,
    callback_result_message_id: record.callback_result_message_id,
    callback_result_matrix_event_id: record.callback_result_matrix_event_id,
    source_provider_turn_id: record.source_provider_turn_id,
    callback_result_matrix_event_count: store.countCallbackResultEvents(ids.callback),
    source_provider_turn_count: store.countSourceProviderTurns(ids.callback),
  };
}

mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
const db = openRouteCMatrixSQLiteStore({ jsonStoragePath: databasePath });
const store = openDurableCallbackStore(db);
try {
  if (action === "prepare") {
    seedRoom(db, ids.sourceRoom, ids.sourceSession);
    seedRoom(db, ids.targetRoom, ids.targetSession);
    const requestSemantic = {
      semantic_type: "message.user",
      host_session_id: ids.targetSession,
      matrix_room_id: ids.targetRoom,
      delivery_kind: "cross_session",
      callback_requested: true,
      callback_id: ids.callback,
      source_session_id: ids.sourceSession,
      target_session_id: ids.targetSession,
    };
    db.prepare(
      `INSERT OR IGNORE INTO matrix_events(
         event_id, room_id, type, sender, stream_seq, state_key, is_state,
         origin_server_ts, semantic_type, search_text, content_json, unsigned_json
       ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', 1, NULL, 0, ?, 'message.user', '', ?, '{}')`
    ).run(
      ids.requestEvent,
      ids.targetRoom,
      Date.now(),
      JSON.stringify({ msgtype: "m.text", body: "P203 Gate 2 real restart request", "org.oysterun.semantic.v1": requestSemantic })
    );
    const auth = {
      mode: "runtime_capability",
      scope: "session:send",
      grant: { grant_kind: "live_session", token_hash: "p203-g2-real-capability" },
      actorSession: {
        id: ids.sourceSession,
        sessionName: "P203 Gate 2 Source",
        alive: true,
        runtimeCapabilityGrant: { token_hash: "p203-g2-real-capability" },
      },
    };
    const record = {
      ...createCallbackRequest(
        {
          auth,
          targetSession: { id: ids.targetSession, sessionName: "P203 Gate 2 Target", alive: true },
          messageId: ids.requestMessage,
          originalRequestMatrixEventId: ids.requestEvent,
          deliveryKind: "cross_session",
        },
        { idFactory: () => ids.callback }
      ),
      source_matrix_room_id: ids.sourceRoom,
      target_matrix_room_id: ids.targetRoom,
    };
    store.create(record);
    store.bindTargetTurn(ids.callback, ids.targetTurn);
    insertEvent(db, {
      eventId: ids.candidateEvent,
      roomId: ids.targetRoom,
      sessionId: ids.targetSession,
      semanticType: "message.assistant",
      body: "P203 Gate 2 exact real-restart result body.",
      turnId: ids.targetTurn,
      sequence: 2,
    });
    insertEvent(db, {
      eventId: ids.completionEvent,
      roomId: ids.targetRoom,
      sessionId: ids.targetSession,
      semanticType: "status",
      body: "completed",
      turnId: ids.targetTurn,
      completion: true,
      sequence: 3,
    });
    assert.equal(store.recover(ids.callback).disposition, "result_ready");
    const ready = store.get(ids.callback, { relatedSessionId: ids.sourceSession });
    assert.equal(ready.callback_state, "result_ready");
    console.log(writeReceipt("result_ready.json", snapshot(ready, store)));
  } else {
    const ready = store.get(ids.callback, { relatedSessionId: ids.sourceSession });
    assert.equal(ready.callback_state, "result_ready");
    const semantic = {
      semantic_type: "message.user",
      host_session_id: ids.sourceSession,
      matrix_room_id: ids.sourceRoom,
      delivery_kind: "callback_result",
      callback_requested: false,
      callback_id: ids.callback,
      callback_result_message_id: ids.resultMessage,
      reply_to_message_id: ids.requestMessage,
      original_request_matrix_event_id: ids.requestEvent,
      source_session_id: ids.targetSession,
      target_session_id: ids.sourceSession,
      target_provider_turn_id: ids.targetTurn,
      target_completion_event_id: ids.completionEvent,
      target_result_event_id: ids.candidateEvent,
      callback_state: "source_queued",
      target_outcome: "completed",
    };
    db.prepare(
      `INSERT OR IGNORE INTO matrix_events(
         event_id, room_id, type, sender, stream_seq, state_key, is_state,
         origin_server_ts, semantic_type, search_text, content_json, unsigned_json
       ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', 4, NULL, 0, ?, 'message.user', '', ?, '{}')`
    ).run(
      ids.resultEvent,
      ids.sourceRoom,
      Date.now(),
      JSON.stringify({ msgtype: "m.text", body: "P203 Gate 2 exact real-restart result body.", "org.oysterun.semantic.v1": semantic })
    );
    store.queueSource(ids.callback, {
      callbackResultMessageId: ids.resultMessage,
      callbackResultMatrixEventId: ids.resultEvent,
    });
    const queued = store.get(ids.callback, { relatedSessionId: ids.sourceSession });
    console.log(writeReceipt("source_queued.json", snapshot(queued, store)));
    assert.equal(store.markDelivered(ids.callback, { sourceProviderTurnId: ids.sourceTurn }).disposition, "delivered");
    assert.equal(store.markDelivered(ids.callback, { sourceProviderTurnId: ids.sourceTurn }).disposition, "duplicate_delivery_ignored");
    assert.equal(store.recover(ids.callback).disposition, "duplicate_recovery_ignored");
    const delivered = store.get(ids.callback, { relatedSessionId: ids.sourceSession });
    assert.equal(store.countCallbackResultEvents(ids.callback), 1);
    assert.equal(store.countSourceProviderTurns(ids.callback), 1);
    console.log(writeReceipt("delivered.json", snapshot(delivered, store)));
  }
} finally {
  db.close();
}
