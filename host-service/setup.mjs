#!/usr/bin/env node
import { hostStoragePath, resolveHostStorage } from "./storage-layout.mjs";
import { HOST_ADVERTISED_CAPABILITIES } from "./host-capabilities.mjs";
import { initializeHostStorage, storageMigrationFiles } from "./storage-migration.mjs";
import {readSetupInputFile, applySetupInput} from "./setup-input-file.mjs";
import { parseSetupArgs, SETUP_USAGE, SHOW_QR_USAGE } from "./setup-cli-args.mjs";
import { probeLocalHostHealth, runCliAccountBind } from "./cli-account-bind.mjs";
import { readSelfHostedConfig, validateSelfHostedConfig } from "./self-hosted.mjs";
import { runCliSelfHosted, runCliShowQr } from "./cli-self-hosted.mjs";
import {
  buildLinuxSetupMemoryWarning,
  OYSTERUN_UPDATE_MEMORY_HELP_URL,
} from "./update-memory-preflight.mjs";

/**
 * First-run setup for Oysterun host service.
 *
 * Every setup registers this Host with Oysterun Managed Tunnel (reusing an
 * existing Host identity) and uses the registered Tunnel URL as the Host's
 * formal address. There is no Direct/local setup path and no username input.
 *
 * Usage:
 *   node setup.mjs                               # Register / resume this Host with Managed Tunnel
 *   node setup.mjs --display-name "My Farm"      # Set farm display name
 *   node setup.mjs --dashboard-password secret   # Set the Host password
 *   node setup.mjs --backend-url <url>           # Custom Cloud backend URL
 *   node setup.mjs --show-qr                     # Generate a fresh Host login QR
 *   node setup.mjs --non-interactive             # Accept defaults without prompting
 */

import { encodeQrWirePayload } from "./qr-wire.mjs";
import { writeTerminalQr } from "./terminal-qr.mjs";
import { initializeFirstSetupProviderModels } from "./setup-provider-model-defaults.mjs";
import { parseHostPort, readUserHostPort } from "./host-port-resolution.mjs";
import { assertSetupHostPortFree, chooseSetupSitePort } from "./site-port.mjs";
import { getHostRuntimeMetadataPath } from "./host-runtime-diagnostics.mjs";
import { bootAutostartMessage, bootAutostartStatus } from "./linux-boot-autostart.mjs";
import {
  getDefaultConfig,
  getDirectSetupDefaults,
  readConfig,
  readRawConfigSource,
  readDashboardCredentials,
  writeConfig,
  getConfigPath,
  getConfigDir,
  getCloudIdentityPath,
  readCloudIdentity,
  clearCloudIdentity,
  ensureLocalHostId,
  ensureCloudRegistrationRequest,
  writeCloudIdentity,
  getConfigValue,
  normalizePublicBaseUrlInput,
  buildCloudApiUrl,
  resolveCloudBackendUrl,
  resolveCloudBackendStage,
  resolveDefaultBrowsePath,
  resolveDirectoryPath,
} from "./config.mjs";
import {
  classifyManagedIdentity,
  requireCoherentManagedIdentity,
  requireForgettableTerminalIdentity,
  reusableRegistration,
} from "./managed-identity-lifecycle.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import {
  buildCompactDirectHostLoginQrPayload,
  buildDirectHostLoginQrPayload,
  createHostLoginBootstrapToken,
} from "./host-login-bootstrap-tokens.mjs";
import {
  buildProviderCommandConfigUpdates,
  providerCommandValues,
  resolveProviderCommands,
} from "./provider-command-detection.mjs";
import { execFile, execFileSync } from "child_process";
import { createInterface } from "readline";
import { basename, dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { createServer } from "net";
import { networkInterfaces, homedir } from "os";
import { promisify } from "util";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(__dirname);
const defaultReleaseServiceScript = join(
  repoRoot,
  "tool_scripts",
  "oysterun_release_service.sh"
);
const releaseServiceScript =
  process.env.NODE_ENV === "test" &&
  process.env.OYSTERUN_SETUP_RELEASE_SERVICE_SCRIPT
    ? resolve(process.env.OYSTERUN_SETUP_RELEASE_SERVICE_SCRIPT)
    : defaultReleaseServiceScript;
const OYSTERUN_PHONE_APP_DOWNLOAD_URL = "https://oysterun.com/download";
import {
  buildTaskEnrollmentConfigUpdates,
  resolveTaskEnvironmentRegistrationBinding,
} from "./task-enrollment.mjs";

const execFileAsync = promisify(execFile);
const SETUP_TOTAL_STEPS = 7;
let activeSetupTotalSteps = SETUP_TOTAL_STEPS;

function managedIdentitySource(config) {
  return { ...config, ...readCloudIdentity() };
}

function hasReusableRegisteredCloudIdentity(config = null, identity = readCloudIdentity()) {
  const merged = {
    ...(config && typeof config === "object" ? config : {}),
    ...(identity && typeof identity === "object" ? identity : {}),
  };
  return classifyManagedIdentity(merged).state === "registered_complete";
}

function taskEnvironmentRegistrationBinding(options = null) {
  const rawConfig = readRawConfigSource();
  const currentConfig =
    options && options.readOnly === true
      ? options.config || rawConfig
      : readConfig();
  const hasRegisteredIdentity = hasReusableRegisteredCloudIdentity(
    currentConfig,
    readCloudIdentity()
  );
  return resolveTaskEnvironmentRegistrationBinding({
    config: currentConfig,
    rawConfig,
    env: process.env,
    hasRegisteredIdentity,
    allowLegacyRegisteredWithoutBinding: hasRegisteredIdentity,
  });
}

function printDetectedProviderStatus(detectedCommands) {
  console.log("  Detected providers:");
  console.log(
    `  Claude: ${detectedCommands.claude_command || "unavailable (not detected)"}`
  );
  console.log(
    `  Codex: ${detectedCommands.codex_command || "unavailable (not detected)"}`
  );
  console.log(
    `  Grok: ${detectedCommands.grok_command || "unavailable (not detected)"}`
  );
  console.log(
    `  Antigravity: ${detectedCommands.agy_command || "unavailable (not detected)"}`
  );
  console.log(
    `  OpenCode: ${detectedCommands.opencode_command || "unavailable (not detected)"}`
  );
}

function hasDetectedProvider(detectedCommands) {
  return Boolean(
    detectedCommands.claude_command ||
      detectedCommands.codex_command ||
      detectedCommands.grok_command ||
      detectedCommands.agy_command ||
      detectedCommands.opencode_command
  );
}

function parseSetupProviderFallbackDirectories(env = process.env) {
  if (!Object.prototype.hasOwnProperty.call(env, "OYSTERUN_SETUP_PROVIDER_FALLBACK_DIRS")) {
    return undefined;
  }
  if (env.NODE_ENV !== "test") {
    throw new Error(
      "OYSTERUN_SETUP_PROVIDER_FALLBACK_DIRS is only supported under NODE_ENV=test"
    );
  }
  const configured = String(env.OYSTERUN_SETUP_PROVIDER_FALLBACK_DIRS || "").trim();
  if (!configured) return [];
  return configured.split(":").map((directory) => ({
    directory,
    source: "test_env",
  }));
}

function resolveSetupProviderState(config, options = {}) {
  const env = options.env || process.env;
  const fallbackDirectories = parseSetupProviderFallbackDirectories(env);
  const providerOptions = { env };
  if (fallbackDirectories !== undefined) {
    providerOptions.fallbackDirectories = fallbackDirectories;
  }
  const resolutions = resolveProviderCommands(config, providerOptions);
  return {
    detectedCommands: providerCommandValues(resolutions),
    configUpdates: buildProviderCommandConfigUpdates(config, resolutions),
  };
}

function printNoProviderWarning() {
  console.log("\n  No agent provider was detected.");
  console.log("  Oysterun Host can still be installed, but new AI sessions need at least one installed tool:");
  console.log("  Claude Code, Codex, Grok, Antigravity (agy), or OpenCode.");
  console.log("  Oysterun uses its own private Node.js runtime and does not put node/npm on your terminal PATH.");
  console.log("  Install your own Node.js/npm first if installing npm-based CLIs (Codex or Grok), or use");
  console.log("  standalone installers (Claude Code, Antigravity agy, OpenCode) as the same OS user.");
  console.log("  If you installed as root on Linux, run those installs as the `oysterun` user, not `root`.");
}

async function confirmProviderPreflight(detectedCommands) {
  if (hasDetectedProvider(detectedCommands)) return true;
  if (isInteractiveSetup()) {
    printNoProviderWarning();
  } else {
    console.warn(
      "No agent provider was detected. Host setup will continue; install and sign in to Claude Code, Codex, Grok, Antigravity (agy), or OpenCode as the same OS user (note: Oysterun keeps its Node.js runtime private and does not add node/npm to your terminal PATH)."
    );
  }
  return true;
}

// CLI args are parsed by ./setup-cli-args.mjs (P337).

function prompt(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve, reject) => {
    let answered = false;
    rl.on("close", () => {
      if (!answered) reject(new Error("Setup input ended before completion; rerun the same command from a terminal"));
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(answer.trim());
    });
  });
}

function formatSetupQuestion(question) {
  const normalized = String(question || "").trim();
  if (normalized.startsWith("?")) return normalized;
  return `? ${normalized}`;
}

function printSetupStep(stepNumber, title) {
  if (!isInteractiveSetup()) return;
  console.log(`\n[${stepNumber}/${activeSetupTotalSteps}] ${title}`);
}

async function promptWithDefault(question, defaultValue) {
  const suffix = defaultValue ? ` [${defaultValue}]` : "";
  const answer = await prompt(`${formatSetupQuestion(question)}${suffix}: `);
  return answer || defaultValue || "";
}

async function promptDefaultBrowseRootForSetup(opts, config) {
  const existingBrowseRoot =
    typeof config.default_browse_path === "string" &&
    config.default_browse_path.trim()
      ? config.default_browse_path.trim()
      : "";

  if (opts.defaultBrowseRoot !== undefined) {
    return resolveDirectoryPath(opts.defaultBrowseRoot, "Default Browse Root");
  }
  if (opts.releaseSetup && opts.retainedSetupConfig?.default_browse_path) {
    return resolveDirectoryPath(existingBrowseRoot, "Default Browse Root");
  }
  if (!isInteractiveSetup()) {
    return undefined;
  }

  const displayedDefault = existingBrowseRoot || resolveDefaultBrowsePath();
  console.log(
    "  Explorer starts here. Choose a root where you can find project folders for agent sessions."
  );
  const answer = await prompt(`Default Browse Root [${displayedDefault}]: `);
  const requestedBrowseRoot = answer.trim();
  if (!requestedBrowseRoot) {
    return existingBrowseRoot
      ? resolveDirectoryPath(existingBrowseRoot, "Default Browse Root")
      : undefined;
  }
  return resolveDirectoryPath(requestedBrowseRoot, "Default Browse Root");
}

function withOptionalDefaultBrowseRoot(updates, defaultBrowseRoot) {
  if (defaultBrowseRoot === undefined) return updates;
  return {
    ...updates,
    default_browse_path: defaultBrowseRoot,
  };
}

async function promptRequiredPassword(question) {
  while (true) {
    const answer = await promptHidden(`${formatSetupQuestion(question)}: `);
    if (answer.trim()) {
      return answer;
    }
    console.log(`  ${question} is required.`);
  }
}

async function promptYesNoDefaultYes(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return true;
  const answer = (await prompt(`${formatSetupQuestion(question)} (Y/n) `)).trim().toLowerCase();
  return !(answer === "n" || answer === "no");
}

async function promptYesNoDefaultNo(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const answer = (await prompt(`${formatSetupQuestion(question)} (y/N) `)).trim().toLowerCase();
  return answer === "y" || answer === "yes";
}

function isInteractiveSetup() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export async function promptDailyTelemetryConsentForSetup(
  config = {},
  opts = {},
  { stepNumber = 5 } = {}
) {
  if (
    typeof config.daily_telemetry_enabled === "boolean" &&
    typeof config.daily_telemetry_consent_recorded_at === "string" &&
    config.daily_telemetry_consent_recorded_at.trim()
  ) {
    return {};
  }
  if (typeof opts.setupTelemetryConsent === "boolean") {
    return {
      daily_telemetry_enabled: opts.setupTelemetryConsent,
      daily_telemetry_consent_recorded_at: new Date().toISOString(),
    };
  }
  // Legacy enabled config without a recorded consent timestamp stays enabled as-is;
  // never fabricate a retroactive timestamp during upgrades or setup reruns.
  if (config.daily_telemetry_enabled === true && !config.daily_telemetry_consent_recorded_at) {
    return {};
  }
  if (!isInteractiveSetup()) return {};
  printSetupStep(stepNumber, "Help improve Oysterun?");
  console.log(
    "  Oysterun can send a small daily telemetry report directly to Oysterun Cloud (no third-party analytics) to help improve reliability and understand which features are used."
  );
  console.log("  Sent once per completed local day (up to 30 completed days offline catchup):");
  console.log("  - Random local telemetry ID (not linked to your account, email, or Host identity)");
  console.log("  - Oysterun version, operating system, CPU architecture, and Node major version");
  console.log("  - Daily active flag and aggregated feature usage counts");
  console.log("  Never sent:");
  console.log("  - Chats or prompts");
  console.log("  - Files or file paths");
  console.log("  - Terminal output");
  console.log("  - Project names");
  console.log("  - Credentials or secrets");
  console.log(
    "  You can change your mind any time in Host Preferences; disabling clears unsent local counts."
  );
  console.log(
    "  You can review exactly what is sent in our open-source code and disable telemetry at any time."
  );
  const enabled = await promptYesNoDefaultYes("Enable daily telemetry?");
  return {
    daily_telemetry_enabled: enabled,
    daily_telemetry_consent_recorded_at: new Date().toISOString(),
  };
}

async function maybeShowPhoneAppDownloadStep({ alreadyRegistered = false } = {}) {
  if (alreadyRegistered) return { optedIn: true };
  if (!process.stdin.isTTY || !process.stdout.isTTY) return { optedIn: false };
  printSetupStep(6, "Phone app");
  console.log("  You need the Oysterun phone app (iOS or Android) to pair and scan QR codes.");
  const showDownload = await promptYesNoDefaultNo(
    "Show phone app download link and QR code?"
  );
  if (!showDownload) return { optedIn: false };

  console.log("\n  Download the Oysterun phone app first:");
  console.log(`  ${OYSTERUN_PHONE_APP_DOWNLOAD_URL}`);
  console.log("\n  App download QR:\n");
  writeTerminalQr(OYSTERUN_PHONE_APP_DOWNLOAD_URL, {
    reservedRows: 3,
    fallbackAction: `open ${OYSTERUN_PHONE_APP_DOWNLOAD_URL}`,
  });
  await prompt("? Press Enter after installing the phone app to continue...");
  return { optedIn: true };
}

async function promptHidden(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return prompt(question).then((answer) => answer.trim());
  }
  return new Promise((resolve) => {
    let answer = "";
    const stdin = process.stdin;
    const stdout = process.stdout;
    const wasRaw = stdin.isRaw === true;
    const cleanup = () => {
      stdin.off("data", onData);
      if (!wasRaw) stdin.setRawMode(false);
      stdin.pause();
    };
    const finish = () => {
      cleanup();
      stdout.write("\n");
      resolve(answer);
    };
    const onData = (chunk) => {
      for (const char of chunk.toString("utf-8")) {
        if (char === "\u0003") {
          cleanup();
          stdout.write("\n");
          process.exit(130);
        }
        if (char === "\r" || char === "\n") {
          finish();
          return;
        }
        if (char === "\u007f" || char === "\b") {
          if (answer.length > 0) {
            answer = answer.slice(0, -1);
            stdout.write("\b \b");
          }
          continue;
        }
        if (char < " ") continue;
        answer += char;
        stdout.write("*");
      }
    };
    stdout.write(question);
    stdin.resume();
    stdin.setRawMode(true);
    stdin.on("data", onData);
  });
}

function runReleaseService(command, args = [], opts = {}, options = {}) {
  const serviceStack = inferReleaseServiceStack(opts);
  const serviceEnv = { ...process.env };
  // Setup has consumed the root handoff. Native service children must not
  // retain descriptor pointers whose numbers now belong to their own runtime.
  delete serviceEnv.OYSTERUN_SETUP_INPUT_FD;
  delete serviceEnv.OYSTERUN_SETUP_INPUT_NEXT_FD;
  const execOptions = {
    cwd: repoRoot,
    env: {
      ...serviceEnv,
      OYSTERUN_RELEASE_STACK: serviceStack,
    },
  };
  if (!options.quiet) {
    execFileSync(releaseServiceScript, [command, ...args], {
      ...execOptions,
      stdio: "inherit",
    });
    return "";
  }
  try {
    const stdout = execFileSync(releaseServiceScript, [command, ...args], {
      ...execOptions,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return stdout || "";
  } catch (err) {
    const stdout = err.stdout ? String(err.stdout).trim() : "";
    const stderr = err.stderr ? String(err.stderr).trim() : "";
    if (stdout || stderr) {
      console.error("  Host service diagnostic output:");
      if (stdout) console.error(stdout);
      if (stderr) console.error(stderr);
    }
    throw err;
  }
}

function inferReleaseServiceStack(opts = {}) {
  if (opts.serviceStack) return opts.serviceStack;
  if (process.env.OYSTERUN_RELEASE_STACK) return process.env.OYSTERUN_RELEASE_STACK;
  if (process.env.OYSTERUN_STACK) return process.env.OYSTERUN_STACK;

  const configDir = resolve(getConfigDir());
  if (
    basename(configDir) === "host" &&
    basename(dirname(dirname(configDir))) === ".oysterun-stacks"
  ) {
    return basename(dirname(configDir));
  }
  if (basename(configDir) === ".oysterun") {
    return "production";
  }
  return "production";
}

function parseReleaseServiceStatusOutput(output) {
  const status = {};
  for (const line of String(output || "").split(/\r?\n/)) {
    const match = line.match(/^([a-z_]+)=(.*)$/);
    if (!match) continue;
    status[match[1]] = match[2].trim();
  }
  return status;
}

function getReleaseServiceStatus(opts = {}) {
  try {
    const output = runReleaseService("status", [], opts, { quiet: true });
    const status = parseReleaseServiceStatusOutput(output);
    const pid = status.pid && status.pid !== "-" ? status.pid : "";
    const running =
      status.loaded === "yes" || Boolean(pid) || status.health === "yes";
    return { available: true, running, status, error: null };
  } catch (err) {
    return {
      available: false,
      running: false,
      status: {},
      error: err?.message || String(err),
    };
  }
}

function getUrlPort(value) {
  try {
    const parsed = new URL(String(value || ""));
    if (parsed.port) return Number.parseInt(parsed.port, 10);
    if (parsed.protocol === "https:") return 443;
    if (parsed.protocol === "http:") return 80;
  } catch {
    return null;
  }
  return null;
}

function isPortOccupiedByManagedReleaseService(port, opts = {}) {
  const releaseStatus = getReleaseServiceStatus(opts);
  if (!releaseStatus.running) return false;
  return getUrlPort(releaseStatus.status.url) === port;
}

async function maybeOpenSetupBrowser(url) {
  if (!isInteractiveSetup() || process.platform !== "darwin" || !url) return;
  try {
    console.log(`  Opening ${url} in your browser...`);
    await execFileAsync("open", [url]);
    console.log("  Browser opened.");
  } catch (err) {
    console.log(`  Could not open the browser automatically: ${err.message}`);
    console.log(`  Open manually: ${url}`);
  }
}

// P494: Linux start-at-boot result after the quiet service install. Release
// onboarding prints the same line once, at its end, instead.
function printLinuxBootAutostart(opts) {
  if (opts.releaseSetup || inferReleaseServiceStack(opts) !== "production") return;
  const state = bootAutostartStatus();
  if (state) console.log(`  ${bootAutostartMessage(state).replace(/\n/g, "\n  ")}`);
}

async function maybeInstallOrStartReleaseService(
  opts,
  { hostUrl, openBrowserUrl = hostUrl, suppressReadyBanner = false }
) {
  if (!opts.installService && !opts.startService && !opts.noStartService) {
    return { handled: false, started: false, serviceAlreadyRunning: false };
  }

  const serviceStatus = getReleaseServiceStatus(opts);
  const serviceAlreadyRunning = serviceStatus.running === true;
  if (opts.deferServiceActivation) {
    console.log(
      "  Host service activation is delegated to the onboarding lifecycle coordinator."
    );
    return {
      handled: true,
      started: false,
      deferred: true,
      serviceAlreadyRunning,
    };
  }
  const serviceManagerLabel =
    process.platform === "darwin" ? "LaunchAgent" : "Host background service";
  const servicePrepareVerb = process.platform === "darwin" ? "Installing" : "Preparing";
  printSetupStep(activeSetupTotalSteps, serviceAlreadyRunning ? "Restart Host" : "Start Host");
  if (serviceAlreadyRunning && isInteractiveSetup()) {
    console.log("  An Oysterun Host service is already running.");
    console.log(
      "  Setup will use Oysterun's authenticated lifecycle coordinator to preserve Sessions and Loops while applying changes."
    );
  }
  const shouldStart = opts.noStartService
    ? false
    : true;

  console.log();
  if (shouldStart) {
    console.log(
      `  ${servicePrepareVerb} ${serviceManagerLabel} and ${serviceAlreadyRunning ? "restarting" : "starting"} Oysterun Host (${inferReleaseServiceStack(opts)})...`
    );
    if (serviceAlreadyRunning) {
      runReleaseService("restart", ["--restore-sessions"], opts, { quiet: true });
    } else {
      runReleaseService("install", [], opts, { quiet: true });
    }
    if (!suppressReadyBanner) {
      console.log(`\n  ✓ Oysterun Host is running at ${hostUrl}/app/sessions`);
      printLinuxBootAutostart(opts);
    }
    if (openBrowserUrl) {
      await maybeOpenSetupBrowser(`${openBrowserUrl}/app/sessions`);
    }
    return { handled: true, started: true, serviceAlreadyRunning };
  } else {
    console.log(
      `  ${servicePrepareVerb} ${serviceManagerLabel} without starting Oysterun Host (${inferReleaseServiceStack(opts)})...`
    );
    runReleaseService("install", ["--no-start"], opts, { quiet: true });
    console.log(
      process.platform === "darwin"
        ? "\n  Host service was installed but not started."
        : "\n  Host service was prepared but not started."
    );
    printLinuxBootAutostart(opts);
    console.log("  Start later with:");
    console.log("    oysterun");
    if (opts.explicitEnableCloud === true) {
      console.log("  After starting, pair your phone in /app/setup?step=phone or Host Preferences.");
    }
    return { handled: true, started: false, serviceAlreadyRunning };
  }
}

function requireNonEmptyPassword(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} required`);
  }
  return value;
}

async function promptConfirmedPassword({ firstPrompt, confirmPrompt }) {
  while (true) {
    const first = await promptRequiredPassword(firstPrompt);
    const second = await promptRequiredPassword(confirmPrompt);
    if (first === second) return first;
    console.log("  Passwords do not match. Please try again.");
  }
}

async function promptNewPassword(label) {
  return promptConfirmedPassword({
    firstPrompt: `Create ${label}`,
    confirmPrompt: `Confirm ${label}`,
  });
}

async function promptOptionalPasswordUpdate({
  label,
  hasExistingPasswordHash,
  currentPasswordHash,
}) {
  if (!hasExistingPasswordHash) {
    return hashDashboardPassword(await promptNewPassword(label));
  }
  if (!(await promptYesNoDefaultNo(`Change ${label}?`))) {
    return currentPasswordHash || null;
  }
  return hashDashboardPassword(await promptConfirmedPassword({
    firstPrompt: `New ${label}`,
    confirmPrompt: `Confirm new ${label}`,
  }));
}

function parsePortInput(rawValue) {
  return parseHostPort(String(rawValue ?? "").trim());
}

function isPortAvailable(port) {
  return new Promise((resolvePortAvailable) => {
    const server = createServer();
    server.once("error", () => {
      resolvePortAvailable(false);
    });
    server.once("listening", () => {
      server.close(() => resolvePortAvailable(true));
    });
    server.listen(port, "0.0.0.0");
  });
}

async function findAvailablePort(startPort) {
  for (let port = startPort; port <= Math.min(startPort + 50, 65535); port += 1) {
    if (await isPortAvailable(port)) return port;
  }
  return null;
}

async function promptHostPort({ defaultPort, optsPort, opts = {} }) {
  if (optsPort !== undefined) {
    const port = parsePortInput(optsPort);
    if (port === null) throw new Error(`Invalid port: ${optsPort}`);
    if (
      !(await isPortAvailable(port)) &&
      !isPortOccupiedByManagedReleaseService(port, opts)
    ) {
      throw new Error(`Port ${port} is already in use`);
    }
    return port;
  }

  while (true) {
    printSetupStep(2, "Host port");
    console.log("  Press Enter unless this port is already used.");
    const portInput = await promptWithDefault("Host port", String(defaultPort));
    const port = parsePortInput(portInput);
    if (port === null) {
      console.log(`  Invalid port: ${portInput}`);
      continue;
    }
    if (await isPortAvailable(port)) return port;
    if (isPortOccupiedByManagedReleaseService(port, opts)) {
      console.log(
        `  Port ${port} is used by the current Oysterun Host service and will be reused after restart.`
      );
      return port;
    }

    const fallback = await findAvailablePort(port + 1);
    if (fallback && isInteractiveSetup()) {
      console.log(`  Port ${port} is already in use.`);
      if (await promptYesNoDefaultYes(`Use ${fallback} instead?`)) {
        return fallback;
      }
    } else if (!isInteractiveSetup()) {
      throw new Error(`Port ${port} is already in use`);
    }

    console.log("  Choose another Host port.");
  }
}

function createDirectHostLoginQrPayload({ hostId, directHostUrl, customHostUrl = null }) {
  const bootstrap = createHostLoginBootstrapToken();
  const verbose = buildDirectHostLoginQrPayload({
    hostId,
    directHostUrl,
    bootstrapToken: bootstrap.token,
    expiresAt: bootstrap.expires_at,
  });
  return {
    verbose,
    compact: buildCompactDirectHostLoginQrPayload({
      hostId,
      directHostUrl,
      bootstrapToken: bootstrap.token,
      expiresAt: bootstrap.expires_at,
      customHostUrl,
    }),
  };
}

// P707: the terminal QR is the same compact payload as Host Preferences, so a
// newer App also gets this Host's ID (and its custom name when known); an older
// App reads only `u`, the permanent address.
function buildTerminalDirectHostLoginQrPayload(qrPayload) {
  return qrPayload.compact;
}

// P707: the custom name is known only to the running Host (its active route).
// A stopped Host gives none; the QR then carries the permanent address alone.
async function readRunningHostCustomAddress(config) {
  const port = Number(config.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  let health;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return null;
    health = await response.json();
  } catch {
    return null;
  }
  if (health?.device_id && health.device_id !== config.device_id) return null;
  const address = typeof health?.host_address === "string" ? health.host_address : "";
  if (!address.startsWith("https://")) return null;
  const origin = new URL(address).origin;
  return origin === new URL(config.managed_endpoint).origin ? null : origin;
}

function printManagedHostLoginQr({ hostId, managedEndpoint, customHostUrl = null }) {
  const qrPayload = createDirectHostLoginQrPayload({
    hostId,
    directHostUrl: managedEndpoint,
    customHostUrl,
  });
  console.log("\n  Managed Host login QR:\n");
  writeTerminalQr(
    encodeQrWirePayload(buildTerminalDirectHostLoginQrPayload(qrPayload)),
    {
      reservedRows: 6,
      fallbackAction: "open Host Preferences in your browser",
    }
  );
  console.log(`\n  Host ID: ${hostId}`);
  console.log(`  Managed Endpoint: ${managedEndpoint}`);
  if (qrPayload.compact.n) console.log(`  Custom name: ${qrPayload.compact.n}`);
  console.log(`  QR expires at: ${qrPayload.verbose.expires_at}`);
  return qrPayload;
}

async function allocateManagedEndpoint({
  backendUrl,
  backendStage,
  deviceToken,
}) {
  try {
    const outcome = await fetchSetupCloud(
      buildCloudApiUrl(
        backendUrl,
        "/api/connectivity/host/route",
        backendStage
      ),
      {
        method: "POST",
        headers: { Authorization: `Bearer ${deviceToken}` },
      },
      "Managed Endpoint allocation"
    );
    const response = outcome.response;
    if (!response) {
      return {
        route: null,
        error: outcome.error,
      };
    }
    if (!response.ok) {
      return {
        route: null,
        error:
          `Managed Endpoint allocation failed (${response.status}): ` +
          (await response.text()),
      };
    }
    const route = await response.json();
    const managedEndpoint = normalizePublicBaseUrlInput(
      route?.managed_endpoint
    );
    if (!managedEndpoint || !managedEndpoint.startsWith("https://")) {
      throw new Error(
        "Managed Endpoint allocation response is missing a valid HTTPS endpoint"
      );
    }
    return {
      route: {
        ...route,
        managed_endpoint: managedEndpoint,
      },
      error: null,
    };
  } catch (error) {
    return {
      route: null,
      error: `Managed Endpoint allocation is pending: ${error.message}`,
    };
  }
}

// Internal loopback address for local health probes and service start checks;
// never a user-facing Host address.
function managedSetupLocalHostUrl(port) {
  return `http://localhost:${port}`;
}

function printManagedTunnelPending({ error }) {
  console.warn(`\n  ${error}`);
  console.warn("  The Host service runs locally, but its Managed Tunnel URL is not reachable yet.");
  console.warn("  Inspect tunnel diagnostics with `oysterun service:logs`.");
  console.warn(
    `  Host log: ${join(getConfigDir(), "logs", "oysterun-host.log")}`
  );
  console.warn(
    "  Run `oysterun setup` later or open Host Preferences to finish enabling Remote Access."
  );
}

async function readManagedConnectorFailure(localHostUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const healthUrl = new URL("/health", `${localHostUrl}/`).toString();
    const response = await fetch(healthUrl, {
      method: "GET",
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const lastError = payload?.tunnel?.status?.last_error;
    return typeof lastError === "string" && lastError.trim()
      ? lastError.trim().slice(0, 512)
      : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function managedSetupPort(opts, config, defaultConfig) {
  const requestedPort =
    opts.port ??
    (Number.isInteger(config.port) ? config.port : null) ??
    parsePortInput(getConfigValue("port", "OYSTERUN_PORT")) ??
    defaultConfig.port;
  const port = parsePortInput(requestedPort);
  if (!port) {
    throw new Error(`Invalid port: ${requestedPort}`);
  }
  if (
    !(await isPortAvailable(port)) &&
    !isPortOccupiedByManagedReleaseService(port, opts)
  ) {
    throw new Error(
      `Local Host port ${port} is already in use; use --port to select another local listener port`
    );
  }
  // P744: another Oysterun Host on this machine keeps its websites on this port.
  assertSetupHostPortFree({ port, configDir: getConfigDir() });
  return port;
}

// P744: the websites-only port, chosen with the Host port and kept in the config (site-port.mjs).
async function managedSetupSitePort(port, config) {
  return chooseSetupSitePort({ port, currentSitePort: config.site_port, configDir: getConfigDir() });
}

async function managedSetupPasswordHash(opts, config) {
  const currentPasswordHash =
    typeof config.dashboard_password_hash === "string" &&
    config.dashboard_password_hash.trim()
      ? config.dashboard_password_hash
      : null;
  const requestedPassword =
    opts.hostPassword !== undefined
      ? opts.hostPassword
      : opts.dashboardPassword !== undefined
        ? opts.dashboardPassword
        : null;

  if (requestedPassword !== null) {
    return hashDashboardPassword(
      requireNonEmptyPassword(requestedPassword, "Host password")
    );
  }
  if (opts.releaseSetup && opts.retainedSetupConfig?.dashboard_password_hash) return currentPasswordHash;
  if (opts.nonInteractive) {
    if (currentPasswordHash) return currentPasswordHash;
    throw new Error(
      "Host password required for non-interactive setup; use --host-password or --setup-input-file"
    );
  }
  return promptOptionalPasswordUpdate({
    label: "Host password",
    hasExistingPasswordHash: Boolean(currentPasswordHash),
    currentPasswordHash,
  });
}

function positiveIntegerEnv(name, fallback) {
  const value = Number.parseInt(String(process.env[name] || ""), 10);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function setupCloudRetryDelays() {
  const configured = String(
    process.env.OYSTERUN_SETUP_CLOUD_RETRY_DELAYS_MS || ""
  ).trim();
  if (!configured) return [0, 500, 1_500];
  const delays = configured.split(",").map((value) => {
    const delay = Number.parseInt(value.trim(), 10);
    if (!Number.isInteger(delay) || delay < 0) {
      throw new Error(
        "OYSTERUN_SETUP_CLOUD_RETRY_DELAYS_MS must contain non-negative integers"
      );
    }
    return delay;
  });
  if (delays.length === 0) {
    throw new Error("Managed setup Cloud retry schedule cannot be empty");
  }
  return delays;
}

function waitForDelay(milliseconds) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, milliseconds);
  });
}

function shouldRetrySetupCloudStatus(status) {
  return [408, 425, 429].includes(status) || status >= 500;
}

async function fetchSetupCloud(url, options, operation) {
  const requestTimeoutMs = positiveIntegerEnv(
    "OYSTERUN_SETUP_CLOUD_REQUEST_TIMEOUT_MS",
    8_000
  );
  const retryDelays = setupCloudRetryDelays();
  let lastError = null;

  for (let attempt = 0; attempt < retryDelays.length; attempt += 1) {
    if (retryDelays[attempt] > 0) {
      await waitForDelay(retryDelays[attempt]);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      if (
        response.ok ||
        !shouldRetrySetupCloudStatus(response.status) ||
        attempt === retryDelays.length - 1
      ) {
        return { response, error: null };
      }
      lastError = `${operation} failed (${response.status})`;
      await response.arrayBuffer();
    } catch (error) {
      lastError =
        error?.name === "AbortError"
          ? `${operation} timed out after ${requestTimeoutMs}ms`
          : `${operation} failed: ${error.message}`;
      if (attempt === retryDelays.length - 1) {
        return { response: null, error: lastError };
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    response: null,
    error: lastError || `${operation} failed`,
  };
}

function isManagedRegistrationDenied(response) {
  return response?.status === 401 || response?.status === 403;
}

async function waitForManagedRouteHealth({
  backendUrl,
  backendStage,
  deviceToken,
  expectedManagedEndpoint,
}) {
  const timeoutMs = positiveIntegerEnv(
    "OYSTERUN_SETUP_ROUTE_HEALTH_TIMEOUT_MS",
    45_000
  );
  const pollMs = positiveIntegerEnv(
    "OYSTERUN_SETUP_ROUTE_HEALTH_POLL_MS",
    1_000
  );
  const deadline = Date.now() + timeoutMs;
  let lastError = "Managed Endpoint route has not reported healthy";

  while (Date.now() < deadline) {
    const requestTimeoutMs = Math.min(5_000, Math.max(1, deadline - Date.now()));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const response = await fetch(
        buildCloudApiUrl(
          backendUrl,
          "/api/connectivity/host/route",
          backendStage
        ),
        {
          method: "GET",
          headers: { Authorization: `Bearer ${deviceToken}` },
          signal: controller.signal,
        }
      );
      if (response.ok) {
        const route = await response.json();
        const managedEndpoint = normalizePublicBaseUrlInput(
          route?.managed_endpoint
        );
        if (
          route?.healthy === true &&
          route?.status === "healthy" &&
          managedEndpoint === expectedManagedEndpoint
        ) {
          return { healthy: true, route, error: null };
        }
        lastError =
          route?.status === "healthy"
            ? "Managed Endpoint health response did not match the allocated route"
            : `Managed Endpoint route status is ${route?.status || "unknown"}`;
      } else {
        lastError = `Managed Endpoint health check failed (${response.status})`;
        if ([400, 401, 403, 404].includes(response.status)) {
          return { healthy: false, route: null, error: lastError };
        }
      }
    } catch (error) {
      lastError =
        error?.name === "AbortError"
          ? "Managed Endpoint health check timed out"
          : `Managed Endpoint health check failed: ${error.message}`;
    } finally {
      clearTimeout(timer);
    }
    if (Date.now() < deadline) {
      await waitForDelay(Math.min(pollMs, deadline - Date.now()));
    }
  }

  return { healthy: false, route: null, error: lastError };
}

async function startAndVerifyManagedHost({
  opts,
  backendUrl,
  backendStage,
  deviceToken,
  localHostUrl,
  managedEndpoint,
}) {
  const serviceResult = await maybeInstallOrStartReleaseService(opts, {
    hostUrl: localHostUrl,
    openBrowserUrl: null,
  });
  if (!serviceResult.started) {
    console.log(
      `\n  Managed Endpoint allocated. Start Oysterun to activate Remote Access.`
    );
    console.log(`  Managed Endpoint: ${managedEndpoint}/app/sessions`);
    return {
      serviceResult,
      routeHealth: {
        healthy: false,
        route: null,
        error: "Host service was not started",
      },
    };
  }

  console.log("  Waiting for Managed Tunnel and Remote Endpoint...");
  const routeHealth = await waitForManagedRouteHealth({
    backendUrl,
    backendStage,
    deviceToken,
    expectedManagedEndpoint: managedEndpoint,
  });
  if (routeHealth.healthy) {
    writeConfig({
      managed_tunnel_enabled: true,
      managed_tunnel_status: "ready",
    });
    console.log(`\n  ✓ Managed Tunnel is ready`);
    console.log(`  Managed Endpoint: ${managedEndpoint}`);
    await maybeOpenSetupBrowser(`${managedEndpoint}/app/sessions`);
  } else {
    writeConfig({
      managed_tunnel_enabled: true,
      managed_tunnel_status: "pending",
    });
    const connectorFailure =
      await readManagedConnectorFailure(localHostUrl);
    printManagedTunnelPending({
      error:
        `${routeHealth.error}.` +
        (connectorFailure
          ? ` Connector reason: ${connectorFailure}.`
          : "") +
        " The Connector will continue retrying while " +
        "the Host service is running.",
    });
  }
  return { serviceResult, routeHealth };
}

async function configureCloudMode(
  opts,
  config,
  backendUrl,
  backendStage,
  providerState
) {
  const { detectedCommands, configUpdates: providerCommandUpdates } =
    providerState;
  const directSetupDefaults = getDirectSetupDefaults();
  const defaultConfig = getDefaultConfig();

  if (isInteractiveSetup()) {
    console.log("\n  Oysterun Host runs on this Mac or Linux computer.");
    console.log(
      "  Oysterun Managed Tunnel connects your browser and iPhone without public IP or Port setup."
    );
  }
  printSetupStep(1, "Host name");
  const displayNameDefault = config.display_name || directSetupDefaults.display_name;
  const displayName = (
    opts.displayName !== undefined
      ? opts.displayName
      : opts.nonInteractive || (opts.releaseSetup && opts.retainedSetupConfig?.display_name)
        ? displayNameDefault
        : await promptWithDefault("Name this Host", displayNameDefault)
  ).trim() || null;
  const port = await managedSetupPort(opts, config, defaultConfig);
  const sitePort = await managedSetupSitePort(port, config);
  printSetupStep(2, "Project folders");
  const defaultBrowseRoot = await promptDefaultBrowseRootForSetup(opts, config);
  printSetupStep(3, "Host password");
  const dashboardPasswordHash = await managedSetupPasswordHash(opts, config);
  const dashboardUser = config.dashboard_user || "admin";
  const localHostUrl = managedSetupLocalHostUrl(port);

  printSetupStep(4, "Managed connectivity");
  const managedIdentity = managedIdentitySource(config);
  requireCoherentManagedIdentity(managedIdentity);
  const taskBinding = taskEnvironmentRegistrationBinding();
  const taskLifecycleUpdate = buildTaskEnrollmentConfigUpdates(taskBinding);
  if (taskLifecycleUpdate.environment_lifecycle === "disposable_task") {
    // Persist disposable_task and task_enrollment locally before any registration attempt,
    // reuse, or failure so deferred registration and telemetry keep the exact task binding.
    config = writeConfig(taskLifecycleUpdate);
  }
  let data = reusableRegistration(managedIdentity);
  if (data) {
    console.log(`  Reusing existing Host identity: ${data.device_id}`);
  } else {
    console.log(`  Registering with backend at ${backendUrl}...`);
    const registrationRequest = ensureCloudRegistrationRequest();
    const registrationOutcome = await fetchSetupCloud(
      buildCloudApiUrl(backendUrl, "/api/device/register", backendStage),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device_type: "macmini",
          display_name: displayName,
          app_version: "0.1.0",
          local_service_port: port,
          capabilities: HOST_ADVERTISED_CAPABILITIES,
          ...taskBinding,
          ...registrationRequest,
        }),
      },
      "Cloud registration"
    );
    const response = registrationOutcome.response;
    if (!response || !response.ok) {
      const registrationError = response
        ? `Cloud registration failed (${response.status}): ${await response.text()}`
        : registrationOutcome.error;
      const registrationDenied = isManagedRegistrationDenied(response);
      if (registrationDenied) {
        writeCloudIdentity({ cloud_registration_state: "denied" });
      }
      const telemetryUpdates = await promptDailyTelemetryConsentForSetup(config, opts);
      writeConfig(
        withOptionalDefaultBrowseRoot(
          {
            tunnel_provider: "none",
            managed_tunnel_enabled: false,
            managed_tunnel_status: registrationDenied ? "denied" : "pending",
            managed_endpoint: null,
            port,
            display_name: displayName,
            dashboard_user: dashboardUser,
            dashboard_password_hash: dashboardPasswordHash,
            ...providerCommandUpdates,
            ...taskLifecycleUpdate,
            ...telemetryUpdates,
          },
          defaultBrowseRoot
        )
      );
      printManagedTunnelPending({
        error: registrationError,
      });
      await maybeInstallOrStartReleaseService(opts, {
        hostUrl: localHostUrl,
      });
      throw new Error(
        `${registrationError}. Oysterun preserved the resumable local Host state; run the same install command again after connectivity is restored.`
      );
    }
    data = await response.json();
    if (!data.device_id || !data.device_token) {
      throw new Error(
        "Cloud registration response missing device_id/device_token"
      );
    }
  }

  const existingManagedEndpoint = normalizePublicBaseUrlInput(
    config.managed_endpoint
  );
  let allocation;
  if (
    existingManagedEndpoint &&
    existingManagedEndpoint.startsWith("https://")
  ) {
    allocation = {
      route: { managed_endpoint: existingManagedEndpoint },
      error: null,
    };
  } else {
    console.log("  Allocating Oysterun Managed Endpoint...");
    allocation = await allocateManagedEndpoint({
      backendUrl,
      backendStage,
      deviceToken: data.device_token,
    });
  }
  const telemetryUpdates = await promptDailyTelemetryConsentForSetup(config, opts);
  const managedTunnelAllocated = Boolean(allocation.route);

  const selfHostedUpdates =
    opts.selfHostedUrl !== undefined || opts.selfHostedSitesUrl !== undefined
      ? (() => {
          const prevSh = readSelfHostedConfig(config);
          const validated = validateSelfHostedConfig({
            self_hosted_url:
              opts.selfHostedUrl !== undefined ? opts.selfHostedUrl : prevSh.dashboard_url,
            self_hosted_sites_url:
              opts.selfHostedSitesUrl !== undefined ? opts.selfHostedSitesUrl : prevSh.sites_url,
            self_hosted_enabled: Boolean(
              opts.selfHostedUrl !== undefined ? opts.selfHostedUrl : prevSh.dashboard_url
            ),
            self_hosted_agent_url_preference: prevSh.agent_url_preference,
            self_hosted_qr_target_preference: prevSh.qr_target_preference,
          });
          return {
            ...validated,
            self_hosted_dashboard_url: validated.self_hosted_enabled ? validated.self_hosted_url : null,
          };
        })()
      : {};

  writeConfig(
    withOptionalDefaultBrowseRoot(
      {
        device_id: data.device_id,
        onboarding_token: data.onboarding_token,
        onboarding_url: data.onboarding_url,
        device_signing_public_key: data.device_signing_public_key || null,
        device_signing_kid: data.device_signing_kid || null,
        cloud_public_key: data.device_signing_public_key || null,
        cloud_registration_state: "registered",
        registration_request_id: null,
        registration_request_credential: null,
        device_token: data.device_token,
        backend_url: backendUrl,
        tunnel_provider: managedTunnelAllocated ? "frp" : "none",
        managed_tunnel_enabled: managedTunnelAllocated,
        managed_tunnel_status: "pending",
        managed_endpoint:
          allocation.route?.managed_endpoint || null,
        frp_server_addr: null,
        frp_server_port: null,
        frp_token: null,
        frp_subdomain: null,
        frp_subdomain_host: null,
        ngrok_domain: null,
        port,
        ...(sitePort !== null ? { site_port: sitePort } : {}),
        display_name: displayName,
        dashboard_user: dashboardUser,
        dashboard_password_hash: dashboardPasswordHash,
        registered_at: managedIdentity.registered_at || new Date().toISOString(),
        ...providerCommandUpdates,
        ...taskLifecycleUpdate,
        ...telemetryUpdates,
        ...selfHostedUpdates,
      },
      defaultBrowseRoot
    )
  );

  console.log(`\n  ✓ Cloud registration complete`);
  console.log(`  Device ID: ${data.device_id}`);
  console.log(`  Cloud stage: ${backendStage}`);
  console.log(`  Default Browse Root: ${defaultBrowseRoot || config.default_browse_path || resolveDefaultBrowsePath()}`);
  console.log(
    `  Oysterun Managed Endpoint: ${
      allocation.route?.managed_endpoint || "(pending)"
    }`
  );
  if (data.onboarding_url) {
    console.log("  Secure onboarding link: created (not printed in terminal logs)");
  }
  printDetectedProviderStatus(detectedCommands);

  console.log(`\n  Config saved to ${getConfigPath()}`);
  console.log(`  Cloud identity saved to ${getCloudIdentityPath()}`);
  if (!allocation.route) {
    printManagedTunnelPending({
      error: allocation.error,
    });
    await maybeInstallOrStartReleaseService(opts, {
      hostUrl: localHostUrl,
    });
    throw new Error(
      `${allocation.error || "Managed Endpoint allocation is pending"}. Oysterun preserved the registered Host identity; run the same install command again to resume.`
    );
  }

  const phoneStep = await maybeShowPhoneAppDownloadStep({
    alreadyRegistered: Boolean(config.device_id || config.host_id),
  });
  const activation = await startAndVerifyManagedHost({
    opts,
    backendUrl,
    backendStage,
    deviceToken: data.device_token,
    localHostUrl,
    managedEndpoint: allocation.route.managed_endpoint,
  });
  if (activation.serviceResult.deferred) return;
  if (!activation.routeHealth.healthy) {
    throw new Error(
      `${activation.routeHealth.error || "Managed Endpoint is not ready"}. The Host identity and endpoint were preserved; run the same install command again to resume.`
    );
  }

  if (phoneStep?.optedIn === true) {
    console.log("  Generate a pairing QR anytime with `oysterun show-qr` or in Host Preferences.");
  } else {
    console.log("  Skipped phone QR output. Generate a QR anytime with `oysterun show-qr` or in Host Preferences.");
  }
  if (opts.testSelfHosted && selfHostedUpdates.self_hosted_url) {
    await runCliSelfHosted(["test"], { port, configDir: getConfigDir() });
  }
  console.log("  Browser, iOS, and Android use the same Managed Endpoint.");
  console.log("  Use --reset only when you intend to replace this Host identity.\n");
}

function isSshOrHeadlessSetupEnv() {
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT) return true;
  return process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
}

export async function waitForLocalHostReadyAfterSetup({
  port,
  expectedLocalHostId = null,
  expectedDeviceId = null,
  timeoutMs = 15_000,
  pollIntervalMs = 250,
  serviceStarted = true,
  probeFn = probeLocalHostHealth,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  nowFn = () => Date.now(),
} = {}) {
  const deadline = nowFn() + Math.max(0, Number(timeoutMs) || 0);
  let lastProbe = { state: "stopped", error: "Host readiness check did not run." };
  while (true) {
    lastProbe = await probeFn(port, globalThis.fetch, {
      expectedLocalHostId,
      expectedDeviceId,
    });
    if (lastProbe.state === "ready") {
      return { ready: true, probe: lastProbe };
    }
    if (
      lastProbe.state === "identity_mismatch" ||
      lastProbe.state === "identity_missing" ||
      lastProbe.state === "port_conflict"
    ) {
      return { ready: false, probe: lastProbe };
    }
    // P851 A010 (1A): Keep polling while state === "restarting" (HTTP 202) or
    // "not_ready" until lifecycle completes and final process is ready!
    if (!serviceStarted && lastProbe.state !== "restarting" && lastProbe.state !== "not_ready") {
      return { ready: false, probe: lastProbe };
    }
    if (nowFn() >= deadline) {
      return { ready: false, probe: lastProbe };
    }
    await sleepFn(pollIntervalMs);
  }
}

export async function finalizeLocalFirstSetupPostService({
  opts = {},
  serviceResult = { handled: false, started: false, deferred: false },
  port,
  localHostUrl,
  expectedLocalHostId = null,
  expectedDeviceId = null,
  isInteractive = true,
  hasTty = true,
  print = (line) => console.log(line),
  waitReadyFn = waitForLocalHostReadyAfterSetup,
  promptYesNoFn = promptYesNoDefaultNo,
  runBindFn = runCliAccountBind,
  configDir = getConfigDir(),
} = {}) {
  if (serviceResult?.deferred) {
    return { readyPrinted: false, promptedPhonePairing: false, deferred: true };
  }

  const startExplicitlySkipped =
    opts.noStartService === true || (serviceResult?.handled === true && serviceResult?.started === false);

  if (startExplicitlySkipped) {
    // P851 A010: --no-start-service MUST NOT claim running/ready, ask phone pairing, or emit QR.
    if (!serviceResult?.handled) {
      print("\n  Configuration saved. Oysterun Host was not started (--no-start-service).");
      print("  Start later with `oysterun start`, or start and pair your phone with `oysterun bind`.\n");
    }
    return { readyPrinted: false, promptedPhonePairing: false, startSkipped: true };
  }

  const readyCheck = await waitReadyFn({
    port,
    expectedLocalHostId,
    expectedDeviceId,
    timeoutMs: serviceResult?.started ? 15_000 : 2_000,
    serviceStarted: Boolean(serviceResult?.started),
  });

  if (!readyCheck.ready) {
    print(
      "\n  Configuration saved, but the local Oysterun Host is not ready yet. Start the Host with `oysterun start` and run `oysterun bind` anytime to pair your phone.\n"
    );
    return { readyPrinted: false, promptedPhonePairing: false, hostReady: false, probe: readyCheck.probe };
  }

  printLocalOnlyReadySummary({ port, localHostUrl, print });
  if (serviceResult?.handled && serviceResult?.started) {
    printLinuxBootAutostart(opts);
  }

  // Unattended / --setup-input-file / --local-only stops cleanly at Local only with ZERO QR codes.
  if (
    opts.nonInteractive ||
    opts.setupInputFile ||
    opts.localOnly ||
    !isInteractive ||
    !hasTty
  ) {
    return { readyPrinted: true, promptedPhonePairing: false, hostReady: true };
  }

  print("\n  Optional — Enable remote access on your phone");
  const pairPhoneNow = await promptYesNoFn("Enable remote access on your phone now?");
  if (!pairPhoneNow) {
    print(
      "  Skipped phone pairing (Local only). You can enable Remote Access anytime with `oysterun bind` or in Host Preferences.\n"
    );
    return { readyPrinted: true, promptedPhonePairing: true, paired: false, hostReady: true };
  }
  const bindResult = await runBindFn({
    port,
    configDir,
    promptYesNoDefaultYes,
    autoStartStoppedHost: false,
  });
  return {
    readyPrinted: true,
    promptedPhonePairing: true,
    paired: Boolean(bindResult?.ok),
    bindResult,
    hostReady: true,
  };
}

function printLocalOnlyReadySummary({
  port,
  localHostUrl,
  selfHosted = null,
  print = (line) => console.log(line),
}) {
  const sessionsUrl = `${localHostUrl}/app/sessions`;
  print("\n  ✓ Oysterun Host is running");
  if (selfHosted?.active_dashboard_url) {
    print("  ✓ Self-hosted access is configured");
    print(`\n  Open Oysterun (Self-Hosted)\n  ${selfHosted.active_dashboard_url}/app/sessions`);
    if (selfHosted.active_sites_url) {
      print(`  Websites URL\n  ${selfHosted.active_sites_url}`);
    }
    print(`  Local access\n  ${sessionsUrl}`);
  } else {
    print("  ✓ Local access is ready");
    print(`\n  Open Oysterun\n  ${sessionsUrl}`);
  }
  if (isSshOrHeadlessSetupEnv()) {
    const user = process.env.USER || process.env.LOGNAME || "<user>";
    print("\n  Accessing over SSH? Run this on your local computer:");
    print(`  ssh -L ${port}:127.0.0.1:${port} ${user}@<this-server-host>`);
    print(`  Then open ${sessionsUrl} in your local browser.`);
  }
}

async function configureLocalFirstMode(opts, config, providerState) {
  activeSetupTotalSteps = 5;
  const { detectedCommands, configUpdates: providerCommandUpdates } = providerState;
  const directSetupDefaults = getDirectSetupDefaults();
  const defaultConfig = getDefaultConfig();

  if (isInteractiveSetup()) {
    console.log("\n  Welcome to Oysterun Host");
    console.log("  Local-first setup: works immediately on localhost without an Oysterun account.\n");
  }

  printSetupStep(1, "Host name");
  const displayNameDefault = config.display_name || directSetupDefaults.display_name;
  const displayName = (
    opts.displayName !== undefined
      ? opts.displayName
      : opts.nonInteractive || (opts.releaseSetup && opts.retainedSetupConfig?.display_name)
        ? displayNameDefault
        : await promptWithDefault("Name this Host", displayNameDefault)
  ).trim() || null;

  const port = await managedSetupPort(opts, config, defaultConfig);
  const sitePort = await managedSetupSitePort(port, config);

  printSetupStep(2, "Default project folder");
  const defaultBrowseRoot = await promptDefaultBrowseRootForSetup(opts, config);

  printSetupStep(3, "Host password");
  const dashboardPasswordHash = await managedSetupPasswordHash(opts, config);
  const dashboardUser = config.dashboard_user || "admin";
  const localHostUrl = managedSetupLocalHostUrl(port);

  const taskBinding = taskEnvironmentRegistrationBinding();
  const taskLifecycleUpdate = buildTaskEnrollmentConfigUpdates(taskBinding);

  const telemetryUpdates = await promptDailyTelemetryConsentForSetup(config, opts, {
    stepNumber: 4,
  });

  const preserveRemote =
    opts.localOnly !== true &&
    config.managed_tunnel_enabled === true &&
    Boolean(normalizePublicBaseUrlInput(config.managed_endpoint));

  const selfHostedUpdates =
    opts.selfHostedUrl !== undefined || opts.selfHostedSitesUrl !== undefined
      ? (() => {
          const prevSh = readSelfHostedConfig(config);
          const validated = validateSelfHostedConfig({
            self_hosted_url:
              opts.selfHostedUrl !== undefined ? opts.selfHostedUrl : prevSh.dashboard_url,
            self_hosted_sites_url:
              opts.selfHostedSitesUrl !== undefined ? opts.selfHostedSitesUrl : prevSh.sites_url,
            self_hosted_enabled: Boolean(
              opts.selfHostedUrl !== undefined ? opts.selfHostedUrl : prevSh.dashboard_url
            ),
            self_hosted_agent_url_preference: prevSh.agent_url_preference,
            self_hosted_qr_target_preference: prevSh.qr_target_preference,
          });
          return {
            ...validated,
            self_hosted_dashboard_url: validated.self_hosted_enabled ? validated.self_hosted_url : null,
          };
        })()
      : {};

  writeConfig(
    withOptionalDefaultBrowseRoot(
      {
        port,
        ...(sitePort !== null ? { site_port: sitePort } : {}),
        display_name: displayName,
        dashboard_user: dashboardUser,
        dashboard_password_hash: dashboardPasswordHash,
        tunnel_provider: preserveRemote ? config.tunnel_provider || "frp" : "none",
        managed_tunnel_enabled: preserveRemote ? true : false,
        managed_tunnel_status: preserveRemote ? config.managed_tunnel_status || "ready" : "disabled",
        managed_endpoint: preserveRemote ? config.managed_endpoint : null,
        ...providerCommandUpdates,
        ...taskLifecycleUpdate,
        ...telemetryUpdates,
        ...selfHostedUpdates,
      },
      defaultBrowseRoot
    )
  );
  ensureLocalHostId();

  console.log(`\n  Default Browse Root: ${defaultBrowseRoot || config.default_browse_path || resolveDefaultBrowsePath()}`);
  printDetectedProviderStatus(detectedCommands);
  console.log(`\n  Config saved to ${getConfigPath()}`);

  const serviceResult = await maybeInstallOrStartReleaseService(opts, {
    hostUrl: localHostUrl,
    openBrowserUrl: null,
    suppressReadyBanner: true,
  });
  const latestCfg = readConfig();
  const postResult = await finalizeLocalFirstSetupPostService({
    opts,
    serviceResult,
    port,
    localHostUrl,
    expectedLocalHostId: latestCfg.local_host_id || null,
    expectedDeviceId: latestCfg.device_id || null,
    isInteractive: isInteractiveSetup(),
    hasTty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  });
  const finalSh = readSelfHostedConfig(latestCfg);
  if (finalSh.active_dashboard_url && postResult?.hostReady) {
    console.log(`  Self-Hosted URL: ${finalSh.active_dashboard_url}/app/sessions`);
    if (finalSh.active_sites_url) {
      console.log(`  Self-Hosted Websites URL: ${finalSh.active_sites_url}`);
    }
    if (opts.testSelfHosted) {
      // Non-fatal connectivity verification: reports structured diagnostics without failing setup.
      await runCliSelfHosted(["test"], { port, configDir: getConfigDir() });
    }
  }
}

// ── Main ─────────────────────────────────────────────────────

async function main() {
  const opts = parseSetupArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(opts.showQr ? SHOW_QR_USAGE : SETUP_USAGE);
    return;
  }
  const inputRaw = { ...readRawConfigSource(), ...readDashboardCredentials() };
  if (opts.setupInputFile || opts.releaseSetup) {
    const values = readSetupInputFile({file: opts.setupInputFile, configDir: getConfigDir(), unattended: !process.stdin.isTTY});
    applySetupInput(opts, values, inputRaw);
  }
  // Resolve legacy missing/invalid ports before readConfig can backfill 8802.
  // Developer stacks keep their own service-map contract.
  let resolvedUserPort = null;
  if (inferReleaseServiceStack(opts) === "production") {
    resolvedUserPort = readUserHostPort({
      configPath: getConfigPath(), runtimePath: getHostRuntimeMetadataPath(), configDir: getConfigDir(),
      existingServicePaths: [hostStoragePath(getConfigDir(), "run", "oysterun-host.pid"),
        hostStoragePath(getConfigDir(), "run", "oysterun-host.origin.tsv"),
        join(homedir(), "Library", "LaunchAgents", "com.oysterun.host.plist")],
    });
  }
  if (opts.defaultBrowseRoot !== undefined) {
    process.env.OYSTERUN_DEFAULT_BROWSE_PATH = resolveDirectoryPath(
      opts.defaultBrowseRoot,
      "Default Browse Root"
    );
  }

  // ── --show-qr (P852 D2-B): Explicit live-Host QR only; never auto-print on start/restart ──
  if (opts.showQr) {
    if (opts.ifRemoteReady) {
      return;
    }
    const result = await runCliShowQr(process.argv.slice(2).filter((a) => a !== "--show-qr"));
    process.exitCode = typeof result === "number" ? result : (result?.exitCode ?? (result?.ok ? 0 : 1));
    return;
  }

  // ── Identity reset/forget is explicit and Cloud-terminal only ──
  let config = null;
  if (opts.reset) {
    throw new Error(
      "--reset cannot replace a Cloud identity. Deprovision it first, then use --forget-deprovisioned-identity."
    );
  }
  if (opts.forgetDeprovisionedIdentity) {
    config = readConfig();
    requireForgettableTerminalIdentity(managedIdentitySource(config));
    clearCloudIdentity();
    writeConfig({
      tunnel_provider: "none",
      managed_tunnel_enabled: false,
      managed_tunnel_status: "disabled",
      managed_endpoint: null,
    });
    console.log("Terminal Cloud identity forgotten locally. Local data is kept; enable Remote Access anytime in Host Preferences.\n");
    return;
  }

  const memoryWarning = buildLinuxSetupMemoryWarning();
  if (memoryWarning) {
    console.warn(`\n  ${memoryWarning}`);
    console.warn(`  Add Linux swap: ${OYSTERUN_UPDATE_MEMORY_HELP_URL}\n`);
  }

  const preconfirmationConfig = { ...readRawConfigSource(), ...readDashboardCredentials() };
  // Fail closed on conflicting/missing disposable_task enrollment BEFORE any
  // storage initialization, provider-model writes, port writes, or Cloud calls.
  taskEnvironmentRegistrationBinding({ readOnly: true, config: preconfirmationConfig });
  opts.retainedSetupConfig = preconfirmationConfig;
  const providerState = resolveSetupProviderState(preconfirmationConfig);
  const { detectedCommands } = providerState;
  if (!(await confirmProviderPreflight(detectedCommands))) {
    return;
  }

  const defaultConfig = getDefaultConfig();
  const backendUrl = resolveCloudBackendUrl(defaultConfig, {
    explicitBackendUrl: opts.backendUrl || null,
  });
  const backendStage = resolveCloudBackendStage(defaultConfig);
  // First-setup discovery itself persists params and diagnostics. Select the
  // complete fresh namespace before those writers run; a known legacy family
  // still requires its coordinated migration and is never guessed fresh.
  if (resolveHostStorage(getConfigDir()).version === 1 && storageMigrationFiles(getConfigDir()).length === 0)
    initializeHostStorage(getConfigDir(), {binding:{scope:"new_host_setup"}});
  // Refresh before readConfig() can materialize bundled defaults. A failed
  // first attempt must remain a first attempt on the same-command retry.
  const initialProviderModels = await initializeFirstSetupProviderModels({
    retainedConfig: { ...inputRaw, ...readCloudIdentity() },
    config: { ...defaultConfig, ...inputRaw, ...providerState.configUpdates },
    configDir: getConfigDir(),
    report: (message) => console.log(`  ${message}`),
  });
  config = config || readConfig();
  if (resolvedUserPort !== null && config.port !== resolvedUserPort) {
    config = writeConfig({ port: resolvedUserPort });
  }
  if (initialProviderModels.updates) {
    config = writeConfig(initialProviderModels.updates);
  }
  const confirmedProviderState = resolveSetupProviderState(config);

  const useCloudSetup = opts.explicitEnableCloud === true;
  if (useCloudSetup) {
    await configureCloudMode(
      opts,
      config,
      backendUrl,
      backendStage,
      confirmedProviderState
    );
  } else {
    await configureLocalFirstMode(opts, config, confirmedProviderState);
  }
}

const isDirectSetupMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectSetupMain) {
  main().catch((err) => {
    console.error("Setup error:", err.message);
    process.exit(1);
  });
}
