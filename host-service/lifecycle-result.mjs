// P450: the one plain-language result of the latest update, Beta install or
// Host restart. Host Preferences shows it in the progress overlay, the Sessions
// page shows it after sign-in, and other signed-in places (P437) show the same
// notice. It is a projection of the durable operation and its continuity
// receipt; it never decides or changes lifecycle state.

import { buildLifecycleRecoveryPrompt } from "./lifecycle-recovery-prompt.mjs";

export const LIFECYCLE_RESULT_SCHEMA = "oysterun.lifecycle_result.v1";

// P785 (Owner 2026-12-08 A; 2026-12-12 Q1 A): the result notice shows a button only when the person has to do
// something. `notice_action` is decided here from the recorded result, never guessed by the page:
//   null                                   rows 1, 2, 3b, 6 (success, success with a problem, a passing problem)
//   { kind: "copy_recovery_prompt", ... }  rows 3a and 5 (a lasting cause; the automatic return failed, P436)
//   { kind: "open_update_section", ... }   row 4 (the next step is in Host Preferences > Update)
export const OPEN_UPDATE_SECTION_LABEL = "Open Update in Host Preferences";
export const COPY_RECOVERY_PROMPT_LABEL = "Copy recovery prompt";
const OPEN_UPDATE_SECTION = Object.freeze({ kind: "open_update_section", label: OPEN_UPDATE_SECTION_LABEL });
const copyRecoveryPrompt = (recoveryPrompt) =>
  ({ kind: "copy_recovery_prompt", label: COPY_RECOVERY_PROMPT_LABEL, recovery_prompt: recoveryPrompt });

// Row 3a: the Host put everything back, but trying again fails the same way until the cause on this machine is
// fixed (disk, memory, Node.js, settings, a deleted Session folder, the service setting). Any other recorded cause
// (network, npm briefly unreachable, another Host action at the same time, a time limit) is row 3b: no button.
const LASTING_FAILURE_CHECKS = new Set([
  "disk_preflight_failed",
  "memory_preflight_failed",
  "native_abi_mismatch",
  "node_identity",
  "config_compatibility_failed",
  "service_definition",
  "agent_folder_missing",
]);
const LASTING_FAILURE_STATUSES = new Set(["runtime_identity_failed", "npm_identity_failed"]);

const STEP_LABELS = Object.freeze({
  update: Object.freeze([
    "Checking and preparing",
    "Saving Session restore state",
    "Installing the new version",
    "Verifying the new version",
    "Restart countdown",
    "Restarting and reconnecting",
  ]),
  restart: Object.freeze([
    "Saving Session restore state",
    "Restart countdown",
    "Restarting and reconnecting",
  ]),
});

// Why a step stopped, when the recorded failure has no clearer reason.
const UPDATE_STEP_REASONS = Object.freeze([
  "the Host check before updating did not pass",
  "Oysterun could not save which Sessions to restore",
  "the new version could not be downloaded or installed",
  "the new version did not pass its check",
  "the restart could not be prepared",
  "{target} did not start correctly after the restart",
]);
const RESTART_STEP_REASONS = Object.freeze([
  "Oysterun could not save which Sessions to restore",
  "the restart could not be prepared",
  "the Host did not come back correctly after the restart",
]);

// Recorded failure checks that have a clearer reason than the step default.
const CHECK_REASONS = Object.freeze({
  memory_preflight_failed: "this machine does not have enough free memory to install the new version",
  staging_install_failed: "the new version could not be downloaded or installed",
  native_abi_mismatch: "the new version does not match this Host's Node.js",
  runtime_validation_failed: "the new version did not pass its check",
  config_compatibility_failed: "the new version cannot use this Host's settings",
  activation_failed: "the new version could not be activated",
  disk_preflight_failed: "there is not enough free disk space",
  fresh_roster_complete: "a Session has no complete provider resume history, so Oysterun could not save it before restarting",
  fresh_snapshot_roster: "the open Sessions changed while Oysterun was saving them",
  fresh_roster_not_ready: "a Session provider was still starting",
  roster_reserved: "another Host action is still finishing",
  update_runner_spawn_failed: "the background update program could not start",
  restart_runner_spawn_failed: "the background restart program could not start",
  runner_lease_expired: "the background program stopped before it finished",
  runner_exited_before_start: "the background program stopped before it started",
  sole_listener: "two programs are answering on the Host port, so Oysterun cannot tell which one is the Host",
  ambiguous_listener: "two programs are answering on the Host port, so Oysterun cannot tell which one is the Host",
  target_process_identity: "Oysterun could not confirm which program is the Host",
  package_version: "the running Host version is not the expected one",
  node_identity: "the Host's Node.js changed",
  service_definition: "the Host's background service setting changed",
  service_stop_unproven: "Oysterun could not confirm the Host service stopped",
  operation_binding: "the record of this operation could not be read",
  transition_history: "the record of this operation could not be read",
  regular_file: "the record of this operation could not be read",
  unexpected_live_session: "a new Session was started on the new version",
  restore_incomplete: "some Sessions did not come back",
  session_missing: "some Sessions did not come back",
  runtime_not_ready: "some Sessions did not become ready",
  roster_changed: "some Sessions did not come back",
  route_identity: "the connection check through the Host's web address did not pass",
  authenticated_path: "the connection check through the Host's web address did not pass",
  http_status: "the Host did not answer",
  interrupted_restart: "the restart was interrupted",
});

const SESSION_RETURN_CHECKS = new Set(["roster_changed", "session_missing", "runtime_not_ready", "restore_incomplete"]);

const SESSION_REASONS = Object.freeze({
  provider_runtime_exited: "the provider could not resume this Session",
  provider_runtime_restore_failed: "the provider could not resume this Session",
  provider_runtime_resume_start_failed: "the provider could not resume this Session",
  provider_sign_in_required: "the provider needs you to sign in again",
  agent_folder_missing: "its folder no longer exists",
  missing_agent_folder: "its folder is not recorded",
  provider_resume_metadata_missing: "it has no saved conversation to resume",
  provider_resume_unsupported: "its provider cannot resume Sessions",
  provider_adapter_unavailable: "its provider is not available on this Host",
  runtime_capability_grant_failed: "Oysterun could not give it its Host access",
  changed_since_snapshot: "it changed after the restart began, so Oysterun did not restore it again",
  did_not_become_ready: "it did not become ready in time",
  restore_timeout: "it did not become ready in time",
});

// P591 (Owner Q1 A): Sessions the restart did not start again. They are not "tried once more"; each line says why.
const NOT_RETRIED = Object.freeze({
  agent_folder_missing: (name) => `Oysterun could not reconnect ${name} because its folder no longer exists.`,
  exited_after_restore: (name, stop) =>
    `${name} came back after the restart and stopped later, so Oysterun did not start it again. Reason: ${stop}.`,
  not_desired_open: (name) => `${name} was stopped, so Oysterun did not start it again.`,
  desired_open_unavailable: (name) =>
    `Oysterun could not read which Sessions to keep open, so it did not start ${name} again.`,
});

// P591 (Owner OOM option 2): the readable stop reason of a Session. Out of memory is stated only when the Host
// confirmed it (Linux cgroup oom_kill); otherwise it is "suspected".
export function sessionStopReasonText(code, oomConfirmed = false) {
  if (code === "provider_runtime_exited_suspected_out_of_memory") {
    return oomConfirmed === true ? "out of memory" : "suspected out of memory";
  }
  return SESSION_REASONS[code] || "its provider process ended";
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function failureCheck(failure) {
  const check = text(failure?.check) || text(failure?.code);
  return check ? check.replace(/^p233_/, "") : null;
}

function stepOf(progress, kind) {
  const labels = STEP_LABELS[kind];
  if (!progress || progress.status !== "failed" || !Number.isInteger(progress.current_step)) return null;
  const number = Math.min(Math.max(progress.current_step, 1), labels.length);
  return { number, total: labels.length, stage: progress.stage || null, label: labels[number - 1] };
}

// P659 (E3/R6, Verifier finding 4): a refusal that names the field and its fix, as the CLI prints it, is shown with
// that field and fix instead of the step's general reason.
function fieldAndFixReason(failure) {
  const recorded = text(failure?.safe_message) || text(failure?.message);
  if (!recorded) return null;
  const node = /\(field ([A-Za-z_.]+)\); fix: (.+?)(?:\n|$)/.exec(recorded);
  if (node) return `the Node.js this Host uses changed (field ${node[1]}). Fix: ${node[2].trim()}`;
  const owned = /code=owned_field_changed fields=([^\s]+)/.exec(recorded);
  if (owned) {
    return `the Host's background service setting was changed outside Oysterun (fields ${owned[1]}). Fix: run oysterun service:install`;
  }
  return null;
}

function reasonFor({ failure, step, kind, targetVersion, preferRecorded = false }) {
  const check = failureCheck(failure);
  const namedFix = fieldAndFixReason(failure);
  if (namedFix) return namedFix;
  // P454: the operation was ended by the Host's time limit.
  if (check === "lifecycle_time_limit" && Number.isInteger(failure.time_limit_minutes)) {
    return `the operation did not finish within ${failure.time_limit_minutes} minutes`;
  }
  if (check && CHECK_REASONS[check]) return CHECK_REASONS[check];
  // P450 pre-check rejection: preserve the Host-authored explanation for the
  // terminal check that never reached continuity. Every established update
  // step keeps its confirmed copy ahead of raw installer/runtime messages.
  // P772: a deleted Session folder is named the same way for Restart Host and Update & Restart.
  if (preferRecorded || check === "stale_target" || check === "agent_folder_missing") {
    const recorded = text(failure?.safe_message) || text(failure?.message);
    if (recorded) return recorded;
  }
  if (step) {
    const defaults = kind === "restart" ? RESTART_STEP_REASONS : UPDATE_STEP_REASONS;
    return defaults[step.number - 1].replace("{target}", targetVersion || "The new version");
  }
  return text(failure?.safe_message) || text(failure?.message) || null;
}

export function isLastingLifecycleFailure({ failure, status = null }) {
  return LASTING_FAILURE_STATUSES.has(status) || LASTING_FAILURE_CHECKS.has(failureCheck(failure)) ||
    fieldAndFixReason(failure) !== null;
}

function sentence(value) {
  if (!value) return null;
  const trimmed = value.trim();
  const first = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(first) ? first : `${first}.`;
}

function sessionProblems(reattach, sessionNames) {
  const rows = Array.isArray(reattach?.not_running) ? reattach.not_running : [];
  const skipped = new Set((reattach?.skipped || []).map(row => row.session_id));
  return rows.map((row) => {
    const name = text(row.session_name) || text(sessionNames?.get?.(row.session_id)) || row.session_id;
    const reason = row.reason === "exited_after_restore"
      ? sessionStopReasonText(row.stop_reason, row.stop_oom_confirmed)
      : SESSION_REASONS[row.reason] || "the provider could not resume this Session";
    return { kind: "session", session_id: row.session_id, session_name: name, reason_code: row.reason || null, reason,
      ...((row.retried === false || skipped.has(row.session_id)) ? { retried: false } : {}) };
  });
}

function connectionProblem(failedCheck) {
  const stage = text(failedCheck?.stage);
  if (stage !== "tunnel_qualification" && stage !== "route_probe") return null;
  return { kind: "connection", reason_code: failureCheck(failedCheck),
    reason: "the connection check through the Host's web address did not pass" };
}

function problemDetails(problems) {
  const sessions = problems.filter((row) => row.kind === "session");
  const lines = [];
  if (sessions.length) {
    const names = sessions.map((row) => row.session_name).join(", ");
    // P591: when a listed Session was not started again, "could not be reconnected" would imply a retry.
    const anyNotRetried = sessions.some((row) => row.retried === false || NOT_RETRIED[row.reason_code]);
    lines.push(anyNotRetried
      ? `${sessions.length === 1 ? "1 Session is" : `${sessions.length} Sessions are`} not running after the restart: ${names}.`
      : `${sessions.length === 1 ? "1 Session could" : `${sessions.length} Sessions could`} not be reconnected: ${names}.`);
    for (const row of sessions) {
      const notRetried = NOT_RETRIED[row.reason_code];
      lines.push(notRetried ? notRetried(row.session_name, row.reason)
        : row.retried === false ? `Oysterun did not start ${row.session_name} again. Reason: ${row.reason}.`
        : `Oysterun tried once more to reconnect ${row.session_name}; it is still not running. Reason: ${row.reason}.`);
    }
  }
  if (problems.some((row) => row.kind === "connection")) {
    lines.push("The connection check through the Host's web address did not pass. The Host is running; if you cannot reach it, check the Host's network.");
  }
  return lines;
}

/**
 * @param {object} input
 * @param {object|null} input.operation serialized or durable update operation
 * @param {object|null} input.receipt continuity receipt of that operation
 * @param {object|null} input.recoveryPlan buildHostLifecycleRecoveryPlan result
 * @param {string|null} input.currentVersion version of the running Host
 * @param {Map<string,string>} [input.sessionNames] Session id to name
 * @param {string|null} [input.bootAutostartNotice] P494-B: Linux start-at-boot
 *   sentence (linger command or "not supported"), shown after a completed update
 * @param {{configDir: string, stack?: string|null, port?: number|null}|null} [input.recoveryPromptOptions] P785:
 *   where the row 3a recovery prompt points; without it a lasting failure has no prompt to copy (no button)
 */
export function buildLifecycleResult({ operation, receipt = null, recoveryPlan = null, currentVersion = null, sessionNames = null,
  hostStartedAtMs = null, bootAutostartNotice = null, recoveryPromptOptions = null } = {}) {
  if (!operation?.operation_id) return null;
  const status = text(operation.status);
  const kind = operation.transaction_kind === "restart_only" ? "restart" : "update";
  const sourceVersion = text(receipt?.source?.version) || text(operation.current_version);
  const targetVersion = text(receipt?.target?.version) || text(operation.target_version);
  const runningVersion = text(currentVersion) || text(operation.final_observed_version);
  // P454: an operation ended by the time limit says so, whatever failed first.
  const timeLimit = operation.time_limit_closeout || null;
  const failure = timeLimit ? { check: "lifecycle_time_limit", time_limit_minutes: timeLimit.limit_minutes }
    : receipt?.first_failure || operation.root_failure || null;
  const step = stepOf(operation.lifecycle_progress, kind);
  const restartAttempted = operation.restart_attempted === true || receipt?.restart_attempted === true;
  const base = {
    schema: LIFECYCLE_RESULT_SCHEMA,
    operation_id: operation.operation_id,
    kind,
    channel: text(operation.channel),
    from_version: sourceVersion,
    target_version: targetVersion,
    current_version: runningVersion,
    restart_attempted: restartAttempted,
    completed_at: text(receipt?.transitions?.at(-1)?.at) || text(operation.updated_at),
    // True when this result was completed by (or after the start of) the Host
    // process that answers now, after a restart: it describes the restart the
    // reader just went through. A result left from an earlier operation is not.
    belongs_to_current_host: restartAttempted && Number.isFinite(hostStartedAtMs) &&
      Date.parse(text(receipt?.transitions?.at(-1)?.at) || operation.updated_at || "") >= hostStartedAtMs,
    failed_step: null,
    reason: null,
    problems: [],
    action: null,
  };
  const result = (fields) => ({ ...base, ...fields,
    ...(kind === "update" && bootAutostartNotice && (status === "update_complete")
      ? { details: [...fields.details, bootAutostartNotice] } : {}),
    // Shown at the top of the Sessions page after sign-in only when the Host
    // actually restarted; a failure seen in the overlay stays in the overlay.
    notice_after_sign_in: fields.notice_after_sign_in ?? restartAttempted,
    notice_action: fields.notice_action ?? null });
  // Rows 3a / 3b: the Host already put everything back and unlocked.
  const stoppedSafelyAction = (reason, failureRecord = failure) => {
    if (!isLastingLifecycleFailure({ failure: failureRecord, status }) || !recoveryPromptOptions?.configDir) return null;
    return copyRecoveryPrompt(buildLifecycleRecoveryPrompt({ ...recoveryPromptOptions, operation,
      refusal: sentence(reason), stoppedSafely: true }));
  };

  if (operation.running === true || recoveryPlan?.outcome === "automatic_recovery" ||
      recoveryPlan?.outcome === "operation_running" || recoveryPlan?.outcome === "automatic_cleanup") {
    return null;
  }
  const retention = receipt?.target_retention || null;
  if (timeLimit && (status === "update_complete" || status === "restart_complete")) {
    const reason = reasonFor({ failure, step: null, kind, targetVersion });
    return result({ outcome: "succeeded_with_problem", severity: "error", reason,
      problems: [{ kind: "check", reason_code: "lifecycle_time_limit", reason }],
      headline: kind === "restart" ? "Host restarted, with a problem" : "Update complete, with a problem",
      summary: kind === "restart" ? "The Host restarted and is running." : `Oysterun ${runningVersion} is running.`,
      details: [sentence(reason)] });
  }
  if (status === "update_complete" || status === "restart_complete") {
    const reattach = retention?.reattach;
    const sessionsRecovered = retention?.failed_check?.stage === "session_qualification" &&
      SESSION_RETURN_CHECKS.has(failureCheck(retention.failed_check)) && reattach?.status === "completed" &&
      Array.isArray(reattach.not_running) && reattach.not_running.length === 0;
    if (retention?.failed_check && !sessionsRecovered) {
      const problems = [...sessionProblems(retention.reattach, sessionNames)];
      const connection = connectionProblem(retention.failed_check);
      if (connection) problems.push(connection);
      if (!problems.length) {
        problems.push({ kind: "check", reason_code: failureCheck(retention.failed_check),
          reason: reasonFor({ failure: retention.failed_check, step: null, kind, targetVersion }) || "a later check did not pass" });
      }
      const running = kind === "restart"
        ? "The Host restarted and is running."
        : `Oysterun ${runningVersion} is running.`;
      const sessionsRestored = problems.some((row) => row.kind === "session") ? " Your other Sessions were restored." : "";
      return result({ outcome: "succeeded_with_problem", severity: "error",
        headline: kind === "restart" ? "Host restarted, with a problem" : "Update complete, with a problem",
        summary: `${running}${sessionsRestored}`,
        details: problems.every((row) => row.kind === "check")
          ? problems.map((row) => sentence(row.reason)) : problemDetails(problems),
        problems });
    }
    return result({ outcome: "succeeded", severity: "success",
      headline: kind === "restart" ? "Host restarted" : "Update complete",
      summary: kind === "restart" ? `The Host restarted and is running Oysterun ${runningVersion}.` : `Oysterun ${runningVersion} is running.`,
      details: ["Your Sessions were restored."] });
  }
  if (status === "rolled_back") {
    const reason = reasonFor({ failure, step, kind, targetVersion });
    const stepLine = step ? `Stopped at step ${step.number} of ${step.total}: ${reason}.` : sentence(reason);
    // P450 (Owner Q2 A after the automatic return): the previous version is
    // back, but a Session did not come back after the one re-attach.
    const returnProblems = receipt?.rollback_problem ? sessionProblems(receipt.rollback_problem.reattach, sessionNames) : [];
    if (receipt?.rollback_problem) {
      const problems = returnProblems.length ? returnProblems : [{ kind: "check",
        reason_code: failureCheck(receipt.rollback_problem.failed_check), reason: "a Session check did not pass" }];
      return result({ outcome: "rolled_back", severity: "error", failed_step: step, reason, problems,
        notice_action: stoppedSafelyAction(reason),
        headline: `Update did not succeed. Oysterun went back to ${sourceVersion}.`,
        summary: `Oysterun went back to ${sourceVersion}.${returnProblems.length ? " Your other Sessions were restored." : ""}`,
        details: [stepLine, ...(returnProblems.length ? problemDetails(returnProblems) : [sentence(problems[0].reason)]),
          "The Host is ready to use."].filter(Boolean) });
    }
    return result({ outcome: "rolled_back", severity: "error", failed_step: step, reason,
      notice_action: stoppedSafelyAction(reason),
      headline: restartAttempted ? `Update did not succeed. Oysterun went back to ${sourceVersion}.` : "Update did not succeed",
      // P659: a time-limit close that could not prove the service definition
      // unchanged does not claim that nothing changed.
      summary: restartAttempted ? `Oysterun went back to ${sourceVersion}.`
        : operation.time_limit_closeout?.service_definition_unproven === true ? `Oysterun ${sourceVersion} is still running.`
          : `Nothing was changed. Oysterun ${sourceVersion} is still running.`,
      // P454: an operation ended by the time limit cannot prove its Sessions came back.
      details: [stepLine, !restartAttempted ? "You can try Update & Restart again."
        : timeLimit ? "The Host is ready to use." : "Your Sessions were restored. The Host is ready to use."].filter(Boolean) });
  }
  // P450 timeline B: a terminal rejection before continuity or restart did
  // not change the package or Sessions. Several pre-checks use distinct
  // terminal status codes, but they share the same confirmed result copy.
  const unchangedBeforeRestart = restartAttempted === false && !operation.continuity_path &&
    !operation.next_safe_action && [
      "runtime_identity_failed", "npm_identity_failed", "update_check_failed",
    ].includes(status);
  if (kind === "update" && unchangedBeforeRestart) {
    const reason = reasonFor({ failure, step, kind, targetVersion,
      preferRecorded: status === "update_check_failed" });
    const version = runningVersion || sourceVersion;
    return result({ outcome: "rolled_back", severity: "error", failed_step: step, reason,
      notice_after_sign_in: false, notice_action: stoppedSafelyAction(reason),
      headline: "Update did not succeed",
      summary: `Nothing was changed. Oysterun ${version} is still running.`,
      details: [
        step ? `Stopped at step ${step.number} of ${step.total}: ${sentence(reason)}` : sentence(reason),
        "You can try Update & Restart again.",
      ].filter(Boolean) });
  }
  if (status === "restart_rejected") {
    const reason = reasonFor({ failure, step, kind, targetVersion });
    return result({ outcome: "not_started", severity: "error", failed_step: step, reason, notice_after_sign_in: false,
      notice_action: stoppedSafelyAction(reason),
      headline: "Host restart did not start",
      summary: "Nothing was changed. The Host is still running and ready to use.",
      details: [step ? `Stopped at step ${step.number} of ${step.total}: ${step.label}.` : null, reason ? `Reason: ${sentence(reason)}` : null].filter(Boolean) });
  }
  const action = recoveryPlan?.user_action || null;
  if (kind === "update" && action?.kind === "restore_and_restart" && action.web_action === "copy_recovery_prompt") {
    return result({ outcome: "needs_action", severity: "error", failed_step: step, notice_after_sign_in: true,
      reason: "the previous version could not open the chat database",
      headline: `Update did not succeed, and Oysterun could not go back to ${sourceVersion} automatically.`,
      summary: `Oysterun ${runningVersion} is running again. Your Sessions are kept.`,
      details: [
        `${step ? `Stopped at step ${step.number} of ${step.total}: ` : ""}${sentence(reasonFor({ failure, step, kind, targetVersion }) || "the update did not finish")} Going back stopped because ${sourceVersion} could not open the chat database, so Oysterun started ${runningVersion} again.`,
        "Press Copy recovery prompt and follow its steps in a terminal on the Host computer.",
      ],
      action: { kind: "copy_recovery_prompt", label: "Copy recovery prompt", recovery_prompt: action.recovery_prompt },
      notice_action: copyRecoveryPrompt(action.recovery_prompt) });
  }
  if (kind === "update" && action?.kind === "restore_and_restart") {
    const reason = reasonFor({ failure, step, kind, targetVersion });
    return result({ outcome: "needs_action", severity: "error", failed_step: step, reason, notice_after_sign_in: true,
      headline: `Update did not succeed, and Oysterun could not go back to ${sourceVersion} automatically.`,
      summary: `Your Sessions and ${sourceVersion} are kept.`,
      details: [
        action.new_sessions?.length
          ? `Sessions were started on ${targetVersion} after the update, so Oysterun did not go back to ${sourceVersion} by itself.`
          : `${step ? `Stopped at step ${step.number} of ${step.total}: ` : ""}${targetVersion} did not start, and the automatic return to ${sourceVersion} did not finish.`,
        `Your Sessions and ${sourceVersion} are kept. Press ${action.label} in the Update section to try again.`,
      ],
      action: { kind: action.kind, label: action.label, title: action.title, confirmation: action.confirmation,
        target_version: action.target_version || sourceVersion, new_sessions: action.new_sessions || [] },
      notice_action: OPEN_UPDATE_SECTION });
  }
  if (status === "update_recovery_required" || status === "restart_recovery_required" || status === "rollback_failed" ||
      action?.kind === "export_diagnostics") {
    const reason = reasonFor({ failure: receipt?.latest_failure || failure, step: null, kind, targetVersion });
    return result({ outcome: "needs_manual_check", severity: "error", reason, notice_after_sign_in: true,
      headline: kind === "restart" ? "Host restart needs a manual check." : "Update needs a manual check.",
      summary: "Oysterun did not change anything automatically.",
      details: [
        `${reason ? `${sentence(reason)} ` : ""}Oysterun did not change anything automatically.`,
        action?.recovery_prompt
          ? "Press Copy recovery prompt and give it to a coding agent on the Host computer to find the cause, or download the diagnostic summary below."
          : "Download the diagnostic summary below and check the Host computer.",
      ],
      action: action?.kind === "export_diagnostics" ? { kind: "export_diagnostics", label: action.label,
        ...(action.recovery_prompt ? { recovery_prompt: action.recovery_prompt } : {}) } : null,
      // Row 5 with its prompt; otherwise the diagnostic summary is in the Update section (row 4).
      notice_action: action?.recovery_prompt ? copyRecoveryPrompt(action.recovery_prompt) : OPEN_UPDATE_SECTION });
  }
  if (status === "version_mismatch") {
    return result({ outcome: "needs_manual_check", severity: "error", reason: "the running version is not the requested one",
      headline: "Update did not finish as expected",
      summary: `Oysterun ${runningVersion} is running instead of ${targetVersion}.`,
      details: [`Oysterun ${runningVersion} is running instead of ${targetVersion}. Check for updates and try again.`],
      notice_action: OPEN_UPDATE_SECTION });
  }
  return null;
}
