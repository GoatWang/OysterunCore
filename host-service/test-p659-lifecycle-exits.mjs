// P659 (E4 row 3): lifecycle exits and outcome checks.
// D10 a Host whose package folder was replaced under it is accepted by PID +
//     command line + start time (C12); a reused PID is not.
// D13 every blocking operation state names itself and its first failure, and
//     has the tested time-limit exit (C9).
// D14 Session continuity is judged by the Oysterun-owned identity and the
//     outcome (listed, alive, ready, history kept), never by provider ids (C25).
// Stale PID files after a reboot (D10) and the connector retry (D15) keep
// their own tests: test-p494-stale-host-pid.mjs, test-p652-stale-host-pid-reuse.mjs,
// test-p656-credential-refresh-retry.mjs.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertLifecycleOperationAvailable, timedOutOperationAllowsMissingDefinitionInstall } from "./cli/assert-lifecycle-operation-available.mjs";
import { isUpdateOperationBlocking, writeUpdateOperationState } from "./update-reminder-state.mjs";
import { evaluateLifecycleTimeLimitSelfCheck, isLifecycleOperationOverTimeLimit, timedOutLifecycleOutcome } from "./lifecycle-time-limit.mjs";
import { buildLifecycleResult } from "./lifecycle-result.mjs";
import { readFileSync } from "node:fs";
import { assertRunningHostNodeCompatible, compareContinuityIdentities, qualifyContinuitySessions } from "./lifecycle-continuity.mjs";
import * as hostProcessIdentity from "./host-process-identity.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const commonPath = join(root, "tool_scripts", "oysterun_service_common.sh");

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function startProcessIn(t, cwd, script) {
  mkdirSync(cwd, { recursive: true });
  const child = spawn(process.execPath, [script], { cwd, stdio: "ignore" });
  t.after(() => { try { child.kill("SIGKILL"); } catch {} });
  await sleep(300);
  return child;
}

// linuxDeleted: report the cwd the way Linux /proc does for a removed folder
// ("<path> (deleted)"); macOS lsof keeps printing the old path string.
function identityCheck(dir, pid, expectedCwd, originFile, { linuxDeleted = false } = {}) {
  const stub = linuxDeleted ? `process_cwd_for_pid(){ printf '%s (deleted)\\n' ${JSON.stringify(expectedCwd)}; }` : "";
  return spawnSync("/bin/bash", ["-c", `set -euo pipefail
source "$COMMON_PATH"
${stub}
HOST_ORIGIN_FILE=${JSON.stringify(originFile)}
SERVICE_CONTROL_AUDIT_FILE=${JSON.stringify(join(dir, "service-control.jsonl"))}
verify_current_host_process_identity ${pid} ${JSON.stringify(expectedCwd)}`], {
    cwd: root, encoding: "utf8", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C", COMMON_PATH: commonPath, HOME: dir },
  });
}

function writeOrigin(path, pid, startedAt) {
  writeFileSync(path, `key\tvalue\nstarted_at_utc\t${startedAt}\nhost_pid\t${pid}\n`);
}

const utcSeconds = (date) => `${date.toISOString().slice(0, 19)}Z`;

test("D10/C12 package folder replaced under the running Host: recorded Host accepted by PID, command and start time", async (t) => {
  const dir = tempDir(t, "p659-exit-");
  const script = join(dir, "bin", "server.mjs");
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, "setInterval(() => {}, 1000);\n");
  const packageCwd = join(dir, "lib", "node_modules", "oysterun", "host-service");
  const host = await startProcessIn(t, packageCwd, script);
  const origin = join(dir, "host-origin.tsv");
  writeOrigin(origin, host.pid, utcSeconds(new Date(Date.now() + 1000)));

  // Unchanged package: plain cwd equality.
  assert.equal(identityCheck(dir, host.pid, packageCwd, origin).status, 0);
  // `npm i -g oysterun` replaces the folder: the running Host's cwd is gone.
  rmSync(join(dir, "lib", "node_modules", "oysterun"), { recursive: true, force: true });
  mkdirSync(packageCwd, { recursive: true });
  const replacedHere = identityCheck(dir, host.pid, packageCwd, origin);
  assert.equal(replacedHere.status, 0, replacedHere.stderr);
  const replaced = identityCheck(dir, host.pid, packageCwd, origin, { linuxDeleted: true });
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.match(replaced.stdout, /code=package_replaced_under_running_host/);

  // A PID the origin record does not name, or a process that started after
  // the record (a reused PID), is still refused.
  writeOrigin(origin, host.pid + 100000, utcSeconds(new Date(Date.now() + 1000)));
  assert.notEqual(identityCheck(dir, host.pid, packageCwd, origin, { linuxDeleted: true }).status, 0);
  writeOrigin(origin, host.pid, utcSeconds(new Date(Date.now() - 3600_000)));
  assert.notEqual(identityCheck(dir, host.pid, packageCwd, origin, { linuxDeleted: true }).status, 0);
  // A process whose cwd is another existing folder is not this Host.
  const other = await startProcessIn(t, join(dir, "elsewhere"), script);
  writeOrigin(origin, other.pid, utcSeconds(new Date(Date.now() + 1000)));
  assert.notEqual(identityCheck(dir, other.pid, packageCwd, origin).status, 0);
});

// The CLI binds the running Host through host-port-resolution with the same
// rule (VM HP-L D9 2026-11-28: npm renamed the old folder to
// ".oysterun-<random>/host-service (deleted)" before the fix).
test("D10/C12 the CLI Host binding uses the same rule: renamed-and-deleted folder, server.mjs, started before the record", () => {
  const survives = (cwd, command, startUtc, recorded = "2026-11-28T17:45:26.534Z") =>
    hostProcessIdentity.recordedHostSurvivesPackageReplacement(4242, recorded, {
      identity: () => ({ command, cwd }), startUtc: () => startUtc,
    });
  const renamed = "/home/u/.local/npm/lib/node_modules/.oysterun-pFzfrCt5/host-service (deleted)";
  assert.equal(survives(renamed, "node server.mjs", "Sat Nov 28 17:45:24 2026"), true);
  assert.equal(survives("/nonexistent/p659/oysterun/host-service", "node server.mjs", "Sat Nov 28 17:45:24 2026"), true);
  assert.equal(survives(renamed, "node other.mjs", "Sat Nov 28 17:45:24 2026"), false, "not a Host process");
  assert.equal(survives(renamed, "node server.mjs", "Sat Nov 28 17:50:00 2026"), false, "reused PID started after the record");
  assert.equal(survives(tmpdir(), "node server.mjs", "Sat Nov 28 17:45:24 2026"), false, "an existing other folder");
  assert.equal(survives(renamed, "node server.mjs", "Sat Nov 28 17:45:24 2026", null), false, "no recorded start");
});

const START = "2026-11-03T00:00:00.000Z";
const startMs = Date.parse(START);
const rootFailure = { stage: "restart_preflight", check: "service_definition_fields", code: "owned_field_changed",
  safe_message: "refused", observed_at: START };

test("D13/C9 every blocking state names the operation and its first failure, and has a tested exit", (t) => {
  const dir = tempDir(t, "p659-op-");
  const update = (status, extra = {}) => ({ status, transaction_kind: "update_and_restart", running: false, ...extra });
  // Every status that blocks (update-reminder-state isUpdateOperationBlocking):
  // all non-terminal statuses, and terminal ones that still name a recovery action.
  const cases = [
    update("update_recovery_required"), update("update_recovery_unresolved"),
    { status: "restart_recovery_required", transaction_kind: "restart_only", running: false },
    ...["recovery_preflight", "resolving_update", "preparing_update", "preparing_repair", "installing", "prepared_update",
      "restart_scheduled", "restart_runner_started", "restore_runner_started", "restart_schedule_failed",
      "post_restart_health_failed"].map((status) => update(status, { running: true })),
    { status: "restart_scheduled", transaction_kind: "restart_only", running: true },
    update("rolled_back", { next_safe_action: "restore_and_restart" }),
    update("rollback_failed", { next_safe_action: "repair_and_restart" }),
    update("update_complete", { next_safe_action: "complete_update_and_restart" }),
  ];
  // restart_rejected without a recovery action is terminal and never blocks.
  assert.equal(isUpdateOperationBlocking({ operation_id: "x", status: "restart_rejected", next_safe_action: null }), false);
  for (const [index, extra] of cases.entries()) {
    const configDir = join(dir, `case-${index}`);
    mkdirSync(configDir, { recursive: true });
    const operation = { operation_id: `p659-op-${index}`, requested_at: START, updated_at: START,
      current_version: "1.6.0-beta.47", target_version: "1.6.0-beta.48", root_failure: rootFailure, ...extra };
    writeUpdateOperationState(operation, { configDir });
    assert.throws(() => assertLifecycleOperationAvailable({ configDir }), (error) =>
      error.message.includes(`Blocking operation p659-op-${index} (status ${extra.status}`) &&
      error.message.includes("First failure: stage=restart_preflight check=service_definition_fields code=owned_field_changed"),
    extra.status);
    // The exit: past the time limit the operation closes on the healthy state.
    assert.equal(isUpdateOperationBlocking(operation), true, extra.status);
    assert.equal(isLifecycleOperationOverTimeLimit(operation, { nowMs: startMs + 31 * 60_000, limitMs: 30 * 60_000 }), true, extra.status);
    const outcome = timedOutLifecycleOutcome({ operation, runningVersion: "1.6.0-beta.47",
      hostStartedAtMs: startMs + 60_000, serviceUnchanged: true });
    assert.ok(outcome, extra.status);
    assert.equal(isUpdateOperationBlocking({ ...operation, status: outcome.status, running: false, next_safe_action: null }), false,
      `${extra.status} -> ${outcome.status}`);
  }
});

// C9 per blocking status; every blocking status reaches the time-limit exit
// once the Host proves its own state (evaluateLifecycleTimeLimitSelfCheck).
const healthyNotRestarted = { nowMs: startMs + 31 * 60_000, hostHealthy: true, listenerPids: [4242], pid: 4242,
  runningVersion: "1.6.0-beta.47", installedVersion: "1.6.0-beta.47", packageFingerprint: "1:2:3",
  startupPackageFingerprint: "1:2:3", sourceVersion: "1.6.0-beta.47", targetVersion: "1.6.0-beta.48",
  serviceIdentified: true, lifecycleProcessAlive: false, lastActivityAt: START, journalProblem: false };

test("D13/C9 an update that never restarted and cannot prove its definition unchanged ends failed, current Host kept", () => {
  const operation = { operation_id: "p659-unproven", status: "update_recovery_required", running: false,
    transaction_kind: "update_and_restart", requested_at: START, updated_at: START,
    current_version: "1.6.0-beta.47", target_version: "1.6.0-beta.48" };
  assert.equal(evaluateLifecycleTimeLimitSelfCheck(healthyNotRestarted).passed, true);
  const outcome = timedOutLifecycleOutcome({ operation, runningVersion: "1.6.0-beta.47",
    hostStartedAtMs: startMs - 3600_000, serviceUnchanged: false });
  assert.deepEqual(outcome, { status: "rolled_back", restart_attempted: false, kept: "source", service_definition_unproven: true });
  const closed = { ...operation, status: outcome.status, running: false, restart_attempted: false, next_safe_action: null,
    time_limit_closeout: { limit_minutes: 30, kept: outcome.kept, service_definition_unproven: true } };
  assert.equal(isUpdateOperationBlocking(closed), false, "the operation is released");
  const shown = buildLifecycleResult({ operation: closed, currentVersion: "1.6.0-beta.47" });
  assert.equal(shown.headline, "Update did not succeed");
  assert.equal(shown.summary, "Oysterun 1.6.0-beta.47 is still running.", "no claim that nothing changed");
  // The proven case keeps its P450 text.
  const proven = buildLifecycleResult({ operation: { ...closed, time_limit_closeout: { limit_minutes: 30, kept: "source" } },
    currentVersion: "1.6.0-beta.47" });
  assert.equal(proven.summary, "Nothing was changed. Oysterun 1.6.0-beta.47 is still running.");
  // The Host wiring: no "service_definition_unchanged" hold, and a definition
  // whose bytes match neither receipt digest no longer fails service_definition.
  const server = readFileSync(join(here, "server.mjs"), "utf8");
  const block = server.slice(server.indexOf("function lifecycleServiceIdentity("), server.indexOf("function closeTimedOutLifecycleOperation("));
  assert.doesNotMatch(server, /failed_checks\.push\("service_definition_unchanged"\)/);
  assert.match(block, /return \{ identified: true, unchanged: typeof source === "string" && source === digest \};/);
});

// P659 correction 2: macOS, past the time limit, service definition missing.
test("D13/C9 a stuck operation with a missing macOS definition: service:install is its exit, nothing closes without it", (t) => {
  const dir = tempDir(t, "p659-missing-def-");
  const operation = { operation_id: "p659-missing", status: "update_recovery_required", running: false,
    transaction_kind: "update_and_restart", requested_at: START, updated_at: START, lifecycle_owner_pid: 4242,
    current_version: "1.6.0-beta.47", target_version: "1.6.0-beta.48", root_failure: rootFailure };
  const allows = (extra = {}, options = {}) => timedOutOperationAllowsMissingDefinitionInstall({ ...operation, ...extra }, {
    configDir: dir, currentHostPid: 4242, nowMs: startMs + 31 * 60_000, limitMs: 30 * 60_000,
    runnerAlive: () => false, processState: () => "absent", ...options });
  assert.equal(allows(), true);
  assert.equal(allows({}, { nowMs: startMs + 29 * 60_000 }), false, "not past the time limit");
  assert.equal(allows({}, { runnerAlive: () => true }), false, "a live update runner");
  assert.equal(allows({}, { processState: (op, role) => role === "runner" ? "running" : "absent" }), false, "recorded runner still running");
  assert.equal(allows({ lifecycle_owner_pid: 999 }, { processState: () => "running" }), false, "another live lifecycle owner");
  assert.equal(allows({}, { processState: (op, role) => role === "lifecycle_owner" ? "running" : "absent" }), true,
    "the owner is the running Host the install replaces");
  assert.equal(allows({}, { currentHostPid: null }), false, "no identified running Host");

  writeUpdateOperationState(operation, { configDir: dir });
  // Without the install request the operation still blocks (no auto-close: no proof the process belongs to a service).
  assert.throws(() => assertLifecycleOperationAvailable({ configDir: dir }), /Blocking operation p659-missing/);
  const passed = assertLifecycleOperationAvailable({ configDir: dir, missingServiceDefinitionInstallPid: 4242,
    timedOutInstallCheck: (op, options) => allows({}, { currentHostPid: options.currentHostPid }) });
  assert.equal(passed.timed_out_missing_definition_install, true);
  // The shell passes the request only for service:install on a running macOS Host whose definition is absent.
  const common = readFileSync(join(root, "tool_scripts", "oysterun_service_common.sh"), "utf8");
  assert.match(common, /if \[\[ "\$\{service_definition_mode\}" == "install" && -n "\$\{expected_pid\}" \]\] && is_macos &&\n\s+\[\[ ! -e "\$\(launch_agent_plist_path_for_label "\$\{HOST_LABEL\}"\)" \]\]; then\n\s+conflict_args\+=\(--missing-service-definition-install-pid "\$\{expected_pid\}"\)/);
});

function session(id, extra = {}) {
  return {
    session_id: id, provider: "claude", provider_resume_id: `${id}-conv`, provider_thread_id: `${id}-conv`,
    resume_identity_kind: "provider_metadata", adapter_resume_identity_kind: "provider_metadata", adapter_registered: true,
    agent_id: `agent-${id}`, agent_folder: `/agents/${id}`, matrix_binding_host_session_id: id,
    matrix_room_id: `!${id}:oysterun.local`, alive: true, ready: true,
    history_anchors: [{ event_id: `$${id}-1`, sha256: "b".repeat(64) }], ...extra,
  };
}
const restoredAll = (rows) => ({ restored: rows.map((row) => ({ session_id: row.session_id, restored_as_runtime: true, prompt_replay: false })),
  failed: [], skipped: [] });

test("D14/C25 continuity judges the Oysterun Session and the outcome, never provider ids", () => {
  const before = [session("a"), session("never", { provider_resume_id: null, provider_thread_id: null, history_anchors: [], provider_conversation: "none" })];
  // Provider rewrote a resume id; a never-messaged Session gained its first conversation.
  const after = [session("a", { provider_resume_id: "a-rewritten", provider_thread_id: "a-rewritten" }),
    session("never", { provider_resume_id: "first", provider_thread_id: "first", history_anchors: [] })];
  const compared = compareContinuityIdentities(before, after);
  assert.equal(compared.verdict.passed, true);
  assert.deepEqual(compared.provider_evidence.map((row) => [row.session_id, row.changed_fields]),
    [["a", ["provider_resume_id", "provider_thread_id"]], ["never", ["provider_resume_id", "provider_thread_id"]]]);
  assert.equal(qualifyContinuitySessions(before, after, restoredAll(before)).passed, true);
  // Outcomes still decide: not ready, lost history, a different room or folder.
  assert.throws(() => qualifyContinuitySessions(before, [after[0], { ...after[1], ready: false }], restoredAll(before)), { code: "p233_runtime_not_ready" });
  assert.throws(() => qualifyContinuitySessions(before, [{ ...after[0], history_anchors: [] }, after[1]], restoredAll(before)), { code: "p233_history_anchor_changed" });
  assert.throws(() => compareContinuityIdentities(before, [{ ...after[0], matrix_room_id: "!x:oysterun.local" }, after[1]]), /session_matrix_room_id/);
  assert.throws(() => compareContinuityIdentities(before, [{ ...after[0], agent_folder: "/deleted" }, after[1]]), /session_agent_folder/);
  // A Session the user stopped is not in the live roster on either side.
  assert.equal(compareContinuityIdentities([before[0]], [after[0]]).verdict.passed, true);
});

// P659 correction 3 (Verifier D6): Host Preferences Restart, restart --restore-sessions and Update build the
// continuity observation; a running Host started before a same-ABI Node patch change keeps its old executable.
test("D6 correction 3: the continuity observation accepts a running Host on an older same-ABI Node patch", () => {
  const toolchain = { node_abi: process.versions.modules, platform: process.platform, architecture: process.arch,
    node_realpath: "/home/u/.local/node-v22.23.5-linux-x64/bin/node", node_version: "v22.23.5" };
  const runningOldPatch = { versions: { ...process.versions }, platform: process.platform, arch: process.arch,
    execPath: "/home/u/.local/node-v22.23.4-linux-x64/bin/node", version: "v22.23.4" };
  assert.equal(assertRunningHostNodeCompatible({ processInfo: runningOldPatch, toolchain, fix: "FIX" }), true);
  assert.throws(() => assertRunningHostNodeCompatible({ processInfo: { ...runningOldPatch, versions: { modules: "137" } }, toolchain, fix: "curl … --reinstall" }),
    (error) => error.code === "p233_running_node" && /\(field node_abi\); fix: curl … --reinstall/.test(error.message));
  const server = readFileSync(join(root, "host-service", "server.mjs"), "utf8");
  const observation = server.slice(server.indexOf("function buildHostContinuityObservation("), server.indexOf("const host = {", server.indexOf("function buildHostContinuityObservation(")));
  assert.match(observation, /assertRunningHostNodeCompatible\(\{ toolchain, fix: nodeNpmRuntimeReinstallFix\(REPO_ROOT\) \}\)/);
  assert.doesNotMatch(observation, /realpathSync\(process\.execPath\)/);
  // Every server-path refresh writes the same runtime_identity_refresh record as the shell path (finding 5).
  const loader = server.slice(server.indexOf("function loadActiveHostLifecycleToolchainBundle("), server.indexOf("function recordRuntimeIdentityRefresh("));
  assert.match(loader, /if \(bundle\.refreshed_fields\?\.length\) recordRuntimeIdentityRefresh\(bundle\.refreshed_fields\);/);
  assert.match(server, /action: "runtime_identity_refresh",\n\s+outcome: "done",\n\s+detail: `fields=\$\{fields\.join\(","\)\}`/);
});

test("correction 3 finding 4: Host Preferences shows the refusal's field and fix, as the CLI prints them", async () => {
  const { buildLifecycleResult } = await import("./lifecycle-result.mjs");
  const base = { operation_id: "p659-ui", transaction_kind: "restart_only", status: "restart_rejected", running: false,
    restart_attempted: false, current_version: "1.6.0-beta.47", lifecycle_progress: { status: "failed", current_step: 1, stage: "saving" } };
  const node = buildLifecycleResult({ operation: { ...base, root_failure: { stage: "restart_preflight", check: "running_node", code: "p233_running_node",
    safe_message: "Running Host Node has a different compatibility level than the persisted Node runtime (field node_abi); fix: curl -fsSL https://oysterun.com/install.sh | bash -s -- --channel beta --reinstall",
    observed_at: START } }, currentVersion: "1.6.0-beta.47" });
  const shown = JSON.stringify(node);
  assert.match(shown, /field node_abi/);
  assert.match(shown, /curl -fsSL https:\/\/oysterun\.com\/install\.sh \| bash -s -- --channel beta --reinstall/);
  assert.doesNotMatch(shown, /could not save which Sessions to restore/);
  const owned = JSON.stringify(buildLifecycleResult({ operation: { ...base, root_failure: { stage: "restart_preflight", check: "service_definition",
    code: "p226", safe_message: "P226_CHECK stage=full_preflight check=service_definition_fields result=failed code=owned_field_changed fields=WorkingDirectory", observed_at: START } },
    currentVersion: "1.6.0-beta.47" }));
  assert.match(owned, /fields WorkingDirectory\)\. Fix: run oysterun service:install/);
});

test("correction 3 finding 3: Linux service:install on a running Host replaces it (stop, then start)", () => {
  const install = readFileSync(join(root, "tool_scripts", "install_oysterun_launch_agents.sh"), "utf8");
  const linux = install.slice(install.indexOf("if ! is_macos; then"), install.indexOf("local plist_path=\"\""));
  assert.match(linux, /if \[\[ -n "\$\{running_host_pid\}" \]\]; then[\s\S]*stop_oysterun\.sh" "\$\{start_args\[@\]\}"[\s\S]*start_oysterun\.sh" "\$\{start_args\[@\]\}"/);
});
