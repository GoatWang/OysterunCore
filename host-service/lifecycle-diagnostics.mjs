import { hostStoragePath, hostStorageArea, resolveHostStorage } from "./storage-layout.mjs";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  lstatSync,
  unlinkSync,
  openSync, readSync, closeSync, readFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

export const LIFECYCLE_DIAGNOSTIC_SCHEMA_VERSION = 1;
export const LIFECYCLE_DIAGNOSTIC_EVENT_LIMIT = 256;
export const LIFECYCLE_DIAGNOSTIC_GENERAL_EVENT_LIMIT = 252;
export const LIFECYCLE_DIAGNOSTIC_DEBUG_LIMIT_BYTES = 32 * 1024;

const TERMINAL_OUTCOMES = new Set(["rollback", "recovery", "cleanup"]);
const SAFE_DETAIL_KEYS = new Set([
  "message",
  "field",
  "boundary",
  "state",
  "count",
  "truncated_count",
  "diff_added",
  "diff_removed",
  "diff_changed",
]);

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function sanitizeLifecycleDiagnostic(value) {
  return String(value ?? "")
    .replace(/(["'][A-Za-z0-9_-]*(?:token|password|authorization|cookie|secret|credential|api[_-]?key)[A-Za-z0-9_-]*["']\s*:\s*["'])[^"']*(["'])/gi, "$1[redacted]$2")
    .replace(/(https?:\/\/)([^\s/@:]+):([^\s/@]+)@/gi, "$1[redacted]@")
    .replace(
      /([A-Za-z0-9_-]*(?:token|password|authorization|cookie|secret|credential|api[_-]?key)[A-Za-z0-9_-]*\s*[=:]\s*)(?:Bearer\s+)?[^\s,;]+/gi,
      "$1[redacted]"
    )
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+/gi, "$1[redacted]")
    .replace(/(?:\/Users|\/home)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._@+,:=-]+)+/g, "[local-path]")
    .replace(/(^|[\s('"`])\/(?:[A-Za-z0-9._@+,:=-]+\/)+[A-Za-z0-9._@+,:=-]+/g, "$1[local-path]");
}

function sanitizeDetail(detail) {
  if (!isPlainObject(detail)) return {};
  const result = {};
  for (const [key, value] of Object.entries(detail)) {
    if (!SAFE_DETAIL_KEYS.has(key)) continue;
    if (typeof value === "number" || typeof value === "boolean") {
      result[key] = value;
    } else if (typeof value === "string") {
      result[key] = sanitizeLifecycleDiagnostic(value).slice(0, 2048);
    }
  }
  return result;
}

function normalizeRootFailure(value) {
  if (!isPlainObject(value)) return null;
  const result = {
    stage: normalizeString(value.stage),
    check: normalizeString(value.check),
    code: normalizeString(value.code),
    safe_message: sanitizeLifecycleDiagnostic(value.safe_message).slice(0, 2048),
    observed_at: normalizeString(value.observed_at),
  };
  return Object.values(result).every(Boolean) ? result : null;
}

function normalizeTerminalOutcome(value) {
  if (!isPlainObject(value)) return null;
  const result = {
    result: normalizeString(value.result),
    code: normalizeString(value.code),
    safe_message: sanitizeLifecycleDiagnostic(value.safe_message).slice(0, 2048),
  };
  return result.result && result.code && result.safe_message ? result : null;
}

export function createLifecycleDiagnosticSummary({ attemptId } = {}) {
  const attempt = normalizeString(attemptId);
  if (!attempt) throw new Error("lifecycle diagnostic attempt identity is required");
  return {
    schema_version: LIFECYCLE_DIAGNOSTIC_SCHEMA_VERSION,
    attempt_id: attempt,
    event_count: 0,
    truncated_event_count: 0,
    root_failure: null,
    rollback_result: null,
    recovery_result: null,
    cleanup_result: null,
  };
}

export function preserveLifecycleRootFailure(summary, failure) {
  const current = isPlainObject(summary) ? summary : createLifecycleDiagnosticSummary({ attemptId: "unknown" });
  if (current.root_failure) return { ...current };
  const normalized = normalizeRootFailure(failure);
  if (!normalized) throw new Error("complete lifecycle root failure is required");
  return { ...current, root_failure: normalized };
}

export function recordLifecycleTerminalOutcome(summary, kind, outcome) {
  if (!TERMINAL_OUTCOMES.has(kind)) {
    throw new Error(`unsupported lifecycle terminal outcome: ${kind}`);
  }
  const normalized = normalizeTerminalOutcome(outcome);
  if (!normalized) throw new Error(`complete ${kind} outcome is required`);
  return { ...summary, [`${kind}_result`]: normalized };
}

function diagnosticLogPath(configDir, operationId) {
  const safeOperationId = normalizeString(operationId);
  if (!safeOperationId || !/^[A-Za-z0-9._-]+$/.test(safeOperationId)) {
    throw new Error("safe lifecycle operation identity is required");
  }
  return hostStoragePath(configDir, "operation_logs", `lifecycle-${safeOperationId}.jsonl`);
}

// The existing download gathers only the current operation's structured
// diagnostics and a receipt status projection. Never include probe credentials,
// raw subprocess output, restore snapshots or arbitrary receipt references.
export function collectLifecycleDownload(configDir, operationId) {
  if (!operationId || !/^[A-Za-z0-9._-]+$/.test(operationId)) return { events: [], receipt: null };
  const events = [];
  const path = diagnosticLogPath(configDir, operationId);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isFile() && !stat.isSymbolicLink() && stat.uid === process.getuid()) {
    const fd = openSync(path, "r");
    try {
      const size = Math.min(stat.size, 64 * 1024), body = Buffer.alloc(size);
      readSync(fd, body, 0, size, stat.size - size);
      const lines = body.toString("utf8").split("\n");
      if (stat.size > size) lines.shift();
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (row.operation_id !== operationId || row.schema_version !== LIFECYCLE_DIAGNOSTIC_SCHEMA_VERSION) continue;
          const projection = {};
          for (const key of ["timestamp", "component", "stage", "check", "result", "code", "source_version", "target_version", "observed_version"])
            if (typeof row[key] === "string") projection[key] = sanitizeLifecycleDiagnostic(row[key]).slice(0, 2048);
          if (Number.isFinite(row.elapsed_ms)) projection.elapsed_ms = row.elapsed_ms;
          events.push(projection);
        } catch { /* A truncated or invalid row is not exportable content. */ }
      }
    } finally { closeSync(fd); }
  }
  let receipt = null;
  // P454: an operation ended by the time limit keeps its receipt in the time-limit folder.
  const receiptName = `continuity-${operationId}.json`;
  const activeReceiptPath = hostStoragePath(configDir, "operation_logs", receiptName);
  const receiptPath = lstatSync(activeReceiptPath, { throwIfNoEntry: false }) ? activeReceiptPath
    : join(hostStorageArea(configDir, "lifecycle"), "timed-out", operationId, receiptName);
  const receiptStat = lstatSync(receiptPath, { throwIfNoEntry: false });
  if (receiptStat?.isFile() && !receiptStat.isSymbolicLink() && receiptStat.uid === process.getuid() && receiptStat.size <= 1024 * 1024) {
    try {
      const row = JSON.parse(readFileSync(receiptPath, "utf8"));
      if (row.operation_id === operationId)
        receipt = Object.fromEntries(["state", "transaction_kind"].filter(key => typeof row[key] === "string")
          .map(key => [key, sanitizeLifecycleDiagnostic(row[key]).slice(0, 120)]));
    } catch { /* Preserve malformed recovery evidence without exporting it. */ }
  }
  return { events: events.slice(-256), receipt };
}

export function appendLifecycleDiagnostic({
  configDir,
  operationId,
  summary,
  event,
  debugEnabled = false,
  debugOutput = null,
  now = () => new Date().toISOString(),
} = {}) {
  if (!isPlainObject(summary) || !normalizeString(summary.attempt_id)) {
    throw new Error("lifecycle diagnostic summary is required");
  }
  const critical = event?.result === "failed" || TERMINAL_OUTCOMES.has(event?.stage);
  const effectiveLimit = critical
    ? LIFECYCLE_DIAGNOSTIC_EVENT_LIMIT
    : LIFECYCLE_DIAGNOSTIC_GENERAL_EVENT_LIMIT;
  if (summary.event_count >= effectiveLimit) {
    return {
      event: null,
      summary: {
        ...summary,
        truncated_event_count: (summary.truncated_event_count || 0) + 1,
      },
    };
  }
  const required = ["component", "stage", "check", "result", "code"];
  for (const key of required) {
    if (!normalizeString(event?.[key])) {
      throw new Error(`lifecycle diagnostic event requires ${key}`);
    }
  }
  const row = {
    schema_version: LIFECYCLE_DIAGNOSTIC_SCHEMA_VERSION,
    operation_id: operationId,
    attempt_id: summary.attempt_id,
    sequence: summary.event_count + 1,
    timestamp: now(),
    component: normalizeString(event.component),
    stage: normalizeString(event.stage),
    check: normalizeString(event.check),
    result: normalizeString(event.result),
    code: normalizeString(event.code),
    elapsed_ms: Number.isFinite(event.elapsed_ms) && event.elapsed_ms >= 0
      ? Math.round(event.elapsed_ms)
      : null,
    detail: sanitizeDetail(event.detail),
    source_version: normalizeString(event.source_version),
    target_version: normalizeString(event.target_version),
    observed_version: normalizeString(event.observed_version),
    runtime_identity_digest: normalizeString(event.runtime_identity_digest),
    source_service_definition_digest: normalizeString(event.source_service_definition_digest),
    target_service_definition_digest: normalizeString(event.target_service_definition_digest),
    observed_service_definition_digest: normalizeString(event.observed_service_definition_digest),
    restart_attempted: event.restart_attempted === true,
  };
  if (debugEnabled === true && debugOutput !== null && debugOutput !== undefined) {
    const redacted = sanitizeLifecycleDiagnostic(debugOutput);
    row.debug_output_truncated = Buffer.byteLength(redacted) > LIFECYCLE_DIAGNOSTIC_DEBUG_LIMIT_BYTES;
    row.debug_output = Buffer.from(redacted)
      .subarray(0, LIFECYCLE_DIAGNOSTIC_DEBUG_LIMIT_BYTES)
      .toString("utf8");
  }
  const path = diagnosticLogPath(configDir, operationId);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  appendFileSync(path, `${JSON.stringify(row)}\n`, { encoding: "utf8", mode: 0o600 });
  return {
    event: row,
    path,
    summary: { ...summary, event_count: row.sequence },
  };
}

export function pruneLifecycleOperationLogs({
  configDir,
  protectedOperationIds = [],
  nowMs = Date.now(),
  maxAgeMs = 7 * 24 * 60 * 60 * 1000,
  maxCompletedOperations = Infinity,
  maxBytes = 50 * 1024 * 1024,
} = {}) {
  const logDir = hostStorageArea(configDir, "operations");
  if (!existsSync(logDir)) return { pruned: [], retained: 0, retained_bytes: 0 };
  const protectedIds = new Set(protectedOperationIds);
  const operationIdForName = (name) => {
    for (const id of protectedIds) {
      if (name === `lifecycle-${id}.jsonl` ||
          name.startsWith(`oysterun-update-${id}.`) ||
          name.startsWith(`oysterun-update-${id}-`) ||
          name.endsWith(`-${id}.log`)) return id;
    }
    const lifecycle = /^lifecycle-([A-Za-z0-9._-]+)\.jsonl$/.exec(name);
    if (lifecycle) return lifecycle[1];
    const update = /^oysterun-update-([A-Za-z0-9._-]+?)(?:-repair-\d+)?(?:-source-service-bundle|-preparation)?\.(?:json|log)$/.exec(name);
    if (update) return update[1];
    const recovery = /^oysterun-(?:restore_and_restart|complete_update_and_restart|repair_and_restart)-([A-Za-z0-9._-]+)\.log$/.exec(name);
    if (recovery) return recovery[1];
    const reconciliation = /^oysterun-recovery-(?:completed-restart|automatic-closeout)-([A-Za-z0-9._-]+)\.json$/.exec(name);
    if (reconciliation) return reconciliation[1];
    if (/^host-restart-restore-[A-Za-z0-9._-]+\.log$/.test(name)) return `standalone:${name}`;
    if (/^oysterun-[A-Za-z0-9._-]+\.log$/.test(name)) return `standalone:${name}`;
    return null;
  };
  const groups = new Map();
  for (const name of readdirSync(logDir)) {
    if (!/\.(?:log|jsonl)$/.test(name)) continue;
    const operationId = operationIdForName(name);
    if (!operationId) continue;
    const path = join(logDir, name);
    const stat = lstatSync(path);
    if (!stat.isFile()) continue;
    const group = groups.get(operationId) || {
      operationId, files: [], mtimeMs: 0, size: 0,
    };
    group.files.push({ name, path });
    group.mtimeMs = Math.max(group.mtimeMs, stat.mtimeMs);
    group.size += stat.size;
    groups.set(operationId, group);
  }
  const entries = [...groups.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
  let retainedCount = 0;
  let retainedGroups = 0;
  let retainedBytes = 0;
  const pruned = [];
  for (const entry of entries) {
    const protectedEntry = protectedIds.has(entry.operationId);
    const keep = protectedEntry || (
      nowMs - entry.mtimeMs <= maxAgeMs &&
      retainedCount < maxCompletedOperations &&
      retainedBytes + entry.size <= maxBytes
    );
    if (keep) {
      retainedGroups += 1;
      if (!protectedEntry) retainedCount += 1;
      retainedBytes += entry.size;
    } else {
      for (const file of entry.files) {
        unlinkSync(file.path);
        pruned.push(basename(file.path));
      }
    }
  }
  return {
    pruned,
    retained: retainedGroups,
    retained_completed: retainedCount,
    retained_bytes: retainedBytes,
  };
}
