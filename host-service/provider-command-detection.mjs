import {
  accessSync,
  constants,
  readFileSync,
  realpathSync,
  statSync,
} from "fs";
import { homedir } from "os";
import { dirname, isAbsolute, join, normalize, resolve } from "path";
import { fileURLToPath } from "url";

export const PROVIDER_COMMAND_IDS = Object.freeze(["claude", "codex"]);
export const PROVIDER_COMMAND_INTENTS = Object.freeze([
  "auto",
  "manual",
  "disabled",
]);

const PROVIDER_CONFIG_KEYS = Object.freeze({
  claude: "claude_command",
  codex: "codex_command",
});
const SAFE_FALLBACK_DIRS = Object.freeze([
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
]);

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
  return command && command !== providerId ? "manual" : "auto";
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

  if (configuredCommand) {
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
  for (const directory of pathDirectories(env)) {
    appendCandidate(candidates, seen, join(directory, providerId), "path");
  }
  const fallbackDirectories = options.fallbackDirectories || [
    { directory: "/opt/homebrew/bin", source: "homebrew_bin" },
    { directory: "/usr/local/bin", source: "usr_local_bin" },
    {
      directory: join(homeDir, ".local", "bin"),
      source: "home_local_bin",
    },
    { directory: join(homeDir, "bin"), source: "home_bin" },
  ];
  for (const entry of fallbackDirectories) {
    if (!entry || typeof entry.directory !== "string") {
      throw new Error("Provider fallback directory entries require a directory");
    }
    appendCandidate(
      candidates,
      seen,
      join(entry.directory, providerId),
      entry.source || "fallback"
    );
  }

  for (const candidate of candidates) {
    if (!isExecutableFile(candidate.command)) continue;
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

// Compatibility surface for callers that only need the detected command.
export function detectProviderCommand(commandName, options = {}) {
  const resolution = resolveProviderCommand(commandName, {
    ...options,
    config: {},
    configuredCommand: null,
    configuredIntent: "auto",
  });
  return resolution.status === "resolved" ? resolution.command : null;
}

export function detectProviderCommands(options = {}) {
  return providerCommandValues(resolveProviderCommands({}, options));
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
