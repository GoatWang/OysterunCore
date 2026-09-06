#!/usr/bin/env node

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
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildBoundedNodeNpmProvenance,
  buildNodeNpmChildEnvironment,
  resolveNodeNpmRuntimeIdentity,
} from "../host-service/node-npm-runtime-identity.mjs";

const TARGET_CONFIG_COMPATIBILITY_FILES = [
  "config.json",
  "config.debug.json",
  "config.dev.json",
  "cloud_identity.json",
];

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
  return String(value ?? "")
    .replace(/(https?:\/\/)([^\s/@:]+):([^\s/@]+)@/gi, "$1[redacted]@")
    .replace(
      /((?:token|password|authorization|cookie|_authToken)\s*[=:]\s*)[^\s,;]+/gi,
      "$1[redacted]"
    )
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+/gi, "$1[redacted]");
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
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(
    temporary,
    `${JSON.stringify(
      {
        schema_version: 1,
        written_at: new Date().toISOString(),
        raw_secret_material_exposed: false,
        ...payload,
      },
      null,
      2
    )}\n`,
    "utf8"
  );
  renameSync(temporary, path);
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
  const activeConfigPath = join(resolvedConfigDir, "config.json");
  if (!existsSync(activeConfigPath) || !lstatSync(activeConfigPath).isFile()) {
    throw new Error(
      `active Host config is missing: ${activeConfigPath}`
    );
  }

  const validationConfigDir = join(operationRoot, "config-compatibility");
  rmSync(validationConfigDir, { recursive: true, force: true });
  mkdirSync(validationConfigDir, { recursive: true });
  for (const filename of TARGET_CONFIG_COMPATIBILITY_FILES) {
    snapshotOptionalFile(
      join(resolvedConfigDir, filename),
      join(validationConfigDir, filename)
    );
  }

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
      const expectedConfigPath = join(expectedConfigDir, "config.json");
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

function main() {
  const args = parseArgs(process.argv.slice(2));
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
  const restartRestoreStatePath = join(
    resolve(args.config_dir),
    "restart-restore-state.json"
  );
  const savedPreHandoffRestartRestoreStatePath = join(
    operationRoot,
    "pre-handoff-restart-restore-state.json"
  );
  const hadGlobalLock = existsSync(globalLockPath);
  const hadPreHandoffRestartRestoreState = existsSync(restartRestoreStatePath);
  let activePackageMoved = false;
  let rollbackCompleted = false;
  let diskStatus = "passed";
  let packageLoadStatus = "not_started";
  let configurationStatus = "not_started";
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
    rollbackCompleted = true;
  };

  try {
    failureCode = "staging_install_failed";
    console.log(`[oysterun-update] staging ${args.package_spec}`);
    runNpm(identity, [...npmArgs, "--prefix", stagingPrefix], {
      cwd: globalPrefix,
      env: childEnv,
    });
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
    configurationStatus = "compatible";

    snapshotOptionalFile(globalLockPath, savedGlobalLockPath);
    snapshotOptionalFile(
      restartRestoreStatePath,
      savedPreHandoffRestartRestoreStatePath
    );
    renameSync(activePackageRoot, previousPackageRoot);
    activePackageMoved = true;
    try {
      failureCode = "activation_failed";
      console.log(`[oysterun-update] activating ${args.package_spec}`);
      runNpm(identity, [...npmArgs, "--prefix", globalPrefix], {
        cwd: globalPrefix,
        env: childEnv,
      });
      verifyRuntime({
        identity,
        childEnv,
        packageRoot: activePackageRoot,
        expectedVersion: args.expected_version,
      });
      packageLoadStatus = "staged_and_activated_verified";
      replaceCliLink({ globalPrefix, packageRoot: activePackageRoot });
    } catch (error) {
      rollbackActivePackage();
      throw error;
    }

    console.log(`[oysterun-update] activated ${args.package_spec}`);
    preparationStatus = "verified";
    writeResult(args.result_path, {
      status: retainForRestart
        ? "activation_pending_restart"
        : "activation_complete",
      failure_code: null,
      operation_id: args.operation_id || null,
      expected_version: args.expected_version,
      prepared_version: args.expected_version,
      activated_version: args.expected_version,
      previous_version: readPackageVersion(previousPackageRoot),
      last_working_version: readPackageVersion(previousPackageRoot),
      preparation_status: preparationStatus,
      disk_status: diskStatus,
      package_load_status: packageLoadStatus,
      configuration_status: configurationStatus,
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
      toolchain: provenance,
    });
    if (!retainForRestart) cleanupOperationRoot(operationRoot);
  } catch (error) {
    let effectiveError = error;
    if (/NODE_MODULE_VERSION|module ABI|native addon/i.test(error?.message || "")) {
      failureCode = "native_abi_mismatch";
    }
    if (activePackageMoved && !rollbackCompleted && existsSync(previousPackageRoot)) {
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
    if (!activePackageMoved || rollbackCompleted) {
      cleanupOperationRoot(operationRoot);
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
      disk_status: diskStatus,
      package_load_status: packageLoadStatus,
      configuration_status: configurationStatus,
      rollback_completed: rollbackCompleted,
      error: safeError,
      error_redacted: true,
      toolchain: provenance,
    });
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  try {
    main();
  } catch (error) {
    const rawArgs = process.argv.slice(2);
    const resultPathIndex = rawArgs.indexOf("--result-path");
    const resultPath =
      resultPathIndex >= 0 ? rawArgs[resultPathIndex + 1] || null : null;
    const failureCode =
      error?.code === "OYSTERUN_UPDATE_INSUFFICIENT_DISK_SPACE"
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
    writeResult(resultPath, {
      status: "failed",
      failure_code: failureCode,
      error: safeError,
      error_redacted: true,
    });
    process.stderr.write(`[oysterun-update] ${safeError}\n`);
    process.exitCode = 1;
  }
}
