import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";

import {
  buildNodeNpmChildEnvironment,
  resolveNodeNpmRuntimeIdentity,
  writeNodeNpmRuntimeIdentity,
} from "./node-npm-runtime-identity.mjs";
import {
  buildHostLifecycleRecoveryPlan,
} from "./host-lifecycle-recovery.mjs";
import {
  evaluateCompletedRestartRecovery,
  isUpdateOperationBlocking,
  readUpdateOperationState,
  shouldRequireUpdateOperationRecovery,
  writeUpdateOperationState,
} from "./update-reminder-state.mjs";
import {
  runUpdateRestartTransaction,
} from "../tool_scripts/oysterun_update_restart_runner.mjs";
import {
  shouldSkipVerifiedActivePackage,
} from "../tool_scripts/install_oysterun_update.mjs";
import { SessionManager } from "./session-manager.mjs";

const ROOT = join(import.meta.dirname, "..");
const read = (relativePath) => readFileSync(join(ROOT, relativePath), "utf8");

function runBash(source, env = {}) {
  return spawnSync("/bin/bash", ["-c", source], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

const identity = Object.freeze({
  node_path: "/opt/oysterun/node22/bin/node",
  npm_cli_path: "/opt/oysterun/node22/lib/node_modules/npm/bin/npm-cli.js",
  toolchain_identity_digest: "a".repeat(64),
});

const recoveryOperation = Object.freeze({
  operation_id: "p117-operation",
  status: "update_recovery_required",
  running: false,
  transaction_kind: "update_beta_and_restart",
  channel: "beta",
  current_version: "1.5.7-beta.9001",
  target_version: "1.5.7-beta.9002",
  updated_at: "2026-08-13T00:00:00.000Z",
  error: "bounded failure",
  error_redacted: true,
});

test("P117 exact-version repair bypasses only the verified-active update no-op", () => {
  const versions = {
    activeVersion: "1.5.7-beta.9001",
    expectedVersion: "1.5.7-beta.9001",
  };
  assert.equal(shouldSkipVerifiedActivePackage(versions), true);
  assert.equal(
    shouldSkipVerifiedActivePackage({ ...versions, forceReinstall: true }),
    false
  );
  assert.equal(
    shouldSkipVerifiedActivePackage({
      activeVersion: "1.5.7-beta.9001",
      expectedVersion: "1.5.7-beta.9002",
      forceReinstall: false,
    }),
    false
  );
});

test("P117 Host Node environment replaces conflicting outer selectors for the full npm child tree", () => {
  const env = buildNodeNpmChildEnvironment(identity, {
    PATH: "/opt/node25/bin:/custom/bin:/usr/bin",
    NODE: "/opt/node25/bin/node",
    NODE_PATH: "/opt/node25/lib/node_modules",
    NODE_OPTIONS: "--require=/tmp/outer-hook.cjs",
    NVM_BIN: "/opt/node25/bin",
    NVM_DIR: "/tmp/nvm",
    VOLTA_HOME: "/tmp/volta",
    npm_execpath: "/opt/node25/lib/node_modules/npm/bin/npm-cli.js",
    npm_node_execpath: "/opt/node25/bin/node",
    npm_config_prefix: "/tmp/outer-prefix",
    OYSTERUN_TEST_SENTINEL: "preserved",
  });

  assert.equal(env.PATH.split(":" )[0], "/opt/oysterun/node22/bin");
  assert.equal(env.NODE, identity.node_path);
  assert.equal(env.npm_node_execpath, identity.node_path);
  assert.equal(env.npm_execpath, identity.npm_cli_path);
  assert.equal(env.OYSTERUN_NODE_BIN, identity.node_path);
  assert.equal(env.OYSTERUN_NPM_CLI, identity.npm_cli_path);
  assert.equal(env.OYSTERUN_TEST_SENTINEL, "preserved");
  for (const key of [
    "NODE_PATH",
    "NODE_OPTIONS",
    "NVM_BIN",
    "NVM_DIR",
    "VOLTA_HOME",
    "npm_config_prefix",
  ]) {
    assert.equal(Object.hasOwn(env, key), false, `${key} survived sanitization`);
  }
  for (const required of ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]) {
    assert.ok(env.PATH.split(":" ).includes(required));
  }
});

test("P117 wrong-outer-Node control keeps the Host Node authoritative", (t) => {
  const hostIdentity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  assert.equal(hostIdentity.node_version, process.version);
  // The wrong outer Node is an owned fixture, so the control does not depend on
  // which Node, if any, this machine has in a package-manager folder.
  const outerBin = mkdtempSync(join(tmpdir(), "oysterun-p117-outer-node-"));
  t.after(() => rmSync(outerBin, { recursive: true, force: true }));
  const outerNode = join(outerBin, "node");
  writeFileSync(
    outerNode,
    `#!/bin/sh\necho '${JSON.stringify({ execPath: outerNode, version: "v0.0.0-p117-outer", abi: "0" })}'\n`,
    { mode: 0o755 }
  );
  const outerPath = `${outerBin}:/usr/bin:/bin`;
  const candidateEnv = buildNodeNpmChildEnvironment(hostIdentity, {
    ...process.env,
    PATH: outerPath,
    NODE: outerNode,
    npm_node_execpath: outerNode,
  });
  const readNode = (env) =>
    JSON.parse(
      execFileSync("/usr/bin/env", ["node", "-p", "JSON.stringify({execPath:process.execPath,version:process.version,abi:process.versions.modules})"], {
        env,
        encoding: "utf8",
      })
    );
  const candidate = readNode(candidateEnv);
  assert.equal(candidate.execPath, hostIdentity.node_path);
  assert.equal(candidate.version, hostIdentity.node_version);
  assert.equal(candidate.abi, hostIdentity.node_abi);

  const historical = readNode({
    ...process.env,
    PATH: outerPath,
  });
  assert.equal(historical.execPath, outerNode);
  assert.notEqual(historical.version, hostIdentity.node_version);
  assert.notEqual(historical.abi, hostIdentity.node_abi);
});

test("P117 post-activation preflight accepts only the attempt-retained current Host cwd", (t) => {
  const fixture = mkdtempSync(join(tmpdir(), "oysterun-p117-retained-cwd-"));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const prefix = join(fixture, "prefix");
  const activeRoot = join(prefix, "lib", "node_modules", "oysterun");
  const operationRoot = join(prefix, ".oysterun-update-P117fixture");
  const retainedCwdPath = join(operationRoot, "previous-oysterun", "host-service");
  const failedRetainedCwdPath = join(operationRoot, "failed-oysterun", "host-service");
  mkdirSync(activeRoot, { recursive: true });
  mkdirSync(retainedCwdPath, { recursive: true });
  mkdirSync(failedRetainedCwdPath, { recursive: true });
  const retainedCwd = realpathSync(retainedCwdPath);
  const failedRetainedCwd = realpathSync(failedRetainedCwdPath);

  const commonPath = join(ROOT, "tool_scripts", "oysterun_service_common.sh");
  const result = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
ROOT_DIR="$ACTIVE_ROOT"
resolve_preflight_current_host_cwd "$RETAINED_CWD"`,
    {
      COMMON_PATH: commonPath,
      ACTIVE_ROOT: activeRoot,
      RETAINED_CWD: retainedCwd,
    }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), retainedCwd);

  const failedResult = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
ROOT_DIR="$ACTIVE_ROOT"
resolve_preflight_current_host_cwd "$RETAINED_CWD"`,
    {
      COMMON_PATH: commonPath,
      ACTIVE_ROOT: activeRoot,
      RETAINED_CWD: failedRetainedCwd,
    }
  );
  assert.equal(failedResult.status, 0, failedResult.stderr);
  assert.equal(failedResult.stdout.trim(), failedRetainedCwd);

  const ordinary = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
ROOT_DIR="$ACTIVE_ROOT"
HOST_DIR="$ACTIVE_ROOT/host-service"
resolve_preflight_current_host_cwd ""`,
    { COMMON_PATH: commonPath, ACTIVE_ROOT: activeRoot }
  );
  assert.equal(ordinary.status, 0, ordinary.stderr);
  assert.equal(ordinary.stdout.trim(), join(activeRoot, "host-service"));

  for (const invalid of [
    join(fixture, "outside", "previous-oysterun", "host-service"),
    join(operationRoot, "staging", "host-service"),
    join(prefix, "previous-oysterun", "host-service"),
    "relative/previous-oysterun/host-service",
  ]) {
    const rejected = runBash(
      `set -euo pipefail
source "$COMMON_PATH"
ROOT_DIR="$ACTIVE_ROOT"
resolve_preflight_current_host_cwd "$INVALID_CWD"`,
      {
        COMMON_PATH: commonPath,
        ACTIVE_ROOT: activeRoot,
        INVALID_CWD: invalid,
      }
    );
    assert.notEqual(rejected.status, 0, `accepted unsafe cwd ${invalid}`);
  }

  const server = read("host-service/server.mjs");
  const preflight = read("tool_scripts/preflight_oysterun_restart.sh");
  const releaseService = read("tool_scripts/oysterun_release_service.sh");
  const restart = read("tool_scripts/restart_oysterun.sh");
  const runner = read("tool_scripts/oysterun_update_restart_runner.mjs");
  assert.match(server, /expectedCurrentHostCwd: retainedCurrentHostCwd/);
  assert.match(preflight, /--expected-retained-current-host-cwd/);
  assert.match(restart, /--expected-retained-current-host-cwd/);
  assert.match(
    releaseService,
    /--expected-retained-current-host-cwd\)\s+[\s\S]*?RESTART_ARGS\+=\("\$1" "\$2"\)[\s\S]*?if \[\[ "\$\{#RESTART_QR_ARGS\[@\]\}" -gt 0 \]\]; then\s+print_login_qr_after_service_ready "\$\{RESTART_QR_ARGS\[@\]\}"\s+else\s+print_login_qr_after_service_ready/
  );
  assert.match(
    runner,
    /runService\("service:restart",\s*\{\s*expectedRetainedCurrentHostCwd/
  );
});

test("P117 Host restart restores host-session fixture identity exactly once", async (t) => {
  const fixture = mkdtempSync(join(tmpdir(), "oysterun-p117-host-session-"));
  const priorConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = join(fixture, "config");
  mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
  t.after(() => {
    if (priorConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = priorConfigDir;
    rmSync(fixture, { recursive: true, force: true });
  });
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true, wrote: false }),
    },
  });
  const sessionId = "p117-host-session-restore";
  const restored = manager.restoreHostRestartState(
    [
      {
        session_id: sessionId,
        session_name: "P117 host-session restore",
        agent_id: "p117-host-session-agent",
        agent_folder: fixture,
        provider: "debug-fixture",
        fixture_resume_generation: 0,
        alive_before_restart: true,
        ready_before_restart: true,
      },
    ],
    { restartId: "p117-restart" }
  );
  assert.equal(restored.restored.length, 1, JSON.stringify(restored));
  assert.equal(restored.failed.length, 0);
  const live = manager.getSession(sessionId);
  assert.equal(live.resumeSessionId, sessionId);
  assert.equal(live.fixtureResumeGeneration, 1);
  const restartSnapshot = manager.snapshotHostRestartState();
  assert.equal(restartSnapshot[0].session_id, sessionId);
  assert.equal(restartSnapshot[0].fixture_resume_generation, 1);
  assert.equal(restartSnapshot[0].provider_resume_id, null);
  const second = manager.restoreHostRestartState(
    [
      {
        session_id: sessionId,
        agent_id: "p117-host-session-agent",
        agent_folder: fixture,
        provider: "debug-fixture",
        fixture_resume_generation: 0,
        alive_before_restart: true,
      },
    ],
    { restartId: "p117-restart-replay" }
  );
  assert.equal(second.restored.length, 0);
  assert.equal(second.skipped[0].reason, "already_live");
  await manager.stopSession(sessionId);
});

test("P117 every crash boundary becomes recoverable only after its bounded owner lease", () => {
  const updatedAt = "2026-08-13T02:00:00.000Z";
  for (const status of [
    "recovery_preflight",
    "resolving_update",
    "preparing_update",
    "preparing_repair",
    "installing",
    "prepared_update",
    "restart_scheduled",
    "restart_runner_started",
    "restore_runner_started",
    "post_restart_health_failed",
  ]) {
    const operation = {
      operation_id: `p117-${status}`,
      status,
      running: true,
      updated_at: updatedAt,
      runner_lease_expires_at: "2026-08-13T02:05:00.000Z",
    };
    assert.equal(
      shouldRequireUpdateOperationRecovery(operation, {
        nowMs: Date.parse("2026-08-13T02:04:59.999Z"),
      }),
      false,
      `${status} expired early`
    );
    assert.equal(
      shouldRequireUpdateOperationRecovery(operation, {
        nowMs: Date.parse("2026-08-13T02:05:00.000Z"),
      }),
      true,
      `${status} did not become recoverable`
    );
  }
});

test("P117 completed replacement restart closes without replaying the restart", () => {
  const operation = {
    ...recoveryOperation,
    status: "update_recovery_required",
    recovery_boundary: "restart_runner_started",
    transaction_kind: "update_beta_and_restart",
    restart_id: "p117-restart-completed",
    runner_started_at: "2026-08-13T02:00:00.000Z",
  };
  const resultReceipt = {
    operation_id: operation.operation_id,
    status: "activation_pending_restart",
    expected_version: operation.target_version,
    activated_version: operation.target_version,
    preparation_status: "verified",
    package_load_status: "staged_and_activated_verified",
    configuration_status: "compatible",
    rollback_available: true,
    operation_cleanup_completed: false,
  };
  const runtimeMetadata = {
    package_version: operation.target_version,
    node_npm_identity_digest: identity.toolchain_identity_digest,
    stack_name: "test_w117",
    pid: 11722,
    started_at: "2026-08-13T02:00:10.000Z",
  };
  const restartRestoreState = {
    schema: "oysterun_host_restart_restore_state",
    version: 1,
    state: "consumed",
    restart_id: operation.restart_id,
    stack_name: "test_w117",
    prompt_replay_policy: "never_replay_prompts_or_terminal_commands",
    consumed_at: "2026-08-13T02:00:11.000Z",
    restore_result: {
      prompt_replay: false,
      terminal_command_replay: false,
      idempotent_consume: true,
    },
  };
  const evaluate = (overrides = {}) =>
    evaluateCompletedRestartRecovery({
      operation,
      currentVersion: operation.target_version,
      runtimeMetadata,
      currentPid: runtimeMetadata.pid,
      identityDigest: identity.toolchain_identity_digest,
      stackName: "test_w117",
      hostHealthy: true,
      runnerAlive: false,
      resultReceipt,
      resultReceiptBoundary: null,
      restartRestoreState,
      ...overrides,
    });
  assert.equal(evaluate().eligible, true);
  assert.equal(evaluate({ runnerAlive: true }).eligible, false);
  assert.equal(evaluate({ hostHealthy: false }).eligible, false);
  assert.equal(
    evaluate({
      restartRestoreState: {
        ...restartRestoreState,
        state: "prepared",
      },
    }).eligible,
    false
  );
  assert.equal(
    evaluate({
      resultReceipt: {
        ...resultReceipt,
        operation_cleanup_completed: true,
      },
    }).eligible,
    false
  );
});

test("P117 recovery planner silently closes only proof-complete stale operations", () => {
  const complete = buildHostLifecycleRecoveryPlan({
    operation: recoveryOperation,
    currentVersion: "1.5.7-beta.9003",
    runnerAlive: false,
    supersededEvaluation: { eligible: true, boundaries: [] },
  });
  assert.equal(complete.outcome, "automatic_closeout");
  assert.equal(complete.user_action, null);
  assert.equal(complete.package_mutated, false);
  assert.equal(complete.host_restarted, false);

  const incomplete = buildHostLifecycleRecoveryPlan({
    operation: recoveryOperation,
    currentVersion: "1.5.7-beta.9003",
    runnerAlive: false,
    supersededEvaluation: {
      eligible: false,
      recovery_boundary: "current_runtime_receipt_missing",
      boundaries: ["current_runtime_receipt_missing"],
    },
  });
  assert.equal(incomplete.outcome, "owner_action_required");
  assert.equal(incomplete.user_action.kind, "repair_and_restart");
  // P298: an unfinished install is retried through Update & Restart.
  assert.equal(incomplete.user_action.label, "Update & Restart");
  assert.match(incomplete.user_action.description, /Sessions and settings will be kept/);
});

test("P117 recovery planner exposes real complete, repair, restore, running, and diagnostic outcomes", () => {
  const prepared = buildHostLifecycleRecoveryPlan({
    operation: recoveryOperation,
    preparationReceipt: {
      operation_id: recoveryOperation.operation_id,
      status: "activation_pending_restart",
      expected_version: recoveryOperation.target_version,
      rollback_available: true,
    },
    runnerAlive: false,
  });
  assert.equal(prepared.user_action.kind, "complete_update_and_restart");
  assert.equal(prepared.user_action.label, "Update & Restart");

  const receiptWithoutIdentity = buildHostLifecycleRecoveryPlan({
    operation: recoveryOperation,
    preparationReceipt: {
      status: "activation_pending_restart",
      expected_version: recoveryOperation.target_version,
      rollback_available: true,
    },
    runnerAlive: false,
  });
  assert.equal(receiptWithoutIdentity.user_action.kind, "repair_and_restart");

  const incompatible = buildHostLifecycleRecoveryPlan({
    operation: { ...recoveryOperation, status: "native_abi_mismatch" },
    preparationReceipt: {
      operation_id: recoveryOperation.operation_id,
      status: "failed",
      failure_code: "native_abi_mismatch",
    },
    runnerAlive: false,
  });
  assert.equal(incompatible.user_action.kind, "repair_and_restart");

  const interruptedRollback = buildHostLifecycleRecoveryPlan({
    operation: {
      ...recoveryOperation,
      status: "update_recovery_required",
      recovery_boundary: "post_restart_health_failed",
    },
    preparationReceipt: {
      operation_id: recoveryOperation.operation_id,
      status: "activation_pending_restart",
      expected_version: recoveryOperation.target_version,
      rollback_available: true,
    },
    runnerAlive: false,
  });
  assert.equal(interruptedRollback.user_action.kind, "restore_and_restart");
  assert.equal(
    interruptedRollback.reason_code,
    "retained_last_working_package_available"
  );

  const rollback = buildHostLifecycleRecoveryPlan({
    operation: { ...recoveryOperation, status: "rollback_failed" },
    preparationReceipt: {
      operation_id: recoveryOperation.operation_id,
      status: "rollback_failed",
      rollback_available: true,
      previous_version: "1.5.7-beta.9001",
      operation_root: "/bounded/prefix/.oysterun-update-fixture",
    },
    runnerAlive: false,
  });
  assert.equal(rollback.user_action.kind, "restore_and_restart");
  assert.equal(rollback.user_action.label, "Restore and restart");

  const staleRollbackStatus = buildHostLifecycleRecoveryPlan({
    operation: {
      ...recoveryOperation,
      status: "post_restart_health_failed",
      running: false,
    },
    preparationReceipt: {
      operation_id: recoveryOperation.operation_id,
      status: "post_restart_health_failed",
      rollback_available: true,
    },
    runnerAlive: false,
  });
  assert.equal(staleRollbackStatus.user_action.kind, "restore_and_restart");

  const active = buildHostLifecycleRecoveryPlan({
    operation: { ...recoveryOperation, status: "restart_runner_started", running: true },
    runnerAlive: true,
  });
  assert.equal(active.outcome, "operation_running");
  assert.equal(active.user_action, null);

  const contradictory = buildHostLifecycleRecoveryPlan({
    operation: {
      ...recoveryOperation,
      channel: null,
      target_version: null,
    },
    runnerAlive: false,
  });
  assert.equal(contradictory.user_action.kind, "export_diagnostics");
  assert.equal(contradictory.user_action.label, "Download diagnostic summary");

  assert.equal(
    isUpdateOperationBlocking({
      operation_id: "failed-repair",
      status: "native_abi_mismatch",
      next_safe_action: "repair_and_restart",
    }),
    true
  );
  assert.equal(
    isUpdateOperationBlocking({
      operation_id: "closed",
      status: "superseded_reconciled",
      next_safe_action: null,
    }),
    false
  );
});

test("P117 source contract keeps one coordinator and full child environment propagation", () => {
  const server = read("host-service/server.mjs");
  const installer = read("tool_scripts/install_oysterun_update.mjs");
  const runner = read("tool_scripts/oysterun_update_restart_runner.mjs");
  const serviceCommon = read("tool_scripts/oysterun_service_common.sh");

  assert.match(server, /scheduleHostLifecycleTransaction/);
  assert.equal(
    (server.match(/async function scheduleHostLifecycleTransaction\(/g) || [])
      .length,
    1
  );
  const regularReservation = server.indexOf('status: "resolving_update"');
  const registryAwait = server.indexOf("await checkOysterunNpmBetaUpdate()", regularReservation);
  assert.ok(
    regularReservation >= 0 && registryAwait > regularReservation,
    "regular updates must claim the one lifecycle owner before registry await"
  );
  assert.match(server, /repair_and_restart/);
  assert.match(
    server,
    /repairRequested\s*\?\s*\["--force-reinstall",\s*"1"\]/
  );
  assert.match(server, /restore_and_restart/);
  assert.match(server, /complete_update_and_restart/);
  assert.match(
    server,
    /async function schedulePreparedLifecycleRecovery[\s\S]*?kind === "complete_update_and_restart"[\s\S]*?resolveRetainedCurrentHostCwdForPreflight\(\{[\s\S]*?receipt: preparation\.receipt,[\s\S]*?expectedCurrentHostCwd: expectedRetainedCurrentHostCwd/
  );
  assert.match(server, /maybeCloseSupersededOysterunUpdateRecovery/);
  assert.match(server, /automatic_closeout_receipt_not_verified/);
  assert.match(server, /recovery_boundary: operation\.status/);
  assert.match(server, /lifecycleOwnerRunning\(operation\)/);
  assert.match(
    server,
    /status: failureCode,[\s\S]*?running: false,[\s\S]*?lifecycle_owner_pid: null,[\s\S]*?runner_pid: null/
  );
  assert.match(
    server,
    /status: "runtime_validation_failed",[\s\S]*?phase: "Preparation receipt missing",[\s\S]*?running: false,[\s\S]*?lifecycle_owner_pid: null,[\s\S]*?runner_pid: null/
  );
  assert.match(installer, /buildNodeNpmChildEnvironment/);
  assert.match(installer, /const forceReinstall = args\.force_reinstall === "1"/);
  assert.match(
    installer,
    /shouldSkipVerifiedActivePackage\(\{[\s\S]*?forceReinstall,[\s\S]*?\}\)/
  );
  assert.match(installer, /verifyRuntime\([\s\S]*childEnv/);
  assert.match(runner, /buildNodeNpmChildEnvironment/);
  assert.match(
    serviceCommon,
    /ROUTEC_HOST_ENV_ALLOWLIST=\([\s\S]*OYSTERUN_UPDATE_REGISTRY_URL/
  );
  assert.match(
    serviceCommon,
    /! -f "\$\{DASHBOARD_WEB_PREBUILT_MARKER\}" && ! -r "\$\{ROOT_DIR\}\/dev\/client\/web\/build-index\.mjs"/
  );
});

test("P117 Restore and restart uses the retained package once and terminal replay is a no-op", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p117-restore-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prefix = join(root, "prefix");
  const activeRoot = join(prefix, "lib", "node_modules", "oysterun");
  const operationRoot = join(prefix, ".oysterun-update-p117-restore");
  const previousRoot = join(operationRoot, "previous-oysterun");
  const failedRoot = join(operationRoot, "failed-oysterun");
  const configDir = join(root, "config");
  const resultPath = join(configDir, "operation_logs", "result.json");
  const restartStatePath = join(configDir, "restart-restore-state.json");
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  const writePackage = (path, version) => {
    mkdirSync(join(path, "bin"), { recursive: true });
    writeFileSync(
      join(path, "package.json"),
      `${JSON.stringify({ name: "oysterun", version })}\n`
    );
    writeFileSync(join(path, "bin", "oysterun.mjs"), "// fixture\n");
  };
  writePackage(activeRoot, "1.5.7-beta.9002");
  writePackage(previousRoot, "1.5.7-beta.9001");
  mkdirSync(join(configDir, "operation_logs"), { recursive: true });
  writeNodeNpmRuntimeIdentity(configDir, identity);
  const writeRestartState = (state) =>
    writeFileSync(
      restartStatePath,
      `${JSON.stringify({
        schema: "oysterun_host_restart_restore_state",
        version: 1,
        storage_owner: "host_config_dir_restart_restore_state_json",
        state,
        restart_id: "restart-p117-restore",
        stack_name: "test_w117",
        prompt_replay_policy: "never_replay_prompts_or_terminal_commands",
        ...(state === "consumed"
          ? { consumed_at: "2026-08-13T02:00:00.000Z" }
          : {}),
      })}\n`
    );
  writeRestartState("prepared");
  const operation = writeUpdateOperationState(
    {
      operation_id: "p117-restore-operation",
      status: "restart_scheduled",
      running: true,
      transaction_kind: "restore_and_restart",
      requested_action: "restore_and_restart",
      current_version: "1.5.7-beta.9001",
      target_version: "1.5.7-beta.9002",
      restart_id: "restart-p117-restore",
      result_path: resultPath,
      next_safe_action: "restore_and_restart",
      error_redacted: true,
    },
    { configDir }
  );
  writeFileSync(
    resultPath,
    `${JSON.stringify({
      schema_version: 1,
      status: "rollback_failed",
      operation_id: operation.operation_id,
      expected_version: "1.5.7-beta.9002",
      previous_version: "1.5.7-beta.9001",
      rollback_available: true,
      operation_root: operationRoot,
      active_package_root: activeRoot,
      previous_package_root: previousRoot,
      failed_package_root: failedRoot,
      global_lock_path: join(prefix, "lib", "node_modules", ".package-lock.json"),
      saved_global_lock_path: join(operationRoot, "global-package-lock.json"),
      had_global_lock: false,
      restart_restore_state_path: restartStatePath,
      saved_pre_handoff_restart_restore_state_path: join(
        operationRoot,
        "pre-handoff-restart-restore-state.json"
      ),
      had_pre_handoff_restart_restore_state: false,
      error_redacted: true,
    }, null, 2)}\n`
  );
  const args = {
    transaction_kind: "restore_and_restart",
    restore_before_restart: "1",
    operation_id: operation.operation_id,
    result_path: resultPath,
    active_package_root: activeRoot,
    config_dir: configDir,
    node_bin: identity.node_path,
    npm_cli: identity.npm_cli_path,
    identity_digest: identity.toolchain_identity_digest,
    stack: "test_w117",
    health_url: "http://127.0.0.1:39117/health",
    restart_id: "restart-p117-restore",
  };
  let serviceCalls = 0;
  const result = await runUpdateRestartTransaction(args, {
    runService(command, options) {
      assert.equal(command, "service:restart");
      assert.equal(
        options.expectedRetainedCurrentHostCwd,
        join(failedRoot, "host-service")
      );
      serviceCalls += 1;
      writeRestartState("consumed");
    },
    async probeHealth() {
      return { status: "ok", connection_mode: "direct" };
    },
  });
  assert.equal(result.status, "rolled_back");
  assert.equal(serviceCalls, 1);
  assert.equal(existsSync(operationRoot), false);
  assert.equal(
    JSON.parse(readFileSync(join(activeRoot, "package.json"), "utf8")).version,
    "1.5.7-beta.9001"
  );
  const state = readUpdateOperationState({ configDir });
  assert.equal(state.status, "rolled_back");
  assert.equal(state.session_restore_status, "consumed_without_replay");
  await runUpdateRestartTransaction(args, {
    runService() {
      serviceCalls += 1;
    },
  });
  assert.equal(serviceCalls, 1);
});
