const FULL_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function action(kind, label, title, description, confirmation) {
  return {
    kind,
    label,
    title,
    description,
    confirmation,
    endpoint:
      kind === "export_diagnostics"
        ? "/admin/lifecycle-diagnostics"
        : "/admin/lifecycle-run",
    owner_confirmation_required: kind !== "export_diagnostics",
  };
}

const ACTIONS = Object.freeze({
  complete_update_and_restart: action(
    "complete_update_and_restart",
    "Update & Restart",
    "Update is ready to finish",
    "Update & Restart finishes the prepared update to the version shown. Your Sessions and settings will be kept.",
    "Finish the prepared update to this exact version and restart Host once. Completed steps are not repeated and active work will not be replayed."
  ),
  repair_and_restart: action(
    "repair_and_restart",
    "Update & Restart",
    "Update did not finish",
    "Update & Restart retries installing the same version with the Host's Node.js. Your Sessions and settings will be kept.",
    "Reinstall this exact Oysterun version with the Host's Node.js, validate it, and restart Host once. This retry may fail again for the same reason. Active work will not be replayed."
  ),
  restore_and_restart: action(
    "restore_and_restart",
    "Restore and restart",
    "The new version could not start",
    "Oysterun can restore the last working version. Your Sessions and settings will be kept.",
    "Restore the retained last working Oysterun version and restart Host once. Active work will not be replayed."
  ),
  export_diagnostics: action(
    "export_diagnostics",
    "Download diagnostic summary",
    "Oysterun needs more information",
    "The current Host will stay running. Download a redacted summary that identifies the missing recovery proof.",
    "Download a redacted summary without changing packages, credentials, Sessions, or Host state."
  ),
});

function hasExactTarget(operation) {
  return (
    FULL_SEMVER.test(normalizeString(operation?.target_version) || "") &&
    ["latest", "beta"].includes(normalizeString(operation?.channel))
  );
}

function receiptMatchesOperation(operation, receipt) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    return false;
  }
  return (
    Boolean(normalizeString(operation?.operation_id)) &&
    receipt.operation_id === operation.operation_id
  );
}

export function buildHostLifecycleRecoveryPlan({
  operation,
  preparationReceipt = null,
  currentVersion = null,
  runningVersion = null,
  runnerAlive = false,
  supersededEvaluation = null,
  continuityReceipt = null,
  // P412: assessContinuityRestoreAvailability() for this exact receipt.
  // Restore is offered only when it can finish.
  restoreAvailability = null,
  // P450: Sessions started on the new version that going back does not restore.
  newSessions = [],
} = {}) {
  if (!operation?.operation_id) {
    return {
      outcome: "no_operation",
      blocking: false,
      user_action: null,
      reason_code: null,
      package_mutated: false,
      host_restarted: false,
    };
  }
  if (operation.continuity_path) {
    const r = continuityReceipt;
    if (r?.operation_id !== operation.operation_id) return {
      outcome: "owner_action_required", blocking: true, user_action: { ...ACTIONS.export_diagnostics },
      reason_code: "continuity_receipt_unverified", package_mutated: false, host_restarted: false,
    };
    if (["CLEANED", "ROLLED_BACK_HEALTHY"].includes(r.state)) return {
      outcome: "continuity_terminal", blocking: false, user_action: null, reason_code: null,
      package_mutated: false, host_restarted: false,
    };
    if (operation.running || runnerAlive) return {
      outcome: "operation_running", blocking: true, user_action: null,
      reason_code: "lifecycle_owner_active", package_mutated: false, host_restarted: false,
    };
    const restartOnly = r.transaction_kind === "restart_only";
    const committed = ["COMMITTED", "TARGET_RETAINED"].includes(r.state);
    const recovery = r.state === "RECOVERY_REQUIRED";
    // A committed operation only has cleanup left; the Host continues it
    // automatically once no runner is alive (no user action or restart).
    if (committed) return {
      outcome: "automatic_cleanup", blocking: true, user_action: null,
      reason_code: "continuity_committed", package_mutated: false, host_restarted: false,
    };
    if (recovery && !restartOnly && restoreAvailability?.available !== true) return {
      outcome: "owner_action_required", blocking: true, user_action: { ...ACTIONS.export_diagnostics },
      reason_code: "continuity_restore_unavailable", restore_unavailable_code: restoreAvailability?.code || null,
      package_mutated: false, host_restarted: false,
    };
    // P450: an interrupted update goes back to the previous version by itself,
    // once; no button is offered before that single automatic attempt.
    if (recovery && !restartOnly && !r.automatic_rollback_attempted_at &&
        normalizeString(operation.status) === "update_recovery_required" && (r.restart_attempted || r.restart_id)) return {
      outcome: "automatic_recovery", blocking: true, user_action: null,
      reason_code: "automatic_rollback_pending", package_mutated: false, host_restarted: false,
    };
    // P450 (final UI G3, Manager review 2026-11-02): a Host restart Oysterun
    // cannot prove safe needs a manual check on the Host computer. The page
    // offers only the diagnostic summary; Restart Host is not a recovery
    // entry. The terminal `service:restart` on the Host computer continues the
    // unfinished restart with its original Session snapshot.
    if (restartOnly) return {
      outcome: "owner_action_required", blocking: true, user_action: { ...ACTIONS.export_diagnostics },
      reason_code: `continuity_${r.state.toLowerCase()}`, terminal_restart_recovery_available: true,
      package_mutated: false, host_restarted: false,
    };
    // P450: the automatic return to the previous version did not finish; the
    // button names its action.
    const userAction = recovery ? { ...ACTIONS.restore_and_restart,
      label: `Go back to ${r.source.version}`,
      title: `Go back to ${r.source.version}?`,
      description: `Oysterun could not go back to ${r.source.version} automatically. Your Sessions and ${r.source.version} are kept.`,
      confirmation: `Oysterun goes back to ${r.source.version} and restarts the Host once. Your Sessions are restored; active work is not replayed.`,
    } : { ...ACTIONS.complete_update_and_restart,
      description: "Continue the exact retained operation and verify Host, Sessions, history and the existing route.",
      confirmation: "Continue this operation. A completed restart will not be repeated.",
    };
    userAction.target_version = recovery ? r.source.version : r.target.version;
    // P450 with P436: the rollback stopped because the chat database journal
    // could not be prepared; the new version runs again. The person continues
    // with the fixed recovery prompt (it runs `oysterun service:restore`, which
    // uses this same restore_and_restart action); the page offers only
    // "Copy recovery prompt", never "Go back".
    if (recovery && normalizeString(operation.recovery_prompt) && operation.journal_compatibility) {
      Object.assign(userAction, { recovery_prompt: operation.recovery_prompt, web_action: "copy_recovery_prompt" });
    } else if (recovery && Array.isArray(newSessions) && newSessions.length) {
      const names = newSessions.map((row) => row.session_name || row.session_id).join(", ");
      Object.assign(userAction, {
        label: "Go back",
        title: `Go back to ${r.source.version}?`,
        description: `Sessions were started on ${r.target.version} after the update. Going back to ${r.source.version} does not restore them.`,
        confirmation: `Oysterun goes back to ${r.source.version} and restarts the Host once. These Sessions started on ${r.target.version} will not be there afterwards: ${names}. Your other Sessions are restored; active work is not replayed.`,
        new_sessions: newSessions,
      });
    }
    return { outcome: "owner_action_required", blocking: true, user_action: userAction,
      reason_code: `continuity_${r.state.toLowerCase()}`, package_mutated: false, host_restarted: false };
  }
  if (operation.running === true || runnerAlive === true) {
    return {
      outcome: "operation_running",
      blocking: true,
      user_action: null,
      reason_code: "lifecycle_owner_active",
      package_mutated: false,
      host_restarted: false,
    };
  }
  if (supersededEvaluation?.eligible === true) {
    return {
      outcome: "automatic_closeout",
      blocking: false,
      user_action: null,
      reason_code: null,
      package_mutated: false,
      host_restarted: false,
      current_version: normalizeString(currentVersion),
    };
  }

  const receiptMatches = receiptMatchesOperation(operation, preparationReceipt);
  const receiptStatus = receiptMatches
    ? normalizeString(preparationReceipt?.status)
    : null;
  const rollbackAvailable =
    receiptMatches && preparationReceipt?.rollback_available === true;
  let userAction;
  let reasonCode =
    normalizeString(supersededEvaluation?.recovery_boundary) ||
    normalizeString(operation.recovery_boundary) ||
    "recovery_evidence_incomplete";

  if (
    rollbackAvailable &&
    ["rollback_failed", "post_restart_health_failed"].some((status) =>
      [operation.status, operation.recovery_boundary]
        .map(normalizeString)
        .includes(status)
    )
  ) {
    userAction = ACTIONS.restore_and_restart;
    reasonCode = "retained_last_working_package_available";
  } else if (
    receiptStatus === "activation_pending_restart" &&
    rollbackAvailable &&
    preparationReceipt?.expected_version === operation.target_version &&
    !(hasExactTarget(operation) && normalizeString(runningVersion) === operation.target_version)
  ) {
    // Completing restarts the original pre-update Host process. Once this
    // Host already runs the target, that restart can never be proved, so the
    // same-version reinstall below is the executable continuation.
    userAction = ACTIONS.complete_update_and_restart;
    reasonCode = "prepared_update_awaiting_restart";
  } else if (
    receiptStatus === "activation_pending_restart" &&
    rollbackAvailable &&
    preparationReceipt?.expected_version === operation.target_version
  ) {
    userAction = ACTIONS.repair_and_restart;
    reasonCode = "prepared_update_target_already_running";
  } else if (
    hasExactTarget(operation) &&
    (receiptStatus === "failed" ||
      normalizeString(operation.status) === "native_abi_mismatch" ||
      normalizeString(operation.status) === "update_recovery_required")
  ) {
    userAction = ACTIONS.repair_and_restart;
  } else if (rollbackAvailable) {
    userAction = ACTIONS.restore_and_restart;
    reasonCode = "retained_last_working_package_available";
  } else if (hasExactTarget(operation)) {
    userAction = ACTIONS.repair_and_restart;
  } else {
    userAction = ACTIONS.export_diagnostics;
  }

  return {
    outcome: "owner_action_required",
    blocking: userAction.kind !== "export_diagnostics",
    user_action: { ...userAction },
    reason_code: reasonCode,
    package_mutated: false,
    host_restarted: false,
  };
}

export function serializeHostLifecycleDiagnosticSummary({
  operation,
  recoveryPlan,
  currentVersion,
} = {}) {
  return {
    schema: "oysterun.host_lifecycle_diagnostic.v1",
    generated_at: new Date().toISOString(),
    current_version: normalizeString(currentVersion),
    operation: operation?.operation_id
      ? {
          operation_id: operation.operation_id,
          requested_action: normalizeString(
            operation.requested_action || operation.transaction_kind
          ),
          status: normalizeString(operation.status),
          requested_version: normalizeString(operation.target_version),
          current_version: normalizeString(operation.current_version),
          recovery_boundary: normalizeString(
            recoveryPlan?.reason_code || operation.recovery_boundary
          ),
          original_error_recorded: Boolean(operation.error),
          original_error_redacted: operation.error_redacted === true,
        }
      : null,
    next_safe_action: normalizeString(recoveryPlan?.user_action?.kind),
    package_mutated: false,
    host_restarted: false,
    credentials_changed: false,
    sessions_replayed: false,
    secret_fields_redacted: true,
  };
}

// P772: a refusal that blocks another update, Host restart or reinstall names
// the supported way out of the retained operation (Host Preferences or the
// exact terminal command), never only that something is in the way.
const RECOVERY_EXITS = Object.freeze({
  complete_update_and_restart: "Finish it with Update & Restart in Host Preferences, or run: oysterun service:complete-update",
  repair_and_restart: "Retry it with Update & Restart in Host Preferences, or run: oysterun service:repair",
  restore_and_restart: "Go back to the previous version with the button in Host Preferences, or run: oysterun service:restore",
  restart_only: "Finish the unfinished Host restart with: oysterun service:restart",
});

export function lifecycleRecoveryExitText(operation) {
  if (operation?.status === "restart_recovery_required") return RECOVERY_EXITS.restart_only;
  return RECOVERY_EXITS[normalizeString(operation?.next_safe_action)] ||
    "Oysterun cannot prove a safe automatic recovery for it. Give the recovery prompt to a coding agent on the Host " +
    "computer to find the cause (the Host keeps running); the diagnostic summary is in Host Preferences.";
}
