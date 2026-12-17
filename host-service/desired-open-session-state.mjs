import { hostStoragePath } from "./storage-layout.mjs";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const DESIRED_OPEN_SESSION_STATE_FILE = "desired-open-sessions.json";
export const DESIRED_OPEN_SESSION_STATE_SCHEMA =
  "oysterun_desired_open_sessions";
export const DESIRED_OPEN_SESSION_STATE_VERSION = 1;
// P828 (Owner 2026-12-16): single condition A — prune non-live restore failures
// from desired-open-sessions.json once restore_failed_at reaches 60 minutes.
export const DESIRED_OPEN_RESTORE_FAILED_TTL_MS = 60 * 60 * 1000;
export const DESIRED_OPEN_RESTORE_FAILED_PRUNE_INTERVAL_MS = 10 * 60 * 1000;

export const DESIRED_OPEN_SESSION_RECORD_KEYS = Object.freeze([
  "session_id",
  "session_name",
  "tags",
  "agent_id",
  "agent_folder",
  "provider",
  "model",
  "fixture_resume_generation",
  "reasoning_effort",
  "reasoning_effort_source",
  "permission_mode",
  "approval_policy",
  "sandbox_mode",
  "dangerous_mode",
  "allow_dangerously_skip_permissions",
  "search_enabled",
  "image_input_enabled",
  // P645: retired OpenCode Background subagents value: an old saved value is
  // carried through unchanged and never used.
  "background_subagents",
  "provider_resume_id",
  "provider_thread_id",
  "provider_transport",
  "resume_identity_kind",
  "runtime_capabilities",
  "workspace_policy",
  "asset_readable_paths",
  "started_at",
  "last_active_at",
  "restore_failed_reason",
  "restore_failed_at",
  // P591: Linux confirmed the out-of-memory kill behind restore_failed_reason.
  "restore_failed_oom_confirmed",
]);

const REQUIRED_STRING_KEYS = Object.freeze([
  "session_id",
  "session_name",
  "agent_id",
  "agent_folder",
  "provider",
]);

export class DesiredOpenSessionStateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DesiredOpenSessionStateError";
    this.code = code;
  }
}

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function sanitizeRuntimeCapabilities(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const safe = {};
  for (const [key, enabled] of Object.entries(value)) {
    if (typeof enabled === "boolean") safe[key] = enabled;
  }
  return safe;
}

function sanitizeWorkspacePolicy(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const allowedPathPolicy =
    value.allowedPathPolicy || value.allowed_path_policy || {};
  return {
    root: normalizeString(value.root),
    allowedPaths: Array.isArray(value.allowedPaths)
      ? value.allowedPaths
          .map((entry) => ({ path: normalizeString(entry?.path) }))
          .filter((entry) => entry.path)
      : [],
    allowedPathPolicy: {
      // Product policy: Allowed Path restriction stays disabled on restore.
      disabled: true,
      debugUiEnabled:
        allowedPathPolicy.debugUiEnabled === true ||
        allowedPathPolicy.debug_ui_enabled === true,
    },
  };
}

export function sanitizeDesiredOpenSessionRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new DesiredOpenSessionStateError(
      "invalid_record",
      "Desired-open Session record must be an object"
    );
  }
  const sanitized = {};
  for (const key of DESIRED_OPEN_SESSION_RECORD_KEYS) {
    if (record[key] !== undefined) sanitized[key] = cloneJson(record[key]);
  }
  for (const key of REQUIRED_STRING_KEYS) {
    const normalized = normalizeString(sanitized[key]);
    if (!normalized) {
      throw new DesiredOpenSessionStateError(
        "invalid_record",
        `Desired-open Session record requires ${key}`
      );
    }
    sanitized[key] = normalized;
  }
  sanitized.runtime_capabilities = sanitizeRuntimeCapabilities(
    sanitized.runtime_capabilities
  );
  sanitized.tags = Array.isArray(sanitized.tags)
    ? sanitized.tags.map(normalizeString).filter(Boolean)
    : [];
  sanitized.workspace_policy = sanitizeWorkspacePolicy(
    sanitized.workspace_policy
  );
  sanitized.asset_readable_paths = Array.isArray(sanitized.asset_readable_paths)
    ? sanitized.asset_readable_paths.map(normalizeString).filter(Boolean)
    : [];
  if (sanitized.restore_failed_reason !== undefined) {
    sanitized.restore_failed_reason = normalizeString(
      sanitized.restore_failed_reason
    );
  }
  if (sanitized.restore_failed_at !== undefined) {
    sanitized.restore_failed_at = normalizeString(sanitized.restore_failed_at);
  }
  if (sanitized.restore_failed_oom_confirmed !== undefined) {
    sanitized.restore_failed_oom_confirmed = sanitized.restore_failed_oom_confirmed === true;
  }
  return sanitized;
}

export function isDesiredOpenRestoreFailureExpired(
  entry,
  { nowMs = Date.now(), ttlMs = DESIRED_OPEN_RESTORE_FAILED_TTL_MS } = {}
) {
  if (!entry || typeof entry !== "object") return false;
  const hasFailure =
    Boolean(normalizeString(entry.restore_failed_reason)) ||
    entry.state === "failed";
  if (!hasFailure) return false;
  const failedAtRaw = normalizeString(entry.restore_failed_at);
  if (!failedAtRaw) return true;
  const failedAtMs = Date.parse(failedAtRaw);
  if (!Number.isFinite(failedAtMs)) return true;
  return nowMs - failedAtMs >= ttlMs;
}

export function getDesiredOpenSessionStatePath(configDir) {
  const normalized = normalizeString(configDir);
  if (!normalized) {
    throw new DesiredOpenSessionStateError(
      "config_dir_required",
      "configDir is required for desired-open Session state"
    );
  }
  return hostStoragePath(normalized, DESIRED_OPEN_SESSION_STATE_FILE);
}

const DEFAULT_FS = Object.freeze({
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
});

export function writeDesiredOpenSessionStateAtomic(
  file,
  payload,
  { fs = DEFAULT_FS } = {}
) {
  const parent = dirname(file);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  let fd = null;
  let directoryFd = null;
  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, file);
    directoryFd = fs.openSync(parent, "r");
    fs.fsyncSync(directoryFd);
    fs.closeSync(directoryFd);
    directoryFd = null;
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    if (directoryFd !== null) {
      try {
        fs.closeSync(directoryFd);
      } catch {}
    }
    try {
      fs.unlinkSync(temporary);
    } catch {}
    throw error;
  }
}

export function validateDesiredOpenSessionState(value, { stackName } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { status: "invalid_state_root", valid: false, state: value };
  }
  if (value.schema !== DESIRED_OPEN_SESSION_STATE_SCHEMA) {
    return { status: "invalid_schema", valid: false, state: value };
  }
  if (value.version !== DESIRED_OPEN_SESSION_STATE_VERSION) {
    return { status: "invalid_version", valid: false, state: value };
  }
  const expectedStack = normalizeString(stackName);
  if (!expectedStack || value.stack_name !== expectedStack) {
    return { status: "stale_stack_identity", valid: false, state: value };
  }
  if (!Array.isArray(value.sessions)) {
    return { status: "invalid_sessions", valid: false, state: value };
  }
  try {
    const sessions = value.sessions.map(sanitizeDesiredOpenSessionRecord);
    return {
      status: "valid",
      valid: true,
      state: { ...value, sessions },
    };
  } catch (error) {
    return {
      status: "invalid_session_record",
      valid: false,
      state: value,
      error: error.message,
    };
  }
}

export class DesiredOpenSessionStateOwner {
  constructor({ configDir, stackName, clock = () => new Date(), fs = DEFAULT_FS }) {
    this.path = getDesiredOpenSessionStatePath(configDir);
    this.stackName = normalizeString(stackName);
    if (!this.stackName) {
      throw new DesiredOpenSessionStateError(
        "stack_name_required",
        "stackName is required for desired-open Session state"
      );
    }
    this.clock = clock;
    this.fs = fs;
  }

  read() {
    if (!this.fs.existsSync(this.path)) {
      return { status: "not_found", valid: true, state: this.emptyState() };
    }
    let parsed;
    try {
      parsed = JSON.parse(this.fs.readFileSync(this.path, "utf8"));
    } catch (error) {
      return {
        status: "corrupt_json",
        valid: false,
        state: null,
        error: error.message,
      };
    }
    return validateDesiredOpenSessionState(parsed, {
      stackName: this.stackName,
    });
  }

  emptyState() {
    return {
      schema: DESIRED_OPEN_SESSION_STATE_SCHEMA,
      version: DESIRED_OPEN_SESSION_STATE_VERSION,
      stack_name: this.stackName,
      updated_at: new Date(this.clock()).toISOString(),
      sessions: [],
    };
  }

  requireWritableState() {
    const result = this.read();
    if (!result.valid) {
      throw new DesiredOpenSessionStateError(
        result.status,
        `Refusing to replace invalid desired-open Session state: ${result.status}`
      );
    }
    return result.state;
  }

  #writeSessions(sessions, previous = this.requireWritableState()) {
    const state = {
      ...this.emptyState(),
      ...(previous.telegram ? { telegram: previous.telegram } : {}),
      sessions: sessions.map(sanitizeDesiredOpenSessionRecord),
    };
    writeDesiredOpenSessionStateAtomic(this.path, state, { fs: this.fs });
    return state;
  }

  setTelegramOwnership(telegram, sessionId) {
    const state = this.requireWritableState();
    // A restore may still be starting other owners. Update only this claim;
    // do not erase persisted ownership for Sessions not restored yet.
    const records = sessionId ? [
      ...(state.telegram?.owners || []).filter((row) => row.session_id !== sessionId),
      ...telegram.owners.filter((row) => row.session_id === sessionId),
    ] : telegram.owners;
    const owners = records.map((row) => Object.fromEntries(
      ["session_id", "ownership_status", "ownership_kind", "adapter_kind",
        "agent_folder_identity_hash", "bot_identity_hash"]
        .filter((key) => typeof row[key] === "string")
        .map((key) => [key, row[key]])
    ));
    return this.#writeSessions(state.sessions, {
      ...state, telegram: { schema: telegram.schema, owners, raw_credentials_serialized: false },
    });
  }

  upsert(record) {
    const nextRecord = sanitizeDesiredOpenSessionRecord(record);
    const state = this.requireWritableState();
    const sessions = state.sessions.filter(
      (entry) => entry.session_id !== nextRecord.session_id
    );
    sessions.push(nextRecord);
    return this.#writeSessions(sessions);
  }

  remove(sessionId) {
    const normalized = normalizeString(sessionId);
    if (!normalized) {
      throw new DesiredOpenSessionStateError(
        "session_id_required",
        "sessionId is required for desired-open Session removal"
      );
    }
    const state = this.requireWritableState();
    return this.#writeSessions(
      state.sessions.filter((entry) => entry.session_id !== normalized)
    );
  }

  pruneExpiredRestoreFailures({
    now,
    ttlMs = DESIRED_OPEN_RESTORE_FAILED_TTL_MS,
    skipSessionIds = null,
  } = {}) {
    const result = this.read();
    if (!result.valid) {
      return {
        valid: false,
        status: result.status,
        pruned_session_ids: [],
        remaining_count: 0,
      };
    }
    const resolvedNowMs =
      now === undefined
        ? Number(new Date(this.clock()))
        : typeof now === "number"
          ? now
          : Date.parse(new Date(now).toISOString());
    const nowMs = Number.isFinite(resolvedNowMs) ? resolvedNowMs : Date.now();
    const skip = skipSessionIds instanceof Set ? skipSessionIds : null;
    const prunedSessionIds = [];
    const kept = [];
    for (const record of result.state.sessions) {
      if (skip?.has(record.session_id)) {
        kept.push(record);
        continue;
      }
      if (isDesiredOpenRestoreFailureExpired(record, { nowMs, ttlMs })) {
        prunedSessionIds.push(record.session_id);
        continue;
      }
      kept.push(record);
    }
    if (prunedSessionIds.length > 0) {
      this.#writeSessions(kept, result.state);
    }
    return {
      valid: true,
      status: result.status,
      pruned_session_ids: prunedSessionIds,
      remaining_count: kept.length,
    };
  }
}
