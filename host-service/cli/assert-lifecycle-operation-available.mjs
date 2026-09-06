#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isUpdateOperationBlocking,
  isUpdateOperationRunning,
  readUpdateOperationState,
} from "../update-reminder-state.mjs";

function resolvePsPath() {
  return ["/bin/ps", "/usr/bin/ps"].find((path) => existsSync(path)) || null;
}

export function collectLifecycleAncestorPids({
  startPid = process.ppid,
  spawnSyncFn = spawnSync,
  maxDepth = 64,
} = {}) {
  const psPath = resolvePsPath();
  if (!psPath || !Number.isInteger(startPid) || startPid <= 0) return [];
  const ancestors = [];
  const seen = new Set();
  let currentPid = startPid;
  while (
    Number.isInteger(currentPid) &&
    currentPid > 0 &&
    !seen.has(currentPid) &&
    ancestors.length < maxDepth
  ) {
    seen.add(currentPid);
    ancestors.push(currentPid);
    const result = spawnSyncFn(
      psPath,
      ["-o", "ppid=", "-p", String(currentPid)],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    );
    const value = String(result.stdout || "").trim();
    if (result.status !== 0 || !/^\d+$/.test(value)) break;
    currentPid = Number(value);
  }
  return ancestors;
}

function parseArgs(argv) {
  const args = { configDir: null, allowOperationId: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--config-dir") {
      args.configDir = argv[++index] || null;
    } else if (arg === "--allow-operation-id") {
      args.allowOperationId = argv[++index] || null;
    } else {
      throw new Error(`unknown lifecycle conflict argument: ${arg}`);
    }
  }
  if (!args.configDir) throw new Error("--config-dir is required");
  return args;
}

export function assertLifecycleOperationAvailable({
  configDir,
  allowOperationId = null,
  ancestorPids = [],
} = {}) {
  const operation = readUpdateOperationState({ configDir });
  if (!isUpdateOperationBlocking(operation)) {
    return { available: true, operation_id: operation.operation_id || null };
  }
  const authorizedOwnerPids = [
    operation.runner_pid,
    operation.lifecycle_owner_pid,
  ].filter((pid) => Number.isInteger(pid) && pid > 0);
  if (
    allowOperationId &&
    operation.operation_id === allowOperationId &&
    isUpdateOperationRunning(operation) &&
    authorizedOwnerPids.some((pid) => ancestorPids.includes(pid))
  ) {
    return { available: true, operation_id: operation.operation_id };
  }
  const error = new Error(
    operation.status === "update_recovery_required" ||
      operation.status === "restart_recovery_required"
      ? "The previous Oysterun lifecycle transaction needs recovery before another update or Host restart."
      : "An Oysterun update or Host restart transaction is already active."
  );
  error.code =
    operation.status === "update_recovery_required" ||
    operation.status === "restart_recovery_required"
      ? "oysterun_lifecycle_recovery_required"
      : "oysterun_lifecycle_in_progress";
  throw error;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  assertLifecycleOperationAvailable({
    configDir: args.configDir,
    allowOperationId: args.allowOperationId,
    ancestorPids: collectLifecycleAncestorPids(),
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`[oysterun-lifecycle] ${error.message}\n`);
    process.exitCode = 1;
  }
}
