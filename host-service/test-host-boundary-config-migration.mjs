import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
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
import { Script } from "vm";
import { WebSocket } from "ws";
import { normalizeOysterunInternalAppRouteTarget } from "../dev/client/web-chat/src/oysterun/OysterunInternalAppRoute.js";

import {
  ClaudeCodeAdapter,
  ClaudeCodeSession,
  DEFAULT_HOST_APP_USER_ID,
  LEGACY_TELEGRAM_PRODUCT_FLAG_KEY,
  MailStore,
  OYSTERUN_SEMANTIC_NAMESPACE,
  ProviderModelRefreshRunner,
  SessionManager,
  SessionNotificationSettingsStore,
  TEST_OYSTERUN_SEMANTIC_NAMESPACE,
  TelegramMockAdapter,
  __dirname,
  assert,
  assertThrows,
  buildCompleteSessionSetupBody,
  buildOysterunSemanticMatrixContent,
  buildP131LargeToolContent,
  buildRouteCMatrixSemanticSearchContent,
  buildRouteTestProductSessionSetupBody,
  buildWorkspacePolicyContext,
  captureOptionalFile,
  checkRouteCMatrixStorageHealth,
  claudeAcpModelDiscovery,
  clearRouteCMatrixReadAuthorityForTests,
  cloudIdentityConfigKeys,
  createDashboardToken,
  createFakeChildProcess,
  createRouteCMatrixFacade,
  createRouteCMatrixFacadeHarness,
  createTelegramBridgeManager,
  dashboardPassword,
  deferRouteCMatrixStorageBatchSideEffect,
  delay,
  describeAgentConfigState,
  discoverAgentFoldersForMigration,
  discoverHostConfigDirs,
  emitJsonLine,
  ensureRouteCMatrixControlBinding,
  ensureRouteCMatrixRoomStorage,
  expectedDefaultHostDisplayName,
  expectedImplicitBrowseRoot,
  extraAllowedDir,
  extractDashboardJsonScript,
  failed,
  fakeProviderBinDir,
  fetchDashboardJson,
  fetchDevFsAuthAsset,
  fetchSiteAsset,
  finishBoundaryTests,
  getHostSystemTimezone,
  getMailDbPath,
  getProvider,
  getProviderModelRefreshOperationLogPath,
  getRequiredRouteCActor,
  getRouteCMatrixActorByKey,
  getRouteCMatrixActorRegistry,
  getRouteCMatrixMediaIndexPath,
  getRouteCMatrixRoomBinding,
  getRouteCMatrixStorageDeltaPath,
  getRouteCMatrixStoragePath,
  getSessionNotificationSettingsStorePath,
  handleRouteCMatrixStorageRequest,
  hostCloudIdentityPath,
  hostConfig,
  hostConfigPath,
  hostDebugConfigPath,
  importFreshRouteCMatrixStorageAdapter,
  isSessionNotificationEnabled,
  isWritablePathAllowed,
  listProviders,
  macosPermissions,
  migrateAgentFolder,
  movedDebugConfigKeys,
  postDashboardJson,
  routeAgentFolderB,
  prepareRouteCMatrixIntakeForProviderDelivery,
  providerModelParams,
  readJsonFile,
  readMatrixTranscriptMessagesAfter,
  readRouteCMatrixStorageEvent,
  readRouteCMatrixStorageSync,
  readRouteCMatrixStorageTimeline,
  readRouteCMatrixToolEventDetail,
  requireProvider,
  resetRouteCMatrixSyncLongPollDiagnosticsForTest,
  resolveAgentRuntimeConfig,
  resolveAgentSessionProfileConfig,
  resolveAgentWebConfig,
  resolveSharedAllowedPaths,
  restoreOptionalFile,
  routeAgentFolderA,
  routeCMatrixBodyKeywordSearch,
  routeCMatrixFacadeRequest,
  routeCMatrixTranscriptPreviewRequest,
  routeCTestPromiseState,
  routeCTestSyncToken,
  routeDefaultBrowseRoot,
  TEST_DASHBOARD_PASSWORD,
  routeExternalStaticSiteRoot,
  routeExternalTutorialDir,
  routeNestedHtmlDir,
  routeProviderOverrideFolder,
  routeTestPort,
  routeTestServer,
  routeTestToken,
  runAgentConfigMigration,
  runRouteCMatrixStorageWriteBatch,
  sessionAssets,
  sessionHistoryManager,
  setupThrough,
  shouldMigrateAgentFolderState,
  startHostServerForRouteTests,
  stopHostServerForRouteTests,
  summarizeAgentConfig,
  telegramBridgeTestHooks,
  tempAgentDir,
  tempClaudeDefaultAliasModelDir,
  tempClaudeDefaultDir,
  tempCodexApprovalDir,
  tempCodexDefaultDir,
  tempCodexInvalidModelDir,
  tempConfigDir,
  tempHomeDir,
  tempInvalidLocalDir,
  tempInvalidLocalWebDir,
  tempLayeredConfigDir,
  test,
  testAsync,
  testAsyncWithChatDiagnostics,
  transcriptManager,
  transcriptStore,
  uploadManager,
  waitForCondition,
  waitForJsonRpcWrite,
  withMockedDateNowAsync,
  withRestoredProviderModelParams,
  withRouteCMatrixStoragePath,
  withTempConfigDir,
  withTemporaryConfigDir,
  writeAgentLocalConfig,
  writeAgentSharedConfig,
  writeRouteCMatrixStorageFixtureStore,
  writeRouteCMatrixStorageMessage,
  writeRouteCMatrixStorageMissingRoomDelta,
} from "./host-boundary-test-support.mjs";

// P455 section 4 step 4: the config-migration part of the former test-host-boundary.mjs.

await setupThrough(0);
test("provider registry exposes params-backed product model options for claude and codex", () => {
  const providers = listProviders();
  const claude = providers.find((provider) => provider.id === "claude");
  const codex = withTemporaryConfigDir("oysterun-provider-unrefreshed-", (configDir) => {
    writeFileSync(
      join(configDir, "config.json"),
      `${JSON.stringify({ port: 19999, session_defaults: { codex: { model: "gpt-5.5" } } })}\n`
    );
    return listProviders({
      config: { session_defaults: { codex: { model: "gpt-5.5" } } },
    }).find((provider) => provider.id === "codex");
  });
  const mock = providers.find((provider) => provider.id === "mock");
  assert(
    JSON.stringify(claude?.modelOptions) ===
      JSON.stringify(["opus", "sonnet", "haiku", "claude-opus-4-20250514", "claude-sonnet-4-20250514", "claude-haiku-4-5-20251001"]),
    `unexpected claude model options: ${JSON.stringify(claude?.modelOptions)}`
  );
  assert(
    JSON.stringify(codex?.modelOptions) === JSON.stringify([]),
    `unexpected codex model options: ${JSON.stringify(codex?.modelOptions)}`
  );
  assert(
    codex?.modelCatalogStatus?.source === "params_missing",
    `expected missing params status, got ${codex?.modelCatalogStatus?.source}`
  );
  assert(
    codex?.defaultModel === null &&
      codex?.defaultModelAvailable === false &&
      codex?.savedDefaultModel === "gpt-5.5" &&
      codex?.savedDefaultModelAvailable === false,
    "missing params must not invent a Codex default and must keep the saved model visible as unavailable (P370 requirement 1)"
  );
  assert(
    mock === undefined,
    "mock model options must not be exposed in the product provider catalog"
  );
});

test("provider registry exposes provider-owned permission and approval option catalogs", () => {
  const providers = listProviders();
  const claude = providers.find((provider) => provider.id === "claude");
  const codex = providers.find((provider) => provider.id === "codex");
  const mock = providers.find((provider) => provider.id === "mock");
  assert(
    JSON.stringify(claude?.permissionModeOptions) ===
      JSON.stringify(["default", "plan", "acceptEdits", "bypassPermissions"]),
    `unexpected claude permissionModeOptions: ${JSON.stringify(
      claude?.permissionModeOptions
    )}`
  );
  assert(
    JSON.stringify(codex?.approvalPolicyOptions) ===
      JSON.stringify(["on-request", "never"]),
    `unexpected codex approvalPolicyOptions: ${JSON.stringify(
      codex?.approvalPolicyOptions
    )}`
  );
  assert(
    mock === undefined,
    "mock permission options must not be exposed in the product provider catalog"
  );
});

await setupThrough(1);
test("P99 required Host config JSON failures are visible and path-scoped", () => {
  withTemporaryConfigDir("oysterun-p99-config-", (configDir) => {
    const configPath = join(configDir, "config.json");
    writeFileSync(configPath, "{ invalid-json");
    let error = null;
    try {
      hostConfig.readConfig();
    } catch (err) {
      error = err;
    }
    assert(error, "invalid required config should throw");
    assert(
      /Invalid JSON in host config/.test(error.message) &&
        error.message.includes(configPath),
      `required config error must include visible label and path, got ${error.message}`
    );
  });
});

test("P52 SessionNotificationSettingsStore defaults enabled and persists Host-owned per-session policy", () => {
  withTemporaryConfigDir("oysterun-session-notification-settings-", (configDir) => {
    const store = new SessionNotificationSettingsStore({ configDir });
    const defaultSetting = store.getSetting({
      sessionId: "host-session-p52",
      matrixRoomId: "!p52:example.test",
    });
    assert(
      defaultSetting.notifications_enabled === true &&
        defaultSetting.per_session_notification_enabled === true &&
        defaultSetting.is_default === true,
      "missing session notification setting must default to enabled"
    );
    assert(
    defaultSetting.storage_owner === "agent_config_notifications_enabled" &&
        defaultSetting.legacy_storage_owner ===
          "host_config_session_notification_settings" &&
        defaultSetting.policy_source === "notifications.enabled" &&
        defaultSetting.matrix_timeline_owner === false &&
        defaultSetting.host_transcript_db_owner === false &&
        defaultSetting.browser_local_storage_owner === false,
      "per-session notification settings compatibility store must point at notifications.enabled outside Matrix, transcript DB, and browser localStorage"
    );
    const disabled = store.setSetting({
      sessionId: "host-session-p52",
      matrixRoomId: "!p52:example.test",
      notificationsEnabled: false,
    });
    assert(
      disabled.per_session_notification_enabled === false &&
        disabled.is_default === false,
      "explicit session notification setting should persist disabled state"
    );
    assert(
      isSessionNotificationEnabled(
        store,
        "host-session-p52",
        "!p52:example.test"
      ) === false,
      "isSessionNotificationEnabled(session_id, matrix_room_id) must return persisted false"
    );
    const saved = JSON.parse(
      readFileSync(getSessionNotificationSettingsStorePath(configDir), "utf8")
    );
    assert(
      saved.session_notification_settings["host-session-p52"]
        .notifications_enabled === false,
      "session_notification_settings JSON must persist by Host session id"
    );
  });
});

await setupThrough(2);
test("provider model params derive config-local path and keep only provider-listed Claude models", () => {
  withTemporaryConfigDir("oysterun-provider-params-", (configDir) => {
    const paramsPath = providerModelParams.getProviderModelParamsPath(configDir);
    assert(
      paramsPath === join(configDir, "params.json"),
      `unexpected params path: ${paramsPath}`
    );
    const normalized = providerModelParams.normalizeProviderModelParams({
      unrelated_feature_namespace: "preserved-non-secret-fixture",
      provider_models: {
        claude: {
          models: [{ id: "sonnet", label: "Sonnet Custom" }],
        },
        codex: {
          models: [
            {
              id: "gpt-dynamic",
              hidden: true,
              reasoning_effort_options: ["low", "xhigh"],
              default_reasoning_effort: "xhigh",
            },
          ],
        },
      },
    });
    assert(
      JSON.stringify(
        normalized.provider_models.claude.models.map((entry) => entry.id)
      ) === JSON.stringify(["sonnet"]),
      "Claude params must hold only provider-listed models, no merged seed list (P370 requirement 1)"
    );
    assert(
      normalized.provider_models.claude.models.find(
        (entry) => entry.id === "sonnet"
      )?.label === "Sonnet Custom",
      "Claude params should preserve explicit alias metadata"
    );
    const codexModel = normalized.provider_models.codex.models[0];
    assert(codexModel.hidden === true, "hidden Codex model flag should persist");
    assert(
      JSON.stringify(codexModel.reasoningEffortOptions) ===
        JSON.stringify(["low", "max"]),
      "Codex native xhigh reasoning should map to product max at params boundary"
    );
    assert(
      codexModel.defaultReasoningEffort === "max",
      "Codex native xhigh default should map to product max"
    );
    assert(
      normalized.unrelated_feature_namespace === "preserved-non-secret-fixture",
      "unrelated params keys should be preserved"
    );
  });
});

test("provider model params writes preserve unrelated keys and reject forbidden fields", () => {
  withTemporaryConfigDir("oysterun-provider-params-write-", (configDir) => {
    providerModelParams.writeProviderModelParams(
      {
        unrelated_feature_flag: { enabled: true },
        provider_models: {
          codex: {
            models: [{ id: "gpt-initial" }],
          },
        },
      },
      { configDir }
    );
    const written = providerModelParams.writeProviderModelParams(
      {
        provider_models: {
          codex: {
            models: [{ id: "gpt-updated" }],
          },
        },
      },
      { configDir }
    );
    assert(
      written.params.unrelated_feature_flag.enabled === true,
      "params write should preserve unrelated root keys"
    );
    assert(
      JSON.stringify(
        written.params.provider_models.codex.models.map((entry) => entry.id)
      ) === JSON.stringify(["gpt-updated"]),
      "params write should update Codex provider models"
    );

    const forbiddenPayloads = [
      { dashboard_password_hash: "secret" },
      { dashboardPasswordHash: "secret" },
      { DashboardPasswordHash: "secret" },
      { "dashboard-password hash": "secret" },
      { provider_runtime: { codex: { resolved_command: "/bin/codex" } } },
      { provider_runtime: { codex: { resolvedCommand: "/bin/codex" } } },
      { provider_models: { codex: { models: [], chat_messages: [] } } },
      { provider_models: { codex: { models: [], codex_command: "codex" } } },
      { provider_models: { codex: { models: [], commandPath: "/bin/codex" } } },
      { provider_runtime: { codex: { commandPath: "/bin/codex" } } },
      { provider_runtime: { codex: { deviceToken: "device-secret" } } },
      { sessionHistory: [] },
      { transcriptDb: "/tmp/transcripts.db" },
    ];
    for (const payload of forbiddenPayloads) {
      let rejected = false;
      try {
        providerModelParams.normalizeProviderModelParams(payload);
      } catch (err) {
        rejected = /Forbidden provider model params fields/.test(err.message);
      }
      assert(
        rejected,
        `expected forbidden params payload to be rejected: ${JSON.stringify(
          payload
        )}`
      );
    }
    const allowedPayload = providerModelParams.normalizeProviderModelParams({
      provider_runtime: {
        codex: {
          command_available: false,
          commandAvailable: true,
          configured_command_source: "config",
          configuredCommandSource: "config",
        },
      },
    });
    assert(
      allowedPayload.provider_runtime.codex.command_available === false &&
        allowedPayload.provider_runtime.codex.commandAvailable === true &&
        allowedPayload.provider_runtime.codex.configured_command_source ===
          "config" &&
        allowedPayload.provider_runtime.codex.configuredCommandSource ===
          "config",
      "command availability/source status metadata should remain allowed"
    );
  });
});

await testAsync(
  "provider model refresh runner owns unrefed daily and zone-check timers, preserves params, and logs outcomes",
  async () => {
    await withTemporaryConfigDir(
      "oysterun-provider-refresh-",
      async (configDir) => {
        const operationLogPath =
          getProviderModelRefreshOperationLogPath(configDir);
        const readOperationLogRows = () =>
          readFileSync(operationLogPath, "utf-8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line));
        let scheduled = 0;
        let cleared = 0;
        let unrefed = 0;
        const runner = new ProviderModelRefreshRunner({
          configDir,
          startupDelayMs: 123,
          refreshIntervalMs: 456,
          readConfigFn: () => ({
            claude_command: "claude",
            codex_command: "codex",
            grok_command: "grok",
          }),
          isProviderCommandAvailableFn: () => true,
          discoverClaudeAcpProviderModelsFn: async () => ({
            runner_available: true,
            runner_source: "managed_host_dependency",
            runner_package: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE,
            runner_version: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
            claude_cli_available: true,
            auth_compatibility_source: "claude_cli",
            acp_config_discovery_supported: true,
            config_options_count: 2,
            model_config_id: "model",
            models: [{ id: "claude-refresh", reasoningEffortOptions: ["high"] }],
          }),
          discoverCodexProviderModelsFn: async () => ({
            command_available: true,
            app_server_discovery_supported: true,
            models: [{ id: "gpt-refresh", reasoningEffortOptions: ["max"] }],
          }),
          discoverGrokProviderModelsFn: async () => ({
            command_available: true,
            acp_model_state_supported: true,
            leader_socket_scope: "host_custom",
            models: [{ id: "grok-refresh", reasoningEffortOptions: ["high"] }],
          }),
          // P423: the fourth provider's discovery is stubbed too.
          discoverAgyProviderModelsFn: async () => ({
            command_available: true,
            acp_model_state_supported: true,
            models: [{ id: "agy-refresh", reasoningEffortOptions: ["high"] }],
          }),
          // P486: and the fifth (OpenCode).
          discoverOpencodeProviderModelsFn: async () => ({
            command_available: true,
            acp_model_state_supported: true,
            models: [{ id: "openai/opencode-refresh", reasoningEffortOptions: ["high"] }],
          }),
          setTimeoutFn: () => {
            scheduled += 1;
            return {
              unref() {
                unrefed += 1;
              },
            };
          },
          clearTimeoutFn: () => {
            cleared += 1;
          },
          nowFn: () => Date.parse("2026-05-30T00:00:00.000Z"),
          logger: { warn() {} },
        });
        runner.start();
        runner.start();
        assert(scheduled === 2, "runner owns daily and timezone-check timers");
        assert(unrefed === 2, "both timers should be unrefed");
        runner.stop();
        assert(cleared === 2, "runner stop clears both timers");
        await runner.startupRefresh;
        const startupRowCount = readOperationLogRows().length;
        assert(startupRowCount === 5, `host_start refresh must log each provider once, got ${startupRowCount}`);

        const success = await runner.runOnce();
        assert(
          success.status === "refreshed",
          `expected refreshed status, got ${success.status}`
        );
        let params = providerModelParams.readProviderModelParams({
          configDir,
        }).params;
        assert(
          params.provider_models.codex.models[0].id === "gpt-refresh",
          "runner should write discovered Codex catalog"
        );
        assert(
          params.provider_models.claude.models.some(
            (entry) => entry.id === "claude-refresh"
          ) &&
            params.provider_runtime.claude.runner_available === true &&
            params.provider_runtime.claude.runner_package ===
              claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE &&
            params.provider_runtime.claude.auth_compatibility_source ===
              "claude_cli",
          "runner should write discovered Claude ACP catalog and managed runner status"
        );
        let rows = readOperationLogRows().slice(startupRowCount);
        assert(rows.length === 5, `expected five operation log rows, got ${rows.length}`);
        const successClaudeRow = rows.find(
          (row) => row.provider === "claude" && row.status === "success"
        );
        const successCodexRow = rows.find(
          (row) => row.provider === "codex" && row.status === "success"
        );
        const successXaiRow = rows.find(
          (row) => row.provider === "xai" && row.status === "success"
        );
        assert(
          successClaudeRow?.operation === "provider_model_refresh" &&
            successClaudeRow.model_count === 1 &&
            successClaudeRow.config_options_count === 2 &&
            successClaudeRow.params_path === join(configDir, "params.json") &&
            successClaudeRow.error === null,
          `unexpected Claude provider refresh success log row ${JSON.stringify(
            successClaudeRow
          )}`
        );
        assert(
          successCodexRow?.operation === "provider_model_refresh" &&
            successCodexRow.model_count === 1 &&
            successCodexRow.params_path === join(configDir, "params.json") &&
            successCodexRow.error === null,
          `unexpected Codex provider refresh success log row ${JSON.stringify(
            successCodexRow
          )}`
        );
        assert(
          successXaiRow?.operation === "provider_model_refresh" &&
            successXaiRow.model_count === 1 &&
            successXaiRow.params_path === join(configDir, "params.json") &&
            successXaiRow.error === null,
          `unexpected xAI provider refresh success log row ${JSON.stringify(
            successXaiRow
          )}`
        );
        runner.discoverCodexProviderModelsFn = async () => {
          throw new Error(
            "route p42 synthetic discovery failure token=secret-token command=/tmp/private-codex"
          );
        };
        const failure = await runner.runOnce();
        assert(
          failure.status === "error",
          `expected error status, got ${failure.status}`
        );
        params = providerModelParams.readProviderModelParams({ configDir }).params;
        assert(
          params.provider_models.codex.models[0].id === "gpt-refresh",
          "runner error should preserve last-known-good Codex catalog"
        );
        assert(
          params.provider_runtime.codex.probe_status === "error" &&
            /route p42 synthetic/.test(params.provider_runtime.codex.last_error),
          "runner should record bounded refresh error metadata"
        );
        rows = readOperationLogRows().slice(startupRowCount);
        assert(rows.length === 10, `expected ten operation log rows, got ${rows.length}`);
        const codexErrorRow = rows.find(
          (row) => row.provider === "codex" && row.status === "error"
        );
        assert(
          codexErrorRow?.model_count === 0 &&
            codexErrorRow.params_path === join(configDir, "params.json") &&
            /route p42 synthetic/.test(codexErrorRow.error),
          `unexpected provider refresh error log row ${JSON.stringify(
            codexErrorRow
          )}`
        );
        const serializedErrorRow = JSON.stringify(codexErrorRow);
        assert(
          !serializedErrorRow.includes("secret-token") &&
            !serializedErrorRow.includes("/tmp/private-codex"),
          "operation log error row must redact token and command path values"
        );

        runner.activeProviders.add("codex");
        const skipped = await runner.refreshProvider("codex");
        runner.activeProviders.delete("codex");
        assert(
          skipped.status === "skipped" &&
            skipped.reason === "refresh_already_running",
          `expected skipped status, got ${JSON.stringify(skipped)}`
        );
        rows = readOperationLogRows().slice(startupRowCount);
        assert(
          rows.length === 11,
          `expected eleven operation log rows, got ${rows.length}`
        );
        assert(
          rows[10].status === "skipped" &&
            rows[10].reason === "refresh_already_running" &&
            typeof rows[10].params_path === "string",
          `unexpected provider refresh skipped log row ${JSON.stringify(rows[10])}`
        );
        const serializedRows = JSON.stringify(rows);
        for (const forbidden of [
          "dashboard_password_hash",
          "credential",
          "raw_config",
          "raw_env",
          "shell_call",
          "shell_result",
          "scheduler",
          "mail_items",
          "agent_folder",
        ]) {
          assert(
            !serializedRows.includes(forbidden),
            `operation log rows must not include forbidden data marker ${forbidden}`
          );
        }
      }
    );
  }
);

await testAsync(
  "provider model refresh runner gates background timers while explicit refresh preserves params and logs",
  async () => {
    await withTemporaryConfigDir(
      "oysterun-provider-refresh-gated-",
      async (configDir) => {
        const operationLogPath =
          getProviderModelRefreshOperationLogPath(configDir);
        const readOperationLogRows = () =>
          readFileSync(operationLogPath, "utf-8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line));
        let scheduled = 0;
        const runner = new ProviderModelRefreshRunner({
          configDir,
          backgroundRefreshEnabled: false,
          backgroundRefreshSource:
            "default_served_host_readiness_no_provider_child",
          backgroundRefreshDisabledReason:
            "served_host_readiness_no_provider_child",
          startupDelayMs: 1,
          refreshIntervalMs: 2,
          readConfigFn: () => ({
            claude_command: "claude",
            codex_command: "codex",
            grok_command: "grok",
          }),
          isProviderCommandAvailableFn: () => true,
          discoverClaudeAcpProviderModelsFn: async () => ({
            runner_available: true,
            runner_source: "managed_host_dependency",
            runner_package: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE,
            runner_version: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
            claude_cli_available: true,
            auth_compatibility_source: "claude_cli",
            acp_config_discovery_supported: true,
            config_options_count: 1,
            model_config_id: "model",
            models: [{ id: "claude-gated-explicit" }],
          }),
          discoverCodexProviderModelsFn: async () => ({
            command_available: true,
            app_server_discovery_supported: true,
            models: [{ id: "gpt-gated-explicit" }],
          }),
          discoverGrokProviderModelsFn: async () => ({
            command_available: true,
            acp_model_state_supported: true,
            leader_socket_scope: "host_custom",
            models: [{ id: "grok-gated-explicit" }],
          }),
          discoverAgyProviderModelsFn: async () => ({
            command_available: true,
            acp_model_state_supported: true,
            models: [{ id: "agy-gated-explicit" }],
          }),
          discoverOpencodeProviderModelsFn: async () => ({
            command_available: true,
            acp_model_state_supported: true,
            models: [{ id: "openai/opencode-gated-explicit" }],
          }),
          setTimeoutFn: () => {
            scheduled += 1;
            return { unref() {} };
          },
          nowFn: () => Date.parse("2026-06-21T00:00:00.000Z"),
          logger: { warn() {} },
        });
        const startStatus = runner.start();
        assert(
          startStatus?.status === "disabled" &&
            startStatus.explicit_refresh_available === true,
          `expected disabled background start with explicit refresh available, got ${JSON.stringify(
            startStatus
          )}`
        );
        assert(scheduled === 0, "disabled background refresh must not schedule a timer");
        const status = runner.getStatus();
        assert(
          status.background_refresh_enabled === false &&
            status.background_refresh_started === false &&
            status.background_refresh_timer_active === false &&
            status.explicit_refresh_available === true &&
            status.background_refresh_disabled_reason ===
              "served_host_readiness_no_provider_child",
          `unexpected gated refresh status ${JSON.stringify(status)}`
        );

        const explicitRefresh = await runner.runOnce();
        assert(
          explicitRefresh.status === "refreshed",
          `expected explicit refresh to remain available, got ${JSON.stringify(
            explicitRefresh
          )}`
        );
        const params = providerModelParams.readProviderModelParams({
          configDir,
        }).params;
        assert(
          params.provider_models.claude.models.some(
            (entry) => entry.id === "claude-gated-explicit"
          ) &&
            params.provider_models.codex.models.some(
              (entry) => entry.id === "gpt-gated-explicit"
            ) &&
            params.provider_models.xai.models.some(
              (entry) => entry.id === "grok-gated-explicit"
            ),
          "explicit refresh should preserve params.json model catalog writes"
        );
        const rows = readOperationLogRows();
        assert(
          rows.length === 5 &&
            rows.every((row) => row.operation === "provider_model_refresh") &&
            rows.every((row) => row.status === "success") &&
            rows.every((row) => row.params_path === join(configDir, "params.json")),
          `explicit refresh should preserve operation-log semantics, got ${JSON.stringify(
            rows
          )}`
        );
      }
    );
  }
);

test("provider registry uses params catalog without making commands or defaults params-owned", () => {
  withTemporaryConfigDir("oysterun-provider-registry-params-", (configDir) => {
    providerModelParams.writeProviderModelParams(
      {
        provider_models: {
          codex: {
            source: "codex_app_server_model_list",
            models: [
              {
                id: "gpt-param",
                reasoning_effort_options: ["high", "xhigh"],
                default_reasoning_effort: "xhigh",
              },
              { id: "gpt-param-hidden", hidden: true },
            ],
          },
        },
        provider_runtime: {
          codex: {
            command_available: true,
            configured_command_source: "config",
            probe_status: "success",
          },
        },
      },
      { configDir }
    );
    const provider = getProvider("codex", {
      config: { session_defaults: { codex: { model: "gpt-5.5" } } },
      configDir,
    });
    assert(
      JSON.stringify(provider.modelOptions) ===
        JSON.stringify(["gpt-param", "gpt-param-hidden"]),
      `unexpected params-backed Codex modelOptions: ${JSON.stringify(
        provider.modelOptions
      )}`
    );
    assert(
      provider.models.find((entry) => entry.id === "gpt-param-hidden")
        ?.hidden === true,
      "provider registry should preserve params hidden model metadata"
    );
    assert(
      provider.defaultModel === "gpt-param" &&
        provider.defaultModelAvailable === true,
      "a saved model missing from the catalog must yield the catalog default (P370 requirement 3)"
    );
    assert(
      provider.modelCatalogStatus.saved_default_model === "gpt-5.5" &&
        provider.modelCatalogStatus.saved_default_model_available === false,
      "provider registry should expose unavailable saved default metadata"
    );
    assert(
      provider.modelCatalogStatus.source === "codex_app_server_model_list",
      `unexpected catalog status source: ${provider.modelCatalogStatus.source}`
    );
    assert(
      provider.providerRuntimeStatus?.probe_status === "success" &&
        provider.providerRuntimeStatus?.configured_command_source === "config",
      "provider registry should expose sanitized params-backed provider runtime status"
    );
  });
});

test("normalizeSessionDefaults preserves supported stable Claude model ids", () => {
  const normalized = hostConfig.normalizeSessionDefaults({
    default_provider: "claude",
    interface_type: "coding",
    claude: {
      model: "claude-sonnet-4-20250514",
      reasoning_effort: "max",
      permission_mode: "plan",
    },
    codex: {
      model: "gpt-5.4",
      reasoning_effort: "xhigh",
      approval_policy: "never",
      sandbox_mode: "danger-full-access",
    },
  });
  assert(
    normalized.claude.model === "claude-sonnet-4-20250514",
    `expected stable Sonnet model, got ${normalized.claude.model}`
  );
  assert(
    normalized.claude.reasoning_effort === "max",
    `expected claude max reasoning, got ${normalized.claude.reasoning_effort}`
  );
  assert(
    normalized.codex.reasoning_effort === "max",
    `expected codex native xhigh to normalize to product max, got ${normalized.codex.reasoning_effort}`
  );
});

test("normalizeSessionDefaults defaults only missing Codex approval policy and rejects present unsupported values", () => {
  assert(
    hostConfig.normalizeSessionDefaults({
      default_provider: "codex",
      codex: {},
    }).codex.approval_policy === "never",
    "missing Codex approval policy should default to never"
  );
  assert(
    hostConfig.normalizeSessionDefaults({
      default_provider: "codex",
      codex: {
        approval_policy: null,
      },
    }).codex.approval_policy === "never",
    "null Codex approval policy should default to never"
  );
  assertThrows(
    () =>
      hostConfig.normalizeSessionDefaults({
        default_provider: "codex",
        codex: {
          approval_policy: "suggested",
        },
      }),
    /session_defaults\.codex\.approval_policy must be one of: on-request, never/,
    "removed Codex suggested approval policy must reject in retained session defaults"
  );
  assertThrows(
    () =>
      hostConfig.normalizeSessionDefaults({
        default_provider: "codex",
        codex: {
          approval_policy: "unsupported-approval",
        },
      }),
    /session_defaults\.codex\.approval_policy must be one of: on-request, never/,
    "arbitrary unsupported Codex approval policy must reject in retained session defaults"
  );
});

test("host config exposes no product model reasoning or permission catalog for mock", () => {
  assert(
    JSON.stringify(hostConfig.getProviderModelOptions("mock")) ===
      JSON.stringify([]),
    "mock model options must be empty"
  );
  assert(
    hostConfig.getDefaultProviderModel("mock") === null,
    `unexpected mock default model: ${hostConfig.getDefaultProviderModel(
      "mock"
    )}`
  );
  assert(
    JSON.stringify(hostConfig.getProviderReasoningEffortOptions("mock")) ===
      JSON.stringify([]),
    "mock reasoning effort options must be empty"
  );
  assert(
    hostConfig.normalizeProviderReasoningEffort("mock", "high") === null,
    "mock reasoning effort input must fail closed"
  );
  assert(
    JSON.stringify(hostConfig.getProviderPermissionModeOptions("mock")) ===
      JSON.stringify([]),
    "mock permission mode options must be empty"
  );
});

test("debug fixture provider catalog exposes fast text and existing delay models", () => {
  assert(
    JSON.stringify(hostConfig.getProviderModelOptions("debug-fixture")) ===
      JSON.stringify(["fast-text", "0.5s", "1s", "5s", "10s"]),
    "debug fixture model options should include bounded P236 fast text and preserve replay delay choices"
  );
  assert(
    hostConfig.getDefaultProviderModel("debug-fixture") === "1s",
    `unexpected debug fixture default model: ${hostConfig.getDefaultProviderModel(
      "debug-fixture"
    )}`
  );
  assert(
    JSON.stringify(
      hostConfig.getProviderReasoningEffortOptions("debug-fixture")
    ) === JSON.stringify([]),
    "debug fixture reasoning effort options must be empty"
  );
  assert(
    hostConfig.normalizeProviderReasoningEffort(
      "debug-fixture",
      "high"
    ) === null,
    "debug fixture reasoning effort input must fail closed"
  );
});

test("P147 P135 Codex Replay provider catalog exposes replay model only", () => {
  assert(
    JSON.stringify(
      hostConfig.getProviderModelOptions("debug-p135-codex-replay")
    ) === JSON.stringify(["p135-codex-replay-default"]),
    "P135 Codex Replay model options should expose only the deterministic replay fixture"
  );
  assert(
    hostConfig.getDefaultProviderModel("debug-p135-codex-replay") ===
      "p135-codex-replay-default",
    `unexpected P135 Codex Replay default model: ${hostConfig.getDefaultProviderModel(
      "debug-p135-codex-replay"
    )}`
  );
  assert(
    JSON.stringify(
      hostConfig.getProviderReasoningEffortOptions(
        "debug-p135-codex-replay"
      )
    ) === JSON.stringify([]),
    "P135 Codex Replay reasoning effort options must be empty"
  );
  assert(
    hostConfig.normalizeProviderReasoningEffort(
      "debug-p135-codex-replay",
      "high"
    ) === null,
    "P135 Codex Replay reasoning effort input must fail closed"
  );
});

await setupThrough(3);
test("readConfig bootstraps ~/.oysterun/config.json with all known keys", () => {
  rmSync(hostConfigPath, { force: true });
  const config = hostConfig.readConfig();
  assert(
    existsSync(hostConfigPath),
    "expected config.json to be created on first read"
  );
  const saved = JSON.parse(readFileSync(hostConfigPath, "utf-8"));
  const requiredKeys = [
    "port",
    "backend_url",
    "host_id",
    "host_credential",
    "device_id",
    "device_signing_public_key",
    "device_signing_kid",
    "cloud_public_key",
    "device_token",
    "tunnel_provider",
    "ngrok_domain",
    "dashboard_user",
    "dashboard_password_hash",
    "claude_command",
    "codex_command",
    "default_browse_path",
    "show_hidden_files",
    "notification_sound_web_enabled",
    "notification_sound_app_enabled",
    "debug_fixture_provider_enabled",
    "debug_p135_codex_replay_provider_enabled",
    "debug_show_capability_ui",
    "debug_dashboard_session_ttl_hours",
    "debug_routec_facade_token_ttl_ms",
    "debug_host_artifact_writes_enabled",
    "debug_apns_runtime_observability_enabled",
    "debug_routec_facade_transcript_enabled",
    "debug_routec_auth_loss_diagnostics_enabled",
    "debug_routec_runtime_proof_artifacts_enabled",
    "debug_routec_chat_liveness_diagnostics_enabled",
    "debug_routec_host2_intake_diagnostics_enabled",
    "debug_routec_viewport_geometry_diagnostics_enabled",
    "debug_routec_internal_connectivity_status_bar_enabled",
    "debug_routec_tool_detail_source_ui_enabled",
    "debug_routec_facade_transcript_rotation_enabled",
    "debug_routec_facade_transcript_max_bytes",
    "debug_routec_facade_transcript_max_files",
    "debug_host_preferences_full_disk_access_block_enabled",
    "debug_host_preferences_beta_update_enabled",
    "debug_cloud_backend_stage",
    "routec_matrix_storage_cache_enabled",
    "routec_matrix_sync_idle_long_poll_timeout_ms",
    "routec_matrix_sync_active_coalesce_ms",
    "transcript_retention_days",
    "display_name",
    "onboarding_token",
    "onboarding_url",
    "registered_at",
    "session_defaults",
  ];
  for (const key of requiredKeys) {
    assert(
      Object.prototype.hasOwnProperty.call(config, key),
      `expected config key ${key}`
    );
  }
  // P296: the retired connection mode and Direct URL settings are not created.
  for (const key of hostConfig.RETIRED_HOST_ADDRESS_CONFIG_KEYS) {
    assert(
      !Object.prototype.hasOwnProperty.call(config, key) &&
        !Object.prototype.hasOwnProperty.call(saved, key),
      `expected retired key ${key} to be absent`
    );
  }
  for (const key of requiredKeys.filter(
    (entry) =>
      !movedDebugConfigKeys.includes(entry) &&
      !cloudIdentityConfigKeys.includes(entry)
  )) {
    assert(
      Object.prototype.hasOwnProperty.call(saved, key),
      `expected persisted config key ${key}`
    );
  }
  for (const key of movedDebugConfigKeys) {
    assert(
      !Object.prototype.hasOwnProperty.call(saved, key),
      `expected moved debug key ${key} to stay out of config.json`
    );
  }
  for (const key of cloudIdentityConfigKeys) {
    assert(
      !Object.prototype.hasOwnProperty.call(saved, key),
      `expected Cloud identity key ${key} to stay out of config.json`
    );
  }
  assert(
    !existsSync(hostCloudIdentityPath),
    "missing cloud_identity.json must not be created while bootstrapping config.json"
  );
  assert(
    !existsSync(hostDebugConfigPath),
    "missing config.debug.json must not be created while bootstrapping config.json"
  );
  assert(
    config.port === hostConfig.PRODUCTION_HOST_PORT,
    "expected production default port in bootstrapped config"
  );
  assert(
    config.backend_url === "https://api.oysterun.com",
    "expected default backend_url in bootstrapped config"
  );
  assert(
    config.host_id === null && config.device_id === null,
    "expected unset Host identity aliases in bootstrapped config"
  );
  assert(
    config.host_credential === null && config.device_token === null,
    "expected unset Host credential aliases in bootstrapped config"
  );
  assert(
    config.debug_fixture_provider_enabled === false,
    "debug fixture provider must be disabled by default"
  );
  assert(
    config.debug_p135_codex_replay_provider_enabled === false,
    "P135 Codex Replay provider must be disabled by default"
  );
  assert(
    config.debug_show_capability_ui === false,
    "capability UI debug gate must be disabled by default"
  );
  assert(
    config.debug_host_artifact_writes_enabled === false,
    "debug Host artifact writes must be disabled by default"
  );
  assert(
    config.debug_apns_runtime_observability_enabled === false,
    "APNs runtime observability writes must be disabled by default"
  );
  assert(
    config.debug_routec_facade_transcript_enabled === false,
    "Route C facade transcript artifact writes must be disabled by default"
  );
  assert(
    config.debug_routec_runtime_proof_artifacts_enabled === false,
    "Route C runtime proof artifact writes must be disabled by default"
  );
  assert(
    config.debug_routec_chat_liveness_diagnostics_enabled === false,
    "Route C chat liveness diagnostics must be disabled by default"
  );
  assert(
    config.debug_routec_host2_intake_diagnostics_enabled === false,
    "Route C Host2 intake diagnostics must be disabled by default"
  );
  assert(
    config.debug_routec_viewport_geometry_diagnostics_enabled === false,
    "Route C viewport geometry diagnostics must be disabled by default"
  );
  assert(
    config.debug_routec_internal_connectivity_status_bar_enabled === false,
    "P109 internal connectivity status bar must be disabled by default"
  );
  assert(
    config.debug_routec_tool_detail_source_ui_enabled === false,
    "P143 tool detail source UI debug metadata must be disabled by default"
  );
  assert(
    config.debug_routec_facade_transcript_rotation_enabled === true,
    "Route C facade transcript rotation should default to enabled"
  );
  assert(
    config.debug_routec_facade_transcript_max_bytes === 262144,
    "Route C facade transcript max bytes should have a bounded default"
  );
  assert(
    config.debug_routec_facade_transcript_max_files === 3,
    "Route C facade transcript max files should have a bounded default"
  );
  assert(
    config.debug_host_preferences_full_disk_access_block_enabled === false,
    "Host Preferences Full Disk Access debug block must be hidden by default"
  );
  assert(
    config.debug_host_preferences_beta_update_enabled === false,
    "Host Preferences beta update action must be hidden by default"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(
      config,
      "routec_facade_transcript_bounded_logging_enabled"
    ) &&
      !Object.prototype.hasOwnProperty.call(
        saved,
        "routec_facade_transcript_bounded_logging_enabled"
      ),
    "legacy Route C facade bounded logging flag must be retired from active config"
  );
  assert(
    config.routec_matrix_storage_cache_enabled === true,
    "Route C Matrix storage cache should default to enabled"
  );
  assert(
    config.routec_matrix_sync_idle_long_poll_timeout_ms === 30000 &&
      config.routec_matrix_sync_active_coalesce_ms === 1000,
    "P145 Route C Matrix sync idle timeout and active coalescing window should have bounded defaults"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(config, "capacitor_app_id") &&
      !Object.prototype.hasOwnProperty.call(saved, "capacitor_app_id") &&
      !Object.prototype.hasOwnProperty.call(config, "capacitor_app_name") &&
      !Object.prototype.hasOwnProperty.call(saved, "capacitor_app_name"),
    "Host config must not store Capacitor app identity"
  );
  assert(
    config.dashboard_user === null,
    "expected dashboard_user to require setup"
  );
  assert(
    config.dashboard_password_hash === null,
    "expected dashboard_password_hash to require setup"
  );
  assert(
    config.debug_dashboard_session_ttl_hours === -1 &&
      config.debug_routec_facade_token_ttl_ms === -1,
    "P90 login expiry debug TTLs must default to no automatic expiry"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(
      config,
      "dashboard_session_ttl_hours"
    ) &&
      !Object.prototype.hasOwnProperty.call(
        saved,
        "dashboard_session_ttl_hours"
      ),
    "legacy dashboard_session_ttl_hours must not remain in active product config"
  );
  assert(
    config.claude_command === null,
    "expected claude_command to default to null"
  );
  assert(
    config.codex_command === null,
    "expected codex_command to default to null"
  );
  assert(
    config.default_browse_path === realpathSync(expectedImplicitBrowseRoot),
    "expected product default_browse_path in bootstrapped config"
  );
  assert(
    existsSync(expectedImplicitBrowseRoot),
    "expected product default browse root to be created"
  );
  assert(
    config.show_hidden_files === true,
    "expected show_hidden_files to default to true"
  );
  assert(
    config.notification_sound_web_enabled === true,
    "expected web notification sound to default to true"
  );
  assert(
    config.notification_sound_app_enabled === true,
    "expected app notification sound to default to true"
  );
  assert(
    config.transcript_retention_days === null,
    "expected transcript_retention_days autoprune to default disabled"
  );
  assert(
    config.display_name === expectedDefaultHostDisplayName,
    `expected computed display_name, got ${config.display_name}`
  );
  assert(
    saved.display_name === expectedDefaultHostDisplayName,
    `expected persisted display_name, got ${saved.display_name}`
  );
  assert(
    config.session_defaults.default_provider === "claude",
    "expected default provider in bootstrapped config"
  );
  assert(
    config.session_defaults.interface_type === "coding",
    "expected default interface_type in bootstrapped config"
  );
  assert(
    config.session_defaults.claude.model === null,
    "bootstrapped config must not invent a Claude model (P370 requirement 1)"
  );
  assert(
    config.session_defaults.claude.permission_mode === "bypassPermissions",
    `expected default Claude permission mode, got ${config.session_defaults.claude.permission_mode}`
  );
  assert(
    config.session_defaults.claude.allow_dangerously_skip_permissions === false,
    "expected canonical Claude allow_dangerously_skip_permissions default"
  );
  assert(
    config.session_defaults.claude.dangerous_mode === false,
    "expected canonical Claude dangerous_mode default"
  );
  assert(
    config.session_defaults.claude.image_input_enabled === true,
    "expected default Claude image input to be enabled"
  );
  assert(
    config.session_defaults.codex.model === null,
    "bootstrapped config must not invent a Codex model (P370 requirement 1)"
  );
  assert(
    config.session_defaults.codex.reasoning_effort === null,
    "bootstrapped config must not invent a Codex reasoning effort (P370 requirement 1)"
  );
  assert(
    config.session_defaults.codex.approval_policy === "never",
    `expected canonical Codex approval default, got ${config.session_defaults.codex.approval_policy}`
  );
  assert(
    config.session_defaults.codex.sandbox_mode === "danger-full-access",
    `expected canonical Codex sandbox default, got ${config.session_defaults.codex.sandbox_mode}`
  );
  assert(
    config.session_defaults.codex.dangerous_mode === false,
    "expected canonical Codex dangerous_mode default"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(config.allowed_path || {}, "disabled") &&
      config.allowed_path?.debug_ui_enabled === false,
    "P120/P300 allowed-path debug config must default hidden; restriction is fixed policy, not config"
  );
});

test("P66 config.debug.json defaults are safe and missing file is not materialized", () => {
  withTempConfigDir((configDir) => {
    assert(
      hostConfig.getConfigPath() === join(configDir, "config.json") &&
        hostConfig.getDebugConfigPath() === join(configDir, "config.debug.json"),
      "P66 config path helpers must resolve inside the active config dir"
    );
    const debugConfig = hostConfig.readDebugConfig();
    assert(
      !existsSync(hostConfig.getDebugConfigPath()),
      "readDebugConfig must not create a missing config.debug.json"
    );
    for (const key of movedDebugConfigKeys) {
      assert(
        Object.prototype.hasOwnProperty.call(debugConfig, key),
        `expected debug config default key ${key}`
      );
    }
    assert(
      debugConfig.debug_fixture_provider_enabled === false &&
        debugConfig.debug_p135_codex_replay_provider_enabled === false &&
        debugConfig.debug_show_capability_ui === false &&
        debugConfig.debug_host_artifact_writes_enabled === false &&
        debugConfig.debug_apns_runtime_observability_enabled === false &&
        debugConfig.debug_routec_facade_transcript_enabled === false &&
        debugConfig.debug_routec_auth_loss_diagnostics_enabled === false &&
        debugConfig.debug_routec_runtime_proof_artifacts_enabled === false &&
        debugConfig.debug_routec_chat_liveness_diagnostics_enabled === false &&
        debugConfig.debug_routec_host2_intake_diagnostics_enabled === false &&
        debugConfig.debug_routec_viewport_geometry_diagnostics_enabled === false &&
        debugConfig.debug_routec_internal_connectivity_status_bar_enabled === false &&
        debugConfig.debug_routec_tool_detail_source_ui_enabled === false &&
        debugConfig.debug_dashboard_session_ttl_hours === -1 &&
        debugConfig.debug_routec_facade_token_ttl_ms === -1 &&
        debugConfig.debug_routec_facade_transcript_rotation_enabled === true &&
        debugConfig.debug_routec_facade_transcript_max_bytes === 262144 &&
        debugConfig.debug_routec_facade_transcript_max_files === 3 &&
        debugConfig.debug_host_preferences_full_disk_access_block_enabled ===
          false &&
        debugConfig.debug_host_preferences_beta_update_enabled === false &&
        debugConfig.debug_cloud_backend_stage === "prod" &&
        !Object.prototype.hasOwnProperty.call(debugConfig.allowed_path || {}, "disabled") &&
        debugConfig.allowed_path?.debug_ui_enabled === false &&
        debugConfig.provider_permission?.debug_mode_dropdown_enable === false,
      "P66 missing debug config must return safe defaults"
    );
    const runtimeConfig = hostConfig.readConfig();
    const savedConfig = readJsonFile(hostConfig.getConfigPath());
    assert(
        runtimeConfig.debug_fixture_provider_enabled === false &&
        runtimeConfig.debug_p135_codex_replay_provider_enabled === false &&
        runtimeConfig.debug_show_capability_ui === false &&
        runtimeConfig.debug_routec_chat_liveness_diagnostics_enabled === false &&
        runtimeConfig.debug_routec_host2_intake_diagnostics_enabled === false &&
        runtimeConfig.debug_routec_viewport_geometry_diagnostics_enabled === false &&
        runtimeConfig.debug_routec_internal_connectivity_status_bar_enabled === false &&
        runtimeConfig.debug_routec_tool_detail_source_ui_enabled === false &&
        !Object.prototype.hasOwnProperty.call(runtimeConfig.allowed_path || {}, "disabled") &&
        runtimeConfig.allowed_path?.debug_ui_enabled === false &&
        runtimeConfig.provider_permission?.debug_mode_dropdown_enable === false,
      "readConfig must merge safe debug defaults into the runtime view"
    );
    for (const key of movedDebugConfigKeys) {
      assert(
        !Object.prototype.hasOwnProperty.call(savedConfig, key),
        `missing debug file must not backfill ${key} into config.json`
      );
    }
    assert(
      !existsSync(hostConfig.getDebugConfigPath()),
      "readConfig bootstrap must not materialize config.debug.json"
    );
  });
});

test("P66 config.debug.json rejects invalid roots and non-allowlisted keys", () => {
  withTempConfigDir(() => {
    const debugConfigPath = hostConfig.getDebugConfigPath();
    function assertDebugConfigError(contents, messagePattern, label) {
      writeFileSync(debugConfigPath, contents);
      let err = null;
      try {
        hostConfig.readDebugConfig();
      } catch (caughtErr) {
        err = caughtErr;
      }
      assert(err instanceof Error, `expected debug config error for ${label}`);
      assert(
        messagePattern.test(err.message),
        `unexpected debug config error for ${label}: ${err.message}`
      );
    }

    assertDebugConfigError(
      "{not-json\n",
      /Invalid JSON in debug host config/,
      "invalid JSON"
    );
    assertDebugConfigError(
      "[true]\n",
      /Invalid debug host config root object/,
      "non-object root"
    );
    assertDebugConfigError(
      JSON.stringify({ dashboard_password: "secret" }, null, 2) + "\n",
      /Unsupported config\.debug\.json key: dashboard_password/,
      "dashboard password secret"
    );
    assertDebugConfigError(
      JSON.stringify({ telegram_bot_token: "secret" }, null, 2) + "\n",
      /Unsupported config\.debug\.json key: telegram_bot_token/,
      "Telegram bot token secret"
    );
    assertDebugConfigError(
      JSON.stringify({ allowed_path: true }, null, 2) + "\n",
      /allowed_path must be an object/,
      "allowed_path non-object"
    );
    assertDebugConfigError(
      JSON.stringify({ allowed_path: { extra: true } }, null, 2) + "\n",
      /Unsupported config\.debug\.json key: allowed_path\.extra/,
      "allowed_path unsupported nested key"
    );
    // P300: a legacy allowed_path.disabled value is ignored on read, not validated.
    assertDebugConfigError(
      JSON.stringify({ provider_permission: true }, null, 2) + "\n",
      /provider_permission must be an object/,
      "provider_permission non-object"
    );
    assertDebugConfigError(
      JSON.stringify({ provider_permission: { extra: true } }, null, 2) + "\n",
      /Unsupported config\.debug\.json key: provider_permission\.extra/,
      "provider_permission unsupported nested key"
    );
    assertDebugConfigError(
      JSON.stringify(
        { provider_permission: { debug_mode_dropdown_enable: "yes" } },
        null,
        2
      ) + "\n",
      /provider_permission\.debug_mode_dropdown_enable must be boolean/,
      "provider_permission debug flag non-boolean"
    );
  });
});

test("P66 moved debug writes route to config.debug.json and supersede legacy config.json reads", () => {
  withTempConfigDir(() => {
    hostConfig.writeConfig({
      display_name: "debug split host",
      debug_fixture_provider_enabled: true,
      debug_p135_codex_replay_provider_enabled: true,
      debug_dashboard_session_ttl_hours: 2,
      debug_routec_facade_token_ttl_ms: "2500",
      debug_show_capability_ui: true,
      debug_routec_chat_liveness_diagnostics_enabled: true,
      debug_routec_host2_intake_diagnostics_enabled: true,
      debug_routec_tool_detail_source_ui_enabled: true,
      debug_routec_facade_transcript_max_bytes: 1024,
      debug_routec_facade_transcript_max_files: "2",
      debug_host_preferences_full_disk_access_block_enabled: true,
      debug_host_preferences_beta_update_enabled: true,
      debug_cloud_backend_stage: "dev",
      allowed_path: {
        disabled: false,
        debug_ui_enabled: true,
      },
      provider_permission: {
        debug_mode_dropdown_enable: true,
      },
    });
    const savedConfig = readJsonFile(hostConfig.getConfigPath());
    const savedDebugConfig = readJsonFile(hostConfig.getDebugConfigPath());
    assert(
      savedConfig.display_name === "debug split host",
      "non-debug writes must continue to persist in config.json"
    );
    assert(
      savedDebugConfig.debug_fixture_provider_enabled === true &&
        savedDebugConfig.debug_p135_codex_replay_provider_enabled === true &&
        savedDebugConfig.debug_dashboard_session_ttl_hours === 2 &&
        savedDebugConfig.debug_routec_facade_token_ttl_ms === 2500 &&
        savedDebugConfig.debug_show_capability_ui === true &&
        savedDebugConfig.debug_routec_chat_liveness_diagnostics_enabled === true &&
        savedDebugConfig.debug_routec_host2_intake_diagnostics_enabled === true &&
        savedDebugConfig.debug_routec_tool_detail_source_ui_enabled === true &&
        savedDebugConfig.debug_routec_facade_transcript_max_bytes === 1024 &&
        savedDebugConfig.debug_routec_facade_transcript_max_files === 2 &&
        savedDebugConfig.debug_host_preferences_full_disk_access_block_enabled ===
          true &&
        savedDebugConfig.debug_host_preferences_beta_update_enabled === true &&
        savedDebugConfig.debug_cloud_backend_stage === "dev" &&
        !Object.prototype.hasOwnProperty.call(savedDebugConfig.allowed_path || {}, "disabled") &&
        savedDebugConfig.allowed_path?.debug_ui_enabled === true &&
        savedDebugConfig.provider_permission?.debug_mode_dropdown_enable ===
          true,
      "moved debug writes must persist in config.debug.json"
    );
    for (const key of movedDebugConfigKeys) {
      assert(
        !Object.prototype.hasOwnProperty.call(savedConfig, key),
        `new moved debug write must not persist ${key} in config.json`
      );
    }
    const mergedConfig = hostConfig.readConfig();
    assert(
      mergedConfig.debug_fixture_provider_enabled === true &&
        mergedConfig.debug_p135_codex_replay_provider_enabled === true &&
        mergedConfig.debug_dashboard_session_ttl_hours === 2 &&
        mergedConfig.debug_routec_facade_token_ttl_ms === 2500 &&
        mergedConfig.debug_show_capability_ui === true &&
        mergedConfig.debug_routec_chat_liveness_diagnostics_enabled === true &&
        mergedConfig.debug_routec_host2_intake_diagnostics_enabled === true &&
        mergedConfig.debug_routec_tool_detail_source_ui_enabled === true &&
        mergedConfig.debug_routec_facade_transcript_max_bytes === 1024 &&
        mergedConfig.debug_routec_facade_transcript_max_files === 2 &&
        mergedConfig.debug_host_preferences_full_disk_access_block_enabled ===
          true &&
        mergedConfig.debug_host_preferences_beta_update_enabled === true &&
        mergedConfig.debug_cloud_backend_stage === "dev" &&
        mergedConfig.provider_permission?.debug_mode_dropdown_enable === true,
      "readConfig must merge config.debug.json overrides into runtime config"
    );

    hostConfig.writeConfig({
      routec_matrix_storage_cache_enabled: false,
      routec_matrix_sync_idle_long_poll_timeout_ms: 2500,
      routec_matrix_sync_active_coalesce_ms: 75,
      transcript_retention_days: 30,
    });
    const savedNonMovedConfig = readJsonFile(hostConfig.getConfigPath());
    assert(
      savedNonMovedConfig.routec_matrix_storage_cache_enabled === false &&
        savedNonMovedConfig.routec_matrix_sync_idle_long_poll_timeout_ms ===
          2500 &&
        savedNonMovedConfig.routec_matrix_sync_active_coalesce_ms === 75 &&
        Object.prototype.hasOwnProperty.call(
          savedNonMovedConfig,
          "transcript_retention_days"
        ),
      "non-moved Route C config fields must stay in config.json"
    );

    const legacyConfig = {
      ...hostConfig.getDefaultConfig(),
      debug_fixture_provider_enabled: true,
      debug_p135_codex_replay_provider_enabled: true,
      [LEGACY_TELEGRAM_PRODUCT_FLAG_KEY]: true,
      allowed_path: {
        disabled: false,
        debug_ui_enabled: true,
      },
      provider_permission: {
        debug_mode_dropdown_enable: true,
      },
      routec_matrix_storage_cache_enabled: false,
      routec_matrix_sync_idle_long_poll_timeout_ms: 2500,
      routec_matrix_sync_active_coalesce_ms: 75,
    };
    writeFileSync(hostConfig.getConfigPath(), JSON.stringify(legacyConfig, null, 2) + "\n");
    rmSync(hostConfig.getDebugConfigPath(), { force: true });
    assert(
      hostConfig.readConfig().debug_fixture_provider_enabled === true,
      "explicit legacy debug value in config.json must remain readable for migration"
    );
    assert(
      hostConfig.readConfig().debug_p135_codex_replay_provider_enabled === true,
      "explicit legacy P135 replay debug value in config.json must remain readable for migration"
    );
    assert(
      !Object.prototype.hasOwnProperty.call(hostConfig.readConfig().allowed_path, "disabled") &&
        hostConfig.readConfig().allowed_path.debug_ui_enabled === false,
      "P120 allowed_path debug flags must not be read from legacy config.json"
    );
    assert(
      hostConfig.readConfig().provider_permission.debug_mode_dropdown_enable ===
        false,
      "P128 provider permission debug flag must not be read from legacy config.json"
    );
    assert(
      !Object.prototype.hasOwnProperty.call(
        hostConfig.readConfig(),
        LEGACY_TELEGRAM_PRODUCT_FLAG_KEY
      ),
      "stale Telegram product flag values must be ignored by runtime config"
    );
    writeFileSync(
      hostConfig.getDebugConfigPath(),
      JSON.stringify(
        {
          debug_fixture_provider_enabled: false,
          debug_p135_codex_replay_provider_enabled: false,
        },
        null,
        2
      ) + "\n"
    );
    const overriddenConfig = hostConfig.readConfig();
    assert(
      overriddenConfig.debug_fixture_provider_enabled === false &&
        overriddenConfig.debug_p135_codex_replay_provider_enabled === false &&
        !Object.prototype.hasOwnProperty.call(
          overriddenConfig,
          LEGACY_TELEGRAM_PRODUCT_FLAG_KEY
        ),
      "config.debug.json explicit values must supersede legacy config.json debug values while stale Telegram product flags remain ignored"
    );
  });
});

test("P121 stale Telegram product flag config values are ignored and not emitted", () => {
  const assertLegacyFlagIgnored = (value) => {
    const configPath = hostConfig.getConfigPath();
    const debugConfigPath = hostConfig.getDebugConfigPath();
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          ...hostConfig.getDefaultConfig(),
          display_name: `stale Telegram flag ${String(value)}`,
          [LEGACY_TELEGRAM_PRODUCT_FLAG_KEY]: value,
        },
        null,
        2
      ) + "\n"
    );
    rmSync(debugConfigPath, { force: true });
    const runtimeConfig = hostConfig.readConfig();
    const savedConfig = readJsonFile(configPath);
    assert(
      !Object.prototype.hasOwnProperty.call(
        runtimeConfig,
        LEGACY_TELEGRAM_PRODUCT_FLAG_KEY
      ) &&
        !Object.prototype.hasOwnProperty.call(
          savedConfig,
          LEGACY_TELEGRAM_PRODUCT_FLAG_KEY
        ),
      "stale Telegram product flag must be ignored and removed from persisted config"
    );
    assert(
      runtimeConfig.session_defaults.telegram === undefined,
      "stale Telegram product flag must not create a session default coupling"
    );
  };

  assertLegacyFlagIgnored(false);
  assertLegacyFlagIgnored(true);

  writeFileSync(
    hostConfig.getDebugConfigPath(),
    JSON.stringify(
      {
        debug_fixture_provider_enabled: true,
        [LEGACY_TELEGRAM_PRODUCT_FLAG_KEY]: true,
      },
      null,
      2
    ) + "\n"
  );
  const debugConfig = hostConfig.readDebugConfig();
  const runtimeConfig = hostConfig.readConfig();
  assert(
    debugConfig.debug_fixture_provider_enabled === true &&
      runtimeConfig.debug_fixture_provider_enabled === true,
    "debug fixture provider gate must remain the Telegram Mock debug control"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(
      debugConfig,
      LEGACY_TELEGRAM_PRODUCT_FLAG_KEY
    ) &&
      !Object.prototype.hasOwnProperty.call(
        runtimeConfig,
        LEGACY_TELEGRAM_PRODUCT_FLAG_KEY
    ),
    "stale Telegram product flag must be ignored in config.debug.json"
  );
  rmSync(hostConfig.getDebugConfigPath(), { force: true });
});

test("P82 debug spillover config gates provider registry and start-session resolution consistently", () => {
  const envKey = "OYSTERUN_DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER";
  const previousEnvValue = process.env[envKey];
  delete process.env[envKey];
  try {
    withTempConfigDir(() => {
      const tempAgentDir = mkdtempSync(
        join(tmpdir(), "oysterun-p82-spillover-start-resolution-")
      );
      try {
        hostConfig.readConfig();
        delete process.env[envKey];
        assert(
          getProvider("debug-large-tool-spillover") === null,
          "Spillover Fake must stay hidden when the debug gate is disabled"
        );
        let disabledError = null;
        try {
          resolveAgentRuntimeConfig(tempAgentDir, {
            provider: "debug-large-tool-spillover",
            model: "spillover-fake",
          });
        } catch (err) {
          disabledError = err;
        }
        assert(
          disabledError?.message ===
            "Unknown provider: debug-large-tool-spillover",
          `expected gate-disabled resolver to fail closed, got ${disabledError?.message}`
        );

        hostConfig.writeDebugConfig({
          debug_large_tool_spillover_provider_enabled: true,
        });
        const runtimeConfig = hostConfig.readConfig();
        const catalogProvider = listProviders({
          config: runtimeConfig,
        }).find((provider) => provider.id === "debug-large-tool-spillover");
        assert(
          catalogProvider?.label === "Spillover Fake",
          `expected /providers-equivalent catalog to expose Spillover Fake, got ${JSON.stringify(catalogProvider)}`
        );
        assert(
          requireProvider("debug-large-tool-spillover").id ===
            "debug-large-tool-spillover",
          "start-session resolver must honor the same debug-gated provider availability"
        );
        const resolved = resolveAgentRuntimeConfig(tempAgentDir, {
          provider: "debug-large-tool-spillover",
          model: "spillover-fake",
        });
        assert(
          resolved.runtime.provider === "debug-large-tool-spillover" &&
            resolved.runtime.model === "spillover-fake" &&
            resolved.runtime.providerInfo.label === "Spillover Fake",
          `unexpected debug spillover runtime resolution: ${JSON.stringify(resolved.runtime)}`
        );
      } finally {
        hostConfig.writeDebugConfig({
          debug_large_tool_spillover_provider_enabled: false,
        });
        hostConfig.readConfig();
        delete process.env[envKey];
        rmSync(tempAgentDir, { recursive: true, force: true });
      }
    });
  } finally {
    if (previousEnvValue === undefined) delete process.env[envKey];
    else process.env[envKey] = previousEnvValue;
  }
});

test("P147 P135 Codex Replay config gates provider registry and start-session resolution consistently", () => {
  withTempConfigDir(() => {
    const tempAgentDir = mkdtempSync(
      join(tmpdir(), "oysterun-p147-p135-replay-start-resolution-")
    );
    try {
      hostConfig.readConfig();
      assert(
        getProvider("debug-p135-codex-replay") === null,
        "P135 Codex Replay must stay hidden when the debug gate is disabled"
      );
      let disabledError = null;
      try {
        resolveAgentRuntimeConfig(tempAgentDir, {
          provider: "debug-p135-codex-replay",
          model: "p135-codex-replay-default",
        });
      } catch (err) {
        disabledError = err;
      }
      assert(
        disabledError?.message ===
          "Unknown provider: debug-p135-codex-replay",
        `expected gate-disabled resolver to fail closed, got ${disabledError?.message}`
      );

      hostConfig.writeDebugConfig({
        debug_p135_codex_replay_provider_enabled: true,
      });
      const runtimeConfig = hostConfig.readConfig();
      const catalogProvider = listProviders({
        config: runtimeConfig,
      }).find((provider) => provider.id === "debug-p135-codex-replay");
      assert(
        catalogProvider?.label === "P135 Codex Replay",
        `expected provider catalog to expose P135 Codex Replay, got ${JSON.stringify(catalogProvider)}`
      );
      assert(
        catalogProvider?.modelCatalogStatus?.source ===
          "host_debug_p135_codex_replay_seed" &&
          catalogProvider?.defaultModel === "p135-codex-replay-default" &&
          catalogProvider?.defaultModelAvailable === true &&
          catalogProvider?.modelOptions?.length === 1 &&
          catalogProvider?.modelOptions?.[0] === "p135-codex-replay-default" &&
          catalogProvider?.models?.[0]?.id === "p135-codex-replay-default",
        `P135 replay catalog must use its own seeded default model, got ${JSON.stringify(catalogProvider)}`
      );
      assert(
        requireProvider("debug-p135-codex-replay").id ===
          "debug-p135-codex-replay",
        "start-session resolver must honor the same debug-gated P135 replay provider availability"
      );
      const resolved = resolveAgentRuntimeConfig(tempAgentDir, {
        provider: "debug-p135-codex-replay",
        model: "p135-codex-replay-default",
      });
      assert(
        resolved.runtime.provider === "debug-p135-codex-replay" &&
          resolved.runtime.model === "p135-codex-replay-default" &&
          resolved.runtime.providerInfo.label === "P135 Codex Replay",
        `unexpected P135 replay runtime resolution: ${JSON.stringify(resolved.runtime)}`
      );
    } finally {
      hostConfig.writeDebugConfig({
        debug_p135_codex_replay_provider_enabled: false,
      });
      hostConfig.readConfig();
      rmSync(tempAgentDir, { recursive: true, force: true });
    }
  });
});

test("getDirectSetupDefaults reuses the canonical config defaults", () => {
  const defaults = hostConfig.getDirectSetupDefaults();
  const sessionDefaults = hostConfig.getDefaultSessionDefaults();
  assert(
    defaults.display_name === expectedDefaultHostDisplayName,
    `unexpected setup display name: ${defaults.display_name}`
  );
  assert(
    defaults.display_name.startsWith("oysterun-"),
    `expected oysterun-prefixed setup display name, got ${defaults.display_name}`
  );
  assert(
    defaults.port === hostConfig.PRODUCTION_HOST_PORT,
    `unexpected setup port: ${defaults.port}`
  );
  assert(
    defaults.backend_url === "https://api.oysterun.com",
    `unexpected setup backend URL: ${defaults.backend_url}`
  );
  assert(
    defaults.dashboard_user === null,
    `unexpected setup dashboard user: ${defaults.dashboard_user}`
  );
  assert(
    defaults.dashboard_password_hash === null,
    `unexpected setup dashboard password hash: ${defaults.dashboard_password_hash}`
  );
  assert(
    !Object.prototype.hasOwnProperty.call(
      defaults,
      "dashboard_session_ttl_hours"
    ) &&
      defaults.debug_dashboard_session_ttl_hours === -1 &&
      defaults.debug_routec_facade_token_ttl_ms === -1,
    "direct setup defaults must keep login TTL controls debug-only"
  );
  assert(
    JSON.stringify(defaults.session_defaults) ===
      JSON.stringify(hostConfig.normalizeSessionDefaults(sessionDefaults)),
    "expected setup defaults to include the canonical session defaults from config.mjs"
  );
});

test("getDefaultSharedAllowedPaths exposes the canonical unrestricted default", () => {
  assert(
    JSON.stringify(hostConfig.getDefaultSharedAllowedPaths()) ===
      JSON.stringify(["/"]),
    "expected canonical shared allowed-path default to be root"
  );
});

test("macOS permissions helper exposes the Full Disk Access settings URI", () => {
  assert(
    macosPermissions.FULL_DISK_ACCESS_SETTINGS_URI ===
      "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
    `unexpected Full Disk Access URI: ${macosPermissions.FULL_DISK_ACCESS_SETTINGS_URI}`
  );
  assert(
    macosPermissions.supportsMacFolderAccessPermissions() ===
      (process.platform === "darwin"),
    "unexpected macOS folder access support detection"
  );
});

test("setup omits Full Disk Access prompt and Host Preferences gates recovery block behind debug flag", () => {
  const setupSource = readFileSync(join(__dirname, "setup.mjs"), "utf-8");
  const hostPreferencesSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"),
    "utf-8"
  );

  assert(
    !setupSource.includes("Open System Settings > Privacy & Security > Full Disk Access now?") &&
      !setupSource.includes("Skipped Full Disk Access setup.") &&
      !setupSource.includes("openFullDiskAccessSettings") &&
      !setupSource.includes("FULL_DISK_ACCESS_SETTINGS_URI"),
    "setup must not prompt for or open macOS Full Disk Access during installation"
  );
  assert(
    setupSource.includes("getReleaseServiceStatus") &&
      setupSource.includes("isPortOccupiedByManagedReleaseService") &&
      setupSource.includes("authenticated lifecycle coordinator") &&
      setupSource.includes('runReleaseService("restart", ["--restore-sessions"], opts') &&
      !setupSource.includes("Restart Oysterun Host now?") &&
      setupSource.includes(
        "Port ${port} is used by the current Oysterun Host service"
      ) &&
      setupSource.includes("preserve Sessions and Loops while applying changes"),
    "setup rerun must use the authenticated restore-aware lifecycle without a redundant restart prompt"
  );

  assert(
    hostPreferencesSource.includes("macOS Folder Access") &&
      hostPreferencesSource.includes("macOS blocks Explorer, previews, or agent file access") &&
      hostPreferencesSource.includes("Open System Settings") &&
      hostPreferencesSource.includes("debug_host_preferences_full_disk_access_block_enabled"),
    "Host Preferences macOS Folder Access recovery block must exist but be hidden behind the debug gate"
  );
});

test("readConfig backfills newly introduced keys without overwriting existing values", () => {
  writeFileSync(
    hostConfigPath,
    JSON.stringify(
      {
        connection_mode: "cloud",
        public_base_url: "http://192.168.1.20:8802",
        port: 8802,
        backend_url: "http://example.test",
      },
      null,
      2
    ) + "\n"
  );
  const config = hostConfig.readConfig();
  assert(
    !Object.prototype.hasOwnProperty.call(config, "connection_mode") &&
      !Object.prototype.hasOwnProperty.call(config, "public_base_url"),
    "expected retired connection_mode / public_base_url to be ignored on read (P296)"
  );
  assert(config.port === 8802, "expected existing port to be preserved");
  assert(
    config.backend_url === hostConfig.PRODUCT_CLOUD_BACKEND_URL,
    "expected legacy config backend_url to be ignored in favor of the tracked product default"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(config, "capacitor_app_id") &&
      !Object.prototype.hasOwnProperty.call(config, "capacitor_app_name"),
    "missing Capacitor app identity must not be backfilled into Host config"
  );
  assert(
    config.dashboard_user === null,
    "expected missing dashboard_user to be backfilled to setup-required null"
  );
  assert(
    config.dashboard_password_hash === null,
    "expected missing dashboard_password_hash to be backfilled to setup-required null"
  );
  assert(
    config.claude_command === null,
    "expected missing claude_command to be backfilled to null"
  );
  assert(
    config.codex_command === null,
    "expected missing codex_command to be backfilled to null"
  );
  assert(
    config.display_name === expectedDefaultHostDisplayName,
    "expected missing display_name to backfill to computed host default"
  );
  assert(
    config.default_browse_path === realpathSync(expectedImplicitBrowseRoot),
    "expected missing default_browse_path to backfill to product default"
  );
  assert(
    config.show_hidden_files === true,
    "expected missing show_hidden_files to backfill to true"
  );
  assert(
    config.notification_sound_web_enabled === true,
    "expected missing web notification sound preference to backfill to true"
  );
  assert(
    config.notification_sound_app_enabled === true,
    "expected missing app notification sound preference to backfill to true"
  );
  assert(
    config.transcript_retention_days === null,
    "expected missing transcript_retention_days to backfill to disabled autoprune"
  );
  assert(
    config.session_defaults.interface_type === "coding",
    "expected missing interface_type to be backfilled"
  );
  assert(
    config.session_defaults.claude.model === null &&
      config.session_defaults.claude.model_selection_source === "user",
    "expected missing session_defaults to be backfilled without an invented model"
  );
  assert(
    config.session_defaults.claude.image_input_enabled === true,
    "expected missing Claude image flag to backfill to true"
  );
  const saved = JSON.parse(readFileSync(hostConfigPath, "utf-8"));
  assert(
    saved.port === 8802,
    "expected persisted port to remain intact after backfill"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(saved, "backend_url"),
    "expected backend_url to stay out of persisted config.json"
  );
  assert(
    Object.prototype.hasOwnProperty.call(saved, "dashboard_password_hash"),
    "expected missing keys to be persisted"
  );
  assert(
    Object.prototype.hasOwnProperty.call(saved, "claude_command"),
    "expected missing provider command keys to be persisted"
  );
  assert(
    Object.prototype.hasOwnProperty.call(saved, "codex_command"),
    "expected missing provider command keys to be persisted"
  );
});

test("readConfig maps Stage 1 Host identity aliases without duplicating product semantics", () => {
  writeFileSync(
    hostConfigPath,
    JSON.stringify(
      {
        port: 19999,
        device_id: "legacy-device-id",
        device_token: "legacy-device-token",
        public_base_url: "http://100.85.20.96:4402",
      },
      null,
      2
    ) + "\n"
  );
  const config = hostConfig.readConfig();
  assert(config.host_id === "legacy-device-id", "expected host_id alias");
  assert(config.device_id === "legacy-device-id", "expected device_id compatibility");
  assert(
    config.host_credential === "legacy-device-token",
    "expected host_credential alias"
  );
  assert(
    config.device_token === "legacy-device-token",
    "expected device_token compatibility"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(config, "direct_host_url") &&
      !Object.prototype.hasOwnProperty.call(config, "public_base_url"),
    "expected retired public_base_url to be ignored on read (P296)"
  );
  const saved = JSON.parse(readFileSync(hostConfigPath, "utf-8"));
  const identity = JSON.parse(readFileSync(hostCloudIdentityPath, "utf-8"));
  assert(
    !Object.prototype.hasOwnProperty.call(saved, "device_token"),
    "expected migrated device_token to be removed from config.json"
  );
  assert(
    identity.device_id === "legacy-device-id",
    "expected migrated cloud identity device_id"
  );
  assert(
    identity.device_token === "legacy-device-token",
    "expected migrated cloud identity device_token"
  );
  assert(
    identity.cloud_registration_state === "registered",
    "expected migrated cloud identity registration state"
  );
});

test("readConfig preserves configured provider binary paths as install truth", () => {
  writeFileSync(
    hostConfigPath,
    JSON.stringify(
      {
        port: 19999,
        claude_command: "/Users/example/.local/bin/claude",
        codex_command: "/opt/homebrew/bin/codex",
      },
      null,
      2
    ) + "\n"
  );
  const config = hostConfig.readConfig();
  assert(
    config.claude_command === "/Users/example/.local/bin/claude",
    `expected claude command path, got ${config.claude_command}`
  );
  assert(
    config.codex_command === "/opt/homebrew/bin/codex",
    `expected codex command path, got ${config.codex_command}`
  );
  const saved = JSON.parse(readFileSync(hostConfigPath, "utf-8"));
  assert(
    saved.claude_command === "/Users/example/.local/bin/claude",
    `expected persisted claude command path, got ${saved.claude_command}`
  );
  assert(
    saved.codex_command === "/opt/homebrew/bin/codex",
    `expected persisted codex command path, got ${saved.codex_command}`
  );
  assert(
    saved.provider_command_intent?.claude === "manual" &&
      saved.provider_command_intent?.codex === "manual",
    "legacy non-empty provider paths must migrate to durable manual intent"
  );
});

test("readConfig migrates legacy bare provider commands as auto-owned", () => {
  writeFileSync(
    hostConfigPath,
    `${JSON.stringify({
      port: 19999,
      claude_command: "claude",
      codex_command: "codex",
    }, null, 2)}\n`
  );
  const config = hostConfig.readConfig();
  assert(
    config.provider_command_intent?.claude === "auto" &&
      config.provider_command_intent?.codex === "auto",
    "legacy bare provider commands must remain eligible for canonical absolute-path detection"
  );
});

test("stack config sync upgrades product defaults and missing or bare provider commands", () => {
  const syncSource = readFileSync(
    join(__dirname, "..", "tool_scripts/sync_host_stack_config.mjs"),
    "utf-8"
  );
  assert(
    syncSource.includes("ensureProductDefaultBrowsePath") &&
      syncSource.includes("isMissingPath(config.default_browse_path)") &&
      syncSource.includes("updates.default_browse_path") &&
      syncSource.includes("resolveProviderCommands(config)") &&
      syncSource.includes("buildProviderCommandConfigUpdates") &&
      !syncSource.includes("isBareProviderCommandName") &&
      !syncSource.includes("detected.trim()"),
    "stack startup config sync must use the intent-aware canonical provider resolver"
  );
});

test("readConfig migrates legacy plaintext dashboard_password to dashboard_password_hash and removes plaintext", () => {
  writeFileSync(
    hostConfigPath,
    JSON.stringify(
      {
        port: 19999,
        dashboard_user: "legacy-user",
        dashboard_password: "legacy-password",
      },
      null,
      2
    ) + "\n"
  );
  const config = hostConfig.readConfig();
  assert(
    config.dashboard_user === "legacy-user",
    "expected legacy dashboard user to be preserved"
  );
  assert(
    typeof config.dashboard_password_hash === "string" &&
      config.dashboard_password_hash.startsWith("scrypt$"),
    "expected legacy password to migrate to a scrypt hash"
  );
  assert(
    dashboardPassword.verifyDashboardPassword(
      "legacy-password",
      config.dashboard_password_hash
    ) === true,
    "expected migrated password hash to verify the legacy password"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(config, "dashboard_password"),
    "legacy plaintext password should not remain in normalized config"
  );
  const saved = JSON.parse(readFileSync(hostConfigPath, "utf-8"));
  assert(
    !Object.prototype.hasOwnProperty.call(saved, "dashboard_password"),
    "legacy plaintext password should be removed from persisted config"
  );
  assert(
    typeof saved.dashboard_password_hash === "string" &&
      saved.dashboard_password_hash.startsWith("scrypt$"),
    "expected persisted migrated password hash"
  );
});

await setupThrough(4);
test("readConfig coerces legacy host-default Claude image_input_enabled false to true", () => {
  writeFileSync(
    hostConfigPath,
    JSON.stringify(
      {
        port: 19999,
        session_defaults: {
          default_provider: "claude",
          interface_type: "coding",
          claude: {
            model: "opus",
            permission_mode: "bypassPermissions",
            allow_dangerously_skip_permissions: true,
            dangerous_mode: true,
            image_input_enabled: false,
          },
        },
      },
      null,
      2
    ) + "\n"
  );

  const config = hostConfig.readConfig();
  assert(
    config.session_defaults.claude.image_input_enabled === true,
    "expected legacy false to coerce to true"
  );

  const saved = JSON.parse(readFileSync(hostConfigPath, "utf-8"));
  assert(
    saved.session_defaults.claude.image_input_enabled === true,
    "expected coerced Claude image flag to persist"
  );
});

test("readConfig migrates legacy autoEditApprove Claude permission mode to acceptEdits", () => {
  writeFileSync(
    hostConfigPath,
    JSON.stringify(
      {
        port: 19999,
        session_defaults: {
          default_provider: "claude",
          interface_type: "coding",
          claude: {
            model: "opus",
            permission_mode: "autoEditApprove",
            allow_dangerously_skip_permissions: false,
            dangerous_mode: false,
            image_input_enabled: true,
          },
        },
      },
      null,
      2
    ) + "\n"
  );

  // The alias applies under the Debug switch; ordinary mode reads the fixed policy.
  const debugConfigBeforeLegacyRead = captureOptionalFile(hostConfig.getDebugConfigPath());
  writeFileSync(
    hostConfig.getDebugConfigPath(),
    `${JSON.stringify({ provider_permission: { debug_mode_dropdown_enable: true } })}\n`
  );
  let config;
  try {
    config = hostConfig.readConfig();
  } finally {
    restoreOptionalFile(hostConfig.getDebugConfigPath(), debugConfigBeforeLegacyRead);
  }
  assert(
    config.session_defaults.claude.permission_mode === "acceptEdits",
    "expected legacy autoEditApprove to normalize to acceptEdits"
  );

  const saved = JSON.parse(readFileSync(hostConfigPath, "utf-8"));
  assert(
    saved.session_defaults.claude.permission_mode === "acceptEdits",
    "expected normalized acceptEdits to persist"
  );
  assert(
    hostConfig.readConfig().session_defaults.claude.permission_mode === "bypassPermissions",
    "ordinary mode must read the fixed Claude permission policy"
  );
});

test("readConfig migrates stale legacy and prior-canonical session defaults to the current defaults", () => {
  const staleVariants = [
    {
      name: "daily-or-phone legacy defaults",
      session_defaults: {
        default_provider: "claude",
        interface_type: "coding",
        claude: {
          model: "opus",
          permission_mode: "bypassPermissions",
          allow_dangerously_skip_permissions: true,
          dangerous_mode: true,
          image_input_enabled: true,
        },
        codex: {
          model: "gpt-5-codex",
          approval_policy: "never",
          sandbox_mode: "danger-full-access",
          dangerous_mode: true,
          search_enabled: false,
          image_input_enabled: false,
          provider_profile: null,
          provider_args: [],
          provider_commands: [],
          provider_config_overrides: {},
        },
      },
    },
    {
      name: "local legacy defaults after sandbox normalization",
      session_defaults: {
        default_provider: "claude",
        interface_type: "coding",
        claude: {
          model: "opus",
          permission_mode: "bypassPermissions",
          allow_dangerously_skip_permissions: true,
          dangerous_mode: true,
          image_input_enabled: true,
        },
        codex: {
          model: "gpt-5-codex",
          approval_policy: "never",
          sandbox_mode: "workspace-write",
          dangerous_mode: true,
          search_enabled: false,
          image_input_enabled: false,
          provider_profile: null,
          provider_args: [],
          provider_commands: [],
          provider_config_overrides: {},
        },
      },
    },
    {
      name: "former gpt-5-codex canonical Codex host defaults",
      session_defaults: {
        default_provider: "claude",
        interface_type: "coding",
        claude: {
          model: "opus",
          permission_mode: "bypassPermissions",
          allow_dangerously_skip_permissions: false,
          dangerous_mode: false,
          image_input_enabled: true,
        },
        codex: {
          model: "gpt-5-codex",
          approval_policy: "on-request",
          sandbox_mode: "workspace-write",
          dangerous_mode: false,
          search_enabled: false,
          image_input_enabled: false,
          provider_profile: null,
          provider_args: [],
          provider_commands: [],
          provider_config_overrides: {},
        },
      },
    },
    {
      name: "former gpt-5.4 canonical Codex host defaults",
      session_defaults: {
        default_provider: "claude",
        interface_type: "coding",
        claude: {
          model: "opus",
          permission_mode: "bypassPermissions",
          allow_dangerously_skip_permissions: false,
          dangerous_mode: false,
          image_input_enabled: true,
        },
        codex: {
          model: "gpt-5.4",
          approval_policy: "never",
          sandbox_mode: "danger-full-access",
          dangerous_mode: false,
          search_enabled: false,
          image_input_enabled: false,
          provider_profile: null,
          provider_args: [],
          provider_commands: [],
          provider_config_overrides: {},
        },
      },
    },
  ];
  // The current defaults as a fresh Host reads them: P370's normalizer adds
  // model_selection_source, so the raw default constants are not what readConfig returns.
  writeFileSync(hostConfigPath, `${JSON.stringify({ port: 19999 }, null, 2)}\n`);
  const canonicalSessionDefaults = hostConfig.readConfig().session_defaults;

  for (const variant of staleVariants) {
    writeFileSync(
      hostConfigPath,
      JSON.stringify(
        {
          port: 19999,
          session_defaults: variant.session_defaults,
        },
        null,
        2
      ) + "\n"
    );

    const config = hostConfig.readConfig();
    // The stale Codex shape is always rewritten. The Claude part is rewritten only for the
    // dangerous bootstrap variant: since P370 the canonical Claude model is the provider
    // default (null), so a former-canonical "opus" can no longer be told apart from a user's
    // own choice and is kept.
    const legacyDangerousClaude = variant.session_defaults.claude.dangerous_mode === true;
    // P565: a rewrite never widens Codex permissions; a workspace-write or on-request shape
    // is kept as saved.
    const savedCodex = variant.session_defaults.codex;
    const codexRewritten =
      savedCodex.approval_policy === "never" && savedCodex.sandbox_mode === "danger-full-access";
    assert(
      (codexRewritten
        ? JSON.stringify(config.session_defaults.codex) ===
          JSON.stringify(canonicalSessionDefaults.codex)
        : // Not rewritten: its own model and switches stay; approval and sandbox read as the
          // fixed provider permission policy in ordinary mode (de331cfd9), migration or not.
          config.session_defaults.codex.model === savedCodex.model &&
          config.session_defaults.codex.dangerous_mode === savedCodex.dangerous_mode &&
          config.session_defaults.codex.approval_policy === "never" &&
          config.session_defaults.codex.sandbox_mode === "danger-full-access") &&
        (legacyDangerousClaude
          ? JSON.stringify(config.session_defaults.claude) ===
            JSON.stringify(canonicalSessionDefaults.claude)
          : config.session_defaults.claude.model === variant.session_defaults.claude.model &&
            config.session_defaults.claude.dangerous_mode === false),
      `expected ${variant.name} to migrate to the canonical current defaults: ${JSON.stringify({
        claude: config.session_defaults.claude,
        codex: config.session_defaults.codex,
      })}`
    );

    // The bytes on disk after that one read (a second readConfig would re-run the
    // migration). The file leaves out the fixed permission fields (de331cfd9).
    const saved = JSON.parse(readFileSync(hostConfigPath, "utf-8"));
    assert(
      saved.session_defaults.claude.dangerous_mode === false &&
        (!legacyDangerousClaude || saved.session_defaults.claude.model === null) &&
        (codexRewritten
          ? saved.session_defaults.codex.model === null &&
            saved.session_defaults.codex.dangerous_mode === false
          : saved.session_defaults.codex.model === savedCodex.model),
      `expected ${variant.name} migration to persist: ${JSON.stringify(saved.session_defaults)}`
    );
  }
});

test("readConfig migrates legacy default-agent-config.json into config.json session_defaults", () => {
  const legacyPath = join(
    tempHomeDir,
    ".oysterun",
    "default-agent-config.json"
  );
  mkdirSync(dirname(legacyPath), { recursive: true });
  writeFileSync(
    legacyPath,
    JSON.stringify(
      {
        interface: {
          provider: "codex",
        },
        codex: {
          model: "gpt-5-codex",
          approval_policy: "never",
          sandbox_mode: "danger-full-access",
          search_enabled: true,
        },
      },
      null,
      2
    )
  );
  writeFileSync(
    hostConfigPath,
    JSON.stringify(
      {
        port: 9900,
        backend_url: "http://migrate.test",
      },
      null,
      2
    ) + "\n"
  );

  const config = hostConfig.readConfig();
  assert(
    config.port === 9900,
    "expected existing config values to survive migration"
  );
  assert(
    config.session_defaults.default_provider === "codex",
    "expected legacy default provider to migrate"
  );
  assert(
    config.session_defaults.interface_type === "coding",
    "expected missing legacy interface_type to default to coding"
  );
  assert(
    config.session_defaults.codex.approval_policy === "never",
    "expected legacy codex approval policy to migrate"
  );
  assert(
    config.session_defaults.codex.sandbox_mode === "danger-full-access",
    "expected legacy sandbox to migrate"
  );
  assert(
    config.session_defaults.codex.search_enabled === true,
    "expected legacy search flag to migrate"
  );

  const saved = JSON.parse(readFileSync(hostConfigPath, "utf-8"));
  assert(
    saved.session_defaults.default_provider === "codex",
    "expected migrated session_defaults to persist"
  );
});

test("default browse root derivation uses the product OysterunAgents root", () => {
  assert(
    hostConfig.deriveDefaultBrowseRootPath(join(tempHomeDir, ".oysterun")) ===
      expectedImplicitBrowseRoot,
    "expected product browse root from the home config dir"
  );
  assert(
    hostConfig.deriveDefaultBrowseRootPath(
      join(tempHomeDir, ".oysterun-stacks", "staging", "host")
    ) === expectedImplicitBrowseRoot,
    "expected staging config dir to keep the same product default root"
  );
  assert(
    hostConfig.deriveDefaultBrowseRootPath(
      join(tempHomeDir, ".oysterun-stacks", "test1", "host")
    ) === expectedImplicitBrowseRoot,
    "expected test config dir to keep the same product default root"
  );
});

test("default browse path resolver auto-creates the built-in default when no explicit path is configured", () => {
  hostConfig.writeConfig({ default_browse_path: null });
  assert(
    hostConfig.resolveDefaultBrowsePath() ===
      realpathSync(expectedImplicitBrowseRoot),
    "expected production browse root"
  );
  assert(
    existsSync(expectedImplicitBrowseRoot),
    "expected production browse root to be created"
  );
});

test("default browse path resolver rejects invalid configured directories", () => {
  const missingPath = join(tempHomeDir, "missing-default-browse-root");
  hostConfig.writeConfig({ default_browse_path: missingPath });
  let threw = false;
  try {
    hostConfig.resolveDefaultBrowsePath();
  } catch (err) {
    threw =
      err.message ===
      `Configured default browse path does not exist: ${missingPath}`;
  }
  assert(threw, "expected invalid configured default browse path to throw");
  hostConfig.writeConfig({ default_browse_path: null });
});

await setupThrough(5);
test("session assets derive transcript and upload roots from the active config dir", () => {
  assert(
    sessionAssets.getTranscriptRoot() === join(tempConfigDir, "transcripts"),
    "unexpected transcript root"
  );
  assert(
    sessionAssets.getUploadRoot() === join(tempConfigDir, "uploads"),
    "unexpected upload root"
  );
});

test("mail store creates durable Host canonical database and default owner", () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-mail-store-"));
  const mailDbPath = getMailDbPath(configDir);
  const store = new MailStore({
    configDir,
    clock: () => new Date("2026-05-28T00:00:00.000Z"),
  });
  try {
    assert(
      mailDbPath === join(configDir, "oysterun.sqlite"),
      `expected canonical oysterun.sqlite path, got ${mailDbPath}`
    );
    store.initialize();
    assert(existsSync(mailDbPath), "oysterun.sqlite was not created");
    const schema = store.getSchemaSummary();
    for (const tableName of [
      "host_app_users",
      "mail_items",
      "mail_item_links",
      "mail_events",
      "host_capability_grants",
    ]) {
      assert(
        schema.tables.includes(tableName),
        `expected ${tableName} table in Mail schema`
      );
    }
    const owner = store.getHostAppUser(DEFAULT_HOST_APP_USER_ID);
    assert(owner, "expected default Host Owner app user");
    assert(
      owner.user_kind === "host_owner" &&
        owner.default_matrix_actor_key === "human",
      `unexpected Host Owner seed ${JSON.stringify(owner)}`
    );

    const result = store.createMailItem({
      id: "mail-persisted",
      title: "Daily GitHub Digest",
      summary: "3 repository updates need attention.",
      bodyFormat: "html",
      bodyHtml: "<!doctype html><html><body><h1>Repo updates</h1><p>anthropics/claude-code</p></body></html>\n",
      sourceType: "scheduler",
      sourceName: "GitHub Daily Digest",
      sourceRef: "github-digest",
      agentId: "agent-github",
      scheduleId: "sched-github",
      scheduleRunId: "run-github",
      siteUrl: "/sites/agent-github/index.html",
      tags: ["github", "daily"],
      metadata: { route: "p34_1" },
      idempotencyKey: "sched-github/run-github/daily-digest",
      links: [
        {
          label: "Open Website",
          href: "/sites/agent-github/index.html",
          linkType: "host_site",
        },
      ],
    });
    assert(result.created === true, "expected first Mail create to be new");
    assert(result.mail.id === "mail-persisted", "Mail id mismatch");
    assert(
      result.mail.recipient_user_id === DEFAULT_HOST_APP_USER_ID,
      "Mail must default to Host Owner recipient"
    );
    assert(
      result.mail.body_format === "html" &&
        result.mail.body_html ===
          "<!doctype html><html><body><h1>Repo updates</h1><p>anthropics/claude-code</p></body></html>\n" &&
        !result.mail.body_markdown,
      `expected exact stored HTML body source, got ${JSON.stringify(result.mail)}`
    );
    assert(
      result.mail.links.length === 1 &&
        result.mail.links[0].href === "/sites/agent-github/index.html",
      `expected persisted Mail link, got ${JSON.stringify(result.mail.links)}`
    );
    assert(
      result.mail.events.some((event) => event.event_type === "created"),
      "expected created Mail event"
    );
    store.close();

    const reopened = new MailStore({ configDir });
    try {
      const persisted = reopened.getMailItem("mail-persisted");
      assert(persisted, "expected Mail item to persist after reopen");
      assert(
        persisted.schedule_id === "sched-github" &&
          persisted.schedule_run_id === "run-github",
        `expected scheduler provenance, got ${JSON.stringify(persisted)}`
      );
      assert(
        persisted.tags.includes("github") &&
          persisted.metadata.route === "p34_1",
        "expected tags and metadata to persist"
      );
      assert(
        reopened.getUnreadCount() === 1,
        "expected unread count to include persisted unread Mail"
      );
    } finally {
      reopened.close();
    }
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("transcript store migrates legacy JSON transcripts into SQLite using session history metadata", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-legacy-transcript-")
  );
  const agentId = "agent-legacy-migrate";
  const sessionId = "legacy-migrate-session";
  const uploaded = uploadManager.saveUploadedFiles(tempAgentFolder, agentId, [
    {
      filename: "legacy-photo.png",
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x02]),
    },
  ])[0];
  const legacyDir = transcriptManager.getLegacyTranscriptBucketDir(
    tempAgentFolder,
    agentId
  );
  mkdirSync(legacyDir, { recursive: true });
  const legacyPath = join(legacyDir, `${sessionId}.json`);
  writeFileSync(
    legacyPath,
    JSON.stringify(
      [
        {
          role: "user",
          content: `[Attached files]\n${uploaded.saved_path}\n\nUser message:\nlegacy upload`,
          timestamp: "2026-02-20T10:00:00.000Z",
        },
        {
          role: "assistant",
          content: "legacy reply",
          timestamp: "2026-02-20T10:00:01.000Z",
          tool_summary: ["Called tool"],
          tool_events: [
            {
              type: "tool.call",
              name: "legacy_tool",
              input: { command: "legacy" },
            },
          ],
        },
      ],
      null,
      2
    ) + "\n"
  );

  sessionHistoryManager.saveSessionRecord({
    session_id: sessionId,
    session_name: `${sessionId}-name`,
    agent_id: agentId,
    agent_folder: tempAgentFolder,
    parent_session_id: "legacy-parent",
    runtime: "claude",
    model: "opus",
    created_at: "2026-02-20T10:00:00.000Z",
    last_active_at: "2026-02-20T10:00:02.000Z",
  });

  const results = transcriptStore
    .getTranscriptStore()
    .migrateLegacyTranscripts();
  assert(
    results.some(
      (entry) => entry.sessionId === sessionId && entry.migrated === true
    ),
    "expected legacy transcript migration result"
  );

  const migratedTranscript = transcriptManager.getTranscript(
    tempAgentFolder,
    agentId,
    sessionId
  );
  const migratedStoragePath = transcriptManager.getTranscriptPath(
    tempAgentFolder,
    agentId,
    sessionId
  );
  const listedTranscript = transcriptManager
    .listTranscripts(tempAgentFolder, agentId)
    .find((entry) => entry.session_id === sessionId);
  const sessionRecord = transcriptStore
    .getTranscriptStore()
    .getSessionRecord(sessionId);
  const attachmentRecords = transcriptStore
    .getTranscriptStore()
    .getAttachmentRecords(sessionId);
  const migrationRecord = transcriptStore
    .getTranscriptStore()
    .getLegacyMigrationRecord(sessionId);

  assert(
    migratedTranscript.length === 2,
    `expected 2 migrated transcript entries, got ${migratedTranscript.length}`
  );
  assert(
    migratedStoragePath === join(tempConfigDir, "oysterun.sqlite"),
    `expected migrated transcript path to resolve to oysterun.sqlite, got ${migratedStoragePath}`
  );
  assert(
    listedTranscript?.path === join(tempConfigDir, "oysterun.sqlite"),
    `expected listed migrated transcript path to resolve to oysterun.sqlite, got ${listedTranscript?.path}`
  );
  assert(
    migratedTranscript[0].content.includes(uploaded.saved_path),
    "expected raw attachment block to remain in migrated content"
  );
  assert(
    Array.isArray(migratedTranscript[1].tool_summary),
    "expected tool_summary to deserialize back to an array"
  );
  assert(
    Array.isArray(migratedTranscript[1].tool_events),
    "expected tool_events to deserialize back to an array"
  );
  assert(
    migratedTranscript[1].tool_events[0].name === "legacy_tool",
    "expected migrated tool_events payload"
  );
  assert(sessionRecord, "expected migrated SQLite session row");
  assert(
    sessionRecord.migrated_from_json === 1,
    "expected migrated_from_json flag"
  );
  assert(
    sessionRecord.parent_session_id === "legacy-parent",
    "expected parent_session_id from session history"
  );
  assert(
    sessionRecord.transcript_json_path === legacyPath,
    "expected original legacy path to be recorded"
  );
  assert(
    attachmentRecords.length === 1,
    `expected one migrated attachment row, got ${attachmentRecords.length}`
  );
  assert(
    attachmentRecords[0].stored_name === uploaded.saved_path.split("/").pop(),
    "expected migrated stored_name"
  );
  assert(
    attachmentRecords[0].size_bytes === 5,
    `unexpected migrated size_bytes: ${attachmentRecords[0].size_bytes}`
  );
  assert(
    migrationRecord && migrationRecord.transcript_json_path === legacyPath,
    "expected legacy migration tracking row"
  );
});

test("transcript store does not prune expired sessions by configured retention window", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-retention-transcript-")
  );
  const agentId = "agent-retention";
  const sessionId = "session-retention-old";
  const childSessionId = "session-retention-child";
  const uploaded = uploadManager.saveUploadedFiles(tempAgentFolder, agentId, [
    {
      filename: "retention-photo.png",
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x03]),
    },
  ])[0];
  try {
    hostConfig.writeConfig({ transcript_retention_days: null });
    transcriptManager.appendTurn(tempAgentFolder, agentId, sessionId, {
      role: "user",
      content: `[Attached files]\n${uploaded.saved_path}\n\nUser message:\nold session`,
      timestamp: "2026-01-01T00:00:00.000Z",
    });
    transcriptStore.getTranscriptStore().ensureSessionRecord({
      sessionId: childSessionId,
      agentId,
      canonicalFolder: realpathSync(tempAgentFolder),
      bucket: sessionAssets.getAgentFolderBucket(
        realpathSync(tempAgentFolder),
        agentId
      ),
      parentSessionId: sessionId,
      createdAt: "2026-03-28T00:00:00.000Z",
      updatedAt: "2026-03-28T00:00:00.000Z",
      migratedFromJson: 0,
      transcriptJsonPath: null,
      messageCount: 0,
    });

    hostConfig.writeConfig({ transcript_retention_days: 30 });
    const removed = transcriptStore
      .getTranscriptStore()
      .pruneExpiredSessions("2026-03-29T00:00:00.000Z");
    assert(removed === 0, `expected no pruned sessions, got ${removed}`);
    assert(
      transcriptStore.getTranscriptStore().getSessionRecord(sessionId) !== null,
      "expected expired parent session row to be retained"
    );
    assert(
      transcriptStore.getTranscriptStore().getSessionRecord(childSessionId) !==
        null,
      "expected child session row to be retained"
    );
    assert(
      transcriptStore.getTranscriptStore().getAttachmentRecords(sessionId)
        .length === 1,
      "expected attachment rows to be retained"
    );
    assert(
      transcriptManager.getTranscript(tempAgentFolder, agentId, sessionId)
        .length === 1,
      "expected retained transcript to remain readable"
    );
  } finally {
    hostConfig.writeConfig({ transcript_retention_days: null });
  }
});

test("transcript store skips legacy transcript migration when the recorded agent folder was deleted", () => {
  const tempAgentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-missing-legacy-folder-")
  );
  const agentId = "agent-missing-folder";
  const sessionId = "session-missing-folder";
  const legacyDir = transcriptManager.getLegacyTranscriptBucketDir(
    tempAgentFolder,
    agentId
  );
  mkdirSync(legacyDir, { recursive: true });
  const legacyPath = join(legacyDir, `${sessionId}.json`);
  writeFileSync(
    legacyPath,
    JSON.stringify(
      [
        {
          role: "user",
          content: "legacy temp transcript",
          timestamp: "2026-02-21T10:00:00.000Z",
        },
      ],
      null,
      2
    ) + "\n"
  );

  sessionHistoryManager.saveSessionRecord({
    session_id: sessionId,
    session_name: `${sessionId}-name`,
    agent_id: agentId,
    agent_folder: tempAgentFolder,
    parent_session_id: null,
    runtime: "claude",
    model: "opus",
    created_at: "2026-02-21T10:00:00.000Z",
    last_active_at: "2026-02-21T10:00:01.000Z",
  });

  rmSync(tempAgentFolder, { recursive: true, force: true });
  const results = transcriptStore
    .getTranscriptStore()
    .migrateLegacyTranscripts();
  const skipped = results.find((entry) => entry.sessionId === sessionId);
  assert(
    skipped && skipped.reason === "missing_agent_folder",
    "expected missing_agent_folder skip result"
  );
  assert(
    !transcriptStore.getTranscriptStore().getSessionRecord(sessionId),
    "missing-folder transcript should not migrate a session row"
  );
});

test("session history strips resolved runtime config and other non-display fields", () => {
  sessionHistoryManager.saveSessionRecord({
    session_id: "history-session-1",
    session_name: "history-session-1-name",
    agent_id: "agent-history",
    agent_folder: "/tmp/history-folder",
    runtime: "claude",
    model: "sonnet",
    provider_resume_id: "thread-1",
    provider_thread_id: "thread-1",
    provider_transport: "app-server",
    config: {
      provider: "claude",
      native: {
        args: ["--profile", "debug"],
      },
    },
    created_at: "2026-03-24T01:00:00.000Z",
    last_active_at: "2026-03-24T01:05:00.000Z",
  });

  const records = sessionHistoryManager.getSessionHistory();
  const record = records.find(
    (entry) => entry.session_id === "history-session-1"
  );
  assert(record, "expected saved history record");
  assert(record.runtime === "claude", "expected runtime label to remain");
  assert(
    record.session_name === "history-session-1-name",
    "expected session_name to persist"
  );
  assert(
    record.provider_resume_id === "thread-1",
    "expected provider resume id to persist"
  );
  assert(
    record.provider_thread_id === "thread-1",
    "expected provider thread id to persist"
  );
  assert(
    record.provider_transport === "app-server",
    "expected provider transport to persist"
  );
  assert(
    !("config" in record),
    "display-only session history should not expose config"
  );
});

await setupThrough(6);
test("agent config summary exposes provider-aware coder settings", () => {
  const summary = summarizeAgentConfig(tempAgentDir);
  assert(summary.provider === "codex", "expected codex provider");
  assert(summary.approvalPolicy === "never", "missing locked approval policy");
  assert(summary.sandboxMode === "danger-full-access", "P300 ordinary mode uses the fixed Codex sandbox");
  assert(summary.dangerousMode === false, "missing dangerous mode");
  assert(summary.searchEnabled === true, "missing search flag");
  assert(summary.native.args.includes("--profile"), "missing native args");
});

test("resolved runtime config keeps codex provider but does not fake Claude fields", () => {
  const resolved = resolveAgentRuntimeConfig(tempAgentDir);
  assert(
    resolved.runtime.provider === "codex",
    "expected codex runtime provider"
  );
  assert(
    resolved.runtime.providerInfo.runtimeSupported === true,
    "codex runtime support should be true"
  );
  assert(
    resolved.runtime.permissionMode === null,
    "codex should not resolve Claude permissionMode"
  );
  assert(
    resolved.runtime.approvalPolicy === "never",
    "codex approval policy should lock to never when provider permission debug is disabled"
  );
  assert(
    resolved.runtime.native.configOverrides.model_reasoning_effort === "medium",
    "missing config override"
  );
});

await setupThrough(7);
test("codex resolves a codex-safe default model when none is configured", () => {
  hostConfig.writeConfig({
    session_defaults: hostConfig.getDefaultSessionDefaults(),
  });
  const resolved = resolveAgentRuntimeConfig(tempCodexDefaultDir);
  assert(
    resolved.runtime.model === "gpt-5.5",
    "expected codex-safe default model"
  );
  assert(
    resolved.runtime.reasoningEffort === "high",
    "expected the catalog default reasoning effort for the catalog default model (P370 requirement 3)"
  );
});

await setupThrough(8);
test("claude resolves opus as the built-in default model when none is configured", () => {
  const resolved = resolveAgentRuntimeConfig(tempClaudeDefaultDir);
  assert(
    resolved.runtime.model === "opus",
    "expected opus as the default Claude model"
  );
  assert(
    resolved.runtime.reasoningEffort === "high",
    "expected high as the default Claude reasoning effort"
  );
});

test("session profile config exposes only configured values without built-in defaults", () => {
  const previousHostConfig = existsSync(hostConfigPath)
    ? readFileSync(hostConfigPath, "utf-8")
    : null;
  const tempProfileDir = mkdtempSync(
    join(tmpdir(), "oysterun-session-profile-config-")
  );
  writeAgentSharedConfig(tempProfileDir, {
    interface: {
      type: "coding",
      provider: "codex",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });
  writeFileSync(
    hostConfigPath,
    JSON.stringify(
      {
        session_defaults: {
          default_provider: "claude",
          interface_type: "coding",
          codex: {
            approval_policy: "never",
          },
        },
      },
      null,
      2
    )
  );

  try {
    const profile = resolveAgentSessionProfileConfig(
      tempProfileDir,
      "codex",
      "gpt-5-codex"
    );
    assert(profile.provider === "codex", "expected codex profile provider");
    assert(
      profile.fields.model.supported === true,
      "expected model to be supported"
    );
    assert(
      profile.fields.model.value === null,
      "model should stay null when config did not set it"
    );
    assert(
      profile.fields.reasoning_effort.supported === true,
      "expected reasoning effort to be supported"
    );
    assert(
      profile.fields.reasoning_effort.value === null,
      "reasoning effort should stay null when config did not set it"
    );
    assert(
      profile.fields.permission_mode.supported === false,
      "codex should hide Claude permission mode"
    );
    assert(
      profile.fields.approval_policy.supported === true,
      "codex approval policy should be supported"
    );
    assert(
      profile.fields.approval_policy.value === "never",
      "expected approval policy from host config"
    );
    assert(
      profile.fields.sandbox_mode.supported === true,
      "codex sandbox should be supported"
    );
    assert(
      profile.fields.sandbox_mode.value === null,
      "sandbox mode should stay null when config did not set it"
    );
  } finally {
    if (previousHostConfig === null) {
      rmSync(hostConfigPath, { force: true });
    } else {
      writeFileSync(hostConfigPath, previousHostConfig);
    }
    rmSync(tempProfileDir, { recursive: true, force: true });
  }
});

test("session profile config preserves explicit host defaults even when they match built-in defaults", () => {
  const previousHostConfig = existsSync(hostConfigPath)
    ? readFileSync(hostConfigPath, "utf-8")
    : null;
  const tempProfileDir = mkdtempSync(
    join(tmpdir(), "oysterun-session-profile-explicit-host-defaults-")
  );
  writeAgentSharedConfig(tempProfileDir, {
    interface: {
      type: "coding",
      provider: "claude",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });
  writeFileSync(
    hostConfigPath,
    JSON.stringify(
      {
        port: 19999,
        session_defaults: {
          ...hostConfig.getDefaultSessionDefaults(),
          claude: {
            ...hostConfig.getDefaultSessionDefaults().claude,
            model: "opus",
            reasoning_effort: "high",
          },
        },
      },
      null,
      2
    )
  );

  try {
    const profile = resolveAgentSessionProfileConfig(
      tempProfileDir,
      "claude",
      "opus"
    );
    assert(profile.provider === "claude", "expected claude profile provider");
    assert(
      profile.fields.model.supported === true,
      "expected model to be supported"
    );
    assert(
      profile.fields.model.value === "opus",
      `expected explicit host model, got ${profile.fields.model.value}`
    );
    assert(
      profile.fields.reasoning_effort.supported === true,
      "expected reasoning effort to be supported"
    );
    assert(
      profile.fields.reasoning_effort.value === "high",
      `expected explicit host reasoning effort, got ${profile.fields.reasoning_effort.value}`
    );
    assert(
      profile.fields.permission_mode.supported === true,
      "expected Claude permission mode support"
    );
    assert(
      profile.fields.permission_mode.value === "bypassPermissions",
      `expected explicit host permission mode, got ${profile.fields.permission_mode.value}`
    );
  } finally {
    if (previousHostConfig === null) {
      rmSync(hostConfigPath, { force: true });
    } else {
      writeFileSync(hostConfigPath, previousHostConfig);
    }
    rmSync(tempProfileDir, { recursive: true, force: true });
  }
});

await setupThrough(10);
test("claude resolves ACP default model alias to canonical opus instead of rejecting it", () => {
  const resolved = resolveAgentRuntimeConfig(tempClaudeDefaultAliasModelDir);
  assert(
    resolved.runtime.model === "opus",
    `expected default alias to resolve to canonical opus, got ${resolved.runtime.model}`
  );
});

await setupThrough(13);
test("codex falls back when persisted model is a known Claude-only default", () => {
  const resolved = resolveAgentRuntimeConfig(tempCodexInvalidModelDir);
  assert(resolved.runtime.provider === "codex", "expected codex provider");
  assert(
    resolved.runtime.model === "gpt-5.5",
    "expected codex-safe fallback model"
  );
});

await setupThrough(14);
test("codex rejects unsupported existing approval policy values instead of defaulting", () => {
  // Ordinary mode ignores a retained value and applies the fixed policy.
  assert(
    resolveAgentRuntimeConfig(tempCodexApprovalDir).runtime.approvalPolicy === "never",
    "ordinary mode must apply the fixed Codex policy over a retained value"
  );
  assert(
    resolveAgentRuntimeConfig(tempCodexDefaultDir, { approvalPolicy: "suggested" }).runtime
      .approvalPolicy === "never",
    "ordinary mode must apply the fixed Codex policy over a removed override"
  );
  const previousHostDebugConfig = captureOptionalFile(hostDebugConfigPath);
  try {
    hostConfig.writeConfig({
      provider_permission: {
        debug_mode_dropdown_enable: true,
      },
    });
    assertThrows(
      () => resolveAgentRuntimeConfig(tempCodexApprovalDir),
      /interface\.approval_policy must be one of: on-request, never/,
      "unsupported retained Codex approval_policy must reject in debug mode"
    );
    assertThrows(
      () =>
        resolveAgentRuntimeConfig(tempCodexDefaultDir, {
          approvalPolicy: "suggested",
        }),
      /approvalPolicy must be one of: on-request, never/,
      "debug-enabled Codex suggested override must still reject"
    );
    const resolved = resolveAgentRuntimeConfig(tempAgentDir);
    assert(
      resolved.runtime.approvalPolicy === "on-request",
      `debug-enabled valid Codex approval policy should resolve, got ${resolved.runtime.approvalPolicy}`
    );
  } finally {
    restoreOptionalFile(hostDebugConfigPath, previousHostDebugConfig);
  }
});

await setupThrough(15);
test("agent config merges host defaults, shared config, and local config in order", () => {
  const summary = summarizeAgentConfig(tempLayeredConfigDir);
  const resolved = resolveAgentRuntimeConfig(tempLayeredConfigDir);
  assert(summary.hasConfig === true, "expected shared config to exist");
  assert(summary.hasLocalConfig === true, "expected local config to exist");
  assert(summary.hasDefaultConfig === true, "expected host defaults to exist");
  assert(
    summary.defaultConfigPath === hostConfigPath,
    "expected host defaults path to point at config.json"
  );
  assert(resolved.runtime.provider === "codex", "expected codex provider");
  assert(
    resolved.runtime.model === "gpt-5-codex",
    "expected model from host defaults"
  );
  assert(
    resolved.runtime.approvalPolicy === "never",
    "expected approval policy from host defaults"
  );
  assert(
    resolved.runtime.sandboxMode === "danger-full-access",
    "P300 ordinary mode uses the fixed Codex sandbox, not a stored default"
  );
  assert(
    resolved.runtime.native.profile === "personal",
    "expected local provider profile"
  );
  assert(
    resolved.runtime.native.args.includes("--profile"),
    "expected local provider args"
  );
  assert(
    resolved.runtime.workspacePolicy.allowedPaths.some(
      (entry) => entry.path === realpathSync(extraAllowedDir)
    ),
    "expected local allowed path to be merged into workspace policy"
  );
});

test("empty folders inherit the canonical host defaults for permission mode and shared allowed paths", () => {
  hostConfig.writeConfig({
    session_defaults: hostConfig.getDefaultSessionDefaults(),
  });
  const tempDefaultOnlyDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-default-only-")
  );
  const summary = summarizeAgentConfig(tempDefaultOnlyDir);
  const resolved = resolveAgentRuntimeConfig(tempDefaultOnlyDir);
  assert(
    summary.hasConfig === false,
    "expected no shared config for empty folder"
  );
  assert(
    resolved.runtime.permissionMode === "bypassPermissions",
    "expected host default Claude permission mode"
  );
  assert(
    JSON.stringify(resolveSharedAllowedPaths(resolved.layers.sharedConfig)) ===
      JSON.stringify(["/"]),
    "expected shared allowed paths to fall back to the canonical host default"
  );
  assert(
    resolved.runtime.workspacePolicy.allowedPaths.some(
      (entry) => entry.path === realpathSync("/")
    ),
    "expected workspace policy to include root as the unrestricted default"
  );
});

test("default Codex runtime derives danger-full-access from the unrestricted shared allowed path", () => {
  hostConfig.writeConfig({
    session_defaults: hostConfig.getDefaultSessionDefaults(),
  });
  const tempCodexRootDefaultDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-codex-root-default-")
  );
  const resolved = resolveAgentRuntimeConfig(tempCodexRootDefaultDir, {
    provider: "codex",
  });
  assert(resolved.runtime.provider === "codex", "expected codex provider");
  assert(
    resolved.runtime.sandboxMode === "danger-full-access",
    "expected unrestricted default allowlist to derive danger-full-access"
  );
  assert(
    resolved.runtime.workspacePolicy.allowedPaths.some(
      (entry) => entry.path === realpathSync("/")
    ),
    "expected unrestricted workspace policy root for default Codex runtime"
  );
});

await setupThrough(16);
test("agent config rejects forbidden shared-behavior keys in .oysterun.local", () => {
  let threw = false;
  try {
    resolveAgentRuntimeConfig(tempInvalidLocalDir);
  } catch (err) {
    threw = /Forbidden shared interface key/.test(err.message);
  }
  assert(threw, "expected forbidden .oysterun.local key to be rejected");
});

await setupThrough(17);
test("P57 Telegram config schema fails closed on invalid roots, keys, and types", () => {
  const cases = [
    {
      name: "shared private token",
      shared: { telegram: { bot_token: "secret" } },
      pattern: /Forbidden private telegram key/,
    },
    {
      name: "shared unknown key",
      shared: { telegram: { adapter: "mock" } },
      pattern: /Unsupported telegram key/,
    },
    {
      name: "shared invalid root",
      shared: { telegram: [] },
      pattern: /Invalid telegram object/,
    },
    {
      name: "shared invalid boolean",
      shared: { telegram: { enabled: "yes" } },
      pattern: /telegram\.enabled must be boolean/,
    },
    {
      name: "local shared enabled",
      local: { telegram: { enabled: true } },
      pattern: /Forbidden shared telegram key/,
    },
    {
      name: "local unknown key",
      local: { telegram: { mock_adapter: "mock" } },
      pattern: /Unsupported telegram key/,
    },
    {
      name: "local invalid token type",
      local: { telegram: { bot_token: 123 } },
      pattern: /telegram\.bot_token must be string/,
    },
    {
      name: "local invalid allowed users root",
      local: { telegram: { allowed_users: "." } },
      pattern: /telegram\.allowed_users must be a string array/,
    },
    {
      name: "local invalid allowed users entry",
      local: { telegram: { allowed_users: [" "] } },
      pattern: /telegram\.allowed_users\[0\] must be a non-empty string/,
    },
  ];

  for (const entry of cases) {
    const dir = mkdtempSync(join(tmpdir(), `oysterun-${entry.name.replaceAll(" ", "-")}-`));
    if (entry.shared) writeAgentSharedConfig(dir, entry.shared);
    if (entry.local) writeAgentLocalConfig(dir, entry.local);
    let threw = false;
    try {
      resolveAgentRuntimeConfig(dir);
    } catch (err) {
      threw = entry.pattern.test(err.message);
    }
    assert(threw, `expected ${entry.name} to fail closed`);
  }
});

test("P57 Telegram runtime bridge source preserves config split and keeps mock hidden by default", () => {
  const agentConfigSource = readFileSync(
    join(__dirname, "agent-config.mjs"),
    "utf-8"
  );
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const bridgeSource = readFileSync(join(__dirname, "telegram-bridge.mjs"), "utf-8");
  const adapterSource = readFileSync(join(__dirname, "telegram-adapter.mjs"), "utf-8");
  assert(
    agentConfigSource.includes("SHARED_TELEGRAM_KEYS") &&
      agentConfigSource.includes("LOCAL_TELEGRAM_KEYS") &&
      agentConfigSource.includes("delete sanitized.telegram.bot_token") &&
      agentConfigSource.includes("delete sanitized.telegram.allowed_users"),
    "agent-config must define split Telegram allowlists and redact local secrets"
  );
  assert(
    serverSource.includes("normalizeTelegramConfigPayload") &&
      serverSource.includes("telegram_send_tool_messages") &&
      serverSource.includes("telegram_allowed_users") &&
      serverSource.includes("createTelegramBridgeManager") &&
      serverSource.includes("writeHostUserMessageSemanticEvent") &&
      serverSource.includes("createTelegramMockAdapter") &&
      serverSource.includes("telegramMockRuntimeSessionIds") &&
      serverSource.includes("telegramMockDebugGateClosedAdapter") &&
      serverSource.includes("requireTelegramMockRuntimeDebugGate") &&
      serverSource.includes('path === "/debug/telegram-mock/bind"') &&
      serverSource.includes('path === "/debug/telegram-mock/update"') &&
      serverSource.includes('path === "/debug/telegram-mock/poll"') &&
      serverSource.includes('path === "/debug/telegram-mock/capture"') &&
      serverSource.includes('path === "/debug/telegram-mock/clear"') &&
      serverSource.includes("timeoutSeconds: 0") &&
      serverSource.includes(
        "slash_as_chat_when_routeSlashCommand_unbound"
      ),
    "server must contain Telegram config persistence normalization and Host-owned runtime bridge wiring"
  );
  assert(
      bridgeSource.includes("deliverMatrixUserEvent") &&
      bridgeSource.includes("readTranscriptMessagesAfter") &&
      bridgeSource.includes("primeUpdateOffset") &&
      bridgeSource.includes("agentFolderOwners") &&
      bridgeSource.includes("botIdentityOwners") &&
      bridgeSource.includes("reserveOwnershipClaim") &&
      !bridgeSource.includes("activeListenerForDifferentSession") &&
      bridgeSource.includes("disabledSessions") &&
      bridgeSource.includes("selectAdapter") &&
      bridgeSource.includes('state.adapterKind !== "mock"') &&
      bridgeSource.includes("telegram_listener_disabled") &&
      bridgeSource.includes("longPollTimeoutSeconds") &&
      bridgeSource.includes("noEchoEventIds") &&
      adapterSource.includes("TelegramBotApiAdapter") &&
      adapterSource.includes("TelegramMockAdapter") &&
      adapterSource.includes("DEFAULT_TELEGRAM_LONG_POLL_TIMEOUT_SECONDS"),
    "Telegram runtime source must expose Matrix-first delivery, committed transcript observation, scoped folder/bot ownership, long polling, backlog skip, no-echo, and real/mock adapter boundary"
  );
  for (const forbiddenRuntimeSource of [
    "grammy",
    "new Bot(",
    "createPollingRunnerOptions",
    "telegram-message-queue",
    "mock_adapter:",
  ]) {
    assert(
      !serverSource.includes(forbiddenRuntimeSource),
      `server must not add dependency-backed or persisted mock Telegram source: ${forbiddenRuntimeSource}`
    );
  }
});

await testAsync(
  "P57 Telegram bridge enforces group/allowed-user gates and suppresses no-echo/tool chatter by default",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    const binding = {
      host_session_id: "telegram-session-2",
      host_agent_id: "telegram-agent-2",
      matrix_room_id: "!telegram-session-2:oysterun.local",
      matrix_user_id: "@telegram-human-2:oysterun.local",
    };
    const session = {
      id: "telegram-session-2",
      agentId: "telegram-agent-2",
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: false,
        botToken: "p57-runtime-secret-token-2",
        allowedUsers: ["12345"],
      },
    };
    const committed = [];
    const transcriptMessages = [];
    const manager = createTelegramBridgeManager({
      adapter: mockTelegram,
      autoStartPolling: false,
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async () => ({
        messages: transcriptMessages.splice(0),
        sync: { next_after_seq: 4 },
      }),
      commitMatrixUserMessage: async ({ text }) => {
        committed.push(text);
        transcriptMessages.push(
          {
            seq: 1,
            matrix_event_id: "$telegram-echo",
            role: "user",
            text,
            semantic_type: "message.user",
          },
          {
            seq: 2,
            matrix_event_id: "$assistant-visible",
            role: "assistant",
            text: "assistant final",
            semantic_type: "message.assistant",
            lifecycle: "provider_response_committed",
            provider_completion_state: "pending_turn_completion",
            source_user_event_id: "$telegram-echo",
            provider_turn_id: "telegram-gate-turn",
          },
          {
            seq: 3,
            matrix_event_id: "$tool-hidden",
            role: "tool",
            text: "raw tool details",
            tool_summary: "tool summary",
            semantic_type: "tool.result",
            source_user_event_id: "$telegram-echo",
            provider_turn_id: "telegram-gate-turn",
          },
          {
            seq: 4,
            matrix_event_id: "$telegram-gate-completion",
            role: "control-status",
            text: "Provider turn completed.",
            semantic_type: "session_lifecycle",
            source_user_event_id: "$telegram-echo",
            provider_turn_id: "telegram-gate-turn",
            provider_completion_turn_id: "telegram-gate-turn",
            provider_completion_marker:
              "oysterun_provider_complete_message_notification_v1",
            provider_completion_state: "turn_completed",
            provider_completion_status: "completed",
            provider_completion_success: true,
          }
        );
        return {
          event_id: "$telegram-echo",
          txn_id: "telegram-txn-echo",
          matrix_user_id: binding.matrix_user_id,
        };
      },
      deliverMatrixUserEvent: async () => ({ delivered: true }),
    });

    await manager.ensureSession(session, "test_start");
    mockTelegram.queueMessage({
      updateId: 1,
      chatId: "telegram-group-1",
      chatType: "group",
      text: "group message without mention",
      fromId: "12345",
    });
    mockTelegram.queueMessage({
      updateId: 2,
      chatId: "telegram-group-1",
      chatType: "group",
      text: "@oysterun_test_bot accepted group message",
      fromId: "54321",
    });
    mockTelegram.queueMessage({
      updateId: 3,
      chatId: "telegram-group-1",
      chatType: "group",
      text: "@oysterun_test_bot accepted group message",
      fromId: "12345",
    });
    await manager.pollSession(session.id);

    assert(
      JSON.stringify(committed) === JSON.stringify(["accepted group message"]),
      `expected only addressed and authorized group text to commit, got ${JSON.stringify(
        committed
      )}`
    );
    const sent = mockTelegram.getSentMessages();
    const messageOperations = sent.filter(
      (entry) => entry.operation !== "sendChatAction"
    );
    const assistantMessages = messageOperations.filter(
      (entry) => entry.kind === "assistant_message"
    );
    assert(
      assistantMessages.length === 1 &&
        assistantMessages[0].text === "assistant final" &&
        !messageOperations.some((entry) =>
          String(entry.text || "").includes("raw tool details")
        ),
      `expected no-echo user row and tool chatter to be suppressed, got ${JSON.stringify(
        sent
      )}`
    );
    const compressedTool =
      telegramBridgeTestHooks.formatOutboundTranscriptMessage(
        {
          semantic_type: "tool.result",
          tool_summary: "compressed tool summary",
          text: "verbose tool payload",
        },
        true
      );
    assert(
      compressedTool?.text === "compressed tool summary" &&
        !compressedTool.text.includes("[tool]"),
      "Telegram tool forwarding must not expose isolated [tool] messages when send_tool_messages is enabled"
    );
  }
);

await testAsync(
  "P57PostFix1 Telegram tool messages default off unless explicitly enabled",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    const binding = {
      host_session_id: "telegram-p57pf1-default-off",
      host_agent_id: "telegram-p57pf1-default-off-agent",
      matrix_room_id: "!telegram-p57pf1-default-off:oysterun.local",
      matrix_user_id: "@telegram-p57pf1-default-off:oysterun.local",
    };
    const session = {
      id: "telegram-p57pf1-default-off",
      agentId: "telegram-p57pf1-default-off-agent",
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        botToken: "p57pf1-default-off-secret-token",
        allowedUsers: ["."],
      },
    };
    const manager = createTelegramBridgeManager({
      adapter: mockTelegram,
      autoStartPolling: false,
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async () => ({
        messages: [
          {
            seq: 1,
            matrix_event_id: "$telegram-p57pf1-default-user",
            role: "user",
            text: "default off",
            semantic_type: "message.user",
          },
          {
            seq: 2,
            matrix_event_id: "$default-off-tool",
            semantic_type: "tool.call",
            message_type: "tool",
            tool_name: "Read",
            tool_call_id: "tool-default-off",
            text: "raw tool call must not show",
          },
          {
            seq: 3,
            matrix_event_id: "$default-off-final",
            role: "assistant",
            semantic_type: "message.assistant",
            lifecycle: "provider_response_committed",
            provider_completion_state: "pending_turn_completion",
            source_user_event_id: "$telegram-p57pf1-default-user",
            provider_turn_id: "p57pf1-default-turn",
            text: "final only",
          },
          {
            seq: 4,
            matrix_event_id: "$default-off-completion",
            role: "control-status",
            semantic_type: "session_lifecycle",
            source_user_event_id: "$telegram-p57pf1-default-user",
            provider_turn_id: "p57pf1-default-turn",
            provider_completion_turn_id: "p57pf1-default-turn",
            provider_completion_marker:
              "oysterun_provider_complete_message_notification_v1",
            provider_completion_state: "turn_completed",
            provider_completion_status: "completed",
            provider_completion_success: true,
            text: "Provider turn completed.",
          },
        ],
        sync: { next_after_seq: 4 },
      }),
      commitMatrixUserMessage: async () => ({
        event_id: "$telegram-p57pf1-default-user",
        txn_id: "telegram-p57pf1-default-txn",
        matrix_user_id: binding.matrix_user_id,
      }),
      deliverMatrixUserEvent: async () => ({ delivered: true }),
    });

    await manager.ensureSession(session, "default_off_start");
    assert(
      manager.runtimeStatus(session.id).send_tool_messages === false,
      "runtime status must default Telegram tool messages off"
    );
    mockTelegram.queueMessage({
      updateId: 1,
      chatId: "telegram-p57pf1-default-chat",
      text: "default off",
      fromId: "owner",
    });
    await manager.pollSession(session.id, { timeoutSeconds: 0 });
    const operations = mockTelegram.getSentMessages();
    const messageOperations = operations.filter(
      (entry) => entry.operation !== "sendChatAction"
    );
    const assistantMessages = messageOperations.filter(
      (entry) => entry.kind === "assistant_message"
    );
    assert(
      assistantMessages.length === 1 &&
        assistantMessages[0].text === "final only" &&
        !messageOperations.some((entry) => entry.kind === "tool_overview"),
      `expected default-off Telegram output to suppress tool overview, got ${JSON.stringify(
        operations
      )}`
    );
  }
);

await setupThrough(19);
test("agent config rejects shared web root in .oysterun.local", () => {
  let threw = false;
  try {
    resolveAgentWebConfig(tempInvalidLocalWebDir);
  } catch (err) {
    threw = /Forbidden shared web key/.test(err.message);
  }
  assert(threw, "expected shared web root in .oysterun.local to be rejected");
});

test("migrateAgentFolder converts flat shared/local agent config files into the .oysterun directory layout", () => {
  const tempLegacyDir = mkdtempSync(
    join(tmpdir(), "oysterun-agent-config-migrate-flat-")
  );
  writeFileSync(
    join(tempLegacyDir, ".oysterun"),
    JSON.stringify(
      {
        interface: {
          provider: "codex",
          model: "gpt-5.4",
        },
        permissions: {
          allowed_paths: ["."],
        },
      },
      null,
      2
    )
  );
  writeFileSync(
    join(tempLegacyDir, ".oysterun.local"),
    JSON.stringify(
      {
        interface: {
          provider_profile: "personal",
        },
      },
      null,
      2
    )
  );

  const result = migrateAgentFolder(tempLegacyDir);
  const state = describeAgentConfigState(tempLegacyDir);
  const summary = summarizeAgentConfig(tempLegacyDir);

  assert(
    result.migratedSharedConfig === true,
    "expected shared config migration"
  );
  assert(
    result.migratedLocalConfig === true,
    "expected local config migration"
  );
  assert(
    state.hasLegacySharedConfig === false,
    "expected legacy shared file removed"
  );
  assert(
    state.hasLegacyLocalConfig === false,
    "expected legacy local file removed"
  );
  assert(state.hasConfigDir === true, "expected config dir to exist");
  assert(state.hasSharedConfig === true, "expected config.json to exist");
  assert(state.hasLocalConfig === true, "expected local.json to exist");
  assert(state.hasSiteDir === true, "expected site dir to exist");
  assert(
    summary.hasConfig === true,
    "expected runtime summary to see migrated shared config"
  );
  assert(
    summary.hasLocalConfig === true,
    "expected runtime summary to see migrated local config"
  );
});

test("migrateAgentFolder preserves local-only folders without inventing a shared config file", () => {
  const tempLocalOnlyDir = mkdtempSync(
    join(tmpdir(), "oysterun-agent-config-local-only-")
  );
  writeFileSync(
    join(tempLocalOnlyDir, ".oysterun.local"),
    JSON.stringify(
      {
        interface: {
          provider_profile: "private-only",
        },
      },
      null,
      2
    )
  );

  const result = migrateAgentFolder(tempLocalOnlyDir);
  const state = describeAgentConfigState(tempLocalOnlyDir);
  const summary = summarizeAgentConfig(tempLocalOnlyDir);

  assert(
    result.migratedSharedConfig === false,
    "did not expect shared config migration"
  );
  assert(
    result.migratedLocalConfig === true,
    "expected local config migration"
  );
  assert(state.hasConfigDir === true, "expected config dir to exist");
  assert(
    state.hasSharedConfig === false,
    "did not expect synthesized config.json"
  );
  assert(state.hasLocalConfig === true, "expected local.json to exist");
  assert(state.hasSiteDir === true, "expected site dir to exist");
  assert(
    summary.hasConfig === false,
    "expected no shared config in runtime summary"
  );
  assert(
    summary.hasLocalConfig === true,
    "expected migrated local config in runtime summary"
  );
});

test("runAgentConfigMigration discovers legacy agent folders across production and stack host roots", () => {
  const tempMigrationHome = mkdtempSync(
    join(tmpdir(), "oysterun-agent-config-home-")
  );
  const productionConfigDir = join(tempMigrationHome, ".oysterun");
  const stackConfigDir = join(
    tempMigrationHome,
    ".oysterun-stacks",
    "test1",
    "host"
  );
  const productionBrowseRoot = join(tempMigrationHome, "OysterAgents");
  const stackBrowseRoot = join(tempMigrationHome, "OysterAgents_test1");
  const productionAgentDir = join(productionBrowseRoot, "agent-prod");
  const stackAgentDir = join(stackBrowseRoot, "agent-stack");

  mkdirSync(productionConfigDir, { recursive: true });
  mkdirSync(stackConfigDir, { recursive: true });
  mkdirSync(productionAgentDir, { recursive: true });
  mkdirSync(stackAgentDir, { recursive: true });
  writeFileSync(
    join(productionConfigDir, "config.json"),
    JSON.stringify({}, null, 2)
  );
  writeFileSync(
    join(stackConfigDir, "config.json"),
    JSON.stringify({}, null, 2)
  );
  writeFileSync(
    join(productionAgentDir, ".oysterun"),
    JSON.stringify(
      {
        interface: {
          provider: "claude",
          model: "opus",
        },
      },
      null,
      2
    )
  );
  writeFileSync(
    join(stackAgentDir, ".oysterun.local"),
    JSON.stringify(
      {
        interface: {
          provider_profile: "stack-profile",
        },
      },
      null,
      2
    )
  );

  const discoveredConfigDirs = discoverHostConfigDirs({
    homePath: tempMigrationHome,
  });
  const discoveredAgentFolders = discoverAgentFoldersForMigration({
    homePath: tempMigrationHome,
  });
  const migration = runAgentConfigMigration({ homePath: tempMigrationHome });

  assert(
    discoveredConfigDirs.includes(productionConfigDir),
    "expected production config dir discovery"
  );
  assert(
    discoveredConfigDirs.includes(stackConfigDir),
    "expected stack config dir discovery"
  );
  assert(
    discoveredAgentFolders.includes(resolve(productionAgentDir)),
    "expected production agent discovery"
  );
  assert(
    discoveredAgentFolders.includes(resolve(stackAgentDir)),
    "expected stack agent discovery"
  );
  assert(
    migration.migratedFolders.some(
      (entry) => entry.folderPath === realpathSync(productionAgentDir)
    ),
    "expected production folder migration"
  );
  assert(
    migration.migratedFolders.some(
      (entry) => entry.folderPath === realpathSync(stackAgentDir)
    ),
    "expected stack folder migration"
  );
  assert(
    existsSync(join(productionAgentDir, ".oysterun", "config.json")),
    "expected migrated production config.json"
  );
  assert(
    existsSync(join(productionAgentDir, ".oysterun", "site")),
    "expected migrated production site dir"
  );
  assert(
    existsSync(join(stackAgentDir, ".oysterun", "local.json")),
    "expected migrated stack local.json"
  );
  assert(
    existsSync(join(stackAgentDir, ".oysterun", "site")),
    "expected migrated stack site dir"
  );
});

test("runAgentConfigMigration does not create config dirs for discovered folders with no agent config", () => {
  const tempMigrationHome = mkdtempSync(
    join(tmpdir(), "oysterun-agent-config-noop-home-")
  );
  const productionConfigDir = join(tempMigrationHome, ".oysterun");
  const productionBrowseRoot = join(tempMigrationHome, "OysterAgents");
  const plainAgentDir = join(productionBrowseRoot, "plain-agent");

  mkdirSync(productionConfigDir, { recursive: true });
  mkdirSync(plainAgentDir, { recursive: true });
  writeFileSync(
    join(productionConfigDir, "config.json"),
    JSON.stringify({}, null, 2)
  );
  const state = describeAgentConfigState(plainAgentDir);
  assert(
    shouldMigrateAgentFolderState(state) === false,
    "did not expect a plain folder to qualify for migration"
  );

  const migration = runAgentConfigMigration({ homePath: tempMigrationHome });
  assert(
    migration.migratedFolders.length === 0,
    "did not expect any folders to be migrated"
  );
  assert(
    !existsSync(join(plainAgentDir, ".oysterun")),
    "did not expect .oysterun directory to be created"
  );
});

test("workspace policy allows nested writes under the configured root", () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "oysterun-policy-write-"));
  const context = buildWorkspacePolicyContext({
    workspacePolicy: {
      mode: "allowlist",
      root: workspaceRoot,
      allowedPaths: [{ raw: ".", path: realpathSync(workspaceRoot) }],
    },
  });

  assert(
    isWritablePathAllowed(
      context,
      join(workspaceRoot, "nested", "deeper", "file.txt")
    ),
    "expected nested write to stay within the allowed root"
  );
  assert(
    !isWritablePathAllowed(
      context,
      join(dirname(workspaceRoot), "outside", "file.txt")
    ),
    "expected write outside the allowed root to be rejected"
  );

  rmSync(workspaceRoot, { recursive: true, force: true });
});

await setupThrough(20);
await testAsync("Claude ACP resume uses session/load instead of legacy resume flags", async () => {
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

  adapter.startSession({
    sessionId: "claude-resume-session",
    cwd: "/tmp",
    agentId: "claude-agent",
    resumeSessionId: "claude-parent-session",
  });

  assert(spawnCalls.length === 1, "expected one Claude process spawn");
  emitJsonLine(spawnCalls[0].proc, {
    jsonrpc: "2.0",
    id: 1,
    result: { capabilities: { loadSession: true } },
  });
  await waitForJsonRpcWrite(spawnCalls[0].proc, "session/load");
  const writtenMethods = spawnCalls[0].proc.stdin.writes.map((line) => JSON.parse(line).method);
  assert(
    writtenMethods.includes("session/load"),
    `expected session/load after initialize, got ${writtenMethods.join(",")}`
  );
  assert(
    !spawnCalls[0].args.includes("--resume") && !spawnCalls[0].args.includes("--fork-session"),
    "resume must be represented through ACP session/load, not legacy CLI flags"
  );
});

test("shouldAutoApproveControlRequest still gates agent files in default mode", () => {
  const fakeSession = {
    provider: "claude",
    cwd: "/tmp/project",
    permissionMode: "default",
    _permissionSuggestionState: { acceptEdits: false, addedDirectories: [] },
  };
  for (const filePath of ["/tmp/project/.claude/commands/say_hello.md", "/tmp/project/CLAUDE.md", "/tmp/project/AGENTS.md"]) {
    const result =
      ClaudeCodeSession.prototype.shouldAutoApproveControlRequest.call(
        fakeSession,
        { subtype: "can_use_tool", tool_name: "Read", input: { file_path: filePath } }
      );
    assert(result === null, `${filePath} must still be held in default mode`);
  }
});

test("shouldAutoApproveControlRequest does not auto-approve non-agent files in default mode", () => {
  const fakeSession = {
    provider: "claude",
    cwd: "/tmp/project",
    permissionMode: "default",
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
    result === null,
    "non-agent file should not be auto-approved in default mode"
  );
});

await testAsync(
  "Route C Matrix delivery supports debug fixture provider only under debug config",
  async () => {
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
    });
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-routec-debug-fixture-")
    );
    const hostSessionId = "routec-debug-fixture-session";
    const session = manager.start({
      agentId: "routec-debug-fixture-agent",
      cwd: tempRouteCDir,
      provider: "debug-fixture",
      sessionId: hostSessionId,
      model: "1s",
    });
    session.delayMs = 1;
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => {
      runtimeEvents.push(event);
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId: "@routec-debug-fixture:oysterun.local",
      matrixRoomId: "!routec-debug-fixture:oysterun.local",
      txnId: "routec-debug-fixture-txn",
      serverEventId: "$routec-debug-fixture-event",
      text: "6",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId: "@routec-debug-fixture:oysterun.local",
      matrixRoomId: "!routec-debug-fixture:oysterun.local",
      serverEventId: "$routec-debug-fixture-event",
      txnId: "routec-debug-fixture-txn",
      text: "6",
      nickname: "Host Owner",
    });

    assert(
      delivery.delivered === true,
      `expected debug fixture Route C delivery, got ${JSON.stringify(delivery)}`
    );
    assert(
      delivery.provider_id === "debug-fixture",
      `unexpected provider_id: ${delivery.provider_id}`
    );
    await waitForCondition("debug fixture Route C completed turn", () =>
      runtimeEvents.find(
        (event) =>
          event.provider === "debug-fixture" &&
          event.type === "turn.completed" &&
          event.status === "completed"
      )
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.provider === "debug-fixture" && event.type === "tool.call"
      ),
      "Route C debug fixture pattern should emit tool.call"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

await setupThrough(21);
test("Claude ACP session params carry workspace policy directories without CLI flags", () => {
  // P760: buildSessionParams resolves the folder for Claude's workspaceTrust, so it must exist.
  const acpCwd = mkdtempSync(join(tmpdir(), "oysterun-acp-"));
  const params = ClaudeCodeSession.prototype.buildSessionParams.call(
    {
      cwd: acpCwd,
      options: {
        workspacePolicy: {
          allowedPaths: [{ path: "/tmp/oysterun-acp-extra" }],
        },
      },
    }
  );
  assert(
    params.cwd === acpCwd,
    "expected cwd to remain in ACP session params"
  );
  assert(
    params.additionalDirectories.includes("/tmp/oysterun-acp-extra"),
    "expected workspace policy path to flow through ACP additionalDirectories"
  );
});

await testAsync("Claude ACP configured model is applied through config options", async () => {
  const requests = [];
  const fakeSession = {
    model: "claude-sonnet-4-20250514",
    providerSessionId: "claude-acp-session",
    configOptions: [{ id: "model", label: "Model" }],
    rpc: {
      request(method, params) {
        requests.push({ method, params });
        return Promise.resolve({});
      },
    },
    emit() {},
  };
  await ClaudeCodeSession.prototype.applyConfiguredModel.call(fakeSession);
  assert(
    requests.length === 1 && requests[0].method === "session/set_config_option",
    "expected model to be applied through ACP config option"
  );
  assert(
    requests[0].params.configId === "model" &&
      !Object.prototype.hasOwnProperty.call(requests[0].params, "configOptionId"),
    `expected ACP SDK configId request shape, got ${JSON.stringify(
      requests[0].params
    )}`
  );
  assert(
    requests[0].params.value === "claude-sonnet-4-20250514",
    "expected configured Claude model value"
  );
});

await testAsync("Claude ACP configured reasoning effort is applied through config options", async () => {
  const requests = [];
  const fakeSession = {
    reasoningEffort: "high",
    providerSessionId: "claude-acp-session",
    configOptions: [
      {
        id: "effort",
        label: "Effort",
        options: ["low", "medium", "high"],
      },
    ],
    rpc: {
      request(method, params) {
        requests.push({ method, params });
        return Promise.resolve({});
      },
    },
    emitRuntimeError() {},
  };
  const receipt =
    await ClaudeCodeSession.prototype.applyConfiguredReasoningEffort.call(
      fakeSession
    );
  assert(
    requests.length === 1 &&
      requests[0].method === "session/set_config_option" &&
      requests[0].params.configId === "effort" &&
      requests[0].params.value === "high",
    `expected exact ACP effort request, got ${JSON.stringify(requests)}`
  );
  assert(
    receipt.applied === true &&
      receipt.acknowledged === true &&
      receipt.applied_effort === "high",
    `expected acknowledged effort receipt, got ${JSON.stringify(receipt)}`
  );
});

await testAsync("Claude ACP maps canonical default model to ACP default config option", async () => {
  const requests = [];
  const notices = [];
  const fakeSession = {
    model: "opus",
    providerSessionId: "claude-acp-session",
    configOptions: [
      {
        id: "model",
        label: "Model",
        currentValue: "default",
        options: [
          { id: "default", label: "Default (recommended)", isDefault: true },
          { id: "sonnet", label: "Sonnet" },
          { id: "sonnet[1m]", label: "Sonnet (1M context)" },
        ],
      },
    ],
    rpc: {
      request(method, params) {
        requests.push({ method, params });
        return Promise.resolve({});
      },
    },
    emit(type, event) {
      if (type === "event") notices.push(event);
    },
  };
  await ClaudeCodeSession.prototype.applyConfiguredModel.call(fakeSession);
  assert(
    requests.length === 1 && requests[0].method === "session/set_config_option",
    "expected one model config request"
  );
  assert(
    requests[0].params.configId === "model" &&
      !Object.prototype.hasOwnProperty.call(requests[0].params, "configOptionId"),
    `expected ACP SDK configId request shape, got ${JSON.stringify(
      requests[0].params
    )}`
  );
  assert(
    requests[0].params.value === "default",
    `expected canonical opus to map to ACP default option, got ${requests[0].params.value}`
  );
  assert(
    notices.some(
      (event) =>
        event.subtype === "model_config_resolved" &&
        event.configOptionValue === "default" &&
        event.mapping === "canonical_model_alias"
    ),
    "expected diagnostic notice for the opus alias mapped to the ACP default option"
  );
});

await testAsync(
  "Claude ACP invalid params diagnostics include JSON-RPC method and request id",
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
    const events = [];
    const session = adapter.startSession({
      sessionId: "claude-acp-invalid-params-session",
      cwd: "/tmp",
      agentId: "claude-agent",
      model: "opus",
    });
    session.on("event", (event) => events.push(event));

    emitJsonLine(spawnCalls[0].proc, {
      jsonrpc: "2.0",
      id: 1,
      result: { capabilities: { loadSession: true } },
    });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    emitJsonLine(spawnCalls[0].proc, {
      jsonrpc: "2.0",
      id: 2,
      result: {
        sessionId: "claude-invalid-params-provider-session",
        configOptions: [
          {
            id: "model",
            label: "Model",
            currentValue: "default",
            options: [{ id: "default", label: "Default" }],
          },
        ],
      },
    });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));

    const setConfigRequest = spawnCalls[0].proc.stdin.writes
      .map((line) => JSON.parse(line))
      .find((entry) => entry.method === "session/set_config_option");
    assert(setConfigRequest, "expected model config request");
    assert(
      setConfigRequest.params.configId === "model" &&
        !Object.prototype.hasOwnProperty.call(
          setConfigRequest.params,
          "configOptionId"
        ),
      `expected SDK configId request shape, got ${JSON.stringify(
        setConfigRequest.params
      )}`
    );

    emitJsonLine(spawnCalls[0].proc, {
      jsonrpc: "2.0",
      id: setConfigRequest.id,
      error: {
        code: -32602,
        message: "Invalid params",
        data: { field: "configId" },
      },
    });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));

    const setModelError = events.find(
      (event) => event.type === "runtime.error" && event.context?.phase === "set_model"
    );
    assert(setModelError, "expected set_model runtime error");
    assert(
      setModelError.error?.rpc_method === "session/set_config_option" &&
        setModelError.error?.request_id === setConfigRequest.id,
      `expected method-aware error, got ${JSON.stringify(setModelError.error)}`
    );
    assert(
      setModelError.context?.rpc_method === "session/set_config_option" &&
        setModelError.context?.request_id === setConfigRequest.id &&
        setModelError.context?.configId === "model",
      `expected method-aware context, got ${JSON.stringify(setModelError.context)}`
    );
  }
);

await testAsync("Claude ACP reports unavailable configured model values before sending invalid config", async () => {
  const requests = [];
  const runtimeErrors = [];
  const fakeSession = {
    model: "haiku",
    providerSessionId: "claude-acp-session",
    configOptions: [
      {
        id: "model",
        label: "Model",
        options: [
          { id: "default", label: "Default (recommended)", isDefault: true },
          { id: "sonnet", label: "Sonnet" },
        ],
      },
    ],
    rpc: {
      request(method, params) {
        requests.push({ method, params });
        return Promise.resolve({});
      },
    },
    emitRuntimeError(error, context) {
      runtimeErrors.push({ error, context });
    },
  };
  let thrown = null;
  try {
    await ClaudeCodeSession.prototype.applyConfiguredModel.call(fakeSession);
  } catch (err) {
    thrown = err;
  }
  assert(
    thrown?.code === "claude_acp_model_config_value_unavailable",
    `expected unavailable model config error, got ${thrown?.code}`
  );
  assert(requests.length === 0, "must not send an invalid ACP model value");
  assert(
    runtimeErrors[0]?.context?.availableValues?.includes("sonnet"),
    "expected runtime diagnostic to include available ACP model values"
  );
});

await testAsync("Claude ACP reports unavailable model config without legacy CLI fallback", async () => {
  const notices = [];
  const fakeSession = {
    model: "claude-sonnet-4-20250514",
    providerSessionId: "claude-acp-session",
    configOptions: [],
    rpc: {
      request() {
        throw new Error("unexpected model config request");
      },
    },
    emit(type, event) {
      if (type === "event") notices.push(event);
    },
  };
  await ClaudeCodeSession.prototype.applyConfiguredModel.call(fakeSession);
  assert(
    notices.some((event) => event.subtype === "model_config_unavailable"),
    "expected visible notice when ACP model config is unavailable"
  );
});

await setupThrough(25);
await testAsync(
  "Session Setup transcript preview enforces default and max row bounds",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-preview-bounds-session",
      agentId: "routec-preview-bounds-agent",
      provider: "claude",
    });
    const { facade } = await createRouteCMatrixFacadeHarness({ binding });
    const humanActor = getRequiredRouteCActor(binding, "human");
    const assistantActor = getRequiredRouteCActor(binding, "assistant:claude");
    for (let index = 0; index < 55; index += 1) {
      const isUserRow = index % 2 === 0;
      await writeRouteCMatrixStorageMessage({
        binding,
        txnId: `routec-preview-bounds-${index}`,
        senderMatrixUserId: isUserRow
          ? humanActor.matrix_user_id
          : assistantActor.matrix_user_id,
        senderActorKey: isUserRow ? "human" : "assistant:claude",
        content: buildOysterunSemanticMatrixContent({
          semanticType: isUserRow ? "message.user" : "message.assistant",
          category: isUserRow ? "message.user" : "message.assistant",
          body: `bounded preview row ${index}`,
          correlation: {
            host_session_id: binding.host_session_id,
            matrix_room_id: binding.matrix_room_id,
          },
        }),
      });
    }
    clearRouteCMatrixReadAuthorityForTests();
    const defaultResponse = await routeCMatrixTranscriptPreviewRequest({
      facade,
      sessionId: binding.host_session_id,
      mode: "resume",
    });
    assert(
      defaultResponse.status === 200,
      `expected default preview 200, got ${defaultResponse.status}`
    );
    assert(
      defaultResponse.body.limit === 20,
      `expected default limit 20, got ${defaultResponse.body.limit}`
    );
    assert(
      defaultResponse.body.rows.length === 20,
      `expected 20 default rows, got ${defaultResponse.body.rows.length}`
    );

    const maxResponse = await routeCMatrixTranscriptPreviewRequest({
      facade,
      sessionId: binding.host_session_id,
      mode: "resume",
      limit: 99,
    });
    assert(
      maxResponse.status === 200,
      `expected max preview 200, got ${maxResponse.status}`
    );
    assert(
      maxResponse.body.limit === 50,
      `expected max limit 50, got ${maxResponse.body.limit}`
    );
    assert(
      maxResponse.body.rows.length === 50,
      `expected 50 max rows, got ${maxResponse.body.rows.length}`
    );
  }
);

await testAsync(
  "Route C Matrix media config advertises bounded Host-owned upload storage",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-media-config-session",
      agentId: "routec-media-config-agent",
    });
    const { facade, accessToken } = await createRouteCMatrixFacadeHarness({
      binding,
    });
    const response = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "GET",
      path: "/_matrix/media/v3/config",
    });
    assert(
      response.status === 200,
      `expected media config 200, got ${response.status}`
    );
    assert(
      Number.isInteger(response.body["m.upload.size"]) &&
        response.body["m.upload.size"] > 0,
      `expected bounded positive upload size, got ${response.body["m.upload.size"]}`
    );
    assert(
      response.body.media_upload_enabled === true,
      "expected Host-owned Matrix media upload to be enabled"
    );
    assert(
      response.body.routec_media_config_source ===
        "host_owned_routec_matrix_media_facade_storage",
      `unexpected media config source ${response.body.routec_media_config_source}`
    );
    assert(
      response.body.routec_host_owned_matrix_media_storage === true,
      "expected Host-owned Matrix media storage proof"
    );
    assert(
      response.body.media_wildcard_proxy === false &&
        response.body.synapse_proxy_attempted === false &&
        response.body.raw_synapse_token_exposed === false,
      "media config must not revive wildcard proxy or raw Synapse dependency"
    );
    assert(
      response.body.matrix_event_committed === false &&
        response.body.provider_delivery_attempted === false &&
        response.body.host_outbox_correlation_created === false &&
        response.body.cinny_timeline_row_created === false,
      "media config must advertise no upload send side effects"
    );
    assert(
      existsSync(getRouteCMatrixMediaIndexPath()),
      "media config should initialize Host-owned media index"
    );
  }
);

test("P63 APNs runtime observability is debug-gated and hidden from Host Preferences", () => {
  const configSource = readFileSync(join(__dirname, "config.mjs"), "utf8");
  const apnsDispatcherSource = readFileSync(
    join(__dirname, "apns-complete-message-dispatcher.mjs"),
    "utf8"
  );
  const mailDispatcherSource = readFileSync(
    join(__dirname, "mail-notification-dispatcher.mjs"),
    "utf8"
  );
  const routeCArtifactsSource = readFileSync(
    join(__dirname, "routec-artifacts.mjs"),
    "utf8"
  );
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  const hostPreferencesSource = readFileSync(
    join(__dirname, "../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"),
    "utf8"
  );

  assert(
    configSource.includes("debug_apns_runtime_observability_enabled: false") &&
      configSource.includes(
        "migratedCredentialConfig.debug_apns_runtime_observability_enabled"
      ),
    "P63 APNs runtime observability gate must default false and normalize from config"
  );
  assert(
    apnsDispatcherSource.includes(
      "export function isApnsRuntimeObservabilityEnabled"
    ) &&
      apnsDispatcherSource.includes(
        "config.debug_host_artifact_writes_enabled === true"
      ) &&
      apnsDispatcherSource.includes(
        "config.debug_apns_runtime_observability_enabled === true"
      ) &&
      apnsDispatcherSource.includes(
        "if (!isApnsRuntimeObservabilityEnabled(this.getHostConfig()))"
      ) &&
      apnsDispatcherSource.includes("apns-runtime-observability.jsonl") &&
      apnsDispatcherSource.includes("[apns-runtime]"),
    "P63 complete-message APNs runtime observability writes and logs must require both debug gates"
  );
  assert(
    !apnsDispatcherSource.includes("candidate_rejected"),
    "P63 expected APNs non-candidates must not write candidate_rejected JSONL/log noise"
  );
  assert(
    mailDispatcherSource.includes(
      'import { isApnsRuntimeObservabilityEnabled } from "./apns-complete-message-dispatcher.mjs"'
    ) &&
      mailDispatcherSource.includes(
        "if (!isApnsRuntimeObservabilityEnabled(this.getHostConfig()))"
      ) &&
      mailDispatcherSource.includes("notification_type: \"mail_item\"") &&
      mailDispatcherSource.includes("mail_id"),
    "P63 Mail APNs observability must share the debug gate while preserving Mail-specific records"
  );
  assert(
    apnsDispatcherSource.includes("dispatchCommittedMatrixEvent") &&
      apnsDispatcherSource.includes("dispatchCommittedProviderOutputMatrixEvent") &&
      apnsDispatcherSource.includes("pending_provider_turn_completion") &&
      apnsDispatcherSource.includes(
        "provider_turn_completed_without_notifiable_output_candidate"
      ) &&
      apnsDispatcherSource.includes("runtime_event_not_notification_truth") &&
      apnsDispatcherSource.includes("notificationReleased: true") &&
      apnsDispatcherSource.includes('"/api/notifications/candidates"') &&
      !apnsDispatcherSource.includes("ViaHostDirect"),
    "P63 must preserve product APNs dispatch, P40 release semantics, and runtime-event rejection"
  );
  assert(
    !serverSource.includes("debug_apns_runtime_observability_enabled") &&
      !hostPreferencesSource.includes("debug_apns_runtime_observability_enabled"),
    "Host Preferences product UI/API must not expose the P63 APNs runtime observability debug gate"
  );
  assert(
    !routeCArtifactsSource.includes("debug_apns_runtime_observability_enabled") &&
      routeCArtifactsSource.includes("debug_routec_runtime_proof_artifacts_enabled") &&
      routeCArtifactsSource.includes("debug_host_artifact_writes_enabled"),
    "P63 APNs observability must not alter the P61/P62 Route C artifact debug gates"
  );
});

await setupThrough(26);
test("P112 server source removes legacy transcript write path without destructive cleanup scope", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  for (const removedMarker of [
    "function appendTranscriptMessagesForSession",
    "function captureTranscriptPayload",
    "function persistTranscriptEventRow",
    "transcriptTurnState",
    "appendTurn(",
    "updateTranscriptMessageTurnId",
    "copyTranscript(",
    "getTranscriptPath(",
    "getTranscript(",
  ]) {
    assert(
      !serverSource.includes(removedMarker),
      `P112 server source must remove legacy transcript write marker ${removedMarker}`
    );
  }
  assert(
    serverSource.includes("transcript_db_fallback_used: false") &&
      serverSource.includes("matrix_commit_failure_unmasked: true"),
    "Matrix failure path must explicitly avoid transcript DB fallback"
  );
  const forbiddenMaintenanceMarkers = [
    ["destructive", "cleanup"].join("_"),
    ["destructive", "cleanup"].join("-"),
  ];
  assert(
    forbiddenMaintenanceMarkers.every(
      (marker) => !serverSource.toLowerCase().includes(marker)
    ),
    "P112 server source must not add destructive legacy transcript maintenance scope"
  );
});

await testAsync(
  "P39D Matrix semantic commit failure is not masked by legacy transcript DB fallback",
  async () => {
    const sessionId = "p39d-matrix-failure-nonfallback-session";
    const binding = ensureRouteCMatrixControlBinding({
      sessionId,
      agentId: "p39d-matrix-failure-agent",
      sessionName: "P39D Matrix failure nonfallback",
      provider: "claude",
    });
    const { facade } = await createRouteCMatrixFacadeHarness({
      binding,
      provider: "claude",
    });
    const beforeRecord = transcriptStore
      .getTranscriptStore()
      .getSessionRecord(sessionId);
    const beforeAttachments = transcriptStore
      .getTranscriptStore()
      .getAttachmentRecords(sessionId).length;
    const failure = await facade
      .writeProviderSemanticEventFromRuntime({
        event: {
          type: "message.assistant",
          provider: "claude",
          text: "this failed Matrix commit must not fall back to chat_messages",
          provider_turn_id: "p39d-matrix-failure-turn",
          routec_matrix_delivery: {
            host_session_id: binding.host_session_id,
            matrix_room_id: "!wrong-p39d-room:oysterun.local",
            source_user_event_id: "$p39d-matrix-failure-source",
            provider_id: "claude",
            provider_turn_id: "p39d-matrix-failure-turn",
            provider_runtime_event_index: 1,
          },
        },
      })
      .then(
        () => null,
        (err) => err
      );
    assert(failure, "expected Matrix semantic write to fail");
    assert(
      /room binding mismatch/.test(failure.message || String(failure)),
      `expected room binding mismatch, got ${failure.message || failure}`
    );
    const afterRecord = transcriptStore
      .getTranscriptStore()
      .getSessionRecord(sessionId);
    const afterAttachments = transcriptStore
      .getTranscriptStore()
      .getAttachmentRecords(sessionId).length;
    assert(
      (afterRecord?.message_count || 0) === (beforeRecord?.message_count || 0),
      "failed Matrix commit must not append legacy chat_messages fallback rows"
    );
    assert(
      Boolean(afterRecord) === Boolean(beforeRecord),
      "failed Matrix commit must not create a legacy chat_sessions fallback row"
    );
    assert(
      afterAttachments === beforeAttachments,
      "failed Matrix commit must not append legacy chat_attachments fallback rows"
    );
  }
);

// P455: the JSON delta replay with its stale-delta quarantine has no caller since the
// SQLite store; a legacy JSON store and its delta log now reach the SQLite migration.
// Each case uses its own folder, because the SQLite file is homeserver.sqlite beside
// the JSON store.
function writeLegacyMissingRoomStore(label) {
  const storagePath = join(tempConfigDir, `matrix-p455-${label}`, "homeserver.db");
  writeRouteCMatrixStorageFixtureStore({ storagePath, nextStreamSeq: 10, updatedAt: "2026-01-01T00:00:00.000Z" });
  writeRouteCMatrixStorageMissingRoomDelta({
    storagePath,
    recordedAt: "2026-01-02T00:00:00.000Z",
    nextStreamSeqBefore: 10,
    nextStreamSeqAfter: 12,
    roomId: `!oysterun-routec-${label}-missing-room:oysterun.local`,
  });
  const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
  return {
    storagePath,
    sqlitePath: join(dirname(storagePath), "homeserver.sqlite"),
    sources: () => [digest(storagePath), digest(`${storagePath}.delta.jsonl`)],
  };
}
// A failed migration latches a process-wide "storage unavailable" error (fail closed until
// a restart); each case clears that latch so later cases see healthy default storage.
const { resetRouteCMatrixSQLiteStartupErrorForTest } = await import("./routec-matrix-sqlite-store.mjs");
async function withLegacyMissingRoomStore(label, fn) {
  const legacy = writeLegacyMissingRoomStore(label);
  try {
    return await withRouteCMatrixStoragePath(legacy.storagePath, () => fn(legacy));
  } finally {
    resetRouteCMatrixSQLiteStartupErrorForTest();
  }
}
const missingRoomBinding = (label) => ({
  host_session_id: `${label}-session`,
  host_agent_id: "oysterun",
  matrix_room_id: `!oysterun-routec-${label}-session:oysterun.local`,
  matrix_user_id: `@oysterun-oysterun-${label}-session:oysterun.local`,
});

await testAsync(
  "Route C Matrix SQLite migration refuses a legacy delta that references a missing room and keeps its sources",
  async () => {
    let legacy = null;
    let before = null;
    await withLegacyMissingRoomStore("migration-missing-room", async (store) => {
      legacy = store;
      before = legacy.sources();
      const adapter = await importFreshRouteCMatrixStorageAdapter("sqliteMigrationMissingRoom");
      let failure = null;
      try {
        adapter.ensureRouteCMatrixRoomStorage({ binding: missingRoomBinding("migration-missing-room") });
      } catch (err) {
        failure = err;
      }
      assert(
        failure && /SQLite migration failed/.test(failure.message) &&
          /delta references missing room: !oysterun-routec-migration-missing-room-missing-room/.test(failure.message),
        `expected the migration to fail on the missing room, got ${failure?.message || failure}`
      );
    });
    assert(!existsSync(legacy.sqlitePath), "a failed migration must not leave a SQLite store");
    deepStrictEqual(legacy.sources(), before, "the legacy JSON store and delta log stay unchanged for repair");
    const proofs = readdirSync(dirname(legacy.sqlitePath)).filter((name) => /proof/.test(name));
    const failedProof = proofs
      .map((name) => JSON.parse(readFileSync(join(dirname(legacy.sqlitePath), name), "utf8")))
      .find((proof) => proof.status === "failed");
    assert(
      failedProof && /delta references missing room/.test(failedProof.error) && failedProof.source_delta?.exists === true,
      `expected a failed migration proof naming the delta, got ${JSON.stringify(proofs)}`
    );
  }
);

await testAsync(
  "Route C Matrix storage with an unmigratable legacy delta is not ready and every room write fails fast",
  async () => {
    await withLegacyMissingRoomStore("fresh-missing-room", async (legacy) => {
      const adapter = await importFreshRouteCMatrixStorageAdapter("freshMissingRoomFailFast");
      // The first write names the missing room; later writes stay closed until repair.
      for (const [attempt, expected] of [[1, /fresh-missing-room-missing-room/], [2, /Matrix conversation storage is unavailable/]]) {
        let failure = null;
        try {
          adapter.ensureRouteCMatrixRoomStorage({ binding: missingRoomBinding("fresh-missing-room") });
        } catch (err) {
          failure = err;
        }
        assert(
          failure && expected.test(failure.message),
          `attempt ${attempt}: expected the write to fail fast, got ${failure?.message || failure}`
        );
      }
      assert(!existsSync(legacy.sqlitePath), "no SQLite store is created while the delta cannot migrate");
      const health = adapter.checkRouteCMatrixStorageHealth();
      assert(
        health.status === "degraded" && health.storage_ready !== true &&
          health.code === "MATRIX_SQLITE_PROOF_INVALID",
        `expected storage health to stay degraded, got ${JSON.stringify(health)}`
      );
      assert(existsSync(`${legacy.storagePath}.delta.jsonl`), "the delta log stays for manual repair");
    });
  }
);

await testAsync(
  "Route C host-scoped bootstrap answers 503 M_UNAVAILABLE without throwing when Matrix storage cannot open",
  async () => {
    await withLegacyMissingRoomStore("bootstrap-missing-room", async () => {
      const facade = createRouteCMatrixFacade({
        sessionManager: {
          getSession: (sessionId) =>
            sessionId === "bootstrap-storage-error-session"
              ? {
                  id: sessionId,
                  agentId: "oysterun",
                  sessionName: "bootstrap storage error",
                  provider: "codex",
                  adapterId: "codex",
                }
              : null,
        },
      });
      const response = {};
      await facade.handleHostScopedCinnySessionBootstrap({
        req: { headers: { host: "routec.test" } },
        res: {},
        claims: { _dashboardAuth: true, user_id: "routec-boundary-test" },
        body: {
          route: "oysterun_host_scoped_cinny_session_bootstrap",
          session_route_source: "clean_session_path",
          session_id: "bootstrap-storage-error-session",
        },
        respond: (_res, status, body) => {
          response.status = status;
          response.body = body;
          return response;
        },
      });
      // P066 (3d1028e9d) answers with the Matrix M_UNAVAILABLE body and no session.
      assert(
        response.status === 503 &&
          response.body?.errcode === "M_UNAVAILABLE" &&
          response.body.error === "Matrix storage is unavailable" &&
          !JSON.stringify(response.body).includes("accessToken"),
        `expected Matrix storage bootstrap 503, got ${JSON.stringify(
          response
        )}`
      );
    });
  }
);

await testAsyncWithChatDiagnostics(
  "P145 Route C Matrix /sync uses configured idle timeout when current-since has no explicit timeout",
  async () => {
    resetRouteCMatrixSyncLongPollDiagnosticsForTest();
    hostConfig.writeConfig({
      routec_matrix_sync_idle_long_poll_timeout_ms: 25,
      routec_matrix_sync_active_coalesce_ms: 1000,
    });
    try {
      const binding = ensureRouteCMatrixControlBinding({
        sessionId: "routec-p145-idle-timeout-session",
        agentId: "routec-p145-idle-timeout-agent",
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
        req,
      });
      assert(
        (await routeCTestPromiseState(pendingSync, 10)) === "pending",
        "expected no-timeout current-since sync to use configured idle long poll"
      );
      const timedOutSync = await pendingSync;
      assert(
        timedOutSync.status === 200 &&
          timedOutSync.body.routec_sync_long_poll_proof?.reason === "timeout" &&
          timedOutSync.body.routec_sync_long_poll_proof?.timeout_ms === 25 &&
          timedOutSync.body.routec_sync_long_poll_proof
            ?.idle_long_poll_timeout_ms === 25,
        `expected configured idle timeout proof, got ${JSON.stringify(
          timedOutSync.body.routec_sync_long_poll_proof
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

await testAsync(
  "Route C Matrix storage batch commits individual events with bounded delta persistence",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-storage-batch-commit-session",
      agentId: "routec-storage-batch-commit-agent",
      provider: "debug-fixture",
    });
    const deltaPath = getRouteCMatrixStorageDeltaPath(
      getRouteCMatrixStoragePath()
    );
    const deltaBefore = existsSync(deltaPath)
      ? readFileSync(deltaPath, "utf8")
      : "";
    const deferredSideEffects = [];
    const batchProof = await runRouteCMatrixStorageWriteBatch(async () => {
      const firstEventId = await writeRouteCMatrixStorageMessage({
        binding,
        txnId: "routec-storage-batch-commit-first",
        content: buildRouteCMatrixSemanticSearchContent(
          "tool.output",
          "batched storage commit first raw event"
        ),
      });
      const secondEventId = await writeRouteCMatrixStorageMessage({
        binding,
        txnId: "routec-storage-batch-commit-second",
        content: buildRouteCMatrixSemanticSearchContent(
          "tool.output",
          "batched storage commit second raw event"
        ),
      });
      const deferred = deferRouteCMatrixStorageBatchSideEffect(async () => {
        const firstPersisted = await readRouteCMatrixStorageEvent({
          binding,
          eventId: firstEventId,
        });
        const secondPersisted = await readRouteCMatrixStorageEvent({
          binding,
          eventId: secondEventId,
        });
        deferredSideEffects.push({
          firstEventPersisted: firstPersisted.event_id === firstEventId,
          secondEventPersisted: secondPersisted.event_id === secondEventId,
        });
      });
      assert(deferred === true, "expected batch side effect to be deferred");
      return { firstEventId, secondEventId };
    });

    assert(
      batchProof.routec_matrix_storage_batch_commit === true &&
        batchProof.mutation_count === 2 &&
        batchProof.committed_prefix_count === 2 &&
        batchProof.durable_write_count === 2 &&
        batchProof.per_event_full_store_write_eliminated === true,
      `expected two Matrix mutations committed in order as a prefix (P066), got ${JSON.stringify(
        batchProof
      )}`
    );
    assert(
      batchProof.delta_persistence_used === false &&
        batchProof.json_delta_write_used === false &&
        batchProof.full_store_json_stringify_per_batch_eliminated === true &&
        batchProof.full_store_snapshot_write_used !== true,
      `expected SQLite commits with no JSON delta or full-store write (P066), got ${JSON.stringify(
        batchProof
      )}`
    );
    assert(
      batchProof.next_stream_seq_after - batchProof.next_stream_seq_before ===
        2,
      "expected batch commit to preserve one stream sequence per raw Matrix event"
    );
    const firstEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: batchProof.result.firstEventId,
    });
    const secondEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: batchProof.result.secondEventId,
    });
    assert(
      firstEvent.event_id !== secondEvent.event_id &&
        firstEvent.unsigned.transaction_id ===
          "routec-storage-batch-commit-first" &&
        secondEvent.unsigned.transaction_id ===
          "routec-storage-batch-commit-second",
      "batched Matrix storage must preserve individual event ids and transaction identities"
    );
    const replayAdapter = await import(
      `./routec-matrix-storage-adapter.mjs?deltaReplay=${Date.now()}`
    );
    const replayPath = `/_matrix/client/v3/rooms/${encodeURIComponent(
      binding.matrix_room_id
    )}/event/${encodeURIComponent(batchProof.result.firstEventId)}`;
    const replayEvent = await replayAdapter.handleRouteCMatrixStorageRequest({
      req: { method: "GET" },
      path: replayPath,
      url: new URL(`http://routec.test${replayPath}`),
      body: null,
      binding,
    });
    assert(
      replayEvent.status === 200 &&
        replayEvent.body.event_id === batchProof.result.firstEventId,
      "fresh adapter read must merge Matrix delta records into event visibility"
    );
    const syncEvents = await readRouteCMatrixStorageTimeline({
      binding,
      limit: 10,
    });
    assert(
      syncEvents.some(
        (event) => event.event_id === batchProof.result.firstEventId
      ) &&
        syncEvents.some(
          (event) => event.event_id === batchProof.result.secondEventId
        ),
      "Matrix /sync visibility must include individual delta-persisted events"
    );
    const messagesPath = `/_matrix/client/v3/rooms/${encodeURIComponent(
      binding.matrix_room_id
    )}/messages`;
    const messagesUrl = new URL(`http://routec.test${messagesPath}`);
    messagesUrl.searchParams.set("dir", "b");
    messagesUrl.searchParams.set("limit", "10");
    const messages = await replayAdapter.handleRouteCMatrixStorageRequest({
      req: { method: "GET" },
      path: messagesPath,
      url: messagesUrl,
      body: null,
      binding,
    });
    assert(
      messages.status === 200 &&
        messages.body.chunk.some(
          (event) => event.event_id === batchProof.result.secondEventId
        ),
      "Matrix /messages visibility must include delta-persisted events"
    );
    const search = await routeCMatrixBodyKeywordSearch({
      binding,
      searchTerm: "batched storage commit second raw event",
      limit: 5,
    });
    assert(
      search.status === 200 &&
        search.body.search_categories.room_events.results.some(
          (entry) => entry.result.event_id === batchProof.result.secondEventId
        ),
      "Matrix search visibility must include delta-persisted event bodies"
    );
    assert(
      deferredSideEffects.length === 1 &&
        deferredSideEffects[0].firstEventPersisted === true &&
        deferredSideEffects[0].secondEventPersisted === true,
      "deferred Matrix batch side effects must run after durable store flush"
    );
  }
);

await testAsync(
  "Route C Matrix storage commits actor-resolved senders and fails closed on mismatches",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-multi-actor-storage-session",
      agentId: "routec-multi-actor-agent",
      provider: "claude",
    });
    const registry = getRouteCMatrixActorRegistry(binding);
    const humanActor = getRouteCMatrixActorByKey(binding, "human");
    const assistantActor = getRouteCMatrixActorByKey(
      binding,
      "assistant:claude"
    );
    const hostActor = getRouteCMatrixActorByKey(binding, "host");
    assert(
      humanActor?.matrix_user_id === binding.matrix_user_id,
      "expected human actor to match binding user"
    );
    assert(assistantActor?.matrix_user_id, "expected provider assistant actor");
    assert(hostActor?.matrix_user_id, "expected Host actor");
    assert(
      registry.semantic_role_is_sender === false,
      "semantic role must not be sender truth"
    );
    const syncResponse = await handleRouteCMatrixStorageRequest({
      req: { method: "GET" },
      path: "/_matrix/client/v3/sync",
      url: new URL("http://routec.test/_matrix/client/v3/sync"),
      body: null,
      binding,
    });
    assert(
      syncResponse.status === 200,
      `expected sync status 200, got ${syncResponse.status}`
    );
    const syncRoom = syncResponse.body.rooms.join[binding.matrix_room_id];
    const roomNameState = syncRoom.state.events.find(
      (event) => event.type === "m.room.name"
    );
    assert(
      roomNameState?.content?.name === binding.host_session_id,
      "expected Host session name state fallback"
    );
    const memberEvents = syncRoom.state.events.filter(
      (event) => event.type === "m.room.member"
    );
    assert(
      memberEvents.length === registry.actors.length,
      "expected one membership event per actor"
    );
    const memberStateKeys = new Set(
      memberEvents.map((event) => event.state_key)
    );
    assert(
      memberStateKeys.has(humanActor.matrix_user_id),
      "expected human actor membership"
    );
    assert(
      memberStateKeys.has(assistantActor.matrix_user_id),
      "expected assistant actor membership"
    );
    assert(
      memberStateKeys.has(hostActor.matrix_user_id),
      "expected Host actor membership"
    );
    assert(
      memberEvents.find(
        (event) => event.state_key === humanActor.matrix_user_id
      )?.content?.displayname === "Host Owner",
      "expected human actor membership display name to be Host Owner"
    );

    const humanEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-multi-actor-human",
      content: { msgtype: "m.text", body: "human sender stays facade bound" },
    });
    const humanEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: humanEventId,
    });
    assert(
      humanEvent.sender === humanActor.matrix_user_id,
      "expected default send to use human actor"
    );
    assert(
      humanEvent.unsigned.routec_matrix_actor_key === "human",
      "expected human actor proof"
    );

    const assistantEventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "routec-multi-actor-assistant",
      senderMatrixUserId: assistantActor.matrix_user_id,
      senderActorKey: assistantActor.actor_key,
      content: buildRouteCMatrixSemanticSearchContent(
        "message.assistant",
        "assistant sender body"
      ),
    });
    const assistantEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: assistantEventId,
    });
    assert(
      assistantEvent.sender === assistantActor.matrix_user_id,
      `expected assistant sender ${assistantActor.matrix_user_id}, got ${assistantEvent.sender}`
    );
    assert(
      assistantEvent.content[TEST_OYSTERUN_SEMANTIC_NAMESPACE].semantic_type ===
        "message.assistant",
      "expected semantic assistant metadata to remain content metadata"
    );
    assert(
      assistantEvent.unsigned.routec_matrix_actor_key ===
        assistantActor.actor_key,
      "expected assistant actor key proof"
    );

    const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
    const blockedPath = `/_matrix/client/v3/rooms/${encodedRoomId}/send/m.room.message/routec-multi-actor-blocked`;
    const blockedTokenSend = await handleRouteCMatrixStorageRequest({
      req: { method: "PUT" },
      path: blockedPath,
      url: new URL(`http://routec.test${blockedPath}`),
      body: buildRouteCMatrixSemanticSearchContent(
        "message.assistant",
        "blocked browser sender"
      ),
      binding,
      tokenRecord: {
        host_session_id: binding.host_session_id,
        host_agent_id: binding.host_agent_id,
        matrix_room_id: binding.matrix_room_id,
        matrix_user_id: binding.matrix_user_id,
        routec_matrix_actor_registry: binding.routec_matrix_actor_registry,
      },
      senderMatrixUserId: assistantActor.matrix_user_id,
      senderActorKey: assistantActor.actor_key,
    });
    assert(
      blockedTokenSend.status === 400,
      `expected browser token sender mismatch 400, got ${blockedTokenSend.status}`
    );
    assert(
      /non-human actor/.test(blockedTokenSend.body.error),
      `expected non-human actor rejection, got ${blockedTokenSend.body.error}`
    );

    const mismatchedSender = await handleRouteCMatrixStorageRequest({
      req: { method: "PUT" },
      path: blockedPath.replace(
        "routec-multi-actor-blocked",
        "routec-multi-actor-mismatch"
      ),
      url: new URL("http://routec.test/"),
      body: buildRouteCMatrixSemanticSearchContent(
        "message.assistant",
        "mismatched actor key"
      ),
      binding,
      senderMatrixUserId: assistantActor.matrix_user_id,
      senderActorKey: hostActor.actor_key,
    });
    assert(
      mismatchedSender.status === 400,
      `expected actor key mismatch 400, got ${mismatchedSender.status}`
    );
    assert(
      /actor key/.test(mismatchedSender.body.error),
      `expected actor key mismatch rejection, got ${mismatchedSender.body.error}`
    );
  }
);

await setupThrough(27);
await testAsync(
  "dashboard sessions default to no automatic ttl expiry",
  async () => {
    const originalTtl =
      hostConfig.readConfig().debug_dashboard_session_ttl_hours;
    try {
      hostConfig.writeDebugConfig({ debug_dashboard_session_ttl_hours: -1 });
      const issuedAtMs = Date.UTC(2026, 3, 1, 0, 0, 0);
      const token = await withMockedDateNowAsync(issuedAtMs, async () =>
        createDashboardToken(routeTestServer.baseURL)
      );

      const farFutureResponse = await withMockedDateNowAsync(
        issuedAtMs + 365 * 24 * 60 * 60 * 1000,
        async () =>
          fetchDashboardJson(routeTestServer.baseURL, "/providers", token)
      );
      assert(
        farFutureResponse.status === 200,
        `expected 200 for never-expiring session, got ${farFutureResponse.status}`
      );
    } finally {
      hostConfig.writeDebugConfig({
        debug_dashboard_session_ttl_hours: originalTtl,
      });
    }
  }
);

await testAsync(
  "dev/file html previews use default browse root for sibling assets",
  async () => {
    const htmlFilePath = join(routeNestedHtmlDir, "index.html");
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
      response.body.asset_root_path === realpathSync(routeDefaultBrowseRoot),
      `expected nested html asset root ${realpathSync(
        routeDefaultBrowseRoot
      )}, got ${response.body.asset_root_path}`
    );
    assert(
      response.body.asset_relative_path === "tutorial/index.html",
      `expected nested html asset relative path tutorial/index.html, got ${response.body.asset_relative_path}`
    );

    const cssResponse = await fetchDevFsAuthAsset(routeTestServer.baseURL, {
      authToken: routeTestToken,
      rootPath: response.body.asset_root_path,
      relativePath: "assets/site.css",
    });
    assert(
      cssResponse.status === 200,
      `expected sibling css asset 200, got ${cssResponse.status}`
    );
    assert(
      cssResponse.contentType === "text/css; charset=utf-8",
      `unexpected css content type ${cssResponse.contentType}`
    );
    assert(
      cssResponse.buffer.toString("utf-8").includes("rgb(4, 5, 6)"),
      "expected sibling css content through html preview asset root"
    );
  }
);

await testAsync(
  "dev/file html previews use static site root outside default browse root",
  async () => {
    const htmlFilePath = join(routeExternalTutorialDir, "index.html");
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
      response.body.asset_root_path === realpathSync(routeExternalStaticSiteRoot),
      `expected external static site asset root ${realpathSync(
        routeExternalStaticSiteRoot
      )}, got ${response.body.asset_root_path}`
    );
    assert(
      response.body.asset_relative_path === "tutorial/index.html",
      `expected external static site relative path tutorial/index.html, got ${response.body.asset_relative_path}`
    );

    const cssResponse = await fetchDevFsAuthAsset(routeTestServer.baseURL, {
      authToken: routeTestToken,
      rootPath: response.body.asset_root_path,
      relativePath: "assets/site.css",
    });
    assert(
      cssResponse.status === 200,
      `expected external static site css asset 200, got ${cssResponse.status}`
    );
    assert(
      cssResponse.contentType === "text/css; charset=utf-8",
      `unexpected external static site css content type ${cssResponse.contentType}`
    );
    assert(
      cssResponse.buffer.toString("utf-8").includes("rgb(7, 8, 9)"),
      "expected external static site css content through html preview asset root"
    );
  }
);

await testAsync(
  "dev/file classifies browser-renderable image previews",
  async () => {
    const imageFilePath = join(routeDefaultBrowseRoot, "preview.png");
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
      "expected image preview to disable text"
    );
    assert(
      response.body.asset_root_path === realpathSync(routeDefaultBrowseRoot),
      `expected image asset root ${realpathSync(routeDefaultBrowseRoot)}, got ${
        response.body.asset_root_path
      }`
    );
    assert(
      response.body.asset_relative_path === "preview.png",
      `expected image asset relative path preview.png, got ${response.body.asset_relative_path}`
    );
    assert(
      response.body.content === "",
      `expected empty content for image preview, got ${response.body.content}`
    );
  }
);

await testAsync(
  "browser handoff creates a scoped site session and opens owner-only websites",
  async () => {
    const response = await postDashboardJson(
      routeTestServer.baseURL,
      "/api/browser/handoff",
      routeTestToken,
      { target: "/sites/route-agent-a/" }
    );
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      typeof response.body?.launch_url === "string" &&
        response.body.launch_url.startsWith(`${routeTestServer.siteURL}/browser-handoff/`),
      `unexpected launch_url ${response.body?.launch_url}`
    );
    assert(
      response.body.target_path === "/sites/route-agent-a/",
      `unexpected target_path ${response.body?.target_path}`
    );
    assert(
      !Number.isNaN(Date.parse(response.body.expires_at)),
      `unexpected expires_at ${response.body.expires_at}`
    );

    const launchResponse = await fetch(
      response.body.launch_url,
      {
        redirect: "manual",
      }
    );
    assert(
      launchResponse.status === 302,
      `expected 302, got ${launchResponse.status}`
    );
    assert(
      launchResponse.headers.get("location") === "/sites/route-agent-a/",
      `unexpected launch redirect ${launchResponse.headers.get("location")}`
    );
    const setCookie = launchResponse.headers.get("set-cookie") || "";
    assert(
      setCookie.includes("oysterun_deliverable_token="),
      `missing handoff cookie ${setCookie}`
    );
    assert(
      setCookie.includes("Path=/sites/route-agent-a/"),
      `unexpected handoff cookie path ${setCookie}`
    );
    const cookie = setCookie.split(";")[0];

    const htmlResponse = await fetchSiteAsset(routeTestServer.siteURL, {
      agentId: "route-agent-a",
      cookie,
    });
    assert(
      htmlResponse.status === 200,
      `expected 200, got ${htmlResponse.status}`
    );
    assert(
      htmlResponse.text.includes("Owner Site"),
      "expected owner-only site html after handoff"
    );

    const markdownHandoffResponse = await postDashboardJson(
      routeTestServer.baseURL,
      "/api/browser/handoff",
      routeTestToken,
      { target: "/sites/route-agent-a/docs/site-markdown.md" }
    );
    assert(
      markdownHandoffResponse.status === 200,
      `expected markdown handoff 200, got ${markdownHandoffResponse.status}: ${JSON.stringify(
        markdownHandoffResponse.body
      )}`
    );
    assert(
      markdownHandoffResponse.body.target_path ===
        "/sites/route-agent-a/docs/site-markdown.md",
      `unexpected markdown target_path ${markdownHandoffResponse.body.target_path}`
    );
  }
);

// P689: a #fragment on the website link survives the handoff, in the API
// target_path and in the 302 Location, including the folder slash redirects.
await testAsync(
  "browser handoff keeps the link #fragment",
  async () => {
    for (const [target, expected] of [
      [
        "/sites/route-agent-a/docs/site-markdown.md#sec2",
        "/sites/route-agent-a/docs/site-markdown.md#sec2",
      ],
      ["/sites/route-agent-a/docs#sec2", "/sites/route-agent-a/docs/#sec2"],
      ["/sites/route-agent-a#sec2", "/sites/route-agent-a/#sec2"],
      ["/sites/route-agent-a/?view=1#sec2", "/sites/route-agent-a/?view=1#sec2"],
    ]) {
      const response = await postDashboardJson(
        routeTestServer.baseURL,
        "/api/browser/handoff",
        routeTestToken,
        { target }
      );
      assert(
        response.status === 200,
        `expected 200 for ${target}, got ${response.status}: ${JSON.stringify(
          response.body
        )}`
      );
      assert(
        response.body.target_path === expected,
        `unexpected target_path for ${target}: ${response.body.target_path}`
      );
      const launchResponse = await fetch(
        response.body.launch_url,
        { redirect: "manual" }
      );
      assert(
        launchResponse.status === 302,
        `expected 302 for ${target}, got ${launchResponse.status}`
      );
      assert(
        launchResponse.headers.get("location") === expected,
        `unexpected launch redirect for ${target}: ${launchResponse.headers.get(
          "location"
        )}`
      );
    }
  }
);

// P690 (Owner 2026-11-27 B, A; Q1 A; Q2 B): every website address the Host cannot open shows one plain page with
// the reason; "Did you mean …?" only when the address without trailing Markdown symbols opens for this visitor.
await testAsync(
  "website error page: reasons, status codes and the suggestion for this visitor",
  async () => {
    const publicRoot = join(routeDefaultBrowseRoot, "route-agent-b", "web_output");
    writeFileSync(join(publicRoot, "a_b.html"), "<!doctype html><h1>a_b</h1>");
    const get = async (path, headers = {}) => {
      const response = await fetch(`${routeTestServer.siteURL}${path}`, { headers, redirect: "manual" });
      const text = await response.text();
      const suggestion = /Did you mean <a href="([^"]+)">/.exec(text)?.[1] ?? null;
      return {
        status: response.status,
        location: response.headers.get("location"),
        type: response.headers.get("content-type") || "",
        text,
        reason: /<meta name="oysterun-website-error" content="([^"]+)">/.exec(text)?.[1] ?? null,
        suggestion: suggestion && suggestion.replace(/&amp;/g, "&"),
      };
    };
    // P744: on the websites address the Owner is signed in to a website by the handoff (a Bearer counts nowhere).
    const owner = { Authorization: `Bearer ${routeTestToken}` };
    const ownerSignIn = async (agentId) => {
      const handoff = await postDashboardJson(routeTestServer.baseURL, "/api/browser/handoff", routeTestToken, { target: `/sites/${agentId}/` });
      const launch = await fetch(handoff.body.launch_url, { redirect: "manual" });
      return { Cookie: (launch.headers.get("set-cookie") || "").split(";")[0] };
    };
    const expectPage = (r, status, reason, suggestion, label) => {
      assert(r.status === status, `${label}: expected ${status}, got ${r.status} ${r.text.slice(0, 200)}`);
      assert(r.type.startsWith("text/html"), `${label}: html page, got ${r.type}`);
      assert(r.reason === reason, `${label}: reason ${r.reason}`);
      assert(r.text.includes("This website or page cannot be opened"), `${label}: title`);
      assert(r.text.includes("such as extra symbols like <code>**</code> at the end"), `${label}: Agent link hint`);
      assert(r.text.includes(`Reason: <code>${reason}</code>`), `${label}: reason code`);
      assert(r.suggestion === suggestion, `${label}: suggestion ${r.suggestion}`);
      assert(!r.location && !/http-equiv="refresh"/i.test(r.text), `${label}: never a redirect`);
    };
    for (const headers of [{}, owner]) {
      const who = headers.Authorization ? "owner" : "guest";
      expectPage(await get("/sites/route-agent-website-disabled/index.html", headers), 404, "website_disabled", null, `${who} disabled`);
      expectPage(await get("/sites/route-agent-nope/page.html", headers), 404, "unknown_project", null, `${who} unknown`);
      expectPage(await get("/sites/route-agent-missing/page.html", headers), 404, "website_not_configured", null, `${who} no folder`);
      expectPage(await get("/sites/route-agent-b/nothere.html", headers), 404, "page_not_found", null, `${who} missing page`);
      for (const tail of ["**", "_", "~", "%60", "*_~"]) {
        expectPage(await get(`/sites/route-agent-b/nested/page.html${tail}`, headers), 404, "page_not_found", "/sites/route-agent-b/nested/page.html", `${who} public ${tail}`);
      }
      expectPage(await get("/sites/route-agent-b/**", headers), 404, "page_not_found", "/sites/route-agent-b/", `${who} public folder **`);
      expectPage(await get("/sites/route-agent-b**", headers), 404, "unknown_project", "/sites/route-agent-b/", `${who} project **`);
      // P690 + P630 (Manager decision): stray symbols after a project name never open the project, although
      // P630 matches project names by their lowercase slug.
      for (const tail of ["*", "~", "%60", "_", "*_~"]) {
        expectPage(await get(`/sites/route-agent-b${tail}`, headers), 404, "unknown_project", "/sites/route-agent-b/", `${who} project ${tail}`);
      }
      expectPage(await get("/sites/route-agent-b/a_b.html_", headers), 404, "page_not_found", "/sites/route-agent-b/a_b.html", `${who} inner _ kept`);
      expectPage(await get("/sites/route-agent-b/a_", headers), 404, "page_not_found", null, `${who} no page without the symbol`);
      expectPage(await get("/sites/route-agent-password-missing-hash/index.html", headers), 503, "password_not_configured", null, `${who} no password`);
    }
    // owner_only and password websites: a guest gets today's answer and learns nothing about the page (Q2 B).
    const guestOwnerOnly = await get("/sites/route-agent-a/index.html**");
    assert(guestOwnerOnly.status === 401 && guestOwnerOnly.text === "Owner login required", `guest owner_only ${guestOwnerOnly.status} ${guestOwnerOnly.text}`);
    expectPage(await get("/sites/route-agent-a/index.html**", await ownerSignIn("route-agent-a")), 404, "page_not_found", "/sites/route-agent-a/index.html", "owner owner_only");
    const guestOwnerProject = await get("/sites/route-agent-a**");
    expectPage(guestOwnerProject, 404, "unknown_project", null, "guest owner_only project **");
    expectPage(await get("/sites/route-agent-a**", await ownerSignIn("route-agent-a")), 404, "unknown_project", "/sites/route-agent-a/", "owner owner_only project **");
    const guestPassword = await get("/sites/route-agent-c/secret/inside.html**");
    assert(guestPassword.status === 401 && guestPassword.text === "Website password required", `guest password ${guestPassword.status} ${guestPassword.text}`);
    expectPage(await get("/sites/route-agent-c/secret/inside.html**", await ownerSignIn("route-agent-c")), 404, "page_not_found", "/sites/route-agent-c/secret/inside.html", "owner password");
    const auth = await fetchSiteAsset(routeTestServer.siteURL, {
      agentId: "route-agent-c",
      relativePath: "__auth",
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password: TEST_DASHBOARD_PASSWORD, next: "/sites/route-agent-c/" }).toString(),
    });
    const visitorCookie = (auth.setCookie || "").split(";")[0];
    assert(visitorCookie.includes("="), `password visitor cookie ${auth.status}`);
    expectPage(await get("/sites/route-agent-c/secret/inside.html**", { Cookie: visitorCookie }), 404, "page_not_found", "/sites/route-agent-c/secret/inside.html", "password visitor after the password");
    // P690 + P630: a password website's project name with stray symbols: the guest gets the explanation page with no
    // suggestion (not the password page of the project); the Owner and a signed-in visitor get the suggestion.
    expectPage(await get("/sites/route-agent-c**"), 404, "unknown_project", null, "guest password project **");
    expectPage(await get("/sites/route-agent-c**", await ownerSignIn("route-agent-c")), 404, "unknown_project", "/sites/route-agent-c/", "owner password project **");
    expectPage(await get("/sites/route-agent-c**", { Cookie: visitorCookie }), 404, "unknown_project", "/sites/route-agent-c/", "password visitor project **");
    // The requested address is shown escaped.
    const hostile = await get("/sites/route-agent-b/%3Cscript%3Ealert(1)%3C%2Fscript%3E.html");
    assert(hostile.status === 404 && !hostile.text.includes("<script>alert(1)"), "address is escaped");
    // A normal page is unchanged.
    const ok = await get("/sites/route-agent-b/nested/page.html");
    assert(ok.status === 200 && ok.text.includes("Nested Public Page"), `normal page ${ok.status}`);
  }
);

// P690 Q1 A: the App's website view asks for a handoff first; an address that cannot be opened still gets one, so the
// frame shows the same page, signed in to the project the suggestion points to.
await testAsync(
  "browser handoff opens the website error page for an address that cannot be opened",
  async () => {
    const launch = async (target) => {
      const response = await postDashboardJson(routeTestServer.baseURL, "/api/browser/handoff", routeTestToken, { target });
      return response;
    };
    for (const [target, agentCookie] of [
      ["/sites/route-agent-a/index.html**#sec2", "Path=/sites/route-agent-a/"],
      ["/sites/route-agent-b/nothere.html", "Path=/sites/route-agent-b/"],
      ["/sites/route-agent-nope/page.html", null],
    ]) {
      const response = await launch(target);
      assert(response.status === 200, `${target}: ${response.status} ${JSON.stringify(response.body)}`);
      assert(response.body.target_path === target, `${target}: target_path ${response.body.target_path}`);
      const redirect = await fetch(response.body.launch_url, { redirect: "manual" });
      assert(redirect.status === 302 && redirect.headers.get("location") === target, `${target}: ${redirect.status} ${redirect.headers.get("location")}`);
      const cookie = redirect.headers.get("set-cookie") || "";
      if (agentCookie) {
        assert(cookie.includes(agentCookie), `${target}: signed in to the suggested project: ${cookie}`);
        const page = await fetch(`${routeTestServer.siteURL}${target.split("#")[0]}`, { headers: { Cookie: cookie.split(";")[0] }, redirect: "manual" });
        const text = await page.text();
        assert(page.status === 404 && text.includes("This website or page cannot be opened"), `${target}: error page in the frame`);
        if (target.includes("**")) assert(text.includes('Did you mean <a href="/sites/route-agent-a/index.html">'), `${target}: suggestion with the handoff sign-in`);
      } else {
        assert(!cookie, `${target}: no project, no sign-in`);
      }
    }
    // A file the Host serves but that is not a page is still refused, as before.
    const css = await launch("/sites/route-agent-b/assets/site.css");
    assert(css.status === 400, `stylesheet still refused: ${css.status}`);
  }
);

// P630: an Agent ID with capitals or underscores names the Browser Root project with the same slug; the website
// answers for that project and its address uses the slug.
await testAsync(
  "P630 website commands accept an Agent ID that differs from the project id only by case or underscores",
  async () => {
    for (const agentId of ["Route_Agent_B", "ROUTE-AGENT-B", "route-agent-b"]) {
      const status = await fetchDashboardJson(
        routeTestServer.baseURL,
        `/website/status?agent_id=${encodeURIComponent(agentId)}`,
        routeTestToken
      );
      assert(status.status === 200, `${agentId}: status ${status.status} ${JSON.stringify(status.body)}`);
      assert(status.body.website?.entry_path === "/sites/route-agent-b/", `${agentId}: ${JSON.stringify(status.body.website)}`);
      assert(status.body.website?.available === true, `${agentId}: available`);
      const access = await fetchDashboardJson(
        routeTestServer.baseURL,
        `/website/access?agent_id=${encodeURIComponent(agentId)}`,
        routeTestToken
      );
      assert(access.status === 200 && access.body.access === "public", `${agentId}: access ${access.status} ${JSON.stringify(access.body)}`);
      const validate = await postDashboardJson(routeTestServer.baseURL, "/website/validate", routeTestToken, {
        agent_id: agentId,
        agent_folder: routeAgentFolderB,
      });
      assert(validate.status === 200, `${agentId}: validate with its folder ${validate.status} ${JSON.stringify(validate.body)}`);
    }
    const other = await postDashboardJson(routeTestServer.baseURL, "/website/validate", routeTestToken, {
      agent_id: "Route_Agent_A",
      agent_folder: routeAgentFolderB,
    });
    assert(other.status !== 200, "another project's folder is still refused");
    const unknown = await fetchDashboardJson(routeTestServer.baseURL, "/website/status?agent_id=Route_Agent_Nope", routeTestToken);
    assert(unknown.status !== 200 || unknown.body.website?.available !== true, "an unknown project is still unknown");
  }
);

await testAsync(
  "browser handoff rejects external and unsupported Host targets",
  async () => {
    const externalResponse = await postDashboardJson(
      routeTestServer.baseURL,
      "/api/browser/handoff",
      routeTestToken,
      { target: "https://example.com" }
    );
    assert(
      externalResponse.status === 400,
      `expected 400, got ${externalResponse.status}`
    );
    assert(
      externalResponse.body?.error ===
        "Browser handoff target must be a Host-relative path",
      `unexpected external target error ${externalResponse.body?.error}`
    );

    const hostResponse = await postDashboardJson(
      routeTestServer.baseURL,
      "/api/browser/handoff",
      routeTestToken,
      { target: "/app" }
    );
    assert(
      hostResponse.status === 400,
      `expected 400, got ${hostResponse.status}`
    );
    assert(
      hostResponse.body?.error ===
        "Browser handoff target must start with /sites/",
      `unexpected unsupported target error ${hostResponse.body?.error}`
    );

    const deliverablesResponse = await postDashboardJson(
      routeTestServer.baseURL,
      "/api/browser/handoff",
      routeTestToken,
      { target: "/deliverables/route-agent-b/" }
    );
    assert(
      deliverablesResponse.status === 400,
      `expected 400, got ${deliverablesResponse.status}`
    );
    assert(
      deliverablesResponse.body?.error ===
        "Browser handoff target must start with /sites/",
      `unexpected deliverables target error ${deliverablesResponse.body?.error}`
    );

    const assetResponse = await postDashboardJson(
      routeTestServer.baseURL,
      "/api/browser/handoff",
      routeTestToken,
      { target: "/sites/route-agent-b/assets/site.css" }
    );
    assert(
      assetResponse.status === 400,
      `expected 400, got ${assetResponse.status}`
    );
    assert(
      assetResponse.body?.error ===
        "Browser handoff target must resolve to a browser-displayable document",
      `unexpected asset target error ${assetResponse.body?.error}`
    );
  }
);

await testAsync(
  "dev/preferences reports the product default browse root from config",
  async () => {
    hostConfig.writeConfig({
      default_browse_path: null,
      claude_command: null,
      codex_command: null,
    });
    const response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
      },
    });
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      body.default_browse_path === realpathSync(expectedImplicitBrowseRoot),
      `expected product default_browse_path, got ${body.default_browse_path}`
    );
    assert(
      body.resolved_default_browse_path ===
        realpathSync(expectedImplicitBrowseRoot),
      "expected resolved browse root to use the product default"
    );
    assert(
      body.home_path === realpathSync(tempHomeDir),
      "expected home_path to use HOME"
    );
    for (const retired of ["connection_mode", "public_base_url", "direct_host_url", "active_direct_host_url"]) {
      assert(
        !Object.prototype.hasOwnProperty.call(body, retired),
        `P296 retired ${retired} must not be reported by dev/preferences`
      );
    }
    assert(
      body.display_name === expectedDefaultHostDisplayName,
      `expected computed display_name in preferences payload, got ${body.display_name}`
    );
    assert(
      body.claude_command === null,
      `expected null claude_command, got ${body.claude_command}`
    );
    assert(
      body.codex_command === null,
      `expected null codex_command, got ${body.codex_command}`
    );
    assert(
      body.notification_sound_web_enabled === true,
      "expected web notification sound preference in preferences payload"
    );
    assert(
      body.notification_sound_app_enabled === true,
      "expected app notification sound preference in preferences payload"
    );
    assert(
      !Object.prototype.hasOwnProperty.call(body, "dashboard_user"),
      "dashboard_user must not be exposed in dev/preferences"
    );
    assert(
      !Object.prototype.hasOwnProperty.call(body, "dashboard_password_hash"),
      "dashboard_password_hash must not be exposed in dev/preferences"
    );
    assert(
      body.local_url === `http://localhost:${routeTestPort}`,
      `unexpected local_url: ${body.local_url}`
    );
    assert(
      body.config_path === hostConfigPath,
      `expected active config path ${hostConfigPath}, got ${body.config_path}`
    );
    assert(
      body.config_source === "OYSTERUN_CONFIG_DIR",
      `expected OYSTERUN_CONFIG_DIR source, got ${body.config_source}`
    );
    assert(
      JSON.stringify(body.default_shared_allowed_paths) ===
        JSON.stringify(["/"]),
      `expected canonical default shared allowed paths, got ${JSON.stringify(
        body.default_shared_allowed_paths
      )}`
    );
    assert(
      body.session_defaults.default_provider === "claude",
      "expected session defaults in preferences payload"
    );
    assert(
      body.session_defaults.interface_type === "coding",
      "expected interface_type in preferences payload"
    );
    assert(
      body.session_defaults.claude.model === null &&
        body.session_defaults.claude.model_selection_source === "user",
      "preferences must report no invented Claude model (P370 requirement 1)"
    );
    assert(
      body.session_defaults.claude.permission_mode === "bypassPermissions",
      `expected canonical Claude permission default, got ${body.session_defaults.claude.permission_mode}`
    );
    assert(
      body.session_defaults.claude.allow_dangerously_skip_permissions === false,
      "expected canonical Claude allow_dangerously_skip_permissions default in preferences payload"
    );
    assert(
      body.session_defaults.claude.dangerous_mode === false,
      "expected canonical Claude dangerous_mode default in preferences payload"
    );
    assert(
      body.session_defaults.claude.image_input_enabled === true,
      "expected canonical Claude image input default in preferences payload"
    );
    assert(
      body.session_defaults.codex.approval_policy === "never",
      `expected canonical Codex approval default, got ${body.session_defaults.codex.approval_policy}`
    );
    assert(
      body.session_defaults.codex.sandbox_mode === "danger-full-access",
      `expected canonical Codex sandbox default, got ${body.session_defaults.codex.sandbox_mode}`
    );
    assert(
      body.session_defaults.codex.dangerous_mode === false,
      "expected canonical Codex dangerous_mode default in preferences payload"
    );
    assert(body.error === null, `expected null error, got ${body.error}`);
  }
);

await testAsync(
  "/providers exposes params-backed Codex catalog while preserving payload compatibility",
  () => withRestoredProviderModelParams(async () => {
    providerModelParams.writeProviderModelParams({
      provider_models: {
        codex: {
          source: "codex_app_server_model_list",
          models: [
            {
              id: "gpt-provider-param",
              label: "Provider Param",
              reasoning_effort_options: ["high", "xhigh"],
              default_reasoning_effort: "xhigh",
            },
            {
              id: "gpt-provider-hidden",
              hidden: true,
              reasoning_effort_options: ["high"],
            },
          ],
        },
      },
      provider_runtime: {
        codex: {
          command_available: true,
          configured_command_source: "config",
          probe_status: "success",
        },
      },
    });
    hostConfig.writeConfig({
      claude_command: "claude",
      codex_command: "missing-codex",
      // The intent a bare command name implies; an earlier test leaves "auto" stored.
      provider_command_intent: { claude: "auto", codex: "manual" },
    });
    const response = await fetch(`${routeTestServer.baseURL}/providers`, {
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
      },
    });
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    const codexProvider = body.providers.find(
      (provider) => provider.id === "codex"
    );
    assert(
      JSON.stringify(codexProvider?.model_options) ===
        JSON.stringify(["gpt-provider-param", "gpt-provider-hidden"]),
      `unexpected params-backed /providers model_options: ${JSON.stringify(
        codexProvider?.model_options
      )}`
    );
    assert(
      codexProvider?.models.find((entry) => entry.id === "gpt-provider-hidden")
        ?.hidden === true,
      "/providers should preserve hidden params model metadata"
    );
    assert(
      codexProvider?.models.find((entry) => entry.id === "gpt-provider-param")
        ?.default_reasoning_effort === "max",
      "/providers should expose product max for native xhigh"
    );
    assert(
      codexProvider?.default_model === codexProvider?.model_options?.[0] &&
        codexProvider?.default_model_available === true,
      "/providers must report the catalog default when the saved model left the catalog (P370 requirement 3)"
    );
    assert(
      codexProvider?.model_catalog_status?.source ===
        "codex_app_server_model_list",
      `unexpected params catalog source: ${codexProvider?.model_catalog_status?.source}`
    );
    assert(
      codexProvider?.command_available === false,
      "command availability must still come from config/PATH, not params"
    );
  })
);

await testAsync(
  "/providers exposes params-backed Claude ACP runtime status without broadening provider list",
  () => withRestoredProviderModelParams(async () => {
    providerModelParams.writeProviderModelParams({
      provider_models: {
        claude: {
          source: "claude_acp_config_options",
          models: [
            {
              id: "claude-acp-runtime-model",
              label: "Claude ACP Runtime Model",
              reasoning_effort_options: ["high"],
            },
          ],
        },
      },
      provider_runtime: {
        claude: {
          runner_available: true,
          runner_source: "managed_host_dependency",
          runner_package: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE,
          runner_version: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
          claude_cli_available: true,
          auth_compatibility_source: "claude_cli",
          acp_config_discovery_supported: true,
          config_options_count: 1,
          probe_status: "success",
        },
      },
    });
    hostConfig.writeConfig({
      claude_command: "claude",
      codex_command: "codex",
    });
    const response = await fetch(`${routeTestServer.baseURL}/providers`, {
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
      },
    });
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      JSON.stringify(body.providers.map((provider) => provider.id)) ===
        JSON.stringify(["claude", "codex", "xai", "agy", "opencode"]),
      `/providers should keep the product provider list Claude/Codex/Grok/Antigravity/OpenCode only, got ${JSON.stringify(
        body.providers.map((provider) => provider.id)
      )}`
    );
    const claudeProvider = body.providers.find(
      (provider) => provider.id === "claude"
    );
    assert(
      claudeProvider?.model_catalog_status?.source ===
        "claude_acp_config_options" &&
        claudeProvider.model_options.includes("claude-acp-runtime-model"),
      `expected Claude params-backed ACP model catalog, got ${JSON.stringify(
        claudeProvider
      )}`
    );
    assert(
      claudeProvider?.provider_runtime_status?.runner_package ===
        claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE &&
        claudeProvider.provider_runtime_status.runner_version ===
          claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION &&
        claudeProvider.provider_runtime_status.auth_compatibility_source ===
          "claude_cli" &&
        claudeProvider.provider_runtime_status.probe_status === "success",
      `expected sanitized Claude ACP runtime status, got ${JSON.stringify(
        claudeProvider?.provider_runtime_status
      )}`
    );
    assert(
      !JSON.stringify(claudeProvider.provider_runtime_status).includes(
        "runner_path"
      ) &&
        !JSON.stringify(claudeProvider.provider_runtime_status).includes(
          "resolved_command"
        ),
      "Claude ACP runtime status must not expose command paths"
    );
  })
);

await testAsync(
  "dashboard live session provider surfaces serialize Fake with Host config",
  async () => {
    hostConfig.writeConfig({
      debug_fixture_provider_enabled: true,
      claude_command: "missing-claude",
      codex_command: "missing-codex",
      // The intent a bare command name implies; an earlier test leaves "auto" stored.
      provider_command_intent: { claude: "manual", codex: "manual" },
    });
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
              provider: "debug-fixture",
              model: "1s",
              permission_mode: "default",
            })
          ),
        }
      );
      const started = await startResponse.json();
      assert(
        startResponse.status === 200,
        `expected debug fixture session/start 200, got ${startResponse.status}: ${JSON.stringify(started)}`
      );
      startedSessionId = started.session_id;
      assert(
        started.provider_info?.id === "debug-fixture",
        `expected start provider_info debug-fixture, got ${JSON.stringify(started.provider_info)}`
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
        statusResponse.status === 200,
        `expected debug fixture session/status 200, got ${statusResponse.status}: ${JSON.stringify(statusBody)}`
      );
      assert(
        statusBody.provider_info?.id === "debug-fixture",
        `expected status provider_info debug-fixture, got ${JSON.stringify(statusBody.provider_info)}`
      );

      const catalogResponse = await fetch(
        `${routeTestServer.baseURL}/agents/catalog`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const catalogBody = await catalogResponse.json();
      assert(
        catalogResponse.status === 200,
        `expected agents/catalog 200 with active debug fixture session, got ${catalogResponse.status}: ${JSON.stringify(catalogBody)}`
      );
      const liveCatalogEntry = catalogBody.agents.find(
        (entry) =>
          entry.agent_id === "route-agent-a" &&
          entry.active === true &&
          entry.provider === "debug-fixture"
      );
      assert(
        liveCatalogEntry?.provider_info?.id === "debug-fixture",
        `expected active catalog provider_info debug-fixture, got ${JSON.stringify(liveCatalogEntry)}`
      );
    } finally {
      if (startedSessionId) {
        ensureRouteCMatrixControlBinding({
          sessionId: startedSessionId,
          agentId: "route-agent-a",
          provider: "debug-fixture",
        });
        const stopResponse = await fetch(`${routeTestServer.baseURL}/session/stop`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: startedSessionId, force: true }),
        });
        const stopBody = await stopResponse.json().catch(() => ({}));
        assert(
          stopResponse.status === 200,
          `expected debug fixture session/stop 200, got ${stopResponse.status}: ${JSON.stringify(stopBody)}`
        );
      }
      hostConfig.writeConfig({ debug_fixture_provider_enabled: false });
    }
  }
);

await setupThrough(28);
await testAsync(
  "agents/catalog exposes the stack default browse root when no explicit default browse path is saved",
  async () => {
    hostConfig.writeConfig({ default_browse_path: null });
    const response = await fetch(`${routeTestServer.baseURL}/agents/catalog`, {
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
      },
    });
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      body.roots.default === realpathSync(expectedImplicitBrowseRoot),
      "expected catalog roots.default to use the stack default"
    );
    assert(
      body.roots.home === realpathSync(tempHomeDir),
      "expected catalog roots.home to remain HOME"
    );
  }
);

await setupThrough(29);
await testAsync(
  "GET /app injects canonical Host session defaults into the dashboard HTML",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/app`);
    const html = await response.text();
    const expectedPayload = JSON.stringify(
      hostConfig.getDefaultSessionDefaults()
    );
    const expectedAllowedPathsPayload = JSON.stringify(
      hostConfig.getDefaultSharedAllowedPaths()
    );
    const expectedHostTimezonePayload = JSON.stringify(getHostSystemTimezone());
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      !html.includes("__HOST_DEFAULT_SESSION_DEFAULTS_JSON__"),
      "expected dashboard defaults placeholder to be replaced"
    );
    assert(
      !html.includes("__HOST_DEFAULT_SHARED_ALLOWED_PATHS_JSON__"),
      "expected shared allowed paths placeholder to be replaced"
    );
    assert(
      !html.includes("__HOST_SYSTEM_TIMEZONE_JSON__"),
      "expected host timezone placeholder to be replaced"
    );
    assert(
      !html.includes("__HOST_ROUTEC_AUTH_LOSS_DIAGNOSTICS_ENABLED_JSON__"),
      "expected Route C auth-loss diagnostics placeholder to be replaced"
    );
    assert(
      extractDashboardJsonScript(html, "host-default-session-defaults-json") ===
        expectedPayload,
      "expected dashboard HTML to include the canonical injected Host defaults"
    );
    assert(
      extractDashboardJsonScript(
        html,
        "host-default-shared-allowed-paths-json"
      ) === expectedAllowedPathsPayload,
      "expected dashboard HTML to include the canonical injected shared allowed paths"
    );
    assert(
      extractDashboardJsonScript(html, "host-system-timezone-json") ===
        expectedHostTimezonePayload,
      "expected dashboard HTML to include the canonical injected Host timezone"
    );
  }
);

await testAsync(
  "P296 dev/preferences rejects retired Direct Host URL settings without mutating config",
  async () => {
    const before = readFileSync(hostConfig.getConfigPath());
    for (const body of [
      { direct_host_url: "https://demo.oysterun.test:3333" },
      { public_base_url: "https://demo.oysterun.test:3333" },
      { direct_host_url: "not-a-url" },
      { direct_host_url: null, display_name: "must-not-save" },
    ]) {
      const response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const payload = await response.json();
      assert(
        response.status === 400 &&
          payload.code === "host_direct_url_retired" &&
          payload.config_mutated === false,
        `expected retired Direct URL rejection, got ${response.status}: ${JSON.stringify(payload)}`
      );
    }
    assert(
      Buffer.compare(before, readFileSync(hostConfig.getConfigPath())) === 0,
      "retired Direct URL requests must not mutate config.json"
    );
  }
);

await testAsync(
  "dev/preferences saves notification sound preferences",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        notification_sound_web_enabled: false,
        notification_sound_app_enabled: false,
      }),
    });
    const body = await response.json();
    assert(
      response.status === 200,
      `expected 200, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      body.preferences.notification_sound_web_enabled === false,
      "expected saved web notification sound preference"
    );
    assert(
      body.preferences.notification_sound_app_enabled === false,
      "expected saved app notification sound preference"
    );
    const saved = hostConfig.readConfig();
    assert(
      saved.notification_sound_web_enabled === false,
      "expected config.json to persist web notification sound preference"
    );
    assert(
      saved.notification_sound_app_enabled === false,
      "expected config.json to persist app notification sound preference"
    );
  }
);

await testAsync(
  "dev/preferences saves display_name and resets blank input back to the computed default",
  async () => {
    const customNameResponse = await fetch(
      `${routeTestServer.baseURL}/dev/preferences`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          display_name: "oysterun-lab-host",
        }),
      }
    );
    const customNameBody = await customNameResponse.json();
    assert(
      customNameResponse.status === 200,
      `expected 200, got ${customNameResponse.status}: ${JSON.stringify(
        customNameBody
      )}`
    );
    assert(
      customNameBody.preferences.display_name === "oysterun-lab-host",
      "expected saved display_name in preferences payload"
    );
    assert(
      hostConfig.readConfig().display_name === "oysterun-lab-host",
      "expected config.json to persist display_name"
    );

    const resetNameResponse = await fetch(
      `${routeTestServer.baseURL}/dev/preferences`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          display_name: "",
        }),
      }
    );
    const resetNameBody = await resetNameResponse.json();
    assert(
      resetNameResponse.status === 200,
      `expected 200, got ${resetNameResponse.status}: ${JSON.stringify(
        resetNameBody
      )}`
    );
    assert(
      resetNameBody.preferences.display_name === expectedDefaultHostDisplayName,
      "expected blank display_name to reset to the computed default"
    );
    assert(
      hostConfig.readConfig().display_name === expectedDefaultHostDisplayName,
      "expected config.json to persist the computed default after reset"
    );
  }
);

await testAsync(
  "dev/preferences saves bare provider command names with trim-or-null normalization",
  async () => {
    const saveResponse = await fetch(
      `${routeTestServer.baseURL}/dev/preferences`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          claude_command: "  claude  ",
          codex_command: "   ",
        }),
      }
    );
    const saveBody = await saveResponse.json();
    assert(
      saveResponse.status === 200,
      `expected 200, got ${saveResponse.status}: ${JSON.stringify(saveBody)}`
    );
    assert(
      saveBody.preferences.claude_command === "claude",
      "expected trimmed claude_command in preferences payload"
    );
    assert(
      saveBody.preferences.codex_command === null,
      "expected blank codex_command to normalize to null"
    );
    const saved = hostConfig.readConfig();
    assert(
      saved.claude_command === "claude",
      "expected config.json to persist trimmed claude_command"
    );
    assert(
      saved.codex_command === null,
      "expected config.json to persist null codex_command"
    );
    assert(
      saved.provider_command_intent?.claude === "manual",
      "expected non-empty Claude preference to persist manual intent"
    );
    assert(
      saved.provider_command_intent?.codex === "auto",
      "a blank Codex preference must return command discovery to auto (P085)"
    );
  }
);

await testAsync(
  "dev/preferences saves a valid default browse path and agents/catalog exposes roots.default",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        default_browse_path: routeDefaultBrowseRoot,
      }),
    });
    const body = await response.json();
    assert(
      response.status === 200,
      `expected 200, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      body.status === "updated",
      `expected updated status, got ${body.status}`
    );
    assert(
      body.preferences.default_browse_path ===
        realpathSync(routeDefaultBrowseRoot),
      "expected saved default browse path"
    );
    assert(
      body.preferences.resolved_default_browse_path ===
        realpathSync(routeDefaultBrowseRoot),
      "expected resolved default browse path"
    );
    assert(
      hostConfig.readConfig()["default_browse_path"] ===
        realpathSync(routeDefaultBrowseRoot),
      "expected config.json to persist default_browse_path"
    );

    const catalogResponse = await fetch(
      `${routeTestServer.baseURL}/agents/catalog`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const catalogBody = await catalogResponse.json();
    assert(
      catalogResponse.status === 200,
      `expected 200, got ${catalogResponse.status}`
    );
    assert(
      catalogBody.roots.default === realpathSync(routeDefaultBrowseRoot),
      "expected roots.default from catalog"
    );
    assert(
      catalogBody.roots.home === realpathSync(tempHomeDir),
      "expected roots.home from catalog"
    );
    assert(
      !("projects" in catalogBody.roots),
      "catalog roots should not expose a legacy projects key"
    );
  }
);

await testAsync(
  "dev/preferences coerces unsupported host-default interface types back to coding",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session_defaults: {
          default_provider: "codex",
          interface_type: "mamarun",
          claude: {
            model: "haiku",
            permission_mode: "bypassPermissions",
          },
          codex: {
            model: "gpt-5-codex",
            approval_policy: "never",
            sandbox_mode: "read-only",
          },
        },
      }),
    });
    const body = await response.json();
    assert(
      response.status === 200,
      `expected 200, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      body.preferences.session_defaults.default_provider === "codex",
      "expected updated default provider"
    );
    assert(
      body.preferences.session_defaults.interface_type === "coding",
      "expected unsupported interface type to coerce to coding"
    );
    assert(
      body.preferences.session_defaults.claude.model === "haiku",
      "expected updated Claude model"
    );
    assert(
      body.preferences.session_defaults.codex.approval_policy === "never",
      "expected updated Codex approval"
    );
    assert(
      body.preferences.session_defaults.codex.sandbox_mode === "danger-full-access",
      "P300 ordinary mode keeps the fixed Codex sandbox over a requested value"
    );

    const saved = hostConfig.readConfig();
    assert(
      saved.session_defaults.default_provider === "codex",
      "expected config.json to persist default provider"
    );
    assert(
      saved.session_defaults.interface_type === "coding",
      "expected config.json to persist coerced interface type"
    );
    assert(
      saved.session_defaults.claude.permission_mode === "bypassPermissions",
      "expected config.json to persist locked default Claude permission"
    );
    assert(
      saved.session_defaults.codex.sandbox_mode === "danger-full-access",
      "P300 ordinary mode reads the fixed Codex sandbox"
    );

    hostConfig.writeConfig({
      session_defaults: {
        default_provider: "claude",
        interface_type: "coding",
        claude: {
          model: "opus",
          permission_mode: "plan",
        },
        codex: {
          model: "gpt-5-codex",
          approval_policy: "never",
          sandbox_mode: "workspace-write",
        },
      },
    });
  }
);

await testAsync(
  "P71 Host Preferences persist Session Creation Defaults except Website Access",
  async () => {
    const folder = mkdtempSync(
      join(tmpdir(), "oysterun-p56postfix1-host-defaults-")
    );
    try {
      hostConfig.writeConfig({
        provider_permission: {
          debug_mode_dropdown_enable: true,
        },
      });
      const response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          confirm_beta_provider_permission_mode: true,
          session_defaults: {
            default_provider: "claude",
            interface_type: "coding",
            web: { access: "public" },
            notifications: { enabled: false },
            claude: {
              model: "opus",
              permission_mode: "plan",
            },
            codex: {
              model: "gpt-5-codex",
              approval_policy: "never",
              sandbox_mode: "workspace-write",
            },
          },
        }),
      });
      const body = await response.json();
      assert(
        response.status === 200,
        `expected 200, got ${response.status}: ${JSON.stringify(body)}`
      );
      assert(
        body.preferences.session_defaults.web.access === "owner_only" &&
          body.preferences.session_defaults.notifications.enabled === false,
        "Host Preferences must preserve web.access while persisting remaining Session Creation Defaults"
      );

      const folderConfigResponse = await fetch(
        `${routeTestServer.baseURL}/dev/folder-config?path=${encodeURIComponent(
          folder
        )}`,
        { headers: { Authorization: `Bearer ${routeTestToken}` } }
      );
      const folderConfig = await folderConfigResponse.json();
      assert(
        folderConfigResponse.status === 200,
        `expected folder-config 200, got ${folderConfigResponse.status}: ${JSON.stringify(
          folderConfig
        )}`
      );
      assert(
        folderConfig.webAccess === "owner_only" &&
          folderConfig.notifications.notifications_enabled === false,
        "fresh Session Setup defaults must preserve web access ownership while flowing remaining defaults into folder-config preview"
      );
    } finally {
      hostConfig.writeConfig({
        session_defaults: hostConfig.getDefaultSessionDefaults(),
        provider_permission: {
          debug_mode_dropdown_enable: false,
        },
      });
      rmSync(folder, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "P128 Host Preferences gate non-default provider permission defaults behind debug flag and confirmation",
  async () => {
    try {
      const nonDefaultRequest = {
        session_defaults: {
          claude: {
            permission_mode: "plan",
          },
          codex: {
            approval_policy: "on-request",
          },
        },
      };
      let response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(nonDefaultRequest),
      });
      let body = await response.json();
      assert(
        response.status === 400 &&
          /provider_permission\.debug_mode_dropdown_enable=true/.test(
            body.error
          ),
        `expected debug-disabled rejection, got ${response.status}: ${JSON.stringify(
          body
        )}`
      );

      hostConfig.writeConfig({
        provider_permission: {
          debug_mode_dropdown_enable: true,
        },
      });
      response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(nonDefaultRequest),
      });
      body = await response.json();
      assert(
        response.status === 200,
        `expected debug-enabled request to pass, got ${response.status}: ${JSON.stringify(
          body
        )}`
      );
      assert(
        body.preferences.session_defaults.claude.permission_mode === "plan" &&
          body.preferences.session_defaults.codex.approval_policy ===
            "on-request",
        "confirmed debug preferences must persist valid non-default provider permission policies"
      );
    } finally {
      hostConfig.writeConfig({
        session_defaults: hostConfig.getDefaultSessionDefaults(),
        provider_permission: {
          debug_mode_dropdown_enable: false,
        },
      });
    }
  }
);

await testAsync(
  "dev/preferences preserves supported stable Claude model ids",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session_defaults: {
          claude: {
            model: "claude-sonnet-4-20250514",
          },
        },
      }),
    });
    const body = await response.json();
    assert(
      response.status === 200,
      `expected 200, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      body.preferences.session_defaults.claude.model === "claude-sonnet-4-20250514",
      "expected stable Sonnet model in preferences payload"
    );
    assert(
      hostConfig.readConfig().session_defaults.claude.model === "claude-sonnet-4-20250514",
      "expected config.json to persist stable Sonnet model"
    );
  }
);

await testAsync(
  "dev/folder-config accepts provider overrides and falls back to host interface defaults",
  async () => {
    hostConfig.writeConfig({
      session_defaults: {
        default_provider: "claude",
        interface_type: "mamarun",
        claude: {
          model: "opus",
          permission_mode: "plan",
        },
        codex: {
          model: "gpt-5-codex",
          approval_policy: "never",
          sandbox_mode: "workspace-write",
        },
      },
    });
    writeAgentSharedConfig(routeProviderOverrideFolder, {
      interface: {
        provider: "codex",
        model: "gpt-5-codex",
      },
      permissions: {
        allowed_paths: ["."],
      },
    });

    const response = await fetch(
      `${routeTestServer.baseURL}/dev/folder-config?path=${encodeURIComponent(
        routeProviderOverrideFolder
      )}&provider=claude&reasoning_effort=high`,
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
      body.provider === "claude",
      `expected claude provider, got ${body.provider}`
    );
    assert(
      body.model === "opus",
      `expected host-default claude model, got ${body.model}`
    );
    assert(
      body.reasoningEffort === "high" &&
        body.reasoningEffortSource === "override",
      `expected explicit high/override reasoning effort, got ${body.reasoningEffort}/${body.reasoningEffortSource}`
    );
    assert(
      body.interfaceType === "coding",
      `expected coerced host-default interface_type, got ${body.interfaceType}`
    );

    hostConfig.writeConfig({
      session_defaults: {
        default_provider: "claude",
        interface_type: "coding",
        claude: {
          model: "opus",
          permission_mode: "plan",
        },
        codex: {
          model: "gpt-5-codex",
          approval_policy: "never",
          sandbox_mode: "workspace-write",
        },
      },
    });
  }
);

await testAsync(
  "dev/folders uses the configured default browse root when path is omitted",
  async () => {
    hostConfig.writeConfig({
      default_browse_path: routeDefaultBrowseRoot,
      show_hidden_files: true,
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
      body.path === realpathSync(routeDefaultBrowseRoot),
      `expected browse root ${realpathSync(routeDefaultBrowseRoot)}, got ${
        body.path
      }`
    );
    assert(
      body.entries.some(
        (entry) => entry.name === "folder-a" && entry.kind === "directory"
      ),
      "expected folder-a in default browse root"
    );
    assert(
      body.entries.some(
        (entry) => entry.name === ".hidden-folder" && entry.kind === "directory"
      ),
      "expected hidden directory in default browse root"
    );
    assert(
      body.entries.some(
        (entry) => entry.name === ".env" && entry.kind === "file"
      ),
      "expected hidden file in default browse root"
    );
    assert(
      body.entries.some(
        (entry) => entry.name === "notes.txt" && entry.kind === "file"
      ),
      "expected notes.txt in default browse root"
    );
  }
);

await testAsync(
  "dev/folders/create falls back to the configured default browse root when parent_path is omitted",
  async () => {
    hostConfig.writeConfig({
      default_browse_path: routeDefaultBrowseRoot,
      show_hidden_files: true,
    });
    const folderName = "default-root-created-via-api";
    const response = await fetch(
      `${routeTestServer.baseURL}/dev/folders/create`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          folder_name: folderName,
        }),
      }
    );
    const body = await response.json();
    const expectedParentPath = realpathSync(routeDefaultBrowseRoot);
    const expectedCreatedPath = realpathSync(
      join(routeDefaultBrowseRoot, folderName)
    );
    assert(
      response.status === 201,
      `expected 201, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      body.parent_path === expectedParentPath,
      `expected parent ${expectedParentPath}, got ${body.parent_path}`
    );
    assert(
      body.created_path === expectedCreatedPath,
      `expected created path ${expectedCreatedPath}, got ${body.created_path}`
    );
  }
);

await testAsync(
  "dev/preferences rejects empty default browse root instead of clearing config",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        default_browse_path: "",
      }),
    });
    const body = await response.json();
    assert(response.status === 400, `expected 400, got ${response.status}`);
    assert(
      body.error === "Default Browse Root is required",
      `unexpected error: ${body.error}`
    );
  }
);

await testAsync(
  "dev/preferences rejects invalid default browse directories",
  async () => {
    const missingPath = join(tempHomeDir, "missing-default-browse-root-route");
    const response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        default_browse_path: missingPath,
      }),
    });
    const body = await response.json();
    assert(response.status === 400, `expected 400, got ${response.status}`);
    assert(
      body.error === `Path does not exist: ${missingPath}`,
      `unexpected error: ${body.error}`
    );
  }
);

await testAsync(
  "invalid configured default browse path fails clearly in browse and catalog routes while preferences remain fixable",
  async () => {
    const missingPath = join(
      tempHomeDir,
      "missing-default-browse-root-runtime"
    );
    hostConfig.writeConfig({ default_browse_path: missingPath });

    const preferencesResponse = await fetch(
      `${routeTestServer.baseURL}/dev/preferences`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const preferencesBody = await preferencesResponse.json();
    assert(
      preferencesResponse.status === 200,
      `expected 200, got ${preferencesResponse.status}`
    );
    assert(
      preferencesBody.default_browse_path === missingPath,
      "expected raw saved invalid path to remain visible"
    );
    assert(
      preferencesBody.error ===
        `Configured default browse path does not exist: ${missingPath}`,
      `unexpected preferences error: ${preferencesBody.error}`
    );

    const foldersResponse = await fetch(
      `${routeTestServer.baseURL}/dev/folders`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const foldersBody = await foldersResponse.json();
    assert(
      foldersResponse.status === 400,
      `expected 400, got ${foldersResponse.status}`
    );
    assert(
      foldersBody.error ===
        `Configured default browse path does not exist: ${missingPath}`,
      `unexpected folders error: ${foldersBody.error}`
    );

    const catalogResponse = await fetch(
      `${routeTestServer.baseURL}/agents/catalog`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const catalogBody = await catalogResponse.json();
    assert(
      catalogResponse.status === 400,
      `expected 400, got ${catalogResponse.status}`
    );
    assert(
      catalogBody.error ===
        `Configured default browse path does not exist: ${missingPath}`,
      `unexpected catalog error: ${catalogBody.error}`
    );

    hostConfig.writeConfig({ default_browse_path: null });
  }
);

await testAsync(
  "dev/open-permissions-settings invokes the configured opener on macOS",
  async () => {
    if (process.platform !== "darwin") {
      const response = await fetch(
        `${routeTestServer.baseURL}/dev/open-permissions-settings`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const body = await response.json();
      assert(
        response.status === 501,
        `expected 501 on non-macOS, got ${response.status}: ${JSON.stringify(
          body
        )}`
      );
      return;
    }

    const fakeOpenPath = join(tempHomeDir, "fake-open.sh");
    const fakeOpenLogPath = join(tempHomeDir, "fake-open.log");
    writeFileSync(
      fakeOpenPath,
      `#!/usr/bin/env bash
printf '%s\n' "$1" >> ${JSON.stringify(fakeOpenLogPath)}
`
    );
    chmodSync(fakeOpenPath, 0o755);
    const openServer = await startHostServerForRouteTests(routeTestPort + 2, {
      OYSTERUN_OPEN_BIN: fakeOpenPath,
    });
    try {
      const openToken = await createDashboardToken(openServer.baseURL);
      const response = await fetch(
        `${openServer.baseURL}/dev/open-permissions-settings`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${openToken}`,
          },
        }
      );
      const body = await response.json();
      assert(
        response.status === 200,
        `expected 200, got ${response.status}: ${JSON.stringify(body)}`
      );
      assert(
        body.status === "opened",
        `unexpected opener status: ${body.status}`
      );
      const loggedUri = readFileSync(fakeOpenLogPath, "utf-8").trim();
      assert(
        loggedUri ===
          "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
        `unexpected opener URI: ${loggedUri}`
      );
    } finally {
      await stopHostServerForRouteTests(openServer);
    }
  }
);

await testAsync(
  "session/send rejects legacy agent_id-only payloads after the session-first cutover",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/session/send`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agent_id: "route-agent-a",
        text: "hello",
      }),
    });
    const body = await response.json();
    assert(response.status === 400, `expected 400, got ${response.status}`);
    assert(
      body.error === "session_id or session_ref required",
      `unexpected error: ${body.error}`
    );
    assert(
      body.reason === "session_target_required",
      `unexpected reason: ${body.reason}`
    );
  }
);

test("P60 _1027 /session/send source materializes binding and removes clean-chat legacy bypass", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  const sendRouteStart = serverSource.indexOf('path === "/session/send"');
  const sendRouteEnd = serverSource.indexOf(
    "// ── POST /session/terminal-command"
  );
  assert(sendRouteStart >= 0, "expected /session/send route in server source");
  assert(sendRouteEnd > sendRouteStart, "expected /session/send route end marker");
  const sendRoute = serverSource.slice(
    sendRouteStart,
    sendRouteEnd
  );
  const bindingIndex = sendRoute.indexOf(
    "materializeRouteCMatrixBindingForSessionSend(session)"
  );
  const userCommitIndex = sendRoute.indexOf(
    "writeHostUserMessageSemanticEvent"
  );
  const providerDeliveryIndex = sendRoute.indexOf(
    "deliverRouteCMatrixUserEventToProvider"
  );
  assert(
    bindingIndex >= 0 &&
      userCommitIndex > bindingIndex &&
      providerDeliveryIndex > userCommitIndex,
    "Route C /session/send must materialize/reuse binding before human Matrix commit and provider delivery"
  );
  assert(
    // P205 (e61dca372): a Scheduler-run send has its own label; a normal Chat send keeps this one.
    /sourceLabel: schedulerRunSend\s*\?\s*"[a-z_]+"\s*:\s*"clean_chat_session_send"/.test(sendRoute) &&
      sendRoute.includes("semantic_matrix_event_committed") &&
      sendRoute.includes("serverEventId: committedEventId"),
    "Route C /session/send must commit message.user and pass the committed Matrix event id to provider delivery"
  );
  assert(
    sendRoute.includes("routec_session_send_matrix_binding_required") &&
      sendRoute.includes("routec_session_send_matrix_commit_required") &&
      sendRoute.includes("routec_session_send_provider_delivery_required") &&
      sendRoute.includes("routec_session_send_matrix_delivery_required") &&
      sendRoute.includes("provider_delivery_attempted: false"),
    "Route C /session/send must fail closed with 424 metadata when binding, commit, provider, or delivery proof is missing"
  );
  assert(
    sendRoute.includes("routec_matrix_delivery: queuedMessage.routeCMatrixDelivery") &&
      sendRoute.includes("matrix_first_session_send: true") &&
      sendRoute.includes("routec_matrix_binding_materialized_from_live_session"),
    "Route C /session/send success must prove non-null Matrix delivery and binding materialization/reuse"
  );
  assert(
    !sendRoute.includes("sessionManager.sendToSession("),
    "Route C product clean-chat /session/send must not retain a successful direct legacy provider send bypass"
  );
});

await setupThrough(31);
await testAsync(
  "P131 Matrix storage client serializers project legacy inline large tool events",
  async () => {
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "p131-legacy-projection-session",
      agentId: "p131-legacy-projection-agent",
      provider: "debug-fixture",
    });
    const eventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: "p131-legacy-large-tool",
      content: {
        ...buildP131LargeToolContent(),
        [OYSTERUN_SEMANTIC_NAMESPACE]: {
          ...buildP131LargeToolContent()[OYSTERUN_SEMANTIC_NAMESPACE],
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
        },
      },
    });
    const sync = await readRouteCMatrixStorageSync({ binding, limit: 10 });
    const event = sync.body.rooms.join[binding.matrix_room_id].timeline.events.find(
      (candidate) => candidate.event_id === eventId
    );
    const messagesPath = `/_matrix/client/v3/rooms/${encodeURIComponent(
      binding.matrix_room_id
    )}/messages`;
    const messagesUrl = new URL(`http://routec.test${messagesPath}`);
    messagesUrl.searchParams.set("dir", "b");
    messagesUrl.searchParams.set("limit", "10");
    const messages = await handleRouteCMatrixStorageRequest({
      req: { method: "GET" },
      path: messagesPath,
      url: messagesUrl,
      body: null,
      binding,
    });
    const pagedEvent = messages.body.chunk.find(
      (candidate) => candidate.event_id === eventId
    );
    const legacyDetail = readRouteCMatrixToolEventDetail({
      binding,
      eventId,
      page: 1,
    });
    assert(event, "expected projected event in /sync response");
    assert(pagedEvent, "expected projected event in /messages response");
    assert(
      !JSON.stringify(event).includes("P131_MIDDLE_SENTINEL") &&
        !JSON.stringify(pagedEvent).includes("P131_MIDDLE_SENTINEL") &&
        JSON.stringify(legacyDetail).includes("P131_MIDDLE_SENTINEL") &&
        event.event_id === eventId &&
        pagedEvent.event_id === eventId,
      "P131 read-time projection must protect /sync and /messages while retaining legacy detail"
    );
  }
);

await setupThrough(34);
await testAsync(
  "session/stop rejects legacy agent_id-only payloads after the session-first cutover",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/session/stop`, {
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
  "session/interrupt rejects legacy agent_id-only payloads after the session-first cutover",
  async () => {
    const response = await fetch(
      `${routeTestServer.baseURL}/session/interrupt`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agent_id: "route-agent-a",
        }),
      }
    );
    const body = await response.json();
    assert(response.status === 400, `expected 400, got ${response.status}`);
    assert(
      body.error === "session_id or session_ref required",
      `unexpected error: ${body.error}`
    );
  }
);

await testAsync(
  "session/start accepts configured bare provider command names that resolve on PATH",
  async () => {
    hostConfig.writeConfig({
      claude_command: "claude",
    });
    const response = await fetch(`${routeTestServer.baseURL}/session/start`, {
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
    });
    const body = await response.json();
    assert(
      response.status === 200,
      `expected 200, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      typeof body.session_id === "string" && body.session_id,
      "expected session_id for PATH-resolved bare command"
    );
    assert(
      typeof body.session_name === "string" &&
        body.session_name.startsWith("route-agent-a"),
      `unexpected session_name: ${body.session_name}`
    );
    await fetch(`${routeTestServer.baseURL}/session/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session_id: body.session_id,
      }),
    });
    hostConfig.writeConfig({
      claude_command: null,
    });
  }
);

await testAsync(
  "P39D Matrix-backed Route C chat/provider turn does not increase legacy chat transcript rows",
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
          session_name: "p39d-matrix-chat-no-db-writes",
        })
      ),
    });
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected session/start 200, got ${startResponse.status}: ${JSON.stringify(
        started
      )}`
    );

    const countLegacyRows = () => {
      const record = transcriptStore
        .getTranscriptStore()
        .getSessionRecord(started.session_id);
      return {
        sessions: record ? 1 : 0,
        messages: record?.message_count || 0,
        attachments: transcriptStore
          .getTranscriptStore()
          .getAttachmentRecords(started.session_id).length,
      };
    };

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
      const accessToken = bootstrap.session?.accessToken;
      const roomId = bootstrap.binding?.matrix_room_id;
      assert(
        typeof accessToken === "string" && accessToken,
        "expected Route C Matrix access token"
      );
      assert(typeof roomId === "string" && roomId, "expected Matrix room id");

      const beforeCounts = countLegacyRows();
      const sendPath = `/_matrix/client/v3/rooms/${encodeURIComponent(
        roomId
      )}/send/m.room.message/p39d-matrix-backed-no-chat-db`;
      const matrixSendResponse = await fetch(
        `${routeTestServer.baseURL}${sendPath}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            msgtype: "m.text",
            body: "P39D Matrix-backed user prompt",
          }),
        }
      );
      const matrixSend = await matrixSendResponse.json();
      assert(
        matrixSendResponse.status === 200,
        `expected Matrix send 200, got ${
          matrixSendResponse.status
        }: ${JSON.stringify(matrixSend)}`
      );
      assert(
        typeof matrixSend.event_id === "string" && matrixSend.event_id,
        "expected committed Matrix user event id"
      );

      const matrixTranscript = await waitForCondition(
        "P39D Matrix-backed user/provider transcript rows",
        () => {
          const binding = getRouteCMatrixRoomBinding(started.session_id);
          if (!binding) return null;
          const sync = readMatrixTranscriptMessagesAfter({
            binding,
            afterSeq: 0,
            limit: 20,
          });
          const hasUser = sync.messages.some(
            (message) => message.content === "P39D Matrix-backed user prompt"
          );
          const hasAssistant = sync.messages.some(
            (message) =>
              message.role === "assistant" &&
              typeof message.content === "string" &&
              message.content.trim()
          );
          return hasUser && hasAssistant ? sync : null;
        },
        8000
      );
      assert(
        matrixTranscript.matrix_transcript_read
          .host_db_transcript_product_truth === false,
        "Matrix transcript proof must reject Host DB product truth"
      );

      const afterCounts = countLegacyRows();
      assert(
        afterCounts.sessions === beforeCounts.sessions,
        `Matrix-backed turn must not create chat_sessions rows: before ${beforeCounts.sessions}, after ${afterCounts.sessions}`
      );
      assert(
        afterCounts.messages === beforeCounts.messages,
        `Matrix-backed turn must not append chat_messages rows: before ${beforeCounts.messages}, after ${afterCounts.messages}`
      );
      assert(
        afterCounts.attachments === beforeCounts.attachments,
        `Matrix-backed turn must not append chat_attachments rows: before ${beforeCounts.attachments}, after ${afterCounts.attachments}`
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

await testAsync(
  "session/start fails fast when the configured provider command cannot be resolved",
  async () => {
    hostConfig.writeConfig({
      claude_command: join(fakeProviderBinDir, "missing-claude"),
    });
    const response = await fetch(`${routeTestServer.baseURL}/session/start`, {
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
    });
    const body = await response.json();
    assert(response.status === 503, `expected 503, got ${response.status}`);
    assert(
      body.code === "provider_startup_preflight_failed",
      `expected provider_startup_preflight_failed code, got ${body.code}`
    );
    assert(
      body.provider === "claude",
      `expected claude provider, got ${body.provider}`
    );
    assert(
      body.provider_startup?.configured_command === join(fakeProviderBinDir, "missing-claude"),
      "expected configured command in the provider startup payload"
    );
    hostConfig.writeConfig({
      claude_command: null,
    });
  }
);

await setupThrough(35);
await testAsync(
  "P52 session/status and PATCH expose Host-owned per-session notification settings without mutating global sound preferences",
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
      `expected 200, got ${startResponse.status}: ${JSON.stringify(started)}`
    );

    const beforePreferences = hostConfig.readConfig();
    try {
      const defaultStatusResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/session/status?session_id=${encodeURIComponent(started.session_id)}`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const defaultStatus = await defaultStatusResponse.json();
      assert(
        defaultStatusResponse.status === 200,
        `expected 200, got ${defaultStatusResponse.status}`
      );
      assert(
        defaultStatus.notification_settings.notifications_enabled === true &&
          defaultStatus.notification_settings
            .per_session_notification_enabled === true &&
          defaultStatus.notification_settings.storage_owner ===
            "agent_config_notifications_enabled" &&
          defaultStatus.notification_settings.policy_source ===
            "notifications.enabled" &&
          defaultStatus.notification_settings.current_session_only === false,
        "config-backed notification policy should default to notifications enabled"
      );
      assert(
        defaultStatus.notification_settings.storage_owner ===
          "agent_config_notifications_enabled" &&
          defaultStatus.notification_settings.matrix_timeline_owner === false &&
          defaultStatus.notification_settings.host_transcript_db_owner === false &&
          defaultStatus.notification_settings.browser_local_storage_owner ===
            false,
        "P52 status must identify notifications.enabled policy source and non-Matrix/non-transcript/non-localStorage ownership"
      );

      const patchResponse = await fetch(
        `${routeTestServer.baseURL}/session/notification-settings`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: started.session_id,
            notifications_enabled: false,
            matrix_room_id: "!p52-route-test:oysterun.local",
          }),
        }
      );
      const patchBody = await patchResponse.json();
      assert(
        patchResponse.status === 200,
        `expected 200, got ${patchResponse.status}: ${JSON.stringify(patchBody)}`
      );
      assert(
        patchBody.notification_settings.per_session_notification_enabled ===
          false &&
          patchBody.notification_settings.matrix_room_bound === true &&
          patchBody.notification_settings.matrix_room_id !==
            "!p52-route-test:oysterun.local" &&
          patchBody.current_session_only === true &&
          patchBody.config_mutated === false,
        "PATCH compatibility path must update live notification state without mutating provider/model/folder config"
      );

      const getResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/session/notification-settings?session_id=${encodeURIComponent(
          started.session_id
        )}`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const getBody = await getResponse.json();
      assert(getResponse.status === 200, `expected 200, got ${getResponse.status}`);
      assert(
        getBody.notification_settings.per_session_notification_enabled === false,
        "GET /session/notification-settings must return live disabled state"
      );

      const afterPreferences = hostConfig.readConfig();
      assert(
        afterPreferences.notification_sound_web_enabled ===
          beforePreferences.notification_sound_web_enabled &&
          afterPreferences.notification_sound_app_enabled ===
            beforePreferences.notification_sound_app_enabled,
        "P52 per-session toggle must not change global sound preferences"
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
  "session/status profile_config reads the actual host config source and still hides unsupported fields",
  async () => {
    const routeAgentConfigPath = join(
      routeAgentFolderA,
      ".oysterun",
      "config.json"
    );
    const previousAgentConfig = readFileSync(routeAgentConfigPath, "utf-8");
    const previousHostConfig = existsSync(hostConfigPath)
      ? readFileSync(hostConfigPath, "utf-8")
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
            model: "sonnet",
            reasoning_effort: "low",
          },
          permissions: {
            allowed_paths: ["."],
          },
        },
        null,
        2
      )
    );
    writeFileSync(
      hostConfigPath,
      JSON.stringify(
        {
          port: routeTestPort,
          session_defaults: {
            default_provider: "claude",
            interface_type: "coding",
            claude: {
              permission_mode: "acceptEdits",
            },
          },
        },
        null,
        2
      )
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
              model: "opus",
              reasoning_effort: "high",
            })
          ),
        }
      );
      const started = await startResponse.json();
      assert(
        startResponse.status === 200,
        `expected 200, got ${startResponse.status}`
      );
      startedSessionId = started.session_id;

      const response = await fetch(
        `${
          routeTestServer.baseURL
        }/session/status?session_id=${encodeURIComponent(started.session_id)}`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const body = await response.json();
      assert(response.status === 200, `expected 200, got ${response.status}`);
      assert(
        body.reasoning_effort === "high",
        `expected runtime default reasoning, got ${body.reasoning_effort}`
      );
      assert(
        body.profile_config.fields.model.supported === true,
        "expected model field support"
      );
      assert(
        body.profile_config.fields.model.value === "opus",
        `expected profile model opus, got ${body.profile_config.fields.model.value}`
      );
      assert(
        body.profile_config.fields.reasoning_effort.value === "high",
        `expected profile reasoning effort high, got ${body.profile_config.fields.reasoning_effort.value}`
      );
      assert(
        body.profile_config.configured_fields.model.value === "sonnet" &&
          body.profile_config.configured_fields.reasoning_effort.value ===
            "low",
        `expected stale configured defaults to remain separate from live fields, got ${JSON.stringify(
          body.profile_config.configured_fields
        )}`
      );
      assert(
        body.profile_config.fields.permission_mode.value === "bypassPermissions",
        "expected profile config to expose locked default Claude permission with debug disabled"
      );
      assert(
        body.profile_config.fields.approval_policy.supported === false,
        "Claude profile should hide Codex approval policy"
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
      if (previousHostConfig === null) {
        rmSync(hostConfigPath, { force: true });
      } else {
        writeFileSync(hostConfigPath, previousHostConfig);
      }
    }
  }
);

await testAsync(
  "session/status profile_config preserves explicit host defaults that match built-in defaults",
  async () => {
    const routeAgentConfigPath = join(
      routeAgentFolderA,
      ".oysterun",
      "config.json"
    );
    const previousAgentConfig = readFileSync(routeAgentConfigPath, "utf-8");
    const previousHostConfig = existsSync(hostConfigPath)
      ? readFileSync(hostConfigPath, "utf-8")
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
      )
    );
    writeFileSync(
      hostConfigPath,
      JSON.stringify(
        {
          port: routeTestPort,
          session_defaults: hostConfig.getDefaultSessionDefaults(),
        },
        null,
        2
      )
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
            })
          ),
        }
      );
      const started = await startResponse.json();
      assert(
        startResponse.status === 200,
        `expected 200, got ${startResponse.status}`
      );
      startedSessionId = started.session_id;

      const response = await fetch(
        `${
          routeTestServer.baseURL
        }/session/status?session_id=${encodeURIComponent(started.session_id)}`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const body = await response.json();
      assert(response.status === 200, `expected 200, got ${response.status}`);
      assert(
        body.profile_config.fields.model.value === "opus",
        `expected profile model opus, got ${body.profile_config.fields.model.value}`
      );
      assert(
        body.profile_config.fields.reasoning_effort.value === "high",
        `expected profile reasoning effort high, got ${body.profile_config.fields.reasoning_effort.value}`
      );
      assert(
        body.profile_config.fields.permission_mode.value ===
          "bypassPermissions",
        `expected profile permission bypassPermissions, got ${body.profile_config.fields.permission_mode.value}`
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
      if (previousHostConfig === null) {
        rmSync(hostConfigPath, { force: true });
      } else {
        writeFileSync(hostConfigPath, previousHostConfig);
      }
    }
  }
);

await setupThrough(36);
await testAsync(
  "legacy raw transcript export route is removed by route absence",
  async () => {
    const response = await fetch(
      `${routeTestServer.baseURL}/sessions/${encodeURIComponent(
        "route-session-1"
      )}/transcript?agent_id=${encodeURIComponent("route-agent-a")}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 404, `expected 404, got ${response.status}`);
    assert(body.error === "Not found", `unexpected error ${body.error}`);
  }
);

await testAsync(
  "grouped legacy raw transcript export route is removed by route absence",
  async () => {
    const response = await fetch(
      `${routeTestServer.baseURL}/sessions/${encodeURIComponent(
        "route-session-grouped"
      )}/transcript?agent_id=${encodeURIComponent("route-agent-a")}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 404, `expected 404, got ${response.status}`);
    assert(body.error === "Not found", `unexpected error ${body.error}`);
  }
);

await testAsync(
  "single-session legacy transcript search route is removed by route absence",
  async () => {
    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/session/transcript/search?session_id=${encodeURIComponent(
        "route-session-paged"
      )}&agent_id=${encodeURIComponent("route-agent-a")}&q=${encodeURIComponent(
        "attachment context"
      )}&limit=20`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(
      response.status === 404 && body.error === "Not found",
      `expected removed search route 404, got ${response.status}: ${JSON.stringify(body)}`
    );
  }
);

await testAsync(
  "single-session legacy transcript search route stays absent for no-match queries",
  async () => {
    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/session/transcript/search?session_id=${encodeURIComponent(
        "route-session-paged"
      )}&agent_id=${encodeURIComponent("route-agent-a")}&q=${encodeURIComponent(
        "no-such-snippet"
      )}&limit=20`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(
      response.status === 404 && body.error === "Not found",
      `expected removed search route 404, got ${response.status}: ${JSON.stringify(body)}`
    );
  }
);

await testAsync(
  "cross-session legacy transcript search route is removed by route absence",
  async () => {
    const response = await fetch(
      `${routeTestServer.baseURL}/sessions/search?agent_id=${encodeURIComponent(
        "route-agent-a"
      )}&q=${encodeURIComponent("nebula")}&limit=20`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(
      response.status === 404 && body.error === "Not found",
      `expected removed cross-session search route 404, got ${response.status}: ${JSON.stringify(body)}`
    );
  }
);

await testAsync(
  "legacy transcript attachment query route is removed by route absence",
  async () => {
    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/session/attachments?session_id=${encodeURIComponent(
        "route-session-attachments"
      )}&agent_id=${encodeURIComponent(
        "route-agent-a"
      )}&limit=20&is_image=true`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(
      response.status === 404 && body.error === "Not found",
      `expected removed attachment route 404, got ${response.status}: ${JSON.stringify(body)}`
    );
  }
);

await testAsync(
  "legacy raw transcript export route is removed by route absence",
  async () => {
    const response = await fetch(
      `${routeTestServer.baseURL}/sessions/${encodeURIComponent(
        "missing-session"
      )}/transcript?agent_id=${encodeURIComponent("route-agent-a")}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 404, `expected 404, got ${response.status}`);
    assert(
      body.error === "Not found",
      `expected normal route absence 404 body, got ${JSON.stringify(body)}`
    );
  }
);

await testAsync(
  "legacy transcript listing route is removed by route absence",
  async () => {
    const missingFolder = join(
      tmpdir(),
      `oysterun-missing-transcripts-${Date.now()}`
    );
    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/sessions/transcripts?agent_id=${encodeURIComponent(
        "route-agent-missing-folder"
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(
      response.status === 404 && body.error === "Not found",
      `expected removed transcript listing route 404, got ${response.status}: ${JSON.stringify(body)}`
    );
  }
);

await testAsync(
  "buildDefaultSessionName: counter 1 returns plain agent id, 2+ appends -N",
  async () => {
    const sessionName = await import(`./session-name.mjs?ts=${Date.now()}`);
    assert(
      sessionName.buildDefaultSessionName("test1", 1) === "test1",
      "counter 1 should return bare agent id"
    );
    assert(
      sessionName.buildDefaultSessionName("test1", 2) === "test1-2",
      "counter 2 should return agent-2"
    );
    assert(
      sessionName.buildDefaultSessionName("test1", 5) === "test1-5",
      "counter 5 should return agent-5"
    );
  }
);

await testAsync(
  "buildUniqueDefaultSessionName: advances counter on collision instead of giving up",
  async () => {
    const sessionName = await import(`./session-name.mjs?ts=${Date.now()}`);
    let next = 0;
    const nextCounter = () => {
      next += 1;
      return next;
    };
    // Simulate: agent "taken" collides with counter=1 and counter=2, only accepts 3+
    const taken = new Set(["taken", "taken-2"]);

    const result = sessionName.buildUniqueDefaultSessionName(
      "taken",
      taken,
      nextCounter
    );
    assert(
      result === "taken-3",
      `expected "taken-3" after collision retry, got ${result}`
    );
    assert(next === 3, `expected counter to have advanced to 3, got ${next}`);
  }
);

await finishBoundaryTests();
