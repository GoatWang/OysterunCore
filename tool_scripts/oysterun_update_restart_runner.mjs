#!/usr/bin/env node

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
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildNodeNpmChildEnvironment,
  verifyPersistedNodeNpmRuntimeIdentity,
} from "../host-service/node-npm-runtime-identity.mjs";
import {
  UPDATE_RESTART_RUNNER_LEASE_MS,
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

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseArgs(argv) {
  const args = { transaction_kind: "update_latest_and_restart" };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) throw new Error(`unknown argument: ${key}`);
    args[key.slice(2).replaceAll("-", "_")] = argv[++index] || null;
  }
  for (const key of [
    "operation_id",
    "active_package_root",
    "config_dir",
    "node_bin",
    "npm_cli",
    "identity_digest",
    "stack",
    "health_url",
  ]) {
    if (!args[key]) {
      throw new Error(`missing required argument: --${key.replaceAll("_", "-")}`);
    }
  }
  if (
    args.transaction_kind !== "restart_only" &&
    !args.result_path
  ) {
    throw new Error("missing required argument: --result-path");
  }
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
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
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

function runServiceCommand({
  identity,
  activeRoot,
  stack,
  command,
  operationId,
  expectedRetainedCurrentHostCwd = null,
}) {
  const cli = join(activeRoot, "bin", "oysterun.mjs");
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
    ],
    {
      cwd: activeRoot,
      env: buildNodeNpmChildEnvironment(identity, {
        ...process.env,
        OYSTERUN_RELEASE_STACK: stack,
        OYSTERUN_STACK: stack,
        OYSTERUN_LIFECYCLE_OPERATION_ID: operationId,
      }),
      encoding: "utf8",
      stdio: "pipe",
    }
  );
  const stderr = sanitizeUpdateDiagnostic(result.stderr);
  if (stderr) process.stderr.write(stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `canonical Oysterun ${command} failed with status ${result.status}`
    );
  }
  process.stdout.write(
    `[oysterun-update] canonical ${command} completed; service output withheld from the update log\n`
  );
}

export async function runRestartOnlyTransaction(args, overrides = {}) {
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
  return { status: body.status, connection_mode: body.connection_mode || null };
}

function updateOperation(configDir, operationId, patch) {
  const current = readUpdateOperationState({ configDir });
  if (current.operation_id !== operationId) {
    throw new Error("update operation state changed before restart completion");
  }
  return writeUpdateOperationState(
    { ...current, ...patch, error_redacted: true },
    { configDir }
  );
}

function restorePriorPackage({
  receipt,
  paths,
  restartSnapshotBackup,
  configDir,
}) {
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
  const restoredVersion = readPackageVersion(paths.activeRoot);
  if (restoredVersion !== receipt.previous_version) {
    throw new Error("restored Oysterun package version does not match rollback receipt");
  }
  return restoredVersion;
}

export async function runUpdateRestartTransaction(args, overrides = {}) {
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
      });
      const health = await probeHealth();
      releaseHostRestartLoginGate({
        configDir: args.config_dir,
        gateId: args.login_gate_id || null,
        restartId: args.restart_id || null,
        reason: "update_rolled_back_before_restart",
      });
      rmSync(paths.operationRoot, { recursive: true, force: true });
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
      });
      return terminalReceipt;
    } catch (rollbackError) {
      const safeRollbackError = sanitizeUpdateDiagnostic(
        rollbackError?.message || String(rollbackError)
      );
      writeJsonAtomic(args.result_path, {
        ...receipt,
        status: "rollback_failed",
        completed_at: new Date().toISOString(),
        rollback_available: true,
        rollback_completed: false,
        restart_attempted: false,
        operation_cleanup_completed: false,
        target_failure: safeError,
        error: safeRollbackError,
        error_redacted: true,
      });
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
  copyFileSync(restartStatePath, restartSnapshotBackup);
  const runService = overrides.runService || ((command, options = {}) =>
    runServiceCommand({
      identity,
      activeRoot: paths.activeRoot,
      stack: args.stack,
      command,
      operationId: args.operation_id,
      expectedRetainedCurrentHostCwd:
        options.expectedRetainedCurrentHostCwd || null,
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
      const restoredVersion = restorePriorPackage({
        receipt,
        paths,
        restartSnapshotBackup,
        configDir: args.config_dir,
      });
      runService("service:restart", {
        expectedRetainedCurrentHostCwd: join(
          paths.failedRoot,
          "host-service"
        ),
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
      rmSync(paths.operationRoot, { recursive: true, force: true });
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
        error: null,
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
      });
      return terminalReceipt;
    } catch (error) {
      const safeError = sanitizeUpdateDiagnostic(error?.message || String(error));
      const failedReceipt = {
        ...receipt,
        status: "rollback_failed",
        requested_action: "restore_and_restart",
        completed_at: new Date().toISOString(),
        rollback_available: true,
        rollback_completed: false,
        operation_cleanup_completed: false,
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
        next_safe_action: "restore_and_restart",
        error: safeError,
      });
      throw error;
    }
  }

  updateOperation(args.config_dir, args.operation_id, {
    status: "restart_runner_started",
    phase: "Restarting...",
    running: true,
    runner_pid: process.pid,
    runner_started_at: new Date().toISOString(),
    runner_lease_expires_at: new Date(
      Date.now() + UPDATE_RESTART_RUNNER_LEASE_MS
    ).toISOString(),
    error: null,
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
    runService("service:restart", {
      expectedRetainedCurrentHostCwd,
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
    rmSync(paths.operationRoot, { recursive: true, force: true });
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
      error: null,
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
    });
    return terminalReceipt;
  } catch (error) {
    targetFailure = error;
  }

  const safeTargetError = sanitizeUpdateDiagnostic(
    targetFailure?.message || String(targetFailure)
  );
  updateOperation(args.config_dir, args.operation_id, {
    status: "post_restart_health_failed",
    phase: "Replacement Host failed; rolling back",
    running: true,
    error: safeTargetError,
  });

  try {
    try {
      runService("service:stop");
    } catch {
      // A failed restart commonly leaves no target Host to stop.
    }
    const restoredVersion = restorePriorPackage({
      receipt,
      paths,
      restartSnapshotBackup,
      configDir: args.config_dir,
    });
    runService("service:restart");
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
      error: "Replacement Host failed qualification; the prior package was restored.",
      error_redacted: true,
    };
    writeJsonAtomic(args.result_path, terminalReceipt);
    updateOperation(args.config_dir, args.operation_id, {
      status: "rolled_back",
      phase: "Rolled back",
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
    });
    return terminalReceipt;
  } catch (rollbackError) {
    const safeRollbackError = sanitizeUpdateDiagnostic(
      rollbackError?.message || String(rollbackError)
    );
    const failedReceipt = {
      ...receipt,
      status: "rollback_failed",
      completed_at: new Date().toISOString(),
      rollback_available: true,
      rollback_completed: false,
      operation_cleanup_completed: false,
      target_failure: safeTargetError,
      error: safeRollbackError,
      error_redacted: true,
    };
    writeJsonAtomic(args.result_path, failedReceipt);
    updateOperation(args.config_dir, args.operation_id, {
      status: "rollback_failed",
      phase: "Rollback failed; operator action required",
      running: false,
      terminal_result_status: "rollback_failed",
      operation_cleanup_completed: false,
      rollback_completed: false,
      runner_pid: null,
      runner_lease_expires_at: null,
      next_safe_action: "restore_and_restart",
      error: safeRollbackError,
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
