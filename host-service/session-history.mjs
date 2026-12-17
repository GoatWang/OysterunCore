import { writeAtomicJsonFile, writeAtomicTextFile } from "./atomic-file.mjs";
import { hostStoragePath } from "./storage-layout.mjs";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  renameSync,
  rmSync,
  statSync,
} from "fs";
import { join, resolve as resolvePath } from "path";
import { homedir } from "os";
import { canonicalSessionTags, normalizeSessionTags } from "./session-tags.mjs";

const CONFIG_DIR =
  process.env.OYSTERUN_CONFIG_DIR || join(homedir(), ".oysterun");
function resolveSessionHistoryPath() { return hostStoragePath(CONFIG_DIR, "session-history.json"); }
// P817: Decouple sidebar Stopped Sessions display cap (100) from Host history
// retention (30 newest stopped Sessions per folder, 1,000 Host-wide total cap).
export const MAX_SIDEBAR_SESSION_HISTORY = 100;
export const MAX_SESSION_HISTORY_PER_FOLDER = 30;
export const MAX_SESSION_HISTORY_TOTAL = 1000;
const MAX_SESSION_HISTORY = MAX_SIDEBAR_SESSION_HISTORY;
const SESSION_HISTORY_KEYS = [
  "session_id",
  "session_name",
  "parent_session_id",
  "tags",
  "agent_id",
  "agent_folder",
  "runtime",
  "model",
  "reasoning_effort",
  "reasoning_effort_source",
  "permission_mode",
  "approval_policy",
  "sandbox_mode",
  // P645: retired OpenCode Background subagents value: an old saved value is
  // carried through unchanged and never used.
  "background_subagents",
  "provider_applied_config",
  "provider_resume_id",
  "provider_thread_id",
  "provider_transport",
  "resume_identity_kind",
  "fixture_resume_generation",
  "created_at",
  "last_active_at",
  "restore_failed_reason",
  "restore_failed_at",
  // P591: Linux confirmed the out-of-memory kill behind restore_failed_reason.
  "restore_failed_oom_confirmed",
];

function sanitizeSessionRecord(record, { validateTags = true } = {}) {
  if (!record || typeof record !== "object") {
    throw new Error("Session history record must be an object");
  }
  const nextRecord = {};
  for (const key of SESSION_HISTORY_KEYS) {
    if (record[key] !== undefined) {
      nextRecord[key] =
        key === "tags" && validateTags
          ? normalizeSessionTags(record[key])
          : record[key];
    }
  }
  return nextRecord;
}

function readSessionHistoryFile() {
  if (!existsSync(resolveSessionHistoryPath())) return [];
  const raw = readFileSync(resolveSessionHistoryPath(), "utf-8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(
      `Invalid session history format: expected array in ${resolveSessionHistoryPath()}`
    );
  }
  return parsed.map((record) =>
    sanitizeSessionRecord(record, { validateTags: false })
  );
}

function writeSessionHistoryFile(records) {
  writeAtomicJsonFile(resolveSessionHistoryPath(), records.map(record => sanitizeSessionRecord(record, { validateTags: false })));
}

function sortNewestFirst(records) {
  return [...records].sort((a, b) => {
    const aTime = Date.parse(a.last_active_at || a.created_at || 0);
    const bTime = Date.parse(b.last_active_at || b.created_at || 0);
    return bTime - aTime;
  });
}

// P517: the Host registers its committed live Session ids. Their rows are the
// backing store of live tags and of the History entry after stop, so the
// retention window never evicts them however long they stay idle.
let retainedSessionIdsProvider = () => [];

export function setRetainedSessionIdsProvider(provider) {
  if (typeof provider !== "function") {
    throw new Error("setRetainedSessionIdsProvider requires a function");
  }
  retainedSessionIdsProvider = provider;
}

function resolveFolderRetentionKey(agentFolder, cache) {
  if (!agentFolder || typeof agentFolder !== "string") return "";
  const trimmed = agentFolder.trim();
  if (!trimmed) return "";
  if (cache.has(trimmed)) return cache.get(trimmed);
  let resolved;
  try {
    resolved = realpathSync(trimmed);
  } catch (err) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(err?.code)) {
      resolved = resolvePath(trimmed);
    } else {
      throw err;
    }
  }
  cache.set(trimmed, resolved);
  return resolved;
}

export function pruneHistory(records = readSessionHistoryFile()) {
  const retainedIds = new Set(retainedSessionIdsProvider());
  const sorted = sortNewestFirst(records);
  const retainedCount = sorted.filter((record) =>
    retainedIds.has(record.session_id)
  ).length;
  let totalStoppedSlots = Math.max(0, MAX_SESSION_HISTORY_TOTAL - retainedCount);
  const folderCache = new Map();
  const perFolderCounts = new Map();
  const pruned = sorted.filter((record) => {
    if (retainedIds.has(record.session_id)) return true;
    const folderKey = resolveFolderRetentionKey(record.agent_folder, folderCache);
    const folderCount = perFolderCounts.get(folderKey) || 0;
    if (folderCount >= MAX_SESSION_HISTORY_PER_FOLDER) return false;
    if (totalStoppedSlots <= 0) return false;
    perFolderCounts.set(folderKey, folderCount + 1);
    totalStoppedSlots -= 1;
    return true;
  });
  writeSessionHistoryFile(pruned);
  return pruned;
}

export function getSessionHistory() {
  return sortNewestFirst(readSessionHistoryFile()).map((record) => {
    try {
      return { ...record, tags: canonicalSessionTags(record) };
    } catch (err) {
      return {
        ...record,
        tags: [],
        session_tags_error: {
          code: err.code || "invalid_session_tags",
          message: err.message || String(err),
        },
      };
    }
  });
}

export function saveSessionRecord(record) {
  if (!record || typeof record !== "object") {
    throw new Error("saveSessionRecord requires a record object");
  }
  if (!record.session_id) {
    throw new Error("saveSessionRecord requires record.session_id");
  }
  if (!record.session_name) {
    throw new Error("saveSessionRecord requires record.session_name");
  }
  if (!record.agent_id) {
    throw new Error("saveSessionRecord requires record.agent_id");
  }
  if (!record.agent_folder) {
    throw new Error("saveSessionRecord requires record.agent_folder");
  }

  const records = readSessionHistoryFile();
  const nowIso = new Date().toISOString();
  const nextRecord = sanitizeSessionRecord({
    ...record,
    created_at: record.created_at || nowIso,
    last_active_at: record.last_active_at || nowIso,
  });

  const existingIndex = records.findIndex(
    (entry) => entry.session_id === record.session_id
  );
  if (existingIndex >= 0) {
    records[existingIndex] = sanitizeSessionRecord({
      ...records[existingIndex],
      ...nextRecord,
    });
  } else {
    records.push(nextRecord);
  }

  return pruneHistory(records);
}

export function updateSessionRecord(sessionId, updates) {
  if (!sessionId) {
    throw new Error("updateSessionRecord requires sessionId");
  }
  if (!updates || typeof updates !== "object") {
    throw new Error("updateSessionRecord requires updates object");
  }

  const records = readSessionHistoryFile();
  const existingIndex = records.findIndex(
    (entry) => entry.session_id === sessionId
  );
  if (existingIndex < 0) {
    throw new Error(`Session history record not found: ${sessionId}`);
  }

  records[existingIndex] = sanitizeSessionRecord(
    {
      ...records[existingIndex],
      ...updates,
    },
    { validateTags: Object.prototype.hasOwnProperty.call(updates, "tags") }
  );

  return pruneHistory(records);
}

// P517: a live Session whose row is missing (for example evicted before P517)
// gets its complete row rebuilt from live data in the same single write.
export function upsertSessionRecord(sessionId, updates, buildRecord) {
  if (typeof buildRecord !== "function") {
    throw new Error("upsertSessionRecord requires buildRecord");
  }
  const exists = readSessionHistoryFile().some(
    (entry) => entry.session_id === sessionId
  );
  if (exists) return updateSessionRecord(sessionId, updates);
  const record = { ...buildRecord(), ...updates };
  if (record.session_id !== sessionId) {
    throw new Error(`upsertSessionRecord record mismatch: ${sessionId}`);
  }
  return saveSessionRecord(record);
}

export function deleteSessionRecord(sessionId) {
  if (!sessionId) {
    throw new Error("deleteSessionRecord requires sessionId");
  }
  const records = readSessionHistoryFile();
  const nextRecords = records.filter((entry) => entry.session_id !== sessionId);
  writeSessionHistoryFile(nextRecords);
  return sortNewestFirst(nextRecords);
}

export function getSessionHistoryPath() {
  return resolveSessionHistoryPath();
}

// Capture raw bytes so rollback preserves missing tags and legacy records exactly.
export function captureSessionTagsHistoryRollback({
  write = writeFileSync,
  replace = renameSync,
} = {}) {
  const existed = existsSync(resolveSessionHistoryPath());
  const before = existed ? readFileSync(resolveSessionHistoryPath()) : null;
  const mode = existed ? statSync(resolveSessionHistoryPath()).mode & 0o600 : 0o600;
  return () => {
    if (!existed) {
      if (existsSync(resolveSessionHistoryPath())) rmSync(resolveSessionHistoryPath());
      return;
    }
    writeAtomicTextFile(resolveSessionHistoryPath(), before, "utf8", {
      replace, mode, ...(write === writeFileSync ? {} : {write}),
    });
  };
}
