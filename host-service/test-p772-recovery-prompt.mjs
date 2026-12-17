// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P772 recovery prompt (Owner 2026-12-07): the lifecycle states that still refuse another update,
// Host restart or reinstall offer a prompt for the user's own coding agent: on the page (Copy recovery
// prompt) and as a saved file named by the terminal refusal.

const root = mkdtempSync(join(tmpdir(), "oysterun-p772-prompt-"));
const configDir = join(root, "host");
mkdirSync(configDir, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
test.after(() => rmSync(root, { recursive: true, force: true }));

const {
  buildLifecycleRecoveryPrompt, lifecycleRecoveryPromptApplies, lifecycleRecoveryPromptPath,
  lifecycleRecoveryPromptRefusalText, writeLifecycleRecoveryPrompt,
} = await import("./lifecycle-recovery-prompt.mjs");
const { lifecycleRecoveryExitText } = await import("./host-lifecycle-recovery.mjs");
const { buildLifecycleResult } = await import("./lifecycle-result.mjs");
const { writeUpdateOperationState } = await import("./update-reminder-state.mjs");
const { assertLifecycleOperationAvailable } = await import("./cli/assert-lifecycle-operation-available.mjs");

const update = (extra = {}) => ({ operation_id: "op-u1", transaction_kind: "update_latest_and_restart",
  status: "update_recovery_required", next_safe_action: "export_diagnostics", running: false,
  current_version: "1.6.0-beta.52", target_version: "1.6.0-beta.53",
  recovery_reason: "The update restart runner did not publish a terminal receipt before its bounded lease expired.",
  root_failure: { stage: "restart", check: "service_stop_unproven", code: "p233_service_stop_unproven" }, ...extra });
const restart = (extra = {}) => ({ operation_id: "op-r1", transaction_kind: "restart_only",
  status: "restart_recovery_required", next_safe_action: "export_diagnostics", running: false, current_version: "1.6.0-beta.52",
  recovery_reason: "Oysterun could not confirm which program is the Host.",
  root_failure: { stage: "restart", check: "target_process_identity", code: "p233_target_process_identity" }, ...extra });

const FORBIDDEN = [/do not edit any database or SQLite file directly/i, /do not delete or rewrite Host state, operation records, receipts or credential files/i,
  /do not kill processes by name pattern/i, /bare `npm install -g`/i, /do not print or copy passwords, tokens/i];

test("the prompt states the refusal, where to look, the supported commands, what not to do, and asks for a plan and consent", () => {
  for (const [operation, commands, absent] of [
    [update(), [/oysterun service:complete-update \/ oysterun service:repair \/ oysterun service:restore/, /only the one that service:lifecycle-status names/], /oysterun service:restart /],
    [restart(), [/oysterun service:restart +\(continues the unfinished Host restart/], /service:complete-update/],
  ]) {
    const text = buildLifecycleRecoveryPrompt({ operation, configDir, stack: "production", port: 39773 });
    assert.match(text, new RegExp(`Operation: ${operation.operation_id} \\(status ${operation.status}`));
    assert.ok(text.includes(`- Host refusal: ${operation.recovery_reason}`));
    assert.ok(text.includes(`${operation.root_failure.stage} / ${operation.root_failure.check} / ${operation.root_failure.code}`));
    assert.ok(text.includes(`- Host config folder: ${configDir}`));
    assert.ok(text.includes(`- Host logs: ${join(configDir, "logs")} (or run oysterun service:logs)`));
    assert.match(text, /- Lifecycle operation logs: \//);
    assert.match(text, /- Lifecycle operation records and receipts: \//);
    assert.match(text, /Download diagnostic summary/);
    assert.match(text, /oysterun service:lifecycle-status/);
    for (const command of commands) assert.match(text, command);
    assert.doesNotMatch(text, absent);
    for (const rule of FORBIDDEN) assert.match(text, rule);
    assert.match(text, /Explain the cause and your exact plan .* BEFORE you act/);
    assert.match(text, /Act only after I say yes/);
    assert.match(text, /- Stack: production, port 39773\./);
  }
});

test("no secret reaches the prompt", () => {
  const leaky = update({ recovery_reason: "login failed password=hunter2 token: abc.def Authorization=Bearer-xyz " +
    "key sk-ant-api03abcdefghij jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl" });
  const text = buildLifecycleRecoveryPrompt({ operation: leaky, configDir });
  for (const secret of ["hunter2", "abc.def", "Bearer-xyz", "sk-ant-api03abcdefghij", "eyJhbGciOiJIUzI1NiJ9"]) {
    assert.ok(!text.includes(secret), secret);
  }
  assert.match(text, /password=\[redacted\]/);
});

test("only the states without their own way out get a prompt", () => {
  assert.equal(lifecycleRecoveryPromptApplies(update()), true);
  assert.equal(lifecycleRecoveryPromptApplies(restart()), true);
  assert.equal(lifecycleRecoveryPromptApplies(update({ next_safe_action: null })), true);
  for (const next of ["restore_and_restart", "repair_and_restart", "complete_update_and_restart"]) {
    assert.equal(lifecycleRecoveryPromptApplies(update({ next_safe_action: next })), false, next);
  }
  for (const status of ["update_complete", "update_check_failed", "restart_scheduled", "installing"]) {
    assert.equal(lifecycleRecoveryPromptApplies(update({ status })), false, status);
  }
  assert.match(lifecycleRecoveryExitText(update()), /recovery prompt to a coding agent/);
});

test("the prompt is saved privately next to the operation logs and the terminal refusal names it", () => {
  const { path, text } = writeLifecycleRecoveryPrompt({ operation: update(), configDir });
  assert.equal(path, lifecycleRecoveryPromptPath(configDir, "op-u1"));
  assert.ok(path.startsWith(configDir));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(readFileSync(path, "utf8"), text);
  const refusal = lifecycleRecoveryPromptRefusalText({ operation: update(), configDir });
  assert.match(refusal, /A recovery prompt for your coding agent \(Claude Code, Codex or another\) is saved at /);
  assert.ok(refusal.includes(path));
  assert.match(refusal, /Host Preferences > Update > Copy recovery prompt/);
  assert.equal(lifecycleRecoveryPromptRefusalText({ operation: update({ next_safe_action: "restore_and_restart" }), configDir }), "");

  // The terminal lifecycle check (service:update / service:restart) prints the same path.
  writeUpdateOperationState(update({ operation_id: "op-cli" }), { configDir });
  assert.throws(() => assertLifecycleOperationAvailable({ configDir, ancestorPids: [] }), (error) => {
    const saved = lifecycleRecoveryPromptPath(configDir, "op-cli");
    assert.equal(error.code, "oysterun_lifecycle_recovery_required");
    assert.ok(error.message.includes(`is saved at ${saved}`), error.message);
    assert.ok(existsSync(saved));
    assert.equal(statSync(saved).mode & 0o777, 0o600);
    return true;
  });
});

test("the page result and Host Preferences offer Copy recovery prompt next to the diagnostic summary", () => {
  const prompt = buildLifecycleRecoveryPrompt({ operation: update(), configDir });
  const result = buildLifecycleResult({ operation: update(),
    recoveryPlan: { user_action: { kind: "export_diagnostics", label: "Download diagnostic summary", recovery_prompt: prompt } },
    currentVersion: "1.6.0-beta.52" });
  assert.equal(result.headline, "Update needs a manual check.");
  assert.equal(result.action.kind, "export_diagnostics");
  assert.equal(result.action.recovery_prompt, prompt);
  assert.match(result.details.at(-1), /Press Copy recovery prompt and give it to a coding agent on the Host computer/);
  const without = buildLifecycleResult({ operation: update(),
    recoveryPlan: { user_action: { kind: "export_diagnostics", label: "Download diagnostic summary" } }, currentVersion: "1.6.0-beta.52" });
  assert.equal(without.details.at(-1), "Download the diagnostic summary below and check the Host computer.");

  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.equal((server.match(/withLifecycleRecoveryPrompt\(buildHostLifecycleRecoveryPlan\(/g) || []).length, 3);
  assert.match(server, /if \(plan\?\.user_action\?\.kind !== "export_diagnostics" \|\| !operation\?\.operation_id\) return plan;/);
  assert.match(server, /needs recovery before another update or Host restart\. \$\{lifecycleRecoveryExitText\(operation\)\}` \+\n\s+lifecycleRecoveryPromptRefusalText\(/);
  const installer = readFileSync(new URL("./installer-recovery-guidance.mjs", import.meta.url), "utf8");
  assert.match(installer, /lifecycleRecoveryExitText\(operation\) \+ lifecycleRecoveryPromptRefusalText\(\{ operation, configDir \}\)/);
  const page = readFileSync(new URL("../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx", import.meta.url), "utf8");
  for (const id of ["host-update-recovery-prompt-btn", "host-restart-recovery-prompt-btn"]) {
    assert.match(page, new RegExp(`\\{recoveryPromptText \\? <button [^>]*id="${id}" onClick=\\{copyRecoveryPrompt\\}>Copy recovery prompt</button> : null\\}`));
  }
  assert.match(page, /recoveryAction\?\.kind === 'export_diagnostics' && typeof recoveryAction\.recovery_prompt === 'string'/);
  assert.match(page, /navigator\.clipboard\.writeText\(recoveryPromptText\)[\s\S]{0,80}OYSTERUN_RECOVERY_PROMPT_COPIED/);
});
