import { readContinuityUserPath } from "./lifecycle-user-path.mjs";
import {
  completeLifecycleProgress,
  createLifecycleProgress,
  failLifecycleProgress,
} from "./lifecycle-progress.mjs";

function projectTerminalLifecycleProgress(progress, { terminalStatus }) {
  if (!progress) return progress;
  if (["update_complete", "restart_complete"].includes(terminalStatus)) {
    if (progress.status !== "failed") return completeLifecycleProgress(progress);
    try {
      return completeLifecycleProgress(
        createLifecycleProgress(progress.kind, progress.total_steps, progress.stage_started_at)
      );
    } catch {
      return null;
    }
  }
  try {
    return progress.status === "failed"
      ? progress
      : failLifecycleProgress(
          createLifecycleProgress(progress.kind, progress.total_steps)
        );
  } catch {
    return progress;
  }
}

// UI state is a projection of durable facts, never HTTP/consumed inference.
export function projectContinuityOperation(operation, receipt) {
  if (!receipt || receipt.operation_id !== operation.operation_id) return operation;
  const restartOnly = receipt.transaction_kind === "restart_only";
  const userPath = readContinuityUserPath(operation.continuity_path, receipt);
  const routeMessage = userPath?.status === "pending"
    ? " Ordinary login verification is pending; Sessions are available."
    : " Signed-in user reached the Host.";
  const common = { ...operation, continuity_state: receipt.state,
    user_path_verification: userPath,
    restart_attempted: receipt.restart_attempted === true,
    ...(receipt.first_failure ? { root_failure: { ...receipt.first_failure,
      safe_message: receipt.first_failure.message, observed_at: receipt.first_failure.at } } : {}),
    ...(receipt.latest_failure ? { latest_failure: { ...receipt.latest_failure,
      safe_message: receipt.latest_failure.message, observed_at: receipt.latest_failure.at } } : {}),
  };
  if (!["CLEANED", "ROLLED_BACK_HEALTHY"].includes(receipt.state)) return common;
  const recovered = receipt.state === "ROLLED_BACK_HEALTHY";
  // P412: the target passed its Host check and was kept after a later check failed.
  const retained = !recovered && receipt.target_retention?.host?.passed === true ? receipt.target_retention : null;
  const retainedPhase = retained
    ? restartOnly
      ? `Host restarted; a later check failed and was recorded (${retained.failed_check.check}). The restarted Host was kept and Sessions are available.`
      : `Updated to ${retained.observed_version}; a post-update check failed and was recorded (${retained.failed_check.check}). The new version was kept and Sessions are available.`
    : null;
  const terminalStatus = restartOnly ? "restart_complete" : recovered ? "rolled_back" : "update_complete";
  const observedVersion = recovered ? receipt.source.version : retained?.observed_version || receipt.target.version;
  return { ...common, status: terminalStatus,
    running: false, runner_pid: null, runner_lease_expires_at: null, lifecycle_owner_pid: null,
    lifecycle_progress: projectTerminalLifecycleProgress(common.lifecycle_progress, { terminalStatus }),
    phase: (restartOnly ? retainedPhase || "Host restart complete; Host and Sessions are healthy."
      : recovered ? receipt.rollback_problem
        ? `Update failed; the prior Host is restored and usable; a Session check failed and was recorded (${receipt.rollback_problem.failed_check.check}).`
        : "Update failed; prior Host and Sessions are restored and usable."
      : retainedPhase || "Host and Sessions are healthy; automatic update checks and cleanup complete.") + routeMessage,
    current_version: observedVersion,
    final_observed_version: observedVersion,
    operation_cleanup_completed: !recovered, rollback_completed: recovered && !restartOnly,
    service_status: "healthy",
    session_restore_status: retained?.failed_check ? "target_retained_after_failed_check"
      : recovered && receipt.rollback_problem ? "qualified_with_problem" : "qualified_without_replay",
    restart_restore_status: receipt.recovery_qualification?.sessions?.restore_required === false ? "not_required" : "consumed",
    next_safe_action: null, recovery_required_at: null, recovery_reason: null, recovery_boundary: null,
  };
}
