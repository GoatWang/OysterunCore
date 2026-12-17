import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { deepStrictEqual } from "node:assert";
import { HOST_PRODUCT_CAPABILITY_SCOPES } from "./runtime-capability-catalog.mjs";
import { serializeAgentTelegramConfig } from "./agent-config.mjs";
import { spawn, spawnSync } from "child_process";
import { createHash, randomUUID } from "crypto";
import { EventEmitter } from "events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { Script } from "vm";
import { WebSocket } from "ws";
import { normalizeOysterunInternalAppRouteTarget } from "../dev/client/web-chat/src/oysterun/OysterunInternalAppRoute.js";

import {
  ClaudeCodeAdapter,
  LEGACY_TELEGRAM_PRODUCT_FLAG_KEY,
  OYSTERUN_SEMANTIC_CATEGORIES,
  OYSTERUN_SEMANTIC_NAMESPACE,
  SessionManager,
  TEST_DASHBOARD_PASSWORD,
  TEST_OYSTERUN_SEMANTIC_NAMESPACE,
  TEST_ROUTEC_SEARCH_CATEGORIES,
  TelegramMockAdapter,
  __dirname,
  assert,
  assertMatrixProductTranscriptContract,
  assertRouteCProviderControlResponseSuccess,
  buildCompleteSessionSetupBody,
  buildOysterunSemanticMatrixContent,
  buildP131LargeToolContent,
  buildRouteCMatrixSemanticSearchContent,
  buildRouteTestProductSessionSetupBody,
  cancelRouteCHost2IntakeForMatrixEvent,
  captureOptionalFile,
  createFakeChildProcess,
  createManagedSessionManager,
  createRecordingCodexAdapter,
  createRouteCMatrixFacade,
  createRouteCMatrixFacadeHarness,
  createTelegramBridgeManager,
  createToolEventDetailStore,
  emitJsonLine,
  ensureRouteCMatrixControlBinding,
  failed,
  fetchDashboardJson,
  fetchDashboardPostJson,
  finishBoundaryTests,
  getRequiredRouteCActor,
  getRouteCHost2IntakeProof,
  getRouteCMatrixActorByKey,
  getRouteCMatrixRoomBinding,
  getRouteCMatrixSyncLongPollDiagnostics,
  handleRouteCMatrixStorageRequest,
  hostConfig,
  hostConfigPath,
  hostDebugConfigPath,
  openWebSocketAndInteractUntil,
  prepareRouteCMatrixIntakeForProviderDelivery,
  projectToolEventForClientTransfer,
  readLegacyTranscriptOrEmpty,
  readMatrixTranscriptLatestCommittedSeq,
  readMatrixTranscriptMessagesAfter,
  readMatrixTranscriptPage,
  readMatrixTranscriptRecentTail,
  readRouteCMatrixReadAuthorityMessages,
  readRouteCMatrixStorageContext,
  readRouteCMatrixStorageEvent,
  readRouteCMatrixStorageSync,
  readRouteCMatrixStorageTimeline,
  readRouteCMatrixToolEventDetail,
  resetRouteCMatrixSyncLongPollDiagnosticsForTest,
  restoreOptionalFile,
  routeAgentAUpload,
  routeAgentFolderA,
  routeCArtifacts,
  routeCMatrixBodyKeywordSearch,
  routeCMatrixFacadeRequest,
  routeCTestPromiseState,
  routeCTestSyncToken,
  routeTestServer,
  routeTestToken,
  runRouteCMatrixStorageWriteBatch,
  saveRouteHistoryRecord,
  seedRouteCMatrixBranchCopySource,
  sessionHistoryManager,
  setupThrough,
  startRouteControlResponseFixtureSession,
  supersededTest,
  tempHomeDir,
  test,
  testAsync,
  testAsyncWithChatDiagnostics,
  transcriptManager,
  transcriptStore,
  uploadManager,
  waitForCondition,
  writeRouteCMatrixStorageMessage,
  seedRouteCMatrixTranscriptRows,
} from "./host-boundary-test-support.mjs";

// P455 section 4 step 4: the routec-matrix part of the former test-host-boundary.mjs.

await setupThrough(0);
test("test-only mock semantic fixture helper remains isolated from product runtime", () => {
  const testOnlySource = readFileSync(
    resolve(__dirname, "adapters/test-only-mock-chat-adapter.mjs"),
    "utf-8"
  );
  assert(
    testOnlySource.includes("semantic_fixture_id") &&
      testOnlySource.includes("Product SessionManager must not import"),
    "semantic fixture helper must remain explicitly test-only"
  );
});

test("OysterunSendAdapter preserves Matrix SDK generated transaction ids", () => {
  const sendAdapterSource = readFileSync(
    resolve(__dirname, "../dev/client/web-chat/src/oysterun/OysterunSendAdapter.ts"),
    "utf-8"
  );
  assert(
    sendAdapterSource.includes(
      "mx.sendMessage(activeRoomId, correlatedContent as any)"
    ),
    "client Matrix sends must let matrix-js-sdk generate the transaction id"
  );
  assert(
    !sendAdapterSource.includes("contentHashTxn") &&
      !sendAdapterSource.includes("semanticIdentityHash") &&
      !sendAdapterSource.includes("transaction_id"),
    "client Matrix sends must not inject content-hash transaction ids"
  );
});

await setupThrough(5);
test("P56PostFix1 unbound stop cleanup bypass is limited to missing Route C Matrix binding", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const helperSourceStart = serverSource.indexOf(
    "async function requireRouteCStopRequestSemanticCommitOrUnboundCleanup"
  );
  const helperSourceEnd = serverSource.indexOf(
    "function routeCSessionControlSemanticErrorResponse",
    helperSourceStart
  );
  const helperSource =
    helperSourceStart >= 0 && helperSourceEnd > helperSourceStart
      ? serverSource.slice(helperSourceStart, helperSourceEnd)
      : "";
  const stopRouteStart = serverSource.indexOf(
    'if (req.method === "POST" && path === "/session/stop")'
  );
  const stopRouteEnd = serverSource.indexOf("// ── POST /session/rename", stopRouteStart);
  const stopRouteBody =
    stopRouteStart >= 0 && stopRouteEnd > stopRouteStart
      ? serverSource.slice(stopRouteStart, stopRouteEnd)
      : "";
  assert(
    helperSource.includes('event?.type === "control.request"') &&
      helperSource.includes('event?.control_kind === "stop"') &&
      helperSource.includes('stage === "stop_session_action"') &&
      helperSource.includes('stage === "force_stop_session_action"') &&
      helperSource.includes("isRouteCSessionControlMissingBindingCommitError") &&
      helperSource.includes("throw err;"),
    "unbound stop cleanup helper must only bypass request-stage stop/force-stop missing-binding errors and throw all other semantic failures"
  );
  assert(
    serverSource.includes(
      'status: "routec_control_semantic_unbound_stop_cleanup"'
    ) &&
      serverSource.includes("transcript_db_fallback_used: false") &&
      serverSource.includes("host_db_transcript_product_truth: false") &&
      serverSource.includes("matrix_transcript_truth_claimed: false") &&
      serverSource.includes("readiness_claimed: false") &&
      serverSource.includes("foundation_pass_claimed: false"),
    "unbound cleanup metadata must explicitly avoid Matrix/transcript/readiness/foundation claims"
  );
  assert(
    stopRouteBody.includes(
      "await requireRouteCStopRequestSemanticCommitOrUnboundCleanup"
    ) &&
      stopRouteBody.includes("if (!routeCUnboundStopCleanup)") &&
      stopRouteBody.includes(
        "await requireRouteCSessionControlSemanticCommit"
      ) &&
      stopRouteBody.includes("routec_control_semantic_unbound_cleanup") &&
      stopRouteBody.indexOf("schedulerService.clearSessionLoopRuntimeState") >
        stopRouteBody.indexOf("await sessionManager.stopSession(session.id)"),
    "stop route must use the scoped unbound cleanup helper, keep strict outcome commits for bound sessions, and preserve P59 cleanup after successful stop"
  );
});

test("transcript page returns persisted assistant tool_events", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-page-")
  );
  const sessionId = "session-tool-page";
  transcriptManager.appendTurn(tempAgentFolder, "agent-page", sessionId, [
    {
      role: "user",
      content: "run tool-heavy task",
      timestamp: "2026-03-24T03:00:00.000Z",
    },
    {
      role: "assistant",
      content: "done",
      timestamp: "2026-03-24T03:00:01.000Z",
      tool_summary: [
        "Called exec_command",
        "stderr: warning",
        "exec_command completed",
      ],
      tool_events: [
        { type: "tool.call", name: "exec_command", input: { command: "ls" } },
        { type: "stderr", text: "warning" },
        {
          type: "tool.result",
          name: "exec_command",
          content: { stdout: "file.txt\n", exit_code: 0 },
          is_error: false,
        },
      ],
    },
  ]);

  const page = transcriptManager.getTranscriptPage(
    tempAgentFolder,
    "agent-page",
    sessionId,
    { limit: 10 }
  );
  assert(
    Array.isArray(page.messages),
    "expected transcript page messages array"
  );
  assert(
    page.messages.length === 2,
    `expected 2 transcript page messages, got ${page.messages.length}`
  );
  assert(
    Array.isArray(page.messages[1].tool_events),
    "expected persisted tool_events on assistant message"
  );
  assert(
    page.messages[1].tool_events.length === 3,
    `expected 3 persisted tool_events, got ${page.messages[1].tool_events?.length}`
  );
  assert(
    page.messages[1].tool_events[1].type === "stderr",
    "expected stderr tool event to persist"
  );
});

test("getTranscript preserves grouped transcript metadata for persisted assistant rows", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-grouped-")
  );
  const sessionId = "session-grouped-transcript";
  transcriptManager.appendTurn(tempAgentFolder, "agent-grouped", sessionId, [
    {
      role: "user",
      content: "inspect this turn",
      timestamp: "2026-03-24T03:05:00.000Z",
    },
    {
      role: "assistant",
      content: "first reasoning chunk",
      timestamp: "2026-03-24T03:05:01.000Z",
      message_type: "thinking",
      turn_id: "turn-grouped-1",
    },
    {
      role: "assistant",
      content: JSON.stringify({
        type: "tool.call",
        name: "exec_command",
        input: { command: "pwd" },
      }),
      timestamp: "2026-03-24T03:05:02.000Z",
      message_type: "tool_call",
      turn_id: "turn-grouped-1",
    },
    {
      role: "assistant",
      content: "final assistant reply",
      timestamp: "2026-03-24T03:05:03.000Z",
      turn_id: "turn-grouped-1",
    },
  ]);

  const transcript = transcriptManager.getTranscript(
    tempAgentFolder,
    "agent-grouped",
    sessionId
  );
  assert(Array.isArray(transcript), "expected transcript array");
  assert(
    transcript.length === 4,
    `expected 4 transcript rows, got ${transcript.length}`
  );
  assert(
    transcript[1].message_type === "thinking",
    `expected thinking message_type, got ${transcript[1].message_type}`
  );
  assert(
    transcript[1].turn_id === "turn-grouped-1",
    `expected preserved turn_id, got ${transcript[1].turn_id}`
  );
  assert(
    transcript[1].created_at === "2026-03-24T03:05:01.000Z",
    `expected created_at to match timestamp, got ${transcript[1].created_at}`
  );
  assert(
    transcript[2].message_type === "tool_call",
    `expected tool_call message_type, got ${transcript[2].message_type}`
  );
  assert(
    transcript[3].turn_id === "turn-grouped-1",
    `expected final assistant turn_id, got ${transcript[3].turn_id}`
  );
});

test("transcript messages after seq returns later committed messages in seq order", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-after-seq-")
  );
  const sessionId = "session-after-seq";
  transcriptManager.appendTurn(tempAgentFolder, "agent-after", sessionId, [
    {
      role: "user",
      content: "first",
      timestamp: "2026-03-24T03:10:00.000Z",
    },
    {
      role: "assistant",
      content: "second",
      timestamp: "2026-03-24T03:10:01.000Z",
    },
    {
      role: "user",
      content: "third",
      timestamp: "2026-03-24T03:10:02.000Z",
      message_id: "client-message-third",
    },
    {
      role: "assistant",
      content: "fourth",
      timestamp: "2026-03-24T03:10:03.000Z",
    },
  ]);

  const result = transcriptManager.getTranscriptMessagesAfter(
    tempAgentFolder,
    "agent-after",
    sessionId,
    {
      afterSeq: 2,
      limit: 10,
    }
  );

  assert(Array.isArray(result.messages), "expected messages array");
  assert(
    result.messages.length === 2,
    `expected 2 later messages, got ${result.messages.length}`
  );
  assert(
    result.messages[0].seq === 3,
    `expected first returned seq 3, got ${result.messages[0].seq}`
  );
  assert(
    result.messages[1].seq === 4,
    `expected second returned seq 4, got ${result.messages[1].seq}`
  );
  assert(
    result.messages[0].message_id === "client-message-third",
    `expected preserved message_id, got ${result.messages[0].message_id}`
  );
  assert(
    result.sync.after_seq === 2,
    `expected sync after_seq 2, got ${result.sync.after_seq}`
  );
  assert(
    result.sync.next_after_seq === 4,
    `expected next_after_seq 4, got ${result.sync.next_after_seq}`
  );
  assert(
    result.sync.latest_seq === 4,
    `expected latest_seq 4, got ${result.sync.latest_seq}`
  );
  assert(result.sync.has_more === false, "expected no extra later messages");
});

test("copyTranscript leaves the parent transcript untouched", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-parent-")
  );
  const sourceSessionId = "parent-session-untouched";
  const childSessionId = "child-session-untouched";
  transcriptManager.appendTurn(
    tempAgentFolder,
    "agent-parent",
    sourceSessionId,
    {
      role: "user",
      content: "do not mutate parent",
      timestamp: "2026-03-24T02:10:00.000Z",
    }
  );

  const sourcePath = transcriptManager.getTranscriptPath(
    tempAgentFolder,
    "agent-parent",
    sourceSessionId
  );
  const sourceRawBefore = readFileSync(sourcePath, "utf-8");
  transcriptManager.copyTranscript(
    tempAgentFolder,
    "agent-parent",
    sourceSessionId,
    childSessionId
  );
  const sourceRawAfter = readFileSync(sourcePath, "utf-8");

  assert(
    sourceRawAfter === sourceRawBefore,
    "parent transcript bytes should remain unchanged after copy"
  );
});

test("child transcripts append new turns after the copied parent history", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-append-")
  );
  const sourceSessionId = "parent-session-append";
  const childSessionId = "child-session-append";
  transcriptManager.appendTurn(
    tempAgentFolder,
    "agent-append",
    sourceSessionId,
    [
      {
        role: "user",
        content: "parent question",
        timestamp: "2026-03-24T02:20:00.000Z",
      },
      {
        role: "assistant",
        content: "parent answer",
        timestamp: "2026-03-24T02:20:01.000Z",
      },
    ]
  );

  transcriptManager.copyTranscript(
    tempAgentFolder,
    "agent-append",
    sourceSessionId,
    childSessionId
  );
  transcriptManager.appendTurn(
    tempAgentFolder,
    "agent-append",
    childSessionId,
    [
      {
        role: "user",
        content: "child follow-up",
        timestamp: "2026-03-24T02:20:02.000Z",
      },
      {
        role: "assistant",
        content: "child answer",
        timestamp: "2026-03-24T02:20:03.000Z",
      },
    ]
  );

  const childTranscript = transcriptManager.getTranscript(
    tempAgentFolder,
    "agent-append",
    childSessionId
  );
  assert(
    childTranscript.length === 4,
    `expected 4 child transcript entries, got ${childTranscript.length}`
  );
  assert(
    childTranscript[0].content === "parent question",
    "expected copied parent history first"
  );
  assert(
    childTranscript[1].content === "parent answer",
    "expected copied parent assistant message second"
  );
  assert(
    childTranscript[2].content === "child follow-up",
    "expected child user turn after copied history"
  );
  assert(
    childTranscript[3].content === "child answer",
    "expected child assistant turn last"
  );
});

test("copyTranscript duplicates attachment reference rows into the child session", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-copy-attachments-")
  );
  const uploaded = uploadManager.saveUploadedFiles(
    tempAgentFolder,
    "agent-copy-attachments",
    [
      {
        filename: "copy-photo.png",
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01]),
      },
    ]
  )[0];
  const sourceSessionId = "parent-session-attachments";
  const childSessionId = "child-session-attachments";
  transcriptManager.appendTurn(
    tempAgentFolder,
    "agent-copy-attachments",
    sourceSessionId,
    {
      role: "user",
      content: `[Attached files]\n${uploaded.saved_path}\n\nUser message:\nphoto prompt`,
      timestamp: "2026-03-24T02:25:00.000Z",
    }
  );

  transcriptManager.copyTranscript(
    tempAgentFolder,
    "agent-copy-attachments",
    sourceSessionId,
    childSessionId
  );

  const childAttachments = transcriptStore
    .getTranscriptStore()
    .getAttachmentRecords(childSessionId);
  assert(
    childAttachments.length === 1,
    `expected one copied attachment row, got ${childAttachments.length}`
  );
  assert(
    childAttachments[0].file_path === uploaded.saved_path,
    "expected copied attachment path to match parent"
  );
  assert(
    childAttachments[0].stored_name === uploaded.saved_path.split("/").pop(),
    "expected copied stored_name"
  );
});

test("deleting a parent history record does not break the child record or child transcript", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-history-prune-child-")
  );
  transcriptManager.appendTurn(
    tempAgentFolder,
    "agent-prune",
    "parent-prune-session",
    {
      role: "user",
      content: "parent transcript",
      timestamp: "2026-03-24T02:40:00.000Z",
    }
  );
  transcriptManager.copyTranscript(
    tempAgentFolder,
    "agent-prune",
    "parent-prune-session",
    "child-prune-session"
  );

  sessionHistoryManager.saveSessionRecord({
    session_id: "parent-prune-session",
    session_name: "parent-prune-session-name",
    agent_id: "agent-prune",
    agent_folder: tempAgentFolder,
    runtime: "claude",
    model: "sonnet",
    created_at: "2026-03-24T02:40:00.000Z",
    last_active_at: "2026-03-24T02:40:00.000Z",
  });
  sessionHistoryManager.saveSessionRecord({
    session_id: "child-prune-session",
    session_name: "child-prune-session-name",
    parent_session_id: "parent-prune-session",
    agent_id: "agent-prune",
    agent_folder: tempAgentFolder,
    runtime: "claude",
    model: "sonnet",
    created_at: "2026-03-24T02:41:00.000Z",
    last_active_at: "2026-03-24T02:41:00.000Z",
  });

  sessionHistoryManager.deleteSessionRecord("parent-prune-session");

  const childRecord = sessionHistoryManager
    .getSessionHistory()
    .find((entry) => entry.session_id === "child-prune-session");
  assert(childRecord, "expected child record to remain after parent deletion");
  assert(
    childRecord.parent_session_id === "parent-prune-session",
    "expected parent_session_id reference to remain intact"
  );
  const childTranscript = transcriptManager.getTranscript(
    tempAgentFolder,
    "agent-prune",
    "child-prune-session"
  );
  assert(
    childTranscript.length === 1,
    "expected child transcript to remain loadable after parent history deletion"
  );
});

await setupThrough(17);
await testAsync(
  "P57 Telegram bridge owns one listener, skips old backlog, and delivers inbound only after Matrix commit",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    mockTelegram.queueMessage({
      updateId: 1,
      chatId: "telegram-chat-1",
      text: "old backlog must not deliver",
      fromId: "12345",
    });
    const binding = {
      host_session_id: "telegram-session-1",
      host_agent_id: "telegram-agent-1",
      matrix_room_id: "!telegram-session-1:oysterun.local",
      matrix_user_id: "@telegram-human:oysterun.local",
    };
    const session = {
      id: "telegram-session-1",
      agentId: "telegram-agent-1",
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: false,
        botToken: "p57-runtime-secret-token",
        allowedUsers: ["."],
      },
    };
    const ledger = [];
    const manager = createTelegramBridgeManager({
      adapter: mockTelegram,
      autoStartPolling: false,
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 42 }),
      readTranscriptMessagesAfter: async () => ({ messages: [], sync: {} }),
      commitMatrixUserMessage: async ({ text }) => {
        ledger.push({ step: "matrix_commit", text });
        return {
          event_id: "$telegram-user-2",
          txn_id: "telegram-txn-2",
          matrix_user_id: binding.matrix_user_id,
        };
      },
      deliverMatrixUserEvent: async ({ eventId, text }) => {
        ledger.push({ step: "provider_delivery", eventId, text });
        return { delivered: true, event_id: eventId };
      },
    });

    const started = await manager.ensureSession(session, "test_start");
    const duplicate = await manager.ensureSession(session, "test_duplicate");
    assert(
      started.status === "telegram_listener_started" &&
        duplicate.status === "telegram_listener_already_active" &&
        manager.listeners.size === 1,
      "Telegram bridge must keep a single active listener for the same effective session config"
    );
    await manager.pollSession(session.id);
    assert(
      ledger.length === 0,
      "Telegram bridge must skip old backlog during listener startup"
    );

    mockTelegram.queueMessage({
      updateId: 2,
      chatId: "telegram-chat-1",
      text: "new message",
      fromId: "12345",
    });
    await manager.pollSession(session.id);
    assert(
      JSON.stringify(ledger) ===
        JSON.stringify([
          { step: "matrix_commit", text: "new message" },
          {
            step: "provider_delivery",
            eventId: "$telegram-user-2",
            text: "new message",
          },
        ]),
      `expected Matrix commit before provider delivery, got ${JSON.stringify(
        ledger
      )}`
    );
    const statusText = JSON.stringify(manager.runtimeStatus(session.id));
    assert(
      manager.runtimeStatus(session.id).status === "telegram_listener_active" &&
        !statusText.includes("p57-runtime-secret-token") &&
        statusText.includes('"token_redacted":true') &&
        statusText.includes('"allowed_users_redacted":true'),
      "Telegram runtime status must redact bot token and allowed users"
    );
  }
);

await testAsync(
  "P116 Telegram bridge emits CTB-style typing action only during provider follow-through and preserves transcript truth",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    const binding = {
      host_session_id: "telegram-p116-typing-session",
      host_agent_id: "telegram-p116-typing-agent",
      matrix_room_id: "!telegram-p116-typing:oysterun.local",
      matrix_user_id: "@telegram-p116-typing:oysterun.local",
    };
    const session = {
      id: "telegram-p116-typing-session",
      agentId: "telegram-p116-typing-agent",
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: true,
        botToken: "p116-typing-secret-token",
        allowedUsers: ["."],
      },
    };
    const scheduledTimers = [];
    const clearedTimers = [];
    const transcriptBatches = [
      [
        {
          seq: 1,
          matrix_event_id: "$telegram-p116-user",
          role: "user",
          text: "start provider work",
          semantic_type: "message.user",
        },
        {
          seq: 2,
          matrix_event_id: "$telegram-p116-progress",
          role: "assistant",
          text: "working",
          semantic_type: "message.assistant",
          lifecycle: "provider_response_committed",
          provider_completion_state: "pending_turn_completion",
          source_user_event_id: "$telegram-p116-user",
          provider_turn_id: "p116-provider-turn",
        },
      ],
      [],
      [
        {
          seq: 3,
          matrix_event_id: "$telegram-p116-final",
          role: "assistant",
          text: "done",
          semantic_type: "message.assistant",
          lifecycle: "provider_response_committed",
          provider_completion_state: "pending_turn_completion",
          source_user_event_id: "$telegram-p116-user",
          provider_turn_id: "p116-provider-turn",
        },
        {
          seq: 4,
          matrix_event_id: "$telegram-p116-completion",
          role: "control-status",
          text: "Provider turn completed.",
          semantic_type: "session_lifecycle",
          source_user_event_id: "$telegram-p116-user",
          provider_turn_id: "p116-provider-turn",
          provider_completion_turn_id: "p116-provider-turn",
          provider_completion_marker:
            "oysterun_provider_complete_message_notification_v1",
          provider_completion_state: "turn_completed",
          provider_completion_status: "completed",
          provider_completion_success: true,
        },
      ],
    ];
    const manager = createTelegramBridgeManager({
      adapter: mockTelegram,
      autoStartPolling: false,
      setTimeoutFn: (callback, delayMs) => {
        const timer = { callback, delayMs, id: scheduledTimers.length + 1 };
        scheduledTimers.push(timer);
        return timer;
      },
      clearTimeoutFn: (timer) => {
        clearedTimers.push(timer);
      },
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async () => {
        const messages = transcriptBatches.shift() || [];
        return {
          messages,
          sync: { next_after_seq: messages.length ? messages.at(-1).seq : 0 },
        };
      },
      commitMatrixUserMessage: async () => ({
        event_id: "$telegram-p116-user",
        txn_id: "telegram-p116-txn",
        matrix_user_id: binding.matrix_user_id,
      }),
      deliverMatrixUserEvent: async () => ({ delivered: true }),
    });

    await manager.ensureSession(session, "p116_typing_start");
    mockTelegram.queueMessage({
      updateId: 1,
      chatId: "telegram-p116-chat",
      text: "start provider work",
      fromId: "owner",
    });
    await manager.pollSession(session.id, { timeoutSeconds: 0 });
    const afterDelivery = mockTelegram.getSentMessages();
    const firstTyping = afterDelivery.find(
      (entry) => entry.operation === "sendChatAction"
    );
    assert(
      firstTyping?.kind === "assistant_typing" &&
        firstTyping.action === "typing" &&
        firstTyping.chat_id === "telegram-p116-chat" &&
        scheduledTimers[0]?.delayMs === 4000,
      `expected initial typing action and 4000ms repeat schedule, got ${JSON.stringify({
        afterDelivery,
        scheduledTimers,
      })}`
    );

    await scheduledTimers[0].callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const typingCountAfterTick = mockTelegram
      .getSentMessages()
      .filter((entry) => entry.operation === "sendChatAction").length;
    assert(
      typingCountAfterTick === 2 && scheduledTimers[1]?.delayMs === 4000,
      `expected repeated typing action, got ${JSON.stringify({
        operations: mockTelegram.getSentMessages(),
        scheduledTimers,
      })}`
    );

    await manager.pollSession(session.id, { timeoutSeconds: 0 });
    const finalOperations = mockTelegram.getSentMessages();
    const nonTypingOperations = finalOperations
      .filter((entry) => entry.operation !== "sendChatAction")
      .map((entry) => [entry.operation, entry.kind]);
    assert(
      JSON.stringify(nonTypingOperations) ===
        JSON.stringify([
          ["sendMessage", "assistant_message"],
          ["sendMessage", "assistant_message"],
        ]) &&
        clearedTimers.includes(scheduledTimers[1]) &&
        manager.runtimeStatus(session.id).status === "telegram_listener_active",
      `expected typing cleanup on final while preserving Telegram output semantics, got ${JSON.stringify({
        finalOperations,
        clearedTimers,
        status: manager.runtimeStatus(session.id),
      })}`
    );
  }
);

await setupThrough(20);
test("SessionManager indexes only Matrix-written provider runtime semantic events", () => {
  const { manager } = createManagedSessionManager();
  const session = {
    agentId: "routec-runtime-index-agent",
    provider: "claude",
    _activeOutboxMessageId: "routec-runtime-index-message",
    _activeOutboxProgressSeen: false,
    _outbox: [
      {
        id: "routec-runtime-index-message",
        state: "running",
        providerRuntimeEventIndex: 0,
        routeCMatrixDelivery: {
          host_session_id: "routec-runtime-index-session",
          matrix_room_id: "!routec-runtime-index:oysterun.local",
          source_user_event_id: "$routec-runtime-index-source",
          provider_id: "claude",
          provider_turn_id: "routec-runtime-index-turn",
          provider_turn_id_kind: "provider_reported_turn_id",
          semantic_type: "message.assistant",
        },
      },
    ],
  };
  const activeMessage = session._outbox[0];

  const deltaEvent = {
    type: "message.assistant",
    provider: "claude",
    text: "delta does not commit",
    delta: true,
  };
  manager.noteOutboxProgress(session, deltaEvent);
  assert(
    activeMessage.providerRuntimeEventIndex === 0,
    "delta events must not consume provider_runtime_event_index"
  );

  const firstAssistant = {
    type: "message.assistant",
    provider: "claude",
    text: "first committed assistant",
  };
  manager.noteOutboxProgress(session, firstAssistant);
  assert(
    firstAssistant.routec_matrix_delivery.provider_runtime_event_index === 1,
    "first Matrix-written provider semantic event should get index 1"
  );

  const controlEvent = {
    type: "control.request",
    provider: "claude",
    control_kind: "permissions",
    body: "control event is not provider transcript identity",
  };
  manager.noteOutboxProgress(session, controlEvent);
  assert(
    activeMessage.providerRuntimeEventIndex === 1 &&
      controlEvent.routec_matrix_delivery.provider_runtime_event_index === null,
    "control events must not consume provider_runtime_event_index"
  );

  const toolCall = {
    type: "tool.call",
    provider: "claude",
    name: "exec_command",
    call_id: "routec-runtime-index-tool",
    input: { command: "pwd" },
  };
  manager.noteOutboxProgress(session, toolCall);
  assert(
    toolCall.routec_matrix_delivery.provider_runtime_event_index === 2,
    "tool.call should get the next provider_runtime_event_index"
  );
  assert(
    toolCall.routec_matrix_delivery.semantic_type === "tool.call",
    "tool.call delivery metadata must carry the provider runtime semantic type so P82 spillover counts the event"
  );

  const thinking = {
    type: "message.thinking",
    provider: "claude",
    text: "thinking row",
  };
  manager.noteOutboxProgress(session, thinking);
  assert(
    thinking.routec_matrix_delivery.provider_runtime_event_index === 3,
    "thinking semantic row should get the next provider_runtime_event_index"
  );
  assert(
    thinking.routec_matrix_delivery.semantic_type === "thinking.reasoning",
    "thinking delivery metadata must carry the provider runtime semantic type"
  );
});

await testAsync(
  "Route C Matrix Claude delivery triggers provider metadata persistence before stop",
  async () => {
    class FakeSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class FakeRouteCAdapter {
      constructor(providerId, providerResumeId) {
        this.providerId = providerId;
        this.providerResumeId = providerResumeId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new FakeSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session, payload) {
        this.sentMessages.push({ sessionId: session.id, payload });
        // A real provider reports turn events after the send returns.
        setImmediate(() => {
        session.emit("event", {
          type: "session.ready",
          provider: this.providerId,
          session_id: session.id,
          provider_resume_id: this.providerResumeId,
          model: "claude-sonnet-4-20250514",
          permissionMode: "plan",
          cwd: session.cwd,
          toolsCount: 0,
        });
        session.emit("event", {
          type: "turn.completed",
          provider: this.providerId,
          status: "completed",
          turns: null,
          duration_ms: null,
          usage: null,
          result: null,
        });
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const providerResumeId = "claude-routec-runtime-native-resume-1";
    const fakeClaudeAdapter = new FakeRouteCAdapter("claude", providerResumeId);
    const fakeCodexAdapter = new FakeRouteCAdapter(
      "codex",
      "codex-routec-thread-1"
    );
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: fakeClaudeAdapter,
      codexAdapter: fakeCodexAdapter,
    });
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-routec-claude-metadata-")
    );
    const hostSessionId = "routec-claude-provider-metadata-session";

    manager.start({
      agentId: "routec-claude-metadata-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@routec-claude-metadata:oysterun.local",
      matrixRoomId: "!routec-claude-metadata:oysterun.local",
      txnId: "routec-claude-metadata-txn",
      serverEventId: "$routec-claude-metadata-event",
      text: "route c user message reaches claude provider",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@routec-claude-metadata:oysterun.local",
      matrixRoomId: "!routec-claude-metadata:oysterun.local",
      serverEventId: "$routec-claude-metadata-event",
      txnId: "routec-claude-metadata-txn",
      text: "route c user message reaches claude provider",
      nickname: "Host Owner",
    });
    await new Promise((resolveTick) => setImmediate(resolveTick));

    assert(
      delivery.delivered === true,
      `expected Claude Route C delivery, got ${JSON.stringify(delivery)}`
    );
    assert(
      delivery.status === "real_claude_provider_delivery_queued",
      `unexpected status: ${delivery.status}`
    );
    assert(
      fakeClaudeAdapter.sentMessages.length === 1,
      "expected one Claude provider send"
    );
    assert(
      fakeClaudeAdapter.sentMessages[0].payload.rawText ===
        "route c user message reaches claude provider",
      "expected Route C text to reach provider adapter"
    );

    const historyAfterDelivery = sessionHistoryManager
      .getSessionHistory()
      .find((entry) => entry.session_id === hostSessionId);
    assert(
      historyAfterDelivery?.provider_resume_id === providerResumeId,
      "history should persist provider resume id from Claude runtime init after Route C delivery"
    );
    assert(
      providerResumeId !== hostSessionId,
      "test must not synthesize provider resume id from Host session id"
    );

    const liveSession = manager.sessions.get(hostSessionId);
    if (liveSession?._claimedProviderTurnNoOutputMessageId) {
      manager.clearClaimedProviderTurnNoOutputTimer(
        liveSession,
        liveSession._claimedProviderTurnNoOutputMessageId,
        { resetState: false }
      );
    }

    await manager.stopSession(hostSessionId);
    const historyAfterStop = sessionHistoryManager
      .getSessionHistory()
      .find((entry) => entry.session_id === hostSessionId);
    assert(
      historyAfterStop?.provider_resume_id === providerResumeId,
      "history should retain provider resume id after Stop/exit"
    );

    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C turn emits fail-visible diagnostic when provider produces no events",
  async () => {
    class SilentSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class SilentRouteCAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new SilentSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session, payload) {
        this.sentMessages.push({ sessionId: session.id, payload });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const claudeAdapter = new SilentRouteCAdapter("claude");
    const codexAdapter = new SilentRouteCAdapter("codex");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claudeAdapter,
      codexAdapter,
      claudeClaimedTurnNoOutputTimeoutMs: 5,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-no-output-")
    );
    const hostSessionId = "p115-claude-no-output-session";
    const matrixRoomId = "!p115-claude-no-output:oysterun.local";
    const serverEventId = "$p115-claude-no-output-event";

    manager.start({
      agentId: "p115-claude-no-output-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-no-output:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-no-output-txn",
      serverEventId,
      text: "P115 Claude no-output diagnostic",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-no-output:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-no-output-txn",
      text: "P115 Claude no-output diagnostic",
      nickname: "Host Owner",
    });
    assert(delivery.delivered === true, "expected Claude delivery to enqueue");
    assert(
      delivery.provider_delivery_claimed === true,
      "expected Host to claim Claude provider delivery"
    );
    assert(
      claudeAdapter.sentMessages.length === 1,
      "expected prompt to reach provider adapter once"
    );

    const failedMessage = await waitForCondition(
      "P115 Claude no-output diagnostic",
      () => {
        return manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed");
      }
    );
    assert(
      failedMessage.ambiguity_reason === "claude_claimed_provider_turn_no_output",
      `expected no-output ambiguity reason, got ${failedMessage.ambiguity_reason}`
    );
    assert(
      failedMessage.delivery_state === "failed",
      `expected failed delivery state, got ${failedMessage.delivery_state}`
    );
    assert(
      failedMessage.routec_matrix_delivery?.provider_delivery_state ===
        "claude_claimed_provider_turn_no_output",
      "expected Route C delivery to record no-output failure state"
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code === "claude_claimed_provider_turn_no_output"
    );
    assert(runtimeError, "expected fail-visible Claude no-output runtime.error");
    assert(
      runtimeError.context?.phase === "claimed_provider_turn_timeout",
      `expected timeout phase, got ${JSON.stringify(runtimeError.context)}`
    );
    const summary = manager.getDeliverySummary(hostSessionId);
    assert(
      summary.active_message_id === null,
      "failed no-output turn must release the active outbox message"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C normal no-output turn self-enforces without read-path polling",
  async () => {
    class BrowserSilentSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class BrowserSilentAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new BrowserSilentSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session, payload) {
        this.sentMessages.push({ sessionId: session.id, payload });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const claudeAdapter = new BrowserSilentAdapter("claude");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claudeAdapter,
      codexAdapter: new BrowserSilentAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-browser-normal-no-output-")
    );
    const hostSessionId = "p115-claude-browser-normal-no-output-session";
    const matrixRoomId = "!p115-claude-browser-normal-no-output:oysterun.local";
    const serverEventId = "$p115-claude-browser-normal-no-output-event";

    manager.start({
      agentId: "p115-claude-browser-normal-no-output-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-browser-normal-no-output:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-browser-normal-no-output-txn",
      serverEventId,
      text: "P115 Claude browser normal no-output diagnostic",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-browser-normal-no-output:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-browser-normal-no-output-txn",
      text: "P115 Claude browser normal no-output diagnostic",
      nickname: "Host Owner",
    });
    assert(delivery.delivered === true, "expected Claude delivery to enqueue");
    assert(
      delivery.provider_delivery_claimed === true,
      "expected Host to claim Claude provider delivery"
    );
    assert(
      claudeAdapter.sentMessages.length === 1,
      "expected browser-like prompt to reach provider adapter once"
    );

    const session = manager.sessions.get(hostSessionId);
    assert(session, "expected live session for browser-like no-output regression");
    const claimedMessage = manager.getOutboxMessage(session, delivery.message_id);
    assert(claimedMessage, "expected claimed outbox message");
    assert(
      claimedMessage.routeCMatrixDelivery?.provider_delivery_claimed === true,
      "expected claimed Claude Route C provider delivery"
    );
    manager.clearClaimedProviderTurnNoOutputTimer(session, claimedMessage.id, {
      resetState: false,
    });
    session._activeOutboxMessageId = null;
    session._activeOutboxProgressSeen = false;
    session._activeOutboxProviderVisibleEventSeen = false;
    session._activeOutboxToolProgressSeen = false;
    claimedMessage.claimedClaudeNoOutputDeadlineAt = null;

    const runtimeError = await waitForCondition(
      "P115 Claude browser normal no-output self-enforced diagnostic",
      () =>
        runtimeEvents.find(
          (event) =>
            event.type === "runtime.error" &&
            event.error?.code === "claude_claimed_provider_turn_no_output"
        ),
      500
    );
    assert(
      runtimeError.context?.phase === "claimed_provider_turn_timeout",
      `expected timeout phase, got ${JSON.stringify(runtimeError.context)}`
    );

    const failedMessage = manager
      .getOutboxSnapshot(hostSessionId)
      .find((message) => message.state === "failed");
    assert(failedMessage, "expected browser-like no-output turn to fail visibly");
    assert(
      failedMessage.ambiguity_reason === "claude_claimed_provider_turn_no_output",
      `expected no-output ambiguity reason, got ${failedMessage.ambiguity_reason}`
    );
    assert(
      failedMessage.routec_matrix_delivery?.provider_delivery_state ===
        "claude_claimed_provider_turn_no_output",
      "expected Route C delivery to record browser-like no-output failure state"
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((message) => message.state === "completed"),
      "browser-like normal no-output turn must not settle as ordinary completed"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C agent_turn_starting remains fail-visible when watchdog handle is lost",
  async () => {
    class AgentTurnStartingSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class AgentTurnStartingAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new AgentTurnStartingSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session, payload) {
        this.sentMessages.push({ sessionId: session.id, payload });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const claudeAdapter = new AgentTurnStartingAdapter("claude");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claudeAdapter,
      codexAdapter: new AgentTurnStartingAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-agent-turn-starting-")
    );
    const hostSessionId = "p115-claude-agent-turn-starting-session";
    const matrixRoomId = "!p115-claude-agent-turn-starting:oysterun.local";
    const serverEventId = "$p115-claude-agent-turn-starting-event";

    manager.start({
      agentId: "p115-claude-agent-turn-starting-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-agent-turn-starting:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-agent-turn-starting-txn",
      serverEventId,
      text: "P115 Claude agent turn starting diagnostic",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-agent-turn-starting:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-agent-turn-starting-txn",
      text: "P115 Claude agent turn starting diagnostic",
      nickname: "Host Owner",
    });
    assert(delivery.delivered === true, "expected Claude delivery to enqueue");
    assert(
      delivery.provider_delivery_claimed === true,
      "expected Host to claim Claude provider delivery"
    );
    await new Promise((resolveTick) => setImmediate(resolveTick));
    const host2Proof = getRouteCHost2IntakeProof({
      hostSessionId,
      matrixRoomId,
      serverEventId,
    });
    // P238: the intake stays queued and cancelable until an actual turn.started receipt.
    assert(
      host2Proof?.host2_intake_state === "host2_queued" &&
        host2Proof?.agent_turn_starting_at,
      `expected claimed queued intake proof, got ${JSON.stringify(host2Proof)}`
    );

    const session = manager.sessions.get(hostSessionId);
    assert(session, "expected live session for agent_turn_starting regression");
    const claimedMessage = manager.getOutboxMessage(session, delivery.message_id);
    assert(claimedMessage, "expected claimed outbox message");
    assert(
      claimedMessage.claimedClaudeNoOutputDeadlineAt,
      "expected claimed-Claude no-output deadline to be tracked on the message"
    );
    if (session._claimedProviderTurnNoOutputTimer) {
      clearTimeout(session._claimedProviderTurnNoOutputTimer);
      session._claimedProviderTurnNoOutputTimer = null;
    }
    assert(
      session._claimedProviderTurnNoOutputMessageId === claimedMessage.id,
      "simulated lost timer must retain the claimed message id"
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    const failedMessage = manager
      .getOutboxSnapshot(hostSessionId)
      .find((message) => message.state === "failed");
    assert(failedMessage, "expected read-path enforcement to fail visibly");
    assert(
      failedMessage.ambiguity_reason === "claude_claimed_provider_turn_no_output",
      `expected agent_turn_starting no-output reason, got ${failedMessage.ambiguity_reason}`
    );
    assert(
      failedMessage.routec_matrix_delivery?.provider_delivery_state ===
        "claude_claimed_provider_turn_no_output",
      "expected Route C delivery failure state after read-path enforcement"
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code === "claude_claimed_provider_turn_no_output"
    );
    assert(
      runtimeError,
      "expected fail-visible runtime.error when agent_turn_starting stays silent"
    );
    assert(
      runtimeError.context?.phase === "claimed_provider_turn_timeout",
      `expected timeout phase, got ${JSON.stringify(runtimeError.context)}`
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C no-event provider exit fails visibly",
  async () => {
    class NoEventExitSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class NoEventExitAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new NoEventExitSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session, payload) {
        this.sentMessages.push({ sessionId: session.id, payload });
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const claudeAdapter = new NoEventExitAdapter("claude");
    const codexAdapter = new NoEventExitAdapter("codex");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claudeAdapter,
      codexAdapter,
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-no-event-exit-")
    );
    const hostSessionId = "p115-claude-no-event-exit-session";
    const matrixRoomId = "!p115-claude-no-event-exit:oysterun.local";
    const serverEventId = "$p115-claude-no-event-exit-event";

    manager.start({
      agentId: "p115-claude-no-event-exit-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-no-event-exit:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-no-event-exit-txn",
      serverEventId,
      text: "P115 Claude no-event exit diagnostic",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-no-event-exit:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-no-event-exit-txn",
      text: "P115 Claude no-event exit diagnostic",
      nickname: "Host Owner",
    });
    assert(delivery.delivered === true, "expected Claude delivery to enqueue");
    assert(
      delivery.provider_delivery_claimed === true,
      "expected Host to claim Claude provider delivery"
    );
    assert(
      claudeAdapter.sentMessages.length === 1,
      "expected prompt to reach provider adapter once"
    );

    const runtimeError = await waitForCondition(
      "P115 Claude no-event exit diagnostic",
      () =>
        runtimeEvents.find(
          (event) =>
            event.type === "runtime.error" &&
            event.error?.code === "claude_claimed_provider_turn_no_output"
        )
    );
    assert(
      runtimeError.context?.phase === "provider_exit",
      `expected provider_exit phase, got ${JSON.stringify(runtimeError.context)}`
    );
    const failedMessage = runtimeEvents.find(
      (event) =>
        event.type === "outbox.message" &&
        event.state === "failed" &&
        event.ambiguity_reason === "claude_claimed_provider_turn_no_output"
    );
    assert(failedMessage, "expected no-event provider exit to fail visibly");
    assert(
      failedMessage.ambiguity_reason === "claude_claimed_provider_turn_no_output",
      `expected no-output ambiguity reason, got ${failedMessage.ambiguity_reason}`
    );
    assert(
      failedMessage.routec_matrix_delivery?.provider_delivery_state ===
        "claude_claimed_provider_turn_no_output",
      "expected Route C delivery to record no-output failure state"
    );
    assert(
      !runtimeEvents.some(
        (event) => event.type === "outbox.message" && event.state === "ambiguous"
      ),
      "no-event provider exit must not clear claimed Claude delivery into ambiguous silence"
    );

    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C completed turn without visible output fails visibly",
  async () => {
    class EmptyCompletionSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class EmptyCompletionAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new EmptyCompletionSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "session.ready",
          provider: this.providerId,
          session_id: session.id,
          provider_resume_id: "p115-empty-completion-provider-resume",
          model: "claude-sonnet-4-20250514",
          permissionMode: "plan",
          cwd: session.cwd,
          toolsCount: 0,
        });
        session.emit("event", {
          type: "turn.completed",
          provider: this.providerId,
          status: "completed",
          stop_reason: "end_turn",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new EmptyCompletionAdapter("claude"),
      codexAdapter: new EmptyCompletionAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-empty-completion-")
    );
    const hostSessionId = "p115-claude-empty-completion-session";
    const matrixRoomId = "!p115-claude-empty-completion:oysterun.local";
    const serverEventId = "$p115-claude-empty-completion-event";

    manager.start({
      agentId: "p115-claude-empty-completion-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-empty-completion:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-empty-completion-txn",
      serverEventId,
      text: "P115 Claude empty completion diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-empty-completion:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-empty-completion-txn",
      text: "P115 Claude empty completion diagnostic",
      nickname: "Host Owner",
    });

    const failedMessage = await waitForCondition(
      "P115 Claude empty completion diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_completed_no_output",
      `expected completed-no-output reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code === "claude_claimed_provider_turn_completed_no_output"
    );
    assert(runtimeError, "expected completed-no-output runtime.error");
    const completed = runtimeEvents.find(
      (event) => event.type === "turn.completed"
    );
    assert(
      completed?.status === "failed" &&
        completed.error?.code ===
          "claude_claimed_provider_turn_completed_no_output",
      `expected emitted turn.completed to be failed, got ${JSON.stringify(
        completed
      )}`
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C tool-only idle turn fails visibly",
  async () => {
    class ToolOnlyIdleSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class ToolOnlyIdleAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new ToolOnlyIdleSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "tool.call",
          provider: this.providerId,
          call_id: "p115-tool-only-idle-call",
          name: "read_file",
          input: { path: "README.txt" },
        });
        session.emit("event", {
          type: "tool.result",
          provider: this.providerId,
          call_id: "p115-tool-only-idle-call",
          output: "P115 tool-only idle result",
          status: "completed",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new ToolOnlyIdleAdapter("claude"),
      codexAdapter: new ToolOnlyIdleAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-tool-only-idle-")
    );
    const hostSessionId = "p115-claude-tool-only-idle-session";
    const matrixRoomId = "!p115-claude-tool-only-idle:oysterun.local";
    const serverEventId = "$p115-claude-tool-only-idle-event";

    manager.start({
      agentId: "p115-claude-tool-only-idle-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-tool-only-idle:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-tool-only-idle-txn",
      serverEventId,
      text: "P115 Claude tool-only idle diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-tool-only-idle:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-tool-only-idle-txn",
      text: "P115 Claude tool-only idle diagnostic",
      nickname: "Host Owner",
    });

    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "tool.result" &&
          event.output === "P115 tool-only idle result"
      ),
      "expected tool-only result to remain visible"
    );

    const failedMessage = await waitForCondition(
      "P115 Claude tool-only idle diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected tool-only no-assistant reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion"
    );
    assert(runtimeError, "expected tool-only no-assistant runtime.error");
    assert(
      runtimeError.context?.phase === "claimed_provider_turn_timeout",
      `expected timeout phase, got ${JSON.stringify(runtimeError.context)}`
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C tool-only completed turn fails visibly",
  async () => {
    class ToolOnlyCompletedSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class ToolOnlyCompletedAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new ToolOnlyCompletedSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "tool.call",
          provider: this.providerId,
          call_id: "p115-tool-only-completed-call",
          name: "read_file",
          input: { path: "README.txt" },
        });
        session.emit("event", {
          type: "tool.result",
          provider: this.providerId,
          call_id: "p115-tool-only-completed-call",
          output: "P115 tool-only completed result",
          status: "completed",
        });
        session.emit("event", {
          type: "turn.completed",
          provider: this.providerId,
          status: "completed",
          stop_reason: "end_turn",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new ToolOnlyCompletedAdapter("claude"),
      codexAdapter: new ToolOnlyCompletedAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-tool-only-completed-")
    );
    const hostSessionId = "p115-claude-tool-only-completed-session";
    const matrixRoomId = "!p115-claude-tool-only-completed:oysterun.local";
    const serverEventId = "$p115-claude-tool-only-completed-event";

    manager.start({
      agentId: "p115-claude-tool-only-completed-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-tool-only-completed:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-tool-only-completed-txn",
      serverEventId,
      text: "P115 Claude tool-only completed diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-tool-only-completed:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-tool-only-completed-txn",
      text: "P115 Claude tool-only completed diagnostic",
      nickname: "Host Owner",
    });

    const failedMessage = await waitForCondition(
      "P115 Claude tool-only completed diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected tool-only completed reason, got ${failedMessage.ambiguity_reason}`
    );
    const completed = runtimeEvents.find(
      (event) => event.type === "turn.completed"
    );
    assert(
      completed?.status === "failed" &&
        completed.error?.code ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected tool-only turn.completed to fail, got ${JSON.stringify(
        completed
      )}`
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C tool call/result completed after active pointer loss fails visibly",
  async () => {
    class ToolCallResultCompletionSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class ToolCallResultCompletionAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new ToolCallResultCompletionSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "tool.call",
          provider: this.providerId,
          call_id: "p115-tool-call-result-completed-call",
          name: "read_file",
          input: { path: "README.txt" },
        });
        session.emit("event", {
          type: "tool.result",
          provider: this.providerId,
          call_id: "p115-tool-call-result-completed-call",
          output: "P115 route 1663ba Claude workspace safe tool marker.",
          status: "completed",
        });
        session._activeOutboxMessageId = null;
        session._activeOutboxProgressSeen = false;
        session._activeOutboxToolProgressSeen = false;
        session.emit("event", {
          type: "turn.completed",
          provider: this.providerId,
          status: "completed",
          stop_reason: "end_turn",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new ToolCallResultCompletionAdapter("claude"),
      codexAdapter: new ToolCallResultCompletionAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-tool-call-result-complete-")
    );
    const hostSessionId = "p115-claude-tool-call-result-complete-session";
    const matrixRoomId = "!p115-claude-tool-call-result-complete:oysterun.local";
    const serverEventId = "$p115-claude-tool-call-result-complete-event";

    manager.start({
      agentId: "p115-claude-tool-call-result-complete-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-tool-call-result-complete:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-tool-call-result-complete-txn",
      serverEventId,
      text: "P115 Claude tool call result completed diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-tool-call-result-complete:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-tool-call-result-complete-txn",
      text: "P115 Claude tool call result completed diagnostic",
      nickname: "Host Owner",
    });

    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "tool.call" &&
          event.call_id === "p115-tool-call-result-completed-call"
      ),
      "expected real bridged tool.call progress to remain visible"
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "tool.result" &&
          event.output === "P115 route 1663ba Claude workspace safe tool marker."
      ),
      "expected real bridged tool.result progress to remain visible"
    );

    const failedMessage = await waitForCondition(
      "P115 Claude tool call/result completed diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected tool call/result completed reason, got ${failedMessage.ambiguity_reason}`
    );
    const completed = runtimeEvents.find(
      (event) => event.type === "turn.completed"
    );
    assert(
      completed?.status === "failed" &&
        completed.error?.code ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected recovered turn.completed to fail visibly, got ${JSON.stringify(
        completed
      )}`
    );
    assert(
      completed.routec_matrix_delivery?.provider_delivery_failure_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      "failed completion must carry Route C delivery failure metadata before semantic persistence"
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((message) => message.state === "completed"),
      "tool call/result completion must not settle as completed after active pointer loss"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C bridged tool result followed by raw exit fails visibly",
  async () => {
    class BridgedToolResultExitSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class BridgedToolResultExitAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new BridgedToolResultExitSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "routec.semantic.event",
          provider: this.providerId,
          semantic_type: "tool.result",
          category: "tool.result",
          semantic_id: "p115-real-bridged-tool-result-before-raw-exit",
          payload: {
            tool_name: "read_file",
            content: "P115 route 1663ao Claude workspace safe tool marker.",
            error: false,
          },
          text: "P115 route 1663ao Claude workspace safe tool marker.",
        });
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new BridgedToolResultExitAdapter("claude"),
      codexAdapter: new BridgedToolResultExitAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-bridged-tool-result-exit-")
    );
    const hostSessionId = "p115-claude-bridged-tool-result-exit-session";
    const matrixRoomId = "!p115-claude-bridged-tool-result-exit:oysterun.local";
    const serverEventId = "$p115-claude-bridged-tool-result-exit-event";

    manager.start({
      agentId: "p115-claude-bridged-tool-result-exit-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-bridged-tool-result-exit:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-bridged-tool-result-exit-txn",
      serverEventId,
      text: "P115 Claude bridged tool result exit diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-bridged-tool-result-exit:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-bridged-tool-result-exit-txn",
      text: "P115 Claude bridged tool result exit diagnostic",
      nickname: "Host Owner",
    });

    assert(
      runtimeEvents.some(
        (event) =>
          event.semantic_type === "tool.result" &&
          event.text === "P115 route 1663ao Claude workspace safe tool marker."
      ),
      "expected real bridged tool.result progress to remain visible before raw exit"
    );

    const runtimeError = await waitForCondition(
      "P115 Claude bridged tool result raw exit diagnostic",
      () =>
        runtimeEvents.find(
          (event) =>
            event.type === "runtime.error" &&
            event.error?.code ===
              "claude_claimed_provider_turn_tool_result_no_assistant_completion"
        )
    );
    assert(
      runtimeError.context?.phase === "provider_exit",
      `expected provider_exit phase, got ${JSON.stringify(runtimeError.context)}`
    );
    const failedOutbox = runtimeEvents.find(
      (event) =>
        event.type === "outbox.message" &&
        event.state === "failed" &&
        event.ambiguity_reason ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion"
    );
    assert(failedOutbox, "expected raw-exit tool-only turn to fail visibly");
    assert(
      !runtimeEvents.some(
        (event) => event.type === "outbox.message" && event.state === "ambiguous"
      ),
      "raw exit after bridged tool progress must not clear into ambiguous silence"
    );

    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C semantic tool result with provider-visible event type idles to diagnostic",
  async () => {
    class ProviderVisibleToolResultSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class ProviderVisibleToolResultAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new ProviderVisibleToolResultSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "control.outcome",
          provider: this.providerId,
          semantic_type: "tool.result",
          category: "tool.result",
          semantic_id: "p115-real-bridged-tool-result-provider-visible",
          payload: {
            tool_name: "read_file",
            content: "P115 route 1663aa claude workspace",
            error: false,
          },
          text: "P115 route 1663aa claude workspace",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new ProviderVisibleToolResultAdapter("claude"),
      codexAdapter: new ProviderVisibleToolResultAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-provider-visible-tool-result-")
    );
    const hostSessionId = "p115-claude-provider-visible-tool-result-session";
    const matrixRoomId =
      "!p115-claude-provider-visible-tool-result:oysterun.local";
    const serverEventId = "$p115-claude-provider-visible-tool-result-event";

    manager.start({
      agentId: "p115-claude-provider-visible-tool-result-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-provider-visible-tool-result:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-provider-visible-tool-result-txn",
      serverEventId,
      text: "P115 Claude provider-visible tool result diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-provider-visible-tool-result:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-provider-visible-tool-result-txn",
      text: "P115 Claude provider-visible tool result diagnostic",
      nickname: "Host Owner",
    });

    assert(
      runtimeEvents.some(
        (event) =>
          event.semantic_type === "tool.result" &&
          event.text === "P115 route 1663aa claude workspace"
      ),
      "expected semantic tool.result progress to remain visible"
    );

    const failedMessage = await waitForCondition(
      "P115 Claude provider-visible tool result diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected provider-visible tool result reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion"
    );
    assert(runtimeError, "expected provider-visible tool result diagnostic");
    assert(
      runtimeError.context?.phase === "claimed_provider_turn_timeout",
      `expected timeout diagnostic phase, got ${JSON.stringify(
        runtimeError.context
      )}`
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((message) => message.state === "completed"),
      "semantic tool.result must not settle as completed before final output"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C safe tool result followed by stderr idles to diagnostic",
  async () => {
    class SafeToolResultStderrSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class SafeToolResultStderrAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new SafeToolResultStderrSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "tool.call",
          provider: this.providerId,
          call_id: "p115-safe-tool-stderr-call",
          name: "read_file",
          input: { path: "README.md" },
        });
        session.emit("event", {
          type: "tool.result",
          provider: this.providerId,
          call_id: "p115-safe-tool-stderr-call",
          output: "P115 route 1663bg Claude workspace safe tool marker.",
          status: "completed",
        });
        session.emit("event", {
          type: "stderr",
          provider: this.providerId,
          text: "non-final provider stderr after safe tool result",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new SafeToolResultStderrAdapter("claude"),
      codexAdapter: new SafeToolResultStderrAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-safe-tool-stderr-")
    );
    const hostSessionId = "p115-claude-safe-tool-stderr-session";
    const matrixRoomId = "!p115-claude-safe-tool-stderr:oysterun.local";
    const serverEventId = "$p115-claude-safe-tool-stderr-event";

    manager.start({
      agentId: "p115-claude-safe-tool-stderr-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-safe-tool-stderr:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-safe-tool-stderr-txn",
      serverEventId,
      text: "P115 Claude safe tool stderr diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-safe-tool-stderr:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-safe-tool-stderr-txn",
      text: "P115 Claude safe tool stderr diagnostic",
      nickname: "Host Owner",
    });

    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "tool.result" &&
          event.output ===
            "P115 route 1663bg Claude workspace safe tool marker."
      ),
      "expected safe tool.result progress to remain visible"
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "stderr" &&
          event.text === "non-final provider stderr after safe tool result"
      ),
      "expected stderr progress to remain visible"
    );

    const failedMessage = await waitForCondition(
      "P115 Claude safe tool stderr diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected safe tool stderr reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion"
    );
    assert(runtimeError, "expected safe tool stderr diagnostic");
    assert(
      runtimeError.context?.phase === "claimed_provider_turn_timeout",
      `expected timeout diagnostic phase, got ${JSON.stringify(
        runtimeError.context
      )}`
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((message) => message.state === "completed"),
      "safe tool result plus stderr must not settle as completed before final output"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude correlated Route C tool result after transient watchdog loss still idles to diagnostic",
  async () => {
    class CorrelatedToolResultSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class CorrelatedToolResultAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new CorrelatedToolResultSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        const claimedMessage = (session._outbox || []).find(
          (message) =>
            message.routeCMatrixDelivery?.source_user_event_id === serverEventId
        );
        const delivery = claimedMessage?.routeCMatrixDelivery || {};
        if (session._claimedProviderTurnNoOutputTimer) {
          clearTimeout(session._claimedProviderTurnNoOutputTimer);
        }
        session._claimedProviderTurnNoOutputTimer = null;
        session._claimedProviderTurnNoOutputMessageId = null;
        session._claimedProviderTurnNoOutputToolProgressSeen = false;
        session._claimedProviderTurnNoOutputFinalEventSeen = false;
        session._activeOutboxMessageId = null;
        session._activeOutboxProgressSeen = false;
        session._activeOutboxToolProgressSeen = false;
        session.emit("event", {
          type: "routec.semantic.event",
          provider: this.providerId,
          semantic_type: "tool.result",
          category: "tool.result",
          semantic_id: "p115-correlated-bridged-tool-result-after-watchdog-loss",
          payload: {
            tool_name: "read_file",
            content: "P115 route 1663aw claude workspace",
            error: false,
          },
          text: "P115 route 1663aw claude workspace",
          routec_matrix_delivery: {
            ...delivery,
            outbox_message_id: claimedMessage?.id || null,
            provider_id: "claude",
            source_user_event_id: serverEventId,
            provider_delivery_claim_id:
              delivery.provider_delivery_claim_id || claimedMessage?.id || null,
            semantic_type: "tool.result",
          },
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new CorrelatedToolResultAdapter("claude"),
      codexAdapter: new CorrelatedToolResultAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-correlated-tool-result-")
    );
    const hostSessionId = "p115-claude-correlated-tool-result-session";
    const matrixRoomId = "!p115-claude-correlated-tool-result:oysterun.local";
    const serverEventId = "$p115-claude-correlated-tool-result-event";

    manager.start({
      agentId: "p115-claude-correlated-tool-result-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-correlated-tool-result:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-correlated-tool-result-txn",
      serverEventId,
      text: "P115 Claude correlated tool result diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-correlated-tool-result:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-correlated-tool-result-txn",
      text: "P115 Claude correlated tool result diagnostic",
      nickname: "Host Owner",
    });

    assert(
      runtimeEvents.some(
        (event) =>
          event.semantic_type === "tool.result" &&
          event.text === "P115 route 1663aw claude workspace"
      ),
      "expected correlated semantic tool.result progress to remain visible"
    );

    const failedMessage = await waitForCondition(
      "P115 Claude correlated tool result diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected correlated tool result reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion"
    );
    assert(runtimeError, "expected correlated tool result diagnostic");
    assert(
      runtimeError.context?.phase === "claimed_provider_turn_timeout",
      `expected timeout diagnostic phase, got ${JSON.stringify(
        runtimeError.context
      )}`
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((message) => message.state === "completed"),
      "correlated tool result must not settle as completed before final output"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C transient control before bridged tool result still idles to diagnostic",
  async () => {
    class ControlThenToolResultSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class ControlThenToolResultAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new ControlThenToolResultSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "control.request",
          provider: this.providerId,
          request_id: "p115-transient-control-before-tool-result",
          subtype: "permissions",
          semantic_type: "control.request",
          control_kind: "permissions",
          control_family: "provider_request",
          control_origin: "provider",
          text: "Transient provider control before tool result.",
        });
        session.emit("event", {
          type: "routec.semantic.event",
          provider: this.providerId,
          semantic_type: "tool.result",
          category: "tool.result",
          semantic_id: "p115-real-bridged-tool-result-after-transient-control",
          payload: {
            tool_name: "read_file",
            content: "P115 route 1663ag claude workspace",
            error: false,
          },
          text: "P115 route 1663ag claude workspace",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new ControlThenToolResultAdapter("claude"),
      codexAdapter: new ControlThenToolResultAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-control-then-tool-result-")
    );
    const hostSessionId = "p115-claude-control-then-tool-result-session";
    const matrixRoomId =
      "!p115-claude-control-then-tool-result:oysterun.local";
    const serverEventId = "$p115-claude-control-then-tool-result-event";

    manager.start({
      agentId: "p115-claude-control-then-tool-result-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-control-then-tool-result:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-control-then-tool-result-txn",
      serverEventId,
      text: "P115 Claude control then tool result diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-control-then-tool-result:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-control-then-tool-result-txn",
      text: "P115 Claude control then tool result diagnostic",
      nickname: "Host Owner",
    });

    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "control.request" &&
          event.request_id === "p115-transient-control-before-tool-result"
      ),
      "expected transient control request to be visible before tool result"
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.semantic_type === "tool.result" &&
          event.text === "P115 route 1663ag claude workspace"
      ),
      "expected bridged tool.result after transient control to remain visible"
    );

    const failedMessage = await waitForCondition(
      "P115 Claude control then tool result diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected control-then-tool diagnostic reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion"
    );
    assert(runtimeError, "expected control-then-tool fail-visible diagnostic");
    assert(
      runtimeError.context?.phase === "claimed_provider_turn_timeout",
      `expected timeout phase, got ${JSON.stringify(runtimeError.context)}`
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((message) => message.state === "completed"),
      "control before tool progress must not let claimed Claude settle as completed"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C transient control before bridged tool result cannot complete silently",
  async () => {
    class ControlToolCompleteSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class ControlToolCompleteAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new ControlToolCompleteSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "control.request",
          provider: this.providerId,
          request_id: "p115-transient-control-before-tool-complete",
          subtype: "permissions",
          semantic_type: "control.request",
          control_kind: "permissions",
          control_family: "provider_request",
          control_origin: "provider",
          text: "Transient provider control before completed tool result.",
        });
        session.emit("event", {
          type: "routec.semantic.event",
          provider: this.providerId,
          semantic_type: "tool.result",
          category: "tool.result",
          semantic_id: "p115-real-bridged-tool-result-after-control-complete",
          payload: {
            tool_name: "read_file",
            content: "P115 route 1663ak claude workspace",
            error: false,
          },
          text: "P115 route 1663ak claude workspace",
        });
        session.emit("event", {
          type: "turn.completed",
          provider: this.providerId,
          status: "completed",
          stop_reason: "end_turn",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new ControlToolCompleteAdapter("claude"),
      codexAdapter: new ControlToolCompleteAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-control-tool-complete-")
    );
    const hostSessionId = "p115-claude-control-tool-complete-session";
    const matrixRoomId = "!p115-claude-control-tool-complete:oysterun.local";
    const serverEventId = "$p115-claude-control-tool-complete-event";

    manager.start({
      agentId: "p115-claude-control-tool-complete-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-control-tool-complete:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-control-tool-complete-txn",
      serverEventId,
      text: "P115 Claude control then tool complete diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-control-tool-complete:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-control-tool-complete-txn",
      text: "P115 Claude control then tool complete diagnostic",
      nickname: "Host Owner",
    });

    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "control.request" &&
          event.request_id === "p115-transient-control-before-tool-complete"
      ),
      "expected transient control request to be visible before completed tool result"
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.semantic_type === "tool.result" &&
          event.text === "P115 route 1663ak claude workspace"
      ),
      "expected bridged tool.result before completed lifecycle"
    );

    const failedMessage = await waitForCondition(
      "P115 Claude control then tool complete diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected control-tool-complete diagnostic reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion"
    );
    assert(runtimeError, "expected control-tool-complete fail-visible diagnostic");
    assert(
      runtimeError.context?.phase === "turn.completed",
      `expected completed lifecycle diagnostic phase, got ${JSON.stringify(
        runtimeError.context
      )}`
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((message) => message.state === "completed"),
      "control before tool progress must not let completed lifecycle settle claimed Claude"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C bridged tool result cannot settle completed before final output",
  async () => {
    class PrematureCompleteSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class PrematureCompleteAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new PrematureCompleteSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "routec.semantic.event",
          provider: this.providerId,
          semantic_type: "tool.result",
          category: "tool.result",
          semantic_id: "p115-real-bridged-tool-result-premature-complete",
          payload: {
            tool_name: "bash",
            content: "P115 route 1663u claude workspace",
            error: false,
          },
          text: "P115 route 1663u claude workspace",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new PrematureCompleteAdapter("claude"),
      codexAdapter: new PrematureCompleteAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-bridged-tool-premature-complete-")
    );
    const hostSessionId = "p115-claude-bridged-tool-premature-complete-session";
    const matrixRoomId =
      "!p115-claude-bridged-tool-premature-complete:oysterun.local";
    const serverEventId = "$p115-claude-bridged-tool-premature-complete-event";

    manager.start({
      agentId: "p115-claude-bridged-tool-premature-complete-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId:
        "@p115-claude-bridged-tool-premature-complete:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-bridged-tool-premature-complete-txn",
      serverEventId,
      text: "P115 Claude bridged tool premature complete diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId:
        "@p115-claude-bridged-tool-premature-complete:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-bridged-tool-premature-complete-txn",
      text: "P115 Claude bridged tool premature complete diagnostic",
      nickname: "Host Owner",
    });

    assert(
      runtimeEvents.some(
        (event) =>
          event.semantic_type === "tool.result" &&
          event.text === "P115 route 1663u claude workspace"
      ),
      "expected real bridged tool.result progress to remain visible"
    );

    const session = manager.sessions.get(hostSessionId);
    assert(session, "expected live session for premature-complete regression");
    manager.setActiveOutboxMessageState(session, "completed");

    const failedMessage = await waitForCondition(
      "P115 Claude bridged tool premature complete diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected premature complete reason, got ${failedMessage.ambiguity_reason}`
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((message) => message.state === "completed"),
      "claimed Claude tool progress must not settle as completed before final output"
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion"
    );
    assert(runtimeError, "expected premature-complete fail-visible diagnostic");

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C visible assistant output preserves successful completion",
  async () => {
    class OutputSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class OutputAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new OutputSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "message.assistant",
          provider: this.providerId,
          text: "P115CLAUDEBASIC_OK",
        });
        session.emit("event", {
          type: "turn.completed",
          provider: this.providerId,
          status: "completed",
          stop_reason: "end_turn",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new OutputAdapter("claude"),
      codexAdapter: new OutputAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-output-")
    );
    const hostSessionId = "p115-claude-output-session";
    const matrixRoomId = "!p115-claude-output:oysterun.local";
    const serverEventId = "$p115-claude-output-event";

    manager.start({
      agentId: "p115-claude-output-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-output:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-output-txn",
      serverEventId,
      text: "P115 Claude output success",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-output:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-output-txn",
      text: "P115 Claude output success",
      nickname: "Host Owner",
    });

    const completedMessage = await waitForCondition(
      "P115 Claude output completion",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "completed")
    );
    assert(
      completedMessage.delivery_state === "committed",
      `expected committed delivery state, got ${completedMessage.delivery_state}`
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "message.assistant" &&
          event.text === "P115CLAUDEBASIC_OK"
      ),
      "expected visible assistant event"
    );
    assert(
      !runtimeEvents.some(
        (event) =>
          event.type === "runtime.error" &&
          String(event.error?.code || "").startsWith("claude_claimed_provider_turn")
      ),
      "normal assistant output must not emit no-output diagnostic"
    );

    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    assert(
      !runtimeEvents.some(
        (event) =>
          event.type === "runtime.error" &&
          String(event.error?.code || "").startsWith("claude_claimed_provider_turn")
      ),
      "cleared no-output timer must not fire after successful output"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C assistant output after tool result preserves completion",
  async () => {
    class ToolThenOutputSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class ToolThenOutputAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new ToolThenOutputSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        session.emit("event", {
          type: "tool.call",
          provider: this.providerId,
          call_id: "p115-tool-then-output-call",
          name: "read_file",
          input: { path: "README.txt" },
        });
        session.emit("event", {
          type: "tool.result",
          provider: this.providerId,
          call_id: "p115-tool-then-output-call",
          output: "P115 tool result before assistant",
          status: "completed",
        });
        session.emit("event", {
          type: "message.assistant",
          provider: this.providerId,
          text: "P115CLAUDE_AFTER_TOOL_OK",
        });
        session.emit("event", {
          type: "turn.completed",
          provider: this.providerId,
          status: "completed",
          stop_reason: "end_turn",
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new ToolThenOutputAdapter("claude"),
      codexAdapter: new ToolThenOutputAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-tool-then-output-")
    );
    const hostSessionId = "p115-claude-tool-then-output-session";
    const matrixRoomId = "!p115-claude-tool-then-output:oysterun.local";
    const serverEventId = "$p115-claude-tool-then-output-event";

    manager.start({
      agentId: "p115-claude-tool-then-output-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-tool-then-output:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-tool-then-output-txn",
      serverEventId,
      text: "P115 Claude assistant after tool success",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-tool-then-output:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-tool-then-output-txn",
      text: "P115 Claude assistant after tool success",
      nickname: "Host Owner",
    });

    const completedMessage = await waitForCondition(
      "P115 Claude assistant after tool completion",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "completed")
    );
    assert(
      completedMessage.delivery_state === "committed",
      `expected committed delivery state, got ${completedMessage.delivery_state}`
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "message.assistant" &&
          event.text === "P115CLAUDE_AFTER_TOOL_OK"
      ),
      "expected assistant output after tool result"
    );
    assert(
      !runtimeEvents.some(
        (event) =>
          event.type === "runtime.error" &&
          String(event.error?.code || "").includes("claimed_provider_turn")
      ),
      "assistant output after tool result must not emit no-output diagnostic"
    );

    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    assert(
      !runtimeEvents.some(
        (event) =>
          event.type === "runtime.error" &&
          String(event.error?.code || "").includes("claimed_provider_turn")
      ),
      "cleared timer must not fire after assistant output following tool result"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C stale failsafe after tool rearm does not preempt assistant output",
  async () => {
    class StaleFailsafeSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class StaleFailsafeAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new StaleFailsafeSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session) {
        if (session._claimedProviderTurnNoOutputTimer) {
          clearTimeout(session._claimedProviderTurnNoOutputTimer);
        }
        session._claimedProviderTurnNoOutputTimer = null;
        setTimeout(() => {
          session.emit("event", {
            type: "tool.result",
            provider: this.providerId,
            call_id: "p115-stale-failsafe-tool",
            output: "P115 stale failsafe tool result before assistant",
            status: "completed",
          });
        }, 40);
        setTimeout(() => {
          session.emit("event", {
            type: "message.assistant",
            provider: this.providerId,
            text: "P115CLAUDE_STALE_FAILSAFE_AFTER_TOOL_OK",
          });
        }, 65);
        setTimeout(() => {
          session.emit("event", {
            type: "turn.completed",
            provider: this.providerId,
            status: "completed",
            stop_reason: "end_turn",
          });
        }, 66);
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new StaleFailsafeAdapter("claude"),
      codexAdapter: new StaleFailsafeAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 30,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-stale-failsafe-")
    );
    const hostSessionId = "p115-claude-stale-failsafe-session";
    const matrixRoomId = "!p115-claude-stale-failsafe:oysterun.local";
    const serverEventId = "$p115-claude-stale-failsafe-event";

    manager.start({
      agentId: "p115-claude-stale-failsafe-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-stale-failsafe:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-stale-failsafe-txn",
      serverEventId,
      text: "P115 Claude stale failsafe assistant after tool success",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-stale-failsafe:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-stale-failsafe-txn",
      text: "P115 Claude stale failsafe assistant after tool success",
      nickname: "Host Owner",
    });

    const completedMessage = await waitForCondition(
      "P115 Claude stale failsafe assistant-after-tool completion",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "completed"),
      1000
    );
    assert(
      completedMessage.delivery_state === "committed",
      `expected committed delivery state, got ${completedMessage.delivery_state}`
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "tool.result" &&
          event.output === "P115 stale failsafe tool result before assistant"
      ),
      "expected tool progress to remain visible before assistant"
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "message.assistant" &&
          event.text === "P115CLAUDE_STALE_FAILSAFE_AFTER_TOOL_OK"
      ),
      "expected assistant output after stale failsafe window"
    );

    await new Promise((resolvePromise) => setTimeout(resolvePromise, 130));
    assert(
      !runtimeEvents.some(
        (event) =>
          event.type === "runtime.error" &&
          String(event.error?.code || "").includes("claimed_provider_turn")
      ),
      "stale failsafe and rearmed watchdog must not emit no-output diagnostics after assistant output"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

test("Route C Matrix delivery keeps unsupported real providers fail-closed", () => {
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath() });
  const unsupportedSession = {
    id: "routec-unsupported-provider-session",
    provider: "unsupported",
    cwd: "/tmp/unsupported",
    agentId: "routec-unsupported-provider-agent",
    alive: true,
    _ready: true,
    capabilities: { interactiveSession: true, resume: false },
  };
  manager.sessions.set(unsupportedSession.id, unsupportedSession);
  prepareRouteCMatrixIntakeForProviderDelivery({
    hostSessionId: unsupportedSession.id,
    matrixUserId: "@routec-unsupported:oysterun.local",
    matrixRoomId: "!routec-unsupported:oysterun.local",
    txnId: "routec-unsupported-txn",
    serverEventId: "$routec-unsupported-event",
    text: "unsupported provider should not receive Route C delivery",
  });

  const delivery = manager.deliverRouteCMatrixUserEventToProvider({
    sessionId: unsupportedSession.id,
    matrixUserId: "@routec-unsupported:oysterun.local",
    matrixRoomId: "!routec-unsupported:oysterun.local",
    serverEventId: "$routec-unsupported-event",
    txnId: "routec-unsupported-txn",
    text: "unsupported provider should not receive Route C delivery",
    nickname: "Host Owner",
  });

  assert(
    delivery.status === "provider_delivery_blocked_unsupported_provider",
    `unexpected status: ${delivery.status}`
  );
  assert(
    delivery.delivered === false,
    "unsupported provider delivery must remain blocked"
  );
  assert(
    JSON.stringify(delivery.proof).includes(
      "provider_delivery_unsupported_provider_for_routec_host_delivery"
    ),
    "expected generic unsupported provider reason in proof"
  );
});

test("Route C Host2 keeps provider-busy messages queued and cancelable until outbox dispatch", () => {
  class BusySession extends EventEmitter {
    constructor(id, provider, cwd, agentId) {
      super();
      this.id = id;
      this.provider = provider;
      this.cwd = cwd;
      this.agentId = agentId;
      this.resumeSessionId = null;
      this.providerResumeId = null;
      this.threadId = null;
      this.alive = true;
      this._ready = false;
      this.capabilities = { interactiveSession: true, resume: true };
      this.permissionMode = "plan";
      this.model = null;
      this.toolsCount = null;
    }
  }

  class BusyRouteCAdapter {
    constructor(providerId) {
      this.providerId = providerId;
      this.capabilities = { interactiveSession: true, resume: true };
      this.sentMessages = [];
    }

    startSession(opts) {
      return new BusySession(
        opts.sessionId,
        this.providerId,
        opts.cwd,
        opts.agentId
      );
    }

    sendMessage(session, payload) {
      this.sentMessages.push({ sessionId: session.id, payload });
      session.emit("event", {
        type: "session.ready",
        provider: this.providerId,
        session_id: session.id,
        provider_resume_id: "busy-provider-resume-id",
        model: "claude-sonnet-4-20250514",
        permissionMode: "plan",
        cwd: session.cwd,
        toolsCount: 0,
      });
      session.emit("event", {
        type: "session.notice",
        provider: this.providerId,
        subtype: "turn.started",
        payload: {
          turn: {
            id: `busy-turn-${this.sentMessages.length}`,
          },
        },
      });
    }

    stopSession(session) {
      session.alive = false;
      queueMicrotask(() => session.emit("exit", 0, null));
    }

    interruptSession() {}

    killSession(session) {
      session.alive = false;
      queueMicrotask(() => session.emit("exit", 0, null));
    }

    supportsResume() {
      return true;
    }
  }

  const busyClaudeAdapter = new BusyRouteCAdapter("claude");
  const fakeCodexAdapter = new BusyRouteCAdapter("codex");
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter: busyClaudeAdapter,
    codexAdapter: fakeCodexAdapter,
  });
  const tempRouteCDir = mkdtempSync(
    join(tmpdir(), "oysterun-routec-host2-busy-cancel-")
  );
  const hostSessionId = "routec-host2-busy-cancel-session";
  const matrixRoomId = "!routec-host2-busy-cancel:oysterun.local";
  const matrixUserId = "@routec-host2-busy-cancel:oysterun.local";
  const session = manager.start({
    agentId: "routec-host2-busy-cancel-agent",
    cwd: tempRouteCDir,
    provider: "claude",
    sessionId: hostSessionId,
    permissionMode: "plan",
  });

  prepareRouteCMatrixIntakeForProviderDelivery({
    hostSessionId,
    matrixUserId,
    matrixRoomId,
    txnId: "routec-host2-busy-first-txn",
    serverEventId: "$routec-host2-busy-first-event",
    text: "first prompt keeps provider turn active",
  });
  const firstDelivery = manager.deliverRouteCMatrixUserEventToProvider({
    sessionId: hostSessionId,
    matrixUserId,
    matrixRoomId,
    serverEventId: "$routec-host2-busy-first-event",
    txnId: "routec-host2-busy-first-txn",
    text: "first prompt keeps provider turn active",
    nickname: "Host Owner",
  });
  assert(
    firstDelivery.delivered === true,
    `expected first delivery to enqueue, got ${JSON.stringify(firstDelivery)}`
  );
  assert(
    firstDelivery.provider_delivery_claimed === true,
    "first ready provider turn should be claimed at dispatch"
  );
  assert(
    busyClaudeAdapter.sentMessages.length === 1,
    "expected first prompt to reach provider"
  );

  prepareRouteCMatrixIntakeForProviderDelivery({
    hostSessionId,
    matrixUserId,
    matrixRoomId,
    txnId: "routec-host2-busy-second-txn",
    serverEventId: "$routec-host2-busy-second-event",
    text: "second prompt should remain cancelable while first is active",
  });
  const secondDelivery = manager.deliverRouteCMatrixUserEventToProvider({
    sessionId: hostSessionId,
    matrixUserId,
    matrixRoomId,
    serverEventId: "$routec-host2-busy-second-event",
    txnId: "routec-host2-busy-second-txn",
    text: "second prompt should remain cancelable while first is active",
    nickname: "Host Owner",
  });
  assert(
    secondDelivery.delivered === true,
    `expected second delivery to enqueue, got ${JSON.stringify(secondDelivery)}`
  );
  assert(
    secondDelivery.provider_delivery_claimed === false,
    "busy second prompt must not be claimed before dispatch"
  );
  assert(
    secondDelivery.provider_delivery_attempted === false,
    "busy second prompt must not attempt provider delivery before dispatch"
  );
  assert(
    busyClaudeAdapter.sentMessages.length === 1,
    "busy second prompt must not reach provider before cancel"
  );

  const queuedProof = getRouteCHost2IntakeProof({
    hostSessionId,
    matrixRoomId,
    serverEventId: "$routec-host2-busy-second-event",
  });
  assert(
    queuedProof.host2_intake_state === "host2_queued",
    `expected host2_queued, got ${queuedProof.host2_intake_state}`
  );
  assert(
    queuedProof.cancelable === true,
    "busy second prompt should remain cancelable"
  );
  assert(
    queuedProof.agent_turn_started === false,
    "busy second prompt should not report agent turn started"
  );
  assert(
    queuedProof.provider_delivery_claimed === false,
    "busy second prompt should not have provider claim"
  );

  const cancelResponse = cancelRouteCHost2IntakeForMatrixEvent({
    hostSessionId,
    matrixRoomId,
    serverEventId: "$routec-host2-busy-second-event",
  });
  assert(
    cancelResponse.status === 200,
    `expected cancel accepted, got ${JSON.stringify(cancelResponse)}`
  );
  assert(
    cancelResponse.body.proof.cancel_outcome === "accepted",
    "expected accepted cancel outcome"
  );
  assert(
    cancelResponse.body.proof.provider_receives_canceled_user_event === false,
    "canceled second prompt must be marked as not received by provider"
  );

  manager.handleOutboxRuntimeEvent(session, {
    type: "turn.completed",
    provider: "claude",
    status: "completed",
  });
  assert(
    busyClaudeAdapter.sentMessages.length === 1,
    "canceled second prompt must not dispatch to provider after the first turn completes"
  );
  const canceledProof = getRouteCHost2IntakeProof({
    hostSessionId,
    matrixRoomId,
    serverEventId: "$routec-host2-busy-second-event",
  });
  assert(
    canceledProof.host2_intake_state === "canceled",
    `expected canceled proof, got ${canceledProof.host2_intake_state}`
  );
  assert(
    canceledProof.provider_delivery_blocked_reason ===
      "host2_queued_canceled_before_provider_delivery",
    "expected provider delivery blocked reason"
  );
  assert(
    canceledProof.provider_delivery_claimed === false,
    "canceled prompt must remain unclaimed"
  );
  assert(
    canceledProof.provider_delivery_attempted === false,
    "canceled prompt must remain unattempted"
  );

  const outbox = manager.getOutboxSnapshot(hostSessionId);
  const secondOutboxMessage = outbox.find(
    (message) =>
      message.routec_matrix_delivery?.source_user_event_id ===
      "$routec-host2-busy-second-event"
  );
  assert(
    secondOutboxMessage?.state === "canceled",
    `expected canceled outbox message, got ${secondOutboxMessage?.state}`
  );
  assert(
    secondOutboxMessage.routec_matrix_delivery
      ?.provider_delivery_blocked_reason ===
      "host2_queued_canceled_before_provider_delivery",
    "expected canceled outbox Route C delivery to preserve provider block reason"
  );

  if (session?._claimedProviderTurnNoOutputMessageId) {
    manager.clearClaimedProviderTurnNoOutputTimer(
      session,
      session._claimedProviderTurnNoOutputMessageId,
      { resetState: false }
    );
  }

  rmSync(tempRouteCDir, { recursive: true, force: true });
});

await testAsync(
  "SessionManager keeps Claude ACP early-exit semantics visible without duplicate generic exit",
  async () => {
    const spawnCalls = [];
    const adapter = new ClaudeCodeAdapter({
      command: "claude",
      runnerResolution: {
        runner_path: "/tmp/managed-runner/claude-agent-acp",
        runner_source: "managed_host_dependency",
        package_version: "0.93.0",
      },
      claudeCliResolution: {
        resolved_command: "/tmp/claude-auth-cli",
        source: "configured_command",
      },
      spawnFn: (command, args, options) => {
        const proc = createFakeChildProcess();
        spawnCalls.push({ command, args, options, proc });
        return proc;
      },
    });
    const codexAdapter = createRecordingCodexAdapter().adapter;
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter,
      codexAdapter,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (agentId, event) =>
      runtimeEvents.push({ agentId, event })
    );
    const tempDir = mkdtempSync(join(tmpdir(), "oysterun-claude-acp-early-exit-"));
    manager.start({
      agentId: "claude-early-exit-agent",
      cwd: tempDir,
      provider: "claude",
      sessionId: "claude-early-exit-session",
    });

    emitJsonLine(spawnCalls[0].proc, {
      jsonrpc: "2.0",
      id: 1,
      result: { capabilities: { loadSession: true } },
    });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    emitJsonLine(spawnCalls[0].proc, {
      jsonrpc: "2.0",
      id: 2,
      result: { sessionId: "claude-early-exit-provider-session", configOptions: [] },
    });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));

    spawnCalls[0].proc.emit("exit", 0, null);
    await new Promise((resolvePromise) => setImmediate(resolvePromise));

    const runtimeError = runtimeEvents.find(
      ({ event }) =>
        event.type === "runtime.error" &&
        event.error?.code === "claude_acp_provider_early_exit"
    )?.event;
    assert(runtimeError, "expected manager to relay structured early-exit runtime error");
    assert(
      runtimeError.context?.before_chat_turn === true,
      "expected relayed early-exit diagnostic to preserve before_chat_turn"
    );

    const exitEvents = runtimeEvents
      .map(({ event }) => event)
      .filter((event) => event.type === "session.exit");
    assert(
      exitEvents.length === 1,
      `expected one provider-authored session.exit, got ${exitEvents.length}`
    );
    assert(
      exitEvents[0].early_exit === true &&
        exitEvents[0].provider_resume_id ===
          "claude-early-exit-provider-session",
      `expected structured exit metadata, got ${JSON.stringify(exitEvents[0])}`
    );

    rmSync(tempDir, { recursive: true, force: true });
  }
);

test("Route C MCP elicitation surface keeps payload and structured response source-aligned", () => {
  const matrixFacadeSource = readFileSync(
    join(__dirname, "matrix-facade.mjs"),
    "utf8"
  );
  const matrixWriterSource = readFileSync(
    join(__dirname, "matrix-event-writer.mjs"),
    "utf8"
  );
  const hostServerSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  const codexAdapterSource = readFileSync(
    join(__dirname, "adapters/codex-app-server-adapter.mjs"),
    "utf8"
  );
  const semanticRendererSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx"
    ),
    "utf8"
  );
  const hostClientSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"
    ),
    "utf8"
  );
  assert(
    matrixFacadeSource.includes("routeCControlPayloadForRuntimeEvent") &&
      matrixFacadeSource.includes("control_payload: controlPayload"),
    "expected Host Matrix projection to retain bounded MCP payload"
  );
  assert(
    matrixWriterSource.includes(
      "control_payload: normalizeOptionalJsonValue(correlation.control_payload)"
    ),
    "expected Matrix semantic writer to retain MCP payload JSON"
  );
  assert(
    semanticRendererSource.includes("OysterunMcpElicitationPanel") &&
      semanticRendererSource.includes(
        'data-testid="oysterun-routec-mcp-elicitation-submit-button"'
      ) &&
      semanticRendererSource.includes(
        'data-testid="oysterun-routec-mcp-elicitation-reject-button"'
      ),
    "expected Route C MCP URL/form submit and reject controls"
  );
  assert(
    hostClientSource.includes("elicitationResponse") &&
      hostClientSource.includes("response: elicitationResponse ?? null"),
    "expected Route C Host client to forward structured MCP response"
  );
  assert(
    !hostServerSource.includes('/routec/provider-plugin-install') &&
      !hostServerSource.includes('/routec/provider-plugin-auth-status') &&
      !codexAdapterSource.includes('this.request("plugin/install"') &&
      !codexAdapterSource.includes('this.request("app/list"'),
    "expected no in-app Host/App Server plugin installation or authorization pipeline"
  );
});

await setupThrough(21);
test("Route C Matrix facade supports Codex control response failure runtime error semantic", () => {
  const matrixFacadeSource = readFileSync(
    join(__dirname, "matrix-facade.mjs"),
    "utf-8"
  );
  assert(
    matrixFacadeSource.includes('case "runtime.error":') &&
      matrixFacadeSource.includes('return "runtime.error";'),
    "Route C Matrix facade must preserve runtime.error semantic type"
  );
  assert(
    matrixFacadeSource.includes('if (semanticType === "runtime.error") return "runtime_error"') &&
      matrixFacadeSource.includes('semanticType === "runtime.error"'),
    "Route C Matrix facade must render runtime.error as a supported provider-error preview"
  );
});

test("P160 attachment send ordering remains Matrix-first before provider turn start", () => {
  const roomInputSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomInput.tsx"
    ),
    "utf-8"
  );
  const matrixFacadeSource = readFileSync(
    join(__dirname, "matrix-facade.mjs"),
    "utf-8"
  );
  const sessionManagerSource = readFileSync(
    join(__dirname, "session-manager.mjs"),
    "utf-8"
  );

  assert(
    roomInputSource.includes("upload_occurs_only_during_explicit_send") &&
      roomInputSource.includes("buildRouteCMultiMediaProductMessageContent") &&
      roomInputSource.includes("OYSTERUN_ROUTE_C_MULTI_MEDIA_MSGTYPE") &&
      roomInputSource.includes("routec_phase160_multi_media_product_message") &&
      roomInputSource.includes("one_explicit_send_commits_one_matrix_media_event_per_file: false"),
    "web-chat attachment send must mark explicit-send upload and P160 one-product-message metadata"
  );
  assert(
    matrixFacadeSource.includes(
      "matrix_multi_media_product_message_saved_path_prompt"
    ) &&
      matrixFacadeSource.includes("routec_phase160_multi_media_product_message") &&
      matrixFacadeSource.includes("one_explicit_send_commits_one_matrix_media_event: true") &&
      matrixFacadeSource.includes("one_provider_prompt_for_whole_send"),
    "Matrix facade must deliver one provider prompt from one P160 multi-media product event"
  );
  assert(
    matrixFacadeSource.includes("buildRouteCMediaProviderPrompt") &&
      matrixFacadeSource.includes("resolveRouteCMatrixMediaContentUri") &&
      matrixFacadeSource.includes("provider_prompt_saved_path") &&
      matrixFacadeSource.includes("provider_prompt_saved_paths"),
    "Matrix facade provider prompts must derive from Host-owned content_uri to saved_path mapping"
  );
  assert(
    sessionManagerSource.includes("providerTextOverride") &&
      sessionManagerSource.includes("message.providerText") &&
      sessionManagerSource.indexOf("providerTextOverride") <
        sessionManagerSource.indexOf("adapter.sendMessage(session,"),
    "Session Manager must use Matrix-derived providerText before adapter send"
  );
});

await setupThrough(25);
test("Route C tool semantic content retains structured tool payload fields", () => {
  const toolCallContent = buildOysterunSemanticMatrixContent({
    semanticType: "tool.call",
    category: "tool.call",
    body: "Tool call exec_command.",
    semanticId: "routec_tool_call_payload_renderer",
    correlation: {
      host_session_id: "routec-tool-payload-session",
      matrix_room_id: "!routec-tool-payload:oysterun.local",
      tool_name: "exec_command",
      tool_call_id: "routec-tool-call-1",
      tool_input: {
        command: "pwd",
        cwd: "/tmp/oysterun",
        command_actions: ["read"],
      },
    },
  });
  const toolCallPayload = toolCallContent[TEST_OYSTERUN_SEMANTIC_NAMESPACE];
  assert(
    toolCallPayload.tool_name === "exec_command",
    "expected tool call name"
  );
  assert(
    toolCallPayload.tool_call_id === "routec-tool-call-1",
    "expected tool call id"
  );
  assert(
    toolCallPayload.tool_input.command === "pwd",
    "expected structured tool input command"
  );
  assert(
    Array.isArray(toolCallPayload.tool_input.command_actions) &&
      toolCallPayload.tool_input.command_actions[0] === "read",
    "expected structured tool input array to survive"
  );

  const toolResultContent = buildOysterunSemanticMatrixContent({
    semanticType: "tool.result",
    category: "tool.result",
    body: "Tool result exec_command.",
    semanticId: "routec_tool_result_payload_renderer",
    correlation: {
      host_session_id: "routec-tool-payload-session",
      matrix_room_id: "!routec-tool-payload:oysterun.local",
      tool_name: "exec_command",
      tool_call_id: "routec-tool-call-1",
      tool_content: {
        stdout: "ok\n",
        stderr: "",
        exit_code: 0,
      },
      tool_is_error: false,
    },
  });
  const toolResultPayload = toolResultContent[TEST_OYSTERUN_SEMANTIC_NAMESPACE];
  assert(
    toolResultPayload.tool_name === "exec_command",
    "expected tool result name"
  );
  assert(
    toolResultPayload.tool_content.stdout === "ok\n",
    "expected tool result stdout"
  );
  assert(
    toolResultPayload.tool_is_error === false,
    "expected tool result error flag"
  );
});

test("Route C provider failure semantic content retains P162 no-output fields", () => {
  const content = buildOysterunSemanticMatrixContent({
    semanticType: "session_lifecycle",
    category: "session_lifecycle",
    body:
      "The provider turn failed before producing a response. This session may be stale or the provider runtime may be unavailable. Start a new session or re-authenticate the provider, then try again.",
    semanticId: "routec_provider_failed_no_output_payload_renderer",
    correlation: {
      host_session_id: "p162-provider-failure-session",
      matrix_room_id: "!p162-provider-failure:oysterun.local",
      source_user_event_id: "$p162-provider-failure-source",
      provider_id: "codex",
      provider_turn_id: "p162-provider-failure-turn",
      provider_turn_id_kind: "provider_reported_turn_id",
      failure_classification: "provider_turn_failed_without_output",
      error_origin: "provider_runtime",
      error_scope: "provider_turn",
      agent_turn_started: true,
      provider_started_for_target_event: true,
      last_agent_message_present: false,
      provider_completion_status: "failed",
      provider_completion_success: false,
    },
  });
  const payload = content[TEST_OYSTERUN_SEMANTIC_NAMESPACE];
  assert(
    payload.failure_classification === "provider_turn_failed_without_output",
    `expected failure classification, got ${payload.failure_classification}`
  );
  assert(
    payload.error_origin === "provider_runtime" &&
      payload.error_scope === "provider_turn",
    `expected provider runtime/turn error fields, got ${JSON.stringify({
      error_origin: payload.error_origin,
      error_scope: payload.error_scope,
    })}`
  );
  assert(
    payload.last_agent_message_present === false,
    "expected last_agent_message_present=false for failed no-output row"
  );
  assert(
    payload.agent_turn_started === true &&
      payload.provider_started_for_target_event === true,
    "expected turn-start proof fields"
  );
  assert(
    payload.provider_completion_marker === null,
    "failed no-output row must not be hidden as a provider completion marker"
  );
});

test("Route C MCP control semantic content retains structured elicitation payload", () => {
  const content = buildOysterunSemanticMatrixContent({
    semanticType: "control.request",
    category: "control.request",
    body: "Install the GitHub plugin?",
    semanticId: "routec_mcp_elicitation_payload",
    correlation: {
      host_session_id: "routec-mcp-session",
      matrix_room_id: "!routec-mcp:oysterun.local",
      control_request_id: "routec-mcp-request",
      control_kind: "mcp_elicitation",
      control_family: "provider_request",
      control_origin: "provider",
      target_id: "routec-mcp-request",
      allowed_actions: ["submit", "reject"],
      control_payload: {
        serverName: "plugin-installer",
        mode: "url",
        message: "Install the GitHub plugin?",
        url: "https://example.test/install/github",
        elicitationId: "elicitation-1",
        _meta: { source: "request_plugin_install" },
      },
    },
  });
  const payload = content[TEST_OYSTERUN_SEMANTIC_NAMESPACE];
  assert(payload.control_payload.mode === "url", "expected MCP mode retention");
  assert(
    payload.control_payload.message === "Install the GitHub plugin?",
    "expected MCP question retention"
  );
  assert(
    payload.control_payload.url === "https://example.test/install/github",
    "expected MCP URL retention"
  );
});

test("P49PostFix2 terminal semantic content retains durable Matrix command payload fields", () => {
  assert(
    OYSTERUN_SEMANTIC_CATEGORIES.includes("terminal.command.started"),
    "terminal.command.started must be a registered semantic category"
  );
  assert(
    OYSTERUN_SEMANTIC_CATEGORIES.includes("terminal.command.result"),
    "terminal.command.result must be a registered semantic category"
  );
  const startedContent = buildOysterunSemanticMatrixContent({
    semanticType: "terminal.command.started",
    category: "terminal.command.started",
    body: "Terminal command started.",
    semanticId: "routec_terminal_started_payload_renderer",
    correlation: {
      host_session_id: "routec-terminal-payload-session",
      matrix_room_id: "!routec-terminal-payload:oysterun.local",
      terminal_exec_id: "routec-terminal-exec-1",
      command: "pwd",
      cwd: "/tmp/oysterun",
      started_at: "2026-05-31T00:00:00.000Z",
      durable: true,
      replay_policy: "always",
      normal_message_user_sent: false,
      browser_shell_execution: false,
      provider_delivery_attempted: false,
      host_db_transcript_product_truth: false,
    },
  });
  const startedPayload =
    startedContent[TEST_OYSTERUN_SEMANTIC_NAMESPACE];
  assert(
    startedPayload.terminal_exec_id === "routec-terminal-exec-1",
    "expected started terminal_exec_id"
  );
  assert(startedPayload.command === "pwd", "expected started command");
  assert(startedPayload.cwd === "/tmp/oysterun", "expected started cwd");
  assert(startedPayload.durable === true, "expected durable terminal start");
  assert(
    startedPayload.replay_policy === "always",
    "expected always replay terminal start"
  );
  assert(
    startedPayload.normal_message_user_sent === false,
    "terminal start must not claim normal message.user"
  );
  assert(
    startedPayload.provider_delivery_attempted === false,
    "terminal start must not claim provider delivery"
  );
  assert(
    startedPayload.host_db_transcript_product_truth === false,
    "terminal start must not claim Host DB transcript product truth"
  );

  const resultContent = buildOysterunSemanticMatrixContent({
    semanticType: "terminal.command.result",
    category: "terminal.command.result",
    body: "Terminal command completed.",
    semanticId: "routec_terminal_result_payload_renderer",
    correlation: {
      host_session_id: "routec-terminal-payload-session",
      matrix_room_id: "!routec-terminal-payload:oysterun.local",
      terminal_exec_id: "routec-terminal-exec-1",
      command: "pwd",
      cwd: "/tmp/oysterun",
      completed_at: "2026-05-31T00:00:01.000Z",
      stdout: "/tmp/oysterun\n",
      stderr: "",
      exit_code: 0,
      duration_ms: 17,
      timed_out: false,
      interrupted: false,
      durable: true,
      replay_policy: "always",
      normal_message_user_sent: false,
      browser_shell_execution: false,
      provider_delivery_attempted: false,
      host_db_transcript_product_truth: false,
    },
  });
  const resultPayload = resultContent[TEST_OYSTERUN_SEMANTIC_NAMESPACE];
  assert(
    resultPayload.terminal_exec_id === "routec-terminal-exec-1",
    "expected result terminal_exec_id"
  );
  assert(resultPayload.stdout === "/tmp/oysterun\n", "expected result stdout");
  assert(resultPayload.exit_code === 0, "expected result exit code");
  assert(resultPayload.duration_ms === 17, "expected result duration");
  assert(resultPayload.timed_out === false, "expected result timed_out false");
  assert(
    resultPayload.interrupted === false,
    "expected result interrupted false"
  );
  assert(
    resultPayload.provider_delivery_attempted === false,
    "terminal result must not claim provider delivery"
  );
  assert(
    resultPayload.host_db_transcript_product_truth === false,
    "terminal result must not claim Host DB transcript product truth"
  );
});

test("Route C Matrix facade transcript proof is bounded for large timeline responses", () => {
  const facadeSource = readFileSync(
    join(__dirname, "matrix-facade.mjs"),
    "utf8"
  );
  const configSource = readFileSync(join(__dirname, "config.mjs"), "utf8");
  const artifactSource = readFileSync(
    join(__dirname, "routec-artifacts.mjs"),
    "utf8"
  );
  assert(
    facadeSource.includes("ROUTEC_FACADE_TRANSCRIPT_MAX_STRING_CHARS") &&
      facadeSource.includes("ROUTEC_FACADE_TRANSCRIPT_MAX_ARRAY_ITEMS") &&
      facadeSource.includes("ROUTEC_FACADE_TRANSCRIPT_MAX_DEPTH"),
    "Matrix facade transcript logging must declare explicit bounded redaction limits"
  );
  assert(
    configSource.includes("debug_host_artifact_writes_enabled") &&
      configSource.includes("debug_routec_facade_transcript_enabled") &&
      configSource.includes("debug_routec_runtime_proof_artifacts_enabled") &&
      configSource.includes("debug_routec_facade_transcript_rotation_enabled") &&
      configSource.includes("debug_routec_facade_transcript_max_bytes") &&
      configSource.includes("delete migratedCredentialConfig.routec_facade_transcript_bounded_logging_enabled"),
    "Matrix facade transcript artifact controls must use debug-prefixed defaults and retire the legacy active flag"
  );
  assert(
    facadeSource.includes("function resolveFacadeTranscriptArtifactConfig") &&
      facadeSource.includes("config.debug_host_artifact_writes_enabled === true") &&
      facadeSource.includes(
        "config.debug_routec_facade_transcript_enabled === true"
      ) &&
      facadeSource.includes("if (!artifactConfig.enabled) return null;") &&
      facadeSource.includes("ROUTEC_FACADE_TRANSCRIPT_ARTIFACT"),
    "Matrix facade transcript JSONL writes must be gated by both debug controls"
  );
  assert(
    !facadeSource.includes("isFacadeTranscriptBoundedLoggingEnabled") &&
      !facadeSource.includes("legacyRedactMatrixBody") &&
      !facadeSource.includes(
        "routec_facade_transcript_bounded_logging_enabled"
      ) &&
      !facadeSource.includes(
        'appendRouteCJsonlArtifact("matrix_facade_request_response_transcript.jsonl"'
      ),
    "legacy bounded flag and direct facade transcript appends must not remain in matrix-facade.mjs"
  );
  assert(
    facadeSource.includes("function boundedRedactedMatrixValue") &&
      facadeSource.includes("routec_transcript_truncated_string") &&
      facadeSource.includes("routec_transcript_truncated_array") &&
      facadeSource.includes("routec_transcript_truncated_object"),
    "Matrix facade transcript logging must preserve shape while truncating large strings, arrays, and objects"
  );
  assert(
    facadeSource.includes("function redactMatrixResponseBody(body)") &&
      facadeSource.includes("return boundedRedactedMatrixValue(body);") &&
      facadeSource.includes("response_body_redacted: redactMatrixResponseBody(responseBody)"),
    "Matrix facade transcript response bodies must go through bounded redaction before JSONL append"
  );
  assert(
    artifactSource.includes(
      "export function appendRouteCJsonlArtifact(fileName, payload, options = {})"
    ) &&
      artifactSource.includes("function rotateJsonlArtifact") &&
      artifactSource.includes("routec_jsonl_entry_truncated_for_artifact_cap") &&
      artifactSource.includes("options.rotate === true") &&
      artifactSource.includes("Buffer.byteLength"),
    "Route C JSONL artifact helper must support optional rotation and hard entry caps"
  );
  assert(
    facadeSource.includes(
      'appendRouteCRuntimeProofJsonlArtifact("provider_semantic_event_commit.jsonl"'
    ) &&
      facadeSource.includes(
        'appendRouteCRuntimeProofJsonlArtifact("control_semantic_event_commit.jsonl"'
      ) &&
      facadeSource.includes(
        'appendRouteCRuntimeProofJsonlArtifact("loop_execution_matrix_delivery.jsonl"'
      ),
    "P62 runtime proof JSONL artifacts must use the P62 runtime-proof gate instead of the P61 facade transcript gate"
  );
});

test("Route C JSONL artifact helper rotates and caps debug facade transcript output", () => {
  const artifactName = "matrix_facade_request_response_transcript.jsonl";
  const artifactPath = routeCArtifacts.routeCArtifactPath(artifactName);
  for (const path of [
    artifactPath,
    `${artifactPath}.1`,
    `${artifactPath}.2`,
    `${artifactPath}.3`,
  ]) {
    rmSync(path, { force: true });
  }
  routeCArtifacts.appendRouteCJsonlArtifact(
    artifactName,
    { entry: "first", pad: "a".repeat(70) },
    { rotate: true, maxBytes: 160, maxFiles: 2 }
  );
  routeCArtifacts.appendRouteCJsonlArtifact(
    artifactName,
    { entry: "second", pad: "b".repeat(70) },
    { rotate: true, maxBytes: 160, maxFiles: 2 }
  );
  assert(existsSync(`${artifactPath}.1`), "expected rotated JSONL artifact");
  assert(
    JSON.parse(readFileSync(`${artifactPath}.1`, "utf8").trim()).entry ===
      "first",
    "rotated JSONL artifact should preserve the previous entry"
  );
  routeCArtifacts.appendRouteCJsonlArtifact(
    artifactName,
    { entry: "oversized", pad: "c".repeat(1000) },
    { rotate: true, maxBytes: 512, maxFiles: 2 }
  );
  const latestLines = readFileSync(artifactPath, "utf8").trim().split("\n");
  const latestEntry = JSON.parse(latestLines[latestLines.length - 1]);
  assert(
    latestEntry.routec_jsonl_entry_truncated_for_artifact_cap === true &&
      latestEntry.raw_secret_material_exposed === false,
    "oversized JSONL entries should be replaced by capped metadata"
  );
  assert(
    readFileSync(artifactPath).length <= 512,
    "current JSONL artifact should stay within the hard byte cap"
  );
});

await setupThrough(26);
await testAsyncWithChatDiagnostics(
  "P39C Matrix transcript adapter preserves /session/messages and /session/transcript response shapes",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "p39c-matrix-transcript-read-session",
      agentId: "p39c-matrix-transcript-read-agent",
      sessionName: "P39C Matrix transcript read",
      provider: "claude",
    });
    await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "p39c-user-message",
      content: {
        msgtype: "m.text",
        body: "P39C user message",
        [TEST_OYSTERUN_SEMANTIC_NAMESPACE]: {
          semantic_type: "message.user",
          semantic_id: "p39c-user-semantic",
        },
      },
    });
    const assistant = getRequiredRouteCActor(binding, "assistant:claude");
    await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "p39c-assistant-message",
      senderMatrixUserId: assistant.matrix_user_id,
      senderActorKey: assistant.actor_key,
      content: {
        msgtype: "m.text",
        body: "P39C assistant message",
        [TEST_OYSTERUN_SEMANTIC_NAMESPACE]: {
          semantic_type: "message.assistant",
          semantic_id: "p39c-assistant-semantic",
        },
      },
    });

    const sync = readMatrixTranscriptMessagesAfter({
      binding,
      afterSeq: 0,
      limit: 10,
    });
    assert(sync.messages.length === 2, "expected two Matrix transcript rows");
    const expectedLatestSeq = Math.max(
      ...sync.messages.map((message) => message.seq)
    );
    assert(
      sync.sync.latest_seq === expectedLatestSeq,
      `expected latest Matrix seq ${expectedLatestSeq}, got ${sync.sync.latest_seq}`
    );
    assert(
      sync.sync.next_after_seq === expectedLatestSeq,
      "expected next_after_seq to follow Matrix stream seq"
    );
    assert(
      sync.matrix_transcript_read.host_db_transcript_product_truth === false,
      "Matrix transcript sync must not claim Host DB product truth"
    );

    const page = readMatrixTranscriptPage({ binding, limit: 1 });
    assert(page.messages.length === 1, "expected one paginated Matrix row");
    assert(
      page.messages[0].content === "P39C assistant message",
      "expected newest Matrix transcript row in page"
    );
    assert(page.page.has_more === true, "expected older Matrix rows");
    assert(
      page.matrix_transcript_read.routec_messages_checkpoint_proof
        .host_owned_matrix_sqlite_timeline_read === true,
      "expected Host-owned Matrix SQLite timeline proof (P066)"
    );

    const latest = readMatrixTranscriptLatestCommittedSeq({ binding });
    assert(
      latest.latest_committed_seq === expectedLatestSeq,
      `expected latest committed Matrix seq ${expectedLatestSeq}, got ${latest.latest_committed_seq}`
    );

    const recent = readMatrixTranscriptRecentTail({ binding, limit: 1 });
    assert(
      recent.messages.length === 1 &&
        recent.messages[0].content === "P39C assistant message",
      `expected one newest committed Matrix row, got ${JSON.stringify(
        recent.messages
      )}`
    );
    assert(
      recent.recent.oldest_returned_seq === expectedLatestSeq &&
        recent.recent.newest_returned_seq === expectedLatestSeq &&
        recent.recent.latest_committed_seq === expectedLatestSeq &&
        recent.recent.older_rows_exist === true &&
        recent.recent.chronological === true &&
        recent.recent.one_bounded_matrix_tail_read === true,
      `unexpected P107 recent tail metadata: ${JSON.stringify(recent.recent)}`
    );
  }
);

test("P112 removes transcript cleanup status route and preserves Matrix product truth markers", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  assert(
    !serverSource.includes('path === "/admin/transcript-cleanup/status"') &&
      !serverSource.includes("getTranscriptCleanupDryRunStatus"),
    "P112 server source must remove the legacy transcript cleanup status route"
  );
  assert(
    serverSource.includes("host_db_transcript_product_truth: false") &&
      serverSource.includes("matrix_commit_failure_unmasked: true") &&
      serverSource.includes("transcript_db_fallback_used: false"),
    "P112 must preserve Matrix product truth and nonfallback markers"
  );
});

await testAsyncWithChatDiagnostics(
  "P117 Route C Matrix /sync long-poll waits for current since and wakes on same-room batch commit",
  async () => {
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p117-long-poll-wake-session",
      agentId: "routec-p117-long-poll-wake-agent",
      provider: "debug-fixture",
    });
    const firstEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-p117-long-poll-initial",
      content: { msgtype: "m.text", body: "p117 stale since seed" },
    });
    const initialSync = await readRouteCMatrixStorageSync({ binding });
    const currentSeq =
      initialSync.body.routec_sync_checkpoint_proof.next_batch_seq;
    const staleSync = await readRouteCMatrixStorageSync({
      binding,
      since: routeCTestSyncToken(currentSeq - 1),
      timeout: 500,
    });
    const staleEvents =
      staleSync.body.rooms.join[binding.matrix_room_id].timeline.events;
    assert(
      staleSync.status === 200 &&
        staleSync.body.routec_sync_long_poll_proof?.reason === "stale_since" &&
        staleEvents.some((event) => event.event_id === firstEventId),
      `expected stale since to return immediately with existing event, got ${JSON.stringify(
        staleSync.body.routec_sync_long_poll_proof
      )}`
    );
    assert(
      getRouteCMatrixSyncLongPollDiagnostics().registered === 0,
      "stale since must not register a long-poll waiter"
    );

    const req = new EventEmitter();
    req.method = "GET";
    const pendingSync = readRouteCMatrixStorageSync({
      binding,
      since: routeCTestSyncToken(currentSeq),
      timeout: 500,
      req,
    });
    const pendingState = await routeCTestPromiseState(pendingSync, 15);
    assert(
      pendingState === "pending",
      `expected current since sync to remain pending, got ${pendingState}`
    );
    assert(
      getRouteCMatrixSyncLongPollDiagnostics().pending_waiter_count === 1,
      "expected one pending P117 sync waiter"
    );

    let secondEventId = null;
    const batchProof = await runRouteCMatrixStorageWriteBatch(async () => {
      secondEventId = await writeRouteCMatrixStorageMessage({
        binding,
        txnId: "routec-p117-long-poll-wake",
        content: { msgtype: "m.text", body: "p117 wake event" },
      });
      return { secondEventId };
    });
    assert(
      batchProof.durable_write_count === 1,
      `expected P117 wake event to flush durably, got ${JSON.stringify(
        batchProof
      )}`
    );
    const wokenSync = await pendingSync;
    const wokenEvents =
      wokenSync.body.rooms.join[binding.matrix_room_id].timeline.events;
    assert(
      wokenSync.status === 200 &&
        wokenSync.body.routec_sync_long_poll_proof?.reason === "event_commit" &&
        wokenEvents.some((event) => event.event_id === secondEventId) &&
        wokenSync.body.routec_sync_checkpoint_proof.next_batch_seq > currentSeq,
      `expected same-room event commit to wake pending sync, got ${JSON.stringify(
        wokenSync.body
      )}`
    );
    const diagnostics = getRouteCMatrixSyncLongPollDiagnostics();
    assert(
      diagnostics.woken === 1 &&
        diagnostics.pending_waiter_count === 0 &&
        diagnostics.cleaned === 1,
      `expected one woken and cleaned waiter, got ${JSON.stringify(diagnostics)}`
    );
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
  }
);

await testAsyncWithChatDiagnostics(
  "P145 Route C Matrix /sync coalesces duplicate active current-since requests and wakes both responses",
  async () => {
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p145-coalesce-wake-session",
      agentId: "routec-p145-coalesce-wake-agent",
      provider: "debug-fixture",
    });
    const currentSync = await readRouteCMatrixStorageSync({ binding, limit: 4 });
    const currentSeq =
      currentSync.body.routec_sync_checkpoint_proof.next_batch_seq;
    const ownerReq = new EventEmitter();
    ownerReq.method = "GET";
    ownerReq.complete = false;
    const coalescedReq = new EventEmitter();
    coalescedReq.method = "GET";
    coalescedReq.complete = false;
    const ownerSync = readRouteCMatrixStorageSync({
      binding,
      since: routeCTestSyncToken(currentSeq),
      timeout: 500,
      limit: 4,
      req: ownerReq,
    });
    const coalescedSync = readRouteCMatrixStorageSync({
      binding,
      since: routeCTestSyncToken(currentSeq),
      timeout: 500,
      limit: 4,
      req: coalescedReq,
    });
    assert(
      (await routeCTestPromiseState(ownerSync, 10)) === "pending" &&
        (await routeCTestPromiseState(coalescedSync, 10)) === "pending",
      "expected P145 owner and coalesced sync requests to remain pending"
    );
    const pendingDiagnostics = getRouteCMatrixSyncLongPollDiagnostics();
    assert(
      pendingDiagnostics.registered === 1 &&
        pendingDiagnostics.coalesced_registered === 1 &&
        pendingDiagnostics.pending_waiter_count === 1 &&
        pendingDiagnostics.pending_coalesced_request_count === 1 &&
        pendingDiagnostics.active_coalescing_group_count === 1 &&
        pendingDiagnostics.idle_long_poll_timeout_ms === 30000 &&
        pendingDiagnostics.active_coalesce_ms === 1000,
      `expected one owner waiter and one coalesced request, got ${JSON.stringify(
        pendingDiagnostics
      )}`
    );

    const eventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-p145-coalesce-wake",
      content: { msgtype: "m.text", body: "p145 coalesced wake event" },
    });
    const responses = await Promise.all([ownerSync, coalescedSync]);
    const proofs = responses.map(
      (entry) => entry.body.routec_sync_long_poll_proof
    );
    assert(
      responses.every((entry) => entry.status === 200) &&
        proofs.some((proof) => proof?.coalesced_request === false) &&
        proofs.some((proof) => proof?.coalesced_request === true) &&
        proofs.every((proof) => proof?.reason === "event_commit") &&
        responses.every((entry) =>
          entry.body.rooms.join[binding.matrix_room_id].timeline.events.some(
            (event) => event.event_id === eventId
          )
        ),
      `expected owner and coalesced responses to wake with the same event, got ${JSON.stringify(
        responses
      )}`
    );
    const diagnostics = getRouteCMatrixSyncLongPollDiagnostics();
    assert(
      diagnostics.woken === 1 &&
        diagnostics.coalesced_woken === 1 &&
        diagnostics.cleaned === 1 &&
        diagnostics.coalesced_cleaned === 1 &&
        diagnostics.pending_waiter_count === 0 &&
        diagnostics.pending_coalesced_request_count === 0,
      `expected P145 coalesced wake diagnostics, got ${JSON.stringify(
        diagnostics
      )}`
    );
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
  }
);

await testAsyncWithChatDiagnostics(
  "P145 Route C Matrix /sync coalesces small stale lag from the last served checkpoint",
  async () => {
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
    hostConfig.writeConfig({
      routec_matrix_sync_idle_long_poll_timeout_ms: 30000,
      routec_matrix_sync_active_coalesce_ms: 35,
    });
    try {
      const binding = ensureRouteCMatrixControlBinding({
        sessionId: "routec-p145-stale-lag-session",
        agentId: "routec-p145-stale-lag-agent",
        provider: "debug-fixture",
      });
      const baselineSync = await readRouteCMatrixStorageSync({
        binding,
        limit: 6,
      });
      const baselineSeq =
        baselineSync.body.routec_sync_checkpoint_proof.next_batch_seq;
      const firstEventId = await writeRouteCMatrixStorageMessage({
        binding,
        txnId: "routec-p145-stale-lag-first",
        content: { msgtype: "m.text", body: "p145 first stale lag event" },
      });
      const req = new EventEmitter();
      req.method = "GET";
      req.complete = false;
      const pendingSync = readRouteCMatrixStorageSync({
        binding,
        since: routeCTestSyncToken(baselineSeq),
        timeout: 500,
        limit: 6,
        req,
      });
      assert(
        (await routeCTestPromiseState(pendingSync, 10)) === "pending",
        "expected small stale lag sync to coalesce briefly before responding"
      );
      const pendingDiagnostics = getRouteCMatrixSyncLongPollDiagnostics();
      assert(
        pendingDiagnostics.small_stale_lag_registered === 1 &&
          pendingDiagnostics.pending_waiter_count === 1 &&
          pendingDiagnostics.pending_small_stale_lag_request_count === 1 &&
          pendingDiagnostics.active_coalesce_ms === 35,
        `expected small stale-lag coalescing diagnostics, got ${JSON.stringify(
          pendingDiagnostics
        )}`
      );
      const secondEventId = await writeRouteCMatrixStorageMessage({
        binding,
        txnId: "routec-p145-stale-lag-second",
        content: { msgtype: "m.text", body: "p145 second stale lag event" },
      });
      const staleLagSync = await pendingSync;
      const events =
        staleLagSync.body.rooms.join[binding.matrix_room_id].timeline.events;
      const eventIds = events.map((event) => event.event_id);
      assert(
        staleLagSync.status === 200 &&
          staleLagSync.body.routec_sync_long_poll_proof?.mode ===
            "active_coalesce" &&
          staleLagSync.body.routec_sync_long_poll_proof?.reason ===
            "event_commit" &&
          staleLagSync.body.routec_sync_long_poll_proof
            ?.small_stale_lag_coalescing === true &&
          eventIds.includes(firstEventId) &&
          eventIds.includes(secondEventId),
        `expected small stale-lag coalesced response with both events, got ${JSON.stringify(
          staleLagSync.body
        )}`
      );
      const diagnostics = getRouteCMatrixSyncLongPollDiagnostics();
      assert(
        diagnostics.small_stale_lag_woken === 1 &&
          diagnostics.small_stale_lag_cleaned === 1 &&
          diagnostics.pending_waiter_count === 0,
        `expected small stale-lag wake diagnostics, got ${JSON.stringify(
          diagnostics
        )}`
      );
      resetRouteCMatrixSyncLongPollDiagnosticsForTest();
    } finally {
      hostConfig.writeConfig({
        routec_matrix_sync_idle_long_poll_timeout_ms: 30000,
        routec_matrix_sync_active_coalesce_ms: 1000,
      });
    }
  }
);

await testAsyncWithChatDiagnostics(
  "P145 Route C Matrix /sync coalesced request close preserves the owner waiter",
  async () => {
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p145-coalesce-close-session",
      agentId: "routec-p145-coalesce-close-agent",
      provider: "debug-fixture",
    });
    const currentSync = await readRouteCMatrixStorageSync({ binding, limit: 5 });
    const currentSeq =
      currentSync.body.routec_sync_checkpoint_proof.next_batch_seq;
    const ownerReq = new EventEmitter();
    ownerReq.method = "GET";
    ownerReq.complete = false;
    const coalescedReq = new EventEmitter();
    coalescedReq.method = "GET";
    coalescedReq.complete = false;
    const ownerSync = readRouteCMatrixStorageSync({
      binding,
      since: routeCTestSyncToken(currentSeq),
      timeout: 500,
      limit: 5,
      req: ownerReq,
    });
    const coalescedSync = readRouteCMatrixStorageSync({
      binding,
      since: routeCTestSyncToken(currentSeq),
      timeout: 500,
      limit: 5,
      req: coalescedReq,
    });
    assert(
      (await routeCTestPromiseState(ownerSync, 10)) === "pending" &&
        (await routeCTestPromiseState(coalescedSync, 10)) === "pending",
      "expected P145 close test requests to remain pending before close"
    );
    coalescedReq.emit("close");
    const closedSync = await coalescedSync;
    assert(
      closedSync.status === 499 &&
        closedSync.body.routec_sync_long_poll_proof?.reason ===
          "request_close" &&
        closedSync.body.routec_sync_long_poll_proof?.coalesced_request === true,
      `expected coalesced close proof, got ${JSON.stringify(closedSync)}`
    );
    const afterCloseDiagnostics = getRouteCMatrixSyncLongPollDiagnostics();
    assert(
      afterCloseDiagnostics.pending_waiter_count === 1 &&
        afterCloseDiagnostics.pending_coalesced_request_count === 0 &&
        afterCloseDiagnostics.request_closed === 0 &&
        afterCloseDiagnostics.coalesced_request_closed === 1,
      `expected owner waiter to remain after coalesced close, got ${JSON.stringify(
        afterCloseDiagnostics
      )}`
    );

    const eventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-p145-coalesce-close-owner-wake",
      content: { msgtype: "m.text", body: "p145 owner wake after close" },
    });
    const ownerResponse = await ownerSync;
    assert(
      ownerResponse.status === 200 &&
        ownerResponse.body.routec_sync_long_poll_proof?.reason ===
          "event_commit" &&
        ownerResponse.body.routec_sync_long_poll_proof?.coalesced_request ===
          false &&
        ownerResponse.body.rooms.join[
          binding.matrix_room_id
        ].timeline.events.some((event) => event.event_id === eventId),
      `expected owner waiter to wake after coalesced close, got ${JSON.stringify(
        ownerResponse
      )}`
    );
    const diagnostics = getRouteCMatrixSyncLongPollDiagnostics();
    assert(
      diagnostics.woken === 1 &&
        diagnostics.coalesced_woken === 0 &&
        diagnostics.pending_waiter_count === 0 &&
        diagnostics.pending_coalesced_request_count === 0,
      `expected final P145 close diagnostics, got ${JSON.stringify(diagnostics)}`
    );
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
  }
);

await testAsyncWithChatDiagnostics(
  "P117 Route C Matrix /sync long-poll ignores unrelated rooms and returns timeout-empty incremental sync",
  async () => {
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p117-long-poll-timeout-session",
      agentId: "routec-p117-long-poll-timeout-agent",
      provider: "debug-fixture",
    });
    const unrelatedBinding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p117-long-poll-unrelated-session",
      agentId: "routec-p117-long-poll-unrelated-agent",
      provider: "debug-fixture",
    });
    const currentSync = await readRouteCMatrixStorageSync({ binding });
    const currentSeq =
      currentSync.body.routec_sync_checkpoint_proof.next_batch_seq;
    const req = new EventEmitter();
    req.method = "GET";
    const pendingSync = readRouteCMatrixStorageSync({
      binding,
      since: routeCTestSyncToken(currentSeq),
      timeout: 40,
      req,
    });
    assert(
      (await routeCTestPromiseState(pendingSync, 10)) === "pending",
      "expected P117 timeout test waiter to start pending"
    );
    await writeRouteCMatrixStorageMessage({
      binding: unrelatedBinding,
      txnId: "routec-p117-unrelated-wake-blocked",
      content: { msgtype: "m.text", body: "unrelated room must not wake" },
    });
    assert(
      (await routeCTestPromiseState(pendingSync, 10)) === "pending",
      "unrelated room commit must not wake pending sync"
    );
    const timedOutSync = await pendingSync;
    const timedOutEvents =
      timedOutSync.body.rooms.join[binding.matrix_room_id].timeline.events;
    assert(
      timedOutSync.status === 200 &&
        timedOutSync.body.routec_sync_long_poll_proof?.reason === "timeout" &&
        timedOutEvents.length === 0 &&
        timedOutSync.body.routec_sync_checkpoint_proof.next_batch_seq >
          currentSeq,
      `expected timeout-empty incremental sync with advanced next_batch, got ${JSON.stringify(
        timedOutSync.body
      )}`
    );
    const diagnostics = getRouteCMatrixSyncLongPollDiagnostics();
    assert(
      diagnostics.timed_out === 1 &&
        diagnostics.woken === 0 &&
        diagnostics.pending_waiter_count === 0,
      `expected one timed-out waiter and no wake, got ${JSON.stringify(
        diagnostics
      )}`
    );
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
  }
);

await testAsyncWithChatDiagnostics(
  "P117 Route C Matrix /sync long-poll request close cleans waiter and prevents later wake",
  async () => {
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p117-long-poll-close-session",
      agentId: "routec-p117-long-poll-close-agent",
      provider: "debug-fixture",
    });
    const currentSync = await readRouteCMatrixStorageSync({ binding });
    const currentSeq =
      currentSync.body.routec_sync_checkpoint_proof.next_batch_seq;
    const req = new EventEmitter();
    req.method = "GET";
    req.complete = false;
    const pendingSync = readRouteCMatrixStorageSync({
      binding,
      since: routeCTestSyncToken(currentSeq),
      timeout: 500,
      req,
    });
    assert(
      (await routeCTestPromiseState(pendingSync, 10)) === "pending",
      "expected P117 close test waiter to start pending"
    );
    req.emit("close");
    const closedSync = await pendingSync;
    assert(
      closedSync.status === 499 &&
        closedSync.body.routec_sync_long_poll_proof?.reason === "request_close",
      `expected request close to settle with cleanup proof, got ${JSON.stringify(
        closedSync
      )}`
    );
    await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-p117-close-after-cleanup",
      content: { msgtype: "m.text", body: "must not double-wake closed request" },
    });
    const diagnostics = getRouteCMatrixSyncLongPollDiagnostics();
    assert(
      diagnostics.request_closed === 1 &&
        diagnostics.woken === 0 &&
        diagnostics.pending_waiter_count === 0,
      `expected closed waiter cleanup without later wake, got ${JSON.stringify(
        diagnostics
      )}`
    );
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
  }
);

await testAsyncWithChatDiagnostics(
  "P117 Route C Matrix /sync long-poll enforces per-room waiter cap",
  async () => {
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p117-long-poll-cap-session",
      agentId: "routec-p117-long-poll-cap-agent",
      provider: "debug-fixture",
    });
    const currentSync = await readRouteCMatrixStorageSync({ binding });
    const currentSeq =
      currentSync.body.routec_sync_checkpoint_proof.next_batch_seq;
    const limit =
      getRouteCMatrixSyncLongPollDiagnostics().max_waiters_per_room;
    const pendingRequests = [];
    for (let index = 0; index < limit; index += 1) {
      const req = new EventEmitter();
      req.method = "GET";
      req.complete = false;
      pendingRequests.push({
        req,
        promise: readRouteCMatrixStorageSync({
          binding,
          since: routeCTestSyncToken(currentSeq),
          timeout: 500,
          limit: index + 1,
          req,
        }),
      });
    }
    assert(
      getRouteCMatrixSyncLongPollDiagnostics().pending_waiter_count === limit,
      "expected P117 cap test to fill waiter limit"
    );
    const capped = await readRouteCMatrixStorageSync({
      binding,
      since: routeCTestSyncToken(currentSeq),
      timeout: 500,
      limit: limit + 1,
      req: { method: "GET" },
    });
    assert(
      capped.status === 429 &&
        capped.body.errcode === "M_LIMIT_EXCEEDED" &&
        capped.body.routec_sync_long_poll_proof?.reason ===
          "waiter_cap_exceeded",
      `expected deterministic waiter cap response, got ${JSON.stringify(capped)}`
    );
    for (const pending of pendingRequests) {
      pending.req.emit("close");
    }
    const closed = await Promise.all(
      pendingRequests.map((pending) => pending.promise)
    );
    assert(
      closed.every((response) => response.status === 499),
      "expected capped waiter cleanup requests to settle as closed"
    );
    const diagnostics = getRouteCMatrixSyncLongPollDiagnostics();
    assert(
      diagnostics.cap_rejected === 1 &&
        diagnostics.request_closed === limit &&
        diagnostics.pending_waiter_count === 0,
      `expected cap rejection and closed cleanup, got ${JSON.stringify(
        diagnostics
      )}`
    );
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
  }
);

await testAsyncWithChatDiagnostics(
  "P132 Route C Matrix stale /sync catch-up is bounded and /messages backfills omitted history",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p132-stale-sync-budget-session",
      agentId: "routec-p132-stale-sync-budget-agent",
      provider: "debug-fixture",
    });
    const baselineSync = await readRouteCMatrixStorageSync({ binding, limit: 1 });
    const baselineNextSeq =
      baselineSync.body.routec_sync_checkpoint_proof.next_batch_seq;
    const eventIds = [];
    for (let index = 1; index <= 6; index += 1) {
      eventIds.push(
        await writeRouteCMatrixStorageMessage({
          binding,
          txnId: `routec-p132-stale-sync-budget-${index}`,
          content: {
            msgtype: "m.text",
            body: `p132 bounded stale sync event ${index}`,
          },
        })
      );
    }

    const staleSync = await readRouteCMatrixStorageSync({
      binding,
      since: routeCTestSyncToken(baselineNextSeq + 1),
      timeout: 500,
      limit: 2,
    });
    const room = staleSync.body.rooms.join[binding.matrix_room_id];
    const returnedIds = room.timeline.events.map((event) => event.event_id);
    assert(
      staleSync.status === 200 &&
        staleSync.body.routec_sync_long_poll_proof?.reason === "stale_since",
      `expected immediate stale sync, got ${JSON.stringify(staleSync.body)}`
    );
    assert(
      JSON.stringify(returnedIds) === JSON.stringify(eventIds.slice(-2)),
      `expected newest bounded stale sync events, got ${JSON.stringify(returnedIds)}`
    );
    assert(
      room.timeline.limited === true &&
        room.timeline.prev_batch === routeCTestSyncToken(baselineNextSeq + 4),
      `expected limited timeline with derived prev_batch, got ${JSON.stringify(
        room.timeline
      )}`
    );
    const budgetProof = staleSync.body.routec_sync_budget_proof;
    assert(
      budgetProof?.sync_budget_schema_version ===
        "routec.matrix_sync_budget_recovery.v1" &&
        budgetProof.sync_budget_mode === "stale_incremental_timeline_limit" &&
        budgetProof.timeline_limited === true &&
        budgetProof.count_limited === true &&
        budgetProof.has_more === true &&
        budgetProof.returned_event_count === 2 &&
        budgetProof.messages_gap_fill_from ===
          routeCTestSyncToken(baselineNextSeq + 4) &&
        budgetProof.full_tool_output_logged === false &&
        budgetProof.raw_secret_material_logged === false &&
        budgetProof.p131_projection_boundary_preserved === true &&
        budgetProof.p82_large_tool_spillover_boundary_preserved === true,
      `expected P132 safe budget proof, got ${JSON.stringify(budgetProof)}`
    );

    const messagesPath = `/_matrix/client/v3/rooms/${encodeURIComponent(
      binding.matrix_room_id
    )}/messages`;
    const messagesUrl = new URL(`http://routec.test${messagesPath}`);
    messagesUrl.searchParams.set("dir", "b");
    messagesUrl.searchParams.set("from", room.timeline.prev_batch);
    messagesUrl.searchParams.set("limit", "10");
    const messages = await handleRouteCMatrixStorageRequest({
      req: { method: "GET" },
      path: messagesPath,
      url: messagesUrl,
      body: null,
      binding,
    });
    const gapFillIds = messages.body.chunk.map((event) => event.event_id);
    assert(
      messages.status === 200 &&
        gapFillIds.includes(eventIds[1]) &&
        gapFillIds.includes(eventIds[3]) &&
        !gapFillIds.includes(eventIds[4]) &&
        messages.body.routec_messages_checkpoint_proof.requested_from ===
          routeCTestSyncToken(baselineNextSeq + 4),
      `expected /messages gap-fill from bounded prev_batch, got ${JSON.stringify(
        messages.body
      )}`
    );
  }
);

await testAsync(
  "Route C Host semantic writes commit actor-resolved Matrix senders",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-multi-actor-host-semantic-session",
      agentId: "routec-multi-actor-host-semantic-agent",
      provider: "claude",
    });
    const session = {
      id: binding.host_session_id,
      agentId: binding.host_agent_id,
      provider: "claude",
      sessionName: "Route C multi actor host semantic session",
    };
    const facade = createRouteCMatrixFacade({
      sessionManager: {
        getSession: (sessionId) => (sessionId === session.id ? session : null),
      },
    });
    const humanActor = getRouteCMatrixActorByKey(binding, "human");
    const assistantActor = getRouteCMatrixActorByKey(
      binding,
      "assistant:claude"
    );
    const providerControlActor = getRouteCMatrixActorByKey(
      binding,
      "control:claude"
    );
    const toolActor = getRouteCMatrixActorByKey(binding, "tool");
    assert(
      humanActor?.matrix_user_id === binding.matrix_user_id,
      "expected human actor binding"
    );
    assert(assistantActor?.matrix_user_id, "expected provider assistant actor");
    assert(
      providerControlActor?.matrix_user_id,
      "expected provider control actor"
    );
    assert(toolActor?.matrix_user_id, "expected tool actor");

    async function assertCommittedActorSender({
      label,
      result,
      expectedActor,
      expectedSemanticType,
    }) {
      assert(result.event_id, `${label}: expected committed Matrix event id`);
      assert(
        result.matrix_event_sender === expectedActor.matrix_user_id,
        `${label}: expected result sender ${expectedActor.matrix_user_id}, got ${result.matrix_event_sender}`
      );
      assert(
        result.matrix_event_sender_actor_key === expectedActor.actor_key,
        `${label}: expected result actor key ${expectedActor.actor_key}, got ${result.matrix_event_sender_actor_key}`
      );
      const event = await readRouteCMatrixStorageEvent({
        binding,
        eventId: result.event_id,
      });
      assert(
        event.sender === expectedActor.matrix_user_id,
        `${label}: expected committed sender ${expectedActor.matrix_user_id}, got ${event.sender}`
      );
      assert(
        event.sender !== humanActor.matrix_user_id,
        `${label}: expected Host semantic write not to commit as default human sender`
      );
      assert(
        event.unsigned.routec_matrix_actor_key === expectedActor.actor_key,
        `${label}: expected unsigned actor key ${expectedActor.actor_key}, got ${event.unsigned.routec_matrix_actor_key}`
      );
      const semanticPayload = event.content[TEST_OYSTERUN_SEMANTIC_NAMESPACE];
      assert(semanticPayload, `${label}: expected Oysterun semantic payload`);
      assert(
        semanticPayload.semantic_type === expectedSemanticType,
        `${label}: expected semantic type ${expectedSemanticType}, got ${semanticPayload.semantic_type}`
      );
      assert(
        semanticPayload.matrix_event_sender === expectedActor.matrix_user_id,
        `${label}: expected semantic proof sender ${expectedActor.matrix_user_id}, got ${semanticPayload.matrix_event_sender}`
      );
      assert(
        semanticPayload.matrix_sender_semantic_role_distinct === true,
        `${label}: expected semantic sender proof to distinguish Matrix sender from semantic role`
      );
      return { event, semanticPayload };
    }

    const providerResult = await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "message.assistant",
        text: "assistant semantic write uses provider actor sender",
        provider: "claude",
        provider_turn_id: "routec-provider-turn-actor-sender",
        routec_matrix_delivery: {
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
          source_user_event_id: "$routec_host_semantic_source_provider",
          provider_id: "claude",
          provider_turn_id: "routec-provider-turn-actor-sender",
          provider_runtime_event_index: 1,
        },
      },
    });
    assert(
      providerResult.status === "provider_semantic_matrix_event_committed",
      `unexpected provider status ${providerResult.status}`
    );
    await assertCommittedActorSender({
      label: "provider semantic write",
      result: providerResult,
      expectedActor: assistantActor,
      expectedSemanticType: "message.assistant",
    });

    const providerToolCallResult =
      await facade.writeProviderSemanticEventFromRuntime({
        event: {
          type: "tool.call",
          provider: "claude",
          name: "exec_command",
          call_id: "routec-provider-tool-call-actor-sender",
          input: {
            command: "pwd",
            cwd: "/tmp/oysterun-routec",
          },
          provider_turn_id: "routec-tool-turn-actor-sender",
          routec_matrix_delivery: {
            host_session_id: binding.host_session_id,
            matrix_room_id: binding.matrix_room_id,
            source_user_event_id: "$routec_host_semantic_source_tool_call",
            provider_id: "claude",
            provider_turn_id: "routec-tool-turn-actor-sender",
            provider_runtime_event_index: 1,
          },
        },
      });
    assert(
      providerToolCallResult.status ===
        "provider_semantic_matrix_event_committed",
      `unexpected provider tool status ${providerToolCallResult.status}`
    );
    const providerToolCallCommit = await assertCommittedActorSender({
      label: "provider tool semantic write",
      result: providerToolCallResult,
      expectedActor: toolActor,
      expectedSemanticType: "tool.call",
    });
    assert(
      providerToolCallCommit.semanticPayload.tool_name === "exec_command",
      "expected provider tool call semantic payload tool_name"
    );
    assert(
      providerToolCallCommit.semanticPayload.tool_call_id ===
        "routec-provider-tool-call-actor-sender",
      "expected provider tool call semantic payload call id"
    );
    assert(
      providerToolCallCommit.semanticPayload.tool_input.command === "pwd",
      "expected provider tool call semantic payload structured input"
    );

    const secondProviderToolCallResult =
      await facade.writeProviderSemanticEventFromRuntime({
        event: {
          type: "tool.call",
          provider: "claude",
          name: "exec_command",
          call_id: "routec-provider-tool-call-actor-sender-second",
          input: {
            command: "ls",
            cwd: "/tmp/oysterun-routec",
          },
          provider_turn_id: "routec-tool-turn-actor-sender",
          routec_matrix_delivery: {
            host_session_id: binding.host_session_id,
            matrix_room_id: binding.matrix_room_id,
            source_user_event_id: "$routec_host_semantic_source_tool_call",
            provider_id: "claude",
            provider_turn_id: "routec-tool-turn-actor-sender",
            provider_runtime_event_index: 2,
          },
        },
      });
    assert(
      secondProviderToolCallResult.status ===
        "provider_semantic_matrix_event_committed",
      `unexpected second provider tool status ${secondProviderToolCallResult.status}`
    );
    assert(
      secondProviderToolCallResult.semantic_id !==
        providerToolCallResult.semantic_id,
      "expected distinct provider tool.call semantic ids for distinct tool_call_id/tool_input values"
    );
    assert(
      secondProviderToolCallResult.event_id !== providerToolCallResult.event_id,
      "expected distinct provider tool.call Matrix events for distinct tool_call_id/tool_input values"
    );
    const secondProviderToolCallCommit = await assertCommittedActorSender({
      label: "second provider tool semantic write",
      result: secondProviderToolCallResult,
      expectedActor: toolActor,
      expectedSemanticType: "tool.call",
    });
    assert(
      secondProviderToolCallCommit.semanticPayload.tool_call_id ===
        "routec-provider-tool-call-actor-sender-second",
      "expected second provider tool call semantic payload call id"
    );
    assert(
      secondProviderToolCallCommit.semanticPayload.tool_input.command === "ls",
      "expected second provider tool call semantic payload structured input"
    );

    const mcpControlResult =
      await facade.writeProviderSemanticEventFromRuntime({
        event: {
          type: "control.request",
          subtype: "mcp_elicitation",
          request_id: "routec-provider-mcp-control-request",
          provider: "claude",
          provider_turn_id: "routec-mcp-turn-actor-sender",
          payload: {
            serverName: "plugin-installer",
            mode: "form",
            message: "Choose a plugin source",
            requestedSchema: {
              type: "object",
              properties: {
                source: { type: "string", enum: ["github", "local"] },
              },
              required: ["source"],
            },
            _meta: null,
          },
          routec_matrix_delivery: {
            host_session_id: binding.host_session_id,
            matrix_room_id: binding.matrix_room_id,
            source_user_event_id: "$routec_host_semantic_source_mcp_control",
            provider_id: "claude",
            provider_turn_id: "routec-mcp-turn-actor-sender",
            provider_runtime_event_index: 3,
          },
        },
      });
    assert(
      mcpControlResult.status === "provider_semantic_matrix_event_committed",
      `unexpected MCP control status ${mcpControlResult.status}`
    );
    const mcpControlCommit = await assertCommittedActorSender({
      label: "provider MCP control semantic write",
      result: mcpControlResult,
      expectedActor: providerControlActor,
      expectedSemanticType: "control.request",
    });
    assert(
      mcpControlCommit.event.content.body === "Choose a plugin source",
      "expected MCP question as Matrix fallback body"
    );
    assert(
      mcpControlCommit.semanticPayload.control_payload.requestedSchema.properties.source.enum[0] ===
        "github",
      "expected structured MCP form payload in committed Matrix event"
    );

    const controlResult = await facade.writeHostControlSemanticEvent({
      session,
      event: {
        type: "control.request",
        control_kind: "patch",
        request_id: "routec_host_semantic_control_request",
        body: "provider control request uses provider control actor sender",
        provider: "claude",
        provider_turn_id: "routec-control-turn-actor-sender",
        txn_id: "routec-host-semantic-control-request",
      },
    });
    assert(
      controlResult.status === "control_semantic_matrix_event_committed",
      `unexpected control status ${controlResult.status}`
    );
    await assertCommittedActorSender({
      label: "control semantic write",
      result: controlResult,
      expectedActor: providerControlActor,
      expectedSemanticType: "control.request",
    });

    const endpointResponse = await facade.handleSemanticEventWrite({
      res: {},
      claims: { _dashboardAuth: true },
      body: {
        session_id: binding.host_session_id,
        semantic_type: "tool.result",
        category: "tool.result",
        body: "semantic endpoint write uses tool actor sender",
        semantic_id: "routec_endpoint_tool_result_actor_sender",
        txn_id: "routec-host-semantic-endpoint-tool-result",
        tool_name: "exec_command",
        tool_call_id: "routec-endpoint-tool-call-1",
        tool_content: {
          stdout: "semantic endpoint tool result\n",
          stderr: "",
          exit_code: 0,
        },
        tool_is_error: false,
      },
      respond: (_res, status, body) => ({ status, body }),
    });
    assert(
      endpointResponse.status === 200,
      `expected endpoint status 200, got ${endpointResponse.status}`
    );
    const endpointToolCommit = await assertCommittedActorSender({
      label: "semantic endpoint write",
      result: endpointResponse.body,
      expectedActor: toolActor,
      expectedSemanticType: "tool.result",
    });
    assert(
      endpointToolCommit.semanticPayload.tool_name === "exec_command",
      "expected endpoint tool result semantic payload tool_name"
    );
    assert(
      endpointToolCommit.semanticPayload.tool_content.stdout ===
        "semantic endpoint tool result\n",
      "expected endpoint tool result semantic payload content"
    );
    assert(
      endpointToolCommit.semanticPayload.tool_is_error === false,
      "expected endpoint tool result semantic payload error flag"
    );
  }
);

await testAsync(
  "P49PostFix2 Host terminal semantic writer commits started/result Matrix events",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-terminal-semantic-writer-session",
      agentId: "routec-terminal-semantic-writer-agent",
      provider: "claude",
    });
    const { facade, session, providerDeliveries } =
      await createRouteCMatrixFacadeHarness({ binding, provider: "claude" });
    const hostActor = getRequiredRouteCActor(binding, "host");
    const execId = "routec-terminal-semantic-exec-1";
    const command = "printf terminal\\n";
    const cwd = "/tmp/oysterun-terminal";

    const started = await facade.writeHostTerminalSemanticEvent({
      session,
      event: {
        type: "shell.start",
        exec_id: execId,
        command,
        cwd,
        started_at: "2026-05-31T00:00:00.000Z",
        matrix_room_id: binding.matrix_room_id,
      },
    });
    assert(
      started.status === "terminal_semantic_matrix_event_committed",
      `unexpected terminal started status ${started.status}`
    );
    assert(
      started.semantic_matrix_event_committed === true && started.event_id,
      "expected terminal.command.started Matrix commit"
    );
    const startedEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: started.event_id,
    });
    const startedPayload =
      startedEvent.content[TEST_OYSTERUN_SEMANTIC_NAMESPACE];
    assert(
      startedEvent.sender === hostActor.matrix_user_id,
      `expected host actor sender, got ${startedEvent.sender}`
    );
    assert(
      startedPayload.semantic_type === "terminal.command.started",
      `expected terminal.command.started, got ${startedPayload.semantic_type}`
    );
    assert(
      startedPayload.terminal_exec_id === execId &&
        startedPayload.command === command &&
        startedPayload.cwd === cwd,
      "expected terminal started payload command identity"
    );
    assert(
      startedPayload.normal_message_user_sent === false &&
        startedPayload.provider_delivery_attempted === false &&
        startedPayload.browser_shell_execution === false &&
        startedPayload.host_db_transcript_product_truth === false,
      "terminal started payload must not claim message.user/provider/browser/transcript truth"
    );

    const result = await facade.writeHostTerminalSemanticEvent({
      session,
      event: {
        type: "shell.result",
        exec_id: execId,
        command,
        cwd,
        stdout: "terminal\n",
        stderr: "",
        exit_code: 0,
        duration_ms: 5,
        timed_out: false,
        interrupted: false,
        completed_at: "2026-05-31T00:00:01.000Z",
        matrix_room_id: binding.matrix_room_id,
      },
    });
    assert(
      result.status === "terminal_semantic_matrix_event_committed",
      `unexpected terminal result status ${result.status}`
    );
    assert(
      result.semantic_matrix_event_committed === true && result.event_id,
      "expected terminal.command.result Matrix commit"
    );
    const resultEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: result.event_id,
    });
    const resultPayload =
      resultEvent.content[TEST_OYSTERUN_SEMANTIC_NAMESPACE];
    assert(
      resultEvent.sender === hostActor.matrix_user_id,
      `expected result host actor sender, got ${resultEvent.sender}`
    );
    assert(
      resultPayload.semantic_type === "terminal.command.result",
      `expected terminal.command.result, got ${resultPayload.semantic_type}`
    );
    assert(
      resultPayload.stdout === "terminal\n" &&
        resultPayload.exit_code === 0 &&
        resultPayload.duration_ms === 5 &&
        resultPayload.timed_out === false &&
        resultPayload.interrupted === false,
      "expected terminal result payload completion fields"
    );
    assert(
      providerDeliveries.length === 0,
      "Host terminal semantic writes must not deliver provider events"
    );

    const mismatch = await facade.writeHostTerminalSemanticEvent({
      session,
      event: {
        type: "shell.start",
        exec_id: "routec-terminal-semantic-room-mismatch",
        command,
        cwd,
        matrix_room_id: "!wrong-terminal-room:oysterun.local",
      },
    });
    assert(
      mismatch.semantic_matrix_event_committed === false &&
        mismatch.status === "routec_terminal_semantic_room_mismatch",
      "terminal semantic writer must fail closed on room mismatch"
    );
  }
);

await testAsync(
  "Route C Matrix facade still maps valid message.thinking to thinking.reasoning",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p41-thinking-map-session",
      agentId: "routec-p41-thinking-map-agent",
      provider: "claude",
    });
    const { facade } = await createRouteCMatrixFacadeHarness({
      binding,
      provider: "claude",
    });
    const providerTurnId = "routec-p41-thinking-map-turn";
    const result = await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "message.thinking",
        provider: "claude",
        text: "visible thinking summary",
        provider_turn_id: providerTurnId,
        routec_matrix_delivery: {
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
          source_user_event_id: "$routec_p41_thinking_source",
          provider_id: "claude",
          provider_turn_id: providerTurnId,
          provider_runtime_event_index: 1,
        },
      },
    });

    assert(
      result.status === "provider_semantic_matrix_event_committed",
      `unexpected thinking semantic status ${result.status}`
    );
    const event = await readRouteCMatrixStorageEvent({
      binding,
      eventId: result.event_id,
    });
    assert(
      event.content.body === "visible thinking summary",
      `expected thinking body to be preserved, got ${event.content.body}`
    );
    assert(
      event.content[TEST_OYSTERUN_SEMANTIC_NAMESPACE].semantic_type ===
        "thinking.reasoning",
      "expected message.thinking runtime event to commit as thinking.reasoning"
    );
  }
);

await testAsync(
  "Route C Matrix facade flushes Claude streamed assistant deltas on successful provider completion",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-claude-streamed-assistant-delta-session",
      agentId: "routec-claude-streamed-assistant-delta-agent",
      provider: "claude",
    });
    const { facade } = await createRouteCMatrixFacadeHarness({
      binding,
      provider: "claude",
    });
    const providerTurnId = "routec-claude-streamed-assistant-delta-turn";
    const baseDelivery = {
      host_session_id: binding.host_session_id,
      matrix_room_id: binding.matrix_room_id,
      source_user_event_id: "$routec_claude_streamed_assistant_delta_source",
      provider_id: "claude",
      provider_turn_id: providerTurnId,
      provider_turn_id_kind: "provider_reported_turn_id",
      provider_runtime_event_index: null,
    };

    const firstDelta = await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "message.assistant",
        provider: "claude",
        text: "Hello ",
        delta: true,
        provider_turn_id: providerTurnId,
        routec_matrix_delivery: {
          ...baseDelivery,
          semantic_type: "message.assistant",
        },
      },
    });
    assert(
      firstDelta.status === "semantic_delta_buffered_until_successful_completion",
      `expected first delta to be buffered, got ${JSON.stringify(firstDelta)}`
    );
    assert(
      firstDelta.semantic_matrix_event_committed === false,
      "streamed delta chunks must not commit individual Matrix rows"
    );

    const secondDelta = await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "message.assistant",
        provider: "claude",
        text: "from Claude ACP.",
        delta: true,
        provider_turn_id: providerTurnId,
        routec_matrix_delivery: {
          ...baseDelivery,
          semantic_type: "message.assistant",
        },
      },
    });
    assert(
      secondDelta.delta_chunk_count === 2,
      `expected two buffered chunks, got ${JSON.stringify(secondDelta)}`
    );

    const completionResult = await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "turn.completed",
        provider: "claude",
        status: "completed",
        outputTokens: 76,
        provider_turn_id: providerTurnId,
        routec_matrix_delivery: {
          ...baseDelivery,
          semantic_type: "session_lifecycle",
        },
      },
    });
    assert(
      completionResult.status === "provider_semantic_matrix_event_committed" &&
        completionResult.semantic_type === "session_lifecycle",
      `expected completion lifecycle row, got ${JSON.stringify(completionResult)}`
    );
    const flushResult =
      completionResult.streamed_assistant_delta_flush_result;
    assert(
      flushResult?.status ===
        "streamed_assistant_delta_flushed_to_provider_semantic_matrix_event",
      `expected streamed delta flush result, got ${JSON.stringify(flushResult)}`
    );
    assert(
      flushResult.semantic_type === "message.assistant" &&
        flushResult.provider_runtime_event_index === 1,
      `expected one durable assistant semantic row at ordinal 1, got ${JSON.stringify(flushResult)}`
    );

    const assistantEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: flushResult.event_id,
    });
    const assistantPayload =
      assistantEvent.content[TEST_OYSTERUN_SEMANTIC_NAMESPACE];
    assert(
      assistantEvent.content.body === "Hello from Claude ACP.",
      `expected aggregated assistant body, got ${assistantEvent.content.body}`
    );
    assert(
      assistantPayload.semantic_type === "message.assistant",
      `expected assistant semantic payload, got ${JSON.stringify(assistantPayload)}`
    );
    assert(
      assistantPayload.provider_runtime_event_index === 1,
      "aggregated assistant row must carry a durable provider runtime ordinal"
    );
    assert(
      assistantPayload.semantic_contract ===
        "routec_claude_acp_streamed_assistant_delta_aggregate_v1",
      `expected streamed-delta semantic contract, got ${assistantPayload.semantic_contract}`
    );

    const completionEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: completionResult.event_id,
    });
    assert(
      completionEvent.content[TEST_OYSTERUN_SEMANTIC_NAMESPACE]
        .semantic_type === "session_lifecycle",
      "provider completion should still persist the session_lifecycle marker"
    );
    const timeline = await readRouteCMatrixStorageTimeline({ binding });
    const assistantRows = timeline.filter(
      (event) =>
        event.content?.[TEST_OYSTERUN_SEMANTIC_NAMESPACE]?.semantic_type ===
          "message.assistant" &&
        event.content.body === "Hello from Claude ACP."
    );
    assert(
      assistantRows.length === 1,
      `expected exactly one durable assistant aggregate row, got ${assistantRows.length}`
    );
  }
);

await testAsync(
  "Route C Matrix facade discards Claude streamed assistant deltas on failed provider completion",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-claude-failed-streamed-assistant-delta-session",
      agentId: "routec-claude-failed-streamed-assistant-delta-agent",
      provider: "claude",
    });
    const { facade } = await createRouteCMatrixFacadeHarness({
      binding,
      provider: "claude",
    });
    const providerTurnId = "routec-claude-failed-streamed-assistant-delta-turn";
    const baseDelivery = {
      host_session_id: binding.host_session_id,
      matrix_room_id: binding.matrix_room_id,
      source_user_event_id:
        "$routec_claude_failed_streamed_assistant_delta_source",
      provider_id: "claude",
      provider_turn_id: providerTurnId,
      provider_turn_id_kind: "provider_reported_turn_id",
      provider_runtime_event_index: null,
    };

    await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "message.assistant",
        provider: "claude",
        text: "this failed turn must not become durable",
        delta: true,
        provider_turn_id: providerTurnId,
        routec_matrix_delivery: {
          ...baseDelivery,
          semantic_type: "message.assistant",
        },
      },
    });

    const completionResult = await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "turn.completed",
        provider: "claude",
        status: "failed",
        provider_turn_id: providerTurnId,
        routec_matrix_delivery: {
          ...baseDelivery,
          semantic_type: "session_lifecycle",
        },
      },
    });
    const flushResult =
      completionResult.streamed_assistant_delta_flush_result;
    assert(
      flushResult?.status ===
        "streamed_assistant_delta_discarded_for_unsuccessful_completion",
      `expected failed turn to discard streamed assistant buffer, got ${JSON.stringify(flushResult)}`
    );
    assert(
      completionResult.status === "provider_semantic_matrix_event_committed" &&
        completionResult.semantic_type === "session_lifecycle",
      "failed provider completion should still persist a lifecycle marker"
    );

    const timeline = await readRouteCMatrixStorageTimeline({ binding });
    const assistantRows = timeline.filter(
      (event) =>
        event.content?.[TEST_OYSTERUN_SEMANTIC_NAMESPACE]?.semantic_type ===
        "message.assistant"
    );
    assert(
      assistantRows.length === 0,
      `failed streamed turn must not create durable assistant rows, got ${assistantRows.length}`
    );
  }
);

await testAsync(
  "Route C provider runtime semantic txn identity uses event ordinal, not content",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-provider-runtime-ordinal-session",
      agentId: "routec-provider-runtime-ordinal-agent",
      provider: "claude",
    });
    const session = {
      id: binding.host_session_id,
      agentId: binding.host_agent_id,
      provider: "claude",
      sessionName: "Route C provider runtime ordinal session",
    };
    const facade = createRouteCMatrixFacade({
      sessionManager: {
        getSession: (sessionId) => (sessionId === session.id ? session : null),
      },
    });
    const baseDelivery = {
      host_session_id: binding.host_session_id,
      matrix_room_id: binding.matrix_room_id,
      source_user_event_id: "$routec_provider_runtime_ordinal_source",
      provider_id: "claude",
      provider_turn_id: "routec-provider-runtime-ordinal-turn",
      provider_turn_id_kind: "provider_reported_turn_id",
    };

    const writeAssistant = (providerRuntimeEventIndex) =>
      facade.writeProviderSemanticEventFromRuntime({
        event: {
          type: "message.assistant",
          provider: "claude",
          text: "same assistant body should still be a separate runtime event",
          provider_turn_id: baseDelivery.provider_turn_id,
          routec_matrix_delivery: {
            ...baseDelivery,
            provider_runtime_event_index: providerRuntimeEventIndex,
          },
        },
      });

    const firstAssistant = await writeAssistant(1);
    const firstAssistantRetry = await writeAssistant(1);
    const secondAssistant = await writeAssistant(2);

    assert(
      firstAssistant.status === "provider_semantic_matrix_event_committed" &&
        secondAssistant.status === "provider_semantic_matrix_event_committed",
      "expected assistant semantic events to commit"
    );
    assert(
      firstAssistant.event_id === firstAssistantRetry.event_id &&
        firstAssistant.txn_id === firstAssistantRetry.txn_id,
      "same provider runtime event ordinal should reuse the same Matrix txn/event on retry"
    );
    assert(
      firstAssistant.event_id !== secondAssistant.event_id &&
        firstAssistant.txn_id !== secondAssistant.txn_id &&
        firstAssistant.semantic_id !== secondAssistant.semantic_id,
      "same assistant body with different provider_runtime_event_index must not collapse"
    );

    const firstAssistantEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: firstAssistant.event_id,
    });
    const secondAssistantEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: secondAssistant.event_id,
    });
    assert(
      firstAssistantEvent.content[TEST_OYSTERUN_SEMANTIC_NAMESPACE]
        .provider_runtime_event_index === 1 &&
        secondAssistantEvent.content[TEST_OYSTERUN_SEMANTIC_NAMESPACE]
          .provider_runtime_event_index === 2,
      "committed semantic payloads should preserve provider_runtime_event_index proof"
    );

    const writeToolResult = (providerRuntimeEventIndex) =>
      facade.writeProviderSemanticEventFromRuntime({
        event: {
          type: "tool.result",
          provider: "claude",
          name: "exec_command",
          call_id: "routec-provider-runtime-ordinal-tool-call",
          content: {
            stdout: "same stdout\n",
            stderr: "",
            exit_code: 0,
          },
          provider_turn_id: baseDelivery.provider_turn_id,
          routec_matrix_delivery: {
            ...baseDelivery,
            provider_runtime_event_index: providerRuntimeEventIndex,
          },
        },
      });

    const firstToolResult = await writeToolResult(3);
    const secondToolResult = await writeToolResult(4);
    assert(
      firstToolResult.status === "provider_semantic_matrix_event_committed" &&
        secondToolResult.status === "provider_semantic_matrix_event_committed",
      "expected tool semantic events to commit"
    );
    assert(
      firstToolResult.event_id !== secondToolResult.event_id &&
        firstToolResult.txn_id !== secondToolResult.txn_id,
      "same tool content with different provider_runtime_event_index must not collapse"
    );

    const missingIndexFailed = await facade
      .writeProviderSemanticEventFromRuntime({
        event: {
          type: "message.assistant",
          provider: "claude",
          text: "missing ordinal should fail",
          provider_turn_id: baseDelivery.provider_turn_id,
          routec_matrix_delivery: baseDelivery,
        },
      })
      .then(
        () => false,
        (err) =>
          /provider_runtime_event_index/.test(err.message || String(err))
      );
    assert(
      missingIndexFailed,
      "provider transcript semantic writes must fail fast without provider_runtime_event_index"
    );
  }
);

await testAsync(
  "Route C Matrix pinned events state PUT/GET hydrates through sync and unpin replacement",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-pinned-events-state-session",
      agentId: "routec-pinned-events-state-agent",
    });
    const { facade, accessToken } = await createRouteCMatrixFacadeHarness({
      binding,
    });
    const firstEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-pin-state-first",
      content: { msgtype: "m.text", body: "first pinnable message" },
    });
    const secondEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-pin-state-second",
      content: { msgtype: "m.text", body: "second pinnable message" },
    });
    const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
    const pinStatePath = `/_matrix/client/v3/rooms/${encodedRoomId}/state/m.room.pinned_events/`;

    const putResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "PUT",
      path: pinStatePath,
      body: { pinned: [firstEventId, secondEventId] },
    });
    assert(
      putResponse.status === 200,
      `expected pin PUT 200, got ${putResponse.status}`
    );
    assert(
      typeof putResponse.body.event_id === "string",
      "expected pin state Matrix event_id"
    );
    assert(
      putResponse.body.committed_transcript_truth === "matrix_room_state",
      "expected pin state to commit as Matrix room state"
    );
    assert(
      putResponse.body.routec_pinned_events_state_proof
        ?.host_db_only_pin_truth === false,
      "expected pin state proof to reject Host DB-only truth"
    );

    const getResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: pinStatePath,
    });
    assert(
      getResponse.status === 200,
      `expected pin GET 200, got ${getResponse.status}`
    );
    assert(
      JSON.stringify(getResponse.body.pinned) ===
        JSON.stringify([firstEventId, secondEventId]),
      `expected GET pinned list to match, got ${JSON.stringify(
        getResponse.body.pinned
      )}`
    );

    const syncResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: "/_matrix/client/v3/sync",
    });
    assert(
      syncResponse.status === 200,
      `expected sync 200, got ${syncResponse.status}`
    );
    const syncRoom = syncResponse.body.rooms.join[binding.matrix_room_id];
    assert(syncRoom, "expected pinned state sync to include bound room");
    const powerLevels = syncRoom.state.events.find(
      (event) => event.type === "m.room.power_levels"
    );
    assert(
      powerLevels,
      "expected Matrix-native power levels state for existing Pin UI authorization"
    );
    assert(
      powerLevels.content.events["m.room.pinned_events"] === 0,
      "expected m.room.pinned_events power level to authorize existing Pin UI without local override"
    );
    const pinnedState = syncRoom.state.events.find(
      (event) => event.type === "m.room.pinned_events"
    );
    assert(pinnedState, "expected pinned events state in sync hydration");
    assert(
      JSON.stringify(pinnedState.content.pinned) ===
        JSON.stringify([firstEventId, secondEventId]),
      `expected sync pinned list to match, got ${JSON.stringify(
        pinnedState.content.pinned
      )}`
    );

    const unpinResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "PUT",
      path: pinStatePath,
      body: { pinned: [secondEventId] },
    });
    assert(
      unpinResponse.status === 200,
      `expected unpin replacement PUT 200, got ${unpinResponse.status}`
    );
    assert(
      unpinResponse.body.event_id !== putResponse.body.event_id,
      "expected replacement state content to produce a new state event id"
    );
    const unpinGetResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: pinStatePath,
    });
    assert(
      unpinGetResponse.status === 200,
      `expected unpin GET 200, got ${unpinGetResponse.status}`
    );
    assert(
      JSON.stringify(unpinGetResponse.body.pinned) ===
        JSON.stringify([secondEventId]),
      `expected unpin replacement pinned list, got ${JSON.stringify(
        unpinGetResponse.body.pinned
      )}`
    );
    const timelineAfterPin = await readRouteCMatrixStorageTimeline({ binding });
    const timelineIds = timelineAfterPin.map((event) => event.event_id);
    assert(
      timelineIds.length === 2,
      `expected pin state not to mutate timeline, got ${timelineIds.length} events`
    );
    assert(
      timelineIds[0] === firstEventId,
      "expected first timeline event id unchanged"
    );
    assert(
      timelineIds[1] === secondEventId,
      "expected second timeline event id unchanged"
    );
  }
);

await testAsyncWithChatDiagnostics(
  "P161 Route C Matrix pinned events state write advances sync checkpoint and wakes current-since waiters",
  async () => {
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p161-pinned-events-sync-wake-session",
      agentId: "routec-p161-pinned-events-sync-wake-agent",
    });
    const { facade, accessToken } = await createRouteCMatrixFacadeHarness({
      binding,
    });
    const firstEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-p161-pin-wake-first",
      content: { msgtype: "m.text", body: "first P161 pinnable message" },
    });
    const secondEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-p161-pin-wake-second",
      content: { msgtype: "m.text", body: "second P161 pinnable message" },
    });
    const baselineSync = await readRouteCMatrixStorageSync({ binding });
    const baselineSeq =
      baselineSync.body.routec_sync_checkpoint_proof.next_batch_seq;
    const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
    const pinStatePath = `/_matrix/client/v3/rooms/${encodedRoomId}/state/m.room.pinned_events/`;

    const unchangedSync = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: `/_matrix/client/v3/sync?since=${encodeURIComponent(
        routeCTestSyncToken(baselineSeq)
      )}&timeout=1`,
    });
    const unchangedSyncRoom =
      unchangedSync.body.rooms.join[binding.matrix_room_id];
    assert(
      unchangedSync.status === 200 &&
        unchangedSync.body.routec_sync_long_poll_proof?.reason === "timeout" &&
        unchangedSyncRoom.timeline.events.length === 0 &&
        unchangedSyncRoom.state.events.length === 0,
      `expected unchanged incremental sync to omit repeated timeline and state bodies, got ${JSON.stringify(
        unchangedSync.body
      )}`
    );

    const pinReq = new EventEmitter();
    pinReq.complete = false;
    const pendingPinSync = routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: `/_matrix/client/v3/sync?since=${encodeURIComponent(
        routeCTestSyncToken(baselineSeq)
      )}&timeout=500`,
      req: pinReq,
    });
    assert(
      (await routeCTestPromiseState(pendingPinSync, 10)) === "pending",
      "expected pinned-state current-since sync to remain pending before state write"
    );

    const pinResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "PUT",
      path: pinStatePath,
      body: { pinned: [firstEventId, secondEventId] },
    });
    assert(
      pinResponse.status === 200,
      `expected P161 pin PUT 200, got ${pinResponse.status}`
    );
    const pinSync = await pendingPinSync;
    const pinSyncRoom = pinSync.body.rooms.join[binding.matrix_room_id];
    const pinState = pinSyncRoom.state.events.find(
      (event) => event.type === "m.room.pinned_events"
    );
    assert(
      pinSync.status === 200 &&
        pinSync.body.routec_sync_long_poll_proof?.reason === "event_commit" &&
        pinSync.body.routec_sync_checkpoint_proof.next_batch_seq > baselineSeq &&
        pinState &&
        JSON.stringify(pinState.content.pinned) ===
          JSON.stringify([firstEventId, secondEventId]) &&
        pinSyncRoom.timeline.events.length === 0,
      `expected pinned-state write to wake sync with updated state and no timeline event, got ${JSON.stringify(
        pinSync.body
      )}`
    );

    const unpinBaselineSeq =
      pinSync.body.routec_sync_checkpoint_proof.next_batch_seq;
    const unpinReq = new EventEmitter();
    unpinReq.complete = false;
    const pendingUnpinSync = routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: `/_matrix/client/v3/sync?since=${encodeURIComponent(
        routeCTestSyncToken(unpinBaselineSeq)
      )}&timeout=500`,
      req: unpinReq,
    });
    assert(
      (await routeCTestPromiseState(pendingUnpinSync, 10)) === "pending",
      "expected unpin current-since sync to remain pending before replacement state write"
    );

    const unpinResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "PUT",
      path: pinStatePath,
      body: { pinned: [secondEventId] },
    });
    assert(
      unpinResponse.status === 200,
      `expected P161 unpin PUT 200, got ${unpinResponse.status}`
    );
    const unpinSync = await pendingUnpinSync;
    const unpinSyncRoom = unpinSync.body.rooms.join[binding.matrix_room_id];
    const unpinState = unpinSyncRoom.state.events.find(
      (event) => event.type === "m.room.pinned_events"
    );
    assert(
      unpinSync.status === 200 &&
        unpinSync.body.routec_sync_long_poll_proof?.reason === "event_commit" &&
        unpinSync.body.routec_sync_checkpoint_proof.next_batch_seq >
          unpinBaselineSeq &&
        unpinState &&
        JSON.stringify(unpinState.content.pinned) ===
          JSON.stringify([secondEventId]) &&
        unpinSyncRoom.timeline.events.length === 0,
      `expected unpin replacement to wake sync with updated state and no timeline event, got ${JSON.stringify(
        unpinSync.body
      )}`
    );

    const timelineAfterPin = await readRouteCMatrixStorageTimeline({ binding });
    const timelineIds = timelineAfterPin.map((event) => event.event_id);
    assert(
      timelineIds.length === 2 &&
        timelineIds[0] === firstEventId &&
        timelineIds[1] === secondEventId,
      `expected P161 pin/unpin state writes not to create timeline events, got ${JSON.stringify(
        timelineIds
      )}`
    );
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
  }
);

await testAsync(
  "Route C Matrix pinned events facade rejects wrong bound room",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-pinned-events-wrong-room-session",
      agentId: "routec-pinned-events-wrong-room-agent",
    });
    const otherBinding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-pinned-events-wrong-room-other-session",
      agentId: "routec-pinned-events-wrong-room-other-agent",
    });
    const { facade, accessToken } = await createRouteCMatrixFacadeHarness({
      binding,
    });
    const eventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-pin-wrong-room-event",
      content: { msgtype: "m.text", body: "wrong room should not pin" },
    });
    const wrongRoomPath = `/_matrix/client/v3/rooms/${encodeURIComponent(
      otherBinding.matrix_room_id
    )}/state/m.room.pinned_events/`;
    const response = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "PUT",
      path: wrongRoomPath,
      body: { pinned: [eventId] },
    });
    assert(
      response.status === 403,
      `expected wrong-room pin PUT 403, got ${response.status}`
    );
    assert(
      response.body.errcode === "M_FORBIDDEN",
      `expected M_FORBIDDEN, got ${response.body.errcode}`
    );
    assert(
      response.body.endpoint_classification?.authorization ===
        "bound_room_mismatch",
      "expected facade bound-room mismatch proof"
    );
  }
);

await testAsync(
  "Route C Matrix pinned events validation fails closed",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-pinned-events-validation-session",
      agentId: "routec-pinned-events-validation-agent",
    });
    const otherBinding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-pinned-events-validation-other-session",
      agentId: "routec-pinned-events-validation-other-agent",
    });
    const { facade, accessToken } = await createRouteCMatrixFacadeHarness({
      binding,
    });
    const validEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-pin-validation-valid",
      content: { msgtype: "m.text", body: "valid pinnable event" },
    });
    const otherRoomEventId = await writeRouteCMatrixStorageMessage({
      binding: otherBinding,
      txnId: "routec-pin-validation-cross-room",
      content: { msgtype: "m.text", body: "cross room event" },
    });
    const unsupportedTypeEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-pin-validation-reaction",
      eventType: "m.reaction",
      content: {
        "m.relates_to": {
          rel_type: "m.annotation",
          event_id: validEventId,
          key: "ok",
        },
      },
    });
    const syncResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: "/_matrix/client/v3/sync",
    });
    assert(
      syncResponse.status === 200,
      `expected validation sync 200, got ${syncResponse.status}`
    );
    const syncRoom = syncResponse.body.rooms.join[binding.matrix_room_id];
    const roomNameStateEventId = syncRoom.state.events.find(
      (event) => event.type === "m.room.name"
    )?.event_id;
    assert(
      roomNameStateEventId,
      "expected room name state event id for state-event rejection case"
    );

    const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
    const pinStatePath = `/_matrix/client/v3/rooms/${encodedRoomId}/state/m.room.pinned_events/`;
    const cases = [
      ["missing pinned", {}],
      ["non-array pinned", { pinned: validEventId }],
      ["non-string pinned", { pinned: [42] }],
      ["empty pinned string", { pinned: [""] }],
      ["duplicate pinned id", { pinned: [validEventId, validEventId] }],
      ["missing timeline event", { pinned: ["$routec_missing_pin_event"] }],
      ["cross-room timeline event", { pinned: [otherRoomEventId] }],
      ["state event id", { pinned: [roomNameStateEventId] }],
      ["unsupported event type", { pinned: [unsupportedTypeEventId] }],
      ["unexpected extra content", { pinned: [validEventId], extra: true }],
    ];

    for (const [label, body] of cases) {
      const response = await routeCMatrixFacadeRequest({
        facade,
        accessToken,
        method: "PUT",
        path: pinStatePath,
        body,
      });
      assert(
        response.status === 400,
        `${label}: expected 400, got ${response.status}`
      );
      assert(
        response.body.errcode === "M_INVALID_PARAM",
        `${label}: expected M_INVALID_PARAM, got ${response.body.errcode}`
      );
    }

    const noStateGet = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: pinStatePath,
    });
    assert(
      noStateGet.status === 404,
      `expected no state to be persisted after rejected writes, got ${noStateGet.status}`
    );
  }
);

await testAsyncWithChatDiagnostics(
  "Route C Matrix body keyword search covers bound room body categories",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-search-categories-session",
      agentId: "routec-search-categories-agent",
    });
    const categoryBodies = [
      ["message.user", { msgtype: "m.text", body: "orchid message user body" }],
      [
        "message.assistant",
        buildRouteCMatrixSemanticSearchContent(
          "message.assistant",
          "orchid assistant body"
        ),
      ],
      [
        "tool.call",
        buildRouteCMatrixSemanticSearchContent(
          "tool.call",
          "orchid tool call body"
        ),
      ],
      [
        "tool.result",
        buildRouteCMatrixSemanticSearchContent(
          "tool.result",
          "orchid tool result body"
        ),
      ],
      [
        "status",
        buildRouteCMatrixSemanticSearchContent("status", "orchid status body"),
      ],
      [
        "control.request",
        buildRouteCMatrixSemanticSearchContent(
          "control.request",
          "orchid control request body"
        ),
      ],
      [
        "control.outcome",
        buildRouteCMatrixSemanticSearchContent(
          "control.outcome",
          "orchid control outcome body"
        ),
      ],
    ];
    for (const [category, content] of categoryBodies) {
      await writeRouteCMatrixStorageMessage({
        binding,
        txnId: `routec-search-category-${category}`,
        content,
      });
    }
    const response = await routeCMatrixBodyKeywordSearch({
      binding,
      searchTerm: "orchid",
      limit: 20,
      rooms: [binding.matrix_room_id],
    });
    assert(
      response.status === 200,
      `expected search status 200, got ${response.status}`
    );
    const roomEvents = response.body.search_categories.room_events;
    assert(
      roomEvents.results.length === TEST_ROUTEC_SEARCH_CATEGORIES.length,
      `expected ${TEST_ROUTEC_SEARCH_CATEGORIES.length} search results, got ${roomEvents.results.length}`
    );
    const resultBodies = new Set(
      roomEvents.results.map((entry) => entry.result.content.body)
    );
    for (const [_category, content] of categoryBodies) {
      assert(
        resultBodies.has(content.body),
        `expected search body ${content.body}`
      );
    }
    assert(
      roomEvents.results.every(
        (entry) => entry.result.room_id === binding.matrix_room_id
      ),
      "expected search results to stay within bound Matrix room"
    );
    const proof = roomEvents.routec_body_keyword_search_proof;
    for (const category of TEST_ROUTEC_SEARCH_CATEGORIES) {
      assert(
        proof.searched_categories.includes(category),
        `expected searched category ${category}`
      );
      assert(
        proof.matched_categories.includes(category),
        `expected matched category ${category}`
      );
    }
    assert(
      proof.bound_matrix_room_id === binding.matrix_room_id,
      "expected proof to bind search to token room"
    );
    assert(
      proof.product_local_transcript_replay_shortcut_used === false,
      "expected search to avoid local transcript replay shortcut"
    );
  }
);

await testAsyncWithChatDiagnostics(
  "Route C Matrix body keyword search stays bound and paginates without duplicate rows",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-search-pagination-session",
      agentId: "routec-search-pagination-agent",
    });
    const otherBinding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-search-other-session",
      agentId: "routec-search-other-agent",
    });
    for (const index of [1, 2, 3]) {
      await writeRouteCMatrixStorageMessage({
        binding,
        txnId: `routec-search-pagination-${index}`,
        content: { msgtype: "m.text", body: `violet bound message ${index}` },
      });
    }
    await writeRouteCMatrixStorageMessage({
      binding: otherBinding,
      txnId: "routec-search-pagination-other",
      content: { msgtype: "m.text", body: "violet other room message" },
    });

    const firstPage = await routeCMatrixBodyKeywordSearch({
      binding,
      searchTerm: "violet",
      limit: 2,
    });
    assert(
      firstPage.status === 200,
      `expected first search status 200, got ${firstPage.status}`
    );
    const firstRoomEvents = firstPage.body.search_categories.room_events;
    assert(
      firstRoomEvents.results.length === 2,
      `expected first page length 2, got ${firstRoomEvents.results.length}`
    );
    assert(
      typeof firstRoomEvents.next_batch === "string",
      "expected first page next_batch"
    );
    const firstIds = new Set(
      firstRoomEvents.results.map((entry) => entry.result.event_id)
    );
    assert(
      firstRoomEvents.results.every(
        (entry) => entry.result.room_id === binding.matrix_room_id
      ),
      "expected first page to stay within bound Matrix room"
    );

    const secondPage = await routeCMatrixBodyKeywordSearch({
      binding,
      searchTerm: "violet",
      limit: 2,
      nextBatch: firstRoomEvents.next_batch,
    });
    assert(
      secondPage.status === 200,
      `expected second search status 200, got ${secondPage.status}`
    );
    const secondResults = secondPage.body.search_categories.room_events.results;
    assert(
      secondResults.length === 1,
      `expected second page length 1, got ${secondResults.length}`
    );
    assert(
      !firstIds.has(secondResults[0].result.event_id),
      "expected pagination to avoid duplicate search rows"
    );
    assert(
      secondResults[0].result.room_id === binding.matrix_room_id,
      "expected second page to stay within bound Matrix room"
    );

    const excludedRoom = await routeCMatrixBodyKeywordSearch({
      binding,
      searchTerm: "violet",
      limit: 10,
      rooms: [otherBinding.matrix_room_id],
    });
    assert(
      excludedRoom.status === 200,
      `expected excluded room search status 200, got ${excludedRoom.status}`
    );
    const excludedRoomEvents = excludedRoom.body.search_categories.room_events;
    assert(
      excludedRoomEvents.results.length === 0,
      `expected excluded room search results 0, got ${excludedRoomEvents.results.length}`
    );
    assert(
      excludedRoomEvents.routec_body_keyword_search_proof
        .requested_room_filter_includes_bound_room === false,
      "expected proof that non-bound room filter did not include token room"
    );
  }
);

await setupThrough(27);
await testAsync(
  "P112 transcript cleanup status route removal preserves lower-level P39F guard code",
  async () => {
    const response = await fetchDashboardJson(
      routeTestServer.baseURL,
      "/admin/transcript-cleanup/status",
      routeTestToken
    );
    assert(
      response.status === 404,
      `expected removed cleanup status 404, got ${response.status}: ${JSON.stringify(
        response.body
      )}`
    );
    const candidateStore = transcriptStore.getTranscriptStore();
    const status = candidateStore.getTranscriptCleanupDryRunStatus();
    const plan = status.p39f_guarded_destructive_cleanup;
    assert(plan && typeof plan === "object", "expected P39F guard plan");
    assert(
      plan.implementation_only === true &&
        plan.cleanup_execution === false &&
        plan.mutation_enabled === false &&
        plan.mutation_performed === false &&
        plan.destructive_cleanup_ready_for_runtime_proof === false &&
        plan.dry_run_target_list_required_before_mutation === true,
      `unexpected P39F mutation guard ${JSON.stringify(plan)}`
    );
    assert(
      plan.hard_exclusion?.port === 9902 &&
        plan.hard_exclusion?.host_dir.endsWith(
          "/.oysterun-stacks/staging/host"
        ) &&
        plan.hard_exclusion?.reason ===
          "current live 9902 Host is staging stack",
      `unexpected hard exclusion ${JSON.stringify(plan.hard_exclusion)}`
    );
    assert(
      Array.isArray(plan.dry_run_target_list) &&
        (plan.target_list_blocked === true ||
          plan.dry_run_target_list.length === 4),
      `expected blocked test harness DB or four transcript table targets, got ${JSON.stringify(
        plan
      )}`
    );
    const expectedCounts = {
      chat_sessions: status.chat_sessions.count,
      chat_messages: status.chat_messages.count,
      chat_attachments: status.chat_attachments.count,
      legacy_transcript_migrations:
        status.legacy_transcript_migrations.count,
    };
    const targetTables = new Set();
    for (const target of plan.dry_run_target_list) {
      targetTables.add(target.table);
      assert(
        target.target_type === "sqlite_table_rows" &&
          target.dry_run_target_only === true &&
          target.mutation_enabled === false &&
          target.requires_owner_runtime_proof === true,
        `unexpected dry-run target ${JSON.stringify(target)}`
      );
      assert(
        Object.prototype.hasOwnProperty.call(expectedCounts, target.table),
        `unexpected target table ${target.table}`
      );
      assert(
        target.candidate_count === expectedCounts[target.table],
        `expected ${target.table} count ${
          expectedCounts[target.table]
        }, got ${target.candidate_count}`
      );
      assert(
        !target.host_db_path.includes("/.oysterun-stacks/staging/host") &&
          !target.host_db_path.includes("/matrix/") &&
          !target.host_db_path.includes("/uploads/") &&
          !target.host_db_path.includes("/media/") &&
          !target.host_db_path.toLowerCase().includes("backup") &&
          !target.host_db_path.toLowerCase().includes("quarantine"),
        `target path must exclude staging/matrix/media/backup/quarantine: ${target.host_db_path}`
      );
    }
    if (plan.target_list_blocked) {
      assert(
        plan.dry_run_target_list.length === 0 &&
          plan.guard_state?.blocked_reasons?.includes(
            "owner_unapproved_db_path"
          ),
        `expected unapproved harness DB to fail closed, got ${JSON.stringify(
          plan
        )}`
      );
    } else {
      for (const table of Object.keys(expectedCounts)) {
        assert(targetTables.has(table), `missing target table ${table}`);
      }
    }
    const excludedTypes = new Set(
      (plan.excluded_targets || []).map((entry) => entry.target_type)
    );
    for (const type of [
      "host_config_dir",
      "active_9902_db_process_config_origin",
      "backup_or_quarantine_databases",
      "matrix_databases",
      "uploads_media_files",
      "non_chat_host_tables",
    ]) {
      assert(excludedTypes.has(type), `missing excluded target ${type}`);
    }
    const nonChat = (plan.excluded_targets || []).find(
      (entry) => entry.target_type === "non_chat_host_tables"
    );
    assert(
      nonChat?.excluded === true &&
        nonChat.tables.includes("host_app_users") &&
        nonChat.tables.includes("host_capability_grants") &&
        nonChat.tables.includes("mail_items") &&
        nonChat.tables.includes("schedules") &&
        nonChat.tables.includes("session_name_counters"),
      `expected non-chat table exclusions, got ${JSON.stringify(nonChat)}`
    );
  }
);

await testAsync(
  "P39F guard allows Owner-approved transcripts.db and blocks staging or backup candidates",
  async () => {
    const assertCandidateAllowed = (dbPath, expectedTargetLabel) => {
      mkdirSync(dirname(dbPath), { recursive: true });
      const candidateStore = new transcriptStore.TranscriptStore({
        logger: console,
        dbPath,
      });
      try {
        candidateStore.initialize();
        const status = candidateStore.getTranscriptCleanupDryRunStatus();
        const plan = status.p39f_guarded_destructive_cleanup;
        assert(plan && typeof plan === "object", "expected P39F plan");
        assert(
          plan.target_list_blocked === false &&
            plan.blocked_reason_if_unsafe === null,
          `expected allowed candidate ${dbPath}, got ${JSON.stringify(plan)}`
        );
        assert(
          plan.guard_state?.owner_approved_target?.target_label ===
            expectedTargetLabel,
          `unexpected owner target ${JSON.stringify(
            plan.guard_state?.owner_approved_target
          )}`
        );
        assert(
          !plan.guard_state.blocked_reasons.includes(
            "owner_unapproved_db_path"
          ) &&
            !plan.guard_state.blocked_reasons.includes(
              "non_primary_host_db_path"
            ),
          `Owner-approved candidate was blocked by path name: ${JSON.stringify(
            plan.guard_state.blocked_reasons
          )}`
        );
        assert(
          plan.dry_run_target_list.length === 4,
          `expected four dry-run targets for ${dbPath}`
        );
        for (const target of plan.dry_run_target_list) {
          assert(
            target.dry_run_target_only === true &&
              target.mutation_enabled === false &&
              target.requires_owner_runtime_proof === true &&
              target.owner_approved_target_label === expectedTargetLabel,
            `unexpected target flags ${JSON.stringify(target)}`
          );
        }
      } finally {
        if (candidateStore.db) candidateStore.db.close();
      }
    };

    assertCandidateAllowed(
      join(tempHomeDir, ".oysterun", "transcripts.db"),
      "legacy_default_transcripts_db"
    );
    assertCandidateAllowed(
      join(tempHomeDir, ".oysterun-stacks", "beta", "host", "oysterun.sqlite"),
      "beta_host_oysterun_sqlite"
    );

    const assertCandidateBlocked = (dbPath, expectedReasons) => {
      mkdirSync(dirname(dbPath), { recursive: true });
      const candidateStore = new transcriptStore.TranscriptStore({
        logger: console,
        dbPath,
      });
      try {
        candidateStore.initialize();
        const status = candidateStore.getTranscriptCleanupDryRunStatus();
        const plan = status.p39f_guarded_destructive_cleanup;
        assert(
          plan.target_list_blocked === true &&
            plan.dry_run_target_list.length === 0,
          `expected blocked candidate ${dbPath}, got ${JSON.stringify(plan)}`
        );
        for (const reason of expectedReasons) {
          assert(
            plan.guard_state.blocked_reasons.includes(reason),
            `expected blocked reason ${reason}, got ${JSON.stringify(
              plan.guard_state.blocked_reasons
            )}`
          );
        }
      } finally {
        if (candidateStore.db) candidateStore.db.close();
      }
    };

    assertCandidateBlocked(
      join(tempHomeDir, ".oysterun-stacks", "staging", "host", "transcripts.db"),
      ["do_not_clean_staging_host_db_path"]
    );
    assertCandidateBlocked(
      join(
        tempHomeDir,
        ".oysterun-stacks",
        "beta",
        "host",
        "session-reset-backups",
        "20260526_224252",
        "oysterun.sqlite"
      ),
      [
        "owner_excluded_without_separate_approval",
        "backup_or_quarantine_db_path_excluded",
      ]
    );
    assertCandidateBlocked(
      join(
        tempHomeDir,
        ".oysterun-stacks",
        "test_w6",
        "host",
        "quarantine_20260523T015357Z_routec_292_obsolete_dbs",
        "transcripts.db"
      ),
      [
        "owner_excluded_without_separate_approval",
        "backup_or_quarantine_db_path_excluded",
      ]
    );
  }
);

await setupThrough(29);
await testAsync(
  "P60 _1021 bound Route C /session/send commits user Matrix event and dispatches provider with delivery context",
  async () => {
    hostConfig.writeConfig({
      claude_command: "claude",
    });
    const startResponse = await fetch(`${routeTestServer.baseURL}/session/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        buildRouteTestProductSessionSetupBody({
          agent_id: "route-agent-a",
          agent_folder: routeAgentFolderA,
          provider: "claude",
          session_name: "p60-1021-clean-chat-matrix-first",
          reasoning_effort: "high",
        })
      ),
    });
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected claude start 200, got ${startResponse.status}: ${JSON.stringify(
        started
      )}`
    );

    try {
      const bootstrapResponse = await fetch(
        `${routeTestServer.baseURL}/routec/matrix/bootstrap`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: started.session_id,
          }),
        }
      );
      const bootstrap = await bootstrapResponse.json();
      assert(
        bootstrapResponse.status === 200,
        `expected Matrix bootstrap 200, got ${
          bootstrapResponse.status
        }: ${JSON.stringify(bootstrap)}`
      );
      const binding = getRouteCMatrixRoomBinding(started.session_id);
      assert(binding, "expected Route C Matrix binding after bootstrap");

      const clientMessageId = "p60-1021-clean-chat-client-message";
      const promptText = "P60 _1021 clean chat Matrix-first prompt";
      const sendResponse = await fetch(`${routeTestServer.baseURL}/session/send`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          text: promptText,
          nickname: "Owner",
          client_message_id: clientMessageId,
        }),
      });
      const sendBody = await sendResponse.json();
      assert(
        sendResponse.status === 200,
        `expected Matrix-first send 200, got ${
          sendResponse.status
        }: ${JSON.stringify(sendBody)}`
      );
      assert(
        sendBody.matrix_first_session_send === true &&
          sendBody.routec_matrix_user_event?.semantic_matrix_event_committed ===
            true &&
          typeof sendBody.routec_matrix_user_event.event_id === "string" &&
          sendBody.routec_matrix_user_event.event_id.length > 0,
        `expected committed Route C user event proof, got ${JSON.stringify(
          sendBody
        )}`
      );
      assert(
        sendBody.routec_matrix_user_event.txn_id === clientMessageId,
        `expected client_message_id to be Matrix txn id, got ${sendBody.routec_matrix_user_event.txn_id}`
      );
      assert(
        sendBody.provider_delivery?.delivered === true &&
          sendBody.provider_delivery.message_id === sendBody.message_id,
        `expected provider delivery proof with outbox message id, got ${JSON.stringify(
          sendBody.provider_delivery
        )}`
      );
      assert(
        sendBody.routec_matrix_delivery?.source_user_event_id ===
          sendBody.routec_matrix_user_event.event_id,
        "provider delivery context must reference the committed human Matrix event"
      );
      assert(
        sendBody.routec_matrix_delivery?.matrix_room_id === binding.matrix_room_id &&
          sendBody.routec_matrix_delivery.provider_delivery_attempted === true,
        `expected non-null Route C delivery context, got ${JSON.stringify(
          sendBody.routec_matrix_delivery
        )}`
      );
      assert(
        sendBody.routec_matrix_delivery?.provider_delivery_idempotency_key ===
          clientMessageId &&
          sendBody.provider_delivery?.provider_delivery_duplicate_prevented === false,
        `expected first send to carry idempotency key without duplicate prevention, got ${JSON.stringify(
          sendBody.provider_delivery
        )}`
      );

      const duplicateSendResponse = await fetch(`${routeTestServer.baseURL}/session/send`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          text: promptText,
          nickname: "Owner",
          client_message_id: clientMessageId,
        }),
      });
      const duplicateSendBody = await duplicateSendResponse.json();
      assert(
        duplicateSendResponse.status === 200,
        `expected duplicate Matrix-first send 200, got ${
          duplicateSendResponse.status
        }: ${JSON.stringify(duplicateSendBody)}`
      );
      assert(
        duplicateSendBody.status === "duplicate" &&
          duplicateSendBody.message_id === sendBody.message_id &&
          duplicateSendBody.provider_delivery?.provider_delivery_duplicate_prevented ===
            true &&
          duplicateSendBody.provider_delivery?.provider_delivery_idempotency_key ===
            clientMessageId,
        `expected stable client request id to dedupe provider delivery, got ${JSON.stringify(
          duplicateSendBody.provider_delivery
        )}`
      );

      const assistantText = `fake-claude-response: [Owner]: ${promptText}`;
      const transcriptSync = await waitForCondition(
        "P60 _1021 Matrix user and assistant transcript rows",
        async () => {
          // Read through the child Host that owns this room's storage.
          const response = await fetch(
            `${routeTestServer.baseURL}/session/messages?session_id=${encodeURIComponent(started.session_id)}&after_seq=0&limit=20`,
            { headers: { Authorization: `Bearer ${routeTestToken}` } }
          );
          const sync = await response.json();
          assert(response.status === 200, JSON.stringify(sync));
          const userRow = sync.messages.find(
            (message) =>
              message.role === "user" &&
              message.content === promptText &&
              message.message_id === sendBody.routec_matrix_user_event.event_id
          );
          const assistantRow = sync.messages.find(
            (message) =>
              message.role === "assistant" &&
              message.semantic_type === "message.assistant" &&
              message.content === assistantText &&
              typeof message.message_id === "string" &&
              message.message_id.length > 0
          );
          return userRow && assistantRow ? { sync, userRow, assistantRow } : null;
        },
        8000
      );

      const snapshotResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/session/snapshot?session_id=${encodeURIComponent(started.session_id)}`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const snapshotBody = await snapshotResponse.json();
      assert(
        snapshotResponse.status === 200,
        `expected snapshot 200, got ${snapshotResponse.status}: ${JSON.stringify(
          snapshotBody
        )}`
      );
      assertMatrixProductTranscriptContract(snapshotBody);
      assert(
        snapshotBody.latest_committed_seq >= transcriptSync.assistantRow.seq,
        `expected latest committed seq to include assistant row ${transcriptSync.assistantRow.seq}, got ${snapshotBody.latest_committed_seq}`
      );

      const messagesResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/session/messages?session_id=${encodeURIComponent(
          started.session_id
        )}&agent_id=${encodeURIComponent("route-agent-a")}&after_seq=0&limit=20`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const messagesBody = await messagesResponse.json();
      assert(
        messagesResponse.status === 200,
        `expected messages 200, got ${messagesResponse.status}: ${JSON.stringify(
          messagesBody
        )}`
      );
      assertMatrixProductTranscriptContract(messagesBody);
      assert(
        messagesBody.messages.some(
          (message) => message.role === "user" && message.content === promptText
        ) &&
          messagesBody.messages.some(
            (message) =>
              message.role === "assistant" &&
              message.content === assistantText &&
              typeof message.message_id === "string" &&
              message.message_id.length > 0
          ),
        `expected /session/messages to expose user and assistant rows, got ${JSON.stringify(
          messagesBody.messages
        )}`
      );

      const transcriptResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/session/transcript?session_id=${encodeURIComponent(
          started.session_id
        )}&agent_id=${encodeURIComponent("route-agent-a")}&limit=20`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const transcriptBody = await transcriptResponse.json();
      assert(
        transcriptResponse.status === 200,
        `expected transcript 200, got ${
          transcriptResponse.status
        }: ${JSON.stringify(transcriptBody)}`
      );
      assertMatrixProductTranscriptContract(transcriptBody);
      assert(
        transcriptBody.messages.some(
          (message) => message.role === "user" && message.content === promptText
        ) &&
          transcriptBody.messages.some(
            (message) =>
              message.role === "assistant" &&
              message.content === assistantText &&
              typeof message.message_id === "string" &&
              message.message_id.length > 0
          ),
        `expected /session/transcript to expose user and assistant rows, got ${JSON.stringify(
          transcriptBody.messages
        )}`
      );
    } finally {
      await fetch(`${routeTestServer.baseURL}/session/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
        }),
      });
    }
  }
);

test("P49PostFix2 Matrix terminal command durability source is fail-closed and non-provider", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  const matrixWriterSource = readFileSync(
    join(__dirname, "matrix-event-writer.mjs"),
    "utf8"
  );
  const matrixFacadeSource = readFileSync(
    join(__dirname, "matrix-facade.mjs"),
    "utf8"
  );
  const matrixBindingSource = readFileSync(
    join(__dirname, "matrix-room-binding.mjs"),
    "utf8"
  );
  const hostClientSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf8"
  );
  const semanticRendererSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx"),
    "utf8"
  );
  const proofFieldsSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunProofFields.ts"),
    "utf8"
  );
  const roomInputSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/app/features/room/RoomInput.tsx"),
    "utf8"
  );

  const terminalRouteStart = serverSource.indexOf('path === "/session/terminal-command"');
  const terminalRouteEnd = serverSource.indexOf("// ── POST /session/stop", terminalRouteStart);
  assert(
    terminalRouteStart >= 0 && terminalRouteEnd > terminalRouteStart,
    "expected bounded /session/terminal-command source slice"
  );
  const terminalRouteSource = serverSource.slice(terminalRouteStart, terminalRouteEnd);
  const startCommitIndex = terminalRouteSource.indexOf(
    "requireRouteCTerminalCommandStartedSemanticCommit"
  );
  const runShellIndex = terminalRouteSource.indexOf(
    "runShellCommand(session.id, command, cwd"
  );
  assert(
    startCommitIndex >= 0 && runShellIndex > startCommitIndex,
    "terminal route must require Matrix terminal.command.started commit before runShellCommand"
  );
  assert(
    terminalRouteSource.includes("terminal_command_started_semantic_type") &&
      terminalRouteSource.includes("terminal.command.started") &&
      terminalRouteSource.includes("terminal_command_result_matrix_event_required: true") &&
      terminalRouteSource.includes("terminal.command.started/terminal.command.result") &&
      terminalRouteSource.includes("provider_delivery_attempted: false") &&
      terminalRouteSource.includes("transcript_db_fallback_used: false") &&
      terminalRouteSource.includes("host_db_transcript_product_truth: false"),
    "terminal route must expose Matrix-backed semantic durability and nonfallback markers"
  );
  assert(
    !terminalRouteSource.includes("message.user") &&
      !terminalRouteSource.includes("deliverRouteCMatrixUserEventToProvider"),
    "terminal route must not create normal Matrix user messages or provider delivery"
  );
  const runShellStart = serverSource.indexOf("function runShellCommand(");
  const runShellEnd = serverSource.indexOf(
    "// ── Cloud Session State Reporter",
    runShellStart
  );
  const runShellSource = serverSource.slice(runShellStart, runShellEnd);
  assert(
    runShellSource.includes("writeRouteCTerminalCommandSemanticEvent") &&
      runShellSource.includes("terminal_command_result_semantic_matrix_event_committed") &&
      runShellSource.includes("transcript_db_fallback_used = false") &&
      runShellSource.indexOf("writeRouteCTerminalCommandSemanticEvent") <
        runShellSource.indexOf("broadcast(sessionId, resultEvent)"),
    "runShellCommand must attempt terminal.command.result Matrix commit before result broadcast"
  );

  for (const source of [matrixWriterSource, matrixFacadeSource, matrixBindingSource]) {
    assert(
      source.includes("terminal.command.started") &&
        source.includes("terminal.command.result"),
      "Matrix terminal semantic types must be wired through writer/facade/binding"
    );
  }
  assert(
    matrixWriterSource.includes('if (semanticType === "terminal.command.started") return "always"') &&
      matrixWriterSource.includes('if (semanticType === "terminal.command.result") return "always"') &&
      matrixWriterSource.includes("normal_message_user_sent") &&
      matrixWriterSource.includes("provider_delivery_attempted") &&
      matrixWriterSource.includes("host_db_transcript_product_truth"),
    "Matrix event writer must preserve terminal payload durability and non-provider fields"
  );
  assert(
    matrixFacadeSource.includes("writeHostTerminalSemanticEvent") &&
      matrixFacadeSource.includes("routec_terminal_command_matrix_durability") &&
      matrixFacadeSource.includes("routec_terminal_semantic_room_mismatch") &&
      matrixFacadeSource.includes("provider_delivery_attempted: false"),
    "Matrix facade must expose terminal semantic writer with fail-closed room proof"
  );
  assert(
    hostClientSource.includes("runOysterunHostTerminalCommand") &&
      hostClientSource.includes("terminal_command_started_semantic_matrix_event_committed") &&
      hostClientSource.includes("terminal_command_result_matrix_event_required") &&
      hostClientSource.includes("terminal.command.started/terminal.command.result") &&
      !hostClientSource.includes("expected_host_shell_event_truth"),
    "web-chat terminal client must require Matrix semantic truth instead of Host shell transcript truth"
  );
  assert(
    semanticRendererSource.includes("TERMINAL_SEMANTIC_TYPES") &&
      semanticRendererSource.includes("OysterunTerminalSemanticBox") &&
      semanticRendererSource.includes("oysterun-routec-terminal-semantic-message-box") &&
      semanticRendererSource.includes("matrix-terminal-command") &&
      proofFieldsSource.includes("data-oysterun-terminal-exec-id"),
    "web-chat must render/reload terminal semantic rows with terminal proof attributes"
  );

  const bangBangIndex = roomInputSource.indexOf(
    "isOysterunBangBangInterruptCommand(plainText)"
  );
  const bareBangIndex = roomInputSource.indexOf("plainText === '!'");
  const terminalIndex = roomInputSource.indexOf(
    "getOysterunSingleBangTerminalCommand(plainText)"
  );
  assert(
    bangBangIndex > 0 &&
      bareBangIndex > bangBangIndex &&
      terminalIndex > bareBangIndex,
    "single-bang terminal command must preserve !! precedence and bare ! no-op ordering"
  );
});

supersededTest("P154 clean session focus loads route through Matrix context and suppress bottom follow", "P017");

await setupThrough(31);
test("P154 Matrix facade advertises Host-owned context endpoint support", () => {
  const facadeSource = readFileSync(
    join(__dirname, "matrix-facade.mjs"),
    "utf-8"
  );
  const storageSource = readFileSync(
    join(__dirname, "routec-matrix-storage-adapter.mjs"),
    "utf-8"
  );
  assert(
    facadeSource.includes(
      '"GET /_matrix/client/v3/rooms/:roomId/context/:eventId"'
    ) &&
      facadeSource.includes(
        'return "GET /_matrix/client/v3/rooms/:roomId/context/:eventId"'
      ) &&
      storageSource.includes("function extractContextPathParts") &&
      storageSource.includes("function readRouteCMatrixRoomContext") &&
      storageSource.includes("routec_context_focus_proof"),
    "P154 Matrix facade/storage must expose Host-owned /context/:eventId support"
  );
});

await testAsyncWithChatDiagnostics(
  "P154 Matrix context endpoint returns bounded focus window without leaking raw detail",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "p154-context-focus-session",
      agentId: "p154-context-focus-agent",
      provider: "debug-fixture",
    });
    const eventIds = [];
    for (const label of ["oldest", "older"]) {
      eventIds.push(
        await writeRouteCMatrixStorageMessage({
          binding,
          txnId: `p154-context-${label}`,
          content: {
            msgtype: "m.text",
            body: `P154 context ${label}`,
          },
        })
      );
    }
    const targetContent = buildP131LargeToolContent();
    targetContent[OYSTERUN_SEMANTIC_NAMESPACE] = {
      ...targetContent[OYSTERUN_SEMANTIC_NAMESPACE],
      host_session_id: binding.host_session_id,
      matrix_room_id: binding.matrix_room_id,
      source_user_event_id: eventIds[0],
    };
    eventIds.push(
      await writeRouteCMatrixStorageMessage({
        binding,
        txnId: "p154-context-target",
        content: targetContent,
      })
    );
    for (const label of ["newer", "newest"]) {
      eventIds.push(
        await writeRouteCMatrixStorageMessage({
          binding,
          txnId: `p154-context-${label}`,
          content: {
            msgtype: "m.text",
            body: `P154 context ${label}`,
          },
        })
      );
    }

    const context = await readRouteCMatrixStorageContext({
      binding,
      eventId: eventIds[2],
      limit: 4,
    });
    const beforeIds = context.body.events_before.map((event) => event.event_id);
    const afterIds = context.body.events_after.map((event) => event.event_id);
    const allContextIds = [
      ...beforeIds,
      context.body.event.event_id,
      ...afterIds,
    ];
    const startSeq = context.body.events_before.at(-1)?.unsigned?.routec_stream_seq;
    const endSeq =
      context.body.events_after.at(-1)?.unsigned?.routec_stream_seq + 1;
    assert(
      context.status === 200 &&
        context.body.event.event_id === eventIds[2] &&
        JSON.stringify(beforeIds) ===
          JSON.stringify([eventIds[1], eventIds[0]]) &&
        JSON.stringify(afterIds) ===
          JSON.stringify([eventIds[3], eventIds[4]]) &&
        allContextIds.filter((eventId) => eventId === eventIds[2]).length === 1,
      `expected bounded ordered context around target, got ${JSON.stringify({
        status: context.status,
        beforeIds,
        target: context.body.event?.event_id,
        afterIds,
      })}`
    );
    assert(
      context.body.start === routeCTestSyncToken(startSeq) &&
        context.body.end === routeCTestSyncToken(endSeq) &&
        context.body.routec_context_focus_proof
          ?.target_included_exactly_once === true &&
        context.body.routec_context_focus_proof
          ?.host_session_room_binding_preserved === true &&
        context.body.routec_context_focus_proof
          ?.product_local_transcript_replay_shortcut_used === false &&
        context.body.synapse_proxy_attempted === false &&
        context.body.browser_direct_synapse_dependency === false &&
        context.body.raw_synapse_token_exposed === false,
      `expected P154 checkpoint/proof boundary, got ${JSON.stringify(
        context.body.routec_context_focus_proof
      )}`
    );
    assert(
      !JSON.stringify(context.body).includes("P131_MIDDLE_SENTINEL") &&
        JSON.stringify(
          readRouteCMatrixToolEventDetail({
            binding,
            eventId: eventIds[2],
            page: 1,
          })
        ).includes("P131_MIDDLE_SENTINEL"),
      "P154 context must preserve P131 projection while retaining detail by identity"
    );

    const targetOnlyContext = await readRouteCMatrixStorageContext({
      binding,
      eventId: eventIds[2],
      limit: 0,
    });
    assert(
      targetOnlyContext.status === 200 &&
        targetOnlyContext.body.event.event_id === eventIds[2] &&
        targetOnlyContext.body.events_before.length === 0 &&
        targetOnlyContext.body.events_after.length === 0,
      `expected limit=0 context to return only the target event, got ${JSON.stringify(
        targetOnlyContext.body
      )}`
    );

    const mismatchedRoom = await readRouteCMatrixStorageContext({
      binding,
      roomId: "!other-p154-context:routec.test",
      eventId: eventIds[2],
      limit: 4,
    });
    const missingTarget = await readRouteCMatrixStorageContext({
      binding,
      eventId: "$p154-missing-context-target",
      limit: 4,
    });
    assert(
      mismatchedRoom.status === 403 &&
        mismatchedRoom.body.errcode === "M_FORBIDDEN" &&
        missingTarget.status === 404 &&
        missingTarget.body.errcode === "M_NOT_FOUND",
      `expected context room binding/missing target failures, got ${JSON.stringify(
        {
          mismatchedRoom,
          missingTarget,
        }
      )}`
    );
  }
);

test("P131 tool detail store resolves by session room event identity without raw paths", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "p131-tool-detail-"));
  try {
    const store = createToolEventDetailStore({ configDir: tmpRoot });
    const projected = projectToolEventForClientTransfer({
      event: {
        type: "m.room.message",
        room_id: "!p131-transfer-room:routec.test",
        event_id: "$p131-store-event",
        content: buildP131LargeToolContent(),
      },
      storageKind: "host_tool_event_detail_store",
    });
    const writeProof = store.writeToolEventDetail({
      sessionId: "p131-transfer-session",
      matrixRoomId: "!p131-transfer-room:routec.test",
      matrixEventId: "$p131-store-event",
      detail: {
        ...projected.detail_record,
        matrix_event_id: "$p131-store-event",
      },
    });
    const detail = store.resolveToolEventDetail({
      sessionId: "p131-transfer-session",
      matrixRoomId: "!p131-transfer-room:routec.test",
      matrixEventId: "$p131-store-event",
      page: 1,
    });
    const encoded = JSON.stringify(detail);
    assert(
      writeProof.status === "tool_event_detail_stored" &&
        detail.status === "ok" &&
        detail.resolver_path_fields_exposed === false &&
        detail.tool_payload_local_paths_preserved === true &&
        encoded.includes("P131_MIDDLE_SENTINEL") &&
        !encoded.includes("/tool_event_details/"),
      "P131 detail store must serve full detail by identity without raw path leakage"
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await testAsync(
  "P135 real Codex reentry Matrix backfill transfer budget is checkpoint-safe and preserves P131 detail",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "p135-reentry-backfill-budget-session",
      agentId: "p135-reentry-backfill-budget-agent",
      provider: "codex",
    });
    const largeEventIds = [];
    for (let index = 1; index <= 7; index += 1) {
      largeEventIds.push(
        await writeRouteCMatrixStorageMessage({
          binding,
          txnId: `p135-reentry-large-row-${index}`,
          content: {
            msgtype: "m.text",
            body: `P135_REENTRY_BACKFILL_${index}\n${"x".repeat(90_000)}`,
          },
        })
      );
    }
    const rawDetailOnlyMarker = "P135_RAW_TOOL_PAYLOAD_SHOULD_STAY_IN_DETAIL_ONLY";
    const toolPayload = [
      "P135_TOOL_DETAIL_FIRST",
      "z".repeat(12_000),
      rawDetailOnlyMarker,
      "z".repeat(12_000),
      "P135_TOOL_DETAIL_SENTINEL",
    ].join("\n");
    const toolEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "p135-reentry-tool-row",
      content: {
        msgtype: "m.text",
        body: toolPayload,
        [OYSTERUN_SEMANTIC_NAMESPACE]: {
          schema_version: 1,
          semantic_type: "tool.result",
          semantic_category: "tool.result",
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
          provider_turn_id: "p135-provider-turn",
          target_turn_id: "p135-target-turn",
          source_user_event_id: largeEventIds[0],
          tool_name: "p135_reentry_probe",
          tool_call_id: "p135-tool-call",
          tool_content: {
            stdout: toolPayload,
          },
          tool_is_error: false,
        },
      },
    });

    const messagesPath = `/_matrix/client/v3/rooms/${encodeURIComponent(
      binding.matrix_room_id
    )}/messages`;
    const previousDebugConfigExists = existsSync(hostDebugConfigPath);
    const previousDebugConfigText = previousDebugConfigExists
      ? readFileSync(hostDebugConfigPath, "utf8")
      : null;
    try {
      hostConfig.writeDebugConfig({
        debug_routec_chat_liveness_diagnostics_enabled: false,
      });
      const defaultOffMessagesUrl = new URL(`http://routec.test${messagesPath}`);
      defaultOffMessagesUrl.searchParams.set("dir", "b");
      defaultOffMessagesUrl.searchParams.set("limit", "8");
      const defaultOffMessages = await handleRouteCMatrixStorageRequest({
        req: { method: "GET", aborted: false },
        path: messagesPath,
        url: defaultOffMessagesUrl,
        body: null,
        binding,
      });
      assert(
        defaultOffMessages.status === 200 &&
          defaultOffMessages.body.routec_messages_transfer_budget_proof ===
            undefined &&
          defaultOffMessages.body.chunk.length > 0 &&
          defaultOffMessages.body.chunk.length < 8,
        "P135 transfer budget must stay active while proof-only /messages diagnostics default off"
      );

      hostConfig.writeDebugConfig({
        debug_routec_chat_liveness_diagnostics_enabled: true,
      });
      const messagesUrl = new URL(`http://routec.test${messagesPath}`);
      messagesUrl.searchParams.set("dir", "b");
      messagesUrl.searchParams.set("limit", "8");
      const messages = await handleRouteCMatrixStorageRequest({
        req: { method: "GET", aborted: false },
        path: messagesPath,
        url: messagesUrl,
        body: null,
        binding,
      });
      const budgetProof = messages.body.routec_messages_transfer_budget_proof;
      const firstPageIds = messages.body.chunk.map((event) => event.event_id);
      assert(
        messages.status === 200 &&
          budgetProof?.schema_version ===
            "routec.p135_matrix_reentry_transfer_budget.v1" &&
          budgetProof.budget_bytes === 512 * 1024 &&
          budgetProof.post_projection_budget === true &&
          budgetProof.checkpoint_continuation_safe === true &&
          budgetProof.budget_limited === true &&
          budgetProof.returned_event_count > 0 &&
          budgetProof.returned_event_count < 8 &&
          budgetProof.projected_client_transfer_event_bytes <=
            budgetProof.budget_bytes &&
          budgetProof.rejected_p134_messages_cap_recreated === false &&
          budgetProof.p134_rejected_cap_advanced === false &&
          budgetProof.abort_aware_request_flag_recorded === true,
        `expected P135 checkpoint-safe /messages transfer budget proof, got ${JSON.stringify(
          budgetProof
        )}`
      );
      assert(
        firstPageIds.includes(toolEventId),
        "P135 budgeted /messages page should preserve newest tool event identity"
      );
      const detail = readRouteCMatrixToolEventDetail({
        binding,
        eventId: toolEventId,
        page: 1,
      });
      assert(
        detail.status === "ok" &&
          JSON.stringify(detail).includes("P135_TOOL_DETAIL_SENTINEL") &&
          JSON.stringify(detail).includes(rawDetailOnlyMarker) &&
          !JSON.stringify(messages.body.chunk).includes(rawDetailOnlyMarker),
        "P135 budgeted transfer must preserve explicit P131 detail access without re-inlining full tool payload"
      );

      const continuationUrl = new URL(`http://routec.test${messagesPath}`);
      continuationUrl.searchParams.set("dir", "b");
      continuationUrl.searchParams.set("from", messages.body.end);
      continuationUrl.searchParams.set("limit", "8");
      const continuation = await handleRouteCMatrixStorageRequest({
        req: { method: "GET", aborted: false },
        path: messagesPath,
        url: continuationUrl,
        body: null,
        binding,
      });
      const continuationIds = continuation.body.chunk.map((event) => event.event_id);
      assert(
        continuation.status === 200 &&
          continuationIds.length > 0 &&
          continuationIds.every((eventId) => !firstPageIds.includes(eventId)),
        "P135 /messages budget must preserve checkpoint continuation for omitted older rows"
      );

      const sync = await readRouteCMatrixStorageSync({ binding, limit: 8 });
      const syncProof = sync.body.routec_sync_budget_proof;
      const syncEvents =
        sync.body.rooms.join[binding.matrix_room_id].timeline.events;
      assert(
        sync.status === 200 &&
          syncProof?.p135_transfer_budget_schema_version ===
            "routec.p135_matrix_reentry_transfer_budget.v1" &&
          syncProof.p135_post_projection_client_transfer_budget_bytes ===
            512 * 1024 &&
          syncProof.p135_post_projection_client_transfer_budget_limited === true &&
          syncProof.p135_omitted_for_transfer_budget_event_count > 0 &&
          syncProof.rejected_p134_messages_cap_recreated === false &&
          syncEvents.length > 0 &&
          syncEvents.length < 8,
        `expected P135 /sync transfer budget proof, got ${JSON.stringify(
          syncProof
        )}`
      );

      const readAuthorityMessages = readRouteCMatrixReadAuthorityMessages({
        binding,
        limit: 8,
        direction: "b",
      });
      assert(
        readAuthorityMessages.routec_messages_transfer_budget_proof
          ?.schema_version ===
          "routec.p135_matrix_reentry_transfer_budget.v1" &&
          readAuthorityMessages.routec_messages_checkpoint_proof
            .p135_reentry_host_liveness_repair === true &&
          readAuthorityMessages.routec_messages_checkpoint_proof
            .rejected_p134_messages_cap_recreated === false,
        "P135 read authority must surface durable Matrix transfer budget proof behind the debug gate without recreating the rejected cap"
      );
    } finally {
      if (previousDebugConfigExists) {
        writeFileSync(hostDebugConfigPath, previousDebugConfigText);
      } else {
        rmSync(hostDebugConfigPath, { force: true });
      }
    }
  }
);

await setupThrough(32);
supersededTest("P82/P142 first-10 Matrix and JSONL continuation contract", "P017");

await setupThrough(34);
await testAsync(
  "Route C provider control-response rejects unknown live session ids",
  async () => {
    const response = await fetchDashboardPostJson(
      routeTestServer.baseURL,
      "/routec/provider-control-response",
      routeTestToken,
      {
        session_id: "missing-live-session",
        request_id: "missing-control-request",
        allow: true,
      }
    );
    assert(response.status === 404, `expected 404, got ${response.status}`);
    assert(
      response.body.error === "Session not found",
      `unexpected error: ${response.body.error}`
    );
  }
);

await testAsync(
  "Route C provider control-response rejects missing pending control request",
  async () => {
    const fixture = await startRouteControlResponseFixtureSession({
      baseURL: routeTestServer.baseURL,
      token: routeTestToken,
    });
    try {
      const response = await fetchDashboardPostJson(
        routeTestServer.baseURL,
        "/routec/provider-control-response",
        routeTestToken,
        {
          session_id: fixture.started.session_id,
          request_id: "missing-control-request",
          allow: true,
        }
      );
      assert(response.status === 404, `expected 404, got ${response.status}`);
      assert(
        response.body.error === "Pending control request not found",
        `unexpected error: ${response.body.error}`
      );
      assert(
        response.body.control_response_forwarded === false,
        "missing pending request must not forward control_response"
      );
    } finally {
      await fetchDashboardPostJson(
        routeTestServer.baseURL,
        "/session/stop",
        routeTestToken,
        {
          session_id: fixture.started.session_id,
        }
      );
    }
  }
);

await setupThrough(35);
await testAsync(
  "Route C provider control-response accepts pending requests and persists outcome",
  async () => {
    await assertRouteCProviderControlResponseSuccess({
      allow: true,
      expectedOutcome: "accepted",
      expectedMatrixText: "Provider control patch accepted.",
    });
  }
);

await testAsync(
  "Route C provider control-response rejects pending requests and persists outcome",
  async () => {
    await assertRouteCProviderControlResponseSuccess({
      allow: false,
      expectedOutcome: "rejected",
      expectedMatrixText: "Provider control patch rejected.",
    });
  }
);

await testAsync(
  "P57 Mock Telegram debug bind materializes Route C Matrix binding for live Codex sessions and visible send stays live",
  async () => {
    const previousHostConfig = existsSync(hostConfigPath)
      ? readFileSync(hostConfigPath, "utf-8")
      : null;
    const previousHostDebugConfig = captureOptionalFile(hostDebugConfigPath);
    let startedSessionId = null;
    // P455: a live Codex Session needs the app-server protocol; the shared fake "codex"
    // is a link to the fake Claude script, so this case brings its own fake app-server.
    const fakeCodexDir = mkdtempSync(join(tmpdir(), "oysterun-p57-fake-codex-"));
    const fakeCodexPath = join(fakeCodexDir, "codex");
    writeFileSync(
      fakeCodexPath,
      `#!${process.execPath}
if (process.argv[2] !== "app-server") { process.stdout.write("codex-cli 0.163.0\\n"); process.exit(0); }
const write = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
const respond = (id, result) => write({ jsonrpc: "2.0", id, result });
let buffer = "", threadSeq = 0, turnSeq = 0;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (!Object.prototype.hasOwnProperty.call(message, "id")) continue;
    const { id, method, params } = message;
    if (method === "thread/start") { respond(id, { thread: { id: "p57-thread-" + (++threadSeq) } }); continue; }
    if (method === "thread/resume") { respond(id, { thread: { id: params.threadId }, initialTurnsPage: { data: [] } }); continue; }
    if (method === "turn/start") {
      const threadId = params.threadId, turnId = "p57-turn-" + (++turnSeq);
      respond(id, { turn: { id: turnId, status: "inProgress" } });
      setTimeout(() => write({ jsonrpc: "2.0", method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } }), 5);
      setTimeout(() => write({ jsonrpc: "2.0", method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } }), 15);
      continue;
    }
    respond(id, method === "model/list" ? { data: [] } : {});
  }
});
process.stdin.on("end", () => process.exit(0));
`
    );
    chmodSync(fakeCodexPath, 0o755);
    try {
      hostConfig.writeConfig({
        debug_fixture_provider_enabled: true,
        [LEGACY_TELEGRAM_PRODUCT_FLAG_KEY]: true,
      });
      const startBody = buildRouteTestProductSessionSetupBody({
        agent_id: "route-agent-a",
        agent_folder: routeAgentFolderA,
        provider: "codex",
        model: "gpt-5.5",
        approval_policy: "never",
        session_name: "p57-957-codex-mock-telegram-bind",
        telegram_enabled: true,
        telegram_send_tool_messages: false,
        telegram_bot_token: "p57-957-debug-mock-token",
        telegram_allowed_users: ["956001", "956002"],
      });
      // The builder names the command "codex"; this case uses its fake app-server.
      hostConfig.writeConfig({ codex_command: fakeCodexPath, provider_command_intent: { codex: "manual" } });
      const startResponse = await fetch(
        `${routeTestServer.baseURL}/session/start`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(startBody),
        }
      );
      const started = await startResponse.json();
      assert(
        startResponse.status === 200,
        `expected Codex session/start 200, got ${
          startResponse.status
        }: ${JSON.stringify(started)}`
      );
      startedSessionId = started.session_id;
      assert(
        started.provider === "codex" &&
          started.provider_transport === "app-server",
        `expected real Codex provider path, got ${JSON.stringify({
          provider: started.provider,
          provider_transport: started.provider_transport,
        })}`
      );
      assert(
        started.telegram_runtime?.status === "telegram_listener_inactive" ||
          started.telegram_runtime?.status === "telegram_listener_not_started",
        `session start must not fall back to real Telegram before debug bind, got ${JSON.stringify(
          started.telegram_runtime
        )}`
      );

      const bindResponse = await fetch(
        `${routeTestServer.baseURL}/debug/telegram-mock/bind`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: startedSessionId,
            telegram_enabled: true,
            telegram_send_tool_messages: false,
            telegram_bot_token: "p57-957-debug-mock-token",
            telegram_allowed_users: ["956001", "956002"],
          }),
        }
      );
      const bindBody = await bindResponse.json();
      assert(
        bindResponse.status === 200,
        `expected debug mock bind 200, got ${
          bindResponse.status
        }: ${JSON.stringify(bindBody)}`
      );
      assert(
        bindBody.refresh?.status !== "telegram_listener_not_started" &&
          bindBody.refresh?.reason !== "missing_routec_matrix_binding" &&
          JSON.stringify(bindBody).includes(
            '"routec_matrix_binding_ready":true'
          ),
        `debug bind must not return missing_routec_matrix_binding for a valid live Codex session: ${JSON.stringify(
          bindBody
        )}`
      );
      assert(
        bindBody.adapter_kind === "mock" &&
          bindBody.real_telegram_network_attempted === false &&
          bindBody.config_persisted === false &&
          bindBody.token_redacted === true &&
          bindBody.allowed_users_redacted === true,
        "debug Mock bind must stay mock-only, non-persistent, network-free, and redacted"
      );

      const bindingResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/routec/matrix/binding?session_id=${encodeURIComponent(
          startedSessionId
        )}`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const bindingBody = await bindingResponse.json();
      assert(
        bindingResponse.status === 200 &&
          bindingBody.binding?.host_session_id === startedSessionId &&
          bindingBody.raw_synapse_token_exposed === false,
        `expected Route C binding read 200 without Host crash, got ${
          bindingResponse.status
        }: ${JSON.stringify(bindingBody)}`
      );

      const updateResponse = await fetch(
        `${routeTestServer.baseURL}/debug/telegram-mock/update`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: startedSessionId,
            update_id: 957001,
            chat_id: "957-debug-chat",
            from_id: "956001",
            text: "hello Codex through debug Mock Telegram",
          }),
        }
      );
      const updateBody = await updateResponse.json();
      assert(
        updateResponse.status === 200 &&
          updateBody.real_telegram_network_attempted === false,
        `expected mock update to stay network-free, got ${
          updateResponse.status
        }: ${JSON.stringify(updateBody)}`
      );
      const pollResponse = await fetch(
        `${routeTestServer.baseURL}/debug/telegram-mock/poll`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: startedSessionId,
          }),
        }
      );
      const pollBody = await pollResponse.json();
      assert(
        pollResponse.status === 200 &&
          pollBody.poll?.status === "telegram_poll_complete" &&
          pollBody.poll?.processed === 1 &&
          pollBody.real_telegram_network_attempted === false,
        `expected deterministic Mock Telegram poll to commit via Matrix and avoid real network, got ${
          pollResponse.status
        }: ${JSON.stringify(pollBody)}`
      );

      const sendResponse = await fetch(`${routeTestServer.baseURL}/session/send`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: startedSessionId,
          text: "visible dashboard setup message after debug bind",
          nickname: "Owner",
        }),
      });
      const sendBody = await sendResponse.json();
      assert(
        sendResponse.status === 200 &&
          sendBody.status === "queued" &&
          sendBody.session_id === startedSessionId,
        `visible /session/send must queue without losing the live session, got ${
          sendResponse.status
        }: ${JSON.stringify(sendBody)}`
      );

      const statusResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/session/status?session_id=${encodeURIComponent(startedSessionId)}`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const statusBody = await statusResponse.json();
      assert(
        statusResponse.status === 200 &&
          statusBody.alive === true &&
          statusBody.telegram_runtime?.status === "telegram_listener_active" &&
          statusBody.telegram_runtime?.adapter_kind === "mock",
        `visible send must keep the Codex session live with Mock Telegram listener active, got ${
          statusResponse.status
        }: ${JSON.stringify(statusBody)}`
      );
      // The Owner dashboard gets the raw Telegram values for the editable Session Profile form
      // (docs/routec/dev/skill_config_cross_session_refresh.md lines 62-70, since 4f591a8d4); runtime capability and product Skill reads stay redacted.
      const rawTokenKeys = Object.keys(statusBody).filter((key) =>
        JSON.stringify(statusBody[key]).includes("p57-957-debug-mock-token")
      );
      assert(
        rawTokenKeys.every((key) => key === "telegram" || key === "profile_config") &&
          statusBody.telegram_runtime.token_redacted === true &&
          statusBody.telegram_runtime.allowed_users_redacted === true,
        `dashboard status may carry raw Telegram values only in the Session Profile form fields, got ${JSON.stringify({
          raw_token_keys: rawTokenKeys,
          token_redacted: statusBody.telegram_runtime?.token_redacted,
          allowed_users_redacted: statusBody.telegram_runtime?.allowed_users_redacted,
        })}`
      );
      assert(
        !JSON.stringify(
          serializeAgentTelegramConfig({ enabled: true, botToken: "p57-957-debug-mock-token", allowedUsers: ["24680"] })
        ).includes("p57-957-debug-mock-token"),
        "the non-dashboard (runtime capability) Telegram serializer must redact the token"
      );
    } finally {
      if (startedSessionId) {
        await fetch(`${routeTestServer.baseURL}/debug/telegram-mock/clear`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: startedSessionId }),
        });
        await fetch(`${routeTestServer.baseURL}/session/stop`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: startedSessionId }),
        });
      }
      if (previousHostConfig === null) {
        rmSync(hostConfigPath, { force: true });
      } else {
        writeFileSync(hostConfigPath, previousHostConfig);
      }
      restoreOptionalFile(hostDebugConfigPath, previousHostDebugConfig);
      rmSync(fakeCodexDir, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "session/stream exec persists successful shell stderr as informational transcript output",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
            model: "sonnet",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}`
    );

    try {
      let sentExec = false;
      const streamResult = await openWebSocketAndInteractUntil(
        `${routeTestServer.baseURL.replace(
          "http",
          "ws"
        )}/session/stream?session_id=${encodeURIComponent(
          started.session_id
        )}&replay=off&token=${encodeURIComponent(routeTestToken)}`,
        {
          onMessage(message, _messages, ws) {
            if (!sentExec && message?.type === "status") {
              sentExec = true;
              ws.send(
                JSON.stringify({
                  type: "exec",
                  sessionId: started.session_id,
                  command: "printf 'Everything up-to-date\\n' >&2",
                })
              );
            }
          },
          shouldClose(message) {
            return (
              message?.type === "event" &&
              message.event?.type === "shell.result"
            );
          },
        },
        8000
      );

      const shellResultEnvelope = streamResult.messages.find(
        (message) =>
          message?.type === "event" && message.event?.type === "shell.result"
      );
      assert(shellResultEnvelope, "expected shell.result event");
      assert(
        shellResultEnvelope.event.exitCode === 0,
        `expected exitCode 0, got ${shellResultEnvelope.event.exitCode}`
      );
      assert(
        shellResultEnvelope.event.stderr_severity === "info",
        `expected info stderr severity, got ${shellResultEnvelope.event.stderr_severity}`
      );

      const legacyRows = readLegacyTranscriptOrEmpty({
        sessionId: started.session_id,
      });
      assert(
        !legacyRows.some(
          (entry) =>
            entry.message_type === "shell_call" ||
            entry.message_type === "shell_result"
        ),
        "P112 must not mirror successful shell events into legacy transcript rows"
      );
    } finally {
      await fetch(`${routeTestServer.baseURL}/session/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ session_id: started.session_id }),
      });
    }
  }
);

await testAsync(
  "session/stream exec preserves failing shell stderr as error transcript output",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
            model: "sonnet",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}`
    );

    try {
      let sentExec = false;
      const streamResult = await openWebSocketAndInteractUntil(
        `${routeTestServer.baseURL.replace(
          "http",
          "ws"
        )}/session/stream?session_id=${encodeURIComponent(
          started.session_id
        )}&replay=off&token=${encodeURIComponent(routeTestToken)}`,
        {
          onMessage(message, _messages, ws) {
            if (!sentExec && message?.type === "status") {
              sentExec = true;
              ws.send(
                JSON.stringify({
                  type: "exec",
                  sessionId: started.session_id,
                  command: "printf 'fatal: push failed\\n' >&2; exit 7",
                })
              );
            }
          },
          shouldClose(message) {
            return (
              message?.type === "event" &&
              message.event?.type === "shell.result"
            );
          },
        },
        8000
      );

      const shellResultEnvelope = streamResult.messages.find(
        (message) =>
          message?.type === "event" && message.event?.type === "shell.result"
      );
      assert(shellResultEnvelope, "expected shell.result event");
      assert(
        shellResultEnvelope.event.exitCode === 7,
        `expected exitCode 7, got ${shellResultEnvelope.event.exitCode}`
      );
      assert(
        shellResultEnvelope.event.stderr_severity === "error",
        `expected error stderr severity, got ${shellResultEnvelope.event.stderr_severity}`
      );

      const legacyRows = readLegacyTranscriptOrEmpty({
        sessionId: started.session_id,
      });
      assert(
        !legacyRows.some((entry) => entry.message_type === "shell_result"),
        "P112 must not mirror failing shell events into legacy transcript rows"
      );
    } finally {
      await fetch(`${routeTestServer.baseURL}/session/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ session_id: started.session_id }),
      });
    }
  }
);

await testAsync(
  "session/terminal-command commits the Matrix terminal semantic start before Host shell execution",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
            model: "sonnet",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}`
    );

    try {
      const command = "printf 'routec-single-bang\\n'";
      const missingBindingResponse = await fetch(
        `${routeTestServer.baseURL}/session/terminal-command`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: started.session_id,
            command,
            route: "routec_single_bang_terminal_command",
          }),
        }
      );
      const missingBindingBody = await missingBindingResponse.json();
      // session/start now binds the Matrix room, so a command sent before the
      // client bootstrap already commits terminal.command.started first.
      assert(
        missingBindingResponse.status === 200 &&
          missingBindingBody.terminal_command_started_semantic_matrix_event_committed === true &&
          typeof missingBindingBody.terminal_command_started_matrix_event_id === "string" &&
          missingBindingBody.transcript_db_fallback_used === false,
        `expected a Matrix-committed terminal start without bootstrap, got ${
          missingBindingResponse.status
        }: ${JSON.stringify(missingBindingBody)}`
      );

      const bootstrapResponse = await fetch(
        `${routeTestServer.baseURL}/routec/matrix/bootstrap`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: started.session_id,
          }),
        }
      );
      const bootstrap = await bootstrapResponse.json();
      assert(
        bootstrapResponse.status === 200,
        `expected Matrix bootstrap 200, got ${
          bootstrapResponse.status
        }: ${JSON.stringify(bootstrap)}`
      );
      const matrixRoomId = bootstrap?.binding?.matrix_room_id;
      assert(
        typeof matrixRoomId === "string" && matrixRoomId,
        "expected Matrix room binding for terminal command"
      );

      const terminalResponse = await fetch(
        `${routeTestServer.baseURL}/session/terminal-command`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: started.session_id,
            command,
            matrix_room_id: matrixRoomId,
            route: "routec_single_bang_terminal_command",
          }),
        }
      );
      const terminalBody = await terminalResponse.json();
      assert(
        terminalResponse.status === 200,
        `expected 200, got ${terminalResponse.status}: ${JSON.stringify(
          terminalBody
        )}`
      );
      assert(
        terminalBody.status === "started",
        `expected started status, got ${terminalBody.status}`
      );
      assert(
        terminalBody.session_id === started.session_id,
        `expected session id ${started.session_id}, got ${terminalBody.session_id}`
      );
      assert(
        terminalBody.command === command,
        `expected command ${command}, got ${terminalBody.command}`
      );
      assert(
        typeof terminalBody.exec_id === "string" &&
          terminalBody.exec_id.length > 0,
        "expected shell exec id"
      );
      assert(
        terminalBody.terminal_exec_id === terminalBody.exec_id,
        "expected terminal_exec_id to match exec_id"
      );
      assert(
        terminalBody.terminal_command_started_semantic_type ===
          "terminal.command.started" &&
          terminalBody.terminal_command_started_semantic_matrix_event_committed ===
            true &&
          typeof terminalBody.terminal_command_started_matrix_event_id ===
            "string" &&
          terminalBody.terminal_command_started_matrix_event_id.length > 0,
        "expected terminal.command.started Matrix durability proof"
      );
      assert(
        terminalBody.terminal_command_result_matrix_event_required === true,
        "terminal command response must require result durability"
      );
      assert(
        terminalBody.expected_matrix_backed_semantic_truth ===
          "terminal.command.started/terminal.command.result",
        `unexpected semantic truth ${terminalBody.expected_matrix_backed_semantic_truth}`
      );
      assert(
        terminalBody.normal_message_user_sent === false,
        "terminal command must not be sent as normal message.user"
      );
      assert(
        terminalBody.browser_shell_execution === false,
        "browser must not execute shell directly"
      );
      assert(
        terminalBody.provider_delivery_attempted === false &&
          terminalBody.transcript_db_fallback_used === false &&
          terminalBody.host_db_transcript_product_truth === false,
        "terminal command must not use provider delivery or transcript DB fallback/product truth"
      );
    } finally {
      await fetch(`${routeTestServer.baseURL}/session/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ session_id: started.session_id }),
      });
    }
  }
);

await setupThrough(36);
await testAsync(
  "session/terminal-command fails closed with 424 and runs no shell when the Matrix start is not committed",
  async () => {
    const startResponse = await fetch(`${routeTestServer.baseURL}/session/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        buildCompleteSessionSetupBody({
          agent_id: "route-agent-a",
          agent_folder: routeAgentFolderA,
          provider: "claude",
          model: "sonnet",
        })
      ),
    });
    const started = await startResponse.json();
    assert(startResponse.status === 200, `expected 200, got ${startResponse.status}: ${JSON.stringify(started)}`);
    const markerDir = mkdtempSync(join(tmpdir(), "oysterun-terminal-424-"));
    const marker = join(markerDir, "shell-ran");
    try {
      const response = await fetch(`${routeTestServer.baseURL}/session/terminal-command`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          command: `touch '${marker}'`,
          matrix_room_id: "!p455-not-the-bound-room:oysterun.local",
          route: "routec_single_bang_terminal_command",
        }),
      });
      const body = await response.json();
      assert(
        response.status === 424 &&
          body.error === "routec_terminal_semantic_matrix_commit_required" &&
          body.reason === "matrix_room_mismatch" &&
          body.stage === "before_shell_execution" &&
          body.shell_execution_started === false &&
          body.semantic_matrix_event_committed === false,
        `expected fail-closed 424 before shell execution, got ${response.status}: ${JSON.stringify(body)}`
      );
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert(!existsSync(marker), "the shell command must not run when the Matrix start is not committed");
    } finally {
      await fetch(`${routeTestServer.baseURL}/session/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ session_id: started.session_id }),
      });
      rmSync(markerDir, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "session/resume rejects explicit mock while preserving a real-provider Route C Matrix room",
  async () => {
    const sourceSessionId = "claude-same-session-resume-mock-reject-source";
    transcriptManager.appendTurn(
      routeAgentFolderA,
      "route-agent-a",
      sourceSessionId,
      {
        role: "user",
        content: "claude same-session resume source transcript",
        timestamp: "2026-05-18T04:00:00.000Z",
      }
    );
    saveRouteHistoryRecord({
      sessionId: sourceSessionId,
      agentId: "route-agent-a",
      agentFolder: routeAgentFolderA,
      runtime: "claude",
      model: "opus",
      providerResumeId: "claude-same-session-provider-resume",
    });
    const sourceMatrix = await seedRouteCMatrixBranchCopySource({
      sessionId: sourceSessionId,
      provider: "claude",
      entries: [
        {
          actorKey: "human",
          content: {
            msgtype: "m.text",
            body: "claude same-session source message",
          },
        },
        {
          actorKey: "assistant:claude",
          content: buildRouteCMatrixSemanticSearchContent(
            "message.assistant",
            "claude same-session source answer"
          ),
        },
      ],
    });
    const bindingBefore = getRouteCMatrixRoomBinding(sourceSessionId);
    const sourceTimelineBefore = await readRouteCMatrixStorageTimeline({
      binding: sourceMatrix.binding,
    });
    const response = await fetch(`${routeTestServer.baseURL}/session/resume`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session_id: sourceSessionId,
        source_session_id: sourceSessionId,
        agent_id: "route-agent-a",
        agent_folder: routeAgentFolderA,
        provider: "mock",
        model: "telegram-stable-mock",
        permission_mode: "default",
      }),
    });
    const body = await response.json();
    assert(
      response.status === 400,
      `expected explicit mock same-session resume 400, got ${
        response.status
      }: ${JSON.stringify(body)}`
    );
    assert(
      body.error === "Unknown provider: mock" && !body.session_id,
      `unexpected mock same-session resume fail-closed body ${JSON.stringify(
        body
      )}`
    );

    const bindingAfter = getRouteCMatrixRoomBinding(sourceSessionId);
    assert(bindingAfter, "expected source Matrix binding to remain present");
    assert(
      bindingAfter.matrix_room_id === bindingBefore.matrix_room_id,
      "expected same Matrix room_id after rejected resume"
    );
    assert(
      bindingAfter.host_session_id === sourceSessionId,
      "expected binding host_session_id to remain source session"
    );
    const sourceTimelineAfter = await readRouteCMatrixStorageTimeline({
      binding: sourceMatrix.binding,
    });
    assert(
      sourceTimelineAfter.length === sourceTimelineBefore.length,
      "expected no Matrix timeline mutation on rejected resume"
    );
    sourceTimelineAfter.forEach((event, index) => {
      assert(
        event.event_id === sourceTimelineBefore[index].event_id,
        "expected same Matrix event ordering after rejected resume"
      );
      assert(
        event.sender === sourceTimelineBefore[index].sender,
        "expected Matrix sender to remain unchanged"
      );
      assert(
        event.content.body === sourceTimelineBefore[index].content.body,
        "expected Matrix body to remain unchanged"
      );
    });
  }
);

await testAsync(
  "agents/catalog exposes canonical website metadata for served agent sites",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/agents/catalog`, {
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
      },
    });
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);

    const publicSiteAgent = (body.agents || []).find(
      (entry) => entry.agent_id === "route-agent-b"
    );
    assert(publicSiteAgent, "expected route-agent-b catalog entry");
    assert(
      publicSiteAgent.website?.enabled === true,
      "expected website enabled metadata"
    );
    assert(
      publicSiteAgent.website?.configured === true,
      "expected website configured metadata"
    );
    assert(
      publicSiteAgent.website?.available === true,
      "expected website available metadata"
    );
    assert(
      publicSiteAgent.website?.availability === "available",
      `unexpected website availability ${publicSiteAgent.website?.availability}`
    );
    assert(
      publicSiteAgent.website?.entry_path === "/sites/route-agent-b/",
      `unexpected website entry path ${publicSiteAgent.website?.entry_path}`
    );
    assert(
      publicSiteAgent.website?.canonical_entry_path === "/sites/route-agent-b/",
      `unexpected canonical website path ${publicSiteAgent.website?.canonical_entry_path}`
    );
    assert(
      publicSiteAgent.website?.route_prefix === "/sites/",
      `unexpected website route prefix ${publicSiteAgent.website?.route_prefix}`
    );
    assert(
      !Object.prototype.hasOwnProperty.call(
        publicSiteAgent.website,
        "compatibility_entry_path"
      ) &&
        !Object.prototype.hasOwnProperty.call(
          publicSiteAgent.website,
          "compatibility_route_prefix"
        ) &&
        !Object.prototype.hasOwnProperty.call(
          publicSiteAgent.website,
          "compatibility_only"
        ),
      "website metadata must not expose deliverables compatibility fields"
    );
    assert(
      publicSiteAgent.website?.root === "web_output",
      `unexpected website root ${publicSiteAgent.website?.root}`
    );
    assert(
      publicSiteAgent.website?.access === "public",
      `unexpected website access ${publicSiteAgent.website?.access}`
    );
    assert(
      publicSiteAgent.website?.reason === null,
      `unexpected available website reason ${publicSiteAgent.website?.reason}`
    );
    assert(
      !JSON.stringify(publicSiteAgent.website).includes("password_hash"),
      "website metadata must not expose password_hash"
    );

    const missingSiteAgent = (body.agents || []).find(
      (entry) => entry.agent_id === "route-agent-missing"
    );
    assert(missingSiteAgent, "expected route-agent-missing catalog entry");
    assert(
      missingSiteAgent.website?.configured === true,
      "expected missing-root website to remain configured"
    );
    assert(
      missingSiteAgent.website?.available === false,
      "expected missing website to be unavailable"
    );
    assert(
      missingSiteAgent.website?.availability === "unavailable",
      `unexpected missing website availability ${missingSiteAgent.website?.availability}`
    );
    assert(
      missingSiteAgent.website?.reason === "web_root_missing",
      `unexpected missing website reason ${missingSiteAgent.website?.reason}`
    );
    assert(
      missingSiteAgent.website?.entry_path === "/sites/route-agent-missing/",
      `unexpected missing website entry path ${missingSiteAgent.website?.entry_path}`
    );
    assert(
      missingSiteAgent.website?.root === "web_output",
      `unexpected missing website root ${missingSiteAgent.website?.root}`
    );

    const noIndexAgent = (body.agents || []).find(
      (entry) => entry.agent_id === "route-agent-no-index"
    );
    assert(noIndexAgent, "expected route-agent-no-index catalog entry");
    assert(
      noIndexAgent.website?.configured === true &&
        noIndexAgent.website?.available === false,
      "expected no-index website to be configured but unavailable"
    );
    assert(
      noIndexAgent.website?.reason === "index_missing",
      `unexpected no-index reason ${noIndexAgent.website?.reason}`
    );

    const passwordMissingHashAgent = (body.agents || []).find(
      (entry) => entry.agent_id === "route-agent-password-missing-hash"
    );
    assert(
      passwordMissingHashAgent,
      "expected password-missing-hash catalog entry"
    );
    assert(
      passwordMissingHashAgent.website?.configured === true &&
        passwordMissingHashAgent.website?.available === false,
      "expected password-missing-hash website to be configured but unavailable"
    );
    assert(
      passwordMissingHashAgent.website?.reason === "password_not_configured",
      `unexpected password-missing-hash reason ${passwordMissingHashAgent.website?.reason}`
    );
    assert(
      passwordMissingHashAgent.website?.password_configured === false,
      "expected password_configured false without exposing the local password"
    );
    assert(
      !JSON.stringify(passwordMissingHashAgent.website).includes("password_hash") &&
        !JSON.stringify(passwordMissingHashAgent.website).includes(
          TEST_DASHBOARD_PASSWORD
        ),
      "password website metadata must not expose password material"
    );

    const disabledWebsiteAgent = (body.agents || []).find(
      (entry) => entry.agent_id === "route-agent-website-disabled"
    );
    assert(
      disabledWebsiteAgent,
      "expected disabled Website project to remain in the agent catalog"
    );
    assert(
      disabledWebsiteAgent.website?.configured === true &&
        disabledWebsiteAgent.website?.enabled === false &&
        disabledWebsiteAgent.website?.reason === "website_disabled",
      "expected disabled Website metadata to remain available outside the Web row projection"
    );

    assert(Array.isArray(body.websites), "expected top-level websites array");
    const websiteIds = body.websites.map((entry) => entry.agent_id);
    assert(
      !websiteIds.includes("route-agent-website-disabled"),
      "disabled Websites must not be projected as Web page rows"
    );
    for (const expectedAgentId of [
      "route-agent-b",
      "route-agent-missing",
      "route-agent-no-index",
      "route-agent-password-missing-hash",
    ]) {
      assert(
        websiteIds.includes(expectedAgentId),
        `expected websites enumeration to include ${expectedAgentId}`
      );
    }
    assert(
      body.websites.every(
        (entry) =>
          entry.website?.enabled === true &&
          entry.website?.entry_path?.startsWith("/sites/") &&
          entry.website?.canonical_entry_path?.startsWith("/sites/") &&
          !Object.prototype.hasOwnProperty.call(
            entry.website,
            "compatibility_entry_path"
          ) &&
          !Object.prototype.hasOwnProperty.call(
            entry.website,
            "compatibility_route_prefix"
          ) &&
          !Object.prototype.hasOwnProperty.call(
            entry.website,
            "compatibility_only"
          )
      ),
      "expected websites enumeration to keep /sites canonical without deliverables compatibility metadata"
    );
  }
);

await testAsync(
  "agents/catalog enumerates Browser Root configured websites without a live or historical session",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/agents/catalog`, {
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
      },
    });
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    const projectAgent = (body.agents || []).find(
      (entry) => entry.agent_id === "route-agent-history-website"
    );
    assert(projectAgent, "expected Browser Root website catalog entry");
    assert(
      projectAgent.source === "browser_root",
      `expected Browser Root source, got ${projectAgent.source}`
    );
    assert(projectAgent.active === false, "expected no live session");
    assert(
      projectAgent.website?.configured === true &&
        projectAgent.website?.available === true,
      "expected Browser Root configured website to be available"
    );
    assert(
      projectAgent.website?.entry_path === "/sites/route-agent-history-website/",
      `unexpected Browser Root website path ${projectAgent.website?.entry_path}`
    );
    assert(
      (body.websites || []).some(
        (entry) => entry.agent_id === "route-agent-history-website"
      ),
      "expected top-level website enumeration to include Browser Root website"
    );
  }
);

await testAsync(
  "paginated transcript route returns the newest page oldest-first",
  async () => {
    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/session/transcript?session_id=${encodeURIComponent(
        "route-session-paged"
      )}&agent_id=${encodeURIComponent("route-agent-a")}&limit=2`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assertMatrixProductTranscriptContract(body);
    assert(Array.isArray(body.messages), "expected messages array");
    assert(
      body.messages.length === 2,
      `expected 2 messages, got ${body.messages.length}`
    );
    assert(
      body.messages[0].seq < body.messages[1].seq,
      `expected oldest-first Matrix seq order, got ${body.messages[0].seq}, ${body.messages[1].seq}`
    );
    assert(
      body.messages[0].content === "page newer reply",
      `unexpected seq 4 content: ${body.messages[0].content}`
    );
    assert(
      body.messages[0].role === "assistant",
      `expected assistant role, got ${body.messages[0].role}`
    );
    assert(
      body.messages[0].parent_message_id === "route-user-attachment",
      `expected parent route-user-attachment, got ${body.messages[0].parent_message_id}`
    );
    assert(
      Number.isSafeInteger(body.messages[1].seq),
      `expected safe Matrix stream seq, got ${body.messages[1].seq}`
    );
    assert(
      body.messages[1].content === "page newest",
      `unexpected seq 5 content: ${body.messages[1].content}`
    );
    assert(
      body.messages[1].role === "user",
      `expected user role, got ${body.messages[1].role}`
    );
    assert(
      body.messages[1].id === "route-user-newest",
      `expected semantic id route-user-newest, got ${body.messages[1].id}`
    );
    assert(
      body.messages[1].parent_message_id === null,
      `expected null parent, got ${body.messages[1].parent_message_id}`
    );
    assert(
      body.page.limit === 2,
      `expected page limit 2, got ${body.page.limit}`
    );
    assert(body.page.has_more === true, "expected has_more for older history");
    assert(
      typeof body.page.next_before === "string" &&
        body.page.next_before.length > 0,
      "expected next_before cursor"
    );
  }
);

await testAsync(
  "paginated transcript route returns older messages and attachment metadata when a cursor is provided",
  async () => {
    const newestResponse = await fetch(
      `${
        routeTestServer.baseURL
      }/session/transcript?session_id=${encodeURIComponent(
        "route-session-paged"
      )}&agent_id=${encodeURIComponent("route-agent-a")}&limit=2`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const newestBody = await newestResponse.json();
    assert(
      newestResponse.status === 200,
      `expected first page 200, got ${newestResponse.status}`
    );
    const cursor = newestBody.page.next_before;
    assert(cursor, "expected cursor from newest page");

    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/session/transcript?session_id=${encodeURIComponent(
        "route-session-paged"
      )}&agent_id=${encodeURIComponent(
        "route-agent-a"
      )}&limit=2&before=${encodeURIComponent(cursor)}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assertMatrixProductTranscriptContract(body);
    assert(
      body.messages.length === 2,
      `expected 2 older messages, got ${body.messages.length}`
    );
    assert(
      body.messages[0].seq < body.messages[1].seq,
      `expected older page oldest-first Matrix seq order, got ${body.messages[0].seq}, ${body.messages[1].seq}`
    );
    assert(
      body.messages[0].role === "assistant",
      `expected assistant role, got ${body.messages[0].role}`
    );
    assert(
      body.messages[0].content === "page oldest reply",
      `unexpected seq 2 content: ${body.messages[0].content}`
    );
    assert(
      body.messages[0].parent_message_id === "route-user-oldest",
      `expected parent route-user-oldest, got ${body.messages[0].parent_message_id}`
    );
    assert(
      Number.isSafeInteger(body.messages[1].seq),
      `expected safe Matrix stream seq, got ${body.messages[1].seq}`
    );
    assert(
      body.messages[1].role === "user",
      `expected user role, got ${body.messages[1].role}`
    );
    assert(
      body.messages[1].content ===
        `[Attached files]\n${routeAgentAUpload.saved_path}\n\nUser message:\nattachment context`,
      `unexpected seq 3 content: ${body.messages[1].content}`
    );
    assert(
      body.messages[1].id === "route-user-attachment",
      `expected semantic id route-user-attachment, got ${body.messages[1].id}`
    );
    assert(
      Array.isArray(body.messages[1].attachments) &&
        body.messages[1].attachments.length === 0,
      "product Matrix transcript route should not expose Host DB attachment rows"
    );
    assert(
      Array.isArray(body.messages[1].media) &&
        body.messages[1].media.length === 1,
      `expected one Matrix semantic media item, got ${body.messages[1].media?.length}`
    );
    assert(
      body.messages[1].media[0].resource_ref === routeAgentAUpload.saved_path,
      "expected Matrix semantic media resource_ref to match saved upload"
    );
    assert(
      body.messages[1].media[0].filename ===
        routeAgentAUpload.saved_path.split("/").pop(),
      "expected canonical media filename to use the stored upload name"
    );
    assert(
      body.messages[1].media[0].mime_type === "image/png",
      `unexpected canonical media mime_type: ${body.messages[1].media[0].mime_type}`
    );
    assert(
      body.messages[1].media[0].byte_size === routeAgentAUpload.size,
      `unexpected canonical media byte_size: ${body.messages[1].media[0].byte_size}`
    );
    assert(
      body.messages[1].media[0].is_image === true,
      "expected canonical media is_image flag"
    );
    assert(body.page.has_more === true, "expected a final older page");
    assert(
      typeof body.page.next_before === "string" &&
        body.page.next_before.length > 0,
      "expected next_before cursor on middle page"
    );
  }
);

await testAsync(
  "paginated transcript route returns has_more false on the oldest page",
  async () => {
    const firstResponse = await fetch(
      `${
        routeTestServer.baseURL
      }/session/transcript?session_id=${encodeURIComponent(
        "route-session-paged"
      )}&agent_id=${encodeURIComponent("route-agent-a")}&limit=2`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const firstBody = await firstResponse.json();
    const secondResponse = await fetch(
      `${
        routeTestServer.baseURL
      }/session/transcript?session_id=${encodeURIComponent(
        "route-session-paged"
      )}&agent_id=${encodeURIComponent(
        "route-agent-a"
      )}&limit=2&before=${encodeURIComponent(firstBody.page.next_before)}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const secondBody = await secondResponse.json();
    const thirdResponse = await fetch(
      `${
        routeTestServer.baseURL
      }/session/transcript?session_id=${encodeURIComponent(
        "route-session-paged"
      )}&agent_id=${encodeURIComponent(
        "route-agent-a"
      )}&limit=2&before=${encodeURIComponent(secondBody.page.next_before)}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const thirdBody = await thirdResponse.json();
    assert(
      thirdResponse.status === 200,
      `expected 200, got ${thirdResponse.status}`
    );
    assertMatrixProductTranscriptContract(thirdBody);
    assert(
      thirdBody.messages.length === 1,
      `expected one oldest message, got ${thirdBody.messages.length}`
    );
    assert(
      thirdBody.messages[0].content === "page oldest",
      `expected oldest Matrix message content, got ${thirdBody.messages[0].content}`
    );
    assert(
      thirdBody.page.has_more === false,
      "expected has_more false at oldest page"
    );
    assert(
      thirdBody.page.next_before === null,
      "expected null next_before at oldest page"
    );
  }
);

await testAsync(
  "session/messages pages committed history transcript messages with an opaque next_batch",
  async () => {
    saveRouteHistoryRecord({
      sessionId: "route-session-paged",
      sessionName: "route-session-paged",
      agentId: "route-agent-a",
      agentFolder: routeAgentFolderA,
      runtime: "claude",
      model: "opus",
    });
    const messagesURL = (query) =>
      `${routeTestServer.baseURL}/session/messages?session_id=${encodeURIComponent(
        "route-session-paged"
      )}&agent_id=${encodeURIComponent("route-agent-a")}&${query}`;
    const authorized = { headers: { Authorization: `Bearer ${routeTestToken}` } };
    // A stopped (history) Session pages with next_batch; a numeric after_seq is refused.
    const numericResponse = await fetch(messagesURL("after_seq=0&limit=10"), authorized);
    const numericBody = await numericResponse.json();
    assert(
      numericResponse.status === 400 &&
        numericBody.reason === "history_messages_numeric_cursor_forbidden",
      `expected history after_seq 400, got ${numericResponse.status}: ${JSON.stringify(numericBody)}`
    );
    const allResponse = await fetch(messagesURL("limit=10"), authorized);
    const allBody = await allResponse.json();
    assert(allResponse.status === 200, `expected 200, got ${allResponse.status}: ${JSON.stringify(allBody)}`);
    assertMatrixProductTranscriptContract(allBody);
    assert(
      allBody.messages.length === 5,
      `expected 5 seeded Matrix messages, got ${allBody.messages.length}`
    );
    assert(allBody.next_batch === null, `expected no next_batch for a full page, got ${allBody.next_batch}`);
    const firstPageResponse = await fetch(messagesURL("limit=3"), authorized);
    const firstPage = await firstPageResponse.json();
    assert(firstPageResponse.status === 200, `expected 200, got ${firstPageResponse.status}: ${JSON.stringify(firstPage)}`);
    assert(
      firstPage.messages.length === 3 && typeof firstPage.next_batch === "string",
      `expected 3 messages and a next_batch, got ${firstPage.messages.length} / ${firstPage.next_batch}`
    );
    const afterSeq = allBody.messages[2].seq;
    const response = await fetch(
      messagesURL(`limit=3&next_batch=${encodeURIComponent(firstPage.next_batch)}`),
      authorized
    );
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}: ${JSON.stringify(body)}`);
    assertMatrixProductTranscriptContract(body);
    assert(Array.isArray(body.messages), "expected messages array");
    assert(
      body.messages.length === 2,
      `expected 2 later committed messages, got ${body.messages.length}`
    );
    assert(
      body.messages[0].seq > afterSeq,
      `expected first returned seq after ${afterSeq}, got ${body.messages[0].seq}`
    );
    assert(
      body.messages[1].seq > body.messages[0].seq,
      `expected increasing Matrix seqs, got ${body.messages[0].seq}, ${body.messages[1].seq}`
    );
    assert(
      body.messages[1].id === "route-user-newest",
      `expected semantic id route-user-newest, got ${body.messages[1].id}`
    );
    assert(
      body.messages[0].role === "assistant" &&
        body.messages[0].content === "page newer reply" &&
        body.messages[0].parent_message_id === "route-user-attachment",
      `unexpected first Matrix message ${JSON.stringify(body.messages[0])}`
    );
    assert(
      body.messages[1].role === "user" &&
        body.messages[1].content === "page newest" &&
        body.messages[1].parent_message_id === null,
      `unexpected second Matrix message ${JSON.stringify(body.messages[1])}`
    );
    assert(
      body.sync.after_seq === afterSeq,
      `expected sync after_seq ${afterSeq}, got ${body.sync.after_seq}`
    );
    assert(
      body.sync.next_after_seq === body.messages[1].seq,
      `expected next_after_seq ${body.messages[1].seq}, got ${body.sync.next_after_seq}`
    );
    assert(
      body.sync.latest_seq === allBody.messages[4].seq,
      `expected latest_seq ${allBody.messages[4].seq}, got ${body.sync.latest_seq}`
    );
    assert(
      body.sync.has_more === false && body.next_batch === null,
      "expected no extra later transcript messages"
    );
  }
);

await testAsync(
  "session/messages returns inline link annotations for committed rows",
  async () => {
    saveRouteHistoryRecord({
      sessionId: "route-session-links",
      sessionName: "route-session-links",
      agentId: "route-agent-a",
      agentFolder: routeAgentFolderA,
      runtime: "claude",
      model: "opus",
    });
    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/session/messages?session_id=${encodeURIComponent(
        "route-session-links"
      )}&agent_id=${encodeURIComponent("route-agent-a")}&limit=10`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}: ${JSON.stringify(body)}`);
    assertMatrixProductTranscriptContract(body);
    assert(Array.isArray(body.messages), "expected messages array");
    assert(
      body.messages.length === 1,
      `expected 1 committed message, got ${body.messages.length}`
    );
    assert(
      body.messages[0].role === "assistant",
      `expected assistant role, got ${body.messages[0].role}`
    );
    assert(
      body.messages[0].content ===
        "Open docs/link_notes.md then /sites/route-agent-a/reports/detail/, [Site detail](/sites/route-agent-a/reports/detail/), and https://example.com/route-links",
      `unexpected Matrix link message content: ${body.messages[0].content}`
    );
    assert(
      body.messages[0].id === "route-assistant-links",
      `expected semantic id route-assistant-links, got ${body.messages[0].id}`
    );
    assert(
      Array.isArray(body.messages[0].link_annotations),
      "expected link_annotations array"
    );
    assert(
      body.messages[0].link_annotations.length === 4,
      `expected 4 annotations, got ${body.messages[0].link_annotations.length}`
    );
    assert(
      body.messages[0].link_annotations.some(
        (entry) =>
          entry.source === "plain_path" &&
          entry.target === "/sites/route-agent-a/reports/detail/"
      ),
      `expected site annotation, got ${JSON.stringify(
        body.messages[0].link_annotations
      )}`
    );
    assert(
      body.messages[0].link_annotations.some(
        (entry) =>
          entry.source === "markdown_link" &&
          entry.display_text === "Site detail" &&
          entry.target === "/sites/route-agent-a/reports/detail/"
      ),
      `expected markdown site annotation, got ${JSON.stringify(
        body.messages[0].link_annotations
      )}`
    );
    assert(
      body.messages[0].link_annotations.some(
        (entry) => entry.target === "https://example.com/route-links"
      ),
      `expected external annotation, got ${JSON.stringify(
        body.messages[0].link_annotations
      )}`
    );
    assert(
      body.messages[0].link_annotations.some(
        (entry) =>
          entry.target.includes("/app/file-preview?path=") &&
          entry.raw_text === "docs/link_notes.md"
      ),
      `expected file preview annotation, got ${JSON.stringify(
        body.messages[0].link_annotations
      )}`
    );
  }
);

await testAsync(
  "session/client-error records an Oysterun transport error without persisting a transcript row",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}`
    );
    assert(started.session_id, "expected live session id");

    const createdAt = "2026-04-11T06:08:13.000Z";
    const clientErrorResponse = await fetch(
      `${routeTestServer.baseURL}/session/client-error`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          error: "Session stream disconnected: websocket closed",
          created_at: createdAt,
          source_id: "oysterun",
          error_origin: "client",
        }),
      }
    );
    const clientErrorBody = await clientErrorResponse.json();
    assert(
      clientErrorResponse.status === 200,
      `expected 200, got ${clientErrorResponse.status}`
    );
    assert(
      clientErrorBody.status === "recorded",
      `unexpected client-error status: ${clientErrorBody.status}`
    );
    assert(
      clientErrorBody.created_at === createdAt,
      `expected created_at ${createdAt}, got ${clientErrorBody.created_at}`
    );

    const transcriptMessages = readLegacyTranscriptOrEmpty({
      sessionId: started.session_id,
    });
    const transportRow = transcriptMessages.find(
      (entry) => entry.message_type === "transport_error"
    );
    assert(
      transportRow === undefined,
      "transport errors should not persist as transcript rows"
    );

    await fetch(`${routeTestServer.baseURL}/session/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session_id: started.session_id }),
    });
  }
);

await testAsync(
  "paginated transcript route returns an empty page for a live session with no transcript yet",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}`
    );
    assert(started.session_id, "expected live session id");
    ensureRouteCMatrixControlBinding({
      sessionId: started.session_id,
      agentId: "route-agent-a",
      sessionName: started.session_name,
    });

    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/session/transcript?session_id=${encodeURIComponent(
        started.session_id
      )}&agent_id=${encodeURIComponent("route-agent-a")}&limit=20`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assertMatrixProductTranscriptContract(body);
    assert(Array.isArray(body.messages), "expected messages array");
    assert(
      body.messages.length === 0,
      `expected no transcript messages, got ${body.messages.length}`
    );
    assert(
      body.page.limit === 20,
      `expected page limit 20, got ${body.page.limit}`
    );
    assert(
      body.page.has_more === false,
      "expected no older history for an empty live session"
    );
    assert(
      body.page.next_before === null,
      "expected null next_before for an empty live session"
    );

    await fetch(`${routeTestServer.baseURL}/session/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session_id: started.session_id }),
    });
  }
);

await testAsync(
  "sessions/matrix-transcripts lists Matrix-backed history and excludes missing Matrix sources",
  async () => {
    const matrixSessionId = "matrix-transcript-membership-source";
    const missingMatrixSessionId = "matrix-transcript-membership-missing";
    saveRouteHistoryRecord({
      sessionId: matrixSessionId,
      agentId: "route-agent-a",
      agentFolder: routeAgentFolderA,
      runtime: "codex",
      providerResumeId: "codex-matrix-transcript-membership",
      providerThreadId: "codex-matrix-transcript-membership",
    });
    saveRouteHistoryRecord({
      sessionId: missingMatrixSessionId,
      agentId: "route-agent-a",
      agentFolder: routeAgentFolderA,
      runtime: "codex",
      providerResumeId: "codex-missing-matrix-transcript-membership",
      providerThreadId: "codex-missing-matrix-transcript-membership",
    });
    const sourceMatrix = await seedRouteCMatrixBranchCopySource({
      sessionId: matrixSessionId,
      provider: "codex",
      entries: [
        {
          actorKey: "human",
          content: {
            msgtype: "m.text",
            body: "matrix transcript membership source message",
          },
        },
      ],
    });

    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/sessions/matrix-transcripts?agent_id=${encodeURIComponent(
        "route-agent-a"
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      body.committed_transcript_truth === "matrix_room_timeline",
      "expected Matrix timeline transcript truth"
    );
    assert(
      body.host_db_transcript_product_truth === false,
      "expected Host DB transcript not to be product truth"
    );
    assert(
      body.legacy_debug_transcript_read === false,
      "expected Matrix membership route not to be legacy transcript read"
    );
    const rows = Array.isArray(body.transcripts) ? body.transcripts : [];
    const matrixRow = rows.find((entry) => entry.session_id === matrixSessionId);
    assert(matrixRow, "expected Matrix-backed session in membership list");
    assert(
      matrixRow.matrix_room_id === sourceMatrix.binding.matrix_room_id,
      "expected Matrix room id in membership row"
    );
    assert(
      matrixRow.source_has_timeline === true &&
        Number.isSafeInteger(matrixRow.source_snapshot_latest_seq) &&
        matrixRow.source_snapshot_latest_seq > 0,
      `expected bounded source timeline proof, got ${JSON.stringify(matrixRow)}`
    );
    assert(
      !rows.some((entry) => entry.session_id === missingMatrixSessionId),
      "expected history session with missing Matrix transcript to be excluded"
    );
    const dispositions = Array.isArray(body.resume_dispositions)
      ? body.resume_dispositions
      : [];
    deepStrictEqual(
      dispositions.find((entry) => entry.session_id === matrixSessionId),
      {
        session_id: matrixSessionId,
        resume_supported: true,
        resume_identity_kind: "provider_metadata",
        resume_unavailable_reason: null,
      }
    );
    deepStrictEqual(
      dispositions.find((entry) => entry.session_id === missingMatrixSessionId),
      {
        session_id: missingMatrixSessionId,
        resume_supported: false,
        resume_identity_kind: null,
        resume_unavailable_reason: "matrix_timeline_missing",
      }
    );
  }
);


// P455 (replaces the P135 source-text check): Matrix /messages pages stay within the
// 512 KiB client transfer budget and continue from the checkpoint without loss.
await testAsync(
  "P135 Matrix messages pages stay within the 512 KiB transfer budget and continue without loss",
  async () => {
    const budgetBytes = 512 * 1024;
    const rows = Array.from({ length: 14 }, (_, index) => ({
      role: index % 2 ? "assistant" : "user",
      content: `p135-row-${String(index).padStart(2, "0")} ${"x".repeat(45 * 1024)}`,
    }));
    await seedRouteCMatrixTranscriptRows({ sessionId: "p455-p135-budget-session", rows });
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "p455-p135-budget-session",
      agentId: "route-agent-a",
      provider: "claude",
    });
    const { readRouteCMatrixRoomMessages } = await import("./routec-matrix-storage-adapter.mjs");
    const seen = [];
    let fromSeq = null;
    let pages = 0;
    for (;;) {
      const page = readRouteCMatrixRoomMessages({
        binding,
        limit: 50,
        direction: "b",
        fromSeq,
        requestedFromToken: fromSeq === null ? null : `routec_s${fromSeq}`,
        toSeq: null,
        requestedToToken: null,
      });
      pages += 1;
      const bytes = page.chunk.reduce((total, event) => total + Buffer.byteLength(JSON.stringify(event)), 0);
      assert(page.chunk.length > 0, `page ${pages} returned no event`);
      assert(bytes <= budgetBytes, `page ${pages} carries ${bytes} bytes, over the ${budgetBytes} budget`);
      for (const event of page.chunk) {
        const marker = /p135-row-\d{2}/.exec(event.content?.body || "")?.[0];
        if (marker) seen.push(marker);
      }
      if (!page.has_more) break;
      const nextSeq = Number(/^routec_s(\d+)$/.exec(page.end)?.[1]);
      assert(Number.isSafeInteger(nextSeq) && (fromSeq === null || nextSeq < fromSeq), `page ${pages} end ${page.end} does not move back`);
      fromSeq = nextSeq;
      assert(pages < 20, "paging did not finish");
    }
    assert(pages >= 2, `the 14 large rows (about 630 KiB) must need more than one page, got ${pages}`);
    // The diagnostic proof is off by default and appears only when config.debug.json enables it.
    const firstPage = () => readRouteCMatrixRoomMessages({
      binding, limit: 50, direction: "b", fromSeq: null, requestedFromToken: null, toSeq: null, requestedToToken: null,
    });
    assert(!("routec_messages_checkpoint_proof" in firstPage()), "the messages proof must stay off by default");
    const debugConfigPath = hostConfig.getDebugConfigPath();
    const previousDebug = existsSync(debugConfigPath) ? readFileSync(debugConfigPath, "utf8") : null;
    writeFileSync(debugConfigPath, `${JSON.stringify({ ...(previousDebug ? JSON.parse(previousDebug) : {}), debug_routec_chat_liveness_diagnostics_enabled: true })}\n`);
    try {
      const proof = firstPage().routec_messages_checkpoint_proof;
      assert(proof?.budget_limited === true && proof.has_more === true, `expected the debug proof to report the budget cut, got ${JSON.stringify(proof)}`);
    } finally {
      if (previousDebug === null) rmSync(debugConfigPath, { force: true });
      else writeFileSync(debugConfigPath, previousDebug);
    }
    const expected = rows.map((_, index) => `p135-row-${String(index).padStart(2, "0")}`);
    deepStrictEqual([...seen].sort(), expected, "every row arrives exactly once across the pages");
  }
);

await finishBoundaryTests();
