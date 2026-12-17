// P450: the plain-language result of the latest update or Host restart.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildLifecycleResult, LIFECYCLE_RESULT_SCHEMA } from "./lifecycle-result.mjs";

const progress = (kind, step, status) => ({ schema: "oysterun.lifecycle_progress.v1", kind, current_step: step,
  total_steps: kind === "update" ? 6 : 3, stage: "x", status, stage_started_at: "2026-11-01T00:00:00Z" });
const update = (extra = {}) => ({ operation_id: "op-1", transaction_kind: "update_latest_and_restart", running: false,
  current_version: "1.6.0-beta.43", target_version: "1.6.0-beta.44", updated_at: "2026-11-01T00:00:00Z", ...extra });
const receipt = (extra = {}) => ({ operation_id: "op-1", source: { version: "1.6.0-beta.43" }, target: { version: "1.6.0-beta.44" }, ...extra });

test("P450 a successful update is one success result shown after sign-in", () => {
  const result = buildLifecycleResult({ operation: update({ status: "update_complete", restart_attempted: true,
    lifecycle_progress: progress("update", 6, "complete") }), receipt: receipt({ restart_attempted: true }), currentVersion: "1.6.0-beta.44" });
  assert.equal(result.schema, LIFECYCLE_RESULT_SCHEMA);
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.severity, "success");
  assert.equal(result.headline, "Update complete");
  assert.equal(result.current_version, "1.6.0-beta.44");
  assert.equal(result.notice_after_sign_in, true);
});

test("P450 a failure before the restart stays in the overlay and says nothing changed", () => {
  const result = buildLifecycleResult({ operation: update({ status: "rolled_back", restart_attempted: false,
    lifecycle_progress: progress("update", 3, "failed"), root_failure: { check: "installer_spawn_failed",
      message: "npm ERR! request to registry failed with E502" } }),
  receipt: receipt({ restart_attempted: false, first_failure: { check: "installer_spawn_failed",
    message: "npm ERR! request to registry failed with E502" } }), currentVersion: "1.6.0-beta.43" });
  assert.equal(result.outcome, "rolled_back");
  assert.equal(result.notice_after_sign_in, false);
  assert.deepEqual(result.failed_step, { number: 3, total: 6, stage: "x", label: "Installing the new version" });
  assert.match(result.summary, /Nothing was changed\. Oysterun 1\.6\.0-beta\.43 is still running\./);
  assert.match(result.details[0], /^Stopped at step 3 of 6: the new version could not be downloaded or installed\.$/);
  assert.doesNotMatch(JSON.stringify(result), /npm ERR|E502/, "M10a keeps the confirmed step copy, not raw npm text");
});

test("P450 a stale confirmed target rejected at step 1 publishes the unchanged result", () => {
  const rejection = "The confirmed update changed. Check for updates and confirm the exact version again.";
  const result = buildLifecycleResult({ operation: update({ status: "update_check_failed", restart_attempted: false,
    lifecycle_progress: progress("update", 1, "failed"),
    root_failure: { check: "stale_target", safe_message: rejection } }), currentVersion: "1.6.0-beta.43" });
  assert.equal(result.outcome, "rolled_back");
  assert.equal(result.headline, "Update did not succeed");
  assert.equal(result.summary, "Nothing was changed. Oysterun 1.6.0-beta.43 is still running.");
  assert.deepEqual(result.failed_step, { number: 1, total: 6, stage: "x", label: "Checking and preparing" });
  assert.equal(result.reason, rejection);
  assert.equal(result.details[0], `Stopped at step 1 of 6: ${rejection}`);
  assert.equal(result.notice_after_sign_in, false);
});

test("P450 only terminal pre-restart failures with no retained recovery claim nothing changed", () => {
  for (const status of ["runtime_identity_failed", "npm_identity_failed"]) {
    const result = buildLifecycleResult({ operation: update({ status, restart_attempted: false,
      lifecycle_progress: progress("update", 1, "failed"), root_failure: { check: status } }),
    currentVersion: "1.6.0-beta.43" });
    assert.equal(result?.summary, "Nothing was changed. Oysterun 1.6.0-beta.43 is still running.", status);
  }
  for (const status of ["disk_preflight_failed", "staging_install_failed", "native_abi_mismatch",
    "runtime_validation_failed", "config_compatibility_failed", "activation_failed", "preparation_failed",
    "failed", "install_failed"]) {
    assert.equal(buildLifecycleResult({ operation: update({ status, restart_attempted: false,
    continuity_path: "/retained", next_safe_action: "repair_and_restart",
    lifecycle_progress: progress("update", 3, "failed") }), currentVersion: "1.6.0-beta.43" }), null,
    `${status} remains on its retained recovery path`);
  }
  assert.equal(buildLifecycleResult({ operation: update({ status: "superseded_reconciled", restart_attempted: false }),
    currentVersion: "1.6.0-beta.43" }), null, "superseded evidence is not a new user result");
});

test("P450 an automatic return to the old version after the restart is a pink result after sign-in", () => {
  const result = buildLifecycleResult({ operation: update({ status: "rolled_back", restart_attempted: true,
    lifecycle_progress: progress("update", 6, "failed") }),
  receipt: receipt({ restart_attempted: true, first_failure: { check: "p233_host_device_id" } }), currentVersion: "1.6.0-beta.43" });
  assert.equal(result.headline, "Update did not succeed. Oysterun went back to 1.6.0-beta.43.");
  assert.equal(result.details[0], "Stopped at step 6 of 6: 1.6.0-beta.44 did not start correctly after the restart.");
  assert.equal(result.details[1], "Your Sessions were restored. The Host is ready to use.");
  assert.equal(result.notice_after_sign_in, true);
});

test("a completed retry with every Session running clears a Session-only problem", () => {
  const result = buildLifecycleResult({ operation: update({ status: "update_complete", restart_attempted: true }),
    receipt: receipt({ target_retention: { failed_check: { stage: "session_qualification", check: "roster_changed" },
      reattach: { status: "completed", not_running: [] } } }), currentVersion: "1.6.0-beta.44" });
  assert.equal(result.headline, "Update complete");
  assert.deepEqual(result.details, ["Your Sessions were restored."]);
});

test("P450 a kept new version lists each Session that did not come back after one re-attach", () => {
  const result = buildLifecycleResult({ operation: update({ status: "update_complete", restart_attempted: true }),
    receipt: receipt({ restart_attempted: true, target_retention: { failed_check: { stage: "session_qualification", check: "restore_incomplete" },
      reattach: { not_running: [{ session_id: "s2", session_name: "Owner Walk Bravo", reason: "provider_runtime_exited" }] } } }),
    currentVersion: "1.6.0-beta.44" });
  assert.equal(result.outcome, "succeeded_with_problem");
  assert.equal(result.headline, "Update complete, with a problem");
  assert.equal(result.summary, "Oysterun 1.6.0-beta.44 is running. Your other Sessions were restored.");
  assert.equal(result.problems[0].session_name, "Owner Walk Bravo");
  assert.equal(result.details[0], "1 Session could not be reconnected: Owner Walk Bravo.");
  assert.match(result.details[1], /tried once more to reconnect Owner Walk Bravo; it is still not running\. Reason: the provider could not resume this Session\./);
});

test("a missing folder remains visible as the reason the Session could not be retried", () => {
  const result = buildLifecycleResult({ operation: update({ status: "update_complete", restart_attempted: true }),
    receipt: receipt({ target_retention: { failed_check: { stage: "session_qualification", check: "restore_incomplete" },
      reattach: { status: "completed", not_running: [{ session_id: "session", session_name: "Missing", reason: "agent_folder_missing" }] } } }) });
  assert.ok(result.details.includes("Oysterun could not reconnect Missing because its folder no longer exists."));
});

test("P450 a restart whose connection check failed is kept and says so", () => {
  const result = buildLifecycleResult({ operation: { operation_id: "op-2", transaction_kind: "restart_only", status: "restart_complete",
    running: false, restart_attempted: true }, receipt: { operation_id: "op-2", source: { version: "1.6.0-beta.43" }, target: { version: "1.6.0-beta.43" },
    target_retention: { failed_check: { stage: "tunnel_qualification", check: "authenticated_path" }, reattach: { not_running: [] } } },
  currentVersion: "1.6.0-beta.43" });
  assert.equal(result.headline, "Host restarted, with a problem");
  assert.equal(result.problems[0].kind, "connection");
});

test("P450 a restart that never started says nothing changed and stays in the overlay", () => {
  const result = buildLifecycleResult({ operation: { operation_id: "op-3", transaction_kind: "restart_only", status: "restart_rejected",
    running: false, restart_attempted: false, lifecycle_progress: progress("restart", 1, "failed"),
    root_failure: { check: "fresh_roster_complete" } }, currentVersion: "1.6.0-beta.43" });
  assert.equal(result.outcome, "not_started");
  assert.equal(result.headline, "Host restart did not start");
  assert.equal(result.summary, "Nothing was changed. The Host is still running and ready to use.");
  assert.equal(result.details[0], "Stopped at step 1 of 3: Saving Session restore state.");
  assert.match(result.details[1], /^Reason: A Session has no complete provider resume history/);
  assert.equal(result.notice_after_sign_in, false);
});

test("P450 a failed automatic return offers the named Go back action", () => {
  const plan = { outcome: "owner_action_required", user_action: { kind: "restore_and_restart", label: "Go back to 1.6.0-beta.43",
    title: "Go back to 1.6.0-beta.43?", confirmation: "c", target_version: "1.6.0-beta.43" } };
  const result = buildLifecycleResult({ operation: update({ status: "rollback_failed", restart_attempted: true,
    lifecycle_progress: progress("update", 6, "failed") }), receipt: receipt({ restart_attempted: true }), recoveryPlan: plan,
  currentVersion: "1.6.0-beta.44" });
  assert.equal(result.outcome, "needs_action");
  assert.equal(result.headline, "Update did not succeed, and Oysterun could not go back to 1.6.0-beta.43 automatically.");
  assert.equal(result.action.label, "Go back to 1.6.0-beta.43");
  assert.match(result.details[1], /Press Go back to 1\.6\.0-beta\.43 in the Update section/);
});

test("P450 a Host restart that needs a manual check offers only the diagnostic summary", () => {
  const plan = { outcome: "owner_action_required", user_action: { kind: "export_diagnostics", label: "Download diagnostic summary" } };
  const result = buildLifecycleResult({ operation: { operation_id: "op-4", transaction_kind: "restart_only",
    status: "restart_recovery_required", running: false, restart_attempted: true },
  receipt: { operation_id: "op-4", source: { version: "v" }, target: { version: "v" }, latest_failure: { check: "p233_sole_listener" } },
  recoveryPlan: plan, currentVersion: "v" });
  assert.equal(result.headline, "Host restart needs a manual check.");
  assert.match(result.details[0], /^Two programs are answering on the Host port, so Oysterun cannot tell which one is the Host\. Oysterun did not change anything automatically\.$/);
  assert.equal(result.action.kind, "export_diagnostics");
});

test("P450 a running or automatically recovering operation has no result yet", () => {
  assert.equal(buildLifecycleResult({ operation: update({ status: "restart_scheduled", running: true }) }), null);
  assert.equal(buildLifecycleResult({ operation: update({ status: "update_recovery_required" }),
    recoveryPlan: { outcome: "automatic_recovery", user_action: null } }), null);
  assert.equal(buildLifecycleResult({ operation: null }), null);
});

test("P450 the status payload carries the result and the Host closes unstarted restarts and retries a stopped update once", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /lifecycle_result: null,/);
  assert.match(server, /payload\.lifecycle_result = buildCurrentLifecycleResult\(operation, payload\.recovery_plan, currentVersion\);/);
  assert.match(server, /status: "update_check_failed", phase: "Update confirmation rejected",[\s\S]*?lifecycle_progress: failLifecycleProgress\(operationState\.lifecycle_progress\)/);
  const closer = server.slice(server.indexOf("function closeUnstartedRestartOperation("), server.indexOf("function startAutomaticUpdateRollbackOnce("));
  assert.match(closer, /receipt\.restart_attempted === true \|\| receipt\.baseline\?\.host\?\.pid !== process\.pid/);
  assert.match(closer, /retireHostRestartRestoreState\(/);
  assert.match(closer, /status: "restart_rejected"/);
  assert.match(closer, /releaseHostRestartLoginGateSafely\(/);
  const automatic = server.slice(server.indexOf("function startAutomaticUpdateRollbackOnce("), server.indexOf("function maybeCloseSupersededOysterunUpdateRecovery("));
  assert.match(automatic, /receipt\.automatic_rollback_attempted_at/);
  assert.match(automatic, /operation\.status !== "update_recovery_required"/);
  assert.match(automatic, /operation\.journal_compatibility/, "a journal failure is never retried automatically");
  // The attempt is durable before the runner starts: a later Host never repeats it.
  assert.ok(automatic.indexOf("automatic_rollback_attempted_at: new Date()") < automatic.indexOf("scheduleContinuityRecovery("));
  assert.match(server, /setInterval\(reconcileInterruptedLifecycleOperation, P450_LIFECYCLE_RECONCILE_INTERVAL_MS\)\.unref\(\);/);
});

test("P450 the re-attach uses only the consumed snapshot of this restart, once, and skips running or changed Sessions", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const reattach = server.slice(server.indexOf("async function reattachRestartSnapshotSessionsOnce("), server.indexOf("async function reconcileHostRestartRestoreOnBoot("));
  assert.match(reattach, /state\.restart_id !== restartId \|\| state\.state !== "consumed"/);
  assert.match(reattach, /if \(state\.reattach\) return state\.reattach;/);
  // P591: the candidate rule lives in restart-reattach-candidates.mjs.
  assert.match(reattach, /reattachConsumedRestartSessions\(\{/);
  const candidates = readFileSync(new URL("./restart-reattach-candidates.mjs", import.meta.url), "utf8");
  for (const reason of ["already_running", "still_starting", "changed_since_snapshot", "exited_after_restore", "not_desired_open"]) {
    assert.match(candidates, new RegExp(`reason: "${reason}"`));
  }
  assert.ok(candidates.indexOf('status: "running"') < candidates.indexOf("await restore(candidates"));
  assert.match(candidates, /sessionManager\.killSession\(row\.session_id\)/);
});

test("P450 an in-process install that outlasts the runner lease is not marked interrupted while this Host owns it", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const owned = server.slice(server.indexOf("const P450_IN_PROCESS_PREPARATION_STATUSES"), server.indexOf("function reconcileOysterunUpdateOperation("));
  assert.match(owned, /"resolving_update", "preparing_update", "preparing_repair", "installing"/);
  assert.match(owned, /operation\.lifecycle_owner_pid === process\.pid/);
  assert.doesNotMatch(owned, /restart_scheduled|restart_runner_started/, "every later step keeps the runner lease");
  assert.match(server, /isRunnerAlive: \(\) => lifecycleRunnerIsAlive\(getConfigDir\(\), operation\.operation_id\) \|\|\s*isLifecycleOwnedByThisHostBeforeRunner\(operation\)/);
});

test("P450 an npm download failure is not reported as a Node.js mismatch (VM-P450 finding)", () => {
  const installer = readFileSync(new URL("../tool_scripts/install_oysterun_update.mjs", import.meta.url), "utf8");
  const match = installer.match(/if \((\/[^\n]*\/i)\.test\(error\?\.message \|\| ""\)\) \{\n\s*failureCode = "native_abi_mismatch";/);
  assert.ok(match, "the ABI classification is present");
  const pattern = new Function(`return ${match[1]};`)();
  const npm502 = "npm warn deprecated prebuild-install@7.1.3: No longer maintained. Please contact the author of the relevant native addon; alternatives are available.\nnpm error code E502";
  assert.equal(pattern.test(npm502), false);
  assert.equal(pattern.test("was compiled against a different Node.js version using NODE_MODULE_VERSION 127"), true);
});

test("P450 with P436: a rollback stopped by the chat database journal offers only Copy recovery prompt", async () => {
  const { buildHostLifecycleRecoveryPlan } = await import("./host-lifecycle-recovery.mjs");
  const operation = { operation_id: "op-j", continuity_path: "/x/continuity-op-j.json", running: false, status: "rollback_failed",
    transaction_kind: "update_latest_and_restart", restart_attempted: true, recovery_prompt: "Continue the retained Oysterun rollback …",
    journal_compatibility: { store: "routec_matrix", status: "failed", code: "p436_journal_checkpoint_busy", reason: "busy" },
    lifecycle_progress: progress("update", 6, "failed") };
  const receipt = { operation_id: "op-j", state: "RECOVERY_REQUIRED", transaction_kind: "update_latest_and_restart", restart_attempted: true,
    automatic_rollback_attempted_at: "2026-11-02T00:00:00Z", first_failure: { check: "p233_host_device_id" },
    source: { version: "1.6.0-beta.43" }, target: { version: "1.6.0-beta.44" } };
  const plan = buildHostLifecycleRecoveryPlan({ operation, continuityReceipt: receipt, runnerAlive: false, restoreAvailability: { available: true } });
  assert.equal(plan.user_action.kind, "restore_and_restart", "the prompt's `oysterun service:restore` still runs this action");
  assert.equal(plan.user_action.web_action, "copy_recovery_prompt");
  const result = buildLifecycleResult({ operation, receipt, recoveryPlan: plan, currentVersion: "1.6.0-beta.44" });
  assert.equal(result.headline, "Update did not succeed, and Oysterun could not go back to 1.6.0-beta.43 automatically.");
  assert.equal(result.action.kind, "copy_recovery_prompt");
  assert.equal(result.action.label, "Copy recovery prompt");
  assert.match(result.action.recovery_prompt, /Continue the retained Oysterun rollback/);
  assert.match(result.details[0], /could not open the chat database, so Oysterun started 1\.6\.0-beta\.44 again\./);
  assert.ok(!/Go back/.test(JSON.stringify(result)), "no Go back");
});

test("P450 with P436: the operation state keeps the recovery prompt and the journal failure", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { writeUpdateOperationState, readUpdateOperationState } = await import("./update-reminder-state.mjs");
  const dir = mkdtempSync(join(tmpdir(), "p450-journal-"));
  try {
    writeUpdateOperationState({ operation_id: "op-j", status: "rollback_failed", recovery_prompt: "line 1\nline 2",
      journal_compatibility: { store: "routec_matrix", status: "failed", code: "c", reason: "r" } }, { configDir: dir });
    const read = readUpdateOperationState({ configDir: dir });
    assert.equal(read.recovery_prompt, "line 1\nline 2");
    assert.deepEqual(read.journal_compatibility, { store: "routec_matrix", status: "failed", code: "c", reason: "r" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P450: belongs_to_current_host is true only for a restart result completed after the current Host process started", () => {
  const started = Date.parse("2026-11-02T10:00:00Z");
  const op = update({ status: "update_complete", restart_attempted: true, updated_at: "2026-11-02T10:05:00Z" });
  const fresh = buildLifecycleResult({ operation: op, receipt: receipt({ restart_attempted: true,
    transitions: [{ state: "CLEANED", at: "2026-11-02T10:01:00Z" }] }), currentVersion: "1.6.0-beta.44", hostStartedAtMs: started });
  assert.equal(fresh.belongs_to_current_host, true);
  assert.equal(fresh.completed_at, "2026-11-02T10:01:00Z", "the receipt's terminal time, not a later rewrite");
  // A plain terminal restart later started a new process: the old result is stale.
  const stale = buildLifecycleResult({ operation: op, receipt: receipt({ restart_attempted: true,
    transitions: [{ state: "CLEANED", at: "2026-11-02T10:01:00Z" }] }), currentVersion: "1.6.0-beta.44",
  hostStartedAtMs: Date.parse("2026-11-02T11:00:00Z") });
  assert.equal(stale.belongs_to_current_host, false);
  const notRestarted = buildLifecycleResult({ operation: { operation_id: "op-x", transaction_kind: "restart_only",
    status: "restart_rejected", running: false, restart_attempted: false, updated_at: "2026-11-02T10:05:00Z" }, hostStartedAtMs: started });
  assert.equal(notRestarted.belongs_to_current_host, false);
});

test("P450: /auth/restart-status says whether the sign-in gate belongs to this Host process's restart", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /current_host_restart: isRestartGateForCurrentHost\(gateStatus\)/);
  const rule = server.slice(server.indexOf("function isRestartGateForCurrentHost("), server.indexOf("function buildCurrentLifecycleResult("));
  assert.match(rule, /releasedAt >= HOST_PROCESS_STARTED_AT_MS/);
  assert.match(rule, /gateStatus\?\.login_blocked !== true/);
});
