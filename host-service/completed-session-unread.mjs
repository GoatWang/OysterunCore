import { randomUUID } from "node:crypto";
import {
  readCompletedTurnFinalMessageByEventIdFromSQLite,
  readLatestCompletedTurnFinalMessageFromSQLite,
} from "./completed-turn-navigation.mjs";
import {
  assertSchemaCompatible,
  assertRouteCMatrixSQLiteRoomReadContext,
} from "./routec-matrix-sqlite-store.mjs";

export const COMPLETED_SESSION_UNREAD_SCHEMA_VERSION = 1;
export const COMPLETED_SESSION_UNREAD_SCHEMA_NAME =
  "routec.p214_completed_session_unread.v1";
export const COMPLETED_SESSION_UNREAD_BASELINE_META_KEY =
  "completed_session_unread_baseline_version";
export const HOST_OWNER_READ_CURSOR_USER_ID = "host_owner";

const CREATE_CURSOR_TABLE = `CREATE TABLE IF NOT EXISTS matrix_completed_session_read_cursors (
  schema_version INTEGER NOT NULL,
  host_user_id TEXT NOT NULL,
  host_session_id TEXT NOT NULL,
  matrix_room_id TEXT NOT NULL,
  read_through_event_id TEXT,
  read_through_stream_seq INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(host_user_id, host_session_id, matrix_room_id),
  FOREIGN KEY(matrix_room_id) REFERENCES matrix_rooms(room_id) ON DELETE CASCADE
)`;

const CREATE_CURSOR_INDEX = `CREATE INDEX IF NOT EXISTS idx_matrix_completed_session_read_cursors_owner_seq
  ON matrix_completed_session_read_cursors(host_user_id, read_through_stream_seq)`;

const CREATE_VISIT_TABLE = `CREATE TABLE IF NOT EXISTS matrix_completed_session_chat_visits (
  schema_version INTEGER NOT NULL,
  visit_proof TEXT NOT NULL UNIQUE,
  host_user_id TEXT NOT NULL,
  auth_scope TEXT NOT NULL,
  host_session_id TEXT NOT NULL,
  matrix_room_id TEXT NOT NULL,
  document_visit_id TEXT NOT NULL,
  host_generation TEXT NOT NULL,
  collection_revision INTEGER NOT NULL,
  binding_generation TEXT NOT NULL,
  opened_unread_state_revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(host_user_id, host_session_id, matrix_room_id, document_visit_id),
  FOREIGN KEY(matrix_room_id) REFERENCES matrix_rooms(room_id) ON DELETE CASCADE
)`;

function ensureP250Columns(db) {
  const columns = new Set(
    db
      .prepare("PRAGMA table_info('matrix_completed_session_read_cursors')")
      .all()
      .map((column) => column.name)
  );
  if (!columns.has("unread_state_revision")) {
    db.exec(`ALTER TABLE matrix_completed_session_read_cursors
      ADD COLUMN unread_state_revision INTEGER NOT NULL DEFAULT 0`);
  }
  if (!columns.has("manual_unread_event_id")) {
    db.exec(`ALTER TABLE matrix_completed_session_read_cursors
      ADD COLUMN manual_unread_event_id TEXT`);
  }
  if (!columns.has("manual_unread_revision")) {
    db.exec(`ALTER TABLE matrix_completed_session_read_cursors
      ADD COLUMN manual_unread_revision INTEGER`);
  }
  db.exec(CREATE_VISIT_TABLE);
}

function normalizeIdentity(value, label) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw new Error(`P214 ${label} is required`);
  return normalized;
}

function cursorFor(db, { hostUserId, hostSessionId, matrixRoomId }) {
  return (
    db
      .prepare(
        `SELECT schema_version, host_user_id, host_session_id, matrix_room_id,
                read_through_event_id, read_through_stream_seq,
                unread_state_revision, manual_unread_event_id,
                manual_unread_revision, updated_at
         FROM matrix_completed_session_read_cursors
         WHERE host_user_id = ? AND host_session_id = ? AND matrix_room_id = ?`
      )
      .get(hostUserId, hostSessionId, matrixRoomId) || null
  );
}

function assertBoundRoom(db, { hostSessionId, matrixRoomId }) {
  const room = db
    .prepare(
      `SELECT room_id, host_session_id FROM matrix_rooms WHERE room_id = ?`
    )
    .get(matrixRoomId);
  if (!room) {
    const error = new Error("P214 Matrix room binding not found");
    error.code = "completed_session_unread_room_not_found";
    throw error;
  }
  if (room.host_session_id !== hostSessionId) {
    const error = new Error("P214 Session and Matrix room binding mismatch");
    error.code = "completed_session_unread_binding_mismatch";
    throw error;
  }
}

// U6: startup owns schema creation and the one-time atomic baseline. Request
// readers only verify readiness and never repair an incomplete store.
export function assertCompletedSessionUnreadReady(
  db, { hostUserId = HOST_OWNER_READ_CURSOR_USER_ID } = {}
) {
  assertSchemaCompatible(db);
  normalizeIdentity(hostUserId, "Host Owner identity");
  const table = db.prepare(
    `SELECT type FROM sqlite_schema
     WHERE name = 'matrix_completed_session_read_cursors' AND type = 'table'`
  ).get();
  const index = db.prepare(
    `SELECT type FROM sqlite_schema
     WHERE name = 'idx_matrix_completed_session_read_cursors_owner_seq'
       AND type = 'index'`
  ).get();
  const prior = db.prepare(
    "SELECT value FROM matrix_schema_meta WHERE key = ?"
  ).get(COMPLETED_SESSION_UNREAD_BASELINE_META_KEY)?.value;
  const columns = table
    ? db.prepare("PRAGMA table_info('matrix_completed_session_read_cursors')")
      .all().map((column) => column.name)
    : [];
  const requiredColumns = [
    "schema_version", "host_user_id", "host_session_id", "matrix_room_id",
    "read_through_event_id", "read_through_stream_seq", "updated_at",
    "unread_state_revision",
    "manual_unread_event_id",
    "manual_unread_revision",
  ];
  const visitTable = db
    .prepare(
      `SELECT type FROM sqlite_schema
     WHERE name = 'matrix_completed_session_chat_visits' AND type = 'table'`
    )
    .get();
  if (!table || !index ||
    !visitTable ||
      Number(prior) !== COMPLETED_SESSION_UNREAD_SCHEMA_VERSION ||
      requiredColumns.some((column) => !columns.includes(column))) {
    const error = new Error("P214 completed Session unread storage is not ready");
    error.code = "completed_session_unread_not_ready";
    throw error;
  }
  return { schema_version: COMPLETED_SESSION_UNREAD_SCHEMA_NAME, ready: true };
}

export function ensureCompletedSessionUnreadSchema(
  db,
  { hostUserId = HOST_OWNER_READ_CURSOR_USER_ID } = {}
) {
  assertSchemaCompatible(db);
  const owner = normalizeIdentity(hostUserId, "Host Owner identity");
  const startedAt = performance.now();
  let baselineWriteCount = 0;
  let baselineRoomCount = 0;
  let activated = false;
  const migrate = db.transaction(() => {
    db.exec(CREATE_CURSOR_TABLE);
    db.exec(CREATE_CURSOR_INDEX);
    ensureP250Columns(db);
    const prior = db
      .prepare("SELECT value FROM matrix_schema_meta WHERE key = ?")
      .get(COMPLETED_SESSION_UNREAD_BASELINE_META_KEY)?.value;
    if (prior !== undefined) {
      if (Number(prior) !== COMPLETED_SESSION_UNREAD_SCHEMA_VERSION) {
        throw new Error(`P214 unread schema version mismatch: ${prior}`);
      }
      return;
    }
    const rooms = db
      .prepare(
        `SELECT room_id, host_session_id FROM matrix_rooms ORDER BY room_id`
      )
      .all();
    baselineRoomCount = rooms.length;
    const insert = db.prepare(
      `INSERT INTO matrix_completed_session_read_cursors(
         schema_version, host_user_id, host_session_id, matrix_room_id,
         read_through_event_id, read_through_stream_seq, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(host_user_id, host_session_id, matrix_room_id) DO NOTHING`
    );
    const now = new Date().toISOString();
    for (const room of rooms) {
      const latest = readLatestCompletedTurnFinalMessageFromSQLite(db, {
        roomId: room.room_id,
        hostSessionId: room.host_session_id,
      });
      if (!latest) continue;
      baselineWriteCount += insert.run(
        COMPLETED_SESSION_UNREAD_SCHEMA_VERSION,
        owner,
        room.host_session_id,
        room.room_id,
        latest.event_id,
        latest.routec_stream_seq,
        now
      ).changes;
    }
    db.prepare(
      `INSERT INTO matrix_schema_meta(key, value) VALUES (?, ?)`
    ).run(
      COMPLETED_SESSION_UNREAD_BASELINE_META_KEY,
      String(COMPLETED_SESSION_UNREAD_SCHEMA_VERSION)
    );
    activated = true;
  });
  migrate.immediate();
  return {
    schema_version: COMPLETED_SESSION_UNREAD_SCHEMA_NAME,
    ready: true,
    first_activation: activated,
    baseline_room_count: baselineRoomCount,
    baseline_write_count: baselineWriteCount,
    duration_ms: Number((performance.now() - startedAt).toFixed(3)),
    message_body_stored: false,
  };
}

// Prepare through the existing P214 owner once, before room read scopes.
// U6 startup-only initialization is a separate accepted integration step;
// this extraction preserves the current initialization/error contract.
export function createCompletedSessionUnreadReader(
  db, { hostUserId = HOST_OWNER_READ_CURSOR_USER_ID } = {}
) {
  assertCompletedSessionUnreadReady(db, { hostUserId });
  const owner = normalizeIdentity(hostUserId, "Host Owner identity");
  return {
    schema_version: COMPLETED_SESSION_UNREAD_SCHEMA_NAME,
    read(binding, readContext = null) {
      if (readContext !== null) {
        assertRouteCMatrixSQLiteRoomReadContext(db, binding?.matrix_room_id, readContext);
      }
      const hostSessionId = normalizeIdentity(
        binding?.host_session_id,
        "Host Session identity"
      );
      const matrixRoomId = normalizeIdentity(
        binding?.matrix_room_id,
        "Matrix room identity"
      );
      assertBoundRoom(db, { hostSessionId, matrixRoomId });
      const latest = readLatestCompletedTurnFinalMessageFromSQLite(db, {
        roomId: matrixRoomId,
        hostSessionId,
        readContext,
      });
      const cursor = cursorFor(db, {
        hostUserId: owner,
        hostSessionId,
        matrixRoomId,
      });
      const latestSeq = latest?.routec_stream_seq || 0;
      const readThroughSeq = cursor?.read_through_stream_seq || 0;
      const unread = latestSeq > readThroughSeq;
      const manualUnread = Boolean(
        latest?.event_id && cursor?.manual_unread_event_id === latest.event_id
      );
      return {
        latest_completed_event_id: latest?.event_id || null,
        latest_completed_stream_seq: latestSeq,
        read_through_event_id: cursor?.read_through_event_id || null,
        read_through_stream_seq: readThroughSeq,
        unread_state_revision: Number(cursor?.unread_state_revision) || 0,
        manual_unread_event_id: cursor?.manual_unread_event_id || null,
        manual_unread_revision: Number.isSafeInteger(
          cursor?.manual_unread_revision
        )
          ? cursor.manual_unread_revision
          : null,
        has_unread_completed_message: unread || manualUnread,
      };
    },
  };
}

export function readCompletedSessionUnreadProjection(
  db, { bindings, hostUserId = HOST_OWNER_READ_CURSOR_USER_ID }
) {
  const reader = createCompletedSessionUnreadReader(db, { hostUserId });
  const resultBySessionId = new Map();
  let unreadSessionCount = 0;
  for (const binding of bindings || []) {
    const value = reader.read(binding);
    if (value.has_unread_completed_message) unreadSessionCount += 1;
    resultBySessionId.set(normalizeIdentity(binding?.host_session_id, "Host Session identity"), value);
  }
  return {
    resultBySessionId,
    unread_session_count: unreadSessionCount,
    schema_version: reader.schema_version,
  };
}

export function acknowledgeCompletedSessionRead(
  db,
  {
    hostSessionId,
    matrixRoomId,
    eventId,
    hostUserId = HOST_OWNER_READ_CURSOR_USER_ID,
    bindings = null,
    unreadScope = null,
    includeUnreadProjection = false,
    visitProof = null,
    hostGeneration = null,
    collectionRevision = null,
    bindingGeneration = null,
    authScope = null,
  }
) {
  assertCompletedSessionUnreadReady(db, { hostUserId });
  const owner = normalizeIdentity(hostUserId, "Host Owner identity");
  const sessionId = normalizeIdentity(hostSessionId, "Host Session identity");
  const roomId = normalizeIdentity(matrixRoomId, "Matrix room identity");
  const completedEventId = normalizeIdentity(eventId, "completed event identity");
  let advanced = false;
  let cursor = null;
  const advance = db.transaction(() => {
    assertBoundRoom(db, { hostSessionId: sessionId, matrixRoomId: roomId });
    const completed = readCompletedTurnFinalMessageByEventIdFromSQLite(db, {
      roomId,
      hostSessionId: sessionId,
      eventId: completedEventId,
    });
    if (!completed) {
      const error = new Error(
        "P214 acknowledgement is not an exact successful completed final message"
      );
      error.code = "completed_session_unread_event_rejected";
      throw error;
    }
    const latest = readLatestCompletedTurnFinalMessageFromSQLite(db, {
      roomId,
      hostSessionId: sessionId,
    });
    if (!latest || latest.event_id !== completed.event_id) {
      const error = new Error(
        "P217 acknowledgement is not the exact latest successful completed final message"
      );
      error.code = "completed_session_unread_not_latest_event";
      throw error;
    }
    const prior = cursorFor(db, {
      hostUserId: owner,
      hostSessionId: sessionId,
      matrixRoomId: roomId,
    });
    if (visitProof !== null) {
      const visit = db
        .prepare(
          `SELECT * FROM matrix_completed_session_chat_visits
         WHERE visit_proof = ? AND host_user_id = ? AND host_session_id = ?
           AND matrix_room_id = ?`
        )
        .get(
          normalizeIdentity(visitProof, "Chat visit proof"),
          owner,
          sessionId,
          roomId
        );
      if (
        !visit ||
        visit.auth_scope !== normalizeIdentity(authScope, "auth scope") ||
        visit.host_generation !==
          normalizeIdentity(hostGeneration, "Host generation") ||
        visit.collection_revision !== collectionRevision ||
        visit.binding_generation !==
          normalizeIdentity(bindingGeneration, "binding generation")
      ) {
        const error = new Error(
          "P250 Chat visit proof is stale or does not match the current binding"
        );
        error.code = "completed_session_unread_visit_rejected";
        throw error;
      }
      if (
        (prior?.manual_unread_revision || 0) >
        visit.opened_unread_state_revision
      ) {
        cursor = prior;
        return;
      }
    }
    if ((prior?.read_through_stream_seq || 0) >= completed.routec_stream_seq) {
      if (prior?.manual_unread_event_id === completed.event_id) {
        db.prepare(
          `UPDATE matrix_completed_session_read_cursors
           SET manual_unread_event_id = NULL, manual_unread_revision = NULL,
               unread_state_revision = unread_state_revision + 1, updated_at = ?
           WHERE host_user_id = ? AND host_session_id = ? AND matrix_room_id = ?`
        ).run(new Date().toISOString(), owner, sessionId, roomId);
        cursor = cursorFor(db, {
          hostUserId: owner,
          hostSessionId: sessionId,
          matrixRoomId: roomId,
        });
        advanced = true;
        return;
      }
      cursor = prior;
      return;
    }
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO matrix_completed_session_read_cursors(
         schema_version, host_user_id, host_session_id, matrix_room_id,
         read_through_event_id, read_through_stream_seq, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(host_user_id, host_session_id, matrix_room_id) DO UPDATE SET
         schema_version = excluded.schema_version,
         read_through_event_id = excluded.read_through_event_id,
         read_through_stream_seq = excluded.read_through_stream_seq,
         manual_unread_event_id = NULL,
         manual_unread_revision = NULL,
         unread_state_revision = matrix_completed_session_read_cursors.unread_state_revision + 1,
         updated_at = excluded.updated_at
       WHERE excluded.read_through_stream_seq >
         matrix_completed_session_read_cursors.read_through_stream_seq`
    ).run(
      COMPLETED_SESSION_UNREAD_SCHEMA_VERSION,
      owner,
      sessionId,
      roomId,
      completed.event_id,
      completed.routec_stream_seq,
      now
    );
    cursor = cursorFor(db, {
      hostUserId: owner,
      hostSessionId: sessionId,
      matrixRoomId: roomId,
    });
    advanced = cursor?.read_through_stream_seq === completed.routec_stream_seq;
  });
  advance.immediate();
  const projection = readCompletedSessionUnreadProjection(db, {
    bindings:
      bindings === null ?
      db
        .prepare(
          `SELECT host_session_id, room_id AS matrix_room_id FROM matrix_rooms`
        )
        .all() : bindings,
    hostUserId: owner,
  });
  let targetSession = projection.resultBySessionId.get(sessionId) || null;
  if (!targetSession) {
    targetSession = readCompletedSessionUnreadProjection(db, {
      bindings: [{ host_session_id: sessionId, matrix_room_id: roomId }],
      hostUserId: owner,
    }).resultBySessionId.get(sessionId);
  }
  const result = {
    status: "acknowledged",
    advanced,
    cursor,
    session: targetSession || null,
    unread_session_count: projection.unread_session_count,
    schema_version: COMPLETED_SESSION_UNREAD_SCHEMA_NAME,
    message_body_stored: false,
  };
  if (unreadScope === "live") {
    result.unread_scope = "live";
    result.unread_projection_contract =
      "routec.p236_live_completed_session_unread_projection.v1";
    if (includeUnreadProjection) {
      result.unread_sessions = (bindings || []).map((binding) => ({
        session_id: binding.host_session_id,
        matrix_room_id: binding.matrix_room_id,
        ...projection.resultBySessionId.get(binding.host_session_id),
      }));
    }
  }
  return result;
}

export function beginCompletedSessionChatVisit(
  db,
  {
    hostSessionId,
    matrixRoomId,
    documentVisitId,
    hostGeneration,
    collectionRevision,
    bindingGeneration,
    authScope,
    hostUserId = HOST_OWNER_READ_CURSOR_USER_ID,
  }
) {
  assertCompletedSessionUnreadReady(db, { hostUserId });
  const owner = normalizeIdentity(hostUserId, "Host Owner identity");
  const sessionId = normalizeIdentity(hostSessionId, "Host Session identity");
  const roomId = normalizeIdentity(matrixRoomId, "Matrix room identity");
  const documentId = normalizeIdentity(
    documentVisitId,
    "document visit identity"
  );
  const generation = normalizeIdentity(hostGeneration, "Host generation");
  if (!Number.isSafeInteger(collectionRevision) || collectionRevision < 0) {
    throw new Error("P250 collection revision is required");
  }
  const binding = normalizeIdentity(bindingGeneration, "binding generation");
  const authorizedScope = normalizeIdentity(authScope, "auth scope");
  assertBoundRoom(db, { hostSessionId: sessionId, matrixRoomId: roomId });
  const current = cursorFor(db, {
    hostUserId: owner,
    hostSessionId: sessionId,
    matrixRoomId: roomId,
  });
  const prior = db
    .prepare(
      `SELECT opened_unread_state_revision FROM matrix_completed_session_chat_visits
     WHERE host_user_id = ? AND host_session_id = ? AND matrix_room_id = ?
       AND document_visit_id = ? AND auth_scope = ?`
    )
    .get(owner, sessionId, roomId, documentId, authorizedScope);
  const openedRevision =
    prior?.opened_unread_state_revision ??
    (Number(current?.unread_state_revision) || 0);
  const visitProof = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO matrix_completed_session_chat_visits(
       schema_version, visit_proof, host_user_id, auth_scope, host_session_id, matrix_room_id,
       document_visit_id, host_generation, binding_generation,
       collection_revision, opened_unread_state_revision, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(host_user_id, host_session_id, matrix_room_id, document_visit_id)
     DO UPDATE SET visit_proof = excluded.visit_proof,
       auth_scope = excluded.auth_scope,
       host_generation = excluded.host_generation,
       collection_revision = excluded.collection_revision,
       binding_generation = excluded.binding_generation,
       opened_unread_state_revision = excluded.opened_unread_state_revision,
       updated_at = excluded.updated_at`
  ).run(
    COMPLETED_SESSION_UNREAD_SCHEMA_VERSION,
    visitProof,
    owner,
    authorizedScope,
    sessionId,
    roomId,
    documentId,
    generation,
    binding,
    collectionRevision,
    openedRevision,
    now
  );
  return {
    visit_proof: visitProof,
    document_visit_id: documentId,
    host_generation: generation,
    collection_revision: collectionRevision,
    binding_generation: binding,
    opened_unread_state_revision: openedRevision,
    unread_state_revision: Number(current?.unread_state_revision) || 0,
    visit_contract: "routec.p250_chat_visit.v1",
  };
}

// P250 establishes the shared Host authority. P243 owns exposing this mutation
// through product UI/API; keeping it here prevents a future page-local store.
export function markLatestCompletedSessionUnread(
  db,
  {
    hostSessionId,
    matrixRoomId,
    hostUserId = HOST_OWNER_READ_CURSOR_USER_ID,
    bindings = null,
    unreadScope = null,
    includeUnreadProjection = false,
  }
) {
  assertCompletedSessionUnreadReady(db, { hostUserId });
  const owner = normalizeIdentity(hostUserId, "Host Owner identity");
  const sessionId = normalizeIdentity(hostSessionId, "Host Session identity");
  const roomId = normalizeIdentity(matrixRoomId, "Matrix room identity");
  let result;
  db.transaction(() => {
    assertBoundRoom(db, { hostSessionId: sessionId, matrixRoomId: roomId });
    const latest = readLatestCompletedTurnFinalMessageFromSQLite(db, {
      roomId,
      hostSessionId: sessionId,
    });
    if (!latest) {
      result = {
        changed: false,
        disabled_reason: "no_successful_completed_reply",
      };
      return;
    }
    const prior = cursorFor(db, {
      hostUserId: owner,
      hostSessionId: sessionId,
      matrixRoomId: roomId,
    });
    const naturallyUnread =
      latest.routec_stream_seq > (prior?.read_through_stream_seq || 0);
    if (naturallyUnread || prior?.manual_unread_event_id === latest.event_id) {
      result = { changed: false, disabled_reason: "already_unread" };
      return;
    }
    const nextRevision = (Number(prior?.unread_state_revision) || 0) + 1;
    db.prepare(
      `UPDATE matrix_completed_session_read_cursors
       SET manual_unread_event_id = ?, manual_unread_revision = ?,
           unread_state_revision = ?, updated_at = ?
       WHERE host_user_id = ? AND host_session_id = ? AND matrix_room_id = ?`
    ).run(
      latest.event_id,
      nextRevision,
      nextRevision,
      new Date().toISOString(),
      owner,
      sessionId,
      roomId
    );
    result = {
      changed: true,
      disabled_reason: null,
      unread_state_revision: nextRevision,
    };
  }).immediate();
  const projection = readCompletedSessionUnreadProjection(db, {
    bindings:
      bindings === null
        ? db
            .prepare(
              `SELECT host_session_id, room_id AS matrix_room_id FROM matrix_rooms`
            )
            .all()
        : bindings,
    hostUserId: owner,
  });
  const response = {
    status: "completed_session_mark_unread",
    ...result,
    session: projection.resultBySessionId.get(sessionId) || null,
    unread_session_count: projection.unread_session_count,
    schema_version: COMPLETED_SESSION_UNREAD_SCHEMA_NAME,
    message_body_stored: false,
  };
  if (unreadScope === "live") {
    response.unread_scope = "live";
    response.unread_projection_contract =
      "routec.p236_live_completed_session_unread_projection.v1";
    if (includeUnreadProjection) {
      response.unread_sessions = (bindings || []).map((binding) => ({
        session_id: binding.host_session_id,
        matrix_room_id: binding.matrix_room_id,
        ...projection.resultBySessionId.get(binding.host_session_id),
      }));
    }
  }
  return response;
}
