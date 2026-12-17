// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildNodeNpmChildEnvironment,
  resolveNodeNpmRuntimeIdentity,
  verifyPersistedNodeNpmRuntimeIdentityAuthoritatively,
  writeNodeNpmRuntimeIdentity,
} from "./node-npm-runtime-identity.mjs";
import {
  evaluateSupersededUpdateRecovery,
  isUpdateOperationBlocking,
  isUpdateOperationRunning,
  readUpdateOperationState,
  writeUpdateOperationState,
} from "./update-reminder-state.mjs";
import { getHostRestartRestoreStatePath } from "./restart-restore-state.mjs";
import {
  assertLifecycleOperationAvailable,
  collectLifecycleAncestorPids,
} from "./cli/assert-lifecycle-operation-available.mjs";
import { runRestartOnlyTransaction } from "../tool_scripts/oysterun_update_restart_runner.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const commonPath = join(root, "tool_scripts", "oysterun_service_common.sh");

function tempRoot(t) {
  const path = mkdtempSync(join(tmpdir(), "oysterun-p112-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function writeExecutable(path, source) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source, "utf8");
  chmodSync(path, 0o755);
}

function runBash(source, env = {}) {
  return spawnSync("/bin/bash", ["-c", source], {
    cwd: root,
    env: { ...process.env, COMMON_PATH: commonPath, ...env },
    encoding: "utf8",
  });
}

test("P112 cases 1-4: persisted Node/npm wins over PATH and failures precede mutation", async (t) => {
  const dir = tempRoot(t);
  const configDir = join(dir, "host");
  mkdirSync(configDir, { recursive: true });
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writeNodeNpmRuntimeIdentity(configDir, identity);

  const decoyDir = join(dir, "decoy");
  const decoyReceipt = join(dir, "decoy-executed");
  writeExecutable(
    join(decoyDir, "node"),
    `#!/bin/sh\nprintf node >> ${JSON.stringify(decoyReceipt)}\nexit 97\n`
  );
  writeExecutable(
    join(decoyDir, "npm"),
    `#!/bin/sh\nprintf npm >> ${JSON.stringify(decoyReceipt)}\nexit 98\n`
  );
  const observed = verifyPersistedNodeNpmRuntimeIdentityAuthoritatively({
    configDir,
    env: { ...process.env, PATH: `${decoyDir}:/usr/bin:/bin` },
  });
  assert.equal(observed.node_realpath, identity.node_realpath);
  assert.equal(observed.npm_cli_realpath, identity.npm_cli_realpath);
  assert.equal(existsSync(decoyReceipt), false, "decoy Node/npm executed zero times");

  const childEnv = buildNodeNpmChildEnvironment(identity, {
    PATH: `${decoyDir}:/usr/bin:/bin`,
  });
  assert.equal(childEnv.PATH.split(":")[0], dirname(identity.node_path));
  assert.equal(childEnv.OYSTERUN_BOOTSTRAP_NODE_BIN, identity.node_path);
  assert.equal(childEnv.OYSTERUN_NODE_BIN, identity.node_path);
  assert.equal(childEnv.OYSTERUN_NPM_CLI, identity.npm_cli_path);
  assert.ok(childEnv.PATH.split(":").includes("/usr/sbin"));
  assert.ok(childEnv.PATH.split(":").includes("/sbin"));

  const missingConfig = join(dir, "missing");
  assert.throws(
    () =>
      verifyPersistedNodeNpmRuntimeIdentityAuthoritatively({
        configDir: missingConfig,
    }),
    /identity is missing/
  );

  const preflightConfigDir = join(dir, "preflight-host");
  const preflightConfigPath = join(preflightConfigDir, "config.json");
  mkdirSync(preflightConfigDir, { recursive: true });
  writeFileSync(preflightConfigPath, '{"port":4412}\n');
  const preservedPaths = [
    join(preflightConfigDir, "sessions.json"),
    join(preflightConfigDir, "login.json"),
    join(preflightConfigDir, "restore.json"),
    join(preflightConfigDir, "service.json"),
  ];
  for (const path of preservedPaths) writeFileSync(path, `${path}\n`, "utf8");
  const packagePath = join(root, "package.json");
  const before = new Map(
    [...preservedPaths, preflightConfigPath, packagePath].map((path) => [
      path,
      readFileSync(path),
    ])
  );
  const preflight = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
STACK_NAME=test_w112
CONFIG_DIR=${JSON.stringify(preflightConfigDir)}
CONFIG_PATH=${JSON.stringify(preflightConfigPath)}
HOST_LABEL=com.oysterun.test_w112.host
HOST_PORT=4412
preflight_host_restart_readiness "" ""`,
    { OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath }
  );
  assert.notEqual(preflight.status, 0);
  assert.match(preflight.stderr, /identity is missing/);
  for (const [path, contents] of before) {
    assert.deepEqual(readFileSync(path), contents, `${path} changed on preflight failure`);
  }

  writeNodeNpmRuntimeIdentity(preflightConfigDir, identity);
  const successfulPreflight = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
STACK_NAME=test_w112
CONFIG_DIR=${JSON.stringify(preflightConfigDir)}
CONFIG_PATH=${JSON.stringify(preflightConfigPath)}
HOST_LABEL=com.oysterun.test_w112.host
HOST_PORT=4412
preflight_host_restart_readiness "" ""`,
    { OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath }
  );
  assert.equal(successfulPreflight.status, 0, successfulPreflight.stderr);
  assert.match(successfulPreflight.stdout, /lifecycle preflight passed/);

  // P659: the structural assertion (former assert_macos_launch_agent_definition)
  // is the field comparison of the definition preflight; every former case is
  // an owned field named by it. Covered end to end by test-p659-service-definition-drift.mjs.
  const identityPath = join(
    preflightConfigDir,
    "node-npm-runtime-identity.json"
  );
  const { compareServiceDefinitionFields } = await import("./service-definition-migration.mjs");
  const hostLog = join(dir, "host.log");
  const plist = {
    Label: "com.oysterun.test_w112.host",
    ProgramArguments: [
      join(root, "tool_scripts", "run_oysterun_host.sh"),
      "--stack",
      "test_w112",
    ],
    WorkingDirectory: root,
    EnvironmentVariables: {
      OYSTERUN_NODE_BIN: identity.node_path,
      OYSTERUN_NPM_CLI: identity.npm_cli_path,
      OYSTERUN_NODE_NPM_IDENTITY_PATH: identityPath,
      PATH: childEnv.PATH,
    },
    RunAtLoad: true,
    KeepAlive: true,
    ThrottleInterval: 10,
    StandardOutPath: hostLog,
    StandardErrorPath: hostLog,
  };
  assert.equal(compareServiceDefinitionFields(plist, structuredClone(plist)).kind, "equal");
  for (const [changed, field] of [
    [{ ...plist, ProgramArguments: [plist.ProgramArguments[0], "--stack", "test3"] }, "ProgramArguments"],
    [{ ...plist, EnvironmentVariables: { ...plist.EnvironmentVariables, OYSTERUN_NODE_BIN: "/tmp/decoy-node", PATH: "/tmp:/usr/bin:/bin" } }, "EnvironmentVariables.OYSTERUN_NODE_BIN"],
    [{ ...plist, EnvironmentVariables: { ...plist.EnvironmentVariables, HOME: "/tmp/other-home" } }, "EnvironmentVariables.HOME"],
    [{ ...plist, Disabled: true }, "Disabled"],
  ]) {
    const result = compareServiceDefinitionFields(changed, plist);
    assert.equal(result.kind, "owned_field_changed");
    assert.deepEqual(result.owned_fields, [field]);
  }

  const missingLoadedDefinition = join(dir, "missing-loaded.plist");
  const plistResult = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
STACK_NAME=test_w112
HOST_LABEL=com.oysterun.test_w112.host
launchctl_label_exists(){ return 0; }
launch_agent_plist_path_for_label(){ printf '%s\\n' ${JSON.stringify(missingLoadedDefinition)}; }
preflight_macos_launch_agent_definition ${JSON.stringify(identity.node_path)} ${JSON.stringify(identity.npm_cli_path)} ${JSON.stringify(identityPath)} ${JSON.stringify(childEnv.PATH)}`
  );
  assert.notEqual(plistResult.status, 0);
  assert.match(plistResult.stderr, /loaded LaunchAgent label.*no readable exact service definition/);
});

test("P112 cases 5-7: macOS lsof is absolute, numeric-only, and never falls through to fuser", (t) => {
  const dir = tempRoot(t);
  const emptyLsof = join(dir, "lsof-empty");
  const numericLsof = join(dir, "lsof-numeric");
  const fuser = join(dir, "fuser");
  const fuserMarker = join(dir, "fuser-called");
  writeExecutable(emptyLsof, "#!/bin/sh\nexit 1\n");
  writeExecutable(numericLsof, "#!/bin/sh\nprintf '712\\n411\\n712\\n'\n");
  writeExecutable(
    fuser,
    `#!/bin/sh\nprintf called > ${JSON.stringify(fuserMarker)}\nprintf '%s\\n' '-c,file,-f,user'\n`
  );

  let result = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
is_macos(){ return 0; }
is_linux(){ return 1; }
macos_lsof_path(){ printf '%s\\n' "$FIXTURE"; }
listener_pids_for_port 4402`,
    { FIXTURE: emptyLsof, PATH: `${dir}:/usr/bin:/bin` }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");

  result = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
is_macos(){ return 0; }
is_linux(){ return 1; }
macos_lsof_path(){ printf '%s\\n' "$FIXTURE"; }
listener_pids_for_port 4402`,
    { FIXTURE: numericLsof, PATH: `${dir}:/usr/bin:/bin` }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "411\n712\n");
  assert.equal(existsSync(fuserMarker), false);

  result = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
is_macos(){ return 0; }
is_linux(){ return 1; }
macos_lsof_path(){ return 1; }
listener_pids_for_port 4402`,
    { PATH: `${dir}:/usr/bin:/bin` }
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /requires an absolute system lsof/);
  assert.equal(existsSync(fuserMarker), false, "macOS never invoked fuser usage fixture");
});

test("P112 cases 8-10: Linux detectors work, absence fails closed, conflicts stay bounded", (t) => {
  const dir = tempRoot(t);
  const ss = join(dir, "ss");
  const fuser = join(dir, "fuser");
  const conflictLsof = join(dir, "lsof-conflict");
  writeExecutable(
    ss,
    "#!/bin/sh\nprintf '%s\\n' 'LISTEN 0 128 127.0.0.1:4402 users:((\"node\",pid=456,fd=18),(\"node\",pid=789,fd=19))'\n"
  );
  writeExecutable(fuser, "#!/bin/sh\nprintf '654 321'\n");
  writeExecutable(conflictLsof, "#!/bin/sh\nprintf '444\\n'\n");

  let result = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
is_macos(){ return 1; }
is_linux(){ return 0; }
linux_ss_path(){ printf '%s\\n' "$SS_FIXTURE"; }
linux_fuser_path(){ printf '%s\\n' "$FUSER_FIXTURE"; }
listener_pids_for_port 4402`,
    { SS_FIXTURE: ss, FUSER_FIXTURE: fuser }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "456\n789\n");

  const mixedSs = join(dir, "ss-mixed");
  writeExecutable(
    mixedSs,
    "#!/bin/sh\nprintf '%s\\n' 'LISTEN 0 128 127.0.0.1:4402 users:((\"node\",pid=456,fd=18))' 'LISTEN 0 128 127.0.0.1:4402 users:((\"node\",fd=19))'\n"
  );
  result = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
is_macos(){ return 1; }
is_linux(){ return 0; }
linux_ss_path(){ printf '%s\n' "$SS_FIXTURE"; }
listener_pids_for_port 4402`,
    { SS_FIXTURE: mixedSs }
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /listener without a numeric process owner/);

  const malformedSs = join(dir, "ss-malformed");
  writeExecutable(
    malformedSs,
    "#!/bin/sh\nprintf '%s\\n' 'LISTEN 0 128 127.0.0.1:4402 users:((\"node\",pid=456oops,fd=18))'\n"
  );
  result = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
is_macos(){ return 1; }
is_linux(){ return 0; }
linux_ss_path(){ printf '%s\n' "$SS_FIXTURE"; }
listener_pids_for_port 4402`,
    { SS_FIXTURE: malformedSs }
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /non-numeric listener owner/);

  result = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
is_macos(){ return 1; }
is_linux(){ return 0; }
linux_ss_path(){ return 0; }
linux_fuser_path(){ printf '%s\\n' "$FUSER_FIXTURE"; }
listener_pids_for_port 4402`,
    { FUSER_FIXTURE: fuser }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "321\n654\n");

  result = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
is_macos(){ return 1; }
is_linux(){ return 0; }
linux_ss_path(){ return 0; }
linux_fuser_path(){ return 0; }
listener_pids_for_port 4402`
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /no supported Linux listener ownership detector/);

  result = runBash(
    `set -euo pipefail
source "$COMMON_PATH"
STACK_NAME=test4
is_macos(){ return 0; }
is_linux(){ return 1; }
macos_lsof_path(){ printf '%s\\n' "$LSOF_FIXTURE"; }
ensure_port_listener_matches_expected_process 4402 333`,
    { LSOF_FIXTURE: conflictLsof }
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stack test4 port 4402.*numeric PID 444.*expected current Host PID 333/);
  assert.doesNotMatch(result.stderr, /-c,file|-f,user|environment/i);
});

test("P112 cases 11-16: preflight ordering, one restart runner, conflict parity, and idempotent terminal status", async (t) => {
  const server = readFileSync(join(root, "host-service", "server.mjs"), "utf8");
  const updateStart = server.indexOf("async function scheduleOysterunPackageUpdate");
  const firstPreflight = server.indexOf(
    "initialPreflight = runCompleteHostLifecyclePreflight",
    updateStart
  );
  const updateCheck = server.indexOf("let updateCheck =", updateStart);
  const restoreCapture = server.indexOf("restartRestore = prepareHostRestartRestore", updateStart);
  const secondPreflight = server.lastIndexOf(
    "runCompleteHostLifecyclePreflight",
    restoreCapture
  );
  assert.ok(firstPreflight > updateStart && firstPreflight < updateCheck);
  assert.ok(secondPreflight > updateCheck && secondPreflight < restoreCapture);
  const restartStart = server.indexOf("function scheduleHostRestart");
  assert.ok(
    server.indexOf("runCompleteHostLifecyclePreflight", restartStart) <
      server.indexOf("prepareHostRestartRestore", restartStart)
  );

  const dir = tempRoot(t);
  const configDir = join(dir, "host");
  const packageRoot = join(dir, "package");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(join(packageRoot, "package.json"), '{"version":"1.5.7-beta.11"}\n');
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writeNodeNpmRuntimeIdentity(configDir, identity);
  const restartStatePath = getHostRestartRestoreStatePath(configDir);
  mkdirSync(dirname(restartStatePath), { recursive: true });
  writeFileSync(
    restartStatePath,
    `${JSON.stringify({
      schema: "oysterun_host_restart_restore_state",
      version: 1,
      storage_owner: "host_config_dir_restart_restore_state_json",
      state: "prepared",
      restart_id: "restart-p112",
      stack_name: "test4",
      prompt_replay_policy: "never_replay_prompts_or_terminal_commands",
    })}\n`
  );
  const operation = writeUpdateOperationState(
    {
      status: "restart_scheduled",
      phase: "Ready to restart",
      running: true,
      transaction_kind: "restart_only",
      current_version: "1.5.7-beta.11",
      target_version: "1.5.7-beta.11",
      toolchain_identity_digest: identity.toolchain_identity_digest,
    },
    { configDir }
  );
  let serviceCalls = 0;
  const args = {
    transaction_kind: "restart_only",
    operation_id: operation.operation_id,
    active_package_root: packageRoot,
    config_dir: configDir,
    node_bin: identity.node_path,
    npm_cli: identity.npm_cli_path,
    identity_digest: identity.toolchain_identity_digest,
    stack: "test4",
    health_url: "http://127.0.0.1:4402/health",
    restart_id: "restart-p112",
  };
  const result = await runRestartOnlyTransaction(args, {
    runService(command) {
      serviceCalls += 1;
      assert.equal(command, "service:restart");
      writeFileSync(
        restartStatePath,
        `${JSON.stringify({
          schema: "oysterun_host_restart_restore_state",
          version: 1,
          storage_owner: "host_config_dir_restart_restore_state_json",
          state: "consumed",
          restart_id: "restart-p112",
          stack_name: "test4",
          prompt_replay_policy: "never_replay_prompts_or_terminal_commands",
          consumed_at: "2026-08-12T01:30:00.000Z",
        })}\n`
      );
    },
    async probeHealth() {
      return { status: "ok" };
    },
  });
  assert.equal(result.status, "restart_complete");
  assert.equal(result.final_observed_version, "1.5.7-beta.11");
  assert.equal(result.restart_restore_status, "consumed");
  assert.equal(serviceCalls, 1);
  await runRestartOnlyTransaction(args, {
    runService() {
      serviceCalls += 1;
    },
  });
  assert.equal(serviceCalls, 1, "terminal replay starts no second runner");

  const running = writeUpdateOperationState(
    {
      status: "installing",
      running: true,
      transaction_kind: "update_beta_and_restart",
      lifecycle_owner_pid: 4242,
    },
    { configDir }
  );
  assert.equal(isUpdateOperationRunning(running), true);
  assert.equal(isUpdateOperationBlocking(running), true);
  assert.throws(
    () => assertLifecycleOperationAvailable({ configDir }),
    /already active/
  );
  assert.throws(
    () =>
      assertLifecycleOperationAvailable({
        configDir,
        allowOperationId: running.operation_id,
        ancestorPids: [],
      }),
    /already active/
  );
  assert.doesNotThrow(() =>
    assertLifecycleOperationAvailable({
      configDir,
      allowOperationId: running.operation_id,
      ancestorPids: [4242],
    })
  );
  assert.ok(collectLifecycleAncestorPids().includes(process.ppid));
});

test("P112 cases 20-23: only durable later runtime supersedes recovery; genuine recovery and running update remain blocked", () => {
  const operation = {
    operation_id: "old-beta8",
    status: "update_recovery_required",
    running: false,
    transaction_kind: "update_beta_and_restart",
    target_version: "1.5.7-beta.8",
    channel: "beta",
    updated_at: "2026-08-11T17:05:55.058Z",
    operation_cleanup_completed: false,
    rollback_completed: false,
  };
  const eligible = evaluateSupersededUpdateRecovery({
    operation,
    currentVersion: "1.5.7-beta.11",
    currentVersionIsLater: true,
    runtimeMetadata: {
      pid: 9001,
      stack_name: "test4",
      package_version: "1.5.7-beta.11",
      node_npm_identity_digest: "digest-11",
      started_at: "2026-08-12T00:00:00.000Z",
    },
    currentPid: 9001,
    identityDigest: "digest-11",
    stackName: "test4",
    hostHealthy: true,
    runnerAlive: false,
    resultReceiptBoundary: null,
  });
  assert.equal(eligible.eligible, true);
  assert.equal(operation.operation_cleanup_completed, false);
  assert.equal(operation.rollback_completed, false);

  const incomplete = evaluateSupersededUpdateRecovery({
    operation,
    currentVersion: "1.5.7-beta.11",
    currentVersionIsLater: true,
    runtimeMetadata: null,
    currentPid: 9001,
    identityDigest: "digest-11",
    stackName: "test4",
    hostHealthy: true,
    runnerAlive: false,
  });
  assert.equal(incomplete.eligible, false);
  assert.equal(incomplete.recovery_boundary, "current_runtime_receipt_missing");
  assert.equal(isUpdateOperationBlocking(operation), true);
  assert.equal(isUpdateOperationRunning(operation), false);

  const active = {
    operation_id: "active-update",
    status: "installing",
    running: true,
    transaction_kind: "update_latest_and_restart",
  };
  assert.equal(isUpdateOperationRunning(active), true);
  assert.equal(isUpdateOperationBlocking(active), true);
});

test("P112 cases 17-19 and 24 contract: package owners, one coordinator, three UI states, refresh-safe reconciliation", () => {
  const server = readFileSync(join(root, "host-service", "server.mjs"), "utf8");
  const runner = readFileSync(
    join(root, "tool_scripts", "oysterun_update_restart_runner.mjs"),
    "utf8"
  );
  const release = readFileSync(
    join(root, "tool_scripts", "oysterun_release_service.sh"),
    "utf8"
  );
  const preflightCommand = readFileSync(
    join(root, "tool_scripts", "preflight_oysterun_restart.sh"),
    "utf8"
  );
  const restartCommand = readFileSync(
    join(root, "tool_scripts", "restart_oysterun.sh"),
    "utf8"
  );
  const manifest = readFileSync(
    join(root, "tool_scripts", "oysterun_npm_package_manifest.mjs"),
    "utf8"
  );
  assert.match(server, /scheduleHostLifecycleTransaction/);
  assert.match(server, /kind: "restart_only"/);
  assert.match(server, /kind: "update_latest_and_restart"/);
  assert.match(server, /kind: "update_beta_and_restart"/);
  assert.match(runner, /runHostLifecycleTransaction/);
  const updateCompleteReceipt = runner.indexOf('status: "update_complete"');
  const updateConsumedQualification = runner.lastIndexOf(
    "assertRestartRestoreConsumed({",
    updateCompleteReceipt
  );
  const updateRollbackCleanup = runner.lastIndexOf(
    "rmSync(paths.operationRoot",
    updateCompleteReceipt
  );
  assert.ok(
    updateConsumedQualification > 0 &&
      updateConsumedQualification < updateRollbackCleanup &&
      updateRollbackCleanup < updateCompleteReceipt,
    "update success must prove exact consumed P076 state before deleting rollback evidence"
  );
  assert.match(release, /run_host_lifecycle_request run restart_only/);
  assert.match(release, /run_host_lifecycle_request run update_latest_and_restart/);
  assert.match(release, /run_host_lifecycle_request run update_beta_and_restart/);
  assert.match(release, /run_host_lifecycle_request run repair_and_restart/);
  assert.match(release, /run_host_lifecycle_request run restore_and_restart/);
  assert.match(release, /run_host_lifecycle_request run complete_update_and_restart/);
  assert.match(release, /if \[\[ "\$\{#UPDATE_ARGS\[@\]\}" -gt 0 \]\]; then/);
  assert.match(preflightCommand, /if \[\[ "\$\{#COMMON_ARGS\[@\]\}" -gt 0 \]\]; then/);
  assert.match(restartCommand, /if \[\[ "\$\{#SERVICE_ARGS\[@\]\}" -gt 0 \]\]; then/);
  assert.doesNotMatch(restartCommand, /--allow-operation-id/);
  assert.match(
    readFileSync(
      join(root, "host-service", "cli", "assert-lifecycle-operation-available.mjs"),
      "utf8"
    ),
    /authorizedOwnerPids\.some\(\(pid\) => ancestorPids\.includes\(pid\)\)/
  );
  assert.doesNotMatch(release, /npm install -g oysterun/);
  assert.match(manifest, /preflight_oysterun_restart\.sh/);
  assert.match(manifest, /run-host-lifecycle\.mjs/);
});
