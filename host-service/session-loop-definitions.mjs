import { createHash, randomUUID } from "crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { dirname, join, resolve } from "path";
import { getConfigDir } from "./config.mjs";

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

  updateDefinition({
    agentFolder,
    loopId,
    intervalToken,
    intervalMs = null,
    commandText,
    startAt = null,
    endAt = null,
    source = "session_loop_gui",
  }) {
    const current = this.readDefinitions(agentFolder);
    const existing = current.loops.find((definition) => definition.id === loopId);
    if (!existing) {
      throw new Error("Loop definition not found for this session");
    }
    const interval = parseSessionLoopIntervalToken(intervalToken);
    if (intervalMs !== null && Number(intervalMs) !== interval.interval_ms) {
      throw new Error("Loop interval_ms must match interval token");
    }
    const now = nowIso(this.clock);
    const updated = normalizeLoopDefinition(
      {
        id: existing.id,
        interval_token: interval.interval_token,
        interval_ms: interval.interval_ms,
        command_text: commandText,
        start_at: startAt,
        end_at: endAt,
        created_at: existing.created_at,
        updated_at: now,
        source: source || existing.source,
      },
      { now, existing }
    );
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
    this.lifecyclePath = join(this.configDir, SESSION_LOOP_LIFECYCLE_FILENAME);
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
    mkdirSync(this.configDir, { recursive: true });
    const temporaryPath = `${this.lifecyclePath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(temporaryPath, serializeLifecyclePayload(normalized), {
      mode: 0o600,
    });
    chmodSync(temporaryPath, 0o600);
    renameSync(temporaryPath, this.lifecyclePath);
    chmodSync(this.lifecyclePath, 0o600);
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
  } = {}) {
    this.store = store;
    this.lifecycleStore = lifecycleStore;
    this.clock = clock;
    this.recheckMs = recheckMs;
    this.sessions = new Map();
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

  resetStateForDefinitionRevision({ state, definition, reason, timestamp }) {
    const occurrenceId = state.pending_occurrence?.occurrence_id || null;
    if (occurrenceId) {
      this.appendEvidence(state, "cancelled", {
        occurrenceId,
        reason: `${reason}_pending_cancelled`,
        recordedAt: timestamp,
      });
    }
    state.definition_revision = definitionRevision(definition);
    state.enabled = false;
    state.status = "disabled";
    state.cadence_anchor_at = null;
    state.next_run_at = null;
    state.pending_occurrence = null;
    state.suspension_reason = reason;
    state.last_error = null;
    this.appendEvidence(state, "disabled", {
      occurrenceId,
      reason,
      recordedAt: timestamp,
    });
    return state;
  }

  reconcileLifecycleSession({ session, storage }) {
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
        mutated = true;
      } else if (state.definition_revision !== revision) {
        const reason = state.definition_revision
          ? "shared_agent_folder_definition_changed_default_off"
          : "definition_revision_migrated_default_off";
        this.resetStateForDefinitionRevision({
          state,
          definition,
          reason,
          timestamp,
        });
        mutated = true;
      }
      nextStates.push(state);
      statesById.delete(definition.id);
    }

    for (const staleState of statesById.values()) {
      const occurrenceId = staleState.pending_occurrence?.occurrence_id || null;
      this.appendEvidence(staleState, "cancelled", {
        occurrenceId,
        reason: "shared_agent_folder_definition_removed",
        recordedAt: timestamp,
      });
      this.appendTerminalEvidence(session, staleState.evidence.at(-1));
      mutated = true;
    }

    if (mutated) {
      session.loops = nextStates;
      session.updated_at = timestamp;
    }
    return { applies: true, mutated, session };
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

  reconcileLifecycleForFolder({ storage }) {
    const lifecycle = this.lifecycleStore.read();
    let mutated = false;
    let matchedSessionCount = 0;
    for (const session of lifecycle.sessions) {
      const result = this.reconcileLifecycleSession({ session, storage });
      if (!result.applies) continue;
      matchedSessionCount += 1;
      mutated = result.mutated || mutated;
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
      state.enabled = false;
      state.status = "disabled";
      state.cadence_anchor_at = null;
      state.next_run_at = null;
      state.pending_occurrence = null;
      state.suspension_reason = resetReason;
      state.last_error = null;
      this.appendEvidence(state, "disabled", {
        occurrenceId,
        reason: resetReason,
        recordedAt: timestamp,
      });
      runtime.states.set(state.id, state);
      disabledCount += 1;
      mutatedCount += 1;
    }
    if (mutatedCount > 0) this.persistRuntime(runtime);
    return {
      status: "disabled",
      host_session_id: runtime.host_session_id,
      runtime_state_count: runtime.states.size,
      disabled_count: disabledCount,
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
    const storage = this.store.readDefinitions(agentFolder);
    const hadLiveRuntime = this.sessions.has(sessionId);
    const runtime = this.buildRuntimeFromLifecycle({
      sessionId,
      agentId: normalizedAgentId,
      agentFolder,
      storage,
    });
    const defaultOffReset = !hadLiveRuntime
      ? this.resetRuntimeAuthorityForLifecycle({
          runtime,
          reason: defaultOffReason,
        })
      : null;
    this.sessions.set(sessionId, runtime);
    return { runtime, storage, defaultOffReset };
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
    return storage.loops.map((definition) =>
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
    startAt = null,
    endAt = null,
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
      this.setRuntimeEnabled({
        runtime: refreshed.runtime,
        definition: result.definition,
        enabled,
        rebase: result.status === "updated",
      });
      result.desired_enabled = enabled;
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
      () => this.reconcileLifecycleForFolder({ storage: result.storage })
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
    return {
      status: runtime ? "disabled" : "already_clear",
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

  createOrEnableFromParsed(options) {
    if (!options.parsed) return null;
    return this.withAgentFolderMutation(
      options.agentFolder,
      (canonicalFolder) =>
        this.createOrEnableFromParsedUnlocked({
          ...options,
          agentFolder: canonicalFolder,
        })
    );
  }

  createOrEnableFromParsedUnlocked({
    hostSessionId,
    agentId,
    agentFolder,
    createdBy = "oysterun-host",
    parsed,
  }) {
    const { runtime } = this.runReconciliation(
      {
        category: "composer_preflight_reconciliation",
        hostSessionId,
        agentId,
        agentFolder,
      },
      () =>
        this.ensureRuntimeSessionUnlocked({
          hostSessionId,
          agentId,
          agentFolder,
        })
    );
    const result = this.store.createDefinition({
      agentFolder,
      intervalToken: parsed.interval_token,
      intervalMs: parsed.interval_ms,
      commandText: parsed.prompt,
      startAt: null,
      endAt: null,
      source: "routec_composer_loop_cli",
    });
    if (result.status === "created") {
      this.runReconciliation(
        {
          category: "composer_lifecycle_fanout",
          hostSessionId,
          agentId,
          agentFolder,
          loopId: result.definition.id,
        },
        () => this.reconcileLifecycleForFolder({ storage: result.storage })
      );
    }
    this.setRuntimeEnabled({
      runtime,
      definition: result.definition,
      enabled: true,
    });
    return {
      status: result.status === "created" ? "created" : "enabled_existing",
      duplicate_prevented: result.duplicate_prevented === true,
      created_by: createdBy,
      file_mutated: result.file_mutated,
      lifecycle_mutated: true,
      storage_owner: SESSION_LOOP_DEFINITION_STORAGE_OWNER,
      runtime_state_owner: SESSION_LOOP_RUNTIME_OWNER,
      schedule: this.serializeForCli({
        definition: result.definition,
        runtime,
      }),
      feedback_schedule: this.serializeForFeedback({
        definition: result.definition,
        runtime,
      }),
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
      const storage = this.withAgentFolderMutation(
        runtime.agent_folder,
        (canonicalFolder) =>
          this.runReconciliation(
            {
              category: "due_drain_reconciliation",
              hostSessionId: runtime.host_session_id,
              agentId: runtime.agent_id,
              agentFolder: canonicalFolder,
            },
            () => {
              const currentStorage = this.store.readDefinitions(canonicalFolder);
              this.reconcileLifecycleForFolder({ storage: currentStorage });
              return currentStorage;
            }
          )
      );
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
      if (
        durableState.enabled !== true &&
        durableState.pending_occurrence === null
      ) {
        Object.assign(state, durableState);
        state.dispatch_count += 1;
        state.last_run_at = triggeredAt;
        state.last_status = "dispatched-after-lifecycle-disable";
        state.last_error = null;
        state.last_dispatched_message_id = dispatchedMessageId;
        this.appendEvidence(state, "succeeded", {
          occurrenceId: expectedOccurrenceId,
          reason: "matrix_append_committed_after_lifecycle_default_off",
          appendIdentity: matrixEventId || dispatchedMessageId,
          recordedAt: triggeredAt,
        });
        this.persistState(runtime, state);
        return state;
      }
      throw new Error("Loop occurrence authority changed before success commit");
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
      if (
        durableState.enabled !== true &&
        durableState.pending_occurrence === null
      ) {
        Object.assign(state, durableState);
        state.last_run_at = triggeredAt;
        state.last_status = "failed-after-lifecycle-disable";
        state.last_error = reason;
        this.appendEvidence(state, "failed", {
          occurrenceId: expectedOccurrenceId,
          reason,
          recordedAt: triggeredAt,
        });
        this.persistState(runtime, state);
        return state;
      }
      throw new Error("Loop occurrence authority changed before failure commit");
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
              const currentStorage = this.store.readDefinitions(canonicalFolder);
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
        if (!definition || state.enabled !== true) continue;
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
    { restartId, restoredAt, restoredSessionIds = null } = {}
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
          disabled.push({
            host_session_id: entry.host_session_id,
            loop_id: definition.id,
            restart_id: restartId || null,
            session_runtime_restored: sessionRuntimeRestored,
            enabled: false,
            pending_occurrence_id: null,
            next_run_at: null,
            reason: resetReason,
            loops_json_mutated: false,
          });
        }
        if (!sessionRuntimeRestored) {
          this.sessions.delete(entry.host_session_id);
        }
      } catch (err) {
        throw new Error(
          `Loop lifecycle restore failed for ${entry?.host_session_id || "unknown session"}: ${err.message}`,
          { cause: err }
        );
      }
    }
    return {
      restored: [],
      disabled,
      skipped,
      restored_at: timestamp,
      default_off: true,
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
      return {
        ...this.lifecycleStore.removeAuthority(),
        cancelled_count: cancelledCount,
        destructive_reset: true,
      };
    }
    this.lifecycleStore.writeSessions(lifecycle.sessions);
    this.sessions.clear();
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
      enabled: state.enabled === true && state.status === "active",
      enabled_intent: state.enabled === true,
      runnable: state.enabled === true && state.status === "active",
      status: state.status,
      suspension_reason: state.suspension_reason,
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
