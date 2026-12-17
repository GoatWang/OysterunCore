// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { continuityReceiptPath } from "./lifecycle-continuity.mjs";
import { assertReceiptBoundSourceHolder, assertRetainedSourceHolder } from "./retained-host-state-holder.mjs";
import { assertHostStateHolder } from "./installer-reinstall-bindings.mjs";
import { digestContinuityPackage } from "./lifecycle-continuity-assets.mjs";

// P296 retired the legacy connection_mode observation binding together with the mode itself.
test("only receipt-bound original source holder survives the package cwd exchange", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p262-retained-holder-")));
  try {
    const active = join(root, "lib/node_modules/oysterun"), previous = join(root, ".oysterun-update-owned/previous-oysterun");
    mkdirSync(join(active, "host-service"), { recursive: true }); mkdirSync(join(previous, "host-service"), { recursive: true });
    const runtime = { pid: 40, port: 49122, config_dir: root, repo_root: active, host_dir: join(active, "host-service"),
      stack_name: "production", package_version: "1.6.0-beta.13", node_version: "v22.23.3", node_npm_identity_digest: "node-id" };
    const holder = { pid: 40, command: "/exact/node server.mjs", cwd: join(previous, "host-service"), configDir: root, activePackage: active, stackName: "production" };
    const sourceDigest = digestContinuityPackage(previous);
    const authority = { expectedCwd: holder.cwd, sourceDigest, resources: { previous_package_root: previous },
      identity: { node_path: "/exact/node", node_version: "v22.23.3", toolchain_identity_digest: "node-id" },
      receipt: { transaction_kind: "update", state: "PACKAGE_SWITCHED", restart_attempted: true,
        baseline: { host: { pid: 40, port: 49122, config_dir: root, stack: "production", package_root: active } },
        source: { version: runtime.package_version, runtime_identity_digest: "node-id", package_tree_sha256: sourceDigest } } };
    assert.throws(() => assertHostStateHolder(runtime, holder), /not the selected/);
    assertRetainedSourceHolder(runtime, holder, authority);
    const unavailableCwd = { ...holder, cwd: join(root, "missing-private-path") };
    assert.throws(() => assertRetainedSourceHolder(runtime, unavailableCwd, {
      ...authority, receipt: { ...authority.receipt, state: "RECOVERY_REQUIRED" },
    }), { code: "p262_retained_source_forward_update" });
    assert.throws(() => assertRetainedSourceHolder(runtime, unavailableCwd, authority), error => {
      assert.equal(error.code, "p262_retained_source_retained_cwd");
      assert.equal(error.message.includes(unavailableCwd.cwd), false);
      return true;
    });
    for (const mutate of [
      a => { a.holder.pid = 41; }, a => { a.runtime.port = 8802; },
      a => { a.authority.receipt.restart_attempted = false; },
      a => { a.authority.receipt.state = "RECOVERY_REQUIRED"; },
      a => { a.authority.receipt.transaction_kind = "restart_only"; },
      a => { a.authority.sourceDigest = "changed"; },
      a => { a.holder.command = "/foreign/node server.mjs"; },
      a => { a.runtime.package_version = "target"; },
      a => { a.authority.expectedCwd = a.holder.activePackage; },
      a => { a.runtime.config_dir = "/foreign/config"; },
      a => { a.holder.configDir = "/foreign/config"; },
      a => { a.runtime.stack_name = "staging"; },
      a => { a.authority.receipt.baseline.host.stack = "staging"; },
      a => { a.runtime.node_npm_identity_digest = "foreign-node"; },
      a => { a.authority.identity.toolchain_identity_digest = "foreign-node"; },
    ]) {
      const args = structuredClone({ runtime, holder, authority }); mutate(args);
      assert.throws(() => assertRetainedSourceHolder(args.runtime, args.holder, args.authority), /not the receipt-bound/);
    }
  } finally { rmSync(root, { recursive: true }); }
});


test("holder loader rejects stale operation, foreign receipt and tampered geometry before Node probing", () => {
  const configDir = "/fixture/config", activePackage = "/fixture/npm/lib/node_modules/oysterun";
  const operationId = "owned-operation", receiptPath = continuityReceiptPath(configDir, operationId);
  const holder = { configDir, activePackage };
  const binding = { operationId, receiptPath, expectedCwd: "/fixture/npm/.oysterun-update-owned/previous-oysterun/host-service" };
  let probes = 0, reads = 0;
  const dependencies = {
    readOperation: () => ({ operation_id: operationId, continuity_path: receiptPath }),
    readReceipt: () => { reads++; return {
      operation_root: "/fixture/npm/.oysterun-update-owned",
      resources: { active_package_root: "/foreign/npm/lib/node_modules/oysterun" },
    }; },
    verifyIdentity: () => { probes++; throw Error("must not probe Node"); },
  };
  assert.throws(() => assertReceiptBoundSourceHolder({}, holder, { ...binding, operationId: "wrong" }, dependencies), /exact lifecycle operation authority/);
  assert.throws(() => assertReceiptBoundSourceHolder({}, holder, { ...binding, receiptPath: "/foreign/receipt.json" }, dependencies), /exact lifecycle operation authority/);
  assert.throws(() => assertReceiptBoundSourceHolder({}, holder, binding, {
    ...dependencies, readOperation: () => ({ operation_id: operationId, continuity_path: "/stale/receipt.json" }),
  }), /exact lifecycle operation authority/);
  assert.equal(reads, 0);
  // Keep the production resource validator in this loader path: a reader seam
  // must not bypass canonical operation geometry before any process probe.
  assert.throws(() => assertReceiptBoundSourceHolder({}, holder, binding, dependencies), /differs from the operation geometry/);
  assert.equal(reads, 1);
  assert.equal(probes, 0);
});
