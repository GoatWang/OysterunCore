// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  evaluateLifecycleTimeLimitSelfCheck,
  isLifecycleOperationOverTimeLimit,
  LIFECYCLE_OPERATION_TIME_LIMIT_MS,
  LIFECYCLE_OPERATION_TIME_LIMIT_TEST_ENV,
  lifecycleOperationTimeLimitMs,
  timedOutLifecycleOutcome,
} from "./lifecycle-time-limit.mjs";
import { buildLifecycleResult } from "./lifecycle-result.mjs";
import { readUpdateOperationState, writeUpdateOperationState } from "./update-reminder-state.mjs";

const START = "2026-11-03T00:00:00.000Z";
const startMs = Date.parse(START);
const minutes = (n) => n * 60_000;

const stuck = (extra = {}) => ({
  operation_id: "p454-op", status: "update_recovery_required", running: false, transaction_kind: "update_and_restart",
  current_version: "1.6.0-beta.40", target_version: "1.6.0-beta.41", requested_at: START,
  updated_at: "2026-11-03T00:10:00.000Z", ...extra,
});

const healthy = (extra = {}) => ({
  nowMs: startMs + minutes(31), hostHealthy: true, listenerPids: [4242], pid: 4242,
  runningVersion: "1.6.0-beta.40", installedVersion: "1.6.0-beta.40", packageFingerprint: "1:2:3",
  startupPackageFingerprint: "1:2:3", sourceVersion: "1.6.0-beta.40", targetVersion: "1.6.0-beta.41",
  serviceIdentified: true, lifecycleProcessAlive: false, lastActivityAt: "2026-11-03T00:10:00.000Z",
  journalProblem: false, ...extra,
});

test("P454 the product limit is 30 minutes; only the test environment variable shortens it", () => {
  assert.equal(LIFECYCLE_OPERATION_TIME_LIMIT_MS, minutes(30));
  assert.equal(lifecycleOperationTimeLimitMs({}), minutes(30));
  assert.equal(lifecycleOperationTimeLimitMs({ [LIFECYCLE_OPERATION_TIME_LIMIT_TEST_ENV]: "600000" }), minutes(10));
  assert.throws(() => lifecycleOperationTimeLimitMs({ [LIFECYCLE_OPERATION_TIME_LIMIT_TEST_ENV]: "soon" }), /positive integer/);
  assert.throws(() => lifecycleOperationTimeLimitMs({ [LIFECYCLE_OPERATION_TIME_LIMIT_TEST_ENV]: "0" }), /positive integer/);
});

test("P454 only a blocking operation older than the limit is over it", () => {
  const limit = { limitMs: minutes(30) };
  assert.equal(isLifecycleOperationOverTimeLimit(stuck(), { ...limit, nowMs: startMs + minutes(29) }), false);
  assert.equal(isLifecycleOperationOverTimeLimit(stuck(), { ...limit, nowMs: startMs + minutes(30) }), true);
  assert.equal(isLifecycleOperationOverTimeLimit(stuck({ status: "update_complete" }), { ...limit, nowMs: startMs + minutes(90) }), false,
    "a finished operation is never touched");
  assert.equal(isLifecycleOperationOverTimeLimit(stuck({ status: "rolled_back", next_safe_action: "restore_and_restart" }),
    { ...limit, nowMs: startMs + minutes(31) }), true, "a terminal status that still blocks (a recovery action) counts");
  assert.equal(isLifecycleOperationOverTimeLimit(stuck({ status: "installing", running: true }), { ...limit, nowMs: startMs + minutes(31) }), true);
  assert.equal(isLifecycleOperationOverTimeLimit(stuck({ requested_at: null }), { ...limit, nowMs: startMs + minutes(90) }), false);
});

test("P454 every Host check must pass; any failure keeps P450's manual exception", () => {
  assert.deepEqual(evaluateLifecycleTimeLimitSelfCheck(healthy()), { passed: true, failed_checks: [] });
  const cases = [
    [{ hostHealthy: false }, "host_health"],
    [{ listenerPids: [4242, 5151] }, "sole_listener"],
    [{ listenerPids: [5151] }, "sole_listener"],
    [{ listenerPids: null }, "sole_listener"],
    [{ installedVersion: "1.6.0-beta.41" }, "current_version"],
    [{ packageFingerprint: "9:9:9" }, "current_version"],
    [{ runningVersion: "1.6.0-beta.39", installedVersion: "1.6.0-beta.39" }, "current_version"],
    [{ runningVersion: "unknown", installedVersion: "unknown" }, "current_version"],
    [{ serviceIdentified: false }, "service_definition"],
    [{ lifecycleProcessAlive: true }, "lifecycle_process_alive"],
    [{ lastActivityAt: "2026-11-03T00:28:00.000Z" }, "recent_activity"],
    [{ lastActivityAt: null }, "recent_activity"],
    [{ journalProblem: true }, "chat_database_recovery"],
  ];
  for (const [change, check] of cases) {
    const result = evaluateLifecycleTimeLimitSelfCheck(healthy(change));
    assert.equal(result.passed, false, check);
    assert.deepEqual(result.failed_checks, [check], JSON.stringify(change));
  }
  assert.equal(evaluateLifecycleTimeLimitSelfCheck(healthy({ runningVersion: "1.6.0-beta.41", installedVersion: "1.6.0-beta.41" })).passed,
    true, "the new version running is an identifiable version");
});

test("P454 the outcome follows the running version and whether the Host restarted", () => {
  const notRestartedHost = startMs - minutes(60);
  const restartedHost = startMs + minutes(5);
  assert.deepEqual(timedOutLifecycleOutcome({ operation: stuck(), runningVersion: "1.6.0-beta.40", hostStartedAtMs: notRestartedHost,
    serviceUnchanged: true }), { status: "rolled_back", restart_attempted: false, kept: "source" });
  // P659 (C9): without that proof the operation still ends, failed with the
  // current Host kept, and does not claim that nothing changed.
  assert.deepEqual(timedOutLifecycleOutcome({ operation: stuck(), runningVersion: "1.6.0-beta.40", hostStartedAtMs: notRestartedHost }),
    { status: "rolled_back", restart_attempted: false, kept: "source", service_definition_unproven: true });
  assert.deepEqual(timedOutLifecycleOutcome({ operation: stuck(), runningVersion: "1.6.0-beta.40", hostStartedAtMs: restartedHost }),
    { status: "rolled_back", restart_attempted: true, kept: "source" });
  assert.deepEqual(timedOutLifecycleOutcome({ operation: stuck(), receipt: { restart_attempted: true, source: { version: "1.6.0-beta.40" } },
    runningVersion: "1.6.0-beta.40", hostStartedAtMs: notRestartedHost }), { status: "rolled_back", restart_attempted: true, kept: "source" });
  assert.deepEqual(timedOutLifecycleOutcome({ operation: stuck(), runningVersion: "1.6.0-beta.41", hostStartedAtMs: restartedHost }),
    { status: "update_complete", restart_attempted: true, kept: "target" });
  const restart = stuck({ transaction_kind: "restart_only", status: "restart_recovery_required", target_version: null });
  assert.deepEqual(timedOutLifecycleOutcome({ operation: restart, runningVersion: "1.6.0-beta.40", hostStartedAtMs: notRestartedHost }),
    { status: "restart_rejected", restart_attempted: false, kept: "running" });
  assert.deepEqual(timedOutLifecycleOutcome({ operation: restart, runningVersion: "1.6.0-beta.40", hostStartedAtMs: restartedHost }),
    { status: "restart_complete", restart_attempted: true, kept: "running" });
});

const closed = (extra) => ({ operation_id: "p454-op", transaction_kind: "update_and_restart", running: false,
  current_version: "1.6.0-beta.40", target_version: "1.6.0-beta.41", updated_at: "2026-11-03T00:31:00.000Z",
  time_limit_closeout: { limit_minutes: 30 }, ...extra });

test("P454 results reuse P450's outcomes and give the time limit as the reason", () => {
  const nothingChanged = buildLifecycleResult({ operation: closed({ status: "rolled_back", restart_attempted: false,
    lifecycle_progress: { status: "failed", current_step: 3, stage: "installing" } }), currentVersion: "1.6.0-beta.40" });
  assert.equal(nothingChanged.outcome, "rolled_back");
  assert.equal(nothingChanged.headline, "Update did not succeed");
  assert.equal(nothingChanged.summary, "Nothing was changed. Oysterun 1.6.0-beta.40 is still running.");
  assert.deepEqual(nothingChanged.details, ["Stopped at step 3 of 6: the operation did not finish within 30 minutes.",
    "You can try Update & Restart again."]);
  assert.equal(nothingChanged.reason, "the operation did not finish within 30 minutes");

  const wentBack = buildLifecycleResult({ operation: closed({ status: "rolled_back", restart_attempted: true }),
    currentVersion: "1.6.0-beta.40" });
  assert.equal(wentBack.headline, "Update did not succeed. Oysterun went back to 1.6.0-beta.40.");
  assert.equal(wentBack.summary, "Oysterun went back to 1.6.0-beta.40.");
  assert.deepEqual(wentBack.details, ["The operation did not finish within 30 minutes.", "The Host is ready to use."],
    "a timed-out operation does not claim its Sessions came back");

  const keptNew = buildLifecycleResult({ operation: closed({ status: "update_complete", restart_attempted: true }),
    currentVersion: "1.6.0-beta.41" });
  assert.equal(keptNew.outcome, "succeeded_with_problem");
  assert.equal(keptNew.headline, "Update complete, with a problem");
  assert.equal(keptNew.summary, "Oysterun 1.6.0-beta.41 is running.");
  assert.deepEqual(keptNew.details, ["The operation did not finish within 30 minutes."]);

  const restartDone = buildLifecycleResult({ operation: closed({ transaction_kind: "restart_only", status: "restart_complete",
    restart_attempted: true, target_version: null }), currentVersion: "1.6.0-beta.40" });
  assert.equal(restartDone.headline, "Host restarted, with a problem");
  assert.equal(restartDone.summary, "The Host restarted and is running.");
  assert.deepEqual(restartDone.details, ["The operation did not finish within 30 minutes."]);

  const restartNotStarted = buildLifecycleResult({ operation: closed({ transaction_kind: "restart_only", status: "restart_rejected",
    restart_attempted: false, target_version: null }), currentVersion: "1.6.0-beta.40" });
  assert.equal(restartNotStarted.outcome, "not_started");
  assert.equal(restartNotStarted.headline, "Host restart did not start");
  assert.deepEqual(restartNotStarted.details, ["Reason: The operation did not finish within 30 minutes."]);
});

test("P454 results without the time limit are unchanged", () => {
  const wentBack = buildLifecycleResult({ operation: closed({ status: "rolled_back", restart_attempted: true, time_limit_closeout: undefined }),
    currentVersion: "1.6.0-beta.40" });
  assert.deepEqual(wentBack.details.at(-1), "Your Sessions were restored. The Host is ready to use.");
  const done = buildLifecycleResult({ operation: closed({ status: "update_complete", restart_attempted: true, time_limit_closeout: undefined }),
    currentVersion: "1.6.0-beta.41" });
  assert.equal(done.outcome, "succeeded");
});

test("P454 the Host checks the limit in its existing reconciliation and adds no setting, route or button", () => {
  const server = readFileSync(join(import.meta.dirname, "server.mjs"), "utf8");
  assert.match(server, /return closeTimedOutLifecycleOperation\(operation, currentVersion\);\n}\n\nfunction serializeOysterunUpdateOperation/,
    "every reconciliation (status reads, the one-minute timer, action checks) applies the limit");
  assert.match(server, /isUpdateOperationTerminal\(operation\) && !operation\.continuity_path &&\n\s+!isUpdateOperationBlocking\(operation\)\)\) return;/,
    "the one-minute timer also visits a terminal status that still blocks");
  const block = server.slice(server.indexOf("function closeTimedOutLifecycleOperation"),
    server.indexOf("// P450: Sessions running now that the update's original snapshot does not"));
  assert.match(block, /retireHostRestartRestoreState\(/, "the restart snapshot is retired, never restored later");
  assert.match(block, /releaseHostRestartLoginGateSafely\(/);
  assert.match(block, /"timed-out"/);
  assert.doesNotMatch(block, /scheduleContinuityRecovery|runService|service:restart|unlinkSync|rmSync/,
    "the time limit never restores, restarts or deletes");
  const limitModule = readFileSync(join(import.meta.dirname, "lifecycle-operation-limit.mjs"), "utf8");
  assert.doesNotMatch(server, /time_limit_minutes"|lifecycle_time_limit_ms|readConfig\(\)\.lifecycle/,
    "no Host setting carries the limit");
  assert.match(limitModule, /export const LIFECYCLE_OPERATION_TIME_LIMIT_MS = 30 \* 60 \* 1000;/);
});

test("P454 the test limit reaches a task Host only through the service environment allowlist", () => {
  const common = readFileSync(join(import.meta.dirname, "..", "tool_scripts", "oysterun_service_common.sh"), "utf8");
  assert.match(common, /ROUTEC_HOST_ENV_ALLOWLIST=\([^)]*OYSTERUN_TEST_LIFECYCLE_OPERATION_TIME_LIMIT_MS[^)]*\)/);
  assert.equal(LIFECYCLE_OPERATION_TIME_LIMIT_TEST_ENV, "OYSTERUN_TEST_LIFECYCLE_OPERATION_TIME_LIMIT_MS");
});

test("P454 the durable operation keeps the time-limit closeout, so the shown result names the time limit", () => {
  const configDir = mkdtempSync(join(tmpdir(), "p454-state-"));
  try {
    writeUpdateOperationState({ operation_id: "p454-op", transaction_kind: "restart_only", status: "restart_complete",
      running: false, restart_attempted: true, current_version: "1.6.0-beta.40", requested_at: START,
      time_limit_closeout: { limit_minutes: 30, closed_at: "2026-11-03T00:31:00.000Z", previous_status: "restart_recovery_required",
        kept: "running", records_path: "/tmp/x", moved_records: ["continuity-p454-op.json"] } }, { configDir });
    const stored = readUpdateOperationState({ configDir });
    assert.equal(stored.time_limit_closeout.limit_minutes, 30);
    assert.deepEqual(stored.time_limit_closeout.moved_records, ["continuity-p454-op.json"]);
    const shown = buildLifecycleResult({ operation: stored, currentVersion: "1.6.0-beta.40" });
    assert.equal(shown.headline, "Host restarted, with a problem");
    assert.deepEqual(shown.details, ["The operation did not finish within 30 minutes."]);
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});
