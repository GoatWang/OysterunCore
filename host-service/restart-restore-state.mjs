import { writeAtomicJsonFile } from "./atomic-file.mjs";
import { hostStoragePath } from "./storage-layout.mjs";
import { randomUUID } from "crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "fs";
import { dirname, join } from "path";

export const HOST_RESTART_RESTORE_STATE_FILE = "restart-restore-state.json";
export const HOST_RESTART_RESTORE_STATE_SCHEMA =
  "oysterun_host_restart_restore_state";
export const HOST_RESTART_RESTORE_STATE_VERSION = 1;
export const HOST_RESTART_RESTORE_STORAGE_OWNER =
  "host_config_dir_restart_restore_state_json";
export const HOST_RESTART_RESTORE_NO_PROMPT_REPLAY_POLICY =
  "never_replay_prompts_or_terminal_commands";
export const HOST_RESTART_RESTORE_DASHBOARD_AUTH_POLICY =
  "reauthentication_safe_after_process_restart";
export const HOST_RESTART_RESTORE_LOOP_POLICY =
  "restore_enabled_with_fresh_cadence";

const SECRET_KEY_PATTERN =
  /(password|passwd|secret|token|credential|authorization|cookie|api[_-]?key|dashboard_password_hash|allowed[_-]?users|chat[_-]?id)/i;
const MAX_STRING_LENGTH = 4096;

function normalizeString(value) {
  if (value === null || value === undefined) return null;
  return String(value).trim() || null;
}

function nowIso(clock = () => new Date()) {
  const value = clock();
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function isObjectRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactRestartSnapshotValue(value, key = "") {
  if (SECRET_KEY_PATTERN.test(key)) return "[redacted]";
  if (Array.isArray(value)) {
    return value.map((entry) => redactRestartSnapshotValue(entry, key));
  }
  if (isObjectRecord(value)) {
    const out = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      out[childKey] = redactRestartSnapshotValue(childValue, childKey);
    }
    return out;
  }
  if (typeof value === "string" && value.length > MAX_STRING_LENGTH) {
    return `${value.slice(0, MAX_STRING_LENGTH)}...`;
  }
  return value;
}

function readJsonFile(file) {
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, "utf8");
  if (!raw.trim()) return null;
  return JSON.parse(raw);
}

function writeJsonFileAtomic(file, payload) { writeAtomicJsonFile(file, payload); }

export function getHostRestartRestoreStatePath(configDir) {
  const normalizedConfigDir = normalizeString(configDir);
  if (!normalizedConfigDir) {
    throw new Error("configDir is required for Host restart restore state");
  }
  return hostStoragePath(normalizedConfigDir, HOST_RESTART_RESTORE_STATE_FILE);
}

export function readHostRestartRestoreState({ configDir }) {
  return readJsonFile(getHostRestartRestoreStatePath(configDir));
}

export function validateConsumableHostRestartRestoreState({
  transaction,
  stackName = null,
}) {
  if (!transaction) {
    return { status: "not_found", valid: false, transaction: null };
  }
  if (transaction.schema !== HOST_RESTART_RESTORE_STATE_SCHEMA) {
    return { status: "ignored_schema_mismatch", valid: false, transaction };
  }
  if (transaction.version !== HOST_RESTART_RESTORE_STATE_VERSION) {
    return { status: "ignored_version_mismatch", valid: false, transaction };
  }
  if (transaction.state !== "prepared") {
    return { status: "already_consumed", valid: false, transaction };
  }
  const expectedStack = normalizeString(stackName);
  if (expectedStack && transaction.stack_name !== expectedStack) {
    return { status: "ignored_stack_mismatch", valid: false, transaction };
  }
  return { status: "prepared", valid: true, transaction };
}

export function buildHostRestartRestoreSummary(transaction = null) {
  if (!isObjectRecord(transaction)) {
    return {
      status: "not_prepared",
      available: false,
      storage_owner: HOST_RESTART_RESTORE_STORAGE_OWNER,
    };
  }
  const snapshot = isObjectRecord(transaction.runtime_snapshot)
    ? transaction.runtime_snapshot
    : {};
  return {
    status: transaction.state || "unknown",
    available: transaction.state === "prepared",
    schema: transaction.schema || null,
    version: transaction.version || null,
    restart_id: transaction.restart_id || null,
    trigger: transaction.trigger || null,
    stack_name: transaction.stack_name || null,
    created_at: transaction.created_at || null,
    consumed_at: transaction.consumed_at || null,
    storage_owner: transaction.storage_owner || HOST_RESTART_RESTORE_STORAGE_OWNER,
    prompt_replay_policy:
      transaction.prompt_replay_policy ||
      HOST_RESTART_RESTORE_NO_PROMPT_REPLAY_POLICY,
    dashboard_auth_policy:
      transaction.dashboard_auth_policy ||
      HOST_RESTART_RESTORE_DASHBOARD_AUTH_POLICY,
    loop_restore_policy: transaction.loop_restore_policy || "default_off",
    operation_log_path: transaction.operation_log?.path || null,
    counts: {
      sessions: Array.isArray(snapshot.sessions) ? snapshot.sessions.length : 0,
      loops: Array.isArray(snapshot.loops?.runtime_sessions)
        ? snapshot.loops.runtime_sessions.length
        : 0,
      loop_owning_sessions: Array.isArray(snapshot.loops?.runtime_sessions)
        ? snapshot.loops.runtime_sessions.length
        : 0,
      enabled_loops: Array.isArray(snapshot.loops?.runtime_sessions)
        ? snapshot.loops.runtime_sessions.reduce(
            (count, session) =>
              count + (Array.isArray(session?.loops) ? session.loops.length : 0),
            0
          )
        : 0,
      scheduler_active_runs: Array.isArray(snapshot.scheduler?.active_runs)
        ? snapshot.scheduler.active_runs.length
        : 0,
      terminal_sessions: Array.isArray(snapshot.terminal?.sessions)
        ? snapshot.terminal.sessions.length
        : 0,
      shell_execs: Array.isArray(snapshot.shell_execs)
        ? snapshot.shell_execs.length
        : 0,
      telegram_owners: Array.isArray(snapshot.telegram?.owners)
        ? snapshot.telegram.owners.length
        : 0,
    },
  };
}

export function appendUnavailableTelegramOwnerRecord(
  records,
  ownerRecord
) {
  if (!Array.isArray(records)) {
    throw new Error("Telegram unavailable owner records must be an array");
  }
  if (!isObjectRecord(ownerRecord)) return records;
  const sessionId = normalizeString(ownerRecord.session_id);
  const folderHash = normalizeString(ownerRecord.agent_folder_identity_hash);
  const botHash = normalizeString(ownerRecord.bot_identity_hash);
  if (!sessionId || (!folderHash && !botHash)) return records;
  if (
    records.some(
      (entry) => normalizeString(entry?.session_id) === sessionId
    )
  ) {
    return records;
  }
  records.push(ownerRecord);
  return records;
}

export function findUnavailableTelegramOwnerConflict(
  records,
  ownershipIdentity
) {
  if (!Array.isArray(records) || !isObjectRecord(ownershipIdentity)) {
    return null;
  }
  const folderHash = normalizeString(
    ownershipIdentity.agent_folder_identity_hash
  );
  const botHash = normalizeString(ownershipIdentity.bot_identity_hash);
  return (
    records.find(
      (entry) =>
        (folderHash &&
          normalizeString(entry?.agent_folder_identity_hash) === folderHash) ||
        (botHash && normalizeString(entry?.bot_identity_hash) === botHash)
    ) || null
  );
}

export function classifyLegacyTelegramOwnerAmbiguity(eligibleRecords) {
  if (!Array.isArray(eligibleRecords)) {
    throw new Error("Telegram legacy owner candidates must be an array");
  }
  const folderGroups = new Map();
  const botGroups = new Map();
  for (const entry of eligibleRecords) {
    const sessionId = normalizeString(entry?.session_id);
    const canonicalFolder = normalizeString(entry?.canonical_agent_folder);
    const botHash = normalizeString(entry?.bot_identity_hash);
    if (!sessionId || (!canonicalFolder && !botHash)) continue;
    if (canonicalFolder) {
      const folderSessions = folderGroups.get(canonicalFolder) || [];
      folderSessions.push(sessionId);
      folderGroups.set(canonicalFolder, folderSessions);
    }
    if (botHash) {
      const botSessions = botGroups.get(botHash) || [];
      botSessions.push(sessionId);
      botGroups.set(botHash, botSessions);
    }
  }
  const ambiguous = new Map();
  for (const sessionIds of folderGroups.values()) {
    if (sessionIds.length < 2) continue;
    for (const sessionId of sessionIds) {
      ambiguous.set(sessionId, "legacy_agent_folder_owner_ambiguous");
    }
  }
  for (const sessionIds of botGroups.values()) {
    if (sessionIds.length < 2) continue;
    for (const sessionId of sessionIds) {
      if (!ambiguous.has(sessionId)) {
        ambiguous.set(sessionId, "legacy_bot_identity_owner_ambiguous");
      }
    }
  }
  return ambiguous;
}

export async function restorePersistedTelegramSession({
  session,
  reason,
  ownedBeforeRestart = false,
  resolveConfig,
  buildConfig,
  refreshSession,
}) {
  if (!session?.id || !normalizeString(session?.cwd)) {
    const result = {
      status: "telegram_restore_config_resolution_failed",
      reason: "session_folder_required",
      listening: false,
      owned_before_restart: ownedBeforeRestart === true,
      token_redacted: true,
      allowed_users_redacted: true,
    };
    if (session) session.telegramRestore = result;
    return result;
  }
  if (
    typeof resolveConfig !== "function" ||
    typeof buildConfig !== "function" ||
    typeof refreshSession !== "function"
  ) {
    throw new Error("Telegram persisted restore dependencies are required");
  }
  try {
    const resolved = resolveConfig(session.cwd);
    session.telegramConfig = buildConfig(resolved.layers);
  } catch (err) {
    const result = {
      status: "telegram_restore_config_resolution_failed",
      reason:
        normalizeString(err?.code) ||
        "telegram_restore_config_resolution_failed",
      listening: false,
      owned_before_restart: ownedBeforeRestart === true,
      token_redacted: true,
      allowed_users_redacted: true,
    };
    session.telegramRestore = result;
    return result;
  }
  const refresh = await refreshSession(session, reason);
  const listening = refresh?.listening === true;
  const disabled = refresh?.disabled === true;
  const result = {
    status: listening
      ? "telegram_listener_restored"
      : disabled
      ? "telegram_listener_restore_disabled"
      : refresh?.status === "telegram_listener_not_started" &&
        ownedBeforeRestart === true
      ? "telegram_runtime_override_expired_at_restart"
      : normalizeString(refresh?.status) || "telegram_listener_restore_failed",
    reason: normalizeString(refresh?.reason),
    listening,
    disabled,
    disabled_reason: normalizeString(refresh?.reason),
    owner_session_id: normalizeString(refresh?.owner_session_id),
    owner_kind: normalizeString(refresh?.owner_kind),
    owned_before_restart: ownedBeforeRestart === true,
    persisted_config_reloaded: true,
    runtime_only_values_persisted: false,
    token_redacted: true,
    allowed_users_redacted: true,
  };
  session.telegramRestore = result;
  return result;
}

export function prepareHostRestartRestoreState({
  configDir,
  stackName,
  trigger,
  runtimeSnapshot,
  operationLogPath = null,
  clock = () => new Date(),
}) {
  const normalizedStackName = normalizeString(stackName);
  if (!normalizedStackName) {
    throw new Error("stackName is required for Host restart restore prepare");
  }
  const normalizedTrigger = normalizeString(trigger) || "host_restart";
  const createdAt = nowIso(clock);
  const transaction = {
    schema: HOST_RESTART_RESTORE_STATE_SCHEMA,
    version: HOST_RESTART_RESTORE_STATE_VERSION,
    state: "prepared",
    restart_id: randomUUID(),
    trigger: normalizedTrigger,
    stack_name: normalizedStackName,
    host_config_dir: normalizeString(configDir),
    storage_owner: HOST_RESTART_RESTORE_STORAGE_OWNER,
    prompt_replay_policy: HOST_RESTART_RESTORE_NO_PROMPT_REPLAY_POLICY,
    dashboard_auth_policy: HOST_RESTART_RESTORE_DASHBOARD_AUTH_POLICY,
    loop_restore_policy: HOST_RESTART_RESTORE_LOOP_POLICY,
    created_at: createdAt,
    consumed_at: null,
    runtime_snapshot: redactRestartSnapshotValue(runtimeSnapshot || {}),
    operation_log: {
      path: normalizeString(operationLogPath),
      created_at: createdAt,
      message:
        "Prepared planned Host restart restore transaction; prompts and terminal commands will not be replayed.",
    },
  };
  writeJsonFileAtomic(getHostRestartRestoreStatePath(configDir), transaction);
  return transaction;
}

export function consumeHostRestartRestoreState({
  configDir,
  stackName,
  restoreResult = null,
  clock = () => new Date(),
}) {
  const transaction = readHostRestartRestoreState({ configDir });
  const validation = validateConsumableHostRestartRestoreState({
    transaction,
    stackName,
  });
  if (!validation.valid) {
    return { status: validation.status, transaction: validation.transaction };
  }
  const consumedAt = nowIso(clock);
  const consumed = {
    ...transaction,
    state: "consumed",
    consumed_at: consumedAt,
    restore_result: redactRestartSnapshotValue(restoreResult || {}),
  };
  writeJsonFileAtomic(getHostRestartRestoreStatePath(configDir), consumed);
  return { status: "consumed", transaction: consumed };
}

// P450: the single automatic re-attach is recorded on the consumed snapshot it
// used. A recorded re-attach is never run again for the same restart.
export function recordHostRestartReattach({ configDir, restartId, reattach }) {
  const transaction = readHostRestartRestoreState({ configDir });
  if (!transaction || transaction.restart_id !== restartId || transaction.state !== "consumed") {
    throw new Error("The consumed Session snapshot for this restart is unavailable.");
  }
  const next = { ...transaction, reattach: redactRestartSnapshotValue(reattach) };
  writeJsonFileAtomic(getHostRestartRestoreStatePath(configDir), next);
  return next;
}

// Close only this operation's still-prepared snapshot before its roster lock
// is released. Consumed bytes remain evidence; a newer snapshot is never touched.
export function retireHostRestartRestoreState({ configDir, restartId }) {
  if (!restartId) return;
  const transaction = readHostRestartRestoreState({ configDir });
  if (!transaction || transaction.restart_id !== restartId || transaction.state !== "prepared") return;
  writeJsonFileAtomic(getHostRestartRestoreStatePath(configDir), {
    ...transaction, state: "retired", replay_retired_at: new Date().toISOString(),
  });
}
