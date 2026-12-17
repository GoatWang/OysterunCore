import { randomUUID } from "node:crypto";

import {
  projectP203CallbackCandidate,
  projectP203CallbackCompletion,
} from "./completed-turn-navigation.mjs";

export const CALLBACK_STATES = Object.freeze([
  "waiting_target",
  "result_ready",
  "source_queued",
  "delivered",
  "cancelled",
  "dropped_source_stopped",
  "failed",
]);
export const CALLBACK_TARGET_OUTCOMES = Object.freeze([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "completed_without_message",
  "delivery_failed_before_start",
]);
export const CALLBACK_DELIVERY_KINDS = Object.freeze([
  "cross_session",
  "callback_result",
]);

const CALLBACK_STATE_SET = new Set(CALLBACK_STATES);
const CALLBACK_OUTCOME_SET = new Set(CALLBACK_TARGET_OUTCOMES);
const FORGED_IDENTITY_FIELDS = Object.freeze([
  "source_session_id",
  "source_session_name",
  "sourceSessionId",
  "sourceSessionName",
  "nickname",
  "message_id",
  "callback_id",
  "callback_result_message_id",
  "reply_to_message_id",
  "original_request_matrix_event_id",
]);
const TERMINAL_STATES = new Set([
  "delivered",
  "cancelled",
  "dropped_source_stopped",
  "failed",
]);

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function requireText(record, field) {
  if (!text(record?.[field])) {
    throw new Error(`P203 callback record requires ${field}`);
  }
}

function sourceName(session) {
  return (
    text(session?.sessionName) ||
    text(session?.name) ||
    text(session?.displayName) ||
    text(session?.display_name)
  );
}

export function classifyCallbackApplicability({
  auth,
  targetSession,
  deliveryKind,
  noCallback = false,
} = {}) {
  if (noCallback === true) {
    return {
      callback_requested: false,
      reason: "callback_explicitly_disabled",
    };
  }
  if (auth?.mode === "dashboard") {
    return { callback_requested: false, reason: "dashboard" };
  }
  if (auth?.mode === "external_operator") {
    return { callback_requested: false, reason: "external_operator" };
  }
  if (
    auth?.mode !== "runtime_capability" ||
    auth?.grant?.grant_kind !== "live_session" ||
    auth?.scope !== "session:send" ||
    !auth?.actorSession?.alive ||
    !text(auth?.grant?.token_hash) ||
    text(auth?.actorSession?.runtimeCapabilityGrant?.token_hash) !==
      text(auth?.grant?.token_hash)
  ) {
    return { callback_requested: false, reason: "unauthenticated_live_session" };
  }
  const sourceId = text(auth.actorSession.id);
  const targetId = text(targetSession?.id);
  if (!targetId || !targetSession?.alive) {
    return { callback_requested: false, reason: "target_not_live" };
  }
  if (sourceId === targetId) {
    return { callback_requested: false, reason: "same_session" };
  }
  const exclusions = new Set([
    "callback_result",
    "loop",
    "scheduler",
    "telegram",
    "local_skill",
    "host_internal",
  ]);
  if (exclusions.has(deliveryKind)) {
    return { callback_requested: false, reason: deliveryKind };
  }
  if (deliveryKind !== "cross_session") {
    return { callback_requested: false, reason: "not_cross_session" };
  }
  return { callback_requested: true, reason: "eligible_cross_session_send" };
}

export function createCallbackRequest(
  {
    auth,
    targetSession,
    messageId,
    originalRequestMatrixEventId,
    deliveryKind = "cross_session",
    callerPayload = {},
  } = {},
  { idFactory = randomUUID } = {}
) {
  for (const field of FORGED_IDENTITY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(callerPayload, field)) {
      throw new Error(`Caller-supplied callback identity is forbidden: ${field}`);
    }
  }
  const applicability = classifyCallbackApplicability({
    auth,
    targetSession,
    deliveryKind,
  });
  if (!applicability.callback_requested) {
    throw new Error(
      `P203 callback requires a current live-Session runtime capability: ${applicability.reason}`
    );
  }
  const callbackId = text(idFactory());
  if (!callbackId) throw new Error("Host callback ID factory returned no identity");
  const record = {
    callback_id: callbackId,
    callback_result_message_id: null,
    callback_request_idempotency_key: [
      text(auth.actorSession.id),
      text(targetSession.id),
      text(messageId),
      text(originalRequestMatrixEventId),
    ].join(":"),
    reply_to_message_id: text(messageId),
    original_request_matrix_event_id: text(originalRequestMatrixEventId),
    source_session_id: text(auth.actorSession.id),
    source_session_name: sourceName(auth.actorSession),
    target_session_id: text(targetSession.id),
    target_session_name: sourceName(targetSession),
    target_provider_turn_id: null,
    target_completion_event_id: null,
    target_result_event_id: null,
    target_delivery_failure_receipt_id: null,
    source_provider_turn_id: null,
    callback_state: "waiting_target",
    target_outcome: null,
    delivery_kind: deliveryKind,
    callback_requested: true,
    result_body: null,
    failure_summary: null,
  };
  return validateCallbackRecord(record);
}

export function validateCallbackRecord(record) {
  for (const field of [
    "callback_id",
    "callback_request_idempotency_key",
    "reply_to_message_id",
    "original_request_matrix_event_id",
    "source_session_id",
    "source_session_name",
    "target_session_id",
    "target_session_name",
  ]) {
    requireText(record, field);
  }
  if (record.source_session_id === record.target_session_id) {
    throw new Error("P203 callback source and target Session IDs must differ");
  }
  if (!CALLBACK_STATE_SET.has(record.callback_state)) {
    throw new Error(`Unsupported callback_state: ${record.callback_state}`);
  }
  if (
    record.target_outcome !== null &&
    !CALLBACK_OUTCOME_SET.has(record.target_outcome)
  ) {
    throw new Error(`Unsupported target_outcome: ${record.target_outcome}`);
  }
  if (record.callback_id === record.reply_to_message_id) {
    throw new Error("callback_id and reply_to_message_id must be distinct");
  }
  if (
    text(record.callback_result_message_id) &&
    [record.callback_id, record.reply_to_message_id].includes(
      record.callback_result_message_id
    )
  ) {
    throw new Error("callback_result_message_id must be a distinct identity");
  }
  if (["result_ready", "source_queued", "delivered", "dropped_source_stopped"].includes(record.callback_state)) {
    if (!CALLBACK_OUTCOME_SET.has(record.target_outcome)) {
      throw new Error(`${record.callback_state} requires target_outcome`);
    }
    if (record.target_outcome === "delivery_failed_before_start") {
      requireText(record, "target_delivery_failure_receipt_id");
    } else {
      requireText(record, "target_provider_turn_id");
      requireText(record, "target_completion_event_id");
    }
    if (record.target_outcome === "completed") {
      requireText(record, "target_result_event_id");
      if (typeof record.result_body !== "string" || !record.result_body) {
        throw new Error("completed callback requires exact result_body");
      }
    }
  }
  if (["source_queued", "delivered"].includes(record.callback_state)) {
    requireText(record, "callback_result_message_id");
  }
  if (record.callback_state === "delivered") {
    requireText(record, "source_provider_turn_id");
  }
  if (record.callback_state === "failed") {
    requireText(record, "failure_classification");
  }
  return record;
}

class CallbackLifecycle {
  constructor(record) {
    this.record = { ...validateCallbackRecord({ ...record }) };
    this.candidateEventIds = new Set();
    this.completionEventIds = new Set();
    this.pendingCandidate = null;
    this.pendingCompletion = null;
  }

  bindTargetTurn(providerTurnId) {
    const normalized = text(providerTurnId);
    if (!normalized) throw new Error("target_provider_turn_id required");
    if (
      this.record.target_provider_turn_id &&
      this.record.target_provider_turn_id !== normalized
    ) {
      throw new Error("target_provider_turn_id is immutable");
    }
    this.record.target_provider_turn_id = normalized;
    return this;
  }

  observeCandidate(event) {
    if (TERMINAL_STATES.has(this.record.callback_state)) {
      return { disposition: "terminal_callback_ignored", record: this.record };
    }
    const eventId = text(event?.matrixEventId);
    if (eventId && this.candidateEventIds.has(eventId)) {
      return { disposition: "duplicate_candidate_ignored", record: this.record };
    }
    const projected = projectP203CallbackCandidate(event, {
      targetSessionId: this.record.target_session_id,
      targetProviderTurnId: this.record.target_provider_turn_id,
    });
    if (!projected.accepted) {
      return { disposition: projected.disposition, record: this.record };
    }
    this.candidateEventIds.add(projected.candidate.matrixEventId);
    this.pendingCandidate = projected.candidate;
    if (this.pendingCompletion?.successful === true) {
      return this.#makeResultReady("completed");
    }
    return { disposition: "candidate_accepted", record: this.record };
  }

  observeCompletion(event) {
    if (TERMINAL_STATES.has(this.record.callback_state)) {
      return { disposition: "terminal_callback_ignored", record: this.record };
    }
    const eventId = text(event?.matrixEventId);
    if (eventId && this.completionEventIds.has(eventId)) {
      return { disposition: "duplicate_completion_ignored", record: this.record };
    }
    const projected = projectP203CallbackCompletion(event, {
      targetSessionId: this.record.target_session_id,
      targetProviderTurnId: this.record.target_provider_turn_id,
      targetMatrixRoomId: this.record.target_matrix_room_id,
    });
    if (!projected.accepted) {
      return { disposition: projected.disposition, record: this.record };
    }
    this.completionEventIds.add(projected.completion.matrixEventId);
    this.pendingCompletion = projected.completion;
    if (!projected.completion.successful) {
      // P435 Q1 B/Q2 A: a genuine failure becomes a bounded Complete message
      // with its source and reason. P281 still closes interruption and
      // cancellation silently.
      if (projected.completion.targetOutcome === "failed") {
        this.record.failure_summary = text(projected.completion.failureSummary);
        this.record.failure_classification = "target_turn_failed_notified";
        return this.#makeResultReady("failed");
      }
      this.record.target_outcome = projected.completion.targetOutcome;
      this.record.target_completion_event_id = projected.completion.matrixEventId;
      this.record.target_result_event_id = this.pendingCandidate?.matrixEventId || null;
      this.record.result_body = null;
      this.record.failure_classification = "target_turn_closed_without_message";
      this.record.delivery_winner = "callback_failure";
      this.record.terminal_disposition = "failed";
      this.record.callback_state = "failed";
      validateCallbackRecord(this.record);
      return { disposition: "target_turn_closed_without_message", record: this.record };
    }
    if (this.pendingCandidate) return this.#makeResultReady("completed");
    return { disposition: "completion_waiting_candidate", record: this.record };
  }

  finalizeCompletion() {
    if (TERMINAL_STATES.has(this.record.callback_state)) {
      return { disposition: "terminal_callback_ignored", record: this.record };
    }
    if (!this.pendingCompletion) {
      throw new Error("Cannot finalize without an exact target completion");
    }
    if (this.record.callback_state === "result_ready") {
      return { disposition: "duplicate_finalize_ignored", record: this.record };
    }
    if (this.pendingCompletion.successful && !this.pendingCandidate) {
      return this.#makeResultReady("completed_without_message");
    }
    return this.#makeResultReady(this.pendingCompletion.targetOutcome);
  }

  failBeforeTargetStart({ receiptId, summary = null } = {}) {
    if (this.record.callback_state !== "waiting_target") {
      return { disposition: "target_already_started", record: this.record };
    }
    this.record.target_delivery_failure_receipt_id = text(receiptId);
    this.record.failure_summary = text(summary) || null;
    this.record.target_outcome = "delivery_failed_before_start";
    this.record.callback_state = "result_ready";
    validateCallbackRecord(this.record);
    return { disposition: "result_ready", record: this.record };
  }

  markFailed({ classification } = {}) {
    if (TERMINAL_STATES.has(this.record.callback_state)) {
      return { disposition: "terminal_callback_ignored", record: this.record };
    }
    this.record.failure_classification = text(classification);
    this.record.callback_state = "failed";
    validateCallbackRecord(this.record);
    return { disposition: "failed", record: this.record };
  }

  cancel() {
    if (this.record.callback_state === "cancelled") {
      return { disposition: "already_cancelled", record: this.record };
    }
    if (this.record.callback_state === "delivered") {
      return { disposition: "already_delivered", record: this.record };
    }
    if (["dropped_source_stopped", "failed"].includes(this.record.callback_state)) {
      return { disposition: "already_started", record: this.record };
    }
    this.record.callback_state = "cancelled";
    validateCallbackRecord(this.record);
    return { disposition: "cancelled", record: this.record };
  }

  queueSource({ callbackResultMessageId } = {}) {
    if (this.record.callback_state === "cancelled") {
      return { disposition: "cancelled_no_delivery", record: this.record };
    }
    if (this.record.callback_state === "dropped_source_stopped") {
      return { disposition: "source_stopped_no_replay", record: this.record };
    }
    if (this.record.callback_state === "source_queued") {
      return { disposition: "duplicate_source_queue_ignored", record: this.record };
    }
    if (this.record.callback_state !== "result_ready") {
      throw new Error("Callback result is not ready for source queueing");
    }
    this.record.callback_result_message_id = text(callbackResultMessageId);
    this.record.callback_state = "source_queued";
    validateCallbackRecord(this.record);
    return { disposition: "source_queued", record: this.record };
  }

  markDelivered({ sourceProviderTurnId } = {}) {
    if (this.record.callback_state === "cancelled") {
      return { disposition: "cancelled_no_delivery", record: this.record };
    }
    if (this.record.callback_state === "delivered") {
      return { disposition: "duplicate_delivery_ignored", record: this.record };
    }
    if (this.record.callback_state !== "source_queued") {
      throw new Error("Callback source delivery was not queued");
    }
    this.record.source_provider_turn_id = text(sourceProviderTurnId);
    this.record.callback_state = "delivered";
    validateCallbackRecord(this.record);
    return { disposition: "delivered", record: this.record };
  }

  dropSourceStopped() {
    if (this.record.callback_state === "dropped_source_stopped") {
      return { disposition: "duplicate_source_drop_ignored", record: this.record };
    }
    if (TERMINAL_STATES.has(this.record.callback_state)) {
      return { disposition: "terminal_callback_ignored", record: this.record };
    }
    if (this.record.callback_state !== "result_ready") {
      throw new Error("Callback result is not ready for stopped-source drop");
    }
    this.record.callback_state = "dropped_source_stopped";
    validateCallbackRecord(this.record);
    return { disposition: "dropped_source_stopped", record: this.record };
  }

  #makeResultReady(outcome) {
    if (this.record.callback_state === "result_ready") {
      return { disposition: "duplicate_result_ignored", record: this.record };
    }
    this.record.target_outcome = outcome;
    this.record.target_completion_event_id =
      this.pendingCompletion?.matrixEventId || null;
    if (outcome === "completed") {
      this.record.target_result_event_id = this.pendingCandidate.matrixEventId;
      this.record.result_body = this.pendingCandidate.body;
    } else if (this.pendingCandidate) {
      this.record.target_result_event_id = this.pendingCandidate.matrixEventId;
    }
    this.record.callback_state = "result_ready";
    validateCallbackRecord(this.record);
    return { disposition: "result_ready", record: this.record };
  }
}

export function createCallbackLifecycle(record) {
  return new CallbackLifecycle(record);
}

export function createCallbackRecordStore(adapter) {
  for (const method of ["findByRequestKey", "insert", "update"]) {
    if (typeof adapter?.[method] !== "function") {
      throw new Error(`P203 callback store adapter requires ${method}`);
    }
  }
  return Object.freeze({
    create(record) {
      validateCallbackRecord(record);
      const existing = adapter.findByRequestKey(
        record.callback_request_idempotency_key
      );
      if (existing) {
        validateCallbackRecord(existing);
        return { created: false, disposition: "duplicate_request_ignored", record: existing };
      }
      adapter.insert({ ...record });
      return { created: true, disposition: "callback_created", record };
    },
    save(record) {
      validateCallbackRecord(record);
      adapter.update({ ...record });
      return record;
    },
  });
}
