import { reverseStorageForRetainedSource } from "../host-service/storage-lifecycle.mjs";
import { acquireStorageLock } from "../host-service/storage-lock.mjs";
// Durable continuation of the existing Host Preferences lifecycle runner.
// Service mutation remains owned by its canonical service-command primitive.
import { hostStoragePath, resolveLifecycleStorageReference } from "../host-service/storage-layout.mjs";
import { existsSync, mkdirSync, readFileSync, rmSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  advanceContinuity, continuityDigest, continuityFailure, continuityReceiptPath, readContinuity,
  recordContinuityRecovery, writeContinuityAtomic, writeContinuityBytesAtomic, recordContinuityRestartAttempt,
  qualifyContinuityHost, qualifyContinuitySessions, resolveRestartRecoveryPackageVersion, retainContinuityTarget,
  recordContinuityRecoveryWithProblem,
} from "../host-service/lifecycle-continuity.mjs";
import {
  finalizeContinuityAssets, restoreContinuityAssets, validateContinuityResources, verifyContinuityAssets, digestContinuityPackage,
  planContinuityRestore,
} from "../host-service/lifecycle-continuity-assets.mjs";
import { applySqliteSchemaDowngrade } from "../host-service/sqlite-schema-compatibility.mjs";
import { qualifyLifecycleContinuity } from "../host-service/lifecycle-continuity-runner.mjs";
import { fetchContinuityObservation, ensureContinuityProbeGrant, requestContinuityReattach } from "../host-service/lifecycle-continuity-probe.mjs";
import { verifyPersistedNodeNpmRuntimeIdentity, resolveNodeNpmRuntimeIdentity } from "../host-service/node-npm-runtime-identity.mjs";
import { advanceLifecycleProgress, lifecycleRunnerLockMetadata, lifecycleRunnerLockPath, readUpdateOperationState, writeUpdateOperationState, UPDATE_RESTART_RUNNER_LEASE_MS } from "../host-service/update-reminder-state.mjs";
import { readHostRestartRestoreState } from "../host-service/restart-restore-state.mjs";
import { releaseHostRestartLoginGate } from "../host-service/host-restart-login-gate.mjs";
import { projectContinuityOperation } from "../host-service/lifecycle-continuity-projection.mjs";
import { sanitizeLifecycleDiagnostic } from "../host-service/lifecycle-diagnostics.mjs";

import { prepareCompatibility, readCompatibility } from "../host-service/lifecycle-compatibility.mjs";
import { renderServiceDefinition } from "../host-service/service-definition-migration.mjs";

export function inspectContinuityListener(port) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw continuityFailure("host_qualification", "port", "The retained Host port is invalid.");
  const result = spawnSync(process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof",
    ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" });
  if (result.error || ![0, 1].includes(result.status)) throw continuityFailure("host_qualification", "listener_observation", "Cannot inspect the exact Host listener.");
  return [...new Set(result.stdout.trim().split(/\s+/).filter(Boolean).map(Number))];
}

// Linux has no service manager job; the pid-file supervisor in the canonical
// service resolver is the exact service identity for the retained stack.
export function resolvePidFileServiceBinding(host, { env = process.env, spawn = spawnSync } = {}) {
  const childEnv = { ...env, OYSTERUN_STACK: host.stack, OYSTERUN_RELEASE_STACK: host.stack, OYSTERUN_NODE_BIN: process.execPath };
  delete childEnv.OYSTERUN_CONFIG_DIR;
  delete childEnv.OYSTERUN_PORT;
  const result = spawn("/bin/bash", ["--noprofile", "--norc", "-eu", "-c",
    'source "$1"; parse_common_args --stack "$2"; configure_stack_runtime; printf "%s\\t%s\\t%s\\t%s" "$CONFIG_DIR" "$HOST_PORT" "$HOST_PID_FILE" "$HOST_ORIGIN_FILE"',
    "--", join(dirname(fileURLToPath(import.meta.url)), "oysterun_service_common.sh"), host.stack],
  { env: childEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.error || result.status !== 0) return null;
  const [configDir, port, pidFile, originFile] = result.stdout.split("\t");
  if (!configDir || !pidFile || !originFile || resolve(configDir) !== resolve(host.config_dir) || Number(port) !== host.port) return null;
  return { pidFile: resolve(pidFile), originFile: resolve(originFile) };
}

function pidFileProcessAbsent(path, read) {
  if (!existsSync(path)) return true;
  const value = read(path);
  if (value === "") return true;
  if (!/^[1-9][0-9]*$/.test(value)) return false;
  try { process.kill(Number(value), 0); return false; }
  catch (error) { return error.code === "ESRCH"; }
}

export function confirmStoppedPidFileService(receipt, { resolveBinding = resolvePidFileServiceBinding } = {}) {
  const binding = resolveBinding(receipt.baseline.host);
  if (!binding) return false;
  return pidFileProcessAbsent(binding.pidFile, (path) => readFileSync(path, "utf8").replace(/\s/g, "")) &&
    pidFileProcessAbsent(binding.originFile, (path) => (readFileSync(path, "utf8").split("\n")
      .map((line) => line.split("\t")).find(([key]) => key === "host_pid")?.[1] ?? "").trim());
}

export function confirmStoppedContinuityService(receipt, {
  inspectListener = inspectContinuityListener, resolvePidFileBinding = resolvePidFileServiceBinding,
} = {}) {
  if (inspectListener(receipt.baseline.host.port).length !== 0) return false;
  const stack = receipt.baseline.host.stack;
  if (!/^[A-Za-z0-9_-]+$/.test(stack || "")) return false;
  if (process.platform === "linux") return confirmStoppedPidFileService(receipt, { resolveBinding: resolvePidFileBinding });
  if (process.platform !== "darwin") return false;
  const label = stack === "production" ? "com.oysterun.host" : `com.oysterun.host.${stack}`;
  const result = spawnSync("/bin/launchctl", ["print", `gui/${process.getuid()}/${label}`], { encoding: "utf8" });
  // launchctl's explicit service-not-found result, not a network timeout.
  return !result.error && result.status !== 0 && /Could not find service|service not found/i.test(`${result.stderr}\n${result.stdout}`);
}

function serviceDefinitionMatchesRetainedDigest(path, retainedDigest) {
  if (retainedDigest === "absent") return !existsSync(path);
  return Boolean(retainedDigest) && existsSync(path) &&
    continuityDigest(readFileSync(path)) === retainedDigest;
}

function acquireRunner(path, operationId) {
  const receipt = readContinuity(path, operationId);
  const root = resolve(receipt.baseline.host.config_dir);
  // A previous package may have retained the old lock namespace. It cannot
  // coexist with a new runner across the storage authority switch.
  const legacyLock = join(root, "operation_logs", `continuity-${operationId}.json.runner`);
  if (existsSync(legacyLock)) {
    const owner = JSON.parse(readFileSync(join(legacyLock, "owner.json"), "utf8"));
    if (owner.operation_id !== operationId || !Number.isInteger(owner.pid)) throw continuityFailure("runner", "runner_lock", "Legacy runner ownership is ambiguous.");
    try { process.kill(owner.pid, 0); throw continuityFailure("runner", "runner_active", "This operation already has a live legacy runner."); }
    catch (error) { if (error.code !== "ESRCH") throw error; }
    rmSync(legacyLock, { recursive: true });
  }
  return acquireStorageLock(lifecycleRunnerLockPath(root, operationId), { metadata: lifecycleRunnerLockMetadata() });
}

export async function runContinuityTransaction(args, overrides = {}) {
  const operation = readUpdateOperationState({ configDir: args.config_dir });
  const reference = args.continuity_path || operation.continuity_path;
  const path = reference ? resolveLifecycleStorageReference(reference) : null;
  if (!path || operation.operation_id !== args.operation_id ||
      path !== continuityReceiptPath(args.config_dir, args.operation_id)) throw continuityFailure("runner", "operation_binding", "Lifecycle operation changed before continuation.");
  const unlock = acquireRunner(path, args.operation_id);
  try { return await continueTransaction(args, overrides, path); }
  catch (error) {
    const current = readUpdateOperationState({ configDir: args.config_dir });
    const currentPath = continuityReceiptPath(args.config_dir, args.operation_id);
    const receipt = readContinuity(currentPath, args.operation_id);
    if (current.operation_id === args.operation_id && !["COMMITTED", "CLEANED", "ROLLED_BACK_HEALTHY", "TARGET_RETAINED"].includes(receipt.state)) {
      const failed = recordContinuityRecovery(currentPath, args.operation_id, error);
      writeUpdateOperationState({ ...current,
        status: failed.transaction_kind === "restart_only" ? "restart_recovery_required" : "update_recovery_required",
        running: false, lifecycle_owner_pid: null, runner_pid: null, runner_lease_expires_at: null,
        continuity_state: failed.state, restart_attempted: failed.restart_attempted,
        root_failure: { ...failed.first_failure, safe_message: failed.first_failure.message },
        error: sanitizeLifecycleDiagnostic(error.message), error_redacted: true,
      }, { configDir: args.config_dir });
    }
    throw error;
  } finally { unlock(); }
}

async function continueTransaction(args, overrides, path) {
  const get = () => readContinuity(path, args.operation_id);
  // P452: Host storage paths (config, Matrix, media) come from this env. The
  // runner uses its own process env; tests pass an env inside their temp root.
  const storageEnv = overrides.env || process.env;
  const restorePairedAssets = overrides.restorePairedAssets || (() => {
    // P412 (2a/2c): the Host is stopped here. Prove the exchange again, then
    // let the source open the data before its package is put back.
    const restorePlan = planContinuityRestore({ path, operationId: args.operation_id, configDir: args.config_dir, activePackageRoot: args.active_package_root, env: storageEnv });
    if (restorePlan.schema.stores.some((row) => row.steps.length || row.journal_transition_required)) {
      const schemaRecovery = applySqliteSchemaDowngrade(restorePlan.schema);
      writeContinuityAtomic(path, { ...get(), schema_recovery: schemaRecovery });
    }
    const verified = verifyContinuityAssets({ path, operationId: args.operation_id, configDir: args.config_dir, activePackageRoot: args.active_package_root });
    reverseStorageForRetainedSource({ root: args.config_dir, stack: args.stack, port: verified.receipt.baseline.host.port,
      serviceLabel: args.stack === "production" ? "com.oysterun.host" : `com.oysterun.host.${args.stack}`,
      sourcePackageRoot: verified.r.previous_package_root });
    path = continuityReceiptPath(args.config_dir, args.operation_id);
    return restoreContinuityAssets({ path, operationId: args.operation_id, configDir: args.config_dir, activePackageRoot: args.active_package_root, env: storageEnv });
  });
  const baseline = get().baseline.host;
  if (baseline.config_dir !== resolve(args.config_dir) || baseline.stack !== args.stack ||
      (baseline.package_root && baseline.package_root !== resolve(args.active_package_root)) ||
      new URL(args.health_url).origin !== `http://127.0.0.1:${baseline.port}`) throw continuityFailure("runner", "exact_geometry", "Runner arguments differ from the retained Host geometry.");
  const restartOnly = get().transaction_kind === "restart_only";
  const observeRaw = overrides.observeContinuity || fetchContinuityObservation;
  const listeners = overrides.inspectListener || inspectContinuityListener;
  const observe = async (options) => observeRaw(options);
  const recovering = get().state === "RECOVERY_REQUIRED" || args.restore_before_restart === "1";
  const identity = recovering
    ? resolveNodeNpmRuntimeIdentity({ nodeBin: args.node_bin, npmCli: args.npm_cli })
    : verifyPersistedNodeNpmRuntimeIdentity({ configDir: args.config_dir, nodeBin: args.node_bin, npmCli: args.npm_cli });
  if (identity.toolchain_identity_digest !== args.identity_digest || identity.toolchain_identity_digest !== get().source.runtime_identity_digest) throw continuityFailure("restart_preflight", "runtime_identity", "Retained Node/npm identity changed.");
  ensureContinuityProbeGrant(args.config_dir, args.operation_id);
  const patch = (values) => {
    const current = readUpdateOperationState({ configDir: args.config_dir });
    if (current.operation_id !== args.operation_id) throw continuityFailure("runner", "operation_binding", "Lifecycle operation changed while running.");
    const receipt = get();
    if (["CLEANED", "ROLLED_BACK_HEALTHY"].includes(receipt.state) && values.running === true) {
      return writeUpdateOperationState(projectContinuityOperation(current, receipt), { configDir: args.config_dir });
    }
    return writeUpdateOperationState({ ...current, ...values,
      restart_attempted: receipt.restart_attempted,
      continuity_state: receipt.state,
      ...(receipt.first_failure ? { root_failure: { ...receipt.first_failure,
        safe_message: receipt.first_failure.message, observed_at: receipt.first_failure.at } } : {}),
      error_redacted: true }, { configDir: args.config_dir });
  };
  const phase = (stage) => patch({ status: "restart_runner_started", running: true, runner_pid: process.pid,
    phase: stage === "HOST_QUALIFIED" ? "Verifying Host identity"
      : stage === "SESSIONS_QUALIFIED" ? "Verifying every Session and committed history"
        : "Verifying the existing authenticated Host URL",
    runner_lease_expires_at: new Date(Date.now() + UPDATE_RESTART_RUNNER_LEASE_MS).toISOString() });
  const runService = async (command, options = {}) => {
    if (["COMMITTED", "CLEANED", "ROLLED_BACK_HEALTHY", "TARGET_RETAINED"].includes(get().state)) {
      throw continuityFailure("recovery", "terminal_operation", "A completed operation cannot mutate the Host again.");
    }
    if (args.recheck_only === "1") throw continuityFailure("recovery", "read_only_recheck", "Requalification cannot restart or restore the Host.");
    if (overrides.runService) return overrides.runService(command, options);
    if (!overrides.runCanonicalService) throw continuityFailure("runner", "canonical_service", "Canonical service command primitive is unavailable.");
    if (["service:start", "service:restart"].includes(command)) {
      const ps = spawnSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" });
      if (ps.status !== 0 || ps.stdout.split("\n").some((line) =>
        ["synapse_homeserver", "artifacts/spike0", "routec_spike0"].every((part) => line.includes(part)))) throw continuityFailure("restart_preflight", "legacy_cleanup_scope", "Canonical start would include legacy cleanup outside this operation; stop for review.");
    }
    return overrides.runCanonicalService({ identity, activeRoot: resolve(args.active_package_root), stack: args.stack,
      command, operationId: args.operation_id, continuityPath: path, ...options });
  };
  const expectedRollbackDefinitionDigest = (r) => {
    if (r.paired_restore_completed_at && r.restored_service_definition_sha256) {
      return r.restored_service_definition_sha256;
    }
    if (r.compatibility && r.paired_restore_completed_at) {
      return readCompatibility(r.compatibility.descriptor_path).descriptor.definition_sha256;
    }
    return r.source.service_definition_sha256 || r.baseline.host.service_definition_sha256;
  };
  const buildRollbackServiceStartOptions = (restoreResult) => {
    const receipt = get();
    const compat = restoreResult?.rollbackTmuxCompat?.needed
      ? restoreResult.rollbackTmuxCompat
      : receipt.rollback_private_tmux_compat && receipt.rollback_private_tmux_compat_env
        ? {
            needed: true,
            wrapperPath: receipt.rollback_private_tmux_compat,
            terminfoDir: null,
            envPatch: receipt.rollback_private_tmux_compat_env,
          }
        : null;
    if (!compat?.needed || !compat.wrapperPath) return {};
    const allowlistedPatch = {};
    if (compat.envPatch?.OYSTERUN_TMUX_COMMAND) {
      allowlistedPatch.OYSTERUN_TMUX_COMMAND = String(compat.envPatch.OYSTERUN_TMUX_COMMAND);
    }
    if (compat.envPatch?.TERMINFO_DIRS) {
      allowlistedPatch.TERMINFO_DIRS = String(compat.envPatch.TERMINFO_DIRS);
    }
    return {
      rollbackTmuxCompat: {
        needed: true,
        wrapperPath: compat.wrapperPath,
        terminfoDir: compat.terminfoDir || null,
        envPatch: allowlistedPatch,
      },
    };
  };
  const qualify = async (rollback, requireRestore, installedVersion = null) => {
    const r = get();
    const bound = rollback ? r.source : r.target;
    const checkedObserve = async (options) => {
      const observation = await observe(options);
      const pids = listeners(r.baseline.host.port);
      if (pids.length !== 1 || pids[0] !== observation.host.pid) throw continuityFailure("host_qualification", "sole_listener", "The intended Host is not the sole listener on its retained port.");
      return observation;
    };
    return qualifyLifecycleContinuity({ path, operationId: args.operation_id, configDir: args.config_dir,
      healthUrl: args.health_url, version: installedVersion || bound.version,
      definitionDigest: rollback
        ? expectedRollbackDefinitionDigest(r)
        : bound.service_definition_sha256 || r.baseline.host.service_definition_sha256,
      rollback, requireRestore, restartId: r.restart_id || args.restart_id,
      observe: checkedObserve, timeoutMs: overrides.qualificationTimeoutMs ?? 180_000, onStage: phase, env: storageEnv });
  };
  const terminal = (status, receipt) => {
    const rolledBack = receipt.state === "ROLLED_BACK_HEALTHY";
    const result = {
      status, operation_id: args.operation_id, continuity_path: path,
      completed_at: new Date().toISOString(), observed_version: rolledBack ? receipt.source.version
        : receipt.target_retention?.observed_version || receipt.target.version,
      rollback_available: false, rollback_completed: rolledBack && !restartOnly, restart_attempted: receipt.restart_attempted,
      operation_cleanup_completed: receipt.state === "CLEANED", root_failure: receipt.first_failure,
      retained_recovery_assets: receipt.state !== "CLEANED", error_redacted: true,
    };
    if (args.result_path) writeContinuityAtomic(args.result_path, result);
    const rollbackProblem = rolledBack ? receipt.rollback_problem || null : null;
    patch({ status, phase: rollbackProblem ? "Previous version restored; a Session check did not pass and is recorded"
      : rolledBack ? restartOnly ? "Restart recovered; original Sessions, history and route verified"
      : "Previous version, Sessions and route restored; recovery evidence retained"
      : restartOnly ? "Restarted; all Sessions, history and route verified" : "Updated; all Sessions, history and route verified",
      running: false, final_observed_version: result.observed_version, terminal_result_status: status,
      operation_cleanup_completed: result.operation_cleanup_completed, rollback_completed: result.rollback_completed,
      service_status: "healthy", session_restore_status: "qualified_without_replay",
      restart_restore_status: receipt.recovery_qualification?.sessions?.restore_required === false ? "not_required" : "consumed",
      runner_pid: null, runner_lease_expires_at: null, next_safe_action: null,
      recovery_required_at: null, recovery_reason: null, recovery_boundary: null,
      error: rolledBack ? receipt.first_failure?.message : null,
      ...(rollbackProblem ? { session_restore_status: "qualified_with_problem" } : {}),
      ...(rollbackProblem ? { recovery_result: { result: "passed", code: "prior_state_qualified_with_problem",
        safe_message: "Previous package, service and Host restored and verified; a Session that did not come back is recorded." },
        rollback_result: { result: "passed", code: "paired_source_restored",
          safe_message: "The receipt-bound prior package and service definition are restored." } }
      : rolledBack ? { recovery_result: { result: "passed", code: "prior_state_qualified",
        safe_message: restartOnly ? "Restart recovered with every retained Session, history and authenticated Host route verified."
          : "Previous package, service, every Session, history and authenticated Host route restored and verified." },
        rollback_result: { result: restartOnly ? "not_required" : "passed", code: restartOnly ? "same_package_restart_recovered" : "paired_source_restored",
          safe_message: restartOnly ? "The original package remains installed." : "The receipt-bound prior package and service definition are restored." } } : {}),
      ...(receipt.target_retention ? { rollback_result: { result: "not_required", code: "target_retained",
        safe_message: receipt.target_retention.failed_check ? "The new version passed its Host check and was kept; the later failed check is recorded."
          : "The new version passed its Host check and was kept." } } : {}),
      cleanup_result: { result: receipt.state === "CLEANED" ? "passed" : "incomplete",
        code: receipt.state === "CLEANED" ? "operation_root_removed" : "operation_root_retained",
        safe_message: receipt.state === "CLEANED" ? "Committed operation resources were removed." : "Recovery assets remain retained." },
    });
    // Publish the same terminal wording and separate login evidence as status/CLI.
    const current = readUpdateOperationState({ configDir: args.config_dir });
    writeUpdateOperationState(projectContinuityOperation(current, receipt), { configDir: args.config_dir });
    return result;
  };
  const finalize = () => terminal(restartOnly ? "restart_complete" : "update_complete",
    finalizeContinuityAssets({ path, operationId: args.operation_id, configDir: args.config_dir, activePackageRoot: args.active_package_root, env: storageEnv }));
  const cleanupFailed = (error) => {
    patch({ status: "restart_recovery_required", phase: "Qualification committed; cleanup requires continuation",
      running: false, operation_cleanup_completed: false, runner_pid: null, runner_lease_expires_at: null,
      error: sanitizeLifecycleDiagnostic(error.message), next_safe_action: "complete_update_and_restart" });
    throw error;
  };
  const finalizeRetained = () => { try { return finalize(); } catch (error) { return cleanupFailed(error); } };
  // P412 (2b): the target passed its Host qualification and is still the
  // sole, healthy listener: keep it, record the failed check, close forward.
  // P450: before closing forward, the Sessions of the original snapshot that
  // did not come back are re-attached once by the new Host. A failed request
  // never changes the decision to keep the new Host; it is only recorded.
  const reattachOnce = async () => {
    try {
      return await (overrides.requestReattach || requestContinuityReattach)({ configDir: args.config_dir,
        operationId: args.operation_id, origin: new URL(args.health_url).origin });
    } catch (error) {
      return { status: "unavailable", error: sanitizeLifecycleDiagnostic(error.message) };
    }
  };
  // P412 / P450: the new Host passed its Host check; a later Session or
  // connection check failed. Keep it (an update keeps the new version, a Host
  // restart keeps the restarted Host), re-attach once, record what failed.
  const retainQualifiedTarget = async (failure, startedHostProof = null) => {
    const r = get();
    const hostProof = startedHostProof || r.qualifications?.HOST_QUALIFIED;
    if (failure?.lifecycle_diagnostic?.check === "recovery_requested" || hostProof?.passed !== true) return null;
    const pids = listeners(r.baseline.host.port);
    if (pids.length !== 1 || pids[0] !== hostProof.pid) return null;
    let host;
    try {
      const live = await observe({ configDir: args.config_dir, operationId: args.operation_id, origin: new URL(args.health_url).origin });
      if (live.host.pid !== pids[0]) return null;
      host = qualifyContinuityHost(r.baseline.host, live.host, { version: r.target.version,
        runtimeIdentityDigest: r.source.runtime_identity_digest, expectNewPid: true,
        definitionDigest: r.target.service_definition_sha256 || r.baseline.host.service_definition_sha256 });
    } catch { return null; }
    if (host.pid !== hostProof.pid) return null;
    const reattach = await reattachOnce();
    const after = listeners(r.baseline.host.port);
    if (after.length !== 1 || after[0] !== hostProof.pid) return null;
    retainContinuityTarget(path, args.operation_id, { reason: "post_host_qualification_check_failed", failure,
      qualification: { host }, observedVersion: r.target.version, reattach });
    return finalizeRetained();
  };
  // P450 (Owner Q2 A, the same rule after the automatic return): the previous
  // package and Host are back and the Host passes its check, but a Session did
  // not come back. Keep the returned Host, re-attach once, record the problem;
  // never turn it into a failed return. Only a partial return qualifies: when
  // no original Session came back, or identity/history checks fail, the
  // existing protected recovery (retry through the same operation) stays.
  const SESSION_NOT_BACK_CHECKS = new Set(["roster_changed", "session_missing", "runtime_not_ready", "restore_incomplete"]);
  const keepReturnedSourceWithProblem = async (rootFailure, qualificationError) => {
    const diagnostic = qualificationError?.lifecycle_diagnostic;
    if (diagnostic?.stage !== "session_qualification" || !SESSION_NOT_BACK_CHECKS.has(diagnostic.check)) return null;
    const r = get();
    if (!r.paired_restore_completed_at || digestContinuityPackage(args.active_package_root) !== r.source.package_tree_sha256) return null;
    const pids = listeners(r.baseline.host.port);
    if (pids.length !== 1) return null;
    let host;
    try {
      const live = await observe({ configDir: args.config_dir, operationId: args.operation_id, origin: new URL(args.health_url).origin });
      if (live.host.pid !== pids[0]) return null;
      const returned = (live.sessions || []).filter((row) => r.baseline.sessions.some((expected) => expected.session_id === row.session_id));
      if (!returned.length || returned.length !== (live.sessions || []).length) return null;
      host = qualifyContinuityHost(r.baseline.host, live.host, { version: r.source.version,
        runtimeIdentityDigest: r.source.runtime_identity_digest, expectNewPid: true,
        definitionDigest: expectedRollbackDefinitionDigest(r) });
    } catch { return null; }
    const reattach = await reattachOnce();
    const after = listeners(r.baseline.host.port);
    if (after.length !== 1 || after[0] !== host.pid) return null;
    return terminal("rolled_back", recordContinuityRecoveryWithProblem(path, args.operation_id, rootFailure,
      { host, failure: qualificationError, reattach }));
  };
  // Qualify the returned previous version; a restored Host whose only failed
  // check is a Session that did not come back closes as rolled back with a problem.
  const finishReturn = async (rootFailure, requireRestore) => {
    let proof;
    try {
      proof = await qualify(true, requireRestore);
    } catch (qualificationError) {
      const returned = requireRestore ? await keepReturnedSourceWithProblem(rootFailure, qualificationError) : null;
      if (returned) return returned;
      throw qualificationError;
    }
    return terminal("rolled_back", recordContinuityRecovery(path, args.operation_id, rootFailure, proof));
  };
  // The Host started once more after a restart left nothing listening: wait
  // for one new sole listener that passes the Host identity check.
  const waitForRestartedHost = async () => {
    const r = get();
    const deadline = Date.now() + (overrides.qualificationTimeoutMs ?? 180_000);
    let lastError;
    do {
      try {
        const live = await observe({ configDir: args.config_dir, operationId: args.operation_id, origin: new URL(args.health_url).origin });
        const pids = listeners(r.baseline.host.port);
        if (pids.length !== 1 || pids[0] !== live.host.pid) throw continuityFailure("host_qualification", "sole_listener", "The intended Host is not the sole listener on its retained port.");
        return qualifyContinuityHost(r.baseline.host, live.host, { version: r.target.version,
          runtimeIdentityDigest: r.source.runtime_identity_digest, expectNewPid: true,
          definitionDigest: r.target.service_definition_sha256 || r.baseline.host.service_definition_sha256 });
      } catch (error) {
        lastError = error;
        if (Date.now() < deadline) await new Promise((resolveWait) => setTimeout(resolveWait, Math.min(1000, deadline - Date.now())));
      }
    } while (Date.now() < deadline);
    throw lastError;
  };
  if (["COMMITTED", "CLEANED", "TARGET_RETAINED"].includes(get().state) &&
      (args.restore_before_restart === "1" || args.rollback_before_restart === "1")) throw continuityFailure("recovery", "already_committed", "Rollback is closed after COMMITTED; use the explicit finalize command for cleanup.");
  if (["COMMITTED", "CLEANED", "TARGET_RETAINED"].includes(get().state)) return finalize();
  if (get().state === "ROLLED_BACK_HEALTHY") return terminal(restartOnly ? "restart_complete" : "rolled_back", get());

  if (args.recheck_only === "1") {
    const r = get();
    const live = await observe({ configDir: args.config_dir, operationId: args.operation_id, origin: new URL(args.health_url).origin });
    const pids = listeners(r.baseline.host.port);
    const unchanged = !r.restart_attempted && !r.restart_id && live.host.pid === r.baseline.host.pid;
    if (r.state !== "RECOVERY_REQUIRED" || pids.length !== 1 || pids[0] !== live.host.pid ||
        live.host.version !== r.source.version || (!unchanged && !r.paired_restore_completed_at) ||
        digestContinuityPackage(args.active_package_root) !== r.source.package_tree_sha256 ||
        !serviceDefinitionMatchesRetainedDigest(r.baseline.host.service_definition_path, r.source.service_definition_sha256)) {
      throw continuityFailure("recovery", "recheck_identity", "The existing Host is not a proved unchanged or already-restored source; recovery remains protected.");
    }
    if (!unchanged) verifyContinuityAssets({ path, operationId: args.operation_id,
      configDir: args.config_dir, activePackageRoot: args.active_package_root });
    const proof = await qualify(true, !unchanged);
    return terminal(restartOnly ? "restart_complete" : "rolled_back",
      recordContinuityRecovery(path, args.operation_id, new Error(r.first_failure?.message || "Update did not complete"), proof));
  }

  if (restartOnly && args.recover_restart === "1" && get().state === "RECOVERY_REQUIRED") {
    try {
      const r = get();
      const installedVersion = resolveRestartRecoveryPackageVersion({ source: r.source,
        activePackageTreeSha256: digestContinuityPackage(args.active_package_root),
        activeManifest: JSON.parse(readFileSync(join(args.active_package_root, "package.json"), "utf8")) });
      if (!installedVersion ||
          !serviceDefinitionMatchesRetainedDigest(
            r.baseline.host.service_definition_path,
            r.source.service_definition_sha256
          )) {
        throw continuityFailure("restart_recovery", "original_package_definition", "Restart recovery requires the original package or a later installed Oysterun version, and the original service definition; retain the original Session snapshot.");
      }
      const binding = r.restart_only_snapshot;
      if (binding?.path !== hostStoragePath(resolve(args.config_dir), "restart-restore-state.json") ||
          resolveLifecycleStorageReference(binding.saved_path) !== resolveLifecycleStorageReference(`${path}.restore`) || continuityDigest(readFileSync(binding.saved_path)) !== binding.sha256) throw continuityFailure("restart_recovery", "fresh_restore_binding", "The original fresh restart snapshot is unavailable or changed.");
      const saved = JSON.parse(readFileSync(binding.saved_path, "utf8"));
      if (saved.state !== "prepared" || saved.restart_id !== r.restart_id) throw continuityFailure("restart_recovery", "fresh_restore_identity", "Restart recovery cannot substitute another Session snapshot.");
      writeContinuityBytesAtomic(binding.path, readFileSync(binding.saved_path), { mode: binding.mode ?? 0o600 });
      await runService("service:restart");
      const proof = await qualify(true, true, installedVersion);
      return terminal("restart_complete", recordContinuityRecovery(path, args.operation_id,
        new Error(r.first_failure.message), proof));
    } catch (error) {
      recordContinuityRecovery(path, args.operation_id, error);
      patch({ status: "restart_recovery_required", phase: "Restart recovery failed; original evidence retained",
        running: false, runner_pid: null, runner_lease_expires_at: null, operation_cleanup_completed: false,
        error: sanitizeLifecycleDiagnostic(error.message), recovery_boundary: error.code || "restart_recovery_failed" });
      throw error;
    }
  }

  let failure;
  try {
    if (args.restore_before_restart === "1" || args.rollback_before_restart === "1" || get().state === "RECOVERY_REQUIRED") {
      throw continuityFailure("recovery", "recovery_requested", "Continue the retained operation's prior-state recovery.");
    }
    if (restartOnly && get().state === "PREPARED") advanceContinuity(path, args.operation_id, "PACKAGE_SWITCHED", { package_unchanged: true });
    if (get().state === "PREPARED") throw continuityFailure("recovery", "activation_incomplete", "Package activation was interrupted before its durable boundary.");
    if (get().state === "PACKAGE_SWITCHED") {
      const r = get();
      if (!r.restart_attempted) {
        const restore = readHostRestartRestoreState({ configDir: args.config_dir });
        if (restore?.state !== "prepared" || restore.restart_id !== (r.restart_id || args.restart_id) || restore.stack_name !== args.stack) throw continuityFailure("restart_preflight", "fresh_restore_receipt", "The exact fresh prepared Session receipt is missing.");
        if (overrides.beforeForwardRestart) await overrides.beforeForwardRestart(r);
        // P450: the last step ("Restarting and reconnecting") is shown while the
        // canonical restart runs, not only after its result.
        const progress = readUpdateOperationState({ configDir: args.config_dir }).lifecycle_progress;
        if (progress?.status === "running" && progress.current_step < progress.total_steps) {
          patch({ lifecycle_progress: advanceLifecycleProgress(progress, progress.total_steps) });
        }
        await runService("service:restart", restartOnly ? {} : {
          expectedRetainedCurrentHostCwd: join(r.resources.previous_package_root, "host-service"),
          expectedTargetServiceDefinitionSha256: r.target.service_definition_sha256,
        });
      } else {
        // Crash after the canonical stop/start marker: observe the replacement.
        // Never repeat the forward restart to paper over an unknown outcome.
        const observation = await observe({ configDir: args.config_dir, operationId: args.operation_id, origin: new URL(args.health_url).origin });
        if (observation.host.pid === r.baseline.host.pid || observation.host.version !== r.target.version) throw continuityFailure("restart", "interrupted_restart", "Interrupted restart has no proven replacement Host.");
      }
      advanceContinuity(path, args.operation_id, "SERVICE_RESTARTED", { canonical_restart_completed: true });
    }
    const finalQualification = await qualify(false, true);
    // A continuation can requalify an already-written TUNNEL_QUALIFIED
    // boundary. Preserve the original transition and durably bind the fresh
    // observation used by this commit, rather than discarding that evidence.
    advanceContinuity(path, args.operation_id, "COMMITTED", { final_qualification: finalQualification });
    return finalize();
  } catch (error) {
    // Failure during cleanup is a committed cleanup failure, never rollback.
    if (["COMMITTED", "CLEANED", "TARGET_RETAINED"].includes(get().state)) cleanupFailed(error);
    failure = error;
    recordContinuityRecovery(path, args.operation_id, error);
  }
  // P450: a Host restart whose service left no listener starts it once more,
  // then keeps the restarted Host once it passes its Host check.
  let startedHostProof = null;
  if (restartOnly && get().restart_attempted && !get().restart_start_retried_at &&
      args.recheck_only !== "1" && listeners(get().baseline.host.port).length === 0) {
    try {
      writeContinuityAtomic(path, { ...get(), restart_start_retried_at: new Date().toISOString() });
      await runService("service:start");
      startedHostProof = await waitForRestartedHost();
    } catch (error) {
      failure = error;
      recordContinuityRecovery(path, args.operation_id, error);
    }
  }
  const retained = await retainQualifiedTarget(failure, startedHostProof);
  if (retained) return retained;
  patch({ status: restartOnly ? "restart_recovery_required" : "post_restart_health_failed",
    phase: restartOnly ? "Restart qualification failed; recovery required" : "Target qualification failed; restoring the previous version",
    running: !restartOnly, error: sanitizeLifecycleDiagnostic(failure.message) });
  if (restartOnly) {
    // A same-package restart has no alternate package to exchange. Preserve its
    // fresh restore authority and report the exact cause for canonical recovery.
    patch({ running: false, runner_pid: null, runner_lease_expires_at: null,
      recovery_required_at: new Date().toISOString(), recovery_boundary: "restart_qualification_incomplete",
      recovery_reason: get().first_failure.message, next_safe_action: null, operation_cleanup_completed: false });
    throw failure;
  }
  let restoreUnprovable = false;
  // P450: this is the one automatic return to the previous version; a later
  // Host process never starts a second one for the same operation.
  if (!get().automatic_rollback_attempted_at) {
    writeContinuityAtomic(path, { ...get(), automatic_rollback_attempted_at: new Date().toISOString() });
  }
  try {
    const r = get();
    const pids = listeners(r.baseline.host.port);
    if (pids.length > 1) throw continuityFailure("recovery", "ambiguous_listener", "Recovery found more than one Host listener.");
    const originalStillLive = pids.length === 1 && pids[0] === r.baseline.host.pid;
    if (!r.source.definition_snapshot_digest && !r.restart_attempted && originalStillLive &&
        r.source.package_tree_sha256 && digestContinuityPackage(args.active_package_root) === r.source.package_tree_sha256 &&
        continuityDigest(readFileSync(r.baseline.host.service_definition_path)) === r.baseline.host.service_definition_sha256) {
      // PREPARED can be interrupted before the installer retains any assets.
      // Nothing is exchanged here: prove the complete unchanged prior state.
      return terminal("rolled_back", recordContinuityRecovery(path, args.operation_id, failure, await qualify(true, false)));
    }
    validateContinuityResources(r, args.config_dir, args.active_package_root);
    prepareCompatibility({ path, operationId: args.operation_id, render: renderServiceDefinition });
    // P412 (3): prove the package exchange and the source reading the current
    // data before any Host is stopped; otherwise leave the Host untouched.
    try { planContinuityRestore({ path, operationId: args.operation_id, configDir: args.config_dir, activePackageRoot: args.active_package_root, env: storageEnv }); }
    catch (error) { restoreUnprovable = true; throw error; }
    const restartPrior = !originalStillLive || existsSync(r.resources.previous_package_root);
    if (pids.length && !originalStillLive) {
      const live = await observe({ configDir: args.config_dir, operationId: args.operation_id, origin: new URL(args.health_url).origin });
      if (r.paired_restore_completed_at && live.host.pid === pids[0] && live.host.version === r.source.version &&
          digestContinuityPackage(args.active_package_root) === r.source.package_tree_sha256) {
        // Asset restoration does not prove provider restoration. Retry only
        // positively failed/exited retained runtimes, never a merely missing
        // or still-starting provider. Healthy route-only recovery stays read-only.
        const missing = r.baseline.sessions.filter((row) => !live.sessions.some((seen) => seen.session_id === row.session_id));
        const failedIds = new Set((live.restore_result?.session_restore?.failed || []).map((row) => row.session_id));
        const desired = live.desired_session_restore;
        const exited = desired?.valid === true ? desired.sessions.filter((row) => row.state === "failed") : [];
        const retryProviders = missing.length > 0 && live.restart_state === "consumed" && live.restart_id === r.restart_id &&
          missing.every((row) => failedIds.has(row.session_id) || exited.some((seen) =>
            seen.session_id === row.session_id && ["agent_id", "agent_folder", "provider"].every((key) => seen[key] === row[key])));
        if (!retryProviders) return await finishReturn(failure, true);
        qualifyContinuityHost(r.baseline.host, live.host, { version: r.source.version,
          runtimeIdentityDigest: r.source.runtime_identity_digest,
          definitionDigest: expectedRollbackDefinitionDigest(r) });
        if ([...live.sessions, ...(desired?.valid === true ? desired.sessions : [])].some((row) => !r.baseline.sessions.some((expected) => expected.session_id === row.session_id))) {
          throw continuityFailure("recovery", "unexpected_live_session", "An unretained Session appeared; preserve the live Host and stop for a fresh recovery review.");
        }
        qualifyContinuitySessions(r.baseline.sessions.filter((row) => live.sessions.some((seen) => seen.session_id === row.session_id)), live.sessions, null, { requireRestore: false, path, operationId: args.operation_id });
        await runService("service:stop");
        const retryRestored = restorePairedAssets();
        await runService("service:start", buildRollbackServiceStartOptions(retryRestored));
        releaseHostRestartLoginGate({ configDir: args.config_dir, gateId: args.login_gate_id || null,
          restartId: r.restart_id || args.restart_id, reason: "prior_providers_retried_for_qualification" });
        return await finishReturn(failure, true);
      }
      if (live.host.pid !== pids[0] || live.host.version !== r.target.version) throw continuityFailure("recovery", "target_process_identity", "Recovery cannot bind the live process to this target.");
      // P450: the owner confirmed "Go back" knowing these new Sessions are not restored.
      if (args.accept_new_session_loss !== "1" && live.sessions.some((row) => !r.baseline.sessions.some((expected) => expected.session_id === row.session_id))) throw continuityFailure("recovery", "unexpected_live_session", "An unretained Session appeared; preserve the live Host and stop for a fresh recovery review.");
      await runService("service:stop");
    }
    if (originalStillLive && restartPrior) {
      // The retained source inode is now outside activeRoot. A copied package
      // cannot move the running process's cwd back; restart the exact prior
      // Host so the next canonical lifecycle preflight remains usable.
      const live = await observe({ configDir: args.config_dir, operationId: args.operation_id, origin: new URL(args.health_url).origin });
      // P450: the owner confirmed "Go back" knowing these new Sessions are not restored.
      if (args.accept_new_session_loss !== "1" && live.sessions.some((row) => !r.baseline.sessions.some((expected) => expected.session_id === row.session_id))) throw continuityFailure("recovery", "unexpected_live_session", "An unretained Session appeared; preserve the live Host and stop for a fresh recovery review.");
      recordContinuityRestartAttempt(path, args.operation_id);
      await runService("service:stop");
    }
    const confirmStopped = overrides.confirmStoppedService || ((receipt) => confirmStoppedContinuityService(receipt, {
      inspectListener: listeners, resolvePidFileBinding: overrides.resolvePidFileBinding || resolvePidFileServiceBinding }));
    if (!pids.length && !confirmStopped(r)) {
      // Nothing listens, yet the exact job is still loaded: a target that
      // keeps exiting before it serves is relaunched by launchd forever. Stop
      // that exact stack job canonically, then require the same proof.
      // Only launchd relaunches; a live pid-file process without a listener
      // keeps the existing refusal.
      if (args.recheck_only !== "1" && (overrides.confirmStoppedService || process.platform === "darwin")) {
        await runService("service:stop");
      }
      if (!confirmStopped(r)) {
        throw continuityFailure("recovery", "service_stop_unproven", "No listener is present; confirm the exact service job is stopped before offline paired recovery.");
      }
    }
    const restoredAssets = restorePairedAssets();
    if (restartPrior) await runService("service:start", buildRollbackServiceStartOptions(restoredAssets));
    releaseHostRestartLoginGate({ configDir: args.config_dir, gateId: args.login_gate_id || null,
      restartId: get().restart_id || args.restart_id, reason: "prior_host_available_for_qualification" });
    return await finishReturn(failure, restartPrior);
  } catch (error) {
    recordContinuityRecovery(path, args.operation_id, failure);
    patch({ status: "rollback_failed", phase: restoreUnprovable
      ? "The previous version cannot be restored safely; the Host was not stopped or changed"
      : "Recovery incomplete; retained assets require canonical continuation",
      running: false, terminal_result_status: "rollback_failed", runner_pid: null, runner_lease_expires_at: null,
      rollback_completed: false, operation_cleanup_completed: false, next_safe_action: restoreUnprovable ? null : "restore_and_restart",
      recovery_required_at: new Date().toISOString(), recovery_boundary: error.code || "paired_recovery_incomplete",
      recovery_reason: sanitizeLifecycleDiagnostic(error.message), error: sanitizeLifecycleDiagnostic(error.message),
      ...(error.recovery_prompt ? { recovery_prompt: error.recovery_prompt } : {}),
      ...(error.journal_compatibility ? { journal_compatibility: error.journal_compatibility } : {}) });
    // P450 with P436 (Owner Q4 "keep the new version", Owner 2026-11-02 A):
    // the chat database could not be prepared for the previous version, so the
    // rollback stops before the package is exchanged. Start the new version's
    // Host again under the same retained operation; the person continues with
    // the recovery prompt. If it cannot start, it stays the existing "fix it
    // on the Host computer" case; no new entry is added.
    if (error.journal_compatibility && listeners(get().baseline.host.port).length === 0) {
      try {
        writeContinuityAtomic(path, { ...get(), journal_recovery_target_started_at: new Date().toISOString() });
        await runService("service:start");
        patch({ phase: "The previous version could not open the chat database; the new version was started again" });
      } catch (startError) {
        patch({ phase: "The previous version could not open the chat database and the new version did not start again" });
      }
    }
    throw error;
  }
}
