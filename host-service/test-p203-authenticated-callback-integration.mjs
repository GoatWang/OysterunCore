import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  createCallbackHostIntegration,
  formatCallbackResultMessage,
  formatCallbackSessionMessage,
} from "./callback-host-integration.mjs";
import { openDurableCallbackStore } from "./callback-durable-store.mjs";
import { openRouteCMatrixSQLiteStore } from "./routec-matrix-sqlite-store.mjs";
import { dispatchProductCommand } from "./cli/product-cli.mjs";
import { SessionManager } from "./session-manager.mjs";
import {
  claimRouteCHost2IntakeForProviderDelivery,
  restoreRouteCHost2IntakeFromCommittedMatrixEvent,
} from "./matrix-event-correlator.mjs";

const source = {
  id: "p203-g3-source",
  agentId: "p203-g3-source-agent",
  sessionName: "Source Truth",
  provider: "debug-fixture",
  alive: true,
  runtimeCapabilityGrant: { token_hash: "current-capability-hash" },
};
const target = {
  id: "p203-g3-target",
  agentId: "p203-g3-target-agent",
  sessionName: "Target Truth",
  provider: "debug-fixture",
  alive: true,
};
const auth = {
  mode: "runtime_capability",
  scope: "session:send",
  grant: { grant_kind: "live_session", token_hash: "current-capability-hash" },
  actorSession: source,
  targetSession: target,
};
const sourceRoom = "!p203-g3-source:oysterun.local";
const targetRoom = "!p203-g3-target:oysterun.local";

function seedRoom(db, roomId, session) {
  db.prepare(
    `INSERT OR IGNORE INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
     ) VALUES (?, ?, ?, ?, 'routec.v1', 'p203-g3-fixture', 'matrix_sender', 1, ?, 0)`
  ).run(roomId, session.id, session.agentId, `@${session.agentId}:oysterun.local`, new Date(0).toISOString());
}

function insertSemanticEvent(db, {
  eventId,
  roomId,
  sessionId,
  semanticType = "message.user",
  body,
  semantic,
  sequence,
}) {
  return db.prepare(
    `INSERT OR IGNORE INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', ?, NULL, 0, ?, ?, '', ?, '{}')`
  ).run(
    eventId,
    roomId,
    sequence,
    1_789_100_000_000 + sequence,
    semanticType,
    JSON.stringify({ msgtype: "m.text", body, "org.oysterun.semantic.v1": { host_session_id: sessionId, matrix_room_id: roomId, semantic_type: semanticType, ...semantic } })
  );
}

function fixture({ cancelProviderDelivery, reconcileProviderCancellation } = {}) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p203-g3-"));
  const database = join(root, "matrix", "homeserver.db");
  mkdirSync(dirname(database), { recursive: true });
  const db = openRouteCMatrixSQLiteStore({ jsonStoragePath: database });
  seedRoom(db, sourceRoom, source);
  seedRoom(db, targetRoom, target);
  const sessions = new Map([[source.id, source], [target.id, target]]);
  const matrixWrites = [];
  const providerDeliveries = [];
  const store = openDurableCallbackStore(db, { now: () => "2026-09-09T08:00:00.000Z" });
  const integration = createCallbackHostIntegration({
    store,
    getSession: (id) => sessions.get(id) || null,
    getRoomId: (id) => id === source.id ? sourceRoom : id === target.id ? targetRoom : null,
    idFactory: (() => { let n = 0; return (kind) => `host-${kind}-${++n}`; })(),
    commitMatrixMessage: async ({ session, text, correlation, deliveryKind }) => {
      const eventId = `$matrix-${matrixWrites.length + 1}`;
      const roomId = session.id === source.id ? sourceRoom : targetRoom;
      insertSemanticEvent(db, {
        eventId,
        roomId,
        sessionId: session.id,
        body: text,
        sequence: 10 + matrixWrites.length,
        semantic: { ...correlation, delivery_kind: deliveryKind },
      });
      const result = { event_id: eventId, matrix_room_id: roomId, matrix_user_id: "@host:oysterun.local", matrix_actor_key: "host", body: text };
      matrixWrites.push({ session, text, correlation, deliveryKind, result });
      return result;
    },
    deliverProvider: ({ session, text, providerText, correlation, messageId }) => {
      const result = { delivered: true, message_id: messageId, state: session.busy ? "queued" : "dispatching", provider_turn_id: null };
      providerDeliveries.push({ session, text, providerText, correlation, messageId, result });
      return result;
    },
    cancelProviderDelivery,
    reconcileProviderCancellation,
  });
  return { root, db, store, integration, sessions, matrixWrites, providerDeliveries };
}

function close(value) {
  value.db.close();
  rmSync(value.root, { recursive: true, force: true });
}

async function createRequest(value, overrides = {}) {
  const plan = value.integration.planSend({
    auth,
    targetSession: target,
    text: "Original durable body",
    callbackRequested: true,
    callerPayload: {},
    ...overrides,
  });
  const committed = await value.integration.commitRequest(plan);
  return { plan, committed, callbackId: plan.callback_id };
}

function commitSuccessTruth(value, turnId, { candidateFirst = true } = {}) {
  const candidate = () => insertSemanticEvent(value.db, {
    eventId: "$exact-final-assistant",
    roomId: targetRoom,
    sessionId: target.id,
    semanticType: "message.assistant",
    body: "Exact final assistant body.\n\nWhitespace retained.",
    sequence: candidateFirst ? 30 : 31,
    semantic: {
      provider_turn_id: turnId,
      provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
      provider_completion_state: "pending_turn_completion",
    },
  });
  const completion = () => insertSemanticEvent(value.db, {
    eventId: "$exact-completion",
    roomId: targetRoom,
    sessionId: target.id,
    semanticType: "status",
    body: "completed",
    sequence: candidateFirst ? 31 : 30,
    semantic: {
      provider_completion_turn_id: turnId,
      provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
      provider_completion_state: "turn_completed",
      provider_completion_success: true,
      provider_completion_status: "completed",
    },
  });
  if (candidateFirst) { candidate(); completion(); } else { completion(); candidate(); }
}

test("capability-derived cross-Session send defaults callback and rejects forged identities", async () => {
  const value = fixture();
  try {
    const { plan, committed } = await createRequest(value, { callbackRequested: undefined });
    assert.equal(plan.callback_requested, true);
    assert.equal(plan.source_session_id, source.id);
    assert.equal(plan.source_session_name, source.sessionName);
    assert.equal(committed.callback_state, "waiting_target");
    assert.equal(value.matrixWrites[0].text, "Original durable body");
    assert.equal(value.matrixWrites[0].result.matrix_actor_key, "host");
    assert.match(value.providerDeliveries[0].providerText, /From session: Source Truth/);
    assert.throws(() => value.integration.planSend({ auth, targetSession: target, text: "x", callerPayload: { source_session_id: "forged" } }), /forbidden|forged/i);
  } finally { close(value); }
});

test("ineligible and exact no-callback sends create no callback record", async () => {
  const value = fixture();
  try {
    for (const input of [
      { auth: { mode: "dashboard" }, targetSession: target },
      { auth: { mode: "external_operator" }, targetSession: target },
      { auth, targetSession: source },
      { auth, targetSession: target, deliveryKind: "loop" },
      { auth, targetSession: target, deliveryKind: "scheduler" },
      { auth, targetSession: target, deliveryKind: "telegram" },
      { auth, targetSession: target, deliveryKind: "local_skill" },
      { auth, targetSession: target, deliveryKind: "callback_result" },
      { auth, targetSession: target, callbackRequested: false },
    ]) {
      const plan = value.integration.planSend({ text: "ordinary", callerPayload: {}, ...input });
      assert.equal(plan.callback_requested, false);
      assert.equal(plan.callback_id, null);
      if (input.callbackRequested !== false) {
        assert.equal(plan.semantic_cross_session_delivery, false);
      }
    }
    assert.equal(value.integration.list({ relatedSessionId: source.id }).records.length, 0);
  } finally { close(value); }
});

test("exact no-callback commits one Host-attributed cross-Session message without callback artifacts", async () => {
  const value = fixture();
  try {
    const plan = value.integration.planSend({
      auth,
      targetSession: target,
      text: "Exact one-way durable body\n\n**Markdown unchanged.**",
      callbackRequested: false,
      callerPayload: {},
    });
    assert.equal(plan.callback_requested, false);
    assert.equal(plan.callback_reason, "callback_explicitly_disabled");
    assert.equal(plan.semantic_cross_session_delivery, true);
    const committed = await value.integration.commitRequest(plan);
    assert.equal(committed.disposition, "ordinary_one_way_send");
    assert.equal(committed.callback_requested, false);
    assert.equal(committed.callback_id, null);
    assert.equal(value.matrixWrites.length, 1);
    assert.equal(value.matrixWrites[0].deliveryKind, "cross_session");
    assert.equal(value.matrixWrites[0].text, "Exact one-way durable body\n\n**Markdown unchanged.**");
    assert.deepEqual(value.matrixWrites[0].correlation, {
      source_session_id: source.id,
      source_session_name: source.sessionName,
      target_session_id: target.id,
      target_session_name: target.sessionName,
      host_message_id: plan.message_id,
      callback_requested: false,
    });
    assert.equal(value.matrixWrites[0].result.matrix_actor_key, "host");
    assert.equal(value.providerDeliveries.length, 1);
    assert.match(value.providerDeliveries[0].providerText, /From session: Source Truth/);
    assert.match(value.providerDeliveries[0].providerText, /Callback requested: no/);
    assert.equal(value.integration.list({ relatedSessionId: source.id }).records.length, 0);
    assert.equal(
      value.db.prepare(
        `SELECT COUNT(*) AS count FROM matrix_events
         WHERE json_extract(content_json, '$."org.oysterun.semantic.v1".delivery_kind') = 'callback_result'`,
      ).get().count,
      0,
    );
    assert.throws(
      () => value.integration.planSend({
        auth,
        targetSession: target,
        text: "forged",
        callbackRequested: false,
        callerPayload: { source_session_name: "Owner" },
      }),
      /forbidden|forged/i,
    );
  } finally { close(value); }
});

test("get/list/cancel are authorized, bounded, metadata-only, and idempotent", async () => {
  const value = fixture();
  try {
    const { callbackId } = await createRequest(value);
    assert.equal(value.integration.get(callbackId, { relatedSessionId: source.id }).callback_id, callbackId);
    assert.throws(() => value.integration.get(callbackId, { relatedSessionId: "unrelated" }), /authorized/i);
    const page = value.integration.list({ relatedSessionId: source.id, state: "pending", limit: 1 });
    assert.equal(page.records.length, 1);
    assert.equal(page.records[0].result_body, undefined);
    assert.equal((await value.integration.cancel(callbackId, { relatedSessionId: source.id })).final_state, "cancelled");
    assert.equal((await value.integration.cancel(callbackId, { relatedSessionId: target.id })).disposition, "already_cancelled");
  } finally { close(value); }
});

test("exact success commits one recursive-safe result and marks delivered only on source start", async () => {
  const value = fixture();
  try {
    const { callbackId } = await createRequest(value);
    value.integration.noteTargetProviderStart(callbackId, { targetProviderTurnId: "target-turn-1" });
    commitSuccessTruth(value, "target-turn-1");
    const ready = await value.integration.observeTargetTruth(callbackId);
    assert.equal(ready.callback_state, "source_queued");
    assert.equal(ready.result_body, "Exact final assistant body.\n\nWhitespace retained.");
    assert.equal(value.matrixWrites[1].deliveryKind, "callback_result");
    assert.equal(value.matrixWrites[1].correlation.callback_requested, false);
    assert.equal(value.providerDeliveries.length, 2);
    assert.notEqual(value.integration.get(callbackId, { relatedSessionId: source.id }).callback_state, "delivered");
    const delivered = value.integration.noteSourceProviderStart(callbackId, { sourceProviderTurnId: "source-turn-1" });
    assert.equal(delivered.callback_state, "delivered");
    assert.equal(value.store.countCallbackResultEvents(callbackId), 1);
    assert.equal(value.store.countSourceProviderTurns(callbackId), 1);
  } finally { close(value); }
});

test("completion ordering and delivery retries converge without adjacent fallback", async () => {
  const value = fixture();
  try {
    const { callbackId } = await createRequest(value);
    value.integration.noteTargetProviderStart(callbackId, { targetProviderTurnId: "target-turn-order" });
    insertSemanticEvent(value.db, {
      eventId: "$adjacent", roomId: targetRoom, sessionId: target.id,
      semanticType: "message.assistant", body: "wrong adjacent", sequence: 20,
      semantic: { provider_turn_id: "other-turn", provider_completion_marker: "oysterun_provider_complete_message_notification_v1", provider_completion_state: "pending_turn_completion" },
    });
    commitSuccessTruth(value, "target-turn-order", { candidateFirst: false });
    await value.integration.observeTargetTruth(callbackId);
    await value.integration.observeTargetTruth(callbackId);
    assert.equal(value.matrixWrites.filter((row) => row.deliveryKind === "callback_result").length, 1);
    assert.equal(value.integration.get(callbackId, { relatedSessionId: target.id }).target_result_event_id, "$exact-final-assistant");
  } finally { close(value); }
});

test("failed target notifies the requester while interruption and cancellation remain silent", async () => {
  for (const outcome of ["failed", "interrupted", "cancelled", "completed_without_message", "delivery_failed_before_start"]) {
    const value = fixture();
    try {
      const { callbackId } = await createRequest(value);
      if (outcome === "delivery_failed_before_start") {
        await value.integration.failBeforeTargetStart(callbackId, { receiptId: "safe-prestart-receipt", summary: "bounded safe summary" });
      } else {
        value.integration.noteTargetProviderStart(callbackId, { targetProviderTurnId: `turn-${outcome}` });
        insertSemanticEvent(value.db, {
          eventId: `$completion-${outcome}`, roomId: targetRoom, sessionId: target.id,
          semanticType: "status",
          body:
            outcome === "failed"
              ? "claude_claimed_provider_turn_tool_result_no_assistant_completion"
              : outcome,
          sequence: 40,
          semantic: {
            provider_completion_turn_id: `turn-${outcome}`,
            provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
            provider_completion_state: outcome === "completed_without_message" ? "turn_completed" : "turn_failed",
            provider_completion_success: outcome === "completed_without_message",
            provider_completion_status: outcome === "completed_without_message" ? "completed" : outcome,
            failure_classification:
              outcome === "failed"
                ? "claude_claimed_provider_turn_tool_result_no_assistant_completion"
                : null,
            error_origin: outcome === "failed" ? "oysterun_timing" : null,
          },
        });
        await value.integration.observeTargetTruth(callbackId, { finalizeSuccessfulWithoutMessage: true });
      }
      const record = value.integration.get(callbackId, { relatedSessionId: source.id });
      assert.equal(record.target_outcome, outcome);
      if (["interrupted", "cancelled"].includes(outcome)) {
        assert.equal(record.callback_state, "failed");
        assert.equal(record.failure_classification, "target_turn_closed_without_message");
        assert.equal(value.providerDeliveries.filter((delivery) => delivery.correlation?.callback_result_message_id).length, 0);
        continue;
      }
      assert.equal(record.callback_state, "source_queued");
      const prompt = value.providerDeliveries.at(-1).providerText;
      assert.match(prompt, new RegExp(`Outcome: ${outcome}`));
      if (outcome === "failed") {
        assert.match(prompt, /Failure source: Oysterun timing judgment/);
        assert.match(prompt, /Reason: claude_claimed_provider_turn_tool_result_no_assistant_completion/);
        assert.equal(
          value.providerDeliveries.filter(
            (delivery) => delivery.correlation?.callback_result_message_id
          ).length,
          1
        );
      }
      assert.ok(prompt.length < 2000);
      assert.doesNotMatch(prompt, /Bearer|stack trace|thinking\.reasoning|tool output/i);
    } finally { close(value); }
  }
});

test("busy source preserves queue order; stopped source drops terminally without replay", async () => {
  const busyValue = fixture();
  try {
    busyValue.sessions.set(source.id, { ...source, busy: true });
    const { callbackId } = await createRequest(busyValue);
    busyValue.integration.noteTargetProviderStart(callbackId, { targetProviderTurnId: "busy-target-turn" });
    commitSuccessTruth(busyValue, "busy-target-turn");
    const queued = await busyValue.integration.observeTargetTruth(callbackId);
    assert.equal(queued.callback_state, "source_queued");
    assert.equal(busyValue.providerDeliveries.at(-1).result.state, "queued");
  } finally { close(busyValue); }
  const stoppedValue = fixture();
  try {
    const { callbackId } = await createRequest(stoppedValue);
    stoppedValue.integration.noteTargetProviderStart(callbackId, { targetProviderTurnId: "stopped-target-turn" });
    commitSuccessTruth(stoppedValue, "stopped-target-turn");
    stoppedValue.sessions.delete(source.id);
    const dropped = await stoppedValue.integration.observeTargetTruth(callbackId);
    assert.equal(dropped.callback_state, "dropped_source_stopped");
    stoppedValue.sessions.set(source.id, source);
    assert.equal((await stoppedValue.integration.deliverReady(callbackId)).disposition, "source_stopped_no_replay");
  } finally { close(stoppedValue); }
});

test("cancel race has one winner and never interrupts target", async () => {
  const value = fixture();
  try {
    const { callbackId } = await createRequest(value);
    const cancel = await value.integration.cancel(callbackId, { relatedSessionId: source.id });
    assert.equal(cancel.final_state, "cancelled");
    assert.equal(cancel.target_interrupted, false);
    assert.equal(value.providerDeliveries.length, 1);
  } finally { close(value); }
});

test("source dispatch cancellation waits for provider proof before durable success", async () => {
  let resolveProviderCancellation;
  const value = fixture({
    cancelProviderDelivery: () =>
      new Promise((resolve) => {
        resolveProviderCancellation = resolve;
      }),
  });
  try {
    const { callbackId } = await createRequest(value);
    value.integration.noteTargetProviderStart(callbackId, {
      targetProviderTurnId: "cancel-barrier-target-turn",
    });
    commitSuccessTruth(value, "cancel-barrier-target-turn");
    await value.integration.observeTargetTruth(callbackId);
    assert.equal(
      value.store.getInternal(callbackId).source_dispatch_state,
      "dispatch_invoked",
    );

    let settled = false;
    const cancellation = value.integration
      .cancel(callbackId, { relatedSessionId: source.id })
      .then((receipt) => {
        settled = true;
        return receipt;
      });
    await Promise.resolve();
    assert.equal(
      settled,
      false,
      "socket-write/acceptance-unknown cannot be reported as cancellation success",
    );
    assert.equal(value.store.getInternal(callbackId).callback_state, "source_queued");

    resolveProviderCancellation({ status: "pending_message_cancelled" });
    const receipt = await cancellation;
    assert.equal(receipt.final_state, "cancelled");
    assert.equal(receipt.target_interrupted, false);
    assert.equal(value.store.countSourceProviderTurns(callbackId), 0);
  } finally { close(value); }
});

test("true source turn start wins a concurrent cancellation exactly once", async () => {
  let rejectProviderCancellation;
  const value = fixture({
    cancelProviderDelivery: () =>
      new Promise((_resolve, reject) => {
        rejectProviderCancellation = reject;
      }),
  });
  try {
    const { callbackId } = await createRequest(value);
    value.integration.noteTargetProviderStart(callbackId, {
      targetProviderTurnId: "start-winner-target-turn",
    });
    commitSuccessTruth(value, "start-winner-target-turn");
    await value.integration.observeTargetTruth(callbackId);

    const cancellation = value.integration.cancel(callbackId, {
      relatedSessionId: source.id,
    });
    await Promise.resolve();
    const delivered = value.integration.noteSourceProviderStart(callbackId, {
      sourceProviderTurnId: "source-start-won-race",
    });
    assert.equal(delivered.callback_state, "delivered");
    rejectProviderCancellation(new Error("too late: provider turn started"));

    const receipt = await cancellation;
    assert.equal(receipt.disposition, "already_delivered");
    assert.equal(receipt.final_state, "delivered");
    assert.equal(value.store.countCallbackResultEvents(callbackId), 1);
    assert.equal(value.store.countSourceProviderTurns(callbackId), 1);
  } finally { close(value); }
});

test("generic request loss preserves durable acceptance-unknown until later start evidence", async () => {
  const value = fixture({
    cancelProviderDelivery: async () => {
      const error = new Error("provider acceptance is unknown");
      error.code = "PROVIDER_ACCEPTANCE_UNKNOWN";
      throw error;
    },
  });
  try {
    const { callbackId } = await createRequest(value);
    value.integration.noteTargetProviderStart(callbackId, {
      targetProviderTurnId: "unknown-target-turn",
    });
    commitSuccessTruth(value, "unknown-target-turn");
    await value.integration.observeTargetTruth(callbackId);

    const receipt = await value.integration.cancel(callbackId, {
      relatedSessionId: source.id,
    });
    assert.equal(receipt.disposition, "acceptance_unknown");
    assert.equal(receipt.final_state, "source_queued");
    assert.equal(receipt.provider_acceptance, "unknown");
    const durableUnknown = value.store.getInternal(callbackId);
    assert.equal(durableUnknown.callback_state, "source_queued");
    assert.equal(durableUnknown.source_dispatch_state, "cancel_requested");
    assert.equal(durableUnknown.delivery_winner, null);
    assert.equal(value.store.countSourceProviderTurns(callbackId), 0);
    const repeatedHttpTruth = await value.integration.cancel(callbackId, {
      relatedSessionId: source.id,
    });
    assert.equal(repeatedHttpTruth.disposition, "acceptance_unknown");
    assert.equal(repeatedHttpTruth.final_state, "source_queued");
    assert.equal(repeatedHttpTruth.delivery_winner, null);
    assert.equal(repeatedHttpTruth.provider_acceptance, "unknown");

    const started = value.integration.noteSourceProviderStart(callbackId, {
      sourceProviderTurnId: "turn-after-unknown-response",
    });
    assert.equal(started.callback_state, "delivered");
    assert.equal(started.delivery_winner, "source_delivery");
    assert.equal(value.store.countSourceProviderTurns(callbackId), 1);
    assert.equal(value.store.countCallbackResultEvents(callbackId), 1);
  } finally { close(value); }
});

test("restart reconciliation resolves a durable unknown cancellation from canonical provider history", async () => {
  for (const accepted of [false, true]) {
    const value = fixture({
      cancelProviderDelivery: async () => {
        const error = new Error("provider acceptance is unknown");
        error.code = "PROVIDER_ACCEPTANCE_UNKNOWN";
        throw error;
      },
      reconcileProviderCancellation: async ({ messageId, providerText }) => {
        assert.match(messageId, /^p203_result_/);
        assert.match(providerText, /^\[Oysterun Complete message\]/);
        return accepted
          ? {
              status: "provider_turn_started",
              message_id: messageId,
              provider_turn_id: "persisted-provider-turn-after-restart",
            }
          : {
              status: "pending_message_cancelled",
              message_id: messageId,
              canonical_absence_proof: true,
            };
      },
    });
    try {
      const { callbackId } = await createRequest(value);
      value.integration.noteTargetProviderStart(callbackId, {
        targetProviderTurnId: `restart-resolution-target-${accepted}`,
      });
      commitSuccessTruth(value, `restart-resolution-target-${accepted}`);
      await value.integration.observeTargetTruth(callbackId);
      const pending = await value.integration.cancel(callbackId, {
        relatedSessionId: source.id,
      });
      assert.equal(pending.disposition, "acceptance_unknown");
      assert.equal(
        value.store.getInternal(callbackId).source_dispatch_state,
        "cancel_requested",
      );

      await value.integration.reconcileSourceReady(source.id);
      const resolved = value.store.getInternal(callbackId);
      assert.equal(resolved.callback_state, accepted ? "delivered" : "cancelled");
      assert.equal(resolved.delivery_winner, accepted ? "source_delivery" : "cancel");
      assert.equal(value.store.countSourceProviderTurns(callbackId), accepted ? 1 : 0);
      assert.equal(value.store.countCallbackResultEvents(callbackId), 1);
    } finally { close(value); }
  }
});

test("startup re-enters acceptance-unknown and provider-accepted callback dispatch without duplicating Matrix truth", async () => {
  const value = fixture();
  try {
    const { callbackId } = await createRequest(value);
    value.integration.noteTargetProviderStart(callbackId, {
      targetProviderTurnId: "restore-reentry-target-turn",
    });
    commitSuccessTruth(value, "restore-reentry-target-turn");
    await value.integration.observeTargetTruth(callbackId);
    const invoked = value.store.getInternal(callbackId);
    assert.equal(invoked.source_dispatch_state, "dispatch_invoked");
    assert.equal(value.providerDeliveries.length, 2);
    assert.equal(value.store.countCallbackResultEvents(callbackId), 1);

    await value.integration.reconcilePending();
    assert.equal(
      value.providerDeliveries.length,
      3,
      "acceptance-unknown is re-presented through the deterministic provider message",
    );
    assert.equal(value.store.countCallbackResultEvents(callbackId), 1);
    assert.equal(
      value.providerDeliveries[1].messageId,
      value.providerDeliveries[2].messageId,
    );

    value.store.markSourceProviderAccepted(callbackId, {
      dispatchToken: invoked.source_dispatch_token,
      acceptanceReceiptId: "provider-resume-ledger-receipt",
    });
    await value.integration.reconcileSourceReady(source.id);
    assert.equal(value.providerDeliveries.length, 4);
    assert.equal(value.store.countCallbackResultEvents(callbackId), 1);

    const delivered = value.integration.noteSourceProviderStart(callbackId, {
      sourceProviderTurnId: "restored-exact-provider-turn",
    });
    assert.equal(delivered.callback_state, "delivered");
    assert.equal(value.store.countSourceProviderTurns(callbackId), 1);
    await value.integration.reconcilePending();
    assert.equal(value.providerDeliveries.length, 4);
  } finally { close(value); }
});

test("restart rebuilds callback intake cancellation state from canonical Matrix truth", () => {
  const callbackId = "callback-intake-restore";
  const messageId = "p203_result_intake_restore";
  const eventId = "$matrix-intake-restore";
  const content = {
    msgtype: "m.text",
    body: "restored callback body",
    "org.oysterun.semantic.v1": {
      host_session_id: source.id,
      matrix_room_id: sourceRoom,
      client_request_id: messageId,
      delivery_kind: "callback_result",
      callback_requested: false,
      callback_id: callbackId,
    },
  };
  const restored = restoreRouteCHost2IntakeFromCommittedMatrixEvent({
    hostSessionId: source.id,
    matrixUserId: `@${source.agentId}:oysterun.local`,
    matrixRoomId: sourceRoom,
    txnId: messageId,
    serverEventId: eventId,
    content,
  });
  assert.equal(restored.host2_intake_state, "host2_queued");
  assert.equal(restored.cancelable, true);
  assert.equal(restored.matrix_server_event_id, eventId);
  const claimed = claimRouteCHost2IntakeForProviderDelivery({
    hostSessionId: source.id,
    matrixRoomId: sourceRoom,
    serverEventId: eventId,
    providerId: "codex",
  });
  assert.equal(claimed.claimed, true);
  assert.equal(claimed.proof.agent_turn_started, false);
  assert.equal(claimed.proof.cancelable, true);
});

test("notification availability is irrelevant and callback delivery cannot recurse", async () => {
  const value = fixture();
  try {
    const { callbackId } = await createRequest(value);
    value.integration.noteTargetProviderStart(callbackId, { targetProviderTurnId: "notification-off-turn" });
    commitSuccessTruth(value, "notification-off-turn");
    const result = await value.integration.observeTargetTruth(callbackId, { notificationsEnabled: false, cloudAvailable: false });
    assert.equal(result.callback_state, "source_queued");
    assert.equal(value.matrixWrites.at(-1).correlation.callback_requested, false);
    assert.equal(value.integration.planSend({ auth, targetSession: target, text: "internal", deliveryKind: "callback_result", callerPayload: {} }).callback_requested, false);
  } finally { close(value); }
});

test("provider headers derive from immutable canonical correlation", () => {
  assert.equal(formatCallbackSessionMessage({
    sourceSessionName: "Source Truth", messageId: "message-1", callbackRequested: true, callbackId: "callback-1", body: "body",
  }), "[Oysterun Session message]\nFrom session: Source Truth\nMessage ID: message-1\nCallback requested: yes\nCallback ID: callback-1\n---\nbody");
  assert.match(formatCallbackResultMessage({
    replyToMessageId: "message-1", targetSessionName: "Target Truth", callbackId: "callback-1", outcome: "completed", body: "exact",
  }), /^\[Oysterun Complete message\]\nThis is the callback for message: message-1\nFrom session: Target Truth[\s\S]*Outcome: completed[\s\S]*---\nexact/);
});

test("SessionManager preserves callback kind and correlation through canonical outbox normalization", () => {
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath() });
  const correlation = {
    callback_id: "callback-1",
    callback_requested: true,
    source_session_id: "source-session",
    target_session_id: "target-session",
  };
  const normalized = manager.normalizeRouteCMatrixDelivery({
    host_session_id: "target-session",
    matrix_room_id: "!target:oysterun.local",
    source_user_event_id: "$request",
    delivery_kind: "cross_session",
    session_correlation: correlation,
  });
  assert.equal(normalized.delivery_kind, "cross_session");
  assert.deepEqual(normalized.session_correlation, correlation);
  assert.notEqual(normalized.session_correlation, correlation);
});

test("P86 callback get/list/cancel use the canonical authenticated JSON API", async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok" }) };
  };
  const base = {
    host: "https://host.test",
    token: "redacted",
    sessionId: "source-session",
  };
  await dispatchProductCommand({ module: "chat", action: "callback", rest: ["get"], options: { ...base, id: "callback-1" }, env: {}, fetchFn });
  await dispatchProductCommand({ module: "chat", action: "callback", rest: ["list"], options: { ...base, state: "pending", limit: "10", cursor: "cursor-1" }, env: {}, fetchFn });
  await dispatchProductCommand({ module: "chat", action: "callback", rest: ["cancel"], options: { ...base, id: "callback-1" }, env: {}, fetchFn });
  assert.match(calls[0].url, /\/session\/callback\?id=callback-1&session_id=source-session$/);
  assert.match(calls[1].url, /\/session\/callbacks\?.*session_id=source-session.*state=pending.*limit=10.*cursor=cursor-1/);
  assert.equal(calls[2].url, "https://host.test/session/callback/cancel");
  assert.deepEqual(calls[2].body, {
    callback_id: "callback-1",
    session_id: "source-session",
  });
});
