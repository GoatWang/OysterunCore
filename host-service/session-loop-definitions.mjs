import { writeAtomicTextFile } from "./atomic-file.mjs";
import { hostStoragePath } from "./storage-layout.mjs";
import { createHash, randomUUID } from "crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { dirname, join, resolve } from "path";
import { getConfigDir } from "./config.mjs";
import { readAgentFolderAvailability } from "./agent-folder-availability.mjs";

export const SESSION_LOOP_DEFINITIONS_VERSION = 1;
export const SESSION_LOOP_DEFINITION_STORAGE_OWNER =
  "agent_folder_oysterun_loops_json";
export const SESSION_LOOP_RUNTIME_OWNER =
  "host_config_session_loop_lifecycle_json";
export const SESSION_LOOP_DEFINITION_KIND = "in_session_loop_definition";
export const SESSION_LOOP_ACTIVE_REASON =
  "P073 durable in-session Loop lifecycle is enabled for this live session";
export const SESSION_LOOP_PAUSED_REASON =
  "P073 durable in-session Loop lifecycle is disabled for this live session";
export const SESSION_LOOP_DUE_DISPATCH_PATH =
  "routec_matrix_loop_execution_event";
export const SESSION_LOOP_LIFECYCLE_VERSION = 1;
export const SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT = 64;
export const SESSION_LOOP_LIFECYCLE_FILENAME =
  "session_loop_lifecycle.json";
export const SESSION_LOOP_RECONCILIATION_ERROR_CODE =
  "session_loop_lifecycle_reconciliation_failed";
export const SESSION_LOOP_DEFINITION_REVISION_ALGORITHM = "sha256";
export const SESSION_LOOP_DEFINITION_UNAVAILABLE_GRACE_MS = 10_000;
export const SESSION_LOOP_INCIDENT_HISTORY_LIMIT = 16;

const LOOP_DEFINITION_ROOT_KEYS = new Set(["version", "loops"]);
const LOOP_DEFINITION_ALLOWED_KEYS = new Set([
  "id",
  "interval_token",
  "interval_ms",
  "command_text",
  "start_at",
  "end_at",
  "created_at",
  "updated_at",
  "source",
]);
const LOOP_DEFINITION_FORBIDDEN_RUNTIME_KEYS = new Set([
  "enabled",
  "default_enabled",
  "status",
  "next_run_at",
  "last_run_at",
  "last_status",
  "last_error",
  "run_count",
  "dispatch_count",
  "skip_count",
  "skipped_busy_count",
]);
const LOOP_LIFECYCLE_SESSION_ALLOWED_KEYS = new Set([
  "host_session_id",
  "agent_id",
  "agent_folder",
  "updated_at",
  "loops",
  "terminal_evidence",
]);
const LOOP_LIFECYCLE_STATE_ALLOWED_KEYS = new Set([
  "id",
  "definition_revision",
  "enabled",
  "status",
  "cadence_anchor_at",
  "next_run_at",
  "pending_occurrence",
  "suspension_reason",
  "last_run_at",
  "last_status",
  "last_error",
  "dispatch_count",
  "skip_count",
  "last_dispatched_message_id",
  "definition_snapshot",
  "definition_generation",
  "availability_state",
  "unavailable_since",
  "unavailable_observations",
  "candidate_definition",
  "candidate_revision",
  "incidents",
  "migration_receipt",
  "updated_at",
  "evidence",
]);
const LOOP_LIFECYCLE_EVIDENCE_ALLOWED_KEYS = new Set([
  "transition",
  "recorded_at",
  "loop_id",
  "occurrence_id",
  "reason",
  "append_identity_sha256",
]);
const LOOP_PENDING_OCCURRENCE_ALLOWED_KEYS = new Set([
  "occurrence_id",
  "due_at",
  "state",
  "retry_at",
  "attempt_count",
  "message_id",
  "matrix_event_id",
  "started_at",
]);
const ACTIVE_AGENT_FOLDER_MUTATIONS = new Set();

const LOOP_INCIDENT_ALLOWED_KEYS = new Set([
  "id",
  "generation",
  "reason",
  "definition_revision",
  "candidate_revision",
  "created_at",
  "resolved_at",
  "recovery_options",
  "notification_key",
]);

const INTERVAL_UNITS_MS = Object.freeze({
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
});

function isObjectRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hashText(value) {
  return createHash("sha256")
    .update(String(value || ""))
    .digest("hex");
}

function definitionRevision(definition) {
  return hashText(
    JSON.stringify({
      id: definition.id,
      interval_token: definition.interval_token,
      interval_ms: definition.interval_ms,
      command_text: definition.command_text,
      start_at: definition.start_at,
      end_at: definition.end_at,
    })
  );
}

function normalizeDefinitionRevision(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new Error("Loop definition_revision must be a SHA-256 identity");
  }
  return value;
}

function assertAllowedObjectKeys(value, allowedKeys, label) {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`${label} contains unsupported field ${key}`);
    }
  }
}

function nowIso(clock = () => new Date()) {
  const value = clock();
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function addMilliseconds(isoTimestamp, milliseconds) {
  const time = Date.parse(isoTimestamp);
  if (!Number.isFinite(time)) {
    throw new Error(`Invalid ISO timestamp: ${isoTimestamp}`);
  }
  return new Date(time + milliseconds).toISOString();
}

function computeFirstCadenceBoundaryAfter({ anchorAt, intervalMs, after }) {
  const anchorMs = Date.parse(anchorAt || "");
  const afterMs = Date.parse(after || "");
  if (!Number.isFinite(anchorMs) || !Number.isFinite(afterMs)) {
    throw new Error("Loop cadence boundary requires valid ISO timestamps");
  }
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new Error("Loop cadence boundary requires a positive interval");
  }
  if (afterMs < anchorMs) return new Date(anchorMs).toISOString();
  const elapsed = afterMs - anchorMs;
  const steps = Math.floor(elapsed / intervalMs) + 1;
  return new Date(anchorMs + steps * intervalMs).toISOString();
}

function normalizeRequiredString(value, fieldName) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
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

function normalizeNonNegativeInteger(value, fieldName) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${fieldName} must be a non-negative integer`);
  }
  return value;
}

function normalizeNullableString(value, fieldName) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error(`${fieldName} must be a string or null`);
  }
  return value.trim() || null;
}

function normalizeOptionalNonNegativeInteger(value, fieldName, fallback = 0) {
  if (value === undefined || value === null) return fallback;
  return normalizeNonNegativeInteger(value, fieldName);
}

function safeDefinitionCommandSummary(commandText) {
  const normalized = String(commandText || "").replace(/\s+/g, " ").trim();
  if (!normalized) return "[command unavailable]";
  return `[redacted command sha256:${hashText(normalized).slice(0, 16)}]`;
}

function snapshotDefinition(definition) {
  return normalizeLoopDefinition(
    {
      ...definition,
      command_text: safeDefinitionCommandSummary(definition.command_text),
    },
    { existing: definition }
  );
}

function normalizeDefinitionSnapshot(value, fieldName) {
  if (value === null || value === undefined) return null;
  try {
    return snapshotDefinition(value);
  } catch (err) {
    throw new Error(`${fieldName} is invalid: ${err.message}`);
  }
}

function normalizeLoopIncident(value) {
  if (!isObjectRecord(value)) throw new Error("Loop incident must be an object");
  assertAllowedObjectKeys(value, LOOP_INCIDENT_ALLOWED_KEYS, "Loop incident");
  const recoveryOptions = Array.isArray(value.recovery_options)
    ? value.recovery_options.map((entry) =>
        normalizeRequiredString(entry, "loop incident recovery option")
      )
    : [];
  return {
    id: normalizeRequiredString(value.id, "loop incident id"),
    generation: normalizeNonNegativeInteger(value.generation, "loop incident generation"),
    reason: normalizeRequiredString(value.reason, "loop incident reason"),
    definition_revision: normalizeDefinitionRevision(value.definition_revision),
    candidate_revision: normalizeDefinitionRevision(value.candidate_revision),
    created_at: normalizeOptionalIsoTimestamp(value.created_at, "loop incident created_at"),
    resolved_at: normalizeOptionalIsoTimestamp(value.resolved_at, "loop incident resolved_at"),
    recovery_options: recoveryOptions,
    notification_key: normalizeRequiredString(
      value.notification_key,
      "loop incident notification_key"
    ),
  };
}

export function normalizeSessionLoopCommandText(value) {
  return normalizeRequiredString(value, "loop command text").replace(/\s+/g, " ");
}

export function parseSessionLoopIntervalToken(value) {
  const intervalToken = normalizeRequiredString(value, "loop interval").toLowerCase();
  const match = intervalToken.match(/^([1-9][0-9]*)([smhd])$/);
  if (!match) {
    throw new Error(
      "Loop interval must use a positive integer with unit s, m, h, or d"
    );
  }
  const amount = Number(match[1]);
  const unit = match[2];
  return {
    interval_token: `${amount}${unit}`,
    interval_ms: amount * INTERVAL_UNITS_MS[unit],
  };
}

function normalizeAgentFolder(agentFolder) {
  const folder = normalizeRequiredString(agentFolder, "agent folder");
  const realFolder = realpathSync(folder);
  const stats = statSync(realFolder, { throwIfNoEntry: false });
  if (!stats?.isDirectory()) {
    throw new Error("Loop definitions require a valid agent folder");
  }
  return realFolder;
}

function normalizeLoopDefinition(input, { now = null, existing = null } = {}) {
  if (!isObjectRecord(input)) {
    throw new Error("Loop definition entries must be objects");
  }
  for (const key of Object.keys(input)) {
    if (LOOP_DEFINITION_FORBIDDEN_RUNTIME_KEYS.has(key)) {
      throw new Error(`loops.json must not persist runtime field ${key}`);
    }
    if (!LOOP_DEFINITION_ALLOWED_KEYS.has(key)) {
      throw new Error(`loops.json contains unsupported loop field ${key}`);
    }
  }
  const interval = parseSessionLoopIntervalToken(input.interval_token);
  if (
    input.interval_ms !== undefined &&
    Number(input.interval_ms) !== interval.interval_ms
  ) {
    throw new Error("Loop definition interval_ms must match interval_token");
  }
  const createdAt =
    normalizeOptionalIsoTimestamp(input.created_at, "created_at") ||
    existing?.created_at ||
    now ||
    new Date().toISOString();
  const updatedAt =
    normalizeOptionalIsoTimestamp(input.updated_at, "updated_at") ||
    now ||
    createdAt;
  return {
    id: normalizeRequiredString(input.id || existing?.id, "loop id"),
    interval_token: interval.interval_token,
    interval_ms: interval.interval_ms,
    command_text: normalizeRequiredString(input.command_text, "loop command text"),
    start_at: normalizeOptionalIsoTimestamp(input.start_at, "start_at"),
    end_at: normalizeOptionalIsoTimestamp(input.end_at, "end_at"),
    created_at: createdAt,
    updated_at: updatedAt,
    source: normalizeRequiredString(input.source || existing?.source, "loop source"),
  };
}

// P550 (release HP B22): a Loop saved from the GUI or CLI must end after it starts. Checked on create and update
// only, so a definition already stored with such times still loads.
function assertLoopEndsAfterStart(definition) {
  if (!definition.start_at || !definition.end_at) return;
  if (Date.parse(definition.end_at) <= Date.parse(definition.start_at)) {
    throw new Error("Loop end time must be after its start time");
  }
}

function identityKey(definition) {
  return `${definition.interval_ms}:${normalizeSessionLoopCommandText(
    definition.command_text
  )}`;
}

function buildDefinitionId({ intervalMs, commandText }) {
  const digest = hashText(`${intervalMs}:${normalizeSessionLoopCommandText(commandText)}`)
    .slice(0, 16);
  return `loop_${digest}_${randomUUID().slice(0, 8)}`;
}

function serializeDefinitionsPayload(definitions) {
  return `${JSON.stringify(
    {
      version: SESSION_LOOP_DEFINITIONS_VERSION,
      loops: definitions.map((definition) => ({
        id: definition.id,
        interval_token: definition.interval_token,
        interval_ms: definition.interval_ms,
        command_text: definition.command_text,
        start_at: definition.start_at,
        end_at: definition.end_at,
        created_at: definition.created_at,
        updated_at: definition.updated_at,
        source: definition.source,
      })),
    },
    null,
    2
  )}\n`;
}

export class SessionLoopDefinitionStore {
  constructor({ clock = () => new Date() } = {}) {
    this.clock = clock;
  }

  resolveLoopsPath(agentFolder) {
    const folder = normalizeAgentFolder(agentFolder);
    const oysterunDir = join(folder, ".oysterun");
    const loopsPath = join(oysterunDir, "loops.json");
    if (resolve(loopsPath) !== loopsPath || !loopsPath.startsWith(`${folder}/`)) {
      throw new Error("Loop definitions path escaped the agent folder");
    }
    return { agentFolder: folder, oysterunDir, loopsPath };
  }

  readDefinitions(agentFolder) {
    const paths = this.resolveLoopsPath(agentFolder);
    if (!existsSync(paths.loopsPath)) {
      return {
        ...paths,
        version: SESSION_LOOP_DEFINITIONS_VERSION,
        loops: [],
        file_exists: false,
      };
    }
    const payload = JSON.parse(readFileSync(paths.loopsPath, "utf-8"));
    if (!isObjectRecord(payload)) {
      throw new Error("loops.json root must be an object");
    }
    for (const key of Object.keys(payload)) {
      if (!LOOP_DEFINITION_ROOT_KEYS.has(key)) {
        throw new Error(`loops.json contains unsupported root field ${key}`);
      }
    }
    if (payload.version !== SESSION_LOOP_DEFINITIONS_VERSION) {
      throw new Error("loops.json version is unsupported");
    }
    if (!Array.isArray(payload.loops)) {
      throw new Error("loops.json loops must be an array");
    }
    const seen = new Set();
    const loops = payload.loops.map((entry) => {
      const definition = normalizeLoopDefinition(entry);
      const key = identityKey(definition);
      if (seen.has(key)) {
        throw new Error("loops.json contains duplicate interval/command definitions");
      }
      seen.add(key);
      return definition;
    });
    return {
      ...paths,
      version: payload.version,
      loops,
      file_exists: true,
    };
  }

  writeDefinitions(agentFolder, definitions) {
    const paths = this.resolveLoopsPath(agentFolder);
    const now = nowIso(this.clock);
    const normalized = definitions.map((entry) =>
      normalizeLoopDefinition(entry, { now, existing: entry })
    );
    const seen = new Set();
    for (const definition of normalized) {
      const key = identityKey(definition);
      if (seen.has(key)) {
        throw new Error("Loop definition duplicate identity is not allowed");
      }
      seen.add(key);
    }
    mkdirSync(paths.oysterunDir, { recursive: true });
    const tempPath = `${paths.loopsPath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tempPath, serializeDefinitionsPayload(normalized));
    renameSync(tempPath, paths.loopsPath);
    return this.readDefinitions(paths.agentFolder);
  }

  createDefinition({
    agentFolder,
    intervalToken,
    intervalMs = null,
    commandText,
    startAt = null,
    endAt = null,
    source,
  }) {
    const current = this.readDefinitions(agentFolder);
    const interval = parseSessionLoopIntervalToken(intervalToken);
    if (intervalMs !== null && Number(intervalMs) !== interval.interval_ms) {
      throw new Error("Loop interval_ms must match interval token");
    }
    const now = nowIso(this.clock);
    const candidate = normalizeLoopDefinition(
      {
        id: buildDefinitionId({
          intervalMs: interval.interval_ms,
          commandText,
        }),
        interval_token: interval.interval_token,
        interval_ms: interval.interval_ms,
        command_text: commandText,
        start_at: startAt,
        end_at: endAt,
        created_at: now,
        updated_at: now,
        source,
      },
      { now }
    );
    assertLoopEndsAfterStart(candidate);
    const existing = current.loops.find((definition) => {
      return identityKey(definition) === identityKey(candidate);
    });
    if (existing) {
      return {
        status: "already_exists",
        duplicate_prevented: true,
        definition: existing,
        file_mutated: false,
        storage: current,
      };
    }
    const written = this.writeDefinitions(current.agentFolder, [
      ...current.loops,
      candidate,
    ]);
    return {
      status: "created",
      duplicate_prevented: false,
      definition: written.loops.find((definition) => definition.id === candidate.id),
      file_mutated: true,
      storage: written,
    };
  }

  // P506 G7: a field left out (undefined) keeps its stored value; null clears
  // an optional time.
  updateDefinition({
    agentFolder,
    loopId,
    intervalToken,
    intervalMs = null,
    commandText,
    startAt,
    endAt,
    source = "session_loop_gui",
  }) {
    const current = this.readDefinitions(agentFolder);
    const existing = current.loops.find((definition) => definition.id === loopId);
    if (!existing) {
      throw new Error("Loop definition not found for this session");
    }
    const interval = parseSessionLoopIntervalToken(
      intervalToken === undefined ? existing.interval_token : intervalToken
    );
    if (intervalMs !== null && Number(intervalMs) !== interval.interval_ms) {
      throw new Error("Loop interval_ms must match interval token");
    }
    const now = nowIso(this.clock);
    const updated = normalizeLoopDefinition(
      {
        id: existing.id,
        interval_token: interval.interval_token,
        interval_ms: interval.interval_ms,
        command_text: commandText === undefined ? existing.command_text : commandText,
        start_at: startAt === undefined ? existing.start_at ?? null : startAt,
        end_at: endAt === undefined ? existing.end_at ?? null : endAt,
        created_at: existing.created_at,
        updated_at: now,
        source: source || existing.source,
      },
      { now, existing }
    );
    assertLoopEndsAfterStart(updated);
    const duplicate = current.loops.find(
      (definition) =>
        definition.id !== existing.id && identityKey(definition) === identityKey(updated)
    );
    if (duplicate) {
      throw new Error(
        "A loop definition with the same interval and command already exists for this agent folder"
      );
    }
    if (definitionRevision(existing) === definitionRevision(updated)) {
      return {
        status: "unchanged",
        definition: existing,
        file_mutated: false,
        storage: current,
      };
    }
    const written = this.writeDefinitions(
      current.agentFolder,
      current.loops.map((definition) =>
        definition.id === existing.id ? updated : definition
      )
    );
    return {
      status: "updated",
      definition: written.loops.find((definition) => definition.id === existing.id),
      file_mutated: true,
      storage: written,
    };
  }

  deleteDefinition({ agentFolder, loopId }) {
    const current = this.readDefinitions(agentFolder);
    const existing = current.loops.find((definition) => definition.id === loopId);
    if (!existing) {
      throw new Error("Loop definition not found for this session");
    }
    const written = this.writeDefinitions(
      current.agentFolder,
      current.loops.filter((definition) => definition.id !== loopId)
    );
    return {
      status: "deleted",
      schedule_id: existing.id,
      definition: existing,
      file_mutated: true,
      storage: written,
    };
  }
}

const LOOP_LIFECYCLE_EVIDENCE_STATES = new Set([
  "authority-initialized",
  "enabled",
  "disabled",
  "due",
  "busy-skip",
  "retry-scheduled",
  "execution-started",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
  "session-suspended",
  "session-resumed",
  "interrupted-by-host-lifecycle",
]);

function normalizeLifecycleEvidence(entry) {
  if (!isObjectRecord(entry)) {
    throw new Error("Loop lifecycle evidence entries must be objects");
  }
  assertAllowedObjectKeys(
    entry,
    LOOP_LIFECYCLE_EVIDENCE_ALLOWED_KEYS,
    "Loop lifecycle evidence"
  );
  const transition = normalizeRequiredString(
    entry.transition,
    "loop lifecycle evidence transition"
  );
  if (!LOOP_LIFECYCLE_EVIDENCE_STATES.has(transition)) {
    throw new Error(`Unsupported Loop lifecycle evidence transition ${transition}`);
  }
  return {
    transition,
    recorded_at: normalizeOptionalIsoTimestamp(
      entry.recorded_at,
      "loop lifecycle evidence recorded_at"
    ),
    loop_id: normalizeRequiredString(entry.loop_id, "loop lifecycle evidence loop_id"),
    occurrence_id: normalizeNullableString(
      entry.occurrence_id,
      "loop lifecycle evidence occurrence_id"
    ),
    reason: normalizeNullableString(
      entry.reason,
      "loop lifecycle evidence reason"
    ),
    append_identity_sha256: normalizeNullableString(
      entry.append_identity_sha256,
      "loop lifecycle evidence append_identity_sha256"
    ),
  };
}

function normalizePendingOccurrence(value, loopId) {
  if (value === null || value === undefined) return null;
  if (!isObjectRecord(value)) {
    throw new Error("Loop pending_occurrence must be an object or null");
  }
  assertAllowedObjectKeys(
    value,
    LOOP_PENDING_OCCURRENCE_ALLOWED_KEYS,
    "Loop pending_occurrence"
  );
  const occurrenceId = normalizeRequiredString(
    value.occurrence_id,
    "loop pending occurrence_id"
  );
  if (!occurrenceId.startsWith(`occ_${hashText(`${loopId}:`).slice(0, 8)}`)) {
    throw new Error("Loop pending occurrence identity does not match loop authority");
  }
  const state = normalizeRequiredString(value.state, "loop pending state");
  if (
    ![
      "due",
      "busy-waiting",
      "dispatching",
      "failed-retry",
      "interrupted",
    ].includes(state)
  ) {
    throw new Error(`Unsupported Loop pending occurrence state ${state}`);
  }
  return {
    occurrence_id: occurrenceId,
    due_at: normalizeOptionalIsoTimestamp(value.due_at, "loop pending due_at"),
    state,
    retry_at: normalizeOptionalIsoTimestamp(value.retry_at, "loop pending retry_at"),
    attempt_count: normalizeNonNegativeInteger(
      value.attempt_count,
      "loop pending attempt_count"
    ),
    message_id: normalizeRequiredString(
      value.message_id,
      "loop pending message_id"
    ),
    matrix_event_id: normalizeNullableString(
      value.matrix_event_id,
      "loop pending matrix_event_id"
    ),
    started_at: normalizeOptionalIsoTimestamp(
      value.started_at,
      "loop pending started_at"
    ),
  };
}

function normalizeLifecycleState(value) {
  if (!isObjectRecord(value)) {
    throw new Error("Loop lifecycle state must be an object");
  }
  assertAllowedObjectKeys(
    value,
    LOOP_LIFECYCLE_STATE_ALLOWED_KEYS,
    "Loop lifecycle state"
  );
  const id = normalizeRequiredString(value.id, "loop lifecycle id");
  const status = normalizeRequiredString(value.status, "loop lifecycle status");
  if (![
    "active",
    "disabled",
    "suspended",
    "provisional",
    "expired",
    "cancelled",
  ].includes(status)) {
    throw new Error(`Unsupported Loop lifecycle status ${status}`);
  }
  const evidence = Array.isArray(value.evidence)
    ? value.evidence.map(normalizeLifecycleEvidence)
    : (() => {
        throw new Error("Loop lifecycle evidence must be an array");
      })();
  if (evidence.length > SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT) {
    throw new Error("Loop lifecycle evidence exceeds the bounded retention limit");
  }
  return {
    id,
    definition_revision: normalizeDefinitionRevision(value.definition_revision),
    enabled: value.enabled === true,
    status,
    cadence_anchor_at: normalizeOptionalIsoTimestamp(
      value.cadence_anchor_at,
      "loop cadence_anchor_at"
    ),
    next_run_at: normalizeOptionalIsoTimestamp(value.next_run_at, "loop next_run_at"),
    pending_occurrence: normalizePendingOccurrence(value.pending_occurrence, id),
    suspension_reason: normalizeNullableString(
      value.suspension_reason,
      "loop suspension_reason"
    ),
    last_run_at: normalizeOptionalIsoTimestamp(value.last_run_at, "loop last_run_at"),
    last_status: normalizeNullableString(value.last_status, "loop last_status"),
    last_error: normalizeNullableString(value.last_error, "loop last_error"),
    dispatch_count: normalizeNonNegativeInteger(
      value.dispatch_count,
      "loop dispatch_count"
    ),
    skip_count: normalizeNonNegativeInteger(value.skip_count, "loop skip_count"),
    last_dispatched_message_id: normalizeNullableString(
      value.last_dispatched_message_id,
      "loop last_dispatched_message_id"
    ),
    definition_snapshot: normalizeDefinitionSnapshot(
      value.definition_snapshot,
      "loop definition_snapshot"
    ),
    definition_generation: normalizeOptionalNonNegativeInteger(
      value.definition_generation,
      "loop definition_generation"
    ),
    availability_state: normalizeRequiredString(
      value.availability_state || "available",
      "loop availability_state"
    ),
    unavailable_since: normalizeOptionalIsoTimestamp(
      value.unavailable_since,
      "loop unavailable_since"
    ),
    unavailable_observations: normalizeOptionalNonNegativeInteger(
      value.unavailable_observations,
      "loop unavailable_observations"
    ),
    candidate_definition: normalizeDefinitionSnapshot(
      value.candidate_definition,
      "loop candidate_definition"
    ),
    candidate_revision: normalizeDefinitionRevision(value.candidate_revision),
    incidents: Array.isArray(value.incidents)
      ? value.incidents.map(normalizeLoopIncident).slice(-SESSION_LOOP_INCIDENT_HISTORY_LIMIT)
      : [],
    migration_receipt: normalizeNullableString(
      value.migration_receipt,
      "loop migration_receipt"
    ),
    updated_at: normalizeOptionalIsoTimestamp(value.updated_at, "loop updated_at"),
    evidence,
  };
}

function normalizeLifecycleSession(value) {
  if (!isObjectRecord(value)) {
    throw new Error("Loop lifecycle session must be an object");
  }
  assertAllowedObjectKeys(
    value,
    LOOP_LIFECYCLE_SESSION_ALLOWED_KEYS,
    "Loop lifecycle session"
  );
  if (!Array.isArray(value.loops)) {
    throw new Error("Loop lifecycle session loops must be an array");
  }
  const loops = value.loops.map(normalizeLifecycleState);
  const terminalEvidence = Array.isArray(value.terminal_evidence)
    ? value.terminal_evidence.map(normalizeLifecycleEvidence)
    : value.terminal_evidence === undefined
      ? []
      : (() => {
          throw new Error("Loop lifecycle terminal_evidence must be an array");
        })();
  if (terminalEvidence.length > SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT) {
    throw new Error("Loop lifecycle terminal evidence exceeds bounded retention");
  }
  const ids = new Set();
  for (const loop of loops) {
    if (ids.has(loop.id)) {
      throw new Error(`Loop lifecycle session contains duplicate ${loop.id}`);
    }
    ids.add(loop.id);
  }
  return {
    host_session_id: normalizeRequiredString(
      value.host_session_id,
      "loop lifecycle host_session_id"
    ),
    agent_id: normalizeRequiredString(value.agent_id, "loop lifecycle agent_id"),
    agent_folder: normalizeRequiredString(
      value.agent_folder,
      "loop lifecycle agent_folder"
    ),
    updated_at: normalizeOptionalIsoTimestamp(
      value.updated_at,
      "loop lifecycle session updated_at"
    ),
    loops,
    terminal_evidence: terminalEvidence,
  };
}

function serializeLifecyclePayload(sessions) {
  return `${JSON.stringify(
    {
      version: SESSION_LOOP_LIFECYCLE_VERSION,
      retention: {
        evidence_per_loop: SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT,
      },
      sessions,
    },
    null,
    2
  )}\n`;
}

export class SessionLoopLifecycleStore {
  constructor({ configDir = getConfigDir(), clock = () => new Date() } = {}) {
    this.configDir = resolve(
      normalizeRequiredString(configDir, "Loop lifecycle config directory")
    );
    this.clock = clock;
    this.lifecyclePath = hostStoragePath(this.configDir, SESSION_LOOP_LIFECYCLE_FILENAME);
    if (
      resolve(this.lifecyclePath) !== this.lifecyclePath ||
      !this.lifecyclePath.startsWith(`${this.configDir}/`)
    ) {
      throw new Error("Loop lifecycle path escaped the Host config directory");
    }
  }

  read() {
    if (!existsSync(this.lifecyclePath)) {
      return {
        version: SESSION_LOOP_LIFECYCLE_VERSION,
        retention: {
          evidence_per_loop: SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT,
        },
        sessions: [],
        file_exists: false,
        lifecycle_path: this.lifecyclePath,
      };
    }
    let payload;
    try {
      payload = JSON.parse(readFileSync(this.lifecyclePath, "utf-8"));
    } catch (err) {
      throw new Error(`Loop lifecycle authority is corrupt: ${err.message}`);
    }
    if (!isObjectRecord(payload)) {
      throw new Error("Loop lifecycle authority root must be an object");
    }
    for (const key of Object.keys(payload)) {
      if (!["version", "retention", "sessions"].includes(key)) {
        throw new Error(`Loop lifecycle authority contains unsupported root field ${key}`);
      }
    }
    if (payload.version !== SESSION_LOOP_LIFECYCLE_VERSION) {
      throw new Error("Loop lifecycle authority version is unsupported");
    }
    if (
      !isObjectRecord(payload.retention) ||
      payload.retention.evidence_per_loop !==
        SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT
    ) {
      throw new Error("Loop lifecycle authority retention contract is invalid");
    }
    if (!Array.isArray(payload.sessions)) {
      throw new Error("Loop lifecycle authority sessions must be an array");
    }
    const sessions = payload.sessions.map(normalizeLifecycleSession);
    const ids = new Set();
    for (const session of sessions) {
      if (ids.has(session.host_session_id)) {
        throw new Error(
          `Loop lifecycle authority contains duplicate session ${session.host_session_id}`
        );
      }
      ids.add(session.host_session_id);
    }
    return {
      version: payload.version,
      retention: payload.retention,
      sessions,
      file_exists: true,
      lifecycle_path: this.lifecyclePath,
    };
  }

  writeSessions(sessions) {
    const normalized = sessions.map(normalizeLifecycleSession);
    writeAtomicTextFile(this.lifecyclePath, serializeLifecyclePayload(normalized));
    return this.read();
  }

  replaceSession(session) {
    const current = this.read();
    const normalized = normalizeLifecycleSession(session);
    const retained = current.sessions.filter(
      (entry) => entry.host_session_id !== normalized.host_session_id
    );
    return this.writeSessions([...retained, normalized]);
  }

  removeAuthority() {
    if (!existsSync(this.lifecyclePath)) {
      return { status: "already_absent", lifecycle_path: this.lifecyclePath };
    }
    unlinkSync(this.lifecyclePath);
    return { status: "removed", lifecycle_path: this.lifecyclePath };
  }
}

function createRuntimeState(
  definition,
  {
    timestamp = new Date().toISOString(),
    reason = "definition_initialized_disabled",
  } = {}
) {
  return {
    id: definition.id,
    definition_revision: definitionRevision(definition),
    enabled: false,
    status: "disabled",
    cadence_anchor_at: null,
    next_run_at: null,
    pending_occurrence: null,
    suspension_reason:
      reason === "definition_initialized_disabled"
        ? "disabled_by_default"
        : reason,
    last_run_at: null,
    last_status: null,
    last_error: null,
    dispatch_count: 0,
    skip_count: 0,
    last_dispatched_message_id: null,
    definition_snapshot: snapshotDefinition(definition),
    definition_generation: 0,
    availability_state: "available",
    unavailable_since: null,
    unavailable_observations: 0,
    candidate_definition: null,
    candidate_revision: null,
    incidents: [],
    migration_receipt: null,
    updated_at: timestamp,
    evidence: [
      {
        transition: "authority-initialized",
        recorded_at: timestamp,
        loop_id: definition.id,
        occurrence_id: null,
        reason,
        append_identity_sha256: null,
      },
    ],
  };
}

export class SessionLoopDefinitionService {
  constructor({
    store = new SessionLoopDefinitionStore(),
    lifecycleStore = new SessionLoopLifecycleStore(),
    clock = () => new Date(),
    recheckMs = 5000,
    unavailableGraceMs = SESSION_LOOP_DEFINITION_UNAVAILABLE_GRACE_MS,
    readAgentFolderAvailabilityFn = readAgentFolderAvailability,
    logger = console,
  } = {}) {
    this.store = store;
    this.lifecycleStore = lifecycleStore;
    this.clock = clock;
    this.recheckMs = recheckMs;
    if (
      !Number.isInteger(unavailableGraceMs) ||
      unavailableGraceMs < 5_000 ||
      unavailableGraceMs > 30_000
    ) {
      throw new Error("Loop definition unavailable grace must be 5000..30000ms");
    }
    this.unavailableGraceMs = unavailableGraceMs;
    this.readAgentFolderAvailability = readAgentFolderAvailabilityFn;
    this.logger = logger;
    this.sessions = new Map();
    this.folderSnapshots = new Map();
    this.agentFolderAvailabilityStates = new Map();
  }

  readLoopTickAgentFolder(runtime) {
    const availability = this.readAgentFolderAvailability(runtime.agent_folder);
    const state = availability.available ? "available" : availability.reason;
    const previous = this.agentFolderAvailabilityStates.get(runtime.host_session_id);
    this.agentFolderAvailabilityStates.set(runtime.host_session_id, state);
    if (state !== previous) {
      if (availability.available && previous) {
        this.logger.info?.(
          `[session-loop] AgentFolder available again; resuming Loop tick for session ${runtime.host_session_id}`
        );
      } else if (availability.reason === "agent_folder_missing") {
        this.logger.warn?.(
          `[session-loop] AgentFolder unavailable; skipping Loop tick for session ${runtime.host_session_id}`
        );
      }
    }
    if (!availability.available && availability.reason !== "agent_folder_missing") {
      throw availability.error || new Error("AgentFolder availability check failed");
    }
    return availability;
  }

  createReconciliationError(
    err,
    {
      category = "lifecycle_reconciliation_failed",
      hostSessionId = null,
      agentId = null,
      agentFolder = null,
      loopId = null,
      retryable = true,
      statusCode = 500,
    } = {}
  ) {
    if (err?.code === SESSION_LOOP_RECONCILIATION_ERROR_CODE) return err;
    const error = new Error(
      `Loop lifecycle reconciliation failed: ${err?.message || String(err)}`,
      { cause: err }
    );
    error.code = SESSION_LOOP_RECONCILIATION_ERROR_CODE;
    error.statusCode = statusCode;
    error.loopReconciliation = {
      category,
      host_session_id: hostSessionId,
      agent_id: agentId,
      agent_folder_sha256: agentFolder ? hashText(agentFolder) : null,
      loop_id: loopId,
      retryable,
      prompt_content_included: false,
    };
    return error;
  }

  runReconciliation(context, operation) {
    try {
      return operation();
    } catch (err) {
      throw this.createReconciliationError(err, context);
    }
  }

  withAgentFolderMutation(agentFolder, operation) {
    const canonicalFolder = this.store.resolveLoopsPath(agentFolder).agentFolder;
    if (ACTIVE_AGENT_FOLDER_MUTATIONS.has(canonicalFolder)) {
      throw this.createReconciliationError(
        new Error("canonical Agent Folder mutation is already in progress"),
        {
          category: "folder_mutation_conflict",
          agentFolder: canonicalFolder,
          retryable: true,
          statusCode: 409,
        }
      );
    }
    ACTIVE_AGENT_FOLDER_MUTATIONS.add(canonicalFolder);
    try {
      return operation(canonicalFolder);
    } finally {
      ACTIVE_AGENT_FOLDER_MUTATIONS.delete(canonicalFolder);
    }
  }

  readDefinitionsForReconciliation(agentFolder) {
    try {
      return this.store.readDefinitions(agentFolder);
    } catch (err) {
      const paths = this.store.resolveLoopsPath(agentFolder);
      return {
        ...paths,
        version: SESSION_LOOP_DEFINITIONS_VERSION,
        loops: [],
        file_exists: existsSync(paths.loopsPath),
        read_error: err?.message || String(err),
      };
    }
  }

  appendTerminalEvidence(session, entry) {
    session.terminal_evidence = [
      ...(session.terminal_evidence || []),
      normalizeLifecycleEvidence(entry),
    ].slice(-SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT);
  }

  persistTerminalEvidence(runtime, entry) {
    return this.withAgentFolderMutation(runtime.agent_folder, () => {
      const lifecycle = this.lifecycleStore.read();
      const persistedSession = lifecycle.sessions.find(
        (candidate) => candidate.host_session_id === runtime.host_session_id
      );
      if (!persistedSession) {
        throw new Error("Loop lifecycle session disappeared before terminal evidence commit");
      }
      if (
        persistedSession.agent_id !== runtime.agent_id ||
        persistedSession.agent_folder !== runtime.agent_folder
      ) {
        throw new Error("Loop lifecycle terminal evidence identity drifted");
      }
      this.appendTerminalEvidence(persistedSession, entry);
      persistedSession.updated_at = nowIso(this.clock);
      this.lifecycleStore.replaceSession(persistedSession);
      runtime.terminal_evidence = [
        ...(persistedSession.terminal_evidence || []),
      ];
      runtime.updated_at = persistedSession.updated_at;
      return entry;
    });
  }

  adoptDefinitionRevision({ state, definition, generation, timestamp }) {
    const occurrenceId = state.pending_occurrence?.occurrence_id || null;
    if (occurrenceId) {
      this.appendEvidence(state, "cancelled", {
        occurrenceId,
        reason: "definition_updated_pending_cancelled",
        recordedAt: timestamp,
      });
    }
    state.definition_revision = definitionRevision(definition);
    state.definition_snapshot = snapshotDefinition(definition);
    state.definition_generation = generation;
    state.availability_state = "available";
    state.unavailable_since = null;
    state.unavailable_observations = 0;
    state.candidate_definition = null;
    state.candidate_revision = null;
    state.pending_occurrence = null;
    state.last_error = null;
    state.status = state.enabled ? "active" : "disabled";
    state.suspension_reason = state.enabled ? null : "owner_disabled";
    state.cadence_anchor_at = state.enabled ? definition.start_at || timestamp : null;
    state.next_run_at = state.enabled
      ? Date.parse(definition.start_at || "") > Date.parse(timestamp)
        ? definition.start_at
        : computeFirstCadenceBoundaryAfter({
            anchorAt: state.cadence_anchor_at,
            intervalMs: definition.interval_ms,
            after: timestamp,
          })
      : null;
    // Historical review incidents are evidence, never ongoing execution authority.
    for (const incident of state.incidents || []) {
      if (!incident.resolved_at) incident.resolved_at = timestamp;
    }
    this.appendEvidence(state, state.enabled ? "session-resumed" : "disabled", {
      reason: "definition_updated_intent_preserved_fresh_cadence",
      recordedAt: timestamp,
    });
  }

  definitionSetSignature(storage) {
    return hashText(
      JSON.stringify(
        {
          file_exists: storage.file_exists === true,
          read_error: storage.read_error ? hashText(storage.read_error) : null,
          definitions: storage.loops
            .map((definition) => [definition.id, definitionRevision(definition)])
            .sort((left, right) => left[0].localeCompare(right[0])),
        }
      )
    );
  }

  nextFolderGeneration(storage, lifecycle) {
    const signature = this.definitionSetSignature(storage);
    const current = this.folderSnapshots.get(storage.agentFolder);
    if (current?.signature === signature) return current.generation;
    const durableGeneration = lifecycle.sessions
      .filter((session) => session.agent_folder === storage.agentFolder)
      .flatMap((session) => session.loops)
      .reduce((maximum, state) => Math.max(maximum, state.definition_generation || 0), 0);
    const generation = Math.max(current?.generation || 0, durableGeneration) + 1;
    this.folderSnapshots.set(storage.agentFolder, { signature, generation });
    return generation;
  }

  currentIncident(state) {
    return [...(state.incidents || [])].reverse().find((incident) => !incident.resolved_at) || null;
  }

  resolveCurrentIncident(state, timestamp) {
    const incident = this.currentIncident(state);
    if (incident) incident.resolved_at = timestamp;
    return incident;
  }

  createIncident({ session, state, reason, generation, candidateRevision = null, timestamp }) {
    const unresolvedEquivalent = (state.incidents || []).find(
      (incident) =>
        !incident.resolved_at &&
        incident.reason === reason &&
        incident.definition_revision === state.definition_revision &&
        incident.candidate_revision === candidateRevision
    );
    if (unresolvedEquivalent) {
      return { incident: unresolvedEquivalent, created: false };
    }
    const notificationKey = hashText(
      [generation, session.agent_folder, session.host_session_id, state.id, reason,
        candidateRevision || state.definition_revision || "none"].join(":")
    );
    const existing = (state.incidents || []).find(
      (incident) => incident.notification_key === notificationKey
    );
    if (existing) return { incident: existing, created: false };
    const incident = normalizeLoopIncident({
      id: `loop_incident_${notificationKey.slice(0, 24)}`,
      generation,
      reason,
      definition_revision: state.definition_revision,
      candidate_revision: candidateRevision,
      created_at: timestamp,
      resolved_at: null,
      recovery_options:
        reason === "legacy_reconciliation_intent_loss"
            ? ["restore_previous_enabled_state", "keep_disabled", "open_loop"]
            : ["restore", "keep_disabled", "open_loop"],
      notification_key: notificationKey,
    });
    state.incidents = [...(state.incidents || []), incident].slice(
      -SESSION_LOOP_INCIDENT_HISTORY_LIMIT
    );
    return { incident, created: true };
  }

  classifyLegacyIntentLoss({ session, state, timestamp, generation }) {
    if (state.migration_receipt) return null;
    const discovered = state.evidence?.some(
      (entry) => entry.reason === "shared_agent_folder_definition_discovered_default_off"
    );
    const removed = session.terminal_evidence?.some(
      (entry) =>
        entry.loop_id === state.id &&
        entry.reason === "shared_agent_folder_definition_removed"
    );
    if (!discovered || !removed) return null;
    state.migration_receipt = `p254:${hashText(
      `${session.host_session_id}:${state.id}:legacy_reconciliation_intent_loss`
    ).slice(0, 24)}`;
    state.status = "suspended";
    state.availability_state = "available";
    state.suspension_reason = "legacy_reconciliation_intent_loss";
    const created = this.createIncident({
      session,
      state,
      reason: "legacy_reconciliation_intent_loss",
      generation,
      timestamp,
    });
    return created.created ? created.incident : null;
  }

  reconcileLifecycleSession({
    session,
    storage,
    generation,
    explicitDeletedLoopId = null,
  }) {
    let storedCanonicalFolder = session.agent_folder;
    if (storedCanonicalFolder !== storage.agentFolder) {
      try {
        storedCanonicalFolder = normalizeAgentFolder(session.agent_folder);
      } catch {
        return { applies: false, mutated: false, session };
      }
    }
    if (storedCanonicalFolder !== storage.agentFolder) {
      return { applies: false, mutated: false, session };
    }

    const timestamp = nowIso(this.clock);
    const statesById = new Map(session.loops.map((state) => [state.id, state]));
    const nextStates = [];
    const createdIncidents = [];
    let mutated = false;
    if (session.agent_folder !== storage.agentFolder) {
      session.agent_folder = storage.agentFolder;
      mutated = true;
    }

    for (const definition of storage.loops) {
      let state = statesById.get(definition.id) || null;
      const revision = definitionRevision(definition);
      if (!state) {
        state = createRuntimeState(definition, {
          timestamp,
          reason: "shared_agent_folder_definition_discovered_default_off",
        });
        state.definition_generation = generation;
        mutated = true;
      } else if (state.definition_revision !== revision ||
        state.availability_state === "changed_review" ||
        state.suspension_reason === "definition_changed_requires_review") {
        if (!state.definition_revision) {
          state.definition_revision = revision;
          state.definition_snapshot = snapshotDefinition(definition);
          state.definition_generation = generation;
          state.availability_state = "available";
          state.suspension_reason = state.enabled ? null : state.suspension_reason;
        } else {
          this.adoptDefinitionRevision({ state, definition, generation, timestamp });
        }
        mutated = true;
      } else {
        const wasUnavailable = state.availability_state !== "available";
        const generationChanged = state.definition_generation !== generation;
        const snapshotMissing = !state.definition_snapshot;
        state.definition_snapshot = snapshotDefinition(definition);
        state.definition_generation = Math.max(state.definition_generation || 0, generation);
        state.availability_state = "available";
        state.unavailable_since = null;
        state.unavailable_observations = 0;
        state.candidate_definition = null;
        state.candidate_revision = null;
        state.last_error = null;
        if (generationChanged || snapshotMissing) mutated = true;
        if (wasUnavailable && state.enabled === true) {
          const now = nowIso(this.clock);
          const cadenceAnchorAt = state.cadence_anchor_at || definition.start_at || now;
          const nextRunAt = computeFirstCadenceBoundaryAfter({
            anchorAt: cadenceAnchorAt,
            intervalMs: definition.interval_ms,
            after: now,
          });
          const endAtMs = Date.parse(definition.end_at || "");
          const nextRunMs = Date.parse(nextRunAt);
          const cadenceExhausted =
            Number.isFinite(endAtMs) && Number.isFinite(nextRunMs) && nextRunMs >= endAtMs;
          if (cadenceExhausted) state.enabled = false;
          state.status = cadenceExhausted ? "expired" : "active";
          state.suspension_reason = cadenceExhausted ? "definition_expired" : null;
          state.cadence_anchor_at = cadenceExhausted ? null : cadenceAnchorAt;
          state.next_run_at = cadenceExhausted ? null : nextRunAt;
          state.pending_occurrence = null;
          this.resolveCurrentIncident(state, timestamp);
          this.appendEvidence(state, cadenceExhausted ? "expired" : "session-resumed", {
            reason: cadenceExhausted
              ? "definition_returned_same_revision_after_end_window"
              : "definition_returned_same_revision_preserved_cadence",
            recordedAt: timestamp,
          });
          mutated = true;
        } else if (
          state.enabled !== true &&
          state.status !== "expired" &&
          state.status !== "cancelled" &&
          state.evidence.some((entry) =>
            ["owner_kept_disabled", "owner_disabled"].includes(entry.reason)
          ) &&
          (state.status !== "disabled" || state.suspension_reason !== "owner_disabled")
        ) {
          state.status = "disabled";
          state.suspension_reason = "owner_disabled";
          state.cadence_anchor_at = null;
          state.next_run_at = null;
          state.pending_occurrence = null;
          this.resolveCurrentIncident(state, timestamp);
          this.appendEvidence(state, "disabled", {
            reason: "owner_disabled_state_reconciled",
            recordedAt: timestamp,
          });
          mutated = true;
        }
      }
      const migratedIncident = this.classifyLegacyIntentLoss({
        session,
        state,
        timestamp,
        generation,
      });
      if (migratedIncident) {
        createdIncidents.push(migratedIncident);
        mutated = true;
      }
      nextStates.push(state);
      statesById.delete(definition.id);
    }

    for (const staleState of statesById.values()) {
      if (explicitDeletedLoopId === staleState.id) {
        const occurrenceId = staleState.pending_occurrence?.occurrence_id || null;
        this.appendEvidence(staleState, "cancelled", {
          occurrenceId,
          reason: "deleted_by_owner",
          recordedAt: timestamp,
        });
        this.appendTerminalEvidence(session, staleState.evidence.at(-1));
        mutated = true;
        continue;
      }
      const staleBefore = JSON.stringify(staleState);
      const occurrenceId = staleState.pending_occurrence?.occurrence_id || null;
      const firstUnavailable = !staleState.unavailable_since;
      staleState.unavailable_since ||= timestamp;
      // Once confirmed unavailable, further observations change nothing; counting
      // them made every tick rewrite the whole lifecycle file (P723).
      if (staleState.availability_state !== "unavailable") {
        staleState.unavailable_observations =
          (staleState.unavailable_observations || 0) + 1;
      }
      staleState.availability_state = "provisional";
      staleState.definition_generation = generation;
      staleState.status = "provisional";
      staleState.suspension_reason = "checking_definition_availability";
      staleState.last_error = storage.read_error || null;
      staleState.next_run_at = null;
      if (occurrenceId) {
        this.appendEvidence(staleState, "cancelled", {
          occurrenceId,
          reason: "provisional_definition_unavailable_pending_cancelled",
          recordedAt: timestamp,
        });
        staleState.pending_occurrence = null;
      }
      const elapsed = Date.parse(timestamp) - Date.parse(staleState.unavailable_since);
      if (staleState.enabled !== true) {
        staleState.status = "disabled";
        staleState.suspension_reason = "owner_disabled";
        staleState.availability_state =
          staleState.unavailable_observations >= 2 && elapsed >= this.unavailableGraceMs
            ? "unavailable"
            : "provisional";
        this.resolveCurrentIncident(staleState, timestamp);
        nextStates.push(staleState);
        if (JSON.stringify(staleState) !== staleBefore) mutated = true;
        continue;
      }
      if (
        staleState.unavailable_observations >= 2 &&
        elapsed >= this.unavailableGraceMs
      ) {
        staleState.availability_state = "unavailable";
        staleState.status = "suspended";
        staleState.suspension_reason = "definition_unavailable_confirmed";
        const created = this.createIncident({
          session,
          state: staleState,
          reason: "definition_unavailable_confirmed",
          generation,
          timestamp,
        });
        if (created.created) createdIncidents.push(created.incident);
        if (firstUnavailable || created.created) {
          this.appendEvidence(staleState, "session-suspended", {
            occurrenceId,
            reason: "definition_unavailable_confirmed",
            recordedAt: timestamp,
          });
        }
      }
      nextStates.push(staleState);
      if (JSON.stringify(staleState) !== staleBefore) mutated = true;
    }

    if (mutated) {
      session.loops = nextStates;
      session.updated_at = timestamp;
    }
    return { applies: true, mutated, session, createdIncidents };
  }

  syncLiveRuntimeFromLifecycleSession(session) {
    const runtime = this.sessions.get(session.host_session_id);
    if (!runtime) return;
    if (
      runtime.agent_id !== session.agent_id ||
      runtime.agent_folder !== session.agent_folder
    ) {
      throw new Error("Live Loop runtime identity drifted during reconciliation");
    }
    runtime.states = new Map(session.loops.map((state) => [state.id, state]));
    runtime.terminal_evidence = [...(session.terminal_evidence || [])];
    runtime.updated_at = session.updated_at;
  }

  reconcileLifecycleForFolder({ storage, explicitDeletedLoopId = null }) {
    const lifecycle = this.lifecycleStore.read();
    const generation = this.nextFolderGeneration(storage, lifecycle);
    let mutated = false;
    let matchedSessionCount = 0;
    const createdIncidents = [];
    for (const session of lifecycle.sessions) {
      const result = this.reconcileLifecycleSession({
        session,
        storage,
        generation,
        explicitDeletedLoopId,
      });
      if (!result.applies) continue;
      matchedSessionCount += 1;
      mutated = result.mutated || mutated;
      for (const incident of result.createdIncidents || []) {
        createdIncidents.push({
          incident,
          session: {
            host_session_id: session.host_session_id,
            agent_id: session.agent_id,
            agent_folder: session.agent_folder,
          },
          state: session.loops.find((state) =>
            (state.incidents || []).some((candidate) => candidate.id === incident.id)
          ) || null,
        });
      }
    }
    const committed = mutated
      ? this.lifecycleStore.writeSessions(lifecycle.sessions)
      : lifecycle;
    for (const session of committed.sessions) {
      if (session.agent_folder === storage.agentFolder) {
        this.syncLiveRuntimeFromLifecycleSession(session);
      }
    }
    return {
      lifecycle: committed,
      mutated,
      matched_session_count: matchedSessionCount,
      definition_generation: generation,
      incident_count: createdIncidents.length,
    };
  }

  appendEvidence(state, transition, { occurrenceId = null, reason = null, appendIdentity = null, recordedAt = null } = {}) {
    const timestamp = recordedAt || nowIso(this.clock);
    const entry = normalizeLifecycleEvidence({
      transition,
      recorded_at: timestamp,
      loop_id: state.id,
      occurrence_id: occurrenceId,
      reason,
      append_identity_sha256: appendIdentity
        ? hashText(appendIdentity)
        : null,
    });
    state.evidence = [...(state.evidence || []), entry].slice(
      -SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT
    );
    state.updated_at = timestamp;
    return entry;
  }

  resetRuntimeAuthorityForLifecycle({
    runtime,
    reason,
    recordedAt = null,
  }) {
    const resetReason = normalizeRequiredString(reason, "lifecycle reset reason");
    const timestamp = recordedAt || nowIso(this.clock);
    let disabledCount = 0;
    let cancelledCount = 0;
    let mutatedCount = 0;
    for (const state of runtime.states.values()) {
      const occurrenceId = state.pending_occurrence?.occurrence_id || null;
      const terminalOffState =
        state.enabled !== true &&
        (state.status === "expired" || state.status === "cancelled");
      if (terminalOffState) {
        const terminalAuthorityPresent =
          state.cadence_anchor_at !== null ||
          state.next_run_at !== null ||
          state.pending_occurrence !== null;
        if (!terminalAuthorityPresent) continue;
        if (occurrenceId) {
          this.appendEvidence(state, "cancelled", {
            occurrenceId,
            reason: `${resetReason}_terminal_pending_cancelled`,
            recordedAt: timestamp,
          });
          cancelledCount += 1;
        }
        state.cadence_anchor_at = null;
        state.next_run_at = null;
        state.pending_occurrence = null;
        state.updated_at = timestamp;
        runtime.states.set(state.id, state);
        mutatedCount += 1;
        continue;
      }
      const alreadySuspendedForLifecycle =
        state.enabled === true &&
        state.status === "suspended" &&
        state.suspension_reason === resetReason &&
        state.cadence_anchor_at === null &&
        state.next_run_at === null &&
        state.pending_occurrence === null;
      if (alreadySuspendedForLifecycle) continue;
      const hadRuntimeAuthority =
        state.enabled === true ||
        state.status === "active" ||
        state.status === "suspended" ||
        state.cadence_anchor_at !== null ||
        state.next_run_at !== null ||
        state.pending_occurrence !== null;
      if (!hadRuntimeAuthority) continue;
      if (occurrenceId) {
        this.appendEvidence(state, "cancelled", {
          occurrenceId,
          reason: `${resetReason}_pending_cancelled`,
          recordedAt: timestamp,
        });
        cancelledCount += 1;
      }
      const enabledIntent = state.enabled === true;
      state.enabled = enabledIntent;
      state.status = enabledIntent ? "suspended" : "disabled";
      state.cadence_anchor_at = null;
      state.next_run_at = null;
      state.pending_occurrence = null;
      state.suspension_reason = enabledIntent ? resetReason : state.suspension_reason;
      state.last_error = null;
      this.appendEvidence(state, enabledIntent ? "session-suspended" : "disabled", {
        occurrenceId,
        reason: resetReason,
        recordedAt: timestamp,
      });
      runtime.states.set(state.id, state);
      if (!enabledIntent) disabledCount += 1;
      mutatedCount += 1;
    }
    if (mutatedCount > 0) this.persistRuntime(runtime);
    this.sessions.delete(runtime.host_session_id);
    this.agentFolderAvailabilityStates.delete(runtime.host_session_id);
    return {
      status: "intent_preserved_runtime_suspended",
      host_session_id: runtime.host_session_id,
      runtime_state_count: runtime.states.size,
      disabled_count: disabledCount,
      enabled_intent_preserved_count: [...runtime.states.values()].filter(
        (state) => state.enabled === true
      ).length,
      cancelled_count: cancelledCount,
      idempotent: mutatedCount === 0,
      reason: resetReason,
      file_mutated: false,
      lifecycle_mutated: mutatedCount > 0,
      storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
      runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
    };
  }

  persistRuntime(runtime) {
    runtime.updated_at = nowIso(this.clock);
    this.lifecycleStore.replaceSession({
      host_session_id: runtime.host_session_id,
      agent_id: runtime.agent_id,
      agent_folder: runtime.agent_folder,
      updated_at: runtime.updated_at,
      loops: [...runtime.states.values()],
      terminal_evidence: [...(runtime.terminal_evidence || [])],
    });
    return runtime;
  }

  readDurableState(runtime, loopId) {
    const persistedSession = this.lifecycleStore
      .read()
      .sessions.find(
        (entry) => entry.host_session_id === runtime.host_session_id
      );
    if (!persistedSession) return null;
    if (
      persistedSession.agent_id !== runtime.agent_id ||
      persistedSession.agent_folder !== runtime.agent_folder
    ) {
      throw new Error("Loop lifecycle commit session identity drifted");
    }
    return persistedSession.loops.find((state) => state.id === loopId) || null;
  }

  persistState(runtime, state) {
    const lifecycle = this.lifecycleStore.read();
    const persistedSession = lifecycle.sessions.find(
      (entry) => entry.host_session_id === runtime.host_session_id
    );
    if (!persistedSession) {
      throw new Error("Loop lifecycle session disappeared before commit");
    }
    const stateIndex = persistedSession.loops.findIndex(
      (candidate) => candidate.id === state.id
    );
    if (stateIndex < 0) {
      throw new Error("Loop lifecycle state disappeared before commit");
    }
    persistedSession.loops[stateIndex] = state;
    persistedSession.updated_at = nowIso(this.clock);
    this.lifecycleStore.replaceSession(persistedSession);
    runtime.states.set(state.id, state);
    runtime.terminal_evidence = [
      ...(persistedSession.terminal_evidence || []),
    ];
    runtime.updated_at = persistedSession.updated_at;
    return state;
  }

  buildRuntimeFromLifecycle({ sessionId, agentId, agentFolder, storage }) {
    let lifecycle = this.lifecycleStore.read();
    let persistedSession = lifecycle.sessions.find(
      (entry) => entry.host_session_id === sessionId
    );
    if (!persistedSession) {
      const timestamp = nowIso(this.clock);
      persistedSession = {
        host_session_id: sessionId,
        agent_id: agentId,
        agent_folder: storage.agentFolder,
        updated_at: timestamp,
        loops: storage.loops.map((definition) =>
          createRuntimeState(definition, { timestamp })
        ),
        terminal_evidence: [],
      };
      lifecycle = this.lifecycleStore.replaceSession(persistedSession);
      persistedSession = lifecycle.sessions.find(
        (entry) => entry.host_session_id === sessionId
      );
    }
    if (
      persistedSession.agent_id !== agentId ||
      persistedSession.agent_folder !== storage.agentFolder
    ) {
      throw new Error(
        "Loop lifecycle authority does not match the live session identity"
      );
    }
    const reconciliation = this.reconcileLifecycleForFolder({ storage });
    persistedSession = reconciliation.lifecycle.sessions.find(
      (entry) => entry.host_session_id === sessionId
    );
    if (!persistedSession) {
      throw new Error("Loop lifecycle session disappeared during reconciliation");
    }
    return {
      host_session_id: sessionId,
      agent_id: agentId,
      agent_folder: storage.agentFolder,
      loaded_at: nowIso(this.clock),
      updated_at: persistedSession.updated_at,
      states: new Map(
        persistedSession.loops.map((state) => [state.id, state])
      ),
      terminal_evidence: [...(persistedSession.terminal_evidence || [])],
    };
  }

  ensureRuntimeSessionUnlocked({
    hostSessionId,
    agentId,
    agentFolder,
    defaultOffReason = "runtime_loaded_default_off",
  }) {
    const sessionId = normalizeRequiredString(hostSessionId, "hostSessionId");
    const normalizedAgentId = normalizeRequiredString(agentId, "agentId");
    const storage = this.readDefinitionsForReconciliation(agentFolder);
    const hadLiveRuntime = this.sessions.has(sessionId);
    const runtime = this.buildRuntimeFromLifecycle({
      sessionId,
      agentId: normalizedAgentId,
      agentFolder,
      storage,
    });
    let reconstructed = null;
    if (!hadLiveRuntime) {
      const timestamp = nowIso(this.clock);
      let mutated = false;
      for (const state of runtime.states.values()) {
        if (
          state.enabled !== true ||
          !["active", "suspended"].includes(state.status) ||
          state.availability_state !== "available"
        ) continue;
        const definition = storage.loops.find((entry) => entry.id === state.id);
        if (!definition || state.definition_revision !== definitionRevision(definition)) {
          continue;
        }
        // A Loop whose start time is still ahead keeps it as its first run (as when it was created); only a Loop that
        // has started gets a fresh cadence from now. Without this, loading the Loop state again (after a Host restart)
        // moved the first run to now + interval, before the start time.
        const startAtFuture = Date.parse(definition.start_at || "") > Date.parse(timestamp);
        state.cadence_anchor_at = startAtFuture ? definition.start_at : timestamp;
        state.status = "active";
        state.suspension_reason = null;
        state.next_run_at = startAtFuture
          ? definition.start_at
          : computeFirstCadenceBoundaryAfter({
              anchorAt: timestamp,
              intervalMs: definition.interval_ms,
              after: timestamp,
            });
        state.pending_occurrence = null;
        this.appendEvidence(state, "session-resumed", {
          reason: "durable_enabled_intent_reconstructed_fresh_cadence",
          recordedAt: timestamp,
        });
        mutated = true;
      }
      if (mutated) this.persistRuntime(runtime);
      reconstructed = {
        status: "intent_reconstructed",
        reason: defaultOffReason,
        lifecycle_mutated: mutated,
      };
    }
    this.sessions.set(sessionId, runtime);
    return { runtime, storage, defaultOffReset: reconstructed };
  }

  ensureRuntimeSession(options) {
    return this.withAgentFolderMutation(options.agentFolder, (canonicalFolder) =>
      this.runReconciliation(
        {
          category: "runtime_session_reconciliation",
          hostSessionId: options.hostSessionId,
          agentId: options.agentId,
          agentFolder: canonicalFolder,
        },
        () =>
          this.ensureRuntimeSessionUnlocked({
            ...options,
            agentFolder: canonicalFolder,
          })
      )
    );
  }

  listDefinitionsForGui({ hostSessionId, agentId, agentFolder }) {
    const { runtime, storage } = this.ensureRuntimeSession({
      hostSessionId,
      agentId,
      agentFolder,
    });
    const definitions = new Map(storage.loops.map((definition) => [definition.id, definition]));
    for (const state of runtime.states.values()) {
      if (!definitions.has(state.id) && state.definition_snapshot) {
        definitions.set(state.id, state.definition_snapshot);
      }
    }
    return [...definitions.values()].map((definition) =>
      this.serializeForGui({ definition, runtime })
    );
  }

  createDefinitionForGui(options) {
    return this.withAgentFolderMutation(
      options.agentFolder,
      (canonicalFolder) =>
        this.createDefinitionForGuiUnlocked({
          ...options,
          agentFolder: canonicalFolder,
        })
    );
  }

  createDefinitionForGuiUnlocked({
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
    const existingRuntime = this.runReconciliation(
      {
        category: "create_preflight_reconciliation",
        hostSessionId,
        agentId,
        agentFolder,
      },
      () =>
        this.ensureRuntimeSessionUnlocked({
          hostSessionId,
          agentId,
          agentFolder,
        }).runtime
    );
    const result = this.store.createDefinition({
      agentFolder,
      intervalToken: interval,
      commandText: prompt,
      startAt,
      endAt,
      source: "session_loop_gui",
    });
    const runtime = existingRuntime;
    if (result.status === "created") {
      this.runReconciliation(
        {
          category: "create_lifecycle_fanout",
          hostSessionId,
          agentId,
          agentFolder,
          loopId: result.definition.id,
        },
        () => this.reconcileLifecycleForFolder({ storage: result.storage })
      );
    }
    if (enabled === true) {
      this.setRuntimeEnabled({ runtime, definition: result.definition, enabled: true });
    }
    return {
      status: result.status,
      duplicate_prevented: result.duplicate_prevented,
      created_by: createdBy,
      file_mutated: result.file_mutated,
      lifecycle_mutated: result.status === "created" || enabled === true,
      storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
      runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
      schedule: this.serializeForGui({ definition: result.definition, runtime }),
      feedback_schedule: this.serializeForFeedback({
        definition: result.definition,
        runtime,
      }),
    };
  }

  updateDefinitionForGui(options) {
    return this.withAgentFolderMutation(
      options.agentFolder,
      (canonicalFolder) =>
        this.updateDefinitionForGuiUnlocked({
          ...options,
          agentFolder: canonicalFolder,
        })
    );
  }

  updateDefinitionForGuiUnlocked({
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
    const { runtime, storage } = this.runReconciliation(
      {
        category: "update_preflight_reconciliation",
        hostSessionId,
        agentId,
        agentFolder,
        loopId: scheduleId,
      },
      () =>
        this.ensureRuntimeSessionUnlocked({
          hostSessionId,
          agentId,
          agentFolder,
        })
    );
    const beforeDefinition = storage.loops.find(
      (definition) => definition.id === scheduleId
    );
    if (!beforeDefinition) {
      throw new Error("Loop definition not found for this session");
    }
    if (runtimeOnly === true) {
      if (typeof enabled !== "boolean") {
        throw new Error("Runtime-only loop toggle requires explicit desired enabled state");
      }
      const beforeState =
        runtime.states.get(beforeDefinition.id) || createRuntimeState(beforeDefinition);
      const previousEnabled = beforeState.enabled === true;
      if (previousEnabled === enabled) {
        return {
          status: "unchanged",
          idempotent: true,
          desired_enabled: enabled,
          previous_enabled: previousEnabled,
          file_mutated: false,
          storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
          runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
          schedule: this.serializeForGui({ definition: beforeDefinition, runtime }),
          feedback_schedule: this.serializeForFeedback({
            definition: beforeDefinition,
            runtime,
          }),
        };
      }
      this.setRuntimeEnabled({
        runtime,
        definition: beforeDefinition,
        enabled,
      });
      return {
        status: "updated",
        idempotent: false,
        desired_enabled: enabled,
        previous_enabled: previousEnabled,
        file_mutated: false,
        lifecycle_mutated: true,
        storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
        runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
        schedule: this.serializeForGui({ definition: beforeDefinition, runtime }),
        feedback_schedule: this.serializeForFeedback({
          definition: beforeDefinition,
          runtime,
        }),
      };
    }
    const result = this.store.updateDefinition({
      agentFolder,
      loopId: scheduleId,
      intervalToken: interval,
      commandText: prompt,
      startAt,
      endAt,
      source: "session_loop_gui",
    });
    const previousEnabled = runtime.states.get(scheduleId)?.enabled === true;
    if (result.status === "updated") {
      this.runReconciliation(
        {
          category: "update_lifecycle_fanout",
          hostSessionId,
          agentId,
          agentFolder,
          loopId: scheduleId,
        },
        () => this.reconcileLifecycleForFolder({ storage: result.storage })
      );
    }
    const refreshed = { runtime, storage: result.storage };
    if (typeof enabled === "boolean") {
      this.setRuntimeEnabled({ runtime, definition: result.definition, enabled });
      result.desired_enabled = enabled;
      result.previous_enabled = previousEnabled;
    } else if (result.status === "updated") {
      result.desired_enabled = null;
      result.previous_enabled = previousEnabled;
    }
    return {
      status: result.status,
      idempotent: result.status === "unchanged",
      desired_enabled:
        typeof result.desired_enabled === "boolean" ? result.desired_enabled : null,
      previous_enabled:
        typeof result.previous_enabled === "boolean" ? result.previous_enabled : null,
      file_mutated: result.file_mutated,
      lifecycle_mutated:
        result.status === "updated" || typeof enabled === "boolean",
      storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
      runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
      schedule: this.serializeForGui({
        definition: result.definition,
        runtime: refreshed.runtime,
      }),
      feedback_schedule: this.serializeForFeedback({
        definition: result.definition,
        runtime: refreshed.runtime,
      }),
    };
  }

  deleteDefinitionForGui(options) {
    return this.withAgentFolderMutation(
      options.agentFolder,
      (canonicalFolder) =>
        this.deleteDefinitionForGuiUnlocked({
          ...options,
          agentFolder: canonicalFolder,
        })
    );
  }

  deleteDefinitionForGuiUnlocked({
    hostSessionId,
    agentId,
    agentFolder,
    scheduleId,
  }) {
    const { runtime } = this.runReconciliation(
      {
        category: "delete_preflight_reconciliation",
        hostSessionId,
        agentId,
        agentFolder,
        loopId: scheduleId,
      },
      () =>
        this.ensureRuntimeSessionUnlocked({
          hostSessionId,
          agentId,
          agentFolder,
        })
    );
    const result = this.store.deleteDefinition({
      agentFolder,
      loopId: scheduleId,
    });
    this.runReconciliation(
      {
        category: "delete_lifecycle_fanout",
        hostSessionId,
        agentId,
        agentFolder,
        loopId: scheduleId,
      },
      () =>
        this.reconcileLifecycleForFolder({
          storage: result.storage,
          explicitDeletedLoopId: scheduleId,
        })
    );
    return {
      status: "deleted",
      schedule_id: result.schedule_id,
      host_session_id: hostSessionId,
      schedule_kind: SESSION_LOOP_DEFINITION_KIND,
      file_mutated: result.file_mutated,
      lifecycle_mutated: true,
      storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
      runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
      feedback_schedule: this.serializeForFeedback({
        definition: result.definition,
        runtime,
      }),
    };
  }

  clearRuntimeSession({ hostSessionId, reason = "session_stop" }) {
    const sessionId = normalizeRequiredString(hostSessionId, "hostSessionId");
    const cleanupReason = normalizeRequiredString(reason, "cleanup reason");
    let runtime = this.sessions.get(sessionId) || null;
    if (!runtime) {
      const persisted = this.lifecycleStore
        .read()
        .sessions.find((entry) => entry.host_session_id === sessionId);
      if (persisted) {
        runtime = {
          ...persisted,
          loaded_at: nowIso(this.clock),
          states: new Map(persisted.loops.map((state) => [state.id, state])),
        };
      }
    }
    const runtimeStateCount = runtime?.states?.size || 0;
    const reset = runtime
      ? this.resetRuntimeAuthorityForLifecycle({
          runtime,
          reason: cleanupReason,
        })
      : {
          disabled_count: 0,
          cancelled_count: 0,
          lifecycle_mutated: false,
        };
    const removed = this.sessions.delete(sessionId);
    this.agentFolderAvailabilityStates.delete(sessionId);
    return {
      status: runtime ? "intent_preserved_runtime_suspended" : "already_clear",
      host_session_id: sessionId,
      removed,
      runtime_state_count: runtimeStateCount,
      disabled_count: reset.disabled_count,
      cancelled_count: reset.cancelled_count,
      idempotent: Boolean(runtime) && reset.idempotent === true,
      reason: cleanupReason,
      file_mutated: false,
      lifecycle_mutated: reset.lifecycle_mutated,
      storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
      runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
    };
  }

  setRuntimeEnabled({ runtime, definition, enabled, rebase = false }) {
    const state = runtime.states.get(definition.id) || createRuntimeState(definition);
    const revision = definitionRevision(definition);
    if (state.definition_revision !== revision) {
      throw this.createReconciliationError(
        new Error("Loop runtime revision does not match the shared definition"),
        {
          category: "runtime_definition_revision_mismatch",
          hostSessionId: runtime.host_session_id,
          agentId: runtime.agent_id,
          agentFolder: runtime.agent_folder,
          loopId: definition.id,
          retryable: true,
        }
      );
    }
    if (enabled === true) {
      const now = nowIso(this.clock);
      const startAtTime = Date.parse(definition.start_at || "");
      const nowTime = Date.parse(now);
      const wasEnabled = state.enabled === true;
      state.enabled = true;
      state.status = "active";
      state.suspension_reason = null;
      if (!wasEnabled || rebase || !state.cadence_anchor_at || !state.next_run_at) {
        state.cadence_anchor_at = Number.isFinite(startAtTime)
          ? definition.start_at
          : now;
        state.next_run_at =
          Number.isFinite(startAtTime) && startAtTime > nowTime
            ? definition.start_at
            : computeFirstCadenceBoundaryAfter({
                anchorAt: state.cadence_anchor_at,
                intervalMs: definition.interval_ms,
                after: now,
              });
        state.pending_occurrence = null;
      }
      state.last_error = null;
      state.availability_state = "available";
      state.unavailable_since = null;
      state.unavailable_observations = 0;
      state.candidate_definition = null;
      state.candidate_revision = null;
      this.resolveCurrentIncident(state, now);
      this.appendEvidence(state, "enabled", {
        reason: wasEnabled && !rebase ? "idempotent_enabled_intent" : "owner_enabled",
      });
    } else {
      const pendingOccurrenceId = state.pending_occurrence?.occurrence_id || null;
      const occurrenceWasDispatching =
        state.pending_occurrence?.state === "dispatching";
      state.enabled = false;
      state.status = "disabled";
      state.next_run_at = null;
      if (!occurrenceWasDispatching) state.pending_occurrence = null;
      state.suspension_reason = "owner_disabled";
      this.resolveCurrentIncident(state, nowIso(this.clock));
      if (pendingOccurrenceId && !occurrenceWasDispatching) {
        this.appendEvidence(state, "cancelled", {
          occurrenceId: pendingOccurrenceId,
          reason: "owner_disabled_before_completion",
        });
      }
      this.appendEvidence(state, "disabled", {
        occurrenceId: occurrenceWasDispatching ? pendingOccurrenceId : null,
        reason: occurrenceWasDispatching
          ? "owner_disabled_future_runs_execution_already_started"
          : "owner_disabled",
      });
    }
    runtime.states.set(definition.id, state);
    this.persistRuntime(runtime);
    return state;
  }

  resolveIncidentForGui({
    hostSessionId,
    agentId,
    agentFolder,
    scheduleId,
    action,
  }) {
    return this.withAgentFolderMutation(agentFolder, (canonicalFolder) => {
      const { runtime, storage } = this.ensureRuntimeSessionUnlocked({
        hostSessionId,
        agentId,
        agentFolder: canonicalFolder,
      });
      const state = runtime.states.get(scheduleId);
      if (!state) throw new Error("Loop lifecycle state not found for recovery");
      const incident = this.currentIncident(state);
      if (!incident) throw new Error("Loop has no unresolved incident");
      const normalizedAction = normalizeRequiredString(action, "loop recovery action");
      const definition = storage.loops.find((entry) => entry.id === scheduleId) || null;
      if (normalizedAction === "keep_disabled") {
        if (definition) {
          state.definition_revision = definitionRevision(definition);
          state.definition_snapshot = snapshotDefinition(definition);
        }
        state.availability_state = definition ? "available" : state.availability_state;
        state.candidate_definition = null;
        state.candidate_revision = null;
        state.enabled = false;
        state.status = "disabled";
        state.cadence_anchor_at = null;
        state.next_run_at = null;
        state.pending_occurrence = null;
        state.suspension_reason = "owner_disabled";
        this.resolveCurrentIncident(state, nowIso(this.clock));
        this.appendEvidence(state, "disabled", { reason: "owner_kept_disabled" });
        this.persistRuntime(runtime);
      } else if (["restore", "restore_previous_enabled_state"].includes(normalizedAction)) {
        if (!definition || definitionRevision(definition) !== state.definition_revision) {
          throw new Error("The original Loop definition must return before it can be restored");
        }
        state.availability_state = "available";
        state.unavailable_since = null;
        state.unavailable_observations = 0;
        this.setRuntimeEnabled({ runtime, definition, enabled: true, rebase: true });
      } else {
        throw new Error(`Unsupported Loop recovery action ${normalizedAction}`);
      }
      const projectionDefinition = definition || state.definition_snapshot;
      return {
        status: "incident_resolved",
        action: normalizedAction,
        incident_id: incident.id,
        schedule: this.serializeForGui({ definition: projectionDefinition, runtime }),
      };
    });
  }

  buildOccurrence(definition, state) {
    const dueAt = normalizeOptionalIsoTimestamp(
      state.next_run_at,
      "Loop due occurrence timestamp"
    );
    if (!dueAt) throw new Error("Enabled Loop is missing next due authority");
    const loopPrefix = hashText(`${definition.id}:`).slice(0, 8);
    const occurrenceDigest = hashText(`${definition.id}:${dueAt}`).slice(0, 32);
    const occurrenceId = `occ_${loopPrefix}_${occurrenceDigest}`;
    return {
      occurrence_id: occurrenceId,
      due_at: dueAt,
      state: "due",
      retry_at: dueAt,
      attempt_count: 0,
      message_id: `scheduler_loop_${hashText(occurrenceId).slice(0, 32)}`,
      matrix_event_id: null,
      started_at: null,
    };
  }

  computeNextRunAtAfter({ definition, state, after }) {
    if (!state.cadence_anchor_at) {
      throw new Error("Enabled Loop is missing durable cadence authority");
    }
    return computeFirstCadenceBoundaryAfter({
      anchorAt: state.cadence_anchor_at,
      intervalMs: definition.interval_ms,
      after,
    });
  }

  listDueLoops({ now = nowIso(this.clock), limit = 50 } = {}) {
    const due = [];
    const nowMs = Date.parse(now);
    for (const runtime of [...this.sessions.values()]) {
      const availability = this.readLoopTickAgentFolder(runtime);
      if (!availability.available) continue;
      let storage;
      try {
        storage = this.withAgentFolderMutation(
          availability.canonicalFolder,
          (canonicalFolder) =>
            this.runReconciliation(
              {
                category: "due_drain_reconciliation",
                hostSessionId: runtime.host_session_id,
                agentId: runtime.agent_id,
                agentFolder: canonicalFolder,
              },
              () => {
                const currentStorage = this.readDefinitionsForReconciliation(canonicalFolder);
                this.reconcileLifecycleForFolder({ storage: currentStorage });
                return currentStorage;
              }
            )
        );
      } catch (error) {
        const afterError = this.readLoopTickAgentFolder(runtime);
        if (!afterError.available) continue;
        throw error;
      }
      const definitionsById = new Map(
        storage.loops.map((definition) => [definition.id, definition])
      );
      for (const [loopId, state] of runtime.states.entries()) {
        const definition = definitionsById.get(loopId);
        if (!definition || state.enabled !== true || state.status !== "active") {
          continue;
        }
        const nextRunMs = Date.parse(state.next_run_at || "");
        const endAtMs = Date.parse(definition.end_at || "");
        if (
          Number.isFinite(endAtMs) &&
          Number.isFinite(nowMs) &&
          endAtMs <= nowMs
        ) {
          state.enabled = false;
          state.status = "expired";
          state.cadence_anchor_at = null;
          state.next_run_at = null;
          const occurrenceId = state.pending_occurrence?.occurrence_id || null;
          state.pending_occurrence = null;
          state.suspension_reason = "definition_expired";
          this.appendEvidence(state, "expired", {
            occurrenceId,
            reason: "end_at_reached",
            recordedAt: now,
          });
          this.persistRuntime(runtime);
          continue;
        }
        if (!state.pending_occurrence && Number.isFinite(nextRunMs) && nextRunMs <= nowMs) {
          state.pending_occurrence = this.buildOccurrence(definition, state);
          state.last_status = "due";
          this.appendEvidence(state, "due", {
            occurrenceId: state.pending_occurrence.occurrence_id,
            reason: "cadence_boundary_reached",
            recordedAt: now,
          });
          this.persistRuntime(runtime);
        }
        const retryMs = Date.parse(state.pending_occurrence?.retry_at || "");
        if (state.pending_occurrence && Number.isFinite(retryMs) && retryMs <= nowMs) {
          due.push({ runtime, definition, state });
          if (due.length >= limit) return due;
        }
      }
    }
    return due;
  }

  refreshDueLoopForDispatch(
    { runtime, definition, state },
    { now = nowIso(this.clock) } = {}
  ) {
    const occurrenceId = state.pending_occurrence?.occurrence_id;
    return this.withAgentFolderMutation(runtime.agent_folder, (canonicalFolder) => {
      const storage = this.readDefinitionsForReconciliation(canonicalFolder);
      this.reconcileLifecycleForFolder({ storage });
      const currentDefinition = storage.loops.find((entry) => entry.id === definition.id);
      const currentState = runtime.states.get(definition.id);
      if (!currentDefinition || !currentState || !occurrenceId ||
          definitionRevision(currentDefinition) !== definitionRevision(definition) ||
          currentState.definition_revision !== definitionRevision(definition) ||
          currentState.enabled !== true || currentState.status !== "active" ||
          currentState.pending_occurrence?.occurrence_id !== occurrenceId ||
          currentState.pending_occurrence.state === "dispatching") return null;
      const requestedNowMs = Date.parse(now || "");
      const clockNowIso = nowIso(this.clock);
      const clockNowMs = Date.parse(clockNowIso);
      const effectiveNowMs =
        Number.isFinite(requestedNowMs) && Number.isFinite(clockNowMs)
          ? Math.max(requestedNowMs, clockNowMs)
          : Number.isFinite(requestedNowMs)
          ? requestedNowMs
          : clockNowMs;
      const endAtMs = Date.parse(currentDefinition.end_at || "");
      if (
        Number.isFinite(endAtMs) &&
        Number.isFinite(effectiveNowMs) &&
        endAtMs <= effectiveNowMs
      ) {
        const recordedAt = new Date(effectiveNowMs).toISOString();
        currentState.enabled = false;
        currentState.status = "expired";
        currentState.cadence_anchor_at = null;
        currentState.next_run_at = null;
        currentState.pending_occurrence = null;
        currentState.suspension_reason = "definition_expired";
        this.appendEvidence(currentState, "expired", {
          occurrenceId,
          reason: "end_at_reached_before_dispatch",
          recordedAt,
        });
        this.persistRuntime(runtime);
        return null;
      }
      return { runtime, definition: currentDefinition, state: currentState };
    });
  }

  recordSkipped({ runtime, definition, state, triggeredAt, reason }) {
    if (!state.pending_occurrence) {
      throw new Error("Busy Loop retry requires a pending occurrence");
    }
    state.skip_count += 1;
    state.last_run_at = triggeredAt;
    state.last_status = "busy-skip";
    state.last_error = reason;
    state.pending_occurrence.state = "busy-waiting";
    state.pending_occurrence.retry_at = addMilliseconds(triggeredAt, this.recheckMs);
    this.appendEvidence(state, "busy-skip", {
      occurrenceId: state.pending_occurrence.occurrence_id,
      reason,
      recordedAt: triggeredAt,
    });
    this.appendEvidence(state, "retry-scheduled", {
      occurrenceId: state.pending_occurrence.occurrence_id,
      reason: `bounded_recheck_${this.recheckMs}ms`,
      recordedAt: triggeredAt,
    });
    runtime.states.set(definition.id, state);
    this.persistRuntime(runtime);
    return state;
  }

  recordExecutionStarted({ runtime, definition, state, triggeredAt }) {
    if (!state.pending_occurrence) {
      throw new Error("Loop execution start requires a pending occurrence");
    }
    state.pending_occurrence.state = "dispatching";
    state.pending_occurrence.started_at = triggeredAt;
    state.pending_occurrence.attempt_count += 1;
    state.last_run_at = triggeredAt;
    state.last_status = "execution-started";
    state.last_error = null;
    this.appendEvidence(state, "execution-started", {
      occurrenceId: state.pending_occurrence.occurrence_id,
      reason: "matrix_dispatch_started",
      appendIdentity: state.pending_occurrence.message_id,
      recordedAt: triggeredAt,
    });
    runtime.states.set(definition.id, state);
    this.persistRuntime(runtime);
    return state;
  }

  recordDispatched({
    runtime,
    definition,
    state,
    occurrenceId: requestedOccurrenceId = null,
    triggeredAt,
    nextRunAt,
    dispatchedMessageId,
    matrixEventId = null,
  }) {
    const expectedOccurrenceId =
      requestedOccurrenceId || state.pending_occurrence?.occurrence_id || null;
    const durableState = this.readDurableState(runtime, definition.id);
    if (!durableState) {
      state.enabled = false;
      state.status = "cancelled";
      state.next_run_at = null;
      state.pending_occurrence = null;
      this.persistTerminalEvidence(runtime, {
        transition: "succeeded",
        recorded_at: triggeredAt,
        loop_id: definition.id,
        occurrence_id: expectedOccurrenceId,
        reason: "matrix_append_committed_after_shared_definition_removed",
        append_identity_sha256: hashText(matrixEventId || dispatchedMessageId),
      });
      return state;
    }
    if (
      !durableState.pending_occurrence ||
      durableState.pending_occurrence.occurrence_id !== expectedOccurrenceId
    ) {
      if (durableState.pending_occurrence === null) {
        Object.assign(state, durableState);
        state.dispatch_count += 1;
        state.last_run_at = triggeredAt;
        state.last_status = durableState.enabled === true
          ? "dispatched-after-lifecycle-reconstruction"
          : "dispatched-after-lifecycle-disable";
        state.last_error = null;
        state.last_dispatched_message_id = dispatchedMessageId;
        this.appendEvidence(state, "succeeded", {
          occurrenceId: expectedOccurrenceId,
          reason: durableState.enabled === true
            ? "matrix_append_committed_after_intent_preserving_reconstruction"
            : "matrix_append_committed_after_lifecycle_default_off",
          appendIdentity: matrixEventId || dispatchedMessageId,
          recordedAt: triggeredAt,
        });
        this.persistState(runtime, state);
        return state;
      }
      this.persistTerminalEvidence(runtime, {
        transition: "succeeded", recorded_at: triggeredAt, loop_id: definition.id,
        occurrence_id: expectedOccurrenceId,
        reason: "matrix_append_committed_after_occurrence_superseded",
        append_identity_sha256: hashText(matrixEventId || dispatchedMessageId),
      });
      Object.assign(state, durableState);
      return state;
    }
    Object.assign(state, durableState);
    if (!state.pending_occurrence) {
      throw new Error("Loop success requires a pending occurrence");
    }
    const occurrenceId = state.pending_occurrence.occurrence_id;
    state.dispatch_count += 1;
    state.last_run_at = triggeredAt;
    state.last_status = "dispatched";
    state.last_error = null;
    state.last_dispatched_message_id = dispatchedMessageId;
    state.pending_occurrence.matrix_event_id = matrixEventId;
    this.appendEvidence(state, "succeeded", {
      occurrenceId,
      reason: "matrix_event_and_provider_append_committed",
      appendIdentity: matrixEventId || dispatchedMessageId,
      recordedAt: triggeredAt,
    });
    state.pending_occurrence = null;
    state.next_run_at = state.enabled === true ? nextRunAt : null;
    this.persistState(runtime, state);
    return state;
  }

  recordFailed({
    runtime,
    definition,
    state,
    occurrenceId: requestedOccurrenceId = null,
    triggeredAt,
    reason,
  }) {
    const expectedOccurrenceId =
      requestedOccurrenceId || state.pending_occurrence?.occurrence_id || null;
    const durableState = this.readDurableState(runtime, definition.id);
    if (!durableState) {
      state.enabled = false;
      state.status = "cancelled";
      state.next_run_at = null;
      state.pending_occurrence = null;
      this.persistTerminalEvidence(runtime, {
        transition: "failed",
        recorded_at: triggeredAt,
        loop_id: definition.id,
        occurrence_id: expectedOccurrenceId,
        reason,
        append_identity_sha256: null,
      });
      return state;
    }
    if (
      !durableState.pending_occurrence ||
      durableState.pending_occurrence.occurrence_id !== expectedOccurrenceId
    ) {
      if (durableState.pending_occurrence === null) {
        Object.assign(state, durableState);
        state.last_run_at = triggeredAt;
        state.last_status = durableState.enabled === true
          ? "failed-after-lifecycle-reconstruction"
          : "failed-after-lifecycle-disable";
        state.last_error = reason;
        this.appendEvidence(state, "failed", {
          occurrenceId: expectedOccurrenceId,
          reason,
          recordedAt: triggeredAt,
        });
        this.persistState(runtime, state);
        return state;
      }
      this.persistTerminalEvidence(runtime, {
        transition: "failed", recorded_at: triggeredAt, loop_id: definition.id,
        occurrence_id: expectedOccurrenceId, reason,
        append_identity_sha256: null,
      });
      Object.assign(state, durableState);
      return state;
    }
    Object.assign(state, durableState);
    if (!state.pending_occurrence) {
      throw new Error("Loop failure retry requires a pending occurrence");
    }
    state.last_run_at = triggeredAt;
    state.last_status = "failed";
    state.last_error = reason;
    state.pending_occurrence.state = "failed-retry";
    state.pending_occurrence.retry_at = state.enabled === true
      ? addMilliseconds(triggeredAt, this.recheckMs)
      : null;
    this.appendEvidence(state, "failed", {
      occurrenceId: state.pending_occurrence.occurrence_id,
      reason,
      recordedAt: triggeredAt,
    });
    if (state.enabled === true) {
      this.appendEvidence(state, "retry-scheduled", {
        occurrenceId: state.pending_occurrence.occurrence_id,
        reason: `bounded_recheck_${this.recheckMs}ms`,
        recordedAt: triggeredAt,
      });
    } else {
      state.pending_occurrence = null;
    }
    this.persistState(runtime, state);
    return state;
  }

  snapshotHostRestartRuntimeState() {
    const lifecycle = this.lifecycleStore.read();
    const runtimeSessions = [];
    for (const runtime of this.sessions.values()) {
      const persistedSession = lifecycle.sessions.find(
        (entry) => entry.host_session_id === runtime.host_session_id
      );
      if (!persistedSession) {
        throw new Error(
          `Loop lifecycle authority is missing session ${runtime.host_session_id}`
        );
      }
      const storage = this.withAgentFolderMutation(
        runtime.agent_folder,
        (canonicalFolder) =>
          this.runReconciliation(
            {
              category: "restart_snapshot_reconciliation",
              hostSessionId: runtime.host_session_id,
              agentId: runtime.agent_id,
              agentFolder: canonicalFolder,
            },
            () => {
              const currentStorage = this.readDefinitionsForReconciliation(canonicalFolder);
              this.reconcileLifecycleForFolder({ storage: currentStorage });
              return currentStorage;
            }
          )
      );
      const definitionsById = new Map(
        storage.loops.map((definition) => [definition.id, definition])
      );
      const loops = [];
      for (const [loopId, state] of runtime.states.entries()) {
        const definition = definitionsById.get(loopId);
        if (!definition || state.enabled !== true || state.status !== "active") continue;
        loops.push({
          loop_id: loopId,
          enabled: true,
          status: state.status || "active",
          next_run_at: state.next_run_at || null,
          last_run_at: state.last_run_at || null,
          last_status: state.last_status || null,
          last_error: state.last_error || null,
          dispatch_count: state.dispatch_count || 0,
          skip_count: state.skip_count || 0,
          cadence_anchor_at: state.cadence_anchor_at || null,
          pending_occurrence: state.pending_occurrence || null,
          interval_ms: definition.interval_ms,
          definition_revision: state.definition_revision,
          runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
          definition_storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
        });
      }
      if (loops.length > 0) {
        runtimeSessions.push({
          host_session_id: runtime.host_session_id,
          agent_id: runtime.agent_id,
          agent_folder: runtime.agent_folder,
          loops,
        });
      }
    }
    return {
      storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
      runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
      writes_runtime_state_to_loops_json: false,
      runtime_sessions: runtimeSessions,
    };
  }

  restoreHostRestartRuntimeState(
    snapshot = {},
    {
      restartId,
      restoredAt,
      restoredSessionIds = null,
      loopRestorePolicy = "default_off",
    } = {}
  ) {
    const runtimeSessions = Array.isArray(snapshot.runtime_sessions)
      ? snapshot.runtime_sessions
      : [];
    const restoredSessionAuthority = Array.isArray(restoredSessionIds)
      ? new Set(
          restoredSessionIds.map((sessionId) =>
            normalizeRequiredString(sessionId, "restored session id")
          )
        )
      : null;
    const restored = [];
    const disabled = [];
    const skipped = [];
    const timestamp = restoredAt || nowIso(this.clock);
    const resetReason = restartId
      ? "host_restart_default_off"
      : "host_lifecycle_restore_default_off";
    for (const entry of runtimeSessions) {
      try {
        const { runtime, storage } = this.ensureRuntimeSession({
          hostSessionId: entry.host_session_id,
          agentId: entry.agent_id,
          agentFolder: entry.agent_folder,
          defaultOffReason: resetReason,
        });
        const definitionsById = new Map(
          storage.loops.map((definition) => [definition.id, definition])
        );
        const sessionRuntimeRestored =
          restoredSessionAuthority === null ||
          restoredSessionAuthority.has(entry.host_session_id);
        for (const loop of Array.isArray(entry.loops) ? entry.loops : []) {
          const definition = definitionsById.get(loop.loop_id);
          if (!definition) {
            skipped.push({
              host_session_id: entry.host_session_id,
              loop_id: loop.loop_id || null,
              reason: "definition_missing_after_restart",
            });
            continue;
          }
          const state = runtime.states.get(definition.id);
          if (!state) {
            skipped.push({
              host_session_id: entry.host_session_id,
              loop_id: definition.id,
              reason: "lifecycle_authority_missing_after_restart",
            });
            continue;
          }
          const revisionMatches =
            typeof loop.definition_revision === "string" &&
            loop.definition_revision === definitionRevision(definition);
          if (
            loopRestorePolicy === "restore_enabled_with_fresh_cadence" &&
            sessionRuntimeRestored &&
            revisionMatches
          ) {
            this.setRuntimeEnabled({
              runtime,
              definition,
              enabled: true,
              rebase: true,
            });
            restored.push({
              host_session_id: entry.host_session_id,
              loop_id: definition.id,
              restart_id: restartId || null,
              enabled: true,
              next_run_at: runtime.states.get(definition.id)?.next_run_at || null,
              reason: "restore_enabled_with_fresh_cadence",
            });
            continue;
          }
          const reason = loopRestorePolicy !== "restore_enabled_with_fresh_cadence"
            ? "legacy_policy_default_off"
            : !sessionRuntimeRestored
              ? "session_restore_failed"
              : "definition_revision_changed";
          state.enabled = false;
          state.status = "disabled";
          state.cadence_anchor_at = null;
          state.next_run_at = null;
          state.pending_occurrence = null;
          state.suspension_reason = reason;
          this.persistRuntime(runtime);
          disabled.push({
            host_session_id: entry.host_session_id,
            loop_id: definition.id,
            restart_id: restartId || null,
            session_runtime_restored: sessionRuntimeRestored,
            enabled: false,
            pending_occurrence_id: null,
            next_run_at: null,
            reason,
            loops_json_mutated: false,
          });
        }
        if (!sessionRuntimeRestored) {
          this.sessions.delete(entry.host_session_id);
          this.agentFolderAvailabilityStates.delete(entry.host_session_id);
        }
      } catch (err) {
        throw new Error(
          `Loop lifecycle restore failed for ${entry?.host_session_id || "unknown session"}: ${err.message}`,
          { cause: err }
        );
      }
    }
    return {
      restored,
      disabled,
      skipped,
      restored_at: timestamp,
      default_off: loopRestorePolicy !== "restore_enabled_with_fresh_cadence",
      loop_restore_policy: loopRestorePolicy,
    };
  }

  resetRuntimeSessionForLifecycle({
    hostSessionId,
    agentId,
    agentFolder,
    reason,
  }) {
    const resetReason = normalizeRequiredString(reason, "lifecycle reset reason");
    const { runtime, defaultOffReset } = this.ensureRuntimeSession({
      hostSessionId,
      agentId,
      agentFolder,
      defaultOffReason: resetReason,
    });
    return defaultOffReset ||
      this.resetRuntimeAuthorityForLifecycle({
        runtime,
        reason: resetReason,
      });
  }

  cancelAllRuntimeAuthority({ reason, destructiveReset = false } = {}) {
    const cancellationReason = normalizeRequiredString(reason, "cancellation reason");
    const lifecycle = this.lifecycleStore.read();
    let cancelledCount = 0;
    for (const session of lifecycle.sessions) {
      for (const state of session.loops) {
        if (state.enabled || state.pending_occurrence) {
          this.appendEvidence(state, "cancelled", {
            occurrenceId: state.pending_occurrence?.occurrence_id || null,
            reason: cancellationReason,
          });
          cancelledCount += 1;
        }
        state.enabled = false;
        state.status = "cancelled";
        state.cadence_anchor_at = null;
        state.next_run_at = null;
        state.pending_occurrence = null;
        state.suspension_reason = cancellationReason;
      }
    }
    if (destructiveReset) {
      this.sessions.clear();
      this.agentFolderAvailabilityStates.clear();
      return {
        ...this.lifecycleStore.removeAuthority(),
        cancelled_count: cancelledCount,
        destructive_reset: true,
      };
    }
    this.lifecycleStore.writeSessions(lifecycle.sessions);
    this.sessions.clear();
    this.agentFolderAvailabilityStates.clear();
    return {
      status: "cancelled",
      cancelled_count: cancelledCount,
      destructive_reset: false,
    };
  }

  serializeForGui({ definition, runtime }) {
    const state = runtime.states.get(definition.id) || createRuntimeState(definition);
    return this.serializeDefinition({ definition, runtime, state, redacted: false });
  }

  serializeForCli({ definition, runtime }) {
    const state = runtime.states.get(definition.id) || createRuntimeState(definition);
    return this.serializeDefinition({ definition, runtime, state, redacted: true });
  }

  serializeForFeedback({ definition, runtime }) {
    const state = runtime.states.get(definition.id) || createRuntimeState(definition);
    return this.serializeDefinition({ definition, runtime, state, redacted: false });
  }

  serializeDefinition({ definition, runtime, state, redacted }) {
    const normalized = normalizeSessionLoopCommandText(definition.command_text);
    return {
      id: definition.id,
      host_session_id: runtime.host_session_id,
      agent_id: runtime.agent_id,
      schedule_kind: SESSION_LOOP_DEFINITION_KIND,
      interval_ms: definition.interval_ms,
      interval_token: definition.interval_token,
      ...(redacted
        ? {
            input_text_redacted: true,
            input_text_length: definition.command_text.length,
            input_text_sha256: hashText(definition.command_text),
          }
        : {
            command_text: definition.command_text,
            prompt_text: definition.command_text,
          }),
      normalized_command_sha256: hashText(normalized),
      definition_revision: state.definition_revision,
      definition_revision_algorithm:
        SESSION_LOOP_DEFINITION_REVISION_ALGORITHM,
      enabled: state.enabled === true,
      enabled_intent: state.enabled === true,
      runnable: state.enabled === true && state.status === "active",
      status: state.status,
      suspension_reason: state.suspension_reason,
      definition_generation: state.definition_generation || 0,
      definition_availability: state.availability_state || "available",
      unavailable_since: state.unavailable_since || null,
      unavailable_observations: state.unavailable_observations || 0,
      candidate_definition_revision: state.candidate_revision || null,
      incidents: (state.incidents || []).map((incident) => ({ ...incident })),
      active_incident: this.currentIncident(state),
      recovery_options: this.currentIncident(state)?.recovery_options || [],
      cadence_anchor_at: state.cadence_anchor_at,
      next_run_at: state.next_run_at,
      pending_occurrence: state.pending_occurrence
        ? {
            occurrence_id: state.pending_occurrence.occurrence_id,
            due_at: state.pending_occurrence.due_at,
            state: state.pending_occurrence.state,
            retry_at: state.pending_occurrence.retry_at,
            attempt_count: state.pending_occurrence.attempt_count,
            append_identity_sha256: hashText(
              state.pending_occurrence.message_id
            ),
          }
        : null,
      start_at: definition.start_at,
      end_at: definition.end_at,
      last_run_at: state.last_run_at,
      last_status: state.last_status,
      last_error: state.last_error,
      run_count: state.dispatch_count,
      skipped_busy_count: state.skip_count,
      dispatch_count: state.dispatch_count,
      skip_count: state.skip_count,
      created_at: definition.created_at,
      updated_at: definition.updated_at,
      source: definition.source,
      serialization_scope: "authenticated_current_session_loop_gui",
      session_scoped: true,
      cross_session_data: false,
      storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
      runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
      persisted_enabled_state: true,
      persisted_runtime_state: true,
      lifecycle_evidence_limit: SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT,
      lifecycle_evidence: state.evidence,
      browser_local_storage_owner: false,
      matrix_db_owner: false,
      host_owned_scheduler_db: false,
      host_dispatch_path: SESSION_LOOP_DUE_DISPATCH_PATH,
      generic_cli_serialization_remains_redacted: true,
      p12_4_schedule_model: false,
    };
  }
}
