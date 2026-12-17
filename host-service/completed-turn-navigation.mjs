import {
  normalizeCommittedProviderOutputMatrixNotificationCandidate,
  normalizeProviderCompletionReleaseMarker,
} from "./complete-message-notification-predicate.mjs";
import {
  MATRIX_COMPLETED_TURN_CANDIDATE_INDEX,
  MATRIX_COMPLETED_TURN_COMPLETION_INDEX,
  MATRIX_COMPLETED_TURN_NAVIGATION_INDEX_VERSION,
  assertSchemaCompatible,
  assertRouteCMatrixSQLiteRoomReadContext,
  withRouteCMatrixSQLiteRoomReadContext,
  readRouteCMatrixSQLiteLatestTimelineSeq,
  readCompletedTurnNavigationIndexCapabilities,
} from "./routec-matrix-sqlite-store.mjs";
import {
  buildCompletedMessageNeighborsResponse,
  COMPLETED_MESSAGE_NEIGHBOR_SCHEMA_VERSION,
} from "../dev/client/connectivity/completed-message-neighbor-contract.mjs";

const SEMANTIC_NAMESPACE = "org.oysterun.semantic.v1";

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

const CALLBACK_FAILURE_REASON_LIMIT = 200;

function redactCallbackFailureReason(value) {
  let reason = String(value ?? "").split(/\r?\n/, 1)[0].trim();
  if (!reason) return "No failure reason was recorded.";
  reason = reason
    .replace(
      /(["'](?:token|password|secret|credential|api[_-]?key|authorization|cookie)["']\s*:\s*)["'][^"']*["']/gi,
      "$1[REDACTED]"
    )
    .replace(
      /(\b(?:token|password|secret|credential|api[_-]?key|authorization|cookie)\b\s*[=:]\s*)(?:["'][^"']*["']|[^\s,;]+)/gi,
      "$1[REDACTED]"
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/gi, "[REDACTED]");
  return reason.length <= CALLBACK_FAILURE_REASON_LIMIT
    ? reason
    : `${reason.slice(0, CALLBACK_FAILURE_REASON_LIMIT - 1)}…`;
}

function callbackFailureReason(event, semantic) {
  const candidates = [
    semantic.failure_reason,
    semantic.error_message,
    semantic.provider_error_message,
    semantic.diagnostic_reason,
    semantic.reason,
    typeof semantic.error === "string" ? semantic.error : semantic.error?.message,
    event?.contentBody,
    semantic.failure_classification,
    semantic.error_origin,
  ];
  const recorded = candidates.find(
    (candidate) => typeof candidate === "string" && candidate.trim()
  );
  return redactCallbackFailureReason(recorded);
}

function projectCallbackFailureSummary(event, semantic = {}) {
  const classification = String(semantic.failure_classification || "").trim();
  const origin = String(semantic.error_origin || "").trim();
  const evidence = `${classification} ${origin}`.toLowerCase();
  const reason = callbackFailureReason(event, semantic);
  if (/provider[_ -]?(?:process|runtime)?[_ -]?(?:exit|exited|closed)|process[_ -]exit/.test(evidence)) {
    return `Failure source: provider process exit. Reason: ${reason}`;
  }
  if (
    /claude_claimed_provider_turn|oysterun[_ -]timing|host[_ -](?:timeout|timer)|timing[_ -](?:judgment|timeout)/.test(evidence)
  ) {
    return `Failure source: Oysterun timing judgment. Reason: ${reason}`;
  }
  if (
    /provider[_ -](?:reported[_ -])?error|provider[_ -]runtime[_ -]error|provider[_ -]turn[_ -]failed|provider[_ -]session[_ -]authentication[_ -]failed/.test(evidence)
  ) {
    return `Failure source: provider-reported error. Reason: ${reason}`;
  }
  const unknownDetail = classification
    ? `classification: ${redactCallbackFailureReason(classification)}`
    : origin
      ? `error origin: ${redactCallbackFailureReason(origin)}`
      : "no classification recorded";
  return `Failure source: unknown (${unknownDetail}). Reason: ${reason}`;
}

export function projectP203CallbackCandidate(
  event,
  { targetSessionId, targetProviderTurnId } = {}
) {
  const normalized = normalizeCommittedProviderOutputMatrixNotificationCandidate(
    { ...event, requireNotificationTitle: false }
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
        failureSummary: projectCallbackFailureSummary(event, semantic),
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
      failureSummary:
        targetOutcome === "failed"
          ? projectCallbackFailureSummary(event, semantic)
          : null,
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

function fallbackSelectorSql(direction) {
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

function fallbackExactTargetSql() {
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

function recordLookupExecution(trace, strategy) {
  if (trace) trace[strategy] = true;
}

function readDirectionalTarget(db, { roomId, hostSessionId, anchorSeq, direction, capabilities, trace }) {
  const indexed = capabilities?.candidate && capabilities?.completion;
  recordLookupExecution(trace, indexed ? "indexed" : "unindexed");
  const sql = indexed ? indexedSelectorSql(direction) : fallbackSelectorSql(direction);
  const statement = db.prepare(sql);
  let seekSeq = anchorSeq;
  while (true) {
    const row = statement.get({ room_id: roomId, anchor_seq: seekSeq });
    if (!row) return null;
    const target = targetFromRow(row, hostSessionId);
    if (target) return target;
    seekSeq = row.stream_seq;
  }
}

const RESULT_COLUMNS = `c.event_id, c.room_id, c.type, c.stream_seq,
  c.origin_server_ts, c.content_json, c.unsigned_json,
  m.event_id AS completion_event_id,
  m.content_json AS completion_content_json,
  m.unsigned_json AS completion_unsigned_json`;
const CANDIDATE_TURN = `json_extract(c.content_json, '$."org.oysterun.semantic.v1".provider_turn_id')`;
const COMPLETION_TURN = `json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_turn_id')`;

function finalCandidateSequenceSql() {
  return `SELECT f.stream_seq FROM matrix_events AS f
    WHERE ${CANDIDATE_WHERE.replace(/\bc\./g, "f.")}
      AND ${CANDIDATE_TURN.replace(/\bc\./g, "f.")} = ${CANDIDATE_TURN}
    ORDER BY f.stream_seq DESC LIMIT 1`;
}

function completionSequenceSql() {
  return `SELECT m.stream_seq FROM matrix_events AS m
    WHERE ${COMPLETION_WHERE} AND ${COMPLETION_TURN} = ${CANDIDATE_TURN}
    ORDER BY m.stream_seq DESC LIMIT 1`;
}

function indexedSelectorSql(direction, { latest = false } = {}) {
  if (direction !== "previous" && direction !== "next") {
    throw new Error(`Completed-turn navigation direction is invalid: ${direction}`);
  }
  const comparison = direction === "previous" ? "<" : ">";
  const order = direction === "previous" ? "DESC" : "ASC";
  // P206/U4b.2c: arbitrary anchors need the final from the WHOLE turn,
  // including candidates on the other side of the anchor. U4b.1 latest's
  // descending first match is equivalent without that per-candidate check.
  return `SELECT ${RESULT_COLUMNS}
    FROM matrix_events AS c CROSS JOIN matrix_events AS m
    WHERE ${CANDIDATE_WHERE} AND c.stream_seq ${comparison} @anchor_seq
      ${latest ? "" : `AND c.stream_seq = (${finalCandidateSequenceSql()})`}
      AND m.stream_seq = (${completionSequenceSql()})
    ORDER BY c.stream_seq ${order} LIMIT 1`;
}

function batchLatestSql() {
  // C5: without the applicable completion index, batch success once; never
  // perform a whole-room completion scan for each candidate in a long tail.
  return `WITH successful_turns AS MATERIALIZED (
    SELECT ${COMPLETION_TURN} AS provider_turn_id, MAX(m.stream_seq) AS completion_seq
    FROM matrix_events AS m WHERE ${COMPLETION_WHERE}
    GROUP BY provider_turn_id
  ) SELECT ${RESULT_COLUMNS}
    FROM matrix_events AS c CROSS JOIN successful_turns AS s
      CROSS JOIN matrix_events AS m
    WHERE ${CANDIDATE_WHERE} AND c.stream_seq < @anchor_seq
      AND s.provider_turn_id = ${CANDIDATE_TURN}
      AND m.stream_seq = s.completion_seq
    ORDER BY c.stream_seq DESC LIMIT 1`;
}

const UNINDEXED_RECENT_CANDIDATE_LIMIT = 256;

function recentBatchLatestSql() {
  // U4b.1/C5: an unindexed room normally finds its latest successful turn in
  // the recent tail. Pair that tail in one statement, then use the complete
  // batch fallback below when no exact result exists. The limit is only a fast
  // probe; it never limits product history or changes the returned identity.
  return `WITH recent_candidates AS MATERIALIZED (
    SELECT c.event_id, ${CANDIDATE_TURN} AS provider_turn_id, c.stream_seq
    FROM matrix_events AS c
    WHERE ${CANDIDATE_WHERE} AND c.stream_seq < @anchor_seq
    ORDER BY c.stream_seq DESC
    LIMIT ${UNINDEXED_RECENT_CANDIDATE_LIMIT}
  ), candidate_finals AS MATERIALIZED (
    SELECT provider_turn_id, MAX(stream_seq) AS final_seq
    FROM recent_candidates GROUP BY provider_turn_id
  ), successful_recent AS MATERIALIZED (
    SELECT ${COMPLETION_TURN} AS provider_turn_id, MAX(m.stream_seq) AS completion_seq
    FROM matrix_events AS m
    WHERE ${COMPLETION_WHERE}
      AND m.stream_seq > COALESCE((SELECT MIN(stream_seq) FROM recent_candidates), @anchor_seq)
    GROUP BY provider_turn_id
  ) SELECT ${RESULT_COLUMNS}
    FROM candidate_finals AS f JOIN successful_recent AS s
      ON s.provider_turn_id = f.provider_turn_id
      JOIN matrix_events AS c ON c.stream_seq = f.final_seq
      JOIN matrix_events AS m ON m.stream_seq = s.completion_seq
    ORDER BY c.stream_seq DESC LIMIT 1`;
}

function earlierCompletionCorrectionSql() {
  // A completion can precede the bounded recent candidate tail. When the fast
  // probe found an older successful final, inspect only newer candidate finals
  // for that uncommon ordering. This preserves a single bounded common-path
  // scan and exact whole-history pairing without a cross-request cache.
  const completionAlias = /\bm\.(?=(?:room_id|is_state|type|content_json|stream_seq)\b)/g;
  const correlatedCompletionWhere = COMPLETION_WHERE.replace(completionAlias, "mc.");
  const correlatedCompletionTurn = COMPLETION_TURN.replace(completionAlias, "mc.");
  return `WITH recent_candidates AS MATERIALIZED (
    SELECT c.event_id, ${CANDIDATE_TURN} AS provider_turn_id, c.stream_seq
    FROM matrix_events AS c
    WHERE ${CANDIDATE_WHERE} AND c.stream_seq < @anchor_seq
    ORDER BY c.stream_seq DESC
    LIMIT ${UNINDEXED_RECENT_CANDIDATE_LIMIT}
  ), candidate_finals AS MATERIALIZED (
    SELECT provider_turn_id, MAX(stream_seq) AS final_seq
    FROM recent_candidates GROUP BY provider_turn_id
  ) SELECT ${RESULT_COLUMNS}
    FROM candidate_finals AS f
      JOIN matrix_events AS c ON c.stream_seq = f.final_seq
      JOIN matrix_events AS m ON m.stream_seq = (
        SELECT mc.stream_seq FROM matrix_events AS mc
        WHERE ${correlatedCompletionWhere}
          AND ${correlatedCompletionTurn} = f.provider_turn_id
        ORDER BY mc.stream_seq DESC LIMIT 1
      )
    WHERE f.final_seq > @floor_seq
    ORDER BY c.stream_seq DESC LIMIT 1`;
}

function batchFinalsLatestSql() {
  // A rejected raw final needs whole-turn grouping, but still batches the
  // successful-turn side once. Filtering after MAX prevents resurrection.
  return `WITH successful_turns AS MATERIALIZED (
    SELECT ${COMPLETION_TURN} AS provider_turn_id, MAX(m.stream_seq) AS completion_seq
    FROM matrix_events AS m WHERE ${COMPLETION_WHERE}
    GROUP BY provider_turn_id
  ), candidate_finals AS MATERIALIZED (
    SELECT ${CANDIDATE_TURN} AS provider_turn_id, MAX(c.stream_seq) AS final_seq
    FROM matrix_events AS c JOIN successful_turns AS s
      ON s.provider_turn_id = ${CANDIDATE_TURN}
    WHERE ${CANDIDATE_WHERE} AND c.stream_seq < @anchor_seq
    GROUP BY provider_turn_id
  ) SELECT ${RESULT_COLUMNS}
    FROM candidate_finals AS f JOIN successful_turns AS s
      ON s.provider_turn_id = f.provider_turn_id
      JOIN matrix_events AS c ON c.stream_seq = f.final_seq
      JOIN matrix_events AS m ON m.stream_seq = s.completion_seq
    WHERE c.event_id NOT LIKE '~%' AND m.event_id NOT LIKE '~%'
    ORDER BY c.stream_seq DESC LIMIT 1`;
}

function hasSuccessfulCompletion(db, roomId, trace = null) {
  recordLookupExecution(trace, "indexed");
  return Boolean(db.prepare(`SELECT 1
    FROM matrix_events AS m INDEXED BY ${MATRIX_COMPLETED_TURN_COMPLETION_INDEX}
    WHERE m.room_id = @room_id
      AND m.is_state = 0
      AND m.type = 'm.room.message'
      AND json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_marker') =
        'oysterun_provider_complete_message_notification_v1'
      AND json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_turn_id') > ''
      AND json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_state') =
        'turn_completed'
      AND json_extract(m.content_json, '$."org.oysterun.semantic.v1".provider_completion_success') = 1
    LIMIT 1`).get({ room_id: roomId }));
}

function exactTargetSql() {
  // U4b.2b: event PK first, then just its room/turn. The final check uses the
  // original raw candidate predicate; an invalid last candidate stays null.
  // One statement retains the caller's snapshot, including ACK transactions.
  return `SELECT ${RESULT_COLUMNS}
    FROM matrix_events AS c CROSS JOIN matrix_events AS m
    WHERE c.event_id = @event_id AND ${CANDIDATE_WHERE}
      AND c.stream_seq = (${finalCandidateSequenceSql()})
      AND m.stream_seq = (${completionSequenceSql()}) LIMIT 1`;
}

function withReadSnapshot(db, read) {
  return db.inTransaction ? read() : db.transaction(read).deferred();
}

function targetFromRow(row, hostSessionId) {
  if (!row) return null;
  const candidate = exactCandidate(row, hostSessionId);
  const completion = exactCompletion(row, hostSessionId);
  if (!candidate.accepted || !completion.accepted ||
      completion.release.successful !== true ||
      candidate.candidate.providerTurnId !== completion.release.providerTurnId) return null;
  return {
    event_id: row.event_id,
    routec_stream_seq: row.stream_seq,
    origin_server_ts: Number.isFinite(row.origin_server_ts) ? row.origin_server_ts : null,
    provider_turn_id: candidate.candidate.providerTurnId,
  };
}

function readLatestTarget(db, { roomId, hostSessionId, anchorSeq, capabilities, trace }) {
  const indexed = capabilities.completion;
  recordLookupExecution(trace, indexed ? "indexed" : "unindexed");
  // The completion partial index is empty when a room has no successful turn.
  // Check that fact before walking a long unfinished candidate tail.
  if (indexed && !hasSuccessfulCompletion(db, roomId, trace)) return null;
  let row = db.prepare(indexed
    ? indexedSelectorSql("previous", { latest: true }) : recentBatchLatestSql())
    .get({ room_id: roomId, anchor_seq: anchorSeq });
  if (!indexed && row) {
    const correction = db.prepare(earlierCompletionCorrectionSql()).get({
      room_id: roomId,
      anchor_seq: anchorSeq,
      floor_seq: row.stream_seq,
    });
    if (correction) row = correction;
  }
  if (!indexed && !row) {
    row = db.prepare(batchLatestSql()).get({
      room_id: roomId,
      anchor_seq: anchorSeq,
    });
  }
  if (!row) return null;
  const target = targetFromRow(row, hostSessionId);
  if (target) return target;
  // A rejected last raw candidate cannot authorize an earlier output of the
  // same turn. Restart the original final-group selector at the ORIGINAL
  // checkpoint, within the same snapshot (U4b.1/C5).
  if (!indexed) {
    const grouped = db.prepare(batchFinalsLatestSql()).get({
      room_id: roomId,
      anchor_seq: anchorSeq,
    });
    const groupedTarget = targetFromRow(grouped, hostSessionId);
    if (groupedTarget) return groupedTarget;
  }
  return readDirectionalTarget(db, {
    roomId, hostSessionId, anchorSeq, direction: "previous", capabilities: null, trace,
  });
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
  const capabilities = readCompletedTurnNavigationIndexCapabilities(db);
  const row = db.prepare(capabilities.candidate && capabilities.completion
    ? exactTargetSql()
    : fallbackExactTargetSql()).get({
    room_id: roomId,
    event_id: eventId,
  });
  return targetFromRow(row, hostSessionId);
}

export function readLatestCompletedTurnFinalMessageFromSQLite(db, { roomId, hostSessionId, readContext = null }) {
  if (!roomId || !hostSessionId) {
    assertSchemaCompatible(db);
    if (readContext !== null) assertRouteCMatrixSQLiteRoomReadContext(db, roomId, readContext);
    return null;
  }
  const read = (context) => {
    assertRouteCMatrixSQLiteRoomReadContext(db, roomId, context);
    const capabilities = readCompletedTurnNavigationIndexCapabilities(db);
    return readLatestTarget(db, {
      roomId, hostSessionId, capabilities,
      anchorSeq: readRouteCMatrixSQLiteLatestTimelineSeq(db, { roomId, readContext: context }) + 1,
    });
  };
  return readContext === null
    ? withRouteCMatrixSQLiteRoomReadContext(db, { roomId }, read)
    : read(readContext);
}

// Retained-data diagnostics use the exact production selector builders and
// predicates, but keep timing and EXPLAIN work outside normal request paths.
// This helper neither changes selector behavior nor stores results.
export function profileLatestCompletedTurnFinalMessageForTest(
  db,
  { roomId, hostSessionId }
) {
  if (!roomId || !hostSessionId) {
    throw new Error("Completed-turn latest profile requires room and Host session identity");
  }
  return withRouteCMatrixSQLiteRoomReadContext(db, { roomId }, (readContext) => {
    const stages = {};
    const measure = (name, run) => {
      const started = performance.now();
      const value = run();
      stages[name] = Number((performance.now() - started).toFixed(3));
      return value;
    };
    const capabilities = measure("capabilities_ms", () =>
      readCompletedTurnNavigationIndexCapabilities(db)
    );
    const anchorSeq = measure("checkpoint_ms", () =>
      readRouteCMatrixSQLiteLatestTimelineSeq(db, { roomId, readContext }) + 1
    );
    const indexed = capabilities.completion;
    const hasSuccessfulTurns = indexed
      ? measure("successful_completion_probe_ms", () =>
          hasSuccessfulCompletion(db, roomId)
        )
      : null;
    const sql = indexed
      ? indexedSelectorSql("previous", { latest: true })
      : recentBatchLatestSql();
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all({
      room_id: roomId,
      anchor_seq: anchorSeq,
    });
    let row = hasSuccessfulTurns === false
      ? null
      : measure("latest_selector_ms", () =>
          db.prepare(sql).get({ room_id: roomId, anchor_seq: anchorSeq })
        );
    let correctionPlan = [];
    if (!indexed && row) {
      const correctionSql = earlierCompletionCorrectionSql();
      correctionPlan = db.prepare(`EXPLAIN QUERY PLAN ${correctionSql}`).all({
        room_id: roomId,
        anchor_seq: anchorSeq,
        floor_seq: row.stream_seq,
      });
      const correction = measure("earlier_completion_correction_ms", () =>
        db.prepare(correctionSql).get({
          room_id: roomId,
          anchor_seq: anchorSeq,
          floor_seq: row.stream_seq,
        })
      );
      if (correction) row = correction;
    }
    let fallbackPlan = [];
    if (!indexed && !row) {
      const fallbackSql = batchLatestSql();
      fallbackPlan = db.prepare(`EXPLAIN QUERY PLAN ${fallbackSql}`).all({
        room_id: roomId,
        anchor_seq: anchorSeq,
      });
      row = measure("full_fallback_ms", () =>
        db.prepare(fallbackSql).get({ room_id: roomId, anchor_seq: anchorSeq })
      );
    }
    const target = measure("result_validation_ms", () =>
      targetFromRow(row, hostSessionId)
    );
    const productionStarted = performance.now();
    const productionResult = readLatestTarget(db, {
      roomId,
      hostSessionId,
      anchorSeq,
      capabilities,
      trace: null,
    });
    const productionTotalMs = Number(
      (performance.now() - productionStarted).toFixed(3)
    );
    return {
      room_id: roomId,
      host_session_id: hostSessionId,
      capabilities,
      selector: indexed ? "indexed_latest" : "unindexed_recent_then_full_fallback",
      stages,
      production_total_ms: productionTotalMs,
      selector_target_accepted: target !== null,
      production_event_id: productionResult?.event_id || null,
      profiled_event_id: target?.event_id || null,
      result_parity:
        (productionResult?.event_id || null) === (target?.event_id || null),
      explain_query_plan: plan,
      correction_explain_query_plan: correctionPlan,
      fallback_explain_query_plan: fallbackPlan,
    };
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

function readNeighborsInSnapshot(
  db,
  { roomId, hostSessionId, anchorEventId = null, anchorPosition = null, readContext = null }
) {
  if (readContext !== null) assertRouteCMatrixSQLiteRoomReadContext(db, roomId, readContext);
  else assertSchemaCompatible(db);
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

  const capabilities = readCompletedTurnNavigationIndexCapabilities(db);
  const trace = { indexed: false, unindexed: false };
  const hasSuccessfulTurns = !capabilities.completion ||
    hasSuccessfulCompletion(db, roomId, trace);
  // Event anchors with either formal neighbor need neither a latest lookup
  // nor a latest checkpoint. Latest-position navigation reuses its one result.
  const latestSeq = anchor ? null : readRouteCMatrixSQLiteLatestTimelineSeq(db, { roomId, readContext });
  const anchorSeq = anchor?.stream_seq ?? latestSeq + 1;
  const previous = !hasSuccessfulTurns
    ? null
    : anchor
    ? readDirectionalTarget(db, { roomId, hostSessionId, anchorSeq, direction: "previous", capabilities, trace })
    : readLatestTarget(db, { roomId, hostSessionId, anchorSeq, capabilities, trace });
  const next = hasSuccessfulTurns && anchor
    ? readDirectionalTarget(db, { roomId, hostSessionId, anchorSeq, direction: "next", capabilities, trace })
    : null;
  const noCompletedTurns = !hasSuccessfulTurns ? true : previous || next ? false : anchor
    ? readLatestTarget(db, {
        roomId,
        hostSessionId,
        capabilities,
        trace,
        anchorSeq: readRouteCMatrixSQLiteLatestTimelineSeq(db, { roomId, readContext }) + 1,
      }) === null
    : true;
  const navigationIndexNames = [
    ...(capabilities.candidate ? [MATRIX_COMPLETED_TURN_CANDIDATE_INDEX] : []),
    ...(capabilities.completion ? [MATRIX_COMPLETED_TURN_COMPLETION_INDEX] : []),
  ];
  const usedFallback = trace.unindexed;

  return buildCompletedMessageNeighborsResponse({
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
      schema_version: COMPLETED_MESSAGE_NEIGHBOR_SCHEMA_VERSION,
      lookup_source: !usedFallback
        ? "routec_matrix_events_completed_turn_expression_indexes"
        : "routec_matrix_events_completed_turn_sql",
      lookup_strategy: !usedFallback
        ? "indexed_completed_turn_final_message"
        : "unindexed_completed_turn_final_message",
      order_by: "final_candidate_stream_seq",
      candidate_predicate: "complete_message_notification_candidate",
      completion_predicate: "complete_message_notification_completion",
      navigation_index_version: navigationIndexNames.length > 0
        ? MATRIX_COMPLETED_TURN_NAVIGATION_INDEX_VERSION
        : null,
      navigation_index_names: navigationIndexNames,
      raw_event_scan_limit: null,
      raw_event_payload_returned: false,
      message_body_returned: false,
    },
  });
}

export function readCompletedTurnFinalMessageNeighborsFromSQLite(db, options) {
  if (!options.roomId || !options.hostSessionId) {
    return withReadSnapshot(db, () => readNeighborsInSnapshot(db, options));
  }
  return withRouteCMatrixSQLiteRoomReadContext(db, { roomId: options.roomId },
    (readContext) => readNeighborsInSnapshot(db, { ...options, readContext }));
}

export function explainCompletedTurnFinalMessageSelectorForTest(
  db,
  { roomId, anchorSeq, direction }
) {
  assertSchemaCompatible(db);
  const capabilities = readCompletedTurnNavigationIndexCapabilities(db);
  const sql = capabilities.candidate && capabilities.completion
    ? indexedSelectorSql(direction) : fallbackSelectorSql(direction);
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all({ room_id: roomId, anchor_seq: anchorSeq });
}
