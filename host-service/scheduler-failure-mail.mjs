import { AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY } from "./scheduler-direct-provider-runner.mjs";
import { ERROR_CODE_MESSAGES } from "./user-error-translation.mjs";

const REASON_MAX_LENGTH = 160;
const GENERIC_RUN_FAILURES = new Set([
  "scheduler_direct_provider_run_failed",
  "scheduler_acp_transient_run_failed",
]);

// P821 H39 (Owner Q3 = A): Exact whitelist of known internal diagnostic error codes
// exempt from the generic 32+ character opaque-token redaction rule.
// Credential contexts (Authorization, token=, URL userinfo, key prefixes) ALWAYS take
// priority over this whitelist, and arbitrary snake_case strings are NEVER exempted by shape.
export const SCHEDULER_FAILURE_ALLOWED_CODES = new Set([
  ...Object.keys(ERROR_CODE_MESSAGES),
  "scheduler_acp_transient_dispatcher_unavailable",
  "scheduler_acp_transient_run_failed",
  "scheduler_command_demoted",
  "scheduler_direct_provider_run_failed",
  "scheduler_direct_provider_runner_unavailable",
  "scheduler_dispatcher_state_missing",
  "scheduler_local_command_forbidden",
  "scheduler_loop_stop_demoted",
  "scheduler_message_identity_injection_forbidden",
  "scheduler_mutation_audit_persistence_failed",
  "scheduler_provider_cleanup_failed",
  "scheduler_provider_duplicate_ready",
  "scheduler_provider_early_exit",
  "scheduler_provider_interaction_required",
  "scheduler_provider_not_installed",
  "scheduler_provider_prompt_dispatch_failed",
  "scheduler_provider_prompt_failed",
  "scheduler_provider_run_cancelled",
  "scheduler_provider_run_timed_out",
  "scheduler_provider_runtime_error",
  "scheduler_provider_startup_failed",
  "scheduler_requires_copied_setup_snapshot",
  "scheduler_run_failed",
  "scheduler_run_timeout_invalid",
  "scheduler_run_timeout_out_of_range",
  "scheduler_run_timeout_unlimited_forbidden",
  "scheduler_running_session_target_forbidden",
  "scheduler_send_operation_identity_incomplete",
  "scheduler_session_setup_provider_invalid",
  "scheduler_session_setup_provider_mismatch",
  "scheduler_session_setup_provider_unsupported",
  "scheduler_setup_snapshot_invalid",
  "scheduler_setup_snapshot_provider_permission_field_mismatch",
  "scheduler_setup_snapshot_provider_unsupported",
  "scheduler_setup_snapshot_reasoning_effort_invalid",
  "scheduler_target_required_field_missing",
  "scheduler_tick_already_in_flight",
  "scheduler_validation_error",
  "scheduler_validation_failed",
]);

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatSchedulerRunDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return null;
  if (value % 3600 === 0) return `${value / 3600} h`;
  if (value % 60 === 0) return `${value / 60} min`;
  return `${value} s`;
}

// Paths, URL credentials, Authorization headers, key-like strings and long opaque/Base64 tokens
// never reach the Mail. Secret rules MUST run strictly before `/` path redaction so slashes
// inside Base64 tokens cannot be shredded before opaque-token detection.
export function redactSchedulerFailureReason(reason) {
  const redacted = String(reason || "")
    .replace(/\s+/g, " ")
    // 1. URL embedded credentials (scheme://user:pass@ or scheme://token@)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1[redacted]@")
    // 2. Authorization: Bearer/Basic <value> (consumes scheme + full credential including quoted or short values)
    .replace(
      /\b(authorization)\b\s*[:=]\s*(?:(bearer|basic)\s+)?(?:"[^"]*"|'[^']*'|\S+)/gi,
      (_, header, scheme) => (scheme ? `${header}: ${scheme} [redacted]` : `${header} [redacted]`)
    )
    // 3. Explicit credential contexts (including quoted values with spaces; wins over code whitelist)
    .replace(
      /\b(bearer|token|api[\s_-]?key|password|secret)\b\s*[:=]?\s*(?:"[^"]*"|'[^']*'|\S+)/gi,
      "$1 [redacted]"
    )
    // 4. Known secret key prefixes (sk- keeps 8+ chars; underscore/hyphen prefixes covered too)
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\b(?:sk|rk|pk)_[A-Za-z0-9_-]{3,}/g, "[redacted]")
    .replace(/\b(?:github_pat|gh[pousr])_[A-Za-z0-9_-]{3,}/g, "[redacted]")
    .replace(/\bglpat[-_][A-Za-z0-9_-]{3,}/g, "[redacted]")
    .replace(/\bxox[a-z][-_][A-Za-z0-9_-]{3,}/gi, "[redacted]")
    // 5. 32+ char opaque / Base64 tokens (including trailing '=' padding and internal '/')
    //    BEFORE path redaction, exempting ONLY exact whitelisted diagnostic codes (Q3 = A).
    .replace(/(^|[^\w+/_=-])([A-Za-z0-9+/_=-]{32,})(?=$|[^\w+/_=-])/g, (full, prefix, token) => {
      if (SCHEDULER_FAILURE_ALLOWED_CODES.has(token)) return full;
      if (token.startsWith("/")) return full;
      return `${prefix}[redacted]`;
    })
    // 6. Local filesystem paths (Unix & Windows)
    .replace(/(?:~|\.{1,2})?\/(?:[^\s/:"'`]+\/)+[^\s:"'`]*/g, "[path]")
    .replace(/[A-Za-z]:\\(?:[^\s\\]+\\)*[^\s\\]*/g, "[path]")
    .trim();
  const characters = [...redacted];
  return characters.length > REASON_MAX_LENGTH
    ? `${characters.slice(0, REASON_MAX_LENGTH - 1).join("")}…`
    : redacted;
}

export function describeSchedulerRunFailure({ timedOut, reason, runTimeoutSeconds, missingProvider, providerError, authenticationRequired }) {
  if (missingProvider) return `The run needs ${missingProvider} installed on this Host or another provider selected in the schedule.`;
  if (timedOut) {
    const duration = formatSchedulerRunDuration(runTimeoutSeconds);
    return duration ? `The run reached its ${duration} time limit.` : "The run reached its time limit.";
  }
  // A log summary may include ordinary provider replies and successful steps.
  // Only the runner's failure signal or a complete, known diagnostic establishes a cause.
  if (providerError === AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY || reason === AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY) {
    return AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY;
  }
  const diagnostic = String(providerError || "").trim();
  if (authenticationRequired || /^HTTP 401(?: Unauthorized)?$/i.test(diagnostic)) {
    return "The AI could not sign in. Check the provider login on this Host.";
  }
  if (/^HTTP 429(?: Too Many Requests)?$/i.test(diagnostic)) {
    return "The provider rejected the run because it was receiving too many requests.";
  }
  if (/^HTTP (?:502(?: Bad Gateway)?|503(?: Service Unavailable)?|504(?: Gateway Timeout)?|529(?: Overloaded)?)$/i.test(diagnostic)) {
    return "The provider could not complete the run because it was temporarily unavailable.";
  }
  if (!reason || GENERIC_RUN_FAILURES.has(reason)) {
    return "The AI run failed without reporting a reason.";
  }
  return "The AI stopped before finishing. It is unclear whether the problem is temporary.";
}

function formatHostTime(iso, timezone) {
  if (!iso) return "None";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "None";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone || undefined,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function buildSchedulerFailureMail({
  schedule,
  run,
  timedOut,
  reason,
  providerError,
  provider,
  model,
  nextRunAt,
  missingProvider,
}) {
  // Before schedules had titles, the first nonempty prompt line supplied the display name.
  const title = schedule.title?.trim()
    || schedule.input_text?.split(/\r?\n/).find(line => line.trim())?.trim()
    || "Untitled schedule";
  const timezone = schedule.metadata?.timezone || null;
  const explanation = describeSchedulerRunFailure({
    timedOut,
    reason,
    providerError,
    authenticationRequired: run.metadata?.provider_authentication_required === true,
    missingProvider,
    runTimeoutSeconds: schedule.run_timeout_seconds,
  });
  const ai = [provider, model].filter(Boolean).join(" / ") || "Default";
  const zone = timezone ? ` (${timezone})` : "";
  const next = nextRunAt
    ? `The next run is scheduled for ${formatHostTime(nextRunAt, timezone)}${zone}.`
    : "No further run is scheduled.";
  const summary = `${explanation} ${next}`;
  let technicalReason = missingProvider ? "scheduler_provider_not_installed" : reason;
  if (explanation === AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY) {
    technicalReason = String(reason || "").replaceAll(explanation, "").trim();
    const { provider_command: command, provider_exit_code: exitCode } = run.metadata || {};
    if (!technicalReason && command && Number.isInteger(exitCode)) {
      technicalReason = `${command} exited with code ${exitCode}`;
    }
  }
  const detail = redactSchedulerFailureReason(technicalReason);
  const link = `/app/scheduler?schedule_id=${encodeURIComponent(schedule.id)}&view=runs`;
  const rows = [
    ["Schedule", title],
    [`Scheduled time${zone}`, formatHostTime(run.scheduled_for, timezone)],
    [`Ended${zone}`, formatHostTime(run.completed_at, timezone)],
    ["AI", ai],
  ];
  const bodyHtml = [
    `<p>${escapeHtml(summary)}</p>`,
    "<table>",
    ...rows.map(
      ([label, value]) =>
        `<tr><th align="left">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`
    ),
    "</table>",
    ...(detail && detail !== explanation ? [`<p>Technical detail: <code>${escapeHtml(detail)}</code></p>`] : []),
    `<p><a href="${escapeHtml(link)}">Open this schedule's runs</a></p>`,
  ].join("\n");
  return {
    title: `[FAIL] ${title}`,
    summary,
    bodyFormat: "html",
    bodyHtml,
    sourceType: "scheduler",
    sourceRef: schedule.id,
    agentId: schedule.agent_id,
    scheduleId: schedule.id,
    scheduleRunId: run.id,
    severity: "error",
    tags: ["scheduler", timedOut ? "run_timed_out" : "run_failed"],
    metadata: {
      failure_kind: timedOut ? "timed_out" : "failed",
      provider: provider || null,
    },
    idempotencyKey: `scheduler_run_failed:${run.id}`,
  };
}
