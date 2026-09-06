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
    "Complete update and restart",
    "Update is ready",
    "Oysterun can finish the prepared update. Your Sessions and settings will be kept.",
    "Finish the prepared update and restart Host once. Active work will not be replayed."
  ),
  repair_and_restart: action(
    "repair_and_restart",
    "Repair and restart",
    "Update did not finish",
    "Oysterun can repair the installation using the Host's existing Node.js. Your Sessions and settings will be kept.",
    "Reinstall the requested Oysterun version with the Host's Node.js, validate it, and restart Host once. Active work will not be replayed."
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
  runnerAlive = false,
  supersededEvaluation = null,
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
    preparationReceipt?.expected_version === operation.target_version
  ) {
    userAction = ACTIONS.complete_update_and_restart;
    reasonCode = "prepared_update_awaiting_restart";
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
