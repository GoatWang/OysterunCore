// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  assertCompletedMessageNeighborsResponse,
  buildCompletedMessageNeighborsResponse,
} from "../dev/client/connectivity/completed-message-neighbor-contract.mjs";
import {
  readCompletedTurnFinalMessageNeighborsFromSQLite,
  readLatestCompletedTurnFinalMessageFromSQLite,
} from "./completed-turn-navigation.mjs";
import {
  MATRIX_COMPLETED_TURN_CANDIDATE_INDEX,
  MATRIX_COMPLETED_TURN_COMPLETION_INDEX,
  ensureCompletedTurnNavigationIndexMigration,
  openRouteCMatrixSQLiteStore,
} from "./routec-matrix-sqlite-store.mjs";

const sessionId = "p236-navigation-session";
const roomId = "!p236-navigation:oysterun.local";
const emptyRoomId = "!p236-navigation-empty:oysterun.local";
let sequence = 0;

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "p236-navigation-contract-"));
  const db = openRouteCMatrixSQLiteStore({
    jsonStoragePath: join(root, "matrix.json"),
  });
  ensureCompletedTurnNavigationIndexMigration(db);
  const addRoom = db.prepare(
    `INSERT INTO matrix_rooms(
      room_id, host_session_id, host_agent_id, matrix_user_id,
      actor_registry_version, actor_registry_source_of_truth,
      committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
    ) VALUES (?, ?, 'agent', '@assistant:oysterun.local', 'routec.v1',
      'fixture', 'matrix_sender', 1, ?, 0)`
  );
  addRoom.run(roomId, sessionId, new Date(0).toISOString());
  addRoom.run(emptyRoomId, sessionId, new Date(0).toISOString());
  return db;
}

function insertEvent(db, turnId, kind, options = {}) {
  sequence += 1;
  const eventId = options.eventId ?? `$p236_navigation_${sequence}`;
  const eventRoomId = options.roomId ?? roomId;
  const completion = kind === "completion";
  const semantic =
    kind === "noise"
      ? { semantic_type: "message.user" }
      : {
          semantic_type: completion ? "status" : "message.assistant",
          provider_turn_id: turnId,
          provider_completion_marker:
            "oysterun_provider_complete_message_notification_v1",
          provider_completion_state: completion
            ? "turn_completed"
            : "pending_turn_completion",
          host_session_id: options.hostSessionId ?? sessionId,
          matrix_room_id: eventRoomId,
          ...(completion
            ? {
                provider_completion_turn_id: turnId,
                provider_completion_success: true,
                provider_completion_status: "completed",
              }
            : {}),
        };
  db.prepare(
    `INSERT INTO matrix_events(
      event_id, room_id, type, sender, stream_seq, state_key, is_state,
      origin_server_ts, semantic_type, search_text, content_json, unsigned_json
    ) VALUES (?, ?, 'm.room.message', '@assistant:oysterun.local', ?, NULL, 0,
      ?, ?, '', ?, '{}')`
  ).run(
    eventId,
    eventRoomId,
    sequence,
    1_800_000_000_000 + sequence,
    semantic.semantic_type,
    JSON.stringify({
      msgtype: "m.text",
      body: options.body ?? "fixture output",
      "org.oysterun.semantic.v1": semantic,
    })
  );
  return eventId;
}

function setIndexes(db, mode) {
  db.exec(
    `DROP INDEX IF EXISTS ${MATRIX_COMPLETED_TURN_CANDIDATE_INDEX};
     DROP INDEX IF EXISTS ${MATRIX_COMPLETED_TURN_COMPLETION_INDEX};`
  );
  if (mode !== "none") {
    ensureCompletedTurnNavigationIndexMigration(db);
    if (mode === "candidate")
      db.exec(`DROP INDEX ${MATRIX_COMPLETED_TURN_COMPLETION_INDEX}`);
    if (mode === "completion")
      db.exec(`DROP INDEX ${MATRIX_COMPLETED_TURN_CANDIDATE_INDEX}`);
  }
}

function read(db, options) {
  return readCompletedTurnFinalMessageNeighborsFromSQLite(db, {
    roomId,
    hostSessionId: sessionId,
    ...options,
  });
}

function targetPair(value) {
  return [value.previous?.event_id ?? null, value.next?.event_id ?? null];
}

test("one canonical builder validates Host JSON for all real index capabilities", () => {
  const db = createFixture();
  const first = insertEvent(db, "turn-1", "candidate");
  insertEvent(db, "turn-1", "completion");
  const second = insertEvent(db, "turn-2", "candidate");
  insertEvent(db, "turn-2", "completion");
  const anchor = insertEvent(db, "anchor", "noise", {
    eventId: "$p236_anchor",
  });

  let expectedTargets;
  for (const mode of ["both", "none", "candidate", "completion"]) {
    setIndexes(db, mode);
    const produced = read(db, { anchorEventId: anchor });
    const transported = JSON.parse(JSON.stringify(produced));
    const validated = assertCompletedMessageNeighborsResponse(transported, {
      sessionId,
      matrixRoomId: roomId,
      anchorEventId: anchor,
    });
    expectedTargets ??= targetPair(validated);
    assert.deepEqual(targetPair(validated), expectedTargets);
    assert.deepEqual(targetPair(validated), [second, null]);
    assert.equal(validated.previous.event_id, second);
    assert.notEqual(validated.previous.event_id, first);
    assert.equal(
      validated.proof.lookup_strategy,
      mode === "both"
        ? "indexed_completed_turn_final_message"
        : "unindexed_completed_turn_final_message"
    );
    assert.equal(
      validated.proof.navigation_index_names.length,
      {
        both: 2,
        none: 0,
        candidate: 1,
        completion: 1,
      }[mode]
    );
  }
  db.close();
});

test("latest uses a completion-only index and candidate-only falls back", () => {
  const db = createFixture();
  const first = insertEvent(db, "turn-1", "candidate");
  insertEvent(db, "turn-1", "completion");

  setIndexes(db, "completion");
  const completionOnly = read(db, { anchorPosition: "latest" });
  assert.equal(completionOnly.previous.event_id, first);
  assert.equal(
    completionOnly.proof.lookup_strategy,
    "indexed_completed_turn_final_message"
  );
  assert.deepEqual(completionOnly.proof.navigation_index_names, [
    MATRIX_COMPLETED_TURN_COMPLETION_INDEX,
  ]);

  setIndexes(db, "candidate");
  const candidateOnly = read(db, { anchorPosition: "latest" });
  assert.equal(candidateOnly.previous.event_id, first);
  assert.equal(
    candidateOnly.proof.lookup_strategy,
    "unindexed_completed_turn_final_message"
  );
  assert.deepEqual(candidateOnly.proof.navigation_index_names, [
    MATRIX_COMPLETED_TURN_CANDIDATE_INDEX,
  ]);
  db.close();
});

test("recent latest pairing finds an earlier completion for a recent final", () => {
  const db = createFixture();
  insertEvent(db, "latest", "completion");
  for (let index = 0; index < 300; index += 1) {
    insertEvent(db, `pending-${index}`, "candidate");
  }
  const older = insertEvent(db, "older", "candidate");
  insertEvent(db, "older", "completion");
  const latest = insertEvent(db, "latest", "candidate");

  for (const mode of ["none", "candidate", "wrong-completion"]) {
    setIndexes(db, mode === "wrong-completion" ? "candidate" : mode);
    if (mode === "wrong-completion") {
      db.exec(
        `CREATE INDEX ${MATRIX_COMPLETED_TURN_COMPLETION_INDEX}
         ON matrix_events(room_id, stream_seq)`
      );
    }
    const direct = readLatestCompletedTurnFinalMessageFromSQLite(db, {
      roomId,
      hostSessionId: sessionId,
    });
    const navigation = read(db, { anchorPosition: "latest" });
    assert.equal(direct.event_id, latest, `${mode} direct latest`);
    assert.equal(navigation.previous.event_id, latest, `${mode} latest anchor`);
    assert.notEqual(navigation.previous.event_id, older);
  }
  db.close();
});

test("an indexed latest candidate rejected by formal identity reports fallback execution", () => {
  const db = createFixture();
  const valid = insertEvent(db, "valid", "candidate");
  insertEvent(db, "valid", "completion");
  insertEvent(db, "rejected", "candidate", { eventId: "~rejected-final" });
  insertEvent(db, "rejected", "completion");
  setIndexes(db, "both");

  const result = read(db, { anchorPosition: "latest" });
  assert.equal(result.previous.event_id, valid);
  assert.equal(
    result.proof.lookup_strategy,
    "unindexed_completed_turn_final_message"
  );
  assert.equal(
    result.proof.lookup_source,
    "routec_matrix_events_completed_turn_sql"
  );
  assert.equal(result.proof.navigation_index_names.length, 2);

  insertEvent(db, "only-rejected", "candidate", {
    eventId: "~only-rejected-final",
    roomId: emptyRoomId,
  });
  insertEvent(db, "only-rejected", "completion", { roomId: emptyRoomId });
  const emptyAnchor = insertEvent(db, "empty-anchor", "noise", {
    eventId: "$empty-anchor",
    roomId: emptyRoomId,
  });
  const emptyAfterRejected = readCompletedTurnFinalMessageNeighborsFromSQLite(db, {
    roomId: emptyRoomId,
    hostSessionId: sessionId,
    anchorEventId: emptyAnchor,
  });
  assert.equal(emptyAfterRejected.boundaries.no_completed_turns, true);
  assert.equal(
    emptyAfterRejected.proof.lookup_strategy,
    "unindexed_completed_turn_final_message"
  );
  db.close();
});

test("empty latest result and request identity failures are deterministic", () => {
  const db = createFixture();
  setIndexes(db, "none");
  const empty = readCompletedTurnFinalMessageNeighborsFromSQLite(db, {
    roomId: emptyRoomId,
    hostSessionId: sessionId,
    anchorPosition: "latest",
  });
  assert.deepEqual(targetPair(empty), [null, null]);
  assert.equal(empty.boundaries.no_completed_turns, true);
  assert.doesNotThrow(() =>
    assertCompletedMessageNeighborsResponse(JSON.parse(JSON.stringify(empty)), {
      sessionId,
      matrixRoomId: emptyRoomId,
      anchorPosition: "latest",
    })
  );
  for (const expected of [
    { sessionId: "wrong" },
    { matrixRoomId: "!wrong:oysterun.local" },
    { anchorEventId: "$wrong" },
  ]) {
    assert.throws(
      () => assertCompletedMessageNeighborsResponse(empty, expected),
      /identity mismatch|anchor identity mismatch/
    );
  }
  db.close();
});

test("diagnostic strategy strings do not gate valid targets", () => {
  const db = createFixture();
  const eventId = insertEvent(db, "turn", "candidate");
  insertEvent(db, "turn", "completion");
  setIndexes(db, "both");
  const produced = read(db, { anchorPosition: "latest" });
  const changed = JSON.parse(JSON.stringify(produced));
  changed.proof.lookup_strategy = "future_diagnostic_strategy";
  changed.proof.lookup_source = "future_diagnostic_source";
  const validated = assertCompletedMessageNeighborsResponse(changed, {
    sessionId,
    matrixRoomId: roomId,
    anchorPosition: "latest",
  });
  assert.equal(validated.previous.event_id, eventId);
  assert.deepEqual(targetPair(validated), targetPair(produced));

  const rebuilt = buildCompletedMessageNeighborsResponse({
    session_id: produced.session_id,
    matrix_room_id: produced.matrix_room_id,
    anchor: produced.anchor,
    previous: produced.previous,
    next: produced.next,
    boundaries: produced.boundaries,
    proof: produced.proof,
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(rebuilt)),
    JSON.parse(JSON.stringify(produced))
  );
  db.close();
});
