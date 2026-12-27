import { normalizeScheduleWindow, validateScheduleWindow, nextScheduleRunInWindow, scheduleWindowAllowsRun } from './scheduler-time-window.mjs';
import {
  normalizeSchedulerTitle,
  resolveSchedulerDisplayTitle,
} from "./scheduler-title.mjs";
import { buildSchedulerFailureMail } from "./scheduler-failure-mail.mjs";
import { createHash } from "crypto";
import { SchedulerStore } from "./scheduler-store.mjs";
import { ensureHostOysterunCliLauncher } from "./oysterun-cli-launcher.mjs";
import {
  PORTABLE_SCHEDULER_RUNTIME_STATE_OWNER,
  PORTABLE_SCHEDULER_STORAGE_OWNER,
  PortableSchedulerDefinitionStore,
} from "./portable-scheduler-definitions.mjs";
import {
  computeNextScheduleRunAt,
  formatScheduleRuleTitle,
  getHostSystemTimezone,
  assertRequestedTimezoneIsHost,
  normalizeScheduleRule,
  serializeScheduleRuleForSummary,
} from "./scheduler-rule-model.mjs";
import { DEFAULT_HOST_APP_USER_ID } from "./mail-store.mjs";
import { HOST_PRODUCT_CAPABILITY_SCOPES } from "./runtime-capability-catalog.mjs";
import {
  SESSION_LOOP_DEFINITION_STORAGE_OWNER,
  SESSION_LOOP_DUE_DISPATCH_PATH,
  SESSION_LOOP_RUNTIME_OWNER,
  SessionLoopDefinitionService,
  SessionLoopLifecycleStore,
} from "./session-loop-definitions.mjs";
import {
  recordHostTelemetryFeature,
  recordHostTelemetryRunOutcome,
} from "./host-telemetry.mjs";
import { resolveSchedulerRunTimeout } from "./scheduler-run-timeout-policy.mjs";

const SCHEDULER_LOOP_ACTIVE_REASON =
  "P12.2 in-session loop CLI dispatch is enabled";
const SCHEDULER_LOOP_GUI_PAUSED_REASON =
  "P12.3 in-session loop GUI row is disabled";
const SCHEDULER_BUSY_RECHECK_MS = 5000;
const LOOP_SCHEDULE_KIND = "loop_interval";
const HOST_SCHEDULE_KIND = "host_schedule";
const LOOP_SCHEDULER_USER_ID = "oysterun-scheduler";
const LOOP_SCHEDULER_NICKNAME = "Oysterun Loop";
const HOST_SCHEDULER_NICKNAME = "Oysterun Scheduler";
const HOST_SCHEDULE_ACTIVE_REASON =
  "P12.4 Host scheduler model runner is enabled";
const HOST_SCHEDULE_UI_PAUSED_REASON =
  "P12.5 Host scheduler UI row is disabled";
export const DEMOTED_LOOP_STOP_COMMAND_ERROR =
  "Legacy /stoploop is no longer a Loop command. Open Loop to enable, disable, or delete rows.";

const TELEMETRY_RUN_DEDUP_MAX_SIZE = 10_000;
const recordedHostScheduleRunIds = new Set();
const recordedSchedulerTestRunIds = new Set();
const recordedLoopRunAttemptKeys = new Set();

function rememberTelemetryDedupKey(set, key) {
  if (!key || set.has(key)) return false;
  if (set.size >= TELEMETRY_RUN_DEDUP_MAX_SIZE) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(key);
  return true;
}

// M5 single-source service-layer run telemetry: 3 groups x 3 keys, deduplicated per
// run_id (host_schedule & scheduler_test) or (occurrence_id, attempt) (loop).
// Background runs never increment feature_usage.scheduler; only dispatched manual test-runs do.
function recordHostScheduleRunTelemetry(runId, status) {
  const outcome =
    status === "dispatched"
      ? "success"
      : status === "failed" || status === "timed_out"
      ? "failed"
      : null;
  if (!outcome) return false;
  if (!rememberTelemetryDedupKey(recordedHostScheduleRunIds, normalizeOptionalString(runId))) {
    return false;
  }
  return recordHostTelemetryRunOutcome("host_schedule", outcome);
}

function recordLoopRunTelemetry(occurrenceId, attempt, status) {
  const outcome =
    status === "dispatched"
      ? "success"
      : status === "failed" || status === "timed_out"
      ? "failed"
      : null;
  if (!outcome) return false;
  const occ = normalizeOptionalString(occurrenceId);
  const att = Number.isInteger(attempt) && attempt > 0 ? attempt : 1;
  if (!rememberTelemetryDedupKey(recordedLoopRunAttemptKeys, occ ? `${occ}#${att}` : null)) {
    return false;
  }
  return recordHostTelemetryRunOutcome("loop", outcome);
}

function recordSchedulerTestRunTelemetry(runId, status) {
  const outcome =
    status === "test_run_dispatched" || status === "dispatched"
      ? "success"
      : status === "test_run_failed" ||
        status === "test_run_timed_out" ||
        status === "failed" ||
        status === "timed_out"
      ? "failed"
      : null;
  if (!outcome) return false;
  if (!rememberTelemetryDedupKey(recordedSchedulerTestRunIds, normalizeOptionalString(runId))) {
    return false;
  }
  const recorded = recordHostTelemetryRunOutcome("scheduler_test", outcome);
  if (outcome === "success") {
    recordHostTelemetryFeature("scheduler");
  }
  return recorded;
}

function normalizeRequiredString(value, fieldName) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function normalizeOptionalString(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return String(value).trim() || null;
  return value.trim() || null;
}

function providerDisplayName(providerId) {
  if (providerId === "claude") return "Claude";
  if (providerId === "codex") return "Codex";
  if (providerId === "xai") return "Grok";
  if (providerId === "agy") return "Antigravity";
  if (providerId === "opencode") return "OpenCode";
  return providerId || "Provider";
}

// P612: a Test run records its run but keeps the schedule's own state; without a status the
// runtime row would read as active again, and an ended once schedule would run once more.
function testRunKeptRuntimeStatus(schedule) {
  return ["stopped", "failed"].includes(schedule?.status) ? schedule.status : null;
}

function hostScheduleDisplayName(schedule) {
  return formatScheduleRuleTitle(getScheduleRuleFromMetadata(schedule));
}

function hashText(value) {
  return createHash("sha256")
    .update(String(value || ""))
    .digest("hex");
}

function nowIso(clock = () => new Date()) {
  const value = clock();
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function latestIsoTimestamp(first, second) {
  const firstMs = Date.parse(first || "");
  const secondMs = Date.parse(second || "");
  if (Number.isFinite(firstMs) && Number.isFinite(secondMs)) {
    return secondMs >= firstMs
      ? new Date(secondMs).toISOString()
      : new Date(firstMs).toISOString();
  }
  if (Number.isFinite(secondMs)) return new Date(secondMs).toISOString();
  if (Number.isFinite(firstMs)) return new Date(firstMs).toISOString();
  return normalizeRequiredString(first || second, "timestamp");
}

function addMilliseconds(isoTimestamp, milliseconds) {
  const time = Date.parse(isoTimestamp);
  if (!Number.isFinite(time)) {
    throw new Error(`Invalid ISO timestamp: ${isoTimestamp}`);
  }
  return new Date(time + milliseconds).toISOString();
}

function normalizeOptionalIsoTimestamp(value, fieldName) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${fieldName} must be an ISO timestamp when provided`);
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time)) {
    throw new Error(`${fieldName} must be an ISO timestamp`);
  }
  return new Date(time).toISOString();
}

function isObjectRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildHostScheduleMessageId(schedule, triggeredAt) {
  const digest = hashText(`host_schedule:${schedule.id}:${triggeredAt}`).slice(
    0,
    32
  );
  return `scheduler_host_${digest}`;
}

function normalizeDispatcherState(value) {
  if (!value || typeof value !== "object") {
    return {
      available: false,
      busy: true,
      reason: "scheduler_dispatcher_state_missing",
    };
  }
  return {
    available: value.available === true,
    busy: value.busy === true,
    reason:
      typeof value.reason === "string" && value.reason.trim()
        ? value.reason.trim()
        : null,
  };
}

function normalizeHostSchedulePrompt(value) {
  return normalizeRequiredString(value, "schedule prompt").replace(/\s+/g, " ");
}

function normalizeOptionalStringArray(value, fieldName) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    throw new Error(`${fieldName} must be an array when provided`);
  }
  return value.map((entry) => normalizeRequiredString(entry, fieldName));
}

function normalizeSessionSetupPayload(value) {
  if (value === null || value === undefined) return null;
  if (!isObjectRecord(value)) {
    throw new Error("session setup payload must be an object when provided");
  }
  const payload = {};
  for (const key of [
    "provider",
    "session_name",
    "interface_type",
    "model",
    "reasoning_effort",
    "permission_mode",
    "approval_policy",
    "agent_folder",
    "cwd",
    "web_access",
    "notifications_enabled",
  ]) {
    const normalized = normalizeOptionalString(value[key]);
    if (normalized) payload[key] = normalized;
  }
  for (const key of [
    "allow_dangerously_skip_permissions",
    "dangerous_mode",
    "search_enabled",
    "image_input_enabled",
  ]) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      payload[key] = value[key] === true;
    }
  }
  const allowedPaths = normalizeOptionalStringArray(
    value.allowed_paths,
    "session setup allowed_paths"
  );
  if (allowedPaths) payload.allowed_paths = allowedPaths;
  if (isObjectRecord(value.runtime_capabilities)) {
    payload.runtime_capabilities = JSON.parse(
      JSON.stringify(value.runtime_capabilities)
    );
  }
  if (isObjectRecord(value.capabilities)) {
    payload.capabilities = JSON.parse(JSON.stringify(value.capabilities));
  }
  return Object.keys(payload).length > 0 ? payload : null;
}

function normalizeScheduleTargetBinding(
  value,
  { hostSessionId, agentId } = {}
) {
  if (!isObjectRecord(value)) {
    throw new Error("schedule target binding must be an object");
  }
  const kind = normalizeRequiredString(
    value.kind || value.type,
    "schedule target kind"
  );
  if (kind === "running_session") {
    return {
      kind,
      host_session_id: normalizeRequiredString(
        value.host_session_id || value.hostSessionId || hostSessionId,
        "running session target host_session_id"
      ),
      agent_id:
        normalizeOptionalString(value.agent_id || value.agentId) ||
        normalizeOptionalString(agentId),
    };
  }
  if (kind === "saved_session") {
    return {
      kind,
      host_session_id: normalizeOptionalString(
        value.host_session_id || value.hostSessionId || hostSessionId
      ),
      saved_session_id: normalizeRequiredString(
        value.saved_session_id || value.savedSessionId || value.session_id,
        "saved_session target saved_session_id"
      ),
      agent_id:
        normalizeOptionalString(value.agent_id || value.agentId) ||
        normalizeOptionalString(agentId),
      session_setup_payload: normalizeSessionSetupPayload(
        value.session_setup_payload || value.sessionSetupPayload
      ),
    };
  }
  if (kind === "session_setup_record") {
    const setupFields = isObjectRecord(value.session_setup_fields)
      ? value.session_setup_fields
      : {};
    return {
      kind,
      host_session_id: normalizeOptionalString(
        value.host_session_id || value.hostSessionId || hostSessionId
      ),
      session_setup_record_id: normalizeRequiredString(
        value.session_setup_record_id ||
          value.sessionSetupRecordId ||
          value.setup_id,
        "session_setup_record target id"
      ),
      agent_id:
        normalizeOptionalString(value.agent_id || value.agentId) ||
        normalizeOptionalString(agentId),
      session_setup_fields: {
        provider: normalizeOptionalString(setupFields.provider),
        model: normalizeOptionalString(setupFields.model),
        agent_folder: normalizeOptionalString(setupFields.agent_folder),
        permission_mode: normalizeOptionalString(setupFields.permission_mode),
        approval_policy: normalizeOptionalString(setupFields.approval_policy),
      },
      session_setup_payload: normalizeSessionSetupPayload(
        value.session_setup_payload || value.sessionSetupPayload
      ),
    };
  }
  if (kind === "setup_snapshot") {
    const setupSnapshot = normalizeSessionSetupPayload(
      value.setup_snapshot || value.session_setup_payload
    );
    return {
      kind,
      agent_id:
        normalizeOptionalString(value.agent_id || value.agentId) ||
        normalizeOptionalString(agentId),
      setup_snapshot: setupSnapshot,
    };
  }
  throw new Error(`Unsupported schedule target kind: ${kind}`);
}

function getTargetScheduleHostSessionId(targetBinding) {
  return (
    targetBinding.host_session_id ||
    targetBinding.saved_session_id ||
    targetBinding.session_setup_record_id
  );
}

function serializeTargetBindingBoundary(targetBinding) {
  return {
    kind: targetBinding.kind,
    host_session_id_present: Boolean(targetBinding.host_session_id),
    saved_session_id_present: Boolean(targetBinding.saved_session_id),
    session_setup_record_id_present: Boolean(
      targetBinding.session_setup_record_id
    ),
    session_setup_fields_present: Boolean(targetBinding.session_setup_fields),
    session_setup_payload_present: Boolean(targetBinding.session_setup_payload),
    setup_snapshot_present: Boolean(targetBinding.setup_snapshot),
    session_setup_payload_redacted: Boolean(
      targetBinding.session_setup_payload
    ),
    setup_snapshot_redacted: Boolean(targetBinding.setup_snapshot),
    raw_target_binding_redacted: true,
    cross_session_data: false,
  };
}

// P647 F1: "/context", "/status": one slash and a command name, no argument and no further path segment.
const SLASH_COMMAND_NAME_ONLY = /^\/[A-Za-z][A-Za-z0-9_-]*$/;

function addRedactionToken(tokens, value) {
  const normalized = normalizeOptionalString(value);
  if (normalized) tokens.add(normalized);
}

export function collectHostScheduleRedactionTokens(
  schedule,
  targetBinding,
  inputText
) {
  const tokens = new Set();
  addRedactionToken(tokens, schedule.host_session_id);
  addRedactionToken(tokens, targetBinding.host_session_id);
  addRedactionToken(tokens, targetBinding.saved_session_id);
  addRedactionToken(tokens, targetBinding.session_setup_record_id);
  addRedactionToken(tokens, targetBinding.agent_id);
  // P647 F1: a prompt that is only a slash command name (Grok `/context`) is not private text, and run summaries name
  // the command ("/context finished. Grok returned no output for this command."); redacting it showed "[redacted]
  // finished". Any other prompt text, including one with arguments or a path, stays a redaction token.
  if (!SLASH_COMMAND_NAME_ONLY.test(normalizeOptionalString(inputText) || "")) addRedactionToken(tokens, inputText);
  // P557: the Session Setup fields, payload and snapshot hold ordinary settings
  // (provider, model, effort, permission and folder values, true/false switches),
  // not secrets; redacting them hid words such as "claude" in every run summary.
  return [...tokens].sort((a, b) => b.length - a.length);
}

export function redactHostScheduleTextForApi(value, tokens) {
  const normalized = normalizeOptionalString(value);
  if (!normalized) return null;
  let redacted = normalized;
  for (const token of tokens) {
    redacted = redacted.split(token).join("[redacted]");
  }
  return redacted;
}

function redactTextForTokens(value, tokens) {
  let redacted = String(value || "");
  for (const token of tokens || []) {
    if (!token) continue;
    redacted = redacted.split(token).join("[redacted]");
  }
  return redacted;
}

function computeDurationMs(startedAt, completedAt) {
  const started = Date.parse(startedAt || "");
  const completed = Date.parse(completedAt || "");
  if (!Number.isFinite(started) || !Number.isFinite(completed)) return null;
  return Math.max(0, completed - started);
}

function getHostScheduleRunOutcome(run) {
  if (!run) return null;
  const metadata = isObjectRecord(run.metadata) ? run.metadata : {};
  if (typeof metadata.outcome === "string" && metadata.outcome.trim()) {
    return metadata.outcome.trim();
  }
  const exitCode = Number.isInteger(metadata.provider_exit_code)
    ? metadata.provider_exit_code
    : null;
  if (run.status === "failed") return "failed";
  if (run.status === "timed_out") return "timed_out";
  if (run.status === "skipped") return "skipped";
  if (exitCode === 0) return "success";
  return run.status || null;
}

function buildProviderRunMetadata({
  providerRun,
  triggerType,
  targetBinding,
  fallbackLogSummary,
  dispatchOrigin,
  dispatchAuthority,
  hostDispatchPath,
  extra = {},
}) {
  const exitCode = Number.isInteger(providerRun?.exit_code)
    ? providerRun.exit_code
    : null;
  const signal = normalizeOptionalString(providerRun?.signal);
  const timedOut =
    signal === "timeout" ||
    providerRun?.error_summary === "scheduler_provider_run_timed_out";
  const outcome =
    providerRun?.ok === true && exitCode === 0
      ? "success"
      : timedOut
      ? "timed_out"
      : "failed";
  const startedAt = normalizeOptionalString(providerRun?.started_at);
  const completedAt = normalizeOptionalString(providerRun?.completed_at);
  return {
    ...extra,
    ...buildHostScheduleDispatchProvenance({
      dispatchOrigin,
      dispatchAuthority,
      hostDispatchPath,
      providerRun,
    }),
    trigger_type: triggerType,
    outcome,
    target_kind: targetBinding?.kind || null,
    provider: providerRun?.provider || null,
    provider_command: providerRun?.command_label || null,
    provider_exit_code: exitCode,
    provider_signal: signal,
    provider_started_at: startedAt,
    provider_completed_at: completedAt,
    duration_ms: computeDurationMs(startedAt, completedAt),
    log_summary:
      providerRun?.log_summary ||
      fallbackLogSummary ||
      "Host scheduler direct provider run finished",
    // P423: agy -p's final answer (result.response), bounded like the run log.
    ...(typeof providerRun?.provider_response === "string"
      ? { provider_response: providerRun.provider_response.slice(0, 24_000) }
      : {}),
    ...(providerRun?.authentication_failed === true
      ? { provider_authentication_required: true }
      : {}),
    ...(outcome !== "success"
      ? {
          error_summary:
            providerRun?.error_summary ||
            providerRun?.log_summary ||
            signal ||
            "scheduler_direct_provider_run_failed",
        }
      : {}),
  };
}

function serializeHostScheduleSessionBoundary(schedule) {
  return {
    host_session_id_present: Boolean(schedule.host_session_id),
    host_session_id_redacted: Boolean(schedule.host_session_id),
    raw_host_session_id_returned: false,
  };
}

function serializeHostScheduleAgentBoundary(schedule) {
  return {
    agent_id_present: Boolean(schedule.agent_id),
    agent_id_redacted: Boolean(schedule.agent_id),
    raw_agent_id_returned: false,
  };
}

function getScheduleRuleFromMetadata(schedule) {
  const metadata = isObjectRecord(schedule.metadata) ? schedule.metadata : {};
  if (!isObjectRecord(metadata.schedule_rule)) {
    throw new Error("Host schedule is missing schedule_rule metadata");
  }
  return metadata.schedule_rule;
}

// P649: a partial update changes only the rule fields it names. A new rule type starts from the given fields alone
// (plus the saved time zone), so a field that type needs and the update lacks is refused instead of guessed.
function mergeScheduleRulePatch(existingRule, patch) {
  const type = patch.type || existingRule.type;
  if (type === "cron") {
    return {
      type: "cron",
      expression: patch.expression ?? existingRule.expression,
      timezone: existingRule.timezone,
    };
  }
  if (type === existingRule.type) return { ...existingRule, ...patch };
  if (type === "monthly" && (patch.day_of_month === undefined || patch.day_of_month === null)) {
    throw new Error("Monthly schedules require day_of_month (1-31)");
  }
  return { ...patch, type, timezone: existingRule.timezone };
}

function getTargetBindingFromMetadata(schedule) {
  const metadata = isObjectRecord(schedule.metadata) ? schedule.metadata : {};
  if (!isObjectRecord(metadata.target_binding)) {
    throw new Error("Host schedule is missing target_binding metadata");
  }
  return metadata.target_binding;
}

function getHostScheduleTargetProvider(targetBinding) {
  if (!isObjectRecord(targetBinding)) return null;
  const setupSnapshot = isObjectRecord(targetBinding.setup_snapshot)
    ? targetBinding.setup_snapshot
    : {};
  const setupPayload = isObjectRecord(targetBinding.session_setup_payload)
    ? targetBinding.session_setup_payload
    : {};
  const setupFields = isObjectRecord(targetBinding.session_setup_fields)
    ? targetBinding.session_setup_fields
    : {};
  return normalizeOptionalString(
    setupSnapshot.provider || setupPayload.provider || setupFields.provider
  );
}

function hostScheduleUsesTransientAcp(targetBinding) {
  const provider = getHostScheduleTargetProvider(targetBinding);
  return (
    targetBinding?.kind === "setup_snapshot" &&
    // P486 Q3-A: OpenCode Scheduler runs use `opencode acp` like Grok.
    (provider === "claude" || provider === "xai" || provider === "opencode")
  );
}

function getHostScheduleDispatchPlan(targetBinding) {
  const transientAcp = hostScheduleUsesTransientAcp(targetBinding);
  return {
    transientAcp,
    methodName: transientAcp
      ? "dispatchHostScheduleAcpTransient"
      : "dispatchHostScheduleDirect",
    pendingPath: transientAcp
      ? "schedulerAcpProviderRunner.pending"
      : "schedulerDirectProviderRunner.pending",
    defaultPath: transientAcp
      ? "schedulerAcpProviderRunner.transient"
      : "schedulerDirectProviderRunner.direct",
    unavailableReason: transientAcp
      ? "scheduler_acp_transient_dispatcher_unavailable"
      : "scheduler_direct_provider_runner_unavailable",
    unavailableLogSummary: transientAcp
      ? "Host scheduler transient ACP provider runner unavailable; no immediate retry"
      : "Host scheduler direct provider runner unavailable; no immediate retry",
  };
}

function getHostScheduleDispatchMetadata(plan, extra = {}) {
  return {
    ...(plan.transientAcp
      ? { transient_acp_run: true, direct_provider_run: false }
      : { direct_provider_run: true }),
    ...extra,
  };
}

function buildHostScheduleDispatchProvenance({
  dispatchOrigin,
  dispatchAuthority,
  hostDispatchPath,
  providerRun = null,
}) {
  const providerReportedHostDispatchPath = normalizeOptionalString(
    providerRun?.host_dispatch_path
  );
  return {
    dispatch_origin:
      normalizeOptionalString(dispatchOrigin) ||
      "direct_scheduler_service_call",
    dispatch_authority:
      normalizeOptionalString(dispatchAuthority) ||
      "unspecified_scheduler_service_caller",
    host_dispatch_path:
      normalizeOptionalString(hostDispatchPath) ||
      providerReportedHostDispatchPath ||
      null,
    ...(providerReportedHostDispatchPath
      ? { provider_reported_host_dispatch_path: providerReportedHostDispatchPath }
      : {}),
  };
}

function assertOutsideSchedulerTargetBindingAllowed(targetBinding) {
  if (targetBinding?.kind === "running_session") {
    throw new Error("outside_scheduler_running_session_target_forbidden");
  }
}

export function isDemotedLoopStopCommandInput(inputText) {
  if (typeof inputText !== "string") return false;
  return /^\/stoploop(?:\s|$)/i.test(inputText.trim());
}

export function buildDemotedLoopStopCommandResponse() {
  return {
    status: "scheduler_loop_stop_demoted",
    error: DEMOTED_LOOP_STOP_COMMAND_ERROR,
    scheduler_command: "stoploop",
    scheduler_command_demoted: true,
    product_stop_semantics: false,
    canonical_stop_path: "scheduler_row_toggle_delete",
    dispatch_queued: false,
    provider_delivery_attempted: false,
    schedule_created: false,
    browser_scheduler_timer_used: false,
    host_owned_scheduler_db: false,
    storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
    runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
  };
}

export class SchedulerService {
  constructor({
    store = new SchedulerStore(),
    mailStore = null,
    getHostOrigin = () => null,
    getHostBinding = () => null,
    getBrowserRootProjects = () => [],
    getBrowserRootMutationProjects = getBrowserRootProjects,
    refreshBrowserRootProjects = null,
    getProjectIndexGeneration = () => null,
    portableDefinitionStore = null,
    clock = () => new Date(),
    recheckMs = SCHEDULER_BUSY_RECHECK_MS,
    sessionLoopUnavailableGraceMs = undefined,
    sessionLoopService = null,
    getProviderInstallation = null,
    withProviderRun = operation => operation(),
    onMailCommitted = () => {},
    onSessionLoopRunRecorded = () => {},
  } = {}) {
    this.store = store;
    this.portableDefinitionStore =
      portableDefinitionStore ||
      new PortableSchedulerDefinitionStore({
        runtimeStore: store,
        getBrowserRootProjects,
        getBrowserRootMutationProjects,
        refreshBrowserRootProjects,
        getProjectIndexGeneration,
        clock,
      });
    this.mailStore = mailStore;
    this.sessionLoopService =
      sessionLoopService ||
      new SessionLoopDefinitionService({
        clock,
        recheckMs,
        ...(sessionLoopUnavailableGraceMs === undefined
          ? {}
          : { unavailableGraceMs: sessionLoopUnavailableGraceMs }),
        lifecycleStore: new SessionLoopLifecycleStore({
          configDir: store.configDir,
          clock,
        }),
      });
    this.getHostOrigin = getHostOrigin;
    this.getHostBinding = getHostBinding;
    this.getProviderInstallation = getProviderInstallation;
    this.withProviderRun = withProviderRun;
    this.onMailCommitted = onMailCommitted;
    this.onSessionLoopRunRecorded = onSessionLoopRunRecorded;
    this.clock = clock;
    this.recheckMs = recheckMs;
    this.lastBrowserRootTimezoneReconciliation = null;
    this.lastBrowserRootTimezoneCorrection = null;
    this.storesClosed = false;
  }

  initialize() {
    if (this.storesClosed) {
      throw new Error("Scheduler service is closed");
    }
    this.store.initialize();
    return this;
  }

  isClosed() {
    return this.storesClosed === true;
  }

  markClosingStores() {
    this.storesClosed = true;
  }

  close() {
    this.storesClosed = true;
    this.store.close();
    this.mailStore?.close?.();
  }

  snapshotSessionLoopRestartState() {
    return this.sessionLoopService.snapshotHostRestartRuntimeState();
  }

  restoreSessionLoopRestartState(snapshot = {}, opts = {}) {
    return this.sessionLoopService.restoreHostRestartRuntimeState(snapshot, opts);
  }

  snapshotHostRestartState() {
    this.initialize();
    const activeRuns = [];
    for (const schedule of this.portableDefinitionStore.listSchedules()) {
      const runs = this.store.listScheduleRuns(schedule.id);
      for (const run of runs) {
        if (run.status !== "claimed") continue;
        activeRuns.push({
          schedule_id: schedule.id,
          run_id: run.id,
          status: run.status,
          claimed_at: run.claimed_at,
          scheduled_for: run.scheduled_for,
          target_kind:
            run.metadata?.target_kind ||
            schedule.metadata?.target_binding?.kind ||
            null,
          storage_owner: PORTABLE_SCHEDULER_STORAGE_OWNER,
          runtime_state_owner: PORTABLE_SCHEDULER_RUNTIME_STATE_OWNER,
          restore_policy: "mark_interrupted_no_duplicate_dispatch",
        });
      }
    }
    return {
      storage_owner: PORTABLE_SCHEDULER_STORAGE_OWNER,
      runtime_state_owner: PORTABLE_SCHEDULER_RUNTIME_STATE_OWNER,
      parallel_scheduler_store: false,
      active_runs: activeRuns,
    };
  }

  markHostRestartInterruptedRuns({ restartId = null, interruptedAt = null } = {}) {
    this.initialize();
    const timestamp = interruptedAt || nowIso(this.clock);
    const interrupted = [];
    for (const schedule of this.portableDefinitionStore.listSchedules()) {
      const runs = this.store.listScheduleRuns(schedule.id);
      for (const run of runs) {
        if (run.status !== "claimed") continue;
        const advanceAfter = latestIsoTimestamp(
          run.claimed_at || timestamp,
          timestamp
        );
        let nextRunAt = schedule.next_run_at || null;
        if (
          schedule.status === "active" &&
          schedule.next_run_at &&
          schedule.next_run_at <= (run.scheduled_for || advanceAfter)
        ) {
          const computedNextRunAt = this.computeNextHostScheduleRun(
            schedule,
            advanceAfter
          );
          const statusAfter =
            computedNextRunAt || schedule.end_at ? "active" : "stopped";
          this.recordHostScheduleSkip(schedule, {
            triggeredAt: run.claimed_at || timestamp,
            nextRunAt: computedNextRunAt,
            status: statusAfter,
            expectedPortableHash:
              schedule.metadata?.portable_definition_hash || null,
          });
          nextRunAt = computedNextRunAt;
        }
        const updated = this.store.updateScheduleRun(run.id, {
          completedAt: timestamp,
          status: "failed",
          dispatchedMessageId: run.dispatched_message_id || null,
          error:
            "Host restarted during scheduler run; run was interrupted and not replayed.",
          metadata: {
            ...(run.metadata || {}),
            outcome: "interrupted",
            interrupted_by: "host_restart_restore",
            restart_id: restartId,
            interrupted_at: timestamp,
            prompt_replay: false,
            duplicate_dispatch_prevented: true,
            next_run_at: nextRunAt,
          },
        });
        this.recordHostScheduleProviderRunLog(updated, {
          ok: false,
          completed_at: timestamp,
          log_summary:
            "Host restart restore marked active scheduler run interrupted; no prompt replay.",
          error_summary: "host_restart_interrupted_scheduler_run",
          stdout: "",
          stderr: "",
          stdout_truncated: false,
          stderr_truncated: false,
        });
        interrupted.push({
          schedule_id: schedule.id,
          run_id: run.id,
          status: updated.status,
          restart_id: restartId,
          duplicate_dispatch_prevented: true,
        });
      }
    }
    return { interrupted, interrupted_at: timestamp };
  }

  getAvailabilityContract() {
    return {
      available: true,
      state: "p12_4_host_scheduler_model_enabled",
      reason: HOST_SCHEDULE_ACTIVE_REASON,
      parser_ready: true,
      dispatch_ready: true,
      p12_1_store_service_skeleton: true,
      p12_2_loop_cli_dispatch: true,
      p12_3_gui: true,
      p12_4_final_schedule_model: true,
      p12_5_scheduler_tab: true,
    };
  }

  createSkeletonSchedule({
    hostSessionId,
    agentId,
    createdBy = "oysterun-host",
    inputText,
    metadata = null,
  }) {
    this.initialize();
    return this.store.createSchedule({
      hostSessionId,
      agentId,
      createdBy,
      inputText,
      metadata,
      scheduleKind: "p12_1_skeleton_stub",
      status: "draft",
      availabilityState: "skeleton_only",
      availabilityReason:
        "P12.2 loop parser and dispatch semantics are not implemented",
    });
  }

  listSchedulesForSession(hostSessionId) {
    this.initialize();
    return this.store
      .listSchedulesForSession(hostSessionId)
      .map((schedule) => this.serializeSchedule(schedule));
  }

  listSessionLoopSchedulesForGui({ hostSessionId, agentId, agentFolder }) {
    return this.sessionLoopService.listDefinitionsForGui({
      hostSessionId,
      agentId,
      agentFolder,
    });
  }

  createSessionLoopScheduleForGui({
    hostSessionId,
    agentId,
    agentFolder,
    createdBy = "oysterun-host",
    interval,
    prompt,
    startAt = null,
    endAt = null,
    enabled = false,
  }) {
    return this.sessionLoopService.createDefinitionForGui({
      hostSessionId,
      agentId,
      agentFolder,
      createdBy,
      interval,
      prompt,
      startAt,
      endAt,
      enabled,
    });
  }

  updateSessionLoopScheduleForGui({
    hostSessionId,
    agentId,
    agentFolder,
    scheduleId,
    interval,
    prompt,
    startAt,
    endAt,
    enabled,
    runtimeOnly = false,
  }) {
    return this.sessionLoopService.updateDefinitionForGui({
      hostSessionId,
      agentId,
      agentFolder,
      scheduleId,
      interval,
      prompt,
      startAt,
      endAt,
      enabled,
      runtimeOnly,
    });
  }

  deleteSessionLoopScheduleForGui({ hostSessionId, agentId, agentFolder, scheduleId }) {
    return this.sessionLoopService.deleteDefinitionForGui({
      hostSessionId,
      agentId,
      agentFolder,
      scheduleId,
    });
  }

  resolveSessionLoopIncidentForGui({
    hostSessionId,
    agentId,
    agentFolder,
    scheduleId,
    action,
  }) {
    return this.sessionLoopService.resolveIncidentForGui({
      hostSessionId,
      agentId,
      agentFolder,
      scheduleId,
      action,
    });
  }

  // P583: a restored live Session's Loops are scheduled again at Host start, without anyone opening its Loop page.
  loadSessionLoopRuntimeState({ hostSessionId, agentId, agentFolder }) {
    return this.sessionLoopService.ensureRuntimeSession({
      hostSessionId,
      agentId,
      agentFolder,
    });
  }

  clearSessionLoopRuntimeState({ hostSessionId, reason = "session_stop" }) {
    return this.sessionLoopService.clearRuntimeSession({
      hostSessionId,
      reason,
    });
  }

  resetSessionLoopRuntimeStateForLifecycle({
    hostSessionId,
    agentId,
    agentFolder,
    reason,
  }) {
    return this.sessionLoopService.resetRuntimeSessionForLifecycle({
      hostSessionId,
      agentId,
      agentFolder,
      reason,
    });
  }

  cancelAllSessionLoopRuntimeAuthority(opts = {}) {
    return this.sessionLoopService.cancelAllRuntimeAuthority(opts);
  }

  buildGuiLoopMetadata({ parsed, startAt, endAt }) {
    return {
      source: "p12_3_session_loop_gui",
      parser: "p12_2_loop_cli",
      interval_token: parsed.interval_token,
      prompt_sha256: parsed.prompt_sha256,
      prompt_length: parsed.prompt_length,
      start_at: startAt,
      end_at: endAt,
      end_time_semantics: "p12_4_runner_expiry_pending",
    };
  }

  normalizeDashboardHostScheduleInput({
    targetBinding,
    hostSessionId = null,
    agentId,
    prompt,
    rule,
    timezone = getHostSystemTimezone(),
    enabled = true,
    start_at = null,
    end_at = null,
    runTimeoutSeconds = undefined,
    runTimeoutSource = null,
  }) {
    const normalizedRule = normalizeScheduleRule(rule, { timezone });
    const now = nowIso(this.clock);
    const window = normalizeScheduleWindow({ start_at, end_at });
    const nextRunAt = validateScheduleWindow(normalizedRule, window, now, {
      requireFutureRun: enabled !== false,
    });
    assertOutsideSchedulerTargetBindingAllowed(targetBinding);
    const normalizedTargetBinding = normalizeScheduleTargetBinding(
      targetBinding,
      { hostSessionId, agentId }
    );
    assertOutsideSchedulerTargetBindingAllowed(normalizedTargetBinding);
    if (normalizedTargetBinding.kind !== "setup_snapshot") {
      throw new Error("outside_scheduler_requires_copied_setup_snapshot");
    }
    const normalizedAgentId = normalizeRequiredString(agentId, "agentId");
    const scheduleHostSessionId = `portable:${normalizedTargetBinding.setup_snapshot.agent_folder}`;
    const normalizedPrompt = normalizeHostSchedulePrompt(prompt);
    const active = enabled === true;
    const runTimeout = resolveSchedulerRunTimeout(runTimeoutSeconds, {
      present: runTimeoutSeconds !== undefined,
      source: runTimeoutSource,
    });
    return {
      hostSessionId: scheduleHostSessionId,
      agentId: normalizedAgentId,
      inputText: normalizedPrompt,
      normalizedCommand: normalizedPrompt,
      nextRunAt,
      ...window,
      status: active ? "active" : "paused",
      availabilityState: active ? "active" : "paused",
      availabilityReason: active
        ? HOST_SCHEDULE_ACTIVE_REASON
        : HOST_SCHEDULE_UI_PAUSED_REASON,
      runTimeout,
      metadata: {
        source: "p12_5_host_scheduler_dashboard_ui",
        schedule_rule: normalizedRule,
        timezone: normalizedRule.timezone,
        host_timezone_source:
          "Intl.DateTimeFormat().resolvedOptions().timeZone",
        target_binding: normalizedTargetBinding,
        target_binding_scope: "portable_setup_snapshot",
        setup_snapshot_copied: true,
        source_session_references_present: false,
        storage_owner: PORTABLE_SCHEDULER_STORAGE_OWNER,
        runtime_state_owner: PORTABLE_SCHEDULER_RUNTIME_STATE_OWNER,
        missed_run_policy: "skip_without_catch_up",
        catch_up_burst: false,
        p12_5_scheduler_tab: true,
        p12_5_session_setup_scheduler_action: true,
      },
      scheduleRuleSummary: serializeScheduleRuleForSummary(normalizedRule),
    };
  }

  createHostScheduleForDashboard({
    targetBinding,
    hostSessionId = null,
    agentId,
    createdBy = "oysterun-host",
    prompt,
    title = null,
    rule,
    timezone = getHostSystemTimezone(),
    enabled = true,
    start_at = null,
    end_at = null,
    runTimeoutSeconds = undefined,
  }) {
    this.initialize();
    assertRequestedTimezoneIsHost(timezone);
    assertRequestedTimezoneIsHost(rule?.timezone);
    const normalizedTitle = normalizeSchedulerTitle(title);
    const normalized = this.normalizeDashboardHostScheduleInput({
      targetBinding,
      hostSessionId,
      agentId,
      prompt,
      rule,
      timezone,
      enabled,
      start_at,
      end_at,
      runTimeoutSeconds,
    });
    const runtimeSetupSnapshot = normalized.metadata.target_binding.setup_snapshot;
    const schedule = this.portableDefinitionStore.createSchedule(
      {
        host_session_id: normalized.hostSessionId,
        agentId: normalized.agentId,
        agent_id: normalized.agentId,
        created_by: createdBy,
        ...(normalizedTitle ? { title: normalizedTitle } : {}),
        command_text: normalized.inputText,
        normalized_command: normalized.normalizedCommand,
        next_run_at: normalized.nextRunAt,
        start_at: normalized.start_at,
        end_at: normalized.end_at,
        status: normalized.status,
        enabled: normalized.status === "active",
        schedule_rule: normalized.metadata.schedule_rule,
        timezone: normalized.metadata.timezone,
        setup_snapshot: runtimeSetupSnapshot,
        run_timeout_seconds: normalized.runTimeout.seconds,
        run_timeout_source: normalized.runTimeout.source === "explicit"
          ? "explicit"
          : "default",
        metadata: normalized.metadata,
      },
      { agentFolder: runtimeSetupSnapshot.agent_folder }
    );
    return {
      status: "created",
      portable_file_initialized:
        schedule.portable_file_initialized === true,
      portable_project_index_reconciled:
        schedule.portable_project_index_reconciled === true,
      portable_project_index_reconciliation_error:
        schedule.portable_project_index_reconciliation_error || null,
      schedule: this.serializeHostScheduleForDashboardUi(schedule),
      schedule_rule: normalized.scheduleRuleSummary,
    };
  }

  updateHostScheduleForDashboard(input = {}) {
    const { scheduleId, selectedIdentity } = input;
    const existing = this.requireHostSchedule(scheduleId, selectedIdentity);
    const inputHas = (field) =>
      Object.prototype.hasOwnProperty.call(input, field);
    const existingTargetBinding = getTargetBindingFromMetadata(existing);
    const existingRule = getScheduleRuleFromMetadata(existing);
    const targetBinding = inputHas("targetBinding")
      ? input.targetBinding
      : existingTargetBinding;
    const hostSessionId = inputHas("hostSessionId")
      ? input.hostSessionId
      : existing.host_session_id || null;
    const agentId = inputHas("agentId") ? input.agentId : existing.agent_id;
    const prompt = inputHas("prompt") ? input.prompt : existing.input_text;
    if (inputHas("timezone")) assertRequestedTimezoneIsHost(input.timezone);
    if (inputHas("rule")) assertRequestedTimezoneIsHost(input.rule?.timezone);
    const rule = inputHas("rule")
      ? input.rule
      : inputHas("rulePatch")
      ? mergeScheduleRulePatch(existingRule, input.rulePatch)
      : existingRule;
    const timezone = inputHas("timezone")
      ? input.timezone
      : existing.timezone || existingRule.timezone || getHostSystemTimezone();
    const enabledProvided = inputHas("enabled");
    const enabled = enabledProvided
      ? input.enabled === true
      : existing.status === "active";
    const runTimeout = inputHas("runTimeoutSeconds")
      ? resolveSchedulerRunTimeout(input.runTimeoutSeconds, {
          present: true,
          source: "explicit",
        })
      : resolveSchedulerRunTimeout(existing.run_timeout_seconds, {
          present: true,
          source: existing.run_timeout_source,
        });
    const normalized = this.normalizeDashboardHostScheduleInput({
      targetBinding,
      hostSessionId,
      agentId,
      prompt,
      rule,
      timezone,
      enabled,
      start_at: inputHas("start_at") ? input.start_at : existing.start_at,
      end_at: inputHas("end_at") ? input.end_at : existing.end_at,
      runTimeoutSeconds: runTimeout.seconds,
      runTimeoutSource: runTimeout.source,
    });
    // Validate the resulting settings, but write only what the caller changed. A
    // failed row is a display projection and cannot supply defaults for a repair.
    const updates = {};
    if (inputHas("title")) updates.title = normalizeSchedulerTitle(input.title);
    if (inputHas("prompt")) {
      updates.command_text = normalized.inputText;
      updates.normalized_command = normalized.normalizedCommand;
    }
    if (inputHas("targetBinding")) updates.setup_snapshot = normalized.metadata.target_binding.setup_snapshot;
    if (enabledProvided) updates.enabled = enabled;
    if (inputHas("start_at")) updates.start_at = normalized.start_at;
    if (inputHas("end_at")) updates.end_at = normalized.end_at;
    if (inputHas("runTimeoutSeconds")) {
      updates.run_timeout_seconds = runTimeout.seconds;
      updates.run_timeout_source = runTimeout.source;
    }
    if (inputHas("rule") || inputHas("rulePatch") || inputHas("timezone")) {
      updates.schedule_rule = normalized.metadata.schedule_rule;
      updates.timezone = normalized.metadata.timezone;
    }
    const schedule = this.portableDefinitionStore.updateSchedule(existing.id, updates, selectedIdentity, existing);
    return {
      status: "updated",
      schedule: this.serializeHostScheduleForDashboardUi(schedule),
      schedule_rule: normalized.scheduleRuleSummary,
    };
  }

  deleteHostScheduleForDashboard({ scheduleId, selectedIdentity }) {
    this.initialize();
    const deleted = this.portableDefinitionStore.deleteSchedule(scheduleId, selectedIdentity);
    return {
      status: "deleted",
      ...deleted,
    };
  }

  listHostSchedulesForDashboard() {
    this.initialize();
    return this.portableDefinitionStore
      .listSchedules()
      .map((schedule) => this.serializeHostScheduleForDashboardUi(schedule));
  }

  normalizeBrowserRootPortableSchedules({
    hostTimezone = null,
    source = "browser_root_portable_scheduler_import",
  } = {}) {
    this.initialize();
    const timezoneNormalization =
      this.portableDefinitionStore.normalizeBrowserRootPortableSchedulersToHostTimezone(
        {
          hostTimezone: hostTimezone || getHostSystemTimezone(),
          source,
        }
      );
    return {
      status: timezoneNormalization.status,
      host_timezone: timezoneNormalization.host_timezone,
      project_count: timezoneNormalization.project_count,
      scheduler_count: timezoneNormalization.scheduler_count,
      timezone_correction_count: timezoneNormalization.corrected_count,
      timezone_corrections: timezoneNormalization.corrections,
      timezone_correction_notifications: timezoneNormalization.corrections.map(
        (correction) => correction.message
      ),
      results: timezoneNormalization.results,
    };
  }

  reconcileBrowserRootPortableSchedulesForGeneration({
    generation,
    refreshReason = "unknown",
    hostTimezone = null,
  } = {}) {
    if (!Number.isInteger(generation) || generation < 1) {
      throw new Error("Browser Root project-index generation must be a positive integer");
    }
    if (
      this.lastBrowserRootTimezoneReconciliation?.project_index_generation ===
      generation
    ) {
      return {
        ...this.lastBrowserRootTimezoneReconciliation,
        reconciliation_performed: false,
        reconciliation_reused: true,
      };
    }
    if (
      Number.isInteger(
        this.lastBrowserRootTimezoneReconciliation?.project_index_generation
      ) &&
      generation <
        this.lastBrowserRootTimezoneReconciliation.project_index_generation
    ) {
      throw new Error(
        `Browser Root project-index generation moved backwards from ${this.lastBrowserRootTimezoneReconciliation.project_index_generation} to ${generation}`
      );
    }
    const result = this.normalizeBrowserRootPortableSchedules({
      hostTimezone,
      source: `browser_root_project_index:${refreshReason}`,
    });
    this.lastBrowserRootTimezoneReconciliation = {
      ...result,
      project_index_generation: generation,
      project_index_refresh_reason: refreshReason,
      reconciliation_performed: true,
      reconciliation_reused: false,
    };
    if (result.timezone_correction_count > 0) {
      this.lastBrowserRootTimezoneCorrection = {
        ...this.lastBrowserRootTimezoneReconciliation,
      };
    }
    return { ...this.lastBrowserRootTimezoneReconciliation };
  }

  getBrowserRootTimezoneReconciliationState() {
    const retained =
      this.lastBrowserRootTimezoneCorrection ||
      this.lastBrowserRootTimezoneReconciliation;
    if (!retained) return null;
    return {
      ...retained,
      latest_project_index_generation:
        this.lastBrowserRootTimezoneReconciliation
          ?.project_index_generation || null,
      retained_correction: Boolean(this.lastBrowserRootTimezoneCorrection),
    };
  }

  getHostScheduleForDashboard(scheduleId) {
    return this.serializeHostScheduleForDashboardUi(
      this.requireHostSchedule(scheduleId)
    );
  }

  listHostScheduleRunsForDashboard(scheduleId, { limit = 25 } = {}) {
    const schedule = this.requireHostSchedule(scheduleId);
    return this.store
      .listRecentScheduleRuns(schedule.id, { limit })
      .map((run) => this.serializeHostScheduleRunForDashboard(schedule, run));
  }

  getHostScheduleRunLogForDashboard({ scheduleId, runId }) {
    const schedule = this.requireHostSchedule(scheduleId);
    const run = this.store
      .listScheduleRuns(schedule.id)
      .find((candidate) => candidate.id === runId);
    if (!run) throw new Error("Scheduler run not found");
    const log = this.store.getScheduleRunLog({
      scheduleId: schedule.id,
      runId: run.id,
    });
    if (!log) throw new Error("Scheduler run log not found");
    return this.serializeHostScheduleRunLogForDashboard(schedule, run, log);
  }

  getScheduleRunForCapability({ scheduleId, runId }) {
    this.initialize();
    const normalizedScheduleId = normalizeRequiredString(scheduleId, "scheduleId");
    const normalizedRunId = normalizeRequiredString(runId, "runId");
    return (
      this.store
        .listScheduleRuns(normalizedScheduleId)
        .find((candidate) => candidate.id === normalizedRunId) || null
    );
  }

  requireHostSchedule(scheduleId, selectedIdentity) {
    this.initialize();
    const schedule = this.portableDefinitionStore.getSchedule(scheduleId, selectedIdentity);
    if (!schedule || schedule.schedule_kind !== HOST_SCHEDULE_KIND) {
      throw new Error("Host schedule not found");
    }
    return schedule;
  }

  createHostSchedule({
    targetBinding,
    hostSessionId = null,
    agentId,
    createdBy = "oysterun-host",
    prompt,
    rule,
    timezone = getHostSystemTimezone(),
    start_at = null,
    end_at = null,
    runTimeoutSeconds = undefined,
  }) {
    this.initialize();
    assertRequestedTimezoneIsHost(timezone);
    assertRequestedTimezoneIsHost(rule?.timezone);
    const normalized = this.normalizeDashboardHostScheduleInput({
      targetBinding,
      hostSessionId,
      agentId,
      prompt,
      rule,
      timezone,
      enabled: true,
      start_at,
      end_at,
      runTimeoutSeconds,
    });
    const runtimeSetupSnapshot = normalized.metadata.target_binding.setup_snapshot;
    const schedule = this.portableDefinitionStore.createSchedule(
      {
        host_session_id: normalized.hostSessionId,
        agent_id: normalized.agentId,
        createdBy,
        created_by: createdBy,
        command_text: normalized.inputText,
        normalized_command: normalized.normalizedCommand,
        next_run_at: normalized.nextRunAt,
        start_at: normalized.start_at,
        end_at: normalized.end_at,
        status: normalized.status,
        enabled: true,
        schedule_rule: normalized.metadata.schedule_rule,
        timezone: normalized.metadata.timezone,
        setup_snapshot: runtimeSetupSnapshot,
        run_timeout_seconds: normalized.runTimeout.seconds,
        run_timeout_source: normalized.runTimeout.source === "explicit"
          ? "explicit"
          : "default",
        metadata: {
          ...normalized.metadata,
          source: "browser_root_portable_host_scheduler_model",
          p12_5_ui_pending: true,
        },
      },
      { agentFolder: runtimeSetupSnapshot.agent_folder }
    );
    return {
      status: "created",
      portable_file_initialized:
        schedule.portable_file_initialized === true,
      portable_project_index_reconciled:
        schedule.portable_project_index_reconciled === true,
      portable_project_index_reconciliation_error:
        schedule.portable_project_index_reconciliation_error || null,
      schedule: this.serializeHostScheduleForApi(schedule),
      schedule_rule: normalized.scheduleRuleSummary,
    };
  }

  async drainDueSessionLoops({
    now = nowIso(this.clock),
    dispatcher,
    limit = 50,
    shouldContinue = null,
  } = {}) {
    if (!dispatcher) {
      throw new Error("Scheduler dispatch requires dispatcher");
    }
    if (this.storesClosed) {
      return {
        due_count: 0,
        dispatched_count: 0,
        skipped_count: 0,
        failed_count: 0,
        runs: [],
        availability: this.getAvailabilityContract(),
        stores_closed: true,
      };
    }
    this.initialize();
    if (typeof shouldContinue === "function" && !shouldContinue()) {
      return {
        due_count: 0,
        dispatched_count: 0,
        skipped_count: 0,
        failed_count: 0,
        runs: [],
        availability: this.getAvailabilityContract(),
      };
    }
    const dueLoopSchedules =
      limit > 0
        ? this.sessionLoopService.listDueLoops({
            now,
            limit,
          })
        : [];
    if (
      dueLoopSchedules.length > 0 &&
      typeof dispatcher.dispatchLoopMatrixEvent !== "function"
    ) {
      throw new Error(
        "Scheduler loop dispatch requires dispatchLoopMatrixEvent"
      );
    }
    if (
      dueLoopSchedules.length > 0 &&
      typeof dispatcher.getSessionState !== "function"
    ) {
      throw new Error("Scheduler loop dispatch requires getSessionState");
    }
    return await this.drainCollectedSessionLoops(dueLoopSchedules, {
      now,
      dispatcher,
      shouldContinue,
    });
  }

  async drainCollectedSessionLoops(
    dueLoopSchedules,
    { now, dispatcher, shouldContinue = null }
  ) {
    const result = {
      due_count: dueLoopSchedules.length,
      dispatched_count: 0,
      skipped_count: 0,
      failed_count: 0,
      runs: [],
      availability: this.getAvailabilityContract(),
    };
    for (const loopSchedule of dueLoopSchedules) {
      if (this.storesClosed) {
        break;
      }
      if (typeof shouldContinue === "function" && !shouldContinue()) {
        break;
      }
      const run = await this.drainSingleSessionLoopDue(loopSchedule, {
        now,
        dispatcher,
        shouldContinue,
      });
      result.runs.push(run);
      if (run.status === "dispatched") {
        result.dispatched_count += 1;
      }
      if (run.status === "skipped") result.skipped_count += 1;
      if (run.status === "failed") {
        result.failed_count += 1;
      }
    }
    return result;
  }

  async drainDueHostSchedules({
    now = nowIso(this.clock),
    dispatcher,
    limit = 50,
    dispatchOrigin = "direct_scheduler_service_call",
    dispatchAuthority = "unspecified_scheduler_service_caller",
    shouldContinue = null,
  } = {}) {
    if (!dispatcher) {
      throw new Error("Scheduler dispatch requires dispatcher");
    }
    if (this.storesClosed) {
      return {
        due_count: 0,
        dispatched_count: 0,
        skipped_count: 0,
        failed_count: 0,
        runs: [],
        availability: this.getAvailabilityContract(),
        stores_closed: true,
      };
    }
    this.initialize();
    if (typeof shouldContinue === "function" && !shouldContinue()) {
      return {
        due_count: 0,
        dispatched_count: 0,
        skipped_count: 0,
        failed_count: 0,
        runs: [],
        availability: this.getAvailabilityContract(),
      };
    }
    const dueHostSchedules =
      limit > 0
        ? this.portableDefinitionStore
            .listDueSchedules(now, { limit })
            .filter((schedule) => schedule.schedule_kind === HOST_SCHEDULE_KIND)
            .slice(0, limit)
        : [];
    if (
      dueHostSchedules.length > 0 &&
      typeof dispatcher.dispatchHostScheduleDirect !== "function" &&
      typeof dispatcher.dispatchHostScheduleAcpTransient !== "function"
    ) {
      throw new Error(
        "Host scheduler dispatch requires a direct provider runner or transient ACP runner"
      );
    }
    const result = {
      due_count: dueHostSchedules.length,
      dispatched_count: 0,
      skipped_count: 0,
      failed_count: 0,
      runs: [],
      availability: this.getAvailabilityContract(),
    };
    for (const schedule of dueHostSchedules) {
      if (this.storesClosed) {
        break;
      }
      if (typeof shouldContinue === "function" && !shouldContinue()) {
        break;
      }
      const run = await this.drainSingleDueSchedule(schedule, {
        now,
        dispatcher,
        dispatchOrigin,
        dispatchAuthority,
        shouldContinue,
      });
      result.runs.push(run);
      if (run.status === "dispatched") {
        result.dispatched_count += 1;
      }
      if (run.status === "skipped") result.skipped_count += 1;
      if (run.status === "failed" || run.status === "timed_out") {
        result.failed_count += 1;
      }
    }
    return result;
  }

  async drainDueSchedules({
    now = nowIso(this.clock),
    dispatcher,
    limit = 50,
    dispatchOrigin = "direct_scheduler_service_call",
    dispatchAuthority = "unspecified_scheduler_service_caller",
    shouldContinue = null,
  } = {}) {
    if (!dispatcher) {
      throw new Error("Scheduler dispatch requires dispatcher");
    }
    if (this.storesClosed) {
      return {
        due_count: 0,
        dispatched_count: 0,
        skipped_count: 0,
        failed_count: 0,
        runs: [],
        availability: this.getAvailabilityContract(),
        stores_closed: true,
      };
    }
    this.initialize();
    const dueLoopSchedules =
      limit > 0
        ? this.sessionLoopService.listDueLoops({
            now,
            limit,
          })
        : [];
    const remainingHostLimit = Math.max(0, limit - dueLoopSchedules.length);
    const previewDueHostSchedules =
      remainingHostLimit > 0
        ? this.portableDefinitionStore
            .listDueSchedules(now, { limit: remainingHostLimit })
            .filter((schedule) => schedule.schedule_kind === HOST_SCHEDULE_KIND)
            .slice(0, remainingHostLimit)
        : [];
    if (
      dueLoopSchedules.length > 0 &&
      typeof dispatcher.dispatchLoopMatrixEvent !== "function"
    ) {
      throw new Error(
        "Scheduler loop dispatch requires dispatchLoopMatrixEvent"
      );
    }
    if (
      dueLoopSchedules.length > 0 &&
      typeof dispatcher.getSessionState !== "function"
    ) {
      throw new Error("Scheduler loop dispatch requires getSessionState");
    }
    if (
      previewDueHostSchedules.length > 0 &&
      typeof dispatcher.dispatchHostScheduleDirect !== "function" &&
      typeof dispatcher.dispatchHostScheduleAcpTransient !== "function"
    ) {
      throw new Error(
        "Host scheduler dispatch requires a direct provider runner or transient ACP runner"
      );
    }
    const loopResult = await this.drainCollectedSessionLoops(dueLoopSchedules, {
      now,
      dispatcher,
      shouldContinue,
    });
    const hostResult = await this.drainDueHostSchedules({
      now,
      dispatcher,
      limit: remainingHostLimit,
      dispatchOrigin,
      dispatchAuthority,
      shouldContinue,
    });
    return {
      due_count: loopResult.due_count + hostResult.due_count,
      dispatched_count:
        loopResult.dispatched_count + hostResult.dispatched_count,
      skipped_count: loopResult.skipped_count + hostResult.skipped_count,
      failed_count: loopResult.failed_count + hostResult.failed_count,
      runs: [...loopResult.runs, ...hostResult.runs],
      availability: this.getAvailabilityContract(),
    };
  }

  async drainSingleDueSchedule(
    schedule,
    { now, dispatcher, dispatchOrigin, dispatchAuthority, shouldContinue = null }
  ) {
    if (schedule.schedule_kind === HOST_SCHEDULE_KIND) {
      return await this.drainSingleHostSchedule(schedule, {
        now,
        dispatcher,
        dispatchOrigin,
        dispatchAuthority,
        shouldContinue,
      });
    }
    return {
      status: "skipped",
      schedule_id: schedule?.id || null,
      reason: "p59_in_session_loop_db_rows_not_runtime_source",
      storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
      runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
      host_owned_scheduler_db: false,
    };
  }

  async drainSingleSessionLoopDue(
    loopSchedule,
    { now, dispatcher, shouldContinue = null }
  ) {
    if (this.storesClosed) {
      return {
        status: "skipped",
        schedule_id: loopSchedule.definition.id,
        reason: "scheduler_stores_closed",
        post_close_write_blocked: true,
      };
    }
    if (typeof shouldContinue === "function" && !shouldContinue()) {
      return {
        status: "skipped",
        schedule_id: loopSchedule.definition.id,
        reason: "scheduler_runner_stopped",
      };
    }
    const scanNow = normalizeRequiredString(now, "now");
    const checkedAt = latestIsoTimestamp(scanNow, nowIso(this.clock));
    const current = this.sessionLoopService.refreshDueLoopForDispatch(
      loopSchedule,
      { now: checkedAt }
    );
    if (!current) {
      return {
        status: "skipped",
        schedule_id: loopSchedule.definition.id,
        reason: "loop_occurrence_superseded",
      };
    }
    const { runtime, definition, state } = current;
    const serializedSchedule = this.sessionLoopService.serializeForFeedback({
      definition,
      runtime,
    });
    const sessionState = normalizeDispatcherState(
      dispatcher.getSessionState({
        sessionId: runtime.host_session_id,
        schedule: serializedSchedule,
      })
    );
    if (!sessionState.available || sessionState.busy) {
      const busyObservedAt = latestIsoTimestamp(checkedAt, nowIso(this.clock));
      if (this.storesClosed) {
        return {
          status: "skipped",
          schedule_id: definition.id,
          reason: "scheduler_stores_closed",
          post_close_write_blocked: true,
        };
      }
      const skipped = this.sessionLoopService.recordSkipped({
        runtime,
        definition,
        state,
        triggeredAt: busyObservedAt,
        reason: sessionState.reason || "session_busy",
      });
      return {
        status: "skipped",
        schedule_id: definition.id,
        next_run_at: skipped.next_run_at,
        retry_at: skipped.pending_occurrence?.retry_at || null,
        occurrence_id: skipped.pending_occurrence?.occurrence_id || null,
        observed_at: busyObservedAt,
        recheck_ms: this.recheckMs,
        reason: skipped.last_error,
        storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
        runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
      };
    }
    if (!state.pending_occurrence) {
      throw new Error("Due Loop is missing its durable occurrence authority");
    }
    if (this.storesClosed) {
      return {
        status: "skipped",
        schedule_id: definition.id,
        reason: "scheduler_stores_closed",
        post_close_write_blocked: true,
      };
    }
    if (typeof shouldContinue === "function" && !shouldContinue()) {
      return {
        status: "skipped",
        schedule_id: definition.id,
        reason: "scheduler_runner_stopped",
      };
    }
    const occurrenceId = state.pending_occurrence.occurrence_id;
    const messageId = state.pending_occurrence.message_id;
    const dispatchStartedAt = latestIsoTimestamp(checkedAt, nowIso(this.clock));
    try {
      this.sessionLoopService.recordExecutionStarted({
        runtime,
        definition,
        state,
        triggeredAt: dispatchStartedAt,
      });
      const queuedMessage = await dispatcher.dispatchLoopMatrixEvent({
        sessionId: runtime.host_session_id,
        userId: LOOP_SCHEDULER_USER_ID,
        nickname: LOOP_SCHEDULER_NICKNAME,
        text: definition.command_text,
        messageId,
        schedule: serializedSchedule,
        triggeredAt: dispatchStartedAt,
      });
      const matrixEventId =
        typeof queuedMessage?.event_id === "string" &&
        queuedMessage.event_id.trim()
          ? queuedMessage.event_id.trim()
          : null;
      if (
        !queuedMessage ||
        queuedMessage.delivered === false ||
        !matrixEventId
      ) {
        throw new Error("Loop Matrix append did not commit an event");
      }
      // Guard 2: once Matrix committed an event_id, allow finalization even
      // after runner.stop() as long as stores have not been closed yet.
      if (this.storesClosed) {
        return {
          status: "skipped",
          schedule_id: definition.id,
          occurrence_id: occurrenceId,
          matrix_event_id: matrixEventId,
          reason: "scheduler_stores_closed",
          post_close_write_blocked: true,
        };
      }
      const committedAt = latestIsoTimestamp(
        dispatchStartedAt,
        nowIso(this.clock)
      );
      const dispatchedMessageId =
        typeof queuedMessage?.id === "string" && queuedMessage.id.trim()
          ? queuedMessage.id.trim()
          : typeof queuedMessage?.message_id === "string" &&
            queuedMessage.message_id.trim()
          ? queuedMessage.message_id.trim()
          : matrixEventId;
      const nextRunAt =
        state.enabled === true && state.cadence_anchor_at
          ? this.sessionLoopService.computeNextRunAtAfter({
              definition,
              state,
              after: committedAt,
            })
          : null;
      const committedState = this.sessionLoopService.recordDispatched({
        runtime,
        definition,
        state,
        occurrenceId,
        triggeredAt: committedAt,
        nextRunAt,
        dispatchedMessageId,
        matrixEventId,
      });
      this.onSessionLoopRunRecorded(runtime.host_session_id);
      recordLoopRunTelemetry(
        occurrenceId,
        Number(state?.pending_occurrence?.attempt_count || 1),
        "dispatched"
      );
      return {
        status: "dispatched",
        schedule_id: definition.id,
        run_id: `runtime_${messageId}`,
        occurrence_id: occurrenceId,
        dispatched_message_id: dispatchedMessageId,
        next_run_at: committedState.next_run_at,
        trigger_basis: "durable_cadence_anchor",
        host_dispatch_path: SESSION_LOOP_DUE_DISPATCH_PATH,
        matrix_event_id: matrixEventId,
        matrix_room_id: queuedMessage?.matrix_room_id || null,
        matrix_committed_at: committedAt,
        provider_delivery: queuedMessage?.provider_delivery || null,
        provider_delivery_attempted:
          queuedMessage?.provider_delivery_attempted ?? null,
        storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
        runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
      };
    } catch (err) {
      if (this.storesClosed) {
        return {
          status: "failed",
          schedule_id: definition.id,
          occurrence_id: occurrenceId,
          error: err.message || String(err),
          reason: "scheduler_stores_closed",
          post_close_write_blocked: true,
        };
      }
      const failedAt = latestIsoTimestamp(
        dispatchStartedAt,
        nowIso(this.clock)
      );
      const failed = this.sessionLoopService.recordFailed({
        runtime,
        definition,
        state,
        occurrenceId,
        triggeredAt: failedAt,
        reason: err.message || String(err),
      });
      this.onSessionLoopRunRecorded(runtime.host_session_id);
      recordLoopRunTelemetry(
        failed.pending_occurrence?.occurrence_id || occurrenceId,
        Number(
          failed.pending_occurrence?.attempt_count ||
            state?.pending_occurrence?.attempt_count ||
            1
        ),
        "failed"
      );
      return {
        status: "failed",
        schedule_id: definition.id,
        occurrence_id:
          failed.pending_occurrence?.occurrence_id || occurrenceId,
        error: failed.last_error,
        failed_at: failedAt,
        next_run_at: failed.next_run_at,
        retry_at: failed.pending_occurrence?.retry_at || null,
        storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
        runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
      };
    }
  }

  async drainSingleHostSchedule(
    schedule,
    { now, dispatcher, dispatchOrigin, dispatchAuthority, shouldContinue = null }
  ) {
    if (this.storesClosed) {
      return {
        status: "skipped",
        schedule_id: schedule.id,
        reason: "scheduler_stores_closed",
        post_close_write_blocked: true,
      };
    }
    if (typeof shouldContinue === "function" && !shouldContinue()) {
      return {
        status: "skipped",
        schedule_id: schedule.id,
        reason: "scheduler_runner_stopped",
      };
    }
    const triggeredAt = normalizeRequiredString(now, "now");
    const effectiveNow = latestIsoTimestamp(triggeredAt, nowIso(this.clock));
    const portable = this.isPortableHostSchedule(schedule);
    // R3 §3.3: always re-read current definition/revision/enabled/due before claim.
    if (portable) {
      this.portableDefinitionStore.invalidateScheduleCache?.();
      const current = this.portableDefinitionStore.getSchedule(schedule.id);
      if (!current) {
        return {
          status: "skipped",
          schedule_id: schedule.id,
          reason: "schedule_deleted_before_claim",
        };
      }
      if (
        !scheduleWindowAllowsRun(current, triggeredAt) ||
        !scheduleWindowAllowsRun(current, effectiveNow)
      ) {
        return {
          status: "skipped",
          schedule_id: current.id,
          reason: "outside_schedule_window",
        };
      }
      if (
        current.status !== "active" ||
        current.metadata?.effective_enabled === false
      ) {
        return {
          status: "skipped",
          schedule_id: current.id,
          reason: "schedule_not_active_before_claim",
        };
      }
      if (!current.next_run_at || current.next_run_at > effectiveNow) {
        return {
          status: "skipped",
          schedule_id: current.id,
          reason: "schedule_not_due_before_claim",
        };
      }
      schedule = current;
    } else {
      const current = this.portableDefinitionStore.getSchedule(schedule.id);
      if (current) schedule = current;
    }
    if (
      !scheduleWindowAllowsRun(schedule, triggeredAt) ||
      !scheduleWindowAllowsRun(schedule, effectiveNow)
    ) {
      return {
        status: "skipped",
        schedule_id: schedule.id,
        reason: "outside_schedule_window",
      };
    }
    const claimedPortableHash = portable
      ? schedule.metadata?.portable_definition_hash || null
      : null;
    const targetBinding = getTargetBindingFromMetadata(schedule);
    assertOutsideSchedulerTargetBindingAllowed(targetBinding);
    const dispatchPlan = getHostScheduleDispatchPlan(targetBinding);
    const dispatchHostSchedule = dispatcher?.[dispatchPlan.methodName];
    if (typeof dispatchHostSchedule !== "function") {
      return this.recordHostScheduleFailedRun(schedule, {
        triggeredAt: effectiveNow,
        reason: dispatchPlan.unavailableReason,
        logSummary: dispatchPlan.unavailableLogSummary,
        dispatchOrigin,
        dispatchAuthority,
        hostDispatchPath: dispatchPlan.pendingPath,
      });
    }
    if (this.storesClosed) {
      return {
        status: "skipped",
        schedule_id: schedule.id,
        reason: "scheduler_stores_closed",
        post_close_write_blocked: true,
      };
    }
    if (typeof shouldContinue === "function" && !shouldContinue()) {
      return {
        status: "skipped",
        schedule_id: schedule.id,
        reason: "scheduler_runner_stopped",
      };
    }
    // P876 V3-03/04: preserve scheduled_for as the original due deadline, but sample the
    // actual per-row claim clock right when this serial job is claimed.
    const claimedAt = latestIsoTimestamp(effectiveNow, nowIso(this.clock));
    const messageId = buildHostScheduleMessageId(schedule, claimedAt);
    const run = this.store.createScheduleRun({
      scheduleId: schedule.id,
      scheduledFor: schedule.next_run_at || triggeredAt,
      claimedAt,
      status: "claimed",
      metadata: {
        trigger_type: "scheduled",
        outcome: "running",
        claimed_schedule_identity: {
          schedule_id: schedule.id,
          agent_id: schedule.agent_id,
          ...(claimedPortableHash
            ? { portable_definition_hash: claimedPortableHash }
            : {}),
        },
        claimed_target_binding: structuredClone(targetBinding),
        trigger_basis: "schedule_rule_after_actual_trigger_time",
        actual_triggered_at: claimedAt,
        run_timeout_seconds: schedule.run_timeout_seconds,
        run_timeout_source: schedule.run_timeout_source,
        ...buildHostScheduleDispatchProvenance({
          dispatchOrigin,
          dispatchAuthority,
          hostDispatchPath: dispatchPlan.pendingPath,
        }),
        target_kind: targetBinding.kind,
        live_run_row: true,
        ...getHostScheduleDispatchMetadata(dispatchPlan),
      },
    });
    const mailCapability = this.createRunScopedMailCapability({
      schedule,
      run,
      targetBinding,
      triggerType: "scheduled",
    });
    const claimedMetadata = {
      ...run.metadata,
      ...(mailCapability
        ? { mail_capability: mailCapability.metadata }
        : {}),
    };
    if (mailCapability) {
      this.store.updateScheduleRun(run.id, {
        status: "claimed",
        metadata: claimedMetadata,
      });
    }
    try {
      const provider = getHostScheduleTargetProvider(targetBinding);
      const scheduleName = hostScheduleDisplayName(schedule);
      let providerUnavailableMessage;
      const providerRun = await this.withProviderRun(async () => {
        // Guard 1 after providerUpdateFinished wait
        if (
          this.storesClosed ||
          (typeof shouldContinue === "function" && !shouldContinue())
        ) {
          return {
            ok: false,
            provider,
            cancelled_before_spawn: true,
            signal: "cancelled",
            error_summary: "scheduler_runner_stopped_before_spawn",
            log_summary: "Host scheduler stopped before provider spawn",
            completed_at: nowIso(this.clock),
            provider_process_exited: true,
          };
        }
        const installation = provider && this.getProviderInstallation
          ? await this.getProviderInstallation(provider)
          : null;
        // Guard 1 after getProviderInstallation await
        if (
          this.storesClosed ||
          (typeof shouldContinue === "function" && !shouldContinue())
        ) {
          return {
            ok: false,
            provider,
            cancelled_before_spawn: true,
            signal: "cancelled",
            error_summary: "scheduler_runner_stopped_before_spawn",
            log_summary: "Host scheduler stopped before provider spawn",
            completed_at: nowIso(this.clock),
            provider_process_exited: true,
          };
        }
        if (installation?.state === "not_installed") {
          providerUnavailableMessage = `Scheduled run ${scheduleName} failed: ${providerDisplayName(provider)} is not installed on this Host. Reinstall it or edit the schedule to use another provider.`;
          return {
            ok: false,
            provider,
            error_summary: providerUnavailableMessage,
            log_summary: providerUnavailableMessage,
            provider_installation: installation,
            completed_at: latestIsoTimestamp(claimedAt, nowIso(this.clock)),
          };
        }
        return dispatchHostSchedule.call(dispatcher, {
          schedule,
          targetBinding,
          text: schedule.input_text,
          messageId,
          runId: run.id,
          mailCapability,
          shouldContinue,
        });
      });
      // Guard 2: block all post-close writes once storesClosed is true;
      // before close, finalize already-returned runs even if runner.stop() ran.
      if (this.storesClosed) {
        return {
          status: "skipped",
          schedule_id: schedule.id,
          run_id: run.id,
          reason: "scheduler_stores_closed",
          post_close_write_blocked: true,
        };
      }
      const safeProviderRun = this.redactProviderRunWithMailCapability(
        providerRun,
        mailCapability
      );
      if (safeProviderRun?.cancelled_before_spawn === true) {
        const canceledRun = this.store.updateScheduleRun(run.id, {
          completedAt: safeProviderRun?.completed_at || nowIso(this.clock),
          status: "canceled",
          error: safeProviderRun.error_summary || "scheduler_runner_stopped_before_spawn",
          metadata: {
            ...claimedMetadata,
            outcome: "canceled",
            failure_reason:
              safeProviderRun.error_summary || "scheduler_runner_stopped_before_spawn",
          },
        });
        this.recordHostScheduleProviderRunLog(canceledRun, safeProviderRun);
        return {
          status: "skipped",
          schedule_id: schedule.id,
          run_id: canceledRun.id,
          reason: "scheduler_runner_stopped_before_spawn",
        };
      }
      if (safeProviderRun?.ok !== true) {
        const timedOut =
          safeProviderRun?.signal === "timeout" ||
          safeProviderRun?.error_summary === "scheduler_provider_run_timed_out";
        const reason =
          safeProviderRun?.log_summary ||
          safeProviderRun?.error_summary ||
          (dispatchPlan.transientAcp
            ? "scheduler_acp_transient_run_failed"
            : "scheduler_direct_provider_run_failed");
        const nextRunAt = this.computeNextHostScheduleRun(schedule, claimedAt);
        const statusAfter = nextRunAt || schedule.end_at ? "active" : "stopped";
        const failedRun = this.store.updateScheduleRun(run.id, {
          completedAt:
            safeProviderRun?.completed_at ||
            latestIsoTimestamp(claimedAt, nowIso(this.clock)),
          status: timedOut ? "timed_out" : "failed",
          error: reason,
          metadata: {
            ...claimedMetadata,
            failure_reason: reason,
            ...(mailCapability
              ? { mail_capability: mailCapability.metadata }
              : {}),
            next_run_at: nextRunAt,
            missed_run_policy: "skip_without_catch_up",
            catch_up_burst: false,
            no_spin: true,
            ...buildProviderRunMetadata({
              providerRun: safeProviderRun,
              triggerType: "scheduled",
              targetBinding,
              dispatchOrigin,
              dispatchAuthority,
              hostDispatchPath: dispatchPlan.defaultPath,
              fallbackLogSummary:
                dispatchPlan.transientAcp
                  ? "Host scheduler transient ACP run failed; no spin retry"
                  : "Host scheduler direct provider run failed; no spin retry",
              extra: {
                ...getHostScheduleDispatchMetadata(dispatchPlan),
                missed_run_policy: "skip_without_catch_up",
                catch_up_burst: false,
                no_spin: true,
              },
            }),
          },
        });
        this.recordHostScheduleProviderRunLog(failedRun, safeProviderRun);
        recordHostScheduleRunTelemetry(failedRun.id, failedRun.status);
        this.sendHostScheduleRunFailureMail({
          schedule, run: failedRun, timedOut, reason, targetBinding, nextRunAt,
          providerError: safeProviderRun?.error_summary,
          missingProvider: providerUnavailableMessage ? providerDisplayName(provider) : undefined,
        });
        if (this.shouldUpdateHostScheduleRuntimeAfterRun(schedule, claimedPortableHash)) {
          this.recordHostScheduleSkip(schedule, {
            triggeredAt: claimedAt,
            nextRunAt,
            status: statusAfter,
            expectedPortableHash: claimedPortableHash,
          });
        }
        return {
          status: timedOut ? "timed_out" : "failed",
          schedule_id: schedule.id,
          run_id: failedRun.id,
          reason,
          next_run_at: nextRunAt,
          no_spin: true,
          catch_up_burst: false,
        };
      }
      const dispatchedMessageId =
        typeof safeProviderRun?.message_id === "string" &&
        safeProviderRun.message_id.trim()
          ? safeProviderRun.message_id.trim()
          : messageId;
      const nextRunAt = this.computeNextHostScheduleRun(schedule, claimedAt);
      const statusAfter = nextRunAt || schedule.end_at ? "active" : "stopped";
      const completedRun = this.store.updateScheduleRun(run.id, {
        completedAt:
          safeProviderRun?.completed_at ||
          latestIsoTimestamp(claimedAt, nowIso(this.clock)),
        status: "dispatched",
        dispatchedMessageId,
        metadata: {
          ...claimedMetadata,
          trigger_basis: "schedule_rule_after_actual_trigger_time",
          actual_triggered_at: claimedAt,
          next_run_at: nextRunAt,
          ...(mailCapability
            ? { mail_capability: mailCapability.metadata }
            : {}),
          target_kind: targetBinding.kind,
          ...buildProviderRunMetadata({
            providerRun: safeProviderRun,
            triggerType: "scheduled",
            targetBinding,
            dispatchOrigin,
            dispatchAuthority,
            hostDispatchPath: dispatchPlan.defaultPath,
            fallbackLogSummary:
              dispatchPlan.transientAcp
                ? "Completed Host schedule through transient ACP provider runner"
                : "Dispatched Host schedule through direct provider runner",
            extra: {
              ...getHostScheduleDispatchMetadata(dispatchPlan),
              missed_run_policy: "skip_without_catch_up",
              catch_up_burst: false,
            },
          }),
        },
      });
      this.recordHostScheduleProviderRunLog(completedRun, safeProviderRun);
      recordHostScheduleRunTelemetry(completedRun.id, "dispatched");
      if (this.shouldUpdateHostScheduleRuntimeAfterRun(schedule, claimedPortableHash)) {
        this.recordHostScheduleDispatch(schedule, {
          triggeredAt: claimedAt,
          nextRunAt,
          dispatchedMessageId,
          status: statusAfter,
          expectedPortableHash: claimedPortableHash,
        });
      }
      return {
        status: "dispatched",
        schedule_id: schedule.id,
        run_id: completedRun.id,
        dispatched_message_id: dispatchedMessageId,
        next_run_at: nextRunAt,
        target_kind: targetBinding.kind,
        trigger_basis: "schedule_rule_after_actual_trigger_time",
        catch_up_burst: false,
      };
    } catch (err) {
      if (this.storesClosed) {
        return {
          status: "failed",
          schedule_id: schedule.id,
          run_id: run.id,
          reason: err.message || String(err),
          post_close_write_blocked: true,
        };
      }
      const reason = err.message || String(err);
      const nextRunAt = this.computeNextHostScheduleRun(schedule, claimedAt);
      const statusAfter = nextRunAt || schedule.end_at ? "active" : "stopped";
      const failedRun = this.store.updateScheduleRun(run.id, {
        completedAt: latestIsoTimestamp(claimedAt, nowIso(this.clock)),
        status: "failed",
        error: reason,
        metadata: {
          ...claimedMetadata,
          trigger_type: "scheduled",
          outcome: "failed",
          failure_reason: reason,
          ...(mailCapability
            ? { mail_capability: mailCapability.metadata }
            : {}),
          next_run_at: nextRunAt,
          missed_run_policy: "skip_without_catch_up",
          catch_up_burst: false,
          no_spin: true,
          target_kind: targetBinding.kind,
          ...buildHostScheduleDispatchProvenance({
            dispatchOrigin,
            dispatchAuthority,
            hostDispatchPath: dispatchPlan.pendingPath,
          }),
          ...getHostScheduleDispatchMetadata(dispatchPlan),
          log_summary: "Host scheduler dispatch failed; no spin retry",
          error_summary: reason,
        },
      });
      this.recordHostScheduleProviderRunLog(failedRun, null);
      recordHostScheduleRunTelemetry(failedRun.id, "failed");
      this.sendHostScheduleRunFailureMail({
        schedule,
        run: failedRun,
        timedOut: false,
        reason,
        targetBinding,
        nextRunAt,
      });
      if (this.shouldUpdateHostScheduleRuntimeAfterRun(schedule, claimedPortableHash)) {
        this.recordHostScheduleSkip(schedule, {
          triggeredAt: claimedAt,
          nextRunAt,
          status: statusAfter,
          expectedPortableHash: claimedPortableHash,
        });
      }
      return {
        status: "failed",
        schedule_id: schedule.id,
        run_id: failedRun.id,
        reason,
        next_run_at: nextRunAt,
        no_spin: true,
        catch_up_burst: false,
      };
    }
  }

  // P605: one Mail per failed or timed-out scheduled run (never for a Test run); a replay of
  // the same run is deduplicated by the Mail idempotency key.
  sendHostScheduleRunFailureMail({ schedule, run, timedOut, reason, targetBinding, nextRunAt, missingProvider, providerError }) {
    if (!this.mailStore) return null;
    const setup = isObjectRecord(targetBinding?.setup_snapshot)
      ? targetBinding.setup_snapshot
      : {};
    const mailResult = this.mailStore.createMailItem({
      ...buildSchedulerFailureMail({
        schedule,
        run,
        timedOut,
        reason,
        providerError,
        provider: getHostScheduleTargetProvider(targetBinding),
        model: normalizeOptionalString(setup.model),
        missingProvider,
        nextRunAt,
      }),
      ...(missingProvider && {
        tags: ["scheduler", "provider_not_installed"],
        metadata: { failure_reason: "scheduler_provider_not_installed", provider: getHostScheduleTargetProvider(targetBinding) },
        idempotencyKey: `scheduler_provider_not_installed:${run.id}`,
      }),
      sourceName: HOST_SCHEDULER_NICKNAME,
      actorType: "scheduler",
      actorId: schedule.id,
    });
    if (mailResult.created) this.onMailCommitted(mailResult.mail);
    return mailResult;
  }

  async runHostScheduleTestForDashboard({
    scheduleId,
    dispatcher,
    now = nowIso(this.clock),
    dispatchOrigin = "direct_scheduler_service_call",
    dispatchAuthority = "unspecified_scheduler_service_caller",
  }) {
    if (!dispatcher) {
      throw new Error("Scheduler test run requires dispatcher");
    }
    if (this.storesClosed) {
      return {
        status: "skipped",
        schedule_id: scheduleId,
        reason: "scheduler_stores_closed",
        post_close_write_blocked: true,
      };
    }
    const schedule = this.requireHostSchedule(scheduleId);
    assertOutsideSchedulerTargetBindingAllowed(
      getTargetBindingFromMetadata(schedule)
    );
    const triggeredAt = normalizeRequiredString(now, "now");
    const targetBinding = getTargetBindingFromMetadata(schedule);
    const dispatchPlan = getHostScheduleDispatchPlan(targetBinding);
    const dispatchHostSchedule = dispatcher?.[dispatchPlan.methodName];
    if (typeof dispatchHostSchedule !== "function") {
      throw new Error(
        dispatchPlan.transientAcp
          ? "Scheduler test run requires transient ACP provider runner"
          : "Scheduler test run requires direct provider runner"
      );
    }
    const messageId = buildHostScheduleMessageId(schedule, triggeredAt);
    const run = this.store.createScheduleRun({
      scheduleId: schedule.id,
      scheduledFor: schedule.next_run_at || triggeredAt,
      claimedAt: triggeredAt,
      status: "claimed",
      metadata: {
        source: "p12_5_dashboard_run_now_test_run",
        trigger_type: "manual_test",
        outcome: "running",
        claimed_schedule_identity: {
          schedule_id: schedule.id,
          agent_id: schedule.agent_id,
        },
        claimed_target_binding: structuredClone(targetBinding),
        trigger_basis: "manual_dashboard_test_run",
        actual_triggered_at: triggeredAt,
        run_timeout_seconds: schedule.run_timeout_seconds,
        run_timeout_source: schedule.run_timeout_source,
        next_run_at_preserved: schedule.next_run_at,
        ...buildHostScheduleDispatchProvenance({
          dispatchOrigin,
          dispatchAuthority,
          hostDispatchPath: dispatchPlan.pendingPath,
        }),
        target_kind: targetBinding.kind,
        ...getHostScheduleDispatchMetadata(dispatchPlan),
        bounded_test_run: true,
        live_run_row: true,
      },
    });
    const mailCapability = this.createRunScopedMailCapability({
      schedule,
      run,
      targetBinding,
      triggerType: "manual_test",
    });
    const claimedMetadata = {
      ...run.metadata,
      ...(mailCapability
        ? { mail_capability: mailCapability.metadata }
        : {}),
    };
    if (mailCapability) {
      this.store.updateScheduleRun(run.id, {
        status: "claimed",
        metadata: claimedMetadata,
      });
    }
    try {
      const providerRun = await this.withProviderRun(() => dispatchHostSchedule.call(dispatcher, {
        schedule,
        targetBinding,
        text: schedule.input_text,
        messageId,
        runId: run.id,
        mailCapability,
      }));
      // Guard 2 (P876 audit fix): block all post-close DB/state writes on late-settling
      // manual Test Run promises after markClosingStores()/close().
      if (this.storesClosed) {
        return {
          status: "skipped",
          schedule_id: schedule.id,
          run_id: run.id,
          reason: "scheduler_stores_closed",
          post_close_write_blocked: true,
        };
      }
      const safeProviderRun = this.redactProviderRunWithMailCapability(
        providerRun,
        mailCapability
      );
      if (safeProviderRun?.ok !== true) {
        const timedOut =
          safeProviderRun?.signal === "timeout" ||
          safeProviderRun?.error_summary === "scheduler_provider_run_timed_out";
        const reason =
          safeProviderRun?.log_summary ||
          safeProviderRun?.error_summary ||
          (dispatchPlan.transientAcp
            ? "scheduler_acp_transient_run_failed"
            : "scheduler_direct_provider_run_failed");
        const failedRun = this.store.updateScheduleRun(run.id, {
          completedAt: safeProviderRun?.completed_at || triggeredAt,
          status: timedOut ? "timed_out" : "failed",
          error: reason,
          metadata: {
            ...claimedMetadata,
            source: "p12_5_dashboard_run_now_test_run",
            failure_reason: reason,
            ...(mailCapability
              ? { mail_capability: mailCapability.metadata }
              : {}),
            next_run_at_preserved: schedule.next_run_at,
            missed_run_policy: "skip_without_catch_up",
            catch_up_burst: false,
            bounded_test_run: true,
            no_spin: true,
            ...buildProviderRunMetadata({
              providerRun: safeProviderRun,
              triggerType: "manual_test",
              targetBinding,
              dispatchOrigin,
              dispatchAuthority,
              hostDispatchPath: dispatchPlan.defaultPath,
              fallbackLogSummary:
                dispatchPlan.transientAcp
                  ? "Host scheduler dashboard transient ACP run failed; no spin retry"
                  : "Host scheduler dashboard test run direct provider run failed; no spin retry",
              extra: {
                ...getHostScheduleDispatchMetadata(dispatchPlan),
                bounded_test_run: true,
              },
            }),
          },
        });
        this.recordHostScheduleProviderRunLog(failedRun, safeProviderRun);
        recordSchedulerTestRunTelemetry(
          failedRun.id,
          timedOut ? "test_run_timed_out" : "test_run_failed"
        );
        if (this.portableDefinitionStore.getSchedule(schedule.id)) {
          this.recordHostScheduleSkip(schedule, {
            triggeredAt,
            nextRunAt: schedule.next_run_at,
          status: testRunKeptRuntimeStatus(schedule),
          });
        }
        const retainedSchedule =
          this.portableDefinitionStore.getSchedule(schedule.id);
        return {
          status: timedOut ? "test_run_timed_out" : "test_run_failed",
          schedule_id: schedule.id,
          run: {
            status: timedOut ? "timed_out" : "failed",
            schedule_id: schedule.id,
            run_id: failedRun.id,
            reason,
            next_run_at_preserved: schedule.next_run_at,
            bounded_test_run: true,
            no_spin: true,
            catch_up_burst: false,
          },
          schedule: retainedSchedule
            ? this.serializeHostScheduleForDashboardUi(retainedSchedule)
            : null,
          schedule_deleted_during_run: !retainedSchedule,
          dispatch_queued: false,
          ...getHostScheduleDispatchMetadata(dispatchPlan),
          bounded_test_run: true,
        };
      }
      const dispatchedMessageId =
        typeof safeProviderRun?.message_id === "string" &&
        safeProviderRun.message_id.trim()
          ? safeProviderRun.message_id.trim()
          : messageId;
      const completedRun = this.store.updateScheduleRun(run.id, {
        completedAt: safeProviderRun?.completed_at || triggeredAt,
        status: "dispatched",
        dispatchedMessageId,
        metadata: {
          ...claimedMetadata,
          source: "p12_5_dashboard_run_now_test_run",
          trigger_basis: "manual_dashboard_test_run",
          actual_triggered_at: triggeredAt,
          next_run_at_preserved: schedule.next_run_at,
          ...(mailCapability
            ? { mail_capability: mailCapability.metadata }
            : {}),
          target_kind: targetBinding.kind,
          ...buildProviderRunMetadata({
            providerRun: safeProviderRun,
            triggerType: "manual_test",
            targetBinding,
            dispatchOrigin,
            dispatchAuthority,
            hostDispatchPath: dispatchPlan.defaultPath,
            fallbackLogSummary:
              dispatchPlan.transientAcp
                ? "Dashboard test run completed through transient ACP provider runner"
                : "Dashboard test run dispatched Host schedule through direct provider runner",
            extra: {
              ...getHostScheduleDispatchMetadata(dispatchPlan),
              bounded_test_run: true,
            },
          }),
        },
      });
      this.recordHostScheduleProviderRunLog(completedRun, safeProviderRun);
      recordSchedulerTestRunTelemetry(completedRun.id, "test_run_dispatched");
      if (this.portableDefinitionStore.getSchedule(schedule.id)) {
        this.recordHostScheduleDispatch(schedule, {
          triggeredAt,
          nextRunAt: schedule.next_run_at,
          status: testRunKeptRuntimeStatus(schedule),
          dispatchedMessageId,
        });
      }
      const retainedSchedule =
        this.portableDefinitionStore.getSchedule(schedule.id);
      return {
        status: "test_run_dispatched",
        schedule_id: schedule.id,
        run: {
          status: "dispatched",
          schedule_id: schedule.id,
          run_id: completedRun.id,
          dispatched_message_id: dispatchedMessageId,
          target_kind: targetBinding.kind,
          trigger_basis: "manual_dashboard_test_run",
          next_run_at_preserved: schedule.next_run_at,
          ...getHostScheduleDispatchMetadata(dispatchPlan),
          bounded_test_run: true,
        },
        schedule: retainedSchedule
          ? this.serializeHostScheduleForDashboardUi(retainedSchedule)
          : null,
        schedule_deleted_during_run: !retainedSchedule,
        dispatch_queued: true,
        ...getHostScheduleDispatchMetadata(dispatchPlan),
        bounded_test_run: true,
      };
    } catch (err) {
      if (this.storesClosed) {
        return {
          status: "test_run_failed",
          schedule_id: schedule.id,
          run_id: run.id,
          reason: err.message || String(err),
          post_close_write_blocked: true,
        };
      }
      const reason = err.message || String(err);
      const failedRun = this.store.updateScheduleRun(run.id, {
        completedAt: triggeredAt,
        status: "failed",
        error: reason,
        metadata: {
          ...claimedMetadata,
          source: "p12_5_dashboard_run_now_test_run",
          trigger_type: "manual_test",
          outcome: "failed",
          failure_reason: reason,
          ...(mailCapability
            ? { mail_capability: mailCapability.metadata }
            : {}),
          next_run_at_preserved: schedule.next_run_at,
          missed_run_policy: "skip_without_catch_up",
          catch_up_burst: false,
          bounded_test_run: true,
          no_spin: true,
          target_kind: targetBinding.kind,
          ...buildHostScheduleDispatchProvenance({
            dispatchOrigin,
            dispatchAuthority,
            hostDispatchPath: dispatchPlan.pendingPath,
          }),
          ...getHostScheduleDispatchMetadata(dispatchPlan),
          log_summary:
            "Host scheduler dashboard test run dispatch failed; no spin retry",
          error_summary: reason,
        },
      });
      this.recordHostScheduleProviderRunLog(failedRun, null);
      recordSchedulerTestRunTelemetry(failedRun.id, "test_run_failed");
      if (this.portableDefinitionStore.getSchedule(schedule.id)) {
        this.recordHostScheduleSkip(schedule, {
          triggeredAt,
          nextRunAt: schedule.next_run_at,
          status: testRunKeptRuntimeStatus(schedule),
        });
      }
      const retainedSchedule =
        this.portableDefinitionStore.getSchedule(schedule.id);
      return {
        status: "test_run_failed",
        schedule_id: schedule.id,
        run: {
          status: "failed",
          schedule_id: schedule.id,
          run_id: failedRun.id,
          reason,
          next_run_at_preserved: schedule.next_run_at,
          bounded_test_run: true,
          no_spin: true,
          catch_up_burst: false,
        },
        schedule: retainedSchedule
          ? this.serializeHostScheduleForDashboardUi(retainedSchedule)
          : null,
        schedule_deleted_during_run: !retainedSchedule,
        dispatch_queued: false,
        ...getHostScheduleDispatchMetadata(dispatchPlan),
        bounded_test_run: true,
      };
    }
  }

  recordHostScheduleTestFailure(
    schedule,
    {
      triggeredAt,
      reason,
      logSummary,
      providerRun = null,
      dispatchOrigin = "direct_scheduler_service_call",
      dispatchAuthority = "unspecified_scheduler_service_caller",
      hostDispatchPath = "schedulerDashboardTestRun.failed_before_dispatch",
    }
  ) {
    const targetBinding = getTargetBindingFromMetadata(schedule);
    const run = this.store.createScheduleRun({
      scheduleId: schedule.id,
      scheduledFor: schedule.next_run_at || triggeredAt,
      claimedAt: triggeredAt,
      completedAt: triggeredAt,
      status: "failed",
      error: reason,
      metadata: {
        source: "p12_5_dashboard_run_now_test_run",
        failure_reason: reason,
        next_run_at_preserved: schedule.next_run_at,
        missed_run_policy: "skip_without_catch_up",
        catch_up_burst: false,
        bounded_test_run: true,
        no_spin: true,
        ...(providerRun
          ? buildProviderRunMetadata({
              providerRun,
              triggerType: "manual_test",
              targetBinding,
              dispatchOrigin,
              dispatchAuthority,
              hostDispatchPath,
              fallbackLogSummary: logSummary,
              extra: {
                direct_provider_run: true,
                bounded_test_run: true,
              },
            })
          : {
              ...buildHostScheduleDispatchProvenance({
                dispatchOrigin,
                dispatchAuthority,
                hostDispatchPath,
              }),
              trigger_type: "manual_test",
              outcome: "failed",
              log_summary: logSummary,
              error_summary: reason,
            }),
      },
    });
    this.recordHostScheduleProviderRunLog(run, providerRun);
    this.recordHostScheduleSkip(schedule, {
      triggeredAt,
      nextRunAt: schedule.next_run_at,
          status: testRunKeptRuntimeStatus(schedule),
    });
    return {
      status: "failed",
      schedule_id: schedule.id,
      run_id: run.id,
      reason,
      next_run_at_preserved: schedule.next_run_at,
      bounded_test_run: true,
      no_spin: true,
      catch_up_burst: false,
    };
  }

  createRunScopedMailCapability({ schedule, run, targetBinding, triggerType }) {
    if (!this.mailStore) return null;
    const hostOrigin = normalizeRequiredString(
      this.getHostOrigin(),
      "OYSTERUN_HOST_ORIGIN"
    );
    const oysterunCliBin = ensureHostOysterunCliLauncher();
    const { token, grant } = this.mailStore.createCapabilityGrant({
      grantKind: "scheduler_run",
      actorType: "scheduler",
      actorId: schedule.id,
      recipientUserId: DEFAULT_HOST_APP_USER_ID,
      scheduleId: schedule.id,
      scheduleRunId: run.id,
      agentId: schedule.agent_id,
      scopes: HOST_PRODUCT_CAPABILITY_SCOPES,
      constraints: {
        trigger_type: triggerType,
        target_kind: targetBinding?.kind || null,
      },
    });
    return {
      env: {
        OYSTERUN_HOST_ORIGIN: hostOrigin,
        OYSTERUN_CLI_HOST_BINDING: JSON.stringify(this.getHostBinding()) || "",
        OYSTERUN_CAPABILITY_TOKEN: token,
        OYSTERUN_MAIL_WRITE_TOKEN: token,
        OYSTERUN_SCHEDULE_ID: schedule.id,
        OYSTERUN_SCHEDULE_RUN_ID: run.id,
        OYSTERUN_AGENT_ID: schedule.agent_id,
        OYSTERUN_CLI_BIN: oysterunCliBin,
        OYSTERUN_SESSION_ID: "",
        OYSTERUN_DASHBOARD_TOKEN: "",
        OYSTERUN_DASHBOARD_USERNAME: "",
        OYSTERUN_DASHBOARD_PASSWORD: "",
        OYSTERUN_DASHBOARD_BOOTSTRAP_TOKEN: "",
        OYSTERUN_CLI_PROFILE_PATH: "",
      },
      redactionValues: [token],
      metadata: {
        grant_kind: grant.grant_kind,
        token_hash: grant.token_hash,
        scopes: grant.scopes,
        recipient_user_id: grant.recipient_user_id,
        schedule_id: grant.schedule_id,
        schedule_run_id: grant.schedule_run_id,
        agent_id: grant.agent_id,
        expires_at: grant.expires_at,
        env_vars: [
          "OYSTERUN_HOST_ORIGIN",
          "OYSTERUN_CLI_HOST_BINDING",
          "OYSTERUN_CAPABILITY_TOKEN",
          "OYSTERUN_MAIL_WRITE_TOKEN",
          "OYSTERUN_SCHEDULE_ID",
          "OYSTERUN_SCHEDULE_RUN_ID",
          "OYSTERUN_AGENT_ID",
          "OYSTERUN_CLI_BIN",
        ],
        cleared_inherited_env_vars: [
          "OYSTERUN_SESSION_ID",
          "OYSTERUN_DASHBOARD_TOKEN",
          "OYSTERUN_DASHBOARD_USERNAME",
          "OYSTERUN_DASHBOARD_PASSWORD",
          "OYSTERUN_DASHBOARD_BOOTSTRAP_TOKEN",
          "OYSTERUN_CLI_PROFILE_PATH",
        ],
        raw_token_returned: false,
        raw_token_persisted: false,
        env_token_redacted: true,
      },
    };
  }

  redactProviderRunWithMailCapability(providerRun, mailCapability) {
    if (!providerRun || !mailCapability?.redactionValues?.length) {
      return providerRun;
    }
    const tokens = mailCapability.redactionValues;
    return {
      ...providerRun,
      stdout: redactTextForTokens(providerRun.stdout, tokens),
      stderr: redactTextForTokens(providerRun.stderr, tokens),
      log_summary: redactTextForTokens(providerRun.log_summary, tokens),
      error_summary: redactTextForTokens(providerRun.error_summary, tokens),
      ...(typeof providerRun.provider_response === "string"
        ? { provider_response: redactTextForTokens(providerRun.provider_response, tokens) }
        : {}),
      redacted_sensitive_env: true,
    };
  }

  computeNextHostScheduleRun(schedule, triggeredAt) {
    const rule = getScheduleRuleFromMetadata(schedule);
    return nextScheduleRunInWindow(rule, schedule, triggeredAt);
  }

  isPortableHostSchedule(schedule) {
    return (
      schedule?.schedule_kind === HOST_SCHEDULE_KIND &&
      schedule?.metadata?.storage_owner === PORTABLE_SCHEDULER_STORAGE_OWNER
    );
  }

  shouldUpdateHostScheduleRuntimeAfterRun(schedule, claimedPortableHash = null) {
    if (!this.isPortableHostSchedule(schedule)) {
      return Boolean(this.portableDefinitionStore.getSchedule(schedule.id));
    }
    this.portableDefinitionStore.invalidateScheduleCache?.();
    const current = this.portableDefinitionStore.getSchedule(schedule.id);
    if (!current) return false;
    if (
      claimedPortableHash &&
      current.metadata?.portable_definition_hash !== claimedPortableHash
    ) {
      return false;
    }
    if (
      current.metadata?.effective_enabled === false ||
      current.status !== "active"
    ) {
      return false;
    }
    return true;
  }

  recordHostScheduleDispatch(
    schedule,
    {
      triggeredAt,
      nextRunAt,
      dispatchedMessageId,
      status = null,
      expectedPortableHash = null,
    }
  ) {
    if (this.isPortableHostSchedule(schedule)) {
      return this.portableDefinitionStore.recordScheduleDispatch(schedule.id, {
        triggeredAt,
        nextRunAt,
        dispatchedMessageId,
        status,
        expectedPortableHash,
      });
    }
    return this.store.recordScheduleDispatch(schedule.id, {
      triggeredAt,
      nextRunAt,
      dispatchedMessageId,
      status,
    });
  }

  recordHostScheduleSkip(
    schedule,
    { triggeredAt, nextRunAt, status = null, expectedPortableHash = null }
  ) {
    if (this.isPortableHostSchedule(schedule)) {
      return this.portableDefinitionStore.recordScheduleSkip(schedule.id, {
        triggeredAt,
        nextRunAt,
        status,
        expectedPortableHash,
      });
    }
    return this.store.recordScheduleSkip(schedule.id, {
      triggeredAt,
      nextRunAt,
      status,
    });
  }

  recordSkippedRun(schedule, { triggeredAt, reason }) {
    const recheckMs = Math.min(
      schedule.interval_ms || this.recheckMs,
      this.recheckMs
    );
    const nextRunAt = addMilliseconds(triggeredAt, recheckMs);
    const run = this.store.createScheduleRun({
      scheduleId: schedule.id,
      scheduledFor: schedule.next_run_at || triggeredAt,
      claimedAt: triggeredAt,
      completedAt: triggeredAt,
      status: "skipped",
      error: reason,
      metadata: {
        skip_reason: reason,
        recheck_ms: recheckMs,
        next_run_at: nextRunAt,
      },
    });
    this.recordHostScheduleSkip(schedule, {
      triggeredAt,
      nextRunAt,
    });
    return {
      status: "skipped",
      schedule_id: schedule.id,
      run_id: run.id,
      reason,
      next_run_at: nextRunAt,
      recheck_ms: recheckMs,
    };
  }

  recordHostScheduleFailedRun(
    schedule,
    {
      triggeredAt,
      reason,
      logSummary,
      providerRun = null,
      triggerType = "scheduled",
      dispatchOrigin = "direct_scheduler_service_call",
      dispatchAuthority = "unspecified_scheduler_service_caller",
      hostDispatchPath = "schedulerHostDispatch.failed_before_dispatch",
    }
  ) {
    const targetBinding = getTargetBindingFromMetadata(schedule);
    const nextRunAt = this.computeNextHostScheduleRun(schedule, triggeredAt);
    const statusAfter = nextRunAt || schedule.end_at ? "active" : "stopped";
    const run = this.store.createScheduleRun({
      scheduleId: schedule.id,
      scheduledFor: schedule.next_run_at || triggeredAt,
      claimedAt: triggeredAt,
      completedAt: triggeredAt,
      status: "failed",
      error: reason,
      metadata: {
        failure_reason: reason,
        next_run_at: nextRunAt,
        missed_run_policy: "skip_without_catch_up",
        catch_up_burst: false,
        no_spin: true,
        ...(providerRun
          ? buildProviderRunMetadata({
              providerRun,
              triggerType,
              targetBinding,
              dispatchOrigin,
              dispatchAuthority,
              hostDispatchPath,
              fallbackLogSummary: logSummary,
              extra: {
                missed_run_policy: "skip_without_catch_up",
                catch_up_burst: false,
                no_spin: true,
              },
            })
          : {
              ...buildHostScheduleDispatchProvenance({
                dispatchOrigin,
                dispatchAuthority,
                hostDispatchPath,
              }),
              trigger_type: triggerType,
              outcome: "failed",
              log_summary: logSummary,
              error_summary: reason,
            }),
      },
    });
    this.recordHostScheduleProviderRunLog(run, providerRun);
    this.recordHostScheduleSkip(schedule, {
      triggeredAt,
      nextRunAt,
      status: statusAfter,
    });
    return {
      status: "failed",
      schedule_id: schedule.id,
      run_id: run.id,
      reason,
      next_run_at: nextRunAt,
      no_spin: true,
      catch_up_burst: false,
    };
  }

  recordFailedRun(schedule, { triggeredAt, reason }) {
    const nextRunAt = addMilliseconds(triggeredAt, this.recheckMs);
    const run = this.store.createScheduleRun({
      scheduleId: schedule.id,
      scheduledFor: schedule.next_run_at || triggeredAt,
      claimedAt: triggeredAt,
      completedAt: triggeredAt,
      status: "failed",
      error: reason,
      metadata: {
        failure_reason: reason,
        recheck_ms: this.recheckMs,
        next_run_at: nextRunAt,
      },
    });
    this.recordHostScheduleSkip(schedule, {
      triggeredAt,
      nextRunAt,
    });
    return {
      status: "failed",
      schedule_id: schedule.id,
      run_id: run.id,
      reason,
      next_run_at: nextRunAt,
      recheck_ms: this.recheckMs,
    };
  }

  drainDueSchedulesSkeleton({ now = nowIso(this.clock) } = {}) {
    this.initialize();
    const dueSchedules = this.store.listDueSchedules(now);
    return {
      dispatched_count: 0,
      due_count: dueSchedules.length,
      blocked_reason:
        "P12.2 loop parser and dispatch semantics are implemented; use drainDueSchedules with a dispatcher",
      availability: this.getAvailabilityContract(),
    };
  }

  serializeSessionLoopScheduleForGui(schedule) {
    if (!schedule) return null;
    const runs = this.store.listScheduleRuns(schedule.id);
    const lastRun = runs.length > 0 ? runs[runs.length - 1] : null;
    const metadata = isObjectRecord(schedule.metadata) ? schedule.metadata : {};
    const startAt =
      typeof metadata.start_at === "string" && metadata.start_at.trim()
        ? metadata.start_at.trim()
        : schedule.next_run_at;
    const endAt =
      typeof metadata.end_at === "string" && metadata.end_at.trim()
        ? metadata.end_at.trim()
        : null;
    return {
      id: schedule.id,
      host_session_id: schedule.host_session_id,
      agent_id: schedule.agent_id,
      schedule_kind: schedule.schedule_kind,
      interval_ms: schedule.interval_ms,
      interval_token:
        typeof metadata.interval_token === "string"
          ? metadata.interval_token
          : "",
      command_text: schedule.input_text,
      prompt_text: schedule.input_text,
      enabled: schedule.status === "active",
      status: schedule.status,
      next_run_at: schedule.next_run_at,
      start_at: startAt,
      end_at: endAt,
      last_run_at: schedule.last_triggered_at,
      last_status: lastRun?.status ?? null,
      last_error: lastRun?.error ?? null,
      run_count: schedule.dispatch_count,
      skipped_busy_count: schedule.skip_count,
      dispatch_count: schedule.dispatch_count,
      skip_count: schedule.skip_count,
      created_at: schedule.created_at,
      updated_at: schedule.updated_at,
      serialization_scope: "authenticated_current_session_loop_gui",
      session_scoped: true,
      cross_session_data: false,
      browser_local_storage_owner: false,
      matrix_db_owner: false,
      host_dispatch_path: "routec_matrix_loop_execution_event",
      generic_cli_serialization_remains_redacted: true,
      p12_4_schedule_model: false,
    };
  }

  getHostScheduleRedactionTokens(schedule) {
    const inputText = normalizeRequiredString(
      schedule.input_text,
      "input_text"
    );
    const metadata = isObjectRecord(schedule.metadata) ? schedule.metadata : {};
    const targetBinding = isObjectRecord(metadata.target_binding)
      ? metadata.target_binding
      : {};
    return collectHostScheduleRedactionTokens(
      schedule,
      targetBinding,
      inputText
    );
  }

  recordHostScheduleProviderRunLog(run, providerRun) {
    if (!run?.id || !run?.schedule_id) return null;
    if (!providerRun) {
      const metadata = isObjectRecord(run.metadata) ? run.metadata : {};
      const logSummary =
        normalizeOptionalString(metadata.log_summary) ||
        "Host scheduler dispatch failed before provider output was available";
      const errorSummary =
        normalizeOptionalString(metadata.error_summary) ||
        normalizeOptionalString(run.error) ||
        normalizeOptionalString(metadata.failure_reason);
      if (!logSummary && !errorSummary) return null;
      return this.store.recordScheduleRunLog({
        runId: run.id,
        scheduleId: run.schedule_id,
        stdout: "",
        stderr: [logSummary, errorSummary]
          .filter((entry, index, list) => entry && list.indexOf(entry) === index)
          .join("\n"),
        stdoutTruncated: false,
        stderrTruncated: false,
        sourceOwner: "host_scheduler_pre_spawn",
      });
    }
    return this.store.recordScheduleRunLog({
      runId: run.id,
      scheduleId: run.schedule_id,
      stdout: providerRun.stdout || "",
      stderr: providerRun.stderr || "",
      stdoutTruncated: providerRun.stdout_truncated === true,
      stderrTruncated: providerRun.stderr_truncated === true,
    });
  }

  serializeHostScheduleRunForDashboard(schedule, run) {
    const metadata = isObjectRecord(run?.metadata) ? run.metadata : {};
    const tokens = this.getHostScheduleRedactionTokens(schedule);
    const exitCode = Number.isInteger(metadata.provider_exit_code)
      ? metadata.provider_exit_code
      : null;
    const outcome = getHostScheduleRunOutcome(run);
    const log = this.store.getScheduleRunLog({
      scheduleId: schedule.id,
      runId: run.id,
    });
    return {
      id: run.id,
      schedule_id: schedule.id,
      status: run.status,
      outcome,
      trigger_type: metadata.trigger_type || metadata.source || "scheduled",
      scheduled_for: run.scheduled_for,
      claimed_at: run.claimed_at,
      started_at: metadata.provider_started_at || run.claimed_at,
      completed_at: metadata.provider_completed_at || run.completed_at,
      duration_ms: Number.isInteger(metadata.duration_ms)
        ? metadata.duration_ms
        : computeDurationMs(run.claimed_at, run.completed_at),
      dispatched_message_id: run.dispatched_message_id,
      provider: metadata.provider || null,
      provider_command: metadata.provider_command || null,
      exit_code: exitCode,
      signal: metadata.provider_signal || null,
      run_timeout_seconds:
        metadata.run_timeout_seconds || schedule.run_timeout_seconds,
      run_timeout_source:
        metadata.run_timeout_source || schedule.run_timeout_source,
      log_summary: redactHostScheduleTextForApi(
        metadata.log_summary,
        tokens
      ),
      error_summary: redactHostScheduleTextForApi(
        metadata.error_summary ?? run.error,
        tokens
      ),
      has_log: Boolean(log),
    };
  }

  serializeHostScheduleRunLogForDashboard(schedule, run, log) {
    const runSummary = this.serializeHostScheduleRunForDashboard(schedule, run);
    return {
      ...runSummary,
      attempt: log.attempt,
      stdout: log.stdout_text || "",
      stderr: log.stderr_text || "",
      stdout_truncated: log.stdout_truncated === true,
      stderr_truncated: log.stderr_truncated === true,
      captured_at: log.captured_at,
      raw_log_dashboard_auth_only: true,
      generic_schedule_serialization_remains_redacted: true,
    };
  }

  serializeHostScheduleForApi(schedule) {
    if (!schedule) return null;
    if (schedule.schedule_kind !== HOST_SCHEDULE_KIND) {
      throw new Error("serializeHostScheduleForApi requires host_schedule");
    }
    const inputText = normalizeRequiredString(
      schedule.input_text,
      "input_text"
    );
    const metadata = isObjectRecord(schedule.metadata) ? schedule.metadata : {};
    const targetBinding = isObjectRecord(metadata.target_binding)
      ? metadata.target_binding
      : {};
    const runs = this.store.listScheduleRuns(schedule.id);
    const lastRun = runs.length > 0 ? runs[runs.length - 1] : null;
    const redactionTokens = collectHostScheduleRedactionTokens(
      schedule,
      targetBinding,
      inputText
    );
    const runTimeout = resolveSchedulerRunTimeout(schedule.run_timeout_seconds, {
      present: schedule.run_timeout_seconds !== undefined,
      source: schedule.run_timeout_source,
    });
    return {
      id: schedule.id,
      host_session: serializeHostScheduleSessionBoundary(schedule),
      agent: serializeHostScheduleAgentBoundary(schedule),
      schedule_kind: schedule.schedule_kind,
      status: schedule.status,
      start_at: schedule.start_at || null,
      end_at: schedule.end_at || null,
      stop_reason: schedule.stop_reason || null,
      run_timeout_seconds: runTimeout.seconds,
      run_timeout_source: runTimeout.source,
      run_timeout_explicit: runTimeout.explicit,
      next_run_at: schedule.next_run_at,
      rule: metadata.schedule_rule
        ? serializeScheduleRuleForSummary(metadata.schedule_rule)
        : null,
      timezone: metadata.timezone || metadata.schedule_rule?.timezone || null,
      target_binding: serializeTargetBindingBoundary(targetBinding),
      input_text_redacted: true,
      input_text_length: inputText.length,
      input_text_sha256: hashText(inputText),
      last_run_at: schedule.last_triggered_at,
      last_status: lastRun?.status ?? null,
      last_outcome: getHostScheduleRunOutcome(lastRun),
      last_trigger_type: lastRun?.metadata?.trigger_type ?? null,
      last_exit_code: Number.isInteger(lastRun?.metadata?.provider_exit_code)
        ? lastRun.metadata.provider_exit_code
        : null,
      last_log_summary: redactHostScheduleTextForApi(
        lastRun?.metadata?.log_summary,
        redactionTokens
      ),
      last_error_summary: redactHostScheduleTextForApi(
        lastRun?.metadata?.error_summary ?? lastRun?.error,
        redactionTokens
      ),
      run_count: runs.length,
      dispatch_count: schedule.dispatch_count,
      skip_count: schedule.skip_count,
      run_history: runs.slice(-10).map((run) => ({
        id: run.id,
        scheduled_for: run.scheduled_for,
        status: run.status,
        outcome: getHostScheduleRunOutcome(run),
        trigger_type: run.metadata?.trigger_type ?? null,
        exit_code: Number.isInteger(run.metadata?.provider_exit_code)
          ? run.metadata.provider_exit_code
          : null,
        completed_at: run.completed_at,
        dispatched_message_id: run.dispatched_message_id,
        log_summary: redactHostScheduleTextForApi(
          run.metadata?.log_summary,
          redactionTokens
        ),
        error_summary: redactHostScheduleTextForApi(
          run.metadata?.error_summary ?? run.error,
          redactionTokens
        ),
      })),
      missed_run_policy: "skip_without_catch_up",
      catch_up_burst: false,
      storage_owner:
        metadata.storage_owner || PORTABLE_SCHEDULER_STORAGE_OWNER,
      runtime_state_owner:
        metadata.runtime_state_owner || PORTABLE_SCHEDULER_RUNTIME_STATE_OWNER,
      portable_agent_folder_present: Boolean(metadata.portable_agent_folder),
      portable_agent_folder_redacted: Boolean(metadata.portable_agent_folder),
      portable_schedulers_json_path_present: Boolean(
        metadata.portable_schedulers_json_path
      ),
      portable_schedulers_json_path_redacted: Boolean(
        metadata.portable_schedulers_json_path
      ),
      raw_portable_paths_returned: false,
      setup_snapshot_copied: metadata.setup_snapshot_copied === true,
      source_session_references_present:
        metadata.source_session_references_present === true,
      browser_local_storage_owner: false,
      matrix_db_owner: false,
      p12_5_scheduler_tab: true,
    };
  }

  serializeHostScheduleForDashboardUi(schedule) {
    if (!schedule) return null;
    if (schedule.schedule_kind !== HOST_SCHEDULE_KIND) {
      throw new Error(
        "serializeHostScheduleForDashboardUi requires host_schedule"
      );
    }
    const metadata = isObjectRecord(schedule.metadata) ? schedule.metadata : {};
    const targetBinding = isObjectRecord(metadata.target_binding)
      ? metadata.target_binding
      : {};
    return {
      ...this.serializeHostScheduleForApi(schedule),
      command_text: schedule.input_text,
      selection_identity: schedule.selection_identity,
      title: schedule.title || null,
      display_title: resolveSchedulerDisplayTitle({
        title: schedule.title,
        promptText: schedule.input_text,
      }),
      enabled: schedule.status === "active",
      editable_rule: metadata.schedule_rule || null,
      editable_target_binding: {
        kind: targetBinding.kind || null,
        host_session_id: targetBinding.host_session_id || null,
        saved_session_id: targetBinding.saved_session_id || null,
        session_setup_record_id: targetBinding.session_setup_record_id || null,
        agent_id: targetBinding.agent_id || schedule.agent_id || null,
        setup_snapshot: isObjectRecord(targetBinding.setup_snapshot)
          ? targetBinding.setup_snapshot
          : null,
        session_setup_fields: isObjectRecord(targetBinding.session_setup_fields)
          ? targetBinding.session_setup_fields
          : isObjectRecord(targetBinding.setup_snapshot)
          ? {
              provider: targetBinding.setup_snapshot.provider || null,
              model: targetBinding.setup_snapshot.model || null,
              agent_folder: targetBinding.setup_snapshot.agent_folder || null,
              permission_mode:
                targetBinding.setup_snapshot.permission_mode ||
                targetBinding.setup_snapshot.approval_policy ||
                null,
            }
          : null,
        session_setup_payload: isObjectRecord(
          targetBinding.session_setup_payload
        )
          ? targetBinding.session_setup_payload
          : isObjectRecord(targetBinding.setup_snapshot)
          ? targetBinding.setup_snapshot
          : null,
      },
      serialization_scope: "authenticated_dashboard_host_scheduler_ui",
      generic_schedule_serialization_remains_redacted: true,
      portable_scheduler_validation_failed:
        metadata.portable_scheduler_validation_failed === true,
      portable_scheduler_validation_error:
        metadata.portable_scheduler_validation_error || null,
      portable_scheduler_validation_error_code:
        metadata.portable_scheduler_validation_error_code || null,
      browser_local_storage_owner: false,
      matrix_db_owner: false,
      p12_5_scheduler_tab: true,
    };
  }

  serializeSchedule(schedule) {
    if (!schedule) return null;
    const inputText = normalizeRequiredString(
      schedule.input_text,
      "input_text"
    );
    return {
      id: schedule.id,
      created_by: schedule.created_by,
      schedule_kind: schedule.schedule_kind,
      status: schedule.status,
      interval_ms: schedule.interval_ms,
      normalized_command_sha256: hashText(schedule.normalized_command || ""),
      next_run_at: schedule.next_run_at,
      availability: {
        available: schedule.availability_state === "active",
        state: schedule.availability_state,
        reason: schedule.availability_reason,
      },
      input_text_redacted: true,
      input_text_length: inputText.length,
      input_text_sha256: hashText(inputText),
      metadata_redacted: schedule.metadata !== null,
      dispatch_count: schedule.dispatch_count,
      skip_count: schedule.skip_count,
      last_triggered_at: schedule.last_triggered_at,
      last_dispatched_message_id: schedule.last_dispatched_message_id,
      last_skipped_at: schedule.last_skipped_at,
      created_at: schedule.created_at,
      updated_at: schedule.updated_at,
      stopped_at: schedule.stopped_at,
      stop_reason: schedule.stop_reason,
      storage_owner:
        schedule.schedule_kind === HOST_SCHEDULE_KIND
          ? schedule.metadata?.storage_owner || PORTABLE_SCHEDULER_STORAGE_OWNER
          : "host_config_oysterun_sqlite",
      browser_local_storage_owner: false,
      matrix_db_owner: false,
      host_dispatch_path: "routec_matrix_loop_execution_event",
      p12_4_schedule_model:
        schedule.schedule_kind === HOST_SCHEDULE_KIND ? true : false,
      ...(schedule.schedule_kind === HOST_SCHEDULE_KIND
        ? {
            agent: serializeHostScheduleAgentBoundary(schedule),
            host_session: serializeHostScheduleSessionBoundary(schedule),
          }
        : {
            agent_id: schedule.agent_id,
            host_session_id: schedule.host_session_id,
          }),
    };
  }
}

export {
  HOST_SCHEDULE_ACTIVE_REASON,
  HOST_SCHEDULE_KIND,
  HOST_SCHEDULER_NICKNAME,
  LOOP_SCHEDULE_KIND,
  LOOP_SCHEDULER_NICKNAME,
  LOOP_SCHEDULER_USER_ID,
  SCHEDULER_BUSY_RECHECK_MS,
  SCHEDULER_LOOP_ACTIVE_REASON,
  SCHEDULER_LOOP_GUI_PAUSED_REASON,
};
