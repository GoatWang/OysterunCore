// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import { deepStrictEqual, throws as assertThrows } from "node:assert";
import {
  buildSchedulerStandInTitle,
  normalizeSchedulerTitle,
  resolveSchedulerDisplayTitle,
} from "./scheduler-title.mjs";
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
  MAIL_CREATE_SCOPE,
  MailStore,
  ProviderModelRefreshRunner,
  SchedulerRunner,
  SchedulerService,
  SchedulerStore,
  __dirname,
  assert,
  buildCompleteSessionSetupBody,
  buildDemotedLoopStopCommandResponse,
  buildRouteTestProductSessionSetupBody,
  buildSchedulerDirectProviderCommandForTest,
  captureOptionalFile,
  clearRouteCMatrixReadAuthorityForTests,
  computeNextScheduleRunAt,
  createFakeChildProcess,
  createRouteCMatrixFacadeHarness,
  ensureAgentConfigDir,
  ensureRouteCMatrixControlBinding,
  failed,
  fakeProviderBinDir,
  finishBoundaryTests,
  getHostSystemTimezone,
  getSchedulerDbPath,
  hostConfig,
  hostConfigPath,
  hostDebugConfigPath,
  isDemotedLoopStopCommandInput,
  makePortableSchedulerTarget,
  normalizePortableSchedulerDefinitionsToHostTimezone,
  normalizeScheduleRule,
  passed,
  portableSchedulerFixtureProjects,
  providerModelParams,
  readPortableSchedulersFile,
  readRouteCMatrixStorageTimeline,
  restoreOptionalFile,
  restoreRouteDefaultBrowseRoot,
  routeAgentFolderA,
  routeSessionHistoryManager,
  routeTestServer,
  routeTestToken,
  runSchedulerDirectProviderCommand,
  saveRouteHistoryRecord,
  serializeScheduleRuleForSummary,
  setupThrough,
  tempConfigDir,
  tempHomeDir,
  test,
  testAsync,
  waitForCondition,
  withTemporaryConfigDir,
} from "./host-boundary-test-support.mjs";

// P455 section 4 step 4: the scheduler-loop part of the former test-host-boundary.mjs.

await setupThrough(2);
test("P234 startup replaces stale stored schedule with next Host-local 09:00", () => {
  withTemporaryConfigDir("oysterun-provider-refresh-p191-schedule-", (configDir) => {
    providerModelParams.writeProviderModelParams(
      {
        provider_models: {
          claude: {
            source: "test",
            refreshed_at: "2026-07-06T00:00:00.000Z",
            models: [{ id: "claude-p191-schedule" }],
          },
          codex: {
            source: "test",
            refreshed_at: "2026-07-06T00:00:00.000Z",
            models: [{ id: "gpt-p191-schedule" }],
          },
          xai: {
            source: "test",
            refreshed_at: "2026-07-06T00:00:00.000Z",
            models: [{ id: "grok-p191-schedule" }],
          },
        },
        refresh: {
          next_refresh_at: "2099-01-01T00:00:00.000Z",
        },
      },
      { configDir }
    );
    const runner = new ProviderModelRefreshRunner({
      configDir,
      setTimeoutFn: () => ({ unref() {} }),
      clearTimeoutFn: () => {},
      nowFn: () => Date.parse("2026-07-06T12:00:00.000Z"),
      logger: { warn() {} },
    });
    const now = Date.parse("2026-07-06T12:00:00.000Z");
    const expected = new Date(now);
    expected.setHours(9, 0, 0, 0);
    if (expected.getTime() <= now) expected.setDate(expected.getDate() + 1);
    assert(runner.computeNextDelay() === expected.getTime() - now, "Host-local 09:00 calendar wins over catalog age");
    runner.start();
    const status = providerModelParams.loadProviderModelCatalogState("claude", {
      configDir,
    }).status;
    assert(
      status.next_refresh_at === expected.toISOString() &&
        status.refresh_scheduling_authority ===
          "host_local_daily_0900",
      `expected provider-level next refresh status, got ${JSON.stringify(status)}`
    );
    runner.stop();
  });
});

await setupThrough(3);
test("P193 service startup validates Node runtime and schedules absolute restart paths", () => {
  const commonSource = readFileSync(
    join(__dirname, "../tool_scripts/oysterun_service_common.sh"),
    "utf-8"
  );
  const startSource = readFileSync(
    join(__dirname, "../tool_scripts/start_oysterun.sh"),
    "utf-8"
  );
  const stopSource = readFileSync(
    join(__dirname, "../tool_scripts/stop_oysterun.sh"),
    "utf-8"
  );
  const runHostSource = readFileSync(
    join(__dirname, "../tool_scripts/run_oysterun_host.sh"),
    "utf-8"
  );
  const installSource = readFileSync(
    join(__dirname, "../tool_scripts/install_oysterun_launch_agents.sh"),
    "utf-8"
  );
  const serviceDefinitionMigrationSource = readFileSync(
    join(__dirname, "service-definition-migration.mjs"),
    "utf-8"
  );
  const releaseServiceSource = readFileSync(
    join(__dirname, "../tool_scripts/oysterun_release_service.sh"),
    "utf-8"
  );
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const updateRestartRunnerSource = readFileSync(
    join(__dirname, "../tool_scripts/oysterun_update_restart_runner.mjs"),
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
  const providerResolverSource = readFileSync(
    join(__dirname, "provider-command-detection.mjs"),
    "utf-8"
  );
  const rootPackage = JSON.parse(
    readFileSync(join(__dirname, "..", "package.json"), "utf-8")
  );
  const nodeRuntimeDoc = readFileSync(
    join(__dirname, "..", "docs/routec/dev/node_runtime_startup.md"),
    "utf-8"
  );
  const operationSpec = readFileSync(
    join(__dirname, "..", "docs/routec/oysterun_operation_interface_spec.md"),
    "utf-8"
  );

  assert(
    commonSource.includes("resolve_node_command_path()") &&
      commonSource.includes('local override="${OYSTERUN_NODE_BIN:-}"') &&
      commonSource.includes("OYSTERUN_NODE_BIN is set but is not an executable file") &&
      commonSource.includes("require_node_runtime()") &&
      commonSource.includes("Node.js >=20 is required") &&
      commonSource.includes('"${node_bin}" --version') &&
      commonSource.includes("node_major < 20") &&
      commonSource.includes('"/opt/homebrew/bin/${name}"') &&
      commonSource.includes('"/usr/local/bin/${name}"') &&
      commonSource.includes("build_launch_path()") &&
      commonSource.includes("provider-command-detection.mjs") &&
      providerResolverSource.includes("--print-launch-path") &&
      commonSource.includes('require_node_runtime "stack config sync"') &&
      commonSource.includes('require_node_runtime "stack readiness"'),
    "P193 common service helpers must prefer OYSTERUN_NODE_BIN and validate Node.js >=20"
  );
  assert(
    startSource.includes('BOOTSTRAP_NODE="$(resolve_bootstrap_node_command_path)"') &&
      startSource.includes('load_host_node_npm_lifecycle_bundle verify-persisted "${BOOTSTRAP_NODE}"') &&
      stopSource.includes('NODE_BIN="$(require_node_runtime "Host stop")"') &&
      runHostSource.includes('BOOTSTRAP_NODE="$(resolve_bootstrap_node_command_path)"') &&
      runHostSource.includes('load_host_node_npm_lifecycle_bundle verify-persisted "${BOOTSTRAP_NODE}"') &&
      installSource.includes('NODE_BIN="$(require_node_runtime "LaunchAgent install")"') &&
      releaseServiceSource.includes('load_host_node_npm_lifecycle_bundle verify-persisted "${bootstrap_node}"'),
    "P193/P112 service entrypoints must install identity explicitly and verify the persisted lifecycle bundle on managed start"
  );
  assert(
    commonSource.includes("load_host_node_npm_lifecycle_bundle()") &&
      commonSource.includes("lifecycle_bundle_env") &&
      startSource.includes('NODE_BIN="${NODE_NPM_BUNDLE_NODE_PATH}"') &&
      startSource.includes('NPM_CLI="${NODE_NPM_BUNDLE_NPM_CLI_PATH}"') &&
      startSource.includes('"OYSTERUN_NPM_CLI=${NPM_CLI}"') &&
      startSource.includes('"OYSTERUN_NODE_NPM_IDENTITY_PATH=${NODE_NPM_IDENTITY_PATH}"') &&
      runHostSource.includes('OYSTERUN_NODE_BIN="${NODE_BIN}"') &&
      runHostSource.includes('OYSTERUN_NPM_CLI="${NPM_CLI}"') &&
      runHostSource.includes('OYSTERUN_NODE_NPM_IDENTITY_DIGEST="${NODE_NPM_IDENTITY_DIGEST}"') &&
      installSource.includes(
        'render_macos_launch_agent_definition "${plist_path}" install "${launch_agent_path}"'
      ) &&
      commonSource.includes("render_macos_launch_agent_definition()") &&
      commonSource.includes('runtime: {') &&
      commonSource.includes('node_path: identity.node_path') &&
      commonSource.includes('npm_cli_path: identity.npm_cli_path') &&
      serviceDefinitionMigrationSource.includes(
        "OYSTERUN_NODE_BIN: bundle.runtime.node_path"
      ) &&
      serviceDefinitionMigrationSource.includes(
        "OYSTERUN_NPM_CLI: bundle.runtime.npm_cli_path"
      ) &&
      serviceDefinitionMigrationSource.includes(
        "OYSTERUN_NODE_NPM_IDENTITY_PATH: bundle.runtime.identity_path"
      ),
    "P193/P090 LaunchAgent and Host launch paths must persist and forward the Node/npm identity"
  );
  assert(
    serverSource.includes("function resolveOysterunUpdateRestartRunner(toolchain)") &&
      serverSource.includes('"oysterun_update_restart_runner.mjs"') &&
      serverSource.includes("Oysterun update restart transaction runner is missing") &&
      serverSource.includes("resolveOysterunUpdateRestartRunner(toolchain)") &&
      serverSource.includes("restart_schedule_failed") &&
      serverSource.includes("restartRunnerArgs") &&
      serverSource.includes("buildNodeNpmChildEnvironment(toolchain") &&
      updateRestartRunnerSource.includes('runService("service:restart",') &&
      updateRestartRunnerSource.includes(
        'const cli = join(activeRoot, "bin", "oysterun.mjs")'
      ) &&
      updateRestartRunnerSource.includes(
        "const result = spawnSync(\n    identity.node_path,"
      ) &&
      updateRestartRunnerSource.includes("[\n      cli,\n      command,") &&
      !serverSource.includes('"oysterun service:restart"') &&
      !serverSource.includes("oysterun service:restart ||"),
    "P193/P090 update transaction must use absolute Node plus the packaged restart runner and absolute Oysterun CLI"
  );
  assert(
    packageManifestSource.includes('"docs/routec/dev/node_runtime_startup.md"') &&
      nodeRuntimeDoc.includes("Node.js >=20") &&
      nodeRuntimeDoc.includes("OYSTERUN_NODE_BIN") &&
      nodeRuntimeDoc.includes("macOS LaunchAgents do not source interactive shell files") &&
      nodeRuntimeDoc.includes("absolute `bin/oysterun.mjs`") &&
      operationSpec.includes(
        "For service commands, the machine has Node.js 20 or newer available to\n  Oysterun."
      ) &&
      operationSpec.includes("oysterun service:restart --restore-sessions"),
    "P193 docs and package materialization must describe Node startup behavior"
  );
  assert(
    rootPackage.scripts["service:start"] ===
      "tool_scripts/oysterun_release_service.sh start" &&
      rootPackage.scripts["service:restart"] ===
        "tool_scripts/oysterun_release_service.sh restart" &&
      rootPackage.scripts["service:install"] ===
        "tool_scripts/oysterun_release_service.sh install" &&
      nodeRuntimeDoc.includes("oysterun service:restart --restore-sessions"),
    "P193 must preserve public oysterun service command usage"
  );
  assert(
    serverSource.includes("./provider-startup-preflight.mjs") &&
      serverSource.includes("preflightProviderStartup") &&
      serverSource.includes("logProviderStartupEvent") &&
      serverSource.includes("provider-model-refresh") &&
      serverSource.includes("provider-model-refresh-runner"),
    "P193 must preserve P191/P192 provider refresh and startup diagnostics markers"
  );
});

await setupThrough(5);
test("P607 scheduler title: trimmed, at most 80 characters, stand-in from the prompt's first line", () => {
  deepStrictEqual(normalizeSchedulerTitle("  Daily   health "), "Daily health");
  deepStrictEqual(normalizeSchedulerTitle("   "), null);
  deepStrictEqual(normalizeSchedulerTitle(undefined), null);
  deepStrictEqual(normalizeSchedulerTitle("標".repeat(80)), "標".repeat(80));
  assertThrows(() => normalizeSchedulerTitle("x".repeat(81)), /at most 80 characters/);
  deepStrictEqual(
    buildSchedulerStandInTitle("\n  Collect yesterday's changes and mail me an HTML summary today\nsecond line"),
    "Collect yesterday's changes and mail me an HTML…"
  );
  deepStrictEqual(buildSchedulerStandInTitle("Short prompt"), "Short prompt");
  deepStrictEqual(
    buildSchedulerStandInTitle("每天早上九點整理昨天所有工作階段的進度並寄一封摘要信給我"),
    "每天早上九點整理昨天所有工作階段的進度並寄一封摘…"
  );
  deepStrictEqual(resolveSchedulerDisplayTitle({ title: "Saved", promptText: "ignored" }), "Saved");
  deepStrictEqual(resolveSchedulerDisplayTitle({ title: null, promptText: "Run it" }), "Run it");
});

test("scheduler parser demotes legacy /stoploop without stop semantics", () => {
  assert(
    isDemotedLoopStopCommandInput("/stoploop"),
    "expected /stoploop to be recognized as demoted"
  );
  assert(
    isDemotedLoopStopCommandInput("/stoploop now"),
    "expected /stoploop with args to remain demoted"
  );
  assert(
    !isDemotedLoopStopCommandInput("/loop stop"),
    "/loop stop must not be recognized as a stop command"
  );
  const demoted = buildDemotedLoopStopCommandResponse();
  assert(
    demoted.status === "scheduler_loop_stop_demoted" &&
      demoted.dispatch_queued === false &&
      demoted.provider_delivery_attempted === false &&
      demoted.product_stop_semantics === false,
    "demoted /stoploop response must block dispatch without product stop semantics"
  );
});

test("scheduler store creates durable Host canonical database", () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-scheduler-store-"));
  const schedulerDbPath = getSchedulerDbPath(configDir);
  const store = new SchedulerStore({
    configDir,
    clock: () => new Date("2026-05-21T00:00:00.000Z"),
  });
  try {
    assert(
      schedulerDbPath === join(configDir, "oysterun.sqlite"),
      `expected canonical oysterun.sqlite path, got ${schedulerDbPath}`
    );
    store.initialize();
    assert(existsSync(schedulerDbPath), "oysterun.sqlite was not created");
    const schema = store.getSchemaSummary();
    assert(
      schema.tables.includes("schedules"),
      "expected schedules table in scheduler schema"
    );
    assert(
      schema.tables.includes("schedule_runs"),
      "expected schedule_runs table in scheduler schema"
    );
    const schedule = store.createSchedule({
      id: "schedule-persisted",
      hostSessionId: "host-session-1",
      agentId: "agent-1",
      createdBy: "host-owner",
      inputText: "/loop every 10m check status",
      intervalMs: 600000,
      normalizedCommand: "check status",
      nextRunAt: "2026-05-21T00:10:00.000Z",
      status: "active",
      availabilityState: "skeleton_only",
      availabilityReason: "test skeleton",
      metadata: { route: "p12_1" },
    });
    store.createScheduleRun({
      id: "run-persisted",
      scheduleId: schedule.id,
      scheduledFor: "2026-05-21T00:10:00.000Z",
      status: "planned",
      metadata: { durable: true },
    });
    store.close();

    const reopened = new SchedulerStore({ configDir });
    try {
      const persistedSchedule = reopened.getSchedule("schedule-persisted");
      assert(persistedSchedule, "expected schedule to persist after reopen");
      assert(
        persistedSchedule.host_session_id === "host-session-1",
        "persisted schedule host_session_id mismatch"
      );
      assert(
        persistedSchedule.metadata.route === "p12_1",
        "persisted schedule metadata mismatch"
      );
      assert(
        persistedSchedule.normalized_command === "check status",
        "persisted schedule normalized command mismatch"
      );
      const runs = reopened.listScheduleRuns("schedule-persisted");
      assert(
        runs.length === 1,
        `expected one persisted run, got ${runs.length}`
      );
      assert(runs[0].id === "run-persisted", "persisted run id mismatch");
    } finally {
      reopened.close();
    }
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P073 session Loop GUI CRUD separates loops.json definitions from durable lifecycle toggles", () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-p59-loop-gui-"));
  const agentFolder = mkdtempSync(join(tmpdir(), "oysterun-p59-gui-agent-"));
  const store = new SchedulerStore({
    configDir,
    clock: () => new Date("2026-05-21T00:00:00.000Z"),
  });
  const service = new SchedulerService({
    store,
    clock: () => new Date("2026-05-21T00:00:00.000Z"),
  });
  try {
    const created = service.createSessionLoopScheduleForGui({
      hostSessionId: "host-session-gui",
      agentId: "agent-gui",
      agentFolder,
      createdBy: "host-owner",
      interval: "15m",
      prompt: "summarize README.md and docs/plan.md",
    });
    assert(created.status === "created", `unexpected status ${created.status}`);
    assert(
      created.schedule.enabled === false &&
      created.schedule.status === "disabled" &&
        created.schedule.storage_owner === "agent_folder_oysterun_loops_json",
      "GUI-created definitions must default disabled with agent-folder storage"
    );
    const loopFile = join(agentFolder, ".oysterun", "loops.json");
    const createdPayload = JSON.parse(readFileSync(loopFile, "utf-8"));
    assert(
      createdPayload.loops[0].command_text ===
        "summarize README.md and docs/plan.md",
      "current-session GUI must persist editable command text"
    );
    const duplicate = service.createSessionLoopScheduleForGui({
      hostSessionId: "host-session-gui",
      agentId: "agent-gui",
      agentFolder,
      createdBy: "host-owner",
      interval: "15m",
      prompt: "summarize   README.md and docs/plan.md",
      enabled: true,
    });
    assert(
      duplicate.status === "already_exists" &&
        duplicate.duplicate_prevented === true,
      "GUI duplicate create should return existing definition without duplication"
    );
    assert(
      JSON.parse(readFileSync(loopFile, "utf-8")).loops.length === 1,
      "duplicate GUI create inserted another file definition"
    );
    const updated = service.updateSessionLoopScheduleForGui({
      hostSessionId: "host-session-gui",
      agentId: "agent-gui",
      agentFolder,
      scheduleId: created.schedule.id,
      interval: "30m",
      prompt: "updated GUI prompt with spaces",
      startAt: "2026-05-21T00:30:00.000Z",
      endAt: "2026-05-21T02:00:00.000Z",
      enabled: true,
    });
    assert(updated.schedule.enabled === true, "expected GUI row enabled");
    assert(
      updated.schedule.command_text === "updated GUI prompt with spaces" &&
        updated.schedule.end_at === "2026-05-21T02:00:00.000Z",
      "expected GUI definition edits to be retained"
    );
    const beforeToggleFile = readFileSync(loopFile, "utf-8");
    const toggled = service.updateSessionLoopScheduleForGui({
      hostSessionId: "host-session-gui",
      agentId: "agent-gui",
      agentFolder,
      scheduleId: created.schedule.id,
      enabled: false,
      runtimeOnly: true,
    });
    const afterToggleFile = readFileSync(loopFile, "utf-8");
    assert(
      toggled.schedule.enabled === false &&
        toggled.file_mutated === false &&
        toggled.idempotent === false &&
        toggled.desired_enabled === false &&
        toggled.previous_enabled === true &&
        beforeToggleFile === afterToggleFile,
      "runtime-only toggle must not mutate loops.json content"
    );
    const idempotentDisabled = service.updateSessionLoopScheduleForGui({
      hostSessionId: "host-session-gui",
      agentId: "agent-gui",
      agentFolder,
      scheduleId: created.schedule.id,
      enabled: false,
      runtimeOnly: true,
    });
    assert(
      idempotentDisabled.status === "unchanged" &&
        idempotentDisabled.idempotent === true &&
        idempotentDisabled.desired_enabled === false &&
        idempotentDisabled.previous_enabled === false &&
        idempotentDisabled.file_mutated === false &&
        beforeToggleFile === readFileSync(loopFile, "utf-8"),
      "same desired disabled state should be idempotent and file-stable"
    );
    const enabledAgain = service.updateSessionLoopScheduleForGui({
      hostSessionId: "host-session-gui",
      agentId: "agent-gui",
      agentFolder,
      scheduleId: created.schedule.id,
      enabled: true,
      runtimeOnly: true,
    });
    const idempotentEnabled = service.updateSessionLoopScheduleForGui({
      hostSessionId: "host-session-gui",
      agentId: "agent-gui",
      agentFolder,
      scheduleId: created.schedule.id,
      enabled: true,
      runtimeOnly: true,
    });
    assert(
      enabledAgain.status === "updated" &&
        enabledAgain.idempotent === false &&
        enabledAgain.desired_enabled === true &&
        enabledAgain.previous_enabled === false &&
        idempotentEnabled.status === "unchanged" &&
        idempotentEnabled.idempotent === true &&
        idempotentEnabled.desired_enabled === true &&
        idempotentEnabled.previous_enabled === true &&
        beforeToggleFile === readFileSync(loopFile, "utf-8"),
      "runtime-only desired enabled state should update once and dedupe repeated toggles"
    );
    const newSessionRows = service.listSessionLoopSchedulesForGui({
      hostSessionId: "host-session-new",
      agentId: "agent-gui",
      agentFolder,
    });
    assert(
      newSessionRows.length === 1 &&
        newSessionRows[0].enabled === false &&
        newSessionRows[0].runtime_state_owner ===
          "host_config_session_loop_lifecycle_json" &&
        newSessionRows[0].persisted_enabled_state === true,
      "new live sessions must load durable definitions disabled"
    );
    const deleted = service.deleteSessionLoopScheduleForGui({
      hostSessionId: "host-session-gui",
      agentId: "agent-gui",
      agentFolder,
      scheduleId: created.schedule.id,
    });
    assert(deleted.status === "deleted", `unexpected delete ${deleted.status}`);
    assert(
      JSON.parse(readFileSync(loopFile, "utf-8")).loops.length === 0,
      "expected GUI delete to remove the file definition"
    );
    assert(
      store
        .listSchedulesForSession("host-session-gui")
        .filter((entry) => entry.schedule_kind === "loop_interval").length === 0,
      "GUI CRUD must not create DB loop_interval rows"
    );
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
    rmSync(agentFolder, { recursive: true, force: true });
  }
});

test("P254 loops.json runtime fields fail closed behind bounded unavailability grace", () => {
  const agentFolder = mkdtempSync(join(tmpdir(), "oysterun-p59-invalid-agent-"));
  try {
    const configDir = ensureAgentConfigDir(agentFolder);
    writeFileSync(
      join(configDir, "loops.json"),
      JSON.stringify({
        version: 1,
        loops: [
          {
            id: "loop-invalid",
            interval_token: "5m",
            interval_ms: 300000,
            command_text: "invalid runtime persisted",
            start_at: null,
            end_at: null,
            created_at: "2026-05-21T00:00:00.000Z",
            updated_at: "2026-05-21T00:00:00.000Z",
            source: "test",
            enabled: true,
          },
        ],
      })
    );
    const service = new SchedulerService();
    const rows = service.listSessionLoopSchedulesForGui({
      hostSessionId: "host-invalid",
      agentId: "agent-invalid",
      agentFolder,
    });
    assert(
      rows.length === 0,
      "invalid loops.json must not expose or execute untrusted definitions during grace"
    );
  } finally {
    rmSync(agentFolder, { recursive: true, force: true });
  }
});

await testAsync(
  "P59 runtime due loops dispatch through Route C Matrix dispatcher",
  async () => {
    const configDir = mkdtempSync(join(tmpdir(), "oysterun-p59-loop-dispatch-"));
    const agentFolder = mkdtempSync(join(tmpdir(), "oysterun-p59-dispatch-agent-"));
    let currentTime = "2026-05-21T00:00:00.000Z";
    const store = new SchedulerStore({
      configDir,
      clock: () => new Date(currentTime),
    });
    const service = new SchedulerService({
      store,
      clock: () => new Date(currentTime),
    });
    const dispatched = [];
    try {
      const loop = service.createSessionLoopScheduleForGui({
        hostSessionId: "host-session-dispatch",
        agentId: "agent-dispatch",
        agentFolder,
        createdBy: "host-owner",
        interval: "1m",
        prompt: "dispatch this prompt",
        enabled: true,
      });
      currentTime = "2026-05-21T00:05:00.000Z";
      const result = await service.drainDueSchedules({
        now: currentTime,
        dispatcher: {
          getSessionState({ sessionId, schedule }) {
            assert(
              sessionId === "host-session-dispatch" &&
                schedule.storage_owner === "agent_folder_oysterun_loops_json",
              "unexpected runtime Loop dispatch session or storage owner"
            );
            return { available: true, busy: false };
          },
          dispatchLoopMatrixEvent(payload) {
            dispatched.push(payload);
            return {
              message_id: payload.messageId,
              event_id: "$loop-execution-event",
              matrix_room_id: "!loop-room:oysterun.local",
              state: "queued",
            };
          },
        },
      });
      assert(result.dispatched_count === 1, "expected one dispatched runtime Loop");
      assert(result.skipped_count === 0, "expected no skipped runtime Loop");
      assert(dispatched.length === 1, "expected one Host dispatch");
      assert(
        dispatched[0].text === "dispatch this prompt" &&
          dispatched[0].schedule.id === loop.schedule.id &&
          dispatched[0].schedule.host_dispatch_path ===
            "routec_matrix_loop_execution_event",
        "runtime Loop dispatch must preserve Matrix-first schedule payload"
      );
      assert(
        /^scheduler_loop_/.test(dispatched[0].messageId),
        `unexpected scheduler message id ${dispatched[0].messageId}`
      );
      assert(
        result.runs[0].matrix_event_id === "$loop-execution-event" &&
          result.runs[0].storage_owner === "agent_folder_oysterun_loops_json",
        "expected Matrix event id and agent-folder storage proof"
      );
      assert(
        store
          .listSchedulesForSession("host-session-dispatch")
          .filter((entry) => entry.schedule_kind === "loop_interval").length === 0,
        "runtime due dispatch must not create DB loop_interval rows"
      );
    } finally {
      store.close();
      rmSync(configDir, { recursive: true, force: true });
      rmSync(agentFolder, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "P59 runtime due loops skip busy sessions without DB mutation",
  async () => {
    const configDir = mkdtempSync(join(tmpdir(), "oysterun-p59-loop-busy-"));
    const agentFolder = mkdtempSync(join(tmpdir(), "oysterun-p59-busy-agent-"));
    let currentTime = "2026-05-21T00:00:00.000Z";
    const store = new SchedulerStore({
      configDir,
      clock: () => new Date(currentTime),
    });
    const service = new SchedulerService({
      store,
      clock: () => new Date(currentTime),
    });
    const dispatched = [];
    try {
      service.createSessionLoopScheduleForGui({
        hostSessionId: "host-session-busy",
        agentId: "agent-busy",
        agentFolder,
        createdBy: "host-owner",
        interval: "1m",
        prompt: "busy prompt",
        enabled: true,
      });
      currentTime = "2026-05-21T00:05:00.000Z";
      const result = await service.drainDueSchedules({
        now: currentTime,
        dispatcher: {
          getSessionState() {
            return {
              available: true,
              busy: true,
              reason: "session_delivery_busy",
            };
          },
          dispatchLoopMatrixEvent(payload) {
            dispatched.push(payload);
            throw new Error("busy path should not dispatch");
          },
        },
      });
      assert(result.dispatched_count === 0, "busy session must not dispatch");
      assert(result.skipped_count === 1, "expected one skipped runtime Loop");
      assert(dispatched.length === 0, "busy session should not call dispatch");
      assert(
        result.runs[0].next_run_at === "2026-05-21T00:01:00.000Z" &&
          result.runs[0].retry_at === "2026-05-21T00:05:05.000Z" &&
          result.runs[0].reason === "session_delivery_busy",
        "expected bounded runtime recheck proof"
      );
      assert(
        store
          .listSchedulesForSession("host-session-busy")
          .filter((entry) => entry.schedule_kind === "loop_interval").length === 0,
        "busy runtime Loop skip must not create DB loop_interval rows"
      );
    } finally {
      store.close();
      rmSync(configDir, { recursive: true, force: true });
      rmSync(agentFolder, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "P073/P254 session Loop stop preserves durable intent without definition mutation",
  async () => {
    const configDir = mkdtempSync(join(tmpdir(), "oysterun-p59-loop-cleanup-"));
    const agentFolder = mkdtempSync(join(tmpdir(), "oysterun-p59-cleanup-agent-"));
    let currentTime = "2026-05-21T00:00:00.000Z";
    const store = new SchedulerStore({
      configDir,
      clock: () => new Date(currentTime),
    });
    const service = new SchedulerService({
      store,
      clock: () => new Date(currentTime),
    });
    try {
      service.createSessionLoopScheduleForGui({
        hostSessionId: "host-session-cleanup",
        agentId: "agent-cleanup",
        agentFolder,
        createdBy: "host-owner",
        interval: "1m",
        prompt: "cleanup prompt",
        enabled: true,
      });
      const loopFile = join(agentFolder, ".oysterun", "loops.json");
      const beforeCleanupFile = readFileSync(loopFile, "utf-8");
      currentTime = "2026-05-21T00:05:00.000Z";
      const dueBefore = service.sessionLoopService.listDueLoops({
        now: currentTime,
      });
      assert(
        dueBefore.length === 1 &&
          dueBefore[0].runtime.host_session_id === "host-session-cleanup",
        "expected enabled runtime Loop to become due before cleanup"
      );
      const cleanup = service.clearSessionLoopRuntimeState({
        hostSessionId: "host-session-cleanup",
        reason: "stop_session_action",
      });
      assert(
        cleanup.status === "intent_preserved_runtime_suspended" &&
          cleanup.removed === false &&
          cleanup.runtime_state_count === 1 &&
          cleanup.disabled_count === 0 &&
          cleanup.cancelled_count === 1 &&
          cleanup.lifecycle_mutated === true &&
          cleanup.file_mutated === false,
        `unexpected cleanup proof ${JSON.stringify(cleanup)}`
      );
      assert(
        readFileSync(loopFile, "utf-8") === beforeCleanupFile,
        "runtime cleanup must not mutate loops.json"
      );
      const dueAfter = service.sessionLoopService.listDueLoops({
        now: currentTime,
      });
      assert(
        dueAfter.length === 0,
        "stopped-session runtime Loop rows must not remain due after cleanup"
      );
      const secondCleanup = service.clearSessionLoopRuntimeState({
        hostSessionId: "host-session-cleanup",
        reason: "stop_session_action",
      });
      assert(
        secondCleanup.status === "intent_preserved_runtime_suspended" &&
          secondCleanup.removed === false &&
          secondCleanup.runtime_state_count === 1 &&
          secondCleanup.disabled_count === 0 &&
          secondCleanup.cancelled_count === 0 &&
          secondCleanup.idempotent === true &&
          secondCleanup.lifecycle_mutated === false &&
          secondCleanup.file_mutated === false,
        "runtime cleanup must be idempotent"
      );
      assert(
        store
          .listSchedulesForSession("host-session-cleanup")
          .filter((entry) => entry.schedule_kind === "loop_interval").length === 0,
        "runtime cleanup must not create DB loop_interval rows"
      );
    } finally {
      store.close();
      rmSync(configDir, { recursive: true, force: true });
      rmSync(agentFolder, { recursive: true, force: true });
    }
  }
);

test("scheduler runner owns one lifecycle timer and no per-row timers", async () => {
  const timerHandles = [];
  const clearedTimerHandles = [];
  const service = {
    initialize() {
      this.initialized = true;
    },
    async drainDueSchedules({ dispatcher }) {
      assert(
        dispatcher.marker === "scheduler-dispatcher",
        "missing dispatcher"
      );
      return {
        due_count: 2,
        dispatched_count: 0,
        blocked_reason: "P12.2 dispatch not implemented",
      };
    },
  };
  const runner = new SchedulerRunner({
    service,
    sessionDispatcher: { marker: "scheduler-dispatcher" },
    intervalMs: 250,
    clock: () => new Date("2026-05-21T00:00:00.000Z"),
    setTimeoutFn: (fn, ms) => {
      const handle = {
        fn,
        ms,
        unrefCalled: false,
        unref() {
          this.unrefCalled = true;
        },
      };
      timerHandles.push(handle);
      return handle;
    },
    clearTimeoutFn: (handle) => {
      clearedTimerHandles.push(handle);
    },
  });
  const started = runner.start();
  assert(started.running === true, "runner should be running after start");
  assert(started.timer_count === 1, "runner should have exactly one timer");
  assert(
    started.per_row_timers === false,
    "runner must not use per-row timers"
  );
  runner.start();
  assert(timerHandles.length === 1, "runner start should be idempotent");
  assert(timerHandles[0].unrefCalled === true, "runner timer should unref");
  const tickResult = await runner.tick();
  assert(
    tickResult.blocked_reason === "P12.2 dispatch not implemented",
    "skeleton runner should not dispatch provider messages"
  );
  assert(
    runner.getLifecycleState().timer_count === 1,
    "manual tick should not create another lifecycle timer"
  );
  const stopped = runner.stop();
  assert(stopped.running === false, "runner should stop");
  assert(stopped.timer_count === 0, "runner should clear lifecycle timer");
  assert(
    clearedTimerHandles.length === 1,
    "runner should clear exactly one lifecycle timer"
  );
});

test("scheduler rule model computes daily weekly monthly and once times", () => {
  const daily = normalizeScheduleRule({
    type: "daily",
    time: "09:30",
    timezone: "UTC",
  });
  assert(daily.time === "09:30", "daily rule should normalize time");
  assert(
    computeNextScheduleRunAt(daily, {
      after: "2026-05-21T08:00:00.000Z",
    }) === "2026-05-21T09:30:00.000Z",
    "daily rule should choose same-day future time"
  );
  assert(
    computeNextScheduleRunAt(daily, {
      after: "2026-05-21T10:00:00.000Z",
    }) === "2026-05-22T09:30:00.000Z",
    "daily rule should roll to next day without catch-up"
  );

  const everyTuesday = normalizeScheduleRule({
    type: "weekly",
    weekday: "tuesday",
    time: "09:15",
    timezone: "UTC",
  });
  assert(
    everyTuesday.weekdays.length === 1 && everyTuesday.weekdays[0] === 2,
    "expected Tuesday weekday normalization"
  );
  assert(
    computeNextScheduleRunAt(everyTuesday, {
      after: "2026-05-18T12:00:00.000Z",
    }) === "2026-05-19T09:15:00.000Z",
    "weekly Tuesday should select the next Tuesday"
  );
  const selectedWeekday = normalizeScheduleRule({
    type: "weekly",
    selected_weekdays: ["friday"],
    time: "17:00",
    timezone: "UTC",
  });
  assert(
    selectedWeekday.weekdays[0] === 5,
    "selected weekday should normalize Friday"
  );
  const monthly = normalizeScheduleRule({
    type: "monthly",
    day_of_month: 31,
    time: "09:45",
    timezone: "UTC",
  });
  assert(
    monthly.day_of_month === 31,
    "monthly rule should normalize day of month"
  );
  assert(
    computeNextScheduleRunAt(monthly, {
      after: "2026-01-31T10:00:00.000Z",
    }) === "2026-02-28T09:45:00.000Z",
    "monthly day 31 should use the next month end when that month has no 31st"
  );
  const once = normalizeScheduleRule({
    type: "once",
    at: "2026-05-22T10:30:00.000Z",
    timezone: "UTC",
  });
  assert(
    computeNextScheduleRunAt(once, {
      after: "2026-05-21T10:30:00.000Z",
    }) === "2026-05-22T10:30:00.000Z",
    "once rule should keep future explicit datetime"
  );
  assert(
    computeNextScheduleRunAt(once, {
      after: "2026-05-23T00:00:00.000Z",
    }) === null,
    "once rule should not catch up after the explicit date has passed"
  );

  const losAngelesDaily = normalizeScheduleRule({
    type: "daily",
    time: "09:30",
    timezone: "America/Los_Angeles",
  });
  assert(
    computeNextScheduleRunAt(losAngelesDaily, {
      after: "2026-05-21T15:00:00.000Z",
    }) === "2026-05-21T16:30:00.000Z",
    "Host timezone should convert local 09:30 to UTC"
  );
  assert(
    serializeScheduleRuleForSummary(losAngelesDaily).catch_up_burst === false,
    "rule summary must record no catch-up burst semantics"
  );
});

test("P031 portable scheduler timezone normalization preserves Browser Root wall-clock schedules", () => {
  const configDir = mkdtempSync(
    join(tmpdir(), "oysterun-p031-scheduler-timezone-")
  );
  const agentFolder = join(configDir, "portable-agent");
  mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
  const hostTimezone = "UTC";
  const now = "2026-07-21T00:00:00.000Z";
  const setupSnapshot = {
    provider: "claude",
    model: "opus",
    reasoning_effort: "high",
    permission_mode: "bypassPermissions",
  };
  const makeSchedule = ({
    id,
    rule,
    timezone,
    nextRunAt = "2026-07-20T03:30:00.000Z",
  }) => ({
    id,
    agent_id: "portable-agent",
    created_by: "test",
    command_text: `Run ${id}`,
    enabled: true,
    status: "active",
    next_run_at: nextRunAt,
    timezone,
    schedule_rule: {
      ...rule,
      timezone,
    },
    setup_snapshot: setupSnapshot,
    metadata: {
      timezone,
      schedule_rule: {
        ...rule,
        timezone,
      },
      target_binding: {
        kind: "setup_snapshot",
        agent_id: "portable-agent",
        setup_snapshot: setupSnapshot,
      },
    },
    created_at: "2026-07-20T00:00:00.000Z",
    updated_at: "2026-07-20T00:00:00.000Z",
  });
  const portablePath = join(agentFolder, ".oysterun", "schedulers.json");
  const beforePayload = {
    version: 1,
    schedulers: [
      makeSchedule({
        id: "daily-taipei",
        timezone: "Asia/Taipei",
        rule: { type: "daily", time: "11:30" },
      }),
      makeSchedule({
        id: "weekly-la",
        timezone: "America/Los_Angeles",
        rule: {
          type: "weekly",
          selected_weekdays: ["friday"],
          time: "17:00",
        },
      }),
      makeSchedule({
        id: "monthly-tokyo",
        timezone: "Asia/Tokyo",
        rule: { type: "monthly", day_of_month: 31, time: "08:05" },
      }),
      makeSchedule({
        id: "once-absolute",
        timezone: "Asia/Taipei",
        rule: { type: "once", at: "2026-08-01T04:15:00.000Z" },
        nextRunAt: "2026-08-01T04:15:00.000Z",
      }),
      makeSchedule({
        id: "already-host",
        timezone: hostTimezone,
        rule: { type: "daily", time: "06:45" },
        nextRunAt: "2026-07-21T06:45:00.000Z",
      }),
    ],
  };
  writeFileSync(portablePath, `${JSON.stringify(beforePayload, null, 2)}\n`);

  const result = normalizePortableSchedulerDefinitionsToHostTimezone(
    agentFolder,
    {
      hostTimezone,
      source: "p031_beta_host_boundary_test",
      now,
    }
  );
  const afterPayload = readPortableSchedulersFile(agentFolder);
  const byId = Object.fromEntries(
    afterPayload.schedulers.map((schedule) => [schedule.id, schedule])
  );
  assert(
    result.corrected_count === 4,
    `expected four timezone corrections, got ${result.corrected_count}`
  );
  assert(
    !result.corrections.some(
      (correction) => correction.schedule_id === "already-host"
    ),
    "matching Host timezone schedule must not produce a correction"
  );
  for (const id of [
    "daily-taipei",
    "weekly-la",
    "monthly-tokyo",
    "once-absolute",
  ]) {
    const schedule = byId[id];
    assert(schedule.timezone === hostTimezone, `${id} top timezone changed`);
    assert(
      schedule.schedule_rule.timezone === hostTimezone,
      `${id} rule timezone changed`
    );
    assert(
      schedule.metadata.timezone === hostTimezone &&
        schedule.metadata.schedule_rule.timezone === hostTimezone,
      `${id} metadata timezone changed`
    );
  }
  assert(
    byId["daily-taipei"].schedule_rule.time === "11:30",
    "daily wall-clock time must be preserved"
  );
  assert(
    byId["weekly-la"].schedule_rule.selected_weekdays[0] === "friday" &&
      byId["weekly-la"].schedule_rule.time === "17:00",
    "weekly selected weekday and time must be preserved"
  );
  assert(
    byId["monthly-tokyo"].schedule_rule.day_of_month === 31 &&
      byId["monthly-tokyo"].schedule_rule.time === "08:05",
    "monthly day and time must be preserved"
  );
  assert(
    byId["daily-taipei"].next_run_at === "2026-07-21T11:30:00.000Z",
    `daily next_run_at should be recomputed under UTC, got ${
      byId["daily-taipei"].next_run_at
    }`
  );
  assert(
    byId["weekly-la"].next_run_at === "2026-07-24T17:00:00.000Z",
    `weekly next_run_at should be recomputed under UTC, got ${
      byId["weekly-la"].next_run_at
    }`
  );
  assert(
    byId["monthly-tokyo"].next_run_at === "2026-07-31T08:05:00.000Z",
    `monthly next_run_at should be recomputed under UTC, got ${
      byId["monthly-tokyo"].next_run_at
    }`
  );
  assert(
    byId["once-absolute"].schedule_rule.at ===
      "2026-08-01T04:15:00.000Z" &&
      byId["once-absolute"].next_run_at === "2026-08-01T04:15:00.000Z",
    "once absolute timestamp and next_run_at must be preserved"
  );
  assert(
    byId["already-host"].next_run_at === "2026-07-21T06:45:00.000Z" &&
      byId["already-host"].updated_at === "2026-07-20T00:00:00.000Z",
    "matching Host timezone schedule must remain unchanged"
  );
  const dailyCorrection = result.corrections.find(
    (correction) => correction.schedule_id === "daily-taipei"
  );
  assert(
    dailyCorrection?.old_timezone === "Asia/Taipei" &&
      dailyCorrection.host_timezone === hostTimezone &&
      dailyCorrection.time_preserved === "11:30" &&
      dailyCorrection.portable_file_path === realpathSync(portablePath),
    "correction summary must include old/new timezone, preserved time, and file path"
  );

  const stableAfter = JSON.stringify(afterPayload);
  const idempotent = normalizePortableSchedulerDefinitionsToHostTimezone(
    agentFolder,
    {
      hostTimezone,
      source: "p031_beta_host_boundary_test",
      now,
    }
  );
  assert(
    idempotent.corrected_count === 0 &&
      JSON.stringify(readPortableSchedulersFile(agentFolder)) === stableAfter,
    "second normalization should be idempotent"
  );

  if (process.env.P031_BETA_EVIDENCE_DIR) {
    mkdirSync(process.env.P031_BETA_EVIDENCE_DIR, { recursive: true });
    writeFileSync(
      join(process.env.P031_BETA_EVIDENCE_DIR, "p031_beta_before_schedulers.json"),
      `${JSON.stringify(beforePayload, null, 2)}\n`
    );
    writeFileSync(
      join(process.env.P031_BETA_EVIDENCE_DIR, "p031_beta_after_schedulers.json"),
      `${JSON.stringify(afterPayload, null, 2)}\n`
    );
    writeFileSync(
      join(process.env.P031_BETA_EVIDENCE_DIR, "p031_beta_correction_summary.json"),
      `${JSON.stringify({ result, idempotent }, null, 2)}\n`
    );
  }

  rmSync(configDir, { recursive: true, force: true });
});

test("P031 Browser Root refresh normalizes newly discovered scheduler folders", () => {
  const configDir = mkdtempSync(
    join(tmpdir(), "oysterun-p031-browser-root-refresh-")
  );
  const browserRoot = join(configDir, "BrowserRoot");
  const agentFolder = join(browserRoot, "downloaded-agent");
  mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
  const projects = [];
  const store = new SchedulerStore({
    configDir,
    clock: () => new Date("2026-07-21T00:00:00.000Z"),
  });
  const service = new SchedulerService({
    store,
    clock: () => new Date("2026-07-21T00:00:00.000Z"),
    getBrowserRootProjects: () => projects,
  });
  const setupSnapshot = {
    provider: "claude",
    model: "opus",
    reasoning_effort: "high",
    permission_mode: "bypassPermissions",
  };
  const beforePayload = {
    version: 1,
    schedulers: [
      {
        id: "browser-root-refresh-schedule",
        agent_id: "downloaded-agent",
        created_by: "downloaded-portable-agent",
        command_text: "Run Browser Root refresh proof",
        enabled: true,
        status: "active",
        next_run_at: "2026-07-20T03:30:00.000Z",
        timezone: "Asia/Taipei",
        schedule_rule: {
          type: "daily",
          time: "11:30",
          timezone: "Asia/Taipei",
          missed_run_policy: "skip_without_catch_up",
        },
        setup_snapshot: setupSnapshot,
        metadata: {
          timezone: "Asia/Taipei",
          schedule_rule: {
            type: "daily",
            time: "11:30",
            timezone: "Asia/Taipei",
            missed_run_policy: "skip_without_catch_up",
          },
          target_binding: {
            kind: "setup_snapshot",
            agent_id: "downloaded-agent",
            setup_snapshot: setupSnapshot,
          },
        },
        created_at: "2026-07-20T00:00:00.000Z",
        updated_at: "2026-07-20T00:00:00.000Z",
      },
    ],
  };
  writeFileSync(
    join(agentFolder, ".oysterun", "schedulers.json"),
    `${JSON.stringify(beforePayload, null, 2)}\n`
  );
  try {
    assert(
      service.normalizeBrowserRootPortableSchedules({
        hostTimezone: "UTC",
      }).timezone_correction_count === 0,
      "unknown folder should not be normalized before Browser Root discovery"
    );
    projects.push({
      project_id: "downloaded-agent",
      agent_folder: agentFolder,
    });
    const imported = service.normalizeBrowserRootPortableSchedules({
      hostTimezone: "UTC",
    });
    const afterPayload = readPortableSchedulersFile(agentFolder);
    const schedule = afterPayload.schedulers[0];
    assert(
      imported.status ===
        "browser_root_portable_scheduler_timezone_normalized" &&
        imported.timezone_correction_count === 1,
      "Browser Root refresh should report timezone correction for newly discovered portable folders"
    );
    assert(
      schedule.timezone === "UTC" &&
        schedule.schedule_rule.timezone === "UTC" &&
        schedule.metadata.timezone === "UTC" &&
        schedule.metadata.schedule_rule.timezone === "UTC",
      "Browser Root refresh must normalize all existing timezone fields"
    );
    assert(
      schedule.schedule_rule.time === "11:30" &&
        schedule.next_run_at === "2026-07-21T11:30:00.000Z",
      "Browser Root refresh must preserve wall-clock time and recompute derived next_run_at"
    );
    const dashboardSchedules = service.listHostSchedulesForDashboard();
    assert(
      dashboardSchedules.some(
        (entry) =>
          entry.id === "browser-root-refresh-schedule" &&
          entry.rule.timezone === "UTC" &&
          entry.rule.time === "11:30"
      ),
      "Browser Root refresh should make the newly imported folder visible to scheduler listing"
    );
    if (process.env.P031_BETA_EVIDENCE_DIR) {
      mkdirSync(process.env.P031_BETA_EVIDENCE_DIR, { recursive: true });
      writeFileSync(
        join(
          process.env.P031_BETA_EVIDENCE_DIR,
          "p031_beta_browser_root_unknown_before.json"
        ),
        `${JSON.stringify(beforePayload, null, 2)}\n`
      );
      writeFileSync(
        join(
          process.env.P031_BETA_EVIDENCE_DIR,
          "p031_beta_browser_root_unknown_after.json"
        ),
        `${JSON.stringify(afterPayload, null, 2)}\n`
      );
      writeFileSync(
        join(
          process.env.P031_BETA_EVIDENCE_DIR,
          "p031_beta_browser_root_unknown_import_result.json"
        ),
        `${JSON.stringify(imported, null, 2)}\n`
      );
    }
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("scheduler service creates redacted Host schedule targets without browser or Matrix ownership", () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-host-schedule-"));
  const store = new SchedulerStore({
    configDir,
    clock: () => new Date("2026-05-21T08:00:00.000Z"),
  });
  const service = new SchedulerService({
    getBrowserRootProjects: portableSchedulerFixtureProjects,
    store,
    clock: () => new Date("2026-05-21T08:00:00.000Z"),
  });
  try {
    const agentFolder = join(configDir, "agent-scheduled");
    const created = service.createHostSchedule({
      targetBinding: makePortableSchedulerTarget({
        agentId: "agent-scheduled",
        agentFolder,
        provider: "claude",
        model: "opus",
        permissionMode: "plan",
      }),
      agentId: "agent-scheduled",
      createdBy: "host-owner",
      prompt: "run private scheduled prompt with token=abc123",
      rule: { type: "daily", time: "09:00", timezone: "UTC" },
    });
    assert(
      created.schedule.schedule_kind === "host_schedule",
      "P12.4 schedule must be distinct from interval loop rows"
    );
    assert(
      created.schedule.next_run_at === "2026-05-21T09:00:00.000Z",
      `unexpected next run ${created.schedule.next_run_at}`
    );
    assert(
      created.schedule.target_binding.setup_snapshot_present === true &&
        created.schedule.target_binding.session_setup_record_id_present ===
          false,
      "portable setup snapshot target binding should be recorded as redacted presence without source setup ids"
    );
    assert(
      created.schedule.host_session.host_session_id_redacted === true &&
        created.schedule.host_session.raw_host_session_id_returned === false &&
        created.schedule.agent.agent_id_redacted === true &&
        created.schedule.agent.raw_agent_id_returned === false &&
        !Object.prototype.hasOwnProperty.call(
          created.schedule,
          "host_session_id"
        ) &&
        !Object.prototype.hasOwnProperty.call(created.schedule, "agent_id"),
      "Host schedule serialization must not return raw target ids through host_session_id or agent_id"
    );
    const serializedJson = JSON.stringify(created);
    assert(
        !serializedJson.includes("private scheduled prompt") &&
        !serializedJson.includes("token=abc123") &&
        !serializedJson.includes("setup-secret-1") &&
        !serializedJson.includes("agent-scheduled") &&
        !serializedJson.includes("opus") &&
        !serializedJson.includes(agentFolder) &&
        created.schedule.input_text_redacted === true,
      "Host schedule API serialization leaked prompt, target id, agent id, or setup fields"
    );
    assert(
      created.schedule.browser_local_storage_owner === false &&
        created.schedule.matrix_db_owner === false &&
        created.schedule.storage_owner ===
          "agent_folder_oysterun_schedulers_json",
      "P72 scheduler truth must stay agent-folder owned without browser or Matrix storage"
    );
    const portableFile = readPortableSchedulersFile(agentFolder);
    assert(
      portableFile.schedulers.length === 1 &&
        portableFile.schedulers[0].setup_snapshot.provider === "claude" &&
        !JSON.stringify(portableFile).includes(agentFolder) &&
        !JSON.stringify(portableFile).includes("setup-secret-1"),
      "portable schedulers.json should persist copied setup_snapshot without machine paths or source setup ids"
    );
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

await testAsync(
  "scheduler service redacts saved and setup target identifiers from Host schedule API output and run summaries",
  async () => {
    const configDir = mkdtempSync(
      join(tmpdir(), "oysterun-host-schedule-redaction-")
    );
    const store = new SchedulerStore({
      configDir,
      clock: () => new Date("2026-05-21T08:00:00.000Z"),
    });
    const service = new SchedulerService({
      getBrowserRootProjects: portableSchedulerFixtureProjects,
      store,
      clock: () => new Date("2026-05-21T08:00:00.000Z"),
    });
    const assertNoLeak = (value, forbiddenTokens, label) => {
      const serialized = JSON.stringify(value);
      for (const token of forbiddenTokens) {
        assert(!serialized.includes(token), `${label} leaked ${token}`);
      }
    };
    try {
      // P72: a portable schedule's agent identity is its project, derived from the folder.
      const savedAgentId = "saved-redaction-agent";
      const savedSessionId = "saved-session-secret-redaction";
      const savedAgentFolder = join(configDir, "saved-redaction-agent");
      const savedPrompt = "saved prompt token should stay private";
      const saved = service.createHostSchedule({
        targetBinding: makePortableSchedulerTarget({
          agentId: savedAgentId,
          agentFolder: savedAgentFolder,
          provider: "claude",
          model: "opus",
        }),
        agentId: savedAgentId,
        createdBy: "host-owner",
        prompt: savedPrompt,
        rule: { type: "daily", time: "09:00", timezone: "UTC" },
      });
      assert(
        !Object.prototype.hasOwnProperty.call(
          saved.schedule,
          "host_session_id"
        ) &&
          !Object.prototype.hasOwnProperty.call(saved.schedule, "agent_id") &&
          saved.schedule.host_session.host_session_id_redacted === true &&
          saved.schedule.agent.agent_id_redacted === true &&
          saved.schedule.agent.raw_agent_id_returned === false,
        "saved-session Host schedule must redact top-level host_session_id and agent_id"
      );
      assertNoLeak(
        saved,
        [savedAgentId, savedSessionId, savedAgentFolder, savedPrompt],
        "saved-session created serialization"
      );
      await service.drainDueSchedules({
        now: "2026-05-21T09:01:00.000Z",
        dispatcher: {
          async dispatchHostScheduleAcpTransient({ targetBinding, text }) {
            assert(
              targetBinding.kind === "setup_snapshot" && text === savedPrompt,
              "expected copied setup snapshot ACP session runtime boundary"
            );
            return {
              ok: false,
              log_summary: `provider unavailable for ${savedAgentId} ${savedAgentFolder} and ${savedPrompt}`,
            };
          },
        },
      });
      const failedSaved = service.serializeHostScheduleForApi(
        service.requireHostSchedule(saved.schedule.id)
      );
      assertNoLeak(
        failedSaved,
        [savedAgentId, savedSessionId, savedAgentFolder, savedPrompt],
        "saved-session failed run summary"
      );
      assert(
        failedSaved.last_error_summary.includes("[redacted]"),
        "saved-session run summary should retain redacted error context"
      );

      // P72: a portable schedule's agent identity is its project, derived from the folder.
      const setupAgentId = "setup-redaction-agent";
      const setupRecordId = "setup-record-secret-redaction";
      const setupProvider = "codex";
      const setupModel = "gpt-5-codex";
      const setupAgentFolder = join(configDir, "setup-redaction-agent");
      const setupPrompt = "setup prompt token should stay private";
      const setup = service.createHostSchedule({
        targetBinding: makePortableSchedulerTarget({
          agentId: setupAgentId,
          agentFolder: setupAgentFolder,
          provider: setupProvider,
          model: setupModel,
          permissionMode: "plan",
        }),
        agentId: setupAgentId,
        createdBy: "host-owner",
        prompt: setupPrompt,
        rule: { type: "daily", time: "10:00", timezone: "UTC" },
      });
      assertNoLeak(
        setup,
        [
          setupAgentId,
          setupRecordId,
          setupProvider,
          setupModel,
          setupAgentFolder,
          setupPrompt,
        ],
        "session-setup created serialization"
      );
      await service.drainDueSchedules({
        now: "2026-05-21T10:01:00.000Z",
        dispatcher: {
          async dispatchHostScheduleDirect({ targetBinding, text }) {
            assert(
              targetBinding.kind === "setup_snapshot" &&
                text === setupPrompt,
              "expected setup direct provider boundary"
            );
            return {
              ok: false,
              log_summary: `setup ${setupAgentId} ${setupProvider} ${setupModel} ${setupAgentFolder} ${setupPrompt} unavailable`,
            };
          },
        },
      });
      const failedSetup = service.serializeHostScheduleForApi(
        service.requireHostSchedule(setup.schedule.id)
      );
      // P557: identifiers and the prompt stay hidden; ordinary Session Setup values
      // (provider, model, project folder) are not secrets and may appear.
      assertNoLeak(
        failedSetup,
        [setupAgentId, setupRecordId, setupPrompt],
        "session-setup failed run summary"
      );
      assert(
        failedSetup.last_error_summary.includes("[redacted]") &&
          failedSetup.last_error_summary.includes(` ${setupProvider} ${setupModel} `) &&
          failedSetup.target_binding.setup_snapshot_present === true &&
          failedSetup.target_binding.session_setup_record_id_present === false,
        "session-setup summary should keep copied setup snapshot presence flags only"
      );
    } finally {
      store.close();
      rmSync(configDir, { recursive: true, force: true });
    }
  }
);

test("scheduler dashboard UI CRUD exposes editable Host schedule fields without changing generic redaction", () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-host-schedule-ui-"));
  const store = new SchedulerStore({
    configDir,
    clock: () => new Date("2026-05-21T08:00:00.000Z"),
  });
  const service = new SchedulerService({
    getBrowserRootProjects: portableSchedulerFixtureProjects,
    store,
    clock: () => new Date("2026-05-21T08:00:00.000Z"),
  });
  const forbiddenTokens = [
    "saved-session-ui-secret",
    "agent-ui-secret",
    "dashboard scheduled prompt secret",
    "dashboard text-only prompt secret",
  ];
  const assertNoLeak = (value, label) => {
    const serialized = JSON.stringify(value);
    for (const token of forbiddenTokens) {
      assert(!serialized.includes(token), `${label} leaked ${token}`);
    }
  };
  try {
    const agentFolder = join(configDir, "agent-ui-secret-folder");
    const created = service.createHostScheduleForDashboard({
      targetBinding: makePortableSchedulerTarget({
        agentId: "agent-ui-secret",
        agentFolder,
      }),
      agentId: "agent-ui-secret",
      createdBy: "dashboard-admin",
      prompt: "dashboard scheduled prompt secret",
      rule: { type: "daily", time: "09:00", timezone: "UTC" },
      enabled: false,
    });
    assert(
      created.schedule.enabled === false &&
        created.schedule.status === "paused",
      "dashboard-created Host schedule should preserve disabled state"
    );
    assert(
      created.schedule.command_text === "dashboard scheduled prompt secret" &&
        created.schedule.editable_target_binding.kind === "setup_snapshot" &&
        created.schedule.editable_target_binding.setup_snapshot.agent_folder ===
          agentFolder,
      "authenticated dashboard UI serialization should expose copied setup snapshot fields"
    );
    const genericCreated = service.serializeHostScheduleForApi(
      service.requireHostSchedule(created.schedule.id)
    );
    assertNoLeak(genericCreated, "generic Host schedule serialization");

    const listed = service.listHostSchedulesForDashboard();
    assert(
      listed.length === 1 && listed[0].id === created.schedule.id,
      "dashboard list should include the Host schedule row"
    );

    const updated = service.updateHostScheduleForDashboard({
      scheduleId: created.schedule.id,
      targetBinding: makePortableSchedulerTarget({
        agentId: "agent-ui-secret",
        agentFolder,
      }),
      agentId: "agent-ui-secret",
      prompt: "dashboard scheduled prompt secret",
      rule: {
        type: "weekly",
        weekday: "tuesday",
        time: "10:00",
        timezone: "UTC",
      },
      enabled: true,
    });
    assert(
        updated.schedule.enabled === true &&
        updated.schedule.status === "active" &&
        updated.schedule.editable_rule.type === "weekly" &&
        updated.schedule.editable_target_binding.kind === "setup_snapshot",
      "dashboard update should preserve edited rule, target, and enabled state"
    );
    const beforeTextOnlyUpdate = service.requireHostSchedule(
      created.schedule.id
    );
    const textOnlyUpdated = service.updateHostScheduleForDashboard({
      scheduleId: created.schedule.id,
      prompt: "dashboard text-only prompt secret",
    });
    assert(
      textOnlyUpdated.schedule.command_text ===
        "dashboard text-only prompt secret" &&
        textOnlyUpdated.schedule.enabled === true &&
        textOnlyUpdated.schedule.status === "active" &&
        textOnlyUpdated.schedule.editable_rule.type === "weekly" &&
        textOnlyUpdated.schedule.editable_rule.time === "10:00" &&
        textOnlyUpdated.schedule.editable_target_binding.kind ===
          "setup_snapshot" &&
        textOnlyUpdated.schedule.editable_target_binding.setup_snapshot
          .agent_folder === agentFolder &&
        service.requireHostSchedule(created.schedule.id).next_run_at ===
          beforeTextOnlyUpdate.next_run_at,
      "dashboard text-only update should preserve target, rule, enabled status, and next run"
    );
    assertNoLeak(
      service.serializeHostScheduleForApi(
        service.requireHostSchedule(created.schedule.id)
      ),
      "updated generic Host schedule serialization"
    );

    let createRunningSessionError = null;
    try {
      service.createHostScheduleForDashboard({
        targetBinding: {
          kind: "running_session",
          host_session_id: "running-session-ui-secret",
          agent_id: "agent-ui-secret",
        },
        hostSessionId: "running-session-ui-secret",
        agentId: "agent-ui-secret",
        createdBy: "dashboard-admin",
        prompt: "dashboard forbidden running session prompt",
        rule: { type: "daily", time: "09:00", timezone: "UTC" },
        enabled: true,
      });
    } catch (err) {
      createRunningSessionError = err;
    }
    assert(
      createRunningSessionError?.message ===
        "outside_scheduler_running_session_target_forbidden",
      "outside Scheduler create must reject running_session targets"
    );

    let updateRunningSessionError = null;
    try {
      service.updateHostScheduleForDashboard({
        scheduleId: created.schedule.id,
        targetBinding: {
          kind: "running_session",
          host_session_id: "running-session-ui-secret",
          agent_id: "agent-ui-secret",
        },
        hostSessionId: "running-session-ui-secret",
        agentId: "agent-ui-secret",
        prompt: "dashboard forbidden running session update",
        rule: { type: "daily", time: "09:00", timezone: "UTC" },
        enabled: true,
      });
    } catch (err) {
      updateRunningSessionError = err;
    }
    assert(
      updateRunningSessionError?.message ===
        "outside_scheduler_running_session_target_forbidden",
      "outside Scheduler update must reject running_session targets"
    );

    const deleted = service.deleteHostScheduleForDashboard({
      scheduleId: created.schedule.id,
    });
    assert(
      deleted.status === "deleted" &&
        service.listHostSchedulesForDashboard().length === 0,
      "dashboard delete should remove the Host schedule"
    );
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P72 portable scheduler cannot bootstrap unknown Host folders through memory", () => {
  const configDir = mkdtempSync(
    join(tmpdir(), "oysterun-host-schedule-known-folder-")
  );
  const store = new SchedulerStore({
    configDir,
    clock: () => new Date("2026-05-21T08:00:00.000Z"),
  });
  const knownFolder = join(configDir, "known-agent-folder");
  const unknownFolder = join(configDir, "unknown-existing-agent-folder");
  mkdirSync(knownFolder, { recursive: true });
  mkdirSync(unknownFolder, { recursive: true });
  const service = new SchedulerService({
    store,
    clock: () => new Date("2026-05-21T08:00:00.000Z"),
    getBrowserRootProjects: () => [
      { project_id: "known-agent", agent_folder: knownFolder },
    ],
  });
  try {
    let unknownCreateError = null;
    try {
      service.createHostScheduleForDashboard({
        targetBinding: makePortableSchedulerTarget({
          agentId: "unknown-agent",
          agentFolder: unknownFolder,
        }),
        agentId: "unknown-agent",
        createdBy: "dashboard-admin",
        prompt: "unknown folder create should fail",
        rule: { type: "daily", time: "09:00", timezone: "UTC" },
        enabled: true,
      });
    } catch (err) {
      unknownCreateError = err;
    }
    assert(
      unknownCreateError?.code ===
        "scheduler_agent_folder_not_browser_root_project",
      "portable schedule create must reject folders outside Browser Root authority"
    );
    assert(
      !existsSync(join(unknownFolder, ".oysterun", "schedulers.json")),
      "unknown create must not write schedulers.json before Host-known folder validation"
    );

    const created = service.createHostScheduleForDashboard({
      targetBinding: makePortableSchedulerTarget({
        agentId: "known-agent",
        agentFolder: knownFolder,
      }),
      agentId: "known-agent",
      createdBy: "dashboard-admin",
      prompt: "known folder schedule",
      rule: { type: "daily", time: "09:00", timezone: "UTC" },
      enabled: true,
    });

    let unknownMoveError = null;
    try {
      service.updateHostScheduleForDashboard({
        scheduleId: created.schedule.id,
        targetBinding: makePortableSchedulerTarget({
          agentId: "known-agent",
          agentFolder: unknownFolder,
        }),
        agentId: "known-agent",
        prompt: "unknown folder move should fail",
        rule: { type: "daily", time: "10:00", timezone: "UTC" },
        enabled: true,
      });
    } catch (err) {
      unknownMoveError = err;
    }
    assert(
      unknownMoveError?.code ===
        "scheduler_agent_folder_not_browser_root_project",
      "portable schedule update must reject moves outside Browser Root authority"
    );
    assert(
      !existsSync(join(unknownFolder, ".oysterun", "schedulers.json")),
      "unknown update move must not write schedulers.json outside the Host-known folder set"
    );
    const knownFile = readPortableSchedulersFile(knownFolder);
    assert(
      knownFile.schedulers.length === 1 &&
        !JSON.stringify(knownFile).includes(unknownFolder),
      "failed unknown-folder update must preserve the original known-folder portable definition"
    );
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P026 Browser Root scheduler rows use shared setup snapshot contract", () => {
  const configDir = mkdtempSync(
    join(tmpdir(), "oysterun-demo-scheduler-contract-")
  );
  const agentFolder = join(configDir, "oysterun-github-tracker");
  mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
  const store = new SchedulerStore({
    configDir,
    clock: () => new Date("2026-07-11T08:00:00.000Z"),
  });
  const service = new SchedulerService({
    store,
    clock: () => new Date("2026-07-11T08:00:00.000Z"),
    getBrowserRootProjects: () => [
      { project_id: "oysterun-github-tracker", agent_folder: agentFolder },
    ],
  });
  const writeSchedulers = (setupSnapshot) => {
    writeFileSync(
      join(agentFolder, ".oysterun", "schedulers.json"),
      JSON.stringify(
        {
          version: 1,
          schedulers: [
            {
              id: "contract-schedule",
              agent_id: "oysterun-github-tracker",
              created_by: "test",
              command_text: "Run scheduler contract test",
              enabled: true,
              status: "active",
              schedule_rule: {
                type: "daily",
                time: "11:30",
                timezone: "Asia/Taipei",
                missed_run_policy: "skip_without_catch_up",
              },
              setup_snapshot: {
                ...setupSnapshot,
              },
            },
          ],
        },
        null,
        2
      )
    );
  };
  const expectInvalid = (setupSnapshot, expectedMessage) => {
    writeSchedulers(setupSnapshot);
    const rows = service.listHostSchedulesForDashboard();
    const failedRow = rows.find((row) => row.id === "contract-schedule");
    assert(
      failedRow?.status === "failed" &&
        failedRow?.portable_scheduler_validation_error?.includes(expectedMessage),
      `expected invalid scheduler snapshot to fail with ${expectedMessage}, got ${
        failedRow?.portable_scheduler_validation_error || "no error"
      }`
    );
  };

  try {
    writeSchedulers({
      provider: "claude",
      model: "opus",
      reasoning_effort: "high",
      permission_mode: "bypassPermissions",
    });
    const validation = service.listHostSchedulesForDashboard();
    const validRow = validation.find((row) => row.id === "contract-schedule");
    assert(
      validation.length === 1 &&
        validRow?.status === "active" &&
        validRow?.editable_target_binding?.setup_snapshot?.model === "opus" &&
        validRow?.editable_target_binding?.setup_snapshot?.permission_mode ===
          "bypassPermissions" &&
        validRow?.editable_target_binding?.setup_snapshot?.agent_folder ===
          agentFolder &&
        validRow?.editable_target_binding?.setup_snapshot?.cwd === agentFolder,
      "Browser Root scheduler definition must preserve provider proof and inject its discovered folder at runtime"
    );

    expectInvalid(
      {
        provider: "claude",
        reasoning_effort: "high",
        permission_mode: "bypassPermissions",
      },
      "setup_snapshot.model"
    );
    expectInvalid(
      {
        provider: "claude",
        model: "opus",
        permission_mode: "bypassPermissions",
      },
      "setup_snapshot.reasoning_effort"
    );
    expectInvalid(
      {
        provider: "claude",
        model: "opus",
        reasoning_effort: "high",
        approval_policy: "never",
      },
      "setup_snapshot.permission_mode"
    );
    expectInvalid(
      {
        provider: "codex",
        model: "gpt-5.5",
        reasoning_effort: "max",
      },
      "setup_snapshot.approval_policy"
    );
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

await testAsync(
  "scheduler service dispatches Host schedule setup targets through direct provider runner",
  async () => {
    const configDir = mkdtempSync(
      join(tmpdir(), "oysterun-host-schedule-run-")
    );
    const store = new SchedulerStore({
      configDir,
      clock: () => new Date("2026-05-21T08:00:00.000Z"),
    });
    const service = new SchedulerService({
      getBrowserRootProjects: portableSchedulerFixtureProjects,
      store,
      clock: () => new Date("2026-05-21T08:00:00.000Z"),
    });
    const directRuns = [];
    try {
      const agentFolder = join(configDir, "agent-scheduled-folder");
      const created = service.createHostScheduleForDashboard({
        targetBinding: makePortableSchedulerTarget({
          agentId: "agent-scheduled",
          agentFolder,
          provider: "codex",
          model: "gpt-5-codex",
          approvalPolicy: "never",
        }),
        agentId: "agent-scheduled",
        createdBy: "host-owner",
        prompt: "scheduled prompt through normal path",
        rule: { type: "daily", time: "09:00", timezone: "UTC" },
      });
      const result = await service.drainDueSchedules({
        now: "2026-05-21T09:05:00.000Z",
        dispatcher: {
          async dispatchHostScheduleDirect(payload) {
            assert(
              payload.targetBinding.kind === "setup_snapshot",
              "expected copied setup snapshot target"
            );
            const running = service.serializeHostScheduleForApi(
              service.requireHostSchedule(created.schedule.id)
            );
            assert(
              running.last_status === "claimed" &&
                running.last_outcome === "running",
              "scheduled direct provider run should be visible as a claimed running row before completion"
            );
            directRuns.push(payload);
            return {
              ok: true,
              message_id: payload.messageId,
              provider: "codex",
              command_label: "codex exec",
              host_dispatch_path: "schedulerDirectProviderRunner.codex exec",
              exit_code: 0,
              signal: null,
              log_summary: "codex exec completed",
            };
          },
        },
      });
      assert(
        result.dispatched_count === 1,
        "expected one Host schedule dispatch"
      );
      assert(directRuns.length === 1, "expected one direct provider run");
      assert(
        /^scheduler_host_/.test(directRuns[0].messageId),
        `unexpected scheduled message id ${directRuns[0].messageId}`
      );
      assert(
        directRuns[0].text === "scheduled prompt through normal path",
        "dispatch should use stored scheduled prompt"
      );
      const updated = service.requireHostSchedule(created.schedule.id);
      assert(
        updated.next_run_at === "2026-05-22T09:00:00.000Z",
        `expected next daily run without catch-up burst, got ${updated.next_run_at}`
      );
      const serialized = service.serializeHostScheduleForApi(updated);
      assert(
        serialized.last_status === "dispatched" &&
          // P557: "codex" is an ordinary setting, not a secret; the summary keeps it.
          serialized.last_log_summary === "codex exec completed",
        "run history should retain dispatched status and the readable log summary"
      );
      assert(
        serialized.run_history.length === 1 &&
          serialized.run_history[0].status === "dispatched",
        "expected retained dispatched run history"
      );
    } finally {
      store.close();
      rmSync(configDir, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "scheduler service creates run-scoped Mail capability before direct provider launch",
  async () => {
    const configDir = mkdtempSync(
      join(tmpdir(), "oysterun-host-schedule-mail-capability-")
    );
    const store = new SchedulerStore({
      configDir,
      clock: () => new Date("2026-05-28T03:00:00.000Z"),
    });
    const mailStore = new MailStore({
      configDir,
      clock: () => new Date("2026-05-28T03:00:00.000Z"),
    });
    const service = new SchedulerService({
      getBrowserRootProjects: portableSchedulerFixtureProjects,
      store,
      mailStore,
      getHostOrigin: () => "http://127.0.0.1:2322",
      clock: () => new Date("2026-05-28T03:00:00.000Z"),
    });
    const directRuns = [];
    try {
      const agentFolder = join(configDir, "agent-mail-capability-folder");
      const created = service.createHostScheduleForDashboard({
        targetBinding: makePortableSchedulerTarget({
          agentId: "agent-mail-capability",
          agentFolder,
          provider: "codex",
          model: "gpt-5-codex",
          approvalPolicy: "never",
        }),
        agentId: "agent-mail-capability",
        createdBy: "host-owner",
        prompt: "scheduled prompt with mail capability",
        rule: { type: "daily", time: "03:05", timezone: "UTC" },
      });
      const result = await service.drainDueSchedules({
        now: "2026-05-28T03:06:00.000Z",
        dispatcher: {
          async dispatchHostScheduleDirect(payload) {
            assert(
              payload.mailCapability?.env?.OYSTERUN_HOST_ORIGIN ===
                "http://127.0.0.1:2322",
              "Mail capability host origin must be prepared before direct provider launch"
            );
            assert(
              payload.mailCapability.env.OYSTERUN_SCHEDULE_ID ===
                created.schedule.id,
              "Mail capability env must include schedule id"
            );
            assert(
              payload.mailCapability.env.OYSTERUN_SCHEDULE_RUN_ID,
              "Mail capability env must include the already-created schedule run id"
            );
            assert(
              payload.mailCapability.env.OYSTERUN_CAPABILITY_TOKEN ===
                payload.mailCapability.env.OYSTERUN_MAIL_WRITE_TOKEN,
              "Mail write token alias must match the capability token"
            );
            assert(
              typeof payload.mailCapability.env.OYSTERUN_CLI_BIN === "string" &&
                payload.mailCapability.env.OYSTERUN_CLI_BIN.endsWith(
                  "/oysterun-cli"
                ) &&
                // P758: the launcher runs the Host's own CLI with Oysterun's Node.
                readFileSync(payload.mailCapability.env.OYSTERUN_CLI_BIN, "utf8").includes(
                  "/bin/oysterun.mjs' \"$@\""
                ),
              "Scheduler Mail capability env must pin agents to the Host product CLI bin"
            );
            directRuns.push(payload);
            return {
              ok: true,
              message_id: payload.messageId,
              provider: "codex",
              command_label: "codex exec",
              host_dispatch_path: "schedulerDirectProviderRunner.codex exec",
              exit_code: 0,
              signal: null,
              stdout: `provider stdout ${payload.mailCapability.env.OYSTERUN_CAPABILITY_TOKEN}`,
              stderr: `provider stderr ${payload.mailCapability.env.OYSTERUN_MAIL_WRITE_TOKEN}`,
              log_summary: `provider summary ${payload.mailCapability.env.OYSTERUN_CAPABILITY_TOKEN}`,
            };
          },
        },
      });
      assert(
        result.dispatched_count === 1 && directRuns.length === 1,
        "expected one Mail-capability direct provider dispatch"
      );
      const capability = directRuns[0].mailCapability;
      const rawToken = capability.env.OYSTERUN_CAPABILITY_TOKEN;
      const grant = mailStore.getCapabilityGrantByHash(
        capability.metadata.token_hash
      );
      assert(
        grant &&
          JSON.stringify([...grant.scopes].sort()) ===
            JSON.stringify([...HOST_PRODUCT_CAPABILITY_SCOPES].sort()) &&
          grant.schedule_id === created.schedule.id &&
          grant.schedule_run_id === capability.env.OYSTERUN_SCHEDULE_RUN_ID &&
          grant.agent_id === "agent-mail-capability-folder",
        `expected durable run-scoped mail:create grant, got ${JSON.stringify(
          grant
        )}`
      );
      const verified = mailStore.verifyCapabilityToken(rawToken, {
        scope: MAIL_CREATE_SCOPE,
      });
      assert(verified.ok === true, "expected runtime Mail token to verify");
      const runs = store.listScheduleRuns(created.schedule.id);
      assert(runs.length === 1, "expected one schedule run");
      const runMetadata = runs[0].metadata;
      assert(
        runMetadata.mail_capability.token_hash === grant.token_hash &&
          runMetadata.mail_capability.raw_token_persisted === false &&
          !JSON.stringify(runMetadata).includes(rawToken),
        "schedule run metadata must keep Mail grant proof hash-only"
      );
      const runLog = store.getScheduleRunLog({
        scheduleId: created.schedule.id,
        runId: runs[0].id,
      });
      assert(
        runLog.stdout_text.includes("[redacted]") &&
          runLog.stderr_text.includes("[redacted]") &&
          !JSON.stringify(runLog).includes(rawToken),
        "scheduler run logs must redact Mail capability tokens"
      );
      const serialized = service.serializeHostScheduleForApi(
        service.requireHostSchedule(created.schedule.id)
      );
      assert(
        !JSON.stringify(serialized).includes(rawToken) &&
          serialized.last_log_summary.includes("[redacted]"),
        "Scheduler API serialization must not expose raw Mail capability tokens"
      );
    } finally {
      service.close();
      rmSync(configDir, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "scheduler service runs dashboard Host schedule test run without enabling or rescheduling",
  async () => {
    const configDir = mkdtempSync(
      join(tmpdir(), "oysterun-host-schedule-test-run-")
    );
    const store = new SchedulerStore({
      configDir,
      clock: () => new Date("2026-05-21T08:00:00.000Z"),
    });
    const service = new SchedulerService({
      getBrowserRootProjects: portableSchedulerFixtureProjects,
      store,
      clock: () => new Date("2026-05-21T08:00:00.000Z"),
    });
    const dispatched = [];
    try {
      const agentFolder = join(configDir, "agent-dashboard-test-folder");
      const created = service.createHostScheduleForDashboard({
        targetBinding: makePortableSchedulerTarget({
          agentId: "agent-dashboard-test",
          agentFolder,
          provider: "claude",
          model: "opus",
          permissionMode: "plan",
        }),
        agentId: "agent-dashboard-test",
        prompt: "dashboard test run prompt",
        rule: { type: "daily", time: "09:00", timezone: "UTC" },
        enabled: false,
      });
      const before = service.requireHostSchedule(created.schedule.id);
      const result = await service.runHostScheduleTestForDashboard({
        scheduleId: created.schedule.id,
        now: "2026-05-21T08:30:00.000Z",
        dispatcher: {
          async dispatchHostScheduleAcpTransient({
            targetBinding,
            text,
            messageId,
          }) {
            assert(
              targetBinding.kind === "setup_snapshot",
              "dashboard test-run should run a setup snapshot target"
            );
            const running = service.serializeHostScheduleForApi(
              service.requireHostSchedule(created.schedule.id)
            );
            assert(
              running.last_status === "claimed" &&
                running.last_outcome === "running",
              "dashboard test-run should expose a claimed running row before completion"
            );
            dispatched.push({ targetBinding, text, messageId });
            return {
              ok: true,
              message_id: messageId,
              provider: "claude",
              command_label: "claude acp transient",
              host_dispatch_path: "schedulerAcpProviderRunner.transient",
              exit_code: 0,
              signal: null,
              log_summary: "provider completed",
              stdout: "dashboard stdout line\n",
              stderr: "",
            };
          },
        },
      });
      assert(
        result.status === "test_run_dispatched" &&
          result.bounded_test_run === true &&
          result.transient_acp_run === true &&
          result.direct_provider_run === false &&
          result.schedule.enabled === false,
        "dashboard test run should dispatch once without enabling the row"
      );
      assert(dispatched.length === 1, "expected one bounded test-run dispatch");
      assert(
        dispatched[0].text === "dashboard test run prompt" &&
          dispatched[0].targetBinding.kind === "setup_snapshot",
        "dashboard test run should use ACP session runtime dispatch after setup target resolution"
      );
      const updated = service.requireHostSchedule(created.schedule.id);
      assert(
        updated.status === "paused" &&
          updated.next_run_at === before.next_run_at,
        "dashboard test run must preserve disabled status and scheduled next run"
      );
      const serialized = service.serializeHostScheduleForApi(updated);
      const serializedJson = JSON.stringify(serialized);
      assert(
        serialized.last_status === "dispatched" &&
          serialized.last_outcome === "success" &&
          serialized.run_history[0].log_summary === "provider completed",
        "generic Host schedule output should retain redacted test-run history"
      );
      assert(
        serialized.run_history[0].outcome === "success" &&
          serialized.run_history[0].trigger_type === "manual_test" &&
          serialized.run_history[0].exit_code === 0,
        "generic Host schedule run history should retain non-secret outcome metadata"
      );
      const dashboardRuns = service.listHostScheduleRunsForDashboard(
        created.schedule.id
      );
      assert(
        dashboardRuns.length === 1 &&
          dashboardRuns[0].outcome === "success" &&
          dashboardRuns[0].trigger_type === "manual_test" &&
          dashboardRuns[0].exit_code === 0 &&
          dashboardRuns[0].has_log === true &&
          !Object.hasOwn(dashboardRuns[0], "stdout") &&
          !Object.hasOwn(dashboardRuns[0], "stderr"),
        "dashboard run list should expose outcome/log availability without raw logs"
      );
      const dashboardRunLog = service.getHostScheduleRunLogForDashboard({
        scheduleId: created.schedule.id,
        runId: dashboardRuns[0].id,
      });
      assert(
        dashboardRunLog.raw_log_dashboard_auth_only === true &&
          dashboardRunLog.stdout.includes("dashboard stdout line") &&
          dashboardRunLog.stderr === "" &&
          dashboardRunLog.stdout_truncated === false &&
          dashboardRunLog.stderr_truncated === false,
        "dashboard run log detail should expose raw provider logs only through the log endpoint"
      );
      assert(
        !serializedJson.includes("dashboard test run prompt") &&
          !serializedJson.includes("host-session-dashboard-test") &&
          !serializedJson.includes("agent-dashboard-test"),
        "generic Host schedule test-run serialization leaked raw scheduler fields"
      );

      let legacyTestRunError = null;
      try {
        service.createHostSchedule({
          targetBinding: {
            kind: "running_session",
            host_session_id: "legacy-running-session-target",
          },
          hostSessionId: "legacy-running-session-target",
          agentId: "agent-dashboard-test",
          createdBy: "host-owner",
          prompt: "legacy running-session schedule prompt",
          rule: { type: "daily", time: "09:00", timezone: "UTC" },
        });
      } catch (err) {
        legacyTestRunError = err;
      }
      assert(
        legacyTestRunError?.message ===
          "outside_scheduler_running_session_target_forbidden",
        "outside Scheduler test-run must reject legacy running_session targets"
      );

      const unavailableAgentFolder = join(
        configDir,
        "agent-test-run-secret-folder"
      );
      const unavailable = service.createHostScheduleForDashboard({
        targetBinding: makePortableSchedulerTarget({
          agentId: "agent-test-run-secret",
          agentFolder: unavailableAgentFolder,
          provider: "claude",
          model: "opus",
          permissionMode: "plan",
        }),
        agentId: "agent-test-run-secret",
        prompt: "dashboard unavailable test run prompt",
        rule: { type: "daily", time: "09:00", timezone: "UTC" },
        enabled: false,
      });
      const unavailableBefore = service.requireHostSchedule(
        unavailable.schedule.id
      );
      const unavailableResult = await service.runHostScheduleTestForDashboard({
        scheduleId: unavailable.schedule.id,
        now: "2026-05-21T08:45:00.000Z",
        dispatcher: {
          async dispatchHostScheduleAcpTransient() {
            return {
              ok: false,
              provider: "claude",
              command_label: "claude acp transient",
              exit_code: 1,
              log_summary: "provider_unavailable",
              error_summary: "provider_unavailable",
              stdout: "",
              stderr: "provider unavailable stderr\n",
            };
          },
        },
      });
      const unavailableUpdated = service.requireHostSchedule(
        unavailable.schedule.id
      );
      const unavailableGeneric =
        service.serializeHostScheduleForApi(unavailableUpdated);
      const unavailableJson = JSON.stringify(unavailableGeneric);
      assert(
        unavailableResult.status === "test_run_failed" &&
          unavailableUpdated.status === "paused" &&
          unavailableUpdated.next_run_at === unavailableBefore.next_run_at,
        "unavailable dashboard test run should record failure without spin or enable"
      );
      assert(
        unavailableGeneric.last_status === "failed" &&
          unavailableGeneric.last_outcome === "failed" &&
          unavailableGeneric.last_error_summary === "provider_unavailable",
        "unavailable dashboard test run should retain redacted failure summary"
      );
      const failedRuns = service.listHostScheduleRunsForDashboard(
        unavailable.schedule.id
      );
      const failedRunLog = service.getHostScheduleRunLogForDashboard({
        scheduleId: unavailable.schedule.id,
        runId: failedRuns[0].id,
      });
      assert(
        failedRuns[0].outcome === "failed" &&
          failedRuns[0].exit_code === 1 &&
          failedRuns[0].has_log === true &&
          failedRunLog.stderr.includes("provider unavailable stderr"),
        "failed dashboard test run should retain provider stderr in the dashboard log endpoint"
      );
      assert(
        !unavailableJson.includes("saved-test-run-secret") &&
          !unavailableJson.includes("agent-test-run-secret") &&
          !unavailableJson.includes("dashboard unavailable test run prompt"),
        "unavailable dashboard test run leaked raw target or prompt"
      );
    } finally {
      store.close();
      rmSync(configDir, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "scheduler service skips missed Host schedule occurrences without catch-up burst",
  async () => {
    const configDir = mkdtempSync(
      join(tmpdir(), "oysterun-host-schedule-skip-")
    );
    const store = new SchedulerStore({
      configDir,
      clock: () => new Date("2026-05-18T08:00:00.000Z"),
    });
    const service = new SchedulerService({
      getBrowserRootProjects: portableSchedulerFixtureProjects,
      store,
      clock: () => new Date("2026-05-18T08:00:00.000Z"),
    });
    const dispatched = [];
    try {
      const agentFolder = join(configDir, "agent-weekly-folder");
      const created = service.createHostSchedule({
        targetBinding: makePortableSchedulerTarget({
          agentId: "agent-weekly",
          agentFolder,
          provider: "claude",
          model: "opus",
          permissionMode: "plan",
        }),
        agentId: "agent-weekly",
        createdBy: "host-owner",
        prompt: "weekly Tuesday prompt",
        rule: {
          type: "weekly",
          weekday: "tuesday",
          time: "09:00",
          timezone: "UTC",
        },
      });
      assert(
        created.schedule.next_run_at === "2026-05-19T09:00:00.000Z",
        "expected first Tuesday run"
      );
      const result = await service.drainDueSchedules({
        now: "2026-05-21T10:00:00.000Z",
        dispatcher: {
          async dispatchHostScheduleAcpTransient(payload) {
            dispatched.push(payload);
            return {
              ok: true,
              message_id: payload.messageId,
              provider: "claude",
              command_label: "claude acp transient",
              host_dispatch_path: "schedulerAcpProviderRunner.transient",
              exit_code: 0,
              signal: null,
              log_summary: "provider completed",
            };
          },
        },
      });
      assert(result.dispatched_count === 1, "expected one dispatch only");
      assert(
        dispatched.length === 1,
        "missed weekly schedule should not burst"
      );
      const updated = service.requireHostSchedule(created.schedule.id);
      assert(
        updated.next_run_at === "2026-05-26T09:00:00.000Z",
        `expected next Tuesday after actual trigger, got ${updated.next_run_at}`
      );
      const runs = store.listScheduleRuns(created.schedule.id);
      assert(
        runs.length === 1 &&
          runs[0].metadata.missed_run_policy === "skip_without_catch_up" &&
          runs[0].metadata.catch_up_burst === false,
        "run metadata must prove skip-only missed-run policy"
      );
    } finally {
      store.close();
      rmSync(configDir, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "scheduler service resolves session setup targets and records unavailable provider without spin",
  async () => {
    const configDir = mkdtempSync(
      join(tmpdir(), "oysterun-host-schedule-target-")
    );
    const store = new SchedulerStore({
      configDir,
      clock: () => new Date("2026-05-21T08:00:00.000Z"),
    });
    const service = new SchedulerService({
      getBrowserRootProjects: portableSchedulerFixtureProjects,
      store,
      clock: () => new Date("2026-05-21T08:00:00.000Z"),
    });
    const dispatched = [];
    try {
      const setupAgentFolder = join(configDir, "agent-setup-folder");
      const setupSchedule = service.createHostSchedule({
        targetBinding: makePortableSchedulerTarget({
          agentId: "agent-setup",
          agentFolder: setupAgentFolder,
          provider: "claude",
          model: "opus",
          permissionMode: "plan",
        }),
        agentId: "agent-setup",
        createdBy: "host-owner",
        prompt: "session setup scheduled prompt",
        rule: { type: "once", at: "2026-05-21T09:00:00.000Z", timezone: "UTC" },
      });
      const setupResult = await service.drainDueSchedules({
        now: "2026-05-21T09:00:01.000Z",
        dispatcher: {
          async dispatchHostScheduleAcpTransient({
            targetBinding,
            text,
            messageId,
          }) {
            assert(
              targetBinding.kind === "setup_snapshot" &&
                targetBinding.setup_snapshot.provider === "claude",
              "expected session setup fields at runner boundary"
            );
            assert(
              text === "session setup scheduled prompt",
              "expected stored setup prompt"
            );
            dispatched.push({ targetBinding, text, messageId });
            return {
              ok: true,
              message_id: messageId,
              provider: "claude",
              command_label: "claude acp transient",
              host_dispatch_path: "schedulerAcpProviderRunner.transient",
              exit_code: 0,
              signal: null,
              log_summary: "provider completed",
            };
          },
        },
      });
      assert(
        setupResult.dispatched_count === 1 &&
          service.requireHostSchedule(setupSchedule.schedule.id).status ===
            "stopped",
        "once/session-setup schedule should dispatch once and then stop"
      );
      assert(dispatched.length === 1, "expected session setup target dispatch");

      const unavailableAgentFolder = join(configDir, "agent-saved-folder");
      const unavailable = service.createHostSchedule({
        targetBinding: makePortableSchedulerTarget({
          agentId: "agent-saved",
          agentFolder: unavailableAgentFolder,
          provider: "claude",
          model: "opus",
          permissionMode: "plan",
        }),
        agentId: "agent-saved",
        createdBy: "host-owner",
        prompt: "saved session scheduled prompt",
        rule: { type: "daily", time: "09:00", timezone: "UTC" },
      });
      const unavailableResult = await service.drainDueSchedules({
        now: "2026-05-21T09:05:00.000Z",
        dispatcher: {
          async dispatchHostScheduleAcpTransient({ targetBinding }) {
            assert(
              targetBinding.kind === "setup_snapshot",
              "expected copied setup snapshot target"
            );
            return {
              ok: false,
              log_summary: "provider_unavailable",
            };
          },
        },
      });
      assert(
        unavailableResult.failed_count === 1,
        "expected unavailable provider failure"
      );
      const failedSchedule = service.requireHostSchedule(
        unavailable.schedule.id
      );
      assert(
        failedSchedule.next_run_at === "2026-05-22T09:00:00.000Z",
        `unavailable provider should not spin; got ${failedSchedule.next_run_at}`
      );
      const serialized = service.serializeHostScheduleForApi(failedSchedule);
      assert(
        serialized.last_status === "failed" &&
          serialized.last_error_summary === "provider_unavailable",
        "run history should retain failure/error summary"
      );
      assert(
        serialized.run_history[0].error_summary === "provider_unavailable",
        "run history should expose redacted error summary"
      );
    } finally {
      store.close();
      rmSync(configDir, { recursive: true, force: true });
    }
  }
);

await setupThrough(22);
test("scheduler direct provider runner removes Claude print mode and keeps codex exec commands", () => {
  const originalPath = process.env.PATH || "";
  const previousConfig = hostConfig.readConfig();
  process.env.PATH = `${fakeProviderBinDir}:${originalPath}`;
  hostConfig.writeConfig({
    claude_command: "claude",
    codex_command: "codex",
  });
  try {
    let claudeError = null;
    try {
      buildSchedulerDirectProviderCommandForTest({
        provider: "claude",
        cwd: tempHomeDir,
        prompt: "run claude schedule",
        runtime: {
          provider: "claude",
          model: "opus",
          reasoningEffort: "max",
          permissionMode: "plan",
          workspacePolicy: {
            allowedPaths: [{ path: tempHomeDir }, { path: fakeProviderBinDir }],
          },
        },
      });
    } catch (err) {
      claudeError = err;
    }
    assert(
      claudeError?.message.includes("print-mode runtime was removed"),
      "Host Scheduler direct Claude path must fail closed after ACP migration"
    );

    const codexCommand = buildSchedulerDirectProviderCommandForTest({
      provider: "codex",
      cwd: tempHomeDir,
      prompt: "run codex schedule",
      runtime: {
        provider: "codex",
        model: "gpt-5-codex",
        approvalPolicy: "never",
        sandboxMode: "danger-full-access",
        reasoningEffort: "high",
        searchEnabled: false,
        imageInputEnabled: true,
      },
    });
    assert(
      codexCommand.command === join(fakeProviderBinDir, "codex") &&
        codexCommand.commandLabel === "codex exec" &&
        codexCommand.args[0] === "exec" &&
        codexCommand.args.includes("--ephemeral") &&
        codexCommand.args.includes("--skip-git-repo-check") &&
        codexCommand.args.includes("--cd") &&
        codexCommand.args.includes(tempHomeDir) &&
        codexCommand.args.includes("--json") &&
        codexCommand.args.includes("--model") &&
        codexCommand.args.includes("gpt-5-codex") &&
        codexCommand.args.includes("--sandbox") &&
        codexCommand.args.includes("danger-full-access") &&
        codexCommand.args.includes('approval_policy="never"') &&
        codexCommand.args.includes('web_search="disabled"') &&
        codexCommand.args.includes("tools.view_image=true") &&
        codexCommand.args[codexCommand.args.length - 1] ===
          "run codex schedule",
      "Host Scheduler direct Codex path must be codex exec --ephemeral"
    );
  } finally {
    hostConfig.writeConfig({
      claude_command: previousConfig.claude_command,
      codex_command: previousConfig.codex_command,
    });
    process.env.PATH = originalPath;
  }
});

await testAsync(
  "scheduler direct provider runner injects Mail capability env and redacts token output",
  async () => {
    const originalPath = process.env.PATH || "";
    const previousConfig = hostConfig.readConfig();
    process.env.PATH = `${fakeProviderBinDir}:${originalPath}`;
    hostConfig.writeConfig({
      claude_command: "claude",
      codex_command: "codex",
    });
    const secretToken = "mail-runtime-secret-token";
    let capturedEnv = null;
    try {
      const runPromise = runSchedulerDirectProviderCommand({
        runtime: {
          provider: "codex",
          model: "gpt-5-codex",
          approvalPolicy: "never",
          sandboxMode: "danger-full-access",
          reasoningEffort: "high",
          searchEnabled: false,
          imageInputEnabled: true,
        },
        cwd: tempHomeDir,
        prompt: "run mail-aware scheduler",
        messageId: "mail-env-message",
        env: {
          OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:2322",
          OYSTERUN_CAPABILITY_TOKEN: secretToken,
          OYSTERUN_MAIL_WRITE_TOKEN: secretToken,
          OYSTERUN_SCHEDULE_ID: "schedule-mail-env",
          OYSTERUN_SCHEDULE_RUN_ID: "run-mail-env",
          OYSTERUN_AGENT_ID: "agent-mail-env",
        },
        redactionValues: [secretToken],
        spawnFn: (_command, _args, options) => {
          capturedEnv = options.env;
          const proc = createFakeChildProcess();
          queueMicrotask(() => {
            proc.stdout.emit(
              "data",
              `stdout leaked ${secretToken} before redaction`
            );
            proc.stderr.emit(
              "data",
              `stderr leaked ${secretToken} before redaction`
            );
            proc.emit("close", 0, null);
          });
          return proc;
        },
      });
      const result = await runPromise;
      assert(
        capturedEnv.OYSTERUN_HOST_ORIGIN === "http://127.0.0.1:2322" &&
          capturedEnv.OYSTERUN_CAPABILITY_TOKEN === secretToken &&
          capturedEnv.OYSTERUN_MAIL_WRITE_TOKEN === secretToken &&
          capturedEnv.OYSTERUN_SCHEDULE_ID === "schedule-mail-env" &&
          capturedEnv.OYSTERUN_SCHEDULE_RUN_ID === "run-mail-env" &&
          capturedEnv.OYSTERUN_AGENT_ID === "agent-mail-env",
        "direct provider child env must include the run-scoped Mail capability environment"
      );
      assert(
        result.stdout.includes("[redacted]") &&
          result.stderr.includes("[redacted]") &&
          result.log_summary.includes("[redacted]") &&
          !JSON.stringify(result).includes(secretToken),
        "direct provider result must redact Mail capability token from logs and summaries"
      );
      assert(
        result.redacted_sensitive_env === true,
        "direct provider result should record sensitive env redaction"
      );
    } finally {
      hostConfig.writeConfig({
        claude_command: previousConfig.claude_command,
        codex_command: previousConfig.codex_command,
      });
      process.env.PATH = originalPath;
    }
  }
);

await setupThrough(23);
test("P316 restart scheduling has boundary-test runtime guard", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const guardIndex = serverSource.indexOf("function isBoundaryTestRuntime()");
  const errorIndex = serverSource.indexOf(
    "Host restart is unavailable from boundary test runtime."
  );
  const restartScriptIndex = serverSource.indexOf(
    'const restartScript = join(REPO_ROOT, "tool_scripts", "restart_oysterun.sh")'
  );
  assert(guardIndex >= 0, "server must define boundary-test runtime guard");
  assert(errorIndex >= 0, "server must reject boundary-test restart scheduling");
  assert(
    restartScriptIndex >= 0 && errorIndex < restartScriptIndex,
    "boundary-test restart guard must run before resolving restart_oysterun.sh"
  );
});

await setupThrough(25);
await testAsync(
  "Route C Loop feedback and due execution write Matrix-backed transcript events",
  async () => {
    clearRouteCMatrixReadAuthorityForTests();
    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-loop-matrix-session",
      agentId: "routec-loop-matrix-agent",
    });
    const { facade, providerDeliveries } =
      await createRouteCMatrixFacadeHarness({
        binding,
      });
    const schedule = {
      id: "loop-matrix-schedule",
      interval_token: "5m",
      command_text: "summarize README.md",
      next_run_at: "2026-05-21T00:05:00.000Z",
      end_at: null,
    };
    const feedback = await facade.writeLoopSystemSemanticEvent({
      sessionId: binding.host_session_id,
      action: "created",
      schedule,
    });
    assert(
      feedback.semantic_matrix_event_committed === true &&
        feedback.provider_delivery_attempted === false,
      "Loop setup feedback must commit Matrix event without provider dispatch"
    );
    let timeline = await readRouteCMatrixStorageTimeline({ binding });
    assert(
      timeline.length === 1 &&
        timeline[0].content.body.includes("Oysterun Loop created."),
      "expected Loop setup feedback in Matrix timeline"
    );
    // P570: the Next run time is shown like the Loop page's, in the Host's time zone (named), not as raw ISO.
    const p570HostZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const p570NextRun = new Intl.DateTimeFormat("en-US", {
      timeZone: p570HostZone,
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(schedule.next_run_at));
    assert(
      timeline[0].content.body.includes(`Next run: ${p570NextRun} (${p570HostZone})`) &&
        !/\d{4}-\d{2}-\d{2}T\d{2}:/.test(timeline[0].content.body),
      `expected the Loop feedback Next run in the Host time zone, got ${JSON.stringify(timeline[0].content.body)}`
    );

    const execution = await facade.deliverLoopExecutionFromScheduler({
      sessionId: binding.host_session_id,
      text: "summarize README.md",
      messageId: "scheduler_loop_matrix_due",
      schedule,
      triggeredAt: "2026-05-21T00:05:00.000Z",
    });
    assert(
      execution.status === "loop_execution_matrix_event_committed" &&
        execution.provider_delivery_attempted === true &&
        typeof execution.event_id === "string",
      "Loop due execution must commit Matrix event before provider delivery"
    );
    timeline = await readRouteCMatrixStorageTimeline({ binding });
    assert(
      timeline.length === 2 &&
        timeline[1].content.body.includes("Oysterun Loop executed.") &&
        timeline[1].content.body.includes("summarize README.md"),
      "expected Loop execution message in Matrix timeline"
    );
    assert(
      providerDeliveries.length === 1 &&
        providerDeliveries[0].serverEventId === execution.event_id &&
        providerDeliveries[0].providerText === "summarize README.md" &&
        providerDeliveries[0].nickname === "Oysterun Loop",
      "Loop provider delivery must use the committed Matrix event as source"
    );
  }
);

await setupThrough(29);
await testAsync(
  "P402 session/send passes /loop text to the agent and creates no Loop",
  async () => {
    const loopAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-p402-send-agent-"));
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildRouteTestProductSessionSetupBody({
            agent_id: "route-agent-loop-send",
            agent_folder: loopAgentFolder,
            provider: "claude",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected claude start 200, got ${startResponse.status}: ${JSON.stringify(
        started
      )}`
    );
    try {
      const sendResponse = await fetch(
        `${routeTestServer.baseURL}/session/send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: started.session_id,
            text: "/loop 5m summarize README.md and docs/plan.md",
            nickname: "Owner",
          }),
        }
      );
      const body = await sendResponse.json();
      const bodyJson = JSON.stringify(body);
      console.log(`P402_LOOP_SEND ${sendResponse.status} ${bodyJson.slice(0, 600)}`);
      assert(
        !String(body.status || "").startsWith("scheduler_loop") &&
          body.schedule === undefined &&
          body.scheduler_command === undefined,
        `/loop text must not be handled as a Loop command: ${bodyJson}`
      );
      assert(
        !existsSync(join(loopAgentFolder, ".oysterun", "loops.json")),
        "/loop text must not create a Loop definition"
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
  "session/loops CRUD exposes current-session GUI rows while preserving scheduler ownership",
  async () => {
    const loopAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-p59-gui-route-agent-"));
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildRouteTestProductSessionSetupBody({
            agent_id: "route-agent-loop-gui",
            agent_folder: loopAgentFolder,
            provider: "claude",
            reasoning_effort: "high",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected claude start 200, got ${startResponse.status}: ${JSON.stringify(
        started
      )}`
    );

    const siblingStartResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildRouteTestProductSessionSetupBody({
            agent_id: "route-agent-loop-gui-sibling",
            agent_folder: loopAgentFolder,
            provider: "claude",
            reasoning_effort: "high",
          })
        ),
      }
    );
    const siblingStarted = await siblingStartResponse.json();
    assert(
      siblingStartResponse.status === 200,
      `expected sibling claude start 200, got ${siblingStartResponse.status}: ${JSON.stringify(
        siblingStarted
      )}`
    );

    const listEmptyResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops?session_id=${encodeURIComponent(
        started.session_id
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const listEmpty = await listEmptyResponse.json();
    assert(
      listEmptyResponse.status === 200,
      `expected initial list 200, got ${listEmptyResponse.status}`
    );
    assert(
      Array.isArray(listEmpty.schedules) && listEmpty.schedules.length === 0,
      "expected no starting loop rows"
    );
    const siblingListEmptyResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops?session_id=${encodeURIComponent(
        siblingStarted.session_id
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const siblingListEmpty = await siblingListEmptyResponse.json();
    assert(
      siblingListEmptyResponse.status === 200 &&
        Array.isArray(siblingListEmpty.schedules) &&
        siblingListEmpty.schedules.length === 0,
      `expected sibling initial list 200/empty, got ${siblingListEmptyResponse.status}: ${JSON.stringify(
        siblingListEmpty
      )}`
    );

    const createResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          interval: "10m",
          command_text: "GUI prompt with spaces and README.md",
          start_at: "2026-05-21T00:10:00.000Z",
          end_at: null,
        }),
      }
    );
    const created = await createResponse.json();
    assert(
      createResponse.status === 201,
      `expected create 201, got ${createResponse.status}: ${JSON.stringify(
        created
      )}`
    );
    assert(
      created.schedule.enabled === false &&
        created.schedule.command_text ===
          "GUI prompt with spaces and README.md",
      "GUI-created row should be disabled and editable by default"
    );
    assert(
      created.matrix_feedback?.semantic_matrix_event_committed === true &&
        created.matrix_feedback?.provider_delivery_attempted === false,
      "GUI create should commit Matrix-backed Loop feedback without provider dispatch"
    );
    assert(
      created.schedule.generic_cli_serialization_remains_redacted === true &&
        created.schedule.browser_local_storage_owner === false &&
        created.schedule.matrix_db_owner === false &&
        created.schedule.storage_owner === "agent_folder_oysterun_loops_json" &&
        created.schedule.runtime_state_owner ===
          "host_config_session_loop_lifecycle_json" &&
        created.schedule.persisted_enabled_state === true,
      "GUI row response must retain agent-folder definitions and durable Host lifecycle authority"
    );
    const loopsJson = JSON.parse(
      readFileSync(join(loopAgentFolder, ".oysterun", "loops.json"), "utf-8")
    );
    assert(
      loopsJson.loops.length === 1 &&
        loopsJson.loops[0].command_text === "GUI prompt with spaces and README.md",
      "GUI create should persist definition in loops.json"
    );
    const siblingAfterCreateResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops?session_id=${encodeURIComponent(
        siblingStarted.session_id
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const siblingAfterCreate = await siblingAfterCreateResponse.json();
    assert(
      siblingAfterCreateResponse.status === 200 &&
        siblingAfterCreate.schedules.length === 1 &&
        siblingAfterCreate.schedules[0].id === created.schedule.id &&
        siblingAfterCreate.schedules[0].enabled === false &&
        siblingAfterCreate.schedules[0].next_run_at === null,
      `expected sibling cross-Session create reconciliation 200/default-off, got ${siblingAfterCreateResponse.status}: ${JSON.stringify(
        siblingAfterCreate
      )}`
    );

    const duplicateResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          interval: "10m",
          command_text: "GUI prompt   with spaces and README.md",
          enabled: true,
        }),
      }
    );
    const duplicate = await duplicateResponse.json();
    assert(
      duplicateResponse.status === 200,
      `expected duplicate 200, got ${duplicateResponse.status}`
    );
    assert(
      duplicate.status === "already_exists" &&
        duplicate.duplicate_prevented === true,
      "expected duplicate GUI create to return existing row"
    );
    assert(
      duplicate.matrix_feedback?.semantic_matrix_event_committed === true,
      "duplicate GUI create should still leave durable Loop feedback"
    );

    const updateResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops/${encodeURIComponent(
        created.schedule.id
      )}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          interval: "20m",
          command_text: "updated GUI prompt",
          start_at: "2026-05-21T00:20:00.000Z",
          end_at: "2026-05-21T04:00:00.000Z",
          enabled: true,
        }),
      }
    );
    const updated = await updateResponse.json();
    assert(
      updateResponse.status === 200,
      `expected update 200, got ${updateResponse.status}`
    );
    assert(
      updated.schedule.enabled === true &&
        updated.schedule.interval_token === "20m" &&
        updated.schedule.end_at === "2026-05-21T04:00:00.000Z",
      "expected GUI update to retain interval, enabled, and end fields"
    );
    assert(
      updated.matrix_feedback?.semantic_matrix_event_committed === true,
      "GUI update should commit Matrix-backed Loop feedback"
    );
    const siblingAfterUpdateResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops?session_id=${encodeURIComponent(
        siblingStarted.session_id
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const siblingAfterUpdate = await siblingAfterUpdateResponse.json();
    assert(
      siblingAfterUpdateResponse.status === 200 &&
        siblingAfterUpdate.schedules.length === 1 &&
        siblingAfterUpdate.schedules[0].enabled === false &&
        siblingAfterUpdate.schedules[0].definition_availability === "available" &&
        siblingAfterUpdate.schedules[0].candidate_definition_revision === null &&
        siblingAfterUpdate.schedules[0].definition_revision === updated.schedule.definition_revision,
      `expected sibling cross-Session edit reconciliation 200/preserved-disabled, got ${siblingAfterUpdateResponse.status}: ${JSON.stringify(
        siblingAfterUpdate
      )}`
    );
    const beforeToggleFile = readFileSync(
      join(loopAgentFolder, ".oysterun", "loops.json"),
      "utf-8"
    );

    const listResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops?session_id=${encodeURIComponent(
        started.session_id
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const listed = await listResponse.json();
    assert(
      listResponse.status === 200,
      `expected list 200, got ${listResponse.status}`
    );
    assert(
      listed.schedules.length === 1 &&
        listed.schedules[0].id === created.schedule.id,
      "expected one current-session GUI loop row"
    );

    const toggleResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops/${encodeURIComponent(
        created.schedule.id
      )}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          enabled: false,
          runtime_only: true,
        }),
      }
    );
    const toggled = await toggleResponse.json();
    assert(
      toggleResponse.status === 200 &&
        toggled.schedule.enabled === false &&
        toggled.file_mutated === false,
      `expected runtime-only toggle 200, got ${toggleResponse.status}: ${JSON.stringify(
        toggled
      )}`
    );
    assert(
      beforeToggleFile ===
        readFileSync(join(loopAgentFolder, ".oysterun", "loops.json"), "utf-8"),
      "runtime-only toggle must not mutate loops.json"
    );

    const idempotentToggleResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops/${encodeURIComponent(
        created.schedule.id
      )}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          desired_enabled: false,
          enabled: false,
          runtime_only: true,
        }),
      }
    );
    const idempotentToggle = await idempotentToggleResponse.json();
    assert(
      idempotentToggleResponse.status === 200 &&
        idempotentToggle.status === "unchanged" &&
        idempotentToggle.idempotent === true &&
        idempotentToggle.desired_enabled === false &&
        idempotentToggle.previous_enabled === false &&
        idempotentToggle.file_mutated === false,
      `expected idempotent desired-state toggle response, got ${
        idempotentToggleResponse.status
      }: ${JSON.stringify(idempotentToggle)}`
    );
    assert(
      idempotentToggle.matrix_feedback?.semantic_matrix_event_committed === true,
      "idempotent GUI toggle should still commit Matrix-backed Loop feedback"
    );

    const deleteResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops/${encodeURIComponent(
        created.schedule.id
      )}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
        }),
      }
    );
    const deleted = await deleteResponse.json();
    assert(
      deleteResponse.status === 200,
      `expected delete 200, got ${deleteResponse.status}`
    );
    assert(deleted.status === "deleted", `unexpected delete ${deleted.status}`);
    assert(
      deleted.matrix_feedback?.semantic_matrix_event_committed === true,
      "GUI delete should commit Matrix-backed Loop feedback"
    );
    const finalListResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops?session_id=${encodeURIComponent(
        started.session_id
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const finalList = await finalListResponse.json();
    assert(
      finalListResponse.status === 200,
      `expected final list 200, got ${finalListResponse.status}`
    );
    assert(
      finalList.schedules.length === 0,
      "expected GUI delete to remove the current-session row"
    );
    const siblingFinalListResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops?session_id=${encodeURIComponent(
        siblingStarted.session_id
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const siblingFinalList = await siblingFinalListResponse.json();
    assert(
      siblingFinalListResponse.status === 200 &&
        siblingFinalList.schedules.length === 0,
      `expected sibling delete reconciliation 200/empty, got ${siblingFinalListResponse.status}: ${JSON.stringify(
        siblingFinalList
      )}`
    );
    writeFileSync(
      join(loopAgentFolder, ".oysterun", "loops.json"),
      "{not-json\n"
    );
    const corruptListResponse = await fetch(
      `${routeTestServer.baseURL}/session/loops?session_id=${encodeURIComponent(
        siblingStarted.session_id
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const corruptList = await corruptListResponse.json();
    assert(
      corruptListResponse.status === 200 && corruptList.schedules.length === 0,
      `expected P254 invalid-file handling to preserve the explicit empty/deleted state, got ${corruptListResponse.status}: ${JSON.stringify(corruptList)}`
    );
    writeFileSync(
      join(loopAgentFolder, ".oysterun", "loops.json"),
      `${JSON.stringify({ version: 1, loops: [] }, null, 2)}\n`
    );
    const schedulerStore = new SchedulerStore({ configDir: tempConfigDir });
    try {
      const schedules = schedulerStore
        .listSchedulesForSession(started.session_id)
        .filter((entry) => entry.schedule_kind === "loop_interval");
      assert(
        schedules.length === 0,
        `expected no DB loop schedule, got ${schedules.length}`
      );
    } finally {
      schedulerStore.close();
    }
  }
);

await testAsync(
  "scheduler dashboard CRUD exposes Host schedule rows for P12.5 Scheduler UI",
  async () => {
    await restoreRouteDefaultBrowseRoot();
    const forbiddenSessionSetupId = "setup-p12-5-secret";
    const forbiddenAgentId = "agent-p12-5-secret";
    const completeSetupPayload = buildCompleteSessionSetupBody({
      agent_id: forbiddenAgentId,
      agent_folder: routeAgentFolderA,
      provider: "codex",
      model: "gpt-5-codex",
      approval_policy: "never",
    });
    const sessionSetupPayload = { ...completeSetupPayload };
    delete sessionSetupPayload.agent_id;
    delete sessionSetupPayload.agent_folder;
    const createResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          command_text: "P12.5 dashboard scheduler prompt",
          enabled: false,
          rule: {
            type: "weekly",
            weekdays: ["friday"],
            time: "09:00",
            timezone: "UTC",
          },
          target: {
            kind: "session_setup_record",
            session_setup_record_id: forbiddenSessionSetupId,
            agent_id: forbiddenAgentId,
            session_setup_payload: sessionSetupPayload,
            session_setup_fields: {
              provider: "codex",
              model: "gpt-5-codex",
              agent_folder: routeAgentFolderA,
              approval_policy: "never",
            },
          },
        }),
      }
    );
    const created = await createResponse.json();
    assert(
      createResponse.status === 201,
      `expected scheduler create 201, got ${
        createResponse.status
      }: ${JSON.stringify(created)}`
    );
    assert(
      created.schedule.enabled === false &&
        created.schedule.command_text === "P12.5 dashboard scheduler prompt" &&
        created.schedule.serialization_scope ===
          "authenticated_dashboard_host_scheduler_ui",
      "Scheduler UI create must return an authenticated editable dashboard row"
    );
    assert(
      created.schedule.editable_rule.type === "weekly" &&
        Array.isArray(created.schedule.editable_rule.weekdays) &&
        created.schedule.editable_rule.weekdays.length === 1 &&
        created.schedule.editable_rule.weekdays[0] === 5 &&
        created.schedule.editable_rule.time === "09:00",
      "Scheduler UI create must accept the dashboard weekly Friday payload"
    );
    // P607: an untitled schedule shows its prompt opening; `name` is kept as the title alias.
    assert(
      created.schedule.title === null &&
        created.schedule.display_title === "P12.5 dashboard scheduler prompt",
      `untitled schedule must show its prompt opening: ${JSON.stringify([
        created.schedule.title,
        created.schedule.display_title,
      ])}`
    );
    const patchTitle = (body) =>
      fetch(
        `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
          created.schedule.id
        )}`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }
      );
    const named = await patchTitle({ name: "  Friday   digest " });
    const namedBody = await named.json();
    assert(
      named.status === 200 &&
        namedBody.schedule.title === "Friday digest" &&
        namedBody.schedule.display_title === "Friday digest" &&
        namedBody.schedule.command_text === "P12.5 dashboard scheduler prompt",
      `name alias must save the title: ${named.status} ${JSON.stringify(namedBody.schedule?.title)}`
    );
    const tooLong = await patchTitle({ title: "x".repeat(81) });
    assert(tooLong.status === 400, `81-character title must be refused, got ${tooLong.status}`);
    await tooLong.json();
    const kept = await patchTitle({ enabled: false });
    const keptBody = await kept.json();
    assert(
      keptBody.schedule.title === "Friday digest",
      "an update without a title keeps the saved title"
    );
    assert(
        created.schedule.editable_target_binding.kind === "setup_snapshot" &&
        created.schedule.editable_target_binding.setup_snapshot.provider ===
          "codex" &&
        created.schedule.editable_target_binding.setup_snapshot.agent_folder ===
          routeAgentFolderA &&
        created.schedule.target_binding.setup_snapshot_present === true &&
        created.schedule.target_binding.session_setup_record_id_present === false,
      "Scheduler UI create must persist a copied setup snapshot instead of the source Session Setup id"
    );
    assert(
      created.schedule_rule.type === "weekly" &&
        Array.isArray(created.schedule_rule.weekdays) &&
        created.schedule_rule.weekdays.length === 1 &&
        created.schedule_rule.weekdays[0] === 5 &&
        created.schedule_rule.time === "09:00",
      "Scheduler UI create response must summarize the persisted Friday weekly rule"
    );
    assert(
      created.schedule.generic_schedule_serialization_remains_redacted ===
        true &&
        created.schedule.browser_local_storage_owner === false &&
        created.schedule.matrix_db_owner === false,
      "Scheduler UI create must retain Host-owned scheduler boundaries"
    );

    const routeSchedulerStore = new SchedulerStore({
      configDir: tempConfigDir,
    });
    try {
      const routeSchedulerService = new SchedulerService({
        store: routeSchedulerStore,
        getBrowserRootProjects: () => [
          { project_id: forbiddenAgentId, agent_folder: routeAgentFolderA },
        ],
      });
      const storedDashboardSchedule = routeSchedulerService.requireHostSchedule(
        created.schedule.id
      );
      const storedRule = storedDashboardSchedule.metadata.schedule_rule;
      assert(
        storedRule.type === "weekly" &&
          Array.isArray(storedRule.weekdays) &&
          storedRule.weekdays.length === 1 &&
          storedRule.weekdays[0] === 5 &&
          storedRule.time === "09:00",
        "Scheduler UI create must persist the weekly Friday rule metadata"
      );
      const portableFile = readPortableSchedulersFile(routeAgentFolderA);
      assert(
        portableFile.schedulers.some(
          (row) =>
            row.id === created.schedule.id &&
            !JSON.stringify(row).includes(routeAgentFolderA) &&
            !JSON.stringify(row).includes(forbiddenSessionSetupId)
        ),
        "Scheduler UI create must write the copied definition to agent .oysterun/schedulers.json without source setup ids"
      );
      const genericSchedule = routeSchedulerService.serializeHostScheduleForApi(
        routeSchedulerService.requireHostSchedule(created.schedule.id)
      );
      const genericJson = JSON.stringify(genericSchedule);
      assert(
        !genericJson.includes(forbiddenSessionSetupId) &&
          !genericJson.includes(forbiddenAgentId) &&
          !genericJson.includes("P12.5 dashboard scheduler prompt"),
        "Generic Host schedule serialization must stay redacted after dashboard create"
      );
    } finally {
      routeSchedulerStore.close();
    }

    const listResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const listed = await listResponse.json();
    assert(
      listResponse.status === 200,
      `expected scheduler list 200, got ${listResponse.status}`
    );
    assert(
      listed.schedules.some((row) => row.id === created.schedule.id),
      "Scheduler tab list should include the created Host schedule row"
    );

    const forbiddenCreateResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          command_text: "forbidden outside scheduler running session",
          enabled: true,
          rule: {
            type: "daily",
            time: "09:00",
            timezone: "UTC",
          },
          target: {
            kind: "running_session",
            host_session_id: "outside-scheduler-running-session",
            agent_id: "outside-scheduler-agent",
          },
        }),
      }
    );
    const forbiddenCreate = await forbiddenCreateResponse.json();
    assert(
      forbiddenCreateResponse.status === 400 &&
        forbiddenCreate.error ===
          "outside_scheduler_running_session_target_forbidden",
      `outside Scheduler create should reject running_session, got ${
        forbiddenCreateResponse.status
      }: ${JSON.stringify(forbiddenCreate)}`
    );

    const updateResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
        created.schedule.id
      )}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          command_text: "P12.5 dashboard scheduler prompt updated",
          enabled: true,
          rule: {
            type: "daily",
            time: "09:30",
            timezone: "UTC",
          },
          target: {
            kind: "session_setup_record",
            session_setup_record_id: forbiddenSessionSetupId,
            agent_id: forbiddenAgentId,
            session_setup_payload: sessionSetupPayload,
            session_setup_fields: {
              provider: "codex",
              model: "gpt-5-codex",
              agent_folder: routeAgentFolderA,
              approval_policy: "never",
            },
          },
        }),
      }
    );
    const updated = await updateResponse.json();
    assert(
      updateResponse.status === 200,
      `expected scheduler update 200, got ${updateResponse.status}`
    );
    assert(
      updated.schedule.enabled === true &&
        updated.schedule.editable_rule.type === "daily" &&
        updated.schedule.editable_rule.time === "09:30",
      "Scheduler UI update should persist enabled state and rule edits"
    );

    const textOnlyUpdateResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
        created.schedule.id
      )}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          command_text: "P12.5 dashboard scheduler prompt text-only",
        }),
      }
    );
    const textOnlyUpdated = await textOnlyUpdateResponse.json();
    assert(
      textOnlyUpdateResponse.status === 200,
      `expected scheduler text-only update 200, got ${
        textOnlyUpdateResponse.status
      }: ${JSON.stringify(textOnlyUpdated)}`
    );
    assert(
      textOnlyUpdated.schedule.command_text ===
        "P12.5 dashboard scheduler prompt text-only" &&
        textOnlyUpdated.schedule.enabled === true &&
        textOnlyUpdated.schedule.status === "active" &&
        textOnlyUpdated.schedule.editable_rule.type === "daily" &&
        textOnlyUpdated.schedule.editable_rule.time === "09:30" &&
        textOnlyUpdated.schedule.editable_target_binding.kind ===
          "setup_snapshot" &&
        textOnlyUpdated.schedule.editable_target_binding.setup_snapshot
          .agent_folder === routeAgentFolderA &&
        textOnlyUpdated.schedule.next_run_at === updated.schedule.next_run_at,
      "Scheduler UI text-only PATCH should preserve setup snapshot target, rule, enabled status, and next run"
    );

    const forbiddenUpdateResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
        created.schedule.id
      )}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          command_text: "forbidden outside scheduler running session update",
          enabled: true,
          rule: {
            type: "daily",
            time: "09:00",
            timezone: "UTC",
          },
          target: {
            kind: "running_session",
            host_session_id: "outside-scheduler-running-session",
            agent_id: "outside-scheduler-agent",
          },
        }),
      }
    );
    const forbiddenUpdate = await forbiddenUpdateResponse.json();
    assert(
      forbiddenUpdateResponse.status === 400 &&
        forbiddenUpdate.error ===
          "outside_scheduler_running_session_target_forbidden",
      `outside Scheduler update should reject running_session, got ${
        forbiddenUpdateResponse.status
      }: ${JSON.stringify(forbiddenUpdate)}`
    );

    const detailResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
        created.schedule.id
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const detail = await detailResponse.json();
    assert(
      detailResponse.status === 200,
      `expected scheduler detail 200, got ${detailResponse.status}`
    );
    assert(
      detail.schedule.id === created.schedule.id &&
        detail.schedule.editable_target_binding.kind === "setup_snapshot" &&
        detail.schedule.editable_target_binding.setup_snapshot.agent_folder ===
          routeAgentFolderA &&
        detail.schedule.target_binding.setup_snapshot_present === true,
      "Scheduler UI detail should expose authenticated copied setup snapshot edit fields"
    );

    const testRunResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
        created.schedule.id
      )}/test-run`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const testRun = await testRunResponse.json();
    assert(
      testRunResponse.status === 200,
      `expected scheduler test-run 200, got ${
        testRunResponse.status
      }: ${JSON.stringify(testRun)}`
    );
    assert(
      testRun.scheduler_command === "host_scheduler_test_run" &&
        testRun.bounded_test_run === true &&
        testRun.direct_provider_run === true &&
        testRun.status === "test_run_dispatched" &&
        testRun.dispatch_queued === true,
      "Scheduler UI test-run should execute one bounded dashboard-authenticated direct provider path"
    );
    assert(
        testRun.schedule.id === created.schedule.id &&
        testRun.schedule.serialization_scope ===
          "authenticated_dashboard_host_scheduler_ui" &&
        testRun.storage_owner === "agent_folder_oysterun_schedulers_json" &&
        testRun.browser_local_storage_owner === false &&
        testRun.matrix_db_owner === false,
      "Scheduler UI test-run should preserve dashboard scope and Host ownership"
    );

    const runsResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
        created.schedule.id
      )}/runs?limit=10`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const runsBody = await runsResponse.json();
    assert(
      runsResponse.status === 200 &&
        runsBody.status === "host_scheduler_runs" &&
        Array.isArray(runsBody.runs) &&
        runsBody.runs.length >= 1,
      `expected scheduler runs list 200, got ${
        runsResponse.status
      }: ${JSON.stringify(runsBody)}`
    );
    assert(
      runsBody.runs[0].outcome === "success" &&
        runsBody.runs[0].trigger_type === "manual_test" &&
        runsBody.runs[0].has_log === true &&
        !Object.hasOwn(runsBody.runs[0], "stdout") &&
        !Object.hasOwn(runsBody.runs[0], "stderr"),
      "Scheduler runs endpoint should expose recent outcomes without raw provider logs"
    );
    const runLogResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
        created.schedule.id
      )}/runs/${encodeURIComponent(runsBody.runs[0].id)}/log`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const runLogBody = await runLogResponse.json();
    assert(
      runLogResponse.status === 200 &&
        runLogBody.status === "host_scheduler_run_log" &&
        runLogBody.log?.raw_log_dashboard_auth_only === true &&
        typeof runLogBody.log.stdout === "string" &&
        typeof runLogBody.log.stderr === "string",
      `expected scheduler run log endpoint 200, got ${
        runLogResponse.status
      }: ${JSON.stringify(runLogBody)}`
    );

    const routeSchedulerStoreAfterTestRun = new SchedulerStore({
      configDir: tempConfigDir,
    });
    try {
      const routeSchedulerServiceAfterTestRun = new SchedulerService({
        store: routeSchedulerStoreAfterTestRun,
        getBrowserRootProjects: () => [
          { project_id: forbiddenAgentId, agent_folder: routeAgentFolderA },
        ],
      });
      const genericAfterTestRun =
        routeSchedulerServiceAfterTestRun.serializeHostScheduleForApi(
          routeSchedulerServiceAfterTestRun.requireHostSchedule(
            created.schedule.id
          )
        );
      const genericAfterTestRunJson = JSON.stringify(genericAfterTestRun);
      assert(
        !genericAfterTestRunJson.includes(forbiddenSessionSetupId) &&
          !genericAfterTestRunJson.includes(forbiddenAgentId) &&
          !genericAfterTestRunJson.includes(
            "P12.5 dashboard scheduler prompt updated"
          ) &&
          !genericAfterTestRunJson.includes(
            "P12.5 dashboard scheduler prompt text-only"
          ),
        "Generic Host schedule serialization must stay redacted after dashboard test-run"
      );
      assert(
          genericAfterTestRun.last_status === "dispatched" &&
          genericAfterTestRun.last_run_at &&
          genericAfterTestRun.last_log_summary.includes("exec completed") &&
          genericAfterTestRun.last_error_summary === null,
        "Generic Host schedule output should retain redacted dispatched test-run status"
      );
    } finally {
      routeSchedulerStoreAfterTestRun.close();
    }

    const schedulerSessionsResponse = await fetch(
      `${routeTestServer.baseURL}/sessions`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const schedulerSessions = await schedulerSessionsResponse.json();
    const schedulerStartedSession = schedulerSessions.sessions.find(
      (session) =>
        session.agentId === forbiddenAgentId && session.alive === true
    );
    assert(
      !schedulerStartedSession,
      "Session Setup scheduler test-run must not create a live Host session; it should use bounded direct provider dispatch only"
    );

    const deleteResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
        created.schedule.id
      )}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const deleted = await deleteResponse.json();
    assert(
      deleteResponse.status === 200,
      `expected scheduler delete 200, got ${deleteResponse.status}`
    );
    assert(
      deleted.status === "deleted",
      `unexpected scheduler delete status ${deleted.status}`
    );

    const finalListResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const finalList = await finalListResponse.json();
    assert(
      finalListResponse.status === 200,
      `expected final scheduler list 200, got ${finalListResponse.status}`
    );
    assert(
      finalList.host_timezone === getHostSystemTimezone(),
      "Scheduler UI list should expose the read-only Host timezone"
    );
    assert(
      !finalList.schedules.some((row) => row.id === created.schedule.id),
      "Scheduler UI delete should remove the Host schedule row"
    );
  }
);

await testAsync(
  "scheduler dashboard saved-session target runs through direct provider without creating a live session",
  async () => {
    await restoreRouteDefaultBrowseRoot();
    const agentId = "agent-p12-5-saved-session";
    const savedSessionId = "scheduler-saved-source-history";
    saveRouteHistoryRecord({
      sessionId: savedSessionId,
      sessionName: "scheduler saved source",
      agentId,
      agentFolder: routeAgentFolderA,
      runtime: "codex",
      model: "gpt-5-codex",
      providerResumeId: "codex-scheduler-saved-source-provider",
    });
    const sessionsBeforeRunResponse = await fetch(
      `${routeTestServer.baseURL}/sessions`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const sessionsBeforeRun = await sessionsBeforeRunResponse.json();
    assert(
      !sessionsBeforeRun.sessions.some(
        (session) => session.sessionId === savedSessionId
      ),
      "saved-session resolver test must start without a pre-existing running source session"
    );
    await waitForCondition(
      "saved-session history seed visible to Host",
      async () => {
        return routeSessionHistoryManager
          .getSessionHistory()
          .find((entry) => entry.session_id === savedSessionId);
      },
      5000
    );

    const createResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          command_text: "P12.5 saved-session scheduler prompt",
          enabled: false,
          rule: {
            type: "daily",
            time: "10:45",
            timezone: "UTC",
          },
          target: {
            kind: "saved_session",
            saved_session_id: savedSessionId,
            agent_id: agentId,
          },
        }),
      }
    );
    const created = await createResponse.json();
    assert(
      createResponse.status === 201,
      `expected saved-session schedule create 201, got ${
        createResponse.status
      }: ${JSON.stringify(created)}`
    );
    assert(
      created.schedule.editable_target_binding.kind === "setup_snapshot" &&
        created.schedule.editable_target_binding.setup_snapshot.agent_folder ===
          routeAgentFolderA &&
        created.schedule.target_binding.setup_snapshot_present === true,
      "saved-session schedule should persist a copied setup snapshot target"
    );

    const testRunResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
        created.schedule.id
      )}/test-run`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const testRun = await testRunResponse.json();
    assert(
      testRunResponse.status === 200,
      `expected saved-session test-run 200, got ${
        testRunResponse.status
      }: ${JSON.stringify(testRun)}`
    );
    assert(
      testRun.status === "test_run_dispatched" &&
        testRun.dispatch_queued === true &&
        testRun.direct_provider_run === true &&
        testRun.schedule.last_status === "dispatched" &&
        testRun.schedule.last_run_at &&
        testRun.schedule.last_log_summary.includes("exec completed"),
      "saved-session test-run should dispatch through direct provider path"
    );

    const sessionsAfterRunResponse = await fetch(
      `${routeTestServer.baseURL}/sessions`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const sessionsAfterRun = await sessionsAfterRunResponse.json();
    const resumedSession = sessionsAfterRun.sessions.find(
      (session) => session.sessionId === savedSessionId
    );
    assert(
      !resumedSession,
      "saved-session scheduler test-run must not recreate a live Host session"
    );
    const deleteResponse = await fetch(
      `${routeTestServer.baseURL}/scheduler/schedules/${encodeURIComponent(
        created.schedule.id
      )}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const deleted = await deleteResponse.json();
    assert(
      deleteResponse.status === 200 && deleted.status === "deleted",
      `expected saved-session schedule delete, got ${
        deleteResponse.status
      }: ${JSON.stringify(deleted)}`
    );
  }
);

await setupThrough(34);
test("P12 PostFix3 outside Scheduler contract removes running-session target drift", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const schedulerServiceSource = readFileSync(
    join(__dirname, "scheduler-service.mjs"),
    "utf-8"
  );
  assert(
    serverSource.includes(
      'throw new Error("outside_scheduler_running_session_target_forbidden")'
    ) &&
      schedulerServiceSource.includes(
        "function assertOutsideSchedulerTargetBindingAllowed"
      ) &&
      schedulerServiceSource.includes(
        'target_binding_scope: "portable_setup_snapshot"'
      ) &&
      schedulerServiceSource.includes(
        '"outside_scheduler_requires_copied_setup_snapshot"'
      ),
    "Host outside Scheduler API/service must fail closed for running_session and require copied setup snapshots"
  );
});

await testAsync(
  "P56PostFix1 session/stop and force stop end a Session bound at start and run Loop cleanup",
  async () => {
    const previousHostConfig = existsSync(hostConfigPath)
      ? readFileSync(hostConfigPath, "utf-8")
      : null;
    const previousHostDebugConfig = captureOptionalFile(hostDebugConfigPath);
    const startedSessionIds = [];

    async function startUnboundDebugFixtureSession(label) {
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
              agent_id: `p56postfix1-unbound-stop-${label}`,
              agent_folder: routeAgentFolderA,
              provider: "debug-fixture",
              model: "1s",
              permission_mode: "default",
              session_name: `P56PostFix1 unbound stop ${label}`,
            })
          ),
        }
      );
      const started = await startResponse.json();
      assert(
        startResponse.status === 200,
        `expected unbound debug fixture start 200, got ${
          startResponse.status
        }: ${JSON.stringify(started)}`
      );
      startedSessionIds.push(started.session_id);
      return started.session_id;
    }

    async function assertStopped(sessionId) {
      const statusResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/session/status?session_id=${encodeURIComponent(sessionId)}`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const statusBody = await statusResponse.json();
      assert(
        statusResponse.status === 404 &&
          statusBody.error === "Session not found",
        `expected stopped unbound session to be absent, got ${
          statusResponse.status
        }: ${JSON.stringify(statusBody)}`
      );
    }

    // session/start binds the Matrix room (materializeRouteCMatrixBindingForSessionStart),
    // so a started Session is never unbound at stop and claims no unbound cleanup.
    function assertBoundStopResponse({ body }) {
      assert(
        !Object.prototype.hasOwnProperty.call(body, "routec_control_semantic_unbound_cleanup"),
        `expected no unbound stop cleanup for a Session bound at start, got ${JSON.stringify(body)}`
      );
      assert(
        body.session_loop_runtime_cleanup &&
          ["cleared", "already_clear"].includes(
            body.session_loop_runtime_cleanup.status
          ),
        "stop must still run P59 session Loop runtime cleanup after successful stop/kill"
      );
    }

    try {
      hostConfig.writeConfig({
        debug_fixture_provider_enabled: true,
      });

      const nonForceSessionId =
        await startUnboundDebugFixtureSession("nonforce");
      const stopResponse = await fetch(
        `${routeTestServer.baseURL}/session/stop`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: nonForceSessionId }),
        }
      );
      const stopBody = await stopResponse.json();
      assert(
        stopResponse.status === 200 &&
          stopBody.status === "stopped" &&
          stopBody.session_id === nonForceSessionId,
        `expected unbound session stop 200, got ${
          stopResponse.status
        }: ${JSON.stringify(stopBody)}`
      );
      assertBoundStopResponse({ body: stopBody });
      await assertStopped(nonForceSessionId);

      const forceSessionId = await startUnboundDebugFixtureSession("force");
      const forceStopResponse = await fetch(
        `${routeTestServer.baseURL}/session/stop`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: forceSessionId, force: true }),
        }
      );
      const forceStopBody = await forceStopResponse.json();
      assert(
        forceStopResponse.status === 200 &&
          forceStopBody.status === "killed" &&
          forceStopBody.session_id === forceSessionId,
        `expected unbound force stop 200, got ${
          forceStopResponse.status
        }: ${JSON.stringify(forceStopBody)}`
      );
      assertBoundStopResponse({ body: forceStopBody });
      await assertStopped(forceSessionId);
    } finally {
      for (const sessionId of startedSessionIds) {
        try {
          ensureRouteCMatrixControlBinding({
            sessionId,
            agentId: "p56postfix1-unbound-stop-cleanup",
            provider: "debug-fixture",
          });
          await fetch(`${routeTestServer.baseURL}/session/stop`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${routeTestToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ session_id: sessionId, force: true }),
          });
        } catch {}
      }
      if (previousHostConfig === null) {
        rmSync(hostConfigPath, { force: true });
      } else {
        writeFileSync(hostConfigPath, previousHostConfig);
      }
      restoreOptionalFile(hostDebugConfigPath, previousHostDebugConfig);
    }
  }
);

await finishBoundaryTests();
