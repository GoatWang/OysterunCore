import { join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { continuityReceiptPath, readContinuity } from "./lifecycle-continuity.mjs";
import { validateContinuityResources, digestContinuityPackage } from "./lifecycle-continuity-assets.mjs";
import { readUpdateOperationState } from "./update-reminder-state.mjs";
import { verifyPersistedNodeNpmRuntimeIdentityAuthoritatively } from "./node-npm-runtime-identity.mjs";

// A package exchange moves the still-running source's cwd. Only the exact
// original Host retained by this forward restart can use that alternate path.
export function assertRetainedSourceHolder(runtime, holder, authority) {
  const { receipt, resources, identity, expectedCwd, sourceDigest } = authority;
  const { pid, command, cwd, configDir, activePackage, stackName } = holder;
  const baseline = receipt.baseline.host;
  const same = (a, b) => typeof a === "string" && typeof b === "string" && resolve(a) === resolve(b);
  const checks = {
    forward_update: () => receipt.transaction_kind !== "restart_only" && receipt.state === "PACKAGE_SWITCHED" && receipt.restart_attempted === true,
    original_pid: () => Number(pid) === baseline.pid && Number(pid) === runtime.pid,
    config: () => same(baseline.config_dir, configDir) && same(runtime.config_dir, configDir),
    stack: () => baseline.stack === stackName && (runtime.stack_name ?? "production") === stackName,
    port: () => runtime.port === baseline.port,
    active_package: () => same(baseline.package_root, activePackage) && same(runtime.repo_root, activePackage) && same(runtime.host_dir, join(activePackage, "host-service")),
    retained_cwd: () => expectedCwd === join(resources.previous_package_root, "host-service") && realpathSync(cwd) === expectedCwd && realpathSync(expectedCwd) === expectedCwd,
    source_version: () => runtime.package_version === receipt.source.version,
    node_version: () => runtime.node_version === identity.node_version,
    node_identity: () => identity.toolchain_identity_digest === receipt.source.runtime_identity_digest && runtime.node_npm_identity_digest === receipt.source.runtime_identity_digest,
    source_tree: () => sourceDigest === receipt.source.package_tree_sha256,
    command: () => command === `${identity.node_path} server.mjs` || command.startsWith(`${identity.node_path} server.mjs `),
  };
  let failed;
  for (const [name, check] of Object.entries(checks)) {
    let passed = false;
    try { passed = check(); } catch { /* Report only this bounded dimension. */ }
    if (!passed) { failed = name; break; }
  }
  if (failed) {
    const error = new Error(`Database holder is not the receipt-bound retained source Host (${failed}); preserve it and its recovery assets.`);
    error.code = `p262_retained_source_${failed}`;
    throw error;
  }
}

export function assertReceiptBoundSourceHolder(runtime, holder, { operationId, receiptPath, expectedCwd }, {
  readOperation = readUpdateOperationState, readReceipt = readContinuity,
  verifyIdentity = verifyPersistedNodeNpmRuntimeIdentityAuthoritatively,
} = {}) {
  const { configDir, activePackage } = holder;
  const operation = readOperation({ configDir });
  if (!operationId || operation.operation_id !== operationId ||
      receiptPath !== continuityReceiptPath(configDir, operationId) || operation.continuity_path !== receiptPath) {
    throw new Error("Retained source holder has no exact lifecycle operation authority.");
  }
  const receipt = readReceipt(receiptPath, operationId);
  const resources = validateContinuityResources(receipt, configDir, activePackage);
  const identity = verifyIdentity({ configDir });
  assertRetainedSourceHolder(runtime, holder, { receipt, resources, identity, expectedCwd,
    sourceDigest: digestContinuityPackage(resources.previous_package_root) });
}
