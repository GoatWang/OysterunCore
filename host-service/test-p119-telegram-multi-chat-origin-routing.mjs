// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  TelegramBotApiAdapter,
  TelegramMockAdapter,
} from "./telegram-adapter.mjs";
import { createTelegramBridgeManager } from "./telegram-bridge.mjs";
import { TelegramMediaTransactionStore } from "./telegram-media.mjs";

const COMPLETION_MARKER =
  "oysterun_provider_complete_message_notification_v1";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

function assistant(seq, sourceUserEventId, text, providerTurnId) {
  return {
    seq,
    matrix_event_id: `$fixture-assistant-${seq}`,
    role: "assistant",
    text,
    semantic_type: "message.assistant",
    source_user_event_id: sourceUserEventId,
    provider_turn_id: providerTurnId,
    provider_completion_marker: COMPLETION_MARKER,
    provider_completion_state: "pending_turn_completion",
  };
}

function tool(seq, sourceUserEventId, providerTurnId) {
  return {
    seq,
    matrix_event_id: `$fixture-tool-${seq}`,
    role: "tool",
    semantic_type: "tool.started",
    tool_name: "Read",
    source_user_event_id: sourceUserEventId,
    provider_turn_id: providerTurnId,
  };
}

function completion(seq, sourceUserEventId, providerTurnId, successful = true) {
  return {
    seq,
    matrix_event_id: `$fixture-completion-${seq}`,
    role: "control-status",
    semantic_type: "session_lifecycle",
    source_user_event_id: sourceUserEventId,
    provider_turn_id: providerTurnId,
    provider_completion_turn_id: providerTurnId,
    provider_completion_marker: COMPLETION_MARKER,
    provider_completion_state: successful ? "turn_completed" : "turn_failed",
    provider_completion_status: successful ? "completed" : "failed",
    provider_completion_success: successful,
  };
}

function terminalResult(seq, terminalExecId, text) {
  return {
    seq,
    matrix_event_id: `$fixture-terminal-result-${seq}`,
    role: "control-status",
    semantic_type: "terminal.command.result",
    terminal_exec_id: terminalExecId,
    text,
  };
}

function user(seq, eventId) {
  return {
    seq,
    matrix_event_id: eventId,
    role: "user",
    semantic_type: "message.user",
    text: "fixture request",
  };
}

function createHarness({
  id = "fixture-session",
  allowedUsers = ["."],
  sendToolMessages = true,
  transactionStore = null,
  root = null,
  adapter = null,
} = {}) {
  const ownedRoot = root || mkdtempSync(join(tmpdir(), "oysterun-p119-"));
  const store =
    transactionStore ||
    new TelegramMediaTransactionStore({
      filePath: join(ownedRoot, "telegram-transactions.json"),
    });
  const telegram = adapter || new TelegramMockAdapter();
  const session = {
    id,
    agentId: `${id}-agent`,
    cwd: ownedRoot,
    provider: "fixture",
    alive: true,
    telegramConfig: {
      enabled: true,
      botToken: `${id}-fixture-token`,
      allowedUsers,
      sendToolMessages,
    },
  };
  const binding = {
    host_session_id: id,
    host_agent_id: session.agentId,
    matrix_room_id: `!${id}:oysterun.local`,
    matrix_user_id: `@${id}:oysterun.local`,
  };
  const committed = [];
  const delivered = [];
  const interrupted = [];
  const slash = [];
  const terminal = [];
  const transcripts = [];
  const media = new Map();
  const timers = [];
  const createManager = () =>
    createTelegramBridgeManager({
      adapter: telegram,
      autoStartPolling: false,
      setTimeoutFn(callback, delayMs) {
        const timer = { callback, delayMs, cleared: false };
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
        const messages = transcripts.filter(
          (message) => Number(message.seq) > Number(afterSeq || 0)
        );
        return {
          messages,
          sync: {
            next_after_seq: messages.at(-1)?.seq || afterSeq || 0,
            latest_seq: messages.at(-1)?.seq || afterSeq || 0,
            has_more: false,
          },
        };
      },
      commitMatrixUserMessage: async ({ text, clientRequestId }) => {
        const event = {
          text,
          clientRequestId,
          event_id: `$fixture-user-${committed.length + 1}`,
        };
        committed.push(event);
        return {
          event_id: event.event_id,
          txn_id: clientRequestId,
          matrix_user_id: binding.matrix_user_id,
          provider_text: text,
        };
      },
      commitMatrixMediaMessage: async ({ caption, clientRequestId, uploads }) => {
        const event = {
          text: caption,
          clientRequestId,
          uploads,
          event_id: `$fixture-user-${committed.length + 1}`,
        };
        committed.push(event);
        return {
          event_id: event.event_id,
          txn_id: clientRequestId,
          matrix_user_id: binding.matrix_user_id,
          provider_text: caption || "fixture image",
        };
      },
      storeMatrixMedia: async ({ buffer, filename, mimetype, idempotencyKey }) => {
        const item = {
          content_uri: `mxc://oysterun.local/${idempotencyKey}`,
          saved_path: join(ownedRoot, filename),
          filename,
          mimetype,
          byte_size: buffer.length,
          buffer: Buffer.from(buffer),
        };
        media.set(item.content_uri, item);
        return item;
      },
      resolveMatrixMedia: async ({ contentUri }) => media.get(contentUri),
      deliverMatrixUserEvent: async (event) => {
        delivered.push(event);
        return { state: "delivered" };
      },
      interruptSession: async (args) => {
        interrupted.push(args);
        return { status: "interrupted" };
      },
      routeSlashCommand: async (args) => {
        slash.push(args);
        return { status: "slash_routed" };
      },
      runTerminalCommand: async (args) => {
        terminal.push(args);
        const terminalExecId = `fixture-terminal-exec-${terminal.length}`;
        return {
          status: "terminal_started",
          exec_id: terminalExecId,
          terminal_exec_id: terminalExecId,
        };
      },
      transactionStore: store,
      logger: { log() {}, info() {}, warn() {} },
    });
  const manager = createManager();
  return {
    root: ownedRoot,
    ownsRoot: !root,
    store,
    adapter: telegram,
    session,
    binding,
    committed,
    delivered,
    interrupted,
    slash,
    terminal,
    transcripts,
    media,
    timers,
    manager,
    createManager,
    cleanup() {
      if (!root) rmSync(ownedRoot, { recursive: true, force: true });
    },
  };
}

function queueChat(
  adapter,
  { updateId, chatId, chatType = "private", text = "fixture", ...rest }
) {
  adapter.queueMessage({
    updateId,
    chatId,
    chatType,
    text:
      chatType === "private" || /@oysterun_test_bot/.test(text)
        ? text
        : `@oysterun_test_bot ${text}`,
    fromId: "fixture-owner",
    ...rest,
  });
}

class RejectHtmlAdapter extends TelegramMockAdapter {
  constructor() {
    super();
    this.htmlAttempts = [];
  }

  async sendMessage(args) {
    if (args.parseMode === "HTML") {
      this.htmlAttempts.push(String(args.chatId));
      throw new Error("Bad Request: can't parse entities");
    }
    return super.sendMessage(args);
  }
}

function queuePhoto(
  adapter,
  { updateId, chatId, chatType = "private", fileId, caption }
) {
  adapter.registerFile({
    fileId,
    filePath: `photos/${fileId}.png`,
    buffer: PNG,
    fileUniqueId: `${fileId}-unique`,
    contentType: "image/png",
  });
  adapter.queueUpdate({
    update_id: updateId,
    message: {
      message_id: updateId,
      chat: { id: chatId, type: chatType },
      from: { id: "fixture-owner", username: "owner", is_bot: false },
      caption:
        chatType === "private"
          ? caption
          : `@oysterun_test_bot ${caption}`,
      photo: [
        {
          file_id: fileId,
          file_unique_id: `${fileId}-unique`,
          file_size: PNG.length,
          width: 1,
          height: 1,
        },
      ],
    },
  });
}

function outbound(adapter, kind = "assistant_message") {
  return adapter
    .getSentMessages()
    .filter((operation) => operation.kind === kind);
}

async function runOverlapScenario(order) {
  const h = createHarness({ id: `fixture-overlap-${order}` });
  try {
    await h.manager.ensureSession(h.session, "p119_overlap");
    const sources =
      order === "private_first"
        ? [
            ["fixture-private", "private"],
            ["fixture-group-a", "group"],
            ["fixture-group-b", "supergroup"],
          ]
        : [
            ["fixture-group-a", "group"],
            ["fixture-private", "private"],
            ["fixture-group-b", "supergroup"],
          ];
    sources.forEach(([chatId, chatType], index) =>
      queueChat(h.adapter, {
        updateId: index + 1,
        chatId,
        chatType,
        text: `request ${index + 1}`,
      })
    );
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(h.committed.length, 3);
    assert.equal(h.manager.listeners.get(h.session.id).outboundTurns.size, 3);
    assert.deepEqual(
      h.adapter
        .getSentMessages()
        .filter((entry) => entry.operation === "sendChatAction")
        .map((entry) => entry.chat_id),
      sources.map(([chatId]) => chatId)
    );

    const events = h.committed.map((entry) => entry.event_id);
    h.transcripts.push(
      user(1, events[0]),
      user(2, events[1]),
      user(3, events[2]),
      assistant(4, events[2], "response three", "turn-three"),
      completion(5, events[2], "turn-three"),
      tool(6, events[0], "turn-one"),
      assistant(7, events[0], "response one progress", "turn-one"),
      assistant(
        8,
        events[0],
        "**response one final** [docs](https://example.test)",
        "turn-one"
      ),
      completion(9, events[0], "turn-one"),
      assistant(10, "$non-telegram-origin", "must not fan out", "browser-turn"),
      completion(11, "$non-telegram-origin", "browser-turn"),
      assistant(12, events[1], "response two", "turn-two"),
      completion(13, events[1], "turn-two")
    );
    await h.manager.flushOutboundTranscript(h.session.id);
    assert.deepEqual(
      outbound(h.adapter).map((entry) => [entry.chat_id, entry.text]),
      [
        [sources[2][0], "response three"],
        [sources[0][0], "response one progress"],
        [
          sources[0][0],
          '<b>response one final</b> <a href="https://example.test">docs</a>',
        ],
        [sources[1][0], "response two"],
      ]
    );
    const toolOperations = h.adapter
      .getSentMessages()
      .filter((entry) => entry.kind === "tool_overview");
    assert.equal(toolOperations.length, 2);
    assert.deepEqual(
      toolOperations.map((entry) => [entry.operation, entry.chat_id]),
      [
        ["sendMessage", sources[0][0]],
        ["deleteMessage", sources[0][0]],
      ]
    );
    assert.equal(
      outbound(h.adapter).some((entry) => /must not fan out/.test(entry.text)),
      false
    );
    assert.equal(
      h.adapter
        .getSentMessages()
        .some((entry) => /fixture request/.test(entry.text || "")),
      false
    );
    assert.equal(h.manager.listeners.get(h.session.id).outboundTurns.size, 0);
    const status = h.manager.runtimeStatus(h.session.id);
    assert.equal(status.multi_chat_capable, true);
    assert.equal(status.known_chat_count, 3);
    assert.deepEqual(status.known_chat_types, ["group", "private", "supergroup"]);
    assert.equal(status.pending_origin_route_count, 0);
    const serializedStatus = JSON.stringify(status);
    for (const [chatId] of sources) assert.doesNotMatch(serializedStatus, new RegExp(chatId));
  } finally {
    h.cleanup();
  }
}

await runOverlapScenario("private_first");
await runOverlapScenario("group_first");

{
  const requests = [];
  const adapter = new TelegramBotApiAdapter({
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: true }),
      };
    },
  });
  assert.equal(
    await adapter.answerCallbackQuery({
      botToken: "fixture-callback-token",
      callbackQueryId: "fixture-real-callback",
      text: "Running…",
    }),
    true
  );
  assert.match(requests[0].url, /\/answerCallbackQuery$/);
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    callback_query_id: "fixture-real-callback",
    text: "Running…",
  });
}

{
  const projectionRoot = mkdtempSync(
    join(tmpdir(), "oysterun-p119-terminal-projection-")
  );
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  const previousStoragePath = process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH;
  process.env.OYSTERUN_CONFIG_DIR = projectionRoot;
  process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
    projectionRoot,
    "matrix",
    "homeserver.db"
  );
  // P262: a Host with existing Matrix storage must name its port; this store is never served.
  writeFileSync(join(projectionRoot, "config.json"), `${JSON.stringify({ port: 19119 })}\n`);
  try {
    const importKey = `p119=${Date.now()}`;
    const { createRouteCMatrixRoomBinding } = await import(
      `./matrix-room-binding.mjs?${importKey}`
    );
    const {
      ensureRouteCMatrixRoomStorage,
      handleRouteCMatrixStorageRequest,
    } = await import(`./routec-matrix-storage-adapter.mjs?${importKey}`);
    const { readMatrixTranscriptMessagesAfter } = await import(
      `./matrix-transcript-read-adapter.mjs?${importKey}`
    );
    const { OYSTERUN_SEMANTIC_NAMESPACE } = await import(
      `./matrix-event-writer.mjs?${importKey}`
    );
    const binding = createRouteCMatrixRoomBinding({
      session: {
        id: "fixture-terminal-projection-session",
        sessionName: "P119 terminal projection",
        provider: "fixture",
      },
      agentId: "fixture-terminal-projection-agent",
    });
    ensureRouteCMatrixRoomStorage({ binding });
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
      binding.matrix_room_id
    )}/send/m.room.message/p119-terminal-result`;
    const writeResult = await handleRouteCMatrixStorageRequest({
      req: { method: "PUT" },
      path,
      url: new URL(`http://routec.test${path}`),
      body: {
        msgtype: "m.text",
        body: "fixture projected terminal result",
        [OYSTERUN_SEMANTIC_NAMESPACE]: {
          semantic_type: "terminal.command.result",
          terminal_exec_id: "fixture-projected-terminal-exec",
        },
      },
      binding,
    });
    assert.equal(writeResult.status, 200);
    const transcript = readMatrixTranscriptMessagesAfter({
      binding,
      afterSeq: 0,
      limit: 10,
    });
    assert.equal(transcript.messages.length, 1);
    assert.equal(
      transcript.messages[0].terminal_exec_id,
      "fixture-projected-terminal-exec"
    );
    assert.equal(
      transcript.messages[0].text,
      "fixture projected terminal result"
    );
  } finally {
    if (previousConfigDir === undefined) {
      delete process.env.OYSTERUN_CONFIG_DIR;
    } else {
      process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    }
    if (previousStoragePath === undefined) {
      delete process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH;
    } else {
      process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = previousStoragePath;
    }
    rmSync(projectionRoot, { recursive: true, force: true });
  }
}

{
  const h = createHarness({ id: "fixture-no-anonymous-fanout" });
  try {
    await h.manager.ensureSession(h.session, "p119_no_anonymous_fanout");
    queueChat(h.adapter, {
      updateId: 1,
      chatId: "fixture-active-telegram-chat",
      text: "active Telegram turn",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    const eventId = h.committed[0].event_id;
    h.transcripts.push(
      user(1, eventId),
      {
        seq: 2,
        matrix_event_id: "$fixture-uncorrelated-browser-assistant",
        role: "assistant",
        semantic_type: "message.assistant",
        text: "uncorrelated browser output",
      }
    );
    await h.manager.flushOutboundTranscript(h.session.id);
    assert.equal(outbound(h.adapter).length, 0);
    h.transcripts.push(
      assistant(3, eventId, "correlated Telegram output", "fixture-turn"),
      completion(4, eventId, "fixture-turn")
    );
    await h.manager.flushOutboundTranscript(h.session.id);
    assert.deepEqual(
      outbound(h.adapter).map((entry) => [entry.chat_id, entry.text]),
      [["fixture-active-telegram-chat", "correlated Telegram output"]]
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ id: "fixture-gates" });
  try {
    await h.manager.ensureSession(h.session, "p119_gates");
    h.adapter.queueMessage({
      updateId: 1,
      chatId: "fixture-unaddressed",
      chatType: "group",
      text: "not addressed",
      fromId: "fixture-owner",
    });
    h.adapter.queueMessage({
      updateId: 2,
      chatId: "fixture-mention",
      chatType: "group",
      text: "@oysterun_test_bot mention",
      fromId: "fixture-owner",
    });
    h.adapter.queueMessage({
      updateId: 3,
      chatId: "fixture-reply",
      chatType: "group",
      text: "reply",
      fromId: "fixture-owner",
      replyToBot: true,
    });
    h.adapter.queueMessage({
      updateId: 4,
      chatId: "fixture-command",
      chatType: "group",
      text: "/status@oysterun_test_bot",
      fromId: "fixture-owner",
    });
    h.adapter.queueMessage({
      updateId: 5,
      chatId: "fixture-two-member",
      chatType: "group",
      text: "two member",
      fromId: "fixture-owner",
      memberCount: 2,
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    const state = h.manager.listeners.get(h.session.id);
    assert.equal(state.knownChats.has("fixture-unaddressed"), false);
    assert.equal(state.knownChats.has("fixture-mention"), true);
    assert.equal(state.knownChats.has("fixture-reply"), true);
    assert.equal(state.knownChats.has("fixture-command"), true);
    assert.equal(state.knownChats.has("fixture-two-member"), true);
    assert.equal(h.committed.length, 3);
    assert.equal(h.slash.length, 1);
    assert.equal(h.slash[0].telegramOrigin.chatId, "fixture-command");

    const denied = createHarness({
      id: "fixture-denied",
      allowedUsers: ["different-owner"],
    });
    try {
      await denied.manager.ensureSession(denied.session, "p119_denied");
      queueChat(denied.adapter, {
        updateId: 1,
        chatId: "fixture-denied-chat",
      });
      await denied.manager.pollSession(denied.session.id, { timeoutSeconds: 0 });
      assert.equal(
        denied.manager.listeners.get(denied.session.id).knownChats.size,
        0
      );
      assert.equal(denied.committed.length, 0);
    } finally {
      denied.cleanup();
    }
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ id: "fixture-control" });
  try {
    await h.manager.ensureSession(h.session, "p119_control");
    queueChat(h.adapter, {
      updateId: 1,
      chatId: "fixture-terminal-private",
      text: "!printf fixture",
    });
    queueChat(h.adapter, {
      updateId: 2,
      chatId: "fixture-interrupt-group",
      chatType: "group",
      text: "!!continue",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(h.interrupted[0].telegramOrigin.chatId, "fixture-interrupt-group");
    const callbackData = outbound(h.adapter, "terminal_confirmation")[0]
      .reply_markup.inline_keyboard[0][0].callback_data;
    h.adapter.queueCallback({
      updateId: 3,
      chatId: "fixture-wrong-callback",
      data: callbackData,
      fromId: "fixture-owner",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(h.terminal.length, 0);
    h.adapter.queueCallback({
      updateId: 4,
      callbackId: "fixture-terminal-run-callback",
      chatId: "fixture-terminal-private",
      data: callbackData,
      fromId: "fixture-owner",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(h.terminal.length, 1);
    assert.equal(
      h.terminal[0].telegramOrigin.chatId,
      "fixture-terminal-private"
    );
    assert.equal(
      h.adapter
        .getSentMessages()
        .filter((entry) => entry.kind === "terminal_confirmation")
        .at(-1).chat_id,
      "fixture-terminal-private"
    );
    assert.deepEqual(
      h.adapter
        .getSentMessages()
        .filter((entry) => entry.operation === "answerCallbackQuery")
        .map((entry) => entry.callback_query_id),
      ["fixture-terminal-run-callback"]
    );
    h.transcripts.push(
      terminalResult(
        1,
        "unowned-terminal-exec",
        "must not route an unowned terminal result"
      ),
      terminalResult(
        2,
        "fixture-terminal-exec-1",
        "Terminal command completed.\n$ printf fixture\nexit code: 0\nstdout:\nfixture"
      )
    );
    await h.manager.flushOutboundTranscript(h.session.id);
    assert.deepEqual(
      outbound(h.adapter, "terminal_command_result").map((entry) => [
        entry.chat_id,
        entry.text,
      ]),
      [
        [
          "fixture-terminal-private",
          "Terminal command completed.\n$ printf fixture\nexit code: 0\nstdout:\nfixture",
        ],
      ]
    );

    queueChat(h.adapter, {
      updateId: 5,
      chatId: "fixture-terminal-cancel-group",
      chatType: "group",
      text: "!printf cancelled",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    const cancelData = outbound(h.adapter, "terminal_confirmation")
      .at(-1).reply_markup.inline_keyboard[0][1].callback_data;
    h.adapter.queueCallback({
      updateId: 6,
      callbackId: "fixture-terminal-cancel-callback",
      chatId: "fixture-terminal-cancel-group",
      data: cancelData,
      fromId: "fixture-owner",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(h.terminal.length, 1);
    assert.equal(
      h.adapter
        .getSentMessages()
        .filter((entry) => entry.operation === "answerCallbackQuery")
        .at(-1).callback_query_id,
      "fixture-terminal-cancel-callback"
    );
    assert.equal(
      h.adapter
        .getSentMessages()
        .filter((entry) => entry.operation === "editMessageText")
        .at(-1).chat_id,
      "fixture-terminal-cancel-group"
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ id: "fixture-duplicate" });
  try {
    await h.manager.ensureSession(h.session, "p119_duplicate");
    queueChat(h.adapter, {
      updateId: 1,
      chatId: "fixture-duplicate-chat",
      text: "one delivery",
    });
    queueChat(h.adapter, {
      updateId: 1,
      chatId: "fixture-duplicate-chat",
      text: "one delivery",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(h.committed.length, 1);
    const eventId = h.committed[0].event_id;
    h.transcripts.push(
      user(1, eventId),
      assistant(2, eventId, "one response", "duplicate-turn"),
      completion(3, eventId, "duplicate-turn")
    );
    await h.manager.flushOutboundTranscript(h.session.id);
    await h.manager.flushOutboundTranscript(h.session.id);
    assert.equal(outbound(h.adapter).length, 1);
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ id: "fixture-media" });
  try {
    await h.manager.ensureSession(h.session, "p119_media");
    queuePhoto(h.adapter, {
      updateId: 1,
      chatId: "fixture-media-private",
      fileId: "fixture-private-photo",
      caption: "private image",
    });
    queuePhoto(h.adapter, {
      updateId: 2,
      chatId: "fixture-media-group",
      chatType: "group",
      fileId: "fixture-group-photo",
      caption: "group image",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(h.committed.length, 2);
    const [privateEvent, groupEvent] = h.committed.map(
      (entry) => entry.event_id
    );
    h.media.set("mxc://oysterun.local/outbound-private", {
      buffer: PNG,
      filename: "private-response.png",
      mimetype: "image/png",
    });
    h.media.set("mxc://oysterun.local/outbound-group", {
      buffer: PNG,
      filename: "group-response.png",
      mimetype: "image/png",
    });
    h.transcripts.push(
      user(1, privateEvent),
      user(2, groupEvent),
      {
        ...assistant(3, groupEvent, "group caption", "media-group-turn"),
        media: [
          {
            content_uri: "mxc://oysterun.local/outbound-group",
            mimetype: "image/png",
            is_image: true,
          },
        ],
      },
      completion(4, groupEvent, "media-group-turn"),
      {
        ...assistant(5, privateEvent, "private caption", "media-private-turn"),
        media: [
          {
            content_uri: "mxc://oysterun.local/outbound-private",
            mimetype: "image/png",
            is_image: true,
          },
        ],
      },
      completion(6, privateEvent, "media-private-turn")
    );
    await h.manager.flushOutboundTranscript(h.session.id);
    assert.deepEqual(
      h.adapter
        .getSentMessages()
        .filter((entry) => entry.operation === "sendPhoto")
        .map((entry) => entry.chat_id),
      ["fixture-media-group", "fixture-media-private"]
    );
    assert.equal(
      h.adapter
        .getSentMessages()
        .filter((entry) => entry.operation === "sendPhoto").length,
      2
    );
    const invalid = Buffer.from("fixture-invalid-image");
    h.adapter.registerFile({
      fileId: "fixture-invalid-photo",
      filePath: "photos/fixture-invalid-photo.png",
      buffer: invalid,
      fileUniqueId: "fixture-invalid-photo-unique",
      contentType: "image/png",
    });
    h.adapter.queueUpdate({
      update_id: 3,
      message: {
        message_id: 3,
        chat: { id: "fixture-media-error-group", type: "group" },
        from: { id: "fixture-owner", username: "owner", is_bot: false },
        caption: "@oysterun_test_bot invalid image",
        photo: [
          {
            file_id: "fixture-invalid-photo",
            file_unique_id: "fixture-invalid-photo-unique",
            file_size: invalid.length,
            width: 1,
            height: 1,
          },
        ],
      },
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(
      outbound(h.adapter, "media_rejection").at(-1).chat_id,
      "fixture-media-error-group"
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ id: "fixture-multi-chat-albums" });
  try {
    await h.manager.ensureSession(h.session, "p119_multi_chat_albums");
    queueChat(h.adapter, {
      updateId: 1,
      chatId: "fixture-album-private",
      text: "private album",
    });
    queueChat(h.adapter, {
      updateId: 2,
      chatId: "fixture-album-group",
      chatType: "group",
      text: "group album",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    const [privateEvent, groupEvent] = h.committed.map((entry) => entry.event_id);
    for (const name of ["private-a", "private-b", "group-a", "group-b"]) {
      h.media.set(`mxc://oysterun.local/${name}`, {
        buffer: PNG,
        filename: `${name}.png`,
        mimetype: "image/png",
      });
    }
    const album = (names) =>
      names.map((name) => ({
        content_uri: `mxc://oysterun.local/${name}`,
        mimetype: "image/png",
        is_image: true,
      }));
    h.transcripts.push(
      user(1, privateEvent),
      user(2, groupEvent),
      {
        ...assistant(3, groupEvent, "group album response", "group-album-turn"),
        media: album(["group-a", "group-b"]),
      },
      completion(4, groupEvent, "group-album-turn"),
      {
        ...assistant(
          5,
          privateEvent,
          "private album response",
          "private-album-turn"
        ),
        media: album(["private-a", "private-b"]),
      },
      completion(6, privateEvent, "private-album-turn")
    );
    await h.manager.flushOutboundTranscript(h.session.id);
    assert.deepEqual(
      h.adapter
        .getSentMessages()
        .filter((entry) => entry.operation === "sendMediaGroup")
        .map((entry) => [entry.chat_id, entry.media.length]),
      [
        ["fixture-album-group", 2],
        ["fixture-album-private", 2],
      ],
      "each album must stay on its exact Telegram origin chat"
    );
  } finally {
    h.cleanup();
  }
}

{
  const adapter = new RejectHtmlAdapter();
  const h = createHarness({ id: "fixture-multi-chat-html-fallback", adapter });
  try {
    await h.manager.ensureSession(h.session, "p119_multi_chat_html_fallback");
    queueChat(adapter, {
      updateId: 1,
      chatId: "fixture-fallback-private",
      text: "private fallback",
    });
    queueChat(adapter, {
      updateId: 2,
      chatId: "fixture-fallback-group",
      chatType: "group",
      text: "group fallback",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    const [privateEvent, groupEvent] = h.committed.map((entry) => entry.event_id);
    h.transcripts.push(
      user(1, privateEvent),
      user(2, groupEvent),
      assistant(3, groupEvent, "**group fallback response**", "group-fallback-turn"),
      completion(4, groupEvent, "group-fallback-turn"),
      assistant(
        5,
        privateEvent,
        "**private fallback response**",
        "private-fallback-turn"
      ),
      completion(6, privateEvent, "private-fallback-turn")
    );
    await h.manager.flushOutboundTranscript(h.session.id);
    assert.deepEqual(adapter.htmlAttempts, [
      "fixture-fallback-group",
      "fixture-fallback-private",
    ]);
    assert.deepEqual(
      adapter
        .getSentMessages()
        .filter((entry) => entry.operation === "sendMessage")
        .map((entry) => [entry.chat_id, entry.parse_mode, entry.text]),
      [
        ["fixture-fallback-group", null, "**group fallback response**"],
        ["fixture-fallback-private", null, "**private fallback response**"],
      ],
      "plain-text retry must stay on the failed HTML delivery's origin chat"
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ id: "fixture-restart" });
  try {
    await h.manager.ensureSession(h.session, "p119_restart_before");
    queueChat(h.adapter, {
      updateId: 1,
      chatId: "fixture-restart-private",
      text: "private pending",
    });
    queueChat(h.adapter, {
      updateId: 2,
      chatId: "fixture-restart-group",
      chatType: "group",
      text: "group pending",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    const eventIds = h.committed.map((entry) => entry.event_id);
    h.manager.stopSession(h.session.id, "fixture_restart");
    const restarted = h.createManager();
    await restarted.ensureSession(h.session, "p119_restart_after");
    assert.equal(restarted.listeners.get(h.session.id).outboundTurns.size, 2);
    h.transcripts.push(
      user(1, eventIds[0]),
      user(2, eventIds[1]),
      assistant(3, eventIds[1], "group after restart", "restart-group"),
      completion(4, eventIds[1], "restart-group"),
      assistant(5, eventIds[0], "private after restart", "restart-private"),
      completion(6, eventIds[0], "restart-private")
    );
    await restarted.flushOutboundTranscript(h.session.id);
    assert.deepEqual(
      outbound(h.adapter).map((entry) => entry.chat_id),
      ["fixture-restart-group", "fixture-restart-private"]
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ id: "fixture-callback-restart" });
  try {
    await h.manager.ensureSession(h.session, "p119_callback_before");
    queueChat(h.adapter, {
      updateId: 1,
      chatId: "fixture-callback-group",
      chatType: "group",
      text: "!printf persisted",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    const callbackData = outbound(h.adapter, "terminal_confirmation")[0]
      .reply_markup.inline_keyboard[0][0].callback_data;
    h.manager.stopSession(h.session.id, "callback_restart");
    const restarted = h.createManager();
    await restarted.ensureSession(h.session, "p119_callback_after");
    h.adapter.queueCallback({
      updateId: 2,
      callbackId: "fixture-restart-run-callback",
      chatId: "fixture-callback-group",
      data: callbackData,
      fromId: "fixture-owner",
    });
    await restarted.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(h.terminal.length, 1);
    assert.equal(
      h.terminal[0].telegramOrigin.chatId,
      "fixture-callback-group"
    );
    assert.equal(
      h.adapter
        .getSentMessages()
        .filter((entry) => entry.operation === "editMessageText")
        .at(-1).chat_id,
      "fixture-callback-group"
    );
    assert.equal(
      restarted.listeners.get(h.session.id).terminalOriginRoutes.size,
      1
    );
    restarted.stopSession(h.session.id, "terminal_result_restart");
    const resultRestarted = h.createManager();
    await resultRestarted.ensureSession(h.session, "p119_terminal_result_after");
    assert.equal(
      resultRestarted.listeners.get(h.session.id).terminalOriginRoutes.size,
      1
    );
    h.transcripts.push(
      terminalResult(
        1,
        "fixture-terminal-exec-1",
        "persisted terminal result"
      )
    );
    await resultRestarted.flushOutboundTranscript(h.session.id);
    assert.deepEqual(
      outbound(h.adapter, "terminal_command_result").map((entry) => [
        entry.chat_id,
        entry.text,
      ]),
      [["fixture-callback-group", "persisted terminal result"]]
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ id: "fixture-legacy" });
  try {
    await h.manager.ensureSession(h.session, "p119_legacy_seed");
    queueChat(h.adapter, {
      updateId: 1,
      chatId: "fixture-legacy-private",
      text: "legacy seed",
    });
    await h.manager.pollSession(h.session.id, { timeoutSeconds: 0 });
    const stored = h.store.getSession(h.session.id);
    h.manager.stopSession(h.session.id, "legacy_seed_complete");
    h.store.putSession(h.session.id, {
      ...stored,
      schema: "oysterun.telegram_bridge_media_session.v1",
      chat_binding: {
        chat_id: "fixture-legacy-private",
        chat_type: "private",
        bound_at_update_id: 1,
      },
      known_chats: undefined,
      outbound_turn: null,
      outbound_turns: undefined,
    });
    const restarted = h.createManager();
    await restarted.ensureSession(h.session, "p119_legacy_restore");
    assert.equal(
      restarted.listeners.get(h.session.id).knownChats.has(
        "fixture-legacy-private"
      ),
      true
    );
    queueChat(h.adapter, {
      updateId: 2,
      chatId: "fixture-legacy-group",
      chatType: "group",
      text: "second route",
    });
    await restarted.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(restarted.listeners.get(h.session.id).knownChats.size, 2);
    const migrated = h.store.getSession(h.session.id);
    assert.equal(migrated.chat_binding, undefined);
    assert.equal(migrated.known_chats.length, 2);

    restarted.stopSession(h.session.id, "legacy_cross_identity");
    h.store.putSession(h.session.id, {
      ...migrated,
      bot_identity_hash: "cross-identity-fixture",
    });
    h.store.putInbound("unrelated-valid-transaction", {
      schema: "oysterun.telegram_media_inbound_transaction.v1",
      state: "provider_delivered",
      session_id: "unrelated-session",
    });
    const failedClosed = h.createManager();
    await failedClosed.ensureSession(h.session, "p119_cross_identity_restore");
    assert.equal(failedClosed.listeners.get(h.session.id).knownChats.size, 0);
    assert.equal(
      h.store.getInbound("unrelated-valid-transaction").state,
      "provider_delivered"
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ id: "fixture-legacy-group" });
  try {
    await h.manager.ensureSession(h.session, "p119_legacy_group_seed");
    const stored = h.store.getSession(h.session.id);
    h.manager.stopSession(h.session.id, "legacy_group_seed_complete");
    h.store.putSession(h.session.id, {
      ...stored,
      schema: "oysterun.telegram_bridge_media_session.v1",
      chat_binding: {
        chat_id: "fixture-legacy-supergroup",
        chat_type: "supergroup",
        bound_at_update_id: 7,
      },
      known_chats: undefined,
      outbound_turns: undefined,
    });
    const restarted = h.createManager();
    await restarted.ensureSession(h.session, "p119_legacy_group_restore");
    assert.equal(
      restarted.listeners.get(h.session.id).knownChats.get(
        "fixture-legacy-supergroup"
      ).chatType,
      "supergroup"
    );
    queueChat(h.adapter, {
      updateId: 8,
      chatId: "fixture-new-private",
      text: "new private route",
    });
    await restarted.pollSession(h.session.id, { timeoutSeconds: 0 });
    assert.equal(restarted.listeners.get(h.session.id).knownChats.size, 2);
  } finally {
    h.cleanup();
  }
}

console.log(
  "PASS P119 immutable multi-chat origin routing, reverse completion, gates, callbacks, duplicate suppression, restart, legacy migration, no-fanout, status redaction"
);
