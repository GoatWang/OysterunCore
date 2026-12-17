// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  advanceLifecycleProgress,
  completeLifecycleProgress,
  createLifecycleProgress,
  failLifecycleProgress,
  readUpdateOperationState,
  writeUpdateOperationState,
} from "./update-reminder-state.mjs";
import { projectContinuityOperation } from "./lifecycle-continuity-projection.mjs";

const root = () => mkdtempSync(join(tmpdir(), "p441-progress-"));

test("P441 persists only the exact six-step update contract", () => {
  const configDir = root();
  let progress = createLifecycleProgress(
    "update",
    1,
    "2026-11-01T08:00:00.000Z"
  );
  progress = advanceLifecycleProgress(
    progress,
    2,
    "2026-11-01T08:00:02.000Z"
  );
  progress = advanceLifecycleProgress(
    progress,
    3,
    "2026-11-01T08:00:05.000Z"
  );
  const written = writeUpdateOperationState(
    {
      operation_id: "p441-update",
      status: "installing",
      running: true,
      lifecycle_progress: progress,
    },
    { configDir }
  );
  assert.deepEqual(written.lifecycle_progress, {
    schema: "oysterun.lifecycle_progress.v1",
    kind: "update",
    current_step: 3,
    total_steps: 6,
    stage: "installing_new_version",
    status: "running",
    stage_started_at: "2026-11-01T08:00:05.000Z",
    failed_at: null,
    completed_at: null,
  });
  assert.deepEqual(
    readUpdateOperationState({ configDir }).lifecycle_progress,
    written.lifecycle_progress
  );
  assert.throws(() => advanceLifecycleProgress(progress, 2), /cannot move backwards/);
});

test("P441 continuity rollback projects stale countdown state to failed update step 6", () => {
  const progress = createLifecycleProgress(
    "update",
    5,
    "2026-11-01T08:00:10.000Z"
  );
  const projected = projectContinuityOperation(
    {
      operation_id: "p441-step-6",
      continuity_path: null,
      lifecycle_progress: progress,
    },
    {
      operation_id: "p441-step-6",
      transaction_kind: "update_latest_and_restart",
      state: "ROLLED_BACK_HEALTHY",
      restart_attempted: true,
      source: { version: "1.6.0-beta.55" },
      target: { version: "1.6.0-beta.56" },
      first_failure: {
        stage: "host_qualification",
        check: "replacement_host_startup",
        message: "Replacement Host did not start.",
        at: "2026-11-01T08:00:12.000Z",
      },
    }
  );

  assert.equal(projected.status, "rolled_back");
  assert.equal(projected.lifecycle_progress.current_step, 6);
  assert.equal(projected.lifecycle_progress.total_steps, 6);
  assert.equal(projected.lifecycle_progress.status, "failed");
  assert.equal(projected.lifecycle_progress.stage, "restarting_and_signing_in");
  assert.equal(projected.current_version, "1.6.0-beta.55");
});

test("P441 continuity rollback preserves an already-recorded failed update step", () => {
  const progress = failLifecycleProgress(
    createLifecycleProgress("update", 4, "2026-11-01T08:00:10.000Z"),
    "2026-11-01T08:00:12.000Z"
  );
  const projected = projectContinuityOperation(
    {
      operation_id: "p441-step-4",
      continuity_path: null,
      lifecycle_progress: progress,
    },
    {
      operation_id: "p441-step-4",
      transaction_kind: "update_latest_and_restart",
      state: "ROLLED_BACK_HEALTHY",
      restart_attempted: false,
      source: { version: "1.6.0-beta.55" },
      target: { version: "1.6.0-beta.56" },
    }
  );

  assert.equal(projected.status, "rolled_back");
  assert.deepEqual(projected.lifecycle_progress, progress);
});

test("P441 successful recovery replaces stale failed progress and publishes the observed version", () => {
  const failedUpdate = failLifecycleProgress(
    createLifecycleProgress("update", 4, "2026-11-01T08:00:10.000Z"),
    "2026-11-01T08:00:12.000Z"
  );
  const recoveredUpdate = projectContinuityOperation(
    {
      operation_id: "p441-recovered-update",
      current_version: "1.6.0-beta.43",
      lifecycle_progress: failedUpdate,
    },
    {
      operation_id: "p441-recovered-update",
      transaction_kind: "repair_and_restart",
      state: "CLEANED",
      restart_attempted: true,
      source: { version: "1.6.0-beta.43" },
      target: { version: "1.6.0-beta.44" },
    }
  );
  assert.equal(recoveredUpdate.status, "update_complete");
  assert.equal(recoveredUpdate.lifecycle_progress.status, "complete");
  assert.equal(recoveredUpdate.lifecycle_progress.current_step, 6);
  assert.equal(recoveredUpdate.current_version, "1.6.0-beta.44");

  const failedRestart = failLifecycleProgress(
    createLifecycleProgress("restart", 3, "2026-11-01T08:01:10.000Z"),
    "2026-11-01T08:01:12.000Z"
  );
  const recoveredRestart = projectContinuityOperation(
    {
      operation_id: "p441-recovered-restart",
      current_version: "1.6.0-beta.44",
      lifecycle_progress: failedRestart,
    },
    {
      operation_id: "p441-recovered-restart",
      transaction_kind: "restart_only",
      state: "ROLLED_BACK_HEALTHY",
      restart_attempted: true,
      source: { version: "1.6.0-beta.44" },
      target: { version: "1.6.0-beta.44" },
      first_failure: {
        stage: "restart_handoff",
        check: "restart_runner_failed",
        message: "Restart runner stopped.",
        at: "2026-11-01T08:01:12.000Z",
      },
    }
  );
  assert.equal(recoveredRestart.status, "restart_complete");
  assert.equal(recoveredRestart.lifecycle_progress.status, "complete");
  assert.equal(recoveredRestart.lifecycle_progress.current_step, 3);
  assert.equal(recoveredRestart.current_version, "1.6.0-beta.44");
});

test("P441 freezes a failed restart step and completes only the last step", () => {
  let restart = createLifecycleProgress(
    "restart",
    1,
    "2026-11-01T08:00:00.000Z"
  );
  restart = advanceLifecycleProgress(
    restart,
    3,
    "2026-11-01T08:00:10.000Z"
  );
  const failed = failLifecycleProgress(
    restart,
    "2026-11-01T08:00:15.000Z"
  );
  assert.equal(failed.current_step, 3);
  assert.equal(failed.stage, "restarting_and_signing_in");
  assert.equal(failed.status, "failed");
  assert.equal(failed.failed_at, "2026-11-01T08:00:15.000Z");
  assert.throws(() => advanceLifecycleProgress(failed, 3), /not running/);

  const completed = completeLifecycleProgress(restart, "2026-11-01T08:00:16.000Z");
  assert.equal(completed.current_step, 3);
  assert.equal(completed.status, "complete");
});

test("P441 wires the installer verify boundary and both restart runners", () => {
  const installer = readFileSync(
    new URL("../tool_scripts/install_oysterun_update.mjs", import.meta.url),
    "utf8"
  );
  const runner = readFileSync(
    new URL("../tool_scripts/oysterun_update_restart_runner.mjs", import.meta.url),
    "utf8"
  );
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(
    installer,
    /runNpm[\s\S]+advanceLifecycleProgress\(progress, 4\)[\s\S]+verifyRuntime/
  );
  assert.match(runner, /advanceOperationLifecycleProgress\([\s\S]+3[\s\S]+advanceOperationLifecycleProgress\([\s\S]+6/);
  assert.match(
    runner,
    /status: "post_restart_health_failed"[\s\S]+lifecycle_progress: failOperationLifecycleProgressAtStep\([\s\S]+6/
  );
  assert.match(runner, /function failOperationLifecycleProgressAtStep[\s\S]+advanceLifecycleProgress\([\s\S]+status: "running"/);
  assert.equal((runner.match(/lifecycle_progress: failOperationLifecycleProgressAtStep/g) || []).length, 3);
  assert.match(server, /createLifecycleProgress\("update"\)/);
  assert.match(
    server,
    /lifecycle_progress: repairRequested[\s\S]+recoveryOperation\.lifecycle_progress[\s\S]+operationState\.lifecycle_progress,[\s\S]+status: repairRequested \? "preparing_repair" : "preparing_update"/
  );
  assert.match(
    server,
    /catch \(error\) \{[\s\S]+latestOperation = readUpdateOperationState[\s\S]+lifecycle_progress: latestOperation\.lifecycle_progress,[\s\S]+failureCode[\s\S]+lifecycle_progress: failLifecycleProgress/
  );
  assert.match(
    server,
    /function recordUpdateLifecycleDiagnostic[\s\S]+latestOperation = readUpdateOperationState[\s\S]+lifecycle_progress: latestOperation\.lifecycle_progress/
  );
  assert.match(
    server,
    /latestBeforeWrite = readUpdateOperationState[\s\S]+operationBeforeWrite[\s\S]+lifecycle_progress: latestBeforeWrite\.lifecycle_progress/
  );
  assert.match(server, /advanceLifecycleProgress\([\s\S]+operationState\.lifecycle_progress,[\s\S]+5/);
  assert.match(server, /createLifecycleProgress\("restart"\)/);
});
