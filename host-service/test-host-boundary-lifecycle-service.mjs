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
import { dispatchProductCommand } from "./cli/product-cli.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import { normalizeOysterunInternalAppRouteTarget } from "../dev/client/web-chat/src/oysterun/OysterunInternalAppRoute.js";

import {
  CodexAppServerSession,
  DEFAULT_HOST_APP_USER_ID,
  LEGACY_TELEGRAM_PRODUCT_FLAG_KEY,
  LEGACY_TELEGRAM_PRODUCT_FLAG_REQUIRED_MARKER,
  MAIL_CREATE_SCOPE,
  MailStore,
  P54_PRODUCT_SKILLS,
  SchedulerStore,
  SessionManager,
  TEST_DASHBOARD_PASSWORD,
  TEST_DASHBOARD_USER,
  TEST_OYSTERUN_SEMANTIC_NAMESPACE,
  TelegramMockAdapter,
  __dirname,
  assert,
  assertCodexAcceptedControlStuckTrapReminder,
  assertCodexFailedLifecycleCarriesControlFailureReminder,
  assertMatrixProductTranscriptContract,
  buildCompleteSessionSetupBody,
  captureOptionalFile,
  claudeAcpModelDiscovery,
  createManagedSessionManager,
  createNoopProviderTrust,
  createRecordingClaudeAdapter,
  createRecordingCodexAdapter,
  createRouteCMatrixRoomBinding,
  createTelegramBridgeManager,
  ensureRouteCMatrixControlBinding,
  failed,
  fakeProviderEnvLogPath,
  finishBoundaryTests,
  hostConfig,
  hostConfigPath,
  hostDebugConfigPath,
  hostRestartLoginGate,
  p115Codex1663gzAcceptTrapCommand,
  p115Codex1663hfAcceptTrapCommand,
  p115Codex1663hrAcceptTrapCommand,
  p115CodexStuckTrapCommand,
  prepareRouteCMatrixIntakeForProviderDelivery,
  providerTrust,
  readLegacyTranscriptOrEmpty,
  readMatrixTranscriptMessagesAfter,
  readRouteCMatrixStorageTimeline,
  restoreOptionalFile,
  routeAgentFolderA,
  routeSessionHistoryManager,
  routeTestServer,
  routeTestToken,
  seedRouteCMatrixTranscriptRows,
  sessionHistoryManager,
  setupThrough,
  tempConfigDir,
  test,
  testAsync,
  waitForCondition,
  writeAgentSharedConfig,
  writeP181PackagedOysterunSkillSource,
  writeRouteCMatrixStorageMessage,
} from "./host-boundary-test-support.mjs";

// P455 section 4 step 4: the lifecycle-service part of the former test-host-boundary.mjs.

await setupThrough(2);
test("Claude ACP managed runner resolves packaged root declared bin without PATH fallback", () => {
  const packageRootDir = mkdtempSync(
    join(tmpdir(), "oysterun-claude-acp-packaged-")
  );
  const hostServiceDir = join(packageRootDir, "host-service");
  const runnerPackageDir = join(
    packageRootDir,
    "node_modules",
    "@agentclientprotocol",
    "claude-agent-acp"
  );
  try {
    mkdirSync(hostServiceDir, { recursive: true });
    mkdirSync(join(runnerPackageDir, "dist"), { recursive: true });
    writeFileSync(
      join(hostServiceDir, "package.json"),
      JSON.stringify(
        {
          dependencies: {
            [claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE]:
              claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
          },
        },
        null,
        2
      )
    );
    writeFileSync(
      join(hostServiceDir, "package-lock.json"),
      JSON.stringify(
        {
          packages: {
            [`node_modules/${claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE}`]:
              {
                version: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
                bin: {
                  [claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_BIN]:
                    "dist/index.js",
                },
              },
          },
        },
        null,
        2
      )
    );
    writeFileSync(
      join(runnerPackageDir, "package.json"),
      JSON.stringify(
        {
          name: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE,
          version: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
          bin: {
            [claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_BIN]:
              "dist/index.js",
          },
        },
        null,
        2
      )
    );
    const packagedRunner = join(runnerPackageDir, "dist", "index.js");
    writeFileSync(packagedRunner, "#!/usr/bin/env node\n");
    const resolved = claudeAcpModelDiscovery.resolveManagedClaudeAcpRunner({
      hostServiceDir,
      execFileSyncFn: () => {
        throw new Error("global fallback must not be used");
      },
    });
    assert(
      resolved.runner_path === packagedRunner &&
        resolved.runner_source === "packaged_root_dependency" &&
        resolved.package_name ===
          claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE &&
        resolved.package_version ===
          claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
      `unexpected packaged runner resolution ${JSON.stringify(resolved)}`
    );
  } finally {
    rmSync(packageRootDir, { recursive: true, force: true });
  }
});

test("Claude ACP managed runner resolves generated package root without host-service package lock", () => {
  const packageRootDir = mkdtempSync(
    join(tmpdir(), "oysterun-claude-acp-staged-")
  );
  const hostServiceDir = join(packageRootDir, "host-service");
  const runnerPackageDir = join(
    packageRootDir,
    "node_modules",
    "@agentclientprotocol",
    "claude-agent-acp"
  );
  const runnerPackageJsonPath = join(runnerPackageDir, "package.json");
  const packagedRunner = join(runnerPackageDir, "dist", "index.js");
  const writeRunnerPackageJson = (overrides = {}) =>
    writeFileSync(
      runnerPackageJsonPath,
      JSON.stringify(
        {
          name: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE,
          version: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
          bin: {
            [claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_BIN]: "dist/index.js",
          },
          ...overrides,
        },
        null,
        2
      )
    );
  const writeHostPackageJson = (dependencyVersion) =>
    writeFileSync(
      join(hostServiceDir, "package.json"),
      JSON.stringify(
        {
          dependencies: {
            [claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE]:
              dependencyVersion,
          },
        },
        null,
        2
      )
    );
  try {
    mkdirSync(hostServiceDir, { recursive: true });
    mkdirSync(join(runnerPackageDir, "dist"), { recursive: true });
    writeHostPackageJson(claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION);
    writeRunnerPackageJson();
    writeFileSync(packagedRunner, "#!/usr/bin/env node\n");
    const resolved = claudeAcpModelDiscovery.resolveManagedClaudeAcpRunner({
      hostServiceDir,
      execFileSyncFn: () => {
        throw new Error("global fallback must not be used");
      },
    });
    assert(
      resolved.runner_path === packagedRunner &&
        resolved.runner_source === "packaged_root_dependency" &&
        resolved.dependency_state.lock_version === null &&
        resolved.dependency_state.pinned === true,
      `unexpected staged package runner resolution ${JSON.stringify(resolved)}`
    );

    writeRunnerPackageJson({ version: "0.44.1" });
    let unpinnedError = null;
    try {
      claudeAcpModelDiscovery.resolveManagedClaudeAcpRunner({ hostServiceDir });
    } catch (err) {
      unpinnedError = err;
    }
    assert(
      unpinnedError?.code === "claude_acp_packaged_runner_unpinned",
      `expected packaged runner unpinned, got ${unpinnedError?.code}`
    );

    writeRunnerPackageJson();
    rmSync(packagedRunner, { force: true });
    let binMissingError = null;
    try {
      claudeAcpModelDiscovery.resolveManagedClaudeAcpRunner({ hostServiceDir });
    } catch (err) {
      binMissingError = err;
    }
    assert(
      binMissingError?.code === "claude_acp_packaged_runner_bin_missing",
      `expected packaged runner bin missing, got ${binMissingError?.code}`
    );

    writeFileSync(packagedRunner, "#!/usr/bin/env node\n");
    writeHostPackageJson("0.44.1");
    let dependencyError = null;
    try {
      claudeAcpModelDiscovery.resolveManagedClaudeAcpRunner({ hostServiceDir });
    } catch (err) {
      dependencyError = err;
    }
    assert(
      dependencyError?.code === "claude_acp_dependency_unpinned",
      `expected host dependency unpinned, got ${dependencyError?.code}`
    );
  } finally {
    rmSync(packageRootDir, { recursive: true, force: true });
  }
});

test("P105 npm package boundary includes managed Claude ACP runner runtime closure", () => {
  const repoRoot = join(__dirname, "..");
  const packageScriptSource = readFileSync(
    join(repoRoot, "tool_scripts/package_oysterun_npm.mjs"),
    "utf-8"
  );
  const claudeAcpDiscoverySource = readFileSync(
    join(__dirname, "claude-acp-model-discovery.mjs"),
    "utf-8"
  );
  const hostPackage = JSON.parse(
    readFileSync(join(__dirname, "package.json"), "utf-8")
  );
  const hostLock = JSON.parse(
    readFileSync(join(__dirname, "package-lock.json"), "utf-8")
  );
  const runnerPackage = claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE;
  const runnerEntry = hostLock.packages?.[`node_modules/${runnerPackage}`];

  assert(
    hostPackage.dependencies?.[runnerPackage] ===
      claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION &&
      runnerEntry?.version ===
        claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION &&
      runnerEntry?.bin?.[claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_BIN] ===
        "dist/index.js",
    "P105 Host package/lock must pin the managed Claude ACP runner and its bin"
  );
  assert(
    packageScriptSource.includes("function mergeRuntimeDependencies") &&
      packageScriptSource.includes("dependencies: runtimeDependencies") &&
      packageScriptSource.includes("mergeRuntimeDependencies(rootPackage, hostPackage)") &&
      packageScriptSource.includes('"node_modules"') &&
      // P445 (docs/routec/dev/provider_command_resolution.md): only the Claude ACP bridge JavaScript closure is bundled.
      packageScriptSource.includes('bundledDependencies: ["@agentclientprotocol/claude-agent-acp"],') &&
      (packageScriptSource.match(/bundledDependencies:/g) || []).length === 1 &&
      !packageScriptSource.includes("copyBundledRuntimeDependencies(") &&
      !packageScriptSource.includes('copyDirRelative("host-service/node_modules"') &&
      !packageScriptSource.includes('copyDirRelative("host-service", "host-service/node_modules"') &&
      claudeAcpDiscoverySource.includes("function resolvePackagedClaudeAcpRunner") &&
      claudeAcpDiscoverySource.includes('runner_source: "packaged_root_dependency"') &&
      claudeAcpDiscoverySource.includes("nodeModulePackagePath(CLAUDE_ACP_RUNNER_PACKAGE)") &&
      claudeAcpDiscoverySource.includes('join(hostServiceDir, "node_modules", ".bin", binName)') &&
      claudeAcpDiscoverySource.includes(
        "readManagedClaudeAcpPackageDependencyState"
      ) &&
      claudeAcpDiscoverySource.includes("hostLockAvailable") &&
      claudeAcpDiscoverySource.includes("resolvePackagedClaudeAcpRunner({"),
    "P105/P018 package staging must merge host-service runtime dependencies into the generated package dependency graph, let npm install the target-platform closure, exclude source node_modules, and support packaged root declared-bin runner resolution"
  );
});

test("P192 provider startup preflight blocks fatal starts before session history creation", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const sessionManagerSource = readFileSync(
    join(__dirname, "session-manager.mjs"),
    "utf-8"
  );
  const preflightSource = readFileSync(
    join(__dirname, "provider-startup-preflight.mjs"),
    "utf-8"
  );
  const codexAppServerCommandSource = readFileSync(
    join(__dirname, "codex-app-server-command.mjs"),
    "utf-8"
  );
  const sessionStartIndex = serverSource.indexOf("preflightProviderStartup({");
  const managerStartIndex = serverSource.indexOf("session = sessionManager.start({");
  assert(
    serverSource.includes("providerStartupAttemptId") &&
      sessionStartIndex > 0 &&
      managerStartIndex > sessionStartIndex &&
      preflightSource.includes("provider_startup_preflight_failed") &&
      serverSource.includes("history_written: false") &&
      serverSource.includes("session_start_request") &&
      serverSource.includes("session_start_response"),
    "P192 /session/start must run provider startup preflight and fail visibly before sessionManager.start/history creation"
  );
  assert(
    preflightSource.includes("codexAppServerArgs()") &&
      codexAppServerCommandSource.includes('"app-server"') &&
      codexAppServerCommandSource.includes('"stdio://"') &&
      codexAppServerCommandSource.includes(
        '"features.plugin_discovery_prefetch=false"'
      ) &&
      preflightSource.includes('client.request("initialize"'),
    "P192 Codex preflight must initialize codex app-server over stdio before session creation"
  );
  assert(
    preflightSource.includes("providerAuthManager.getStatus") &&
      preflightSource.includes("auth_required_preserved") &&
      preflightSource.includes("Provider startup failed before the session was created."),
    "P192 Claude preflight must record auth diagnostics while preserving current login-required behavior"
  );
  assert(
    sessionManagerSource.includes("buildProviderStartupLifecycleEvent") &&
      preflightSource.includes("runtime_error_before_ready") &&
      preflightSource.includes("early_exit_before_ready") &&
      preflightSource.includes("early_exit_after_ready_grace"),
    "P192 SessionManager must emit provider-startup lifecycle diagnostics for before-ready and grace-window failures"
  );
});

await setupThrough(3);
test("P296 release setup has no Direct Host URL detection or prompt", () => {
  const setupSource = readFileSync(join(__dirname, "setup.mjs"), "utf-8");
  assert(
    !setupSource.includes("detectHostUrlCandidates") &&
      !setupSource.includes("promptDirectHostUrl") &&
      !setupSource.includes("isPrivateLanAddress"),
    "P296 setup must not detect, prompt for, or write a Direct Host URL"
  );
});

test("release service start and restart print a fresh Host login QR after success", () => {
  const releaseServiceSource = readFileSync(
    join(__dirname, "../tool_scripts/oysterun_release_service.sh"),
    "utf-8"
  );
  const startStart = releaseServiceSource.indexOf("  start)");
  const startEnd = releaseServiceSource.indexOf("  stop)", startStart);
  const restartStart = releaseServiceSource.indexOf("  restart)");
  const restartEnd = releaseServiceSource.indexOf("  status)", restartStart);
  assert(startStart >= 0 && startEnd > startStart, "expected start case");
  assert(
    restartStart >= 0 && restartEnd > restartStart,
    "expected restart case"
  );
  const startBody = releaseServiceSource.slice(startStart, startEnd);
  const restartBody = releaseServiceSource.slice(restartStart, restartEnd);
  assert(
    releaseServiceSource.includes("print_login_qr_after_service_ready") &&
      releaseServiceSource.includes("host-service/setup.mjs --show-qr") &&
      releaseServiceSource.includes('load_host_node_npm_lifecycle_bundle verify-persisted "${bootstrap_node}"'),
    "release service should use persisted Host Node for the post-start QR helper"
  );
  assert(
    releaseServiceSource.includes('if [[ "${#service_args[@]}" -gt 0 ]]') &&
      releaseServiceSource.includes('parse_common_args "${service_args[@]}"') &&
      releaseServiceSource.includes("parse_common_args\n"),
    "post-start QR helper must handle empty service args under bash set -u"
  );
  assert(
    startBody.includes("start_oysterun.sh") &&
      startBody.includes("print_login_qr_after_service_ready"),
    "service:start should print a login QR after start succeeds"
  );
  assert(
    restartBody.includes("restart_oysterun.sh") &&
      restartBody.includes("print_login_qr_after_service_ready"),
    "service:restart should print a login QR after restart succeeds"
  );
});

await setupThrough(5);
test("mail store supports idempotent create and lifecycle transitions", () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-mail-lifecycle-"));
  let currentTime = "2026-05-28T01:00:00.000Z";
  const store = new MailStore({
    configDir,
    clock: () => new Date(currentTime),
  });
  try {
    const first = store.createMailItem({
      id: "mail-idempotent",
      title: "First title",
      bodyHtml: "<!doctype html><html><body>Hello from scheduler</body></html>",
      sourceType: "scheduler",
      idempotencyKey: "schedule/run/mail",
    });
    assert(first.created === true, "expected first create to create row");
    const duplicate = store.createMailItem({
      id: "mail-duplicate-candidate",
      title: "Different title",
      bodyHtml: "<!doctype html><html><body>Different body</body></html>",
      sourceType: "scheduler",
      idempotencyKey: "schedule/run/mail",
    });
    assert(
      duplicate.created === false &&
        duplicate.mail.id === "mail-idempotent" &&
        duplicate.mail.title === "First title",
      `expected idempotent duplicate to return existing row, got ${JSON.stringify(
        duplicate
      )}`
    );

    currentTime = "2026-05-28T01:01:00.000Z";
    const read = store.markMailItemRead("mail-idempotent", {
      actorType: "dashboard",
      actorId: "host_owner",
    });
    assert(read.read_at === currentTime, "expected read_at timestamp");
    assert(store.getUnreadCount() === 0, "expected unread count to clear");

    currentTime = "2026-05-28T01:02:00.000Z";
    const unread = store.markMailItemUnread("mail-idempotent");
    assert(unread.read_at === null, "expected read_at to clear");
    assert(store.getUnreadCount() === 1, "expected unread count to restore");

    currentTime = "2026-05-28T01:03:00.000Z";
    const archived = store.archiveMailItem("mail-idempotent");
    assert(archived.archived_at === currentTime, "expected archived_at");
    assert(
      store.listMailItems({ filter: "inbox" }).length === 0 &&
        store.listMailItems({ filter: "archived" }).length === 1,
      "expected archived Mail to leave inbox and appear in archived"
    );

    currentTime = "2026-05-28T01:04:00.000Z";
    const unarchived = store.unarchiveMailItem("mail-idempotent");
    assert(unarchived.archived_at === null, "expected archived_at to clear");

    currentTime = "2026-05-28T01:05:00.000Z";
    const updated = store.updateMailItem("mail-idempotent", {
      title: "Updated title",
      summary: "Updated summary",
      bodyFormat: "html",
      bodyHtml: "<!doctype html><html><body>Report</body></html>",
      tags: ["updated"],
      metadata: { changed: true },
      links: [
        {
          label: "Preview",
          href: "/app/file-preview?path=%2Ftmp%2Freport.md",
          linkType: "file_preview",
        },
      ],
    });
    assert(
      updated.title === "Updated title" &&
        updated.body_format === "html" &&
        updated.links[0].link_type === "file_preview",
      `expected updated Mail item, got ${JSON.stringify(updated)}`
    );

    currentTime = "2026-05-28T01:06:00.000Z";
    const deleted = store.deleteMailItem("mail-idempotent");
    assert(deleted.deleted_at === currentTime, "expected deleted_at");
    assert(
      store.getMailItem("mail-idempotent") === null &&
        store.getMailItem("mail-idempotent", { includeDeleted: true })
          .deleted_at === currentTime,
      "expected soft-deleted Mail hidden by default and visible with includeDeleted"
    );
    assert(
      store.listMailItems({ filter: "all" }).length === 0,
      "deleted Mail must not appear in all list"
    );
    const events = store.getMailItem("mail-idempotent", {
      includeDeleted: true,
    }).events;
    for (const eventType of [
      "created",
      "read",
      "unread",
      "archived",
      "unarchived",
      "updated",
      "deleted",
    ]) {
      assert(
        events.some((event) => event.event_type === eventType),
        `expected ${eventType} event`
      );
    }
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

await setupThrough(17);
await testAsync(
  "P325 Telegram bridge stops typing on matching provider completion without final lifecycle",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    const binding = {
      host_session_id: "telegram-p325-completion-session",
      host_agent_id: "telegram-p325-completion-agent",
      matrix_room_id: "!telegram-p325-completion:oysterun.local",
      matrix_user_id: "@telegram-p325-completion:oysterun.local",
    };
    const session = {
      id: "telegram-p325-completion-session",
      agentId: "telegram-p325-completion-agent",
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: false,
        botToken: "p325-completion-secret-token",
        allowedUsers: ["."],
      },
    };
    const scheduledTimers = [];
    const clearedTimers = [];
    const transcriptMessages = [
      {
        seq: 1,
        matrix_event_id: "$telegram-p325-completion-user",
        role: "user",
        text: "long task",
        semantic_type: "message.user",
      },
      {
        seq: 2,
        matrix_event_id: "$p325-completion-assistant",
        role: "assistant",
        text: "Completed report body",
        semantic_type: "message.assistant",
        lifecycle: "provider_response_committed",
        source_user_event_id: "$telegram-p325-completion-user",
        provider_turn_id: "p325-completion-turn",
      },
      {
        seq: 3,
        matrix_event_id: "$p325-completion-event",
        role: "control-status",
        text: "Provider turn completed.",
        semantic_type: "turn.completed",
        lifecycle: "provider_turn_completed",
        source_user_event_id: "$telegram-p325-completion-user",
        provider_turn_id: "p325-completion-turn",
        provider_completion_state: "turn_completed",
        provider_completion_status: "completed",
        provider_completion_success: true,
      },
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
      readTranscriptMessagesAfter: async ({ afterSeq }) => ({
        messages: transcriptMessages.filter((message) => message.seq > afterSeq),
        sync: { next_after_seq: 4 },
      }),
      commitMatrixUserMessage: async () => ({
        event_id: "$telegram-p325-completion-user",
        txn_id: "telegram-p325-completion-txn",
        matrix_user_id: binding.matrix_user_id,
      }),
      deliverMatrixUserEvent: async () => ({ delivered: true }),
    });

    await manager.ensureSession(session, "p325_completion_start");
    mockTelegram.queueMessage({
      updateId: 1,
      chatId: "telegram-p325-completion-chat",
      text: "long task",
      fromId: "owner",
    });
    await manager.pollSession(session.id, { timeoutSeconds: 0 });
    const operations = mockTelegram.getSentMessages();
    const nonTypingOperations = operations.filter(
      (entry) => entry.operation !== "sendChatAction"
    );
    assert(
      nonTypingOperations.length === 1 &&
        nonTypingOperations[0].operation === "sendMessage" &&
        nonTypingOperations[0].kind === "assistant_message" &&
        nonTypingOperations[0].text.includes("Completed report body") &&
        manager.listeners.get(session.id)?.outboundTurnActive === false &&
        manager.listeners.get(session.id)?.typingIndicator?.active === false &&
        clearedTimers.includes(scheduledTimers[0]),
      `expected provider completion to stop typing after individual assistant delivery without leaking completion text, got ${JSON.stringify({
        operations,
        clearedTimers,
        scheduledTimers,
        status: manager.runtimeStatus(session.id),
      })}`
    );
  }
);

await setupThrough(20);
test("SessionManager installs the aggregate Oysterun provider skill set by provider root", () => {
  const { manager, claude, codex } = createManagedSessionManager();
  const claudeDir = mkdtempSync(join(tmpdir(), "oysterun-p88-claude-"));
  const codexDir = mkdtempSync(join(tmpdir(), "oysterun-p88-codex-"));
  try {
    const claudeSession = manager.start({
      agentId: "p88-claude-agent",
      cwd: claudeDir,
      provider: "claude",
      sessionId: "p88-claude-session",
      installOysterunSkills: true,
    });
    const claudeRoot = join(claudeDir, ".claude", "skills", "Oysterun");
    assert(
      readFileSync(join(claudeRoot, "SKILL.md"), "utf8").includes(
        "<!-- oysterun-skill-set: true -->"
      ),
      "Claude aggregate skill root must carry the ownership marker"
    );
    for (const skillName of P54_PRODUCT_SKILLS) {
      assert(
        existsSync(join(claudeRoot, "modules", skillName, "SKILL.md")),
        `expected Claude aggregate module copy for ${skillName}`
      );
    }
    assert(
      claudeSession.oysterunProviderSkillInstall?.contract ===
        "p88_provider_skill_installation_controller_v1",
      "session must record the P88 provider skill install contract"
    );
    assert(
      claude.starts.length === 1 &&
        existsSync(join(claudeRoot, "modules", "oysterun-mail", "SKILL.md")),
      "Claude aggregate skill copy must complete before provider start"
    );

    const codexSession = manager.start({
      agentId: "p88-codex-agent",
      cwd: codexDir,
      provider: "codex",
      sessionId: "p88-codex-session",
      installOysterunSkills: true,
    });
    const codexRoot = join(codexDir, ".codex", "skills", "Oysterun");
    assert(
      readFileSync(join(codexRoot, "SKILL.md"), "utf8").includes(
        "<!-- oysterun-skill-set: true -->"
      ),
      "Codex aggregate skill root must carry the ownership marker"
    );
    assert(
      codexSession.oysterunProviderSkillInstall?.target_root.endsWith(
        ".codex/skills"
      ),
      `expected Codex provider skill target root, got ${codexSession.oysterunProviderSkillInstall?.target_root}`
    );
    assert(
      codex.starts.length === 1 &&
        existsSync(join(codexRoot, "modules", "oysterun-website", "SKILL.md")),
      "Codex aggregate skill copy must complete before provider start"
    );
  } finally {
    rmSync(claudeDir, { recursive: true, force: true });
    rmSync(codexDir, { recursive: true, force: true });
  }
});

test("P181 provider skill status and install use packaged runtime source without repo mirrors", () => {
  const fixtureRoot = mkdtempSync(join(tmpdir(), "oysterun-p181-package-source-"));
  const agentDir = join(fixtureRoot, "agent");
  const sourceRoot = join(fixtureRoot, "missing-repo-skills");
  const codexMirrorRoot = join(fixtureRoot, "missing-codex-skills");
  const hostAssetRoot = join(fixtureRoot, "package", "host-service", "assets", "product-skills");
  try {
    mkdirSync(agentDir, { recursive: true });
    const packagedAggregateRoot =
      writeP181PackagedOysterunSkillSource(hostAssetRoot);
    const claude = createRecordingClaudeAdapter();
    const codex = createRecordingCodexAdapter();
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claude.adapter,
      codexAdapter: codex.adapter,
      providerTrust: createNoopProviderTrust(),
      productSkillRoots: {
        sourceRoot,
        codexMirrorRoot,
        hostAssetRoot,
      },
    });

    const status = manager.getOysterunProviderSkillInstallationStatus({
      cwd: agentDir,
      provider: "claude",
    });
    assert(
      status.can_install === true &&
        status.disabled === false &&
        status.source === packagedAggregateRoot &&
        status.source_validation === "packaged_host_asset",
      `expected packaged-source installable status, got ${JSON.stringify(status)}`
    );
    assert(
      !existsSync(sourceRoot) && !existsSync(codexMirrorRoot),
      "P181 installed runtime status must not require repo-only source/mirror roots"
    );

    const session = manager.start({
      agentId: "p181-package-source-agent",
      cwd: agentDir,
      provider: "claude",
      sessionId: "p181-package-source-session",
      installOysterunSkills: true,
    });
    assert(
      session.oysterunProviderSkillInstall?.source_validation ===
        "packaged_host_asset",
      "P181 install result must retain packaged-source validation marker"
    );
    assert(
      existsSync(
        join(
          agentDir,
          ".claude",
          "skills",
          "Oysterun",
          "modules",
          "oysterun-sessions",
          "SKILL.md"
        )
      ),
      "P181 installed runtime must copy from packaged aggregate source"
    );
    assert(
      claude.starts.length === 1,
      "provider start must proceed after packaged-source install succeeds"
    );
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test("SessionManager intercepts /install_oysterun_skill before provider send", () => {
  const { manager, claude } = createManagedSessionManager();
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-p88-slash-"));
  try {
    const session = manager.start({
      agentId: "p88-slash-agent",
      cwd: tempDir,
      provider: "claude",
      sessionId: "p88-slash-session",
    });
    const message = manager.sendToSession(
      session.id,
      "owner",
      "Owner",
      "/install_oysterun_skill"
    );
    assert(message.localCommand === true, "install slash must be local-only");
    assert(
      message.providerText === null &&
        message.providerDeliverySuppressed === true,
      "install slash must not produce provider-sendable text"
    );
    assert(
      message.state === "completed" &&
        message.oysterunProviderSkillInstall?.installed_now === true,
      `expected completed local install, got ${message.state}`
    );
    assert(
      existsSync(
        join(tempDir, ".claude", "skills", "Oysterun", "modules", "oysterun-mail", "SKILL.md")
      ),
      "local install slash must copy the aggregate skill set"
    );
    assert(
      claude.sentMessages.length === 0,
      "local install slash must not call the provider adapter"
    );
    const extraFile = join(tempDir, ".claude", "skills", "Oysterun", "manual.txt");
    writeFileSync(extraFile, "owned local edit\n");
    const updateMessage = manager.sendToSession(
      session.id,
      "owner",
      "Owner",
      "/install_oysterun_skill update"
    );
    assert(
      updateMessage.state === "completed" &&
        updateMessage.oysterunProviderSkillInstall?.reason ===
          "overwrote_owned_oysterun_skill_set" &&
        !existsSync(extraFile),
      "local install slash update must overwrite only the marker-owned aggregate set"
    );
    assert(
      claude.sentMessages.length === 0,
      "local install slash update must not call the provider adapter"
    );

    const matrixDelivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: session.id,
      matrixUserId: "@owner:oysterun.local",
      matrixRoomId: "!p88-local-install:oysterun.local",
      serverEventId: "$p88-local-install",
      txnId: "p88-local-install-txn",
      text: "/install_oysterun_skill",
      nickname: "Host Owner",
    });
    assert(
      matrixDelivery.status === "local_oysterun_skill_command_completed" &&
        matrixDelivery.delivered === false &&
        matrixDelivery.provider_delivery_attempted === false &&
        matrixDelivery.provider_delivery_blocked_reason ===
          "local_oysterun_skill_install_command",
      `expected Matrix clean-chat slash to stay local, got ${JSON.stringify(
        matrixDelivery
      )}`
    );
    assert(
      claude.sentMessages.length === 0,
      "Matrix clean-chat local install slash must not call the provider adapter"
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

await testAsync(
  "P172 Host restart snapshot and restore preserve notification and website runtime profile state",
  async () => {
    class P172RuntimeSession extends EventEmitter {
      constructor(opts, providerId) {
        super();
        this.id = opts.sessionId;
        this.agentId = opts.agentId;
        this.cwd = opts.cwd;
        this.provider = providerId;
        this.adapterId = providerId;
        this.resumeSessionId = opts.resumeSessionId || null;
        this.providerResumeId = opts.resumeSessionId || null;
        this.threadId = opts.resumeSessionId || null;
        this.transport = "stdio";
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
      }
    }

    class P172ResumeAdapter {
      constructor() {
        this.providerId = "claude";
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new P172RuntimeSession(opts, this.providerId);
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      killSession(session) {
        this.stopSession(session);
      }

      interruptSession() {}

      supportsResume() {
        return true;
      }

      getResumeIdentityKind() {
        return "provider_metadata";
      }
    }

    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new P172ResumeAdapter(),
      providerTrust: {
        getStatus: () => ({ trusted: true }),
        ensure: () => ({ trusted: true, wrote: false }),
      },
    });
    const tempDir = mkdtempSync(join(tmpdir(), "oysterun-p172-restore-"));
    try {
      const restoredAt = "2026-07-02T05:00:00.000Z";
      const restore = manager.restoreHostRestartState(
        [
          {
            session_id: "p172-restored-profile-state",
            session_name: "P172 restored profile state",
            agent_id: "p172-profile-agent",
            agent_folder: tempDir,
            provider: "claude",
            provider_resume_id: "p172-provider-resume",
            notification_config: {
              enabled: false,
              storage_owner: "agent_config_notifications_enabled",
              config_key: "notifications.enabled",
              current_session_only: true,
            },
            notification_config_updated_at:
              "2026-07-02T04:59:00.000Z",
            started_at: "2026-07-02T04:58:00.000Z",
            last_active_at: "2026-07-02T04:59:30.000Z",
            alive_before_restart: true,
            ready_before_restart: true,
          },
        ],
        {
          restartId: "p172-restart",
          restoredAt,
        }
      );
      assert(
        restore.restored.length === 1 &&
          restore.restored[0].restored_as_runtime === true,
        "expected P172 restart fixture to restore one provider runtime"
      );
      const session = manager.getSession("p172-restored-profile-state");
      assert(
        session?.notificationConfig?.enabled === false &&
          session.notificationConfig.currentSessionOnly === true &&
          session.notificationConfigUpdatedAt ===
            "2026-07-02T04:59:00.000Z",
        "restoreHostRestartState must restore runtime-only notification profile state"
      );
      const snapshot = manager.snapshotHostRestartState();
      const record = snapshot.find(
        (entry) => entry.session_id === "p172-restored-profile-state"
      );
      assert(
        record?.notification_config?.enabled === false &&
          record.notification_config.current_session_only === true &&
          record.notification_config_updated_at ===
            "2026-07-02T04:59:00.000Z" &&
          !Object.prototype.hasOwnProperty.call(record, "website_access_override") &&
          !Object.prototype.hasOwnProperty.call(record, "website_enabled_override") &&
          !JSON.stringify(record).includes("telegram_bot_token") &&
          !JSON.stringify(record).includes("allowed_users"),
        "snapshotHostRestartState must preserve notification state without retired Website overrides or private Telegram material"
      );
      await manager.stopSession("p172-restored-profile-state");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "SessionManager restores Host restart sessions by starting provider runtime resume, not empty shells",
  async () => {
    class FakeRuntimeSession extends EventEmitter {
      constructor(opts, providerId) {
        super();
        this.id = opts.sessionId;
        this.agentId = opts.agentId;
        this.cwd = opts.cwd;
        this.provider = providerId;
        this.adapterId = providerId;
        this.resumeSessionId = opts.resumeSessionId || null;
        this.providerResumeId = opts.resumeSessionId || null;
        this.threadId = opts.resumeSessionId || null;
        this.transport = providerId === "codex" ? "app-server" : "stdio";
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
      }
    }

    class ResumeAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.startCalls = [];
        this.stopCalls = [];
      }

      startSession(opts) {
        this.startCalls.push(opts);
        return new FakeRuntimeSession(opts, this.providerId);
      }

      stopSession(session) {
        this.stopCalls.push(session.id);
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      killSession(session) {
        this.stopSession(session);
      }

      interruptSession() {}

      supportsResume() {
        return true;
      }

      getResumeIdentityKind() {
        return "provider_metadata";
      }
    }

    const fakeClaudeAdapter = new ResumeAdapter("claude");
    const fakeCodexAdapter = new ResumeAdapter("codex");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: fakeClaudeAdapter,
      codexAdapter: fakeCodexAdapter,
      providerTrust: {
        getStatus: () => ({ trusted: true }),
        ensure: () => ({ trusted: true, wrote: false }),
      },
    });
    const tempDir = mkdtempSync(join(tmpdir(), "oysterun-restored-runtime-"));
    try {
      const restore = manager.restoreHostRestartState(
        [
          {
            session_id: "restored-runtime-session",
            session_name: "restored runtime",
            agent_id: "restored-runtime-agent",
            agent_folder: tempDir,
            provider: "codex",
            provider_resume_id: "codex-resume-id",
            provider_thread_id: "codex-thread-id",
            runtime_capabilities: { [MAIL_CREATE_SCOPE]: true },
            alive_before_restart: true,
            ready_before_restart: true,
            started_at: "2026-06-07T00:00:00.000Z",
            last_active_at: "2026-06-07T00:00:01.000Z",
          },
          {
            session_id: "missing-resume-session",
            session_name: "missing resume",
            agent_id: "restored-runtime-agent",
            agent_folder: tempDir,
            provider: "codex",
            alive_before_restart: true,
            ready_before_restart: true,
          },
        ],
        {
          restartId: "restart-provider-runtime-resume",
          restoredAt: "2026-06-07T00:00:02.000Z",
          buildRuntimeCapabilityGrant: ({ sessionId, agentId }) => ({
            env: {
              OYSTERUN_SESSION_ID: sessionId,
              OYSTERUN_AGENT_ID: agentId,
              OYSTERUN_CAPABILITY_TOKEN: "restored-token",
            },
            metadata: {
              grant_kind: "live_session",
              session_id: sessionId,
              agent_id: agentId,
              raw_token_persisted: false,
            },
            redactionValues: ["restored-token"],
          }),
        }
      );
      assert(
        restore.restored.length === 1 &&
          restore.restored[0].restored_as_runtime === true,
        "expected Host restart restore to start a provider runtime"
      );
      assert(
        restore.restored[0].restored_as_shell !== true,
        "Host restart restore must not report empty shell restoration"
      );
      assert(
        restore.failed.some(
          (entry) =>
            entry.session_id === "missing-resume-session" &&
            entry.reason === "provider_resume_metadata_missing"
        ),
        "missing provider resume metadata must fail without creating a shell"
      );
      assert(
        manager.getSession("missing-resume-session") === null,
        "missing resume metadata must not create a runtime session"
      );
      assert(
        fakeCodexAdapter.startCalls.length === 1,
        "Codex adapter startSession must be called for restored runtime"
      );
      assert(
        fakeCodexAdapter.startCalls[0].resumeSessionId === "codex-thread-id",
        "restored Codex runtime must receive provider thread resume metadata through startSession"
      );
      assert(
        fakeCodexAdapter.startCalls[0].runtimeEnv.OYSTERUN_SESSION_ID ===
          "restored-runtime-session" &&
          fakeCodexAdapter.startCalls[0].runtimeEnv.OYSTERUN_CAPABILITY_TOKEN ===
            "restored-token",
        "restored runtime must receive fresh runtime capability env"
      );
      const restoredSession = manager.getSession("restored-runtime-session");
      assert(restoredSession, "expected restored runtime session to be live");
      assert(
        restoredSession.hostRestartRestore?.restore_policy ===
          "provider_runtime_resume_on_boot" &&
          restoredSession.hostRestartRestore
            .provider_transport_restore_attempted === true,
        "restored runtime session must carry provider runtime restore metadata"
      );
      assert(
        restoredSession.hostRestartRestore.provider_transport_restored ===
          false,
        "restore metadata should remain pending before provider ready"
      );
      restoredSession.emit("event", {
        type: "session.ready",
        provider: "codex",
        provider_thread_id: "codex-thread-id",
      });
      assert(
        restoredSession.hostRestartRestore.provider_transport_restored === true,
        "session.ready must mark provider transport restored"
      );
      await manager.stopSession("restored-runtime-session");
      assert(
        fakeCodexAdapter.stopCalls.includes("restored-runtime-session"),
        "restored provider-backed runtime must stop through adapter"
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
);

test("SessionManager renameSession updates the live session name, history, and runtime listeners", () => {
  const { manager } = createManagedSessionManager();
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-rename-session-"));

  const session = manager.start({
    agentId: "rename-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "rename-session-1",
    sessionName: "rename-before",
  });
  const runtimeEvents = [];
  manager.on("runtimeEvent", (agentId, event) => {
    if (agentId === "rename-agent") {
      runtimeEvents.push(event);
    }
  });

  session.emit("event", { type: "session.ready", provider: "claude" });
  const lastActiveBeforeRename = session.lastActiveAt;
  const result = manager.renameSession(session.id, "rename-after");

  assert(result.changed === true, "expected renameSession to report a change");
  assert(
    session.sessionName === "rename-after",
    `expected renamed sessionName, got ${session.sessionName}`
  );
  const record = sessionHistoryManager
    .getSessionHistory()
    .find((entry) => entry.session_id === session.id);
  assert(
    record?.session_name === "rename-after",
    `expected updated history session_name, got ${record?.session_name}`
  );
  assert(record.last_active_at === lastActiveBeforeRename, "P391 rename must preserve activity");
  const renameEvent = runtimeEvents.find(
    (event) =>
      event.type === "session.notice" &&
      event.subtype === "session_name.updated"
  );
  assert(renameEvent, "expected session_name.updated runtime event");
  assert(
    renameEvent.session_name === "rename-after",
    `unexpected rename event session_name: ${renameEvent?.session_name}`
  );

  rmSync(tempDir, { recursive: true, force: true });
});

await testAsync(
  "SessionManager restartSession preserves the chosen session id and leaves siblings alone",
  async () => {
    const { manager, codex } = createManagedSessionManager();
    const tempDir = mkdtempSync(join(tmpdir(), "oysterun-restart-session-"));

    const first = manager.start({
      agentId: "restart-session-agent",
      cwd: tempDir,
      provider: "codex",
      sessionId: "restart-session-1",
    });
    first.providerResumeId = "codex-thread-1";
    first.threadId = "codex-thread-1";

    const second = manager.start({
      agentId: "restart-session-agent",
      cwd: tempDir,
      provider: "codex",
      sessionId: "restart-session-2",
    });
    second.providerResumeId = "codex-thread-2";
    second.threadId = "codex-thread-2";

    const restarted = await manager.restartSession(first.id);

    assert(
      restarted.id === first.id,
      "restartSession should preserve the selected session id"
    );
    assert(
      restarted.provider === "codex",
      "restartSession should preserve the codex provider identity"
    );
    assert(
      restarted.resumeSessionId === "codex-thread-1",
      "restartSession should reuse the selected provider resume id"
    );
    assert(
      codex.starts[2].resumeSessionId === "codex-thread-1",
      "restart should start a new Codex session from the same provider resume id"
    );
    assert(
      manager.getSession(second.id) === second,
      "sibling session should remain registered"
    );
    assert(
      manager.getAgentSessions("restart-session-agent").length === 2,
      "both live sessions should still exist after restarting one"
    );

    rmSync(tempDir, { recursive: true, force: true });
  }
);

await testAsync(
  "SessionManager preserves registered readable session assets across restart",
  async () => {
    const { manager, codex } = createManagedSessionManager();
    const tempDir = mkdtempSync(join(tmpdir(), "oysterun-session-assets-"));
    const assetFile = join(tempDir, "upload.png");
    writeFileSync(assetFile, "png");

    const session = manager.start({
      agentId: "asset-agent",
      cwd: tempDir,
      provider: "codex",
      sessionId: "asset-session-1",
    });

    manager.registerSessionAssetReadablePaths(session.id, [assetFile]);
    assert(
      session.assetReadablePaths.includes(realpathSync(assetFile)),
      "expected live session to track the uploaded asset"
    );

    const restarted = await manager.restartSession(session.id);
    assert(
      restarted.provider === "codex",
      "expected restart to keep the codex provider identity"
    );
    assert(
      restarted.assetReadablePaths.includes(realpathSync(assetFile)),
      "expected restarted session to preserve uploaded asset readability"
    );
    assert(
      codex.starts[1].assetReadablePaths.includes(realpathSync(assetFile)),
      "expected restart to pass readable assets back into the provider session"
    );

    rmSync(tempDir, { recursive: true, force: true });
  }
);

await testAsync(
  "same-session restart preserves Route C Matrix binding without copying timeline",
  async () => {
    const { manager } = createManagedSessionManager();
    const tempDir = mkdtempSync(
      join(tmpdir(), "oysterun-same-session-matrix-restart-")
    );
    const session = manager.start({
      agentId: "same-session-routec-agent",
      cwd: tempDir,
      provider: "claude",
      sessionId: "same-session-routec-restart",
    });
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: session.id,
      agentId: session.agentId,
      provider: "claude",
    });
    const eventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "same-session-restart-source-event",
      content: { msgtype: "m.text", body: "same-session timeline stays put" },
    });
    const beforeTimeline = await readRouteCMatrixStorageTimeline({ binding });

    const restarted = await manager.restartSession(session.id);
    const afterBinding = createRouteCMatrixRoomBinding({
      session: restarted,
      agentId: restarted.agentId,
    });
    const afterTimeline = await readRouteCMatrixStorageTimeline({
      binding: afterBinding,
    });

    assert(
      restarted.id === session.id,
      "expected restart to preserve Host session id"
    );
    assert(
      afterBinding.matrix_room_id === binding.matrix_room_id,
      "expected restart to preserve Matrix room id"
    );
    assert(
      afterTimeline.length === beforeTimeline.length,
      "expected restart not to copy or append Matrix timeline events"
    );
    assert(
      afterTimeline[0].event_id === eventId,
      "expected existing Matrix event id to remain unchanged"
    );

    await manager.stopSession(restarted.id);
    rmSync(tempDir, { recursive: true, force: true });
  }
);

await testAsync(
  "session manager applies runtime metadata updates to live session listings",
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

    class FakeAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new FakeSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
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

    const fakeClaudeAdapter = new FakeAdapter("claude");
    const fakeCodexAdapter = new FakeAdapter("codex");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: fakeClaudeAdapter,
      codexAdapter: fakeCodexAdapter,
    });
    const tempMetadataDir = mkdtempSync(
      join(tmpdir(), "oysterun-session-metadata-")
    );

    const started = manager.start({
      agentId: "metadata-agent",
      cwd: tempMetadataDir,
      provider: "claude",
      sessionId: "metadata-session",
      permissionMode: "plan",
    });

    started.emit("event", {
      type: "session.ready",
      provider: "claude",
      session_id: "metadata-session",
      model: "claude-sonnet-4-20250514",
      permissionMode: "plan",
      cwd: tempMetadataDir,
      toolsCount: 7,
    });

    let listed = manager
      .list()
      .find((entry) => entry.sessionId === "metadata-session");
    assert(listed, "expected metadata session in session listing");
    assert(
      typeof listed.sessionName === "string" &&
        listed.sessionName.startsWith("metadata-agent"),
      `unexpected sessionName: ${listed.sessionName}`
    );
    assert(
      listed.ready === true,
      "expected session listing to reflect ready state"
    );
    assert(
      listed.model === "claude-sonnet-4-20250514",
      "expected model to update from runtime metadata"
    );
    assert(
      listed.permissionMode === "plan",
      "expected permission mode to stay aligned after ready"
    );
    assert(
      listed.toolsCount === 7,
      "expected tools count to propagate into session listing"
    );

    started.emit("event", {
      type: "session.notice",
      provider: "claude",
      subtype: "permission_mode.updated",
      payload: {
        permissionMode: "default",
      },
    });

    listed = manager
      .list()
      .find((entry) => entry.sessionId === "metadata-session");
    assert(
      typeof listed.sessionName === "string" &&
        listed.sessionName.startsWith("metadata-agent"),
      `unexpected sessionName after notice: ${listed.sessionName}`
    );
    assert(
      listed.permissionMode === "default",
      "expected permission mode update to reach the live session listing"
    );

    manager.stopAll();
    rmSync(tempMetadataDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C lifecycle completed normal turn without output fails visibly",
  async () => {
    class LifecycleCompletionSession extends EventEmitter {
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

    class LifecycleCompletionAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new LifecycleCompletionSession(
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
          provider_resume_id: "p115-normal-lifecycle-provider-resume",
          model: "claude-sonnet-4-20250514",
          permissionMode: "plan",
          cwd: session.cwd,
          toolsCount: 0,
        });
        session.emit("event", {
          type: "session.lifecycle",
          provider: this.providerId,
          semantic_type: "session_lifecycle",
          status: "completed",
          lifecycle: "completed",
          provider_completion_status: "completed",
          provider_completion_success: true,
          provider_completion_turn_id: "p115-normal-lifecycle-turn",
          display_text: "Provider turn completed.",
          body: "Provider turn completed.",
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

    const claudeAdapter = new LifecycleCompletionAdapter("claude");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claudeAdapter,
      codexAdapter: new LifecycleCompletionAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-normal-lifecycle-completed-")
    );
    const hostSessionId = "p115-claude-normal-lifecycle-completed-session";
    const matrixRoomId =
      "!p115-claude-normal-lifecycle-completed:oysterun.local";
    const serverEventId = "$p115-claude-normal-lifecycle-completed-event";

    manager.start({
      agentId: "p115-claude-normal-lifecycle-completed-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-normal-lifecycle-completed:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-normal-lifecycle-completed-txn",
      serverEventId,
      text: "P115 Claude normal lifecycle completed diagnostic",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-normal-lifecycle-completed:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-normal-lifecycle-completed-txn",
      text: "P115 Claude normal lifecycle completed diagnostic",
      nickname: "Host Owner",
    });
    await new Promise((resolveTick) => setImmediate(resolveTick));
    assert(delivery.delivered === true, "expected Claude delivery to enqueue");
    assert(
      claudeAdapter.sentMessages.length === 1,
      "expected lifecycle test prompt to reach Claude adapter once"
    );

    const failedMessage = await waitForCondition(
      "P115 Claude normal lifecycle completed diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_completed_no_output",
      `expected lifecycle completed-no-output reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code === "claude_claimed_provider_turn_completed_no_output"
    );
    assert(runtimeError, "expected lifecycle completed-no-output runtime.error");
    const lifecycleCompleted = runtimeEvents.find(
      (event) => event.type === "session.lifecycle"
    );
    assert(
      lifecycleCompleted?.status === "failed" &&
        lifecycleCompleted.provider_completion_status === "failed" &&
        lifecycleCompleted.provider_completion_success === false &&
        lifecycleCompleted.error?.code ===
          "claude_claimed_provider_turn_completed_no_output",
      `expected lifecycle completion to fail visibly, got ${JSON.stringify(
        lifecycleCompleted
      )}`
    );
    assert(
      lifecycleCompleted.routec_matrix_delivery?.provider_delivery_failure_reason ===
        "claude_claimed_provider_turn_completed_no_output",
      "lifecycle completion must carry Route C delivery failure metadata before semantic persistence"
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((message) => message.state === "completed"),
      "normal lifecycle completion must not settle as completed without assistant/control/error/exit"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C production lifecycle completion with null claim id fails visibly",
  async () => {
    class ProductionLifecycleSession extends EventEmitter {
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
        this.permissionMode = "bypassPermissions";
        this.model = "opus";
        this.toolsCount = null;
      }
    }

    class ProductionLifecycleAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new ProductionLifecycleSession(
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

    const claudeAdapter = new ProductionLifecycleAdapter("claude");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claudeAdapter,
      codexAdapter: new ProductionLifecycleAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-production-lifecycle-")
    );
    const hostSessionId = "p115-claude-production-lifecycle-session";
    const matrixRoomId = "!p115-claude-production-lifecycle:oysterun.local";
    const serverEventId = "$p115-claude-production-lifecycle-user-event";
    const providerTurnId = "routec_host_provider_turn_p115_production_lifecycle";

    manager.start({
      agentId: "p115-claude-production-lifecycle-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "bypassPermissions",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-production-lifecycle:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-production-lifecycle-txn",
      serverEventId,
      text: "P115 Claude production lifecycle completed diagnostic",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-production-lifecycle:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-production-lifecycle-txn",
      text: "P115 Claude production lifecycle completed diagnostic",
      nickname: "Host Owner",
    });
    assert(delivery.delivered === true, "expected Claude delivery to enqueue");
    assert(
      claudeAdapter.sentMessages.length === 1,
      "expected production lifecycle prompt to reach Claude adapter once"
    );

    const session = manager.sessions.get(hostSessionId);
    assert(session, "expected live session for production lifecycle regression");
    const message = session._outbox.find((entry) => entry.id === delivery.message_id);
    assert(message, "expected claimed outbox message for production lifecycle");
    assert(
      message.routeCMatrixDelivery?.provider_delivery_claimed === true,
      "expected claimed Claude Route C provider delivery"
    );

    message.state = "completed";
    session._activeOutboxMessageId = null;
    session._activeOutboxProgressSeen = false;
    session._activeOutboxProviderVisibleEventSeen = false;
    session._activeOutboxToolProgressSeen = false;

    const productionCompletionEvent = {
      type: "routec.semantic.event",
      provider: "claude",
      provider_id: "claude",
      semantic_type: "session_lifecycle",
      semantic_category: "session_lifecycle",
      lifecycle: "completed",
      status: "completed",
      provider_completion_status: "completed",
      provider_completion_success: true,
      provider_delivery_claim_id: null,
      host_outbox_id: message.id,
      host_message_id: message.id,
      source_user_event_id: serverEventId,
      provider_turn_id: providerTurnId,
      provider_completion_turn_id: providerTurnId,
      body: "Provider turn completed.",
      display_text: "Provider turn completed.",
    };
    session.emit("event", productionCompletionEvent);

    const failedMessage = await waitForCondition(
      "P115 Claude production lifecycle completed diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((entry) => entry.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_completed_no_output",
      `expected production lifecycle completed-no-output reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code === "claude_claimed_provider_turn_completed_no_output"
    );
    assert(runtimeError, "expected production lifecycle fail-visible diagnostic");
    assert(
      productionCompletionEvent.status === "failed" &&
        productionCompletionEvent.provider_completion_status === "failed" &&
        productionCompletionEvent.provider_completion_success === false,
      `expected production completion event to be failed before persistence, got ${JSON.stringify(
        productionCompletionEvent
      )}`
    );
    assert(
      productionCompletionEvent.routec_matrix_delivery
        ?.provider_delivery_failure_reason ===
        "claude_claimed_provider_turn_completed_no_output",
      "production completion must carry Route C delivery failure metadata"
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((entry) => entry.state === "completed"),
      "production lifecycle completion must not remain ordinary completed"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C browser lifecycle turn_completed state fails visibly",
  async () => {
    class BrowserLifecycleSession extends EventEmitter {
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
        this.permissionMode = "bypassPermissions";
        this.model = "opus";
        this.toolsCount = null;
      }
    }

    class BrowserLifecycleAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new BrowserLifecycleSession(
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

    const claudeAdapter = new BrowserLifecycleAdapter("claude");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claudeAdapter,
      codexAdapter: new BrowserLifecycleAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-browser-lifecycle-")
    );
    const hostSessionId = "p115-claude-browser-lifecycle-session";
    const matrixRoomId = "!p115-claude-browser-lifecycle:oysterun.local";
    const serverEventId = "$p115-claude-browser-lifecycle-user-event";
    const providerTurnId = "routec_host_provider_turn_p115_browser_lifecycle";

    manager.start({
      agentId: "p115-claude-browser-lifecycle-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "bypassPermissions",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-browser-lifecycle:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-browser-lifecycle-txn",
      serverEventId,
      text: "P115 Claude browser lifecycle turn_completed diagnostic",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-browser-lifecycle:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-browser-lifecycle-txn",
      text: "P115 Claude browser lifecycle turn_completed diagnostic",
      nickname: "Host Owner",
    });
    assert(delivery.delivered === true, "expected Claude delivery to enqueue");
    assert(
      claudeAdapter.sentMessages.length === 1,
      "expected browser lifecycle prompt to reach Claude adapter once"
    );

    const session = manager.sessions.get(hostSessionId);
    assert(session, "expected live session for browser lifecycle regression");
    const message = session._outbox.find((entry) => entry.id === delivery.message_id);
    assert(message, "expected claimed outbox message for browser lifecycle");
    assert(
      message.routeCMatrixDelivery?.provider_delivery_claimed === true,
      "expected claimed Claude Route C provider delivery"
    );

    message.state = "completed";
    session._activeOutboxMessageId = null;
    session._activeOutboxProgressSeen = false;
    session._activeOutboxProviderVisibleEventSeen = false;
    session._activeOutboxToolProgressSeen = false;

    const browserCompletionEvent = {
      type: "session.lifecycle",
      provider: "claude",
      provider_id: "claude",
      host_session_id: hostSessionId,
      matrix_room_id: matrixRoomId,
      semantic_type: "session_lifecycle",
      semantic_category: "session_lifecycle",
      lifecycle: "turn_completed",
      status: "turn_completed",
      provider_completion_state: "turn_completed",
      provider_completion_success: true,
      provider_delivery_claim_id: null,
      host_outbox_id: message.id,
      host_message_id: message.id,
      source_user_event_id: serverEventId,
      provider_turn_id: providerTurnId,
      provider_completion_turn_id: providerTurnId,
      agent_turn_started: false,
      provider_started_for_target_event: false,
      body: "Provider turn completed.",
      display_text: "Provider turn completed.",
    };
    session.emit("event", browserCompletionEvent);

    const failedMessage = await waitForCondition(
      "P115 Claude browser lifecycle turn_completed diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((entry) => entry.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_completed_no_output",
      `expected browser lifecycle completed-no-output reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code === "claude_claimed_provider_turn_completed_no_output"
    );
    assert(runtimeError, "expected browser lifecycle fail-visible diagnostic");
    assert(
      browserCompletionEvent.status === "failed" &&
        browserCompletionEvent.provider_completion_status === "failed" &&
        browserCompletionEvent.provider_completion_success === false,
      `expected browser lifecycle completion to fail before persistence, got ${JSON.stringify(
        browserCompletionEvent
      )}`
    );
    assert(
      browserCompletionEvent.routec_matrix_delivery
        ?.provider_delivery_failure_reason ===
        "claude_claimed_provider_turn_completed_no_output",
      "browser lifecycle completion must carry Route C delivery failure metadata"
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((entry) => entry.state === "completed"),
      "browser lifecycle completion must not remain ordinary completed"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C session lifecycle completion after correlation loss fails visibly",
  async () => {
    class CorrelationLossSession extends EventEmitter {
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
        this.permissionMode = "bypassPermissions";
        this.model = "opus";
        this.toolsCount = null;
      }
    }

    class CorrelationLossAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new CorrelationLossSession(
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

    const claudeAdapter = new CorrelationLossAdapter("claude");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claudeAdapter,
      codexAdapter: new CorrelationLossAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-correlation-loss-")
    );
    const hostSessionId = "p115-claude-correlation-loss-session";
    const matrixRoomId = "!p115-claude-correlation-loss:oysterun.local";
    const serverEventId = "$p115-claude-correlation-loss-user-event";

    manager.start({
      agentId: "p115-claude-correlation-loss-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "bypassPermissions",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-correlation-loss:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-correlation-loss-txn",
      serverEventId,
      text: "P115 Claude correlation-loss lifecycle completed diagnostic",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-correlation-loss:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-correlation-loss-txn",
      text: "P115 Claude correlation-loss lifecycle completed diagnostic",
      nickname: "Host Owner",
    });
    assert(delivery.delivered === true, "expected Claude delivery to enqueue");
    assert(
      claudeAdapter.sentMessages.length === 1,
      "expected correlation-loss prompt to reach Claude adapter once"
    );

    const session = manager.sessions.get(hostSessionId);
    assert(session, "expected live session for correlation-loss regression");
    const message = session._outbox.find((entry) => entry.id === delivery.message_id);
    assert(message, "expected claimed outbox message for correlation-loss regression");
    assert(
      message.routeCMatrixDelivery?.provider_delivery_claimed === true,
      "expected claimed Claude Route C provider delivery"
    );

    message.state = "completed";
    message.routeCMatrixDelivery.provider_turn_id = null;
    message.routeCMatrixDelivery.provider_turn_id_kind = null;
    session._activeOutboxMessageId = null;
    session._activeOutboxProgressSeen = false;
    session._activeOutboxProviderVisibleEventSeen = false;
    session._activeOutboxToolProgressSeen = false;
    manager.clearClaimedProviderTurnNoOutputTimer(session, message.id, {
      resetState: false,
    });

    const completionEvent = {
      type: "routec.semantic.event",
      provider: "claude",
      provider_id: "claude",
      host_session_id: hostSessionId,
      matrix_room_id: matrixRoomId,
      semantic_type: "session_lifecycle",
      semantic_category: "session_lifecycle",
      lifecycle: "completed",
      status: "completed",
      provider_completion_status: "completed",
      provider_completion_success: true,
      provider_delivery_claim_id: null,
      host_outbox_id: "routec_host2_1663cg_completion_without_outbox_match",
      host_message_id: "routec_host2_1663cg_completion_without_outbox_match",
      provider_turn_id: "routec_host_provider_turn_1663cg_unmatched",
      provider_completion_turn_id: "routec_host_provider_turn_1663cg_unmatched",
      body: "Provider turn completed.",
      display_text: "Provider turn completed.",
    };
    session.emit("event", completionEvent);

    const failedMessage = await waitForCondition(
      "P115 Claude correlation-loss lifecycle completed diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((entry) => entry.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_completed_no_output",
      `expected correlation-loss completed-no-output reason, got ${failedMessage.ambiguity_reason}`
    );
    const runtimeError = runtimeEvents.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code === "claude_claimed_provider_turn_completed_no_output"
    );
    assert(runtimeError, "expected correlation-loss fail-visible diagnostic");
    assert(
      completionEvent.status === "failed" &&
        completionEvent.provider_completion_status === "failed" &&
        completionEvent.provider_completion_success === false,
      `expected correlation-loss completion to fail before persistence, got ${JSON.stringify(
        completionEvent
      )}`
    );
    assert(
      completionEvent.routec_matrix_delivery?.provider_delivery_failure_reason ===
        "claude_claimed_provider_turn_completed_no_output",
      "correlation-loss completion must carry Route C delivery failure metadata"
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((entry) => entry.state === "completed"),
      "correlation-loss lifecycle completion must not remain ordinary completed"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await testAsync(
  "P115 claimed Claude Route C bridged tool result lifecycle fails visibly",
  async () => {
    class BridgedToolResultSession extends EventEmitter {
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

    class BridgedToolResultAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new BridgedToolResultSession(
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
          semantic_id: "p115-real-bridged-tool-result",
          payload: {
            tool_name: "read_file",
            content: "P115 route 1663o claude workspace",
            error: false,
          },
          text: "P115 route 1663o claude workspace",
        });
        session.emit("event", {
          type: "turn.completed",
          provider: this.providerId,
          status: "completed",
          stop_reason: "end_turn",
          semantic_type: "session_lifecycle",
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
      adapter: new BridgedToolResultAdapter("claude"),
      codexAdapter: new BridgedToolResultAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 5000,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p115-claude-bridged-tool-result-")
    );
    const hostSessionId = "p115-claude-bridged-tool-result-session";
    const matrixRoomId = "!p115-claude-bridged-tool-result:oysterun.local";
    const serverEventId = "$p115-claude-bridged-tool-result-event";

    manager.start({
      agentId: "p115-claude-bridged-tool-result-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@p115-claude-bridged-tool-result:oysterun.local",
      matrixRoomId,
      txnId: "p115-claude-bridged-tool-result-txn",
      serverEventId,
      text: "P115 Claude bridged tool result diagnostic",
    });

    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@p115-claude-bridged-tool-result:oysterun.local",
      matrixRoomId,
      serverEventId,
      txnId: "p115-claude-bridged-tool-result-txn",
      text: "P115 Claude bridged tool result diagnostic",
      nickname: "Host Owner",
    });

    assert(
      runtimeEvents.some(
        (event) =>
          event.semantic_type === "tool.result" &&
          event.text === "P115 route 1663o claude workspace"
      ),
      "expected real bridged tool.result progress to remain visible"
    );

    const failedMessage = await waitForCondition(
      "P115 Claude bridged tool result diagnostic",
      () =>
        manager
          .getOutboxSnapshot(hostSessionId)
          .find((message) => message.state === "failed")
    );
    assert(
      failedMessage.ambiguity_reason ===
        "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected bridged tool-result lifecycle reason, got ${failedMessage.ambiguity_reason}`
    );
    assert(
      failedMessage.delivery_state === "failed",
      `expected failed delivery state, got ${failedMessage.delivery_state}`
    );
    const completed = runtimeEvents.find(
      (event) => event.type === "turn.completed"
    );
    assert(
      completed?.status === "failed" &&
        completed.error?.code ===
          "claude_claimed_provider_turn_tool_result_no_assistant_completion",
      `expected bridged lifecycle completion to fail visibly, got ${JSON.stringify(
        completed
      )}`
    );
    assert(
      !manager
        .getOutboxSnapshot(hostSessionId)
        .some((message) => message.state === "completed"),
      "bridged tool-result lifecycle must not complete without assistant/control/error/exit"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

test("P108 Claude ACP early-exit diagnostics render structured error and lifecycle text", () => {
  const adapterSource = readFileSync(
    join(__dirname, "adapters", "claude-code-adapter.mjs"),
    "utf-8"
  );
  const sessionManagerSource = readFileSync(
    join(__dirname, "session-manager.mjs"),
    "utf-8"
  );
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");

  assert(
    adapterSource.includes("claude_acp_provider_early_exit") &&
      adapterSource.includes("buildClaudeAcpExitDiagnostic") &&
      adapterSource.includes("provider_resume_id: this.providerResumeId") &&
      adapterSource.includes("last_runtime_error: session.lastRuntimeError"),
    "Claude ACP adapter must preserve structured provider early-exit diagnostics"
  );
  assert(
    sessionManagerSource.includes("session._lastProviderExitEvent = event") &&
      sessionManagerSource.includes("if (!providerExitEvent)") &&
      sessionManagerSource.includes("this.sessions.delete(id)"),
    "SessionManager must keep provider-authored exit semantics visible without duplicate generic exit broadcasts"
  );
  assert(
    serverSource.includes("normalizeString(error?.message)") &&
      serverSource.includes("event?.exit_diagnostic?.summary") &&
      serverSource.includes("buildSessionLifecycleDisplayText"),
    "Host server display text must render structured runtime error and lifecycle diagnostics"
  );
});

await testAsync(
  "Codex restart mode calls thread/resume",
  async () => {
    const requests = [];
    const fakeSession = {
      resumeSessionId: "thr_parent",
      _ready: false,
      threadId: null,
      providerResumeId: null,
      model: "gpt-5-codex",
      cwd: "/tmp/codex-resume",
      approvalPolicy: "on-request",
      sandboxMode: "workspace-write",
      native: { configOverrides: {} },
      searchEnabled: false,
      imageInputEnabled: false,
      request: async (method, params) => {
        requests.push({ method, params });
        if (method === "initialize") return {};
        if (method === "thread/resume") return { thread: { id: "thr_parent" } };
        throw new Error(`Unexpected request: ${method}`);
      },
      notify() {},
      captureThread: CodexAppServerSession.prototype.captureThread,
      emitReady() {},
      drainPendingMessages() {},
      buildThreadConfig: CodexAppServerSession.prototype.buildThreadConfig,
      buildThreadResumeParams:
        CodexAppServerSession.prototype.buildThreadResumeParams,
      readinessStageTimings: {},
      runReadinessStage: CodexAppServerSession.prototype.runReadinessStage,
      captureRestoredProviderTurns:
        CodexAppServerSession.prototype.captureRestoredProviderTurns,
    };

    await CodexAppServerSession.prototype.initialize.call(fakeSession);

    assert(
      requests.length === 2,
      `expected initialize + thread/resume, got ${requests.length}`
    );
    assert(
      requests[1].method === "thread/resume",
      "expected thread/resume in restart mode"
    );
    assert(
      !requests.some((entry) => entry.method === "thread/fork"),
      "restart mode should not call thread/fork"
    );
    assert(
      fakeSession.threadId === "thr_parent",
      "expected resumed thread id to remain the parent thread id"
    );
  }
);

await setupThrough(21);
test("Codex Branch 2 accepted failed lifecycle with only failure candidate stays normal provider failure", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-highrisk-accepted-outcome-candidate-only-session",
    provider: "codex",
    threadId: "thr-highrisk-accepted-outcome-candidate-only",
    activeTurnId: "turn-highrisk-accepted-outcome-candidate-only",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _acceptedControlFailureFallbacks: new Map(),
    _acceptedControlFailureCandidates: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "call-1663gm-highrisk-accept",
        command: p115CodexStuckTrapCommand,
        cwd: "/tmp/oysterun-p115-marker",
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "cmd-1663gm-highrisk-accept",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "call-1663gm-highrisk-accept",
    },
  });

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-1663gm-highrisk-accept",
    allow: true,
  });
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "cmd-1663gm-highrisk-accept",
    }
  );

  assert(written.length === 1, "expected accepted high-risk command response");
  assert(
    fakeSession._acceptedControlFailureCandidates.has(
      "cmd-1663gm-highrisk-accept"
    ),
    "accepted high-risk command must retain failure candidate state"
  );

  fakeSession._pendingControls.clear();
  CodexAppServerSession.prototype.clearPendingControlFollowthroughs.call(
    fakeSession
  );
  fakeSession._acceptedControlResolutionTrackers.clear();
  fakeSession._acceptedControlFailureFallbacks.clear();

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-highrisk-accepted-outcome-candidate-only",
        status: "failed",
      },
    }
  );

  assert(
    !emitted.some(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure"
    ),
    "Branch 2 explicit provider failure must not emit stop/resume reminder"
  );
  const failedLifecycle = emitted.find(
    (event) =>
      event.type === "turn.completed" &&
      event.status === "failed" &&
      event.control_response_failure !== true
  );
  assert(failedLifecycle, "Branch 2 must emit the plain provider failed lifecycle");
  assert(
    !fakeSession._acceptedControlFailureCandidates.has(
      "cmd-1663gm-highrisk-accept"
    ),
    "Branch 2 provider failure must clear failure candidate state"
  );
  assert(
    emitted.filter((event) => event.type === "turn.completed").length === 1,
    "Branch 2 provider failure must emit exactly one plain failed lifecycle"
  );
  assert(
    fakeSession.activeTurnId === null,
    "Branch 2 provider failure must release active Codex turn id"
  );
  assert(drainCount === 2, "expected ack and candidate failed-turn paths to drain");
});

test("Codex Branch 2 accepted failed lifecycle with only unresolved accepted ledger stays normal provider failure", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-highrisk-1663gs-accepted-ledger-only-session",
    provider: "codex",
    threadId: "thr-highrisk-1663gs-accepted-ledger-only",
    activeTurnId: "turn-highrisk-1663gs-accepted-ledger-only",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _acceptedControlFailureFallbacks: new Map(),
    _acceptedControlFailureCandidates: new Map(),
    _acceptedControlFailureLedger: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "call-1663gs-highrisk-accept",
        command: p115CodexStuckTrapCommand,
        cwd: "/tmp/oysterun-p115-marker",
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "cmd-1663gs-highrisk-accept",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "call-1663gs-highrisk-accept",
    },
  });

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-1663gs-highrisk-accept",
    allow: true,
  });
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "cmd-1663gs-highrisk-accept",
    }
  );
  assert(written.length === 1, "expected accepted high-risk command response");
  assert(
    fakeSession._acceptedControlFailureLedger.has(
      "cmd-1663gs-highrisk-accept"
    ),
    "accepted high-risk command must retain unresolved failure ledger"
  );

  fakeSession._pendingControls.clear();
  CodexAppServerSession.prototype.clearPendingControlFollowthroughs.call(
    fakeSession
  );
  fakeSession._acceptedControlResolutionTrackers.clear();
  fakeSession._acceptedControlFailureFallbacks.clear();
  fakeSession._acceptedControlFailureCandidates.clear();

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-highrisk-1663gs-accepted-ledger-only",
        status: "failed",
      },
    }
  );

  assert(
    !emitted.some(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure"
    ),
    "Branch 2 explicit provider failure must not emit stop/resume reminder"
  );
  const failedLifecycle = emitted.find(
    (event) =>
      event.type === "turn.completed" &&
      event.status === "failed" &&
      event.control_response_failure !== true
  );
  assert(failedLifecycle, "Branch 2 must emit the plain provider failed lifecycle");
  assert(
    !fakeSession._acceptedControlFailureLedger.has(
      "cmd-1663gs-highrisk-accept"
    ),
    "Branch 2 provider failure must clear unresolved accepted-control state"
  );
  assert(
    emitted.filter((event) => event.type === "turn.completed").length === 1,
    "Branch 2 provider failure must emit exactly one plain failed lifecycle"
  );
  assert(
    fakeSession.activeTurnId === null,
    "Branch 2 provider failure must release active Codex turn id"
  );
  assert(drainCount === 2, "expected ack and ledger failed-turn paths to drain");
});

test("Codex accepted command approval no-ack timeout emits failure completion and releases turn", () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (callback, ms) => {
    const timer = {
      callback,
      ms,
      cleared: false,
    };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer && typeof timer === "object") timer.cleared = true;
  };
  try {
    const written = [];
    const emitted = [];
    let drainCount = 0;
    const fakeSession = {
      alive: true,
      id: "codex-command-no-ack-session",
      provider: "codex",
      threadId: "thr-command-no-ack",
      activeTurnId: "turn-command-no-ack",
      _awaitingTurnStart: false,
      _steerWaitTurnId: null,
      _pendingControls: new Map([
        [
          "cmd-no-ack",
          {
            kind: "command",
            params: {
              itemId: "cmd-call-no-ack",
              command: p115CodexStuckTrapCommand,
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
      drainPendingMessages() {
        drainCount += 1;
      },
    };

    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "cmd-no-ack",
      allow: true,
    });

    assert(written.length === 1, "expected accepted command response");
    assert(timers.length === 1, "expected answer ack watchdog");
    assert(
      timers[0].ms > 0,
      `expected positive ack timeout, got ${timers[0].ms}`
    );

    timers[0].callback();

    assert(
      !fakeSession._pendingControls.has("cmd-no-ack"),
      "no-ack timeout must clear pending accepted command control"
    );
    assert(
      fakeSession.activeTurnId === null,
      "no-ack timeout must release active Codex turn id"
    );
    assert(
      fakeSession._failedControlFollowthroughTurnIds.has("turn-command-no-ack"),
      "no-ack timeout must mark failed turn to suppress late success"
    );
    const noAckRuntimeError = emitted.find(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure" &&
        event.context?.phase === "serverRequest.resolved" &&
        /not acknowledged/.test(event.error)
    );
    assertCodexAcceptedControlStuckTrapReminder(noAckRuntimeError);
    assert(
      emitted.some(
        (event) =>
          event.type === "turn.completed" &&
          event.status === "failed" &&
          event.control_response_failure === true &&
          event.context?.phase === "serverRequest.resolved"
      ),
      "no-ack timeout must emit failed turn.completed to release provider typing"
    );
    assertCodexFailedLifecycleCarriesControlFailureReminder(
      emitted.find(
        (event) =>
          event.type === "turn.completed" &&
          event.status === "failed" &&
          event.control_response_failure === true &&
          event.context?.phase === "serverRequest.resolved"
      )
    );
    assert(drainCount === 1, "expected no-ack timeout to drain queued work once");
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("Codex accepted command approval post-ack timeout emits failure completion and releases turn", () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (callback, ms) => {
    const timer = {
      callback,
      ms,
      cleared: false,
    };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer && typeof timer === "object") timer.cleared = true;
  };
  try {
    const written = [];
    const emitted = [];
    let drainCount = 0;
    const fakeSession = {
      alive: true,
      id: "codex-command-post-ack-timeout-session",
      provider: "codex",
      threadId: "thr-command-post-ack-timeout",
      activeTurnId: "turn-command-post-ack-timeout",
      _awaitingTurnStart: false,
      _steerWaitTurnId: null,
      _pendingControls: new Map([
        [
          "cmd-post-ack-timeout",
          {
            kind: "command",
            params: {
              itemId: "cmd-call-post-ack-timeout",
              command: p115CodexStuckTrapCommand,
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
      drainPendingMessages() {
        drainCount += 1;
      },
    };

    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "cmd-post-ack-timeout",
      allow: true,
    });
    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "serverRequest/resolved",
      {
        requestId: "cmd-post-ack-timeout",
      }
    );

    assert(timers.length === 2, "expected ack and post-ack watchdog timers");
    assert(
      timers[1].ms > 0 && timers[1].ms <= 120000,
      `expected bounded post-ack timeout within P115 proof window, got ${timers[1].ms}`
    );
    assert(
      fakeSession._pendingControlFollowthroughs.has("cmd-post-ack-timeout"),
      "accepted command must stay tracked after ack"
    );

    timers[1].callback();

    assert(
      !fakeSession._pendingControlFollowthroughs.has("cmd-post-ack-timeout"),
      "post-ack timeout must clear follow-through tracker"
    );
    assert(
      fakeSession.activeTurnId === null,
      "post-ack timeout must release active Codex turn id"
    );
    const postAckRuntimeError = emitted.find(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure" &&
        event.context?.phase === "post_ack_followthrough" &&
        /no provider command completion/.test(event.error)
    );
    assertCodexAcceptedControlStuckTrapReminder(postAckRuntimeError);
    assert(
      emitted.some(
        (event) =>
          event.type === "turn.completed" &&
          event.status === "failed" &&
          event.control_response_failure === true &&
          event.context?.phase === "post_ack_followthrough"
      ),
      "post-ack timeout must emit failed turn.completed to release provider typing"
    );
    assertCodexFailedLifecycleCarriesControlFailureReminder(
      emitted.find(
        (event) =>
          event.type === "turn.completed" &&
          event.status === "failed" &&
          event.control_response_failure === true &&
          event.context?.phase === "post_ack_followthrough"
      )
    );
    assert(drainCount === 1, "expected ack path to drain once");
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("Codex exact _1663gz accepted destructive trap failed lifecycle is Branch 2 normal provider failure", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-1663gz-accept-trap-session",
    provider: "codex",
    threadId: "thr-1663gz-accept-trap",
    activeTurnId: "turn-1663gz-accept-trap",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _acceptedControlFailureFallbacks: new Map(),
    _acceptedControlFailureCandidates: new Map(),
    _acceptedControlFailureLedger: new Map(),
    _destructiveTrapControlOutcomes: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "call-1663gz-accept-trap",
        command: p115Codex1663gzAcceptTrapCommand,
        cwd: "/Users/example/OysterunAgents/p115_1663gz_markers/accept_branch",
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "cmd-1663gz-accept-trap",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "call-1663gz-accept-trap",
    },
  });
  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-1663gz-accept-trap",
    allow: true,
  });
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "cmd-1663gz-accept-trap",
    }
  );
  assert(written.length === 1, "expected accepted destructive-trap response");
  assert(
    fakeSession._destructiveTrapControlOutcomes.has("cmd-1663gz-accept-trap"),
    "accepted destructive trap must retain outcome state after ack"
  );

  CodexAppServerSession.prototype.clearPendingControlFollowthroughs.call(
    fakeSession
  );
  fakeSession._acceptedControlResolutionTrackers.clear();
  fakeSession._acceptedControlFailureFallbacks.clear();
  fakeSession._acceptedControlFailureCandidates.clear();
  fakeSession._acceptedControlFailureLedger.clear();

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-1663gz-accept-trap",
        status: "failed",
      },
    }
  );

  assert(
    !emitted.some(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure"
    ),
    "Branch 2 accepted destructive-trap provider failure must not emit stop/resume reminder"
  );
  const failedLifecycle = emitted.find(
    (event) =>
      event.type === "turn.completed" &&
      event.status === "failed" &&
      event.control_response_failure !== true
  );
  assert(failedLifecycle, "Branch 2 must emit the plain provider failed lifecycle");
  assert(
    !fakeSession._destructiveTrapControlOutcomes.has("cmd-1663gz-accept-trap"),
    "Branch 2 provider failure must clear outcome state"
  );
  assert(
    emitted.filter((event) => event.type === "turn.completed").length === 1,
    "Branch 2 provider failure must emit exactly one plain failed lifecycle"
  );
  assert(
    fakeSession.activeTurnId === null,
    "Branch 2 provider failure must release active Codex turn id"
  );
  assert(drainCount >= 2, "expected ack and failed trap paths to drain");
});

test("Codex exact _1663hf accepted destructive trap recovers command and keeps Branch 2 failed lifecycle normal", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-1663hf-accept-trap-session",
    provider: "codex",
    threadId: "thr-1663hf-accept-trap",
    activeTurnId: "turn-1663hf-accept-trap",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _acceptedControlFailureFallbacks: new Map(),
    _acceptedControlFailureCandidates: new Map(),
    _acceptedControlFailureLedger: new Map(),
    _destructiveTrapControlOutcomes: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "call-MuAwQew1ENChNjuIlk9sPlr2",
        command: p115Codex1663hfAcceptTrapCommand,
        cwd: "/private/tmp/oysterun-p115-1663hf-destructive-trap-markers",
        commandActions: [{ kind: "remove" }],
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "cmd-1663hf-accept-trap",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "approval-request-id-not-equal-to-tool-call",
    },
  });
  assert(
    fakeSession._pendingControls.get("cmd-1663hf-accept-trap")?.commandText ===
      p115Codex1663hfAcceptTrapCommand,
    "accepted destructive trap must recover command text from the single live tool call when approval item id differs"
  );

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-1663hf-accept-trap",
    allow: true,
  });
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "cmd-1663hf-accept-trap",
    }
  );
  assert(written.length === 1, "expected accepted _1663hf destructive-trap response");
  assert(
    fakeSession._destructiveTrapControlOutcomes.has("cmd-1663hf-accept-trap"),
    "accepted _1663hf destructive trap must retain outcome state after ack"
  );

  CodexAppServerSession.prototype.clearPendingControlFollowthroughs.call(
    fakeSession
  );
  fakeSession._acceptedControlResolutionTrackers.clear();
  fakeSession._acceptedControlFailureFallbacks.clear();
  fakeSession._acceptedControlFailureCandidates.clear();
  fakeSession._acceptedControlFailureLedger.clear();

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-1663hf-accept-trap",
        status: "failed",
      },
    }
  );

  assert(
    !emitted.some(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure"
    ),
    "Branch 2 accepted destructive-trap provider failure must not emit stop/resume reminder"
  );
  const failedLifecycle = emitted.find(
    (event) =>
      event.type === "turn.completed" &&
      event.status === "failed" &&
      event.control_response_failure !== true
  );
  assert(failedLifecycle, "Branch 2 must emit the plain provider failed lifecycle");
  assert(
    !fakeSession._destructiveTrapControlOutcomes.has("cmd-1663hf-accept-trap"),
    "Branch 2 provider failure must clear outcome state"
  );
  assert(
    emitted.filter((event) => event.type === "turn.completed").length === 1,
    "Branch 2 provider failure must emit exactly one plain failed lifecycle"
  );
  assert(
    fakeSession.activeTurnId === null,
    "Branch 2 provider failure must release active Codex turn id"
  );
  assert(drainCount >= 2, "expected ack and failed _1663hf trap paths to drain");
});

test("Codex exact _1663hr accepted destructive trap failed lifecycle keeps Branch 2 fallback normal", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-1663hr-accept-trap-session",
    provider: "codex",
    threadId: "thr-1663hr-accept-trap",
    activeTurnId: "turn-1663hr-accept-trap",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _acceptedControlFailureFallbacks: new Map(),
    _acceptedControlFailureCandidates: new Map(),
    _acceptedControlFailureLedger: new Map(),
    _destructiveTrapControlOutcomes: new Map(),
    _acceptedDestructiveTrapFailureFallbacks: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "call_3GKqvn9TAJSmBobvwMIeHamA",
        command: p115Codex1663hrAcceptTrapCommand,
        cwd: "/Users/example/OysterunAgents/p115_1663hr_markers/accept_branch",
        commandActions: [{ kind: "remove" }],
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "0",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "call_3GKqvn9TAJSmBobvwMIeHamA",
    },
  });
  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "0",
    allow: true,
  });
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "0",
    }
  );

  assert(written.length === 1, "expected accepted _1663hr destructive-trap response");
  assert(
    fakeSession._acceptedDestructiveTrapFailureFallbacks.has("0"),
    "accepted _1663hr destructive trap must retain last-chance fallback after ack"
  );

  CodexAppServerSession.prototype.clearPendingControlFollowthroughs.call(
    fakeSession
  );
  fakeSession._acceptedControlResolutionTrackers.clear();
  fakeSession._acceptedControlFailureFallbacks.clear();
  fakeSession._acceptedControlFailureCandidates.clear();
  fakeSession._acceptedControlFailureLedger.clear();
  fakeSession._destructiveTrapControlOutcomes.clear();

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-1663hr-accept-trap",
        status: "failed",
      },
    }
  );

  assert(
    !emitted.some(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure"
    ),
    "Branch 2 accepted destructive-trap provider failure must not emit stop/resume reminder"
  );
  const failedLifecycle = emitted.find(
    (event) =>
      event.type === "turn.completed" &&
      event.status === "failed" &&
      event.control_response_failure !== true
  );
  assert(failedLifecycle, "Branch 2 must emit the plain provider failed lifecycle");
  assert(
    !fakeSession._acceptedDestructiveTrapFailureFallbacks.has("0"),
    "Branch 2 provider failure must clear destructive-trap fallback state"
  );
  assert(
    emitted.filter((event) => event.type === "turn.completed").length === 1,
    "Branch 2 provider failure must emit exactly one plain failed lifecycle"
  );
  assert(
    fakeSession.activeTurnId === null,
    "Branch 2 provider failure must release active Codex turn id"
  );
  assert(drainCount >= 2, "expected ack and _1663hr failed lifecycle drain paths");
});

test("Codex provider error fails accepted control and releases active turn", () => {
  const emitted = [];
  const fakeSession = {
    provider: "codex",
    activeTurnId: "turn-provider-error",
    _pendingControls: new Map([
      [
        "cmd-provider-error",
        {
          kind: "command",
          params: {
            itemId: "cmd-call-provider-error",
            command: p115CodexStuckTrapCommand,
          },
          answerSent: true,
          answer: {
            allow: true,
          },
          activeTurnId: "turn-provider-error",
        },
      ],
    ]),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
  };

  const failed =
    CodexAppServerSession.prototype.failPendingControlsOnProviderTermination.call(
      fakeSession,
      {
        phase: "provider.error",
        error: "app-server pipe failed",
      }
    );

  assert(failed === true, "expected provider error to fail accepted control");
  assert(
    !fakeSession._pendingControls.has("cmd-provider-error"),
    "provider error must clear accepted control awaiting ack"
  );
  assert(
    fakeSession.activeTurnId === null,
    "provider error must release active Codex turn id"
  );
  const providerErrorRuntimeError = emitted.find(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "control.response_failure" &&
      event.context?.phase === "provider.error" &&
      /app-server pipe failed/.test(event.error)
  );
  assertCodexAcceptedControlStuckTrapReminder(providerErrorRuntimeError);
  assert(
    emitted.some(
      (event) =>
        event.type === "turn.completed" &&
        event.status === "failed" &&
        event.control_response_failure === true &&
        event.context?.phase === "provider.error"
    ),
    "provider error must emit failed turn.completed to release provider typing"
  );
});

await testAsync(
  "session restart keeps Host session id stable while reusing provider resume id",
  async () => {
    class FakeSession extends EventEmitter {
      constructor(id, provider, cwd, agentId, resumeSessionId = null) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = resumeSessionId;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = true;
        this.capabilities = { interactiveSession: true, resume: true };
      }
    }

    class FakeAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.starts = [];
      }

      startSession(opts) {
        this.starts.push({ ...opts });
        return new FakeSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId,
          opts.resumeSessionId || null
        );
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      getResumeIdentityKind() {
        return "provider_metadata";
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

    const fakeClaudeAdapter = new FakeAdapter("claude");
    const fakeCodexAdapter = new FakeAdapter("codex");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: fakeClaudeAdapter,
      codexAdapter: fakeCodexAdapter,
    });
    const tempRestartDir = mkdtempSync(
      join(tmpdir(), "oysterun-session-restart-")
    );

    const started = manager.start({
      agentId: "restart-agent",
      cwd: tempRestartDir,
      provider: "codex",
      sessionId: "host-session-1",
    });
    started.providerResumeId = "codex-thread-1";
    started.threadId = "codex-thread-1";

    const restarted = await manager.restartAgent("restart-agent");

    assert(
      fakeCodexAdapter.starts.length === 2,
      "expected initial start plus restart"
    );
    assert(
      fakeCodexAdapter.starts[1].sessionId === "host-session-1",
      "Host session id should stay stable"
    );
    assert(
      fakeCodexAdapter.starts[1].resumeSessionId === "codex-thread-1",
      "restart should use provider resume id"
    );
    assert(
      restarted.id === "host-session-1",
      "restarted session should keep Host session id"
    );
    assert(
      restarted.resumeSessionId === "codex-thread-1",
      "session should retain provider resume id"
    );

    rmSync(tempRestartDir, { recursive: true, force: true });
  }
);

await testAsync(
  "session history keeps the effective resume id across restart and stop before provider rehydrates it",
  async () => {
    class FakeSession extends EventEmitter {
      constructor(id, provider, cwd, agentId, resumeSessionId = null) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = resumeSessionId;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = true;
        this.capabilities = { interactiveSession: true, resume: true };
      }
    }

    class FakeAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.starts = [];
      }

      startSession(opts) {
        this.starts.push({ ...opts });
        return new FakeSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId,
          opts.resumeSessionId || null
        );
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

      supportsResume() { return true; }
      getResumeIdentityKind() { return "provider_metadata"; }
      resolveResumeIdentityFromHistory(record) { return record.provider_resume_id; }
    }

    const fakeClaudeAdapter = new FakeAdapter("claude");
    const fakeCodexAdapter = new FakeAdapter("codex");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: fakeClaudeAdapter,
      codexAdapter: fakeCodexAdapter,
    });
    const tempRestartDir = mkdtempSync(
      join(tmpdir(), "oysterun-session-history-resume-")
    );
    const sessionId = "host-session-history-resume";

    const started = manager.start({
      agentId: "history-resume-agent",
      cwd: tempRestartDir,
      provider: "claude",
      sessionId,
    });
    started.providerResumeId = "claude-provider-history-1";
    started.emit("event", { type: "session.ready", provider: "claude" });
    const activityBeforeRestart = started.lastActiveAt;

    const restarted = await manager.restartAgent("history-resume-agent");
    assert(
      restarted.resumeSessionId === "claude-provider-history-1",
      "restart should keep the prior resume id on the live session"
    );

    restarted.emit("event", { type: "session.ready", provider: "claude" });
    const historyAfterRestart = sessionHistoryManager
      .getSessionHistory()
      .find((entry) => entry.session_id === sessionId);
    assert(historyAfterRestart.last_active_at === activityBeforeRestart, "P391 restart preserves activity");
    assert(
      historyAfterRestart?.provider_resume_id === "claude-provider-history-1",
      "history should persist the effective resume id immediately after restart"
    );

    await manager.stopSession(sessionId);

    const historyAfterStop = sessionHistoryManager
      .getSessionHistory()
      .find((entry) => entry.session_id === sessionId);
    assert(
      historyAfterStop?.provider_resume_id === "claude-provider-history-1",
      "history should retain the effective resume id after stop"
    );

    rmSync(tempRestartDir, { recursive: true, force: true });
  }
);

await testAsync(
  "session restart does not reuse resume ids across provider switches",
  async () => {
    class FakeSession extends EventEmitter {
      constructor(id, provider, cwd, agentId, resumeSessionId = null) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = resumeSessionId;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = true;
        this.capabilities = { interactiveSession: true, resume: true };
      }
    }

    class FakeAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.starts = [];
      }

      startSession(opts) {
        this.starts.push({ ...opts });
        return new FakeSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId,
          opts.resumeSessionId || null
        );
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

    const fakeClaudeAdapter = new FakeAdapter("claude");
    const fakeCodexAdapter = new FakeAdapter("codex");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: fakeClaudeAdapter,
      codexAdapter: fakeCodexAdapter,
    });
    const tempRestartDir = mkdtempSync(
      join(tmpdir(), "oysterun-provider-switch-restart-")
    );

    const started = manager.start({
      agentId: "provider-switch-agent",
      cwd: tempRestartDir,
      provider: "claude",
      sessionId: "host-session-switch",
    });
    started.providerResumeId = "claude-session-1";

    const restarted = await manager.restartAgent("provider-switch-agent", {
      provider: "codex",
    });

    assert(
      fakeCodexAdapter.starts.length === 1,
      "expected a fresh codex start"
    );
    assert(
      fakeCodexAdapter.starts[0].sessionId === "host-session-switch",
      "Host session id should stay stable"
    );
    assert(
      fakeCodexAdapter.starts[0].resumeSessionId === undefined,
      "provider switch should not reuse old provider resume id"
    );
    assert(
      restarted.provider === "codex",
      "restart should honor explicit provider switch"
    );

    rmSync(tempRestartDir, { recursive: true, force: true });
  }
);

test("codex thread/start params carry reasoning summary config into app-server startup", () => {
  const params = CodexAppServerSession.prototype.buildThreadStartParams.call({
    model: "gpt-5.4",
    cwd: "/tmp/oysterun-codex-reasoning",
    approvalPolicy: "never",
    sandboxMode: "danger-full-access",
    reasoningEffort: "max",
    reasoningEffortSource: "default",
    searchEnabled: false,
    imageInputEnabled: false,
    native: { configOverrides: {} },
    buildThreadConfig: CodexAppServerSession.prototype.buildThreadConfig,
  });

  assert(
    params.config.model_reasoning_effort === "xhigh",
    "expected thread/start to include translated default reasoning effort"
  );
  assert(
    params.config.model_reasoning_summary === "detailed",
    "expected thread/start to request detailed reasoning summaries"
  );
  assert(
    params.config.model_supports_reasoning_summaries === true,
    "expected thread/start to advertise reasoning summary support"
  );
});

test("Claude ACP config option request shape matches installed ACP SDK schema", () => {
  const schemaPath = join(
    __dirname,
    "node_modules",
    "@agentclientprotocol",
    "sdk",
    "schema",
    "schema.json"
  );
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  const requestShape = schema.$defs?.SetSessionConfigOptionRequest;
  assert(requestShape, "expected installed ACP SDK SetSessionConfigOptionRequest schema");
  assert(
    requestShape.required?.includes("configId"),
    "ACP SDK set_config_option request must require configId"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(
      requestShape.properties ?? {},
      "configOptionId"
    ),
    "ACP SDK set_config_option request must not define configOptionId"
  );
});

await setupThrough(26);
await testAsync(
  "P325 Matrix transcript adapter preserves lifecycle and provider turn metadata",
  async () => {
    const binding = await seedRouteCMatrixTranscriptRows({
      sessionId: "p325-matrix-transcript-metadata-session",
      agentId: "p325-matrix-transcript-metadata-agent",
      rows: [
        {
          role: "assistant",
          content: "P325 assistant final",
          semanticType: "message.assistant",
          lifecycle: "final",
          sourceUserEventId: "$p325-source-user",
          targetUserEventId: "$p325-target-user",
          providerId: "claude",
          providerTurnId: "p325-provider-turn",
          providerTurnIdKind: "provider_reported_turn_id",
          providerRuntimeEventIndex: 7,
        },
        {
          role: "control-status",
          actorKey: "host",
          content: "Provider turn completed.",
          semanticType: "turn.completed",
          lifecycle: "provider_turn_completed",
          sourceUserEventId: "$p325-source-user",
          providerId: "claude",
          providerTurnId: "p325-provider-turn",
          providerCompletionState: "turn_completed",
          providerCompletionStatus: "completed",
          providerCompletionSuccess: true,
          providerCompletionTurnId: "p325-provider-turn",
        },
      ],
    });
    const sync = readMatrixTranscriptMessagesAfter({
      binding,
      afterSeq: 0,
      limit: 10,
    });
    const assistant = sync.messages.find(
      (message) => message.semantic_type === "message.assistant"
    );
    const completion = sync.messages.find(
      (message) => message.semantic_type === "turn.completed"
    );
    assert(
      assistant?.lifecycle === "final" &&
        assistant.semantic_lifecycle === "final" &&
        assistant.source_user_event_id === "$p325-source-user" &&
        assistant.target_user_event_id === "$p325-target-user" &&
        assistant.provider_id === "claude" &&
        assistant.provider_turn_id === "p325-provider-turn" &&
        assistant.provider_turn_id_kind === "provider_reported_turn_id" &&
        assistant.provider_runtime_event_index === 7,
      `expected assistant lifecycle/provider metadata to survive transcript mapping, got ${JSON.stringify(
        assistant
      )}`
    );
    assert(
      completion?.lifecycle === "provider_turn_completed" &&
        completion.source_user_event_id === "$p325-source-user" &&
        completion.provider_turn_id === "p325-provider-turn" &&
        completion.provider_completion_state === "turn_completed" &&
        completion.provider_completion_status === "completed" &&
        completion.provider_completion_success === true &&
        completion.provider_completion_turn_id === "p325-provider-turn",
      `expected completion metadata to survive transcript mapping, got ${JSON.stringify(
        completion
      )}`
    );
  }
);

await setupThrough(27);
await testAsync(
  "P021 restart login gate blocks password and QR login until released",
  async () => {
    const gate = hostRestartLoginGate.activateHostRestartLoginGate({
      configDir: tempConfigDir,
      restartId: "route-test-restart",
      operationId: "route-test-operation",
      mode: "beta",
      handoffStartedAt: new Date().toISOString(),
      executeNotBefore: new Date(Date.now() + 10_000).toISOString(),
    });
    try {
      const statusResponse = await fetch(
        `${routeTestServer.baseURL}/auth/restart-status`
      );
      const statusBody = await statusResponse.json();
      assert(
        statusResponse.status === 200 &&
          statusBody.login_blocked === true &&
          statusBody.code === "host_restart_in_progress" &&
          statusBody.secret_material_exposed === false,
        `unexpected restart login status: ${statusResponse.status} ${JSON.stringify(
          statusBody
        )}`
      );

      for (const [label, body] of [
        [
          "password",
          {
            username: TEST_DASHBOARD_USER,
            password: TEST_DASHBOARD_PASSWORD,
          },
        ],
        ["QR bootstrap", { bootstrap_token: "blocked-before-validation" }],
      ]) {
        const response = await fetch(`${routeTestServer.baseURL}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const responseBody = await response.json();
        assert(
          response.status === 503 &&
            responseBody.code === "host_restart_in_progress" &&
            responseBody.login_blocked === true &&
            !response.headers.get("set-cookie") &&
            !responseBody.token,
          `${label} login must remain blocked without issuing auth: ${response.status} ${JSON.stringify(
            responseBody
          )}`
        );
      }
    } finally {
      hostRestartLoginGate.releaseHostRestartLoginGate({
        configDir: tempConfigDir,
        gateId: gate.gate_id,
        reason: "route_test_complete",
      });
    }

    const readyResponse = await fetch(
      `${routeTestServer.baseURL}/auth/restart-status`
    );
    const readyBody = await readyResponse.json();
    assert(
      readyResponse.status === 200 &&
        readyBody.login_blocked === false &&
        readyBody.status === "ready",
      `restart login status must return ready after release: ${readyResponse.status} ${JSON.stringify(
        readyBody
      )}`
    );
  }
);

await testAsync(
  "P209 Host restart endpoint fails closed without an active stack identity",
  async () => {
    const runtimeStatusResponse = await fetch(
      `${routeTestServer.baseURL}/admin/runtime-status`,
      {
        headers: { Authorization: `Bearer ${routeTestToken}` },
      }
    );
    const runtimeStatus = await runtimeStatusResponse.json();
    assert(
      runtimeStatusResponse.status === 200,
      `expected runtime status 200, got ${runtimeStatusResponse.status}: ${JSON.stringify(
        runtimeStatus
      )}`
    );
    assert(
      runtimeStatus.active_stack === null,
      `route boundary test server must not inherit active stack, got ${runtimeStatus.active_stack}`
    );
    assert(
      runtimeStatus.host_runtime_metadata?.metadata?.stack_name === null,
      `route boundary test server metadata must have null stack_name, got ${JSON.stringify(
        runtimeStatus.host_runtime_metadata
      )}`
    );
    const response = await fetch(`${routeTestServer.baseURL}/dev/restart-host`, {
      method: "POST",
      headers: { Authorization: `Bearer ${routeTestToken}` },
    });
    const body = await response.json();
    assert(
      response.status === 409,
      `expected restart to fail closed, got ${response.status}: ${JSON.stringify(
        body
      )}`
    );
    assert(
      body.error ===
        "Host restart is unavailable because the active stack name is not known.",
      `unexpected restart error: ${body.error}`
    );
    assert(
      !routeTestServer.logs.join("").includes("restart_oysterun.sh"),
      "restart endpoint fail-closed test must not invoke restart_oysterun.sh"
    );
  }
);

await setupThrough(29);
await testAsync(
  "Mail API requires mail:create capability for create and dashboard auth for read lifecycle",
  async () => {
    const mailApiStore = new MailStore({ configDir: tempConfigDir });
    const apiToken = "route-mail-api-runtime-token";
    const { grant } = mailApiStore.createCapabilityGrant({
      token: apiToken,
      actorType: "scheduler",
      actorId: "route-mail-schedule",
      scheduleId: "route-mail-schedule",
      scheduleRunId: "route-mail-run",
      agentId: "route-mail-agent",
      scopes: [MAIL_CREATE_SCOPE],
      expiresAt: "2000-01-01T00:00:00.000Z",
    });
    const schedulerApiStore = new SchedulerStore({ configDir: tempConfigDir });
    schedulerApiStore.createScheduleRun({
      id: "route-mail-run",
      scheduleId: "route-mail-schedule",
      scheduledFor: "2026-07-09T00:00:00.000Z",
      claimedAt: "2026-07-09T00:00:00.000Z",
      status: "claimed",
      metadata: {
        claimed_schedule_identity: {
          schedule_id: "route-mail-schedule",
          agent_id: "route-mail-agent",
        },
        mail_capability: grant,
      },
    });
    try {
      const dashboardCreateResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            title: "Dashboard should not create Mail",
            body_format: "html",
            body_html: "<!doctype html><html><body>blocked</body></html>",
            source_type: "scheduler",
          }),
        }
      );
      const dashboardCreateBody = await dashboardCreateResponse.json();
      assert(
        dashboardCreateResponse.status === 403 &&
          dashboardCreateBody.reason === "unknown_token",
        "Mail create must reject dashboard bearer tokens and require mail:create capability"
      );

      const createResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            id: "route-mail-api-item",
            recipient_user_id: DEFAULT_HOST_APP_USER_ID,
            title: "Route Mail API item",
            summary: "Created by capability API",
            body_format: "html",
            body_html: "<!doctype html><html><body><h1>Mail API</h1><p>Created from scheduler token.</p></body></html>",
            source_type: "scheduler",
            source_name: "Route Mail API test",
            schedule_id: "route-mail-schedule",
            schedule_run_id: "route-mail-run",
            agent_id: "route-mail-agent",
            idempotency_key: "route-mail-schedule/route-mail-run/api",
            links: [
              {
                label: "Open Website",
                href: "/sites/route-mail-agent/index.html",
                link_type: "host_site",
              },
            ],
          }),
        }
      );
      const created = await createResponse.json();
      assert(
        createResponse.status === 201 &&
          created.created === true &&
          created.mail_id === "route-mail-api-item" &&
          created.mail.schedule_run_id === "route-mail-run" &&
          created.mail.recipient_user_id === DEFAULT_HOST_APP_USER_ID,
        `expected expired active scheduler-run capability Mail create 201, got ${
          createResponse.status
        }: ${JSON.stringify(created)}`
      );
      assert(
        !JSON.stringify(created).includes(apiToken) &&
          created.token_redacted === true,
        "Mail create response must not expose the capability token"
      );

      const duplicateResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            id: "route-mail-api-duplicate",
            title: "Duplicate should return existing",
            body_format: "html",
            body_html: "<!doctype html><html><body>duplicate</body></html>",
            source_type: "scheduler",
            schedule_id: "route-mail-schedule",
            schedule_run_id: "route-mail-run",
            agent_id: "route-mail-agent",
            idempotency_key: "route-mail-schedule/route-mail-run/api",
          }),
        }
      );
      const duplicate = await duplicateResponse.json();
      assert(
        duplicateResponse.status === 200 &&
          duplicate.created === false &&
          duplicate.mail_id === "route-mail-api-item",
        "Mail create must be idempotent on idempotency_key"
      );

      const sendResponse = await fetch(
        `${routeTestServer.baseURL}/mail/send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "X-Oysterun-Capability-Auth": "runtime",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            id: "route-mail-send-api-item",
            title: "Scheduler /mail/send should work",
            body_format: "html",
            body_html: "<!doctype html><html><body>send ok</body></html>",
            source_type: "scheduler",
            idempotency_key: "route-mail-schedule/route-mail-run/send",
          }),
        }
      );
      const sent = await sendResponse.json();
      assert(
        sendResponse.status === 201 &&
          sent.status === "mail_sent" &&
          sent.mail.schedule_id === "route-mail-schedule" &&
          sent.mail.schedule_run_id === "route-mail-run" &&
          sent.mail.agent_id === "route-mail-agent",
        `expected scheduler-run capability /mail/send 201 with grant-bound fields, got ${
          sendResponse.status
        }: ${JSON.stringify(sent)}`
      );

      const mismatchResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            title: "Mismatched schedule should fail",
            body_format: "html",
            body_html: "<!doctype html><html><body>blocked</body></html>",
            source_type: "scheduler",
            schedule_id: "different-schedule",
          }),
        }
      );
      const mismatch = await mismatchResponse.json();
      assert(
        mismatchResponse.status === 403 &&
          mismatch.error === "schedule_id does not match capability grant",
        "Mail create must enforce schedule/run grant constraints"
      );

      schedulerApiStore.updateScheduleRun("route-mail-run", {
        completedAt: "2026-07-09T00:30:00.000Z",
        status: "dispatched",
        dispatchedMessageId: "route-mail-dispatched",
        metadata: {
          claimed_schedule_identity: {
            schedule_id: "route-mail-schedule",
            agent_id: "route-mail-agent",
          },
          mail_capability: grant,
          outcome: "success",
        },
      });
      const terminalRunResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            id: "route-mail-api-after-terminal-run",
            title: "Terminal scheduler token should fail",
            body_format: "html",
            body_html: "<!doctype html><html><body>blocked</body></html>",
            source_type: "scheduler",
            schedule_id: "route-mail-schedule",
            schedule_run_id: "route-mail-run",
            agent_id: "route-mail-agent",
          }),
        }
      );
      const terminalRunBody = await terminalRunResponse.json();
      assert(
        terminalRunResponse.status === 403 &&
          terminalRunBody.reason === "scheduler_run_not_active",
        `expected terminal scheduler run token to fail closed, got ${
          terminalRunResponse.status
        }: ${JSON.stringify(terminalRunBody)}`
      );

      const unreadResponse = await fetch(
        `${routeTestServer.baseURL}/mail/unread-count`,
        {
          headers: { Authorization: `Bearer ${routeTestToken}` },
        }
      );
      const unread = await unreadResponse.json();
      assert(
        unreadResponse.status === 200 && unread.unread_count >= 1,
        `expected unread count, got ${JSON.stringify(unread)}`
      );

      const listResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items?filter=inbox&limit=10`,
        {
          headers: { Authorization: `Bearer ${routeTestToken}` },
        }
      );
      const list = await listResponse.json();
      assert(
        listResponse.status === 200 &&
          list.items.some((item) => item.id === "route-mail-api-item") &&
          list.storage_owner === "host_config_oysterun_sqlite",
        "Dashboard Mail list must expose Host-owned persisted Mail items"
      );

      const detailResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items/route-mail-api-item`,
        {
          headers: { Authorization: `Bearer ${routeTestToken}` },
        }
      );
      const detail = await detailResponse.json();
      assert(
        detailResponse.status === 200 &&
          detail.mail.id === "route-mail-api-item" &&
          detail.mail.links[0].link_type === "host_site",
        "Dashboard Mail detail must read persisted links and Mail body"
      );

      const updateResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items/route-mail-api-item`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            title: "Route Mail API item updated",
            summary: "Updated by dashboard API",
            tags: ["api", "updated"],
          }),
        }
      );
      const updated = await updateResponse.json();
      assert(
        updateResponse.status === 200 &&
          updated.mail.title === "Route Mail API item updated" &&
          updated.mail.tags.includes("updated"),
        "Dashboard Mail PATCH must update bounded Mail fields"
      );

      const readResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items/route-mail-api-item/read`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${routeTestToken}` },
        }
      );
      const readBody = await readResponse.json();
      assert(
        readResponse.status === 200 && readBody.mail.read_at,
        "Dashboard Mail read action must mark item read"
      );

      const archiveResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items/route-mail-api-item/archive`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${routeTestToken}` },
        }
      );
      const archived = await archiveResponse.json();
      assert(
        archiveResponse.status === 200 && archived.mail.archived_at,
        "Dashboard Mail archive action must mark item archived"
      );

      const deleteResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items/route-mail-api-item`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${routeTestToken}` },
        }
      );
      const deleted = await deleteResponse.json();
      assert(
        deleteResponse.status === 200 &&
          deleted.status === "mail_item_deleted" &&
          deleted.deleted_at,
        "Dashboard Mail delete must soft-delete the item"
      );

      const hiddenResponse = await fetch(
        `${routeTestServer.baseURL}/mail/items/route-mail-api-item`,
        {
          headers: { Authorization: `Bearer ${routeTestToken}` },
        }
      );
      assert(
        hiddenResponse.status === 404,
        "Deleted Mail must be hidden from dashboard detail by default"
      );

      const storedGrant = mailApiStore.getCapabilityGrantByHash(
        grant.token_hash
      );
      assert(
        storedGrant.used_count >= 2 &&
          !JSON.stringify(storedGrant).includes(apiToken),
        "Mail API capability verification must increment grant use without storing plaintext token"
      );
    } finally {
      mailApiStore.close();
      schedulerApiStore.close();
    }
  }
);

await testAsync("P753 mail update preserves omitted fields in stored Mail and the inbox", async () => {
  const folder = mkdtempSync(join(tmpdir(), "mail-update-"));
  const htmlFile = join(folder, "report.html");
  const mail = (action, options) => dispatchProductCommand({
    transport: FETCH_ROUTE, module: "mail", action, rest: [],
    options: { host: routeTestServer.baseURL, token: routeTestToken, ...options }, env: {},
  });
  try {
    const originalHtml = "<html><body>Original report</body></html>";
    const revisedHtml = "<html><body>Revised report</body></html>";
    const finalHtml = "<html><body>Final report</body></html>";
    writeFileSync(htmlFile, originalHtml);
    const { mail_id: mailId } = await mail("send", {
      title: "Original", summary: "Initial finding", severity: "warning",
      sourceName: "Weekly check", sourceRef: "weekly-42", siteUrl: "/sites/report", htmlFile,
    });
    const expected = { ...(await mail("get", { mailId })).mail };
    const inboxRow = async () => (await mail("list", {})).items.find(row => row.id === mailId);
    const check = async (options, changed) => {
      await mail("update", { mailId, ...options });
      Object.assign(expected, changed);
      const { mail: stored } = await mail("get", { mailId });
      for (const field of ["title", "summary", "body_format", "body_html", "source_type",
        "source_name", "source_ref", "severity", "session_id", "agent_id", "site_url"]) {
        assert(stored[field] === expected[field], `mail update changed or failed to set ${field}`);
      }
    };
    await check({ title: "Revised" }, { title: "Revised" });
    await check({ summary: "Revised finding" }, { summary: "Revised finding" });
    const before = await inboxRow();
    writeFileSync(htmlFile, revisedHtml);
    await check({ htmlFile }, { body_html: revisedHtml });
    const after = await inboxRow();
    for (const field of ["summary", "severity", "source_name", "source_type", "source_ref"]) {
      assert(after[field] === before[field], `body-only update changed inbox ${field}`);
    }
    writeFileSync(htmlFile, finalHtml);
    await check({ title: "Final", summary: "Resolved", htmlFile },
      { title: "Final", summary: "Resolved", body_html: finalHtml });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("P183 product skill runtime authority covers installed module endpoints", () => {
  const repoRoot = join(__dirname, "..");
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  const runtimeCapabilityCatalogSource = readFileSync(join(__dirname, "runtime-capability-catalog.mjs"), "utf8");
  const cliSource = readFileSync(join(__dirname, "cli/product-cli.mjs"), "utf8");
  const specSource = readFileSync(
    join(repoRoot, "docs/routec/oysterun_operation_interface_spec.md"),
    "utf8"
  );
  const skillDocsSource = readFileSync(
    join(repoRoot, "docs/routec/skill_installation.md"),
    "utf8"
  );
  const providerDocsSource = readFileSync(
    join(repoRoot, "docs/routec/provider_contract.md"),
    "utf8"
  );
  const routeSlice = (startMarker, endMarker) => {
    const start = serverSource.indexOf(startMarker);
    assert(start >= 0, `missing route marker ${startMarker}`);
    const end = endMarker
      ? serverSource.indexOf(endMarker, start)
      : serverSource.length;
    assert(end > start, `missing route end marker ${endMarker}`);
    return serverSource.slice(start, end);
  };
  for (const scope of [
    "mail:create",
    "mail:read",
    "mail:update",
    "mail:delete",
    "notifications:read",
    "notifications:send",
    "session:list",
    "session:read_status",
    "session:send",
    "session:create",
    "session:update",
    "session:control",
    "session:read_transcript",
    "scheduler:read",
    "scheduler:run",
    "scheduler:update",
    "website:read",
    "website:update",
    "telegram:read",
    "telegram:update",
    "usage:read",
    "skills:read",
  ]) {
    // P205 moved the default-listed scopes into runtime-capability-catalog.mjs.
    // No Host route uses telegram:read (Telegram status is dashboard-only, P86); before P205 it
    // appeared in server.mjs only as part of the scope list itself.
    assert(
      (serverSource.includes(`"${scope}"`) || scope === "telegram:read") &&
        runtimeCapabilityCatalogSource.includes(`"${scope}": true`),
      `P183 runtime scope must be default-listed and API-backed: ${scope}`
    );
  }
  assert(
    serverSource.includes("function requireAgentCapabilityOrRuntimeScope") &&
      serverSource.includes("function buildRuntimeCapabilityAuditActor") &&
      serverSource.includes("requireDashboardOrRuntimeCapability(claims, res, {\n        scope: \"mail:create\"") &&
      // Indentation of this call changed with the surrounding block; the scope is unchanged.
      /requireDashboardOrRuntimeCapability\(claims, res, \{\s*scope: "notifications:send"/.test(serverSource) &&
      serverSource.includes("requireDashboardOrRuntimeCapability(claims, res, {\n        scope: \"scheduler:run\""),
    "P183 Host must define runtime-capability helpers and gate Mail/Notification/Scheduler product endpoints by scoped runtime auth"
  );
  assert(
    routeSlice('path === "/session/start"', 'path === "/session/send"').includes(
      "session:create"
    ) &&
      routeSlice('path === "/session/send"', 'path === "/session/terminal-command"').includes(
        "session:send"
      ) &&
      routeSlice('path === "/session/loops"', "const sessionLoopMatch").includes(
        "session:send"
      ) &&
      routeSlice('path === "/session/stop"', 'path === "/session/rename"').includes(
        "session:control"
      ) &&
      routeSlice('path === "/session/rename"', 'path === "/session/interrupt"').includes(
        "session:update"
      ) &&
      routeSlice('path === "/session/restart"', 'path === "/session/status"').includes(
        "session:control"
      ) &&
      routeSlice('path === "/sessions"', "// ── 404").includes("session:list"),
    "P183 session and chat product commands must be callable through matching live-session runtime scopes"
  );
  assert(
    routeSlice('path === "/mail/send"', 'path === "/api/browser/handoff"').includes(
      "buildRuntimeCapabilityAuditActor"
    ) &&
      routeSlice('path === "/mail/send"', 'path === "/api/browser/handoff"').includes(
        "mail:delete"
      ) &&
      routeSlice('path === "/notifications/status"', 'path === "/dev/preferences"').includes(
        "notifications:read"
      ) &&
      routeSlice('path === "/scheduler/schedules"', 'path === "/session/start"').includes(
        "scheduler:update"
      ),
    "P183 Mail, Notifications, and Scheduler endpoint blocks must carry runtime scopes plus runtime audit actors where mutations occur"
  );
  assert(
    cliSource.includes("function requireSessionTarget") &&
      cliSource.includes('optionalOption(options, "sessionRef", "session")') &&
      cliSource.includes("session_ref: sessionRef") &&
      serverSource.includes("function resolveLiveSessionReferenceOrRespond") &&
      serverSource.includes("session_ref_not_found") &&
      serverSource.includes("session_ref_ambiguous") &&
      serverSource.includes("sessionRefResolutionResponseFields") &&
      cliSource.includes("agent_id: requireAgentId(options, env)") &&
      cliSource.includes("X-Oysterun-Capability-Auth") &&
      cliSource.includes("OYSTERUN_CAPABILITY_TOKEN") &&
      cliSource.includes("function formatApiError") &&
      cliSource.includes('"capability_scope"'),
    "P183 P86 CLI must naturally use Host-injected live-session env before asking for dashboard auth"
  );
  assert(
      serverSource.includes('product_authority_scope: "host_wide_product"') &&
      serverSource.includes('grant_source: "live_session_product_runtime_authority"') &&
      serverSource.includes("accessible = allSessions;") &&
      serverSource.includes("function persistBrowserRootWebsiteSettings") &&
      !serverSource.includes("requireRuntimeWebsiteFolderMatchesSession") &&
      serverSource.includes('reason: "target_session_not_running"') &&
      !serverSource.includes('reason: "session_scope_mismatch"') &&
      !serverSource.includes('reason: "agent_scope_mismatch"') &&
      cliSource.includes("preferRuntimeCapability = shouldPreferCurrentSessionRuntimeCapability(options, env)") &&
      cliSource.includes("function resolveSessionMessagesTarget") &&
      cliSource.includes("function resolveSessionResumeTarget") &&
      cliSource.includes('if (action === "profile")') &&
      cliSource.includes('path: "/session/profile-config"'),
    "P307 in-session product skill runtime authority must be host-wide, display-name aware, and profile-update capable without dashboard auth"
  );
  assert(
    // The Owner's doc rewrites of 2026-08-18/19 (0879a2dce, 0e906cf30, 03d20b994) dropped the
    // internal "P183/P307" heading; the guides still separate Session capability from dashboard
    // authority.
    specSource.includes("You have dashboard access or live-session capability for the action") &&
      skillDocsSource.includes("Installing Oysterun Skills does not grant dashboard login") &&
      providerDocsSource.includes("Provider login is separate from the Oysterun dashboard password."),
    "P183/P307 docs must record product-skill runtime authority alignment without weakening dashboard-only admin auth"
  );
});

test("P86 product CLI source contract is endpoint-backed and package-included", () => {
  const repoRoot = join(__dirname, "..");
  const binSource = readFileSync(join(repoRoot, "bin/oysterun.mjs"), "utf8");
  const cliSource = readFileSync(join(__dirname, "cli/product-cli.mjs"), "utf8");
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  const mailStoreSource = readFileSync(join(__dirname, "mail-store.mjs"), "utf8");
  const packageSource = readFileSync(
    join(repoRoot, "tool_scripts/package_oysterun_npm.mjs"),
    "utf8"
  );
  const specSource = readFileSync(
    join(repoRoot, "docs/routec/oysterun_operation_interface_spec.md"),
    "utf8"
  );
  assert(
    binSource.includes("runSetup(rest)") &&
      binSource.includes('case "show-qr"') &&
      binSource.includes("serviceCommands.has(command)") &&
      binSource.includes("PRODUCT_CLI_MODULES.has(command)") &&
      binSource.includes("runProductCli({"),
    "P86 CLI must preserve setup/show-qr/service commands while routing product modules"
  );
  assert(
    cliSource.includes("P86_CLI_CONTRACT") &&
      cliSource.includes("P86_CLI_PROFILE_CONTRACT") &&
      cliSource.includes("PRODUCT_CLI_MODULES") &&
      cliSource.includes('"sessions"') &&
      cliSource.includes('"chat"') &&
      cliSource.includes('"scheduler"') &&
      cliSource.includes('"mail"') &&
      cliSource.includes('"notifications"') &&
      cliSource.includes('"website"') &&
      cliSource.includes('"telegram"') &&
      cliSource.includes("function resolveTarget") &&
      cliSource.includes("function resolveAuthToken") &&
      cliSource.includes("function writeOutput") &&
      cliSource.includes("function withDryRun") &&
      cliSource.includes("requireConfirm") &&
      cliSource.includes("redact("),
    "P86 CLI helpers must cover parser, target/auth/profile, output, redaction, confirm, and dry-run"
  );
  assert(
    serverSource.includes("P86_PRODUCT_CLI_ENDPOINT_CONTRACT") &&
      serverSource.includes("function persistBrowserRootWebsiteSettings") &&
      serverSource.includes("DEFAULT_HOST_APP_USER_ID") &&
      serverSource.includes('path === "/auth/status"') &&
      serverSource.includes('path === "/mail/send"') &&
      serverSource.includes('path === "/notifications/status"') &&
      serverSource.includes('path === "/notifications/send"') &&
      serverSource.includes('path === "/website/status"') &&
      serverSource.includes('path === "/website/validate"') &&
      serverSource.includes('path === "/website/init"') &&
      serverSource.includes('path === "/website/access"') &&
      serverSource.includes('path === "/website/password"') &&
      serverSource.includes('path === "/telegram/status"'),
    "P86 Host must expose first-slice dashboard-authenticated product endpoints"
  );
  const mailPayloadBuilderStart = serverSource.indexOf(
    "function buildDashboardMailCreateInputFromBody"
  );
  const mailPayloadBuilderEnd = serverSource.indexOf(
    "function buildMailUpdateInputFromBody",
    mailPayloadBuilderStart
  );
  const mailPayloadBuilder = serverSource.slice(
    mailPayloadBuilderStart,
    mailPayloadBuilderEnd
  );
  assert(
    mailPayloadBuilderStart >= 0 &&
      mailPayloadBuilderEnd > mailPayloadBuilderStart &&
      mailPayloadBuilder.includes("DEFAULT_HOST_APP_USER_ID") &&
      !mailPayloadBuilder.includes('"dashboard-admin"'),
    "P86 CLI Mail send must default recipient to the available Host owner, not the dashboard claim id"
  );
  assert(
    mailPayloadBuilder.includes(
      'pickMailBodyString(body, "recipient_user_id", "recipientUserId")'
    ) && mailStoreSource.includes("this.requireHostAppUser(recipientUserId);"),
    "P86 CLI Mail send must preserve explicit invalid-recipient fail-closed validation"
  );
  assert(
    mailPayloadBuilder.includes(
      'pickMailBodySource(body, "body_html", "bodyHtml")'
    ) &&
      mailStoreSource.includes("preserveOptionalBodySource(input.bodyHtml)"),
    "P86 Mail intake must preserve the exact HTML file source without trimming"
  );
  assert(
    serverSource.includes("const actor = buildRuntimeCapabilityAuditActor(auth, claims)") &&
      // 4ac6b082d added the scheduler_run branch before this call, so its indentation changed.
      /buildDashboardMailCreateInputFromBody\(\s*body,\s*actor\.actorId,\s*actor\.actorType\s*\)/.test(serverSource),
    "P86 CLI Mail send must preserve runtime/dashboard actor audit id while using the Host owner recipient default"
  );
  const resolverStart = serverSource.indexOf(
    "function resolveP86WebsiteAgentFolder"
  );
  const resolverEnd = serverSource.indexOf(
    "function resolveAgentOperationFolder",
    resolverStart
  );
  assert(
    resolverStart >= 0 &&
      resolverEnd > resolverStart &&
      serverSource
        .slice(resolverStart, resolverEnd)
        .includes("browserRootProjectIndex.resolveProjectFolder"),
    "P86 website project resolution must use the Browser Root project index"
  );
  const validateRouteStart = serverSource.indexOf('path === "/website/validate"');
  const initRouteStart = serverSource.indexOf('path === "/website/init"');
  const accessRouteStart = serverSource.indexOf(
    'if (req.method === "PATCH" && path === "/website/access")'
  );
  const passwordRouteStart = serverSource.indexOf(
    'if (req.method === "POST" && path === "/website/password")'
  );
  const providerRouteStart = serverSource.indexOf(
    'path === "/provider-auth/status"'
  );
  const validateRoute = serverSource.slice(validateRouteStart, initRouteStart);
  const initRoute = serverSource.slice(initRouteStart, accessRouteStart);
  const accessRoute = serverSource.slice(accessRouteStart, passwordRouteStart);
  const passwordRoute = serverSource.slice(passwordRouteStart, providerRouteStart);
  assert(
    validateRouteStart >= 0 && validateRoute.includes("resolveP86WebsiteAgentFolder"),
    "P86 /website/validate must use the shared project/session folder resolver"
  );
  assert(
    initRouteStart >= 0 &&
      initRoute.includes("persistBrowserRootWebsiteSettings"),
    "P86 /website/init must use the Browser Root Website owner"
  );
  assert(
    accessRouteStart >= 0 && accessRoute.includes("persistBrowserRootWebsiteSettings"),
    "P86 /website/access must use Browser Root Website authority"
  );
  assert(
    passwordRouteStart >= 0 && passwordRoute.includes("persistBrowserRootWebsiteSettings"),
    "P86 /website/password must use Browser Root Website authority"
  );
  assert(
    serverSource.includes("PROHIBITED_RUNTIME_CAPABILITY_NAMES") &&
      serverSource.includes("assertNoProhibitedRuntimeCapabilities();") &&
      !serverSource.includes("telegram_feature_disabled") &&
      !serverSource.includes(LEGACY_TELEGRAM_PRODUCT_FLAG_REQUIRED_MARKER),
    "P86 must preserve prohibited operation guardrails without exposing stale Telegram marker fields"
  );
  assert(
    specSource.includes("oysterun <module> <action>") &&
      specSource.includes(
        "Existing setup, `show-qr`, and `service:*` commands remain supported"
      ) &&
      specSource.includes("Dangerous mutations require `--confirm`; `--dry-run`") &&
      specSource.includes("Telegram setup is per-session") &&
      !specSource.includes(LEGACY_TELEGRAM_PRODUCT_FLAG_KEY) &&
      specSource.includes(
        "Critical Host/admin operations remain dashboard/admin APIs"
      ) &&
      specSource.includes("Mail send defaults to the Host owner recipient") &&
      specSource.includes("oysterun telegram feature enable"),
    "P86 operation interface spec must record command groups, preservation, redaction, confirm/dry-run, and forbidden Telegram feature commands"
  );
  // P037 (742f2f625) moved the packaged file list into oysterun_npm_package_manifest.mjs.
  const packageListSource = `${packageSource}\n${readFileSync(
    join(repoRoot, "tool_scripts/oysterun_npm_package_manifest.mjs"),
    "utf8"
  )}`;
  assert(
    packageListSource.includes(
      '"docs/routec/form_UI_fields.md"'
    ) &&
      packageListSource.includes('"docs/routec/config_hierachy.md"') &&
      packageListSource.includes('"docs/routec/hyperlink.md"') &&
      packageListSource.includes(
        '"docs/routec/hyperlink_rendering_mechanism.md"'
      ) &&
      packageListSource.includes('"docs/routec/hyperlink_rendering_rule.md"') &&
      packageListSource.includes(
        '"docs/routec/host_runtime_error_boundary.md"'
      ) &&
      packageListSource.includes(
        '"docs/routec/oysterun_operation_interface_spec.md"'
      ) &&
      packageListSource.includes(
        'copyDirRelative("host-service", "host-service", hostServiceFilter)'
      ) &&
      !packageListSource.includes('relativePath.includes("/cli")'),
    "P86/P98/P99 package inclusion must include Route C form/config/hyperlink/runtime-boundary/operation docs and host-service/cli helper"
  );
});

test("P318 product skill runtime token lifecycle source boundaries are explicit", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  const runtimeCapabilityLifecycleSource = readFileSync(
    join(__dirname, "runtime-capability-lifecycle.mjs"),
    "utf8"
  );
  const mailStoreSource = readFileSync(join(__dirname, "mail-store.mjs"), "utf8");
  const schedulerServiceSource = readFileSync(
    join(__dirname, "scheduler-service.mjs"),
    "utf8"
  );
  const restartRouteStart = serverSource.indexOf('path === "/session/restart"');
  const restartRouteEnd = serverSource.indexOf('path === "/session/status"', restartRouteStart);
  assert(
    mailStoreSource.includes("allowExpiredGrantKinds") &&
      mailStoreSource.includes("expired: isExpired") &&
      mailStoreSource.includes("isExpired && !allowExpired"),
    "P318 MailStore must let callers opt lifecycle-bound grants through expiry without changing default expired-token failure"
  );
  assert(
    // 4ac6b082d: every caller accepts both lifecycle-bound kinds; P205 (uniform runtime
    // capabilities) retired the scheduler_run scope refusal.
    serverSource.includes(
        'allowExpiredGrantKinds: ["live_session", "scheduler_run"]'
      ) &&
      serverSource.includes('grant.grant_kind === "scheduler_run"') &&
      serverSource.includes('"stale_live_session_runtime_token"') &&
      serverSource.includes("actorSession.runtimeCapabilityGrant?.token_hash !== grant.token_hash") &&
      serverSource.includes("session.runtimeCapabilityGrant?.token_hash !== grant.token_hash"),
    "P318 live-session product runtime auth must be session-bound and current-token-hash-bound, not fixed one-hour-bound"
  );
  assert(
    // P205 (e61dca372) moved the active-run and token checks into runtime-capability-lifecycle.mjs.
    serverSource.includes("function getSchedulerRunCapabilityState") &&
      runtimeCapabilityLifecycleSource.includes('"scheduler_run_not_active"') &&
      runtimeCapabilityLifecycleSource.includes('"stale_scheduler_run_capability_token"') &&
      runtimeCapabilityLifecycleSource.includes('run.status !== "claimed"') &&
      runtimeCapabilityLifecycleSource.includes("run.metadata?.mail_capability?.token_hash") &&
      schedulerServiceSource.includes("getScheduleRunForCapability"),
    "P318 scheduler-run Mail capability must be active-run-bound and current-token-hash-bound"
  );
  assert(
    restartRouteStart >= 0 &&
      restartRouteEnd > restartRouteStart &&
      serverSource
        .slice(restartRouteStart, restartRouteEnd)
        .includes("buildLiveSessionRuntimeCapabilityGrant") &&
      serverSource
        .slice(restartRouteStart, restartRouteEnd)
        .includes("overrides.runtimeCapabilityEnv") &&
      serverSource
        .slice(restartRouteStart, restartRouteEnd)
        .includes("overrides.runtimeCapabilityGrant") &&
      serverSource
        .slice(restartRouteStart, restartRouteEnd)
        .includes("overrides.runtimeCapabilityRedactionValues"),
    "P318 /session/restart must inject a fresh live-session runtime grant instead of carrying stale env forward"
  );
});

await testAsync(
  "live sessions default runtime capabilities on, persist defaults only through config update, and keep product skill runtime authority host-wide",
  async () => {
    const persistFolder = mkdtempSync(
      join(tmpdir(), "oysterun-runtime-cap-persist-")
    );
    writeAgentSharedConfig(persistFolder, {
      interface: {
        provider: "claude",
        model: "opus",
        permission_mode: "plan",
      },
    });
    const persistResponse = await fetch(`${routeTestServer.baseURL}/agent/config`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agent_id: "runtime-cap-persist-agent",
        agent_folder: persistFolder,
        provider: "claude",
        model: "opus",
        permission_mode: "bypassPermissions",
        runtime_capabilities: {
          "mail:create": false,
          "session:list": true,
          "session:read_status": true,
          "session:send": true,
          "session:create": true,
          "session:read_transcript": true,
          "scheduler:run": true,
          "scheduler:update": true,
        },
      }),
    });
    const persistBody = await persistResponse.json();
    assert(
      persistResponse.status === 410 &&
        persistBody.reason === "runtime_capabilities_deprecated",
      `stored capability settings are retired, got ${persistResponse.status}: ${JSON.stringify(
        persistBody
      )}`
    );

    rmSync(persistFolder, { recursive: true, force: true });
  }
);

await setupThrough(34);
test("P77 update reminder logic is Host-owned, exact-version, and restore-aware", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const updateRestartRunnerSource = readFileSync(
    join(__dirname, "..", "tool_scripts/oysterun_update_restart_runner.mjs"),
    "utf-8"
  );
  const updateAuthoritySource = readFileSync(
    join(__dirname, "registered-update-authority.mjs"),
    "utf-8"
  );
  const updateStateSource = readFileSync(
    join(__dirname, "update-reminder-state.mjs"),
    "utf-8"
  );
  const packageScriptSource = readFileSync(
    join(__dirname, "..", "tool_scripts/package_oysterun_npm.mjs"),
    "utf-8"
  );
  const packageManifestSource = readFileSync(
    join(__dirname, "..", "tool_scripts/oysterun_npm_package_manifest.mjs"),
    "utf-8"
  );
  const rootPackage = JSON.parse(
    readFileSync(join(__dirname, "..", "package.json"), "utf-8")
  );
  const docSource = readFileSync(
    join(__dirname, "..", "docs/routec/form_UI_fields.md"),
    "utf-8"
  );
  assert(
    updateStateSource.includes("UPDATE_NOTICED_VERSION_FILENAME") &&
      updateStateSource.includes('"update-noticed-version.json"') &&
      updateStateSource.includes("getUpdateNoticedVersionPath") &&
      updateStateSource.includes("markUpdateVersionNoticed") &&
      updateStateSource.includes("UPDATE_OPERATION_STATE_FILENAME") &&
      updateStateSource.includes('"update-operation-state.json"') &&
      updateStateSource.includes("writeUpdateOperationState"),
    "P77 must keep noticed-version and update operation state in Host-local state helpers"
  );
  assert(
      serverSource.includes("OYSTERUN_UPDATE_REGISTRY_URL") &&
      serverSource.includes('const OYSTERUN_UPDATE_RELEASE_CHANNEL = "latest"') &&
      serverSource.includes("resolveOysterunUpdateRegistry") &&
      serverSource.includes("buildOysterunPackageMetadataUrl") &&
      serverSource.includes("source: body.source") &&
      serverSource.includes("function readJsonBody(req)") &&
      !serverSource.includes('includes("-beta") ? "beta" : "latest"') &&
      !serverSource.includes("channel: body.channel") &&
      !serverSource.includes("scheduleOysterunPackageUpdate({ channel: body.channel })") &&
      serverSource.includes('resolvedSource === "automatic"') &&
      serverSource.includes("OYSTERUN_UPDATE_AUTOMATIC_COOLDOWN_MS") &&
      serverSource.includes("markUpdateVersionNoticed") &&
      serverSource.includes("should_notify") &&
      serverSource.includes("newest_version") &&
      serverSource.includes("noticed_version") &&
      serverSource.includes("last_automatic_failure_hidden") &&
      serverSource.includes("writeOysterunUpdateOperationLog") &&
      serverSource.includes("redactUpdateLogValue") &&
      serverSource.includes("log_path: null") &&
      serverSource.includes("log_path_returned: false"),
    "P77 Host APIs must own automatic/manual update checks, noticed_version, cooldown, and log redaction"
  );
  assert(
    serverSource.includes("install_oysterun_update.mjs") &&
      serverSource.includes('"--package-spec"') &&
      serverSource.includes('"--expected-version"') &&
      serverSource.includes('"--active-package-root"') &&
      serverSource.includes('"--node-bin"') &&
      serverSource.includes('"--npm-cli"') &&
      serverSource.includes('"--identity-digest"') &&
      serverSource.includes('"--config-dir"') &&
      serverSource.includes('["--registry", registry.url]') &&
      serverSource.includes("[host-node] [matching-npm-cli] install -g ${packageSpec} --prefer-online") &&
      serverSource.includes("loadActiveHostLifecycleToolchainBundle") &&
      serverSource.includes("buildNodeNpmChildEnvironment") &&
      serverSource.includes("prepareHostRestartRestore({") &&
      serverSource.includes('"host_preferences_update_restart"') &&
      serverSource.includes("writeUpdateOperationState") &&
      serverSource.includes("reconcileOysterunUpdateOperation") &&
      serverSource.includes("detached transaction runner is the only owner") &&
      serverSource.includes('retainedPreparationResult.status !== "activation_pending_restart"') &&
      serverSource.includes("update_operation"),
    "P77/P090 Update & Restart must install exact versions, preserve registry parity, retain rollback state, and keep P76 restore-aware restart state"
  );
  assert(
    updateAuthoritySource.includes("export function isRouteCUpdateVerificationStackName(stackName)") &&
      updateAuthoritySource.includes('/^test_w[0-9]+$/.test(stackName)') &&
      updateAuthoritySource.includes("resolveRegisteredTaskUpdateAuthority") &&
      updateAuthoritySource.includes("OYSTERUN_UPDATE_REGISTRY_STATE_PATH") &&
      updateAuthoritySource.includes("custom_stack_task_unique_dashboard_credentials_v1") &&
      updateAuthoritySource.includes("cloud_registration_state") &&
      updateAuthoritySource.includes("registered_task_update_verification") &&
      serverSource.includes("function isOysterunUpdateSupported({ registry = null } = {})") &&
      serverSource.includes('if (stackName === "production") return true;') &&
      serverSource.includes("isRouteCUpdateVerificationStackName(stackName)") &&
      serverSource.includes("evaluateOysterunUpdateSupport") &&
      serverSource.includes("readCloudIdentity()") &&
      serverSource.includes("update_supported: isOysterunUpdateSupported()") &&
      serverSource.includes('if (resolvedSource === "automatic" && !isOysterunUpdateSupported())') &&
      serverSource.includes("assertOysterunPackageUpdateSupported({ registry });") &&
      serverSource.includes("Oysterun package update is only available on the production npm Host stack, a Route C verification stack with OYSTERUN_UPDATE_REGISTRY_URL, or an exact registered task update-verification stack with OYSTERUN_UPDATE_REGISTRY_STATE_PATH.") &&
      updateRestartRunnerSource.includes('status: "restart_runner_started"') &&
      serverSource.includes('current.status !== "restart_scheduled"') &&
      !serverSource.includes("launchctl submit -l ${shellQuote(restartJobLabel)}") &&
      !serverSource.includes("com.oysterun.update-restart") &&
      serverSource.includes("OYSTERUN_RELEASE_STACK: stackName") &&
      serverSource.includes("OYSTERUN_STACK: stackName") &&
      serverSource.includes("restart_schedule_failed") &&
      serverSource.includes("restartRunnerArgs") &&
      // P772: runner arguments (incl. --health-url) come from the shared builder.
      serverSource.includes("buildLifecycleRunnerArgs({") &&
      serverSource.includes("buildNodeNpmChildEnvironment(toolchain") &&
      serverSource.includes("...process.env"),
    "P77 runtime UAT repair must parse JSON bodies, allow test_w verification update only with a valid registry override, keep non-production without override unsupported, and restart the active stack through a one-shot non-keepalive runner"
  );
  assert(
    // The Owner's form_UI_fields.md rewrite (3e67521a4, "correct form field guidance") describes
    // updates in product terms; the internal contract moved out of this public guide.
    docSource.includes("update status and owner-controlled update actions") &&
      docSource.includes("The public product does not expose **Check Beta** or **Install Beta & Restart**.") &&
      docSource.includes("Latest Beta / `host-update-beta-version`") &&
      docSource.includes("Check Beta / `host-update-beta-check-btn`") &&
      docSource.includes("Install Beta & Restart / `host-update-beta-run-btn`") &&
      docSource.includes("The normal update reminder appears in the **Sessions/Dashboard** top"),
    "P77 form docs must describe the update status, the debug-only Beta controls and the update reminder"
  );
  assert(
    rootPackage.dependencies?.ws &&
      rootPackage.dependencies?.["better-sqlite3"] &&
      rootPackage.dependencies?.["qrcode-terminal"] &&
      !rootPackage.devDependencies?.ws,
    "P77 installable package must declare Host runtime dependencies as production dependencies"
  );
  assert(
    packageScriptSource.includes(
      '"node tool_scripts/verify_oysterun_runtime.mjs --package-install"'
    ) &&
      packageManifestSource.includes('"verify_oysterun_runtime.mjs"') &&
      packageManifestSource.includes('"install_oysterun_update.mjs"') &&
      packageManifestSource.includes('"oysterun_update_restart_runner.mjs"') &&
      packageScriptSource.includes('"node_modules"') &&
      // P445 (docs/routec/dev/provider_command_resolution.md): only the Claude ACP bridge JavaScript closure is bundled.
      packageScriptSource.includes('bundledDependencies: ["@agentclientprotocol/claude-agent-acp"],') &&
      (packageScriptSource.match(/bundledDependencies:/g) || []).length === 1 &&
      !packageScriptSource.includes("copyBundledRuntimeDependencies("),
    "P77/P018 npm packaging must install dependencies on the target platform, exclude node_modules, and package native runtime verification"
  );
});

test("P77 updater cleans terminal operation roots and isolates login-gate release failures", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const installerSource = readFileSync(
    join(__dirname, "..", "tool_scripts/install_oysterun_update.mjs"),
    "utf-8"
  );
  assert(
    installerSource.includes("OYSTERUN_UPDATE_MIN_FREE_BYTES") &&
      installerSource.includes("assertSufficientUpdateDiskSpace") &&
      installerSource.includes("OYSTERUN_UPDATE_INSUFFICIENT_DISK_SPACE") &&
      installerSource.includes("cleanupOperationRoot(operationRoot)") &&
      installerSource.includes("rollbackCompleted = true"),
    "P77 updater must reject low disk before staging and clean operation roots after activation or completed rollback"
  );
  assert(
    serverSource.includes("function releaseHostRestartLoginGateSafely") &&
      serverSource.includes("runUpdateRestartTransaction") &&
      serverSource.includes("restart runner spawn and in-process rollback failed") &&
      serverSource.includes("Update runner exit") &&
      serverSource.includes("Recovery runner spawn failure") && // renamed by P233 (86f7d91a0)
      serverSource.includes("Restart runner exit") &&
      serverSource.includes("restart login gate release failed"),
    "P77/P090 detached update callbacks must rollback a spawn failure and isolate login-gate release persistence failures"
  );
});

await testAsync(
  "session/restart rejects legacy agent_id-only payloads after the session-first cutover",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/session/restart`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agent_id: "route-agent-a",
      }),
    });
    const body = await response.json();
    assert(response.status === 400, `expected 400, got ${response.status}`);
    assert(
      body.error === "session_id or session_ref required",
      `unexpected error: ${body.error}`
    );
  }
);

await testAsync(
  "session/rename updates the live session name and persists it to history",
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
            session_name: "route-rename-before",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}: ${JSON.stringify(started)}`
    );

    const renameResponse = await fetch(
      `${routeTestServer.baseURL}/session/rename`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          session_name: "route-rename-after",
        }),
      }
    );
    const renameBody = await renameResponse.json();
    assert(
      renameResponse.status === 200,
      `expected rename 200, got ${renameResponse.status}: ${JSON.stringify(
        renameBody
      )}`
    );
    assert(
      renameBody.session_name === "route-rename-after",
      `unexpected renamed session_name: ${renameBody.session_name}`
    );

    const sessionsResponse = await fetch(
      `${routeTestServer.baseURL}/sessions`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const sessionsBody = await sessionsResponse.json();
    const renamedLive = (sessionsBody.sessions || []).find(
      (entry) => entry.sessionId === started.session_id
    );
    assert(
      renamedLive?.sessionName === "route-rename-after",
      `expected live sessionName to update, got ${renamedLive?.sessionName}`
    );

    const historyRecord = routeSessionHistoryManager
      .getSessionHistory()
      .find((entry) => entry.session_id === started.session_id);
    assert(
      historyRecord?.session_name === "route-rename-after",
      `expected history session_name to update, got ${historyRecord?.session_name}`
    );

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
);

await setupThrough(35);
await testAsync(
  "P56PostFix1 Session Profile notifications and runtime capabilities are live-only unless update_config is checked",
  async () => {
    const folder = mkdtempSync(
      join(tmpdir(), "oysterun-p56postfix1-profile-config-")
    );
    writeAgentSharedConfig(folder, {
      interface: {
        type: "coding",
        provider: "claude",
        model: "opus",
        permission_mode: "plan",
      },
      permissions: {
        allowed_paths: ["."],
      },
      notifications: {
        enabled: true,
      },
      runtime_capabilities: {
        "mail:create": true,
        "session:list": true,
        "session:read_status": true,
        "session:send": true,
        "session:create": true,
        "session:read_transcript": true,
        "scheduler:run": true,
        "scheduler:update": true,
      },
    });
    const sharedConfigPath = join(folder, ".oysterun", "config.json");
    const sharedConfigBefore = readFileSync(sharedConfigPath, "utf-8");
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
              agent_id: "p56postfix1-profile-config-agent",
              agent_folder: folder,
              provider: "claude",
              model: "opus",
              permission_mode: "bypassPermissions",
            })
          ),
        }
      );
      const started = await startResponse.json();
      assert(
        startResponse.status === 200,
        `expected profile config session start 200, got ${
          startResponse.status
        }: ${JSON.stringify(started)}`
      );
      startedSessionId = started.session_id;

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
            notifications_enabled: false,
            update_config: false,
          }),
        }
      );
      const runtimeOnlyBody = await runtimeOnlyResponse.json();
      assert(
        runtimeOnlyResponse.status === 200,
        `expected runtime-only profile save 200, got ${
          runtimeOnlyResponse.status
        }: ${JSON.stringify(runtimeOnlyBody)}`
      );
      assert(
        runtimeOnlyBody.current_session_only === true &&
          runtimeOnlyBody.config_mutated === false &&
          runtimeOnlyBody.notification_settings.notifications_enabled === false &&
          runtimeOnlyBody.notifications.notifications_enabled === false &&
          runtimeOnlyBody.profile_config.notifications.notifications_enabled ===
            false,
        "unchecked profile save must update notification policy and runtime capabilities in live memory only"
      );
      assert(
        readFileSync(sharedConfigPath, "utf-8") === sharedConfigBefore,
        "unchecked profile save must not mutate .oysterun/config.json"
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
          runtimeOnlySession?.notification_settings
            ?.notifications_enabled === false &&
          runtimeOnlySession.notification_settings
            .per_session_notification_enabled === false,
        "GET /sessions must preserve runtime-only Session Profile notification disable"
      );

      const persistedOffResponse = await fetch(
        `${routeTestServer.baseURL}/session/profile-config`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: started.session_id,
            notifications_enabled: false,
            update_config: true,
          }),
        }
      );
      const persistedOffBody = await persistedOffResponse.json();
      assert(
        persistedOffResponse.status === 200,
        `expected checked notification-off profile save 200, got ${
          persistedOffResponse.status
        }: ${JSON.stringify(persistedOffBody)}`
      );
      assert(
        persistedOffBody.current_session_only === false &&
          persistedOffBody.config_mutated === true &&
          persistedOffBody.shared_config_mutated === true &&
          persistedOffBody.notification_settings.notifications_enabled ===
            false &&
          persistedOffBody.notifications.notifications_enabled === false &&
          persistedOffBody.profile_config.notifications
            .notifications_enabled === false,
        "checked profile save must persist shared notification OFF policy"
      );
      const persistedOffSharedConfig = JSON.parse(
        readFileSync(sharedConfigPath, "utf-8")
      );
      assert(
        persistedOffSharedConfig.notifications.enabled === false,
        "checked profile save must write notifications.enabled=false to config.json"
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
            notifications: {
              enabled: true,
            },
            update_config: true,
          }),
        }
      );
      const persistedBody = await persistedResponse.json();
      assert(
        persistedResponse.status === 200,
        `expected checked profile save 200, got ${
          persistedResponse.status
        }: ${JSON.stringify(persistedBody)}`
      );
      assert(
        persistedBody.current_session_only === false &&
          persistedBody.config_mutated === true &&
          persistedBody.shared_config_mutated === true &&
          persistedBody.local_config_mutated === false &&
          persistedBody.private_local_material_serialized === false &&
          persistedBody.notification_settings.notifications_enabled === true &&
          persistedBody.profile_config.notifications.notifications_enabled ===
            true,
        "checked profile save must persist shared notification policy and runtime capability defaults only"
      );
      const persistedSharedConfig = JSON.parse(
        readFileSync(sharedConfigPath, "utf-8")
      );
      assert(
        persistedSharedConfig.notifications.enabled === true,
        "checked profile save must write notifications.enabled and runtime_capabilities to config.json"
      );
      assert(
        !JSON.stringify(persistedSharedConfig).includes(
          "session-notification-settings"
        ),
        "profile save must not encode legacy session-notification-settings policy truth"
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
      rmSync(folder, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "P96 Session Profile Allowed Paths saves live-only unless update_config is checked and invalid paths fail closed",
  async () => {
    const folder = mkdtempSync(
      join(tmpdir(), "oysterun-p96-profile-allowed-paths-")
    );
    const srcDir = join(folder, "src");
    const docsDir = join(folder, "docs");
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(docsDir, { recursive: true });
    writeAgentSharedConfig(folder, {
      interface: {
        type: "coding",
        provider: "claude",
        model: "opus",
        permission_mode: "plan",
      },
      permissions: {
        allowed_paths: ["."],
      },
      notifications: {
        enabled: true,
      },
    });
    const sharedConfigPath = join(folder, ".oysterun", "config.json");
    const sharedConfigBefore = readFileSync(sharedConfigPath, "utf-8");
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
              agent_id: "p96-profile-allowed-paths-agent",
              agent_folder: folder,
              provider: "claude",
              model: "opus",
              permission_mode: "bypassPermissions",
            })
          ),
        }
      );
      const started = await startResponse.json();
      assert(
        startResponse.status === 200,
        `expected profile allowed paths session start 200, got ${
          startResponse.status
        }: ${JSON.stringify(started)}`
      );
      startedSessionId = started.session_id;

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
            allowed_paths: ["src"],
            notifications_enabled: false,
            update_config: false,
          }),
        }
      );
      const runtimeOnlyBody = await runtimeOnlyResponse.json();
      assert(
        runtimeOnlyResponse.status === 200,
        `expected runtime-only allowed_paths profile save 200, got ${
          runtimeOnlyResponse.status
        }: ${JSON.stringify(runtimeOnlyBody)}`
      );
      assert(
        runtimeOnlyBody.current_session_only === true &&
          runtimeOnlyBody.config_mutated === false &&
          runtimeOnlyBody.shared_config_mutated === false &&
          runtimeOnlyBody.local_config_mutated === false &&
          runtimeOnlyBody.private_local_material_serialized === false &&
          runtimeOnlyBody.workspace_policy.allowed_paths.includes(
            realpathSync(srcDir)
          ) &&
          runtimeOnlyBody.notification_settings.notifications_enabled === false,
        "unchecked P96 profile save must update live workspacePolicy and notifications without config/local mutation"
      );
      assert(
        readFileSync(sharedConfigPath, "utf-8") === sharedConfigBefore,
        "unchecked P96 profile save must not mutate .oysterun/config.json"
      );

      const invalidResponse = await fetch(
        `${routeTestServer.baseURL}/session/profile-config`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: started.session_id,
            allowed_paths: ["missing-p96-path"],
            update_config: false,
          }),
        }
      );
      const invalidBody = await invalidResponse.json();
      assert(
        invalidResponse.status === 400 &&
          invalidBody.config_mutated === false &&
          String(invalidBody.error || "").includes("missing-p96-path"),
        "invalid P96 allowed_paths must fail closed before runtime/config mutation"
      );
      assert(
        readFileSync(sharedConfigPath, "utf-8") === sharedConfigBefore,
        "invalid P96 allowed_paths must leave .oysterun/config.json untouched"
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
            allowed_paths: ["docs"],
            notifications_enabled: true,
            update_config: true,
          }),
        }
      );
      const persistedBody = await persistedResponse.json();
      assert(
        persistedResponse.status === 200,
        `expected checked allowed_paths profile save 200, got ${
          persistedResponse.status
        }: ${JSON.stringify(persistedBody)}`
      );
      assert(
        persistedBody.current_session_only === false &&
          persistedBody.config_mutated === true &&
          persistedBody.shared_config_mutated === true &&
          persistedBody.local_config_mutated === false &&
          persistedBody.private_local_material_serialized === false &&
          persistedBody.workspace_policy.allowed_paths.includes(
            realpathSync(docsDir)
          ) &&
          persistedBody.notification_settings.notifications_enabled === true,
        "checked P96 profile save must persist shared allowed_paths and refresh live workspacePolicy"
      );
      const persistedSharedConfig = JSON.parse(
        readFileSync(sharedConfigPath, "utf-8")
      );
      assert(
        JSON.stringify(persistedSharedConfig.permissions.allowed_paths) ===
          JSON.stringify(["docs"]) &&
          persistedSharedConfig.notifications.enabled === true,
        "checked P96 profile save must write permissions.allowed_paths and notifications.enabled to config.json"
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
      rmSync(folder, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "P57 Session Profile Telegram save is runtime-only unless update_config is checked and never serializes secrets in responses",
  async () => {
    const previousHostConfig = existsSync(hostConfigPath)
      ? readFileSync(hostConfigPath, "utf-8")
      : null;
    const previousHostDebugConfig = captureOptionalFile(hostDebugConfigPath);
    const folder = mkdtempSync(
      join(tmpdir(), "oysterun-p57-telegram-profile-")
    );
    writeAgentSharedConfig(folder, {
      interface: {
        type: "coding",
        provider: "claude",
        model: "opus",
        permission_mode: "plan",
      },
      permissions: {
        allowed_paths: ["."],
      },
    });
    const sharedConfigPath = join(folder, ".oysterun", "config.json");
    const localConfigPath = join(folder, ".oysterun", "local.json");
    const sharedConfigBefore = readFileSync(sharedConfigPath, "utf-8");

    let startedSessionId = null;
    try {
      hostConfig.writeConfig({
        [LEGACY_TELEGRAM_PRODUCT_FLAG_KEY]: true,
      });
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
              agent_id: "p57-telegram-profile-agent",
              agent_folder: folder,
              provider: "claude",
              model: "opus",
              permission_mode: "bypassPermissions",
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
            telegram: {
              enabled: true,
              send_tool_messages: false,
              bot_token: "p57-runtime-token",
              allowed_users: [".", "p57-runtime-user-secret"],
            },
            update_config: false,
          }),
        }
      );
      const runtimeOnlyBody = await runtimeOnlyResponse.json();
      assert(
        runtimeOnlyResponse.status === 200,
        `expected runtime-only profile save 200, got ${
          runtimeOnlyResponse.status
        }: ${JSON.stringify(runtimeOnlyBody)}`
      );
      assert(
        runtimeOnlyBody.current_session_only === true &&
          runtimeOnlyBody.config_mutated === false &&
          runtimeOnlyBody.local_config_mutated === false &&
          runtimeOnlyBody.private_local_material_serialized === false &&
          runtimeOnlyBody.telegram.enabled === true &&
          runtimeOnlyBody.telegram.allowed_users_count === 2,
        "runtime-only Telegram profile save must update live session metadata only"
      );
      assert(
        readFileSync(sharedConfigPath, "utf-8") === sharedConfigBefore &&
          !existsSync(localConfigPath),
        "runtime-only Telegram profile save must not mutate config.json or local.json"
      );
      // The Owner dashboard gets the raw Telegram values for the editable Session Profile form
      // (docs/routec/dev/skill_config_cross_session_refresh.md lines 62-70, since 4f591a8d4); only those form fields carry them.
      assert(
        Object.keys(runtimeOnlyBody)
          .filter((key) => JSON.stringify(runtimeOnlyBody[key]).includes("p57-runtime-token"))
          .every((key) => key === "telegram" || key === "profile_config"),
        "runtime-only Telegram profile response may carry raw values only in the Session Profile form fields"
      );
      assert(
        !JSON.stringify(
          serializeAgentTelegramConfig({ enabled: true, botToken: "p57-runtime-token", allowedUsers: ["p57-runtime-user-secret"] })
        ).includes("p57-runtime-token"),
        "the non-dashboard (runtime capability) Telegram serializer must redact the token and allowed users"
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
            telegram: {
              enabled: true,
              send_tool_messages: true,
              bot_token: "p57-profile-persist-token",
              allowed_users: [".", "888"],
            },
            update_config: true,
          }),
        }
      );
      const persistedBody = await persistedResponse.json();
      assert(
        persistedResponse.status === 200,
        `expected persisted profile save 200, got ${
          persistedResponse.status
        }: ${JSON.stringify(persistedBody)}`
      );
      assert(
        persistedBody.current_session_only === false &&
          persistedBody.config_mutated === true &&
          persistedBody.shared_config_mutated === true &&
          persistedBody.local_config_mutated === true &&
          persistedBody.private_local_material_serialized === true,
        "checked Telegram profile save must persist shared behavior and local private fields"
      );
      const sharedConfig = JSON.parse(readFileSync(sharedConfigPath, "utf-8"));
      const localConfig = JSON.parse(readFileSync(localConfigPath, "utf-8"));
      assert(
        sharedConfig.telegram.enabled === true &&
          sharedConfig.telegram.send_tool_messages === true &&
          !JSON.stringify(sharedConfig).includes("p57-profile-persist-token") &&
          !JSON.stringify(sharedConfig).includes("888"),
        "checked Telegram profile save must keep token/users out of config.json"
      );
      assert(
        localConfig.telegram.bot_token === "p57-profile-persist-token" &&
          JSON.stringify(localConfig.telegram.allowed_users) ===
            JSON.stringify([".", "888"]),
        "checked Telegram profile save must write token/users to local.json"
      );
      // Owner dashboard response: raw values only in the Session Profile form fields
      // (docs/routec/dev/skill_config_cross_session_refresh.md lines 62-70, since 4f591a8d4).
      assert(
        Object.keys(persistedBody)
          .filter((key) => JSON.stringify(persistedBody[key]).includes("p57-profile-persist-token"))
          .every((key) => key === "telegram" || key === "profile_config"),
        "checked Telegram profile response may carry raw values only in the Session Profile form fields"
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
      if (previousHostConfig === null) {
        rmSync(hostConfigPath, { force: true });
      } else {
        writeFileSync(hostConfigPath, previousHostConfig);
      }
      restoreOptionalFile(hostDebugConfigPath, previousHostDebugConfig);
      rmSync(folder, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "P57 Session Profile Telegram checked update-config persists flat UI payload for empty agent folders",
  async () => {
    const previousHostConfig = existsSync(hostConfigPath)
      ? readFileSync(hostConfigPath, "utf-8")
      : null;
    const previousHostDebugConfig = captureOptionalFile(hostDebugConfigPath);
    const folder = mkdtempSync(
      join(tmpdir(), "oysterun-p57-telegram-profile-empty-")
    );
    const sharedConfigPath = join(folder, ".oysterun", "config.json");
    const localConfigPath = join(folder, ".oysterun", "local.json");
    let startedSessionId = null;
    try {
      hostConfig.writeConfig({
        [LEGACY_TELEGRAM_PRODUCT_FLAG_KEY]: true,
      });
      assert(
        !existsSync(sharedConfigPath) && !existsSync(localConfigPath),
        "regression fixture must start without shared or local config files"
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
              agent_id: "p57-telegram-profile-empty-agent",
              agent_folder: folder,
              provider: "claude",
              model: "opus",
              permission_mode: "bypassPermissions",
            })
          ),
        }
      );
      const started = await startResponse.json();
      assert(
        startResponse.status === 200,
        `expected empty-folder session start 200, got ${
          startResponse.status
        }: ${JSON.stringify(started)}`
      );
      startedSessionId = started.session_id;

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
            telegram_enabled: false,
            telegram_send_tool_messages: true,
            telegram_bot_token: "p57-empty-profile-persist-token",
            telegram_allowed_users: "24680, 13579",
            update_config: true,
          }),
        }
      );
      const persistedBody = await persistedResponse.json();
      assert(
        persistedResponse.status === 200,
        `expected checked flat profile save 200, got ${
          persistedResponse.status
        }: ${JSON.stringify(persistedBody)}`
      );
      assert(
        persistedBody.current_session_only === false &&
          persistedBody.config_mutated === true &&
          persistedBody.shared_config_mutated === true &&
          persistedBody.local_config_mutated === true &&
          persistedBody.private_config_mutated === true &&
          persistedBody.private_local_material_serialized === true,
        "checked flat Telegram profile save must not fall back to current-session-only behavior"
      );
      assert(
        existsSync(sharedConfigPath) && existsSync(localConfigPath),
        "checked flat Telegram profile save must create shared and local config files for empty folders"
      );
      const sharedConfig = JSON.parse(readFileSync(sharedConfigPath, "utf-8"));
      const localConfig = JSON.parse(readFileSync(localConfigPath, "utf-8"));
      assert(
        sharedConfig.telegram.enabled === false &&
          sharedConfig.telegram.send_tool_messages === true &&
          !JSON.stringify(sharedConfig).includes(
            "p57-empty-profile-persist-token"
          ) &&
          !JSON.stringify(sharedConfig).includes("24680"),
        "flat checked profile save must persist only shared Telegram behavior to config.json"
      );
      assert(
        localConfig.telegram.bot_token ===
          "p57-empty-profile-persist-token" &&
          JSON.stringify(localConfig.telegram.allowed_users) ===
            JSON.stringify(["24680", "13579"]),
        "flat checked profile save must persist token/users to local.json as canonical strings"
      );
      // Owner dashboard response: raw values only in the Session Profile form fields
      // (docs/routec/dev/skill_config_cross_session_refresh.md lines 62-70, since 4f591a8d4).
      assert(
        Object.keys(persistedBody)
          .filter((key) => JSON.stringify(persistedBody[key]).includes("p57-empty-profile-persist-token"))
          .every((key) => key === "telegram" || key === "profile_config") &&
          persistedBody.telegram.allowed_users_count === 2,
        "flat checked profile save response may carry raw Telegram values only in the Session Profile form fields"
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
      if (previousHostConfig === null) {
        rmSync(hostConfigPath, { force: true });
      } else {
        writeFileSync(hostConfigPath, previousHostConfig);
      }
      restoreOptionalFile(hostDebugConfigPath, previousHostDebugConfig);
      rmSync(folder, { recursive: true, force: true });
    }
  }
);

await setupThrough(36);
await testAsync(
  "P107 session/status projects canonical redacted lifecycle and recent reads one bounded committed Matrix tail",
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
            agent_id: "p107-activity-agent",
            agent_folder: routeAgentFolderA,
            provider: "claude",
            session_name: "P107 activity target",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200 && started.session_id,
      `expected P107 session start 200, got ${startResponse.status}: ${JSON.stringify(
        started
      )}`
    );
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: started.session_id,
      agentId: "p107-activity-agent",
      sessionName: "P107 activity target",
      provider: "claude",
    });

    try {
      const observedBefore = Date.now();
      const statusResponse = await fetch(
        `${routeTestServer.baseURL}/session/status?session_ref=${encodeURIComponent(
          "P107 activity target"
        )}`,
        { headers: { Authorization: `Bearer ${routeTestToken}` } }
      );
      const statusBody = await statusResponse.json();
      const observedAfter = Date.now();
      assert(
        statusResponse.status === 200,
        `expected P107 status 200, got ${statusResponse.status}: ${JSON.stringify(
          statusBody
        )}`
      );
      assert(
        statusBody.active === true &&
          typeof statusBody.alive === "boolean" &&
          typeof statusBody.ready === "boolean",
        "P107 status must preserve runtime availability fields"
      );
      assert(
        statusBody.provider_lifecycle?.schema_version ===
          "routec.provider_lifecycle.v1" &&
          statusBody.provider_lifecycle?.host_owned_provider_lifecycle === true &&
          statusBody.provider_lifecycle?.raw_payload_exposed === false,
        `expected canonical redacted provider lifecycle, got ${JSON.stringify(
          statusBody.provider_lifecycle
        )}`
      );
      const observedAtMs = Date.parse(statusBody.status_observed_at);
      assert(
        Number.isFinite(observedAtMs) &&
          observedAtMs >= observedBefore &&
          observedAtMs <= observedAfter,
        `expected current ISO status observation time, got ${statusBody.status_observed_at}`
      );
      assert(
        statusBody.session_ref_resolution?.resolved_session_id ===
          started.session_id,
        "P107 status must preserve exact session-ref resolution fields"
      );

      const snapshotResponse = await fetch(
        `${routeTestServer.baseURL}/session/snapshot?session_id=${encodeURIComponent(
          started.session_id
        )}`,
        { headers: { Authorization: `Bearer ${routeTestToken}` } }
      );
      const snapshotBody = await snapshotResponse.json();
      assert(
        snapshotResponse.status === 200,
        `expected P107 snapshot 200, got ${snapshotResponse.status}`
      );
      assert(
        JSON.stringify(statusBody.provider_lifecycle) ===
          JSON.stringify(snapshotBody.provider_lifecycle),
        "session/status and session/snapshot must project one canonical lifecycle object schema and values"
      );

      for (let index = 1; index <= 12; index += 1) {
        await writeRouteCMatrixStorageMessage({
          binding,
          txnId: `p107-recent-${index}`,
          content: {
            msgtype: "m.text",
            body: `P107 committed row ${index}`,
            [TEST_OYSTERUN_SEMANTIC_NAMESPACE]: {
              semantic_type: "message.user",
              semantic_id: `p107-recent-semantic-${index}`,
            },
          },
        });
      }

      const recentResponse = await fetch(
        `${routeTestServer.baseURL}/session/messages?session_ref=${encodeURIComponent(
          "P107 activity target"
        )}&limit=5&recent_tail=true`,
        { headers: { Authorization: `Bearer ${routeTestToken}` } }
      );
      const recentBody = await recentResponse.json();
      assert(
        recentResponse.status === 200,
        `expected P107 recent tail 200, got ${recentResponse.status}: ${JSON.stringify(
          recentBody
        )}`
      );
      assertMatrixProductTranscriptContract(recentBody);
      assert(
        recentBody.messages.length === 5 &&
          recentBody.messages.map((message) => message.content).join("|") ===
            [8, 9, 10, 11, 12]
              .map((index) => `P107 committed row ${index}`)
              .join("|"),
        `expected newest five committed rows in chronological order, got ${JSON.stringify(
          recentBody.messages
        )}`
      );
      assert(
        recentBody.oldest_returned_seq === recentBody.messages[0].seq &&
          recentBody.newest_returned_seq === recentBody.messages.at(-1).seq &&
          recentBody.latest_committed_seq === recentBody.newest_returned_seq &&
          recentBody.older_rows_exist === true &&
          recentBody.bounded_committed_tail === true &&
          recentBody.one_bounded_matrix_tail_read === true &&
          recentBody.legacy_session_history_used === false,
        `unexpected P107 committed tail metadata: ${JSON.stringify(recentBody)}`
      );

      const runtimeEnv = await waitForCondition(
        "P107 runtime capability env injection",
        () => {
          const rows = readFileSync(fakeProviderEnvLogPath, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line));
          return rows.find(
            (row) => row.env?.OYSTERUN_SESSION_ID === started.session_id
          );
        }
      );
      const runtimeRecentResponse = await fetch(
        `${routeTestServer.baseURL}/session/messages?session_id=${encodeURIComponent(
          started.session_id
        )}&agent_id=p107-activity-agent&limit=2&recent_tail=true`,
        {
          headers: {
            Authorization: `Bearer ${runtimeEnv.env.OYSTERUN_CAPABILITY_TOKEN}`,
            "X-Oysterun-Capability-Auth": "runtime",
          },
        }
      );
      const runtimeRecentBody = await runtimeRecentResponse.json();
      assert(
        runtimeRecentResponse.status === 200 &&
          runtimeRecentBody.messages.length === 2 &&
          runtimeRecentBody.bounded_committed_tail === true,
        `expected runtime capability recent tail 200, got ${runtimeRecentResponse.status}: ${JSON.stringify(
          runtimeRecentBody
        )}`
      );

      for (const invalidLimit of ["0", "-1", "101", "all"]) {
        const invalidResponse = await fetch(
          `${routeTestServer.baseURL}/session/messages?session_id=${encodeURIComponent(
            started.session_id
          )}&limit=${encodeURIComponent(invalidLimit)}&recent_tail=true`,
          { headers: { Authorization: `Bearer ${routeTestToken}` } }
        );
        assert(
          invalidResponse.status === 400,
          `expected invalid recent limit ${invalidLimit} to fail closed, got ${invalidResponse.status}`
        );
      }

      const mismatchResponse = await fetch(
        `${routeTestServer.baseURL}/session/messages?session_id=${encodeURIComponent(
          started.session_id
        )}&agent_id=another-agent&limit=5&recent_tail=true`,
        { headers: { Authorization: `Bearer ${routeTestToken}` } }
      );
      assert(
        mismatchResponse.status === 403,
        `expected recent tail agent mismatch 403, got ${mismatchResponse.status}`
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
  "session stop persists a session_lifecycle transcript row",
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
    const stopResponse = await fetch(
      `${routeTestServer.baseURL}/session/stop`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ session_id: started.session_id }),
      }
    );
    assert(
      stopResponse.status === 200,
      `expected stop 200, got ${stopResponse.status}`
    );

    const legacyRows = readLegacyTranscriptOrEmpty({
      sessionId: started.session_id,
    });
    assert(
      !legacyRows.some((entry) => entry.message_type === "session_lifecycle"),
      "P112 must not write session lifecycle rows to the legacy transcript store"
    );
  }
);

test("restore-aware service restart uses the shared Host lifecycle coordinator", () => {
  const releaseServiceSource = readFileSync(
    join(__dirname, "../tool_scripts/oysterun_release_service.sh"),
    "utf-8"
  );
  const restartScriptSource = readFileSync(
    join(__dirname, "../tool_scripts/restart_oysterun.sh"),
    "utf-8"
  );
  const lifecycleClientSource = readFileSync(
    join(__dirname, "cli/run-host-lifecycle.mjs"),
    "utf-8"
  );
  const restartStart = releaseServiceSource.indexOf("  restart)");
  const restartEnd = releaseServiceSource.indexOf("  status)", restartStart);
  assert(
    restartStart >= 0 && restartEnd > restartStart,
    "expected restart case"
  );
  const restartBody = releaseServiceSource.slice(restartStart, restartEnd);
  assert(
    releaseServiceSource.includes("restart [--restore-sessions]") &&
      releaseServiceSource.includes("run_host_lifecycle_request") &&
      releaseServiceSource.includes("single durable lifecycle transaction"),
    "release service must expose the restore-aware restart flag through the shared lifecycle client"
  );
  assert(
    restartBody.includes("--restore-sessions") &&
      restartBody.includes("RESTORE_SESSIONS=1") &&
      restartBody.includes("RESTART_ARGS") &&
      restartBody.includes("run_host_lifecycle_request run restart_only") &&
      restartBody.indexOf("run_host_lifecycle_request run restart_only") <
        restartBody.indexOf("restart_oysterun.sh"),
    "restore-aware restart must ask the shared Host coordinator instead of running a direct restore/stop path"
  );
  assert(
    restartBody.includes('"${#RESTART_ARGS[@]}"') &&
      restartBody.indexOf('"${#RESTART_ARGS[@]}"') <
        restartBody.indexOf('"${RESTART_ARGS[@]}"'),
    "restore-aware restart must guard empty RESTART_ARGS before array expansion for macOS bash 3.2 nounset"
  );
  assert(
    !restartScriptSource.includes("--restore-sessions") &&
      restartScriptSource.indexOf("preflight_host_restart_readiness") <
        restartScriptSource.indexOf("stop_oysterun.sh") &&
      restartScriptSource.includes("stop_oysterun.sh") &&
      restartScriptSource.includes("start_oysterun.sh"),
    "restart_oysterun.sh must remain the preflight-guarded stop/start primitive"
  );
  assert(
    lifecycleClientSource.includes("OYSTERUN_CONFIG_DIR") &&
      lifecycleClientSource.includes("OYSTERUN_PORT") &&
      lifecycleClientSource.includes("http://127.0.0.1:${port}") &&
      lifecycleClientSource.includes("LOCAL_SERVICE_CONTROL_HEADER") &&
      lifecycleClientSource.includes("/admin/lifecycle-run") &&
      lifecycleClientSource.includes("/admin/lifecycle-status"),
    "lifecycle client must use config-dir local service-control over loopback"
  );
});

test("local service-control auth is scoped to restart and lifecycle control", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const tokenSource = readFileSync(
    join(__dirname, "service-control-token.mjs"),
    "utf-8"
  );
  const preAuthRouteIndex = serverSource.indexOf(
    'if (req.method === "POST" && path === "/admin/restart-prepare")'
  );
  const lifecycleRouteIndex = serverSource.indexOf(
    'path === "/admin/lifecycle-status"'
  );
  const reconcileRouteIndex = serverSource.indexOf(
    'path === "/admin/update-reconcile"'
  );
  const authenticatedRoutesIndex = serverSource.indexOf(
    "// ── Authenticate all other routes"
  );
  assert(
    preAuthRouteIndex >= 0 &&
      lifecycleRouteIndex > preAuthRouteIndex &&
      reconcileRouteIndex > lifecycleRouteIndex &&
      authenticatedRoutesIndex > reconcileRouteIndex &&
      authenticatedRoutesIndex > preAuthRouteIndex,
    "restart and lifecycle control must be handled before generic auth so local service-control can be checked"
  );
  assert(
    serverSource.includes("ensureLocalServiceControlToken") &&
      serverSource.includes("authenticateLocalServiceControlRequest") &&
      serverSource.includes("isLoopbackRemoteAddress") &&
      serverSource.includes("verifyLocalServiceControlToken") &&
      serverSource.includes("req.headers[LOCAL_SERVICE_CONTROL_HEADER]"),
    "server must verify loopback local service-control token"
  );
  assert(
    serverSource.includes("serviceControlClaims") &&
      serverSource.includes("requireDashboardMode(restartPrepareClaims, res)") &&
      serverSource.includes("requireDashboardMode(lifecycleClaims, res)") &&
      serverSource.includes("requireDashboardMode(reconcileClaims, res)") &&
      serverSource.includes("cli_service_restart_restore_sessions"),
    "restart and lifecycle control must allow either local service-control or dashboard auth"
  );
  const atomicFileSource = readFileSync(
    join(__dirname, "atomic-file.mjs"),
    "utf-8"
  );
  assert(
    tokenSource.includes("writeAtomicJsonFile(file, payload)") &&
      atomicFileSource.includes("mode = 0o600") &&
      atomicFileSource.includes("fchmodSync(fd, mode & 0o600)") &&
      tokenSource.includes("timingSafeEqual") &&
      tokenSource.includes("::ffff:127.") &&
      tokenSource.includes("127."),
    "local service-control token must be owner-only, constant-time compared, and loopback-scoped"
  );
});

await finishBoundaryTests();
