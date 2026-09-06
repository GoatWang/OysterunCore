#!/usr/bin/env node

/**
 * First-run setup for Oysterun host service.
 *
 * Source-local behavior configures direct/local Host access. The packaged
 * release setup uses Oysterun Managed Tunnel by default.
 *
 * Usage:
 *   node setup.mjs                               # Configure direct/local Host mode
 *   node setup.mjs --display-name "My Farm"      # Set farm display name
 *   node setup.mjs --public-base-url <url>       # Set manual client connect URL
 *   node setup.mjs --dashboard-user your-user    # Set local login username
 *   node setup.mjs --dashboard-password secret   # Set local login password
 *   node setup.mjs --enable-cloud-direct         # Register direct-IP Host with Oysterun Cloud
 *   node setup.mjs --enable-cloud                # Register this Host with Oysterun Managed Tunnel
 *   node setup.mjs --backend-url <url>           # Custom Cloud backend URL
 *   node setup.mjs --show-qr                     # Generate a fresh Host login QR
 *   node setup.mjs --non-interactive             # Accept defaults without prompting
 */

import qrcode from "qrcode-terminal";
import {
  getDefaultConfig,
  getDirectSetupDefaults,
  readConfig,
  readRawConfigSource,
  writeConfig,
  getConfigPath,
  getConfigDir,
  getCloudIdentityPath,
  readCloudIdentity,
  clearCloudIdentity,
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
  buildDirectRuntimeTransition,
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
import { networkInterfaces } from "os";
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
const OYSTERUN_PHONE_APP_DOWNLOAD_URL = "https://oysterun.com";
const execFileAsync = promisify(execFile);
const SETUP_TOTAL_STEPS = 7;
const SETUP_CANCELLED_MESSAGE = "Installation cancelled; no changes were made.";

function managedIdentitySource(config) {
  return { ...config, ...readCloudIdentity() };
}

function taskEnvironmentRegistrationBinding() {
  const taskRef = String(
    process.env.OYSTERUN_TEST_ENVIRONMENT_TASK_REF || ""
  ).trim();
  const resourceKind = String(
    process.env.OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND || ""
  ).trim();
  const providerVmId = String(
    process.env.OYSTERUN_TEST_ENVIRONMENT_PROVIDER_VM_ID || ""
  ).trim();
  if (!taskRef && !resourceKind && !providerVmId) return {};
  if (!taskRef || !new Set(["local_mac", "provider_vm"]).has(resourceKind)) {
    throw new Error(
      "Task enrollment requires OYSTERUN_TEST_ENVIRONMENT_TASK_REF and resource kind local_mac or provider_vm"
    );
  }
  if (resourceKind === "provider_vm" && !providerVmId) {
    throw new Error("provider_vm task enrollment requires provider VM ID");
  }
  if (resourceKind === "local_mac" && providerVmId) {
    throw new Error("local_mac task enrollment must not include provider VM ID");
  }
  return {
    environment_lifecycle: "disposable_task",
    task_ref: taskRef,
    resource_kind: resourceKind,
    provider_vm_id: providerVmId || null,
  };
}

function printDetectedProviderStatus(detectedCommands) {
  console.log("  Detected providers:");
  console.log(
    `  Claude: ${detectedCommands.claude_command || "unavailable (not detected)"}`
  );
  console.log(
    `  Codex: ${detectedCommands.codex_command || "unavailable (not detected)"}`
  );
}

function hasDetectedProvider(detectedCommands) {
  return Boolean(detectedCommands.claude_command || detectedCommands.codex_command);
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
  console.log("  Oysterun Host can still be installed, but new agent sessions need Claude Code or Codex.");
  console.log("  Install and log in to a provider as the same OS user that runs Oysterun.");
  console.log("  On Linux review installs, that user is usually `oysterun`, not `root`.");
}

async function confirmProviderPreflight(detectedCommands) {
  if (hasDetectedProvider(detectedCommands)) return true;
  if (!isInteractiveSetup()) {
    console.warn(
      "No agent provider was detected. Setup will continue, but new agent sessions need Claude Code or Codex installed for the Oysterun user."
    );
    return true;
  }

  printNoProviderWarning();
  const continueSetup = await promptYesNoDefaultNo(
    "Continue setup without an agent provider?"
  );
  if (continueSetup) return true;

  console.log(`\n  ${SETUP_CANCELLED_MESSAGE}`);
  return false;
}

// ── Parse CLI Args ───────────────────────────────────────────

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--backend-url" && args[i + 1]) {
      opts.backendUrl = args[++i];
    } else if (args[i] === "--direct-host-url" && args[i + 1]) {
      opts.directHostUrl = args[++i];
    } else if (args[i] === "--enable-cloud") {
      opts.enableCloud = true;
    } else if (args[i] === "--enable-cloud-direct") {
      opts.enableCloudDirect = true;
    } else if (args[i] === "--display-name" && args[i + 1]) {
      opts.displayName = args[++i];
    } else if (args[i] === "--public-base-url" && args[i + 1]) {
      opts.publicBaseUrl = args[++i];
    } else if (args[i] === "--default-browse-root" && args[i + 1]) {
      opts.defaultBrowseRoot = args[++i];
    } else if (args[i] === "--dashboard-user" && args[i + 1]) {
      opts.dashboardUser = args[++i];
    } else if (args[i] === "--dashboard-password" && args[i + 1]) {
      opts.dashboardPassword = args[++i];
    } else if (args[i] === "--host-password" && args[i + 1]) {
      opts.hostPassword = args[++i];
    } else if (args[i] === "--ngrok-domain" && args[i + 1]) {
      opts.ngrokDomain = args[++i];
    } else if (args[i] === "--port" && args[i + 1]) {
      opts.port = parseInt(args[++i], 10);
    } else if (args[i] === "--show-qr") {
      opts.showQr = true;
    } else if (args[i] === "--non-interactive") {
      opts.nonInteractive = true;
    } else if (args[i] === "--reset") {
      opts.reset = true;
    } else if (args[i] === "--forget-deprovisioned-identity") {
      opts.forgetDeprovisionedIdentity = true;
    } else if (args[i] === "--release-setup") {
      opts.releaseSetup = true;
      opts.installService = true;
    } else if (args[i] === "--install-service") {
      opts.installService = true;
    } else if (args[i] === "--start-service") {
      opts.startService = true;
      opts.installService = true;
    } else if (args[i] === "--no-start-service") {
      opts.noStartService = true;
      opts.installService = true;
    } else if (args[i] === "--service-stack" && args[i + 1]) {
      opts.serviceStack = args[++i];
    }
  }
  if (opts.enableCloud && opts.enableCloudDirect) {
    throw new Error(
      "--enable-cloud and --enable-cloud-direct cannot be used together"
    );
  }
  if (opts.releaseSetup && !opts.enableCloudDirect) {
    opts.enableCloud = true;
  }
  return opts;
}

function prompt(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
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
  console.log(`\n[${stepNumber}/${SETUP_TOTAL_STEPS}] ${title}`);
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

async function promptRequiredValue(question, defaultValue = "") {
  while (true) {
    const answer = await promptWithDefault(question, defaultValue);
    if (answer.trim()) {
      return answer.trim();
    }
    console.log(`  ${question} is required.`);
  }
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

async function promptDailyTelemetryConsentForSetup(config = {}) {
  if (!isInteractiveSetup()) return {};
  printSetupStep(5, "Help improve Oysterun?");
  console.log(
    "  Oysterun can send a small daily telemetry report to help us improve reliability and understand which features are used."
  );
  console.log("  Sent once per day:");
  console.log("  - Host ID");
  console.log("  - Oysterun version");
  console.log("  - Operating system");
  console.log("  - Daily aggregated feature usage counts");
  console.log("  Never sent:");
  console.log("  - Chats or prompts");
  console.log("  - Files or file paths");
  console.log("  - Terminal output");
  console.log("  - Project names");
  console.log("  - Credentials or secrets");
  console.log(
    "  You can change your mind any time in the Host Preferences page."
  );
  console.log(
    "  You can review exactly what is sent in our open-source code and disable telemetry at any time."
  );
  const enabled = await promptYesNoDefaultYes("Enable daily telemetry?");
  if (config.daily_telemetry_enabled === enabled) return {};
  return {
    daily_telemetry_enabled: enabled,
    daily_telemetry_consent_recorded_at: new Date().toISOString(),
  };
}

async function maybeShowPhoneAppDownloadStep() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  printSetupStep(6, "Phone app");
  console.log("  You need the Oysterun phone app to scan the login QR.");
  const showDownload = await promptYesNoDefaultNo(
    "Show phone app download link and QR code?"
  );
  if (!showDownload) return;

  console.log("\n  Download the Oysterun phone app first:");
  console.log(`  ${OYSTERUN_PHONE_APP_DOWNLOAD_URL}`);
  console.log("\n  App download QR:\n");
  qrcode.generate(OYSTERUN_PHONE_APP_DOWNLOAD_URL, { small: true });
  console.log("\n  This link will point to the App Store when the app is published.");
  await prompt("? Press Enter after installing the phone app to continue to login QR...");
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
  const execOptions = {
    cwd: repoRoot,
    env: {
      ...process.env,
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

async function prepareHostRestartRestoreFromSetup({ hostUrl }) {
  const baseUrl = String(hostUrl || "").replace(/\/+$/, "");
  if (!baseUrl) {
    return { prepared: false, reason: "host_url_missing" };
  }
  const dashboardToken = process.env.OYSTERUN_SETUP_DASHBOARD_TOKEN || "";
  const headers = { "Content-Type": "application/json" };
  if (dashboardToken.trim()) {
    headers.Authorization = `Bearer ${dashboardToken.trim()}`;
  }
  try {
    const resp = await fetch(`${baseUrl}/admin/restart-prepare`, {
      method: "POST",
      headers,
      body: JSON.stringify({ trigger: "setup_step_7_restart_host" }),
    });
    if (!resp.ok) {
      return {
        prepared: false,
        reason: `restart_prepare_http_${resp.status}`,
      };
    }
    const payload = await resp.json();
    return {
      prepared: payload?.status === "restart_restore_prepared",
      payload,
    };
  } catch (err) {
    return { prepared: false, reason: err.message || String(err) };
  }
}

async function maybeInstallOrStartReleaseService(
  opts,
  { hostUrl, openBrowserUrl = hostUrl }
) {
  if (!opts.installService && !opts.startService && !opts.noStartService) {
    return { handled: false, started: false, serviceAlreadyRunning: false };
  }

  const serviceStatus = getReleaseServiceStatus(opts);
  const serviceAlreadyRunning = serviceStatus.running === true;
  const serviceManagerLabel =
    process.platform === "darwin" ? "LaunchAgent" : "pid-file Host service";
  const servicePrepareVerb = process.platform === "darwin" ? "Installing" : "Preparing";
  printSetupStep(7, serviceAlreadyRunning ? "Restart Host" : "Start Host");
  if (serviceAlreadyRunning && isInteractiveSetup()) {
    console.log("  An Oysterun Host service is already running.");
    console.log(
      "  Setup will ask the running Host to prepare restore state before restart."
    );
    console.log(
      "  If prepare is unavailable or unauthenticated, setup keeps the existing close/reconnect behavior instead of claiming restore."
    );
  }
  const shouldStart = opts.noStartService
    ? false
    : opts.startService
      ? true
      : await promptYesNoDefaultYes(
          serviceAlreadyRunning
            ? "Restart Oysterun Host now?"
            : "Start Oysterun Host now?"
        );

  console.log();
  if (shouldStart) {
    let restorePrepare = { prepared: false, reason: "not_required" };
    if (serviceAlreadyRunning) {
      restorePrepare = await prepareHostRestartRestoreFromSetup({ hostUrl });
      if (restorePrepare.prepared) {
        console.log(
          "  ✓ Host restart restore state prepared for existing sessions and enabled in-session loops."
        );
      } else {
        console.log(
          `  Restore prepare unavailable (${restorePrepare.reason || "unknown"}).`
        );
        throw new Error(
          "Running Host setup/install requires verified restart restore preparation before service mutation."
        );
      }
    }
    console.log(
      `  ${servicePrepareVerb} ${serviceManagerLabel} and ${serviceAlreadyRunning ? "restarting" : "starting"} Oysterun Host (${inferReleaseServiceStack(opts)})...`
    );
    const serviceCommand =
      process.platform !== "darwin" && serviceAlreadyRunning
        ? "restart"
        : "install";
    runReleaseService(serviceCommand, [], opts, { quiet: true });
    console.log(`\n  ✓ Oysterun Host is running at ${hostUrl}`);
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
    console.log("  Start later with:");
    console.log("    oysterun");
    console.log("  A fresh login QR will be shown after the Host starts.");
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
  const port = Number.parseInt(String(rawValue || "").trim(), 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return null;
  }
  return port;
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

function ipToNumber(address) {
  const parts = String(address || "")
    .split(".")
    .map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return null;
  }
  return (
    ((parts[0] << 24) >>> 0) +
    ((parts[1] << 16) >>> 0) +
    ((parts[2] << 8) >>> 0) +
    (parts[3] >>> 0)
  ) >>> 0;
}

function isPrivateLanAddress(address) {
  const value = ipToNumber(address);
  if (value === null) return false;
  const ten = ipToNumber("10.0.0.0");
  const tenEnd = ipToNumber("10.255.255.255");
  const private172Start = ipToNumber("172.16.0.0");
  const private172End = ipToNumber("172.31.255.255");
  const private192Start = ipToNumber("192.168.0.0");
  const private192End = ipToNumber("192.168.255.255");
  return (
    (value >= ten && value <= tenEnd) ||
    (value >= private172Start && value <= private172End) ||
    (value >= private192Start && value <= private192End)
  );
}

function isTailscaleOrVpnAddress(address, interfaceName) {
  const value = ipToNumber(address);
  const cgnatStart = ipToNumber("100.64.0.0");
  const cgnatEnd = ipToNumber("100.127.255.255");
  if (value !== null && value >= cgnatStart && value <= cgnatEnd) return true;
  return /tailscale|utun|tun|wg|vpn/i.test(interfaceName || "");
}

function addHostUrlCandidate(candidates, seen, { label, url, description }) {
  const normalized = normalizePublicBaseUrlInput(url);
  if (!normalized || seen.has(normalized)) return;
  seen.add(normalized);
  candidates.push({ label, url: normalized, description });
}

function detectHostUrlCandidates(port, existingUrl = "") {
  const candidates = [];
  const seen = new Set();

  const existing = normalizePublicBaseUrlInput(existingUrl);
  if (existing && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(existing)) {
    addHostUrlCandidate(candidates, seen, {
      label: "Saved Host URL",
      url: existing,
      description: "Use the Host URL already saved in this config.",
    });
  }

  const interfaces = networkInterfaces();
  const vpnAddresses = [];
  const lanAddresses = [];
  for (const [interfaceName, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      if (isTailscaleOrVpnAddress(entry.address, interfaceName)) {
        vpnAddresses.push({ interfaceName, address: entry.address });
      } else if (isPrivateLanAddress(entry.address)) {
        lanAddresses.push({ interfaceName, address: entry.address });
      }
    }
  }

  for (const entry of vpnAddresses) {
    addHostUrlCandidate(candidates, seen, {
      label: "Tailscale/VPN",
      url: `http://${entry.address}:${port}`,
      description: `Use when your iPhone can reach this Mac through ${entry.interfaceName}.`,
    });
  }
  for (const entry of lanAddresses) {
    addHostUrlCandidate(candidates, seen, {
      label: "Local network Wi-Fi/LAN",
      url: `http://${entry.address}:${port}`,
      description: `Use when the iPhone and Mac are on the same reachable network (${entry.interfaceName}).`,
    });
  }

  addHostUrlCandidate(candidates, seen, {
    label: "This Mac only",
    url: `http://localhost:${port}`,
    description: "Only for opening Oysterun in a browser on this Mac.",
  });

  return candidates;
}

async function promptDirectHostUrl({ port, existingUrl, optsUrl }) {
  const explicitUrl = normalizePublicBaseUrlInput(optsUrl);
  if (explicitUrl) return explicitUrl;
  if (!isInteractiveSetup()) {
    return normalizePublicBaseUrlInput(existingUrl || `http://localhost:${port}`);
  }

  const candidates = detectHostUrlCandidates(port, existingUrl);
  printSetupStep(3, "iPhone connection URL");
  console.log("\n  How will your iPhone connect to this Mac?");
  console.log("\n  We detected:");
  candidates.forEach((candidate, index) => {
    console.log(`    ${index + 1}. ${candidate.label}: ${candidate.url}`);
    console.log(`       ${candidate.description}`);
  });
  console.log();
  console.log(
    "  For iPhone login on the same Wi-Fi/LAN, use this Mac's LAN IP address, not localhost."
  );
  console.log(
    "  localhost only opens Oysterun from a browser on this Mac."
  );
  console.log(
    "  If the iPhone is not on the same reachable network, use a VPN/tunnel address such as Tailscale or Cloudflare Tunnel."
  );

  const defaultIndex = candidates.findIndex(
    (candidate) => !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(candidate.url)
  );
  if (defaultIndex < 0) {
    console.log();
    console.log("  No reachable iPhone URL was detected automatically.");
    console.log("  Paste this Mac's LAN/Tailscale/VPN URL if you want iPhone login now.");
    console.log("  Examples:");
    console.log(`    http://your-mac.local:${port}`);
    console.log(`    https://your-device.your-tailnet.ts.net:${port}`);
    console.log(`  Press Enter only if you are setting up Mac-browser access for now.`);
    while (true) {
      const answer = await prompt(
        `${formatSetupQuestion(`Host URL for iPhone login (or Enter for http://localhost:${port})`)}: `
      );
      const trimmed = answer.trim();
      if (!trimmed) return `http://localhost:${port}`;
      const pastedUrl = normalizePublicBaseUrlInput(trimmed);
      if (pastedUrl) return pastedUrl;
      console.log("  Enter a valid URL, for example http://your-mac.local:8802.");
    }
  }

  const selectedDefault = defaultIndex >= 0 ? defaultIndex + 1 : 1;
  while (true) {
    const answer = await prompt(
      `${formatSetupQuestion(`Choose Host URL [${selectedDefault}] or paste a different URL`)}: `
    );
    const trimmed = answer.trim();
    if (!trimmed) return candidates[selectedDefault - 1].url;
    const selectedNumber = Number.parseInt(trimmed, 10);
    if (
      String(selectedNumber) === trimmed &&
      selectedNumber >= 1 &&
      selectedNumber <= candidates.length
    ) {
      return candidates[selectedNumber - 1].url;
    }
    const pastedUrl = normalizePublicBaseUrlInput(trimmed);
    if (pastedUrl) return pastedUrl;
    console.log("  Enter a valid URL, for example http://your-mac.local:8802.");
  }
}

function createDirectHostLoginQrPayload({ hostId, directHostUrl }) {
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
    }),
  };
}

function buildTerminalDirectHostLoginQrPayload(qrPayload) {
  return {
    u: qrPayload.verbose.direct_host_url,
    b: qrPayload.verbose.bootstrap_token,
  };
}

function printDirectHostLoginQr({ hostId, directHostUrl }) {
  const qrPayload = createDirectHostLoginQrPayload({
    hostId,
    directHostUrl,
  });
  console.log("\n  Direct Host connection QR:\n");
  qrcode.generate(
    JSON.stringify(buildTerminalDirectHostLoginQrPayload(qrPayload)),
    { small: true }
  );
  console.log(`\n  Host ID: ${hostId}`);
  console.log(`  Direct Host URL: ${directHostUrl}`);
  console.log(`  QR expires at: ${qrPayload.verbose.expires_at}`);
  return qrPayload;
}

function printManagedHostLoginQr({ hostId, managedEndpoint }) {
  const qrPayload = createDirectHostLoginQrPayload({
    hostId,
    directHostUrl: managedEndpoint,
  });
  console.log("\n  Managed Host login QR:\n");
  qrcode.generate(
    JSON.stringify(buildTerminalDirectHostLoginQrPayload(qrPayload)),
    { small: true }
  );
  console.log(`\n  Host ID: ${hostId}`);
  console.log(`  Managed Endpoint: ${managedEndpoint}`);
  console.log(`  QR expires at: ${qrPayload.verbose.expires_at}`);
  return qrPayload;
}

async function configureDirectMode(opts, config, providerState) {
  const { detectedCommands, configUpdates: providerCommandUpdates } =
    providerState;
  const directSetupDefaults = getDirectSetupDefaults();
  const defaultConfig = getDefaultConfig();
  const currentDisplayName = config.display_name || directSetupDefaults.display_name;
  if (isInteractiveSetup()) {
    console.log("\n  Oysterun Host runs on this Mac.");
    console.log("  Your iPhone connects to this Host to chat with local agents.");
  }
  const displayNameRaw = opts.displayName !== undefined
    ? opts.displayName
    : (printSetupStep(1, "Host name"),
      console.log("  This name appears in the iPhone app Host list."),
      await promptWithDefault("Name this Host", currentDisplayName));
  const displayName = displayNameRaw.trim() || null;
  const currentPort = String(
    parseInt(getConfigValue("port", "OYSTERUN_PORT") || String(defaultConfig.port), 10)
  );
  const port = await promptHostPort({
    defaultPort: parsePortInput(currentPort) || defaultConfig.port,
    optsPort: opts.port,
    opts,
  });

  const currentPublicBaseUrl = config.public_base_url || "";
  const publicBaseUrl = normalizePublicBaseUrlInput(
    opts.publicBaseUrl !== undefined
      ? opts.publicBaseUrl
      : await promptWithDefault("Public Host URL (optional)", currentPublicBaseUrl)
  );
  const defaultBrowseRoot = await promptDefaultBrowseRootForSetup(opts, config);

  const currentDashboardUser = config.dashboard_user || "";
  const dashboardUser = opts.dashboardUser !== undefined
    ? requireNonEmptyPassword(opts.dashboardUser, "Local login username").trim()
    : await promptRequiredValue("Local login username", currentDashboardUser);
  const hasExistingPasswordHash = typeof config.dashboard_password_hash === "string" && config.dashboard_password_hash.trim().length > 0;
  let dashboardPasswordHash = config.dashboard_password_hash || null;
  if (opts.dashboardPassword !== undefined) {
    dashboardPasswordHash = hashDashboardPassword(requireNonEmptyPassword(opts.dashboardPassword, "Local login password"));
  } else if (!hasExistingPasswordHash) {
    dashboardPasswordHash = hashDashboardPassword(await promptNewPassword("local login password"));
  } else {
    const dashboardPasswordUpdate = await promptHidden("Local login password (leave blank to keep current value): ");
    if (dashboardPasswordUpdate) {
      dashboardPasswordHash = hashDashboardPassword(requireNonEmptyPassword(dashboardPasswordUpdate, "Local login password"));
    }
  }
  const telemetryUpdates = await promptDailyTelemetryConsentForSetup(config);
  const directRuntimeTransition = buildDirectRuntimeTransition(
    managedIdentitySource(config)
  );

  writeConfig(
    withOptionalDefaultBrowseRoot(
      {
        ...directRuntimeTransition,
        display_name: displayName,
        port,
        public_base_url: publicBaseUrl,
        direct_host_url: publicBaseUrl,
        dashboard_user: dashboardUser,
        dashboard_password_hash: dashboardPasswordHash,
        ...providerCommandUpdates,
        ...telemetryUpdates,
      },
      defaultBrowseRoot
    )
  );

  console.log(`\n  ✓ Direct Host mode configured`);
  console.log(`  Host display name: ${displayName || "(unset)"}`);
  console.log(`  Host port: ${port}`);
  console.log(`  Public Host URL: ${publicBaseUrl || "(unset)"}`);
  console.log(`  Default Browse Root: ${defaultBrowseRoot || config.default_browse_path || resolveDefaultBrowsePath()}`);
  console.log(`  Local login username: ${dashboardUser}`);
  printDetectedProviderStatus(detectedCommands);
  console.log(`  Config saved to ${getConfigPath()}`);
  const serviceResult = await maybeInstallOrStartReleaseService(opts, {
    hostUrl: publicBaseUrl || `http://localhost:${port}`,
  });
  if (!serviceResult.handled) {
    console.log(`\n  Next steps:`);
    console.log(`    1. Run: oysterun`);
    console.log(`    2. Open the Host URL directly from your client app`);
    console.log(`    3. Log in with the local username/password configured above`);
    console.log();
  }
}

async function configureCloudDirectMode(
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
    console.log("\n  Oysterun Host runs on this Mac.");
    console.log("  Your iPhone connects to this Host to chat with local agents.");
  }
  const displayNameDefault = config.display_name || directSetupDefaults.display_name;
  if (isInteractiveSetup()) {
    printSetupStep(1, "Host name");
    console.log("  This name appears in the iPhone app Host list.");
  }
  const displayName = (
    opts.displayName !== undefined
      ? opts.displayName
      : opts.nonInteractive
        ? displayNameDefault
        : await promptWithDefault("Name this Host", displayNameDefault)
  ).trim() || null;
  const portValue = String(
    parseInt(getConfigValue("port", "OYSTERUN_PORT") || String(defaultConfig.port), 10)
  );
  const port = await promptHostPort({
    defaultPort: parsePortInput(portValue) || defaultConfig.port,
    optsPort: opts.port,
    opts,
  });

  const directHostUrl = await promptDirectHostUrl({
    port,
    existingUrl: config.direct_host_url || config.public_base_url || "",
    optsUrl:
      opts.directHostUrl !== undefined
        ? opts.directHostUrl
        : opts.publicBaseUrl !== undefined
          ? opts.publicBaseUrl
          : "",
  });
  if (!directHostUrl) {
    throw new Error("Direct Host URL required");
  }
  const defaultBrowseRoot = await promptDefaultBrowseRootForSetup(opts, config);

  printSetupStep(4, "Host password");
  const hasExistingPasswordHash = typeof config.dashboard_password_hash === "string" && config.dashboard_password_hash.trim().length > 0;
  let dashboardPasswordHash = config.dashboard_password_hash || null;
  const hostPassword = opts.hostPassword !== undefined
    ? opts.hostPassword
    : opts.dashboardPassword !== undefined
      ? opts.dashboardPassword
      : null;
  if (hostPassword !== null) {
    dashboardPasswordHash = hashDashboardPassword(requireNonEmptyPassword(hostPassword, "Host password"));
  } else if (!hasExistingPasswordHash) {
    dashboardPasswordHash = hashDashboardPassword(await promptNewPassword("Host password"));
  } else {
    dashboardPasswordHash = await promptOptionalPasswordUpdate({
      label: "Host password",
      hasExistingPasswordHash,
      currentPasswordHash: dashboardPasswordHash,
    });
  }
  const telemetryUpdates = await promptDailyTelemetryConsentForSetup(config);

  const managedIdentity = managedIdentitySource(config);
  requireCoherentManagedIdentity(managedIdentity);
  let data = reusableRegistration(managedIdentity);
  if (data) {
    console.log(`\n  Reusing existing Host identity: ${data.device_id}`);
  } else {
    console.log(`\n  Registering direct-IP Host with backend at ${backendUrl}...`);
    const registrationRequest = ensureCloudRegistrationRequest();
    const resp = await fetch(
      buildCloudApiUrl(backendUrl, "/api/device/register", backendStage),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device_type: "macmini",
          display_name: displayName,
          app_version: "0.1.0",
          local_service_port: port,
          connection_mode: "direct",
          direct_host_url: directHostUrl,
          ...taskEnvironmentRegistrationBinding(),
          ...registrationRequest,
        }),
      }
    );
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Direct Host registration failed (${resp.status}): ${text}`);
    }
    data = await resp.json();
  }
  const hostId = data.host_id || data.device_id;
  const hostCredential = data.host_credential || data.device_token;
  if (!hostId || !hostCredential) {
    throw new Error("Cloud registration response missing host_id/host_credential");
  }

  writeConfig(
    withOptionalDefaultBrowseRoot(
      {
        connection_mode: "direct",
        host_id: hostId,
        host_credential: hostCredential,
        device_id: hostId,
        device_token: hostCredential,
        onboarding_token: data.onboarding_token,
        onboarding_url: data.onboarding_url,
        device_signing_public_key: data.device_signing_public_key,
        device_signing_kid: data.device_signing_kid,
        cloud_public_key: data.device_signing_public_key,
        cloud_registration_state: "registered",
        registration_request_id: null,
        registration_request_credential: null,
        backend_url: backendUrl,
        tunnel_provider: "none",
        managed_tunnel_enabled: false,
        managed_endpoint: null,
        frp_server_addr: null,
        frp_server_port: null,
        frp_token: null,
        frp_subdomain: null,
        frp_subdomain_host: null,
        ngrok_domain: null,
        port,
        display_name: displayName,
        public_base_url: directHostUrl,
        direct_host_url: directHostUrl,
        dashboard_user: "admin",
        dashboard_password_hash: dashboardPasswordHash,
        registered_at: new Date().toISOString(),
        ...providerCommandUpdates,
        ...telemetryUpdates,
      },
      defaultBrowseRoot
    )
  );

  console.log(`\n  ✓ Direct-IP Cloud Host registration complete`);
  console.log(`  Host ID: ${hostId}`);
  console.log(`  Direct Host URL: ${directHostUrl}`);
  console.log(`  Default Browse Root: ${defaultBrowseRoot || config.default_browse_path || resolveDefaultBrowsePath()}`);
  console.log(`  Backend URL: ${backendUrl}`);
  console.log(`  Cloud stage: ${backendStage}`);
  console.log(`  Local login user: admin`);
  printDetectedProviderStatus(detectedCommands);
  await maybeShowPhoneAppDownloadStep();
  console.log(`\n  Config saved to ${getConfigPath()}`);
  console.log(`  Cloud identity saved to ${getCloudIdentityPath()}`);
  const serviceResult = await maybeInstallOrStartReleaseService(opts, {
    hostUrl: directHostUrl,
  });
  if (serviceResult.started) {
    printDirectHostLoginQr({ hostId, directHostUrl });
    console.log("\n  Oysterun is ready.");
    console.log(`  Web: ${directHostUrl}/app/sessions`);
    console.log("  iPhone: scan the QR above.");
    console.log("  Later: run `oysterun`.");
    return;
  }
  if (serviceResult.handled) {
    console.log("\n  Host service was not started.");
    console.log("  Start later with: oysterun");
    console.log("  A fresh login QR will be shown after the Host service starts.");
    return;
  }

  if (!serviceResult.handled) {
    console.log(`\n  Next steps:`);
    console.log(`    1. Run: oysterun`);
    console.log(`    2. Connect the app to ${directHostUrl}`);
    console.log(`    3. Run: oysterun show-qr`);
    console.log(`    4. Scan the QR, or log in with the Host password`);
    console.log();
  }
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

function managedTunnelDirectFallback(config, port) {
  return (
    normalizePublicBaseUrlInput(
      config.direct_host_url || config.public_base_url
    ) || `http://localhost:${port}`
  );
}

function printManagedTunnelPending({ error, directHostUrl }) {
  console.warn(`\n  ${error}`);
  console.warn("  Oysterun remains available through Direct Host access.");
  console.warn(`  Direct Host URL: ${directHostUrl}`);
  console.warn("  Inspect Connector diagnostics with `oysterun service:logs`.");
  console.warn(
    "  Host log: ~/.oysterun/logs/oysterun-host.log"
  );
  console.warn(
    "  Run `oysterun setup` later to retry the same Host identity."
  );
}

async function readManagedConnectorFailure(directHostUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const healthUrl = new URL("/health", `${directHostUrl}/`).toString();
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
  return port;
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
  if (opts.nonInteractive) {
    if (currentPasswordHash) return currentPasswordHash;
    throw new Error(
      "Host password required for non-interactive Managed Tunnel setup; use --host-password"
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
  directHostUrl,
  managedEndpoint,
}) {
  const serviceResult = await maybeInstallOrStartReleaseService(opts, {
    hostUrl: directHostUrl,
    openBrowserUrl: null,
  });
  if (!serviceResult.started) {
    console.log(
      `\n  Managed Endpoint allocated. Start Oysterun to activate the Bootstrap Connector.`
    );
    console.log(`  Managed Endpoint: ${managedEndpoint}`);
    return {
      serviceResult,
      routeHealth: {
        healthy: false,
        route: null,
        error: "Host service was not started",
      },
    };
  }

  console.log("  Waiting for the Bootstrap Connector and Managed Endpoint...");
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
      await readManagedConnectorFailure(directHostUrl);
    printManagedTunnelPending({
      error:
        `${routeHealth.error}.` +
        (connectorFailure
          ? ` Connector reason: ${connectorFailure}.`
          : "") +
        " The Connector will continue retrying while " +
        "the Host service is running.",
      directHostUrl,
    });
    await maybeOpenSetupBrowser(`${directHostUrl}/app/sessions`);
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
      : opts.nonInteractive
        ? displayNameDefault
        : await promptWithDefault("Name this Host", displayNameDefault)
  ).trim() || null;
  const port = await managedSetupPort(opts, config, defaultConfig);
  printSetupStep(2, "Project folders");
  const defaultBrowseRoot = await promptDefaultBrowseRootForSetup(opts, config);
  printSetupStep(3, "Host password");
  const dashboardPasswordHash = await managedSetupPasswordHash(opts, config);
  const dashboardUser = config.dashboard_user || "admin";
  const directHostUrl = managedTunnelDirectFallback(config, port);

  printSetupStep(4, "Managed connectivity");
  const managedIdentity = managedIdentitySource(config);
  requireCoherentManagedIdentity(managedIdentity);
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
          connection_mode: "cloud",
          ...taskEnvironmentRegistrationBinding(),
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
      const telemetryUpdates = await promptDailyTelemetryConsentForSetup(config);
      writeConfig(
        withOptionalDefaultBrowseRoot(
          {
            connection_mode: "direct",
            tunnel_provider: "none",
            managed_tunnel_enabled: false,
            managed_tunnel_status: registrationDenied ? "denied" : "pending",
            managed_endpoint: null,
            port,
            display_name: displayName,
            public_base_url: directHostUrl,
            direct_host_url: directHostUrl,
            dashboard_user: dashboardUser,
            dashboard_password_hash: dashboardPasswordHash,
            ...providerCommandUpdates,
            ...telemetryUpdates,
          },
          defaultBrowseRoot
        )
      );
      printManagedTunnelPending({
        error: registrationError,
        directHostUrl,
      });
      await maybeInstallOrStartReleaseService(opts, {
        hostUrl: directHostUrl,
      });
      return;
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
  const telemetryUpdates = await promptDailyTelemetryConsentForSetup(config);
  const managedTunnelAllocated = Boolean(allocation.route);

  writeConfig(
    withOptionalDefaultBrowseRoot(
      {
        connection_mode: "cloud",
        device_id: data.device_id,
        onboarding_token: data.onboarding_token,
        onboarding_url: data.onboarding_url,
        device_signing_public_key: data.device_signing_public_key,
        device_signing_kid: data.device_signing_kid,
        cloud_public_key: data.device_signing_public_key,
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
        display_name: displayName,
        public_base_url: directHostUrl,
        direct_host_url: directHostUrl,
        dashboard_user: dashboardUser,
        dashboard_password_hash: dashboardPasswordHash,
        registered_at: new Date().toISOString(),
        ...providerCommandUpdates,
        ...telemetryUpdates,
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
    console.log(`  Onboarding URL: ${data.onboarding_url}`);
  }
  console.log(`  Local Host URL: ${directHostUrl}`);
  console.log(`  Local login user: ${dashboardUser}`);
  printDetectedProviderStatus(detectedCommands);

  console.log(`\n  Config saved to ${getConfigPath()}`);
  console.log(`  Cloud identity saved to ${getCloudIdentityPath()}`);
  if (!allocation.route) {
    printManagedTunnelPending({
      error: allocation.error,
      directHostUrl,
    });
    await maybeInstallOrStartReleaseService(opts, {
      hostUrl: directHostUrl,
    });
    return;
  }

  await maybeShowPhoneAppDownloadStep();
  const activation = await startAndVerifyManagedHost({
    opts,
    backendUrl,
    backendStage,
    deviceToken: data.device_token,
    directHostUrl,
    managedEndpoint: allocation.route.managed_endpoint,
  });
  if (!activation.routeHealth.healthy) return;

  printManagedHostLoginQr({
    hostId: data.device_id,
    managedEndpoint: allocation.route.managed_endpoint,
  });
  console.log("  Scan the JSON login QR above with the Oysterun app.");
  console.log("  Browser and iPhone use the same Managed Endpoint.");
  console.log("  Use --reset only when you intend to replace this Host identity.\n");
}

// ── Main ─────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs();

  // ── --show-qr: Re-display existing QR ──────────────────
  if (opts.showQr && !opts.enableCloud) {
    const config = readConfig();
    if (config.connection_mode === "direct" && config.host_id && config.direct_host_url) {
      printDirectHostLoginQr({
        hostId: config.host_id,
        directHostUrl: config.direct_host_url,
      });
      console.log();
      return;
    }
    if (
      config.connection_mode !== "cloud" ||
      !config.device_id ||
      !config.managed_endpoint
    ) {
      console.error("No Host QR found. Run setup with --enable-cloud-direct or --enable-cloud first.");
      process.exit(1);
    }
    printManagedHostLoginQr({
      hostId: config.device_id,
      managedEndpoint: config.managed_endpoint,
    });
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
      connection_mode: "direct",
      tunnel_provider: "none",
      managed_tunnel_enabled: false,
      managed_tunnel_status: "disabled",
      managed_endpoint: null,
    });
    console.log("Terminal Cloud identity forgotten locally; Direct mode preserved.\n");
    return;
  }

  const preconfirmationConfig = readRawConfigSource();
  const providerState = resolveSetupProviderState(preconfirmationConfig);
  const { detectedCommands } = providerState;
  if (!(await confirmProviderPreflight(detectedCommands))) {
    return;
  }

  const defaultConfig = getDefaultConfig();
  const backendUrl = opts.backendUrl
    || resolveCloudBackendUrl(defaultConfig);
  const backendStage = resolveCloudBackendStage(defaultConfig);
  config = config || readConfig();
  const confirmedProviderState = resolveSetupProviderState(config);

  if (opts.enableCloudDirect) {
    await configureCloudDirectMode(
      opts,
      config,
      backendUrl,
      backendStage,
      confirmedProviderState
    );
    return;
  }

  if (opts.enableCloud) {
    await configureCloudMode(
      opts,
      config,
      backendUrl,
      backendStage,
      confirmedProviderState
    );
    return;
  }

  await configureDirectMode(opts, config, confirmedProviderState);
}

main().catch((err) => {
  console.error("Setup error:", err.message);
  process.exit(1);
});
