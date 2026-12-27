import {
  accessSync,
  constants,
  readFileSync,
  realpathSync,
  statSync,
} from "fs";
import { execFile } from "child_process";
import { homedir } from "os";
import { dirname, isAbsolute, join, normalize, resolve } from "path";
import { fileURLToPath } from "url";
import {
  MINIMUM_SUPPORTED_GROK_VERSION,
  compareGrokVersions,
  parseGrokVersionOutput,
} from "./grok-version.mjs";
import { agyVersionIsTooOld, MINIMUM_SUPPORTED_AGY_VERSION, parseAgyVersionOutput } from "./agy-version.mjs";
import { parseOpencodeVersionOutput } from "./opencode-version.mjs";

export const PROVIDER_COMMAND_IDS = Object.freeze(["claude", "codex", "xai", "agy", "opencode"]);
export const PROVIDER_COMMAND_INTENTS = Object.freeze([
  "auto",
  "manual",
  "disabled",
]);

const PROVIDER_CONFIG_KEYS = Object.freeze({
  claude: "claude_command",
  codex: "codex_command",
  xai: "grok_command",
  agy: "agy_command",
  opencode: "opencode_command",
});
const SAFE_FALLBACK_DIRS = Object.freeze([
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
]);

// P455 (Owner 2026-11-08): a provider installed with `npm install -g` after Oysterun lands in
// the npm global prefix's bin folder: the prefix from the environment or the user's ~/.npmrc.
// Same layout on macOS and Linux.
function readNpmrcPrefix(homeDir) {
  let text;
  try {
    text = readFileSync(join(homeDir, ".npmrc"), "utf8");
  } catch {
    return null;
  }
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*prefix\s*=\s*(.+?)\s*$/u.exec(line);
    if (!match) continue;
    const value = match[1]
      .replace(/^["']|["']$/gu, "")
      .replace(/^~(?=\/|$)/u, homeDir)
      .replace(/\$\{HOME\}|\$HOME\b/gu, homeDir);
    return isAbsolute(value) ? value : null;
  }
  return null;
}

export function npmGlobalBinDirectories({ env = process.env, homeDir }) {
  const entries = [];
  const envPrefix = normalizeCommand(env?.NPM_CONFIG_PREFIX || env?.npm_config_prefix);
  if (envPrefix && isAbsolute(envPrefix)) {
    entries.push({ directory: join(envPrefix, "bin"), source: "npm_env_prefix" });
  }
  const npmrcPrefix = homeDir ? readNpmrcPrefix(homeDir) : null;
  if (npmrcPrefix) entries.push({ directory: join(npmrcPrefix, "bin"), source: "npmrc_prefix" });
  // P759 (P757 scope 2): no hard-coded ~/.local/npm/bin. A user who has that prefix has it
  // in ~/.npmrc (read above) and on their terminal PATH.
  return entries;
}

function requireProviderId(providerId) {
  if (!PROVIDER_COMMAND_IDS.includes(providerId)) {
    throw new Error(`Unsupported provider command: ${String(providerId)}`);
  }
  return providerId;
}

function normalizeCommand(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || /[\0\r\n]/u.test(trimmed)) return null;
  return trimmed;
}

function providerExecutableName(providerId) {
  return providerId === "xai" ? "grok" : providerId;
}

function isExecutableFile(candidate) {
  try {
    accessSync(candidate, constants.X_OK);
    return !statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function pathDirectories(env = process.env) {
  if (typeof env?.PATH !== "string") return [];
  return env.PATH.split(":").filter(Boolean);
}

function appendCandidate(candidates, seen, candidate, source) {
  const normalized = normalize(candidate);
  if (!normalized || seen.has(normalized)) return;
  seen.add(normalized);
  candidates.push({ command: normalized, source });
}

function configuredCommandCandidate(command, env) {
  if (command.includes("/")) {
    return isAbsolute(command) ? normalize(command) : resolve(command);
  }
  for (const directory of pathDirectories(env)) {
    const candidate = join(directory, command);
    if (isExecutableFile(candidate)) return normalize(candidate);
  }
  return null;
}

export function getProviderCommandIntent(config = {}, providerId) {
  requireProviderId(providerId);
  const stored = config?.provider_command_intent?.[providerId];
  if (PROVIDER_COMMAND_INTENTS.includes(stored)) return stored;
  const command = normalizeCommand(config?.[PROVIDER_CONFIG_KEYS[providerId]]);
  return command && command !== providerExecutableName(providerId)
    ? "manual"
    : "auto";
}

// P759 (Owner Q2 = A): the user's terminal PATH as last read by this Host (P758
// user-login-shell-path.mjs). The Host publishes it after each read before a provider
// start; automatic detection then follows the copy the user's own terminal runs.
let hostUserTerminalPath = null;

export function getHostUserTerminalPath() {
  return hostUserTerminalPath;
}

export function setHostUserTerminalPath(path) {
  if (typeof path !== "string" || !path) {
    throw new Error("The user's terminal PATH is required");
  }
  hostUserTerminalPath = path;
}

// Oysterun's own Node folder: the prefix of the Node running this process (the Host).
function oysterunNodePrefix() {
  try {
    return realpathSync(dirname(dirname(process.execPath)));
  } catch {
    return null;
  }
}

function isInsideFolder(path, folder) {
  const inside = (candidate) => candidate === folder || candidate.startsWith(folder + "/");
  if (inside(normalize(path))) return true;
  try {
    return inside(realpathSync(path));
  } catch {
    return false;
  }
}

export function resolveProviderCommand(providerId, options = {}) {
  requireProviderId(providerId);
  const config = options.config || {};
  const env = options.env || process.env;
  const homeDir =
    normalizeCommand(options.homeDir) ||
    normalizeCommand(env?.HOME) ||
    homedir();
  const configuredCommand = normalizeCommand(
    options.configuredCommand ?? config?.[PROVIDER_CONFIG_KEYS[providerId]]
  );
  const configuredIntent =
    options.configuredIntent || getProviderCommandIntent(config, providerId);

  if (!PROVIDER_COMMAND_INTENTS.includes(configuredIntent)) {
    throw new Error(
      `Unsupported ${providerId} provider command intent: ${String(
        configuredIntent
      )}`
    );
  }
  if (configuredIntent === "disabled") {
    return {
      provider: providerId,
      status: "explicitly_disabled",
      command: null,
      source: "configured_intent",
      executable: false,
      intent: configuredIntent,
    };
  }

  const userPath = options.userPath === undefined ? hostUserTerminalPath : options.userPath;
  // P759: in automatic mode with the user's terminal PATH known, the stored path is only
  // the previous result: the search below runs first and the stored path comes last.
  const storedIsPreviousResult = configuredIntent === "auto" && typeof userPath === "string" && userPath !== "";
  if (configuredCommand && !storedIsPreviousResult) {
    const candidate = configuredCommandCandidate(configuredCommand, env);
    if (candidate && isExecutableFile(candidate)) {
      return {
        provider: providerId,
        status: "resolved",
        command: candidate,
        source: "configured",
        executable: true,
        intent: configuredIntent,
      };
    }
    if (configuredIntent === "manual") {
      return {
        provider: providerId,
        status: "invalid_configured_path",
        command: configuredCommand,
        source: "configured",
        executable: false,
        intent: configuredIntent,
      };
    }
  }

  const candidates = [];
  const seen = new Set();
  if (storedIsPreviousResult) {
    for (const directory of userPath.split(":")) {
      if (!isAbsolute(directory)) continue;
      appendCandidate(candidates, seen, join(directory, providerExecutableName(providerId)), "user_path");
    }
  } else {
    // Before the user's PATH is read (Setup, stack sync, tools): the process PATH as before.
    // Once it is known, the Host process PATH is never searched: it starts with Oysterun's
    // own Node folder and keeps folders of earlier stored commands (P759 Verifier V6a/V6c).
    for (const directory of pathDirectories(env)) {
      appendCandidate(
        candidates,
        seen,
        join(directory, providerExecutableName(providerId)),
        "path"
      );
    }
  }
  const fallbackDirectories = options.fallbackDirectories || [
    ...npmGlobalBinDirectories({ env, homeDir }),
    { directory: "/opt/homebrew/bin", source: "homebrew_bin" },
    { directory: "/usr/local/bin", source: "usr_local_bin" },
    {
      directory: join(homeDir, ".local", "bin"),
      source: "home_local_bin",
    },
    { directory: join(homeDir, "bin"), source: "home_bin" },
    // P486: the official OpenCode installer (opencode.ai/install) puts the binary here.
    ...(providerId === "opencode"
      ? [{ directory: join(homeDir, ".opencode", "bin"), source: "opencode_install_bin" }]
      : []),
  ];
  for (const entry of fallbackDirectories) {
    if (!entry || typeof entry.directory !== "string") {
      throw new Error("Provider fallback directory entries require a directory");
    }
    appendCandidate(
      candidates,
      seen,
      join(entry.directory, providerExecutableName(providerId)),
      entry.source || "fallback"
    );
  }

  // The stored command is kept only as an absolute path; a bare legacy name would be
  // looked up on the Host process PATH again.
  if (configuredCommand && storedIsPreviousResult && isAbsolute(configuredCommand)) {
    appendCandidate(candidates, seen, configuredCommand, "configured");
  }
  // Oysterun's own Node folder holds no copy the user installed: in automatic mode after the
  // user's PATH read, a fallback or stored result inside it is never used.
  const oysterunNodeFolder = storedIsPreviousResult
    ? options.oysterunNodeFolder ?? oysterunNodePrefix()
    : null;
  for (const candidate of candidates) {
    if (!isExecutableFile(candidate.command)) continue;
    if (oysterunNodeFolder && candidate.source !== "user_path" && isInsideFolder(candidate.command, oysterunNodeFolder)) continue;
    return {
      provider: providerId,
      status: "resolved",
      command: candidate.command,
      source: candidate.source,
      executable: true,
      intent: configuredIntent,
    };
  }

  return {
    provider: providerId,
    status: configuredCommand ? "invalid_configured_path" : "not_found",
    command: configuredCommand,
    source: configuredCommand ? "configured" : null,
    executable: false,
    intent: configuredIntent,
  };
}

export function resolveProviderCommands(config = {}, options = {}) {
  return Object.fromEntries(
    PROVIDER_COMMAND_IDS.map((providerId) => [
      providerId,
      resolveProviderCommand(providerId, { ...options, config }),
    ])
  );
}

function firstOutputLine(value) {
  const line = String(value || "")
    .split(/\r?\n/u)
    .map((entry) => entry.trim())
    .find(Boolean);
  return line ? line.replace(/[\u0000-\u001f\u007f]/gu, " ").trim() : null;
}

export function providerVersionProbeEnv(providerId, baseEnv = process.env) {
  const env = { ...(baseEnv || process.env) };
  if (providerId === "agy") env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  else if (providerId === "opencode") env.OPENCODE_DISABLE_AUTOUPDATE = "1";
  else if (providerId === "claude") env.DISABLE_AUTOUPDATER = "1";
  return env;
}

function probeProviderVersion(command, options = {}) {
  const execFileFn = options.execFileFn || execFile;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const probeEnv = options.providerId
    ? providerVersionProbeEnv(options.providerId, options.env || process.env)
    : (options.env || process.env);
  return new Promise((resolveProbe, rejectProbe) => {
    let settled = false;
    let child = null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child?.kill?.("SIGTERM");
      } catch {
        // The bounded result is authoritative even if the process exited first.
      }
      const error = new Error("Provider version detection timed out");
      error.code = "provider_detection_timed_out";
      rejectProbe(error);
    }, timeoutMs);
    try {
      child = execFileFn(
        command,
        ["--version"],
        {
          encoding: "utf-8",
          env: probeEnv,
          stdio: ["ignore", "pipe", "pipe"],
          timeout: timeoutMs,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) {
            rejectProbe(error);
            return;
          }
          resolveProbe(firstOutputLine(stdout) || firstOutputLine(stderr));
        }
      );
    } catch (error) {
      settled = true;
      clearTimeout(timer);
      rejectProbe(error);
    }
  });
}

function minimumVersionFor(providerId) {
  if (providerId === "xai") return MINIMUM_SUPPORTED_GROK_VERSION;
  if (providerId === "agy") return MINIMUM_SUPPORTED_AGY_VERSION;
  return null;
}

function unresolvedInstallation(resolution, checkedAt, durationMs) {
  const reason =
    resolution.status === "explicitly_disabled"
      ? "explicitly_disabled"
      : resolution.status === "invalid_configured_path"
        ? "invalid_configured_path"
        : "not_found";
  return {
    state: "not_installed",
    reason,
    command_path: null,
    source: resolution.intent === "manual" ? "configured" : "automatic",
    version: null,
    minimum_version: minimumVersionFor(resolution.provider),
    checked_at: checkedAt,
    duration_ms: durationMs,
  };
}

function classifyVersionOutput(providerId, resolution, versionLine) {
  const source = resolution.intent === "manual" ? "configured" : "automatic";
  const version = firstOutputLine(versionLine);
  if (!version) {
    return {
      state: "not_installed",
      reason: "version_check_failed",
      command_path: null,
      source,
      version: null,
      minimum_version: minimumVersionFor(providerId),
    };
  }
  if (providerId === "xai") {
    const parsed = parseGrokVersionOutput(version);
    if (!parsed) {
      return {
        state: "not_installed",
        reason: "version_check_failed",
        command_path: null,
        source,
        version,
        minimum_version: MINIMUM_SUPPORTED_GROK_VERSION,
      };
    }
    if (
      compareGrokVersions(parsed.versionParts, MINIMUM_SUPPORTED_GROK_VERSION) <
      0
    ) {
      return {
        state: "update_required",
        reason: "version_too_old",
        command_path: resolution.command,
        source,
        version: parsed.version,
        minimum_version: MINIMUM_SUPPORTED_GROK_VERSION,
      };
    }
    return {
      state: "installed",
      reason: null,
      command_path: resolution.command,
      source,
      version: parsed.version,
      minimum_version: MINIMUM_SUPPORTED_GROK_VERSION,
    };
  }
  if (providerId === "agy") {
    // P541: agy older than the ACP server needs an update; an unrecognized
    // version string is reported as it is and judged by the later ACP check.
    const parsed = parseAgyVersionOutput(version);
    const tooOld = parsed ? agyVersionIsTooOld(parsed.versionParts) : false;
    return {
      state: tooOld ? "update_required" : "installed",
      reason: tooOld ? "version_too_old" : null,
      command_path: resolution.command,
      source,
      version: parsed?.version || version,
      minimum_version: MINIMUM_SUPPORTED_AGY_VERSION,
    };
  }
  if (providerId === "opencode") {
    const parsed = parseOpencodeVersionOutput(version);
    return {
      state: "installed",
      reason: null,
      command_path: resolution.command,
      source,
      version: parsed?.version || version,
      minimum_version: null,
    };
  }
  return {
    state: "installed",
    reason: null,
    command_path: resolution.command,
    source,
    version,
    minimum_version: null,
  };
}

function failedVersionCheck(providerId, resolution, reason) {
  return {
    state: "not_installed",
    reason,
    command_path: null,
    source: resolution.intent === "manual" ? "configured" : "automatic",
    version: null,
    minimum_version: minimumVersionFor(providerId),
  };
}

function isVersionCheckTimeout(error) {
  return (
    error?.code === "provider_detection_timed_out" ||
    error?.code === "ETIMEDOUT" ||
    isVersionCheckInterrupted(error)
  );
}

// P551: a check the machine interrupted says nothing about the command: stopped by Node's
// own time limit (`killed`; execFile's timeout races the bound above) or the process could
// not be started for lack of memory or process slots. It is handled like a timeout: the
// remembered result stays, so an installed provider is not reported as uninstalled. A
// command that ran and failed, including one that crashed or that macOS killed by a signal
// of its own (SIGSEGV, SIGABRT, SIGKILL for a bad code signature), is still "not installed"
// (P531).
const VERSION_CHECK_INTERRUPTION_CODES = new Set(["ENOMEM", "EAGAIN", "EMFILE", "ENFILE"]);
function isVersionCheckInterrupted(error) {
  return Boolean(error && (error.killed === true || VERSION_CHECK_INTERRUPTION_CODES.has(error.code)));
}

// P531: an installed provider must not count as uninstalled only because its
// version check is slow (a large binary's cold start can exceed the request
// bound). A request waits at most `timeoutMs`; the check itself keeps running up
// to PROVIDER_VERSION_CHECK_BACKGROUND_LIMIT_MS, later requests join it, and its
// result is remembered per provider and command path. A request that times out
// answers the last successful result for the same command path; a changed path
// has no remembered result and is checked again.
export const PROVIDER_VERSION_CHECK_BACKGROUND_LIMIT_MS = 60_000;
const lastSuccessfulVersionChecks = new Map();
const runningVersionChecks = new Map();

function versionCheckKey(providerId, command) {
  return `${providerId}\u0000${command}`;
}

function runVersionCheck(providerId, resolution, options) {
  const key = versionCheckKey(providerId, resolution.command);
  const running = runningVersionChecks.get(key);
  if (running) return running;
  const check = (async () => {
    let versionLine;
    try {
      versionLine = await (options.versionProbeFn || probeProviderVersion)(
        resolution.command,
        {
          ...options,
          providerId,
          timeoutMs:
            options.backgroundLimitMs ?? PROVIDER_VERSION_CHECK_BACKGROUND_LIMIT_MS,
        }
      );
    } catch (error) {
      if (isVersionCheckTimeout(error)) throw error;
      lastSuccessfulVersionChecks.delete(key);
      return failedVersionCheck(providerId, resolution, "version_check_failed");
    }
    const fields = classifyVersionOutput(providerId, resolution, versionLine);
    if (fields.state === "not_installed") lastSuccessfulVersionChecks.delete(key);
    else lastSuccessfulVersionChecks.set(key, fields);
    return fields;
  })();
  runningVersionChecks.set(key, check);
  check
    .finally(() => {
      if (runningVersionChecks.get(key) === check) runningVersionChecks.delete(key);
    })
    .catch(() => {
      // A background timeout is answered by the waiting request.
    });
  return check;
}

function waitForVersionCheck(check, timeoutMs) {
  let timer = null;
  const deadline = new Promise((_, rejectDeadline) => {
    timer = setTimeout(() => {
      const error = new Error("Provider version detection timed out");
      error.code = "provider_detection_timed_out";
      rejectDeadline(error);
    }, timeoutMs);
  });
  return Promise.race([check, deadline]).finally(() => clearTimeout(timer));
}

export async function detectProviderInstallation(providerId, options = {}) {
  requireProviderId(providerId);
  const startedAt = options.nowFn?.() ?? Date.now();
  const resolution = resolveProviderCommand(providerId, options);
  const finish = (fields) => {
    const completedAt = options.nowFn?.() ?? Date.now();
    return {
      ...fields,
      checked_at: new Date(completedAt).toISOString(),
      duration_ms: Math.max(0, Math.round(completedAt - startedAt)),
    };
  };
  if (resolution.status !== "resolved") {
    return unresolvedInstallation(
      resolution,
      new Date(startedAt).toISOString(),
      0
    );
  }

  try {
    return finish(
      await waitForVersionCheck(
        runVersionCheck(providerId, resolution, options),
        options.timeoutMs ?? 5_000
      )
    );
  } catch (error) {
    if (!isVersionCheckTimeout(error)) throw error;
    const remembered = lastSuccessfulVersionChecks.get(
      versionCheckKey(providerId, resolution.command)
    );
    return finish(
      remembered || failedVersionCheck(providerId, resolution, "detection_timed_out")
    );
  }
}

export async function detectProviderInstallations(config = {}, options = {}) {
  const entries = await Promise.all(
    PROVIDER_COMMAND_IDS.map(async (providerId) => [
      providerId,
      await detectProviderInstallation(providerId, {
        ...options,
        config,
      }),
    ])
  );
  return Object.fromEntries(entries);
}

export function providerCommandValues(resolutions) {
  return Object.fromEntries(
    PROVIDER_COMMAND_IDS.map((providerId) => [
      PROVIDER_CONFIG_KEYS[providerId],
      resolutions?.[providerId]?.status === "resolved"
        ? resolutions[providerId].command
        : null,
    ])
  );
}

export function buildProviderCommandConfigUpdates(config = {}, resolutions) {
  const updates = {
    provider_command_intent: {
      claude: getProviderCommandIntent(config, "claude"),
      codex: getProviderCommandIntent(config, "codex"),
      xai: getProviderCommandIntent(config, "xai"),
      agy: getProviderCommandIntent(config, "agy"),
      opencode: getProviderCommandIntent(config, "opencode"),
    },
  };
  for (const providerId of PROVIDER_COMMAND_IDS) {
    const key = PROVIDER_CONFIG_KEYS[providerId];
    const intent = updates.provider_command_intent[providerId];
    const existing = normalizeCommand(config?.[key]);
    const resolution = resolutions?.[providerId];
    if (!resolution || resolution.provider !== providerId) {
      throw new Error(`Missing ${providerId} provider command resolution`);
    }
    if (intent === "disabled") {
      updates[key] = null;
      continue;
    }
    if (intent === "manual") {
      updates[key] = existing;
      continue;
    }
    updates[key] =
      resolution.status === "resolved" ? resolution.command : existing;
  }
  return updates;
}

// P759 (Owner Q2 = A): after a read of the user's terminal PATH, an automatic command
// that now resolves elsewhere is stored (Host Preferences shows it as the field's hint)
// and the change is recorded as previous -> current for the line under the field. A
// first detection (nothing stored) is stored without a change record. Manual and
// disabled commands are never touched. Returns null when nothing changed.
export function buildAutoProviderCommandChanges(config = {}, resolutions, now = new Date()) {
  const updates = {};
  const changes = {};
  for (const providerId of PROVIDER_COMMAND_IDS) {
    if (getProviderCommandIntent(config, providerId) !== "auto") continue;
    const resolution = resolutions?.[providerId];
    if (!resolution || resolution.provider !== providerId) {
      throw new Error(`Missing ${providerId} provider command resolution`);
    }
    if (resolution.status !== "resolved") continue;
    const key = PROVIDER_CONFIG_KEYS[providerId];
    const stored = normalizeCommand(config?.[key]);
    if (stored === resolution.command) continue;
    updates[key] = resolution.command;
    if (stored) {
      // P759: the line under the field says the terminal uses it only for a user-PATH result;
      // a fallback-location result names the folder it was found in.
      changes[providerId] = {
        previous: stored,
        current: resolution.command,
        changed_at: now.toISOString(),
        source: resolution.source === "user_path" ? "user_path" : "fallback_location",
      };
    }
  }
  if (!Object.keys(updates).length) return null;
  if (Object.keys(changes).length) {
    updates.provider_command_auto_change = { ...(config?.provider_command_auto_change || {}), ...changes };
  }
  return updates;
}

export function buildProviderLaunchPath({
  config = {},
  env = process.env,
  homeDir,
  nodeBin,
} = {}) {
  const resolvedNode = normalizeCommand(nodeBin || env?.OYSTERUN_NODE_BIN);
  if (!resolvedNode || !isExecutableFile(resolvedNode)) {
    throw new Error("An executable OYSTERUN_NODE_BIN is required");
  }
  const directories = [];
  const seen = new Set();
  const appendDirectory = (candidate) => {
    const normalized = normalizeCommand(candidate);
    if (!normalized || normalized.includes(":") || seen.has(normalized)) return;
    seen.add(normalized);
    directories.push(normalized);
  };
  appendDirectory(dirname(resolvedNode));
  const resolutions = resolveProviderCommands(config, { env, homeDir });
  for (const providerId of PROVIDER_COMMAND_IDS) {
    const resolution = resolutions[providerId];
    if (resolution.status === "resolved") {
      appendDirectory(dirname(resolution.command));
    }
  }
  for (const directory of SAFE_FALLBACK_DIRS) appendDirectory(directory);
  return directories.join(":");
}

const PRIVATE_BUNDLED_RUNTIME_RE =
  /(?:\.app\/Contents\/Resources\/runtime|\/Library\/Application Support\/Oysterun\/Core\/versions\/[a-f0-9]{12,64}\/runtime)(?:\/|$)/i;

function isConfiguredCoreRuntimeDir(candidatePath, env = process.env) {
  const coreRoot = normalizeCommand(env?.OYSTERUN_MACOS_CORE_ROOT);
  if (!coreRoot || !candidatePath) return false;
  const normCore = coreRoot.replaceAll("\\", "/").replace(/\/+$/, "");
  const normCandidate = candidatePath.replaceAll("\\", "/");
  return normCandidate.startsWith(`${normCore}/versions/`) || normCandidate === `${normCore}/launcher`;
}

export function isPrivateBundledRuntime({ nodeBin = process.execPath, env = process.env } = {}) {
  if (env?.OYSTERUN_PRIVATE_BUNDLED_RUNTIME === "1") return true;
  const normalized = normalizeCommand(nodeBin)?.replaceAll("\\", "/") || "";
  return Boolean(
    normalized &&
      (PRIVATE_BUNDLED_RUNTIME_RE.test(normalized) || isConfiguredCoreRuntimeDir(normalized, env))
  );
}

// P758 (Owner Q2 = A) & P879 (E01): PATH for Session and provider child processes.
// The user's terminal PATH comes first (filtering out any private Oysterun bundle or
// standalone Core runtime directory that may have leaked from a service definition),
// then provider folders the Host resolved that it lacks, then Oysterun's own Node
// folder (ONLY for non-bundled CLI installs; NEVER for .app/Contents/Resources/runtime/
// or ~/Library/Application Support/Oysterun/Core/versions/.../runtime/), then the fixed
// system folders. The Host's own PATH is not used.
export function buildSessionCommandPath({
  userPath,
  config = {},
  env = process.env,
  homeDir,
  nodeBin = process.execPath,
} = {}) {
  if (typeof userPath !== "string" || !userPath) {
    throw new Error("The user's terminal PATH is required");
  }
  const resolvedNode = normalizeCommand(nodeBin);
  if (!resolvedNode || !isExecutableFile(resolvedNode)) {
    throw new Error("An executable Oysterun Node is required");
  }
  const directories = [];
  const seen = new Set();
  const isPrivateDir = (dir) => {
    const normalizedDir = dir.replaceAll("\\", "/");
    return (
      PRIVATE_BUNDLED_RUNTIME_RE.test(normalizedDir) ||
      isConfiguredCoreRuntimeDir(normalizedDir, env)
    );
  };
  const appendDirectory = (candidate, { allowPrivate = false } = {}) => {
    const normalized = normalizeCommand(candidate);
    if (!normalized || normalized.includes(":") || seen.has(normalized)) return;
    if (!allowPrivate && isPrivateDir(normalized)) return;
    seen.add(normalized);
    directories.push(normalized);
  };
  for (const directory of userPath.split(":")) appendDirectory(directory);
  const resolutions = resolveProviderCommands(config, { env, homeDir, userPath });
  for (const providerId of PROVIDER_COMMAND_IDS) {
    const resolution = resolutions[providerId];
    if (resolution.status === "resolved") {
      appendDirectory(dirname(resolution.command));
    }
  }
  if (!isPrivateBundledRuntime({ nodeBin: resolvedNode, env })) {
    appendDirectory(dirname(resolvedNode));
  }
  for (const directory of SAFE_FALLBACK_DIRS) appendDirectory(directory);
  return directories.join(":");
}

function parseCliArgs(argv) {
  const args = { printLaunchPath: false, configPath: null, nodeBin: null };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--print-launch-path") {
      args.printLaunchPath = true;
    } else if (argv[index] === "--config-path" && argv[index + 1]) {
      args.configPath = argv[++index];
    } else if (argv[index] === "--node-bin" && argv[index + 1]) {
      args.nodeBin = argv[++index];
    } else {
      throw new Error(`Unsupported provider resolver argument: ${argv[index]}`);
    }
  }
  return args;
}

function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.printLaunchPath || !args.configPath || !args.nodeBin) {
    throw new Error(
      "--print-launch-path, --config-path, and --node-bin are required"
    );
  }
  let config = {};
  try {
    config = JSON.parse(readFileSync(args.configPath, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  process.stdout.write(
    buildProviderLaunchPath({ config, nodeBin: args.nodeBin })
  );
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) ===
      realpathSync(resolve(process.argv[1]))
    );
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  try {
    runCli();
  } catch (error) {
    console.error(`[provider-command-resolver] ${error.message}`);
    process.exitCode = 1;
  }
}
