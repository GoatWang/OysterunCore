// P298: retained lifecycle operations continue through the main Host
// Preferences entries; a committed operation only has automatic cleanup left.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHostLifecycleRecoveryPlan } from "./host-lifecycle-recovery.mjs";
import { advanceContinuity, prepareContinuity, readContinuity, recordContinuityRecovery,
  recordContinuityRestartAttempt, continuityFailure } from "./lifecycle-continuity.mjs";
import { projectContinuityOperation } from "./lifecycle-continuity-projection.mjs";

const operation = { operation_id: "p298-op", continuity_path: "/retained/continuity-p298-op.json", running: false };
const receipt = (state, transaction_kind = "update_latest_and_restart") => ({
  operation_id: "p298-op", state, transaction_kind,
  source: { version: "1.6.0-p298.1" }, target: { version: "1.6.0-p298.2" },
});
const plan = (r, extra = {}, restoreAvailability = null) =>
  buildHostLifecycleRecoveryPlan({ operation: { ...operation, ...extra }, continuityReceipt: r, runnerAlive: false, restoreAvailability });

test("P298 a committed operation has no Finish cleanup action; cleanup is automatic and still blocks new operations", () => {
  for (const kind of ["update_latest_and_restart", "restart_only"]) {
    const result = plan(receipt("COMMITTED", kind));
    assert.equal(result.outcome, "automatic_cleanup");
    assert.equal(result.user_action, null);
    assert.equal(result.blocking, true);
    assert.equal(result.package_mutated, false);
    assert.equal(result.host_restarted, false);
  }
});

test("P450 G3: an unfinished restart offers only the diagnostic summary; only the terminal continues it", () => {
  for (const state of ["PACKAGE_SWITCHED", "SERVICE_RESTARTED", "RECOVERY_REQUIRED"]) {
    const result = plan(receipt(state, "restart_only"));
    assert.equal(result.user_action.kind, "export_diagnostics");
    assert.equal(result.restart_recovery_available, undefined, "Restart Host in the page is not a recovery entry");
    assert.equal(result.terminal_restart_recovery_available, true);
    assert.equal(result.blocking, true);
  }
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /if \(options\.source === "terminal" && priorOperation\.continuity_path && priorOperation\.transaction_kind === "restart_only"/);
  assert.match(server, /kind === "restart_only" && source === "terminal" && resolution\?\.recovery_plan\?\.terminal_restart_recovery_available === true/);
});

test("P298 a prepared update continues through Update & Restart with its exact target version", () => {
  const action = plan(receipt("PACKAGE_SWITCHED")).user_action;
  assert.equal(action.kind, "complete_update_and_restart");
  assert.equal(action.label, "Update & Restart");
  assert.equal(action.target_version, "1.6.0-p298.2");
  assert.match(action.confirmation, /completed restart will not be repeated/);
});

test("P450 an unfinished update goes back automatically once, then names the Go back action", () => {
  // P412: the entry appears only when the restore is proved able to finish.
  const interrupted = plan({ ...receipt("RECOVERY_REQUIRED"), restart_id: "r1" }, { status: "update_recovery_required" }, { available: true });
  assert.equal(interrupted.outcome, "automatic_recovery");
  assert.equal(interrupted.user_action, null);
  const action = plan({ ...receipt("RECOVERY_REQUIRED"), restart_id: "r1", automatic_rollback_attempted_at: "2026-11-01T00:00:00Z" },
    { status: "rollback_failed" }, { available: true }).user_action;
  assert.equal(action.kind, "restore_and_restart");
  assert.equal(action.label, "Go back to 1.6.0-p298.1");
  assert.equal(action.target_version, "1.6.0-p298.1");
  assert.equal(plan(receipt("RECOVERY_REQUIRED"), { status: "rollback_failed" }, { available: true }).user_action.label, "Go back to 1.6.0-p298.1");
  assert.equal(plan(receipt("RECOVERY_REQUIRED")).user_action.kind, "export_diagnostics");
});

test("P450 Go back after new Sessions names the Sessions that will not be restored", () => {
  const result = buildHostLifecycleRecoveryPlan({ operation: { ...operation, status: "rollback_failed" },
    continuityReceipt: receipt("RECOVERY_REQUIRED"), runnerAlive: false, restoreAvailability: { available: true },
    newSessions: [{ session_id: "s9", session_name: "New Work" }] });
  assert.equal(result.user_action.label, "Go back");
  assert.match(result.user_action.confirmation, /New Work/);
  assert.deepEqual(result.user_action.new_sessions, [{ session_id: "s9", session_name: "New Work" }]);
});

test("P298 a running operation offers no entry and unverifiable data offers only diagnostics", () => {
  assert.equal(plan(receipt("PACKAGE_SWITCHED"), { running: true }).user_action, null);
  assert.equal(plan(receipt("PACKAGE_SWITCHED"), { running: true }).outcome, "operation_running");
  const mismatch = plan({ ...receipt("PACKAGE_SWITCHED"), operation_id: "other" });
  assert.equal(mismatch.user_action.kind, "export_diagnostics");
});

test("P298 the Host continues committed cleanup automatically, once per operation and only without a live runner", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /const continuityAutomaticCleanups = new Set\(\);/);
  assert.match(server,
    /\["COMMITTED", "TARGET_RETAINED"\]\.includes\(receipt\?\.state\) && !operation\.running && !lifecycleRunnerRunning\(operation\) &&\s*!continuityAutomaticCleanups\.has\(operation\.operation_id\)\)/);
  assert.match(server,
    /scheduleContinuityRecovery\(\{ kind: "complete_update_and_restart", source: "automatic_cleanup", automatic: true \}\)/);
});

test("P439 every restart-bearing recovery activates the restart login gate and binds it to the runner", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const continuityStart = server.indexOf("function scheduleContinuityRecovery(");
  const continuityEnd = server.indexOf("async function scheduleHostLifecycleTransaction(", continuityStart);
  assert.ok(continuityStart >= 0 && continuityEnd > continuityStart);
  const continuity = server.slice(continuityStart, continuityEnd);

  assert.match(continuity, /activateHostRestartLoginGate\(\{/);
  assert.match(continuity, /kind === "restart_only"[\s\S]*kind === "restore_and_restart"/);
  // P772: the runner arguments come from buildLifecycleRunnerArgs.
  assert.match(continuity, /buildLifecycleRunnerArgs\(\{[\s\S]*loginGateId: restartLoginGate\?\.gate_id/);
  assert.match(
    continuity,
    /recordContinuityRunnerHandoffFailure\(\{[\s\S]*gateId: restartLoginGate\?\.gate_id/
  );
  assert.match(
    continuity,
    /child\.once\("exit"[\s\S]*releaseHostRestartLoginGateSafely\(\{[\s\S]*gateId: restartLoginGate\.gate_id/
  );

  const packageRecoveryStart = server.indexOf("async function scheduleOysterunPackageUpdate(");
  const packageRecoveryEnd = server.indexOf("async function schedulePreparedLifecycleRecovery(", packageRecoveryStart);
  const packageRecovery = server.slice(packageRecoveryStart, packageRecoveryEnd);
  assert.match(packageRecovery, /recoveryKind === "repair_and_restart"/);
  assert.match(packageRecovery, /activateHostRestartLoginGate\(\{/);
  assert.match(packageRecovery, /loginGateId/);

  const preparedStart = packageRecoveryEnd;
  const preparedEnd = continuityStart;
  const preparedRecovery = server.slice(preparedStart, preparedEnd);
  assert.match(preparedRecovery, /\["complete_update_and_restart", "restore_and_restart"\]/);
  assert.match(preparedRecovery, /scheduleContinuityRecovery\(\{ kind, source \}\)/);
  assert.match(preparedRecovery, /activateHostRestartLoginGate\(\{/);
  assert.match(preparedRecovery, /loginGateId: restartLoginGate\.gate_id/);

  const dispatcherEnd = server.indexOf("function buildBrowseRoots(", continuityEnd);
  const dispatcher = server.slice(continuityEnd, dispatcherEnd);
  for (const kind of [
    "restart_only",
    "repair_and_restart",
    "complete_update_and_restart",
    "restore_and_restart",
  ]) {
    assert.match(dispatcher, new RegExp(`kind === "${kind}"`), kind);
  }
});

// R3: an old-format prepared update whose Host already runs the target.
const legacy = { operation_id: "p298-legacy", status: "update_recovery_required", channel: "latest",
  target_version: "1.6.0-p298.7", running: false };
const prepared = { operation_id: "p298-legacy", status: "activation_pending_restart", rollback_available: true,
  expected_version: "1.6.0-p298.7" };

test("P298 R3 an old prepared update still completes from the original pre-update Host", () => {
  const action = buildHostLifecycleRecoveryPlan({ operation: legacy, preparationReceipt: prepared,
    currentVersion: "1.6.0-p298.7", runningVersion: "1.5.7" }).user_action;
  assert.equal(action.kind, "complete_update_and_restart");
});

test("P298 R3 once the Host already runs the target, the refused completion is replaced by the same-version reinstall", () => {
  const plan = buildHostLifecycleRecoveryPlan({ operation: legacy, preparationReceipt: prepared,
    currentVersion: "1.6.0-p298.7", runningVersion: "1.6.0-p298.7" });
  assert.equal(plan.user_action.kind, "repair_and_restart");
  assert.equal(plan.user_action.label, "Update & Restart");
  assert.equal(plan.reason_code, "prepared_update_target_already_running");
  assert.equal(plan.blocking, true);
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /runningVersion: P233_RUNNING_PACKAGE_VERSION,/);
});

// R2: a repeated recovery failure is reported, the first failure stays the root cause.
function receiptFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p298-unit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "continuity.json");
  const host = { pid: 100, version: "1.6.0-p298.6", runtime_identity_digest: "runtime", config_dir: root, port: 49433, stack: "p298" };
  prepareContinuity({ path, operationId: "p298-op", source: { version: "1.6.0-p298.6", runtime_identity_digest: "runtime" },
    target: { version: "1.6.0-p298.7", runtime_identity_digest: "runtime" },
    baseline: { host, sessions: [], captured_at: new Date().toISOString() }, operationRoot: root });
  recordContinuityRestartAttempt(path, "p298-op");
  advanceContinuity(path, "p298-op", "PACKAGE_SWITCHED", { passed: true });
  return path;
}

test("P298 R2 a repeated restore failure records the latest failure and keeps the first as root cause", async (t) => {
  const path = receiptFixture(t);
  recordContinuityRecovery(path, "p298-op", continuityFailure("session_qualification", "restore_incomplete", "first"));
  assert.equal(readContinuity(path, "p298-op").latest_failure.message, "first");
  await new Promise((resolve) => setTimeout(resolve, 5));
  // The runner's own "continue recovery" marker is not a failure.
  recordContinuityRecovery(path, "p298-op", continuityFailure("recovery", "recovery_requested", "Continue the retained operation's prior-state recovery."));
  assert.equal(readContinuity(path, "p298-op").latest_failure.message, "first");
  recordContinuityRecovery(path, "p298-op", continuityFailure("recovery", "target_process_identity", "second"));
  const receipt = readContinuity(path, "p298-op");
  assert.equal(receipt.first_failure.message, "first");
  assert.equal(receipt.latest_failure.check, "target_process_identity");
  const projected = projectContinuityOperation({ operation_id: "p298-op", continuity_path: null }, receipt);
  assert.equal(projected.root_failure.safe_message, "first");
  assert.equal(projected.latest_failure.safe_message, "second");
  assert.ok(Date.parse(projected.latest_failure.observed_at) > Date.parse(projected.root_failure.observed_at));
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /latest_failure: operation\.latest_failure \|\| null,/);
});
