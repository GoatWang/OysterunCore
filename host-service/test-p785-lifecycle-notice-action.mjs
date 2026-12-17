// P785 (Owner 2026-12-08 A; 2026-12-12 Q1 A): the restart / update result notice shows a button only when the
// person has to do something, decided by the Host in `notice_action` (rows 1–6 of the proposal).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildLifecycleResult, isLastingLifecycleFailure, OPEN_UPDATE_SECTION_LABEL } from "./lifecycle-result.mjs";
import { buildLifecycleRecoveryPrompt } from "./lifecycle-recovery-prompt.mjs";

const progress = (kind, step, status) => ({ schema: "oysterun.lifecycle_progress.v1", kind, current_step: step,
  total_steps: kind === "update" ? 6 : 3, stage: "x", status, stage_started_at: "2026-12-12T00:00:00Z" });
const update = (extra = {}) => ({ operation_id: "op-785", transaction_kind: "update_latest_and_restart", running: false,
  channel: "beta", current_version: "1.6.0-beta.54", target_version: "1.6.0-beta.55", updated_at: "2026-12-12T00:00:00Z", ...extra });
const restart = (extra = {}) => ({ operation_id: "op-785r", transaction_kind: "restart_only", running: false,
  current_version: "1.6.0-beta.54", updated_at: "2026-12-12T00:00:00Z", ...extra });
const receipt = (extra = {}) => ({ operation_id: "op-785", source: { version: "1.6.0-beta.54" }, target: { version: "1.6.0-beta.55" }, ...extra });
const promptOptions = { configDir: "/Users/someone/.oysterun-task", stack: "r1207p785v", port: 9486 };
const SECRET_SHAPES = /sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|eyJ[A-Za-z0-9_-]{10,}\.|(?:password|token|secret)\s*[=:]\s*(?!\[redacted\])\S|Bearer\s+(?!\[redacted\])\S/i;

const updateRolledBack = (check, extra = {}) => buildLifecycleResult({
  operation: update({ status: "rolled_back", restart_attempted: false, lifecycle_progress: progress("update", 1, "failed"),
    root_failure: { check, ...extra } }),
  receipt: receipt({ restart_attempted: false, first_failure: { check, ...extra } }),
  currentVersion: "1.6.0-beta.54", recoveryPromptOptions: promptOptions });

test("rows 1 and 2: a successful update or Host restart has no button", () => {
  const updated = buildLifecycleResult({ operation: update({ status: "update_complete", restart_attempted: true }),
    receipt: receipt({ restart_attempted: true }), currentVersion: "1.6.0-beta.55", recoveryPromptOptions: promptOptions });
  assert.equal(updated.outcome, "succeeded");
  assert.equal(updated.notice_action, null);
  const restarted = buildLifecycleResult({ operation: restart({ status: "restart_complete", restart_attempted: true }),
    receipt: { operation_id: "op-785r", source: { version: "1.6.0-beta.54" }, target: { version: "1.6.0-beta.54" } },
    currentVersion: "1.6.0-beta.54", recoveryPromptOptions: promptOptions });
  assert.equal(restarted.headline, "Host restarted");
  assert.equal(restarted.notice_action, null);
});

test("row 3a: a lasting cause after a safe stop offers Copy recovery prompt with the P772 content rules", () => {
  for (const check of ["disk_preflight_failed", "memory_preflight_failed", "native_abi_mismatch", "node_identity",
    "config_compatibility_failed", "service_definition"]) {
    const result = updateRolledBack(check);
    assert.equal(result.outcome, "rolled_back", check);
    assert.equal(result.notice_action?.kind, "copy_recovery_prompt", check);
    assert.equal(result.notice_action.label, "Copy recovery prompt");
    const prompt = result.notice_action.recovery_prompt;
    assert.match(prompt, /did not succeed\. The Host put everything back and is running; trying again will fail the same way/);
    assert.match(prompt, new RegExp(`Reason: ${result.reason.charAt(0).toUpperCase()}`), "the exact reason");
    assert.match(prompt, /## Where to look\n- Host config folder: \/Users\/someone\/\.oysterun-task\n- Host logs: /);
    assert.match(prompt, /Diagnostic summary: Host Preferences > Update > Download diagnostic summary/);
    assert.match(prompt, /oysterun service:lifecycle-status/);
    assert.match(prompt, /oysterun service:update --channel beta   \(only after the cause is fixed and I agree/);
    assert.match(prompt, /## Do not\n- Do not edit any database or SQLite file directly/);
    assert.match(prompt, /Explain the cause and your exact plan .* BEFORE you act\./);
    assert.match(prompt, /Act only after I say yes/);
    assert.match(prompt, /Stack: r1207p785v, port 9486\./);
    assert.doesNotMatch(prompt, SECRET_SHAPES, `${check}: no secret`);
  }
  // Node/npm identity checks before the update started; a deleted Session folder stops a Host restart.
  for (const status of ["runtime_identity_failed", "npm_identity_failed"]) {
    const result = buildLifecycleResult({ operation: update({ status, restart_attempted: false,
      lifecycle_progress: progress("update", 1, "failed"), root_failure: { check: status } }),
    currentVersion: "1.6.0-beta.54", recoveryPromptOptions: promptOptions });
    assert.equal(result.notice_action?.kind, "copy_recovery_prompt", status);
  }
  const folder = buildLifecycleResult({ operation: restart({ status: "restart_rejected", restart_attempted: false,
    lifecycle_progress: progress("restart", 1, "failed"),
    root_failure: { check: "agent_folder_missing", safe_message: "Session Bravo's folder /tmp/gone no longer exists." } }),
  currentVersion: "1.6.0-beta.54", recoveryPromptOptions: promptOptions });
  assert.equal(folder.outcome, "not_started");
  assert.equal(folder.notice_action?.kind, "copy_recovery_prompt");
  assert.match(folder.notice_action.recovery_prompt, /Host restart did not succeed/);
  assert.match(folder.notice_action.recovery_prompt, /oysterun service:restart {11}\(only after the cause is fixed and I agree/);
  assert.match(folder.notice_action.recovery_prompt, /Reason: Session Bravo's folder \/tmp\/gone no longer exists\./);
  // A field-and-fix refusal (P659) is a lasting cause too.
  assert.equal(isLastingLifecycleFailure({ failure: { safe_message: "Node changed (field node.path); fix: run oysterun service:install" } }), true);
});

test("row 3a: a recorded secret never reaches the recovery prompt", () => {
  const result = updateRolledBack("config_compatibility_failed",
    { safe_message: "config read failed: token=abc123secretvalue password: hunter2 sk-ABCDEFGHijklmnop" });
  const prompt = result.notice_action.recovery_prompt;
  assert.doesNotMatch(prompt, /abc123secretvalue|hunter2|sk-ABCDEFGHijklmnop/);
  assert.doesNotMatch(prompt, SECRET_SHAPES);
  const direct = buildLifecycleRecoveryPrompt({ ...promptOptions, operation: update({ status: "rolled_back" }), stoppedSafely: true,
    refusal: "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abcdefghijk token=zzz" });
  assert.doesNotMatch(direct, /eyJhbGciOiJIUzI1NiJ9\.|token=zzz/);
});

test("row 3b: a passing cause after a safe stop has no button", () => {
  for (const check of ["staging_install_failed", "roster_reserved", "fresh_snapshot_roster", "fresh_roster_not_ready",
    "runner_lease_expired", "http_status", "interrupted_restart", "installer_spawn_failed"]) {
    const result = updateRolledBack(check);
    assert.equal(result.notice_action, null, check);
  }
  const busy = buildLifecycleResult({ operation: restart({ status: "restart_rejected", restart_attempted: false,
    lifecycle_progress: progress("restart", 1, "failed"), root_failure: { check: "roster_reserved" } }),
  currentVersion: "1.6.0-beta.54", recoveryPromptOptions: promptOptions });
  assert.equal(busy.outcome, "not_started");
  assert.equal(busy.notice_action, null, "two restarts at once");
  const timeLimit = buildLifecycleResult({ operation: update({ status: "rolled_back", restart_attempted: true,
    time_limit_closeout: { limit_minutes: 30 } }), receipt: receipt({ restart_attempted: true }),
  currentVersion: "1.6.0-beta.54", recoveryPromptOptions: promptOptions });
  assert.equal(timeLimit.notice_action, null);
  // After the restart the previous version is back: same rule.
  const back = buildLifecycleResult({ operation: update({ status: "rolled_back", restart_attempted: true,
    lifecycle_progress: progress("update", 6, "failed") }),
  receipt: receipt({ restart_attempted: true, first_failure: { check: "p233_host_device_id" } }),
  currentVersion: "1.6.0-beta.54", recoveryPromptOptions: promptOptions });
  assert.equal(back.notice_action, null);
});

test("row 4: a next step in the Update section opens it", () => {
  const goBack = buildLifecycleResult({ operation: update({ status: "rollback_failed", restart_attempted: true,
    lifecycle_progress: progress("update", 6, "failed") }), receipt: receipt({ restart_attempted: true }),
  recoveryPlan: { outcome: "owner_action_required", user_action: { kind: "restore_and_restart", label: "Go back to 1.6.0-beta.54",
    title: "t", confirmation: "c", target_version: "1.6.0-beta.54" } }, currentVersion: "1.6.0-beta.55", recoveryPromptOptions: promptOptions });
  assert.equal(goBack.outcome, "needs_action");
  assert.deepEqual(goBack.notice_action, { kind: "open_update_section", label: OPEN_UPDATE_SECTION_LABEL });
  assert.equal(OPEN_UPDATE_SECTION_LABEL, "Open Update in Host Preferences");
  const diagnostics = buildLifecycleResult({ operation: restart({ status: "restart_recovery_required", restart_attempted: true }),
    receipt: { operation_id: "op-785r", latest_failure: { check: "p233_sole_listener" } },
    recoveryPlan: { outcome: "owner_action_required", user_action: { kind: "export_diagnostics", label: "Download diagnostic summary" } },
    currentVersion: "1.6.0-beta.54", recoveryPromptOptions: promptOptions });
  assert.equal(diagnostics.outcome, "needs_manual_check");
  assert.deepEqual(diagnostics.notice_action, { kind: "open_update_section", label: OPEN_UPDATE_SECTION_LABEL });
  const mismatch = buildLifecycleResult({ operation: update({ status: "version_mismatch", restart_attempted: true }),
    currentVersion: "1.6.0-beta.53", recoveryPromptOptions: promptOptions });
  assert.equal(mismatch.notice_action.kind, "open_update_section");
});

test("row 5: the failed automatic return keeps Copy recovery prompt (P436, P772 manual check)", () => {
  const journal = buildLifecycleResult({ operation: update({ status: "rollback_failed", restart_attempted: true,
    lifecycle_progress: progress("update", 6, "failed") }), receipt: receipt({ restart_attempted: true }),
  recoveryPlan: { outcome: "owner_action_required", user_action: { kind: "restore_and_restart", label: "Go back",
    web_action: "copy_recovery_prompt", recovery_prompt: "Continue the retained Oysterun rollback …" } },
  currentVersion: "1.6.0-beta.55", recoveryPromptOptions: promptOptions });
  assert.deepEqual(journal.notice_action, { kind: "copy_recovery_prompt", label: "Copy recovery prompt",
    recovery_prompt: "Continue the retained Oysterun rollback …" });
  const prompt = buildLifecycleRecoveryPrompt({ ...promptOptions, operation: restart({ status: "restart_recovery_required" }) });
  const manual = buildLifecycleResult({ operation: restart({ status: "restart_recovery_required", restart_attempted: true }),
    recoveryPlan: { outcome: "owner_action_required", user_action: { kind: "export_diagnostics", label: "Download diagnostic summary",
      recovery_prompt: prompt } }, currentVersion: "1.6.0-beta.54", recoveryPromptOptions: promptOptions });
  assert.equal(manual.notice_action.kind, "copy_recovery_prompt");
  assert.equal(manual.notice_action.recovery_prompt, prompt);
  assert.doesNotMatch(prompt, SECRET_SHAPES);
});

test("row 6: a success with a Session that did not come back keeps the pink notice without a button", () => {
  const result = buildLifecycleResult({ operation: restart({ status: "restart_complete", restart_attempted: true }),
    receipt: { operation_id: "op-785r", source: { version: "1.6.0-beta.54" }, target: { version: "1.6.0-beta.54" },
      target_retention: { failed_check: { stage: "session_qualification", check: "restore_incomplete" },
        reattach: { not_running: [{ session_id: "s2", session_name: "Bravo", reason: "provider_runtime_exited" }] } } },
    currentVersion: "1.6.0-beta.54", recoveryPromptOptions: promptOptions });
  assert.equal(result.outcome, "succeeded_with_problem");
  assert.equal(result.severity, "error");
  assert.equal(result.notice_action, null);
});

test("without the Host's prompt options a lasting cause has no prompt and so no button; the server passes them", () => {
  const result = buildLifecycleResult({ operation: update({ status: "rolled_back", restart_attempted: false,
    root_failure: { check: "disk_preflight_failed" } }), currentVersion: "1.6.0-beta.54" });
  assert.equal(result.notice_action, null);
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /recoveryPromptOptions: \{ configDir: getConfigDir\(\), stack: getActiveStackName\(\), port: PORT \}/);
});
