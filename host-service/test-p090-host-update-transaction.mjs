// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readUpdateOperationState,
  writeUpdateOperationState,
} from "./update-reminder-state.mjs";
import { sanitizeUpdateDiagnostic } from "../tool_scripts/install_oysterun_update.mjs";

const repoRoot = join(import.meta.dirname, "..");
const read = (path) => readFileSync(join(repoRoot, path), "utf8");
const server = read("host-service/server.mjs");
const installer = read("tool_scripts/install_oysterun_update.mjs");
const restartRunner = read("tool_scripts/oysterun_update_restart_runner.mjs");
const common = read("tool_scripts/oysterun_service_common.sh");
const launchAgent = read("tool_scripts/install_oysterun_launch_agents.sh");
const start = read("tool_scripts/start_oysterun.sh");
const runHost = read("tool_scripts/run_oysterun_host.sh");
const manifest = read("tool_scripts/oysterun_npm_package_manifest.mjs");

const scheduleStart = server.indexOf("async function scheduleOysterunPackageUpdate");
const scheduleEnd = server.indexOf("function scheduleHostRestart", scheduleStart);
assert.ok(scheduleStart >= 0 && scheduleEnd > scheduleStart);
const schedule = server.slice(scheduleStart, scheduleEnd);
const at = (needle) => {
  const index = schedule.indexOf(needle);
  assert.ok(index >= 0, `missing update transaction marker: ${needle}`);
  return index;
};

const identityAt = at("toolchain = loadActiveHostLifecycleToolchainBundle()");
const networkAt = at("await checkOysterunNpmBetaUpdate()");
const installerSpawnAt = at("preparationChild = spawn(toolchain.node_path");
const preparationWaitAt = at("await new Promise((resolvePreparation");
const restoreAt = at('"host_preferences_update_restart"');
const handoffAt = at("restartHandoff = createHostRestartHandoff()");
const loginGateAt = at("restartLoginGate = activateHostRestartLoginGate({");
const restartSpawnAt = at("const restartRunnerArgs = buildRestartRunnerArgs({");
assert.ok(identityAt < networkAt, "runtime/npm identity must fail before registry network");
assert.ok(networkAt < installerSpawnAt && installerSpawnAt < preparationWaitAt);
assert.ok(preparationWaitAt < restoreAt, "P076 restore must follow successful preparation");
assert.ok(restoreAt < handoffAt && handoffAt < loginGateAt);
assert.ok(loginGateAt < restartSpawnAt, "restart must follow the real login gate handoff");
assert.match(schedule, /login_gate_activated: false/);
assert.match(schedule, /restore_snapshot_created: false/);
assert.match(schedule, /status: "runtime_identity_failed"|runtime_identity_failed/);
assert.match(schedule, /status: "restart_scheduled"/);
assert.doesNotMatch(schedule, /spawn\("bash"/);
assert.doesNotMatch(schedule, /spawn\("npm"|spawnSync\("npm"/);
assert.match(schedule, /"--retain-for-restart",\s*"1"/);
assert.match(
  schedule,
  /repairRequested\s*\?\s*\["--force-reinstall",\s*"1"\]/
);
assert.match(schedule, /retainedPreparationResult\.status !== "activation_pending_restart"/);
assert.match(schedule, /rollbackBeforeRestart: true/);

assert.match(installer, /runNpm\(identity/);
assert.match(installer, /identity\.node_path, \[identity\.npm_cli_path/);
assert.match(installer, /buildNodeNpmChildEnvironment/);
assert.match(installer, /toolchain_identity_digest !== args\.identity_digest/);
assert.doesNotMatch(installer, /run\("npm"/);
assert.doesNotMatch(installer, /spawnSync\("npm"/);
assert.match(installer, /status: retainForRestart\s*\? "activation_pending_restart"/);
assert.match(installer, /sanitizeUpdateDiagnostic/);
assert.match(restartRunner, /runService\("service:restart"\)/);
assert.match(restartRunner, /status: "post_restart_health_failed"/);
assert.match(restartRunner, /status: "rolled_back"/);
assert.match(restartRunner, /status: "rollback_failed"/);
assert.match(restartRunner, /getHostRestartRestoreStatePath/);
assert.match(restartRunner, /previous package rollback root is missing/);
assert.doesNotMatch(restartRunner, /spawnSync\("npm"|spawn\("npm"/);
assert.match(server, /must not contain embedded credentials/);
const sanitized = sanitizeUpdateDiagnostic(
  "https://user:secret@example.invalid token=abc Bearer opaque-value cookie=session"
);
assert.doesNotMatch(sanitized, /user|secret|abc|opaque-value|session/);
assert.match(sanitized, /\[redacted\]/);

const reconcileStart = server.indexOf("function reconcileOysterunUpdateOperation");
const reconcileEnd = server.indexOf("function serializeOysterunUpdateOperation", reconcileStart);
const reconcile = server.slice(reconcileStart, reconcileEnd);
assert.match(reconcile, /detached transaction runner is the only owner/);
assert.doesNotMatch(
  reconcile,
  /status: "update_complete"[\s\S]*operation\.status === "restart_runner_started"/,
  "the replacement Host must not self-complete a runner-owned transaction"
);

assert.match(common, /resolve_host_node_npm_runtime_identity\(\)/);
assert.match(common, /node-npm-runtime-identity\.mjs/);
assert.match(launchAgent, /OYSTERUN_NPM_CLI/);
assert.match(launchAgent, /OYSTERUN_NODE_NPM_IDENTITY_PATH/);
assert.match(start, /load_host_node_npm_lifecycle_bundle verify-persisted/);
assert.match(runHost, /load_host_node_npm_lifecycle_bundle verify-persisted/);
assert.match(manifest, /host-service\/node-npm-runtime-identity\.mjs/);
assert.match(manifest, /docs\/routec\/dev\/host_update_runtime_identity\.md/);
const configDir = mkdtempSync(join(tmpdir(), "oysterun-p090-operation-state-"));
try {
  const written = writeUpdateOperationState(
    {
      status: "preparing_update",
      phase: "Preparing update",
      running: true,
      node_version: "v22.22.2",
      node_abi: "127",
      npm_version: "10.9.7",
      toolchain_identity_digest: "a".repeat(64),
      preparation_result_status: "pending",
      terminal_result_status: "pending",
      operation_cleanup_completed: false,
      rollback_completed: false,
      error_redacted: true,
    },
    { configDir }
  );
  const observed = readUpdateOperationState({ configDir });
  assert.equal(observed.operation_id, written.operation_id);
  assert.equal(observed.node_version, "v22.22.2");
  assert.equal(observed.node_abi, "127");
  assert.equal(observed.npm_version, "10.9.7");
  assert.equal(observed.toolchain_identity_digest, "a".repeat(64));
  assert.equal(observed.preparation_result_status, "pending");
  assert.equal(observed.terminal_result_status, "pending");
  assert.equal(observed.operation_cleanup_completed, false);
  assert.equal(observed.rollback_completed, false);
} finally {
  rmSync(configDir, { recursive: true, force: true });
}

console.log(
  JSON.stringify(
    {
      status: "pass",
      identity_before_network: true,
      preparation_before_restore_and_login_gate: true,
      absolute_node_and_npm_cli_only: true,
      restart_uses_absolute_node_and_cli: true,
      restart_health_failure_rolls_back_prior_package: true,
      operation_provenance_persisted: true,
    },
    null,
    2
  )
);
