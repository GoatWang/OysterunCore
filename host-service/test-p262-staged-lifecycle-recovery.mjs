// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { continuityReceiptPath } from "./lifecycle-continuity.mjs";
import { runStagedLifecycleRecovery } from "./cli/run-staged-lifecycle-recovery.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p262-staged-recovery-"));
  const configDir = join(root, "config");
  const activePackageRoot = join(root, "npm", "lib", "node_modules", "oysterun");
  const resultPath = join(configDir, "operation-result.json");
  const operationId = "p262-staged-recovery";
  const continuityPath = continuityReceiptPath(configDir, operationId);
  const operation = {
    operation_id: operationId,
    transaction_kind: "update_beta_and_restart",
    status: "update_recovery_required",
    running: false,
    runner_pid: null,
    continuity_path: continuityPath,
    result_path: resultPath,
  };
  const receipt = {
    operation_id: operationId,
    transaction_kind: "update_beta_and_restart",
    state: "RECOVERY_REQUIRED",
    restart_id: "p262-restart-id",
    baseline: {
      host: {
        config_dir: configDir,
        stack: "production",
        port: 49262,
        package_root: activePackageRoot,
      },
    },
    source: { runtime_identity_digest: "p262-runtime-digest" },
    resources: { active_package_root: activePackageRoot, result_path: resultPath },
  };
  const identity = {
    node_path: "/runtime/node",
    npm_cli_path: "/runtime/npm-cli.js",
    toolchain_identity_digest: "p262-runtime-digest",
  };
  const calls = [];
  const options = {
    configDir,
    stack: "production",
    port: "49262",
    readOperation: () => operation,
    readReceipt: () => receipt,
    buildRecoveryPlan: () => ({
      blocking: true,
      user_action: { kind: "restore_and_restart" },
    }),
    verifyIdentity: () => identity,
    readPreparation: () => ({
      operation_id: operationId,
      active_package_root: activePackageRoot,
    }),
    runnerIsAlive: () => false,
    runTransaction: async (args) => {
      calls.push(args);
      return { status: "rolled_back", operation_id: operationId };
    },
  };
  return { root, operation, receipt, identity, options, calls };
}

test("P262 staged driver continues only the exact retained restore operation", async () => {
  const f = fixture();
  try {
    const result = await runStagedLifecycleRecovery(f.options);
    assert.equal(result.status, "rolled_back");
    assert.equal(f.calls.length, 1);
    assert.deepEqual(
      {
        transaction_kind: f.calls[0].transaction_kind,
        operation_id: f.calls[0].operation_id,
        active_package_root: f.calls[0].active_package_root,
        config_dir: f.calls[0].config_dir,
        identity_digest: f.calls[0].identity_digest,
        stack: f.calls[0].stack,
        health_url: f.calls[0].health_url,
        result_path: f.calls[0].result_path,
        restart_id: f.calls[0].restart_id,
        continuity_path: f.calls[0].continuity_path,
        restore_before_restart: f.calls[0].restore_before_restart,
      },
      {
        transaction_kind: "update_beta_and_restart",
        operation_id: "p262-staged-recovery",
        active_package_root: f.receipt.resources.active_package_root,
        config_dir: f.receipt.baseline.host.config_dir,
        identity_digest: "p262-runtime-digest",
        stack: "production",
        health_url: "http://127.0.0.1:49262/health",
        result_path: f.operation.result_path,
        restart_id: "p262-restart-id",
        continuity_path: f.operation.continuity_path,
        restore_before_restart: "1",
      }
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

for (const [name, mutate, pattern] of [
  [
    "live runner",
    (f) => { f.options.runnerIsAlive = () => true; },
    /not eligible/,
  ],
  [
    "different recovery action",
    (f) => { f.options.buildRecoveryPlan = () => ({ blocking: true, user_action: { kind: "repair_and_restart" } }); },
    /not eligible/,
  ],
  [
    "active package mismatch",
    (f) => { f.receipt.resources.active_package_root = join(f.root, "other-package"); },
    /geometry differs/,
  ],
  [
    "runtime identity mismatch",
    (f) => { f.identity.toolchain_identity_digest = "changed-runtime"; },
    /identity changed/,
  ],
]) {
  test(`P262 staged recovery rejects ${name} before runner mutation`, async () => {
    const f = fixture();
    try {
      mutate(f);
      await assert.rejects(() => runStagedLifecycleRecovery(f.options), pattern);
      assert.equal(f.calls.length, 0);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
}
