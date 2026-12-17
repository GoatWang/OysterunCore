import { createHash } from "crypto";
import { getRouteCMatrixActorByUserId } from "./matrix-room-binding.mjs";
import {
  readRouteCMatrixRoomLatestPreviewCheckpoint,
  readRouteCMatrixRoomLatestPreviewCheckpoints,
  readRouteCMatrixRoomLatestPreviewRows,
  readRouteCMatrixRoomContext,
  readRouteCMatrixRoomMessages,
} from "./routec-matrix-storage-adapter.mjs";
import { OYSTERUN_SEMANTIC_NAMESPACE } from "./matrix-event-writer.mjs";

const DEFAULT_MATRIX_TRANSCRIPT_LIMIT = 20;
const MAX_MATRIX_TRANSCRIPT_LIMIT = 100;
const LAST_MESSAGE_PREVIEW_MAX_LENGTH = 80;
const LAST_MESSAGE_PREVIEW_MATRIX_PAGE_LIMIT = 20;
const MAX_MATRIX_TRANSCRIPT_CONTEXT_SIDE = 25;
const LAST_MESSAGE_PREVIEW_SKIPPED_MESSAGE_TYPES = new Set([
  "control_status",
  "runtime_error",
  "session_lifecycle",
  "transport_error",
]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matrixTranscriptHash(kind, value) {
  if (typeof value !== "string" || !value.trim()) return null;
  return createHash("sha256").update(`${kind}:${value}`).digest("hex");
}

function normalizeLimit(limit) {
  const numeric = Number(limit);
  if (!Number.isInteger(numeric) || numeric < 1)
    return DEFAULT_MATRIX_TRANSCRIPT_LIMIT;
  return Math.min(numeric, MAX_MATRIX_TRANSCRIPT_LIMIT);
}

function normalizeContextSideLimit(value, label) {
  const numeric = Number(value);
  if (
    !Number.isSafeInteger(numeric) ||
    numeric < 0 ||
    numeric > MAX_MATRIX_TRANSCRIPT_CONTEXT_SIDE
  ) {
    throw new Error(
      `${label} must be an integer from 0 to ${MAX_MATRIX_TRANSCRIPT_CONTEXT_SIDE}`
    );
  }
  return numeric;
}

function matrixContextProjectionError(message) {
  return Object.assign(new Error(message), {
    code: "MATRIX_CONTEXT_PROJECTION_INVALID",
  });
}

function assertExactContextProjection({
  context,
  eventId,
  beforeLimit,
  afterLimit,
}) {
  if (
    !isObject(context) ||
    !isObject(context.event) ||
    context.event.event_id !== eventId ||
    !Array.isArray(context.events_before) ||
    !Array.isArray(context.events_after)
  ) {
    throw matrixContextProjectionError(
      "Matrix exact context response does not preserve the requested target identity"
    );
  }
  if (
    context.events_before.length > beforeLimit ||
    context.events_after.length > afterLimit
  ) {
    throw matrixContextProjectionError(
      "Matrix exact context response exceeds the requested bounded window"
    );
  }
  const allEventIds = [
    ...context.events_before.map((event) => event?.event_id),
    context.event.event_id,
    ...context.events_after.map((event) => event?.event_id),
  ];
  if (allEventIds.filter((candidate) => candidate === eventId).length !== 1) {
    throw matrixContextProjectionError(
      "Matrix exact context response must contain the target exactly once"
    );
  }
}

function eventStreamSeq(event, fallbackSeq) {
  const candidates = [
    event?.unsigned?.routec_stream_seq,
    event?.routec_stream_seq,
    fallbackSeq,
  ];
  for (const candidate of candidates) {
    const numeric = Number(candidate);
    if (Number.isSafeInteger(numeric) && numeric >= 1) return numeric;
  }
  return fallbackSeq;
}

function semanticPayload(content) {
  const semantic = content[OYSTERUN_SEMANTIC_NAMESPACE];
  return isObject(semantic) ? semantic : {};
}

function matrixContent(event) {
  return isObject(event?.content) ? event.content : {};
}

function messageRole(semanticType, actor) {
  if (semanticType === "message.user" || actor?.actor_kind === "human") {
    return "user";
  }
  if (
    semanticType === "tool.call" ||
    semanticType === "tool.update" ||
    semanticType === "tool.output" ||
    semanticType === "tool.result" ||
    semanticType === "tool.failure" ||
    actor?.actor_kind === "tool"
  ) {
    return "tool";
  }
  if (
    semanticType === "control.request" ||
    semanticType === "control.outcome" ||
    semanticType === "control.cancel.outcome" ||
    semanticType === "runtime.error" ||
    semanticType === "session_lifecycle" ||
    semanticType === "outbox.delivery" ||
    actor?.actor_kind === "control" ||
    actor?.actor_kind === "host"
  ) {
    return "control-status";
  }
  return "assistant";
}

function messageType(semanticType) {
  if (semanticType === "runtime.error") return "runtime_error";
  if (semanticType === "session_lifecycle") return "session_lifecycle";
  if (semanticType?.startsWith("tool.")) return "tool";
  if (semanticType?.startsWith("control.")) return "control_status";
  return "message";
}

function eventCreatedAt(event) {
  const ts = Number(event?.origin_server_ts);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return new Date(ts).toISOString();
}

function bodyForEvent(content, semanticType) {
  const body = typeof content.body === "string" ? content.body.trim() : "";
  if (body) return body;
  const filename =
    typeof content.filename === "string" ? content.filename.trim() : "";
  if (filename) return filename;
  if (
    semanticType === "runtime.error" ||
    semanticType === "session_lifecycle" ||
    semanticType === "outbox.delivery" ||
    semanticType?.startsWith("tool.") ||
    semanticType?.startsWith("control.")
  ) {
    return semanticType;
  }
  return "";
}

function semanticString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function semanticBoolean(value) {
  return typeof value === "boolean" ? value : null;
}

function semanticNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function hasAttachment(content) {
  return Boolean(
    content?.url ||
      content?.file ||
      content?.info?.mimetype ||
      content?.msgtype === "m.image" ||
      content?.msgtype === "m.video" ||
      content?.msgtype === "m.file"
  );
}

function transcriptToolEvent({ semantic, semanticType, eventId }) {
  if (!semanticType?.startsWith("tool.")) return null;
  const isCall = semanticType === "tool.call";
  const isUpdate = semanticType === "tool.update";
  return {
    type: isCall ? "tool.call" : isUpdate ? "tool.update" : "tool.result",
    provider: semantic.provider_id || semantic.provider || null,
    call_id: semantic.tool_call_id || null,
    name: semantic.tool_name || null,
    input: isCall || isUpdate ? semantic.tool_input ?? null : null,
    content: isCall ? null : semantic.tool_content ?? semantic.body ?? null,
    is_error: semanticType === "tool.failure" || semantic.tool_is_error === true,
    session_id: semantic.host_session_id || null,
    matrix_room_id: semantic.matrix_room_id || null,
    matrix_event_id: eventId,
    detail_available:
      semantic.tool_detail_available === true ||
      semantic.detail_available === true,
    detail_storage_kind: semantic.tool_detail_storage_kind || null,
    tool_transfer_projection: semantic.tool_transfer_projection || null,
  };
}

function matrixEventToTranscriptMessage({ binding, event, index }) {
  const content = matrixContent(event);
  const semantic = semanticPayload(content);
  const semanticType =
    typeof semantic.semantic_type === "string" && semantic.semantic_type.trim()
      ? semantic.semantic_type.trim()
      : null;
  const actor = getRouteCMatrixActorByUserId(binding, event?.sender);
  const seq = eventStreamSeq(event, index + 1);
  const body = bodyForEvent(content, semanticType);
  const eventId = typeof event?.event_id === "string" ? event.event_id : null;
  const directToolEvents = Array.isArray(semantic.tool_events)
    ? semantic.tool_events
    : [];
  const projectedToolEvent = transcriptToolEvent({
    semantic,
    semanticType,
    eventId,
  });
  const linkAnnotations = Array.isArray(content.link_annotations)
    ? content.link_annotations
    : Array.isArray(semantic.link_annotations)
    ? semantic.link_annotations
    : [];
  return {
    id:
      semantic.message_id ||
      semantic.semantic_id ||
      matrixTranscriptHash("matrix_event_id", eventId) ||
      `matrix-transcript-${seq}`,
    seq,
    message_id: eventId,
    parent_message_id: semantic.parent_message_id || null,
    role: messageRole(semanticType, actor),
    content: body,
    text: body,
    tool_summary:
      typeof semantic.tool_summary === "string" ? semantic.tool_summary : null,
    tool_events:
      directToolEvents.length > 0
        ? directToolEvents
        : projectedToolEvent
        ? [projectedToolEvent]
        : [],
    tool_detail_available:
      semantic.tool_detail_available === true ||
      semantic.detail_available === true,
    tool_transfer_projection: semantic.tool_transfer_projection || null,
    link_annotations: linkAnnotations,
    message_type: messageType(semanticType),
    lifecycle: semanticString(semantic.lifecycle),
    semantic_lifecycle:
      semanticString(semantic.semantic_lifecycle) ||
      semanticString(semantic.lifecycle),
    turn_id:
      typeof semantic.turn_id === "string" && semantic.turn_id.trim()
        ? semantic.turn_id.trim()
        : null,
    source_user_event_id: semanticString(semantic.source_user_event_id),
    target_user_event_id: semanticString(semantic.target_user_event_id),
    provider_id:
      semanticString(semantic.provider_id) || semanticString(semantic.provider),
    provider:
      semanticString(semantic.provider) || semanticString(semantic.provider_id),
    provider_turn_id: semanticString(semantic.provider_turn_id),
    terminal_exec_id:
      semanticString(semantic.terminal_exec_id) ||
      semanticString(semantic.exec_id),
    provider_turn_id_kind: semanticString(semantic.provider_turn_id_kind),
    provider_runtime_event_index: semanticNumber(
      semantic.provider_runtime_event_index
    ),
    provider_completion_marker: semanticString(semantic.provider_completion_marker),
    provider_completion_state: semanticString(semantic.provider_completion_state),
    provider_completion_status: semanticString(semantic.provider_completion_status),
    provider_completion_success: semanticBoolean(semantic.provider_completion_success),
    provider_completion_turn_id: semanticString(semantic.provider_completion_turn_id),
    // P348: Claude's own turn / output that continues a turn while Claude's background work runs.
    ...(semantic.claude_initiated === true ? { claude_initiated: true } : {}),
    ...(semantic.claude_background_continuation === true ? { claude_background_continuation: true } : {}),
    // P360: the prompt sources of the tasks Claude's own turn reported.
    ...(Array.isArray(semantic.claude_task_source_user_event_ids) && semantic.claude_task_source_user_event_ids.length
      ? { claude_task_source_user_event_ids: semantic.claude_task_source_user_event_ids.map(String) }
      : {}),
    has_attachments: hasAttachment(content),
    attachments: [],
    media: Array.isArray(semantic.multi_media_attachments)
      ? semantic.multi_media_attachments
      : [],
    created_at: eventCreatedAt(event),
    matrix_event_id: eventId,
    matrix_event_id_hash: matrixTranscriptHash("matrix_event_id", eventId),
    matrix_room_id_hash: matrixTranscriptHash(
      "matrix_room_id",
      binding.matrix_room_id
    ),
    semantic_type: semanticType,
    committed_transcript_truth: "matrix_room_timeline",
    host_db_transcript_product_truth: false,
    product_local_transcript_replay_shortcut_used: false,
  };
}

function transcriptProof(readResult) {
  return {
    committed_transcript_truth: "matrix_room_timeline",
    host_db_transcript_product_truth: false,
    product_local_transcript_replay_shortcut_used: false,
    host_owned_matrix_read_authority: true,
    host_owned_matrix_json_timeline_read: true,
    preview_read_only: true,
    ...(readResult.routec_messages_checkpoint_proof
      ? {
          routec_messages_checkpoint_proof:
            readResult.routec_messages_checkpoint_proof,
        }
      : {}),
  };
}

function formatLastMessagePreviewText(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.length > LAST_MESSAGE_PREVIEW_MAX_LENGTH
    ? `${trimmed.slice(0, LAST_MESSAGE_PREVIEW_MAX_LENGTH)}…`
    : trimmed;
}

function previewMessageFromRow(binding, row) {
  const semanticType = semanticString(row?.semantic_type);
  const actor = getRouteCMatrixActorByUserId(binding, row?.sender);
  const role = messageRole(semanticType, actor);
  const type = messageType(semanticType);
  const directBody = semanticString(row?.body);
  const filename = semanticString(row?.filename);
  const fallbackBody =
    semanticType === "runtime.error" ||
    semanticType === "session_lifecycle" ||
    semanticType === "outbox.delivery" ||
    semanticType?.startsWith("tool.") ||
    semanticType?.startsWith("control.")
      ? semanticType
      : null;
  return {
    role,
    message_type: type,
    content: directBody || filename || fallbackBody,
    tool_summary: semanticString(row?.tool_summary),
    text: directBody || filename || fallbackBody,
  };
}

export function readMatrixTranscriptPreviewCheckpoint({ binding, readContext = null }) {
  return readRouteCMatrixRoomLatestPreviewCheckpoint({ binding, readContext });
}

export function readMatrixTranscriptPreviewCheckpoints({ bindings }) {
  return readRouteCMatrixRoomLatestPreviewCheckpoints({ bindings });
}

export function readMatrixTranscriptLatestPreview({
  binding,
  readContext = null,
  limit = LAST_MESSAGE_PREVIEW_MATRIX_PAGE_LIMIT,
}) {
  const readResult = readRouteCMatrixRoomLatestPreviewRows({ binding, limit, readContext });
  const rows = Array.isArray(readResult.rows) ? readResult.rows : [];
  let preview = null;
  for (const row of rows) {
    const message = previewMessageFromRow(binding, row);
    if (
      LAST_MESSAGE_PREVIEW_SKIPPED_MESSAGE_TYPES.has(message.message_type) ||
      message.role === "control-status"
    ) {
      continue;
    }
    preview = formatLastMessagePreviewText(
      message.content || message.tool_summary || message.text,
    );
    if (preview) break;
  }
  return {
    last_message_preview: preview,
    latest_committed_seq: readResult.latest_committed_seq,
    dedicated_preview_query: true,
    full_transcript_pagination_used: false,
    room_aggregate_query_used: false,
    global_sequence_query_used: false,
  };
}

export function readMatrixTranscriptMessagesAfter({
  binding,
  afterSeq = 0,
  limit = DEFAULT_MATRIX_TRANSCRIPT_LIMIT,
  includeReadCheckpoint = false,
}) {
  const normalizedAfterSeq = Math.max(Number(afterSeq) || 0, 0);
  const normalizedLimit = normalizeLimit(limit);
  const readResult = readRouteCMatrixRoomMessages({
    binding,
    limit: normalizedLimit,
    direction: "f",
    fromSeq: normalizedAfterSeq + 1,
    requestedFromToken: `routec_s${normalizedAfterSeq + 1}`,
    toSeq: null,
    requestedToToken: null,
  });
  const messages = (Array.isArray(readResult.chunk) ? readResult.chunk : [])
    .map((event, index) =>
      matrixEventToTranscriptMessage({ binding, event, index })
    )
    .filter((message) => message.content || message.message_type !== "message");
  const currentLatestSeq = readRouteCMatrixRoomLatestPreviewCheckpoint({
    binding,
  }).latest_committed_seq;
  return {
    messages,
    ...(includeReadCheckpoint ? {
      // Advance over the bounded raw page even when empty message bodies are
      // omitted by projection. Live numeric-sync behavior remains unchanged.
      read_checkpoint_after_seq: readResult.chunk.length
        ? Math.max(...readResult.chunk.map((event, index) => eventStreamSeq(event, index + 1)))
        : normalizedAfterSeq,
    } : {}),
    sync: {
      after_seq: normalizedAfterSeq,
      next_after_seq:
        messages.length > 0
          ? Math.max(...messages.map((message) => message.seq))
          : normalizedAfterSeq,
      latest_seq: currentLatestSeq,
      returned: messages.length,
      has_more: readResult.has_more === true,
    },
    matrix_transcript_read: transcriptProof(readResult),
  };
}

export function readMatrixTranscriptContext({
  binding,
  eventId,
  before = 5,
  after = 5,
  readContext = readRouteCMatrixRoomContext,
}) {
  const beforeLimit = normalizeContextSideLimit(before, "before");
  const afterLimit = normalizeContextSideLimit(after, "after");
  const context = readContext({
    binding,
    eventId,
    beforeLimit,
    afterLimit,
  });
  if (!context) return null;
  assertExactContextProjection({
    context,
    eventId,
    beforeLimit,
    afterLimit,
  });
  const messagesBefore = context.events_before
    .slice()
    .reverse()
    .map((event, index) =>
      matrixEventToTranscriptMessage({ binding, event, index })
    );
  const targetMessage = matrixEventToTranscriptMessage({
    binding,
    event: context.event,
    index: messagesBefore.length,
  });
  const messagesAfter = context.events_after.map((event, index) =>
    matrixEventToTranscriptMessage({
      binding,
      event,
      index: messagesBefore.length + 1 + index,
    })
  );
  return {
    target_message: targetMessage,
    messages_before: messagesBefore,
    messages_after: messagesAfter,
    messages: [...messagesBefore, targetMessage, ...messagesAfter],
    context: {
      start: context.start,
      end: context.end,
      requested_before: beforeLimit,
      requested_after: afterLimit,
      returned_before: messagesBefore.length,
      returned_after: messagesAfter.length,
      window_complete_before: messagesBefore.length === beforeLimit,
      window_complete_after: messagesAfter.length === afterLimit,
      target_included_exactly_once: true,
      chronological: true,
      bounded_event_count: messagesBefore.length + 1 + messagesAfter.length,
      maximum_event_count: beforeLimit + 1 + afterLimit,
      host_owned_matrix_context: true,
      direct_event_lookup: true,
      sequential_page_scan_used: false,
      ...(context.routec_context_focus_proof
        ? { routec_context_focus_proof: context.routec_context_focus_proof }
        : {}),
    },
  };
}

export function readMatrixTranscriptRecentTail({
  binding,
  limit = DEFAULT_MATRIX_TRANSCRIPT_LIMIT,
}) {
  const normalizedLimit = normalizeLimit(limit);
  const readResult = readRouteCMatrixRoomMessages({
    binding,
    limit: normalizedLimit,
    direction: "b",
    fromSeq: null,
    requestedFromToken: null,
    toSeq: null,
    requestedToToken: null,
  });
  const tailEvents = Array.isArray(readResult.chunk) ? readResult.chunk : [];
  const latestCommittedSeq =
    tailEvents.length > 0
      ? Math.max(
          ...tailEvents.map((event, index) => eventStreamSeq(event, index + 1))
        )
      : 0;
  const newestFirst = tailEvents
    .map((event, index) =>
      matrixEventToTranscriptMessage({ binding, event, index })
    )
    .filter((message) => message.content || message.message_type !== "message");
  const messages = newestFirst.reverse();
  const returnedSeqs = messages.map((message) => message.seq);
  return {
    messages,
    recent: {
      limit: normalizedLimit,
      returned: messages.length,
      oldest_returned_seq:
        returnedSeqs.length > 0 ? Math.min(...returnedSeqs) : null,
      newest_returned_seq:
        returnedSeqs.length > 0 ? Math.max(...returnedSeqs) : null,
      latest_committed_seq: latestCommittedSeq,
      older_rows_exist: readResult.has_more === true,
      chronological: true,
      one_bounded_matrix_tail_read: true,
    },
    matrix_transcript_read: transcriptProof(readResult),
  };
}

export function readMatrixTranscriptPage({
  binding,
  limit = DEFAULT_MATRIX_TRANSCRIPT_LIMIT,
  before = null,
}) {
  const normalizedLimit = normalizeLimit(limit);
  const fromSeq = before?.seq ? Number(before.seq) : null;
  const readResult = readRouteCMatrixRoomMessages({
    binding,
    limit: normalizedLimit,
    direction: "b",
    fromSeq,
    requestedFromToken: fromSeq ? `routec_s${fromSeq}` : null,
    toSeq: null,
    requestedToToken: null,
  });
  const newestFirst = (
    Array.isArray(readResult.chunk) ? readResult.chunk : []
  )
    .map((event, index) =>
      matrixEventToTranscriptMessage({ binding, event, index })
    )
    .filter((message) => message.content || message.message_type !== "message");
  const messages = newestFirst.reverse();
  const oldestSeq =
    messages.length > 0
      ? Math.min(...messages.map((message) => message.seq))
      : null;
  const oldestMessage =
    oldestSeq === null
      ? null
      : messages.find((message) => message.seq === oldestSeq) || null;
  const hasMore = readResult.has_more === true;
  return {
    messages,
    page: {
      limit: normalizedLimit,
      next_before:
        hasMore && oldestMessage
          ? {
              created_at:
                oldestMessage.created_at || new Date(0).toISOString(),
              seq: oldestMessage.seq,
            }
          : null,
      has_more: hasMore,
    },
    matrix_transcript_read: transcriptProof(readResult),
  };
}

export function readMatrixTranscriptLatestCommittedSeq({ binding }) {
  const checkpoint = readRouteCMatrixRoomLatestPreviewCheckpoint({ binding });
  return {
    latest_committed_seq: checkpoint.latest_committed_seq,
    matrix_transcript_read: {
      committed_transcript_truth: "matrix_room_timeline",
      host_db_transcript_product_truth: false,
      product_local_transcript_replay_shortcut_used: false,
      host_owned_matrix_read_authority: true,
      host_owned_matrix_json_timeline_read: true,
      preview_read_only: true,
      dedicated_preview_query: true,
    },
  };
}
