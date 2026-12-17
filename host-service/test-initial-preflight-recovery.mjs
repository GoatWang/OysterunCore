// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { canReconcileFailedInitialPreflight, failedInitialPreflightState, reconcileFailedInitialPreflight } from "./initial-preflight-recovery.mjs";
import { createLifecycleProgress, readUpdateOperationState, writeUpdateOperationState, isUpdateOperationBlocking } from "./update-reminder-state.mjs";
import { createLifecycleDiagnosticSummary, preserveLifecycleRootFailure } from "./lifecycle-diagnostics.mjs";
const root = { stage: "full_preflight", check: "target_render_equality", code: "definition_mismatch", safe_message: "Original definition mismatch", observed_at: new Date().toISOString() };
function fixture(t) {
  const configDir = mkdtempSync(join(tmpdir(), "initial-preflight-"));
  t.after(() => rmSync(configDir, { recursive: true, force: true }));
  const child = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
  const operation = { operation_id: randomUUID(), attempt_id: randomUUID(), status: "resolving_update", phase: "Checking update readiness", running: true, current_version: "1.6.0-beta.27010", transaction_kind: "update_latest_and_restart", requested_action: "update_latest_and_restart", lifecycle_owner_pid: child.pid, root_failure: root };
  operation.diagnostic_summary = preserveLifecycleRootFailure(createLifecycleDiagnosticSummary({ attemptId: operation.attempt_id }), root);
  return { configDir, operation };
}

test("actual initial preflight catch preserves original exception and terminalizes one ordinary reservation", async (t) => {
  const { configDir } = fixture(t);
  const server = readFileSync(process.env.PREFLIGHT_TEST_SERVER_SOURCE || new URL("./server.mjs", import.meta.url), "utf8");
  const start = server.indexOf("async function scheduleOysterunPackageUpdate(");
  // Execute the actual function prefix through the failing catch. Nothing after this
  // boundary is reachable on failure; a sentinel detects accidental continuation.
  const end = server.indexOf('\n  if (!repairRequested) {\n    operationState = writeUpdateOperationState(', start);
  const failure = Object.assign(new Error("Original definition mismatch"), { code: "definition_mismatch", lifecycle_diagnostic: root });
  const context = {
    OYSTERUN_UPDATE_RELEASE_CHANNEL: "latest", OYSTERUN_UPDATE_CHANNEL_BETA: "beta",
    getActiveStackName: () => "fixture", normalizeOysterunUpdateChannel: () => "latest",
    resolveOysterunUpdateRegistry: () => ({}), assertOysterunPackageUpdateSupported() {},
    assertNoOysterunUpdateOperationBlocking() { assert.equal(isUpdateOperationBlocking(readUpdateOperationState({ configDir })), false); },
    assertSufficientLinuxUpdateMemory() {},
    randomUUID, process, getConfigDir: () => configDir, readOysterunPackageVersion: () => "1.6.0-beta.27010",
    createLifecycleDiagnosticSummary, createLifecycleProgress, writeUpdateOperationState,
    loadActiveHostLifecycleToolchainBundle: () => ({}),
    runCompleteHostLifecyclePreflight() { throw failure; },
    sanitizeLifecycleDiagnostic: (v) => v,
    recordUpdateRootFailure(operation, evidence) {
      const summary = preserveLifecycleRootFailure(operation.diagnostic_summary, evidence);
      return writeUpdateOperationState({ ...operation, root_failure: summary.root_failure, diagnostic_summary: summary }, { configDir });
    }, failedInitialPreflightState,
  };
  vm.createContext(context);
  vm.runInContext(server.slice(start, end) + '\n throw new Error("unexpected continuation");\n}\nthis.run = scheduleOysterunPackageUpdate;', context);
  await assert.rejects(context.run(), (error) => error === failure);
  const failed = readUpdateOperationState({ configDir });
  assert.equal(failed.status, "update_check_failed");
  assert.equal(failed.running, false);
  assert.equal(failed.lifecycle_owner_pid, null);
  assert.equal(failed.error, failure.message);
  assert.equal(failed.root_failure.code, "definition_mismatch");
  assert.equal(failed.attempt_id, failed.diagnostic_summary.attempt_id);
  assert.equal(isUpdateOperationBlocking(failed), false);
  await assert.rejects(context.run(), (error) => error === failure); // reservation can be acquired again
  assert.notEqual(readUpdateOperationState({ configDir }).operation_id, failed.operation_id);
});

for (const leaseProjected of [false, true]) test(`dead-owner retained preflight reconciles, lease projection=${leaseProjected}`, (t) => {
  const { configDir, operation } = fixture(t);
  if (leaseProjected) Object.assign(operation, { status: "update_recovery_required", phase: "Update recovery required", recovery_boundary: "resolving_update", running: false, error: "Generic lease error" });
  writeUpdateOperationState(operation, { configDir });
  const after = reconcileFailedInitialPreflight({ configDir, currentVersion: operation.current_version });
  assert.equal(isUpdateOperationBlocking(after), false);
  assert.equal(after.operation_id, operation.operation_id);
  assert.equal(after.attempt_id, operation.attempt_id);
  assert.deepEqual(after.root_failure, root);
  assert.equal(after.error, root.safe_message);
  assert.equal(after.reconciliation_outcome, "abandoned_initial_preflight_failed");
});

test("active owner, ambiguous evidence, and every later-stage boundary remain protected", (t) => {
  const { configDir, operation } = fixture(t);
  for (const patch of [
    { lifecycle_owner_pid: process.pid }, { root_failure: null }, { diagnostic_summary: {} },
    { phase: "Checking the requested update" }, { preflight_status: "ready" },
    { runner_pid: process.pid }, { runner_lease_expires_at: "2000-01-01" },
    { target_version: "1.6.1" }, { continuity_path: "/receipt" }, { restart_attempted: true },
    { preparation_result_status: "failed" }, { requested_action: "repair_and_restart" },
    { recovery_attempt_count: 1 }, { status: "rollback_failed", next_safe_action: "restore_and_restart" },
  ]) {
    writeUpdateOperationState({ ...operation, ...patch }, { configDir });
    const before = readFileSync(join(configDir, "update-operation-state.json"));
    const result = reconcileFailedInitialPreflight({ configDir, currentVersion: operation.current_version });
    assert.equal(isUpdateOperationBlocking(result), true, JSON.stringify(patch));
    assert.deepEqual(readFileSync(join(configDir, "update-operation-state.json")), before);
  }
  assert.equal(canReconcileFailedInitialPreflight(operation, { currentVersion: "different", ownerAbsent: true }), false);
  writeUpdateOperationState(operation, { configDir });
  mkdirSync(join(configDir, "operation_logs"));
  writeFileSync(join(configDir, "operation_logs", `continuity-${operation.operation_id}.json`), '{}');
  assert.equal(isUpdateOperationBlocking(reconcileFailedInitialPreflight({ configDir, currentVersion: operation.current_version })), true);
});

test("offline compatibility entry refuses active Host and reconciles exact stopped retained attempt", (t) => {
  const { configDir, operation } = fixture(t);
  writeUpdateOperationState(operation, { configDir });
  mkdirSync(join(configDir, "run"));
  const metadata = { pid: process.pid, package_version: operation.current_version };
  const path = join(configDir, "run", "host-runtime.json");
  writeFileSync(path, JSON.stringify(metadata));
  const run = (id = operation.operation_id) => spawnSync(process.execPath, [new URL("./cli/reconcile-initial-preflight.mjs", import.meta.url).pathname, "--config-dir", configDir, "--operation-id", id], { encoding: "utf8" });
  assert.notEqual(run().status, 0);
  assert.equal(readUpdateOperationState({ configDir }).status, "resolving_update");
  metadata.pid = operation.lifecycle_owner_pid;
  writeFileSync(path, JSON.stringify(metadata));
  assert.notEqual(run("wrong-operation").status, 0);
  assert.equal(run().status, 0);
  assert.equal(readUpdateOperationState({ configDir }).status, "update_check_failed");
});
