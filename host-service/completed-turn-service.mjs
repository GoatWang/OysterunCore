import {
  projectP203CallbackCandidate,
  projectP203CallbackCompletion,
} from "./completed-turn-navigation.mjs";
import {
  normalizeCommittedProviderOutputMatrixNotificationCandidate,
} from "./complete-message-notification-predicate.mjs";
import { assertSchemaCompatible } from "./routec-matrix-sqlite-store.mjs";

export const LOCAL_TURN_COMPLETION_SCHEMA = "local_turn_completion.v1";
export const MATRIX_COMPLETED_TURN_PROJECTION_KEY =
  "org.oysterun.completed_turn.v1";

const SEMANTIC_NAMESPACE = "org.oysterun.semantic.v1";
const CANDIDATE_TYPES = new Set([
  "message.assistant",
  "tool.result",
  "tool.failure",
  "thinking.reasoning",
]);

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function parseObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string") return {};
  const parsed = JSON.parse(value);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed
    : {};
}

function semanticOf(content) {
  return parseObject(content?.[SEMANTIC_NAMESPACE]);
}

function rowEvent(row, { completion = false, sessionDisplayName = "" } = {}) {
  const content = parseObject(row.content_json ?? row.content);
  const semantic = semanticOf(content);
  return {
    eventType: row.type,
    matrixEventId: row.event_id,
    matrixRoomId: row.room_id,
    hostSessionId: semantic.host_session_id,
    contentBody: typeof content.body === "string" ? content.body : "",
    contentDelta: content.delta === true,
    semanticPayload: semantic,
    sessionName: sessionDisplayName,
    completion,
  };
}

function turnIdForEvent(event) {
  const content = parseObject(event?.content ?? event?.content_json);
  const semantic = semanticOf(content);
  return (
    text(semantic.provider_turn_id) ||
    text(semantic.provider_completion_turn_id) ||
    text(semantic.target_turn_id)
  );
}

function terminalRows(db, { roomId, hostSessionId, providerTurnId }) {
  const completionRows = db
    .prepare(
      `SELECT event_id, room_id, type, semantic_type, stream_seq, content_json, unsigned_json
       FROM matrix_events
       WHERE room_id = @room_id AND is_state = 0 AND type = 'm.room.message'
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_turn_id') = @turn_id
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_marker') =
           'oysterun_provider_complete_message_notification_v1'
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_state') <> 'pending_turn_completion'
       ORDER BY stream_seq ASC`
    )
    .all({ room_id: roomId, turn_id: providerTurnId });
  const lifecycleRows = db
    .prepare(
      `SELECT event_id, room_id, type, semantic_type, stream_seq, content_json, unsigned_json
       FROM matrix_events INDEXED BY idx_matrix_events_room_type_seq
       WHERE room_id = @room_id AND is_state = 0 AND type = 'm.room.message'
         AND semantic_type = 'session_lifecycle'
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".semantic_type') = 'session_lifecycle'
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".host_session_id') = @host_session_id
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_state') = 'turn_failed'
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_turn_id') = @turn_id
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".target_turn_id') = @turn_id
       ORDER BY stream_seq ASC`
    )
    .all({
      room_id: roomId,
      host_session_id: hostSessionId,
      turn_id: providerTurnId,
    });
  return [...completionRows, ...lifecycleRows].sort(
    (left, right) => left.stream_seq - right.stream_seq
  );
}

function candidateRows(db, { roomId, providerTurnId }) {
  return db
    .prepare(
      `SELECT event_id, room_id, type, semantic_type, stream_seq, content_json, unsigned_json
       FROM matrix_events
       WHERE room_id = @room_id AND is_state = 0 AND type = 'm.room.message'
         AND semantic_type IN ('message.assistant', 'tool.result', 'tool.failure', 'thinking.reasoning')
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_turn_id') = @turn_id
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_marker') =
           'oysterun_provider_complete_message_notification_v1'
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_state') =
           'pending_turn_completion'
       ORDER BY stream_seq ASC`
    )
    .all({ room_id: roomId, turn_id: providerTurnId });
}

function rowsByTurns(db, { roomId, hostSessionId, providerTurnIds }) {
  const grouped = new Map(
    providerTurnIds.map((turnId) => [turnId, { candidates: [], terminals: [] }])
  );
  // Stay well below SQLite's variable limit while keeping read amplification
  // proportional to response pages, never to individual timeline events.
  for (let offset = 0; offset < providerTurnIds.length; offset += 400) {
    const chunk = providerTurnIds.slice(offset, offset + 400);
    const placeholders = chunk.map(() => "?").join(", ");
    const candidates = db.prepare(
      `SELECT event_id, room_id, type, semantic_type, stream_seq, content_json, unsigned_json
       FROM matrix_events
       WHERE room_id = ? AND is_state = 0 AND type = 'm.room.message'
         AND semantic_type IN ('message.assistant', 'tool.result', 'tool.failure', 'thinking.reasoning')
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_turn_id') IN (${placeholders})
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_marker') =
           'oysterun_provider_complete_message_notification_v1'
         AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_state') =
           'pending_turn_completion'
       ORDER BY stream_seq ASC`
    ).all(roomId, ...chunk);
    const terminals = db.prepare(
      `SELECT event_id, room_id, type, semantic_type, stream_seq, content_json, unsigned_json
       FROM matrix_events
       WHERE room_id = ? AND is_state = 0 AND type = 'm.room.message'
         AND (
           (
             json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_turn_id') IN (${placeholders})
             AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_marker') =
               'oysterun_provider_complete_message_notification_v1'
             AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_state') <>
               'pending_turn_completion'
           ) OR (
             semantic_type = 'session_lifecycle'
             AND json_extract(content_json, '$."org.oysterun.semantic.v1".semantic_type') = 'session_lifecycle'
             AND json_extract(content_json, '$."org.oysterun.semantic.v1".host_session_id') = ?
             AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_completion_state') = 'turn_failed'
             AND json_extract(content_json, '$."org.oysterun.semantic.v1".provider_turn_id') IN (${placeholders})
           )
         )
       ORDER BY stream_seq ASC`
    ).all(roomId, ...chunk, hostSessionId, ...chunk);
    for (const row of candidates) {
      const turnId = turnIdForEvent(row);
      if (grouped.has(turnId)) grouped.get(turnId).candidates.push(row);
    }
    for (const row of terminals) {
      const turnId = turnIdForEvent(row);
      if (grouped.has(turnId)) grouped.get(turnId).terminals.push(row);
    }
  }
  return grouped;
}

function chooseCandidate(
  rows,
  { hostSessionId, providerTurnId, callback, sessionDisplayName = "" }
) {
  let accepted = null;
  let rejectionReason = null;
  for (const row of rows) {
    const event = rowEvent(row, { sessionDisplayName });
    const result = callback
      ? projectP203CallbackCandidate(event, {
          targetSessionId: hostSessionId,
          targetProviderTurnId: providerTurnId,
        })
      : normalizeCommittedProviderOutputMatrixNotificationCandidate({
          ...event,
          requireNotificationTitle: true,
        });
    if (result.accepted) accepted = { row, value: result.candidate };
    else rejectionReason = result.reason || rejectionReason;
  }
  return { selection: accepted, rejectionReason };
}

export function resolveCanonicalSessionDisplayName(
  hostSessionId,
  { getSession } = {}
) {
  const expectedSessionId = text(hostSessionId);
  if (!expectedSessionId || typeof getSession !== "function") {
    return { resolved: false, reason: "session_display_name_unresolvable" };
  }
  let session;
  try {
    session = getSession(expectedSessionId);
  } catch {
    return { resolved: false, reason: "session_display_name_unresolvable" };
  }
  if (!session || text(session.id) !== expectedSessionId) {
    return { resolved: false, reason: "session_display_name_unresolvable" };
  }
  const displayName = text(session.sessionName);
  if (!displayName) {
    return { resolved: false, reason: "session_display_name_missing" };
  }
  return { resolved: true, reason: "resolved", displayName };
}

/**
 * Reconstruct one exact turn from committed Matrix truth. The page/query limit
 * is deliberately absent: the exact turn identity is the bound. SQL narrows
 * the candidate set; the existing production normalizers remain authoritative.
 */
function projectCompletedTurn({
  candidates,
  terminals,
  roomId,
  hostSessionId,
  providerTurnId,
  observation,
  sessionDisplayName = "",
  sessionDisplayNameReason = "session_display_name_unresolvable",
}) {
  const normalizedTerminals = terminals
    .map((row) => ({
      row,
      projected: projectP203CallbackCompletion(rowEvent(row, { completion: true }), {
        targetSessionId: hostSessionId,
        targetProviderTurnId: providerTurnId,
        targetMatrixRoomId: roomId,
      }),
    }))
    .filter(({ projected }) => projected.accepted);
  if (normalizedTerminals.length === 0) {
    return {
      schema: LOCAL_TURN_COMPLETION_SCHEMA,
      status: "waiting_terminal",
      identity: { host_session_id: hostSessionId, matrix_room_id: roomId, provider_turn_id: providerTurnId },
      evidence_gap: terminals.length > 0 ? "terminal_identity_or_shape_rejected" : null,
    };
  }

  const outcomes = [...new Set(normalizedTerminals.map(({ projected }) =>
    projected.completion.targetOutcome
  ))];
  const conflict = outcomes.length > 1;
  // Durable sequence chooses the proof deterministically. Historical readers
  // may still use a successful proof; new side effects fail closed on conflict.
  const chosen = normalizedTerminals.at(-1);
  const successful = normalizedTerminals.filter(
    ({ projected }) => projected.completion.successful === true
  );
  const historicalProof = successful.at(-1) || chosen;
  const notification = chooseCandidate(candidates, {
    hostSessionId,
    providerTurnId,
    callback: false,
    sessionDisplayName,
  });
  const callback = chooseCandidate(candidates, {
    hostSessionId,
    providerTurnId,
    callback: true,
  });
  const terminal = chosen.projected.completion;
  const historyTerminal = historicalProof.projected.completion;
  const successfulOutcome = historyTerminal.successful === true;
  const latestCandidateSeq = candidates.at(-1)?.stream_seq ?? null;
  const firstTerminalSeq = normalizedTerminals[0]?.row.stream_seq ?? null;
  const lateOutputInvariantViolation =
    Number.isSafeInteger(latestCandidateSeq) &&
    Number.isSafeInteger(firstTerminalSeq) &&
    latestCandidateSeq > firstTerminalSeq;
  const outcome = successfulOutcome
    ? callback.selection
      ? "completed"
      : "completed_without_message"
    : terminal.targetOutcome;

  return {
    schema: LOCAL_TURN_COMPLETION_SCHEMA,
    status: "terminal",
    identity: {
      host_session_id: hostSessionId,
      matrix_room_id: roomId,
      provider_turn_id: providerTurnId,
    },
    terminal: {
      completion_event_id: terminal.matrixEventId,
      completion_stream_seq: chosen.row.stream_seq,
      outcome,
      proof_kind: chosen.row.semantic_type === "session_lifecycle"
        ? "session_lifecycle_turn_failed"
        : "provider_completion_marker",
      successful: successfulOutcome,
      conflict,
      observed_outcomes: outcomes,
    },
    projections: {
      last_notifiable_output_event_id:
        successfulOutcome && notification.selection
          ? notification.selection.value.matrixEventId
          : null,
      last_assistant_output_event_id:
        successfulOutcome && callback.selection
          ? callback.selection.value.matrixEventId
          : null,
      notification_candidate:
        successfulOutcome && notification.selection
          ? notification.selection.value
          : null,
      callback_body:
        successfulOutcome && callback.selection ? callback.selection.value.body : null,
    },
    observation: {
      mode: observation === "live" ? "live" : "recovery",
      durable_read_checkpoint: Math.max(
        chosen.row.stream_seq,
        latestCandidateSeq || 0
      ),
      output_finalization_proof: "committed_terminal_after_writer_flush",
    },
    diagnostics: {
      candidate_row_count: candidates.length,
      terminal_row_count: terminals.length,
      accepted_terminal_count: normalizedTerminals.length,
      late_output_invariant_violation: lateOutputInvariantViolation,
      // Historical/imported rooms may preserve a candidate after its terminal
      // marker; a complete recovery snapshot can deterministically project it.
      // A live terminal callback cannot assume a later output is finalized.
      side_effect_eligible:
        !conflict && (observation !== "live" || !lateOutputInvariantViolation),
      notification_projection_reason: notification.selection
        ? "accepted"
        : sessionDisplayNameReason || notification.rejectionReason,
      notification_projection_source: "shared_completed_turn_service",
    },
  };
}

export function readCompletedTurnFromSQLite(
  db,
  {
    roomId,
    hostSessionId,
    providerTurnId,
    observation = "recovery",
    getSession,
  } = {}
) {
  assertSchemaCompatible(db);
  if (!text(roomId) || !text(hostSessionId) || !text(providerTurnId)) {
    throw new Error("Completed-turn read requires room, Host session, and provider turn identity");
  }
  const nameResolution = resolveCanonicalSessionDisplayName(hostSessionId, {
    getSession,
  });
  return projectCompletedTurn({
    candidates: candidateRows(db, { roomId, providerTurnId }),
    terminals: terminalRows(db, { roomId, hostSessionId, providerTurnId }),
    roomId,
    hostSessionId,
    providerTurnId,
    observation,
    sessionDisplayName: nameResolution.displayName || "",
    sessionDisplayNameReason: nameResolution.reason,
  });
}

export function decorateMatrixEventsWithCompletedTurnProjection(
  db,
  events,
  { roomId, hostSessionId, getSession } = {}
) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const turns = [...new Set(events.map(turnIdForEvent).filter(Boolean))];
  if (turns.length === 0) return events;
  assertSchemaCompatible(db);
  const rows = rowsByTurns(db, {
    roomId,
    hostSessionId,
    providerTurnIds: turns,
  });
  const nameResolution = resolveCanonicalSessionDisplayName(hostSessionId, {
    getSession,
  });
  const projections = new Map(
    turns.map((providerTurnId) => [
      providerTurnId,
      projectCompletedTurn({
        candidates: rows.get(providerTurnId)?.candidates || [],
        terminals: rows.get(providerTurnId)?.terminals || [],
        roomId,
        hostSessionId,
        providerTurnId,
        observation: "recovery",
        sessionDisplayName: nameResolution.displayName || "",
        sessionDisplayNameReason: nameResolution.reason,
      }),
    ])
  );
  return events.map((event) => {
    const turnId = turnIdForEvent(event);
    const completed = turnId ? projections.get(turnId) : null;
    if (!completed || completed.status !== "terminal") return event;
    return {
      ...event,
      unsigned: {
        ...(parseObject(event.unsigned)),
        [MATRIX_COMPLETED_TURN_PROJECTION_KEY]: {
          schema: LOCAL_TURN_COMPLETION_SCHEMA,
          provider_turn_id: turnId,
          outcome: completed.terminal.outcome,
          successful: completed.terminal.successful,
          completion_event_id: completed.terminal.completion_event_id,
          final_notifiable_event_id:
            completed.projections.last_notifiable_output_event_id,
          final_assistant_event_id:
            completed.projections.last_assistant_output_event_id,
          output_finalization_proof:
            completed.observation.output_finalization_proof,
          conflict: completed.terminal.conflict,
        },
      },
    };
  });
}

export function providerTurnIdsForMatrixEvents(events) {
  return [...new Set((events || []).map(turnIdForEvent).filter(Boolean))];
}

export function isCompletionCandidateSemanticType(value) {
  return CANDIDATE_TYPES.has(text(value));
}
