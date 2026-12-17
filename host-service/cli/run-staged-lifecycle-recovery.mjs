#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildHostLifecycleRecoveryPlan } from "../host-lifecycle-recovery.mjs";
import { readContinuity, continuityReceiptPath } from "../lifecycle-continuity.mjs";
import { assessContinuityRestoreAvailability } from "../lifecycle-continuity-assets.mjs";
import {
  verifyPersistedNodeNpmRuntimeIdentityAuthoritatively,
} from "../node-npm-runtime-identity.mjs";
import {
  readUpdateOperationState,
} from "../update-reminder-state.mjs";
import { runHostLifecycleTransaction } from "../../tool_scripts/oysterun_update_restart_runner.mjs";
import { recordedLifecycleProcessState } from "../host-process-identity.mjs";

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// P652: the recorded runner counts only while that same process runs; a reused PID does not.
function recordedRunnerIsAlive(operation) {
  return recordedLifecycleProcessState(operation, "runner") === "running";
}

function parseJsonObject(path, label) {
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must contain a JSON object`);
  }
  return value;
}

export async function runStagedLifecycleRecovery({
  configDir = process.env.OYSTERUN_CONFIG_DIR,
  stack = process.env.OYSTERUN_RELEASE_STACK || "production",
  port = process.env.OYSTERUN_PORT || null,
  readOperation = readUpdateOperationState,
  readReceipt = readContinuity,
  buildRecoveryPlan = buildHostLifecycleRecoveryPlan,
  verifyIdentity = verifyPersistedNodeNpmRuntimeIdentityAuthoritatively,
  readPreparation = parseJsonObject,
  runnerIsAlive = recordedRunnerIsAlive,
  runTransaction = runHostLifecycleTransaction,
  assessRestore = assessContinuityRestoreAvailability,
} = {}) {
  const exactConfigDir = normalizeString(configDir);
  if (!exactConfigDir || resolve(exactConfigDir) !== exactConfigDir) {
    throw new Error("OYSTERUN_CONFIG_DIR must be an absolute path");
  }
  const operation = readOperation({ configDir: exactConfigDir });
  const expectedContinuityPath = continuityReceiptPath(
    exactConfigDir,
    operation.operation_id
  );
  if (
    !operation.operation_id ||
    operation.continuity_path !== expectedContinuityPath
  ) {
    throw new Error("retained lifecycle operation has no exact continuity binding");
  }
  const receipt = readReceipt(
    operation.continuity_path,
    operation.operation_id
  );
  const runnerAlive = runnerIsAlive(operation);
  const recoveryPlan = buildRecoveryPlan({
    operation,
    continuityReceipt: receipt,
    runnerAlive,
    restoreAvailability: assessRestore({
      receipt,
      configDir: exactConfigDir,
      activePackageRoot: receipt.resources?.active_package_root || receipt.baseline?.host?.package_root,
    }),
  });
  if (
    recoveryPlan?.blocking !== true ||
    recoveryPlan?.user_action?.kind !== "restore_and_restart" ||
    operation.running === true ||
    runnerAlive
  ) {
    throw new Error(
      "retained lifecycle operation is not eligible for staged restore"
    );
  }
  const baseline = receipt.baseline?.host || {};
  const resources = receipt.resources || {};
  const exactPort = Number(port || baseline.port);
  if (
    receipt.transaction_kind === "restart_only" ||
    resolve(baseline.config_dir || "") !== exactConfigDir ||
    baseline.stack !== stack ||
    !Number.isInteger(exactPort) ||
    exactPort !== baseline.port ||
    resolve(resources.active_package_root || "") !==
      resolve(baseline.package_root || "") ||
    operation.result_path !== resources.result_path
  ) {
    throw new Error("staged recovery geometry differs from the retained Host");
  }
  const preparation = readPreparation(
    operation.result_path,
    "retained update preparation receipt"
  );
  if (
    preparation.operation_id !== operation.operation_id ||
    resolve(preparation.active_package_root || "") !==
      resolve(resources.active_package_root)
  ) {
    throw new Error("retained preparation receipt differs from the operation");
  }
  const identity = verifyIdentity({
    configDir: exactConfigDir,
  });
  if (
    identity.toolchain_identity_digest !== receipt.source?.runtime_identity_digest
  ) {
    throw new Error("retained recovery Node/npm identity changed");
  }
  const result = await runTransaction({
    transaction_kind: receipt.transaction_kind,
    operation_id: operation.operation_id,
    active_package_root: resources.active_package_root,
    config_dir: exactConfigDir,
    node_bin: identity.node_path,
    npm_cli: identity.npm_cli_path,
    identity_digest: identity.toolchain_identity_digest,
    stack,
    health_url: `http://127.0.0.1:${exactPort}/health`,
    result_path: operation.result_path,
    restart_id: receipt.restart_id,
    login_gate_id: operation.login_gate_id || null,
    continuity_path: operation.continuity_path,
    restore_before_restart: "1",
  });
  return result;
}

async function main() {
  const result = await runStagedLifecycleRecovery();
  process.stdout.write(
    `${JSON.stringify({
      status: result?.status || "recovered",
      operation_id: result?.operation_id || null,
      operation_cleanup_completed:
        result?.operation_cleanup_completed === true,
      secret_fields_redacted: true,
    }, null, 2)}\n`
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  main().catch((error) => {
    process.stderr.write(`[oysterun-recovery] ${error.message}\n`);
    process.exitCode = 1;
  });
}
