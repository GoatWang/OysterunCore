import { lstatSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
  hostStorageArea,
  hostStoragePath,
  hostStackSiblingRoot,
  resolveHostStorage,
} from "./storage-layout.mjs";

export const HOST_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const HOST_LOG_MAX_BYTES = 50 * 1024 * 1024;
// P616: the Host diagnostics an investigation reads days later (P482 records and
// the P599 render records) are kept for the full age limit, outside the budget
// above, which the always-open Host log can fill on its own. Their own cap bounds
// the disk use: each day is limited by the daily record budgets (P482 four
// budgets of 1,500 records, P599 5,000) to about 7 MB at ~450-700 bytes a record,
// so 7 days stay under 50 MB; 64 MB leaves room for the records outside the budgets.
export const HOST_DIAGNOSTICS_MAX_BYTES = 64 * 1024 * 1024;
const DURABLE_DIAGNOSTICS =
  /^diagnostics\/(?:host-runtime-diagnostics\.jsonl(?:\.[\w-]+)?|ui-responsiveness-\d{4}-\d{2}-\d{2}\.jsonl)$/;
// The service action record is small and is what a later investigation reads,
// so only its age removes it; it neither counts toward nor yields to the budget.
const AGE_ONLY_LOG = /^service-control\.jsonl(?:\.[\w-]+)?$/;

// Only ordinary products of known log writers are eligible. State, receipts,
// proofs, credentials, unknown files and the facade's own bounded rotation are
// outside this manager. Lifecycle supplies current writer/evidence ownership.
function ordinaryLog(relative) {
  return (
    /^(?:oysterun-(?:host|backend)(?:-[\w-]+)?\.log(?:\.[\w-]+)?|service-control\.jsonl(?:\.[\w-]+)?)$/.test(
      relative
    ) ||
    /^operations\/(?:lifecycle-[\w.-]+\.jsonl|oysterun-[\w.-]+\.log|host-restart-restore-[\w.-]+\.log)(?:\.[\w-]+)?$/.test(
      relative
    ) ||
    /^diagnostics\/(?:provider_model_refresh|claude-acp-jsonrpc-trace|claude-acp-raw-events|apns-runtime-observability|host-runtime-diagnostics)\.jsonl(?:\.[\w-]+)?$/.test(
      relative
    ) ||
    DURABLE_DIAGNOSTICS.test(relative)
  );
}

// Ownership is derived from the current operation and retained continuity
// receipts. Unknown/malformed ownership stops retention, never recovery.
export function retainCurrentHostLogs(
  root,
  {
    inspectOpen = (directory) => {
      const result = spawnSync(
        process.platform === "darwin" ? "/usr/sbin/lsof" : "/usr/bin/lsof",
        ["-Fn", "+D", directory],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
      );
      if (
        result.error ||
        ![0, 1].includes(result.status) ||
        result.stderr.trim()
      )
        throw new Error("Cannot prove active log writers");
      return result.stdout
        .split("\n")
        .filter((line) => line.startsWith("n"))
        .map((line) => line.slice(1));
    },
    now = Date.now(),
  } = {}
) {
  if (resolveHostStorage(root).version !== 2)
    return { removed: 0, legacy: true };
  const protectedIds = new Set(),
    evidencePaths = [];
  const operationPath = hostStoragePath(root, "update-operation-state.json");
  if (lstatSync(operationPath, { throwIfNoEntry: false })) {
    const operation = JSON.parse(readFileSync(operationPath, "utf8"));
    if (operation.operation_id) protectedIds.add(operation.operation_id);
    if (operation.operation_log_path)
      evidencePaths.push(operation.operation_log_path);
  }
  const receipts = hostStorageArea(root, "lifecycle");
  if (lstatSync(receipts, { throwIfNoEntry: false }))
    for (const name of readdirSync(receipts)) {
      if (!/^continuity-[\w.-]+\.json$/.test(name)) continue;
      const receipt = JSON.parse(readFileSync(join(receipts, name), "utf8"));
      if (!receipt.operation_id)
        throw new Error("Unknown retained log ownership");
      protectedIds.add(receipt.operation_id);
      for (const file of Object.values(receipt.retained_files || {}))
        if (file.path) evidencePaths.push(file.path);
    }
  const sibling = hostStackSiblingRoot(root);
  const roots = new Set([
    join(root, "logs"),
    ...(sibling ? [join(sibling, "logs")] : []),
  ]);
  const results = [];
  for (const directory of roots) {
    if (!lstatSync(directory, { throwIfNoEntry: false })) continue;
    const activePaths = inspectOpen(directory),
      pendingOperationPaths = [];
    const operationLogs = join(directory, "operations");
    if (lstatSync(operationLogs, { throwIfNoEntry: false }))
      for (const name of readdirSync(operationLogs))
        if (
          [...protectedIds].some(
            (id) =>
              name === `lifecycle-${id}.jsonl` ||
              name.includes(`-${id}.`) ||
              name.includes(`-${id}-`)
          )
        )
          pendingOperationPaths.push(join(operationLogs, name));
    results.push(
      retainHostLogs(directory, {
        activePaths,
        evidencePaths,
        pendingOperationPaths,
        now,
        remove: true,
      })
    );
  }
  return {
    removed: results.reduce((sum, result) => sum + result.removed, 0),
    roots: results,
  };
}
export function retainHostLogs(
  logRoot,
  {
    activePaths,
    evidencePaths,
    pendingOperationPaths,
    now = Date.now(),
    maxAgeMs = HOST_LOG_MAX_AGE_MS,
    maxBytes = HOST_LOG_MAX_BYTES,
    maxDiagnosticBytes = HOST_DIAGNOSTICS_MAX_BYTES,
    remove = false,
  } = {}
) {
  if (![activePaths, evidencePaths, pendingOperationPaths].every(Array.isArray))
    throw new Error(
      "Log retention requires active, pending and evidence ownership"
    );
  logRoot = resolve(logRoot);
  const protectedPaths = new Set(
    [...activePaths, ...evidencePaths, ...pendingOperationPaths].map((path) =>
      resolve(path)
    )
  );
  const logs = [];
  const visit = (directory, prefix = "") => {
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error("Log retention root must be a regular directory");
    for (const name of readdirSync(directory)) {
      const path = join(directory, name),
        relative = prefix + name,
        entry = lstatSync(path);
      if (entry.isSymbolicLink()) continue;
      if (
        entry.isDirectory() &&
        ["operations", "diagnostics"].includes(relative)
      )
        visit(path, relative + "/");
      else if (entry.isFile() && ordinaryLog(relative))
        logs.push({
          path,
          relative,
          size: entry.size,
          mtimeMs: entry.mtimeMs,
          ino: entry.ino,
          ageOnly: AGE_ONLY_LOG.test(relative),
          diagnostics: DURABLE_DIAGNOSTICS.test(relative),
          protected: protectedPaths.has(path),
        });
    }
  };
  visit(logRoot);
  logs.sort(
    (a, b) => a.mtimeMs - b.mtimeMs || a.relative.localeCompare(b.relative)
  );
  const shared = (file) => !file.ageOnly && !file.diagnostics;
  let bytes = logs.reduce((sum, file) => sum + (shared(file) ? file.size : 0), 0);
  let diagnosticBytes = logs.reduce((sum, file) => sum + (file.diagnostics ? file.size : 0), 0);
  const selected = [];
  for (const file of logs) {
    const withinAge = now - file.mtimeMs <= maxAgeMs;
    const withinBudget = file.ageOnly
      ? true
      : file.diagnostics
        ? diagnosticBytes <= maxDiagnosticBytes
        : bytes <= maxBytes;
    if (file.protected || (withinAge && withinBudget)) continue;
    selected.push(file);
    if (shared(file)) bytes -= file.size;
    if (file.diagnostics) diagnosticBytes -= file.size;
  }
  if (remove)
    for (const file of selected) {
      const current = lstatSync(file.path);
      if (
        !current.isFile() ||
        current.isSymbolicLink() ||
        current.ino !== file.ino ||
        current.size !== file.size ||
        current.mtimeMs !== file.mtimeMs
      )
        throw new Error("Log changed after retention planning");
      unlinkSync(file.path);
    }
  return {
    removed: remove ? selected.length : 0,
    candidates: selected.map((file) => ({
      path: file.relative,
      bytes: file.size,
    })),
    retainedBytes: bytes,
    overBudget: bytes > maxBytes,
    retainedDiagnosticBytes: diagnosticBytes,
    protectedCount: logs.filter((file) => file.protected).length,
  };
}
