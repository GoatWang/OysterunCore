// Test-only frozen oracle from 9fcfdebd9eab499b5aaabe3829acb9c206d33c8a; only the two relative import paths changed.
import {
  normalizeCommittedProviderOutputMatrixNotificationCandidate,
  normalizeProviderCompletionReleaseMarker,
} from "../complete-message-notification-predicate.mjs";
import {
  MATRIX_COMPLETED_TURN_CANDIDATE_INDEX,
  MATRIX_COMPLETED_TURN_COMPLETION_INDEX,
  MATRIX_COMPLETED_TURN_NAVIGATION_INDEX_VERSION,
  assertSchemaCompatible,
} from "../routec-matrix-sqlite-store.mjs";

const SEMANTIC_NAMESPACE = "org.oysterun.semantic.v1";
const NAVIGATION_SCHEMA_VERSION =
  "routec.p206_completed_turn_final_message_neighbors.v1";

export const P203_CALLBACK_COMPLETED_TURN_PROJECTION =
  "p203.exact_final_committed_assistant.v1";

function parseJson(value) {
  if (typeof value !== "string") return {};
  const parsed = JSON.parse(value);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed
    : {};
}

function semanticPayload(content) {
  const payload = content?.[SEMANTIC_NAMESPACE];
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload
    : {};
}

export function projectP203CallbackCandidate(
  event,
  { targetSessionId, targetProviderTurnId } = {}
) {
  const normalized = normalizeCommittedProviderOutputMatrixNotificationCandidate(
    event
  );
  if (!normalized.accepted) {
    return { accepted: false, disposition: normalized.reason };
  }
  const candidate = normalized.candidate;
  if (candidate.hostSessionId !== targetSessionId) {
    return { accepted: false, disposition: "target_session_mismatch" };
  }
  if (candidate.providerTurnId !== targetProviderTurnId) {
    return { accepted: false, disposition: "provider_turn_mismatch" };
  }
  if (candidate.semanticType !== "message.assistant") {
    return {
      accepted: false,
      disposition: "semantic_type_not_callback_success",
    };
  }
  const body = typeof event?.contentBody === "string" ? event.contentBody : "";
  if (!body) {
    return { accepted: false, disposition: "assistant_body_missing" };
  }
  return {
    accepted: true,
    disposition: "candidate_accepted",
    projection_policy: P203_CALLBACK_COMPLETED_TURN_PROJECTION,
    candidate: {
      matrixEventId: candidate.matrixEventId,
      providerTurnId: candidate.providerTurnId,
      body,
    },
  };
}

export function projectP203CallbackCompletion(
  event,
  { targetSessionId, targetProviderTurnId, targetMatrixRoomId } = {}
) {
  const semantic = event?.semanticPayload || {};
  if (
    event?.eventType === "m.room.message" &&
    semantic.semantic_type === "session_lifecycle" &&
    semantic.provider_completion_state === "turn_failed"
  ) {
    if (!event.matrixEventId) {
      return { accepted: false, disposition: "matrix_event_id_missing" };
    }
    if (!targetMatrixRoomId || event.matrixRoomId !== targetMatrixRoomId) {
      return { accepted: false, disposition: "target_room_mismatch" };
    }
    if (semantic.host_session_id !== targetSessionId) {
      return { accepted: false, disposition: "target_session_mismatch" };
    }
    if (
      semantic.provider_turn_id !== targetProviderTurnId ||
      semantic.target_turn_id !== targetProviderTurnId
    ) {
      return { accepted: false, disposition: "provider_turn_mismatch" };
    }
    return {
      accepted: true,
      disposition: "completion_accepted",
      projection_policy: P203_CALLBACK_COMPLETED_TURN_PROJECTION,
      completion: {
        matrixEventId: event.matrixEventId,
        providerTurnId: semantic.provider_turn_id,
        targetOutcome: "failed",
        successful: false,
        status: "failed",
      },
    };
  }
  const normalized = normalizeProviderCompletionReleaseMarker(event);
  if (!normalized.accepted) {
    return { accepted: false, disposition: normalized.reason };
  }
  const release = normalized.release;
  if (release.hostSessionId !== targetSessionId) {
    return { accepted: false, disposition: "target_session_mismatch" };
  }
  if (targetMatrixRoomId && event?.matrixRoomId !== targetMatrixRoomId) {
    return { accepted: false, disposition: "target_room_mismatch" };
  }
  if (release.providerTurnId !== targetProviderTurnId) {
    return { accepted: false, disposition: "provider_turn_mismatch" };
  }
  const status = String(release.status || "").trim().toLowerCase();
  let targetOutcome = "failed";
  if (release.successful) targetOutcome = "completed";
  else if (["interrupted", "interrupt"].includes(status)) {
    targetOutcome = "interrupted";
  } else if (["cancelled", "canceled"].includes(status)) {
    targetOutcome = "cancelled";
  }
  return {
    accepted: true,
    disposition: "completion_accepted",
    projection_policy: P203_CALLBACK_COMPLETED_TURN_PROJECTION,
    completion: {
      matrixEventId: release.matrixEventId,
      providerTurnId: release.providerTurnId,
      targetOutcome,
      successful: release.successful,
      status: release.status,
    },
  };
}

const CANDIDATE_WHERE = `c.room_id = @room_id
  AND c.is_state = 0
  AND c.type = 'm.room.message'
  AND c.semantic_type IN ('message.assistant', 'tool.result', 'tool.failure', 'thinking.reasoning')
  AND json_extract(c.content_json, '$."org.oysterun.semantic.v1".provider_turn_id') IS NOT NULL
  AND json_extract(c.content_json, '$."org.oysterun.semantic.v1".provider_turn_id') <> ''
  AND json_extract(c.content_json, '$."org.oysterun.semantic.v1".provider_completion_marker') =
    'oysterun_provider_complete_message_notification_v1'
  AND json_extract(c.content_json, '$."org.oysterun.semantic.v1".provider_completion_state') =
    'pending_turn_completion'
  AND COALESCE(json_extract(c.content_json, '$.delta'), 0) <> 1
  AND COALESCE(json_extract(c.content_json, '$."org.oysterun.semantic.v1".delta'), 0) <> 1`;

const COMPLETION_WHERE = `m.room_id = @room_id
  AND m.is_state = 0
  AND m.type = 'm.room.message'
  AND json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_marker') =
    'oysterun_provider_complete_message_notification_v1'
  AND json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_turn_id') IS NOT NULL
  AND json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_turn_id') <> ''
  AND json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_state') =
    'turn_completed'
  AND json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_success') = 1
  AND LOWER(TRIM(COALESCE(
    json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_status'),
    'completed'
  ))) NOT IN ('failed', 'error', 'errored', 'interrupted', 'interrupt', 'canceled', 'cancelled')`;

function selectorSql(direction) {
  if (direction !== "previous" && direction !== "next") {
    throw new Error(`Completed-turn navigation direction is invalid: ${direction}`);
  }
  const comparison = direction === "previous" ? "<" : ">";
  const order = direction === "previous" ? "DESC" : "ASC";
  return `WITH candidate_finals AS (
      SELECT
        json_extract(c.content_json, '$."org.oysterun.semantic.v1".provider_turn_id') AS provider_turn_id,
        MAX(c.stream_seq) AS final_seq
      FROM matrix_events AS c
      WHERE ${CANDIDATE_WHERE}
      GROUP BY provider_turn_id
    ), successful_turns AS (
      SELECT
        json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_turn_id') AS provider_turn_id,
        MAX(m.stream_seq) AS completion_seq
      FROM matrix_events AS m
      WHERE ${COMPLETION_WHERE}
      GROUP BY provider_turn_id
    )
    SELECT c.event_id,
           c.room_id,
           c.type,
           c.stream_seq,
           c.origin_server_ts,
           c.content_json,
           c.unsigned_json,
           m.event_id AS completion_event_id,
           m.content_json AS completion_content_json,
           m.unsigned_json AS completion_unsigned_json
    FROM candidate_finals AS f
    JOIN successful_turns AS s ON s.provider_turn_id = f.provider_turn_id
    JOIN matrix_events AS c ON c.stream_seq = f.final_seq
    JOIN matrix_events AS m ON m.stream_seq = s.completion_seq
    WHERE f.final_seq ${comparison} @anchor_seq
    ORDER BY f.final_seq ${order}
    LIMIT 1`;
}

function exactCandidate(row, hostSessionId) {
  const content = parseJson(row.content_json);
  return normalizeCommittedProviderOutputMatrixNotificationCandidate({
    eventType: row.type,
    matrixEventId: row.event_id,
    matrixRoomId: row.room_id,
    hostSessionId,
    contentBody: typeof content.body === "string" ? content.body : "",
    contentDelta: content.delta === true,
    semanticPayload: semanticPayload(content),
  });
}

function exactCompletion(row, hostSessionId) {
  const content = parseJson(row.completion_content_json);
  return normalizeProviderCompletionReleaseMarker({
    eventType: "m.room.message",
    matrixEventId: row.completion_event_id,
    matrixRoomId: row.room_id,
    hostSessionId,
    semanticPayload: semanticPayload(content),
  });
}

function readDirectionalTarget(db, { roomId, hostSessionId, anchorSeq, direction }) {
  const statement = db.prepare(selectorSql(direction));
  let seekSeq = anchorSeq;
  while (true) {
    const row = statement.get({ room_id: roomId, anchor_seq: seekSeq });
    if (!row) return null;
    const candidate = exactCandidate(row, hostSessionId);
    const completion = exactCompletion(row, hostSessionId);
    if (
      candidate.accepted &&
      completion.accepted &&
      completion.release.successful === true &&
      candidate.candidate.providerTurnId === completion.release.providerTurnId
    ) {
      return {
        event_id: row.event_id,
        routec_stream_seq: row.stream_seq,
        origin_server_ts: Number.isFinite(row.origin_server_ts)
          ? row.origin_server_ts
          : null,
        provider_turn_id: candidate.candidate.providerTurnId,
      };
    }
    seekSeq = row.stream_seq;
  }
}

function exactTargetSql() {
  return `WITH candidate_finals AS (
      SELECT
        json_extract(c.content_json, '$."org.oysterun.semantic.v1".provider_turn_id') AS provider_turn_id,
        MAX(c.stream_seq) AS final_seq
      FROM matrix_events AS c
      WHERE ${CANDIDATE_WHERE}
      GROUP BY provider_turn_id
    ), successful_turns AS (
      SELECT
        json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_turn_id') AS provider_turn_id,
        MAX(m.stream_seq) AS completion_seq
      FROM matrix_events AS m
      WHERE ${COMPLETION_WHERE}
      GROUP BY provider_turn_id
    )
    SELECT c.event_id,
           c.room_id,
           c.type,
           c.stream_seq,
           c.origin_server_ts,
           c.content_json,
           c.unsigned_json,
           m.event_id AS completion_event_id,
           m.content_json AS completion_content_json,
           m.unsigned_json AS completion_unsigned_json
    FROM candidate_finals AS f
    JOIN successful_turns AS s ON s.provider_turn_id = f.provider_turn_id
    JOIN matrix_events AS c ON c.stream_seq = f.final_seq
    JOIN matrix_events AS m ON m.stream_seq = s.completion_seq
    WHERE c.event_id = @event_id
    LIMIT 1`;
}

/**
 * Resolve one exact P206 successfully-completed final-message identity.
 * This deliberately shares the same indexed SQL predicates and the same
 * candidate/release normalizers as completed-message navigation.
 */
export function readCompletedTurnFinalMessageByEventIdFromSQLite(
  db,
  { roomId, hostSessionId, eventId }
) {
  assertSchemaCompatible(db);
  if (!roomId || !hostSessionId || !eventId) return null;
  const row = db.prepare(exactTargetSql()).get({
    room_id: roomId,
    event_id: eventId,
  });
  if (!row) return null;
  const candidate = exactCandidate(row, hostSessionId);
  const completion = exactCompletion(row, hostSessionId);
  if (
    !candidate.accepted ||
    !completion.accepted ||
    completion.release.successful !== true ||
    candidate.candidate.providerTurnId !== completion.release.providerTurnId
  ) {
    return null;
  }
  return {
    event_id: row.event_id,
    routec_stream_seq: row.stream_seq,
    origin_server_ts: Number.isFinite(row.origin_server_ts)
      ? row.origin_server_ts
      : null,
    provider_turn_id: candidate.candidate.providerTurnId,
  };
}

export function readLatestCompletedTurnFinalMessageFromSQLite(
  db,
  { roomId, hostSessionId }
) {
  assertSchemaCompatible(db);
  if (!roomId || !hostSessionId) return null;
  return readDirectionalTarget(db, {
    roomId,
    hostSessionId,
    anchorSeq: latestTimelineSeq(db, roomId) + 1,
    direction: "previous",
  });
}

function anchorRow(db, { roomId, eventId }) {
  return (
    db
      .prepare(
        `SELECT event_id, stream_seq
         FROM matrix_events
         WHERE room_id = ? AND event_id = ? AND is_state = 0`
      )
      .get(roomId, eventId) ?? null
  );
}

function latestTimelineSeq(db, roomId) {
  const row = db
    .prepare(
      `SELECT stream_seq
       FROM matrix_events
       WHERE room_id = ? AND is_state = 0
       ORDER BY stream_seq DESC
       LIMIT 1`
    )
    .get(roomId);
  return Number.isSafeInteger(row?.stream_seq) ? row.stream_seq : 0;
}

export function readCompletedTurnFinalMessageNeighborsFromSQLite(
  db,
  { roomId, hostSessionId, anchorEventId = null, anchorPosition = null }
) {
  assertSchemaCompatible(db);
  if (!roomId || !hostSessionId) {
    throw new Error("Completed-turn navigation requires room and Host session identity");
  }
  if (anchorPosition && anchorPosition !== "latest") {
    return { status: "invalid_anchor", error: "anchor_position must be latest" };
  }
  if (!anchorEventId && anchorPosition !== "latest") {
    return {
      status: "missing_identity",
      error: "anchor_event_id or anchor_position=latest required",
    };
  }

  const anchor = anchorEventId
    ? anchorRow(db, { roomId, eventId: anchorEventId })
    : null;
  if (anchorEventId && !anchor) {
    return {
      status: "anchor_not_found",
      error: "completed-turn navigation anchor event not found in bound room",
      matrix_event_id: anchorEventId,
    };
  }

  const latestSeq = latestTimelineSeq(db, roomId);
  const anchorSeq = anchor?.stream_seq ?? latestSeq + 1;
  const previous = readDirectionalTarget(db, {
    roomId,
    hostSessionId,
    anchorSeq,
    direction: "previous",
  });
  const next = anchor
    ? readDirectionalTarget(db, {
        roomId,
        hostSessionId,
        anchorSeq,
        direction: "next",
      })
    : null;
  const latestCompleted = readDirectionalTarget(db, {
    roomId,
    hostSessionId,
    anchorSeq: latestSeq + 1,
    direction: "previous",
  });
  const noCompletedTurns = latestCompleted === null;

  const navigationIndexesPresent = [
    MATRIX_COMPLETED_TURN_CANDIDATE_INDEX,
    MATRIX_COMPLETED_TURN_COMPLETION_INDEX,
  ].every(
    (name) =>
      db
        .prepare(
          "SELECT 1 AS present FROM sqlite_master WHERE type = 'index' AND name = ?"
        )
        .get(name)?.present === 1
  );

  return {
    status: "ok",
    session_id: hostSessionId,
    matrix_room_id: roomId,
    anchor: anchor
      ? {
          anchor_position: "event",
          event_id: anchor.event_id,
          routec_stream_seq: anchor.stream_seq,
        }
      : {
          anchor_position: "latest",
          event_id: null,
          routec_stream_seq: latestSeq || null,
        },
    previous,
    next,
    boundaries: {
      no_completed_turns: noCompletedTurns,
      at_first_completed_message: previous === null,
      at_latest_completed_message: next === null,
    },
    proof: {
      schema_version: NAVIGATION_SCHEMA_VERSION,
      lookup_source: navigationIndexesPresent
        ? "routec_matrix_events_completed_turn_expression_indexes"
        : "routec_matrix_events_completed_turn_sql",
      lookup_strategy: navigationIndexesPresent
        ? "indexed_completed_turn_final_message"
        : "unindexed_completed_turn_final_message",
      order_by: "final_candidate_stream_seq",
      candidate_predicate: "complete_message_notification_candidate",
      completion_predicate: "complete_message_notification_completion",
      navigation_index_version: navigationIndexesPresent
        ? MATRIX_COMPLETED_TURN_NAVIGATION_INDEX_VERSION
        : null,
      navigation_index_names: navigationIndexesPresent
        ? [
            MATRIX_COMPLETED_TURN_CANDIDATE_INDEX,
            MATRIX_COMPLETED_TURN_COMPLETION_INDEX,
          ]
        : [],
      raw_event_scan_limit: null,
      raw_event_payload_returned: false,
      message_body_returned: false,
    },
    raw_event_payload_returned: false,
    message_body_returned: false,
  };
}

export function explainCompletedTurnFinalMessageSelectorForTest(
  db,
  { roomId, anchorSeq, direction }
) {
  assertSchemaCompatible(db);
  return db
    .prepare(`EXPLAIN QUERY PLAN ${selectorSql(direction)}`)
    .all({ room_id: roomId, anchor_seq: anchorSeq });
}
