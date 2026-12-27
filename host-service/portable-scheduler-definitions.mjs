import { normalizeScheduleWindow, nextScheduleRunInWindow, applyScheduleWindow, scheduleWindowAllowsRun } from './scheduler-time-window.mjs';
import { createHash, randomUUID } from "crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { basename, dirname, join } from "path";
import { completeSchedulerSessionSetupPayloadForRuntime } from "./scheduler-setup-snapshot-contract.mjs";
import { deriveBrowserRootProjectId } from "./browser-root-project-index.mjs";
import {
  computeNextScheduleRunAt,
  getHostSystemTimezone,
  normalizeScheduleRule,
} from "./scheduler-rule-model.mjs";
import { resolveSchedulerRunTimeout } from "./scheduler-run-timeout-policy.mjs";
import { normalizeSchedulerTitle } from "./scheduler-title.mjs";

export const PORTABLE_SCHEDULER_STORAGE_OWNER =
  "agent_folder_oysterun_schedulers_json";
export const PORTABLE_SCHEDULER_RUNTIME_STATE_OWNER =
  "host_config_oysterun_sqlite_runtime";
export const PORTABLE_SCHEDULER_FILE_VERSION = 1;

function schedulerContractError(code, message, cause = null) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

function nowIso(clock = () => new Date()) {
  const value = clock();
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function isObjectRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function deepCloneJson(value, fieldName) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (err) {
    throw new Error(`${fieldName} must be JSON serializable: ${err.message}`);
  }
}

function normalizeStringArray(value, fieldName) {
  if (value === null || value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`${fieldName} must be an array`);
  }
  return value.map((entry) => normalizeRequiredString(entry, fieldName));
}

export function getPortableSchedulersJsonPath(agentFolder) {
  return join(
    normalizeRequiredString(agentFolder, "agentFolder"),
    ".oysterun",
    "schedulers.json"
  );
}

export function hashPortableScheduleDefinition(definition) {
  return createHash("sha256")
    .update(JSON.stringify(definition))
    .digest("hex");
}

// Legacy entries have no durable ID. Bind their handle to the folder and contents
// so moving a row does not retarget a previously displayed Delete action.
function savedScheduleId(entry, filePath) {
  const id = normalizeOptionalString(entry?.id);
  if (id) return id;
  // Blank and missing IDs are equivalent. Ignore JSON object key order as well.
  const content = isObjectRecord(entry) ? { ...entry, id: undefined } : entry;
  return `invalid_portable_scheduler_${savedContentHash(filePath, content)}`;
}

function savedContentHash(filePath, content) {
  const canonical = JSON.stringify([filePath, content], (_key, value) =>
    isObjectRecord(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value
  );
  return createHash("sha256").update(canonical).digest("hex");
}

// Use the persisted creation time, never the display timestamp supplied for legacy rows.
function selectionIdentity(entry, filePath) {
  const id = normalizeOptionalString(entry?.id);
  const createdAt = normalizeOptionalString(entry?.created_at);
  return id && createdAt
    ? hashPortableScheduleDefinition([filePath, id, createdAt])
    : savedContentHash(filePath, entry);
}

function projectPortableSetupSnapshot(value) {
  const snapshot = {};
  for (const key of [
    "provider",
    "session_name",
    "interface_type",
    "model",
    "reasoning_effort",
    "permission_mode",
    "approval_policy",
    "web_access",
    "notifications_enabled",
  ]) {
    const normalized = normalizeOptionalString(value[key]);
    if (normalized) snapshot[key] = normalized;
  }
  for (const key of [
    "allow_dangerously_skip_permissions",
    "dangerous_mode",
    "search_enabled",
    "image_input_enabled",
  ]) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      snapshot[key] = value[key] === true;
    }
  }
  const allowedPaths = normalizeStringArray(
    value.allowed_paths,
    "setup_snapshot.allowed_paths"
  );
  if (allowedPaths) snapshot.allowed_paths = allowedPaths;
  if (isObjectRecord(value.runtime_capabilities)) {
    snapshot.runtime_capabilities = deepCloneJson(
      value.runtime_capabilities,
      "setup_snapshot.runtime_capabilities"
    );
  }
  if (isObjectRecord(value.capabilities)) {
    snapshot.capabilities = deepCloneJson(
      value.capabilities,
      "setup_snapshot.capabilities"
    );
  }
  if (isObjectRecord(value.workspace_policy)) {
    const workspacePolicy = {};
    const workspaceAllowed = normalizeStringArray(
      value.workspace_policy.allowed_paths,
      "setup_snapshot.workspace_policy.allowed_paths"
    );
    if (workspaceAllowed) workspacePolicy.allowed_paths = workspaceAllowed;
    if (Object.keys(workspacePolicy).length > 0) {
      snapshot.workspace_policy = workspacePolicy;
    }
  }
  return snapshot;
}

export function normalizePortableSetupSnapshot(value) {
  if (!isObjectRecord(value)) {
    throw new Error("setup_snapshot must be an object");
  }
  return projectPortableSetupSnapshot(value);
}

function normalizePortableMetadata(value) {
  if (!isObjectRecord(value)) return value;
  const {
    target_binding: _runtimeTargetBinding,
    portable_agent_folder: _runtimeAgentFolder,
    portable_schedulers_json_path: _runtimeSchedulersPath,
    ...portableMetadata
  } = value;
  return deepCloneJson(portableMetadata, "portable scheduler metadata");
}

function removePortableIdentityFields(schedule) {
  delete schedule.agent_id;
  delete schedule.project_id;
  delete schedule.agent_folder;
  delete schedule.cwd;
  schedule.metadata = normalizePortableMetadata(schedule.metadata || {});
  return schedule;
}

// P646's existing research schedule also contained an unattended installer. On Hosts
// with weekly consent, retire just that legacy instruction when loading the schedule.
// Match the shipped transition against the known Owner schedule and exact old text.
export function weeklyResearchPrompt(id, text) {
  if (id !== "9ea058e9-ce01-442c-acae-febfa7fac15f" || typeof text !== "string" ||
      createHash("sha256").update(text).digest("hex") !==
        "a827ee7188f5fe128611eb56bcf11bc66144c4f323d67c6315f491276240cb3f") return text;
  return text.replace("the provider install commands in part D, ", "")
    .replace(/ C\. Mac provider programs .*? E\. Write the full report/s,
      " C. Compare installed and published versions for the report. Provider installation is handled by the Host after a choice in Sessions. Keep this scheduled run read-only. E. Write the full report");
}

function normalizePortableScheduleForFile(input, { now, agentFolder }) {
  if (!isObjectRecord(input)) {
    throw new Error("portable scheduler definition must be an object");
  }
  const canonicalFolder = realpathSync(
    normalizeRequiredString(agentFolder, "agentFolder")
  );
  const projectId = deriveBrowserRootProjectId(basename(canonicalFolder));
  const portableSetupSnapshot = normalizePortableSetupSnapshot(
    input.setup_snapshot
  );
  const setupSnapshot = completeSchedulerSessionSetupPayloadForRuntime({
    agentFolder: canonicalFolder,
    sessionPayload: {
      ...portableSetupSnapshot,
      agent_folder: canonicalFolder,
      cwd: canonicalFolder,
    },
    label: "portable scheduler",
    requireExplicitRuntimeProof: true,
  }).sessionPayload;
  const enabled = input.enabled === true;
  const scheduleRule = isObjectRecord(input.schedule_rule)
    ? deepCloneJson(input.schedule_rule, "schedule_rule")
    : null;
  if (!scheduleRule) throw new Error("schedule_rule is required");
  const id = normalizeOptionalString(input.id) || randomUUID();
  const commandText = weeklyResearchPrompt(id, normalizeOptionalString(input.command_text));
  if (!commandText) throw new Error("command_text is required");
  const createdAt = normalizeOptionalString(input.created_at) || now;
  const metadata = isObjectRecord(input.metadata)
    ? normalizePortableMetadata(input.metadata)
    : {};
  const timeoutPresent = Object.prototype.hasOwnProperty.call(
    input,
    "run_timeout_seconds"
  );
  const timeout = resolveSchedulerRunTimeout(input.run_timeout_seconds, {
    present: timeoutPresent,
    source: normalizeOptionalString(input.run_timeout_source),
  });
  return {
    id,
    agent_id: projectId,
    created_by:
      normalizeOptionalString(input.created_by) || "oysterun-host",
    ...(normalizeSchedulerTitle(input.title)
      ? { title: normalizeSchedulerTitle(input.title) }
      : {}),
    command_text: commandText,
    normalized_command:
      weeklyResearchPrompt(id, normalizeOptionalString(input.normalized_command)) || commandText,
    enabled,
    ...normalizeScheduleWindow(input),
    status: enabled ? "active" : "paused",
    schedule_rule: scheduleRule,
    timezone:
      normalizeOptionalString(input.timezone) ||
      normalizeOptionalString(scheduleRule.timezone),
    setup_snapshot: setupSnapshot,
    portable_setup_snapshot: portableSetupSnapshot,
    metadata,
    ...(timeoutPresent
      ? {
          run_timeout_seconds: timeout.seconds,
          run_timeout_source: timeout.source,
        }
      : {}),
    created_at: createdAt,
    updated_at: normalizeOptionalString(input.updated_at) || now,
    storage_owner: PORTABLE_SCHEDULER_STORAGE_OWNER,
    source_session_references_present: false,
    run_logs_persisted_in_file: false,
  };
}

function serializePortableScheduleForFile(definition) {
  const serialized = deepCloneJson(definition, "portable scheduler definition");
  serialized.setup_snapshot = deepCloneJson(
    definition.portable_setup_snapshot || {},
    "portable setup_snapshot"
  );
  delete serialized.portable_setup_snapshot;
  delete serialized.selection_identity;
  delete serialized.next_run_at;
  delete serialized.status;
  if (!serialized.start_at) delete serialized.start_at;
  if (!serialized.end_at) delete serialized.end_at;
  return removePortableIdentityFields(serialized);
}

function buildInvalidPortableScheduleDefinition(
  input,
  { now, error, index, filePath, agentFolder }
) {
  const source = isObjectRecord(input) ? input : {};
  const rawSetupSnapshot = isObjectRecord(source.setup_snapshot)
    ? projectPortableSetupSnapshot(source.setup_snapshot)
    : {};
  const sourceMetadata = isObjectRecord(source.metadata)
    ? normalizePortableMetadata(source.metadata)
    : {};
  const setupSnapshot = {
    ...rawSetupSnapshot,
    agent_folder: agentFolder,
    cwd: agentFolder,
  };
  const errorMessage = error?.message || String(error);
  const errorCode =
    normalizeOptionalString(error?.code) ||
    "portable_scheduler_definition_invalid";
  const id = savedScheduleId(input, filePath);
  const agentId = deriveBrowserRootProjectId(basename(agentFolder));
  const scheduleRule = isObjectRecord(source.schedule_rule)
    ? deepCloneJson(source.schedule_rule, "invalid schedule_rule")
    : null;
  const commandText =
    normalizeOptionalString(source.command_text) ||
    `Invalid portable scheduler definition: ${errorMessage}`;
  let title;
  try {
    title = normalizeSchedulerTitle(source.title);
  } catch {
    // A malformed legacy title also uses the existing prompt-based display title.
  }
  // Keep independently valid settings visible in Edit when setup validation failed.
  const timing = {};
  try {
    Object.assign(timing, normalizeScheduleWindow(source));
  } catch {
    // A malformed window has no usable display value.
  }
  if (hasOwn(source, "run_timeout_seconds")) {
    try {
      const timeout = resolveSchedulerRunTimeout(source.run_timeout_seconds, { source: source.run_timeout_source });
      timing.run_timeout_seconds = timeout.seconds;
      timing.run_timeout_source = timeout.source;
    } catch {
      // The failed row can still be displayed and deleted.
    }
  }
  return {
    id,
    ...(title ? { title } : {}),
    ...timing,
    agent_id: agentId,
    created_by:
      normalizeOptionalString(source.created_by) ||
      "portable_scheduler_validation",
    enabled: false,
    status: "failed",
    schedule_rule: scheduleRule,
    timezone:
      normalizeOptionalString(source.timezone) ||
      normalizeOptionalString(scheduleRule?.timezone),
    setup_snapshot: setupSnapshot,
    command_text: commandText,
    normalized_command: normalizeOptionalString(source.normalized_command),
    next_run_at: null,
    created_at: normalizeOptionalString(source.created_at) || now,
    updated_at: now,
    metadata: {
      ...sourceMetadata,
      source: "browser_root_project_schedulers_json",
      schedule_rule: scheduleRule,
      timezone:
        normalizeOptionalString(source.timezone) ||
        normalizeOptionalString(scheduleRule?.timezone),
      target_binding: {
        kind: "setup_snapshot",
        agent_id: agentId,
        setup_snapshot: setupSnapshot,
      },
      target_binding_scope: "portable_setup_snapshot",
      portable_scheduler_validation_failed: true,
      portable_scheduler_validation_error: errorMessage,
      portable_scheduler_validation_error_code: errorCode,
      portable_scheduler_index: index,
      portable_scheduler_generated_id: !normalizeOptionalString(source.id),
      portable_schedulers_json_path: filePath,
      storage_owner: PORTABLE_SCHEDULER_STORAGE_OWNER,
      runtime_state_owner: PORTABLE_SCHEDULER_RUNTIME_STATE_OWNER,
    },
  };
}

function readPortableFile(filePath) {
  if (!existsSync(filePath)) {
    return { version: PORTABLE_SCHEDULER_FILE_VERSION, schedulers: [] };
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    if (!isObjectRecord(parsed)) {
      throw new Error(`${filePath} must contain a JSON object`);
    }
    if (parsed.version !== PORTABLE_SCHEDULER_FILE_VERSION) {
      throw new Error(`${filePath} has unsupported version ${parsed.version}`);
    }
    if (!Array.isArray(parsed.schedulers)) {
      throw new Error(`${filePath} schedulers must be an array`);
    }
    return parsed;
  } catch (err) {
    if (err?.code === "scheduler_portable_file_invalid") throw err;
    throw schedulerContractError(
      "scheduler_portable_file_invalid",
      `Portable Scheduler file is invalid: ${err.message || String(err)}`,
      err
    );
  }
}

function writePortableFile(filePath, payload) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`);
    renameSync(tmpPath, filePath);
  } catch (err) {
    throw schedulerContractError(
      "scheduler_portable_file_write_failed",
      `Could not write portable Scheduler file: ${err.message || String(err)}`,
      err
    );
  } finally {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Preserve the mutation result or original write error.
    }
  }
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function existingTimezoneFields(schedule) {
  const fields = [];
  const add = (container, key, field) => {
    if (!isObjectRecord(container) || !hasOwn(container, key)) return;
    const timezone = normalizeOptionalString(container[key]);
    fields.push({ container, key, field, timezone });
  };
  add(schedule, "timezone", "definition.timezone");
  add(schedule.schedule_rule, "timezone", "definition.schedule_rule.timezone");
  add(schedule.metadata, "timezone", "definition.metadata.timezone");
  add(
    schedule.metadata?.schedule_rule,
    "timezone",
    "definition.metadata.schedule_rule.timezone"
  );
  return fields;
}

function buildPortableTimezoneCorrection({
  agentFolder,
  schedule,
  fields,
  filePath,
  hostTimezone,
  source,
}) {
  const mismatched = fields.find((field) => field.timezone !== hostTimezone);
  const firstKnown = fields.find((field) => field.timezone);
  const oldTimezone = mismatched?.timezone || firstKnown?.timezone || null;
  const timePreserved =
    normalizeOptionalString(schedule.schedule_rule?.time) ||
    normalizeOptionalString(schedule.metadata?.schedule_rule?.time) ||
    normalizeOptionalString(schedule.schedule_rule?.at) ||
    null;
  return {
    agent_folder: agentFolder,
    schedule_id: normalizeOptionalString(schedule.id) || null,
    old_timezone: oldTimezone,
    host_timezone: hostTimezone,
    time_preserved: timePreserved,
    portable_file_path: filePath,
    source,
    message: `Portable scheduler timezone normalized from ${
      oldTimezone || "unspecified"
    } to ${hostTimezone}; scheduled time preserved as ${
      timePreserved || "absolute timestamp"
    }.`,
  };
}

function recomputePortableNextRunAtForHost(schedule, { hostTimezone, now }) {
  if (!hasOwn(schedule, "next_run_at")) return schedule.next_run_at;
  if (!isObjectRecord(schedule.schedule_rule)) return schedule.next_run_at;
  const hostRule = { ...schedule.schedule_rule, timezone: hostTimezone };
  const normalizedRule = normalizeScheduleRule(hostRule, {
    timezone: hostTimezone,
  });
  if (normalizedRule.type === "once") {
    return normalizeOptionalString(schedule.next_run_at) || normalizedRule.at;
  }
  return computeNextScheduleRunAt(normalizedRule, {
    after: now,
    timezone: hostTimezone,
  });
}

export function normalizePortableSchedulerDefinitionsToHostTimezone(
  agentFolder,
  {
    hostTimezone = getHostSystemTimezone(),
    source = "browser_root_portable_scheduler_import",
    now = null,
    clock = () => new Date(),
  } = {}
) {
  const realFolder = realpathSync(
    normalizeRequiredString(agentFolder, "agentFolder")
  );
  const normalizedHostTimezone = normalizeScheduleRule(
    { type: "daily", time: "00:00", timezone: hostTimezone },
    { timezone: hostTimezone }
  ).timezone;
  const filePath = getPortableSchedulersJsonPath(realFolder);
  const payload = readPortableFile(filePath);
  const correctionTime = nowIso(now === null ? clock : () => now);
  let changed = false;
  const corrections = [];
  const schedulers = payload.schedulers.map((entry) => {
    if (!isObjectRecord(entry)) return entry;
    const schedule = deepCloneJson(entry, "portable scheduler definition");
    const serializedBefore = JSON.stringify(schedule);
    removePortableIdentityFields(schedule);
    if (JSON.stringify(schedule) !== serializedBefore) changed = true;
    const fields = existingTimezoneFields(schedule);
    const mismatched = fields.filter(
      (field) => field.timezone !== normalizedHostTimezone
    );
    if (mismatched.length === 0) return schedule;

    for (const field of fields) {
      if (field.timezone !== normalizedHostTimezone) {
        field.container[field.key] = normalizedHostTimezone;
      }
    }
    if (hasOwn(schedule, "next_run_at")) {
      schedule.next_run_at = recomputePortableNextRunAtForHost(schedule, {
        hostTimezone: normalizedHostTimezone,
        now: correctionTime,
      });
    }
    schedule.updated_at = correctionTime;
    corrections.push(
      buildPortableTimezoneCorrection({
        agentFolder: realFolder,
        schedule,
        fields,
        filePath,
        hostTimezone: normalizedHostTimezone,
        source,
      })
    );
    changed = true;
    return schedule;
  });
  if (changed) {
    writePortableFile(filePath, {
      ...payload,
      schedulers,
    });
  }
  return {
    status: changed
      ? "portable_scheduler_timezone_normalized"
      : "portable_scheduler_timezone_already_host",
    agent_folder: realFolder,
    portable_file_path: filePath,
    host_timezone: normalizedHostTimezone,
    scheduler_count: payload.schedulers.length,
    corrected_count: corrections.length,
    corrections,
    changed,
  };
}

function normalizeBrowserRootProjectEntry(entry) {
  if (!isObjectRecord(entry)) {
    throw new Error("Browser Root project entry must be an object");
  }
  const projectId = normalizeRequiredString(entry.project_id, "project_id");
  const agentFolder = normalizeRequiredString(
    entry.agent_folder,
    "agent_folder"
  );
  return {
    project_id: projectId,
    agent_folder: agentFolder,
    status: normalizeOptionalString(entry.status),
    conflict: entry.conflict === true,
    diagnostics: Array.isArray(entry.diagnostics)
      ? deepCloneJson(entry.diagnostics, "Browser Root project diagnostics")
      : [],
    markers: isObjectRecord(entry.markers)
      ? deepCloneJson(entry.markers, "Browser Root project markers")
      : {},
  };
}

export class PortableSchedulerDefinitionStore {
  constructor({
    runtimeStore,
    getBrowserRootProjects = () => [],
    getBrowserRootMutationProjects = getBrowserRootProjects,
    refreshBrowserRootProjects = null,
    getProjectIndexGeneration = () => null,
    clock = () => new Date(),
  } = {}) {
    if (!runtimeStore) {
      throw new Error("PortableSchedulerDefinitionStore requires runtimeStore");
    }
    this.runtimeStore = runtimeStore;
    this.getBrowserRootProjects = getBrowserRootProjects;
    this.getBrowserRootMutationProjects = getBrowserRootMutationProjects;
    this.refreshBrowserRootProjects = refreshBrowserRootProjects;
    this.getProjectIndexGeneration = getProjectIndexGeneration;
    this.clock = clock;
    this.cachedSchedules = null;
    this.cachedProjectIndexGeneration = null;
  }

  now() {
    return nowIso(this.clock);
  }

  invalidateScheduleCache() {
    this.cachedSchedules = null;
    this.cachedProjectIndexGeneration = null;
  }

  getBrowserRootProjectFolders({ mutation = false } = {}) {
    const getProjects = mutation
      ? this.getBrowserRootMutationProjects
      : this.getBrowserRootProjects;
    const candidates = (getProjects() || []).map(
      normalizeBrowserRootProjectEntry
    );
    const seen = new Set();
    const result = [];
    for (const entry of candidates) {
      if (!existsSync(entry.agent_folder)) continue;
      const realFolder = realpathSync(entry.agent_folder);
      if (seen.has(realFolder)) continue;
      seen.add(realFolder);
      result.push({ ...entry, agent_folder: realFolder });
    }
    return result;
  }

  assertBrowserRootProjectFolder(agentFolder) {
    const requestedFolder = normalizeRequiredString(agentFolder, "agentFolder");
    let realFolder;
    try {
      realFolder = realpathSync(requestedFolder);
    } catch (err) {
      throw schedulerContractError(
        "scheduler_browser_root_project_invalid",
        "Scheduler project folder no longer exists or cannot be resolved",
        err
      );
    }
    const projects = this.getBrowserRootProjectFolders({ mutation: true });
    const project = projects.find((entry) => entry.agent_folder === realFolder);
    if (!project) {
      throw schedulerContractError(
        "scheduler_agent_folder_not_browser_root_project",
        // P557: say what the current rule needs (browser-root-project-index.mjs).
        "Schedules need a project folder directly inside Default Browse Root that contains a .oysterun folder. Choose such a folder; a folder nested deeper, or one without .oysterun, cannot be used for a Schedule."
      );
    }
    if (project.conflict) {
      throw schedulerContractError(
        "scheduler_browser_root_project_conflict",
        `Browser Root project id is ambiguous: ${project.project_id}`
      );
    }
    const blockingDiagnostics = project.diagnostics.filter(
      (diagnostic) => diagnostic?.feature !== "schedulers"
    );
    if (project.status && project.status !== "ready" && blockingDiagnostics.length > 0) {
      throw schedulerContractError(
        "scheduler_browser_root_project_invalid",
        `Browser Root project is invalid: ${project.project_id}`
      );
    }
    return realFolder;
  }

  readDefinitionsForFolder(agentFolder, { tolerateInvalid = false } = {}) {
    const realFolder = realpathSync(
      normalizeRequiredString(agentFolder, "agentFolder")
    );
    const filePath = getPortableSchedulersJsonPath(realFolder);
    const now = this.now();
    let payload;
    try {
      payload = readPortableFile(filePath);
    } catch (err) {
      if (!tolerateInvalid) throw err;
      return [
        buildInvalidPortableScheduleDefinition({}, {
          now,
          error: err,
          index: 0,
          filePath,
          agentFolder: realFolder,
        }),
      ];
    }
    return payload.schedulers.map((entry, index) =>
      this.readSavedDefinition(entry, { now, index, filePath, agentFolder: realFolder, tolerateInvalid })
    );
  }

  readSavedDefinition(entry, context) {
    const { filePath, tolerateInvalid } = context;
    let definition;
    try {
      const source = isObjectRecord(entry) ? { ...entry, id: savedScheduleId(entry, filePath) } : entry;
      definition = normalizePortableScheduleForFile(source, context);
    } catch (error) {
      if (!tolerateInvalid) throw error;
      definition = buildInvalidPortableScheduleDefinition(entry, { ...context, error });
    }
    // A repair is based on the failed definition the user saw, even if an
    // imported replacement copied its ID and creation timestamp.
    definition.selection_identity = definition.metadata?.portable_scheduler_validation_failed
      ? savedContentHash(filePath, entry)
      : selectionIdentity(entry, filePath);
    return definition;
  }

  writeDefinitionsForFolder(agentFolder, definitions, options) {
    return this.writeSavedEntriesForFolder(agentFolder, definitions.map(serializePortableScheduleForFile), options);
  }

  writeSavedEntriesForFolder(
    agentFolder,
    entries,
    { refreshProjectIndex = false } = {}
  ) {
    const realFolder = this.assertBrowserRootProjectFolder(agentFolder);
    const filePath = getPortableSchedulersJsonPath(realFolder);
    writePortableFile(filePath, {
      version: PORTABLE_SCHEDULER_FILE_VERSION,
      schedulers: entries,
    });
    this.invalidateScheduleCache();
    let projectIndexReconciled = !refreshProjectIndex;
    let projectIndexReconciliationError = null;
    if (refreshProjectIndex && typeof this.refreshBrowserRootProjects === "function") {
      try {
        projectIndexReconciled =
          this.refreshBrowserRootProjects({ agentFolder: realFolder }) === true;
      } catch (err) {
        projectIndexReconciliationError = err.message || String(err);
      }
    }
    return {
      file_path: filePath,
      project_index_reconciled: projectIndexReconciled,
      project_index_reconciliation_error: projectIndexReconciliationError,
    };
  }

  normalizeDefinitionsForFolderToHostTimezone(
    agentFolder,
    {
      hostTimezone = getHostSystemTimezone(),
      source = "browser_root_portable_scheduler_import",
    } = {}
  ) {
    const result = normalizePortableSchedulerDefinitionsToHostTimezone(
      agentFolder,
      {
        hostTimezone,
        source,
        clock: this.clock,
      }
    );
    if (result.changed) this.invalidateScheduleCache();
    return result;
  }

  normalizeBrowserRootPortableSchedulersToHostTimezone({
    hostTimezone = getHostSystemTimezone(),
    source = "browser_root_portable_scheduler_import",
  } = {}) {
    const projects = this.getBrowserRootProjectFolders();
    const results = [];
    const corrections = [];
    let schedulerCount = 0;
    for (const project of projects) {
      const result = this.normalizeDefinitionsForFolderToHostTimezone(
        project.agent_folder,
        { hostTimezone, source }
      );
      schedulerCount += result.scheduler_count;
      corrections.push(...result.corrections);
      results.push({
        project_id: project.project_id,
        agent_folder: project.agent_folder,
        portable_file_path: result.portable_file_path,
        scheduler_count: result.scheduler_count,
        corrected_count: result.corrected_count,
        status: result.status,
      });
    }
    return {
      status:
        corrections.length > 0
          ? "browser_root_portable_scheduler_timezone_normalized"
          : "browser_root_portable_scheduler_timezone_already_host",
      host_timezone: normalizeScheduleRule(
        { type: "daily", time: "00:00", timezone: hostTimezone },
        { timezone: hostTimezone }
      ).timezone,
      project_count: projects.length,
      scheduler_count: schedulerCount,
      corrected_count: corrections.length,
      corrections,
      results,
    };
  }

  buildPortableHash(definition) {
    return hashPortableScheduleDefinition({
      id: definition.id,
      agent_id: definition.agent_id,
      command_text: definition.command_text,
      enabled: definition.enabled,
      ...(definition.start_at ? { start_at: definition.start_at } : {}),
      ...(definition.end_at ? { end_at: definition.end_at } : {}),
      schedule_rule: definition.schedule_rule,
      setup_snapshot:
        definition.portable_setup_snapshot || definition.setup_snapshot,
      metadata: definition.metadata,
    });
  }

  definitionToSchedule(definition, { agentFolder } = {}) {
    const portableHash = this.buildPortableHash(definition);
    const runtimeState =
      this.runtimeStore.ensurePortableScheduleRuntimeState({
        scheduleId: definition.id,
        agentFolder,
        portableHash,
      });
    const validationFailed =
      definition.metadata?.portable_scheduler_validation_failed === true;
    const effectiveEnabled = definition.enabled === true;
    const runTimeout = resolveSchedulerRunTimeout(
      definition.run_timeout_seconds,
      {
        present: Object.prototype.hasOwnProperty.call(
          definition,
          "run_timeout_seconds"
        ),
        source: definition.run_timeout_source,
      }
    );
    const normalizedRule =
      validationFailed && !isObjectRecord(definition.schedule_rule)
        ? null
        : normalizeScheduleRule(definition.schedule_rule, {
            timezone:
              definition.timezone || definition.schedule_rule?.timezone,
          });
    const status =
      validationFailed
        ? definition.status
        : !effectiveEnabled
        ? "paused"
        : runtimeState.runtime_status === "stopped" ||
          runtimeState.runtime_status === "failed"
        ? runtimeState.runtime_status
        : "active";
    const nextRunAt =
      status === "active"
        ? runtimeState.next_run_at ||
          nextScheduleRunInWindow(normalizedRule, definition,
            definition.end_at && runtimeState.last_triggered_at > runtimeState.first_discovered_at
              ? runtimeState.last_triggered_at : runtimeState.first_discovered_at)
        : null;
    const availabilityState = effectiveEnabled ? "active" : "paused";
    const availabilityReason = validationFailed
      ? "Browser Root portable scheduler is invalid"
      : effectiveEnabled
        ? "Browser Root portable scheduler is enabled"
        : "Browser Root portable scheduler is disabled";
    return {
      id: definition.id,
      selection_identity: definition.selection_identity ?? selectionIdentity(definition, getPortableSchedulersJsonPath(agentFolder)),
      host_session_id: `portable:${agentFolder}`,
      agent_id: definition.agent_id,
      created_by: definition.created_by,
      schedule_kind: "host_schedule",
      start_at: definition.start_at || null,
      end_at: definition.end_at || null,
      status,
      title: definition.title || null,
      input_text: definition.command_text,
      interval_ms: null,
      normalized_command: definition.normalized_command,
      next_run_at: nextRunAt,
      availability_state: availabilityState,
      availability_reason: availabilityReason,
      run_timeout_seconds: runTimeout.seconds,
      run_timeout_source: runTimeout.source,
      run_timeout_explicit: runTimeout.explicit,
      metadata: {
        ...definition.metadata,
        source: "browser_root_project_schedulers_json",
        schedule_rule: normalizedRule,
        timezone: normalizedRule?.timezone || null,
        target_binding: {
          kind: "setup_snapshot",
          agent_id: definition.agent_id,
          setup_snapshot: definition.setup_snapshot,
        },
        target_binding_scope: "portable_setup_snapshot",
        missed_run_policy: "skip_without_catch_up",
        catch_up_burst: false,
        p12_5_scheduler_tab: true,
        setup_snapshot_copied: true,
        source_session_references_present: false,
        storage_owner: PORTABLE_SCHEDULER_STORAGE_OWNER,
        runtime_state_owner: PORTABLE_SCHEDULER_RUNTIME_STATE_OWNER,
        portable_agent_folder: agentFolder,
        portable_schedulers_json_path: getPortableSchedulersJsonPath(agentFolder),
        portable_definition_hash: portableHash,
        effective_enabled: effectiveEnabled,
      },
      created_at: definition.created_at,
      updated_at: definition.updated_at,
      last_triggered_at: runtimeState?.last_triggered_at || null,
      last_dispatched_message_id:
        runtimeState?.last_dispatched_message_id || null,
      last_skipped_at: runtimeState?.last_skipped_at || null,
      skip_count: runtimeState?.skip_count || 0,
      dispatch_count: runtimeState?.dispatch_count || 0,
      stopped_at: definition.status === "stopped" ? definition.updated_at : null,
      stopped_by: null,
      stop_reason: null,
    };
  }

  listSchedules() {
    const projectIndexGeneration = this.getProjectIndexGeneration();
    if (
      projectIndexGeneration !== null &&
      this.cachedSchedules &&
      this.cachedProjectIndexGeneration === projectIndexGeneration
    ) {
      return deepCloneJson(this.cachedSchedules, "cached portable schedules").map(row => applyScheduleWindow(row, this.now()));
    }
    const schedules = [];
    for (const entry of this.getBrowserRootProjectFolders()) {
      for (const definition of this.readDefinitionsForFolder(
        entry.agent_folder,
        { tolerateInvalid: true }
      )) {
        schedules.push(
          this.definitionToSchedule(definition, {
            agentFolder: entry.agent_folder,
          })
        );
      }
    }
    const sortedSchedules = schedules.sort((a, b) => {
      const aNext = a.next_run_at || "9999";
      const bNext = b.next_run_at || "9999";
      if (aNext !== bNext) return aNext.localeCompare(bNext);
      return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    });
    if (projectIndexGeneration !== null) {
      this.cachedProjectIndexGeneration = projectIndexGeneration;
      this.cachedSchedules = deepCloneJson(
        sortedSchedules,
        "portable schedules"
      );
    }
    return sortedSchedules.map(row => applyScheduleWindow(row, this.now()));
  }

  getSchedule(scheduleId, selectedIdentity) {
    const normalizedId = normalizeRequiredString(scheduleId, "scheduleId");
    if (selectedIdentity != null) {
      const { agentFolder, entries, index } = this.findSavedSchedule(normalizedId, undefined, selectedIdentity);
      const now = this.now();
      const definition = this.readSavedDefinition(entries[index], {
        now, index, agentFolder, filePath: getPortableSchedulersJsonPath(agentFolder), tolerateInvalid: true,
      });
      return applyScheduleWindow(this.definitionToSchedule(definition, { agentFolder }), now);
    }
    return (
      this.listSchedules().find((schedule) => schedule.id === normalizedId) ||
      null
    );
  }

  listDueSchedules(now, { limit = 50 } = {}) {
    const dueAt = normalizeRequiredString(now, "now");
    return this.listSchedules()
      .filter(
        (schedule) =>
          schedule.status === "active" &&
          scheduleWindowAllowsRun(schedule, dueAt) &&
          schedule.next_run_at &&
          schedule.next_run_at <= dueAt
      )
      .slice(0, limit);
  }

  createSchedule(input, { agentFolder } = {}) {
    const now = this.now();
    const canonicalAgentFolder = this.assertBrowserRootProjectFolder(
      agentFolder
    );
    const filePath = getPortableSchedulersJsonPath(canonicalAgentFolder);
    const portableFileInitialized = !existsSync(filePath);
    const definition = normalizePortableScheduleForFile(
      {
        ...input,
        id: input.id || randomUUID(),
        created_at: now,
        updated_at: now,
      },
      { now, agentFolder: canonicalAgentFolder }
    );
    const existing = readPortableFile(filePath).schedulers;
    if (existing.some((entry) => savedScheduleId(entry, filePath) === definition.id)) {
      throw new Error(`portable scheduler already exists: ${definition.id}`);
    }
    const writeResult = this.writeSavedEntriesForFolder(
      canonicalAgentFolder,
      [...existing, serializePortableScheduleForFile(definition)],
      { refreshProjectIndex: portableFileInitialized }
    );
    const schedule = this.definitionToSchedule(definition, {
      agentFolder: canonicalAgentFolder,
    });
    return {
      ...schedule,
      portable_file_initialized: portableFileInitialized,
      portable_project_index_reconciled:
        writeResult.project_index_reconciled,
      portable_project_index_reconciliation_error:
        writeResult.project_index_reconciliation_error,
    };
  }

  updateSchedule(scheduleId, updates, selectedIdentity, existingSchedule = this.getSchedule(scheduleId, selectedIdentity)) {
    if (!existingSchedule) throw new Error("Host schedule not found");
    const agentFolder = existingSchedule.metadata.portable_agent_folder;
    const requestedAgentFolder =
      normalizeOptionalString(updates?.setup_snapshot?.agent_folder) ||
      normalizeOptionalString(
        updates?.metadata?.target_binding?.setup_snapshot?.agent_folder
      );
    if (requestedAgentFolder) {
      const canonicalRequestedFolder =
        this.assertBrowserRootProjectFolder(requestedAgentFolder);
      if (canonicalRequestedFolder !== agentFolder) {
        throw schedulerContractError(
          "portable_scheduler_target_move_not_supported",
          "Moving a portable Scheduler between Browser Root projects is not supported"
        );
      }
    }
    const { entries, index } = this.findSavedSchedule(scheduleId, agentFolder, selectedIdentity);
    const saved = entries[index];
    const metadata = { ...saved.metadata, ...updates.metadata };
    if (updates.schedule_rule) metadata.schedule_rule = updates.schedule_rule;
    if (updates.timezone) metadata.timezone = updates.timezone;
    const now = this.now();
    const updated = normalizePortableScheduleForFile(
      {
        ...saved,
        ...updates,
        metadata,
        id: scheduleId,
        created_at: saved.created_at,
        updated_at: now,
      },
      { now, agentFolder }
    );
    entries[index] = serializePortableScheduleForFile(updated);
    this.writeSavedEntriesForFolder(agentFolder, entries);
    return this.definitionToSchedule(updated, {
      agentFolder,
    });
  }

  findSavedSchedule(scheduleId, expectedFolder, selectedIdentity) {
    let match;
    for (const project of this.getBrowserRootProjectFolders({ mutation: true })) {
      const agentFolder = project.agent_folder;
      const filePath = getPortableSchedulersJsonPath(agentFolder);
      let entries;
      try {
        entries = readPortableFile(filePath).schedulers;
      } catch (error) {
        if (agentFolder === expectedFolder || error.code !== "scheduler_portable_file_invalid") throw error;
        continue; // A malformed sibling file has no readable schedule definitions.
      }
      for (const [index, entry] of entries.entries()) {
        if (savedScheduleId(entry, filePath) !== scheduleId) continue;
        if (match) throw new Error("Host schedule ID is ambiguous");
        match = { agentFolder, entries, index };
      }
    }
    if (!match || (expectedFolder && expectedFolder !== match.agentFolder)) {
      throw new Error("Host schedule not found");
    }
    if (selectedIdentity != null) {
      const entry = match.entries[match.index];
      const filePath = getPortableSchedulersJsonPath(match.agentFolder);
      if (selectionIdentity(entry, filePath) !== selectedIdentity && savedContentHash(filePath, entry) !== selectedIdentity) {
        throw schedulerContractError("scheduler_selection_changed", "The selected schedule has changed.");
      }
    }
    return match;
  }

  deleteSchedule(scheduleId, selectedIdentity) {
    const id = normalizeRequiredString(scheduleId, "scheduleId");
    const listed = selectedIdentity == null ? (this.cachedSchedules || []).filter(schedule => schedule.id === id) : [];
    if (listed.length > 1) throw new Error("Host schedule ID is ambiguous");
    const previous = listed[0];
    const { agentFolder, entries, index } = this.findSavedSchedule(id, previous?.metadata.portable_agent_folder, selectedIdentity);
    const entry = entries[index];
    if (previous && (
      (previous.metadata.portable_scheduler_generated_id && normalizeOptionalString(entry?.id)) ||
      (entry?.created_at && normalizeOptionalString(entry.created_at) !== previous.created_at)
    )) {
      throw new Error("Host schedule identity changed");
    }
    entries.splice(index, 1);
    this.writeSavedEntriesForFolder(agentFolder, entries);
    this.runtimeStore.deletePortableScheduleRuntimeState({ scheduleId: id, agentFolder });
    return { schedule_id: id, schedule_kind: "host_schedule" };
  }

  recordScheduleDispatch(
    scheduleId,
    {
      triggeredAt,
      nextRunAt,
      dispatchedMessageId,
      status = null,
      expectedPortableHash = null,
    }
  ) {
    this.invalidateScheduleCache();
    const schedule = this.getSchedule(scheduleId);
    if (!schedule) {
      if (expectedPortableHash != null) return null;
      throw new Error("Host schedule not found");
    }
    if (
      expectedPortableHash != null &&
      (schedule.metadata.portable_definition_hash !== expectedPortableHash ||
        schedule.metadata.effective_enabled === false ||
        schedule.status !== "active")
    ) {
      return null;
    }
    const agentFolder = schedule.metadata.portable_agent_folder;
    const updated = this.runtimeStore.recordPortableScheduleDispatch({
      scheduleId,
      agentFolder,
      portableHash: schedule.metadata.portable_definition_hash,
      expectedPortableHash,
      triggeredAt,
      nextRunAt,
      dispatchedMessageId,
      status,
    });
    this.invalidateScheduleCache();
    return updated ? this.getSchedule(scheduleId) : null;
  }

  recordScheduleSkip(
    scheduleId,
    { triggeredAt, nextRunAt, status = null, expectedPortableHash = null }
  ) {
    this.invalidateScheduleCache();
    const schedule = this.getSchedule(scheduleId);
    if (!schedule) {
      if (expectedPortableHash != null) return null;
      throw new Error("Host schedule not found");
    }
    if (
      expectedPortableHash != null &&
      (schedule.metadata.portable_definition_hash !== expectedPortableHash ||
        schedule.metadata.effective_enabled === false ||
        schedule.status !== "active")
    ) {
      return null;
    }
    const agentFolder = schedule.metadata.portable_agent_folder;
    const updated = this.runtimeStore.recordPortableScheduleSkip({
      scheduleId,
      agentFolder,
      portableHash: schedule.metadata.portable_definition_hash,
      expectedPortableHash,
      triggeredAt,
      nextRunAt,
      status,
    });
    this.invalidateScheduleCache();
    return updated ? this.getSchedule(scheduleId) : null;
  }
}
