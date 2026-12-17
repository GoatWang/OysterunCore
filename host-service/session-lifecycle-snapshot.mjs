import { createHash } from "crypto";

const ACTIONABLE_OUTBOX_STATES = new Set([
  "queued",
  "dispatching",
  "running",
  "failed",
  "ambiguous",
  "stalled",
]);

const DEFAULT_DIAGNOSTIC_LIMIT = 20;
const MAX_DIAGNOSTIC_LIMIT = 100;
const MAX_RETAINED_TERMINAL_OUTBOX_ROWS = 256;
const PRUNABLE_TERMINAL_OUTBOX_STATES = new Set([
  "completed",
  "interrupted",
  "canceled",
]);

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function serializeHotDelivery(delivery) {
  if (!delivery || typeof delivery !== "object") return null;
  const proof = delivery.host2_intake_proof;
  return {
    source_user_event_id: delivery.source_user_event_id || null,
    matrix_room_id: delivery.matrix_room_id || null,
    provider_delivery_claimed: delivery.provider_delivery_claimed === true,
    provider_delivery_attempted: delivery.provider_delivery_attempted === true,
    provider_delivery_state: delivery.provider_delivery_state || null,
    host2_intake_proof:
      proof && typeof proof === "object"
        ? {
            host2_intake_state: proof.host2_intake_state || null,
            agent_turn_started: proof.agent_turn_started === true,
            cancelable: proof.cancelable === true,
          }
        : null,
  };
}

export function serializeLifecycleOutboxEntry(
  message,
  { canonicalDeliveryState, canRetry, canSkip }
) {
  return {
    id: message.id,
    message_id: message.id,
    sequence: message.sequence,
    user_id: message.userId,
    nickname: message.nickname,
    text: message.rawText,
    state: message.state,
    delivery_state: canonicalDeliveryState(message.state),
    message_type: "message",
    text_entities: [],
    media: [],
    created_at: message.createdAt,
    completed_at: message.completedAt || null,
    canceled_at: message.canceledAt || null,
    can_cancel: message.state === "queued",
    can_retry: canRetry(message.state, message),
    can_skip: canSkip(message.state, message),
    ambiguity_reason: message.ambiguityReason || null,
    error: message.error || null,
    routec_matrix_delivery: serializeHotDelivery(
      message.routeCMatrixDelivery || null
    ),
  };
}

export function buildActionableOutboxSnapshot(
  outbox,
  { canonicalDeliveryState, canRetry, canSkip }
) {
  return (Array.isArray(outbox) ? outbox : [])
    .filter((message) => ACTIONABLE_OUTBOX_STATES.has(message?.state))
    .map((message) =>
      serializeLifecycleOutboxEntry(message, {
        canonicalDeliveryState,
        canRetry,
        canSkip,
      })
    );
}

export function buildSessionLifecycleRevision(payload) {
  const {
    latest_committed_seq: _latestCommittedSeq,
    matrix_transcript_read: _matrixTranscriptRead,
    ...lifecycleState
  } = payload || {};
  return createHash("sha256")
    .update(JSON.stringify(lifecycleState))
    .digest("hex")
    .slice(0, 24);
}

export function paginateOutboxDiagnostics(
  outbox,
  {
    limit = DEFAULT_DIAGNOSTIC_LIMIT,
    before = null,
    messageId = null,
    serialize,
  } = {}
) {
  const rows = Array.isArray(outbox) ? outbox : [];
  if (messageId) {
    const row = rows.find((entry) => entry?.id === messageId);
    return {
      items: row ? [serialize(row)] : [],
      has_more: false,
      next_before: null,
    };
  }

  const boundedLimit = Math.min(
    normalizePositiveInteger(limit, DEFAULT_DIAGNOSTIC_LIMIT),
    MAX_DIAGNOSTIC_LIMIT
  );
  const hasBefore = before !== null && before !== undefined && before !== "";
  const parsedBefore = hasBefore ? Number(before) : Number.NaN;
  const end =
    Number.isInteger(parsedBefore) && parsedBefore >= 0
      ? Math.min(parsedBefore, rows.length)
      : rows.length;
  const start = Math.max(0, end - boundedLimit);
  return {
    items: rows.slice(start, end).map(serialize),
    has_more: start > 0,
    next_before: start > 0 ? String(start) : null,
  };
}

export function pruneTerminalOutboxHistory(
  outbox,
  { maxRetained = MAX_RETAINED_TERMINAL_OUTBOX_ROWS } = {}
) {
  if (!Array.isArray(outbox)) return 0;
  const terminalIndexes = [];
  outbox.forEach((entry, index) => {
    if (PRUNABLE_TERMINAL_OUTBOX_STATES.has(entry?.state)) {
      terminalIndexes.push(index);
    }
  });
  const removeCount = Math.max(0, terminalIndexes.length - maxRetained);
  if (removeCount === 0) return 0;
  const removedIndexes = new Set(terminalIndexes.slice(0, removeCount));
  const retained = outbox.filter((_, index) => !removedIndexes.has(index));
  outbox.splice(0, outbox.length, ...retained);
  return removeCount;
}

export const SESSION_LIFECYCLE_DIAGNOSTIC_MAX_LIMIT =
  MAX_DIAGNOSTIC_LIMIT;
export const SESSION_LIFECYCLE_MAX_RETAINED_TERMINAL_OUTBOX_ROWS =
  MAX_RETAINED_TERMINAL_OUTBOX_ROWS;
