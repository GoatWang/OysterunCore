import { execFile } from "child_process";
import { readConfig } from "./config.mjs";
import { resolveProviderCommand } from "./provider-command-detection.mjs";
import { requireProvider } from "./provider-registry.mjs";
import { readOpencodeSignedInProviders } from "./opencode-auth.mjs";
import { formatProviderAuthUnknownUserMessage } from "./provider-discovery-presentation.mjs";

const PROVIDER_AUTH_UNSUPPORTED_STATE = "unsupported";
const PROVIDER_AUTH_UNKNOWN_STATE = "unknown";
const PROVIDER_AUTH_REQUIRED_STATE = "required";
const PROVIDER_AUTH_AUTHENTICATED_STATE = "authenticated";
const PROVIDER_AUTH_STATUS_TIMEOUT_MS = 5_000;
const ANSI_ESCAPE_REGEX = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

function buildUnsupportedStatus(providerId) {
  return {
    provider: providerId,
    supported: false,
    canStartLogin: false,
    state: PROVIDER_AUTH_UNSUPPORTED_STATE,
    message: `Provider "${providerId}" does not expose an Oysterun-managed auth flow.`,
    authMethod: null,
    apiProvider: null,
    checkedAt: new Date().toISOString(),
    commandAvailable: null,
  };
}

function sanitizeAuthOutput(text) {
  return String(text || "")
    .replace(ANSI_ESCAPE_REGEX, "")
    .replace(/\r/g, "")
    .replace(/\u0008/g, "")
    .replace(CONTROL_CHAR_REGEX, "");
}

function runExecFile(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function buildAuthCheckUnknownStatus(providerId, commandAvailable, error, logger = null) {
  const details = sanitizeAuthOutput([
    error?.stdout || "",
    error?.stderr || "",
    error?.message || "",
  ].filter(Boolean).join("\n")).trim();
  if (details && typeof logger?.warn === "function") {
    logger.warn(`[provider-auth] ${providerId} sign-in check returned unknown: ${details}`);
  }
  return {
    provider: providerId,
    supported: true,
    canStartLogin: false,
    state: PROVIDER_AUTH_UNKNOWN_STATE,
    message: formatProviderAuthUnknownUserMessage(providerId, error),
    authMethod: null,
    apiProvider: null,
    checkedAt: new Date().toISOString(),
    commandAvailable,
  };
}

function parseClaudeAuthStatusJson(output) {
  const text = sanitizeAuthOutput(output).trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    if (typeof parsed.loggedIn !== "boolean") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function normalizeClaudeAuthStatus(rawStatus, commandAvailable) {
  const loggedIn = rawStatus?.loggedIn === true;
  return {
    provider: "claude",
    supported: true,
    canStartLogin: false,
    state: loggedIn ? PROVIDER_AUTH_AUTHENTICATED_STATE : PROVIDER_AUTH_REQUIRED_STATE,
    message: loggedIn
      ? "Claude is connected on this Host."
      : "Claude is not connected on this Host. Run claude /login in Host Terminal.",
    authMethod: typeof rawStatus?.authMethod === "string" && rawStatus.authMethod.trim()
      ? rawStatus.authMethod.trim()
      : null,
    apiProvider: typeof rawStatus?.apiProvider === "string" && rawStatus.apiProvider.trim()
      ? rawStatus.apiProvider.trim()
      : null,
    checkedAt: new Date().toISOString(),
    commandAvailable,
  };
}

export function serializeProviderAuthStatus(status) {
  return {
    provider: status.provider,
    supported: status.supported === true,
    can_start_login: status.canStartLogin === true,
    state: status.state || PROVIDER_AUTH_UNKNOWN_STATE,
    message: status.message || "",
    auth_method: status.authMethod || null,
    api_provider: status.apiProvider || null,
    checked_at: status.checkedAt || null,
    command_available: typeof status.commandAvailable === "boolean" ? status.commandAvailable : null,
  };
}

export class ProviderAuthManager {
  constructor(options = {}) {
    this.getCurrentConfig = typeof options.getCurrentConfig === "function" ? options.getCurrentConfig : readConfig;
    this.execFileFn = typeof options.execFileFn === "function" ? options.execFileFn : runExecFile;
    this.readOpencodeSignedInFn =
      typeof options.readOpencodeSignedInFn === "function" ? options.readOpencodeSignedInFn : null;
    this.logger = options.logger || null;
  }

  async getStatus(providerId, config = this.getCurrentConfig()) {
    const provider = requireProvider(providerId, { config });
    if (provider.auth?.supported !== true) {
      return buildUnsupportedStatus(providerId);
    }
    const commandResolution = resolveProviderCommand(providerId, { config });
    const commandAvailable = commandResolution.status === "resolved";
    if (!commandAvailable) {
      return {
        provider: providerId,
        supported: true,
        canStartLogin: false,
        state: PROVIDER_AUTH_UNKNOWN_STATE,
        message: `Provider "${provider.label}" is unavailable because the configured command could not be resolved.`,
        authMethod: null,
        apiProvider: null,
        checkedAt: new Date().toISOString(),
        commandAvailable: false,
      };
    }

    if (providerId === "claude") {
      try {
        const env = { ...process.env };
        delete env.CLAUDECODE;
        const { stdout } = await this.execFileFn(
          commandResolution.command,
          ["auth", "status"],
          {
            env,
            timeout: PROVIDER_AUTH_STATUS_TIMEOUT_MS,
            killSignal: "SIGTERM",
          }
        );
        const parsed = parseClaudeAuthStatusJson(stdout);
        if (!parsed) {
          throw new Error("Claude auth status returned malformed JSON");
        }
        return normalizeClaudeAuthStatus(parsed, true);
      } catch (error) {
        const parsed = parseClaudeAuthStatusJson(error?.stdout);
        if (parsed) {
          return normalizeClaudeAuthStatus(parsed, true);
        }
        return buildAuthCheckUnknownStatus(providerId, true, error, this.logger);
      }
    }

    if (providerId === "xai") {
      return {
        provider: "xai",
        supported: true,
        state: "unknown",
        authenticated: null,
        commandAvailable: true,
        canStartLogin: false,
        configurationPath: "grok login",
        checkedAt: new Date().toISOString(),
        message:
          "Grok authentication is owned by the official CLI. Run grok login in Host Terminal; the first prompt confirms the cached sign-in state.",
      };
    }

    if (providerId === "agy") {
      return {
        provider: "agy",
        supported: true,
        state: "unknown",
        authenticated: null,
        commandAvailable: true,
        canStartLogin: false,
        configurationPath: "agy",
        checkedAt: new Date().toISOString(),
        message:
          "Antigravity sign-in is owned by agy. Run agy in a terminal on this Host to sign in; the first message confirms the sign-in state.",
      };
    }

    if (providerId === "opencode") {
      const signedIn = await (this.readOpencodeSignedInFn || readOpencodeSignedInProviders)({
        command: commandResolution.command,
      });
      const providers = signedIn.providers;
      return {
        provider: "opencode",
        supported: true,
        state: signedIn.status === "signed_in" ? "authenticated" : signedIn.status === "not_signed_in" ? "required" : "unknown",
        authenticated: signedIn.status === "signed_in" ? true : signedIn.status === "not_signed_in" ? false : null,
        commandAvailable: true,
        canStartLogin: false,
        configurationPath: "opencode auth login",
        signedInProviders: providers,
        checkedAt: new Date().toISOString(),
        message: signedIn.status === "signed_in"
          ? `OpenCode is signed in to ${providers.join(", ")}. Run opencode auth login in a terminal on this Host to add a provider; a revoked sign-in shows when a message fails.`
          : signedIn.status === "not_signed_in"
          ? "OpenCode is not signed in to any provider. Run opencode auth login in a terminal on this Host."
          : "Oysterun could not read OpenCode's sign-in list. Run opencode auth login in a terminal on this Host.",
      };
    }

    return buildUnsupportedStatus(providerId);
  }
}
