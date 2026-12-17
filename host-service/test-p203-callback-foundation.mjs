// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import {
  CALLBACK_DELIVERY_KINDS,
  CALLBACK_STATES,
  CALLBACK_TARGET_OUTCOMES,
  classifyCallbackApplicability,
  createCallbackLifecycle,
  createCallbackRecordStore,
  createCallbackRequest,
  validateCallbackRecord,
} from "./callback-foundation.mjs";
import { dispatchProductCommand, parseCliArgv } from "./cli/product-cli.mjs";
import { buildOysterunSemanticMatrixContent } from "./matrix-event-writer.mjs";
import { routeCSessionDeliveryActorKey } from "./matrix-facade.mjs";

const sourceSession = Object.freeze({
  id: "session-source-immutable",
  sessionName: "Source snapshot",
  alive: true,
  runtimeCapabilityGrant: { token_hash: "current-grant-hash" },
});
const targetSession = Object.freeze({
  id: "session-target-immutable",
  sessionName: "Target snapshot",
  alive: true,
});
const runtimeAuth = Object.freeze({
  mode: "runtime_capability",
  grant: { grant_kind: "live_session", token_hash: "current-grant-hash" },
  scope: "session:send",
  actorSession: sourceSession,
});

function request(overrides = {}) {
  return createCallbackRequest(
    {
      auth: runtimeAuth,
      targetSession,
      messageId: "message-original-host",
      originalRequestMatrixEventId: "$matrix-original",
      deliveryKind: "cross_session",
      ...overrides,
    },
    { idFactory: () => "callback-opaque-host-generated" }
  );
}

function candidate({
  eventId = "$assistant-final",
  turnId = "target-turn-exact",
  semanticType = "message.assistant",
  body = "Exact final body\n\nNo truncation.",
  delta = false,
} = {}) {
  return {
    eventType: "m.room.message",
    matrixEventId: eventId,
    matrixRoomId: "!target-room:oysterun.local",
    hostSessionId: targetSession.id,
    contentBody: body,
    contentDelta: delta,
    semanticPayload: {
      semantic_type: semanticType,
      provider_turn_id: turnId,
      provider_completion_marker:
        "oysterun_provider_complete_message_notification_v1",
      provider_completion_state: "pending_turn_completion",
    },
  };
}

function completion({
  eventId = "$completion-exact",
  turnId = "target-turn-exact",
  status = "completed",
  failureClassification = null,
  errorOrigin = null,
  body = "",
  failureReason = null,
} = {}) {
  const successful = status === "completed";
  return {
    eventType: "m.room.message",
    matrixEventId: eventId,
    matrixRoomId: "!target-room:oysterun.local",
    hostSessionId: targetSession.id,
    contentBody: body,
    semanticPayload: {
      provider_completion_marker:
        "oysterun_provider_complete_message_notification_v1",
      provider_completion_turn_id: turnId,
      provider_completion_state: successful ? "turn_completed" : "turn_failed",
      provider_completion_success: successful,
      provider_completion_status: status,
      failure_classification: failureClassification,
      error_origin: errorOrigin,
      failure_reason: failureReason,
    },
  };
}

test("callback schema keeps every identity, state, and outcome domain distinct", () => {
  assert.deepEqual(CALLBACK_STATES, [
    "waiting_target",
    "result_ready",
    "source_queued",
    "delivered",
    "cancelled",
    "dropped_source_stopped",
    "failed",
  ]);
  assert.deepEqual(CALLBACK_TARGET_OUTCOMES, [
    "completed",
    "failed",
    "interrupted",
    "cancelled",
    "completed_without_message",
    "delivery_failed_before_start",
  ]);
  assert.deepEqual(CALLBACK_DELIVERY_KINDS, [
    "cross_session",
    "callback_result",
  ]);
  const record = request();
  assert.equal(record.callback_id, "callback-opaque-host-generated");
  assert.equal(record.callback_result_message_id, null);
  assert.equal(record.reply_to_message_id, "message-original-host");
  assert.equal(record.original_request_matrix_event_id, "$matrix-original");
  assert.equal(record.source_session_id, sourceSession.id);
  assert.equal(record.source_session_name, sourceSession.sessionName);
  assert.equal(record.target_session_id, targetSession.id);
  assert.equal(record.target_session_name, targetSession.sessionName);
  assert.equal(record.callback_state, "waiting_target");
  assert.equal(record.target_outcome, null);
  assert.notEqual(record.callback_id, record.reply_to_message_id);
  assert.equal(validateCallbackRecord(record), record);
});

test("source and callback identities are Host-derived and forged caller fields fail closed", () => {
  for (const forged of [
    { source_session_id: "forged" },
    { source_session_name: "forged" },
    { nickname: "forged attribution" },
    { message_id: "forged" },
    { callback_id: "forged" },
    { callback_result_message_id: "forged" },
  ]) {
    assert.throws(() => request({ callerPayload: forged }), /caller.*identity|forbidden/i);
  }
  assert.throws(
    () => request({
      auth: {
        ...runtimeAuth,
        grant: { ...runtimeAuth.grant, token_hash: "stale-grant-hash" },
      },
    }),
    /current.*live.Session|runtime capability/i
  );
});

test("applicability defaults only exact authenticated cross-Session product sends", () => {
  assert.deepEqual(
    classifyCallbackApplicability({
      auth: runtimeAuth,
      targetSession,
      deliveryKind: "cross_session",
      noCallback: false,
    }),
    { callback_requested: true, reason: "eligible_cross_session_send" }
  );
  assert.deepEqual(
    classifyCallbackApplicability({
      auth: runtimeAuth,
      targetSession,
      deliveryKind: "cross_session",
      noCallback: true,
    }),
    { callback_requested: false, reason: "callback_explicitly_disabled" }
  );

  const exclusions = [
    ["dashboard", { auth: { mode: "dashboard" } }],
    ["external_operator", { auth: { mode: "external_operator" } }],
    ["same_session", { targetSession: sourceSession }],
    ["callback_result", { deliveryKind: "callback_result" }],
    ["loop", { deliveryKind: "loop" }],
    ["scheduler", { deliveryKind: "scheduler" }],
    ["telegram", { deliveryKind: "telegram" }],
    ["local_skill", { deliveryKind: "local_skill" }],
    ["host_internal", { deliveryKind: "host_internal" }],
  ];
  for (const [reason, overrides] of exclusions) {
    const result = classifyCallbackApplicability({
      auth: runtimeAuth,
      targetSession,
      deliveryKind: "cross_session",
      noCallback: false,
      ...overrides,
    });
    assert.equal(result.callback_requested, false, reason);
    assert.equal(result.reason, reason);
  }
});

test("P86 accepts only exact --no-callback and emits deterministic request shapes", async () => {
  const parsed = parseCliArgv(["chat", "send", "--no-callback"]);
  assert.equal(parsed.options.callback, false);
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const callbackRequested = JSON.parse(init.body).callback_requested !== false;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(
        callbackRequested
          ? {
              status: "queued",
              callback_requested: true,
              callback_id: "callback-opaque-host-generated",
              callback_state: "waiting_target",
              source_session_id: sourceSession.id,
              target_session_id: targetSession.id,
              message_id: "message-original-host",
              matrix_event_id: "$matrix-original",
            }
          : {
              status: "queued",
              callback_requested: false,
              message_id: "message-original-host",
              matrix_event_id: "$matrix-original",
            }
      ),
    };
  };
  const defaultReceipt = await dispatchProductCommand({
    module: "chat",
    action: "send",
    rest: [],
    options: { host: "https://host.test", token: "token", sessionRef: "Target", text: "hi" },
    env: {},
    fetchFn,
  });
  const oneWayReceipt = await dispatchProductCommand({
    module: "chat",
    action: "send",
    rest: [],
    options: {
      host: "https://host.test",
      token: "token",
      sessionRef: "Target",
      text: "hi",
      callback: false,
    },
    env: {},
    fetchFn,
  });
  assert.equal(Object.hasOwn(calls[0].body, "callback_requested"), false);
  assert.equal(calls[1].body.callback_requested, false);
  assert.equal(defaultReceipt.callback_requested, true);
  assert.equal(defaultReceipt.callback_state, "waiting_target");
  assert.equal(defaultReceipt.callback_id, "callback-opaque-host-generated");
  assert.equal(oneWayReceipt.callback_requested, false);
  assert.equal(Object.hasOwn(oneWayReceipt, "callback_id"), false);
  await assert.rejects(
    dispatchProductCommand({
      module: "chat", action: "send", rest: [],
      options: { host: "https://host.test", token: "token", sessionRef: "Target", text: "hi", no_callback: true },
      env: {}, fetchFn,
    }),
    /--no_callback.*unsupported/i
  );
  await assert.rejects(
    dispatchProductCommand({
      module: "chat", action: "send", rest: [],
      options: { host: "https://host.test", token: "token", sessionRef: "Target", text: "hi", callback: "terminal" },
      env: {}, fetchFn,
    }),
    /callback mode.*unsupported/i
  );
});

test("Matrix semantic writer validates cross-session and callback-result correlation", () => {
  assert.equal(routeCSessionDeliveryActorKey(), "human");
  assert.equal(routeCSessionDeliveryActorKey("cross_session"), "host");
  assert.equal(routeCSessionDeliveryActorKey("callback_result"), "host");
  const cross = buildOysterunSemanticMatrixContent({
    semanticType: "message.user",
    body: "body remains unchanged",
    correlation: {
      host_session_id: targetSession.id,
      delivery_kind: "cross_session",
      source_session_id: sourceSession.id,
      source_session_name: sourceSession.sessionName,
      target_session_id: targetSession.id,
      target_session_name: targetSession.sessionName,
      host_message_id: "message-original-host",
      callback_requested: true,
      callback_id: "callback-opaque-host-generated",
    },
  });
  const semantic = cross["org.oysterun.semantic.v1"];
  assert.equal(cross.body, "body remains unchanged");
  assert.equal(semantic.delivery_kind, "cross_session");
  assert.equal(semantic.source_session_id, sourceSession.id);
  assert.equal(semantic.callback_requested, true);
  assert.throws(
    () => buildOysterunSemanticMatrixContent({
      semanticType: "message.user", body: "x",
      correlation: { delivery_kind: "cross_session", callback_requested: true },
    }),
    /cross_session.*requires/i
  );
  assert.throws(
    () => buildOysterunSemanticMatrixContent({
      semanticType: "message.user", body: "x",
      correlation: { delivery_kind: "callback_result", callback_requested: true },
    }),
    /callback_result.*never.*callback/i
  );
  const callbackResult = buildOysterunSemanticMatrixContent({
    semanticType: "message.user",
    body: "exact callback body",
    correlation: {
      delivery_kind: "callback_result",
      source_session_id: targetSession.id,
      source_session_name: targetSession.sessionName,
      target_session_id: sourceSession.id,
      target_session_name: sourceSession.sessionName,
      callback_requested: false,
      callback_id: "callback-opaque-host-generated",
      callback_result_message_id: "callback-result-message",
      reply_to_message_id: "message-original-host",
      original_request_matrix_event_id: "$matrix-original",
      target_provider_turn_id: "target-turn-exact",
      target_completion_event_id: "$completion-exact",
      target_result_event_id: "$assistant-final",
      callback_state: "source_queued",
      target_outcome: "completed",
    },
  })["org.oysterun.semantic.v1"];
  assert.equal(callbackResult.callback_requested, false);
  assert.equal(callbackResult.callback_result_message_id, "callback-result-message");
  assert.equal(callbackResult.target_completion_event_id, "$completion-exact");
  assert.equal(callbackResult.target_result_event_id, "$assistant-final");
  assert.throws(
    () => buildOysterunSemanticMatrixContent({
      semanticType: "message.user", body: "x",
      correlation: {
        delivery_kind: "callback_result",
        source_session_id: targetSession.id,
        source_session_name: targetSession.sessionName,
        target_session_id: sourceSession.id,
        target_session_name: sourceSession.sessionName,
        callback_requested: false,
      },
    }),
    /callback_result requires callback_id/i
  );
});

test("candidate/completion ordering, duplicate, and replay converge exactly once", () => {
  const first = createCallbackLifecycle(request()).bindTargetTurn("target-turn-exact");
  assert.equal(first.observeCandidate(candidate()).disposition, "candidate_accepted");
  assert.equal(first.observeCandidate(candidate()).disposition, "duplicate_candidate_ignored");
  assert.equal(first.observeCompletion(completion()).disposition, "result_ready");
  assert.equal(first.observeCompletion(completion()).disposition, "duplicate_completion_ignored");
  assert.equal(first.record.callback_state, "result_ready");
  assert.equal(first.record.target_outcome, "completed");
  assert.equal(first.record.target_result_event_id, "$assistant-final");
  assert.equal(first.record.result_body, "Exact final body\n\nNo truncation.");

  const reverse = createCallbackLifecycle(request()).bindTargetTurn("target-turn-exact");
  assert.equal(reverse.observeCompletion(completion()).disposition, "completion_waiting_candidate");
  assert.equal(reverse.observeCandidate(candidate()).disposition, "result_ready");
  assert.equal(reverse.record.target_result_event_id, "$assistant-final");
});

test("duplicate callback requests use one durable-store identity", () => {
  const rows = new Map();
  const store = createCallbackRecordStore({
    findByRequestKey: (key) => rows.get(key) || null,
    insert: (record) => rows.set(record.callback_request_idempotency_key, record),
    update: (record) => rows.set(record.callback_request_idempotency_key, record),
  });
  const first = request();
  const retry = createCallbackRequest(
    {
      auth: runtimeAuth,
      targetSession,
      messageId: "message-original-host",
      originalRequestMatrixEventId: "$matrix-original",
      deliveryKind: "cross_session",
    },
    { idFactory: () => "different-random-id-on-retry" }
  );
  assert.equal(store.create(first).disposition, "callback_created");
  const duplicate = store.create(retry);
  assert.equal(duplicate.disposition, "duplicate_request_ignored");
  assert.equal(duplicate.record.callback_id, first.callback_id);
  assert.equal(rows.size, 1);
});

test("P203 projection ignores forbidden candidates and never falls back to adjacent messages", () => {
  const lifecycle = createCallbackLifecycle(request()).bindTargetTurn("target-turn-exact");
  const cases = [
    [candidate({ semanticType: "tool.result" }), "semantic_type_not_callback_success"],
    [candidate({ semanticType: "tool.failure" }), "semantic_type_not_callback_success"],
    [candidate({ semanticType: "thinking.reasoning" }), "semantic_type_not_callback_success"],
    [candidate({ delta: true }), "provider_output_delta_not_final"],
    [candidate({ eventId: "~local-echo" }), "matrix_event_id_local_echo"],
    [candidate({ turnId: "adjacent-turn" }), "provider_turn_mismatch"],
  ];
  for (const [event, disposition] of cases) {
    assert.equal(lifecycle.observeCandidate(event).disposition, disposition);
  }
  assert.equal(lifecycle.observeCompletion(completion()).disposition, "completion_waiting_candidate");
  assert.equal(lifecycle.finalizeCompletion().disposition, "result_ready");
  assert.equal(lifecycle.record.target_outcome, "completed_without_message");
  assert.equal(lifecycle.record.target_result_event_id, null);
  assert.equal(lifecycle.record.result_body, null);
});

test("P435 failed target reports explicit source and the redacted recorded reason", () => {
  const cases = [
    {
      classification: "provider_reported_error",
      origin: "provider_error",
      body: "Provider rejected the turn password=hunter2\nprivate detail",
      source: /provider-reported error/,
      reason: /Provider rejected the turn password=\[REDACTED\]/,
      absent: /hunter2|private detail/,
    },
    {
      classification: "provider_process_exited",
      origin: "provider_exit",
      body: "Provider exited with code=137, signal=SIGKILL",
      source: /provider process exit/,
      reason: /code=137, signal=SIGKILL/,
    },
    {
      classification: "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      origin: "oysterun_timing",
      body: "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      source: /Oysterun timing judgment/,
      reason: /claude_claimed_provider_turn_tool_result_no_assistant_completion/,
    },
    {
      classification: "new_unrecognized_failure_class",
      origin: "provider_runtime",
      body: "Unclassified failure from durable truth",
      source: /unknown \(classification: new_unrecognized_failure_class\)/,
      reason: /Unclassified failure from durable truth/,
    },
  ];
  for (const testCase of cases) {
    const lifecycle = createCallbackLifecycle(request()).bindTargetTurn("target-turn-exact");
    lifecycle.observeCandidate(candidate());
    assert.equal(lifecycle.observeCompletion(completion({
      status: "failed",
      failureClassification: testCase.classification,
      errorOrigin: testCase.origin,
      body: testCase.body,
    })).disposition, "result_ready");
    assert.equal(lifecycle.record.callback_state, "result_ready");
    assert.equal(lifecycle.record.target_outcome, "failed");
    assert.equal(lifecycle.record.target_result_event_id, "$assistant-final");
    assert.equal(lifecycle.record.result_body, null);
    assert.match(lifecycle.record.failure_summary, testCase.source);
    assert.match(lifecycle.record.failure_summary, testCase.reason);
    if (testCase.absent) assert.doesNotMatch(lifecycle.record.failure_summary, testCase.absent);
  }
});

test("P435 failed callback reason is bounded to one 200-character line", () => {
  const lifecycle = createCallbackLifecycle(request()).bindTargetTurn("target-turn-exact");
  const longReason = `Provider error ${"x".repeat(260)}\nsecond line must not appear`;
  assert.equal(lifecycle.observeCompletion(completion({
    status: "failed",
    failureClassification: "provider_reported_error",
    errorOrigin: "provider_error",
    body: longReason,
  })).disposition, "result_ready");
  const reason = lifecycle.record.failure_summary.split("Reason: ")[1];
  assert.equal(reason.length, 200);
  assert.match(reason, /…$/);
  assert.doesNotMatch(reason, /second line/);
});

test("P281 interrupted and cancelled targets still close without a requester Complete message", () => {
  for (const status of ["interrupted", "cancelled"]) {
    const lifecycle = createCallbackLifecycle(request()).bindTargetTurn("target-turn-exact");
    lifecycle.observeCandidate(candidate());
    assert.equal(lifecycle.observeCompletion(completion({ status })).disposition, "target_turn_closed_without_message");
    assert.equal(lifecycle.record.callback_state, "failed");
    assert.equal(lifecycle.record.target_outcome, status);
    assert.equal(lifecycle.record.target_result_event_id, "$assistant-final");
    assert.equal(lifecycle.record.result_body, null);
  }
  const preStart = createCallbackLifecycle(request());
  assert.equal(
    preStart.failBeforeTargetStart({ receiptId: "pre-start-receipt", summary: "safe" }).disposition,
    "result_ready"
  );
  assert.equal(preStart.record.target_outcome, "delivery_failed_before_start");
  assert.equal(preStart.record.target_delivery_failure_receipt_id, "pre-start-receipt");
  const internalFailure = createCallbackLifecycle(request());
  assert.equal(
    internalFailure.markFailed({ classification: "callback_store_write_failed" }).disposition,
    "failed"
  );
  assert.equal(internalFailure.record.callback_state, "failed");
  assert.equal(internalFailure.record.target_outcome, null);
});

test("required correlation fails closed at each lifecycle boundary", () => {
  for (const field of [
    "callback_id",
    "reply_to_message_id",
    "original_request_matrix_event_id",
    "source_session_id",
    "source_session_name",
    "target_session_id",
    "target_session_name",
  ]) {
    assert.throws(() => validateCallbackRecord({ ...request(), [field]: null }), new RegExp(field));
  }
  const ready = createCallbackLifecycle(request()).bindTargetTurn("target-turn-exact");
  ready.observeCandidate(candidate());
  ready.observeCompletion(completion());
  assert.throws(
    () => validateCallbackRecord({ ...ready.record, target_completion_event_id: null }),
    /target_completion_event_id/
  );
  assert.throws(
    () => validateCallbackRecord({ ...ready.record, target_provider_turn_id: null }),
    /target_provider_turn_id/
  );
});

test("cancel/delivery race has one idempotent winner", () => {
  const cancelled = createCallbackLifecycle(request());
  assert.equal(cancelled.cancel().disposition, "cancelled");
  assert.equal(cancelled.cancel().disposition, "already_cancelled");
  assert.equal(cancelled.queueSource({
    callbackResultMessageId: "callback-result-message",
    targetResultEventId: "$result",
  }).disposition, "cancelled_no_delivery");

  const queueThenCancel = createCallbackLifecycle(request()).bindTargetTurn("target-turn-exact");
  queueThenCancel.observeCandidate(candidate());
  queueThenCancel.observeCompletion(completion());
  queueThenCancel.queueSource({ callbackResultMessageId: "queued-result-message" });
  assert.equal(queueThenCancel.cancel().disposition, "cancelled");
  assert.equal(
    queueThenCancel.markDelivered({ sourceProviderTurnId: "too-late-source-turn" }).disposition,
    "cancelled_no_delivery"
  );

  const started = createCallbackLifecycle(request()).bindTargetTurn("target-turn-exact");
  started.observeCandidate(candidate());
  started.observeCompletion(completion());
  assert.equal(started.queueSource({ callbackResultMessageId: "callback-result-message" }).disposition, "source_queued");
  assert.equal(started.markDelivered({ sourceProviderTurnId: "source-turn" }).disposition, "delivered");
  assert.equal(started.cancel().disposition, "already_delivered");
  assert.equal(started.markDelivered({ sourceProviderTurnId: "source-turn" }).disposition, "duplicate_delivery_ignored");
});

test("stopped source drops terminally and never replays", () => {
  const lifecycle = createCallbackLifecycle(request()).bindTargetTurn("target-turn-exact");
  lifecycle.observeCandidate(candidate());
  lifecycle.observeCompletion(completion());
  assert.equal(lifecycle.dropSourceStopped().disposition, "dropped_source_stopped");
  assert.equal(lifecycle.record.callback_state, "dropped_source_stopped");
  assert.equal(lifecycle.queueSource({ callbackResultMessageId: "late" }).disposition, "source_stopped_no_replay");
});
