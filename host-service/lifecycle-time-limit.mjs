// P454: a time limit for update, Beta install, Host restart and recovery
// operations. Whatever the cause, an operation that has not reached a terminal
// state long after it started ends in one of P450's confirmed outcomes once the
// Host proves its own state; otherwise P450's manual exception stays.
// This module only decides; the Host coordinator writes the state.

import { isUpdateOperationBlocking, UPDATE_RESTART_RUNNER_LEASE_MS } from "./update-reminder-state.mjs";

import { LIFECYCLE_OPERATION_TIME_LIMIT_MS } from "./lifecycle-operation-limit.mjs";
export { LIFECYCLE_OPERATION_TIME_LIMIT_MS };
export const LIFECYCLE_TIME_LIMIT_CHECK = "lifecycle_time_limit";
// Test and task-Host verification only; not a Host setting.
export const LIFECYCLE_OPERATION_TIME_LIMIT_TEST_ENV = "OYSTERUN_TEST_LIFECYCLE_OPERATION_TIME_LIMIT_MS";

export function lifecycleOperationTimeLimitMs(env = process.env) {
  const raw = env?.[LIFECYCLE_OPERATION_TIME_LIMIT_TEST_ENV];
  if (raw === undefined || raw === "") return LIFECYCLE_OPERATION_TIME_LIMIT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${LIFECYCLE_OPERATION_TIME_LIMIT_TEST_ENV} must be a positive integer of milliseconds.`);
  }
  return value;
}

function timeMs(value) {
  const parsed = Date.parse(typeof value === "string" ? value : "");
  return Number.isFinite(parsed) ? parsed : null;
}

// Counted from the operation's start; an operation without a readable start
// time is not judged by this limit.
export function isLifecycleOperationOverTimeLimit(operation, { nowMs, limitMs }) {
  if (!operation?.operation_id || !isUpdateOperationBlocking(operation)) return false;
  const startedAt = timeMs(operation.requested_at);
  return startedAt !== null && nowMs - startedAt >= limitMs;
}

/**
 * The Host's proof of its own state. Every check must pass before the
 * operation is ended; a failed or unknown check leaves it to P450's manual
 * exception.
 */
export function evaluateLifecycleTimeLimitSelfCheck(observed) {
  const failed = [];
  if (observed.hostHealthy !== true) failed.push("host_health");
  const listeners = Array.isArray(observed.listenerPids) ? observed.listenerPids : null;
  if (!listeners || listeners.length !== 1 || listeners[0] !== observed.pid) failed.push("sole_listener");
  const version = observed.runningVersion;
  if (!version || version === "unknown" || observed.installedVersion !== version ||
      observed.packageFingerprint === null || observed.packageFingerprint !== observed.startupPackageFingerprint ||
      (version !== observed.sourceVersion && version !== observed.targetVersion)) failed.push("current_version");
  if (observed.serviceIdentified !== true) failed.push("service_definition");
  // Nothing may still be changing the Host while the operation is ended.
  if (observed.lifecycleProcessAlive !== false) failed.push("lifecycle_process_alive");
  const lastActivity = timeMs(observed.lastActivityAt);
  if (lastActivity === null || observed.nowMs - lastActivity < UPDATE_RESTART_RUNNER_LEASE_MS) failed.push("recent_activity");
  // P436 with P450: a chat database that the previous version could not open
  // has its own recovery prompt; the Host cannot prove that state safe.
  if (observed.journalProblem === true) failed.push("chat_database_recovery");
  return { passed: failed.length === 0, failed_checks: failed };
}

/**
 * Which of P450's outcomes the operation ends in, from the running version.
 * The update ended before any restart and changed nothing only when this Host
 * process is the one the operation started from and the self-check proved the
 * installed package is the one it runs.
 */
export function timedOutLifecycleOutcome({ operation, receipt = null, runningVersion, hostStartedAtMs, serviceUnchanged = false }) {
  const restartOnly = operation.transaction_kind === "restart_only";
  const startedAt = timeMs(operation.requested_at);
  const restarted = operation.restart_attempted === true || receipt?.restart_attempted === true ||
    Boolean(receipt?.restart_id && receipt?.restart_attempted_at) ||
    (startedAt !== null && Number.isFinite(hostStartedAtMs) && hostStartedAtMs > startedAt);
  const sourceVersion = receipt?.source?.version || operation.current_version || null;
  if (restartOnly) {
    return restarted
      ? { status: "restart_complete", restart_attempted: true, kept: "running" }
      : { status: "restart_rejected", restart_attempted: false, kept: "running" };
  }
  if (runningVersion === sourceVersion) {
    // "Nothing was changed" also needs the service definition proved unchanged.
    // P659 (C9, direction item 3): without that proof the operation still ends
    // as failed with the current Host kept (the self-check proved this is the
    // healthy Host it started from, running its unchanged package), instead of
    // a lock only manual handling resolves. The definition on disk matters only
    // at the next launch, where the field preflight rewrites environment drift
    // or refuses an owned-field change with the service:install fix.
    if (!restarted && serviceUnchanged !== true) {
      return { status: "rolled_back", restart_attempted: false, kept: "source", service_definition_unproven: true };
    }
    return { status: "rolled_back", restart_attempted: restarted, kept: "source" };
  }
  return { status: "update_complete", restart_attempted: true, kept: "target" };
}
