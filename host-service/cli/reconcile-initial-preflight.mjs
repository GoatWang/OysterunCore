#!/usr/bin/env node
// Offline compatibility entry for Hosts predating initial-preflight terminalization.
// The service must be stopped; this never owns a restore, install, or snapshot.
import { readHostRuntimeMetadata } from "../host-runtime-diagnostics.mjs";
import { processDefinitelyAbsent, reconcileFailedInitialPreflight } from "../initial-preflight-recovery.mjs";
import { isUpdateOperationBlocking } from "../update-reminder-state.mjs";
const args = process.argv.slice(2);
if (args.length !== 4 || args[0] !== "--config-dir" || args[2] !== "--operation-id") {
  throw new Error("Required: --config-dir <exact stopped Host config> --operation-id <exact failed attempt>");
}
const configDir = args[1];
const runtime = readHostRuntimeMetadata(configDir);
if (!runtime || !processDefinitelyAbsent(runtime.pid)) {
  throw new Error("Offline reconciliation requires affirmative stopped Host process evidence.");
}
const operation = reconcileFailedInitialPreflight({ configDir, currentVersion: runtime.package_version, expectedOperationId: args[3] });
if (isUpdateOperationBlocking(operation) || operation.status !== "update_check_failed" ||
    operation.reconciliation_outcome !== "abandoned_initial_preflight_failed") throw new Error("Retained operation is not a proven abandoned initial-preflight failure.");
console.log(JSON.stringify({ operation_id: operation.operation_id, status: operation.status, reconciliation_outcome: operation.reconciliation_outcome }));
