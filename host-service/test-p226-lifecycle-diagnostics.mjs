// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  appendLifecycleDiagnostic,
  createLifecycleDiagnosticSummary,
  preserveLifecycleRootFailure,
  pruneLifecycleOperationLogs,
  recordLifecycleTerminalOutcome,
  sanitizeLifecycleDiagnostic,
} from "./lifecycle-diagnostics.mjs";
import {
  readUpdateOperationState,
  writeUpdateOperationState,
} from "./update-reminder-state.mjs";

test("P226 preserves the first cause and separate rollback/recovery/cleanup outcomes", () => {
  let summary = createLifecycleDiagnosticSummary({ attemptId: "attempt-1" });
  summary = preserveLifecycleRootFailure(summary, {
    stage: "transitional_preflight",
    check: "source_definition_integrity",
    code: "service_definition_concurrently_modified",
    safe_message: "The background service definition changed during the update.",
    observed_at: "2026-09-14T01:00:00.000Z",
  });
  summary = preserveLifecycleRootFailure(summary, {
    stage: "rollback",
    check: "package_restore",
    code: "rollback_failed",
    safe_message: "A later failure must not replace the first cause.",
    observed_at: "2026-09-14T01:00:01.000Z",
  });
  summary = recordLifecycleTerminalOutcome(summary, "rollback", {
    result: "passed",
    code: "prior_package_and_definition_restored",
    safe_message: "The prior version was restored.",
  });
  summary = recordLifecycleTerminalOutcome(summary, "recovery", {
    result: "not_required",
    code: "none",
    safe_message: "No further recovery is required.",
  });
  summary = recordLifecycleTerminalOutcome(summary, "cleanup", {
    result: "passed",
    code: "operation_root_removed",
    safe_message: "Temporary update files were removed.",
  });

  assert.equal(summary.root_failure.check, "source_definition_integrity");
  assert.equal(summary.rollback_result.result, "passed");
  assert.equal(summary.recovery_result.result, "not_required");
  assert.equal(summary.cleanup_result.result, "passed");
});

test("P226 structured diagnostics are ordered, bounded, redacted, and debug-gated", () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-p226-diagnostics-"));
  try {
    let summary = createLifecycleDiagnosticSummary({ attemptId: "attempt-debug" });
    for (let index = 0; index < 260; index += 1) {
      ({ summary } = appendLifecycleDiagnostic({
        configDir,
        operationId: "operation-debug",
        summary,
        event: {
          component: "test",
          stage: "package_staging",
          check: `check_${index}`,
          result: "passed",
          code: "ok",
          elapsed_ms: index,
          detail: { message: `token=secret-${index}`, command: "must-not-persist" },
          source_version: "1.0.0",
          target_version: "2.0.0",
          observed_version: "2.0.0",
          runtime_identity_digest: "a".repeat(64),
          source_service_definition_digest: "b".repeat(64),
          target_service_definition_digest: "c".repeat(64),
          observed_service_definition_digest: "c".repeat(64),
          restart_attempted: false,
        },
        debugEnabled: false,
        debugOutput: "authorization=Bearer should-not-appear",
      }));
    }
    assert.equal(summary.event_count, 252);
    assert.equal(summary.truncated_event_count, 8);
    for (const event of [
      { stage: "replacement_validation", check: "first_cause", result: "failed", code: "target_failed" },
      { stage: "rollback", check: "rollback_result", result: "passed", code: "restored" },
      { stage: "recovery", check: "recovery_result", result: "not_required", code: "none" },
      { stage: "cleanup", check: "cleanup_result", result: "passed", code: "removed" },
    ]) {
      ({ summary } = appendLifecycleDiagnostic({
        configDir, operationId: "operation-debug", summary,
        event: { component: "test", ...event, detail: {}, restart_attempted: false },
      }));
    }
    assert.equal(summary.event_count, 256);
    const rows = readFileSync(
      join(configDir, "operation_logs", "lifecycle-operation-debug.jsonl"),
      "utf8"
    ).trim().split("\n").map(JSON.parse);
    assert.equal(rows.length, 256);
    assert.deepEqual(rows.map((row) => row.sequence), [...Array(256)].map((_, i) => i + 1));
    assert.doesNotMatch(JSON.stringify(rows), /secret-|should-not-appear|must-not-persist/);

    ({ summary } = appendLifecycleDiagnostic({
      configDir,
      operationId: "operation-debug-on",
      summary: createLifecycleDiagnosticSummary({ attemptId: "attempt-on" }),
      event: {
        component: "test",
        stage: "initial_preflight",
        check: "child",
        result: "failed",
        code: "child_failed",
        elapsed_ms: 2,
        detail: { message: "password=hunter2" },
        restart_attempted: false,
      },
      debugEnabled: true,
      debugOutput: `stdout token=abc ${"x".repeat(40 * 1024)}`,
    }));
    const debugRow = JSON.parse(readFileSync(
      join(configDir, "operation_logs", "lifecycle-operation-debug-on.jsonl"),
      "utf8"
    ));
    assert.equal(debugRow.debug_output_truncated, true);
    assert.ok(debugRow.debug_output.length <= 32 * 1024);
    assert.doesNotMatch(debugRow.debug_output, /hunter2|token=abc/);
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P226 operation state serialization retains safe diagnostic parity", () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-p226-state-"));
  try {
    const rootFailure = {
      stage: "replacement_validation",
      check: "target_render_equality",
      code: "candidate_definition_mismatch",
      safe_message: "The rendered background service definition did not match the target package.",
      observed_at: "2026-09-14T02:00:00.000Z",
    };
    writeUpdateOperationState({
      operation_id: "operation-state",
      attempt_id: "attempt-state",
      status: "rolled_back",
      running: false,
      restart_attempted: false,
      root_failure: rootFailure,
      rollback_result: { result: "passed", code: "paired_restore_complete", safe_message: "The prior version was restored." },
      recovery_result: { result: "not_required", code: "none", safe_message: "No recovery is required." },
      cleanup_result: { result: "passed", code: "pruned", safe_message: "Temporary files were removed." },
      next_safe_action: "retry_update",
    }, { configDir });
    const observed = readUpdateOperationState({ configDir });
    assert.deepEqual(observed.root_failure, rootFailure);
    assert.equal(observed.rollback_result.code, "paired_restore_complete");
    assert.equal(observed.restart_attempted, false);
    assert.equal(observed.next_safe_action, "retry_update");
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P226 shared redactor removes credential forms and raw paths", () => {
  const value = sanitizeLifecycleDiagnostic(
    'https://user:pass@example.test token=abc Authorization: Bearer xyz cookie=q {"token":"TOPSECRET","password":"PW","access_token":"LEAK1","client_secret":"LEAK2","refreshToken":"LEAK3","api_key":"LEAK4","credential":"LEAK5"} /Users/private/config.json /opt/private/tool/bin'
  );
  assert.doesNotMatch(value, /user:pass|token=abc|Bearer xyz|cookie=q|TOPSECRET|"PW"|LEAK[1-5]|\/Users\/private/);
  assert.doesNotMatch(value, /\/opt\/private/);
});

test("P226 retention protects active evidence and prunes completed operation bounds", () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-p226-retention-"));
  try {
    for (let index = 0; index < 23; index += 1) {
      appendLifecycleDiagnostic({
        configDir,
        operationId: `operation-${index}`,
        summary: createLifecycleDiagnosticSummary({ attemptId: `attempt-${index}` }),
        event: {
          component: "test",
          stage: "cleanup",
          check: "retention",
          result: "passed",
          code: "ok",
          elapsed_ms: 0,
          detail: {},
          restart_attempted: false,
        },
      });
      writeFileSync(
        join(configDir, "operation_logs", `oysterun-update-operation-${index}-preparation.json`),
        "{}\n"
      );
    }
    writeFileSync(join(configDir, "operation_logs", "oysterun-update-operation-0-repair-2.log"), "repair\n");
    writeFileSync(join(configDir, "operation_logs", "oysterun-restore_and_restart-operation-0.log"), "restore\n");
    const result = pruneLifecycleOperationLogs({
      configDir,
      protectedOperationIds: ["operation-0"],
      maxCompletedOperations: 20,
    });
    assert.equal(result.pruned.length, 2);
    assert.equal(result.retained_completed, 20);
    assert.doesNotThrow(() => readFileSync(
      join(configDir, "operation_logs", "lifecycle-operation-0.jsonl")
    ));
    assert.doesNotThrow(() => readFileSync(
      join(configDir, "operation_logs", "oysterun-update-operation-0-preparation.json")
    ));
    assert.doesNotThrow(() => readFileSync(
      join(configDir, "operation_logs", "oysterun-update-operation-0-repair-2.log")
    ));
    assert.doesNotThrow(() => readFileSync(
      join(configDir, "operation_logs", "oysterun-restore_and_restart-operation-0.log")
    ));
    writeFileSync(join(configDir, "operation_logs", "oysterun-update-restart-2026-09-01T00-00-00.log"), "old\n");
    writeFileSync(join(configDir, "operation_logs", "host-restart-restore-2026-09-01T00-00-00.log"), "old\n");
    writeFileSync(join(configDir, "operation_logs", "oysterun-recovery-completed-restart-old-op.json"), "{}\n");
    const standalone = pruneLifecycleOperationLogs({
      configDir, protectedOperationIds: ["operation-0"], maxBytes: 0,
    });
    assert.ok(standalone.pruned.includes("oysterun-update-restart-2026-09-01T00-00-00.log"));
    assert.ok(standalone.pruned.includes("host-restart-restore-2026-09-01T00-00-00.log"));
    assert.ok(!standalone.pruned.includes("oysterun-recovery-completed-restart-old-op.json"));
    assert.doesNotThrow(() => readFileSync(join(configDir, "operation_logs", "oysterun-recovery-completed-restart-old-op.json")));
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P226 server and terminal projections share safe failure, restart, and outcome fields", () => {
  const server = readFileSync("host-service/server.mjs", "utf8");
  const cli = readFileSync("host-service/cli/run-host-lifecycle.mjs", "utf8");
  for (const field of [
    "root_failure",
    "restart_attempted",
    "rollback_result",
    "recovery_result",
    "cleanup_result",
  ]) {
    assert.match(server, new RegExp(field));
    assert.match(cli, new RegExp(field));
  }
  assert.match(server, /debug_host_artifact_writes_enabled/);
  assert.match(
    server,
    /attempt_id: operationState\.attempt_id,[\s\S]*diagnostic_summary: operationState\.diagnostic_summary/
  );
  assert.match(
    server,
    /new Set\(\["passed", "compatible"\]\)\.has\([\s\S]*configuration_status/
  );
  assert.match(server, /result: "failed",[\s\S]*detail: \{ message: failure\.safe_message \}/);
  assert.match(server, /lifecycleDiagnostics\.find\(\(entry\) => entry\.result === "failed"\)/);
});
