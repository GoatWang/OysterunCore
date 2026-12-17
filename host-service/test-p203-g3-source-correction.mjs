// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  CALLBACK_SQLITE_INDEX_NAMES,
  CALLBACK_SQLITE_SCHEMA_VERSION,
  openDurableCallbackStore,
} from "./callback-durable-store.mjs";
import { createCallbackRequest } from "./callback-foundation.mjs";
import { openRouteCMatrixSQLiteStore } from "./routec-matrix-sqlite-store.mjs";

const sourceA = { id: "source-a", sessionName: "Source A", alive: true };
const sourceB = { id: "source-b", sessionName: "Source B", alive: true };
const target = { id: "target", sessionName: "Target", alive: true };
const rooms = {
  "source-a": "!source-a:oysterun.local",
  "source-b": "!source-b:oysterun.local",
  target: "!target:oysterun.local",
};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p203-g3-correction-"));
  const jsonStoragePath = join(root, "matrix", "homeserver.db");
  mkdirSync(dirname(jsonStoragePath), { recursive: true });
  const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  for (const session of [sourceA, sourceB, target]) {
    db.prepare(`INSERT INTO matrix_rooms(
      room_id, host_session_id, host_agent_id, matrix_user_id,
      actor_registry_version, actor_registry_source_of_truth,
      committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
    ) VALUES (?, ?, ?, ?, 'routec.v1', 'fixture', 'matrix_sender', 1, ?, 0)`).run(
      rooms[session.id], session.id, `${session.id}-agent`,
      `@${session.id}:oysterun.local`, new Date(0).toISOString()
    );
  }
  return { root, jsonStoragePath, db };
}

function authFor(source) {
  source.runtimeCapabilityGrant = { token_hash: `grant-${source.id}` };
  return {
    mode: "runtime_capability",
    grant: { grant_kind: "live_session", token_hash: `grant-${source.id}` },
    actorSession: source,
    scope: "session:send",
  };
}

function recordFor(source, suffix) {
  const callbackId = `callback-${suffix}`;
  const messageId = `message-${suffix}`;
  const requestEventId = `$request-${suffix}`;
  const semantic = {
    semantic_type: "message.user",
    host_session_id: target.id,
    matrix_room_id: rooms.target,
    delivery_kind: "cross_session",
    callback_requested: true,
    callback_id: callbackId,
    source_session_id: source.id,
    target_session_id: target.id,
  };
  dbInsertEvent(currentDb, {
    eventId: requestEventId,
    roomId: rooms.target,
    sessionId: target.id,
    semanticType: "message.user",
    semantic,
    body: `request ${suffix}`,
    seq: nextSeq++,
  });
  return {
    ...createCallbackRequest({
      auth: authFor(source),
      targetSession: target,
      messageId,
      originalRequestMatrixEventId: requestEventId,
      deliveryKind: "cross_session",
    }, { idFactory: () => callbackId }),
    source_matrix_room_id: rooms[source.id],
    target_matrix_room_id: rooms.target,
  };
}

let currentDb;
let nextSeq;

function dbInsertEvent(db, {
  eventId, roomId, sessionId, semanticType, semantic, body = "event", seq,
}) {
  db.prepare(`INSERT INTO matrix_events(
    event_id, room_id, type, sender, stream_seq, state_key, is_state,
    origin_server_ts, semantic_type, search_text, content_json, unsigned_json
  ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', ?, NULL, 0,
            ?, ?, '', ?, '{}')`).run(
    eventId, roomId, seq, 1_789_000_000_000 + seq, semanticType,
    JSON.stringify({ msgtype: "m.text", body, "org.oysterun.semantic.v1": semantic })
  );
}

function queuePrestartFailure(store, record, suffix) {
  store.create(record);
  store.failBeforeTargetStart(record.callback_id, {
    receiptId: `failure-${suffix}`,
    summary: "Safe delivery failure.",
  });
  const resultMessageId = `result-message-${suffix}`;
  const resultEventId = `$result-${suffix}`;
  dbInsertEvent(currentDb, {
    eventId: resultEventId,
    roomId: record.source_matrix_room_id,
    sessionId: record.source_session_id,
    semanticType: "message.user",
    body: "Delivery failed before provider start.",
    seq: nextSeq++,
    semantic: {
      semantic_type: "message.user",
      host_session_id: record.source_session_id,
      matrix_room_id: record.source_matrix_room_id,
      delivery_kind: "callback_result",
      callback_requested: false,
      callback_id: record.callback_id,
      callback_result_message_id: resultMessageId,
      reply_to_message_id: record.reply_to_message_id,
      original_request_matrix_event_id: record.original_request_matrix_event_id,
      source_session_id: record.target_session_id,
      target_session_id: record.source_session_id,
      target_provider_turn_id: "delivery_failed_before_start",
      target_completion_event_id: null,
      target_result_event_id: null,
      callback_state: "source_queued",
      target_outcome: "delivery_failed_before_start",
    },
  });
  store.queueSource(record.callback_id, {
    callbackResultMessageId: resultMessageId,
    callbackResultMatrixEventId: resultEventId,
  });
}

test("source provider turn identity is unique within its source Session namespace", () => {
  const state = fixture();
  currentDb = state.db;
  nextSeq = 1;
  try {
    const store = openDurableCallbackStore(state.db);
    assert.equal(CALLBACK_SQLITE_SCHEMA_VERSION, 4);
    assert.ok(CALLBACK_SQLITE_INDEX_NAMES.includes("idx_matrix_callbacks_source_turn_unique"));

    const first = recordFor(sourceA, "a");
    queuePrestartFailure(store, first, "a");
    assert.equal(store.markDelivered(first.callback_id, {
      sourceProviderTurnId: "provider-local-turn-2",
    }).disposition, "delivered");
    assert.equal(store.markDelivered(first.callback_id, {
      sourceProviderTurnId: "provider-local-turn-2",
    }).disposition, "duplicate_delivery_ignored");

    const second = recordFor(sourceB, "b");
    queuePrestartFailure(store, second, "b");
    assert.equal(store.markDelivered(second.callback_id, {
      sourceProviderTurnId: "provider-local-turn-2",
    }).disposition, "delivered");

    const sameSource = recordFor(sourceA, "a-duplicate-turn");
    queuePrestartFailure(store, sameSource, "a-duplicate-turn");
    assert.throws(
      () => store.markDelivered(sameSource.callback_id, {
        sourceProviderTurnId: "provider-local-turn-2",
      }),
      /source.*session.*turn|unique|identity conflict/i
    );
  } finally {
    state.db.close();
    rmSync(state.root, { recursive: true, force: true });
  }
});

test("v1 callback rows migrate without identity loss and allow restart collision in another source Session", () => {
  const state = fixture();
  currentDb = state.db;
  nextSeq = 20;
  try {
    const legacyStore = openDurableCallbackStore(state.db);
    const existing = recordFor(sourceA, "legacy");
    queuePrestartFailure(legacyStore, existing, "legacy");
    legacyStore.markDelivered(existing.callback_id, {
      sourceProviderTurnId: "debug-fixture-turn-5",
    });
    const before = legacyStore.getInternal(existing.callback_id);
    state.db.exec(`
      ALTER TABLE matrix_callbacks RENAME TO matrix_callbacks_v2_seed;
      CREATE TABLE matrix_callbacks (
        callback_id TEXT PRIMARY KEY,
        callback_request_idempotency_key TEXT NOT NULL,
        callback_result_message_id TEXT UNIQUE,
        callback_result_matrix_event_id TEXT UNIQUE,
        reply_to_message_id TEXT NOT NULL,
        original_request_matrix_event_id TEXT NOT NULL,
        source_session_id TEXT NOT NULL,
        source_session_name TEXT NOT NULL,
        source_matrix_room_id TEXT NOT NULL,
        target_session_id TEXT NOT NULL,
        target_session_name TEXT NOT NULL,
        target_matrix_room_id TEXT NOT NULL,
        target_provider_turn_id TEXT,
        target_completion_event_id TEXT,
        target_result_event_id TEXT,
        target_delivery_failure_receipt_id TEXT,
        source_provider_turn_id TEXT UNIQUE,
        callback_state TEXT NOT NULL,
        target_outcome TEXT,
        delivery_kind TEXT NOT NULL,
        callback_requested INTEGER NOT NULL,
        result_body TEXT,
        failure_summary TEXT,
        failure_classification TEXT,
        delivery_winner TEXT,
        terminal_disposition TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      );
      INSERT INTO matrix_callbacks SELECT
        callback_id, callback_request_idempotency_key, callback_result_message_id,
        callback_result_matrix_event_id, reply_to_message_id, original_request_matrix_event_id,
        source_session_id, source_session_name, source_matrix_room_id,
        target_session_id, target_session_name, target_matrix_room_id,
        target_provider_turn_id, target_completion_event_id, target_result_event_id,
        target_delivery_failure_receipt_id, source_provider_turn_id, callback_state,
        target_outcome, delivery_kind, callback_requested, result_body, failure_summary,
        failure_classification, delivery_winner, terminal_disposition,
        created_at, updated_at, version
      FROM matrix_callbacks_v2_seed;
      DROP TABLE matrix_callbacks_v2_seed;
      UPDATE matrix_schema_meta SET value = '1' WHERE key = 'callback_schema_version';
    `);
    state.db.close();

    state.db = openRouteCMatrixSQLiteStore({ jsonStoragePath: state.jsonStoragePath });
    currentDb = state.db;
    const recovered = openDurableCallbackStore(state.db);
    const after = recovered.getInternal(existing.callback_id);
    for (const field of [
      "callback_id", "original_request_matrix_event_id",
      "callback_result_matrix_event_id", "source_session_id",
      "target_session_id", "source_provider_turn_id", "callback_state",
    ]) assert.equal(after[field], before[field]);
    assert.equal(
      state.db.prepare("SELECT value FROM matrix_schema_meta WHERE key = 'callback_schema_version'").get().value,
      String(CALLBACK_SQLITE_SCHEMA_VERSION)
    );

    const collision = recordFor(sourceB, "restart-collision");
    queuePrestartFailure(recovered, collision, "restart-collision");
    assert.equal(recovered.markDelivered(collision.callback_id, {
      sourceProviderTurnId: "debug-fixture-turn-5",
    }).disposition, "delivered");
  } finally {
    state.db.close();
    rmSync(state.root, { recursive: true, force: true });
  }
});

test("failed session_lifecycle truth requires exact room, Session, and provider turn", () => {
  const state = fixture();
  currentDb = state.db;
  nextSeq = 40;
  try {
    const store = openDurableCallbackStore(state.db);
    const record = recordFor(sourceA, "failed-lifecycle");
    store.create(record);
    store.bindTargetTurn(record.callback_id, "target-turn-failed");

    const variants = [
      ["$wrong-room", rooms["source-a"], target.id, "target-turn-failed", "turn_failed"],
      ["$wrong-session", rooms.target, sourceB.id, "target-turn-failed", "turn_failed"],
      ["$wrong-turn", rooms.target, target.id, "other-turn", "turn_failed"],
      ["$wrong-state", rooms.target, target.id, "target-turn-failed", "turn_completed"],
    ];
    for (const [eventId, roomId, sessionId, turnId, completionState] of variants) {
      dbInsertEvent(state.db, {
        eventId, roomId, sessionId, semanticType: "session_lifecycle", seq: nextSeq++,
        semantic: {
          semantic_type: "session_lifecycle",
          host_session_id: sessionId,
          matrix_room_id: roomId,
          provider_completion_state: completionState,
          provider_turn_id: turnId,
          target_turn_id: turnId,
        },
      });
    }
    assert.equal(store.recover(record.callback_id).disposition, "waiting_target_truth");

    dbInsertEvent(state.db, {
      eventId: "$exact-failed-lifecycle",
      roomId: rooms.target,
      sessionId: target.id,
      semanticType: "session_lifecycle",
      seq: nextSeq++,
      semantic: {
        semantic_type: "session_lifecycle",
        host_session_id: target.id,
        matrix_room_id: rooms.target,
        provider_completion_state: "turn_failed",
        provider_turn_id: "target-turn-failed",
        target_turn_id: "target-turn-failed",
      },
    });
    const recovered = store.recover(record.callback_id);
    assert.equal(recovered.disposition, "result_ready");
    assert.equal(recovered.record.callback_state, "result_ready");
    assert.equal(recovered.record.target_outcome, "failed");
    assert.equal(recovered.record.target_completion_event_id, "$exact-failed-lifecycle");
    assert.equal(store.recover(record.callback_id).disposition, "duplicate_recovery_ignored");
  } finally {
    state.db.close();
    rmSync(state.root, { recursive: true, force: true });
  }
});
