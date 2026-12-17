// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

import { TelegramMockAdapter } from "./telegram-adapter.mjs";
import { createTelegramBridgeManager } from "./telegram-bridge.mjs";

// P348 Q8 / R3.2 / R3.3 for Telegram (Claude only): output that continues a Telegram turn while Claude's
// background work runs is held, and only the all-done message is sent; a turn Claude starts by itself sends only
// its all-done message and only when it completes successfully. Where it goes is P360's rule (it replaced P348
// R3.3/Q8 "the Session's last Telegram chat"): the chats of the prompts that started the reported tasks, and none
// for a schedule fire (test-p360-claude-task-source-telegram.mjs). Ordinary turns are unchanged.

const MARKER = "oysterun_provider_complete_message_notification_v1";
const SOURCE = "$p348-telegram-user";
const TURN = "p348-provider-turn";
let seq = 0;

const user = () => ({ seq: ++seq, matrix_event_id: SOURCE, role: "user", text: "Start the job", semantic_type: "message.user" });
const assistant = (text, extra = {}) => ({
  seq: ++seq,
  matrix_event_id: `$p348-assistant-${seq}`,
  role: "assistant",
  text,
  semantic_type: "message.assistant",
  lifecycle: "provider_response_committed",
  semantic_lifecycle: "provider_response_committed",
  source_user_event_id: SOURCE,
  provider_turn_id: TURN,
  provider_completion_marker: MARKER,
  provider_completion_state: "pending_turn_completion",
  ...extra,
});
const completion = (extra = {}, successful = true) => ({
  seq: ++seq,
  matrix_event_id: `$p348-completion-${seq}`,
  role: "control-status",
  text: "Provider turn completed.",
  semantic_type: "session_lifecycle",
  lifecycle: successful ? "completed" : "failed",
  source_user_event_id: SOURCE,
  provider_turn_id: TURN,
  provider_completion_turn_id: TURN,
  provider_completion_marker: MARKER,
  provider_completion_state: successful ? "turn_completed" : "turn_failed",
  provider_completion_status: successful ? "completed" : "failed",
  provider_completion_success: successful,
  ...extra,
});
const own = (turnId) => ({ provider_turn_id: turnId, provider_completion_turn_id: turnId, claude_initiated: true });

function createHarness(messages) {
  const adapter = new TelegramMockAdapter();
  const binding = {
    host_session_id: "p348-telegram-session",
    host_agent_id: "p348-telegram-agent",
    matrix_room_id: "!p348-telegram:oysterun.local",
    matrix_user_id: "@p348-telegram:oysterun.local",
  };
  const session = {
    id: binding.host_session_id,
    agentId: binding.host_agent_id,
    cwd: process.cwd(),
    provider: "claude",
    alive: true,
    telegramConfig: { enabled: true, sendToolMessages: false, botToken: "p348-telegram-token", allowedUsers: ["."] },
  };
  const manager = createTelegramBridgeManager({
    adapter,
    autoStartPolling: false,
    setTimeoutFn: (callback, delayMs) => ({ callback, delayMs }),
    clearTimeoutFn: (timer) => { if (timer) timer.cleared = true; },
    getSession: () => session,
    getBinding: () => binding,
    readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
    readTranscriptMessagesAfter: async ({ afterSeq }) => {
      const page = messages.filter((message) => message.seq > afterSeq).slice(0, 50);
      return { messages: page, sync: { next_after_seq: page.length ? page.at(-1).seq : afterSeq,
        latest_seq: messages.length ? messages.at(-1).seq : afterSeq, has_more: false } };
    },
    commitMatrixUserMessage: async () => ({ event_id: SOURCE, txn_id: "p348-telegram-txn", matrix_user_id: binding.matrix_user_id }),
    deliverMatrixUserEvent: async () => ({ delivered: true }),
    logger: { log() {}, info() {}, warn() {} },
  });
  return { adapter, manager, session, messages };
}

const sentTexts = (adapter, kind = null) => adapter.getSentMessages()
  .filter((operation) => operation.operation !== "sendChatAction" && (!kind || operation.kind === kind))
  .map((operation) => operation.text);

async function telegramTurn(h) {
  await h.manager.ensureSession(h.session, "p348_test");
  h.adapter.queueMessage({ updateId: 1, chatId: "p348-owner-chat", text: "Start the job", fromId: "owner" });
  await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
}

// 1. A Telegram turn that waits for background work: the start reply is sent as today; the interim report is
//    held; the all-done report is sent once, at completion.
{
  seq = 0;
  const messages = [
    user(),
    assistant("OK, started in the background."),
    assistant("Job A finished; job B still runs.", { claude_background_continuation: true }),
    assistant("ALL-DONE: both jobs finished.", { claude_background_continuation: true }),
    completion(),
  ];
  const h = createHarness(messages);
  await telegramTurn(h);
  const texts = sentTexts(h.adapter, "assistant_message");
  assert.equal(texts.length, 2, JSON.stringify(texts));
  assert.match(texts[0], /OK, started/);
  assert.match(texts[1], /ALL-DONE/);
  assert.ok(!texts.some((text) => /Job A finished/.test(text)), "the interim report is not sent");
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.equal(sentTexts(h.adapter, "assistant_message").length, 2, "no resend");

  // 2. Later, Claude starts a turn by itself. A schedule fire names no prompt (P360 R4): nothing is sent, even
  //    though this Session has a Telegram chat. A report of a task the Telegram prompt started: only its
  //    all-done message goes to that chat.
  messages.push(
    assistant("Checking the schedule…", own("claude-initiated-cron")),
    assistant("CRON-FIRED", own("claude-initiated-cron")),
    completion(own("claude-initiated-cron")),
  );
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.equal(h.adapter.getSentMessages().filter((operation) => operation.kind === "claude_initiated_message").length, 0,
    "no fallback to the Session's last Telegram chat");
  messages.push(
    assistant("Job C is running…", own("claude-initiated-report")),
    assistant("JOB-C-REPORT", own("claude-initiated-report")),
    completion({ ...own("claude-initiated-report"), claude_task_source_user_event_ids: [SOURCE] }),
  );
  await h.manager.flushOutboundTranscript(h.session.id);
  const ownSends = h.adapter.getSentMessages().filter((operation) => operation.kind === "claude_initiated_message");
  assert.deepEqual(ownSends.map((operation) => operation.text), ["JOB-C-REPORT"]);
  assert.equal(ownSends[0].chat_id, "p348-owner-chat", "sent to the chat of the prompt that started the task");
  assert.equal(sentTexts(h.adapter, "assistant_message").length, 2, "Claude's own messages are not sent one by one");

  // 3. A Claude-initiated turn that does not complete successfully sends nothing.
  messages.push(
    assistant("WAKE partial", own("claude-initiated-wake")),
    completion(own("claude-initiated-wake"), false),
  );
  await h.manager.flushOutboundTranscript(h.session.id);
  assert.equal(h.adapter.getSentMessages().filter((operation) => operation.kind === "claude_initiated_message").length, 1);

  // The prompt's chat survives a bridge restart (persisted with the Session's Telegram state, P360 R6).
  let persisted = null;
  h.manager.transactionStore = { putSession: (_id, value) => { persisted = value; } };
  h.manager.persistSessionState(h.manager.listeners.get(h.session.id));
  assert.deepEqual(persisted.prompt_origin_routes.map((route) => [route.source_user_event_id, route.chat_id]),
    [[SOURCE, "p348-owner-chat"]]);
  assert.equal("last_origin_route" in persisted, false);
}

// 4. Ordinary turns are unchanged: every assistant message of a Telegram turn is sent.
{
  seq = 0;
  const h = createHarness([user(), assistant("first"), assistant("second"), completion()]);
  await telegramTurn(h);
  assert.deepEqual(sentTexts(h.adapter, "assistant_message"), ["first", "second"]);
}

// 5. No Telegram chat has ever talked to this Session: Claude's own turn has nowhere to go and sends nothing.
{
  seq = 0;
  const h = createHarness([assistant("CRON-FIRED", own("claude-initiated-quiet")), completion(own("claude-initiated-quiet"))]);
  await h.manager.ensureSession(h.session, "p348_test");
  const result = await h.manager.flushOutboundTranscript(h.session.id);
  assert.equal(result.status, "telegram_outbound_not_ready");
  assert.equal(h.adapter.getSentMessages().filter((operation) => operation.operation !== "sendChatAction").length, 0);
}

console.log("P348 Telegram all-done delivery checks PASS");
