#!/usr/bin/env node

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getConfigPath,
  getConfigDir,
  readRawConfigSource,
  readDashboardCredentials,
  readCloudIdentity,
} from "../host-service/config.mjs";
import { DEFAULT_USER_HOST_PORT } from "../host-service/host-port-resolution.mjs";
import {
  getNodeNpmRuntimeIdentityPath,
  readNodeNpmRuntimeIdentity,
  resolveNodeNpmRuntimeIdentity,
  writeNodeNpmRuntimeIdentity,
} from "../host-service/node-npm-runtime-identity.mjs";
import { hostStoragePath } from "../host-service/storage-layout.mjs";
import {
  PRODUCT_CLI_MODULES,
  runProductCli,
} from "../host-service/cli/product-cli.mjs";

import { preflightCompleteUninstall, executeCompleteUninstall } from "../host-service/complete-cli-uninstall.mjs";
import * as hostConfig from "../host-service/config.mjs";
import { describeCloudRetirement, retireHostCloudRegistration } from "../host-service/cloud-self-retirement.mjs";
import { agyHooksPath, removeOysterunAgyHooks } from "../host-service/agy-background-work.mjs";
import { isMacCoreRuntimePath, readLocalHostIdFromConfigDir } from "../host-service/macos-core-target.mjs";
import { markMacLoginServiceInstalled, reconcileMacLoginAgents, recordManualHostStop } from "../host-service/macos-login-preference.mjs";
import {
  BIND_USAGE,
  ONBOARD_USAGE,
  SETUP_USAGE,
  SHOW_QR_USAGE,
  parseBindArgs,
  parseOnboardArgs,
  parseSetupArgs,
} from "../host-service/setup-cli-args.mjs";
import { readSelfHostedConfig } from "../host-service/self-hosted.mjs";
import { runCliSelfHosted, runCliShowQr } from "../host-service/cli-self-hosted.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const setupScript = join(repoRoot, "host-service", "setup.mjs");
const onboardScript = join(repoRoot, "host-service", "onboard.mjs");
const hostServerScript = join(repoRoot, "host-service", "server.mjs");
const releaseServiceScript = join(
  repoRoot,
  "tool_scripts",
  "oysterun_release_service.sh"
);
const packageJsonPath = join(repoRoot, "package.json");
const hostPackageJsonPath = join(repoRoot, "host-service", "package.json");

const serviceCommands = new Map([
  ["service:install", "install"],
  ["service:start", "start"],
  ["service:stop", "stop"],
  ["service:restart", "restart"],
  ["service:update", "update"],
  ["service:complete-update", "complete-update"],
  ["service:repair", "repair"],
  ["service:restore", "restore"],
  ["service:lifecycle-status", "lifecycle-status"],
  ["service:status", "status"],
  ["service:logs", "logs"],
  ["service:uninstall", "uninstall"],
]);

function run(command, args, { setupInput = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    env: process.env,
    stdio: setupInput && process.env.OYSTERUN_SETUP_INPUT_FD !== undefined ? ["inherit", "inherit", "inherit", 3, 4] : "inherit",
  });
  if (result.error) {
    console.error(`oysterun: failed to run ${command}: ${result.error.message}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = result.status ?? 0;
}

// P337: `--help`/`-h` prints usage here and starts no process. Invalid
// arguments still go to the child, which rejects them before any effect.
function isHelpRequest(parse, args) {
  try {
    return parse(args).help === true;
  } catch {
    return false;
  }
}

function runSetup(args = []) {
  if (isHelpRequest(parseSetupArgs, args)) {
    process.stdout.write(SETUP_USAGE);
    return;
  }
  if (args.includes("--local")) {
    console.error("oysterun: setup --local was removed; `oysterun setup` is already Local-first by default (or pass --local-only).");
    process.exitCode = 2;
    return;
  }
  run(process.execPath, [setupScript, "--release-setup", ...args]);
}

function runService(command, args = []) {
  const result = spawnSync(releaseServiceScript, [command, ...args], {
    cwd: repoRoot,
    env: {
      ...process.env,
      OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath,
    },
    stdio: "inherit",
  });
  if (result.error) {
    console.error(
      `oysterun: failed to run ${releaseServiceScript}: ${result.error.message}`
    );
    process.exitCode = 1;
    return;
  }
  process.exitCode = result.status ?? 0;
  // P879 §03.4 / §09.2: After service:uninstall on macOS, mark service_installed=false
  // and remove the login trigger so next login does not recreate or auto-start the service.
  if (process.platform === "darwin" && command === "uninstall" && (result.status ?? 0) === 0) {
    try {
      const configDir = getConfigDir();
      const localHostId = readLocalHostIdFromConfigDir(configDir);
      const updated = markMacLoginServiceInstalled({ configDir, localHostId, installed: false });
      reconcileMacLoginAgents({ state: updated, configDir });
    } catch {
      // Best-effort post-uninstall trigger cleanup.
    }
  }
}

const START_USAGE = `Usage: oysterun start

Starts the local Oysterun Host. When a LaunchAgent/systemd service is installed
for this config directory, delegates to service:start; otherwise starts the
local Host directly in the background (supporting clean first-launch /app/setup).
`;

const STOP_USAGE = `Usage: oysterun stop

Stops the local Oysterun Host (either a desktop-launched background Host or the
installed LaunchAgent/systemd service for this config directory).
`;

function resolveDesktopPidPath(configDir) {
  return join(configDir, "runtime", "desktop-host.pid");
}

function readDesktopPidRecord(configDir) {
  const pidPath = resolveDesktopPidPath(configDir);
  if (!existsSync(pidPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(pidPath, "utf8"));
    const pid = Number(parsed?.pid);
    if (Number.isInteger(pid) && pid > 1) {
      return { pidPath, pid, port: Number(parsed?.port) || null };
    }
  } catch {
    // Ignore malformed PID file; caller cleans up stale state.
  }
  return { pidPath, pid: null, port: null };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function resolveHostStartPort(configDir) {
  const envPort = Number(process.env.OYSTERUN_PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) {
    return envPort;
  }
  for (const candidate of [
    join(configDir, "config", "host.json"),
    join(configDir, "config.json"),
  ]) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8"));
      const port = Number(parsed?.port);
      if (Number.isInteger(port) && port > 0 && port < 65536) {
        return port;
      }
    } catch {
      // Ignore unreadable config; fall through to default port.
    }
  }
  return DEFAULT_USER_HOST_PORT;
}

function hasInstalledManagedService(configDir) {
  const defaultConfigDir = resolve(join(homedir(), ".oysterun"));
  if (resolve(configDir) !== defaultConfigDir && !process.env.OYSTERUN_RELEASE_STACK) {
    return false;
  }
  if (!existsSync(getConfigPath())) {
    return false;
  }
  const stackName = process.env.OYSTERUN_RELEASE_STACK || "production";
  if (process.platform === "darwin") {
    const label =
      stackName === "production" ? "com.oysterun.host" : `com.oysterun.host.${stackName}`;
    return existsSync(join(homedir(), "Library", "LaunchAgents", `${label}.plist`));
  }
  if (process.platform === "linux") {
    const unit =
      stackName === "production"
        ? "oysterun-host.service"
        : `oysterun-host-${stackName}.service`;
    return existsSync(join(homedir(), ".config", "systemd", "user", unit));
  }
  return false;
}

async function isLocalHostHealthy(port) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: controller.signal,
    });
    return response.status === 200;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function delayMs(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function isDirectHostStartRequested(args = []) {
  if (args.includes("--direct") || args.includes("--foreground")) return true;
  if (
    process.env.OYSTERUN_EXECUTION_AGENT_DIRECT_START === "1" ||
    process.env.OYSTERUN_DIRECT_START === "1"
  ) {
    return true;
  }
  const xpcName = typeof process.env.XPC_SERVICE_NAME === "string" ? process.env.XPC_SERVICE_NAME.trim() : "";
  if (xpcName && xpcName.startsWith("com.oysterun.host") && !xpcName.endsWith(".login-trigger")) {
    return true;
  }
  return false;
}

async function runHostStart(args = []) {
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(START_USAGE);
    return;
  }
  const configDir = getConfigDir();
  const directStart = isDirectHostStartRequested(args);
  const foregroundMode = args.includes("--foreground");
  if (!directStart && hasInstalledManagedService(configDir)) {
    runService("start", args);
    return;
  }

  const port = resolveHostStartPort(configDir);
  if (await isLocalHostHealthy(port)) {
    console.log(`Oysterun Host is already running at http://localhost:${port}`);
    return;
  }

  const runtimeDir = join(configDir, "runtime");
  const logsDir = join(configDir, "logs");
  mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  mkdirSync(logsDir, { recursive: true, mode: 0o700 });
  const logPath = join(logsDir, "oysterun-host.log");
  const pidPath = resolveDesktopPidPath(configDir);
  const stackName =
    isNonEmptyString(process.env.OYSTERUN_ROUTEC_STACK_NAME)
      ? process.env.OYSTERUN_ROUTEC_STACK_NAME.trim()
      : isNonEmptyString(process.env.OYSTERUN_STACK_NAME)
        ? process.env.OYSTERUN_STACK_NAME.trim()
        : isNonEmptyString(process.env.OYSTERUN_STACK)
          ? process.env.OYSTERUN_STACK.trim()
          : "production";
  const hostDir = join(repoRoot, "host-service");
  const stackRoot = stackName === "production" ? configDir : dirname(configDir);
  const stackRunDir = stackName === "production" ? dirname(hostStoragePath(configDir, "run/oysterun-host.pid")) : join(stackRoot, "run");
  const stackPidPath = stackName === "production" ? hostStoragePath(configDir, "run/oysterun-host.pid") : join(stackRunDir, `oysterun-host-${stackName}.pid`);
  const stackOriginPath = stackName === "production" ? hostStoragePath(configDir, "run/oysterun-host.origin.tsv") : join(stackRunDir, `oysterun-host-${stackName}.origin.tsv`);

  const spawnEnv = {
    ...process.env,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_STACK: stackName,
    OYSTERUN_STACK_NAME: stackName,
    OYSTERUN_ROUTEC_STACK_NAME: stackName,
    OYSTERUN_ROUTEC_STACK_ROOT: stackRoot,
    OYSTERUN_REPO_ROOT: repoRoot,
  };
  let spawnNodeBin = isNonEmptyString(process.env.OYSTERUN_NODE_BIN) && existsSync(process.env.OYSTERUN_NODE_BIN.trim())
    ? process.env.OYSTERUN_NODE_BIN.trim()
    : process.execPath;
  if (
    process.env.OYSTERUN_PRIVATE_BUNDLED_RUNTIME === "1" ||
    /\.app\/Contents\/Resources\/runtime(?:\/|$)/i.test(spawnNodeBin.replaceAll("\\", "/")) ||
    isMacCoreRuntimePath(spawnNodeBin)
  ) {
    spawnEnv.OYSTERUN_PRIVATE_BUNDLED_RUNTIME = "1";
  }
  const identityPath = getNodeNpmRuntimeIdentityPath(configDir);
  let pendingIdentityToPersist = null;
  let forcePersistIdentity = false;
  const usingMacStandaloneCore = isMacCoreRuntimePath(spawnNodeBin);
  try {
    let identity = null;
    if (existsSync(identityPath)) {
      identity = readNodeNpmRuntimeIdentity(configDir);
    }
    if (!identity || (usingMacStandaloneCore && identity.node_path !== spawnNodeBin)) {
      // Resolve in memory first; persist ONLY after server.mjs is healthy and has initialized config.json
      // so host-port-resolution never mistakes an uninitialized Host for an existing service missing config.
      // For standalone Mac Core, NEVER mix an older persisted node_path with the newly pinned Core version (E02).
      const resolvedIdentity = resolveNodeNpmRuntimeIdentity({
        nodeBin: spawnNodeBin,
        npmCli: isNonEmptyString(process.env.OYSTERUN_NPM_CLI) ? process.env.OYSTERUN_NPM_CLI.trim() : null,
        env: process.env,
      });
      identity = resolvedIdentity;
      pendingIdentityToPersist = resolvedIdentity;
      forcePersistIdentity = usingMacStandaloneCore;
    }
    if (identity) {
      spawnEnv.OYSTERUN_NODE_NPM_IDENTITY_PATH = identityPath;
      const persistedNodePath =
        usingMacStandaloneCore
          ? spawnNodeBin
          : typeof identity?.node_path === "string" && identity.node_path.trim()
            ? identity.node_path.trim()
            : spawnNodeBin;
      spawnEnv.OYSTERUN_NODE_BIN = persistedNodePath;
      if (existsSync(persistedNodePath)) {
        spawnNodeBin = persistedNodePath;
      }
      if (typeof identity?.npm_cli_path === "string" && identity.npm_cli_path.trim()) {
        spawnEnv.OYSTERUN_NPM_CLI = identity.npm_cli_path.trim();
      }
      if (
        typeof identity?.toolchain_identity_digest === "string" &&
        identity.toolchain_identity_digest.trim()
      ) {
        spawnEnv.OYSTERUN_NODE_NPM_IDENTITY_DIGEST = identity.toolchain_identity_digest.trim();
      }
    }
  } catch {
    // Keep server.mjs fail-closed if a persisted runtime identity file is corrupt or npm is unavailable.
  }

  const logFd = openSync(logPath, "a", 0o600);
  let child;
  let exitedEarly = false;
  let earlyExitCode = null;
  try {
    child = spawn(spawnNodeBin, [hostServerScript], {
      cwd: hostDir,
      env: spawnEnv,
      detached: !foregroundMode,
      stdio: ["ignore", logFd, logFd],
    });
    child.on("exit", (code) => {
      exitedEarly = true;
      earlyExitCode = code;
    });
  } finally {
    closeSync(logFd);
  }

  if (!child?.pid) {
    console.error("oysterun start: failed to spawn Host process.");
    process.exitCode = 1;
    return;
  }

  writeFileSync(
    pidPath,
    `${JSON.stringify(
      {
        pid: child.pid,
        port,
        config_dir: configDir,
        started_at: new Date().toISOString(),
      },
      null,
      2
    )}\n`,
    { encoding: "utf8", mode: 0o600 }
  );
  if (!foregroundMode) {
    child.unref();
  }

  const cleanupIdentityFiles = () => {
    for (const cleanupPath of [pidPath, stackPidPath, stackOriginPath]) {
      try {
        if (existsSync(cleanupPath)) unlinkSync(cleanupPath);
      } catch {
        // Best-effort cleanup.
      }
    }
  };

  let forwardSignalHandler = null;
  if (foregroundMode) {
    forwardSignalHandler = (signal) => {
      try {
        if (!exitedEarly && isPidAlive(child.pid)) {
          process.kill(child.pid, signal);
        }
      } catch {
        // Child may already be exiting.
      }
    };
    process.on("SIGTERM", forwardSignalHandler);
    process.on("SIGINT", forwardSignalHandler);
  }

  const writeStackIdentityFiles = () => {
    try {
      mkdirSync(dirname(stackPidPath), { recursive: true, mode: 0o700 });
      writeFileSync(stackPidPath, `${child.pid}\n`, { encoding: "utf8", mode: 0o600 });
      const launchLabel = stackName === "production" ? "com.oysterun.host" : `com.oysterun.host.${stackName}`;
      const startedAtUtc = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      const originTsv = [
        "key\tvalue",
        `started_at_utc\t${startedAtUtc}`,
        `repo_root\t${repoRoot}`,
        `host_dir\t${hostDir}`,
        `actual_cwd\t${hostDir}`,
        `config_dir\t${configDir}`,
        `host_port\t${port}`,
        `host_pid\t${child.pid}`,
        `launch_label\t${launchLabel}`,
        "",
      ].join("\n");
      writeFileSync(stackOriginPath, originTsv, { encoding: "utf8", mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  };

  let stackIdentityWritten = false;
  // Write standard stack PID/origin files immediately after spawn when config already exists
  // (never before initial config.json creation so readRetainedConfigPort() stays clean on first boot).
  if (existsSync(getConfigPath())) {
    stackIdentityWritten = writeStackIdentityFiles();
  }

  const rawTimeoutMs = Number(process.env.OYSTERUN_START_HEALTH_TIMEOUT_MS);
  const startTimeoutMs =
    Number.isFinite(rawTimeoutMs) && rawTimeoutMs >= 200
      ? rawTimeoutMs
      : 90_000;
  const deadline = Date.now() + startTimeoutMs;
  while (Date.now() < deadline) {
    if (!stackIdentityWritten && existsSync(getConfigPath())) {
      stackIdentityWritten = writeStackIdentityFiles();
    }
    if (await isLocalHostHealthy(port)) {
      if (pendingIdentityToPersist && (forcePersistIdentity || !existsSync(identityPath))) {
        try {
          writeNodeNpmRuntimeIdentity(configDir, pendingIdentityToPersist);
        } catch {
          // Best-effort persistence after healthy boot.
        }
      }
      if (!stackIdentityWritten && existsSync(getConfigPath())) {
        stackIdentityWritten = writeStackIdentityFiles();
      }
      console.log(`Oysterun Host started (pid ${child.pid}) at http://localhost:${port}`);
      if (!foregroundMode) {
        return;
      }
      await new Promise((resolveExit) => {
        if (exitedEarly) {
          resolveExit();
          return;
        }
        child.once("exit", () => resolveExit());
      });
      if (forwardSignalHandler) {
        process.off("SIGTERM", forwardSignalHandler);
        process.off("SIGINT", forwardSignalHandler);
      }
      cleanupIdentityFiles();
      if (typeof earlyExitCode === "number" && earlyExitCode !== 0) {
        process.exitCode = earlyExitCode;
      }
      return;
    }
    if (exitedEarly || !isPidAlive(child.pid)) {
      if (forwardSignalHandler) {
        process.off("SIGTERM", forwardSignalHandler);
        process.off("SIGINT", forwardSignalHandler);
      }
      cleanupIdentityFiles();
      console.error(
        `oysterun start: Host exited before listening (code=${earlyExitCode ?? "unknown"}). See ${logPath}`
      );
      process.exitCode = 1;
      return;
    }
    await delayMs(150);
  }

  if (!exitedEarly && isPidAlive(child.pid)) {
    console.error(
      `oysterun start: Host (pid ${child.pid}) is still starting on port ${port} after ${Math.round(startTimeoutMs / 1000)}s. See ${logPath}`
    );
    // EX_TEMPFAIL (75): Host process is alive and still initializing (e.g., slow-disk cold SQLite boot);
    // keep all PID/origin files intact so desktop launchers continue polling without false reinstall alerts.
    process.exitCode = 75;
    return;
  }

  for (const cleanupPath of [pidPath, stackPidPath, stackOriginPath]) {
    try {
      if (existsSync(cleanupPath)) unlinkSync(cleanupPath);
    } catch {
      // Best-effort cleanup.
    }
  }
  console.error(
    `oysterun start: Host (pid ${child.pid}) exited before becoming healthy on port ${port}. See ${logPath}`
  );
  process.exitCode = 1;
}

async function runHostStop(args = []) {
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(STOP_USAGE);
    return;
  }
  const configDir = getConfigDir();
  const record = readDesktopPidRecord(configDir);
  const stackName =
    isNonEmptyString(process.env.OYSTERUN_ROUTEC_STACK_NAME)
      ? process.env.OYSTERUN_ROUTEC_STACK_NAME.trim()
      : isNonEmptyString(process.env.OYSTERUN_STACK_NAME)
        ? process.env.OYSTERUN_STACK_NAME.trim()
        : isNonEmptyString(process.env.OYSTERUN_STACK)
          ? process.env.OYSTERUN_STACK.trim()
          : "production";
  const stackPidPath = stackName === "production"
    ? hostStoragePath(configDir, "run/oysterun-host.pid")
    : join(dirname(configDir), "run", `oysterun-host-${stackName}.pid`);
  const stackOriginPath = stackName === "production"
    ? hostStoragePath(configDir, "run/oysterun-host.origin.tsv")
    : join(dirname(configDir), "run", `oysterun-host-${stackName}.origin.tsv`);
  const candidatePids = new Set();
  if (Number.isInteger(record?.pid) && record.pid > 0) {
    candidatePids.add(record.pid);
  }
  try {
    if (existsSync(stackPidPath)) {
      const parsed = Number(readFileSync(stackPidPath, "utf8").trim());
      if (Number.isInteger(parsed) && parsed > 0) candidatePids.add(parsed);
    }
  } catch {
    // Ignore malformed stack pid file.
  }

  let stoppedDesktopPid = false;
  for (const pid of candidatePids) {
    if (!isPidAlive(pid)) continue;
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Process may have exited concurrently.
    }
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && isPidAlive(pid)) {
      await delayMs(100);
    }
    if (isPidAlive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Ignore if already gone.
      }
    }
    stoppedDesktopPid = true;
    console.log(`Oysterun Host stopped (pid ${pid}).`);
  }

  for (const cleanupPath of [record?.pidPath, stackPidPath, stackOriginPath]) {
    if (!cleanupPath) continue;
    try {
      if (existsSync(cleanupPath)) unlinkSync(cleanupPath);
    } catch {
      // Best-effort cleanup.
    }
  }

  if (hasInstalledManagedService(configDir)) {
    runService("stop", args);
    if (process.platform === "darwin" && (process.exitCode ?? 0) === 0) {
      try {
        const localHostId = readLocalHostIdFromConfigDir(configDir);
        recordManualHostStop({ configDir, localHostId });
      } catch {
        // Best-effort manual stop recording; never alters enabled preference.
      }
    }
    return;
  }

  if (stoppedDesktopPid && process.platform === "darwin") {
    try {
      const localHostId = readLocalHostIdFromConfigDir(configDir);
      recordManualHostStop({ configDir, localHostId });
    } catch {
      // Best-effort manual stop recording; never alters enabled preference.
    }
  }

  if (!stoppedDesktopPid) {
    console.log("Oysterun Host is not running.");
  }
}

function parseUninstallArgs(args = []) {
  const options = {
    confirm: null,
    dryRun: false,
    help: false,
    keepConfig: false,
    stack: null,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--keep-config") {
      options.keepConfig = true;
    } else if (arg === "--confirm") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("--confirm requires a value");
      }
      if (value !== "DELETE") throw new Error("config deletion requires --confirm DELETE exactly");
      options.confirm = value;
      index += 1;
    } else if (arg.startsWith("--confirm=")) {
      const value = arg.slice("--confirm=".length);
      if (value !== "DELETE") throw new Error("config deletion requires --confirm DELETE exactly");
      options.confirm = value;
    } else if (arg === "--stack") {
      const value = args[index + 1];
      if (!value) {
        throw new Error("--stack requires production or all");
      }
      options.stack = value;
      index += 1;
    } else if (arg.startsWith("--stack=")) {
      options.stack = arg.slice("--stack=".length);
    } else {
      throw new Error(`unknown uninstall argument: ${arg}`);
    }
  }

  if (
    options.stack !== null &&
    !["production", "all"].includes(options.stack)
  ) {
    throw new Error("--stack must be production or all");
  }
  if (options.confirm !== null && options.confirm !== "DELETE") {
    throw new Error("config deletion requires --confirm DELETE exactly");
  }
  if (options.keepConfig && options.confirm === "DELETE") {
    throw new Error("--keep-config cannot be combined with --confirm DELETE");
  }

  return options;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function inspectConfig() {
  const configPath = getConfigPath();
  if (!existsSync(configPath)) {
    return {
      configured: false,
      configPath,
      // Name the layout-aware file actually checked (config/host.json on v2).
      missing: [relative(getConfigDir(), configPath)],
      raw: {},
    };
  }

  const raw = { ...readRawConfigSource(), ...readDashboardCredentials() };
  const missing = [];
  const port = Number(raw.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) missing.push("port");
  if (!isNonEmptyString(raw.dashboard_password_hash)) {
    missing.push("dashboard_password_hash");
  }
  if (!isNonEmptyString(raw.default_browse_path)) {
    missing.push("default_browse_path");
  }

  return {
    configured: missing.length === 0,
    configPath,
    missing,
    raw,
  };
}

function readPackageVersion() {
  for (const path of [packageJsonPath, hostPackageJsonPath]) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8"));
      if (typeof parsed.version === "string" && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // Keep version reporting best-effort so diagnostics never trigger setup.
    }
  }
  return "unknown";
}

function printVersion() {
  console.log(`oysterun ${readPackageVersion()}`);
}

function printHelp() {
  console.log(`Oysterun Host

Usage:
  oysterun
  oysterun --version
  oysterun setup [options]
  oysterun onboard [--package-changed] [--channel latest|beta] [--setup-input-file <path>]
  oysterun bind
  oysterun self-hosted [status|set|enable|disable|test|clear] [options]
  oysterun show-qr
  oysterun uninstall [--confirm DELETE] [--keep-config] [--dry-run]
  oysterun start
  oysterun stop
  oysterun service:start
  oysterun service:stop
  oysterun service:restart [--restore-sessions]
  oysterun service:update --channel latest|beta
  oysterun service:complete-update
  oysterun service:repair
  oysterun service:restore
  oysterun service:lifecycle-status
  oysterun service:status
  oysterun service:logs [--follow]
  oysterun service:uninstall [--stack production|all]
  oysterun <module> <action> [options]

Product modules:
  auth, sessions, chat, scheduler, mail, notifications, website, telegram, usage, skills, bug-report

Chat transcript reads:
  chat recent|messages|messages-around|search [--session-id <exact_id>]
  A verified live Session can read any retained stopped Session, of any Agent,
  without starting it. History names are unsupported; use an exact retained
  Session ID (list them with: sessions history [--limit 1..100]).
  chat messages --session-id <history_id> [--limit 20] [--next-batch <opaque>]
  History page limits are 1..100; live messages retain --after-seq.
  History read authority does not authorize send, loop, profile or lifecycle.

Session tags:
  sessions start (--tags 'first,second' | --clear-tags)
  sessions resume [--tags 'first,second' | --clear-tags]
  sessions profile update [--tags 'first,second' | --clear-tags]
  sessions start requires either --tags or --clear-tags; --clear-tags starts
  or saves an untagged Session, and empty --tags is invalid.
  Omitted tags on resume or profile update keep the Session's existing tags.

First run:
  If Host config is missing or incomplete, 'oysterun' enters Local-first setup
  (Host name, default project folder, Host password, optional daily telemetry).
  The Host starts immediately at http://localhost:<port>/app/sessions without
  an Oysterun account (use ssh -L <port>:localhost:<port> <user>@<server> over
  SSH, or --setup-input-file for unattended installs).
  Remote Access & phone pairing are optional and require binding this Host to
  a verified Apple or Google account via 'oysterun bind', /app/setup?step=phone,
  or Host Preferences (no grace period when unbound; local access stays intact).

Install contract:
  npm install -g oysterun installs files only. It does not run setup or start
  the Host service.
`);
}

function printUninstallHelp() {
  console.log(`Oysterun uninstall

Usage:
  oysterun uninstall [--confirm DELETE] [--keep-config] [--dry-run]
  oysterun uninstall --stack production|all [options]

Behavior:
  - Stops/removes managed Oysterun service state where available.
  - Preserves the config directory unless --confirm DELETE is supplied exactly.
  - Does not delete the Default Browse Root or agent folders.
  - Exact --confirm DELETE first retires this Host's Oysterun Cloud registration
    (Host and Managed URL) with the Host's own credential; if Cloud cannot be
    reached or rejects it, the uninstall continues and reports why.
  - Exact --confirm DELETE also removes the same global CLI package that launched
    this command using its matching Node/npm and explicit prefix.
  - Without DELETE (including --keep-config), preserves config and CLI package.
  - --keep-config and --confirm DELETE cannot be combined.
  - --dry-run prints the selected services/config and exact CLI/npm/prefix plan.
  - --stack all removes the production service, but only the selected
    config directory and the launching CLI package.
`);
}

function readConfiguredDefaultBrowsePath() {
  try {
    const configPath = getConfigPath();
    if (!existsSync(configPath)) return "";
    const raw = readRawConfigSource();
    return typeof raw.default_browse_path === "string"
      ? raw.default_browse_path.trim()
      : "";
  } catch {
    return "";
  }
}

async function runUninstall(args = []) {
  let options;
  try {
    options = parseUninstallArgs(args);
  } catch (error) {
    console.error(`oysterun uninstall: ${error.message}`);
    console.error("Run 'oysterun uninstall --help' for usage.");
    process.exitCode = 2;
    return;
  }

  if (options.help) {
    printUninstallHelp();
    return;
  }

  const configPath = getConfigPath();
  const configDir = getConfigDir();
  const defaultBrowsePath = readConfiguredDefaultBrowsePath();
  const deleteConfig = options.confirm === "DELETE";
  if (deleteConfig) {
    try {
      const plan = preflightCompleteUninstall({
        cliPath: fileURLToPath(import.meta.url), configDir,
        stack: options.stack || process.env.OYSTERUN_RELEASE_STACK || "production",
      });
      console.log("Oysterun complete uninstall plan:");
      console.log(`  Services: ${plan.services.map(t => `${t.name} (${t.label}, port ${t.port || "unconfigured"})`).join(", ")}`);
      console.log(`  Config directory: delete ${plan.config}`);
      console.log(`  CLI package: remove ${plan.root}`);
      console.log(`  npm: ${plan.identity.node_path} ${plan.identity.npm_cli_path} uninstall ${plan.npmArgs.join(" ")} oysterun`);
      console.log(`  Prefix: ${plan.prefix}; OS user: ${plan.user.name} (uid ${plan.user.uid})`);
      console.log(`  Launchers: ${plan.launchers.length ? plan.launchers.map(l => l.removable ? `remove ${l.path}` : `${l.path} needs: sudo rm ${l.path}`).join("; ") : "none found"}`);
      console.log(`  Kept: ${plan.kept.join("; ")}`);
      const cloud = describeCloudRetirement({ hostConfig });
      console.log(
        cloud.status === "will_retire"
          ? `  Cloud registration: retire Host ${cloud.host_id}${cloud.managed_endpoint ? ` (Managed URL ${cloud.managed_endpoint})` : ""} with this Host's credential, before the service stops`
          : cloud.status === "already_retired"
            ? "  Cloud registration: already retired"
            : "  Cloud registration: none (this Host is not registered)"
      );
      // P423 item 8: only the Oysterun group in agy's global hooks file is removed.
      console.log(`  agy hooks: remove the Oysterun group from ${agyHooksPath()} (other groups are kept)`);
      console.log("  Default Browse Root and agent folders are never deleted by this command.");
      if (options.dryRun) {
        console.log("Dry run complete: no Cloud, service, config or CLI changes were made.");
        return;
      }
      process.exitCode = (await executeCompleteUninstall(plan, {
        retireCloud: () => retireHostCloudRegistration({ hostConfig }),
      })).exitCode;
      if (process.exitCode === 0) {
        const hooks = removeOysterunAgyHooks();
        console.log(`agy hooks: ${hooks.removed ? "Oysterun group removed" : `nothing removed (${hooks.reason})`}`);
      }
    } catch (error) {
      console.error(`oysterun uninstall preflight: ${error.message}`);
      console.error("No service, config or CLI changes were made.");
      process.exitCode = 1;
    }
    return;
  }
  const serviceArgs = ["uninstall"];
  if (options.stack) {
    serviceArgs.push("--stack", options.stack);
  }

  console.log("Oysterun uninstall plan:");
  console.log(`  Service cleanup: ${options.dryRun ? "dry-run" : "execute"}`);
  console.log(
    `  Config directory: ${
      deleteConfig ? `delete ${configDir}` : `preserve ${configDir}`
    }`
  );
  console.log(
    `  Default Browse Root: preserve${
      defaultBrowsePath ? ` ${defaultBrowsePath}` : ""
    }`
  );
  console.log(`  Global CLI package: preserve ${repoRoot} (npm/prefix removal not requested)`);
  console.log("");

  if (!deleteConfig) {
    console.log(
      "Config deletion is skipped. Re-run with --confirm DELETE to delete the config directory."
    );
  }
  console.log(
    "Default Browse Root and agent folders are never deleted by this command; remove them manually only if intended."
  );
  console.log("To remove service, config and this installed CLI together, run: oysterun uninstall --confirm DELETE");

  if (options.dryRun) {
    console.log("Dry run complete: no service or config changes were made.");
    return;
  }

  const result = spawnSync(releaseServiceScript, serviceArgs, {
    cwd: repoRoot,
    env: { ...process.env, OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath },
    stdio: "inherit",
  });
  if (result.error) {
    console.error(
      `oysterun uninstall: failed to run service cleanup: ${result.error.message}`
    );
    process.exitCode = 1;
    return;
  }
  if ((result.status ?? 0) !== 0) {
    process.exitCode = result.status ?? 1;
    return;
  }

  console.log(`Preserved config directory: ${configDir}`);
}

function printConfiguredStatus(status) {
  const config = status.raw;
  const port = Number(config.port) || 8802;
  const localSessionsUrl = `http://localhost:${port}/app/sessions`;
  const identity = readCloudIdentity();
  const selfHosted = readSelfHostedConfig(config);
  const hasRemote =
    config.managed_tunnel_enabled !== false &&
    isNonEmptyString(config.managed_endpoint) &&
    isNonEmptyString(identity.device_token || identity.host_credential);
  const hasSelfHosted = Boolean(selfHosted.active_dashboard_url);
  console.log("Oysterun Host is configured.");
  console.log(`Config: ${status.configPath}`);
  console.log(`Local:  ${localSessionsUrl}`);
  if (hasRemote) {
    console.log(`Remote: ${config.managed_endpoint}/app/sessions`);
  }
  if (hasSelfHosted) {
    console.log(`Self-Hosted: ${selfHosted.active_dashboard_url}/app/sessions`);
    if (selfHosted.active_sites_url) {
      console.log(`Websites:    ${selfHosted.active_sites_url}`);
    }
  }
  if (!hasRemote && !hasSelfHosted) {
    console.log("Mode:   Local only (enable Remote Access anytime with `oysterun bind`, `oysterun self-hosted set`, or in Host Preferences)");
    if (process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT) {
      const user = process.env.USER || process.env.LOGNAME || "<user>";
      console.log(`SSH:    ssh -L ${port}:localhost:${port} ${user}@<this-server-host>`);
    }
  }
  console.log("");
  console.log("Common commands:");
  console.log("  oysterun start");
  console.log("  oysterun stop");
  console.log("  oysterun service:start");
  console.log("  oysterun service:restart");
  console.log("  oysterun service:restart --restore-sessions");
  console.log("  oysterun service:logs");
  console.log("  oysterun self-hosted status");
  if (hasRemote || hasSelfHosted) {
    console.log("  oysterun show-qr");
  } else {
    console.log("  oysterun bind");
  }
  console.log("");
  console.log("Service status:");
  const result = spawnSync(releaseServiceScript, ["status"], {
    cwd: repoRoot,
    env: { ...process.env, OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath },
    stdio: "inherit",
  });
  if (result.error) {
    console.log(`  unavailable: ${result.error.message}`);
  }
}

const args = process.argv.slice(2);
const command = args[0] || "";
const rest = args.slice(1);

switch (command) {
  case "":
    {
      const status = inspectConfig();
      if (!status.configured) {
        console.log("Oysterun Host setup is required.");
        console.log(`Config: ${status.configPath}`);
        console.log(`Missing: ${status.missing.join(", ")}`);
        console.log("");
        runSetup([]);
        break;
      }
      printConfiguredStatus(status);
    }
    break;
  case "start":
    await runHostStart(rest);
    break;
  case "stop":
    await runHostStop(rest);
    break;
  case "setup":
    runSetup(rest);
    break;
  case "onboard":
    if (isHelpRequest(parseOnboardArgs, rest)) {
      process.stdout.write(ONBOARD_USAGE);
      break;
    }
    run(process.execPath, [onboardScript, ...rest], { setupInput: true });
    break;
  case "bind":
    {
      if (isHelpRequest(parseBindArgs, rest)) {
        process.stdout.write(BIND_USAGE);
        break;
      }
      try {
        parseBindArgs(rest);
      } catch (error) {
        console.error(`oysterun bind: ${error.message}`);
        console.error("Run 'oysterun bind --help' for usage.");
        process.exitCode = 2;
        break;
      }
      const status = inspectConfig();
      if (!status.configured) {
        console.error("oysterun bind: Oysterun Host is not configured yet. Run 'oysterun setup' first.");
        process.exitCode = 1;
        break;
      }
      const { runCliAccountBind } = await import("../host-service/cli-account-bind.mjs");
      const result = await runCliAccountBind({
        port: Number(status.raw?.port) || DEFAULT_USER_HOST_PORT,
      });
      if (!result?.ok) {
        process.exitCode = 1;
      }
    }
    break;
  case "self-hosted":
    {
      const result = await runCliSelfHosted(rest);
      process.exitCode = typeof result === "number" ? result : (result?.exitCode ?? (result?.ok ? 0 : 1));
    }
    break;
  case "show-qr":
    {
      const result = await runCliShowQr(rest);
      process.exitCode = typeof result === "number" ? result : (result?.exitCode ?? (result?.ok ? 0 : 1));
    }
    break;
  case "uninstall":
    await runUninstall(rest);
    break;
  case "help":
  case "--help":
  case "-h":
    printHelp();
    break;
  case "version":
  case "--version":
  case "-v":
    printVersion();
    break;
  default:
    if (serviceCommands.has(command)) {
      runService(serviceCommands.get(command), rest);
      break;
    }
    if (PRODUCT_CLI_MODULES.has(command)) {
      const exitCode = await runProductCli({
        argv: args,
        env: process.env,
        stdout: process.stdout,
        stderr: process.stderr,
      });
      // Pipe writes can still be pending here. Let Node drain stdout/stderr.
      process.exitCode = exitCode;
      break;
    }
    console.error(`oysterun: unknown command: ${command}`);
    console.error("Run 'oysterun --help' for usage.");
    process.exitCode = 2;
}
