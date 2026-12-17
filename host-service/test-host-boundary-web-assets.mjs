// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { deepStrictEqual } from "node:assert";
import { HOST_PRODUCT_CAPABILITY_SCOPES } from "./runtime-capability-catalog.mjs";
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
import { resolveSingleByteRange } from "./http-byte-range.mjs";
import { Script } from "vm";
import { WebSocket } from "ws";
import { normalizeOysterunInternalAppRouteTarget } from "../dev/client/web-chat/src/oysterun/OysterunInternalAppRoute.js";

import {
  ClaudeCodeSession,
  CodexAppServerSession,
  ROUTEC_MATRIX_DURABLE_SOURCE,
  ROUTEC_MATRIX_READ_AUTHORITY_INTERFACE,
  ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
  TEST_DASHBOARD_PASSWORD,
  __dirname,
  assert,
  assertCanonicalClientMessage,
  atomicFile,
  buildCompleteSessionSetupBody,
  buildOysterunSemanticMatrixContent,
  buildRouteCMatrixSemanticSearchContent,
  buildWorkspacePolicyContext,
  clearRouteCMatrixReadAuthorityForTests,
  createRouteCMatrixFacadeHarness,
  ensureRouteCMatrixControlBinding,
  extractDashboardJsonScript,
  failed,
  fetchDashboardJson,
  fetchDashboardPostJson,
  fetchDeliverableAsset,
  fetchDevFileDownload,
  fetchDevFsAsset,
  finishBoundaryTests,
  getHostSystemTimezone,
  getRequiredRouteCActor,
  hostConfig,
  isReadablePathAllowed,
  isWritablePathAllowed,
  readRouteCMatrixMediaStore,
  readRouteCMatrixStorageTimeline,
  resolveAgentRuntimeConfig,
  resolveAgentWebConfig,
  routeAgentAUpload,
  routeAgentFolderA,
  routeCMatrixFacadeRequest,
  routeCMatrixTranscriptPreviewRequest,
  routeDefaultBrowseRoot,
  routeDeliverableRootB,
  routeDeliverableRootC,
  routeHtmlDir,
  routeOverLimitDownloadPath,
  routeTestServer,
  routeTestToken,
  saveRouteHistoryRecord,
  seedRouteCMatrixBranchCopySource,
  setupThrough,
  supersededTest,
  tempConfigDir,
  test,
  testAsync,
  testAsyncWithChatDiagnostics,
  transcriptManager,
  transcriptStore,
  uploadManager,
  waitForRouteHistoryRecordFromHost,
  withRouteCMatrixStoragePath,
  writeAgentLocalConfig,
  writeAgentSharedConfig,
  writeRouteCMatrixStorageMessage,
} from "./host-boundary-test-support.mjs";

// P455 section 4 step 4: the web-assets part of the former test-host-boundary.mjs.

await setupThrough(1);
test("P99 atomic file helper writes by same-directory temp and leaves no temp debris", () => {
  const dir = mkdtempSync(join(tmpdir(), "oysterun-p99-atomic-"));
  try {
    const targetPath = join(dir, "runtime-store.json");
    atomicFile.writeAtomicJsonFile(targetPath, { ok: true });
    const saved = JSON.parse(readFileSync(targetPath, "utf8"));
    assert(saved.ok === true, "atomic JSON write did not persist payload");
    const leftovers = readdirSync(dir).filter((name) => name.includes(".tmp-"));
    assert(
      leftovers.length === 0,
      `atomic helper left temp files: ${leftovers.join(", ")}`
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await setupThrough(5);
test("upload manager buckets uploads by agent and real folder identity", () => {
  const tempAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-upload-agent-"));
  const uploadDir = uploadManager.getUploadDir(tempAgentFolder, "agent-a");
  assert(
    uploadDir.startsWith(join(tempConfigDir, "uploads", "agent-a__")),
    "upload dir missing agent bucket prefix"
  );
  assert(
    /agent-a__.+__[0-9a-f]{12}$/.test(uploadDir),
    "upload dir should include folder slug and 12-char hash"
  );
  assert(
    !uploadDir.includes("/session-1"),
    "agent-folder upload dir should not include a session id"
  );
});

test("upload manager saves files under the agent-folder upload directory", () => {
  const tempAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-upload-save-"));
  const saved = uploadManager.saveUploadedFiles(tempAgentFolder, "agent-b", [
    { filename: "Photo One.PNG", buffer: Buffer.from("fakepng") },
  ]);
  assert(saved.length === 1, "expected one saved file");
  assert(
    saved[0].original_name === "Photo One.PNG",
    "original filename mismatch"
  );
  assert(saved[0].size === 7, "saved size mismatch");
  assert(
    saved[0].saved_path.includes(join(".oysterun", "uploads", "agent-b__")),
    "saved path missing agent bucket"
  );
  assert(
    !saved[0].saved_path.includes("/session-2/"),
    "saved path should not include a session subfolder"
  );
  assert(existsSync(saved[0].saved_path), "saved file path missing");
  assert(
    readFileSync(saved[0].saved_path, "utf-8") === "fakepng",
    "saved file contents mismatch"
  );
});

test("upload and transcript asset buckets share the same agent-folder bucket naming", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-upload-bucket-")
  );
  const uploadDir = uploadManager.getUploadDir(tempAgentFolder, "agent-shared");
  transcriptManager.appendTurn(
    tempAgentFolder,
    "agent-shared",
    "session-shared",
    {
      role: "user",
      content: "shared bucket",
    }
  );
  const transcriptPath = transcriptManager.getTranscriptPath(
    tempAgentFolder,
    "agent-shared",
    "session-shared"
  );
  const sessionRecord = transcriptStore
    .getTranscriptStore()
    .getSessionRecord("session-shared");
  assert(
    transcriptPath === join(tempConfigDir, "oysterun.sqlite"),
    "expected SQLite db path for transcript storage"
  );
  assert(
    dirname(uploadDir) !== dirname(transcriptPath),
    "upload root and transcript database path should differ"
  );
  assert(sessionRecord, "expected SQLite chat_sessions row");
  assert(
    uploadDir.split("/").pop() === sessionRecord.agent_folder_bucket,
    "bucket naming should match across uploads and transcript metadata"
  );
});

test("transcript manager stores transcripts under the Host-local session asset bucket", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-agent-")
  );
  transcriptManager.appendTurn(tempAgentFolder, "agent-c", "session-1", {
    role: "user",
    content: "hello",
  });
  const transcriptPath = transcriptManager.getTranscriptPath(
    tempAgentFolder,
    "agent-c",
    "session-1"
  );
  const sessionRecord = transcriptStore
    .getTranscriptStore()
    .getSessionRecord("session-1");
  assert(
    transcriptPath === join(tempConfigDir, "oysterun.sqlite"),
    "expected transcript storage path to point at the Host-local SQLite database"
  );
  assert(existsSync(transcriptPath), "transcript database was not written");
  assert(sessionRecord, "expected transcript session metadata row");
  assert(
    sessionRecord.agent_folder_bucket.startsWith("agent-c__"),
    "expected transcript session bucket metadata"
  );
  const transcript = transcriptManager.getTranscript(
    tempAgentFolder,
    "agent-c",
    "session-1"
  );
  assert(transcript.length === 1, "expected one transcript entry");
  assert(transcript[0].content === "hello", "transcript content mismatch");
});

test("copyTranscript copies the full source transcript into a new child transcript file", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-copy-")
  );
  const sourceSessionId = "parent-session";
  const childSessionId = "child-session";
  transcriptManager.appendTurn(tempAgentFolder, "agent-copy", sourceSessionId, [
    {
      role: "user",
      content: "hello parent",
      timestamp: "2026-03-24T02:00:00.000Z",
    },
    {
      role: "assistant",
      content: "hello child",
      timestamp: "2026-03-24T02:00:01.000Z",
      tool_summary: ["Called exec_command"],
      tool_events: [
        {
          type: "tool.call",
          name: "exec_command",
          input: { command: "pwd" },
        },
        {
          type: "tool.result",
          name: "exec_command",
          content: { stdout: "/tmp\n", exit_code: 0 },
          is_error: false,
        },
      ],
    },
  ]);

  const sourcePath = transcriptManager.getTranscriptPath(
    tempAgentFolder,
    "agent-copy",
    sourceSessionId
  );
  const sourceRaw = readFileSync(sourcePath, "utf-8");
  const copiedEntries = transcriptManager.copyTranscript(
    tempAgentFolder,
    "agent-copy",
    sourceSessionId,
    childSessionId
  );
  const childPath = transcriptManager.getTranscriptPath(
    tempAgentFolder,
    "agent-copy",
    childSessionId
  );
  const childRaw = readFileSync(childPath, "utf-8");

  assert(existsSync(childPath), "expected child transcript file to exist");
  assert(
    childRaw === sourceRaw,
    "expected child transcript bytes to match the source snapshot"
  );
  assert(
    copiedEntries.length === 2,
    "expected both source entries to be copied"
  );
  assert(
    Array.isArray(copiedEntries[1].tool_events),
    "expected copied assistant tool_events"
  );
  assert(
    copiedEntries[1].tool_events.length === 2,
    `expected 2 copied tool_events, got ${copiedEntries[1].tool_events?.length}`
  );
});

test("transcript rows persist link_annotations for existing site, file, and external links", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-links-")
  );
  const sessionId = "session-link-annotations";
  mkdirSync(join(tempAgentFolder, "docs"), { recursive: true });
  mkdirSync(join(tempAgentFolder, "docs", "Space Folder"), { recursive: true });
  mkdirSync(join(tempAgentFolder, ".oysterun", "site", "reports"), {
    recursive: true,
  });
  writeFileSync(join(tempAgentFolder, "docs", "notes.md"), "# Notes\n");
  writeFileSync(
    join(tempAgentFolder, "docs", "Space Folder", "hello world.md"),
    "# Hello\n"
  );
  writeFileSync(
    join(tempAgentFolder, ".oysterun", "site", "reports", "alpha.html"),
    "<!doctype html><html><body>alpha</body></html>"
  );
  transcriptManager.appendTurn(tempAgentFolder, "agent-links", sessionId, {
    role: "assistant",
    content:
      `Read docs/notes.md and ${join(
        tempAgentFolder,
        "docs",
        "Space Folder",
        "hello world.md"
      )} then open /sites/agent-links/reports/alpha.html, [Site report](/sites/agent-links/reports/alpha.html), and https://example.com/demo but ignore docs/missing.md`,
    timestamp: "2026-03-24T03:10:00.000Z",
  });

  const transcript = transcriptManager.getTranscript(
    tempAgentFolder,
    "agent-links",
    sessionId
  );
  assert(Array.isArray(transcript), "expected transcript array");
  assert(
    transcript.length === 1,
    `expected 1 transcript row, got ${transcript.length}`
  );
  assert(
    Array.isArray(transcript[0].link_annotations),
    "expected persisted link_annotations"
  );
  assert(
    transcript[0].link_annotations.length === 5,
    `expected 5 annotations, got ${transcript[0].link_annotations.length}`
  );

  const browserLink = transcript[0].link_annotations.find(
    (entry) =>
      entry.source === "plain_path" &&
      entry.target === "/sites/agent-links/reports/alpha.html"
  );
  const markdownBrowserLink = transcript[0].link_annotations.find(
    (entry) =>
      entry.source === "markdown_link" &&
      entry.target === "/sites/agent-links/reports/alpha.html"
  );
  const externalLink = transcript[0].link_annotations.find(
    (entry) => entry.target === "https://example.com/demo"
  );
  const fileLink = transcript[0].link_annotations.find((entry) =>
    entry.target.startsWith("/app/file-preview?")
  );

  assert(
    browserLink?.source === "plain_path",
    `expected browser link from plain_path, got ${JSON.stringify(browserLink)}`
  );
  assert(
    browserLink?.open_mode === "browser",
    `expected browser open_mode, got ${JSON.stringify(browserLink)}`
  );
  assert(
    markdownBrowserLink?.display_text === "Site report",
    `expected markdown browser link label preservation, got ${JSON.stringify(markdownBrowserLink)}`
  );
  assert(
    markdownBrowserLink?.open_mode === "browser",
    `expected markdown browser open_mode, got ${JSON.stringify(markdownBrowserLink)}`
  );
  assert(
    externalLink?.source === "plain_http",
    `expected external link from plain_http, got ${JSON.stringify(
      externalLink
    )}`
  );
  assert(
    fileLink?.raw_text === "docs/notes.md",
    `expected file link raw_text docs/notes.md, got ${JSON.stringify(fileLink)}`
  );
  assert(
    fileLink?.display_text === "notes.md" &&
      fileLink?.collapsed_display_text === "notes.md" &&
      fileLink?.path_display_text === "docs/notes.md" &&
      fileLink?.path_display_kind === "agent_relative",
    `expected persisted P83 local path display fields for docs/notes.md, got ${JSON.stringify(fileLink)}`
  );
  assert(
    fileLink?.target.includes(
      encodeURIComponent(
        realpathSync(join(tempAgentFolder, "docs", "notes.md"))
      )
    ),
    `unexpected file preview target ${fileLink?.target}`
  );
  const fileWithSpacesLink = transcript[0].link_annotations.find(
    (entry) => entry.raw_text === join(
      tempAgentFolder,
      "docs",
      "Space Folder",
      "hello world.md"
    )
  );
  const fileWithSpacesTargetPath = fileWithSpacesLink
    ? new URL(fileWithSpacesLink.target, "http://oysterun.local").searchParams.get("path")
    : "";
  assert(
    fileWithSpacesTargetPath ===
      realpathSync(join(tempAgentFolder, "docs", "Space Folder", "hello world.md")),
    `expected absolute path with spaces to link, got ${JSON.stringify(fileWithSpacesLink)}`
  );
  assert(
    fileWithSpacesLink?.display_text === "hello world.md" &&
      fileWithSpacesLink?.collapsed_display_text === "hello world.md" &&
      fileWithSpacesLink?.path_display_text === join("docs", "Space Folder", "hello world.md") &&
      fileWithSpacesLink?.path_display_kind === "agent_relative",
    `expected persisted basename collapse and full path reveal for absolute file path, got ${JSON.stringify(fileWithSpacesLink)}`
  );
  assert(
    !transcript[0].link_annotations.some(
      (entry) => entry.raw_text === "docs/missing.md"
    ),
    "missing path should not become a link"
  );
});

test("transcript readback preserves explicit approval rows and canonical media-bearing user rows", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-semantics-media-")
  );
  const sessionId = "session-semantics-media";
  const uploaded = uploadManager.saveUploadedFiles(
    tempAgentFolder,
    "agent-semantics",
    [
      {
        filename: "phase4-proof.png",
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x03]),
      },
    ]
  )[0];

  transcriptManager.appendTurn(tempAgentFolder, "agent-semantics", sessionId, [
    {
      role: "user",
      message_id: "message-user-media-1",
      parent_message_id: null,
      message_type: "message",
      turn_id: "turn-semantics-1",
      content: "phase4 media proof",
      media: [
        {
          resource_ref: uploaded.saved_path,
          filename: "phase4-proof.png",
          mime_type: "image/png",
          byte_size: uploaded.size_bytes,
          is_image: true,
        },
      ],
      timestamp: "2026-04-20T12:00:00.000Z",
    },
    {
      role: "system",
      message_id: "approval-request-1",
      parent_message_id: "message-user-media-1",
      message_type: "approval",
      turn_id: "turn-semantics-1",
      content: "Approved Bash.",
      timestamp: "2026-04-20T12:00:01.000Z",
    },
  ]);

  const transcript = transcriptManager.getTranscript(
    tempAgentFolder,
    "agent-semantics",
    sessionId
  );
  assert(Array.isArray(transcript), "expected transcript array");
  assert(
    transcript.length === 2,
    `expected 2 transcript rows, got ${transcript.length}`
  );
  assertCanonicalClientMessage(transcript[0], {
    role: "user",
    text: "phase4 media proof",
    messageType: "message",
    turnId: "turn-semantics-1",
    messageId: "message-user-media-1",
    parentMessageId: null,
    mediaLength: 1,
  });
  assertCanonicalClientMessage(transcript[1], {
    role: "system",
    text: "Approved Bash.",
    messageType: "approval",
    turnId: "turn-semantics-1",
    messageId: "approval-request-1",
    parentMessageId: "message-user-media-1",
  });
  assert(
    transcript[0].media[0].resource_ref === uploaded.saved_path,
    "expected preserved canonical media resource_ref"
  );
  assert(
    transcript[0].media[0].filename === "phase4-proof.png",
    `unexpected canonical media filename ${transcript[0].media[0].filename}`
  );
  assert(
    transcript[0].media[0].mime_type === "image/png",
    `unexpected canonical media mime_type ${transcript[0].media[0].mime_type}`
  );
});

test("transcript manager fails fast when the Host-local transcript file is missing", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-transcript-legacy-")
  );
  const legacyDir = join(tempAgentFolder, ".oysterun.transcripts");
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(
    join(legacyDir, "legacy-session.json"),
    JSON.stringify(
      [
        {
          role: "user",
          content: "legacy",
          timestamp: "2026-03-24T00:00:00.000Z",
        },
      ],
      null,
      2
    ) + "\n"
  );

  let threw = false;
  try {
    transcriptManager.getTranscript(
      tempAgentFolder,
      "agent-d",
      "legacy-session"
    );
  } catch (err) {
    threw = err instanceof transcriptManager.TranscriptNotFoundError;
  }

  assert(
    threw,
    "expected missing Host-local transcript to throw TranscriptNotFoundError"
  );
  assert(
    existsSync(join(legacyDir, "legacy-session.json")),
    "legacy transcript should remain untouched"
  );
});

await setupThrough(17);
test("P94 agent web.enabled resolves shared state and existing site scaffolds", () => {
  const emptyWebsiteDir = mkdtempSync(
    join(tmpdir(), "oysterun-p94-web-disabled-")
  );
  assert(
    resolveAgentWebConfig(emptyWebsiteDir).enabled === false,
    "missing web.enabled and missing index.html must resolve website disabled"
  );

  const existingWebsiteDir = mkdtempSync(
    join(tmpdir(), "oysterun-p94-web-existing-")
  );
  const existingSiteDir = join(existingWebsiteDir, ".oysterun", "site");
  mkdirSync(existingSiteDir, { recursive: true });
  writeFileSync(join(existingSiteDir, "index.html"), "<!doctype html>\n");
  assert(
    resolveAgentWebConfig(existingWebsiteDir).enabled === true,
    "missing web.enabled must preserve existing website agents with index.html"
  );

  writeAgentSharedConfig(existingWebsiteDir, {
    web: {
      enabled: false,
      root: ".oysterun/site",
      access: "owner_only",
    },
  });
  assert(
    resolveAgentWebConfig(existingWebsiteDir).enabled === false,
    "explicit shared web.enabled=false must disable even when index.html exists"
  );

  const invalidSharedEnabledDir = mkdtempSync(
    join(tmpdir(), "oysterun-p94-web-invalid-enabled-")
  );
  writeAgentSharedConfig(invalidSharedEnabledDir, {
    web: {
      enabled: "true",
    },
  });
  let invalidSharedEnabledRejected = false;
  try {
    resolveAgentWebConfig(invalidSharedEnabledDir);
  } catch (err) {
    invalidSharedEnabledRejected = /web\.enabled must be boolean/.test(
      err.message
    );
  }
  assert(
    invalidSharedEnabledRejected,
    "shared web.enabled must be a boolean"
  );

  const invalidLocalEnabledDir = mkdtempSync(
    join(tmpdir(), "oysterun-p94-web-local-enabled-")
  );
  writeAgentLocalConfig(invalidLocalEnabledDir, {
    web: {
      enabled: true,
    },
  });
  let localEnabledRejected = false;
  try {
    resolveAgentRuntimeConfig(invalidLocalEnabledDir);
  } catch (err) {
    localEnabledRejected = /Forbidden shared web key/.test(err.message);
  }
  assert(
    localEnabledRejected,
    "web.enabled must not be accepted from Host-local local.json"
  );
});

await setupThrough(19);
test("workspace policy asset exceptions remain readable-only", () => {
  const workspaceRoot = mkdtempSync(
    join(tmpdir(), "oysterun-policy-assets-root-")
  );
  const assetRoot = mkdtempSync(
    join(tmpdir(), "oysterun-policy-assets-outside-")
  );
  const assetFile = join(assetRoot, "upload.png");
  writeFileSync(assetFile, "png");

  const context = buildWorkspacePolicyContext({
    workspacePolicy: {
      mode: "allowlist",
      root: workspaceRoot,
      allowedPaths: [{ raw: ".", path: realpathSync(workspaceRoot) }],
    },
    assetReadablePaths: [assetFile],
  });

  assert(
    isReadablePathAllowed(context, assetFile),
    "expected uploaded asset to be readable"
  );
  assert(
    !isWritablePathAllowed(context, assetFile),
    "uploaded asset should not become writable"
  );

  rmSync(workspaceRoot, { recursive: true, force: true });
  rmSync(assetRoot, { recursive: true, force: true });
});

await setupThrough(20);
test("shouldAutoApproveControlRequest auto-approves non-agent files in bypassPermissions mode", () => {
  const fakeSession = {
    provider: "claude",
    cwd: "/tmp/project",
    permissionMode: "bypassPermissions",
    _permissionSuggestionState: { acceptEdits: false, addedDirectories: [] },
  };
  const result =
    ClaudeCodeSession.prototype.shouldAutoApproveControlRequest.call(
      fakeSession,
      {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: {
          file_path: "/tmp/project/src/app.js",
          content: "console.log('hi')",
        },
      }
    );
  assert(
    result !== null,
    "non-agent file should be auto-approved in bypassPermissions mode"
  );
  assert(
    result.reason === "bypassPermissions",
    "expected bypassPermissions reason"
  );
});

test("normalizeMessage attaches sensitive flag to agent file control requests", () => {
  const fakeSession = {
    provider: "claude",
    cwd: "/tmp/project",
    permissionMode: "default",
    _pendingControls: new Map(),
    _permissionSuggestionState: { acceptEdits: false, addedDirectories: [] },
    shouldAutoApproveControlRequest:
      ClaudeCodeSession.prototype.shouldAutoApproveControlRequest,
    proc: {
      stdin: {
        write() {
          throw new Error("unexpected auto-approval write");
        },
      },
    },
  };
  const events = ClaudeCodeSession.prototype.normalizeMessage.call(
    fakeSession,
    {
      type: "control_request",
      request_id: "req-sensitive-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: {
          file_path: "/tmp/project/.claude/commands/hello.md",
          content: "hello",
        },
      },
    }
  );
  assert(events.length === 1, "expected one normalized event");
  assert(events[0].type === "control.request", "expected control.request type");
  assert(
    events[0].sensitive === true,
    "expected sensitive flag for agent file"
  );
});

test("normalizeMessage does not attach sensitive flag to normal file control requests", () => {
  const fakeSession = {
    provider: "claude",
    cwd: "/tmp/project",
    permissionMode: "default",
    _pendingControls: new Map(),
    _permissionSuggestionState: { acceptEdits: false, addedDirectories: [] },
    shouldAutoApproveControlRequest:
      ClaudeCodeSession.prototype.shouldAutoApproveControlRequest,
    proc: {
      stdin: {
        write() {
          throw new Error("unexpected auto-approval write");
        },
      },
    },
  };
  const events = ClaudeCodeSession.prototype.normalizeMessage.call(
    fakeSession,
    {
      type: "control_request",
      request_id: "req-normal-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: { file_path: "/tmp/project/src/index.js", content: "code" },
      },
    }
  );
  assert(events.length === 1, "expected one normalized event");
  assert(events[0].type === "control.request", "expected control.request type");
  assert(
    events[0].sensitive === false,
    "expected no sensitive flag for normal file"
  );
});

await setupThrough(21);
test("Codex accepted patch approval remains tracked until file-change completion", () => {
  const written = [];
  const emitted = [];
  const fakeSession = {
    alive: true,
    id: "codex-patch-approval-session",
    provider: "codex",
    threadId: "thr-patch-approval",
    activeTurnId: "turn-patch-approval",
    _pendingControls: new Map([
      [
        "patch-approval-accept",
        {
          kind: "patch",
          params: {
            itemId: "patch-call-accept",
          },
        },
      ],
    ]),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {},
  };

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "patch-approval-accept",
    allow: true,
  });
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "patch-approval-accept",
    }
  );

  assert(
    fakeSession._pendingControlFollowthroughs.has("patch-approval-accept"),
    "accepted patch approval must stay tracked after ack"
  );
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/completed",
    {
      item: {
        type: "fileChange",
        id: "patch-call-accept",
        status: "completed",
        changes: [{ path: "fake.txt", kind: "update" }],
      },
    }
  );

  assert(
    !fakeSession._pendingControlFollowthroughs.has("patch-approval-accept"),
    "accepted patch follow-through must clear after matching file-change tool.result"
  );
  assert(
    !fakeSession._acceptedControlResolutionTrackers.has("patch-approval-accept"),
    "accepted patch resolution tracker must clear after matching file-change tool.result"
  );
  assert(
    emitted.some(
      (event) =>
        event.type === "tool.result" &&
        event.name === "apply_patch" &&
        event.content?.success === true
    ),
    "expected file-change completion to emit apply_patch tool.result"
  );
});

test("Codex buildSandboxPolicy maps uploaded asset reads through workspace-write permissionProfile", () => {
  const workspaceRoot = mkdtempSync(
    join(tmpdir(), "oysterun-codex-sandbox-root-")
  );
  const assetRoot = mkdtempSync(
    join(tmpdir(), "oysterun-codex-sandbox-assets-")
  );
  const assetFile = join(assetRoot, "upload.png");
  writeFileSync(assetFile, "png");

  const sandboxPolicy = CodexAppServerSession.prototype.buildSandboxPolicy.call(
    {
      provider: "codex",
      sandboxMode: "workspace-write",
      workspacePolicy: {
        mode: "allowlist",
        root: workspaceRoot,
        allowedPaths: [{ raw: ".", path: realpathSync(workspaceRoot) }],
      },
      assetReadablePaths: [assetFile],
    }
  );

  assert(
    sandboxPolicy.type === "workspaceWrite",
    "expected workspace-write sandbox policy"
  );
  assert(
    sandboxPolicy.writableRoots.length === 1 &&
      sandboxPolicy.writableRoots[0] === realpathSync(workspaceRoot),
    "expected only configured workspace roots to remain writable"
  );
  assert(
    sandboxPolicy.permissionProfile.type === "restricted",
    "expected workspace-write restricted permission profile"
  );
  assert(
    sandboxPolicy.permissionProfile.readableRoots.includes(
      realpathSync(assetFile)
    ),
    "expected uploaded asset to be added to readable roots"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(sandboxPolicy, "readOnlyAccess"),
    "workspace-write readOnlyAccess is deprecated; expected permissionProfile instead"
  );
  assert(
    !sandboxPolicy.writableRoots.includes(realpathSync(assetFile)),
    "uploaded asset should not become writable"
  );

  rmSync(workspaceRoot, { recursive: true, force: true });
  rmSync(assetRoot, { recursive: true, force: true });
});

await setupThrough(25);
await testAsyncWithChatDiagnostics(
  "Session Setup transcript preview reads compact rows through Host Matrix facade read interface",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-preview-facade-read-session",
      agentId: "routec-preview-facade-read-agent",
      provider: "codex",
    });
    const { facade } = await createRouteCMatrixFacadeHarness({
      binding,
      provider: "codex",
    });
    const humanActor = getRequiredRouteCActor(binding, "human");
    const codexActor = getRequiredRouteCActor(binding, "assistant:codex");
    const toolActor = getRequiredRouteCActor(binding, "tool");
    const userEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-preview-user",
      senderMatrixUserId: humanActor.matrix_user_id,
      senderActorKey: "human",
      content: buildOysterunSemanticMatrixContent({
        semanticType: "message.user",
        category: "message.user",
        body: "Preview user prompt",
        correlation: {
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
        },
      }),
    });
    const assistantEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-preview-assistant",
      senderMatrixUserId: codexActor.matrix_user_id,
      senderActorKey: "assistant:codex",
      content: buildOysterunSemanticMatrixContent({
        semanticType: "message.assistant",
        category: "message.assistant",
        body: "Preview Codex answer",
        correlation: {
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
        },
      }),
    });
    const toolEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-preview-tool",
      senderMatrixUserId: toolActor.matrix_user_id,
      senderActorKey: "tool",
      content: buildOysterunSemanticMatrixContent({
        semanticType: "tool.call",
        category: "tool.call",
        body: "Tool call preview",
        correlation: {
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
          tool_name: "exec_command",
          tool_call_id: "routec-preview-tool-call",
          tool_input: { command: "pwd" },
        },
      }),
    });
    clearRouteCMatrixReadAuthorityForTests();

    const response = await routeCMatrixTranscriptPreviewRequest({
      facade,
      sessionId: binding.host_session_id,
      mode: "resume",
      limit: 2,
    });
    assert(
      response.status === 200,
      `expected preview 200, got ${response.status}`
    );
    const body = response.body;
    assert(body.ok === true, "expected preview ok true");
    assert(
      body.source === ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
      `unexpected source ${body.source}`
    );
    assert(
      body.preview_source === ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
      `unexpected preview source ${body.preview_source}`
    );
    assert(
      body.durable_matrix_source === ROUTEC_MATRIX_DURABLE_SOURCE,
      `unexpected durable source ${body.durable_matrix_source}`
    );
    assert(
      body.read_authority_source === ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
      `unexpected read authority source ${body.read_authority_source}`
    );
    assert(
      body.host_owned_matrix_json_timeline_read === true,
      "expected durable Host-owned Matrix JSON timeline read proof"
    );
    assert(
      body.host_owned_matrix_read_authority === true,
      "expected Host-owned Matrix read authority proof"
    );
    assert(
      body.storage_adapter_call_graph_used === true,
      "preview product-truth path must disclose durable storage adapter read"
    );
    assert(
      body.forbidden_storage_adapter_call_graph_used === false,
      "preview must carry negative proof for forbidden storage adapter call graph"
    );
    assert(
      body.facade_read_interface === ROUTEC_MATRIX_READ_AUTHORITY_INTERFACE,
      "expected facade read interface proof"
    );
    assert(body.mode === "resume", `expected resume mode, got ${body.mode}`);
    assert(
      body.source_session_id === binding.host_session_id,
      "expected source_session_id to preserve Host session id"
    );
    assert(
      typeof body.matrix_room_id_hash === "string" &&
        body.matrix_room_id_hash.length === 64,
      "expected redacted room hash"
    );
    assert(
      !Object.prototype.hasOwnProperty.call(body, "matrix_room_id"),
      "preview body must not expose raw matrix_room_id"
    );
    assert(Array.isArray(body.rows), "expected rows array");
    assert(
      body.rows.length === 2,
      `expected latest two rows, got ${body.rows.length}`
    );
    assert(
      body.rows[0].semantic_role === "tool",
      `expected latest tool role, got ${body.rows[0].semantic_role}`
    );
    assert(
      body.rows[0].body_preview === "Tool call preview",
      `unexpected latest preview row ${body.rows[0].body_preview}`
    );
    assert(
      body.rows[1].body_preview === "Preview Codex answer",
      `unexpected second preview row ${body.rows[1].body_preview}`
    );
    assert(
      body.rows[1].sender_label === "Codex",
      `expected Codex label, got ${body.rows[1].sender_label}`
    );
    assert(
      body.host_db_transcript_product_truth === false,
      "Host DB transcript truth must be false"
    );
    assert(
      body.local_storage_adapter_product_truth === false,
      "local storage adapter product truth must be false"
    );
    assert(
      body.routec_messages_checkpoint_proof.read_authority_source ===
        ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
      "expected checkpoint proof to identify read authority"
    );
    assert(
      body.routec_messages_checkpoint_proof.storage_adapter_call_graph_used ===
        true,
      "checkpoint proof must disclose durable storage adapter read"
    );
    assert(
      body.memory_authority_cache_used === false,
      "preview must not require same-process memory cache"
    );
    assert(body.mutation_performed === false, "preview must be no-mutation");
    assert(body.session_created === false, "preview must not create session");
    assert(body.provider_started === false, "preview must not start provider");
    assert(
      body.copy_replay_performed === false,
      "preview must not copy/replay timeline"
    );
    assert(
      body.raw_synapse_token_exposed === false,
      "preview must not expose raw Synapse token"
    );
    const encoded = JSON.stringify(body);
    assert(
      !encoded.includes(binding.matrix_room_id),
      "preview response must not include raw Matrix room id"
    );
    assert(
      !encoded.includes(userEventId),
      "preview response must not include raw user event id"
    );
    assert(
      !encoded.includes(assistantEventId),
      "preview response must not include raw assistant event id"
    );
    assert(
      !encoded.includes(toolEventId),
      "preview response must not include raw tool event id"
    );
  }
);

await testAsync(
  "Session Setup transcript preview handles missing binding and empty timeline without mutation claims",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-preview-empty-session",
      agentId: "routec-preview-empty-agent",
    });
    const { facade } = await createRouteCMatrixFacadeHarness({ binding });

    const emptyResponse = await routeCMatrixTranscriptPreviewRequest({
      facade,
      sessionId: binding.host_session_id,
      mode: "resume",
      limit: 20,
    });
    assert(
      emptyResponse.status === 200,
      `expected empty preview 200, got ${emptyResponse.status}`
    );
    assert(
      emptyResponse.body.source === ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
      "expected Host Matrix facade source for empty preview"
    );
    assert(
      emptyResponse.body.durable_matrix_source === ROUTEC_MATRIX_DURABLE_SOURCE,
      "expected durable Host-owned Matrix source for empty preview"
    );
    assert(
      Array.isArray(emptyResponse.body.rows),
      "expected empty preview rows array"
    );
    assert(
      emptyResponse.body.rows.length === 0,
      `expected empty rows, got ${emptyResponse.body.rows.length}`
    );
    assert(
      emptyResponse.body.event_count === 0,
      `expected event_count 0, got ${emptyResponse.body.event_count}`
    );
    assert(
      emptyResponse.body.empty_reason === "no_displayable_matrix_timeline_rows",
      `unexpected empty reason ${emptyResponse.body.empty_reason}`
    );
    assert(
      emptyResponse.body.mutation_performed === false,
      "empty preview must be no-mutation"
    );
    assert(
      emptyResponse.body.session_created === false,
      "empty preview must not create session"
    );
    assert(
      emptyResponse.body.provider_started === false,
      "empty preview must not start provider"
    );

    const missingResponse = await routeCMatrixTranscriptPreviewRequest({
      facade,
      sessionId: "routec-preview-missing-binding",
      mode: "resume",
      limit: 20,
    });
    assert(
      missingResponse.status === 404,
      `expected missing binding 404, got ${missingResponse.status}`
    );
    assert(
      missingResponse.body.ok === false,
      "expected missing binding ok false"
    );
    assert(
      missingResponse.body.source === ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
      "expected redacted source on missing binding"
    );
    assert(
      missingResponse.body.error_code === "missing_room_binding",
      `unexpected error_code ${missingResponse.body.error_code}`
    );
    assert(
      missingResponse.body.mutation_performed === false,
      "missing binding preview must be no-mutation"
    );
    assert(
      missingResponse.body.host_db_transcript_product_truth === false,
      "missing binding must not claim Host DB truth"
    );
  }
);

await testAsync(
  "Session Setup transcript preview reads durable Host-owned Matrix JSON timeline rows after memory clear",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-preview-durable-json-session",
      agentId: "routec-preview-durable-json-agent",
      provider: "codex",
    });
    const { facade } = await createRouteCMatrixFacadeHarness({
      binding,
      provider: "codex",
    });
    const codexActor = getRequiredRouteCActor(binding, "assistant:codex");
    const durableEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-preview-durable-json",
      senderMatrixUserId: codexActor.matrix_user_id,
      senderActorKey: "assistant:codex",
      content: buildOysterunSemanticMatrixContent({
        semanticType: "message.assistant",
        category: "message.assistant",
        body: "durable Host Matrix JSON row must preview",
        correlation: {
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
        },
      }),
    });
    clearRouteCMatrixReadAuthorityForTests();

    const response = await routeCMatrixTranscriptPreviewRequest({
      facade,
      sessionId: binding.host_session_id,
      mode: "resume",
      limit: 20,
    });
    assert(
      response.status === 200,
      `expected durable JSON preview 200, got ${response.status}`
    );
    assert(
      response.body.read_authority_source ===
        ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
      "expected read authority source on durable JSON preview"
    );
    assert(
      response.body.durable_matrix_source === ROUTEC_MATRIX_DURABLE_SOURCE,
      "expected durable source on durable JSON preview"
    );
    assert(
      response.body.storage_adapter_call_graph_used === true,
      "durable JSON preview must disclose storage adapter read"
    );
    assert(
      response.body.memory_authority_cache_used === false,
      "durable JSON preview must not depend on memory cache"
    );
    assert(
      response.body.rows.length === 1,
      `expected one durable row, got ${response.body.rows.length}`
    );
    assert(
      response.body.rows[0].body_preview ===
        "durable Host Matrix JSON row must preview",
      `unexpected durable preview row ${response.body.rows[0].body_preview}`
    );
    const encoded = JSON.stringify(response.body);
    assert(
      encoded.includes("durable Host Matrix JSON row must preview"),
      "preview must expose durable Host-owned Matrix transcript body"
    );
    assert(
      !encoded.includes(durableEventId),
      "preview must not expose durable raw event id"
    );
  }
);

await testAsync(
  "Session Setup transcript preview skips empty body rows without Host Owner fallback",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-preview-empty-body-guard-session",
      agentId: "routec-preview-empty-body-guard-agent",
      provider: "codex",
    });
    const { facade } = await createRouteCMatrixFacadeHarness({
      binding,
      provider: "codex",
    });
    const humanActor = getRequiredRouteCActor(binding, "human");
    const emptyBodyEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-preview-empty-body-guard",
      senderMatrixUserId: humanActor.matrix_user_id,
      senderActorKey: "human",
      content: {
        msgtype: "m.text",
        body: "   ",
      },
    });
    clearRouteCMatrixReadAuthorityForTests();

    const response = await routeCMatrixTranscriptPreviewRequest({
      facade,
      sessionId: binding.host_session_id,
      mode: "resume",
      limit: 20,
    });
    assert(
      response.status === 200,
      `expected empty-body guard preview 200, got ${response.status}`
    );
    assert(
      response.body.rows.length === 0,
      `expected empty-body row to be skipped, got ${response.body.rows.length}`
    );
    assert(
      response.body.empty_reason === "no_displayable_matrix_timeline_rows",
      `unexpected empty reason ${response.body.empty_reason}`
    );
    const encoded = JSON.stringify(response.body);
    assert(
      !encoded.includes("Matrix timeline event"),
      "preview must not synthesize generic Matrix timeline fallback"
    );
    assert(
      !encoded.includes("Host Owner"),
      "preview must not synthesize empty Host Owner row"
    );
    assert(
      !encoded.includes(emptyBodyEventId),
      "preview must not expose raw empty-body event id"
    );
    assert(
      response.body.mutation_performed === false,
      "empty-body guard preview must be read-only"
    );
  }
);

await testAsync(
  "Route C Matrix media upload maps content_uri to saved_path without Matrix send side effects and downloads bytes",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-media-upload-session",
      agentId: "routec-media-upload-agent",
    });
    const { facade, accessToken } = await createRouteCMatrixFacadeHarness({
      binding,
    });
    const uploadBytes = Buffer.from("routec-p17-media-upload-bytes\n");
    const uploadResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "POST",
      path: "/_matrix/media/v3/upload?filename=routec-p17-proof.txt",
      rawBody: uploadBytes,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
    assert(
      uploadResponse.status === 200,
      `expected media upload 200, got ${uploadResponse.status}`
    );
    assert(
      /^mxc:\/\/[^/]+\/[A-Za-z0-9]+$/.test(uploadResponse.body.content_uri),
      `expected mxc content_uri, got ${uploadResponse.body.content_uri}`
    );
    assert(
      uploadResponse.body.saved_path &&
        existsSync(uploadResponse.body.saved_path),
      "expected uploaded bytes to be stored at saved_path"
    );
    assert(
      readFileSync(uploadResponse.body.saved_path).equals(uploadBytes),
      "expected saved_path bytes to match upload body"
    );
    assert(
      uploadResponse.body.sha256 ===
        createHash("sha256").update(uploadBytes).digest("hex"),
      "expected upload response sha256 to match bytes"
    );
    assert(
      uploadResponse.body.matrix_event_committed === false &&
        uploadResponse.body.provider_delivery_attempted === false &&
        uploadResponse.body.assistant_turn_created === false &&
        uploadResponse.body.host_outbox_correlation_created === false &&
        uploadResponse.body.chat_session_row_created === false &&
        uploadResponse.body.cinny_timeline_row_created === false,
      "byte upload must not create Matrix timeline, provider, outbox, chat, or Cinny side effects"
    );
    const mediaStore = readRouteCMatrixMediaStore();
    const storedEntry =
      mediaStore.media_by_content_uri[uploadResponse.body.content_uri];
    assert(storedEntry, "expected content_uri to saved_path mapping");
    assert(
      storedEntry.saved_path === uploadResponse.body.saved_path,
      "expected store mapping saved_path to match upload response"
    );
    assert(
      storedEntry.host_session_id === binding.host_session_id &&
        storedEntry.matrix_room_id === binding.matrix_room_id,
      "expected media mapping to remain bound to the Host session and Matrix room"
    );

    const timeline = await readRouteCMatrixStorageTimeline({ binding });
    assert(
      timeline.length === 0,
      `expected media upload not to mutate Matrix timeline, got ${timeline.length} events`
    );
    const previewResponse = await routeCMatrixTranscriptPreviewRequest({
      facade,
      sessionId: binding.host_session_id,
      mode: "resume",
      limit: 20,
    });
    assert(
      previewResponse.status === 200,
      `expected preview 200 after upload, got ${previewResponse.status}`
    );
    assert(
      previewResponse.body.rows.length === 0,
      `expected media upload not to create read-authority rows, got ${previewResponse.body.rows.length}`
    );

    const downloadPath = `/_matrix/media/v3/download/${encodeURIComponent(
      uploadResponse.body.server_name
    )}/${encodeURIComponent(uploadResponse.body.media_id)}`;
    const downloadResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: downloadPath,
    });
    assert(
      downloadResponse.status === 200,
      `expected media download 200, got ${downloadResponse.status}`
    );
    assert(
      Buffer.isBuffer(downloadResponse.buffer) &&
        downloadResponse.buffer.equals(uploadBytes),
      "expected downloaded bytes to match uploaded bytes"
    );
    assert(
      downloadResponse.body.routec_media_mapping_resolved === true &&
        downloadResponse.body.saved_path === uploadResponse.body.saved_path,
      "expected download proof to resolve content_uri to saved_path"
    );
    const downloadWithQueryTokenResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken: null,
      method: "GET",
      path: `${downloadPath}?access_token=${encodeURIComponent(accessToken)}`,
    });
    assert(
      downloadWithQueryTokenResponse.status === 401,
      `expected media download query access_token rejection 401, got ${downloadWithQueryTokenResponse.status}`
    );

    const thumbnailPath = `/_matrix/media/v3/thumbnail/${encodeURIComponent(
      uploadResponse.body.server_name
    )}/${encodeURIComponent(
      uploadResponse.body.media_id
    )}?width=400&height=300&method=scale&access_token=${encodeURIComponent(
      accessToken
    )}`;
    const thumbnailResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken: null,
      method: "GET",
      path: thumbnailPath,
    });
    assert(
      thumbnailResponse.status === 401,
      `expected media thumbnail query access_token rejection 401, got ${thumbnailResponse.status}`
    );

    const missingResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: "/_matrix/media/v3/download/oysterun.local/missing_media_id",
    });
    assert(
      missingResponse.status === 404,
      `expected missing media 404, got ${missingResponse.status}`
    );
    assert(
      missingResponse.body.errcode === "M_NOT_FOUND",
      `expected M_NOT_FOUND for missing media, got ${missingResponse.body.errcode}`
    );
  }
);

await testAsync(
  "Route C Matrix media Send commits one media event and one saved_path provider prompt",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-media-send-commit-session",
      agentId: "routec-media-send-commit-agent",
    });
    const { facade, accessToken, providerDeliveries } =
      await createRouteCMatrixFacadeHarness({
        binding,
      });
    const uploadBytes = Buffer.from("routec-p17-media-send-commit-bytes\n");
    const uploadResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "POST",
      path: "/_matrix/media/v3/upload?filename=routec-p17-send-proof.png",
      rawBody: uploadBytes,
      headers: { "content-type": "image/png" },
    });
    assert(
      uploadResponse.status === 200,
      `expected media upload 200, got ${uploadResponse.status}`
    );
    assert(
      providerDeliveries.length === 0,
      `byte upload must not create provider delivery, got ${providerDeliveries.length}`
    );
    let timeline = await readRouteCMatrixStorageTimeline({ binding });
    assert(
      timeline.length === 0,
      `byte upload must not create Matrix events, got ${timeline.length}`
    );

    const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
    const sendPath = `/_matrix/client/v3/rooms/${encodedRoomId}/send/m.room.message/routec-media-send-commit`;
    const mediaContent = {
      msgtype: "m.image",
      body: "attachment context",
      filename: "routec-p17-send-proof.png",
      url: uploadResponse.body.content_uri,
      info: {
        mimetype: "image/png",
        size: uploadResponse.body.byte_size,
      },
      "org.oysterun.media.v1": {
        routec_phase17_3_media_send_commit: true,
        content_uri: uploadResponse.body.content_uri,
        saved_path: uploadResponse.body.saved_path,
        saved_path_source: uploadResponse.body.saved_path_source,
        filename: "routec-p17-send-proof.png",
        provider_prompt_shape:
          "[Attached files]\\n<saved_path>\\n\\nUser message:\\n<caption/text>",
        split_text_event_created: false,
      },
    };
    const sendResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "PUT",
      path: sendPath,
      body: mediaContent,
    });
    assert(
      sendResponse.status === 200,
      `expected media send 200, got ${sendResponse.status}`
    );
    assert(
      typeof sendResponse.body.event_id === "string",
      "expected media Send to return a Matrix event id"
    );

    timeline = await readRouteCMatrixStorageTimeline({ binding });
    assert(
      timeline.length === 1,
      `expected exactly one Matrix media event, got ${timeline.length}`
    );
    assert(
      timeline[0].content.msgtype === "m.image" &&
        timeline[0].content.url === uploadResponse.body.content_uri &&
        timeline[0].content.body === "attachment context",
      "expected the single Matrix event to be the uploaded media message"
    );
    assert(
      !timeline.some(
        (event) =>
          event.content.msgtype === "m.text" &&
          event.content.body === "attachment context"
      ),
      "media Send must not create a duplicate split text event"
    );
    assert(
      providerDeliveries.length === 1,
      `expected exactly one provider delivery, got ${providerDeliveries.length}`
    );
    const expectedProviderPrompt = `[Attached files]\n${uploadResponse.body.saved_path}\n\nUser message:\nattachment context`;
    assert(
      providerDeliveries[0].text === expectedProviderPrompt,
      `expected saved_path provider prompt, got ${providerDeliveries[0].text}`
    );
    assert(
      providerDeliveries[0].providerText === expectedProviderPrompt,
      "expected provider-facing prompt to use saved_path attachment shape without split text"
    );
  }
);

await testAsync(
  "P160 Route C Matrix multi-media Send commits one product event and one saved_path provider prompt",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-multi-media-send-session",
      agentId: "routec-multi-media-send-agent",
    });
    const { facade, accessToken, providerDeliveries } =
      await createRouteCMatrixFacadeHarness({
        binding,
      });
    const firstUploadResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "POST",
      path: "/_matrix/media/v3/upload?filename=routec-p29-first.png",
      rawBody: Buffer.from("routec-p29-first\n"),
      headers: { "content-type": "image/png" },
    });
    const secondUploadResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "POST",
      path: "/_matrix/media/v3/upload?filename=routec-p29-second.txt",
      rawBody: Buffer.from("routec-p29-second\n"),
      headers: { "content-type": "text/plain" },
    });
    assert(firstUploadResponse.status === 200, "expected first upload 200");
    assert(secondUploadResponse.status === 200, "expected second upload 200");

    const groupId = "routec-p29-static-group";
    const attachments = [
      {
        index: 0,
        filename: "routec-p29-first.png",
        content_uri: firstUploadResponse.body.content_uri,
        saved_path: firstUploadResponse.body.saved_path,
        saved_path_source: firstUploadResponse.body.saved_path_source,
        mimetype: "image/png",
        byte_size: firstUploadResponse.body.byte_size,
        sha256: firstUploadResponse.body.sha256,
        msgtype: "m.image",
        info: {
          mimetype: "image/png",
          size: firstUploadResponse.body.byte_size,
        },
      },
      {
        index: 1,
        filename: "routec-p29-second.txt",
        content_uri: secondUploadResponse.body.content_uri,
        saved_path: secondUploadResponse.body.saved_path,
        saved_path_source: secondUploadResponse.body.saved_path_source,
        mimetype: "text/plain",
        byte_size: secondUploadResponse.body.byte_size,
        sha256: secondUploadResponse.body.sha256,
        msgtype: "m.file",
        info: {
          mimetype: "text/plain",
          size: secondUploadResponse.body.byte_size,
        },
      },
    ];
    const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
    void groupId;
    const sendResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "PUT",
      path: `/_matrix/client/v3/rooms/${encodedRoomId}/send/m.room.message/routec-p160-multi-media`,
      body: {
        msgtype: "org.oysterun.multi_media",
        body: "shared caption",
        "org.oysterun.media.v1": {
          contract: "routec_multi_media_product_message_v1",
          routec_phase160_multi_media_product_message: true,
          one_explicit_send_commits_one_matrix_media_event: true,
          one_explicit_send_commits_one_matrix_media_event_per_file: false,
          upload_occurs_only_during_explicit_send: true,
          split_text_event_created: false,
          provider_prompt_user_message: "shared caption",
          attachments,
          attachment_count: 2,
          caption: {
            body: "shared caption",
            formatted_body: null,
            link_annotations: [],
          },
        },
      },
    });
    assert(sendResponse.status === 200, "expected multi-media product send 200");
    const timeline = await readRouteCMatrixStorageTimeline({ binding });
    assert(timeline.length === 1, `expected one multi-media event, got ${timeline.length}`);
    assert(
      timeline[0].content.msgtype === "org.oysterun.multi_media" &&
        timeline[0].content["org.oysterun.media.v1"]?.contract ===
          "routec_multi_media_product_message_v1",
      "expected one committed P160 custom multi-media Matrix event"
    );
    assert(
      timeline[0].content["org.oysterun.media.v1"].attachments[0].content_uri ===
        firstUploadResponse.body.content_uri &&
        timeline[0].content["org.oysterun.media.v1"].attachments[1].content_uri ===
          secondUploadResponse.body.content_uri,
      "expected one Matrix event to preserve ordered attachment content URIs"
    );
    assert(
      providerDeliveries.length === 1,
      `expected one provider delivery for whole multi-media Send, got ${providerDeliveries.length}`
    );
    const expectedProviderPrompt = `[Attached files]\n${firstUploadResponse.body.saved_path}\n${secondUploadResponse.body.saved_path}\n\nUser message:\nshared caption`;
    assert(
      providerDeliveries[0].text === expectedProviderPrompt,
      `expected grouped saved_path provider prompt, got ${providerDeliveries[0].text}`
    );
    assert(
      providerDeliveries[0].providerText === expectedProviderPrompt,
      "expected grouped provider-facing prompt to include every attachment once"
    );
    assert(
      providerDeliveries[0].serverEventId === sendResponse.body.event_id,
      "expected provider delivery to be sourced from the one multi-media event id"
    );
  }
);

await testAsync(
  "P160 Route C Matrix multi-media invalid attachment failure does not create provider delivery",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-multi-media-partial-failure-session",
      agentId: "routec-multi-media-partial-failure-agent",
    });
    const { facade, accessToken, providerDeliveries } =
      await createRouteCMatrixFacadeHarness({
        binding,
      });
    const uploadResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "POST",
      path: "/_matrix/media/v3/upload?filename=routec-p29-partial.png",
      rawBody: Buffer.from("routec-p29-partial\n"),
      headers: { "content-type": "image/png" },
    });
    assert(uploadResponse.status === 200, "expected upload 200");
    const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
    const failedFinalResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "PUT",
      path: `/_matrix/client/v3/rooms/${encodedRoomId}/send/m.room.message/routec-p160-invalid-attachment`,
      body: {
        msgtype: "org.oysterun.multi_media",
        body: "shared caption",
        "org.oysterun.media.v1": {
          contract: "routec_multi_media_product_message_v1",
          routec_phase160_multi_media_product_message: true,
          attachments: [
            {
              index: 0,
              filename: "routec-p29-partial.png",
              content_uri: uploadResponse.body.content_uri,
              saved_path: "/wrong/saved/path.png",
              mimetype: "image/png",
              byte_size: uploadResponse.body.byte_size,
              info: { mimetype: "image/png", size: uploadResponse.body.byte_size },
            },
            {
              index: 1,
              filename: "routec-p29-missing.png",
              content_uri: uploadResponse.body.content_uri,
              mimetype: "image/png",
              byte_size: uploadResponse.body.byte_size,
              info: { mimetype: "image/png", size: uploadResponse.body.byte_size },
            },
          ],
          caption: {
            body: "shared caption",
            formatted_body: null,
            link_annotations: [],
          },
        },
      },
    });
    assert(
      failedFinalResponse.status === 400,
      `expected invalid grouped final send 400, got ${failedFinalResponse.status}`
    );
    assert(
      providerDeliveries.length === 0,
      `failed grouped final send must not create provider delivery, got ${providerDeliveries.length}`
    );
  }
);

await setupThrough(27);
await testAsync(
  "deprecated /session/uploads/content route is disabled",
  async () => {
    const response = await fetchDashboardJson(
      routeTestServer.baseURL,
      `/session/uploads/content?agent_id=route-agent-a&path=${encodeURIComponent(
        routeAgentAUpload.saved_path
      )}`,
      routeTestToken
    );
    assert(response.status === 410, `expected 410, got ${response.status}`);
    assert(
      response.body.code === "session_uploads_deprecated",
      `expected session_uploads_deprecated, got ${response.body.code}`
    );
  }
);

await testAsync("deprecated /session/uploads route is disabled", async () => {
  const response = await fetchDashboardPostJson(
    routeTestServer.baseURL,
    "/session/uploads",
    routeTestToken,
    { session_id: "route-session-paged" }
  );
  assert(response.status === 410, `expected 410, got ${response.status}`);
  assert(
    response.body.code === "session_uploads_deprecated",
    `expected session_uploads_deprecated, got ${response.body.code}`
  );
});

await testAsync("dev/file classifies markdown previews", async () => {
  const markdownFilePath = join(routeDefaultBrowseRoot, "README.md");
  const response = await fetchDashboardJson(
    routeTestServer.baseURL,
    `/dev/file?path=${encodeURIComponent(markdownFilePath)}`,
    routeTestToken
  );
  assert(response.status === 200, `expected 200, got ${response.status}`);
  assert(
    response.body.preview_kind === "markdown",
    `expected markdown preview, got ${response.body.preview_kind}`
  );
  assert(
    response.body.language === "markdown",
    `expected markdown language, got ${response.body.language}`
  );
  assert(
    response.body.text_available === true,
    "expected markdown text to be available"
  );
  assert(
    response.body.asset_root_path === realpathSync(routeDefaultBrowseRoot),
    `expected markdown asset root ${realpathSync(
      routeDefaultBrowseRoot
    )}, got ${response.body.asset_root_path}`
  );
  assert(
    response.body.asset_relative_path === "README.md",
    `expected markdown asset relative path README.md, got ${response.body.asset_relative_path}`
  );
  assert(
    response.body.content.includes("# Preview"),
    "expected markdown content in preview body"
  );
  assert(
    Array.isArray(response.body.link_annotations),
    "expected markdown preview link_annotations array"
  );
  assert(
    response.body.link_annotations.length === 4,
    `expected 4 markdown preview annotations, got ${response.body.link_annotations.length}`
  );
  assert(
    response.body.link_annotations.some(
      (entry) =>
        entry.target.includes("/app/file-preview?path=") &&
        entry.raw_text === "docs/notes.md"
    ),
    `expected preview file annotation, got ${JSON.stringify(
      response.body.link_annotations
    )}`
  );
  assert(
    response.body.link_annotations.some(
      (entry) =>
        entry.source === "plain_path" &&
        entry.target === "/sites/route-agent-a/reports/detail/"
    ),
    `expected preview site annotation, got ${JSON.stringify(
      response.body.link_annotations
    )}`
  );
  assert(
    response.body.link_annotations.some(
      (entry) =>
        entry.source === "markdown_link" &&
        entry.display_text === "Site detail" &&
        entry.target === "/sites/route-agent-a/reports/detail/"
    ),
    `expected preview markdown site annotation, got ${JSON.stringify(
      response.body.link_annotations
    )}`
  );
  assert(
    response.body.link_annotations.some(
      (entry) => entry.target === "https://example.com/docs"
    ),
    `expected preview external annotation, got ${JSON.stringify(
      response.body.link_annotations
    )}`
  );
});

await testAsync(
  "dev/file classifies code previews with language metadata",
  async () => {
    const response = await fetchDashboardJson(
      routeTestServer.baseURL,
      `/dev/file?path=${encodeURIComponent(
        join(routeDefaultBrowseRoot, "sample.py")
      )}`,
      routeTestToken
    );
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      response.body.preview_kind === "code",
      `expected code preview, got ${response.body.preview_kind}`
    );
    assert(
      response.body.language === "python",
      `expected python language, got ${response.body.language}`
    );
    assert(
      response.body.text_available === true,
      "expected code text to be available"
    );
    assert(
      response.body.content.includes("print('oysterun')"),
      "expected code content in preview body"
    );
  }
);

await testAsync(
  "dev/file classifies html previews and returns html root metadata",
  async () => {
    const htmlFilePath = join(routeHtmlDir, "index.html");
    const response = await fetchDashboardJson(
      routeTestServer.baseURL,
      `/dev/file?path=${encodeURIComponent(htmlFilePath)}`,
      routeTestToken
    );
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      response.body.preview_kind === "html",
      `expected html preview, got ${response.body.preview_kind}`
    );
    assert(
      response.body.language === "html",
      `expected html language, got ${response.body.language}`
    );
    assert(
      response.body.asset_root_path === realpathSync(routeDefaultBrowseRoot),
      `expected html asset root ${realpathSync(routeDefaultBrowseRoot)}, got ${
        response.body.asset_root_path
      }`
    );
    assert(
      response.body.asset_relative_path === "html-site/index.html",
      `expected html asset relative path html-site/index.html, got ${response.body.asset_relative_path}`
    );
  }
);

await testAsync(
  "dev/file classifies svg as image instead of code",
  async () => {
    const imageFilePath = join(routeDefaultBrowseRoot, "vector.svg");
    const response = await fetchDashboardJson(
      routeTestServer.baseURL,
      `/dev/file?path=${encodeURIComponent(imageFilePath)}`,
      routeTestToken
    );
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      response.body.preview_kind === "image",
      `expected image preview, got ${response.body.preview_kind}`
    );
    assert(
      response.body.language === null,
      `expected null language, got ${response.body.language}`
    );
    assert(
      response.body.text_available === false,
      "expected svg preview to disable text"
    );
  }
);

await testAsync(
  "dev/file marks binary previews as unsupported without raw text content",
  async () => {
    const response = await fetchDashboardJson(
      routeTestServer.baseURL,
      `/dev/file?path=${encodeURIComponent(
        join(routeDefaultBrowseRoot, "binary.bin")
      )}`,
      routeTestToken
    );
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      response.body.preview_kind === "unsupported",
      `expected unsupported preview, got ${response.body.preview_kind}`
    );
    assert(
      response.body.text_available === false,
      "expected binary preview to disable text"
    );
    assert(
      response.body.content === "",
      `expected empty content for unsupported preview, got ${response.body.content}`
    );
    assert(
      response.body.unsupported_reason ===
        "Binary file preview is not supported: binary.bin",
      `unexpected unsupported reason: ${response.body.unsupported_reason}`
    );
  }
);

await testAsync(
  "P588 dev/file marks a PDF (even an ASCII-only one) as a pdf preview without text content",
  async () => {
    const response = await fetchDashboardJson(
      routeTestServer.baseURL,
      `/dev/file?path=${encodeURIComponent(
        join(routeDefaultBrowseRoot, "ascii.pdf")
      )}`,
      routeTestToken
    );
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      response.body.preview_kind === "pdf",
      `expected pdf preview, got ${response.body.preview_kind}`
    );
    assert(response.body.content_type === "application/pdf", `unexpected content type ${response.body.content_type}`);
    assert(response.body.text_available === false, "expected pdf preview to disable text");
    assert(response.body.content === "", "expected no text content for a pdf preview");
    assert(response.body.unsupported_reason === null, "expected no unsupported reason for a pdf");
  }
);

await testAsync(
  "dev/file keeps large text previews bounded and marks them truncated",
  async () => {
    const response = await fetchDashboardJson(
      routeTestServer.baseURL,
      `/dev/file?path=${encodeURIComponent(
        join(routeDefaultBrowseRoot, "large_sample.py")
      )}`,
      routeTestToken
    );
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      response.body.preview_kind === "code",
      `expected code preview, got ${response.body.preview_kind}`
    );
    assert(
      response.body.truncated === true,
      "expected large preview to be truncated"
    );
    assert(
      response.body.content.length > 0,
      "expected truncated preview content to remain non-empty"
    );
    assert(
      response.body.content.length <
        readFileSync(join(routeDefaultBrowseRoot, "large_sample.py"), "utf-8")
          .length,
      "expected preview content to be shorter than full file"
    );
  }
);

await testAsync(
  "dev/file-text returns full text content for copy operations",
  async () => {
    const filePath = join(routeDefaultBrowseRoot, "large_sample.py");
    const fullContent = readFileSync(filePath, "utf-8");
    const response = await fetchDashboardJson(
      routeTestServer.baseURL,
      `/dev/file-text?path=${encodeURIComponent(filePath)}`,
      routeTestToken
    );
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      response.body.preview_kind === "code",
      `expected code preview kind, got ${response.body.preview_kind}`
    );
    assert(
      response.body.content === fullContent,
      "expected full text content instead of truncated preview content"
    );
    assert(
      response.body.content.length > 5000,
      "expected large file content to remain intact"
    );
  }
);

await testAsync("dev/file-text rejects unsupported binary files", async () => {
  const response = await fetchDashboardJson(
    routeTestServer.baseURL,
    `/dev/file-text?path=${encodeURIComponent(
      join(routeDefaultBrowseRoot, "binary.bin")
    )}`,
    routeTestToken
  );
  assert(response.status === 400, `expected 400, got ${response.status}`);
  assert(
    response.body.error ===
      "Text content is not available for this file: binary.bin",
    `unexpected error: ${response.body.error}`
  );
});

await testAsync("dev/file-text rejects directory paths", async () => {
  const response = await fetchDashboardJson(
    routeTestServer.baseURL,
    `/dev/file-text?path=${encodeURIComponent(routeDefaultBrowseRoot)}`,
    routeTestToken
  );
  assert(response.status === 400, `expected 400, got ${response.status}`);
  assert(
    response.body.error === `Path is not a file: ${routeDefaultBrowseRoot}`,
    `unexpected error: ${response.body.error}`
  );
});

await testAsync(
  "P118 dev/file-download fails closed for invalid paths and files over 50 MiB",
  async () => {
    const missingPath = join(routeDefaultBrowseRoot, "missing-download.txt");
    const missing = await fetchDevFileDownload(routeTestServer.baseURL, {
      path: missingPath,
      token: routeTestToken,
    });
    assert(missing.status === 400, `expected missing 400, got ${missing.status}`);
    assert(
      missing.body.error === `File does not exist: ${missingPath}`,
      `unexpected missing error ${missing.body.error}`
    );
    const directory = await fetchDevFileDownload(routeTestServer.baseURL, {
      path: routeDefaultBrowseRoot,
      token: routeTestToken,
    });
    assert(
      directory.status === 400,
      `expected directory 400, got ${directory.status}`
    );
    assert(
      directory.body.error === `Path is not a file: ${routeDefaultBrowseRoot}`,
      `unexpected directory error ${directory.body.error}`
    );
    const overLimit = await fetchDevFileDownload(routeTestServer.baseURL, {
      path: routeOverLimitDownloadPath,
      token: routeTestToken,
    });
    assert(
      overLimit.status === 413,
      `expected over-limit 413, got ${overLimit.status}`
    );
    assert(
      overLimit.body.code === "file_download_size_limit",
      `unexpected over-limit code ${overLimit.body.code}`
    );
    assert(
      overLimit.body.max_bytes === 50 * 1024 * 1024,
      `unexpected max bytes ${overLimit.body.max_bytes}`
    );
    assert(
      overLimit.body.size_bytes === 50 * 1024 * 1024 + 1,
      `unexpected size bytes ${overLimit.body.size_bytes}`
    );
  }
);

await testAsync(
  "dev/fs route serves html and css assets within the declared root",
  async () => {
    const htmlResponse = await fetchDevFsAsset(routeTestServer.baseURL, {
      rootPath: routeHtmlDir,
      relativePath: "index.html",
      token: routeTestToken,
    });
    assert(
      htmlResponse.status === 200,
      `expected 200, got ${htmlResponse.status}`
    );
    assert(
      htmlResponse.contentType === "text/html; charset=utf-8",
      `unexpected html content type ${htmlResponse.contentType}`
    );
    assert(
      htmlResponse.cacheControl === "private, max-age=300",
      `unexpected cache control ${htmlResponse.cacheControl}`
    );
    assert(
      htmlResponse.buffer.toString("utf-8").includes("<h1>Preview</h1>"),
      "expected served html content"
    );

    const cssResponse = await fetchDevFsAsset(routeTestServer.baseURL, {
      rootPath: routeHtmlDir,
      relativePath: "style.css",
      token: routeTestToken,
    });
    assert(
      cssResponse.status === 200,
      `expected 200, got ${cssResponse.status}`
    );
    assert(
      cssResponse.contentType === "text/css; charset=utf-8",
      `unexpected css content type ${cssResponse.contentType}`
    );
    assert(
      cssResponse.buffer.toString("utf-8").includes("rgb(1, 2, 3)"),
      "expected served css content"
    );
  }
);

await testAsync(
  "dev/fs route returns 404 for missing assets inside the declared root",
  async () => {
    const response = await fetchDevFsAsset(routeTestServer.baseURL, {
      rootPath: routeHtmlDir,
      relativePath: "missing.css",
      token: routeTestToken,
    });
    assert(response.status === 404, `expected 404, got ${response.status}`);
    assert(
      response.body?.error ===
        `Preview asset does not exist: ${join(
          realpathSync(routeHtmlDir),
          "missing.css"
        )}`,
      `unexpected missing asset error: ${response.body?.error}`
    );
  }
);

await testAsync(
  "deliverables route does not resolve nested pages or assets",
  async () => {
    const nestedResponse = await fetchDeliverableAsset(
      routeTestServer.baseURL,
      {
        agentId: "route-agent-b",
        relativePath: "nested/page.html",
      }
    );
    assert(
      nestedResponse.status === 404,
      `expected 404, got ${nestedResponse.status}`
    );

    const cssResponse = await fetchDeliverableAsset(routeTestServer.baseURL, {
      agentId: "route-agent-b",
      relativePath: "assets/site.css",
    });
    assert(
      cssResponse.status === 404,
      `expected 404, got ${cssResponse.status}`
    );
    assert(
      !cssResponse.text.includes("rgb(7, 8, 9)"),
      "removed route must not serve CSS"
    );
  }
);

await testAsync(
  "sites route redirects bare directory paths to trailing slash",
  async () => {
    const response = await fetch(
      `${routeTestServer.siteURL}/sites/route-agent-b`,
      {
        redirect: "manual",
      }
    );
    assert(response.status === 302, `expected 302, got ${response.status}`);
    assert(
      response.headers.get("location") === "/sites/route-agent-b/",
      `unexpected location ${response.headers.get("location")}`
    );
  }
);

test("P603: one byte range per request; malformed or several ranges send the whole file", () => {
  deepStrictEqual(resolveSingleByteRange(undefined, 10), { kind: "full" });
  deepStrictEqual(resolveSingleByteRange("bytes=0-1", 10), { kind: "partial", start: 0, end: 1 });
  deepStrictEqual(resolveSingleByteRange("bytes=4-", 10), { kind: "partial", start: 4, end: 9 });
  deepStrictEqual(resolveSingleByteRange("bytes=-3", 10), { kind: "partial", start: 7, end: 9 });
  deepStrictEqual(resolveSingleByteRange("bytes=-30", 10), { kind: "partial", start: 0, end: 9 });
  deepStrictEqual(resolveSingleByteRange("bytes=8-99", 10), { kind: "partial", start: 8, end: 9 });
  deepStrictEqual(resolveSingleByteRange("bytes=10-", 10), { kind: "unsatisfiable" });
  deepStrictEqual(resolveSingleByteRange("bytes=-0", 10), { kind: "unsatisfiable" });
  for (const ignored of ["bytes=0-1,4-5", "items=0-1", "bytes=5-2", "bytes=-", "bytes=a-b"]) {
    deepStrictEqual(resolveSingleByteRange(ignored, 10), { kind: "full" }, ignored);
  }
});

await testAsync(
  "P603: website videos have their real type and answer byte ranges (206 and 416)",
  async () => {
    const video = Buffer.from(Array.from({ length: 64 }, (_, index) => index));
    writeFileSync(join(routeDeliverableRootB, "clip.mp4"), video);
    writeFileSync(join(routeDeliverableRootB, "clip.webm"), video);
    const url = `${routeTestServer.siteURL}/sites/route-agent-b/clip.mp4`;
    const full = await fetch(url);
    assert(full.status === 200, `expected 200, got ${full.status}`);
    assert(full.headers.get("content-type") === "video/mp4", full.headers.get("content-type"));
    assert(full.headers.get("accept-ranges") === "bytes", "full response advertises byte ranges");
    assert(Buffer.from(await full.arrayBuffer()).equals(video), "full body");
    const webm = await fetch(`${routeTestServer.siteURL}/sites/route-agent-b/clip.webm`);
    assert(webm.headers.get("content-type") === "video/webm", webm.headers.get("content-type"));
    await webm.arrayBuffer();
    const probe = await fetch(url, { headers: { Range: "bytes=0-1" } });
    assert(probe.status === 206, `expected 206, got ${probe.status}`);
    assert(probe.headers.get("content-range") === "bytes 0-1/64", probe.headers.get("content-range"));
    assert(probe.headers.get("content-type") === "video/mp4", "partial keeps the video type");
    assert(Buffer.from(await probe.arrayBuffer()).equals(video.subarray(0, 2)), "probe body");
    const seek = await fetch(url, { headers: { Range: "bytes=60-" } });
    assert(seek.status === 206 && seek.headers.get("content-range") === "bytes 60-63/64", "open-ended range");
    assert(Buffer.from(await seek.arrayBuffer()).equals(video.subarray(60)), "seek body");
    const outside = await fetch(url, { headers: { Range: "bytes=64-" } });
    assert(outside.status === 416, `expected 416, got ${outside.status}`);
    assert(outside.headers.get("content-range") === "bytes */64", outside.headers.get("content-range"));
    await outside.arrayBuffer();
    // Streaming from disk: a range on a large file returns exactly the slice, with its length.
    const large = Buffer.alloc(6 * 1024 * 1024);
    for (let index = 0; index < large.length; index += 4096) large.writeUInt32BE(index, index);
    writeFileSync(join(routeDeliverableRootB, "large.mp4"), large);
    const middle = await fetch(`${routeTestServer.siteURL}/sites/route-agent-b/large.mp4`, {
      headers: { Range: "bytes=3145728-3149823" },
    });
    assert(middle.status === 206, `expected 206, got ${middle.status}`);
    assert(middle.headers.get("content-length") === "4096", middle.headers.get("content-length"));
    assert(middle.headers.get("content-range") === `bytes 3145728-3149823/${large.length}`, "large range");
    assert(Buffer.from(await middle.arrayBuffer()).equals(large.subarray(3145728, 3149824)), "exact slice");
    const whole = await fetch(`${routeTestServer.siteURL}/sites/route-agent-b/large.mp4`);
    assert(whole.headers.get("content-length") === String(large.length), "full length");
    assert(Buffer.from(await whole.arrayBuffer()).equals(large), "full body streamed");
    // An unknown extension is still typed by sniffing its first bytes.
    writeFileSync(join(routeDeliverableRootB, "notes.unknownext"), "plain words\n");
    const sniffed = await fetch(`${routeTestServer.siteURL}/sites/route-agent-b/notes.unknownext`);
    assert(sniffed.headers.get("content-type") === "text/plain; charset=utf-8", sniffed.headers.get("content-type"));
    assert((await sniffed.text()) === "plain words\n", "sniffed body");
    // The website route never reads a whole file into memory.
    const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
    const siteFileSource = serverSource.slice(
      serverSource.indexOf("function resolveSiteAsset("),
      serverSource.indexOf("function buildAgentWebsiteMetadata(")
    );
    assert(!siteFileSource.includes("readFileSync"), "website files are streamed, not read whole");
    // The password site still refuses a ranged video request before unlocking.
    writeFileSync(join(routeDeliverableRootC, "clip.mp4"), video);
    const locked = await fetch(`${routeTestServer.siteURL}/sites/route-agent-c/clip.mp4`, {
      headers: { Range: "bytes=0-1" },
      redirect: "manual",
    });
    assert(locked.status === 401 || locked.status === 302, `locked site must refuse, got ${locked.status}`);
    assert(!locked.headers.get("content-range"), "locked site sends no range");
    await locked.arrayBuffer();
  }
);

await setupThrough(29);
await testAsync(
  "P731: normal App entry serves the document in a single request",
  async () => {
    for (const routePath of ["/app/", "/app", "/app/?view=1"]) {
      const response = await fetch(`${routeTestServer.baseURL}${routePath}`, { redirect: "manual" });
      assert(response.status === 200, `expected the document for ${routePath}, got ${response.status}`);
      assert((await response.text()).includes('id="root"'), "expected the App document");
    }
  }
);

await testAsync(
  "nested /app routes serve the same dashboard HTML payload",
  async () => {
    const expectedPayload = JSON.stringify(
      hostConfig.getDefaultSessionDefaults()
    );
    const expectedAllowedPathsPayload = JSON.stringify(
      hostConfig.getDefaultSharedAllowedPaths()
    );
    const expectedHostTimezonePayload = JSON.stringify(getHostSystemTimezone());
    for (const routePath of [
      "/app/",
      "/app/explorer",
      "/app/file-preview?path=/tmp/demo.md&mode=raw",
      "/app/settings",
    ]) {
      const response = await fetch(`${routeTestServer.baseURL}${routePath}`);
      const html = await response.text();
      assert(
        response.status === 200,
        `expected 200 for ${routePath}, got ${response.status}`
      );
      assert(
        extractDashboardJsonScript(
          html,
          "host-default-session-defaults-json"
        ) === expectedPayload,
        `expected canonical Host defaults in ${routePath}`
      );
      assert(
        extractDashboardJsonScript(
          html,
          "host-default-shared-allowed-paths-json"
        ) === expectedAllowedPathsPayload,
        `expected canonical shared allowed paths in ${routePath}`
      );
      assert(
        extractDashboardJsonScript(html, "host-system-timezone-json") ===
          expectedHostTimezonePayload,
        `expected canonical Host timezone in ${routePath}`
      );
    }
  }
);

await testAsync(
  "dev/folders hides dotfiles when show_hidden_files is false",
  async () => {
    hostConfig.writeConfig({
      default_browse_path: routeDefaultBrowseRoot,
      show_hidden_files: false,
    });
    const response = await fetch(
      `${routeTestServer.baseURL}/dev/folders?limit=20`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(
      response.status === 200,
      `expected 200, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      !body.entries.some((entry) => entry.name === ".hidden-folder"),
      "did not expect hidden directory when show_hidden_files is false"
    );
    assert(
      !body.entries.some((entry) => entry.name === ".env"),
      "did not expect hidden file when show_hidden_files is false"
    );
    assert(
      body.entries.some((entry) => entry.name === "folder-a"),
      "expected visible directory to remain listed"
    );
    assert(
      body.entries.some((entry) => entry.name === "notes.txt"),
      "expected visible file to remain listed"
    );

    hostConfig.writeConfig({ show_hidden_files: true });
  }
);

test("Route C web-chat user rows render Host-classified asset and site annotations only", () => {
  const renderBodySource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/components/message/RenderBody.tsx"
    ),
    "utf-8"
  );
  const renderContentSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/components/RenderMessageContent.tsx"
    ),
    "utf-8"
  );
  const roomTimelineSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"
    ),
    "utf-8"
  );
  const markdownInlineRulesSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/plugins/markdown/inline/rules.ts"
    ),
    "utf-8"
  );
  const hostClientSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf-8"
  );
  const semanticRendererSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx"),
    "utf-8"
  );
  const reactCustomHtmlParserSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/plugins/react-custom-html-parser.tsx"
    ),
    "utf-8"
  );
  const matrixFacadeSource = readFileSync(
    join(__dirname, "..", "host-service/matrix-facade.mjs"),
    "utf-8"
  );
  const routeCLinkAnnotationPolicySource = readFileSync(
    join(__dirname, "..", "host-service/routec-link-annotation-policy.mjs"),
    "utf-8"
  );
  const linkAnnotationsSource = readFileSync(
    join(__dirname, "..", "host-service/link-annotations.mjs"),
    "utf-8"
  );
  const transcriptStoreSource = readFileSync(
    join(__dirname, "..", "host-service/transcript-store.mjs"),
    "utf-8"
  );
  const serverSource = readFileSync(
    join(__dirname, "..", "host-service/server.mjs"),
    "utf-8"
  );
  const providerAnnotationAllowlistStart = routeCLinkAnnotationPolicySource.indexOf(
    "const ROUTEC_PROVIDER_MARKDOWN_LINK_ANNOTATION_SEMANTIC_TYPES"
  );
  const providerAnnotationAllowlistEnd = routeCLinkAnnotationPolicySource.indexOf(
    "]);",
    providerAnnotationAllowlistStart
  );
  const providerAnnotationAllowlistSource = routeCLinkAnnotationPolicySource.slice(
    providerAnnotationAllowlistStart,
    providerAnnotationAllowlistEnd
  );
  const p44MarkdownSensitivePathFixture = [
    "/Users/example/OysterAgents_test4/TestFolder1/.claude",
    "/Users/example/OysterAgents_test4/TestFolder1/.claude/commands",
    "/Users/example/OysterAgents_test4/TestFolder1/.claude/commands/print_time.md",
  ];

  assert(
    matrixFacadeSource.includes("attachRouteCChatAssetLinkAnnotations") &&
      matrixFacadeSource.includes("attachRouteCMatrixContentAssetLinkAnnotations") &&
      matrixFacadeSource.includes("attachRouteCProviderSemanticMarkdownLinkAnnotationsForContent") &&
      routeCLinkAnnotationPolicySource.includes("buildRouteCMatrixContentAssetLinkAnnotations") &&
      !routeCLinkAnnotationPolicySource.includes("buildWorkspacePolicyContext") &&
      !routeCLinkAnnotationPolicySource.includes("allowedRoots:") &&
      routeCLinkAnnotationPolicySource.includes("includeAppFilePreviewMarkdown: true") &&
      routeCLinkAnnotationPolicySource.includes("ROUTEC_LINK_ANNOTATION_BODY_MAX_CHARS = 20000") &&
      routeCLinkAnnotationPolicySource.includes(
        "ROUTEC_PROVIDER_MARKDOWN_LINK_ANNOTATION_KINDS"
      ) &&
      routeCLinkAnnotationPolicySource.includes('"browser_link"') &&
      routeCLinkAnnotationPolicySource.includes('"external_url"') &&
      routeCLinkAnnotationPolicySource.includes(
        "content.body.length > ROUTEC_LINK_ANNOTATION_BODY_MAX_CHARS"
      ) &&
      providerAnnotationAllowlistSource.includes('"message.assistant"') &&
      providerAnnotationAllowlistSource.includes('"thinking.reasoning"') &&
      !providerAnnotationAllowlistSource.includes('"tool.result"') &&
      !providerAnnotationAllowlistSource.includes('"tool.failure"') &&
      // P149 (ddf29ff57) replaced the per-kind checks with one Chat content allowlist: Host
      // file, directory, browser and unsupported-path links, never an external URL.
      /const ROUTEC_CHAT_CONTENT_LINK_ANNOTATION_KINDS = new Set\(\[\s*"file_preview_link",\s*"directory_link",\s*"browser_link",\s*"unsupported_local_path",\s*\]\);/.test(
        routeCLinkAnnotationPolicySource
      ) &&
      matrixFacadeSource.includes("body: matrixEventContent") &&
      !matrixFacadeSource.includes("Detected Links") &&
      !matrixFacadeSource.includes("@path"),
    "Matrix facade must keep user/chat asset annotations Host file/directory scoped while provider prose can retain Host-classified file, directory, /sites, and external annotations without readable-root suppression"
  );
  assert(
    linkAnnotationsSource.includes("includeAppFilePreviewMarkdown = false") &&
      linkAnnotationsSource.includes("Host-authenticated local path hyperlinks are host-scoped") &&
      linkAnnotationsSource.includes("allowedRoots affect display and relative resolution, not visibility") &&
      !linkAnnotationsSource.includes("isPathInsideAnyRoot") &&
      linkAnnotationsSource.includes("resolveAppFilePreviewCandidate") &&
      linkAnnotationsSource.includes("parseLocalPathLineSuffix") &&
      linkAnnotationsSource.includes("buildFilePreviewDisplayText") &&
      linkAnnotationsSource.includes("buildLocalPathDisplayPolicy") &&
      linkAnnotationsSource.includes("collapsed_display_text") &&
      linkAnnotationsSource.includes("path_display_text") &&
      linkAnnotationsSource.includes("path_display_kind") &&
      linkAnnotationsSource.includes("markdown_label_preserved") &&
      linkAnnotationsSource.includes("appendLocalPathLineSuffix(filePath, lineSuffix)") &&
      linkAnnotationsSource.includes('normalized.startsWith("/app/file-preview?")') &&
      linkAnnotationsSource.includes("context.includeAppFilePreviewMarkdown === true") &&
      linkAnnotationsSource.includes('trimmed.value === "/"'),
    "Host link annotations must keep /app/file-preview markdown opt-in, support local file :line suffixes, avoid bare root slash plain-path promotion, and preserve markdown preview/dashboard behavior"
  );
  assert(
    transcriptStoreSource.includes("normalizeOptionalLinkAnnotationDisplayKind") &&
      transcriptStoreSource.includes("collapsed_display_text") &&
      transcriptStoreSource.includes("path_display_text") &&
      transcriptStoreSource.includes("path_display_kind") &&
      transcriptStoreSource.includes("markdown_label_preserved"),
    "Transcript store must persist P83 local path progressive-disclosure display fields without dropping retained link annotations"
  );
  assert(
    serverSource.includes("function parseDevFileLineSuffix") &&
      serverSource.includes("line_suffix") &&
      serverSource.includes("base_path") &&
      serverSource.includes("requested_path") &&
      serverSource.includes("const { realPath, requested_path } = resolveDevFilePath(filePath)") &&
      serverSource.indexOf("function parseDevFileLineSuffix") >
        serverSource.indexOf("function resolveDevFilePath"),
    "Host file preview route must accept /dev/file path values with :line suffix while opening the base file path"
  );
  assert(
    renderContentSource.includes("oysterunLinkAnnotations={getOysterunRenderableLinkAnnotations") &&
      renderContentSource.includes("Array.isArray(content.link_annotations)") &&
      renderContentSource.includes("OysterunLinkAnnotation") &&
      renderContentSource.includes("isOysterunToolOrTerminalSemanticContent") &&
      renderContentSource.includes("isOysterunToolSemanticType(semanticType)") &&
      renderContentSource.includes("isOysterunTerminalSemanticType(semanticType)") &&
      renderContentSource.indexOf("isOysterunToolOrTerminalSemanticContent(content)") <
        renderContentSource.indexOf(": getOysterunLinkAnnotations(content)"),
    "RenderMessageContent must pass Matrix content link_annotations into RenderBody except for tool/terminal semantic rows"
  );
  // P457 (2b7e7ea96) moved the site link helpers into OysterunSiteLinkify.tsx and OysterunSiteTarget.ts.
  const siteLinkifySource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunSiteLinkify.tsx"),
    "utf8"
  );
  const siteTargetSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunSiteTarget.ts"),
    "utf8"
  );
  assert(
    renderBodySource.includes("normalizeOysterunLinkAnnotations") &&
      renderBodySource.includes("renderOysterunAnnotatedBody") &&
      renderBodySource.includes("renderOysterunAnnotationMarkdownBody") &&
      renderBodySource.includes("buildOysterunAnnotationMarkdownSource") &&
      renderBodySource.includes("buildOysterunAnnotationBridgeHref") &&
      renderBodySource.includes("getOysterunAnnotationFromBridgeHref") &&
      renderBodySource.includes("OYSTERUN_LINK_ANNOTATION_INDEX_PARAM") &&
      renderBodySource.includes("OYSTERUN_LINK_ANNOTATION_BRIDGE_ID_PARAM") &&
      renderBodySource.includes("OYSTERUN_LINK_ANNOTATION_RETURN_PATH_PARAM") &&
      renderBodySource.includes("__oa_link") &&
      renderBodySource.includes("__oa_bridge") &&
      renderBodySource.includes("return_path") &&
      renderBodySource.includes("type OysterunAnnotationBridge") &&
      renderBodySource.includes("createOysterunAnnotationBridgeId") &&
      renderBodySource.includes(
        "if (body.length > MAX_MARKDOWN_BODY_LENGTH) return undefined;"
      ) &&
      renderBodySource.includes(
        "targetUrl.searchParams.set(OYSTERUN_LINK_ANNOTATION_INDEX_PARAM"
      ) &&
      renderBodySource.includes(
        "targetUrl.searchParams.set(OYSTERUN_LINK_ANNOTATION_BRIDGE_ID_PARAM"
      ) &&
      renderBodySource.includes("buildOysterunAnnotationBridgeUrl(annotation, origin)") &&
      renderBodySource.includes("/__oysterun-link-annotation-bridge") &&
      renderBodySource.includes("targetUrl.origin !== origin") &&
      renderBodySource.includes("const rawBridgeId") &&
      renderBodySource.includes("getOysterunAnnotationByBridgeIndexAndTarget") &&
      renderBodySource.includes("const indexedTargetAnnotation") &&
      renderBodySource.includes("if (indexedTargetAnnotation) return indexedTargetAnnotation;") &&
      renderBodySource.includes("rawBridgeId === bridge.id") &&
      renderBodySource.includes("const bridgeEntry = bridge.entries[annotationIndex]") &&
      renderBodySource.includes("buildOysterunAnnotationBridgeHref(") &&
      renderBodySource.includes("bridgeEntry.annotation") &&
      renderBodySource.includes("decodeOysterunAnnotationBridgeHref") &&
      renderBodySource.includes("getOysterunAnnotationByTargetAndDisplayText") &&
      renderBodySource.includes("readOysterunAnnotationBridgeLabelIndex") &&
      renderBodySource.includes("readOysterunAnchorDomNode") &&
      renderBodySource.includes("readOysterunDomText(anchorNode.children)") &&
      renderBodySource.includes("stripOysterunParserOnlyAnchorProps") &&
      renderBodySource.includes("delete (nextProps as Record<string, unknown>)['data-md']") &&
      renderBodySource.includes("stripOysterunAnnotationBridgeParams(targetUrl)") &&
      renderBodySource.includes("stripOysterunAnnotationBridgeParams(expectedUrl)") &&
      renderBodySource.includes("normalizeOysterunParsedMarkdownLinkLabel") &&
      renderBodySource.includes("const PARSED_MARKDOWN_LINK_LABEL_ESCAPE_REG") &&
      renderBodySource.includes("value.replace(PARSED_MARKDOWN_LINK_LABEL_ESCAPE_REG, '$1')") &&
      renderBodySource.includes("OYSTERUN_LINK_ANNOTATION_LABEL_PREFIX") &&
      renderBodySource.includes("const MARKDOWN_LINK_LABEL_ESCAPE_REG") &&
      renderBodySource.includes("escapeOysterunMarkdownLinkLabel(annotation.displayText)") &&
      !renderBodySource.includes("[${buildOysterunAnnotationBridgeLabel(bridgeIndex)}](") &&
      renderBodySource.includes("*_{}\\[\\]()#+\\-.!") &&
      renderBodySource.includes("withOysterunInternalLinks") &&
      renderBodySource.includes("buildOysterunSiteBrowserAnchorProps") &&
      renderBodySource.includes("withOysterunSiteBrowserLinkifyOptions") &&
      siteLinkifySource.includes("buildOysterunSiteBrowserAnchorProps(attributes.href, 'linkify')") /* moved by P457 */ &&
      renderBodySource.includes("buildOysterunLinkAnchorProps(annotation)") &&
      renderBodySource.includes("{annotation.displayText}</a>") &&
      renderBodySource.includes("MARKDOWN_INLINE_CODE_REG") &&
      renderBodySource.includes("MARKDOWN_FENCED_CODE_REG") &&
      renderBodySource.includes("collectMarkdownCodeRangesForAnnotations") &&
      renderBodySource.includes("filterAnnotationsOutsideMarkdownCode") &&
      renderBodySource.includes("rangeOverlapsMarkdownCode") &&
      renderBodySource.includes("renderBodyText") &&
      renderBodySource.includes("\\/sites\\/") &&
      renderBodySource.includes("data-oysterun-inline-link-kind") &&
      renderBodySource.includes("normalizeOysterunRouteCSiteBrowserTarget") &&
      renderBodySource.includes("getOysterunHostSessionFilePreviewPath") &&
      renderBodySource.includes("getOysterunHostSessionExplorerPathFromTarget") &&
      renderBodySource.includes("value === 'browser_link'") &&
      renderBodySource.includes("value === 'external_url'") &&
      renderBodySource.includes("kind === 'external_url'") &&
      renderBodySource.includes("const browserTarget = normalizeOysterunRouteCSiteBrowserTarget(target)") &&
      renderBodySource.includes("externalTarget.protocol === 'https:'") &&
      siteLinkifySource.includes("data-oysterun-inline-link-route-surface': 'host_site'") &&
      renderBodySource.includes("annotation.target.startsWith('/app/sessions/')") &&
      renderBodySource.includes("target.startsWith('/app/file-preview?')") &&
      renderBodySource.includes("target.startsWith('/app/explorer?')") &&
      renderBodySource.includes("data-oysterun-inline-link-route-surface") &&
      renderBodySource.includes("data-oysterun-inline-link-return-to") &&
      renderBodySource.includes("data-oysterun-local-path-disclosure") &&
      renderBodySource.includes("data-oysterun-inline-link-collapsed-text") &&
      renderBodySource.includes("data-oysterun-inline-link-expanded-text") &&
      renderBodySource.includes("data-oysterun-inline-link-expanded") &&
      renderBodySource.includes("'aria-expanded': localPathDisclosure ? false : undefined") &&
      renderBodySource.includes("target: annotation.kind === 'external_url' ? '_blank' : undefined") &&
      renderBodySource.includes(
        "rel: annotation.kind === 'external_url' ? 'noreferrer noopener' : undefined"
      ) &&
      renderBodySource.includes("target: undefined") &&
      renderBodySource.includes("rel: undefined") &&
      renderBodySource.indexOf("const normalizedOysterunLinkAnnotations") <
        renderBodySource.indexOf("if (customBody)") &&
      renderBodySource.indexOf("const annotationMarkdownBody") <
        renderBodySource.indexOf("if (customBody)") &&
      renderBodySource.includes("https?:\\/\\/|\\/sites\\/") &&
      renderBodySource.includes("markdownBody !== plainTextToHtmlEquivalent(value)") &&
      renderBodySource.includes(
        "markdownBody === plainTextToHtmlEquivalent(annotationMarkdownSource)"
      ) &&
      renderBodySource.includes("parse(sanitizeCustomHtml(markdownBody), htmlReactParserOptions)") &&
      renderBodySource.includes("parse(") &&
      renderBodySource.includes("sanitizeCustomHtml(markdownBody)") &&
      renderBodySource.includes("withOysterunInternalLinks(htmlReactParserOptions, bridge)") /* renamed in 6f87adc49 */ &&
      p44MarkdownSensitivePathFixture.every((path) => path.includes(".claude")) &&
      markdownInlineRulesSource.includes("const LINK_URL") &&
      markdownInlineRulesSource.includes("https?:\\\\/\\\\/|\\\\/sites\\\\/") &&
      !markdownInlineRulesSource.includes("\\/deliverables\\/") &&
      hostClientSource.includes("normalizeOysterunRouteCSiteBrowserTarget") &&
      hostClientSource.includes("getOysterunHostSessionFilePreviewPath") &&
      hostClientSource.includes("getOysterunHostSessionExplorerPathFromTarget") &&
      hostClientSource.includes("buildOysterunCleanSessionAppPath(route.sessionId, 'file-preview'") &&
      hostClientSource.includes("parsedTarget.origin !== window.location.origin") &&
      siteTargetSource.includes("!parsedTarget.pathname.startsWith('/sites/')") /* moved by P457 */ &&
      hostClientSource.includes("params.set('target', normalizedTarget)") &&
      semanticRendererSource.includes("const toolOrTerminalSemantic") &&
      semanticRendererSource.includes("const renderSemanticBody = () =>") &&
      semanticRendererSource.includes("tool_terminal_special_renderer_no_markdown_body") &&
      semanticRendererSource.includes('data-oysterun-local-path-semantic-wrap="message_text_body_parity"') &&
      semanticRendererSource.includes("overflowWrap: 'anywhere'") &&
      semanticRendererSource.includes("wordBreak: 'break-word'") &&
      semanticRendererSource.includes("renderSemanticBody()") &&
      !semanticRendererSource.includes("const renderedBody = renderBody") &&
      reactCustomHtmlParserSource.includes("nodes: ChildNode[]") &&
      reactCustomHtmlParserSource.includes("<CodeBlock opts={opts} nodes={children} />") &&
      !reactCustomHtmlParserSource.includes("<CodeBlock opts={opts}>{children}</CodeBlock>") &&
      !hostClientSource.includes("pathname.startsWith('/deliverables/')") &&
      !renderBodySource.includes("kind === 'external_url' && /^https") &&
      !renderBodySource.includes("unsupported_local_path' ||") &&
      !renderBodySource.includes("Detected Links") &&
      !renderBodySource.includes("@path") &&
      !renderBodySource.includes("file://") &&
      !renderBodySource.includes("window.open") &&
      !renderBodySource.includes("formatted_body =") &&
      !renderBodySource.includes("link_annotations ="),
    "RenderBody must prefer valid Host link_annotations over broken customBody, bridge annotations through render-time Markdown href metadata with clean visible labels, and recover File Preview, Explorer, and /sites anchors without raw local browser handoff, stored content rewrites, or deliverables promotion"
  );
  // P418 (4d16dbfcb) moved the delegated inline-link handling into the shared hook
  // useOysterunInlineLinkHandlers.ts (also used by pinned messages); P463 (2a0fe02ac) opens
  // a same-session route in-app through navigate instead of a full page load.
  const inlineLinkHookSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/useOysterunInlineLinkHandlers.ts"),
    "utf8"
  );
  assert(
    inlineLinkHookSource.includes(
      "const OYSTERUN_ROUTE_C_INLINE_LINK_SELECTOR = 'a[data-oysterun-inline-link-kind]'"
    ) &&
      inlineLinkHookSource.includes("function readOysterunRouteCInlineLinkTarget") &&
      inlineLinkHookSource.includes("return { onClick, onKeyDown };") &&
      inlineLinkHookSource.includes("collapseOysterunLocalPathLinks(evt.currentTarget, anchor)") &&
      inlineLinkHookSource.includes("expandOysterunLocalPathLink(anchor)") &&
      roomTimelineSource.includes("const oysterunInlineLinkHandlers = useOysterunInlineLinkHandlers();") &&
      roomTimelineSource.includes("onClick={oysterunInlineLinkHandlers.onClick}") &&
      roomTimelineSource.includes("onKeyDown={oysterunInlineLinkHandlers.onKeyDown}") &&
      inlineLinkHookSource.includes("evt.target.closest<HTMLAnchorElement>") &&
      inlineLinkHookSource.includes("data-oysterun-inline-link-target") &&
      /* P671: an external_url link is decided again on click against this Host's addresses */
      inlineLinkHookSource.includes("if (kind === 'external_url') {") &&
      inlineLinkHookSource.includes("const thisHost = readOysterunThisHostUrl(rawTarget, window.location.origin);") &&
      inlineLinkHookSource.includes("isOysterunCleanSessionRoutePath(targetUrl.pathname, 'file-preview')") &&
      inlineLinkHookSource.includes("targetUrl.searchParams.get('mode') || 'rendered'") &&
      inlineLinkHookSource.includes("isOysterunCleanSessionRoutePath(targetUrl.pathname, 'explorer')") &&
      inlineLinkHookSource.includes("!targetUrl.pathname.startsWith('/sites/')") &&
      inlineLinkHookSource.includes("isOysterunNativeApp()") &&
      inlineLinkHookSource.includes(
        "getOysterunHostSessionBrowserPathOrTargetFallback(routeCSiteTarget)"
      ) &&
      inlineLinkHookSource.includes("return routeCSiteTarget") &&
      inlineLinkHookSource.includes("evt.preventDefault()") &&
      inlineLinkHookSource.includes("evt.stopPropagation()") &&
      inlineLinkHookSource.includes("export function openOysterunRouteCInlineLinkTarget(") &&
      inlineLinkHookSource.includes("navigate(routeTarget);") &&
      // P613: desktop same-Host App pages and websites change in place; a new-tab intent opens a tab.
      inlineLinkHookSource.includes("return openOysterunSameHostLink(routeTarget, newTabIntent, navigate);") &&
      /* P671: a page of this Host opens on the page's own address */
      inlineLinkHookSource.includes("function openOysterunThisHostOrNewTabUrl(target: string): string {") &&
      inlineLinkHookSource.includes("const url = readOysterunThisHostUrl(target, window.location.origin) ?? new URL(target, window.location.origin);") &&
      inlineLinkHookSource.includes("window.open(openOysterunThisHostOrNewTabUrl(target), '_blank', 'noopener,noreferrer');") &&
      inlineLinkHookSource.includes(
        "openOysterunRouteCInlineLinkTarget(routeTarget, navigate, hasOysterunNewTabIntent(evt))"
      ) &&
      roomTimelineSource.includes("data-oysterun-routec-bottom-proof-surface=\"scroll_content\"") &&
      !roomTimelineSource.includes("handleInteractiveRichLinkClick") &&
      !roomTimelineSource.includes("hydrateRichContent") &&
      !roomTimelineSource.includes("targetUrl.pathname !== '/app/browser'") &&
      !roomTimelineSource.includes("searchParams.get('target')?.trim()") &&
      !roomTimelineSource.includes("formatted_body =") &&
      !roomTimelineSource.includes("link_annotations ="),
    "RoomTimeline must own web-chat delegated clicks for internal Host link annotations, route clean File Preview/Explorer, open same-Host targets in place (desktop new tab only on new-tab intent) and in-app on the phone, and stay separated from dashboard rich-text hydration without stored Matrix rewrites"
  );
});

test("P155 media caption link annotations stay Host-owned and persisted-annotation based", () => {
  const matrixFacadeSource = readFileSync(
    join(__dirname, "matrix-facade.mjs"),
    "utf-8"
  );
  const routeCLinkAnnotationPolicySource = readFileSync(
    join(__dirname, "routec-link-annotation-policy.mjs"),
    "utf-8"
  );
  const renderContentSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/components/RenderMessageContent.tsx"
    ),
    "utf-8"
  );

  assert(
    routeCLinkAnnotationPolicySource.includes("ROUTEC_MEDIA_METADATA_NAMESPACE") &&
      routeCLinkAnnotationPolicySource.includes("org.oysterun.media.v1") &&
      routeCLinkAnnotationPolicySource.includes("provider_prompt_user_message") &&
      routeCLinkAnnotationPolicySource.includes('"m.image"') &&
      routeCLinkAnnotationPolicySource.includes('"m.file"') &&
      routeCLinkAnnotationPolicySource.includes('"m.video"') &&
      routeCLinkAnnotationPolicySource.includes('"m.audio"') &&
      routeCLinkAnnotationPolicySource.includes(
        "content.body.trim() === providerPromptUserMessage"
      ) &&
      routeCLinkAnnotationPolicySource.includes(
        "annotationText.length > ROUTEC_LINK_ANNOTATION_BODY_MAX_CHARS"
      ) &&
      routeCLinkAnnotationPolicySource.includes("includeAppFilePreviewMarkdown: true"),
    "P155 annotation policy must cover durable media caption metadata for all covered Matrix media msgtypes without filename fallback promotion"
  );
  assert(
    matrixFacadeSource.includes("getSessionHistory") &&
      matrixFacadeSource.includes("getRouteCSessionHistoryAgentFolder") &&
      matrixFacadeSource.includes("normalizeRouteCLinkAnnotationAgentRoot") &&
      matrixFacadeSource.includes("provider_prompt_user_message") &&
      matrixFacadeSource.includes("content: matrixEventContent") &&
      matrixFacadeSource.includes("body: matrixEventContent"),
    "P155 Matrix facade must attach annotations before storage and use bounded session-history agent-folder fallback without body rewrites"
  );
  assert(
    renderContentSource.includes("renderCaption") &&
      renderContentSource.includes("oysterunLinkAnnotations={getOysterunLinkAnnotations(content)}") &&
      !renderContentSource.includes("provider_prompt_user_message") &&
      !renderContentSource.includes("org.oysterun.media.v1"),
    "P155 frontend must remain a persisted link_annotations consumer and must not guess media-caption links from metadata or visible text"
  );
});

await setupThrough(30);
supersededTest("P67 frontend tool output batching is display-layer only and bounded", "P017");

await setupThrough(34);
supersededTest("P153 frontend compressed tool group pagination contract", "P017");

await setupThrough(35);
await testAsync(
  "P035 Session lifecycle ignores Website fields while explicit Website config persists to Browser Root",
  async () => {
    hostConfig.writeConfig({ default_browse_path: routeDefaultBrowseRoot });
    const refreshResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/refresh-browser-root`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      }
    );
    assert(
      refreshResponse.status === 200,
      `expected Browser Root refresh 200, got ${refreshResponse.status}`
    );
    const routeAgentConfigPath = join(
      routeAgentFolderA,
      ".oysterun",
      "config.json"
    );
    const routeAgentLocalConfigPath = join(
      routeAgentFolderA,
      ".oysterun",
      "local.json"
    );
    const previousAgentConfig = readFileSync(routeAgentConfigPath, "utf-8");
    const previousLocalConfig = existsSync(routeAgentLocalConfigPath)
      ? readFileSync(routeAgentLocalConfigPath, "utf-8")
      : null;

    writeFileSync(
      routeAgentConfigPath,
      JSON.stringify(
        {
          web: {
            root: "web_output",
            access: "owner_only",
          },
          interface: {
            type: "coding",
            provider: "claude",
          },
          permissions: {
            allowed_paths: ["."],
          },
        },
        null,
        2
      ) + "\n"
    );
    writeFileSync(
      routeAgentLocalConfigPath,
      JSON.stringify(
        {
          web: {
            password: TEST_DASHBOARD_PASSWORD,
          },
        },
        null,
        2
      ) + "\n"
    );

    let startedSessionId = null;
    try {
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
              web_access: "public",
              update_config: false,
            })
          ),
        }
      );
      const started = await startResponse.json();
      assert(
        startResponse.status === 200,
        `expected 200, got ${startResponse.status}: ${JSON.stringify(started)}`
      );
      startedSessionId = started.session_id;
      assert(
        started.website.access === "owner_only" &&
          started.website.browser_root_authorized === true &&
          !Object.prototype.hasOwnProperty.call(
            started.website,
            "live_session_access_override"
          ),
        "Session start must report existing Browser Root Website state without applying lifecycle Website fields"
      );
      let sharedConfig = JSON.parse(readFileSync(routeAgentConfigPath, "utf-8"));
      assert(
        sharedConfig.web.access === "owner_only" &&
          !JSON.stringify(sharedConfig).includes("password"),
        "Session lifecycle must not mutate Browser Root Website config"
      );

      const setupWebsiteResponse = await fetch(
        `${routeTestServer.baseURL}/agent/config`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            web_access: "public",
          }),
        }
      );
      const setupWebsiteBody = await setupWebsiteResponse.json();
      assert(
        setupWebsiteResponse.status === 200 &&
          setupWebsiteBody.website?.access === "public" &&
          setupWebsiteBody.website?.browser_root_authorized === true,
        `expected explicit Website save 200, got ${setupWebsiteResponse.status}: ${JSON.stringify(
          setupWebsiteBody
        )}`
      );
      sharedConfig = JSON.parse(readFileSync(routeAgentConfigPath, "utf-8"));
      assert(
        sharedConfig.web.access === "public" &&
          !JSON.stringify(sharedConfig).includes("password"),
        "explicit Session Setup Website save must persist through Browser Root config ownership"
      );

      const runtimeOnlyResponse = await fetch(
        `${routeTestServer.baseURL}/session/profile-config`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: started.session_id,
            web_access: "password",
            update_config: false,
          }),
        }
      );
      const runtimeOnlyBody = await runtimeOnlyResponse.json();
      assert(
        runtimeOnlyResponse.status === 200,
        `expected 200, got ${runtimeOnlyResponse.status}: ${JSON.stringify(
          runtimeOnlyBody
        )}`
      );
      assert(
        runtimeOnlyBody.current_session_only === false &&
          runtimeOnlyBody.config_mutated === true &&
          runtimeOnlyBody.website.access === "password",
        "Website controls must persist to Browser Root even when the general update_config flag is false"
      );
      sharedConfig = JSON.parse(readFileSync(routeAgentConfigPath, "utf-8"));
      assert(
        sharedConfig.web.access === "password" &&
          !Object.prototype.hasOwnProperty.call(
            sharedConfig.web,
            "password"
          ),
        "Session Profile must persist shared Website access and keep private local web material separate"
      );

      const sessionsAfterRuntimeOnlyResponse = await fetch(
        `${routeTestServer.baseURL}/sessions`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const sessionsAfterRuntimeOnly =
        await sessionsAfterRuntimeOnlyResponse.json();
      const runtimeOnlySession = (sessionsAfterRuntimeOnly.sessions || []).find(
        (entry) =>
          entry.sessionId === started.session_id ||
          entry.session_id === started.session_id
      );
      assert(
        sessionsAfterRuntimeOnlyResponse.status === 200 &&
          runtimeOnlySession?.website?.access === "password" &&
          !Object.prototype.hasOwnProperty.call(
            runtimeOnlySession.website,
            "live_session_access_override"
          ),
        "GET /sessions must project the Browser Root Website truth"
      );

      const persistedResponse = await fetch(
        `${routeTestServer.baseURL}/session/profile-config`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: started.session_id,
            web_access: "public",
            update_config: true,
          }),
        }
      );
      const persistedBody = await persistedResponse.json();
      assert(
        persistedResponse.status === 200,
        `expected 200, got ${persistedResponse.status}: ${JSON.stringify(
          persistedBody
        )}`
      );
      assert(
        persistedBody.current_session_only === false &&
          persistedBody.config_mutated === true &&
          persistedBody.local_config_mutated === false &&
          persistedBody.private_local_material_serialized === false,
        "checked Session Profile save must persist eligible shared web.access only"
      );
      sharedConfig = JSON.parse(readFileSync(routeAgentConfigPath, "utf-8"));
      const localConfig = JSON.parse(
        readFileSync(routeAgentLocalConfigPath, "utf-8")
      );
      assert(
        sharedConfig.web.access === "public" &&
          !Object.prototype.hasOwnProperty.call(
            sharedConfig.web,
            "password"
          ) &&
          typeof localConfig.web.password === "string",
        "persisted Session Profile save must update config.json web.access and keep web.password private in local.json"
      );

      const statusResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/session/status?session_id=${encodeURIComponent(started.session_id)}`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const statusBody = await statusResponse.json();
      assert(statusResponse.status === 200, `expected 200, got ${statusResponse.status}`);
      assert(
        statusBody.website.access === "public" &&
          !Object.prototype.hasOwnProperty.call(
            statusBody.website,
            "live_session_access_override"
          ),
        "session/status must report config-backed web.access after checked save"
      );
    } finally {
      if (startedSessionId) {
        await fetch(`${routeTestServer.baseURL}/session/stop`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: startedSessionId }),
        });
      }
      writeFileSync(routeAgentConfigPath, previousAgentConfig);
      if (previousLocalConfig === null) {
        rmSync(routeAgentLocalConfigPath, { force: true });
      } else {
        writeFileSync(routeAgentLocalConfigPath, previousLocalConfig);
      }
    }
  }
);

await testAsync(
  "P035 outside-Browser-Root Session starts without borrowing same-ID Website authority",
  async () => {
    const outsideParent = mkdtempSync(
      join(tmpdir(), "oysterun-p035-outside-browser-root-")
    );
    const outsideFolder = join(outsideParent, "route-agent-a");
    mkdirSync(outsideFolder, { recursive: true });
    const browserRootConfigPath = join(
      routeAgentFolderA,
      ".oysterun",
      "config.json"
    );
    const browserRootConfigBefore = readFileSync(browserRootConfigPath, "utf-8");
    let startedSessionId = null;
    try {
      const folderConfigResponse = await fetch(
        `${routeTestServer.baseURL}/dev/folder-config?path=${encodeURIComponent(
          outsideFolder
        )}`,
        { headers: { Authorization: `Bearer ${routeTestToken}` } }
      );
      const folderConfig = await folderConfigResponse.json();
      assert(
        folderConfigResponse.status === 200 &&
          folderConfig.websiteEligible === false &&
          folderConfig.website?.browser_root_authorized === false &&
          folderConfig.website?.reason ===
            "session_folder_outside_browser_root",
        `outside folder must be Website-ineligible: ${JSON.stringify(
          folderConfig
        )}`
      );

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
              agent_folder: outsideFolder,
              provider: "claude",
              model: "sonnet",
              web_enabled: true,
              web_access: "public",
              update_config: false,
            })
          ),
        }
      );
      const started = await startResponse.json();
      assert(
        startResponse.status === 200,
        `outside-root start must succeed, got ${startResponse.status}: ${JSON.stringify(
          started
        )}`
      );
      startedSessionId = started.session_id;
      assert(
        started.website?.browser_root_authorized === false &&
          started.website?.reason === "session_folder_outside_browser_root",
        "outside-root Session must expose unavailable Website authority"
      );
      assert(
        readFileSync(browserRootConfigPath, "utf-8") ===
          browserRootConfigBefore,
        "outside-root lifecycle fields must not mutate the same-ID Browser Root project"
      );

      const profileResponse = await fetch(
        `${routeTestServer.baseURL}/session/profile-config`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: startedSessionId,
            web_enabled: true,
            web_access: "public",
            update_config: true,
          }),
        }
      );
      const profileBody = await profileResponse.json();
      assert(
        profileResponse.status === 400 &&
          /Website is available only for agents in the Browser Root/.test(
            profileBody.error || ""
          ),
        `outside-root Profile Website save must fail closed: ${profileResponse.status} ${JSON.stringify(
          profileBody
        )}`
      );
      assert(
        readFileSync(browserRootConfigPath, "utf-8") ===
          browserRootConfigBefore,
        "failed outside-root Website save must leave the same-ID Browser Root project unchanged"
      );
    } finally {
      if (startedSessionId) {
        await fetch(`${routeTestServer.baseURL}/session/stop`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: startedSessionId }),
        });
      }
      rmSync(outsideParent, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "P035 Website can initialize an empty Browser Root direct child",
  async () => {
    const emptyFolder = join(
      routeDefaultBrowseRoot,
      "P035 Empty Website Bootstrap"
    );
    const expectedAgentId = "p035-empty-website-bootstrap";
    rmSync(emptyFolder, { recursive: true, force: true });
    mkdirSync(emptyFolder, { recursive: true });
    try {
      const refreshResponse = await fetch(
        `${routeTestServer.baseURL}/scheduler/schedules/refresh-browser-root`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: "{}",
        }
      );
      assert(
        refreshResponse.status === 200,
        `expected Browser Root refresh 200, got ${refreshResponse.status}`
      );

      const beforeResponse = await fetch(
        `${routeTestServer.baseURL}/dev/folder-config?path=${encodeURIComponent(
          emptyFolder
        )}`,
        { headers: { Authorization: `Bearer ${routeTestToken}` } }
      );
      const before = await beforeResponse.json();
      assert(
        beforeResponse.status === 200 &&
          before.hasConfig === false &&
          before.websiteProjectId === expectedAgentId &&
          before.websiteEligible === true &&
          before.website?.browser_root_authorized === true &&
          before.website?.browser_root_initialized === false &&
          before.website?.browser_root_initializable === true,
        `empty Browser Root direct child must be Website-initializable: ${JSON.stringify(
          before
        )}`
      );

      const saveResponse = await fetch(
        `${routeTestServer.baseURL}/agent/config`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            agent_id: expectedAgentId,
            agent_folder: emptyFolder,
            web_enabled: true,
            web_access: "public",
          }),
        }
      );
      const saved = await saveResponse.json();
      assert(
        saveResponse.status === 200 &&
          saved.website?.enabled === true &&
          saved.website?.access === "public" &&
          saved.website?.browser_root_authorized === true,
        `Website bootstrap save must succeed: ${saveResponse.status} ${JSON.stringify(
          saved
        )}`
      );
      assert(
        existsSync(join(emptyFolder, ".oysterun", "config.json")) &&
          existsSync(join(emptyFolder, ".oysterun", "site", "index.html")),
        "Website bootstrap must materialize config and the Website scaffold"
      );

      const afterResponse = await fetch(
        `${routeTestServer.baseURL}/dev/folder-config?path=${encodeURIComponent(
          emptyFolder
        )}`,
        { headers: { Authorization: `Bearer ${routeTestToken}` } }
      );
      const after = await afterResponse.json();
      assert(
        afterResponse.status === 200 &&
          after.hasConfig === true &&
          after.websiteEligible === true &&
          after.website?.browser_root_initialized === true,
        `initialized Browser Root project must become registered: ${JSON.stringify(
          after
        )}`
      );
    } finally {
      rmSync(emptyFolder, { recursive: true, force: true });
      await fetch(
        `${routeTestServer.baseURL}/scheduler/schedules/refresh-browser-root`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: "{}",
        }
      );
    }
  }
);

await testAsync(
  "P035 outside-Browser-Root same-session Resume preserves folder authority",
  async () => {
    const outsideParent = mkdtempSync(
      join(tmpdir(), "oysterun-p035-outside-resume-")
    );
    const outsideFolder = join(outsideParent, "route-agent-a");
    mkdirSync(outsideFolder, { recursive: true });
    const browserRootConfigPath = join(
      routeAgentFolderA,
      ".oysterun",
      "config.json"
    );
    const browserRootConfigBefore = readFileSync(browserRootConfigPath, "utf-8");
    let sourceSessionId = null;
    let resumedSessionId = null;

    try {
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
              agent_folder: outsideFolder,
              provider: "claude",
              model: "sonnet",
              web_enabled: true,
              web_access: "public",
            })
          ),
        }
      );
      const startBody = await startResponse.json();
      assert(
        startResponse.status === 200 &&
          typeof startBody.session_id === "string",
        `outside-root Resume source start must succeed: ${startResponse.status} ${JSON.stringify(
          startBody
        )}`
      );
      sourceSessionId = startBody.session_id;
      const stopSourceResponse = await fetch(
        `${routeTestServer.baseURL}/session/stop`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: sourceSessionId }),
        }
      );
      assert(
        stopSourceResponse.status === 200,
        `outside-root Resume source stop must succeed, got ${stopSourceResponse.status}`
      );
      saveRouteHistoryRecord({
        sessionId: sourceSessionId,
        agentId: "route-agent-a",
        agentFolder: outsideFolder,
        runtime: "claude",
        model: "sonnet",
        providerResumeId: "p035-claude-outside-resume",
      });
      await waitForRouteHistoryRecordFromHost(
        sourceSessionId,
        {
          agent_id: "route-agent-a",
          agent_folder: outsideFolder,
          runtime: "claude",
        },
        "P035 outside-root Resume source history"
      );

      const sameSessionResponse = await fetch(
        `${routeTestServer.baseURL}/session/resume`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(
            buildCompleteSessionSetupBody({
              session_id: sourceSessionId,
              source_session_id: sourceSessionId,
              agent_id: "route-agent-a",
              agent_folder: outsideFolder,
              provider: "claude",
              model: "sonnet",
              web_enabled: true,
              web_access: "public",
            })
          ),
        }
      );
      const sameSessionBody = await sameSessionResponse.json();
      assert(
        sameSessionResponse.status === 200 &&
          sameSessionBody.session_id === sourceSessionId,
        `outside-root same-session Resume must succeed: ${sameSessionResponse.status} ${JSON.stringify(
          sameSessionBody
        )}`
      );
      resumedSessionId = sameSessionBody.session_id;
      assert(
        sameSessionBody.website?.browser_root_authorized === false &&
          sameSessionBody.website?.reason ===
            "session_folder_outside_browser_root",
        "outside-root same-session Resume must retain unavailable Website authority"
      );
      assert(
        readFileSync(browserRootConfigPath, "utf-8") ===
          browserRootConfigBefore,
        "outside-root same-session Resume must not mutate the same-ID Browser Root project"
      );
      await fetch(`${routeTestServer.baseURL}/session/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ session_id: resumedSessionId }),
      });
      resumedSessionId = null;
    } finally {
      for (const sessionId of [resumedSessionId, sourceSessionId]) {
        if (!sessionId) continue;
        await fetch(`${routeTestServer.baseURL}/session/stop`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: sessionId }),
        });
      }
      rmSync(outsideParent, { recursive: true, force: true });
    }
  }
);

await setupThrough(36);
await testAsync(
  "sessions/history uses Matrix latest visible transcript for Matrix-backed row preview",
  async () => {
    const sessionId = "matrix-history-preview-source";
    saveRouteHistoryRecord({
      sessionId,
      agentId: "route-agent-a",
      agentFolder: routeAgentFolderA,
      runtime: "claude",
      providerResumeId: "claude-matrix-history-preview",
    });
    await withRouteCMatrixStoragePath(
      join(tempConfigDir, "matrix", "homeserver.db"),
      () =>
        seedRouteCMatrixBranchCopySource({
          sessionId,
          entries: [
            {
              actorKey: "human",
              content: buildRouteCMatrixSemanticSearchContent(
                "message.user",
                "matrix preview user prompt"
              ),
            },
            {
              actorKey: "assistant:claude",
              content: buildRouteCMatrixSemanticSearchContent(
                "message.assistant",
                "matrix preview assistant final answer"
              ),
            },
            {
              actorKey: "host",
              content: buildRouteCMatrixSemanticSearchContent(
                "session_lifecycle",
                "Claude session resumed."
              ),
            },
          ],
        })
    );

    const response = await fetch(
      `${routeTestServer.baseURL}/sessions/history`,
      { headers: { Authorization: `Bearer ${routeTestToken}` } }
    );
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    const row = (body.sessions || []).find(
      (entry) => entry.session_id === sessionId
    );
    assert(row, "expected Matrix-backed history preview row");
    assert(
      row.last_message_preview === "matrix preview assistant final answer",
      `expected Matrix assistant preview, got ${row.last_message_preview}`
    );

    const coreResponse = await fetch(
      `${routeTestServer.baseURL}/sessions/history?include_previews=0`,
      { headers: { Authorization: `Bearer ${routeTestToken}` } }
    );
    const coreBody = await coreResponse.json();
    const coreRow = (coreBody.sessions || []).find(
      (entry) => entry.session_id === sessionId
    );
    assert(coreResponse.status === 200 && coreRow, "expected core history row");
    assert(
      !Object.hasOwn(coreRow, "last_message_preview"),
      "core history response must not block on preview hydration"
    );

    const previewsResponse = await fetch(
      `${routeTestServer.baseURL}/sessions/previews`,
      { headers: { Authorization: `Bearer ${routeTestToken}` } }
    );
    const previewsBody = await previewsResponse.json();
    const previewRow = (previewsBody.previews || []).find(
      (entry) => entry.session_id === sessionId
    );
    assert(
      previewsResponse.status === 200 &&
        previewRow?.last_message_preview ===
          "matrix preview assistant final answer",
      `expected dedicated preview row, got ${JSON.stringify(previewRow)}`
    );
    assert(
      previewsBody.dedicated_preview_query === true &&
        previewsBody.full_transcript_pagination_used === false &&
        previewsBody.room_aggregate_query_used === false &&
        previewsBody.global_sequence_query_used === false,
      `expected bounded preview proof, got ${JSON.stringify(previewsBody)}`
    );
  }
);

await finishBoundaryTests();
