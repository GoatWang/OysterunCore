// P452: the production-isolation guard runs before any Host module is imported.
import { testStorageEnv } from "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, cpSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { resolveNodeNpmRuntimeIdentity, writeNodeNpmRuntimeIdentity } from "./node-npm-runtime-identity.mjs";
import { prepareContinuity, advanceContinuity, readContinuity, writeContinuityAtomic, continuityDigest, recordContinuityRestartAttempt, CONTINUITY_STATES } from "./lifecycle-continuity.mjs";
import { digestContinuityPackage, retainContinuityFile, restoreContinuityAssets, finalizeContinuityAssets, validateContinuityResources } from "./lifecycle-continuity-assets.mjs";
import { snapshotServiceDefinition } from "./service-definition-migration.mjs";
import { writeUpdateOperationState, readUpdateOperationState } from "./update-reminder-state.mjs";
import { runContinuityTransaction } from "../tool_scripts/oysterun_continuity_transaction.mjs";
import { resolveContinuityQualificationOrigin } from "./lifecycle-continuity-runner.mjs";
import { buildHostLifecycleRecoveryPlan } from "./host-lifecycle-recovery.mjs";
import { buildLifecycleResult } from "./lifecycle-result.mjs";

function fixture(t, { localRoute = false, directOnlyPublic = false, retainedManagedDirect = false, sessionCount = 2 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p233-runner-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prefix = join(root, "prefix"), active = join(prefix, "lib/node_modules/oysterun"), config = join(root, "host");
  const operationRoot = join(prefix, ".oysterun-update-p233"), previous = join(operationRoot, "previous-oysterun");
  for (const p of [join(active, "bin"), join(active, "host-service"), config, operationRoot]) mkdirSync(p, { recursive: true });
  const writePackage = (version) => writeFileSync(join(active, "package.json"), JSON.stringify({ name: "oysterun", version }));
  writeFileSync(join(active, "bin/oysterun.mjs"), "// fixture only");
  // This fixture models a hook-capable source; exact legacy loading has its own tests.
  writeFileSync(join(active, "host-service/lifecycle-user-path.mjs"), "// fixture hook capability");
  writePackage("1.5.7");
  const sourceHash = digestContinuityPackage(active);
  cpSync(active, previous, { recursive: true });
  writePackage("1.6.0-beta.23301");
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writeNodeNpmRuntimeIdentity(config, identity);
  const definition = join(root, "task.plist"), authority = join(config, "service-definition-authority.json");
  writeFileSync(definition, "source-definition"); writeFileSync(authority, '{"source":true}');
  const snapshotPath = join(operationRoot, "service-definition-snapshot.json");
  const snapshot = snapshotServiceDefinition({ definitionPath: definition, snapshotPath });
  const targetHash = continuityDigest("target-definition");
  writeFileSync(definition, "target-definition");
  const restartPath = join(config, "restart-restore-state.json");
  writeFileSync(restartPath, JSON.stringify({ schema: "oysterun_host_restart_restore_state", version: 1,
    storage_owner: "host_config_dir_restart_restore_state_json", state: "prepared", restart_id: "fresh-restart", stack_name: "p233_unit",
    prompt_replay_policy: "never_replay_prompts_or_terminal_commands" }));
  const id = "p233-runner", path = join(config, "operation_logs", `continuity-${id}.json`);
  const sessions = Array.from({ length: sessionCount }, (_, index) => index + 1).map((n) => ({ session_id: `session-${n}`, provider: "codex", provider_resume_id: `resume-${n}`,
    provider_thread_id: `resume-${n}`, agent_id: `agent-${n}`, agent_folder: join(root, `agent-${n}`), alive: true, ready: true,
    matrix_binding_host_session_id: `session-${n}`, matrix_room_id: `!session-${n}:task`,
    adapter_resume_identity_kind: "provider_metadata", adapter_registered: true,
    history_anchors: [{ event_id: `$event-${n}`, sha256: `event-hash-${n}` }] }));
  const host = { version: "1.5.7", pid: 100, package_root: active, process_cwd: join(active, "host-service"),
    node_version: identity.node_version, runtime_identity_digest: identity.toolchain_identity_digest,
    device_id: "task-device", config_dir: config, host_folder: config, browser_root: root, port: 49333, stack: "p233_unit",
    connection_mode: localRoute || directOnlyPublic ? "direct" : "cloud",
    managed_endpoint: retainedManagedDirect ? "https://retained-managed.example" :
      localRoute || directOnlyPublic ? null : "https://task.example",
    direct_host_url: localRoute ? null : directOnlyPublic ? "http://192.0.2.10:49333" : "http://127.0.0.1:49333",
    service_definition_path: definition,
    service_definition_sha256: snapshot.sha256 };
  prepareContinuity({ path, operationId: id, operationRoot, source: { version: "1.5.7", runtime_identity_digest: identity.toolchain_identity_digest },
    target: { version: "1.6.0-beta.23301", runtime_identity_digest: identity.toolchain_identity_digest }, baseline: { host, sessions, captured_at: new Date().toISOString() } });
  const globalLock = join(prefix, "lib/node_modules/.package-lock.json");
  writeFileSync(globalLock, "source-lock");
  const resources = { active_package_root: active, previous_package_root: previous, failed_package_root: join(operationRoot, "failed-oysterun"),
    global_lock_path: globalLock, saved_global_lock_path: join(operationRoot, "global-package-lock.json"),
    restart_restore_state_path: restartPath, saved_pre_handoff_restart_restore_state_path: join(operationRoot, "pre-handoff-restart-restore-state.json"),
    service_definition_path: definition, service_definition_snapshot_path: snapshotPath, service_definition_authority_path: authority,
    saved_service_definition_authority_path: join(operationRoot, "service-definition-authority.json"),
    source_service_render_bundle_path: join(operationRoot, "source-service-render-bundle.json"), mutation_journal_path: join(operationRoot, "update-mutation-journal.json") };
  const receipt = readContinuity(path, id);
  writeContinuityAtomic(path, { ...receipt, restart_id: "fresh-restart", resources,
    source: { ...receipt.source, package_tree_sha256: sourceHash, definition_snapshot_digest: continuityDigest(snapshot), service_definition_sha256: snapshot.sha256 },
    target: { ...receipt.target, service_definition_sha256: targetHash },
    retained_files: { runtime_identity: retainContinuityFile(join(config, "node-npm-runtime-identity.json"), join(operationRoot, "node-npm-runtime-identity.json")),
      service_authority: retainContinuityFile(authority, resources.saved_service_definition_authority_path),
      global_lock: retainContinuityFile(globalLock, resources.saved_global_lock_path),
      fresh_restart_state: retainContinuityFile(restartPath, join(operationRoot, "restart-restore-state.pre-restart.json")) } });
  writeUpdateOperationState({ operation_id: id, continuity_path: path, status: "restart_scheduled", running: true,
    transaction_kind: "update_latest_and_restart", current_version: "1.5.7", target_version: "1.6.0-beta.23301", restart_id: "fresh-restart" }, { configDir: config });
  const args = { operation_id: id, active_package_root: active, config_dir: config, node_bin: identity.node_path,
    npm_cli: identity.npm_cli_path, identity_digest: identity.toolchain_identity_digest, stack: "p233_unit",
    health_url: "http://127.0.0.1:49333/health", restart_id: "fresh-restart" };
  let pid = 100;
  const calls = [];
  const overrides = {
    // P452: rollback, finalize and Session checks read this test's own storage paths.
    env: testStorageEnv({ root, configDir: config }),
    inspectListener: () => pid ? [pid] : [],
    confirmStoppedService: () => !pid,
    qualificationTimeoutMs: 3,
    runService: (command) => { calls.push(command); if (command === "service:stop") { pid = 0; return; }
      recordContinuityRestartAttempt(path, id); pid = command === "service:start" ? 300 : 200; },
    observeContinuity: async ({ origin }) => ({ host: { ...host, pid, version: JSON.parse(readFileSync(join(active, "package.json"))).version,
      service_definition_sha256: existsSync(definition) ? continuityDigest(readFileSync(definition)) : "absent" }, sessions,
      restart_state: "consumed", restart_id: "fresh-restart", restore_result: { session_restore: {
        restored: sessions.map((row) => ({ session_id: row.session_id, restored_as_runtime: true, prompt_replay: false })), failed: [], skipped: [] } },
      authenticated_user_path: { pid }, route: { origin, device_id: host.device_id, operation_id: id, authenticated: true, http_status: 200 } }),
  };
  return { root, path, id, active, previous, config, operationRoot, sourceHash, sessions, args, overrides, calls, setPid: (value) => { pid = value; } };
}

// P412 2b: a target that passed its Host check is kept when a later check
// fails. Rollback scenarios make the target fail its Host check instead.
const failTargetHost = (seen) => seen.host.version === "1.5.7" ? seen
  : { ...seen, host: { ...seen.host, device_id: "target-failed-host-check" } };

function assertTargetRetained(f, code) {
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "CLEANED");
  assert.equal(receipt.target_retention.reason, "post_host_qualification_check_failed");
  assert.equal(receipt.first_failure.code, code);
  assert.equal(receipt.target_retention.failed_check.code, code);
  assert.equal(JSON.parse(readFileSync(join(f.active, "package.json"))).version, "1.6.0-beta.23301");
  assert.deepEqual(f.calls, ["service:restart"]);
  assert.equal(readUpdateOperationState({ configDir: f.config }).status, "update_complete");
  return receipt;
}

function commitFixture(f) {
  for (const state of CONTINUITY_STATES.slice(1, -1)) {
    advanceContinuity(f.path, f.id, state, state.endsWith("_QUALIFIED") ? { passed: true } : {});
  }
}

function bindAbsentLinuxDefinitionGeometry(f) {
  const receipt = readContinuity(f.path, f.id);
  const baseline = {
    ...receipt.baseline,
    host: {
      ...receipt.baseline.host,
      service_definition_sha256: "absent",
    },
  };
  writeContinuityAtomic(f.path, {
    ...receipt,
    baseline,
    baseline_digest: continuityDigest(baseline),
    source: { ...receipt.source, service_definition_sha256: "absent", definition_snapshot_digest: null },
    target: { ...receipt.target, service_definition_sha256: "absent" },
    resources: {
      ...receipt.resources,
      service_definition_path: null,
      service_definition_authority_path: null,
      service_definition_snapshot_path: null,
    },
    retained_files: {
      ...receipt.retained_files,
      service_authority: {
        path: null,
        saved_path: receipt.resources.saved_service_definition_authority_path,
        existed: false,
        mode: null,
        sha256: null,
      },
    },
  });
}

test("Linux all-absent recovery restores the retained package and non-definition assets", (t) => {
  const f = fixture(t);
  bindAbsentLinuxDefinitionGeometry(f);
  const receipt = readContinuity(f.path, f.id);
  rmSync(f.active, { recursive: true });
  rmSync(join(f.operationRoot, "service-definition-snapshot.json"));
  rmSync(receipt.baseline.host.service_definition_path);
  rmSync(join(f.config, "service-definition-authority.json"));
  writeFileSync(receipt.retained_files.runtime_identity.path, "changed-runtime");
  writeFileSync(receipt.retained_files.global_lock.path, "changed-lock");
  writeFileSync(receipt.retained_files.fresh_restart_state.path, "changed-restart");

  restoreContinuityAssets({
    path: f.path,
    operationId: f.id,
    configDir: f.config,
    activePackageRoot: f.active,
    env: f.overrides.env,
  });

  assert.equal(digestContinuityPackage(f.active), f.sourceHash);
  for (const key of ["runtime_identity", "global_lock", "fresh_restart_state"]) {
    const binding = receipt.retained_files[key];
    assert.equal(readFileSync(binding.path, "utf8"), readFileSync(binding.saved_path, "utf8"));
  }
  assert.equal(existsSync(receipt.baseline.host.service_definition_path), false);
  assert.equal(existsSync(join(f.config, "service-definition-authority.json")), false);
});

test("Linux rollback copy preserves receipt-bound directory modes despite the process umask", (t) => {
  const f = fixture(t);
  bindAbsentLinuxDefinitionGeometry(f);
  chmodSync(f.previous, 0o775);
  chmodSync(join(f.previous, "bin"), 0o775);
  const receipt = readContinuity(f.path, f.id);
  const sourceHash = digestContinuityPackage(f.previous);
  writeContinuityAtomic(f.path, {
    ...receipt,
    source: { ...receipt.source, package_tree_sha256: sourceHash },
  });
  rmSync(f.active, { recursive: true });
  const originalUmask = process.umask(0o022);
  try {
    restoreContinuityAssets({
      path: f.path,
      operationId: f.id,
      configDir: f.config,
      activePackageRoot: f.active,
    });
  } finally {
    process.umask(originalUmask);
  }
  assert.equal(digestContinuityPackage(f.active), sourceHash);
  assert.equal(lstatSync(f.active).mode & 0o777, 0o775);
  assert.equal(lstatSync(join(f.active, "bin")).mode & 0o777, 0o775);
});

test("Linux all-absent recovery rejects a populated retained authority binding", (t) => {
  const f = fixture(t);
  const original = readContinuity(f.path, f.id);
  bindAbsentLinuxDefinitionGeometry(f);
  const receipt = readContinuity(f.path, f.id);
  writeContinuityAtomic(f.path, {
    ...receipt,
    retained_files: {
      ...receipt.retained_files,
      service_authority: original.retained_files.service_authority,
    },
  });
  assert.throws(() => restoreContinuityAssets({
    path: f.path,
    operationId: f.id,
    configDir: f.config,
    activePackageRoot: f.active,
    env: f.overrides.env,
  }), { code: "p233_definition_binding" });
});

for (const key of ["runtime_identity", "global_lock", "fresh_restart_state"]) {
  test(`Linux all-absent recovery rejects tampered retained ${key}`, (t) => {
    const f = fixture(t);
    bindAbsentLinuxDefinitionGeometry(f);
    const receipt = readContinuity(f.path, f.id);
    const before = digestContinuityPackage(f.active);
    writeFileSync(receipt.retained_files[key].saved_path, `tampered-${key}`);
    assert.throws(() => restoreContinuityAssets({
      path: f.path,
      operationId: f.id,
      configDir: f.config,
      activePackageRoot: f.active,
    }), { code: "p233_file_digest" });
    assert.equal(digestContinuityPackage(f.active), before);
  });
}

test("Linux continuity finalization accepts only the receipt-bound all-absent definition geometry", (t) => {
  const f = fixture(t);
  bindAbsentLinuxDefinitionGeometry(f);
  const resources = validateContinuityResources(
    readContinuity(f.path, f.id), f.config, f.active
  );
  assert.equal(resources.absent_service_definition_bindings, true);
  commitFixture(f);
  finalizeContinuityAssets({
    path: f.path,
    operationId: f.id,
    configDir: f.config,
    activePackageRoot: f.active,
    env: f.overrides.env,
  });
  assert.equal(readContinuity(f.path, f.id).state, "CLEANED");
  assert.equal(existsSync(f.operationRoot), false);
});

test("Linux continuity rejects partial definition absence", (t) => {
  const f = fixture(t);
  bindAbsentLinuxDefinitionGeometry(f);
  const receipt = readContinuity(f.path, f.id);
  writeContinuityAtomic(f.path, {
    ...receipt,
    resources: {
      ...receipt.resources,
      service_definition_snapshot_path: join(f.operationRoot, "service-definition-snapshot.json"),
    },
  });
  assert.throws(() => validateContinuityResources(
    readContinuity(f.path, f.id), f.config, f.active
  ), { code: "p233_definition_binding" });
});

test("continuity rejects populated definition and authority mismatches", (t) => {
  for (const patch of [
    { service_definition_path: join(t.name, "wrong-definition") },
    { service_definition_authority_path: join(t.name, "wrong-authority") },
  ]) {
    const f = fixture(t);
    const receipt = readContinuity(f.path, f.id);
    writeContinuityAtomic(f.path, {
      ...receipt,
      resources: { ...receipt.resources, ...patch },
    });
    assert.throws(() => validateContinuityResources(
      readContinuity(f.path, f.id), f.config, f.active
    ), { code: "p233_definition_binding" });
  }
});

test("continuity rejects all-absent bindings when the Host geometry requires a definition", (t) => {
  const f = fixture(t);
  const receipt = readContinuity(f.path, f.id);
  writeContinuityAtomic(f.path, {
    ...receipt,
    resources: {
      ...receipt.resources,
      service_definition_path: null,
      service_definition_authority_path: null,
      service_definition_snapshot_path: null,
    },
  });
  assert.throws(() => validateContinuityResources(
    readContinuity(f.path, f.id), f.config, f.active
  ), { code: "p233_definition_binding" });
});

test("beta.14-style committed Linux receipt continues to cleanup only after every binding check passes", (t) => {
  const f = fixture(t);
  bindAbsentLinuxDefinitionGeometry(f);
  commitFixture(f);
  const committed = readContinuity(f.path, f.id);
  writeContinuityAtomic(f.path, {
    ...committed,
    resources: {
      ...committed.resources,
      saved_service_definition_authority_path: join(f.operationRoot, "tampered-authority.json"),
    },
  });
  assert.throws(() => finalizeContinuityAssets({
    path: f.path,
    operationId: f.id,
    configDir: f.config,
    activePackageRoot: f.active,
    env: f.overrides.env,
  }), { code: "p233_resource_binding" });
  assert.equal(readContinuity(f.path, f.id).state, "COMMITTED");
  assert.equal(existsSync(f.operationRoot), true);

  writeContinuityAtomic(f.path, committed);
  finalizeContinuityAssets({
    path: f.path,
    operationId: f.id,
    configDir: f.config,
    activePackageRoot: f.active,
    env: f.overrides.env,
  });
  assert.equal(readContinuity(f.path, f.id).state, "CLEANED");
  assert.equal(existsSync(f.operationRoot), false);
});

test("existing runner qualifies the dynamic live Sessions, commits, and only then cleans; repeat is restart-free", async (t) => {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  assert.deepEqual(readContinuity(f.path, f.id).transitions.map((r) => r.state), CONTINUITY_STATES);
  const fresh = readContinuity(f.path, f.id).qualifications.TUNNEL_QUALIFIED;
  assert.equal(fresh.host.pid, 200);
  assert.deepEqual(fresh.sessions.session_ids, f.sessions.map(row => row.session_id));
  assert.match(fresh.history_anchors_digest, /^[a-f0-9]{64}$/);
  assert.ok(Number.isFinite(Date.parse(fresh.requalified_at)));
  assert.deepEqual(f.calls, ["service:restart"]); assert.equal(existsSync(f.operationRoot), false);
  await runContinuityTransaction(f.args, f.overrides); assert.equal(f.calls.length, 1);
});

test("route-less local stack qualifies the exact lifecycle loopback origin", async (t) => {
  const f = fixture(t, { localRoute: true });
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const tunnel = readContinuity(f.path, f.id).qualifications.TUNNEL_QUALIFIED;
  assert.equal(tunnel.origin, "http://127.0.0.1:49333");
  assert.equal(tunnel.authenticated_user_path.pid, 200);
  assert.deepEqual(f.calls, ["service:restart"]);
});

test("legacy outer-v1 beta source normalizes null mode through committed binding anchors", async (t) => {
  const f = fixture(t);
  const legacy = f.sessions.map(({ matrix_binding_host_session_id, matrix_room_id,
    adapter_resume_identity_kind, adapter_registered, ...row }) => ({ ...row, resume_identity_kind: null }));
  writeFileSync(join(f.config, "routec-matrix-bindings.json"), JSON.stringify(Object.fromEntries(
    f.sessions.map((row) => [row.session_id, { host_session_id: row.session_id, matrix_room_id: row.matrix_room_id }]))));
  const retained = readContinuity(f.path, f.id);
  retained.baseline.sessions = legacy;
  retained.baseline_digest = continuityDigest(retained.baseline);
  writeContinuityAtomic(f.path, retained);
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    return { ...seen, sessions: seen.host.version === "1.5.7" ? legacy :
      f.sessions.map((row) => ({ ...row, resume_identity_kind: "provider_metadata" })) };
  };
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "CLEANED");
  assert.equal(receipt.schema, "oysterun.lifecycle_continuity.v1");
  assert.equal(receipt.identity_comparisons[0].normalized_source[0].resume_identity_kind, "provider_metadata");
  assert.equal(receipt.identity_comparisons[0].source[0].matrix_room_id, f.sessions[0].matrix_room_id);
});

test("receipt-restored Sessions may settle into the live roster before exact continuity comparison", async (t) => {
  const f = fixture(t);
  f.overrides.qualificationTimeoutMs = 1_500;
  const normal = f.overrides.observeContinuity;
  let targetSessionObservations = 0;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    if (seen.host.version === "1.5.7") return seen;
    targetSessionObservations += 1;
    return targetSessionObservations === 2
      ? { ...seen, sessions: seen.sessions.slice(1) }
      : seen;
  };
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "CLEANED");
  assert.equal(receipt.first_failure, null);
  assert.equal(receipt.identity_comparisons.some((row) => row.verdict.pending === true &&
    row.verdict.check === "roster_changed" && row.source.length === 2 && row.target.length === 1), true);
  assert.equal(receipt.identity_comparisons.at(-1).verdict.passed, true);
  assert.equal(targetSessionObservations >= 3, true);
});

test("partial restored roster never hides an observed Session identity failure", async (t) => {
  const f = fixture(t);
  const normal = f.overrides.observeContinuity;
  let targetSessionObservations = 0;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    if (seen.host.version === "1.5.7") return seen;
    targetSessionObservations += 1;
    return { ...seen, sessions: seen.sessions.slice(1).map((row) => ({
      ...row, matrix_room_id: "!wrong-room:task",
    })) };
  };
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = assertTargetRetained(f, "p233_session_matrix_room_id");
  assert.ok(targetSessionObservations >= 1);
  assert.equal(receipt.identity_comparisons.filter((row) => row.verdict.pending === true).length, 1);
  assert.equal(receipt.identity_comparisons.some((row) =>
    row.verdict.check === "session_matrix_room_id"), true);
});

test("permanent partial roster preserves bounded pending identity evidence before rollback", async (t) => {
  const f = fixture(t);
  f.overrides.qualificationTimeoutMs = 3;
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    return seen.host.version === "1.5.7" ? seen : { ...seen, sessions: seen.sessions.slice(1) };
  };
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = assertTargetRetained(f, "p233_roster_changed");
  const pending = receipt.identity_comparisons.find((row) => row.verdict.pending === true);
  assert.equal(pending.source.length, 2);
  assert.equal(pending.target.length, 1);
  assert.equal(pending.normalized_source.length, 2);
  assert.equal(pending.normalized_target.length, 1);
});

test("partial roster does not defer an explicit failed restore receipt", async (t) => {
  const f = fixture(t);
  const normal = f.overrides.observeContinuity;
  let targetSessionObservations = 0;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    if (seen.host.version === "1.5.7") return seen;
    targetSessionObservations += 1;
    return { ...seen, sessions: seen.sessions.slice(1), restore_result: { session_restore: {
      ...seen.restore_result.session_restore,
      failed: [{ session_id: f.sessions[0].session_id, reason: "provider_start_failed" }],
    } } };
  };
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = assertTargetRetained(f, "p233_restore_incomplete");
  assert.ok(targetSessionObservations >= 1);
  // The explicit failed restore stops before any identity comparison, so no pending roster
  // evidence can have been recorded (the kept target needs no rollback qualification).
  assert.equal(Object.hasOwn(receipt, "identity_comparisons"), false);
});

test("empty legacy Sessions retain an exact deterministic committed room", async (t) => {
  const f = fixture(t);
  const target = f.sessions.map((row) => ({ ...row,
    matrix_room_id: `!oysterun-routec-${row.session_id}:oysterun.local`,
    history_anchors: [], resume_identity_kind: "provider_metadata" }));
  const legacy = target.map(({ matrix_binding_host_session_id, matrix_room_id,
    adapter_resume_identity_kind, adapter_registered, ...row }) => ({ ...row, resume_identity_kind: null }));
  writeFileSync(join(f.config, "routec-matrix-bindings.json"), JSON.stringify(Object.fromEntries(
    target.map((row) => [row.session_id, { host_session_id: row.session_id,
      matrix_room_id: row.matrix_room_id, binding_source: "host_session_id_deterministic_room" }]))));
  const retained = readContinuity(f.path, f.id);
  retained.baseline.sessions = legacy;
  retained.baseline_digest = continuityDigest(retained.baseline);
  writeContinuityAtomic(f.path, retained);
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    return { ...seen, sessions: seen.host.version === "1.5.7" ? legacy : target,
      restore_result: { session_restore: { restored: target.map((row) => ({
        session_id: row.session_id, restored_as_runtime: true, prompt_replay: false })),
        failed: [], skipped: [] } } };
  };
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  assert.equal(readContinuity(f.path, f.id).state, "CLEANED");
});

// P659 (C25): a changed provider resume id is no longer a mismatch; agent_folder is an Oysterun-owned one.
for (const mismatch of ["agent_folder", "matrix_room", "duplicate"]) test(`legacy source ${mismatch} mismatch keeps the Host-qualified target and records it`, async (t) => {
  const f = fixture(t);
  const legacy = f.sessions.map(({ matrix_binding_host_session_id, matrix_room_id,
    adapter_resume_identity_kind, adapter_registered, ...row }) => ({ ...row, resume_identity_kind: null }));
  writeFileSync(join(f.config, "routec-matrix-bindings.json"), JSON.stringify(Object.fromEntries(
    f.sessions.map((row) => [row.session_id, { host_session_id: row.session_id, matrix_room_id: row.matrix_room_id }]))));
  const retained = readContinuity(f.path, f.id);
  retained.baseline.sessions = legacy;
  retained.baseline_digest = continuityDigest(retained.baseline);
  writeContinuityAtomic(f.path, retained);
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    if (seen.host.version === "1.5.7") return { ...seen, sessions: legacy };
    const sessions = f.sessions.map((row) => ({ ...row, resume_identity_kind: "provider_metadata" }));
    if (mismatch === "agent_folder") sessions[0].agent_folder = `${sessions[0].agent_folder}-moved`;
    if (mismatch === "matrix_room") sessions[0].matrix_room_id = "!other:task";
    if (mismatch === "duplicate") sessions.push(sessions[0]);
    return { ...seen, sessions };
  };
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "CLEANED");
  assert.equal(receipt.target_retention.failed_check.stage, "session_qualification");
  assert.equal(receipt.identity_comparisons.some((row) => !row.verdict.passed), true);
});

test("an unregistered old Direct receipt keeps the lifecycle grant on the exact loopback Host", async (t) => {
  assert.equal(resolveContinuityQualificationOrigin({
    managedEndpoint: null,
    loopbackOrigin: "http://127.0.0.1:49333",
  }), "http://127.0.0.1:49333");
  const f = fixture(t, { directOnlyPublic: true });
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const tunnel = readContinuity(f.path, f.id).qualifications.TUNNEL_QUALIFIED;
  assert.equal(tunnel.origin, "http://127.0.0.1:49333");
  assert.equal(tunnel.authenticated_user_path.pid, 200);
  assert.deepEqual(f.calls, ["service:restart"]);
});

// P296: the qualification route is the retained formal Host URL; a retired
// connection_mode or Direct URL in an old receipt never selects it.
test("an old Direct-mode receipt qualifies through its retained formal Host URL", async (t) => {
  assert.equal(resolveContinuityQualificationOrigin({
    managedEndpoint: "https://retained-managed.example",
    loopbackOrigin: "http://127.0.0.1:49333",
  }), "https://retained-managed.example");
  const f = fixture(t, { directOnlyPublic: true, retainedManagedDirect: true });
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const cleaned = readContinuity(f.path, f.id);
  assert.equal(cleaned.state, "CLEANED");
  assert.equal(cleaned.qualifications.TUNNEL_QUALIFIED.origin, "https://retained-managed.example");
  assert.equal(cleaned.baseline.host.connection_mode, "direct");
});

test("an old receipt without a mode binding proceeds without a mode read", async (t) => {
  const f = fixture(t, { directOnlyPublic: true, retainedManagedDirect: true });
  const receipt = readContinuity(f.path, f.id);
  delete receipt.baseline.host.connection_mode;
  receipt.baseline_digest = continuityDigest(receipt.baseline);
  writeContinuityAtomic(f.path, receipt);
  f.overrides.readPreRestartHealth = async () => ({ status: "ok", device_id: "task-device" });
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const cleaned = readContinuity(f.path, f.id);
  assert.equal(cleaned.state, "CLEANED");
  assert.equal("connection_mode" in cleaned.baseline.host, false);
  assert.equal(cleaned.legacy_connection_mode_binding, undefined);
});

test("a retired mode field that differs after upgrade does not fail continuity", async (t) => {
  const f = fixture(t, { directOnlyPublic: true });
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    if (seen.host.version === "1.5.7") return seen;
    const { connection_mode, direct_host_url, ...host } = seen.host;
    return { ...seen, host };
  };
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.first_failure, null);
  assert.equal(receipt.state, "CLEANED");
});

for (const [failure, code] of [["session", "p233_roster_changed"], ["history", "p233_history_anchor_changed"], ["tunnel", "p233_route_identity"]]) test(`late ${failure} failure keeps the Host-qualified target and records the check`, async (t) => {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    if (seen.host.version === "1.5.7") return seen;
    if (failure === "session") return { ...seen, sessions: seen.sessions.slice(0, 1) };
    if (failure === "history") return { ...seen, sessions: seen.sessions.map((r) => ({ ...r, history_anchors: [] })) };
    return options.origin.startsWith("https:") ? { ...seen, route: { ...seen.route, device_id: "wrong-device" } } : seen;
  };
  await runContinuityTransaction(f.args, f.overrides);
  assertTargetRetained(f, code);
  assert.equal(existsSync(f.operationRoot), false);
  assert.equal(readUpdateOperationState({ configDir: f.config }).operation_cleanup_completed, true);
});

test("a target that fails its Host check preserves assets, restores prior data binding and qualifies rollback", async (t) => {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    if (seen.host.version !== "1.5.7") assert.equal(existsSync(f.previous), true);
    return failTargetHost(seen);
  };
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "ROLLED_BACK_HEALTHY");
  assert.equal(receipt.first_failure.code, "p233_host_device_id");
  assert.equal(digestContinuityPackage(f.active), f.sourceHash);
  assert.equal(digestContinuityPackage(f.previous), f.sourceHash);
  assert.equal(readUpdateOperationState({ configDir: f.config }).operation_cleanup_completed, false);
  assert.throws(() => finalizeContinuityAssets({ path: f.path, operationId: f.id, configDir: f.config, activePackageRoot: f.active, env: f.overrides.env }), /COMMITTED/);
});

test("active-package-missing recovery is idempotent and never consumes the retained prior package", (t) => {
  const f = fixture(t); rmSync(f.active, { recursive: true });
  const args = { path: f.path, operationId: f.id, configDir: f.config, activePackageRoot: f.active };
  restoreContinuityAssets(args); restoreContinuityAssets(args);
  assert.equal(digestContinuityPackage(f.active), f.sourceHash);
  assert.equal(digestContinuityPackage(f.previous), f.sourceHash);
});

test("P233 recovery cannot use legacy consumed-envelope automatic closeout", (t) => {
  const f = fixture(t);
  const operation = { ...readUpdateOperationState({ configDir: f.config }), running: false };
  const result = buildHostLifecycleRecoveryPlan({ operation, continuityReceipt: readContinuity(f.path, f.id), supersededEvaluation: { eligible: true } });
  assert.equal(result.outcome, "owner_action_required");
  assert.equal(result.user_action.kind, "complete_update_and_restart");
  const failed = buildHostLifecycleRecoveryPlan({ operation, continuityReceipt: {
    ...readContinuity(f.path, f.id), state: "RECOVERY_REQUIRED", restart_attempted: false,
  }, restoreAvailability: { available: true } });
  assert.equal(failed.user_action.kind, "restore_and_restart");
  assert.equal(failed.user_action.target_version, "1.5.7");
  assert.doesNotMatch(failed.user_action.title, /could not start/);
});

test("a corrupt retained file rejects the complete pair before changing the active package", (t) => {
  const f = fixture(t), before = digestContinuityPackage(f.active);
  const r = readContinuity(f.path, f.id);
  writeFileSync(r.retained_files.runtime_identity.saved_path, "corrupt");
  assert.throws(() => restoreContinuityAssets({ path: f.path, operationId: f.id, configDir: f.config, activePackageRoot: f.active }), /changed/);
  assert.equal(digestContinuityPackage(f.active), before);
  assert.equal(digestContinuityPackage(f.previous), f.sourceHash);
});

test("interrupted disposable rollback copy can be reconstructed from the untouched prior package", (t) => {
  const f = fixture(t), partial = join(f.operationRoot, "restore-oysterun");
  mkdirSync(partial); writeFileSync(join(partial, "partial"), "interrupted copy");
  rmSync(f.active, { recursive: true });
  restoreContinuityAssets({ path: f.path, operationId: f.id, configDir: f.config, activePackageRoot: f.active });
  assert.equal(digestContinuityPackage(f.active), f.sourceHash);
  assert.equal(digestContinuityPackage(f.previous), f.sourceHash);
});

for (const boundary of CONTINUITY_STATES.slice(1, -1)) test(`continuation after durable ${boundary} never repeats a completed forward restart`, async (t) => {
  const f = fixture(t);
  for (const state of CONTINUITY_STATES.slice(1, CONTINUITY_STATES.indexOf(boundary) + 1)) {
    advanceContinuity(f.path, f.id, state, state.endsWith("_QUALIFIED") ? { passed: true } : {});
  }
  if (boundary !== "PACKAGE_SWITCHED") {
    if (boundary !== "COMMITTED") recordContinuityRestartAttempt(f.path, f.id);
    f.setPid(200);
  }
  // COMMITTED deliberately forbids another marker; reconstruct the observed
  // live PID without mutating that terminal authority.
  await runContinuityTransaction(f.args, f.overrides);
  assert.equal(readContinuity(f.path, f.id).state, "CLEANED");
  assert.deepEqual(f.calls, boundary === "PACKAGE_SWITCHED" ? ["service:restart"] : []);
  if (boundary !== "COMMITTED") {
    const committed = readContinuity(f.path, f.id).transitions.find(row => row.state === "COMMITTED");
    const fresh = committed.evidence.final_qualification;
    assert.equal(fresh.host.pid, 200);
    assert.deepEqual(fresh.tunnel.sessions.session_ids, f.sessions.map(row => row.session_id));
    assert.equal(fresh.tunnel.authenticated_user_path.pid, 200);
    assert.match(fresh.tunnel.history_anchors_digest, /^[a-f0-9]{64}$/);
    assert.ok(Number.isFinite(Date.parse(fresh.tunnel.requalified_at)));
  }
});

test("late prior-route recovery retries qualification without a second rollback restart or snapshot rewrite", async (t) => {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const normal = f.overrides.observeContinuity;
  let repaired = false;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    if (seen.host.version !== "1.5.7") return failTargetHost(seen);
    if (!repaired && options.origin.startsWith("https:")) return { ...seen, route: { ...seen.route, device_id: "route-not-ready" } };
    return seen;
  };
  await assert.rejects(runContinuityTransaction(f.args, f.overrides));
  const incomplete = readContinuity(f.path, f.id);
  assert.equal(incomplete.state, "RECOVERY_REQUIRED");
  assert.ok(incomplete.paired_restore_completed_at);
  assert.deepEqual(f.calls, ["service:restart", "service:stop", "service:start"]);
  const sentinel = JSON.stringify({ state: "consumed", restart_id: "fresh-restart", marker: "do not overwrite live recovery" });
  writeFileSync(incomplete.resources.restart_restore_state_path, sentinel);
  repaired = true;
  await runContinuityTransaction(f.args, f.overrides);
  assert.equal(readContinuity(f.path, f.id).state, "ROLLED_BACK_HEALTHY");
  assert.deepEqual(f.calls, ["service:restart", "service:stop", "service:start"]);
  assert.equal(readFileSync(incomplete.resources.restart_restore_state_path, "utf8"), sentinel);
});

test("a Session lost while waiting for the managed path cannot commit an earlier Session pass", async (t) => {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    return seen.host.version !== "1.5.7" && options.origin.startsWith("https:")
      ? { ...seen, sessions: seen.sessions.slice(0, 1) } : seen;
  };
  await runContinuityTransaction(f.args, f.overrides);
  const result = assertTargetRetained(f, "p233_roster_changed");
  assert.equal(result.qualifications.SESSIONS_QUALIFIED.passed, true);
  assert.equal(result.transitions.some((row) => row.state === "COMMITTED"), false);
});

test("explicit rollback after COMMITTED is rejected without service or asset mutation", async (t) => {
  const f = fixture(t);
  for (const state of CONTINUITY_STATES.slice(1, -1)) advanceContinuity(f.path, f.id, state, { passed: true });
  const before = digestContinuityPackage(f.active);
  await assert.rejects(runContinuityTransaction({ ...f.args, restore_before_restart: "1" }, f.overrides), { code: "p233_already_committed" });
  assert.equal(readContinuity(f.path, f.id).state, "COMMITTED");
  assert.equal(digestContinuityPackage(f.active), before);
  assert.equal(existsSync(f.previous), true);
  assert.deepEqual(f.calls, []);
});

test("Restart pre-stop rejection remains restart_attempted=false and explicit same-operation recovery uses its original snapshot", async (t) => {
  const f = fixture(t), r = readContinuity(f.path, f.id);
  writeFileSync(join(f.active, "package.json"), JSON.stringify({ name: "oysterun", version: "1.5.7" }));
  writeFileSync(r.resources.service_definition_path, "source-definition");
  const snapshot = retainContinuityFile(r.resources.restart_restore_state_path, `${f.path}.restore`);
  writeContinuityAtomic(f.path, { ...r, transaction_kind: "restart_only", operation_root: null,
    target: { ...r.source }, restart_only_snapshot: snapshot });
  writeUpdateOperationState({ ...readUpdateOperationState({ configDir: f.config }), transaction_kind: "restart_only" }, { configDir: f.config });
  const canonical = f.overrides.runService;
  f.overrides.runService = () => { throw new Error("restart preflight rejected before stop"); };
  await assert.rejects(runContinuityTransaction(f.args, f.overrides), /before stop/);
  const failed = readContinuity(f.path, f.id);
  assert.equal(failed.state, "RECOVERY_REQUIRED");
  assert.equal(failed.restart_attempted, false);
  assert.equal(readUpdateOperationState({ configDir: f.config }).status, "restart_recovery_required");
  assert.equal(existsSync(snapshot.saved_path), true);
  f.overrides.runService = canonical;
  const manifest = readFileSync(join(f.active, "package.json"));
  writeFileSync(join(f.active, "package.json"), '{"name":"oysterun","version":"wrong-package"}');
  await assert.rejects(runContinuityTransaction({ ...f.args, recover_restart: "1" }, f.overrides), { code: "p233_original_package_definition" });
  assert.deepEqual(f.calls, []);
  assert.equal(readContinuity(f.path, f.id).restart_attempted, false);
  writeFileSync(join(f.active, "package.json"), manifest);
  await runContinuityTransaction({ ...f.args, recover_restart: "1" }, f.overrides);
  assert.equal(readContinuity(f.path, f.id).state, "ROLLED_BACK_HEALTHY");
  assert.equal(readContinuity(f.path, f.id).restart_attempted, true);
  assert.equal(readContinuity(f.path, f.id).first_failure.restart_attempted, false);
  assert.deepEqual(f.calls, ["service:restart"]);
  assert.equal(existsSync(snapshot.saved_path), true);
  await runContinuityTransaction({ ...f.args, recover_restart: "1" }, f.overrides);
  assert.deepEqual(f.calls, ["service:restart"]);
});

test("Linux restart recovery accepts only a still-absent service definition", async (t) => {
  const f = fixture(t), r = readContinuity(f.path, f.id);
  writeFileSync(join(f.active, "package.json"), JSON.stringify({ name: "oysterun", version: "1.5.7" }));
  rmSync(r.resources.service_definition_path);
  const snapshot = retainContinuityFile(r.resources.restart_restore_state_path, `${f.path}.restore`);
  writeContinuityAtomic(f.path, {
    ...r,
    transaction_kind: "restart_only",
    operation_root: null,
    source: { ...r.source, service_definition_sha256: "absent" },
    target: { ...r.source, service_definition_sha256: "absent" },
    restart_only_snapshot: snapshot,
  });
  writeUpdateOperationState({
    ...readUpdateOperationState({ configDir: f.config }),
    transaction_kind: "restart_only",
  }, { configDir: f.config });
  const canonical = f.overrides.runService;
  f.overrides.runService = () => { throw new Error("restart preflight rejected before stop"); };
  await assert.rejects(runContinuityTransaction(f.args, f.overrides), /before stop/);
  f.overrides.runService = canonical;
  await runContinuityTransaction({ ...f.args, recover_restart: "1" }, f.overrides);
  assert.equal(readContinuity(f.path, f.id).state, "ROLLED_BACK_HEALTHY");
  assert.deepEqual(f.calls, ["service:restart"]);

  const g = fixture(t), original = readContinuity(g.path, g.id);
  writeFileSync(join(g.active, "package.json"), JSON.stringify({ name: "oysterun", version: "1.5.7" }));
  rmSync(original.resources.service_definition_path);
  const saved = retainContinuityFile(original.resources.restart_restore_state_path, `${g.path}.restore`);
  writeContinuityAtomic(g.path, {
    ...original,
    transaction_kind: "restart_only",
    operation_root: null,
    source: { ...original.source, service_definition_sha256: "absent" },
    target: { ...original.source, service_definition_sha256: "absent" },
    restart_only_snapshot: saved,
  });
  writeUpdateOperationState({
    ...readUpdateOperationState({ configDir: g.config }),
    transaction_kind: "restart_only",
  }, { configDir: g.config });
  g.overrides.runService = () => { throw new Error("restart preflight rejected before stop"); };
  await assert.rejects(runContinuityTransaction(g.args, g.overrides), /before stop/);
  writeFileSync(original.resources.service_definition_path, "unexpected-definition");
  await assert.rejects(
    runContinuityTransaction({ ...g.args, recover_restart: "1" }, g.overrides),
    { code: "p233_original_package_definition" }
  );
  assert.deepEqual(g.calls, []);
});

// P267: human login is supplementary evidence, not a mutation completion gate.
test("healthy update closes without login beyond the old wait deadline and preserves later Sessions", async (t) => {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => ({ ...await normal(options), authenticated_user_path: null });
  await runContinuityTransaction(f.args, f.overrides);
  await new Promise(resolve => setTimeout(resolve, 20)); // former fixture deadline is 3ms
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "CLEANED");
  assert.equal(receipt.user_path_verification.status, "pending");
  assert.ok(receipt.snapshot_replay_retired_at);
  assert.equal(JSON.parse(readFileSync(join(f.config, "restart-restore-state.json"))).state, "retired");
  const { isUpdateOperationBlocking } = await import("./update-reminder-state.mjs");
  assert.equal(isUpdateOperationBlocking(readUpdateOperationState({ configDir: f.config })), false);
  f.sessions.push({ ...f.sessions[0], session_id: "created-after-closeout" });
  const before = JSON.stringify(f.sessions);
  const { recordContinuityUserPath, readContinuityUserPath } = await import("./lifecycle-user-path.mjs");
  const expected = receipt.user_path_verification;
  for (const bad of [{ ...expected, pid: 100 }, { ...expected, origin: "https://wrong.example" }]) {
    assert.equal(recordContinuityUserPath(f.path, f.id, { ...bad, observed_at: new Date().toISOString() }), false);
  }
  assert.equal(recordContinuityUserPath(f.path, f.id, { ...expected, observed_at: new Date().toISOString() }), true);
  assert.equal(readContinuityUserPath(f.path, receipt).status, "verified");
  assert.equal(recordContinuityUserPath(f.path, f.id, { ...expected, observed_at: new Date().toISOString() }), false);
  assert.deepEqual(readContinuity(f.path, f.id), receipt); // login never rewrites mutation history
  await runContinuityTransaction(f.args, f.overrides);
  await assert.rejects(runContinuityTransaction({ ...f.args, restore_before_restart: "1" }, f.overrides), { code: "p233_already_committed" });
  assert.equal(JSON.stringify(f.sessions), before);
  assert.deepEqual(f.calls, ["service:restart"]);
});

test("P338 a first start that migrates storage past the runner lease completes the update without recovery", async (t) => {
  const { shouldRequireUpdateOperationRecovery, UPDATE_RESTART_RUNNER_LEASE_MS, lifecycleRunnerIsAlive } = await import("./update-reminder-state.mjs");
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const canonical = f.overrides.runService;
  const decisions = [];
  f.overrides.runService = (command, options) => {
    if (command === "service:restart") {
      // The replacement Host reads update state after a 13-minute migration.
      const operation = readUpdateOperationState({ configDir: f.config });
      const start = Date.parse(operation.updated_at);
      for (let minute = 1; minute <= 13; minute++)
        decisions.push(shouldRequireUpdateOperationRecovery(operation, {
          nowMs: start + minute * 60_000, isRunnerAlive: () => lifecycleRunnerIsAlive(f.config, f.id) }));
      assert.ok(13 * 60_000 > UPDATE_RESTART_RUNNER_LEASE_MS);
    }
    return canonical(command, options);
  };
  await runContinuityTransaction(f.args, f.overrides);
  assert.deepEqual(decisions, Array(13).fill(false));
  assert.equal(readContinuity(f.path, f.id).state, "CLEANED");
  assert.equal(readUpdateOperationState({ configDir: f.config }).status, "update_complete");
  assert.equal(lifecycleRunnerIsAlive(f.config, f.id), false, "the finished runner released its lock");
});

test("P339 a Claude Session whose session/load keeps progressing for 45 s qualifies and the update completes", async (t) => {
  const { EventEmitter } = await import("node:events");
  const { ClaudeCodeSession } = await import("./adapters/claude-code-adapter.mjs");
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  // P452: the Claude adapter's ACP trace goes to this test's own temp root, not
  // to the inherited OYSTERUN_CONFIG_DIR.
  const previousTracePath = process.env.OYSTERUN_CLAUDE_ACP_TRACE_PATH;
  process.env.OYSTERUN_CLAUDE_ACP_TRACE_PATH = join(f.root, "claude-acp-jsonrpc-trace.jsonl");
  t.after(() => {
    if (previousTracePath === undefined) delete process.env.OYSTERUN_CLAUDE_ACP_TRACE_PATH;
    else process.env.OYSTERUN_CLAUDE_ACP_TRACE_PATH = previousTracePath;
  });
  f.overrides.qualificationTimeoutMs = 180_000;
  const retained = readContinuity(f.path, f.id);
  retained.baseline.sessions = retained.baseline.sessions.map((row, index) => index === 0 ? { ...row, provider: "claude" } : row);
  retained.baseline_digest = continuityDigest(retained.baseline);
  writeContinuityAtomic(f.path, retained);
  const rows = retained.baseline.sessions;
  // Fake claude-agent-acp: session/load replays 1,500 updates over 45 s before it answers.
  let replayed = 0;
  const spawnFn = () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter(); proc.stderr = new EventEmitter();
    proc.stdout.setEncoding = () => {}; proc.stderr.setEncoding = () => {};
    const send = (message) => proc.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    proc.stdin = { writable: true, end() {}, write(chunk) {
      const request = JSON.parse(String(chunk));
      if (!("id" in request)) return;
      if (request.method !== "session/load") {
        setTimeout(() => send({ id: request.id, result: request.method === "initialize" ? { capabilities: { loadSession: true } } : {} }), 2);
        return;
      }
      proc.replay = setInterval(() => {
        replayed += 1;
        send({ method: "session/update", params: { sessionId: request.params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `replayed ${replayed}` } } } });
        if (replayed === 1500) {
          clearInterval(proc.replay);
          send({ id: request.id, result: { sessionId: request.params.sessionId, configOptions: [], commands: [] } });
        }
      }, 30);
    } };
    proc.kill = () => { clearInterval(proc.replay); queueMicrotask(() => proc.emit("exit", null, "SIGTERM")); };
    return proc;
  };
  let claude = null;
  const canonical = f.overrides.runService;
  f.overrides.runService = (command, options) => {
    const result = canonical(command, options);
    // The replacement Host restores the Claude Session through the shared adapter path.
    if (command === "service:restart") {
      claude = new ClaudeCodeSession({ sessionId: rows[0].session_id, cwd: f.root, resumeSessionId: rows[0].provider_resume_id,
        spawnFn, runnerResolution: { runner_path: "/tmp/p339-fake-claude-agent-acp", runner_source: "p339_fixture" },
        claudeCliResolution: { resolved_command: process.execPath, source: "p339_fixture" } });
    }
    return result;
  };
  t.after(() => claude?.stop());
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await normal(options);
    if (seen.host.version === "1.5.7") return { ...seen, sessions: rows };
    // As on the Host, a Session that is not ready yet is absent from the live roster.
    return { ...seen, sessions: rows.filter((row) => row.provider !== "claude" || claude?.ready === true),
      restore_result: { session_restore: { restored: rows.map((row) => ({ session_id: row.session_id, restored_as_runtime: true, prompt_replay: false })),
        failed: [], skipped: [] } } };
  };
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(replayed, 1500);
  assert.ok(claude.getReadinessDiagnostic().stage_timings["session/load"].duration_ms > 44_000);
  assert.equal(receipt.qualifications.SESSIONS_QUALIFIED.passed, true);
  assert.equal(receipt.first_failure, null);
  assert.equal(receipt.state, "CLEANED");
  assert.equal(readUpdateOperationState({ configDir: f.config }).status, "update_complete");
  assert.equal(receipt.identity_comparisons.some((row) => row.verdict.pending === true && row.verdict.check === "roster_changed"), true,
    "the checker waited for the loading Claude Session");
});

test("successful rollback without login closes failed update and late recovery cannot replay its snapshot", async (t) => {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async options => {
    const seen = failTargetHost(await normal(options));
    return { ...seen, authenticated_user_path: null,
      sessions: seen.host.version === "1.5.7" ? seen.sessions : [] };
  };
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "ROLLED_BACK_HEALTHY");
  assert.equal(receipt.user_path_verification.status, "pending");
  assert.ok(receipt.first_failure);
  const { isUpdateOperationBlocking } = await import("./update-reminder-state.mjs");
  assert.equal(isUpdateOperationBlocking(readUpdateOperationState({ configDir: f.config })), false);
  const count = f.calls.length;
  f.sessions.push({ ...f.sessions[0], session_id: "new-after-recovery" });
  f.overrides.observeContinuity = () => { throw Error("terminal recovery must not requalify old roster"); };
  await runContinuityTransaction({ ...f.args, restore_before_restart: "1" }, f.overrides);
  assert.equal(f.calls.length, count);
  assert.equal(f.sessions.at(-1).session_id, "new-after-recovery");
  assert.throws(() => restoreContinuityAssets({ path:f.path, operationId:f.id, configDir:f.config, activePackageRoot:f.active }), /Terminal/);
});

test("retained stopped-runner recovery rechecks an already-restored Host without restart or snapshot replay", async (t) => {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const normal = f.overrides.observeContinuity;
  let repaired = false;
  f.overrides.observeContinuity = async options => {
    const seen = await normal(options);
    if (seen.host.version !== "1.5.7") return failTargetHost({ ...seen, sessions: [] });
    return { ...seen, authenticated_user_path: null,
      route: !repaired && options.origin.startsWith("https:") ? { ...seen.route, device_id: "wrong" } : seen.route };
  };
  await assert.rejects(runContinuityTransaction(f.args, f.overrides));
  assert.equal(readContinuity(f.path,f.id).state,"RECOVERY_REQUIRED");
  const count=f.calls.length;
  const snapshot=join(f.config,"restart-restore-state.json");
  const consumed=JSON.stringify({state:"consumed",restart_id:"fresh-restart",sentinel:"retained"});
  writeFileSync(snapshot,consumed);
  repaired=true;
  await runContinuityTransaction({...f.args,recheck_only:"1"},f.overrides);
  assert.equal(readContinuity(f.path,f.id).state,"ROLLED_BACK_HEALTHY");
  assert.equal(readContinuity(f.path,f.id).user_path_verification.status,"pending");
  assert.equal(readFileSync(snapshot,"utf8"),consumed);
  assert.equal(f.calls.length,count);
});

test("read-only restoration recheck cannot repair an actually incomplete restore or release protection", async (t) => {
  const f=fixture(t); advanceContinuity(f.path,f.id,"PACKAGE_SWITCHED");
  const normal=f.overrides.observeContinuity;
  f.overrides.observeContinuity=async options=>failTargetHost({...await normal(options),sessions:[]});
  await assert.rejects(runContinuityTransaction(f.args,f.overrides));
  const calls=f.calls.length;
  await assert.rejects(runContinuityTransaction({...f.args,recheck_only:"1"},f.overrides));
  assert.equal(f.calls.length,calls);
  const operation=readUpdateOperationState({configDir:f.config});
  const {isUpdateOperationBlocking}=await import("./update-reminder-state.mjs");
  assert.equal(isUpdateOperationBlocking(operation),true);
  assert.equal(readContinuity(f.path,f.id).state,"RECOVERY_REQUIRED");
});

for (const mode of ["failed", "exited"]) test(`${mode} prior providers recover through the same operation after the fault is removed`, async (t) => {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const normal = f.overrides.observeContinuity;
  const service = f.overrides.runService;
  let fault = true, resumed = false;
  f.overrides.runService = (command) => {
    service(command);
    if (!fault && command === "service:start") resumed = true;
  };
  f.overrides.observeContinuity = async (options) => {
    const seen = failTargetHost(await normal(options));
    return resumed ? seen : mode === "exited" ? { ...seen, sessions: [], desired_session_restore: { valid: true, sessions: seen.sessions.map(row => ({ ...row, state: "failed", reason: "provider_runtime_exited" })) } } : { ...seen, sessions: [], restore_result: { session_restore: {
      restored: [], skipped: [], failed: f.sessions.map(row => ({ session_id: row.session_id, reason: "provider exited 73" })) } } };
  };
  await assert.rejects(runContinuityTransaction(f.args, f.overrides));
  assert.equal(readContinuity(f.path, f.id).state, "RECOVERY_REQUIRED");
  assert.deepEqual(f.calls, ["service:restart", "service:stop", "service:start"]);
  fault = false;
  await runContinuityTransaction({ ...f.args, restore_before_restart: "1" }, f.overrides);
  const done = readContinuity(f.path, f.id);
  assert.equal(done.operation_id, f.id);
  assert.equal(done.state, "ROLLED_BACK_HEALTHY");
  assert.ok(done.snapshot_replay_retired_at);
  assert.deepEqual(f.calls, ["service:restart", "service:stop", "service:start", "service:stop", "service:start"]);
  f.overrides.observeContinuity = () => { throw Error("must not replay after terminal closeout/new Session"); };
  await runContinuityTransaction(f.args, f.overrides);
  assert.equal(f.calls.length, 5);
});

for (const drift of ["unknown absence", "new Session", "exited identity", "host identity", "ambiguous listener", "active runner"]) {
  test(`prior-provider retry preserves protection for ${drift}`, async (t) => {
    const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
    const normal = f.overrides.observeContinuity;
    let retry = false;
    f.overrides.observeContinuity = async (options) => {
      const seen = failTargetHost(await normal(options));
      const dead = seen.sessions.map(row => ({ ...row, alive: false, ready: false }));
      if (retry && drift === "unknown absence") return { ...seen, sessions: [] };
      if (retry && drift === "exited identity") dead[0].agent_folder = "/unrelated-folder";
      return { ...seen, host: retry && drift === "host identity" ? { ...seen.host, device_id: "unrelated-host" } : seen.host,
        sessions: retry && drift === "new Session" ? [{ ...seen.sessions[0], session_id: "new-session" }] : [], desired_session_restore: { valid: true, sessions: dead.map(row => ({ ...row, state: "failed", reason: "provider_runtime_exited" })) } };
    };
    await assert.rejects(runContinuityTransaction(f.args, f.overrides));
    retry = true;
    if (drift === "ambiguous listener") f.overrides.inspectListener = () => [300, 301];
    if (drift === "active runner") {
      mkdirSync(`${f.path}.runner`);
      writeFileSync(`${f.path}.runner/owner.json`, JSON.stringify({ operation_id: f.id, pid: process.pid }));
    }
    const before = readFileSync(readContinuity(f.path, f.id).resources.restart_restore_state_path);
    await assert.rejects(runContinuityTransaction({ ...f.args, restore_before_restart: "1" }, f.overrides));
    assert.equal(readContinuity(f.path, f.id).state, "RECOVERY_REQUIRED");
    assert.deepEqual(f.calls, ["service:restart", "service:stop", "service:start"]);
    assert.deepEqual(readFileSync(readContinuity(f.path, f.id).resources.restart_restore_state_path), before);
  });
}


test('AT03 malformed private lifecycle probe grants fail without JSON body fragments',async t=>{
 const f=fixture(t);const {continuityProbeGrantPath,ensureContinuityProbeGrant,fetchContinuityObservation,verifyContinuityProbeGrant}=await import('./lifecycle-continuity-probe.mjs');const marker='P299_PRIVATE_PROBE_MUST_NOT_ESCAPE';
 writeFileSync(continuityProbeGrantPath(f.config,f.id),'{"token":"'+marker+'" invalid}',{mode:0o600});
 assert.throws(()=>ensureContinuityProbeGrant(f.config,f.id),error=>/grant JSON is invalid/.test(error.message)&&!error.message.includes(marker));
 await assert.rejects(fetchContinuityObservation({configDir:f.config,operationId:f.id,origin:'https://task.example'}),error=>/grant JSON is invalid/.test(error.message)&&!error.message.includes(marker));
 assert.equal(verifyContinuityProbeGrant(f.config,f.id,'synthetic'),false);
});

function crashLoopingTargetFixture(t, { stopProvesAbsence = true } = {}) {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  // The target cannot start: canonical restart fails, nothing listens, and the
  // launchd job stays loaded (relaunching it) until the exact stack is stopped.
  let jobLoaded = true;
  f.overrides.confirmStoppedService = () => !jobLoaded;
  const canonical = f.overrides.runService;
  f.overrides.runService = (command) => {
    if (command === "service:restart") {
      f.calls.push(command); recordContinuityRestartAttempt(f.path, f.id); f.setPid(0);
      throw new Error("canonical Oysterun service:restart failed with status 1");
    }
    if (command === "service:stop" && stopProvesAbsence) jobLoaded = false;
    return canonical(command);
  };
  return f;
}

test("P299 a target that keeps exiting rolls back after the exact stack job is stopped", async (t) => {
  const f = crashLoopingTargetFixture(t);
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "ROLLED_BACK_HEALTHY");
  assert.deepEqual(f.calls, ["service:restart", "service:stop", "service:start"]);
  assert.equal(JSON.parse(readFileSync(join(f.active, "package.json"))).version, "1.5.7");
});

test("P299 the offline recovery guard still refuses when the stop cannot prove the job is gone", async (t) => {
  const f = crashLoopingTargetFixture(t, { stopProvesAbsence: false });
  await assert.rejects(runContinuityTransaction(f.args, f.overrides), /service:restart failed|confirm the exact service job is stopped/);
  const operation = readUpdateOperationState({ configDir: f.config });
  assert.equal(operation.recovery_boundary, "p233_service_stop_unproven");
  assert.deepEqual(f.calls, ["service:restart", "service:stop"]);
});

function linuxPidFileTargetFixture(t, pidFileValue) {
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...original, value: "linux" });
  t.after(() => Object.defineProperty(process, "platform", original));
  const f = crashLoopingTargetFixture(t);
  // The pid-file supervisor has no service job; the default proof reads it.
  delete f.overrides.confirmStoppedService;
  const pidFile = join(f.root, "run", "oysterun-host-p233_unit.pid");
  mkdirSync(join(f.root, "run"), { recursive: true });
  writeFileSync(pidFile, String(pidFileValue));
  f.overrides.resolvePidFileBinding = (host) => {
    assert.deepEqual([host.stack, host.config_dir, host.port], ["p233_unit", f.config, 49333]);
    return { pidFile, originFile: join(f.root, "run", "oysterun-host-p233_unit.origin.tsv") };
  };
  return f;
}

test("P312 Linux offline recovery rolls back a stopped pid-file Host without a service stop", async (t) => {
  const exited = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  const f = linuxPidFileTargetFixture(t, Number(exited.stdout));
  await runContinuityTransaction(f.args, f.overrides);
  assert.equal(readContinuity(f.path, f.id).state, "ROLLED_BACK_HEALTHY");
  assert.deepEqual(f.calls, ["service:restart", "service:start"]);
  assert.equal(JSON.parse(readFileSync(join(f.active, "package.json"))).version, "1.5.7");
});

test("P312 Linux offline recovery refuses a live pid-file process that has no listener", async (t) => {
  const f = linuxPidFileTargetFixture(t, process.pid);
  await assert.rejects(runContinuityTransaction(f.args, f.overrides), /service:restart failed|confirm the exact service job is stopped/);
  assert.equal(readUpdateOperationState({ configDir: f.config }).recovery_boundary, "p233_service_stop_unproven");
  assert.deepEqual(f.calls, ["service:restart"]);
  assert.equal(JSON.parse(readFileSync(join(f.active, "package.json"))).version, "1.6.0-beta.23301");
});

// P450: a Host restart or an update whose new Host passed its Host check is
// kept; the original snapshot's missing Sessions are re-attached once.
function restartOnlyFixture(t) {
  const f = fixture(t), r = readContinuity(f.path, f.id);
  writeFileSync(join(f.active, "package.json"), JSON.stringify({ name: "oysterun", version: "1.5.7" }));
  writeFileSync(r.resources.service_definition_path, "source-definition");
  const snapshot = retainContinuityFile(r.resources.restart_restore_state_path, `${f.path}.restore`);
  writeContinuityAtomic(f.path, { ...r, transaction_kind: "restart_only", operation_root: null,
    target: { ...r.source }, restart_only_snapshot: snapshot });
  writeUpdateOperationState({ ...readUpdateOperationState({ configDir: f.config }), transaction_kind: "restart_only",
    lifecycle_progress: { schema: "oysterun.lifecycle_progress.v1", kind: "restart", current_step: 2, total_steps: 3,
      stage: "restart_countdown", status: "running", stage_started_at: new Date().toISOString() } }, { configDir: f.config });
  const reattachCalls = [];
  f.overrides.requestReattach = async () => {
    reattachCalls.push(f.calls.length);
    return { status: "completed", reattached: [], still_failed: [{ session_id: "session-2", session_name: "Two", reason: "provider_runtime_exited" }],
      skipped: [{ session_id: "session-1", reason: "already_running" }],
      not_running: [{ session_id: "session-2", session_name: "Two", reason: "provider_runtime_exited" }] };
  };
  return { ...f, reattachCalls };
}

const missingSecondSession = (normal) => async (options) => {
  const seen = await normal(options);
  return seen.host.pid === 100 ? seen : { ...seen, sessions: seen.sessions.slice(0, 1),
    restore_result: { session_restore: { restored: [seen.sessions[0]].map((row) => ({ session_id: row.session_id, restored_as_runtime: true, prompt_replay: false })),
      failed: [{ session_id: "session-2", reason: "provider_runtime_resume_start_failed" }], skipped: [] } } };
};

test("P450 a Host restart with a Session that did not come back keeps the restarted Host and re-attaches once", async (t) => {
  const f = restartOnlyFixture(t);
  f.overrides.observeContinuity = missingSecondSession(f.overrides.observeContinuity);
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "CLEANED");
  assert.equal(receipt.target_retention.reattach.not_running[0].session_id, "session-2");
  assert.deepEqual(f.calls, ["service:restart"]);
  assert.deepEqual(f.reattachCalls, [1]);
  const operation = readUpdateOperationState({ configDir: f.config });
  assert.equal(operation.status, "restart_complete");
  assert.equal(operation.running, false);
  assert.equal(operation.lifecycle_progress.status, "complete");
  // A repeated runner closes from the terminal receipt: no second restart or re-attach.
  await runContinuityTransaction(f.args, f.overrides);
  assert.deepEqual(f.calls, ["service:restart"]);
  assert.deepEqual(f.reattachCalls, [1]);
});

test("P450 a Host restart that left nothing listening starts the service once and keeps the started Host", async (t) => {
  const f = restartOnlyFixture(t);
  const canonical = f.overrides.runService;
  f.overrides.runService = (command) => {
    canonical(command);
    if (command === "service:restart") f.setPid(0);
  };
  await runContinuityTransaction(f.args, f.overrides);
  assert.deepEqual(f.calls, ["service:restart", "service:start"]);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "CLEANED");
  assert.ok(receipt.restart_start_retried_at);
  assert.equal(receipt.target_retention.host.pid, 300);
  assert.equal(readUpdateOperationState({ configDir: f.config }).status, "restart_complete");
});

test("P450 a Host restart that still has no listener after one start stays for a manual check", async (t) => {
  const f = restartOnlyFixture(t);
  const canonical = f.overrides.runService;
  f.overrides.runService = (command) => { canonical(command); f.setPid(0); };
  await assert.rejects(runContinuityTransaction(f.args, f.overrides));
  assert.deepEqual(f.calls, ["service:restart", "service:start"]);
  assert.equal(readContinuity(f.path, f.id).state, "RECOVERY_REQUIRED");
  assert.equal(readUpdateOperationState({ configDir: f.config }).status, "restart_recovery_required");
  assert.deepEqual(f.reattachCalls, []);
});

test("P450 a Host restart with two listeners is never kept automatically", async (t) => {
  const f = restartOnlyFixture(t);
  f.overrides.observeContinuity = missingSecondSession(f.overrides.observeContinuity);
  const listeners = f.overrides.inspectListener;
  let restarted = false;
  const canonical = f.overrides.runService;
  f.overrides.runService = (command) => { canonical(command); restarted = true; };
  f.overrides.inspectListener = () => restarted ? [200, 201] : listeners();
  await assert.rejects(runContinuityTransaction(f.args, f.overrides));
  assert.equal(readContinuity(f.path, f.id).state, "RECOVERY_REQUIRED");
  assert.deepEqual(f.reattachCalls, []);
});

test("P450 an update whose Session did not come back keeps the new version after one re-attach", async (t) => {
  const f = fixture(t);
  const reattachCalls = [];
  f.overrides.requestReattach = async () => { reattachCalls.push(true);
    return { status: "completed", not_running: [{ session_id: "session-2", session_name: "Two", reason: "provider_runtime_exited" }] }; };
  f.overrides.observeContinuity = missingSecondSession(f.overrides.observeContinuity);
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  await runContinuityTransaction(f.args, f.overrides);
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "CLEANED");
  assert.equal(receipt.target_retention.reattach.not_running.length, 1);
  assert.equal(reattachCalls.length, 1);
  assert.equal(readUpdateOperationState({ configDir: f.config }).status, "update_complete");
  assert.equal(JSON.parse(readFileSync(join(f.active, "package.json"))).version, "1.6.0-beta.23301");
});

test("P450 the last step is shown while the canonical restart runs", async (t) => {
  const f = restartOnlyFixture(t);
  let stepDuringRestart = null;
  const canonical = f.overrides.runService;
  f.overrides.runService = (command) => {
    stepDuringRestart = readUpdateOperationState({ configDir: f.config }).lifecycle_progress?.current_step;
    canonical(command);
  };
  await runContinuityTransaction(f.args, f.overrides);
  assert.equal(stepDuringRestart, 3);
});

test("P450 with P436: a rollback stopped by the chat database journal starts the new version again with the recovery prompt", async (t) => {
  const f = fixture(t); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => failTargetHost(await normal(options));
  f.overrides.restorePairedAssets = () => {
    const error = new Error("routec_matrix WAL checkpoint could not finish because a database holder is still active.");
    error.code = "p436_journal_checkpoint_busy";
    error.recovery_prompt = "Continue the retained Oysterun rollback without changing databases by hand.";
    error.journal_compatibility = { store: "routec_matrix", status: "failed", code: "p436_journal_checkpoint_busy", reason: "busy" };
    throw error;
  };
  await assert.rejects(runContinuityTransaction(f.args, f.overrides), /database holder/);
  assert.deepEqual(f.calls, ["service:restart", "service:stop", "service:start"], "the new version is started again once");
  const operation = readUpdateOperationState({ configDir: f.config });
  assert.equal(operation.status, "update_recovery_required");
  assert.equal(operation.running, false);
  assert.equal(operation.next_safe_action, "restore_and_restart", "the prompt's service:restore continues the same operation");
  assert.ok(readContinuity(f.path, f.id).automatic_rollback_attempted_at, "the runner's rollback was the one automatic attempt");
  assert.match(operation.recovery_prompt, /Continue the retained Oysterun rollback/);
  assert.equal(operation.journal_compatibility.code, "p436_journal_checkpoint_busy");
  assert.ok(readContinuity(f.path, f.id).journal_recovery_target_started_at);
  // The package was never exchanged: the new version is the active one.
  assert.equal(JSON.parse(readFileSync(join(f.active, "package.json"))).version, "1.6.0-beta.23301");
});

// VM-P450 2026-11-02 (M10b): the new version did not start, the automatic
// return restored the previous package and Host, but one of four Sessions
// could not be resumed by its provider. The runner waited for it until the
// deadline and closed the whole operation as a failed return with Go back.
const returnedWithoutFourthSession = (normal, { explicitFailure = false } = {}) => async (options) => {
  const seen = failTargetHost(await normal(options));
  if (seen.host.version !== "1.5.7" || seen.host.pid === 100) return seen;
  const present = seen.sessions.filter((row) => row.session_id !== "session-4");
  // On the VM the restore receipt listed the fourth Session as started, but its
  // provider exited before ready, so it never became observable.
  const restored = explicitFailure ? present : seen.sessions;
  return { ...seen, sessions: present, restore_result: { session_restore: {
    restored: restored.map((row) => ({ session_id: row.session_id, restored_as_runtime: true, prompt_replay: false })),
    failed: explicitFailure ? [{ session_id: "session-4", reason: "provider_runtime_resume_start_failed" }] : [], skipped: [] } } };
};

for (const explicitFailure of [false, true]) {
  test(`P450 an automatic return whose Host is back but one of four Sessions did not resume closes as rolled back with a problem (${explicitFailure ? "failed restore" : "Session never observable"})`, async (t) => {
    const f = fixture(t, { sessionCount: 4 }); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
    f.overrides.observeContinuity = returnedWithoutFourthSession(f.overrides.observeContinuity, { explicitFailure });
    const reattachCalls = [];
    f.overrides.requestReattach = async () => { reattachCalls.push(f.calls.length);
      return { status: "completed", reattached: [], still_failed: [{ session_id: "session-4", session_name: "Four", reason: "provider_runtime_exited" }],
        not_running: [{ session_id: "session-4", session_name: "Four", reason: "provider_runtime_exited" }] }; };
    const result = await runContinuityTransaction(f.args, f.overrides);
    assert.equal(result.status, "rolled_back");
    const receipt = readContinuity(f.path, f.id);
    assert.equal(receipt.state, "ROLLED_BACK_HEALTHY");
    assert.equal(receipt.rollback_problem.failed_check.stage, "session_qualification");
    assert.equal(receipt.rollback_problem.reattach.not_running[0].session_id, "session-4");
    assert.equal(reattachCalls.length, 1, "the returned Host re-attaches the missing Session once");
    assert.equal(JSON.parse(readFileSync(join(f.active, "package.json"))).version, "1.5.7", "the previous version stays");
    const operation = readUpdateOperationState({ configDir: f.config });
    assert.equal(operation.status, "rolled_back");
    assert.equal(operation.running, false);
    assert.equal(operation.next_safe_action, null);
    const plan = buildHostLifecycleRecoveryPlan({ operation, continuityReceipt: receipt });
    assert.equal(plan.blocking, false, "the Host is unlocked");
    assert.equal(plan.user_action, null, "no Go back is offered");
    const lifecycle = buildLifecycleResult({ operation, receipt, recoveryPlan: plan, currentVersion: "1.5.7",
      sessionNames: new Map([["session-4", "Four"]]) });
    assert.equal(lifecycle.outcome, "rolled_back");
    assert.equal(lifecycle.headline, "Update did not succeed. Oysterun went back to 1.5.7.");
    assert.equal(lifecycle.summary, "Oysterun went back to 1.5.7. Your other Sessions were restored.");
    assert.ok(lifecycle.details.includes("1 Session could not be reconnected: Four."));
    assert.ok(lifecycle.details.includes("Oysterun tried once more to reconnect Four; it is still not running. Reason: the provider could not resume this Session."));
    assert.equal(lifecycle.details.at(-1), "The Host is ready to use.");
    assert.equal(lifecycle.action, null);
    assert.equal(lifecycle.problems[0].session_id, "session-4");
    // A repeated runner closes from the terminal receipt: no second return or re-attach.
    const calls = [...f.calls];
    await runContinuityTransaction(f.args, f.overrides);
    assert.deepEqual(f.calls, calls);
    assert.equal(reattachCalls.length, 1);
  });
}

test("P450 a real failed return (the previous Host is not back) keeps the existing rollback_failed protection", async (t) => {
  const f = fixture(t, { sessionCount: 4 }); advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const normal = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = failTargetHost(await normal(options));
    return seen.host.version === "1.5.7" && seen.host.pid !== 100 ? { ...seen, host: { ...seen.host, device_id: "returned-host-differs" } } : seen;
  };
  let reattached = false;
  f.overrides.requestReattach = async () => { reattached = true; return { status: "completed", not_running: [] }; };
  await assert.rejects(runContinuityTransaction(f.args, f.overrides));
  const operation = readUpdateOperationState({ configDir: f.config });
  assert.equal(operation.status, "update_recovery_required");
  assert.equal(operation.next_safe_action, "restore_and_restart", "the existing Go back stays for a real failed return");
  assert.equal(readContinuity(f.path, f.id).rollback_problem, undefined);
  assert.equal(reattached, false);
});
