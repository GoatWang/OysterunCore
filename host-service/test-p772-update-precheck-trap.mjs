// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildLifecycleRunnerArgs, lifecycleRunnerNeedsResultPath } from "./lifecycle-runner-args.mjs";
import { parseArgs as parseRunnerArgs } from "../tool_scripts/oysterun_update_restart_runner.mjs";
import { buildLifecycleResult } from "./lifecycle-result.mjs";
import { lifecycleRecoveryExitText } from "./host-lifecycle-recovery.mjs";

// P772: an update refused by its pre-restart check could trap the Host: the automatic
// recheck started the runner without --result-path, the runner exited at once, the
// page waited 5 minutes saying nothing was needed, and every exit was refused.

const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const toolchain = { node_path: "/n/bin/node", npm_cli_path: "/n/lib/npm-cli.js", toolchain_identity_digest: "d".repeat(64) };
const base = { runnerScript: "/pkg/tool_scripts/oysterun_update_restart_runner.mjs", operationId: "op-1",
  activePackageRoot: "/pkg", configDir: "/cfg", toolchain, stack: "production", healthUrl: "http://127.0.0.1:1/health" };

test("one builder: an update without a continuity receipt needs --result-path, a continuity recheck does not", () => {
  assert.equal(lifecycleRunnerNeedsResultPath({ transactionKind: "update_latest_and_restart", continuity: false }), true);
  assert.equal(lifecycleRunnerNeedsResultPath({ transactionKind: "update_latest_and_restart", continuity: true }), false);
  assert.equal(lifecycleRunnerNeedsResultPath({ transactionKind: "restart_only", continuity: false }), false);
  assert.throws(() => buildLifecycleRunnerArgs({ ...base, transactionKind: "update_latest_and_restart" }),
    (error) => error.code === "oysterun_lifecycle_runner_arguments" && /--result-path/.test(error.message));
  assert.throws(() => buildLifecycleRunnerArgs({ ...base, transactionKind: "restart_only", stack: null }), /--stack/);
  assert.throws(() => buildLifecycleRunnerArgs({ ...base, transactionKind: "restart_only", flags: { replay: true } }), /Unknown/);
  const recheck = buildLifecycleRunnerArgs({ ...base, transactionKind: "update_latest_and_restart", continuity: true,
    restartId: "r-1", flags: { recheckOnly: true, restoreBeforeRestart: false } });
  assert.deepEqual(recheck, [base.runnerScript, "--transaction-kind", "update_latest_and_restart", "--operation-id", "op-1",
    "--active-package-root", "/pkg", "--config-dir", "/cfg", "--node-bin", "/n/bin/node", "--npm-cli", "/n/lib/npm-cli.js",
    "--identity-digest", "d".repeat(64), "--stack", "production", "--health-url", "http://127.0.0.1:1/health",
    "--restart-id", "r-1", "--recheck-only", "1"]);
  // The runner accepts exactly what the builder produced (the P748 recheck exited here).
  const parsed = parseRunnerArgs(recheck.slice(1));
  assert.equal(parsed.recheck_only, "1");
  assert.equal(parsed.result_path, undefined);
  assert.throws(() => parseRunnerArgs(recheck.slice(1, 5)), /missing required argument: --active-package-root/);
  const update = buildLifecycleRunnerArgs({ ...base, transactionKind: "update_latest_and_restart", resultPath: "/cfg/r.json",
    loginGateId: "g", flags: { rollbackBeforeRestart: true } });
  assert.deepEqual(update.slice(5, 7), ["--result-path", "/cfg/r.json"]);
  assert.deepEqual(update.slice(-4), ["--login-gate-id", "g", "--rollback-before-restart", "1"]);
});

test("every Host launch of the runner uses the shared builder", () => {
  assert.equal((server.match(/runner(?:Script)?: (?:restartRunner|runner)\.runnerScript/g) || []).length, 4);
  assert.equal((server.match(/buildLifecycleRunnerArgs\(\{/g) || []).length, 4);
  // No hand-built runner argument list is left (the installer keeps its own arguments).
  assert.equal((server.match(/^\s+(?:runner|restartRunner)\.runnerScript,$/gm) || []).length, 0);
  assert.equal((server.match(/\[\s*(?:runner|restartRunner)\.runnerScript,/g) || []).length, 0);
  assert.equal((server.match(/"--result-path",/g) || []).length, 1);
  assert.match(server, /join\(REPO_ROOT, "tool_scripts", "install_oysterun_update\.mjs"\),[\s\S]{0,600}"--result-path",\n    resultPath,/);
});

test("a refusal before install or restart ends the operation; the recheck and a runner that never starts do too", () => {
  const close = server.slice(server.indexOf("function closeUnstartedUpdateOperation("), server.indexOf("// P454: an operation still not terminal"));
  for (const proof of ["receipt.operation_root", "receipt.restart_attempted === true", "receipt.restart_id",
    "receipt.baseline?.host?.pid !== process.pid", "digestContinuityPackage(REPO_ROOT) !== receipt.source?.package_tree_sha256",
    "lifecycleRunnerIsAlive(getConfigDir(), operation.operation_id)"]) assert.ok(close.includes(proof), proof);
  assert.match(close, /status: "update_check_failed", phase: "Update did not start"/);
  assert.match(close, /next_safe_action: null,\s*recovery_required_at: null/);
  assert.match(server, /\/\/ P772: nothing was installed or restarted; the refusal ends the operation\.\n    if \(retained\) closeUnstartedUpdateOperation\(failed, retained\);/);
  const reconcile = server.slice(server.indexOf("function maybeCloseSupersededOysterunUpdateRecovery("));
  assert.ok(reconcile.indexOf("closeUnstartedUpdateOperation(operation, receipt)") < reconcile.indexOf('source: "automatic_recheck"'),
    "an unchanged update is closed before any automatic recheck");
  assert.match(server, /if \(restartOnly\) closeUnstartedRestartOperation\(failed, receipt\);\n      else closeUnstartedUpdateOperation\(failed, receipt\);/);
  assert.equal((server.match(/recordRunnerExitBeforeStart\(\{ operationId: /g) || []).length, 4);
  assert.match(server, /current\.status !== "restart_scheduled"\) return;\n  recordContinuityRunnerHandoffFailure/);
});

test("the refusal names the Session and folder, and the page result says nothing changed and what to do", () => {
  // P772 restart addition: the check is one shared function (isMissingSessionFolder).
  assert.match(server, /error\.code === "ENOENT" && isMissingSessionFolder\(row\)/);
  const prepare = server.slice(server.indexOf("function prepareHostContinuity("));
  assert.ok(prepare.indexOf('"agent_folder_missing"') < prepare.indexOf("compareContinuityIdentities(baseline.sessions"),
    "the folder check runs before the identity comparison that reported session_provider");
  const message = 'the folder of Session "notes" (/home/u/agents/notes) no longer exists, so Oysterun cannot keep that Session through the restart. Stop that Session or put the folder back first';
  const result = buildLifecycleResult({ operation: { operation_id: "op-1", transaction_kind: "update_latest_and_restart",
    status: "update_check_failed", running: false, restart_attempted: false, continuity_path: null, next_safe_action: null,
    current_version: "1.6.0-beta.52", target_version: "1.6.0-beta.53",
    lifecycle_progress: { schema: "oysterun.lifecycle_progress.v1", kind: "update", current_step: 2, total_steps: 6, stage: "x", status: "failed" },
    root_failure: { stage: "session_preparation", check: "agent_folder_missing", code: "p233_agent_folder_missing", safe_message: message } },
  currentVersion: "1.6.0-beta.52" });
  assert.equal(result.headline, "Update did not succeed");
  assert.equal(result.summary, "Nothing was changed. Oysterun 1.6.0-beta.52 is still running.");
  assert.equal(result.details[0], `Stopped at step 2 of 6: T${message.slice(1)}.`);
  assert.equal(result.details[1], "You can try Update & Restart again.");
  const early = buildLifecycleResult({ operation: { operation_id: "op-2", transaction_kind: "update_latest_and_restart",
    status: "update_check_failed", running: false, restart_attempted: false, continuity_path: null,
    current_version: "1.6.0-beta.52", target_version: "1.6.0-beta.53",
    root_failure: { check: "runner_exited_before_start", code: "p233_runner_exited_before_start" } }, currentVersion: "1.6.0-beta.52" });
  assert.equal(early.reason, "the background program stopped before it started");
});

test("every refusal of another update, restart or reinstall names a supported way out", () => {
  assert.match(lifecycleRecoveryExitText({ status: "update_recovery_required", next_safe_action: "restore_and_restart" }), /oysterun service:restore$/);
  assert.match(lifecycleRecoveryExitText({ status: "update_recovery_required", next_safe_action: "repair_and_restart" }), /oysterun service:repair$/);
  assert.match(lifecycleRecoveryExitText({ status: "update_recovery_required", next_safe_action: "complete_update_and_restart" }), /oysterun service:complete-update$/);
  assert.match(lifecycleRecoveryExitText({ status: "restart_recovery_required", next_safe_action: "export_diagnostics" }), /oysterun service:restart$/);
  assert.match(lifecycleRecoveryExitText({ status: "update_recovery_required", next_safe_action: "export_diagnostics" }), /diagnostic summary/);
  assert.match(server, /needs recovery before another update or Host restart\. \$\{lifecycleRecoveryExitText\(operation\)\}/);
  const cli = readFileSync(new URL("./cli/assert-lifecycle-operation-available.mjs", import.meta.url), "utf8");
  // P772 recovery prompt: the refusal also names the saved prompt.
  assert.match(cli, /\? ` \$\{lifecycleRecoveryExitText\(operation\)\}\$\{lifecycleRecoveryPromptRefusalText\(\{ operation, configDir \}\)\}`\n\s+: " Wait for it to finish/);
  const installer = readFileSync(new URL("./installer-recovery-guidance.mjs", import.meta.url), "utf8");
  assert.match(installer, /instead of reinstalling\. " \+\n        lifecycleRecoveryExitText\(operation\) \+ lifecycleRecoveryPromptRefusalText\(\{ operation, configDir \}\)\);/);
});
