#!/usr/bin/env node
import { writeAtomicJsonFile } from "../host-service/atomic-file.mjs";
import { compatibilityEnvironment } from "../host-service/lifecycle-compatibility.mjs";
import { runContinuityTransaction } from "./oysterun_continuity_transaction.mjs";
import { missingLifecycleRunnerArgs } from "../host-service/lifecycle-runner-args.mjs";
import { planSqliteSchemaDowngrade, applySqliteSchemaDowngrade } from "../host-service/sqlite-schema-compatibility.mjs";

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildRollbackHostEnv,
  preparePreP881RollbackTmuxCompat,
} from "../host-service/private-tmux-runtime.mjs";
import { applyRollbackEnvironmentOverridesToBootUnit } from "../host-service/linux-boot-autostart.mjs";
import {
  buildNodeNpmChildEnvironment,
  verifyPersistedNodeNpmRuntimeIdentity,
} from "../host-service/node-npm-runtime-identity.mjs";
import {
  UPDATE_RESTART_RUNNER_LEASE_MS,
  advanceLifecycleProgress,
  completeLifecycleProgress,
  failLifecycleProgress,
  isUpdateOperationTerminal,
  readUpdateOperationState,
  writeUpdateOperationState,
} from "../host-service/update-reminder-state.mjs";
import {
  HOST_RESTART_RESTORE_NO_PROMPT_REPLAY_POLICY,
  HOST_RESTART_RESTORE_STATE_SCHEMA,
  HOST_RESTART_RESTORE_STATE_VERSION,
  HOST_RESTART_RESTORE_STORAGE_OWNER,
  getHostRestartRestoreStatePath,
  readHostRestartRestoreState,
} from "../host-service/restart-restore-state.mjs";
import {
  releaseHostRestartLoginGate,
} from "../host-service/host-restart-login-gate.mjs";
import { sanitizeUpdateDiagnostic } from "./install_oysterun_update.mjs";
import {
  inspectServiceDefinition,
  restoreServiceDefinitionSnapshot,
} from "../host-service/service-definition-migration.mjs";
import {
  appendLifecycleDiagnostic,
  createLifecycleDiagnosticSummary,
  preserveLifecycleRootFailure,
  recordLifecycleTerminalOutcome,
} from "../host-service/lifecycle-diagnostics.mjs";

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function parseArgs(argv) {
  const args = { transaction_kind: "update_latest_and_restart" };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) throw new Error(`unknown argument: ${key}`);
    args[key.slice(2).replaceAll("-", "_")] = argv[++index] || null;
  }
  // P772: --result-path is checked where it is read (an update without a
  // continuity receipt); a continuity recovery or recheck does not use it.
  const [missing] = missingLifecycleRunnerArgs(args, { continuity: true });
  if (missing) throw new Error(`missing required argument: ${missing}`);
  return args;
}

function readJsonObject(path, label) {
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must contain a JSON object`);
  }
  return value;
}

function writeJsonAtomic(path, value) {
  writeAtomicJsonFile(path, value);
}

function isPathInside(parent, child) {
  const relation = relative(parent, child);
  return relation === "" || (!relation.startsWith("..") && !isAbsolute(relation));
}

function assertExactPath(actual, expected, label) {
  if (resolve(actual || "") !== resolve(expected)) {
    throw new Error(`${label} does not match the bounded update transaction`);
  }
}

export function validateRestartReceipt({
  receipt,
  operationId,
  activePackageRoot,
  configDir,
  restoreBeforeRestart = false,
}) {
  if (
    receipt.status !== "activation_pending_restart" &&
    !(
      restoreBeforeRestart === true &&
      ["rollback_failed", "post_restart_health_failed"].includes(receipt.status)
    )
  ) {
    throw new Error("update preparation receipt is not pending restart");
  }
  if (receipt.rollback_available !== true) {
    throw new Error("update preparation receipt has no rollback package");
  }
  if (receipt.operation_id !== operationId) {
    throw new Error("update preparation operation id mismatch");
  }

  const activeRoot = resolve(activePackageRoot);
  const globalPrefix = resolve(activeRoot, "../../..");
  const operationRoot = resolve(receipt.operation_root || "");
  if (
    dirname(operationRoot) !== globalPrefix ||
    !operationRoot.split("/").at(-1)?.startsWith(".oysterun-update-") ||
    !existsSync(operationRoot) ||
    !lstatSync(operationRoot).isDirectory()
  ) {
    throw new Error("update rollback operation root is outside the active npm prefix");
  }
  assertExactPath(receipt.active_package_root, activeRoot, "active package root");
  assertExactPath(
    receipt.previous_package_root,
    join(operationRoot, "previous-oysterun"),
    "previous package root"
  );
  assertExactPath(
    receipt.failed_package_root,
    join(operationRoot, "failed-oysterun"),
    "failed package root"
  );
  assertExactPath(
    receipt.global_lock_path,
    join(globalPrefix, "lib", "node_modules", ".package-lock.json"),
    "global package lock"
  );
  assertExactPath(
    receipt.saved_global_lock_path,
    join(operationRoot, "global-package-lock.json"),
    "saved global package lock"
  );
  assertExactPath(
    receipt.restart_restore_state_path,
    getHostRestartRestoreStatePath(configDir),
    "restart restore state"
  );
  assertExactPath(
    receipt.saved_pre_handoff_restart_restore_state_path,
    join(operationRoot, "pre-handoff-restart-restore-state.json"),
    "saved pre-handoff restart restore state"
  );
  if (!isPathInside(operationRoot, resolve(receipt.previous_package_root))) {
    throw new Error("previous package root escapes the update operation root");
  }
  if (receipt.service_definition_snapshot_path) {
    assertExactPath(
      receipt.service_definition_snapshot_path,
      join(operationRoot, "service-definition-snapshot.json"),
      "service definition snapshot"
    );
    assertExactPath(
      receipt.source_service_render_bundle_path,
      join(operationRoot, "source-service-render-bundle.json"),
      "source service render bundle"
    );
    assertExactPath(
      receipt.mutation_journal_path,
      join(operationRoot, "update-mutation-journal.json"),
      "update mutation journal"
    );
    assertExactPath(
      receipt.saved_service_definition_authority_path,
      join(operationRoot, "service-definition-authority.json"),
      "saved service definition authority"
    );
  }
  if (
    !existsSync(receipt.previous_package_root) ||
    !lstatSync(receipt.previous_package_root).isDirectory()
  ) {
    throw new Error("previous package rollback root is missing");
  }
  return {
    activeRoot,
    globalPrefix,
    operationRoot,
    previousRoot: resolve(receipt.previous_package_root),
    failedRoot: resolve(receipt.failed_package_root),
    globalLockPath: resolve(receipt.global_lock_path),
    savedGlobalLockPath: resolve(receipt.saved_global_lock_path),
    restartRestoreStatePath: resolve(receipt.restart_restore_state_path),
    savedPreHandoffRestartRestoreStatePath: resolve(
      receipt.saved_pre_handoff_restart_restore_state_path
    ),
    serviceDefinitionPath: receipt.service_definition_path
      ? resolve(receipt.service_definition_path)
      : null,
    serviceDefinitionSnapshotPath: receipt.service_definition_snapshot_path
      ? resolve(receipt.service_definition_snapshot_path)
      : null,
    serviceDefinitionAuthorityPath: receipt.service_definition_authority_path
      ? resolve(receipt.service_definition_authority_path)
      : null,
    savedServiceDefinitionAuthorityPath:
      receipt.saved_service_definition_authority_path
        ? resolve(receipt.saved_service_definition_authority_path)
        : null,
  };
}

function readPackageVersion(packageRoot) {
  return normalizeString(
    readJsonObject(join(packageRoot, "package.json"), "Oysterun package").version
  );
}

function assertRestartRestoreEnvelope(state) {
  return Boolean(
    state &&
      state.schema === HOST_RESTART_RESTORE_STATE_SCHEMA &&
      state.version === HOST_RESTART_RESTORE_STATE_VERSION &&
      state.storage_owner === HOST_RESTART_RESTORE_STORAGE_OWNER
  );
}

function assertRestartRestoreConsumed({ configDir, stack, restartId }) {
  const state = readHostRestartRestoreState({ configDir });
  if (
    !assertRestartRestoreEnvelope(state) ||
    state?.state !== "consumed" ||
    state.restart_id !== restartId ||
    state.stack_name !== stack ||
    state.prompt_replay_policy !== HOST_RESTART_RESTORE_NO_PROMPT_REPLAY_POLICY ||
    !normalizeString(state.consumed_at)
  ) {
    throw new Error(
      "replacement Host did not publish the exact consumed no-replay restart restore receipt"
    );
  }
  return state;
}

function assertRestartRestorePrepared({ configDir, stack, restartId }) {
  const state = readHostRestartRestoreState({ configDir });
  if (
    !assertRestartRestoreEnvelope(state) ||
    state?.state !== "prepared" ||
    state.restart_id !== restartId ||
    state.stack_name !== stack ||
    state.prompt_replay_policy !== HOST_RESTART_RESTORE_NO_PROMPT_REPLAY_POLICY
  ) {
    throw new Error(
      "restart runner requires the exact prepared no-replay restart restore receipt"
    );
  }
  return state;
}

function replaceCliLink({ globalPrefix, packageRoot }) {
  const binDir = join(globalPrefix, "bin");
  const cliPath = join(binDir, "oysterun");
  mkdirSync(binDir, { recursive: true });
  rmSync(cliPath, { force: true });
  symlinkSync(relative(binDir, join(packageRoot, "bin", "oysterun.mjs")), cliPath);
}

export function runServiceCommand({
  identity,
  activeRoot,
  stack,
  command,
  operationId,
  expectedRetainedCurrentHostCwd = null,
  expectedTargetServiceDefinitionSha256 = null,
  continuityPath = null,
  rollbackTmuxCompat = null,
}) {
  const cli = join(activeRoot, "bin", "oysterun.mjs");
  const baseServiceEnv = compatibilityEnvironment(process.env.OYSTERUN_CONFIG_DIR || identity.config_dir, buildNodeNpmChildEnvironment(identity, {
    ...process.env,
    OYSTERUN_RELEASE_STACK: stack,
    OYSTERUN_STACK: stack,
    OYSTERUN_LIFECYCLE_OPERATION_ID: operationId,
    ...(continuityPath ? { OYSTERUN_CONTINUITY_RECEIPT: continuityPath } : {}),
  }));
  const serviceEnv = buildRollbackHostEnv(baseServiceEnv, rollbackTmuxCompat);
  const result = spawnSync(
    identity.node_path,
    [
      cli,
      command,
      ...(expectedRetainedCurrentHostCwd
        ? [
            "--expected-retained-current-host-cwd",
            expectedRetainedCurrentHostCwd,
          ]
        : []),
      ...(expectedTargetServiceDefinitionSha256
        ? [
            "--expected-target-service-definition-sha256",
            expectedTargetServiceDefinitionSha256,
          ]
        : []),
    ],
    {
      cwd: activeRoot,
      env: serviceEnv,
      encoding: "utf8",
      stdio: "pipe",
    }
  );
  const stderr = sanitizeUpdateDiagnostic(result.stderr);
  if (stderr) process.stderr.write(stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = new Error(
      `canonical Oysterun ${command} failed with status ${result.status}`
    );
    const diagnosticOutput = `${result.stdout || ""}\n${result.stderr || ""}`;
    const checks = [...diagnosticOutput.matchAll(
      /P226_CHECK stage=([^\s]+) check=([^\s]+) result=([^\s]+) code=([^\s]+)/g
    )];
    const failed = checks.map((match) => ({
      stage: match[1], check: match[2], result: match[3], code: match[4],
    })).find((entry) => entry.result === "failed");
    if (failed) {
      error.code = failed.code;
      error.lifecycle_diagnostic = failed;
    }
    throw error;
  }
  process.stdout.write(
    `[oysterun-update] canonical ${command} completed; service output withheld from the update log\n`
  );
}

export async function runRestartOnlyTransaction(args, overrides = {}) {
  const continuityOperation = readUpdateOperationState({ configDir: args.config_dir });
  if (continuityOperation.operation_id === args.operation_id && continuityOperation.continuity_path) {
    return runContinuityTransaction(args, { ...overrides,
      runCanonicalService: (options) => runServiceCommand(options) });
  }

  const durableOperation = readUpdateOperationState({ configDir: args.config_dir });
  if (durableOperation.operation_id !== args.operation_id) {
    throw new Error("restart-only operation state changed before execution");
  }
  if (
    isUpdateOperationTerminal(durableOperation) &&
    durableOperation.status === "restart_complete"
  ) {
    return durableOperation;
  }
  if (durableOperation.transaction_kind !== "restart_only") {
    throw new Error("restart-only runner transaction kind mismatch");
  }
  if (!args.restart_id) {
    throw new Error("restart-only runner requires the exact restart restore identity");
  }

  let identity;
  let expectedVersion;
  try {
    identity = verifyPersistedNodeNpmRuntimeIdentity({
      configDir: args.config_dir,
      nodeBin: args.node_bin,
      npmCli: args.npm_cli,
    });
    if (identity.toolchain_identity_digest !== args.identity_digest) {
      throw new Error("restart-only runner Node/npm identity digest mismatch");
    }
    const restartStatePath = getHostRestartRestoreStatePath(args.config_dir);
    if (!existsSync(restartStatePath)) {
      throw new Error("P076 restart restore state is missing before restart-only execution");
    }
    assertRestartRestorePrepared({
      configDir: args.config_dir,
      stack: args.stack,
      restartId: args.restart_id,
    });
    expectedVersion = readPackageVersion(args.active_package_root);
  } catch (error) {
    updateOperation(args.config_dir, args.operation_id, {
      status: "restart_recovery_required",
      phase: "Restart recovery required",
      running: false,
      terminal_result_status: null,
      operation_cleanup_completed: false,
      runner_pid: null,
      runner_lease_expires_at: null,
      recovery_required_at: new Date().toISOString(),
      recovery_reason:
        "The canonical restart runner could not verify its durable runtime and restore prerequisites.",
      recovery_boundary: "restart_runner_prerequisite_incomplete",
      error: sanitizeUpdateDiagnostic(error?.message || String(error)),
    });
    throw error;
  }
  const probeHealth = overrides.probeHealth || (() =>
    probeLoopbackHealth(args.health_url));
  const runService = overrides.runService || ((command) =>
    runServiceCommand({
      identity,
      activeRoot: args.active_package_root,
      stack: args.stack,
      command,
      operationId: args.operation_id,
    }));

  updateOperation(args.config_dir, args.operation_id, {
    status: "restart_runner_started",
    phase: "Restarting...",
    lifecycle_progress: advanceOperationLifecycleProgress(
      args.config_dir,
      args.operation_id,
      3
    ),
    running: true,
    runner_pid: process.pid,
    runner_started_at: new Date().toISOString(),
    runner_lease_expires_at: new Date(
      Date.now() + UPDATE_RESTART_RUNNER_LEASE_MS
    ).toISOString(),
    error: null,
  });

  try {
    process.env.OYSTERUN_LIFECYCLE_OPERATION_ID = args.operation_id;
    runService("service:restart");
    const health = await probeHealth();
    const observedVersion = readPackageVersion(args.active_package_root);
    if (observedVersion !== expectedVersion) {
      throw new Error("restart-only replacement Host package version changed");
    }
    verifyPersistedNodeNpmRuntimeIdentity({
      configDir: args.config_dir,
      nodeBin: args.node_bin,
      npmCli: args.npm_cli,
    });
    assertRestartRestoreConsumed({
      configDir: args.config_dir,
      stack: args.stack,
      restartId: args.restart_id,
    });
    return updateOperation(args.config_dir, args.operation_id, {
      status: "restart_complete",
      phase: "Restarted",
      running: false,
      final_observed_version: observedVersion,
      terminal_result_status: "restart_complete",
      operation_cleanup_completed: true,
      rollback_completed: false,
      runner_pid: null,
      runner_lease_expires_at: null,
      recovery_required_at: null,
      recovery_reason: null,
      recovery_boundary: null,
      health_status: health.status,
      restart_restore_status: "consumed",
      error: null,
    });
  } catch (error) {
    const safeError = sanitizeUpdateDiagnostic(error?.message || String(error));
    updateOperation(args.config_dir, args.operation_id, {
      status: "restart_recovery_required",
      phase: "Restart recovery required",
      running: false,
      terminal_result_status: null,
      operation_cleanup_completed: false,
      runner_pid: null,
      runner_lease_expires_at: null,
      recovery_required_at: new Date().toISOString(),
      recovery_reason:
        "The replacement Host did not complete restart qualification; use the canonical installed-package service recovery path.",
      recovery_boundary: "replacement_host_qualification_incomplete",
      error: safeError,
    });
    throw error;
  }
}

export async function runHostLifecycleTransaction(args, overrides = {}) {
  if (args.transaction_kind === "restart_only") {
    return runRestartOnlyTransaction(args, overrides);
  }
  return runUpdateRestartTransaction(args, overrides);
}

async function probeLoopbackHealth(healthUrl) {
  const parsed = new URL(healthUrl);
  if (
    parsed.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/health"
  ) {
    throw new Error("update health URL must be an unauthenticated loopback /health URL");
  }
  const response = await fetch(parsed, {
    signal: AbortSignal.timeout(10_000),
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`replacement Host health returned HTTP ${response.status}`);
  }
  const body = await response.json();
  if (body?.status !== "ok") {
    throw new Error("replacement Host health is not ok");
  }
  return { status: body.status };
}

function updateOperation(configDir, operationId, patch) {
  const current = readUpdateOperationState({ configDir });
  if (current.operation_id !== operationId) {
    throw new Error("update operation state changed before restart completion");
  }
  let lifecycleProgress = Object.hasOwn(patch, "lifecycle_progress")
    ? patch.lifecycle_progress
    : current.lifecycle_progress;
  if (["restart_complete", "update_complete"].includes(patch.status)) {
    lifecycleProgress = completeLifecycleProgress(lifecycleProgress);
  } else if (
    patch.status === "post_restart_health_failed" ||
    (patch.running === false && lifecycleProgress?.status === "running")
  ) {
    lifecycleProgress = failLifecycleProgress(lifecycleProgress);
  }
  return writeUpdateOperationState(
    {
      ...current,
      ...patch,
      lifecycle_progress: lifecycleProgress,
      error_redacted: true,
    },
    { configDir }
  );
}

function advanceOperationLifecycleProgress(configDir, operationId, step) {
  const current = readUpdateOperationState({ configDir });
  if (
    current.operation_id !== operationId ||
    !current.lifecycle_progress ||
    current.lifecycle_progress.status !== "running"
  ) return current.lifecycle_progress;
  return advanceLifecycleProgress(current.lifecycle_progress, step);
}

function failOperationLifecycleProgressAtStep(configDir, operationId, step) {
  const current = readUpdateOperationState({ configDir });
  if (current.operation_id !== operationId || !current.lifecycle_progress) {
    return current.lifecycle_progress;
  }
  return failLifecycleProgress(
    advanceLifecycleProgress(
      {
        ...current.lifecycle_progress,
        status: "running",
        failed_at: null,
        completed_at: null,
      },
      step
    )
  );
}

function appendMutationBoundary(receipt, boundary, extra = {}) {
  if (!receipt.mutation_journal_path) return;
  const journalState = readJsonObject(receipt.mutation_journal_path, "update mutation journal");
  if (journalState.operation_id !== receipt.operation_id || !Array.isArray(journalState.journal)) {
    throw new Error("update mutation journal identity is invalid");
  }
  writeJsonAtomic(receipt.mutation_journal_path, {
    ...journalState,
    journal: [
      ...journalState.journal,
      {
        sequence: journalState.journal.length + 1,
        recorded_at: new Date().toISOString(),
        boundary,
        ...extra,
      },
    ],
  });
}

function snapshotMutationJournal(receipt) {
  if (!receipt.mutation_journal_path || !existsSync(receipt.mutation_journal_path)) return [];
  const state = readJsonObject(receipt.mutation_journal_path, "update mutation journal");
  return Array.isArray(state.journal) ? state.journal : [];
}

function recordRunnerDiagnostic(args, receipt, event, { debugOutput = null } = {}) {
  const summary = receipt.diagnostic_summary || createLifecycleDiagnosticSummary({
    attemptId: receipt.attempt_id || args.operation_id,
  });
  try {
    const appended = appendLifecycleDiagnostic({
      configDir: args.config_dir,
      operationId: args.operation_id,
      summary,
      event: {
        component: "restart_runner",
        elapsed_ms: 0,
        detail: {},
        source_version: receipt.previous_version,
        target_version: receipt.expected_version,
        observed_version: readPackageVersion(args.active_package_root),
        runtime_identity_digest: args.identity_digest,
        source_service_definition_digest: receipt.source_service_definition_sha256,
        target_service_definition_digest: receipt.target_service_definition_sha256,
        restart_attempted: true,
        ...event,
      },
      debugEnabled: process.env.OYSTERUN_DEBUG_HOST_ARTIFACT_WRITES_ENABLED === "1",
      debugOutput,
    });
    receipt.attempt_id = appended.summary.attempt_id;
    receipt.diagnostic_summary = appended.summary;
    writeJsonAtomic(args.result_path, receipt);
    updateOperation(args.config_dir, args.operation_id, {
      attempt_id: appended.summary.attempt_id,
      diagnostic_summary: appended.summary,
      root_failure: appended.summary.root_failure,
      rollback_result: appended.summary.rollback_result,
      recovery_result: appended.summary.recovery_result,
      cleanup_result: appended.summary.cleanup_result,
    });
    return appended.summary;
  } catch {
    // Diagnostics cannot become a second lifecycle owner or block rollback.
    return summary;
  }
}

function recordTerminalOutcomeDiagnostics(args, receipt, summary) {
  receipt.diagnostic_summary = summary;
  for (const kind of ["rollback", "recovery", "cleanup"]) {
    const outcome = summary?.[`${kind}_result`];
    if (!outcome) continue;
    receipt.diagnostic_summary = recordRunnerDiagnostic(args, receipt, {
      stage: kind,
      check: `${kind}_result`,
      result: outcome.result,
      code: outcome.code,
      detail: { message: outcome.safe_message },
    });
  }
  return receipt.diagnostic_summary;
}

// P412: the prior package must be able to open the data the target left.
// Planned read-only before the Host is stopped; applied once it is stopped.
function planPriorPackageSchema({ receipt, paths, configDir, env = process.env }) {
  const plan = planSqliteSchemaDowngrade({
    configDir,
    env,
    sourcePackageRoot: paths.previousRoot,
    sourceVersion: receipt.previous_version,
  });
  if (!plan.feasible) {
    const error = new Error(`The previous version cannot open the current Host data: ${plan.blocked.message}`);
    error.code = plan.blocked.code;
    error.restore_unprovable = true;
    throw error;
  }
  return plan;
}

function schemaRevertNeeded(plan) {
  return plan.stores.some((row) => row.steps.length || row.journal_transition_required);
}

// `revertSchema` only after the Host that holds the stores has been stopped.
function restorePriorPackage({
  receipt,
  paths,
  restartSnapshotBackup,
  configDir,
  revertSchema = false,
  env = process.env,
  out = null,
}) {
  const schemaPlan = planPriorPackageSchema({ receipt, paths, configDir, env });
  if (schemaRevertNeeded(schemaPlan)) {
    if (!revertSchema) {
      const error = new Error("The previous version needs a data revert that cannot run while the Host holds the data.");
      error.code = "p412_schema_revert_requires_stopped_host";
      error.restore_unprovable = true;
      throw error;
    }
    applySqliteSchemaDowngrade(schemaPlan);
  }
  // P881 Fix 4: Before moving a P881 package aside to restore an older pre-P881
  // package, materialize retained private tmux binaries and the Host-internal
  // rollback-compat wrapper under ~/.otx/private-tmux/ (never user PATH).
  const rollbackHome = env.HOME || homedir();
  const rollbackTmuxCompat = preparePreP881RollbackTmuxCompat({
    currentPackageRoot: paths.activeRoot,
    restoredPackageRoot: paths.previousRoot,
    sharedSocketRoot: join(rollbackHome, ".otx"),
    configDir,
  });
  if (out && typeof out === "object") {
    out.rollbackTmuxCompat = rollbackTmuxCompat;
  }
  if (existsSync(paths.failedRoot)) {
    rmSync(paths.failedRoot, { recursive: true, force: true });
  }
  if (existsSync(paths.activeRoot)) {
    renameSync(paths.activeRoot, paths.failedRoot);
  }
  if (!existsSync(paths.previousRoot)) {
    throw new Error("previous Oysterun package is unavailable for rollback");
  }
  renameSync(paths.previousRoot, paths.activeRoot);
  replaceCliLink({ globalPrefix: paths.globalPrefix, packageRoot: paths.activeRoot });
  if (existsSync(paths.savedGlobalLockPath)) {
    copyFileSync(paths.savedGlobalLockPath, paths.globalLockPath);
  } else if (receipt.had_global_lock !== true) {
    rmSync(paths.globalLockPath, { force: true });
  }
  if (existsSync(restartSnapshotBackup)) {
    copyFileSync(
      restartSnapshotBackup,
      getHostRestartRestoreStatePath(configDir)
    );
  } else if (existsSync(paths.savedPreHandoffRestartRestoreStatePath)) {
    copyFileSync(
      paths.savedPreHandoffRestartRestoreStatePath,
      paths.restartRestoreStatePath
    );
  } else if (receipt.had_pre_handoff_restart_restore_state !== true) {
    rmSync(paths.restartRestoreStatePath, { force: true });
  }
  let restoredServiceDef = null;
  if (paths.serviceDefinitionSnapshotPath) {
    const snapshot = readJsonObject(
      paths.serviceDefinitionSnapshotPath,
      "service definition snapshot"
    );
    restoredServiceDef = restoreServiceDefinitionSnapshot({
      definitionPath: paths.serviceDefinitionPath,
      snapshot,
      rendered: { sha256: receipt.target_service_definition_sha256 || "" },
      environmentOverrides: rollbackTmuxCompat?.needed ? rollbackTmuxCompat.envPatch : null,
    });
    if (receipt.had_service_definition_authority === true) {
      if (!existsSync(paths.savedServiceDefinitionAuthorityPath)) {
        throw new Error("prior service definition authority is unavailable for rollback");
      }
      if (restoredServiceDef?.compat_environment_applied && restoredServiceDef.restored_sha256) {
        const savedAuthority = readJsonObject(
          paths.savedServiceDefinitionAuthorityPath,
          "prior service definition authority"
        );
        writeAtomicJsonFile(paths.serviceDefinitionAuthorityPath, {
          ...savedAuthority,
          service_definition_sha256: restoredServiceDef.restored_sha256,
          rollback_private_tmux_compat_wrapper: rollbackTmuxCompat.wrapperPath,
        });
      } else {
        copyFileSync(
          paths.savedServiceDefinitionAuthorityPath,
          paths.serviceDefinitionAuthorityPath
        );
      }
    } else {
      rmSync(paths.serviceDefinitionAuthorityPath, { force: true });
    }
  }
  if (rollbackTmuxCompat?.needed) {
    try {
      applyRollbackEnvironmentOverridesToBootUnit({
        homeDir: rollbackHome,
        environmentOverrides: rollbackTmuxCompat.envPatch,
      });
    } catch {
      /* Linux systemd boot unit update is best-effort when absent or non-systemd */
    }
  }
  appendMutationBoundary(receipt, "paired_package_definition_rollback_complete", {
    package_state: "source",
    service_definition_state: receipt.source_service_definition_existed ? "source" : "absent",
    ...(rollbackTmuxCompat?.needed
      ? {
          rollback_private_tmux_compat: rollbackTmuxCompat.wrapperPath,
          ...(restoredServiceDef?.restored_sha256
            ? { restored_service_definition_sha256: restoredServiceDef.restored_sha256 }
            : {}),
        }
      : {}),
  });
  const restoredVersion = readPackageVersion(paths.activeRoot);
  if (restoredVersion !== receipt.previous_version) {
    throw new Error("restored Oysterun package version does not match rollback receipt");
  }
  return restoredVersion;
}

export async function runUpdateRestartTransaction(args, overrides = {}) {
  // P452: Host storage paths come from this env; tests pass one inside their temp root.
  const storageEnv = overrides.env || process.env;
  const continuityOperation = readUpdateOperationState({ configDir: args.config_dir });
  if (continuityOperation.operation_id === args.operation_id && continuityOperation.continuity_path) {
    return runContinuityTransaction(args, { ...overrides,
      runCanonicalService: (options) => runServiceCommand(options) });
  }

  const [missingResultPath] = missingLifecycleRunnerArgs(args, { continuity: false });
  if (missingResultPath) throw new Error(`missing required argument: ${missingResultPath}`);
  const receipt = readJsonObject(args.result_path, "update preparation receipt");
  const durableOperation = readUpdateOperationState({ configDir: args.config_dir });
  if (
    durableOperation.operation_id === args.operation_id &&
    isUpdateOperationTerminal(durableOperation) &&
    receipt.operation_id === args.operation_id &&
    receipt.status === durableOperation.terminal_result_status
  ) {
    return receipt;
  }
  const paths = validateRestartReceipt({
    receipt,
    operationId: args.operation_id,
    activePackageRoot: args.active_package_root,
    configDir: args.config_dir,
    restoreBeforeRestart: args.restore_before_restart === "1",
  });
  const probeHealth = overrides.probeHealth || (() =>
    probeLoopbackHealth(args.health_url));
  const restartStatePath = getHostRestartRestoreStatePath(args.config_dir);
  const restartSnapshotBackup = join(
    paths.operationRoot,
    "restart-restore-state.pre-restart.json"
  );

  const rollbackBeforeRestart = async (preRestartError) => {
    const safeError = sanitizeUpdateDiagnostic(
      preRestartError?.message || String(preRestartError)
    );
    try {
      const restoredVersion = restorePriorPackage({
        receipt,
        paths,
        restartSnapshotBackup,
        configDir: args.config_dir,
        env: storageEnv,
      });
      const health = await probeHealth();
      releaseHostRestartLoginGate({
        configDir: args.config_dir,
        gateId: args.login_gate_id || null,
        restartId: args.restart_id || null,
        reason: "update_rolled_back_before_restart",
      });
      const mutationJournal = snapshotMutationJournal(receipt);
      rmSync(paths.operationRoot, { recursive: true, force: true });
      let diagnosticSummary = preserveLifecycleRootFailure(
        receipt.diagnostic_summary || createLifecycleDiagnosticSummary({
          attemptId: receipt.attempt_id || args.operation_id,
        }),
        receipt.root_failure || {
          stage: "restart_handoff",
          check: "pre_restart_preparation",
          code: preRestartError?.code || "pre_restart_preparation_failed",
          safe_message: safeError,
          observed_at: new Date().toISOString(),
        }
      );
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "rollback", {
        result: "passed",
        code: "prior_package_and_definition_restored",
        safe_message: "The prior package and background service definition were restored.",
      });
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "recovery", {
        result: "not_required",
        code: "rollback_restored_working_host",
        safe_message: "No additional recovery is required.",
      });
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "cleanup", {
        result: "passed",
        code: "operation_root_removed",
        safe_message: "Temporary update files were removed.",
      });
      diagnosticSummary = recordTerminalOutcomeDiagnostics(args, receipt, diagnosticSummary);
      const terminalReceipt = {
        ...receipt,
        status: "rolled_back",
        completed_at: new Date().toISOString(),
        observed_version: restoredVersion,
        health,
        rollback_available: false,
        rollback_completed: true,
        restart_attempted: false,
        operation_cleanup_completed: !existsSync(paths.operationRoot),
        target_failure: safeError,
        root_failure: diagnosticSummary.root_failure,
        rollback_result: diagnosticSummary.rollback_result,
        recovery_result: diagnosticSummary.recovery_result,
        cleanup_result: diagnosticSummary.cleanup_result,
        diagnostic_summary: diagnosticSummary,
        mutation_journal: mutationJournal,
        error: "Update restart preparation failed; the prior package remained active.",
        error_redacted: true,
      };
      writeJsonAtomic(args.result_path, terminalReceipt);
      updateOperation(args.config_dir, args.operation_id, {
        status: "rolled_back",
        phase: "Preparation rolled back before restart",
        running: false,
        final_observed_version: restoredVersion,
        terminal_result_status: "rolled_back",
        operation_cleanup_completed: true,
        rollback_completed: true,
        runner_pid: null,
        runner_lease_expires_at: null,
        next_safe_action: null,
        service_status: "healthy",
        session_restore_status: "not_replayed",
        error: terminalReceipt.error,
        restart_attempted: false,
        root_failure: terminalReceipt.root_failure,
        rollback_result: terminalReceipt.rollback_result,
        recovery_result: terminalReceipt.recovery_result,
        cleanup_result: terminalReceipt.cleanup_result,
        diagnostic_summary: terminalReceipt.diagnostic_summary,
      });
      return terminalReceipt;
    } catch (rollbackError) {
      const safeRollbackError = sanitizeUpdateDiagnostic(
        rollbackError?.message || String(rollbackError)
      );
      let diagnosticSummary = preserveLifecycleRootFailure(
        receipt.diagnostic_summary || createLifecycleDiagnosticSummary({
          attemptId: receipt.attempt_id || args.operation_id,
        }),
        receipt.root_failure || {
          stage: "restart_handoff",
          check: "pre_restart_preparation",
          code: preRestartError?.code || "pre_restart_preparation_failed",
          safe_message: safeError,
          observed_at: new Date().toISOString(),
        }
      );
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "rollback", {
        result: "failed",
        code: "paired_restore_failed",
        safe_message: safeRollbackError,
      });
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "recovery", {
        result: "required",
        code: "paired_restore_incomplete",
        safe_message: "The last working version still requires recovery.",
      });
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "cleanup", {
        result: "incomplete",
        code: "operation_root_retained",
        safe_message: "Temporary update files were retained for recovery.",
      });
      diagnosticSummary = recordTerminalOutcomeDiagnostics(args, receipt, diagnosticSummary);
      const failedReceipt = {
        ...receipt,
        status: "rollback_failed",
        completed_at: new Date().toISOString(),
        rollback_available: true,
        rollback_completed: false,
        restart_attempted: false,
        operation_cleanup_completed: false,
        target_failure: safeError,
        root_failure: diagnosticSummary.root_failure,
        rollback_result: diagnosticSummary.rollback_result,
        recovery_result: diagnosticSummary.recovery_result,
        cleanup_result: diagnosticSummary.cleanup_result,
        diagnostic_summary: diagnosticSummary,
        error: safeRollbackError,
        error_redacted: true,
      };
      writeJsonAtomic(args.result_path, failedReceipt);
      updateOperation(args.config_dir, args.operation_id, {
        status: "rollback_failed",
        phase: "Rollback failed before restart; operator action required",
        running: false,
        terminal_result_status: "rollback_failed",
        operation_cleanup_completed: false,
        rollback_completed: false,
        runner_pid: null,
        runner_lease_expires_at: null,
        next_safe_action: "restore_and_restart",
        restart_attempted: false,
        root_failure: failedReceipt.root_failure,
        rollback_result: failedReceipt.rollback_result,
        recovery_result: failedReceipt.recovery_result,
        cleanup_result: failedReceipt.cleanup_result,
        diagnostic_summary: failedReceipt.diagnostic_summary,
        error: safeRollbackError,
      });
      throw rollbackError;
    }
  };

  if (args.rollback_before_restart === "1") {
    return rollbackBeforeRestart(
      new Error("Host update restart handoff preparation failed")
    );
  }

  let identity;
  try {
    identity = verifyPersistedNodeNpmRuntimeIdentity({
      configDir: args.config_dir,
      nodeBin: args.node_bin,
      npmCli: args.npm_cli,
    });
    if (identity.toolchain_identity_digest !== args.identity_digest) {
      throw new Error("restart runner Node/npm identity digest mismatch");
    }
    if (!existsSync(restartStatePath)) {
      throw new Error("P076 restart restore state is missing before update restart");
    }
    if (!args.restart_id || durableOperation.restart_id !== args.restart_id) {
      throw new Error("update runner restart restore identity mismatch");
    }
    assertRestartRestorePrepared({
      configDir: args.config_dir,
      stack: args.stack,
      restartId: args.restart_id,
    });
  } catch (error) {
    if (args.restore_before_restart === "1") {
      updateOperation(args.config_dir, args.operation_id, {
        status: "rollback_failed",
        phase: "Restore prerequisites are incomplete",
        running: false,
        terminal_result_status: "rollback_failed",
        operation_cleanup_completed: false,
        rollback_completed: false,
        runner_pid: null,
        runner_lease_expires_at: null,
        next_safe_action: "restore_and_restart",
        error: sanitizeUpdateDiagnostic(error?.message || String(error)),
      });
      throw error;
    }
    return rollbackBeforeRestart(error);
  }
  try {
    copyFileSync(restartStatePath, restartSnapshotBackup);
  } catch (error) {
    if (args.restore_before_restart === "1") throw error;
    return rollbackBeforeRestart(error);
  }
  recordRunnerDiagnostic(args, receipt, {
    stage: "restart_snapshot",
    check: "pre_restart_restore_state_backup",
    result: "passed",
    code: "restart_snapshot_retained",
    restart_attempted: false,
  });
  const runService = overrides.runService || ((command, options = {}) =>
    runServiceCommand({
      identity,
      activeRoot: paths.activeRoot,
      stack: args.stack,
      command,
      operationId: args.operation_id,
      expectedRetainedCurrentHostCwd:
        options.expectedRetainedCurrentHostCwd || null,
      expectedTargetServiceDefinitionSha256:
        options.expectedTargetServiceDefinitionSha256 || null,
      rollbackTmuxCompat: options.rollbackTmuxCompat || null,
    }));

  if (args.restore_before_restart === "1") {
    updateOperation(args.config_dir, args.operation_id, {
      status: "restore_runner_started",
      phase: "Restoring the last working version",
      running: true,
      runner_pid: process.pid,
      runner_started_at: new Date().toISOString(),
      runner_lease_expires_at: new Date(
        Date.now() + UPDATE_RESTART_RUNNER_LEASE_MS
      ).toISOString(),
      next_safe_action: "restore_and_restart",
      error: null,
    });
    try {
      // This path restarts a still-running Host: refuse before any change
      // when the previous version would need a data revert first.
      if (schemaRevertNeeded(planPriorPackageSchema({ receipt, paths, configDir: args.config_dir, env: storageEnv }))) {
        const error = new Error("The previous version needs a data revert that cannot run while the Host holds the data.");
        error.code = "p412_schema_revert_requires_stopped_host";
        error.restore_unprovable = true;
        throw error;
      }
      const restoreOut = {};
      const restoredVersion = restorePriorPackage({
        receipt,
        paths,
        restartSnapshotBackup,
        configDir: args.config_dir,
        env: storageEnv,
        out: restoreOut,
      });
      runService("service:restart", {
        expectedRetainedCurrentHostCwd: join(
          paths.failedRoot,
          "host-service"
        ),
        rollbackTmuxCompat: restoreOut.rollbackTmuxCompat || null,
      });
      const health = await probeHealth();
      if (restoredVersion !== receipt.previous_version) {
        throw new Error("restored package version does not match retained last working version");
      }
      verifyPersistedNodeNpmRuntimeIdentity({
        configDir: args.config_dir,
        nodeBin: args.node_bin,
        npmCli: args.npm_cli,
      });
      assertRestartRestoreConsumed({
        configDir: args.config_dir,
        stack: args.stack,
        restartId: args.restart_id,
      });
      releaseHostRestartLoginGate({
        configDir: args.config_dir,
        gateId: args.login_gate_id || null,
        restartId: args.restart_id || null,
        reason: "last_working_version_restored",
      });
      const mutationJournal = snapshotMutationJournal(receipt);
      rmSync(paths.operationRoot, { recursive: true, force: true });
      let diagnosticSummary = receipt.diagnostic_summary || createLifecycleDiagnosticSummary({
        attemptId: receipt.attempt_id || args.operation_id,
      });
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "rollback", {
        result: "passed",
        code: "prior_package_and_definition_restored",
        safe_message: "The prior package and background service definition were restored.",
      });
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "recovery", {
        result: "passed",
        code: "last_working_version_restored",
        safe_message: "The last working version was restored and restarted.",
      });
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "cleanup", {
        result: "passed",
        code: "operation_root_removed",
        safe_message: "Temporary update files were removed.",
      });
      diagnosticSummary = recordTerminalOutcomeDiagnostics(args, receipt, diagnosticSummary);
      const terminalReceipt = {
        ...receipt,
        status: "rolled_back",
        requested_action: "restore_and_restart",
        completed_at: new Date().toISOString(),
        observed_version: restoredVersion,
        health,
        rollback_available: false,
        rollback_completed: true,
        restart_restore_status: "consumed",
        operation_cleanup_completed: !existsSync(paths.operationRoot),
        rollback_result: diagnosticSummary.rollback_result,
        recovery_result: diagnosticSummary.recovery_result,
        cleanup_result: diagnosticSummary.cleanup_result,
        diagnostic_summary: diagnosticSummary,
        error: null,
        mutation_journal: mutationJournal,
        error_redacted: true,
      };
      writeJsonAtomic(args.result_path, terminalReceipt);
      updateOperation(args.config_dir, args.operation_id, {
        status: "rolled_back",
        phase: "Previous working version restored",
        running: false,
        final_observed_version: restoredVersion,
        last_working_version: restoredVersion,
        terminal_result_status: "rolled_back",
        operation_cleanup_completed: true,
        rollback_completed: true,
        restart_restore_status: "consumed",
        service_status: "healthy",
        session_restore_status: "consumed_without_replay",
        runner_pid: null,
        runner_lease_expires_at: null,
        next_safe_action: null,
        error: null,
        rollback_result: terminalReceipt.rollback_result,
        recovery_result: terminalReceipt.recovery_result,
        cleanup_result: terminalReceipt.cleanup_result,
        diagnostic_summary: terminalReceipt.diagnostic_summary,
      });
      return terminalReceipt;
    } catch (error) {
      const safeError = sanitizeUpdateDiagnostic(error?.message || String(error));
      let diagnosticSummary = preserveLifecycleRootFailure(
        receipt.diagnostic_summary || createLifecycleDiagnosticSummary({
          attemptId: receipt.attempt_id || args.operation_id,
        }),
        receipt.root_failure || {
          stage: "recovery",
          check: "restore_last_working_version",
          code: error?.code || "restore_failed",
          safe_message: safeError,
          observed_at: new Date().toISOString(),
        }
      );
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "rollback", {
        result: "failed",
        code: "paired_restore_failed",
        safe_message: safeError,
      });
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "recovery", {
        result: "required",
        code: "restore_and_restart_required",
        safe_message: "Restore and restart remains required.",
      });
      diagnosticSummary = recordLifecycleTerminalOutcome(diagnosticSummary, "cleanup", {
        result: "incomplete",
        code: "operation_root_retained",
        safe_message: "Temporary update files were retained for recovery.",
      });
      diagnosticSummary = recordTerminalOutcomeDiagnostics(args, receipt, diagnosticSummary);
      const failedReceipt = {
        ...receipt,
        status: "rollback_failed",
        requested_action: "restore_and_restart",
        completed_at: new Date().toISOString(),
        rollback_available: error?.restore_unprovable !== true,
        rollback_completed: false,
        operation_cleanup_completed: false,
        root_failure: diagnosticSummary.root_failure,
        rollback_result: diagnosticSummary.rollback_result,
        recovery_result: diagnosticSummary.recovery_result,
        cleanup_result: diagnosticSummary.cleanup_result,
        diagnostic_summary: diagnosticSummary,
        error: safeError,
        error_redacted: true,
      };
      writeJsonAtomic(args.result_path, failedReceipt);
      updateOperation(args.config_dir, args.operation_id, {
        status: "rollback_failed",
        phase: "The last working version could not be restored",
        running: false,
        terminal_result_status: "rollback_failed",
        operation_cleanup_completed: false,
        rollback_completed: false,
        runner_pid: null,
        runner_lease_expires_at: null,
        next_safe_action: error?.restore_unprovable === true ? null : "restore_and_restart",
        error: safeError,
        root_failure: failedReceipt.root_failure,
        rollback_result: failedReceipt.rollback_result,
        recovery_result: failedReceipt.recovery_result,
        cleanup_result: failedReceipt.cleanup_result,
        diagnostic_summary: failedReceipt.diagnostic_summary,
      });
      throw error;
    }
  }

  updateOperation(args.config_dir, args.operation_id, {
    status: "restart_runner_started",
    phase: "Restarting...",
    lifecycle_progress: advanceOperationLifecycleProgress(
      args.config_dir,
      args.operation_id,
      6
    ),
    running: true,
    runner_pid: process.pid,
    runner_started_at: new Date().toISOString(),
    runner_lease_expires_at: new Date(
      Date.now() + UPDATE_RESTART_RUNNER_LEASE_MS
    ).toISOString(),
    error: null,
    restart_attempted: true,
  });

  let targetFailure = null;
  try {
    const expectedRetainedCurrentHostCwd = join(
      paths.previousRoot,
      "host-service"
    );
    if (
      !existsSync(expectedRetainedCurrentHostCwd) ||
      !lstatSync(expectedRetainedCurrentHostCwd).isDirectory()
    ) {
      throw new Error(
        "update restart has no exact retained current Host service directory"
      );
    }
    appendMutationBoundary(receipt, "restart_attempted", {
      package_state: "target",
      service_definition_state: receipt.target_service_definition_sha256 ? "target" : "absent",
    });
    runService("service:restart", {
      expectedRetainedCurrentHostCwd,
      expectedTargetServiceDefinitionSha256:
        receipt.target_service_definition_sha256 || null,
    });
    recordRunnerDiagnostic(args, receipt, {
      stage: "stop",
      check: "prior_host_stopped_by_canonical_restart",
      result: "passed",
      code: "service_stop_completed",
    });
    recordRunnerDiagnostic(args, receipt, {
      stage: "start",
      check: "replacement_host_started_by_canonical_restart",
      result: "passed",
      code: "service_start_completed",
    });
    const health = await probeHealth();
    const observedVersion = readPackageVersion(paths.activeRoot);
    if (observedVersion !== receipt.expected_version) {
      throw new Error("replacement Host package version does not match update target");
    }
    verifyPersistedNodeNpmRuntimeIdentity({
      configDir: args.config_dir,
      nodeBin: args.node_bin,
      npmCli: args.npm_cli,
    });
    assertRestartRestoreConsumed({
      configDir: args.config_dir,
      stack: args.stack,
      restartId: args.restart_id,
    });
    appendMutationBoundary(receipt, "post_restart_qualification_passed", {
      package_state: "target",
      service_definition_state: receipt.target_service_definition_sha256 ? "target" : "absent",
    });
    if (paths.serviceDefinitionSnapshotPath) {
      const snapshot = readJsonObject(paths.serviceDefinitionSnapshotPath, "service definition snapshot");
      const inspected = inspectServiceDefinition({
        definitionPath: paths.serviceDefinitionPath,
        snapshot,
        rendered: { sha256: receipt.target_service_definition_sha256 || "" },
      });
      const expectedDefinitionState = receipt.source_service_definition_existed
        ? "target"
        : "absent";
      if (inspected.state !== expectedDefinitionState) {
        throw new Error("replacement Host service definition does not match the target render");
      }
    }
    recordRunnerDiagnostic(args, receipt, {
      stage: "health_qualification",
      check: "replacement_host_version_runtime_definition_and_sessions",
      result: "passed",
      code: "replacement_host_qualified",
      observed_service_definition_digest: receipt.target_service_definition_sha256,
    });
    const mutationJournal = snapshotMutationJournal(receipt);
    rmSync(paths.operationRoot, { recursive: true, force: true });
    recordRunnerDiagnostic(args, receipt, {
      stage: "cleanup",
      check: "update_operation_root",
      result: "passed",
      code: "operation_root_removed",
    });
    let successDiagnosticSummary = receipt.diagnostic_summary;
    successDiagnosticSummary = recordLifecycleTerminalOutcome(successDiagnosticSummary, "rollback", {
      result: "not_required",
      code: "target_qualified",
      safe_message: "Rollback was not required.",
    });
    successDiagnosticSummary = recordLifecycleTerminalOutcome(successDiagnosticSummary, "recovery", {
      result: "not_required",
      code: "target_qualified",
      safe_message: "Recovery was not required.",
    });
    successDiagnosticSummary = recordLifecycleTerminalOutcome(successDiagnosticSummary, "cleanup", {
      result: "passed",
      code: "operation_root_removed",
      safe_message: "Temporary update files were removed.",
    });
    successDiagnosticSummary = recordTerminalOutcomeDiagnostics(args, receipt, successDiagnosticSummary);
    const terminalReceipt = {
      ...receipt,
      status: "update_complete",
      completed_at: new Date().toISOString(),
      observed_version: observedVersion,
      health,
      rollback_available: false,
      rollback_completed: false,
      restart_restore_status: "consumed",
      operation_cleanup_completed: !existsSync(paths.operationRoot),
      rollback_result: successDiagnosticSummary.rollback_result,
      recovery_result: successDiagnosticSummary.recovery_result,
      cleanup_result: successDiagnosticSummary.cleanup_result,
      diagnostic_summary: successDiagnosticSummary,
      error: null,
      mutation_journal: mutationJournal,
      error_redacted: true,
    };
    writeJsonAtomic(args.result_path, terminalReceipt);
    updateOperation(args.config_dir, args.operation_id, {
      status: "update_complete",
      phase: "Updated",
      running: false,
      final_observed_version: observedVersion,
      terminal_result_status: "update_complete",
      operation_cleanup_completed: true,
      rollback_completed: false,
      restart_restore_status: "consumed",
      runner_pid: null,
      runner_lease_expires_at: null,
      next_safe_action: null,
      service_status: "healthy",
      session_restore_status: "consumed_without_replay",
      error: null,
      rollback_result: terminalReceipt.rollback_result,
      recovery_result: terminalReceipt.recovery_result,
      cleanup_result: terminalReceipt.cleanup_result,
      diagnostic_summary: terminalReceipt.diagnostic_summary,
    });
    return terminalReceipt;
  } catch (error) {
    targetFailure = error;
  }

  const safeTargetError = sanitizeUpdateDiagnostic(
    targetFailure?.message || String(targetFailure)
  );
  let failureDiagnosticSummary = preserveLifecycleRootFailure(
    receipt.diagnostic_summary || createLifecycleDiagnosticSummary({
      attemptId: receipt.attempt_id || args.operation_id,
    }),
    receipt.root_failure || {
      stage: targetFailure?.lifecycle_diagnostic?.stage || "health_qualification",
      check: targetFailure?.lifecycle_diagnostic?.check || "replacement_host_qualification",
      code: targetFailure?.code || "replacement_host_qualification_failed",
      safe_message: safeTargetError,
      observed_at: new Date().toISOString(),
    }
  );
  receipt.root_failure = failureDiagnosticSummary.root_failure;
  receipt.diagnostic_summary = failureDiagnosticSummary;
  writeJsonAtomic(args.result_path, receipt);
  updateOperation(args.config_dir, args.operation_id, {
    status: "post_restart_health_failed",
    phase: "Replacement Host failed; rolling back",
    lifecycle_progress: failOperationLifecycleProgressAtStep(
      args.config_dir,
      args.operation_id,
      6
    ),
    running: true,
    error: safeTargetError,
    root_failure: failureDiagnosticSummary.root_failure,
    diagnostic_summary: failureDiagnosticSummary,
    restart_attempted: true,
  });
  failureDiagnosticSummary = recordRunnerDiagnostic(args, receipt, {
    stage: targetFailure?.lifecycle_diagnostic?.stage || "health_qualification",
    check: targetFailure?.lifecycle_diagnostic?.check || "replacement_host_qualification",
    result: "failed",
    code: targetFailure?.code || "replacement_host_qualification_failed",
    detail: { message: safeTargetError },
  });

  try {
    // Never stop the target for a rollback the prior package cannot open.
    planPriorPackageSchema({ receipt, paths, configDir: args.config_dir, env: storageEnv });
    try {
      runService("service:stop");
    } catch {
      // A failed restart commonly leaves no target Host to stop.
    }
    if (schemaRevertNeeded(planPriorPackageSchema({ receipt, paths, configDir: args.config_dir, env: storageEnv }))) {
      let stillServing = false;
      try { await probeHealth(); stillServing = true; } catch { /* stopped, as required */ }
      if (stillServing) {
        const error = new Error("The Host still serves after stop; its data cannot be reverted for the previous version.");
        error.code = "p412_schema_revert_requires_stopped_host";
        error.restore_unprovable = true;
        throw error;
      }
    }
    const restoreOut = {};
    const restoredVersion = restorePriorPackage({
      receipt,
      paths,
      restartSnapshotBackup,
      configDir: args.config_dir,
      revertSchema: true,
      env: storageEnv,
      out: restoreOut,
    });
    runService("service:restart", {
      rollbackTmuxCompat: restoreOut.rollbackTmuxCompat || null,
    });
    const health = await probeHealth();
    assertRestartRestoreConsumed({
      configDir: args.config_dir,
      stack: args.stack,
      restartId: args.restart_id,
    });
    releaseHostRestartLoginGate({
      configDir: args.config_dir,
      gateId: args.login_gate_id || null,
      restartId: args.restart_id || null,
      reason: "update_rolled_back",
    });
    failureDiagnosticSummary = recordLifecycleTerminalOutcome(
      failureDiagnosticSummary,
      "rollback",
      {
        result: "passed",
        code: "prior_package_and_definition_restored",
        safe_message: "The prior package and background service definition were restored.",
      }
    );
    failureDiagnosticSummary = recordLifecycleTerminalOutcome(
      failureDiagnosticSummary,
      "recovery",
      {
        result: "not_required",
        code: "rollback_restored_working_host",
        safe_message: "No additional recovery is required.",
      }
    );
    failureDiagnosticSummary = recordLifecycleTerminalOutcome(
      failureDiagnosticSummary,
      "cleanup",
      {
        result: "passed",
        code: "operation_root_removed",
        safe_message: "Temporary update files were removed.",
      }
    );
    failureDiagnosticSummary = recordTerminalOutcomeDiagnostics(args, receipt, failureDiagnosticSummary);
    const mutationJournal = snapshotMutationJournal(receipt);
    rmSync(paths.operationRoot, { recursive: true, force: true });
    const terminalReceipt = {
      ...receipt,
      status: "rolled_back",
      completed_at: new Date().toISOString(),
      observed_version: restoredVersion,
      health,
      rollback_available: false,
      rollback_completed: true,
      restart_restore_status: "consumed",
      operation_cleanup_completed: !existsSync(paths.operationRoot),
      target_failure: safeTargetError,
      root_failure: failureDiagnosticSummary.root_failure,
      rollback_result: failureDiagnosticSummary.rollback_result,
      recovery_result: failureDiagnosticSummary.recovery_result,
      cleanup_result: failureDiagnosticSummary.cleanup_result,
      diagnostic_summary: failureDiagnosticSummary,
      error: "Replacement Host failed qualification; the prior package was restored.",
      mutation_journal: mutationJournal,
      error_redacted: true,
    };
    writeJsonAtomic(args.result_path, terminalReceipt);
    updateOperation(args.config_dir, args.operation_id, {
      status: "rolled_back",
      phase: "Rolled back",
      lifecycle_progress: failOperationLifecycleProgressAtStep(
        args.config_dir,
        args.operation_id,
        6
      ),
      running: false,
      final_observed_version: restoredVersion,
      terminal_result_status: "rolled_back",
      operation_cleanup_completed: true,
      rollback_completed: true,
      restart_restore_status: "consumed",
      runner_pid: null,
      runner_lease_expires_at: null,
      next_safe_action: null,
      service_status: "healthy",
      session_restore_status: "consumed_without_replay",
      error: terminalReceipt.error,
      restart_attempted: true,
      root_failure: terminalReceipt.root_failure,
      rollback_result: terminalReceipt.rollback_result,
      recovery_result: terminalReceipt.recovery_result,
      cleanup_result: terminalReceipt.cleanup_result,
      diagnostic_summary: terminalReceipt.diagnostic_summary,
    });
    return terminalReceipt;
  } catch (rollbackError) {
    const safeRollbackError = sanitizeUpdateDiagnostic(
      rollbackError?.message || String(rollbackError)
    );
    failureDiagnosticSummary = recordLifecycleTerminalOutcome(
      failureDiagnosticSummary,
      "rollback",
      {
        result: "failed",
        code: "paired_restore_failed",
        safe_message: safeRollbackError,
      }
    );
    failureDiagnosticSummary = recordLifecycleTerminalOutcome(
      failureDiagnosticSummary,
      "recovery",
      {
        result: "required",
        code: "restore_and_restart_required",
        safe_message: "Restore and restart remains required.",
      }
    );
    failureDiagnosticSummary = recordLifecycleTerminalOutcome(
      failureDiagnosticSummary,
      "cleanup",
      {
        result: "incomplete",
        code: "operation_root_retained",
        safe_message: "Temporary update files were retained for recovery.",
      }
    );
    failureDiagnosticSummary = recordTerminalOutcomeDiagnostics(args, receipt, failureDiagnosticSummary);
    const failedReceipt = {
      ...receipt,
      status: "rollback_failed",
      completed_at: new Date().toISOString(),
      rollback_available: rollbackError?.restore_unprovable !== true,
      rollback_completed: false,
      operation_cleanup_completed: false,
      target_failure: safeTargetError,
      root_failure: failureDiagnosticSummary.root_failure,
      rollback_result: failureDiagnosticSummary.rollback_result,
      recovery_result: failureDiagnosticSummary.recovery_result,
      cleanup_result: failureDiagnosticSummary.cleanup_result,
      diagnostic_summary: failureDiagnosticSummary,
      error: safeRollbackError,
      ...(rollbackError?.recovery_prompt ? { recovery_prompt: rollbackError.recovery_prompt } : {}),
      ...(rollbackError?.journal_compatibility ? { journal_compatibility: rollbackError.journal_compatibility } : {}),
      restart_attempted: true,
      error_redacted: true,
    };
    writeJsonAtomic(args.result_path, failedReceipt);
    updateOperation(args.config_dir, args.operation_id, {
      status: "rollback_failed",
      phase: rollbackError?.restore_unprovable === true
        ? "The previous version cannot open the current Host data; the Host was not stopped"
        : "Rollback failed; operator action required",
      lifecycle_progress: failOperationLifecycleProgressAtStep(
        args.config_dir,
        args.operation_id,
        6
      ),
      running: false,
      terminal_result_status: "rollback_failed",
      operation_cleanup_completed: false,
      rollback_completed: false,
      runner_pid: null,
      runner_lease_expires_at: null,
      next_safe_action: rollbackError?.restore_unprovable === true ? null : "restore_and_restart",
      error: safeRollbackError,
      restart_attempted: true,
      root_failure: failedReceipt.root_failure,
      rollback_result: failedReceipt.rollback_result,
      recovery_result: failedReceipt.recovery_result,
      cleanup_result: failedReceipt.cleanup_result,
      diagnostic_summary: failedReceipt.diagnostic_summary,
      ...(failedReceipt.recovery_prompt ? { recovery_prompt: failedReceipt.recovery_prompt } : {}),
      ...(failedReceipt.journal_compatibility ? { journal_compatibility: failedReceipt.journal_compatibility } : {}),
    });
    throw rollbackError;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await runHostLifecycleTransaction(args);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  main().catch((error) => {
    process.stderr.write(
      `[oysterun-update] restart transaction failed: ${sanitizeUpdateDiagnostic(
        error?.message || String(error)
      )}\n`
    );
    process.exitCode = 1;
  });
}
