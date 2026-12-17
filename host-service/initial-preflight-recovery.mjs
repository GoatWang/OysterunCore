import { hostStoragePath } from "./storage-layout.mjs";
// Only the initial update readiness boundary precedes all snapshot/stop/package work.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readUpdateOperationState, writeUpdateOperationState } from "./update-reminder-state.mjs";
import { recordedLifecycleProcessState } from "./host-process-identity.mjs";

export function processDefinitelyAbsent(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === "ESRCH"; }
}

export function lifecycleOwnerAbsent(operation, options) {
  return recordedLifecycleProcessState(operation, "lifecycle_owner", options) !== "running";
}

export function failedInitialPreflightState(operation) {
  return {
    ...operation,
    status: "update_check_failed",
    phase: "Initial update readiness check failed",
    running: false,
    lifecycle_owner_pid: null,
    preflight_status: "failed",
    next_safe_action: null,
    error: operation.root_failure.safe_message,
    error_redacted: true,
  };
}

export function canReconcileFailedInitialPreflight(operation, { currentVersion, ownerAbsent } = {}) {
  const root = operation?.root_failure;
  const initialBoundary = operation?.status === "resolving_update"
    ? operation.phase === "Checking update readiness"
    : operation?.status === "update_recovery_required" &&
      operation.recovery_boundary === "resolving_update";
  if (!initialBoundary || !operation.operation_id || !operation.attempt_id ||
      !/^[a-zA-Z0-9-]+$/.test(operation.operation_id) ||
      !["update_latest_and_restart", "update_beta_and_restart"].includes(operation.transaction_kind) ||
      operation.requested_action !== operation.transaction_kind ||
      !currentVersion || operation.current_version !== currentVersion || ownerAbsent !== true ||
      !root?.check || !root.code || !root.safe_message || !Number.isFinite(Date.parse(root.observed_at)) ||
      !["initial_preflight", "preflight", "full_preflight"].includes(root.stage) ||
      operation.diagnostic_summary?.attempt_id !== operation.attempt_id ||
      JSON.stringify(operation.diagnostic_summary?.root_failure) !== JSON.stringify(root)) return false;
  // These fields are written only after initial preflight, or by recovery/mutation.
  return ![
    "target_version", "newest_version", "prepared_version", "activated_version", "last_working_version",
    "registry_source", "npm_command_redacted", "node_version", "node_abi", "npm_version",
    "toolchain_identity_digest", "preflight_status", "disk_status", "package_load_status",
    "configuration_status", "service_status", "session_restore_status", "next_safe_action",
    "preparation_result_status", "terminal_result_status", "continuity_path", "continuity_state",
    "user_path_verification", "restart_id", "runner_pid", "runner_started_at", "runner_lease_expires_at",
    "result_path", "handoff_started_at", "execute_not_before", "handoff_seconds",
    "rollback_result", "recovery_result", "cleanup_result", "reconciled_at", "reconciliation_outcome",
    "final_observed_version", "health_status", "restart_restore_status",
    "restart_attempted", "rollback_completed", "operation_cleanup_completed", "recovery_attempt_count",
  ].some((key) => Boolean(operation[key])) &&
    !["rollback_result", "recovery_result", "cleanup_result"].some((key) => operation.diagnostic_summary[key]);
}

export function reconcileFailedInitialPreflight({ configDir, currentVersion, expectedOperationId = null } = {}) {
  const operation = readUpdateOperationState({ configDir });
  if (expectedOperationId && operation.operation_id !== expectedOperationId) {
    throw new Error("The retained initial-preflight operation identity changed.");
  }
  if (!canReconcileFailedInitialPreflight(operation, {
    currentVersion,
    // P652: a lifecycle-owner PID now held by another program is an absent owner.
    ownerAbsent: lifecycleOwnerAbsent(operation),
  }) || existsSync(hostStoragePath(configDir, "operation_logs", `continuity-${operation.operation_id}.json`))) return operation;
  return writeUpdateOperationState({
    ...failedInitialPreflightState(operation),
    reconciled_at: new Date().toISOString(),
    reconciliation_outcome: "abandoned_initial_preflight_failed",
  }, { configDir });
}
