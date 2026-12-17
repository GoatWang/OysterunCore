import {
  MATRIX_CALLBACK_INDEX_NAMES,
  MATRIX_CALLBACK_SCHEMA_VERSION,
  assertSchemaCompatible,
  ensureCallbackSchemaMigration,
  runRouteCMatrixSQLiteTransaction,
} from "./routec-matrix-sqlite-store.mjs";
import {
  createCallbackLifecycle,
  validateCallbackRecord,
} from "./callback-foundation.mjs";
import { readCompletedTurnFromSQLite } from "./completed-turn-service.mjs";

export const CALLBACK_SQLITE_SCHEMA_VERSION = MATRIX_CALLBACK_SCHEMA_VERSION;
export const CALLBACK_SQLITE_INDEX_NAMES = MATRIX_CALLBACK_INDEX_NAMES;
export const CALLBACK_INTERRUPTION_BOUNDARIES = Object.freeze([
  "request_commit",
  "target_provider_start",
  "assistant_candidate_commit",
  "target_terminal_marker",
  "result_ready_transition",
  "source_queue_commit",
]);

export class CallbackInterruption extends Error {
  constructor(boundary) {
    super(`P203 deterministic interruption after ${boundary}`);
    this.name = "CallbackInterruption";
    this.boundary = boundary;
  }
}

export function createCallbackInterruptionInjector(interruptAfter = null) {
  if (interruptAfter !== null && !CALLBACK_INTERRUPTION_BOUNDARIES.includes(interruptAfter)) {
    throw new Error(`Unsupported P203 interruption boundary: ${interruptAfter}`);
  }
  let interrupted = false;
  return Object.freeze({
    checkpoint(boundary) {
      if (!CALLBACK_INTERRUPTION_BOUNDARIES.includes(boundary)) {
        throw new Error(`Unsupported P203 interruption boundary: ${boundary}`);
      }
      if (!interrupted && boundary === interruptAfter) {
        interrupted = true;
        throw new CallbackInterruption(boundary);
      }
    },
  });
}

const PENDING_STATES = Object.freeze([
  "waiting_target",
  "result_ready",
  "source_queued",
]);
const COLUMN_NAMES = Object.freeze([
  "callback_id",
  "callback_request_idempotency_key",
  "callback_result_message_id",
  "callback_result_matrix_event_id",
  "reply_to_message_id",
  "original_request_matrix_event_id",
  "source_session_id",
  "source_session_name",
  "source_matrix_room_id",
  "target_session_id",
  "target_session_name",
  "target_matrix_room_id",
  "target_provider_turn_id",
  "target_completion_event_id",
  "target_result_event_id",
  "target_delivery_failure_receipt_id",
  "source_provider_turn_id",
  "callback_state",
  "target_outcome",
  "delivery_kind",
  "callback_requested",
  "result_body",
  "failure_summary",
  "failure_classification",
  "delivery_winner",
  "terminal_disposition",
  "created_at",
  "updated_at",
  "version",
  "source_dispatch_state",
  "source_dispatch_token",
  "source_dispatch_generation",
  "source_acceptance_receipt_id",
  "source_turn_started_at",
  "retry_attempt",
  "retry_due_at",
  "retry_reason",
  "source_liveness_at_completion",
  "source_restore_transaction_id",
  "source_resend_count",
  "source_resend_body",
  "source_recovery_completed_at",
]);

function string(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function toRecord(row) {
  if (!row) return null;
  const record = {
    ...row,
    callback_requested: row.callback_requested === 1,
    source_dispatch_state: row.source_dispatch_state || "not_scheduled",
    source_dispatch_generation: Number.isSafeInteger(row.source_dispatch_generation)
      ? row.source_dispatch_generation
      : 0,
    source_resend_count: row.source_resend_count ?? 0,
    retry_attempt: Number.isSafeInteger(row.retry_attempt) ? row.retry_attempt : 0,
  };
  validateDurableRecord(record);
  return record;
}

function validateRoomBinding(db, roomId, sessionId, label) {
  const room = db
    .prepare("SELECT host_session_id FROM matrix_rooms WHERE room_id = ?")
    .get(roomId);
  if (!room || room.host_session_id !== sessionId) {
    throw new Error(`P203 callback ${label} room/session mismatch`);
  }
}

function validateDurableRecord(record, db = null) {
  validateCallbackRecord(record);
  for (const field of ["source_matrix_room_id", "target_matrix_room_id"]) {
    if (!string(record[field])) {
      throw new Error(`P203 durable callback requires ${field}`);
    }
  }
  for (const field of ["created_at", "updated_at"]) {
    if (!string(record[field]) || !Number.isFinite(Date.parse(record[field]))) {
      throw new Error(`P203 durable callback requires valid ${field}`);
    }
  }
  if (record.callback_requested !== true) {
    throw new Error("P203 durable callback requires callback_requested=true");
  }
  if (!Number.isSafeInteger(record.version) || record.version < 1) {
    throw new Error("P203 durable callback version is corrupt");
  }
  if (
    record.source_dispatch_state !== null &&
    record.source_dispatch_state !== undefined &&
    !["not_scheduled", "intent_reserved", "dispatch_invoked", "provider_accepted", "cancel_requested", "turn_started", "cancelled"].includes(
      record.source_dispatch_state
    )
  ) {
    throw new Error("P238 callback source_dispatch_state is corrupt");
  }
  if (![0, 1].includes(record.source_resend_count ?? 0) ||
      (record.source_resend_count === 1 && !string(record.source_resend_body))) {
    throw new Error("P376 callback resend reservation is corrupt");
  }
  for (const field of ["source_dispatch_generation", "retry_attempt"]) {
    if (!Number.isSafeInteger(record[field]) || record[field] < 0) {
      throw new Error(`P238 callback ${field} is corrupt`);
    }
  }
  if (["intent_reserved", "cancel_requested"].includes(record.source_dispatch_state)) {
    if (!string(record.source_dispatch_token)) {
      throw new Error("P238 callback dispatch intent requires source_dispatch_token");
    }
  }
  if (["provider_accepted", "turn_started"].includes(record.source_dispatch_state)) {
    if (!string(record.source_dispatch_token) || !string(record.source_acceptance_receipt_id)) {
      throw new Error("P238 callback provider acceptance requires durable identity");
    }
  }
  if (record.source_dispatch_state === "turn_started") {
    if (!string(record.source_provider_turn_id) || !string(record.source_turn_started_at)) {
      throw new Error("P238 callback turn_started requires provider turn receipt");
    }
  }
  if (["source_queued", "delivered"].includes(record.callback_state)) {
    if (!string(record.callback_result_matrix_event_id)) {
      throw new Error(`${record.callback_state} requires callback_result_matrix_event_id`);
    }
  }
  const terminalOwners = {
    delivered: ["source_delivery", "delivered"],
    cancelled: ["cancel", "cancelled"],
    dropped_source_stopped: ["source_stopped", "dropped_source_stopped_no_replay"],
    failed: ["callback_failure", "failed"],
  };
  const expected = terminalOwners[record.callback_state];
  if (
    expected &&
    (record.delivery_winner !== expected[0] || record.terminal_disposition !== expected[1])
  ) {
    throw new Error(`P203 durable callback ${record.callback_state} terminal disposition is corrupt`);
  }
  if (db) {
    validateRoomBinding(
      db,
      record.source_matrix_room_id,
      record.source_session_id,
      "source"
    );
    validateRoomBinding(
      db,
      record.target_matrix_room_id,
      record.target_session_id,
      "target"
    );
  }
  return record;
}

function insertValues(record, now) {
  return {
    ...Object.fromEntries(COLUMN_NAMES.map((name) => [name, record[name] ?? null])),
    callback_requested: record.callback_requested === true ? 1 : 0,
    source_resend_count: record.source_resend_count ?? 0,
    created_at: string(record.created_at) || now,
    updated_at: string(record.updated_at) || now,
    version: Number.isSafeInteger(record.version) ? record.version : 1,
  };
}

function eventObject(row, completion = false) {
  const content = JSON.parse(row.content_json);
  const semanticPayload = content["org.oysterun.semantic.v1"] || {};
  return {
    eventType: row.type,
    matrixEventId: row.event_id,
    matrixRoomId: row.room_id,
    hostSessionId: semanticPayload.host_session_id,
    contentBody: typeof content.body === "string" ? content.body : "",
    contentDelta: content.delta === true,
    semanticPayload,
    completion,
  };
}

function publicListRecord(record) {
  const {
    source_resend_body: _resendBody,
    result_body: _resultBody,
    failure_summary: _failureSummary,
    ...metadata
  } = record;
  return metadata;
}

export function openDurableCallbackStore(db, {
  now = () => new Date().toISOString(),
  interruptionInjector = createCallbackInterruptionInjector(),
} = {}) {
  assertSchemaCompatible(db);
  const migration = ensureCallbackSchemaMigration(db);
  const selectById = db.prepare("SELECT * FROM matrix_callbacks WHERE callback_id = ?");
  const selectByKey = db.prepare(
    "SELECT * FROM matrix_callbacks WHERE callback_request_idempotency_key = ?"
  );
  const insert = db.prepare(
    `INSERT INTO matrix_callbacks(${COLUMN_NAMES.join(", ")})
     VALUES (${COLUMN_NAMES.map((name) => `@${name}`).join(", ")})`
  );
  const update = db.prepare(
    `UPDATE matrix_callbacks SET
       ${COLUMN_NAMES.filter((name) => !["callback_id", "created_at", "version"].includes(name))
         .map((name) => `${name} = @${name}`)
         .join(", ")},
       version = @next_version
     WHERE callback_id = @callback_id AND version = @version`
  );

  function read(callbackId) {
    return toRecord(selectById.get(callbackId));
  }

  function persist(record) {
    validateDurableRecord(record, db);
    const values = {
      ...insertValues(record, now()),
      next_version: record.version + 1,
    };
    let result;
    try {
      result = update.run(values);
    } catch (error) {
      if (
        String(error?.message || "").includes(
          "matrix_callbacks.source_session_id, matrix_callbacks.source_provider_turn_id"
        )
      ) {
        throw new Error(
          "P203 source Session/provider turn identity conflict",
          { cause: error }
        );
      }
      throw error;
    }
    if (result.changes !== 1) {
      throw new Error("P203 callback optimistic transition conflict");
    }
    return read(record.callback_id);
  }

  function validateOriginalRequestTruth(record) {
    const event = db
      .prepare("SELECT room_id, content_json FROM matrix_events WHERE event_id = ?")
      .get(record.original_request_matrix_event_id);
    if (!event || event.room_id !== record.target_matrix_room_id) {
      throw new Error("P203 callback request requires committed target-room Matrix truth");
    }
    let semantic;
    try {
      semantic = JSON.parse(event.content_json)["org.oysterun.semantic.v1"];
    } catch {
      semantic = null;
    }
    if (
      semantic?.callback_requested !== true ||
      semantic?.callback_id !== record.callback_id ||
      semantic?.source_session_id !== record.source_session_id ||
      semantic?.target_session_id !== record.target_session_id
    ) {
      throw new Error("P203 callback request Matrix truth has corrupt correlation");
    }
  }

  function mutate(callbackId, fn) {
    return runRouteCMatrixSQLiteTransaction(db, () => {
      const record = read(callbackId);
      if (!record) throw new Error("P203 callback not found");
      const result = fn(record);
      if (result.persist !== false) {
        result.record = persist(result.record || record);
      }
      return result;
    });
  }

  const store = {
    health() {
      return { ...migration };
    },

    create(record) {
      const created = runRouteCMatrixSQLiteTransaction(db, () => {
        const normalized = {
          ...record,
          callback_result_matrix_event_id:
            record.callback_result_matrix_event_id || null,
          delivery_winner: record.delivery_winner || null,
          terminal_disposition: record.terminal_disposition || null,
          created_at: record.created_at || now(),
          updated_at: record.updated_at || now(),
          version: record.version || 1,
          source_dispatch_state: record.source_dispatch_state || "not_scheduled",
          source_dispatch_token: record.source_dispatch_token || null,
          source_dispatch_generation: record.source_dispatch_generation || 0,
          source_acceptance_receipt_id: record.source_acceptance_receipt_id || null,
          source_turn_started_at: record.source_turn_started_at || null,
          retry_attempt: record.retry_attempt || 0,
          retry_due_at: record.retry_due_at || null,
          retry_reason: record.retry_reason || null,
          source_liveness_at_completion: record.source_liveness_at_completion || null,
          source_restore_transaction_id: record.source_restore_transaction_id || null,
        };
        validateDurableRecord(normalized, db);
        const existing = toRecord(
          selectByKey.get(normalized.callback_request_idempotency_key)
        );
        if (existing) {
          return {
            disposition: "duplicate_request_ignored",
            created: false,
            record: existing,
          };
        }
        if (selectById.get(normalized.callback_id)) {
          throw new Error("P203 callback_id unique identity conflict");
        }
        validateOriginalRequestTruth(normalized);
        try {
          insert.run(insertValues(normalized, now()));
        } catch (error) {
          throw new Error(`P203 callback identity conflict: ${error.message}`);
        }
        return {
          disposition: "callback_created",
          created: true,
          record: read(normalized.callback_id),
        };
      });
      if (created.created) interruptionInjector.checkpoint("request_commit");
      return created;
    },

    get(callbackId, { relatedSessionId } = {}) {
      const record = read(callbackId);
      if (!record) return null;
      const related = string(relatedSessionId);
      if (
        !related ||
        (related !== record.source_session_id && related !== record.target_session_id)
      ) {
        throw new Error("P203 callback get is not authorized for this Session");
      }
      validateDurableRecord(record, db);
      return record;
    },

    getInternal(callbackId) {
      const record = read(callbackId);
      if (!record) throw new Error("P203 callback not found");
      validateDurableRecord(record, db);
      return record;
    },

    list({ relatedSessionId, state = null, limit = 20, cursor = null } = {}) {
      const related = string(relatedSessionId);
      if (!related) throw new Error("P203 callback list requires related Session");
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new Error("P203 callback list limit must be between 1 and 100");
      }
      const states = state === "pending" ? PENDING_STATES : state ? [state] : null;
      const clauses = ["(source_session_id = @related OR target_session_id = @related)"];
      const params = { related, limit: limit + 1 };
      if (states) {
        clauses.push(`callback_state IN (${states.map((_, i) => `@state_${i}`).join(", ")})`);
        states.forEach((value, index) => {
          params[`state_${index}`] = value;
        });
      }
      if (cursor) {
        const [updatedAt, callbackId] = Buffer.from(cursor, "base64url")
          .toString("utf8")
          .split("\u001f");
        if (!updatedAt || !callbackId) throw new Error("P203 callback cursor is invalid");
        clauses.push("(updated_at < @cursor_updated OR (updated_at = @cursor_updated AND callback_id < @cursor_id))");
        params.cursor_updated = updatedAt;
        params.cursor_id = callbackId;
      }
      const rows = db
        .prepare(
          `SELECT * FROM matrix_callbacks
           WHERE ${clauses.join(" AND ")}
           ORDER BY updated_at DESC, callback_id DESC
           LIMIT @limit`
        )
        .all(params)
        .map(toRecord);
      const hasMore = rows.length > limit;
      const records = rows.slice(0, limit);
      const last = records.at(-1);
      return {
        records: records.map(publicListRecord),
        next_cursor:
          hasMore && last
            ? Buffer.from(`${last.updated_at}\u001f${last.callback_id}`).toString("base64url")
            : null,
        proof: {
          bounded_indexed_query: true,
          index_names: [
            "idx_matrix_callbacks_source_state_updated",
            "idx_matrix_callbacks_target_state_updated",
          ],
          max_limit: 100,
          full_bodies_returned: false,
        },
      };
    },

    listPendingForTarget({ targetSessionId, limit = 100, cursor = null, cutoff = null } = {}) {
      const target = string(targetSessionId);
      if (!target) throw new Error("P203 pending target query requires target Session");
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new Error("P203 pending target query limit must be between 1 and 100");
      }
      const params = { target, limit };
      const continuation = cursor
        ? "AND (updated_at < @cursor_updated OR (updated_at = @cursor_updated AND callback_id < @cursor_id))"
        : "";
      if (cursor) {
        params.cursor_updated = cursor.updated_at;
        params.cursor_id = cursor.callback_id;
      }
      const cutoffClause = cutoff ? "AND updated_at <= @cutoff" : "";
      if (cutoff) params.cutoff = cutoff;
      return db.prepare(
        `SELECT * FROM matrix_callbacks INDEXED BY idx_matrix_callbacks_target_state_updated
         WHERE target_session_id = @target
           AND callback_state IN ('waiting_target', 'result_ready', 'source_queued')
           ${cutoffClause} ${continuation}
         ORDER BY updated_at DESC, callback_id DESC
         LIMIT @limit`
      ).all(params).map(toRecord);
    },

    listPendingPage({ limit = 100, cursor = null, cutoff = null, dueAt = null,
      sourceSessionId = null, order = "updated_desc", includeSourceRecovery = false } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new Error("P238 pending page limit must be between 1 and 100");
      }
      const params = { limit };
      if (!["updated_desc", "created_asc"].includes(order)) throw new Error("Unsupported callback page order");
      const chronological = order === "created_asc";
      if (chronological && !string(sourceSessionId)) throw new Error("Chronological recovery requires exact source Session");
      if (includeSourceRecovery && (!chronological || !sourceSessionId)) throw new Error("Source recovery requires exact chronological source query");
      const clauses = [includeSourceRecovery
        ? "(callback_state IN ('waiting_target', 'result_ready', 'source_queued') OR (callback_state = 'delivered' AND source_recovery_completed_at IS NULL))"
        : "callback_state IN ('waiting_target', 'result_ready', 'source_queued')"];

      if (sourceSessionId) {
        clauses.push("source_session_id = @source");
        params.source = sourceSessionId;
      }
      if (cutoff) {
        clauses.push(chronological ? "created_at <= @cutoff" : "updated_at <= @cutoff");
        params.cutoff = cutoff;
      }
      if (cursor) {
        clauses.push(chronological
          ? "(created_at > @cursor_updated OR (created_at = @cursor_updated AND callback_id > @cursor_id))"
          : "(updated_at < @cursor_updated OR (updated_at = @cursor_updated AND callback_id < @cursor_id))");
        params.cursor_updated = chronological ? cursor.created_at : cursor.updated_at;
        params.cursor_id = cursor.callback_id;
      }
      if (dueAt) {
        clauses.push("(retry_due_at IS NULL OR retry_due_at <= @due_at)");
        params.due_at = dueAt;
      }
      return db.prepare(
        `SELECT * FROM matrix_callbacks INDEXED BY ${chronological ? "idx_matrix_callbacks_source_created" : "idx_matrix_callbacks_pending_updated"}
         WHERE ${clauses.join(" AND ")}
         ORDER BY ${chronological ? "created_at ASC, callback_id ASC" : "updated_at DESC, callback_id DESC"}
         LIMIT @limit`
      ).all(params).map(toRecord);
    },

    bindTargetTurn(callbackId, providerTurnId) {
      const result = mutate(callbackId, (record) => {
        const lifecycle = createCallbackLifecycle(record).bindTargetTurn(providerTurnId);
        record = { ...lifecycle.record, updated_at: now() };
        return { disposition: "target_provider_started", record };
      });
      interruptionInjector.checkpoint("target_provider_start");
      return result;
    },

    recover(callbackId, { finalizeSuccessfulWithoutMessage = false } = {}) {
      const recovered = mutate(callbackId, (record) => {
        if (["result_ready", "source_queued", "delivered", "cancelled", "dropped_source_stopped", "failed"].includes(record.callback_state)) {
          return { disposition: "duplicate_recovery_ignored", record, persist: false };
        }
        if (!string(record.target_provider_turn_id)) {
          // A provider can fail before its first start receipt. Recover only
          // committed failure truth for this exact original request; a later
          // Continue has a different source event and cannot satisfy it.
          const semanticPath = '$."org.oysterun.semantic.v1"';
          const rows = db.prepare(`SELECT event_id,
            json_extract(content_json, '${semanticPath}.provider_completion_turn_id') AS turn_id
            FROM matrix_events
            WHERE room_id = ?
              AND json_extract(content_json, '${semanticPath}.host_session_id') = ?
              AND json_extract(content_json, '${semanticPath}.source_user_event_id') = ?
              AND json_extract(content_json, '${semanticPath}.provider_completion_marker') = 'oysterun_provider_complete_message_notification_v1'
              AND json_extract(content_json, '${semanticPath}.provider_completion_state') = 'turn_failed'
            ORDER BY stream_seq ASC LIMIT 2`).all(record.target_matrix_room_id,
              record.target_session_id, record.original_request_matrix_event_id);
          if (rows.length === 1 && string(rows[0].turn_id)) {
            const failed = readCompletedTurnFromSQLite(db, {
              roomId: record.target_matrix_room_id, hostSessionId: record.target_session_id,
              providerTurnId: rows[0].turn_id, observation: "recovery",
            });
            if (failed.status === "terminal" && !failed.terminal.successful &&
                !failed.terminal.conflict && failed.diagnostics.side_effect_eligible === true) {
              const completionRow = db
                .prepare("SELECT * FROM matrix_events WHERE event_id = ?")
                .get(failed.terminal.completion_event_id);
              const lifecycle = createCallbackLifecycle({
                ...record,
                target_provider_turn_id: rows[0].turn_id,
              });
              const result = lifecycle.observeCompletion(
                eventObject(completionRow, true)
              );
              return {
                ...result,
                record: { ...lifecycle.record, updated_at: now() },
              };
            }
          }
          return { disposition: "waiting_target_provider_start", record, persist: false };
        }
        const completion = readCompletedTurnFromSQLite(db, {
          roomId: record.target_matrix_room_id,
          hostSessionId: record.target_session_id,
          providerTurnId: record.target_provider_turn_id,
          observation: "recovery",
        });
        if (completion.status !== "terminal") {
          return {
            disposition: completion.status === "waiting_terminal"
              ? "waiting_target_truth"
              : completion.status,
            completion,
            record,
            persist: false,
          };
        }
        if (completion.terminal.conflict) {
          return {
            disposition: "completion_truth_conflict",
            completion,
            record,
            persist: false,
          };
        }
        if (completion.diagnostics.side_effect_eligible !== true) {
          return {
            disposition: "completion_finalization_invariant_violation",
            completion,
            record,
            persist: false,
          };
        }
        const lifecycle = createCallbackLifecycle(record);
        if (completion.projections.last_assistant_output_event_id) {
          const candidateRow = db
            .prepare("SELECT * FROM matrix_events WHERE event_id = ?")
            .get(completion.projections.last_assistant_output_event_id);
          lifecycle.observeCandidate(eventObject(candidateRow));
        }
        const completionRow = db
          .prepare("SELECT * FROM matrix_events WHERE event_id = ?")
          .get(completion.terminal.completion_event_id);
        let result = lifecycle.observeCompletion(eventObject(completionRow, true));
        if (
          result.disposition === "completion_waiting_candidate" &&
          finalizeSuccessfulWithoutMessage
        ) {
          result = lifecycle.finalizeCompletion();
        }
        if (lifecycle.record.callback_state === "result_ready") {
          result = { ...result, disposition: "result_ready", completion };
        }
        if (lifecycle.record.callback_state === record.callback_state) {
          return { ...result, record, persist: false };
        }
        return {
          ...result,
          record: { ...lifecycle.record, updated_at: now() },
        };
      });
      if (recovered.disposition === "result_ready") {
        interruptionInjector.checkpoint("result_ready_transition");
      }
      return recovered;
    },

    failBeforeTargetStart(callbackId, { receiptId, summary = null } = {}) {
      return mutate(callbackId, (record) => {
        const lifecycle = createCallbackLifecycle(record);
        const result = lifecycle.failBeforeTargetStart({ receiptId, summary });
        if (result.disposition !== "result_ready") return { ...result, persist: false };
        return { ...result, record: { ...lifecycle.record, updated_at: now() } };
      });
    },

    markFailed(callbackId, { classification } = {}) {
      return mutate(callbackId, (record) => {
        const lifecycle = createCallbackLifecycle(record);
        const result = lifecycle.markFailed({ classification });
        if (result.disposition !== "failed") return { ...result, persist: false };
        return {
          ...result,
          record: {
            ...lifecycle.record,
            delivery_winner: "callback_failure",
            terminal_disposition: "failed",
            updated_at: now(),
          },
        };
      });
    },

    queueSource(callbackId, {
      callbackResultMessageId,
      callbackResultMatrixEventId,
    } = {}) {
      const queued = mutate(callbackId, (record) => {
        if (record.callback_state === "source_queued") {
          if (
            record.callback_result_message_id !== callbackResultMessageId ||
            record.callback_result_matrix_event_id !== callbackResultMatrixEventId
          ) {
            throw new Error("P203 callback source queue identity conflict");
          }
          return { disposition: "duplicate_source_queue_ignored", record, persist: false };
        }
        const lifecycle = createCallbackLifecycle(record);
        const result = lifecycle.queueSource({ callbackResultMessageId });
        if (result.disposition !== "source_queued") return { ...result, persist: false };
        const matrixEventId = string(callbackResultMatrixEventId);
        if (!matrixEventId) throw new Error("callback_result_matrix_event_id required");
        const event = db
          .prepare("SELECT room_id, content_json FROM matrix_events WHERE event_id = ?")
          .get(matrixEventId);
        if (!event || event.room_id !== record.source_matrix_room_id) {
          throw new Error("P203 callback result requires committed source-room Matrix truth");
        }
        let semantic;
        try {
          semantic = JSON.parse(event.content_json)["org.oysterun.semantic.v1"];
        } catch {
          semantic = null;
        }
        if (
          semantic?.delivery_kind !== "callback_result" ||
          semantic?.callback_requested !== false ||
          semantic?.callback_id !== record.callback_id ||
          semantic?.callback_result_message_id !== callbackResultMessageId ||
          semantic?.reply_to_message_id !== record.reply_to_message_id ||
          semantic?.original_request_matrix_event_id !== record.original_request_matrix_event_id ||
          semantic?.source_session_id !== record.target_session_id ||
          semantic?.target_session_id !== record.source_session_id ||
          semantic?.target_provider_turn_id !==
            (record.target_provider_turn_id || "delivery_failed_before_start") ||
          semantic?.target_completion_event_id !== record.target_completion_event_id ||
          semantic?.target_result_event_id !== record.target_result_event_id ||
          semantic?.callback_state !== "source_queued" ||
          semantic?.target_outcome !== record.target_outcome
        ) {
          throw new Error("P203 callback result Matrix truth has corrupt correlation");
        }
        return {
          disposition: "source_queued",
          record: {
            ...lifecycle.record,
            callback_result_matrix_event_id: matrixEventId,
            updated_at: now(),
          },
        };
      });
      if (queued.disposition === "source_queued") {
        interruptionInjector.checkpoint("source_queue_commit");
      }
      return queued;
    },

    reserveSourceResend(callbackId, providerText) {
      return mutate(callbackId, (record) => {
        if (!["source_queued", "delivered"].includes(record.callback_state) ||
            record.source_resend_count !== 0 || record.source_recovery_completed_at) {
          return { disposition: "resend_not_reserved", record, persist: false };
        }
        if (!string(providerText)) throw new Error("P376 resend requires persisted provider text");
        return { disposition: "resend_reserved", record: { ...record,
          source_resend_count: 1, source_resend_body: providerText, updated_at: now() } };
      });
    },

    markSourceRecoveryCompleted(callbackId, { sourceProviderTurnId } = {}) {
      const current = read(callbackId);
      if (current.callback_state === "source_queued") this.markDelivered(callbackId, { sourceProviderTurnId });
      return mutate(callbackId, (record) => {
        if (record.callback_state !== "delivered" || record.source_recovery_completed_at) {
          return { disposition: "source_recovery_unchanged", record, persist: false };
        }
        return { disposition: "source_recovery_completed", record: { ...record,
          source_recovery_completed_at: now(), updated_at: now() } };
      });
    },

    markDelivered(callbackId, { sourceProviderTurnId } = {}) {
      return mutate(callbackId, (record) => {
        const lifecycle = createCallbackLifecycle(record);
        const result = lifecycle.markDelivered({ sourceProviderTurnId });
        if (result.disposition !== "delivered") {
          return { ...result, persist: false };
        }
        return {
          ...result,
          record: {
            ...lifecycle.record,
            delivery_winner: "source_delivery",
            terminal_disposition: "delivered",
            source_dispatch_state: "turn_started",
            source_dispatch_token:
              record.source_dispatch_token || `p238_started_${record.callback_id}`,
            source_acceptance_receipt_id:
              record.source_acceptance_receipt_id ||
              `p238_turn_started_${sourceProviderTurnId}`,
            source_turn_started_at: now(),
            updated_at: now(),
          },
        };
      });
    },

    cancel(callbackId) {
      return mutate(callbackId, (record) => {
        if (record.source_dispatch_state === "turn_started") {
          return { disposition: "already_delivered", record, persist: false };
        }
        const lifecycle = createCallbackLifecycle(record);
        const result = lifecycle.cancel();
        if (result.disposition.startsWith("already_")) {
          return { ...result, persist: false };
        }
        return {
          ...result,
          record: {
            ...lifecycle.record,
            delivery_winner: "cancel",
            terminal_disposition: "cancelled",
            source_dispatch_state: "cancelled",
            updated_at: now(),
          },
        };
      });
    },

    dropSourceStopped(callbackId) {
      return mutate(callbackId, (record) => {
        const lifecycle = createCallbackLifecycle(record);
        const result = lifecycle.dropSourceStopped();
        if (result.disposition !== "dropped_source_stopped") {
          return { ...result, persist: false };
        }
        return {
          ...result,
          record: {
            ...lifecycle.record,
            delivery_winner: "source_stopped",
            terminal_disposition: "dropped_source_stopped_no_replay",
            updated_at: now(),
          },
        };
      });
    },

    countCallbackResultEvents(callbackId) {
      return db
        .prepare(
          `SELECT COUNT(*) AS count FROM matrix_events INDEXED BY idx_matrix_events_callback_result_unique
           WHERE json_extract(content_json, '$."org.oysterun.semantic.v1".delivery_kind') = 'callback_result'
             AND json_extract(content_json, '$."org.oysterun.semantic.v1".callback_id') = ?`
        )
        .get(callbackId).count;
    },

    countSourceProviderTurns(callbackId) {
      const record = read(callbackId);
      return record?.source_provider_turn_id ? 1 : 0;
    },

    recordSourceLiveness(callbackId, { state, restoreTransactionId = null } = {}) {
      const normalizedState = string(state);
      if (!["live", "restoring", "stopped"].includes(normalizedState)) {
        throw new Error("P238 source liveness must be live, restoring, or stopped");
      }
      return mutate(callbackId, (record) => ({
        disposition: `source_${normalizedState}`,
        record: {
          ...record,
          source_liveness_at_completion: normalizedState,
          source_restore_transaction_id: string(restoreTransactionId) || null,
          updated_at: now(),
        },
      }));
    },

    reserveSourceDispatch(callbackId, { dispatchToken } = {}) {
      return mutate(callbackId, (record) => {
        if (record.callback_state === "cancelled") {
          return { disposition: "cancelled_no_delivery", record, persist: false };
        }
        if (record.callback_state !== "source_queued") {
          return { disposition: "source_not_queued", record, persist: false };
        }
        if (record.source_dispatch_state === "turn_started") {
          return { disposition: "turn_already_started", record, persist: false };
        }
        if (["intent_reserved", "dispatch_invoked", "provider_accepted"].includes(record.source_dispatch_state)) {
          return { disposition: record.source_dispatch_state, record, persist: false };
        }
        const token = string(dispatchToken);
        if (!token) throw new Error("P238 source dispatch requires token");
        return {
          disposition: "intent_reserved",
          record: {
            ...record,
            source_dispatch_state: "intent_reserved",
            source_dispatch_token: token,
            source_dispatch_generation: record.source_dispatch_generation + 1,
            retry_due_at: null,
            retry_reason: null,
            updated_at: now(),
          },
        };
      });
    },

    markSourceProviderAccepted(callbackId, { dispatchToken, acceptanceReceiptId } = {}) {
      return mutate(callbackId, (record) => {
        if (record.callback_state === "cancelled") {
          return { disposition: "cancelled_no_delivery", record, persist: false };
        }
        if (record.source_dispatch_state === "provider_accepted") {
          if (
            record.source_dispatch_token !== dispatchToken ||
            record.source_acceptance_receipt_id !== acceptanceReceiptId
          ) {
            throw new Error("P238 provider acceptance identity conflict");
          }
          return { disposition: "provider_accepted", record, persist: false };
        }
        if (
          !["intent_reserved", "dispatch_invoked"].includes(record.source_dispatch_state) ||
          record.source_dispatch_token !== string(dispatchToken)
        ) {
          throw new Error("P238 provider acceptance requires matching dispatch intent");
        }
        const receipt = string(acceptanceReceiptId);
        if (!receipt) throw new Error("P238 provider acceptance receipt required");
        return {
          disposition: "provider_accepted",
          record: {
            ...record,
            source_dispatch_state: "provider_accepted",
            source_acceptance_receipt_id: receipt,
            updated_at: now(),
          },
        };
      });
    },

    markSourceDispatchInvoked(callbackId, { dispatchToken } = {}) {
      return mutate(callbackId, (record) => {
        if (record.callback_state === "cancelled") {
          return { disposition: "cancelled_no_delivery", record, persist: false };
        }
        if (
          record.source_dispatch_state !== "intent_reserved" ||
          record.source_dispatch_token !== string(dispatchToken)
        ) {
          return { disposition: record.source_dispatch_state, record, persist: false };
        }
        return {
          disposition: "dispatch_invoked",
          record: {
            ...record,
            source_dispatch_state: "dispatch_invoked",
            updated_at: now(),
          },
        };
      });
    },

    requestSourceCancellation(callbackId) {
      return mutate(callbackId, (record) => {
        if (record.source_dispatch_state === "turn_started") {
          return { disposition: "already_delivered", record, persist: false };
        }
        if (record.callback_state === "cancelled") {
          return { disposition: "already_cancelled", record, persist: false };
        }
        if (record.callback_state !== "source_queued") {
          return { disposition: "source_not_queued", record, persist: false };
        }
        if (record.source_dispatch_state === "cancel_requested") {
          return { disposition: "acceptance_unknown", record, persist: false };
        }
        if (
          !["intent_reserved", "dispatch_invoked", "provider_accepted"].includes(
            record.source_dispatch_state,
          )
        ) {
          return { disposition: record.source_dispatch_state, record, persist: false };
        }
        return {
          disposition: "acceptance_unknown",
          record: {
            ...record,
            source_dispatch_state: "cancel_requested",
            retry_due_at: null,
            retry_reason: "provider_acceptance_unknown_during_cancel",
            updated_at: now(),
          },
        };
      });
    },

    scheduleRetry(callbackId, { reason, dueAt, releaseDispatch = false } = {}) {
      return mutate(callbackId, (record) => ({
        disposition: "retry_scheduled",
        record: {
          ...record,
          ...(releaseDispatch === true && record.source_dispatch_state !== "turn_started"
            ? {
                source_dispatch_state: "not_scheduled",
                source_dispatch_token: null,
                source_acceptance_receipt_id: null,
              }
            : {}),
          retry_attempt: record.retry_attempt + 1,
          retry_due_at: string(dueAt) || null,
          retry_reason: string(reason) || "temporary_failure",
          updated_at: now(),
        },
      }));
    },
  };
  return Object.freeze(store);
}
