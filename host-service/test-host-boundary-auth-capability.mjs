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
  MAIL_CREATE_SCOPE,
  MailStore,
  PROVIDER_AUTH_FAILURE_RECORDER_SCHEMA,
  ROUTEC_MATRIX_DURABLE_SOURCE,
  ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
  SessionManager,
  TEST_DASHBOARD_PASSWORD,
  TEST_DASHBOARD_USER,
  __dirname,
  assert,
  assertThrows,
  buildCompleteSessionSetupBody,
  buildProviderAuthFailureRecord,
  buildRouteTestProductSessionSetupBody,
  claudeAcpModelDiscovery,
  clearRouteCMatrixReadAuthorityForTests,
  createFakeChildProcess,
  createFakeClaudeAcpModelDiscoverySpawn,
  createNoopProviderTrust,
  createRouteCMatrixFacadeHarness,
  dashboardPassword,
  ensureRouteCMatrixControlBinding,
  failed,
  fakeClaudeAuthStatePath,
  fakeProviderEnvLogPath,
  fetchDashboardJson,
  fetchDashboardPostJson,
  fetchDeliverableAsset,
  fetchDevFileDownload,
  fetchDevFsAsset,
  fetchSiteAsset,
  finishBoundaryTests,
  getRouteCMatrixRoomBinding,
  hasAgentCapability,
  hashCapabilityToken,
  hostConfig,
  hostConfigPath,
  hostLoginBootstrapTokens,
  isProviderAuthFailureRecorderEnabled,
  listRouteCFacadeTokenProofs,
  movedDebugConfigKeys,
  openTerminalStreamForRouteTest,
  postDashboardJson,
  prepareRouteCMatrixIntakeForProviderDelivery,
  providerTrust,
  readJsonFile,
  resolveAgentRuntimeConfig,
  resolveAgentWebConfig,
  routeAgentFolderA,
  routeCBuildToolCallSameEventFallbackBody,
  routeCMatrixFacadeRequest,
  routeCMatrixTranscriptPreviewRequest,
  routeDefaultBrowseRoot,
  routeHtmlDir,
  routeProviderOverrideFolder,
  routeTestServer,
  routeTestSession,
  routeTestToken,
  runStackDashboardCredentialCli,
  setRouteTestToken,
  setupThrough,
  stackDashboardCredentials,
  summarizeAgentConfig,
  tempConfigDir,
  tempHomeDir,
  tempInvalidSharedWebDir,
  tempWebConfigDir,
  test,
  testAsync,
  transcriptStore,
  waitForCondition,
  withMockedDateNowAsync,
  withTempConfigDir,
  writeAgentLocalConfig,
  routeAgentFolderC,
  writeAgentSharedConfig,
  writeProviderAuthFailureRecord,
  writeRouteCMatrixStorageMessage,
} from "./host-boundary-test-support.mjs";

// P455 section 4 step 4: the auth-capability part of the former test-host-boundary.mjs.

await setupThrough(0);
test("hasAgentCapability checks per-agent capability", () => {
  const claims = {
    agent_ids: ["agent-a"],
    agent_perms: {
      "agent-a": {
        can_chat: true,
        can_start_session: false,
        can_manage_config: false,
      },
    },
  };
  assert(
    hasAgentCapability(claims, "agent-a", "can_chat") === true,
    "missing can_chat"
  );
  assert(
    hasAgentCapability(claims, "agent-a", "can_start_session") === false,
    "unexpected can_start_session"
  );
});

test("dashboard auth bypasses capability checks", () => {
  const claims = { _dashboardAuth: true, agent_ids: [], agent_perms: {} };
  assert(
    hasAgentCapability(claims, "any-agent", "can_manage_config") === true,
    "dashboard should bypass"
  );
});

await setupThrough(2);
await testAsync(
  "Claude ACP model discovery reads configOptions through managed runner and keeps Claude CLI auth separate",
  async () => {
    const hostServiceDir = mkdtempSync(join(tmpdir(), "oysterun-claude-acp-discovery-"));
    try {
      mkdirSync(join(hostServiceDir, "node_modules", ".bin"), { recursive: true });
      const fakeRunner = join(
        hostServiceDir,
        "node_modules",
        ".bin",
        claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_BIN
      );
      const fakeClaudeCli = join(hostServiceDir, "claude");
      writeFileSync(fakeRunner, "#!/bin/sh\nexit 0\n");
      writeFileSync(fakeClaudeCli, "#!/bin/sh\nexit 0\n");
      chmodSync(fakeRunner, 0o755);
      chmodSync(fakeClaudeCli, 0o755);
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
      const fake = createFakeClaudeAcpModelDiscoverySpawn();
      const result =
        await claudeAcpModelDiscovery.discoverClaudeAcpProviderModels({
          hostServiceDir,
          claudeCommand: fakeClaudeCli,
          spawnFn: fake.spawnFn,
          timeoutMs: 1000,
        });
      assert(
        fake.spawned[0].command === fakeRunner,
        "Claude ACP discovery must spawn the managed host-service dependency bin"
      );
      assert(
        fake.spawned[0].options.env.OPENAB_AGENT_COMMAND === fakeClaudeCli &&
          fake.spawned[0].options.env.CLAUDE_CODE_EXECUTABLE === fakeClaudeCli,
        "Claude ACP discovery should pass the existing Claude CLI auth-compatible command separately"
      );
      assert(
        fake.requests.map((request) => request.method).join(",") ===
          "initialize,session/new,session/set_config_option,session/set_config_option",
        `unexpected Claude ACP request sequence ${fake.requests
          .map((request) => request.method)
          .join(",")}`
      );
      assert(
        fake.notifications.some((entry) => entry.method === "initialized"),
        "Claude ACP discovery should send initialized notification"
      );
      assert(
        result.runner_package ===
          claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE &&
          result.runner_version ===
            claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION &&
          result.auth_compatibility_source === "claude_cli",
        `unexpected Claude ACP discovery runtime metadata ${JSON.stringify(result)}`
      );
      assert(
        result.models.some((entry) => entry.id === "claude-sonnet-4-20250514") &&
          result.models.some((entry) => entry.id === "claude-opus-4-20250514"),
        `expected ACP configOptions models merged into Claude catalog, got ${JSON.stringify(
          result.models
        )}`
      );
      assert(
        JSON.stringify(
          result.models.find((entry) => entry.id === "claude-sonnet-4-20250514")
            ?.reasoningEffortOptions
        ) === JSON.stringify(["auto", "low", "high"]) &&
          JSON.stringify(
            result.models.find((entry) => entry.id === "claude-opus-4-20250514")
              ?.reasoningEffortOptions
          ) === JSON.stringify(["auto", "medium", "max"]),
        `expected model-specific Claude ACP effort options, got ${JSON.stringify(
          result.models
        )}`
      );
      const missingConfig = createFakeClaudeAcpModelDiscoverySpawn({
        sessionResult: { sessionId: "no-config-options" },
      });
      let missingError = null;
      try {
        await claudeAcpModelDiscovery.discoverClaudeAcpProviderModels({
          hostServiceDir,
          claudeCommand: fakeClaudeCli,
          spawnFn: missingConfig.spawnFn,
          timeoutMs: 1000,
        });
      } catch (err) {
        missingError = err;
      }
      assert(
        missingError?.code === "claude_acp_model_config_missing",
        `expected missing configOptions to fail visible, got ${missingError?.code}`
      );
    } finally {
      rmSync(hostServiceDir, { recursive: true, force: true });
    }
  }
);

await setupThrough(3);
test("P66 debug split keeps config.dev.json credential-only and Host Preferences non-exposing", () => {
  const configSource = readFileSync(join(__dirname, "config.mjs"), "utf8");
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  const hostPreferencesSource = readFileSync(
    join(__dirname, "../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"),
    "utf8"
  );
  assert(
    configSource.includes("config.debug.json") &&
      configSource.includes("getDebugConfigPath") &&
      configSource.includes("readDebugConfig") &&
      configSource.includes("writeDebugConfig") &&
      configSource.includes("mergeRuntimeConfigWithDebugOverrides") &&
      !configSource.includes("config.dev.json"),
    "P66 debug loader must use config.debug.json and leave config.dev.json out of runtime debug loading"
  );
  assert(
    configSource.includes("Unsupported config.debug.json key") &&
      configSource.includes("dashboard_password_hash") &&
      !configSource.includes("telegram_bot_token"),
    "P66 debug loader must reject non-allowlisted secret keys instead of treating them as debug config"
  );

  const preferencesPutStart = serverSource.indexOf(
    'if (req.method === "PUT" && path === "/dev/preferences")'
  );
  const preferencesPutEnd = serverSource.indexOf(
    'if (req.method === "GET" && path === "/dev/file")',
    preferencesPutStart
  );
  const preferencesPutSource = serverSource.slice(
    preferencesPutStart,
    preferencesPutEnd
  );
  assert(
    preferencesPutStart >= 0 && preferencesPutEnd > preferencesPutStart,
    "expected bounded Host Preferences PUT source for P66 static check"
  );
  for (const key of movedDebugConfigKeys) {
    if (key === "provider_permission") {
      assert(
        !preferencesPutSource.includes('"provider_permission"') &&
          !preferencesPutSource.includes("'provider_permission'") &&
          !preferencesPutSource.includes("provider_permission:"),
        `Host Preferences PUT must not accept moved debug key ${key}`
      );
    } else {
      assert(
        !preferencesPutSource.includes(key),
        `Host Preferences PUT must not accept moved debug key ${key}`
      );
    }
    assert(
      !hostPreferencesSource.includes(`id="host-preferences-${key}`) &&
        !hostPreferencesSource.includes(`name="${key}"`),
      `Host Preferences UI must not expose a debug control for ${key}`
    );
  }
  assert(
    configSource.includes("routec_matrix_storage_cache_enabled") &&
      configSource.includes("transcript_retention_days"),
    "P66 split must preserve non-moved Route C config fields in config.json"
  );
});

test("P90 login expiry TTL controls are debug-only and legacy product TTL is ignored", () => {
  withTempConfigDir(() => {
    hostConfig.writeConfig({
      dashboard_session_ttl_hours: 24,
      debug_dashboard_session_ttl_hours: 3,
      debug_routec_facade_token_ttl_ms: "1500",
    });
    const savedConfig = readJsonFile(hostConfig.getConfigPath());
    const savedDebugConfig = readJsonFile(hostConfig.getDebugConfigPath());
    const runtimeConfig = hostConfig.readConfig();
    assert(
      !Object.prototype.hasOwnProperty.call(
        savedConfig,
        "dashboard_session_ttl_hours"
      ),
      "legacy dashboard_session_ttl_hours writes must not persist in config.json"
    );
    assert(
      savedDebugConfig.debug_dashboard_session_ttl_hours === 3 &&
        savedDebugConfig.debug_routec_facade_token_ttl_ms === 1500,
      "P90 TTL writes must persist in config.debug.json"
    );
    assert(
      runtimeConfig.debug_dashboard_session_ttl_hours === 3 &&
        runtimeConfig.debug_routec_facade_token_ttl_ms === 1500 &&
        !Object.prototype.hasOwnProperty.call(
          runtimeConfig,
          "dashboard_session_ttl_hours"
        ),
      "P90 runtime TTL values must come only from config.debug.json"
    );

    writeFileSync(
      hostConfig.getConfigPath(),
      `${JSON.stringify(
        {
          ...hostConfig.getDefaultConfig(),
          dashboard_session_ttl_hours: 24,
        },
        null,
        2
      )}\n`
    );
    rmSync(hostConfig.getDebugConfigPath(), { force: true });
    const legacyRuntimeConfig = hostConfig.readConfig();
    const migratedConfig = readJsonFile(hostConfig.getConfigPath());
    assert(
      legacyRuntimeConfig.debug_dashboard_session_ttl_hours === -1 &&
        legacyRuntimeConfig.debug_routec_facade_token_ttl_ms === -1 &&
        !Object.prototype.hasOwnProperty.call(
          legacyRuntimeConfig,
          "dashboard_session_ttl_hours"
        ) &&
        !Object.prototype.hasOwnProperty.call(
          migratedConfig,
          "dashboard_session_ttl_hours"
        ),
      "legacy config.json dashboard_session_ttl_hours must be ignored and removed"
    );
  });
});

test("P90 debug login expiry TTLs reject invalid values", () => {
  withTempConfigDir(() => {
    const debugConfigPath = hostConfig.getDebugConfigPath();
    for (const [key, message] of [
      [
        "debug_dashboard_session_ttl_hours",
        "debug_dashboard_session_ttl_hours must be -1 or a positive integer",
      ],
      [
        "debug_routec_facade_token_ttl_ms",
        "debug_routec_facade_token_ttl_ms must be -1 or a positive integer",
      ],
    ]) {
      writeFileSync(debugConfigPath, `${JSON.stringify({ [key]: 0 })}\n`);
      let err = null;
      try {
        hostConfig.readDebugConfig();
      } catch (caughtErr) {
        err = caughtErr;
      }
      assert(err instanceof Error, `expected invalid ${key} to throw`);
      assert(
        err.message === message,
        `unexpected ${key} error: ${err?.message}`
      );
    }
  });
});

test("P90 auth-loss diagnostics preserve client event names and allow Capacitor bootstrap origin", () => {
  const matrixFacadeSource = readFileSync(
    resolve(__dirname, "matrix-facade.mjs"),
    "utf-8"
  );
  const capacitorBootstrapSource = readFileSync(
    resolve(__dirname, "../dev/client/web-chat/capacitor-bootstrap/index.html"),
    "utf-8"
  );
  assert(
    matrixFacadeSource.includes("normalizeRouteCClientDiagnosticEvent(body)") &&
      matrixFacadeSource.includes('requestOrigin === "capacitor://localhost"') &&
      matrixFacadeSource.includes(
        "event: normalizeRouteCClientDiagnosticEvent(body)"
      ),
    "Route C auth-loss diagnostics must preserve dashboard/bootstrap event names and accept the bundled Capacitor bootstrap origin"
  );
  assert(
    capacitorBootstrapSource.includes("event: 'capacitor_bootstrap_stage'") &&
      capacitorBootstrapSource.includes("'before_dashboard_navigation'") &&
      capacitorBootstrapSource.includes(
        "'dashboard_navigation_still_on_bootstrap'"
      ) &&
      !capacitorBootstrapSource.includes("dashboard_token: token") &&
      !capacitorBootstrapSource.includes("password: passwordInput"),
    "Capacitor runtime bootstrap must emit redacted stage diagnostics around Host login and navigation"
  );
});

test("dashboard password hashes verify and reject mismatches", () => {
  const passwordHash = dashboardPassword.hashDashboardPassword(
    "correct horse battery staple"
  );
  assert(
    passwordHash.startsWith("scrypt$"),
    `unexpected password hash format: ${passwordHash}`
  );
  assert(
    dashboardPassword.verifyDashboardPassword(
      "correct horse battery staple",
      passwordHash
    ) === true,
    "expected password hash to verify the original password"
  );
  assert(
    dashboardPassword.verifyDashboardPassword(
      "wrong password",
      passwordHash
    ) === false,
    "expected password hash verification to fail for mismatched passwords"
  );
});

test("P204 Direct Host login QR payload contains only bounded login fields", () => {
  const payload = hostLoginBootstrapTokens.buildDirectHostLoginQrPayload({
    hostId: "host-p204",
    directHostUrl: "http://100.85.20.96:4402",
    bootstrapToken: "bootstrap-token-p204",
    expiresAt: "2026-06-04T00:15:00.000Z",
  });
  assert(
    payload.type ===
      hostLoginBootstrapTokens.HOST_LOGIN_BOOTSTRAP_QR_TYPE,
    `unexpected QR type: ${payload.type}`
  );
  assert(
    payload.bootstrap_token === "bootstrap-token-p204",
    "expected bootstrap_token in QR payload"
  );
  const serialized = JSON.stringify(payload);
  for (const forbidden of [
    "host_credential",
    "device_token",
    "dashboard_password",
    "dashboard_password_hash",
    "frp_token",
  ]) {
    assert(
      !serialized.includes(forbidden),
      `Direct Host login QR must not include ${forbidden}`
    );
  }
  const compactPayload =
    hostLoginBootstrapTokens.buildCompactDirectHostLoginQrPayload({
      hostId: payload.host_id,
      directHostUrl: payload.direct_host_url,
      bootstrapToken: payload.bootstrap_token,
      expiresAt: payload.expires_at,
    });
  assert(
    compactPayload.t ===
      hostLoginBootstrapTokens.HOST_LOGIN_BOOTSTRAP_COMPACT_QR_TYPE,
    `unexpected compact QR type: ${compactPayload.t}`
  );
  assert(
    compactPayload.h === payload.host_id &&
      compactPayload.u === payload.direct_host_url &&
      compactPayload.b === payload.bootstrap_token &&
      compactPayload.e === Date.parse(payload.expires_at) / 1000,
    `unexpected compact QR payload: ${JSON.stringify(compactPayload)}`
  );
  assert(
    JSON.stringify(compactPayload).length < serialized.length,
    "compact QR payload should be shorter than verbose QR payload"
  );
});

test("P064/P296 Host Preferences login QR always uses the formal Host URL", () => {
  // P296: a retired Direct mode or Direct URL never selects the QR address.
  const formerDirect = hostLoginBootstrapTokens.selectHostLoginQrTarget({
    connectionMode: "direct",
    directHostUrl: "http://192.0.2.10:8802",
    managedEndpoint: "https://h-managed.tunnel.oysterun.com",
    managedTunnelStatus: "ready",
  });
  assert(
    formerDirect.endpoint_kind === "managed" &&
      formerDirect.host_url === "https://h-managed.tunnel.oysterun.com",
    `unexpected login QR target for a former Direct Host: ${JSON.stringify(formerDirect)}`
  );

  const managed = hostLoginBootstrapTokens.selectHostLoginQrTarget({
    connectionMode: "cloud",
    directHostUrl: "http://192.0.2.10:8802",
    managedEndpoint: "https://h-managed.tunnel.oysterun.com",
    managedTunnelStatus: "ready",
  });
  assert(
    managed.endpoint_kind === "managed" &&
      managed.host_url === "https://h-managed.tunnel.oysterun.com",
    `unexpected Managed login QR target: ${JSON.stringify(managed)}`
  );

  assertThrows(
    () =>
      hostLoginBootstrapTokens.selectHostLoginQrTarget({
        connectionMode: "cloud",
        directHostUrl: "http://192.0.2.10:8802",
        managedEndpoint: "https://h-managed.tunnel.oysterun.com",
        managedTunnelStatus: "pending",
      }),
    /Managed Endpoint is not ready/
  );
  assertThrows(
    () =>
      hostLoginBootstrapTokens.selectHostLoginQrTarget({
        connectionMode: "cloud",
        managedEndpoint: "http://h-managed.tunnel.oysterun.com",
        managedTunnelStatus: "ready",
      }),
    /must use HTTPS/
  );
});

await testAsync("P204 Host login bootstrap tokens are hash-only, expiring, and single-use", async () => {
  const { default: Database } = await import("better-sqlite3");
  let nowMs = Date.UTC(2026, 5, 4, 0, 0, 0);
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-p204-token-store-"));
  const dbPath = join(configDir, "oysterun.sqlite");
  const store = new hostLoginBootstrapTokens.HostLoginBootstrapTokenStore({
    dbPath,
    clock: () => nowMs,
  });
  const created = store.createToken({ ttlMs: 60_000 });
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db
      .prepare(
        "SELECT token_hash, created_at_ms, expires_at_ms, consumed_at_ms FROM host_login_bootstrap_tokens"
      )
      .get();
    assert(row, "expected persisted bootstrap token row");
    assert(
      row.token_hash !== created.token &&
        !JSON.stringify(row).includes(created.token),
      "bootstrap token store must not persist plaintext token"
    );
    assert(
      row.expires_at_ms === nowMs + 60_000,
      `expected ttl-backed expiry, got ${row.expires_at_ms}`
    );
  } finally {
    db.close();
  }

  const consumed = store.consumeToken(created.token);
  assert(consumed.ok === true, "expected first consume to succeed");
  const repeat = store.consumeToken(created.token);
  assert(
    repeat.ok === false && repeat.reason === "already_consumed",
    `expected already_consumed on token reuse, got ${JSON.stringify(repeat)}`
  );

  const expired = store.createToken({ ttlMs: 1_000 });
  nowMs += 2_000;
  const expiredResult = store.consumeToken(expired.token);
  assert(
    expiredResult.ok === false && expiredResult.reason === "expired",
    `expected expired token rejection, got ${JSON.stringify(expiredResult)}`
  );
  store.close();
});

test("stack dashboard credential readiness gives retired fixed verification stacks no shared default credential", () => {
  withTempConfigDir((configDir) => {
    const previousStackUser = process.env.OYSTERUN_STACK_DASHBOARD_USER;
    const previousStackPassword = process.env.OYSTERUN_STACK_DASHBOARD_PASSWORD;
    delete process.env.OYSTERUN_STACK_DASHBOARD_USER;
    delete process.env.OYSTERUN_STACK_DASHBOARD_PASSWORD;
    try {
      const configPath = join(configDir, "config.json");
      const proofPath = join(configDir, "stack_dashboard_credentials.json");
      writeFileSync(
        configPath,
        JSON.stringify({ port: 4402, default_browse_path: "/tmp/oysterun-readiness" }, null, 2) + "\n"
      );
      for (const stackName of ["test1", "test4"]) {
        let refusal = null;
        try {
          stackDashboardCredentials.ensureStackDashboardCredentials({
            stackName,
            hostOrigin: "http://localhost:4402",
            configDir,
            proofPath,
          });
        } catch (error) {
          refusal = error;
        }
        assert(
          refusal && /explicit stack dashboard credentials required/.test(refusal.message),
          `${stackName} must not receive a shared default dashboard credential`
        );
      }
      assert(!existsSync(proofPath), "no proof is written on refusal");
    } finally {
      if (previousStackUser === undefined) {
        delete process.env.OYSTERUN_STACK_DASHBOARD_USER;
      } else {
        process.env.OYSTERUN_STACK_DASHBOARD_USER = previousStackUser;
      }
      if (previousStackPassword === undefined) {
        delete process.env.OYSTERUN_STACK_DASHBOARD_PASSWORD;
      } else {
        process.env.OYSTERUN_STACK_DASHBOARD_PASSWORD = previousStackPassword;
      }
    }
  });
});

test("stack dashboard credential readiness preserves existing complete stack credentials", () => {
  withTempConfigDir((configDir) => {
    const configPath = join(configDir, "config.json");
    const existingHash = dashboardPassword.hashDashboardPassword(
      "custom-stack-password"
    );
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          port: 4402,
          dashboard_user: "custom-admin",
          dashboard_password_hash: existingHash,
          display_name: "custom stack",
        },
        null,
        2
      ) + "\n"
    );
    const proof = stackDashboardCredentials.ensureStackDashboardCredentials({
      stackName: "beta",
      hostOrigin: "http://localhost:9903",
      configDir,
    });
    const saved = JSON.parse(readFileSync(configPath, "utf-8"));
    assert(
      saved.dashboard_user === "custom-admin",
      "expected existing dashboard user to be preserved"
    );
    assert(
      saved.dashboard_password_hash === existingHash,
      "expected existing dashboard hash to be preserved"
    );
    assert(
      saved.display_name === "custom stack",
      "expected non-credential fields to be preserved"
    );
    assert(
      proof.existing_stack_credentials_preserved === true,
      "expected proof to record existing credential preservation"
    );
    assert(
      proof.credential_source_kind === "existing_stack_config",
      `expected existing stack credential source, got ${proof.credential_source_kind}`
    );
    assert(
      proof.dashboard_password_hash_verifies === true,
      "expected existing stack credential hash to be accepted as readiness proof"
    );
  });
});

test("stack dashboard credential readiness does not silently provision production credentials", () => {
  withTempConfigDir((configDir) => {
    const configPath = join(configDir, "config.json");
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          port: 8802,
        },
        null,
        2
      ) + "\n"
    );
    const proof = stackDashboardCredentials.ensureStackDashboardCredentials({
      stackName: "production",
      hostOrigin: "http://localhost:8802",
      configDir,
    });
    const saved = JSON.parse(readFileSync(configPath, "utf-8"));
    assert(
      saved.dashboard_user === null,
      "production dashboard user should remain setup-required"
    );
    assert(
      saved.dashboard_password_hash === null,
      "production dashboard password hash should remain setup-required"
    );
    assert(
      proof.credential_source_kind === "production_existing_config_only",
      "expected production to use existing config only"
    );
  });
});

await setupThrough(4);
test("P125 dev credential helper status and ensure use config.dev.json without plaintext runtime leakage", () => {
  withTempConfigDir((configDir) => {
    const initialStatus = runStackDashboardCredentialCli([
      "status",
      "--config-dir",
      configDir,
      "--json",
    ]);
    assert(initialStatus.status === 0, initialStatus.stderr);
    const initialPayload = JSON.parse(initialStatus.stdout);
    assert(initialPayload.ready === false, "expected initial status not ready");
    assert(
      initialPayload.reason === "config_dev_missing",
      `expected config_dev_missing, got ${initialPayload.reason}`
    );

    const ensureResult = runStackDashboardCredentialCli(
      ["ensure", "--config-dir", configDir, "--json"],
      {
        OYSTERUN_DEV_USER: "route-dev",
        OYSTERUN_DEV_PASSWORD: "route-dev-password",
      }
    );
    assert(ensureResult.status === 0, ensureResult.stderr);
    assert(
      !ensureResult.stdout.includes("route-dev-password") &&
        !ensureResult.stderr.includes("route-dev-password"),
      "helper output must not print plaintext credential values"
    );
    const ensurePayload = JSON.parse(ensureResult.stdout);
    assert(ensurePayload.status === "ensured", "expected ensured status");
    assert(ensurePayload.ready === true, "expected ensure ready true");
    assert(
      ensurePayload.writes.config_dev_json === true,
      "expected config.dev.json write"
    );
    assert(
      ensurePayload.writes.config_json === true,
      "expected config.json write"
    );

    const devConfig = JSON.parse(
      readFileSync(join(configDir, "config.dev.json"), "utf8")
    );
    const runtimeConfig = JSON.parse(
      readFileSync(join(configDir, "config.json"), "utf8")
    );
    assert(devConfig.dashboard_user === "route-dev", "expected dev user");
    assert(
      devConfig.dashboard_password === "route-dev-password",
      "expected dev plaintext source in config.dev.json"
    );
    assert(runtimeConfig.dashboard_user === "route-dev", "expected runtime user");
    assert(
      dashboardPassword.verifyDashboardPassword(
        "route-dev-password",
        runtimeConfig.dashboard_password_hash
      ),
      "runtime config must store a verifying dashboard password hash"
    );
    assert(
      !Object.prototype.hasOwnProperty.call(runtimeConfig, "dashboard_password"),
      "runtime config must not store plaintext dashboard password"
    );

    const readyStatus = runStackDashboardCredentialCli([
      "status",
      "--config-dir",
      configDir,
      "--json",
    ]);
    assert(readyStatus.status === 0, readyStatus.stderr);
    assert(JSON.parse(readyStatus.stdout).ready === true, "expected ready status");
  });
});

test("P125 dev credential helper fails closed for drift and expiring config.dev.json fields", () => {
  withTempConfigDir((configDir) => {
    writeFileSync(
      join(configDir, "config.dev.json"),
      JSON.stringify(
        {
          dashboard_user: "route-dev",
          dashboard_password: "route-dev-password",
        },
        null,
        2
      ) + "\n"
    );
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify(
        {
          dashboard_user: "route-dev",
          dashboard_password_hash:
            dashboardPassword.hashDashboardPassword("different-password"),
        },
        null,
        2
      ) + "\n"
    );
    const driftStatus = runStackDashboardCredentialCli([
      "status",
      "--config-dir",
      configDir,
      "--json",
    ]);
    assert(driftStatus.status !== 0, "expected drift status failure");
    assert(driftStatus.stderr.includes("credential_drift"));
    assert(!driftStatus.stderr.includes("route-dev-password"));
  });
  withTempConfigDir((configDir) => {
    writeFileSync(
      join(configDir, "config.dev.json"),
      JSON.stringify(
        {
          dashboard_user: "route-dev",
          dashboard_password: "route-dev-password",
          ttl: "1h",
        },
        null,
        2
      ) + "\n"
    );
    const ttlStatus = runStackDashboardCredentialCli([
      "status",
      "--config-dir",
      configDir,
      "--json",
    ]);
    assert(ttlStatus.status !== 0, "expected ttl status failure");
    assert(ttlStatus.stderr.includes("must not contain rotating expiration field"));
    assert(!ttlStatus.stderr.includes("route-dev-password"));
  });
});

await setupThrough(5);
test("mail capability grants store token hashes only and fail closed", () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-mail-capability-"));
  let currentTime = "2026-05-28T02:00:00.000Z";
  const store = new MailStore({
    configDir,
    clock: () => new Date(currentTime),
  });
  try {
    const { token, grant } = store.createCapabilityGrant({
      token: "runtime-secret-token",
      scopes: [MAIL_CREATE_SCOPE],
      actorType: "scheduler",
      actorId: "sched-actor",
      scheduleId: "sched-1",
      scheduleRunId: "run-1",
      agentId: "agent-1",
      expiresAt: "2026-05-28T03:00:00.000Z",
      constraints: { max_items: 3 },
    });
    assert(token === "runtime-secret-token", "expected raw token returned once");
    assert(
      grant.token_hash === hashCapabilityToken(token),
      "expected stored grant to use token hash"
    );
    assert(
      !JSON.stringify(grant).includes(token),
      "stored grant serialization must not contain raw token"
    );
    assert(
      grant.scopes.length === 1 && grant.scopes[0] === MAIL_CREATE_SCOPE,
      `unexpected grant scopes ${JSON.stringify(grant.scopes)}`
    );

    const valid = store.verifyCapabilityToken(token, {
      scope: MAIL_CREATE_SCOPE,
    });
    assert(valid.ok === true, `expected valid token, got ${JSON.stringify(valid)}`);
    assert(valid.grant.used_count === 1, "expected valid verify to increment use");
    assert(
      !JSON.stringify(valid).includes(token),
      "verification result must not contain raw token"
    );
    const missingScope = store.verifyCapabilityToken(token, {
      scope: "session:send",
    });
    assert(
      missingScope.ok === false && missingScope.reason === "missing_scope",
      `expected missing_scope, got ${JSON.stringify(missingScope)}`
    );
    assert(
      store.verifyCapabilityToken("", { scope: MAIL_CREATE_SCOPE }).reason ===
        "missing_token",
      "expected missing token to fail closed"
    );
    assert(
      store.verifyCapabilityToken("unknown", { scope: MAIL_CREATE_SCOPE })
        .reason === "unknown_token",
      "expected unknown token to fail closed"
    );

    const expired = store.createCapabilityGrant({
      token: "expired-runtime-token",
      scopes: [MAIL_CREATE_SCOPE],
      expiresAt: "2026-05-28T01:59:00.000Z",
    });
    assert(
      store.verifyCapabilityToken(expired.token, { scope: MAIL_CREATE_SCOPE })
        .reason === "expired",
      "expected expired token to fail closed"
    );
    const expiredLiveSession = store.createCapabilityGrant({
      token: "expired-live-session-token",
      grantKind: "live_session",
      actorType: "session",
      actorId: "live-session-1",
      scopes: [MAIL_CREATE_SCOPE],
      expiresAt: "2026-05-28T01:59:00.000Z",
      constraints: { session_id: "live-session-1" },
    });
    const allowedExpiredLiveSession = store.verifyCapabilityToken(
      expiredLiveSession.token,
      {
        scope: MAIL_CREATE_SCOPE,
        allowExpiredGrantKinds: ["live_session"],
      }
    );
    assert(
      allowedExpiredLiveSession.ok === true &&
        allowedExpiredLiveSession.expired === true &&
        allowedExpiredLiveSession.grant.grant_kind === "live_session",
      `expected expired live_session grant to pass only when lifecycle caller opts in, got ${JSON.stringify(
        allowedExpiredLiveSession
      )}`
    );
    const expiredSchedulerRun = store.createCapabilityGrant({
      token: "expired-scheduler-run-token",
      grantKind: "scheduler_run",
      actorType: "scheduler",
      actorId: "sched-expired",
      scheduleId: "sched-expired",
      scheduleRunId: "run-expired",
      scopes: [MAIL_CREATE_SCOPE],
      expiresAt: "2026-05-28T01:59:00.000Z",
    });
    const allowedExpiredSchedulerRun = store.verifyCapabilityToken(
      expiredSchedulerRun.token,
      {
        scope: MAIL_CREATE_SCOPE,
        allowExpiredGrantKinds: ["scheduler_run"],
      }
    );
    assert(
      allowedExpiredSchedulerRun.ok === true &&
        allowedExpiredSchedulerRun.expired === true &&
        allowedExpiredSchedulerRun.grant.grant_kind === "scheduler_run",
      `expected expired scheduler_run grant to pass only when lifecycle caller opts in, got ${JSON.stringify(
        allowedExpiredSchedulerRun
      )}`
    );

    store.revokeCapabilityGrant(token, {
      revokedAt: "2026-05-28T02:10:00.000Z",
    });
    assert(
      store.verifyCapabilityToken(token, { scope: MAIL_CREATE_SCOPE }).reason ===
        "revoked",
      "expected revoked token to fail closed"
    );

    currentTime = "2026-05-28T03:00:00.000Z";
    const boundary = store.createCapabilityGrant({
      token: "boundary-expiry-token",
      scopes: [MAIL_CREATE_SCOPE],
      expiresAt: "2026-05-28T03:00:00.000Z",
    });
    assert(
      store.verifyCapabilityToken(boundary.token, {
        scope: MAIL_CREATE_SCOPE,
      }).reason === "expired",
      "token expiring at current instant must fail closed"
    );
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

await setupThrough(17);
test("agent config resolves web settings and keeps private local web password out of rawConfig", () => {
  const summary = summarizeAgentConfig(tempWebConfigDir);
  const resolvedWeb = resolveAgentWebConfig(tempWebConfigDir);
  assert(
    summary.web.root === "site_output",
    `unexpected web root ${summary.web.root}`
  );
  assert(
    summary.web.access === "password",
    `unexpected web access ${summary.web.access}`
  );
  assert(
    summary.web.passwordConfigured === true,
    "expected password mode to be configured"
  );
  assert(
    resolvedWeb.password === TEST_DASHBOARD_PASSWORD,
    "expected resolved web password from Host-local local.json"
  );
  assert(
    summary.rawConfig.web.root === "site_output",
    "expected rawConfig to keep shared web root"
  );
  assert(
    summary.rawConfig.web.access === "password",
    "expected rawConfig to keep shared web access"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(
      summary.rawConfig.web,
      "password"
    ),
    "expected rawConfig.web.password to stay private"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(
      summary.rawConfig.web,
      "password_hash"
    ),
    "expected rawConfig.web.password_hash to stay absent"
  );
});

test("P57 Telegram config schema splits shared behavior from local secrets and redacts rawConfig", () => {
  const tempTelegramConfigDir = mkdtempSync(
    join(tmpdir(), "oysterun-telegram-config-schema-")
  );
  writeAgentSharedConfig(tempTelegramConfigDir, {
    interface: {
      type: "coding",
      provider: "claude",
    },
    permissions: {
      allowed_paths: ["."],
    },
    telegram: {
      enabled: true,
      send_tool_messages: false,
    },
  });
  writeAgentLocalConfig(tempTelegramConfigDir, {
    telegram: {
      bot_token: "p57-secret-token",
      allowed_users: [".", "12345"],
    },
  });

  const summary = summarizeAgentConfig(tempTelegramConfigDir);
  const resolved = resolveAgentRuntimeConfig(tempTelegramConfigDir);
  const summaryText = JSON.stringify(summary);
  const resolvedConfigText = JSON.stringify(resolved.config);
  assert(
    summary.rawConfig.telegram.enabled === true &&
      summary.rawConfig.telegram.send_tool_messages === false,
    "shared telegram behavior must remain in rawConfig"
  );
  assert(
    resolved.layers.localConfig.telegram.bot_token === "p57-secret-token" &&
      resolved.layers.localConfig.telegram.allowed_users.includes("12345"),
    "local telegram token/users must remain available only in local config layers"
  );
  assert(
    !summaryText.includes("p57-secret-token") &&
      !summaryText.includes("12345") &&
      !resolvedConfigText.includes("p57-secret-token") &&
      !resolvedConfigText.includes("12345"),
    "raw config and summaries must redact telegram token and allowed users"
  );
  assert(
    resolved.layers.sanitizedLocalConfig.telegram === undefined,
    "sanitized local config must strip private telegram material"
  );
});

test("P57 Telegram Mock runtime source is debug-gated, non-persistent, and redacted", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const agentConfigSource = readFileSync(
    join(__dirname, "agent-config.mjs"),
    "utf-8"
  );
  assert(
    serverSource.includes("isDebugFixtureProviderEnabled(readConfig())") &&
      serverSource.includes("requireDashboardMode(claims, res)") &&
      serverSource.includes("TELEGRAM_MOCK_RUNTIME_PERSISTENCE = \"none\"") &&
      serverSource.includes("config_persisted: false") &&
      serverSource.includes("real_telegram_network_attempted: false") &&
      serverSource.includes("chat_id_redacted: true") &&
      serverSource.includes("from_id_redacted: true") &&
      serverSource.includes("raw_chat_id_exposed: false") &&
      serverSource.includes("telegramMockAdaptersBySessionId") &&
      serverSource.includes("adapter.clear()"),
    "Host-owned per-session Telegram Mock runtime controls must be dashboard-only, debug-gated, non-persistent, network-free, redacted, isolated, and cleanup-capable"
  );
  assert(
    !agentConfigSource.includes("mock_adapter") &&
      !agentConfigSource.includes("telegram_mock_adapter"),
    "agent-config must not persist Telegram mock adapter selection"
  );
});

await setupThrough(18);
test("agent config rejects private web password hash in shared .oysterun", () => {
  let threw = false;
  try {
    resolveAgentWebConfig(tempInvalidSharedWebDir);
  } catch (err) {
    threw = /Forbidden private web key/.test(err.message);
  }
  assert(threw, "expected shared web password hash to be rejected");
});

await setupThrough(20);
await testAsync(
  "SessionManager maps provider auth failure scenarios to visible auth system rows separately",
  async () => {
    class AuthFailureSession extends EventEmitter {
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
        this._ready = true;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
      }
    }

    class AuthFailureAdapter {
      constructor(providerId, scenario, errorText, structured = false) {
        this.providerId = providerId;
        this.scenario = scenario;
        this.errorText = errorText;
        this.structured = structured;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new AuthFailureSession(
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
          type: "session.notice",
          provider: this.providerId,
          subtype: "turn.started",
          payload: {
            turn: {
              id: `${this.providerId}-${this.scenario}-turn`,
            },
          },
        });
        // P313 (6acdb406e) branch, lost when P455 split this file (bfae60fa3).
        if (this.scenario === "runtime_error") {
          session.emit("event", {
            type: "runtime.error",
            provider: this.providerId,
            error: this.errorText,
            ...(this.structured ? { error_scope: "provider_authentication" } : {}),
          });
          return;
        }
        session.emit("event", {
          type: "turn.completed",
          provider: this.providerId,
          status: "failed",
          error: this.errorText,
          ...(this.structured ? { error_scope: "provider_authentication" } : {}),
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

    const cases = [
      {
        provider: "codex",
        scenario: "not_logged_in",
        errorText: "Codex provider is not logged in. Run codex login.",
      },
      {
        provider: "codex",
        scenario: "changed_login_account",
        errorText:
          "Codex provider authentication failed because the login account changed.",
        structured: true,
      },
      {
        provider: "codex",
        scenario: "auth_words_in_free_text_only",
        errorText:
          "Codex provider authentication failed because the login account changed.",
        expectAuth: false,
      },
      {
        provider: "claude",
        scenario: "not_logged_in",
        // P425 recognizes Claude's own login message ("Please run /login"), not any auth wording.
        errorText: "Not logged in · Please run /login",
      },
      {
        provider: "claude",
        scenario: "runtime_error",
        errorText: "Authentication required",
        structured: true,
      },
      {
        provider: "claude",
        scenario: "changed_login_account",
        errorText:
          "Claude provider authentication failed because the login account changed.",
        structured: true,
      },
    ];

    for (const entry of cases) {
      const claudeAdapter = new AuthFailureAdapter(
        "claude",
        entry.scenario,
        entry.errorText,
        entry.structured === true
      );
      const codexAdapter = new AuthFailureAdapter(
        "codex",
        entry.scenario,
        entry.errorText,
        entry.structured === true
      );
      const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
        adapter: claudeAdapter,
        codexAdapter,
        providerTrust: createNoopProviderTrust(),
      });
      const runtimeEvents = [];
      manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
      const tempRouteCDir = mkdtempSync(
        join(tmpdir(), `oysterun-p162-${entry.provider}-${entry.scenario}-`)
      );
      const hostSessionId = `p162-${entry.provider}-${entry.scenario}-session`;
      const matrixRoomId = `!p162-${entry.provider}-${entry.scenario}:oysterun.local`;
      const matrixUserId = `@p162-${entry.provider}-${entry.scenario}:oysterun.local`;
      const serverEventId = `$p162-${entry.provider}-${entry.scenario}-event`;
      const txnId = `p162-${entry.provider}-${entry.scenario}-txn`;

      manager.start({
        agentId: `p162-${entry.provider}-${entry.scenario}-agent`,
        cwd: tempRouteCDir,
        provider: entry.provider,
        sessionId: hostSessionId,
        permissionMode: "plan",
      });
      prepareRouteCMatrixIntakeForProviderDelivery({
        hostSessionId,
        matrixUserId,
        matrixRoomId,
        txnId,
        serverEventId,
        text: `P162 ${entry.provider} ${entry.scenario} diagnostic`,
      });

      const delivery = manager.deliverRouteCMatrixUserEventToProvider({
        sessionId: hostSessionId,
        matrixUserId,
        matrixRoomId,
        serverEventId,
        txnId,
        text: `P162 ${entry.provider} ${entry.scenario} diagnostic`,
        nickname: "Host Owner",
      });
      await new Promise((resolveTick) => setImmediate(resolveTick));

      assert(
        delivery.delivered === true,
        `expected ${entry.provider} ${entry.scenario} delivery`
      );

      const failedMessage = manager
        .getOutboxSnapshot(hostSessionId)
        .find((message) => message.state === "failed");
      assert(
        failedMessage,
        `expected failed outbox message for ${entry.provider} ${entry.scenario}`
      );
      if (entry.expectAuth === false) {
        // P425 Q8: auth words in free text alone are not a login failure.
        assert(
          failedMessage.ambiguity_reason !== "provider_session_authentication_failed",
          `free text alone must not be classified as a login failure for ${entry.provider} ${entry.scenario}`
        );
        await manager.stopSession(hostSessionId);
        rmSync(tempRouteCDir, { recursive: true, force: true });
        continue;
      }
      assert(
        failedMessage.ambiguity_reason ===
          "provider_session_authentication_failed",
        `expected auth classification for ${entry.provider} ${entry.scenario}, got ${failedMessage.ambiguity_reason}`
      );
      assert(
        failedMessage.error.startsWith(
          `${entry.provider === "codex" ? "Codex" : "Claude"} login is required before this session can continue.`
        ),
        `unexpected auth failure copy for ${entry.provider} ${entry.scenario}: ${failedMessage.error}`
      );

      const authFailureEvent = runtimeEvents.find(
        (event) =>
          event.provider === entry.provider &&
          event.failure_classification ===
            "provider_session_authentication_failed"
      );
      assert(
        authFailureEvent,
        `expected runtime auth classification for ${entry.provider} ${entry.scenario}`
      );
      assert(
        authFailureEvent.error_scope === "provider_authentication",
        `expected provider_authentication scope for ${entry.provider} ${entry.scenario}`
      );
      assert(
        authFailureEvent.semantic_type === "session_lifecycle" &&
          authFailureEvent.body.startsWith(
            `${entry.provider === "codex" ? "Codex" : "Claude"} login is required before this session can continue.`
          ),
        `expected session_lifecycle body for ${entry.provider} ${entry.scenario}`
      );
      assert(
        authFailureEvent.routec_matrix_delivery?.failure_classification ===
          "provider_session_authentication_failed",
        `expected Route C metadata auth classification for ${entry.provider} ${entry.scenario}`
      );
      if (entry.scenario === "runtime_error") {
        assert(
          authFailureEvent.type === "session.lifecycle" &&
            authFailureEvent.provider_auth_failure_original_runtime_event_type ===
              "runtime.error",
          "auth-shaped runtime.error must be normalized to a session lifecycle row"
        );
        assert(
          authFailureEvent.subtype === undefined &&
            authFailureEvent.lifecycle_reason === "provider_authentication_failed",
          "auth-shaped runtime.error lifecycle row must not use provider control subtype"
        );
        assert(
          !runtimeEvents.some(
            (event) => event.type === "runtime.error" && event.provider === entry.provider
          ),
          "auth-shaped runtime.error must not remain as a generic runtime.error row"
        );
      } else {
        assert(
          authFailureEvent.type === "turn.completed",
          `expected completion auth failure event, got ${authFailureEvent.type}`
        );
      }

      await manager.stopSession(hostSessionId);
      rmSync(tempRouteCDir, { recursive: true, force: true });
    }
  }
);

test("Provider auth failure recorder is default-off and redacts secret-bearing fields", () => {
  assert(
    isProviderAuthFailureRecorderEnabled({
      env: {},
      config: {},
    }) === false,
    "recorder must be default-off"
  );
  const record = buildProviderAuthFailureRecord({
    provider: "codex",
    scenario: "not_logged_in",
    timestamp: "2026-07-01T00:00:00.000Z",
    host_session_id: "p162-auth-session",
    provider_thread_or_session_id: "codex-thread-1",
    request_or_turn_id: "codex-turn-1",
    provider_method_or_event_name: "turn.completed",
    completion_state: "failed",
    provider_error_status_fields: {
      message:
        "401 unauthorized Bearer eyJabc.def.ghi password=dashboard-secret",
      authorization: "Bearer should-not-survive",
      cookie: "session=should-not-survive",
      nested: {
        refresh_token: "refresh-token-should-not-survive",
      },
    },
    oysterun_mapped_message_type: "provider_session_authentication_failed",
    visible_chat_row_appeared: true,
  });
  const serialized = JSON.stringify(record);
  assert(
    record.schema === PROVIDER_AUTH_FAILURE_RECORDER_SCHEMA,
    "recorder schema mismatch"
  );
  assert(
    !serialized.includes("should-not-survive") &&
      !serialized.includes("dashboard-secret") &&
      !serialized.includes("eyJabc.def.ghi"),
    `recorder output leaked secret material: ${serialized}`
  );

  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-p162-auth-recorder-"));
  const outputPath = join(tempDir, "provider-auth-failure.jsonl");
  const disabled = writeProviderAuthFailureRecord({
    outputPath,
    record,
    enabled: false,
  });
  assert(
    disabled.written === false &&
      disabled.reason === "recorder_disabled_default_off" &&
      existsSync(outputPath) === false,
    "disabled recorder must not write"
  );
  const enabled = writeProviderAuthFailureRecord({
    outputPath,
    record,
    enabled: true,
  });
  assert(enabled.written === true, "enabled recorder should write");
  const written = readFileSync(outputPath, "utf8");
  assert(
    written.includes(PROVIDER_AUTH_FAILURE_RECORDER_SCHEMA) &&
      !written.includes("should-not-survive") &&
      !written.includes("dashboard-secret"),
    "recorder JSONL must include schema and exclude secrets"
  );
  rmSync(tempDir, { recursive: true, force: true });
});

test("Claude ACP launch uses the managed runner with auth-command separation", () => {
  const spawnCalls = [];
  const adapter = new ClaudeCodeAdapter({
    command: "claude",
    runtimeEnv: {
      OYSTERUN_SESSION_ID: "claude-acp-session",
      OYSTERUN_CAPABILITY_TOKEN: "capability-token",
      OYSTERUN_MAIL_WRITE_TOKEN: "capability-token",
    },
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
      spawnCalls.push({ command, args, options });
      return createFakeChildProcess();
    },
  });

  assert(adapter.providerId === "claude", "expected Claude adapter providerId");
  assert(
    adapter.getConfiguredCommand() === "claude",
    "expected Claude adapter to report configured command for fail-fast validation"
  );
  const session = adapter.startSession({
    sessionId: "claude-acp-session",
    cwd: "/tmp",
    agentId: "claude-agent",
  });
  assert(
    session.id === "claude-acp-session",
    "expected Host session id to remain separate from ACP provider ids"
  );
  assert(
    session.providerSessionId === "",
    "provider session id should remain unset until ACP session/new returns"
  );

  assert(spawnCalls.length === 1, "expected one Claude process spawn");
  // P758: the managed runner runs on Oysterun's own Node, not the Session PATH's node.
  assert(
    spawnCalls[0].command === process.execPath &&
      spawnCalls[0].args.length === 1 &&
      spawnCalls[0].args[0] === "/tmp/managed-runner/claude-agent-acp",
    "expected managed ACP runner command on Oysterun's Node with no legacy Claude CLI args"
  );
  assert(
    spawnCalls[0].options.env.OPENAB_AGENT_COMMAND === "/tmp/claude-auth-cli",
    "expected ACP runner to receive the Claude auth-compatible CLI path"
  );
  assert(
    spawnCalls[0].options.env.CLAUDE_CODE_EXECUTABLE === "/tmp/claude-auth-cli",
    "expected ACP runner to receive the Claude executable compatibility path"
  );
  assert(
    spawnCalls[0].options.env.OYSTERUN_SESSION_ID === "claude-acp-session" &&
      spawnCalls[0].options.env.OYSTERUN_CAPABILITY_TOKEN ===
        "capability-token" &&
      spawnCalls[0].options.env.OYSTERUN_MAIL_WRITE_TOKEN ===
        "capability-token",
    "expected ACP runner launch env to preserve Host runtimeEnv injection"
  );
  assert(
    !spawnCalls[0].args.some((arg) =>
      ["-p", "--print", "--permission-prompt-tool", "--resume", "--fork-session"].includes(arg)
    ),
    "managed ACP launch must not carry legacy Claude runtime flags"
  );
});

test("P327 shouldAutoApproveControlRequest holds no agent file in bypassPermissions (grant all) mode", () => {
  const fakeSession = {
    provider: "claude",
    cwd: "/tmp/project",
    permissionMode: "bypassPermissions",
    _permissionSuggestionState: { acceptEdits: false, addedDirectories: [] },
  };
  for (const [toolName, filePath] of [
    ["Write", "/tmp/project/.claude/commands/say_hello.md"],
    ["Edit", "/tmp/project/CLAUDE.md"],
    ["Edit", "/tmp/project/AGENTS.md"],
    ["Read", "/tmp/other/AGENTS.md"],
    ["Edit", "/tmp/other/.claude/settings.json"],
  ]) {
    const result =
      ClaudeCodeSession.prototype.shouldAutoApproveControlRequest.call(
        fakeSession,
        {
          subtype: "can_use_tool",
          tool_name: toolName,
          input: { file_path: filePath, content: "hello" },
        }
      );
    assert(
      result?.allow === true,
      `${toolName} ${filePath} must not be held by the Host in bypassPermissions mode`
    );
  }
});

test("shouldAutoApproveControlRequest gates agent files even with acceptEdits granted", () => {
  const fakeSession = {
    provider: "claude",
    cwd: "/tmp/project",
    permissionMode: "default",
    _permissionSuggestionState: { acceptEdits: true, addedDirectories: [] },
  };
  const result =
    ClaudeCodeSession.prototype.shouldAutoApproveControlRequest.call(
      fakeSession,
      {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: {
          file_path: "/tmp/project/.claude/commands/test.md",
          content: "test",
        },
      }
    );
  assert(
    result === null,
    "agent file should not be auto-approved even with acceptEdits granted"
  );
});

await setupThrough(24);
await testAsync(
  "P90 Route C facade token TTL is debug-only and defaults to no automatic expiry",
  async () => {
    const originalTtl =
      hostConfig.readConfig().debug_routec_facade_token_ttl_ms;
    try {
      hostConfig.writeDebugConfig({ debug_routec_facade_token_ttl_ms: -1 });
      const defaultBinding = ensureRouteCMatrixControlBinding({
        sessionId: "routec-p90-facade-token-default-no-expiry",
        agentId: "routec-p90-agent",
      });
      const { bootstrap: defaultBootstrap } =
        await createRouteCMatrixFacadeHarness({
          binding: defaultBinding,
        });
      assert(
        defaultBootstrap.session.expiresInMs === null,
        `expected no-expiry facade bootstrap, got ${JSON.stringify(defaultBootstrap.session)}`
      );
      const defaultProof = listRouteCFacadeTokenProofs().find(
        (proof) => proof.host_session_id === defaultBinding.host_session_id
      );
      assert(
        defaultProof?.expires_at_ms === null,
        `expected no-expiry facade token proof, got ${JSON.stringify(defaultProof)}`
      );

      hostConfig.writeDebugConfig({ debug_routec_facade_token_ttl_ms: 2000 });
      const debugBinding = ensureRouteCMatrixControlBinding({
        sessionId: "routec-p90-facade-token-debug-expiry",
        agentId: "routec-p90-agent",
      });
      const { bootstrap: debugBootstrap } =
        await createRouteCMatrixFacadeHarness({
          binding: debugBinding,
        });
      assert(
        debugBootstrap.session.expiresInMs === 2000,
        `expected debug facade ttl in bootstrap, got ${JSON.stringify(debugBootstrap.session)}`
      );
      const debugProof = listRouteCFacadeTokenProofs().find(
        (proof) => proof.host_session_id === debugBinding.host_session_id
      );
      assert(
        Number.isInteger(debugProof?.issued_at_ms) &&
          Number.isInteger(debugProof?.expires_at_ms) &&
          debugProof.expires_at_ms - debugProof.issued_at_ms === 2000,
        `expected debug facade token proof ttl, got ${JSON.stringify(debugProof)}`
      );
    } finally {
      hostConfig.writeDebugConfig({
        debug_routec_facade_token_ttl_ms: originalTtl,
      });
    }
  }
);

await setupThrough(25);
test("P176 tool.call same-event fallback body redacts local paths and bearer tokens", () => {
  const commandBody = routeCBuildToolCallSameEventFallbackBody({
    semanticType: "tool.call",
    toolInput: {
      command: "npm run routec:check -- --grep p176",
      cwd: "/Users/example/Projects/Oysterun",
    },
    toolName: "exec_command",
    toolCallId: "p176-command-call",
  });
  assert(
    commandBody.startsWith("npm run routec:check -- --grep p176") &&
      commandBody !== "tool.call",
    `P176 command-shaped tool.call fallback must expose the command instead of bare tool.call, got ${commandBody}`
  );
  assert(
    commandBody.includes("[redacted-local-path]") &&
      !commandBody.includes("/Users/example"),
    "P176 command-shaped tool.call fallback must redact raw Host-local paths"
  );

  const nonCommandBody = routeCBuildToolCallSameEventFallbackBody({
    semanticType: "tool.call",
    toolInput: {
      changes: [
        {
          path: "host-service/matrix-facade.mjs",
          summary: "derive same-event tool call preview body",
        },
      ],
      authorization: "Bearer p176-secret-token",
      patch: "x".repeat(1200),
    },
    toolName: "apply_patch",
    toolCallId: "p176-patch-call",
  });
  assert(
    nonCommandBody.includes('"changes"') &&
      nonCommandBody.length <= 500 &&
      !nonCommandBody.includes("p176-secret-token"),
    "P176 non-command/apply_patch-shaped tool.call fallback must produce bounded redacted same-event JSON/text"
  );

  const explicitBody = routeCBuildToolCallSameEventFallbackBody({
    semanticType: "tool.call",
    explicitBodies: ["Explicit tool body remains authoritative."],
    toolInput: { command: "must not replace explicit body" },
  });
  assert(
    explicitBody === "Explicit tool body remains authoritative.",
    `P176 explicit body fields must remain authoritative, got ${explicitBody}`
  );

  const metadataBody = routeCBuildToolCallSameEventFallbackBody({
    semanticType: "tool.call",
    toolName: "apply_patch",
    toolCallId: "p176-metadata-call",
  });
  assert(
    metadataBody.includes("apply_patch") &&
      metadataBody.includes("p176-metadata-call"),
    `P176 metadata fallback must include useful tool metadata, got ${metadataBody}`
  );

  const emptyBody = routeCBuildToolCallSameEventFallbackBody({
    semanticType: "tool.call",
    toolInput: {},
    input: "",
  });
  assert(
    emptyBody === "tool.call",
    `P176 empty tool.call input must safely fall back to literal tool.call, got ${emptyBody}`
  );

  assert(
    routeCBuildToolCallSameEventFallbackBody({
      semanticType: "tool.result",
      toolInput: { command: "pwd" },
    }) === null,
    "P176 fallback must not apply to tool.result/tool.output/tool.failure"
  );
});

await testAsync(
  "Route C Matrix facade message sends populate the Host Matrix read authority for preview",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-preview-facade-send-authority-session",
      agentId: "routec-preview-facade-send-authority-agent",
    });
    const { facade, accessToken } = await createRouteCMatrixFacadeHarness({
      binding,
    });
    const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
    const sendPath = `/_matrix/client/v3/rooms/${encodedRoomId}/send/m.room.message/routec-preview-authority-send`;
    const sendResponse = await routeCMatrixFacadeRequest({
      facade,
      accessToken,
      method: "PUT",
      path: sendPath,
      body: {
        msgtype: "m.text",
        body: "facade send authority preview row",
      },
    });
    assert(
      sendResponse.status === 200,
      `expected facade send 200, got ${sendResponse.status}`
    );
    assert(
      typeof sendResponse.body.event_id === "string",
      "expected facade send event id"
    );
    clearRouteCMatrixReadAuthorityForTests();

    const previewResponse = await routeCMatrixTranscriptPreviewRequest({
      facade,
      sessionId: binding.host_session_id,
      mode: "resume",
      limit: 20,
    });
    assert(
      previewResponse.status === 200,
      `expected authority preview 200, got ${previewResponse.status}`
    );
    assert(
      previewResponse.body.read_authority_source ===
        ROUTEC_MATRIX_READ_AUTHORITY_SOURCE,
      "expected preview to read durable Host Matrix authority after facade send"
    );
    assert(
      previewResponse.body.durable_matrix_source ===
        ROUTEC_MATRIX_DURABLE_SOURCE,
      "expected durable Host-owned Matrix JSON source after facade send"
    );
    assert(
      previewResponse.body.rows.length === 1,
      `expected one authority row, got ${previewResponse.body.rows.length}`
    );
    assert(
      previewResponse.body.rows[0].body_preview ===
        "facade send authority preview row",
      `unexpected authority preview row ${previewResponse.body.rows[0].body_preview}`
    );
    assert(
      previewResponse.body.rows[0].sender_label === "Host Owner",
      `expected Host Owner label, got ${previewResponse.body.rows[0].sender_label}`
    );
    assert(
      previewResponse.body.storage_adapter_call_graph_used === true,
      "preview must disclose durable storage adapter read after facade send"
    );
    assert(
      previewResponse.body.memory_authority_cache_used === false,
      "preview must not require same-process memory after facade send"
    );
    assert(
      !JSON.stringify(previewResponse.body).includes(
        sendResponse.body.event_id
      ),
      "preview must not expose raw facade send event id"
    );
  }
);

await setupThrough(26);
test("P132 web-chat notification resume and Matrix facade-token recovery preserve dashboard auth", () => {
  const swSource = readFileSync(
    join(__dirname, "../dev/client/web-chat/src/sw.ts"),
    "utf8"
  );
  // P273 (52308d2f3) moved the Matrix resume bridge from index.tsx into matrix-entry.tsx.
  const indexSource = readFileSync(
    join(__dirname, "../dev/client/web-chat/src/matrix-entry.tsx"),
    "utf8"
  );
  const clientRootSource = readFileSync(
    join(__dirname, "../dev/client/web-chat/src/app/pages/client/ClientRoot.tsx"),
    "utf8"
  );
  const hostClientSource = readFileSync(
    join(__dirname, "../dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf8"
  );
  const logoutListenerSource = clientRootSource.slice(
    clientRootSource.indexOf("const useLogoutListener"),
    clientRootSource.indexOf("type ClientRootProps")
  );
  assert(
    swSource.includes("oysterunRouteCMatrixResume") &&
      swSource.includes("postRouteCMatrixResumeMessage") &&
      swSource.includes("dashboard_auth_cleared: false") &&
      swSource.includes("raw_secret_material_exposed: false"),
    "service worker notification click must send a safe same-URL Matrix resume message"
  );
  assert(
    indexSource.includes("oysterun-routec-matrix-resume") &&
      indexSource.includes("oysterunRouteCMatrixResume") &&
      indexSource.includes("window.dispatchEvent"),
    "web-chat entrypoint must bridge service-worker resume messages into the app"
  );
  assert(
    hostClientSource.includes("clearOysterunMatrixBootstrapCache") &&
      hostClientSource.includes("ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM") &&
      hostClientSource.includes("routec_matrix_recovery_debug") &&
      hostClientSource.includes("matrixClientRecoveryTrigger") &&
      hostClientSource.includes("debug_visible_notification_resume_fallback") &&
      hostClientSource.includes("debug_visible_matrix_facade_recovery") &&
      hostClientSource.includes("debug_gate_local_origin_only: true") &&
      hostClientSource.includes("synthetic_service_worker_message_used: false") &&
      hostClientSource.includes("matrix_token_mutated: false") &&
      hostClientSource.includes("host_matrix_storage_mutated: false") &&
      hostClientSource.includes("dashboard_auth_cleared: false") &&
      hostClientSource.includes("local_storage_cleared: false"),
    "Host-scoped Matrix bootstrap cache reset and debug recovery trigger proof must not clear dashboard auth"
  );
  assert(
    clientRootSource.includes("recoverMatrixClient") &&
      clientRootSource.includes("resetOysterunMatrixBootstrap") &&
      clientRootSource.includes("window.addEventListener(ROUTEC_MATRIX_RECOVERY_EVENT") &&
      clientRootSource.includes("oysterun-routec-notification-resume-debug-trigger") &&
      clientRootSource.includes("oysterun-routec-facade-token-recovery-debug-trigger") &&
      clientRootSource.includes("isOysterunRouteCMatrixRecoveryDebugTriggerEnabled") &&
      clientRootSource.includes("isOysterunRouteCMatrixRecoveryDebugDetail") &&
      clientRootSource.includes("targetParams.set(ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM") &&
      clientRootSource.includes("force_recovery") &&
      clientRootSource.includes("real_notificationclick_claimed: !debugVisibleRecovery") &&
      logoutListenerSource.includes("recoverFromRouteCMatrixFacadeTokenLoss") &&
      logoutListenerSource.includes("trigger: 'matrix_sdk_session_logged_out'") &&
      !logoutListenerSource.includes("window.localStorage.clear()"),
    "Matrix facade token loss and debug-visible recovery triggers must recover/rebootstrap separately from dashboard logout"
  );
});

await setupThrough(27);
await testAsync(
  "P112 transcript cleanup status endpoint is auth-gated unauthenticated and removed for authenticated callers",
  async () => {
    const beforeLegacySession = transcriptStore
      .getTranscriptStore()
      .getSessionRecord("route-session-attachments");
    const beforeLegacyAttachments = transcriptStore
      .getTranscriptStore()
      .getAttachmentRecords("route-session-attachments");

    const unauthenticated = await fetch(
      `${routeTestServer.baseURL}/admin/transcript-cleanup/status`
    );
    const unauthenticatedBody = await unauthenticated.json();
    assert(
      unauthenticated.status === 401,
      `expected unauthenticated global auth 401, got ${
        unauthenticated.status
      }: ${JSON.stringify(unauthenticatedBody)}`
    );
    assert(
      unauthenticatedBody.error === "Authentication required",
      `expected auth-gate body, got ${JSON.stringify(unauthenticatedBody)}`
    );

    const authenticated = await fetchDashboardJson(
      routeTestServer.baseURL,
      "/admin/transcript-cleanup/status",
      routeTestToken
    );
    assert(
      authenticated.status === 404,
      `expected authenticated removed route 404, got ${
        authenticated.status
      }: ${JSON.stringify(authenticated.body)}`
    );

    const afterLegacySession = transcriptStore
      .getTranscriptStore()
      .getSessionRecord("route-session-attachments");
    const afterLegacyAttachments = transcriptStore
      .getTranscriptStore()
      .getAttachmentRecords("route-session-attachments");
    assert(
      afterLegacySession.message_count === beforeLegacySession.message_count &&
        afterLegacyAttachments.length === beforeLegacyAttachments.length,
      "P112 removed status route must not delete or mutate legacy transcript rows"
    );
  }
);

await testAsync(
  "dashboard login issues both bearer token and cookie session",
  async () => {
    assert(routeTestToken, "expected dashboard bearer token");
    assert(routeTestSession.token, "expected dashboard session token");
    assert(
      /^oysterun_dashboard_token=/.test(routeTestSession.cookie),
      `expected dashboard cookie, got ${routeTestSession.cookie}`
    );
  }
);

// P684 (Owner Q2 A): the Oysterun sign-in cookie lasts 30 days from its last use (was a browser-session cookie).
await testAsync(
  "dashboard login cookie lasts 30 days by default",
  async () => {
    assert(
      /Max-Age=2592000(;|$)/.test(routeTestSession.setCookie || "") &&
        /Path=\/; HttpOnly; SameSite=Lax/.test(routeTestSession.setCookie || ""),
      `expected a 30-day dashboard cookie, got ${routeTestSession.setCookie}`
    );
  }
);

await testAsync(
  "P684 /auth/status and Owner-opened website pages renew the same sign-in cookie for 30 days",
  async () => {
    const status = async (headers) => {
      const response = await fetch(`${routeTestServer.baseURL}/auth/status`, { headers });
      return { status: response.status, setCookie: response.headers.get("set-cookie") };
    };
    const expected = `oysterun_dashboard_token=${encodeURIComponent(routeTestToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;
    for (const headers of [
      { Authorization: `Bearer ${routeTestToken}` },
      { Cookie: `oysterun_dashboard_token=${encodeURIComponent(routeTestToken)}` },
    ]) {
      const ok = await status(headers);
      assert(ok.status === 200 && ok.setCookie === expected, `renewed with the same code: ${ok.status} ${ok.setCookie}`);
    }
    const refused = await status({ Authorization: "Bearer not-a-sign-in" });
    assert(refused.status === 401 && !refused.setCookie, `a refused check sets nothing: ${refused.setCookie}`);

    // P744: websites are on their own address, where the Oysterun sign-in never counts; opening a protected website
    // renews the sign-in at the Dashboard's handoff start instead (pages only: only page loads come there).
    const cookie = `oysterun_dashboard_token=${encodeURIComponent(routeTestToken)}`;
    const start = (target, headers = {}) =>
      fetch(`${routeTestServer.baseURL}/site-owner-handoff?target=${encodeURIComponent(target)}`, { headers, redirect: "manual" });
    const page = await start("/sites/route-agent-a/", { Cookie: cookie });
    assert(page.status === 302 && page.headers.get("set-cookie") === expected, `owner_only page renews: ${page.status} ${page.headers.get("set-cookie")}`);
    assert(page.headers.get("location").startsWith(`${routeTestServer.siteURL}/browser-handoff/`), `handoff on the websites port: ${page.headers.get("location")}`);
    const passwordPage = await start("/sites/route-agent-c/secret/inside.html", { Cookie: cookie });
    assert(passwordPage.status === 302 && passwordPage.headers.get("set-cookie") === expected, `password website opened with the Oysterun sign-in renews: ${passwordPage.headers.get("set-cookie")}`);
    const onSite = await fetchSiteAsset(routeTestServer.siteURL, { agentId: "route-agent-a", cookie });
    assert(onSite.status === 302 && !onSite.setCookie?.includes("oysterun_dashboard_token"), `the websites port neither accepts nor renews it: ${onSite.status} ${onSite.setCookie}`);
    const publicPage = await fetchSiteAsset(routeTestServer.siteURL, { agentId: "route-agent-b", cookie });
    assert(publicPage.status === 200 && !publicPage.setCookie, `a public (cacheable) page does not carry the cookie: ${publicPage.setCookie}`);
    const guest = await start("/sites/route-agent-a/");
    assert(guest.status === 302 && !guest.headers.get("set-cookie"), "no sign-in, no cookie");
    assert(guest.headers.get("location") === `${routeTestServer.siteURL}/sites/route-agent-a/`, `guest back to the page: ${guest.headers.get("location")}`);

    hostConfig.writeConfig({ debug_dashboard_session_ttl_hours: 1 });
    try {
      const debug = await status({ Authorization: `Bearer ${routeTestToken}` });
      assert(debug.status === 200 && !debug.setCookie, `a debug session lifetime is fixed, not renewed: ${debug.setCookie}`);
    } finally {
      hostConfig.writeConfig({ debug_dashboard_session_ttl_hours: -1 });
    }
  }
);

await testAsync(
  "P204 one-time bootstrap token issues dashboard session and rejects reuse",
  async () => {
    const previousHostConfig = existsSync(hostConfigPath)
      ? readFileSync(hostConfigPath, "utf-8")
      : null;
    try {
      // P296: an old Direct-mode config no longer yields a Direct login QR;
      // every login QR needs the formal Host URL (a Ready Tunnel URL).
      hostConfig.writeConfig({
        connection_mode: "direct",
        host_id: "host-p204-route",
        device_id: "host-p204-route",
        direct_host_url: routeTestServer.baseURL,
        public_base_url: routeTestServer.baseURL,
      });
      const directCreateResponse = await fetch(
        `${routeTestServer.baseURL}/auth/bootstrap-token`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${routeTestToken}` },
        }
      );
      const directCreateBody = await directCreateResponse.json();
      assert(
        directCreateResponse.status === 400 &&
          /Managed Endpoint is not ready/.test(directCreateBody.error || "") &&
          !JSON.stringify(directCreateBody).includes(routeTestServer.baseURL),
        `P296 must not issue a Direct-address login QR: ${directCreateResponse.status} ${JSON.stringify(
          directCreateBody
        )}`
      );
      const createBody = {
        qr_payload: {
          bootstrap_token: new hostLoginBootstrapTokens.HostLoginBootstrapTokenStore({
            dbPath: hostConfig.getHostDbPath(tempConfigDir),
          }).createToken().token,
        },
      };

      const loginResponse = await fetch(`${routeTestServer.baseURL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bootstrap_token: createBody.qr_payload.bootstrap_token,
        }),
      });
      const loginBody = await loginResponse.json();
      assert(
        loginResponse.status === 200,
        `expected bootstrap login to succeed, got ${loginResponse.status}: ${JSON.stringify(
          loginBody
        )}`
      );
      assert(
        typeof loginBody.token === "string" && loginBody.token,
        "expected dashboard bearer token from bootstrap login"
      );
      assert(
        /^oysterun_dashboard_token=/.test(
          loginResponse.headers.get("set-cookie") || ""
        ),
        "expected dashboard cookie from bootstrap login"
      );

      const reuseResponse = await fetch(`${routeTestServer.baseURL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bootstrap_token: createBody.qr_payload.bootstrap_token,
        }),
      });
      const reuseBody = await reuseResponse.json();
      assert(
        reuseResponse.status === 401 && reuseBody.reason === "already_consumed",
        `expected bootstrap token reuse rejection, got ${reuseResponse.status}: ${JSON.stringify(
          reuseBody
        )}`
      );

      hostConfig.writeConfig({
        connection_mode: "cloud",
        host_id: "host-p064-managed-direct-qr",
        device_id: "host-p064-managed-direct-qr",
        direct_host_url: routeTestServer.baseURL,
        public_base_url: routeTestServer.baseURL,
        managed_tunnel_enabled: true,
        managed_endpoint: "https://h-p064-managed.tunnel.oysterun.com",
      });
      const managedModeCreateResponse = await fetch(
        `${routeTestServer.baseURL}/auth/bootstrap-token`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${routeTestToken}` },
        }
      );
      const managedModeCreateBody = await managedModeCreateResponse.json();
      assert(
        managedModeCreateResponse.status === 400 &&
          /Managed Endpoint is not ready/.test(managedModeCreateBody.error || ""),
        `managed Host Preferences must fail closed before the Managed route is healthy: ${managedModeCreateResponse.status} ${JSON.stringify(
          managedModeCreateBody
        )}`
      );
    } finally {
      if (previousHostConfig === null) {
        rmSync(hostConfigPath, { force: true });
      } else {
        writeFileSync(hostConfigPath, previousHostConfig);
      }
    }
  }
);

await testAsync(
  "P118 dev/file-download requires dashboard auth and streams files with safe headers",
  async () => {
    const filePath = join(routeDefaultBrowseRoot, "sample.py");
    const unauthenticated = await fetchDevFileDownload(routeTestServer.baseURL, {
      path: filePath,
    });
    assert(
      unauthenticated.status === 401,
      `expected unauthenticated 401, got ${unauthenticated.status}`
    );
    const response = await fetchDevFileDownload(routeTestServer.baseURL, {
      path: filePath,
      token: routeTestToken,
    });
    const expectedBuffer = readFileSync(filePath);
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      response.buffer.equals(expectedBuffer),
      "expected downloaded bytes to match source file"
    );
    assert(
      response.contentType === "application/octet-stream" ||
        response.contentType === "text/plain; charset=utf-8",
      `unexpected download content type ${response.contentType}`
    );
    assert(
      response.contentLength === String(expectedBuffer.length),
      `expected content length ${expectedBuffer.length}, got ${response.contentLength}`
    );
    assert(
      response.contentDisposition?.includes("attachment") &&
        response.contentDisposition?.includes('filename="sample.py"'),
      `unexpected content disposition ${response.contentDisposition}`
    );
    assert(
      response.cacheControl === "private, no-store",
      `unexpected cache control ${response.cacheControl}`
    );
    assert(
      response.nosniff === "nosniff",
      `unexpected x-content-type-options ${response.nosniff}`
    );
  }
);

await testAsync(
  "P122 guarded endpoints fail closed without runtime capability auth header",
  async () => {
    const guardedRequests = [
      { label: "admin runtime status", method: "GET", path: "/admin/runtime-status" },
      { label: "providers", method: "GET", path: "/providers" },
      {
        label: "provider skill status",
        method: "GET",
        path: "/agent/provider-skill-status",
      },
      {
        label: "session start",
        method: "POST",
        path: "/session/start",
        body: {},
      },
    ];
    for (const request of guardedRequests) {
      const response = await fetch(`${routeTestServer.baseURL}${request.path}`, {
        method: request.method,
        headers:
          request.method === "POST"
            ? { "Content-Type": "application/json" }
            : {},
        body:
          request.body === undefined
            ? undefined
            : JSON.stringify(request.body),
      });
      const body = await response.json();
      assert(
        response.status === 401,
        `expected ${request.label} missing capability-auth 401, got ${response.status}`
      );
      assert(
        body.error === "Authentication required",
        `unexpected ${request.label} missing capability-auth error: ${body.error}`
      );
    }

    for (const rawAuthMode of ["", "dashboard"]) {
      const response = await fetch(
        `${routeTestServer.baseURL}/admin/runtime-status`,
        {
          headers: { "x-oysterun-capability-auth": rawAuthMode },
        }
      );
      const body = await response.json();
      assert(
        response.status === 401,
        `expected capability-auth ${JSON.stringify(rawAuthMode)} 401, got ${response.status}`
      );
      assert(
        body.error === "Authentication required",
        `unexpected capability-auth ${JSON.stringify(rawAuthMode)} error: ${body.error}`
      );
    }
  }
);

test("P118 file preview download UI source is authenticated and limit-aware", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const previewSurfaceSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/preview/PreviewSurface.tsx"),
    "utf-8"
  );
  const previewModelSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/preview/model.ts"),
    "utf-8"
  );
  const previewAdapterSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/surfaces/preview/PreviewSurfaceAdapter.ts"),
    "utf-8"
  );
  const hostClientSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf-8"
  );
  // P598 A1 (8013f4bfb) moved the save from saveBlob into OysterunSaveFile: a browser still saves the authenticated
  // download's blob through <a download>; the Android App writes it to the phone's Downloads folder.
  const saveFileSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunSaveFile.ts"),
    "utf-8"
  );
  assert(
    serverSource.includes("DEV_FILE_DOWNLOAD_MAX_BYTES = 50 * 1024 * 1024") &&
      serverSource.includes('path === "/dev/file-download"') &&
      serverSource.includes("respondDevFileDownload") &&
      serverSource.includes("createReadStream") &&
      serverSource.includes('"Content-Disposition"') &&
      serverSource.includes('"X-Content-Type-Options": "nosniff"'),
    "server must expose authenticated streaming /dev/file-download with safe headers and the 50 MiB cap"
  );
  assert(
    previewModelSource.includes("OYSTERUN_PREVIEW_DOWNLOAD_MAX_BYTES") &&
      previewModelSource.includes("50 * 1024 * 1024") &&
      previewAdapterSource.includes("requestOysterunSessionSurfaceDownload") &&
      previewAdapterSource.includes("/dev/file-download?") &&
      hostClientSource.includes("credentials: 'same-origin'") &&
      hostClientSource.includes("buildOysterunHostJsonHeaders") &&
      // P621 (014819f59): the iPhone App shares the same authenticated download through the iOS share sheet; every
      // other path still saves the blob.
      /const blob = kept \?\? \(await request\.download\(file\.path\)\)\.blob;/.test(previewSurfaceSource) &&
      /if \(isOysterunIOSApp\(\)\) \{\s*const shared = await shareOysterunFileInIOSApp\(blob, file\.name\);/.test(previewSurfaceSource) &&
      /const saved = await saveOysterunFile\(blob, file\.name\);/.test(previewSurfaceSource) &&
      saveFileSource.includes("export async function shareOysterunFileInIOSApp(blob: Blob, filename: string)") &&
      saveFileSource.includes("export async function saveOysterunFile(blob: Blob, filename: string)") &&
      saveFileSource.includes("URL.createObjectURL(blob)") &&
      saveFileSource.includes("anchor.download = cleanName(filename)") &&
      saveFileSource.includes("anchor.click()"),
    "React file preview must retain the 50 MiB limit, authenticated Host download, the iPhone App share and browser blob save"
  );
  assert(
    previewSurfaceSource.includes("Downloading...") &&
      previewSurfaceSource.includes("Download started.") &&
      previewSurfaceSource.includes("files larger than") &&
      previewSurfaceSource.includes("are blocked."),
    "React file preview must expose download progress, success, and size-limit feedback"
  );
});

await testAsync("dev/fs route requires auth", async () => {
  const response = await fetch(
    `${routeTestServer.baseURL}/dev/fs/${encodeURIComponent(
      routeHtmlDir
    )}/index.html`
  );
  assert(response.status === 401, `expected 401, got ${response.status}`);
});

await testAsync(
  "dev/fs route accepts dashboard cookie auth for iframe subresources",
  async () => {
    const cssResponse = await fetchDevFsAsset(routeTestServer.baseURL, {
      rootPath: routeHtmlDir,
      relativePath: "style.css",
      cookie: routeTestSession.cookie,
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
      "expected served css content via cookie auth"
    );
  }
);

await testAsync(
  "dev/fs-auth path-token route is retired",
  async () => {
    const retiredPath = `/dev/fs-auth/${encodeURIComponent(routeTestToken)}/${encodeURIComponent(routeHtmlDir)}/index.html`;
    const urlTokenOnly = await fetch(`${routeTestServer.baseURL}${retiredPath}`);
    assert(urlTokenOnly.status === 401, `a URL token must not authenticate, got ${urlTokenOnly.status}`);
    const withHeader = await fetch(`${routeTestServer.baseURL}${retiredPath}`, {
      headers: { Authorization: `Bearer ${routeTestToken}` },
    });
    assert(withHeader.status === 404, `expected retired route 404, got ${withHeader.status}`);
  }
);

await testAsync("auth/logout clears the dashboard cookie session", async () => {
  const response = await fetch(`${routeTestServer.baseURL}/auth/logout`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${routeTestSession.token}`,
      Cookie: routeTestSession.cookie,
    },
  });
  const body = await response.json();
  assert(response.status === 200, `expected 200, got ${response.status}`);
  assert(
    body.status === "logged_out",
    `unexpected logout body: ${JSON.stringify(body)}`
  );
  const setCookie = response.headers.get("set-cookie") || "";
  assert(
    setCookie.includes("oysterun_dashboard_token=;"),
    `expected cleared cookie header, got ${setCookie}`
  );
});

await testAsync(
  "dev/fs route rejects a cleared dashboard cookie session",
  async () => {
    const response = await fetchDevFsAsset(routeTestServer.baseURL, {
      rootPath: routeHtmlDir,
      relativePath: "style.css",
      cookie: routeTestSession.cookie,
    });
    assert(response.status === 401, `expected 401, got ${response.status}`);
  }
);

await testAsync(
  "public sites route serves the configured web root without auth",
  async () => {
    const response = await fetchSiteAsset(routeTestServer.siteURL, {
      agentId: "route-agent-b",
    });
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      response.contentType === "text/html; charset=utf-8",
      `unexpected content type ${response.contentType}`
    );
    assert(
      response.cacheControl === "public, max-age=300",
      `unexpected cache control ${response.cacheControl}`
    );
    assert(response.text.includes("Public Site"), "expected public site html");
  }
);

await testAsync(
  "deliverables route does not expose website auth controls",
  async () => {
    const authResponse = await fetchDeliverableAsset(routeTestServer.baseURL, {
      agentId: "route-agent-c",
      relativePath: "__auth",
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        password: TEST_DASHBOARD_PASSWORD,
        next: "/deliverables/route-agent-c/",
      }).toString(),
    });
    assert(
      authResponse.status === 404,
      `expected 404, got ${authResponse.status}`
    );
    assert(
      !authResponse.setCookie,
      `removed deliverables auth must not set a cookie: ${authResponse.setCookie}`
    );
    assert(
      authResponse.text === "Website route removed; use /sites/<agent_id>/",
      `unexpected removed auth body: ${authResponse.text}`
    );
  }
);

await testAsync(
  "password sites issue a scoped cookie and serve protected pages after auth",
  async () => {
    const authResponse = await fetchSiteAsset(routeTestServer.siteURL, {
      agentId: "route-agent-c",
      relativePath: "__auth",
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        password: TEST_DASHBOARD_PASSWORD,
        next: "/sites/route-agent-c/",
      }).toString(),
    });
    assert(
      authResponse.status === 302,
      `expected 302, got ${authResponse.status}`
    );
    assert(
      authResponse.location === "/sites/route-agent-c/",
      `unexpected auth redirect ${authResponse.location}`
    );
    assert(
      authResponse.setCookie &&
        authResponse.setCookie.includes("oysterun_deliverable_token="),
      `missing website cookie ${authResponse.setCookie}`
    );
    assert(
      authResponse.setCookie.includes("Path=/sites/route-agent-c/"),
      `unexpected website cookie path ${authResponse.setCookie}`
    );
    const cookie = authResponse.setCookie.split(";")[0];

    const htmlResponse = await fetchSiteAsset(routeTestServer.siteURL, {
      agentId: "route-agent-c",
      cookie,
    });
    assert(
      htmlResponse.status === 200,
      `expected 200, got ${htmlResponse.status}`
    );
    assert(
      htmlResponse.text.includes("Password Site"),
      "expected password-gated site html"
    );
  }
);

await testAsync(
  "password sites without a local Host password show owner copy without serving content",
  async () => {
    const requiredCopy = [
      "Website Access: password",
      "Password status: Not configured on this Host",
      "This agent is configured to require a website password, but this Host does not have the local password yet.",
      "Save the website password in .oysterun/local.json only. Do not put website passwords in .oysterun/config.json or shared agent config.",
    ];
    const responses = [
      await fetchSiteAsset(routeTestServer.siteURL, {
        agentId: "route-agent-password-missing-hash",
      }),
      await fetchSiteAsset(routeTestServer.siteURL, {
        agentId: "route-agent-password-missing-hash",
        token: routeTestToken,
      }),
      await fetchSiteAsset(routeTestServer.siteURL, {
        agentId: "route-agent-password-missing-hash",
        relativePath: "__login",
      }),
      await fetchSiteAsset(routeTestServer.siteURL, {
        agentId: "route-agent-password-missing-hash",
        relativePath: "__auth",
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          password: TEST_DASHBOARD_PASSWORD,
          next: "/sites/route-agent-password-missing-hash/",
        }).toString(),
      }),
    ];
    // P690: a website page now answers with the explanation page (503 kept); __login and __auth keep the owner copy.
    for (const response of responses.slice(0, 2)) {
      assert(response.status === 503, `expected 503, got ${response.status}`);
      assert(response.contentType === "text/html; charset=utf-8", `expected the website error page, got ${response.contentType}`);
      assert(response.text.includes('<meta name="oysterun-website-error" content="password_not_configured">'), "password_not_configured page");
      assert(response.location === null && !response.setCookie, "missing local password must not redirect or issue a website cookie");
      assert(!response.text.includes("Password Missing Hash Site"), "missing local password response must not serve protected website content");
      assert(!response.text.includes(TEST_DASHBOARD_PASSWORD) && !response.text.includes("password_hash"), "no password material");
    }
    for (const response of responses.slice(2)) {
      assert(response.status === 503, `expected 503, got ${response.status}`);
      assert(
        response.contentType === "text/plain; charset=utf-8",
        `expected text/plain missing-password response, got ${response.contentType}`
      );
      assert(
        response.location === null && !response.setCookie,
        "missing local password must not redirect, downgrade, or issue a website cookie"
      );
      for (const copy of requiredCopy) {
        assert(
          response.text.includes(copy),
          `missing required owner copy: ${copy}`
        );
      }
      assert(
        !response.text.includes("Password Missing Hash Site") &&
          !response.text.includes("<!doctype html>"),
        "missing local password response must not serve protected website content"
      );
      assert(
        !response.text.includes(TEST_DASHBOARD_PASSWORD) &&
          !response.text.includes("password_hash"),
        "missing local password response must not expose password material"
      );
    }
  }
);

// P675 (Owner Q1 A): website sign-ins carry a 30-day cookie; a changed password or a logout ends them.
await testAsync(
  "P675 website password sign-in lasts 30 days and ends on a password change or logout",
  async () => {
    const signIn = async () => {
      const auth = await fetchSiteAsset(routeTestServer.siteURL, {
        agentId: "route-agent-c",
        relativePath: "__auth",
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ password: TEST_DASHBOARD_PASSWORD, next: "/sites/route-agent-c/" }).toString(),
      });
      assert(auth.status === 302, `sign-in ${auth.status}`);
      assert(/Max-Age=2592000(;|$)/.test(auth.setCookie || ""), `30-day cookie: ${auth.setCookie}`);
      assert(/Path=\/sites\/route-agent-c\/; HttpOnly; SameSite=Lax/.test(auth.setCookie || ""), `cookie scope kept: ${auth.setCookie}`);
      return auth.setCookie.split(";")[0];
    };
    const page = (cookie) =>
      fetchSiteAsset(routeTestServer.siteURL, { agentId: "route-agent-c", relativePath: "secret/inside.html", cookie });
    const cookie = await signIn();
    assert((await page(cookie)).status === 200, "signed in");

    writeAgentLocalConfig(routeAgentFolderC, { web: { password: `${TEST_DASHBOARD_PASSWORD}-changed` } });
    try {
      const after = await page(cookie);
      // P744: a refused sign-in goes first to the Owner handoff start, which sends a non-Owner on to __login.
      assert(after.status === 302 && /\/site-owner-handoff\?target=/.test(after.location || ""), `old sign-in refused after a password change: ${after.status} ${after.location}`);
    } finally {
      writeAgentLocalConfig(routeAgentFolderC, { web: { password: TEST_DASHBOARD_PASSWORD } });
    }
    assert((await page(cookie)).status === 302, "the old sign-in stays ended when the password is set back");

    const second = await signIn();
    const logout = await fetchSiteAsset(routeTestServer.siteURL, { agentId: "route-agent-c", relativePath: "__logout", method: "POST", cookie: second });
    assert(/Max-Age=0/.test(logout.setCookie || ""), `logout clears the cookie: ${logout.setCookie}`);
    assert((await page(second)).status === 302, "signed out");
  }
);

await testAsync("P675 App website-view handoff cookie lasts 30 days", async () => {
  const response = await postDashboardJson(routeTestServer.baseURL, "/api/browser/handoff", routeTestToken, {
    target: "/sites/route-agent-c/secret/inside.html",
  });
  assert(response.status === 200, `handoff ${response.status}`);
  const launch = await fetch(response.body.launch_url, { redirect: "manual" });
  const setCookie = launch.headers.get("set-cookie") || "";
  assert(/Max-Age=2592000(;|$)/.test(setCookie), `30-day handoff cookie: ${setCookie}`);
  const page = await fetchSiteAsset(routeTestServer.siteURL, {
    agentId: "route-agent-c",
    relativePath: "secret/inside.html",
    cookie: setCookie.split(";")[0],
  });
  assert(page.status === 200, `handoff sign-in opens the password website: ${page.status}`);
});

await testAsync("browser handoff tokens are one-time use", async () => {
  const response = await postDashboardJson(
    routeTestServer.baseURL,
    "/api/browser/handoff",
    routeTestToken,
    { target: "/sites/route-agent-b/" }
  );
  assert(response.status === 200, `expected 200, got ${response.status}`);
  const launchUrl = response.body.launch_url;

  const firstLaunch = await fetch(launchUrl, {
    redirect: "manual",
  });
  assert(firstLaunch.status === 302, `expected 302, got ${firstLaunch.status}`);

  const secondLaunch = await fetch(launchUrl, {
    redirect: "manual",
  });
  const secondBody = await secondLaunch.text();
  assert(
    secondLaunch.status === 410,
    `expected 410, got ${secondLaunch.status}`
  );
  assert(
    secondBody === "Browser handoff link is invalid or expired",
    `unexpected second-use body ${secondBody}`
  );
});

await testAsync("browser handoff tokens expire", async () => {
  const issuedAtMs = Date.now();
  const handoffResponse = await withMockedDateNowAsync(
    issuedAtMs,
    async () =>
      await postDashboardJson(
        routeTestServer.baseURL,
        "/api/browser/handoff",
        routeTestToken,
        { target: "/sites/route-agent-b/" }
      )
  );
  assert(
    handoffResponse.status === 200,
    `expected 200, got ${handoffResponse.status}`
  );

  const expiredLaunch = await withMockedDateNowAsync(
    issuedAtMs + 60 * 1000 + 1,
    async () =>
      await fetch(
        handoffResponse.body.launch_url,
        {
          redirect: "manual",
        }
      )
  );
  const expiredBody = await expiredLaunch.text();
  assert(
    expiredLaunch.status === 410,
    `expected 410, got ${expiredLaunch.status}`
  );
  assert(
    expiredBody === "Browser handoff link is invalid or expired",
    `unexpected expired body ${expiredBody}`
  );
});

await testAsync(
  "/provider-auth/status reports Claude auth state independently from /providers",
  async () => {
    hostConfig.writeConfig({
      claude_command: "claude",
      codex_command: "codex",
    });
    writeFileSync(fakeClaudeAuthStatePath, "logged_out\n");
    try {
      const response = await fetch(
        `${routeTestServer.baseURL}/provider-auth/status?provider=claude`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const body = await response.json();
      assert(response.status === 200, `expected 200, got ${response.status}`);
      assert(
        body.provider_auth?.state === "required",
        `expected required auth state, got ${JSON.stringify(
          body.provider_auth
        )}`
      );
    } finally {
      writeFileSync(fakeClaudeAuthStatePath, "logged_in\n");
    }
  }
);

await testAsync(
  "P289-E removes the Host-managed provider login job routes",
  async () => {
    for (const [method, path, body] of [
      ["POST", "/provider-auth/start", { provider: "claude" }],
      ["GET", "/provider-auth/job?job_id=removed", null],
      ["POST", "/provider-auth/cancel", { job_id: "removed" }],
      ["POST", "/provider-auth/input", { job_id: "removed", input_text: "removed" }],
    ]) {
      const response = await fetch(`${routeTestServer.baseURL}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert(
        response.status === 404,
        `${method} ${path} should be removed, got ${response.status}`
      );
    }
  }
);

await setupThrough(28);
await testAsync(
  "terminal routes start and close the owner's shell; the stream refuses missing login, another Origin and unknown terminals",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/terminal/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          cwd: tempHomeDir,
        }),
      }
    );
    const startBody = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}: ${JSON.stringify(startBody)}`
    );
    const terminalId = startBody.terminal?.terminal_id;
    assert(
      typeof terminalId === "string" && terminalId,
      `expected terminal id, got ${JSON.stringify(startBody)}`
    );
    assert(
      startBody.terminal?.state === "running",
      `expected running terminal, got ${JSON.stringify(startBody.terminal)}`
    );
    assert(
      !("pane_text" in startBody.terminal) &&
        !("extracted_links" in startBody.terminal),
      `expected no polled pane text or Host links, got ${JSON.stringify(startBody.terminal)}`
    );

    for (const removed of [
      ["GET", `/terminal/session?terminal_id=${terminalId}`],
      ["POST", "/terminal/input"],
      ["POST", "/terminal/key"],
    ]) {
      const response = await fetch(`${routeTestServer.baseURL}${removed[1]}`, {
        method: removed[0],
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body:
          removed[0] === "POST"
            ? JSON.stringify({ terminal_id: terminalId, text: "pwd", key: "up" })
            : undefined,
      });
      assert(
        response.status === 404,
        `expected removed ${removed[0]} ${removed[1]} to be 404, got ${response.status}`
      );
    }

    const sameOrigin = { Origin: routeTestServer.baseURL };
    const noLogin = await openTerminalStreamForRouteTest(
      { terminal_id: terminalId },
      sameOrigin
    );
    assert(
      noLogin.code === 4001,
      `expected login refusal, got ${JSON.stringify(noLogin)}`
    );
    const otherOrigin = await openTerminalStreamForRouteTest(
      { terminal_id: terminalId, token: routeTestToken },
      { Origin: "https://attacker.example" }
    );
    assert(
      otherOrigin.code === 4001,
      `expected another Origin to be refused, got ${JSON.stringify(otherOrigin)}`
    );
    const noOrigin = await openTerminalStreamForRouteTest({
      terminal_id: terminalId,
      token: routeTestToken,
    });
    assert(
      noOrigin.code === 4001,
      `expected a missing Origin to be refused, got ${JSON.stringify(noOrigin)}`
    );
    const unknown = await openTerminalStreamForRouteTest(
      { terminal_id: "00000000-0000-0000-0000-000000000000", token: routeTestToken },
      sameOrigin
    );
    assert(
      unknown.code === 4004 &&
        unknown.messages.some((message) => message.error === "Terminal session not found"),
      `expected unknown terminal refusal, got ${JSON.stringify(unknown)}`
    );

    const closeResponse = await fetch(
      `${routeTestServer.baseURL}/terminal/close`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          terminal_id: terminalId,
        }),
      }
    );
    const closeBody = await closeResponse.json();
    assert(
      closeResponse.status === 200,
      `expected 200, got ${closeResponse.status}: ${JSON.stringify(closeBody)}`
    );
    assert(
      closeBody.terminal?.state === "closed",
      `expected closed terminal, got ${JSON.stringify(closeBody.terminal)}`
    );
    const afterClose = await openTerminalStreamForRouteTest(
      { terminal_id: terminalId, token: routeTestToken },
      sameOrigin
    );
    assert(
      afterClose.code === 4004,
      `expected a closed terminal to refuse the stream, got ${JSON.stringify(afterClose)}`
    );
  }
);

await testAsync(
  "dashboard login uses hashed config credentials even when dashboard env vars are set",
  async () => {
    const configCredentialsResponse = await fetch(
      `${routeTestServer.baseURL}/auth/login`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username: TEST_DASHBOARD_USER,
          password: TEST_DASHBOARD_PASSWORD,
        }),
      }
    );
    const configCredentialsBody = await configCredentialsResponse.json();
    assert(
      configCredentialsResponse.status === 200,
      `expected config-backed login to succeed, got ${configCredentialsResponse.status}`
    );
    assert(
      typeof configCredentialsBody.token === "string" &&
        configCredentialsBody.token,
      "expected config-backed login token"
    );

    const envCredentialsResponse = await fetch(
      `${routeTestServer.baseURL}/auth/login`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username: "env-dashboard-user",
          password: "env-dashboard-password",
        }),
      }
    );
    const envCredentialsBody = await envCredentialsResponse.json();
    assert(
      envCredentialsResponse.status === 401,
      `expected env-backed login to fail, got ${envCredentialsResponse.status}`
    );
    assert(
      envCredentialsBody.error === "Invalid credentials",
      `unexpected env-backed login error: ${envCredentialsBody.error}`
    );
  }
);

await setupThrough(29);
await testAsync(
  "agent/prompt-shortcuts uses the authoritative live session provider and cwd",
  async () => {
    mkdirSync(
      join(routeProviderOverrideFolder, ".claude", "commands", "reports"),
      {
        recursive: true,
      }
    );
    mkdirSync(join(routeProviderOverrideFolder, ".codex", "prompts"), {
      recursive: true,
    });
    writeFileSync(
      join(
        routeProviderOverrideFolder,
        ".claude",
        "commands",
        "route_delegate.md"
      ),
      "# Route Delegate\n\nTest command for route provider precedence.\n"
    );
    writeFileSync(
      join(
        routeProviderOverrideFolder,
        ".claude",
        "commands",
        "reports",
        "daily.md"
      ),
      "# Daily Report\n"
    );
    writeFileSync(
      join(routeProviderOverrideFolder, ".codex", "prompts", "codex_only.md"),
      "# Codex Only\n"
    );
    writeAgentSharedConfig(routeProviderOverrideFolder, {
      interface: {
        provider: "codex",
        model: "gpt-5-codex",
      },
      permissions: {
        allowed_paths: ["."],
      },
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
            agent_id: "route-agent-provider-override",
            agent_folder: routeProviderOverrideFolder,
            provider: "claude",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}: ${JSON.stringify(started)}`
    );

    const commandsResponse = await fetch(
      `${routeTestServer.baseURL}/agent/prompt-shortcuts?agent_id=${encodeURIComponent(
        "route-agent-provider-override"
      )}&session_id=${encodeURIComponent(started.session_id)}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const commandsBody = await commandsResponse.json();
    assert(
      commandsResponse.status === 200,
      `expected 200, got ${commandsResponse.status}: ${JSON.stringify(
        commandsBody
      )}`
    );
    assert(
      commandsBody.provider === "claude",
      `expected live provider claude, got ${commandsBody.provider}`
    );
    assert(
      commandsBody.session_id === started.session_id &&
        commandsBody.provider === "claude",
      `expected authoritative Claude session response, got ${JSON.stringify(
        commandsBody
      )}`
    );
    assert(
      Array.isArray(commandsBody.shortcuts) &&
        commandsBody.shortcuts.some(
          (shortcut) =>
            shortcut.name === "route_delegate" &&
            shortcut.insert_path ===
              "@.claude/commands/route_delegate.md"
        ) &&
        commandsBody.shortcuts.some(
          (shortcut) =>
            shortcut.name === "reports/daily" &&
            shortcut.insert_path ===
              "@.claude/commands/reports/daily.md"
        ) &&
        !commandsBody.shortcuts.some(
          (shortcut) => shortcut.name === "codex_only"
        ),
      `expected Claude direct/nested shortcuts only, got ${JSON.stringify(
        commandsBody.shortcuts
      )}`
    );

    const missingSessionResponse = await fetch(
      `${routeTestServer.baseURL}/agent/prompt-shortcuts?agent_id=${encodeURIComponent(
        "route-agent-provider-override"
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    assert(
      missingSessionResponse.status === 400,
      `expected missing session_id to fail, got ${missingSessionResponse.status}`
    );

    const mismatchedAgentResponse = await fetch(
      `${routeTestServer.baseURL}/agent/prompt-shortcuts?agent_id=${encodeURIComponent(
        "different-agent"
      )}&session_id=${encodeURIComponent(started.session_id)}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    assert(
      mismatchedAgentResponse.status === 400,
      `expected mismatched agent/session to fail, got ${mismatchedAgentResponse.status}`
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

await testAsync(
  "dev/preferences reports macOS folder access capability metadata",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
      },
    });
    const body = await response.json();
    assert(
      response.status === 200,
      `expected 200, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      body.platform === process.platform,
      `expected platform ${process.platform}, got ${body.platform}`
    );
    assert(
      body.folder_access_settings_supported === (process.platform === "darwin"),
      "unexpected folder_access_settings_supported value"
    );
    assert(
      body.debug_host_preferences_full_disk_access_block_enabled === false,
      "macOS Folder Access Host Preferences block must be hidden unless config.debug.json enables it"
    );
    assert(
      body.debug_host_preferences_beta_update_enabled === false,
      "Host Preferences beta install must be hidden unless config.debug.json enables it"
    );
  }
);

await testAsync(
  "live session capability token stays private, creates Mail, and is refused after the Session stops",
  async () => {
    const liveFolder = mkdtempSync(
      join(tmpdir(), "oysterun-runtime-cap-live-")
    );
    writeAgentSharedConfig(liveFolder, {
      interface: {
        provider: "claude",
        model: "opus",
        permission_mode: "plan",
      },
      web: {
        root: "missing-site-root",
        access: "owner_only",
      },
    });
    const liveConfigPath = join(liveFolder, ".oysterun", "config.json");
    const liveConfigBefore = readFileSync(liveConfigPath, "utf8");
    const retiredStartResponse = await fetch(`${routeTestServer.baseURL}/session/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agent_id: "runtime-cap-live-agent",
        agent_folder: liveFolder,
        session_name: "runtime-cap-retired-input",
        provider: "claude",
        model: "opus",
        permission_mode: "bypassPermissions",
        runtime_capabilities: { "mail:create": false },
      }),
    });
    const retiredStart = await retiredStartResponse.json();
    assert(
      retiredStartResponse.status === 410 &&
        retiredStart.capability_settings_mutated === false &&
        !retiredStart.session_id,
      `expected retired capability input on session/start to change nothing, got ${retiredStartResponse.status}: ${JSON.stringify(retiredStart)}`
    );
    const startResponse = await fetch(`${routeTestServer.baseURL}/session/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agent_id: "runtime-cap-live-agent",
        agent_folder: liveFolder,
        session_name: "runtime-cap-live-session",
        provider: "claude",
        model: "opus",
        permission_mode: "bypassPermissions",
      }),
    });
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected live start 200, got ${startResponse.status}: ${JSON.stringify(
        started
      )}`
    );
    assert(
      started.runtime_capabilities?.capabilities?.["mail:create"] === true &&
        started.runtime_capabilities.default_on_for_new_sessions === true,
      "new live sessions must default runtime capabilities on"
    );
    assert(
      started.runtime_capabilities?.raw_token_returned === false &&
        started.runtime_capabilities?.raw_token_persisted === false &&
        started.runtime_capabilities?.grant?.raw_token_returned === false &&
        started.runtime_capabilities?.grant?.raw_token_persisted === false &&
        !Object.prototype.hasOwnProperty.call(
          started.runtime_capabilities?.grant || {},
          "token"
        ) &&
        !Object.prototype.hasOwnProperty.call(
          started.runtime_capabilities?.grant || {},
          "env"
        ),
      "session/start response must not expose raw capability token or env payload"
    );
    const envEntry = await waitForCondition("live capability env injection", () => {
      const rows = readFileSync(fakeProviderEnvLogPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      return rows.find(
        (row) => row.env?.OYSTERUN_SESSION_ID === started.session_id
      );
    });
    const liveToken = envEntry.env.OYSTERUN_CAPABILITY_TOKEN;
    assert(
      envEntry.env.OYSTERUN_HOST_ORIGIN === routeTestServer.baseURL &&
        liveToken &&
        envEntry.env.OYSTERUN_MAIL_WRITE_TOKEN === liveToken &&
        /\/oysterun-cli$/.test(envEntry.env.OYSTERUN_CLI_BIN || "") &&
        // P758: the launcher runs the package-local CLI with Oysterun's own Node.
        readFileSync(envEntry.env.OYSTERUN_CLI_BIN, "utf8").includes(
          `exec '${process.execPath}' '${resolve(__dirname, "..", "bin", "oysterun.mjs")}' "$@"`
        ),
      "live provider env must include Host origin, matching capability/Mail tokens, and package-local CLI launcher"
    );
    assert(
      !JSON.stringify(started).includes(liveToken),
      "session/start response must not expose the raw live capability token"
    );
    const liveCapabilityStore = new MailStore({ configDir: tempConfigDir });
    liveCapabilityStore.initialize();
    liveCapabilityStore.db
      .prepare("UPDATE host_capability_grants SET expires_at = ? WHERE token_hash = ?")
      .run(
        "2000-01-01T00:00:00.000Z",
        started.runtime_capabilities.grant.token_hash
      );
    const staleLiveGrant = liveCapabilityStore.createCapabilityGrant({
      token: "runtime-cap-live-stale-token",
      grantKind: "live_session",
      actorType: "session",
      actorId: started.session_id,
      recipientUserId: DEFAULT_HOST_APP_USER_ID,
      agentId: "runtime-cap-live-agent",
      scopes: [MAIL_CREATE_SCOPE],
      expiresAt: "2000-01-01T00:00:00.000Z",
      constraints: {
        session_id: started.session_id,
        grant_source: "live_session_product_runtime_authority",
        product_authority_scope: "host_wide_product",
      },
    });
    liveCapabilityStore.close();

    const createMailResponse = await fetch(`${routeTestServer.baseURL}/mail/items`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${liveToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: "runtime-cap-live-mail-created",
        title: "Live capability Mail",
        body_format: "html",
        body_html: "<!doctype html><html><body>Created from a live session capability token.</body></html>",
        source_type: "live_session",
        agent_id: "runtime-cap-live-agent",
        idempotency_key: "runtime-cap-live/mail-created",
      }),
    });
    const createdMail = await createMailResponse.json();
    assert(
      createMailResponse.status === 201 &&
        createdMail.mail.session_id === started.session_id &&
        createdMail.mail.agent_id === "runtime-cap-live-agent",
      `expected expired current live-session token Mail create 201 without website gate, got ${
        createMailResponse.status
      }: ${JSON.stringify(createdMail)}`
    );
    const staleLiveResponse = await fetch(
      `${routeTestServer.baseURL}/mail/items`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${staleLiveGrant.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id: "runtime-cap-live-mail-stale-token",
          title: "Stale live token must fail",
          body_format: "html",
          body_html: "<!doctype html><html><body>blocked</body></html>",
          source_type: "live_session",
          agent_id: "runtime-cap-live-agent",
        }),
      }
    );
    const staleLiveBody = await staleLiveResponse.json();
    assert(
      staleLiveResponse.status === 403 &&
        staleLiveBody.reason === "stale_live_session_runtime_token",
      `expected stale live-session token to fail closed, got ${
        staleLiveResponse.status
      }: ${JSON.stringify(staleLiveBody)}`
    );

    // Per-session capability settings are retired: the request changes nothing.
    const retiredToggleResponse = await fetch(
      `${routeTestServer.baseURL}/session/runtime-capabilities`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          runtime_capabilities: {
            ...started.runtime_capabilities.capabilities,
            "mail:create": false,
          },
        }),
      }
    );
    const retiredToggle = await retiredToggleResponse.json();
    assert(
      retiredToggleResponse.status === 410 &&
        retiredToggle.capability_settings_mutated === false,
      `expected retired capability toggle to change nothing, got ${JSON.stringify(retiredToggle)}`
    );
    assert(
      readFileSync(liveConfigPath, "utf8") === liveConfigBefore,
      "the retired toggle must not mutate provider/model/folder/permission config"
    );
    const liveMailResponse = await fetch(
      `${routeTestServer.baseURL}/mail/items`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${liveToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id: "runtime-cap-live-mail-after-retired-toggle",
          title: "Live session Mail",
          body_format: "html",
          body_html: "<!doctype html><html><body>Created by the live session</body></html>",
          source_type: "live_session",
          agent_id: "runtime-cap-live-agent",
        }),
      }
    );
    const liveMail = await liveMailResponse.json();
    assert(
      liveMailResponse.status === 201 && liveMail.mail.session_id === started.session_id,
      `the live token must still create in-session Mail, got ${liveMailResponse.status}: ${JSON.stringify(liveMail)}`
    );

    await fetch(`${routeTestServer.baseURL}/session/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session_id: started.session_id }),
    });
    const stoppedLiveResponse = await fetch(
      `${routeTestServer.baseURL}/mail/items`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${liveToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id: "runtime-cap-live-mail-after-stop",
          title: "Stopped live token must fail",
          body_format: "html",
          body_html: "<!doctype html><html><body>blocked</body></html>",
          source_type: "live_session",
          agent_id: "runtime-cap-live-agent",
        }),
      }
    );
    const stoppedLiveBody = await stoppedLiveResponse.json();
    assert(
      stoppedLiveResponse.status === 403 &&
        stoppedLiveBody.reason === "live_session_not_running",
      `expected stopped live-session token to fail closed, got ${
        stoppedLiveResponse.status
      }: ${JSON.stringify(stoppedLiveBody)}`
    );
  }
);

await testAsync(
  "capability-authenticated callers never receive the Telegram bot token",
  async () => {
    const botToken = "capability-boundary-bot-token";
    const folder = mkdtempSync(join(tmpdir(), "oysterun-capability-telegram-"));
    writeAgentSharedConfig(folder, {
      interface: { type: "coding", provider: "claude", model: "opus", permission_mode: "plan" },
      permissions: { allowed_paths: ["."] },
    });
    const dashboardHeaders = {
      Authorization: `Bearer ${routeTestToken}`,
      "Content-Type": "application/json",
    };
    const hostConfigBefore = readFileSync(hostConfigPath, "utf8");
    let sessionId = null;
    try {
      hostConfig.writeConfig({ [LEGACY_TELEGRAM_PRODUCT_FLAG_KEY]: true });
      const startResponse = await fetch(`${routeTestServer.baseURL}/session/start`, {
        method: "POST",
        headers: dashboardHeaders,
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "capability-telegram-agent",
            agent_folder: folder,
            provider: "claude",
            model: "opus",
            permission_mode: "bypassPermissions",
          })
        ),
      });
      const started = await startResponse.json();
      assert(startResponse.status === 200, `expected start 200, got ${JSON.stringify(started)}`);
      sessionId = started.session_id;
      const saveResponse = await fetch(`${routeTestServer.baseURL}/session/profile-config`, {
        method: "PATCH",
        headers: dashboardHeaders,
        body: JSON.stringify({
          session_id: sessionId,
          telegram: { enabled: true, send_tool_messages: false, bot_token: botToken, allowed_users: ["."] },
          update_config: true,
        }),
      });
      assert(saveResponse.status === 200, `expected Telegram save 200, got ${saveResponse.status}`);
      const envEntry = await waitForCondition("capability token for the Telegram Session", () =>
        readFileSync(fakeProviderEnvLogPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .find((row) => row.env?.OYSTERUN_SESSION_ID === sessionId)
      );
      const capabilityHeaders = {
        Authorization: `Bearer ${envEntry.env.OYSTERUN_CAPABILITY_TOKEN}`,
        "X-Oysterun-Capability-Auth": "runtime",
      };
      const hasBotTokenKey = (value) =>
        Array.isArray(value)
          ? value.some(hasBotTokenKey)
          : Boolean(value) &&
            typeof value === "object" &&
            Object.entries(value).some(([key, item]) => key === "bot_token" || hasBotTokenKey(item));

      // Control: the owner does receive it, so the absence below means something.
      const ownerStatus = await fetch(
        `${routeTestServer.baseURL}/session/status?session_id=${encodeURIComponent(sessionId)}`,
        { headers: dashboardHeaders }
      );
      assert((await ownerStatus.text()).includes(botToken), "the owner view must hold the fixture token");

      for (const [path, expectedStatus] of [
        [`/session/status?session_id=${encodeURIComponent(sessionId)}`, 200],
        ["/sessions", 200],
        [`/dev/folder-config?path=${encodeURIComponent(folder)}`, 403],
      ]) {
        const response = await fetch(`${routeTestServer.baseURL}${path}`, { headers: capabilityHeaders });
        const text = await response.text();
        assert(response.status === expectedStatus, `${path}: expected ${expectedStatus}, got ${response.status}: ${text.slice(0, 200)}`);
        assert(!text.includes(botToken), `${path} returned the raw bot token to a capability caller`);
        assert(!hasBotTokenKey(JSON.parse(text)), `${path} returned a bot_token field to a capability caller`);
      }
    } finally {
      if (sessionId) {
        await fetch(`${routeTestServer.baseURL}/session/stop`, {
          method: "POST",
          headers: dashboardHeaders,
          body: JSON.stringify({ session_id: sessionId }),
        });
      }
      writeFileSync(hostConfigPath, hostConfigBefore);
      rmSync(folder, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "P57 /agent/config persists Telegram shared/local split, redacts response, and ignores top-level mock adapter selection",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "oysterun-p57-telegram-config-"));
    writeAgentSharedConfig(folder, {
      interface: {
        provider: "claude",
        model: "opus",
        permission_mode: "plan",
      },
      permissions: {
        allowed_paths: ["."],
      },
    });
    const response = await fetch(`${routeTestServer.baseURL}/agent/config`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agent_id: "p57-telegram-config-agent",
        agent_folder: folder,
        provider: "claude",
        model: "opus",
        permission_mode: "bypassPermissions",
        telegram: {
          enabled: true,
          send_tool_messages: false,
          bot_token: "p57-persist-token",
          allowed_users: "., 12345, 12345",
        },
        telegram_mock_adapter: "mock",
      }),
    });
    const body = await response.json();
    assert(
      response.status === 200,
      `expected config update 200, got ${response.status}: ${JSON.stringify(
        body
      )}`
    );

    const sharedConfigPath = join(folder, ".oysterun", "config.json");
    const localConfigPath = join(folder, ".oysterun", "local.json");
    const sharedConfigText = readFileSync(sharedConfigPath, "utf8");
    const localConfigText = readFileSync(localConfigPath, "utf8");
    const sharedConfig = JSON.parse(sharedConfigText);
    const localConfig = JSON.parse(localConfigText);
    assert(
      sharedConfig.telegram.enabled === true &&
        sharedConfig.telegram.send_tool_messages === false,
      "config.json must persist only shared telegram behavior"
    );
    assert(
      !sharedConfigText.includes("p57-persist-token") &&
        !sharedConfigText.includes("12345") &&
        !sharedConfigText.includes("mock"),
      "config.json must not persist telegram token, allowed users, or mock adapter selection"
    );
    assert(
      localConfig.telegram.bot_token === "p57-persist-token" &&
        JSON.stringify(localConfig.telegram.allowed_users) ===
          JSON.stringify([".", "12345"]),
      "local.json must persist canonical telegram token/users only"
    );
    assert(
      !localConfigText.includes("mock"),
      "local.json must not persist mock adapter selection"
    );
    assert(
      !JSON.stringify(body).includes("p57-persist-token") &&
        !JSON.stringify(body).includes("12345"),
      "/agent/config response must redact telegram token and allowed users"
    );

    const invalidResponse = await fetch(
      `${routeTestServer.baseURL}/agent/config`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agent_id: "p57-telegram-config-agent",
          agent_folder: folder,
          provider: "claude",
          model: "opus",
          permission_mode: "bypassPermissions",
          telegram: {
            mock_adapter: "mock",
          },
        }),
      }
    );
    const invalidBody = await invalidResponse.json();
    assert(
      invalidResponse.status === 400 &&
        /Unsupported telegram key/.test(invalidBody.error),
      `expected invalid telegram key to fail closed, got ${
        invalidResponse.status
      }: ${JSON.stringify(invalidBody)}`
    );
  }
);

await setupThrough(34);
await testAsync(
  "session/start keeps Claude live when the Host is logged out without intercepting chat /login",
  async () => {
    hostConfig.writeConfig({
      claude_command: "claude",
    });
    writeFileSync(fakeClaudeAuthStatePath, "logged_out\n");
    try {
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
        body.provider === "claude",
        `expected claude provider, got ${body.provider}`
      );
      assert(
        body.alive === true,
        `expected live session, got ${JSON.stringify(body)}`
      );
      assert(
        body.ready === true,
        `expected ready session so chat messages can be sent, got ${JSON.stringify(
          body
        )}`
      );

      const sendResponse = await fetch(
        `${routeTestServer.baseURL}/session/send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: body.session_id,
            text: "/login",
            nickname: "Owner",
          }),
        }
      );
      const sendBody = await sendResponse.json();
      assert(
        sendResponse.status === 200,
        `expected send 200, got ${sendResponse.status}: ${JSON.stringify(
          sendBody
        )}`
      );
      assert(
        sendBody.status === "queued",
        `expected /login to be queued as a normal chat message, got ${JSON.stringify(
          sendBody
        )}`
      );
      assert(
        sendBody.provider_delivery_attempted === true &&
          sendBody.provider_delivery?.delivered === true,
        `expected normal provider delivery for chat /login, got ${JSON.stringify(
          sendBody
        )}`
      );
      assert(
        sendBody.command === undefined &&
          sendBody.provider_auth === undefined &&
          sendBody.auth_job === undefined,
        `chat /login must not start Host-managed provider auth: ${JSON.stringify(
          sendBody
        )}`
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
    } finally {
      writeFileSync(fakeClaudeAuthStatePath, "logged_in\n");
    }
  }
);

await testAsync(
  "Route C provider control-response requires dashboard auth",
  async () => {
    const response = await fetchDashboardPostJson(
      routeTestServer.baseURL,
      "/routec/provider-control-response",
      null,
      {
        session_id: "missing-live-session",
        request_id: "missing-control-request",
        allow: true,
      }
    );
    assert(response.status === 401, `expected 401, got ${response.status}`);
  }
);

await setupThrough(36);
await testAsync(
  "auth/change-password rotates the stored password hash and invalidates active dashboard sessions",
  async () => {
    const nextPassword = "route-password-updated";
    const changeResponse = await fetch(
      `${routeTestServer.baseURL}/auth/change-password`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          old_password: TEST_DASHBOARD_PASSWORD,
          new_password: nextPassword,
        }),
      }
    );
    const changeBody = await changeResponse.json();
    assert(
      changeResponse.status === 200,
      `expected 200, got ${changeResponse.status}: ${JSON.stringify(
        changeBody
      )}`
    );
    assert(
      changeBody.status === "password_changed",
      `unexpected password change status: ${changeBody.status}`
    );
    const savedConfig = hostConfig.readConfig();
    assert(
      dashboardPassword.verifyDashboardPassword(
        nextPassword,
        savedConfig.dashboard_password_hash
      ) === true,
      "expected saved password hash to verify the new password"
    );
    assert(
      dashboardPassword.verifyDashboardPassword(
        TEST_DASHBOARD_PASSWORD,
        savedConfig.dashboard_password_hash
      ) === false,
      "expected saved password hash to reject the old password"
    );

    const invalidatedTokenResponse = await fetch(
      `${routeTestServer.baseURL}/sessions`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const invalidatedTokenBody = await invalidatedTokenResponse.json();
    assert(
      invalidatedTokenResponse.status === 401,
      `expected 401 for invalidated token, got ${invalidatedTokenResponse.status}`
    );
    assert(
      invalidatedTokenBody.error === "Authentication required",
      `unexpected invalidated-token error: ${invalidatedTokenBody.error}`
    );

    const oldPasswordLoginResponse = await fetch(
      `${routeTestServer.baseURL}/auth/login`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username: TEST_DASHBOARD_USER,
          password: TEST_DASHBOARD_PASSWORD,
        }),
      }
    );
    const oldPasswordLoginBody = await oldPasswordLoginResponse.json();
    assert(
      oldPasswordLoginResponse.status === 401,
      `expected old password login to fail, got ${oldPasswordLoginResponse.status}`
    );
    assert(
      oldPasswordLoginBody.error === "Invalid credentials",
      `unexpected old-password login error: ${oldPasswordLoginBody.error}`
    );

    const newPasswordLoginResponse = await fetch(
      `${routeTestServer.baseURL}/auth/login`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username: TEST_DASHBOARD_USER,
          password: nextPassword,
        }),
      }
    );
    const newPasswordLoginBody = await newPasswordLoginResponse.json();
    assert(
      newPasswordLoginResponse.status === 200,
      `expected new password login to succeed, got ${newPasswordLoginResponse.status}`
    );
    assert(
      typeof newPasswordLoginBody.token === "string" &&
        newPasswordLoginBody.token,
      "expected token from new-password login"
    );
    setRouteTestToken(newPasswordLoginBody.token);
  }
);

await testAsync(
  "P118 authenticated exact product context is session-bound, room-bound, and bounded",
  async () => {
    hostConfig.writeConfig({ claude_command: "claude" });
    const startedSessions = [];
    const startFixtureSession = async (name) => {
      const response = await fetch(`${routeTestServer.baseURL}/session/start`, {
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
            session_name: name,
          })
        ),
      });
      const body = await response.json();
      assert(
        response.status === 200,
        `expected P118 fixture session start 200, got ${response.status}: ${JSON.stringify(
          body
        )}`
      );
      startedSessions.push(body.session_id);
      return body;
    };
    const readExact = async ({
      sessionId,
      eventId,
      before = 2,
      after = 2,
      token = routeTestToken,
      agentId = "route-agent-a",
      runtimeCapability = false,
    }) => {
      const query = new URLSearchParams({
        session_id: sessionId,
        agent_id: agentId,
        event_id: eventId,
        before: String(before),
        after: String(after),
      });
      const response = await fetch(
        `${routeTestServer.baseURL}/session/messages-around?${query}`,
        {
          headers: token
            ? {
                Authorization: `Bearer ${token}`,
                ...(runtimeCapability
                  ? { "X-Oysterun-Capability-Auth": "runtime" }
                  : {}),
              }
            : {},
        }
      );
      return { response, body: await response.json() };
    };
    const readSearch = async ({
      sessionId,
      searchQuery,
      limit = null,
      nextBatch = null,
      token = routeTestToken,
      agentId = "route-agent-a",
      runtimeCapability = false,
    }) => {
      const query = new URLSearchParams({
        session_id: sessionId,
        agent_id: agentId,
        q: searchQuery,
      });
      if (limit !== null) query.set("limit", String(limit));
      if (nextBatch !== null) query.set("next_batch", nextBatch);
      const response = await fetch(
        `${routeTestServer.baseURL}/session/messages/search?${query}`,
        {
          headers: token
            ? {
                Authorization: `Bearer ${token}`,
                ...(runtimeCapability
                  ? { "X-Oysterun-Capability-Auth": "runtime" }
                  : {}),
              }
            : {},
        }
      );
      return { response, body: await response.json() };
    };

    try {
      const sessionA = await startFixtureSession("P118 context A");
      const bindingA = getRouteCMatrixRoomBinding(sessionA.session_id);
      assert(bindingA, "expected P118 session A Matrix binding");
      const eventIdsA = [];
      for (let index = 0; index < 9; index += 1) {
        eventIdsA.push(
          await writeRouteCMatrixStorageMessage({
            binding: bindingA,
            txnId: `p118-host-context-a-${index}`,
            content: {
              msgtype: "m.text",
              body: `P118 host context A ${index}`,
            },
          })
        );
      }
      const firstSearchPage = await readSearch({
        sessionId: sessionA.session_id,
        searchQuery: "P118 host context A",
        limit: 3,
      });
      assert(
        firstSearchPage.response.status === 200 &&
          firstSearchPage.body.status === "chat_search_results" &&
          firstSearchPage.body.contract === "p133_matrix_search_parity_v1" &&
          firstSearchPage.body.product_endpoint === "/session/messages/search" &&
          firstSearchPage.body.shared_gui_cli_matrix_search_backend === true &&
          firstSearchPage.body.pagination_contract === "opaque_next_batch_v1" &&
          firstSearchPage.body.page.returned === 3 &&
          typeof firstSearchPage.body.next_batch === "string",
        `expected first P133 Matrix search page, got ${JSON.stringify(
          firstSearchPage.body
        )}`
      );
      assert(
        JSON.stringify(
          firstSearchPage.body.results.map((result) => result.event_id)
        ) === JSON.stringify(eventIdsA.slice(6, 9).reverse()),
        `expected newest-first P133 search results, got ${JSON.stringify(
          firstSearchPage.body.results
        )}`
      );
      assert(
        firstSearchPage.body.results.every(
          (result) =>
            result.room_id === bindingA.matrix_room_id &&
            result.category === "message.user" &&
            result.preview.includes("P118 host context A") &&
            result.open_path.includes("focus_event_id=")
        ),
        `expected bounded P133 result projection, got ${JSON.stringify(
          firstSearchPage.body.results
        )}`
      );
      const secondSearchPage = await readSearch({
        sessionId: sessionA.session_id,
        searchQuery: "P118 host context A",
        limit: 3,
        nextBatch: firstSearchPage.body.next_batch,
      });
      assert(
        secondSearchPage.response.status === 200 &&
          JSON.stringify(
            secondSearchPage.body.results.map((result) => result.event_id)
          ) === JSON.stringify(eventIdsA.slice(3, 6).reverse()) &&
          secondSearchPage.body.results.every(
            (result) =>
              !firstSearchPage.body.results.some(
                (firstResult) => firstResult.event_id === result.event_id
              )
          ),
        `expected non-overlapping P133 continuation page, got ${JSON.stringify(
          secondSearchPage.body
        )}`
      );
      const defaultSearchPage = await readSearch({
        sessionId: sessionA.session_id,
        searchQuery: "P118 host context A",
      });
      assert(
        defaultSearchPage.response.status === 200 &&
          defaultSearchPage.body.limit === 20 &&
          defaultSearchPage.body.count === 9 &&
          defaultSearchPage.body.next_batch === null,
        `expected one default-size P133 page, got ${JSON.stringify(
          defaultSearchPage.body
        )}`
      );
      const invalidSearchCursor = await readSearch({
        sessionId: sessionA.session_id,
        searchQuery: "P118 host context A",
        nextBatch: "not-a-routec-checkpoint",
      });
      assert(
        invalidSearchCursor.response.status === 400 &&
          invalidSearchCursor.body.errcode === "M_INVALID_PARAM",
        `expected opaque P133 cursor validation, got ${JSON.stringify(
          invalidSearchCursor.body
        )}`
      );
      const queryIncompatibleSearchCursor = await readSearch({
        sessionId: sessionA.session_id,
        searchQuery: "P118 different query",
        limit: 3,
        nextBatch: firstSearchPage.body.next_batch,
      });
      assert(
        queryIncompatibleSearchCursor.response.status === 400 &&
          queryIncompatibleSearchCursor.body.reason ===
            "matrix_search_cursor_invalid_or_incompatible",
        `expected query-incompatible P133 cursor rejection, got ${JSON.stringify(
          queryIncompatibleSearchCursor.body
        )}`
      );
      const exact = await readExact({
        sessionId: sessionA.session_id,
        eventId: eventIdsA[4],
      });
      assert(
        exact.response.status === 200 &&
          exact.body.status === "chat_messages_around" &&
          exact.body.target_found === true &&
          exact.body.target_message.matrix_event_id === eventIdsA[4] &&
          exact.body.lookup_strategy === "matrix_event_context" &&
          exact.body.direct_event_lookup === true &&
          exact.body.product_endpoint === "/session/messages-around" &&
          exact.body.context_scan.scanned_pages === 0 &&
          exact.body.context_scan.sequential_page_scan_used === false,
        `expected exact P118 product context, got ${JSON.stringify(exact.body)}`
      );
      assert(
        JSON.stringify(
          exact.body.messages.map((message) => message.matrix_event_id)
        ) === JSON.stringify(eventIdsA.slice(2, 7)),
        `expected chronological bounded P118 window, got ${JSON.stringify(
          exact.body.messages.map((message) => message.matrix_event_id)
        )}`
      );

      const runtimeEnv = await waitForCondition(
        "P118 runtime capability env injection",
        () => {
          const rows = readFileSync(fakeProviderEnvLogPath, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line));
          return rows.find(
            (row) => row.env?.OYSTERUN_SESSION_ID === sessionA.session_id
          );
        }
      );
      const runtimeToken = runtimeEnv.env.OYSTERUN_CAPABILITY_TOKEN;
      const runtimeExact = await readExact({
        sessionId: sessionA.session_id,
        eventId: eventIdsA[4],
        token: runtimeToken,
        runtimeCapability: true,
      });
      assert(
        runtimeExact.response.status === 200 &&
          runtimeExact.body.target_event_id === eventIdsA[4] &&
          runtimeExact.body.target_found === true,
        `expected Host-injected runtime capability exact lookup, got ${JSON.stringify(
          runtimeExact.body
        )}`
      );
      const runtimeSearch = await readSearch({
        sessionId: sessionA.session_id,
        searchQuery: "P118 host context A",
        token: runtimeToken,
        runtimeCapability: true,
      });
      assert(
        runtimeSearch.response.status === 200 &&
          runtimeSearch.body.count === 9 &&
          runtimeSearch.body.cross_session_search === false,
        `expected Host-injected runtime capability current-session search, got ${JSON.stringify(
          runtimeSearch.body
        )}`
      );
      const capabilityStore = new MailStore({ configDir: tempConfigDir });
      capabilityStore.initialize();
      const expiredStaleToken = "p118-expired-stale-runtime-token";
      capabilityStore.createCapabilityGrant({
        token: expiredStaleToken,
        grantKind: "live_session",
        actorType: "session",
        actorId: sessionA.session_id,
        recipientUserId: DEFAULT_HOST_APP_USER_ID,
        agentId: "route-agent-a",
        scopes: ["session:read_transcript"],
        expiresAt: "2000-01-01T00:00:00.000Z",
        constraints: {
          session_id: sessionA.session_id,
          grant_source: "p118_expired_stale_negative_control",
        },
      });
      capabilityStore.close();
      const expiredRuntime = await readExact({
        sessionId: sessionA.session_id,
        eventId: eventIdsA[4],
        token: expiredStaleToken,
        runtimeCapability: true,
      });
      assert(
        expiredRuntime.response.status === 403 &&
          expiredRuntime.body.runtime_capability_auth === true &&
          expiredRuntime.body.reason === "stale_live_session_runtime_token",
        `expected expired stale runtime capability to fail before context, got ${JSON.stringify(
          expiredRuntime.body
        )}`
      );

      const sessionB = await startFixtureSession("P118 context B");
      const bindingB = getRouteCMatrixRoomBinding(sessionB.session_id);
      assert(bindingB, "expected P118 session B Matrix binding");
      const eventIdB = await writeRouteCMatrixStorageMessage({
        binding: bindingB,
        txnId: "p118-host-context-b-target",
        content: { msgtype: "m.text", body: "P118 host context B target" },
      });
      const targetIncompatibleSearchCursor = await readSearch({
        sessionId: sessionB.session_id,
        searchQuery: "P118 host context A",
        limit: 3,
        nextBatch: firstSearchPage.body.next_batch,
      });
      assert(
        targetIncompatibleSearchCursor.response.status === 400 &&
          targetIncompatibleSearchCursor.body.reason ===
            "matrix_search_cursor_invalid_or_incompatible",
        `expected target-incompatible P133 cursor rejection, got ${JSON.stringify(
          targetIncompatibleSearchCursor.body
        )}`
      );
      const crossSessionRuntimeSearch = await readSearch({
        sessionId: sessionB.session_id,
        searchQuery: "P118 host context B target",
        token: runtimeToken,
        runtimeCapability: true,
      });
      assert(
        crossSessionRuntimeSearch.response.status === 200 &&
          crossSessionRuntimeSearch.body.count === 1 &&
          crossSessionRuntimeSearch.body.results[0].event_id === eventIdB &&
          crossSessionRuntimeSearch.body.cross_session_search === true,
        `expected Host-injected cross-session Matrix search, got ${JSON.stringify(
          crossSessionRuntimeSearch.body
        )}`
      );
      const wrongRoom = await readExact({
        sessionId: sessionA.session_id,
        eventId: eventIdB,
      });
      const missing = await readExact({
        sessionId: sessionA.session_id,
        eventId: "$p118-host-context-missing",
      });
      assert(
        wrongRoom.response.status === 200 &&
          missing.response.status === 200 &&
          wrongRoom.body.status === "chat_messages_around_not_found" &&
          missing.body.status === "chat_messages_around_not_found" &&
          JSON.stringify(wrongRoom.body.messages) === "[]" &&
          JSON.stringify(missing.body.messages) === "[]",
        "wrong-room and missing events must share the same empty exact not-found surface"
      );
      const invalidRadius = await readExact({
        sessionId: sessionA.session_id,
        eventId: eventIdsA[4],
        before: 26,
      });
      assert(
        invalidRadius.response.status === 400 &&
          invalidRadius.body.reason === "matrix_context_radius_invalid",
        `expected radius validation before lookup, got ${JSON.stringify(
          invalidRadius.body
        )}`
      );
      const unsupported = await readExact({
        sessionId: sessionA.session_id,
        eventId: "local-echo-p118",
      });
      assert(
        unsupported.response.status === 422 &&
          unsupported.body.reason === "unsupported_event_identity" &&
          unsupported.body.bounded_scan_exhausted === false,
        `expected typed unsupported identity, got ${JSON.stringify(
          unsupported.body
        )}`
      );
      const mismatchedAgent = await readExact({
        sessionId: sessionA.session_id,
        eventId: eventIdsA[4],
        agentId: "route-agent-b",
      });
      assert(
        mismatchedAgent.response.status === 403 &&
          mismatchedAgent.body.reason === "target_session_agent_mismatch",
        `expected agent mismatch to fail before context, got ${JSON.stringify(
          mismatchedAgent.body
        )}`
      );
      const unauthenticated = await readExact({
        sessionId: sessionA.session_id,
        eventId: eventIdsA[4],
        token: null,
      });
      assert(
        unauthenticated.response.status === 401,
        `expected missing auth to fail, got ${unauthenticated.response.status}`
      );
    } finally {
      for (const sessionId of startedSessions.reverse()) {
        await fetch(`${routeTestServer.baseURL}/session/stop`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: sessionId }),
        });
      }
    }
  }
);

await finishBoundaryTests();
