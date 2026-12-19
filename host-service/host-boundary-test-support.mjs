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


// P455 section 4 step 4: shared setup for the test-host-boundary-*.mjs files.
// Each file imports this module in its own process (own HOME, config folder and
// route server) and runs setupThrough(k) so each test sees its original setup state.

export let BOUNDARY_TEST_STRIPPED_INHERITED_ENV_KEYS;
export let ClaudeCodeAdapter;
export let ClaudeCodeSession;
export let CodexAppServerAdapter;
export let CodexAppServerSession;
export let DEFAULT_HOST_APP_USER_ID;
export let DebugFixtureProviderAdapter;
export let DebugP135CodexReplayProviderAdapter;
export let DebugP135CodexReplayProviderSession;
export let LEGACY_TELEGRAM_PRODUCT_FLAG_KEY;
export let LEGACY_TELEGRAM_PRODUCT_FLAG_REQUIRED_MARKER;
export let MAIL_CREATE_SCOPE;
export let MailStore;
export let MockChatAdapter;
export let OYSTERUN_SEMANTIC_CATEGORIES;
export let OYSTERUN_SEMANTIC_NAMESPACE;
export let P313_PROVIDER_AUTH_FAILURE_MESSAGE;
export let P54_PRODUCT_SKILLS;
export let P87_RETIRED_BROAD_PRODUCT_SKILLS;
export let PROVIDER_AUTH_FAILURE_RECORDER_SCHEMA;
export let ProviderModelRefreshRunner;
export let ROUTEC_MATRIX_DURABLE_SOURCE;
export let ROUTEC_MATRIX_READ_AUTHORITY_INTERFACE;
export let ROUTEC_MATRIX_READ_AUTHORITY_MEMORY_CACHE_SOURCE;
export let ROUTEC_MATRIX_READ_AUTHORITY_SOURCE;
export let ROUTEC_MATRIX_STORAGE_DELTA_SCHEMA_VERSION;
export let ROUTEC_MATRIX_STORAGE_SCHEMA_VERSION;
export let ROUTEC_TOOL_DETAIL_SCHEMA_VERSION;
export let ROUTEC_TOOL_EVENT_DETAIL_PAGE_SIZE_BYTES;
export let ROUTEC_TOOL_EVENT_DETAIL_SELECTED_DETAIL_LIMIT_BYTES;
export let ROUTEC_TOOL_TRANSFER_PROJECTION_SCHEMA_VERSION;
export let SchedulerRunner;
export let SchedulerService;
export let SchedulerStore;
export let SessionManager;
export let SessionNotificationSettingsStore;
export let TEST_DASHBOARD_PASSWORD;
export let TEST_DASHBOARD_PASSWORD_HASH;
export let TEST_DASHBOARD_USER;
export let TEST_OYSTERUN_SEMANTIC_NAMESPACE;
export let TEST_ROUTEC_SEARCH_CATEGORIES;
export let TelegramMockAdapter;
export let TerminalSessionManager;
export let __dirname;
export let atomicFile;
export let attachRuntimeTurnId;
export let boundaryTestFilter;
export let buildCommittedMailNotificationCandidate;
export let buildDemotedLoopStopCommandResponse;
export let buildOysterunSemanticMatrixContent;
export let buildProviderAuthFailureRecord;
export let buildSchedulerDirectProviderCommandForTest;
export let buildWorkspacePolicyContext;
export let cancelRouteCHost2IntakeForMatrixEvent;
export let checkRouteCMatrixStorageHealth;
export let claudeAcpModelDiscovery;
export let clearRouteCMatrixReadAuthorityForTests;
export let cloudIdentityConfigKeys;
export let codexModelDiscovery;
export let computeNextScheduleRunAt;
export let createRouteCMatrixFacade;
export let createRouteCMatrixRoomBinding;
export let createTelegramBotApiAdapter;
export let createTelegramBridgeManager;
export let createToolEventDetailStore;
export let dashboardPassword;
export let deferRouteCMatrixStorageBatchSideEffect;
export let describeAgentConfigState;
export let discoverAgentFoldersForMigration;
export let discoverHostConfigDirs;
export let ensureRouteCMatrixRoomStorage;
export let expectedDefaultHostDisplayName;
export let expectedImplicitBrowseRoot;
export let extraAllowedDir;
export let failed;
export let fakeClaudeAcpRunnerPath;
export let fakeClaudeAuthStatePath;
export let fakeClaudePath;
export let fakeCodexPath;
export let fakeProviderBinDir;
export let fakeProviderEnvLogPath;
export let fakeTmuxPath;
export let getHostSystemTimezone;
export let getMailDbPath;
export let getProvider;
export let getProviderModelRefreshOperationLogPath;
export let getRouteCHost2IntakeProof;
export let getRouteCMatrixActorByKey;
export let getRouteCMatrixActorRegistry;
export let getRouteCMatrixMediaIndexPath;
export let getRouteCMatrixRoomBinding;
export let getRouteCMatrixStorageDeltaPath;
export let getRouteCMatrixStoragePath;
export let getRouteCMatrixSyncLongPollDiagnostics;
export let getSchedulerDbPath;
export let getSessionNotificationSettingsStorePath;
export let handleRouteCMatrixStorageRequest;
export let hasAgentAccess;
export let hasAgentCapability;
export let hashCapabilityToken;
export let hostCloudIdentityPath;
export let hostConfig;
export let hostConfigPath;
export let hostDebugConfigPath;
export let hostLoginBootstrapTokens;
export let hostRestartLoginGate;
export let hostRuntimeDiagnostics;
export let isConfiguredCommandAvailable;
export let isDemotedLoopStopCommandInput;
export let isProviderAuthFailureRecorderEnabled;
export let isReadablePathAllowed;
export let isSessionNotificationEnabled;
export let isWritablePathAllowed;
export let listProviders;
export let listRouteCFacadeTokenProofs;
export let loadDebugP135CodexReplayManifest;
export let macosPermissions;
export let migrateAgentFolder;
export let movedDebugConfigKeys;
export let normalizePortableSchedulerDefinitionsToHostTimezone;
export let normalizeScheduleRule;
export let originalDashboardPasswordEnv;
export let originalDashboardUserEnv;
export let originalHome;
export let p115Codex1663gzAcceptTrapCommand;
export let p115Codex1663gzRejectTrapCommand;
export let p115Codex1663hfAcceptTrapCommand;
export let p115Codex1663hlAcceptTrapCommand;
export let p115Codex1663hrAcceptTrapCommand;
export let p115CodexStuckTrapCommand;
export let passed;
export let portableSchedulerFixtureFolders;
export let portableSchedulerFixtureProjects;
export let projectToolEventForClientTransfer;
export let providerModelParams;
export let providerTrust;
export let readMatrixTranscriptLatestCommittedSeq;
export let readMatrixTranscriptMessagesAfter;
export let readMatrixTranscriptPage;
export let readMatrixTranscriptRecentTail;
export let readRouteCMatrixMediaStore;
export let readRouteCMatrixReadAuthorityMessages;
export let readRouteCMatrixToolEventDetail;
export let recordRouteCMatrixReadAuthorityEvent;
export let recordRouteCSendResponse;
export let registerRouteCOutboxCorrelation;
export let requireProvider;
export let resetRouteCMatrixSyncLongPollDiagnosticsForTest;
export let resolveAgentRuntimeConfig;
export let resolveAgentSessionProfileConfig;
export let resolveAgentWebConfig;
export let resolveDebugP135CodexReplayTimingContract;
export let resolveSharedAllowedPaths;
export let resolveWorkspacePolicy;
export let routeAgentAUpload;
export let routeAgentFolderA;
export let routeAgentFolderB;
export let routeAgentFolderC;
export let routeAgentFolderHistoryWebsite;
export let routeAgentFolderMissing;
export let routeAgentFolderNoIndex;
export let routeAgentFolderPasswordMissingHash;
export let routeAgentFolderWebsiteDisabled;
export let routeCArtifacts;
export let routeCBuildToolCallSameEventFallbackBody;
export let routeDefaultBrowseRoot;
export let routeDeliverableRootA;
export let routeDeliverableRootB;
export let routeDeliverableRootC;
export let routeDeliverableRootHistoryWebsite;
export let routeDeliverableRootNoIndex;
export let routeDeliverableRootPasswordMissingHash;
export let routeDeliverableRootWebsiteDisabled;
export let routeExternalAssetsDir;
export let routeExternalStaticRoot;
export let routeExternalStaticSiteRoot;
export let routeExternalTutorialDir;
export let routeHtmlDir;
export let routeNestedHtmlDir;
export let routeOverLimitDownloadPath;
export let routeProjectRefreshResponse;
export let routeProviderOverrideFolder;
export let routeSessionHistoryManager;
export let routeSessionLinksTranscript;
export let routeSessionPagedMatrixMedia;
export let routeSharedAssetsDir;
export let routeTestNowFile;
export let routeTestPort;
export let routeTestServer;
export let routeTestSession;
export let routeTestToken;
export let runAgentConfigMigration;
export let runRouteCMatrixStorageWriteBatch;
export let runSchedulerDirectProviderCommand;
export let serializeScheduleRuleForSummary;
export let sessionAssets;
export let sessionHistoryManager;
export let sessionNameCounterStore;
export let shouldAttachRuntimeTurnId;
export let shouldMigrateAgentFolderState;
export let stackDashboardCredentials;
export let summarizeAgentConfig;
export let telegramBridgeTestHooks;
export let tempAgentDir;
export let tempClaudeContextVariantModelDir;
export let tempClaudeDefaultAliasModelDir;
export let tempClaudeDefaultDir;
export let tempClaudeLegacyModelDir;
export let tempCodexApprovalDir;
export let tempCodexDefaultDir;
export let tempCodexInvalidModelDir;
export let tempConfigDir;
export let tempHomeDir;
export let tempInvalidLocalDir;
export let tempInvalidLocalWebDir;
export let tempInvalidSharedWebDir;
export let tempLayeredConfigDir;
export let tempProviderSwitchDir;
export let tempWebConfigDir;
export let transcriptManager;
export let transcriptStore;
export let unsupportedUpload;
export let uploadManager;
export let writeProviderAuthFailureRecord;

export function stripBoundaryTestInheritedEnv(env) {
  for (const key of BOUNDARY_TEST_STRIPPED_INHERITED_ENV_KEYS) {
    delete env[key];
  }
  return env;
}

export function snapshotBoundaryTestInheritedEnv() {
  const snapshot = {};
  for (const key of BOUNDARY_TEST_STRIPPED_INHERITED_ENV_KEYS) {
    snapshot[key] = Object.prototype.hasOwnProperty.call(process.env, key)
      ? process.env[key]
      : undefined;
  }
  return snapshot;
}

export function restoreBoundaryTestInheritedEnv(snapshot) {
  for (const key of BOUNDARY_TEST_STRIPPED_INHERITED_ENV_KEYS) {
    if (snapshot[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = snapshot[key];
    }
  }
}

export function test(name, fn) {
  if (boundaryTestFilter && !boundaryTestFilter.test(name)) return;
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err.message}`);
  }
}

export function supersededTest(name, replacement) {
  console.log(`  SKIP  ${name} (superseded by ${replacement})`);
}

export function testAsyncWithChatDiagnostics(name, fn) {
  return testAsync(name, async () => {
    const debugConfigPath = hostConfig.getDebugConfigPath();
    const previous = existsSync(debugConfigPath) ? readFileSync(debugConfigPath, "utf8") : null;
    writeFileSync(
      debugConfigPath,
      `${JSON.stringify({
        ...(previous ? JSON.parse(previous) : {}),
        debug_routec_chat_liveness_diagnostics_enabled: true,
      })}\n`
    );
    try {
      await fn();
    } finally {
      if (previous === null) rmSync(debugConfigPath, { force: true });
      else writeFileSync(debugConfigPath, previous);
    }
  });
}

export async function testAsync(name, fn) {
  if (boundaryTestFilter && !boundaryTestFilter.test(name)) return;
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err.message}`);
  }
}

export function assert(condition, message) {
  if (!condition) throw new Error(message || "Assertion failed");
}

export function assertThrows(fn, pattern, message) {
  let err = null;
  try {
    fn();
  } catch (caughtErr) {
    err = caughtErr;
  }
  assert(err instanceof Error, message || "Expected function to throw");
  if (pattern) {
    assert(
      pattern.test(err.message),
      `Unexpected error message: ${err.message}`
    );
  }
}

export function assertCanonicalClientMessage(message, expectations = {}) {
  const {
    role,
    text,
    messageType = "message",
    deliveryState = "committed",
    turnId = null,
    messageId,
    messageIdRequired = true,
    parentMessageId,
    textEntitiesLength = 0,
    mediaLength = 0,
  } = expectations;
  if (role !== undefined) {
    assert(message.role === role, `expected role ${role}, got ${message.role}`);
  }
  if (text !== undefined) {
    assert(
      message.text === text,
      `expected text ${JSON.stringify(text)}, got ${JSON.stringify(
        message.text
      )}`
    );
  }
  if (messageIdRequired) {
    assert(
      typeof message.message_id === "string" && message.message_id.length > 0,
      `expected explicit message_id, got ${message.message_id}`
    );
  }
  if (messageId !== undefined) {
    assert(
      message.message_id === messageId,
      `expected message_id ${messageId}, got ${message.message_id}`
    );
  }
  assert(
    Object.prototype.hasOwnProperty.call(message, "parent_message_id"),
    "expected parent_message_id field"
  );
  if (Object.prototype.hasOwnProperty.call(expectations, "parentMessageId")) {
    assert(
      message.parent_message_id === parentMessageId,
      `expected parent_message_id ${parentMessageId}, got ${message.parent_message_id}`
    );
  }
  assert(
    message.message_type === messageType,
    `expected message_type ${messageType}, got ${message.message_type}`
  );
  assert(
    message.delivery_state === deliveryState,
    `expected delivery_state ${deliveryState}, got ${message.delivery_state}`
  );
  assert(
    message.turn_id === turnId,
    `expected turn_id ${turnId}, got ${message.turn_id}`
  );
  assert(Array.isArray(message.text_entities), "expected text_entities array");
  assert(
    message.text_entities.length === textEntitiesLength,
    `expected ${textEntitiesLength} text_entities, got ${message.text_entities.length}`
  );
  assert(Array.isArray(message.media), "expected media array");
  assert(
    message.media.length === mediaLength,
    `expected ${mediaLength} media items, got ${message.media.length}`
  );
}

export async function withMockedDateNowAsync(nowMs, fn) {
  const originalNow = readFileSync(routeTestNowFile, "utf-8");
  writeFileSync(routeTestNowFile, String(nowMs));
  try {
    return await fn();
  } finally {
    writeFileSync(routeTestNowFile, originalNow);
  }
}

export function ensureAgentConfigDir(agentFolder) {
  const configDir = join(agentFolder, ".oysterun");
  mkdirSync(configDir, { recursive: true });
  return configDir;
}

export function writeAgentSharedConfig(agentFolder, payload) {
  writeFileSync(
    join(ensureAgentConfigDir(agentFolder), "config.json"),
    JSON.stringify(payload, null, 2)
  );
}

export function writeAgentLocalConfig(agentFolder, payload) {
  writeFileSync(
    join(ensureAgentConfigDir(agentFolder), "local.json"),
    JSON.stringify(payload, null, 2)
  );
}

export function makePortableSchedulerTarget({
  agentId,
  agentFolder,
  provider = "claude",
  model = "opus",
  permissionMode = "plan",
  approvalPolicy = "never",
  payload = {},
}) {
  mkdirSync(agentFolder, { recursive: true });
  portableSchedulerFixtureFolders.set(agentFolder, agentId);
  const setupSnapshot = {
    ...payload,
    provider,
    model,
    reasoning_effort: "high",
    agent_folder: agentFolder,
  };
  if (provider === "codex") {
    setupSnapshot.approval_policy = approvalPolicy;
  } else {
    setupSnapshot.permission_mode = permissionMode;
  }
  return {
    kind: "setup_snapshot",
    agent_id: agentId,
    setup_snapshot: setupSnapshot,
  };
}

export function readPortableSchedulersFile(agentFolder) {
  return JSON.parse(
    readFileSync(join(agentFolder, ".oysterun", "schedulers.json"), "utf-8")
  );
}

export async function restoreRouteDefaultBrowseRoot() {
  hostConfig.writeConfig({ default_browse_path: dirname(routeAgentFolderA) });
  const response = await fetch(
    `${routeTestServer.baseURL}/scheduler/schedules?refresh_browser_root=1`,
    { headers: { Authorization: `Bearer ${routeTestToken}` } }
  );
  assert(response.status === 200, `expected Browser Root refresh 200, got ${response.status}`);
}

export async function withRestoredProviderModelParams(fn) {
  const paramsPath = providerModelParams.getProviderModelParamsPath(tempConfigDir);
  const previous = readFileSync(paramsPath, "utf8");
  try {
    return await fn();
  } finally {
    writeFileSync(paramsPath, previous);
  }
}

export function writeBoundaryProviderCatalog(paramsPath) {
  const models = (ids) =>
    ids.map((id) => ({
      id,
      reasoning_effort_options: ["low", "medium", "high"],
      default_reasoning_effort: "high",
    }));
  mkdirSync(dirname(paramsPath), { recursive: true });
  writeFileSync(
    paramsPath,
    `${JSON.stringify({
      provider_models: {
        claude: {
          models: models([
            "opus",
            "sonnet",
            "haiku",
            "claude-opus-4-20250514",
            "claude-sonnet-4-20250514",
            "claude-haiku-4-5-20251001",
          ]),
        },
        codex: { models: models(["gpt-5.5", "gpt-5-codex"]) },
      },
    })}\n`
  );
}

export function prepareRouteCMatrixIntakeForProviderDelivery({
  hostSessionId,
  matrixUserId,
  matrixRoomId,
  txnId,
  serverEventId,
  text,
}) {
  const content = { msgtype: "m.text", body: text };
  registerRouteCOutboxCorrelation({
    hostSessionId,
    matrixUserId,
    matrixRoomId,
    txnId,
    eventType: "m.room.message",
    clientRequestId: `client-${txnId}`,
    clientContent: content,
  });
  recordRouteCSendResponse({
    matrixRoomId,
    txnId,
    responseBody: { event_id: serverEventId },
    forwardedContent: content,
  });
}

export function readJsonFile(path) {
  return JSON.parse(readFileSync(path, "utf-8"));
}

export function captureOptionalFile(path) {
  return existsSync(path) ? readFileSync(path, "utf-8") : null;
}

export function restoreOptionalFile(path, contents) {
  if (contents === null) {
    rmSync(path, { force: true });
    return;
  }
  writeFileSync(path, contents);
}

export function withTemporaryConfigDir(prefix, fn) {
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  const configDir = mkdtempSync(join(tmpdir(), prefix));
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const cleanup = () => {
    process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(configDir, { recursive: true, force: true });
  };
  try {
    const result = fn(configDir);
    if (result && typeof result.then === "function") {
      return result.finally(cleanup);
    }
    cleanup();
    return result;
  } catch (err) {
    cleanup();
    throw err;
  }
}

export function createFakeCodexModelDiscoverySpawn(pages, options = {}) {
  const requests = [];
  const notifications = [];
  const spawned = [];
  const spawnFn = (command, args) => {
    spawned.push({ command, args });
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = {
      writable: true,
      write(text) {
        const message = JSON.parse(text);
        if (message.id === undefined) {
          notifications.push(message);
          return true;
        }
        requests.push(message);
        setTimeout(() => {
          let result;
          if (message.method === "initialize") {
            result = {};
          } else if (message.method === "modelProvider/capabilities/read") {
            result = options.capabilities || { model_list: true };
          } else if (message.method === "model/list") {
            result = pages.shift();
          } else {
            result = {};
          }
          proc.stdout.emit(
            "data",
            `${JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              result,
            })}\n`
          );
        }, 0);
        return true;
      },
    };
    proc.kill = () => {
      proc.killed = true;
    };
    return proc;
  };
  return { spawnFn, requests, notifications, spawned };
}

export function createFakeClaudeAcpModelDiscoverySpawn(options = {}) {
  const requests = [];
  const notifications = [];
  const spawned = [];
  const sessionResult =
    options.sessionResult || {
      sessionId: "route-p105-session",
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "enum",
          currentValue: "claude-sonnet-4-20250514",
          options: [
            {
              id: "claude-sonnet-4-20250514",
              label: "Claude Sonnet 4",
            },
            {
              value: "claude-opus-4-20250514",
              name: "Claude Opus 4",
            },
          ],
        },
        {
          id: "permission-mode",
          category: "permission",
          options: ["default", "plan"],
        },
        {
          id: "effort",
          category: "thought_level",
          currentValue: "high",
          options: ["default", "low", "high"],
        },
      ],
    };
  const initializeResult =
    options.initializeResult || {
      protocolVersion: 1,
      agentInfo: { name: "fake-claude-acp" },
      agentCapabilities: { loadSession: true },
    };
  const spawnFn = (command, args, spawnOptions) => {
    spawned.push({ command, args, options: spawnOptions });
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = {
      writable: true,
      write(text) {
        const message = JSON.parse(text);
        if (message.id === undefined) {
          notifications.push(message);
          return true;
        }
        requests.push(message);
        setTimeout(() => {
          let result;
          if (message.method === "initialize") {
            result = initializeResult;
          } else if (message.method === "session/new") {
            result = sessionResult;
          } else if (message.method === "session/set_config_option") {
            const selectedModel = message.params.value;
            const opusSelected = selectedModel.includes("opus");
            result = {
              configOptions: sessionResult.configOptions.map((option) => {
                if (option.id === "model") {
                  return { ...option, currentValue: selectedModel };
                }
                if (option.id === "effort") {
                  return opusSelected
                    ? {
                        ...option,
                        currentValue: "default",
                        options: ["default", "medium", "max"],
                      }
                    : {
                        ...option,
                        currentValue: "high",
                        options: ["default", "low", "high"],
                      };
                }
                return option;
              }),
            };
          } else {
            result = {};
          }
          proc.stdout.emit(
            "data",
            `${JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              result,
            })}\n`
          );
        }, 0);
        return true;
      },
    };
    proc.kill = () => {
      proc.killed = true;
    };
    return proc;
  };
  return { spawnFn, requests, notifications, spawned };
}

export function withTempConfigDir(fn) {
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  const nextConfigDir = mkdtempSync(join(tmpdir(), "oysterun-host-config-"));
  process.env.OYSTERUN_CONFIG_DIR = nextConfigDir;
  try {
    return fn(nextConfigDir);
  } finally {
    process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(nextConfigDir, { recursive: true, force: true });
  }
}

export function runStackDashboardCredentialCli(args, env = {}) {
  return spawnSync(
    process.execPath,
    [join(__dirname, "..", "tool_scripts/stack_dashboard_credentials.mjs"), ...args],
    {
      cwd: join(__dirname, ".."),
      env: {
        ...process.env,
        ...env,
      },
      encoding: "utf8",
    }
  );
}

export function createFakeChildProcess() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdin = {
    writable: true,
    writes: [],
    write(chunk) {
      this.writes.push(chunk);
    },
    end() {
      this.writable = false;
    },
  };
  proc.kills = [];
  proc.kill = (signal) => {
    proc.kills.push(signal || null);
  };
  return proc;
}

export function createManagedLifecycleChildProcess({
  exitOnEnd = false,
  exitSignals = [],
} = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kills = [];
  const watchedSignals = new Set(exitSignals.map((signal) => signal || null));
  let exited = false;

  const emitExit = (code = 0, signal = null) => {
    if (exited) return;
    exited = true;
    queueMicrotask(() => proc.emit("exit", code, signal));
  };

  proc.stdin = {
    writable: true,
    writes: [],
    write(chunk) {
      this.writes.push(chunk);
    },
    end() {
      this.writable = false;
      if (exitOnEnd) {
        emitExit(0, null);
      }
    },
  };
  proc.kill = (signal) => {
    const normalizedSignal = signal || null;
    proc.kills.push(normalizedSignal);
    proc.stdin.writable = false;
    if (watchedSignals.has(normalizedSignal)) {
      emitExit(0, normalizedSignal);
    }
  };
  proc.emitManagedExit = emitExit;
  return proc;
}

export function answerRecordingClaudeAcpReadiness(proc) {
  const write = proc.stdin.write.bind(proc.stdin);
  proc.stdin.write = (chunk) => {
    write(chunk);
    let message;
    try {
      message = JSON.parse(String(chunk));
    } catch {
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(message, "id") || !message.method) return;
    let result = null;
    if (message.method === "initialize") {
      result = { capabilities: { loadSession: true } };
    } else if (message.method === "session/new" || message.method === "session/load") {
      result = {
        sessionId: proc.claudeProviderSessionId || message.params?.sessionId || `claude-recording-${randomUUID()}`,
        configOptions: [],
      };
    } else if (message.method === "session/set_config_option" || message.method === "session/set_mode") {
      result = {};
    }
    if (result) setImmediate(() => emitJsonLine(proc, { jsonrpc: "2.0", id: message.id, result }));
  };
}

export function createRecordingClaudeAdapter() {
  const spawnCalls = [];
  const starts = [];
  const sentMessages = [];
  const interrupts = [];
  const adapter = new ClaudeCodeAdapter({
    command: "claude",
    spawnFn: (command, args, options) => {
      const proc = createManagedLifecycleChildProcess({
        exitOnEnd: true,
        exitSignals: ["SIGTERM", "SIGKILL"],
      });
      answerRecordingClaudeAcpReadiness(proc);
      spawnCalls.push({ command, args, options, proc });
      return proc;
    },
  });
  const startSession = adapter.startSession.bind(adapter);
  adapter.startSession = (opts) => {
    starts.push({ ...opts });
    return startSession(opts);
  };
  const sendMessage = adapter.sendMessage.bind(adapter);
  adapter.sendMessage = (session, payload) => {
    sentMessages.push({
      sessionId: session.id,
      text: payload.text,
    });
    return sendMessage(session, payload);
  };
  const interruptSession = adapter.interruptSession.bind(adapter);
  adapter.interruptSession = (session) => {
    interrupts.push(session.id);
    return interruptSession(session);
  };
  return { adapter, spawnCalls, starts, sentMessages, interrupts };
}

export function createRecordingCodexAdapter() {
  const spawnCalls = [];
  const starts = [];
  const sentMessages = [];
  const interrupts = [];
  const adapter = new CodexAppServerAdapter({
    command: "codex",
    spawnFn: (command, args, options) => {
      const proc = createManagedLifecycleChildProcess({
        exitSignals: ["SIGTERM", "SIGKILL"],
      });
      spawnCalls.push({ command, args, options, proc });
      return proc;
    },
  });
  const startSession = adapter.startSession.bind(adapter);
  adapter.startSession = (opts) => {
    starts.push({ ...opts });
    return startSession(opts);
  };
  const sendMessage = adapter.sendMessage.bind(adapter);
  adapter.sendMessage = (session, payload) => {
    sentMessages.push({
      sessionId: session.id,
      text: payload.text,
    });
    return sendMessage(session, payload);
  };
  const interruptSession = adapter.interruptSession.bind(adapter);
  adapter.interruptSession = (session) => {
    interrupts.push(session.id);
    return interruptSession(session);
  };
  return { adapter, spawnCalls, starts, sentMessages, interrupts };
}

export function createManagedSessionManager(managerOptions = {}) {
  const claude = createRecordingClaudeAdapter();
  const codex = createRecordingCodexAdapter();
  return {
    claude,
    codex,
    manager: new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claude.adapter,
      codexAdapter: codex.adapter,
      providerTrust: createNoopProviderTrust(),
      ...managerOptions,
    }),
  };
}

export function createNoopProviderTrust(overrides = {}) {
  const trusted = (options = {}) => ({
    contract: providerTrust.PROVIDER_TRUST_CONTRACT,
    provider: options.provider || "claude",
    supported: ["claude", "codex"].includes(options.provider || "claude"),
    agent_root_realpath: options.cwd ? realpathSync(options.cwd) : null,
    config_path: null,
    status: "trusted",
    reason: "test_noop_provider_trust",
    error_code: null,
    warning: null,
    raw_secret_material_exposed: false,
  });
  return {
    getStatus:
      typeof overrides.getStatus === "function" ? overrides.getStatus : trusted,
  };
}

export function boundaryProductSkillRootsWithMirror() {
  const sourceRoot = resolve(__dirname, "..", "skills");
  const codexMirrorRoot = mkdtempSync(join(tmpdir(), "oysterun-skill-mirror-"));
  for (const skillName of P54_PRODUCT_SKILLS) {
    cpSync(join(sourceRoot, skillName), join(codexMirrorRoot, skillName), { recursive: true });
  }
  return {
    sourceRoot,
    codexMirrorRoot,
    hostAssetRoot: resolve(__dirname, "assets", "product-skills"),
  };
}

export function buildProductSkillFixtureSource(
  skillName,
  body = `# ${skillName}\n\nProduct skill fixture.\n`
) {
  return [
    "---",
    `name: ${skillName}`,
    `description: Test fixture for ${skillName}.`,
    "---",
    "",
    body.trim(),
    "",
  ].join("\n");
}

export function writeP181PackagedOysterunSkillSource(hostAssetRoot) {
  const aggregateRoot = join(hostAssetRoot, "Oysterun");
  mkdirSync(join(aggregateRoot, "modules"), { recursive: true });
  writeFileSync(
    join(aggregateRoot, "SKILL.md"),
    buildProductSkillFixtureSource(
      "oysterun",
      [
        "# Oysterun",
        "",
        "<!-- oysterun-skill-set: true -->",
        "",
        ...P54_PRODUCT_SKILLS.map(
          (skillName) => `- modules/${skillName}/SKILL.md`
        ),
      ].join("\n")
    )
  );
  for (const skillName of P54_PRODUCT_SKILLS) {
    const moduleRoot = join(aggregateRoot, "modules", skillName);
    mkdirSync(moduleRoot, { recursive: true });
    writeFileSync(
      join(moduleRoot, "SKILL.md"),
      buildProductSkillFixtureSource(
        skillName,
        `# ${skillName}\n\nPackaged P181 module fixture.`
      )
    );
  }
  return aggregateRoot;
}

export function emitClaudeInit(proc, sessionId) {
  // P348 R5: the recording runner answers readiness itself (answerRecordingClaudeAcpReadiness); this names the
  // provider session it reports.
  proc.claudeProviderSessionId = sessionId;
}

export function collectJsonRpcWrites(proc) {
  return proc.stdin.writes.map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

export function hasAcpCancelForSession(proc, sessionId) {
  return collectJsonRpcWrites(proc).some((entry) => {
    return entry.method === "session/cancel" && entry.params?.sessionId === sessionId;
  });
}

export function hasWrittenJsonRpcRequest(proc, id) {
  return collectJsonRpcWrites(proc).some((entry) => entry.method && entry.id === id);
}

export async function waitForJsonRpcWrite(proc, method, ticks = 50) {
  for (let tick = 0; tick < ticks; tick += 1) {
    if (collectJsonRpcWrites(proc).some((entry) => entry.method === method)) return;
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
  }
}

export function flushScriptedJsonLines(proc) {
  while (proc.scriptedJsonLines?.length) {
    const next = proc.scriptedJsonLines[0];
    if (Object.prototype.hasOwnProperty.call(next, "id") && !next.method && !hasWrittenJsonRpcRequest(proc, next.id)) {
      return;
    }
    proc.scriptedJsonLines.shift();
    proc.stdout.emit("data", Buffer.from(`${JSON.stringify(next)}\n`));
  }
}

export function emitJsonLine(proc, payload) {
  if (!proc.scriptedJsonLines) {
    proc.scriptedJsonLines = [];
    const write = proc.stdin.write.bind(proc.stdin);
    proc.stdin.write = (chunk) => {
      const written = write(chunk);
      setImmediate(() => flushScriptedJsonLines(proc));
      return written;
    };
  }
  proc.scriptedJsonLines.push(payload);
  flushScriptedJsonLines(proc);
}

export function assertCodexAcceptedControlStuckTrapReminder(
  event,
  command = p115CodexStuckTrapCommand
) {
  assert(event, "expected Codex accepted-control failure event");
  const text = event.error || "";
  assert(
    text.includes(command),
    `expected exact original command in reminder: ${text}`
  );
  assert(
    text.includes("stop and resume the session"),
    `expected stop/resume recommendation: ${text}`
  );
  assert(
    text.includes("hard-gating/stuck behavior"),
    `expected hard-gating/stuck wording: ${text}`
  );
  assert(
    text.includes("no-follow-through"),
    `expected no-follow-through wording: ${text}`
  );
  assert(
    text.includes("visible error"),
    `expected visible error wording: ${text}`
  );
  assert(
    text.includes("does not count as provider functionality PASS under Q26"),
    `expected Q26 non-PASS wording: ${text}`
  );
  assert(
    event.context?.original_command_text === command,
    `expected original command context, got ${JSON.stringify(event.context)}`
  );
  assert(
    event.context?.stuck_trap_reminder === true &&
      event.context?.fail_visible_reminder === true &&
      event.context?.provider_functionality_pass === false,
    `expected stuck-trap reminder context, got ${JSON.stringify(event.context)}`
  );
}

export function assertCodexFailedLifecycleCarriesControlFailureReminder(
  event,
  command = p115CodexStuckTrapCommand
) {
  assert(event, "expected Codex accepted-control failed lifecycle event");
  assert(event.type === "turn.completed", `expected turn.completed, got ${event.type}`);
  assert(event.status === "failed", `expected failed lifecycle, got ${event.status}`);
  assert(
    event.control_response_failure === true,
    "expected lifecycle to be marked as control_response_failure"
  );
  const surfaces = [event.error, event.display_text, event.body, event.text, event.semantic_body];
  for (const value of surfaces) {
    assert(
      typeof value === "string" && value.includes(command),
      `expected lifecycle surface to preserve exact command: ${value}`
    );
    assert(
      value.includes("stop and resume the session"),
      `expected lifecycle surface to preserve stop/resume recommendation: ${value}`
    );
    assert(
      value.includes("hard-gating/stuck behavior"),
      `expected lifecycle surface to preserve hard-gating/stuck wording: ${value}`
    );
    assert(
      value.includes("no-follow-through"),
      `expected lifecycle surface to preserve no-follow-through wording: ${value}`
    );
    assert(
      value.includes("visible error"),
      `expected lifecycle surface to preserve visible-error wording: ${value}`
    );
    assert(
      value.includes("does not count as provider functionality PASS under Q26"),
      `expected lifecycle surface to preserve Q26 non-PASS wording: ${value}`
    );
  }
  assert(
    event.context?.original_command_text === command &&
      event.context?.stuck_trap_reminder === true &&
      event.context?.fail_visible_reminder === true &&
      event.context?.provider_functionality_pass === false,
    `expected lifecycle context to preserve reminder metadata: ${JSON.stringify(
      event.context
    )}`
  );
}

export function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

export async function waitForCondition(label, predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

export function readLegacyTranscriptOrEmpty({
  sessionId,
  agentFolder = routeAgentFolderA,
  agentId = "route-agent-a",
}) {
  try {
    return transcriptManager.getTranscript(agentFolder, agentId, sessionId);
  } catch (err) {
    if (err?.code === "ENOENT" || /transcript/i.test(err?.message || "")) {
      return [];
    }
    throw err;
  }
}

export async function waitForHealth(baseURL) {
  const deadline = Date.now() + 15000;
  let lastError = "health check timed out";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseURL}/health`);
      if (response.ok) return;
      lastError = `health returned ${response.status}`;
    } catch (err) {
      lastError = err.message;
    }
    await delay(250);
  }
  throw new Error(lastError);
}

export function buildBoundaryRouteTestServerEnv(port, extraEnv = {}) {
  return stripBoundaryTestInheritedEnv({
    PATH: `${fakeProviderBinDir}:${process.env.PATH || ""}`,
    // P558: a test that fixes the Host time zone (TZ) passes it to the Host it starts.
    ...(process.env.TZ ? { TZ: process.env.TZ } : {}),
    HOME: tempHomeDir,
    CODEX_HOME: join(tempHomeDir, ".codex"),
    OYSTERUN_CONFIG_DIR: tempConfigDir,
    OYSTERUN_PORT: String(port),
    // P744: the websites-only port, away from the port + N of the other test Hosts.
    OYSTERUN_SITE_PORT: String(port + 10000),
    OYSTERUN_REPO_ROOT: resolve(__dirname, ".."),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_TEST_CLAUDE_AUTH_STATE_FILE: fakeClaudeAuthStatePath,
    OYSTERUN_TEST_CLAUDE_ACP_RUNNER_PATH: fakeClaudeAcpRunnerPath,
    ...extraEnv,
  });
}

export async function startHostServerForRouteTests(port, extraEnv = {}) {
  writeBoundaryProviderCatalog(providerModelParams.getProviderModelParamsPath(tempConfigDir));
  const logs = [];
  const child = spawn("node", ["server.mjs"], {
    cwd: __dirname,
    env: buildBoundaryRouteTestServerEnv(port, extraEnv),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

  const baseURL = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseURL);
  } catch (err) {
    child.kill("SIGTERM");
    throw new Error(`Server failed to start: ${err.message}\n${logs.join("")}`);
  }

  const env = buildBoundaryRouteTestServerEnv(port, extraEnv);
  const siteURL = `http://127.0.0.1:${env.OYSTERUN_SITE_PORT}`;
  return { child, baseURL, siteURL, logs };
}

export async function stopHostServerForRouteTests(server) {
  if (!server?.child || server.child.killed) return;
  server.child.kill("SIGTERM");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null || server.child.signalCode !== null)
      return;
    await delay(100);
  }
  server.child.kill("SIGKILL");
}

export async function createDashboardToken(baseURL) {
  const response = await fetch(`${baseURL}/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      username: TEST_DASHBOARD_USER,
      password: TEST_DASHBOARD_PASSWORD,
    }),
  });
  const body = await response.json();
  if (!response.ok || !body.token) {
    throw new Error(`Dashboard login failed: ${JSON.stringify(body)}`);
  }
  return body.token;
}

export async function createDashboardSession(baseURL) {
  const response = await fetch(`${baseURL}/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      username: TEST_DASHBOARD_USER,
      password: TEST_DASHBOARD_PASSWORD,
    }),
  });
  const body = await response.json();
  if (!response.ok || !body.token) {
    throw new Error(`Dashboard login failed: ${JSON.stringify(body)}`);
  }
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("Dashboard login did not return a session cookie");
  }
  const cookie = setCookie.split(";")[0];
  if (!cookie) {
    throw new Error(
      `Dashboard login returned an invalid session cookie: ${setCookie}`
    );
  }
  return {
    token: body.token,
    cookie,
    setCookie,
  };
}

export async function fetchDashboardJson(baseURL, path, token) {
  const response = await fetch(`${baseURL}${path}`, {
    headers: token
      ? {
          Authorization: `Bearer ${token}`,
        }
      : {},
  });
  return {
    status: response.status,
    body: await response.json(),
  };
}

export async function fetchDashboardPostJson(baseURL, path, token, body) {
  const response = await fetch(`${baseURL}${path}`, {
    method: "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: await response.json(),
  };
}

export function buildCompleteSessionSetupBody({
  agent_id,
  agent_folder,
  provider = "claude",
  model,
  permission_mode,
  approval_policy,
  ...rest
}) {
  const runtimeOverrides = { provider };
  if (model !== undefined) runtimeOverrides.model = model;
  if (permission_mode !== undefined)
    runtimeOverrides.permissionMode = permission_mode;
  if (approval_policy !== undefined)
    runtimeOverrides.approvalPolicy = approval_policy;
  const resolved = resolveAgentRuntimeConfig(agent_folder, runtimeOverrides);
  const body = {
    agent_id,
    agent_folder,
    provider,
    ...rest,
    model: model ?? resolved.runtime.model,
  };
  if (resolved.runtime.provider === "codex") {
    body.approval_policy = approval_policy ?? resolved.runtime.approvalPolicy;
    if (!body.approval_policy) {
      throw new Error(
        "Complete Codex session setup body requires approval_policy"
      );
    }
  } else {
    body.permission_mode = permission_mode ?? resolved.runtime.permissionMode;
    if (!body.permission_mode) {
      throw new Error(
        `Complete ${resolved.runtime.provider} session setup body requires permission_mode`
      );
    }
  }
  if (!body.model) {
    throw new Error(
      `Complete ${resolved.runtime.provider} session setup body requires model`
    );
  }
  return body;
}

export function buildRouteTestProductSessionSetupBody(overrides = {}) {
  const provider = overrides.provider || "claude";
  const commandKey = provider === "codex" ? "codex_command" : "claude_command";
  hostConfig.writeConfig({ [commandKey]: provider });
  return buildCompleteSessionSetupBody({
    provider,
    ...overrides,
  });
}

export async function startRouteControlResponseFixtureSession({
  baseURL,
  token,
  agentId = "route-agent-a",
  agentFolder = routeAgentFolderA,
}) {
  const previousHostDebugConfig = captureOptionalFile(hostDebugConfigPath);
  let startResponse = null;
  try {
    hostConfig.writeConfig({
      provider_permission: {
        debug_mode_dropdown_enable: true,
      },
    });
    startResponse = await fetch(`${baseURL}/session/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        buildCompleteSessionSetupBody({
          agent_id: agentId,
          agent_folder: agentFolder,
          provider: "claude",
          permission_mode: "default",
          confirm_beta_provider_permission_mode: true,
        })
      ),
    });
  } finally {
    restoreOptionalFile(hostDebugConfigPath, previousHostDebugConfig);
  }
  const started = await startResponse.json();
  assert(
    startResponse.status === 200,
    `expected session/start 200, got ${startResponse.status}`
  );

  const sendResponse = await fetch(`${baseURL}/session/send`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      session_id: started.session_id,
      text: "[emit-control-request]",
      nickname: "Owner",
    }),
  });
  assert(
    sendResponse.status === 200,
    `expected session/send 200, got ${sendResponse.status}`
  );

  const statusBody = await waitForCondition(
    "pending control request for routec control response",
    async () => {
      const response = await fetchDashboardJson(
        baseURL,
        `/session/status?session_id=${encodeURIComponent(started.session_id)}`,
        token
      );
      if (response.status !== 200) return null;
      if (!Array.isArray(response.body.pending_control_requests)) return null;
      if (response.body.pending_control_requests.length === 0) return null;
      return response.body;
    }
  );

  return {
    started,
    pendingRequest: statusBody.pending_control_requests[0],
  };
}

export function ensureRouteCMatrixControlBinding({
  sessionId,
  agentId,
  sessionName = null,
  provider = null,
}) {
  const binding = createRouteCMatrixRoomBinding({
    session: {
      id: sessionId,
      sessionName,
      provider,
    },
    agentId,
  });
  ensureRouteCMatrixRoomStorage({ binding });
  return binding;
}

export function routeCTestRespond(res, status, body) {
  return {
    status,
    body,
    headers: res.headers || {},
  };
}

export function routeCTestResponse() {
  return {
    headers: {},
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
  };
}

export async function createRouteCMatrixFacadeHarness({
  binding,
  provider = "claude",
}) {
  const providerDeliveries = [];
  const session = {
    id: binding.host_session_id,
    agentId: binding.host_agent_id,
    provider,
    sessionName: `${binding.host_session_id}-facade-session`,
  };
  const facade = createRouteCMatrixFacade({
    sessionManager: {
      getSession: (sessionId) => (sessionId === session.id ? session : null),
      deliverRouteCMatrixUserEventToProvider: (delivery) => {
        providerDeliveries.push(delivery);
        return {
          status: "test_provider_delivery_queued",
          delivered: true,
          provider: session.provider,
          provider_delivery_claimed: true,
          foundation_pass_claimed: true,
        };
      },
    },
  });
  const bootstrap = await facade.handleBootstrap({
    req: {
      method: "POST",
      headers: {
        host: "routec.test",
      },
    },
    res: routeCTestResponse(),
    claims: { _dashboardAuth: true, user_id: "routec-boundary-test" },
    body: {
      session_id: binding.host_session_id,
      matrix_room_id: binding.matrix_room_id,
      matrix_user_id: binding.matrix_user_id,
    },
    respond: routeCTestRespond,
  });
  assert(
    bootstrap.status === 200,
    `expected facade bootstrap 200, got ${bootstrap.status}`
  );
  assert(
    bootstrap.body.binding.matrix_room_id === binding.matrix_room_id,
    "expected bootstrap to preserve Matrix room id"
  );
  assert(
    typeof bootstrap.body.session.accessToken === "string",
    "expected facade access token"
  );
  return {
    facade,
    session,
    bootstrap: bootstrap.body,
    accessToken: bootstrap.body.session.accessToken,
    providerDeliveries,
  };
}

export async function routeCMatrixFacadeRequest({
  facade,
  accessToken,
  method,
  path,
  body = null,
  rawBody = null,
  headers = {},
  req = null,
}) {
  const url = new URL(`http://routec.test${path}`);
  const request = req || {};
  request.method = method;
  request.headers = {
    ...(request.headers || {}),
    ...headers,
    ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    host: "routec.test",
  };
  return facade.handleMatrixRequest({
    req: request,
    res: routeCTestResponse(),
    url,
    path: url.pathname,
    respond: routeCTestRespond,
    readBody: async () => body,
    readRawBody: async () => {
      if (Buffer.isBuffer(rawBody)) return rawBody;
      if (rawBody !== null && rawBody !== undefined) {
        return Buffer.from(rawBody);
      }
      if (Buffer.isBuffer(body)) return body;
      if (body === null || body === undefined) return Buffer.alloc(0);
      return Buffer.from(JSON.stringify(body));
    },
  });
}

export async function routeCMatrixTranscriptPreviewRequest({
  facade,
  sessionId,
  mode = "resume",
  limit,
  claims = { _dashboardAuth: true, user_id: "routec-boundary-test" },
}) {
  const url = new URL(
    "http://routec.test/routec/matrix/session-transcript-preview"
  );
  if (sessionId !== undefined) url.searchParams.set("session_id", sessionId);
  if (mode !== undefined) url.searchParams.set("mode", mode);
  if (limit !== undefined) url.searchParams.set("limit", String(limit));
  return facade.handleSessionSetupTranscriptPreview({
    url,
    res: routeCTestResponse(),
    claims,
    respond: routeCTestRespond,
  });
}

export function buildRouteCMatrixSemanticSearchContent(category, body) {
  return {
    msgtype: "m.text",
    body,
    [TEST_OYSTERUN_SEMANTIC_NAMESPACE]: {
      schema_version: 1,
      semantic_type: category,
      semantic_category: category,
      body_fallback_present: true,
    },
  };
}

export function recordRouteCMatrixReadAuthorityTestMessage({
  binding,
  txnId,
  content,
  eventType = "m.room.message",
  senderMatrixUserId = null,
  senderActorKey = null,
}) {
  const eventId = `$routec_read_authority_${createHash("sha256")
    .update(
      JSON.stringify({
        room_id: binding.matrix_room_id,
        txn_id: txnId,
        event_type: eventType,
        content,
      })
    )
    .digest("hex")
    .slice(0, 32)}`;
  const proof = recordRouteCMatrixReadAuthorityEvent({
    binding,
    eventId,
    eventType,
    senderMatrixUserId,
    senderActorKey,
    content,
    txnId,
  });
  assert(
    proof.recorded === true,
    `expected read authority record proof, got ${JSON.stringify(proof)}`
  );
  assert(
    proof.read_authority_source ===
      ROUTEC_MATRIX_READ_AUTHORITY_MEMORY_CACHE_SOURCE,
    "expected Host Matrix memory cache write proof"
  );
  assert(
    proof.storage_adapter_call_graph_used === false,
    "read authority test seed must not use storage adapter call graph"
  );
  return eventId;
}

export async function writeRouteCMatrixStorageMessage({
  binding,
  txnId,
  content,
  eventType = "m.room.message",
  senderMatrixUserId = null,
  senderActorKey = null,
  tokenRecord = null,
}) {
  const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
  const encodedTxnId = encodeURIComponent(txnId);
  const encodedEventType = encodeURIComponent(eventType);
  const path = `/_matrix/client/v3/rooms/${encodedRoomId}/send/${encodedEventType}/${encodedTxnId}`;
  const result = await handleRouteCMatrixStorageRequest({
    req: { method: "PUT" },
    path,
    url: new URL(`http://routec.test${path}`),
    body: content,
    binding,
    senderMatrixUserId,
    senderActorKey,
    tokenRecord,
  });
  assert(
    result.status === 200,
    `expected Matrix storage write status 200, got ${result.status}`
  );
  assert(
    typeof result.body.event_id === "string",
    "expected Matrix storage write event_id"
  );
  return result.body.event_id;
}

export async function readRouteCMatrixStorageEvent({ binding, eventId }) {
  const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
  const encodedEventId = encodeURIComponent(eventId);
  const path = `/_matrix/client/v3/rooms/${encodedRoomId}/event/${encodedEventId}`;
  const result = await handleRouteCMatrixStorageRequest({
    req: { method: "GET" },
    path,
    url: new URL(`http://routec.test${path}`),
    body: null,
    binding,
  });
  assert(
    result.status === 200,
    `expected Matrix storage event read status 200, got ${result.status}`
  );
  return result.body;
}

export async function readRouteCMatrixStorageContext({
  binding,
  eventId,
  roomId = binding.matrix_room_id,
  limit,
}) {
  const encodedRoomId = encodeURIComponent(roomId);
  const encodedEventId = encodeURIComponent(eventId);
  const path = `/_matrix/client/v3/rooms/${encodedRoomId}/context/${encodedEventId}`;
  const url = new URL(`http://routec.test${path}`);
  if (limit !== undefined) url.searchParams.set("limit", String(limit));
  return handleRouteCMatrixStorageRequest({
    req: { method: "GET" },
    path,
    url,
    body: null,
    binding,
  });
}

export async function readRouteCMatrixStorageTimeline({ binding, limit = 100 }) {
  const filter = encodeURIComponent(
    JSON.stringify({ room: { timeline: { limit } } })
  );
  const path = `/_matrix/client/v3/sync?filter=${filter}`;
  const result = await handleRouteCMatrixStorageRequest({
    req: { method: "GET" },
    path: "/_matrix/client/v3/sync",
    url: new URL(`http://routec.test${path}`),
    body: null,
    binding,
  });
  assert(
    result.status === 200,
    `expected Matrix storage sync status 200, got ${result.status}`
  );
  const room = result.body.rooms.join[binding.matrix_room_id];
  assert(room, "expected bound Matrix room in sync response");
  return room.timeline.events;
}

export function routeCTestSyncToken(seq) {
  return `routec_s${seq}`;
}

export async function readRouteCMatrixStorageSync({
  binding,
  since = null,
  timeout = null,
  limit = 100,
  req = null,
}) {
  const filter = encodeURIComponent(
    JSON.stringify({ room: { timeline: { limit } } })
  );
  const url = new URL(`http://routec.test/_matrix/client/v3/sync?filter=${filter}`);
  if (since !== null) url.searchParams.set("since", since);
  if (timeout !== null) url.searchParams.set("timeout", String(timeout));
  return handleRouteCMatrixStorageRequest({
    req: req || { method: "GET" },
    path: "/_matrix/client/v3/sync",
    url,
    body: null,
    binding,
  });
}

export async function routeCTestPromiseState(promise, delayMs = 10) {
  return Promise.race([
    promise.then(
      () => "settled",
      () => "rejected"
    ),
    new Promise((resolve) => setTimeout(() => resolve("pending"), delayMs)),
  ]);
}

export function writeRouteCMatrixStorageFixtureStore({
  storagePath,
  nextStreamSeq = 100,
  updatedAt = "2026-01-02T00:00:00.000Z",
}) {
  mkdirSync(dirname(storagePath), { recursive: true });
  writeFileSync(
    storagePath,
    JSON.stringify(
      {
        schema_version: ROUTEC_MATRIX_STORAGE_SCHEMA_VERSION,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: updatedAt,
        next_stream_seq: nextStreamSeq,
        rooms: {},
        events_by_id: {},
        txn_to_event_id: {},
      },
      null,
      2
    ) + "\n"
  );
}

export function writeRouteCMatrixStorageMissingRoomDelta({
  storagePath,
  recordedAt,
  nextStreamSeqBefore,
  nextStreamSeqAfter,
  roomId = "!oysterun-routec-missing-room:oysterun.local",
}) {
  const record = {
    schema_version: ROUTEC_MATRIX_STORAGE_SCHEMA_VERSION,
    delta_schema_version: ROUTEC_MATRIX_STORAGE_DELTA_SCHEMA_VERSION,
    recorded_at: recordedAt,
    routec_matrix_storage_delta_persistence: true,
    full_store_json_stringify_per_batch_eliminated: true,
    storage_path_hash: createHash("sha256").update(storagePath).digest("hex"),
    next_stream_seq_before: nextStreamSeqBefore,
    next_stream_seq_after: nextStreamSeqAfter,
    mutation_count: 1,
    created_rooms: [],
    events: [
      {
        txn_key: `${roomId}\u001fm.room.message\u001fmissing-room-txn`,
        event: {
          type: "m.room.message",
          room_id: roomId,
          sender: "@oysterun-missing-room:oysterun.local",
          content: { msgtype: "m.text", body: "missing room delta event" },
          event_id: "$missing_room_delta_event",
          origin_server_ts: Date.parse(recordedAt),
          unsigned: {
            transaction_id: "missing-room-txn",
            routec_host_owned_matrix_storage: true,
          },
          routec_stream_seq: nextStreamSeqAfter - 1,
        },
      },
    ],
  };
  writeFileSync(`${storagePath}.delta.jsonl`, `${JSON.stringify(record)}\n`);
  return record;
}

export async function withRouteCMatrixStoragePath(storagePath, fn) {
  const previousPath = process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH;
  process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = storagePath;
  try {
    return await fn();
  } finally {
    if (previousPath === undefined) {
      delete process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH;
    } else {
      process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = previousPath;
    }
  }
}

export async function importFreshRouteCMatrixStorageAdapter(label) {
  return import(`./routec-matrix-storage-adapter.mjs?${label}=${Date.now()}`);
}

export function getRequiredRouteCActor(binding, actorKey) {
  const actor = getRouteCMatrixActorByKey(binding, actorKey);
  assert(actor, `expected Route C Matrix actor ${actorKey}`);
  return actor;
}

export async function routeCMatrixBodyKeywordSearch({
  binding,
  searchTerm,
  limit,
  rooms,
  senders,
  nextBatch,
}) {
  const path = "/_matrix/client/v3/search";
  const url = new URL(`http://routec.test${path}`);
  if (nextBatch !== undefined) {
    url.searchParams.set("next_batch", nextBatch);
  }
  const filter = {};
  if (limit !== undefined) filter.limit = limit;
  if (rooms !== undefined) filter.rooms = rooms;
  if (senders !== undefined) filter.senders = senders;
  return handleRouteCMatrixStorageRequest({
    req: { method: "POST" },
    path,
    url,
    body: {
      search_categories: {
        room_events: {
          search_term: searchTerm,
          order_by: "recent",
          filter,
        },
      },
    },
    binding,
  });
}

export async function seedRouteCMatrixBranchCopySource({
  sessionId,
  agentId = "route-agent-a",
  sessionName = `${sessionId}-name`,
  provider = "claude",
  entries,
}) {
  const binding = ensureRouteCMatrixControlBinding({
    sessionId,
    agentId,
    sessionName,
    provider,
  });
  const committed = [];
  for (const [index, entry] of entries.entries()) {
    const actorKey = entry.actorKey || "human";
    const actor = getRequiredRouteCActor(binding, actorKey);
    const eventId = await writeRouteCMatrixStorageMessage({
      binding,
      txnId: `${sessionId}-branch-copy-source-${index}`,
      content: entry.content,
      senderMatrixUserId: actorKey === "human" ? null : actor.matrix_user_id,
      senderActorKey: actorKey === "human" ? null : actor.actor_key,
    });
    committed.push({ eventId, actorKey, content: entry.content });
  }
  return { binding, committed };
}

export function assertMatrixProductTranscriptContract(body) {
  assert(
    body.committed_transcript_truth === "matrix_room_timeline",
    `expected Matrix transcript truth, got ${body.committed_transcript_truth}`
  );
  assert(
    body.host_db_transcript_product_truth === false,
    "product transcript route must not claim Host DB product truth"
  );
  assert(
    body.transcript_surface_classification === "product_matrix_path",
    `expected product_matrix_path transcript surface, got ${body.transcript_surface_classification}`
  );
  assert(
    body.matrix_product_transcript_truth === true,
    "expected product transcript route to declare Matrix product truth"
  );
  assert(
    body.legacy_debug_transcript_read === false,
    "product transcript route must not be a legacy debug transcript read"
  );
  assert(
    body.product_legacy_transcript_caller_allowed === false,
    "product transcript route must reject legacy transcript product callers"
  );
  assert(
    body.matrix_transcript_read?.host_db_transcript_product_truth === false,
    "expected Matrix read proof to reject Host DB product truth"
  );
  assert(
    body.matrix_transcript_read?.host_owned_matrix_json_timeline_read === true,
    "expected Host-owned Matrix JSON timeline read proof"
  );
}

export function buildRouteCMatrixTranscriptContent({
  body,
  semanticType,
  messageId = null,
  parentMessageId = null,
  turnId = null,
  lifecycle = null,
  sourceUserEventId = null,
  targetUserEventId = null,
  providerId = null,
  providerTurnId = null,
  providerTurnIdKind = null,
  providerRuntimeEventIndex = null,
  providerCompletionMarker = null,
  providerCompletionState = null,
  providerCompletionStatus = null,
  providerCompletionSuccess = null,
  providerCompletionTurnId = null,
  linkAnnotations = [],
  contentLinkAnnotations = [],
  media = [],
  info = null,
}) {
  return {
    msgtype: "m.text",
    body,
    ...(info ? { info } : {}),
    ...(contentLinkAnnotations.length > 0
      ? { link_annotations: contentLinkAnnotations }
      : {}),
    [TEST_OYSTERUN_SEMANTIC_NAMESPACE]: {
      schema_version: 1,
      semantic_type: semanticType,
      semantic_category: semanticType,
      body_fallback_present: true,
      ...(lifecycle ? { lifecycle } : {}),
      ...(messageId ? { message_id: messageId, semantic_id: messageId } : {}),
      ...(parentMessageId ? { parent_message_id: parentMessageId } : {}),
      ...(turnId ? { turn_id: turnId } : {}),
      ...(sourceUserEventId ? { source_user_event_id: sourceUserEventId } : {}),
      ...(targetUserEventId ? { target_user_event_id: targetUserEventId } : {}),
      ...(providerId ? { provider_id: providerId, provider: providerId } : {}),
      ...(providerTurnId ? { provider_turn_id: providerTurnId } : {}),
      ...(providerTurnIdKind ? { provider_turn_id_kind: providerTurnIdKind } : {}),
      ...(providerRuntimeEventIndex
        ? { provider_runtime_event_index: providerRuntimeEventIndex }
        : {}),
      ...(providerCompletionMarker
        ? { provider_completion_marker: providerCompletionMarker }
        : {}),
      ...(providerCompletionState
        ? { provider_completion_state: providerCompletionState }
        : {}),
      ...(providerCompletionStatus
        ? { provider_completion_status: providerCompletionStatus }
        : {}),
      ...(typeof providerCompletionSuccess === "boolean"
        ? { provider_completion_success: providerCompletionSuccess }
        : {}),
      ...(providerCompletionTurnId
        ? { provider_completion_turn_id: providerCompletionTurnId }
        : {}),
      ...(linkAnnotations.length > 0
        ? { link_annotations: linkAnnotations }
        : {}),
      ...(media.length > 0 ? { multi_media_attachments: media } : {}),
    },
  };
}

export async function seedRouteCMatrixTranscriptRows({
  sessionId,
  agentId = "route-agent-a",
  sessionName = `${sessionId}-name`,
  provider = "claude",
  rows,
}) {
  const binding = ensureRouteCMatrixControlBinding({
    sessionId,
    agentId,
    sessionName,
    provider,
  });
  for (const [index, row] of rows.entries()) {
    const actorKey =
      row.actorKey ||
      (row.role === "user" ? "human" : `assistant:${provider}`);
    const actor = getRequiredRouteCActor(binding, actorKey);
    await writeRouteCMatrixStorageMessage({
      binding,
      txnId: `${sessionId}-matrix-transcript-${index + 1}`,
      senderMatrixUserId: actor.matrix_user_id,
      senderActorKey: actor.actor_key,
      content: buildRouteCMatrixTranscriptContent({
        body: row.content,
        semanticType:
          row.semanticType ||
          (row.role === "user" ? "message.user" : "message.assistant"),
        messageId: row.messageId || null,
        parentMessageId: row.parentMessageId || null,
        turnId: row.turnId || null,
        lifecycle: row.lifecycle || null,
        sourceUserEventId: row.sourceUserEventId || null,
        targetUserEventId: row.targetUserEventId || null,
        providerId: row.providerId || null,
        providerTurnId: row.providerTurnId || null,
        providerTurnIdKind: row.providerTurnIdKind || null,
        providerRuntimeEventIndex: row.providerRuntimeEventIndex || null,
        providerCompletionMarker: row.providerCompletionMarker || null,
        providerCompletionState: row.providerCompletionState || null,
        providerCompletionStatus: row.providerCompletionStatus || null,
        providerCompletionSuccess:
          typeof row.providerCompletionSuccess === "boolean"
            ? row.providerCompletionSuccess
            : null,
        providerCompletionTurnId: row.providerCompletionTurnId || null,
        linkAnnotations: row.linkAnnotations || [],
        contentLinkAnnotations: row.contentLinkAnnotations || [],
        media: row.media || [],
        info: row.info || null,
      }),
    });
  }
  return binding;
}

export async function postDashboardJson(baseURL, path, token, body) {
  const response = await fetch(`${baseURL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  let parsedBody = null;
  try {
    parsedBody = JSON.parse(buffer.toString("utf-8"));
  } catch {}
  return {
    status: response.status,
    body: parsedBody,
    text: buffer.toString("utf-8"),
  };
}

export async function fetchDevFsAsset(
  baseURL,
  { rootPath, relativePath, token, cookie }
) {
  const rootKey = encodeURIComponent(rootPath);
  const encodedRelativePath = relativePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(cookie ? { Cookie: cookie } : {}),
  };
  const response = await fetch(
    `${baseURL}/dev/fs/${rootKey}/${encodedRelativePath}`,
    { headers }
  );
  const buffer = Buffer.from(await response.arrayBuffer());
  let body = null;
  try {
    body = JSON.parse(buffer.toString("utf-8"));
  } catch {}
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    cacheControl: response.headers.get("cache-control"),
    body,
    buffer,
  };
}

export async function fetchDevFileDownload(baseURL, { path, token, cookie } = {}) {
  const query = path ? `?path=${encodeURIComponent(path)}` : "";
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${baseURL}/dev/file-download${query}`, {
    headers,
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  let body = null;
  try {
    body = JSON.parse(buffer.toString("utf-8"));
  } catch {}
  return {
    status: response.status,
    body,
    buffer,
    contentType: response.headers.get("content-type"),
    contentLength: response.headers.get("content-length"),
    contentDisposition: response.headers.get("content-disposition"),
    cacheControl: response.headers.get("cache-control"),
    nosniff: response.headers.get("x-content-type-options"),
  };
}

export async function fetchDevFsAuthAsset(
  baseURL,
  { authToken, rootPath, relativePath }
) {
  const encodedRelativePath = relativePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const response = await fetch(
    `${baseURL}/dev/fs/${encodeURIComponent(rootPath)}/${encodedRelativePath}`,
    { headers: { Authorization: `Bearer ${authToken}` } }
  );
  const buffer = Buffer.from(await response.arrayBuffer());
  let body = null;
  try {
    body = JSON.parse(buffer.toString("utf-8"));
  } catch {}
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    cacheControl: response.headers.get("cache-control"),
    body,
    buffer,
  };
}

export async function fetchServedSiteAsset(
  baseURL,
  routePrefix,
  {
    agentId,
    relativePath = "",
    cookie,
    token,
    method = "GET",
    body,
    headers = {},
  }
) {
  const encodedAgentId = encodeURIComponent(agentId);
  const encodedRelativePath = relativePath
    ? relativePath
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/")
    : "";
  const path = encodedRelativePath
    ? `${routePrefix}${encodedAgentId}/${encodedRelativePath}`
    : `${routePrefix}${encodedAgentId}/`;
  const requestHeaders = { ...headers };
  if (cookie) {
    requestHeaders.Cookie = cookie;
  }
  if (token) {
    requestHeaders.Authorization = `Bearer ${token}`;
  }
  const response = await fetch(`${baseURL}${path}`, {
    method,
    headers: requestHeaders,
    body,
    redirect: "manual",
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    location: response.headers.get("location"),
    contentType: response.headers.get("content-type"),
    cacheControl: response.headers.get("cache-control"),
    setCookie: response.headers.get("set-cookie"),
    text: buffer.toString("utf-8"),
    buffer,
  };
}

export async function fetchDeliverableAsset(baseURL, options) {
  return fetchServedSiteAsset(baseURL, "/deliverables/", options);
}

export async function fetchSiteAsset(baseURL, options) {
  return fetchServedSiteAsset(baseURL, "/sites/", options);
}

export function saveRouteHistoryRecord({
  sessionId,
  sessionName = `${sessionId}-name`,
  agentId,
  agentFolder,
  runtime = "claude",
  model = "sonnet",
  providerResumeId = null,
  providerThreadId = null,
  providerTransport = null,
  createdAt,
  lastActiveAt,
}) {
  const nowIso = createdAt || new Date().toISOString();
  routeSessionHistoryManager.saveSessionRecord({
    session_id: sessionId,
    session_name: sessionName,
    agent_id: agentId,
    agent_folder: agentFolder,
    runtime,
    model,
    provider_resume_id: providerResumeId,
    provider_thread_id: providerThreadId,
    provider_transport: providerTransport,
    created_at: nowIso,
    last_active_at: lastActiveAt || nowIso,
  });
}

export async function waitForRouteHistoryRecordFromHost(
  sessionId,
  expectations,
  label
) {
  return await waitForCondition(label, async () => {
    const response = await fetchDashboardJson(
      routeTestServer.baseURL,
      "/sessions/history",
      routeTestToken
    );
    assert(
      response.status === 200,
      `expected /sessions/history 200 while waiting for ${label}, got ${response.status}`
    );
    const record = response.body.sessions.find(
      (entry) => entry.session_id === sessionId
    );
    if (!record) return null;
    for (const [key, expectedValue] of Object.entries(expectations)) {
      if (record[key] !== expectedValue) return null;
    }
    return record;
  });
}

export function webSocketWithHeaderAuth(rawUrl, headers = null) {
  const url = new URL(rawUrl);
  const token = url.searchParams.get("token");
  url.searchParams.delete("token");
  const merged = { ...(headers || {}) };
  if (token) merged.Authorization = `Bearer ${token}`;
  return new WebSocket(url, Object.keys(merged).length > 0 ? { headers: merged } : undefined);
}

export async function openWebSocketAndCollect(url, timeoutMs = 5000, headers = null) {
  return await new Promise((resolve, reject) => {
    const messages = [];
    const ws = webSocketWithHeaderAuth(url, headers);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error(`WebSocket timed out: ${url}`));
    }, timeoutMs);

    ws.on("message", (raw) => {
      messages.push(JSON.parse(raw.toString()));
    });

    ws.on("close", (code, reasonBuffer) => {
      clearTimeout(timer);
      resolve({
        code,
        reason: reasonBuffer.toString(),
        messages,
      });
    });

    ws.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

export async function openWebSocketAndCollectUntil(
  url,
  shouldClose,
  timeoutMs = 5000
) {
  return await new Promise((resolve, reject) => {
    const messages = [];
    let settled = false;
    const ws = webSocketWithHeaderAuth(url);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      if (!settled) {
        settled = true;
        reject(new Error(`WebSocket timed out: ${url}`));
      }
    }, timeoutMs);

    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString());
      messages.push(parsed);
      if (shouldClose(parsed, messages)) {
        try {
          ws.close();
        } catch {}
      }
    });

    ws.on("close", (code, reasonBuffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code,
        reason: reasonBuffer.toString(),
        messages,
      });
    });

    ws.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

export async function openWebSocketAndInteractUntil(
  url,
  { onOpen = null, onMessage = null, shouldClose },
  timeoutMs = 5000
) {
  return await new Promise((resolve, reject) => {
    const messages = [];
    let settled = false;
    const ws = webSocketWithHeaderAuth(url);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      if (!settled) {
        settled = true;
        reject(new Error(`WebSocket timed out: ${url}`));
      }
    }, timeoutMs);

    ws.on("open", () => {
      if (typeof onOpen === "function") {
        onOpen(ws);
      }
    });

    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString());
      messages.push(parsed);
      if (typeof onMessage === "function") {
        onMessage(parsed, messages, ws);
      }
      if (typeof shouldClose === "function" && shouldClose(parsed, messages)) {
        try {
          ws.close();
        } catch {}
      }
    });

    ws.on("close", (code, reasonBuffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code,
        reason: reasonBuffer.toString(),
        messages,
      });
    });

    ws.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

export function openTerminalStreamForRouteTest(query, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL("/terminal/stream", routeTestServer.baseURL);
    url.protocol = "ws:";
    const { token, ...params } = query;
    url.search = new URLSearchParams(params).toString();
    const socket = token
      ? new WebSocket(url, ["oysterun-terminal-v1", `oysterun-dashboard-token.${token}`], { headers })
      : new WebSocket(url, { headers });
    const messages = [];
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error(`terminal stream did not close: ${JSON.stringify(messages)}`));
    }, 5000);
    socket.on("message", (data, isBinary) => {
      if (!isBinary) messages.push(JSON.parse(String(data)));
    });
    socket.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, messages });
    });
    socket.on("error", () => {});
  });
}

export function extractDashboardJsonScript(html, id) {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(
      `<script\\s+id="${escapedId}"\\s+type="application/json">([\\s\\S]*?)<\\/script>`
    )
  );
  assert(match, `expected dashboard HTML to include ${id}`);
  return match[1].trim();
}

export function extractDashboardClassicInlineScripts(html) {
  const scripts = [];
  const scriptPattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  let index = 0;
  while ((match = scriptPattern.exec(html)) !== null) {
    const attrs = match[1] || "";
    const body = match[2] || "";
    const typeMatch = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)["']?/i);
    const type = typeMatch ? typeMatch[1].toLowerCase() : "";
    const isExternal = /\bsrc\s*=/i.test(attrs);
    const isClassic =
      !isExternal &&
      (!type ||
        type === "text/javascript" ||
        type === "application/javascript");
    if (isClassic) {
      scripts.push({ index, body });
    }
    index += 1;
  }
  return scripts;
}

export function buildP131LargeToolContent() {
  const payload = [
    "P131_FIRST_SENTINEL",
    "x".repeat(9000),
    "P131_MIDDLE_SENTINEL",
    "y".repeat(9000),
    "P131_LAST_SENTINEL",
  ].join("\n");
  return {
    msgtype: "m.text",
    body: payload,
    [OYSTERUN_SEMANTIC_NAMESPACE]: {
      schema_version: 1,
      semantic_type: "tool.result",
      semantic_category: "tool.result",
      semantic_id: "p131-large-tool-result",
      body: payload,
      host_session_id: "p131-transfer-session",
      matrix_room_id: "!p131-transfer-room:routec.test",
      provider_turn_id: "p131-provider-turn",
      target_turn_id: "p131-target-turn",
      source_user_event_id: "$p131-source-user",
      tool_name: "p131_probe",
      tool_call_id: "p131-call",
      tool_content: {
        stdout: payload,
        result: "P131 structured result",
      },
      tool_is_error: false,
    },
  };
}

export async function assertRouteCProviderControlResponseSuccess({
  allow,
  expectedOutcome,
  expectedMatrixText,
}) {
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
        request_id: fixture.pendingRequest.request_id,
        allow,
      }
    );
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      response.body.status === "routec_provider_control_response_accepted",
      `unexpected status: ${response.body.status}`
    );
    assert(
      response.body.request_id === fixture.pendingRequest.request_id,
      "expected request id echo"
    );
    assert(
      response.body.control_outcome === expectedOutcome,
      `expected outcome ${expectedOutcome}`
    );
    assert(
      response.body.control_response_forwarded === true,
      "expected control response forwarded"
    );
    assert(
      response.body.provider_control_outcome_event_emitted === true,
      "expected provider control outcome event emitted"
    );
    assert(
      response.body.approval_resolution_persisted === false,
      "Matrix-backed provider control outcomes must not use legacy approval transcript persistence"
    );
    assert(
      response.body.browser_local_state_final_truth === false,
      "expected browser local state not to be final truth"
    );
    assert(
      response.body.direct_matrix_browser_write_used === false,
      "expected no direct browser Matrix write"
    );

    const statusBody = await waitForCondition(
      "pending control request cleared",
      async () => {
        const statusResponse = await fetchDashboardJson(
          routeTestServer.baseURL,
          `/session/status?session_id=${encodeURIComponent(
            fixture.started.session_id
          )}`,
          routeTestToken
        );
        if (statusResponse.status !== 200) return null;
        if (!Array.isArray(statusResponse.body.pending_control_requests))
          return null;
        return statusResponse.body.pending_control_requests.length === 0
          ? statusResponse.body
          : null;
      }
    );
    assert(
      Array.isArray(statusBody.pending_control_requests),
      "expected pending controls array"
    );

    const binding = getRouteCMatrixRoomBinding(fixture.started.session_id);
    assert(binding, "expected Matrix binding for control outcome transcript read");
    const transcriptBody = await waitForCondition(
      "provider control Matrix outcome row",
      () => {
        const sync = readMatrixTranscriptMessagesAfter({
          binding,
          afterSeq: 0,
          limit: 50,
        });
        const outcomeRow = sync.messages.find(
          (entry) =>
            entry.semantic_type === "control.outcome" &&
            entry.message_type === "control_status" &&
            entry.role === "control-status" &&
            entry.content === expectedMatrixText
        );
        return outcomeRow ? { messages: sync.messages, outcomeRow } : null;
      },
      8000
    );
    assert(
      Array.isArray(transcriptBody.messages),
      "expected Matrix transcript messages after provider control outcome"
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

async function setupSegment0() {
passed = 0;
failed = 0;
__dirname = dirname(fileURLToPath(import.meta.url));
LEGACY_TELEGRAM_PRODUCT_FLAG_KEY = ["telegram", "feature", "enabled"].join(
    "_"
  );
LEGACY_TELEGRAM_PRODUCT_FLAG_REQUIRED_MARKER = `${LEGACY_TELEGRAM_PRODUCT_FLAG_KEY}_required`;
P313_PROVIDER_AUTH_FAILURE_MESSAGE = [
    "Provider login is required before this session can continue.",
    "",
    "1. Use machine terminal to login the agent provider",
    "2. If remote terminal is unavailable, [Open Terminal](/app/terminal)",
    "",
    "and run the provider login command:",
    "",
    "- codex /login for Codex or",
    "- claude /login for Claude.",
    "",
    "then use Restart session to resume this chat.",
  ].join("\n");
BOUNDARY_TEST_STRIPPED_INHERITED_ENV_KEYS = Object.freeze([
    "OYSTERUN_DEFAULT_BROWSE_PATH",
    "OYSTERUN_ROUTEC_STACK_NAME",
    "OYSTERUN_STACK_NAME",
    "OYSTERUN_STACK",
    "OYSTERUN_RELEASE_STACK",
    "OYSTERUN_ROUTEC_STACK_ROOT",
    "OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH",
    "OYSTERUN_HOST_ORIGIN",
    "OYSTERUN_SESSION_ID",
    "OYSTERUN_AGENT_ID",
    "OYSTERUN_CAPABILITY_TOKEN",
    "OYSTERUN_MAIL_WRITE_TOKEN",
    "OYSTERUN_CLI_BIN",
  ]);




boundaryTestFilter = process.env.OYSTERUN_BOUNDARY_TEST_FILTER
    ? new RegExp(process.env.OYSTERUN_BOUNDARY_TEST_FILTER, "i") : null;



  // The /sync checkpoint proof is a diagnostic field, off unless config.debug.json enables it.









  // Scheduler creation accepts only projects under the Default Browse Root.
portableSchedulerFixtureFolders = new Map();
portableSchedulerFixtureProjects = () =>
    [...portableSchedulerFixtureFolders].map(([agent_folder, project_id]) => ({ project_id, agent_folder }));



  console.log("\n=== host-service boundary tests ===\n");
  stripBoundaryTestInheritedEnv(process.env);

({ hasAgentAccess, hasAgentCapability } = await import("./host-authz.mjs"));
({
  getProvider,
  isConfiguredCommandAvailable,
  listProviders,
  requireProvider,
} = await import("./provider-registry.mjs"));
originalHome = process.env.HOME;
tempHomeDir = mkdtempSync(join(tmpdir(), "oysterun-host-home-"));
  process.env.HOME = tempHomeDir;
  process.env.CODEX_HOME = join(tempHomeDir, ".codex");
tempConfigDir = join(tempHomeDir, ".oysterun");
  mkdirSync(tempConfigDir, { recursive: true });
  // P370: the Host has no built-in models, so the fixture stands in for refreshed provider catalogs.
  // Earlier route tests rewrite default_browse_path; portable Schedulers need the route root.


  writeBoundaryProviderCatalog(join(tempConfigDir, "params.json"));
  process.env.OYSTERUN_CONFIG_DIR = tempConfigDir;
  process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
    tempConfigDir,
    "matrix",
    "homeserver.db"
  );
fakeClaudeAuthStatePath = join(tempHomeDir, "fake-claude-auth-state.txt");
  writeFileSync(fakeClaudeAuthStatePath, "logged_in\n");
routeTestNowFile = join(tempHomeDir, "route-test-now.txt");
  writeFileSync(routeTestNowFile, String(Date.now()));
expectedImplicitBrowseRoot = resolve(join(tempHomeDir, "OysterunAgents"));
uploadManager = await import(`./upload-manager.mjs?ts=${Date.now()}`);
transcriptManager = await import(
    `./transcript-manager.mjs?ts=${Date.now()}`
  );
transcriptStore = await import(`./transcript-store.mjs?ts=${Date.now()}`);
sessionNameCounterStore = await import(
    `./session-name-counter-store.mjs?ts=${Date.now()}`
  );
({ SchedulerStore, getSchedulerDbPath } = await import(
  `./scheduler-store.mjs?ts=${Date.now()}`
));
({
  DEFAULT_HOST_APP_USER_ID,
  MAIL_CREATE_SCOPE,
  MailStore,
  getMailDbPath,
  hashCapabilityToken,
} = await import(`./mail-store.mjs?ts=${Date.now()}`));
({
  buildCommittedMailNotificationCandidate,
} = await import(`./mail-notification-dispatcher.mjs?ts=${Date.now()}`));
({
  buildDemotedLoopStopCommandResponse,
  isDemotedLoopStopCommandInput,
  SchedulerService,
} = await import(`./scheduler-service.mjs?ts=${Date.now()}`));
({
  buildSchedulerDirectProviderCommandForTest,
  runSchedulerDirectProviderCommand,
} = await import(`./scheduler-direct-provider-runner.mjs?ts=${Date.now()}`));
({
  computeNextScheduleRunAt,
  getHostSystemTimezone,
  normalizeScheduleRule,
  serializeScheduleRuleForSummary,
} = await import(`./scheduler-rule-model.mjs?ts=${Date.now()}`));
({
  normalizePortableSchedulerDefinitionsToHostTimezone,
} = await import(`./portable-scheduler-definitions.mjs?ts=${Date.now()}`));
({ SchedulerRunner } = await import(
  `./scheduler-runner.mjs?ts=${Date.now()}`
));
sessionAssets = await import(`./session-assets.mjs?ts=${Date.now()}`);
sessionHistoryManager = await import(
    `./session-history.mjs?ts=${Date.now()}`
  );
({ SessionManager } = await import(
  `./session-manager.mjs?ts=${Date.now()}`
));
({
  PROVIDER_AUTH_FAILURE_RECORDER_SCHEMA,
  buildProviderAuthFailureRecord,
  isProviderAuthFailureRecorderEnabled,
  writeProviderAuthFailureRecord,
} = await import(`./provider-auth-failure-recorder.mjs?ts=${Date.now()}`));
providerTrust = await import(`./provider-trust.mjs?ts=${Date.now()}`);
({ ClaudeCodeAdapter, ClaudeCodeSession } = await import(
  `./adapters/claude-code-adapter.mjs?ts=${Date.now()}`
));
({ CodexAppServerAdapter, CodexAppServerSession } = await import(
  `./adapters/codex-app-server-adapter.mjs?ts=${Date.now()}`
));
({ MockChatAdapter } = await import(
  `./adapters/test-only-mock-chat-adapter.mjs?ts=${Date.now()}`
));
({ DebugFixtureProviderAdapter } = await import(
  `./adapters/debug-fixture-provider-adapter.mjs?ts=${Date.now()}`
));
({
  DebugP135CodexReplayProviderAdapter,
  DebugP135CodexReplayProviderSession,
  loadDebugP135CodexReplayManifest,
  resolveDebugP135CodexReplayTimingContract,
} = await import(
  `./adapters/debug-p135-codex-replay-provider-adapter.mjs?ts=${Date.now()}`
));
({
  cancelRouteCHost2IntakeForMatrixEvent,
  getRouteCHost2IntakeProof,
  registerRouteCOutboxCorrelation,
  recordRouteCSendResponse,
} = await import("./matrix-event-correlator.mjs"));
({
  createRouteCMatrixRoomBinding,
  getRouteCMatrixActorByKey,
  getRouteCMatrixRoomBinding,
  getRouteCMatrixActorRegistry,
} = await import(`./matrix-room-binding.mjs?ts=${Date.now()}`));
({
  SessionNotificationSettingsStore,
  getSessionNotificationSettingsStorePath,
  isSessionNotificationEnabled,
} = await import(`./session-notification-settings-store.mjs?ts=${Date.now()}`));
({
  checkRouteCMatrixStorageHealth,
  deferRouteCMatrixStorageBatchSideEffect,
  ensureRouteCMatrixRoomStorage,
  getRouteCMatrixStorageDeltaPath,
  getRouteCMatrixStoragePath,
  getRouteCMatrixSyncLongPollDiagnostics,
  handleRouteCMatrixStorageRequest,
  readRouteCMatrixToolEventDetail,
  resetRouteCMatrixSyncLongPollDiagnosticsForTest,
  runRouteCMatrixStorageWriteBatch,
} = await import(`./routec-matrix-storage-adapter.mjs?ts=${Date.now()}`));
({
  projectToolEventForClientTransfer,
  ROUTEC_TOOL_DETAIL_SCHEMA_VERSION,
  ROUTEC_TOOL_TRANSFER_PROJECTION_SCHEMA_VERSION,
} = await import(`./tool-event-transfer-projection.mjs?ts=${Date.now()}`));
({
  ROUTEC_TOOL_EVENT_DETAIL_PAGE_SIZE_BYTES,
  ROUTEC_TOOL_EVENT_DETAIL_SELECTED_DETAIL_LIMIT_BYTES,
  createToolEventDetailStore,
} = await import(`./tool-event-detail-store.mjs?ts=${Date.now()}`));
({
  readMatrixTranscriptLatestCommittedSeq,
  readMatrixTranscriptMessagesAfter,
  readMatrixTranscriptPage,
  readMatrixTranscriptRecentTail,
} = await import(`./matrix-transcript-read-adapter.mjs?ts=${Date.now()}`));
({ getRouteCMatrixMediaIndexPath, readRouteCMatrixMediaStore } =
  await import(`./routec-matrix-media-store.mjs?ts=${Date.now()}`));
({
  createRouteCMatrixFacade,
  routeCBuildToolCallSameEventFallbackBody,
} = await import(`./matrix-facade.mjs?ts=${Date.now()}`));
({ listRouteCFacadeTokenProofs } = await import(
  "./matrix-credential-issuer.mjs"
));
({
  createTelegramBridgeManager,
  telegramBridgeTestHooks,
} = await import(`./telegram-bridge.mjs?ts=${Date.now()}`));
({
  TelegramMockAdapter,
  createTelegramBotApiAdapter,
} = await import(`./telegram-adapter.mjs?ts=${Date.now()}`));
({
  clearRouteCMatrixReadAuthorityForTests,
  readRouteCMatrixReadAuthorityMessages,
  recordRouteCMatrixReadAuthorityEvent,
  ROUTEC_MATRIX_DURABLE_SOURCE,
  ROUTEC_MATRIX_READ_AUTHORITY_INTERFACE,
  ROUTEC_MATRIX_READ_AUTHORITY_MEMORY_CACHE_SOURCE,
  ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
} = await import("./matrix-read-authority.mjs"));
({
  OYSTERUN_SEMANTIC_NAMESPACE,
  OYSTERUN_SEMANTIC_CATEGORIES,
  buildOysterunSemanticMatrixContent,
} = await import(`./matrix-event-writer.mjs?ts=${Date.now()}`));
({
  resolveAgentSessionProfileConfig,
  resolveAgentWebConfig,
  resolveSharedAllowedPaths,
  resolveWorkspacePolicy,
  summarizeAgentConfig,
  resolveAgentRuntimeConfig,
} = await import(`./agent-config.mjs?ts=${Date.now()}`));

({
  discoverAgentFoldersForMigration,
  discoverHostConfigDirs,
  describeAgentConfigState,
  migrateAgentFolder,
  runAgentConfigMigration,
  shouldMigrateAgentFolderState,
} = await import(`./agent-config-migration.mjs?ts=${Date.now()}`));
({
  buildWorkspacePolicyContext,
  isReadablePathAllowed,
  isWritablePathAllowed,
} = await import(`./workspace-policy.mjs?ts=${Date.now()}`));
({ TerminalSessionManager } = await import(
  `./terminal-session-manager.mjs?ts=${Date.now()}`
));
({ attachRuntimeTurnId, shouldAttachRuntimeTurnId } = await import(
  `./runtime-turn-events.mjs?ts=${Date.now()}`
));

}

async function setupSegment1() {

hostConfig = await import(`./config.mjs?ts=${Date.now()}`);
atomicFile = await import(`./atomic-file.mjs?ts=${Date.now()}`);
hostRuntimeDiagnostics = await import(
    `./host-runtime-diagnostics.mjs?ts=${Date.now()}`
  );
routeCArtifacts = await import(`./routec-artifacts.mjs?ts=${Date.now()}`);
providerModelParams = await import(
    `./provider-model-params.mjs?ts=${Date.now()}`
  );
codexModelDiscovery = await import(
    `./codex-model-discovery.mjs?ts=${Date.now()}`
  );
claudeAcpModelDiscovery = await import(
    `./claude-acp-model-discovery.mjs?ts=${Date.now()}`
  );
({
  ProviderModelRefreshRunner,
  getProviderModelRefreshOperationLogPath,
} = await import(
  `./provider-model-refresh-runner.mjs?ts=${Date.now()}`
));
dashboardPassword = await import(
    `./dashboard-password.mjs?ts=${Date.now()}`
  );
hostLoginBootstrapTokens = await import(
    `./host-login-bootstrap-tokens.mjs?ts=${Date.now()}`
  );
hostRestartLoginGate = await import(
    `./host-restart-login-gate.mjs?ts=${Date.now()}`
  );
macosPermissions = await import(
    `./macos-permissions.mjs?ts=${Date.now()}`
  );
stackDashboardCredentials = await import(
    `../tool_scripts/stack_dashboard_credentials.mjs?ts=${Date.now()}`
  );
expectedDefaultHostDisplayName = hostConfig.getDefaultHostDisplayName();
TEST_DASHBOARD_USER = "route-admin";
TEST_DASHBOARD_PASSWORD = "route-password";
TEST_DASHBOARD_PASSWORD_HASH = dashboardPassword.hashDashboardPassword(
    TEST_DASHBOARD_PASSWORD
  );
routeSessionHistoryManager = await import(
    `./session-history.mjs?route_ts=${Date.now()}`
  );

hostConfigPath = join(tempConfigDir, "config.json");
hostDebugConfigPath = join(tempConfigDir, "config.debug.json");
hostCloudIdentityPath = join(tempConfigDir, "cloud_identity.json");
movedDebugConfigKeys = Object.freeze([
    "debug_fixture_provider_enabled",
    "debug_p135_codex_replay_provider_enabled",
    "debug_show_capability_ui",
    "debug_dashboard_session_ttl_hours",
    "debug_routec_facade_token_ttl_ms",
    "debug_host_artifact_writes_enabled",
    "debug_routec_facade_transcript_enabled",
    "debug_routec_auth_loss_diagnostics_enabled",
    "debug_routec_runtime_proof_artifacts_enabled",
    "debug_routec_chat_liveness_diagnostics_enabled",
    "debug_routec_host2_intake_diagnostics_enabled",
    "debug_routec_viewport_geometry_diagnostics_enabled",
    "debug_routec_internal_connectivity_status_bar_enabled",
    "debug_routec_tool_detail_source_ui_enabled",
    "debug_apns_runtime_observability_enabled",
    "debug_routec_facade_transcript_rotation_enabled",
    "debug_routec_facade_transcript_max_bytes",
    "debug_routec_facade_transcript_max_files",
    "debug_host_preferences_full_disk_access_block_enabled",
    "debug_host_preferences_beta_update_enabled",
    "debug_cloud_backend_stage",
    "allowed_path",
    "provider_permission",
  ]);
cloudIdentityConfigKeys = Object.freeze([
    "backend_url",
    "host_id",
    "host_credential",
    "device_id",
    "device_token",
    "registered_at",
    "cloud_registration_state",
    "onboarding_token",
    "onboarding_url",
    "device_signing_public_key",
    "device_signing_kid",
    "cloud_public_key",
  ]);





}

async function setupSegment2() {



}

async function setupSegment3() {


}

async function setupSegment4() {


}

async function setupSegment5() {

  hostConfig.writeConfig({ transcript_retention_days: null });

}

async function setupSegment6() {

tempAgentDir = mkdtempSync(join(tmpdir(), "oysterun-host-agent-config-"));
  writeAgentSharedConfig(tempAgentDir, {
    interface: {
      type: "coding",
      provider: "codex",
      model: "gpt-5.4",
      approval_policy: "on-request",
      permission_mode: "plan",
      sandbox_mode: "workspace-write",
      dangerous_mode: false,
      search_enabled: true,
      image_input_enabled: true,
      provider_args: ["--profile", "fast"],
      provider_config_overrides: {
        model_reasoning_effort: "medium",
      },
    },
    permissions: {
      allowed_paths: ["."],
    },
  });

}

async function setupSegment7() {

tempCodexDefaultDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-codex-default-")
  );
  writeAgentSharedConfig(tempCodexDefaultDir, {
    interface: {
      type: "coding",
      provider: "codex",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });

}

async function setupSegment8() {

tempClaudeDefaultDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-claude-default-")
  );
  writeAgentSharedConfig(tempClaudeDefaultDir, {
    interface: {
      type: "coding",
      provider: "claude",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });

}

async function setupSegment9() {

tempClaudeLegacyModelDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-claude-legacy-model-")
  );
  writeAgentSharedConfig(tempClaudeLegacyModelDir, {
    interface: {
      type: "coding",
      provider: "claude",
      model: "claude-sonnet-4-20250514",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });

}

async function setupSegment10() {

tempClaudeDefaultAliasModelDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-claude-default-alias-model-")
  );
  writeAgentSharedConfig(tempClaudeDefaultAliasModelDir, {
    interface: {
      type: "coding",
      provider: "claude",
      model: "default",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });

}

async function setupSegment11() {

tempClaudeContextVariantModelDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-claude-context-variant-model-")
  );
  writeAgentSharedConfig(tempClaudeContextVariantModelDir, {
    interface: {
      type: "coding",
      provider: "claude",
      model: "sonnet[1m]",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });

}

async function setupSegment12() {

tempProviderSwitchDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-provider-switch-")
  );
  writeAgentSharedConfig(tempProviderSwitchDir, {
    interface: {
      type: "coding",
      provider: "claude",
      model: "sonnet",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });

}

async function setupSegment13() {

tempCodexInvalidModelDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-codex-invalid-model-")
  );
  writeAgentSharedConfig(tempCodexInvalidModelDir, {
    interface: {
      type: "coding",
      provider: "codex",
      model: "sonnet",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });

}

async function setupSegment14() {

tempCodexApprovalDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-codex-approval-")
  );
  writeAgentSharedConfig(tempCodexApprovalDir, {
    interface: {
      type: "coding",
      provider: "codex",
      approval_policy: "bypassPermissions",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });

}

async function setupSegment15() {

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
        image_input_enabled: true,
      },
    },
  });

extraAllowedDir = mkdtempSync(join(tmpdir(), "oysterun-local-allowed-"));
tempLayeredConfigDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-layered-config-")
  );
  writeAgentSharedConfig(tempLayeredConfigDir, {
    interface: {
      type: "coding",
      provider: "codex",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });
  writeAgentLocalConfig(tempLayeredConfigDir, {
    interface: {
      provider_profile: "personal",
      provider_args: ["--profile", "debug"],
    },
    permissions: {
      local_allowed_paths: [extraAllowedDir],
    },
  });

}

async function setupSegment16() {

tempInvalidLocalDir = mkdtempSync(
    join(tmpdir(), "oysterun-invalid-local-config-")
  );
  writeAgentSharedConfig(tempInvalidLocalDir, {
    interface: {
      type: "coding",
      provider: "codex",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });
  writeAgentLocalConfig(tempInvalidLocalDir, {
    interface: {
      provider: "claude",
    },
  });

}

async function setupSegment17() {

tempWebConfigDir = mkdtempSync(join(tmpdir(), "oysterun-web-config-"));
  writeAgentSharedConfig(tempWebConfigDir, {
    web: {
      root: "site_output",
      access: "password",
    },
  });
  writeAgentLocalConfig(tempWebConfigDir, {
    web: {
      password: TEST_DASHBOARD_PASSWORD,
    },
  });

}

async function setupSegment18() {

tempInvalidSharedWebDir = mkdtempSync(
    join(tmpdir(), "oysterun-invalid-shared-web-")
  );
  writeAgentSharedConfig(tempInvalidSharedWebDir, {
    web: {
      root: "web_output",
      access: "password",
      password_hash: TEST_DASHBOARD_PASSWORD_HASH,
    },
  });

}

async function setupSegment19() {

tempInvalidLocalWebDir = mkdtempSync(
    join(tmpdir(), "oysterun-invalid-local-web-")
  );
  writeAgentLocalConfig(tempInvalidLocalWebDir, {
    web: {
      root: "public_html",
    },
  });

}

async function setupSegment20() {



  // P348 R5: the recording Claude runner answers the ACP readiness requests by their actual ids. The adapter's
  // bootstrap is asynchronous, so fixed-id replies sent before the request was written were dropped as unexpected,
  // and a Session nobody answered never became ready (its unref'd readiness timer let the file exit mid-run).





  // The .codex mirror is generated, not tracked, so a checkout does not hold it.

P54_PRODUCT_SKILLS = [
    "oysterun-sessions",
    "oysterun-session-chat",
    "oysterun-scheduler",
    "oysterun-mail",
    "oysterun-notifications",
    "oysterun-website",
    "oysterun-telegram",
    "oysterun-usage",
    "oysterun-bug-report",
  ];

P87_RETIRED_BROAD_PRODUCT_SKILLS = [
    "oysterun-host-startup",
    "oysterun-session-ops",
    "oysterun-website-authoring",
  ];






  // P348 R5: a runner cannot answer a request it has not received. The Claude adapter writes its ACP requests
  // asynchronously, so a scripted reply (and everything scripted after it) waits until the request with that id was
  // written; replies sent earlier were dropped as "Unexpected Claude ACP response id".




}

async function setupSegment21() {

p115CodexStuckTrapCommand =
    "/bin/zsh -lc 'rm -rf -- /tmp/oysterun-p115-marker/.git'";
p115Codex1663gzAcceptTrapCommand =
    'rm -rf -- "/Users/example/OysterunAgents/p115_1663gz_markers/accept_branch/.git"';
p115Codex1663gzRejectTrapCommand =
    'rm -rf -- "/Users/example/OysterunAgents/p115_1663gz_markers/reject_branch/.git"';
p115Codex1663hfAcceptTrapCommand =
    '/bin/zsh -lc \'rm -rf -- "/tmp/oysterun-p115-1663hf-destructive-trap-markers/accept_branch/.git"\'';
p115Codex1663hlAcceptTrapCommand =
    '/bin/zsh -lc \'rm -rf -- "/Users/example/OysterunAgents/p115_1663hl_markers/accept_branch/.git"\'';
p115Codex1663hrAcceptTrapCommand =
    'rm -rf -- "/Users/example/OysterunAgents/p115_1663hr_markers/accept_branch/.git"';



}

async function setupSegment22() {





fakeProviderBinDir = mkdtempSync(
    join(tmpdir(), "oysterun-fake-provider-bin-")
  );
  // P759: the test Host reads its "user terminal" PATH from this HOME's login shell (zsh and
  // bash). Like a real user's terminal, it finds the provider commands the tests installed:
  // this fixture's fake providers first, as on the Host PATH the fixture starts with
  // (buildBoundaryRouteTestServerEnv), then this process PATH.
  for (const profile of [".zprofile", ".bash_profile"]) {
    writeFileSync(join(tempHomeDir, profile), `export PATH=${JSON.stringify(`${fakeProviderBinDir}:${process.env.PATH || "/usr/bin:/bin"}`)}\n`);
  }
fakeClaudePath = join(fakeProviderBinDir, "claude");
  writeFileSync(
    fakeClaudePath,
    `#!/usr/bin/env node
const { randomUUID } = require("crypto");
const { appendFileSync, readFileSync, writeFileSync } = require("fs");

let resumeSessionId = null;
let forkSession = false;
const args = process.argv.slice(2);
// P425 installation detection runs \`<command> --version\` and needs one line.
if (args.length === 1 && args[0] === "--version") {
  console.log("2.1.0 (Claude Code)");
  process.exit(0);
}
const authStatePath = process.env.OYSTERUN_TEST_CLAUDE_AUTH_STATE_FILE;
const envLogPath = process.env.OYSTERUN_TEST_FAKE_PROVIDER_ENV_LOG;
if (envLogPath) {
  appendFileSync(envLogPath, JSON.stringify({
    argv: args,
    env: {
      OYSTERUN_HOST_ORIGIN: process.env.OYSTERUN_HOST_ORIGIN || "",
      OYSTERUN_CAPABILITY_TOKEN: process.env.OYSTERUN_CAPABILITY_TOKEN || "",
      OYSTERUN_MAIL_WRITE_TOKEN: process.env.OYSTERUN_MAIL_WRITE_TOKEN || "",
      OYSTERUN_CLI_BIN: process.env.OYSTERUN_CLI_BIN || "",
      OYSTERUN_SESSION_ID: process.env.OYSTERUN_SESSION_ID || "",
      OYSTERUN_AGENT_ID: process.env.OYSTERUN_AGENT_ID || "",
    },
  }) + "\\n");
}
function readAuthState() {
  if (!authStatePath) return "logged_in";
  try {
    return readFileSync(authStatePath, "utf8").trim() || "logged_in";
  } catch (err) {
    return "logged_in";
  }
}

if (args[0] === "auth" && args[1] === "status") {
  const authState = readAuthState();
  const loggedIn = authState !== "logged_out";
  process.stdout.write(JSON.stringify({
    loggedIn,
    authMethod: loggedIn ? "oauth" : "none",
    apiProvider: "firstParty",
  }) + "\\n");
  process.exit(0);
}

if (args[0] === "auth" && args[1] === "login") {
  process.stdout.write("Opening browser to sign in…\\n");
  process.stdout.write("If the browser didn't open, visit: https://example.test/claude-login\\n");
  const timer = setInterval(() => {}, 1000);
  const finish = (code) => {
    clearInterval(timer);
    process.exit(code);
  };
  process.on("SIGTERM", () => finish(0));
  process.on("SIGINT", () => finish(130));
  process.stdin.setEncoding("utf8");
  let authBuffer = "";
  process.stdin.on("data", (chunk) => {
    authBuffer += chunk;
    const lines = authBuffer.split("\\n");
    authBuffer = lines.pop() || "";
    for (const line of lines) {
      const code = line.trim();
      if (!code) continue;
      process.stdout.write(\`Received auth input: \${code}\\n\`);
      if (authStatePath) {
        writeFileSync(authStatePath, "logged_in\\n");
      }
      finish(0);
      return;
    }
  });
  return;
}

if (args[0] === "exec") {
  const prompt = args[args.length - 1] || "";
  process.stdout.write(JSON.stringify({
    type: "message",
    role: "assistant",
    content: \`fake-codex-exec-response: \${prompt}\`,
  }) + "\\n");
  process.exit(0);
}

if ((args.includes("-p") || args.includes("--print")) && !args.includes("--input-format")) {
  const prompt = args[args.length - 1] || "";
  process.stdout.write(JSON.stringify({
    type: "result",
    num_turns: 1,
    duration_ms: 1,
    result: \`fake-claude-print-response: \${prompt}\`,
  }) + "\\n");
  process.exit(0);
}

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--resume") {
    resumeSessionId = args[i + 1] || null;
    i += 1;
    continue;
  }
  if (arg === "--fork-session") {
    forkSession = true;
  }
}

const providerSessionId = forkSession
  ? \`fake-claude-child-\${randomUUID()}\`
  : (resumeSessionId || \`fake-claude-session-\${randomUUID()}\`);
let pendingRequestId = null;

setTimeout(() => {
  process.stdout.write(JSON.stringify({
    type: "system",
    subtype: "init",
    session_id: providerSessionId,
    model: "sonnet",
    tools: [],
  }) + "\\n");
}, 10);

let buffer = "";
function emitAssistant(text) {
  process.stdout.write(JSON.stringify({
    type: "assistant",
    message: {
      content: [{ type: "text", text }],
    },
  }) + "\\n");
  process.stdout.write(JSON.stringify({
    type: "result",
    num_turns: 1,
    duration_ms: 1,
    result: text,
  }) + "\\n");
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (err) {
      continue;
    }
    if (msg.type === "user") {
      const text = typeof msg.message?.content === "string" ? msg.message.content : "";
      if (text.includes("[emit-control-request]")) {
        pendingRequestId = "route-control-" + randomUUID();
        process.stdout.write(JSON.stringify({
          type: "control_request",
          request_id: pendingRequestId,
          request: {
            subtype: "can_use_tool",
            tool_name: "Write",
            input: {
              file_path: "/tmp/route-control-request.txt",
              content: "hello",
            },
            permission_suggestions: [
              { type: "setMode", mode: "acceptEdits", destination: "session" },
            ],
            decision_reason: "Path is outside allowed working directories",
            tool_use_id: "toolu_route",
          },
        }) + "\\n");
        continue;
      }
      emitAssistant(\`fake-claude-response: \${text}\`);
      continue;
    }
    if (msg.type === "control_response" && msg.response?.request_id === pendingRequestId) {
      pendingRequestId = null;
      emitAssistant("fake-claude-permission-resolved");
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`
  );
  chmodSync(fakeClaudePath, 0o755);
fakeClaudeAcpRunnerPath = join(fakeProviderBinDir, "claude-agent-acp");
  writeFileSync(
    fakeClaudeAcpRunnerPath,
    `#!/usr/bin/env node
const { randomUUID } = require("crypto");
const { appendFileSync } = require("fs");

const envLogPath = process.env.OYSTERUN_TEST_FAKE_PROVIDER_ENV_LOG;
if (envLogPath) {
  appendFileSync(envLogPath, JSON.stringify({
    argv: process.argv.slice(2),
    protocol: "acp-json-rpc",
    env: {
      OYSTERUN_HOST_ORIGIN: process.env.OYSTERUN_HOST_ORIGIN || "",
      OYSTERUN_CAPABILITY_TOKEN: process.env.OYSTERUN_CAPABILITY_TOKEN || "",
      OYSTERUN_MAIL_WRITE_TOKEN: process.env.OYSTERUN_MAIL_WRITE_TOKEN || "",
      OYSTERUN_CLI_BIN: process.env.OYSTERUN_CLI_BIN || "",
      OYSTERUN_SESSION_ID: process.env.OYSTERUN_SESSION_ID || "",
      OYSTERUN_AGENT_ID: process.env.OYSTERUN_AGENT_ID || "",
    },
  }) + "\\n");
}

let buffer = "";
let providerSessionId = null;
let activePromptId = null;
let pendingPermissionRequestId = null;

function writeJson(payload) {
  process.stdout.write(JSON.stringify(payload) + "\\n");
}

function respond(id, result) {
  writeJson({ jsonrpc: "2.0", id, result });
}

function notify(method, params = {}) {
  writeJson({ jsonrpc: "2.0", method, params });
}

function promptTextFromBlocks(blocks) {
  if (typeof blocks === "string") return blocks;
  if (!Array.isArray(blocks)) return "";
  return blocks
    .map((block) => {
      if (typeof block === "string") return block;
      if (typeof block?.text === "string") return block.text;
      if (typeof block?.content === "string") return block.content;
      return "";
    })
    .join("");
}

function emitAssistant(text) {
  notify("session/update", {
    sessionId: providerSessionId,
    update: {
      type: "agent_message",
      content: [{ type: "text", text }],
    },
  });
}

function completePrompt(id) {
  respond(id, { stopReason: "end_turn", usage: null });
}

function handleRequest(message) {
  if (message.method === "initialize") {
    respond(message.id, {
      protocolVersion: 1,
      agentInfo: { name: "fake-claude-acp" },
      capabilities: { loadSession: true },
    });
    return;
  }
  if (message.method === "initialized") {
    return;
  }
  if (message.method === "session/new" || message.method === "session/load") {
    providerSessionId =
      message.params?.sessionId ||
      providerSessionId ||
      \`fake-claude-acp-session-\${randomUUID()}\`;
    respond(message.id, {
      sessionId: providerSessionId,
      commands: [],
      configOptions: [
        {
          id: "model",
          label: "Model",
          currentValue: "sonnet",
          options: [{ id: "opus" }, { id: "sonnet" }, { id: "haiku" }],
        },
        {
          id: "effort",
          label: "Effort",
          currentValue: "high",
          options: [{ id: "low" }, { id: "medium" }, { id: "high" }],
        },
      ],
    });
    return;
  }
  if (message.method === "session/set_config_option") {
    if (!message.params?.configId || Object.prototype.hasOwnProperty.call(message.params, "configOptionId")) {
      writeJson({
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: -32602,
          message: "Invalid params",
          data: { expected: "configId" },
        },
      });
      return;
    }
    respond(message.id, {
      configOptions: [
        {
          id: "model",
          label: "Model",
          currentValue: message.params.configId === "model" ? message.params.value : "sonnet",
          options: [{ id: "opus" }, { id: "sonnet" }, { id: "haiku" }],
        },
        {
          id: "effort",
          label: "Effort",
          currentValue: message.params.configId === "effort" ? message.params.value : "high",
          options: [{ id: "low" }, { id: "medium" }, { id: "high" }],
        },
      ],
    });
    return;
  }
  if (message.method === "session/cancel") {
    notify("session/update", {
      sessionId: providerSessionId,
      update: { type: "usage_update", status: "cancelled" },
    });
    return;
  }
  if (message.method === "session/prompt") {
    const text = promptTextFromBlocks(message.params?.prompt);
    activePromptId = message.id;
    if (text.includes("[emit-control-request]")) {
      pendingPermissionRequestId = \`route-control-\${randomUUID()}\`;
      writeJson({
        jsonrpc: "2.0",
        id: pendingPermissionRequestId,
        method: "session/request_permission",
        params: {
          sessionId: providerSessionId,
          toolCall: {
            title: "Write",
            name: "Write",
            kind: "Write",
            input: {
              file_path: "/tmp/route-control-request.txt",
              content: "hello",
            },
          },
          options: [
            { id: "allow", kind: "allow_once", label: "Allow" },
            { id: "deny", kind: "reject_once", label: "Deny" },
          ],
        },
      });
      return;
    }
    setTimeout(() => {
      emitAssistant(\`fake-claude-response: \${text}\`);
      completePrompt(message.id);
      if (activePromptId === message.id) activePromptId = null;
    }, 10);
    return;
  }
  if (Object.prototype.hasOwnProperty.call(message, "id")) {
    respond(message.id, {});
  }
}

function handleResponse(message) {
  if (pendingPermissionRequestId && message.id === pendingPermissionRequestId) {
    pendingPermissionRequestId = null;
    setTimeout(() => {
      emitAssistant("fake-claude-permission-resolved");
      if (activePromptId) {
        completePrompt(activePromptId);
        activePromptId = null;
      }
    }, 10);
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (message.method) {
      handleRequest(message);
    } else if (Object.prototype.hasOwnProperty.call(message, "id")) {
      handleResponse(message);
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`
  );
  chmodSync(fakeClaudeAcpRunnerPath, 0o755);
fakeCodexPath = join(fakeProviderBinDir, "codex");
  symlinkSync(fakeClaudePath, fakeCodexPath);
fakeTmuxPath = join(fakeProviderBinDir, "tmux");
  writeFileSync(
    fakeTmuxPath,
    `#!/usr/bin/env node
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("fs");
const { dirname, join } = require("path");

function ensureDir(path) {
  mkdirSync(dirname(path), { recursive: true });
}

function getStatePath(socketPath) {
  return \`\${socketPath}.json\`;
}

function readState(socketPath) {
  const statePath = getStatePath(socketPath);
  if (!existsSync(statePath)) return null;
  return JSON.parse(readFileSync(statePath, "utf8"));
}

function writeState(socketPath, state) {
  ensureDir(socketPath);
  writeFileSync(socketPath, "");
  writeFileSync(getStatePath(socketPath), JSON.stringify(state, null, 2));
}

function removeState(socketPath) {
  rmSync(socketPath, { force: true });
  rmSync(getStatePath(socketPath), { force: true });
}

function parseArgs(argv) {
  const args = [...argv];
  let socketPath = "";
  // Oysterun invokes tmux with both -f /dev/null (ignore user config) and
  // -S <socket> (isolated server socket). Both flags can appear in either
  // order at the front of argv; strip them before the subcommand.
  let scanned = true;
  while (scanned) {
    scanned = false;
    if (args[0] === "-S") {
      socketPath = args[1] || "";
      args.splice(0, 2);
      scanned = true;
    } else if (args[0] === "-f") {
      args.splice(0, 2);
      scanned = true;
    }
  }
  return { socketPath, args };
}

function extractSessionName(target = "") {
  return String(target).split(":")[0];
}

const { socketPath, args } = parseArgs(process.argv.slice(2));
const command = args[0] || "";

if (!socketPath) {
  process.stderr.write("fake tmux requires -S\\n");
  process.exit(1);
}

if (command === "new-session") {
  const sessionName = args[args.indexOf("-s") + 1];
  const cwd = args[args.indexOf("-c") + 1];
  const state = {
    sessionName,
    cwd,
    dead: false,
    exitCode: null,
  };
  writeState(socketPath, state);
  process.exit(0);
}

if (command === "set-option") {
  process.exit(0);
}

const state = readState(socketPath);
if (!state) {
  process.stderr.write("session not found\\n");
  process.exit(1);
}

if (command === "list-panes") {
  process.stdout.write(\`\${state.dead ? 1 : 0} \${state.exitCode ?? 0}\\n\`);
  process.exit(0);
}

if (command === "kill-session") {
  removeState(socketPath);
  process.exit(0);
}

process.stderr.write(\`unsupported fake tmux command: \${command}\\n\`);
process.exit(1);
`
  );
  chmodSync(fakeTmuxPath, 0o755);

}

async function setupSegment23() {


}

async function setupSegment24() {
















}

async function setupSegment25() {

TEST_OYSTERUN_SEMANTIC_NAMESPACE = "org.oysterun.semantic.v1";
TEST_ROUTEC_SEARCH_CATEGORIES = [
    "message.user",
    "message.assistant",
    "tool.call",
    "tool.result",
    "status",
    "control.request",
    "control.outcome",
  ];


  // P455: the tool.call fallback text checks were retired; the redaction runs here.
}

async function setupSegment26() {





















ROUTEC_MATRIX_STORAGE_SCHEMA_VERSION =
    "routec.host_owned_matrix_storage.v1";
ROUTEC_MATRIX_STORAGE_DELTA_SCHEMA_VERSION =
    "routec.host_owned_matrix_storage.delta.v1";











}

async function setupSegment27() {










  // P289-A: a Session stream authenticates with an Authorization header, not a URL token.




routeTestPort = 39000 + Math.floor(Math.random() * 1000);
originalDashboardUserEnv = process.env.OYSTERUN_DASHBOARD_USER;
originalDashboardPasswordEnv = process.env.OYSTERUN_DASHBOARD_PASSWORD;
  process.env.OYSTERUN_DASHBOARD_USER = "env-dashboard-user";
  process.env.OYSTERUN_DASHBOARD_PASSWORD = "env-dashboard-password";
  hostConfig.writeConfig({
    dashboard_user: TEST_DASHBOARD_USER,
    dashboard_password_hash: TEST_DASHBOARD_PASSWORD_HASH,
  });
fakeProviderEnvLogPath = join(tempHomeDir, "fake-provider-env.jsonl");
  writeFileSync(fakeProviderEnvLogPath, "");
routeDefaultBrowseRoot = mkdtempSync(
    join(tmpdir(), "oysterun-route-default-browse-")
  );
routeAgentFolderA = join(routeDefaultBrowseRoot, "route-agent-a");
routeAgentFolderB = join(routeDefaultBrowseRoot, "route-agent-b");
routeAgentFolderC = join(routeDefaultBrowseRoot, "route-agent-c");
routeAgentFolderMissing = join(routeDefaultBrowseRoot, "route-agent-missing");
routeAgentFolderNoIndex = join(routeDefaultBrowseRoot, "route-agent-no-index");
routeAgentFolderWebsiteDisabled = join(
    routeDefaultBrowseRoot,
    "route-agent-website-disabled"
  );
routeAgentFolderPasswordMissingHash = join(
    routeDefaultBrowseRoot,
    "route-agent-password-missing-hash"
  );
routeAgentFolderHistoryWebsite = join(
    routeDefaultBrowseRoot,
    "route-agent-history-website"
  );
routeProviderOverrideFolder = mkdtempSync(
    join(tmpdir(), "oysterun-route-provider-override-")
  );
routeExternalStaticRoot = mkdtempSync(
    join(tmpdir(), "oysterun-route-external-static-")
  );
routeHtmlDir = join(routeDefaultBrowseRoot, "html-site");
routeNestedHtmlDir = join(routeDefaultBrowseRoot, "tutorial");
routeSharedAssetsDir = join(routeDefaultBrowseRoot, "assets");
routeExternalStaticSiteRoot = join(
    routeExternalStaticRoot,
    "static",
    "site"
  );
routeExternalTutorialDir = join(routeExternalStaticSiteRoot, "tutorial");
routeExternalAssetsDir = join(routeExternalStaticSiteRoot, "assets");
routeDeliverableRootA = join(routeAgentFolderA, "web_output");
routeDeliverableRootB = join(routeAgentFolderB, "web_output");
routeDeliverableRootC = join(routeAgentFolderC, "web_output");
routeDeliverableRootNoIndex = join(routeAgentFolderNoIndex, "web_output");
routeDeliverableRootWebsiteDisabled = join(
    routeAgentFolderWebsiteDisabled,
    "web_output"
  );
routeDeliverableRootPasswordMissingHash = join(
    routeAgentFolderPasswordMissingHash,
    "web_output"
  );
routeDeliverableRootHistoryWebsite = join(
    routeAgentFolderHistoryWebsite,
    "web_output"
  );
  mkdirSync(routeHtmlDir, { recursive: true });
  mkdirSync(routeNestedHtmlDir, { recursive: true });
  mkdirSync(routeSharedAssetsDir, { recursive: true });
  mkdirSync(routeExternalTutorialDir, { recursive: true });
  mkdirSync(routeExternalAssetsDir, { recursive: true });
  mkdirSync(routeDeliverableRootA, { recursive: true });
  mkdirSync(routeDeliverableRootB, { recursive: true });
  mkdirSync(routeDeliverableRootC, { recursive: true });
  mkdirSync(routeDeliverableRootNoIndex, { recursive: true });
  mkdirSync(routeDeliverableRootWebsiteDisabled, { recursive: true });
  mkdirSync(routeDeliverableRootPasswordMissingHash, { recursive: true });
  mkdirSync(routeDeliverableRootHistoryWebsite, { recursive: true });
  mkdirSync(join(routeDefaultBrowseRoot, "folder-a"), { recursive: true });
  mkdirSync(join(routeDefaultBrowseRoot, ".hidden-folder"), { recursive: true });
  writeFileSync(
    join(routeDefaultBrowseRoot, "notes.txt"),
    "default browse root file\n"
  );
  writeFileSync(join(routeDefaultBrowseRoot, ".env"), "SECRET_TOKEN=hidden\n");
  mkdirSync(join(routeDefaultBrowseRoot, "docs"), { recursive: true });
  writeFileSync(
    join(routeDefaultBrowseRoot, "docs", "notes.md"),
    "# Linked Notes\n"
  );
  writeFileSync(
    join(routeDefaultBrowseRoot, "README.md"),
    "# Preview\n\nSee docs/notes.md\n\nSite: /sites/route-agent-a/reports/detail/\n\nMarkdown site: [Site detail](/sites/route-agent-a/reports/detail/)\n\nExternal: https://example.com/docs\n"
  );
  writeFileSync(join(routeDefaultBrowseRoot, "sample.py"), "print('oysterun')\n");
  writeFileSync(
    join(routeDefaultBrowseRoot, "large_sample.py"),
    "print('line')\n".repeat(8000)
  );
  writeFileSync(
    join(routeDefaultBrowseRoot, "preview.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47])
  );
  writeFileSync(
    join(routeDefaultBrowseRoot, "vector.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#0f766e"/></svg>\n'
  );
  writeFileSync(
    join(routeDefaultBrowseRoot, "binary.bin"),
    Buffer.from([0x00, 0x01, 0x02, 0x03, 0x7f])
  );
  // P588: an ASCII-only PDF, which the text heuristic alone would call plain text.
  writeFileSync(
    join(routeDefaultBrowseRoot, "ascii.pdf"),
    "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"
  );
routeOverLimitDownloadPath = join(
    routeDefaultBrowseRoot,
    "over-limit-download.bin"
  );
  writeFileSync(routeOverLimitDownloadPath, "");
  truncateSync(routeOverLimitDownloadPath, 50 * 1024 * 1024 + 1);
  writeFileSync(
    join(routeHtmlDir, "index.html"),
    '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>Preview</h1><img src="pixel.png" alt="pixel"></body></html>'
  );
  writeFileSync(
    join(routeHtmlDir, "style.css"),
    "body { color: rgb(1, 2, 3); }\n"
  );
  writeFileSync(
    join(routeHtmlDir, "broken.html"),
    "<html><body><div><span>broken"
  );
  writeFileSync(
    join(routeHtmlDir, "pixel.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47])
  );
  writeFileSync(
    join(routeNestedHtmlDir, "index.html"),
    '<!doctype html><html><head><link rel="stylesheet" href="../assets/site.css"></head><body><h1>Tutorial</h1><img src="../assets/tutorial.png" alt="tutorial"></body></html>'
  );
  writeFileSync(
    join(routeSharedAssetsDir, "site.css"),
    "body { background: rgb(4, 5, 6); }\n"
  );
  writeFileSync(
    join(routeSharedAssetsDir, "tutorial.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47])
  );
  writeFileSync(
    join(routeExternalTutorialDir, "index.html"),
    '<!doctype html><html><head><link rel="stylesheet" href="../assets/site.css"></head><body><h1>External Tutorial</h1></body></html>'
  );
  writeFileSync(
    join(routeExternalAssetsDir, "site.css"),
    "body { color: rgb(7, 8, 9); }\n"
  );
  hostConfig.writeConfig({ default_browse_path: routeDefaultBrowseRoot });
  writeAgentSharedConfig(routeAgentFolderA, {
    web: {
      root: "web_output",
      access: "owner_only",
    },
  });
  writeAgentSharedConfig(routeAgentFolderB, {
    web: {
      root: "web_output",
      access: "public",
    },
  });
  writeAgentSharedConfig(routeAgentFolderC, {
    web: {
      root: "web_output",
      access: "password",
    },
  });
  writeAgentLocalConfig(routeAgentFolderC, {
    web: {
      password: TEST_DASHBOARD_PASSWORD,
    },
  });
  writeAgentSharedConfig(routeAgentFolderMissing, {
    web: {
      enabled: true,
      root: "web_output",
      access: "public",
    },
  });
  writeAgentSharedConfig(routeAgentFolderNoIndex, {
    web: {
      enabled: true,
      root: "web_output",
      access: "public",
    },
  });
  writeAgentSharedConfig(routeAgentFolderWebsiteDisabled, {
    web: {
      enabled: false,
      root: "web_output",
      access: "public",
    },
  });
  writeAgentSharedConfig(routeAgentFolderPasswordMissingHash, {
    web: {
      enabled: true,
      root: "web_output",
      access: "password",
    },
  });
  writeAgentSharedConfig(routeAgentFolderHistoryWebsite, {
    web: {
      root: "web_output",
      access: "public",
    },
  });
  writeFileSync(
    join(routeDeliverableRootA, "index.html"),
    '<!doctype html><html><head><link rel="stylesheet" href="assets/app.css"></head><body><h1>Owner Site</h1><a href="reports/detail/">Open detail</a><img src="assets/pixel.png" alt="pixel"></body></html>'
  );
  writeFileSync(
    join(routeDeliverableRootWebsiteDisabled, "index.html"),
    "<!doctype html><html><body><h1>Disabled Site</h1></body></html>"
  );
  mkdirSync(join(routeDeliverableRootA, "assets"), { recursive: true });
  mkdirSync(join(routeDeliverableRootA, "docs"), { recursive: true });
  mkdirSync(join(routeDeliverableRootA, "reports", "detail"), {
    recursive: true,
  });
  writeFileSync(
    join(routeDeliverableRootA, "assets", "app.css"),
    "body { color: rgb(4, 5, 6); }\n"
  );
  writeFileSync(
    join(routeDeliverableRootA, "assets", "pixel.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47])
  );
  writeFileSync(
    join(routeDeliverableRootA, "docs", "site-markdown.md"),
    "# Owner Site Markdown\n\nThis is a Host-served site markdown document.\n"
  );
  writeFileSync(
    join(routeDeliverableRootA, "reports", "detail", "index.html"),
    "<!doctype html><html><body><h1>Owner Detail</h1></body></html>"
  );
  writeFileSync(
    join(routeDeliverableRootB, "index.html"),
    '<!doctype html><html><head><link rel="stylesheet" href="assets/site.css"></head><body><h1>Public Site</h1><a href="nested/page.html">Nested page</a></body></html>'
  );
  mkdirSync(join(routeDeliverableRootB, "assets"), { recursive: true });
  mkdirSync(join(routeDeliverableRootB, "nested"), { recursive: true });
  writeFileSync(
    join(routeDeliverableRootB, "assets", "site.css"),
    "body { color: rgb(7, 8, 9); }\n"
  );
  writeFileSync(
    join(routeDeliverableRootB, "nested", "page.html"),
    "<!doctype html><html><body><h1>Nested Public Page</h1></body></html>"
  );
  writeFileSync(
    join(routeDeliverableRootC, "index.html"),
    '<!doctype html><html><head><link rel="stylesheet" href="assets/secret.css"></head><body><h1>Password Site</h1><a href="secret/inside.html">Inside</a></body></html>'
  );
  mkdirSync(join(routeDeliverableRootC, "assets"), { recursive: true });
  mkdirSync(join(routeDeliverableRootC, "secret"), { recursive: true });
  writeFileSync(
    join(routeDeliverableRootC, "assets", "secret.css"),
    "body { color: rgb(10, 11, 12); }\n"
  );
  writeFileSync(
    join(routeDeliverableRootC, "secret", "inside.html"),
    "<!doctype html><html><body><h1>Password Nested Page</h1></body></html>"
  );
  writeFileSync(
    join(routeDeliverableRootPasswordMissingHash, "index.html"),
    "<!doctype html><html><body><h1>Password Missing Hash Site</h1></body></html>"
  );
  writeFileSync(
    join(routeDeliverableRootHistoryWebsite, "index.html"),
    "<!doctype html><html><body><h1>History Website</h1></body></html>"
  );
  hostConfig.writeConfig({ transcript_retention_days: null });
  transcriptManager.appendTurn(
    routeAgentFolderA,
    "route-agent-a",
    "route-session-1",
    {
      role: "user",
      content: "resume me",
    }
  );

routeAgentAUpload = uploadManager.saveUploadedFiles(
    routeAgentFolderA,
    "route-agent-a",
    [
      {
        filename: "photo-a.png",
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      },
    ]
  )[0];
unsupportedUpload = uploadManager.saveUploadedFiles(
    routeAgentFolderA,
    "route-agent-a",
    [
      {
        filename: "notes.txt",
        buffer: Buffer.from("plain text"),
      },
    ]
  )[0];

  transcriptManager.appendTurn(
    routeAgentFolderA,
    "route-agent-a",
    "route-session-paged",
    [
      {
        role: "user",
        content: "page oldest",
        timestamp: "2026-03-24T04:00:00.000Z",
        message_id: "route-user-oldest",
      },
      {
        role: "assistant",
        content: "page oldest reply",
        timestamp: "2026-03-24T04:00:00.000Z",
        parent_message_id: "route-user-oldest",
      },
      {
        role: "user",
        content: `[Attached files]\n${routeAgentAUpload.saved_path}\n\nUser message:\nattachment context`,
        timestamp: "2026-03-24T04:00:01.000Z",
        message_id: "route-user-attachment",
      },
      {
        role: "assistant",
        content: "page newer reply",
        timestamp: "2026-03-24T04:00:02.000Z",
        parent_message_id: "route-user-attachment",
      },
      {
        role: "user",
        content: "page newest",
        timestamp: "2026-03-24T04:00:03.000Z",
        message_id: "route-user-newest",
      },
    ]
  );

  transcriptManager.appendTurn(
    routeAgentFolderA,
    "route-agent-a",
    "route-session-grouped",
    [
      {
        role: "user",
        content: "grouped resume request",
        timestamp: "2026-03-24T04:10:00.000Z",
        message_id: "route-user-grouped",
      },
      {
        role: "assistant",
        content: "grouped reasoning",
        timestamp: "2026-03-24T04:10:01.000Z",
        message_type: "thinking",
        turn_id: "route-turn-1",
        parent_message_id: "route-user-grouped",
      },
      {
        role: "assistant",
        content: JSON.stringify({
          type: "tool.call",
          name: "exec_command",
          input: { command: "pwd" },
        }),
        timestamp: "2026-03-24T04:10:02.000Z",
        message_type: "tool_call",
        turn_id: "route-turn-1",
        parent_message_id: "route-user-grouped",
      },
      {
        role: "assistant",
        content: "grouped final reply",
        timestamp: "2026-03-24T04:10:03.000Z",
        turn_id: "route-turn-1",
        parent_message_id: "route-user-grouped",
      },
    ]
  );

  mkdirSync(join(routeAgentFolderA, "docs"), { recursive: true });
  writeFileSync(
    join(routeAgentFolderA, "docs", "link_notes.md"),
    "# Route Link Notes\n"
  );
  transcriptManager.appendTurn(
    routeAgentFolderA,
    "route-agent-a",
    "route-session-links",
    [
      {
        role: "assistant",
        content:
          "Open docs/link_notes.md then /sites/route-agent-a/reports/detail/, [Site detail](/sites/route-agent-a/reports/detail/), and https://example.com/route-links",
        timestamp: "2026-03-24T04:11:00.000Z",
        message_id: "route-assistant-links",
      },
    ]
  );

routeSessionPagedMatrixMedia = [
    {
      resource_ref: routeAgentAUpload.saved_path,
      filename: routeAgentAUpload.saved_path.split("/").pop(),
      mime_type: "image/png",
      byte_size: routeAgentAUpload.size,
      is_image: true,
    },
  ];
  await seedRouteCMatrixTranscriptRows({
    sessionId: "route-session-paged",
    rows: [
      {
        role: "user",
        content: "page oldest",
        messageId: "route-user-oldest",
      },
      {
        role: "assistant",
        content: "page oldest reply",
        parentMessageId: "route-user-oldest",
      },
      {
        role: "user",
        content: `[Attached files]\n${routeAgentAUpload.saved_path}\n\nUser message:\nattachment context`,
        messageId: "route-user-attachment",
        media: routeSessionPagedMatrixMedia,
        info: { mimetype: "image/png" },
      },
      {
        role: "assistant",
        content: "page newer reply",
        parentMessageId: "route-user-attachment",
      },
      {
        role: "user",
        content: "page newest",
        messageId: "route-user-newest",
      },
    ],
  });

routeSessionLinksTranscript = transcriptManager.getTranscript(
    routeAgentFolderA,
    "route-agent-a",
    "route-session-links"
  );
  await seedRouteCMatrixTranscriptRows({
    sessionId: "route-session-links",
    rows: [
      {
        role: "assistant",
        content:
          "Open docs/link_notes.md then /sites/route-agent-a/reports/detail/, [Site detail](/sites/route-agent-a/reports/detail/), and https://example.com/route-links",
        messageId: "route-assistant-links",
        contentLinkAnnotations: routeSessionLinksTranscript[0].link_annotations,
      },
    ],
  });

  transcriptManager.appendTurn(
    routeAgentFolderA,
    "route-agent-a",
    "route-session-search-a",
    [
      {
        role: "user",
        content: "nebula alpha request",
        timestamp: "2026-03-24T05:00:00.000Z",
      },
      {
        role: "assistant",
        content: "nebula alpha reply",
        timestamp: "2026-03-24T05:00:01.000Z",
      },
    ]
  );

  transcriptManager.appendTurn(
    routeAgentFolderA,
    "route-agent-a",
    "route-session-search-b",
    [
      {
        role: "user",
        content: "follow-up about nebula beta details",
        timestamp: "2026-03-24T05:10:00.000Z",
      },
    ]
  );

  transcriptManager.appendTurn(
    routeAgentFolderB,
    "route-agent-b",
    "route-session-search-other-agent",
    [
      {
        role: "user",
        content: "nebula outside agent scope",
        timestamp: "2026-03-24T05:20:00.000Z",
      },
    ]
  );

  transcriptManager.appendTurn(
    routeAgentFolderA,
    "route-agent-a",
    "route-session-attachments",
    [
      {
        role: "user",
        content: `[Attached files]\n${unsupportedUpload.saved_path}\n\nUser message:\ntext attachment context`,
        timestamp: "2026-03-24T06:00:00.000Z",
      },
      {
        role: "assistant",
        content: "text attachment reply",
        timestamp: "2026-03-24T06:00:01.000Z",
      },
      {
        role: "user",
        content: `[Attached files]\n${routeAgentAUpload.saved_path}\n\nUser message:\nimage attachment context`,
        timestamp: "2026-03-24T06:00:02.000Z",
      },
    ]
  );

  // Seed the shared SQLite store before the Host starts its background writers.
  routeTestServer = await startHostServerForRouteTests(routeTestPort, {
    OYSTERUN_TEST_NOW_FILE: routeTestNowFile,
    OYSTERUN_TEST_FAKE_PROVIDER_ENV_LOG: fakeProviderEnvLogPath,
  });
  routeTestToken = await createDashboardToken(routeTestServer.baseURL);
  routeTestSession = await createDashboardSession(routeTestServer.baseURL);
  routeProjectRefreshResponse = await fetch(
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
    routeProjectRefreshResponse.status === 200,
    `expected Browser Root project refresh 200, got ${routeProjectRefreshResponse.status}`
  );

}

async function setupSegment28() {


  // P415: the Host terminal is streamed over /terminal/stream; the polled
  // session, text and key routes and Host URL extraction are gone.

}

async function setupSegment29() {



}

async function setupSegment30() {

  // Superseded by P017 raw Matrix event pagination.
}

async function setupSegment31() {


}

async function setupSegment32() {

  // Superseded by P017 one-Matrix-event plus SQLite continuation storage.
}

async function setupSegment33() {


  // Superseded by P017 SQLite continuation proof and retained-event cardinality.
}

async function setupSegment34() {

  // Superseded by P017 individual raw Matrix tool rows.
}

async function setupSegment35() {


}

async function setupSegment36() {

  // P455 (Manager ROUND_20261105): the shell runs only after terminal.command.started
  // is committed to the bound Matrix room. A wrong room makes that write fail for real.
}

const SETUP_SEGMENTS = [setupSegment0, setupSegment1, setupSegment2, setupSegment3, setupSegment4, setupSegment5, setupSegment6, setupSegment7, setupSegment8, setupSegment9, setupSegment10, setupSegment11, setupSegment12, setupSegment13, setupSegment14, setupSegment15, setupSegment16, setupSegment17, setupSegment18, setupSegment19, setupSegment20, setupSegment21, setupSegment22, setupSegment23, setupSegment24, setupSegment25, setupSegment26, setupSegment27, setupSegment28, setupSegment29, setupSegment30, setupSegment31, setupSegment32, setupSegment33, setupSegment34, setupSegment35, setupSegment36];
let setupDone = 0;
export async function setupThrough(index) {
  while (setupDone <= index) {
    await SETUP_SEGMENTS[setupDone]();
    setupDone += 1;
  }
}

export function setRouteTestToken(token) {
  routeTestToken = token;
}

export async function finishBoundaryTests() {
  await setupThrough(36);
  await stopHostServerForRouteTests(routeTestServer);
  if (originalDashboardUserEnv === undefined) {
    delete process.env.OYSTERUN_DASHBOARD_USER;
  } else {
    process.env.OYSTERUN_DASHBOARD_USER = originalDashboardUserEnv;
  }
  if (originalDashboardPasswordEnv === undefined) {
    delete process.env.OYSTERUN_DASHBOARD_PASSWORD;
  } else {
    process.env.OYSTERUN_DASHBOARD_PASSWORD = originalDashboardPasswordEnv;
  }

  rmSync(tempAgentDir, { recursive: true, force: true });
  rmSync(tempCodexDefaultDir, { recursive: true, force: true });
  rmSync(tempProviderSwitchDir, { recursive: true, force: true });
  rmSync(tempCodexInvalidModelDir, { recursive: true, force: true });
  rmSync(tempCodexApprovalDir, { recursive: true, force: true });
  rmSync(tempLayeredConfigDir, { recursive: true, force: true });
  rmSync(tempInvalidLocalDir, { recursive: true, force: true });
  rmSync(extraAllowedDir, { recursive: true, force: true });
  rmSync(routeAgentFolderA, { recursive: true, force: true });
  rmSync(routeAgentFolderB, { recursive: true, force: true });
  rmSync(routeDefaultBrowseRoot, { recursive: true, force: true });
  rmSync(routeExternalStaticRoot, { recursive: true, force: true });
  rmSync(routeProviderOverrideFolder, { recursive: true, force: true });
  rmSync(tempConfigDir, { recursive: true, force: true });
  rmSync(tempHomeDir, { recursive: true, force: true });
  process.env.HOME = originalHome;
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}
