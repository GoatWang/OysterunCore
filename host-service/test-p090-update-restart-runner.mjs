// P452: the production-isolation guard runs before any Host module is imported.
import { assertInsideTestRoot, testStorageEnv } from "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  resolveNodeNpmRuntimeIdentity,
  writeNodeNpmRuntimeIdentity,
} from "./node-npm-runtime-identity.mjs";
import {
  readUpdateOperationState,
  writeUpdateOperationState,
} from "./update-reminder-state.mjs";
import { runUpdateRestartTransaction } from "../tool_scripts/oysterun_update_restart_runner.mjs";
import Database from "better-sqlite3";
import { ensureCallbackSchemaMigration, initializeSchema } from "./routec-matrix-sqlite-store.mjs";
import { resolveStartupSqliteStorePaths } from "./sqlite-schema-compatibility.mjs";
import {
  commitServiceDefinitionMigration,
  renderServiceDefinition,
  snapshotServiceDefinition,
} from "./service-definition-migration.mjs";

function writePackage(root, version) {
  mkdirSync(join(root, "bin"), { recursive: true });
  mkdirSync(join(root, "host-service"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "oysterun", version })}\n`,
    "utf8"
  );
  writeFileSync(join(root, "bin", "oysterun.mjs"), "// fixture\n", "utf8");
}

function createFixture(label) {
  const root = mkdtempSync(join(tmpdir(), `oysterun-p090-${label}-`));
  const prefix = join(root, "prefix");
  const activeRoot = join(prefix, "lib", "node_modules", "oysterun");
  const operationRoot = join(prefix, `.oysterun-update-${label}`);
  const previousRoot = join(operationRoot, "previous-oysterun");
  const failedRoot = join(operationRoot, "failed-oysterun");
  const configDir = join(root, "config");
  const resultPath = join(configDir, "operation-result.json");
  const operationId = `p090-${label}`;
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writePackage(activeRoot, "2.0.0");
  writePackage(previousRoot, "1.0.0");
  mkdirSync(configDir, { recursive: true });
  writeNodeNpmRuntimeIdentity(configDir, identity);
  writeFileSync(
    join(configDir, "restart-restore-state.json"),
    `${JSON.stringify({
      schema: "oysterun_host_restart_restore_state",
      version: 1,
      storage_owner: "host_config_dir_restart_restore_state_json",
      state: "prepared",
      restart_id: `restart-${label}`,
      stack_name: "test_w90",
      prompt_replay_policy: "never_replay_prompts_or_terminal_commands",
    })}\n`,
    "utf8"
  );
  writeUpdateOperationState(
    {
      operation_id: operationId,
      status: "restart_scheduled",
      running: true,
      current_version: "1.0.0",
      target_version: "2.0.0",
      restart_id: `restart-${label}`,
    },
    { configDir }
  );
  const definitionPath = join(root, "service.plist");
  const definitionSnapshotPath = join(operationRoot, "service-definition-snapshot.json");
  const sourceBundlePath = join(operationRoot, "source-service-render-bundle.json");
  const mutationJournalPath = join(operationRoot, "update-mutation-journal.json");
  const authorityPath = join(configDir, "service-definition-authority.json");
  const savedAuthorityPath = join(operationRoot, "service-definition-authority.json");
  const makeBundle = (version, mode) => ({
    schema_version: 1,
    artifact: {
      package_root: activeRoot,
      package_realpath: activeRoot,
      package_version: version,
      integrity_sha256: (mode === "source" ? "a" : "b").repeat(64),
    },
    host: {
      launch_domain: "gui/501",
      user: "fixture",
      stack_name: "test_w90",
      port: 39090,
      config_dir: configDir,
      stack_root: root,
      log_dir: join(root, "logs"),
      host_log: join(root, "logs", "host.log"),
      service_label: "com.oysterun.host.test_w90",
      stack_kind: "custom",
      production: false,
    },
    runtime: {
      node_path: identity.node_path,
      node_realpath: identity.node_realpath,
      node_version: identity.node_version,
      node_abi: identity.node_abi,
      npm_cli_path: identity.npm_cli_path,
      npm_cli_realpath: identity.npm_cli_realpath,
      npm_version: identity.npm_version,
      platform: identity.platform,
      architecture: identity.architecture,
      toolchain_identity_digest: identity.toolchain_identity_digest,
    },
    update: {
      registry_authority: "fixture",
      registry_url: null,
      state_path: join(configDir, "registry.json"),
    },
    provider_resolution: {
      path_entries: [dirname(identity.node_path), "/usr/bin", "/bin", "/usr/sbin", "/sbin"],
      environment: { PROVIDER_EVOLUTION: mode },
    },
    version_owned: {
      environment: { VERSION_FIELD: mode },
      top_level: mode === "target" ? { ProcessType: "Interactive" } : {},
      run_at_load: true,
      keep_alive: true,
      throttle_interval: mode === "target" ? 12 : 10,
    },
  });
  const sourceBundle = makeBundle("1.0.0", "source");
  const targetBundle = makeBundle("2.0.0", "target");
  const sourceRendered = renderServiceDefinition(sourceBundle);
  const targetRendered = renderServiceDefinition(targetBundle);
  writeFileSync(definitionPath, sourceRendered.bytes);
  const definitionSnapshot = snapshotServiceDefinition({
    definitionPath,
    snapshotPath: definitionSnapshotPath,
  });
  writeFileSync(sourceBundlePath, `${JSON.stringify(sourceBundle)}\n`);
  writeFileSync(mutationJournalPath, `${JSON.stringify({
    schema_version: 1,
    operation_id: operationId,
    journal: [{ sequence: 1, boundary: "target_package_activated" }],
  })}\n`);
  commitServiceDefinitionMigration({
    definitionPath,
    snapshot: definitionSnapshot,
    rendered: targetRendered,
  });
  writeFileSync(authorityPath, `${JSON.stringify({ target: true })}\n`);
  const receipt = {
    schema_version: 1,
    status: "activation_pending_restart",
    operation_id: operationId,
    expected_version: "2.0.0",
    previous_version: "1.0.0",
    rollback_available: true,
    operation_root: operationRoot,
    active_package_root: activeRoot,
    previous_package_root: previousRoot,
    failed_package_root: failedRoot,
    global_lock_path: join(prefix, "lib", "node_modules", ".package-lock.json"),
    saved_global_lock_path: join(operationRoot, "global-package-lock.json"),
    had_global_lock: false,
    restart_restore_state_path: join(configDir, "restart-restore-state.json"),
    saved_pre_handoff_restart_restore_state_path: join(
      operationRoot,
      "pre-handoff-restart-restore-state.json"
    ),
    had_pre_handoff_restart_restore_state: false,
    raw_secret_material_exposed: false,
    service_definition_path: definitionPath,
    service_definition_snapshot_path: definitionSnapshotPath,
    source_service_render_bundle_path: sourceBundlePath,
    mutation_journal_path: mutationJournalPath,
    source_service_definition_existed: true,
    source_service_definition_sha256: sourceRendered.sha256,
    target_service_definition_sha256: targetRendered.sha256,
    service_definition_authority_path: authorityPath,
    saved_service_definition_authority_path: savedAuthorityPath,
    had_service_definition_authority: false,
  };
  writeFileSync(resultPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  return {
    root,
    // P452: rollback schema work reads this test's own storage paths.
    env: testStorageEnv({ root, configDir }),
    activeRoot,
    operationRoot,
    configDir,
    resultPath,
    operationId,
    identity,
    definitionPath,
    sourceDefinitionBytes: sourceRendered.bytes,
    targetDefinitionBytes: targetRendered.bytes,
    args: {
      operation_id: operationId,
      result_path: resultPath,
      active_package_root: activeRoot,
      config_dir: configDir,
      node_bin: identity.node_path,
      npm_cli: identity.npm_cli_path,
      identity_digest: identity.toolchain_identity_digest,
      stack: "test_w90",
      health_url: "http://127.0.0.1:39090/health",
      restart_id: `restart-${label}`,
    },
  };
}

const success = createFixture("success");
try {
  const serviceCalls = [];
  const result = await runUpdateRestartTransaction(success.args, {
    env: success.env,
    runService: (command, options = {}) => {
      serviceCalls.push(command);
      assert.equal(
        options.expectedRetainedCurrentHostCwd,
        join(success.operationRoot, "previous-oysterun", "host-service")
      );
      writeFileSync(
        join(success.configDir, "restart-restore-state.json"),
        `${JSON.stringify({
          schema: "oysterun_host_restart_restore_state",
          version: 1,
          storage_owner: "host_config_dir_restart_restore_state_json",
          state: "consumed",
          restart_id: "restart-success",
          stack_name: "test_w90",
          prompt_replay_policy: "never_replay_prompts_or_terminal_commands",
          consumed_at: "2026-08-12T01:30:00.000Z",
        })}\n`,
        "utf8"
      );
    },
    probeHealth: async () => ({ status: "ok", connection_mode: "direct" }),
  });
  assert.equal(result.status, "update_complete");
  assert.deepEqual(serviceCalls, ["service:restart"]);
  assert.equal(existsSync(success.operationRoot), false);
  assert.equal(
    JSON.parse(readFileSync(join(success.activeRoot, "package.json"), "utf8"))
      .version,
    "2.0.0"
  );
  assert.equal(readFileSync(success.definitionPath, "utf8"), success.targetDefinitionBytes);
  assert.equal(
    readUpdateOperationState({ configDir: success.configDir }).status,
    "update_complete"
  );
} finally {
  rmSync(success.root, { recursive: true, force: true });
}

const rollback = createFixture("rollback");
try {
  const serviceCalls = [];
  let firstRestart = true;
  const result = await runUpdateRestartTransaction(rollback.args, {
    env: rollback.env,
    runService: (command, options = {}) => {
      serviceCalls.push(command);
      if (command === "service:restart" && firstRestart) {
        assert.equal(
          options.expectedRetainedCurrentHostCwd,
          join(rollback.operationRoot, "previous-oysterun", "host-service")
        );
        firstRestart = false;
        throw new Error("injected replacement Host restart failure");
      }
      if (command === "service:restart") {
        writeFileSync(
          join(rollback.configDir, "restart-restore-state.json"),
          `${JSON.stringify({
            schema: "oysterun_host_restart_restore_state",
            version: 1,
            storage_owner: "host_config_dir_restart_restore_state_json",
            state: "consumed",
            restart_id: "restart-rollback",
            stack_name: "test_w90",
            prompt_replay_policy: "never_replay_prompts_or_terminal_commands",
            consumed_at: "2026-08-12T01:31:00.000Z",
          })}\n`,
          "utf8"
        );
      }
    },
    probeHealth: async () => ({ status: "ok", connection_mode: "direct" }),
  });
  assert.equal(result.status, "rolled_back");
  assert.deepEqual(serviceCalls, [
    "service:restart",
    "service:stop",
    "service:restart",
  ]);
  assert.equal(existsSync(rollback.operationRoot), false);
  assert.equal(
    JSON.parse(readFileSync(join(rollback.activeRoot, "package.json"), "utf8"))
      .version,
    "1.0.0"
  );
  assert.equal(readFileSync(rollback.definitionPath, "utf8"), rollback.sourceDefinitionBytes);
  const state = readUpdateOperationState({ configDir: rollback.configDir });
  assert.equal(state.status, "rolled_back");
  assert.equal(state.rollback_completed, true);
  assert.equal(state.restart_attempted, true);
  assert.equal(state.root_failure.check, "replacement_host_qualification");
  assert.equal(state.rollback_result.code, "prior_package_and_definition_restored");
  assert.equal(state.cleanup_result.code, "operation_root_removed");
} finally {
  rmSync(rollback.root, { recursive: true, force: true });
}

const preRestart = createFixture("pre-restart");
try {
  rmSync(join(preRestart.configDir, "node-npm-runtime-identity.json"));
  const serviceCalls = [];
  const result = await runUpdateRestartTransaction(preRestart.args, {
    env: preRestart.env,
    runService: (command) => serviceCalls.push(command),
    probeHealth: async () => ({ status: "ok", connection_mode: "direct" }),
  });
  assert.equal(result.status, "rolled_back");
  assert.equal(result.restart_attempted, false);
  assert.deepEqual(serviceCalls, []);
  assert.equal(
    JSON.parse(readFileSync(join(preRestart.activeRoot, "package.json"), "utf8"))
      .version,
    "1.0.0"
  );
  assert.equal(existsSync(preRestart.operationRoot), false);
  assert.equal(readFileSync(preRestart.definitionPath, "utf8"), preRestart.sourceDefinitionBytes);
  const preRestartState = readUpdateOperationState({ configDir: preRestart.configDir });
  assert.equal(preRestartState.restart_attempted, false);
  assert.equal(preRestartState.root_failure.check, "pre_restart_preparation");
  assert.equal(preRestartState.rollback_result.code, "prior_package_and_definition_restored");
} finally {
  rmSync(preRestart.root, { recursive: true, force: true });
}

// P412: a 1.6.0-beta.29 source opens callback schema 3; the target left 4.
function withMigratedStore(fixture) {
  writePackage(join(fixture.operationRoot, "previous-oysterun"), "1.6.0-beta.29");
  const receipt = JSON.parse(readFileSync(fixture.resultPath, "utf8"));
  writeFileSync(fixture.resultPath, `${JSON.stringify({ ...receipt, previous_version: "1.6.0-beta.29" }, null, 2)}\n`);
  const path = assertInsideTestRoot(fixture.root, resolveStartupSqliteStorePaths(fixture.configDir, fixture.env).routec_matrix);
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { force: true });
  const db = new Database(path);
  initializeSchema(db);
  ensureCallbackSchemaMigration(db);
  db.close();
  return path;
}
function callbackMarker(path) {
  const db = new Database(path, { readonly: true });
  try { return db.prepare("SELECT value FROM matrix_schema_meta WHERE key = 'callback_schema_version'").get().value; }
  finally { db.close(); }
}

const stillServing = createFixture("p412-still-serving");
try {
  const store = withMigratedStore(stillServing);
  const serviceCalls = [];
  await assert.rejects(runUpdateRestartTransaction(stillServing.args, {
    env: stillServing.env,
    runService: (command) => {
      serviceCalls.push(command);
      if (command === "service:restart") throw new Error("injected replacement Host restart failure");
    },
    probeHealth: async () => ({ status: "ok" }),
  }), /still serves after stop/);
  assert.deepEqual(serviceCalls, ["service:restart", "service:stop"]);
  assert.equal(callbackMarker(store), "4");
  assert.equal(JSON.parse(readFileSync(join(stillServing.activeRoot, "package.json"), "utf8")).version, "2.0.0");
  assert.equal(readUpdateOperationState({ configDir: stillServing.configDir }).next_safe_action, null);
} finally {
  rmSync(stillServing.root, { recursive: true, force: true });
}

const stoppedRevert = createFixture("p412-stopped-revert");
try {
  const store = withMigratedStore(stoppedRevert);
  const serviceCalls = [];
  let up = true;
  let restarts = 0;
  const result = await runUpdateRestartTransaction(stoppedRevert.args, {
    env: stoppedRevert.env,
    runService: (command) => {
      serviceCalls.push(command);
      if (command === "service:stop") { up = false; return; }
      if (command === "service:restart" && restarts++ === 0) throw new Error("injected replacement Host restart failure");
      assert.equal(callbackMarker(store), "3", "the revert ran before the previous version started");
      up = true;
      writeFileSync(join(stoppedRevert.configDir, "restart-restore-state.json"), `${JSON.stringify({
        schema: "oysterun_host_restart_restore_state", version: 1, storage_owner: "host_config_dir_restart_restore_state_json",
        state: "consumed", restart_id: "restart-p412-stopped-revert", stack_name: "test_w90",
        prompt_replay_policy: "never_replay_prompts_or_terminal_commands", consumed_at: "2026-10-25T16:00:00.000Z" })}\n`);
    },
    probeHealth: async () => { if (!up) throw new Error("connection refused"); return { status: "ok" }; },
  });
  assert.equal(result.status, "rolled_back");
  assert.deepEqual(serviceCalls, ["service:restart", "service:stop", "service:restart"]);
  assert.equal(callbackMarker(store), "3");
} finally {
  rmSync(stoppedRevert.root, { recursive: true, force: true });
}

const runningRestore = createFixture("p412-running-restore");
try {
  const store = withMigratedStore(runningRestore);
  const receipt = JSON.parse(readFileSync(runningRestore.resultPath, "utf8"));
  writeFileSync(runningRestore.resultPath, `${JSON.stringify({ ...receipt, status: "rollback_failed" }, null, 2)}\n`);
  const serviceCalls = [];
  await assert.rejects(runUpdateRestartTransaction({ ...runningRestore.args, restore_before_restart: "1" }, {
    env: runningRestore.env,
    runService: (command) => serviceCalls.push(command),
    probeHealth: async () => ({ status: "ok" }),
  }), (error) => error.code === "p412_schema_revert_requires_stopped_host");
  assert.deepEqual(serviceCalls, []);
  assert.equal(callbackMarker(store), "4");
  assert.equal(JSON.parse(readFileSync(join(runningRestore.activeRoot, "package.json"), "utf8")).version, "2.0.0");
  assert.equal(readUpdateOperationState({ configDir: runningRestore.configDir }).next_safe_action, null);
} finally {
  rmSync(runningRestore.root, { recursive: true, force: true });
}

console.log(
  JSON.stringify(
    {
      status: "pass",
      p412_schema_revert_only_after_stop: true,
      exact_target_restart: true,
      post_restart_qualification: true,
      prior_package_rollback: true,
      pre_restart_identity_failure_without_restart: true,
      prior_restart_snapshot_reused: true,
      operation_tree_cleanup: true,
    },
    null,
    2
  )
);
