#!/usr/bin/env node
import { getNodeNpmRuntimeIdentityPath } from "./node-npm-runtime-identity.mjs";

import { readSetupInputFile } from "./setup-input-file.mjs";
import { ONBOARD_USAGE, parseOnboardArgs } from "./setup-cli-args.mjs";

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildCloudApiUrl,
  getConfigPath,
  getConfigDir,
  readCloudIdentity,
  readConfig,
  readRawConfigSource,
  readDashboardCredentials,
  resolveCloudBackendStage,
  resolveCloudBackendUrl,
  writeConfig,
} from "./config.mjs";
import { resolveOnboardLifecycleObservation } from "./onboard-lifecycle-status.mjs";
import { bootAutostartMessage, bootAutostartStatus } from "./linux-boot-autostart.mjs";
import { runCliAccountBind } from "./cli-account-bind.mjs";
import { readSelfHostedConfig } from "./self-hosted.mjs";
import { createInterface } from "node:readline";
import { readLocalHostIdFromConfigDir } from "./macos-core-target.mjs";
import {
  initializeFreshMacLoginPreference,
  isMacLoginSupported,
  migrateLegacyMacLoginPreference,
  reconcileMacLoginAgents,
} from "./macos-login-preference.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const setupScript =
  process.env.OYSTERUN_ONBOARD_SETUP_SCRIPT ||
  join(repoRoot, "host-service", "setup.mjs");
const releaseServiceScript =
  process.env.OYSTERUN_ONBOARD_RELEASE_SERVICE_SCRIPT ||
  join(repoRoot, "tool_scripts", "oysterun_release_service.sh");
const stagedRecoveryScript =
  process.env.OYSTERUN_ONBOARD_STAGED_RECOVERY_SCRIPT ||
  join(repoRoot, "host-service", "cli", "run-staged-lifecycle-recovery.mjs");

const SUCCESSFUL_LIFECYCLE_STATUSES = new Set([
  "restart_complete",
  "update_complete",
]);
const FAILED_LIFECYCLE_STATUSES = new Set([
  "update_recovery_required",
  "restart_recovery_required",
  "native_abi_mismatch",
  "runtime_validation_failed",
  "config_compatibility_failed",
  "activation_failed",
  "preparation_failed",
  "staging_install_failed",
  "restart_schedule_failed",
  "post_restart_health_failed",
  "rollback_failed",
  "failed",
  "install_failed",
  "version_mismatch",
]);

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function run(command, args, { capture = false, allowFailure = false, setupInputDescriptor } = {}) {
  const childEnv = { ...process.env };
  delete childEnv.OYSTERUN_SETUP_INPUT_FD;
  delete childEnv.OYSTERUN_SETUP_INPUT_NEXT_FD;
  if (setupInputDescriptor !== undefined) childEnv.OYSTERUN_SETUP_INPUT_FD = "3";
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    env: {
      ...childEnv,
      OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath,
      OYSTERUN_NODE_BIN: process.execPath,
      PATH: `${dirname(process.execPath)}:${process.env.PATH || "/usr/local/bin:/usr/bin:/bin"}`,
    },
    encoding: capture ? "utf8" : undefined,
    stdio: setupInputDescriptor !== undefined ? ["inherit", "inherit", "inherit", setupInputDescriptor] : capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw result.error;
  if (!allowFailure && (result.status ?? 1) !== 0) {
    const detail = capture
      ? String(result.stderr || result.stdout || "").trim()
      : "";
    throw new Error(
      `command failed (${result.status ?? 1}): ${command}${
        detail ? `: ${detail}` : ""
      }`
    );
  }
  return result;
}

function service(command, args = [], options = {}) {
  return run(releaseServiceScript, [command, ...args], options);
}

function parseKeyValueStatus(output) {
  const status = {};
  for (const line of String(output || "").split(/\r?\n/)) {
    const match = line.match(/^([a-z_]+)=(.*)$/);
    if (match) status[match[1]] = match[2].trim();
  }
  return status;
}

function readServiceStatus() {
  const result = service("status", [], { capture: true, allowFailure: true });
  if ((result.status ?? 1) !== 0) {
    return {
      available: false,
      healthy: false,
      running: false,
      managed: false,
      authenticated: false,
      raw: {},
    };
  }
  const raw = parseKeyValueStatus(result.stdout);
  const pid = raw.pid && raw.pid !== "-" ? raw.pid : null;
  const healthy = raw.health === "yes";
  const managed = raw.loaded === "yes" && Boolean(pid);
  let authenticated = false;

  // A Host installed by an older Oysterun release can still be healthy while
  // its process is absent from the current service manager's PID/label view.
  // Prove that such a listener is this user's Host through the loopback-only
  // service-control token before treating it as running. An unrelated process
  // with a /health endpoint remains untrusted and is never stopped or adopted.
  if (healthy && !managed) {
    const control = service("lifecycle-status", [], {
      capture: true,
      allowFailure: true,
    });
    authenticated =
      (control.status ?? 1) === 0 &&
      Boolean(parseJsonOutput(control.stdout));
  }
  return {
    available: true,
    healthy,
    running: managed || authenticated,
    managed,
    authenticated,
    raw,
  };
}

function readLifecycleStatus() {
  const result = service("lifecycle-status", [], {
    capture: true,
    allowFailure: true,
  });
  return (result.status ?? 1) === 0 ? parseJsonOutput(result.stdout) : null;
}

function recoverRetainedLifecycleWithStagedDriver() {
  run(process.execPath, [stagedRecoveryScript]);
}

function isConfigReady(raw) {
  const port = Number(raw.port);
  // P848: Local-first readiness requires local port, Host password, and Default Browse Root.
  // Remote access / Managed Tunnel is optional and never gates local onboarding.
  return Boolean(
    Number.isInteger(port) &&
      port > 0 &&
      normalizeString(raw.dashboard_password_hash) &&
      normalizeString(raw.default_browse_path)
  );
}

function isSshSessionEnv() {
  return Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT);
}

function formatSshForwardHint(port) {
  const user = process.env.USER || process.env.LOGNAME || "<user>";
  return `ssh -L ${port}:127.0.0.1:${port} ${user}@<this-server-host>`;
}

function parseJsonOutput(value) {
  try {
    return JSON.parse(String(value || ""));
  } catch {
    return null;
  }
}

function wait(ms) {
  return new Promise((resolveWait) => setTimeout(resolveWait, ms));
}

async function waitForLifecycle(operationId) {
  const timeoutMs = Number(
    process.env.OYSTERUN_ONBOARD_LIFECYCLE_TIMEOUT_MS || 180_000
  );
  const pollMs = Number(process.env.OYSTERUN_ONBOARD_POLL_MS || 1_000);
  const deadline = Date.now() + timeoutMs;
  let lastStatus = "unavailable";
  while (Date.now() < deadline) {
    const result = service("lifecycle-status", [], {
      capture: true,
      allowFailure: true,
    });
    if ((result.status ?? 1) === 0) {
      const payload = parseJsonOutput(result.stdout);
      if (payload) {
        const observation = resolveOnboardLifecycleObservation(
          payload,
          operationId
        );
        lastStatus = observation.status;
        if (SUCCESSFUL_LIFECYCLE_STATUSES.has(lastStatus)) return payload;
        if (FAILED_LIFECYCLE_STATUSES.has(lastStatus)) {
          throw new Error(
            payload.safe_message ||
              `Host lifecycle did not complete successfully (${lastStatus})`
          );
        }
      }
    }
    await wait(pollMs);
  }
  throw new Error(
    `timed out waiting for Host lifecycle ${operationId} (last status: ${lastStatus})`
  );
}

async function restartThroughLifecycle() {
  const result = service("restart", ["--restore-sessions"], {
    capture: true,
  });
  const payload = parseJsonOutput(result.stdout);
  const operationId = normalizeString(payload?.operation_id);
  if (!operationId) {
    throw new Error("Host lifecycle restart did not return an operation ID");
  }
  console.log(`  Host lifecycle operation: ${operationId}`);
  await waitForLifecycle(operationId);
}

async function runLifecycleMutation(command, args = []) {
  const result = service(command, args, { capture: true });
  const payload = parseJsonOutput(result.stdout);
  const operationId = normalizeString(payload?.operation_id);
  if (!operationId) {
    throw new Error(`Host lifecycle ${command} did not return an operation ID`);
  }
  console.log(`  Host lifecycle operation: ${operationId}`);
  await waitForLifecycle(operationId);
}

async function waitForLocalHealth() {
  const timeoutMs = Number(process.env.OYSTERUN_ONBOARD_HEALTH_TIMEOUT_MS || 90_000);
  const pollMs = Number(process.env.OYSTERUN_ONBOARD_POLL_MS || 1_000);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = readServiceStatus();
    if (status.healthy && status.running) return status;
    await wait(pollMs);
  }
  throw new Error("Oysterun Host did not become healthy before the onboarding timeout");
}

async function verifyManagedRoute(config, identity) {
  const endpoint = normalizeString(config.managed_endpoint);
  const token = normalizeString(identity.device_token || identity.host_credential);
  if (!endpoint || !token) {
    throw new Error("Managed Host identity or endpoint is incomplete");
  }
  const backendUrl = resolveCloudBackendUrl(config);
  const backendStage = resolveCloudBackendStage(config);
  const timeoutMs = Number(process.env.OYSTERUN_ONBOARD_ROUTE_TIMEOUT_MS || 90_000);
  const pollMs = Number(process.env.OYSTERUN_ONBOARD_POLL_MS || 1_000);
  const deadline = Date.now() + timeoutMs;
  let lastReason = "Managed Endpoint status was unavailable";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(
        buildCloudApiUrl(
          backendUrl,
          "/api/connectivity/host/route",
          backendStage
        ),
        {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(Math.min(10_000, Math.max(1, deadline - Date.now()))),
        }
      );
      if (response.ok) {
        const route = await response.json();
        if (
          route?.healthy === true &&
          route?.status === "healthy" &&
          normalizeString(route?.managed_endpoint) === endpoint
        ) {
          const publicHealth = await fetch(`${endpoint.replace(/\/+$/, "")}/health`, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(Math.min(10_000, Math.max(1, deadline - Date.now()))),
          });
          if (publicHealth.ok) return;
          lastReason = `Managed Endpoint health returned HTTP ${publicHealth.status}`;
        } else {
          lastReason = `Managed route status is ${route?.status || "unknown"}`;
        }
      } else {
        lastReason = `Managed route verification returned HTTP ${response.status}`;
      }
    } catch (error) {
      lastReason = error?.message || String(error);
    }
    await wait(pollMs);
  }
  throw new Error(`${lastReason}; onboarding is resumable with the same install command`);
}

function runSetup({ deferServiceActivation = false, setupInputFile } = {}) {
  run(process.execPath, [
    setupScript,
    "--release-setup",
    ...(setupInputFile ? ["--setup-input-file",setupInputFile] : []),
    ...(deferServiceActivation ? ["--defer-service-activation"] : []),
  ], { setupInputDescriptor: process.env.OYSTERUN_SETUP_INPUT_FD !== undefined ? Number(process.env.OYSTERUN_SETUP_INPUT_NEXT_FD) : undefined });
}

async function defaultPromptYesNoDefaultNoOnboard(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise((resolveAnswer) => {
      rl.question(`  ${question} [y/N]: `, resolveAnswer);
    });
    const normalized = String(answer || "").trim().toLowerCase();
    return normalized === "y" || normalized === "yes";
  } finally {
    rl.close();
  }
}

/**
 * P851 A010 (1A): When first-run interactive setup deferred service activation
 * to onboard.mjs, resume the single phone-pairing question exactly once AFTER
 * final Host health is confirmed. Reinstalls / repairs with existing complete
 * config (hadReadyConfig === true) or unattended / already-remote runs never re-ask.
 */
export async function maybeRunDeferredFirstRunPhonePairing({
  hadReadyConfig = false,
  setupActivationDeferred = false,
  hasActiveRemote = false,
  setupInputFile = null,
  hasSetupInputFd = process.env.OYSTERUN_SETUP_INPUT_FD !== undefined,
  hasTty = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  port,
  configDir = getConfigDir(),
  print = (line) => console.log(line),
  promptYesNoFn = defaultPromptYesNoDefaultNoOnboard,
  runBindFn = runCliAccountBind,
} = {}) {
  if (
    hadReadyConfig ||
    !setupActivationDeferred ||
    hasActiveRemote ||
    Boolean(setupInputFile) ||
    hasSetupInputFd ||
    !hasTty
  ) {
    return { prompted: false, paired: false };
  }
  print("\n  Optional — Enable remote access on your phone");
  const pairPhoneNow = await promptYesNoFn("Enable remote access on your phone now?");
  if (!pairPhoneNow) {
    print(
      "  Skipped phone pairing (Local only). You can enable Remote Access anytime with `oysterun bind` or in Host Preferences.\n"
    );
    return { prompted: true, paired: false };
  }
  const bindResult = await runBindFn({
    port,
    configDir,
    autoStartStoppedHost: false,
  });
  return { prompted: true, paired: Boolean(bindResult?.ok), bindResult };
}

async function main() {
  const options = parseOnboardArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(ONBOARD_USAGE);
    return;
  }
  const configPath = getConfigPath();
  const hadConfigFileBeforeSetup = existsSync(configPath);
  let raw = hadConfigFileBeforeSetup ? { ...readRawConfigSource(), ...readDashboardCredentials() } : {};
  let identity = readCloudIdentity();
  const hadReadyConfig = isConfigReady(raw, identity);
  // Q9-2 vs Q9-11: on macOS, classify pre-existing legacy login intent BEFORE modifying
  // config/services so existing installations preserve their prior setting, while fresh
  // installs persist enabled=true once localHostId is created.
  if (isMacLoginSupported() && hadConfigFileBeforeSetup) {
    try {
      const preExistingHostId = readLocalHostIdFromConfigDir(getConfigDir());
      migrateLegacyMacLoginPreference({ configDir: getConfigDir(), localHostId: preExistingHostId });
    } catch {
      // Best-effort legacy classification; never fabricate fresh default on existing config.
    }
  }
  if (!hadReadyConfig || options.setupInputFile || process.env.OYSTERUN_SETUP_INPUT_FD !== undefined) readSetupInputFile({file: options.setupInputFile, configDir: getConfigDir(), unattended: !process.stdin.isTTY});
  if (process.env.OYSTERUN_SETUP_INPUT_FD !== undefined && !/^\d+$/.test(process.env.OYSTERUN_SETUP_INPUT_NEXT_FD || "")) throw new Error("Missing internal setup input handoff descriptor");
  const initialService = readServiceStatus();
  const setupActivationDeferred =
    !hadReadyConfig && initialService.healthy && initialService.running;

  if (!hadReadyConfig) {
    console.log("Completing Oysterun Host configuration...");
    runSetup({ deferServiceActivation: setupActivationDeferred, setupInputFile: options.setupInputFile });
    raw = { ...readRawConfigSource(), ...readDashboardCredentials() };
    identity = readCloudIdentity();
    if (!isConfigReady(raw, identity)) {
      throw new Error("Host setup returned without a complete configuration and identity");
    }
  } else {
    console.log(`Existing Oysterun Host found at ${configPath}; preserving it.`);
  }

  let before = readServiceStatus();
  let retainedLifecycle =
    before.healthy && before.running
      ? readLifecycleStatus()
      : null;
  if (
    options.updateRequired &&
    retainedLifecycle?.blocking === true &&
    retainedLifecycle?.next_safe_action === "restore_and_restart"
  ) {
    console.log(
      "Restoring the retained last working Host with the verified staged lifecycle driver..."
    );
    recoverRetainedLifecycleWithStagedDriver();
    await waitForLocalHealth();
    before = readServiceStatus();
    retainedLifecycle =
      before.healthy && before.running ? readLifecycleStatus() : null;
  }
  if (
    before.healthy &&
    before.running &&
    !options.updateRequired &&
    !options.repairRequired &&
    !options.packageChanged &&
    !setupActivationDeferred &&
    retainedLifecycle?.blocking === true
  ) {
    throw new Error(
      "An Oysterun lifecycle transaction is still blocking onboarding. Run oysterun service:lifecycle-status and follow that operation's reported safe next action, or wait for its completion before rerunning this install command."
    );
  }
  if (
    (hadReadyConfig || setupActivationDeferred) &&
    options.updateRequired &&
    before.healthy &&
    before.running
  ) {
    if (!new Set(["latest", "beta"]).has(options.channel)) {
      throw new Error("a running Host update requires a latest or beta channel");
    }
    console.log(`Updating through the ${options.channel} restore-aware Host lifecycle...`);
    await runLifecycleMutation("update", ["--channel", options.channel]);
  } else if (
    (hadReadyConfig || setupActivationDeferred) &&
    options.repairRequired &&
    before.healthy &&
    before.running
  ) {
    console.log("Repairing through the restore-aware Host lifecycle...");
    await runLifecycleMutation("repair");
  } else if (
    (hadReadyConfig || setupActivationDeferred) &&
    options.packageChanged &&
    before.healthy &&
    before.running
  ) {
    console.log("Applying the installed package through the restore-aware Host lifecycle...");
    await restartThroughLifecycle();
  } else if (setupActivationDeferred && before.healthy && before.running) {
    console.log("Applying completed Host configuration through the restore-aware lifecycle...");
    await restartThroughLifecycle();
  } else if (!before.healthy || !before.running) {
    console.log("Starting the Oysterun Host service...");
    const runtimeIdentityExists = existsSync(
      getNodeNpmRuntimeIdentityPath(getConfigDir())
    );
    service(
      options.packageChanged && !before.running
        ? "install"
        : before.raw.loaded === "yes" || runtimeIdentityExists
          ? "start"
          : "install"
    );
  }

  await waitForLocalHealth();
  const config = readConfig();
  const rawAfter = readRawConfigSource();
  identity = readCloudIdentity();
  const localPort = Number(config.port) || 8802;
  const localSessionsUrl = `http://localhost:${localPort}/app/sessions`;
  const hasActiveRemote =
    rawAfter?.managed_tunnel_enabled !== false &&
    Boolean(normalizeString(config.managed_endpoint)) &&
    Boolean(normalizeString(identity.device_token || identity.host_credential));
  const selfHosted = readSelfHostedConfig(config);
  const hasActiveSelfHosted = Boolean(selfHosted.active_dashboard_url);
  if (hasActiveRemote) {
    await verifyManagedRoute(config, identity);
  }
  writeConfig({ oysterun_update_channel: options.channel });
  if (isMacLoginSupported()) {
    try {
      const configDir = getConfigDir();
      const localHostId = readLocalHostIdFromConfigDir(configDir);
      const macLoginState = !hadConfigFileBeforeSetup
        ? initializeFreshMacLoginPreference({ configDir, localHostId, forceFresh: true })
        : migrateLegacyMacLoginPreference({ configDir, localHostId });
      reconcileMacLoginAgents({ state: macLoginState, configDir });
    } catch {
      // Best-effort LaunchAgent reconciliation; never breaks completed setup.
    }
  }

  console.log("\nOysterun is ready.");
  console.log(`Config: ${configPath}`);
  if (hasActiveRemote) {
    console.log(`Open Oysterun: ${config.managed_endpoint}/app/sessions`);
    console.log(`Host URL: ${config.managed_endpoint}/app/sessions`);
  }
  if (hasActiveSelfHosted) {
    console.log(`Self-Hosted URL: ${selfHosted.active_dashboard_url}/app/sessions`);
    if (selfHosted.active_sites_url) {
      console.log(`Websites URL: ${selfHosted.active_sites_url}`);
    }
  }
  if (!hasActiveRemote && !hasActiveSelfHosted) {
    console.log(`Open Oysterun: ${localSessionsUrl}`);
    console.log("Mode: Local only (Remote Access can be enabled anytime in Host Preferences)");
    if (isSshSessionEnv()) {
      console.log(`SSH port forward: ${formatSshForwardHint(localPort)}`);
      console.log(`Then open ${localSessionsUrl} in your local browser.`);
    }
  }
  console.log(
    hadReadyConfig
      ? "Existing Host configuration, identity and settings were preserved."
      : hasActiveRemote
        ? "Host configuration, Cloud identity, service health, and endpoint were verified."
        : hasActiveSelfHosted
          ? "Local and self-hosted Host configuration and service health were verified."
          : "Local Host configuration and service health were verified."
  );
  // P494: Linux start-at-boot result (absent on macOS, which uses launchd).
  const bootAutostart = bootAutostartStatus();
  if (bootAutostart) console.log(bootAutostartMessage(bootAutostart));

  await maybeRunDeferredFirstRunPhonePairing({
    hadReadyConfig,
    setupActivationDeferred,
    hasActiveRemote: hasActiveRemote || hasActiveSelfHosted,
    setupInputFile: options.setupInputFile,
    port: localPort,
    configDir: getConfigDir(),
  });
}

const isDirectOnboardMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectOnboardMain) {
  main().catch((error) => {
    console.error(`Oysterun onboarding failed: ${error.message}`);
    process.exitCode = 1;
  });
}
