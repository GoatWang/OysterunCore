// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

import { TelegramMockAdapter } from "./telegram-adapter.mjs";
import { createTelegramBridgeManager } from "./telegram-bridge.mjs";

const PROVIDER_COMPLETION_MARKER =
  "oysterun_provider_complete_message_notification_v1";

function transcriptUser({ provider, sourceUserEventId }) {
  return {
    seq: 1,
    matrix_event_id: sourceUserEventId,
    role: "user",
    text: `Run the ${provider} report`,
    semantic_type: "message.user",
  };
}

function transcriptAssistant({
  seq,
  provider,
  providerTurnId,
  sourceUserEventId,
  text,
  lifecycle = "provider_response_committed",
}) {
  return {
    seq,
    matrix_event_id: `$${provider}-assistant-${seq}`,
    role: "assistant",
    text,
    semantic_type: "message.assistant",
    lifecycle,
    semantic_lifecycle: lifecycle,
    source_user_event_id: sourceUserEventId,
    provider_turn_id: providerTurnId,
    provider_completion_marker: PROVIDER_COMPLETION_MARKER,
    provider_completion_state: "pending_turn_completion",
  };
}

function transcriptCompletion({
  seq,
  provider,
  providerTurnId,
  sourceUserEventId,
  successful = true,
}) {
  return {
    seq,
    matrix_event_id: `$${provider}-completion-${seq}`,
    role: "control-status",
    text: "Provider turn completed.",
    semantic_type: "session_lifecycle",
    lifecycle: successful ? "completed" : "failed",
    source_user_event_id: sourceUserEventId,
    provider_turn_id: providerTurnId,
    provider_completion_turn_id: providerTurnId,
    provider_completion_marker: PROVIDER_COMPLETION_MARKER,
    provider_completion_state: successful ? "turn_completed" : "turn_failed",
    provider_completion_status: successful ? "completed" : "failed",
    provider_completion_success: successful,
  };
}

function createHarness({
  provider,
  messages,
  pageSize = 50,
  sendToolMessages = false,
}) {
  const adapter = new TelegramMockAdapter();
  const sourceUserEventId = `$${provider}-telegram-user`;
  const binding = {
    host_session_id: `${provider}-telegram-session`,
    host_agent_id: `${provider}-telegram-agent`,
    matrix_room_id: `!${provider}-telegram:oysterun.local`,
    matrix_user_id: `@${provider}-telegram:oysterun.local`,
  };
  const session = {
    id: binding.host_session_id,
    agentId: binding.host_agent_id,
    cwd: process.cwd(),
    provider,
    alive: true,
    telegramConfig: {
      enabled: true,
      sendToolMessages,
      botToken: `${provider}-telegram-token`,
      allowedUsers: ["."],
    },
  };
  const timers = [];
  const manager = createTelegramBridgeManager({
    adapter,
    autoStartPolling: false,
    setTimeoutFn(callback, delayMs) {
      const timer = { callback, delayMs, id: timers.length + 1 };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn(timer) {
      if (timer) timer.cleared = true;
    },
    getSession: () => session,
    getBinding: () => binding,
    readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
    readTranscriptMessagesAfter: async ({ afterSeq }) => {
      const page = messages
        .filter((message) => message.seq > afterSeq)
        .slice(0, pageSize);
      return {
        messages: page,
        sync: {
          next_after_seq:
            page.length > 0 ? page[page.length - 1].seq : afterSeq,
          latest_seq:
            messages.length > 0 ? messages[messages.length - 1].seq : afterSeq,
          has_more:
            page.length > 0 &&
            page[page.length - 1].seq < messages[messages.length - 1].seq,
        },
      };
    },
    commitMatrixUserMessage: async () => ({
      event_id: sourceUserEventId,
      txn_id: `${provider}-telegram-txn`,
      matrix_user_id: binding.matrix_user_id,
    }),
    deliverMatrixUserEvent: async () => ({ delivered: true }),
    logger: { log() {}, info() {}, warn() {} },
  });
  return {
    adapter,
    binding,
    manager,
    messages,
    provider,
    session,
    sourceUserEventId,
    timers,
  };
}

async function startTelegramTurn(harness) {
  await harness.manager.ensureSession(harness.session, "p013_test");
  harness.adapter.queueMessage({
    updateId: 1,
    chatId: `${harness.provider}-owner-chat`,
    text: `Run the ${harness.provider} report`,
    fromId: "owner",
  });
  await harness.manager.pollSession(harness.session.id, {
    timeoutSeconds: 0,
  });
}

function outboundOperations(adapter) {
  return adapter
    .getSentMessages()
    .filter((operation) => operation.operation !== "sendChatAction");
}

async function testProviderAssistantMessageBoxes(provider) {
  const sourceUserEventId = `$${provider}-telegram-user`;
  const providerTurnId = `${provider}-provider-turn`;
  const messages = [
    transcriptUser({ provider, sourceUserEventId }),
    transcriptAssistant({
      seq: 2,
      provider,
      providerTurnId,
      sourceUserEventId,
      text: `${provider} first assistant message`,
    }),
    transcriptAssistant({
      seq: 3,
      provider,
      providerTurnId,
      sourceUserEventId,
      text: `${provider} second assistant message`,
    }),
    transcriptCompletion({
      seq: 4,
      provider,
      providerTurnId,
      sourceUserEventId,
    }),
  ];
  const harness = createHarness({ provider, messages });
  await startTelegramTurn(harness);

  const operations = outboundOperations(harness.adapter);
  const assistantMessages = operations.filter(
    (operation) => operation.kind === "assistant_message"
  );
  assert.equal(
    assistantMessages.length,
    2,
    `${provider} must send one Telegram message box per assistant event`
  );
  assert.match(assistantMessages[0].text, /first assistant message/);
  assert.match(assistantMessages[1].text, /second assistant message/);
  assert.equal(
    operations.some(
      (operation) =>
        operation.operation === "editMessageText" ||
        operation.operation === "deleteMessage"
    ),
    false,
    `${provider} must not edit or delete assistant message boxes`
  );
  assert.equal(
    harness.manager.listeners.get(harness.session.id)?.outboundTurnActive,
    false
  );
  assert.equal(
    harness.manager.listeners.get(harness.session.id)?.typingIndicator?.active,
    false
  );
  assert.equal(
    harness.manager.runtimeStatus(harness.session.id)
      .last_outbound_finalization?.outcome,
    "provider_turn_completed_after_assistant_delivery"
  );

  await harness.manager.flushOutboundTranscript(harness.session.id);
  assert.equal(
    outboundOperations(harness.adapter).filter(
      (operation) => operation.kind === "assistant_message"
    ).length,
    2,
    `${provider} duplicate flush must not resend assistant messages`
  );
}

await testProviderAssistantMessageBoxes("claude");
await testProviderAssistantMessageBoxes("codex");

{
  const harness = createHarness({ provider: "typing-retry", messages: [] });
  await harness.manager.ensureSession(harness.session, "typing_retry_test");
  const state = harness.manager.listeners.get(harness.session.id);
  const turn = {
    sourceUserEventId: "$typing-retry-turn",
    typingIndicator: { active: true, timer: null, fatalError: null },
  };
  state.outboundTurns.set(turn.sourceUserEventId, turn);
  const warnings = [];
  harness.manager.logger = {
    warn(message) {
      warnings.push(message);
    },
  };
  harness.manager.tickTypingIndicator = async () => {
    throw new Error("temporary Telegram transport failure");
  };

  harness.manager.scheduleTypingIndicator(state, turn);
  assert.equal(harness.timers.length, 1);
  harness.timers[0].callback();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /temporary Telegram transport failure/);
  assert.equal(
    harness.timers.length,
    2,
    "a transient async tick failure must be contained and retried"
  );
}

{
  const provider = "claude-page";
  const sourceUserEventId = `$${provider}-telegram-user`;
  const providerTurnId = `${provider}-provider-turn`;
  const messages = [
    transcriptUser({ provider, sourceUserEventId }),
    transcriptAssistant({
      seq: 2,
      provider,
      providerTurnId,
      sourceUserEventId,
      text: "first page assistant message",
    }),
    transcriptAssistant({
      seq: 3,
      provider,
      providerTurnId,
      sourceUserEventId,
      text: "second page assistant message",
    }),
    transcriptCompletion({
      seq: 4,
      provider,
      providerTurnId,
      sourceUserEventId,
    }),
  ];
  const harness = createHarness({ provider, messages, pageSize: 2 });
  await startTelegramTurn(harness);
  assert.equal(
    harness.manager.listeners.get(harness.session.id)?.outboundTurnActive,
    true,
    "first transcript page must not finalize the turn"
  );
  assert.equal(
    outboundOperations(harness.adapter).filter(
      (operation) => operation.kind === "assistant_message"
    ).length,
    1
  );
  await harness.manager.flushOutboundTranscript(harness.session.id);
  const assistantMessages = outboundOperations(harness.adapter).filter(
    (operation) => operation.kind === "assistant_message"
  );
  assert.equal(assistantMessages.length, 2);
  assert.match(assistantMessages[0]?.text || "", /first page assistant message/);
  assert.match(assistantMessages[1]?.text || "", /second page assistant message/);
  assert.equal(
    harness.manager.listeners.get(harness.session.id)?.outboundTurnActive,
    false
  );
}

{
  const provider = "codex-explicit-final";
  const sourceUserEventId = `$${provider}-telegram-user`;
  const providerTurnId = `${provider}-provider-turn`;
  const messages = [
    transcriptUser({ provider, sourceUserEventId }),
    transcriptAssistant({
      seq: 2,
      provider,
      providerTurnId,
      sourceUserEventId,
      text: "explicit final metadata is still an assistant message",
      lifecycle: "final",
    }),
  ];
  const harness = createHarness({ provider, messages });
  await startTelegramTurn(harness);
  assert.equal(
    outboundOperations(harness.adapter).filter(
      (operation) => operation.kind === "assistant_message"
    ).length,
    1,
    "assistant final metadata must send its own box without completing the turn"
  );
  assert.equal(
    harness.manager.listeners.get(harness.session.id)?.outboundTurnActive,
    true
  );
  messages.push(
    transcriptCompletion({
      seq: 3,
      provider,
      providerTurnId,
      sourceUserEventId,
    })
  );
  await harness.manager.flushOutboundTranscript(harness.session.id);
  assert.equal(
    outboundOperations(harness.adapter).filter(
      (operation) => operation.kind === "assistant_message"
    ).length,
    1
  );
}

{
  const provider = "claude-failed";
  const sourceUserEventId = `$${provider}-telegram-user`;
  const providerTurnId = `${provider}-provider-turn`;
  const messages = [
    transcriptUser({ provider, sourceUserEventId }),
    transcriptAssistant({
      seq: 2,
      provider,
      providerTurnId,
      sourceUserEventId,
      text: "assistant message before failed completion",
    }),
    transcriptCompletion({
      seq: 3,
      provider,
      providerTurnId,
      sourceUserEventId,
      successful: false,
    }),
  ];
  const harness = createHarness({ provider, messages });
  await startTelegramTurn(harness);
  assert.equal(
    outboundOperations(harness.adapter).filter(
      (operation) => operation.kind === "assistant_message"
    ).length,
    1
  );
  assert.equal(
    harness.manager.runtimeStatus(harness.session.id)
      .last_outbound_finalization?.outcome,
    "provider_turn_not_successful"
  );
  assert.equal(
    harness.manager.listeners.get(harness.session.id)?.outboundTurnActive,
    false
  );
}

{
  const provider = "codex-tool";
  const sourceUserEventId = `$${provider}-telegram-user`;
  const providerTurnId = `${provider}-provider-turn`;
  const messages = [
    transcriptUser({ provider, sourceUserEventId }),
    transcriptAssistant({
      seq: 2,
      provider,
      providerTurnId,
      sourceUserEventId,
      text: "assistant keeps its own Telegram message box",
    }),
    {
      seq: 3,
      matrix_event_id: "$codex-tool-result",
      role: "tool",
      text: "raw tool result must not replace assistant",
      semantic_type: "tool.result",
      source_user_event_id: sourceUserEventId,
      provider_turn_id: providerTurnId,
      tool_events: [
        {
          semantic_type: "tool.result",
          tool_call_id: "codex-tool-call",
          tool_name: "exec_command",
          lifecycle: "completed",
        },
      ],
    },
    transcriptCompletion({
      seq: 4,
      provider,
      providerTurnId,
      sourceUserEventId,
    }),
  ];
  const harness = createHarness({
    provider,
    messages,
    sendToolMessages: true,
  });
  await startTelegramTurn(harness);
  const assistant = outboundOperations(harness.adapter).find(
    (operation) => operation.kind === "assistant_message"
  );
  assert.match(assistant?.text || "", /assistant keeps its own Telegram message box/);
  assert.doesNotMatch(assistant?.text || "", /raw tool result/);
  assert.equal(
    outboundOperations(harness.adapter).some((operation) =>
      String(operation.text || "").includes("Provider turn completed")
    ),
    false,
    "completion lifecycle body must never be sent"
  );
}

console.log(
  "PASS P013 Telegram per-assistant-message delivery for Claude and Codex"
);
