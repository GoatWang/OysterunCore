#!/usr/bin/env node

import { writeAtomicJsonFile } from "../host-service/atomic-file.mjs";
import { hostStoragePath, resolveHostStorage } from "../host-service/storage-layout.mjs";
import { snapshotHostConfigForCompatibility } from "../host-service/storage-snapshot.mjs";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { preparePreP881RollbackTmuxCompat } from "../host-service/private-tmux-runtime.mjs";
import {
  buildBoundedNodeNpmProvenance,
  buildNodeNpmChildEnvironment,
  resolveNodeNpmRuntimeIdentity,
} from "../host-service/node-npm-runtime-identity.mjs";
import {
  sanitizeLifecycleDiagnostic,
} from "../host-service/lifecycle-diagnostics.mjs";
import {
  snapshotServiceDefinition,
} from "../host-service/service-definition-migration.mjs";

import { advanceContinuity, continuityDigest, readContinuity, writeContinuityAtomic, recordContinuityRecovery } from "../host-service/lifecycle-continuity.mjs";
import { digestContinuityPackage, retainContinuityFile } from "../host-service/lifecycle-continuity-assets.mjs";
import { assertSufficientLinuxUpdateMemory } from "../host-service/update-memory-preflight.mjs";
import {
  advanceLifecycleProgress,
  failLifecycleProgress,
  readUpdateOperationState,
  writeUpdateOperationState,
} from "../host-service/update-reminder-state.mjs";

export const OYSTERUN_UPDATE_MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024;

function formatGiB(bytes) {
  return (Number(bytes) / (1024 * 1024 * 1024)).toFixed(2);
}

export function assertSufficientUpdateDiskSpace({
  targetPath,
  requiredBytes = OYSTERUN_UPDATE_MIN_FREE_BYTES,
  readFilesystemStats = statfsSync,
}) {
  const stats = readFilesystemStats(targetPath, { bigint: true });
  const availableBytes = BigInt(stats.bavail) * BigInt(stats.bsize);
  const required = BigInt(requiredBytes);
  if (availableBytes < required) {
    const error = new Error(
      `insufficient disk space for Oysterun update: ${formatGiB(
        availableBytes
      )} GiB available, ${formatGiB(required)} GiB required`
    );
    error.code = "OYSTERUN_UPDATE_INSUFFICIENT_DISK_SPACE";
    error.availableBytes = availableBytes;
    error.requiredBytes = required;
    throw error;
  }
  return { availableBytes, requiredBytes: required };
}

function cleanupOperationRoot(operationRoot) {
  try {
    rmSync(operationRoot, { recursive: true, force: true });
    return true;
  } catch (error) {
    process.stderr.write(
      `[oysterun-update] temporary operation cleanup failed: ${
        error?.message || String(error)
      }\n`
    );
    return false;
  }
}

export function sanitizeUpdateDiagnostic(value) {
  return sanitizeLifecycleDiagnostic(value);
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) throw new Error(`unknown argument: ${arg}`);
    const key = arg.slice(2).replaceAll("-", "_");
    result[key] = argv[++index] || null;
  }
  for (const key of [
    "package_spec",
    "expected_version",
    "active_package_root",
    "node_bin",
    "npm_cli",
    "identity_digest",
    "config_dir",
  ]) {
    if (!result[key]) throw new Error(`missing required argument: --${key.replaceAll("_", "-")}`);
  }
  return result;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env || process.env,
    encoding: "utf8",
    stdio: "pipe",
  });
  if (result.error) throw result.error;
  const stdout = sanitizeUpdateDiagnostic(result.stdout);
  const stderr = sanitizeUpdateDiagnostic(result.stderr);
  if (!options.capture) {
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
  }
  if (result.status !== 0) {
    const detail = `${stdout}${stderr}`.trim();
    throw new Error(
      `${command} exited with status ${result.status}${detail ? `: ${detail}` : ""}`
    );
  }
  return result;
}

function writeResult(path, payload) {
  if (!path) return;
  writeAtomicJsonFile(path, {
    schema_version: 1,
    written_at: new Date().toISOString(),
    raw_secret_material_exposed: false,
    ...payload,
  });
}

function updateInstallerLifecycleProgress(args, transform) {
  if (!args.operation_id) return null;
  const current = readUpdateOperationState({ configDir: args.config_dir });
  if (
    current.operation_id !== args.operation_id ||
    !current.lifecycle_progress ||
    current.lifecycle_progress.status !== "running"
  ) return null;
  return writeUpdateOperationState(
    { ...current, lifecycle_progress: transform(current.lifecycle_progress) },
    { configDir: args.config_dir }
  );
}

function runNpm(identity, args, options = {}) {
  return run(identity.node_path, [identity.npm_cli_path, ...args], {
    ...options,
    env: buildNodeNpmChildEnvironment(identity, options.env || process.env),
  });
}

function readPackageVersion(packageRoot) {
  return JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")).version;
}

export function shouldSkipVerifiedActivePackage({
  activeVersion,
  expectedVersion,
  forceReinstall = false,
}) {
  return forceReinstall !== true && activeVersion === expectedVersion;
}

function verifyRuntime({ identity, childEnv, packageRoot, expectedVersion }) {
  run(
    identity.node_path,
    [
      join(packageRoot, "tool_scripts", "verify_oysterun_runtime.mjs"),
      "--package-root",
      packageRoot,
      "--expected-version",
      expectedVersion,
    ],
    { cwd: packageRoot, env: childEnv }
  );
}

function replaceCliLink({ globalPrefix, packageRoot }) {
  const binDir = join(globalPrefix, "bin");
  const cliPath = join(binDir, "oysterun");
  mkdirSync(binDir, { recursive: true });
  rmSync(cliPath, { force: true });
  const target = relative(binDir, join(packageRoot, "bin", "oysterun.mjs"));
  symlinkSync(target, cliPath);
}

function snapshotOptionalFile(source, target) {
  if (existsSync(source) && lstatSync(source).isFile()) copyFileSync(source, target);
}

export function verifyTargetConfigCompatibility({
  identity = null,
  childEnv = null,
  nodeBin = null,
  packageRoot,
  activeConfigDir,
  operationRoot,
}) {
  const effectiveIdentity =
    identity ||
    (nodeBin
      ? resolveNodeNpmRuntimeIdentity({ nodeBin })
      : (() => {
          throw new Error(
            "target config compatibility requires a verified Node/npm identity or explicit Node invocation"
          );
        })());
  const effectiveChildEnv =
    childEnv || buildNodeNpmChildEnvironment(effectiveIdentity, process.env);
  const resolvedConfigDir = resolve(activeConfigDir);
  const activeConfigPath = hostStoragePath(resolvedConfigDir, "config.json");
  if (!existsSync(activeConfigPath) || !lstatSync(activeConfigPath).isFile()) {
    throw new Error(
      `active Host config is missing: ${activeConfigPath}`
    );
  }

  const validationConfigDir = join(operationRoot, "config-compatibility");
  rmSync(validationConfigDir, { recursive: true, force: true });
  mkdirSync(validationConfigDir, { recursive: true });
  snapshotHostConfigForCompatibility(resolvedConfigDir, validationConfigDir);

  const targetConfigModulePath = join(
    packageRoot,
    "host-service",
    "config.mjs"
  );
  if (!existsSync(targetConfigModulePath)) {
    throw new Error(
      `target package config loader is missing: ${targetConfigModulePath}`
    );
  }

  const validationScript = `
    import { pathToFileURL } from "node:url";
    import { join, resolve } from "node:path";
    const targetConfigModulePath = process.argv[1];
    const expectedConfigDir = resolve(process.argv[2]);
    const targetConfig = await import(pathToFileURL(targetConfigModulePath).href);
    if (typeof targetConfig.readConfig !== "function") {
      throw new Error("target package config loader does not export readConfig");
    }
    if (typeof targetConfig.getConfigPath === "function") {
      const observedConfigPath = resolve(targetConfig.getConfigPath());
      const expectedConfigPath = join(expectedConfigDir,
        ${JSON.stringify(resolveHostStorage(resolvedConfigDir).version === 2 ? "config/host.json" : "config.json")});
      if (observedConfigPath !== expectedConfigPath) {
        throw new Error(
          \`target package resolved unexpected config path: \${observedConfigPath}\`
        );
      }
    }
    targetConfig.readConfig();
  `;

  try {
    run(
      effectiveIdentity.node_path,
      [
        "--input-type=module",
        "--eval",
        validationScript,
        targetConfigModulePath,
        validationConfigDir,
      ],
      {
        cwd: packageRoot,
        capture: true,
        env: {
          ...effectiveChildEnv,
          OYSTERUN_CONFIG_DIR: validationConfigDir,
          OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: hostStoragePath(validationConfigDir, "matrix/homeserver.db"),
          OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: hostStoragePath(validationConfigDir, "matrix/media"),
          OYSTERUN_ROUTEC_ARTIFACT_ROOT: hostStoragePath(validationConfigDir, "oysterun-matrix-artifacts"),
        },
      }
    );
  } catch (error) {
    throw new Error(
      `target package failed active Host config compatibility validation: ${
        error?.message || String(error)
      }`
    );
  } finally {
    rmSync(validationConfigDir, { recursive: true, force: true });
  }
}

// A target that migrates Host storage on its first start rehearses that
// migration without writing, from the staged package and against the live
// folder, while the current Host is still running.
export function verifyTargetStorageMigration({
  identity,
  childEnv,
  packageRoot,
  activePackageRoot,
  activeConfigDir,
  continuityPath = null,
  operationId = null,
}) {
  const configDir = resolve(activeConfigDir);
  const declared =
    JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"))
      .oysterun_storage_layout_version ?? 1;
  if (!Number.isInteger(declared) || declared < 1)
    throw new Error("target package declares an unsupported Host storage layout");
  if (declared <= resolveHostStorage(configDir).version)
    return { status: "not_required" };
  // Host Preferences and service:update always carry the operation receipt.
  // Without one no Host is stopped or restarted by this run, so there is no
  // running Host to protect; the target's first start still migrates.
  if (!continuityPath) return { status: "skipped_without_host_operation" };
  const entry = join(packageRoot, "host-service", "cli", "check-storage-migration.mjs");
  if (!existsSync(entry))
    throw new Error("target package migrates Host storage but provides no migration pre-check");
  const host = readContinuity(continuityPath, operationId).baseline.host;
  const result = spawnSync(
    identity.node_path,
    [
      entry,
      "--root", configDir,
      "--stack", host.stack,
      "--port", String(host.port),
      "--active-package-root", resolve(activePackageRoot),
      "--operation-id", operationId,
    ],
    { cwd: packageRoot, env: childEnv, encoding: "utf8", stdio: "pipe" }
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const reason = sanitizeUpdateDiagnostic(result.stderr)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1);
    throw new Error(
      reason?.replace(/^\[oysterun-storage\] /, "") ||
        `Host storage migration pre-check exited with status ${result.status}`
    );
  }
  const plan = JSON.parse(result.stdout.trim().split("\n").at(-1));
  if (plan.schema !== "oysterun_storage_migration_precheck" || plan.version !== 1)
    throw new Error("target package returned an unrecognized storage migration pre-check");
  return {
    status: plan.required ? "passed" : "not_required",
    files: plan.files,
    unparsed_lifecycle_history: plan.unparsed_lifecycle_history,
  };
}

export async function installOysterunUpdate(args, { beforeActivation = null } = {}) {
  let failureCode = "runtime_identity_failed";
  const identity = resolveNodeNpmRuntimeIdentity({
    nodeBin: args.node_bin,
    npmCli: args.npm_cli,
  });
  if (identity.toolchain_identity_digest !== args.identity_digest) {
    const error = new Error("Host Node/npm toolchain identity digest mismatch");
    error.code = "OYSTERUN_RUNTIME_IDENTITY_MISMATCH";
    throw error;
  }
  const provenance = buildBoundedNodeNpmProvenance(identity);
  const childEnv = buildNodeNpmChildEnvironment(identity, process.env);
  const forceReinstall = args.force_reinstall === "1";
  const activePackageRoot = resolve(args.active_package_root);
  const globalPrefix = resolve(activePackageRoot, "../../..");
  const globalModulesRoot = join(globalPrefix, "lib", "node_modules");
  if (resolve(globalModulesRoot, "oysterun") !== activePackageRoot) {
    throw new Error("active Oysterun package root is outside the expected global npm prefix");
  }
  if (
    shouldSkipVerifiedActivePackage({
      activeVersion: readPackageVersion(activePackageRoot),
      expectedVersion: args.expected_version,
      forceReinstall,
    })
  ) {
    try {
      verifyRuntime({
        identity,
        childEnv,
        packageRoot: activePackageRoot,
        expectedVersion: args.expected_version,
      });
      writeResult(args.result_path, {
        status: "already_active_verified",
        failure_code: null,
        expected_version: args.expected_version,
        prepared_version: args.expected_version,
        activated_version: args.expected_version,
        preparation_status: "verified",
        package_load_status: "verified",
        configuration_status: "unchanged",
        toolchain: provenance,
      });
      return;
    } catch {
      console.log(
        "[oysterun-update] current target version failed runtime validation; reinstalling"
      );
    }
  }

  failureCode = "memory_preflight_failed";
  const memory = assertSufficientLinuxUpdateMemory();
  if (memory.status === "passed") {
    console.log(
      `[oysterun-update] memory preflight passed: ${formatGiB(
        memory.availableMemoryBytes
      )} GiB memory + ${formatGiB(memory.availableSwapBytes)} GiB swap available`
    );
  }

  failureCode = "disk_preflight_failed";
  const diskSpace = assertSufficientUpdateDiskSpace({ targetPath: globalPrefix });
  console.log(
    `[oysterun-update] disk preflight passed: ${formatGiB(
      diskSpace.availableBytes
    )} GiB available`
  );

  const operationRoot = mkdtempSync(join(globalPrefix, ".oysterun-update-"));
  const stagingPrefix = join(operationRoot, "staging");
  const previousPackageRoot = join(operationRoot, "previous-oysterun");
  const failedPackageRoot = join(operationRoot, "failed-oysterun");
  const globalLockPath = join(globalModulesRoot, ".package-lock.json");
  const savedGlobalLockPath = join(operationRoot, "global-package-lock.json");
  const restartRestoreStatePath = hostStoragePath(
    resolve(args.config_dir),
    "restart-restore-state.json"
  );
  const savedPreHandoffRestartRestoreStatePath = join(
    operationRoot,
    "pre-handoff-restart-restore-state.json"
  );
  const hadGlobalLock = existsSync(globalLockPath);
  const hadPreHandoffRestartRestoreState = existsSync(restartRestoreStatePath);
  const serviceDefinitionSnapshotPath = join(
    operationRoot,
    "service-definition-snapshot.json"
  );
  const sourceServiceBundlePath = join(operationRoot, "source-service-render-bundle.json");
  const savedServiceDefinitionAuthorityPath = join(
    operationRoot,
    "service-definition-authority.json"
  );
  const mutationJournalPath = join(operationRoot, "update-mutation-journal.json");
  if (args.continuity_path) {
    const continuity = readContinuity(args.continuity_path, args.operation_id);
    writeContinuityAtomic(args.continuity_path, {
      ...continuity, operation_root: operationRoot,
      resources: {
        active_package_root: activePackageRoot, previous_package_root: previousPackageRoot,
        failed_package_root: failedPackageRoot, global_lock_path: globalLockPath,
        saved_global_lock_path: savedGlobalLockPath, had_global_lock: hadGlobalLock,
        restart_restore_state_path: restartRestoreStatePath,
        saved_pre_handoff_restart_restore_state_path: savedPreHandoffRestartRestoreStatePath,
        had_pre_handoff_restart_restore_state: hadPreHandoffRestartRestoreState,
        service_definition_path: args.service_definition_path || null,
        service_definition_snapshot_path: args.service_definition_path ? serviceDefinitionSnapshotPath : null,
        source_service_render_bundle_path: sourceServiceBundlePath,
        service_definition_authority_path: args.service_definition_authority_path || null,
        saved_service_definition_authority_path: savedServiceDefinitionAuthorityPath,
        mutation_journal_path: mutationJournalPath, result_path: args.result_path,
      },
    });
  }
  let activePackageMoved = false;
  let rollbackCompleted = false;
  let operationCleanupCompleted = false;
  let serviceDefinitionSnapshot = null;
  if (args.service_definition_path) {
    serviceDefinitionSnapshot = snapshotServiceDefinition({
      definitionPath: resolve(args.service_definition_path),
      snapshotPath: serviceDefinitionSnapshotPath,
    });
  }
  if (args.source_service_bundle_path) {
    const sourceBundlePath = resolve(args.source_service_bundle_path);
    if (!existsSync(sourceBundlePath) || !lstatSync(sourceBundlePath).isFile()) {
      throw new Error("source service render bundle is missing");
    }
    copyFileSync(sourceBundlePath, sourceServiceBundlePath);
  }
  const serviceDefinitionAuthorityPath = args.service_definition_authority_path
    ? resolve(args.service_definition_authority_path)
    : null;
  const hadServiceDefinitionAuthority = Boolean(
    serviceDefinitionAuthorityPath && existsSync(serviceDefinitionAuthorityPath)
  );
  if (hadServiceDefinitionAuthority) {
    snapshotOptionalFile(serviceDefinitionAuthorityPath, savedServiceDefinitionAuthorityPath);
  }
  if (args.continuity_path) {
    const continuity = readContinuity(args.continuity_path, args.operation_id);
    writeContinuityAtomic(args.continuity_path, {
      ...continuity,
      source: { ...continuity.source, package_tree_sha256: digestContinuityPackage(activePackageRoot),
        definition_snapshot_digest: continuityDigest(serviceDefinitionSnapshot),
        service_definition_sha256: serviceDefinitionSnapshot?.sha256 || "absent" },
      retained_files: {
        runtime_identity: retainContinuityFile(hostStoragePath(resolve(args.config_dir), "node-npm-runtime-identity.json"), join(operationRoot, "node-npm-runtime-identity.json")),
        service_authority: retainContinuityFile(serviceDefinitionAuthorityPath, savedServiceDefinitionAuthorityPath),
        global_lock: retainContinuityFile(globalLockPath, savedGlobalLockPath),
      },
    });
  }
  const mutationJournal = [];
  const writeMutationJournal = (boundary, extra = {}) => {
    mutationJournal.push({
      sequence: mutationJournal.length + 1,
      recorded_at: new Date().toISOString(),
      boundary,
      package_state: activePackageMoved ? "target_or_transition" : "source",
      service_definition_state: serviceDefinitionSnapshot?.existed ? "source" : "absent",
      ...extra,
    });
    writeResult(mutationJournalPath, {
      schema_version: 1,
      operation_id: args.operation_id || null,
      journal: mutationJournal,
    });
  };
  writeMutationJournal("service_definition_snapshotted");
  const memoryStatus = memory.status;
  let diskStatus = "passed";
  let packageLoadStatus = "not_started";
  let configurationStatus = "not_started";
  let storageMigrationPrecheck = { status: "not_started" };
  let preparationStatus = "started";
  const retainForRestart = args.retain_for_restart === "1";
  const npmArgs = [
    "install",
    "-g",
    args.package_spec,
    "--prefer-online",
    "--foreground-scripts",
  ];
  if (args.registry) npmArgs.push("--registry", args.registry);

  const rollbackActivePackage = () => {
    // P881 Fix 4: Preserve verified retained private tmux runtimes and a Host-internal
    // rollback wrapper under ~/.otx/private-tmux/ BEFORE moving the active P881 package
    // aside to restore an older pre-P881 package (never touching user terminal PATH).
    const rollbackHome = childEnv.HOME || process.env.HOME || homedir();
    const rollbackTmuxCompat = preparePreP881RollbackTmuxCompat({
      currentPackageRoot: activePackageRoot,
      restoredPackageRoot: previousPackageRoot,
      sharedSocketRoot: join(rollbackHome, ".otx"),
      configDir: args.config_dir || null,
    });
    if (existsSync(failedPackageRoot)) {
      rmSync(failedPackageRoot, { recursive: true, force: true });
    }
    if (existsSync(activePackageRoot)) {
      renameSync(activePackageRoot, failedPackageRoot);
    }
    if (!existsSync(previousPackageRoot)) {
      throw new Error("previous Oysterun package is unavailable for activation rollback");
    }
    renameSync(previousPackageRoot, activePackageRoot);
    replaceCliLink({ globalPrefix, packageRoot: activePackageRoot });
    if (existsSync(savedGlobalLockPath)) {
      copyFileSync(savedGlobalLockPath, globalLockPath);
    } else if (!hadGlobalLock) {
      rmSync(globalLockPath, { force: true });
    }
    writeMutationJournal("activation_package_rollback_complete", {
      package_state: "source",
      ...(rollbackTmuxCompat?.needed ? { rollback_private_tmux_compat: rollbackTmuxCompat.wrapperPath } : {}),
    });
    rollbackCompleted = true;
  };

  try {
    failureCode = "staging_install_failed";
    console.log(`[oysterun-update] staging ${args.package_spec}`);
    runNpm(identity, [...npmArgs, "--prefix", stagingPrefix], {
      cwd: globalPrefix,
      env: childEnv,
    });
    updateInstallerLifecycleProgress(args, (progress) =>
      advanceLifecycleProgress(progress, 4)
    );
    const stagedPackageRoot = join(
      stagingPrefix,
      "lib",
      "node_modules",
      "oysterun"
    );
    failureCode = "runtime_validation_failed";
    verifyRuntime({
      identity,
      childEnv,
      packageRoot: stagedPackageRoot,
      expectedVersion: args.expected_version,
    });
    packageLoadStatus = "staged_verified";
    failureCode = "config_compatibility_failed";
    verifyTargetConfigCompatibility({
      identity,
      childEnv,
      packageRoot: stagedPackageRoot,
      activeConfigDir: args.config_dir,
      operationRoot,
    });
    storageMigrationPrecheck = { status: "failed" };
    storageMigrationPrecheck = verifyTargetStorageMigration({
      identity,
      childEnv,
      packageRoot: stagedPackageRoot,
      activePackageRoot,
      activeConfigDir: args.config_dir,
      continuityPath: args.continuity_path || null,
      operationId: args.operation_id || null,
    });
    configurationStatus = "compatible";

    if (beforeActivation) await beforeActivation({ operationRoot, stagedPackageRoot });

    snapshotOptionalFile(globalLockPath, savedGlobalLockPath);
    snapshotOptionalFile(
      restartRestoreStatePath,
      savedPreHandoffRestartRestoreStatePath
    );
    if (args.continuity_path) {
      const continuity = readContinuity(args.continuity_path, args.operation_id);
      writeContinuityAtomic(args.continuity_path, { ...continuity,
        retained_files: { ...continuity.retained_files,
          fresh_restart_state: retainContinuityFile(restartRestoreStatePath, join(operationRoot, "restart-restore-state.pre-restart.json")) },
        target: { ...continuity.target, package_tree_sha256: digestContinuityPackage(stagedPackageRoot) },
      });
    }
    writeMutationJournal("before_active_package_move");
    renameSync(activePackageRoot, previousPackageRoot);
    activePackageMoved = true;
    writeMutationJournal("after_active_package_move", { package_state: "source_retained_active_absent" });
    try {
      failureCode = "activation_failed";
      console.log(`[oysterun-update] activating ${args.package_spec}`);
      if (args.continuity_path) {
        // Switch the exact installed tree that passed runtime/config checks.
        // Resolving dependencies a second time would create a different target.
        renameSync(stagedPackageRoot, activePackageRoot);
        const stagedLock = join(stagingPrefix, "lib", "node_modules", ".package-lock.json");
        if (existsSync(stagedLock)) copyFileSync(stagedLock, globalLockPath);
      } else {
        runNpm(identity, [...npmArgs, "--prefix", globalPrefix], { cwd: globalPrefix, env: childEnv });
      }
      verifyRuntime({
        identity,
        childEnv,
        packageRoot: activePackageRoot,
        expectedVersion: args.expected_version,
      });
      packageLoadStatus = "staged_and_activated_verified";
      replaceCliLink({ globalPrefix, packageRoot: activePackageRoot });
      writeMutationJournal("target_package_activated", { package_state: "target" });
      if (args.continuity_path) advanceContinuity(args.continuity_path, args.operation_id, "PACKAGE_SWITCHED", {
        active_package_root: activePackageRoot, previous_package_root: previousPackageRoot,
        target_version: args.expected_version,
      });
    } catch (error) {
      if (!args.continuity_path) rollbackActivePackage();
      throw error;
    }

    console.log(`[oysterun-update] activated ${args.package_spec}`);
    preparationStatus = "verified";
    writeResult(args.result_path, {
      status: retainForRestart
        ? "activation_pending_restart"
        : "activation_complete",
      failure_code: null,
      continuity_path: args.continuity_path || null,
      operation_id: args.operation_id || null,
      expected_version: args.expected_version,
      prepared_version: args.expected_version,
      activated_version: args.expected_version,
      previous_version: readPackageVersion(previousPackageRoot),
      last_working_version: readPackageVersion(previousPackageRoot),
      preparation_status: preparationStatus,
      memory_status: memoryStatus,
      disk_status: diskStatus,
      package_load_status: packageLoadStatus,
      configuration_status: configurationStatus,
      storage_migration_precheck: storageMigrationPrecheck,
      rollback_completed: false,
      rollback_available: retainForRestart,
      operation_root: retainForRestart ? operationRoot : null,
      active_package_root: retainForRestart ? activePackageRoot : null,
      previous_package_root: retainForRestart ? previousPackageRoot : null,
      failed_package_root: retainForRestart ? failedPackageRoot : null,
      global_lock_path: retainForRestart ? globalLockPath : null,
      saved_global_lock_path: retainForRestart ? savedGlobalLockPath : null,
      had_global_lock: hadGlobalLock,
      restart_restore_state_path: retainForRestart
        ? restartRestoreStatePath
        : null,
      saved_pre_handoff_restart_restore_state_path: retainForRestart
        ? savedPreHandoffRestartRestoreStatePath
        : null,
      had_pre_handoff_restart_restore_state:
        hadPreHandoffRestartRestoreState,
      service_definition_path: serviceDefinitionSnapshot?.definition_path || null,
      service_definition_snapshot_path: serviceDefinitionSnapshot
        ? serviceDefinitionSnapshotPath
        : null,
      source_service_definition_existed:
        serviceDefinitionSnapshot?.existed ?? null,
      source_service_definition_sha256:
        serviceDefinitionSnapshot?.sha256 || null,
      source_service_render_bundle_path: existsSync(sourceServiceBundlePath)
        ? sourceServiceBundlePath
        : null,
      mutation_journal_path: mutationJournalPath,
      service_definition_authority_path: serviceDefinitionAuthorityPath,
      saved_service_definition_authority_path: serviceDefinitionAuthorityPath
        ? savedServiceDefinitionAuthorityPath
        : null,
      had_service_definition_authority: hadServiceDefinitionAuthority,
      toolchain: provenance,
    });
    if (!retainForRestart && !args.continuity_path) {
      operationCleanupCompleted = cleanupOperationRoot(operationRoot);
    }
  } catch (error) {
    updateInstallerLifecycleProgress(args, (progress) =>
      failLifecycleProgress(progress)
    );
    let effectiveError = error;
    // P450: only a real native-module version error; npm's deprecation warning
    // text ("...the relevant native addon...") is not an ABI mismatch.
    if (/NODE_MODULE_VERSION|module ABI|compiled against a different Node\.js version/i.test(error?.message || "")) {
      failureCode = "native_abi_mismatch";
    }
    effectiveError.code ||= failureCode;
    effectiveError.lifecycle_diagnostic ||= {
      stage: activePackageMoved ? "activation" : "package_preparation",
      check: failureCode, code: effectiveError.code, result: "failed",
    };
    if (!args.continuity_path && activePackageMoved && !rollbackCompleted && existsSync(previousPackageRoot)) {
      try {
        rollbackActivePackage();
      } catch (rollbackError) {
        failureCode = "rollback_failed";
        effectiveError = new Error(
          `${error?.message || String(error)}; activation rollback failed: ${
            rollbackError?.message || String(rollbackError)
          }`
        );
      }
    }
    if ((!activePackageMoved || rollbackCompleted) && !args.continuity_path) {
      operationCleanupCompleted = cleanupOperationRoot(operationRoot);
    }
    const safeError = sanitizeUpdateDiagnostic(
      effectiveError?.message || String(effectiveError)
    );
    process.stderr.write(`[oysterun-update] ${safeError}\n`);
    writeResult(args.result_path, {
      status: "failed",
      failure_code: failureCode,
      expected_version: args.expected_version,
      preparation_status: preparationStatus,
      memory_status: memoryStatus,
      disk_status: diskStatus,
      package_load_status: packageLoadStatus,
      configuration_status: configurationStatus,
      storage_migration_precheck: storageMigrationPrecheck,
      rollback_completed: rollbackCompleted,
      package_mutated: activePackageMoved,
      rollback_available: existsSync(previousPackageRoot),
      operation_cleanup_completed: operationCleanupCompleted,
      error: safeError,
      error_redacted: true,
      toolchain: provenance,
    });
    if (args.continuity_path) recordContinuityRecovery(args.continuity_path, args.operation_id, effectiveError);
    effectiveError.preparationReceiptWritten = true;
    throw effectiveError;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  try {
    await installOysterunUpdate(parseArgs(process.argv.slice(2)));
  } catch (error) {
    const rawArgs = process.argv.slice(2);
    const resultPathIndex = rawArgs.indexOf("--result-path");
    const resultPath =
      resultPathIndex >= 0 ? rawArgs[resultPathIndex + 1] || null : null;
    const failureCode =
      error?.code === "OYSTERUN_UPDATE_INSUFFICIENT_MEMORY"
        ? "memory_preflight_failed"
        : error?.code === "OYSTERUN_UPDATE_INSUFFICIENT_DISK_SPACE"
        ? "disk_preflight_failed"
        : error?.code === "OYSTERUN_NPM_IDENTITY_FAILED"
          ? "npm_identity_failed"
          : error?.code === "OYSTERUN_RUNTIME_IDENTITY_MISMATCH" ||
              error?.code === "OYSTERUN_RUNTIME_IDENTITY_MISSING"
            ? "runtime_identity_failed"
            : "preparation_failed";
    const safeError = sanitizeUpdateDiagnostic(
      error?.message || String(error)
    );
    if (!error.preparationReceiptWritten) writeResult(resultPath, {
      status: "failed",
      failure_code: failureCode,
      error: safeError,
      error_redacted: true,
    });
    process.stderr.write(`[oysterun-update] ${safeError}\n`);
    process.exitCode = 1;
  }
}
