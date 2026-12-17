// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { projectOysterunCallbackSemanticHeader } from "../dev/client/web-chat/src/oysterun/OysterunCallbackSemanticHeader.js";

const hostSender = {
  semantic_type: "message.user",
  matrix_event_sender_actor_key: "host",
  matrix_event_sender_actor_kind: "host",
  matrix_sender_semantic_role_distinct: true,
};

const crossSession = {
  ...hostSender,
  delivery_kind: "cross_session",
  source_session_id: "source-a",
  source_session_name: "Session A",
  target_session_id: "target-b",
  target_session_name: "Session B",
  host_message_id: "message-exact-1",
  callback_requested: true,
  callback_id: "callback-exact-1",
};

const callbackResult = {
  ...hostSender,
  delivery_kind: "callback_result",
  source_session_id: "target-b",
  source_session_name: "Session B",
  target_session_id: "source-a",
  target_session_name: "Session A",
  callback_requested: false,
  callback_id: "callback-exact-1",
  callback_result_message_id: "result-exact-1",
  reply_to_message_id: "message-exact-1",
  original_request_matrix_event_id: "$request-exact-1",
  target_provider_turn_id: "turn-exact-1",
  target_completion_event_id: "$completion-exact-1",
  target_result_event_id: "$result-exact-1",
  callback_state: "source_queued",
  target_outcome: "completed",
};

test("cross-Session projection attributes the Host-authenticated source Session and exact IDs", () => {
  assert.deepEqual(projectOysterunCallbackSemanticHeader(crossSession), {
    kind: "session_message",
    title: "Session message",
    localizedTitle: "工作階段訊息",
    sourceSessionId: "source-a",
    sourceSessionName: "Session A",
    targetSessionId: "target-b",
    targetSessionName: "Session B",
    messageId: "message-exact-1",
    callbackRequested: true,
    callbackId: "callback-exact-1",
    stableKey: "session_message:message-exact-1",
  });
});

test("exact no-callback remains a Session message without callback identity", () => {
  assert.deepEqual(
    projectOysterunCallbackSemanticHeader({
      ...crossSession,
      callback_requested: false,
      callback_id: null,
    }),
    {
      kind: "session_message",
      title: "Session message",
      localizedTitle: "工作階段訊息",
      sourceSessionId: "source-a",
      sourceSessionName: "Session A",
      targetSessionId: "target-b",
      targetSessionName: "Session B",
      messageId: "message-exact-1",
      callbackRequested: false,
      callbackId: null,
      stableKey: "session_message:message-exact-1",
    },
  );
});

test("Complete-message projection preserves every distinct correlation identity", () => {
  assert.deepEqual(projectOysterunCallbackSemanticHeader(callbackResult), {
    kind: "complete_message",
    title: "Complete message",
    localizedTitle: "完成訊息",
    sourceSessionId: "target-b",
    sourceSessionName: "Session B",
    targetSessionId: "source-a",
    targetSessionName: "Session A",
    messageId: "result-exact-1",
    callbackId: "callback-exact-1",
    replyToMessageId: "message-exact-1",
    originalRequestMatrixEventId: "$request-exact-1",
    targetProviderTurnId: "turn-exact-1",
    targetCompletionEventId: "$completion-exact-1",
    targetResultEventId: "$result-exact-1",
    targetDeliveryFailureReceiptId: null,
    callbackState: "source_queued",
    targetOutcome: "completed",
    stableKey: "complete_message:callback-exact-1:result-exact-1",
  });
});

test("failure, interruption, and cancellation retain understandable distinct outcomes", () => {
  for (const outcome of ["failed", "interrupted", "cancelled"]) {
    const projection = projectOysterunCallbackSemanticHeader({
      ...callbackResult,
      target_outcome: outcome,
    });
    assert.equal(projection?.targetOutcome, outcome);
    assert.equal(projection?.kind, "complete_message");
  }
});

test("forged human attribution and incomplete correlation fail closed", () => {
  assert.equal(
    projectOysterunCallbackSemanticHeader({
      ...crossSession,
      matrix_event_sender_actor_key: "human",
    }),
    null,
  );
  assert.equal(
    projectOysterunCallbackSemanticHeader({
      ...crossSession,
      source_session_id: "",
    }),
    null,
  );
  assert.equal(
    projectOysterunCallbackSemanticHeader({ ...crossSession, callback_id: "" }),
    null,
  );
  assert.equal(
    projectOysterunCallbackSemanticHeader({
      ...callbackResult,
      reply_to_message_id: "",
    }),
    null,
  );
  assert.equal(
    projectOysterunCallbackSemanticHeader({
      ...callbackResult,
      target_completion_event_id: null,
      target_delivery_failure_receipt_id: null,
    }),
    null,
  );
});

test("other semantic rows never gain callback UI and duplicate projection is deterministic", () => {
  assert.equal(
    projectOysterunCallbackSemanticHeader({
      ...crossSession,
      delivery_kind: undefined,
    }),
    null,
  );
  assert.deepEqual(
    projectOysterunCallbackSemanticHeader(callbackResult),
    projectOysterunCallbackSemanticHeader({ ...callbackResult }),
  );
});

test("canonical renderer exposes accessible copy controls, stable DOM correlation, and localized labels", async () => {
  const source = await readFile(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const projectionSource = await readFile(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunCallbackSemanticHeader.js",
      import.meta.url,
    ),
    "utf8",
  );
  for (const marker of [
    "data-oysterun-callback-surface",
    "data-oysterun-original-message-id",
    "data-oysterun-callback-id",
    "Copy correlation ID",
  ])
    assert.ok(source.includes(marker), `missing ${marker}`);
  for (const marker of ["Complete message", "完成訊息", "Session message"])
    assert.ok(projectionSource.includes(marker), `missing ${marker}`);
});

test("semantic body remains on the unchanged shared Markdown render path", async () => {
  const source = await readFile(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /renderSemanticBody\(\)/);
  assert.match(source, /shared_message_render_body/);
  assert.doesNotMatch(source, /callbackBody.*innerHTML/i);
});
