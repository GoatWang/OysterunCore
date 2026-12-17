// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TelegramMockAdapter } from "./telegram-adapter.mjs";
import { createTelegramBridgeManager } from "./telegram-bridge.mjs";
import { TelegramMediaTransactionStore } from "./telegram-media.mjs";
import {
  appendUnavailableTelegramOwnerRecord,
  buildHostRestartRestoreSummary,
  classifyLegacyTelegramOwnerAmbiguity,
  consumeHostRestartRestoreState,
  findUnavailableTelegramOwnerConflict,
  prepareHostRestartRestoreState,
  readHostRestartRestoreState,
  restorePersistedTelegramSession,
} from "./restart-restore-state.mjs";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const PROVIDER_COMPLETION_MARKER =
  "oysterun_provider_complete_message_notification_v1";

class DeferredIdentityAdapter extends TelegramMockAdapter {
  constructor(options = {}) {
    super(options);
    this.identityGate = new Promise((resolve) => {
      this.releaseIdentity = resolve;
    });
  }

  async getBotIdentity(args) {
    await this.identityGate;
    return super.getBotIdentity(args);
  }
}

function telegramConfig(token) {
  return {
    enabled: true,
    sendToolMessages: false,
    botToken: token,
    allowedUsers: ["."],
  };
}

function createHarness({
  sessions,
  adapters,
  transcriptBySessionId = new Map(),
  transactionStore = null,
}) {
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  const bindingById = new Map(
    sessions.map((session) => [
      session.id,
      {
        host_session_id: session.id,
        host_agent_id: session.agentId,
        matrix_room_id: `!${session.id}:oysterun.local`,
        matrix_user_id: `@${session.id}:oysterun.local`,
      },
    ])
  );
  const committed = [];
  const committedMedia = [];
  const delivered = [];
  const interrupted = [];
  const slashCommands = [];
  const terminalCommands = [];
  const storedMedia = new Map();
  const manager = createTelegramBridgeManager({
    adapter: adapters.values().next().value,
    selectAdapter: ({ session }) => adapters.get(session.id),
    autoStartPolling: false,
    getSession: (sessionId) => sessionById.get(sessionId) || null,
    getBinding: (sessionId) => bindingById.get(sessionId) || null,
    readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
    readTranscriptMessagesAfter: async ({ binding, afterSeq }) => {
      const messages = (
        transcriptBySessionId.get(binding.host_session_id) || []
      ).filter((entry) => Number(entry.seq) > Number(afterSeq || 0));
      const latestSeq = messages.length
        ? Number(messages[messages.length - 1].seq)
        : Number(afterSeq || 0);
      return {
        messages,
        sync: {
          next_after_seq: latestSeq,
          latest_seq: latestSeq,
          has_more: false,
        },
      };
    },
    commitMatrixUserMessage: async ({ session, binding, text }) => {
      const record = {
        session_id: session.id,
        room_id: binding.matrix_room_id,
        text,
        event_id: `$${session.id}-${committed.length + 1}`,
      };
      committed.push(record);
      return {
        event_id: record.event_id,
        txn_id: `${session.id}-${committed.length}`,
        matrix_user_id: binding.matrix_user_id,
        provider_text: text,
      };
    },
    commitMatrixMediaMessage: async ({
      session,
      binding,
      uploads,
      caption,
      clientRequestId,
    }) => {
      const record = {
        session_id: session.id,
        room_id: binding.matrix_room_id,
        uploads,
        caption,
        client_request_id: clientRequestId,
        event_id: `$${session.id}-media-${committedMedia.length + 1}`,
      };
      committedMedia.push(record);
      return {
        event_id: record.event_id,
        txn_id: clientRequestId,
        matrix_user_id: binding.matrix_user_id,
        provider_text: caption || "[Telegram image]",
      };
    },
    storeMatrixMedia: async ({ buffer, filename, mimetype, idempotencyKey }) => {
      const contentUri = `mxc://oysterun.local/${idempotencyKey}`;
      const record = {
        content_uri: contentUri,
        saved_path: `/task-owned/${filename}`,
        filename,
        mimetype,
        byte_size: buffer.length,
        buffer: Buffer.from(buffer),
      };
      storedMedia.set(contentUri, record);
      return record;
    },
    resolveMatrixMedia: async ({ contentUri }) => storedMedia.get(contentUri),
    deliverMatrixUserEvent: async (event) => {
      delivered.push(event);
      return { delivered: true };
    },
    interruptSession: async ({ sessionId }) => {
      interrupted.push(sessionId);
      return { status: "interrupted" };
    },
    routeSlashCommand: async ({ sessionId, text }) => {
      slashCommands.push({ session_id: sessionId, text });
      return { status: "slash_routed", session_id: sessionId };
    },
    runTerminalCommand: async ({ sessionId, command }) => {
      terminalCommands.push({ session_id: sessionId, command });
      const terminalExecId = `p080-terminal-${terminalCommands.length}`;
      return {
        status: "terminal_started",
        session_id: sessionId,
        exec_id: terminalExecId,
        terminal_exec_id: terminalExecId,
      };
    },
    transactionStore,
    logger: { log() {}, info() {}, warn() {} },
  });
  return {
    manager,
    committed,
    committedMedia,
    delivered,
    bindingById,
    interrupted,
    slashCommands,
    terminalCommands,
    sessionById,
  };
}

function queuePhoto(adapter, { updateId, chatId, fileId, caption }) {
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
      chat: { id: chatId, type: "private" },
      from: { id: "owner", username: "owner", is_bot: false },
      caption,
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

function transcriptForTurn({ sessionId, sourceEventId, assistantText }) {
  const providerTurnId = `${sessionId}-turn`;
  return [
    {
      seq: 1,
      matrix_event_id: sourceEventId,
      role: "user",
      text: `request for ${sessionId}`,
      semantic_type: "message.user",
    },
    {
      seq: 2,
      matrix_event_id: `$${sessionId}-assistant`,
      role: "assistant",
      text: assistantText,
      semantic_type: "message.assistant",
      lifecycle: "provider_response_committed",
      source_user_event_id: sourceEventId,
      provider_turn_id: providerTurnId,
      provider_completion_marker: PROVIDER_COMPLETION_MARKER,
      provider_completion_state: "pending_turn_completion",
    },
    {
      seq: 3,
      matrix_event_id: `$${sessionId}-completion`,
      role: "control-status",
      text: "Provider turn completed.",
      semantic_type: "session_lifecycle",
      lifecycle: "completed",
      source_user_event_id: sourceEventId,
      provider_turn_id: providerTurnId,
      provider_completion_turn_id: providerTurnId,
      provider_completion_marker: PROVIDER_COMPLETION_MARKER,
      provider_completion_state: "turn_completed",
      provider_completion_status: "completed",
      provider_completion_success: true,
    },
  ];
}

const root = mkdtempSync(join(tmpdir(), "oysterun-p080-ownership-"));
try {
  const folderA = join(root, "agent-a");
  const folderB = join(root, "agent-b");
  const folderAliasA = join(root, "agent-a-alias");
  mkdirSync(folderA);
  mkdirSync(folderB);
  symlinkSync(folderA, folderAliasA);

  {
    const first = {
      id: "same-folder-first",
      agentId: "agent-a",
      cwd: folderA,
      alive: true,
      telegramConfig: telegramConfig("folder-first-token"),
    };
    const sibling = {
      id: "same-folder-sibling",
      agentId: "agent-a-sibling",
      cwd: folderAliasA,
      alive: true,
      telegramConfig: telegramConfig("folder-sibling-token"),
    };
    const firstAdapter = new DeferredIdentityAdapter();
    const siblingAdapter = new TelegramMockAdapter();
    const { manager } = createHarness({
      sessions: [first, sibling],
      adapters: new Map([
        [first.id, firstAdapter],
        [sibling.id, siblingAdapter],
      ]),
    });
    const firstStart = manager.ensureSession(first, "concurrent_folder_owner");
    const siblingResult = await manager.ensureSession(
      sibling,
      "concurrent_folder_sibling"
    );
    assert.equal(siblingResult.status, "telegram_listener_disabled");
    assert.equal(
      siblingResult.reason,
      "agent_folder_owned_by_another_session"
    );
    assert.equal(siblingResult.owner_session_id, first.id);
    firstAdapter.releaseIdentity();
    assert.equal((await firstStart).status, "telegram_listener_started");
    assert.equal(manager.runtimeStatus(first.id).listening, true);
    assert.equal(manager.runtimeStatus(sibling.id).listening, false);

    manager.stopSession(first.id, "owner_stopped");
    assert.equal(manager.runtimeStatus(sibling.id).status, "telegram_listener_inactive");
    assert.equal(manager.listeners.has(sibling.id), false);
    assert.equal(
      (await manager.ensureSession(sibling, "explicit_sibling_refresh")).status,
      "telegram_listener_started"
    );
  }

  {
    const first = {
      id: "same-bot-first",
      agentId: "agent-a",
      cwd: folderA,
      alive: true,
      telegramConfig: telegramConfig("shared-bot-token"),
    };
    const second = {
      id: "same-bot-second",
      agentId: "agent-b",
      cwd: folderB,
      alive: true,
      telegramConfig: telegramConfig("shared-bot-token"),
    };
    const firstAdapter = new DeferredIdentityAdapter();
    const secondAdapter = new TelegramMockAdapter();
    const { manager } = createHarness({
      sessions: [first, second],
      adapters: new Map([
        [first.id, firstAdapter],
        [second.id, secondAdapter],
      ]),
    });
    const firstStart = manager.ensureSession(first, "concurrent_bot_owner");
    const secondResult = await manager.ensureSession(
      second,
      "concurrent_bot_sibling"
    );
    assert.equal(secondResult.status, "telegram_listener_disabled");
    assert.equal(secondResult.reason, "bot_identity_owned_by_another_session");
    assert.equal(secondResult.owner_session_id, first.id);
    firstAdapter.releaseIdentity();
    await firstStart;
  }

  {
    const sessionA = {
      id: "independent-a",
      agentId: "agent-a",
      cwd: folderA,
      alive: true,
      telegramConfig: telegramConfig("independent-token-a"),
    };
    const sessionB = {
      id: "independent-b",
      agentId: "agent-b",
      cwd: folderB,
      alive: true,
      telegramConfig: telegramConfig("independent-token-b"),
    };
    const adapterA = new TelegramMockAdapter({
      botIdentity: { id: "8001", username: "p080_a_bot" },
    });
    const adapterB = new TelegramMockAdapter({
      botIdentity: { id: "8002", username: "p080_b_bot" },
    });
    const transcriptBySessionId = new Map();
    const transactionStore = new TelegramMediaTransactionStore({
      filePath: join(root, "p080-media-transactions.json"),
    });
    const {
      manager,
      committed,
      committedMedia,
      interrupted,
      slashCommands,
      terminalCommands,
      sessionById,
    } = createHarness({
      sessions: [sessionA, sessionB],
      adapters: new Map([
        [sessionA.id, adapterA],
        [sessionB.id, adapterB],
      ]),
      transcriptBySessionId,
      transactionStore,
    });
    assert.equal(
      (await manager.ensureSession(sessionA, "independent_a")).status,
      "telegram_listener_started"
    );
    assert.equal(
      (await manager.ensureSession(sessionB, "independent_b")).status,
      "telegram_listener_started"
    );
    assert.equal(manager.runtimeStatus(sessionA.id).listener_count, 2);
    assert.equal(
      (await manager.ensureSession(sessionA, "idempotent_refresh")).status,
      "telegram_listener_already_active"
    );

    adapterA.queueMessage({
      updateId: 1,
      chatId: "chat-a",
      text: "message only for A",
      fromId: "owner-a",
    });
    adapterB.queueMessage({
      updateId: 11,
      chatId: "chat-b",
      text: "message only for B",
      fromId: "owner-b",
    });
    await manager.pollSession(sessionA.id, { timeoutSeconds: 0 });
    await manager.pollSession(sessionB.id, { timeoutSeconds: 0 });
    assert.deepEqual(
      committed.map((entry) => [entry.session_id, entry.room_id, entry.text]),
      [
        [sessionA.id, `!${sessionA.id}:oysterun.local`, "message only for A"],
        [sessionB.id, `!${sessionB.id}:oysterun.local`, "message only for B"],
      ]
    );
    assert.equal(manager.listeners.get(sessionA.id).updateOffset, 2);
    assert.equal(manager.listeners.get(sessionB.id).updateOffset, 12);
    assert.equal(
      manager.listeners.get(sessionA.id).knownChats.get("chat-a").chatType,
      "private"
    );
    assert.equal(
      manager.listeners.get(sessionB.id).knownChats.get("chat-b").chatType,
      "private"
    );

    adapterA.queueMessage({
      updateId: 2,
      chatId: "chat-a",
      text: "!printf A",
      fromId: "owner-a",
    });
    adapterB.queueMessage({
      updateId: 12,
      chatId: "chat-b",
      text: "!printf B",
      fromId: "owner-b",
    });
    await manager.pollSession(sessionA.id, { timeoutSeconds: 0 });
    await manager.pollSession(sessionB.id, { timeoutSeconds: 0 });
    const callbackA = adapterA
      .getSentMessages()
      .find((entry) => entry.kind === "terminal_confirmation")
      ?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
    const callbackB = adapterB
      .getSentMessages()
      .find((entry) => entry.kind === "terminal_confirmation")
      ?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
    assert.match(callbackA, /^telegram_terminal_run:/);
    assert.match(callbackB, /^telegram_terminal_run:/);
    adapterA.queueCallback({
      updateId: 3,
      chatId: "chat-a",
      data: callbackA,
      fromId: "owner-a",
    });
    adapterB.queueCallback({
      updateId: 13,
      chatId: "chat-b",
      data: callbackB,
      fromId: "owner-b",
    });
    adapterA.queueMessage({
      updateId: 4,
      chatId: "chat-a",
      text: "/status-a",
      fromId: "owner-a",
    });
    adapterB.queueMessage({
      updateId: 14,
      chatId: "chat-b",
      text: "/status-b",
      fromId: "owner-b",
    });
    adapterA.queueMessage({
      updateId: 5,
      chatId: "chat-a",
      text: "!!continue A",
      fromId: "owner-a",
    });
    adapterB.queueMessage({
      updateId: 15,
      chatId: "chat-b",
      text: "!!continue B",
      fromId: "owner-b",
    });
    queuePhoto(adapterA, {
      updateId: 6,
      chatId: "chat-a",
      fileId: "p080-photo-a",
      caption: "image A",
    });
    queuePhoto(adapterB, {
      updateId: 16,
      chatId: "chat-b",
      fileId: "p080-photo-b",
      caption: "image B",
    });
    await manager.pollSession(sessionA.id, { timeoutSeconds: 0 });
    await manager.pollSession(sessionB.id, { timeoutSeconds: 0 });
    assert.deepEqual(terminalCommands, [
      { session_id: sessionA.id, command: "printf A" },
      { session_id: sessionB.id, command: "printf B" },
    ]);
    assert.deepEqual(slashCommands, [
      { session_id: sessionA.id, text: "/status-a" },
      { session_id: sessionB.id, text: "/status-b" },
    ]);
    assert.deepEqual(interrupted, [sessionA.id, sessionB.id]);
    assert.deepEqual(
      committedMedia.map((entry) => [
        entry.session_id,
        entry.room_id,
        entry.caption,
      ]),
      [
        [sessionA.id, `!${sessionA.id}:oysterun.local`, "image A"],
        [sessionB.id, `!${sessionB.id}:oysterun.local`, "image B"],
      ]
    );
    assert.equal(manager.listeners.get(sessionA.id).updateOffset, 7);
    assert.equal(manager.listeners.get(sessionB.id).updateOffset, 17);

    const outboundSourceA =
      manager.listeners.get(sessionA.id).currentOutboundTurn.sourceUserEventId;
    const outboundSourceB =
      manager.listeners.get(sessionB.id).currentOutboundTurn.sourceUserEventId;
    transcriptBySessionId.set(
      sessionA.id,
      transcriptForTurn({
        sessionId: sessionA.id,
        sourceEventId: outboundSourceA,
        assistantText: "assistant only for A",
      })
    );
    transcriptBySessionId.set(
      sessionB.id,
      transcriptForTurn({
        sessionId: sessionB.id,
        sourceEventId: outboundSourceB,
        assistantText: "assistant only for B",
      })
    );
    await manager.flushOutboundTranscript(sessionA.id);
    assert.deepEqual(
      adapterA
        .getSentMessages()
        .filter((entry) => entry.kind === "assistant_message")
        .map((entry) => [entry.chat_id, entry.text]),
      [["chat-a", "assistant only for A"]]
    );
    assert.equal(
      manager.runtimeStatus(sessionA.id).last_outbound_finalization?.outcome,
      "provider_turn_completed_after_assistant_delivery"
    );
    assert.equal(
      adapterB
        .getSentMessages()
        .filter((entry) => entry.kind === "assistant_message").length,
      0
    );
    await manager.flushOutboundTranscript(sessionB.id);
    assert.deepEqual(
      adapterB
        .getSentMessages()
        .filter((entry) => entry.kind === "assistant_message")
        .map((entry) => [entry.chat_id, entry.text]),
      [["chat-b", "assistant only for B"]]
    );
    assert.equal(
      manager.runtimeStatus(sessionB.id).last_outbound_finalization?.outcome,
      "provider_turn_completed_after_assistant_delivery"
    );

    manager.stopSession(sessionA.id, "normal_session_restart_stop");
    const replacementA = {
      ...sessionA,
      telegramConfig: telegramConfig("runtime-value-that-must-be-replaced"),
    };
    sessionById.set(sessionA.id, replacementA);
    let resolvedFolder = null;
    const normalRestore = await restorePersistedTelegramSession({
      session: replacementA,
      reason: "session_restart_restore",
      ownedBeforeRestart: true,
      resolveConfig(folder) {
        resolvedFolder = folder;
        return { layers: { persisted: telegramConfig("independent-token-a") } };
      },
      buildConfig(layers) {
        return layers.persisted;
      },
      refreshSession(candidate, reason) {
        return manager.ensureSession(candidate, reason);
      },
    });
    assert.equal(resolvedFolder, folderA);
    assert.equal(normalRestore.status, "telegram_listener_restored");
    assert.equal(normalRestore.listening, true);
    assert.equal(replacementA.telegramConfig.botToken, "independent-token-a");
    assert.equal(manager.runtimeStatus(sessionA.id).listener_count, 2);

    const restartSnapshot = manager.snapshotHostRestartState();
    const serializedSnapshot = JSON.stringify(restartSnapshot);
    assert.equal(restartSnapshot.owners.length, 2);
    assert.equal(restartSnapshot.active_owner_session_ids.length, 2);
    assert.equal(restartSnapshot.raw_credentials_serialized, false);
    assert.equal(serializedSnapshot.includes("independent-token-a"), false);
    assert.equal(serializedSnapshot.includes("independent-token-b"), false);
    assert.equal(serializedSnapshot.includes("owner-a"), false);
    assert.equal(serializedSnapshot.includes("chat-a"), false);

    const restartConfigDir = join(root, "restart-config");
    const prepared = prepareHostRestartRestoreState({
      configDir: restartConfigDir,
      stackName: "p080_test",
      trigger: "p080_test_restart",
      runtimeSnapshot: {
        sessions: [],
        telegram: {
          ...restartSnapshot,
          bot_token: "must-never-survive-restart-snapshot",
          allowed_users: ["must-never-survive-allowed-user"],
          chat_id: "must-never-survive-chat-id",
        },
      },
    });
    const preparedOnDisk = readHostRestartRestoreState({
      configDir: restartConfigDir,
    });
    const preparedJson = JSON.stringify(preparedOnDisk);
    assert.equal(prepared.state, "prepared");
    assert.equal(preparedJson.includes("must-never-survive"), false);
    assert.equal(
      buildHostRestartRestoreSummary(preparedOnDisk).counts.telegram_owners,
      2
    );
    assert.equal(
      consumeHostRestartRestoreState({
        configDir: restartConfigDir,
        stackName: "p080_test",
        restoreResult: {
          telegram_restore: {
            status: "telegram_restart_restore_complete",
            raw_credentials_serialized: false,
          },
        },
      }).status,
      "consumed"
    );

    manager.stopSession(sessionA.id, "planned_host_restart_stop_a");
    manager.stopSession(sessionB.id, "planned_host_restart_stop_b");
    const restoredA = { ...replacementA };
    const restoredB = { ...sessionB };
    const sameFolderSibling = {
      id: "planned-same-folder-sibling",
      agentId: "planned-sibling",
      cwd: folderAliasA,
      alive: true,
      telegramConfig: telegramConfig("planned-sibling-token"),
    };
    const plannedHarness = createHarness({
      sessions: [restoredA, restoredB, sameFolderSibling],
      adapters: new Map([
        [restoredA.id, new TelegramMockAdapter()],
        [restoredB.id, new TelegramMockAdapter()],
        [sameFolderSibling.id, new TelegramMockAdapter()],
      ]),
    });
    assert.equal(
      (
        await plannedHarness.manager.ensureSession(
          restoredA,
          "host_restart_restore"
        )
      ).status,
      "telegram_listener_started"
    );
    assert.equal(
      (
        await plannedHarness.manager.ensureSession(
          restoredB,
          "host_restart_restore"
        )
      ).status,
      "telegram_listener_started"
    );
    const plannedSiblingResult = await plannedHarness.manager.ensureSession(
      sameFolderSibling,
      "host_restart_reconcile"
    );
    assert.equal(plannedSiblingResult.status, "telegram_listener_disabled");
    assert.equal(
      plannedSiblingResult.reason,
      "agent_folder_owned_by_another_session"
    );
    assert.equal(plannedHarness.manager.listeners.size, 2);

    const legacyAmbiguity = classifyLegacyTelegramOwnerAmbiguity([
      {
        session_id: "legacy-folder-owner",
        canonical_agent_folder: folderA,
        bot_identity_hash: "legacy-bot-a",
      },
      {
        session_id: "legacy-folder-sibling",
        canonical_agent_folder: folderA,
        bot_identity_hash: "legacy-bot-b",
      },
      {
        session_id: "legacy-bot-sibling",
        canonical_agent_folder: folderB,
        bot_identity_hash: "legacy-bot-a",
      },
    ]);
    assert.equal(
      legacyAmbiguity.get("legacy-folder-owner"),
      "legacy_agent_folder_owner_ambiguous"
    );
    assert.equal(
      legacyAmbiguity.get("legacy-folder-sibling"),
      "legacy_agent_folder_owner_ambiguous"
    );
    assert.equal(
      legacyAmbiguity.get("legacy-bot-sibling"),
      "legacy_bot_identity_owner_ambiguous"
    );

    const priorOwnerRecord = restartSnapshot.owners.find(
      (entry) => entry.session_id === sessionA.id
    );
    const unavailableOwnerRecords = [];
    const failedPriorOwner = { ...restoredA };
    const failedRestore = await restorePersistedTelegramSession({
      session: failedPriorOwner,
      reason: "host_restart_restore",
      ownedBeforeRestart: true,
      resolveConfig() {
        const error = new Error("config unavailable");
        error.code = "telegram_restore_test_config_unavailable";
        throw error;
      },
      buildConfig() {
        throw new Error("unreachable");
      },
      refreshSession() {
        throw new Error("unreachable");
      },
    });
    assert.equal(
      failedRestore.status,
      "telegram_restore_config_resolution_failed"
    );
    appendUnavailableTelegramOwnerRecord(
      unavailableOwnerRecords,
      priorOwnerRecord
    );
    assert.equal(unavailableOwnerRecords.length, 1);
    assert.equal(
      findUnavailableTelegramOwnerConflict(unavailableOwnerRecords, {
        agent_folder_identity_hash: "different-folder",
        bot_identity_hash: priorOwnerRecord.bot_identity_hash,
      })?.session_id,
      sessionA.id
    );
    assert.equal(
      findUnavailableTelegramOwnerConflict(unavailableOwnerRecords, {
        agent_folder_identity_hash:
          priorOwnerRecord.agent_folder_identity_hash,
        bot_identity_hash: "different-bot",
      })?.session_id,
      sessionA.id
    );
  }

  {
    const session = {
      id: "lost-pending-claim",
      agentId: "lost-claim-agent",
      cwd: folderA,
      alive: true,
      telegramConfig: telegramConfig("lost-claim-token"),
    };
    const adapter = new DeferredIdentityAdapter();
    const { manager } = createHarness({
      sessions: [session],
      adapters: new Map([[session.id, adapter]]),
    });
    const start = manager.ensureSession(session, "lost_claim_start");
    assert.equal(manager.runtimeStatus(session.id).pending, true);
    manager.stopSession(session.id, "cancel_pending_claim");
    adapter.releaseIdentity();
    await assert.rejects(start, (err) => {
      assert.equal(
        err.code,
        "telegram_ownership_claim_lost_during_startup"
      );
      return true;
    });
    assert.equal(manager.ownershipClaims.size, 0);
    assert.equal(manager.agentFolderOwners.size, 0);
    assert.equal(manager.botIdentityOwners.size, 0);
    assert.equal(manager.listeners.size, 0);
  }

  {
    const missingFolderSession = {
      id: "missing-folder",
      agentId: "missing-folder-agent",
      cwd: join(root, "does-not-exist"),
      alive: true,
      telegramConfig: telegramConfig("missing-folder-token"),
    };
    const adapter = new TelegramMockAdapter();
    const { manager } = createHarness({
      sessions: [missingFolderSession],
      adapters: new Map([[missingFolderSession.id, adapter]]),
    });
    await assert.rejects(
      manager.ensureSession(missingFolderSession, "missing_folder"),
      (err) => {
        assert.equal(err.code, "telegram_agent_folder_unreadable");
        return true;
      }
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(
  "PASS P080 scoped Telegram ownership, races, multi-listener routing/media/commands/outbound isolation, restart restoration, fail-closed ambiguity, and redaction"
);
