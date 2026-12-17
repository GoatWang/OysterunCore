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
  PREVIEW_LINK_BRIDGE_MESSAGE,
  PREVIEW_LINK_BRIDGE_SCRIPT,
} from "./preview-link-bridge.mjs";

import {
  MockChatAdapter,
  OYSTERUN_SEMANTIC_NAMESPACE,
  ROUTEC_TOOL_DETAIL_SCHEMA_VERSION,
  ROUTEC_TOOL_EVENT_DETAIL_PAGE_SIZE_BYTES,
  ROUTEC_TOOL_EVENT_DETAIL_SELECTED_DETAIL_LIMIT_BYTES,
  ROUTEC_TOOL_TRANSFER_PROJECTION_SCHEMA_VERSION,
  SessionManager,
  __dirname,
  assert,
  buildP131LargeToolContent,
  buildWorkspacePolicyContext,
  createDashboardToken,
  createToolEventDetailStore,
  deferRouteCMatrixStorageBatchSideEffect,
  delay,
  fetchDeliverableAsset,
  finishBoundaryTests,
  getRouteCMatrixStorageDeltaPath,
  hasAgentAccess,
  hostConfig,
  hostRuntimeDiagnostics,
  isReadablePathAllowed,
  projectToolEventForClientTransfer,
  readJsonFile,
  resolveAgentRuntimeConfig,
  resolveWorkspacePolicy,
  routeCArtifacts,
  routeDefaultBrowseRoot,
  routeHtmlDir,
  routeTestNowFile,
  routeTestPort,
  routeTestServer,
  routeTestToken,
  runRouteCMatrixStorageWriteBatch,
  setupThrough,
  startHostServerForRouteTests,
  stopHostServerForRouteTests,
  supersededTest,
  tempHomeDir,
  test,
  testAsync,
  waitForCondition,
  withTempConfigDir,
  withTemporaryConfigDir,
  writeAgentSharedConfig,
  writeRouteCMatrixStorageMessage,
} from "./host-boundary-test-support.mjs";

// P455 section 4 step 4: the other part of the former test-host-boundary.mjs.

await setupThrough(0);
test("hasAgentAccess checks agent membership", () => {
  const claims = {
    agent_ids: ["agent-a"],
    agent_perms: { "agent-a": { can_chat: true } },
  };
  assert(
    hasAgentAccess(claims, "agent-a") === true,
    "expected access to agent-a"
  );
  assert(
    hasAgentAccess(claims, "agent-b") === false,
    "expected no access to agent-b"
  );
});

test("product runtime source does not import the test-only MockChatAdapter", () => {
  const productRuntimeSourcePaths = [
    resolve(__dirname, "session-manager.mjs"),
    resolve(__dirname, "server.mjs"),
    resolve(__dirname, "provider-registry.mjs"),
    resolve(__dirname, "agent-config.mjs"),
  ];
  for (const sourcePath of productRuntimeSourcePaths) {
    const source = readFileSync(sourcePath, "utf-8");
    assert(
      !source.includes("MockChatAdapter") &&
        !source.includes("mock-chat-adapter.mjs") &&
        !source.includes("test-only-mock-chat-adapter.mjs"),
      `${sourcePath} must not import the archival MockChatAdapter`
    );
  }
  const archivalSource = readFileSync(
    resolve(__dirname, "adapters/test-only-mock-chat-adapter.mjs"),
    "utf-8"
  );
  assert(
    archivalSource.includes("Test-only archival adapter") &&
      archivalSource.includes("Product SessionManager must not import"),
    "archival MockChatAdapter must remain explicitly test-only"
  );
});

await testAsync(
  "archival test-only Mock adapter emits deterministic event shapes without product registration",
  async () => {
    const adapter = new MockChatAdapter();
    const tempAgentFolder = mkdtempSync(
      join(tmpdir(), "oysterun-mock-adapter-")
    );
    const session = adapter.startSession({
      sessionId: "mock-session-1",
      cwd: tempAgentFolder,
      agentId: "mock-agent",
      model: "telegram-stable-mock",
      reasoningEffort: "high",
      permissionMode: "plan",
    });
    const runtimeEvents = [];
    session.on("event", (event) => {
      if (event.type !== "session.ready") {
        runtimeEvents.push(event);
      }
    });

    await waitForCondition("mock session ready", () =>
      session._ready ? true : null
    );
    adapter.sendMessage(session, {
      rawText: "/media",
      text: "/media",
      slashCommandName: "media",
    });

    const completedEvents = await waitForCondition(
      "mock turn completion",
      () => {
        return runtimeEvents.some((event) => event.type === "turn.completed")
          ? runtimeEvents.slice()
          : null;
      }
    );

    assert(
      completedEvents[0]?.type === "session.notice",
      `expected turn.started notice first, got ${completedEvents[0]?.type}`
    );
    assert(
      completedEvents[0]?.subtype === "turn.started",
      `expected turn.started subtype, got ${completedEvents[0]?.subtype}`
    );
    assert(
      completedEvents[1]?.type === "message.thinking",
      `expected thinking event second, got ${completedEvents[1]?.type}`
    );
    assert(
      completedEvents[2]?.type === "message.assistant",
      `expected assistant event third, got ${completedEvents[2]?.type}`
    );
    assert(
      completedEvents[3]?.type === "turn.completed",
      `expected turn.completed fourth, got ${completedEvents[3]?.type}`
    );
    assert(
      completedEvents[2]?.text === "MOCK_MEDIA_ROW_READY",
      `unexpected assistant text: ${completedEvents[2]?.text}`
    );
    assert(
      Array.isArray(completedEvents[2]?.media),
      "expected mock assistant media array"
    );
    assert(
      completedEvents[2].media.length === 1,
      `expected 1 mock media item, got ${completedEvents[2].media.length}`
    );
    assert(
      completedEvents[2].media[0].mime_type === "image/png",
      `unexpected mock media mime_type: ${completedEvents[2].media[0].mime_type}`
    );
    assert(
      typeof completedEvents[2].media[0].resource_ref === "string" &&
        completedEvents[2].media[0].resource_ref.length > 0,
      "expected mock media resource_ref"
    );

    adapter.stopSession(session);
    rmSync(tempAgentFolder, { recursive: true, force: true });
  }
);

await setupThrough(1);
test("P99 Host runtime metadata is Host-written and reports stale pid/origin as report-only", () => {
  withTemporaryConfigDir("oysterun-p99-runtime-", (configDir) => {
    const missingStatus =
      hostRuntimeDiagnostics.readHostRuntimeMetadataStatus(configDir);
    assert(
      missingStatus.status === "unavailable" &&
        missingStatus.missing === true &&
        missingStatus.metadata === undefined &&
        /Host runtime metadata file is missing/.test(missingStatus.error),
      `missing runtime metadata must be unavailable, got ${JSON.stringify(
        missingStatus
      )}`
    );
    const result = hostRuntimeDiagnostics.writeHostRuntimeMetadata({
      startedAt: "2026-06-11T00:00:00.000Z",
      port: 2322,
      repoRoot: "/tmp/oysterun-p99-repo",
      hostDir: "/tmp/oysterun-p99-repo/host-service",
      stackName: "test_w6",
      launchLabel: "test_w6",
      connectionMode: "direct",
      directHostUrl: "http://localhost:2322",
    });
    assert(
      result.path === join(configDir, "run", "host-runtime.json"),
      `unexpected runtime metadata path ${result.path}`
    );
    const saved = JSON.parse(readFileSync(result.path, "utf8"));
    assert(
      saved.pid === process.pid &&
        saved.port === 2322 &&
        saved.script_pid_origin_files_report_only === true &&
        saved.stale_script_pid_origin_cleanup_performed === false,
      "runtime metadata must include pid/port and report-only stale pid/origin flags"
    );
    const availableStatus =
      hostRuntimeDiagnostics.readHostRuntimeMetadataStatus(configDir);
    assert(
      availableStatus.status === "available" &&
        availableStatus.metadata?.pid === process.pid &&
        availableStatus.script_pid_origin_artifacts
          ?.cleanup_or_rewrite_performed === false,
      `written runtime metadata must be available, got ${JSON.stringify(
        availableStatus
      )}`
    );
    const stackConfigDir = join(
      configDir,
      ".oysterun-stacks",
      "test_w6",
      "host"
    );
    assert(
      hostRuntimeDiagnostics.getHostRuntimeMetadataPath(stackConfigDir) ===
        join(configDir, ".oysterun-stacks", "test_w6", "run", "host-runtime.json"),
      "stack Host config runtime metadata must live in the stack run directory"
    );
  });
});

test("P99 source contract covers atomic stores, bounded request errors, optional artifacts, and docs", () => {
  const source = {
    config: readFileSync(join(__dirname, "config.mjs"), "utf8"),
    matrixBinding: readFileSync(join(__dirname, "matrix-room-binding.mjs"), "utf8"),
    apnsDevices: readFileSync(join(__dirname, "apns-device-store.mjs"), "utf8"),
    sessionNotifications: readFileSync(
      join(__dirname, "session-notification-settings-store.mjs"),
      "utf8"
    ),
    routeCArtifacts: readFileSync(join(__dirname, "routec-artifacts.mjs"), "utf8"),
    hostRuntimeDiagnostics: readFileSync(
      join(__dirname, "host-runtime-diagnostics.mjs"),
      "utf8"
    ),
    matrixFacade: readFileSync(join(__dirname, "matrix-facade.mjs"), "utf8"),
    server: readFileSync(join(__dirname, "server.mjs"), "utf8"),
    docs: readFileSync(
      join(__dirname, "..", "docs", "routec", "host_runtime_error_boundary.md"),
      "utf8"
    ),
  };

  assert(
    source.config.includes("parseRequiredConfigJson") &&
      source.config.includes("writeAtomicTextFile") &&
      !source.config.includes("writeFileSync"),
    "Host config must fail visibly and use atomic text writes without direct writeFileSync"
  );
  for (const [label, body] of Object.entries({
    matrixBinding: source.matrixBinding,
    apnsDevices: source.apnsDevices,
    sessionNotifications: source.sessionNotifications,
  })) {
    assert(
      body.includes("writeAtomicJsonFile"),
      `${label} must persist through the atomic JSON helper`
    );
  }
  assert(
    source.routeCArtifacts.includes("safelyRunOptionalRouteCArtifact") &&
      source.routeCArtifacts.includes("optional_routec_artifact_failure") &&
      source.routeCArtifacts.includes("product_request_continues"),
    "optional Route C artifact failures must be isolated as diagnostics"
  );
  assert(
    source.matrixFacade.includes("respondRouteCMatrixFacadeInternalError") &&
      source.matrixFacade.includes("M_UNKNOWN") &&
      source.matrixFacade.includes("X-Oysterun-Matrix-Facade-Internal-Error") &&
      source.matrixFacade.includes("safelyRunOptionalRouteCArtifact"),
    "Matrix facade must expose a bounded internal-error boundary and optional artifact isolation"
  );
  assert(
    source.server.includes("await routeCMatrixFacade.handleMatrixRequest") &&
      source.server.includes("host_http_request_exception") &&
      source.server.includes("writeHostRuntimeMetadata") &&
      source.server.includes("readHostRuntimeMetadataStatus") &&
      source.server.includes("buildHostRuntimeMetadataStatus") &&
      source.server.includes("uncaughtException") &&
      source.server.includes("unhandledRejection") &&
      source.hostRuntimeDiagnostics.includes(
        "cleanup_or_rewrite_performed: false"
      ),
    "Host server must await Matrix facade requests, write metadata, report stale pid/origin only, and install fatal diagnostics"
  );
  assert(
    // The Owner rewrote host_runtime_error_boundary.md into a recovery guide (d21717742);
    // it covers invalid settings, retrying a failed action, runtime status and service logs.
    source.docs.includes("## Fix Invalid Settings") &&
      source.docs.includes("## Retry A Failed Host Action") &&
      source.docs.includes("## Check Host Runtime Status") &&
      source.docs.includes("## Use Service Logs When The Page Will Not Open") &&
      source.docs.includes("It should not expose passwords, tokens, cookies, or private capability links."),
    "P99 docs must cover the accepted runtime hardening contract"
  );
});

await setupThrough(3);
test("P218 Cloud backend stage stays debug-only and is encoded as a query parameter", () => {
  withTempConfigDir(() => {
    assert(
      hostConfig.resolveCloudBackendStage() === "prod",
      "missing config.debug.json must default Cloud backend stage to prod"
    );
    assert(
      hostConfig.buildCloudApiUrl(
        "https://api.oysterun.com",
        "/api/device/register"
      ) === "https://api.oysterun.com/api/device/register",
      "prod Cloud stage must not add a query parameter"
    );
    hostConfig.writeConfig({ debug_cloud_backend_stage: "beta" });
    const savedConfig = readJsonFile(hostConfig.getConfigPath());
    const savedDebugConfig = readJsonFile(hostConfig.getDebugConfigPath());
    assert(
      !Object.prototype.hasOwnProperty.call(
        savedConfig,
        "debug_cloud_backend_stage"
      ),
      "Cloud backend stage must not persist in config.json"
    );
    assert(
      savedDebugConfig.debug_cloud_backend_stage === "beta",
      "Cloud backend stage must persist in config.debug.json"
    );
    assert(
      hostConfig.resolveCloudBackendStage() === "beta",
      "debug Cloud backend stage must be visible in runtime config"
    );
    assert(
      hostConfig.buildCloudApiUrl(
        "https://api.oysterun.com",
        "/api/notifications/candidates",
        "dev"
      ) ===
        "https://api.oysterun.com/api/notifications/candidates?oysterun_stage=dev",
      "non-prod Cloud stage must be encoded as oysterun_stage query"
    );
    assert(
      hostConfig.normalizeCloudBackendStage("unexpected") === "prod",
      "invalid Cloud stage must normalize to prod"
    );
  });
});

await setupThrough(15);
test("P53 workspace policy mode is not scaffolded, resolved, or serialized as product truth", () => {
  const initialConfig = hostConfig.buildInitialSharedAgentConfig();
  assert(
    initialConfig.workspace_policy?.root === ".",
    "expected scaffolded workspace root to be preserved"
  );
  assert(
    !Object.prototype.hasOwnProperty.call(
      initialConfig.workspace_policy || {},
      "mode"
    ),
    "new shared agent config must not scaffold workspace_policy.mode"
  );
  assert(
    JSON.stringify(initialConfig.permissions?.allowed_paths || []) ===
      JSON.stringify(hostConfig.getDefaultSharedAllowedPaths()),
    "new shared agent config must preserve shared allowed_paths"
  );

  const tempLegacyModeDir = mkdtempSync(
    join(tmpdir(), "oysterun-p53-legacy-mode-")
  );
  writeAgentSharedConfig(tempLegacyModeDir, {
    interface: {
      type: "coding",
      provider: "codex",
      sandbox_mode: "workspace-write",
    },
    workspace_policy: {
      root: ".",
      mode: "project-only",
    },
    permissions: {
      allowed_paths: ["."],
    },
  });
  const sharedConfig = JSON.parse(
    readFileSync(
      join(tempLegacyModeDir, ".oysterun", "config.json"),
      "utf-8"
    )
  );
  const workspacePolicy = resolveWorkspacePolicy(
    tempLegacyModeDir,
    sharedConfig
  );
  assert(
    !Object.prototype.hasOwnProperty.call(workspacePolicy, "mode"),
    "resolved workspace policy must ignore legacy workspace_policy.mode"
  );
  assert(
    workspacePolicy.root === realpathSync(tempLegacyModeDir),
    "resolved workspace policy must preserve the real workspace root"
  );
  assert(
    workspacePolicy.allowedPaths.some(
      (entry) => entry.path === realpathSync(tempLegacyModeDir)
    ),
    "resolved workspace policy must preserve allowed_paths"
  );
  const resolved = resolveAgentRuntimeConfig(tempLegacyModeDir);
  assert(
    !Object.prototype.hasOwnProperty.call(
      resolved.runtime.workspacePolicy,
      "mode"
    ),
    "runtime workspace policy must not expose legacy mode"
  );
  assert(
    resolved.runtime.sandboxMode === "danger-full-access",
    "legacy workspace_policy.mode must not override the fixed Codex sandbox"
  );

  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const serializerMatch = serverSource.match(
    /function serializeWorkspacePolicy\(workspacePolicy\) \{[\s\S]*?\n\}/
  );
  assert(serializerMatch, "expected serializeWorkspacePolicy source");
  const serializerSource = serializerMatch[0];
  assert(
    !serializerSource.includes("mode: workspacePolicy.mode"),
    "serializeWorkspacePolicy must not serialize workspace_policy.mode"
  );
  assert(
    serializerSource.includes("root: workspacePolicy.root") &&
      serializerSource.includes("allowed_paths:") &&
      serializerSource.includes("allowed_path_entries:"),
    "serializeWorkspacePolicy must preserve root and allowed paths"
  );
});

await setupThrough(19);
test("workspace policy resolves symlink escapes against real paths", () => {
  const workspaceRoot = mkdtempSync(
    join(tmpdir(), "oysterun-policy-symlink-root-")
  );
  const outsideRoot = mkdtempSync(
    join(tmpdir(), "oysterun-policy-symlink-outside-")
  );
  const secretFile = join(outsideRoot, "secret.txt");
  const symlinkPath = join(workspaceRoot, "linked-outside");
  writeFileSync(secretFile, "top secret");
  symlinkSync(outsideRoot, symlinkPath);

  const context = buildWorkspacePolicyContext({
    workspacePolicy: {
      mode: "allowlist",
      root: workspaceRoot,
      allowedPaths: [{ raw: ".", path: realpathSync(workspaceRoot) }],
    },
  });

  assert(
    !isReadablePathAllowed(context, join(symlinkPath, "secret.txt")),
    "expected symlink escape to be rejected"
  );

  rmSync(workspaceRoot, { recursive: true, force: true });
  rmSync(outsideRoot, { recursive: true, force: true });
});

await setupThrough(26);
test("P39F guarded cleanup source exposes dry-run targets with hard 9902 exclusions only", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  const storeSource = readFileSync(
    join(__dirname, "transcript-store.mjs"),
    "utf8"
  );
  assert(
    !serverSource.includes('path === "/admin/transcript-cleanup/status"') &&
      !serverSource.includes("/admin/transcript-cleanup/execute") &&
      !serverSource.includes("/admin/transcript-cleanup/run"),
    "P112 must not expose transcript cleanup status or execution routes"
  );
  for (const marker of [
    'const P39F_DO_NOT_CLEAN_STACK_NAME = "staging"',
    "const P39F_DO_NOT_CLEAN_PORT = 9902",
    "current live 9902 Host is staging stack",
    "buildP39FGuardState",
    "do_not_clean_staging_host_config_dir",
    "do_not_clean_staging_host_db_path",
    "active_9902_config_port",
    "active_9902_origin_match",
    "legacy_default_transcripts_db",
    "P39F_OWNER_APPROVED_STACK_DB_TARGETS",
    "test_w6",
    "owner_unapproved_db_path",
    "owner_excluded_without_separate_approval",
    "owner_approved_db_target_list",
    "owner_excluded_db_target_list",
    "expected_legacy_tables",
    "backup_or_quarantine_db_path_excluded",
    "matrix_db_path_excluded",
    "buildP39FGuardedDryRunTargets",
    "dry_run_target_list",
    "mutation_enabled: false",
    "mutation_performed: false",
    "cleanup_execution: false",
    "destructive_cleanup_ready_for_runtime_proof: false",
    "dry_run_target_list_required_before_mutation: true",
    "uploads_media_files",
    "non_chat_host_tables",
    "host_capability_grants",
    "session_name_counters",
  ]) {
    assert(storeSource.includes(marker), `P39F guard missing ${marker}`);
  }
  assert(
    !storeSource.includes("non_primary_host_db_path"),
    "P39F guard must not reject Owner-approved transcripts.db by basename"
  );
  const p39fGuardStart = storeSource.indexOf("function buildP39FGuardState");
  const p39fGuardEnd = storeSource.indexOf(
    "function buildTranscriptCleanupBlockedStatus",
    p39fGuardStart
  );
  assert(
    p39fGuardStart >= 0 && p39fGuardEnd > p39fGuardStart,
    "expected bounded P39F guard source slice"
  );
  const p39fGuardSource = storeSource.slice(p39fGuardStart, p39fGuardEnd);
  assert(
    !p39fGuardSource.includes("DELETE FROM chat_") &&
      !p39fGuardSource.includes("DROP TABLE chat_") &&
      !p39fGuardSource.includes("VACUUM"),
    "P39F source step must not add destructive transcript SQL"
  );
});

await setupThrough(27);
await testAsync(
  "P316 route boundary test server env strips explicit forbidden stack identity",
  async () => {
    const guardedServer = await startHostServerForRouteTests(
      39000 + Math.floor(Math.random() * 1000),
      {
        OYSTERUN_TEST_NOW_FILE: routeTestNowFile,
        OYSTERUN_ROUTEC_STACK_NAME: "production",
      }
    );
    try {
      const guardedToken = await createDashboardToken(guardedServer.baseURL);
      const response = await fetch(`${guardedServer.baseURL}/dev/restart-host`, {
        method: "POST",
        headers: { Authorization: `Bearer ${guardedToken}` },
      });
      const body = await response.json();
      assert(
        response.status === 409,
        `expected boundary test restart guard 409, got ${response.status}: ${JSON.stringify(
          body
        )}`
      );
      assert(
        body.error ===
          "Host restart is unavailable because the active stack name is not known.",
        `explicit forbidden stack env must be stripped before restart guard, got ${body.error}`
      );
      assert(
        !guardedServer.logs.join("").includes("restart_oysterun.sh"),
        "boundary test restart guard must not invoke restart_oysterun.sh"
      );
    } finally {
      await stopHostServerForRouteTests(guardedServer);
    }
  }
);

await testAsync(
  "dev/fs route rejects traversal outside the declared root",
  async () => {
    const response = await fetch(
      `${routeTestServer.baseURL}/dev/fs/${encodeURIComponent(
        routeHtmlDir
      )}/..%2Fnotes.txt`,
      { headers: { Authorization: `Bearer ${routeTestToken}` } }
    );
    const body = await response.json();
    assert(response.status === 400, `expected 400, got ${response.status}`);
    assert(
      body.error === "Preview asset is outside the allowed root",
      `unexpected traversal error: ${body.error}`
    );
  }
);

// P688: an HTML preview asks for the click bridge; nothing else changes.
await testAsync(
  "dev/fs appends the preview link bridge only to HTML with oysterun_preview=links",
  async () => {
    const read = async (name, query = "") => {
      const response = await fetch(
        `${routeTestServer.baseURL}/dev/fs/${encodeURIComponent(routeHtmlDir)}/${name}${query}`,
        { headers: { Authorization: `Bearer ${routeTestToken}` } }
      );
      assert(response.status === 200, `expected 200 for ${name}${query}, got ${response.status}`);
      return {
        text: await response.text(),
        contentType: response.headers.get("content-type"),
        cacheControl: response.headers.get("cache-control"),
      };
    };
    const plain = await read("index.html");
    const bridged = await read("index.html", "?oysterun_preview=links");
    assert(
      bridged.text === `${plain.text}${PREVIEW_LINK_BRIDGE_SCRIPT}`,
      "the bridge is appended after the unchanged HTML"
    );
    assert(!plain.text.includes(PREVIEW_LINK_BRIDGE_MESSAGE), "no bridge without the parameter");
    assert(
      bridged.contentType === plain.contentType && bridged.cacheControl === plain.cacheControl,
      `headers unchanged: ${JSON.stringify([plain, bridged].map((r) => [r.contentType, r.cacheControl]))}`
    );
    const css = await read("style.css");
    const cssBridged = await read("style.css", "?oysterun_preview=links");
    assert(cssBridged.text === css.text, "a non-HTML file is never changed");
    const other = await read("index.html", "?oysterun_preview=other");
    assert(other.text === plain.text, "only the exact parameter value adds the bridge");
  }
);

await testAsync(
  "deliverables route is not a product website route",
  async () => {
    const response = await fetchDeliverableAsset(routeTestServer.baseURL, {
      agentId: "route-agent-b",
    });
    assert(response.status === 404, `expected 404, got ${response.status}`);
    assert(
      response.text === "Website route removed; use /sites/<agent_id>/",
      `unexpected removed route body: ${response.text}`
    );
    assert(
      !response.text.includes("Public Site"),
      "removed deliverables route must not serve website HTML"
    );
  }
);

await testAsync(
  "deliverables route does not redirect bare directory paths",
  async () => {
    const response = await fetch(
      `${routeTestServer.baseURL}/deliverables/route-agent-b`,
      {
        redirect: "manual",
      }
    );
    assert(response.status === 404, `expected 404, got ${response.status}`);
    assert(
      response.headers.get("location") === null,
      `unexpected location ${response.headers.get("location")}`
    );
  }
);

await setupThrough(29);
await testAsync(
  "dev/folders/create makes a real subfolder inside the requested parent path",
  async () => {
    hostConfig.writeConfig({
      default_browse_path: routeDefaultBrowseRoot,
      show_hidden_files: true,
    });
    const parentPath = join(routeDefaultBrowseRoot, "folder-a");
    const folderName = "created-via-api";
    const response = await fetch(
      `${routeTestServer.baseURL}/dev/folders/create`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          parent_path: parentPath,
          folder_name: folderName,
        }),
      }
    );
    const body = await response.json();
    const expectedParentPath = realpathSync(parentPath);
    const expectedCreatedPath = realpathSync(join(parentPath, folderName));
    assert(
      response.status === 201,
      `expected 201, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      body.parent_path === expectedParentPath,
      `expected parent ${expectedParentPath}, got ${body.parent_path}`
    );
    assert(
      body.folder_name === folderName,
      `expected folder name ${folderName}, got ${body.folder_name}`
    );
    assert(
      body.created_path === expectedCreatedPath,
      `expected created path ${expectedCreatedPath}, got ${body.created_path}`
    );

    const listResponse = await fetch(
      `${routeTestServer.baseURL}/dev/folders?path=${encodeURIComponent(
        parentPath
      )}&limit=20`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const listBody = await listResponse.json();
    assert(
      listResponse.status === 200,
      `expected 200, got ${listResponse.status}: ${JSON.stringify(listBody)}`
    );
    assert(
      listBody.entries.some(
        (entry) => entry.name === folderName && entry.kind === "directory"
      ),
      `expected ${folderName} to appear in browse results`
    );
  }
);

await testAsync(
  "dev/folders/create rejects duplicate folder names clearly",
  async () => {
    hostConfig.writeConfig({
      default_browse_path: routeDefaultBrowseRoot,
      show_hidden_files: true,
    });
    const response = await fetch(
      `${routeTestServer.baseURL}/dev/folders/create`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          parent_path: routeDefaultBrowseRoot,
          folder_name: "folder-a",
        }),
      }
    );
    const body = await response.json();
    assert(
      response.status === 409,
      `expected 409, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      body.error === "Folder already exists: folder-a",
      `unexpected error: ${body.error}`
    );
    assert(
      body.code === "folder_already_exists",
      `unexpected error code: ${body.code}`
    );
  }
);

await testAsync(
  "dev/folders/create rejects multi-segment folder names",
  async () => {
    hostConfig.writeConfig({
      default_browse_path: routeDefaultBrowseRoot,
      show_hidden_files: true,
    });
    const response = await fetch(
      `${routeTestServer.baseURL}/dev/folders/create`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          parent_path: routeDefaultBrowseRoot,
          folder_name: "nested/path",
        }),
      }
    );
    const body = await response.json();
    assert(
      response.status === 400,
      `expected 400, got ${response.status}: ${JSON.stringify(body)}`
    );
    assert(
      body.error === "Folder name must be a single path segment",
      `unexpected error: ${body.error}`
    );
  }
);

await testAsync(
  "dev/folders timeout returns a bounded error and the host stays healthy",
  async () => {
    const hangingWorkerPath = join(
      tempHomeDir,
      "folder-browser-hang-worker.mjs"
    );
    writeFileSync(hangingWorkerPath, "setInterval(() => {}, 1000);\n");
    chmodSync(hangingWorkerPath, 0o755);
    const protectedFolder = "/Users/tester/Downloads";
    const timeoutServer = await startHostServerForRouteTests(
      routeTestPort + 1,
      {
        OYSTERUN_FOLDER_BROWSER_WORKER: hangingWorkerPath,
        OYSTERUN_FOLDER_BROWSE_TIMEOUT_MS: "200",
      }
    );
    try {
      const timeoutToken = await createDashboardToken(timeoutServer.baseURL);
      const response = await fetch(
        `${timeoutServer.baseURL}/dev/folders?path=${encodeURIComponent(
          protectedFolder
        )}&limit=20`,
        {
          headers: {
            Authorization: `Bearer ${timeoutToken}`,
          },
        }
      );
      const body = await response.json();
      if (process.platform === "darwin") {
        assert(
          response.status === 504,
          `expected 504, got ${response.status}: ${JSON.stringify(body)}`
        );
        assert(
          body.code === "folder_browse_timeout",
          `unexpected error code: ${body.code}`
        );
        assert(
          body.path === protectedFolder,
          `expected protected folder path, got ${body.path}`
        );
        assert(
          body.reason === "timeout",
          `expected timeout reason, got ${body.reason}`
        );
        assert(body.suggested_permission === undefined, "a timeout must not claim a permission cause");
        assert(body.settings_uri === undefined, "a timeout must not offer macOS permission settings");
        assert(body.error === "Folder read timed out. Try again.", `unexpected timeout error: ${body.error}`);
      } else {
        assert(
          response.status === 500,
          `expected 500, got ${response.status}: ${JSON.stringify(body)}`
        );
        assert(
          body.error === "Folder read timed out after 200ms",
          `unexpected timeout error: ${body.error}`
        );
      }

      const healthResponse = await fetch(`${timeoutServer.baseURL}/health`);
      const healthBody = await healthResponse.json();
      assert(
        healthResponse.status === 200,
        `expected healthy server after timeout, got ${healthResponse.status}`
      );
      assert(
        healthBody.status === "ok",
        `expected health ok, got ${JSON.stringify(healthBody)}`
      );
    } finally {
      await stopHostServerForRouteTests(timeoutServer);
    }
  }
);

await testAsync(
  "dev/folders normalizes macOS worker EPERM into folder access guidance",
  async () => {
    const deniedWorkerPath = join(
      tempHomeDir,
      "folder-browser-eperm-worker.mjs"
    );
    writeFileSync(
      deniedWorkerPath,
      [
        "process.stdout.write(JSON.stringify({",
        "  ok: false,",
        "  error: { message: 'operation not permitted', code: 'EPERM' }",
        "}));",
        "process.exitCode = 1;",
        "",
      ].join("\n")
    );
    chmodSync(deniedWorkerPath, 0o755);
    const protectedFolder = "/Users/tester/Documents";
    const deniedServer = await startHostServerForRouteTests(routeTestPort + 3, {
      OYSTERUN_FOLDER_BROWSER_WORKER: deniedWorkerPath,
      OYSTERUN_FOLDER_BROWSE_TIMEOUT_MS: "200",
    });
    try {
      const deniedToken = await createDashboardToken(deniedServer.baseURL);
      const response = await fetch(
        `${deniedServer.baseURL}/dev/folders?path=${encodeURIComponent(
          protectedFolder
        )}&limit=20`,
        {
          headers: {
            Authorization: `Bearer ${deniedToken}`,
          },
        }
      );
      const body = await response.json();
      if (process.platform === "darwin") {
        assert(
          response.status === 403,
          `expected 403, got ${response.status}: ${JSON.stringify(body)}`
        );
        assert(
          body.code === "folder_access_denied",
          `unexpected error code: ${body.code}`
        );
        assert(
          body.reason === "eperm",
          `expected eperm reason, got ${body.reason}`
        );
        assert(
          body.suggested_permission === "node_folder_access",
          `unexpected suggested permission: ${body.suggested_permission}`
        );
        assert(
          body.path === protectedFolder,
          `expected protected folder path, got ${body.path}`
        );
      } else {
        assert(
          response.status === 400,
          `expected 400, got ${response.status}: ${JSON.stringify(body)}`
        );
        assert(
          body.error === "operation not permitted",
          `unexpected non-macOS worker error: ${body.error}`
        );
      }
    } finally {
      await stopHostServerForRouteTests(deniedServer);
    }
  }
);

if (false) test("P154 historical fresh timeline-set focus contract", () => {
  const hostClientSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"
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
  const pinnedFocusDoc = readFileSync(
    join(__dirname, "..", "docs/routec/pinned_message_focus.md"),
    "utf-8"
  );

  assert(
    hostClientSource.includes("OYSTERUN_ROUTE_C_ACTIVE_ROOM_TIMELINE_FOCUS_EVENT") &&
      hostClientSource.includes("requestOysterunActiveRoomTimelineFocus") &&
      hostClientSource.includes("subscribeOysterunActiveRoomTimelineFocus") &&
      hostClientSource.includes("samePageFocusCommand: true") &&
      hostClientSource.includes("primaryFocusLoader: 'RoomTimeline.handleOpenEvent/loadEventTimeline'") &&
      hostClientSource.includes("appStaticShellReloadAllowed: false") &&
      hostClientSource.includes("genericHomeRouteAllowed: false") &&
      hostClientSource.includes("domOnlyFocusAllowed: false") &&
      hostClientSource.includes("jumpToBottomAllowed: false") &&
      roomTimelineSource.includes("forceRouteCMatrixContextFocus: boolean") &&
      roomTimelineSource.includes("new EventTimelineSet(room, { timelineSupport: true }, mx)") &&
      roomTimelineSource.includes("mx.getEventTimeline(timelineSet, eventId)") &&
      roomTimelineSource.includes("subscribeOysterunActiveRoomTimelineFocus(room.roomId") &&
      roomTimelineSource.includes("void handleOpenEvent(evtId)") &&
      roomTimelineSource.includes("routeCChatShell") &&
      roomTimelineSource.includes("followingLatestIntentRef.current = false") &&
      roomTimelineSource.includes("backgroundBottomSettlePendingRef.current = false") &&
      roomTimelineSource.includes("setAtBottom(false)") &&
      pinnedFocusDoc.includes("active RoomTimeline focus command") &&
      pinnedFocusDoc.includes("same Host session and Matrix room") &&
      pinnedFocusDoc.includes(
        "GET /_matrix/client/v3/rooms/:roomId/context/:eventId"
      ) &&
      pinnedFocusDoc.includes(
        "/messages?limit=80&dir=b&from=<target checkpoint>"
      ),
    "P154 clean focus must prefer active RoomTimeline focus, force Matrix /context loads, and prevent bottom-follow from hiding the focused target"
  );
});

supersededTest("P30 chat bottom autoscroll follows own sends and settled live content only when pinned", "P017");

if (false) test("P30 historical Route C bottom-follow contract", () => {
  const roomTimelineSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"
    ),
    "utf-8"
  );

  assert(
    roomTimelineSource.includes("OYSTERUN_ROUTE_C_BOTTOM_ANCHOR_ROOT_MARGIN = '100px'") &&
      roomTimelineSource.includes("OYSTERUN_ROUTE_C_NEAR_BOTTOM_THRESHOLD_PX = 160") &&
      roomTimelineSource.includes(
        "rootMargin: OYSTERUN_ROUTE_C_BOTTOM_ANCHOR_ROOT_MARGIN"
      ) &&
      roomTimelineSource.includes("getDistanceFromScrollBottom") &&
      roomTimelineSource.includes("isScrollAtOrNearBottom") &&
      roomTimelineSource.includes(
        "getDistanceFromScrollBottom(scrollElement) <= OYSTERUN_ROUTE_C_NEAR_BOTTOM_THRESHOLD_PX"
      ) &&
      roomTimelineSource.includes("const shouldFollowBottom =") &&
      roomTimelineSource.includes("isTimelineAtOrNearBottom()"),
    "P30 bottom follow must use Cinny's source-searchable 100px anchor plus a source-searchable 160px near-bottom threshold"
  );
  assert(
      roomTimelineSource.includes("const sentByCurrentUser = mEvt.getSender() === mx.getUserId()") &&
      roomTimelineSource.includes("isTimelineAtOrNearBottom()") &&
      roomTimelineSource.includes("if (sentByCurrentUser && !atLiveEndRef.current)") &&
      roomTimelineSource.includes(
        "setTimeline(getInitialTimeline(room, routeCDisplayTimelineBuildOptions))"
      ),
    "P30 send path must move to the live bottom even when the user was not already at the bottom"
  );
  assert(
    roomTimelineSource.includes("scrollContentRef") &&
      roomTimelineSource.includes("programmaticScrollUntilRef") &&
      roomTimelineSource.includes("getResizeObserverEntry(scrollContentElement, entries)") &&
      roomTimelineSource.includes("scrollToTimelineBottom('instant')") &&
      roomTimelineSource.includes("shouldFollowTimelineBottom()") &&
      roomTimelineSource.includes("handleTimelineScroll") &&
      roomTimelineSource.includes("initialBottomSettleUntilRef.current = 0"),
    "P30 incoming content must stay pinned through timeline resize while preserving older-message reading position"
  );
  const jumpToLatestHandlerIndex = roomTimelineSource.indexOf("const handleJumpToLatest = () =>");
  const jumpToLatestBottomRefIndex = roomTimelineSource.indexOf(
    "atBottomRef.current = true",
    jumpToLatestHandlerIndex
  );
  const jumpToLatestSetBottomIndex = roomTimelineSource.indexOf(
    "setAtBottom(true)",
    jumpToLatestHandlerIndex
  );
  const jumpToLatestRouteCleanupIndex = roomTimelineSource.indexOf(
    "const routeCChatPath = routeCChatShell ? getOysterunHostSessionChatPath() : undefined"
  );
  const jumpToLatestTimelineResetIndex = roomTimelineSource.indexOf(
    "setTimeline(getInitialTimeline(room, routeCDisplayTimelineBuildOptions))",
    jumpToLatestHandlerIndex
  );
  const jumpToLatestBottomSettleIndex = roomTimelineSource.indexOf(
    "startInitialBottomSettle()",
    jumpToLatestHandlerIndex
  );
  const jumpToLatestSmoothIndex = roomTimelineSource.indexOf(
    "scrollToBottomRef.current.smooth = false",
    jumpToLatestHandlerIndex
  );
  assert(
    jumpToLatestHandlerIndex !== -1 &&
      jumpToLatestBottomRefIndex > jumpToLatestHandlerIndex &&
      jumpToLatestSetBottomIndex > jumpToLatestBottomRefIndex &&
      jumpToLatestSetBottomIndex < jumpToLatestRouteCleanupIndex &&
      jumpToLatestSetBottomIndex < jumpToLatestTimelineResetIndex &&
      jumpToLatestSetBottomIndex < jumpToLatestBottomSettleIndex &&
      jumpToLatestBottomSettleIndex < jumpToLatestSmoothIndex,
    "P30/P49 jump-to-latest must synchronously hide the control before route/timeline reset while reusing the bottom pinning path"
  );
});

await setupThrough(30);
supersededTest("P177 live bottom display range alignment avoids raw live-arrive range increments", "P017");

if (false) test("P177 historical display-range contract", () => {
  const roomTimelineSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"
    ),
    "utf-8"
  );
  const liveBottomDoc = readFileSync(
    join(__dirname, "..", "docs/routec/live_bottom_display_range_alignment.md"),
    "utf-8"
  );
  const displayPaginationDoc = readFileSync(
    join(__dirname, "..", "docs/routec/dev/timeline_display_pagination_model.md"),
    "utf-8"
  );
  const packageSource = readFileSync(
    join(__dirname, "..", "tool_scripts/package_oysterun_npm.mjs"),
    "utf-8"
  );

  assert(
    roomTimelineSource.includes("function getRouteCLiveTailDisplayRange") &&
      roomTimelineSource.includes("previousDisplayCount") &&
      roomTimelineSource.includes("nextDisplayCount") &&
      roomTimelineSource.includes("normalizeRouteCDisplayRange(") &&
      roomTimelineSource.includes("rangeSize") &&
      roomTimelineSource.includes(
        "displayTimelineBuildOptions?: RouteCDisplayTimelineBuildOptions"
      ) &&
      roomTimelineSource.includes(
        "buildRouteCDisplayModelForPagination(linkedTimelines, displayTimelineBuildOptions).items.length"
      ) &&
      !roomTimelineSource.includes("ct.range.start + 1") &&
      !roomTimelineSource.includes("ct.range.end + 1"),
    "P177 live-arrive range updates must tail-align by display model length instead of raw +1 event deltas"
  );

  assert(
    roomTimelineSource.includes("const refreshedLinkedTimelines = refreshLiveTimelineSource") &&
      roomTimelineSource.includes("const previousDisplayModel = buildRouteCDisplayModelForPagination") &&
      roomTimelineSource.includes("const nextDisplayModel = buildRouteCDisplayModelForPagination") &&
      roomTimelineSource.includes("previousDisplayCount: previousDisplayModel.items.length") &&
      roomTimelineSource.includes("nextDisplayCount: nextDisplayModel.items.length"),
    "P177 bottom-follow live arrivals must compare previous and next display model lengths"
  );

  assert(
    roomTimelineSource.includes("const shouldFollowBottom = sentByCurrentUser || shouldFollowTimelineBottom()") &&
      roomTimelineSource.includes("if (sentByCurrentUser && !atLiveEndRef.current)") &&
      roomTimelineSource.includes(
        "setTimeline(getInitialTimeline(room, routeCDisplayTimelineBuildOptions))"
      ) &&
      roomTimelineSource.includes("backgroundBottomSettlePendingRef.current =") &&
      roomTimelineSource.includes("scrollToBottomRef.current.smooth = visibleForSmoothBottomSettle") &&
      roomTimelineSource.includes("setTimeline((ct) => ({") &&
      roomTimelineSource.includes("displayModelRevision: ct.displayModelRevision + 1"),
    "P177 must preserve explicit-send bottom behavior, background settle, and non-following live refresh behavior"
  );

  assert(
    roomTimelineSource.includes("shouldRetryRouteCDenseToolLowVisibleProgress") &&
      roomTimelineSource.includes("kind === 'compressed_tool_placeholder'") &&
      roomTimelineSource.includes("kind === 'compressed_tool_group'") &&
      roomTimelineSource.includes("data-oysterun-routec-compressed-tool-placeholder") &&
      roomTimelineSource.includes("data-oysterun-routec-jump-control=\"latest\""),
    "P177 must preserve P45RB compressed-tool pagination, placeholder legitimacy, and Jump to Latest markers"
  );

  assert(
    liveBottomDoc.includes("tail-align against the next display model") &&
      liveBottomDoc.includes("Explicit sends still own the existing send-to-bottom behavior") &&
      liveBottomDoc.includes("Non-explicit live arrivals while the reader is scrolled away") &&
      displayPaginationDoc.includes("The virtual paginator range is a display range") &&
      displayPaginationDoc.includes("one raw Matrix event equals one display row"),
    "P177 docs must define live-bottom display alignment and close the display-pagination model gap"
  );

  assert(
    packageSource.includes('"docs/routec/live_bottom_display_range_alignment.md"') &&
      packageSource.includes(
        '"docs/routec/dev/timeline_display_pagination_model.md"'
      ) &&
      packageSource.includes(
        "for (const doc of docsToInclude) ensureFile(join(repoRoot, doc));"
      ) &&
      packageSource.includes(
        "for (const doc of docsToInclude) copyFileRelative(doc);"
      ),
    "P177 npm package boundary must include both live-bottom docs in the fail-fast ensureFile and copyFileRelative docs path"
  );
});

supersededTest("P180 Host Owner message neighbor navigation is actor-scoped and source-bounded", "P206");

if (false) test("P180 Host Owner message neighbor navigation is actor-scoped and source-bounded", () => {
  const serverSource = readFileSync(
    join(__dirname, "..", "host-service/server.mjs"),
    "utf-8"
  );
  const storageSource = readFileSync(
    join(__dirname, "..", "host-service/routec-matrix-storage-adapter.mjs"),
    "utf-8"
  );
  const sqliteStoreSource = readFileSync(
    join(__dirname, "..", "host-service/routec-matrix-sqlite-store.mjs"),
    "utf-8"
  );
  const hostClientSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf-8"
  );
  const hostOwnerContractSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/oysterun/OysterunHostOwnerNeighborContract.ts"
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
  const roomTimelineCssSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomTimeline.css.ts"
    ),
    "utf-8"
  );
  const hostOwnerNavDocSource = readFileSync(
    join(__dirname, "..", "docs/routec/host_owner_message_navigation.md"),
    "utf-8"
  );
  const packageSource = readFileSync(
    join(__dirname, "..", "tool_scripts/package_oysterun_npm.mjs"),
    "utf-8"
  );

  assert(
    serverSource.includes('path === "/session/host-owner-message-neighbors"') &&
      serverSource.includes("readRouteCHostOwnerMessageNeighbors({") &&
      serverSource.includes('requireSessionCapability(\n        claims,\n        sessionId,\n        "can_chat",') &&
      serverSource.includes("binding.matrix_room_id !== matrixRoomId") &&
      serverSource.includes('host_owner_lookup_actor_source: "routec_matrix_actor_key"') &&
      serverSource.includes("message_body_returned: false"),
    "P180 Host endpoint must be authenticated, bound to the Route C room, and body-free"
  );

  assert(
    storageSource.includes("routec.p324_host_owner_neighbor_bounded_scan.v2") &&
      storageSource.includes("function isRouteCHostOwnerTimelineMessageEvent") &&
      storageSource.includes("function scanRouteCHostOwnerNeighborDirection") &&
      storageSource.includes('lookup_strategy: "bounded_short_circuit_scan"') &&
      storageSource.includes('control_row_strategy: "per_direction_limit_plus_one"') &&
      storageSource.includes("total_event_count_collected: false") &&
      storageSource.includes("ROUTEC_HOST_OWNER_MESSAGE_NEIGHBOR_NAV_CONTROL_ROW_LIMIT") &&
      storageSource.includes("previous_window_exhausted") &&
      storageSource.includes("next_window_exhausted") &&
      storageSource.includes('routec_matrix_actor_key === "human"') &&
      storageSource.includes('routec_matrix_actor_kind === "human"') &&
      storageSource.includes("display_name_used_for_ownership: false") &&
      storageSource.includes("body_scan_used_for_ownership: false") &&
      storageSource.includes("raw_event_payload_returned: false") &&
      storageSource.includes("message_body_returned: false") &&
      sqliteStoreSource.includes("readRouteCMatrixSQLiteHostOwnerNeighborAnchor") &&
      sqliteStoreSource.includes("readRouteCMatrixSQLiteHostOwnerNeighborWindow") &&
      sqliteStoreSource.includes("json_extract(unsigned_json, '$.routec_matrix_actor_key')") &&
      sqliteStoreSource.includes("LIMIT @limit"),
    "P324/P081 storage lookup must use dedicated bounded minimal actor projections and return ids only"
  );

  assert(
    hostClientSource.includes("getOysterunHostOwnerMessageNeighbors") &&
      hostClientSource.includes("/session/host-owner-message-neighbors") &&
      hostClientSource.includes("assertOysterunHostOwnerMessageNeighborsResponse") &&
      hostClientSource.includes("host_owner_neighbor_navigation") &&
      hostOwnerContractSource.includes("routec.p324_host_owner_neighbor_bounded_scan.v1") &&
      hostOwnerContractSource.includes("routec.p324_host_owner_neighbor_bounded_scan.v2") &&
      hostOwnerContractSource.includes("proof.total_event_count_collected === false") &&
      hostOwnerContractSource.includes("proof.control_row_limit_per_direction === 20_001") &&
      hostOwnerContractSource.includes("value.raw_event_payload_returned !== false") &&
      hostOwnerContractSource.includes("value.message_body_returned !== false"),
    "P180 HostClient must validate the neighbor endpoint response and register the focus source"
  );

  assert(
    roomTimelineSource.includes("function getRouteCHostOwnerNeighborAnchor") &&
      roomTimelineSource.includes("source: 'focus_event_id'") &&
      roomTimelineSource.includes("source: 'viewport_center'") &&
      roomTimelineSource.includes("source: 'latest_visible'") &&
      roomTimelineSource.includes("source: 'anchor_position_latest'") &&
      roomTimelineSource.includes("OYSTERUN_ROUTE_C_HOST_OWNER_NEIGHBOR_LOOKUP_DEBOUNCE_MS = 320") &&
      roomTimelineSource.includes("routeCHostOwnerNeighborActiveRequestRef") &&
      roomTimelineSource.includes("isOysterunHostOwnerTimelineMessageEvent(mEvt)") &&
      roomTimelineSource.includes("requestOysterunActiveRoomTimelineFocus({") &&
      roomTimelineSource.includes("source: 'host_owner_neighbor_navigation'") &&
      roomTimelineSource.includes("void handleOpenEvent(targetEventId);") &&
      roomTimelineSource.includes("getOysterunHostSessionChatFocusPath(targetEventId)") &&
      roomTimelineSource.includes("direction=\"Column\"") &&
      roomTimelineSource.includes("data-oysterun-routec-host-owner-neighbor-placement=\"right_bottom_above_composer\"") &&
      roomTimelineSource.includes("data-oysterun-routec-host-owner-neighbor-layout=\"vertical\"") &&
      roomTimelineSource.includes("data-oysterun-routec-host-owner-neighbor-body-scan-used=\"false\"") &&
      roomTimelineSource.includes("data-oysterun-routec-host-owner-neighbor-previous-window-exhausted") &&
      roomTimelineSource.includes("data-oysterun-routec-host-owner-neighbor-next-window-exhausted"),
    "P180/P324 RoomTimeline must debounce anchor lookup, expose bounded scan proof, and navigate through same-page focus first"
  );

  assert(
    roomTimelineSource.includes(
      "const [routeCHostOwnerFocusedAnchorEventId, setRouteCHostOwnerFocusedAnchorEventId]"
    ) &&
      roomTimelineSource.includes(
        "beginRouteCHostOwnerUserFocus(routeCHostOwnerNeighborFocusEventIdFromUrl)"
      ) &&
      roomTimelineSource.includes(
        "focusEventId: routeCHostOwnerFocusedAnchorEventId"
      ) &&
      roomTimelineSource.includes(
        "OYSTERUN_ROUTE_C_HOST_OWNER_FOCUS_SCROLL_GUARD_MS = 1600"
      ) &&
      roomTimelineSource.includes("beginOysterunHostOwnerFocusGuard({") &&
      roomTimelineSource.includes("getOysterunHostOwnerPrimaryAnchor({") &&
      roomTimelineSource.includes("getOysterunHostOwnerNeighborTargetEventId({") &&
      roomTimelineSource.includes("beginRouteCHostOwnerUserFocus(targetEventId)") &&
      roomTimelineSource.includes(
        "setRouteCHostOwnerFocusedAnchorEventId(nextFocus.focusedEventId)"
      ) &&
      roomTimelineSource.includes("setRouteCHostOwnerFocusedAnchorEventId(undefined);") &&
      roomTimelineSource.includes("shouldPreserveOysterunHostOwnerFocusOnScroll({"),
    "P180 focused Host Owner boundary anchors must outrank viewport-center fallback until real scroll clears them"
  );

  assert(
    roomTimelineCssSource.includes("BottomEnd") &&
      roomTimelineCssSource.includes("right: config.space.S400") &&
      roomTimelineCssSource.includes("bottom: config.space.S400") &&
      roomTimelineCssSource.includes("transform: 'none'"),
    "P180 controls must have a stable vertical right-bottom timeline placement above the composer"
  );

  assert(
    hostOwnerNavDocSource.includes("Display names, message bodies, and semantic text are not used") &&
      hostOwnerNavDocSource.includes("The response returns previous/next event ids") &&
      hostOwnerNavDocSource.includes("routec.p324_host_owner_neighbor_bounded_scan.v2") &&
      hostOwnerNavDocSource.includes("terminal exactly-once outcome") &&
      hostOwnerNavDocSource.includes("focus_event_id") &&
      hostOwnerNavDocSource.includes("Generic Matrix `/home/<room>/<event>` navigation") &&
      packageSource.includes('"docs/routec/host_owner_message_navigation.md"') &&
      packageSource.includes(
        "for (const doc of docsToInclude) ensureFile(join(repoRoot, doc));"
      ) &&
      packageSource.includes(
        "for (const doc of docsToInclude) copyFileRelative(doc);"
      ),
    "P180 docs/package boundary must document Host Owner neighbor navigation and include the doc in npm materialization"
  );
});

test("P206 completed-message navigation uses indexed completion truth without a raw-event reach cap", () => {
  const serverSource = readFileSync(join(__dirname, "..", "host-service/server.mjs"), "utf-8");
  const navigationSource = readFileSync(
    join(__dirname, "..", "host-service/completed-turn-navigation.mjs"),
    "utf-8"
  );
  const sqliteStoreSource = readFileSync(
    join(__dirname, "..", "host-service/routec-matrix-sqlite-store.mjs"),
    "utf-8"
  );
  const hostClientSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf-8"
  );
  const roomTimelineSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"),
    "utf-8"
  );

  assert(
    serverSource.includes('path === "/session/completed-message-neighbors"') &&
      serverSource.includes("readRouteCCompletedTurnFinalMessageNeighbors({") &&
      serverSource.includes("ensureRouteCMatrixStorageReadyBeforeHostListen()"),
    "P206 Host must expose completed-message navigation only after storage readiness"
  );
  assert(
    navigationSource.includes("normalizeCommittedProviderOutputMatrixNotificationCandidate") &&
      navigationSource.includes("normalizeProviderCompletionReleaseMarker") &&
      // P232 (f2cd5123c) made the indexes optional: indexed lookup, or a labelled unindexed fallback.
      navigationSource.includes('? "indexed_completed_turn_final_message"') &&
      navigationSource.includes(': "unindexed_completed_turn_final_message"') &&
      navigationSource.includes("raw_event_scan_limit: null") &&
      sqliteStoreSource.includes("MATRIX_COMPLETED_TURN_CANDIDATE_INDEX") &&
      sqliteStoreSource.includes("MATRIX_COMPLETED_TURN_COMPLETION_INDEX") &&
      sqliteStoreSource.includes("ensureCompletedTurnNavigationIndexMigration"),
    "P206 selector must reuse notification truth and require both expression indexes"
  );
  assert(
    hostClientSource.includes("getOysterunCompletedMessageNeighbors") &&
      hostClientSource.includes("/session/completed-message-neighbors") &&
      roomTimelineSource.includes("Previous completed message") &&
      roomTimelineSource.includes("Next completed message") &&
      roomTimelineSource.includes("data-oysterun-routec-completed-message-neighbor-nav"),
    "P206 UI must expose completed-message controls and the new endpoint terminology"
  );
});

test("P306/P017 Host Owner nav uses an event-id read-only guard and native focus", () => {
  const roomTimelineSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"
    ),
    "utf-8"
  );

  assert(
    roomTimelineSource.includes("routeCHostOwnerFocusUntilRef") &&
      roomTimelineSource.includes("beginRouteCHostOwnerUserFocus") &&
      roomTimelineSource.includes(
        "setRouteCHostOwnerFocusedAnchorEventId(nextFocus.focusedEventId)"
      ) &&
      roomTimelineSource.includes(
        "setRouteCHostOwnerViewportAnchorEventId(nextFocus.viewportEventId)"
      ) &&
      roomTimelineSource.includes(
        "shouldPreserveOysterunHostOwnerFocusOnScroll({"
      ),
    "P017 Host Owner focus guard must retain only event-id read state"
  );

  assert(
    roomTimelineSource.includes("behavior: 'smooth'") &&
      roomTimelineSource.includes("stopInView: true") &&
      roomTimelineSource.includes("void handleOpenEvent(targetEventId);") &&
      roomTimelineSource.includes("void handleOpenEvent(evtId);") &&
      roomTimelineSource.includes("routeCHostOwnerFocusUntilRef.current = 0") &&
      roomTimelineSource.includes("setRouteCHostOwnerFocusedAnchorEventId(undefined);") &&
      !roomTimelineSource.includes("forceScroll") &&
      !roomTimelineSource.includes("routeCPendingOpenEventOptionsRef"),
    "P017 Host Owner nav must hand event ids to native Cinny focus without a viewport writer"
  );
});

supersededTest("P45 pagination retries suppressed phone top-anchor triggers without unbounded loading", "P017");

if (false) test("P45 historical suppressed pagination retry contract", () => {
  const paginatorSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/app/hooks/useVirtualPaginator.ts"),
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

  assert(
    paginatorSource.includes("SUPPRESSED_PAGINATION_RETRY_DELAY_MS = 160") &&
      paginatorSource.includes("SUPPRESSED_PAGINATION_RETRY_LIMIT = 6") &&
      paginatorSource.includes("suppressedRetryRef") &&
      paginatorSource.includes("queueSuppressedRetry") &&
      paginatorSource.includes("retrySuppressedPagination") &&
      paginatorSource.includes("isPaginatorAnchorInView") &&
      paginatorSource.includes("if (suppression)") &&
      paginatorSource.includes("queueSuppressedRetry(direction, delay)") &&
      paginatorSource.includes("if (pending.attempts >= SUPPRESSED_PAGINATION_RETRY_LIMIT)") &&
      paginatorSource.includes("clearSuppressedRetry(direction)"),
    "P45 phone pagination must retry swallowed top-anchor triggers with a bounded pending retry state"
  );
  assert(
    paginatorSource.includes("onEnd?: (back: boolean) => boolean | Promise<boolean> | void") &&
      paginatorSource.includes("remoteEndLockRef.current[Direction.Backward] = true") &&
      paginatorSource.includes("remoteEndLockRef.current[Direction.Backward] = false") &&
      paginatorSource.includes("queueSuppressedRetry(Direction.Backward)") &&
      paginatorSource.includes("Promise.resolve(onEndResult).then("),
    "P45 remote pagination lock must release when remote onEnd does not actually start"
  );
  assert(
    roomTimelineSource.includes("return OYSTERUN_ROUTE_C_REMOTE_PAGINATION_SETTLE_MS") &&
      roomTimelineSource.includes("Math.ceil(settleRemainingMs + 16)") &&
      roomTimelineSource.includes("retrySuppressedPagination(true, true)") &&
      roomTimelineSource.includes("requestAnimationFrame(() =>") &&
      roomTimelineSource.includes("flushDeferredRemotePaginationCommit()"),
    "P45 touch-end and settle gates must explicitly release a pending top-anchor retry"
  );
});

supersededTest("P45RB dense compressed tool boundary pagination uses bounded adaptive retry", "P017");

if (false) test("P45RB historical dense compressed tool boundary contract", () => {
  const roomTimelineSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"
    ),
    "utf-8"
  );

  assert(
    roomTimelineSource.includes("OYSTERUN_ROUTE_C_DENSE_TOOL_PAGINATION_MAX_LIMIT = 240") &&
      roomTimelineSource.includes("OYSTERUN_ROUTE_C_DENSE_TOOL_PAGINATION_PADDING = 16") &&
      roomTimelineSource.includes("OYSTERUN_ROUTE_C_LOW_VISIBLE_PROGRESS_RETRY_LIMIT = 2") &&
      roomTimelineSource.includes("OYSTERUN_ROUTE_C_LOW_VISIBLE_PROGRESS_THRESHOLD_PX = 96") &&
      roomTimelineSource.includes("getRouteCDenseCompressedToolPaginationLimit") &&
      roomTimelineSource.includes("denseCompressedToolBoundaryCount") &&
      roomTimelineSource.includes("OYSTERUN_ROUTE_C_COMPRESSED_TOOL_PLACEHOLDER_HEIGHT_PX = 0.25"),
    "P45RB dense tool pagination must keep placeholder height tiny while using a bounded adaptive fetch limit"
  );
  assert(
    roomTimelineSource.includes("shouldRetryRouteCDenseToolLowVisibleProgress") &&
      roomTimelineSource.includes("getRouteCInsertedDisplayItemsBeforeAnchor") &&
      roomTimelineSource.includes("kind === 'compressed_tool_placeholder'") &&
      roomTimelineSource.includes("kind === 'compressed_tool_group'") &&
      roomTimelineSource.includes("compressedBoundaryRatio") &&
      roomTimelineSource.includes("estimatedProgressPx"),
    "P45RB must detect successful fetches that add mostly compressed-tool placeholders with too little visible progress"
  );
  assert(
    roomTimelineSource.includes("let timelineCursor = timelineToPaginate") &&
      roomTimelineSource.includes("let effectiveLimit = backwards") &&
      roomTimelineSource.includes("mx.paginateEventTimeline(timelineCursor, {") &&
      roomTimelineSource.includes("limit: effectiveLimit") &&
      roomTimelineSource.includes("denseToolLowVisibleProgressRetryCount += 1") &&
      roomTimelineSource.includes("nextTopTimeline?.getPaginationToken(Direction.Backward)") &&
      roomTimelineSource.includes("timelineCursor = nextTopTimeline") &&
      roomTimelineSource.includes("effectiveLimit = limit"),
    "P45RB must retry dense compressed-tool pagination inside the same bounded remote pagination pass"
  );
});

if (false) test("P67 historical frontend tool output batching contract", () => {
  const roomTimelineSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"
    ),
    "utf-8"
  );
  const semanticRendererSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx"),
    "utf-8"
  );
  const fixtureProviderSource = readFileSync(
    join(__dirname, "adapters/debug-fixture-provider-adapter.mjs"),
    "utf-8"
  );
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const facadeSource = readFileSync(
    join(__dirname, "matrix-facade.mjs"),
    "utf-8"
  );
  const storageSource = readFileSync(
    join(__dirname, "routec-matrix-storage-adapter.mjs"),
    "utf-8"
  );

  assert(
    roomTimelineSource.includes("OYSTERUN_ROUTE_C_TOOL_OUTPUT_BATCH_SIZE = 10") &&
      roomTimelineSource.includes("compressionKind: 'tool_semantic_stream_page'") &&
      roomTimelineSource.includes("const batchRenderSourceEvent = batchSourceEvents[0]") &&
      !roomTimelineSource.includes("getOysterunToolCompressionRunKind") &&
      roomTimelineSource.includes("rawEventIndexToDisplayIndex") &&
      roomTimelineSource.includes("sourceEventIds: batchSourceEvents.map") &&
      roomTimelineSource.includes("batchCount") &&
      roomTimelineSource.includes("batchStartIndex") &&
      roomTimelineSource.includes("batchEndIndex"),
    "P67/P153 RoomTimeline must batch the ordered tool semantic stream while preserving source event and raw-index mappings"
  );
  assert(
    semanticRendererSource.includes("Tool Message Group") &&
      semanticRendererSource.includes("data-oysterun-tool-output-batch") &&
      semanticRendererSource.includes("data-oysterun-p153-tool-semantic-stream-page") &&
      semanticRendererSource.includes("data-oysterun-tool-output-batch-index") &&
      semanticRendererSource.includes("data-oysterun-tool-detail-visible-count") &&
      semanticRendererSource.includes("current-tool-semantic-stream-page") &&
      semanticRendererSource.includes("getFirstToolMessageSummaryDetail"),
    "P67/P153 semantic renderer must expose bounded flat-page detail proof while preserving first-message summary semantics"
  );
  assert(
      fixtureProviderSource.includes("P67_TOOL_OUTPUT_STRESS_COUNT = 10_000") &&
      fixtureProviderSource.includes("P67_TOOL_OUTPUT_BATCH_SIZE = 200") &&
      fixtureProviderSource.includes(
        "P67_TOOL_OUTPUT_STRESS_SAFE_EMIT_BATCH_SIZE = 10"
      ) &&
      fixtureProviderSource.includes(
        "P67_TOOL_OUTPUT_STRESS_MIN_BATCH_DELAY_MS = 50"
      ) &&
      fixtureProviderSource.includes(
        "P67_TOOL_OUTPUT_STRESS_MAX_BATCH_DELAY_MS = 100"
      ) &&
      fixtureProviderSource.includes(
        "P67_TOOL_OUTPUT_STRESS_BACKPRESSURE_STEP_MS = 25"
      ) &&
      fixtureProviderSource.includes("p67-10000-tool-output-batches") &&
      fixtureProviderSource.includes("p67_expected_visible_batch_count"),
    "P67 fake provider fixture must retain deterministic 10000-output stress with safe paced emission"
  );
  assert(
    !roomTimelineSource.includes("writeRouteCMatrixStorageMessage") &&
      !roomTimelineSource.includes("mergeRouteCMatrix") &&
      !semanticRendererSource.includes("writeRouteCMatrixStorageMessage") &&
      !fixtureProviderSource.includes("writeRouteCMatrixStorageMessage") &&
      !fixtureProviderSource.includes("mergeRouteCMatrix"),
    "P67 frontend batching and fake-provider stress pacing must not introduce backend Matrix merge/collapse writes"
  );
  assert(
    serverSource.includes("ROUTEC_P67_SEMANTIC_BRIDGE_BATCH_MAX_EVENTS = 500") &&
      serverSource.includes(
        "ROUTEC_P67_SEMANTIC_BRIDGE_BATCH_FLUSH_DELAY_MS = 2000"
      ) &&
      serverSource.includes("isP67ToolOutputStressSemanticBridgeEvent") &&
      serverSource.includes("routeCP82EnqueueSemanticBridgeWrite") &&
      serverSource.includes("ROUTEC_LARGE_TOOL_EVENT_THRESHOLD") &&
      serverSource.includes("flushRouteCP67SemanticBridgeQueue") &&
      facadeSource.includes("writeProviderSemanticEventsBatchFromRuntime") &&
      facadeSource.includes("runRouteCMatrixStorageWriteBatch") &&
      facadeSource.includes("deferRouteCMatrixStorageBatchSideEffect") &&
      facadeSource.includes(
        "routec_batch_side_effects_deferred_until_durable_flush"
      ) &&
      facadeSource.includes("routec_batch_side_effects_after_durable_flush") &&
      storageSource.includes("AsyncLocalStorage") &&
      storageSource.includes("runRouteCMatrixStorageWriteBatch") &&
      storageSource.includes("STORAGE_DELTA_SCHEMA_VERSION") &&
      storageSource.includes("getRouteCMatrixStorageDeltaPath") &&
      storageSource.includes("writeRouteCMatrixStorageDeltaRecord") &&
      storageSource.includes("applyRouteCMatrixStorageDeltaLog") &&
      storageSource.includes("full_store_json_stringify_per_batch_eliminated") &&
      storageSource.includes("deferRouteCMatrixStorageBatchSideEffect") &&
      storageSource.includes("afterDurableFlushCallbacks") &&
      storageSource.includes("per_event_full_store_write_eliminated") &&
      facadeSource.includes("delta_persistence_used"),
    "P67 Matrix semantic bridge must preserve frontend/source mappings while P82/P142 routes retained first-10 tool events through Matrix and event 11+ out of Matrix"
  );
});

await setupThrough(31);
test("P131 tool transfer projection strips large tool payload while preserving event identity", () => {
  const event = {
    type: "m.room.message",
    room_id: "!p131-transfer-room:routec.test",
    sender: "@assistant:routec.test",
    event_id: "$p131-large-tool-event",
    origin_server_ts: 1710000000000,
    content: buildP131LargeToolContent(),
  };
  const projected = projectToolEventForClientTransfer({
    event,
    storageKind: "host_tool_event_detail_store",
  });
  const encodedClientEvent = JSON.stringify(projected.event);
  const encodedDetail = JSON.stringify(projected.detail_record);
  const semantic =
    projected.event.content[OYSTERUN_SEMANTIC_NAMESPACE];
  assert(projected.projected === true, "expected P131 projection to apply");
  assert(
    projected.event.event_id === event.event_id &&
      projected.event.room_id === event.room_id &&
      projected.event.sender === event.sender &&
      projected.event.origin_server_ts === event.origin_server_ts,
    "P131 projection must preserve Matrix event identity fields"
  );
  assert(
    semantic.tool_transfer_projection?.schema_version ===
      ROUTEC_TOOL_TRANSFER_PROJECTION_SCHEMA_VERSION &&
      semantic.tool_transfer_projection.projected === true &&
      semantic.tool_detail_endpoint === "/session/tool-event-detail" &&
      semantic.tool_detail_identity_kind === "session_room_event",
    "P131 projected event must carry bounded detail metadata"
  );
  assert(
    !encodedClientEvent.includes("P131_MIDDLE_SENTINEL") &&
      encodedDetail.includes("P131_MIDDLE_SENTINEL"),
    "P131 normal transfer must strip full payload while detail record retains it"
  );
});

test("P143 tool detail store serves top-only selected detail with truncation metadata", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "p143-tool-detail-"));
  try {
    const store = createToolEventDetailStore({ configDir: tmpRoot });
    const hiddenTail = "P143_DETAIL_TAIL_MUST_REMAIN_BEYOND_TOP_LIMIT";
    const detailValue = [
      "P143_DETAIL_TOP_SENTINEL",
      "x".repeat(ROUTEC_TOOL_EVENT_DETAIL_SELECTED_DETAIL_LIMIT_BYTES + 4096),
      hiddenTail,
    ].join("\n");
    store.writeToolEventDetail({
      sessionId: "p143-detail-session",
      matrixRoomId: "!p143-detail-room:routec.test",
      matrixEventId: "$p143-detail-event",
      detail: {
        schema_version: ROUTEC_TOOL_DETAIL_SCHEMA_VERSION,
        semantic_type: "tool.result",
        tool_name: "p143_detail_probe",
        tool_call_id: "p143-detail-call",
        tool_is_error: false,
        detail_storage_kind: "host_tool_event_detail_store",
        fields: [
          {
            field: "semantic.tool_content",
            source: "semantic",
            value: detailValue,
            byte_count: Buffer.byteLength(detailValue, "utf8"),
            line_count: detailValue.split(/\n/).length,
          },
        ],
      },
    });
    const detail = store.resolveToolEventDetail({
      sessionId: "p143-detail-session",
      matrixRoomId: "!p143-detail-room:routec.test",
      matrixEventId: "$p143-detail-event",
      page: 1,
    });
    const encoded = JSON.stringify(detail);
    assert(
      ROUTEC_TOOL_EVENT_DETAIL_PAGE_SIZE_BYTES ===
        ROUTEC_TOOL_EVENT_DETAIL_SELECTED_DETAIL_LIMIT_BYTES &&
        ROUTEC_TOOL_EVENT_DETAIL_SELECTED_DETAIL_LIMIT_BYTES === 1024 * 1024,
      "P143 selected detail page size must be the bounded 1 MiB top-only cap"
    );
    assert(
      detail.status === "ok" &&
        detail.selected_detail_top_only === true &&
        detail.selected_detail_limit_bytes ===
          ROUTEC_TOOL_EVENT_DETAIL_SELECTED_DETAIL_LIMIT_BYTES &&
        detail.selected_detail_truncated === true &&
        detail.truncated_field_count === 1 &&
        detail.items[0]?.selected_detail_truncated === true &&
        detail.items[0]?.selected_detail_truncation_reason ===
          "selected_detail_exceeds_1_mib_top_limit" &&
        Buffer.byteLength(String(detail.items[0]?.content || ""), "utf8") <=
          ROUTEC_TOOL_EVENT_DETAIL_SELECTED_DETAIL_LIMIT_BYTES &&
        encoded.includes("P143_DETAIL_TOP_SENTINEL") &&
        !encoded.includes(hiddenTail) &&
        !encoded.includes("/tool_event_details/"),
      "P143 detail store must expose only the top 1 MiB selected detail with truncation metadata and no raw paths"
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("P135 source repair documents rejected P134 cap boundary and Host liveness diagnostics", () => {
  const storageSource = readFileSync(
    join(__dirname, "routec-matrix-storage-adapter.mjs"),
    "utf8"
  );
  const readAuthoritySource = readFileSync(
    join(__dirname, "matrix-read-authority.mjs"),
    "utf8"
  );
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  const configSource = readFileSync(join(__dirname, "config.mjs"), "utf8");
  const p135PacingSource = readFileSync(join(__dirname, "routec-p135-semantic-bridge-pacing.mjs"), "utf8");
  const matrixFacadeSource = readFileSync(
    join(__dirname, "matrix-facade.mjs"),
    "utf8"
  );
  const roomTimelineSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"
    ),
    "utf8"
  );
  const roomViewTypingSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomViewTyping.tsx"
    ),
    "utf8"
  );
  const roomMessageSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/message/Message.tsx"
    ),
    "utf8"
  );
  const messageLifecycleCacheSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/oysterun/OysterunMessageLifecycleCache.ts"
    ),
    "utf8"
  );
  const messageLifecycleSelectorSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/oysterun/OysterunMessageLifecycleSelectors.ts"
    ),
    "utf8"
  );
  const syncBudgetDoc = readFileSync(
    join(__dirname, "..", "docs/routec/matrix_sync_budget_and_recovery.md"),
    "utf8"
  );
  const toolCompressionDoc = readFileSync(
    join(__dirname, "..", "docs/routec/tool_message_transfer_compression.md"),
    "utf8"
  );
  // P455: the transfer budget itself is proved at runtime by "P135 Matrix messages pages stay
  // within the 512 KiB transfer budget and continue without loss" (routec-matrix file).
  assert(
    readAuthoritySource.includes("routec_messages_transfer_budget_proof") &&
      readAuthoritySource.includes("p135_durable_messages_transfer_budget_proof") &&
      readAuthoritySource.includes("isRouteCChatLivenessDiagnosticsEnabled") &&
      readAuthoritySource.includes("debug_routec_chat_liveness_diagnostics_enabled") &&
      !readAuthoritySource.includes("debug_routec_p135"),
    "P135 read authority must preserve durable transfer budget proof behind the debug gate"
  );
  // P455: the diagnostics switch (off by default, on through config.debug.json) is proved at
  // runtime by the same P135 messages test.
  assert(
    serverSource.includes("p135_host_liveness_diagnostics") &&
      serverSource.includes("isRouteCChatLivenessDiagnosticsEnabled") &&
      serverSource.includes("debug_routec_chat_liveness_diagnostics_enabled") &&
      serverSource.includes("event_loop_utilization") &&
      serverSource.includes("process_cpu_user_us") &&
      serverSource.includes("raw_response_body_logged: false") &&
      serverSource.includes("ROUTEC_REQUEST_TRAFFIC_LOG_BATCH_MAX_RECORDS") &&
      serverSource.includes("ROUTEC_REQUEST_TRAFFIC_LOG_FLUSH_DELAY_MS") &&
      serverSource.includes("appendFile(logPath, payload") &&
      serverSource.includes("routeCP135SemanticBridgeQueues") &&
      // P455 (ff2c58298) moved the batch flush into routec-p135-semantic-bridge-pacing.mjs;
      // server.mjs passes it the Matrix storage batch and the P82 semantic writer.
      serverSource.includes("runStorageBatch: runRouteCMatrixStorageWriteBatch,") &&
      serverSource.includes("writeSemanticEvent: routeCP82WriteSemanticBridgeEvent,") &&
      p135PacingSource.includes("await runStorageBatch(async () => {") &&
      p135PacingSource.includes("delete event.routec_semantic_write_pacing") &&
      p135PacingSource.includes("await writeSemanticEvent(event)") &&
      !serverSource.includes("debug_routec_p135"),
    "P135 request diagnostics and provider semantic bridge pacing must be bounded, batch durable Matrix commits, preserve P82/P131 detail semantics, and avoid payload loss or raw payload logging"
  );
  assert(
    matrixFacadeSource.includes("function routeCChatLivenessDiagnosticsEnabled") &&
      matrixFacadeSource.includes(
        "debug_routec_chat_liveness_diagnostics_enabled"
      ) &&
      matrixFacadeSource.includes("const semanticWritePacingProof =") &&
      matrixFacadeSource.includes("event.routec_semantic_write_pacing ||") &&
      matrixFacadeSource.includes("...(semanticWritePacingProof") &&
      matrixFacadeSource.includes(
        "semantic_write_pacing: semanticWritePacingProof"
      ) &&
      !matrixFacadeSource.includes(
        "        semantic_write_pacing: event.routec_semantic_write_pacing || {"
      ) &&
      !matrixFacadeSource.includes("debug_routec_p135"),
    "P135 Matrix facade must suppress default semantic_write_pacing proof fallback unless chat liveness diagnostics are debug-enabled"
  );
  assert(
    messageLifecycleCacheSource.includes("OYSTERUN_HOST2_CANCEL_POLL_MIN_MS = 750") &&
      messageLifecycleCacheSource.includes("OYSTERUN_HOST2_CANCEL_POLL_MAX_MS = 5000") &&
      messageLifecycleCacheSource.includes("OYSTERUN_HOST2_CANCEL_MAX_HIDDEN_POLLS") &&
      messageLifecycleCacheSource.includes("isOysterunHost2CancelPollingTerminalProof") &&
      messageLifecycleCacheSource.includes("settledEventIds") &&
      messageLifecycleCacheSource.includes("hiddenPollCountsByEventId") &&
      messageLifecycleCacheSource.includes("inFlight") &&
      messageLifecycleCacheSource.includes("window.setTimeout(refreshCancelControls") &&
      !messageLifecycleCacheSource.includes("window.setInterval(refreshCancelControls, OYSTERUN_HOST2_CANCEL_POLL_MS") &&
      messageLifecycleSelectorSource.includes("host2_intake_state === 'host2_queued'") &&
      messageLifecycleSelectorSource.includes("proof.cancelable === true") &&
      messageLifecycleSelectorSource.includes("proof.agent_turn_started === false") &&
      roomTimelineSource.includes("useOysterunHost2CancelControlPolling") &&
      !roomTimelineSource.includes("getOysterunHost2IntakeProof") &&
      roomMessageSource.includes('data-testid="oysterun-routec-host2-cancel-button"'),
    "P135/P144 Host2 cancel polling must dedupe active requests in the shared owner, back off, stop on terminal/hidden candidates, and preserve the visible cancel control contract"
  );
  assert(
    // P348 R4 (f2c93e8aa) moved the typing poll interval into OysterunMessageLifecycleSelectors.ts.
    readFileSync(
      join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunMessageLifecycleSelectors.ts"),
      "utf8"
    ).includes("export const OYSTERUN_ROUTE_C_PROVIDER_TYPING_POLL_MS = 1000;") &&
      messageLifecycleCacheSource.includes("let inFlight = false") &&
      messageLifecycleCacheSource.includes("if (inFlight) return") &&
      messageLifecycleCacheSource.includes("getOysterunHostSessionSnapshot") &&
      messageLifecycleSelectorSource.includes("host_canonical_provider_lifecycle") &&
      !roomViewTypingSource.includes("getOysterunHostSessionSnapshot") &&
      !roomViewTypingSource.includes("getOysterunHost2IntakeProof"),
    "P135/P139/P144 provider responding polling must keep visible semantics while moving the heartbeat to the shared cache owner"
  );
  assert(
    // The Owner rewrote both guides on 2026-08-19 (688776cf6, adb4a3c6c) into user guides;
    // the P135 internals moved out of them. The guides still cover the user-visible parts.
    syncBudgetDoc.includes("## Large Or Busy Timelines") &&
      syncBudgetDoc.includes("## Provider Responding State") &&
      toolCompressionDoc.includes("## Tool Runs And Result Size Are Different"),
    "P135 user guides must cover busy timelines, the responding state and tool result size"
  );
});

await setupThrough(32);
if (false) test("P82/P142 historical large tool spillover contract", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const storeSource = readFileSync(
    join(__dirname, "large-tool-call-store.mjs"),
    "utf-8"
  );
  const matrixWriterSource = readFileSync(
    join(__dirname, "matrix-event-writer.mjs"),
    "utf-8"
  );
  const matrixFacadeSource = readFileSync(
    join(__dirname, "matrix-facade.mjs"),
    "utf-8"
  );
  const hostClientSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf-8"
  );
  const semanticRendererSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx"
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
  const providerRegistrySource = readFileSync(
    join(__dirname, "provider-registry.mjs"),
    "utf-8"
  );
  const configSource = readFileSync(join(__dirname, "config.mjs"), "utf-8");
  const sessionManagerSource = readFileSync(
    join(__dirname, "session-manager.mjs"),
    "utf-8"
  );
  const spilloverAdapterSource = readFileSync(
    join(__dirname, "adapters/debug-large-tool-spillover-provider-adapter.mjs"),
    "utf-8"
  );
  const sessionSetupSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx"),
    "utf-8"
  );
  const configDocSource = readFileSync(
    join(__dirname, "..", "docs/routec/config_hierachy.md"),
    "utf-8"
  );
  const largeToolDocSource = readFileSync(
    join(__dirname, "..", "docs/routec/large_tool_event_spillover.md"),
    "utf-8"
  );
  const toolTransferProjectionSource = readFileSync(
    join(__dirname, "tool-event-transfer-projection.mjs"),
    "utf-8"
  );
  const toolDetailStoreSource = readFileSync(
    join(__dirname, "tool-event-detail-store.mjs"),
    "utf-8"
  );
  const operationSpecSource = readFileSync(
    join(__dirname, "..", "docs/routec/oysterun_operation_interface_spec.md"),
    "utf-8"
  );

  assert(
    serverSource.includes("ROUTEC_LARGE_TOOL_EVENT_THRESHOLD") &&
      serverSource.includes("routeCP82WriteSemanticBridgeEvent") &&
      serverSource.includes("state.count <= ROUTEC_LARGE_TOOL_EVENT_THRESHOLD") &&
      serverSource.includes("largeToolCallStore.appendToolEvent") &&
      serverSource.includes("routeCP82WriteNoticeIfNeeded") &&
      serverSource.includes("large_tool_event_spilled_to_jsonl_only") &&
      serverSource.includes('path === "/session/large-tool-output"'),
    "P82/P142 server bridge must retain first 10 Matrix events, spill event 11+, emit one notice, and expose the detail endpoint"
  );
  const semanticWriteIndex = serverSource.indexOf(
    "await routeCMatrixFacade.writeProviderSemanticEventFromRuntime({",
    serverSource.indexOf("async function routeCP82WriteSemanticBridgeEvent")
  );
  const toolRunResetIndex = serverSource.indexOf(
    "routeCP82ResetToolRunState(enrichedEvent)",
    serverSource.indexOf("async function routeCP82WriteSemanticBridgeEvent")
  );
  assert(
    storeSource.includes("shouldResetRouteCToolRunAfterSemanticWrite") &&
      serverSource.includes("shouldResetRouteCToolRunAfterSemanticWrite({") &&
      serverSource.includes("semanticType,") &&
      serverSource.includes("writeResult,") &&
      semanticWriteIndex !== -1 &&
      toolRunResetIndex !== -1 &&
      semanticWriteIndex < toolRunResetIndex,
    "P82 hidden deltas must preserve the current tool run and reset only after a visible semantic is committed"
  );
  const runtimeToolTypeIndex = serverSource.indexOf(
    "const runtimeToolSemanticType = routeCP82RuntimeToolSemanticType(event);"
  );
  const deliverySemanticTypeIndex = serverSource.indexOf(
    "normalizeString(event?.routec_matrix_delivery?.semantic_type)",
    runtimeToolTypeIndex
  );
  assert(
    serverSource.includes("function routeCP82RuntimeToolSemanticType(event)") &&
      runtimeToolTypeIndex !== -1 &&
      deliverySemanticTypeIndex !== -1 &&
      runtimeToolTypeIndex < deliverySemanticTypeIndex &&
      sessionManagerSource.includes(
        "semantic_type: providerRuntimeSemanticType || delivery.semantic_type"
      ),
    "P82/P142 spillover must count actual provider tool events before stale delivery semantic metadata so ordinal 11 spills instead of becoming a Matrix tool row"
  );
  assert(
    storeSource.includes("ROUTEC_LARGE_TOOL_EVENT_THRESHOLD = 10") &&
      storeSource.includes("ROUTEC_LARGE_TOOL_JSONL_PAGE_SIZE = 10") &&
      storeSource.includes("ROUTEC_LARGE_TOOL_EVENT_COUNT_LABEL = String(") &&
      storeSource.includes("ROUTEC_LARGE_TOOL_NOTICE_BODY") &&
      storeSource.includes("More than 10 tool events were generated") &&
      storeSource.includes("tool_event_spillover_10_plus") &&
      storeSource.includes("routec.large_tool_event.v1") &&
      storeSource.includes("routec.large_tool_output.index.v1") &&
      storeSource.includes("jsonl_start_tool_event_index") &&
      storeSource.includes("retained_matrix_event_ids") &&
      storeSource.includes("resolveLargeToolRun") &&
      storeSource.includes("resolveLargeToolOutput") &&
      storeSource.includes("explicit_detail_navigation_required") &&
      !storeSource.includes("More than 200 tool events were generated") &&
      !storeSource.includes("tool_event_spillover_200_plus") &&
      !storeSource.includes("large_ref semantic") &&
      !storeSource.includes("tool.output.large_ref"),
    "P82/P142 Host-local store must use threshold 10, JSONL/index, retained Matrix resolver identity, and no Matrix large-ref schema"
  );
  assert(
    matrixWriterSource.includes("large_tool_notice") &&
      matrixWriterSource.includes("large_tool_notice_kind") &&
      matrixWriterSource.includes("matrix_retained_tool_event_count") &&
      matrixFacadeSource.includes("large_tool_notice_kind") &&
      matrixFacadeSource.includes("largeToolNoticeIdentityForSemanticHash") &&
      matrixFacadeSource.includes("large_tool_notice_identity") &&
      matrixFacadeSource.includes("consecutive_run_index") &&
      !matrixWriterSource.includes("large_tool_ref") &&
      !matrixFacadeSource.includes("large_tool_ref"),
    "P82 Matrix notice payload/idempotency must carry notice metadata and run identity without large_tool_ref/path leakage"
  );
  assert(
    hostClientSource.includes("getOysterunToolEventDetail") &&
      hostClientSource.includes("/session/tool-event-detail") &&
      semanticRendererSource.includes("p011_unified_tool_lifecycle_detail_endpoint") &&
      semanticRendererSource.includes("Tool Invocation") &&
      semanticRendererSource.includes("invocation.updates") &&
      semanticRendererSource.includes("retainedRunDetails") &&
      semanticRendererSource.includes('data-oysterun-large-tool-page1-source="retained-matrix-run"') &&
      semanticRendererSource.includes("data-oysterun-p011-logical-detail-page") &&
      semanticRendererSource.includes("data-oysterun-p011-logical-invocation-count") &&
      roomTimelineSource.includes("getOysterunRetainedToolRunDetails") &&
      roomTimelineSource.includes("retainedRunDetails") &&
      roomTimelineSource.includes("OYSTERUN_ROUTE_C_TOOL_OUTPUT_BATCH_SIZE = 10") &&
      roomTimelineSource.includes("matrixRoomId:") &&
      hostClientSource.includes("tool_event_count_label?: '10' | string") &&
      !hostClientSource.includes("tool_event_count_label?: '200' | string") &&
      !semanticRendererSource.includes("200+") &&
      !semanticRendererSource.includes("10+"),
    "P82/P142/P011 web-chat detail view must preserve retained Matrix identity and render unified logical invocation pages after explicit expansion"
  );
  assert(
    providerRegistrySource.includes("debug-large-tool-spillover") &&
      providerRegistrySource.includes("Spillover Fake") &&
      providerRegistrySource.includes("OYSTERUN_DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER") &&
      configSource.includes("debug_large_tool_spillover_provider_enabled") &&
      sessionManagerSource.includes("DebugLargeToolSpilloverProviderAdapter") &&
      spilloverAdapterSource.includes("tool.call") &&
      spilloverAdapterSource.includes("tool.output") &&
      spilloverAdapterSource.includes("tool.result") &&
      spilloverAdapterSource.includes("is_error: true") &&
      sessionSetupSource.includes("providers.map((entry)") &&
      sessionSetupSource.includes("entry.commandAvailable") &&
      sessionSetupSource.includes("entry.id === data.provider") &&
      !sessionSetupSource.includes(
        "debug_large_tool_spillover_provider_enabled"
      ),
    "P82 hidden Spillover Fake provider must be gated by config.debug.json, flow through the React provider catalog, and emit deterministic tool event cycles without a Host Preferences toggle"
  );
  assert(
    configDocSource.includes("debug_large_tool_spillover_provider_enabled") &&
      largeToolDocSource.includes("first 10 continuous tool semantic events") &&
      largeToolDocSource.includes("event 11 and later") &&
      largeToolDocSource.includes("must not show `10+`") &&
      largeToolDocSource.includes("at most 10 logical tool invocations") &&
      largeToolDocSource.includes("`tool.update`") &&
      !largeToolDocSource.includes("first 200 continuous tool semantic events") &&
      !largeToolDocSource.includes("event 201 and later") &&
      largeToolDocSource.includes("JSONL-only continuation content is not Matrix/chat search truth"),
    "P82/P142 docs must state final retention, JSONL, notice, no stale 200 label, search, and hidden-provider behavior"
  );
  assert(
    toolTransferProjectionSource.includes(
      "ROUTEC_TOOL_TRANSFER_PROJECTION_SCHEMA_VERSION"
    ) &&
      toolTransferProjectionSource.includes(
        "tool_payload_exceeds_transfer_threshold"
      ) &&
      toolDetailStoreSource.includes("session_id, matrix_room_id, and matrix_event_id") &&
      serverSource.includes('path === "/session/tool-event-detail"') &&
      serverSource.includes("readRouteCMatrixToolRun") &&
      serverSource.includes("buildUnifiedToolLifecycleDetail") &&
      operationSpecSource.includes("GET /session/tool-event-detail") &&
      largeToolDocSource.includes("P131 tool message transfer compression is separate"),
    "P131 source must add summary-first transfer, identity-keyed detail endpoint, docs, and keep P82 separate"
  );
});

await setupThrough(33);
supersededTest("P143 JSONL detail source split contract", "P017");

if (false) test("P143 historical JSONL detail source split contract", () => {
  const semanticRendererSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx"),
    "utf-8"
  );
  const hostClientSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf-8"
  );
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const routeCMatrixStorageAdapterSource = readFileSync(
    join(__dirname, "routec-matrix-storage-adapter.mjs"),
    "utf-8"
  );
  const configSource = readFileSync(join(__dirname, "config.mjs"), "utf-8");
  const configDocSource = readFileSync(
    join(__dirname, "..", "docs/routec/config_hierachy.md"),
    "utf-8"
  );
  const toolCompressionDocSource = readFileSync(
    join(__dirname, "..", "docs/routec/tool_message_transfer_compression.md"),
    "utf-8"
  );
  const largeToolDocSource = readFileSync(
    join(__dirname, "..", "docs/routec/large_tool_event_spillover.md"),
    "utf-8"
  );

  assert(
    semanticRendererSource.includes(
      "OYSTERUN_ROUTE_C_TOOL_EXPANSION_EVENT_PAGE_SIZE = 10"
    ) &&
      semanticRendererSource.includes(
        "OYSTERUN_ROUTE_C_SELECTED_DETAIL_TOP_LIMIT_BYTES = 1024 * 1024"
      ) &&
      semanticRendererSource.includes("const isP82ContinuationPage = largeToolPage > 1") &&
      semanticRendererSource.includes("p82_jsonl_continuation_endpoint") &&
      semanticRendererSource.includes("p131_tool_event_detail_endpoint") &&
      semanticRendererSource.includes(
        "lazy_endpoint_error_without_retained_summary_fallback"
      ) &&
      semanticRendererSource.includes(
        "lazy_endpoint_empty_without_retained_summary_fallback"
      ) &&
      semanticRendererSource.includes(
        "const toolEventDetailFallbackAllowed = !canLoadToolEventDetail"
      ) &&
      semanticRendererSource.includes(": retainedMatrixPageDetails") &&
      semanticRendererSource.includes("data-oysterun-p143-expansion-event-page-size") &&
      semanticRendererSource.includes("data-oysterun-p143-detail-source-selection") &&
      semanticRendererSource.includes(
        'data-oysterun-p143-retained-summary-fallback-masking="false"'
      ) &&
      semanticRendererSource.includes("data-oysterun-p143-selected-detail-top-only") &&
      semanticRendererSource.includes("data-oysterun-p143-selected-detail-limit-bytes") &&
      semanticRendererSource.includes("data-oysterun-p143-safe-text-rendering") &&
      semanticRendererSource.includes("!isP82ContinuationPage") &&
      semanticRendererSource.includes("data-oysterun-p143-debug-source-ui-enabled"),
    "P143 renderer must deterministically separate P131 retained detail from P82 continuation and avoid retained-summary fallback masking"
  );
  assert(
    hostClientSource.includes("selected_detail_top_only?: boolean") &&
      hostClientSource.includes("selected_detail_limit_bytes?: number | null") &&
      hostClientSource.includes("selected_detail_truncated?: boolean") &&
      hostClientSource.includes("debug_tool_detail_source_ui_enabled?: boolean"),
    "P143 Host client types must expose truncation and expansion-only debug source metadata"
  );
  assert(
    serverSource.includes("debug_routec_tool_detail_source_ui_enabled") &&
      serverSource.includes("ROUTEC_TOOL_EVENT_DETAIL_SELECTED_DETAIL_LIMIT_BYTES") &&
      routeCMatrixStorageAdapterSource.includes(
        "ROUTEC_TOOL_EVENT_DETAIL_SELECTED_DETAIL_LIMIT_BYTES"
      ) &&
      routeCMatrixStorageAdapterSource.includes("routeCTopToolDetailText") &&
      routeCMatrixStorageAdapterSource.includes("selected_detail_top_only") &&
      configSource.includes("debug_routec_tool_detail_source_ui_enabled: false") &&
      configSource.includes('"debug_routec_tool_detail_source_ui_enabled"') &&
      configDocSource.includes("debug_routec_tool_detail_source_ui_enabled") &&
      toolCompressionDocSource.includes("top-only 1 MiB selected detail") &&
      largeToolDocSource.includes("P143 keeps P82 continuation pages separate"),
    "P143 Host/docs must keep tool detail source UI metadata behind a default-false config.debug.json gate and document boundaries"
  );
});

await setupThrough(34);
if (false) test("P153 historical frontend compressed tool group contract", () => {
  const roomTimelineSource = readFileSync(
    join(
      __dirname,
      "..",
      "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"
    ),
    "utf-8"
  );
  const semanticRendererSource = readFileSync(
    join(__dirname, "..", "dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx"),
    "utf-8"
  );
  const toolCompressionDocSource = readFileSync(
    join(__dirname, "..", "docs/routec/tool_message_transfer_compression.md"),
    "utf-8"
  );
  const largeToolDocSource = readFileSync(
    join(__dirname, "..", "docs/routec/large_tool_event_spillover.md"),
    "utf-8"
  );

  assert(
      roomTimelineSource.includes("compressionKind: 'tool_semantic_stream_page'") &&
      roomTimelineSource.includes("const batchRenderSourceEvent = batchSourceEvents[0]") &&
      roomTimelineSource.includes("const batchLastSourceEvent =") &&
      roomTimelineSource.includes("rawEndIndex: batchLastSourceEvent.rawEventIndex") &&
      roomTimelineSource.includes("sourceEventIds: batchSourceEvents.map") &&
      roomTimelineSource.includes("value: detail.providerTurnId") &&
      roomTimelineSource.includes("value: detail.targetTurnId") &&
      !roomTimelineSource.includes("${detail.hostSessionId ?? ''}:${detail.providerTurnId}") &&
      !roomTimelineSource.includes("${detail.hostSessionId ?? ''}:${detail.targetTurnId}") &&
      roomTimelineSource.includes("batchStartIndex: batchStartIndex + 1") &&
      roomTimelineSource.includes("sourceIndex = groupEndSourceIndex - 1") &&
      roomTimelineSource.includes("allowsSingleEventToolPage") &&
      roomTimelineSource.includes("prevRenderedEvent = batchLastSourceEvent.mEvent") &&
      !roomTimelineSource.includes("prevRenderedEvent = batchRenderSourceEvent.mEvent") &&
      !roomTimelineSource.includes("getOysterunToolCompressionRunKind"),
    "P153 RoomTimeline must group all tool semantic types into ordered 10-message pages using the first event as the collapsed row identity and Host-compatible continuation resolver keys"
  );
  assert(
    semanticRendererSource.includes(
      "compressionKind?: 'tool_run' | 'tool_output_batch' | 'tool_semantic_stream_page'"
    ) &&
      semanticRendererSource.includes("function getFirstToolMessageSummaryDetail") &&
      semanticRendererSource.includes("function getFirstToolMessageBodyPayload") &&
      semanticRendererSource.includes("isToolSemanticStreamPage") &&
      semanticRendererSource.includes("getFirstToolMessageSummaryDetail(details, currentDetail)") &&
      semanticRendererSource.includes("formatToolPayload(getFirstToolMessageBodyPayload(primaryDetail))") &&
      semanticRendererSource.includes("first-message-body-only") &&
      semanticRendererSource.includes("current-tool-semantic-stream-page") &&
      semanticRendererSource.includes("retained_matrix_flat_tool_page") &&
      semanticRendererSource.includes('data-oysterun-p153-p131-detail-row-scoped="true"') &&
      semanticRendererSource.includes('data-oysterun-p153-p131-detail-replaces-flat-page="false"') &&
      semanticRendererSource.includes('data-oysterun-p153-jsonl-continuation-order="endpoint-response-order"') &&
      semanticRendererSource.includes("groupingKey: compression?.groupingKey") &&
      semanticRendererSource.includes(": retainedMatrixPageDetails") &&
      semanticRendererSource.includes("const previewSuppressionScope = isToolSemanticStreamPage") &&
      !semanticRendererSource.includes("? p131DetailRows"),
    "P153 renderer must use first-message collapsed previews, keep P131 selected detail row-scoped, and preserve JSONL continuation order"
  );
  assert(
    toolCompressionDocSource.includes("P153") &&
      toolCompressionDocSource.includes("first-message-body") &&
      toolCompressionDocSource.includes("flat 10-message") &&
      toolCompressionDocSource.includes("P131 selected detail") &&
      largeToolDocSource.includes("P153") &&
      largeToolDocSource.includes("JSONL response order") &&
      largeToolDocSource.includes("first-message collapsed preview"),
    "P153 docs must describe the flat tool stream grouping, first-message previews, P131 boundary, and JSONL ordering"
  );
});

await finishBoundaryTests();
