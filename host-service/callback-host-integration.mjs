import { CALLBACK_RESTART_PREFIX } from "./callback-provider-replay.mjs";
import { createHash, randomUUID } from "node:crypto";
import { appendTaskProviderLifecycleDiagnostic } from "./host-runtime-diagnostics.mjs";

import {
  classifyCallbackApplicability,
  createCallbackRequest,
} from "./callback-foundation.mjs";

export const MAX_SOURCE_RECOVERY_RECONCILES = 32;

const FORGED_FIELDS = Object.freeze([
  "source_session_id", "source_session_name", "sourceSessionId",
  "sourceSessionName", "message_id", "callback_id",
  "callback_result_message_id", "reply_to_message_id",
  "original_request_matrix_event_id",
]);

function required(value, label) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw new Error(`P203 callback requires ${label}`);
  return normalized;
}

function displayName(session) {
  return required(
    session?.sessionName || session?.name || session?.displayName || session?.display_name,
    "Session display-name snapshot"
  );
}

function assertNoForgedIdentity(payload) {
  for (const field of FORGED_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(payload || {}, field)) {
      throw new Error(`Caller-supplied or forged callback identity is forbidden: ${field}`);
    }
  }
}

function resultMessageId(callbackId) {
  const digest = createHash("sha256").update(`p203:${callbackId}`).digest("hex");
  return `p203_result_${digest.slice(0, 32)}`;
}

function safeResultBody(record) {
  if (record.target_outcome === "completed") return record.result_body;
  // P572: a target that refused the prompt before its turn started reports the provider's reason too.
  if (
    (record.target_outcome === "failed" || record.target_outcome === "delivery_failed_before_start") &&
    typeof record.failure_summary === "string" &&
    record.failure_summary.trim()
  ) {
    return record.failure_summary.trim();
  }
  return ({
    failed: "The target Session turn failed before producing a callback message.",
    interrupted: "The target Session turn was interrupted before producing a callback message.",
    cancelled: "The target Session turn was cancelled before producing a callback message.",
    completed_without_message: "The target Session completed without an assistant message.",
    delivery_failed_before_start: "The message could not start a target Session turn.",
  })[record.target_outcome] || "The callback did not produce an assistant message.";
}

export function formatCallbackSessionMessage({
  sourceSessionName, messageId, callbackRequested, callbackId = null, body,
} = {}) {
  const lines = [
    "[Oysterun Session message]",
    `From session: ${required(sourceSessionName, "source Session name")}`,
    `Message ID: ${required(messageId, "message ID")}`,
    `Callback requested: ${callbackRequested === true ? "yes" : "no"}`,
  ];
  if (callbackRequested === true) {
    lines.push(`Callback ID: ${required(callbackId, "callback ID")}`);
  }
  lines.push("---", required(body, "message body"));
  return lines.join("\n");
}

export function formatCallbackResultMessage({
  replyToMessageId, targetSessionName, callbackId, outcome, body,
} = {}) {
  return [
    "[Oysterun Complete message]",
    `This is the callback for message: ${required(replyToMessageId, "reply message ID")}`,
    `From session: ${required(targetSessionName, "target Session name")}`,
    `Callback ID: ${required(callbackId, "callback ID")}`,
    `Outcome: ${required(outcome, "target outcome")}`,
    "---",
    required(body, "callback result body"),
  ].join("\n");
}

export function createCallbackHostIntegration({
  store,
  getSession,
  getRoomId,
  commitMatrixMessage,
  deliverProvider,
  cancelProviderDelivery = null,
  reconcileProviderCancellation = null,
  reconcileProviderAcceptance = null,
  idFactory = () => randomUUID(),
} = {}) {
  for (const [name, value] of Object.entries({ getSession, getRoomId, commitMatrixMessage, deliverProvider })) {
    if (typeof value !== "function") throw new Error(`P203 Host integration requires ${name}`);
  }
  for (const method of [
    "create", "get", "getInternal", "list", "bindTargetTurn", "recover",
    "failBeforeTargetStart", "queueSource", "markDelivered", "cancel",
    "dropSourceStopped", "recordSourceLiveness", "reserveSourceDispatch", "markSourceProviderAccepted",
    "markSourceDispatchInvoked", "requestSourceCancellation", "scheduleRetry",
    "listPendingPage",
  ]) {
    if (typeof store?.[method] !== "function") {
      throw new Error(`P203 Host integration store requires ${method}`);
    }
  }

  function planSend({
    auth,
    targetSession,
    text,
    callbackRequested,
    deliveryKind = "cross_session",
    callerPayload = {},
  } = {}) {
    assertNoForgedIdentity(callerPayload);
    const eligibility = classifyCallbackApplicability({
      auth,
      targetSession,
      deliveryKind,
      noCallback: false,
    });
    const semanticOneWay =
      callbackRequested === false && eligibility.callback_requested === true;
    const callback = callbackRequested !== false && eligibility.callback_requested;
    const sourceSession = auth?.actorSession || null;
    return Object.freeze({
      auth,
      sourceSession,
      targetSession,
      text: required(text, "message body"),
      delivery_kind: deliveryKind,
      callback_requested: callback,
      callback_reason: semanticOneWay
        ? "callback_explicitly_disabled"
        : eligibility.reason,
      semantic_cross_session_delivery: callback || semanticOneWay,
      message_id: required(idFactory("message"), "Host message ID"),
      callback_id: callback ? required(idFactory("callback"), "Host callback ID") : null,
      source_session_id: sourceSession?.id || null,
      source_session_name: sourceSession ? displayName(sourceSession) : null,
      target_session_id: targetSession?.id || null,
      target_session_name: targetSession ? displayName(targetSession) : null,
    });
  }

  async function commitRequest(plan) {
    if (!plan?.semantic_cross_session_delivery) {
      return { callback_requested: false, callback_id: null, disposition: "ordinary_one_way_send" };
    }
    const correlation = {
      source_session_id: plan.source_session_id,
      source_session_name: plan.source_session_name,
      target_session_id: plan.target_session_id,
      target_session_name: plan.target_session_name,
      host_message_id: plan.message_id,
      callback_requested: plan.callback_requested === true,
    };
    if (plan.callback_requested === true) correlation.callback_id = plan.callback_id;
    const matrix = await commitMatrixMessage({
      session: plan.targetSession,
      text: plan.text,
      correlation,
      deliveryKind: "cross_session",
      messageId: plan.message_id,
    });
    const providerText = formatCallbackSessionMessage({
      sourceSessionName: plan.source_session_name,
      messageId: plan.message_id,
      callbackRequested: plan.callback_requested,
      callbackId: plan.callback_id,
      body: plan.text,
    });
    if (plan.callback_requested !== true) {
      const delivery = await deliverProvider({
        session: plan.targetSession,
        text: plan.text,
        providerText,
        correlation,
        messageId: plan.message_id,
        deliveryKind: "cross_session",
        serverEventId: matrix.event_id,
      });
      if (delivery?.delivered !== true) {
        throw new Error("target provider delivery did not start");
      }
      return {
        callback_requested: false,
        callback_id: null,
        disposition: "ordinary_one_way_send",
        matrix,
        delivery,
      };
    }
    const record = createCallbackRequest({
      auth: plan.auth,
      targetSession: plan.targetSession,
      messageId: plan.message_id,
      originalRequestMatrixEventId: matrix.event_id,
      deliveryKind: "cross_session",
    }, { idFactory: () => plan.callback_id });
    const created = store.create({
      ...record,
      source_matrix_room_id: required(getRoomId(plan.source_session_id), "source Matrix room ID"),
      target_matrix_room_id: required(matrix.matrix_room_id || getRoomId(plan.target_session_id), "target Matrix room ID"),
    });
    if (!created.created) return { ...created.record, matrix, disposition: created.disposition };
    let delivery;
    try {
      delivery = await deliverProvider({
        session: plan.targetSession,
        text: plan.text,
        providerText,
        correlation,
        messageId: plan.message_id,
        deliveryKind: "cross_session",
        serverEventId: matrix.event_id,
      });
      if (delivery?.delivered !== true) {
        throw new Error("target provider delivery did not start");
      }
    } catch (error) {
      const receiptId = `p203_prestart_${createHash("sha256")
        .update(`${plan.callback_id}:${error?.message || error}`)
        .digest("hex")
        .slice(0, 24)}`;
      const failed = await failBeforeTargetStart(plan.callback_id, { receiptId });
      return { ...failed, matrix, delivery: null };
    }
    return { ...created.record, matrix, delivery };
  }

  const dispatching = new Set();
  const dispatchedInRuntime = new WeakMap();
  const recoveryAttempts = new WeakMap();
  let hostShuttingDown = false;
  async function dispatchQueuedRecord(record) {
    if (dispatching.has(record.callback_id)) return store.getInternal(record.callback_id);
    dispatching.add(record.callback_id);
    try { return await dispatchQueuedRecordOnce(record); }
    finally { dispatching.delete(record.callback_id); }
  }

  async function dispatchQueuedRecordOnce(record) {
    if (!["source_queued", "delivered"].includes(record.callback_state)) return record;
    if (record.source_recovery_completed_at) return record;
    const sourceSession = getSession(record.source_session_id);
    if (!sourceSession?.alive) {
      const restoring = ["starting", "restoring", "restarting"].includes(
        sourceSession?._deliveryState
      );
      store.recordSourceLiveness(record.callback_id, {
        state: restoring ? "restoring" : "stopped",
        restoreTransactionId: sourceSession?._restoreTransactionId || null,
      });
      return restoring
        ? store.getInternal(record.callback_id)
        : store.dropSourceStopped(record.callback_id).record;
    }
    const messageId = record.callback_result_message_id;
    const body = safeResultBody(record);
    let providerText = formatCallbackResultMessage({
      replyToMessageId: record.reply_to_message_id, targetSessionName: record.target_session_name,
      callbackId: record.callback_id, outcome: record.target_outcome, body,
    });
    const resumingResend = record.source_resend_count === 1;
    if (resumingResend) {
      if (typeof reconcileProviderAcceptance !== "function") return record;
      if (dispatchedInRuntime.get(sourceSession)?.has(record.callback_id)) return record;
      providerText = record.source_resend_body;
    }
    let resendReserved = false;
    let acceptanceChecked = false;
    if (typeof reconcileProviderAcceptance === "function" &&
        !dispatchedInRuntime.get(sourceSession)?.has(record.callback_id) &&
        (resumingResend || ["dispatch_invoked", "provider_accepted", "turn_started"].includes(record.source_dispatch_state))) {
      // This is a recovery query, never a fresh/live dispatch guess. Unsupported
      // providers and incomplete histories fail closed, preserving the record.
      let attempts = recoveryAttempts.get(sourceSession);
      if (!attempts) { attempts = new Set(); recoveryAttempts.set(sourceSession, attempts); }
      const attemptKey = `${record.callback_id}:${record.source_resend_count}`;
      if (attempts.has(attemptKey) || attempts.size >= MAX_SOURCE_RECOVERY_RECONCILES) {
        return { ...record, recovery_disposition: "runtime_recovery_budget_or_attempt_exhausted" };
      }
      // Reserve before awaiting: concurrent callbacks and repeated ready/timer
      // reconciliation share one bounded budget for this provider runtime.
      attempts.add(attemptKey);
      const verdict = await reconcileProviderAcceptance({ sessionId: record.source_session_id,
        callbackId: record.callback_id, providerText });
      record = store.getInternal(record.callback_id);
      if (record.source_recovery_completed_at) return record;
      acceptanceChecked = true;
      if (verdict?.status === "accepted_completed") {
        return store.markSourceRecoveryCompleted(record.callback_id, {
          sourceProviderTurnId: record.source_provider_turn_id || verdict.turnId || `p376_replay_${record.callback_id}`,
        }).record;
      }
      if (verdict?.status === "accepted_unanswered") {
        if (resumingResend) return record; // The one marked resend was already accepted.
        const reservation = store.reserveSourceResend(record.callback_id, `${CALLBACK_RESTART_PREFIX}\n${providerText}`);
        if (reservation.disposition !== "resend_reserved") return reservation.record;
        record = reservation.record;
        providerText = record.source_resend_body;
        resendReserved = true;
      } else if (verdict?.status !== "not_accepted" || (record.callback_state === "delivered" && !resumingResend)) {
        return { ...record, recovery_disposition: verdict?.reason || "provider_acceptance_unknown" };
      } else if (resumingResend) {
        // Resume the same persisted resend only with proof it was never accepted.
        resendReserved = true;
      }
    }
    if (record.callback_state === "delivered" && !resendReserved) return record;
    const correlation = {
      source_session_id: record.target_session_id,
      source_session_name: record.target_session_name,
      target_session_id: record.source_session_id,
      target_session_name: record.source_session_name,
      callback_requested: false,
      callback_id: record.callback_id,
      callback_result_message_id: messageId,
      reply_to_message_id: record.reply_to_message_id,
      original_request_matrix_event_id: record.original_request_matrix_event_id,
      target_provider_turn_id: record.target_provider_turn_id || "delivery_failed_before_start",
      target_completion_event_id: record.target_completion_event_id,
      target_result_event_id: record.target_result_event_id,
      target_delivery_failure_receipt_id: record.target_delivery_failure_receipt_id,
      callback_state: "source_queued",
      target_outcome: record.target_outcome,
      // Only a prior uncertain invocation of this exact durable result needs
      // restored-page reconciliation; a first delivery works on a fresh thread.
      reconcile_provider_acceptance: !acceptanceChecked && ["dispatch_invoked", "provider_accepted"].includes(
        record.source_dispatch_state,
      ),
    };
    const dispatchToken = `p238_dispatch_${createHash("sha256")
      .update(`${record.callback_id}:${messageId}`)
      .digest("hex")
      .slice(0, 32)}`;
    const reserved = resendReserved ? { disposition: "resend_reserved" }
      : store.reserveSourceDispatch(record.callback_id, { dispatchToken });
    // Let a cancel request compete after durable reservation and before the
    // first provider-side effect. The following reread is the CAS winner.
    await new Promise((resolve) => setImmediate(resolve));
    const current = store.getInternal(record.callback_id);
    if (
      current.callback_state === "cancelled" ||
      current.source_dispatch_state === "cancelled"
    ) {
      return current;
    }
    if (
      !["intent_reserved", "dispatch_invoked", "provider_accepted", "resend_reserved"].includes(
        reserved.disposition
      )
    ) return current;
    // A busy source only accepts this into the Host-owned outbox. Keep the
    // durable intent cancelable/recoverable until the outbox actually claims
    // it for provider dispatch. An idle source can cross that boundary in the
    // synchronous delivery call below.
    const sourceWasBusy = Boolean(
      sourceSession.activeTurnId || sourceSession._activeOutboxMessageId
    );
    if (!sourceWasBusy && reserved.disposition === "intent_reserved") {
      const invoked = store.markSourceDispatchInvoked(record.callback_id, {
        dispatchToken,
      });
      if (invoked.disposition !== "dispatch_invoked") return invoked.record;
    }
    let runtimeDispatches = dispatchedInRuntime.get(sourceSession);
    if (!runtimeDispatches) { runtimeDispatches = new Set(); dispatchedInRuntime.set(sourceSession, runtimeDispatches); }
    runtimeDispatches.add(record.callback_id);
    const delivery = await deliverProvider({
      session: sourceSession,
      text: body,
      providerText,
      correlation,
      messageId,
      deliveryKind: "callback_result",
      serverEventId: record.callback_result_matrix_event_id,
    });
    if (
      sourceWasBusy &&
      (delivery?.provider_delivery_claimed === true ||
        delivery?.provider_delivery_attempted === true)
    ) {
      store.markSourceDispatchInvoked(record.callback_id, { dispatchToken });
    }
    if (delivery?.delivered !== true) {
      if (resendReserved) return store.getInternal(record.callback_id);
      const retryAt = new Date(Date.now() + 1_000).toISOString();
      return store.scheduleRetry(record.callback_id, {
        reason: delivery?.status || "provider_delivery_not_accepted",
        dueAt: retryAt,
        // `delivered !== true` is the Session manager's synchronous proof
        // that no provider enqueue/acceptance occurred, so this intent alone
        // is safe to release for a later bounded retry.
        releaseDispatch: true,
      }).record;
    }
    return store.getInternal(record.callback_id);
  }

  async function deliverReadyRecord(record) {
    if (record.callback_state === "dropped_source_stopped") {
      return { ...record, disposition: "source_stopped_no_replay" };
    }
    if (record.callback_state !== "result_ready") return record;
    const sourceSession = getSession(record.source_session_id);
    if (!sourceSession?.alive) {
      const restoring = ["starting", "restoring", "restarting"].includes(
        sourceSession?._deliveryState
      );
      store.recordSourceLiveness(record.callback_id, {
        state: restoring ? "restoring" : "stopped",
        restoreTransactionId: sourceSession?._restoreTransactionId || null,
      });
      return restoring
        ? store.getInternal(record.callback_id)
        : store.dropSourceStopped(record.callback_id).record;
    }
    store.recordSourceLiveness(record.callback_id, { state: "live" });
    const messageId = resultMessageId(record.callback_id);
    const body = safeResultBody(record);
    const correlation = {
      source_session_id: record.target_session_id,
      source_session_name: record.target_session_name,
      target_session_id: record.source_session_id,
      target_session_name: record.source_session_name,
      callback_requested: false,
      callback_id: record.callback_id,
      callback_result_message_id: messageId,
      reply_to_message_id: record.reply_to_message_id,
      original_request_matrix_event_id: record.original_request_matrix_event_id,
      target_provider_turn_id: record.target_provider_turn_id || "delivery_failed_before_start",
      target_completion_event_id: record.target_completion_event_id,
      target_result_event_id: record.target_result_event_id,
      target_delivery_failure_receipt_id: record.target_delivery_failure_receipt_id,
      callback_state: "source_queued",
      target_outcome: record.target_outcome,
    };
    const matrix = await commitMatrixMessage({
      session: sourceSession,
      text: body,
      correlation,
      deliveryKind: "callback_result",
      messageId,
    });
    const queued = store.queueSource(record.callback_id, {
      callbackResultMessageId: messageId,
      callbackResultMatrixEventId: matrix.event_id,
    });
    return queued.record.callback_state === "source_queued"
      ? dispatchQueuedRecord(queued.record)
      : queued.record;
  }

  async function reconcileCancellation(record) {
    if (
      record.callback_state !== "source_queued" ||
      record.source_dispatch_state !== "cancel_requested" ||
      typeof reconcileProviderCancellation !== "function"
    ) return record;
    const body = safeResultBody(record);
    const result = await reconcileProviderCancellation({
      sessionId: record.source_session_id,
      messageId: record.callback_result_message_id,
      providerText: formatCallbackResultMessage({
        replyToMessageId: record.reply_to_message_id,
        targetSessionName: record.target_session_name,
        callbackId: record.callback_id,
        outcome: record.target_outcome,
        body,
      }),
    });
    if (result?.status === "provider_turn_started" && result.provider_turn_id) {
      return store.markDelivered(record.callback_id, {
        sourceProviderTurnId: result.provider_turn_id,
      }).record;
    }
    if (result?.status === "pending_message_cancelled") {
      return store.cancel(record.callback_id).record;
    }
    return store.getInternal(record.callback_id);
  }

  async function observeTargetTruth(callbackId, options = {}) {
    const recovered = store.recover(callbackId, {
      finalizeSuccessfulWithoutMessage: options.finalizeSuccessfulWithoutMessage === true,
    });
    return recovered.record.callback_state === "result_ready"
      ? deliverReadyRecord(recovered.record)
      : recovered.record;
  }

  async function observePendingForTarget(targetSessionId, options = {}) {
    const results = [];
    const cutoff = new Date().toISOString();
    let cursor = null;
    do {
      const records = store.listPendingForTarget({
        targetSessionId,
        limit: 100,
        cutoff,
        cursor,
      });
      for (const record of records) {
        results.push(await observeTargetTruth(record.callback_id, options));
      }
      const last = records.at(-1);
      cursor = records.length === 100 && last
        ? { updated_at: last.updated_at, callback_id: last.callback_id }
        : null;
      if (cursor) await new Promise((resolve) => setImmediate(resolve));
    } while (cursor);
    return results;
  }

  async function reconcilePending({ pageSize = 100, cutoff = new Date().toISOString() } = {}) {
    const considered = [];
    const failures = [];
    let cursor = null;
    do {
      const records = store.listPendingPage({
        limit: pageSize,
        cutoff,
        cursor,
        dueAt: new Date().toISOString(),
      });
      for (const record of records) {
        considered.push(record.callback_id);
        try {
          if (record.callback_state === "waiting_target") {
            await observeTargetTruth(record.callback_id, {
              finalizeSuccessfulWithoutMessage: true,
            });
          } else if (record.callback_state === "result_ready") {
            await deliverReadyRecord(record);
          } else if (
            record.callback_state === "source_queued" &&
            record.source_dispatch_state === "cancel_requested"
          ) {
            await reconcileCancellation(record);
          } else if (
            record.callback_state === "source_queued" &&
            [
              "not_scheduled",
              "intent_reserved",
              "dispatch_invoked",
              "provider_accepted",
            ].includes(record.source_dispatch_state)
          ) {
            // Re-enter through the deterministic Matrix result identity. The
            // provider adapter reconciles an uncertain prior invocation with
            // its authoritative restored turn page before any new start.
            await dispatchQueuedRecord(record);
          }
        } catch (error) {
          // One poison record must not starve later records or pages.
          failures.push({
            callback_id: record.callback_id,
            error: error?.message || String(error),
          });
        }
      }
      const last = records.at(-1);
      cursor = records.length === pageSize && last
        ? { updated_at: last.updated_at, callback_id: last.callback_id }
        : null;
      if (cursor) await new Promise((resolve) => setImmediate(resolve));
    } while (cursor);
    return {
      cutoff,
      considered,
      considered_count: considered.length,
      failures,
      failure_count: failures.length,
    };
  }

  async function reconcileSourceReady(sourceSessionId) {
    const cutoff = new Date().toISOString();
    const results = [];
    let cursor = null;
    do {
      const records = store.listPendingPage({ limit: 100, cutoff, cursor,
        sourceSessionId, order: "created_asc", includeSourceRecovery: typeof reconcileProviderAcceptance === "function" });
      for (const record of records) {
        if (record.source_session_id !== sourceSessionId) continue;
        try {
          if (record.callback_state === "delivered") {
            results.push(await dispatchQueuedRecord(record));
          } else if (record.callback_state === "result_ready") {
            results.push(await deliverReadyRecord(record));
          } else if (
            record.callback_state === "source_queued" &&
            record.source_dispatch_state === "cancel_requested"
          ) {
            results.push(await reconcileCancellation(record));
          } else if (
            record.callback_state === "source_queued" &&
            [
              "not_scheduled",
              "intent_reserved",
              "dispatch_invoked",
              "provider_accepted",
            ].includes(record.source_dispatch_state)
          ) {
            results.push(await dispatchQueuedRecord(record));
          }
        } catch (error) {
          results.push({
            callback_id: record.callback_id,
            disposition: "reconciliation_failed",
            error: error?.message || String(error),
          });
        }
      }
      const last = records.at(-1);
      appendTaskProviderLifecycleDiagnostic("callback_source_ready_reconcile", {
        trigger: "session.ready", session_id: sourceSessionId,
        records_considered: records.map((record) => record.callback_id),
        dispatched_ids: results.filter((result) => result.callback_state === "source_queued" || result.callback_state === "delivered")
          .slice(-100).map((result) => result.callback_id),
        failures: results.filter((result) => result.disposition === "reconciliation_failed")
          .slice(-100).map((result) => result.callback_id),
      });
      cursor = records.length === 100 && last
        ? { created_at: last.created_at, callback_id: last.callback_id }
        : null;
      if (cursor) await new Promise((resolve) => setImmediate(resolve));
    } while (cursor);
    return results;
  }

  async function failBeforeTargetStart(callbackId, details = {}) {
    const result = store.failBeforeTargetStart(callbackId, details);
    return result.record.callback_state === "result_ready"
      ? deliverReadyRecord(result.record)
      : result.record;
  }

  async function deliverReady(callbackId) {
    return deliverReadyRecord(store.getInternal(callbackId));
  }

  async function cancel(callbackId, { relatedSessionId } = {}) {
    const current = store.get(callbackId, { relatedSessionId });
    if (!current) throw new Error("P203 callback not found");
    if (
      current.callback_state === "source_queued" &&
      current.source_dispatch_state === "cancel_requested"
    ) {
      const reconciled = await reconcileCancellation(current);
      return {
        callback_id: callbackId,
        disposition: reconciled.callback_state === "delivered"
          ? "already_delivered"
          : reconciled.callback_state === "cancelled"
            ? "cancelled"
            : "acceptance_unknown",
        final_state: reconciled.callback_state,
        target_interrupted: false,
        delivery_winner: reconciled.delivery_winner,
        provider_acceptance:
          reconciled.callback_state === "source_queued" ? "unknown" : undefined,
      };
    }
    if (
      current.callback_state === "source_queued" &&
      ["dispatch_invoked", "provider_accepted", "turn_started"].includes(
        current.source_dispatch_state
      ) &&
      current.callback_result_message_id &&
      typeof cancelProviderDelivery === "function"
    ) {
      try {
        await cancelProviderDelivery({
          sessionId: current.source_session_id,
          messageId: current.callback_result_message_id,
        });
      } catch (error) {
        const latest = store.getInternal(callbackId);
        const unknown = error?.code === "PROVIDER_ACCEPTANCE_UNKNOWN";
        const durable = unknown
          ? store.requestSourceCancellation(callbackId).record
          : latest;
        return {
          callback_id: callbackId,
          disposition: durable.source_dispatch_state === "turn_started"
            ? "already_delivered"
            : unknown
              ? "acceptance_unknown"
              : "cancel_race_unresolved",
          final_state: durable.callback_state,
          target_interrupted: false,
          delivery_winner: durable.delivery_winner,
          provider_acceptance:
            unknown ? "unknown" : undefined,
          error: error?.message || String(error),
        };
      }
    }
    const result = store.cancel(callbackId);
    return {
      callback_id: callbackId,
      disposition: result.disposition,
      final_state: result.record.callback_state,
      target_interrupted: false,
      delivery_winner: result.record.delivery_winner,
    };
  }

  return Object.freeze({
    planSend,
    commitRequest,
    noteTargetProviderStart(callbackId, { targetProviderTurnId } = {}) {
      const result = store.bindTargetTurn(callbackId, targetProviderTurnId).record;
      appendTaskProviderLifecycleDiagnostic("callback_target_bound", {
        callback_id: callbackId, session_id: result.target_session_id,
        state: result.callback_state,
      });
      return result;
    },
    observeTargetTruth,
    observePendingForTarget,
    reconcilePending,
    reconcileSourceReady,
    failBeforeTargetStart,
    deliverReady,
    beginHostShutdown() { hostShuttingDown = true; },
    observeSourceRuntimeEvent(event, { historyReplay = false } = {}) {
      if (hostShuttingDown || historyReplay) return null;
      const terminal = event.type === "turn.completed" ||
        (event.type === "outbox.message" &&
          ["completed", "interrupted", "failed", "canceled", "cancelled"].includes(event.state));
      const delivery = event.routec_matrix_delivery;
      const callbackId = delivery?.session_correlation?.callback_id;
      if (!terminal || delivery?.delivery_kind !== "callback_result" || !callbackId) return null;
      const record = store.getInternal(callbackId);
      if (!record || record.source_session_id !== (event.sessionId || event.session_id)) return null;
      return store.markSourceRecoveryCompleted(callbackId, {
        sourceProviderTurnId: record.source_provider_turn_id || delivery.provider_turn_id ||
          event.provider_turn_id || `p376_terminal_${callbackId}`,
      }).record;
    },
    // P572: the target refused the prompt before its turn started (a provider usage limit): no turn start binds the
    // callback, so its failed completion never reaches it. The failed target message ends the callback with the
    // provider's reason, delivered to the source as a Complete message; it does not stay waiting.
    observeTargetRuntimeEvent(event) {
      if (hostShuttingDown) return null;
      if (event?.type !== "outbox.message" || event.state !== "failed") return null;
      const delivery = event.routec_matrix_delivery;
      const callbackId = delivery?.session_correlation?.callback_id;
      if (delivery?.delivery_kind !== "cross_session" || !callbackId) return null;
      const record = store.getInternal(callbackId);
      if (!record || record.target_session_id !== (event.sessionId || event.session_id)) return null;
      if (record.callback_state !== "waiting_target" || record.target_provider_turn_id) return null;
      const reason = typeof event.error === "string" ? event.error : event.error?.message;
      return failBeforeTargetStart(callbackId, {
        receiptId: `p572_target_failed_${createHash("sha256").update(`${callbackId}:${event.message_id || ""}`).digest("hex").slice(0, 24)}`,
        summary: String(reason || "The target Session's turn failed before it started.").replace(/\s+/g, " ").trim().slice(0, 300),
      });
    },
    noteSourceProviderStart(callbackId, { sourceProviderTurnId } = {}) {
      return store.markDelivered(callbackId, { sourceProviderTurnId }).record;
    },
    get(callbackId, options = {}) {
      return store.get(required(callbackId, "callback ID"), options);
    },
    list(options = {}) {
      return store.list(options);
    },
    cancel,
  });
}
