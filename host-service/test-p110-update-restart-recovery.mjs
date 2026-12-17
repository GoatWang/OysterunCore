// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  UPDATE_RESTART_RUNNER_LEASE_MS,
  isUpdateOperationBlocking,
  isUpdateOperationRunning,
  isUpdateOperationTerminal,
  readUpdateOperationState,
  shouldRequireUpdateOperationRecovery,
  writeUpdateOperationState,
} from "./update-reminder-state.mjs";

const repoRoot = join(import.meta.dirname, "..");
const read = (path) => readFileSync(join(repoRoot, path), "utf8");
const server = read("host-service/server.mjs");
const restartRunner = read("tool_scripts/oysterun_update_restart_runner.mjs");

const requestedAt = "2026-08-11T11:35:12.595Z";
const updatedAtMs = Date.parse("2026-08-11T11:35:21.706Z");
const active = {
  operation_id: "p110-active",
  status: "restart_runner_started",
  phase: "Restarting...",
  running: true,
  requested_at: requestedAt,
  updated_at: new Date(updatedAtMs).toISOString(),
  target_version: "1.5.7-beta.10",
  terminal_result_status: null,
  operation_cleanup_completed: false,
};

assert.equal(isUpdateOperationRunning(active), true);
assert.equal(isUpdateOperationBlocking(active), true);
assert.equal(isUpdateOperationTerminal(active), false);
assert.equal(
  shouldRequireUpdateOperationRecovery(active, {
    nowMs: updatedAtMs + UPDATE_RESTART_RUNNER_LEASE_MS - 1,
  }),
  false
);
assert.equal(
  shouldRequireUpdateOperationRecovery(active, {
    nowMs: updatedAtMs + UPDATE_RESTART_RUNNER_LEASE_MS,
  }),
  true
);

const leased = {
  ...active,
  runner_lease_expires_at: "2026-08-11T12:00:00.000Z",
};
assert.equal(
  shouldRequireUpdateOperationRecovery(leased, {
    nowMs: Date.parse("2026-08-11T11:59:59.999Z"),
  }),
  false
);
assert.equal(
  shouldRequireUpdateOperationRecovery(leased, {
    nowMs: Date.parse("2026-08-11T12:00:00.000Z"),
  }),
  true
);

const recoveryRequired = {
  ...active,
  status: "update_recovery_required",
  phase: "Update recovery required",
  running: false,
};
assert.equal(isUpdateOperationRunning(recoveryRequired), false);
assert.equal(isUpdateOperationBlocking(recoveryRequired), true);
assert.equal(shouldRequireUpdateOperationRecovery(recoveryRequired), false);

for (const status of ["update_complete", "rolled_back", "rollback_failed"]) {
  const terminal = { ...active, status, running: false };
  assert.equal(isUpdateOperationTerminal(terminal), true);
  assert.equal(isUpdateOperationBlocking(terminal), false);
}

const stateRoot = mkdtempSync(join(tmpdir(), "oysterun-p110-update-state-"));
try {
  writeUpdateOperationState(
    {
      ...active,
      runner_pid: 1234,
      runner_started_at: "2026-08-11T11:35:21.706Z",
      runner_lease_expires_at: "2026-08-11T11:40:21.706Z",
      result_path: "/private/operation/preparation.json",
      operation_log_path: "/private/operation/runner.log",
      recovery_required_at: "2026-08-11T11:45:21.706Z",
      recovery_reason: "bounded redacted reason",
    },
    { configDir: stateRoot }
  );
  const observed = readUpdateOperationState({ configDir: stateRoot });
  assert.equal(observed.runner_pid, 1234);
  assert.equal(observed.runner_lease_expires_at, "2026-08-11T11:40:21.706Z");
  assert.equal(observed.result_path, "/private/operation/preparation.json");
  assert.equal(observed.operation_log_path, "/private/operation/runner.log");
  assert.equal(observed.recovery_reason, "bounded redacted reason");
} finally {
  rmSync(stateRoot, { recursive: true, force: true });
}

const restartRouteStart = server.indexOf("function scheduleHostRestart");
const restartRouteEnd = server.indexOf(
  "async function scheduleHostLifecycleTransaction",
  restartRouteStart
);
const restartRoute = server.slice(restartRouteStart, restartRouteEnd);
assert.ok(restartRouteStart >= 0 && restartRouteEnd > restartRouteStart);
assert.ok(
  restartRoute.indexOf("assertNoOysterunUpdateOperationBlocking()") <
    restartRoute.indexOf("runCompleteHostLifecyclePreflight") &&
    restartRoute.indexOf("runCompleteHostLifecyclePreflight") <
      restartRoute.indexOf("prepareHostRestartRestore({"),
  "Restart Host must reject an update conflict before creating restore state"
);
assert.match(server, /code: err\.code \|\| null/);
assert.match(server, /"update_recovery_required"/);
assert.match(server, /"restart_recovery_required"/);
assert.match(server, /runner did not publish a terminal receipt/);
assert.match(server, /assertNoOysterunUpdateOperationBlocking\(\);[\s\S]*assertHostRestartSchedulingAvailable\(\)/);
assert.doesNotMatch(
  server.slice(
    server.indexOf("function reconcileOysterunUpdateOperation"),
    server.indexOf("function serializeOysterunUpdateOperation")
  ),
  /operation\.status === "restart_runner_started"[\s\S]*status: "update_complete"/
);

assert.match(restartRunner, /UPDATE_RESTART_RUNNER_LEASE_MS/);
assert.match(restartRunner, /runner_pid: process\.pid/);
assert.match(restartRunner, /isUpdateOperationTerminal\(durableOperation\)/);
assert.match(
  restartRunner,
  /receipt\.status === durableOperation\.terminal_result_status/
);

console.log(
  JSON.stringify(
    {
      status: "pass",
      restart_fails_closed_before_restore_snapshot: true,
      recovery_required_is_blocking_not_running: true,
      stale_post_handoff_lease_is_bounded: true,
      installed_version_cannot_self_complete: true,
      terminal_closeout_is_idempotent: true,
      internal_evidence_paths_are_retained: true,
    },
    null,
    2
  )
);
