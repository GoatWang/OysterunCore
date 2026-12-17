#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isUpdateOperationBlocking,
  isUpdateOperationRunning,
  lifecycleRunnerIsAlive,
  readUpdateOperationState,
} from "../update-reminder-state.mjs";
import { isLifecycleOperationOverTimeLimit, lifecycleOperationTimeLimitMs } from "../lifecycle-time-limit.mjs";
import { lifecycleRecoveryExitText } from "../host-lifecycle-recovery.mjs";
import { lifecycleRecoveryPromptRefusalText } from "../lifecycle-recovery-prompt.mjs";
import { recordedLifecycleProcessState } from "../host-process-identity.mjs";

function resolvePsPath() {
  return ["/bin/ps", "/usr/bin/ps"].find((path) => existsSync(path)) || null;
}

export function collectLifecycleAncestorPids({
  startPid = process.ppid,
  spawnSyncFn = spawnSync,
  maxDepth = 64,
} = {}) {
  const psPath = resolvePsPath();
  if (!psPath || !Number.isInteger(startPid) || startPid <= 0) return [];
  const ancestors = [];
  const seen = new Set();
  let currentPid = startPid;
  while (
    Number.isInteger(currentPid) &&
    currentPid > 0 &&
    !seen.has(currentPid) &&
    ancestors.length < maxDepth
  ) {
    seen.add(currentPid);
    ancestors.push(currentPid);
    const result = spawnSyncFn(
      psPath,
      ["-o", "ppid=", "-p", String(currentPid)],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    );
    const value = String(result.stdout || "").trim();
    if (result.status !== 0 || !/^\d+$/.test(value)) break;
    currentPid = Number(value);
  }
  return ancestors;
}

function parseArgs(argv) {
  const args = { configDir: null, allowOperationId: null, missingServiceDefinitionInstallPid: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--config-dir") {
      args.configDir = argv[++index] || null;
    } else if (arg === "--allow-operation-id") {
      args.allowOperationId = argv[++index] || null;
    } else if (arg === "--missing-service-definition-install-pid") {
      args.missingServiceDefinitionInstallPid = Number(argv[++index]);
    } else {
      throw new Error(`unknown lifecycle conflict argument: ${arg}`);
    }
  }
  if (!args.configDir) throw new Error("--config-dir is required");
  return args;
}

// P659 correction 2 (Manager, E2 row C9, direction item 3): on macOS an
// operation stuck past the time limit while the service definition file is
// missing cannot close by itself (the Host cannot prove it belongs to a
// service) and its fix, service:install, used to be refused here. Only that
// install may pass: past the time limit, no live update runner, and any
// recorded lifecycle owner is the running Host the install replaces. The
// caller has already passed the process, listener and data-holder identity
// checks; the reinstalled Host then closes the operation through the time
// limit with the result its own self-check proves.
export function timedOutOperationAllowsMissingDefinitionInstall(operation, {
  configDir,
  currentHostPid,
  nowMs = Date.now(),
  limitMs = lifecycleOperationTimeLimitMs(),
  runnerAlive = lifecycleRunnerIsAlive,
  processState = recordedLifecycleProcessState,
} = {}) {
  if (!Number.isInteger(currentHostPid) || currentHostPid <= 0) return false;
  if (!isLifecycleOperationOverTimeLimit(operation, { nowMs, limitMs })) return false;
  if (runnerAlive(configDir, operation.operation_id) || processState(operation, "runner") === "running") return false;
  return operation.lifecycle_owner_pid === currentHostPid || processState(operation, "lifecycle_owner") !== "running";
}

export function assertLifecycleOperationAvailable({
  configDir,
  allowOperationId = null,
  ancestorPids = [],
  missingServiceDefinitionInstallPid = null,
  timedOutInstallCheck = timedOutOperationAllowsMissingDefinitionInstall,
} = {}) {
  const operation = readUpdateOperationState({ configDir });
  if (!isUpdateOperationBlocking(operation)) {
    return { available: true, operation_id: operation.operation_id || null };
  }
  if (missingServiceDefinitionInstallPid !== null &&
      timedOutInstallCheck(operation, { configDir, currentHostPid: missingServiceDefinitionInstallPid })) {
    return { available: true, operation_id: operation.operation_id, timed_out_missing_definition_install: true };
  }
  const authorizedOwnerPids = [
    operation.runner_pid,
    operation.lifecycle_owner_pid,
  ].filter((pid) => Number.isInteger(pid) && pid > 0);
  if (
    allowOperationId &&
    operation.operation_id === allowOperationId &&
    isUpdateOperationRunning(operation) &&
    authorizedOwnerPids.some((pid) => ancestorPids.includes(pid))
  ) {
    return { available: true, operation_id: operation.operation_id };
  }
  // P659 (C9): name the blocking operation and its first failure, so the
  // refusal says what is in the way instead of only that something is.
  const firstFailure = operation.root_failure || operation.diagnostic_summary?.root_failure ||
    operation.latest_failure || null;
  const failureText = firstFailure?.stage || firstFailure?.check || firstFailure?.code
    ? ` First failure: stage=${firstFailure.stage || "-"} check=${firstFailure.check || "-"} code=${firstFailure.code || "-"}.`
    : "";
  const blockingText = ` Blocking operation ${operation.operation_id} (status ${operation.status || "-"}` +
    `${operation.next_safe_action ? `, next safe action ${operation.next_safe_action}` : ""}).${failureText}`;
  const error = new Error(
    (operation.status === "update_recovery_required" ||
      operation.status === "restart_recovery_required"
      ? "The previous Oysterun lifecycle transaction needs recovery before another update or Host restart."
      : "An Oysterun update or Host restart transaction is already active.") + blockingText +
      // P772: name the supported way out.
      (operation.status === "update_recovery_required" || operation.status === "restart_recovery_required"
        ? ` ${lifecycleRecoveryExitText(operation)}${lifecycleRecoveryPromptRefusalText({ operation, configDir })}`
        : " Wait for it to finish; oysterun service:lifecycle-status shows its progress.")
  );
  error.code =
    operation.status === "update_recovery_required" ||
    operation.status === "restart_recovery_required"
      ? "oysterun_lifecycle_recovery_required"
      : "oysterun_lifecycle_in_progress";
  throw error;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = assertLifecycleOperationAvailable({
    configDir: args.configDir,
    allowOperationId: args.allowOperationId,
    ancestorPids: collectLifecycleAncestorPids(),
    missingServiceDefinitionInstallPid: Number.isInteger(args.missingServiceDefinitionInstallPid)
      ? args.missingServiceDefinitionInstallPid : null,
  });
  if (result.timed_out_missing_definition_install) {
    process.stdout.write(`[oysterun-lifecycle] operation ${result.operation_id} is past the time limit and the service definition is missing; service:install recreates it and the reinstalled Host closes the operation.\n`);
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`[oysterun-lifecycle] ${error.message}\n`);
    process.exitCode = 1;
  }
}
