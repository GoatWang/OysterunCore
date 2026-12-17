import { normalizeLifecycleProgress, completeLifecycleProgress, failLifecycleProgress } from "./lifecycle-progress.mjs";
export { LIFECYCLE_PROGRESS_SCHEMA, createLifecycleProgress, advanceLifecycleProgress, failLifecycleProgress, completeLifecycleProgress } from "./lifecycle-progress.mjs";
import { writeAtomicJsonFile } from "./atomic-file.mjs";
import { hostStoragePath } from "./storage-layout.mjs";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { randomUUID } from "crypto";
import { getConfigDir } from "./config.mjs";
import { storageLockOwnerIsAbsent } from "./storage-lock.mjs";
import { sanitizeLifecycleDiagnostic } from "./lifecycle-diagnostics.mjs";
import { lifecycleProcessIdentityRecord, processStartUtc, PROCESS_START_UTC_ENCODING } from "./host-process-identity.mjs";

export const UPDATE_NOTICED_VERSION_FILENAME = "update-noticed-version.json";
export const UPDATE_OPERATION_STATE_FILENAME = "update-operation-state.json";
export const UPDATE_RESTART_RUNNER_LEASE_MS = 5 * 60 * 1000;

const UPDATE_OPERATION_TERMINAL_STATUSES = new Set([
  "update_complete",
  "rolled_back",
  "rollback_failed",
  "runtime_identity_failed",
  "npm_identity_failed",
  "disk_preflight_failed",
  "staging_install_failed",
  "native_abi_mismatch",
  "runtime_validation_failed",
  "config_compatibility_failed",
  "activation_failed",
  "preparation_failed",
  "failed",
  "install_failed",
  "update_check_failed",
  "version_mismatch",
  "restart_complete",
  "restart_rejected",
  "superseded_reconciled",
]);

const UPDATE_OPERATION_POST_HANDOFF_STATUSES = new Set([
  "recovery_preflight",
  "resolving_update",
  "preparing_update",
  "preparing_repair",
  "installing",
  "prepared_update",
  "restart_scheduled",
  "restart_runner_started",
  "restore_runner_started",
  "restart_schedule_failed",
  "post_restart_health_failed",
]);

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// Multi-line operator text (P436 MATRIX_JOURNAL_RECOVERY_PROMPT); bounded.
function normalizeRecoveryPrompt(value) {
  return typeof value === "string" && value.trim() ? value.slice(0, 4096) : null;
}

// P652: the start-time identity stored next to runner_pid / lifecycle_owner_pid (host-process-identity.mjs).
function normalizeProcessIdentity(value, pid) {
  return isPlainObject(value) && Number.isInteger(pid) && value.pid === pid &&
    typeof value.start_utc === "string" && typeof value.start_utc_encoding === "string"
    ? { pid, start_utc: value.start_utc, start_utc_encoding: value.start_utc_encoding }
    : null;
}

function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function normalizeStructuredObject(value) {
  if (!isPlainObject(value)) return null;
  const forbidden = /(environment|config|command|stdout|stderr|provider_output|message_content|token|password|authorization|cookie|secret|credential)/i;
  const visit = (entry) => {
    if (Array.isArray(entry)) return entry.slice(0, 256).map(visit);
    if (isPlainObject(entry)) {
      const result = {};
      for (const [key, child] of Object.entries(entry)) {
        if (forbidden.test(key)) continue;
        result[key] = visit(child);
      }
      return result;
    }
    if (typeof entry === "string") return sanitizeLifecycleDiagnostic(entry).slice(0, 2048);
    if (typeof entry === "number" || typeof entry === "boolean" || entry === null) return entry;
    return null;
  };
  return visit(value);
}

function readJsonObject(path, fallback = {}) {
  if (!existsSync(path)) return { ...fallback };
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (!isPlainObject(parsed)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  return parsed;
}

function writeJsonAtomic(path, value) { writeAtomicJsonFile(path, value); }

export function getUpdateNoticedVersionPath(configDir = getConfigDir()) {
  return hostStoragePath(configDir, UPDATE_NOTICED_VERSION_FILENAME);
}

export function getUpdateOperationStatePath(configDir = getConfigDir()) {
  return hostStoragePath(configDir, UPDATE_OPERATION_STATE_FILENAME);
}

export function isUpdateOperationTerminal(operation) {
  const status = normalizeString(operation?.status);
  return Boolean(status && UPDATE_OPERATION_TERMINAL_STATUSES.has(status));
}

export function isUpdateOperationRunning(operation) {
  return Boolean(
    operation?.operation_id &&
      operation.running === true &&
      operation.status !== "update_recovery_required" &&
      operation.status !== "restart_recovery_required" &&
      !isUpdateOperationTerminal(operation)
  );
}

export function isUpdateOperationBlocking(operation) {
  if (!operation?.operation_id) return false;
  if (!isUpdateOperationTerminal(operation)) return true;
  return [
    "complete_update_and_restart",
    "repair_and_restart",
    "restore_and_restart",
  ].includes(normalizeString(operation.next_safe_action));
}

// The external update runner holds this lock for its whole transaction.
export function lifecycleRunnerLockPath(configDir, operationId) {
  if (!/^[a-zA-Z0-9-]+$/.test(operationId || ""))
    throw new Error("Invalid lifecycle operation identity.");
  return join(resolve(configDir), "runtime/locks", `lifecycle-${operationId}.runner`);
}

// `ps -o lstart` prints the start time in the caller's time zone, and the
// runner and the Host need not share one. The runner records its start in UTC
// as extra lock metadata, and liveness compares in UTC. The shared storage-lock
// fields are unchanged.
const RUNNER_START_UTC_ENCODING = PROCESS_START_UTC_ENCODING;
export function lifecycleRunnerLockMetadata(pid = process.pid) {
  return { start_utc: processStartUtc(pid), start_utc_encoding: RUNNER_START_UTC_ENCODING };
}

// True only when the lock names a running process with the same verified start
// identity; a missing, unreadable or unverifiable owner is not a live runner.
export function lifecycleRunnerIsAlive(configDir, operationId) {
  let owner;
  try {
    owner = JSON.parse(readFileSync(lifecycleRunnerLockPath(configDir, operationId), "utf8"));
  } catch {
    return false;
  }
  if (!Number.isInteger(owner?.pid) || owner.pid < 1) return false;
  try {
    if (owner.start_utc_encoding === RUNNER_START_UTC_ENCODING && owner.start_utc) {
      process.kill(owner.pid, 0);
      return processStartUtc(owner.pid) === owner.start_utc;
    }
    // A lock without the UTC start (an older runner) keeps the shared check.
    if (owner.process_start_encoding !== "ps_lstart_C_v1" || !owner.start) return false;
    return !storageLockOwnerIsAbsent(owner);
  } catch {
    return false;
  }
}

// The lease detects a runner that stopped. A live runner can wait in the
// canonical restart longer than the lease while the target's first start
// migrates storage; it publishes its own result, so only an expired lease
// without a proven live runner requires recovery.
export function shouldRequireUpdateOperationRecovery(
  operation,
  { nowMs = Date.now(), isRunnerAlive = () => false } = {}
) {
  if (!isUpdateOperationRunning(operation)) return false;
  if (!UPDATE_OPERATION_POST_HANDOFF_STATUSES.has(operation.status)) {
    return false;
  }
  const explicitLeaseMs = Date.parse(operation.runner_lease_expires_at || "");
  const updatedAtMs = Date.parse(operation.updated_at || "");
  const leaseExpiresAtMs = Number.isFinite(explicitLeaseMs)
    ? explicitLeaseMs
    : Number.isFinite(updatedAtMs)
      ? updatedAtMs + UPDATE_RESTART_RUNNER_LEASE_MS
      : null;
  if (leaseExpiresAtMs === null || nowMs < leaseExpiresAtMs) return false;
  return isRunnerAlive() !== true;
}

function isFullyQualifiedVersion(value) {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
    normalizeString(value) || ""
  );
}

export function evaluateSupersededUpdateRecovery({
  operation,
  currentVersion,
  currentVersionIsLater,
  runtimeMetadata,
  currentPid,
  identityDigest,
  stackName,
  hostHealthy,
  runnerAlive,
  resultReceiptBoundary,
} = {}) {
  if (operation?.status === "superseded_reconciled") {
    return {
      eligible: true,
      already_reconciled: true,
      recovery_boundary: null,
    };
  }
  if (operation?.status !== "update_recovery_required") {
    return {
      eligible: false,
      already_reconciled: false,
      recovery_boundary: "operation_is_not_update_recovery_required",
    };
  }
  const boundaries = [];
  if (!operation.operation_id) boundaries.push("operation_identity_missing");
  if (!["latest", "beta"].includes(normalizeString(operation.channel))) {
    boundaries.push("requested_channel_missing_or_invalid");
  }
  if (!isFullyQualifiedVersion(operation.target_version)) {
    boundaries.push("requested_version_not_fully_qualified");
  }
  if (!isFullyQualifiedVersion(currentVersion) || currentVersionIsLater !== true) {
    boundaries.push("later_installed_version_not_proven");
  }
  if (runnerAlive === true) boundaries.push("original_runner_still_alive");
  if (hostHealthy !== true) boundaries.push("current_host_health_not_proven");
  if (resultReceiptBoundary) boundaries.push(resultReceiptBoundary);
  if (!runtimeMetadata || typeof runtimeMetadata !== "object") {
    boundaries.push("current_runtime_receipt_missing");
  } else {
    if (runtimeMetadata.package_version !== currentVersion) {
      boundaries.push("current_runtime_version_receipt_mismatch");
    }
    if (
      !identityDigest ||
      runtimeMetadata.node_npm_identity_digest !== identityDigest
    ) {
      boundaries.push("current_runtime_identity_receipt_mismatch");
    }
    if (!normalizeString(stackName)) {
      boundaries.push("current_runtime_stack_identity_missing");
    } else if (runtimeMetadata.stack_name !== stackName) {
      boundaries.push("current_runtime_stack_receipt_mismatch");
    }
    if (!Number.isInteger(currentPid) || currentPid <= 0) {
      boundaries.push("current_runtime_pid_identity_missing");
    } else if (runtimeMetadata.pid !== currentPid) {
      boundaries.push("current_runtime_pid_receipt_mismatch");
    }
    const runtimeStartedAt = Date.parse(runtimeMetadata.started_at || "");
    const operationUpdatedAt = Date.parse(operation.updated_at || "");
    if (
      !Number.isFinite(runtimeStartedAt) ||
      !Number.isFinite(operationUpdatedAt) ||
      runtimeStartedAt <= operationUpdatedAt
    ) {
      boundaries.push("later_runtime_start_receipt_not_proven");
    }
  }
  return {
    eligible: boundaries.length === 0,
    already_reconciled: false,
    recovery_boundary: boundaries[0] || null,
    boundaries,
  };
}

export function evaluateCompletedRestartRecovery({
  operation,
  currentVersion,
  runtimeMetadata,
  currentPid,
  identityDigest,
  stackName,
  hostHealthy,
  runnerAlive,
  resultReceipt,
  resultReceiptBoundary,
  restartRestoreState,
} = {}) {
  const boundaries = [];
  if (operation?.status !== "update_recovery_required") {
    boundaries.push("operation_is_not_update_recovery_required");
  }
  if (operation?.recovery_boundary !== "restart_runner_started") {
    boundaries.push("recovery_is_not_after_replacement_restart");
  }
  if (!operation?.operation_id) boundaries.push("operation_identity_missing");
  if (
    !["update_beta_and_restart", "repair_and_restart"].includes(
      normalizeString(operation?.transaction_kind)
    )
  ) {
    boundaries.push("transaction_is_not_update_or_repair");
  }
  if (
    !isFullyQualifiedVersion(currentVersion) ||
    currentVersion !== operation?.target_version
  ) {
    boundaries.push("replacement_target_version_not_proven");
  }
  if (runnerAlive === true) boundaries.push("original_runner_still_alive");
  if (hostHealthy !== true) boundaries.push("current_host_health_not_proven");
  if (resultReceiptBoundary) boundaries.push(resultReceiptBoundary);
  if (!resultReceipt || typeof resultReceipt !== "object") {
    boundaries.push("preparation_receipt_missing");
  } else {
    if (resultReceipt.operation_id !== operation?.operation_id) {
      boundaries.push("preparation_receipt_operation_mismatch");
    }
    if (
      resultReceipt.status !== "activation_pending_restart" ||
      resultReceipt.expected_version !== operation?.target_version ||
      resultReceipt.activated_version !== operation?.target_version ||
      resultReceipt.preparation_status !== "verified" ||
      resultReceipt.package_load_status !== "staged_and_activated_verified" ||
      resultReceipt.configuration_status !== "compatible" ||
      resultReceipt.rollback_available !== true ||
      resultReceipt.operation_cleanup_completed === true
    ) {
      boundaries.push("preparation_receipt_not_proof_complete");
    }
  }
  if (!runtimeMetadata || typeof runtimeMetadata !== "object") {
    boundaries.push("current_runtime_receipt_missing");
  } else {
    if (runtimeMetadata.package_version !== currentVersion) {
      boundaries.push("current_runtime_version_receipt_mismatch");
    }
    if (
      !identityDigest ||
      runtimeMetadata.node_npm_identity_digest !== identityDigest
    ) {
      boundaries.push("current_runtime_identity_receipt_mismatch");
    }
    if (!normalizeString(stackName)) {
      boundaries.push("current_runtime_stack_identity_missing");
    } else if (runtimeMetadata.stack_name !== stackName) {
      boundaries.push("current_runtime_stack_receipt_mismatch");
    }
    if (!Number.isInteger(currentPid) || currentPid <= 0) {
      boundaries.push("current_runtime_pid_identity_missing");
    } else if (runtimeMetadata.pid !== currentPid) {
      boundaries.push("current_runtime_pid_receipt_mismatch");
    }
    const runtimeStartedAt = Date.parse(runtimeMetadata.started_at || "");
    const runnerStartedAt = Date.parse(operation?.runner_started_at || "");
    if (
      !Number.isFinite(runtimeStartedAt) ||
      !Number.isFinite(runnerStartedAt) ||
      runtimeStartedAt <= runnerStartedAt
    ) {
      boundaries.push("replacement_runtime_start_receipt_not_proven");
    }
  }
  if (!restartRestoreState || typeof restartRestoreState !== "object") {
    boundaries.push("restart_restore_receipt_missing");
  } else {
    const restoreResult = restartRestoreState.restore_result;
    if (
      restartRestoreState.schema !== "oysterun_host_restart_restore_state" ||
      restartRestoreState.version !== 1 ||
      restartRestoreState.state !== "consumed" ||
      restartRestoreState.restart_id !== operation?.restart_id ||
      restartRestoreState.stack_name !== stackName ||
      restartRestoreState.prompt_replay_policy !==
        "never_replay_prompts_or_terminal_commands" ||
      !normalizeString(restartRestoreState.consumed_at) ||
      !restoreResult ||
      restoreResult.prompt_replay !== false ||
      restoreResult.terminal_command_replay !== false ||
      restoreResult.idempotent_consume !== true
    ) {
      boundaries.push("restart_restore_receipt_not_consumed_exactly_once");
    }
  }
  return {
    eligible: boundaries.length === 0,
    recovery_boundary: boundaries[0] || null,
    boundaries,
  };
}

export function readUpdateReminderState({ configDir = getConfigDir() } = {}) {
  const state = readJsonObject(getUpdateNoticedVersionPath(configDir), {});
  return {
    noticed_version: normalizeString(state.noticed_version),
    noticed_at: normalizeString(state.noticed_at),
    noticed_source: normalizeString(state.noticed_source),
    last_automatic_check_at: normalizeString(state.last_automatic_check_at),
    last_automatic_newest_version: normalizeString(
      state.last_automatic_newest_version
    ),
    last_automatic_update_available:
      state.last_automatic_update_available === true,
    last_automatic_failure_at: normalizeString(state.last_automatic_failure_at),
    last_automatic_failure_hidden:
      state.last_automatic_failure_hidden === true,
    last_manual_check_at: normalizeString(state.last_manual_check_at),
    last_manual_newest_version: normalizeString(state.last_manual_newest_version),
    last_manual_update_available: state.last_manual_update_available === true,
    // P610: the Host version whose "older Oysterun Skills" reminder was seen.
    skills_noticed_version: normalizeString(state.skills_noticed_version),
  };
}

export function writeUpdateReminderState(
  state,
  { configDir = getConfigDir() } = {}
) {
  const path = getUpdateNoticedVersionPath(configDir);
  const payload = {
    noticed_version: normalizeString(state.noticed_version),
    noticed_at: normalizeString(state.noticed_at),
    noticed_source: normalizeString(state.noticed_source),
    last_automatic_check_at: normalizeString(state.last_automatic_check_at),
    last_automatic_newest_version: normalizeString(
      state.last_automatic_newest_version
    ),
    last_automatic_update_available:
      state.last_automatic_update_available === true,
    last_automatic_failure_at: normalizeString(state.last_automatic_failure_at),
    last_automatic_failure_hidden:
      state.last_automatic_failure_hidden === true,
    last_manual_check_at: normalizeString(state.last_manual_check_at),
    last_manual_newest_version: normalizeString(state.last_manual_newest_version),
    last_manual_update_available: state.last_manual_update_available === true,
    skills_noticed_version: normalizeString(state.skills_noticed_version),
    updated_at: new Date().toISOString(),
  };
  writeJsonAtomic(path, payload);
  return payload;
}

export function updateReminderState(
  updater,
  { configDir = getConfigDir() } = {}
) {
  const current = readUpdateReminderState({ configDir });
  const next = updater({ ...current });
  return writeUpdateReminderState(next, { configDir });
}

export function markUpdateVersionNoticed({
  version,
  source,
  noticedAt = new Date().toISOString(),
  configDir = getConfigDir(),
}) {
  const normalizedVersion = normalizeString(version);
  if (!normalizedVersion) {
    throw new Error("noticed update version is required");
  }
  return updateReminderState(
    (state) => ({
      ...state,
      noticed_version: normalizedVersion,
      noticed_at: noticedAt,
      noticed_source: normalizeString(source) || "unknown",
    }),
    { configDir }
  );
}

export function readUpdateOperationState({ configDir = getConfigDir() } = {}) {
  const state = readJsonObject(getUpdateOperationStatePath(configDir), {});
  return {
    operation_id: normalizeString(state.operation_id),
    attempt_id: normalizeString(state.attempt_id),
    status: normalizeString(state.status),
    phase: normalizeString(state.phase),
    lifecycle_progress: normalizeLifecycleProgress(state.lifecycle_progress),
    running: state.running === true,
    requested_at: normalizeString(state.requested_at),
    updated_at: normalizeString(state.updated_at),
    handoff_started_at: normalizeString(state.handoff_started_at),
    execute_not_before: normalizeString(state.execute_not_before),
    handoff_seconds: Number.isInteger(state.handoff_seconds)
      ? state.handoff_seconds
      : null,
    transaction_kind: normalizeString(state.transaction_kind),
    requested_action: normalizeString(state.requested_action),
    source: normalizeString(state.source),
    channel: normalizeString(state.channel),
    current_version: normalizeString(state.current_version),
    target_version: normalizeString(state.target_version),
    newest_version: normalizeString(state.newest_version),
    prepared_version: normalizeString(state.prepared_version),
    activated_version: normalizeString(state.activated_version),
    last_working_version: normalizeString(state.last_working_version),
    registry_source: normalizeString(state.registry_source),
    npm_command_redacted: normalizeString(state.npm_command_redacted),
    node_version: normalizeString(state.node_version),
    node_abi: normalizeString(state.node_abi),
    npm_version: normalizeString(state.npm_version),
    toolchain_identity_digest: normalizeString(state.toolchain_identity_digest),
    preflight_status: normalizeString(state.preflight_status),
    disk_status: normalizeString(state.disk_status),
    package_load_status: normalizeString(state.package_load_status),
    configuration_status: normalizeString(state.configuration_status),
    service_status: normalizeString(state.service_status),
    session_restore_status: normalizeString(state.session_restore_status),
    next_safe_action: normalizeString(state.next_safe_action),
    preparation_result_status: normalizeString(state.preparation_result_status),
    terminal_result_status: normalizeString(state.terminal_result_status),
    operation_cleanup_completed:
      state.operation_cleanup_completed === true,
    rollback_completed: state.rollback_completed === true,
    restart_attempted: state.restart_attempted === true,
    continuity_path: normalizeString(state.continuity_path),
    continuity_state: normalizeString(state.continuity_state),
    user_path_verification: normalizeStructuredObject(state.user_path_verification),
    diagnostic_summary: normalizeStructuredObject(state.diagnostic_summary),
    root_failure: normalizeStructuredObject(state.root_failure),
    latest_failure: normalizeStructuredObject(state.latest_failure),
    rollback_result: normalizeStructuredObject(state.rollback_result),
    recovery_result: normalizeStructuredObject(state.recovery_result),
    cleanup_result: normalizeStructuredObject(state.cleanup_result),
    restart_id: normalizeString(state.restart_id),
    runner_pid: Number.isInteger(state.runner_pid) ? state.runner_pid : null,
    lifecycle_owner_pid: Number.isInteger(state.lifecycle_owner_pid)
      ? state.lifecycle_owner_pid
      : null,
    runner_identity: normalizeProcessIdentity(state.runner_identity, state.runner_pid),
    lifecycle_owner_identity: normalizeProcessIdentity(state.lifecycle_owner_identity, state.lifecycle_owner_pid),
    runner_started_at: normalizeString(state.runner_started_at),
    runner_lease_expires_at: normalizeString(state.runner_lease_expires_at),
    result_path: normalizeString(state.result_path),
    operation_log_path: normalizeString(state.operation_log_path),
    recovery_required_at: normalizeString(state.recovery_required_at),
    recovery_reason: normalizeString(state.recovery_reason),
    recovery_boundary: normalizeString(state.recovery_boundary),
    reconciled_at: normalizeString(state.reconciled_at),
    reconciliation_outcome: normalizeString(state.reconciliation_outcome),
    superseded_by_version: normalizeString(state.superseded_by_version),
    reconciliation_receipt_path: normalizeString(
      state.reconciliation_receipt_path
    ),
    original_evidence_digest: normalizeString(state.original_evidence_digest),
    prior_result_path: normalizeString(state.prior_result_path),
    recovery_attempt_count: Number.isInteger(state.recovery_attempt_count)
      ? state.recovery_attempt_count
      : 0,
    final_observed_version: normalizeString(state.final_observed_version),
    final_observed_package_fingerprint: normalizeString(state.final_observed_package_fingerprint),
    health_status: normalizeString(state.health_status),
    restart_restore_status: normalizeString(state.restart_restore_status),
    error: normalizeString(state.error),
    error_redacted: state.error_redacted === true,
    // P436/P450: a rollback stopped because the chat database journal could not
    // be prepared for the previous version; the fixed prompt tells the person
    // how to continue that same retained operation.
    recovery_prompt: normalizeRecoveryPrompt(state.recovery_prompt),
    journal_compatibility: normalizeStructuredObject(state.journal_compatibility),
    // P454: the operation was ended by the lifecycle time limit.
    time_limit_closeout: normalizeStructuredObject(state.time_limit_closeout),
  };
}

export function writeUpdateOperationState(
  state,
  { configDir = getConfigDir() } = {}
) {
  const now = new Date().toISOString();
  let lifecycleProgress = normalizeLifecycleProgress(state.lifecycle_progress);
  if (lifecycleProgress?.status === "running" && state.running !== true) {
    lifecycleProgress = ["update_complete", "restart_complete"].includes(
      normalizeString(state.status)
    )
      ? completeLifecycleProgress(lifecycleProgress, now)
      : failLifecycleProgress(lifecycleProgress, now);
  }
  const runnerPid = Number.isInteger(state.runner_pid) ? state.runner_pid : null;
  const lifecycleOwnerPid = Number.isInteger(state.lifecycle_owner_pid) ? state.lifecycle_owner_pid : null;
  // P652: a PID already persisted keeps its stored start time; a newly recorded PID gets the current one.
  let previous;
  try {
    previous = readUpdateOperationState({ configDir });
  } catch {
    previous = {}; // An unreadable record is replaced as before; no PID in it is trusted.
  }
  const payload = {
    operation_id: normalizeString(state.operation_id) || randomUUID(),
    attempt_id: normalizeString(state.attempt_id),
    status: normalizeString(state.status) || "unknown",
    phase: normalizeString(state.phase),
    lifecycle_progress: lifecycleProgress,
    running: state.running === true,
    requested_at: normalizeString(state.requested_at) || now,
    updated_at: now,
    handoff_started_at: normalizeString(state.handoff_started_at),
    execute_not_before: normalizeString(state.execute_not_before),
    handoff_seconds: Number.isInteger(state.handoff_seconds)
      ? state.handoff_seconds
      : null,
    transaction_kind: normalizeString(state.transaction_kind),
    requested_action: normalizeString(state.requested_action),
    source: normalizeString(state.source),
    channel: normalizeString(state.channel),
    current_version: normalizeString(state.current_version),
    target_version: normalizeString(state.target_version),
    newest_version: normalizeString(state.newest_version),
    prepared_version: normalizeString(state.prepared_version),
    activated_version: normalizeString(state.activated_version),
    last_working_version: normalizeString(state.last_working_version),
    registry_source: normalizeString(state.registry_source),
    npm_command_redacted: normalizeString(state.npm_command_redacted),
    node_version: normalizeString(state.node_version),
    node_abi: normalizeString(state.node_abi),
    npm_version: normalizeString(state.npm_version),
    toolchain_identity_digest: normalizeString(state.toolchain_identity_digest),
    preflight_status: normalizeString(state.preflight_status),
    disk_status: normalizeString(state.disk_status),
    package_load_status: normalizeString(state.package_load_status),
    configuration_status: normalizeString(state.configuration_status),
    service_status: normalizeString(state.service_status),
    session_restore_status: normalizeString(state.session_restore_status),
    next_safe_action: normalizeString(state.next_safe_action),
    preparation_result_status: normalizeString(state.preparation_result_status),
    terminal_result_status: normalizeString(state.terminal_result_status),
    operation_cleanup_completed:
      state.operation_cleanup_completed === true,
    rollback_completed: state.rollback_completed === true,
    restart_attempted: state.restart_attempted === true,
    continuity_path: normalizeString(state.continuity_path),
    continuity_state: normalizeString(state.continuity_state),
    user_path_verification: normalizeStructuredObject(state.user_path_verification),
    diagnostic_summary: normalizeStructuredObject(state.diagnostic_summary),
    root_failure: normalizeStructuredObject(state.root_failure),
    latest_failure: normalizeStructuredObject(state.latest_failure),
    rollback_result: normalizeStructuredObject(state.rollback_result),
    recovery_result: normalizeStructuredObject(state.recovery_result),
    cleanup_result: normalizeStructuredObject(state.cleanup_result),
    restart_id: normalizeString(state.restart_id),
    runner_pid: Number.isInteger(state.runner_pid) ? state.runner_pid : null,
    lifecycle_owner_pid: Number.isInteger(state.lifecycle_owner_pid)
      ? state.lifecycle_owner_pid
      : null,
    runner_identity: lifecycleProcessIdentityRecord(runnerPid, {
      previousPid: previous.runner_pid, previous: previous.runner_identity,
    }),
    lifecycle_owner_identity: lifecycleProcessIdentityRecord(lifecycleOwnerPid, {
      previousPid: previous.lifecycle_owner_pid, previous: previous.lifecycle_owner_identity,
    }),
    runner_started_at: normalizeString(state.runner_started_at),
    runner_lease_expires_at: normalizeString(state.runner_lease_expires_at),
    result_path: normalizeString(state.result_path),
    operation_log_path: normalizeString(state.operation_log_path),
    recovery_required_at: normalizeString(state.recovery_required_at),
    recovery_reason: normalizeString(state.recovery_reason),
    recovery_boundary: normalizeString(state.recovery_boundary),
    reconciled_at: normalizeString(state.reconciled_at),
    reconciliation_outcome: normalizeString(state.reconciliation_outcome),
    superseded_by_version: normalizeString(state.superseded_by_version),
    reconciliation_receipt_path: normalizeString(
      state.reconciliation_receipt_path
    ),
    original_evidence_digest: normalizeString(state.original_evidence_digest),
    prior_result_path: normalizeString(state.prior_result_path),
    recovery_attempt_count: Number.isInteger(state.recovery_attempt_count)
      ? state.recovery_attempt_count
      : 0,
    final_observed_version: normalizeString(state.final_observed_version),
    final_observed_package_fingerprint: normalizeString(state.final_observed_package_fingerprint),
    health_status: normalizeString(state.health_status),
    restart_restore_status: normalizeString(state.restart_restore_status),
    error: normalizeString(state.error),
    error_redacted: state.error_redacted === true,
    recovery_prompt: normalizeRecoveryPrompt(state.recovery_prompt),
    journal_compatibility: normalizeStructuredObject(state.journal_compatibility),
    // P454: the operation was ended by the lifecycle time limit.
    time_limit_closeout: normalizeStructuredObject(state.time_limit_closeout),
  };
  writeJsonAtomic(getUpdateOperationStatePath(configDir), payload);
  return payload;
}

export function updateOperationState(
  updater,
  { configDir = getConfigDir() } = {}
) {
  const current = readUpdateOperationState({ configDir });
  const next = updater({ ...current });
  return writeUpdateOperationState(next, { configDir });
}
